use crate::tables::tables::{
    AuthPolicyBinding, Circle, DelegateSelection, Group, RecallCase, CIRCLE_STATUS_ACTIVE,
    CIRCLE_STATUS_CLOSED,
};
use muabase_core::CircleLifecycle;
use psibase::services::auth_dyn::policy::DynamicAuthPolicy;
use psibase::{AccountNumber, Checksum256};

fn clean_optional_domain(domain: Option<String>) -> Option<String> {
    domain.and_then(|d| {
        let trimmed = d.trim().to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    })
}

pub fn normalize_binding_scope(service_name: &str, method_name: &str) -> (String, String) {
    let svc = service_name.trim();
    let svc = if svc.is_empty() { "*" } else { svc };
    let meth = method_name.trim();
    let meth = if svc == "*" || meth.is_empty() {
        "*"
    } else {
        meth
    };
    (svc.to_string(), meth.to_string())
}

#[allow(clippy::too_many_arguments)]
pub fn build_group(
    group_id: u64,
    account: Option<AccountNumber>,
    parent_group_id: Option<u64>,
    parent_depth: Option<u8>,
    founder: AccountNumber,
    label: String,
    charter_hash: Checksum256,
    required_domain: Option<String>,
    ends_at: Option<u64>,
    created_at: u64,
) -> Group {
    let depth = muabase_core::validate_group_params(&label, &charter_hash.0, parent_depth)
        .unwrap_or_else(|e| panic!("{e}"));
    if let Some(end) = ends_at {
        assert!(end > created_at, "Group ends_at must be in the future");
    }
    Group {
        group_id,
        account,
        parent_group_id,
        concentric_depth: depth,
        founder,
        label: label.trim().to_string(),
        charter_hash,
        required_domain: clean_optional_domain(required_domain),
        ends_at,
        created_at,
    }
}

#[allow(clippy::too_many_arguments)]
pub fn build_circle(
    circle_id: u64,
    parent_group_id: Option<u64>,
    parent_circle_id: Option<u64>,
    parent_depth: Option<u8>,
    namespace: AccountNumber,
    creator: AccountNumber,
    label: String,
    mandate_hash: Checksum256,
    lifecycle: u8,
    min_size: u16,
    max_size: u16,
    quorum_threshold: u8,
    required_domain: Option<String>,
    initial_members: Vec<AccountNumber>,
) -> Circle {
    let parsed_lifecycle = CircleLifecycle::from_u8(lifecycle).unwrap_or_else(|e| panic!("{e}"));
    let member_strs: Vec<String> = initial_members.iter().map(|a| a.to_string()).collect();
    let (norm_min, norm_max, depth) = muabase_core::validate_circle_params(
        &label,
        &mandate_hash.0,
        min_size,
        max_size,
        quorum_threshold,
        &member_strs,
        parent_depth,
    )
    .unwrap_or_else(|e| panic!("{e}"));

    Circle {
        circle_id,
        parent_group_id,
        parent_circle_id,
        namespace,
        creator,
        label: label.trim().to_string(),
        mandate_hash,
        lifecycle: parsed_lifecycle as u8,
        status: CIRCLE_STATUS_ACTIVE,
        concentric_depth: depth,
        min_size: norm_min,
        max_size: norm_max,
        quorum_threshold,
        required_domain: clean_optional_domain(required_domain),
        members: initial_members,
        elected_delegate: None,
        delegate_expires_at: None,
        decision_receipt_hash: None,
    }
}

pub fn build_auth_policy_binding(
    account: AccountNumber,
    service_name: &str,
    method_name: &str,
    circle: &Circle,
    intent_hash: &Checksum256,
) -> AuthPolicyBinding {
    assert_eq!(
        circle.status, CIRCLE_STATUS_ACTIVE,
        "Cannot bind auth-dyn policy to a closed Circle"
    );
    muabase_core::validate_non_zero_digest(&intent_hash.0, "intent_hash")
        .unwrap_or_else(|e| panic!("{e}"));
    let (svc, meth) = normalize_binding_scope(service_name, method_name);
    AuthPolicyBinding {
        account,
        service_name: svc,
        method_name: meth,
        circle_id: circle.circle_id,
    }
}

pub fn finalize_circle(
    mut circle: Circle,
    caller: AccountNumber,
    decision_receipt_hash: Checksum256,
) -> Circle {
    assert_eq!(
        circle.status, CIRCLE_STATUS_ACTIVE,
        "Circle is already closed"
    );
    assert!(
        caller == circle.creator || circle.members.contains(&caller),
        "Only circle creator or active member may close Circle"
    );
    muabase_core::validate_non_zero_digest(&decision_receipt_hash.0, "decision_receipt_hash")
        .unwrap_or_else(|e| panic!("{e}"));
    circle.status = CIRCLE_STATUS_CLOSED;
    circle.decision_receipt_hash = Some(decision_receipt_hash);
    circle
}

pub fn build_dynamic_auth_policy(circle: Option<&Circle>) -> DynamicAuthPolicy {
    let Some(circle) = circle else {
        return DynamicAuthPolicy::impossible();
    };
    if circle.status != CIRCLE_STATUS_ACTIVE
        || circle.quorum_threshold == 0
        || circle.members.len() < circle.quorum_threshold as usize
    {
        return DynamicAuthPolicy::impossible();
    }
    let authorizers = circle.members.iter().map(|&m| (m, 1u8)).collect();
    DynamicAuthPolicy::from_weighted_authorizers(authorizers, circle.quorum_threshold)
}

pub fn build_recall_case(
    recall_id: u64,
    group_id: u64,
    circle_id: u64,
    target: AccountNumber,
    proposer: AccountNumber,
    evidence_digest: Checksum256,
    required_approvals: u8,
) -> RecallCase {
    muabase_core::validate_recall_proposal(
        &target.to_string(),
        &proposer.to_string(),
        &evidence_digest.0,
        required_approvals,
    )
    .unwrap_or_else(|e| panic!("{e}"));

    RecallCase {
        recall_id,
        group_id,
        circle_id,
        target,
        proposer,
        evidence_digest,
        required_approvals,
        approvals: Vec::new(),
        executed: false,
    }
}

pub fn apply_recall_vote(
    mut recall: RecallCase,
    circle: &Circle,
    voter: AccountNumber,
) -> (RecallCase, bool) {
    assert!(!recall.executed, "Recall case has already executed");
    assert_eq!(
        circle.status, CIRCLE_STATUS_ACTIVE,
        "Recall circle is closed"
    );
    let active_members: Vec<String> = circle.members.iter().map(|m| m.to_string()).collect();
    let mut approvals_str: Vec<String> = recall.approvals.iter().map(|a| a.to_string()).collect();
    let reached = muabase_core::apply_recall_vote(
        &active_members,
        &mut approvals_str,
        &recall.target.to_string(),
        &voter.to_string(),
        recall.required_approvals,
    )
    .unwrap_or_else(|e| panic!("{e}"));

    recall.approvals.push(voter);
    if reached {
        recall.executed = true;
    }
    (recall, reached)
}

pub fn apply_delegate_opt_in(
    mut selection: DelegateSelection,
    circle: &Circle,
    candidate: AccountNumber,
    mandate_hash: Checksum256,
) -> DelegateSelection {
    assert!(
        selection.elected_delegate.is_none(),
        "Delegate selection already completed"
    );
    assert_eq!(
        circle.status, CIRCLE_STATUS_ACTIVE,
        "Delegate selection circle is closed"
    );
    let active_members: Vec<String> = circle.members.iter().map(|m| m.to_string()).collect();
    let opt_ins: Vec<String> = selection
        .opt_in_candidates
        .iter()
        .map(|c| c.to_string())
        .collect();

    muabase_core::validate_delegate_opt_in(
        &candidate.to_string(),
        &active_members,
        &opt_ins,
        &mandate_hash.0,
    )
    .unwrap_or_else(|e| panic!("{e}"));

    selection.opt_in_candidates.push(candidate);
    selection.mandate_hashes.push(mandate_hash);
    selection
}

pub fn apply_delegate_vote(
    mut selection: DelegateSelection,
    circle: &Circle,
    voter: AccountNumber,
    candidate: AccountNumber,
    intent_hash: Checksum256,
) -> (DelegateSelection, Option<AccountNumber>) {
    assert!(
        selection.elected_delegate.is_none(),
        "Delegate selection already completed"
    );
    assert_eq!(
        circle.status, CIRCLE_STATUS_ACTIVE,
        "Delegate selection circle is closed"
    );
    muabase_core::validate_non_zero_digest(&intent_hash.0, "intent_hash")
        .unwrap_or_else(|e| panic!("{e}"));
    let active_members: Vec<String> = circle.members.iter().map(|m| m.to_string()).collect();
    let opt_ins: Vec<String> = selection
        .opt_in_candidates
        .iter()
        .map(|c| c.to_string())
        .collect();
    let mut voters_str: Vec<String> = selection.voters.iter().map(|v| v.to_string()).collect();
    let mut choices_str: Vec<String> = selection.choices.iter().map(|c| c.to_string()).collect();

    let winner = muabase_core::apply_delegate_vote(
        &active_members,
        &opt_ins,
        &mut voters_str,
        &mut choices_str,
        &voter.to_string(),
        &candidate.to_string(),
        circle.quorum_threshold,
    )
    .unwrap_or_else(|e| panic!("{e}"));

    selection.voters.push(voter);
    selection.choices.push(candidate);
    let elected = winner.map(|_| candidate);
    if elected.is_some() {
        selection.elected_delegate = elected;
    }
    (selection, elected)
}
