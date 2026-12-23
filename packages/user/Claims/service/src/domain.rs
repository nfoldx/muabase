use crate::tables::tables::{
    TriageCase, TriageReceipt, TRIAGE_STATUS_APPROVED, TRIAGE_STATUS_PENDING,
    TRIAGE_STATUS_REJECTED,
};
use psibase::services::tokens::Quantity;
use psibase::{AccountNumber, Checksum256};

/// Minimum quorum floor for independent triage voters (Binary *Bayyinah* >= 2).
pub const MIN_TRIAGE_QUORUM: u8 = muabase_core::MIN_TRIAGE_QUORUM;

fn to_core_status(status: u8) -> muabase_core::TriageStatus {
    match status {
        TRIAGE_STATUS_APPROVED => muabase_core::TriageStatus::Approved,
        TRIAGE_STATUS_REJECTED => muabase_core::TriageStatus::Rejected,
        _ => muabase_core::TriageStatus::Pending,
    }
}

fn from_core_status(status: muabase_core::TriageStatus) -> u8 {
    match status {
        muabase_core::TriageStatus::Pending => TRIAGE_STATUS_PENDING,
        muabase_core::TriageStatus::Approved => TRIAGE_STATUS_APPROVED,
        muabase_core::TriageStatus::Rejected => TRIAGE_STATUS_REJECTED,
    }
}

pub fn build_triage_case(
    case_id: u64,
    namespace: AccountNumber,
    proposer: AccountNumber,
    conflict_set: Vec<AccountNumber>,
    evidence_digests: Vec<Checksum256>,
    cap_amount: Quantity,
    required_approvals: u8,
) -> TriageCase {
    let validated = muabase_core::create_triage_case(
        case_id,
        namespace.to_string(),
        proposer.to_string(),
        conflict_set.iter().map(|a| a.to_string()).collect(),
        evidence_digests.iter().map(|d| d.0).collect(),
        cap_amount.value,
        required_approvals,
    )
    .unwrap_or_else(|e| panic!("{e}"));

    let mut normalized_conflicts = Vec::with_capacity(conflict_set.len() + 1);
    normalized_conflicts.push(proposer);
    for acct in conflict_set {
        if !normalized_conflicts.contains(&acct) {
            normalized_conflicts.push(acct);
        }
    }

    TriageCase {
        case_id: validated.case_id,
        namespace,
        proposer,
        conflict_set: normalized_conflicts,
        evidence_digests,
        cap_amount,
        approved_amount: validated.approved_amount.into(),
        required_approvals: validated.required_approvals,
        status: from_core_status(validated.status),
        approvals: Vec::new(),
        rejections: Vec::new(),
    }
}

pub fn apply_triage_vote(
    mut case: TriageCase,
    voter: AccountNumber,
    approve: bool,
    approved_amount: Quantity,
) -> (TriageCase, Option<TriageReceipt>) {
    let model = muabase_core::TriageCase {
        case_id: case.case_id,
        namespace: case.namespace.to_string(),
        proposer: case.proposer.to_string(),
        conflict_set: case.conflict_set.iter().map(|a| a.to_string()).collect(),
        evidence_digests: case.evidence_digests.iter().map(|d| d.0).collect(),
        cap_amount: case.cap_amount.value,
        approved_amount: case.approved_amount.value,
        required_approvals: case.required_approvals,
        status: to_core_status(case.status),
        approvals: case.approvals.iter().map(|a| a.to_string()).collect(),
        rejections: case.rejections.iter().map(|a| a.to_string()).collect(),
    };

    let (updated, receipt) =
        muabase_core::apply_triage_vote(model, voter.to_string(), approve, approved_amount.value)
            .unwrap_or_else(|e| panic!("{e}"));

    if approve {
        case.approvals.push(voter);
    } else {
        case.rejections.push(voter);
    }
    case.approved_amount = updated.approved_amount.into();
    case.status = from_core_status(updated.status);

    let receipt = receipt.map(|r| {
        let deciding_voters = if r.approved {
            case.approvals.clone()
        } else {
            case.rejections.clone()
        };
        TriageReceipt {
            case_id: r.case_id,
            namespace: case.namespace,
            approved: r.approved,
            approved_amount: r.approved_amount.into(),
            evidence_digests: case.evidence_digests.clone(),
            deciding_voters,
            receipt_hash: Checksum256::from(r.receipt_hash),
        }
    });

    (case, receipt)
}
