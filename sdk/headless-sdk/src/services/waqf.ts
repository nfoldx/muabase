import type {
  AggregateTreasury,
  ConfigurePeriodPolicyInput,
  CreateEndowmentInput,
  IntentPreview,
  ProposeDisbursementInput,
  ProposeYieldAttestationInput,
  ReleasePeriodTrancheInput,
} from "../types.js";
import type { MuabaseRpcTransport } from "../transport.js";
import {
  assertPositiveInteger,
  assertValidSha256Commitment,
} from "../guards.js";
import { previewIntent } from "../intent.js";
import { MUABASE_SERVICES } from "./slugs.js";

function validateCreateEndowment(args: Omit<CreateEndowmentInput, "intentHash">) {
  if (!args.label || args.label.trim().length === 0) {
    throw new Error("Endowment label must be non-empty");
  }
  assertPositiveInteger(args.corpusPrincipal, "corpusPrincipal");
  assertPositiveInteger(args.maxSingleDisbursement, "maxSingleDisbursement");
  if (!Array.isArray(args.allowedCategories) || args.allowedCategories.length === 0) {
    throw new Error("allowedCategories must contain at least one category");
  }
  if (!Array.isArray(args.boardMembers) || args.boardMembers.length < 2) {
    throw new Error("boardMembers must contain at least 2 board members");
  }
  if (
    !Number.isInteger(args.quorumThreshold) ||
    args.quorumThreshold < 2 ||
    args.quorumThreshold > args.boardMembers.length
  ) {
    throw new Error("quorumThreshold must be >= 2 and <= boardMembers.length");
  }
  return {
    shurutHash: assertValidSha256Commitment(args.shurutHash, "shurutHash"),
    scholarAttestationHash: assertValidSha256Commitment(
      args.scholarAttestationHash,
      "scholarAttestationHash",
    ),
  };
}

function validateConfigurePeriodPolicy(args: Omit<ConfigurePeriodPolicyInput, "intentHash">) {
  assertPositiveInteger(args.endowmentId, "endowmentId");
  if (!Number.isInteger(args.periodCapBps) || args.periodCapBps < 1 || args.periodCapBps > 10000) {
    throw new Error("periodCapBps must be an integer in 1..=10000");
  }
  if (
    !Number.isInteger(args.maxPeriodYieldBps) ||
    args.maxPeriodYieldBps < 1 ||
    args.maxPeriodYieldBps > 10000
  ) {
    throw new Error("maxPeriodYieldBps must be an integer in 1..=10000");
  }
  if (!args.trancheCategory || args.trancheCategory.trim().length === 0) {
    throw new Error("trancheCategory must be non-empty");
  }
  if (!args.trancheSinkAccount || args.trancheSinkAccount.trim().length === 0) {
    throw new Error(
      "Explicit Parameter Required (waqf::configurePeriodPolicy): trancheSinkAccount must be non-empty (silent 'evals' default forbidden)",
    );
  }
  if (typeof args.allowAuditorCoAttest !== "boolean") {
    throw new Error(
      "Explicit Parameter Required (waqf::configurePeriodPolicy): allowAuditorCoAttest boolean is required",
    );
  }
  if (typeof args.autoReleaseOnAuditorAttest !== "boolean") {
    throw new Error(
      "Explicit Parameter Required (waqf::configurePeriodPolicy): autoReleaseOnAuditorAttest boolean is required",
    );
  }
}

export function createWaqfNamespace(rpc: MuabaseRpcTransport) {
  const previewCreateEndowment = (
    args: Omit<CreateEndowmentInput, "intentHash"> & { founder?: string },
  ): IntentPreview => {
    const { shurutHash, scholarAttestationHash } = validateCreateEndowment(args);
    return previewIntent({
      service: MUABASE_SERVICES.WAQF,
      action: "createEndowment",
      custodyMode: args.custodianAccount ? "WADIAH_TRUST" : "SHURA_CO_CUSTODY",
      reversibility: "IRREVERSIBLE_CORPUS_LOCK",
      params: {
        allowed_categories: args.allowedCategories.join(","),
        board_members: args.boardMembers.join(","),
        corpus_principal: String(args.corpusPrincipal),
        custodian_account: args.custodianAccount ?? "",
        label: args.label,
        max_single_disbursement: String(args.maxSingleDisbursement),
        quorum_threshold: String(args.quorumThreshold),
        scholar_attestation_hash: scholarAttestationHash,
        shurut_hash: shurutHash,
      },
      flows: [
        {
          from: args.founder ?? rpc.account,
          to: args.custodianAccount ?? MUABASE_SERVICES.WAQF,
          amount: args.corpusPrincipal,
          compartment: "WAQF_CORPUS",
        },
      ],
      systemGuarantees: [
        "Waqf corpus principal is permanently locked (Hifz Asl al-Waqf); only verified net yield may disburse.",
        "Disbursements strictly enforce board quorumThreshold >= 2 and allowedCategories.",
      ],
      userChoices: [
        "Founder defines boardMembers, quorumThreshold, allowedCategories, and optional segregated custodianAccount.",
      ],
    });
  };

  const previewConfigurePeriodPolicy = (
    args: Omit<ConfigurePeriodPolicyInput, "intentHash">,
  ): IntentPreview => {
    validateConfigurePeriodPolicy(args);
    return previewIntent({
      service: MUABASE_SERVICES.WAQF,
      action: "configurePeriodPolicy",
      custodyMode: "SHURA_CO_CUSTODY",
      reversibility: "TIMELOCKED_MIGRATION",
      params: {
        allow_auditor_co_attest: String(args.allowAuditorCoAttest),
        auditor_badge_domain: args.auditorBadgeDomain ?? "",
        auto_release_on_auditor_attest: String(args.autoReleaseOnAuditorAttest),
        endowment_id: String(args.endowmentId),
        max_period_yield_bps: String(args.maxPeriodYieldBps),
        period_cap_bps: String(args.periodCapBps),
        tranche_category: args.trancheCategory,
        tranche_sink_account: args.trancheSinkAccount,
      },
      flows: [],
      systemGuarantees: [
        "Period tranches never exceed periodCapBps or maxPeriodYieldBps of locked corpus.",
        "Auditor attestation uses domain credential badge check only (zero persistent human numeric scores).",
      ],
      userChoices: [
        "Board configures explicit trancheSinkAccount, caps, and auditor auto-release flag.",
      ],
    });
  };

  return {
    previewCreateEndowment,
    previewConfigurePeriodPolicy,

    /**
     * Create a rule-locked Waqf / Masjid endowment (`waqf::createEndowment`).
     */
    createEndowment: async (args: CreateEndowmentInput) => {
      const { shurutHash, scholarAttestationHash } = validateCreateEndowment(args);
      const intentHash = assertValidSha256Commitment(args.intentHash, "intentHash");
      return rpc.transact(MUABASE_SERVICES.WAQF, "createEndowment", {
        label: args.label,
        corpus_principal: args.corpusPrincipal,
        shurut_hash: shurutHash,
        scholar_attestation_hash: scholarAttestationHash,
        allowed_categories: args.allowedCategories,
        max_single_disbursement: args.maxSingleDisbursement,
        board_members: args.boardMembers,
        quorum_threshold: args.quorumThreshold,
        custodian_account: args.custodianAccount ?? null,
        intent_hash: intentHash,
      });
    },

    recordYieldInflow: async (args: {
      endowmentId: number;
      amount: number;
      sourceRef: string;
    }) => {
      assertPositiveInteger(args.endowmentId, "endowmentId");
      assertPositiveInteger(args.amount, "amount");
      if (!args.sourceRef || args.sourceRef.trim().length === 0) {
        throw new Error("sourceRef must be non-empty");
      }
      return rpc.transact(MUABASE_SERVICES.WAQF, "recordYieldInflow", {
        endowment_id: args.endowmentId,
        amount: args.amount,
        source_ref: args.sourceRef,
      });
    },

    proposeDisbursement: async (args: ProposeDisbursementInput) => {
      assertPositiveInteger(args.endowmentId, "endowmentId");
      assertPositiveInteger(args.amount, "amount");
      if (typeof args.includeProposerApproval !== "boolean") {
        throw new Error(
          "Explicit Parameter Required (waqf::proposeDisbursement): includeProposerApproval boolean is required",
        );
      }
      return rpc.transact(MUABASE_SERVICES.WAQF, "proposeDisbursement", {
        endowment_id: args.endowmentId,
        recipient: args.recipient,
        category: args.category,
        amount: args.amount,
        evidence_commitment_hash: assertValidSha256Commitment(
          args.evidenceCommitmentHash,
          "evidenceCommitmentHash",
        ),
        include_proposer_approval: args.includeProposerApproval,
      });
    },

    approveDisbursement: async (proposalId: number) => {
      assertPositiveInteger(proposalId, "proposalId");
      return rpc.transact(MUABASE_SERVICES.WAQF, "approveDisbursement", {
        proposal_id: proposalId,
      });
    },

    getAggregateTreasury: async (): Promise<AggregateTreasury> => {
      const data = await rpc.query<{ aggregateTreasury: AggregateTreasury }>(
        MUABASE_SERVICES.WAQF,
        `{ aggregateTreasury { endowmentCount totalCorpusLocked totalYieldAvailable totalDisbursed } }`,
      );
      return data.aggregateTreasury;
    },

    configurePeriodPolicy: async (args: ConfigurePeriodPolicyInput) => {
      validateConfigurePeriodPolicy(args);
      const intentHash = assertValidSha256Commitment(args.intentHash, "intentHash");
      return rpc.transact(MUABASE_SERVICES.WAQF, "configurePeriodPolicy", {
        endowment_id: args.endowmentId,
        period_cap_bps: args.periodCapBps,
        max_period_yield_bps: args.maxPeriodYieldBps,
        tranche_category: args.trancheCategory,
        tranche_sink_account: args.trancheSinkAccount,
        auditor_badge_domain: args.auditorBadgeDomain ?? null,
        allow_auditor_co_attest: args.allowAuditorCoAttest,
        auto_release_on_auditor_attest: args.autoReleaseOnAuditorAttest,
        intent_hash: intentHash,
      });
    },

    proposeYieldAttestation: async (args: ProposeYieldAttestationInput) => {
      assertPositiveInteger(args.endowmentId, "endowmentId");
      assertPositiveInteger(args.grossYield, "grossYield");
      assertPositiveInteger(args.netYield, "netYield");
      if (!Number.isInteger(args.custodyExpenses) || args.custodyExpenses < 0) {
        throw new Error("custodyExpenses must be a non-negative integer");
      }
      if (args.netYield + args.custodyExpenses !== args.grossYield) {
        throw new Error(
          "Yield Conservation Violation: grossYield must equal netYield + custodyExpenses",
        );
      }
      if (typeof args.autoReleaseTranche !== "boolean") {
        throw new Error(
          "Explicit Parameter Required (waqf::proposeYieldAttestation): autoReleaseTranche boolean is required (silent true default forbidden)",
        );
      }
      return rpc.transact(MUABASE_SERVICES.WAQF, "proposeYieldAttestation", {
        endowment_id: args.endowmentId,
        period_id: args.periodId,
        statement_hash: assertValidSha256Commitment(args.statementHash, "statementHash"),
        gross_yield: args.grossYield,
        custody_expenses: args.custodyExpenses,
        net_yield: args.netYield,
        auto_release_tranche: args.autoReleaseTranche,
        supersedes_attestation_id: args.supersedesAttestationId ?? null,
      });
    },

    approveYieldAttestation: async (attestationId: number) => {
      assertPositiveInteger(attestationId, "attestationId");
      return rpc.transact(MUABASE_SERVICES.WAQF, "approveYieldAttestation", {
        attestation_id: attestationId,
      });
    },

    attestYieldAsAuditor: async (
      attestationIdOrArgs: number | { attestationId: number; domainBadge: string },
      domainBadge?: string,
    ) => {
      const attestationId =
        typeof attestationIdOrArgs === "number"
          ? attestationIdOrArgs
          : attestationIdOrArgs.attestationId;
      const badge =
        typeof attestationIdOrArgs === "number"
          ? domainBadge
          : attestationIdOrArgs.domainBadge;
      assertPositiveInteger(attestationId, "attestationId");
      if (!badge || badge.trim().length === 0) {
        throw new Error(
          "Explicit Parameter Required (waqf::attestYieldAsAuditor): domainBadge must be non-empty",
        );
      }
      return rpc.transact(MUABASE_SERVICES.WAQF, "attestYieldAsAuditor", {
        attestation_id: attestationId,
        domain_badge: badge.trim(),
      });
    },

    releasePeriodTranche: async (args: ReleasePeriodTrancheInput) => {
      assertPositiveInteger(args.endowmentId, "endowmentId");
      assertPositiveInteger(args.amount, "amount");
      return rpc.transact(MUABASE_SERVICES.WAQF, "releasePeriodTranche", {
        endowment_id: args.endowmentId,
        period_id: args.periodId,
        amount: args.amount,
        evidence_hash: assertValidSha256Commitment(args.evidenceHash, "evidenceHash"),
      });
    },
  };
}
