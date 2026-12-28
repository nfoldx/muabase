# Build a Better Social Dining & Supper-Club App — Rankings Users Trust, 93% Creator Payouts, Zero RLS Plumbing

> **If you're building a Beli-style dining app—or already running one on Supabase + Stripe and tired of RLS spaghetti, webhook servers, and opaque scoring—this blueprint is for you.**  
> You bring your taste, your diner community, and a fast consumer UI. **Muabase** gives you verifiable Condorcet restaurant rankings, collaborative city-guide permissions, live SQL feeds, and non-custodial 93/4/3 supper-club splits out of the box—**and lets you keep Supabase Auth and Supabase Storage / R2 on day 1** so you can migrate incrementally with zero big-bang rewrite.

---

## 1. Why Social Dining & Supper-Club Apps Outcompete Incumbents on Muabase

Legacy review and dining platforms have a structural trust problem: diners suspect top spots are pay-to-play, restaurants resent opaque algorithms, and chefs/tastemakers who host paid supper clubs or city guides lose **15–30%** to ticketing, reservation, and subscription middlemen—while platforms pocket discretionary cancellation fees.

### The Real Dollar & Trust Math (Why Diners, Critics & Chefs Switch)

| Metric | Legacy Stack (Yelp/Beli + Eventbrite/Resy/Patreon) | Your App on Muabase (`93% / 4% / 3%`) |
| :--- | :--- | :--- |
| **20-seat \$100 supper club (\$2,000 gross)** | Host nets **\$1,400–\$1,600** after ticketing, payment & platform fees | Host nets **\$1,860 (93%)** · **\$80 (4%)** Mutual Protection Pool · **\$60 (3%)** Your App |
| **Paid city guide (\$10/mo × 500 members)** | Creator loses **\$750–\$1,500/mo** to platform & billing cuts | Creator nets **\$4,650/mo** — **+\$650–\$1,150/mo extra take-home** |
| **Restaurant rankings** | Proprietary server score; diners & chefs can't verify it isn't pay-to-boost | **Deterministic Condorcet tournament (`evals`)** — auditable receipts, people never scored |
| **No-show & late cancellations** | Platform pockets discretionary cancellation penalties as margin | **Reimburses real kitchen prep costs**; routes **100% of punitive surcharges to `"charity"`** |
| **Fee-creep guarantee** | *"Trust us, we won't hike fees"* | **Hard-capped `<= 500 bps` (5%) SaaS ceiling enforced in Wasm** — impossible to silently raise |

### Four Reasons Founders Migrate Off Supabase + Stripe to Muabase

1. **Rankings Users and Chefs Actually Trust (Zero Pay-to-Play):**  
   Every head-to-head diner comparison feeds a deterministic Schulze Condorcet tournament (`evals`). Anyone can verify rankings weren't quietly boosted, and people themselves are never given a numeric trust score.
2. **Migrate Incrementally — Keep Supabase Auth & Storage on Day 1:**  
   No risky weekend cutover. Existing users keep signing in with Google, Apple, or your current **Supabase Auth JWT** while Muabase binds a synced device passkey (`migrateOAuthAccount`) with zero PII on-chain, covers user quotas invisibly (`enableGaslessActions`), and keeps your dish photos fast on **Supabase Storage, Cloudflare R2, or S3** with lightweight SHA-256 content fingerprints.
3. **Co-Edited City Guides Without Postgres RLS Spaghetti:**  
   Collaborative *"Best Ramen in NYC"* lists and critic panels run on built-in 3–7 person editorial Circles (`groups`) with configurable sign-off thresholds and accountable member recall—eliminating brittle collaborator join tables and per-table SQL RLS policies.
4. **93% Creator Monetization Without Custodial Liability or Webhook Servers:**  
   Paid guides and supper-club bookings commit in **one Face ID / Passkey tap** (`previewIntentBundle` + `transactBatch`) with an exact-cent pre-checkout breakdown. Stripe Connect webhooks post directly to `mua-edge` (replacing custom Express or Supabase Edge Functions), splitting **93% host / 4% shared risk pool / 3% app** without your app holding custodial funds.

### Incremental Migration & Clean Division of Ownership

| Layer | Typical Supabase + Stripe Stack | Migrated to Muabase | Day-1 Migration Effort |
| :--- | :--- | :--- | :--- |
| **Frontend UI, Brand & Discovery** | Next.js / Vite / Expo | **Unchanged** — swap data hooks to `@muabase/sdk` (`useMuabaseSql`, `useMuabaseTable`, headless `useIntentAction`) | Incremental, screen by screen |
| **Sign-In & Sessions** | Supabase Auth / OAuth tables | **Keep Supabase / Google / Apple JWTs**; silently bind Passkeys (`migrateOAuthAccount`) + ephemeral session keys for 1-tap bookmarks | Zero user password resets |
| **Dish Photos & Menus** | Supabase Storage / S3 / R2 | **Keep your existing bucket/CDN** (or use `mua-edge` `/edge/presign`) + SHA-256 content fingerprints | Zero media migration |
| **Co-Edited Lists & Permissions** | Custom join tables + handwritten SQL RLS | **Built-in 3–7 editor Circles (`groups`)** with threshold sign-offs | Delete RLS policies |
| **Rankings, Splits & Live SQL** | Postgres tables + Stripe webhook Edge Functions + escrow tables | **Muabase Cloud (`muanode` + `mua-edge`)** — Condorcet `evals`, atomic `93/4/3` `lease` + `payrails`, inbound Stripe webhook verification, PR preview branches, and 1-command `export-snapshot` exit anytime | Delete webhook & escrow servers |

**Canonical Protocol Services Used:** `evals`, `groups`, `staged-tx`, `lease`, `payrails`, `riskpool`, `claims`, `creds`, `auth-delg`.

```mermaid
flowchart LR
    App["Web & Mobile App (@muabase/sdk + useIntentAction)"] -->|"1. Keep Supabase / Google / Apple Sign-In -> Passkey"| Auth["Passkeys & Badges (auth-delg + creds)"]
    App -->|"2. Fast Dish Photos (Keep Supabase Storage / R2 / S3)"| CDN["Your CDN / Object Storage + /edge/presign"]
    CDN -->|"3. SHA-256 Content Fingerprints"| Muabase
    Stripe["Stripe Connect"] -->|"4. Inbound stripe-v1 Webhooks"| Edge["mua-edge (Presign + Webhooks + OPAQUE Presence)"]
    Edge -->|"5. Verified ATTESTED Settlement Proofs"| Muabase
    App -->|"6. Live SQL, GraphQL, SSE & 1-Tap Atomic Actions"| Muabase

    subgraph Muabase ["Muabase Cloud (muanode Wasm DB)"]
        Rankings["Condorcet Venue Rankings (evals)"]
        Guides["3-7 Editor Guide Circles (groups)"]
        Receipts["Optional 2-Witness Receipt Checks (staged-tx)"]
        Payouts["93/4/3 Supper Club Splits & Charity Guard (lease + payrails + riskpool + claims)"]
    end
```

---

## 2. 30-Second Quickstart & 1-Command Cloud Connection

Install the CLI once (`mua` and `muabase` are both installed as global commands):

```bash
npm i -g @muabase/cli
```

### Local Sandbox (Zero-Config Dining Starter)

```bash
mua init my-dining-app --template dining
cd my-dining-app
npm run db   # runs: mua dev --mode dev --port 8080 --edge-port 8085
```

### Connect Your Frontend Repo to Hosted Muabase Cloud (With PR Branches & Zero Lock-In)

Pull ready-to-paste environment variables for Next.js, Vite, or Expo, spin up an isolated VeriTrie backend branch for any frontend PR, or export a cryptographically verified snapshot anytime:

```bash
# 1. Generate frontend env vars (supports --framework nextjs|vite|expo|raw)
mua cloud env . --framework nextjs --out .env.local

# 2. Spin up an isolated VeriTrie backend branch for a frontend UI pull request
mua cloud preview pr-14-rankings . --pr 14 --dry-run
mua cloud env . --framework nextjs --branch pr-14-rankings --out .env.preview

# 3. Diff schemas & export a verified full snapshot anytime (zero vendor lock-in)
mua schema-diff ./abi-v1.json ./abi-v2.json
mua cloud export-snapshot . --out ./exit-bundle.json --dry-run
```

> **Prefer a visual dashboard like Supabase Studio?** Launch **Muabase Studio** (`cd packages/user/Studio/ui && yarn dev`) to browse live VeriTrie tables with Merkle proofs (`/tables`), test `evals`/`groups`/`lease` actions (`/actions`), simulate 93/4/3 splits and Condorcet rounds (`/invariants`), configure gasless sponsor budgets (`/cloud`), or explore everything offline in **Sandbox** mode before installing a node.

---

## 3. Single-Signature Atomic Supper-Club Checkout + Headless React Hook

Checkout feels like Apple Pay—**one clear breakdown, one biometric tap, zero hidden fees**. Use `previewIntentBundle` + `client.transactBatch` so `lease::createLease` and `payrails::generateSplitIntent` commit atomically under a **single `bundleIntentHash`** (with step 2 reading `leaseId` dynamically from step 1's result):

```typescript
// lib/dining.ts — thin app module over @muabase/sdk horizontal primitives
import {
  centsToQuantity,
  computeGovernedCommercialSplitCents,
  createMuabaseClient,
  fingerprintArtifact,
  formatIntentFlowSummary,
  previewIntentBundle,
} from '@muabase/sdk';

export const client = createMuabaseClient({
  endpoint:
    process.env.NEXT_PUBLIC_MUABASE_RPC_URL ||
    import.meta.env?.VITE_MUABASE_RPC_URL ||
    'http://localhost:8080',
  locale: 'institutional',
  account: 'alice-foodie',
  transport: 'gateway',
});

export interface SupperClubCheckoutInput {
  clubId: number;
  seats: number;
  pricePerSeatCents: number;
  preConditionEvidenceHash: string;
  hostAccount?: string;
  custodianAccount?: string;
  charitySinkAccount?: string;
  protocolSaasFeeBps?: number; // <= 500 bps hard cap enforced in Wasm
  riskPoolFeeBps?: number;     // 400 bps = 4% shared protection pool
  settleImmediately?: boolean;
}

/**
 * Builds ONE unified IntentBundlePreview for both the supper-club seat booking
 * and the 93/4/3 Stripe Connect split, plus exact-integer formatted USD flow lines.
 */
export function buildSupperClubCheckoutBundle(input: SupperClubCheckoutInput) {
  const saasBps = input.protocolSaasFeeBps ?? 300;
  const riskBps = input.riskPoolFeeBps ?? 400;
  const hostAccount = input.hostAccount ?? 'host-chef';
  const grossAmountCents = input.seats * input.pricePerSeatCents;
  const splits = computeGovernedCommercialSplitCents(grossAmountCents, saasBps, riskBps);

  const leasePreview = client.lease.previewCreateLease({
    lessor: hostAccount,
    tokenId: input.clubId,
    durationSec: 14_400,
    grossPayment: centsToQuantity(grossAmountCents),
    paymentTokenId: 1,
    preConditionEvidenceHash: input.preConditionEvidenceHash,
    protocolSaasFeeBps: saasBps,
    riskPoolFeeBps: riskBps,
    custodianAccount: input.custodianAccount ?? 'dining-custody',
    custodianFeeBps: 0,
    charitySinkAccount: input.charitySinkAccount ?? 'charity',
    settleImmediately: input.settleImmediately ?? false,
  });

  const splitPreview = client.payrails.previewSplitIntent({
    leaseId: 1, // bound dynamically from step 0 during transactBatch execution
    railType: 'stripe_connect',
    grossAmountCents,
    lenderAccount: hostAccount,
    saasFeeBps: saasBps,
    riskPoolFeeBps: riskBps,
    settlementTrack: 'EXTERNAL_ATTESTED',
  });

  const bundle = previewIntentBundle([leasePreview, splitPreview]);
  return {
    grossAmountCents,
    splits,
    bundle,
    formattedSplitFlows: formatIntentFlowSummary(splitPreview, 2),
    // e.g. 2 seats @ $100 -> host-chef: $186.00, riskpool: $8.00, payrails: $6.00
  };
}

/**
 * Executes seat reservation + 93/4/3 split intent under ONE verified bundleIntentHash.
 */
export async function executeSupperClubCheckout(
  input: SupperClubCheckoutInput,
  bundleIntentHash: string,
) {
  const saasBps = input.protocolSaasFeeBps ?? 300;
  const riskBps = input.riskPoolFeeBps ?? 400;
  const hostAccount = input.hostAccount ?? 'host-chef';
  const grossAmountCents = input.seats * input.pricePerSeatCents;

  return client.transactBatch(
    [
      {
        service: 'lease',
        method: 'createLease',
        args: {
          lessor: hostAccount,
          token_id: input.clubId,
          duration_sec: 14_400,
          gross_payment: centsToQuantity(grossAmountCents),
          payment_token_id: 1,
          pre_condition_evidence_hash: input.preConditionEvidenceHash,
          protocol_saas_fee_bps: saasBps,
          risk_pool_fee_bps: riskBps,
          custodian_account: input.custodianAccount ?? 'dining-custody',
          custodian_fee_bps: 0,
          charity_sink_account: input.charitySinkAccount ?? 'charity',
          settle_immediately: input.settleImmediately ?? false,
          intent_hash: bundleIntentHash,
        },
      },
      {
        service: 'payrails',
        method: 'generateSplitIntent',
        args: (prev) => ({
          lease_id: prev[0]?.leaseId ?? 1,
          rail_type: 'stripe_connect',
          gross_amount_cents: grossAmountCents,
          lender_account: hostAccount,
          saas_fee_bps: saasBps,
          risk_pool_fee_bps: riskBps,
          settlement_track: 'EXTERNAL_ATTESTED',
          intent_hash: bundleIntentHash,
        }),
      },
    ],
    { bundleIntentHash },
  );
}

export { fingerprintArtifact };
```

### Headless React Hook (`useIntentAction`) — 100% Custom UI Control

`useIntentAction` surfaces **What the System Guarantees** vs. **What You Are Choosing** and triggers a single Face ID / Passkey step-up **without forcing any pre-built components or CSS**:

```tsx
// hooks/useSupperClubCheckout.ts
import { useIntentAction } from '@muabase/sdk/react';
import {
  buildSupperClubCheckoutBundle,
  executeSupperClubCheckout,
  type SupperClubCheckoutInput,
} from '@/lib/dining';

export function useSupperClubCheckout() {
  return useIntentAction<
    SupperClubCheckoutInput,
    ReturnType<typeof buildSupperClubCheckoutBundle>['bundle'],
    any
  >({
    requiresStepUp: true, // Triggers Face ID / Passkey once on consequential checkout
    buildPreview: (input) => buildSupperClubCheckoutBundle(input).bundle,
    signStepUp: async (bundle) => {
      // Plug in navigator.credentials.get() using bundle.bundleIntentHash as challenge
      return `passkey-sig:${bundle.bundleIntentHash}`;
    },
    execute: (input, { intentHash }) => executeSupperClubCheckout(input, intentHash),
  });
}
// States: 'idle' -> 'awaiting_signature' -> 'submitting' -> 'confirmed' | 'error'
// Exposes: status, preview.systemGuarantees, preview.userChoices, formattedFlows, prepare(), confirm(), reset()
```

---

## 4. Keep Supabase / Google / Apple Sign-In, Verified Photos & Zero-Server Stripe Webhooks

### Silent OAuth-to-Passkey Migration + Ephemeral Session Keys + Gasless Votes

Existing Supabase users keep their current login flow—no password resets, no seed phrases, and **zero popups while bookmarking or drafting reviews**:

```typescript
// actions/onboardUser.ts
import {
  OIDC_ISSUERS,
  createEphemeralSessionKey,
  deriveSessionOriginCommitment,
  migrateOAuthAccount,
} from '@muabase/sdk/auth';
import { uploadVerifiedBlob } from '@muabase/sdk/storage';
import { client } from '@/lib/dining';

// 1. Upgrade an existing Supabase, Google, or Apple session JWT to a synced Passkey (zero PII on-chain)
export async function signInWithOAuthAndPasskey(params: {
  idToken: string;         // Supabase Auth, Google, or Apple JWT
  jwksPublicKey: JsonWebKey;
  account: string;         // e.g. "alice-foodie"
  recoveryAccount: string; // Trusted guardian/backup account
  passkeyCredential: PublicKeyCredential;
  userEncryptionSecret: Uint8Array;
}) {
  return migrateOAuthAccount(client, {
    provider: 'supabase', // or 'google' | 'apple'
    idToken: params.idToken,
    jwk: params.jwksPublicKey,
    validation: {
      expectedIssuer: process.env.NEXT_PUBLIC_OIDC_ISSUER || OIDC_ISSUERS.google,
      expectedAudience: process.env.NEXT_PUBLIC_OIDC_AUDIENCE || 'authenticated',
    },
    appSalt: process.env.MUABASE_OAUTH_SALT!,
    account: params.account,
    recoveryAccount: params.recoveryAccount,
    passkey: params.passkeyCredential as any,
    allowedServices: ['evals', 'staged-tx', 'groups', 'lease'],
    badgeDomain: 'verified-diner',
    // Private email & dietary preferences stay encrypted off-chain for the user only
    privateProfile: { email: 'alice@example.com', dietaryNotes: 'Halal-only' },
    profileViewers: [{ viewerId: params.account, secret: params.userEncryptionSecret }],
  });
}

// 2. Zero-popup ephemeral session key for casual bookmarks & draft reviews
export async function startDiningSession(email: string) {
  const originCommitment = await deriveSessionOriginCommitment({
    kind: 'magic-link',
    identifier: email,
    appSalt: process.env.MUABASE_OAUTH_SALT!,
  });
  return createEphemeralSessionKey({
    account: 'alice-foodie',
    originKind: 'MAGIC_LINK_BRIDGE',
    originCommitment,
    allowedServices: ['dining-notes'],
    allowedMethods: ['toggleBookmark', 'saveDraftReview'],
    ttlSec: 3600,
    maxActions: 200,
  });
}

// 3. Sponsor diner votes & receipt checks so users never touch gas or balances
export async function setupFreeDinerActions() {
  return client.creds.enableGaslessActions({
    requiredDomainBadge: 'verified-diner',
    allowVoucherOnboarding: true,
    allowedActions: ['evals::recordPairwiseVote', 'staged-tx::attestEvidence'],
    dailyActionsPerUser: 50,
    maxDailySponsoredUsers: 500,
    totalSponsoredDays: 30,
  });
}

// 4. Upload dish photos directly to S3/R2/Supabase Storage via POST ${EDGE_URL}/edge/presign (SHA-256 bound)
export async function uploadVenuePhoto(presignedPutUrl: string, photoBytes: Uint8Array) {
  return uploadVerifiedBlob({
    presignedUrl: presignedPutUrl,
    data: photoBytes,
    contentType: 'image/webp',
  });
}
```

### Zero-Server Stripe Connect Webhook Bridge (`mua-edge`)

Delete your Supabase Edge Function or Express server for Stripe webhooks. Register your Stripe webhook signing secret once on `mua-edge` and point Stripe directly at `POST <EDGE_URL>/edge/webhooks/inbound/stripe-connect`:

```bash
# 1. Register Stripe Connect inbound webhook verification on mua-edge (stripe-v1 replay check + HMAC-SHA256)
curl -X POST "${MUABASE_EDGE_URL}/edge/webhooks/inbound/providers" \
  -H "Content-Type: application/json" \
  -d '{
    "providerId": "stripe-connect",
    "signingSecret": "whsec_your_stripe_signing_secret",
    "signatureScheme": "stripe-v1",
    "targetService": "payrails",
    "targetAction": "confirmSettlement",
    "replayWindowSec": 300
  }'

# 2. Inspect verified zero-PII ATTESTED settlement receipts (each includes a 32-byte settlementProofHash)
curl "${MUABASE_EDGE_URL}/edge/webhooks/inbound/receipts?provider=stripe-connect"
```

---

## 5. End-to-End Dining Flows (Rankings, Editorial Circles, Receipt Checks & No-Show Guard)

### Step A — Pairwise Condorcet Restaurant Rankings (Zero Pay-to-Play)

Keep restaurant names, geolocation, menus, and high-res dish photos in your fast CDN or object store. Use `fingerprintArtifact` to produce a canonical SHA-256 ID from venue metadata + CDN photo digest, then run head-to-head matchups (`evals`) that resolve via Schulze Condorcet:

```typescript
// actions/rankRestaurants.ts
import { client, fingerprintArtifact } from '@/lib/dining';

export async function rankVisitedSpots(params: {
  coverPhotoSha256A: string;
  coverPhotoSha256B: string;
}) {
  const venueA = await fingerprintArtifact({
    kind: 'venue',
    namespace: 'dining-guild',
    slug: 'nyc-tatiana',
    name: 'Tatiana by Kwame',
    city: 'New York',
    photoSha256: params.coverPhotoSha256A,
  });
  const venueB = await fingerprintArtifact({
    kind: 'venue',
    namespace: 'dining-guild',
    slug: 'nyc-via-carota',
    name: 'Via Carota',
    city: 'New York',
    photoSha256: params.coverPhotoSha256B,
  });

  const { roundId } = await client.evals.createRankingRound({
    namespace: 'dining-guild',
    candidateDigests: [venueA, venueB],
    requiredDomain: 'verified-diner',
  });

  await client.evals.recordPairwiseVote({
    roundId,
    winnerDigest: venueA,
    loserDigest: venueB,
  });

  return client.evals.finalizeRankingRound(roundId);
}
```

> **High-volume consumer feeds:** If your mobile app handles thousands of rapid swipe comparisons off-chain, tally them in your ingestion worker and commit periodic auditable checkpoints using `client.evals.anchorOffchainRankingReceipt(...)`.

### Step B — Co-Edited City Guides Without SQL RLS Spaghetti

Replace custom collaborator join tables and per-table Postgres RLS policies with one call to `client.groups.createBoundCircle` (3–7 person editor circle with explicit quorum sign-off):

```typescript
// actions/createGuide.ts
import { client } from '@/lib/dining';

export async function launchCityGuide() {
  return client.groups.createBoundCircle({
    account: 'nyc-halal-guide',
    namespace: 'dining-guild',
    label: 'NYC Best Late-Night Spots',
    charterText: 'Independent, non-sponsored dining picks updated quarterly.',
    members: ['alice-foodie', 'omar-critic', 'maya-chef'],
    quorumThreshold: 2,
  });
}
```

### Step C — Optional 2-Witness Receipt Verification for Critics & Challenges

Keep casual bookmarks 1-tap instant. Reserve 2-witness receipt verification (`staged-tx`) for high-trust moments—accrediting paid city critics, verifying tasting-challenge badges, or settling disputed reviews. Passing `conflictSet: [params.venueAccount]` prevents a restaurant from attesting to its own review:

```typescript
// actions/verifyVisit.ts
import { client, fingerprintArtifact } from '@/lib/dining';

export async function verifyHighStakesReceipt(params: {
  receiptImageBytes: Uint8Array;
  venueAccount: string;
}) {
  const subjectDigest = await fingerprintArtifact(params.receiptImageBytes);
  return client.stagedTx.proposeEvidenceAttestation({
    namespace: 'dining-guild',
    subjectDigest,
    requiredDomain: 'verified-diner',
    witnessQuorum: 2,
    conflictSet: [params.venueAccount], // Excluded from witnessing its own review
  });
}
```

### Step D — Diner-Friendly No-Show & Cancellation Guard

Instead of pocketing cancellation fees as margin, Muabase reimburses proven perishable kitchen prep (e.g. \$35 agreed by the diner or verified via peer triage) directly to the chef and routes 100% of any punitive no-show deterrent (e.g. \$15) to `"charity"`:

```typescript
// actions/cancelBooking.ts
import { centsToQuantity } from '@muabase/sdk';
import { client } from '@/lib/dining';

export async function cancelReservation(params: {
  bookingId: number;
  kitchenPrepCostCents: number;
  noShowPenaltyCents: number;
  evidenceHash: string;
  dinerAgreed: boolean;
}) {
  return client.lease.processLateReturn({
    leaseId: params.bookingId,
    actualCost: centsToQuantity(params.kitchenPrepCostCents),
    lateDeterrentPenalty: centsToQuantity(params.noShowPenaltyCents),
    postConditionEvidenceHash: params.evidenceHash,
    lesseeCoSigned: params.dinerAgreed,
  });
}
```

---

## 6. Real-Time Feeds, Live SQL Analytics & `OPAQUE` Guide Presence

### Drop-In Replacement for `supabase.from(...).select(...)` (`useMuabaseSql`)

Query public tables and `#[view]`s directly in React with `LEFT JOIN` and exact-integer `COUNT`/`SUM`/`GROUP BY` (zero floats, zero client SQL DML, live updates over SSE/WebSocket):

```tsx
// components/CityLeaderboard.tsx
'use client';

import React from 'react';
import { formatMinorUnitsUsd, useMuabaseSql } from '@muabase/sdk';
import { client } from '@/lib/dining';

interface VenueStatsRow {
  slug: string;
  booking_count: number;
  total_gross_cents: number;
}

export function CityLeaderboard({ city }: { city: string }) {
  const { data: rows, loading, error } = useMuabaseSql<VenueStatsRow>({
    client,
    service: 'evals',
    sql: `
      SELECT v.slug, COUNT(b.id) AS booking_count, SUM(b.gross_cents) AS total_gross_cents
      FROM Venues v
      LEFT JOIN SupperBookings b ON v.id = b.venue_id
      WHERE v.city = $1
      GROUP BY v.slug
      ORDER BY total_gross_cents DESC
      LIMIT 20
    `,
    params: [city],
    keyField: 'slug',
  });

  if (loading) return <div className="p-4 text-zinc-500">Loading {city} leaderboard...</div>;
  if (error) return <div className="p-4 text-red-500">Error: {error.message}</div>;

  return (
    <ul className="space-y-2">
      {rows.map((row) => (
        <li key={row.slug} className="flex justify-between p-3 rounded-lg border border-zinc-200 dark:border-zinc-800">
          <span className="font-medium">{row.slug}</span>
          <span className="font-mono text-sm">
            {row.booking_count} bookings · {formatMinorUnitsUsd(row.total_gross_cents)}
          </span>
        </li>
      ))}
    </ul>
  );
}
```

### Live Condorcet Rounds Feed (`useMuabaseTable`)

Subscribe directly to live GraphQL table updates over Server-Sent Events (SSE), with `pollIntervalMs` acting as an automatic fallback if SSE disconnects:

```tsx
// components/LiveRankingsFeed.tsx
'use client';

import React from 'react';
import { useMuabaseTable } from '@muabase/sdk';
import { client } from '@/lib/dining';

export function LiveRankingsFeed() {
  const { data: rounds, loading, error } = useMuabaseTable({
    client,
    service: 'evals',
    table: 'rankingRounds',
    query: `query DiningRounds($namespace: String!) {
      rankingRounds(namespace: $namespace, first: 20) {
        edges {
          node {
            roundId
            namespace
            owner
            candidateDigests
            finalized
          }
        }
      }
    }`,
    variables: { namespace: 'dining-guild' },
    pollIntervalMs: 3000, // Fallback interval when SSE stream is unavailable
  });

  if (loading) return <div className="p-4 text-gray-500">Loading live dining rounds...</div>;
  if (error) return <div className="p-4 text-red-500">Error: {error.message}</div>;

  return (
    <div className="max-w-xl mx-auto space-y-4">
      <h2 className="text-2xl font-bold tracking-tight">Live Condorcet Dining Rounds</h2>
      {rounds.map((round: any) => (
        <div key={round.roundId} className="p-4 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl shadow-sm">
          <div className="flex justify-between items-center">
            <span className="font-semibold text-zinc-900 dark:text-zinc-100">
              Round #{round.roundId} by @{round.owner}
            </span>
            <span className="px-2 py-0.5 text-xs bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 rounded-full font-mono">
              {round.finalized ? 'Finalized' : 'Voting Open'}
            </span>
          </div>
          <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
            Comparing {round.candidateDigests?.length ?? 0} verified venues in{' '}
            <code className="font-mono">{round.namespace}</code>
          </p>
        </div>
      ))}
    </div>
  );
}
```

### Commit-Verified Outbound Webhooks & `OPAQUE` Collaborative Presence (`mua-edge`)

- **Commit-verified outbound webhooks & zero-PII email:** `POST /edge/webhooks/subscriptions` delivers HMAC-SHA256 signed HTTP webhooks (`X-Muabase-Signature`, `X-Muabase-Idempotency-Key`) only after verifying `veritrie.diff_proof.v1` transitions, and `CronScheduler` emits zero-PII `EmailDispatchEnvelope` digests (`recipientCommitmentHex`, never plaintext emails).
- **`OPAQUE` collaborative guide cursors:** Connect co-editors of a shared city guide to `ws://127.0.0.1:8085/edge/realtime/ws?room=nyc-halal-guide&memberId=alice-foodie` — explicitly tagged `{ ephemeral: true, verifiable: false, trustTier: "OPAQUE" }` so transient cursors never contend with `CowArt` or get confused with verified ledger state.

---

## 7. Accelerate Your Migration with AI Coding Agents (Cursor / Claude / Antigravity)

You don't need to memorize Wasm service schemas or split math—Muabase ships a **zero-dependency MCP server (17 tools)** and JSON-first CLI so your AI coding agents can inspect live state, validate splits, preview intents, and port Supabase screens without hallucinating endpoints.

### 1-Command Agent Setup

```bash
# Auto-configure Muabase MCP server + skills for Cursor, Claude, Antigravity, VS Code, or Windsurf
mua setup --target all
mua doctor --json
```

### Copy-Paste Prompts for Your AI Frontend Agent

1. **Migrate Supabase Auth + RLS City Guides Incrementally:**
   > *"Read `blueprints/beli-competitor.md` and replace our Supabase RLS collaborator tables with `client.groups.createBoundCircle` (3–7 editors, quorum 2). Keep our existing Supabase Auth sign-in flow and bind a Passkey via `migrateOAuthAccount` with `provider: 'supabase'`, plus an ephemeral session key (`createEphemeralSessionKey`) for 1-tap restaurant bookmarks."*
2. **Build the Condorcet Matchup UI & Live City Leaderboard:**
   > *"Use `fingerprintArtifact`, `client.evals.createRankingRound`, and `recordPairwiseVote` to build a swipeable head-to-head restaurant comparison card, keeping dish photos on our existing R2/Supabase Storage via `uploadVerifiedBlob`. Render the city leaderboard with `useMuabaseSql` and exact-integer `formatMinorUnitsUsd`."*
3. **Build the 1-Tap Supper-Club Checkout Drawer:**
   > *"Use the Muabase MCP tools (`muabase_compute_split`, `muabase_preview_intent`) and `useIntentAction` from `@muabase/sdk/react` with `buildSupperClubCheckoutBundle` to build a mobile-first checkout sheet showing the exact 93% host / 4% protection pool / 3% app split from `formattedSplitFlows`, separating 'What the System Guarantees' from 'What You Are Choosing', and confirming in 1 Face ID tap via `transactBatch`."*

---

## 8. Optional Dual-Locale Presentation Toggle (Zero Backend Forking)

Serving both mainstream dining communities and ethical-finance audiences? Switch presentation labels client-side without changing a single Wasm call, database table, or service slug:

```typescript
import { translateTerm } from '@muabase/sdk';

const mode = userPrefersMuamalat ? 'muamalat' : 'institutional';
const rankingLabel = translateTerm('evals', mode);       // 'Pairwise Artifact Ranking' vs 'Tazkiyah / Bayyinah Eval'
const charityLabel = translateTerm('charity_sink', mode); // 'Public Endowment Charity Sink' vs 'Masraf al-Sadaqah'
```

| UI Concept | Institutional Locale (`locale: 'institutional'`) | Muamalat Locale (`locale: 'muamalat'`) | Canonical Key |
| :--- | :--- | :--- | :--- |
| Head-to-head venue ranking | **Pairwise Artifact Ranking** | ***Bayyinah* Pairwise Evaluation** | `evals` |
| Editorial guide panel (3–7) | **Bound Governance Circle** | ***Shura* Editorial Circle** | `groups` |
| Supper-club seat booking | **Fixed Lease / Event Booking** | ***Ijarah al-Manafi‘*** | `lease` |
| No-show deterrent sink (100%) | **Public Endowment Charity Sink (`"charity"`)** | ***Masraf al-Sadaqah*** | `charity_sink` |

---

## Next Steps

- Explore the [P2P Rental Blueprint](fashion-guild.md), [Cooperative Blueprint](mizanvest.md), or [Amanah Full-Reserve Cooperative Blueprint](amanah-cooperative.md).
- Read the complete protocol specification in `doc/MUABASE_SPEC.md` and architectural trade-offs in `OPINIONS.md`.
