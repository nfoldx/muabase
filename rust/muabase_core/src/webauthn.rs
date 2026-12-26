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

/// Hard-banned canonical financial, custody, and governance services that MUST ALWAYS
/// require WebAuthn + `muabase.intent.v1` `IntentPreview` (never ephemeral session keys).
pub const CONSEQUENTIAL_CANONICAL_SERVICES: [&str; 9] = [
    "tokens",
    "payrails",
    "custody",
    "waqf",
    "escrow",
    "netting",
    "yields",
    "riskpool",
    "groups",
];

/// Hard ceiling (24 hours) on ephemeral session key TTL in `auth-delg`.
pub const MAX_SESSION_TTL_SEC: u64 = 86_400;

/// Returns `true` if `service` is in the Zone 1 consequential service set (case-insensitive).
pub fn is_consequential_service(service: &str) -> bool {
    let clean = service.trim().to_ascii_lowercase();
    CONSEQUENTIAL_CANONICAL_SERVICES.contains(&clean.as_str())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SessionOriginKind {
    WebAuthnPasskey,
    OAuthBridge,
    MagicLinkBridge,
    GuestEphemeral,
}

/// Scoped, short-lived ephemeral session key stored by `auth-delg` for low-stakes writes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionKeyGrant {
    pub account: String,
    /// Zero-PII 32-byte commitment identifying the session origin.
    pub session_id_hash: [u8; 32],
    /// X.509 SPKI DER-encoded P-256 ephemeral public key (91 bytes).
    pub session_pubkey_spki: Vec<u8>,
    pub origin_kind: SessionOriginKind,
    /// Low-stakes service allowlist (must contain zero consequential services).
    pub allowed_services: Vec<String>,
    /// Optional explicit `"service::method"` allowlist (empty = any low-stakes method on `allowed_services`).
    pub allowed_methods: Vec<String>,
    pub issued_at_sec: u64,
    pub expires_at_sec: u64,
    pub max_actions: u32,
    pub actions_used: u32,
    pub revoked: bool,
}

/// Validates and constructs a scoped ephemeral `SessionKeyGrant` for `auth-delg`.
/// Fails closed if any consequential service is requested or TTL exceeds `MAX_SESSION_TTL_SEC`.
#[allow(clippy::too_many_arguments)]
pub fn register_session_key_grant(
    account: impl Into<String>,
    session_id_hash: [u8; 32],
    session_pubkey_spki: Vec<u8>,
    origin_kind: SessionOriginKind,
    allowed_services: Vec<String>,
    allowed_methods: Vec<String>,
    issued_at_sec: u64,
    expires_at_sec: u64,
    max_actions: u32,
) -> Result<SessionKeyGrant, String> {
    let account = account.into().trim().to_string();
    if account.is_empty() || account.contains('@') {
        return Err("Session key account must be a non-empty zero-PII account name".into());
    }
    validate_non_zero_digest(&session_id_hash, "session_id_hash")?;
    validate_p256_spki(&session_pubkey_spki)?;

    if expires_at_sec <= issued_at_sec {
        return Err("Session key expires_at_sec must be strictly greater than issued_at_sec".into());
    }
    let ttl = expires_at_sec - issued_at_sec;
    if ttl > MAX_SESSION_TTL_SEC {
        return Err(format!(
            "Session key TTL {ttl}s exceeds hard maximum of {MAX_SESSION_TTL_SEC}s (24h)"
        ));
    }
    if max_actions == 0 {
        return Err("Session key max_actions must be >= 1".into());
    }

    let mut normalized_services = Vec::new();
    for svc in allowed_services {
        let clean = svc.trim().to_string();
        if clean.is_empty() {
            return Err("allowed_services cannot contain empty service names".into());
        }
        if is_consequential_service(&clean) {
            return Err(format!(
                "Consequential service '{clean}' cannot be delegated to an ephemeral session key; requires WebAuthn + IntentPreview"
            ));
        }
        if !normalized_services.contains(&clean) {
            normalized_services.push(clean);
        }
    }
    if normalized_services.is_empty() {
        return Err("Session key must scope at least one low-stakes allowed service".into());
    }

    let mut normalized_methods = Vec::new();
    for m in allowed_methods {
        let clean = m.trim().to_string();
        if clean.is_empty() {
            return Err("allowed_methods cannot contain empty entries".into());
        }
        if !normalized_methods.contains(&clean) {
            normalized_methods.push(clean);
        }
    }

    Ok(SessionKeyGrant {
        account,
        session_id_hash,
        session_pubkey_spki,
        origin_kind,
        allowed_services: normalized_services,
        allowed_methods: normalized_methods,
        issued_at_sec,
        expires_at_sec,
        max_actions,
        actions_used: 0,
        revoked: false,
    })
}

/// Deterministically authorizes a low-stakes action using an ephemeral `SessionKeyGrant`.
/// Enforces the Zone 1 Consequential Action Gate: any consequential service, any action
/// with `requires_intent_preview == true`, or any action carrying financial flows is
/// unconditionally rejected and must step up to WebAuthn + `muabase.intent.v1` `intent_hash`.
pub fn validate_session_key_authorization(
    grant: &SessionKeyGrant,
    target_service: &str,
    target_method: &str,
    requires_intent_preview: bool,
    has_financial_flows: bool,
    now_sec: u64,
) -> Result<u32, String> {
    if grant.revoked {
        return Err("Ephemeral session key has been revoked".into());
    }
    if now_sec >= grant.expires_at_sec {
        return Err("Ephemeral session key has expired; re-authenticate or step up to WebAuthn".into());
    }
    if grant.actions_used >= grant.max_actions {
        return Err(format!(
            "Ephemeral session key action quota exhausted ({}/{})",
            grant.actions_used, grant.max_actions
        ));
    }
    if is_consequential_service(target_service) {
        return Err(format!(
            "Consequential service '{target_service}' requires WebAuthn + IntentPreview; ephemeral session keys are prohibited"
        ));
    }
    if requires_intent_preview {
        return Err(format!(
            "Action '{target_service}::{target_method}' requires IntentPreview + WebAuthn step-up; ephemeral session keys cannot bypass moral agency"
        ));
    }
    if has_financial_flows {
        return Err(
            "Actions carrying financial flows require WebAuthn + IntentPreview; ephemeral session keys are prohibited"
                .into(),
        );
    }
    if !grant.allowed_services.iter().any(|s| s == target_service) {
        return Err(format!(
            "Ephemeral session key is not scoped for service '{target_service}'"
        ));
    }
    if !grant.allowed_methods.is_empty() {
        let fq = format!("{target_service}::{target_method}");
        if !grant
            .allowed_methods
            .iter()
            .any(|m| m == target_method || m == &fq)
        {
            return Err(format!(
                "Ephemeral session key is not scoped for method '{fq}'"
            ));
        }
    }
    Ok(grant.actions_used + 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn valid_p256_spki() -> Vec<u8> {
        let mut spki = Vec::with_capacity(P256_SPKI_DER_LEN);
        spki.extend_from_slice(&P256_SPKI_PREFIX);
        spki.push(0x04);
        spki.extend_from_slice(&[0x11; 64]);
        spki
    }

    #[test]
    fn given_ephemeral_session_key_when_authorizing_low_stakes_vs_consequential_then_enforces_step_up_gate() {
        // Cannot delegate consequential financial/custody/governance services (including mixed case)
        for banned in CONSEQUENTIAL_CANONICAL_SERVICES
            .iter()
            .copied()
            .chain(["Custody", "TOKENS", "PayRails"])
        {
            assert!(register_session_key_grant(
                "alice",
                [0xab; 32],
                valid_p256_spki(),
                SessionOriginKind::OAuthBridge,
                vec![banned.to_string()],
                vec![],
                1_000,
                4_600,
                50,
            )
            .is_err());
        }

        // TTL > 24h rejected
        assert!(register_session_key_grant(
            "alice",
            [0xab; 32],
            valid_p256_spki(),
            SessionOriginKind::GuestEphemeral,
            vec!["notes-app".into()],
            vec![],
            1_000,
            1_000 + MAX_SESSION_TTL_SEC + 1,
            10,
        )
        .is_err());

        let mut grant = register_session_key_grant(
            "alice",
            [0xab; 32],
            valid_p256_spki(),
            SessionOriginKind::MagicLinkBridge,
            vec!["notes-app".into()],
            vec!["notes-app::saveDraft".into()],
            1_000,
            4_600,
            2,
        )
        .unwrap();

        // Low-stakes action succeeds and increments counter
        let next = validate_session_key_authorization(
            &grant,
            "notes-app",
            "saveDraft",
            false,
            false,
            2_000,
        )
        .unwrap();
        assert_eq!(next, 1);
        grant.actions_used = next;

        // Custom action with requires_intent_preview=true or financial flows MUST step up
        assert!(validate_session_key_authorization(
            &grant,
            "notes-app",
            "saveDraft",
            true,
            false,
            2_000
        )
        .is_err());
        assert!(validate_session_key_authorization(
            &grant,
            "notes-app",
            "saveDraft",
            false,
            true,
            2_000
        )
        .is_err());

        // Expired or quota-exhausted session fails
        assert!(validate_session_key_authorization(
            &grant,
            "notes-app",
            "saveDraft",
            false,
            false,
            4_600
        )
        .is_err());
        grant.actions_used = 2;
        assert!(validate_session_key_authorization(
            &grant,
            "notes-app",
            "saveDraft",
            false,
            false,
            2_000
        )
        .is_err());
    }
}
