# Reference App: Principal-Protected Forecasting & Research Bounties

> **Zero-Middleware Architecture.** Prediction markets usually force participants into zero-sum gambling against a counterparty or lose regulator trust over custody risk. With `@muabase/headless-sdk`, you can launch positive-sum forecasting and R&D calibration pools where **100% of participant principal remains protected in segregated `custody`**, continuous `u128` yield streams fund merit-based research bounties, `evals` aggregates conviction over immutable **artifact hashes only** (never scoring humans), and independent **badged witnesses** resolve outcomes cleanly.

---

## 1. Why Principal-Protected Forecasting Beats Zero-Sum Betting

| Problem in Zero-Sum Prediction Apps | How Muabase Makes Forecasting Positive-Sum |
| :--- | :--- |
| **Winners paid by confiscating losers' principal** | **100% Principal Protection:** Deposits lock in full-reserve `custody`; only yield streams fund bounties and prizes |
| **Gamified social scores & toxic user leaderboards** | **Zero Human Ranking:** `evals` evaluates 32-byte artifact/hypothesis SHA-256 digests via Schulze Condorcet pairwise tallies |
| **Single admin oracle manipulating resolution** | **Dual-Witness Quorum Gate:** Requires `>= 2` independent Circle-badged witnesses (`oracle-witness`) before any bounty settles |
| **Treasury solvency opacity** | Continuous proof-of-reserve checks freeze fee draws if reserves drop while **keeping participant exits permanently open** |
| **Web3 onboarding walls & gas fatigue** | **OAuth-to-Passkey migration** + **gasless sponsored ballots** let domain researchers participate on day one |

**Canonical Protocol Services Used:** `evals`, `yields`, `staged-tx`, `auth-delg`, `creds`, `payrails`, `custody`.

---

## 2. 30-Second Quickstart (Zero-Config Scaffold)

Generate a runnable positive-sum forecasting starter project in one command:

```bash
npx @muabase/cli init my-forecasting --template forecasting
cd my-forecasting
npx @muabase/cli dev
```

Or install the Headless SDK directly into your frontend:

```bash
npm install @muabase/headless-sdk
```

```ts
// lib/forecasting.ts — thin app module built directly on core Muabase primitives
import {
  centsToQuantity,
  createMuabaseClient,
  fingerprintArtifact,
  type MuabaseClient,
} from '@muabase/headless-sdk';

export const client = createMuabaseClient({
  endpoint: process.env.NEXT_PUBLIC_PSIBASE_RPC_URL || 'http://localhost:8080',
  account: 'analyst-hana',
  locale: 'institutional',
  transport: 'gateway',
});

export function createForecastingRecipe(
  sdk: MuabaseClient,
  config: { namespace: string; requiredDomain?: string },
) {
  const domain = config.requiredDomain ?? 'forecaster';
  return {
    fingerprintOutcome: (input: {
      marketSlug: string;
      label: string;
      resolutionCriteria: string;
    }) => fingerprintArtifact({ kind: 'outcome', namespace: config.namespace, ...input }),

    openMarket: (input: { outcomeDigests: string[]; conflictAccounts?: string[] }) =>
      sdk.evals.createRankingRound({
        namespace: config.namespace,
        candidateDigests: input.outcomeDigests,
        conflictSet: input.conflictAccounts ?? [],
        requiredDomain: domain,
      }),

    lockPrincipalPosition: async (input: {
      custodian: string;
      assetId: number;
      principalCents: number;
      yieldContributionCents: number;
    }) => {
      const depositPreview = sdk.custody.previewDeposit({
        custodian: input.custodian,
        compartment: 'WADIAH_DEPOSIT',
        assetId: input.assetId,
        amount: input.principalCents,
      });
      await sdk.custody.deposit({
        custodian: input.custodian,
        compartment: 'WADIAH_DEPOSIT',
        assetId: input.assetId,
        amount: input.principalCents,
        intentHash: depositPreview.intentHash,
      });
      const yieldStreamNftId = await sdk.yields.create({
        halfLifeSeconds: 2_592_000,
        tokenId: input.assetId,
      });
      if (input.yieldContributionCents > 0) {
        await sdk.yields.deposit({
          nftId: yieldStreamNftId,
          amount: centsToQuantity(input.yieldContributionCents),
        });
      }
      return { depositPreview, yieldStreamNftId };
    },

    recordConvictionVote: (input: {
      roundId: number;
      preferredOutcomeDigest: string;
      alternativeOutcomeDigest: string;
      researchDigest: string;
    }) =>
      sdk.evals.recordPairwiseVote({
        roundId: input.roundId,
        winnerDigest: input.preferredOutcomeDigest,
        loserDigest: input.alternativeOutcomeDigest,
        evidenceDigest: input.researchDigest,
      }),

    finalizeMarketRanking: (roundId: number) => sdk.evals.finalizeRankingRound(roundId),

    proposeResolution: (input: {
      evidenceHash: string;
      conflictAccounts?: string[];
      witnessQuorum?: number;
    }) =>
      sdk.stagedTx.proposeEvidenceAttestation({
        namespace: config.namespace,
        subjectDigest: input.evidenceHash,
        requiredDomain: 'oracle-witness',
        witnessQuorum: input.witnessQuorum ?? 2,
        conflictSet: input.conflictAccounts ?? [],
      }),

    disburseResearchBounty: async (input: {
      attestationId: number;
      bountyId: number;
      recipientVault: string;
      payoutAmountCents: number;
      deliverableDigest: string;
    }) => {
      const preview = sdk.payrails.previewBountyPayoutSplit({
        attestationId: input.attestationId,
        namespace: config.namespace,
        bountyId: input.bountyId,
        railType: 'evm_safe',
        recipientVault: input.recipientVault,
        payoutAmountCents: input.payoutAmountCents,
        deliverableDigest: input.deliverableDigest,
        settlementTrack: 'EXTERNAL_ATTESTED',
      });
      return sdk.payrails.createBountyPayoutSplit({
        attestationId: input.attestationId,
        namespace: config.namespace,
        bountyId: input.bountyId,
        railType: 'evm_safe',
        recipientVault: input.recipientVault,
        payoutAmountCents: input.payoutAmountCents,
        deliverableDigest: input.deliverableDigest,
        settlementTrack: 'EXTERNAL_ATTESTED',
        intentHash: preview.intentHash,
      });
    },
  };
}

export const forecast = createForecastingRecipe(client, {
  namespace: 'climate-2027',
  requiredDomain: 'forecaster',
});
```

---

## 3. Analyst Onboarding: OAuth-to-Passkey & Sponsored Ballots

Verify researchers through Google or GitHub OAuth, mint an off-chain identity commitment paired with a **WebAuthn passkey** (`auth-delg`) and `"forecaster"` badge (`creds`), and sponsor ballot submissions so analysts never hold gas tokens:

```ts
import { OIDC_ISSUERS, migrateOAuthAccount } from '@muabase/headless-sdk/auth';
import { client } from './lib/forecasting';

await migrateOAuthAccount(client, {
  provider: 'google',
  idToken: googleIdToken,
  validation: { expectedIssuer: OIDC_ISSUERS.google, expectedAudience: GOOGLE_CLIENT_ID },
  appSalt: import.meta.env.VITE_APP_SALT,
  account: 'analyst-hana',
  recoveryAccount: 'hana-recovery',
  passkey: webAuthnCredential,
  allowedServices: ['evals', 'yields', 'custody', 'staged-tx', 'payrails'],
  badgeDomain: 'forecaster',
});

await client.creds.enableGaslessActions({
  requiredDomainBadge: 'forecaster',
  allowVoucherOnboarding: true,
  allowedActions: [
    'custody::deposit',
    'custody::withdraw',
    'evals::recordPairwiseVote',
    'yields::claim',
  ],
  dailyActionsPerUser: 25,
  maxDailySponsoredUsers: 2000,
  totalSponsoredDays: 120,
});
```

---

## 4. End-to-End Forecasting Workflow

### Mathematical Conservation & Condorcet Calibration

Only continuous yield $y(t)$ generated during the forecasting epoch funds the bounty pool $B$, while every participant retains 100% of their deposited principal $P$:

$$
B = \sum y(t), \qquad P = 100\% \text{ Preserved}, \qquad \sum \text{Payout} \le B
$$

Meanwhile, analyst preference comparisons across immutable outcome/thesis hashes $a$ and $b$ aggregate via deterministic Schulze Condorcet beatpaths inside `evals`:

$$
d(a, b) > d(b, a) \implies \text{Hypothesis } a \text{ ranks ahead of } b
$$

### Step A — Fingerprint Outcomes, Open a Round & Protect Principal

Commit candidate outcome memos as SHA-256 digests, open the `evals` round, preview the deposit (`IntentPreview`), lock protected principal into `custody`, and fund the bounty `yields` stream:

```ts
import { forecast } from './lib/forecasting';

const digestA = await forecast.fingerprintOutcome({
  marketSlug: 'grid-battery-cost-2027',
  label: 'Sub-$85/kWh LFP pack median by Q4 2027',
  resolutionCriteria: 'BloombergNEF Annual Battery Price Survey 2027',
});

const digestB = await forecast.fingerprintOutcome({
  marketSlug: 'grid-battery-cost-2027',
  label: 'Above $85/kWh LFP pack median by Q4 2027',
  resolutionCriteria: 'BloombergNEF Annual Battery Price Survey 2027',
});

const { roundId } = await forecast.openMarket({
  outcomeDigests: [digestA, digestB],
  conflictAccounts: ['oracle-chair'],
});

// Deposits $5,000 protected principal in WADIAH_DEPOSIT and opens yield stream
const position = await forecast.lockPrincipalPosition({
  custodian: 'amanah-custodian',
  assetId: 1,
  principalCents: 500_000, // $5,000.00 preserved 100% in WADIAH_DEPOSIT
  yieldContributionCents: 25_000, // $250.00 sponsored yield stream funding bounties
});
// position.depositPreview rendered IntentPreview before signing; position.yieldStreamNftId holds stream ID
```

### Step B — Cast Evidence-Backed Ballots & Subscribe Live Market Boards

Analysts submit pairwise preference ballots tied to their research memo SHA-256 digest (`recordConvictionVote`), compute deterministic Condorcet winners (`finalizeMarketRanking`), and subscribe your React UI to `evals`:

```ts
import { computeSha256Hex, useMuabaseTable, type MuabaseClient } from '@muabase/headless-sdk';
import { forecast } from './lib/forecasting';

await forecast.recordConvictionVote({
  roundId,
  preferredOutcomeDigest: digestA,
  alternativeOutcomeDigest: digestB,
  researchDigest: await computeSha256Hex('Cathode supply-curve regression memo v2'),
});

const receipt = await forecast.finalizeMarketRanking(roundId);
```

```ts
export function ForecastingBoard({ client }: { client: MuabaseClient }) {
  const { data: rounds, loading } = useMuabaseTable({
    client,
    service: 'evals',
    table: 'rankingRounds',
    query: `{
      rankingRounds(namespace: "climate-2027", first: 20) {
        nodes {
          roundId
          namespace
          owner
          candidateDigests
          requiredDomain
          finalized
        }
      }
    }`,
  });

  return { rounds, loading };
}
```

### Step C — Dual-Witness Resolution, *Ju‘alah* Bounty Payout & 100% Principal Exit

When real-world survey data publishes, independent accredited `"oracle-witness"` accounts attest the evidence digest (`>= 2` quorum in `staged-tx`) before releasing the bounty via `payrails` — and every forecaster withdraws 100% of their original deposit plus any unspent stream rewards:

```ts
const resolutionHash = await computeSha256Hex('BloombergNEF 2027 Verified Pack Survey PDF SHA-256');
const { attestationId } = await forecast.proposeResolution({
  evidenceHash: resolutionHash,
  conflictAccounts: ['sponsor-org'],
  witnessQuorum: 2,
});

// After >= 2 independent badged witnesses sign via `client.stagedTx.attestEvidence({ attestationId, ... })`:
await forecast.disburseResearchBounty({
  attestationId,
  bountyId: roundId,
  recipientVault: 'analyst-hana',
  payoutAmountCents: 15_000, // $150.00 Ju'alah prize paid purely from bounty yield
  deliverableDigest: receipt.receiptHash,
});

// Forecasters exit with 100% principal intact (zero zero-sum confiscation)
const exitPreview = client.custody.previewWithdraw({
  custodian: 'amanah-custodian',
  compartment: 'WADIAH_DEPOSIT',
  assetId: 1,
  amount: 500_000,
});
await client.custody.withdraw({
  custodian: 'amanah-custodian',
  compartment: 'WADIAH_DEPOSIT',
  assetId: 1,
  amount: 500_000,
  intentHash: exitPreview.intentHash,
});

if (position.yieldStreamNftId) {
  await client.yields.claim({ nftId: position.yieldStreamNftId });
}
```

---

## 5. Dual-Locale Presentation Toggle

Toggle smoothly between **Institutional Calibration** and **Fiqh al-Mu‘amalat** presentation terminology while running identical Wasm contracts:

| Forecasting Concept | Institutional Locale (`locale: 'institutional'`) | Muamalat Locale (`locale: 'muamalat'`) | Canonical Key |
| :--- | :--- | :--- | :--- |
| Full deposit return guarantee | **Trust Principal Preservation Lock** | ***Hifz Asl al-Waqf*** | `principal_lock` |
| Artifact-only preference engine | **Objective Bounty & Claim Ranking** | ***Ju‘alah Halaqa*** | `evals` |
| Independent outcome settlement | **Dual-Witness Evidentiary Gate** | ***Bayyinah* (Dual Proof / Attestation)** | `evidence_gate` |
| Yield-funded research prize | **Non-Custodial Multi-Chain Splits** | ***Amanah Ghayr Hiyaziyyah* (Trustee Escrow)** | `payrails` |
| Pre-signature user guarantee view | **Deterministic Pre-Flight Intent Receipt** | **Legible *Niyyah & Ikhtiyar* Summary** | `intent_preview` |
