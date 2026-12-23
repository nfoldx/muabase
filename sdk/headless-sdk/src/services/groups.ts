import type { MuabaseRpcTransport } from "../transport.js";
import type {
  AddCircleMemberInput,
  AddGroupMemberInput,
  BindAuthPolicyInput,
  CircleLifecycle,
  CloseCircleInput,
  CreateCircleInput,
  CreateGroupInput,
  CustodyMode,
  IntentPreview,
  OpenDelegateSelectionInput,
  OptInCandidateInput,
  PartitionGroupIntoCirclesInput,
  ProposeRecallInput,
  RemoveGroupMemberInput,
  VoteDelegateInput,
  VoteRecallInput,
} from "../types.js";
import {
  assertNamespace,
  assertPositiveInteger,
  assertValidSha256Commitment,
  assertWitnessQuorum,
} from "../guards.js";
import { previewIntent } from "../intent.js";
import { computeSha256Hex } from "../privacy.js";
import { MUABASE_SERVICES } from "./slugs.js";

const DEFAULT_MIN_CIRCLE_SIZE = 3;
const DEFAULT_MAX_CIRCLE_SIZE = 7;
const MAX_CIRCLE_SIZE_HARD_CAP = 64;
const DEFAULT_PARTITION_SIZES = [3, 4, 5, 6, 7];

function resolveCircleLifecycleCode(lifecycle: CircleLifecycle | undefined): number {
  if (lifecycle === undefined || lifecycle === "milestone" || lifecycle === 0) return 0;
  if (lifecycle === "epoch" || lifecycle === 1) return 1;
  if (lifecycle === "standing" || lifecycle === 2) return 2;
  throw new Error(`Invalid CircleLifecycle '${String(lifecycle)}' (expected milestone|epoch|standing or 0|1|2)`);
}

function validateCircleBounds(minSize?: number, maxSize?: number): { minSize: number; maxSize: number } {
  const min = minSize === undefined || minSize === 0 ? DEFAULT_MIN_CIRCLE_SIZE : minSize;
  const max = maxSize === undefined || maxSize === 0 ? DEFAULT_MAX_CIRCLE_SIZE : maxSize;
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || min > max || max > MAX_CIRCLE_SIZE_HARD_CAP) {
    throw new Error(
      `Circle bounds Violation: require 1 <= minSize (${min}) <= maxSize (${max}) <= ${MAX_CIRCLE_SIZE_HARD_CAP} (default 3–7)`,
    );
  }
  return { minSize: min, maxSize: max };
}

export function createGroupsNamespace(rpc: MuabaseRpcTransport) {
  const previewBindAuthPolicy = (
    input: Omit<BindAuthPolicyInput, "intentHash"> & { custodyMode?: CustodyMode },
  ): IntentPreview => {
    const account = assertNamespace(input.account);
    const serviceName = input.serviceName?.trim() || "*";
    const methodName = input.methodName?.trim() || "*";
    const circleId = assertPositiveInteger(input.circleId, "circleId");
    return previewIntent({
      service: MUABASE_SERVICES.GROUPS,
      action: "bindAuthPolicy",
      custodyMode: input.custodyMode ?? "SHURA_CO_CUSTODY",
      reversibility: "TIMELOCKED_MIGRATION",
      params: {
        account,
        circle_id: String(circleId),
        method_name: methodName,
        service_name: serviceName,
      },
      flows: [],
      systemGuarantees: [
        "Bound actions require Shura quorum authorization from the specified Circle.",
      ],
      userChoices: [
        "Account controller designates target serviceName, methodName, and Circle ID.",
      ],
    });
  };

  const createGroup = async (input: CreateGroupInput): Promise<number> => {
    const label = input.label?.trim();
    if (!label) {
      throw new Error("label must be a non-empty Group label");
    }
    const charterHash = assertValidSha256Commitment(input.charterHash, "charterHash");
    return rpc.transact<number>(MUABASE_SERVICES.GROUPS, "createGroup", {
      account: input.account ?? null,
      parent_group_id: input.parentGroupId ?? null,
      label,
      charter_hash: charterHash,
      required_domain: input.requiredDomain ?? null,
      ends_at: input.endsAt ?? null,
    });
  };

  const createCircle = async (input: CreateCircleInput): Promise<number> => {
    const namespace = assertNamespace(input.namespace);
    const label = input.label?.trim();
    if (!label) {
      throw new Error("label must be a non-empty Circle label");
    }
    const mandateHash = assertValidSha256Commitment(input.mandateHash, "mandateHash");
    const lifecycle = resolveCircleLifecycleCode(input.lifecycle);
    const { minSize, maxSize } = validateCircleBounds(input.minSize, input.maxSize);
    const quorumThreshold = assertPositiveInteger(input.quorumThreshold ?? 2, "quorumThreshold");
    const initialMembers = (input.initialMembers ?? []).map((m) => assertNamespace(m));
    if (initialMembers.length > maxSize) {
      throw new Error(`initialMembers (${initialMembers.length}) cannot exceed maxSize (${maxSize})`);
    }
    return rpc.transact<number>(MUABASE_SERVICES.GROUPS, "createCircle", {
      parent_group_id: input.parentGroupId ?? null,
      parent_circle_id: input.parentCircleId ?? null,
      namespace,
      label,
      mandate_hash: mandateHash,
      lifecycle,
      min_size: minSize,
      max_size: maxSize,
      quorum_threshold: quorumThreshold,
      required_domain: input.requiredDomain ?? null,
      initial_members: initialMembers,
    });
  };

  const bindAuthPolicy = async (input: BindAuthPolicyInput): Promise<void> => {
    const account = assertNamespace(input.account);
    const serviceName = input.serviceName?.trim() || "*";
    const methodName = input.methodName?.trim() || "*";
    const circleId = assertPositiveInteger(input.circleId, "circleId");
    const intentHash = assertValidSha256Commitment(input.intentHash, "intentHash");
    await rpc.transact<void>(MUABASE_SERVICES.GROUPS, "bindAuthPolicy", {
      account,
      service_name: serviceName,
      method_name: methodName,
      circle_id: circleId,
      intent_hash: intentHash,
    });
  };

  return {
    previewBindAuthPolicy,

    /**
     * Create a standing or concentric recursive `Group` (community, trade guild, chapter, or cohort).
     * Wasm Service: "groups", Action: "createGroup"
     */
    createGroup,

    /**
     * Add a qualified member to a `Group`.
     * Wasm Service: "groups", Action: "addGroupMember"
     */
    addGroupMember: async (input: AddGroupMemberInput): Promise<void> => {
      const groupId = assertPositiveInteger(input.groupId, "groupId");
      const member = assertNamespace(input.member);
      const role = input.role?.trim() || "member";
      await rpc.transact<void>(MUABASE_SERVICES.GROUPS, "addGroupMember", {
        group_id: groupId,
        member,
        role,
      });
    },

    /**
     * Remove a member from a `Group`.
     * Wasm Service: "groups", Action: "removeGroupMember"
     */
    removeGroupMember: async (input: RemoveGroupMemberInput): Promise<void> => {
      const groupId = assertPositiveInteger(input.groupId, "groupId");
      const member = assertNamespace(input.member);
      await rpc.transact<void>(MUABASE_SERVICES.GROUPS, "removeGroupMember", {
        group_id: groupId,
        member,
      });
    },

    /**
     * Create a bounded deliberation `Circle` (defaults to 3–7 peers; flexible 1–64 concentric rings).
     * Wasm Service: "groups", Action: "createCircle"
     */
    createCircle,

    /**
     * Add a qualified peer to an active `Circle` within `max_size`.
     * Wasm Service: "groups", Action: "addCircleMember"
     */
    addCircleMember: async (input: AddCircleMemberInput): Promise<void> => {
      const circleId = assertPositiveInteger(input.circleId, "circleId");
      const member = assertNamespace(input.member);
      await rpc.transact<void>(MUABASE_SERVICES.GROUPS, "addCircleMember", {
        circle_id: circleId,
        member,
      });
    },

    /**
     * Deterministically partition a `Group` into bounded deliberation `Circles` (defaults to [3, 4, 5, 6, 7]).
     * Wasm Service: "groups", Action: "partitionGroupIntoCircles"
     */
    partitionGroupIntoCircles: async (input: PartitionGroupIntoCirclesInput): Promise<number[]> => {
      const groupId = assertPositiveInteger(input.groupId, "groupId");
      const labelPrefix = input.labelPrefix?.trim();
      if (!labelPrefix) {
        throw new Error("labelPrefix must be non-empty");
      }
      const mandateHash = assertValidSha256Commitment(input.mandateHash, "mandateHash");
      const lifecycle = resolveCircleLifecycleCode(input.lifecycle);
      const allowedSizes =
        input.allowedSizes && input.allowedSizes.length > 0 ? input.allowedSizes : DEFAULT_PARTITION_SIZES;
      for (const s of allowedSizes) {
        if (!Number.isInteger(s) || s < 1 || s > MAX_CIRCLE_SIZE_HARD_CAP) {
          throw new Error(`allowedSizes entries must be integers in 1..=${MAX_CIRCLE_SIZE_HARD_CAP}`);
        }
      }
      const quorumThreshold = assertPositiveInteger(input.quorumThreshold ?? 2, "quorumThreshold");
      return rpc.transact<number[]>(MUABASE_SERVICES.GROUPS, "partitionGroupIntoCircles", {
        group_id: groupId,
        label_prefix: labelPrefix,
        mandate_hash: mandateHash,
        lifecycle,
        allowed_sizes: allowedSizes,
        quorum_threshold: quorumThreshold,
      });
    },

    /**
     * Close a `Circle` with its immutable decision receipt digest.
     * Wasm Service: "groups", Action: "closeCircle"
     */
    closeCircle: async (input: CloseCircleInput): Promise<void> => {
      const circleId = assertPositiveInteger(input.circleId, "circleId");
      const decisionReceiptHash = assertValidSha256Commitment(
        input.decisionReceiptHash,
        "decisionReceiptHash",
      );
      await rpc.transact<void>(MUABASE_SERVICES.GROUPS, "closeCircle", {
        circle_id: circleId,
        decision_receipt_hash: decisionReceiptHash,
      });
    },

    /**
     * Bind a `Circle` as the `auth-dyn` quorum policy provider for `(account, service_name, method_name)`.
     * Wasm Service: "groups", Action: "bindAuthPolicy"
     */
    bindAuthPolicy,

    /**
     * Create a `Group`, create a quorum-bounded `Circle`, and bind it to `(account, serviceName, methodName)`
     * with a deterministic pre-flight `IntentPreview` in one horizontal call.
     */
    createBoundCircle: async (input: {
      account: string;
      namespace: string;
      label: string;
      circleLabel?: string;
      charterHash?: string;
      charterText?: string;
      members: string[];
      quorumThreshold?: number;
      minSize?: number;
      maxSize?: number;
      requiredDomain?: string | null;
      lifecycle?: CircleLifecycle;
      serviceName?: string;
      methodName?: string;
      custodyMode?: CustodyMode;
      intentHash?: string;
    }): Promise<{ groupId: number; circleId: number; policyPreview: IntentPreview }> => {
      const account = assertNamespace(input.account);
      const namespace = assertNamespace(input.namespace);
      const label = input.label?.trim();
      if (!label) {
        throw new Error("createBoundCircle requires a non-empty label");
      }
      const charterHash = input.charterHash
        ? assertValidSha256Commitment(input.charterHash, "charterHash")
        : input.charterText?.trim()
          ? await computeSha256Hex(input.charterText)
          : (() => {
              throw new Error("createBoundCircle requires either charterHash or non-empty charterText");
            })();

      const groupId = await createGroup({
        account,
        parentGroupId: null,
        label,
        charterHash,
        requiredDomain: input.requiredDomain ?? null,
        endsAt: null,
      });
      const circleId = await createCircle({
        parentGroupId: groupId,
        namespace,
        label: input.circleLabel?.trim() || `${label} Circle`,
        mandateHash: charterHash,
        lifecycle: input.lifecycle ?? "standing",
        minSize: input.minSize ?? DEFAULT_MIN_CIRCLE_SIZE,
        maxSize: input.maxSize ?? DEFAULT_MAX_CIRCLE_SIZE,
        quorumThreshold: input.quorumThreshold ?? 2,
        requiredDomain: input.requiredDomain ?? null,
        initialMembers: input.members,
      });
      const serviceName = input.serviceName?.trim() || "*";
      const methodName = input.methodName?.trim() || "*";
      const policyPreview = previewBindAuthPolicy({
        account,
        serviceName,
        methodName,
        circleId,
        custodyMode: input.custodyMode,
      });
      await bindAuthPolicy({
        account,
        serviceName,
        methodName,
        circleId,
        intentHash: input.intentHash
          ? assertValidSha256Commitment(input.intentHash, "intentHash")
          : policyPreview.intentHash,
      });
      return { groupId, circleId, policyPreview };
    },

    /**
     * Resolve `auth-dyn` policy for an account and optional service method.
     * Wasm Service: "groups", Action: "get_policy"
     */
    getPolicy: async (account: string, method: { service: string; method: string } | null = null) => {
      return rpc.transact(MUABASE_SERVICES.GROUPS, "get_policy", {
        account: assertNamespace(account),
        method,
      });
    },

    /**
     * Check whether an account has an `auth-dyn` policy bound in `groups`.
     * Wasm Service: "groups", Action: "has_policy"
     */
    hasPolicy: async (account: string): Promise<boolean> => {
      return rpc.transact<boolean>(MUABASE_SERVICES.GROUPS, "has_policy", {
        account: assertNamespace(account),
      });
    },

    /**
     * Propose an evidence-gated binary recall against a bad actor (requires >= 2 independent peer approvals, target recused).
     * Wasm Service: "groups", Action: "proposeRecall"
     */
    proposeRecall: async (input: ProposeRecallInput): Promise<number> => {
      const groupId = assertPositiveInteger(input.groupId, "groupId");
      const circleId = assertPositiveInteger(input.circleId, "circleId");
      const target = assertNamespace(input.target);
      const evidenceDigest = assertValidSha256Commitment(input.evidenceDigest, "evidenceDigest");
      const requiredApprovals = assertWitnessQuorum(input.requiredApprovals ?? 2, 2);
      return rpc.transact<number>(MUABASE_SERVICES.GROUPS, "proposeRecall", {
        group_id: groupId,
        circle_id: circleId,
        target,
        evidence_digest: evidenceDigest,
        required_approvals: requiredApprovals,
      });
    },

    /**
     * Cast an approval vote on a binary recall case (subject target is recused on-chain).
     * Wasm Service: "groups", Action: "voteRecall"
     */
    voteRecall: async (input: VoteRecallInput): Promise<void> => {
      const recallId = assertPositiveInteger(input.recallId, "recallId");
      await rpc.transact<void>(MUABASE_SERVICES.GROUPS, "voteRecall", {
        recall_id: recallId,
      });
    },

    /**
     * Open a bounded-term opt-in single-delegate Shura selection inside a `Circle` (zero persistent human ranking score).
     * Wasm Service: "groups", Action: "openDelegateSelection"
     */
    openDelegateSelection: async (input: OpenDelegateSelectionInput): Promise<number> => {
      const circleId = assertPositiveInteger(input.circleId, "circleId");
      const termEndSec = assertPositiveInteger(input.termEndSec, "termEndSec");
      return rpc.transact<number>(MUABASE_SERVICES.GROUPS, "openDelegateSelection", {
        circle_id: circleId,
        term_end_sec: termEndSec,
      });
    },

    /**
     * Voluntarily opt in as a single-delegate candidate with a 32-byte mandate commitment.
     * Wasm Service: "groups", Action: "optInCandidate"
     */
    optInCandidate: async (input: OptInCandidateInput): Promise<void> => {
      const selectionId = assertPositiveInteger(input.selectionId, "selectionId");
      const mandateHash = assertValidSha256Commitment(input.mandateHash, "mandateHash");
      await rpc.transact<void>(MUABASE_SERVICES.GROUPS, "optInCandidate", {
        selection_id: selectionId,
        mandate_hash: mandateHash,
      });
    },

    /**
     * Cast a Shura peer vote for an opt-in delegate candidate with canonical intent hash.
     * Wasm Service: "groups", Action: "voteDelegate"
     */
    voteDelegate: async (input: VoteDelegateInput): Promise<void> => {
      const selectionId = assertPositiveInteger(input.selectionId, "selectionId");
      const candidate = assertNamespace(input.candidate);
      const intentHash = assertValidSha256Commitment(input.intentHash, "intentHash");
      await rpc.transact<void>(MUABASE_SERVICES.GROUPS, "voteDelegate", {
        selection_id: selectionId,
        candidate,
        intent_hash: intentHash,
      });
    },

    getGroup: async <T = any>(groupId: number): Promise<T> => {
      return rpc.query<T>(
        MUABASE_SERVICES.GROUPS,
        `{ group(groupId: ${assertPositiveInteger(groupId, "groupId")}) { groupId parentGroupId concentricDepth account founder label charterHash requiredDomain createdAt endsAt } }`,
      );
    },

    getCircle: async <T = any>(circleId: number): Promise<T> => {
      return rpc.query<T>(
        MUABASE_SERVICES.GROUPS,
        `{ circle(circleId: ${assertPositiveInteger(circleId, "circleId")}) { circleId parentGroupId parentCircleId namespace label mandateHash lifecycle status minSize maxSize quorumThreshold members electedDelegate delegateTermEnd createdAt closedAt } }`,
      );
    },

    getAuthPolicy: async <T = any>(account: string, serviceName?: string, methodName?: string): Promise<T> => {
      const acct = assertNamespace(account);
      const args = [`account: "${acct}"`];
      if (serviceName) args.push(`serviceName: ${JSON.stringify(serviceName)}`);
      if (methodName) args.push(`methodName: ${JSON.stringify(methodName)}`);
      return rpc.query<T>(
        MUABASE_SERVICES.GROUPS,
        `{ authPolicy(${args.join(", ")}) { members threshold } }`,
      );
    },
  };
}
