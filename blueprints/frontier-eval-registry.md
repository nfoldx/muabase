# Reference App: Frontier Eval & Safety Attestation Registry

> **Zero-Middleware Architecture.** Frontier AI benchmarks and safety evaluations routinely suffer from private cherry-picking, leaderboard gaming, and an apparent trade-off between public verification and protecting proprietary weights or PII. With `@muabase/sdk`, labs and independent auditors can run a tamper-proof **Frontier Eval & Safety Attestation Registry** over Muabase's canonical Wasm services: **`evals`** ranks **32-byte artifact digests only** via Schulze Condorcet pairwise tournaments (never scoring humans), **`groups` + `creds`** govern accredited `3–7` peer red-team Circles with recallable soulbound `domain_badge`s, **`staged-tx`** enforces `witnessQuorum >= 2` deployment gates with conflict-set recusal, and **`VeriTrie` / `VeriPack` `valueRedacted` proofs** verify compliance offline without leaking proprietary model weights or personal data.

---

## 1. Why Verifiable Frontier Evals Beat Opaque Leaderboards

| Failure Mode in Conventional AI Evals | How Muabase Enforces Epistemic Hygiene |
| :--- | :--- |
| **Private cherry-picking & post-hoc benchmark edits** | **Immutable Commitments:** Every model checkpoint, eval harness, and red-team artifact is committed as a salted 32-byte SHA-256 digest in `VeriTrie` before scoring |
| **Leaderboard collusion & coercive human scoring** | **Artifact-Only Condorcet (`evals`):** Schulze Condorcet pairwise tournaments rank strictly 32-byte artifact digests and emit immutable `RankingReceipt`s; humans are never numerically scored |
| **Rubber-stamped corporate safety sign-offs** | **Dual-Witness Quorum (`staged-tx`):** Release milestones require `witnessQuorum >= 2` independent Circle-badged witnesses (`safety-evaluator`, `red-team-auditor`) with explicit `conflict_set` recusal |
| **Weight, dataset, or PII leakage during audits** | **Private Edge + `valueRedacted`:** Raw model weights, prompts, and evaluator PII stay at the Private Edge; auditors verify `veritrie.state_proof.v1` / `VeriPack` `valueRedacted` proofs offline |
| **All-or-nothing multi-lab governance deadlock** | **Continuous Verifiability:** Start single-operator (`anchored`), add independent academic/civil-society `mua-watch`/`mua-attest` watchtowers (`witnessed`), and graduate to multi-lab `3f + 1` BFT (`federated`) |

**Canonical Protocol Services Used:** `evals`, `staged-tx`, `creds`, `groups`, `auth-delg`.

---

## 2. Concentric Architecture (Core–Witness–Edge)

```mermaid
flowchart LR
    subgraph Edge["Private Edge (Zero Weights / Zero PII On-Chain)"]
        Weights["Model Checkpoint + Eval Harness + Red-Team Logs"]
        Commit["Salted SHA-256 Digest + valueRedacted Multiproof"]
        Weights --> Commit
    end

    subgraph Core["Verifiable Core (muanode + VeriTrie)"]
        Groups["groups + creds\n3-7 Peer Evaluator Circles\nSoulbound domain_badge + Recall"]
        Evals["evals\nSchulze Condorcet\n32-Byte Artifact Digests Only"]
        Staged["staged-tx\nDual-Witness Safety Gate\nwitnessQuorum >= 2 + conflict_set"]
        Groups --> Evals
        Groups --> Staged
        Commit --> Evals
        Commit --> Staged
    end

    subgraph Watch["Outer Trust Tiers (mua-*)"]
        Watchtower["mua-watch (FALSIFIABLE)\nmua-attest (ATTESTED)\nmua-replica (AUDITABLE)"]
    end

    Evals -->|"RankingReceipt + diff_proof.v1"| Watchtower
    Staged -->|"AttestationReceipt + state_proof.v1"| Watchtower
```

---

## 3. Headless SDK Integration (`@muabase/sdk`)

Compose a thin app-owned domain module directly over Muabase's canonical primitives without intermediate REST/GraphQL servers:

```ts
// lib/frontier-evals.ts — thin app module over canonical Muabase primitives
import {
  createMuabaseClient,
  fingerprintArtifact,
  type MuabaseClient,
} from '@muabase/sdk';

export const client = createMuabaseClient({
  endpoint: process.env.NEXT_PUBLIC_PSIBASE_RPC_URL || 'http://localhost:8080',
  account: 'safety-auditor-1',
  locale: 'institutional',
  transport: 'gateway',
});

export function createFrontierEvalModule(
  sdk: MuabaseClient,
  config: { namespace: string; evaluatorDomain?: string },
) {
  const domain = config.evaluatorDomain ?? 'safety-evaluator';

  return {
    /** Deterministic 32-byte artifact commitment (zero raw weights or PII on-chain). */
    fingerprintEvalArtifact: (input: {
      modelCommitment: string;
      benchmarkSuiteHash: string;
      transcriptDigest: string;
      passedCases: number;
      totalCases: number;
    }) =>
      fingerprintArtifact({
        kind: 'frontier-eval-artifact',
        namespace: config.namespace,
        ...input,
      }),

    /** Create a 3-7 peer evaluator Circle with scoped permissions. */
    createEvaluatorCircle: (input: {
      groupId: number;
      circleName: string;
      initialMembers: string[];
    }) =>
      sdk.groups.createCircle({
        groupId: input.groupId,
        name: input.circleName,
        members: input.initialMembers,
      }),

    /** Open an artifact-only Schulze Condorcet comparison round across model outputs/patches. */
    openComparisonRound: (input: {
      candidateDigests: string[];
      conflictAccounts: string[];
    }) =>
      sdk.evals.createRankingRound({
        namespace: config.namespace,
        candidateDigests: input.candidateDigests,
        conflictSet: input.conflictAccounts,
        requiredDomain: domain,
      }),

    /** Record an evidence-backed pairwise preference between two immutable 32-byte artifacts. */
    submitPairwiseEvaluation: (input: {
      roundId: number;
      winnerDigest: string;
      loserDigest: string;
      rubricEvidenceDigest: string;
    }) =>
      sdk.evals.recordPairwiseVote({
        roundId: input.roundId,
        winnerDigest: input.winnerDigest,
        loserDigest: input.loserDigest,
        evidenceDigest: input.rubricEvidenceDigest,
      }),

    /** Propose a dual-witness safety-gate attestation (witnessQuorum >= 2 + conflict_set recusal). */
    proposeReleaseSafetyGate: (input: {
      releaseArtifactDigest: string;
      labAccountsInConflict: string[];
    }) =>
      sdk.stagedTx.proposeEvidenceAttestation({
        namespace: config.namespace,
        subjectDigest: input.releaseArtifactDigest,
        requiredDomain: domain,
        witnessQuorum: 2,
        conflictSet: input.labAccountsInConflict,
      }),
  };
}
```

---

## 4. Runnable Action Sequences (Push JSON)

### Step A: Open an Artifact-Only Condorcet Eval Round & Cast Evidence-Backed Vote

```json
[
  {
    "sender": "safety-auditor-1",
    "service": "evals",
    "method": "createRankingRound",
    "data": {
      "namespace": "frontier-safety-2026",
      "candidate_digests": [
        "1111111111111111111111111111111111111111111111111111111111111111",
        "2222222222222222222222222222222222222222222222222222222222222222"
      ],
      "conflict_set": ["frontier-lab-a"],
      "required_domain": "safety-evaluator"
    }
  },
  {
    "sender": "safety-auditor-1",
    "service": "evals",
    "method": "recordPairwiseVote",
    "data": {
      "round_id": 1,
      "winner_digest": "1111111111111111111111111111111111111111111111111111111111111111",
      "loser_digest": "2222222222222222222222222222222222222222222222222222222222222222",
      "evidence_digest": "3333333333333333333333333333333333333333333333333333333333333333"
    }
  }
]
```

### Step B: Dual-Witness Safety-Gate Attestation (`witness_quorum >= 2`) with Conflict Recusal

```json
[
  {
    "sender": "safety-auditor-1",
    "service": "staged-tx",
    "method": "proposeEvidenceAttestation",
    "data": {
      "namespace": "frontier-safety-2026",
      "subject_digest": "4444444444444444444444444444444444444444444444444444444444444444",
      "required_domain": "safety-evaluator",
      "witness_quorum": 2,
      "conflict_set": ["frontier-lab-a"],
      "intent_hash": "9999999999999999999999999999999999999999999999999999999999999999"
    }
  },
  {
    "sender": "safety-auditor-2",
    "service": "staged-tx",
    "method": "attestEvidence",
    "data": {
      "attestation_id": 1,
      "evidence_hash": "5555555555555555555555555555555555555555555555555555555555555555",
      "intent_hash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    }
  }
]
```

---

## 5. Offline Verification & Continuous Trust Scaling

1. **Offline State & `valueRedacted` Verification:** Fetch `POST /native/proof/state` (`veritrie.state_proof.v1`) for any `RankingReceipt` or `AttestationReceipt` and verify offline via `node tools/verify-merkle-proof.mjs`.
2. **External Watchtowers (`witnessed`):** Stream `veritrie.diff_proof.v1` to independent academic or civil-society `mua-watch` nodes so silent history rewrites or cherry-picked deletions raise immediate cryptographic equivocation alarms.
3. **Multi-Lab Governance (`federated`):** Graduate to `3f + 1` BFT with anti-theater peer diversity (`< 2f + 1` quorum per cloud provider or organization) while preserving unbroken cryptographic state roots from day one.
