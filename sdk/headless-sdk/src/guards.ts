import type {
  CompartmentKind,
  CreateZakatRemittanceSplitInput,
  CustodyMode,
  RecoveryKind,
  SettlementTrack,
  SolvencyStatus,
  YieldSmoothingBandInput,
  YieldSmoothingBandResult,
} from "./types.js";

const SHA256_HEX_RE = /^(?:0x)?([0-9a-fA-F]{64})$/;
const ZERO_SHA256_HEX = "0".repeat(64);
const ISO_CORRIDOR_RE = /^[A-Z]{2}$/;
const PSIBASE_ACCOUNT_RE = /^[a-z][a-z0-9-]{0,17}$/;

export const BPS_DENOMINATOR = 10_000;
export const DEFAULT_SAAS_FEE_BPS = 300;
export const DEFAULT_RISK_POOL_FEE_BPS = 400;
export const MAX_GOVERNED_SAAS_FEE_BPS = 500;

export function assertPositiveInteger(value: number, fieldName: string): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${fieldName} must be a positive integer`);
  }
  return value;
}

export function assertNonNegativeInteger(value: number, fieldName: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${fieldName} must be a non-negative integer`);
  }
  return value;
}

export function assertTangibleRatioBps(tangibleRatioBps: number): number {
  if (!Number.isInteger(tangibleRatioBps) || tangibleRatioBps < 5100 || tangibleRatioBps > BPS_DENOMINATOR) {
    throw new Error(
      `Bay' al-Dayn Violation: tangibleRatioBps (${tangibleRatioBps}) must be between 5100 and ${BPS_DENOMINATOR} (51%–100% tangible asset floor)`,
    );
  }
  return tangibleRatioBps;
}

export function assertWitnessQuorum(witnessQuorum: number, minQuorum = 2): number {
  if (!Number.isInteger(witnessQuorum) || witnessQuorum < minQuorum) {
    throw new Error(
      `Bayyinah Violation: Dual-witness quorum invariant requires witnessQuorum >= ${minQuorum}, got ${witnessQuorum}`,
    );
  }
  return witnessQuorum;
}

/**
 * Client-side Zero-PII guard: ensures `digestHex` is an exact, non-zero 32-byte SHA-256 hex string
 * (`0x`-prefixed or 64 raw hex chars) and never plaintext beneficiary PII.
 */
export function assertValidSha256Commitment(
  digestHex: string,
  fieldName = "recipientCommitmentHash",
): string {
  if (typeof digestHex !== "string") {
    throw new Error(
      `PII Guard Violation: ${fieldName} must be an exact 32-byte (64-hex-char) SHA-256 digest; plaintext PII is strictly forbidden`,
    );
  }
  const match = SHA256_HEX_RE.exec(digestHex);
  if (!match) {
    throw new Error(
      `PII Guard Violation: ${fieldName} must be an exact 32-byte (64-hex-char) SHA-256 digest; plaintext PII is strictly forbidden`,
    );
  }
  const rawHex = match[1].toLowerCase();
  if (rawHex === ZERO_SHA256_HEX) {
    throw new Error(
      `PII Guard Violation: ${fieldName} cannot be an uninitialized all-zero 32-byte digest`,
    );
  }
  return `0x${rawHex}`;
}

export function assertNamespace(namespace: string): string {
  const trimmed = typeof namespace === "string" ? namespace.trim() : "";
  if (!PSIBASE_ACCOUNT_RE.test(trimmed)) {
    throw new Error(
      `namespace '${namespace}' must be a valid Psibase account name (1-18 lowercase letters, digits, or hyphens starting with a letter)`,
    );
  }
  return trimmed;
}

export function assertNonEmptyEvidenceDigests(
  digests: string[],
  fieldName = "evidenceDigests",
): string[] {
  if (!Array.isArray(digests) || digests.length === 0) {
    throw new Error(`${fieldName} must contain at least one non-zero 32-byte SHA-256 digest`);
  }
  return digests.map((d, i) => assertValidSha256Commitment(d, `${fieldName}[${i}]`));
}

export function assertDistinctCandidateDigests(digests: string[]): string[] {
  if (!Array.isArray(digests) || digests.length < 2) {
    throw new Error("candidateDigests must contain at least 2 distinct non-zero 32-byte SHA-256 artifact digests");
  }
  const normalized = digests.map((d, i) =>
    assertValidSha256Commitment(d, `candidateDigests[${i}]`),
  );
  if (new Set(normalized).size !== normalized.length) {
    throw new Error("candidateDigests must not contain duplicate artifact digests");
  }
  return normalized;
}

/**
 * Client-side corridor code guard: enforces uppercase ISO-3166-1 alpha-2 bridge codes (e.g. `"TR"`, `"AE"`, `"UA"`, `"UZ"`).
 */
export function assertValidCorridorJurisdiction(corridor: string): string {
  if (!ISO_CORRIDOR_RE.test(corridor)) {
    throw new Error(
      `PII & Compliance Violation: corridorJurisdiction '${corridor}' must be a 2-letter uppercase ISO-3166-1 alpha-2 bridge code (e.g. TR, AE, UA, UZ)`,
    );
  }
  return corridor;
}

export function assertSettlementTrack(track: string): SettlementTrack {
  if (track !== "CUSTODIAL_ATOMIC" && track !== "EXTERNAL_ATTESTED") {
    throw new Error(
      `Settlement Track Violation: settlementTrack must be 'CUSTODIAL_ATOMIC' or 'EXTERNAL_ATTESTED', got '${String(track)}'`,
    );
  }
  return track;
}

const VALID_COMPARTMENTS = new Set<string>([
  "WADIAH_DEPOSIT",
  "ZAKAT_TRUST",
  "WAQF_CORPUS",
  "TAKAFUL_POOL",
  "ESCROW_ADL",
  "OPERATOR_OPS",
  "CHARITY_SINK",
]);

export function assertCompartmentKind(kind: string): CompartmentKind {
  if (!VALID_COMPARTMENTS.has(kind)) {
    throw new Error(`Invalid Custody CompartmentKind '${String(kind)}'`);
  }
  return kind as CompartmentKind;
}

export function assertCustodyMode(mode: string): CustodyMode {
  if (mode !== "SELF_CUSTODY" && mode !== "SHURA_CO_CUSTODY" && mode !== "WADIAH_TRUST") {
    throw new Error(
      `Invalid CustodyMode '${String(mode)}': expected SELF_CUSTODY | SHURA_CO_CUSTODY | WADIAH_TRUST`,
    );
  }
  return mode;
}

export function assertRecoveryKind(kind: string): RecoveryKind {
  if (kind !== "LOST_KEY" && kind !== "MIRATH_ESTATE" && kind !== "UNILATERAL_USER_EXIT") {
    throw new Error(
      `Invalid RecoveryKind '${String(kind)}': expected LOST_KEY | MIRATH_ESTATE | UNILATERAL_USER_EXIT`,
    );
  }
  return kind;
}

/**
 * Ensures required fields are explicitly provided by the caller without silent protocol defaults.
 */
export function assertNoSilentDefaults<T extends object>(
  input: T,
  requiredFields: ReadonlyArray<keyof T & string>,
  context = "Action",
): T {
  const missing: string[] = [];
  const record = input as Record<string, unknown>;
  for (const field of requiredFields) {
    const val = record[field];
    if (val === undefined || val === null) {
      missing.push(field);
    } else if (typeof val === "string" && val.trim().length === 0) {
      missing.push(field);
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `Explicit Parameter Required (${context}): missing required field(s) [${missing.join(", ")}] — silent protocol defaults are forbidden`,
    );
  }
  return input;
}

/**
 * Client-side *Tamlik* principal conservation guard:
 * - Forbids silent `mode` fallback (caller must pass `"ZAKAT_TAMLIK_100"` or `"COMMERCIAL_93_4_3"`).
 * - Requires explicit `settlementTrack` and non-zero `intentHash`.
 * - Rejects any attempt to deduct protocol fees, gas, or FX spread from `zakatPrincipalAmount`
 *   when `mode === "ZAKAT_TAMLIK_100"`.
 * - Rejects omitted or `"charity"` `infraOpsVault` when `sadaqahTipAmount > 0`.
 */
export function assertZakatTamlikSplitInvariant(input: CreateZakatRemittanceSplitInput): {
  mode: "COMMERCIAL_93_4_3" | "ZAKAT_TAMLIK_100";
  zakatPrincipalAmount: number;
  sadaqahTipAmount: number;
  protocolFeeDeduction: number;
  settlementTrack: SettlementTrack;
  intentHash: string;
} {
  if (input.mode !== "ZAKAT_TAMLIK_100" && input.mode !== "COMMERCIAL_93_4_3") {
    throw new Error(
      `Explicit Parameter Required: mode must be explicitly 'ZAKAT_TAMLIK_100' or 'COMMERCIAL_93_4_3' (no silent default), got '${String(input.mode)}'`,
    );
  }
  const mode = input.mode;
  const settlementTrack = assertSettlementTrack(input.settlementTrack);
  const intentHash = assertValidSha256Commitment(input.intentHash, "intentHash");

  const zakatPrincipalAmount = input.zakatPrincipalAmount;
  const sadaqahTipAmount = input.sadaqahTipAmount ?? 0;
  const protocolFeeDeduction = input.protocolFeeDeduction ?? 0;

  if (!Number.isInteger(zakatPrincipalAmount) || zakatPrincipalAmount <= 0) {
    throw new Error("zakatPrincipalAmount must be a positive integer in minor token units");
  }
  if (!Number.isInteger(sadaqahTipAmount) || sadaqahTipAmount < 0) {
    throw new Error("sadaqahTipAmount must be a non-negative integer in minor token units");
  }
  if (!Number.isInteger(protocolFeeDeduction) || protocolFeeDeduction < 0) {
    throw new Error("protocolFeeDeduction must be a non-negative integer in minor token units");
  }
  if (mode === "ZAKAT_TAMLIK_100" && protocolFeeDeduction > 0) {
    throw new Error(
      `Tamlik Violation: ZAKAT_TAMLIK_100 strictly forbids deducting any protocol fee, gas, or FX spread (${protocolFeeDeduction}) from zakatPrincipalAmount (${zakatPrincipalAmount})`,
    );
  }
  if (mode === "COMMERCIAL_93_4_3" && protocolFeeDeduction >= zakatPrincipalAmount) {
    throw new Error(
      `protocolFeeDeduction (${protocolFeeDeduction}) must be strictly less than zakatPrincipalAmount (${zakatPrincipalAmount})`,
    );
  }
  if (sadaqahTipAmount > 0) {
    const opsVault = typeof input.infraOpsVault === "string" ? input.infraOpsVault.trim() : "";
    if (!opsVault) {
      throw new Error(
        "Explicit Parameter Required: infraOpsVault is required when sadaqahTipAmount > 0",
      );
    }
    if (opsVault.toLowerCase() === "charity") {
      throw new Error(
        "Sadaqah Separation Violation: infraOpsVault cannot be 'charity' when sadaqahTipAmount > 0",
      );
    }
  }

  return {
    mode,
    zakatPrincipalAmount,
    sadaqahTipAmount,
    protocolFeeDeduction,
    settlementTrack,
    intentHash,
  };
}

/**
 * Pure deterministic Zakat/Sadaqah corridor split preview helper with zero silent defaults.
 */
export function computeZakatTamlikSplit(input: CreateZakatRemittanceSplitInput): {
  mode: "COMMERCIAL_93_4_3" | "ZAKAT_TAMLIK_100";
  recipientAmount: number;
  sadaqahTipAmount: number;
  protocolFeeDeduction: number;
  totalDonorOutflow: number;
} {
  const checked = assertZakatTamlikSplitInvariant(input);
  const recipientAmount = checked.zakatPrincipalAmount - checked.protocolFeeDeduction;
  return {
    mode: checked.mode,
    recipientAmount,
    sadaqahTipAmount: checked.sadaqahTipAmount,
    protocolFeeDeduction: checked.protocolFeeDeduction,
    totalDonorOutflow: checked.zakatPrincipalAmount + checked.sadaqahTipAmount,
  };
}

/**
 * Governed commercial integer split matching `muabase_core::compute_governed_commercial_split`.
 * Caps SaaS fee at `MAX_GOVERNED_SAAS_FEE_BPS` (`500` bps = 5%) and assigns truncation remainder to `ownerAmountCents`.
 */
export function computeGovernedCommercialSplitCents(
  grossAmountCents: number,
  saasFeeBps: number,
  riskPoolFeeBps: number,
): {
  ownerAmountCents: number;
  riskPoolReserveCents: number;
  platformFeeCents: number;
} {
  assertPositiveInteger(grossAmountCents, "grossAmountCents");
  assertNonNegativeInteger(saasFeeBps, "saasFeeBps");
  assertNonNegativeInteger(riskPoolFeeBps, "riskPoolFeeBps");
  if (saasFeeBps > MAX_GOVERNED_SAAS_FEE_BPS) {
    throw new Error(
      `Governed Fee Violation: saasFeeBps (${saasFeeBps}) exceeds MAX_GOVERNED_SAAS_FEE_BPS (${MAX_GOVERNED_SAAS_FEE_BPS})`,
    );
  }
  if (saasFeeBps + riskPoolFeeBps > BPS_DENOMINATOR) {
    throw new Error(
      `Governed Fee Violation: saasFeeBps (${saasFeeBps}) + riskPoolFeeBps (${riskPoolFeeBps}) exceeds ${BPS_DENOMINATOR}`,
    );
  }

  const gross = BigInt(grossAmountCents);
  const denom = BigInt(BPS_DENOMINATOR);
  const platformFeeCents = Number((gross * BigInt(saasFeeBps)) / denom);
  const riskPoolReserveCents = Number((gross * BigInt(riskPoolFeeBps)) / denom);
  const ownerAmountCents = grossAmountCents - platformFeeCents - riskPoolReserveCents;
  return { ownerAmountCents, riskPoolReserveCents, platformFeeCents };
}

/**
 * Default 93% / 4% / 3% governed commercial split matching `computeGovernedCommercialSplitCents(gross, 300, 400)`.
 */
export function computeCommercialSplitCents(grossAmountCents: number): {
  ownerAmountCents: number;
  riskPoolReserveCents: number;
  platformFeeCents: number;
} {
  return computeGovernedCommercialSplitCents(
    grossAmountCents,
    DEFAULT_SAAS_FEE_BPS,
    DEFAULT_RISK_POOL_FEE_BPS,
  );
}

/**
 * Evaluates compartment reserve solvency matching `muabase_core::custody::evaluate_solvency`.
 */
export function evaluateSolvencyStatus(params: {
  totalLiabilities: number;
  verifiedReserve?: number | null;
  lastAttestedAtSec?: number | null;
  nowSec: number;
  maxAttestationAgeSec: number;
}): SolvencyStatus {
  assertNonNegativeInteger(params.totalLiabilities, "totalLiabilities");
  assertNonNegativeInteger(params.nowSec, "nowSec");
  assertPositiveInteger(params.maxAttestationAgeSec, "maxAttestationAgeSec");

  if (params.totalLiabilities === 0) {
    return "SOLVENT";
  }
  if (params.verifiedReserve === undefined || params.verifiedReserve === null || params.lastAttestedAtSec === undefined || params.lastAttestedAtSec === null) {
    return "FROZEN_STALE";
  }
  assertNonNegativeInteger(params.verifiedReserve, "verifiedReserve");
  assertNonNegativeInteger(params.lastAttestedAtSec, "lastAttestedAtSec");

  if (params.verifiedReserve < params.totalLiabilities) {
    return "FROZEN_SHORTFALL";
  }
  if (params.nowSec > params.lastAttestedAtSec + params.maxAttestationAgeSec) {
    return "FROZEN_STALE";
  }
  return "SOLVENT";
}

/**
 * Scales integer minor-unit cents into exact `{ value }` token units at the target precision
 * (defaults to Muabase's 4-decimal settlement precision: `$1.00` = `100` cents -> `{ value: 10000 }`).
 */
export function centsToQuantity(cents: number, precision = 4): { value: number } {
  assertNonNegativeInteger(cents, "cents");
  if (!Number.isInteger(precision) || precision < 2 || precision > 8) {
    throw new Error(`precision must be an integer between 2 and 8, got ${precision}`);
  }
  const value = cents * 10 ** (precision - 2);
  if (!Number.isSafeInteger(value)) {
    throw new Error("Scaled token quantity exceeds Number.MAX_SAFE_INTEGER");
  }
  return { value };
}

function floorDivBigInt(numerator: bigint, denominator: bigint): number {
  const q = numerator / denominator;
  const rem = numerator % denominator;
  return Number(rem < 0n ? q - 1n : q);
}

/**
 * Computes integer-exact yield smoothing across a `[targetYieldMinBps, targetYieldMaxBps]` band
 * without floating-point (`f64`) drift.
 */
export function computeYieldSmoothingBand(params: YieldSmoothingBandInput): YieldSmoothingBandResult {
  const grossRevenueCents = assertNonNegativeInteger(
    params.grossRevenueCents,
    "grossRevenueCents",
  );
  const operatingExpensesCents = assertNonNegativeInteger(
    params.operatingExpensesCents,
    "operatingExpensesCents",
  );
  const portfolioValuationCents = assertPositiveInteger(
    params.portfolioValuationCents,
    "portfolioValuationCents",
  );
  const minBps = assertNonNegativeInteger(params.targetYieldMinBps, "targetYieldMinBps");
  const maxBps = assertNonNegativeInteger(params.targetYieldMaxBps, "targetYieldMaxBps");
  if (minBps > maxBps || maxBps > BPS_DENOMINATOR) {
    throw new Error(
      `Invalid target yield band [${minBps}, ${maxBps}]: require 0 <= targetYieldMinBps <= targetYieldMaxBps <= ${BPS_DENOMINATOR}`,
    );
  }
  if (params.reserveBalanceCents !== undefined) {
    assertNonNegativeInteger(params.reserveBalanceCents, "reserveBalanceCents");
  }

  const valuation = BigInt(portfolioValuationCents);
  const denom = BigInt(BPS_DENOMINATOR);
  const netIncomeCents = grossRevenueCents - operatingExpensesCents;
  const grossYieldBps = Number((BigInt(grossRevenueCents) * denom) / valuation);
  const netYieldBps = floorDivBigInt(BigInt(netIncomeCents) * denom, valuation);

  let effectivePayoutBps = netYieldBps;
  let reserveSurplusAddedCents = 0;
  let reserveDrawCents = 0;

  if (netYieldBps > maxBps) {
    effectivePayoutBps = maxBps;
    reserveSurplusAddedCents = Number((BigInt(netYieldBps - maxBps) * valuation) / denom);
  } else if (netYieldBps < minBps) {
    const rawDrawCents = Number((BigInt(minBps - netYieldBps) * valuation) / denom);
    if (params.reserveBalanceCents !== undefined) {
      reserveDrawCents = Math.min(rawDrawCents, params.reserveBalanceCents);
      const actualPlusDraw = Math.max(0, netIncomeCents + reserveDrawCents);
      effectivePayoutBps = Number((BigInt(actualPlusDraw) * denom) / valuation);
    } else {
      reserveDrawCents = rawDrawCents;
      effectivePayoutBps = minBps;
    }
  }

  const distributableCents = Math.max(0, Number((BigInt(effectivePayoutBps) * valuation) / denom));
  const reserveTotalBalanceCents =
    params.reserveBalanceCents !== undefined
      ? params.reserveBalanceCents + reserveSurplusAddedCents - reserveDrawCents
      : reserveSurplusAddedCents;

  return {
    grossYieldBps,
    netYieldBps,
    effectivePayoutBps,
    distributableCents,
    reserveSurplusAddedCents,
    reserveDrawCents,
    reserveTotalBalanceCents,
  };
}
