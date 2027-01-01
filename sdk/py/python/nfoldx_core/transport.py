"""Zero-dependency VeriPack-framed UDS and HTTP-SSE clients for `muanode`.

Wire format (strictly float-free, zero Protobuf, zero JSON envelope):
  - Frame payload: canonical `VeriPack` byte-field vector
    `[u32 field_count LE] ([u32 field_len LE][field_bytes])*`
  - UDS stream header: `b"VP1\\x00"` + `[u32 payload_len LE]` + `payload`
  - HTTP RPC (`POST /native/veripack/rpc`): raw `payload` with
    `Content-Type: application/x-veripack`
  - HTTP-SSE (`GET /native/veripack/events`): `event: veripack_diff`,
    `data: <hex(payload)>` where `payload` decodes to
    `[block_num_le4, pre_root_32, post_root_32, diff_proof_json_utf8]`.
"""

from __future__ import annotations

import socket
import struct
import urllib.request
from dataclasses import dataclass
from typing import Iterator, List, Optional, Sequence, Tuple

VERIPACK_UDS_MAGIC = b"VP1\x00"
MAX_VERIPACK_FRAME_BYTES = 16 * 1024 * 1024

OP_STATUS = 1
OP_COMMIT_KV = 2
OP_PROVE_KEY = 3
OP_EXEC_WASM_I32_PAIR = 4

STATUS_OK = 0
STATUS_ERR = 1

try:
    from ._native import (
        decode_veripack_frame as _encode_decode_check_d,
        encode_veripack_frame as _encode_decode_check_e,
    )

    encode_veripack_frame = _encode_decode_check_e
    decode_veripack_frame = _encode_decode_check_d
except ImportError:

    def encode_veripack_frame(fields: Sequence[bytes]) -> bytes:
        parts = [struct.pack("<I", len(fields))]
        for field in fields:
            parts.append(struct.pack("<I", len(field)))
            parts.append(field)
        return b"".join(parts)

    def decode_veripack_frame(data: bytes) -> List[bytes]:
        if len(data) < 4:
            raise ValueError("truncated VeriPack frame header")
        (count,) = struct.unpack_from("<I", data, 0)
        pos = 4
        out: List[bytes] = []
        for _ in range(count):
            if pos + 4 > len(data):
                raise ValueError("truncated VeriPack field length")
            (length,) = struct.unpack_from("<I", data, pos)
            pos += 4
            if pos + length > len(data):
                raise ValueError("truncated VeriPack field payload")
            out.append(data[pos : pos + length])
            pos += length
        if pos != len(data):
            raise ValueError("non-canonical trailing bytes in VeriPack frame")
        return out


def _recv_exact(sock: socket.socket, n: int) -> bytes:
    buf = bytearray(n)
    view = memoryview(buf)
    received = 0
    while received < n:
        chunk = sock.recv_into(view[received:])
        if chunk == 0:
            raise ConnectionError("peer closed Unix domain socket mid-frame")
        received += chunk
    return bytes(buf)


@dataclass(frozen=True)
class VeriPackDiffEvent:
    event_id: int
    block_num: int
    pre_state_root: bytes
    post_state_root: bytes
    diff_proof_json: str


def _parse_response(raw: bytes) -> List[bytes]:
    fields = decode_veripack_frame(raw)
    if not fields or len(fields[0]) != 1:
        raise ValueError("malformed VeriPack RPC response status field")
    status = fields[0][0]
    if status == STATUS_OK:
        return fields[1:]
    err_msg = fields[1].decode("utf-8", errors="replace") if len(fields) > 1 else "unknown error"
    raise RuntimeError(f"muanode VeriPack RPC error: {err_msg}")


class VeriPackUdsClient:
    """Persistent Unix Domain Socket client using canonical `VeriPack` binary framing."""

    def __init__(self, socket_path: str, timeout: float = 5.0) -> None:
        self.socket_path = socket_path
        self._sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self._sock.settimeout(timeout)
        self._sock.connect(socket_path)

    def close(self) -> None:
        self._sock.close()

    def __enter__(self) -> "VeriPackUdsClient":
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def call_raw(self, req_fields: Sequence[bytes]) -> List[bytes]:
        payload = encode_veripack_frame(list(req_fields))
        header = VERIPACK_UDS_MAGIC + struct.pack("<I", len(payload))
        self._sock.sendall(header + payload)

        resp_hdr = _recv_exact(self._sock, 8)
        if resp_hdr[:4] != VERIPACK_UDS_MAGIC:
            raise ValueError(f"invalid VeriPack UDS magic: {resp_hdr[:4]!r}")
        (resp_len,) = struct.unpack("<I", resp_hdr[4:8])
        if resp_len > MAX_VERIPACK_FRAME_BYTES:
            raise ValueError(f"VeriPack UDS response exceeds limit: {resp_len}")
        resp_payload = _recv_exact(self._sock, resp_len)
        return _parse_response(resp_payload)

    def status(self) -> Tuple[int, bytes, str]:
        fields = self.call_raw([struct.pack("<I", OP_STATUS)])
        (block_num,) = struct.unpack("<I", fields[0])
        return block_num, fields[1], fields[2].decode("utf-8")

    def commit_kv(self, key: bytes, value: bytes) -> Tuple[int, bytes, bytes]:
        fields = self.call_raw([struct.pack("<I", OP_COMMIT_KV), key, value])
        (block_num,) = struct.unpack("<I", fields[0])
        return block_num, fields[1], fields[2]

    def prove_key(self, key: bytes, lane: str = "standard") -> Tuple[int, bytes, bool, bytes, str]:
        lane_byte = b"\x01" if lane in ("exit_critical", "ExitCritical") else b"\x00"
        fields = self.call_raw([struct.pack("<I", OP_PROVE_KEY), key, lane_byte])
        (block_num,) = struct.unpack("<I", fields[0])
        state_root = fields[1]
        is_inclusion = fields[2] == b"\x01"
        value = fields[3]
        proof_json = fields[4].decode("utf-8")
        return block_num, state_root, is_inclusion, value, proof_json

    def exec_wasm_i32_pair(
        self,
        wasm_bytes: bytes,
        entrypoint: str,
        arg0: int,
        arg1: int,
        fuel_limit: int = 100_000,
        verify_oracle: bool = False,
    ) -> Tuple[int, int, int, bytes, bool]:
        fields = self.call_raw(
            [
                struct.pack("<I", OP_EXEC_WASM_I32_PAIR),
                wasm_bytes,
                entrypoint.encode("utf-8"),
                struct.pack("<i", arg0),
                struct.pack("<i", arg1),
                struct.pack("<Q", fuel_limit),
                b"\x01" if verify_oracle else b"\x00",
            ]
        )
        (result_i32,) = struct.unpack("<i", fields[0])
        (fuel_used,) = struct.unpack("<Q", fields[1])
        (dynamic_fuel_used,) = struct.unpack("<Q", fields[2])
        trace_commitment = fields[3]
        oracle_verified = fields[4] == b"\x01"
        return result_i32, fuel_used, dynamic_fuel_used, trace_commitment, oracle_verified


class VeriPackHttpClient:
    """HTTP/1.1 + SSE client using canonical `VeriPack` binary payloads (`application/x-veripack`)."""

    def __init__(self, base_url: str, timeout: float = 10.0) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout

    def call_raw(self, req_fields: Sequence[bytes]) -> List[bytes]:
        payload = encode_veripack_frame(list(req_fields))
        req = urllib.request.Request(
            f"{self.base_url}/native/veripack/rpc",
            data=payload,
            headers={"Content-Type": "application/x-veripack"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=self.timeout) as resp:
            return _parse_response(resp.read())

    def status(self) -> Tuple[int, bytes, str]:
        fields = self.call_raw([struct.pack("<I", OP_STATUS)])
        (block_num,) = struct.unpack("<I", fields[0])
        return block_num, fields[1], fields[2].decode("utf-8")

    def commit_kv(self, key: bytes, value: bytes) -> Tuple[int, bytes, bytes]:
        fields = self.call_raw([struct.pack("<I", OP_COMMIT_KV), key, value])
        (block_num,) = struct.unpack("<I", fields[0])
        return block_num, fields[1], fields[2]

    def iter_diff_events(
        self, last_event_id: Optional[int] = None
    ) -> Iterator[VeriPackDiffEvent]:
        headers = {"Accept": "text/event-stream"}
        if last_event_id is not None:
            headers["Last-Event-ID"] = str(last_event_id)
        req = urllib.request.Request(
            f"{self.base_url}/native/veripack/events", headers=headers, method="GET"
        )
        with urllib.request.urlopen(req, timeout=self.timeout) as resp:
            event_name = ""
            event_id = 0
            data_parts: List[str] = []
            for raw_line in resp:
                line = raw_line.decode("utf-8").rstrip("\r\n")
                if not line:
                    if event_name == "veripack_diff" and data_parts:
                        frame = bytes.fromhex("".join(data_parts))
                        fields = decode_veripack_frame(frame)
                        (block_num,) = struct.unpack("<I", fields[0])
                        yield VeriPackDiffEvent(
                            event_id=event_id,
                            block_num=block_num,
                            pre_state_root=fields[1],
                            post_state_root=fields[2],
                            diff_proof_json=fields[3].decode("utf-8"),
                        )
                    event_name = ""
                    event_id = 0
                    data_parts = []
                    continue
                if line.startswith("event:"):
                    event_name = line[6:].strip()
                elif line.startswith("id:"):
                    try:
                        event_id = int(line[3:].strip())
                    except ValueError:
                        event_id = 0
                elif line.startswith("data:"):
                    data_parts.append(line[5:].strip())
