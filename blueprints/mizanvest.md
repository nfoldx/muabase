# Reference App: Real-Asset Cooperative & Zero-Fee Invoice Netting

> **Zero-Middleware Architecture.** You do not need fund-accounting cron jobs, bespoke SQL escrow ledgers, or 2.9% B2B payment processors to run a fractional real-estate or community solar cooperative. `@muabase/headless-sdk` connects your app directly to Muabase's deterministic Wasm state machine with segregated custody, locked member principal, `u128` fixed-point yield streams, 24-hour Right of First Refusal (ROFR), and zero-fee supplier invoice netting.

---

## 1. Why Run a Real-Asset Cooperative on Muabase

Traditional co-op and fractional asset platforms struggle with opaque spreadsheets, commingled operating bank accounts, and expensive inter-vendor settlement:

| Cooperative Pain Point | How Muabase Solves It Deterministically |
| :--- | :--- |
| **Commingled bank accounts & silent dilution** | Member deposits sit in full-reserve **`custody`** compartments with on-chain proof-of-reserve attestations (`verified_reserve >= total_liabilities`) |
| **Principal accidentally spent as operating yield** | **`auth-delg`** locks endowment/pool principal so cash can flow into approved real assets and yield streams, never into arbitrary admin payouts |
| **Floating-point rounding drift in payout runs** | **`yields`** computes continuous half-life vesting strictly in **`u128` fixed-point integers** (zero `f64` rounding discrepancies) |
| **Outside speculators front-running co-op exits** | **`tokens`** enforces a **24-hour co-owner ROFR priority window** (`priorityWindowSec = 86_400`) and a minimum **51% tangible floor** |
| **2–3% card/wire fees between co-op vendors** | **`netting`** cancels reciprocal B2B invoices between contractors and suppliers at **zero protocol fee** |

**Canonical Protocol Services Used:** `tokens`, `yields`, `auth-delg`, `netting`, `custody`, `creds`.

---

## 2. 30-Second Quickstart (Zero-Config Scaffold)

Scaffold a complete fractional cooperative project with CLI scripts, React tables, and invariant tests:

```bash
npx @muabase/cli init my-coop --template coop
cd my-coop
npx @muabase/cli dev
```

Or install `@muabase/headless-sdk` in your web app:

```bash
npm install @muabase/headless-sdk
```

```ts
// lib/coop.ts — thin app helper over yields & treasury smoothing primitives
import {
  centsToQuantity,
  computeYieldSmoothingBand,
  createMuabaseClient,
} from '@muabase/headless-sdk';

export const client = createMuabaseClient({
  endpoint: process.env.NEXT_PUBLIC_PSIBASE_RPC_URL || 'http://localhost:8080',
  account: 'zayd-member',
  locale: 'institutional',
  transport: 'gateway',
});

export async function executeStabilizedDistribution(params: {
  streamNftId: number;
  grossRevenueCents: number;
  operatingExpensesCents: number;
  portfolioValuationCents: number;
  reserveBalanceCents: number;
}) {
  const band = computeYieldSmoothingBand({
    grossRevenueCents: params.grossRevenueCents,
    operatingExpensesCents: params.operatingExpensesCents,
    portfolioValuationCents: params.portfolioValuationCents,
    reserveBalanceCents: params.reserveBalanceCents,
    targetYieldMinBps: 450, // 4.50% annual distribution floor target
    targetYieldMaxBps: 650, // 6.50% capped distribution band; excess retains as reserve buffer
  });
  if (band.distributableCents > 0) {
    await client.yields.deposit({
      nftId: params.streamNftId,
      amount: centsToQuantity(band.distributableCents),
    });
  }
  return band;
}
```

---

## 3. Member Onboarding: Keep OAuth Login & Sponsor Gas

Cooperative investors and property managers can sign in with Google or Apple, upgrade transparently to a device **WebAuthn passkey** without storing emails on-chain, and approve deposits or yield claims with **zero gas friction**:

```ts
import { OIDC_ISSUERS, migrateOAuthAccount } from '@muabase/headless-sdk/auth';
import { client } from './lib/coop';

await migrateOAuthAccount(client, {
  provider: 'google',
  idToken: googleIdToken,
  validation: { expectedIssuer: OIDC_ISSUERS.google, expectedAudience: GOOGLE_CLIENT_ID },
  appSalt: import.meta.env.VITE_APP_SALT,
  account: 'zayd-member',
  recoveryAccount: 'zayd-recovery',
  passkey: webAuthnCredential,
  allowedServices: ['tokens', 'custody', 'yields', 'netting', 'auth-delg'],
  badgeDomain: 'coop-member',
});

await client.creds.enableGaslessActions({
  requiredDomainBadge: 'coop-member',
  allowVoucherOnboarding: true,
  allowedActions: [
    'custody::deposit',
    'yields::claim',
    'netting::registerInvoice',
    'netting::executeBilateralNetting',
  ],
  dailyActionsPerUser: 15,
  maxDailySponsoredUsers: 1000,
  totalSponsoredDays: 180,
});
```

---

## 4. Cooperative Lifecycle: Pool, Principal Lock, Smoothed Yield & Netting

### Step A — Launch a Tangible-Backed Co-Op Pool with Locked Principal

First, attest physical property or solar equipment backing (`>= 5100` bps) and lock the pool account's principal policy in `auth-delg` before accepting member capital:

```ts
import { fingerprintArtifact } from '@muabase/headless-sdk';
import { client } from './lib/coop';

const legalWrapperHash = await fingerprintArtifact('Sharikah Co-Op Operating Charter #201');
const appraiserAttestationHash = await fingerprintArtifact({
  parcelId: 'SOLAR-ARRAY-WEST-04',
  appraisedUsdCents: 400_000_000, // $4,000,000 valuation
  tangibleRatioBps: 10_000,
});

await client.tokens.configureAssetPool({
  tokenId: 201,
  legalWrapperHash,
  appraiserAccount: 'rwa-appraiser-1',
  appraiserAttestationHash,
  tangibleRatioBps: 10_000,
  maxHolders: 500,
  requiredDomainBadge: 'coop-member',
  priorityWindowSec: 86_400, // 24-hour ROFR window among existing members
  custodianAccount: 'amanah-custodian',
  custodianFeeBps: 50,
  charitySinkAccount: 'charity',
});

// Lock principal preservation rules in auth-delg (renders IntentPreview first)
const policyPreview = client.authDelg.previewSetEndowmentPolicy({
  account: 'coop-treasury',
  yieldAccount: 'coop-yield-stream',
  approvedInvestments: ['solar-spv-1', 'tangible-escrow-2'],
});
await client.authDelg.setEndowmentPolicy({
  account: 'coop-treasury',
  yieldAccount: 'coop-yield-stream',
  approvedInvestments: ['solar-spv-1', 'tangible-escrow-2'],
  intentHash: policyPreview.intentHash,
});
```

Members review a clear `IntentPreview` (`muabase.intent.v1`) before moving funds into segregated custody:

```ts
const preview = client.custody.previewDeposit({
  custodian: 'amanah-custodian',
  compartment: 'WADIAH_DEPOSIT',
  assetId: 1,
  amount: 2_500_000, // $25,000 in exact integer cents
  depositor: 'zayd-member',
});
// preview.systemGuarantees -> full-reserve segregation, unilateral exit preserved even if custodian pauses deposits
const deposit = await client.custody.deposit({
  custodian: 'amanah-custodian',
  compartment: 'WADIAH_DEPOSIT',
  assetId: 1,
  amount: 2_500_000,
  intentHash: preview.intentHash,
});
```

### Step B — Deterministic Yield Smoothing & Continuous `u128` Vesting Streams

Cash distributions follow exact integer math across net revenue $R - E$, bounded yield smoothing between $\text{TargetMin}$ and $\text{TargetMax}$, and continuous half-life vesting streams in `yields` (zero floating-point `f64` math):

$$
\text{NetRevenue} = \max(0,\; R - E)
$$

$$
\text{Distributable} = \text{clamp}\!\left(\text{NetRevenue},\; \frac{V \cdot \text{TargetMin}}{10000},\; \frac{V \cdot \text{TargetMax}}{10000}\right)
$$

$$
\text{Vested}(t) = P \cdot \left(1 - 2^{-\frac{t}{H}}\right)
$$

Notice what happens automatically:

- Surplus quarters above $\text{TargetMax}$ hold buffer cash inside the cooperative reserve rather than over-distributing unsustainable dividends.
- Thin quarters below $\text{TargetMin}$ draw down reserve liquidity cleanly while keeping underlying property principal untouched.
- Once deposited into a `yields` stream NFT, `Stream::vested_at` computes $\text{Vested}(t)$ via `muabase_core::compute_fixed_point_vested` in pure `u128` integer fixed-point arithmetic:

```ts
import { client, executeStabilizedDistribution } from './lib/coop';

// 1. Open a continuous 30-day half-life distribution stream in yields (returns streamNftId)
const streamNftId = await client.yields.create({
  tokenId: 1,
  halfLifeSeconds: 2_592_000, // 30 days
});

// 2. Compute smoothed distributable cents and stream them on-chain via yields::deposit
const distribution = await executeStabilizedDistribution({
  streamNftId,
  grossRevenueCents: 2_500_000,      // $25,000 rental/energy receipts
  operatingExpensesCents: 400_000,   // $4,000 maintenance
  portfolioValuationCents: 400_000_000,
  reserveBalanceCents: 5_000_000,
});

// 3. Stream holder claims vested cash anytime without waiting for monthly batch runs
await client.yields.claim({ nftId: streamNftId });
```

### Step C — Live Member Stream Dashboard (`useMuabaseTable`)

```ts
import { useMuabaseTable, type MuabaseClient } from '@muabase/headless-sdk';

export function MemberYieldStreams({ client }: { client: MuabaseClient }) {
  const { data: streams, loading } = useMuabaseTable({
    client,
    service: 'yields',
    table: 'streams',
    query: `{
      streams(first: 20) {
        nodes {
          nftId
          tokenId
          halfLifeSeconds
          deposited
          claimed
          claimable
          lastDepositTimestamp
        }
      }
    }`,
  });

  return { streams, loading };
}
```

### Step D — Clear Bilateral B2B Vendor Invoices at Zero Fee

When your solar installer owes the co-op maintenance fees while the co-op owes hardware invoices, register both commercial invoices and cancel the overlapping balance without moving cash or paying wire fees:

```ts
import { centsToQuantity, fingerprintArtifact } from '@muabase/headless-sdk';
import { client } from './lib/coop';

const inv1 = await client.netting.registerInvoice({
  debtor: 'coop-treasury',
  tokenId: 1,
  grossAmount: centsToQuantity(1_200_000), // $12,000
  dueDateSec: Math.floor(Date.now() / 1000) + 30 * 86_400,
  invoiceHash: await fingerprintArtifact('INV-SOLAR-2026-881'),
});

const inv2 = await client.netting.registerInvoice({
  debtor: 'maintenance-co',
  tokenId: 1,
  grossAmount: centsToQuantity(1_200_000),
  dueDateSec: Math.floor(Date.now() / 1000) + 30 * 86_400,
  invoiceHash: await fingerprintArtifact('INV-MAINT-2026-109'),
});

// Cancels reciprocal obligations atomically in netting (zero netting surcharge)
await client.netting.executeBilateralNetting({ invoice1Id: inv1, invoice2Id: inv2 });
```

---

## 5. Dual-Locale Presentation Toggle

Present the exact same verified co-op state under institutional fund labels or Fiqh al-Mu‘amalat terminology in one call:

| Co-Op Concept | Institutional Locale (`locale: 'institutional'`) | Muamalat Locale (`locale: 'muamalat'`) | Canonical Key |
| :--- | :--- | :--- | :--- |
| Segregated reserve protection | **Full-Reserve Segregated Custody** | ***Wadi‘ah Yad Amanah & Bayt al-Mal*** | `amanah_custody` |
| Protected property corpus | **Trust Principal Preservation Lock** | ***Hifz Asl al-Waqf*** | `principal_lock` |
| Physical asset threshold | **Tangible Asset Backing Floor (>= 51%)** | ***Nisbat al-‘Ayn al-Haqiqiyyah*** | `tangible_floor` |
| Insider share preemption | **Co-Owner Right of First Refusal** | ***Haqq al-Shuf‘ah*** | `priority_window` |
| Contractor invoice cancelation | **Multilateral Invoice Netting** | ***Muqassah*** | `netting` |
