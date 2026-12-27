import type { MuabaseRpcTransport } from "../transport.js";
import { assertPositiveInteger, assertValidSha256Commitment } from "../guards.js";
import { MUABASE_SERVICES } from "./slugs.js";

/**
 * Soulbound domain competence credentials (Ikhtisas), issuer circles,
 * recall-based badge revocation, and anti-Sybil sponsored onboarding quotas ("creds").
 *
 * Numeric human trust_score / precision_score fields are permanently retired in Muabase.
 */
export function createCredsNamespace(rpc: MuabaseRpcTransport) {
  return {
    authorizeIssuer: async (args: { issuer: string; domain: string }) => {
      if (!args.issuer || args.issuer.trim().length === 0) {
        throw new Error("issuer must be non-empty");
      }
      if (!args.domain || args.domain.trim().length === 0) {
        throw new Error("domain must be non-empty");
      }
      return rpc.transact(MUABASE_SERVICES.CREDS, "authorizeIssuer", {
        issuer: args.issuer,
        domain: args.domain,
      });
    },

    authorizeIssuerCircle: async (args: { circleId: number; domain: string }) => {
      assertPositiveInteger(args.circleId, "circleId");
      if (!args.domain || args.domain.trim().length === 0) {
        throw new Error("domain must be non-empty");
      }
      return rpc.transact(MUABASE_SERVICES.CREDS, "authorizeIssuerCircle", {
        circle_id: args.circleId,
        domain: args.domain,
      });
    },

    revokeIssuer: async (args: { issuer: string; domain: string }) => {
      if (!args.issuer || args.issuer.trim().length === 0) {
        throw new Error("issuer must be non-empty");
      }
      if (!args.domain || args.domain.trim().length === 0) {
        throw new Error("domain must be non-empty");
      }
      return rpc.transact(MUABASE_SERVICES.CREDS, "revokeIssuer", {
        issuer: args.issuer,
        domain: args.domain,
      });
    },

    isAuthorizedIssuer: async (args: { issuer: string; domain: string }): Promise<boolean> => {
      if (!args.issuer || args.issuer.trim().length === 0) {
        throw new Error("issuer must be non-empty");
      }
      if (!args.domain || args.domain.trim().length === 0) {
        throw new Error("domain must be non-empty");
      }
      return rpc.transact<boolean>(MUABASE_SERVICES.CREDS, "isAuthorizedIssuer", {
        issuer: args.issuer,
        domain: args.domain,
      });
    },

    issueDomainBadge: async (args: {
      account: string;
      domain: string;
      certHash: string;
    }) => {
      if (!args.account || args.account.trim().length === 0) {
        throw new Error("account must be non-empty");
      }
      if (!args.domain || args.domain.trim().length === 0) {
        throw new Error("domain must be non-empty");
      }
      return rpc.transact(MUABASE_SERVICES.CREDS, "issueDomainBadge", {
        account: args.account,
        domain: args.domain,
        cert_hash: assertValidSha256Commitment(args.certHash, "certHash"),
      });
    },

    revokeDomainBadge: async (args: { account: string; domain: string }) => {
      if (!args.account || args.account.trim().length === 0) {
        throw new Error("account must be non-empty");
      }
      if (!args.domain || args.domain.trim().length === 0) {
        throw new Error("domain must be non-empty");
      }
      return rpc.transact(MUABASE_SERVICES.CREDS, "revokeDomainBadge", {
        account: args.account,
        domain: args.domain,
      });
    },

    revokeDomainBadgeByRecall: async (args: {
      account: string;
      domain: string;
      recallEvidenceDigest: string;
    }) => {
      if (!args.account || args.account.trim().length === 0) {
        throw new Error("account must be non-empty");
      }
      if (!args.domain || args.domain.trim().length === 0) {
        throw new Error("domain must be non-empty");
      }
      return rpc.transact(MUABASE_SERVICES.CREDS, "revokeDomainBadgeByRecall", {
        account: args.account,
        domain: args.domain,
        recall_evidence_digest: assertValidSha256Commitment(
          args.recallEvidenceDigest,
          "recallEvidenceDigest",
        ),
      });
    },

    hasDomainBadge: async (args: { account: string; domain: string }): Promise<boolean> => {
      if (!args.account || args.account.trim().length === 0) {
        throw new Error("account must be non-empty");
      }
      if (!args.domain || args.domain.trim().length === 0) {
        throw new Error("domain must be non-empty");
      }
      return rpc.transact<boolean>(MUABASE_SERVICES.CREDS, "hasDomainBadge", {
        account: args.account,
        domain: args.domain,
      });
    },

    configureSponsorPolicy: async (args: Record<string, any>) => {
      return rpc.transact(MUABASE_SERVICES.CREDS, "configureSponsorPolicy", args);
    },

    /**
     * Enables gasless sponsored user actions from human-friendly rate limits without
     * exposing raw nanosecond CPU or byte-quota math.
     */
    enableGaslessActions: async (args: {
      allowedActions: string[];
      requiredDomainBadge?: string | null;
      allowVoucherOnboarding: boolean;
      dailyActionsPerUser: number;
      maxDailySponsoredUsers?: number;
      totalSponsoredDays?: number;
      cpuNsPerAction?: number;
      maxStorageBytesPerAccount?: number;
      epochDurationSec?: number;
    }) => {
      if (!Array.isArray(args.allowedActions) || args.allowedActions.length === 0) {
        throw new Error("allowedActions must contain at least one '<service>::<method>' entry");
      }
      const allowedActions = args.allowedActions.map((a) => String(a).trim()).filter(Boolean);
      if (allowedActions.length !== args.allowedActions.length) {
        throw new Error("allowedActions entries must be non-empty '<service>::<method>' strings");
      }
      if (typeof args.allowVoucherOnboarding !== "boolean") {
        throw new Error("allowVoucherOnboarding boolean is required");
      }
      const badge = args.requiredDomainBadge?.trim() || null;
      if (!badge && !args.allowVoucherOnboarding) {
        throw new Error(
          "enableGaslessActions requires either requiredDomainBadge or allowVoucherOnboarding: true",
        );
      }
      assertPositiveInteger(args.dailyActionsPerUser, "dailyActionsPerUser");
      const cpuNsPerAction = assertPositiveInteger(
        args.cpuNsPerAction ?? 250_000,
        "cpuNsPerAction",
      );
      const maxDailyUsers = assertPositiveInteger(
        args.maxDailySponsoredUsers ?? 100,
        "maxDailySponsoredUsers",
      );
      const totalDays = assertPositiveInteger(args.totalSponsoredDays ?? 30, "totalSponsoredDays");
      const maxStorageBytes = assertPositiveInteger(
        args.maxStorageBytesPerAccount ?? 65_536,
        "maxStorageBytesPerAccount",
      );
      const epochDurationSec = assertPositiveInteger(
        args.epochDurationSec ?? 86_400,
        "epochDurationSec",
      );
      const maxCpuNsPerEpoch = args.dailyActionsPerUser * cpuNsPerAction;
      const epochBudgetCpuNs = maxCpuNsPerEpoch * maxDailyUsers;
      const totalBudgetCpuNs = epochBudgetCpuNs * totalDays;

      return rpc.transact(MUABASE_SERVICES.CREDS, "configureSponsorPolicy", {
        required_domain_badge: badge,
        allow_voucher_onboarding: args.allowVoucherOnboarding,
        allowed_actions: allowedActions,
        max_tx_per_epoch: args.dailyActionsPerUser,
        max_cpu_ns_per_epoch: maxCpuNsPerEpoch,
        max_storage_bytes_per_account: maxStorageBytes,
        epoch_duration_sec: epochDurationSec,
        epoch_budget_cpu_ns: epochBudgetCpuNs,
        total_budget_cpu_ns: totalBudgetCpuNs,
      });
    },

    authorizeSponsoredAction: async (args: Record<string, any>) => {
      return rpc.transact(MUABASE_SERVICES.CREDS, "authorizeSponsoredAction", args);
    },
  };
}
