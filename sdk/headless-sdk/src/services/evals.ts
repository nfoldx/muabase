import type {
  AnchorOffchainRankingReceiptInput,
  CreateRankingRoundInput,
  RankingReceipt,
  RecordPairwiseVoteInput,
} from "../types.js";
import type { MuabaseRpcTransport } from "../transport.js";
import {
  assertDistinctCandidateDigests,
  assertNamespace,
  assertPositiveInteger,
  assertValidSha256Commitment,
} from "../guards.js";
import { MUABASE_SERVICES } from "./slugs.js";

export function createEvalsNamespace(rpc: MuabaseRpcTransport) {
  return {
    /**
     * Create a tenant-isolated Schulze Condorcet ranking round over non-zero 32-byte artifact digests.
     * People are NEVER ranked and numeric trust scores are permanently retired.
     * Wasm Service: "evals", Action: "createRankingRound"
     */
    createRankingRound: async (input: CreateRankingRoundInput): Promise<{ roundId: number }> => {
      const namespace = assertNamespace(input.namespace);
      const candidateDigests = assertDistinctCandidateDigests(input.candidateDigests);
      return rpc.transact(MUABASE_SERVICES.EVALS, "createRankingRound", {
        namespace,
        candidate_digests: candidateDigests,
        conflict_set: input.conflictSet ?? [],
        required_domain: input.requiredDomain ?? null,
      });
    },

    /**
     * Record a pairwise Condorcet ballot (`winnerDigest > loserDigest`) in an open ranking round.
     * Wasm Service: "evals", Action: "recordPairwiseVote"
     */
    recordPairwiseVote: async (input: RecordPairwiseVoteInput) => {
      const winnerDigest = assertValidSha256Commitment(input.winnerDigest, "winnerDigest");
      const loserDigest = assertValidSha256Commitment(input.loserDigest, "loserDigest");
      if (winnerDigest === loserDigest) {
        throw new Error("winnerDigest and loserDigest must be distinct");
      }
      const evidenceDigest = input.evidenceDigest
        ? assertValidSha256Commitment(input.evidenceDigest, "evidenceDigest")
        : null;
      return rpc.transact(MUABASE_SERVICES.EVALS, "recordPairwiseVote", {
        round_id: assertPositiveInteger(input.roundId, "roundId"),
        winner_digest: winnerDigest,
        loser_digest: loserDigest,
        evidence_digest: evidenceDigest,
      });
    },

    /**
     * Finalize a ranking round via Schulze strongest-path resolution and emit an immutable RankingReceipt.
     * Wasm Service: "evals", Action: "finalizeRankingRound"
     */
    finalizeRankingRound: async (roundId: number): Promise<RankingReceipt> => {
      return rpc.transact(MUABASE_SERVICES.EVALS, "finalizeRankingRound", {
        round_id: assertPositiveInteger(roundId, "roundId"),
      });
    },

    /**
     * Anchor an externally computed Schulze/Condorcet artifact ranking receipt verified by quorum.
     * Wasm Service: "evals", Action: "anchorOffchainRankingReceipt"
     */
    anchorOffchainRankingReceipt: async (
      input: AnchorOffchainRankingReceiptInput,
    ): Promise<RankingReceipt> => {
      const namespace = assertNamespace(input.namespace);
      const roundId = assertPositiveInteger(input.roundId, "roundId");
      if (!Number.isInteger(input.candidateCount) || input.candidateCount < 2) {
        throw new Error("candidateCount must be an integer >= 2");
      }
      const ballotCount = assertPositiveInteger(input.ballotCount, "ballotCount");
      const receiptHash = assertValidSha256Commitment(input.receiptHash, "receiptHash");
      const verifierQuorumHash = assertValidSha256Commitment(
        input.verifierQuorumHash,
        "verifierQuorumHash",
      );
      return rpc.transact(MUABASE_SERVICES.EVALS, "anchorOffchainRankingReceipt", {
        namespace,
        round_id: roundId,
        receipt_hash: receiptHash,
        candidate_count: input.candidateCount,
        ballot_count: ballotCount,
        verifier_quorum_hash: verifierQuorumHash,
      });
    },

    /**
     * Fetch the immutable pull-based RankingReceipt for a finalized round.
     * Wasm Service: "evals", Action: "getRankingReceipt"
     */
    getRankingReceipt: async (roundId: number): Promise<RankingReceipt | null> => {
      return rpc.transact(MUABASE_SERVICES.EVALS, "getRankingReceipt", {
        round_id: assertPositiveInteger(roundId, "roundId"),
      });
    },
  };
}
