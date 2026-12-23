import type { CustodyMode, IntentFlowLine, IntentPreview } from "../types.js";
import type { MuabaseRpcTransport } from "../transport.js";
import {
  BPS_DENOMINATOR,
  assertNonNegativeInteger,
  assertPositiveInteger,
  assertValidSha256Commitment,
  computeGovernedCommercialSplitCents,
} from "../guards.js";
import { previewIntent } from "../intent.js";
import { MUABASE_SERVICES } from "./slugs.js";

export interface CreateLeaseInput {
  lessor: string;
  tokenId: number;
  nftId?: number | null;
  durationSec: number;
  grossPayment: { value: number };
  paymentTokenId: number;
  preConditionEvidenceHash: string;
  isProgressiveBuyout?: boolean;
  buyoutEquityUnits?: { value: number };
  protocolSaasFeeBps: number;
  riskPoolFeeBps: number;
  custodianAccount: string;
  custodianFeeBps: number;
  charitySinkAccount: string;
  settleImmediately: boolean;
  intentHash: string;
}

export interface ProcessLateReturnInput {
  leaseId: number;
  actualCost: { value: number };
  lateDeterrentPenalty: { value: number };
  postConditionEvidenceHash: string;
  triageCaseId?: number | null;
  lesseeCoSigned: boolean;
}

function validateCreateLeaseCommon(args: Omit<CreateLeaseInput, "intentHash">) {
  if (!args.lessor || args.lessor.trim().length === 0) {
    throw new Error("lessor must be non-empty");
  }
  assertPositiveInteger(args.tokenId, "tokenId");
  assertPositiveInteger(args.durationSec, "durationSec");
  assertPositiveInteger(args.grossPayment?.value, "grossPayment.value");
  assertPositiveInteger(args.paymentTokenId, "paymentTokenId");
  if (!args.custodianAccount || args.custodianAccount.trim().length === 0) {
    throw new Error(
      "Explicit Parameter Required (lease::createLease): custodianAccount must be non-empty (silent 'custodian' default forbidden)",
    );
  }
  if (!args.charitySinkAccount || args.charitySinkAccount.trim().length === 0) {
    throw new Error(
      "Explicit Parameter Required (lease::createLease): charitySinkAccount must be non-empty",
    );
  }
  assertNonNegativeInteger(args.custodianFeeBps, "custodianFeeBps");
  const split = computeGovernedCommercialSplitCents(
    args.grossPayment.value,
    args.protocolSaasFeeBps,
    args.riskPoolFeeBps,
  );
  if (args.protocolSaasFeeBps + args.riskPoolFeeBps + args.custodianFeeBps > BPS_DENOMINATOR) {
    throw new Error(
      `Fee Cap Violation: protocolSaasFeeBps + riskPoolFeeBps + custodianFeeBps exceeds ${BPS_DENOMINATOR}`,
    );
  }
  if (typeof args.settleImmediately !== "boolean") {
    throw new Error(
      "Explicit Parameter Required (lease::createLease): settleImmediately boolean is required",
    );
  }
  const preConditionEvidenceHash = assertValidSha256Commitment(
    args.preConditionEvidenceHash,
    "preConditionEvidenceHash",
  );
  return { preConditionEvidenceHash, split };
}

export function createLeaseNamespace(rpc: MuabaseRpcTransport) {
  const previewCreateLease = (
    args: Omit<CreateLeaseInput, "intentHash"> & {
      lessee?: string;
      custodyMode?: CustodyMode;
    },
  ): IntentPreview => {
    const { preConditionEvidenceHash, split } = validateCreateLeaseCommon(args);
    const lessee = args.lessee ?? rpc.account;
    const custodianShareUnits = Math.floor(
      (args.grossPayment.value * args.custodianFeeBps) / BPS_DENOMINATOR,
    );
    const ownerNetUnits = split.ownerAmountCents - custodianShareUnits;

    const flows: IntentFlowLine[] = [
      {
        from: lessee,
        to: args.lessor,
        amount: ownerNetUnits,
        compartment: "WADIAH_DEPOSIT",
      },
    ];
    if (custodianShareUnits > 0) {
      flows.push({
        from: lessee,
        to: args.custodianAccount,
        amount: custodianShareUnits,
        compartment: "OPERATOR_OPS",
      });
    }
    if (split.riskPoolReserveCents > 0) {
      flows.push({
        from: lessee,
        to: MUABASE_SERVICES.RISKPOOL,
        amount: split.riskPoolReserveCents,
        compartment: "TAKAFUL_POOL",
      });
    }
    if (split.platformFeeCents > 0) {
      flows.push({
        from: lessee,
        to: MUABASE_SERVICES.PAYRAILS,
        amount: split.platformFeeCents,
        compartment: "OPERATOR_OPS",
      });
    }

    return previewIntent({
      service: MUABASE_SERVICES.LEASE,
      action: "createLease",
      custodyMode: args.custodyMode ?? "WADIAH_TRUST",
      reversibility: args.settleImmediately ? "REVERSIBLE" : "DISPUTE_FREEZABLE",
      params: {
        buyout_equity_units: String(args.buyoutEquityUnits?.value ?? 0),
        charity_sink_account: args.charitySinkAccount,
        custodian_account: args.custodianAccount,
        custodian_fee_bps: String(args.custodianFeeBps),
        duration_sec: String(args.durationSec),
        gross_payment: String(args.grossPayment.value),
        is_progressive_buyout: String(args.isProgressiveBuyout ?? false),
        lessor: args.lessor,
        nft_id: args.nftId !== undefined && args.nftId !== null ? String(args.nftId) : "",
        payment_token_id: String(args.paymentTokenId),
        pre_condition_evidence_hash: preConditionEvidenceHash,
        protocol_saas_fee_bps: String(args.protocolSaasFeeBps),
        risk_pool_fee_bps: String(args.riskPoolFeeBps),
        settle_immediately: String(args.settleImmediately),
        token_id: String(args.tokenId),
      },
      flows,
      systemGuarantees: [
        "Protocol SaaS fee capped at <= 500 bps (5.00%); late deterrent penalties route strictly to charitySinkAccount.",
        "Damage deductions exceeding 0 require lessee co-signature or dual-witness Claims triage case.",
      ],
      userChoices: [
        "Lessee and lessor explicitly set custodianAccount, charitySinkAccount, fee rates, and settleImmediately.",
      ],
    });
  };

  return {
    previewCreateLease,

    /**
     * Create a usufruct lease for P2P rental or dining booking (Ijarah al-Manafi').
     * Wasm Service: "lease", Action: "createLease"
     */
    createLease: async (args: CreateLeaseInput) => {
      const { preConditionEvidenceHash } = validateCreateLeaseCommon(args);
      const intentHash = assertValidSha256Commitment(args.intentHash, "intentHash");
      return rpc.transact(MUABASE_SERVICES.LEASE, "createLease", {
        lessor: args.lessor,
        token_id: args.tokenId,
        nft_id: args.nftId ?? null,
        duration_sec: args.durationSec,
        gross_payment: { value: args.grossPayment.value },
        payment_token_id: args.paymentTokenId,
        pre_condition_evidence_hash: preConditionEvidenceHash,
        is_progressive_buyout: args.isProgressiveBuyout ?? false,
        buyout_equity_units: { value: args.buyoutEquityUnits?.value ?? 0 },
        protocol_saas_fee_bps: args.protocolSaasFeeBps,
        risk_pool_fee_bps: args.riskPoolFeeBps,
        custodian_account: args.custodianAccount,
        custodian_fee_bps: args.custodianFeeBps,
        charity_sink_account: args.charitySinkAccount,
        settle_immediately: args.settleImmediately,
        intent_hash: intentHash,
      });
    },

    /**
     * Settle pending lease payment once custody/escrow conditions allow.
     * Wasm Service: "lease", Action: "settleLeasePayment"
     */
    settleLeasePayment: async (leaseId: number) => {
      assertPositiveInteger(leaseId, "leaseId");
      return rpc.transact(MUABASE_SERVICES.LEASE, "settleLeasePayment", {
        lease_id: leaseId,
      });
    },

    /**
     * Confirm clean item return or dining conclusion, releasing deposits.
     * Wasm Service: "lease", Action: "confirmCleanReturn"
     */
    confirmCleanReturn: async (args: { leaseId: number; postConditionEvidenceHash: string }) => {
      assertPositiveInteger(args.leaseId, "leaseId");
      const postConditionEvidenceHash = assertValidSha256Commitment(
        args.postConditionEvidenceHash,
        "postConditionEvidenceHash",
      );
      return rpc.transact(MUABASE_SERVICES.LEASE, "confirmCleanReturn", {
        lease_id: args.leaseId,
        post_condition_evidence_hash: postConditionEvidenceHash,
      });
    },

    /**
     * Process late return with direct restitution (requiring lessee co-sign or triageCaseId) and charity-routed deterrence.
     * Wasm Service: "lease", Action: "processLateReturn"
     */
    processLateReturn: async (args: ProcessLateReturnInput) => {
      assertPositiveInteger(args.leaseId, "leaseId");
      assertNonNegativeInteger(args.actualCost.value, "actualCost.value");
      assertNonNegativeInteger(args.lateDeterrentPenalty.value, "lateDeterrentPenalty.value");
      if (typeof args.lesseeCoSigned !== "boolean") {
        throw new Error(
          "Explicit Parameter Required (lease::processLateReturn): lesseeCoSigned boolean is required",
        );
      }
      if (args.actualCost.value > 0 && !args.lesseeCoSigned) {
        if (args.triageCaseId === undefined || args.triageCaseId === null || args.triageCaseId <= 0) {
          throw new Error(
            "Damage Restitution Guard: actualCost.value > 0 without lesseeCoSigned requires a positive triageCaseId",
          );
        }
        assertPositiveInteger(args.triageCaseId, "triageCaseId");
      } else if (args.triageCaseId !== undefined && args.triageCaseId !== null) {
        assertNonNegativeInteger(args.triageCaseId, "triageCaseId");
      }
      const postConditionEvidenceHash = assertValidSha256Commitment(
        args.postConditionEvidenceHash,
        "postConditionEvidenceHash",
      );
      return rpc.transact(MUABASE_SERVICES.LEASE, "processLateReturn", {
        lease_id: args.leaseId,
        actual_cost: { value: args.actualCost.value },
        late_deterrent_penalty: { value: args.lateDeterrentPenalty.value },
        post_condition_evidence_hash: postConditionEvidenceHash,
        triage_case_id: args.triageCaseId ?? null,
        lessee_co_signed: args.lesseeCoSigned,
      });
    },

    /**
     * Fetch a single lease record via `lease` GraphQL (`getLease`).
     */
    getLease: async (leaseId: number): Promise<Record<string, any> | null> => {
      assertPositiveInteger(leaseId, "leaseId");
      const data = await rpc.query<{ getLease: Record<string, any> | null }>(
        MUABASE_SERVICES.LEASE,
        `query GetLease($leaseId: Int!) {
          getLease(leaseId: $leaseId) {
            leaseId
            lessor
            lessee
            tokenId
            durationSec
            grossPayment {
              value
            }
            netOwnerAmount {
              value
            }
            status
            preConditionEvidenceHash
            postConditionEvidenceHash
            isProgressiveBuyout
          }
        }`,
        { leaseId },
      );
      return data.getLease ?? null;
    },

    /**
     * List leases for a lessor via `lease` GraphQL (`leasesByLessor`).
     */
    listLeasesByLessor: async (lessor: string): Promise<Record<string, any>[]> => {
      if (!lessor || lessor.trim().length === 0) {
        throw new Error("lessor must be non-empty");
      }
      const data = await rpc.query<{ leasesByLessor: Record<string, any>[] }>(
        MUABASE_SERVICES.LEASE,
        `query LeasesByLessor($lessor: String!) {
          leasesByLessor(lessor: $lessor) {
            leaseId
            lessor
            lessee
            tokenId
            durationSec
            grossPayment {
              value
            }
            netOwnerAmount {
              value
            }
            status
            preConditionEvidenceHash
            postConditionEvidenceHash
            isProgressiveBuyout
          }
        }`,
        { lessor: lessor.trim() },
      );
      return data.leasesByLessor ?? [];
    },

    /**
     * List leases for a lessee via `lease` GraphQL (`leasesByLessee`).
     */
    listLeasesByLessee: async (lessee: string): Promise<Record<string, any>[]> => {
      if (!lessee || lessee.trim().length === 0) {
        throw new Error("lessee must be non-empty");
      }
      const data = await rpc.query<{ leasesByLessee: Record<string, any>[] }>(
        MUABASE_SERVICES.LEASE,
        `query LeasesByLessee($lessee: String!) {
          leasesByLessee(lessee: $lessee) {
            leaseId
            lessor
            lessee
            tokenId
            durationSec
            grossPayment {
              value
            }
            netOwnerAmount {
              value
            }
            status
            preConditionEvidenceHash
            postConditionEvidenceHash
            isProgressiveBuyout
          }
        }`,
        { lessee: lessee.trim() },
      );
      return data.leasesByLessee ?? [];
    },
  };
}
