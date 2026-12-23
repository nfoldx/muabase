# Building Muabase from Source

Offline app scaffolding, invariant checks, typed codegen, MCP tools, and Merkle proof verification require only **Node.js 20+**. `Dockerfile.psinode` and tagged [`.github/workflows/release-psinode.yml`](../.github/workflows/release-psinode.yml) releases package the standalone VeriTrie native tools (`veritrie-proof-tool`, `veritrie_bench`, `realtime_fanout_bench`). Follow this guide to build `libraries/veritrie` natively or compile a full `psinode` runtime and Wasm service bundle from source.

## Fast Native Build (`libraries/veritrie`, Proof Tool & Benchmarks)

Requires only CMake 3.16+, a C++20 compiler (`g++` / `clang++`), OpenSSL (`libssl-dev`), and optionally Ninja (`ninja-build`) and SQLite (`libsqlite3-dev`):

```sh
cmake -G Ninja -S libraries/veritrie -B build-native \
  -DCMAKE_BUILD_TYPE=Release \
  -DVERITRIE_BUILD_BENCH=ON
cmake --build build-native -j
ctest --test-dir build-native --output-on-failure
```

*(Omit `-G Ninja` to fall back to Unix Makefiles.)*

## Full `psinode` + Wasm Services Build

### Prerequisites
- **Recommended:** Nix with flakes (`nix develop` provisions exact pinned Rust 1.98.0, `wasi-sdk` 29, Clang, Ninja, Boost, ICU, OpenSSL, binaryen, and Node.js 24 / Yarn 4)
- Or manually on Ubuntu 22.04 / 24.04 / WSL2:
  - Clang 16+, CMake 3.22+, Ninja (or Make 4.3+), Boost, ICU, OpenSSL, binaryen, and `WASI_SDK_PREFIX` (wasi-sdk 29)
  - Rust 1.98.0 with `wasm32-wasip1` and `wasm32-unknown-unknown` targets
  - Node.js 24+, Yarn 4+
  - *(Note: `@muabase/headless-sdk` lives in `sdk/headless-sdk` in this workspace.)*

### Compilation
```sh
git submodule update --init --recursive
# Optional: nix develop
cmake -G Ninja -S . -B build -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=build/psidk
cmake --build build -j "$(nproc)"
ctest --test-dir build -j "$(nproc)" --output-on-failure
cmake --install build
```

## macOS (Apple Silicon) Prerequisites

To build **Muabase** natively on macOS (Apple Silicon / M-series CPUs) without Nix:

1. Install Homebrew dependencies:

```bash
brew install binaryen yarn node wasm-pack
```

2. Install Rust from <https://www.rust-lang.org/tools/install>:
   - If you installed Rust via Homebrew, uninstall it first.
   - Ensure `~/.cargo/bin` is on your `PATH`.
   - Install WebAssembly targets for Rust:

```bash
rustup target add wasm32-unknown-unknown wasm32-wasip1
```

3. Install WASI SDK 29.0 from <https://github.com/WebAssembly/wasi-sdk/releases> and set `WASI_SDK_PREFIX` to the extracted directory.

4. Build and export `icu4c`:

```bash
git clone https://github.com/unicode-org/icu
cd icu/icu4c/source
./configure
make
export ICU_LIBRARY_DIR="$PWD/lib"
export DYLD_LIBRARY_PATH="$DYLD_LIBRARY_PATH:$ICU_LIBRARY_DIR"
```
