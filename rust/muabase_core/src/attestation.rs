//! Tenant-isolated dual-witness *Bayyinah* evidence attestation (`EvidenceAttestation` -> `AttestationReceipt`).
//!
//! Domain-agnostic primitive for `staged-tx`: gates any app's artifact commitment behind
//! `witness_quorum >= 2`, universal recusal (`witness ∉ conflict_set`), and active
//! Circle-governed `domain_badge` accreditation without numeric human scores or PII on-chain.

use crate::codec::veritrie_leaf_hash;
use crate::validation::validate_non_zero_digest;
use serde::{Deserialize, Serialize};

/// Minimum binary *Bayyinah* witness quorum across all namespaces.
pub const MIN_EVIDENCE_WITNESS_QUORUM: u8 = 2;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EvidenceAttestation {
    pub attestation_id: u64,
    pub namespace: String,
    pub proposer: String,
    pub subject_digest: [u8; 32],
    pub schema_hash: Option<[u8; 32]>,
    pub required_domain: Option<String>,
    pub witness_quorum: u8,
    pub conflict_set: Vec<String>,
    pub verified_witnesses: Vec<String>,
    pub quorum_satisfied: bool,
}

/// Immutable pull-based attestation receipt verified by downstream services.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AttestationReceipt {
    pub attestation_id: u64,
    pub namespace: String,
    pub subject_digest: [u8; 32],
    pub verified_witnesses: Vec<String>,
    pub receipt_hash: [u8; 32],
}

fn normalize_non_empty(value: &str, field: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(format!("{field} cannot be empty"));
    }
    Ok(trimmed.to_string())
}

#[allow(clippy::too_many_arguments)]
pub fn propose_evidence_attestation(
    attestation_id: u64,
    namespace: impl Into<String>,
    proposer: impl Into<String>,
    subject_digest: [u8; 32],
    schema_hash: Option<[u8; 32]>,
    required_domain: Option<String>,
    witness_quorum: u8,
    conflict_set: Vec<String>,
) -> Result<EvidenceAttestation, String> {
    let namespace = normalize_non_empty(&namespace.into(), "namespace")?;
    let proposer = normalize_non_empty(&proposer.into(), "proposer")?;

    validate_non_zero_digest(&subject_digest, "subject_digest")?;
    if let Some(sh) = &schema_hash {
        validate_non_zero_digest(sh, "schema_hash")?;
    }
    if witness_quorum < MIN_EVIDENCE_WITNESS_QUORUM {
        return Err(format!(
            "Bayyinah Violation: witness_quorum ({witness_quorum}) must be >= {MIN_EVIDENCE_WITNESS_QUORUM}"
        ));
    }

    let required_domain = match required_domain {
        Some(d) if !d.trim().is_empty() => Some(d.trim().to_string()),
        _ => None,
    };

    let mut normalized_conflicts = Vec::with_capacity(conflict_set.len() + 1);
    normalized_conflicts.push(proposer.clone());
    for acct in conflict_set {
        let clean = normalize_non_empty(&acct, "conflict_set entry")?;
        if !normalized_conflicts.contains(&clean) {
            normalized_conflicts.push(clean);
        }
    }

    Ok(EvidenceAttestation {
        attestation_id,
        namespace,
        proposer,
        subject_digest,
        schema_hash,
        required_domain,
        witness_quorum,
        conflict_set: normalized_conflicts,
        verified_witnesses: Vec::new(),
        quorum_satisfied: false,
    })
}

/// Validates that a witness holds the required active domain badge.
///
/// When `require_active_badge_always` is `true`, `has_active_badge` is enforced
/// even when `required_domain` is `None`.
pub fn validate_witness_credentials(
    required_domain: Option<&str>,
    domain_badge: &str,
    has_active_badge: bool,
    require_active_badge_always: bool,
) -> Result<(), String> {
    if let Some(required) = required_domain {
        if domain_badge != required {
            return Err(format!(
                "Witness must attest with the required domain badge: {required}"
            ));
        }
        if !has_active_badge {
            return Err(format!(
                "Witness does not hold an active domain badge: {required}"
            ));
        }
    } else if require_active_badge_always && !has_active_badge {
        return Err(format!(
            "Witness does not hold an active domain badge: {domain_badge}"
        ));
    }
    Ok(())
}

pub fn apply_evidence_witness(
    mut attestation: EvidenceAttestation,
    witness: impl Into<String>,
    expected_subject_digest: &[u8; 32],
    domain_badge: &str,
    has_active_badge: bool,
) -> Result<(EvidenceAttestation, Option<AttestationReceipt>), String> {
    validate_non_zero_digest(expected_subject_digest, "subject_digest")?;
    if attestation.subject_digest != *expected_subject_digest {
        return Err("Subject digest mismatch against EvidenceAttestation".into());
    }
    let witness = normalize_non_empty(&witness.into(), "witness")?;
    if attestation.conflict_set.contains(&witness) {
        return Err("Conflict recusal violation: witness is in conflict_set".into());
    }
    if attestation.verified_witnesses.contains(&witness) {
        return Err("Witness has already attested to this evidence record".into());
    }
    validate_witness_credentials(
        attestation.required_domain.as_deref(),
        domain_badge,
        has_active_badge,
        false,
    )?;

    let was_satisfied = attestation.quorum_satisfied;
    attestation.verified_witnesses.push(witness);
    attestation.quorum_satisfied =
        attestation.verified_witnesses.len() >= usize::from(attestation.witness_quorum);

    let receipt = if !was_satisfied && attestation.quorum_satisfied {
        Some(build_attestation_receipt(&attestation)?)
    } else {
        None
    };

    Ok((attestation, receipt))
}

pub fn verify_evidence_quorum(
    attestation: &EvidenceAttestation,
    expected_namespace: &str,
    expected_subject_digest: &[u8; 32],
) -> Result<(), String> {
    if attestation.namespace != expected_namespace {
        return Err(format!(
            "Namespace mismatch: expected '{expected_namespace}', got '{}'",
            attestation.namespace
        ));
    }
    if attestation.subject_digest != *expected_subject_digest {
        return Err("Subject digest mismatch against verified EvidenceAttestation".into());
    }
    if attestation.witness_quorum < MIN_EVIDENCE_WITNESS_QUORUM {
        return Err(format!(
            "Bayyinah Violation: witness_quorum ({}) is below minimum {MIN_EVIDENCE_WITNESS_QUORUM}",
            attestation.witness_quorum
        ));
    }
    if !attestation.quorum_satisfied
        || attestation.verified_witnesses.len() < usize::from(attestation.witness_quorum)
    {
        return Err(format!(
            "Evidence quorum not met ({} of {} verified witnesses)",
            attestation.verified_witnesses.len(),
            attestation.witness_quorum
        ));
    }
    Ok(())
}

pub fn build_attestation_receipt(
    attestation: &EvidenceAttestation,
) -> Result<AttestationReceipt, String> {
    let mut receipt = AttestationReceipt {
        attestation_id: attestation.attestation_id,
        namespace: attestation.namespace.clone(),
        subject_digest: attestation.subject_digest,
        verified_witnesses: attestation.verified_witnesses.clone(),
        receipt_hash: [0u8; 32],
    };
    let key = format!("attestation/{}/{}", receipt.namespace, receipt.attestation_id);
    let value = serde_json::to_vec(&receipt).map_err(|e| e.to_string())?;
    receipt.receipt_hash = veritrie_leaf_hash(key.as_bytes(), &value);
    Ok(receipt)
}

/// Prevents replay of an already-attested subject digest within the same tenant namespace.
pub fn ensure_unique_subject_digest(
    already_registered: bool,
    namespace: &str,
) -> Result<(), String> {
    if already_registered {
        return Err(format!(
            "Replay Violation: subject_digest is already registered under namespace '{namespace}'"
        ));
    }
    Ok(())
}

/// Validates non-custodial bounty payout parameters prior to `payrails` intent creation.
pub fn validate_bounty_payout_params(
    bounty_id: u64,
    rail_type: &str,
    recipient_vault: &str,
    payout_amount_cents: u64,
    deliverable_digest: &[u8; 32],
    already_paid: bool,
) -> Result<(), String> {
    if already_paid {
        return Err("Replay Violation: deliverable_digest has already unlocked a bounty payout".into());
    }
    if bounty_id == 0 {
        return Err("bounty_id must be strictly positive".into());
    }
    if rail_type.trim().is_empty() {
        return Err("rail_type must be non-empty".into());
    }
    if recipient_vault.trim().is_empty() {
        return Err("recipient_vault must be a non-empty non-custodial destination".into());
    }
    if payout_amount_cents == 0 {
        return Err("payout_amount_cents must be strictly positive".into());
    }
    validate_non_zero_digest(deliverable_digest, "deliverable_digest")
}
