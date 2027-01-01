# Changelog

## 0.1.0 (Initial Release)

### Stable
- `@muabase/sdk`, `@muabase/cli` (`muabase` / `mua`), `@muabase/mcp`, and `create-muabase` (`npm create muabase`) published on npm at `0.1.0` under `MIT OR Apache-2.0`.
- Rust-native `muanode` powered by `veritrie` `0.1.0`, `verivm` `0.1.0` (stock `wasmtime` fast path by default; optional `--features oracle` for `wasmi` cross-checks), and `veripack` `0.1.0`.
- Consolidated outer-tier witness crate `mua-witness` (combining anchor/equivocation watching, proof-receipt challenge hooks, and `veritrie.diff_proof.v1` read replicas) alongside `mua-edge`.
- Deterministic pre-flight `muabase.intent.v1` previews, `veritrie.state_proof.v1` / `veritrie.diff_proof.v1` verification, and 15 canonical Wasm service slugs.

### Experimental / Deferred
- `veritrie.range_proof.v1`, `federated` BFT peering, and `verivm` `experimental-zk` checkpoint traits remain experimental.
- Internal workspace crates (`muanode`, `mua-witness`, `mua-edge`, `muabase-cli`, `muabase_core`, `muatest`) are kept `publish = false` for v0.1.0; `muanode` and `muabase` ship as release binaries/containers.
