# Reference App: Zero-Middleware P2P Rental Marketplace

> **Built for Frontend-First Founders & AI Agents.** You focus 100% on the brand, mobile/web UI/UX, and your community of lenders and renters—no Postgres migrations, no Express API, no custom escrow ledger, and no Stripe webhook server. Your React / Next.js / React Native frontend talks directly to hosted **Muabase Cloud** (`muanode` + `mua-edge`) via `@muabase/sdk`, where the **93% / 4% / 3% payout split**, **mutual damage reserve**, and **fair late-fee rules** are enforced deterministically in Wasm.

---

## 1. Why Lenders & Renters Switch (Provable Economics vs. Extractive Marketplaces)

Traditional P2P fashion and equipment rental marketplaces take **20–30%+** across lender commissions and renter "service/protection" fees—and quietly raise take rates once they lock in supply. On Muabase, your "less extractive" promise is **cryptographically enforced at the state transition**, not a revocable Terms of Service pledge:

| Pain Point on Extractive Marketplaces | What Muabase Enforces Out of the Box |
| :--- | :--- |
| **20–30%+ take rates** that creep upward after launch | **Hard-capped 93% lender / 4% mutual damage pool / 3% SaaS cap** (`<= 500 bps` ceiling enforced in Wasm before settlement) |
| **Arbitrary damage chargebacks & support tickets** | Timestamped **SHA-256 pre/post-condition photo commitments** (`staged-tx`) + **3-peer randomized damage triage** (`claims`) funded by the 4% member pool (`riskpool`) |
| **Punitive late-fee profiteering** | Proven repair/delay costs reimburse the lender cleanly; **100% of punitive late surcharges route to `"charity"`** so neither platform nor owner profits from distress |
| **Crypto/wallet friction or lock-in** | **Apple/Google/magic-link sign-in -> ephemeral session keys** (zero popups while browsing/favoriting) with **1-tap Face ID / Passkey step-up** only at checkout |
| **Backend & DevOps drag on a UI founder** | **`muabase cloud env`** hands you a live `.env.local` in 1 command, **`muabase cloud preview`** gives every frontend PR an isolated backend branch, and **`mua-edge`** verifies Stripe/courier webhooks + signs R2/S3 photo uploads with zero custom server code |

### Clean Division of Ownership (Frontend Founder vs. Muabase Infra)

| Layer | Who Owns It | How It Connects |
| :--- | :--- | :--- |
| **UI/UX, Brand, Discovery, Fit & Community** | **You (Frontend + AI Agents)** | React / Next.js / Expo using `@muabase/sdk` (`useMuabaseSql`, `useMuabaseTable`, headless `useIntentAction`) |
| **Real-World Fiat & Logistics (Stripe Connect, Couriers, Shipping Labels)** | **You (External Accounts)** | Stripe Connect & courier webhooks post directly to `mua-edge` (`/edge/webhooks/inbound/:provider`), which verifies signatures & emits `ATTESTED` settlement proofs |
| **Provable 93/4/3 Ledger, Damage Pool, Peer Triage, Live SQL & Cloud Hosting** | **Muabase Cloud (`muanode` + `mua-edge`)** | Managed anchored node, gasless user sponsorship (`creds`), verified R2/S3 presigning (`/edge/presign`), and 1-command `export-snapshot` exit anytime |

**Canonical Protocol Services Used:** `tokens`, `lease`, `payrails`, `riskpool`, `claims`, `staged-tx`, `creds`, `custody`.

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

### Local Sandbox (Zero-Config Scaffold)

```bash
npx @muabase/cli init my-rental-app --template rental
cd my-rental-app
npx @muabase/cli dev --mode dev --port 8080 --edge-port 8085
```

### Connect Your Frontend Repo to Hosted Muabase Cloud (Zero Infra Setup)

Once your backend co-pilot provisions the deployment (`muabase cloud provision`), pull your frontend `.env.local` in one command—or spin up an isolated VeriTrie backend branch for any frontend PR:

```bash
# 1. Generate ready-to-paste frontend env vars (supports --framework vite|nextjs|expo|raw)
npx @muabase/cli cloud env . --framework nextjs --out .env.local

# 2. Spin up an isolated VeriTrie backend branch for a frontend UI pull request
npx @muabase/cli cloud preview pr-42-checkout . --pr 42 --dry-run
npx @muabase/cli cloud env . --framework nextjs --branch pr-42-checkout --out .env.preview

# 3. Inspect schema diffs & export a cryptographically verified snapshot anytime (zero lock-in)
npx @muabase/cli schema-diff ./abi-v1.json ./abi-v2.json
npx @muabase/cli cloud export-snapshot . --out ./exit-bundle.json --dry-run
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
npx @muabase/cli setup --target all
npx @muabase/cli doctor --json
```

### Copy-Paste Prompts for Your AI Frontend Agent

1. **Build the 1-Tap Checkout Sheet:**
   > *"Read `blueprints/fashion-guild.md` and use the Muabase MCP tools (`muabase_compute_split`, `muabase_preview_intent`) to build a mobile-first checkout drawer using `useIntentAction` from `@muabase/sdk/react` and `buildRentalCheckoutBundle`. Show the exact 93% lender / 4% protection pool / 3% platform breakdown from `formattedFlows`, separate 'What the System Guarantees' from 'What You Are Choosing', and confirm in 1 Face ID tap via `transactBatch`."*
2. **Build the Lender Closet & Earnings Dashboard:**
   > *"Use `useMuabaseTable` and `useMuabaseSql` from `@muabase/sdk` against the `lease` service (`leasesByLessor`) to build a real-time lender dashboard showing active rentals, upcoming returns, and exact-cent earnings (using `formatMinorUnitsUsd`, zero floats). Keep all listing photos on R2 via `uploadVerifiedBlob` and `/edge/presign`."*
3. **Spin Up a Backend Preview Branch for Your UI PR:**
   > *"Run `npx @muabase/cli cloud preview pr-ui-redesign . --pr 12 --json` and `npx @muabase/cli cloud env . --framework nextjs --branch pr-ui-redesign --out .env.local` so this UI branch runs against an isolated VeriTrie preview state."*

---

## 7. Dual-Locale Presentation Toggle (Zero Backend Forking)

Your frontend can switch cleanly between **Institutional / Marketplace** terminology and **Fiqh al-Mu‘amalat** terminology without altering any Wasm calls, database columns, or service slugs:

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
