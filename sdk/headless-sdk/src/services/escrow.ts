import type {
  CastTahkimVoteInput,
  CreateContractInput,
  CustodyMode,
  IntentPreview,
  RegisterTemplateInput,
} from "../types.js";
import type { MuabaseRpcTransport } from "../transport.js";
import {
  assertCustodyMode,
  assertPositiveInteger,
  assertValidSha256Commitment,
} from "../guards.js";
import { previewIntent } from "../intent.js";
import { MUABASE_SERVICES } from "./slugs.js";

export interface CreateContractSnakeInput {
  template_id: number;
  expected_template_hash: string;
  contractor: string;
  arbitrators: string[];
  milestone_amounts: number[];
  terms_commitment_hash: string;
  payment_token_id: number;
  custody_mode: CustodyMode;
  custodian?: string | null;
  intent_hash: string;
  funder?: string;
}

type AnyCreateContractInput = (CreateContractInput & { funder?: string }) | CreateContractSnakeInput;

function normalizeCreateContractArgs(raw: AnyCreateContractInput): {
  templateId: number;
  expectedTemplateHash: string;
  contractor: string;
  arbitrators: string[];
  milestoneAmounts: number[];
  termsCommitmentHash: string;
  paymentTokenId: number;
  custodyMode: CustodyMode;
  custodian: string | null;
  intentHash?: string;
  funder?: string;
} {
  const r = raw as Record<string, any>;
  const templateId = r.templateId ?? r.template_id;
  const expectedTemplateHash = r.expectedTemplateHash ?? r.expected_template_hash;
  const contractor = r.contractor;
  const arbitrators = r.arbitrators;
  const milestoneAmounts = r.milestoneAmounts ?? r.milestone_amounts;
  const termsCommitmentHash = r.termsCommitmentHash ?? r.terms_commitment_hash;
  const paymentTokenId = r.paymentTokenId ?? r.payment_token_id;
  const custodyMode = r.custodyMode ?? r.custody_mode;
  const custodian = r.custodian ?? null;
  const intentHash = r.intentHash ?? r.intent_hash;
  return {
    templateId,
    expectedTemplateHash,
    contractor,
    arbitrators,
    milestoneAmounts,
    termsCommitmentHash,
    paymentTokenId,
    custodyMode,
    custodian,
    intentHash,
    funder: r.funder,
  };
}

function validateCreateContractCommon(args: ReturnType<typeof normalizeCreateContractArgs>) {
  assertPositiveInteger(args.templateId, "templateId");
  if (!args.contractor || args.contractor.trim().length === 0) {
    throw new Error("contractor must be non-empty");
  }
  if (
    !Array.isArray(args.arbitrators) ||
    args.arbitrators.length < 3 ||
    args.arbitrators.length % 2 === 0
  ) {
    throw new Error("Tahkim panel requires an odd number of arbitrators >= 3");
  }
  if (args.arbitrators.some((a) => !a || a.trim().length === 0)) {
    throw new Error("arbitrators cannot contain empty account names");
  }
  if (new Set(args.arbitrators).size !== args.arbitrators.length) {
    throw new Error("Tahkim panel arbitrators must be distinct");
  }
  if (args.arbitrators.includes(args.contractor)) {
    throw new Error("Tahkim arbitrator cannot be the contractor");
  }
  if (args.custodian && args.arbitrators.includes(args.custodian)) {
    throw new Error("Tahkim arbitrator cannot be the custodian");
  }
  if (
    !Array.isArray(args.milestoneAmounts) ||
    args.milestoneAmounts.length === 0 ||
    args.milestoneAmounts.some((m) => !Number.isInteger(m) || m <= 0)
  ) {
    throw new Error("milestoneAmounts must contain positive integer amounts");
  }
  assertPositiveInteger(args.paymentTokenId, "paymentTokenId");
  assertCustodyMode(args.custodyMode);
  if (
    (args.custodyMode === "SHURA_CO_CUSTODY" || args.custodyMode === "WADIAH_TRUST") &&
    (!args.custodian || args.custodian.trim().length === 0)
  ) {
    throw new Error(`custodian is required for escrow custodyMode '${args.custodyMode}'`);
  }
  return {
    templateHash: assertValidSha256Commitment(args.expectedTemplateHash, "expectedTemplateHash"),
    termsHash: assertValidSha256Commitment(args.termsCommitmentHash, "termsCommitmentHash"),
  };
}

export function createEscrowNamespace(rpc: MuabaseRpcTransport) {
  const previewCreateContract = (
    raw: Omit<CreateContractInput, "intentHash"> | Omit<CreateContractSnakeInput, "intent_hash">,
  ): IntentPreview => {
    const args = normalizeCreateContractArgs(raw as AnyCreateContractInput);
    const { templateHash, termsHash } = validateCreateContractCommon(args);
    const totalAmount = args.milestoneAmounts.reduce((acc, m) => acc + m, 0);
    return previewIntent({
      service: MUABASE_SERVICES.ESCROW,
      action: "createContract",
      custodyMode: args.custodyMode,
      reversibility: "DISPUTE_FREEZABLE",
      params: {
        arbitrator_count: String(args.arbitrators.length),
        contractor: args.contractor,
        custodian: args.custodian ?? "",
        custody_mode: args.custodyMode,
        expected_template_hash: templateHash,
        milestone_count: String(args.milestoneAmounts.length),
        payment_token_id: String(args.paymentTokenId),
        template_id: String(args.templateId),
        terms_commitment_hash: termsHash,
        total_amount: String(totalAmount),
      },
      flows: [
        {
          from: args.funder ?? rpc.account,
          to: args.custodian ?? MUABASE_SERVICES.ESCROW,
          amount: totalAmount,
          compartment: "ESCROW_ADL",
        },
      ],
      systemGuarantees: [
        "Escrow funds stay segregated in ESCROW_ADL until milestone release or odd-panel Tahkim ruling.",
        "Any party may freeze unreleased milestones into dispute without silent fund expropriation.",
      ],
      userChoices: [
        "Funder and contractor lock milestone amounts, payment token, custody mode, and Tahkim arbitrators.",
      ],
    });
  };

  return {
    previewCreateContract,

    /**
     * Register a scholar-attested commercial contract template (`escrow::registerTemplate`).
     */
    registerTemplate: async (args: RegisterTemplateInput) => {
      if (!args.standardRef || args.standardRef.trim().length === 0) {
        throw new Error("standardRef must be non-empty");
      }
      return rpc.transact(MUABASE_SERVICES.ESCROW, "registerTemplate", {
        contract_kind: args.contractKind,
        template_hash: assertValidSha256Commitment(args.templateHash, "templateHash"),
        certificate_hash: assertValidSha256Commitment(args.certificateHash, "certificateHash"),
        standard_ref: args.standardRef,
      });
    },

    createContract: async (raw: AnyCreateContractInput) => {
      const args = normalizeCreateContractArgs(raw);
      const { templateHash, termsHash } = validateCreateContractCommon(args);
      if (!args.intentHash) {
        throw new Error("Explicit Parameter Required (escrow::createContract): intentHash is required");
      }
      const intentHash = assertValidSha256Commitment(args.intentHash, "intentHash");
      return rpc.transact(MUABASE_SERVICES.ESCROW, "createContract", {
        template_id: args.templateId,
        expected_template_hash: templateHash,
        contractor: args.contractor,
        arbitrators: args.arbitrators,
        milestone_amounts: args.milestoneAmounts,
        terms_commitment_hash: termsHash,
        payment_token_id: args.paymentTokenId,
        custody_mode: args.custodyMode,
        custodian: args.custodian ?? null,
        intent_hash: intentHash,
      });
    },

    fundEscrow: async (
      args: number | { contractId: number } | { contract_id: number },
    ) => {
      const contractId =
        typeof args === "number"
          ? args
          : "contractId" in args
            ? args.contractId
            : args.contract_id;
      assertPositiveInteger(contractId, "contractId");
      return rpc.transact(MUABASE_SERVICES.ESCROW, "fundEscrow", {
        contract_id: contractId,
      });
    },

    releaseMilestone: async (
      args:
        | { contractId: number; milestoneEvidenceHash: string }
        | { contract_id: number; milestone_evidence_hash: string },
    ) => {
      const contractId = "contractId" in args ? args.contractId : args.contract_id;
      const evidenceHash =
        "milestoneEvidenceHash" in args
          ? args.milestoneEvidenceHash
          : args.milestone_evidence_hash;
      assertPositiveInteger(contractId, "contractId");
      return rpc.transact(MUABASE_SERVICES.ESCROW, "releaseMilestone", {
        contract_id: contractId,
        milestone_evidence_hash: assertValidSha256Commitment(
          evidenceHash,
          "milestoneEvidenceHash",
        ),
      });
    },

    raiseDispute: async (
      args:
        | { contractId: number; evidenceCommitmentHash: string }
        | { contract_id: number; evidence_commitment_hash: string },
    ) => {
      const contractId = "contractId" in args ? args.contractId : args.contract_id;
      const evidenceHash =
        "evidenceCommitmentHash" in args
          ? args.evidenceCommitmentHash
          : args.evidence_commitment_hash;
      assertPositiveInteger(contractId, "contractId");
      return rpc.transact(MUABASE_SERVICES.ESCROW, "raiseDispute", {
        contract_id: contractId,
        evidence_commitment_hash: assertValidSha256Commitment(
          evidenceHash,
          "evidenceCommitmentHash",
        ),
      });
    },

    castTahkimVote: async (args: CastTahkimVoteInput) => {
      assertPositiveInteger(args.contractId, "contractId");
      return rpc.transact(MUABASE_SERVICES.ESCROW, "castTahkimVote", {
        contract_id: args.contractId,
        ruling_kind: args.rulingKind,
        funder_amount: args.funderAmount ?? 0,
        contractor_amount: args.contractorAmount ?? 0,
      });
    },
  };
}
