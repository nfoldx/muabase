import {
  assertValidSha256Commitment,
} from "./guards.js";
import { bytesToHex, hexToBytes } from "./merkle.js";
import {
  sealSelectiveDisclosureEnvelope,
  type SelectiveDisclosureEnvelope,
} from "./privacy.js";

/**
 * Zero-dependency OAuth / OIDC / Supabase Auth -> WebAuthn P-256 Passkey migration helpers.
 *
 * Keeps raw OAuth `sub`, email addresses, and user profiles strictly off-chain (Private Edge) while
 * registering scoped NIST P-256 passkeys (`auth-delg::registerPasskey`), issuing domain
 * competence badges (`creds::issueDomainBadge`), and sealing selective-disclosure envelopes.
 */

export const OAUTH_COMMITMENT_DOMAIN = "muabase.oauth.v1";

export const OIDC_ISSUERS = {
  google: "https://accounts.google.com",
  apple: "https://appleid.apple.com",
} as const;

/** X.509 SPKI DER byte length for uncompressed NIST P-256 (`secp256r1`) public keys. */
export const P256_SPKI_DER_LEN = 91;

/** Fixed ASN.1 DER prefix matching `rust/muabase_core/src/webauthn.rs` & `PasskeyAuth.hpp`. */
export const P256_SPKI_PREFIX = new Uint8Array([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
  0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
]);

export type OAuthProvider = "google" | "apple" | "github" | "supabase" | "oidc";

export interface OidcJwtHeader {
  alg: string;
  kid?: string;
  typ?: string;
  [key: string]: unknown;
}

export interface OidcJwtClaims {
  iss?: string;
  sub?: string;
  aud?: string | string[];
  exp?: number;
  nbf?: number;
  iat?: number;
  nonce?: string;
  email?: string;
  email_verified?: boolean;
  role?: string;
  app_metadata?: Record<string, unknown>;
  user_metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface OidcValidationOptions {
  expectedIssuer?: string;
  expectedAudience?: string | string[];
  expectedNonce?: string;
  nowSec?: number;
  clockSkewSec?: number;
}

export interface PasskeyRegistrationPayload {
  account: string;
  credential_id_hash: string;
  rp_id_hash: string;
  pubkey_spki: string;
  allowed_services: string[];
  recovery_account: string;
}

export interface OAuthMigrationPlanInput {
  provider: OAuthProvider;
  idToken: string;
  jwk?: JsonWebKey;
  validation?: OidcValidationOptions;
  appSalt: Uint8Array | string;
  account: string;
  credentialId: Uint8Array | string;
  rpId: string;
  pubkeySpki: Uint8Array | string;
  allowedServices: string[];
  recoveryAccount: string;
  badgeDomain?: string;
  privateProfile?: Record<string, unknown>;
  profileViewers?: Array<{ viewerId: string; secret: Uint8Array }>;
}

export interface OAuthMigrationPlan {
  provider: OAuthProvider;
  issuer: string;
  oauthSubjectCommitment: string;
  legacyUserIdHash: string;
  badgeDomain: string;
  passkeyRegistration: PasskeyRegistrationPayload;
  domainBadgeArgs: {
    account: string;
    domain: string;
    certHash: string;
  };
  claims: OidcJwtClaims;
  profileEnvelope?: SelectiveDisclosureEnvelope;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

const B64_LOOKUP = (() => {
  const table = new Int16Array(256).fill(-1);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let i = 0; i < alphabet.length; i++) {
    table[alphabet.charCodeAt(i)] = i;
  }
  table["-".charCodeAt(0)] = 62;
  table["_".charCodeAt(0)] = 63;
  return table;
})();

function decodeBase64Url(segment: string): Uint8Array<ArrayBuffer> {
  if (typeof segment !== "string" || segment.length === 0) {
    throw new Error("Base64url segment must be non-empty");
  }
  const clean = segment.replace(/=+$/, "");
  if (clean.length % 4 === 1) {
    throw new Error("Invalid base64url segment length");
  }
  const outLen = Math.floor((clean.length * 3) / 4);
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let outIdx = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = clean.charCodeAt(i);
    const c1 = clean.charCodeAt(i + 1);
    const c2 = i + 2 < clean.length ? clean.charCodeAt(i + 2) : -1;
    const c3 = i + 3 < clean.length ? clean.charCodeAt(i + 3) : -1;
    const v0 = c0 < 256 ? B64_LOOKUP[c0] : -1;
    const v1 = c1 < 256 ? B64_LOOKUP[c1] : -1;
    const v2 = c2 === -1 ? 0 : c2 < 256 ? B64_LOOKUP[c2] : -1;
    const v3 = c3 === -1 ? 0 : c3 < 256 ? B64_LOOKUP[c3] : -1;
    if (v0 === -1 || v1 === -1 || v2 === -1 || v3 === -1) {
      throw new Error("Invalid base64url character");
    }
    const n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[outIdx++] = (n >>> 16) & 0xff;
    if (c2 !== -1 && outIdx < outLen) out[outIdx++] = (n >>> 8) & 0xff;
    if (c3 !== -1 && outIdx < outLen) out[outIdx++] = n & 0xff;
  }
  return out;
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

async function sha256Digest(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", copy);
  return new Uint8Array(digest);
}

function normalizeIssuer(issuer: string): string {
  const clean = typeof issuer === "string" ? issuer.trim().replace(/\/+$/, "") : "";
  if (clean.length === 0) {
    throw new Error("OIDC issuer must be non-empty");
  }
  return clean;
}

function normalizeAppSalt(appSalt: Uint8Array | string): Uint8Array<ArrayBuffer> {
  if (typeof appSalt === "string") {
    if (appSalt.length < 16 || appSalt.trim().length === 0) {
      throw new Error("appSalt string must be at least 16 characters");
    }
    const encoded = textEncoder.encode(appSalt);
    const out = new Uint8Array(new ArrayBuffer(encoded.byteLength));
    out.set(encoded);
    return out;
  }
  if (!(appSalt instanceof Uint8Array) || appSalt.byteLength < 16) {
    throw new Error("appSalt Uint8Array must be at least 16 bytes");
  }
  const out = new Uint8Array(new ArrayBuffer(appSalt.byteLength));
  out.set(appSalt);
  return out;
}

/**
 * Validates that `spki` is a canonical 91-byte uncompressed NIST P-256 SubjectPublicKeyInfo
 * matching `rust/muabase_core/src/webauthn.rs` and `PasskeyAuth.hpp`.
 */
export function assertValidP256Spki(spki: Uint8Array | string): Uint8Array {
  const bytes = typeof spki === "string" ? hexToBytes(spki) : spki;
  if (!(bytes instanceof Uint8Array)) {
    throw new Error("pubkeySpki must be a Uint8Array or hex string");
  }
  if (bytes.length !== P256_SPKI_DER_LEN) {
    throw new Error(
      `Passkey pubkey_spki must be ${P256_SPKI_DER_LEN} bytes (P-256 SPKI DER), got ${bytes.length}`,
    );
  }
  for (let i = 0; i < P256_SPKI_PREFIX.length; i++) {
    if (bytes[i] !== P256_SPKI_PREFIX[i]) {
      throw new Error(
        "Passkey pubkey_spki does not match P-256 (secp256r1) ASN.1 SPKI header",
      );
    }
  }
  if (bytes[P256_SPKI_PREFIX.length] !== 0x04) {
    throw new Error("Passkey P-256 public key point must use uncompressed 0x04 prefix");
  }
  return new Uint8Array(bytes);
}

/**
 * Computes a domain-separated, salted SHA-256 commitment over an OIDC issuer + subject (`sub`),
 * keeping plaintext OAuth subjects and emails completely off-chain.
 */
export async function deriveOAuthSubjectCommitment(params: {
  issuer: string;
  subject: string;
  appSalt: Uint8Array | string;
}): Promise<string> {
  const issuer = normalizeIssuer(params.issuer);
  if (typeof params.subject !== "string" || params.subject.trim().length === 0) {
    throw new Error("OIDC subject (sub) must be non-empty");
  }
  const saltBytes = normalizeAppSalt(params.appSalt);
  const sep = new Uint8Array([0x1f]);
  const preimage = concatBytes(
    textEncoder.encode(OAUTH_COMMITMENT_DOMAIN),
    sep,
    textEncoder.encode(issuer),
    sep,
    textEncoder.encode(params.subject),
    sep,
    saltBytes,
  );
  const digest = await sha256Digest(preimage);
  return `0x${bytesToHex(digest)}`;
}

async function deriveLegacyUserIdHash(
  subject: string,
  appSalt: Uint8Array | string,
): Promise<string> {
  const saltBytes = normalizeAppSalt(appSalt);
  const sep = new Uint8Array([0x1f]);
  const preimage = concatBytes(
    textEncoder.encode("muabase.legacy_uid.v1"),
    sep,
    textEncoder.encode(subject),
    sep,
    saltBytes,
  );
  const digest = await sha256Digest(preimage);
  return `0x${bytesToHex(digest)}`;
}

/**
 * Parses a compact 3-part JWS/OIDC JWT (`header.payload.signature`).
 */
export function parseOidcJwt(idToken: string): {
  header: OidcJwtHeader;
  claims: OidcJwtClaims;
  signingInput: string;
  signatureBytes: Uint8Array<ArrayBuffer>;
} {
  if (typeof idToken !== "string" || idToken.trim().length === 0) {
    throw new Error("OIDC idToken must be a non-empty JWT string");
  }
  const parts = idToken.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || parts[2] === undefined) {
    throw new Error("OIDC idToken must be a 3-part compact JWS");
  }

  let header: unknown;
  let claims: unknown;
  try {
    header = JSON.parse(textDecoder.decode(decodeBase64Url(parts[0])));
    claims = JSON.parse(textDecoder.decode(decodeBase64Url(parts[1])));
  } catch (err) {
    throw new Error(
      `Malformed OIDC JWT JSON payload: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (!header || typeof header !== "object" || Array.isArray(header)) {
    throw new Error("OIDC JWT header must be a JSON object");
  }
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) {
    throw new Error("OIDC JWT claims must be a JSON object");
  }
  const typedHeader = header as OidcJwtHeader;
  if (typeof typedHeader.alg !== "string" || typedHeader.alg.trim().length === 0) {
    throw new Error("OIDC JWT header missing alg");
  }

  const signatureBytes =
    parts[2].length === 0 ? new Uint8Array(new ArrayBuffer(0)) : decodeBase64Url(parts[2]);

  return {
    header: typedHeader,
    claims: claims as OidcJwtClaims,
    signingInput: `${parts[0]}.${parts[1]}`,
    signatureBytes,
  };
}

/**
 * Validates standard OIDC / Supabase JWT claims (`iss`, `sub`, `aud`, `nonce`, `exp`, `nbf`).
 */
export function validateOidcJwtClaims(
  idToken: string,
  options: OidcValidationOptions = {},
): { header: OidcJwtHeader; claims: OidcJwtClaims } {
  const { header, claims } = parseOidcJwt(idToken);

  if (typeof claims.iss !== "string" || claims.iss.trim().length === 0) {
    throw new Error("OIDC JWT missing non-empty iss claim");
  }
  if (typeof claims.sub !== "string" || claims.sub.trim().length === 0) {
    throw new Error("OIDC JWT missing non-empty sub claim");
  }

  if (options.expectedIssuer !== undefined) {
    const actualIss = normalizeIssuer(claims.iss);
    const expectedIss = normalizeIssuer(options.expectedIssuer);
    if (actualIss !== expectedIss) {
      throw new Error(`OIDC issuer mismatch: expected '${expectedIss}', got '${actualIss}'`);
    }
  }

  if (options.expectedAudience !== undefined) {
    const expectedList = Array.isArray(options.expectedAudience)
      ? options.expectedAudience
      : [options.expectedAudience];
    const actualList = Array.isArray(claims.aud)
      ? claims.aud
      : typeof claims.aud === "string"
        ? [claims.aud]
        : [];
    const matched = expectedList.some((expected) => actualList.includes(expected));
    if (!matched) {
      throw new Error(
        `OIDC audience mismatch: expected one of [${expectedList.join(", ")}]`,
      );
    }
  }

  if (options.expectedNonce !== undefined) {
    if (claims.nonce !== options.expectedNonce) {
      throw new Error("OIDC nonce mismatch");
    }
  }

  if (typeof claims.exp !== "number" || !Number.isInteger(claims.exp)) {
    throw new Error("OIDC JWT missing integer exp claim");
  }

  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  const clockSkewSec = options.clockSkewSec ?? 60;
  if (!Number.isFinite(nowSec) || !Number.isFinite(clockSkewSec) || clockSkewSec < 0) {
    throw new Error("Invalid nowSec or clockSkewSec validation option");
  }

  if (nowSec > claims.exp + clockSkewSec) {
    throw new Error(`OIDC JWT expired at ${claims.exp}`);
  }
  if (claims.nbf !== undefined) {
    if (typeof claims.nbf !== "number" || !Number.isInteger(claims.nbf)) {
      throw new Error("OIDC JWT nbf claim must be an integer");
    }
    if (nowSec + clockSkewSec < claims.nbf) {
      throw new Error(`OIDC JWT not valid before ${claims.nbf}`);
    }
  }

  return { header, claims };
}

/**
 * Verifies an OIDC / Supabase JWT cryptographic signature using WebCrypto (`RS256` or `ES256`).
 * Fails closed (`false`) on `alg: "none"`, unsupported algorithms, key-type mismatch, or bad signatures.
 */
export async function verifyOidcJwtSignature(
  idToken: string,
  jwk: JsonWebKey,
): Promise<boolean> {
  if (!jwk || typeof jwk !== "object") {
    throw new Error("JWK must be a valid public JsonWebKey object");
  }

  const { header, signingInput, signatureBytes } = parseOidcJwt(idToken);
  const alg = header.alg;

  if (!alg || alg.toLowerCase() === "none") {
    return false;
  }
  if (jwk.alg && jwk.alg !== alg) {
    return false;
  }
  if (signatureBytes.byteLength === 0) {
    return false;
  }

  const signingBytes = textEncoder.encode(signingInput);
  const data = new Uint8Array(new ArrayBuffer(signingBytes.byteLength));
  data.set(signingBytes);

  if (alg === "RS256") {
    if (jwk.kty !== "RSA") {
      return false;
    }
    const cryptoKey = await globalThis.crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    return globalThis.crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      cryptoKey,
      signatureBytes,
      data,
    );
  }

  if (alg === "ES256") {
    if (jwk.kty !== "EC" || jwk.crv !== "P-256" || signatureBytes.byteLength !== 64) {
      return false;
    }
    const cryptoKey = await globalThis.crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    return globalThis.crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      cryptoKey,
      signatureBytes,
      data,
    );
  }

  return false;
}

/**
 * Builds validated `auth-delg::registerPasskey` wire arguments with zero-PII hashed credential & RP IDs.
 */
export async function buildPasskeyRegistrationArgs(params: {
  account: string;
  credentialId: Uint8Array | string;
  rpId: string;
  pubkeySpki: Uint8Array | string;
  allowedServices: string[];
  recoveryAccount: string;
}): Promise<PasskeyRegistrationPayload> {
  const account = typeof params.account === "string" ? params.account.trim() : "";
  if (!account || account.includes("@") || /\s/.test(account)) {
    throw new Error("Passkey account must be a non-empty account name without email PII");
  }
  const rpId = typeof params.rpId === "string" ? params.rpId.trim() : "";
  if (!rpId) {
    throw new Error("Passkey rpId must be non-empty");
  }
  const recoveryAccount =
    typeof params.recoveryAccount === "string" ? params.recoveryAccount.trim() : "";
  if (!recoveryAccount || recoveryAccount === account) {
    throw new Error(
      "Passkey registration requires a distinct non-empty recoveryAccount to prevent lockout",
    );
  }

  if (!Array.isArray(params.allowedServices)) {
    throw new Error("allowedServices must be an array of canonical service slugs");
  }
  const allowedServices: string[] = [];
  for (const svc of params.allowedServices) {
    const clean = typeof svc === "string" ? svc.trim() : "";
    if (!clean) {
      throw new Error("allowedServices cannot contain empty entries");
    }
    if (!allowedServices.includes(clean)) {
      allowedServices.push(clean);
    }
  }
  if (allowedServices.length === 0) {
    throw new Error("allowedServices must contain at least one scoped service");
  }

  const spkiBytes = assertValidP256Spki(params.pubkeySpki);
  const credentialBytes =
    typeof params.credentialId === "string"
      ? textEncoder.encode(params.credentialId)
      : params.credentialId;
  if (!(credentialBytes instanceof Uint8Array) || credentialBytes.byteLength === 0) {
    throw new Error("credentialId must be non-empty");
  }

  const credentialIdHash = `0x${bytesToHex(await sha256Digest(credentialBytes))}`;
  const rpIdHash = `0x${bytesToHex(await sha256Digest(textEncoder.encode(rpId)))}`;

  return {
    account,
    credential_id_hash: assertValidSha256Commitment(credentialIdHash, "credential_id_hash"),
    rp_id_hash: assertValidSha256Commitment(rpIdHash, "rp_id_hash"),
    pubkey_spki: bytesToHex(spkiBytes),
    allowed_services: allowedServices,
    recovery_account: recoveryAccount,
  };
}

/**
 * Validates an OIDC / Supabase Auth JWT, derives zero-PII commitments, prepares scoped passkey +
 * `domain_badge` payloads, and optionally seals private profile fields into an off-chain AES-256-GCM envelope.
 */
export async function buildOAuthToPasskeyMigrationPlan(
  input: OAuthMigrationPlanInput,
): Promise<OAuthMigrationPlan> {
  const { claims } = validateOidcJwtClaims(input.idToken, input.validation);

  if (input.jwk !== undefined) {
    const sigOk = await verifyOidcJwtSignature(input.idToken, input.jwk);
    if (!sigOk) {
      throw new Error("OIDC JWT signature verification failed");
    }
  }

  const issuer = normalizeIssuer(claims.iss!);
  const subject = claims.sub!;
  const oauthSubjectCommitment = await deriveOAuthSubjectCommitment({
    issuer,
    subject,
    appSalt: input.appSalt,
  });
  const legacyUserIdHash = await deriveLegacyUserIdHash(subject, input.appSalt);

  const passkeyRegistration = await buildPasskeyRegistrationArgs({
    account: input.account,
    credentialId: input.credentialId,
    rpId: input.rpId,
    pubkeySpki: input.pubkeySpki,
    allowedServices: input.allowedServices,
    recoveryAccount: input.recoveryAccount,
  });

  const badgeDomain = (input.badgeDomain ?? "oauth-verified").trim();
  if (!badgeDomain) {
    throw new Error("badgeDomain must be non-empty");
  }

  const domainBadgeArgs = {
    account: passkeyRegistration.account,
    domain: badgeDomain,
    certHash: oauthSubjectCommitment,
  };

  let profileEnvelope: SelectiveDisclosureEnvelope | undefined;
  if (input.privateProfile !== undefined) {
    if (!input.profileViewers || input.profileViewers.length === 0) {
      throw new Error(
        "profileViewers must contain at least one viewer when sealing privateProfile off-chain",
      );
    }
    profileEnvelope = await sealSelectiveDisclosureEnvelope(
      JSON.stringify({
        provider: input.provider,
        issuer,
        oauthSubjectCommitment,
        legacyUserIdHash,
        ...input.privateProfile,
      }),
      input.profileViewers,
    );
  }

  return {
    provider: input.provider,
    issuer,
    oauthSubjectCommitment,
    legacyUserIdHash,
    badgeDomain,
    passkeyRegistration,
    domainBadgeArgs,
    claims,
    ...(profileEnvelope ? { profileEnvelope } : {}),
  };
}

export interface WebAuthnCredentialLike {
  rawId: ArrayBuffer | ArrayBufferView;
  response: {
    getPublicKey?: () => ArrayBuffer | null;
  };
}

export type PasskeySource =
  | WebAuthnCredentialLike
  | {
      credentialId: Uint8Array | string;
      pubkeySpki: Uint8Array | string;
    };

export interface OAuthMigrationClientLike {
  authDelg: {
    registerPasskey: (args: PasskeyRegistrationPayload) => Promise<any>;
  };
  creds: {
    issueDomainBadge: (args: {
      account: string;
      domain: string;
      certHash: string;
    }) => Promise<any>;
  };
}

export interface MigrateOAuthAccountInput {
  provider: OAuthProvider;
  idToken: string;
  jwk?: JsonWebKey;
  validation?: OidcValidationOptions;
  appSalt: Uint8Array | string;
  account: string;
  recoveryAccount: string;
  passkey: PasskeySource;
  /** Defaults to globalThis.location.hostname in browser environments when omitted. */
  rpId?: string;
  allowedServices: string[];
  badgeDomain?: string;
  privateProfile?: Record<string, unknown>;
  profileViewers?: Array<{ viewerId: string; secret: Uint8Array }>;
}

export interface MigrateOAuthAccountResult {
  account: string;
  provider: OAuthProvider;
  issuer: string;
  badgeDomain: string;
  oauthSubjectCommitment: string;
  legacyUserIdHash: string;
  profileEnvelope?: SelectiveDisclosureEnvelope;
}

/**
 * Extracts and validates a P-256 passkey credential from either a browser WebAuthn
 * `PublicKeyCredential` (`rawId` + `response.getPublicKey()`) or explicit credential inputs.
 */
export function extractWebAuthnPasskey(passkey: PasskeySource): {
  credentialId: Uint8Array | string;
  pubkeySpki: Uint8Array;
} {
  if (!passkey || typeof passkey !== "object") {
    throw new Error("passkey credential is required");
  }
  if ("credentialId" in passkey) {
    return {
      credentialId: passkey.credentialId,
      pubkeySpki: assertValidP256Spki(passkey.pubkeySpki),
    };
  }
  if ("rawId" in passkey) {
    const rawIdBytes =
      passkey.rawId instanceof ArrayBuffer
        ? new Uint8Array(passkey.rawId)
        : ArrayBuffer.isView(passkey.rawId)
          ? new Uint8Array(
              passkey.rawId.buffer,
              passkey.rawId.byteOffset,
              passkey.rawId.byteLength,
            )
          : null;
    if (!rawIdBytes || rawIdBytes.byteLength === 0) {
      throw new Error("WebAuthn credential rawId must be a non-empty ArrayBuffer or view");
    }
    const spkiBuf = passkey.response?.getPublicKey?.();
    if (!spkiBuf) {
      throw new Error(
        "WebAuthn credential response does not expose getPublicKey(); pass P-256 pubkeySpki bytes",
      );
    }
    return {
      credentialId: rawIdBytes,
      pubkeySpki: assertValidP256Spki(new Uint8Array(spkiBuf)),
    };
  }
  throw new Error("Unsupported passkey source; expected WebAuthn credential or credentialId/pubkeySpki");
}

/**
 * One-call OAuth / Supabase Auth -> Passkey onboarding helper.
 * Verifies the OIDC token, binds the scoped WebAuthn passkey in `auth-delg`, issues the
 * matching `domain_badge` in `creds`, and keeps all PII off-chain.
 */
export async function migrateOAuthAccount(
  client: OAuthMigrationClientLike,
  input: MigrateOAuthAccountInput,
): Promise<MigrateOAuthAccountResult> {
  const browserHostname =
    typeof globalThis !== "undefined" &&
    typeof (globalThis as { location?: { hostname?: string } }).location?.hostname === "string"
      ? (globalThis as { location: { hostname: string } }).location.hostname.trim()
      : "";
  const rpId = input.rpId?.trim() || browserHostname;
  if (!rpId) {
    throw new Error("rpId is required outside browser environments");
  }

  const { credentialId, pubkeySpki } = extractWebAuthnPasskey(input.passkey);
  const plan = await buildOAuthToPasskeyMigrationPlan({
    provider: input.provider,
    idToken: input.idToken,
    jwk: input.jwk,
    validation: input.validation,
    appSalt: input.appSalt,
    account: input.account,
    credentialId,
    rpId,
    pubkeySpki,
    allowedServices: input.allowedServices,
    recoveryAccount: input.recoveryAccount,
    badgeDomain: input.badgeDomain,
    privateProfile: input.privateProfile,
    profileViewers: input.profileViewers,
  });

  await client.authDelg.registerPasskey(plan.passkeyRegistration);
  await client.creds.issueDomainBadge(plan.domainBadgeArgs);

  return {
    account: plan.passkeyRegistration.account,
    provider: plan.provider,
    issuer: plan.issuer,
    badgeDomain: plan.badgeDomain,
    oauthSubjectCommitment: plan.oauthSubjectCommitment,
    legacyUserIdHash: plan.legacyUserIdHash,
    ...(plan.profileEnvelope ? { profileEnvelope: plan.profileEnvelope } : {}),
  };
}

/**
 * Zone 1 consequential canonical services that MUST ALWAYS step up to WebAuthn + IntentPreview
 * (never delegated to ephemeral session keys).
 */
export const CONSEQUENTIAL_CANONICAL_SERVICES: ReadonlySet<string> = new Set([
  "tokens",
  "payrails",
  "custody",
  "waqf",
  "escrow",
  "netting",
  "yields",
  "riskpool",
  "groups",
]);

/** Hard ceiling (24 hours) on ephemeral session key TTL in `auth-delg`. */
export const MAX_SESSION_TTL_SEC = 86_400;

export type SessionOriginKind =
  | "web-authn-passkey"
  | "o-auth-bridge"
  | "magic-link-bridge"
  | "guest-ephemeral";

export interface SessionKeyRegistrationPayload {
  account: string;
  session_id_hash: string;
  session_pubkey_spki: string;
  origin_kind: SessionOriginKind;
  allowed_services: string[];
  allowed_methods: string[];
  issued_at_sec: number;
  expires_at_sec: number;
  max_actions: number;
}

export class SessionStepUpRequiredError extends Error {
  readonly service: string;
  readonly method: string;
  readonly reason: string;

  constructor(service: string, method: string, reason: string) {
    super(`WebAuthn + IntentPreview step-up required for ${service}::${method}: ${reason}`);
    this.name = "SessionStepUpRequiredError";
    this.service = service;
    this.method = method;
    this.reason = reason;
  }
}

/**
 * Computes a zero-PII salted SHA-256 commitment for magic-link emails or guest tokens
 * so raw identifiers never touch consensus state.
 */
export async function deriveSessionOriginCommitment(params: {
  kind: "magic-link" | "guest";
  identifier: string;
  appSalt: Uint8Array | string;
}): Promise<string> {
  const cleanId = typeof params.identifier === "string" ? params.identifier.trim().toLowerCase() : "";
  if (!cleanId) {
    throw new Error("Session origin identifier must be non-empty");
  }
  const saltBytes = normalizeAppSalt(params.appSalt);
  const sep = new Uint8Array([0x1f]);
  const domain =
    params.kind === "magic-link" ? "muabase.magic_link.v1" : "muabase.guest_session.v1";
  const preimage = concatBytes(
    textEncoder.encode(domain),
    sep,
    textEncoder.encode(cleanId),
    sep,
    saltBytes,
  );
  return `0x${bytesToHex(await sha256Digest(preimage))}`;
}

/**
 * Enforces the Zone 1 Consequential Action Gate client-side before signing with an ephemeral key.
 * Defaults `requiresIntentPreview` to `true` (fail-closed) so apps must explicitly opt low-stakes
 * custom actions into session-key execution.
 */
export function assertSessionKeyEligible(params: {
  service: string;
  method: string;
  requiresIntentPreview?: boolean;
  hasFinancialFlows?: boolean;
}): void {
  const service = params.service.trim();
  const method = params.method.trim();
  if (CONSEQUENTIAL_CANONICAL_SERVICES.has(service.toLowerCase())) {
    throw new SessionStepUpRequiredError(
      service,
      method,
      `consequential service '${service}' cannot use ephemeral session keys`,
    );
  }
  const requiresPreview = params.requiresIntentPreview ?? true;
  if (requiresPreview) {
    throw new SessionStepUpRequiredError(
      service,
      method,
      "action requires IntentPreview + WebAuthn confirmation",
    );
  }
  if (params.hasFinancialFlows) {
    throw new SessionStepUpRequiredError(
      service,
      method,
      "actions with financial flows require WebAuthn + IntentPreview",
    );
  }
}

export interface EphemeralSessionHandle {
  registration: SessionKeyRegistrationPayload;
  publicKeySpki: Uint8Array;
  /** Signs a low-stakes action digest with the non-extractable WebCrypto P-256 private key. */
  signLowStakesDigest(
    digest: Uint8Array,
    actionMeta: {
      service: string;
      method: string;
      requiresIntentPreview?: boolean;
      hasFinancialFlows?: boolean;
      nowSec?: number;
    },
  ): Promise<Uint8Array>;
}

/**
 * Generates a non-extractable WebCrypto P-256 ephemeral session keypair and builds
 * validated `auth-delg::registerSessionKey` wire arguments for low-stakes writes.
 */
export async function createEphemeralSessionKey(params: {
  account: string;
  originKind: SessionOriginKind;
  originCommitment: string;
  allowedServices: string[];
  allowedMethods?: string[];
  ttlSec?: number;
  maxActions?: number;
  nowSec?: number;
}): Promise<EphemeralSessionHandle> {
  const account = typeof params.account === "string" ? params.account.trim() : "";
  if (!account || account.includes("@") || /\s/.test(account)) {
    throw new Error("Session key account must be a non-empty zero-PII account name");
  }
  const originCommitment = assertValidSha256Commitment(
    params.originCommitment,
    "originCommitment",
  );
  const ttlSec = params.ttlSec ?? 3600;
  if (!Number.isInteger(ttlSec) || ttlSec <= 0 || ttlSec > MAX_SESSION_TTL_SEC) {
    throw new Error(`Session ttlSec must be an integer in [1, ${MAX_SESSION_TTL_SEC}]`);
  }
  const maxActions = params.maxActions ?? 100;
  if (!Number.isInteger(maxActions) || maxActions <= 0) {
    throw new Error("Session maxActions must be a positive integer");
  }
  const allowedServices: string[] = [];
  for (const svc of params.allowedServices) {
    const clean = typeof svc === "string" ? svc.trim() : "";
    if (!clean) throw new Error("allowedServices cannot contain empty entries");
    if (CONSEQUENTIAL_CANONICAL_SERVICES.has(clean.toLowerCase())) {
      throw new Error(
        `Consequential service '${clean}' cannot be delegated to an ephemeral session key; requires WebAuthn + IntentPreview`,
      );
    }
    if (!allowedServices.includes(clean)) allowedServices.push(clean);
  }
  if (allowedServices.length === 0) {
    throw new Error("allowedServices must include at least one low-stakes service");
  }
  const allowedMethods = (params.allowedMethods ?? []).map((m) => m.trim()).filter(Boolean);

  const keyPair = await globalThis.crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false, // non-extractable private key
    ["sign", "verify"],
  );
  const spkiBuf = await globalThis.crypto.subtle.exportKey("spki", keyPair.publicKey);
  const publicKeySpki = assertValidP256Spki(new Uint8Array(spkiBuf));

  const sessionIdDigest = await sha256Digest(
    concatBytes(
      textEncoder.encode("muabase.session_key.v1"),
      new Uint8Array([0x1f]),
      textEncoder.encode(params.originKind),
      new Uint8Array([0x1f]),
      textEncoder.encode(originCommitment),
      new Uint8Array([0x1f]),
      publicKeySpki,
    ),
  );
  const sessionIdHash = assertValidSha256Commitment(
    `0x${bytesToHex(sessionIdDigest)}`,
    "session_id_hash",
  );

  const issuedAt = params.nowSec ?? Math.floor(Date.now() / 1000);
  const expiresAt = issuedAt + ttlSec;

  const registration: SessionKeyRegistrationPayload = {
    account,
    session_id_hash: sessionIdHash,
    session_pubkey_spki: bytesToHex(publicKeySpki),
    origin_kind: params.originKind,
    allowed_services: allowedServices,
    allowed_methods: allowedMethods,
    issued_at_sec: issuedAt,
    expires_at_sec: expiresAt,
    max_actions: maxActions,
  };

  let usedCount = 0;

  return {
    registration,
    publicKeySpki,
    async signLowStakesDigest(digest, actionMeta) {
      assertSessionKeyEligible(actionMeta);
      const now = actionMeta.nowSec ?? Math.floor(Date.now() / 1000);
      if (now >= expiresAt) {
        throw new SessionStepUpRequiredError(
          actionMeta.service,
          actionMeta.method,
          "ephemeral session key expired",
        );
      }
      if (usedCount >= maxActions) {
        throw new SessionStepUpRequiredError(
          actionMeta.service,
          actionMeta.method,
          "ephemeral session key action quota exhausted",
        );
      }
      if (!allowedServices.includes(actionMeta.service)) {
        throw new SessionStepUpRequiredError(
          actionMeta.service,
          actionMeta.method,
          `service '${actionMeta.service}' not in session allowlist`,
        );
      }
      if (
        allowedMethods.length > 0 &&
        !allowedMethods.includes(actionMeta.method) &&
        !allowedMethods.includes(`${actionMeta.service}::${actionMeta.method}`)
      ) {
        throw new SessionStepUpRequiredError(
          actionMeta.service,
          actionMeta.method,
          `method '${actionMeta.service}::${actionMeta.method}' not in session allowlist`,
        );
      }
      const payload = new Uint8Array(new ArrayBuffer(digest.byteLength));
      payload.set(digest);
      const sig = await globalThis.crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        keyPair.privateKey,
        payload,
      );
      usedCount += 1;
      return new Uint8Array(sig);
    },
  };
}
