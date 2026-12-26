# AGENTS.md — Muabase AI Agent Instructions

Welcome, AI coding agent! This repository is **Muabase**, a verifiable, real-time backend built on `psibase` and verifiable ordered copy-on-write trie storage (`VeriTrie` + `libraries/veritrie`), grounded in the Four-Pillar Architectural Thesis: **Constrain the Machine, Free the Human** (*Ḥawāss*/*Khabar*/*ʿAql* epistemic hygiene across a strict concentric Core–Witness–Edge boundary; Software-as-Free-Speech + Continuous Prudential Proof; Preserved Moral Agency via `IntentPreview`; and Automating Toil to protect human *waqt* and *ʿaql*).

## Quick Orientation

1. **Canonical Machine Context**: Read [`llms.txt`](./llms.txt), [`spec/protocol-manifest.json`](./spec/protocol-manifest.json) (single source of truth for the 15 Wasm service slugs, 30 locale keys, and invariants), and [`blueprints/manifest.json`](./blueprints/manifest.json) (unified capability-tagged reference apps).
2. **Design Convictions & Regulatory Thesis**: Before making architecture, API, product, or trade-off decisions, read [`OPINIONS.md`](./OPINIONS.md) and [`doc/REGULATORY_THESIS.md`](./doc/REGULATORY_THESIS.md) to align with Muabase's durable beliefs (do not silently rewrite `OPINIONS.md` during unrelated feature work; flag tensions instead).
3. **Muabase MCP Server (17 Tools)**: Zero-dependency Model Context Protocol server at [`tools/muabase-mcp/bin/muabase-mcp.mjs`](./tools/muabase-mcp/bin/muabase-mcp.mjs) (pre-configured in [`.mcp.json`](./.mcp.json)). Use `muabase_health`, `muabase_list_services`, `muabase_get_invariants`, `muabase_translate_term`, `muabase_scaffold_app`, `muabase_validate_action`, `muabase_query_graphql`, `muabase_query_sql`, `muabase_call_action`, `muabase_compute_split`, `muabase_preview_intent`, `muabase_check_solvency`, `muabase_hash_evidence`, `muabase_fetch_state_proof`, `muabase_verify_merkle_proof`, `muabase_cloud_manage`, and `muabase_cloud_verify_anchor`.
4. **Unified JSON-First CLI**: [`tools/muabase-cli/bin/muabase.mjs`](./tools/muabase-cli/bin/muabase.mjs) supports `init`, `dev`, `cloud`, `gen`, `doctor --json`, `services --json`, `invariants`, `translate`, `query`, `sql`, `preview`, `call --dry-run`, `split`, `hash`, `mcp`, and `setup` with zero external dependencies.
5. **Agent Skills**: Reusable skills live under [`.agents/skills/`](./.agents/skills/):
   - `.agents/skills/muabase/SKILL.md` — Core Muabase architecture, slugs, invariants, agency rules, and SDK.
   - `.agents/skills/muabase-studio/SKILL.md` — Muabase Studio (`packages/user/Studio/ui`) development & debugging.
   - `.agents/skills/muabase-humanitarian-waqf/SKILL.md` — `ZAKAT_TAMLIK_100` humanitarian corridors, `waqf`, `escrow` Tahkim escrow, and `custody` full-reserve *Amānah* custody.
6. **One-Command Multi-Agent Setup**: See [`doc/AGENT_SETUP.md`](./doc/AGENT_SETUP.md) or run:
   ```bash
   node tools/muabase-cli/bin/muabase.mjs doctor --json
   node tools/muabase-cli/bin/muabase.mjs setup --target all --dry-run
   ```

## Rust-Native Trust-Tiered Architecture & Decisions (`nfoldx`)

Muabase is organized under `github.com/nfoldx` into a strict **Verifiable Core** (`veritrie`, `verivm`, `veripack`) powering the Rust-native **`muanode`** and explicit outer trust tiers:

```mermaid
flowchart LR
    VPack["nfoldx/veripack (Canonical Float-Free Codec)"] --> Node["muanode + muabase_core"]
    VVm["nfoldx/verivm (Stock Wasmtime + Wasmi Oracle)"] --> Node
    VTrie["nfoldx/veritrie (Rust COW-ART + Merkle Proofs)"] --> Node
    Node -->|"state_proof.v1 + MUA1"| Watch["mua-watch (Falsifiable Edge)"]
    Node -->|"proof_receipt.v1"| Attest["mua-attest (Attested Edge)"]
    Node -->|"diff_proof.v1"| Replica["mua-replica (Auditable Replica)"]
```

- **Strict `Veri-` naming:** Reserve `Veri-` strictly for Verifiable Core provable primitives (`veritrie`, `verivm`, `veripack`). Never use `Veri-` on outer tiers (`mua-watch`, `mua-attest`, `mua-replica`) and never use `VeriTime`.
- **Clean cutovers only (zero legacy shims):** `muabase.intent.v1` encodes canonical `VeriPack` bytes + explicit `trust_tier` (`VERIFIABLE`, `FALSIFIABLE`, `ATTESTED`, `ACCOUNTABLE`, `AUDITABLE`, `PROBABILISTIC`, `OPAQUE`). `rust/Cargo.toml` `default-members` runs the 7 Rust-native crates (`mua-attest`, `mua-replica`, `mua-watch`, `muabase-cli`, `muabase_core`, `muanode`, `muatest`).
- **Stock Wasm engines only:** `verivm` wraps stock `wasmtime` (fast path) + stock `wasmi` (oracle) with `wasmparser` float rejection; never fork `libwasmtime`.
- **Verification before committing:**
  ```bash
  cargo test --manifest-path rust/Cargo.toml -j 4
  node --test tools/test-*.mjs
  node tools/generate-llms-full.mjs --check
  ```

## Hard Rules (Never Violate)

- **Never hallucinate Wasm service slugs**: Use only the 15 canonical slugs (`tokens`, `lease`, `staged-tx`, `evals`, `claims`, `riskpool`, `payrails`, `netting`, `yields`, `auth-delg`, `creds`, `waqf`, `escrow`, `custody`, `groups`). `packages/user/Branding` remains solely an upstream host-name utility for `Homepage`/`Supervisor`/`Sites` and is not a canonical protocol service. Never use presentation terms (`ijarah`, `bayyinah`, `takaful`, `zakat_vault`) or legacy slugs (`claimcouncil`, `creditclear`, `tokenstream`, `mutualshield`, `takaful`, `auth-delegate`, `ext-vault`, `settle`, `guilds`, `subgroups`, `fractals`, or upstream `Branding` as a protocol service).
- **Reserve `"institutional"` for the off-chain presentation locale**: Never split crates, SDK modules, directories, or docs into `institutional` vs. `non-institutional` silos. Organize code by architectural layer and canonical service slug, and tag reference apps by capability in `blueprints/manifest.json`.
- **Exact integer units**: Never pass raw floats into `{ value }` or minor-unit cent fields; use deterministic `u128` fixed-point integer math in `yields` (zero `f64`).
- **Hardcoded invariants**: `tangibleRatioBps >= 5100` (with accredited `rwa-appraiser` attestation), `witnessQuorum >= 2` (Circle-governed `domain_badge` witnesses only), `protocolFeeDeduction === 0` for `ZAKAT_TAMLIK_100` with verified *Qabd* receipt, `protocolSaasFeeBps <= 500`, 64-hex-char SHA-256 digests with zero PII on-chain, `charitySinkAccount` defaults to `"charity"`, full-reserve `custody` solvency (`verified_reserve >= total_liabilities` with `FROZEN_SHORTFALL` / `FROZEN_STALE` keeping user exits open) and *Taṭhīr* 100% purification to `"charity"`, and explicit `intent_hash` (`muabase.intent.v1`).
- **Agency, Anti-Coercion & Toil-Automation Rule**: Every app, UI, SDK helper, and agent workflow MUST:
  1. Push commercial, custodial, and privacy invariants into deterministic Wasm transitions (never UI-only promises) within the concentric Core–Witness–Edge boundary;
  2. Surface a deterministic pre-flight `IntentPreview` (`muabase.intent.v1`, separating *What the System Guarantees* from *What You Are Choosing*) and pass an explicit caller-supplied `intent_hash` (`64-hex`) before every consequential or irreversible user signature;
  3. Never rank humans (`evals` ranks 32-byte artifact digests only; `creds` issues Circle-governed domain badges only — ban global numeric `trust_score` / `precision_score`) and never inject dark patterns, engagement feeds, pre-checked opt-ins, or silent financial defaults;
  4. Automate mechanical, evidentiary, accounting, and compliance toil in Wasm/SDK tooling so the machine handles the drudgery while protecting human *waqt* (time) and *ʿaql* (intellect) for worship, stewardship, and meaningful work.
- **Run drift & invariant tests before finishing**:
  ```bash
  node --test tools/test-*.mjs
  ```

## Split Changes, Then Clean Up What Was Touched

Applies by default, without being asked, whenever work ends in git commits or jj changes. It shapes local changes only: it does not authorize pushing, opening or updating a PR, or rewriting commits already under review.

### 1. Split on pithy descriptions

- One reviewable behavior per change. If the one-line description needs "and" or "also", split the change.
- **Description:** the title states the behavior change; the body gives the why and links the evidence. Leave out narration of mechanics the diff already shows.
- Keep changes independent where they can be. Stack only when one change depends on another or stacking lowers review overhead.

### 2. Minimal behavior-driven support, where appropriate

Each change carries the smallest test, benchmark, doc, or diagram that witnesses its behavior: any of them, or none.

- **Test:** observable behavior changed. Assert the behavior, not the implementation.
- **Benchmark:** the change makes a performance claim.
- **Doc or diagram:** a user-facing contract or the system topology changed.
- **None:** no behavior changed (rename, move, pure refactor), or existing coverage already witnesses it.

Extend an existing test, doc, or diagram when one covers the area; add a new one only when none does.

### 3. Cleanup pass afterwards

- Once the split is done, sweep the files and symbols this work touched for stale tech debt and redundancy: dead code, obsolete TODOs, flags, and comments, duplicated helpers, unused deps, stale docs, and departures from the recommended practices of the language and directory.
- Cleanup is behavior-preserving and goes in its own change(s), never mixed into a behavior change.
- Remove something only with a witness that it is unused: a repo-wide search (e.g., `rg` or symbol reference lookup) with no matches, plus a passing build and tests.
- Anything outside the touched scope, or that would change behavior, is reported as a suggestion rather than done.
