# Quickstart: Build a Verifiable Dining & Curation App on Muabase

This quickstart shows how to build a social dining and pairwise restaurant ranking app (a Beli-style competitor) on **Muabase** using `@muabase/headless-sdk`—with **zero custom backend servers, zero SQL security policies, and zero payment-escrow plumbing**.

Why builders choose Muabase for a social dining app instead of stitching together Supabase, Postgres, and Stripe webhooks:

1. **Rankings Users and Restaurants Actually Trust:** Instead of opaque platform scores that diners suspect are pay-to-play, every head-to-head choice feeds a deterministic Condorcet tournament—so anyone can verify rankings weren't quietly boosted, and people themselves are never given a numeric score.
2. **Keep Google, Apple, and Supabase Sign-In—Upgrade Silently to Passkeys:** Existing users sign in with the social providers they already use while Muabase binds a synced device passkey (`migrateOAuthAccount`) without storing emails or raw OAuth IDs on the ledger, and covers user transaction quotas behind the scenes (`enableGaslessActions`).
3. **Keep Photos Fast on Your CDN:** Dish photos, restaurant menus, and user avatars stay on S3, Cloudflare R2, or Supabase Storage; lightweight SHA-256 content fingerprints make venue entries tamper-evident without bloating on-chain state.
4. **Co-Edited City Guides Without Row-Level Security Spaghetti:** Collaborative *"Best Ramen in NYC"* lists and critic panels run on 3–7 person editorial circles with configurable sign-off thresholds and accountable member recall.
5. **93% Creator Monetization & Diner-Friendly Cancellation Rules:** Paid guides and supper-club bookings split **93% to the host / 4% to a shared protection pool / 3% to your app** (hard-capped at `<= 5%` in code) via Stripe Connect without your app holding custodial funds—and late-cancellation penalties reimburse proven kitchen prep costs before routing any punitive surcharge to a food-rescue charity.

---

## Stack Comparison: Supabase + Stripe vs. Muabase

```mermaid
flowchart LR
    App["Web & Mobile App (@muabase/headless-sdk)"] -->|"1. Google / Apple / Supabase Sign-In -> Passkey"| Auth["Passkeys & Badges (auth-delg + creds)"]
    App -->|"2. Fast Photo & Avatar Delivery"| CDN["Your CDN / Object Storage (S3, R2, Supabase Storage)"]
    CDN -->|"3. Content Fingerprints"| Muabase
    App -->|"4. Direct GraphQL, Live SSE & Signed Actions"| Muabase

    subgraph Muabase ["Muabase Node (Real-Time Backend + Verifiable Rules)"]
        Rankings["Condorcet Venue Rankings (evals)"]
        Guides["3-7 Editor Guide Circles (groups)"]
        Receipts["Optional Critic Receipt Verification (staged-tx)"]
        Payouts["93/4/3 Supper Club Splits & Refunds (lease + payrails + claims)"]
    end
```

| Product Need | Typical Supabase + Stripe Stack | Built on Muabase |
| :--- | :--- | :--- |
| **Sign-In & User Onboarding** | OAuth coupled to operator auth tables + custom session sync. | **Keep Google, Apple, or Supabase Auth** and bind synced device passkeys in one call (`migrateOAuthAccount`) with zero on-chain PII and invisible gasless quotas (`enableGaslessActions`). |
| **Photos & Restaurant Media** | S3 / Storage URLs stored in Postgres columns. | **Same fast CDN/bucket delivery**, paired with deterministic content fingerprints so photo swaps or fake edits are immediately detectable. |
| **Co-Edited Guides & ACLs** | Custom collaborator join tables + handwritten SQL RLS rules per table. | **Built-in 3–7 person editorial Circles (`createBoundCircle`)** with threshold sign-offs and private-by-default data readers. |
| **Restaurant Rankings** | Proprietary server scoring; impossible for diners or chefs to audit. | **Deterministic Condorcet rankings (`client.evals.createRankingRound`)** with verifiable receipts—impossible to pay-to-boost silently. |
| **Paid Guides & Supper Clubs** | Stripe Connect webhooks + custom escrow tables + custodial liability. | **Pre-flight `IntentPreview` + automatic `93/4/3` splits** (`client.lease` + `client.payrails`), with `<= 5%` platform fee enforced in code rather than privacy policies. |
| **Cancellations & No-Shows** | Platform pockets discretionary cancellation penalties. | **Diner-friendly restitution (`client.lease.processLateReturn`):** Reimburses real kitchen prep costs; routes 100% of punitive surcharges to charity. |

---

## 1. Install & Scaffold

Create a ready-to-run TypeScript project in one command (Node.js 20+), or install the SDK directly into an existing Next.js, Vite, or React Native app:

```bash
# Option A: Scaffold a dining starter (inside a Muabase workspace, or via npx @muabase/cli)
node tools/muabase-cli/bin/muabase.mjs init ./my-dining-app --template dining

# Option B: Add to an existing app
npm install @muabase/headless-sdk
```

Verify your setup and preview the local development node (`--dry-run` works immediately without installing Docker or compiling native binaries):

```bash
node tools/muabase-cli/bin/muabase.mjs doctor --json
node tools/muabase-cli/bin/muabase.mjs dev ./my-dining-app --mode dev --port 8080 --edge-port 8085 --dry-run
node tools/muabase-cli/bin/muabase.mjs cloud init ./my-dining-app --mode anchored --anchor-target transparency_log --dry-run
# Preview schema changes & fork isolated PR preview branches
node tools/muabase-cli/bin/muabase.mjs schema-diff ./abi-v1.json ./abi-v2.json
node tools/muabase-cli/bin/muabase.mjs branch pr-dining-1 ./.muabase/data --out ./.muabase/branches/pr-dining-1
```

---

## 2. Configure Your Client & Thin App Helpers

Initialize `@muabase/headless-sdk` once and keep any dining-specific presets right inside your own app module—no Express API layer, ORM, or vendor recipes required:

```typescript
// lib/dining.ts
import {
  centsToQuantity,
  computeGovernedCommercialSplitCents,
  createMuabaseClient,
  fingerprintArtifact,
} from '@muabase/headless-sdk';

export const client = createMuabaseClient({
  endpoint: process.env.NEXT_PUBLIC_PSIBASE_RPC_URL || 'http://localhost:8080',
  locale: 'institutional',
  account: 'alice-foodie',
  transport: 'gateway',
});

export function previewSupperClubBooking(params: {
  clubId: number;
  seats: number;
  pricePerSeatCents: number;
  preConditionEvidenceHash: string;
  hostAccount?: string;
  custodianAccount?: string;
  charitySinkAccount?: string;
  protocolSaasFeeBps?: number;
  riskPoolFeeBps?: number;
  settleImmediately?: boolean;
}) {
  const saasBps = params.protocolSaasFeeBps ?? 300;
  const riskBps = params.riskPoolFeeBps ?? 400;
  const hostAccount = params.hostAccount ?? 'host-chef';
  const totalAmountCents = params.seats * params.pricePerSeatCents;
  const splits = computeGovernedCommercialSplitCents(totalAmountCents, saasBps, riskBps);
  const leasePreview = client.lease.previewCreateLease({
    lessor: hostAccount,
    tokenId: params.clubId,
    durationSec: 14_400,
    grossPayment: centsToQuantity(totalAmountCents),
    paymentTokenId: 1,
    preConditionEvidenceHash: params.preConditionEvidenceHash,
    protocolSaasFeeBps: saasBps,
    riskPoolFeeBps: riskBps,
    custodianAccount: params.custodianAccount ?? 'dining-custody',
    custodianFeeBps: 0,
    charitySinkAccount: params.charitySinkAccount ?? 'charity',
    settleImmediately: params.settleImmediately ?? false,
  });
  const splitPreview = client.payrails.previewSplitIntent({
    leaseId: params.clubId,
    railType: 'stripe_connect',
    grossAmountCents: totalAmountCents,
    lenderAccount: hostAccount,
    saasFeeBps: saasBps,
    riskPoolFeeBps: riskBps,
    settlementTrack: 'EXTERNAL_ATTESTED',
  });
  return { totalAmountCents, splits, leasePreview, splitPreview };
}

export async function bookSupperClub(params: {
  clubId: number;
  seats: number;
  pricePerSeatCents: number;
  preConditionEvidenceHash: string;
  intentHash: string;
  splitIntentHash: string;
}) {
  const totalAmountCents = params.seats * params.pricePerSeatCents;
  const lease = await client.lease.createLease({
    lessor: 'host-chef',
    tokenId: params.clubId,
    durationSec: 14_400,
    grossPayment: centsToQuantity(totalAmountCents),
    paymentTokenId: 1,
    preConditionEvidenceHash: params.preConditionEvidenceHash,
    protocolSaasFeeBps: 300,
    riskPoolFeeBps: 400,
    custodianAccount: 'dining-custody',
    custodianFeeBps: 0,
    charitySinkAccount: 'charity',
    settleImmediately: false,
    intentHash: params.intentHash,
  });
  await client.payrails.generateSplitIntent({
    leaseId: lease.leaseId ?? params.clubId,
    railType: 'stripe_connect',
    grossAmountCents: totalAmountCents,
    lenderAccount: 'host-chef',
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

## 3. Keep Google, Apple, or Supabase Sign-In (With Zero-PII Passkeys)

Users shouldn't have to learn crypto wallets or reset passwords to join your dining app. When someone signs in with Google, Apple, or an existing Supabase session JWT, call `migrateOAuthAccount` to verify their token, bind a browser passkey from `navigator.credentials.create(...)`, and grant their account a verified diner badge—while keeping emails and raw OAuth IDs completely off-chain:

```typescript
// actions/onboardUser.ts
import { OIDC_ISSUERS, migrateOAuthAccount } from '@muabase/headless-sdk/auth';
import { client } from '@/lib/dining';

export async function signInWithOAuthAndPasskey(params: {
  idToken: string;         // Google, Apple, or Supabase Auth JWT
  jwksPublicKey: JsonWebKey;
  account: string;         // e.g. "alice-foodie"
  recoveryAccount: string; // Trusted guardian/backup account
  passkeyCredential: PublicKeyCredential; // From navigator.credentials.create()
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
```

### Low-Stakes Ephemeral Session Keys + WebAuthn Step-Up

Casual bookmarks, draft reviews, and personal dining lists should never trigger a passkey popup on every tap. Issue a short-lived non-extractable WebCrypto P-256 session key (`createEphemeralSessionKey`) scoped strictly to low-stakes actions, while keeping mandatory **WebAuthn + `IntentPreview`** step-up on consequential financial actions (supper-club splits, `lease`, `payrails`, `custody`):

```typescript
// actions/sessionKey.ts
import {
  createEphemeralSessionKey,
  deriveSessionOriginCommitment,
} from '@muabase/headless-sdk/auth';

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
```

### Invisible, Gasless User Actions

New diners shouldn't manage balances or gas popups just to rank restaurants. Enable sponsored actions with simple daily rate limits:

```typescript
// actions/enableGasless.ts
import { client } from '@/lib/dining';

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
```

---

## 4. Pairwise Condorcet Restaurant Rankings (Zero Pay-to-Play)

Keep restaurant names, geolocation, menus, and high-res dish photos in your fast CDN or object store. Use `fingerprintArtifact` to produce a canonical SHA-256 ID from your venue metadata + CDN photo digest, then run head-to-head matchups (`evals`) that resolve via Schulze Condorcet—making hidden restaurant boosts impossible:

```typescript
// actions/rankRestaurants.ts
import { uploadVerifiedBlob } from '@muabase/headless-sdk/storage';
import { client, fingerprintArtifact } from '@/lib/dining';

export async function uploadVenuePhoto(presignedPutUrl: string, photoBytes: Uint8Array) {
  // Uploads directly to S3/R2 with x-amz-content-sha256 and returns a verified 0x SHA-256 commitment
  return uploadVerifiedBlob({
    presignedUrl: presignedPutUrl,
    data: photoBytes,
    contentType: 'image/webp',
  });
}

export async function rankVisitedSpots(params: {
  coverPhotoSha256A: string;
  coverPhotoSha256B: string;
}) {
  // 1. Fingerprint venues canonically (CDN image bytes stay fast on S3 / R2 / Supabase Storage)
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

  // 2. Open a ranking round and record a head-to-head choice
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

  // 3. Finalize into an auditable Condorcet receipt
  return client.evals.finalizeRankingRound(roundId);
}
```

> **High-volume consumer feeds:** If your mobile app handles thousands of rapid swipe comparisons off-chain, tally them in your ingestion worker and commit periodic auditable checkpoints using `client.evals.anchorOffchainRankingReceipt(...)`.

---

## 5. Co-Edited City Guides Without SQL RLS Spaghetti

Shared dining lists, local food critic boards, and tasting clubs need clean collaborative permissions—who can add spots, who can publish a city guide, and how to remove bad actors without breaking lists. `client.groups.createBoundCircle` creates a standing group, binds a 3–7 person editor circle with explicit 2-editor sign-off, and returns an audited `policyPreview` in one call:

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

---

## 6. Optional Receipt Verification for Critics & Dining Challenges

Casual bookmarks and personal taste logs should stay 1-tap instant. Save 2-witness receipt verification (`staged-tx`) for high-trust moments—like accrediting paid city critics, verifying tasting-challenge badges, or settling disputed reviews. Passing `conflictSet: [params.venueAccount]` automatically prevents the restaurant from attesting to its own review:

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

---

## 7. Real-Time Rankings Feed in React (`useMuabaseTable`)

Subscribe directly to live updates over Server-Sent Events (SSE) with zero custom WebSocket backend:

```tsx
// components/LiveRankingsFeed.tsx
'use client';

import React from 'react';
import { useMuabaseTable } from '@muabase/headless-sdk';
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
    pollIntervalMs: 3000,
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

### Live SQL Analytics (`muabase.live_sql.v1`), `mua-edge` Webhooks & `OPAQUE` Guide Presence

Query public tables and `#[view]`s directly with `LEFT JOIN` and exact-integer `COUNT`/`SUM`/`GROUP BY` (zero floats, zero client SQL DML):

```sql
SELECT v.slug, COUNT(b.id) AS booking_count, SUM(b.gross_cents) AS total_gross_cents
FROM Venues v
LEFT JOIN SupperBookings b ON v.id = b.venue_id
WHERE v.city = $1
GROUP BY v.slug
ORDER BY total_gross_cents DESC
LIMIT 20
```

For off-chain notifications and collaborative city-guide cursors, connect to `mua-edge`:
- **Commit-verified webhooks & zero-PII email:** `POST /edge/webhooks/subscriptions` delivers HMAC-SHA256 signed HTTP webhooks (`X-Muabase-Signature`, `X-Muabase-Idempotency-Key`) only after verifying `veritrie.diff_proof.v1` transitions, and `CronScheduler` emits zero-PII `EmailDispatchEnvelope` digests (`recipientCommitmentHex`, never plaintext emails).
- **`OPAQUE` collaborative presence:** Connect co-editors of a shared dining guide to `ws://127.0.0.1:8085/edge/realtime/ws?room=nyc-halal-guide&memberId=alice-foodie` — explicitly tagged `{ ephemeral: true, verifiable: false, trustTier: "OPAQUE" }` so transient cursors never contend with `CowArt` or get confused with verified ledger state.

---

## 8. Monetize Paid Guides & Supper Clubs (93% Creator Payout)

Unlock creator revenue without becoming a custodial payment intermediary. Before a diner confirms checkout, `previewSupperClubBooking` renders **What the System Guarantees** vs. **What You Are Choosing** (`IntentPreview`), then `bookSupperClub` dispatches the Lease + Stripe Connect **93% host / 4% shared risk pool / 3% app fee** split:

```typescript
// actions/bookSupperClub.ts
import { bookSupperClub, previewSupperClubBooking } from '@/lib/dining';

export async function checkoutSupperClub(params: {
  clubId: number;
  seats: number;
  pricePerSeatCents: number;
  menuCommitmentHash: string;
}) {
  // 1. Show exact pre-checkout breakdown to the diner
  const preview = previewSupperClubBooking({
    clubId: params.clubId,
    seats: params.seats,
    pricePerSeatCents: params.pricePerSeatCents,
    preConditionEvidenceHash: params.menuCommitmentHash,
    protocolSaasFeeBps: 300, // 3% app fee (enforced <= 5% ceiling)
    riskPoolFeeBps: 400,     // 4% shared cancellation/dispute pool
    settleImmediately: false,
  });

  // 2. Book seats and dispatch the 93/4/3 Stripe Connect split
  const booking = await bookSupperClub({
    clubId: params.clubId,
    seats: params.seats,
    pricePerSeatCents: params.pricePerSeatCents,
    preConditionEvidenceHash: params.menuCommitmentHash,
    intentHash: preview.leasePreview.intentHash,
    splitIntentHash: preview.splitPreview.intentHash,
  });

  return { preview, booking };
}
```

### Fee Distribution Breakdown

$$
\text{Gross Booking Revenue} = 100\%
$$

- **93% $\rightarrow$ Host Chef / Tastemaker:** Direct payout with exact integer rounding in the creator's favor.
- **4% $\rightarrow$ Shared Protection Pool (`riskpool`):** Covers verified kitchen emergencies or event claims (`claims`).
- **3% $\rightarrow$ Your App:** Sustainable platform revenue (hard-capped at `<= 5%`) without ad-driven ranking distortion.

---

## 9. Diner-Friendly No-Show & Cancellation Guard

Most booking apps pocket cancellation penalties as pure margin. Muabase enforces two simple rules on late cancellations:

1. **Reimburse real prep costs:** Confirmed perishable food prep (e.g., \$35 for prepped ingredients, agreed by the diner or verified via peer triage) goes straight to the chef.
2. **Route punitive penalties to charity:** Any extra no-show deterrent (e.g., \$15) routes 100% to a designated food-rescue charity sink (`"charity"`), so neither your platform nor the host profits from misfortune:

```typescript
// actions/cancelBooking.ts
import { centsToQuantity } from '@muabase/headless-sdk';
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

## 10. Optional Audience Terminology Switcher

Serving both mainstream diners and ethical-finance communities? Switch presentation labels client-side without changing a single API call:

```tsx
// components/LocaleToggle.tsx
'use client';

import React, { useState } from 'react';
import { client } from '@/lib/dining';

export function LocaleToggle() {
  const [locale, setLocale] = useState<'institutional' | 'muamalat'>('institutional');

  const toggle = () => {
    const next = locale === 'institutional' ? 'muamalat' : 'institutional';
    setLocale(next);
    client.locale = next;
  };

  return (
    <button
      onClick={toggle}
      className="px-3 py-1 text-xs font-medium rounded-lg bg-zinc-800 text-zinc-200 hover:bg-zinc-700 transition"
    >
      {client.translateTerm('evals', locale)} ({locale})
    </button>
  );
}
```

---

## Next Steps

- Explore the [P2P Rental Blueprint](fashion-guild.md), [Cooperative Blueprint](mizanvest.md), or [Amanah Full-Reserve Cooperative Blueprint](amanah-cooperative.md).
- Read the complete protocol specification in `doc/MUABASE_SPEC.md` and architectural trade-offs in `OPINIONS.md`.
