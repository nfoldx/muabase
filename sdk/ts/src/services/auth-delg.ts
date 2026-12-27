import type { CustodyMode, IntentPreview } from "../types.js";
import type { MuabaseRpcTransport } from "../transport.js";
import {
  assertPositiveInteger,
  assertValidSha256Commitment,
} from "../guards.js";
import { previewIntent } from "../intent.js";
import { MUABASE_SERVICES } from "./slugs.js";

/**
 * Immutable Hifz Asl al-Waqf principal preservation lock, timelocked target migrations,
 * and scoped WebAuthn passkeys ("auth-delg").
 */
export interface EndowmentPolicyArgs {
  account: string;
  yieldAccount?: string;
  yield_account?: string;
  approvedInvestments?: string[];
  approved_investments?: string[];
  custodyMode?: CustodyMode;
}

export interface ProposeTargetMigrationArgs {
  account: string;
  newApprovedInvestments?: string[];
  new_approved_investments?: string[];
  scholarAttestationHash?: string;
  scholar_attestation_hash?: string;
  timelockSec?: number;
  timelock_sec?: number;
  custodyMode?: CustodyMode;
}

export interface RegisterPasskeyArgs {
  account: string;
  credentialIdHash?: string;
  credential_id_hash?: string;
  rpIdHash?: string;
  rp_id_hash?: string;
  pubkeySpki?: string;
  pubkey_spki?: string;
  allowedServices?: string[];
  allowed_services?: string[];
  recoveryAccount?: string;
  recovery_account?: string;
}

function normalizeEndowmentPolicyArgs(args: EndowmentPolicyArgs) {
  const account = args.account?.trim();
  const yieldAccount = (args.yieldAccount ?? args.yield_account)?.trim();
  const approvedInvestments = args.approvedInvestments ?? args.approved_investments;
  if (!account) {
    throw new Error("account must be non-empty");
  }
  if (!yieldAccount) {
    throw new Error("yieldAccount must be non-empty");
  }
  if (!Array.isArray(approvedInvestments) || approvedInvestments.length === 0) {
    throw new Error("approvedInvestments must contain at least one approved target");
  }
  return { account, yieldAccount, approvedInvestments };
}

export function createAuthDelgNamespace(rpc: MuabaseRpcTransport) {
  const previewSetEndowmentPolicy = (args: EndowmentPolicyArgs): IntentPreview => {
    const { account, yieldAccount, approvedInvestments } = normalizeEndowmentPolicyArgs(args);
    return previewIntent({
      service: MUABASE_SERVICES.AUTH_DELG,
      action: "setEndowmentPolicy",
      custodyMode: args.custodyMode ?? "WADIAH_TRUST",
      reversibility: "IRREVERSIBLE_CORPUS_LOCK",
      params: {
        account,
        approved_investments: approvedInvestments.join(","),
        yield_account: yieldAccount,
      },
      flows: [],
      systemGuarantees: [
        "Once locked, endowment corpus cannot be withdrawn; only distributable yield routes to yield_account.",
        "Future target migrations require scholar attestation + timelock waiting period.",
      ],
      userChoices: [
        "Founder selects initial approved investment targets and distributable yield destination.",
      ],
    });
  };

  const previewProposeTargetMigration = (args: ProposeTargetMigrationArgs): IntentPreview => {
    const account = args.account?.trim();
    const newInvestments = args.newApprovedInvestments ?? args.new_approved_investments;
    const rawScholarHash = args.scholarAttestationHash ?? args.scholar_attestation_hash ?? "";
    const timelockSec = args.timelockSec ?? args.timelock_sec ?? 0;
    if (!account) {
      throw new Error("account must be non-empty");
    }
    if (!Array.isArray(newInvestments) || newInvestments.length === 0) {
      throw new Error("newApprovedInvestments must contain at least one approved target");
    }
    const scholarHash = assertValidSha256Commitment(rawScholarHash, "scholarAttestationHash");
    assertPositiveInteger(timelockSec, "timelockSec");
    return previewIntent({
      service: MUABASE_SERVICES.AUTH_DELG,
      action: "proposeTargetMigration",
      custodyMode: args.custodyMode ?? "SHURA_CO_CUSTODY",
      reversibility: "TIMELOCKED_MIGRATION",
      params: {
        account,
        new_approved_investments: newInvestments.join(","),
        scholar_attestation_hash: scholarHash,
        timelock_sec: String(timelockSec),
      },
      flows: [],
      systemGuarantees: [
        "Target migration cannot take effect before timelock_sec expires.",
        "Requires non-zero scholar_attestation_hash commitment on-chain.",
      ],
      userChoices: [
        "Governance specifies replacement approved investment targets and timelock duration.",
      ],
    });
  };

  return {
    previewSetEndowmentPolicy,
    previewProposeTargetMigration,

    setEndowmentPolicy: async (
      args: EndowmentPolicyArgs & { intentHash?: string; intent_hash?: string },
    ) => {
      const { account, yieldAccount, approvedInvestments } = normalizeEndowmentPolicyArgs(args);
      const intentHash = assertValidSha256Commitment(
        args.intentHash ?? args.intent_hash ?? "",
        "intentHash",
      );
      return rpc.transact(MUABASE_SERVICES.AUTH_DELG, "setEndowmentPolicy", {
        account,
        yield_account: yieldAccount,
        approved_investments: approvedInvestments,
        intent_hash: intentHash,
      });
    },

    proposeTargetMigration: async (
      args: ProposeTargetMigrationArgs & { intentHash?: string; intent_hash?: string },
    ) => {
      const account = args.account?.trim();
      const newInvestments = args.newApprovedInvestments ?? args.new_approved_investments;
      const rawScholarHash = args.scholarAttestationHash ?? args.scholar_attestation_hash ?? "";
      const timelockSec = args.timelockSec ?? args.timelock_sec ?? 0;
      if (!account) {
        throw new Error("account must be non-empty");
      }
      if (!Array.isArray(newInvestments) || newInvestments.length === 0) {
        throw new Error("newApprovedInvestments must contain at least one approved target");
      }
      assertPositiveInteger(timelockSec, "timelockSec");
      return rpc.transact(MUABASE_SERVICES.AUTH_DELG, "proposeTargetMigration", {
        account,
        new_approved_investments: newInvestments,
        scholar_attestation_hash: assertValidSha256Commitment(
          rawScholarHash,
          "scholarAttestationHash",
        ),
        timelock_sec: timelockSec,
        intent_hash: assertValidSha256Commitment(
          args.intentHash ?? args.intent_hash ?? "",
          "intentHash",
        ),
      });
    },

    executeTargetMigration: async (args: { account: string }) => {
      if (!args.account || args.account.trim().length === 0) {
        throw new Error("account must be non-empty");
      }
      return rpc.transact(MUABASE_SERVICES.AUTH_DELG, "executeTargetMigration", {
        account: args.account,
      });
    },

    registerPasskey: async (args: RegisterPasskeyArgs) => {
      const account = args.account?.trim();
      const credentialIdHash = args.credentialIdHash ?? args.credential_id_hash ?? "";
      const rpIdHash = args.rpIdHash ?? args.rp_id_hash ?? "";
      const pubkeySpki = (args.pubkeySpki ?? args.pubkey_spki)?.trim();
      const allowedServices = args.allowedServices ?? args.allowed_services ?? [];
      const recoveryAccount = (args.recoveryAccount ?? args.recovery_account)?.trim();
      if (!account) {
        throw new Error("account must be non-empty");
      }
      if (!pubkeySpki) {
        throw new Error("pubkeySpki must be non-empty");
      }
      if (!recoveryAccount) {
        throw new Error("recoveryAccount must be non-empty");
      }
      if (recoveryAccount === account) {
        throw new Error("recoveryAccount must differ from account");
      }
      return rpc.transact(MUABASE_SERVICES.AUTH_DELG, "registerPasskey", {
        account,
        credential_id_hash: assertValidSha256Commitment(credentialIdHash, "credentialIdHash"),
        rp_id_hash: assertValidSha256Commitment(rpIdHash, "rpIdHash"),
        pubkey_spki: pubkeySpki,
        allowed_services: allowedServices,
        recovery_account: recoveryAccount,
      });
    },

    revokePasskey: async (args: {
      account: string;
      credentialIdHash?: string;
      credential_id_hash?: string;
    }) => {
      if (!args.account || args.account.trim().length === 0) {
        throw new Error("account must be non-empty");
      }
      return rpc.transact(MUABASE_SERVICES.AUTH_DELG, "revokePasskey", {
        account: args.account,
        credential_id_hash: assertValidSha256Commitment(
          args.credentialIdHash ?? args.credential_id_hash ?? "",
          "credentialIdHash",
        ),
      });
    },

    getEndowmentPolicy: async (account: string) => {
      const data = await rpc.query<{ endowmentPolicy: Record<string, any> | null }>(
        MUABASE_SERVICES.AUTH_DELG,
        `query EndowmentPolicy($account: String!) {
          endowmentPolicy(account: $account) {
            account
            distributable_yield_account
            approved_investment_targets
            intent_hash
            is_endowment
          }
        }`,
        { account },
      );
      return data.endowmentPolicy ?? null;
    },

    getEndowmentMigration: async (account: string) => {
      const data = await rpc.query<{ endowmentMigration: Record<string, any> | null }>(
        MUABASE_SERVICES.AUTH_DELG,
        `query EndowmentMigration($account: String!) {
          endowmentMigration(account: $account) {
            account
            new_approved_investments
            scholar_attestation_hash
            unlock_at_sec
            intent_hash
            executed
          }
        }`,
        { account },
      );
      return data.endowmentMigration ?? null;
    },

    listPasskeys: async (account: string) => {
      const data = await rpc.query<{ passkeys: { edges?: Array<{ node: Record<string, any> }> } | null }>(
        MUABASE_SERVICES.AUTH_DELG,
        `query ListPasskeys($account: String!) {
          passkeys(account: $account) {
            edges {
              node {
                account
                credential_id_hash
                rp_id_hash
                sign_count
                allowed_services
                recovery_account
                active
              }
            }
          }
        }`,
        { account },
      );
      return (data.passkeys?.edges ?? []).map((e) => e.node);
    },
  };
}
