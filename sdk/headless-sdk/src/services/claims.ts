import type {
  SubmitTriageCaseInput,
  TriageReceipt,
  VoteTriageCaseInput,
} from "../types.js";
import type { MuabaseRpcTransport } from "../transport.js";
import {
  assertNamespace,
  assertNonEmptyEvidenceDigests,
  assertPositiveInteger,
  assertWitnessQuorum,
} from "../guards.js";
import { MUABASE_SERVICES } from "./slugs.js";

export function createClaimsNamespace(rpc: MuabaseRpcTransport) {
  return {
    /**
     * Submit a tenant-isolated k-of-n bounded triage case with non-zero SHA-256 evidence digests.
     * Wasm Service: "claims", Action: "submitTriageCase"
     */
    submitTriageCase: async (input: SubmitTriageCaseInput): Promise<{ caseId: number }> => {
      const namespace = assertNamespace(input.namespace);
      const evidenceDigests = assertNonEmptyEvidenceDigests(input.evidenceDigests);
      const capValue = assertPositiveInteger(input.capAmount.value, "capAmount.value");
      const requiredApprovals = assertWitnessQuorum(input.requiredApprovals ?? 2);
      return rpc.transact(MUABASE_SERVICES.CLAIMS, "submitTriageCase", {
        namespace,
        evidence_digests: evidenceDigests,
        conflict_set: input.conflictSet ?? [],
        cap_amount: { value: capValue },
        required_approvals: requiredApprovals,
      });
    },

    /**
     * Cast an independent voter's decision on a pending TriageCase.
     * Finalization writes an immutable pull-based TriageReceipt.
     * Wasm Service: "claims", Action: "voteTriageCase"
     */
    voteTriageCase: async (input: VoteTriageCaseInput) => {
      const caseId = assertPositiveInteger(input.caseId, "caseId");
      const amount = input.approve
        ? assertPositiveInteger(input.approvedAmount.value, "approvedAmount.value")
        : 0;
      return rpc.transact(MUABASE_SERVICES.CLAIMS, "voteTriageCase", {
        case_id: caseId,
        approve: input.approve,
        approved_amount: { value: amount },
      });
    },

    /**
     * Fetch the immutable pull-based TriageReceipt for a finalized case.
     * Wasm Service: "claims", Action: "getTriageReceipt"
     */
    getTriageReceipt: async (caseId: number): Promise<TriageReceipt | null> => {
      return rpc.transact(MUABASE_SERVICES.CLAIMS, "getTriageReceipt", {
        case_id: assertPositiveInteger(caseId, "caseId"),
      });
    },
  };
}
