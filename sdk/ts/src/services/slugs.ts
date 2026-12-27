/**
 * Canonical Muabase Wasm service account slugs matching `#[psibase::service(name = ...)]`
 * and `spec/protocol-manifest.json`.
 *
 * Naming convention:
 * - Plural for countable collections: tokens, evals, claims, payrails, yields, creds, groups, producers
 * - Singular for uncountable protocols/subsystems: lease, escrow, riskpool, waqf, netting, custody, staged-tx, auth-delg
 */
export const MUABASE_SERVICES = {
  TOKENS: "tokens",
  LEASE: "lease",
  STAGED_TX: "staged-tx",
  EVALS: "evals",
  CLAIMS: "claims",
  RISKPOOL: "riskpool",
  PAYRAILS: "payrails",
  NETTING: "netting",
  YIELDS: "yields",
  AUTH_DELG: "auth-delg",
  CREDS: "creds",
  WAQF: "waqf",
  ESCROW: "escrow",
  CUSTODY: "custody",
  GROUPS: "groups",
  PRODUCERS: "producers",
} as const;

export type MuabaseServiceSlug = (typeof MUABASE_SERVICES)[keyof typeof MUABASE_SERVICES];
