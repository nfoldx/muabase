import type {
  CorridorConservation,
  CreateBountyPayoutSplitInput,
  CreateZakatRemittanceSplitInput,
  CustodyMode,
  IntentFlowLine,
  IntentPreview,
  SettlementTrack,
  ZakatRemittanceIntent,
} from "../types.js";
import type { MuabaseRpcTransport } from "../transport.js";
import {
  assertNamespace,
  assertPositiveInteger,
  assertSettlementTrack,
  assertValidCorridorJurisdiction,
  assertValidSha256Commitment,
  assertZakatTamlikSplitInvariant,
  computeGovernedCommercialSplitCents,
} from "../guards.js";
import { previewIntent } from "../intent.js";
import { MUABASE_SERVICES } from "./slugs.js";

export interface GenerateSplitIntentInput {
  leaseId: number;
  railType: string;
  grossAmountCents: number;
  lenderAccount: string;
  saasFeeBps: number;
  riskPoolFeeBps: number;
  settlementTrack: SettlementTrack;
  intentHash: string;
}

export function createPayrailsNamespace(rpc: MuabaseRpcTransport) {
  const previewSplitIntent = (
    args: Omit<GenerateSplitIntentInput, "intentHash"> & {
      payer?: string;
      riskPoolAccount?: string;
      saasAccount?: string;
      custodyMode?: CustodyMode;
    },
  ): IntentPreview => {
    assertPositiveInteger(args.leaseId, "leaseId");
    const settlementTrack = assertSettlementTrack(args.settlementTrack);
    if (!args.lenderAccount || args.lenderAccount.trim().length === 0) {
      throw new Error("lenderAccount must be non-empty");
    }
    const split = computeGovernedCommercialSplitCents(
      args.grossAmountCents,
      args.saasFeeBps,
      args.riskPoolFeeBps,
    );
    const payer = args.payer ?? rpc.account;
    const flows: IntentFlowLine[] = [
      {
        from: payer,
        to: args.lenderAccount,
        amount: split.ownerAmountCents,
        compartment: "WADIAH_DEPOSIT",
      },
    ];
    if (split.riskPoolReserveCents > 0) {
      flows.push({
        from: payer,
        to: args.riskPoolAccount ?? MUABASE_SERVICES.RISKPOOL,
        amount: split.riskPoolReserveCents,
        compartment: "TAKAFUL_POOL",
      });
    }
    if (split.platformFeeCents > 0) {
      flows.push({
        from: payer,
        to: args.saasAccount ?? MUABASE_SERVICES.PAYRAILS,
        amount: split.platformFeeCents,
        compartment: "OPERATOR_OPS",
      });
    }
    return previewIntent({
      service: MUABASE_SERVICES.PAYRAILS,
      action: "generateSplitIntent",
      custodyMode:
        args.custodyMode ??
        (settlementTrack === "CUSTODIAL_ATOMIC" ? "WADIAH_TRUST" : "SELF_CUSTODY"),
      reversibility: "REVERSIBLE",
      params: {
        gross_amount_cents: String(args.grossAmountCents),
        lease_id: String(args.leaseId),
        lender_account: args.lenderAccount,
        rail_type: args.railType,
        risk_pool_fee_bps: String(args.riskPoolFeeBps),
        saas_fee_bps: String(args.saasFeeBps),
        settlement_track: settlementTrack,
      },
      flows,
      systemGuarantees: [
        "Governed SaaS fee is capped at <= 500 bps (5.00%) and conservation holds to the exact cent.",
        "Integer rounding remainder always credits ownerAmountCents.",
      ],
      userChoices: [
        "Caller specifies explicit saasFeeBps, riskPoolFeeBps, railType, and settlementTrack.",
      ],
    });
  };

  const previewZakatRemittanceSplit = (
    input: Omit<CreateZakatRemittanceSplitInput, "intentHash"> & {
      donor?: string;
      custodyMode?: CustodyMode;
    },
  ): IntentPreview => {
    const recipientCommitmentHash = assertValidSha256Commitment(
      input.recipientCommitmentHash,
      "recipientCommitmentHash",
    );
    const corridorJurisdiction = assertValidCorridorJurisdiction(input.corridorJurisdiction);
    if (!input.recipientBridgeVault || input.recipientBridgeVault.trim().length === 0) {
      throw new Error(
        "recipientBridgeVault must be a non-empty Safe, Taproot, Squads, or licensed bridge address",
      );
    }
    // Validate invariants with a sentinel placeholder only for pre-flight computation before intentHash exists
    const placeholderIntentHash = "0x" + "11".repeat(32);
    const {
      mode,
      zakatPrincipalAmount,
      sadaqahTipAmount,
      protocolFeeDeduction,
      settlementTrack,
    } = assertZakatTamlikSplitInvariant({
      ...input,
      intentHash: placeholderIntentHash,
    });

    const params: Record<string, string> = {
      attestation_id: String(input.attestationId),
      corridor_jurisdiction: corridorJurisdiction,
      mode,
      protocol_fee_deduction: String(protocolFeeDeduction),
      recipient_commitment_hash: recipientCommitmentHash,
      sadaqah_tip_amount: String(sadaqahTipAmount),
      settlement_track: settlementTrack,
      zakat_principal_amount: String(zakatPrincipalAmount),
    };
    if (input.infraOpsVault && input.infraOpsVault.trim().length > 0) {
      params.infra_ops_vault = input.infraOpsVault.trim();
    }

    const donor = input.donor ?? rpc.account;
    const flows: IntentFlowLine[] = [
      {
        from: donor,
        to: input.recipientBridgeVault,
        amount: zakatPrincipalAmount - protocolFeeDeduction,
        compartment: mode === "ZAKAT_TAMLIK_100" ? "ZAKAT_TRUST" : "WADIAH_DEPOSIT",
      },
    ];
    if (sadaqahTipAmount > 0 && input.infraOpsVault) {
      flows.push({
        from: donor,
        to: input.infraOpsVault.trim(),
        amount: sadaqahTipAmount,
        compartment: "OPERATOR_OPS",
      });
    }

    return previewIntent({
      service: MUABASE_SERVICES.PAYRAILS,
      action: "createZakatRemittanceSplit",
      custodyMode:
        input.custodyMode ??
        (settlementTrack === "CUSTODIAL_ATOMIC" ? "WADIAH_TRUST" : "SELF_CUSTODY"),
      reversibility: "REVERSIBLE",
      params,
      flows,
      systemGuarantees:
        mode === "ZAKAT_TAMLIK_100"
          ? [
              "Zakat Tamlik invariant guarantees 100% principal delivery with 0 protocol fee deduction.",
              "Optional Sadaqah ops tip routes strictly separately from principal and never to 'charity'.",
            ]
          : ["Explicit commercial split parameters verified against conservation rules."],
      userChoices: [
        "Donor specifies corridorJurisdiction, settlementTrack, optional Sadaqah tip, and destination vault.",
      ],
    });
  };

  const previewBountyPayoutSplit = (
    input: Omit<CreateBountyPayoutSplitInput, "intentHash"> & { custodyMode?: CustodyMode },
  ): IntentPreview => {
    const namespace = assertNamespace(input.namespace);
    assertPositiveInteger(input.attestationId, "attestationId");
    assertPositiveInteger(input.bountyId, "bountyId");
    assertPositiveInteger(input.payoutAmountCents, "payoutAmountCents");
    if (!input.recipientVault || input.recipientVault.trim().length === 0) {
      throw new Error("recipientVault must be a non-empty destination");
    }
    const deliverableDigest = assertValidSha256Commitment(
      input.deliverableDigest,
      "deliverableDigest",
    );
    const settlementTrack = assertSettlementTrack(input.settlementTrack);
    return previewIntent({
      service: MUABASE_SERVICES.PAYRAILS,
      action: "createBountyPayoutSplit",
      custodyMode:
        input.custodyMode ??
        (settlementTrack === "CUSTODIAL_ATOMIC" ? "WADIAH_TRUST" : "SELF_CUSTODY"),
      reversibility: "REVERSIBLE",
      params: {
        attestation_id: String(input.attestationId),
        bounty_id: String(input.bountyId),
        deliverable_digest: deliverableDigest,
        namespace,
        payout_amount_cents: String(input.payoutAmountCents),
        rail_type: input.railType,
        recipient_vault: input.recipientVault.trim(),
        settlement_track: settlementTrack,
      },
      flows: [
        {
          from: namespace,
          to: input.recipientVault.trim(),
          amount: input.payoutAmountCents,
          compartment: "WADIAH_DEPOSIT",
        },
      ],
      systemGuarantees: [
        "Bounty payout is gated by an attested evidence quorum and deducts zero protocol fee.",
      ],
      userChoices: [
        "Caller specifies recipientVault, payoutAmountCents, railType, and settlementTrack.",
      ],
    });
  };

  return {
    previewSplitIntent,
    previewZakatRemittanceSplit,
    previewBountyPayoutSplit,

    /**
     * Generate governed multi-party split intent (SaaS fee <= 500 bps / Risk Pool / Owner remainder).
     * Wasm Service: "payrails", Action: "generateSplitIntent"
     */
    generateSplitIntent: async (args: GenerateSplitIntentInput) => {
      assertPositiveInteger(args.leaseId, "leaseId");
      if (!args.lenderAccount || args.lenderAccount.trim().length === 0) {
        throw new Error("lenderAccount must be non-empty");
      }
      computeGovernedCommercialSplitCents(
        args.grossAmountCents,
        args.saasFeeBps,
        args.riskPoolFeeBps,
      );
      const settlementTrack = assertSettlementTrack(args.settlementTrack);
      const intentHash = assertValidSha256Commitment(args.intentHash, "intentHash");
      return rpc.transact(MUABASE_SERVICES.PAYRAILS, "generateSplitIntent", {
        lease_id: args.leaseId,
        rail_type: args.railType,
        gross_amount_cents: args.grossAmountCents,
        lender_account: args.lenderAccount,
        saas_fee_bps: args.saasFeeBps,
        risk_pool_fee_bps: args.riskPoolFeeBps,
        settlement_track: settlementTrack,
        intent_hash: intentHash,
      });
    },

    /**
     * Confirm external settlement of a commercial split intent with cryptographic settlement proof.
     * Wasm Service: "payrails", Action: "confirmSettlement"
     */
    confirmSettlement: async (args: {
      intentId: number;
      externalTxRef: string;
      settlementProofHash: string;
    }) => {
      assertPositiveInteger(args.intentId, "intentId");
      if (!args.externalTxRef || args.externalTxRef.trim().length === 0) {
        throw new Error("externalTxRef must be non-empty");
      }
      const settlementProofHash = assertValidSha256Commitment(
        args.settlementProofHash,
        "settlementProofHash",
      );
      return rpc.transact(MUABASE_SERVICES.PAYRAILS, "confirmSettlement", {
        intent_id: args.intentId,
        external_tx_ref: args.externalTxRef,
        settlement_proof_hash: settlementProofHash,
      });
    },

    /**
     * Generate a Zakat *Tamlik* (`ZAKAT_TAMLIK_100`) or Humanitarian Corridor split intent.
     * Wasm Service: `"payrails"`, Action: `"createZakatRemittanceSplit"`
     */
    createZakatRemittanceSplit: async (
      input: CreateZakatRemittanceSplitInput,
    ): Promise<ZakatRemittanceIntent & { intentId: number }> => {
      const recipientCommitmentHash = assertValidSha256Commitment(
        input.recipientCommitmentHash,
        "recipientCommitmentHash",
      );
      const corridorJurisdiction = assertValidCorridorJurisdiction(input.corridorJurisdiction);
      if (!input.recipientBridgeVault || input.recipientBridgeVault.trim().length === 0) {
        throw new Error(
          "recipientBridgeVault must be a non-empty non-custodial Safe, Taproot, Squads, or licensed bridge address",
        );
      }
      const {
        mode,
        zakatPrincipalAmount,
        sadaqahTipAmount,
        protocolFeeDeduction,
        settlementTrack,
        intentHash,
      } = assertZakatTamlikSplitInvariant(input);

      return rpc.transact(MUABASE_SERVICES.PAYRAILS, "createZakatRemittanceSplit", {
        attestation_id: input.attestationId,
        mode,
        rail_type: input.railType,
        corridor_jurisdiction: corridorJurisdiction,
        recipient_bridge_vault: input.recipientBridgeVault,
        infra_ops_vault: input.infraOpsVault ?? null,
        zakat_principal_amount: zakatPrincipalAmount,
        sadaqah_tip_amount: sadaqahTipAmount,
        protocol_fee_deduction: protocolFeeDeduction,
        recipient_commitment_hash: recipientCommitmentHash,
        settlement_track: settlementTrack,
        intent_hash: intentHash,
      });
    },

    /**
     * Confirm external settlement of a Zakat / Humanitarian remittance split with cryptographic proof hash.
     * Wasm Service: `"payrails"`, Action: `"confirmRemittanceSettlement"`
     */
    confirmRemittanceSettlement: async (args: {
      intentId: number;
      externalTxRef: string;
      settlementProofHash: string;
    }): Promise<{
      intentId: number;
      settled: boolean;
      externalTxRef: string;
      settlementProofHash: string;
    }> => {
      assertPositiveInteger(args.intentId, "intentId");
      if (!args.externalTxRef || args.externalTxRef.trim().length === 0) {
        throw new Error("externalTxRef settlement confirmation reference must be non-empty");
      }
      const settlementProofHash = assertValidSha256Commitment(
        args.settlementProofHash,
        "settlementProofHash",
      );
      return rpc.transact(MUABASE_SERVICES.PAYRAILS, "confirmRemittanceSettlement", {
        intent_id: args.intentId,
        external_tx_ref: args.externalTxRef,
        settlement_proof_hash: settlementProofHash,
      });
    },

    /**
     * Query aggregate conservation totals for a humanitarian corridor (zero PII).
     * Wasm Service: `"payrails"`, GraphQL Query: `corridorConservation`
     */
    getCorridorConservation: async (corridorJurisdiction: string): Promise<CorridorConservation> => {
      assertValidCorridorJurisdiction(corridorJurisdiction);
      const data = await rpc.query<{ corridorConservation: CorridorConservation }>(
        MUABASE_SERVICES.PAYRAILS,
        `query CorridorConservation($corridorJurisdiction: String!) {
          corridorConservation(corridorJurisdiction: $corridorJurisdiction) {
            corridorJurisdiction
            settledCount
            totalPrincipalDelivered
            totalSadaqahTips
            totalFeesDeducted
          }
        }`,
        { corridorJurisdiction },
      );
      return data.corridorConservation;
    },

    /**
     * Emit a quorum-gated, zero-fee bounty payout intent (`payrails::createBountyPayoutSplit`).
     */
    createBountyPayoutSplit: async (input: CreateBountyPayoutSplitInput) => {
      const namespace = assertNamespace(input.namespace);
      assertPositiveInteger(input.attestationId, "attestationId");
      assertPositiveInteger(input.bountyId, "bountyId");
      assertPositiveInteger(input.payoutAmountCents, "payoutAmountCents");
      if (!input.recipientVault || input.recipientVault.trim().length === 0) {
        throw new Error("recipientVault must be a non-empty destination");
      }
      const deliverableDigest = assertValidSha256Commitment(
        input.deliverableDigest,
        "deliverableDigest",
      );
      const settlementTrack = assertSettlementTrack(input.settlementTrack);
      const intentHash = assertValidSha256Commitment(input.intentHash, "intentHash");
      return rpc.transact(MUABASE_SERVICES.PAYRAILS, "createBountyPayoutSplit", {
        attestation_id: input.attestationId,
        namespace,
        bounty_id: input.bountyId,
        rail_type: input.railType,
        recipient_vault: input.recipientVault.trim(),
        payout_amount_cents: input.payoutAmountCents,
        deliverable_digest: deliverableDigest,
        settlement_track: settlementTrack,
        intent_hash: intentHash,
      });
    },
  };
}
