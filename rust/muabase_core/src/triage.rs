//! Tenant-isolated k-of-n bounded triage (`TriageCase` -> immutable `TriageReceipt`).
//!
//! Domain-agnostic primitive for `claims` (`Claims`): enforces non-empty non-zero SHA-256
//! evidence digests, universal recusal (`voter ∉ conflict_set`), quorum floor (`>= 2`),
//! and conservative-minimum payout clamping within `1..=cap_amount`.

use crate::codec::veritrie_leaf_hash;
use crate::validation::validate_non_zero_digest;
use serde::{Deserialize, Serialize};

/// Protocol floor for triage quorum (Binary *Bayyinah* >= 2 independent voters).
pub const MIN_TRIAGE_QUORUM: u8 = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum TriageStatus {
    Pending,
    Approved,
    Rejected,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TriageCase {
    pub case_id: u64,
    pub namespace: String,
    pub proposer: String,
    pub conflict_set: Vec<String>,
    pub evidence_digests: Vec<[u8; 32]>,
    pub cap_amount: u64,
    pub approved_amount: u64,
    pub required_approvals: u8,
    pub status: TriageStatus,
    pub approvals: Vec<String>,
    pub rejections: Vec<String>,
}

/// Immutable pull-based resolution receipt consumed by downstream app services (`riskpool`, `escrow`, etc.).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TriageReceipt {
    pub case_id: u64,
    pub namespace: String,
    pub approved: bool,
    pub approved_amount: u64,
    pub evidence_digests: Vec<[u8; 32]>,
    pub deciding_voters: Vec<String>,
    pub receipt_hash: [u8; 32],
}

fn normalize_non_empty(value: &str, field: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(format!("{field} cannot be empty"));
    }
    Ok(trimmed.to_string())
}

/// Creates a validated, tenant-scoped `TriageCase`. Always includes `proposer` in `conflict_set`.
pub fn create_triage_case(
    case_id: u64,
    namespace: impl Into<String>,
    proposer: impl Into<String>,
    conflict_set: Vec<String>,
    evidence_digests: Vec<[u8; 32]>,
    cap_amount: u64,
    required_approvals: u8,
) -> Result<TriageCase, String> {
    let namespace = normalize_non_empty(&namespace.into(), "namespace")?;
    let proposer = normalize_non_empty(&proposer.into(), "proposer")?;

    if cap_amount == 0 {
        return Err("cap_amount must be positive".into());
    }
    if required_approvals < MIN_TRIAGE_QUORUM {
        return Err(format!(
            "Bayyinah Violation: required_approvals ({required_approvals}) must be >= {MIN_TRIAGE_QUORUM}"
        ));
    }
    if evidence_digests.is_empty() {
        return Err("evidence_digests must contain at least one non-zero SHA-256 digest".into());
    }
    for (idx, digest) in evidence_digests.iter().enumerate() {
        validate_non_zero_digest(digest, &format!("evidence_digests[{idx}]"))?;
    }

    let mut normalized_conflicts = Vec::with_capacity(conflict_set.len() + 1);
    normalized_conflicts.push(proposer.clone());
    for acct in conflict_set {
        let clean = normalize_non_empty(&acct, "conflict_set entry")?;
        if !normalized_conflicts.contains(&clean) {
            normalized_conflicts.push(clean);
        }
    }

    Ok(TriageCase {
        case_id,
        namespace,
        proposer,
        conflict_set: normalized_conflicts,
        evidence_digests,
        cap_amount,
        approved_amount: 0,
        required_approvals,
        status: TriageStatus::Pending,
        approvals: Vec::new(),
        rejections: Vec::new(),
    })
}

/// Applies a single independent voter's triage decision, returning `(updated_case, Option<TriageReceipt>)`.
pub fn apply_triage_vote(
    mut case: TriageCase,
    voter: impl Into<String>,
    approve: bool,
    approved_amount: u64,
) -> Result<(TriageCase, Option<TriageReceipt>), String> {
    if case.status != TriageStatus::Pending {
        return Err("Triage case already finalized".into());
    }
    let voter = normalize_non_empty(&voter.into(), "voter")?;

    if case.conflict_set.contains(&voter) {
        return Err("Conflict recusal violation: voter is in conflict_set".into());
    }
    if case.approvals.contains(&voter) || case.rejections.contains(&voter) {
        return Err("Voter has already voted on this triage case".into());
    }

    if approve {
        if approved_amount == 0 || approved_amount > case.cap_amount {
            return Err("Approved amount must be within 1..=cap_amount".into());
        }
        case.approvals.push(voter);
        if case.approved_amount == 0 || approved_amount < case.approved_amount {
            case.approved_amount = approved_amount;
        }
    } else {
        case.rejections.push(voter);
    }

    let threshold = usize::from(case.required_approvals);
    let receipt = if case.approvals.len() >= threshold {
        case.status = TriageStatus::Approved;
        Some(build_triage_receipt(&case, true, case.approved_amount, case.approvals.clone())?)
    } else if case.rejections.len() >= threshold {
        case.status = TriageStatus::Rejected;
        case.approved_amount = 0;
        Some(build_triage_receipt(&case, false, 0, case.rejections.clone())?)
    } else {
        None
    };

    Ok((case, receipt))
}

/// Computes a deterministic `TriageReceipt` with `veritrie.state_proof.v1`-aligned leaf digest.
pub fn build_triage_receipt(
    case: &TriageCase,
    approved: bool,
    approved_amount: u64,
    deciding_voters: Vec<String>,
) -> Result<TriageReceipt, String> {
    let mut receipt = TriageReceipt {
        case_id: case.case_id,
        namespace: case.namespace.clone(),
        approved,
        approved_amount,
        evidence_digests: case.evidence_digests.clone(),
        deciding_voters,
        receipt_hash: [0u8; 32],
    };
    let key = format!("triage/{}/{}", receipt.namespace, receipt.case_id);
    let value = serde_json::to_vec(&receipt).map_err(|e| e.to_string())?;
    receipt.receipt_hash = veritrie_leaf_hash(key.as_bytes(), &value);
    Ok(receipt)
}
