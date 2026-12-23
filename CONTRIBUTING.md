# Contributing to Muabase

Thank you for your interest in contributing to **Muabase**! This guide covers local setup, coding standards, fast verification checks, and pull request expectations.

## Development Environment

### Recommended: Nix Flake
If you have Nix with flakes enabled, enter the pinned development shell from the repository root:

```bash
nix develop
```

### Manual Setup
- **Linux (Ubuntu 22.04 / 24.04 / WSL2):** Clang 16+, CMake 3.22+, Make 4.3+, Boost, ICU, OpenSSL, `binaryen`, `WASI_SDK_PREFIX` (wasi-sdk 29), Rust 1.98.0 (`wasm32-wasip1`, `wasm32-unknown-unknown`), Node.js 20+ (`Node.js 24+` for full builds matching `flake.nix`), and Yarn 4 via Corepack (`corepack enable`).
- **macOS (Apple Silicon):** See [doc/BUILD_FROM_SOURCE.md](doc/BUILD_FROM_SOURCE.md#macos-apple-silicon-prerequisites).

Initialize submodules before building native C++ components:

```bash
git submodule update --init --recursive
```

## Fast Local Checks

If you have [`just`](https://just.systems) installed, run all fast checks with `just check` (or individual recipes: `just test-tools`, `just test-rust`, `just test-sdk`, `just test-db`, `just pack-npm`). Otherwise, run the lightweight checks directly:

```bash
# 1. Offline tools, checkpoint anchor, Merkle verifier, npm pack, and slug/quickstart drift guards
node --test tools/test-*.mjs

# 2. Rust muabase_core, muabase_test, and 15 protocol service native invariant suites
cargo test --manifest-path rust/Cargo.toml -p muabase_core -p muabase_test
cargo clippy --manifest-path rust/Cargo.toml -p muabase_core -p muabase_test --all-targets -- -D warnings
cargo test --manifest-path packages/user/Cargo.toml --lib \
  -p claims -p custody -p escrow -p evaluations -p groups -p lease \
  -p netting -p payrails -p riskpool -p tokens -p token-swap -p waqf -p yields
cargo test --manifest-path packages/system/Cargo.toml --lib \
  -p credentials -p staged-tx

# 3. Headless TypeScript SDK typecheck & tests
cd sdk/headless-sdk && npm run typecheck && npm test
```

### Testing Services In-Process (`muabase_test`)

Use `muabase_test::TestContext` to test atomic rollbacks (on `Err` or `panic!`), private-by-default table gates, caller-scoped `#[view]` functions, deterministic time/RNG, and stubbed outbound HTTP without booting `psinode`:

```rust
use muabase_test::TestContext;

let mut ctx = TestContext::new("my-service");
ctx.as_account("alice");
ctx.clock.advance_secs(60);
let res = ctx.with_action_tx::<_, &str, _>(|tx| {
    tx.db.put_json("items", "1", &42u64).unwrap();
    Err("rollback") // automatically reverts `tx.db`
});
assert!(res.is_err());
assert!(ctx.db.get("items", "1").is_none());
```

If you built the native C++ proof tool (`build-native/veritrie-proof-tool`), enforce live C++ Merkle vector verification as well:

```bash
REQUIRE_PROOF_TOOL=1 node --test tools/test-verify-merkle-proof.mjs
```

For full C++/Wasm builds, see [`doc/BUILD_FROM_SOURCE.md`](doc/BUILD_FROM_SOURCE.md).

## Code Style & Conventions

- **Formatting:** Respect [`.editorconfig`](.editorconfig), [`.clang-format`](.clang-format) (C++), `rustfmt` (Rust), and [`packages/prettier.config.cjs`](packages/prettier.config.cjs) / [`packages/eslint.config.mjs`](packages/eslint.config.mjs) (TypeScript/React).
- **Commits:** Use concise Conventional Commits prefixes matching repository history (`fix(scope): ...`, `feat(scope): ...`, `docs(scope): ...`, `refactor(scope): ...`, `chore(scope): ...`).
- **Canonical Service Slugs & Invariants:** Any change touching Wasm service slugs, SDK builders, Studio UI, `llms.txt`, `compliance.md`, or quickstarts must keep `node --test tools/test-quickstarts.mjs` passing.
- **Documentation:** Update relevant guides in `doc/`, `README.md`, or `llms.txt` when changing public actions, schemas, or CLI flags.

## Pull Request Checklist

1. Keep pull requests focused on a single concern or module.
2. Add or update unit/BDD tests for behavioral changes and bug fixes.
3. Ensure no secrets, `.env` files, `.pem` keys, or build artifacts are committed.
4. Fill out the PR template describing the motivation, verification steps, and any invariant or schema impacts.
