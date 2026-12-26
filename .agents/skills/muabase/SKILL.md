---
name: muabase
description: Build, query, and audit zero-middleware applications on Muabase (VeriTrie Wasm-in-Database OS on psibase). Use whenever writing @muabase/headless-sdk code, running live SQL-style queries (muabase.live_sql.v1 / useMuabaseSql) or GraphQL over VeriTrie tables, dispatching Wasm service actions, validating commercial/custody/intent invariants (93/4/3 governed splits, >= 5100 bps tangible floor, dual-witness SHA-256 gates, full-reserve custody solvency, muabase.intent.v1 previews), or translating between institutional and Fiqh al-Mu'amalat locales.
---

# Muabase Core Agent Skill

Muabase is a verifiable, real-time backend built on `psibase` and verifiable persistent trie storage (`VeriTrie` / `libraries/veritrie`). Frontends connect directly to `psinode` via live SQL-style queries (`useMuabaseSql` / `client.querySql`), GraphQL, reactive SSE, and Wasm actions (zero per-table SQL RLS policy sprawl) without intermediate application servers, guided by the Four-Pillar Thesis (**Constrain the Machine, Free the Human** — see `OPINIONS.md` and `doc/REGULATORY_THESIS.md`).

## 1. Use the Muabase MCP Server or Unified CLI First

Never reinvent escrow ledgers, custody segregation, split math, Merkle proofs, or real-time sync from scratch. If the `muabase` MCP server is connected, prefer its tools:
- `muabase_health` — Check `psinode` connectivity, RTT latency, and active transport before live calls.
- `muabase_scaffold_app` — Generate a complete zero-middleware project (`rental`, `dining`, `coop`, `forecasting`, `humanitarian`, `waqf`, `escrow`, `amanah`, `blank`) in 1 call.
- `muabase_list_services` — Confirm exact canonical Wasm service slugs, tables, and actions.
- `muabase_get_invariants` — Confirm unit scales (`bps`, 4-decimal `{ value }`, integer cents), `muabase.intent.v1` specs, custody compartments, and invariants.
- `muabase_translate_term` — Map institutional or *Fiqh al-Mu‘amalat* labels back to canonical Wasm slugs across all 30 canonical keys.
- `muabase_compute_split` — Exact integer math for governed commercial splits (`93/4/3` default, `<= 500 bps` SaaS ceiling) and `ZAKAT_TAMLIK_100`.
- `muabase_hash_evidence` — Generate 32-byte `0x`-prefixed SHA-256 Ricardian / zero-PII / `intent_hash` digests.
- `muabase_preview_intent` — Build the deterministic pre-flight `muabase.intent.v1` `IntentPreview` and `intentHash` before any consequential signature.
- `muabase_check_solvency` — Evaluate compartmental `custody` solvency (`SOLVENT` / `FROZEN_SHORTFALL` / `FROZEN_STALE`) and the *Taṭhīr* sweep.
- `muabase_validate_action` / `muabase_call_action` — Pre-flight validate invariants and dispatch to `psinode`.
- `muabase_query_graphql` / `muabase_query_sql` — Query live VeriTrie public tables or caller-scoped `#[view]`s directly via GraphQL or `muabase.live_sql.v1` (zero SQL RLS).
- `muabase_fetch_state_proof` / `muabase_verify_merkle_proof` — Fetch a `veritrie.state_proof.v1` proof from `psinode` and verify it offline.
- `muabase_cloud_manage` / `muabase_cloud_verify_anchor` — Preflight/manage Verifiable Managed Cloud (`muabase.cloud.v1`: `anchor` or anti-theater Hybrid `3f + 1` `bft`), verify L1/L2 checkpoints, and export 1-command `VeriTrie` snapshots to self-host (off-chain control plane only, never a 16th Wasm slug).

Or use the zero-dependency JSON-first CLI directly:
```bash
node tools/muabase-cli/bin/muabase.mjs init ./my-app --template rental --json
node tools/muabase-cli/bin/muabase.mjs doctor --json
node tools/muabase-cli/bin/muabase.mjs sql lease "SELECT id, rent_cents FROM LeaseTable LIMIT 10" --dry-run --json
node tools/muabase-cli/bin/muabase.mjs cloud provision --topology anchor --custody-mode SHURA_CO_CUSTODY --dry-run --json
```

## 2. Canonical Wasm Service Slugs (Never Hallucinate)

Always use these exact 15 string literals (never use presentation labels like `"ijarah"`, `"bayyinah"`, `"zakat_vault"`, or upstream host-name utility `Branding` as protocol service names):

| Wasm Service Slug | Primary Tables | Key Actions |
| :--- | :--- | :--- |
| `"tokens"` | `AssetPoolTable` | `configureAssetPool`, `getAssetPool`, `credit`, `debit` |
| `"lease"` | `LeaseTable` | `createLease`, `settleLeasePayment`, `confirmCleanReturn`, `processLateReturn` |
| `"staged-tx"` | `EvidenceAttestationTable`, `AttestationReceiptTable` | `propose`, `proposeExplicit`, `proposeRicardian`, `proposeChainedRicardian`, `attestWitness`, `accept`, `reject`, `execute`, `proposeEvidenceAttestation`, `attestEvidence`, `verifyEvidenceQuorum`, `getAttestationReceipt`, `proposeRemittanceAttestation`, `attestBeneficiaryCommitment`, `confirmQabdReceipt`, `verifyRemittanceQuorum`, `verifyQabdConfirmed`, `getRemittanceAttestation` |
| `"evals"` | `RankingRoundTable`, `RankingReceiptTable` | `createRankingRound`, `recordPairwiseVote`, `finalizeRankingRound`, `anchorOffchainRankingReceipt`, `getRankingReceipt` |
| `"claims"` | `TriageCaseTable`, `TriageReceiptTable` | `submitTriageCase`, `voteTriageCase`, `getTriageReceipt` |
| `"riskpool"` | `RiskPoolTable` | `contribute`, `disbursePayout`, `disburseTriagedPayout`, `distributeSurplus` |
| `"payrails"` | `SplitIntentTable`, `ZakatRemittanceIntentTable`, `BountyPayoutIntentTable` | `generateSplitIntent`, `confirmSettlement`, `createZakatRemittanceSplit`, `confirmRemittanceSettlement`, `createBountyPayoutSplit` |
| `"netting"` | `InvoiceNettingTable`, `BridgeCorridorTable`, `WajahahCreditLimitTable` | `registerInvoice`, `computeWajahahLimit`, `executeBilateralNetting`, `registerBridgeLiquidityDesk`, `updateBridgeCorridorSpread` |
| `"yields"` | `StreamTable` | `create`, `deposit`, `claim`, `delete`, `get_stream` |
| `"auth-delg"` | `EndowmentPolicyTable`, `EndowmentMigrationTable`, `PasskeyTable` | `setEndowmentPolicy`, `proposeTargetMigration`, `executeTargetMigration`, `registerPasskey`, `revokePasskey` |
| `"creds"` | `CredentialTable`, `DomainBadgeTable`, `AuthorizedIssuerTable`, `AuthorizedIssuerCircleTable`, `SponsorPolicyTable`, `SponsorUsageTable` | `authorizeIssuer`, `authorizeIssuerCircle`, `revokeIssuer`, `isAuthorizedIssuer`, `issueDomainBadge`, `revokeDomainBadge`, `revokeDomainBadgeByRecall`, `hasDomainBadge`, `configureSponsorPolicy`, `authorizeSponsoredAction` |
| `"waqf"` | `EndowmentTable`, `PeriodPolicyTable`, `YieldAttestationTable`, `PeriodLedgerTable` | `createEndowment`, `recordYieldInflow`, `proposeDisbursement`, `approveDisbursement`, `proposeKeyRecovery`, `approveKeyRecovery`, `configurePeriodPolicy`, `proposeYieldAttestation`, `approveYieldAttestation`, `attestYieldAsAuditor`, `releasePeriodTranche` |
| `"escrow"` | `TemplateTable`, `ContractTable`, `MilestoneTable`, `DisputeTable` | `registerTemplate`, `createContract`, `fundEscrow`, `releaseMilestone`, `raiseDispute`, `castTahkimVote` |
| `"custody"` | `CustodianTable`, `CompartmentTable`, `AccountBalanceTable`, `EscrowLockTable`, `ReserveAttestationTable`, `CustodyPolicyTable`, `RecoveryRequestTable`, `PurificationLedgerTable` | `registerCustodian`, `openCompartment`, `deposit`, `withdraw`, `transferCompartment`, `lockEscrowBalance`, `releaseEscrowBalance`, `assertCompartmentSolvent`, `attestReserve`, `purifyFloatInterest`, `setCustodyPolicy`, `proposeRecovery`, `approveRecovery`, `executeRecovery` |
| `"groups"` | `GroupTable`, `GroupMemberTable`, `CircleTable`, `AuthPolicyBindingTable`, `RecallCaseTable`, `DelegateSelectionTable` | `createGroup`, `addGroupMember`, `removeGroupMember`, `createCircle`, `addCircleMember`, `partitionGroupIntoCircles`, `closeCircle`, `bindAuthPolicy`, `get_policy`, `has_policy`, `proposeRecall`, `voteRecall`, `openDelegateSelection`, `optInCandidate`, `voteDelegate` |

## 3. Hardcoded Mathematical, Custody & Agency Invariants

1. **Basis Points (`bps`)**: `100% = 10000 bps`, `51% = 5100 bps`. `tangibleRatioBps` MUST be `>= 5100` (verified with an accredited `"rwa-appraiser"` attestation; otherwise reverts with `Bay' al-Dayn Violation`).
2. **Integer Units (Zero Floats)**:
   - `"tokens"` & `"lease"`: `{ value: Math.round(amountUsd * 10000) }` (4 decimal places).
   - `"payrails"`, `"waqf"`, `"escrow"`, `"custody"`: integer minor units (e.g. cents: `\$100.00 = 10000`).
   - `"yields"`: deterministic `u128` fixed-point math (zero `f64`).
3. **Governed Commercial Split (`COMMERCIAL_93_4_3`)**: Default `9300 bps` Owner / `400 bps` `riskpool` / `300 bps` SaaS Operator (`protocolSaasFeeBps <= 500` hard ceiling) using exact integer math.
4. **Zero-Fee Zakat Split (`ZAKAT_TAMLIK_100`)**: `100%` of `zakatPrincipalAmount` to `recipientBridgeVault` (`protocolFeeDeduction === 0` or panics with `Tamlik Violation`) plus verified *Qabd* receipt (`confirmQabdReceipt`) before `confirmRemittanceSettlement` (called by independent co-attestor `!= donor`). Optional separate `sadaqahTipAmount` requires explicit `infraOpsVault` distinct from `"charity"`.
5. **Dual-Witness & Zero-PII**: `witnessQuorum >= 2`; all `*_hash` fields are 64 hex chars (32-byte SHA-256). Witnesses hold Circle-governed active `domain_badge` credentials (`"humanitarian-verifier"`, `"cpa-auditor"`, `"shariah-reviewer"`, `"rwa-appraiser"`, `"amanah-custodian"`). Never store beneficiary PII on-chain.
6. **Full-Reserve *Amānah* Custody (`"custody"`)**: 7 anti-commingling compartments (`WADIAH_DEPOSIT`, `ZAKAT_TRUST`, `WAQF_CORPUS`, `TAKAFUL_POOL`, `ESCROW_ADL`, `OPERATOR_OPS`, `CHARITY_SINK`); live CPA Proof of Solvency (`verified_reserve >= total_liabilities`); `FROZEN_SHORTFALL`/`FROZEN_STALE` block inflows and `OPERATOR_OPS` draws while keeping user withdrawals open; `SHURA_CO_CUSTODY` supports `LOST_KEY`, `MIRATH_ESTATE`, and custodian-bypassing `UNILATERAL_USER_EXIT`; `purifyFloatInterest` routes 100% of float interest to `"charity"`.
7. **Charity Sink Default**: `charitySinkAccount` defaults to `"charity"`. Creditors never profit from punitive late fees.
8. **Zero People-Ranking & 3–7 Peer Circles**: `"evals"` Condorcet tournaments rank 32-byte artifact digests only — never global human leaderboards or numeric people scores. `"groups"` defaults deliberation Circles to `3–7` peers (`1–64`, `MAX_CONCENTRIC_DEPTH = 8`) with evidence-gated binary recall (`quorum >= 2`, target recused) and opt-in *Shura* single-delegate selection.

## 4. Agency, Anti-Coercion & Toil-Automation Rule

When building any app, SDK helper, or UI on Muabase:
- **(a) Wasm Invariant Boundary:** Push commercial, custodial, and privacy invariants into deterministic Wasm transitions within the concentric Core–Witness–Edge boundary (never UI-only policy).
- **(b) `IntentPreview` & `intent_hash`:** Surface a deterministic pre-flight `IntentPreview` (`muabase.intent.v1`, separating *What the System Guarantees* from *What You Are Choosing*, exact integer flows, `custody_mode`, and `reversibility`) and pass an explicit caller-supplied `intent_hash` (`64-hex`) before every consequential signature.
- **(c) Zero Dark Patterns or Human Ranking:** Never rank humans, never inject engagement feeds, pre-checked opt-ins (e.g., force explicit acceptance flags in `proposeExplicit` / `proposeDisbursement`), or silent financial defaults.
- **(d) Automate Toil to Protect *Waqt* & *ʿAql*:** Let deterministic Wasm and `@muabase/headless-sdk` absorb mechanical accounting, Merkle proof sealing, *Taṭhīr* purification, and selective-disclosure cryptography so the user's time (*waqt*) and intellect (*ʿaql*) stay free for worship, stewardship, and real work.

## 5. Standard `@muabase/headless-sdk` Pattern

Compose thin app-owned domain modules directly over the 15 canonical namespaces and general horizontal helpers (`fingerprintArtifact`, `centsToQuantity`, `computeYieldSmoothingBand`, `computeGovernedCommercialSplitCents`, `client.groups.createBoundCircle`, `client.payrails.previewBountyPayoutSplit`, and camelCase `client.authDelg.*`):

```ts
import {
  centsToQuantity,
  createMuabaseClient,
  fingerprintArtifact,
  useMuabaseSql,
  useMuabaseTable,
} from "@muabase/headless-sdk";

export const client = createMuabaseClient({
  endpoint: process.env.NEXT_PUBLIC_PSIBASE_RPC_URL || "http://localhost:8080",
  locale: "institutional", // or "muamalat" (off-chain presentation dictionary)
  account: "alice",
  transport: "gateway", // or "subdomain" for hostname endpoints
});

// Live SQL-style queries over public tables or caller-scoped #[view]s (zero SQL RLS)
const leases = await client.querySql("lease", "SELECT id, rent_cents FROM LeaseTable WHERE status = $1", ["ACTIVE"]);

// Deterministic SHA-256 digest of canonical JSON metadata or bytes + 4-decimal unit helper
const digest = await fingerprintArtifact({ kind: "listing", slug: "cam-01" });
const units = centsToQuantity(12_500); // { value: 1250000 }
```

### Zero-PII OAuth / Supabase Auth Migration (`@muabase/headless-sdk/auth`)
Verify Google, Apple, or Supabase OIDC JWTs, bind a browser passkey in `"auth-delg"`, issue a recallable `"creds"` `domain_badge`, and seal PII off-chain via `migrateOAuthAccount` (or `buildOAuthToPasskeyMigrationPlan`). See `llms.txt` or `README.md` for the full snippet.

For full reference, read `llms.txt` in the repository root.
