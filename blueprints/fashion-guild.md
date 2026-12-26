# Reference App: Zero-Middleware P2P Rental Marketplace

> **Zero-Middleware Architecture.** You do not need Postgres, Redis, Express workers, or a custom Stripe Connect reconciliation backend to build a peer-to-peer rental marketplace (designer apparel, camera gear, robotics, or vehicles). Your React UI connects directly to a local or hosted Muabase node using `@muabase/headless-sdk`, where payouts, damage coverage, and late-fee routing are verified deterministically in Wasm.

---

## 1. Why Move Your P2P Rental App to Muabase

Traditional marketplaces wire Stripe Connect escrow webhooks, manual KYC tables, and bespoke dispute tickets onto a mutable Postgres database:

| Problem on Stripe Connect + Postgres | How Muabase Fixes It Out of the Box |
| :--- | :--- |
| **15–30% marketplace take rates** that quietly creep up after launch | **Hard-capped 93% owner payout, 4% mutual damage reserve, 3% SaaS cap** (`<= 500 bps` ceiling enforced before payment clears) |
| **Unverified luxury or hardware listings** | Every pool requires at least **51% tangible asset backing** (`tangibleRatioBps >= 5100`) attested on-chain by an accredited `rwa-appraiser` |
| **Opaque damage chargebacks & support queues** | Timestamped **SHA-256 pre/post-condition evidence** plus **3-peer randomized arbitration** before any deposit deduction |
| **Perverse late-fee profits** | Real repair loss compensates the owner cleanly; **late deterrent surcharges route 100% to `"charity"`** so neither platform nor owner profits from delays |
| **Users locked into marketplace custody** | **Google/Apple OAuth migration to passkeys** and **gasless sponsored checkouts** let borrowers rent in seconds while keeping sovereign exit rights |

**Canonical Protocol Services Used:** `tokens`, `lease`, `payrails`, `riskpool`, `claims`, `staged-tx`, `creds`, `custody`.

```mermaid
sequenceDiagram
    autonumber
    actor Lender as Lender (Asset Owner)
    actor Borrower as Borrower (Renter)
    participant Client as Frontend (@muabase/headless-sdk + IntentPreview)
    participant Psibase as Wasm DB (tokens + lease + claims + riskpool)
    participant Stripe as Stripe Connect / Payrails

    Lender->>Client: List Asset (Day Rate: $45, Appraiser Attested)
    Client->>Psibase: client.tokens.configureAssetPool(rwa-appraiser attestation)
    Psibase-->>Client: Asset Pool Registered (#1042)

    Borrower->>Client: Book Rental (4 Days, $180 Gross) & Review IntentPreview
    Borrower->>Client: Capture Pre-Condition Photos + Sign intent_hash
    Client->>Psibase: client.lease.createLease(intentHash, preConditionEvidenceHash)
    Client->>Psibase: client.payrails.generateSplitIntent(93% / 4% / 3%, EXTERNAL_ATTESTED)
    Psibase->>Stripe: Deterministic Split (93% Owner / 4% Risk Pool / 3% SaaS <= 500 bps)
    Stripe-->>Borrower: Card / Apple Pay Confirmation
    Psibase-->>Client: Lease Status: Active

    Borrower->>Client: Return Asset + Capture Post-Condition Photos
    Client->>Psibase: client.lease.confirmCleanReturn(postConditionEvidenceHash)
    alt Clean Return
        Lender->>Client: Acknowledge Condition
        Psibase-->>Lender: Clean Return Receipt / Settlement Finalized
    else Damaged Asset
        Lender->>Client: File Damage Claim ($250 repair)
        Client->>Psibase: client.claims.submitTriageCase(evidenceDigests, capAmount)
        Note over Psibase: Peer Triage (claims) + Dual-Witness Badge Gate (staged-tx)
        Psibase->>Psibase: client.riskpool.disburseTriagedPayout(triageCaseId)
        Psibase-->>Lender: $250 Repair Disbursed
    end
```

---

## 2. 30-Second Quickstart (Zero-Config Scaffold)

Generate a runnable P2P rental starter with `@muabase/cli`, SDK wiring, and invariant tests pre-configured:

```bash
npx @muabase/cli init my-rental-app --template rental
cd my-rental-app
npx @muabase/cli dev --mode dev --port 8080 --edge-port 8085
# Production anchoring defaults to transparency_log; preview ABI diffs & PR branches cleanly:
npx @muabase/cli cloud init . --mode anchored --anchor-target transparency_log --dry-run
npx @muabase/cli schema-diff ./abi-v1.json ./abi-v2.json
npx @muabase/cli branch pr-rental-1 ./.muabase/data --out ./.muabase/branches/pr-rental-1
```

Or install the Headless SDK directly into an existing React or TypeScript app:

```bash
npm install @muabase/headless-sdk
```

```ts
// lib/rental.ts — thin app module over lease & payrails primitives
import {
  centsToQuantity,
  computeGovernedCommercialSplitCents,
  createMuabaseClient,
  fingerprintArtifact,
} from '@muabase/headless-sdk';

export const client = createMuabaseClient({
  endpoint: process.env.NEXT_PUBLIC_PSIBASE_RPC_URL || 'http://localhost:8080',
  account: 'maya',
  locale: 'institutional',
  transport: 'gateway',
});

export function previewCheckout(params: {
  tokenId: number;
  durationDays: number;
  dailyRateCents: number;
  preConditionEvidenceHash: string;
  protocolSaasFeeBps?: number;
  riskPoolFeeBps?: number;
  settleImmediately?: boolean;
}) {
  const saasBps = params.protocolSaasFeeBps ?? 300;
  const riskBps = params.riskPoolFeeBps ?? 400;
  const grossAmountCents = params.durationDays * params.dailyRateCents;
  const splits = computeGovernedCommercialSplitCents(grossAmountCents, saasBps, riskBps);
  const leasePreview = client.lease.previewCreateLease({
    lessor: 'maya',
    tokenId: params.tokenId,
    durationSec: params.durationDays * 86_400,
    grossPayment: centsToQuantity(grossAmountCents),
    paymentTokenId: 1,
    preConditionEvidenceHash: params.preConditionEvidenceHash,
    protocolSaasFeeBps: saasBps,
    riskPoolFeeBps: riskBps,
    custodianAccount: 'escrow-vault',
    custodianFeeBps: 0,
    charitySinkAccount: 'charity',
    settleImmediately: params.settleImmediately ?? true,
  });
  const splitPreview = client.payrails.previewSplitIntent({
    leaseId: 1,
    railType: 'stripe_connect',
    grossAmountCents,
    lenderAccount: 'maya',
    saasFeeBps: saasBps,
    riskPoolFeeBps: riskBps,
    settlementTrack: 'EXTERNAL_ATTESTED',
  });
  return { grossAmountCents, splits, leasePreview, splitPreview };
}

export async function checkoutLease(params: {
  tokenId: number;
  durationDays: number;
  dailyRateCents: number;
  preConditionEvidenceHash: string;
  intentHash: string;
  splitIntentHash: string;
}) {
  const grossAmountCents = params.durationDays * params.dailyRateCents;
  const lease = await client.lease.createLease({
    lessor: 'maya',
    tokenId: params.tokenId,
    durationSec: params.durationDays * 86_400,
    grossPayment: centsToQuantity(grossAmountCents),
    paymentTokenId: 1,
    preConditionEvidenceHash: params.preConditionEvidenceHash,
    protocolSaasFeeBps: 300,
    riskPoolFeeBps: 400,
    custodianAccount: 'escrow-vault',
    custodianFeeBps: 0,
    charitySinkAccount: 'charity',
    settleImmediately: true,
    intentHash: params.intentHash,
  });
  await client.payrails.generateSplitIntent({
    leaseId: lease.leaseId ?? 1,
    railType: 'stripe_connect',
    grossAmountCents,
    lenderAccount: 'maya',
    saasFeeBps: 300,
    riskPoolFeeBps: 400,
    settlementTrack: 'EXTERNAL_ATTESTED',
    intentHash: params.splitIntentHash,
  });
  return lease;
}

export { fingerprintArtifact };
```

---

## 3. Keep Your Existing OAuth Login & Sponsor Gas Fees

Do not force renters or lenders to install wallet extensions or learn seed phrases. Keep your existing Google, Apple, or Supabase OAuth login and promote sessions into hardware-backed **WebAuthn passkeys** while keeping emails and identities strictly off-chain:

```ts
import {
  OIDC_ISSUERS,
  createEphemeralSessionKey,
  deriveSessionOriginCommitment,
  migrateOAuthAccount,
} from '@muabase/headless-sdk/auth';
import { uploadVerifiedBlob } from '@muabase/headless-sdk/storage';
import { client } from './lib/rental';

// Low-stakes saved listings & drafts use a scoped ephemeral session key (zero popup fatigue),
// while consequential actions (createLease, generateSplitIntent, custody) enforce WebAuthn + IntentPreview.
const originCommitment = await deriveSessionOriginCommitment({
  kind: 'magic-link',
  identifier: 'maya@example.com',
  appSalt: import.meta.env.VITE_APP_SALT,
});
await createEphemeralSessionKey({
  account: 'maya',
  originKind: 'MAGIC_LINK_BRIDGE',
  originCommitment,
  allowedServices: ['catalog-drafts'],
  allowedMethods: ['saveDraftListing', 'toggleBookmark'],
  ttlSec: 3600,
  maxActions: 100,
});

// Upload pre/post-condition rental photos directly to S3/R2 with SHA-256 commitment binding
const preConditionUpload = await uploadVerifiedBlob({
  presignedUrl: preConditionPresignedPutUrl,
  data: preConditionPhotoBytes,
  contentType: 'image/jpeg',
});

// Read-only muabase.live_sql.v1 analytics with LEFT JOIN + exact-integer COUNT/SUM/GROUP BY:
// SELECT l.token_id, COUNT(s.id) AS lease_count, SUM(s.gross_cents) AS gross_cents
// FROM Listings l LEFT JOIN LeaseSettlements s ON l.token_id = s.token_id
// WHERE l.lessor = $1 GROUP BY l.token_id ORDER BY gross_cents DESC
// And subscribe mua-edge commit-verified webhooks (POST /edge/webhooks/subscriptions) for payout receipts.

// Passkey created seamlessly in the browser via navigator.credentials.create()
await migrateOAuthAccount(client, {
  provider: 'google',
  idToken: googleIdToken,
  validation: { expectedIssuer: OIDC_ISSUERS.google, expectedAudience: GOOGLE_CLIENT_ID },
  appSalt: import.meta.env.VITE_APP_SALT,
  account: 'maya',
  recoveryAccount: 'maya-backup',
  passkey: webAuthnCredential,
  allowedServices: ['tokens', 'lease', 'payrails', 'riskpool', 'claims', 'staged-tx'],
  badgeDomain: 'verified-lender',
});

// Sponsor gas & storage quotas so verified users never manage native gas tokens
await client.creds.enableGaslessActions({
  requiredDomainBadge: 'verified-lender',
  allowVoucherOnboarding: true,
  allowedActions: [
    'lease::createLease',
    'lease::confirmCleanReturn',
    'claims::submitTriageCase',
    'payrails::generateSplitIntent',
  ],
  dailyActionsPerUser: 20,
  maxDailySponsoredUsers: 2000,
  totalSponsoredDays: 90,
});
```

---

## 4. End-to-End Rental Lifecycle (Register, Preview, Rent, Settle)

### Step A — Register a Verified Asset Pool with 24h Co-Owner ROFR

Any lender can list physical equipment or luxury inventory once an accredited `rwa-appraiser` attests its tangible value and 24-hour Right of First Refusal (ROFR) rules are set cleanly:

```ts
import { client, fingerprintArtifact } from './lib/rental';

const legalWrapperHash = await fingerprintArtifact('Linen Lease Charter v1 — Leica M6 Kit #101');
const appraiserAttestationHash = await fingerprintArtifact({
  appraiser: 'appraiser-co',
  serialNumber: 'LEICA-M6-101',
  appraisedUsdCents: 420_000,
  tangibleRatioBps: 10_000,
});

await client.tokens.configureAssetPool({
  tokenId: 101,
  legalWrapperHash,
  appraiserAccount: 'appraiser-co',
  appraiserAttestationHash,
  tangibleRatioBps: 10_000, // 100% tangible asset (minimum 5100 bps enforced in Wasm)
  maxHolders: 250,
  requiredDomainBadge: 'verified-lender',
  priorityWindowSec: 86_400, // 24-hour ROFR window before external buyers
  custodianAccount: 'escrow-vault',
  custodianFeeBps: 0,
  charitySinkAccount: 'charity',
});
```

### Step B — Preview Costs (`IntentPreview`) Before Every Borrower Signature

Before checking out, your UI renders a deterministic `IntentPreview` (`muabase.intent.v1`) separating *What the System Guarantees* (exact 93/4/3 split, non-custodial routing, zero hidden platform markup) from *What You Are Choosing* (rental duration, payout rail, custody mode), binding an explicit `intentHash` onto the transaction:

```ts
import { checkoutLease, fingerprintArtifact, previewCheckout } from './lib/rental';

const preConditionEvidenceHash = await fingerprintArtifact({
  item: 'Leica M6 Kit #101',
  inspectedAt: '2026-12-16T10:00:00Z',
  photoSha256: 'b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9',
});

// 1. Pre-flight IntentPreview & cent-exact split computation (off-chain preview matches Wasm 1:1)
const preview = previewCheckout({
  tokenId: 101,
  durationDays: 5,
  dailyRateCents: 12_000, // $120.00/day -> $600.00 gross (60,000 integer cents)
  preConditionEvidenceHash,
  protocolSaasFeeBps: 300, // 3% platform SaaS fee ($18.00)
  riskPoolFeeBps: 400,     // 4% mutual damage pool ($24.00)
  settleImmediately: true,
});
// preview.splits -> { ownerAmountCents: 55_800, riskPoolReserveCents: 2_400, platformFeeCents: 1_800 }

// 2. User inspects IntentPreview and executes checkout with explicit intentHash commitments
const lease = await checkoutLease({
  tokenId: 101,
  durationDays: 5,
  dailyRateCents: 12_000,
  preConditionEvidenceHash,
  intentHash: preview.leasePreview.intentHash,
  splitIntentHash: preview.splitPreview.intentHash,
});
```

### Step C — Subscribe Live Lender & Borrower Dashboards Without Polling Glue

Point React directly at the `lease` service GraphQL endpoint using `useMuabaseTable`:

```ts
import { useMuabaseTable, type MuabaseClient } from '@muabase/headless-sdk';

export function LessorDashboard({ client }: { client: MuabaseClient }) {
  const { data: leases, loading } = useMuabaseTable({
    client,
    service: 'lease',
    table: 'leasesByLessor',
    query: `{
      leasesByLessor(lessor: "maya") {
        leaseId
        lessor
        lessee
        tokenId
        grossPayment { value }
        status
      }
    }`,
  });

  // Auto-updates via psinode WebSocket / SSE when new leases check out or return
  return { leases, loading };
}
```

### Step D — Clean Return vs. Peer Damage Triage & Late-Fee Charity Sink

If equipment comes back spotless, closing the lease takes one verified handoff hash. If something is damaged or late and the borrower disputes the quote, 3 neutral badged peers adjudicate actual repair cost before funds move — and late penalties go straight to `"charity"`:

```ts
import { centsToQuantity } from '@muabase/headless-sdk';
import { client, fingerprintArtifact } from './lib/rental';

// Happy path: clean return verified with post-condition photo hash
const cleanHash = await fingerprintArtifact('Returned on time — lens glass & shutter clean');
await client.lease.confirmCleanReturn({
  leaseId: lease.leaseId,
  postConditionEvidenceHash: cleanHash,
});

// Disputed damage + 1 day late path: submit evidence to randomized 3-peer triage
const postEvidenceHash = await fingerprintArtifact('Scuffed baseplate photo & repair quote');
const { caseId } = await client.claims.submitTriageCase({
  namespace: 'atelier',
  evidenceDigests: [preConditionEvidenceHash, postEvidenceHash],
  conflictSet: ['maya', 'lena'],
  capAmount: centsToQuantity(8_500), // $85.00 actual repair cap
  requiredApprovals: 2,              // 2-of-3 quorum among badged arbitrators
});

// After 2-of-3 peers approve caseId: $85.00 reimburses repair, $25.00 late fee routes 100% to 'charity'
await client.lease.processLateReturn({
  leaseId: lease.leaseId,
  actualCost: centsToQuantity(8_500),
  lateDeterrentPenalty: centsToQuantity(2_500),
  postConditionEvidenceHash: postEvidenceHash,
  triageCaseId: caseId,
  lesseeCoSigned: false,
});
```

---

## 5. Dual-Locale Presentation Toggle (Zero Backend Forking)

Your frontend can switch cleanly between **Institutional / Marketplace** terminology and **Fiqh al-Mu‘amalat** terminology without altering any smart contract calls, database columns, or service slugs:

```ts
import { translateTerm } from '@muabase/headless-sdk';

const mode = userPrefersMuamalat ? 'muamalat' : 'institutional';
const leaseLabel = translateTerm('lease', mode);       // 'Fixed Lease / P2P Rental' vs 'Ijarah al-A‘yan wa al-Manafi‘'
const poolLabel = translateTerm('risk_pool', mode);    // 'Mutual Risk Pool' vs 'Takaful (Tabarru‘ & Ta‘awun)'
```

| UI Concept | Institutional Locale (`locale: 'institutional'`) | Muamalat Locale (`locale: 'muamalat'`) | Canonical Key |
| :--- | :--- | :--- | :--- |
| Equipment or garment rental | **Fixed Lease / P2P Rental** | ***Ijarah al-A‘yan wa al-Manafi‘*** | `lease` |
| Shared damage reserve (4%) | **Mutual Risk Pool** | ***Takaful* (*Tabarru‘ & Ta‘awun*)** | `risk_pool` |
| Late deterrent sink (100%) | **Public Endowment Charity Sink (`"charity"`)** | ***Masraf al-Sadaqah*** | `charity_sink` |
| Verified physical backing (>= 51%) | **Tangible Asset Floor (>= 51%)** | ***Nisbat al-‘Ayn al-Haqiqiyyah*** | `tangible_floor` |
