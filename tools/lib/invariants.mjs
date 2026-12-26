import { createHash } from "node:crypto";
import { CANONICAL_SERVICE_SLUGS, MUABASE_INVARIANTS } from "./catalog.mjs";
import { resolveServiceUrl } from "./http.mjs";

const HEX_64_RE = /^(?:0x)?[0-9a-fA-F]{64}$/;
const ZERO_HEX_64 = "0".repeat(64);
const ISO_ALPHA2_RE = /^[A-Z]{2}$/;
const ASNAF_SET = new Set(MUABASE_INVARIANTS.hashesAndPrivacy.asnafCategories);

export const INTENT_SPEC_VERSION = "muabase.intent.v1";
export const MAX_GOVERNED_SAAS_FEE_BPS = 500;
export const DEFAULT_SAAS_FEE_BPS = 300;
export const DEFAULT_RISK_POOL_FEE_BPS = 400;

export const VALID_TRUST_TIERS = Object.freeze([
  "VERIFIABLE",
  "FALSIFIABLE",
  "ATTESTED",
  "ACCOUNTABLE",
  "AUDITABLE",
  "PROBABILISTIC",
  "OPAQUE",
]);

export const VALID_CUSTODY_MODES = Object.freeze([
  "SELF_CUSTODY",
  "SHURA_CO_CUSTODY",
  "WADIAH_TRUST",
]);

export const VALID_REVERSIBILITY_KINDS = Object.freeze([
  "REVERSIBLE",
  "TIMELOCKED_MIGRATION",
  "IRREVERSIBLE_CORPUS_LOCK",
  "DISPUTE_FREEZABLE",
]);

export const VALID_COMPARTMENT_KINDS = Object.freeze([
  "WADIAH_DEPOSIT",
  "ZAKAT_TRUST",
  "WAQF_CORPUS",
  "TAKAFUL_POOL",
  "ESCROW_ADL",
  "OPERATOR_OPS",
  "CHARITY_SINK",
]);

export const SEGREGATED_TRUST_COMPARTMENTS = new Set([
  "WADIAH_DEPOSIT",
  "ZAKAT_TRUST",
  "WAQF_CORPUS",
  "TAKAFUL_POOL",
  "ESCROW_ADL",
]);

const TRUST_TIER_SET = new Set(VALID_TRUST_TIERS);
const CUSTODY_MODE_SET = new Set(VALID_CUSTODY_MODES);
const REVERSIBILITY_SET = new Set(VALID_REVERSIBILITY_KINDS);
const COMPARTMENT_SET = new Set(VALID_COMPARTMENT_KINDS);
const LEGACY_SCORE_KEYS = [
  "minTrustScore",
  "min_trust_score",
  "minPrecisionScore",
  "min_precision_score",
  "trustScoreBps",
  "trust_score_bps",
  "precisionScoreBps",
  "precision_score_bps",
];

export function isNonZeroSha256Hex(value) {
  if (typeof value !== "string" || !HEX_64_RE.test(value)) return false;
  return value.replace(/^0x/i, "") !== ZERO_HEX_64;
}

export function sha256Hex(input, prefix0x = true) {
  const hex = createHash("sha256").update(String(input), "utf8").digest("hex");
  return prefix0x ? `0x${hex}` : hex;
}

function validateIntentSegment(val, field, forbidDelims = false) {
  const trimmed = String(val ?? "").trim();
  if (!trimmed) {
    throw new Error(`${field} cannot be empty`);
  }
  if (trimmed.includes("\n") || trimmed.includes("\r")) {
    throw new Error(`${field} cannot contain newline characters`);
  }
  if (forbidDelims && (trimmed.includes("=") || trimmed.includes("&"))) {
    throw new Error(`${field} cannot contain '=' or '&'`);
  }
  return trimmed;
}

function normalizeIntentInput(input = {}) {
  const service = validateIntentSegment(input.service, "service", true);
  const action = validateIntentSegment(input.action, "action", true);
  const trustTier = String(input.trustTier ?? input.trust_tier ?? "VERIFIABLE").trim();
  if (!TRUST_TIER_SET.has(trustTier)) {
    throw new Error(
      `Invalid TrustTier '${trustTier}' (expected ${VALID_TRUST_TIERS.join(", ")})`,
    );
  }
  const custodyMode = String(input.custodyMode ?? input.custody_mode ?? "").trim();
  if (!CUSTODY_MODE_SET.has(custodyMode)) {
    throw new Error(
      `Invalid CustodyMode '${custodyMode}' (expected ${VALID_CUSTODY_MODES.join(", ")})`,
    );
  }
  const reversibility = String(input.reversibility ?? "").trim();
  if (!REVERSIBILITY_SET.has(reversibility)) {
    throw new Error(
      `Invalid ReversibilityKind '${reversibility}' (expected ${VALID_REVERSIBILITY_KINDS.join(", ")})`,
    );
  }

  const rawParams = input.params && typeof input.params === "object" ? input.params : {};
  const cleanEntries = [];
  for (const [rawKey, rawVal] of Object.entries(rawParams)) {
    if (rawVal === undefined || rawVal === null) continue;
    const ck = validateIntentSegment(rawKey, "param key", true);
    const strVal = String(rawVal);
    if (strVal.includes("\n") || strVal.includes("\r")) {
      throw new Error(`param value for '${ck}' cannot contain newline characters`);
    }
    cleanEntries.push([ck, strVal.trim()]);
  }
  cleanEntries.sort((a, b) => Buffer.compare(Buffer.from(a[0], "utf8"), Buffer.from(b[0], "utf8")));
  const sortedParams = Object.fromEntries(cleanEntries);

  const rawFlows = Array.isArray(input.flows) ? input.flows : [];
  const normalizedFlows = rawFlows.map((f) => {
    const from = validateIntentSegment(f?.from, "flow.from", false);
    const to = validateIntentSegment(f?.to, "flow.to", false);
    const compartment = validateIntentSegment(f?.compartment, "flow.compartment", false);
    if (from.includes("->") || to.includes(":") || compartment.includes(";")) {
      throw new Error("flow segments cannot contain delimiter sequences");
    }
    const amount = Number(f?.amount);
    if (!Number.isSafeInteger(amount) || amount < 0) {
      throw new Error(`flow.amount must be a non-negative safe integer, got ${f?.amount}`);
    }
    return { from, to, amount, compartment };
  });

  return {
    service,
    action,
    trustTier,
    custodyMode,
    reversibility,
    sortedParams,
    normalizedFlows,
  };
}

const TRUST_TIER_TAGS = Object.freeze({
  VERIFIABLE: 0,
  FALSIFIABLE: 1,
  ATTESTED: 2,
  ACCOUNTABLE: 3,
  AUDITABLE: 4,
  PROBABILISTIC: 5,
  OPAQUE: 6,
});

const CUSTODY_MODE_TAGS = Object.freeze({
  SELF_CUSTODY: 0,
  SHURA_CO_CUSTODY: 1,
  WADIAH_TRUST: 2,
});

const REVERSIBILITY_TAGS = Object.freeze({
  REVERSIBLE: 0,
  TIMELOCKED_MIGRATION: 1,
  IRREVERSIBLE_CORPUS_LOCK: 2,
  DISPUTE_FREEZABLE: 3,
});

function writeVpU32(parts, n) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n, 0);
  parts.push(b);
}

function writeVpU64(parts, n) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n), 0);
  parts.push(b);
}

function writeVpString(parts, s) {
  const b = Buffer.from(s, "utf8");
  writeVpU32(parts, b.length);
  parts.push(b);
}

function serializeCanonicalIntent({
  service,
  action,
  trustTier,
  custodyMode,
  reversibility,
  sortedParams,
  normalizedFlows,
}) {
  const parts = [];
  writeVpString(parts, INTENT_SPEC_VERSION);
  writeVpString(parts, service);
  writeVpString(parts, action);
  parts.push(Buffer.from([TRUST_TIER_TAGS[trustTier]]));
  parts.push(Buffer.from([CUSTODY_MODE_TAGS[custodyMode]]));
  parts.push(Buffer.from([REVERSIBILITY_TAGS[reversibility]]));

  const paramEntries = Object.entries(sortedParams);
  writeVpU32(parts, paramEntries.length);
  for (const [k, v] of paramEntries) {
    writeVpString(parts, k);
    writeVpString(parts, v);
  }

  writeVpU32(parts, normalizedFlows.length);
  for (const f of normalizedFlows) {
    writeVpString(parts, f.from);
    writeVpString(parts, f.to);
    writeVpU64(parts, f.amount);
    writeVpString(parts, f.compartment);
  }

  return Buffer.concat(parts);
}

/**
 * Serializes the exact canonical `VeriPack` bytes matching `rust/muabase_core/src/intent.rs` byte-for-byte.
 */
export function canonicalIntentPayload(input = {}) {
  return serializeCanonicalIntent(normalizeIntentInput(input));
}

/**
 * Computes the deterministic 32-byte `muabase.intent.v1` SHA-256 hex digest over canonical `VeriPack` bytes.
 * Defaults to 64 lowercase hex chars matching `rust/muabase_core::to_hex`; pass `prefix0x = true` for `0x` prefix.
 */
export function computeIntentHash(input = {}, prefix0x = false) {
  const payload = canonicalIntentPayload(input);
  const hex = createHash("sha256").update(payload).digest("hex");
  return prefix0x ? `0x${hex}` : hex;
}

function buildDefaultIntentNarratives({ service, action, custodyMode, reversibility, sortedParams, normalizedFlows }) {
  const systemGuarantees = [
    "Zero protocol-author keys exist in software or contract state.",
    "Exact integer units only (0 floating-point rounding drift).",
    "Segregated accounting compartments prohibit commingling (khalt) with OPERATOR_OPS.",
  ];
  if (service === "payrails" && action === "createZakatRemittanceSplit" && sortedParams.mode === "ZAKAT_TAMLIK_100") {
    systemGuarantees.push("100% Zakat Tamlik principal preserved (protocolFeeDeduction === 0).");
    systemGuarantees.push("Any optional Sadaqah tip routes only to an explicit non-charity infraOpsVault.");
  } else if (service === "waqf") {
    systemGuarantees.push("Waqf corpus principal stays permanently locked (yield-only disbursement).");
  } else if (service === "custody") {
    systemGuarantees.push("Solvent inflow/operator-fee gating keeps depositor withdrawals & UnilateralUserExit open.");
  } else if (service === "lease" || (service === "payrails" && action === "generateSplitIntent")) {
    systemGuarantees.push(`Governed SaaS operator fee ceiling enforced at <= ${MAX_GOVERNED_SAAS_FEE_BPS} bps (5.00%); late-return compensation routes to 'charity'.`);
  } else if (service === "escrow") {
    systemGuarantees.push("Odd-numbered Tahkim arbitrator panel (>= 3) & explicit custody escrow lock enforced.");
  } else if (service === "auth-delg") {
    systemGuarantees.push("Timelocked migration / endowment custody policy binds caller intent before authorization changes.");
  }

  const flowDesc = normalizedFlows.length
    ? normalizedFlows.map((f) => `${f.from} -> ${f.to} : ${f.amount} [${f.compartment}]`).join("; ")
    : "No immediate balance transfer legs declared";

  const userChoices = [
    `Custody posture selected: ${custodyMode}`,
    `Reversibility classification: ${reversibility}`,
    `Asset flow plan: ${flowDesc}`,
  ];
  return { systemGuarantees, userChoices };
}

/**
 * Builds a complete `IntentPreview` separating locked system invariants from the user's explicit choices.
 */
export function previewIntent(input = {}) {
  const normalized = normalizeIntentInput(input);
  const canonicalPayloadBytes = serializeCanonicalIntent(normalized);
  const canonicalPayload = canonicalPayloadBytes.toString("hex");
  const intentHashHex = createHash("sha256").update(canonicalPayloadBytes).digest("hex");
  const defaults = buildDefaultIntentNarratives(normalized);
  const systemGuarantees =
    Array.isArray(input.systemGuarantees) && input.systemGuarantees.length > 0
      ? input.systemGuarantees.map(String)
      : defaults.systemGuarantees;
  const userChoices =
    Array.isArray(input.userChoices) && input.userChoices.length > 0
      ? input.userChoices.map(String)
      : defaults.userChoices;

  return {
    version: INTENT_SPEC_VERSION,
    service: normalized.service,
    action: normalized.action,
    trustTier: normalized.trustTier,
    custodyMode: normalized.custodyMode,
    reversibility: normalized.reversibility,
    params: normalized.sortedParams,
    flows: normalized.normalizedFlows,
    systemGuarantees,
    userChoices,
    canonicalPayload,
    intentHash: `0x${intentHashHex}`,
    intentHashHex,
  };
}

/**
 * Evaluates continuous full-reserve solvency matching `rust/muabase_core/src/custody.rs::evaluate_solvency`.
 * When `FROZEN_SHORTFALL` or `FROZEN_STALE`, new inflows and operator fee withdrawals are blocked while
 * depositor withdrawals and `UNILATERAL_USER_EXIT` remain open.
 */
export function evaluateSolvency({
  totalLiabilities = 0,
  verifiedReserve,
  attestedAtSec,
  maxAgeSec = 86400,
  nowSec = Math.floor(Date.now() / 1000),
  hasAttestation = verifiedReserve !== undefined && verifiedReserve !== null && attestedAtSec !== undefined && attestedAtSec !== null,
} = {}) {
  const liabilities = Number(totalLiabilities);
  if (!Number.isSafeInteger(liabilities) || liabilities < 0) {
    throw new Error(`totalLiabilities must be a non-negative safe integer, got ${totalLiabilities}`);
  }
  const now = Number(nowSec);
  if (!Number.isSafeInteger(now) || now < 0) {
    throw new Error(`nowSec must be a non-negative safe integer, got ${nowSec}`);
  }
  const maxAge = Number(maxAgeSec);
  if (!Number.isSafeInteger(maxAge) || maxAge <= 0) {
    throw new Error(`maxAgeSec must be a positive safe integer, got ${maxAgeSec}`);
  }

  if (liabilities === 0) {
    const reserveZeroCheck =
      verifiedReserve === undefined || verifiedReserve === null ? 0 : Number(verifiedReserve);
    return {
      status: "SOLVENT",
      totalLiabilities: 0,
      verifiedReserve: Number.isSafeInteger(reserveZeroCheck) ? reserveZeroCheck : 0,
      shortfall: 0,
      stale: false,
      inflowsAllowed: true,
      operatorFeesAllowed: true,
      depositorWithdrawalsAllowed: true,
      unilateralExitAllowed: true,
      reason: "Zero liabilities recorded; compartment is solvent.",
    };
  }

  if (!hasAttestation) {
    return {
      status: "FROZEN_STALE",
      totalLiabilities: liabilities,
      verifiedReserve: 0,
      shortfall: liabilities,
      stale: true,
      inflowsAllowed: false,
      operatorFeesAllowed: false,
      depositorWithdrawalsAllowed: true,
      unilateralExitAllowed: true,
      reason: "No reserve attestation on record; inflows and operator fees frozen while depositor exits remain open.",
    };
  }

  const reserve = Number(verifiedReserve);
  const attestedAt = Number(attestedAtSec);
  if (!Number.isSafeInteger(reserve) || reserve < 0) {
    throw new Error(`verifiedReserve must be a non-negative safe integer, got ${verifiedReserve}`);
  }
  if (!Number.isSafeInteger(attestedAt) || attestedAt < 0) {
    throw new Error(`attestedAtSec must be a non-negative safe integer, got ${attestedAtSec}`);
  }

  if (reserve < liabilities) {
    const shortfall = liabilities - reserve;
    return {
      status: "FROZEN_SHORTFALL",
      totalLiabilities: liabilities,
      verifiedReserve: reserve,
      shortfall,
      stale: now > attestedAt + maxAge,
      inflowsAllowed: false,
      operatorFeesAllowed: false,
      depositorWithdrawalsAllowed: true,
      unilateralExitAllowed: true,
      reason: `Verified reserve (${reserve}) is below liabilities (${liabilities}); shortfall ${shortfall}.`,
    };
  }

  if (now > attestedAt + maxAge) {
    return {
      status: "FROZEN_STALE",
      totalLiabilities: liabilities,
      verifiedReserve: reserve,
      shortfall: 0,
      stale: true,
      inflowsAllowed: false,
      operatorFeesAllowed: false,
      depositorWithdrawalsAllowed: true,
      unilateralExitAllowed: true,
      reason: `Reserve proof age (${now - attestedAt}s) exceeds maxAgeSec (${maxAge}s).`,
    };
  }

  return {
    status: "SOLVENT",
    totalLiabilities: liabilities,
    verifiedReserve: reserve,
    shortfall: 0,
    stale: false,
    inflowsAllowed: true,
    operatorFeesAllowed: true,
    depositorWithdrawalsAllowed: true,
    unilateralExitAllowed: true,
    reason: "Full reserve verified within freshness window.",
  };
}

/**
 * Computes a caller-consented governed commercial split subject to `saasFeeBps <= MAX_GOVERNED_SAAS_FEE_BPS` (500 bps).
 */
export function computeGovernedCommercialSplit(
  grossAmountCents,
  saasFeeBps = DEFAULT_SAAS_FEE_BPS,
  riskPoolFeeBps = DEFAULT_RISK_POOL_FEE_BPS,
  custodianFeeBps = 0,
) {
  const gross = Number(grossAmountCents);
  if (!Number.isSafeInteger(gross) || gross <= 0) {
    throw new Error(`grossAmountCents must be a positive safe integer, got ${grossAmountCents}`);
  }
  const saasBps = Number(saasFeeBps);
  const riskBps = Number(riskPoolFeeBps);
  const custBps = Number(custodianFeeBps);
  for (const [label, val] of [
    ["saasFeeBps", saasBps],
    ["riskPoolFeeBps", riskBps],
    ["custodianFeeBps", custBps],
  ]) {
    if (!Number.isSafeInteger(val) || val < 0) {
      throw new Error(`${label} must be a non-negative safe integer, got ${val}`);
    }
  }
  if (saasBps > MAX_GOVERNED_SAAS_FEE_BPS) {
    throw new Error(
      `Commercial Fee Ceiling Violation: saasFeeBps (${saasBps}) exceeds governed maximum (${MAX_GOVERNED_SAAS_FEE_BPS} bps)`,
    );
  }
  if (saasBps + riskBps + custBps >= 10000) {
    throw new Error(`Total fee basis points (${saasBps + riskBps + custBps}) must be < 10000`);
  }

  const riskPoolReserveCents = Math.floor((gross * riskBps) / 10000);
  const platformFeeCents = Math.floor((gross * saasBps) / 10000);
  const custodianFeeCents = Math.floor((gross * custBps) / 10000);
  const ownerAmountCents = gross - riskPoolReserveCents - platformFeeCents - custodianFeeCents;
  return {
    mode:
      saasBps === DEFAULT_SAAS_FEE_BPS && riskBps === DEFAULT_RISK_POOL_FEE_BPS && custBps === 0
        ? "COMMERCIAL_93_4_3"
        : "COMMERCIAL_GOVERNED",
    grossAmountCents: gross,
    saasFeeBps: saasBps,
    riskPoolFeeBps: riskBps,
    custodianFeeBps: custBps,
    maxGovernedSaasFeeBps: MAX_GOVERNED_SAAS_FEE_BPS,
    ownerAmountCents,
    riskPoolReserveCents,
    platformFeeCents,
    custodianFeeCents,
    sumCheck: ownerAmountCents + riskPoolReserveCents + platformFeeCents + custodianFeeCents === gross,
  };
}

export function computeCommercialSplitCents(grossAmountCents) {
  const split = computeGovernedCommercialSplit(
    grossAmountCents,
    DEFAULT_SAAS_FEE_BPS,
    DEFAULT_RISK_POOL_FEE_BPS,
    0,
  );
  return {
    mode: "COMMERCIAL_93_4_3",
    grossAmountCents: split.grossAmountCents,
    ownerAmountCents: split.ownerAmountCents,
    riskPoolReserveCents: split.riskPoolReserveCents,
    platformFeeCents: split.platformFeeCents,
    sumCheck: split.sumCheck,
  };
}

export function computeZakatTamlikSplit(zakatPrincipalAmount, sadaqahTipAmount = 0, protocolFeeDeduction = 0) {
  const principal = Number(zakatPrincipalAmount);
  const tip = Number(sadaqahTipAmount);
  const fee = Number(protocolFeeDeduction);

  if (!Number.isSafeInteger(principal) || principal <= 0) {
    throw new Error(`zakatPrincipalAmount must be a positive safe integer, got ${zakatPrincipalAmount}`);
  }
  if (!Number.isSafeInteger(tip) || tip < 0) {
    throw new Error(`sadaqahTipAmount must be a non-negative safe integer, got ${sadaqahTipAmount}`);
  }
  if (fee !== 0) {
    throw new Error(`Tamlik Violation: protocolFeeDeduction MUST be 0 for ZAKAT_TAMLIK_100, got ${fee}`);
  }

  return {
    mode: "ZAKAT_TAMLIK_100",
    zakatPrincipalAmount: principal,
    beneficiaryReceivesAmount: principal,
    protocolFeeDeduction: 0,
    sadaqahTipAmount: tip,
    totalDonorOutflow: principal + tip,
    principalPreserved100Pct: true,
  };
}

function validateOptionalBadge(obj, errors) {
  const badge =
    obj.requiredDomain ??
    obj.required_domain ??
    obj.requiredDomainBadge ??
    obj.required_domain_badge;
  if (badge !== undefined && badge !== null) {
    if (typeof badge !== "string" || !badge.trim()) {
      errors.push("requiredDomain / requiredDomainBadge must be a non-empty accredited domain badge string.");
    }
  }
}

function checkIntentHashRequired(data, label, errors) {
  const ih = data.intentHash ?? data.intent_hash;
  if (!ih || !isNonZeroSha256Hex(String(ih))) {
    errors.push(`${label} requires a non-zero 32-byte SHA-256 intentHash (generate via muabase_preview_intent).`);
  }
}

/**
 * Validates a Muabase Wasm action call against canonical slugs and hardcoded protocol invariants.
 * Returns { valid, errors, warnings }.
 */
export function validateActionPayload(service, action, payload = {}) {
  const errors = [];
  const warnings = [];

  if (!CANONICAL_SERVICE_SLUGS.has(service)) {
    errors.push(
      `Non-canonical Wasm service slug '${service}'. Valid slugs: ${[...CANONICAL_SERVICE_SLUGS].join(", ")}`,
    );
  }
  if (!action || typeof action !== "string") {
    errors.push("Action name must be a non-empty string.");
  }

  const data = payload && typeof payload === "object" ? payload : {};
  const cfgObj = data.config && typeof data.config === "object" ? data.config : data;

  for (const key of LEGACY_SCORE_KEYS) {
    if (data[key] !== undefined || cfgObj[key] !== undefined) {
      errors.push(
        `Numeric trust/precision score parameter '${key}' is prohibited (Muabase ranks 32-byte artifact digests, never people); use accredited domain badges (requiredDomain / requiredDomainBadge) instead.`,
      );
    }
  }

  if (service === "tokens" && action === "configureAssetPool") {
    const ratio = Number(cfgObj.tangibleRatioBps ?? cfgObj.tangible_ratio_bps ?? 10000);
    if (!Number.isFinite(ratio) || ratio < 5100 || ratio > 10000) {
      errors.push(
        `Bay' al-Dayn Violation: tangibleRatioBps (${ratio}) must be between 5100 and 10000 (51%–100% tangible asset floor).`,
      );
    }
    const legalWrapperHash = cfgObj.legalWrapperHash ?? cfgObj.legal_wrapper_hash;
    if (legalWrapperHash && !isNonZeroSha256Hex(String(legalWrapperHash))) {
      errors.push("legalWrapperHash must be a non-zero 32-byte hex SHA-256 digest (64 hex chars, optional 0x prefix).");
    }
    validateOptionalBadge(cfgObj, errors);
  }

  if (
    service === "staged-tx" &&
    (action === "proposeEvidenceAttestation" || action === "proposeRemittanceAttestation")
  ) {
    const hashField =
      action === "proposeEvidenceAttestation" ? "subjectDigest" : "recipientCommitmentHash";
    const hashVal = data[hashField] ?? data.subject_digest ?? data.recipient_commitment_hash;
    if (!hashVal || !isNonZeroSha256Hex(String(hashVal))) {
      errors.push(`${hashField} must be a non-zero 32-byte SHA-256 hex digest (64 hex chars).`);
    }
    const quorum = data.witnessQuorum ?? data.witness_quorum;
    if (quorum !== undefined && Number(quorum) < 2) {
      errors.push(`Dual-Witness Gate Invariant: witnessQuorum (${quorum}) must be >= 2.`);
    }
    validateOptionalBadge(data, errors);
    if (action === "proposeEvidenceAttestation") {
      if (!data.namespace || typeof data.namespace !== "string" || !data.namespace.trim()) {
        errors.push("namespace must be a non-empty tenant account name.");
      }
      const schemaHash = data.schemaHash ?? data.schema_hash;
      if (schemaHash && !isNonZeroSha256Hex(String(schemaHash))) {
        errors.push("schemaHash must be a non-zero 32-byte SHA-256 hex digest.");
      }
    }
    if (action === "proposeRemittanceAttestation") {
      const corridor = data.corridorJurisdiction ?? data.corridor_jurisdiction;
      if (corridor && !ISO_ALPHA2_RE.test(String(corridor))) {
        errors.push(`corridorJurisdiction must be an uppercase 2-letter ISO-3166-1 alpha-2 code, got '${corridor}'.`);
      }
      const asnaf = data.asnafCategory ?? data.asnaf_category;
      if (asnaf && !ASNAF_SET.has(String(asnaf))) {
        errors.push(`asnafCategory must be one of ${[...ASNAF_SET].join(", ")}.`);
      }
      const declHash =
        data.nonCommercialPersonalDeclarationHash ?? data.non_commercial_personal_declaration_hash;
      if (declHash && !isNonZeroSha256Hex(String(declHash))) {
        errors.push("nonCommercialPersonalDeclarationHash must be a non-zero 32-byte SHA-256 hex digest.");
      }
    }
  }

  if (service === "claims" && action === "submitTriageCase") {
    if (!data.namespace || typeof data.namespace !== "string" || !data.namespace.trim()) {
      errors.push("namespace must be a non-empty tenant account name.");
    }
    const digests = data.evidenceDigests ?? data.evidence_digests;
    if (!Array.isArray(digests) || digests.length === 0) {
      errors.push("evidenceDigests must contain at least one non-zero 32-byte SHA-256 hex digest.");
    } else {
      digests.forEach((d, idx) => {
        if (!isNonZeroSha256Hex(String(d))) {
          errors.push(`evidenceDigests[${idx}] must be a non-zero 32-byte SHA-256 hex digest.`);
        }
      });
    }
    const cap = data.capAmount ?? data.cap_amount;
    const capVal = typeof cap === "object" ? cap?.value : cap;
    if (capVal === undefined || !Number.isInteger(Number(capVal)) || Number(capVal) <= 0) {
      errors.push("capAmount.value must be a positive integer in 4-decimal units.");
    }
    const reqApprovals = data.requiredApprovals ?? data.required_approvals;
    if (reqApprovals !== undefined && Number(reqApprovals) < 2) {
      errors.push(`Bayyinah Violation: requiredApprovals (${reqApprovals}) must be >= 2.`);
    }
  }

  if (service === "evals" && action === "createRankingRound") {
    if (!data.namespace || typeof data.namespace !== "string" || !data.namespace.trim()) {
      errors.push("namespace must be a non-empty tenant account name.");
    }
    validateOptionalBadge(data, errors);
    const candidates = data.candidateDigests ?? data.candidate_digests;
    if (!Array.isArray(candidates) || candidates.length < 2) {
      errors.push("candidateDigests must contain at least 2 distinct non-zero 32-byte SHA-256 artifact digests.");
    } else {
      const seen = new Set();
      candidates.forEach((d, idx) => {
        const s = String(d);
        if (!isNonZeroSha256Hex(s)) {
          errors.push(`candidateDigests[${idx}] must be a non-zero 32-byte SHA-256 hex digest.`);
        } else {
          const norm = s.replace(/^0x/i, "").toLowerCase();
          if (seen.has(norm)) {
            errors.push("candidateDigests must not contain duplicate artifact digests.");
          }
          seen.add(norm);
        }
      });
    }
  }

  if (service === "evals" && action === "recordPairwiseVote") {
    const win = data.winnerDigest ?? data.winner_digest;
    const lose = data.loserDigest ?? data.loser_digest;
    if (!win || !isNonZeroSha256Hex(String(win))) {
      errors.push("winnerDigest must be a non-zero 32-byte SHA-256 artifact digest.");
    }
    if (!lose || !isNonZeroSha256Hex(String(lose))) {
      errors.push("loserDigest must be a non-zero 32-byte SHA-256 artifact digest.");
    }
    if (
      win &&
      lose &&
      String(win).replace(/^0x/i, "").toLowerCase() ===
        String(lose).replace(/^0x/i, "").toLowerCase()
    ) {
      errors.push("winnerDigest and loserDigest must be distinct.");
    }
  }

  if (service === "payrails" && action === "createZakatRemittanceSplit") {
    const mode = String(data.mode ?? "ZAKAT_TAMLIK_100").trim();
    const feeDeduction = Number(data.protocolFeeDeduction ?? data.protocol_fee_deduction ?? 0);
    if (mode === "ZAKAT_TAMLIK_100" && feeDeduction !== 0) {
      errors.push("Tamlik Violation: protocolFeeDeduction MUST be 0 for ZAKAT_TAMLIK_100.");
    }
    const corridor = data.corridorJurisdiction ?? data.corridor_jurisdiction;
    if (corridor && !ISO_ALPHA2_RE.test(String(corridor))) {
      errors.push(`corridorJurisdiction must be uppercase ISO-3166-1 alpha-2, got '${corridor}'.`);
    }
    const commitHash = data.recipientCommitmentHash ?? data.recipient_commitment_hash;
    if (commitHash && !isNonZeroSha256Hex(String(commitHash))) {
      errors.push("recipientCommitmentHash must be a non-zero 32-byte SHA-256 hex digest.");
    }
    const principal = data.zakatPrincipalAmount ?? data.zakat_principal_amount;
    if (principal !== undefined && (!Number.isSafeInteger(Number(principal)) || Number(principal) <= 0)) {
      errors.push("zakatPrincipalAmount must be a positive integer in minor units.");
    }
    const tip = Number(data.sadaqahTipAmount ?? data.sadaqah_tip_amount ?? 0);
    if (!Number.isSafeInteger(tip) || tip < 0) {
      errors.push("sadaqahTipAmount must be a non-negative integer in minor units.");
    } else if (tip > 0) {
      const vault = String(data.infraOpsVault ?? data.infra_ops_vault ?? "").trim();
      if (!vault || vault.toLowerCase() === "charity") {
        errors.push(
          "Explicit infraOpsVault distinct from 'charity' is required when sadaqahTipAmount > 0 (silent fallback forbidden).",
        );
      }
    }
    const track = data.settlementTrack ?? data.settlement_track;
    if (track && track !== "CUSTODIAL_ATOMIC" && track !== "EXTERNAL_ATTESTED") {
      errors.push(`settlementTrack must be CUSTODIAL_ATOMIC or EXTERNAL_ATTESTED, got '${track}'.`);
    }
    checkIntentHashRequired(data, "payrails.createZakatRemittanceSplit", errors);
  }

  if (service === "payrails" && action === "generateSplitIntent") {
    const gross = data.grossAmountCents ?? data.gross_amount_cents;
    if (gross !== undefined && (!Number.isSafeInteger(Number(gross)) || Number(gross) <= 0)) {
      errors.push("grossAmountCents must be a positive integer.");
    }
    const saasBps = data.saasFeeBps ?? data.saas_fee_bps;
    if (saasBps !== undefined) {
      const n = Number(saasBps);
      if (!Number.isSafeInteger(n) || n < 0 || n > MAX_GOVERNED_SAAS_FEE_BPS) {
        errors.push(
          `Commercial Fee Ceiling Violation: saasFeeBps (${saasBps}) must be between 0 and ${MAX_GOVERNED_SAAS_FEE_BPS} bps.`,
        );
      }
    }
    checkIntentHashRequired(data, "payrails.generateSplitIntent", errors);
  }

  if (service === "payrails" && action === "createBountyPayoutSplit") {
    const payout = data.payoutAmountCents ?? data.payout_amount_cents;
    if (payout !== undefined && (!Number.isSafeInteger(Number(payout)) || Number(payout) <= 0)) {
      errors.push("payoutAmountCents must be a positive integer.");
    }
    const digest = data.deliverableDigest ?? data.deliverable_digest;
    if (!digest || !isNonZeroSha256Hex(String(digest))) {
      errors.push("deliverableDigest must be a non-zero 32-byte SHA-256 hex digest.");
    }
    checkIntentHashRequired(data, "payrails.createBountyPayoutSplit", errors);
  }

  if (service === "lease" && action === "settleCancellation") {
    errors.push(
      "lease.settleCancellation is retired; use lease.processLateReturn with charitySinkAccount='charity'.",
    );
  }

  if (service === "lease" && action === "createLease") {
    const rawGross = data.grossPayment ?? data.gross_payment;
    const gross = typeof rawGross === "object" ? rawGross?.value : rawGross;
    if (gross !== undefined && !Number.isInteger(Number(gross))) {
      errors.push("grossPayment.value must be an integer in 4-decimal units ($1.00 = 10000). Never pass raw floats.");
    }
    const saasBps = data.protocolSaasFeeBps ?? data.protocol_saas_fee_bps;
    if (saasBps !== undefined) {
      const n = Number(saasBps);
      if (!Number.isSafeInteger(n) || n < 0 || n > MAX_GOVERNED_SAAS_FEE_BPS) {
        errors.push(
          `Commercial Fee Ceiling Violation: protocolSaasFeeBps (${saasBps}) must be between 0 and ${MAX_GOVERNED_SAAS_FEE_BPS} bps.`,
        );
      }
    }
    const preHash = data.preConditionEvidenceHash ?? data.pre_condition_evidence_hash;
    if (preHash && !isNonZeroSha256Hex(String(preHash))) {
      errors.push("preConditionEvidenceHash must be a non-zero 32-byte SHA-256 hex digest.");
    }
    checkIntentHashRequired(data, "lease.createLease", errors);
    if (!data.charitySinkAccount && !data.charity_sink_account) {
      warnings.push("charitySinkAccount omitted; defaults to 'charity'.");
    }
  }

  if (service === "waqf" && action === "createEndowment") {
    const principal = data.corpusPrincipal ?? data.corpus_principal;
    if (principal !== undefined && (!Number.isSafeInteger(Number(principal)) || Number(principal) <= 0)) {
      errors.push("corpusPrincipal must be a positive safe integer.");
    }
    const shurutHash = data.shurutHash ?? data.shurut_hash;
    if (!shurutHash || !isNonZeroSha256Hex(String(shurutHash))) {
      errors.push("shurutHash must be a non-zero 32-byte SHA-256 hex digest.");
    }
    const scholarHash = data.scholarAttestationHash ?? data.scholar_attestation_hash;
    if (!scholarHash || !isNonZeroSha256Hex(String(scholarHash))) {
      errors.push("scholarAttestationHash must be a non-zero 32-byte SHA-256 hex digest.");
    }
    checkIntentHashRequired(data, "waqf.createEndowment", errors);
  }

  if (service === "escrow" && action === "createContract") {
    const arbs = data.arbitrators;
    if (!Array.isArray(arbs) || arbs.length < 3 || arbs.length % 2 === 0) {
      errors.push(
        `Tahkim Panel Invariant: arbitrators must be an odd-sized panel of at least 3 distinct accounts (got ${Array.isArray(arbs) ? arbs.length : 0}).`,
      );
    } else {
      const cleaned = arbs.map((a) => String(a).trim()).filter(Boolean);
      if (cleaned.length !== arbs.length || new Set(cleaned).size !== cleaned.length) {
        errors.push("arbitrators must contain distinct, non-empty account names.");
      }
    }
    const custodyMode = data.custodyMode ?? data.custody_mode;
    if (custodyMode !== undefined) {
      if (!CUSTODY_MODE_SET.has(String(custodyMode))) {
        errors.push(`Invalid custodyMode '${custodyMode}'. Expected ${VALID_CUSTODY_MODES.join(", ")}.`);
      } else if (String(custodyMode) !== "SELF_CUSTODY" && !String(data.custodian ?? "").trim()) {
        errors.push(`custodian is required when custodyMode is '${custodyMode}'.`);
      }
    }
    const tplHash = data.expectedTemplateHash ?? data.expected_template_hash;
    if (tplHash && !isNonZeroSha256Hex(String(tplHash))) {
      errors.push("expectedTemplateHash must be a non-zero 32-byte SHA-256 hex digest.");
    }
    const termsHash = data.termsCommitmentHash ?? data.terms_commitment_hash;
    if (termsHash && !isNonZeroSha256Hex(String(termsHash))) {
      errors.push("termsCommitmentHash must be a non-zero 32-byte SHA-256 hex digest.");
    }
    checkIntentHashRequired(data, "escrow.createContract", errors);
  }

  if (
    service === "auth-delg" &&
    (action === "setEndowmentPolicy" || action === "proposeTargetMigration")
  ) {
    checkIntentHashRequired(data, `auth-delg.${action}`, errors);
    if (action === "proposeTargetMigration") {
      const scholarHash = data.scholarAttestationHash ?? data.scholar_attestation_hash;
      if (scholarHash && !isNonZeroSha256Hex(String(scholarHash))) {
        errors.push("scholarAttestationHash must be a non-zero 32-byte SHA-256 hex digest.");
      }
    }
  }

  if (service === "custody") {
    const custodian = String(data.custodian ?? "").trim();
    const compartment = data.compartment !== undefined ? String(data.compartment).trim() : undefined;
    const amount = data.amount;

    if (["deposit", "withdraw", "transferCompartment", "attestReserve", "purifyFloatInterest"].includes(action)) {
      if (!custodian) {
        errors.push(`custody.${action} requires a non-empty custodian account.`);
      }
    }

    if (action === "deposit") {
      if (!COMPARTMENT_SET.has(compartment)) {
        errors.push(`Invalid compartment '${compartment}'. Expected ${VALID_COMPARTMENT_KINDS.join(", ")}.`);
      }
      if (!Number.isSafeInteger(Number(amount)) || Number(amount) <= 0) {
        errors.push("custody.deposit requires a positive integer amount.");
      }
      checkIntentHashRequired(data, "custody.deposit", errors);
    }

    if (action === "withdraw") {
      if (!COMPARTMENT_SET.has(compartment)) {
        errors.push(`Invalid compartment '${compartment}'. Expected ${VALID_COMPARTMENT_KINDS.join(", ")}.`);
      } else if (["WAQF_CORPUS", "ESCROW_ADL", "CHARITY_SINK"].includes(compartment)) {
        errors.push(`Compartment Lock Violation: direct withdrawals are prohibited from ${compartment}.`);
      }
      if (!Number.isSafeInteger(Number(amount)) || Number(amount) <= 0) {
        errors.push("custody.withdraw requires a positive integer amount.");
      }
      checkIntentHashRequired(data, "custody.withdraw", errors);
    }

    if (action === "transferCompartment") {
      const from = String(data.fromCompartment ?? data.from_compartment ?? "").trim();
      const to = String(data.toCompartment ?? data.to_compartment ?? "").trim();
      if (!COMPARTMENT_SET.has(from) || !COMPARTMENT_SET.has(to)) {
        errors.push(`Invalid compartments '${from}' -> '${to}'. Expected ${VALID_COMPARTMENT_KINDS.join(", ")}.`);
      } else if (from !== to) {
        if (from === "WAQF_CORPUS") {
          errors.push("Waqf Corpus Lock Violation: WAQF_CORPUS principal cannot transfer outward to another compartment.");
        } else if (from === "ZAKAT_TRUST") {
          errors.push("Tamlik Segregation Violation: ZAKAT_TRUST funds cannot cross-transfer into other compartments; disburse directly to verified Asnaf recipients.");
        } else if (SEGREGATED_TRUST_COMPARTMENTS.has(from) && to === "OPERATOR_OPS") {
          errors.push(`Commingling Violation: segregated compartment ${from} cannot transfer to OPERATOR_OPS.`);
        } else if (from === "CHARITY_SINK") {
          errors.push("CharitySink funds are irrevocable and cannot leave CHARITY_SINK.");
        }
      }
      if (!Number.isSafeInteger(Number(amount)) || Number(amount) <= 0) {
        errors.push("custody.transferCompartment requires a positive integer amount.");
      }
      checkIntentHashRequired(data, "custody.transferCompartment", errors);
    }

    if (action === "attestReserve") {
      if (!COMPARTMENT_SET.has(compartment)) {
        errors.push(`Invalid compartment '${compartment}'. Expected ${VALID_COMPARTMENT_KINDS.join(", ")}.`);
      }
      const reserve = data.verifiedReserve ?? data.verified_reserve;
      if (reserve === undefined || !Number.isSafeInteger(Number(reserve)) || Number(reserve) < 0) {
        errors.push("verifiedReserve must be a non-negative integer.");
      }
      const proofHash = data.proofHash ?? data.proof_hash;
      if (!proofHash || !isNonZeroSha256Hex(String(proofHash))) {
        errors.push("proofHash must be a non-zero 32-byte SHA-256 hex digest.");
      }
    }

    if (action === "purifyFloatInterest") {
      if (!Number.isSafeInteger(Number(amount)) || Number(amount) <= 0) {
        errors.push("custody.purifyFloatInterest requires a positive integer amount.");
      }
      const stmtHash = data.statementHash ?? data.statement_hash;
      if (!stmtHash || !isNonZeroSha256Hex(String(stmtHash))) {
        errors.push("statementHash must be a non-zero 32-byte SHA-256 hex digest.");
      }
      const sink = data.charitySinkAccount ?? data.charity_sink_account;
      if (sink !== undefined && String(sink).trim() !== "charity") {
        errors.push("Tathir Violation: 100% of purified float interest must route directly to 'charity'.");
      }
    }

    if (action === "setCustodyPolicy") {
      const mode = String(data.mode ?? "").trim();
      if (!CUSTODY_MODE_SET.has(mode)) {
        errors.push(`Invalid CustodyMode '${mode}' (expected ${VALID_CUSTODY_MODES.join(", ")}).`);
      } else if (mode !== "SELF_CUSTODY" && !custodian) {
        errors.push(`custodian is required when CustodyMode is '${mode}'.`);
      }
      const mirathHash = data.mirathDirectiveHash ?? data.mirath_directive_hash;
      if (mirathHash && !isNonZeroSha256Hex(String(mirathHash))) {
        errors.push("mirathDirectiveHash must be a non-zero 32-byte SHA-256 hex digest.");
      }
      checkIntentHashRequired(data, "custody.setCustodyPolicy", errors);
    }
  }

  if (service === "groups" && action === "startCircleCall") {
    errors.push("groups.startCircleCall is not a canonical groups action.");
  }

  if (service === "groups" && (action === "bindAuthPolicy" || action === "voteDelegate")) {
    checkIntentHashRequired(data, `groups.${action}`, errors);
  }

  if (service === "groups" && action === "createGroup") {
    if (!data.label || typeof data.label !== "string" || !data.label.trim()) {
      errors.push("label must be a non-empty Group label.");
    }
    validateOptionalBadge(data, errors);
    const charterHash = data.charterHash ?? data.charter_hash;
    if (!charterHash || !isNonZeroSha256Hex(String(charterHash))) {
      errors.push("charterHash must be a non-zero 32-byte SHA-256 hex digest.");
    }
  }

  if (service === "groups" && action === "createCircle") {
    if (!data.namespace || typeof data.namespace !== "string" || !data.namespace.trim()) {
      errors.push("namespace must be a non-empty tenant account name.");
    }
    if (!data.label || typeof data.label !== "string" || !data.label.trim()) {
      errors.push("label must be a non-empty Circle label.");
    }
    validateOptionalBadge(data, errors);
    const mandateHash = data.mandateHash ?? data.mandate_hash;
    if (!mandateHash || !isNonZeroSha256Hex(String(mandateHash))) {
      errors.push("mandateHash must be a non-zero 32-byte SHA-256 hex digest.");
    }
    const rawMin = data.minSize ?? data.min_size;
    const rawMax = data.maxSize ?? data.max_size;
    const minSize = rawMin === undefined || Number(rawMin) === 0 ? 3 : Number(rawMin);
    const maxSize = rawMax === undefined || Number(rawMax) === 0 ? 7 : Number(rawMax);
    if (
      !Number.isInteger(minSize) ||
      !Number.isInteger(maxSize) ||
      minSize < 1 ||
      minSize > maxSize ||
      maxSize > 64
    ) {
      errors.push(`Circle bounds Violation: require 1 <= minSize (${minSize}) <= maxSize (${maxSize}) <= 64 (default 3–7).`);
    }
    const quorum = data.quorumThreshold ?? data.quorum_threshold;
    if (quorum !== undefined && (!Number.isInteger(Number(quorum)) || Number(quorum) < 1)) {
      errors.push("quorumThreshold must be a positive integer >= 1.");
    }
  }

  if (service === "groups" && action === "proposeRecall") {
    const digest = data.evidenceDigest ?? data.evidence_digest;
    if (!digest || !isNonZeroSha256Hex(String(digest))) {
      errors.push("evidenceDigest must be a non-zero 32-byte SHA-256 hex digest.");
    }
    const reqApprovals = data.requiredApprovals ?? data.required_approvals;
    if (reqApprovals !== undefined && Number(reqApprovals) < 2) {
      errors.push(`Bayyinah Violation: requiredApprovals (${reqApprovals}) must be >= 2 for binary recall.`);
    }
  }

  // Generic check for any *Hash field
  for (const [k, v] of Object.entries(data)) {
    if (/Hash$/i.test(k) && typeof v === "string" && !isNonZeroSha256Hex(v)) {
      errors.push(`Field '${k}' looks like a SHA-256 hash but is not a non-zero 64 hex char digest (optional 0x prefix).`);
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}

export function resolveGraphqlUrl(endpoint, service, transport = "gateway") {
  return resolveServiceUrl(endpoint, service, "/graphql", transport);
}

export function resolveActionUrl(endpoint, service, action, transport = "gateway") {
  return resolveServiceUrl(endpoint, service, `/action/${action}`, transport);
}

/**
 * Deterministic ABI migration analyzer mirroring `muabase_core::diff_service_abi`.
 * Classifies changes as `additive_safe`, `breaking`, or `visibility_widened`
 * (flagging `private -> public` or `requiresIntentPreview: true -> false`).
 */
export function diffServiceAbi(oldAbi, newAbi) {
  const changes = [];
  const oldTables = Array.isArray(oldAbi?.tables) ? oldAbi.tables : [];
  const newTables = Array.isArray(newAbi?.tables) ? newAbi.tables : [];
  const newTableMap = new Map(newTables.map((t) => [t.name, t]));
  const oldTableMap = new Map(oldTables.map((t) => [t.name, t]));

  for (const ot of oldTables) {
    const nt = newTableMap.get(ot.name);
    if (!nt) {
      changes.push({
        kind: "breaking",
        target: `table:${ot.name}`,
        detail: `Table '${ot.name}' was removed`,
      });
      continue;
    }
    const oldVis = ot.visibility || "private";
    const newVis = nt.visibility || "private";
    if (oldVis === "private" && newVis === "public") {
      changes.push({
        kind: "visibility_widened",
        target: `table:${ot.name}`,
        detail: `Table '${ot.name}' visibility widened from private to public (requires IntentPreview)`,
      });
    } else if (oldVis === "public" && newVis === "private") {
      changes.push({
        kind: "breaking",
        target: `table:${ot.name}`,
        detail: `Table '${ot.name}' visibility narrowed from public to private`,
      });
    }
    if ((ot.primaryKey || ot.primary_key) !== (nt.primaryKey || nt.primary_key)) {
      changes.push({
        kind: "breaking",
        target: `table:${ot.name}`,
        detail: `Table '${ot.name}' primary key changed`,
      });
    }
    const oldFields = Array.isArray(ot.fields) ? ot.fields : [];
    const newFields = Array.isArray(nt.fields) ? nt.fields : [];
    const newFieldMap = new Map(newFields.map((f) => [f.name, f]));
    const oldFieldMap = new Map(oldFields.map((f) => [f.name, f]));
    for (const ofld of oldFields) {
      const nfld = newFieldMap.get(ofld.name);
      if (!nfld) {
        changes.push({
          kind: "breaking",
          target: `table:${ot.name}.${ofld.name}`,
          detail: `Field '${ofld.name}' was removed`,
        });
      } else {
        if (ofld.type !== nfld.type) {
          changes.push({
            kind: "breaking",
            target: `table:${ot.name}.${ofld.name}`,
            detail: `Field '${ofld.name}' type changed from ${ofld.type} to ${nfld.type}`,
          });
        }
        if (Boolean(ofld.optional) && !Boolean(nfld.optional)) {
          changes.push({
            kind: "breaking",
            target: `table:${ot.name}.${ofld.name}`,
            detail: `Field '${ofld.name}' tightened from optional to required`,
          });
        }
      }
    }
    for (const nfld of newFields) {
      if (!oldFieldMap.has(nfld.name)) {
        changes.push({
          kind: nfld.optional ? "additive_safe" : "breaking",
          target: `table:${nt.name}.${nfld.name}`,
          detail: `Field '${nfld.name}' (${nfld.type}, optional=${Boolean(nfld.optional)}) added`,
        });
      }
    }
    const oldIdxs = new Set((ot.indexes || []).map((i) => i.name));
    for (const nidx of nt.indexes || []) {
      if (!oldIdxs.has(nidx.name)) {
        changes.push({
          kind: "additive_safe",
          target: `index:${nt.name}.${nidx.name}`,
          detail: `Secondary index '${nidx.name}' added`,
        });
      }
    }
  }

  for (const nt of newTables) {
    if (!oldTableMap.has(nt.name)) {
      changes.push({
        kind: "additive_safe",
        target: `table:${nt.name}`,
        detail: `New table '${nt.name}' added`,
      });
    }
  }

  const oldActions = Array.isArray(oldAbi?.actions) ? oldAbi.actions : [];
  const newActions = Array.isArray(newAbi?.actions) ? newAbi.actions : [];
  const newActMap = new Map(newActions.map((a) => [a.name, a]));
  for (const oa of oldActions) {
    const na = newActMap.get(oa.name);
    if (!na) {
      changes.push({
        kind: "breaking",
        target: `action:${oa.name}`,
        detail: `Action '${oa.name}' was removed`,
      });
    } else {
      const oldReq = oa.requiresIntentPreview ?? oa.requires_intent_preview ?? true;
      const newReq = na.requiresIntentPreview ?? na.requires_intent_preview ?? true;
      if (oldReq && !newReq) {
        changes.push({
          kind: "visibility_widened",
          target: `action:${oa.name}`,
          detail: `Action '${oa.name}' relaxed requiresIntentPreview from true to false`,
        });
      }
    }
  }

  const isBreaking = changes.some((c) => c.kind === "breaking");
  const requiresIntentPreview =
    isBreaking || changes.some((c) => c.kind === "visibility_widened");

  return {
    service: newAbi?.service || oldAbi?.service || "",
    changes,
    isBreaking,
    requiresIntentPreview,
  };
}
