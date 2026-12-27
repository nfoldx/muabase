import type {
  AccountBalanceRecord,
  CompartmentKind,
  CompartmentRecord,
  CustodianRecord,
  CustodyMode,
  CustodyPolicyRecord,
  IntentPreview,
  PrudentialSnapshotRecord,
  RecoveryKind,
  RecoveryRequestRecord,
} from "../types.js";
import type { MuabaseRpcTransport } from "../transport.js";
import {
  assertCompartmentKind,
  assertCustodyMode,
  assertNonNegativeInteger,
  assertPositiveInteger,
  assertRecoveryKind,
  assertValidSha256Commitment,
} from "../guards.js";
import { previewIntent } from "../intent.js";
import { MUABASE_SERVICES } from "./slugs.js";

/**
 * Segregated Amanah Custody, Shura Co-Custody, Proof-of-Reserve Solvency,
 * Interest Purification (Tathir -> charity), and Mirath / Timelocked Recovery ("custody").
 */
export function createCustodyNamespace(rpc: MuabaseRpcTransport) {
  const previewDeposit = (args: {
    custodian: string;
    compartment: CompartmentKind;
    assetId: number;
    amount: number;
    depositor?: string;
    custodyMode?: CustodyMode;
  }): IntentPreview => {
    assertCompartmentKind(args.compartment);
    assertNonNegativeInteger(args.assetId, "assetId");
    assertPositiveInteger(args.amount, "amount");
    if (!args.custodian || args.custodian.trim().length === 0) {
      throw new Error("custodian must be non-empty");
    }
    return previewIntent({
      service: MUABASE_SERVICES.CUSTODY,
      action: "deposit",
      custodyMode: args.custodyMode ?? "WADIAH_TRUST",
      reversibility: "REVERSIBLE",
      params: {
        amount: String(args.amount),
        asset_id: String(args.assetId),
        compartment: args.compartment,
        custodian: args.custodian,
      },
      flows: [
        {
          from: args.depositor ?? "caller",
          to: args.custodian,
          amount: args.amount,
          compartment: args.compartment,
        },
      ],
      systemGuarantees: [
        "Balance credited strictly inside designated segregated compartment; zero commingling.",
        "Deposits fail closed if compartment reserve attestation is stale or in shortfall.",
      ],
      userChoices: [
        "User may withdraw available balance or initiate unilateral exit under custody policy.",
      ],
    });
  };

  const previewWithdraw = (args: {
    custodian: string;
    compartment: CompartmentKind;
    assetId: number;
    amount: number;
    recipient?: string;
    custodyMode?: CustodyMode;
  }): IntentPreview => {
    assertCompartmentKind(args.compartment);
    assertNonNegativeInteger(args.assetId, "assetId");
    assertPositiveInteger(args.amount, "amount");
    if (!args.custodian || args.custodian.trim().length === 0) {
      throw new Error("custodian must be non-empty");
    }
    return previewIntent({
      service: MUABASE_SERVICES.CUSTODY,
      action: "withdraw",
      custodyMode: args.custodyMode ?? "WADIAH_TRUST",
      reversibility: "REVERSIBLE",
      params: {
        amount: String(args.amount),
        asset_id: String(args.assetId),
        compartment: args.compartment,
        custodian: args.custodian,
      },
      flows: [
        {
          from: args.custodian,
          to: args.recipient ?? "caller",
          amount: args.amount,
          compartment: args.compartment,
        },
      ],
      systemGuarantees: [
        "Withdrawal verifies 100% compartment solvency before releasing segregated balance.",
      ],
      userChoices: [
        "Caller chooses withdrawal amount and target compartment.",
      ],
    });
  };

  const previewTransferCompartment = (args: {
    custodian: string;
    fromCompartment: CompartmentKind;
    toCompartment: CompartmentKind;
    assetId: number;
    amount: number;
    custodyMode?: CustodyMode;
  }): IntentPreview => {
    assertCompartmentKind(args.fromCompartment);
    assertCompartmentKind(args.toCompartment);
    if (args.fromCompartment === args.toCompartment) {
      throw new Error("fromCompartment and toCompartment must differ");
    }
    assertNonNegativeInteger(args.assetId, "assetId");
    assertPositiveInteger(args.amount, "amount");
    if (!args.custodian || args.custodian.trim().length === 0) {
      throw new Error("custodian must be non-empty");
    }
    return previewIntent({
      service: MUABASE_SERVICES.CUSTODY,
      action: "transferCompartment",
      custodyMode: args.custodyMode ?? "WADIAH_TRUST",
      reversibility: "REVERSIBLE",
      params: {
        amount: String(args.amount),
        asset_id: String(args.assetId),
        custodian: args.custodian,
        from_compartment: args.fromCompartment,
        to_compartment: args.toCompartment,
      },
      flows: [
        {
          from: `${args.custodian}/${args.fromCompartment}`,
          to: `${args.custodian}/${args.toCompartment}`,
          amount: args.amount,
          compartment: args.toCompartment,
        },
      ],
      systemGuarantees: [
        "Cross-compartment transfer enforces Zakat/Waqf/Escrow segregation invariants.",
        "Liability totals conserve across source and destination compartments.",
      ],
      userChoices: [
        "Caller selects source and destination compartments within custodian ledger.",
      ],
    });
  };

  const previewSetCustodyPolicy = (args: {
    mode: CustodyMode;
    custodian?: string | null;
    guardianCircleId?: number | null;
    timelockSec: number;
    mirathDirectiveHash?: string | null;
  }): IntentPreview => {
    assertCustodyMode(args.mode);
    assertNonNegativeInteger(args.timelockSec, "timelockSec");
    if (args.mode === "SHURA_CO_CUSTODY") {
      if (!args.custodian || args.custodian.trim().length === 0) {
        throw new Error("custodian is required for SHURA_CO_CUSTODY");
      }
      if (args.guardianCircleId === undefined || args.guardianCircleId === null) {
        throw new Error("guardianCircleId is required for SHURA_CO_CUSTODY");
      }
      assertPositiveInteger(args.guardianCircleId, "guardianCircleId");
      assertPositiveInteger(args.timelockSec, "timelockSec");
    }
    if (args.mode === "WADIAH_TRUST" && (!args.custodian || args.custodian.trim().length === 0)) {
      throw new Error("custodian is required for WADIAH_TRUST");
    }
    const mirathHash = args.mirathDirectiveHash
      ? assertValidSha256Commitment(args.mirathDirectiveHash, "mirathDirectiveHash")
      : "";
    return previewIntent({
      service: MUABASE_SERVICES.CUSTODY,
      action: "setCustodyPolicy",
      custodyMode: args.mode,
      reversibility:
        args.mode === "SHURA_CO_CUSTODY" ? "TIMELOCKED_MIGRATION" : "REVERSIBLE",
      params: {
        custodian: args.custodian ?? "",
        guardian_circle_id:
          args.guardianCircleId !== undefined && args.guardianCircleId !== null
            ? String(args.guardianCircleId)
            : "",
        mirath_directive_hash: mirathHash,
        mode: args.mode,
        timelock_sec: String(args.timelockSec),
      },
      flows: [],
      systemGuarantees: [
        "No silent custodian fallback; unilateral user exit remains available after timelock.",
        "Recovery requires explicit multi-party approval matching selected CustodyMode.",
      ],
      userChoices: [
        "Account holder selects SELF_CUSTODY, SHURA_CO_CUSTODY, or WADIAH_TRUST and optional Mirath directive.",
      ],
    });
  };

  return {
    previewDeposit,
    previewWithdraw,
    previewTransferCompartment,
    previewSetCustodyPolicy,

    registerCustodian: async (args: { label: string; licenseRegistryHash: string }) => {
      if (!args.label || args.label.trim().length === 0) {
        throw new Error("label must be non-empty");
      }
      return rpc.transact(MUABASE_SERVICES.CUSTODY, "registerCustodian", {
        label: args.label,
        license_registry_hash: assertValidSha256Commitment(
          args.licenseRegistryHash,
          "licenseRegistryHash",
        ),
      });
    },

    openCompartment: async (args: {
      compartment: CompartmentKind;
      assetId: number;
      maxAttestationAgeSec: number;
    }) => {
      assertCompartmentKind(args.compartment);
      assertNonNegativeInteger(args.assetId, "assetId");
      assertPositiveInteger(args.maxAttestationAgeSec, "maxAttestationAgeSec");
      return rpc.transact(MUABASE_SERVICES.CUSTODY, "openCompartment", {
        compartment: args.compartment,
        asset_id: args.assetId,
        max_attestation_age_sec: args.maxAttestationAgeSec,
      });
    },

    deposit: async (args: {
      custodian: string;
      compartment: CompartmentKind;
      assetId: number;
      amount: number;
      intentHash: string;
    }) => {
      if (!args.custodian || args.custodian.trim().length === 0) {
        throw new Error("custodian must be non-empty");
      }
      assertCompartmentKind(args.compartment);
      assertNonNegativeInteger(args.assetId, "assetId");
      assertPositiveInteger(args.amount, "amount");
      return rpc.transact(MUABASE_SERVICES.CUSTODY, "deposit", {
        custodian: args.custodian,
        compartment: args.compartment,
        asset_id: args.assetId,
        amount: args.amount,
        intent_hash: assertValidSha256Commitment(args.intentHash, "intentHash"),
      });
    },

    withdraw: async (args: {
      custodian: string;
      compartment: CompartmentKind;
      assetId: number;
      amount: number;
      intentHash: string;
    }) => {
      if (!args.custodian || args.custodian.trim().length === 0) {
        throw new Error("custodian must be non-empty");
      }
      assertCompartmentKind(args.compartment);
      assertNonNegativeInteger(args.assetId, "assetId");
      assertPositiveInteger(args.amount, "amount");
      return rpc.transact(MUABASE_SERVICES.CUSTODY, "withdraw", {
        custodian: args.custodian,
        compartment: args.compartment,
        asset_id: args.assetId,
        amount: args.amount,
        intent_hash: assertValidSha256Commitment(args.intentHash, "intentHash"),
      });
    },

    transferCompartment: async (args: {
      custodian: string;
      fromCompartment: CompartmentKind;
      toCompartment: CompartmentKind;
      assetId: number;
      amount: number;
      intentHash: string;
    }) => {
      if (!args.custodian || args.custodian.trim().length === 0) {
        throw new Error("custodian must be non-empty");
      }
      assertCompartmentKind(args.fromCompartment);
      assertCompartmentKind(args.toCompartment);
      if (args.fromCompartment === args.toCompartment) {
        throw new Error("fromCompartment and toCompartment must differ");
      }
      assertNonNegativeInteger(args.assetId, "assetId");
      assertPositiveInteger(args.amount, "amount");
      return rpc.transact(MUABASE_SERVICES.CUSTODY, "transferCompartment", {
        custodian: args.custodian,
        from_compartment: args.fromCompartment,
        to_compartment: args.toCompartment,
        asset_id: args.assetId,
        amount: args.amount,
        intent_hash: assertValidSha256Commitment(args.intentHash, "intentHash"),
      });
    },

    lockEscrowBalance: async (args: {
      custodian: string;
      assetId: number;
      contractId: number;
      payer: string;
      amount: number;
    }) => {
      if (!args.custodian || args.custodian.trim().length === 0) {
        throw new Error("custodian must be non-empty");
      }
      if (!args.payer || args.payer.trim().length === 0) {
        throw new Error("payer must be non-empty");
      }
      assertNonNegativeInteger(args.assetId, "assetId");
      assertPositiveInteger(args.contractId, "contractId");
      assertPositiveInteger(args.amount, "amount");
      return rpc.transact(MUABASE_SERVICES.CUSTODY, "lockEscrowBalance", {
        custodian: args.custodian,
        asset_id: args.assetId,
        contract_id: args.contractId,
        payer: args.payer,
        amount: args.amount,
      });
    },

    releaseEscrowBalance: async (args: {
      custodian: string;
      assetId: number;
      contractId: number;
      recipient: string;
      amount: number;
    }) => {
      if (!args.custodian || args.custodian.trim().length === 0) {
        throw new Error("custodian must be non-empty");
      }
      if (!args.recipient || args.recipient.trim().length === 0) {
        throw new Error("recipient must be non-empty");
      }
      assertNonNegativeInteger(args.assetId, "assetId");
      assertPositiveInteger(args.contractId, "contractId");
      assertPositiveInteger(args.amount, "amount");
      return rpc.transact(MUABASE_SERVICES.CUSTODY, "releaseEscrowBalance", {
        custodian: args.custodian,
        asset_id: args.assetId,
        contract_id: args.contractId,
        recipient: args.recipient,
        amount: args.amount,
      });
    },

    assertCompartmentSolvent: async (args: {
      custodian: string;
      compartment: CompartmentKind;
      assetId: number;
    }) => {
      if (!args.custodian || args.custodian.trim().length === 0) {
        throw new Error("custodian must be non-empty");
      }
      assertCompartmentKind(args.compartment);
      assertNonNegativeInteger(args.assetId, "assetId");
      return rpc.transact(MUABASE_SERVICES.CUSTODY, "assertCompartmentSolvent", {
        custodian: args.custodian,
        compartment: args.compartment,
        asset_id: args.assetId,
      });
    },

    attestReserve: async (args: {
      custodian: string;
      compartment: CompartmentKind;
      assetId: number;
      verifiedReserve: number;
      proofHash: string;
    }) => {
      if (!args.custodian || args.custodian.trim().length === 0) {
        throw new Error("custodian must be non-empty");
      }
      assertCompartmentKind(args.compartment);
      assertNonNegativeInteger(args.assetId, "assetId");
      assertNonNegativeInteger(args.verifiedReserve, "verifiedReserve");
      return rpc.transact(MUABASE_SERVICES.CUSTODY, "attestReserve", {
        custodian: args.custodian,
        compartment: args.compartment,
        asset_id: args.assetId,
        verified_reserve: args.verifiedReserve,
        proof_hash: assertValidSha256Commitment(args.proofHash, "proofHash"),
      });
    },

    purifyFloatInterest: async (args: {
      custodian: string;
      assetId: number;
      amount: number;
      statementHash: string;
    }) => {
      if (!args.custodian || args.custodian.trim().length === 0) {
        throw new Error("custodian must be non-empty");
      }
      assertNonNegativeInteger(args.assetId, "assetId");
      assertPositiveInteger(args.amount, "amount");
      return rpc.transact(MUABASE_SERVICES.CUSTODY, "purifyFloatInterest", {
        custodian: args.custodian,
        asset_id: args.assetId,
        amount: args.amount,
        statement_hash: assertValidSha256Commitment(args.statementHash, "statementHash"),
      });
    },

    setCustodyPolicy: async (args: {
      mode: CustodyMode;
      custodian?: string | null;
      guardianCircleId?: number | null;
      timelockSec: number;
      mirathDirectiveHash?: string | null;
      intentHash: string;
    }) => {
      assertCustodyMode(args.mode);
      assertNonNegativeInteger(args.timelockSec, "timelockSec");
      if (args.mode === "SHURA_CO_CUSTODY") {
        if (!args.custodian || args.custodian.trim().length === 0) {
          throw new Error("custodian is required for SHURA_CO_CUSTODY");
        }
        if (args.guardianCircleId === undefined || args.guardianCircleId === null) {
          throw new Error("guardianCircleId is required for SHURA_CO_CUSTODY");
        }
        assertPositiveInteger(args.guardianCircleId, "guardianCircleId");
        assertPositiveInteger(args.timelockSec, "timelockSec");
      }
      if (args.mode === "WADIAH_TRUST" && (!args.custodian || args.custodian.trim().length === 0)) {
        throw new Error("custodian is required for WADIAH_TRUST");
      }
      return rpc.transact(MUABASE_SERVICES.CUSTODY, "setCustodyPolicy", {
        mode: args.mode,
        custodian: args.custodian ?? null,
        guardian_circle_id: args.guardianCircleId ?? null,
        timelock_sec: args.timelockSec,
        mirath_directive_hash: args.mirathDirectiveHash
          ? assertValidSha256Commitment(args.mirathDirectiveHash, "mirathDirectiveHash")
          : null,
        intent_hash: assertValidSha256Commitment(args.intentHash, "intentHash"),
      });
    },

    proposeRecovery: async (args: {
      account: string;
      kind: RecoveryKind;
      newController: string;
      evidenceHash: string;
    }) => {
      if (!args.account || args.account.trim().length === 0) {
        throw new Error("account must be non-empty");
      }
      assertRecoveryKind(args.kind);
      if (!args.newController || args.newController.trim().length === 0) {
        throw new Error("newController must be non-empty");
      }
      if (args.newController === args.account) {
        throw new Error("newController must differ from account");
      }
      return rpc.transact(MUABASE_SERVICES.CUSTODY, "proposeRecovery", {
        account: args.account,
        kind: args.kind,
        new_controller: args.newController,
        evidence_hash: assertValidSha256Commitment(args.evidenceHash, "evidenceHash"),
      });
    },

    approveRecovery: async (requestId: number) => {
      assertPositiveInteger(requestId, "requestId");
      return rpc.transact(MUABASE_SERVICES.CUSTODY, "approveRecovery", {
        request_id: requestId,
      });
    },

    executeRecovery: async (requestId: number) => {
      assertPositiveInteger(requestId, "requestId");
      return rpc.transact(MUABASE_SERVICES.CUSTODY, "executeRecovery", {
        request_id: requestId,
      });
    },

    getCustodian: async (account: string): Promise<CustodianRecord | null> => {
      const data = await rpc.query<{ custodian: CustodianRecord | null }>(
        MUABASE_SERVICES.CUSTODY,
        `query Custodian($account: String!) {
          custodian(account: $account) {
            account
            label
            licenseRegistryHash
            active
            registeredAt
          }
        }`,
        { account },
      );
      return data.custodian ?? null;
    },

    listCustodians: async (): Promise<CustodianRecord[]> => {
      const data = await rpc.query<{ custodians: CustodianRecord[] }>(
        MUABASE_SERVICES.CUSTODY,
        `query ListCustodians {
          custodians {
            account
            label
            licenseRegistryHash
            active
            registeredAt
          }
        }`,
      );
      return data.custodians ?? [];
    },

    getCompartment: async (
      custodian: string,
      compartment: CompartmentKind,
      assetId: number,
    ): Promise<CompartmentRecord | null> => {
      assertCompartmentKind(compartment);
      assertNonNegativeInteger(assetId, "assetId");
      const data = await rpc.query<{ compartment: CompartmentRecord | null }>(
        MUABASE_SERVICES.CUSTODY,
        `query Compartment($custodian: String!, $compartment: String!, $assetId: Int!) {
          compartment(custodian: $custodian, compartment: $compartment, assetId: $assetId) {
            custodian
            compartment
            assetId
            totalLiabilities
            maxAttestationAgeSec
            status
            lastVerifiedReserve
            lastAttestedAt
            lastProofHash
          }
        }`,
        { custodian, compartment, assetId },
      );
      return data.compartment ?? null;
    },

    listCompartments: async (custodian: string): Promise<CompartmentRecord[]> => {
      const data = await rpc.query<{ compartments: CompartmentRecord[] }>(
        MUABASE_SERVICES.CUSTODY,
        `query ListCompartments($custodian: String!) {
          compartments(custodian: $custodian) {
            custodian
            compartment
            assetId
            totalLiabilities
            maxAttestationAgeSec
            status
            lastVerifiedReserve
            lastAttestedAt
            lastProofHash
          }
        }`,
        { custodian },
      );
      return data.compartments ?? [];
    },

    getAccountBalance: async (
      custodian: string,
      compartment: CompartmentKind,
      assetId: number,
      owner: string,
    ): Promise<AccountBalanceRecord | null> => {
      assertCompartmentKind(compartment);
      assertNonNegativeInteger(assetId, "assetId");
      const data = await rpc.query<{ accountBalance: AccountBalanceRecord | null }>(
        MUABASE_SERVICES.CUSTODY,
        `query AccountBalance($custodian: String!, $compartment: String!, $assetId: Int!, $owner: String!) {
          accountBalance(custodian: $custodian, compartment: $compartment, assetId: $assetId, owner: $owner) {
            custodian
            compartment
            assetId
            owner
            balance
          }
        }`,
        { custodian, compartment, assetId, owner },
      );
      return data.accountBalance ?? null;
    },

    getCustodyPolicy: async (account: string): Promise<CustodyPolicyRecord | null> => {
      const data = await rpc.query<{ custodyPolicy: CustodyPolicyRecord | null }>(
        MUABASE_SERVICES.CUSTODY,
        `query CustodyPolicy($account: String!) {
          custodyPolicy(account: $account) {
            account
            mode
            custodian
            guardianCircleId
            timelockSec
            mirathDirectiveHash
            intentHash
          }
        }`,
        { account },
      );
      return data.custodyPolicy ?? null;
    },

    getRecoveryRequest: async (requestId: number): Promise<RecoveryRequestRecord | null> => {
      assertPositiveInteger(requestId, "requestId");
      const data = await rpc.query<{ recoveryRequest: RecoveryRequestRecord | null }>(
        MUABASE_SERVICES.CUSTODY,
        `query RecoveryRequest($requestId: Int!) {
          recoveryRequest(requestId: $requestId) {
            requestId
            account
            kind
            proposer
            newController
            evidenceHash
            guardianApproved
            custodianApproved
            userApproved
            createdAt
            unlockAt
            executed
          }
        }`,
        { requestId },
      );
      return data.recoveryRequest ?? null;
    },

    getPrudentialSnapshot: async (
      custodian: string,
      compartment: CompartmentKind,
      assetId: number,
    ): Promise<PrudentialSnapshotRecord | null> => {
      assertCompartmentKind(compartment);
      assertNonNegativeInteger(assetId, "assetId");
      const data = await rpc.query<{ prudentialSnapshot: PrudentialSnapshotRecord | null }>(
        MUABASE_SERVICES.CUSTODY,
        `query PrudentialSnapshot($custodian: String!, $compartment: String!, $assetId: Int!) {
          prudentialSnapshot(custodian: $custodian, compartment: $compartment, assetId: $assetId) {
            custodian
            compartment
            assetId
            solvencyStatus
            totalLiabilities
            verifiedReserve
            zeroComminglingEnforced
            totalPurifiedToCharity
            lastAttestedAt
            receiptLeafHash
          }
        }`,
        { custodian, compartment, assetId },
      );
      return data.prudentialSnapshot ?? null;
    },
  };
}
