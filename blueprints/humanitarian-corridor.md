# Humanitarian & Zakat Corridor Quickstart

**Operator & Developer Runbook — 15-Minute Local Setup**  
**Canonical Wasm Services:** `creds`, `staged-tx`, `netting`, `payrails`, `producers`  
**Regulatory & Fiqh Alignment:** `compliance.md` Invariant 9 (*Tamlik* 100%, Zero-PII *Satr*, Dual-Witness *Bayyinah*, Verified *Qabd*), `doc/REGULATORY_THESIS.md` (Software-as-Free-Speech + Continuous Prudential Proof across `SELF_CUSTODY`, `SHURA_CO_CUSTODY`, and `WADIAH_TRUST`), and OFAC GL 6 Personal Remittance.

> **Prefer a 30-Second TypeScript Starter?** Generate a ready-to-run corridor project (with `@muabase/headless-sdk`, `IntentPreview`, and invariant tests pre-wired):
> ```bash
> npx @muabase/cli init my-corridor --template humanitarian
> ```

---

## 1. Architecture & Data Flow

Plaintext beneficiary PII **never** enters `psinode`. The donor or field coordinator seals PII off-chain inside a selective-disclosure envelope (`sdk/headless-sdk/src/privacy.ts` or `rust/muabase_core`), commits only the 32-byte salted SHA-256 hash on-chain, gathers `>= 2` accredited verifier signatures plus an independent *Qabd* receipt (`confirmQabdReceipt`), surfaces an explicit `IntentPreview` (`muabase.intent.v1`) bound via `intent_hash`, executes a zero-fee `ZAKAT_TAMLIK_100` settlement split, and exports an offline-verifiable `veritrie.state_proof.v1` inclusion proof + `compliance.md` evidence pack.

```mermaid
sequenceDiagram
    autonumber
    actor Donor as Donor / Field Ops
    actor Verif as verif1 / verif2 (Co-Attestors)
    participant Privacy as Selective Privacy (Client)
    participant Cred as creds
    participant Staged as staged-tx
    participant Clear as netting
    participant Payrails as payrails
    participant Proof as /native/proof/state

    Donor->>Privacy: Seal beneficiary PII + view keys
    Privacy-->>Donor: 32-byte commitmentHash + encrypted envelope
    Donor->>Clear: Query listBridgeCorridors(TR)
    Donor->>Staged: proposeRemittanceAttestation(commitmentHash, TR, FUQARA)
    Note over Cred,Staged: 2 accredited verifiers (badge=humanitarian-verifier, Circle-governed)
    Verif->>Staged: attestBeneficiaryCommitment (verif1, verif2)
    Verif->>Staged: confirmQabdReceipt(attestationId, commitmentHash, qabdEvidenceHash)
    Donor->>Payrails: createZakatRemittanceSplit(ZAKAT_TAMLIK_100, EXTERNAL_ATTESTED, fee=0, intentHash)
    Payrails->>Staged: verifyRemittanceQuorum + verifyQabdConfirmed
    Verif->>Payrails: confirmRemittanceSettlement(intentId, externalTxRef, settlementProofHash)
    Payrails-->>Payrails: Store double-entry CorridorReceipt + receipt_leaf_hash
    Donor->>Proof: POST /native/proof/state -> AnchoredMerkleProof JSON
    Donor->>Donor: node tools/verify-merkle-proof.mjs proof.json
```

---

## 2. Step 1 — Start a Local `psinode` and Boot Services

> **CLI Note:** `psinode` takes the database directory as its **first positional argument** (no `--database` flag). `psibase` uses `-a` for the API URL, `boot -p <producer>`, `create <acct> -k <pubkey>`, and `push <actions.json>`.

```bash
# 1. Start local node (positional DB path, producer `qirim`, HTTP on 127.0.0.1:8080)
psinode ./qirim-db -p qirim -l 127.0.0.1:8080 --host muabase.localhost

# 2. Boot core + corridor packages (in a second terminal)
psibase -a http://127.0.0.1:8080 boot -p qirim \
  Accounts AuthSig AuthDelegate Credentials StagedTx Events Custody Tokens Payrails Netting Producers
```

Verify node readiness:

```bash
curl -s http://127.0.0.1:8080/native/admin/status
```

---

## 3. Step 2 — Accredit an Institutional Issuer & Issue Verifier Credentials

`Credentials` enforces issuer governance via `AuthorizedIssuerTable` and Circle-governed revocation (`revokeDomainBadgeByRecall`). Accredit `majlis` first, create two independent verifiers (`verif1`, `verif2`), and grant each an active `"humanitarian-verifier"` badge (Muabase intentionally bans global numeric person-scoring in favor of domain-scoped accredited attestations):

> **Local Dev Tip:** Pass `-k <path/to/pubkey.pem>` (generated via `openssl ecparam -name prime256v1 -genkey -noout -out acct.pem && openssl pkey -in acct.pem -pubout -out acct.pub.pem`), or pass `-i` (`--insecure`) on a local dev chain to create keyless test accounts.

```bash
# Create accounts (valid Psibase AccountNumbers)
psibase -a http://127.0.0.1:8080 create majlis  -k <MAJLIS_PUBKEY_PEM>
psibase -a http://127.0.0.1:8080 create verif1  -k <VERIF1_PUBKEY_PEM>
psibase -a http://127.0.0.1:8080 create verif2  -k <VERIF2_PUBKEY_PEM>
psibase -a http://127.0.0.1:8080 create donor   -k <DONOR_PUBKEY_PEM>
psibase -a http://127.0.0.1:8080 create desktr  -k <DESK_PUBKEY_PEM>
```

Push the accreditation and credential actions as a JSON action array (`corridor-setup.json`). Because the array contains actions from both `producers+3` (producer multisig) and `majlis`, supply each sender's signing key with `-s` (or split into two `psibase push` calls):

```json
[
  {
    "sender": "producers+3",
    "service": "creds",
    "method": "authorizeIssuer",
    "data": { "issuer": "majlis", "domain": "humanitarian-verifier" }
  },
  {
    "sender": "majlis",
    "service": "creds",
    "method": "issueDomainBadge",
    "data": {
      "account": "verif1",
      "domain": "humanitarian-verifier",
      "cert_hash": "5f2b000000000000000000000000000000000000000000000000000000000001"
    }
  },
  {
    "sender": "majlis",
    "service": "creds",
    "method": "issueDomainBadge",
    "data": {
      "account": "verif2",
      "domain": "humanitarian-verifier",
      "cert_hash": "7c8d000000000000000000000000000000000000000000000000000000000002"
    }
  }
]
```

```bash
psibase -a http://127.0.0.1:8080 push corridor-setup.json -s <PRODUCER_KEY_PEM> -s <MAJLIS_KEY_PEM>
```

---

## 4. Step 3 — Protect Beneficiary PII via Selective Disclosure

Seal beneficiary PII off-chain with `@muabase/headless-sdk` (`sdk/headless-sdk/src/privacy.ts`). Only `envelope.commitmentHex` (a 32-byte salted SHA-256 digest) is written on-chain; auditors or field partners with a `ViewKeyGrant` open the encrypted envelope locally:

```ts
import {
  sealSelectiveDisclosureEnvelope,
  openSelectiveDisclosureEnvelope,
  assertValidSha256Commitment,
} from "@muabase/headless-sdk";

const auditorViewSecret = crypto.getRandomValues(new Uint8Array(32));
const beneficiaryPii = JSON.stringify({
  legalName: "Amina Q.",
  corridor: "TR",
  payoutChannel: "IBAN:TR001234567890",
  asnafCategory: "FUQARA",
});

// 1. Encrypt PII off-chain under AES-256-GCM bound to the salted SHA-256 commitment
const envelope = await sealSelectiveDisclosureEnvelope(beneficiaryPii, [
  { viewerId: "auditor-1", secret: auditorViewSecret },
]);

// 2. Validate zero-PII commitment before submitting on-chain
const commitmentHash = assertValidSha256Commitment(envelope.commitmentHex);

// 3. Selective disclosure: only holders of an authorized view key can open & verify preimage
const disclosed = await openSelectiveDisclosureEnvelope(envelope, "auditor-1", auditorViewSecret);

// 4. Optional: persist the encrypted KYC envelope off-chain to S3/R2 via @muabase/headless-sdk/storage
//    using uploadEncryptedBlob (object store sees ciphertext only; on-chain gets only commitmentHex),
//    anchor production checkpoints to transparency_log, and emit zero-PII EmailDispatchEnvelope receipts via mua-edge.
```

> **TypeScript SDK Equivalent (`@muabase/headless-sdk`) & Field-Worker Onboarding:**  
> Donors and field workers can onboard via OAuth-to-Passkey (`migrateOAuthAccount`) with sponsored gasless transactions (`client.creds.enableGaslessActions`), propose the attestation via `staged-tx`, build the `IntentPreview`, and dispatch `ZAKAT_TAMLIK_100` directly through `payrails`:
>
> ```ts
> import { createMuabaseClient } from '@muabase/headless-sdk';
>
> const client = createMuabaseClient({ endpoint: 'http://localhost:8080', account: 'donor-ali' });
>
> const { attestationId } = await client.stagedTx.proposeRemittanceAttestation({
>   recipientCommitmentHash: envelope.commitmentHex,
>   corridorJurisdiction: 'TR',
>   nonCommercialPersonalDeclarationHash: declarationHash,
>   asnafCategory: 'FUQARA',
>   witnessQuorum: 2,
> });
>
> const preview = client.payrails.previewZakatRemittanceSplit({
>   attestationId,
>   mode: 'ZAKAT_TAMLIK_100',
>   railType: 'evm_safe',
>   corridorJurisdiction: 'TR',
>   recipientBridgeVault: '0xBridgeVault',
>   zakatPrincipalAmount: 50_000, // 100% principal delivered, 0 protocol fee
>   sadaqahTipAmount: 500,
>   recipientCommitmentHash: envelope.commitmentHex,
>   settlementTrack: 'EXTERNAL_ATTESTED',
>   infraOpsVault: 'ops-vault',
> });
>
> await client.payrails.createZakatRemittanceSplit({
>   attestationId,
>   mode: 'ZAKAT_TAMLIK_100',
>   railType: 'evm_safe',
>   corridorJurisdiction: 'TR',
>   recipientBridgeVault: '0xBridgeVault',
>   zakatPrincipalAmount: 50_000,
>   sadaqahTipAmount: 500,
>   protocolFeeDeduction: 0,
>   recipientCommitmentHash: envelope.commitmentHex,
>   settlementTrack: 'EXTERNAL_ATTESTED',
>   infraOpsVault: 'ops-vault',
>   intentHash: preview.intentHash,
> });
> ```

---

## 5. Step 4 — Execute End-to-End 100% *Tamlik* Zakat Disbursement

1. **Register a non-custodial bridge desk (`netting`):**
   ```json
   [
     {
       "sender": "desktr",
       "service": "netting",
       "method": "registerBridgeLiquidityDesk",
       "data": {
         "corridor_jurisdiction": "TR",
         "desk_label": "Bosphorus Non-Custodial Sarf",
         "license_registry_hash": "4b227777d4dd1fc61c6f884f48641d02b4d121d3fd328cb08b5531fcacdabf8a",
         "evm_safe_address": "0x90F8bf6A479f320ead074411a4B0e7944Ea8c9C1",
         "btc_taproot_descriptor": "",
         "solana_squads_pda": "",
         "fx_spread_bps": 75,
         "max_per_tx_usdc_cents": 2500000,
         "sadaqah_fee_subsidy_supported": true
       }
     }
   ]
   ```

2. **Propose attestation, collect 2-of-2 witness co-signatures, & confirm *Qabd* receipt (`staged-tx`):**
   *(In production, `donor`, `verif1`, and `verif2` each push their own action with their own `-s` key; locally you can pass all three `-s` flags together. Replace `recipient_commitment_hash` with `envelope.commitmentHex` from Step 3.)*
   ```json
   [
     {
       "sender": "donor",
       "service": "staged-tx",
       "method": "proposeRemittanceAttestation",
       "data": {
         "recipient_commitment_hash": "a3f8c2e100000000000000000000000000000000000000000000000000000001",
         "corridor_jurisdiction": "TR",
         "non_commercial_personal_declaration_hash": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
         "asnaf_category": "FUQARA",
         "witness_quorum": 2
       }
     },
     {
       "sender": "verif1",
       "service": "staged-tx",
       "method": "attestBeneficiaryCommitment",
       "data": {
         "attestation_id": 1,
         "recipient_commitment_hash": "a3f8c2e100000000000000000000000000000000000000000000000000000001",
         "domain_badge": "humanitarian-verifier"
       }
     },
     {
       "sender": "verif2",
       "service": "staged-tx",
       "method": "attestBeneficiaryCommitment",
       "data": {
         "attestation_id": 1,
         "recipient_commitment_hash": "a3f8c2e100000000000000000000000000000000000000000000000000000001",
         "domain_badge": "humanitarian-verifier"
       }
     },
     {
       "sender": "verif1",
       "service": "staged-tx",
       "method": "confirmQabdReceipt",
       "data": {
         "attestation_id": 1,
         "recipient_commitment_hash": "a3f8c2e100000000000000000000000000000000000000000000000000000001",
         "qabd_evidence_hash": "b7e1d49000000000000000000000000000000000000000000000000000000002"
       }
     }
   ]
   ```

3. **Create 100% *Tamlik* split intent & confirm settlement (`payrails`):**
   - Before signing `createZakatRemittanceSplit`, the UI builds a deterministic pre-flight `IntentPreview` (`muabase.intent.v1`, separating *What the System Guarantees* from *What You Are Choosing*) and binds it via `intent_hash`.
   - `protocol_fee_deduction` **must be `0`** under `ZAKAT_TAMLIK_100` (any non-zero fee aborts with `Tamlik Violation`). `settlement_track` selects `"EXTERNAL_ATTESTED"` (non-custodial bridge desk) or `"CUSTODIAL_ATOMIC"` (coupled with `custody` `ZAKAT_TRUST` full-reserve compartment).
   - `confirmRemittanceSettlement` enforces independent co-attestor authorization (`sender != payer`; `donor` cannot self-confirm receipt), verifies both `StagedTx::verifyRemittanceQuorum` and `StagedTx::verifyQabdConfirmed`, rejects double-settlement, stores a double-entry `CorridorReceipt` (`CorridorReceiptTable`), and emits `complianceReceipt(intent_id, receipt_leaf_hash)`.

   ```json
   [
     {
       "sender": "donor",
       "service": "payrails",
       "method": "createZakatRemittanceSplit",
       "data": {
         "attestation_id": 1,
         "mode": "ZAKAT_TAMLIK_100",
         "rail_type": "evm_safe",
         "corridor_jurisdiction": "TR",
         "recipient_bridge_vault": "0x90F8bf6A479f320ead074411a4B0e7944Ea8c9C1",
         "infra_ops_vault": "0x0000000000000000000000000000000000005ada",
         "zakat_principal_amount": 100000,
         "sadaqah_tip_amount": 1500,
         "protocol_fee_deduction": 0,
         "recipient_commitment_hash": "a3f8c2e100000000000000000000000000000000000000000000000000000001",
         "settlement_track": "EXTERNAL_ATTESTED",
         "intent_hash": "c9d4e5f600000000000000000000000000000000000000000000000000000003"
       }
     },
     {
       "sender": "verif1",
       "service": "payrails",
       "method": "confirmRemittanceSettlement",
       "data": {
         "intent_id": 1,
         "external_tx_ref": "0x8a9c00000000000000000000000000000000000000000000000000000000cafe",
         "settlement_proof_hash": "d1e2f3a400000000000000000000000000000000000000000000000000000004"
       }
     }
   ]
   ```

4. **Query public aggregate conservation via native subdomain GraphQL (zero PII exposed):**
   ```bash
   curl -s -X POST http://payrails.muabase.localhost:8080/graphql \
     -H "Content-Type: application/json" \
     -d '{"query":"{ corridorConservation(corridorJurisdiction: \"TR\") { settledCount totalPrincipalDelivered totalSadaqahTips totalFeesDeducted } corridorReceipt(intentId: 1) { intentId attestationId recipientAmount protocolFeeDeducted receiptLeafHash externalTxRef } }"}'
   ```

---

## 6. Step 5 — Verify a Disbursement Receipt Offline via `veritrie.state_proof.v1` Proof

Fetch an anchored `veritrie.state_proof.v1` JSON inclusion proof directly from `psinode`'s native proof endpoint, then verify it offline with zero node connection:

```bash
# 1. Fetch anchored state proof from psinode (use the fracpack KV key hex for CorridorReceiptTable / intent_id=1)
curl -s -X POST http://127.0.0.1:8080/native/proof/state \
  -H "Content-Type: application/json" \
  -d '{"db":"service","keyHex":"<CORRIDOR_RECEIPT_KV_KEY_HEX>"}' \
  > corridor-proof.json

# 2. Verify offline with zero external dependencies (Node 22+)
node tools/verify-merkle-proof.mjs corridor-proof.json

# 3. Optional: export a federated Bitcoin OP_RETURN / EVM checkpoint anchor bundle
node tools/checkpoint-anchor.mjs --from-proof corridor-proof.json > corridor-anchor.json
node tools/checkpoint-anchor.mjs --verify corridor-anchor.json
```

To run the local cross-language C++ -> JS proof parity test suite without a running node:

```bash
cmake -S libraries/veritrie -B build-native -DCMAKE_BUILD_TYPE=Release
cmake --build build-native --target veritrie-proof-tests veritrie-proof-tool -j$(nproc)
ctest --test-dir build-native -R 'veritrie-' --output-on-failure
REQUIRE_PROOF_TOOL=1 node --test tools/test-verify-merkle-proof.mjs
```

---

## 7. Step 6 — Export a `compliance.md` Audit Evidence Pack

An external Shariah or regulatory auditor verifies all `compliance.md` Section 7 invariants for a disbursement using three self-contained artifacts (zero plaintext PII required):

| Artifact | Source | Invariant Verified |
|---|---|---|
| `attestation.json` | `staged-tx` GraphQL `remittanceAttestation(attestationId)` | `witnessQuorum >= 2`, Circle-governed `"humanitarian-verifier"` badge, `qabdConfirmed == true`, 32-byte non-zero commitment hash |
| `receipt.json` | `payrails` GraphQL `corridorReceipt(intentId)` + `corridorConservation("TR")` | `mode == ZAKAT_TAMLIK_100`, `protocolFeeDeducted == 0`, `recipientAmount == zakatPrincipalAmount`, double-entry `receiptLeafHash` |
| `corridor-proof.json` + `corridor-anchor.json` | `POST /native/proof/state` + `tools/checkpoint-anchor.mjs` | Cryptographic `veritrie.state_proof.v1` inclusion under signed block header + external checkpoint anchor |

```bash
mkdir -p evidence-pack
curl -s -X POST http://staged-tx.muabase.localhost:8080/graphql -H "Content-Type: application/json" \
  -d '{"query":"{ remittanceAttestation(attestationId: 1) { attestationId corridorJurisdiction asnafCategory witnessQuorum verifiedWitnesses quorumSatisfied qabdConfirmed qabdEvidenceHash recipientCommitmentHash } }"}' \
  > evidence-pack/attestation.json
curl -s -X POST http://payrails.muabase.localhost:8080/graphql -H "Content-Type: application/json" \
  -d '{"query":"{ corridorReceipt(intentId: 1) { intentId attestationId recipientAmount sadaqahTipAmount protocolFeeDeducted externalTxRef receiptLeafHash } corridorConservation(corridorJurisdiction: \"TR\") { settledCount totalPrincipalDelivered totalFeesDeducted } }"}' \
  > evidence-pack/receipt.json
cp corridor-proof.json corridor-anchor.json evidence-pack/
```

---

## 8. Troubleshooting

- **`Unauthorized credential issuer`:** Accredit the issuing account first via `creds::authorizeIssuer` from `producers+3` (or `creds`).
- **`Tamlik Violation`:** Ensure `protocol_fee_deduction` is `0` under `ZAKAT_TAMLIK_100`; route voluntary FX/ops support via `sadaqah_tip_amount`.
- **`Self-confirmation forbidden` / `Qabd not confirmed`:** An independent co-attestor (`sender != donor`, such as `verif1` or `desktr`) must call `staged-tx::confirmQabdReceipt` before calling `payrails::confirmRemittanceSettlement`, and each intent settles at most once.
- **Account name errors:** Psibase `AccountNumber` names must be lowercase ASCII `a-z`, `0-9`, `-` fitting within 64-bit base-32 compression (e.g., `majlis`, `verif1`, `netting`, `payrails`).

---

## 9. Planned / RFC

- **Passkey Onboarding & Native `verify-sig` Consolidation:** `@muabase/headless-sdk/auth` (`migrateOAuthAccount`) already registers hardware NIST P-256 WebAuthn passkeys into `auth-delg::registerPasskey` (backed by `rust/muabase_core` SPKI parsing and `PasskeyAuth.hpp`). Full native FIDO2 `authenticatorData || SHA256(clientDataJSON)` verification inside every standalone `verify-sig` system path continues to be consolidated across releases.
- **Native Server-Side SSE Streaming:** `psinode` serves GraphQL over HTTP and WebSockets via `wsauth`; `useMuabaseTable` prefers live push and falls back cleanly to polling when an external SSE gateway is not deployed.
