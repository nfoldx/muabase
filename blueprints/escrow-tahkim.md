# Escrowed Commercial *Muamalat* + Native *Tahkim* Arbitration Quickstart

**Operator & Developer Runbook — 15-Minute Local Setup**  
**Canonical Wasm Services:** `escrow` (`packages/user/Escrow`), `staged-tx`, `creds`, `custody`, `auth-dyn`  
**Regulatory & Fiqh Alignment:** Deterministic *Istisna'* (AAOIFI No. 11) / *Mudarabah* (AAOIFI No. 13) state machine, scholar-attested template pinning (`"shariah-reviewer"` badge), zero-plaintext B2B terms, transparent custody mode (`SELF_CUSTODY` / `SHURA_CO_CUSTODY` / `WADIAH_TRUST`), explicit `intent_hash`, and 2-of-3 *Tahkim* panel arbitration.

> **Prefer a 30-Second TypeScript Starter?** Generate a runnable B2B escrow & arbitration starter in one command:
> ```bash
> npx @muabase/cli init my-escrow --template escrow
> ```

---

## 1. Contract State Machine & *Tahkim* Flow

Every commercial contract must reference an active **scholar-attested template hash** (`registerTemplate` by an accredited `"shariah-reviewer"`), store only a **32-byte commitment hash** of confidential B2B specifications (`terms_commitment_hash`), declare an explicit `custody_mode` + `intent_hash`, and designate **3 independent arbitrators**. On a contested milestone, either party freezes the contract into `DISPUTED` (blocking unilateral releases) until a **2-of-3 *tahkim* panel** issues a binding, escrow-conserving award (`AWARD_CONTRACTOR`, `REFUND_FUNDER`, or `SPLIT`).

```mermaid
stateDiagram-v2
    [*] --> CREATED: createContract(scholar templateHash + 3 arbitrators)
    CREATED --> FUNDED: fundEscrow (funder)
    FUNDED --> FUNDED: releaseMilestone (happy path -> audit receipt)
    FUNDED --> SETTLED: Final milestone released
    FUNDED --> DISPUTED: raiseDispute (funder or contractor freezes escrow)
    DISPUTED --> SETTLED: castTahkimVote (2-of-3 quorum -> award receipt)
```

---

## 2. Step 1 — Spin Up Local `psinode` and Boot Services

```bash
# 1. Start local node
psinode ./muamalat-db -p tradeprod -l 127.0.0.1:8080 --host muabase.localhost

# 2. Boot system + Escrow + Custody packages
psibase -a http://127.0.0.1:8080 boot -p tradeprod \
  Accounts AuthSig AuthDyn Credentials StagedTx Events Tokens Custody Escrow Producers
```

Create the issuer council, scholar, commercial counterparties, and 3-member *tahkim* arbitration panel (pass `-k <pubkey.pem>` or `-i` for local keyless testing):

```bash
psibase -a http://127.0.0.1:8080 create majlis  -k <MAJLIS_PUBKEY_PEM>
psibase -a http://127.0.0.1:8080 create scholar -k <SCHOLAR_PUBKEY_PEM>
psibase -a http://127.0.0.1:8080 create buyer   -k <BUYER_PUBKEY_PEM>
psibase -a http://127.0.0.1:8080 create builder -k <BUILDER_PUBKEY_PEM>
psibase -a http://127.0.0.1:8080 create arb1    -k <ARB1_PUBKEY_PEM>
psibase -a http://127.0.0.1:8080 create arb2    -k <ARB2_PUBKEY_PEM>
psibase -a http://127.0.0.1:8080 create arb3    -k <ARB3_PUBKEY_PEM>
```

---

## 3. Step 2 — Accredit `"shariah-reviewer"` & Register a Scholar-Attested *Istisna'* Template

`escrow::registerTemplate` checks that the caller holds an active `"shariah-reviewer"` badge in `creds`. First authorize `majlis` to issue `"shariah-reviewer"` credentials to `scholar`, then `scholar` pins the canonical SHA-256 digest of the AAOIFI Standard No. 11 *Istisna'* legal template and certificate (`register-template.json`):

```json
[
  {
    "sender": "producers+3",
    "service": "creds",
    "method": "authorizeIssuer",
    "data": { "issuer": "majlis", "domain": "shariah-reviewer" }
  },
  {
    "sender": "majlis",
    "service": "creds",
    "method": "issueDomainBadge",
    "data": {
      "account": "scholar",
      "domain": "shariah-reviewer",
      "cert_hash": "9999999999999999999999999999999999999999999999999999999999999999"
    }
  },
  {
    "sender": "scholar",
    "service": "escrow",
    "method": "registerTemplate",
    "data": {
      "contract_kind": "ISTISNA",
      "template_hash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "certificate_hash": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "standard_ref": "AAOIFI-11"
    }
  }
]
```

```bash
psibase -a http://127.0.0.1:8080 push register-template.json -s <PRODUCER_KEY_PEM> -s <MAJLIS_KEY_PEM> -s <SCHOLAR_KEY_PEM>
```

---

## 4. Step 3 — Lock Milestone Escrow (Zero-Plaintext B2B Terms)

Counterparties and *Tahkim* arbitrators can onboard cleanly from existing OAuth logins via `migrateOAuthAccount` (keeping keys scoped to `escrow`, `custody`, and `staged-tx`).

Before submitting `create-and-fund.json` below, generate `terms_commitment_hash` and `intent_hash` automatically with `@muabase/headless-sdk`: seal the confidential B2B statement of work off-chain via `sealSelectiveDisclosureEnvelope` (`sdk/headless-sdk/src/privacy.ts`) for `buyer`, `builder`, and `arb1`/`arb2`/`arb3`, review the pre-flight `IntentPreview` (`muabase.intent.v1`), and dispatch `createContract`:

```ts
import { sealSelectiveDisclosureEnvelope } from '@muabase/headless-sdk';

const envelope = await sealSelectiveDisclosureEnvelope(
  JSON.stringify({ deliverable: 'Solar Microgrid Phase 1', specVersion: '1.0' }),
  [
    { viewerId: 'buyer', secret: buyerViewSecret },
    { viewerId: 'builder', secret: builderViewSecret },
    { viewerId: 'arb1', secret: arb1ViewSecret },
  ],
);

const preview = client.escrow.previewCreateContract({
  templateId: 1,
  expectedTemplateHash,
  contractor: 'builder',
  arbitrators: ['arb1', 'arb2', 'arb3'],
  milestoneAmounts: [300_000, 700_000],
  termsCommitmentHash: envelope.commitmentHex,
  paymentTokenId: 1,
  custodyMode: 'SELF_CUSTODY',
  custodian: null,
});

await client.escrow.createContract({
  templateId: 1,
  expectedTemplateHash,
  contractor: 'builder',
  arbitrators: ['arb1', 'arb2', 'arb3'],
  milestoneAmounts: [300_000, 700_000],
  termsCommitmentHash: envelope.commitmentHex,
  paymentTokenId: 1,
  custodyMode: 'SELF_CUSTODY',
  custodian: null,
  intentHash: preview.intentHash,
});
```

In raw action form (`create-and-fund.json`), specify `"SELF_CUSTODY"` (`"custodian": null`); regulated institutional deployments choose `"WADIAH_TRUST"` or `"SHURA_CO_CUSTODY"` paired with `custody::lockEscrowBalance`:

```json
[
  {
    "sender": "buyer",
    "service": "escrow",
    "method": "createContract",
    "data": {
      "template_id": 1,
      "expected_template_hash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "contractor": "builder",
      "arbitrators": ["arb1", "arb2", "arb3"],
      "milestone_amounts": [40000, 60000],
      "terms_commitment_hash": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
      "payment_token_id": 1,
      "custody_mode": "SELF_CUSTODY",
      "custodian": null,
      "intent_hash": "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
    }
  },
  {
    "sender": "buyer",
    "service": "escrow",
    "method": "fundEscrow",
    "data": { "contract_id": 1 }
  }
]
```

```bash
psibase -a http://127.0.0.1:8080 push create-and-fund.json -s <BUYER_KEY_PEM>
```

---

## 5. Step 4 — Happy Path: Release Milestone 1

When Milestone 1 (`40000` minor units) is delivered and inspected, `buyer` releases it against a 32-byte inspection evidence hash (`release-m1.json`):

```json
[
  {
    "sender": "buyer",
    "service": "escrow",
    "method": "releaseMilestone",
    "data": {
      "contract_id": 1,
      "milestone_evidence_hash": "0101010101010101010101010101010101010101010101010101010101010101"
    }
  }
]
```

```bash
psibase -a http://127.0.0.1:8080 push release-m1.json -s <BUYER_KEY_PEM>
```

---

## 6. Step 5 — Contested Path: Freeze in Dispute & Resolve via 2-of-3 *Tahkim* Panel

Suppose Milestone 2 (`60000` remaining in escrow) is contested due to partial delivery delay:

1. **Freeze contract into `DISPUTED` (`raise-dispute.json`):**
   ```json
   [
     {
       "sender": "builder",
       "service": "escrow",
       "method": "raiseDispute",
       "data": {
         "contract_id": 1,
         "evidence_commitment_hash": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"
       }
     }
   ]
   ```
   While `status == "DISPUTED"`, any unilateral `releaseMilestone` call aborts with `Milestone release blocked`.

2. **Two of three independent arbitrators (`arb1`, `arb2`) review the selective-disclosure evidence bundle and vote a conserving `SPLIT` (`20000` refunded to `buyer`, `40000` awarded to `builder`; push separately or pass `-s <ARB1_KEY_PEM> -s <ARB2_KEY_PEM>`):**
   ```json
   [
     {
       "sender": "arb1",
       "service": "escrow",
       "method": "castTahkimVote",
       "data": {
         "contract_id": 1,
         "ruling_kind": "SPLIT",
         "funder_amount": 20000,
         "contractor_amount": 40000
       }
     },
     {
       "sender": "arb2",
       "service": "escrow",
       "method": "castTahkimVote",
       "data": {
         "contract_id": 1,
         "ruling_kind": "SPLIT",
         "funder_amount": 20000,
         "contractor_amount": 40000
       }
     }
   ]
   ```

3. **Inspect final settled state and verify the award receipt offline:**
   ```bash
   curl -s -X POST http://escrow.muabase.localhost:8080/graphql \
     -H "Content-Type: application/json" \
     -d '{"query":"{ contract(contractId: 1) { contractId status totalEscrow releasedAmount refundedAmount lastReceiptLeafHash } dispute(contractId: 1) { contractId resolved finalRuling awardReceiptLeafHash } }"}'
   ```

   Fetch and verify an anchored `veritrie.state_proof.v1` inclusion proof offline:
   ```bash
   curl -s -X POST http://127.0.0.1:8080/native/proof/state \
     -H "Content-Type: application/json" \
     -d '{"db":"service","keyHex":"<MUAMALAT_CONTRACT_KV_KEY_HEX>"}' \
     > tahkim-award-proof.json

   node tools/verify-merkle-proof.mjs tahkim-award-proof.json
   ```

---

## 7. Run Local BDD Verification Tests

```bash
cargo test --manifest-path packages/user/Cargo.toml -p escrow --lib
cargo check --manifest-path packages/user/Cargo.toml -p escrow --target wasm32-wasip1
```

## 8. Troubleshooting

- **`Scholar template attestation verification failed`:** `expected_template_hash` must match the registered active `ContractTemplate::template_hash` byte-for-byte.
- **`Arbitrators must be independent of funder and contractor`:** None of the 3 *tahkim* arbitrators may equal `buyer` or `builder`, and all 3 must be distinct.
- **`Split ruling must conserve total_escrow exactly`:** `funder_amount + contractor_amount` must equal `total_escrow - released_amount` (the remaining frozen escrow).
