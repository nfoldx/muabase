//! `VeriPack`-framed Unix Domain Socket (UDS) and HTTP/SSE binary transport for `muanode`.
//!
//! Replaces gRPC/Protobuf (which permits IEEE-754 floats and incurs HTTP/2 + Protobuf framing tax)
//! with canonical float-free `VeriPack` byte-field frames:
//! - UDS stream header: `b"VP1\0"` + `[u32 payload_len LE]` + `payload`
//! - HTTP RPC (`POST /native/veripack/rpc`): raw `payload` (`Content-Type: application/x-veripack`)
//! - HTTP-SSE (`GET /native/veripack/events`): `event: veripack_diff`, `data: <hex(payload)>`

use crate::{NodeMode, NodeState};
use axum::{
    body::Bytes,
    extract::State,
    http::{header, HeaderMap, StatusCode},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse,
    },
};
use futures_core::Stream;
use muabase_core::{from_hex, to_hex};
use std::convert::Infallible;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::broadcast;
use veritrie::{anchored_proof_to_json, Merkleizer, PinLane};

pub const VERIPACK_UDS_MAGIC: [u8; 4] = *b"VP1\0";
pub const MAX_VERIPACK_FRAME_BYTES: usize = 16 * 1024 * 1024;
const MAX_FRAME_FIELDS: usize = 4096;

pub const OP_STATUS: u32 = 1;
pub const OP_COMMIT_KV: u32 = 2;
pub const OP_PROVE_KEY: u32 = 3;
pub const OP_EXEC_WASM_I32_PAIR: u32 = 4;

pub const STATUS_OK: u8 = 0;
pub const STATUS_ERR: u8 = 1;

/// Encode a canonical float-free `VeriPack` frame of byte fields:
/// `[u32 field_count LE] ([u32 field_len LE][field_bytes])*`.
pub fn encode_veripack_frame(fields: &[&[u8]]) -> Vec<u8> {
    let total_bytes: usize = 4 + fields.iter().map(|f| 4 + f.len()).sum::<usize>();
    let mut out = Vec::with_capacity(total_bytes);
    out.extend_from_slice(&(fields.len() as u32).to_le_bytes());
    for field in fields {
        out.extend_from_slice(&(field.len() as u32).to_le_bytes());
        out.extend_from_slice(field);
    }
    out
}

/// Decode a canonical `VeriPack` frame of byte fields with strict trailing-byte rejection.
pub fn decode_veripack_frame(data: &[u8]) -> Result<Vec<Vec<u8>>, String> {
    if data.len() < 4 {
        return Err("truncated VeriPack frame header".to_string());
    }
    let count = u32::from_le_bytes([data[0], data[1], data[2], data[3]]) as usize;
    if count > MAX_FRAME_FIELDS {
        return Err("field count exceeds frame limit".to_string());
    }
    let mut pos = 4usize;
    let mut fields = Vec::with_capacity(count);
    for _ in 0..count {
        if pos + 4 > data.len() {
            return Err("truncated VeriPack field length".to_string());
        }
        let len = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]])
            as usize;
        pos += 4;
        if pos + len > data.len() {
            return Err("truncated VeriPack field payload".to_string());
        }
        fields.push(data[pos..pos + len].to_vec());
        pos += len;
    }
    if pos != data.len() {
        return Err("non-canonical trailing bytes in VeriPack frame".to_string());
    }
    Ok(fields)
}

fn encode_err(msg: &str) -> Vec<u8> {
    encode_veripack_frame(&[&[STATUS_ERR], msg.as_bytes()])
}

fn mode_name(mode: NodeMode) -> &'static str {
    match mode {
        NodeMode::Dev => "dev",
        NodeMode::Anchored => "anchored",
        NodeMode::Witnessed => "witnessed",
        NodeMode::Federated => "federated",
    }
}

/// Dispatch a single canonical `VeriPack` RPC request frame against `NodeState`.
pub fn dispatch_veripack_rpc(state: &NodeState, req_bytes: &[u8]) -> Vec<u8> {
    let fields = match decode_veripack_frame(req_bytes) {
        Ok(f) => f,
        Err(e) => return encode_err(&e),
    };
    if fields.is_empty() || fields[0].len() != 4 {
        return encode_err("missing or malformed 4-byte op code in field[0]");
    }
    let op = u32::from_le_bytes([fields[0][0], fields[0][1], fields[0][2], fields[0][3]]);

    match op {
        OP_STATUS => {
            let block_num = *state.block_num.read().unwrap();
            let root = Merkleizer::compute_root(&state.root.read().unwrap());
            encode_veripack_frame(&[
                &[STATUS_OK],
                &block_num.to_le_bytes(),
                &root,
                mode_name(state.mode).as_bytes(),
            ])
        }
        OP_COMMIT_KV => {
            if fields.len() != 3 {
                return encode_err("OP_COMMIT_KV requires 3 fields: [op, key, value]");
            }
            match state.commit_kv(&fields[1], &fields[2]) {
                Ok(diff) => encode_veripack_frame(&[
                    &[STATUS_OK],
                    &diff.anchor.block_num.to_le_bytes(),
                    &diff.proof.pre_state_root,
                    &diff.anchor.state_root,
                ]),
                Err(e) => encode_err(&e),
            }
        }
        OP_PROVE_KEY => {
            if fields.len() != 3 || fields[2].len() != 1 {
                return encode_err("OP_PROVE_KEY requires 3 fields: [op, key, lane_u8]");
            }
            let lane = match fields[2][0] {
                0 => PinLane::Standard,
                1 => PinLane::ExitCritical,
                other => return encode_err(&format!("invalid PinLane byte: {other}")),
            };
            match state.prove_key(&fields[1], lane) {
                Some(proof) => {
                    let json = anchored_proof_to_json(&proof);
                    let is_inc = if proof.proof.is_inclusion { 1u8 } else { 0u8 };
                    encode_veripack_frame(&[
                        &[STATUS_OK],
                        &proof.anchor.block_num.to_le_bytes(),
                        &proof.anchor.state_root,
                        &[is_inc],
                        &proof.value,
                        json.as_bytes(),
                    ])
                }
                None => encode_err("pin pool exhausted"),
            }
        }
        OP_EXEC_WASM_I32_PAIR => {
            if fields.len() != 7
                || fields[3].len() != 4
                || fields[4].len() != 4
                || fields[5].len() != 8
                || fields[6].len() != 1
            {
                return encode_err(
                    "OP_EXEC_WASM_I32_PAIR requires 7 fields: [op, wasm, entrypoint, arg0_i32, arg1_i32, fuel_u64, verify_oracle_u8]",
                );
            }
            let wasm = &fields[1];
            let entrypoint = match std::str::from_utf8(&fields[2]) {
                Ok(s) => s,
                Err(_) => return encode_err("entrypoint must be valid UTF-8"),
            };
            let arg0 = i32::from_le_bytes([fields[3][0], fields[3][1], fields[3][2], fields[3][3]]);
            let arg1 = i32::from_le_bytes([fields[4][0], fields[4][1], fields[4][2], fields[4][3]]);
            let fuel_limit = u64::from_le_bytes([
                fields[5][0],
                fields[5][1],
                fields[5][2],
                fields[5][3],
                fields[5][4],
                fields[5][5],
                fields[5][6],
                fields[5][7],
            ]);
            let verify_oracle = fields[6][0] != 0;
            let pre = Merkleizer::compute_root(&state.root.read().unwrap());
            let tx_root = verivm::sha256_bytes(wasm);

            let trace = if verify_oracle {
                #[cfg(feature = "oracle")]
                {
                    state.vm.execute_and_verify_oracle(
                        wasm, entrypoint, arg0, arg1, fuel_limit, pre, tx_root, pre,
                    )
                }
                #[cfg(not(feature = "oracle"))]
                {
                    return encode_err(
                        "verify_oracle requires building muanode with --features oracle",
                    );
                }
            } else {
                state.vm.execute_i32_pair(
                    verivm::BackendKind::Wasmtime,
                    wasm,
                    entrypoint,
                    arg0,
                    arg1,
                    fuel_limit,
                    pre,
                    tx_root,
                    pre,
                )
            };

            match trace {
                Ok(t) => encode_veripack_frame(&[
                    &[STATUS_OK],
                    &t.result_i32.to_le_bytes(),
                    &t.fuel_used.to_le_bytes(),
                    &t.dynamic_fuel_used.to_le_bytes(),
                    &t.trace_commitment,
                    &[if verify_oracle { 1u8 } else { 0u8 }],
                ]),
                Err(e) => encode_err(&format!("{e:?}")),
            }
        }
        other => encode_err(&format!("unknown VeriPack RPC op code: {other}")),
    }
}

/// Encode a `diff_proof` broadcast payload as a canonical `VeriPack` SSE event frame hex string:
/// `[block_num_le4, pre_state_root_32, post_state_root_32, diff_json_utf8]`.
fn encode_diff_sse_hex(block_num: u32, diff_json: &str) -> String {
    let parsed: serde_json::Value =
        serde_json::from_str(diff_json).unwrap_or_else(|_| serde_json::Value::Null);
    let pre_hex = parsed
        .pointer("/proof/preStateRoot")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let post_hex = parsed
        .pointer("/anchor/stateRoot")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let pre_bytes = from_hex(pre_hex).unwrap_or_else(|_| vec![0u8; 32]);
    let post_bytes = from_hex(post_hex).unwrap_or_else(|_| vec![0u8; 32]);
    let frame = encode_veripack_frame(&[
        &block_num.to_le_bytes(),
        &pre_bytes,
        &post_bytes,
        diff_json.as_bytes(),
    ]);
    to_hex(&frame)
}

/// `POST /native/veripack/rpc` — raw canonical `VeriPack` request/response over HTTP.
pub async fn veripack_rpc_handler(
    State(state): State<Arc<NodeState>>,
    body: Bytes,
) -> impl IntoResponse {
    if body.len() > MAX_VERIPACK_FRAME_BYTES {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            [(header::CONTENT_TYPE, "application/x-veripack")],
            encode_err("request frame exceeds MAX_VERIPACK_FRAME_BYTES"),
        );
    }
    let resp = dispatch_veripack_rpc(&state, &body);
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/x-veripack")],
        resp,
    )
}

/// `GET /native/veripack/events` — proxy-friendly HTTP-SSE streaming hex-encoded `VeriPack` diff frames.
pub async fn veripack_diff_sse_handler(
    State(state): State<Arc<NodeState>>,
    headers: HeaderMap,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let mut cursor = headers
        .get("last-event-id")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u32>().ok())
        .unwrap_or(0);

    let mut rx = state.diff_bus.subscribe();
    let backlog = state.replay_diffs_after(cursor);

    let stream = async_stream::stream! {
        for (blk, payload) in backlog {
            cursor = blk;
            let hex_frame = encode_diff_sse_hex(blk, &payload);
            yield Ok(Event::default().event("veripack_diff").id(blk.to_string()).data(hex_frame));
        }
        loop {
            match rx.recv().await {
                Ok((blk, payload)) => {
                    if blk <= cursor {
                        continue;
                    }
                    cursor = blk;
                    let hex_frame = encode_diff_sse_hex(blk, &payload);
                    yield Ok(Event::default().event("veripack_diff").id(blk.to_string()).data(hex_frame));
                }
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    yield Ok(Event::default().event("resync_required").data(""));
                }
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    };

    Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("keepalive"),
    )
}

/// Bind a Unix Domain Socket listener for `VeriPack`-framed RPCs, cleaning up any stale socket file.
#[cfg(unix)]
pub async fn bind_veripack_uds(
    socket_path: impl AsRef<Path>,
) -> std::io::Result<tokio::net::UnixListener> {
    let path = socket_path.as_ref();
    if path.exists() {
        let _ = std::fs::remove_file(path);
    }
    tokio::net::UnixListener::bind(path)
}

/// Accept loop serving persistent `VeriPack`-framed RPC connections over a bound `UnixListener`.
#[cfg(unix)]
pub async fn accept_veripack_uds_loop(
    state: Arc<NodeState>,
    listener: tokio::net::UnixListener,
) -> std::io::Result<()> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    loop {
        let (mut stream, _) = listener.accept().await?;
        let state = Arc::clone(&state);
        tokio::spawn(async move {
            let mut hdr = [0u8; 8];
            loop {
                if stream.read_exact(&mut hdr).await.is_err() {
                    break;
                }
                if hdr[0..4] != VERIPACK_UDS_MAGIC {
                    let err = encode_err("invalid VeriPack UDS magic");
                    let _ = write_uds_frame(&mut stream, &err).await;
                    break;
                }
                let payload_len = u32::from_le_bytes([hdr[4], hdr[5], hdr[6], hdr[7]]) as usize;
                if payload_len > MAX_VERIPACK_FRAME_BYTES {
                    let err = encode_err("VeriPack UDS frame exceeds limit");
                    let _ = write_uds_frame(&mut stream, &err).await;
                    break;
                }
                let mut payload = vec![0u8; payload_len];
                if stream.read_exact(&mut payload).await.is_err() {
                    break;
                }
                let resp = dispatch_veripack_rpc(&state, &payload);
                if write_uds_frame(&mut stream, &resp).await.is_err() {
                    break;
                }
            }
            let _ = stream.shutdown().await;
        });
    }
}

#[cfg(unix)]
async fn write_uds_frame(
    stream: &mut tokio::net::UnixStream,
    payload: &[u8],
) -> std::io::Result<()> {
    use tokio::io::AsyncWriteExt;

    let mut hdr = [0u8; 8];
    hdr[0..4].copy_from_slice(&VERIPACK_UDS_MAGIC);
    hdr[4..8].copy_from_slice(&(payload.len() as u32).to_le_bytes());
    stream.write_all(&hdr).await?;
    stream.write_all(payload).await?;
    stream.flush().await
}

/// Bind and serve `VeriPack`-framed RPCs on `socket_path`.
#[cfg(unix)]
pub async fn serve_veripack_uds(
    state: Arc<NodeState>,
    socket_path: impl AsRef<Path>,
) -> std::io::Result<()> {
    let listener = bind_veripack_uds(socket_path).await?;
    accept_veripack_uds_loop(state, listener).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::build_router;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    const ADD_WASM: &[u8] = &[
        0x00, b'a', b's', b'm', 0x01, 0x00, 0x00, 0x00, 0x01, 0x07, 0x01, 0x60, 0x02, 0x7f, 0x7f,
        0x01, 0x7f, 0x03, 0x02, 0x01, 0x00, 0x07, 0x07, 0x01, 0x03, b'a', b'd', b'd', 0x00, 0x00,
        0x0a, 0x09, 0x01, 0x07, 0x00, 0x20, 0x00, 0x20, 0x01, 0x6a, 0x0b,
    ];

    #[test]
    fn veripack_frame_codec_round_trips_and_rejects_trailing_bytes() {
        let encoded = encode_veripack_frame(&[b"alpha", b"", b"\x01\x02\x03"]);
        let decoded = decode_veripack_frame(&encoded).unwrap();
        assert_eq!(decoded, vec![b"alpha".to_vec(), vec![], vec![1, 2, 3]]);

        let mut trailing = encoded.clone();
        trailing.push(0x00);
        assert!(decode_veripack_frame(&trailing).is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn uds_veripack_transport_handles_status_commit_prove_and_wasm_exec() {
        let state = Arc::new(NodeState::new(NodeMode::Anchored, "uds-test", None).unwrap());
        let sock_path = std::env::temp_dir().join(format!(
            "muanode_vp_test_{}.sock",
            std::process::id()
        ));
        let listener = bind_veripack_uds(&sock_path).await.unwrap();
        let server_state = Arc::clone(&state);
        let server = tokio::spawn(async move {
            let _ = accept_veripack_uds_loop(server_state, listener).await;
        });

        let mut client = tokio::net::UnixStream::connect(&sock_path).await.unwrap();

        async fn call(stream: &mut tokio::net::UnixStream, req: &[&[u8]]) -> Vec<Vec<u8>> {
            let payload = encode_veripack_frame(req);
            write_uds_frame(stream, &payload).await.unwrap();
            let mut hdr = [0u8; 8];
            stream.read_exact(&mut hdr).await.unwrap();
            assert_eq!(hdr[0..4], VERIPACK_UDS_MAGIC);
            let len = u32::from_le_bytes([hdr[4], hdr[5], hdr[6], hdr[7]]) as usize;
            let mut buf = vec![0u8; len];
            stream.read_exact(&mut buf).await.unwrap();
            decode_veripack_frame(&buf).unwrap()
        }

        // 1. OP_COMMIT_KV
        let commit_resp = call(
            &mut client,
            &[&OP_COMMIT_KV.to_le_bytes(), b"acct/alice", b"4200"],
        )
        .await;
        assert_eq!(commit_resp[0], vec![STATUS_OK]);
        assert_eq!(u32::from_le_bytes(commit_resp[1].clone().try_into().unwrap()), 1);
        assert_eq!(commit_resp[2].len(), 32);
        assert_eq!(commit_resp[3].len(), 32);
        assert_ne!(commit_resp[2], commit_resp[3]);

        // 2. OP_PROVE_KEY on ExitCritical lane (1)
        let prove_resp = call(
            &mut client,
            &[&OP_PROVE_KEY.to_le_bytes(), b"acct/alice", &[1u8]],
        )
        .await;
        assert_eq!(prove_resp[0], vec![STATUS_OK]);
        assert_eq!(prove_resp[2], commit_resp[3]);
        assert_eq!(prove_resp[3], vec![1u8]);
        assert_eq!(prove_resp[4], b"4200");
        assert!(std::str::from_utf8(&prove_resp[5])
            .unwrap()
            .contains("veritrie.state_proof.v1"));

        // 3. OP_EXEC_WASM_I32_PAIR
        let exec_resp = call(
            &mut client,
            &[
                &OP_EXEC_WASM_I32_PAIR.to_le_bytes(),
                ADD_WASM,
                b"add",
                &19i32.to_le_bytes(),
                &23i32.to_le_bytes(),
                &100_000u64.to_le_bytes(),
                &[0u8],
            ],
        )
        .await;
        assert_eq!(exec_resp[0], vec![STATUS_OK]);
        assert_eq!(i32::from_le_bytes(exec_resp[1].clone().try_into().unwrap()), 42);
        assert_eq!(exec_resp[4].len(), 32);

        server.abort();
        let _ = std::fs::remove_file(&sock_path);
    }

    #[tokio::test]
    async fn http_veripack_rpc_and_sse_diff_stream_work_end_to_end() {
        let state = Arc::new(NodeState::new(NodeMode::Anchored, "http-vp-test", None).unwrap());
        let app = build_router(Arc::clone(&state));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });

        // Commit via raw HTTP POST /native/veripack/rpc
        let req_bytes = encode_veripack_frame(&[&OP_COMMIT_KV.to_le_bytes(), b"k/1", b"v/1"]);
        let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
        let http_req = format!(
            "POST /native/veripack/rpc HTTP/1.1\r\nHost: {addr}\r\nContent-Type: application/x-veripack\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            req_bytes.len()
        );
        stream.write_all(http_req.as_bytes()).await.unwrap();
        stream.write_all(&req_bytes).await.unwrap();
        let mut raw_resp = Vec::new();
        stream.read_to_end(&mut raw_resp).await.unwrap();

        let split = raw_resp
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .expect("HTTP header separator");
        let body = &raw_resp[split + 4..];
        let decoded = decode_veripack_frame(body).unwrap();
        assert_eq!(decoded[0], vec![STATUS_OK]);
        assert_eq!(u32::from_le_bytes(decoded[1].clone().try_into().unwrap()), 1);

        // Read replayed veripack_diff SSE event from GET /native/veripack/events
        let mut sse = tokio::net::TcpStream::connect(addr).await.unwrap();
        let sse_req = format!(
            "GET /native/veripack/events HTTP/1.1\r\nHost: {addr}\r\nAccept: text/event-stream\r\n\r\n"
        );
        sse.write_all(sse_req.as_bytes()).await.unwrap();
        let mut buf = vec![0u8; 4096];
        let n = tokio::time::timeout(Duration::from_secs(2), sse.read(&mut buf))
            .await
            .unwrap()
            .unwrap();
        let sse_text = String::from_utf8_lossy(&buf[..n]);
        assert!(sse_text.contains("event: veripack_diff"));
        let data_line = sse_text
            .lines()
            .find(|l| l.starts_with("data:"))
            .expect("SSE data line");
        let hex_payload = data_line.trim_start_matches("data:").trim();
        let sse_fields = decode_veripack_frame(&from_hex(hex_payload).unwrap()).unwrap();
        assert_eq!(u32::from_le_bytes(sse_fields[0].clone().try_into().unwrap()), 1);
        assert_eq!(sse_fields[2], decoded[3]); // post_state_root matches commit response!

        server.abort();
    }
}
