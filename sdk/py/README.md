# `nfoldx-core` Python SDK (`sdk/py`)

In-process `PyO3` zero-copy Python bindings for the `nfoldx` Verifiable Core (`VeriPack`, `VeriVM`, `VeriTrie`) plus zero-dependency `VeriPack`-framed Unix Domain Socket (`VeriPackUdsClient`) and HTTP/SSE (`VeriPackHttpClient`) clients for `muanode`.

## Why In-Process PyO3 + VeriPack-Framed UDS/HTTP-SSE (No gRPC)?

- **In-process `< 1 µs` FFI:** Python callers (RL trainers, evaluators, auditors) drive `CowArt.fork()`, `LanePool`, and `RedactedMultiproof` directly in-process with the GIL released during Wasm execution.
- **Zero float-permitting Protobuf wire tax:** Cross-process and remote calls use canonical float-free `VeriPack` binary frames over Unix Domain Sockets (`VP1\0` + `u32` LE length) or HTTP/1.1 (`application/x-veripack`) + proxy-friendly HTTP-SSE (`GET /native/veripack/events`).

## Local Build & Test

With `maturin`:
```bash
maturin develop --release
python3 -m unittest discover -s tests
```

Or with `cargo` directly (no `maturin` required):
```bash
cargo build --release
cp target/release/lib_native.so python/nfoldx_core/_native.so
PYTHONPATH=python python3 -m unittest discover -s tests
PYTHONPATH=python python3 examples/bench_py.py
```
