# Muabase Reproducible Benchmarks

This directory contains reproducible, open-source benchmarks for Muabase components. Every published number discloses hardware, compiler flags, durability settings, latency percentiles (`p50` / `p99`), and explicit scope boundaries.

> **Scope Notice (Apples-to-Apples Discipline):**
> `veritrie_bench.cpp` benchmarks the **in-process C++20 storage & Merkle engine** (`libraries/veritrie`) against **in-process SQLite 3.45 WAL** on the same machine. It does **not** measure end-to-end network, HTTP/SSE serialization, Wasm VM dispatch, or `3f + 1` BFT consensus. End-to-end `psinode` benchmarks will be published separately once the full multi-node harness is wired.

---

## 1. Workload Specification

To stay directly comparable with modern embedded-logic backend benchmarks (such as SpacetimeDB’s 2026 account-transfer benchmark):

- **Schema:** 10,000 accounts with 64-bit integer balances (`acc/<u32_be>` → `i64`).
- **Transaction:** Read `from` and `to`, verify `from != to` and `from.balance >= amount`, write updated balances for both accounts.
- **Contention profiles:**
  - `alpha = 0.0` (uniform / uncontended): uniform random `(from, to)` pairs.
  - `alpha = 1.5` (Zipf power-law / contended): `P(k) ∝ 1 / k^1.5`, modeling skewed hot-account traffic.
- **Verifiability workload:** Cold canonical Patricia-Radix SHA-256 Merkle root (`N = 10,000`), incremental root after 100 dirty accounts, `prove_inclusion` / offline `verify_inclusion` (`n = 500`), and `prove_range(limit = 64)` / offline `verify_range` (`n = 500`).

---

## 2. How to Reproduce

Prerequisites: `g++` (C++20), OpenSSL (`libssl-dev`), and optionally SQLite (`libsqlite3-dev`).

See [`libraries/veritrie/README.md`](../libraries/veritrie/README.md#build-test--benchmark) for the CMake build command (builds tests, proof tool, benchmarks, and optional SQLite comparison into `build-native/`).

```bash
# Run full storage, ModeRuntime, Merkle, and fanout benchmarks
./build-native/veritrie_bench
./build-native/realtime_fanout_bench

# Machine-readable JSON / fast CI smoke mode
./build-native/veritrie_bench --json
./build-native/veritrie_bench --fast --json
./build-native/realtime_fanout_bench --fast --json
```

Without `libsqlite3-dev`, `VERITRIE_BUILD_BENCH=ON` automatically builds `veritrie_bench` standalone without SQLite.

---

## 3. Reference Results (`N = 10,000` Baseline)

Measured on: **Intel Xeon @ 2.30 GHz (4-vCPU KVM VM), Ubuntu 24.04, `g++ 13.3.0 -O3 -std=c++20 -DNDEBUG`, OpenSSL 3.0.13, SQLite 3.50.6** (single-threaded, in-process).

### Transfer Throughput & Latency (`N = 10,000` accounts)

| Engine & Durability Mode | `α = 0.0` TPS | `α = 0.0` p50 / p99 | `α = 1.5` TPS | `α = 1.5` p50 / p99 | Durability Guarantee |
| :--- | ---: | ---: | ---: | ---: | :--- |
| `veritrie` DWAL (buffered WAL) | 209,026 | 3.67 µs / 11.32 µs | 328,573 | 2.53 µs / 7.39 µs | CRC32 WAL write to OS page cache (no `fdatasync`) |
| `veritrie` DWAL + `CowArt` + Merkle / 1k | 38,245 | 5.75 µs / 22.28 µs | 145,319 | 2.56 µs / 8.55 µs | Buffered WAL + persistent COW-ART + SHA-256 root / 1k ops |
| `veritrie` DWAL (group-commit / 64 `fdatasync`) | 11,221 | 6.34 µs / 5.03 ms | 10,804 | 2.77 µs / 5.37 ms | `fdatasync` every 64 transfers (amortized durable WAL) |
| `veritrie` `TxSession` (COW snapshot / tx) | 34,282 | 17.00 µs / 57.55 µs | 34,671 | 15.94 µs / 63.95 µs | Per-tx immutable snapshot + `ChangeSet` interval tracking |
| SQLite 3.50.6 WAL (`synchronous=NORMAL`) | 38,212 | 21.57 µs / 78.02 µs | 52,853 | 16.90 µs / 56.17 µs | WAL write without per-commit `fsync` |
| `veritrie` DWAL (per-tx `fdatasync`) | 207 | 4.79 ms / 6.58 ms | 201 | 4.68 ms / 14.78 ms | 1× `fdatasync` per transfer via `apply_batch(..., sync=true)` |
| SQLite 3.50.6 WAL (`synchronous=FULL`) | 183 | 5.27 ms / 7.84 ms | 183 | 5.26 ms / 10.30 ms | 1× `fsync` per transfer |

### Execution Mode Comparison (`veritrie::ModeRuntime`, `N = 10,000` accounts)

Measured in-process through `veritrie::ModeRuntime` (`2 × commit_kv` per transfer, without network consensus round trips):

| Execution Mode (`NodeModeConfig`) | `α = 0.0` TPS | `α = 0.0` p50 / p99 | `α = 1.5` TPS | `α = 1.5` p50 / p99 | Sealing Policy |
| :--- | ---: | ---: | ---: | ---: | :--- |
| **Standalone** (`sync_wal_on_commit=false`, `n=20,000`) | 153,273 | 5.48 µs / 16.34 µs | 197,027 | 4.28 µs / 13.41 µs | Buffered DWAL, zero BFT wait, WAL replay on restart |
| **Anchor** (`anchor_interval_commits=64`, `sync_wal_on_commit=true`, `n=320`) | 95 | 9.73 ms / 31.98 ms | 94 | 9.97 ms / 27.77 ms | Per-commit WAL `fdatasync` + Merkle checkpoint & snapshot sync every 64 commits |
| **BFT** (`validator_count=4`, `sync_wal_on_commit=true`, `n=100`) | 24 | 41.05 ms / 67.68 ms | 25 | 39.78 ms / 59.40 ms | Per-commit WAL `fdatasync` + snapshot sync + Merkle root seal (network BFT adds RTT) |

### Realtime `ChangeSet` → SSE Fanout (`realtime_fanout_bench`)

| Profile & Subscribers | Commits/sec | Commit-to-SSE p50 | Commit-to-SSE p99 | Frames Delivered |
| :--- | ---: | ---: | ---: | ---: |
| 100 subscribers (`1,000` commits) | 14,809 | 61.37 µs | 143.53 µs | 100,000 |
| 1,000 subscribers (`1,000` commits) | 1,559 | 636.07 µs | 725.74 µs | 1,000,000 |
| 100 subscribers + `veritrie.diff_proof.v1` (`100` commits) | 5,303 | 181.19 µs | 269.32 µs | 10,000 |

### Cryptographic Verifiability Overhead (`N = 10,000` accounts)

| Operation (`Merkleizer`) | Latency | Details |
| :--- | ---: | :--- |
| Full Merkle root (cold) | 18.68 ms | `nodes_hashed = 10,041` |
| Incremental Merkle root (100 dirty accounts) | 3.12 ms | `delta_hashed = 139`, `cache_hits = 9,630` (98.6% memoized) |
| `prove_inclusion` (`n = 500`, warm cache) | **29.84 µs p50** / 78.02 µs p99 | Avg 2.00 proof steps; off-path siblings served from `_memo` |
| `verify_inclusion` (`n = 500`, offline SHA-256) | **56.48 µs p50** / 97.69 µs p99 | Zero-trust client verification without node trust |
| `prove_range(limit = 64)` (`n = 500`, warm cache) | **199.23 µs p50** / 409.89 µs p99 | Ordered range completeness proof (`veritrie.range_proof.v1`) |
| `verify_range(limit = 64)` (`n = 500`, offline SHA-256) | **141.48 µs p50** / 300.69 µs p99 | Offline omission-resistant prefix/range completeness verification |

---

## 4. Benchmark Scope Context

End-to-end client-to-node numbers reported by throughput-focused embedded databases (such as SpacetimeDB’s May 2026 benchmark of 279k–304k TPS on a 24-vCPU Intel 14900K with 64 pipelined clients) measure multi-connection network + pipelined WAL dispatch rather than single-threaded in-process storage + synchronous Merkle sealing. See [README.md § Trade-Offs](../README.md#trade-offs) for the architectural trade-off matrix between throughput-first mutable stores and Muabase’s verifiable `psinode` + `VeriTrie` stack.
