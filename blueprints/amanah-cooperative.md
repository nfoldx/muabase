# Amanah Full-Reserve & *Shura* Co-Custody Cooperative Quickstart

**Operator & Developer Runbook — 15-Minute Local Setup**  
**Canonical Wasm Services:** `custody`, `creds`, `groups`, `staged-tx`, `payrails`, `waqf`, `producers`  
**Regulatory & Fiqh Alignment:** `doc/REGULATORY_THESIS.md` (Software-as-Free-Speech + Continuous Prudential Proof vs. NYDFS `23 NYCRR § 200`), `compliance.md` Sections 4.10–4.11 (`amanah_custody`, `shura_cocustody`, `solvency_proof`, `tathir_purification`, `mirath_recovery`, `intent_preview`).

> **Prefer a 30-Second TypeScript Starter?** Generate a full-reserve custody cooperative starter with `IntentPreview`, *Shura* recovery, and solvency checks pre-wired:
> ```bash
> npx @muabase/cli init my-amanah --template amanah
> ```

---

## 1. Architecture & Prudential Flow

Muabase deployments select transparently among `SELF_CUSTODY`, `SHURA_CO_CUSTODY`, and `WADIAH_TRUST`. This blueprint wires an institutional cooperative under `WADIAH_TRUST` full-reserve custody (`custody`) paired with a personal 2-of-3 `SHURA_CO_CUSTODY` policy (`groups` + `custody::setCustodyPolicy`):

- **7 Segregated Compartments (`zeroComminglingEnforced`):** User *Wadi‘ah* deposits (`WADIAH_DEPOSIT`), Zakat (`ZAKAT_TRUST`), Waqf (`WAQF_CORPUS`), mutual risk pools (`TAKAFUL_POOL`), Escrow (`ESCROW_ADL`), operator revenue (`OPERATOR_OPS`), and float purification (`CHARITY_SINK`) can never commingle.
- **Continuous Merkle Proof of Solvency:** An accredited `"cpa-auditor"` posts `attestReserve` statements; if `verified_reserve < total_liabilities` (`FROZEN_SHORTFALL`) or the attestation ages past `max_attestation_age_sec` (`FROZEN_STALE`), Wasm halts inflows and operator draws while **keeping depositor `withdraw` open**.
- **2-of-3 *Shura* Recovery & Unilateral User Exit:** A depositor binds a Circle of 3 community guardians (`groups::bindAuthPolicy`) so either `UNILATERAL_USER_EXIT` (User + Guardian after timelock) or `MIRATH_ESTATE` (Custodian + Guardian after timelock) recovers balances without unilateral custodian lock-in.
- ***Taṭhīr* Purification:** 100% of any non-compliant bank float interest flows automatically to `"charity"` in `CHARITY_SINK` (`purifyFloatInterest`).

```mermaid
flowchart LR
    CPA["CPA Auditor (cpa1 / creds badge)"] -->|"attestReserve(proof_hash)"| Custody["custody (7 Compartments)"]
    User["Depositor (fatima) + IntentPreview"] -->|"deposit / withdraw (intent_hash)"| Custody
    User -->|"bindAuthPolicy + setCustodyPolicy"| Shura["2-of-3 Shura Guardian Circle (groups)"]
    Shura -->|"UNILATERAL_USER_EXIT / MIRATH_ESTATE"| Custody
    Amin["Amin Custodian (amin)"] -->|"purifyFloatInterest (100%)"| Charity["charity (CHARITY_SINK)"]
    Custody -->|"POST /native/proof/state"| Verifier["Offline Verifier (verify-merkle-proof.mjs)"]
```

---

## 2. Step 1 — Start a Local `psinode` and Boot Services

```bash
# 1. Start local node
psinode ./amanah-db -p aminprod -l 127.0.0.1:8080 --host muabase.localhost

# 2. Boot core + Custody + Groups + Payrails + Waqf packages
psibase -a http://127.0.0.1:8080 boot -p aminprod \
  Accounts AuthSig AuthDelegate AuthDyn Credentials Groups StagedTx Events Tokens Custody Payrails Waqf Producers
```

Create accounts for the issuer council (`majlis`), independent CPA auditor (`cpa1`), custodian (`amin`), depositor (`fatima`), three community guardians (`guard1`–`guard3`), and estate heir (`heir1`):

```bash
psibase -a http://127.0.0.1:8080 create majlis -k <MAJLIS_PUBKEY_PEM>
psibase -a http://127.0.0.1:8080 create cpa1   -k <CPA1_PUBKEY_PEM>
psibase -a http://127.0.0.1:8080 create amin   -k <AMIN_PUBKEY_PEM>
psibase -a http://127.0.0.1:8080 create fatima -k <FATIMA_PUBKEY_PEM>
psibase -a http://127.0.0.1:8080 create guard1 -k <GUARD1_PUBKEY_PEM>
psibase -a http://127.0.0.1:8080 create guard2 -k <GUARD2_PUBKEY_PEM>
psibase -a http://127.0.0.1:8080 create guard3 -k <GUARD3_PUBKEY_PEM>
psibase -a http://127.0.0.1:8080 create heir1  -k <HEIR1_PUBKEY_PEM>
```

---

## 3. Step 2 — Accredit `"cpa-auditor"` & `"amanah-custodian"` Badges (`creds`)

Only independent accounts holding an active `"cpa-auditor"` domain badge (`auditor != custodian`) may call `custody::attestReserve`. Push `amanah-creds.json`:

```json
[
  {
    "sender": "producers+3",
    "service": "creds",
    "method": "authorizeIssuer",
    "data": { "issuer": "majlis", "domain": "cpa-auditor" }
  },
  {
    "sender": "producers+3",
    "service": "creds",
    "method": "authorizeIssuer",
    "data": { "issuer": "majlis", "domain": "amanah-custodian" }
  },
  {
    "sender": "majlis",
    "service": "creds",
    "method": "issueDomainBadge",
    "data": {
      "account": "cpa1",
      "domain": "cpa-auditor",
      "cert_hash": "1a2b3c4d00000000000000000000000000000000000000000000000000000001"
    }
  },
  {
    "sender": "majlis",
    "service": "creds",
    "method": "issueDomainBadge",
    "data": {
      "account": "amin",
      "domain": "amanah-custodian",
      "cert_hash": "2b3c4d5e00000000000000000000000000000000000000000000000000000002"
    }
  }
]
```

```bash
psibase -a http://127.0.0.1:8080 push amanah-creds.json -s <PRODUCER_KEY_PEM> -s <MAJLIS_KEY_PEM>
```

---

## 4. Step 3 — Register Custodian & Open Segregated Compartments (`custody`)

`amin` registers as a custodian and initializes distinct compartments (`WADIAH_DEPOSIT`, `OPERATOR_OPS`, `CHARITY_SINK`) for `asset_id: 1` with a `max_attestation_age_sec` freshness window (`86400` seconds = 24h) (`amanah-compartments.json`):

```json
[
  {
    "sender": "amin",
    "service": "custody",
    "method": "registerCustodian",
    "data": {
      "label": "Amanah Full-Reserve Cooperative",
      "license_registry_hash": "3c4d5e6f00000000000000000000000000000000000000000000000000000003"
    }
  },
  {
    "sender": "amin",
    "service": "custody",
    "method": "openCompartment",
    "data": {
      "compartment": "WADIAH_DEPOSIT",
      "asset_id": 1,
      "max_attestation_age_sec": 86400
    }
  },
  {
    "sender": "amin",
    "service": "custody",
    "method": "openCompartment",
    "data": {
      "compartment": "OPERATOR_OPS",
      "asset_id": 1,
      "max_attestation_age_sec": 86400
    }
  },
  {
    "sender": "amin",
    "service": "custody",
    "method": "openCompartment",
    "data": {
      "compartment": "CHARITY_SINK",
      "asset_id": 1,
      "max_attestation_age_sec": 86400
    }
  }
]
```

```bash
psibase -a http://127.0.0.1:8080 push amanah-compartments.json -s <AMIN_KEY_PEM>
```

---

## 5. Step 4 — Configure 2-of-3 *Shura* Co-Custody & *Mirath* Estate Policy

Cooperative depositors and guardians can onboard using `migrateOAuthAccount` (promoting Google or Apple logins into device WebAuthn passkeys while storing emails off-chain). Before committing a custody policy or deposit, the client SDK builds a deterministic `IntentPreview` (`muabase.intent.v1`) separating *What the System Guarantees* (zero commingling, user exit protection, zero protocol fee extraction) from *What You Are Choosing* (custodian `"amin"`, guardian circle `1`, 7-day timelock, estate directive commitment), producing a non-zero 32-byte `intent_hash`.

With `@muabase/headless-sdk`, create the 3-member guardian Circle (using `lifecycle: 'standing'` for persistent Shura panels, which maps to wire code `2`, or `'milestone'` matching wire `"lifecycle": 0` in `amanah-shura.json` below), bind it, preview, and lock `SHURA_CO_CUSTODY`:

```ts
const guardianCircleId = await client.groups.createCircle({
  namespace: 'fatima',
  label: 'Shura Guardians',
  mandateHash: guardianMandateHash,
  lifecycle: 'standing', // 'milestone' = 0, 'epoch' = 1, 'standing' = 2 on wire
  minSize: 3,
  maxSize: 3,
  quorumThreshold: 2,
  initialMembers: ['guard1', 'guard2', 'guard3'],
});

const policyPreview = client.custody.previewSetCustodyPolicy({
  mode: 'SHURA_CO_CUSTODY',
  custodian: 'amin',
  guardianCircleId,
  timelockSec: 604_800,
  mirathDirectiveHash,
});

await client.custody.setCustodyPolicy({
  mode: 'SHURA_CO_CUSTODY',
  custodian: 'amin',
  guardianCircleId,
  timelockSec: 604_800,
  mirathDirectiveHash,
  intentHash: policyPreview.intentHash,
});
```

To push the raw CLI actions instead, `fatima` forms a 3-member guardian Circle (`guard1`, `guard2`, `guard3`), binds it to `custody` authorization via `groups::bindAuthPolicy`, and locks her `SHURA_CO_CUSTODY` policy with `mirath_directive_hash` (`amanah-shura.json`, using `"lifecycle": 0` for `'milestone'`):

```json
[
  {
    "sender": "fatima",
    "service": "groups",
    "method": "createCircle",
    "data": {
      "parent_group_id": null,
      "parent_circle_id": null,
      "namespace": "fatima",
      "label": "Fatima Shura Guardians",
      "mandate_hash": "4d5e6f7000000000000000000000000000000000000000000000000000000004",
      "lifecycle": 0,
      "min_size": 3,
      "max_size": 7,
      "quorum_threshold": 2,
      "required_domain": null,
      "initial_members": ["guard1", "guard2", "guard3"]
    }
  },
  {
    "sender": "fatima",
    "service": "groups",
    "method": "bindAuthPolicy",
    "data": {
      "account": "fatima",
      "service_name": "custody",
      "method_name": "*",
      "circle_id": 1,
      "intent_hash": "5e6f708100000000000000000000000000000000000000000000000000000005"
    }
  },
  {
    "sender": "fatima",
    "service": "custody",
    "method": "setCustodyPolicy",
    "data": {
      "mode": "SHURA_CO_CUSTODY",
      "custodian": "amin",
      "guardian_circle_id": 1,
      "timelock_sec": 604800,
      "mirath_directive_hash": "6f70819200000000000000000000000000000000000000000000000000000006",
      "intent_hash": "708192a300000000000000000000000000000000000000000000000000000007"
    }
  }
]
```

```bash
psibase -a http://127.0.0.1:8080 push amanah-shura.json -s <FATIMA_KEY_PEM>
```

---

## 6. Step 5 — Segregated Deposit, CPA Solvency Attestation & *Taṭhīr* Purification

1. `fatima` deposits `500000` minor units (\$5,000.00 equivalent) into `WADIAH_DEPOSIT` with her pre-flight `intent_hash`, `cpa1` posts an independent Merkle reserve attestation verifying `500000` in custody reserves, and `amin` sweeps `1250` in incidental bank float interest 100% into `"charity"` inside `CHARITY_SINK` (`amanah-solvency.json`):

```json
[
  {
    "sender": "fatima",
    "service": "custody",
    "method": "deposit",
    "data": {
      "custodian": "amin",
      "compartment": "WADIAH_DEPOSIT",
      "asset_id": 1,
      "amount": 500000,
      "intent_hash": "8192a3b400000000000000000000000000000000000000000000000000000008"
    }
  },
  {
    "sender": "cpa1",
    "service": "custody",
    "method": "attestReserve",
    "data": {
      "custodian": "amin",
      "compartment": "WADIAH_DEPOSIT",
      "asset_id": 1,
      "verified_reserve": 500000,
      "proof_hash": "92a3b4c500000000000000000000000000000000000000000000000000000009"
    }
  },
  {
    "sender": "amin",
    "service": "custody",
    "method": "purifyFloatInterest",
    "data": {
      "custodian": "amin",
      "asset_id": 1,
      "amount": 1250,
      "statement_hash": "a3b4c5d600000000000000000000000000000000000000000000000000000010"
    }
  }
]
```

```bash
psibase -a http://127.0.0.1:8080 push amanah-solvency.json -s <FATIMA_KEY_PEM> -s <CPA1_KEY_PEM> -s <AMIN_KEY_PEM>
```

2. Query live prudential invariants (`prudentialSnapshot`) via native subdomain GraphQL:

```bash
curl -s -X POST http://custody.muabase.localhost:8080/graphql \
  -H "Content-Type: application/json" \
  -d '{"query":"{ prudentialSnapshot(custodian: \"amin\", compartment: \"WADIAH_DEPOSIT\", assetId: 1) { custodian compartment assetId solvencyStatus totalLiabilities verifiedReserve zeroComminglingEnforced totalPurifiedToCharity lastAttestedAt receiptLeafHash } }"}'
```

> **Automatic Circuit Breakers:** Whenever `verified_reserve < total_liabilities`, `solvencyStatus` flips automatically to `FROZEN_SHORTFALL`; if `now - last_attested_at > max_attestation_age_sec`, it flips to `FROZEN_STALE`. In both states, Wasm aborts new `deposit` inflows and custodian `OPERATOR_OPS` withdrawals while **always keeping depositor `withdraw` open**.

---

## 7. Step 6 — 2-of-3 *Shura* Unilateral User Exit & *Mirath* Estate Recovery

Even if `amin` goes offline or refuses cooperation, `fatima` plus one Circle guardian (`guard1`) execute `UNILATERAL_USER_EXIT` after the 7-day timelock (`amanah-recovery.json`). A second proposal illustrates *Mirath* estate succession (`MIRATH_ESTATE`, Custodian + Guardian -> `heir1`):

```json
[
  {
    "sender": "fatima",
    "service": "custody",
    "method": "proposeRecovery",
    "data": {
      "account": "fatima",
      "kind": "UNILATERAL_USER_EXIT",
      "new_controller": "fatima",
      "evidence_hash": "b4c5d6e700000000000000000000000000000000000000000000000000000011"
    }
  },
  {
    "sender": "guard1",
    "service": "custody",
    "method": "approveRecovery",
    "data": { "request_id": 1 }
  },
  {
    "sender": "amin",
    "service": "custody",
    "method": "proposeRecovery",
    "data": {
      "account": "fatima",
      "kind": "MIRATH_ESTATE",
      "new_controller": "heir1",
      "evidence_hash": "c5d6e7f800000000000000000000000000000000000000000000000000000012"
    }
  },
  {
    "sender": "guard2",
    "service": "custody",
    "method": "approveRecovery",
    "data": { "request_id": 2 }
  }
]
```

Once `created_at + timelock_sec` elapses, finalize either approved request (`request_id: 1` or `2`):

```json
[
  {
    "sender": "fatima",
    "service": "custody",
    "method": "executeRecovery",
    "data": { "request_id": 1 }
  }
]
```

---

## 8. Step 7 — Verify Anchored Merkle Solvency Proof & Run Crate Tests

Export an anchored `veritrie.state_proof.v1` proof for `CompartmentTable` or `AccountBalanceTable` and verify offline:

```bash
curl -s -X POST http://127.0.0.1:8080/native/proof/state \
  -H "Content-Type: application/json" \
  -d '{"db":"service","keyHex":"<CUSTODY_COMPARTMENT_KV_KEY_HEX>"}' \
  > custody-solvency-proof.json

node tools/verify-merkle-proof.mjs custody-solvency-proof.json
```

Run the local Rust unit and Wasm build checks for `custody`:

```bash
cargo test --manifest-path packages/user/Cargo.toml -p custody --lib
cargo check --manifest-path packages/user/Cargo.toml -p custody --target wasm32-wasip1
```

## 9. Troubleshooting

- **`Custody compartment frozen (FROZEN_SHORTFALL / FROZEN_STALE)`:** Either the latest `verified_reserve` dropped below `total_liabilities` or `max_attestation_age_sec` expired. An independent `"cpa-auditor"` must post a fresh `attestReserve` covering `>= total_liabilities`. Depositor `withdraw` calls remain unlocked throughout.
- **`Missing bound Shura guardian circle policy`:** Call `groups::bindAuthPolicy` for `(account, "custody", "*")` (or `"approveRecovery"`) before `custody::setCustodyPolicy` under `SHURA_CO_CUSTODY`.
- **`Timelock has not elapsed`:** `executeRecovery` enforces `now >= created_at + timelock_sec` so depositors and guardians always have a transparent objection window.
