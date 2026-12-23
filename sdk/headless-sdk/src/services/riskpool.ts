import type { MuabaseRpcTransport } from "../transport.js";
import { assertPositiveInteger, assertValidSha256Commitment } from "../guards.js";
import { MUABASE_SERVICES } from "./slugs.js";

export interface ContributeRiskPoolInput {
  poolId: number;
  amount: { value: number };
  from: string;
}

export interface DisbursePayoutInput {
  claimId: number;
  poolId: number;
  recipient: string;
  amount: { value: number };
  evidenceHash: string;
  triageCaseId: number;
}

export interface DisburseTriagedPayoutInput {
  triageCaseId: number;
  poolId: number;
  recipient: string;
  amount: { value: number };
  evidenceHash: string;
}

export interface DistributeSurplusInput {
  poolId: number;
  epochId: number;
}

/**
 * Member-owned mutual risk pool ("riskpool").
 */
export function createRiskPoolNamespace(rpc: MuabaseRpcTransport) {
  return {
    /**
     * Receive member risk pool contribution (`riskpool::contribute`).
     */
    contribute: async (args: ContributeRiskPoolInput) => {
      assertPositiveInteger(args.poolId, "poolId");
      assertPositiveInteger(args.amount.value, "amount.value");
      if (!args.from || args.from.trim().length === 0) {
        throw new Error("from account must be non-empty");
      }
      return rpc.transact(MUABASE_SERVICES.RISKPOOL, "contribute", {
        pool_id: args.poolId,
        amount: { value: args.amount.value },
        from: args.from,
      });
    },

    /**
     * Disburse repair / damage payout authorized by Claims triage (`riskpool::disbursePayout`).
     */
    disbursePayout: async (args: DisbursePayoutInput) => {
      assertPositiveInteger(args.claimId, "claimId");
      assertPositiveInteger(args.poolId, "poolId");
      assertPositiveInteger(args.triageCaseId, "triageCaseId");
      if (!args.recipient || args.recipient.trim().length === 0) {
        throw new Error("recipient account must be non-empty");
      }
      assertPositiveInteger(args.amount.value, "amount.value");
      const evidenceHash = assertValidSha256Commitment(
        args.evidenceHash,
        "evidenceHash",
      );
      return rpc.transact(MUABASE_SERVICES.RISKPOOL, "disbursePayout", {
        claim_id: args.claimId,
        pool_id: args.poolId,
        recipient: args.recipient,
        amount: { value: args.amount.value },
        evidence_hash: evidenceHash,
        triage_case_id: args.triageCaseId,
      });
    },

    /**
     * Disburse mutual pool payout directly from an approved Claims triage case (`riskpool::disburseTriagedPayout`).
     */
    disburseTriagedPayout: async (args: DisburseTriagedPayoutInput) => {
      assertPositiveInteger(args.triageCaseId, "triageCaseId");
      assertPositiveInteger(args.poolId, "poolId");
      if (!args.recipient || args.recipient.trim().length === 0) {
        throw new Error("recipient account must be non-empty");
      }
      assertPositiveInteger(args.amount.value, "amount.value");
      const evidenceHash = assertValidSha256Commitment(
        args.evidenceHash,
        "evidenceHash",
      );
      return rpc.transact(MUABASE_SERVICES.RISKPOOL, "disburseTriagedPayout", {
        triage_case_id: args.triageCaseId,
        pool_id: args.poolId,
        recipient: args.recipient,
        amount: { value: args.amount.value },
        evidence_hash: evidenceHash,
      });
    },

    /**
     * Distribute epoch underwriting surplus pro-rata (`riskpool::distributeSurplus`).
     */
    distributeSurplus: async (args: DistributeSurplusInput) => {
      assertPositiveInteger(args.poolId, "poolId");
      assertPositiveInteger(args.epochId, "epochId");
      return rpc.transact(MUABASE_SERVICES.RISKPOOL, "distributeSurplus", {
        pool_id: args.poolId,
        epoch_id: args.epochId,
      });
    },
  };
}
