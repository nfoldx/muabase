# Architectural Workstreams Prototype & Benchmark Suite

Reproducible C++20 prototypes and comparative benchmarks evaluating four architectural workstreams directly against [`libraries/veritrie`](../../libraries/veritrie/README.md):

1. **WS1 (`ws1_parallel_chunked_merkle.hpp`)**: Parallel Chunked Tree Hashing (8-lane AVX2 multi-buffer SHA-256 `psha2`-style Merkle trees) vs. flat `EVP_sha256` (`veritrie::detail::Sha256Hasher` thread-local reused-ctx baseline and fresh-ctx allocation).
2. **WS2 (`ws2_pinned_speculative_handle.hpp`)**: Session-Bound `PinnedStateHandle` + per-connection capped `PinnedArena` (with `FROZEN_SHORTFALL` exit-path priority isolation) vs. `veritrie::Delta` (`Store` / `useVeriTrie.cpp` path), `veritrie::TxSession`, and `veritrie::execute_parallel_batch`.
3. **WS3 (`ws3_dual_tier_dax.hpp`)**: Dual-Tier Storage (`CowArt` active tier + EROFS+DAX-style 4 KiB page-aligned read-only linear extents with anchored `merkle_root`, Bloom filter & binary fence index) vs. hot `veritrie::CowArt`/`SegmentAllocator`, demoted `segments.cold` (`io_uring`/`pread` + MFU), and `veritrie::Store` persistent logs.
4. **WS4 (`ws4_egress_ring_group_commit.hpp`)**: Lockless Vyukov MPSC egress ring buffer + adaptive sliding-window group commit (`Q == 1` immediate flush; `Q > 10` dynamic coalescing; `UrgentBarrier` immediate-flush bypass) vs. `veritrie::DwalEngine` and `veritrie::Store` (`WriteSession::set_top_root` under `SyncPolicy::Flush`).

## Build & Reproduce

```bash
cmake -G Ninja -S libraries/veritrie -B build-native \
  -DCMAKE_BUILD_TYPE=Release \
  -DVERITRIE_BUILD_BENCH=ON
cmake --build build-native -j

# 1. Verify existing veritrie tests + workstream parity self-tests
ctest --test-dir build-native --output-on-failure
./build-native/workstream_eval_bench --self-test

# 2. Run latency & scalability suite (JSON output)
./build-native/workstream_eval_bench --ws all

# 3. Run clean isolated-subprocess RSS measurement
./build-native/workstream_eval_bench --rss-case ws3_veritrie_hot_50k
./build-native/workstream_eval_bench --rss-case ws3_veritrie_demoted_50k
./build-native/workstream_eval_bench --rss-case ws3_dax_50k
```

Alternative standalone `g++` build:
```bash
g++ -O3 -march=native -std=c++20 -DNDEBUG \
  -Ilibraries/veritrie/include \
  libraries/veritrie/src/*.cpp \
  bench/workstreams/workstream_bench.cpp -lcrypto -lpthread -o /tmp/workstream_eval_bench
```
