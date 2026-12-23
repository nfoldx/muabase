---
name: muabase-humanitarian-waqf
description: Implement zero-fee Zakat Tamlik 100% humanitarian corridors, zero-PII dual-witness Asnaf & Qabd attestations, programmable Waqf & Masjid Treasury OS (waqf), Muamalat Tahkim milestone escrow (escrow), and full-reserve Amanah custody & Shura/Mirath recovery (custody). Use when building charitable, endowment, remittance, cooperative custody, or arbitration workflows on Muabase.
---

# Muabase Humanitarian Corridor, Waqf Treasury, Tahkim & Amanah Custody Skill

Use this skill for high-assurance institutional, cooperative, and charitable workflows governed by strict non-extractive invariants, Continuous Prudential Proof (`doc/REGULATORY_THESIS.md`), and Preserved Moral Agency (`muabase.intent.v1`).

## 1. Zero-Fee Zakat *Tamlik* & Humanitarian Corridors

- **Canonical Services**: `"netting"` (bridge corridor discovery), `"staged-tx"` (zero-PII dual-witness `asnaf_gate` + *Qabd* receipt), `"payrails"` (`ZAKAT_TAMLIK_100` split).
- **Mandatory Invariants**:
  - `protocol_fee_deduction` **MUST be `0`** (`Tamlik Violation` otherwise).
  - Optional `sadaqah_tip_amount > 0` requires an explicit `infra_ops_vault` distinct from `"charity"` to cover gas and FX spreads without touching Zakat principal.
  - `recipient_commitment_hash`, `non_commercial_personal_declaration_hash`, `qabd_evidence_hash`, `settlement_proof_hash`, and `intent_hash` must be 64-hex-char SHA-256 digests. **Zero beneficiary PII** (no names, addresses, or plaintext IBANs on-chain).
  - `corridor_jurisdiction` must be uppercase ISO-3166-1 alpha-2 (e.g. `"TR"`, `"AE"`, `"UA"`, `"UZ"`).
  - `asnaf_category` must be one of `"FUQARA"`, `"MASAKIN"`, `"GHARIMIN"`, `"IBN_AL_SABIL"`, `"GENERAL_SADAQAH"`.
  - Humanitarian witnesses require an active Circle-governed `domain_badge = "humanitarian-verifier"` in `"creds"`, with `witness_quorum >= 2` (zero global numeric person-scoring).
  - Before `payrails::confirmRemittanceSettlement` settles a `ZAKAT_TAMLIK_100` split (called by an independent co-attestor `!= donor` with `settlement_proof_hash`), `staged-tx::confirmQabdReceipt` MUST record confirmed beneficiary possession (*Qabd*). Specify `settlement_track` (`"EXTERNAL_ATTESTED"` or `"CUSTODIAL_ATOMIC"`) and `intent_hash`.

## 2. Perpetual Endowment (`"waqf"`) & 3-Fund Treasury Segregation

- Core actions: `createEndowment`, `recordYieldInflow`, `proposeDisbursement`, `approveDisbursement`, `proposeKeyRecovery`, `approveKeyRecovery`, `configurePeriodPolicy`, `proposeYieldAttestation`, `approveYieldAttestation`, `attestYieldAsAuditor`, `releasePeriodTranche`.
- Required explicit parameters:
  - `createEndowment` requires `custodian_account` (`Option<AccountNumber>`) and `intent_hash` (`64-hex`).
  - `proposeDisbursement` requires explicit boolean `include_proposer_approval` (no silent implicit consent).
  - `configurePeriodPolicy` and `auth-delg::setEndowmentPolicy` require `intent_hash`; `auth-delg::proposeTargetMigration` / `executeTargetMigration` enforce timelocked scholar-attested target changes without unlocking corpus.
  - Auditor co-attestation (`attestYieldAsAuditor`) requires an active `"cpa-auditor"` `domain_badge` in `"creds"`.
- **3-fund segregation rule** (never unlock endowment corpus inside `"waqf"`):
  - **Perpetual Endowment (locked corpus, yield-only spend):** `"waqf"` + `"auth-delg"` (`principal_lock`).
  - **Spendable Operating Treasury (principal spendable by board quorum):** compose `"groups"` + `"auth-dyn"` + `"staged-tx"` + `"tokens"` / `"payrails"`; route `"waqf"` yield tranches into the operating account via `PeriodPolicy.tranche_sink_account` as a one-way *shurut*-capped faucet.
  - **Zakat / Restricted Relief (100% pass-through, 0% fee):** `"staged-tx"` (`asnaf_gate`) + `"payrails"` (`ZAKAT_TAMLIK_100`).
- Amounts use integer minor units (cents).

## 3. Commercial Muamalat & Native Tahkim (`"escrow"`)

- Core actions: `registerTemplate` (requires active `"shariah-reviewer"` `domain_badge` in `"creds"`), `createContract`, `fundEscrow`, `releaseMilestone`, `raiseDispute`, `castTahkimVote`.
- `createContract` requires `payment_token_id`, `custody_mode` (`"SELF_CUSTODY"` via `tokens`, or `"SHURA_CO_CUSTODY"` / `"WADIAH_TRUST"` via `custody::lockEscrowBalance` / `releaseEscrowBalance`), `custodian`, and `intent_hash` (`64-hex`).

## 4. Full-Reserve *Amānah* Custody & *Shura* / *Mīrāth* Recovery (`"custody"`)

- Core actions: `registerCustodian`, `openCompartment`, `deposit`, `withdraw`, `transferCompartment`, `lockEscrowBalance`, `releaseEscrowBalance`, `assertCompartmentSolvent`, `attestReserve`, `purifyFloatInterest`, `setCustodyPolicy`, `proposeRecovery`, `approveRecovery`, `executeRecovery`.
- **7 Segregated Compartments**: `WADIAH_DEPOSIT`, `ZAKAT_TRUST`, `WAQF_CORPUS`, `TAKAFUL_POOL`, `ESCROW_ADL`, `OPERATOR_OPS`, `CHARITY_SINK`. Commingling into `OPERATOR_OPS` or draining `WAQF_CORPUS`/`ZAKAT_TRUST` panics at Wasm state transition.
- **Asymmetric Solvency Circuit Breakers**: Accredited `"cpa-auditor"` calls `attestReserve`; if `verified_reserve < total_liabilities` (`FROZEN_SHORTFALL`) or stale (`FROZEN_STALE`), new deposits and `OPERATOR_OPS` fee draws are blocked while user withdrawals remain open.
- ***Taṭhīr* & *Shura*/*Mīrāth***: `purifyFloatInterest` routes 100% of legacy float interest to `"charity"`; `SHURA_CO_CUSTODY` supports 2-of-3 `LOST_KEY`, `MIRATH_ESTATE` (requires `mirath_directive_hash`), and custodian-bypassing `UNILATERAL_USER_EXIT`.

## 5. Agency, Anti-Coercion & Toil-Automation Rule

Follow the core agency rule in `.agents/skills/muabase/SKILL.md`: enforce custody, *Tamlik*, and *shurut* rules in Wasm (with `IntentPreview` / explicit `intent_hash`, no human ranking, and automated receipts, *Taṭhīr* entries, selective-disclosure encryption, and offline Merkle verification).

## Reference Quickstarts

- `blueprints/humanitarian-corridor.md`
- `blueprints/waqf-masjid-treasury.md`
- `blueprints/escrow-tahkim.md`
- `blueprints/amanah-cooperative.md`
