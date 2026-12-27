import type {
  B2BInvoiceRecord,
  BridgeLiquidityDesk,
  ListBridgeCorridorsFilter,
  RegisterBridgeLiquidityDeskInput,
} from "../types.js";
import type { MuabaseRpcTransport } from "../transport.js";
import {
  assertNonNegativeInteger,
  assertPositiveInteger,
  assertValidCorridorJurisdiction,
  assertValidSha256Commitment,
} from "../guards.js";
import { MUABASE_SERVICES } from "./slugs.js";

export function createNettingNamespace(rpc: MuabaseRpcTransport) {
  return {
    /**
     * Register a B2B trade invoice for zero-fee multilateral netting (`netting::registerInvoice`).
     */
    registerInvoice: async (args: {
      debtor: string;
      tokenId: number;
      grossAmount: { value: number };
      dueDateSec: number;
      invoiceHash: string;
    }): Promise<number> => {
      if (!args.debtor || args.debtor.trim().length === 0) {
        throw new Error("debtor must be non-empty");
      }
      assertPositiveInteger(args.tokenId, "tokenId");
      assertPositiveInteger(args.grossAmount?.value, "grossAmount.value");
      assertPositiveInteger(args.dueDateSec, "dueDateSec");
      const invoiceHash = assertValidSha256Commitment(args.invoiceHash, "invoiceHash");
      return rpc.transact<number>(MUABASE_SERVICES.NETTING, "registerInvoice", {
        debtor: args.debtor.trim(),
        token_id: args.tokenId,
        gross_amount: { value: args.grossAmount.value },
        due_date: new Date(args.dueDateSec * 1000).toISOString(),
        invoice_hash: invoiceHash,
      });
    },

    /**
     * Query a B2B invoice via `netting` GraphQL (`getInvoice`).
     */
    getInvoice: async (invoiceId: number): Promise<B2BInvoiceRecord | null> => {
      assertPositiveInteger(invoiceId, "invoiceId");
      const data = await rpc.query<{ getInvoice: B2BInvoiceRecord | null }>(
        MUABASE_SERVICES.NETTING,
        `query GetB2BInvoice($invoiceId: Int!) {
          getInvoice(invoiceId: $invoiceId) {
            invoiceId
            creditor
            debtor
            tokenId
            grossAmount {
              value
            }
            remainingBalance {
              value
            }
            dueDate
            invoiceHash
            settled
          }
        }`,
        { invoiceId },
      );
      return data.getInvoice ?? null;
    },

    /**
     * Execute bilateral B2B invoice set-off (Muqassah).
     * Wasm Service: "netting", Action: "executeBilateralNetting"
     */
    executeBilateralNetting: async (args: { invoice1Id: number; invoice2Id: number }) => {
      assertPositiveInteger(args.invoice1Id, "invoice1Id");
      assertPositiveInteger(args.invoice2Id, "invoice2Id");
      return rpc.transact(MUABASE_SERVICES.NETTING, "executeBilateralNetting", {
        invoice_1_id: args.invoice1Id,
        invoice_2_id: args.invoice2Id,
      });
    },

    /**
     * Compute audited counterparty Wajahah settlement credit limit (`netting::computeWajahahLimit`).
     */
    computeWajahahLimit: async (args: {
      nodeA: string;
      nodeB: string;
      settledVolume90d: { value: number };
      disputedVolume: { value: number };
      waqfReserve: { value: number };
      clearingAuditHash: string;
    }) => {
      if (!args.nodeA || args.nodeA.trim().length === 0) {
        throw new Error("nodeA must be non-empty");
      }
      if (!args.nodeB || args.nodeB.trim().length === 0) {
        throw new Error("nodeB must be non-empty");
      }
      if (args.nodeA === args.nodeB) {
        throw new Error("nodeA and nodeB must be distinct");
      }
      assertNonNegativeInteger(args.settledVolume90d.value, "settledVolume90d.value");
      assertNonNegativeInteger(args.disputedVolume.value, "disputedVolume.value");
      assertNonNegativeInteger(args.waqfReserve.value, "waqfReserve.value");
      const clearingAuditHash = assertValidSha256Commitment(
        args.clearingAuditHash,
        "clearingAuditHash",
      );
      return rpc.transact(MUABASE_SERVICES.NETTING, "computeWajahahLimit", {
        node_a: args.nodeA,
        node_b: args.nodeB,
        settled_volume_90d: { value: args.settledVolume90d.value },
        disputed_volume: { value: args.disputedVolume.value },
        waqf_reserve: { value: args.waqfReserve.value },
        clearing_audit_hash: clearingAuditHash,
      });
    },

    /**
     * Register a licensed bridge-country liquidity desk publishing non-custodial vaults.
     * Wasm Service: `"netting"`, Action: `"registerBridgeLiquidityDesk"`
     */
    registerBridgeLiquidityDesk: async (
      input: RegisterBridgeLiquidityDeskInput,
    ): Promise<{ deskId: number }> => {
      const corridorJurisdiction = assertValidCorridorJurisdiction(input.corridorJurisdiction);
      if (!input.deskLabel || input.deskLabel.trim().length === 0) {
        throw new Error("deskLabel must be non-empty");
      }
      assertPositiveInteger(input.maxPerTxUsdcCents, "maxPerTxUsdcCents");
      const licenseRegistryHash = assertValidSha256Commitment(
        input.licenseRegistryHash,
        "licenseRegistryHash",
      );
      const evmSafeAddress = input.evmSafeAddress ?? "";
      const btcTaprootDescriptor = input.btcTaprootDescriptor ?? "";
      const solanaSquadsPda = input.solanaSquadsPda ?? "";
      if (
        evmSafeAddress.trim().length === 0 &&
        btcTaprootDescriptor.trim().length === 0 &&
        solanaSquadsPda.trim().length === 0
      ) {
        throw new Error(
          "Non-Custodial Safe Harbor Violation: BridgeLiquidityDesk must publish at least one Safe, Taproot, or Squads multisig address",
        );
      }

      return rpc.transact(MUABASE_SERVICES.NETTING, "registerBridgeLiquidityDesk", {
        corridor_jurisdiction: corridorJurisdiction,
        desk_label: input.deskLabel,
        license_registry_hash: licenseRegistryHash,
        evm_safe_address: evmSafeAddress,
        btc_taproot_descriptor: btcTaprootDescriptor,
        solana_squads_pda: solanaSquadsPda,
        fx_spread_bps: input.fxSpreadBps,
        max_per_tx_usdc_cents: input.maxPerTxUsdcCents,
        sadaqah_fee_subsidy_supported: input.sadaqahFeeSubsidySupported ?? true,
      });
    },

    /**
     * Discover active licensed non-custodial bridge-country liquidity desks and live FX spreads.
     * Wasm Service: `"netting"`, GraphQL Query: `listBridgeCorridors`
     */
    listBridgeCorridors: async (
      filter: ListBridgeCorridorsFilter = {},
    ): Promise<BridgeLiquidityDesk[]> => {
      if (filter.corridorJurisdiction !== undefined) {
        assertValidCorridorJurisdiction(filter.corridorJurisdiction);
      }
      const data = await rpc.query<{ listBridgeCorridors: BridgeLiquidityDesk[] }>(
        MUABASE_SERVICES.NETTING,
        `query ListBridgeCorridors($corridorJurisdiction: String, $activeOnly: Boolean) {
          listBridgeCorridors(corridorJurisdiction: $corridorJurisdiction, activeOnly: $activeOnly) {
            deskId
            operator
            corridorJurisdiction
            deskLabel
            licenseRegistryHash
            evmSafeAddress
            btcTaprootDescriptor
            solanaSquadsPda
            fxSpreadBps
            maxPerTxUsdcCents
            sadaqahFeeSubsidySupported
            active
            lastUpdated
          }
        }`,
        {
          corridorJurisdiction: filter.corridorJurisdiction ?? null,
          activeOnly: filter.activeOnly ?? true,
        },
      );
      return data.listBridgeCorridors ?? [];
    },
  };
}
