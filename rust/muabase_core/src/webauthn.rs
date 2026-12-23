//! Deterministic, zero-PII WebAuthn Level 2/3 (P-256) assertion validation for Passkey AA.
//!
//! Isolates WebAuthn `clientDataJSON` + `authenticatorData` envelope validation away from
//! core `VerifySig.cpp`: verifies `type == "webauthn.get"`, base64url `challenge` binding
//! to `transaction_hash`, `rpIdHash`, User Presence (`UP`) bit, synced-passkey-safe
//! `signCount` progression, scoped service allowlists, and mandatory recovery policy.

use crate::codec::sha256_bytes;
use crate::validation::validate_non_zero_digest;
use serde::{Deserialize, Serialize};

/// WebAuthn authenticatorData minimum length: rpIdHash (32) + flags (1) + signCount (4).
pub const MIN_AUTH_DATA_LEN: usize = 37;

/// AuthenticatorData flag bit 0: User Present (UP).
pub const WEBAUTHN_FLAG_UP: u8 = 0x01;

/// AuthenticatorData flag bit 2: User Verified (UV).
pub const WEBAUTHN_FLAG_UV: u8 = 0x04;

/// X.509 SPKI DER length for uncompressed NIST P-256 (`secp256r1`) public keys (91 bytes).
pub const P256_SPKI_DER_LEN: usize = 91;

/// Fixed ASN.1 DER prefix for SubjectPublicKeyInfo (`id-ecPublicKey` + `prime256v1`).
pub const P256_SPKI_PREFIX: [u8; 26] = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
    0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
];

/// Zero-PII passkey registration stored by `auth-delg` (`PasskeyTable`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PasskeyRegistration {
    pub account: String,
    /// SHA-256 of raw WebAuthn credentialId (zero device metadata/PII).
    pub credential_id_hash: [u8; 32],
    /// SHA-256 of relying party ID (e.g. `sha256("waqf.muabase.org")`).
    pub rp_id_hash: [u8; 32],
    /// X.509 SPKI DER-encoded P-256 public key (91 bytes).
    pub pubkey_spki: Vec<u8>,
    /// Last accepted authenticator signature counter (0 permitted for synced passkeys).
    pub sign_count: u32,
    /// Scoped target services this passkey may authorize (e.g. `["staged-tx", "evals"]`).
    pub allowed_services: Vec<String>,
    /// Mandatory recovery account or guardian policy (prevents rpId migration lockout).
    pub recovery_account: String,
    /// Whether UV (biometric/PIN verification) is strictly required in addition to UP.
    pub require_uv: bool,
    pub active: bool,
}

/// Incoming WebAuthn assertion envelope verified against a `PasskeyRegistration`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WebAuthnAssertion {
    pub credential_id_hash: [u8; 32],
    pub authenticator_data: Vec<u8>,
    pub client_data_json: Vec<u8>,
}

/// Verified WebAuthn signing payload ready for P-256 verification and counter update.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VerifiedWebAuthnEnvelope {
    /// `SHA-256(authenticatorData || SHA-256(clientDataJSON))` signed by the P-256 authenticator.
    pub signed_digest: [u8; 32],
    pub new_sign_count: u32,
    pub user_verified: bool,
}

#[derive(Deserialize)]
struct ClientDataPayload {
    #[serde(rename = "type")]
    kind: String,
    challenge: String,
    origin: String,
}

/// Encodes bytes using RFC 4648 base64url without padding (`=`), matching W3C WebAuthn challenge encoding.
pub fn encode_base64url_no_pad(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity((input.len() * 4).saturating_add(2) / 3);
    let mut i = 0;
    while i + 3 <= input.len() {
        let n = ((input[i] as u32) << 16) | ((input[i + 1] as u32) << 8) | (input[i + 2] as u32);
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        out.push(TABLE[(n & 0x3f) as usize] as char);
        i += 3;
    }
    let rem = input.len() - i;
    if rem == 1 {
        let n = (input[i] as u32) << 16;
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
    } else if rem == 2 {
        let n = ((input[i] as u32) << 16) | ((input[i + 1] as u32) << 8);
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
    }
    out
}

/// Validates that `spki` is a canonical 91-byte uncompressed NIST P-256 SubjectPublicKeyInfo.
pub fn validate_p256_spki(spki: &[u8]) -> Result<(), String> {
    if spki.len() != P256_SPKI_DER_LEN {
        return Err(format!(
            "Passkey pubkey_spki must be {P256_SPKI_DER_LEN} bytes (P-256 SPKI DER), got {}",
            spki.len()
        ));
    }
    if spki[..P256_SPKI_PREFIX.len()] != P256_SPKI_PREFIX {
        return Err("Passkey pubkey_spki does not match P-256 (secp256r1) ASN.1 SPKI header".into());
    }
    if spki[P256_SPKI_PREFIX.len()] != 0x04 {
        return Err("Passkey P-256 public key point must use uncompressed 0x04 prefix".into());
    }
    Ok(())
}

/// Validates passkey registration invariants (zero-PII hashes, P-256 SPKI, non-empty scope,
/// and mandatory recovery account to prevent `rpId` origin migration lockout).
#[allow(clippy::too_many_arguments)]
pub fn register_passkey_policy(
    account: impl Into<String>,
    credential_id_hash: [u8; 32],
    rp_id_hash: [u8; 32],
    pubkey_spki: Vec<u8>,
    allowed_services: Vec<String>,
    recovery_account: impl Into<String>,
    require_uv: bool,
) -> Result<PasskeyRegistration, String> {
    let account = account.into().trim().to_string();
    let recovery_account = recovery_account.into().trim().to_string();
    if account.is_empty() {
        return Err("Passkey account must be non-empty".into());
    }
    if recovery_account.is_empty() || recovery_account == account {
        return Err(
            "Passkey registration requires a distinct recovery_account to prevent rpId origin lockout"
                .into(),
        );
    }
    validate_non_zero_digest(&credential_id_hash, "credential_id_hash")?;
    validate_non_zero_digest(&rp_id_hash, "rp_id_hash")?;
    validate_p256_spki(&pubkey_spki)?;

    let mut normalized_services = Vec::new();
    for svc in allowed_services {
        let clean = svc.trim().to_string();
        if clean.is_empty() {
            return Err("allowed_services cannot contain empty service names".into());
        }
        if !normalized_services.contains(&clean) {
            normalized_services.push(clean);
        }
    }
    if normalized_services.is_empty() {
        return Err("Passkey registration must scope at least one allowed service".into());
    }

    Ok(PasskeyRegistration {
        account,
        credential_id_hash,
        rp_id_hash,
        pubkey_spki,
        sign_count: 0,
        allowed_services: normalized_services,
        recovery_account,
        require_uv,
        active: true,
    })
}

/// Deterministically validates a WebAuthn assertion against a registered passkey,
/// target service scope, and expected 32-byte `transaction_hash`.
///
/// Synced-passkey compatibility (W3C WebAuthn Level 3):
/// - If both stored and incoming `signCount` are `0`, assertion is permitted (Apple/Google synced passkeys).
/// - Once either `stored_sign_count > 0` or `incoming_sign_count > 0`, strict monotonicity
///   `incoming_sign_count > stored_sign_count` is enforced to detect cloned hardware authenticators.
pub fn validate_webauthn_assertion(
    registration: &PasskeyRegistration,
    assertion: &WebAuthnAssertion,
    target_service: &str,
    expected_transaction_hash: &[u8; 32],
    expected_origin: Option<&str>,
) -> Result<VerifiedWebAuthnEnvelope, String> {
    if !registration.active {
        return Err("Passkey credential has been revoked".into());
    }
    if registration.credential_id_hash != assertion.credential_id_hash {
        return Err("WebAuthn credential_id_hash mismatch".into());
    }
    if !registration.allowed_services.iter().any(|s| s == target_service) {
        return Err(format!(
            "Passkey is not authorized to invoke service '{target_service}'"
        ));
    }
    validate_non_zero_digest(expected_transaction_hash, "transaction_hash")?;

    if assertion.authenticator_data.len() < MIN_AUTH_DATA_LEN {
        return Err(format!(
            "authenticatorData too short: expected >= {MIN_AUTH_DATA_LEN} bytes, got {}",
            assertion.authenticator_data.len()
        ));
    }
    if assertion.authenticator_data[..32] != registration.rp_id_hash {
        return Err("WebAuthn rpIdHash mismatch against registered relying party".into());
    }

    let flags = assertion.authenticator_data[32];
    if (flags & WEBAUTHN_FLAG_UP) == 0 {
        return Err("WebAuthn User Presence (UP) flag must be set".into());
    }
    let user_verified = (flags & WEBAUTHN_FLAG_UV) != 0;
    if registration.require_uv && !user_verified {
        return Err("WebAuthn User Verification (UV) flag is required by this passkey".into());
    }

    let incoming_sign_count = u32::from_be_bytes([
        assertion.authenticator_data[33],
        assertion.authenticator_data[34],
        assertion.authenticator_data[35],
        assertion.authenticator_data[36],
    ]);
    if (registration.sign_count > 0 || incoming_sign_count > 0)
        && incoming_sign_count <= registration.sign_count
    {
        return Err(format!(
            "WebAuthn signCount rollback detected (incoming {} <= stored {})",
            incoming_sign_count, registration.sign_count
        ));
    }

    let client_data: ClientDataPayload = serde_json::from_slice(&assertion.client_data_json)
        .map_err(|e| format!("Malformed WebAuthn clientDataJSON: {e}"))?;
    if client_data.kind != "webauthn.get" {
        return Err(format!(
            "WebAuthn clientData.type must be 'webauthn.get', got '{}'",
            client_data.kind
        ));
    }
    let expected_challenge = encode_base64url_no_pad(expected_transaction_hash);
    if client_data.challenge != expected_challenge {
        return Err("WebAuthn clientData.challenge does not match transaction_hash".into());
    }
    if client_data.origin.trim().is_empty() {
        return Err("WebAuthn clientData.origin must be non-empty".into());
    }
    if let Some(expected_orig) = expected_origin {
        if client_data.origin != expected_orig {
            return Err(format!(
                "WebAuthn origin mismatch: expected '{expected_orig}', got '{}'",
                client_data.origin
            ));
        }
    }

    let client_data_hash = sha256_bytes(&assertion.client_data_json);
    let mut signed_input = Vec::with_capacity(assertion.authenticator_data.len() + 32);
    signed_input.extend_from_slice(&assertion.authenticator_data);
    signed_input.extend_from_slice(&client_data_hash);
    let signed_digest = sha256_bytes(&signed_input);

    Ok(VerifiedWebAuthnEnvelope {
        signed_digest,
        new_sign_count: incoming_sign_count,
        user_verified,
    })
}
