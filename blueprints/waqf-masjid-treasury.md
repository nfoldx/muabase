# Programmable *Waqf* & Masjid Treasury OS Quickstart

**Operator & Developer Runbook — 15-Minute Local Setup**  
**Canonical Wasm Services:** `waqf` (`packages/user/Waqf`), `groups` (`packages/user/Groups`), `auth-delg`, `auth-dyn`, `auth-rcovr`, `staged-tx`, `creds`, `payrails`, `custody`, `invite`  
**Regulatory & Fiqh Alignment:** `compliance.md` Invariant 6 (*Hifz Asl al-Waqf* — Immutable Corpus Lock, AAOIFI Standard No. 33), `doc/REGULATORY_THESIS.md` (`WAQF_CORPUS` full-reserve segregation & explicit `intent_hash`), and Board-Quorum Stewardship.

> **Prefer a 30-Second TypeScript Starter?** Generate a runnable Masjid Treasury project shipping the strict-CSP Public Square UI, React 19 source, and offline Merkle verifier:
> ```bash
> npx @muabase/cli init my-waqf --template waqf
> ```

---

## 1. Architecture & Governance Flow

A *Waqf* or Masjid endowment separates **immutable principal (*asl*)** from **distributable yield**, enforces donor stipulations (*shurut* categories + per-disbursement and periodic caps) deterministically at execution time, requires a **2-of-3 board quorum** (either natively in `waqf` or via `auth-dyn` + `staged-tx`), emits `VeriTrie` Merkle audit receipts, and supports **board-quorum treasurer key recovery** without risking single-person fund loss or lockout.

> **3-Fund Segregation Pattern (Perpetual Corpus vs. Spendable Operating Treasury vs. Zakat):**
> - **Perpetual Endowment (`waqf` + `auth-delg`):** `corpus_principal` is permanently locked (`principal_locked == true`); only net yield flows out. Optional institutional custody anchors reserves inside `custody`'s segregated `WAQF_CORPUS` compartment.
> - **Spendable Operating Treasury (`masjidops` via `auth-dyn` + `staged-tx` + `payrails`):** Day-to-day spendable operating budgets live in a separate multisig account fed by `waqf` via `PeriodPolicy.tranche_sink_account` as a one-way *shurut*-capped yield faucet.
> - **Restricted Relief (`payrails` `ZAKAT_TAMLIK_100`):** 100% pass-through Zakat disbursements stay separate via zero-fee splits and `staged-tx` dual-witness + *Qabd* attestations.

```mermaid
flowchart LR
    Founder["Founder / Masjid Board"] -->|"createEndowment (shurut + corpus lock)"| Waqf["waqf"]
    Founder -->|"setEndowmentPolicy (immutable lock)"| AuthDelg["auth-delg"]
    Yield["Yield / Rental / Donation Inflow"] -->|"recordYieldInflow"| Waqf
    Board1["Board Member 1 (chair)"] -->|"proposeDisbursement"| Waqf
    Board2["Board Member 2 (treas)"] -->|"approveDisbursement (2-of-3 quorum)"| Waqf
    Waqf -->|"Shurut + Cap + Corpus Lock OK"| Receipt["Double-Entry Audit Receipt"]
    Receipt -->|"POST /native/proof/state"| Verifier["Offline Verifier (verify-merkle-proof.mjs)"]
    Board1 & Board3["Board Member 3 (trustee)"] -->|"proposeKeyRecovery / approveKeyRecovery"| Waqf
```

---

## 2. Step 1 — Spin Up Local `psinode` and Boot Treasury Services

```bash
# 1. Start local node
psinode ./masjid-db -p masjidprod -l 127.0.0.1:8080 --host muabase.localhost

# 2. Boot system + Waqf packages
psibase -a http://127.0.0.1:8080 boot -p masjidprod \
  Accounts AuthSig AuthDelegate AuthDyn AuthRecover Credentials StagedTx Invite Events Tokens Payrails Custody Waqf Producers
```

Create the institutional endowment account and 3 board member accounts (plus a standby replacement seat for key-recovery simulation; pass `-k <pubkey.pem>` or `-i` for local keyless testing):

```bash
psibase -a http://127.0.0.1:8080 create masjid   -k <MASJID_PUBKEY_PEM>
psibase -a http://127.0.0.1:8080 create chair    -k <CHAIR_PUBKEY_PEM>
psibase -a http://127.0.0.1:8080 create treas    -k <TREAS_PUBKEY_PEM>
psibase -a http://127.0.0.1:8080 create trustee  -k <TRUSTEE_PUBKEY_PEM>
psibase -a http://127.0.0.1:8080 create treas2   -k <TREAS2_PUBKEY_PEM>
psibase -a http://127.0.0.1:8080 create school   -k <SCHOOL_PUBKEY_PEM>
```

> **Zero-Friction Board Onboarding (`invite`, OAuth Passkeys & Gasless Quotas):** Board trustees or masjid staff can onboard either via sponsored invites (`invite::createInvite` + `invite::createAccount`, see `doc/src/default-apps/invite.md`) or by upgrading existing Google/Apple OAuth logins directly to WebAuthn passkeys via `migrateOAuthAccount` paired with `client.creds.enableGaslessActions`.

---

## 3. Step 2 — Create a Rule-Locked Endowment & Activate Immutable Corpus Lock

Use `@muabase/headless-sdk` to render a pre-flight `IntentPreview` (`muabase.intent.v1`) and compute `intentHash` automatically before board sign-off:

```ts
const preview = client.waqf.previewCreateEndowment({
  founder: 'masjid',
  label: 'Masjid Noor Perpetual Waqf',
  corpusPrincipal: 50_000_000,
  shurutHash,
  scholarAttestationHash,
  allowedCategories: ['utilities', 'education', 'relief'],
  maxSingleDisbursement: 1_500_000,
  boardMembers: ['chair', 'treas', 'trustee'],
  quorumThreshold: 2,
  custodianAccount: 'amanah-custodian',
});

await client.waqf.createEndowment({
  label: 'Masjid Noor Perpetual Waqf',
  corpusPrincipal: 50_000_000,
  shurutHash,
  scholarAttestationHash,
  allowedCategories: ['utilities', 'education', 'relief'],
  maxSingleDisbursement: 1_500_000,
  boardMembers: ['chair', 'treas', 'trustee'],
  quorumThreshold: 2,
  custodianAccount: 'amanah-custodian',
  intentHash: preview.intentHash,
});
```

Or run via CLI actions: create `waqf-create.json` to (a) lock the `masjid` account's principal policy in `auth-delg::setEndowmentPolicy` (immutable once activated), (b) register the endowment in `waqf::createEndowment` with immutable *shurut* categories and spending cap, and (c) record initial distributable yield:

```json
[
  {
    "sender": "masjid",
    "service": "auth-delg",
    "method": "setEndowmentPolicy",
    "data": {
      "account": "masjid",
      "yield_account": "waqf",
      "approved_investments": ["tokens", "waqf"],
      "intent_hash": "1010101010101010101010101010101010101010101010101010101010101010"
    }
  },
  {
    "sender": "masjid",
    "service": "waqf",
    "method": "createEndowment",
    "data": {
      "label": "Al-Noor Masjid Scholarship Waqf",
      "corpus_principal": 1000000,
      "shurut_hash": "1111111111111111111111111111111111111111111111111111111111111111",
      "scholar_attestation_hash": "2222222222222222222222222222222222222222222222222222222222222222",
      "allowed_categories": ["scholarship", "masjid_utilities"],
      "max_single_disbursement": 30000,
      "board_members": ["chair", "treas", "trustee"],
      "quorum_threshold": 2,
      "custodian_account": null,
      "intent_hash": "2020202020202020202020202020202020202020202020202020202020202020"
    }
  },
  {
    "sender": "masjid",
    "service": "waqf",
    "method": "recordYieldInflow",
    "data": {
      "endowment_id": 1,
      "amount": 50000,
      "source_ref": "Q1-rental-yield-statement-2026"
    }
  }
]
```

```bash
psibase -a http://127.0.0.1:8080 push waqf-create.json -s <MASJID_KEY_PEM>
```

Verify the immutable `auth-delg` policy via GraphQL (`AuthDelegate` is a C++ service, so reflected fields use `snake_case`):

```bash
curl -s -X POST http://auth-delg.muabase.localhost:8080/graphql \
  -H "Content-Type: application/json" \
  -d '{"query":"{ endowmentPolicy(account: \"masjid\") { account distributable_yield_account approved_investment_targets intent_hash is_endowment } }"}'
```

---

## 4. Step 3 — Execute a 2-of-3 Board Disbursement

### Option A: Native 2-of-3 Board Quorum (`waqf`)
1. `chair` proposes a `\$200.00` (`20000` cents) `"scholarship"` disbursement backed by a salted invoice commitment hash (keeping student PII off-chain; `"include_proposer_approval": true` records `chair`'s vote explicitly from a non-silent `IntentPreview`):
   ```json
   [
     {
       "sender": "chair",
       "service": "waqf",
       "method": "proposeDisbursement",
       "data": {
         "endowment_id": 1,
         "recipient": "school",
         "category": "scholarship",
         "amount": 20000,
         "evidence_commitment_hash": "3333333333333333333333333333333333333333333333333333333333333333",
         "include_proposer_approval": true
       }
     }
   ]
   ```
2. `treas` approves proposal `1` — meeting the 2-of-3 quorum and settling atomically while preserving `corpus_principal == 1000000` and emitting `disbursementSettled`:
   ```json
   [
     {
       "sender": "treas",
       "service": "waqf",
       "method": "approveDisbursement",
       "data": { "proposal_id": 1 }
     }
   ]
   ```

### Option B: `staged-tx` + `auth-dyn` Board Multisig Path
When `masjid` uses `auth-dyn` (weighted board multisig via `groups` + `staged-tx`), board members propose and accept a staged transaction targeting `waqf::executeStagedDisbursement`:
- `staged-tx::propose` wraps `{ sender: "masjid", service: "waqf", method: "executeStagedDisbursement", data: { ... } }`
- `staged-tx::accept` collects 2-of-3 board signatures; once accepted, `staged-tx` executes `executeStagedDisbursement` atomically.

### Step 3B — Periodic Yield Attestation & Two-Account Operating Treasury Faucet (`PeriodPolicy`)

To fund a spendable operating account (`masjidops`, governed by `auth-dyn` + `staged-tx` + `payrails`) from locked endowment yield without ever exposing `corpus_principal`, lock an immutable `PeriodPolicy` (`200 bps` = 2% periodic tranche cap on `masjid_utilities`, `500 bps` anti-inflation yield ceiling, bound by explicit `intent_hash`), attest the off-chain brokerage statement (`\$350.00` gross yield − `\$50.00` custody expenses = `\$300.00` net yield), co-attest with an accredited `cpa-auditor` (`audit1`, or finalize via a second board member calling `approveYieldAttestation`), and release `\$200.00` (`20000` cents) into `masjidops`:

```json
[
  {
    "sender": "masjid",
    "service": "waqf",
    "method": "configurePeriodPolicy",
    "data": {
      "endowment_id": 1,
      "period_cap_bps": 200,
      "max_period_yield_bps": 500,
      "tranche_category": "masjid_utilities",
      "tranche_sink_account": "masjidops",
      "auditor_badge_domain": "cpa-auditor",
      "allow_auditor_co_attest": true,
      "auto_release_on_auditor_attest": false,
      "intent_hash": "7777777777777777777777777777777777777777777777777777777777777777"
    }
  },
  {
    "sender": "chair",
    "service": "waqf",
    "method": "proposeYieldAttestation",
    "data": {
      "endowment_id": 1,
      "period_id": "2026-Q4",
      "statement_hash": "5555555555555555555555555555555555555555555555555555555555555555",
      "gross_yield": 35000,
      "custody_expenses": 5000,
      "net_yield": 30000,
      "auto_release_tranche": false,
      "supersedes_attestation_id": null
    }
  },
  {
    "sender": "audit1",
    "service": "waqf",
    "method": "attestYieldAsAuditor",
    "data": {
      "attestation_id": 1,
      "domain_badge": "cpa-auditor"
    }
  },
  {
    "sender": "masjid",
    "service": "waqf",
    "method": "releasePeriodTranche",
    "data": {
      "endowment_id": 1,
      "period_id": "2026-Q4",
      "amount": 20000,
      "evidence_hash": "6666666666666666666666666666666666666666666666666666666666666666"
    }
  }
]
```

> Push each action signed by its respective caller key (`masjid` — or a `staged-tx` proposal executed by `masjid` — `chair`, and `audit1` holding an active Circle-governed `"cpa-auditor"` badge in `creds`).

Query the locked `PeriodPolicy` and cumulative `PeriodLedger` via GraphQL:

```bash
curl -s -X POST http://waqf.muabase.localhost:8080/graphql \
  -H "Content-Type: application/json" \
  -d '{"query":"{ periodPolicy(endowmentId: 1) { periodCapBps maxPeriodYieldBps trancheCategory trancheSinkAccount allowAuditorCoAttest locked } periodLedgers(endowmentId: 1) { periodId periodCapAmount yieldAttested trancheReleased } }"}'
```

---

## 5. Step 4 — Verify Public Aggregate Conservation & Offline Audit Receipt

Anyone (donors, congregants, external auditors) can verify that `corpus_principal` is untouched and total yield minus disbursements balances exactly—without seeing private beneficiary invoices:

```bash
curl -s -X POST http://waqf.muabase.localhost:8080/graphql \
  -H "Content-Type: application/json" \
  -d '{"query":"{ aggregateTreasury { endowmentCount totalCorpusLocked totalYieldAvailable totalDisbursed } disbursement(proposalId: 1) { proposalId category amount executed receiptLeafHash approvals } }"}'
```

Export an anchored `veritrie.state_proof.v1` proof for the disbursement and verify it offline:

```bash
curl -s -X POST http://127.0.0.1:8080/native/proof/state \
  -H "Content-Type: application/json" \
  -d '{"db":"service","keyHex":"<WAQF_PROPOSAL_KV_KEY_HEX>"}' \
  > waqf-receipt-proof.json

node tools/verify-merkle-proof.mjs waqf-receipt-proof.json
```

---

## 6. Step 5 — Simulate Board-Quorum Treasurer Key Recovery

If `treas` loses their device key, the remaining 2 board members (`chair` and `trustee`) rotate the treasurer seat to `treas2` without losing access to the endowment or breaking corpus invariants (sign with both `-s <CHAIR_KEY_PEM> -s <TRUSTEE_KEY_PEM>` or push each action separately):

```json
[
  {
    "sender": "chair",
    "service": "waqf",
    "method": "proposeKeyRecovery",
    "data": {
      "endowment_id": 1,
      "old_member": "treas",
      "new_member": "treas2",
      "new_pubkey_spki_hash": "4444444444444444444444444444444444444444444444444444444444444444"
    }
  },
  {
    "sender": "trustee",
    "service": "waqf",
    "method": "approveKeyRecovery",
    "data": { "recovery_id": 1 }
  }
]
```

> For single-account key recovery on `waqf` itself, pair with `auth-rcovr::recover(account, recovery_key)` (time-limited temporary key strictly scoped to `auth-rcovr::setKey`).

---

## 7. Run Local BDD Verification Tests

```bash
cargo test --manifest-path packages/user/Cargo.toml -p waqf --lib
cargo check --manifest-path packages/user/Cargo.toml -p waqf --target wasm32-wasip1
```

## 8. Troubleshooting

- **`Waqf Corpus Lock Violation`:** Requested `amount` exceeds `yield_balance`. Corpus principal (`corpus_principal`) can never be spent.
- **`Shurut policy check failed`:** Either `category` is not in `allowed_categories` or `amount > max_single_disbursement`.
- **`EndowmentPolicy: corpus lock is immutable once activated`:** `auth-delg::setEndowmentPolicy` intentionally blocks modifying an already-active principal lock.
