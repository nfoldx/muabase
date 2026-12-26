# Muabase Architectural & Regulatory Thesis: Constrain the Machine, Free the Human

> **Status:** Normative Architectural Thesis  
> **Scope:** Open-Source Software Publication vs. Verifiable *Amānah* Custody & Continuous Prudential Proof  
> **Related Documents:** [`OPINIONS.md`](../OPINIONS.md) · [`doc/MUABASE_SPEC.md`](./MUABASE_SPEC.md) · [`compliance.md`](../compliance.md) · [`blueprints/amanah-cooperative.md`](../blueprints/amanah-cooperative.md)

> [!NOTE]
> **Not Legal Advice:** This document states software engineering convictions, threat models, and architectural guarantees implemented in Muabase's WebAssembly runtime (`psibase` + `VeriTrie`). Regulatory classification in any specific jurisdiction depends on operator conduct, corporate licensing, and local counsel.

---

## Executive Summary

Financial and community software historically swings between two broken extremes:

1. **Opaque Custodial Intermediaries Regulated by Paper:** Platforms hold omnibus user funds, commingle operating P&L with customer deposits, silently rehypothecate balances, and file periodic PDF attestations months after losses occur. When failure strikes, regulators freeze the institution *too late*—trapping innocent depositors alongside reckless operators.
2. **Unconstrained "Code-Is-Law" Speculation:** Permissionless protocols replace fiduciary duty with volatile gas tokens, dark-pattern signature prompts, social popularity leaderboards, and silent defaults that push verification toil onto end users.

Muabase takes a third path grounded in **Hanafi-Maturidi epistemology** (*Ḥawāss*, *Khabar*, *ʿAql*) and ***Fiqh al-Mu‘amalat***: **Constrain the Machine, Free the Human**. Deterministic WebAssembly infrastructure absorbs mechanical, evidentiary, accounting, and compliance toil automatically—so the machine handles the drudgery while reserving moral judgment, accountability, and freedom for the human being.

---

## 1. The Four Architectural Pillars

### Pillar I — Epistemic Hygiene (*Ḥawāss*, *Khabar*, *ʿAql*) & The Concentric Core–Witness–Edge Boundary

Sound institutional and personal judgment rests on three calibrated channels of knowledge:
- **Unmanipulated Perception (*Ḥawāss*):** Frontends and signing consoles (`sites` + `@muabase/headless-sdk`) must surface truthful, legible state—never dark patterns, hidden fee sliders, or synthetic engagement feeds.
- **Accredited, Recallable Testimony (*Khabar*):** Real-world facts outside deterministic arithmetic (physical condition, beneficiary eligibility, CPA reserve audits, Shariah contract review) enter the system through Circle-governed `domain_badge` credentials (`creds`), dual-witness *Bayyinah* (`staged-tx`), and evidence-gated binary recall (`groups`).
- **Deterministic Mathematical Verification (*ʿAql*):** Consensus Wasm enforces arithmetic conservation, custody segregation, integer splits, and `veritrie.state_proof.v1` proofs so neither operators nor AI agents can quietly mutate financial invariants.

Muabase draws a strict **concentric Core–Witness–Edge boundary** so consensus storage is never polluted with PII or subjective noise:

| Boundary | Trust & Execution Domain | What Lives Here | Examples in Muabase |
|---|---|---|---|
| **Verifiable Core** *(Deterministic State Invariants)* | On-chain Wasm + `VeriTrie` (`muabase_core`) | Mathematical custody & solvency rules, exact integer splits (`u128`/`u64`), 32-byte `intent_hash` & commitment receipts, badge/quorum checks | `custody`, `payrails`, `lease`, `tokens`, `waqf`, `escrow`, `staged-tx` |
| **Witness Layer** *(Accredited Human Testimony & Shura)* | Circle-governed consensus receipts | Domain competence badges (`humanitarian-verifier`, `cpa-auditor`, `shariah-reviewer`, `rwa-appraiser`, `amanah-custodian`), 2-of-3 *Tahkim* rulings, binary recall | `creds`, `groups`, `claims`, `evals` (artifact digests only) |
| **Private Edge** *(Private & Off-Chain Compute)* | Client devices, selective-disclosure envelopes, off-chain workers | Plaintext KYC/PII, physical appraisals, brokerage PDFs, WebRTC media calls, high-throughput scoring/BI | `sdk/headless-sdk/src/privacy.ts` (`AES-256-GCM`), off-chain Postgres/DuckDB BI |

```mermaid
flowchart LR
    Edge["Private Edge: Client & Off-Chain Compute\n(AES-256-GCM Envelopes, Appraisals, CDN Media, BI)"]
    Intent["muabase.intent.v1 IntentPreview\n+ 32B SHA-256 Commitments"]
    Witness["Witness Layer: Accredited Testimony & Shura\n(creds domain_badge, staged-tx Bayyinah,\ngroups 3-7 Circles, claims/evals Receipts)"]
    Core["Verifiable Core: Deterministic Wasm & VeriTrie\n(custody 7 Compartments, Integer Splits,\nveritrie.state/range/diff_proof.v1)"]

    Edge -->|"Salted SHA-256 Digests + intent_hash"| Intent
    Intent -->|"Explicit Signed Action"| Core
    Witness -->|"AttestationReceipt / TriageReceipt / RankingReceipt"| Core
    Core -->|"Verified State & Redacted Proofs"| Edge
```

---

### Pillar II — Hard System Constraints (*Amānah* Infrastructure: Software-as-Free-Speech + Continuous Prudential Proof)

Muabase cleanly separates **publishing open-source software** from **operating an institutional deployment**:

1. **Software-as-Free-Speech (Protocol Authors Hold 0 Keys and Extract 0 Rent):**
   - Muabase's codebase, Wasm primitives, SDKs, CLI, and MCP tooling are published as protected open-source expression.
   - Protocol authors hold **zero administrative keys**, **zero custodial multisigs**, **zero unilateral upgrade overrides**, and **zero protocol-author fee extraction** across deployments.
   - There is no native speculative utility or gas token; computation uses deterministic `cpu-limit` quotas and optional sponsor policies (`creds::configureSponsorPolicy`).
2. **Transparent Deployment Custody Choice (`SELF_CUSTODY`, `SHURA_CO_CUSTODY`, `WADIAH_TRUST`):**
   Deployments declare their custody posture explicitly inside Wasm state (`custody::setCustodyPolicy` and `escrow::createContract`) rather than burying custodial custody terms in fine print:
   - **`SELF_CUSTODY`:** 0-key non-custodial execution (`payrails` client-side Bitcoin Taproot Miniscript, EVM Safe, Solana Squads, Stripe Connect destination splits; `tokens` direct settlement).
   - **`SHURA_CO_CUSTODY`:** 2-of-3 governance among **User**, ***Amin* Custodian**, and a **Community Guardian Circle** (`groups`). Supports timelocked `LOST_KEY` recovery, *Fara’id*-aligned `MIRATH_ESTATE` recovery (requiring a pre-registered `mirath_directive_hash`), and **`UNILATERAL_USER_EXIT`** (`user_approved && guardian_approved` after `timelock_sec`), which guarantees the user can exit *without custodian permission*.
   - **`WADIAH_TRUST`:** 100% full-reserve segregated institutional custody (*Wadi‘ah Yad Amanah*) enforced continuously by the `custody` Wasm service.
3. **Verifiable Managed Cloud Infrastructure Host (`muabase.cloud.v1` — Constrained *Amīn*, Never Sovereign Intermediary):**
   Operating managed `psinode --mode anchor` or Hybrid `3f + 1` `bft` infrastructure automates day-2 operational drudgery (wildcard TLS for `sites`, isolated `supervisor.{{root}}` WebAuthn signing origins, L1/L2 `veritrie.state_proof.v1` anchoring, `segments.cold` backups, and `creds::configureSponsorPolicy` budgets) without creating custodial or platform lock-in:
   - **No Single-Vendor BFT Theater:** Hybrid `bft` configurations prohibit the cloud operator or any single infrastructure provider from controlling `>= 2f + 1` quorum or holding a liveness/Joint-Consensus exit veto (`externalCount >= floor(2N/3) + 1`).
   - **Cryptographic State Portability (`muabase.exit_snapshot.v1`):** Builders can verify checkpoints offline and export a `VeriTrie` snapshot + `veritrie.state_proof.v1`/`diff_proof.v1` bundle via 1-command `muabase cloud export-snapshot` or Studio `/cloud`, restoring directly onto self-hosted `psinode` with `SELF_CUSTODY` or `SHURA_CO_CUSTODY` (`UNILATERAL_USER_EXIT`) intact.
   - **Control-Plane Agency (`muabase.intent.v1`):** Provisioning, consensus peer changes, sponsor budget updates, and snapshot exports require deterministic `IntentPreview` verification and caller-supplied `intent_hash` (`64-hex`) with 1:1 Studio/CLI/MCP parity.

---

### Pillar III — Preserved Moral Agency (*Niyyah*, *Ikhtiyār*, *Taklīf*)

Ethical compliance cannot exist without informed human intention (*niyyah*), free choice (*ikhtiyār*), and moral accountability (*taklīf*):

- **Deterministic Pre-Flight `IntentPreview` (`muabase.intent.v1`):** Before any consequential or irreversible action executes, clients render an exact canonical `IntentPreview` separating:
  - **`system_guarantees` (*What the System Guarantees*):** immutable Wasm invariants (e.g., `protocol_fee_deduction == 0`, `corpus_principal` locked, charity sink routing).
  - **`user_choices` (*What You Are Choosing*):** recipient, exact integer `flows`, `custody_mode`, and `reversibility` (`REVERSIBLE`, `TIMELOCKED_MIGRATION`, `IRREVERSIBLE_CORPUS_LOCK`, `DISPUTE_FREEZABLE`).
- **Explicit Caller-Supplied `intent_hash`:** Wasm actions (`custody::deposit`, `custody::withdraw`, `custody::transferCompartment`, `custody::setCustodyPolicy`, `lease::createLease`, `payrails::generateSplitIntent`, `payrails::createZakatRemittanceSplit`, `payrails::createBountyPayoutSplit`, `waqf::createEndowment`, `waqf::configurePeriodPolicy`, `escrow::createContract`, `auth-delg::setEndowmentPolicy`, `auth-delg::proposeTargetMigration`, `staged-tx::proposeExplicit`, `staged-tx::proposeRicardian`, `groups::bindAuthPolicy`, `groups::voteDelegate`) require a non-zero 32-byte `intent_hash` digest matching the canonical preimage.
- **Explicit Bans:** Muabase prohibits pre-checked opt-ins (e.g. `staged-tx::proposeExplicit` and `waqf::proposeDisbursement` force explicit acceptance booleans rather than silent implicit consent), silent financial defaults, addictive engagement feeds, and global numeric person-scoring (`trust_score` and `precision_score` are retired; `evals` ranks 32-byte artifact digests only).

---

### Pillar IV — Automating Toil as the Operational Engine of Freedom (*Waqt* & *ʿAql* Protection)

In Islamic legal and ethical thought, preserving a person's time (*waqt*) and intellect (*ʿaql*) is essential so human beings can devote themselves to worship, stewardship (*khilāfah*), family, and productive craft rather than administrative friction. Software that forces people to manually reconcile ledgers, audit opaque fee percentages, manage brittle privacy rituals, or maintain multi-tier backend plumbing consumes *waqt* and erodes real *ikhtiyār*.

Deterministic Wasm eliminates that friction automatically:
- Exact `u128` split math, double-entry conservation checks, and `VeriTrie` Merkle receipt leaf generation run unconditionally at state transition.
- Privacy commitments (`AES-256-GCM` selective-disclosure envelopes + 32-byte salted SHA-256 digests) and *Taṭhīr* purification entries happen structurally rather than through quarterly spreadsheet exercises.
- The machine absorbs the mechanical, evidentiary, and compliance drudgery so humans exercise deliberate judgment where moral agency matters.

---

## 2. Why Paper-Licensing Regimes Fail vs. Continuous Prudential Proof

Traditional virtual-currency and fintech frameworks such as the **NYDFS BitLicense (`23 NYCRR § 200`)** rely on pre-deployment licensing gates paired with **point-in-time paper compliance**:

| Failure Mode | Legacy Paper-Licensing (`23 NYCRR § 200` Model) | Muabase Continuous Prudential Proof (`custody`) |
|---|---|---|
| **Reserve Verification** | Point-in-time quarterly or annual CPA PDF attestations that become stale the day after signing. | Continuous `ReserveAttestation` by accredited `"cpa-auditor"` badge holders checked on-chain against `max_attestation_age_sec` (`custody::attestReserve`). |
| **Account Segregation** | Pooled omnibus ledgers where user deposits, operational P&L, charity funds, and escrow balances can be silently commingled (*khalt*). | **7 hard-segregated Wasm compartments** (`WADIAH_DEPOSIT`, `ZAKAT_TRUST`, `WAQF_CORPUS`, `TAKAFUL_POOL`, `ESCROW_ADL`, `OPERATOR_OPS`, `CHARITY_SINK`) with state-transition panics against commingling (`Commingling Violation`). |
| **Shortfall & Insolvency Response** | Delayed regulatory enforcement weeks or months after losses; omnibus freezes trap depositors inside the failing institution. | **Instant, asymmetric circuit breakers:** `FROZEN_SHORTFALL` (`verified_reserve < total_liabilities`) and `FROZEN_STALE` (expired proof) halt new inflows and operator fee draws (`OPERATOR_OPS`) *immediately* while keeping **depositor withdrawals open**. |
| **Custodial Lock-In** | Users depend on custodian support tickets or court receivership to recover assets or settle estates. | `SHURA_CO_CUSTODY` encodes 2-of-3 User + *Amin* + Guardian Circle recovery, including **`UNILATERAL_USER_EXIT`** (bypassing an unresponsive custodian) and timelocked **`MIRATH_ESTATE`** inheritance. |
| **Float & Penalty Extraction** | Custodians capture interest on idle balances and late penalties as hidden revenue. | **`Taṭhīr` (`purifyFloatInterest`)** and **`charity_sink`** deterministically route 100% of unavoidable legacy float interest and punitive late fees to `"charity"` with an auditable `PurificationLedgerRecord`. |
| **Market Structure Effect** | High legal-compliance capital moats entrench incumbents while failing to prevent catastrophic custodial failures. | Open-source software remains free speech (`0` author keys, `0` rent), while any institution taking custody inherits automated mathematical accountability from block one. |

```mermaid
flowchart TD
    subgraph Compartments ["7 Anti-Commingling Compartments (custody)"]
        Wadiah["WADIAH_DEPOSIT\n(User Trust Deposits)"]
        Zakat["ZAKAT_TRUST\n(100% Tamlik Relief)"]
        Waqf["WAQF_CORPUS\n(Locked Endowment Principal)"]
        Takaful["TAKAFUL_POOL\n(Mutual Risk Pool)"]
        Escrow["ESCROW_ADL\n(Tahkim Milestone Locks)"]
        Ops["OPERATOR_OPS\n(Custodian Operating Fees)"]
        Charity["CHARITY_SINK\n(Tathir & Punitive Sink -> 'charity')"]
    end

    CPA["Accredited CPA ('cpa-auditor')"] -->|"attestReserve(verified_reserve, proof_hash)"| Gate{"Live Solvency Check\nverified_reserve >= total_liabilities\nand age <= max_attestation_age_sec"}
    Gate -->|"SOLVENT"| Allow["Deposits & OPERATOR_OPS Fee Draws Open"]
    Gate -->|"FROZEN_SHORTFALL / FROZEN_STALE"| Block["Block New Deposits & OPERATOR_OPS Draws\nKeep WADIAH_DEPOSIT User Exits OPEN"]
    Custodian["Registered Custodian"] -->|"purifyFloatInterest(amount, statement_hash)"| Charity
```

---

## 3. Seven-Compartment Anti-Commingling & Asymmetric Circuit Breakers

Inside [`packages/user/Custody`](../packages/user/Custody/service/src/lib.rs) and [`rust/muabase_core/src/custody.rs`](../rust/muabase_core/src/custody.rs), every custodial deployment enforces exact conservation and anti-commingling invariants:

1. **Segregated Ledger Compartments:**
   - `WADIAH_DEPOSIT`: 100% reserve-backed user deposits; withdrawals remain open even during `FROZEN_SHORTFALL` or `FROZEN_STALE`.
   - `ZAKAT_TRUST`: Zero-fee *Tamlik* funds; cross-compartment transfers reject with `Tamlik Segregation Violation`.
   - `WAQF_CORPUS`: *Hifz Asl al-Waqf* endowment corpus; direct withdrawals and outward transfers reject with `Waqf Corpus Lock Violation`.
   - `TAKAFUL_POOL`: Cooperative risk-pool reserves; recoverable only per pool governance.
   - `ESCROW_ADL`: Active milestone escrow balances locked via `escrow::fundEscrow`; direct withdrawals reject with `Escrow Lock Violation` until `escrow::releaseMilestone` or 2-of-3 *Tahkim* settlement releases them via `releaseEscrowBalance`.
   - `OPERATOR_OPS`: Custodian operating fees; fee withdrawals are **blocked** whenever the compartment enters `FROZEN_SHORTFALL` or `FROZEN_STALE`.
   - `CHARITY_SINK`: Irrevocable *Taṭhīr* and punitive-penalty sink withdrawable solely by the canonical `"charity"` account.
2. **Real-Time Prudential Snapshots:**
   `custody::prudential_snapshot(custodian, compartment, asset_id)` computes live `solvency_status` (`SOLVENT`, `FROZEN_SHORTFALL`, or `FROZEN_STALE`), `total_liabilities`, `verified_reserve`, `total_purified_to_charity`, and a `VeriTrie` Merkle `receipt_leaf_hash` verifiable offline with zero network connection via `node tools/verify-merkle-proof.mjs`.

---

## 4. Operationalizing the Thesis Across Muabase

- **Pure Software Non-Custodial Corridor (`SELF_CUSTODY`):** [`blueprints/humanitarian-corridor.md`](../blueprints/humanitarian-corridor.md) (`EXTERNAL_ATTESTED` Zakat *Tamlik* 100%, zero PII, *Qabd* confirmation).
- **Full-Reserve Segregated & 2-of-3 *Shura* Cooperative (`WADIAH_TRUST` + `SHURA_CO_CUSTODY`):** [`blueprints/amanah-cooperative.md`](../blueprints/amanah-cooperative.md) (CPA `attestReserve`, `purifyFloatInterest`, `UNILATERAL_USER_EXIT`, `MIRATH_ESTATE`).
- **Rule-Locked Endowment & Public-Square UI:** [`blueprints/waqf-masjid-treasury.md`](../blueprints/waqf-masjid-treasury.md) (`principal_lock`, *shurut* caps, `sites` strict CSP).
- **Scholar-Pinned Escrow + *Tahkim*:** [`blueprints/escrow-tahkim.md`](../blueprints/escrow-tahkim.md) (`SELF_CUSTODY` via `tokens` or `WADIAH_TRUST` / `SHURA_CO_CUSTODY` via `custody`).
