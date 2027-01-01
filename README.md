<div align="center">
  <h1>Muabase</h1>
  <p><strong>Verifiable, Real-Time Backend &mdash; Server, DB &amp; Consensus in One</strong></p>
  <p><em>Zero Plumbing &bull; In-Memory Speed, Consensus Truth &bull; Non-Extractive Apps Users Can Verify and Own</em></p>
  <p>
    <a href="https://www.npmjs.com/package/@muabase/sdk"><img src="https://img.shields.io/npm/v/@muabase/sdk?label=%40muabase%2Fsdk" alt="npm @muabase/sdk" /></a>
    <a href="https://www.npmjs.com/package/@muabase/cli"><img src="https://img.shields.io/npm/v/@muabase/cli?label=%40muabase%2Fcli" alt="npm @muabase/cli" /></a>
    <a href="https://www.npmjs.com/package/@muabase/mcp"><img src="https://img.shields.io/npm/v/@muabase/mcp?label=%40muabase%2Fmcp" alt="npm @muabase/mcp" /></a>
    <a href="https://crates.io/crates/veritrie"><img src="https://img.shields.io/crates/v/veritrie?label=veritrie" alt="crates.io veritrie" /></a>
    <a href="https://crates.io/crates/verivm"><img src="https://img.shields.io/crates/v/verivm?label=verivm" alt="crates.io verivm" /></a>
    <a href="https://crates.io/crates/veripack"><img src="https://img.shields.io/crates/v/veripack?label=veripack" alt="crates.io veripack" /></a>
  </p>
  <p>
    <a href="#overview">Overview</a> &bull;
    <a href="#trade-offs">Trade-offs</a> &bull;
    <a href="#execution-modes">Execution Modes</a> &bull;
    <a href="#quickstart">Quickstart</a> &bull;
    <a href="#protocol-services">Protocol Services</a> &bull;
    <a href="#reference-blueprints">Blueprints</a> &bull;
    <a href="#agent-tooling">Agent Tooling</a> &bull;
    <a href="#documentation">Docs</a>
  </p>
</div>

---

## Overview

**Muabase** fuses a deterministic WebAssembly runtime (`VeriVM` on stock `wasmtime` + `wasmi` fraud-proof oracle), verifiable persistent trie storage (`VeriTrie` COW-ART + DWAL + `ExitCritical` pool), canonical float-free serialization (`VeriPack`), offline SHA-256 Merkle proofs (`veritrie.state_proof.v1` / `diff_proof.v1`), and tiered consensus into a single Rust-native node binary (`muanode`) paired with an optional outer-tier async edge (`mua-edge`). Frontends connect directly to `muanode` via live SQL-style queries (`useMuabaseSql`), GraphQL, Server-Sent Events (`useMuabaseTable`), and signed actions—**zero plumbing**, with no intermediate app server, ORM, cache, chain indexer, or per-table SQL RLS policy sprawl.

```mermaid
flowchart LR
    Clients["Web &amp; Mobile Apps\n(@muabase/sdk · IntentPreview · Live SQL · GraphQL · SSE · WS)"] --> Node
    Clients <-->|"OPAQUE Presence &amp; Presigned R2/S3"| Edge["mua-edge (Outer Async Edge)\nWebhooks · Cron · Zero-PII Email · R2 SigV4 · OPAQUE WS"]

    subgraph Node ["Single muanode Binary (Verifiable Core)"]
        Wasm["15 Deterministic Wasm Services on VeriVM\n(Private-by-Default #[view] Gates + custody)"]
        Storage["VeriTrie (nfoldx/veritrie)\n(COW-ART Trie + DWAL + Offline Merkle Proofs)"]
        Sites["Consensus-Anchored Signing &amp; Treasury UIs\n(Verifiable Frontends · Isolated Key Origins)"]
        Trust["Continuous Verifiability\ndev &rarr; anchored (prod default) &rarr; witnessed &rarr; federated (3f+1)"]
        Wasm <--> Storage
    end

    Node -->|"veritrie.diff_proof.v1 SSE"| Edge
    Node --> Rails["External Settlement &amp; Anchors\n(Stripe Connect · EVM Safe · Taproot · Solana Squads · transparency_log / L1)"]
```

### Why Muabase

Deterministic, verifiable software is notoriously hard to build and expensive to operate. General-purpose blockchains impose multi-second finality, volatile gas tokens, external subgraphs, and multi-node clusters from day one; conventional multi-tier backends iterate faster, but trap settlement logic, audit trails, and custody controls inside brittle app servers, caches, and webhook pipelines that users have to trust blindly.

Muabase delivers **zero-plumbing, in-memory speed with consensus truth** so real-world apps get verifiable guarantees without the usual operational tax:

- **Zero plumbing &amp; fast determinism:** One node binary replaces your app server, ORM, cache, webhook glue, and chain indexer (`29.84 µs` p50 proof generation, `56.48 µs` p50 offline verification in `VeriTrie` benchmarks; see [bench/README.md](bench/README.md)), using bounded resource quotas instead of a volatile gas token, `u128` fixed-point math, and 15 reusable Wasm primitives exposed directly to TypeScript.
- **Automate compliance &amp; accounting toil in code—not corporate promises:** Deterministic Wasm enforces capped commercial fee ceilings (`<= 500 bps` SaaS / `93/4/3` default), zero-fee `100%` pass-through disbursements, full-reserve segregated custody with live Merkle Proof of Solvency (`custody`), explicit pre-flight `IntentPreview` consequence receipts (`muabase.intent.v1` + `intent_hash`), dual-witness SHA-256 attestations, zero-PII commitments, zero people-ranking, and charity-sink penalty routing—eliminating fragile reconciliation plumbing so users never rely on operator goodwill.
- **End-to-end verifiable apps—closing the mutable-CDN frontend hole:** An auditable backend fronted by a mutable CDN still lets an operator or compromised deploy silently swap what users see and sign. Muabase can serve critical signing interfaces and public treasury dashboards directly from consensus-anchored state with isolated key-signing origins—so the UI is as verifiable as the ledger behind it ([verifiable frontends &amp; gateway trust model](doc/src/default-apps/sites.md)).
- **Continuous verifiability from prototype to federation:** Start locally on one node (`--mode dev`), graduate to auditable production ledgers with periodic Merkle checkpoints (`--mode anchored`, production default), add live independent witnesses (`--mode witnessed` via `mua-watch`/`mua-attest`/`mua-replica`), or opt into multi-org `3f + 1` Byzantine consensus (`--mode federated`) by flag—preserving unbroken cryptographic history, identical `VeriTrie` roots, offline proofs, and Wasm invariants without a trust cliff or custody migration, paired orthogonally with `self-hosted`, `managed`, or `hybrid` hosting.

> **Design philosophy &amp; thesis:** The architectural convictions behind Muabase—*"Constrain the Machine, Free the Human"*, continuous prudential proof vs. paper licensing, and the *Fiqh al-Mu‘amalat* methodology—are documented separately in [OPINIONS.md](OPINIONS.md), [doc/REGULATORY_THESIS.md](doc/REGULATORY_THESIS.md), and [compliance.md](compliance.md).

---

## Trade-offs

Muabase aims to win mainstream app, marketplace, community, and institutional builders over from conventional stacks by closing everyday developer-experience gaps—while **never compromising what it stands for**: deterministic Wasm state transitions with `IntentPreview`, private-by-default `#[view]` gates instead of client-direct table mutations, exact integer math, offline Merkle proofs, zero native gas tokens, zero on-chain PII, and zero human leaderboards.

Credible neutrality means separating **where alternatives lead today** (including maturity gaps Muabase is actively closing) from **deliberate architectural boundaries** where another tool remains the right fit:

| Stack | Where That Stack Leads Today (or Fits by Design) | Why Switch to Muabase (Today &amp; Trajectory) |
| :--- | :--- | :--- |
| **Supabase / Firebase** | **Today:** Global multi-region managed edge hosting and turnkey hosted Postgres/Auth ecosystems.<br/>**By design:** Unconstrained client-direct CRUD (`INSERT`/`UPDATE` + per-table SQL RLS) for single-operator apps that do not need counterparty verifiability. | Muabase delivers **Supabase-grade backend ergonomics without blind BaaS trust, vendor lock-in, or per-table SQL RLS sprawl**: 1-call **Google/Apple/Supabase-to-passkey onboarding** + **scoped ephemeral session keys** (prompt-free low-stakes writes with mandatory WebAuthn + `IntentPreview` step-up on consequential/financial actions), gasless sponsor budgets (`creds`), live SQL (`SELECT`, `INNER`/`LEFT JOIN`, exact-integer `COUNT`/`SUM`/`MIN`/`MAX` + `GROUP BY`, `TableAbi` secondary-index scans) &amp; GraphQL over **private-by-default tables with Rust `#[view]` gates**, off-chain **`mua-edge`** (`diff_proof`-verified webhooks with async retries &amp; dead-letter queue, cron, transactional email, S3/R2 SigV4 presigning, and native bidirectional WebSocket `OPAQUE` Realtime Presence &amp; Broadcast), verifiable S3/R2 blob helpers (`@muabase/headless-sdk/storage`), `schema-diff` / DWAL preview `branch` DX, turnkey Docker/Compose packaging, and **Verifiable Managed Cloud (`muabase.cloud.v1`)** (zero-crypto `transparency_log` default anchoring, self-hosted `--anchor-target none`, isolated `sites`/`supervisor.{{root}}` origins, and **1-command `VeriTrie` cryptographic exit**). |
| **SpacetimeDB** | **Today:** Low-latency managed cloud hosting and game-engine SDKs (Unity/Unreal/C#).<br/>**By design:** Maximum unverified single-server mutable tick rates (e.g., MMO physics or ephemeral spatial loops) without disk-sync or Merkle hashing overhead. | Muabase shares the **zero-middleware Wasm-in-database model and live SQL-style reactive subscriptions** (`SELECT`, bounded `INNER`/`LEFT JOIN`, exact-integer `COUNT`/`SUM`/`GROUP BY` over `public` tables &amp; `#[view]`s, zero RLS), and adds what mutable game backends omit by design: **offline-verifiable Merkle receipts** (`29.84 µs` p50 prove / `56.48 µs` p50 verify), consensus-anchored signing UIs that close the mutable-CDN hole, exact-integer financial/custody invariants, and continuous verifiability (`anchored` &rarr; `witnessed` &rarr; anti-theater Hybrid `3f + 1` `federated`) with portable snapshot exit. |
| **Ethereum / EVM L2s · Solana** | **By design:** Permissionless composability across thousands of public DeFi contracts, global AMM liquidity pools, and token-incentivized decentralized validator networks. | By conviction, Muabase **refuses volatile gas tokens and speculative tokenomics**—giving applications **consensus truth and cryptographic proofs with Web2 UX**: passkey sign-in + ephemeral session keys, sub-millisecond reads, built-in live SQL-style, GraphQL &amp; SSE queries (no external indexers/subgraphs), consensus-anchored signing UIs, and single-binary or Managed Cloud day-2 ops. When global liquidity or fiat payouts are needed, `payrails` settles directly to **Stripe Connect**, EVM Safe, Solana Squads, or Bitcoin Taproot. |
| **PostgreSQL / DuckDB** | **Today:** Arbitrary relational SQL (CTEs, window functions, `AVG`/float analytics, multi-table query planners) and >100 GB disk-paged OLTP.<br/>**By design:** Multi-TB Private Edge OLAP/BI warehousing, specialized extensions (`PostGIS`, `pgvector`), and high-volume IoT telemetry. | Muabase ships **bounded live transactional SQL &amp; reactive subscriptions** (`muabase.live_sql.v1`: `SELECT`, `<= 2` `INNER`/`LEFT JOIN`s, exact-integer `COUNT`/`SUM`/`MIN`/`MAX` + `GROUP BY`, `CowArt` secondary-index prefix scans, caller-scoped `#[view]`s, zero floats) with cold-segment spill (`segments.cold`)—while deliberately routing writes through deterministic Wasm invariants instead of raw SQL DML, and pairing cleanly with Private Edge Postgres/DuckDB replicas (`mua-replica`) for heavy BI warehousing. |

> **Zero lock-in across local, Managed Cloud, and self-hosted deployments:** Run locally on Node.js 20+ or `muanode` + `mua-edge` (`--mode dev`, or `docker compose -f docker-compose.muabase.yml up`), automate day-2 ops (wildcard `sites` TLS, isolated `supervisor.{{root}}` WebAuthn origins, `veritrie.state_proof.v1` `transparency_log`/L1/L2 anchoring, `segments.cold` backups, and `creds` sponsor budgets) via **Verifiable Managed Cloud (`muabase.cloud.v1`, runnable locally with `muabase cloud serve`)**, or export a verified `muabase.exit_snapshot.v1` bundle in 1 command to restore onto self-hosted `muanode`. Teams can build greenfield with zero middleware or adopt Muabase **incrementally alongside an existing Supabase/Postgres app** for verifiable rankings, creator/club payouts, escrow, endowments, or full-reserve custody.

---

## Trust Modes & Hosting Topologies

`muanode --mode` and Managed Cloud (`muabase.cloud.v1`) separate **trust mode** (`dev` → `anchored` → `witnessed` → `federated`) from **hosting topology** (`self-hosted` | `managed` | `hybrid`)—so apps graduate trust posture with unbroken cryptographic history, state roots, and invariants while forbidding fake single-vendor "managed decentralization":

| Trust Mode | Allowed Hosting | Durability & Consensus | Verifiability | Best For |
| :--- | :--- | :--- | :--- | :--- |
| **Dev** (`--mode dev`) | `self-hosted` | Single-node local DWAL (`127.0.0.1:8080`, producer `"local"`), crash recovery on restart | On-demand `/native/proof/state` | Local dev, single-operator prototypes |
| **Anchored** *(default prod, `--mode anchored --anchor-interval 64`)* | `self-hosted` \| `managed` | Single-operator DWAL + periodic group-commit `fdatasync` + `segments.cold` backup | Periodic `veritrie.state_proof.v1` checkpoints (`tools/checkpoint-anchor.mjs` / `muabase cloud verify-anchor`) | Auditable production ledgers without cluster ceremony |
| **Witnessed** (`--mode witnessed`) | `self-hosted` \| `hybrid` *(no `managed`-only)* | Single-operator sequencer + live independent external witnesses (`mua-watch`, `mua-attest`, `mua-replica`) | Continuous `veritrie.diff_proof.v1` verification & equivocation alarms + periodic checkpoints | Fast single-sequencer UX with independent live auditing (CPA, Shariah board, partner orgs) |
| **Federated** (`--mode federated`, `3f + 1`) | `self-hosted` \| `hybrid` *(no `managed`-only)* | `3f + 1` Byzantine validator quorum (`N >= 4`) + Joint Consensus; anti-theater guard blocks single-operator/provider quorum (`external >= floor(2N/3) + 1`) | Per-block sealed Merkle root + external L1/L2 anchors + portable `export-snapshot` exit | Multi-party adversarial markets, escrow, endowments, corridors |

See [bench/README.md](bench/README.md) for reproducible in-process `VeriTrie` throughput, SSE fanout, and Merkle latency benchmarks across these sealing profiles.

---

## Quickstart

### Two Adoption Paths

1. **TypeScript-only path (no Rust required):** Compose the 15 built-in Wasm services directly from Next.js, Vite, or React Native using `@muabase/headless-sdk` and the zero-dependency CLI.
2. **Custom Wasm path:** Write custom Rust Wasm services with private-by-default tables (`#[table(..., public)]` to opt in), caller-scoped `#[view]` readers, and strict TypeScript client codegen (`muabase gen`).

All scaffolding, invariant checks, split math, evidence hashing, typed client generation, Managed Cloud preflight/exit tooling, and MCP tools run immediately with **Node.js 20+** and zero external runtime dependencies:

```bash
# 1. Scaffold a zero-middleware app (saas-starter, rental, dining, coop, forecasting, humanitarian, waqf, escrow, amanah, blank)
node tools/muabase-cli/bin/muabase.mjs init ./my-app --template saas-starter

# 2. Verify environment, canonical catalog, MCP server handshake, and node connectivity
node tools/muabase-cli/bin/muabase.mjs doctor --json

# 3. Boot or preview local Rust-native muanode + mua-edge + Studio + file watcher (auto-falls back to Docker Compose)
node tools/muabase-cli/bin/muabase.mjs dev ./my-app --mode dev --port 8080 --edge-port 8085 --dry-run

# 4. Run a local muabase.cloud.v1 control plane, provision, and verify 1-command exit snapshot
node tools/muabase-cli/bin/muabase.mjs cloud serve --host 127.0.0.1 --port 8787 --dry-run
node tools/muabase-cli/bin/muabase.mjs cloud init ./my-app --mode anchored --hosting managed --custody-mode SHURA_CO_CUSTODY
node tools/muabase-cli/bin/muabase.mjs cloud provision --config ./my-app/muabase.cloud.json --dry-run --json
node tools/muabase-cli/bin/muabase.mjs cloud export-snapshot --config ./my-app/muabase.cloud.json --out ./exit.json --dry-run --json
```

> **Native runtime &amp; container packaging:** Offline CLI, MCP, codegen, and proof-verification workflows require only Node.js 20+. Booting the live Rust-native stack locally uses compiled `muanode` and `mua-edge` binaries (`cargo build --release --manifest-path rust/Cargo.toml --bin muanode --bin mua-edge --bin muabase`) or falls back cleanly to [`docker-compose.muabase.yml`](docker-compose.muabase.yml) built from [`Dockerfile.muabase`](Dockerfile.muabase) and released via [`.github/workflows/release-psinode.yml`](.github/workflows/release-psinode.yml).

Connect a TypeScript/React frontend using `@muabase/headless-sdk` (workspace: `sdk/headless-sdk`):

```typescript
import { createMuabaseClient } from "@muabase/headless-sdk";

export const client = createMuabaseClient({
  endpoint: "http://localhost:8080",
  locale: "institutional", // or "muamalat" (see compliance.md)
});
```

### Migrating from Supabase / OAuth Apps

Existing Google, Apple, or Supabase Auth apps can onboard users onto Muabase in one call—without password resets or putting emails/raw OAuth IDs on-chain. `migrateOAuthAccount` verifies the session JWT, binds a browser passkey from `navigator.credentials.create()`, and issues a recallable account badge:

```typescript
import { migrateOAuthAccount } from "@muabase/headless-sdk/auth";

await migrateOAuthAccount(client, {
  provider: "supabase", // or "google" | "apple" | "oidc"
  idToken: supabaseSessionJwt,
  appSalt: process.env.MUABASE_OAUTH_SALT!,
  account: "alice",
  recoveryAccount: "alice-guardian",
  passkey: webAuthnCredential,
  allowedServices: ["evals", "staged-tx", "groups", "lease"],
});
```

See [blueprints/beli-competitor.md](blueprints/beli-competitor.md) for a full end-to-end walkthrough covering OAuth-to-passkey onboarding, CDN photo fingerprints, collaborative guides, and pairwise rankings.

For custom Rust Wasm services, generate a `tsc --strict` client with branded integer units (`Cents`, `Bps`, `TokenUnits4`, `Hex32`), diff ABI migrations, and fork isolated preview branches:

```bash
node tools/muabase-cli/bin/muabase.mjs gen ./service.abi.json --out ./src/generated
node tools/muabase-cli/bin/muabase.mjs schema-diff ./old.abi.json ./new.abi.json --json
node tools/muabase-cli/bin/muabase.mjs branch pr-42 ./.muabase/data --out ./.muabase/branches/pr-42 --json
```

---

## Protocol Services

Muabase composes **15 canonical Wasm service slugs** (`tokens`, `lease`, `staged-tx`, `evals`, `claims`, `riskpool`, `payrails`, `netting`, `yields`, `auth-delg`, `creds`, `waqf`, `escrow`, `custody`, `groups`), grouped below by architectural capability:

### Commerce & Settlement

| Wasm Slug | Canonical Keys | Core State-Transition Guarantees |
| :--- | :--- | :--- |
| `"payrails"` | `` `payrails` ``, `` `zakat_tamlik` ``, `` `sadaqah_tip` `` | 0-key settlement intents for Bitcoin Taproot, EVM Safe, Solana Squads, and Stripe Connect (`COMMERCIAL_93_4_3` governed `<= 500 bps` SaaS ceiling; `ZAKAT_TAMLIK_100` with `protocolFeeDeduction === 0`, verified *Qabd*, explicit `settlement_track` & `intent_hash`). |
| `"netting"` | `` `netting` ``, `` `liquidity_bridge` ``, `` `fx_bridge` `` | On-chain bilateral B2B invoice set-off (`executeBilateralNetting`), `amanah-custodian` / `clearing_audit_hash` credit limits, and non-custodial bridge liquidity desk discovery. |
| `"escrow"` | `` `escrow` `` | Scholar-attested (`shariah-reviewer`) template pinning, zero-plaintext B2B commitment hashes, `SELF_CUSTODY` (`tokens`) or `custody` (`ESCROW_ADL`) settlement, `intent_hash`, dispute freeze, and 2-of-3 *Tahkim* arbitration. |
| `"lease"` | `` `lease` ``, `` `equity_lease` ``, `` `charity_sink` `` | Fixed usufruct leases and progressive buyouts (`protocol_saas_fee_bps <= 500`, `intent_hash`); reimburses proven direct damage via bilateral consent or `claims::getTriageReceipt` and routes 100% of punitive surcharges to `charitySinkAccount` (`"charity"`). |

### Custody, Assets, Yield & Risk

| Wasm Slug | Canonical Keys | Core State-Transition Guarantees |
| :--- | :--- | :--- |
| `"custody"` | `` `amanah_custody` ``, `` `shura_cocustody` ``, `` `solvency_proof` ``, `` `tathir_purification` ``, `` `mirath_recovery` `` | Full-reserve 7-compartment custody (`WADIAH_DEPOSIT`, `ZAKAT_TRUST`, `WAQF_CORPUS`, `TAKAFUL_POOL`, `ESCROW_ADL`, `OPERATOR_OPS`, `CHARITY_SINK`), live CPA Merkle Proof of Solvency (`FROZEN_SHORTFALL`/`FROZEN_STALE` keep user exits open), *Taṭhīr* float purification to `"charity"`, and 2-of-3 *Shura*/*Mīrāth* recovery (`UNILATERAL_USER_EXIT`). |
| `"tokens"` | `` `asset_pool` ``, `` `tangible_floor` ``, `` `priority_window` `` | RWA / Series LLC pool registry; enforces `tangibleRatioBps >= 5100` with active `"rwa-appraiser"` attestation, optional `required_domain_badge`, and 24h co-owner pre-emption (`priorityWindowSec`). |
| `"yields"` | `` `principal_lock` `` | Continuous half-life vesting streams (`StreamTable`) using deterministic `u128` fixed-point math (zero `f64`), composed with `custody` and `auth-delg`. |
| `"riskpool"` | `` `risk_pool` `` | Member-owned mutual loss-sharing pool funded by the 4% commercial split with `claims` `TriageReceipt` payouts and epoch surplus distribution (`distributeSurplus`). |
| `"waqf"` | `` `waqf` `` | Corpus-locked perpetual endowments with donor *shurut* period caps, explicit `intent_hash` & `include_proposer_approval`, quorum/`cpa-auditor` yield attestation, and 2-of-3 board key recovery. |

### Verification, Disputes & Ranking

| Wasm Slug | Canonical Keys | Core State-Transition Guarantees |
| :--- | :--- | :--- |
| `"staged-tx"` | `` `evidence_gate` ``, `` `asnaf_gate` ``, `` `remittance` ``, `` `intent_preview` `` | Tenant-isolated 2-witness SHA-256 evidence attestations (`witnessQuorum >= 2`, `conflict_set` recusal), explicit `proposeExplicit` / `intent_hash` proposals, and zero-PII humanitarian + *Qabd* verification (`confirmQabdReceipt`). |
| `"claims"` | `` `claim_council` `` | Tenant-isolated *k*-of-*n* peer triage over evidence digests emitting pull-based `TriageReceipt`s with voter recusal and conservative amount caps. |
| `"evals"` | `` `evals` `` | Tenant-isolated Schulze Condorcet pairwise ranking strictly over 32-byte artifact digests and off-chain tally receipt anchoring (people are never ranked). |

### Identity & Governance

| Wasm Slug | Canonical Keys | Core State-Transition Guarantees |
| :--- | :--- | :--- |
| `"creds"` | `` `domain_badge` `` | Circle-governed accredited domain competence badges (`humanitarian-verifier`, `cpa-auditor`, `shariah-reviewer`, `rwa-appraiser`, `amanah-custodian`), evidence-backed badge recall (`revokeDomainBadgeByRecall`), and anti-Sybil onboarding quotas (zero global numeric person-scoring). |
| `"groups"` | `` `group` ``, `` `circle` `` | Fractal concentric Groups (`MAX_CONCENTRIC_DEPTH = 8`) and bounded 3–7 peer Circles (`1–64`), scoped `auth-dyn` policies (`bindAuthPolicy`), evidence-gated recall (`>= 2`), and opt-in *Shura* delegation. |
| `"auth-delg"` | `` `principal_lock` `` | Account-level principal preservation policies (`setEndowmentPolicy` with `intent_hash`), timelocked scholar-attested target migration (`proposeTargetMigration`/`executeTargetMigration`), and scoped WebAuthn P-256 passkey management. |

> **Dual-Locale Presentation:** Service slugs and action ABIs remain neutral and permanent across all deployments. Off-chain dictionaries in `@muabase/headless-sdk` and [`spec/protocol-manifest.json`](spec/protocol-manifest.json) render 30 canonical keys in either `"institutional"` or `"muamalat"` (*Fiqh al-Mu‘amalat* / AAOIFI) prose—see [compliance.md](compliance.md) for formal jurisprudence mappings.

---

## Security, Custody & Regulatory Design Profile

- **Zero Operator Keys in Open-Source Core:** Protocol authors hold **0 keys**, extract **0 rent**, and ship verification primitives with no native gas or speculative governance token.
- **Pluggable Custody & Continuous Solvency Proof:** Deployments declare `SELF_CUSTODY` (client-held keys), `SHURA_CO_CUSTODY` (2-of-3 User + Custodian + Guardian Circle with unilateral user exit and estate recovery), or `WADIAH_TRUST` (7 anti-commingling compartments + live CPA Merkle Proof of Solvency + automatic shortfall/stale freeze keeping user exits open + `100%` float purification to `"charity"`).
- **Zero PII on-chain & Badge-Only Governance:** State stores salted 32-byte SHA-256 commitments and attestation receipts; personal identity stays off-chain in selective-disclosure envelopes. People are never ranked numerically.
- **Explicit Pre-Flight Intent (`muabase.intent.v1`):** Consequential actions render a deterministic `IntentPreview` separating guaranteed system invariants from user choices and require an explicit caller-supplied `intent_hash` (`64-hex`).

*Not legal advice:* See [doc/REGULATORY_THESIS.md](doc/REGULATORY_THESIS.md) and [OPINIONS.md](OPINIONS.md) for the architectural and regulatory thesis; formal legal classification depends on deployment jurisdiction and operator conduct.

---

## Compose Any App (Capability -> General Primitive)

Build any bespoke domain app by composing thin app-owned helpers directly over Muabase's 15 canonical Wasm services and horizontal `@muabase/headless-sdk` utilities (zero vertical SDK lock-in):

| App Capability | General Muabase Primitives & Horizontal SDK Helpers | Core Wasm Services |
| :--- | :--- | :--- |
| **OAuth -> Passkeys, Session Keys & Gasless UX** | `migrateOAuthAccount`, `createEphemeralSessionKey` (low-stakes writes with mandatory WebAuthn + `IntentPreview` step-up), `registerPasskey`, `enableGaslessActions` | `auth-delg`, `creds` |
| **Off-Chain Webhooks, Cron, Email & S3/R2 Blobs** | `mua-edge` (`diff_proof`-verified webhooks with persistent JSONL delivery log, async retry + dead-letter queue, cron, zero-PII email workers, SigV4 presigner), `uploadVerifiedBlob`, `uploadEncryptedBlob`, `fetchVerifiedBlob` | `mua-edge`, SDK `storage` |
| **Durable Diff Streams & Ephemeral Presence** | Streaming `/native/events/diff` (`veritrie.diff_proof.v1` + `Last-Event-ID` replay) alongside native bidirectional WebSocket `OPAQUE` `/edge/realtime/ws` rooms (`createEphemeralChannel` with presence eviction & bounded reconnect) | `muanode`, `mua-edge`, SDK `stream` |
| **Collaborative Permissions & Quorums** | Standing Groups, bounded `3–7` peer Circles (`createBoundCircle`), `auth-dyn` bindings, binary recall, private `#[table]` / `#[view]` gates | `groups`, `creds` |
| **Tamper-Evident Pairwise Rankings** | Deterministic SHA-256 object/bytes hashing (`fingerprintArtifact`), pairwise Condorcet tournaments, off-chain tally anchoring (never ranks humans) | `evals` |
| **Splits, Escrow & Non-Custodial Payouts** | Exact cent splits (`computeGovernedCommercialSplitCents`, `centsToQuantity`), pre-flight `IntentPreview`, `<= 500` bps cap, *Tahkim* milestones | `lease`, `payrails`, `escrow` |
| **Segregated Custody & Live Solvency** | `SELF_CUSTODY`, `SHURA_CO_CUSTODY` (timelocked recovery + unilateral exit), or `WADIAH_TRUST` (7 compartments, CPA Merkle solvency, *Taṭhīr*) | `custody`, `waqf` |
| **Continuous Yield Streams & Zero-Fee Netting** | Reserve-smoothed distribution bands (`computeYieldSmoothingBand`), pure `u128` vesting streams (`yields`), bilateral invoice cancellation (`netting`) | `yields`, `netting` |
| **2-Witness Evidence & Peer Triage** | Tenant-isolated `>= 2` witness attestations, conflict-set recusal, bounded *k*-of-*n* repair/claim triage, mutual protection pools | `staged-tx`, `claims`, `riskpool` |
| **Zero-PII Commitments & Offline Proofs** | Canonical JSON/bytes commitments (`fingerprintArtifact`), AES-256-GCM selective disclosure, `veritrie.state_proof.v1` / `diff_proof.v1` | `VeriTrie`, SDK `privacy` & `merkle` |

---

## Reference Blueprints

Reference architectures showing how thin app-owned domain modules compose these same 15 Wasm services and `@muabase/headless-sdk` primitives, tagged by capability in [`blueprints/manifest.json`](blueprints/manifest.json):

| Blueprint | Category | Core Services | Key Guarantees | Guide |
| :--- | :--- | :--- | :--- | :--- |
| **P2P Luxury / Equipment Rental (93%/4%/3% Split)** | `marketplace` | `tokens`, `lease`, `payrails`, `riskpool`, `claims`, `staged-tx`, `creds`, `custody` | `93/4/3` split (`<= 500 bps` SaaS), `>= 5100` bps floor, `rwa-appraiser`, OAuth passkeys & gasless actions, 24h ROFR, 3-peer triage, `charity_sink` | [fashion-guild.md](blueprints/fashion-guild.md) |
| **Verified Dining & Curation (Bayyinah + Condorcet)** | `curation` | `staged-tx`, `evals`, `lease`, `creds`, `payrails`, `groups`, `auth-delg` | OAuth-to-passkey onboarding, gasless receipts, `3–7` guide circles, Wasm Condorcet venue ranking, 93/4/3 supper club splits | [beli-competitor.md](blueprints/beli-competitor.md) |
| **Real Estate & Solar Co-Op + B2B Invoice Netting** | `cooperative` | `tokens`, `yields`, `auth-delg`, `netting`, `custody`, `creds` | `>= 5100` bps tangible backing, full-reserve `custody`, `u128` yield streams, 24h ROFR, `principal_lock`, bilateral netting | [mizanvest.md](blueprints/mizanvest.md) |
| **Positive-Sum Ethical Forecasting (Principal-Protected)** | `forecasting` | `evals`, `yields`, `staged-tx`, `auth-delg`, `creds`, `payrails`, `custody` | `100%` `principal_lock` in `custody`, `u128` yield-funded *Ju‘alah* bounties (`createBountyPayoutSplit`), `>= 2` badge-only witness resolution | [irfan-markets.md](blueprints/irfan-markets.md) |
| **Zero-Fee Zakat Tamlik 100% Humanitarian Corridor** | `humanitarian` | `netting`, `staged-tx`, `payrails`, `creds` | `ZAKAT_TAMLIK_100` (`fee == 0`), verified delivery receipt (*Qabd*), zero-PII SHA-256 commitments, `>= 2` verifiers, offline Merkle proofs | [humanitarian-corridor.md](blueprints/humanitarian-corridor.md) |
| **Programmable Waqf & Public Square Treasury OS** | `endowment` | `waqf`, `groups`, `auth-delg`, `staged-tx`, `evals`, `payrails`, `creds`, `custody` | Immutable corpus lock, period spending caps, 2-of-3 board quorum, `intent_hash`, strict-CSP `sites` Public Square UI | [waqf-masjid-treasury.md](blueprints/waqf-masjid-treasury.md) |
| **Commercial Milestone Escrow + 2-of-3 Tahkim Arbitration** | `b2b-escrow` | `escrow`, `staged-tx`, `creds`, `custody` | Accredited template pinning (`shariah-reviewer`), zero-plaintext B2B commitments, custody choice, 2-of-3 arbitration awards | [escrow-tahkim.md](blueprints/escrow-tahkim.md) |
| **Amanah Full-Reserve Custody & Shura Co-Custody Cooperative** | `custody` | `custody`, `creds`, `groups`, `staged-tx`, `payrails`, `waqf` | 7-compartment full-reserve custody, live CPA Merkle solvency, float purification to `"charity"`, 2-of-3 recovery & unilateral exit | [amanah-cooperative.md](blueprints/amanah-cooperative.md) |
| **Frontier Eval & Safety Attestation Registry** | `ai-verification` | `evals`, `staged-tx`, `creds`, `groups`, `auth-delg` | Artifact-only Schulze Condorcet ranking, `3–7` evaluator Circles, `>= 2` witness safety gates, zero-leak `valueRedacted` proofs | [frontier-eval-registry.md](blueprints/frontier-eval-registry.md) |
| **Bounded Agentic Treasury & Open-Safety Bounty Rail** | `ai-treasury` | `custody`, `auth-delg`, `escrow`, `payrails`, `netting`, `waqf`, `evals`, `creds`, `groups` | 7-compartment full-reserve agent budgets, `ExitCritical` human overrides, milestone safety bounties, bilateral compute netting, `waqf` corpus lock | [bounded-agent-treasury.md](blueprints/bounded-agent-treasury.md) |

---

## Agent Tooling

AI coding agents are probabilistic—they excel at generating interfaces, integrations, and workflows rapidly, but probabilistic models cannot be the final arbiter of financial splits, custody segregation, or dispute outcomes. Muabase's deterministic Wasm runtime—enforcing dual-witness attestation, conflict-of-interest recusal, exact integer arithmetic, pre-flight `IntentPreview` verification, and offline Merkle proofs—acts as a hard validation boundary: agents iterate freely while the runtime rejects invalid transitions before state commits.

Muabase ships a zero-dependency **Agent Experience (AX)** layer across Claude Code, Cursor, OpenAI Codex, Antigravity, VS Code, and Windsurf (with [`llms.txt`](llms.txt), `--json` / `--dry-run` preflight checks, and strict TypeScript codegen):

```bash
# Configure MCP server (17 tools, 11 resources, 2 prompts) + 3 Agent Skills
node tools/muabase-cli/bin/muabase.mjs setup --target all --dry-run

# Or start the MCP stdio server directly
node tools/muabase-cli/bin/muabase.mjs mcp
```

- **MCP & Skills:** [`tools/muabase-mcp/bin/muabase-mcp.mjs`](tools/muabase-mcp/bin/muabase-mcp.mjs), [`.mcp.json`](.mcp.json), [`.claude-plugin/plugin.json`](.claude-plugin/plugin.json), [`.agents/skills/`](.agents/skills/muabase/SKILL.md), and [`doc/AGENT_SETUP.md`](doc/AGENT_SETUP.md).
- **Agent-First Cloud CLI (`@muabase/cli` + `@muabase/mcp`):** `muabase cloud <init|provision|deploy|status|peers|verify-anchor|export-snapshot|serve>` and MCP `muabase_cloud_manage` / `muabase_cloud_verify_anchor` support `--json`, `--dry-run`, `muabase.intent.v1` previews, Hybrid `3f + 1` peer checks, and 1-command snapshot exit.
- **Muabase Studio (`packages/user/Studio/ui`):** Unified Local + Managed Cloud console with an environment switcher (`Local muanode` | `Managed Cloud (anchor)` | `Hybrid BFT` | `Sandbox`), `Cmd+K` palette, VeriTrie table explorer (`/tables`), Actions & GraphQL playground (`/actions`), invariant simulators (`/invariants`), Headless SDK generator (`/sdk`), Managed Cloud console (`/cloud`) with 1:1 `@muabase/cli`/`@muabase/mcp` parity on every panel, and Agents & MCP Hub (`/agents`).

---

## Repository Layout

```text
├── spec/protocol-manifest.json   # Single source of truth for 15 services, 30 locale keys & invariants
├── blueprints/                   # Capability-tagged manifest.json (incl. saas-starter) + 8 reference app guides
├── packages/
│   ├── system/                   # Core system service packages (StagedTx, AuthDelegate, Credentials, Producers, Sites...)
│   └── user/                     # Protocol services (Tokens, Lease, RiskPool, Claims, Evaluations, Netting,
│                                 # Yields, Payrails, Waqf, Escrow, Custody, Groups, Studio/ui)
├── rust/
│   ├── muabase_core/             # Shared ledger, custody, intent previews, live SQL, ABI diff, WebAuthn/session keys & privacy
│   ├── muanode/                  # Rust-native node (nfoldx/veritrie COW-ART + nfoldx/verivm + live SQL + streaming diff SSE + session gate)
│   ├── mua-edge/                 # Outer-tier async edge (diff_proof webhooks + retry/DLQ, cron, email, S3/R2 SigV4 presign, OPAQUE WS)
│   ├── mua-watch/ · mua-attest/ · mua-replica/ # Falsifiable, attested, and auditable outer trust tiers
│   ├── muabase-cli/ · muatest/   # Rust CLI (build/snapshot/audit/schema-diff/branch) & deterministic Wasm test runner
│   └── muabase_test/             # In-process rollback & #[view] test harness (no node boot needed)
├── sdk/headless-sdk/             # Reactive TypeScript SDK (@muabase/headless-sdk: core, auth, storage, stream, sql, merkle)
├── tools/                        # Zero-dep CLI (@muabase/cli), runnable muabase.cloud.v1 server, MCP server (@muabase/mcp) & tests
├── Dockerfile.muabase            # Multi-stage Rust-native image (muanode + mua-edge + muabase CLI)
├── docker-compose.muabase.yml    # Turnkey local muanode + mua-edge Compose fallback
├── bench/                        # Reproducible storage, SSE fanout & Merkle proof benchmarks
└── doc/                          # Specifications, Regulatory Thesis, mdBook source, agent setup & source build guides
```

> **Verifiable Core sibling crates:** `nfoldx/veritrie` (COW-ART + DWAL + Merkle proofs), `nfoldx/verivm` (stock `wasmtime` + `wasmi` oracle), and `nfoldx/veripack` (canonical float-free codec) live as hermetic sibling repositories alongside `muabase/`.

## Documentation

| Document | Purpose |
| :--- | :--- |
| [OPINIONS.md](OPINIONS.md) | Architectural design convictions &amp; *"Constrain the Machine, Free the Human"* thesis and explicit trade-offs |
| [doc/REGULATORY_THESIS.md](doc/REGULATORY_THESIS.md) | Software-as-Free-Speech, toil automation & Continuous Prudential Proof vs. paper licensing |
| [doc/MUABASE_SPEC.md](doc/MUABASE_SPEC.md) | Normative protocol architecture, execution modes, formulas & custody/intent specs |
| [compliance.md](compliance.md) | *Fiqh al-Mu‘amalat* jurisprudence, AAOIFI citations & ethical verification checklist |
| [bench/README.md](bench/README.md) | Reproducible `VeriTrie` vs. SQLite WAL benchmarks, SSE fanout & scope boundaries |
| [doc/BUILD_FROM_SOURCE.md](doc/BUILD_FROM_SOURCE.md) | Building the Rust-native stack (`muanode`, `mua-edge`, `veritrie`, `verivm`, `veripack`) and Wasm services from source |
| [doc/AGENT_SETUP.md](doc/AGENT_SETUP.md) | Multi-agent MCP + Skills installer and tool reference |
| [AGENTS.md](AGENTS.md) · [llms.txt](llms.txt) | Contributor/agent hard rules & machine context |
| [CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) | Local verification checks (`node --test tools/test-*.mjs`), coding conventions & vulnerability reporting |

---

## License

Muabase is released under the [MIT License](LICENSE).
