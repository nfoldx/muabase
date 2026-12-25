//! Deterministic Pre-Flight `IntentPreview` & explicit `intent_hash` acknowledgment (`muabase.intent.v1`).
//!
//! Operationalizes Preserved Moral Agency (*Niyyah* & *Ikhtiyar*): callers receive an exact,
//! unmanipulated consequence summary (custody profile, reversibility, exact integer asset flows,
//! system invariants, and user choices) and sign/submit its SHA-256 `intent_hash` before any
//! consequential or irreversible state transition executes.

use crate::codec::{sha256_bytes, to_hex};
use crate::validation::validate_non_zero_digest;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Canonical version header included in every `intent_hash` preimage.
pub const INTENT_SPEC_VERSION: &str = "muabase.intent.v1";

/// Explicit trust tier classification for `muabase.intent.v1` and service/blueprint metadata.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum TrustTier {
    Verifiable,
    Falsifiable,
    Attested,
    Accountable,
    Auditable,
    Probabilistic,
    Opaque,
}

impl TrustTier {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Verifiable => "VERIFIABLE",
            Self::Falsifiable => "FALSIFIABLE",
            Self::Attested => "ATTESTED",
            Self::Accountable => "ACCOUNTABLE",
            Self::Auditable => "AUDITABLE",
            Self::Probabilistic => "PROBABILISTIC",
            Self::Opaque => "OPAQUE",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim() {
            "VERIFIABLE" => Ok(Self::Verifiable),
            "FALSIFIABLE" => Ok(Self::Falsifiable),
            "ATTESTED" => Ok(Self::Attested),
            "ACCOUNTABLE" => Ok(Self::Accountable),
            "AUDITABLE" => Ok(Self::Auditable),
            "PROBABILISTIC" => Ok(Self::Probabilistic),
            "OPAQUE" => Ok(Self::Opaque),
            other => Err(format!(
                "Invalid TrustTier '{other}' (expected VERIFIABLE, FALSIFIABLE, ATTESTED, ACCOUNTABLE, AUDITABLE, PROBABILISTIC, or OPAQUE)"
            )),
        }
    }
}

/// Deployment custody posture governing asset control and recourse.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum CustodyMode {
    SelfCustody,
    ShuraCoCustody,
    WadiahTrust,
}

impl CustodyMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::SelfCustody => "SELF_CUSTODY",
            Self::ShuraCoCustody => "SHURA_CO_CUSTODY",
            Self::WadiahTrust => "WADIAH_TRUST",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim() {
            "SELF_CUSTODY" => Ok(Self::SelfCustody),
            "SHURA_CO_CUSTODY" => Ok(Self::ShuraCoCustody),
            "WADIAH_TRUST" => Ok(Self::WadiahTrust),
            other => Err(format!(
                "Invalid CustodyMode '{other}' (expected SELF_CUSTODY, SHURA_CO_CUSTODY, or WADIAH_TRUST)"
            )),
        }
    }
}

/// Reversibility / governance lock classification surfaced prior to signature.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ReversibilityKind {
    Reversible,
    TimelockedMigration,
    IrreversibleCorpusLock,
    DisputeFreezable,
}

impl ReversibilityKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Reversible => "REVERSIBLE",
            Self::TimelockedMigration => "TIMELOCKED_MIGRATION",
            Self::IrreversibleCorpusLock => "IRREVERSIBLE_CORPUS_LOCK",
            Self::DisputeFreezable => "DISPUTE_FREEZABLE",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim() {
            "REVERSIBLE" => Ok(Self::Reversible),
            "TIMELOCKED_MIGRATION" => Ok(Self::TimelockedMigration),
            "IRREVERSIBLE_CORPUS_LOCK" => Ok(Self::IrreversibleCorpusLock),
            "DISPUTE_FREEZABLE" => Ok(Self::DisputeFreezable),
            other => Err(format!("Invalid ReversibilityKind '{other}'")),
        }
    }
}

/// Exact integer value transfer leg surfaced in `IntentPreview` and hashed into `intent_hash`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IntentFlowLine {
    pub from: String,
    pub to: String,
    pub amount: u64,
    pub compartment: String,
}

/// Legible, unmanipulated pre-flight consequence receipt bound to a deterministic SHA-256 digest.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IntentPreview {
    pub version: String,
    pub service: String,
    pub action: String,
    pub trust_tier: TrustTier,
    pub custody_mode: CustodyMode,
    pub reversibility: ReversibilityKind,
    pub params: BTreeMap<String, String>,
    pub flows: Vec<IntentFlowLine>,
    pub system_guarantees: Vec<String>,
    pub user_choices: Vec<String>,
    pub intent_hash: [u8; 32],
}

fn validate_segment(val: &str, field: &str, forbid_delims: bool) -> Result<String, String> {
    let trimmed = val.trim();
    if trimmed.is_empty() {
        return Err(format!("{field} cannot be empty"));
    }
    if trimmed.contains('\n') || trimmed.contains('\r') {
        return Err(format!("{field} cannot contain newline characters"));
    }
    if forbid_delims && (trimmed.contains('=') || trimmed.contains('&')) {
        return Err(format!("{field} cannot contain '=' or '&'"));
    }
    Ok(trimmed.to_string())
}

/// Serializes the exact UTF-8 canonical preimage shared byte-for-byte between Rust and TypeScript.
pub fn canonical_intent_payload(
    service: &str,
    action: &str,
    trust_tier: TrustTier,
    custody_mode: CustodyMode,
    reversibility: ReversibilityKind,
    params: &BTreeMap<String, String>,
    flows: &[IntentFlowLine],
) -> Result<String, String> {
    let service = validate_segment(service, "service", true)?;
    let action = validate_segment(action, "action", true)?;

    let mut clean_params: BTreeMap<String, String> = BTreeMap::new();
    for (k, v) in params {
        let ck = validate_segment(k, "param key", true)?;
        if v.contains('\n') || v.contains('\r') {
            return Err(format!("param value for '{ck}' cannot contain newline characters"));
        }
        clean_params.insert(ck, v.trim().to_string());
    }

    let params_str = clean_params
        .iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("&");

    let mut flow_parts = Vec::with_capacity(flows.len());
    for f in flows {
        let from = validate_segment(&f.from, "flow.from", false)?;
        let to = validate_segment(&f.to, "flow.to", false)?;
        let comp = validate_segment(&f.compartment, "flow.compartment", false)?;
        if from.contains("->") || to.contains(':') || comp.contains(';') {
            return Err("flow segments cannot contain delimiter sequences".into());
        }
        flow_parts.push(format!("{from}->{to}:{}:{comp}", f.amount));
    }
    let flows_str = flow_parts.join(";");

    Ok(format!(
        "{INTENT_SPEC_VERSION}\nservice={service}\naction={action}\ntrust_tier={}\ncustody_mode={}\nreversibility={}\nparams={params_str}\nflows={flows_str}\n",
        trust_tier.as_str(),
        custody_mode.as_str(),
        reversibility.as_str(),
    ))
}

/// Computes the deterministic 32-byte `muabase.intent.v1` SHA-256 digest.
pub fn compute_intent_hash(
    service: &str,
    action: &str,
    trust_tier: TrustTier,
    custody_mode: CustodyMode,
    reversibility: ReversibilityKind,
    params: &BTreeMap<String, String>,
    flows: &[IntentFlowLine],
) -> Result<[u8; 32], String> {
    let payload = canonical_intent_payload(
        service,
        action,
        trust_tier,
        custody_mode,
        reversibility,
        params,
        flows,
    )?;
    Ok(sha256_bytes(payload.as_bytes()))
}

/// Builds a complete `IntentPreview` separating locked system invariants from the user's explicit choices.
#[allow(clippy::too_many_arguments)]
pub fn build_intent_preview(
    service: impl Into<String>,
    action: impl Into<String>,
    trust_tier: TrustTier,
    custody_mode: CustodyMode,
    reversibility: ReversibilityKind,
    params: BTreeMap<String, String>,
    flows: Vec<IntentFlowLine>,
    system_guarantees: Vec<String>,
    user_choices: Vec<String>,
) -> Result<IntentPreview, String> {
    let service = service.into();
    let action = action.into();
    let intent_hash = compute_intent_hash(
        &service,
        &action,
        trust_tier,
        custody_mode,
        reversibility,
        &params,
        &flows,
    )?;
    Ok(IntentPreview {
        version: INTENT_SPEC_VERSION.to_string(),
        service: service.trim().to_string(),
        action: action.trim().to_string(),
        trust_tier,
        custody_mode,
        reversibility,
        params,
        flows,
        system_guarantees,
        user_choices,
        intent_hash,
    })
}

/// Verifies a caller-supplied `intent_hash` against the runtime's expected `muabase.intent.v1` digest.
pub fn verify_intent_ack(expected: &[u8; 32], provided: &[u8; 32]) -> Result<(), String> {
    validate_non_zero_digest(provided, "intent_hash")?;
    if expected != provided {
        return Err(format!(
            "Intent Acknowledgment Mismatch: expected intent_hash 0x{}, got 0x{} — inspect IntentPreview before signing",
            to_hex(expected),
            to_hex(provided)
        ));
    }
    Ok(())
}
