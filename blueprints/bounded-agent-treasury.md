# Reference App: Bounded Agentic Treasury & Open-Safety Bounty Rail

> **Zero-Middleware Architecture.** Autonomous AI agents managing compute budgets, API settlements, and open-safety research bounties introduce runaway-spend, commingled-fund, and unbacked credit-contagion risks. With `@muabase/sdk`, teams can operate a **Bounded Agentic Treasury & Open-Safety Bounty Rail** where **`custody`** enforces 100% full-reserve 7-compartment segregation and continuous Merkle Proof of Solvency (`FROZEN_SHORTFALL`/`FROZEN_STALE` circuit breakers keep human exits permanently open), **`auth-delg`** scopes agent delegation with mandatory `muabase.intent.v1` + `SHURA_CO_CUSTODY` human step-up, **`escrow` + `evals` + `payrails`** automate verifiable safety bounties (`<= 500 bps` SaaS ceiling, `0` protocol-author rent), **`netting`** cancels bilateral compute/API invoices without speculative tokens, and **`waqf`** locks perpetual alignment public-good endowments.

---

## 1. Why Deterministic Full-Reserve Rails Beat Unbounded Agent Wallets

| Risk in Autonomous Agent Commerce | How Muabase Constrains the Machine |
| :--- | :--- |
| **Runaway agent spend or commingled operational funds** | **7-Compartment Full-Reserve Custody (`custody`):** Strictly separates `OPERATOR_OPS`, `ESCROW_ADL`, `WAQF_CORPUS`, `ZAKAT_TRUST`, and `CHARITY_SINK` with live solvency proofs |
| **Starved human emergency halts under agent burst load** | **`ExitCritical` & Solvency Circuit Breakers:** `FROZEN_SHORTFALL`/`FROZEN_STALE` block new inflows and operator draws while keeping depositor/human exits permanently open |
| **Silent agent escalation or opaque transaction signing** | **Pre-Flight `IntentPreview` (`muabase.intent.v1`):** Every consequential allocation requires a deterministic `intent_hash` (`64-hex`) + 2-of-3 `SHURA_CO_CUSTODY` step-up |
| **Gamed research bounties & subjective payout disputes** | **Condorcet + Milestone Escrow (`evals` + `escrow` + `payrails`):** Pairwise artifact-only ranking feeds milestone `escrow` with 2-of-3 *Tahkim* arbitration and 0-key `payrails` splits |
| **Short-term raids on long-term safety/alignment funds** | **Corpus-Locked `waqf` + `ZAKAT_TAMLIK_100`:** Perpetual principal preservation with *shurut* period caps and zero-fee (`protocolFeeDeduction === 0`) public-good/dividend corridors |

**Canonical Protocol Services Used:** `custody`, `auth-delg`, `escrow`, `payrails`, `netting`, `waqf`, `evals`, `creds`, `groups`.

---

## 2. Concentric Treasury & Human-Override Topology

```mermaid
flowchart TB
    Agent["Autonomous Agent\n(Scoped auth-delg Key · Bounded Low-Stakes)"] -->|"Prepare Proposal"| Preview["Deterministic IntentPreview\n(muabase.intent.v1 + 64-hex intent_hash)"]
    Human["Human / Guardian Circle\n(SHURA_CO_CUSTODY 2-of-3)"] -->|"Sign intent_hash"| Core

    subgraph Core["muanode Verifiable Core (Exact Integer Units · Zero Floats)"]
        Custody["custody\n7 Segregated Compartments\nLive CPA Solvency + ExitCritical Exits"]
        Escrow["escrow + evals\nMilestone Safety Bounties\n2-of-3 Tahkim Arbitration"]
        Rails["payrails + netting\n0-Key Splits (<= 500 bps)\nBilateral Compute Invoice Netting"]
        Waqf["waqf\nPerpetual Safety Endowment\nShurut Period Caps"]
        Custody --> Escrow
        Custody --> Rails
        Custody --> Waqf
    end

    Watch["mua-watch / CPA Auditor"] -->|"Continuous Proof of Solvency"| Custody
```

---

## 3. Headless SDK Integration (`@muabase/sdk`)

```ts
// lib/agent-treasury.ts — thin app module over canonical Muabase custody & bounty primitives
import {
  createMuabaseClient,
  type MuabaseClient,
} from '@muabase/sdk';

export const client = createMuabaseClient({
  endpoint: process.env.NEXT_PUBLIC_PSIBASE_RPC_URL || 'http://localhost:8080',
  account: 'treasury-steward',
  locale: 'institutional',
  transport: 'gateway',
});

export function createAgentTreasuryModule(sdk: MuabaseClient) {
  return {
    /** Configure 2-of-3 SHURA_CO_CUSTODY with unilateral human exit and timelocked recovery. */
    configureStewardCustody: async (input: {
      custodian: string;
      guardianCircleId: number;
      timelockSec: number;
      recoveryDirectiveHash: string;
      intentHash: string;
    }) =>
      sdk.custody.setCustodyPolicy({
        mode: 'SHURA_CO_CUSTODY',
        custodian: input.custodian,
        guardianCircleId: input.guardianCircleId,
        timelockSec: input.timelockSec,
        mirathDirectiveHash: input.recoveryDirectiveHash,
        intentHash: input.intentHash,
      }),

    /** Fund a segregated agent operating compartment (blocked automatically if FROZEN_SHORTFALL). */
    fundAgentCompartment: async (input: {
      custodian: string;
      assetId: number;
      amountCents: number;
    }) => {
      const preview = sdk.custody.previewDeposit({
        custodian: input.custodian,
        compartment: 'OPERATOR_OPS',
        assetId: input.assetId,
        amount: input.amountCents,
      });
      await sdk.custody.deposit({
        custodian: input.custodian,
        compartment: 'OPERATOR_OPS',
        assetId: input.assetId,
        amount: input.amountCents,
        intentHash: preview.intentHash,
      });
      return preview;
    },

    /** Register a bilateral B2B compute/API invoice for zero-fee multilateral set-off. */
    registerComputeInvoice: (input: {
      debtor: string;
      creditor: string;
      amountCents: number;
      invoiceEvidenceHash: string;
    }) =>
      sdk.netting.registerInvoice({
        debtor: input.debtor,
        creditor: input.creditor,
        amountCents: input.amountCents,
        evidenceHash: input.invoiceEvidenceHash,
      }),
  };
}
```

---

## 4. Runnable Action Sequences (Push JSON)

### Step A: Bind `SHURA_CO_CUSTODY` Policy & Fund Segregated `OPERATOR_OPS` Compartment

```json
[
  {
    "sender": "treasury-steward",
    "service": "custody",
    "method": "setCustodyPolicy",
    "data": {
      "mode": "SHURA_CO_CUSTODY",
      "custodian": "amin-custodian",
      "guardian_circle_id": 1,
      "timelock_sec": 86400,
      "mirath_directive_hash": "1111111111111111111111111111111111111111111111111111111111111111",
      "intent_hash": "2222222222222222222222222222222222222222222222222222222222222222"
    }
  },
  {
    "sender": "treasury-steward",
    "service": "custody",
    "method": "deposit",
    "data": {
      "custodian": "amin-custodian",
      "compartment": "OPERATOR_OPS",
      "asset_id": 1,
      "amount": 500000,
      "intent_hash": "3333333333333333333333333333333333333333333333333333333333333333"
    }
  }
]
```

### Step B: Create Milestone Open-Safety Bounty Escrow & Corpus-Locked `waqf` Endowment

```json
[
  {
    "sender": "treasury-steward",
    "service": "escrow",
    "method": "createContract",
    "data": {
      "template_id": 1,
      "counterparty": "alignment-researcher",
      "custody_mode": "SHURA_CO_CUSTODY",
      "total_amount": 250000,
      "terms_hash": "4444444444444444444444444444444444444444444444444444444444444444",
      "intent_hash": "5555555555555555555555555555555555555555555555555555555555555555"
    }
  },
  {
    "sender": "treasury-steward",
    "service": "waqf",
    "method": "createEndowment",
    "data": {
      "name": "open-safety-endowment",
      "corpus_amount": 1000000,
      "asset_id": 1,
      "shurut_hash": "6666666666666666666666666666666666666666666666666666666666666666",
      "intent_hash": "7777777777777777777777777777777777777777777777777777777777777777"
    }
  }
]
```

---

## 5. Solvency, Purification & Emergency Exit Guarantees

1. **Continuous Solvency Gate:** Any reserve attestation where `verified_reserve < total_liabilities` (`FROZEN_SHORTFALL`) or whose timestamp exceeds `max_attestation_age_sec` (`FROZEN_STALE`) halts new deposits and `OPERATOR_OPS` draws immediately while keeping human/depositor withdrawals unstarved on the `ExitCritical` lane.
2. **Automated *Taṭhīr* Purification:** Any unavoidable legacy float interest on custodied compute reserves routes `100%` to `"charity"` via `custody::purifyFloatInterest`—zero operator profiteering.
3. **Zero Lock-In Exit:** Operators or guardians can export a verifiable `muabase.exit_snapshot.v1` bundle (`VeriTrie` snapshot + `veritrie.state_proof.v1`/`diff_proof.v1`) in one CLI command (`muabase cloud export-snapshot`) back to self-hosted `muanode`.
