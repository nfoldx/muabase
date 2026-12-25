/**
 * Deterministic Pre-Flight `IntentPreview` & `intent_hash` computation (`muabase.intent.v1`).
 *
 * Byte-for-byte mirror of `rust/muabase_core/src/intent.rs` with zero runtime dependencies
 * so synchronous `computeIntentHash` and `previewIntent` work identically across browsers,
 * Node.js, and edge runtimes.
 */

export const INTENT_SPEC_VERSION = "muabase.intent.v1" as const;

export type TrustTier =
  | "VERIFIABLE"
  | "FALSIFIABLE"
  | "ATTESTED"
  | "ACCOUNTABLE"
  | "AUDITABLE"
  | "PROBABILISTIC"
  | "OPAQUE";

export type CustodyMode = "SELF_CUSTODY" | "SHURA_CO_CUSTODY" | "WADIAH_TRUST";

export type ReversibilityKind =
  | "REVERSIBLE"
  | "TIMELOCKED_MIGRATION"
  | "IRREVERSIBLE_CORPUS_LOCK"
  | "DISPUTE_FREEZABLE";

export interface IntentFlowLine {
  from: string;
  to: string;
  amount: number | bigint;
  compartment: string;
}

export interface IntentPayloadInput {
  service: string;
  action: string;
  trustTier?: TrustTier;
  custodyMode: CustodyMode;
  reversibility: ReversibilityKind;
  params?: Record<string, string>;
  flows?: IntentFlowLine[];
}

export interface IntentPreviewInput extends IntentPayloadInput {
  systemGuarantees?: string[];
  userChoices?: string[];
}

export interface IntentPreview {
  version: typeof INTENT_SPEC_VERSION;
  service: string;
  action: string;
  trustTier: TrustTier;
  custodyMode: CustodyMode;
  reversibility: ReversibilityKind;
  params: Record<string, string>;
  flows: IntentFlowLine[];
  systemGuarantees: string[];
  userChoices: string[];
  intentHash: string;
}

const VALID_TRUST_TIERS = new Set<TrustTier>([
  "VERIFIABLE",
  "FALSIFIABLE",
  "ATTESTED",
  "ACCOUNTABLE",
  "AUDITABLE",
  "PROBABILISTIC",
  "OPAQUE",
]);

const VALID_CUSTODY_MODES = new Set<CustodyMode>([
  "SELF_CUSTODY",
  "SHURA_CO_CUSTODY",
  "WADIAH_TRUST",
]);

const VALID_REVERSIBILITY_KINDS = new Set<ReversibilityKind>([
  "REVERSIBLE",
  "TIMELOCKED_MIGRATION",
  "IRREVERSIBLE_CORPUS_LOCK",
  "DISPUTE_FREEZABLE",
]);

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function sha256BytesSync(data: Uint8Array): string {
  const len = data.length;
  const bitLen = BigInt(len) * 8n;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setBigUint64(paddedLen - 8, bitLen, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, "0"))
    .join("");
}

function validateSegment(val: string, field: string, forbidDelims: boolean): string {
  if (typeof val !== "string") {
    throw new Error(`${field} must be a string`);
  }
  const trimmed = val.trim();
  if (trimmed.length === 0) {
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

function validateTrustTier(trustTier: TrustTier | undefined): TrustTier {
  const tier = trustTier ?? "VERIFIABLE";
  if (!VALID_TRUST_TIERS.has(tier)) {
    throw new Error(
      `Invalid TrustTier '${String(tier)}' (expected VERIFIABLE, FALSIFIABLE, ATTESTED, ACCOUNTABLE, AUDITABLE, PROBABILISTIC, or OPAQUE)`,
    );
  }
  return tier;
}

function validateCustodyAndReversibility(
  custodyMode: CustodyMode,
  reversibility: ReversibilityKind,
): void {
  if (!VALID_CUSTODY_MODES.has(custodyMode)) {
    throw new Error(
      `Invalid CustodyMode '${String(custodyMode)}' (expected SELF_CUSTODY, SHURA_CO_CUSTODY, or WADIAH_TRUST)`,
    );
  }
  if (!VALID_REVERSIBILITY_KINDS.has(reversibility)) {
    throw new Error(`Invalid ReversibilityKind '${String(reversibility)}'`);
  }
}

function validateFlowAmount(amount: number | bigint): string {
  if (typeof amount === "bigint") {
    if (amount < 0n) {
      throw new Error("flow.amount must be a non-negative integer");
    }
    return amount.toString();
  }
  if (!Number.isInteger(amount) || amount < 0) {
    throw new Error("flow.amount must be a non-negative integer");
  }
  return String(amount);
}

function normalizeCleanParams(params: Record<string, string> = {}): Record<string, string> {
  const map = new Map<string, string>();
  for (const [k, v] of Object.entries(params)) {
    const ck = validateSegment(k, "param key", true);
    if (typeof v !== "string") {
      throw new Error(`param value for '${ck}' must be a string`);
    }
    if (v.includes("\n") || v.includes("\r")) {
      throw new Error(`param value for '${ck}' cannot contain newline characters`);
    }
    map.set(ck, v.trim());
  }
  const sortedKeys = [...map.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const clean: Record<string, string> = {};
  for (const k of sortedKeys) {
    clean[k] = map.get(k)!;
  }
  return clean;
}

const TRUST_TIER_TAGS: Record<TrustTier, number> = {
  VERIFIABLE: 0,
  FALSIFIABLE: 1,
  ATTESTED: 2,
  ACCOUNTABLE: 3,
  AUDITABLE: 4,
  PROBABILISTIC: 5,
  OPAQUE: 6,
};

const CUSTODY_MODE_TAGS: Record<CustodyMode, number> = {
  SELF_CUSTODY: 0,
  SHURA_CO_CUSTODY: 1,
  WADIAH_TRUST: 2,
};

const REVERSIBILITY_TAGS: Record<ReversibilityKind, number> = {
  REVERSIBLE: 0,
  TIMELOCKED_MIGRATION: 1,
  IRREVERSIBLE_CORPUS_LOCK: 2,
  DISPUTE_FREEZABLE: 3,
};

const TEXT_ENCODER = new TextEncoder();

function encodeVeriPackU32(parts: Uint8Array[], n: number): void {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  parts.push(b);
}

function encodeVeriPackU64(parts: Uint8Array[], n: bigint): void {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  parts.push(b);
}

function encodeVeriPackString(parts: Uint8Array[], str: string): void {
  const bytes = TEXT_ENCODER.encode(str);
  encodeVeriPackU32(parts, bytes.length);
  parts.push(bytes);
}

function concatParts(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/**
 * Serializes the exact canonical `VeriPack` bytes shared byte-for-byte between Rust and TypeScript.
 */
export function canonicalIntentPayload(input: IntentPayloadInput): Uint8Array {
  const trustTier = validateTrustTier(input.trustTier);
  validateCustodyAndReversibility(input.custodyMode, input.reversibility);
  const service = validateSegment(input.service, "service", true);
  const action = validateSegment(input.action, "action", true);

  const cleanParams = normalizeCleanParams(input.params ?? {});
  const paramEntries = Object.entries(cleanParams);
  const flows = input.flows ?? [];

  const parts: Uint8Array[] = [];
  encodeVeriPackString(parts, INTENT_SPEC_VERSION);
  encodeVeriPackString(parts, service);
  encodeVeriPackString(parts, action);
  parts.push(new Uint8Array([TRUST_TIER_TAGS[trustTier]]));
  parts.push(new Uint8Array([CUSTODY_MODE_TAGS[input.custodyMode]]));
  parts.push(new Uint8Array([REVERSIBILITY_TAGS[input.reversibility]]));

  encodeVeriPackU32(parts, paramEntries.length);
  for (const [k, v] of paramEntries) {
    encodeVeriPackString(parts, k);
    encodeVeriPackString(parts, v);
  }

  encodeVeriPackU32(parts, flows.length);
  for (const f of flows) {
    const from = validateSegment(f.from, "flow.from", false);
    const to = validateSegment(f.to, "flow.to", false);
    const comp = validateSegment(f.compartment, "flow.compartment", false);
    const amt = BigInt(validateFlowAmount(f.amount));
    encodeVeriPackString(parts, from);
    encodeVeriPackString(parts, to);
    encodeVeriPackU64(parts, amt);
    encodeVeriPackString(parts, comp);
  }

  return concatParts(parts);
}

/**
 * Synchronously computes the `0x`-prefixed 64 lowercase hex SHA-256 `muabase.intent.v1` digest
 * over canonical `VeriPack` bytes.
 */
export function computeIntentHash(input: IntentPayloadInput): string {
  const bytes = canonicalIntentPayload(input);
  return `0x${sha256BytesSync(bytes)}`;
}

/**
 * Asynchronously computes the `0x`-prefixed 64 lowercase hex SHA-256 `muabase.intent.v1` digest
 * over canonical `VeriPack` bytes, preferring Web Crypto `crypto.subtle.digest` when available.
 */
export async function computeIntentHashAsync(input: IntentPayloadInput): Promise<string> {
  const bytes = canonicalIntentPayload(input);
  if (globalThis.crypto?.subtle?.digest) {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join(
      "",
    );
    return `0x${hex}`;
  }
  return `0x${sha256BytesSync(bytes)}`;
}

/**
 * Synchronously builds a complete `IntentPreview` separating system invariants from user choices.
 */
export function previewIntent(input: IntentPreviewInput): IntentPreview {
  const trustTier = validateTrustTier(input.trustTier);
  const intentHash = computeIntentHash(input);
  return {
    version: INTENT_SPEC_VERSION,
    service: input.service.trim(),
    action: input.action.trim(),
    trustTier,
    custodyMode: input.custodyMode,
    reversibility: input.reversibility,
    params: normalizeCleanParams(input.params ?? {}),
    flows: (input.flows ?? []).map((f) => ({
      from: f.from.trim(),
      to: f.to.trim(),
      amount: f.amount,
      compartment: f.compartment.trim(),
    })),
    systemGuarantees: [...(input.systemGuarantees ?? [])],
    userChoices: [...(input.userChoices ?? [])],
    intentHash,
  };
}

/**
 * Asynchronously builds a complete `IntentPreview` using Web Crypto when available.
 */
export async function previewIntentAsync(input: IntentPreviewInput): Promise<IntentPreview> {
  const trustTier = validateTrustTier(input.trustTier);
  const intentHash = await computeIntentHashAsync(input);
  return {
    version: INTENT_SPEC_VERSION,
    service: input.service.trim(),
    action: input.action.trim(),
    trustTier,
    custodyMode: input.custodyMode,
    reversibility: input.reversibility,
    params: normalizeCleanParams(input.params ?? {}),
    flows: (input.flows ?? []).map((f) => ({
      from: f.from.trim(),
      to: f.to.trim(),
      amount: f.amount,
      compartment: f.compartment.trim(),
    })),
    systemGuarantees: [...(input.systemGuarantees ?? [])],
    userChoices: [...(input.userChoices ?? [])],
    intentHash,
  };
}

export const buildIntentPreview = previewIntent;

/**
 * Verifies a caller-supplied `intentHash` against an expected `muabase.intent.v1` digest.
 */
export function verifyIntentAck(expectedHash: string, providedHash: string): void {
  const normExpected = expectedHash.replace(/^0x/i, "").toLowerCase();
  const normProvided = providedHash.replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normProvided) || normProvided === "0".repeat(64)) {
    throw new Error(
      "PII Guard Violation: intent_hash must be a non-zero 32-byte (64-hex-char) SHA-256 digest",
    );
  }
  if (normExpected !== normProvided) {
    throw new Error(
      `Intent Acknowledgment Mismatch: expected intent_hash 0x${normExpected}, got 0x${normProvided} — inspect IntentPreview before signing`,
    );
  }
}
