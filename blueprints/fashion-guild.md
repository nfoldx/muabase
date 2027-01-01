# Build a Better P2P Rental Marketplace — Own Your Community, Keep 93%, Skip the Backend

> **If you're a top lender or renter who knows you can build a better marketplace than extractive 20–30% rental apps, this blueprint is for you.**  
> You bring your taste, your closet community, and a great frontend UI/UX. **Muabase** gives you the entire financial, dispute, and real-time backend out of the box—so you never hire a backend team, never write a Postgres migration or Stripe webhook server, and can **mathematically prove** to every lender and renter who switches that you will never rug-pull them on fees.

---

## 1. Why Passionate Lenders Outcompete Both Extractive Apps *and* Direct Venmo/Zelle

Top lenders do all the real work on P2P fashion and luxury rental apps: curating coveted pieces, steaming, shipping on time, building repeat renters, and taking on wear-and-tear risk. Legacy platforms extract **20% from the lender** and tack another **10–15% in "service" and "protection" fees onto the renter**—which is why repeat renters naturally follow top lenders on Instagram and start DMing + Venmo/Zelle-ing them directly off-app.

**The trap:** Direct Venmo/Zelle saves on fees, but it is fragile, manual, and unscalable—zero damage protection, exposed personal handles, 10 back-and-forth DMs per booking, and awkward text fights if a $600 dress comes back stained or late. **Muabase lets you keep direct-booking economics while delivering a safer, 1-tap boutique experience that scales into a full multi-lender platform.**

### The Real Dollar Math (Why Lenders & Renters Switch Immediately)

| Metric | Legacy Extractive App (~20% Lender + ~10–15% Renter) | IG DM + Venmo / Zelle | Your Platform on Muabase (`93% / 4% / 3%`) |
| :--- | :--- | :--- | :--- |
| **On a $100 weekend rental** | Renter pays **$110–115** · Lender nets **$80** · Platform takes **$30+** | Renter pays **$100** · Lender nets **$100** · **$0 protection** | Renter pays **$100** · Lender nets **$93** · **$4** Mutual Damage Pool · **$3** Platform Ops *(or **$0 ops / 96% net** on your own closet)* |
| **Power lender ($5,000/mo gross)** | Nets **$4,000/mo** ($48,000/yr) — **$12,000+/yr lost to take rates** | Manual DM chaos; 1 ruined designer gown wipes out months of profit | Nets **$4,650/mo** ($55,800/yr) — **+$7,800/yr extra take-home** with automated booking & coverage |
| **Booking UX** | Full app | 10 back-and-forth DMs, manual calendar, swapping payment handles | **1-tap checkout** via link-in-bio / DM link (Apple/Google/magic-link + Face ID / Passkey, live availability) |
| **Damage reserve** | Black-box "protection fee" kept as platform profit | **Zero recourse** (Venmo/Zelle ban rental disputes; stained dress = awkward friend-drama) | **4% member-owned `riskpool`** — pays verified repairs via 2-of-3 peer triage, and unused surplus can rebate back to members |
| **Late returns** | Punitive platform fees | Awkward chasing over text | Proven direct loss reimbursed; punitive surcharge routes **100% to `"charity"`** so nobody profits from distress |
| **Fee-creep guarantee** | *"Trust us, we won't raise fees"* (until investors demand it) | N/A | **Hard-capped at 5% max (`<= 500 bps`) in Wasm** — physically impossible to silently hike |

### Harvest the Algorithm, Don't Fight It (3-Phase Go-to-Market Ladder)

You do **not** need to beat an incumbent app's discovery algorithm on Day 1:

1. **Phase 1 — Upgrade Your IG DMs (Day 1, Solo Closet):** Keep listing on incumbent apps for first-time discovery. Whenever a repeat renter follows you on Instagram and asks to book directly, send your Muabase checkout link instead of a Venmo/Zelle handle (*"Same direct price—no 30% app markup—plus instant calendar booking, 1-tap Apple/Passkey checkout, and built-in spill/damage coverage"*). Set `protocolSaasFeeBps: 0` on your own closet if you want **0% platform fee** and only the 4% damage pool.
2. **Phase 2 — Lock In Repeat Renters with Perks Venmo/Zelle Can't Match (Month 1):**
   - **VIP Repeat-Renter Badges (`creds`):** Issue Circle-governed domain badges (e.g., *Founding Closet Member*) to your trusted IG regulars for priority drops and zero re-vetting—with zero PII on-chain and no creepy public numeric scores.
   - **Rent-to-Own (`lease` with `isProgressiveBuyout`):** When a regular falls in love with a piece after renting it twice, her past rental payments automatically credit toward buying it out.
   - **Co-Owned Designer Vaults (`tokens`):** Let loyal repeat renters or fellow lenders co-invest in high-demand designer bags/dresses (backed by verified physical assets `>= 51%` / `>= 5100 bps` and 24-hour member buyout priority / ROFR) and share the rental yield.
3. **Phase 3 — Pool Top Local Lenders Into a Guild (Month 2+):** Recruit 5–10 other power lenders in your city who are *already* doing IG + Venmo/Zelle in their DMs. Your pitch is mathematically verifiable, not a promise: *"Keep 93%, share our 4% mutual damage pool, and the 5% max fee ceiling is hard-coded in Wasm so I can never rug-pull you."* Once 10 top closets share one catalog and `riskpool`, repeat renters get **multi-closet selection + direct pricing + real protection**—and stop opening the incumbent app altogether.

### Four Ways Muabase Takes a Lender's Business to the Next Level

1. **Unbeatable Trust with Founding Lenders & Renters ("Anti-Rug" Guarantee):**  
   When you invite favorite lenders and repeat renters to switch, their #1 fear is *"What if this new app raises fees once we move over?"* Because the **93% / 4% / 3%** split and **5% (`<= 500 bps`) ceiling** are enforced inside deterministic Wasm transitions—and every checkout shows an exact-cent [`IntentPreview`](#3-single-signature-atomic-checkout--headless-react-hook) before a single tap—your fairness is **provable**, not a marketing slogan.
2. **Damage Protection That Actually Protects Your Closet (Zero Friend-Drama):**  
   No more waiting weeks for faceless support tickets or arguing with a repeat renter over text. Pre- and post-rental photos are timestamped with tamper-proof SHA-256 commitments (`staged-tx`), disputes are decided by **3 neutral, badged peers from your community** (`claims`), verified repair costs pay out from the **4% mutual damage pool** (`riskpool`), and punitive late fees route **100% to `"charity"`** so nobody profits from distress.
3. **Scale Beyond Your Personal Closet (Co-Owned Vaults & Lease-to-Own Built In):**  
   Ready to grow from a personal closet into a full rental brand? Muabase ships **fractional co-owned luxury vaults** (`tokens`, with 24-hour co-owner Right of First Refusal) and **progressive lease-to-own** (`lease` with `isProgressiveBuyout`) out of the box—zero custom financial code required.
4. **Ship a Luxury-Grade Consumer UI in Weeks (Zero Backend Drag):**  
   Skip raising $500k for backend engineers. Your renters sign in with Apple/Google/magic-link (zero crypto wallets, zero seed phrases, zero popups while browsing) and confirm bookings with **one Face ID / Passkey tap**. You (and your AI coding agents) obsess 100% over the brand, editorial lookbook, sizing/fit UX, and community—while **Muabase Cloud** + **built-in Stripe & photo handling (`mua-edge`)** run your live database, R2 photo presigning, and Stripe/courier webhooks.

### Clean Division of Ownership (You Own the Brand & UX; Muabase Runs the Engine)

| Layer | Who Owns It | How It Connects |
| :--- | :--- | :--- |
| **UI/UX, Brand, Discovery, Fit & Community** | **You (Frontend + AI Agents)** | React / Next.js / Expo using `@muabase/sdk` (`useMuabaseSql`, `useMuabaseTable`, headless `useIntentAction`) |
| **Real-World Fiat & Logistics (Stripe Connect, Couriers, Shipping Labels)** | **You (External Accounts)** | Stripe Connect & courier webhooks post directly to `mua-edge` (`/edge/webhooks/inbound/:provider`), which verifies signatures & emits `ATTESTED` settlement proofs |
| **Provable 93/4/3 Ledger, Damage Pool, Peer Triage, Live SQL & Cloud Hosting** | **Muabase Cloud (`muanode` + `mua-edge`)** | Managed anchored node, gasless user sponsorship (`creds`), verified R2/S3 presigning (`/edge/presign`), PR preview branches (`muabase cloud preview`), and 1-command `export-snapshot` exit anytime |

**Canonical Protocol Services Used:** `tokens`, `lease`, `payrails`, `riskpool`, `claims`, `staged-tx`, `creds`, `custody`.

---

> **Part 2: Technical Implementation (Hand This to Your Developer or AI Coding Agent)**  
> Everything below is the copy-paste backend, checkout hook, webhook setup, and AI-agent prompt guide. As a founder, you never need to write or maintain any of it yourself.

```mermaid
sequenceDiagram
    autonumber
    actor Lender as Lender (Closet / Asset Owner)
    actor Borrower as Borrower (Renter)
    participant Client as Frontend (@muabase/sdk + useIntentAction)
    participant Node as Muabase Cloud (muanode Wasm DB)
    participant Edge as mua-edge (Presign + Inbound Webhooks)
    participant Stripe as Stripe Connect / Courier

    Lender->>Edge: POST /edge/presign (listing & condition photos)
    Edge-->>Client: Presigned R2/S3 PUT URL (SHA-256 bound)
    Lender->>Node: client.tokens.configureAssetPool(tangibleRatioBps >= 5100)
    Node-->>Client: Asset Pool Registered (#1042)

    Borrower->>Client: Tap "Book & Pay" (4 Days, $180.00 Gross)
    Client->>Client: previewIntentBundle([leasePreview, splitPreview]) -> 1 unified receipt
    Borrower->>Client: Confirm 1 Face ID / Passkey Tap (bundleIntentHash)
    Client->>Node: client.transactBatch([lease::createLease, payrails::generateSplitIntent])
    Stripe->>Edge: POST /edge/webhooks/inbound/stripe-connect (Stripe-Signature)
    Edge-->>Node: Verified ATTESTED settlementProofHash -> payrails::confirmSettlement
    Node-->>Client: Live useMuabaseSql / useMuabaseTable update (Lease Active)

    Borrower->>Node: client.lease.confirmCleanReturn(postConditionEvidenceHash)
    alt Clean Return
        Node-->>Lender: Clean Return Receipt & 93% Payout Confirmed
    else Damaged or Late
        Lender->>Node: client.claims.submitTriageCase(evidenceDigests, capAmount)
        Note over Node: 2-of-3 Badged Peer Triage (claims) + Risk Pool Payout (riskpool)
        Node-->>Lender: Repair Reimbursed; Late Penalty -> charity
    end
```

---

## 2. 30-Second Quickstart & 1-Command Cloud Connection

Install the CLI once (`mua` and `muabase` are both installed as global commands):

```bash
npm i -g @muabase/cli
```

### Local Sandbox (Zero-Config Scaffold)

```bash
mua init my-rental-app --template rental
cd my-rental-app
npm run db   # runs: mua dev --mode dev --port 8080 --edge-port 8085
```

### Connect Your Frontend Repo to Hosted Muabase Cloud (Zero Infra Setup)

Once your backend co-pilot provisions the deployment (`mua cloud provision`), pull your frontend `.env.local` in one command—or spin up an isolated VeriTrie backend branch for any frontend PR:

```bash
# 1. Generate ready-to-paste frontend env vars (supports --framework vite|nextjs|expo|raw)
mua cloud env . --framework nextjs --out .env.local

# 2. Spin up an isolated VeriTrie backend branch for a frontend UI pull request
mua cloud preview pr-42-checkout . --pr 42 --dry-run
mua cloud env . --framework nextjs --branch pr-42-checkout --out .env.preview

# 3. Inspect schema diffs & export a cryptographically verified snapshot anytime (zero lock-in)
mua schema-diff ./abi-v1.json ./abi-v2.json
mua cloud export-snapshot . --out ./exit-bundle.json --dry-run
```

---

## 3. Single-Signature Atomic Checkout + Headless React Hook

Checkout feels like Apple Pay—**one clear breakdown, one biometric tap, zero hidden fees**. Use `previewIntentBundle` + `client.transactBatch` so `lease::createLease` and `payrails::generateSplitIntent` commit under a **single `bundleIntentHash`** (with step 2 automatically reading `leaseId` from step 1's result—never hardcoding IDs).

```ts
// lib/rental.ts — thin app module over @muabase/sdk horizontal primitives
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
  account: 'maya',
  locale: 'institutional',
  transport: 'gateway',
});

export interface CheckoutInput {
  lessor: string;
  tokenId: number;
  durationDays: number;
  dailyRateCents: number;
  preConditionEvidenceHash: string;
  protocolSaasFeeBps?: number; // <= 500 bps hard cap
  riskPoolFeeBps?: number;     // 400 bps = 4% mutual damage reserve
  settleImmediately?: boolean;
}

/**
 * Builds ONE unified IntentBundlePreview for both the lease and the 93/4/3 split,
 * plus exact-integer formatted USD flow lines for your checkout UI.
 */
export function buildRentalCheckoutBundle(input: CheckoutInput) {
  const saasBps = input.protocolSaasFeeBps ?? 300;
  const riskBps = input.riskPoolFeeBps ?? 400;
  const grossAmountCents = input.durationDays * input.dailyRateCents;
  const splits = computeGovernedCommercialSplitCents(grossAmountCents, saasBps, riskBps);

  const leasePreview = client.lease.previewCreateLease({
    lessor: input.lessor,
    tokenId: input.tokenId,
    durationSec: input.durationDays * 86_400,
    grossPayment: centsToQuantity(grossAmountCents),
    paymentTokenId: 1,
    preConditionEvidenceHash: input.preConditionEvidenceHash,
    protocolSaasFeeBps: saasBps,
    riskPoolFeeBps: riskBps,
    custodianAccount: 'escrow-vault',
    custodianFeeBps: 0,
    charitySinkAccount: 'charity',
    settleImmediately: input.settleImmediately ?? false,
  });

  const splitPreview = client.payrails.previewSplitIntent({
    leaseId: 1, // bound dynamically from step 0 during transactBatch execution
    railType: 'stripe_connect',
    grossAmountCents,
    lenderAccount: input.lessor,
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
    // e.g. [{ to: 'maya', formattedAmount: '$167.40' }, { to: 'riskpool', formattedAmount: '$7.20' }, { to: 'payrails', formattedAmount: '$5.40' }]
  };
}

/**
 * Executes lease creation + split intent under ONE verified bundleIntentHash.
 */
export async function executeRentalCheckout(
  input: CheckoutInput,
  bundleIntentHash: string,
) {
  const saasBps = input.protocolSaasFeeBps ?? 300;
  const riskBps = input.riskPoolFeeBps ?? 400;
  const grossAmountCents = input.durationDays * input.dailyRateCents;

  return client.transactBatch(
    [
      {
        service: 'lease',
        method: 'createLease',
        args: {
          lessor: input.lessor,
          token_id: input.tokenId,
          duration_sec: input.durationDays * 86_400,
          gross_payment: centsToQuantity(grossAmountCents),
          payment_token_id: 1,
          pre_condition_evidence_hash: input.preConditionEvidenceHash,
          protocol_saas_fee_bps: saasBps,
          risk_pool_fee_bps: riskBps,
          custodian_account: 'escrow-vault',
          custodian_fee_bps: 0,
          charity_sink_account: 'charity',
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
          lender_account: input.lessor,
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

### Headless React Hook (`useIntentAction`) — 100% Custom UI/UX Control

`useIntentAction` enforces deterministic `IntentPreview` review and optional Passkey step-up **without forcing any pre-built UI components or CSS**:

```tsx
import { useIntentAction } from '@muabase/sdk/react';
import { buildRentalCheckoutBundle, executeRentalCheckout, type CheckoutInput } from './lib/rental';

export function useRentalCheckout() {
  return useIntentAction<CheckoutInput, ReturnType<typeof buildRentalCheckoutBundle>['bundle'], any>({
    requiresStepUp: true, // Triggers Face ID / Passkey once on consequential checkout
    buildPreview: (input) => buildRentalCheckoutBundle(input).bundle,
    signStepUp: async (bundle) => {
      // Plug in navigator.credentials.get() using bundle.bundleIntentHash as challenge
      return `passkey-sig:${bundle.bundleIntentHash}`;
    },
    execute: (input, { intentHash }) => executeRentalCheckout(input, intentHash),
  });
}
// States: 'idle' -> 'awaiting_signature' -> 'submitting' -> 'confirmed' | 'error'
// Exposes: status, preview.systemGuarantees, preview.userChoices, formattedFlows, prepare(), confirm(), reset()
```

---

## 4. Seamless OAuth Sign-In, Verified Photos & Zero-Server Stripe Webhooks

### Keep Apple / Google / Magic-Link Login + Gasless Actions

Users browse, save closets, and draft listings with an **ephemeral session key** (zero popups), and only tap Face ID / Passkey when booking or settling:

```ts
import {
  OIDC_ISSUERS,
  createEphemeralSessionKey,
  deriveSessionOriginCommitment,
  migrateOAuthAccount,
} from '@muabase/sdk/auth';
import { uploadVerifiedBlob } from '@muabase/sdk/storage';
import { client } from './lib/rental';

// 1. Zero-popup ephemeral session key for low-stakes browsing, bookmarks & listing drafts
const originCommitment = await deriveSessionOriginCommitment({
  kind: 'magic-link',
  identifier: 'maya@example.com',
  appSalt: import.meta.env.VITE_MUABASE_APP_SALT,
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

// 2. Presign & upload listing / condition photos via mua-edge (SHA-256 bound, bucket secrets stay on edge)
const preConditionUpload = await uploadVerifiedBlob({
  presignedUrl: preConditionPresignedPutUrl, // obtained from POST ${EDGE_URL}/edge/presign
  data: preConditionPhotoBytes,
  contentType: 'image/jpeg',
});

// 3. Promote OAuth login to a synced WebAuthn Passkey (zero seed phrases, zero PII on-chain)
await migrateOAuthAccount(client, {
  provider: 'google',
  idToken: googleIdToken,
  validation: { expectedIssuer: OIDC_ISSUERS.google, expectedAudience: GOOGLE_CLIENT_ID },
  appSalt: import.meta.env.VITE_MUABASE_APP_SALT,
  account: 'maya',
  recoveryAccount: 'maya-backup',
  passkey: webAuthnCredential,
  allowedServices: ['tokens', 'lease', 'payrails', 'riskpool', 'claims', 'staged-tx'],
  badgeDomain: 'verified-lender',
});

// 4. Sponsor user actions so renters never touch gas tokens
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

### Zero-Server Stripe Connect & Courier Webhook Bridge (`mua-edge`)

You do **not** need an Express server to receive Stripe Connect or courier delivery webhooks. Register your Stripe webhook signing secret once on `mua-edge`, and point Stripe directly at `POST <EDGE_URL>/edge/webhooks/inbound/stripe-connect`:

```bash
# 1. Register Stripe Connect inbound webhook verification on mua-edge (supports stripe-v1 replay checks + hmac-sha256)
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

# 2. Query verified zero-PII ATTESTED settlement receipts (each includes a 32-byte settlementProofHash)
curl "${MUABASE_EDGE_URL}/edge/webhooks/inbound/receipts?provider=stripe-connect"
```

---

## 5. End-to-End Rental Lifecycle (Register, Rent, Live Dashboard, Return / Triage)

### Step A — Register a Verified Listing Pool with 24h Co-Owner ROFR

```ts
import { client, fingerprintArtifact } from './lib/rental';

const legalWrapperHash = await fingerprintArtifact('Closet Co-Op Charter v1 — Designer Gown #101');
const appraiserAttestationHash = await fingerprintArtifact({
  appraiser: 'appraiser-co',
  serialNumber: 'ATELIER-GOWN-101',
  appraisedUsdCents: 120_000,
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
  priorityWindowSec: 86_400, // 24-hour ROFR window
  custodianAccount: 'escrow-vault',
  custodianFeeBps: 0,
  charitySinkAccount: 'charity',
});
```

### Step B — Subscribe Live Lender & Renter Dashboards (`useMuabaseSql` / `useMuabaseTable`)

```ts
import { useMuabaseTable, type MuabaseClient } from '@muabase/sdk';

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

  // Auto-updates via muanode SSE / WebSocket when bookings or returns commit
  return { leases, loading };
}
```

### Step C — Clean Return vs. 3-Peer Damage Triage & Late-Fee Charity Sink

```ts
import { centsToQuantity } from '@muabase/sdk';
import { client, fingerprintArtifact } from './lib/rental';

// Happy path: clean return verified with post-condition photo hash
const cleanHash = await fingerprintArtifact('Returned on time — dry-cleaned & spotless');
await client.lease.confirmCleanReturn({
  leaseId: 1,
  postConditionEvidenceHash: cleanHash,
});

// Disputed damage + 1 day late: 3 neutral badged peers adjudicate actual repair cost
const postEvidenceHash = await fingerprintArtifact('Hem tear photo & tailor quote');
const { caseId } = await client.claims.submitTriageCase({
  namespace: 'atelier',
  evidenceDigests: [cleanHash, postEvidenceHash],
  conflictSet: ['maya', 'lena'],
  capAmount: centsToQuantity(8_500), // $85.00 actual repair cap
  requiredApprovals: 2,              // 2-of-3 quorum among badged arbitrators
});

// After 2-of-3 peers approve caseId: $85.00 reimburses repair, $25.00 late deterrent routes 100% to 'charity'
await client.lease.processLateReturn({
  leaseId: 1,
  actualCost: centsToQuantity(8_500),
  lateDeterrentPenalty: centsToQuantity(2_500),
  postConditionEvidenceHash: postEvidenceHash,
  triageCaseId: caseId,
  lesseeCoSigned: false,
});
```

---

## 6. Build Your Frontend with AI Coding Agents (Cursor / Claude / Antigravity)

You do not need to memorize Wasm service schemas or split math—Muabase ships a **zero-dependency MCP server (17 tools)** and JSON-first CLI so your AI coding agents can query live state, validate splits, preview intents, and scaffold UI components without hallucinating endpoints.

### 1-Command Agent Setup

```bash
# Auto-configure Muabase MCP server + skills for Cursor, Claude, Antigravity, VS Code, or Windsurf
mua setup --target all
mua doctor --json
```

### Copy-Paste Prompts for Your AI Frontend Agent

1. **Build the 1-Tap Checkout Sheet:**
   > *"Read `blueprints/fashion-guild.md` and use the Muabase MCP tools (`muabase_compute_split`, `muabase_preview_intent`) to build a mobile-first checkout drawer using `useIntentAction` from `@muabase/sdk/react` and `buildRentalCheckoutBundle`. Show the exact 93% lender / 4% protection pool / 3% platform breakdown from `formattedFlows`, separate 'What the System Guarantees' from 'What You Are Choosing', and confirm in 1 Face ID tap via `transactBatch`."*
2. **Build the Lender Closet & Earnings Dashboard:**
   > *"Use `useMuabaseTable` and `useMuabaseSql` from `@muabase/sdk` against the `lease` service (`leasesByLessor`) to build a real-time lender dashboard showing active rentals, upcoming returns, and exact-cent earnings (using `formatMinorUnitsUsd`, zero floats). Keep all listing photos on R2 via `uploadVerifiedBlob` and `/edge/presign`."*
3. **Spin Up a Backend Preview Branch for Your UI PR:**
   > *"Run `mua cloud preview pr-ui-redesign . --pr 12 --json` and `mua cloud env . --framework nextjs --branch pr-ui-redesign --out .env.local` so this UI branch runs against an isolated VeriTrie preview state."*

---

## Appendix: Optional Dual-Locale Presentation Toggle (Zero Backend Forking)

By default, your marketplace uses mainstream **Institutional / Marketplace** terminology (`locale: 'institutional'`). If you ever want to serve communities that prefer **Fiqh al-Mu‘amalat** terminology, your frontend can toggle labels without altering any Wasm calls, database columns, or service slugs:

```ts
import { translateTerm } from '@muabase/sdk';

const mode = userPrefersMuamalat ? 'muamalat' : 'institutional';
const leaseLabel = translateTerm('lease', mode);    // 'Fixed Lease / P2P Rental' vs 'Ijarah al-A‘yan wa al-Manafi‘'
const poolLabel = translateTerm('risk_pool', mode); // 'Mutual Risk Pool' vs 'Takaful (Tabarru‘ & Ta‘awun)'
```

| UI Concept | Institutional Locale (`locale: 'institutional'`) | Muamalat Locale (`locale: 'muamalat'`) | Canonical Key |
| :--- | :--- | :--- | :--- |
| Garment or equipment rental | **Fixed Lease / P2P Rental** | ***Ijarah al-A‘yan wa al-Manafi‘*** | `lease` |
| Shared damage reserve (4%) | **Mutual Risk Pool** | ***Takaful* (*Tabarru‘ & Ta‘awun*)** | `risk_pool` |
| Late deterrent sink (100%) | **Public Endowment Charity Sink (`"charity"`)** | ***Masraf al-Sadaqah*** | `charity_sink` |
| Verified physical backing (>= 51%) | **Tangible Asset Floor (>= 51%)** | ***Nisbat al-‘Ayn al-Haqiqiyyah*** | `tangible_floor` |
