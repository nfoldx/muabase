# Muabase polyglot developer task runner (https://just.systems)
# Uses Ninja automatically when installed and falls back to Unix Makefiles.

set shell := ["bash", "-euo", "pipefail", "-c"]

# List available recipes
default:
    @just --list

# Run all fast local checks (tools, drift guards, Rust core, SDK, and C++ VeriTrie)
check: test-db test-tools-live test-rust test-sdk

# Run Node CLI, MCP, codegen, LaTeX, quickstart drift guards, and npm pack tests
test-tools:
    node --test tools/test-*.mjs

# Run Node tool tests with live C++ veritrie.state_proof.v1 proof vectors (requires build-db)
test-tools-live: build-db
    REQUIRE_PROOF_TOOL=1 node --test tools/test-*.mjs

# Run Rust muabase_core, muabase_test, and all 15 protocol service native unit suites + clippy
test-rust:
    cargo test --manifest-path rust/Cargo.toml -p muabase_core -p muabase_test
    cargo clippy --manifest-path rust/Cargo.toml -p muabase_core -p muabase_test --all-targets -- -D warnings
    cargo test --manifest-path packages/user/Cargo.toml --lib -p claims -p custody -p escrow -p evaluations -p groups -p lease -p netting -p payrails -p riskpool -p tokens -p token-swap -p waqf -p yields
    cargo test --manifest-path packages/system/Cargo.toml --lib -p credentials -p staged-tx

# Install devDependencies if missing, typecheck, and test @muabase/headless-sdk
test-sdk:
    @if [ ! -x sdk/headless-sdk/node_modules/.bin/tsc ]; then npm --prefix sdk/headless-sdk install --no-audit --no-fund; fi
    npm --prefix sdk/headless-sdk run typecheck
    npm --prefix sdk/headless-sdk test

# Build standalone C++20 VeriTrie library, BDD suites, proof tool, and benchmarks
build-db:
    @gen=""; command -v ninja >/dev/null 2>&1 && gen="-G Ninja"; \
    veritrie_dir="libraries/veritrie"; \
    if [ ! -f "${veritrie_dir}/CMakeLists.txt" ] && [ -f "../veritrie/CMakeLists.txt" ]; then veritrie_dir="../veritrie"; fi; \
    cmake ${gen} -S "${veritrie_dir}" -B build-native \
      -DCMAKE_BUILD_TYPE=Release \
      -DVERITRIE_BUILD_BENCH=ON
    cmake --build build-native -j

# Build and run all C++20 VeriTrie BDD suites
test-db: build-db
    ctest --test-dir build-native --output-on-failure

# Run fast JSON smoke benchmarks for storage and realtime fanout
bench-db: build-db
    ./build-native/veritrie_bench --fast --json
    ./build-native/realtime_fanout_bench --fast --json

# Stage and verify isolated npm tarballs for @muabase/headless-sdk, @muabase/mcp, and @muabase/cli
pack-npm:
    @if [ ! -x sdk/headless-sdk/node_modules/.bin/tsc ]; then npm --prefix sdk/headless-sdk install --no-audit --no-fund; fi
    node --test tools/test-npm-pack.mjs

# Dry-run npm publish for all three @muabase packages
publish-npm-dry-run: pack-npm
    for pkg in sdk/headless-sdk tools/muabase-mcp tools/muabase-cli; do \
      (cd "${pkg}" && npm run build && npm publish --access public --dry-run); \
    done

# Full psinode + Wasm services build (requires Nix devShell or manual prerequisites)
build-full:
    @gen=""; command -v ninja >/dev/null 2>&1 && gen="-G Ninja"; \
    cmake ${gen} -S . -B build -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=build/psidk
    cmake --build build -j "$(nproc)"
    ctest --test-dir build -j "$(nproc)" --output-on-failure

# Launch local Muabase dev workflow (pass extra flags after `--`)
dev *ARGS:
    node tools/muabase-cli/bin/muabase.mjs dev {{ARGS}}

# Regenerate llms-full.txt from canonical docs, manifests, blueprints, SDK, and core interfaces
llms-full:
    node tools/generate-llms-full.mjs

# Export upload-ready modular LLM context files into a local directory (for Gemini Gems / NotebookLM)
llm-bundle DIR="/tmp/muabase-llm-bundle":
    node tools/generate-llms-full.mjs --bundle "{{DIR}}"
