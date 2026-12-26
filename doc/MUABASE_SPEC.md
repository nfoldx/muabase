# Muabase Normative Wire, Runtime & Invariant Specification

**Status:** Normative Wire, Execution & State-Transition Specification  
**Version:** 2.1.0  
**Target Runtime:** `psibase` (`VeriTrie`) Deterministic Wasm State Machine (`libraries/veritrie`)

---

## 1. Scope & Normative Sources

This specification defines Muabase's normative execution modes, composable pull-receipt topology, canonical wire/proof formats, and exact integer state-transition equations matching the Rust and C++20 implementations. Companion concerns live in single-source documents without duplication:

| Concern | Authoritative Source | Scope |
| :--- | :--- | :--- |
| **15 Services, 30 Keys & Bounds** | `spec/protocol-manifest.json` | Canonical service slugs, tables, actions, queries, dual-locale dictionary, and bounds |
| **4-Pillar & Custody Thesis** | `doc/REGULATORY_THESIS.md` | Concentric Core–Witness–Edge boundary, Software-as-Free-Speech, Continuous Prudential Proof, *Waqt*/*ʿAql* |
| **Design Convictions & Trade-offs** | `OPINIONS.md` | Architectural trade-offs and credible non-goals |
| **Jurisprudence & AAOIFI Proofs** | `compliance.md` | Classical *Fiqh al-Mu‘amalat* derivations, AAOIFI citations, and SSB audit checklist |
| **VeriTrie Engine Internals** | `libraries/veritrie/README.md` | SAL, COW-ART, DWAL, parallel batching, compaction, and neutral storage trade-offs |
| **Reference Apps & Benchmarks** | `blueprints/manifest.json` · `bench/README.md` | Capability-tagged reference blueprints and reproducible throughput/Merkle latency numbers |

---

## 2. Trust Modes & Hosting Topologies (`dev` / `anchored` / `witnessed` / `federated`)

`muanode --mode` scales a single codebase from local development to multi-org consensus while respecting the concentric Core–Witness–Edge boundary (`doc/REGULATORY_THESIS.md`), paired orthogonally with hosting topology (`self-hosted` | `managed` | `hybrid`):

```mermaid
flowchart LR
    Dev["--mode dev\n(Local DWAL + Replay)"] -->|"Add --mode anchored"| Anchored["--mode anchored (Default Prod)\n(Group-Commit DWAL + Periodic Merkleizer)"]
    Anchored -->|"Add --mode witnessed"| Witnessed["--mode witnessed\n(Single Sequencer + mua-watch/mua-attest/mua-replica)"]
    Witnessed -->|"Add --mode federated (N >= 4)"| Federated["--mode federated\n(3f + 1 Validators + Joint Consensus)"]
    Anchored -->|"POST /native/proof/state\n(veritrie.state_proof.v1)"| ExtAnchor["External Checkpoint Anchor\n(tools/checkpoint-anchor.mjs -> OP_RETURN / EVM)"]
    Witnessed -->|"veritrie.diff_proof.v1"| ExtAnchor
    Federated -->|"Per-Block Sealed Root"| ExtAnchor
    ExtAnchor -.->|"Producers::recordExternalAnchor"| Federated
```

1. **`dev` (local sandbox, `self-hosted`):** Single-node DWAL execution (`127.0.0.1:8080`, producer `"local"`) with zero peer configuration and crash recovery on restart.
2. **`anchored` (default production, `self-hosted` | `managed`):** Single-operator DWAL with group-commit `fdatasync` and periodic `Merkleizer` checkpoint sealing every `--anchor-interval` commits (`anchor_interval_commits >= 1`). Emits offline-verifiable `veritrie.state_proof.v1` (including Private-Edge `valueRedacted` commitments), `veritrie.range_proof.v1`, and `veritrie.diff_proof.v1` bundles for external checkpointing via `tools/checkpoint-anchor.mjs` and `Producers::recordExternalAnchor`.
3. **`witnessed` (live external verification, `self-hosted` | `hybrid`):** Single-operator sequencer paired with live independent external witnesses (`mua-watch`, `mua-attest`, `mua-replica`) verifying `veritrie.diff_proof.v1` and raising cryptographic equivocation alarms without full `3f + 1` BFT cluster ceremony. Forbids `managed`-only hosting.
4. **`federated` (adversarial opt-in, `self-hosted` | `hybrid`):** $3f + 1$ Byzantine Fault Tolerant consensus (`validator_count >= 4`) with **Joint Consensus** validator reconfiguration and per-block durable Merkle root sealing. Under Managed Cloud (`muabase.cloud.v1`), `hosting: "hybrid"` enforces anti-theater peer diversity: managed cloud node(s) never control $\ge Q = \lfloor 2N / 3 \rfloor + 1$ finality quorum and external independent operators meet $E \ge Q$ across distinct infrastructure providers; `managed`-only hosting is forbidden.
4. **Resource Accounting:** Capacity across all modes uses bounded `cpu-limit` quotas and anti-Sybil sponsor policies (`creds::configureSponsorPolicy`), with zero native volatile gas tokens.

---

## 3. Composable Pull-Receipt & Concentric Governance Topology

Core services own minimal, tenant-isolated primitives that emit immutable receipts (`AttestationReceipt`, `TriageReceipt`, `RankingReceipt`) consumed by downstream settlement services (`riskpool`, `custody`, `payrails`, `tokens`):

```mermaid
flowchart LR
    App["Aligned App Domain Table\n(DamageClaim / BatchCert / Grant / Proposal)"]

    subgraph Primitives["Shared Tenant-Isolated Primitives (namespace-scoped, SHA-256 only)"]
        direction TB
        Staged["staged-tx\nEvidenceAttestation -> AttestationReceipt\n(>=2 badged witnesses, conflict_set)"]
        Claims["claims\nTriageCase -> TriageReceipt\n(k-of-n, min-clamped cap)"]
        Evals["evals\nRankingRound -> RankingReceipt\n(Schulze over 32B digests)"]
    end

    Settle["Downstream Settlement\n(riskpool / custody / payrails / tokens)"]

    App -->|"namespace + 32B digests"| Staged
    App -->|"namespace + 32B digests"| Claims
    App -->|"namespace + >=2 digests"| Evals
    Staged -.->|"pull AttestationReceipt"| App
    Claims -.->|"pull TriageReceipt"| App
    Evals -.->|"pull RankingReceipt"| App
    App -->|"present verified receipt + intent_hash"| Settle
```

- **Strict Ban on People-Ranking:** Global human leaderboards and numeric person scores (`trust_score` / `precision_score`) are prohibited. `evals` ranks strictly non-zero 32-byte artifact digests. Authority uses Circle-governed soulbound `domain_badge` credentials (`creds`) with evidence-gated recall (`creds::revokeDomainBadgeByRecall`, `groups::proposeRecall`/`voteRecall` with `quorum >= 2` and target recusal) and opt-in *Shura* delegation (`groups::openDelegateSelection`).
- **Concentric `groups` & `auth-dyn` Policy Resolution:** Recursive `Group` nesting is capped at `MAX_CONCENTRIC_DEPTH = 8`; deliberation `Circle`s default to `3..=7` peers (configurable `1..=64`). `bindAuthPolicy(..., intent_hash)` resolves permissions deterministically from exact `(service, method)` $\to$ wildcard `(service, "*")` $\to$ fallback `("*", "*")`.

---

## 4. Canonical Wire, Proof & ABI Formats

### 4.1 Pre-Flight Intent Preimage (`muabase.intent.v1`)

Shared byte-for-byte between `rust/muabase_core/src/intent.rs`, `@muabase/headless-sdk/intent`, and `tools/lib/invariants.mjs`, clients serialize a 7-line UTF-8 preimage prior to signing `intent_hash = SHA-256(preimage)` (rejecting all-zero digests):

```text
muabase.intent.v1
service=<trimmed_service>
action=<trimmed_action>
custody_mode=<SELF_CUSTODY|SHURA_CO_CUSTODY|WADIAH_TRUST>
reversibility=<REVERSIBLE|TIMELOCKED_MIGRATION|IRREVERSIBLE_CORPUS_LOCK|DISPUTE_FREEZABLE>
params=<UTF-8 byte-sorted key=trimmed_value pairs joined by '&'>
flows=<from->to:amount:compartment tuples joined by ';'>
```

The trailing `\n` is mandatory. Segments reject `\r` and `\n`; `service`, `action`, and `param` keys additionally reject `=` and `&`; flow fields reject `->`, `:`, and `;` in `from`, `to`, and `compartment` respectively, with non-negative `u64` integer `amount`.

### 4.2 VeriTrie Proof Suite (`veritrie.state_proof.v1`, `range_proof.v1`, `diff_proof.v1`)

Implemented in `libraries/veritrie/src/merkleizer.cpp` and `src/detail/merkle_hash.hpp` using little-endian length prefixes (`u16_le`, `u32_le`) and three domain-separation tags (`0x01`, `0x02`, `0x03`):

- **Empty Root:** `32` zero bytes (`0x00..00`).
- **Leaf Entry (`0x01`):** `entry_hash = SHA-256(0x01 || u32_le(key_len) || key || u8(value_tag) || u32_le(val_len) || val)` (`ValueTag::Bytes = 0x00`; `ValueTag::Subtree` recursively hashes the nested subtree root). Under Private-Edge commitment-only proofs (`valueRedacted: true`), raw `valueHex` is withheld (`""`) while `entryHash` proves membership against the root.
- **Split Node Core (`0x02`):** `SHA-256(0x02 || u8(has_terminal) || [terminal_hash] || u16_le(child_count) || children_sorted_by_branch_byte(u8(is_leaf) || u8(branch_byte) || u16_le(edge_prefix_len) || edge_prefix || core_hash))`.
- **Root Envelope (`0x03`):** `state_root = SHA-256(0x03 || u16_le(root_prefix_len) || root_prefix || core_hash)`.
- **Ordered Range Proofs (`veritrie.range_proof.v1`):** Proves omission-resistant completeness over half-open `[lower_key, upper_key)` with bounded `limit` and pagination witness (`has_more`, `next_key`, `next_entry_hash`).
- **Incremental Diff Proofs (`veritrie.diff_proof.v1`):** Proves `pre_state_root` $\to$ `post_state_root` over a sparse `pre_skeleton` (`Empty`, `Leaf`, untouched `Opaque`, expanded `Split` nodes) and strictly sorted `Upsert` / `Remove` `DiffMutation` entries.

### 4.3 Service ABI & Private-by-Default `#[view]` Gate (`muabase.service_abi.v1`)

Tables declared in `#[psibase::service_tables]` default to private (`IS_PUBLIC = false`), returning `403` on direct client reads via `TableAccessGate`. World-readable tables must opt in explicitly via `#[table(name = "...", index = 0, public)]`; per-caller reads on private tables route through typed read-only `ViewContext` (`#[view]`) queries. `muabase gen` consumes `muabase.service_abi.v1` JSON schemas to emit `tsc --strict` clients with branded integer scalars (`Cents`, `Bps`, `TokenUnits4`, `Hex32`).

### 4.4 Live SQL Subscription Grammar & Zero-RLS Gate (`muabase.live_sql.v1`)

Implemented in parallel across `libraries/veritrie/include/veritrie/live_sql.hpp`, `rust/muabase_core/src/sql.rs`, `@muabase/headless-sdk/sql`, and `tools/lib/live-sql.mjs`:

- **Bounded Read-Only Grammar:** Supports single-statement `SELECT` queries over explicitly `public` tables (with up to `MAX_LIVE_SQL_JOINS = 2` `INNER JOIN ... ON` clauses) or caller-scoped `#[view]` functions (`FROM viewName(arg1, ...)`), alongside `WHERE` (`=`, `!=`/`<>`, `<`, `<=`, `>`, `>=`, `BETWEEN`, `IN`, `IS NULL`/`IS NOT NULL`, `LIKE`, `AND`/`OR`/`NOT`), `ORDER BY`, `LIMIT`, `OFFSET`, and positional parameter bindings `` `$1` ``..`` `$N` ``.
- **Safety & Determinism Rejections:** Rejects DML/DDL/DCL/RLS statements (`INSERT`, `UPDATE`, `DELETE`, `DROP`, `ALTER`, `CREATE`, `TRUNCATE`, `POLICY`, `GRANT`, `REVOKE`), multi-statement semicolons, `LEFT`/`RIGHT`/`FULL`/`CROSS` or unconditioned joins, and floating-point literals (`12.5`, `1e3`) across money and predicate paths.
- **Zero SQL RLS Enforcement:** Direct SQL queries referencing any private table abort at `authorize_live_sql` / `TableAccessGate` with `403 Forbidden`; per-caller row scoping executes deterministically inside Rust `#[view]` code without database `CREATE POLICY` / `SECURITY DEFINER` rules, while reactive subscriptions push invalidations via `RealtimeEventBus` (`sql=` / `tables=` query filters).

### 4.5 Managed Cloud Control-Plane & Portable Exit Formats (`muabase.cloud.v1`, `muabase.exit_snapshot.v1`)

Implemented strictly off-chain in `tools/lib/cloud.mjs`, `@muabase/cli` (`muabase cloud`), `@muabase/mcp` (`muabase_cloud_manage`, `muabase_cloud_verify_anchor`), and Studio (`/cloud`), never as a 16th Wasm service slug:

- **Control-Plane Manifest (`muabase.cloud.v1`):** Declares `projectSlug`, `mode` (`anchored` | `witnessed` | `federated`), `hosting` (`managed` | `hybrid`), `region`, `custodyMode`, `origins` (`sitesWildcard: "*.<root>"`, isolated `supervisorOrigin: "https://supervisor.<root>"`, `isolatedWebAuthn: true`), `anchoring` (`enabled: true`, `anchorIntervalCommits >= 1`, `targetChain`, `coldSegmentBackup: "segments.cold"`), `sponsorPolicy` (compiled to `creds::configureSponsorPolicy` over canonical service slugs only), and `validators` (for `federated` / `hybrid`). Consequential control-plane calls target `` `$MUABASE_CLOUD_API` `` and bind a caller-confirmed `muabase.intent.v1` `intentHash` (`service=muabase.cloud.v1`).
- **Hybrid $3f + 1$ Federated Anti-Theater Invariant:** For $N \ge 4$ validators with quorum $Q = \lfloor 2N / 3 \rfloor + 1$, every `federated` + `hybrid` set enforces $C_{\text{managed}} \ge 1$, $C_{\text{external}} \ge Q$, unique external `operatorId`s distinct from `muabase-cloud`, and $\max(\text{count}_{\text{operator}}), \max(\text{count}_{\text{provider}}) < Q$.
- **Portable Cryptographic Exit (`muabase.exit_snapshot.v1`):** Bundles `manifest`, `coldSegments`, `veritrie.state_proof.v1`, `veritrie.diff_proof.v1`, `muabase.checkpoint_anchor.v1`, `snapshotDigest`, `selfHostRestore` (`psibase-load-snapshot` + `psinode --mode anchored`), and `unilateralExitAction` (`SELF_CUSTODY` client keys or `SHURA_CO_CUSTODY` `UNILATERAL_USER_EXIT`).

---

## 5. Exact Integer State-Transition Equations

All protocol accounting uses exact scaled integers (`u64` / `u128`, zero `f64`).

### 5.1 Governed Commercial Split (`Lease`, `Payrails`)

For positive integer gross amount $G > 0$ (`gross_amount`), governed `saas_bps` ($b_{\text{saas}} \le 500$), `risk_pool_bps` ($b_{\text{risk}}$), and `custodian_bps` ($b_{\text{cust}}$) with $b_{\text{saas}} + b_{\text{risk}} + b_{\text{cust}} < 10{,}000$:

$$
A_{\text{saas}} = \left\lfloor \frac{G \times b_{\text{saas}}}{10{,}000} \right\rfloor, \quad A_{\text{risk}} = \left\lfloor \frac{G \times b_{\text{risk}}}{10{,}000} \right\rfloor, \quad A_{\text{cust}} = \left\lfloor \frac{G \times b_{\text{cust}}}{10{,}000} \right\rfloor
$$

$$
A_{\text{owner}} = G - \left(A_{\text{saas}} + A_{\text{risk}} + A_{\text{cust}}\right)
$$

Any truncation remainder accrues strictly to `net_owner_amount` ($A_{\text{owner}}$), guaranteeing exact sum conservation.

### 5.2 Zero-*Riba* Late-Return Restitution (`Lease::processLateReturn`)

`processLateReturn` takes independent non-negative integer inputs `actual_cost` ($C_{\text{actual}}$) and `late_deterrent_penalty` ($S_{\text{deterrent}}$) with `charity_sink_account != lessor` (default `"charity"`):

$$
\Delta \text{Balance}(\text{Lessor}) = C_{\text{actual}}, \qquad \Delta \text{Balance}(\text{CharitySink}) = S_{\text{deterrent}}, \qquad \frac{\partial \text{Balance}(\text{Lessor})}{\partial S_{\text{deterrent}}} = 0
$$

Whenever $C_{\text{actual}} > 0$, `validate_late_return` requires either `lessee_co_signed == true` (`caller == lessee`) or an approved `claims::getTriageReceipt(triage_case_id)` with `approved_amount >= actual_cost`.

### 5.3 Authoritative Tangible Floor & *Shuf‘ah* Pre-Emption (`Tokens`, `TokenSwap`)

Both `Tokens::configureAssetPool` (with active `"rwa-appraiser"` badge and `appraiser_attestation_hash`) and `TokenSwap::listAssetWithPriority` authoritatively enforce:

$$
5100 \le \text{TangibleRatio}_{\text{bps}} \le 10{,}000
$$

Pools below `5100` bps panic with `Bay' al-Dayn Violation`. When filling an active listing in `TokenSwap::fillPriorityListing` at block timestamp $t$, co-owner pre-emption (`priority_window_sec`) enforces:

$$
\text{CanFill}(\text{Buyer}, t) \iff t \ge T_{\text{list}} + \text{PriorityWindow} \;\lor\; \text{Balance}(\text{Buyer}, \text{TokenId}) > 0
$$

### 5.4 *Wajahah* Credit Limit & Bilateral *Muqassah* (`Netting`)

In `packages/user/Netting/service/src/domain.rs`, `calculate_wajahah_limit` computes synthetic credit limits in pure `u128` fixed-point math (`alpha_bps = 2500`, `beta_bps = 10_000`, `PPM = 1_000_000`), callable only by `netting`, `node_b`, or an accredited `"amanah-custodian"` badge holder with a non-zero `clearing_audit_hash`:

$$
D_{\text{ppm}} = \begin{cases}
1{,}000{,}000, & \text{if } V_{\text{settled}} = 0 \\
\min\left(1{,}000{,}000, \; \left\lfloor \frac{V_{\text{disputed}} \times 1{,}000{,}000}{V_{\text{settled}}} \right\rfloor\right), & \text{otherwise}
\end{cases}, \qquad T_{\text{ppm}} = \left\lfloor \frac{(1{,}000{,}000 - D_{\text{ppm}})^2}{1{,}000{,}000} \right\rfloor
$$

$$
L_{A \to B} = \min\left(\left\lfloor \frac{\lfloor V_{\text{settled}} \times 2500 / 10{,}000 \rfloor \times T_{\text{ppm}}}{1{,}000{,}000} \right\rfloor, \; R_{\text{Waqf}}(A)\right)
$$

For reciprocal unsettled invoices (`inv1.creditor == inv2.debtor && inv1.debtor == inv2.creditor && inv1.token_id == inv2.token_id`), `apply_bilateral_netting` extinguishes $\Delta_{\text{clear}} = \min(\text{inv}_1.\text{remaining}, \text{inv}_2.\text{remaining})$ at $0\%$ fee.

### 5.5 Compartmental Solvency & *Zakat Tamlik* Conservation (`Custody`, `Payrails`)

1. **7 Segregated Compartments (`custody`):** `WADIAH_DEPOSIT`, `ZAKAT_TRUST`, `WAQF_CORPUS`, `TAKAFUL_POOL`, `ESCROW_ADL`, `OPERATOR_OPS`, and `CHARITY_SINK`. Cross-transfers from segregated trust compartments into `OPERATOR_OPS` abort (`Commingling Violation`); `purifyFloatInterest` credits 100% to `"charity"` inside `CHARITY_SINK`.
2. **Continuous Solvency Circuit Breakers (`evaluate_solvency`):** For liabilities $L$, accredited `"cpa-auditor"` reserve $R$, attestation timestamp $t_{\text{att}}$, current time $t$, and window $A_{\max}$:

$$
\text{SolvencyStatus} = \begin{cases}
\text{SOLVENT}, & \text{if } L = 0 \;\lor\; (R \ge L \land \text{attested} \land t - t_{\text{att}} \le A_{\max}) \\
\text{FROZEN SHORTFALL}, & \text{if } L > 0 \land \text{attested} \land R < L \\
\text{FROZEN STALE}, & \text{otherwise}
\end{cases}
$$

During `FROZEN_SHORTFALL` or `FROZEN_STALE`, `deposit` and `OPERATOR_OPS` withdrawals abort, while `WADIAH_DEPOSIT` withdrawals and `UNILATERAL_USER_EXIT` remain open.

3. **Zero-Fee Zakat *Tamlik* (`Payrails::createZakatRemittanceSplit`):** Under `ZAKAT_TAMLIK_100`, `protocol_fee_deduction == 0` is mandatory (`Tamlik Violation` otherwise); `confirmRemittanceSettlement` requires `witness_quorum >= 2` `"humanitarian-verifier"` attestations, `StagedTx::verifyQabdConfirmed`, `intent_hash`, and an independent co-attestor (`caller != donor`). Any optional `sadaqah_tip_amount > 0` routes to an explicit `infra_ops_vault` distinct from `"charity"`.
