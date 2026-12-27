import "./_loader.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const {
  OAUTH_COMMITMENT_DOMAIN,
  OIDC_ISSUERS,
  P256_SPKI_DER_LEN,
  SessionStepUpRequiredError,
  assertSessionKeyEligible,
  assertValidP256Spki,
  buildOAuthToPasskeyMigrationPlan,
  buildPasskeyRegistrationArgs,
  createEphemeralSessionKey,
  createMuabaseClient,
  deriveOAuthSubjectCommitment,
  deriveSessionOriginCommitment,
  extractWebAuthnPasskey,
  migrateOAuthAccount,
  openSelectiveDisclosureEnvelope,
  parseOidcJwt,
  validateOidcJwtClaims,
  verifyOidcJwtSignature,
} = await import("../dist/core.js");

function toBase64Url(input) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : new Uint8Array(input);
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function signJwtRs256(header, payload, privateKey) {
  const h = toBase64Url(JSON.stringify(header));
  const p = toBase64Url(JSON.stringify(payload));
  const signingInput = `${h}.${p}`;
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    privateKey,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${toBase64Url(sig)}`;
}

async function signJwtEs256(header, payload, privateKey) {
  const h = toBase64Url(JSON.stringify(header));
  const p = toBase64Url(JSON.stringify(payload));
  const signingInput = `${h}.${p}`;
  const sig = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${toBase64Url(sig)}`;
}

test("GIVEN OAuth issuer, sub, and appSalt WHEN deriving subject commitment THEN output is deterministic, normalized, and domain-separated", async () => {
  assert.equal(OAUTH_COMMITMENT_DOMAIN, "muabase.oauth.v1");
  const salt = "starvy-prod-oauth-salt-v1";

  const c1 = await deriveOAuthSubjectCommitment({
    issuer: OIDC_ISSUERS.google,
    subject: "110169484474386276334",
    appSalt: salt,
  });
  const c2 = await deriveOAuthSubjectCommitment({
    issuer: `${OIDC_ISSUERS.google}/`,
    subject: "110169484474386276334",
    appSalt: salt,
  });
  const cOtherIssuer = await deriveOAuthSubjectCommitment({
    issuer: OIDC_ISSUERS.apple,
    subject: "110169484474386276334",
    appSalt: salt,
  });
  const cOtherSalt = await deriveOAuthSubjectCommitment({
    issuer: OIDC_ISSUERS.google,
    subject: "110169484474386276334",
    appSalt: "starvy-prod-oauth-salt-v2",
  });

  assert.match(c1, /^0x[0-9a-f]{64}$/);
  assert.equal(c1, c2);
  assert.notEqual(c1, cOtherIssuer);
  assert.notEqual(c1, cOtherSalt);

  await assert.rejects(
    () => deriveOAuthSubjectCommitment({ issuer: "", subject: "sub123", appSalt: salt }),
    /issuer/i,
  );
  await assert.rejects(
    () => deriveOAuthSubjectCommitment({ issuer: OIDC_ISSUERS.google, subject: " ", appSalt: salt }),
    /subject/i,
  );
  await assert.rejects(
    () => deriveOAuthSubjectCommitment({ issuer: OIDC_ISSUERS.google, subject: "sub123", appSalt: "too-short" }),
    /appSalt/i,
  );
  await assert.rejects(
    () =>
      deriveOAuthSubjectCommitment({
        issuer: OIDC_ISSUERS.google,
        subject: "sub123",
        appSalt: new Uint8Array(8),
      }),
    /appSalt/i,
  );
});

test("GIVEN RS256 and ES256 OIDC JWTs WHEN verifying cryptographic signatures via WebCrypto THEN valid tokens pass and tampered or alg=none tokens fail", async () => {
  const nowSec = 1_780_000_000;
  const payload = {
    iss: OIDC_ISSUERS.google,
    sub: "google-sub-99182",
    aud: "starvy-web.apps.googleusercontent.com",
    nonce: "nonce-xyz",
    iat: nowSec - 60,
    exp: nowSec + 3600,
    email: "diner@example.com",
  };

  // RS256
  const rsaKeys = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const rsaJwk = await crypto.subtle.exportKey("jwk", rsaKeys.publicKey);
  const rsaJwt = await signJwtRs256({ alg: "RS256", typ: "JWT", kid: "k1" }, payload, rsaKeys.privateKey);
  assert.equal(await verifyOidcJwtSignature(rsaJwt, rsaJwk), true);

  // Tampered payload
  const [h, , s] = rsaJwt.split(".");
  const tamperedPayload = toBase64Url(JSON.stringify({ ...payload, sub: "attacker-sub" }));
  assert.equal(await verifyOidcJwtSignature(`${h}.${tamperedPayload}.${s}`, rsaJwk), false);

  // Tampered signature
  const badSig = s.slice(0, -2) + (s.endsWith("AA") ? "BB" : "AA");
  assert.equal(await verifyOidcJwtSignature(`${h}.${rsaJwt.split(".")[1]}.${badSig}`, rsaJwk), false);

  // alg=none downgrade rejected
  const noneJwt = `${toBase64Url(JSON.stringify({ alg: "none", typ: "JWT" }))}.${toBase64Url(
    JSON.stringify(payload),
  )}.`;
  assert.equal(await verifyOidcJwtSignature(noneJwt, rsaJwk), false);

  // ES256 (Supabase / Apple style)
  const ecKeys = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const ecJwk = await crypto.subtle.exportKey("jwk", ecKeys.publicKey);
  const ecJwt = await signJwtEs256({ alg: "ES256", typ: "JWT", kid: "sb-1" }, payload, ecKeys.privateKey);
  assert.equal(await verifyOidcJwtSignature(ecJwt, ecJwk), true);
  // Key-type confusion rejected
  assert.equal(await verifyOidcJwtSignature(ecJwt, rsaJwk), false);
  assert.equal(await verifyOidcJwtSignature(rsaJwt, ecJwk), false);
});

test("GIVEN OIDC JWT claims WHEN validating iss, aud, nonce, exp, and nbf THEN enforces standard OIDC invariants", async () => {
  const nowSec = 1_780_000_000;
  const makeUnsigned = (claims) =>
    `${toBase64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${toBase64Url(
      JSON.stringify(claims),
    )}.sig`;

  const validJwt = makeUnsigned({
    iss: "https://proj.supabase.co/auth/v1/",
    sub: "550e8400-e29b-41d4-a716-446655440000",
    aud: ["authenticated", "starvy-client"],
    nonce: "nonce-123",
    nbf: nowSec - 10,
    exp: nowSec + 600,
  });

  const parsed = parseOidcJwt(validJwt);
  assert.equal(parsed.header.alg, "RS256");

  const validated = validateOidcJwtClaims(validJwt, {
    expectedIssuer: "https://proj.supabase.co/auth/v1",
    expectedAudience: "authenticated",
    expectedNonce: "nonce-123",
    nowSec,
  });
  assert.equal(validated.claims.sub, "550e8400-e29b-41d4-a716-446655440000");

  assert.throws(
    () => validateOidcJwtClaims(validJwt, { expectedIssuer: "https://evil.example", nowSec }),
    /issuer mismatch/i,
  );
  assert.throws(
    () => validateOidcJwtClaims(validJwt, { expectedAudience: "wrong-aud", nowSec }),
    /audience mismatch/i,
  );
  assert.throws(
    () => validateOidcJwtClaims(validJwt, { expectedNonce: "wrong-nonce", nowSec }),
    /nonce mismatch/i,
  );
  assert.throws(
    () => validateOidcJwtClaims(validJwt, { nowSec: nowSec + 700, clockSkewSec: 60 }),
    /expired/i,
  );
  assert.throws(
    () => validateOidcJwtClaims(validJwt, { nowSec: nowSec - 120, clockSkewSec: 10 }),
    /not valid before/i,
  );
});

test("GIVEN WebCrypto P-256 SPKI keypair WHEN building passkey registration args THEN accepts canonical 91-byte SPKI and rejects malformed keys or self-recovery", async () => {
  const passkeyPair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const spkiBuf = await crypto.subtle.exportKey("spki", passkeyPair.publicKey);
  const spkiBytes = new Uint8Array(spkiBuf);
  assert.equal(spkiBytes.length, P256_SPKI_DER_LEN);

  const verified = assertValidP256Spki(spkiBytes);
  assert.equal(verified.length, P256_SPKI_DER_LEN);

  const reg = await buildPasskeyRegistrationArgs({
    account: "alice",
    credentialId: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
    rpId: "starvy.example.com",
    pubkeySpki: spkiBytes,
    allowedServices: ["evals", "staged-tx", "evals", "lease"],
    recoveryAccount: "alice-guardian",
  });
  assert.equal(reg.account, "alice");
  assert.match(reg.credential_id_hash, /^0x[0-9a-f]{64}$/);
  assert.match(reg.rp_id_hash, /^0x[0-9a-f]{64}$/);
  assert.equal(reg.pubkey_spki.length, 182);
  assert.deepEqual(reg.allowed_services, ["evals", "staged-tx", "lease"]);
  assert.equal(reg.recovery_account, "alice-guardian");

  // Reject wrong key length or wrong curve prefix
  assert.throws(() => assertValidP256Spki(spkiBytes.slice(0, 64)), /91 bytes/);
  const badHeader = new Uint8Array(spkiBytes);
  badHeader[0] = 0x31;
  assert.throws(() => assertValidP256Spki(badHeader), /ASN\.1 SPKI header/);

  const p384Pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-384" },
    true,
    ["sign", "verify"],
  );
  const p384Spki = new Uint8Array(await crypto.subtle.exportKey("spki", p384Pair.publicKey));
  assert.throws(() => assertValidP256Spki(p384Spki), /91 bytes/);

  await assert.rejects(
    () =>
      buildPasskeyRegistrationArgs({
        account: "alice",
        credentialId: "cred-1",
        rpId: "starvy.example.com",
        pubkeySpki: spkiBytes,
        allowedServices: ["evals"],
        recoveryAccount: "alice",
      }),
    /distinct non-empty recoveryAccount/,
  );

  await assert.rejects(
    () =>
      buildPasskeyRegistrationArgs({
        account: "alice@example.com",
        credentialId: "cred-1",
        rpId: "starvy.example.com",
        pubkeySpki: spkiBytes,
        allowedServices: ["evals"],
        recoveryAccount: "alice-guardian",
      }),
    /email PII/,
  );
});

test("GIVEN Supabase & Google OAuth JWTs WHEN building migration plan THEN emits zero-PII on-chain payloads and seals private profile off-chain", async () => {
  const nowSec = 1_780_000_000;
  const passkeyPair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const spkiBytes = new Uint8Array(await crypto.subtle.exportKey("spki", passkeyPair.publicKey));

  const supaKeys = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const supaJwk = await crypto.subtle.exportKey("jwk", supaKeys.publicKey);
  const supabaseJwt = await signJwtEs256(
    { alg: "ES256", typ: "JWT" },
    {
      iss: "https://starvy-app.supabase.co/auth/v1",
      sub: "auth0-user-secret-998877",
      aud: "authenticated",
      role: "authenticated",
      email: "maya.lin@starvy.example",
      user_metadata: { full_name: "Maya Lin" },
      exp: nowSec + 3600,
    },
    supaKeys.privateKey,
  );

  const userSecret = crypto.getRandomValues(new Uint8Array(32));
  const plan = await buildOAuthToPasskeyMigrationPlan({
    provider: "supabase",
    idToken: supabaseJwt,
    jwk: supaJwk,
    validation: {
      expectedIssuer: "https://starvy-app.supabase.co/auth/v1",
      expectedAudience: "authenticated",
      nowSec,
    },
    appSalt: "starvy-migration-salt-2026",
    account: "mayalin",
    credentialId: "webauthn-cred-maya-1",
    rpId: "starvy.example.com",
    pubkeySpki: spkiBytes,
    allowedServices: ["evals", "staged-tx", "groups", "lease"],
    recoveryAccount: "maya-guardian",
    badgeDomain: "verified-diner",
    privateProfile: {
      displayName: "Maya Lin",
      email: "maya.lin@starvy.example",
      savedListsCount: 14,
    },
    profileViewers: [{ viewerId: "mayalin", secret: userSecret }],
  });

  assert.equal(plan.provider, "supabase");
  assert.equal(plan.issuer, "https://starvy-app.supabase.co/auth/v1");
  assert.match(plan.oauthSubjectCommitment, /^0x[0-9a-f]{64}$/);
  assert.match(plan.legacyUserIdHash, /^0x[0-9a-f]{64}$/);
  assert.notEqual(plan.oauthSubjectCommitment, plan.legacyUserIdHash);
  assert.equal(plan.domainBadgeArgs.account, "mayalin");
  assert.equal(plan.domainBadgeArgs.domain, "verified-diner");
  assert.equal(plan.domainBadgeArgs.certHash, plan.oauthSubjectCommitment);

  // Zero plaintext PII anywhere in on-chain args
  const onChainSerialized = JSON.stringify({
    passkeyRegistration: plan.passkeyRegistration,
    domainBadgeArgs: plan.domainBadgeArgs,
  });
  assert.ok(!onChainSerialized.includes("maya.lin@starvy.example"));
  assert.ok(!onChainSerialized.includes("Maya Lin"));
  assert.ok(!onChainSerialized.includes("auth0-user-secret-998877"));

  // Private profile decrypts cleanly via SelectiveDisclosureEnvelope
  assert.ok(plan.profileEnvelope);
  const opened = JSON.parse(
    await openSelectiveDisclosureEnvelope(plan.profileEnvelope, "mayalin", userSecret),
  );
  assert.equal(opened.email, "maya.lin@starvy.example");
  assert.equal(opened.oauthSubjectCommitment, plan.oauthSubjectCommitment);

  // Google RS256 flow + signature failure check
  const googleKeys = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const googleJwk = await crypto.subtle.exportKey("jwk", googleKeys.publicKey);
  const googleJwt = await signJwtRs256(
    { alg: "RS256", typ: "JWT" },
    {
      iss: OIDC_ISSUERS.google,
      sub: "google-uid-442211",
      aud: "starvy-client-id",
      email: "omar@example.org",
      exp: nowSec + 1800,
    },
    googleKeys.privateKey,
  );

  const googlePlan = await buildOAuthToPasskeyMigrationPlan({
    provider: "google",
    idToken: googleJwt,
    jwk: googleJwk,
    validation: {
      expectedIssuer: OIDC_ISSUERS.google,
      expectedAudience: "starvy-client-id",
      nowSec,
    },
    appSalt: "starvy-migration-salt-2026",
    account: "omar",
    credentialId: "webauthn-cred-omar-1",
    rpId: "starvy.example.com",
    pubkeySpki: spkiBytes,
    allowedServices: ["evals"],
    recoveryAccount: "omar-guardian",
  });
  assert.equal(googlePlan.badgeDomain, "oauth-verified");

  // Rejects mismatched JWK
  await assert.rejects(
    () =>
      buildOAuthToPasskeyMigrationPlan({
        provider: "google",
        idToken: googleJwt,
        jwk: supaJwk,
        validation: { nowSec },
        appSalt: "starvy-migration-salt-2026",
        account: "omar",
        credentialId: "webauthn-cred-omar-1",
        rpId: "starvy.example.com",
        pubkeySpki: spkiBytes,
        allowedServices: ["evals"],
        recoveryAccount: "omar-guardian",
      }),
    /signature verification failed/i,
  );
});

test("GIVEN browser PublicKeyCredential and migrateOAuthAccount WHEN called THEN extracts P-256 SPKI and dispatches auth-delg and creds in one call", async () => {
  const nowSec = 1_780_000_000;
  const passkeyPair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const spkiBuf = await crypto.subtle.exportKey("spki", passkeyPair.publicKey);
  const rawId = new Uint8Array([10, 20, 30, 40, 50, 60]).buffer;

  const extracted = extractWebAuthnPasskey({
    rawId,
    response: { getPublicKey: () => spkiBuf },
  });
  assert.equal(extracted.pubkeySpki.length, P256_SPKI_DER_LEN);
  assert.equal(extracted.credentialId.length, 6);

  assert.throws(
    () =>
      extractWebAuthnPasskey({
        rawId,
        response: { getPublicKey: () => null },
      }),
    /getPublicKey/,
  );

  const supaKeys = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const supaJwk = await crypto.subtle.exportKey("jwk", supaKeys.publicKey);
  const jwt = await signJwtEs256(
    { alg: "ES256", typ: "JWT" },
    {
      iss: "https://starvy-app.supabase.co/auth/v1",
      sub: "supabase-uid-7711",
      aud: "authenticated",
      exp: nowSec + 3600,
    },
    supaKeys.privateKey,
  );

  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response(JSON.stringify({ ok: true }));
  };

  try {
    const client = createMuabaseClient({ endpoint: "https://node.muabase.org", account: "samira" });
    const res = await migrateOAuthAccount(client, {
      provider: "supabase",
      idToken: jwt,
      jwk: supaJwk,
      validation: {
        expectedIssuer: "https://starvy-app.supabase.co/auth/v1",
        expectedAudience: "authenticated",
        nowSec,
      },
      appSalt: "starvy-migration-salt-2026",
      account: "samira",
      recoveryAccount: "samira-guardian",
      passkey: {
        rawId,
        response: { getPublicKey: () => spkiBuf },
      },
      rpId: "starvy.example.com",
      allowedServices: ["evals", "staged-tx", "groups", "lease"],
      badgeDomain: "verified-diner",
    });

    assert.equal(res.account, "samira");
    assert.equal(res.badgeDomain, "verified-diner");
    assert.match(res.oauthSubjectCommitment, /^0x[0-9a-f]{64}$/);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, "https://node.muabase.org/api/auth-delg/action/registerPasskey");
    assert.equal(calls[0].body.recovery_account, "samira-guardian");
    assert.equal(calls[1].url, "https://node.muabase.org/api/creds/action/issueDomainBadge");
    assert.equal(calls[1].body.cert_hash, res.oauthSubjectCommitment);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GIVEN ephemeral session keys WHEN signing low-stakes writes vs consequential actions THEN low-stakes pass and consequential actions force WebAuthn step-up", async () => {
  const originCommitment = await deriveSessionOriginCommitment({
    kind: "magic-link",
    identifier: "alice@example.com",
    appSalt: "muabase-app-salt-2026",
  });
  assert.match(originCommitment, /^0x[0-9a-f]{64}$/);

  for (const banned of ["custody", "Custody", "TOKENS"]) {
    await assert.rejects(
      () =>
        createEphemeralSessionKey({
          account: "alice",
          originKind: "magic-link-bridge",
          originCommitment,
          allowedServices: [banned],
        }),
      /Consequential service/i,
    );
  }

  const session = await createEphemeralSessionKey({
    account: "alice",
    originKind: "magic-link-bridge",
    originCommitment,
    allowedServices: ["notes-app"],
    allowedMethods: ["notes-app::saveDraft"],
    ttlSec: 3600,
    maxActions: 2,
    nowSec: 1_000,
  });

  assert.equal(session.publicKeySpki.length, 91);
  assert.equal(session.registration.expires_at_sec, 4_600);

  const digest = new Uint8Array(32).fill(0x42);
  const sig = await session.signLowStakesDigest(digest, {
    service: "notes-app",
    method: "saveDraft",
    requiresIntentPreview: false,
    hasFinancialFlows: false,
    nowSec: 2_000,
  });
  assert.equal(sig.length, 64);

  assert.throws(
    () => assertSessionKeyEligible({ service: "notes-app", method: "saveDraft" }),
    SessionStepUpRequiredError,
  );
  await assert.rejects(
    () =>
      session.signLowStakesDigest(digest, {
        service: "notes-app",
        method: "saveDraft",
        requiresIntentPreview: false,
        hasFinancialFlows: true,
        nowSec: 2_000,
      }),
    SessionStepUpRequiredError,
  );
  await assert.rejects(
    () =>
      session.signLowStakesDigest(digest, {
        service: "notes-app",
        method: "saveDraft",
        requiresIntentPreview: false,
        nowSec: 4_600,
      }),
    SessionStepUpRequiredError,
  );
});
