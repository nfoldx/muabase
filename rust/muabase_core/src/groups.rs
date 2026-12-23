//! Fractal concentric `Group` + bounded multi-call `Circle` governance engine.
//!
//! Enforces `OPINIONS.md` invariants without global people-ranking:
//! - Recursive `Group` hierarchy bounded by `MAX_CONCENTRIC_DEPTH` (8 levels: depths 0..=7).
//! - Bounded `Circle` deliberation units defaulting to `3..=7` peers (flexible `1..=64` for
//!   2-witness gates, 2-of-3 boards, and concentric trust rings) supporting 1..N synchronous calls.
//! - Inlined greatest-minimum-partition (`gmp_partition`) replacing the standalone `subgroups` hop.
//! - Evidence-gated binary recall (`MIN_RECALL_QUORUM >= 2`, target recusal) for bad actors.
//! - Opt-in single-delegate *Shura* consensus (zero persistent human ranking score).
//! - Action-scoped `auth-dyn` policy matching (`(svc, method)` -> `(svc, "*")` -> `("*", "*")`).

use serde::{Deserialize, Serialize};
use std::collections::HashSet;

/// Default lower peer bound for a synchronous deliberation `Circle` (`3–7`).
pub const DEFAULT_MIN_CIRCLE_SIZE: u16 = 3;

/// Default upper peer bound for a synchronous deliberation `Circle` (`3–7`).
pub const DEFAULT_MAX_CIRCLE_SIZE: u16 = 7;

/// Hard Wasm safety cap on `Circle` roster size so `auth-dyn::getDlgsSys` stays gas-bounded.
pub const MAX_CIRCLE_SIZE_HARD_CAP: u16 = 64;

/// Maximum concentric nesting depth (`0..MAX_CONCENTRIC_DEPTH`).
pub const MAX_CONCENTRIC_DEPTH: u8 = 8;

/// Minimum independent peer approvals required to execute a member recall (*Bayyinah* >= 2).
pub const MIN_RECALL_QUORUM: u8 = 2;

/// Default allowed circle sizes (`3–7`) used when partitioning a `Group` into deliberation circles.
pub const DEFAULT_VIDEO_PARTITION_SIZES: &[u32] = &[3, 4, 5, 6, 7];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[repr(u8)]
pub enum CircleLifecycle {
    Milestone = 0,
    Epoch = 1,
    Standing = 2,
}

impl CircleLifecycle {
    pub fn from_u8(value: u8) -> Result<Self, &'static str> {
        match value {
            0 => Ok(Self::Milestone),
            1 => Ok(Self::Epoch),
            2 => Ok(Self::Standing),
            _ => Err("Invalid CircleLifecycle (expected 0=Milestone, 1=Epoch, 2=Standing)"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[repr(u8)]
pub enum CircleStatus {
    Active = 0,
    Closed = 1,
}

impl CircleStatus {
    pub fn from_u8(value: u8) -> Result<Self, &'static str> {
        match value {
            0 => Ok(Self::Active),
            1 => Ok(Self::Closed),
            _ => Err("Invalid CircleStatus (expected 0=Active, 1=Closed)"),
        }
    }
}

fn greatest_minimum_preference(new: &[u32], old: &[u32]) -> bool {
    let mut new_sorted = new.to_vec();
    let mut old_sorted = old.to_vec();
    new_sorted.sort_unstable();
    old_sorted.sort_unstable();
    new_sorted > old_sorted
}

/// Finds a valid partition of `population` into groups whose sizes belong to `allowed_sizes`,
/// maximizing the smallest subgroup size (greatest minimum partition).
pub fn gmp_partition(population: u32, allowed_sizes: &[u32]) -> Option<Vec<u32>> {
    if population == 0 {
        return Some(Vec::new());
    }

    let mut allowed: Vec<u32> = allowed_sizes.iter().copied().filter(|&s| s > 0).collect();
    allowed.sort_unstable();
    allowed.dedup();
    if allowed.is_empty() {
        return None;
    }

    let mut solutions: Vec<Option<Vec<u32>>> = vec![None; (population as usize) + 1];
    solutions[0] = Some(Vec::new());

    for i in 1..=population {
        for &group in &allowed {
            if group > i {
                continue;
            }
            if let Some(prev) = &solutions[(i - group) as usize] {
                let mut candidate = prev.clone();
                candidate.push(group);
                match &solutions[i as usize] {
                    Some(current) if !greatest_minimum_preference(&candidate, current) => {}
                    _ => solutions[i as usize] = Some(candidate),
                }
            }
        }
    }

    solutions[population as usize].clone()
}

/// Partitions `population` using the default `3–7` synchronous video-deliberation circle sizes.
pub fn partition_default_circles(population: u32) -> Option<Vec<u32>> {
    gmp_partition(population, DEFAULT_VIDEO_PARTITION_SIZES)
}

fn validate_concentric_depth(parent_depth: Option<u8>) -> Result<u8, &'static str> {
    match parent_depth {
        None => Ok(0),
        Some(depth) => {
            let next = depth
                .checked_add(1)
                .ok_or("Concentric nesting depth overflow")?;
            if next >= MAX_CONCENTRIC_DEPTH {
                return Err("Concentric nesting exceeds MAX_CONCENTRIC_DEPTH (8)");
            }
            Ok(next)
        }
    }
}

/// Validates parameters for a standing/recursive `Group` and returns its concentric depth.
pub fn validate_group_params(
    label: &str,
    charter_hash: &[u8; 32],
    parent_depth: Option<u8>,
) -> Result<u8, &'static str> {
    if label.trim().is_empty() {
        return Err("Group label cannot be empty");
    }
    if *charter_hash == [0u8; 32] {
        return Err("PII Guard Violation: charter_hash must be a non-zero 32-byte SHA-256 digest");
    }
    validate_concentric_depth(parent_depth)
}

/// Normalizes `Circle` bounds (`0` defaults to `3` min / `7` max) and enforces `1 <= min <= max <= 64`.
pub fn normalize_circle_bounds(min_size: u16, max_size: u16) -> Result<(u16, u16), &'static str> {
    let min = if min_size == 0 {
        DEFAULT_MIN_CIRCLE_SIZE
    } else {
        min_size
    };
    let max = if max_size == 0 {
        DEFAULT_MAX_CIRCLE_SIZE
    } else {
        max_size
    };
    if min < 1 || min > max || max > MAX_CIRCLE_SIZE_HARD_CAP {
        return Err("Circle bounds must satisfy 1 <= min_size <= max_size <= 64");
    }
    Ok((min, max))
}

/// Validates parameters for a bounded `Circle` and returns `(min_size, max_size, concentric_depth)`.
pub fn validate_circle_params(
    label: &str,
    mandate_hash: &[u8; 32],
    min_size: u16,
    max_size: u16,
    quorum_threshold: u8,
    members: &[String],
    parent_depth: Option<u8>,
) -> Result<(u16, u16, u8), &'static str> {
    if label.trim().is_empty() {
        return Err("Circle label cannot be empty");
    }
    if *mandate_hash == [0u8; 32] {
        return Err("PII Guard Violation: mandate_hash must be a non-zero 32-byte SHA-256 digest");
    }
    let depth = validate_concentric_depth(parent_depth)?;
    let (min, max) = normalize_circle_bounds(min_size, max_size)?;

    if quorum_threshold < 1 {
        return Err("Circle quorum_threshold must be >= 1");
    }

    let mut seen = HashSet::with_capacity(members.len());
    for member in members {
        let trimmed = member.trim();
        if trimmed.is_empty() {
            return Err("Circle member account cannot be empty");
        }
        if !seen.insert(trimmed) {
            return Err("Circle initial_members cannot contain duplicates");
        }
    }

    if members.len() > max as usize {
        return Err("Circle member count exceeds max_size");
    }
    if !members.is_empty() && (quorum_threshold as usize) > members.len() {
        return Err("Circle quorum_threshold cannot exceed initial member count");
    }

    Ok((min, max, depth))
}

/// Validates an evidence-gated binary recall proposal (zero subjective people-ranking).
pub fn validate_recall_proposal(
    target: &str,
    proposer: &str,
    evidence_digest: &[u8; 32],
    required_approvals: u8,
) -> Result<(), &'static str> {
    if target.trim().is_empty() || proposer.trim().is_empty() {
        return Err("Recall target and proposer must be non-empty");
    }
    if target == proposer {
        return Err("Proposer cannot propose a recall against themselves");
    }
    if *evidence_digest == [0u8; 32] {
        return Err(
            "PII Guard Violation: evidence_digest must be a non-zero 32-byte SHA-256 digest",
        );
    }
    if required_approvals < MIN_RECALL_QUORUM {
        return Err("Bayyinah Violation: recall required_approvals must be >= 2");
    }
    Ok(())
}

/// Applies an independent peer vote on a binary recall proposal, enforcing target recusal.
pub fn apply_recall_vote(
    active_members: &[String],
    approvals: &mut Vec<String>,
    target: &str,
    voter: &str,
    required_approvals: u8,
) -> Result<bool, &'static str> {
    if required_approvals < MIN_RECALL_QUORUM {
        return Err("Bayyinah Violation: recall required_approvals must be >= 2");
    }
    if voter == target {
        return Err("Conflict recusal violation: recall target cannot vote");
    }
    if !active_members.iter().any(|m| m == voter) {
        return Err("Only an active Circle member may vote on recall");
    }
    if approvals.iter().any(|a| a == voter) {
        return Err("Voter has already approved this recall");
    }
    approvals.push(voter.to_string());
    let active_count = approvals
        .iter()
        .filter(|a| *a != target && active_members.iter().any(|m| m == *a))
        .count();
    Ok(active_count >= required_approvals as usize)
}

/// Validates opt-in candidacy for single-delegate *Shura* selection.
pub fn validate_delegate_opt_in(
    candidate: &str,
    active_members: &[String],
    opt_in_candidates: &[String],
    mandate_hash: &[u8; 32],
) -> Result<(), &'static str> {
    if !active_members.iter().any(|m| m == candidate) {
        return Err("Only an active Circle member may opt in as a delegate candidate");
    }
    if opt_in_candidates.iter().any(|c| c == candidate) {
        return Err("Candidate has already opted into this delegate selection");
    }
    if *mandate_hash == [0u8; 32] {
        return Err("PII Guard Violation: mandate_hash must be a non-zero 32-byte SHA-256 digest");
    }
    Ok(())
}

/// Records an active member's single-delegate vote; returns `Some(winner)` once quorum is reached.
/// Stores zero persistent ranking scores or loser orderings.
pub fn apply_delegate_vote(
    active_members: &[String],
    opt_in_candidates: &[String],
    voters: &mut Vec<String>,
    choices: &mut Vec<String>,
    voter: &str,
    candidate: &str,
    quorum_threshold: u8,
) -> Result<Option<String>, &'static str> {
    if quorum_threshold < 1 {
        return Err("Delegate selection quorum_threshold must be >= 1");
    }
    if !active_members.iter().any(|m| m == voter) {
        return Err("Only an active Circle member may vote in delegate selection");
    }
    if !opt_in_candidates.iter().any(|c| c == candidate) {
        return Err("Selected candidate has not opted into this delegate selection");
    }
    if voters.iter().any(|v| v == voter) {
        return Err("Voter has already cast a delegate vote");
    }

    voters.push(voter.to_string());
    choices.push(candidate.to_string());

    let votes_for_candidate = voters
        .iter()
        .zip(choices.iter())
        .filter(|(v, c)| *c == candidate && active_members.iter().any(|m| m == *v))
        .count();

    if votes_for_candidate >= quorum_threshold as usize {
        Ok(Some(candidate.to_string()))
    } else {
        Ok(None)
    }
}

/// Resolves the circle ID for an `auth-dyn` policy request using exact-to-wildcard precedence:
/// `(service, method)` -> `(service, "*")` -> `("*", "*")`.
pub fn resolve_scoped_policy_circle(
    bindings: &[(String, String, u64)],
    target_service: &str,
    target_method: &str,
) -> Option<u64> {
    if !target_service.is_empty() && !target_method.is_empty() {
        if let Some((_, _, cid)) = bindings
            .iter()
            .find(|(svc, meth, _)| svc == target_service && meth == target_method)
        {
            return Some(*cid);
        }
    }
    if !target_service.is_empty() {
        if let Some((_, _, cid)) = bindings
            .iter()
            .find(|(svc, meth, _)| svc == target_service && meth == "*")
        {
            return Some(*cid);
        }
    }
    bindings
        .iter()
        .find(|(svc, meth, _)| svc == "*" && meth == "*")
        .map(|(_, _, cid)| *cid)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn given_population_when_partitioning_with_default_and_custom_sizes_then_maximizes_smallest_circle() {
        assert_eq!(gmp_partition(0, &[3, 4, 5, 6, 7]), Some(vec![]));
        assert_eq!(gmp_partition(2, &[3, 4, 5, 6, 7]), None);
        assert_eq!(gmp_partition(9, &[10]), None);
        assert_eq!(gmp_partition(10, &[10, 10]), Some(vec![10]));
        assert_eq!(gmp_partition(20, &[8, 5, 3]), Some(vec![5, 5, 5, 5]));
        assert_eq!(gmp_partition(10, &[4, 5, 6]), Some(vec![5, 5]));

        for n in 3..=30 {
            let parts = partition_default_circles(n).expect("3..=30 partitions into 3..=7");
            assert_eq!(parts.iter().sum::<u32>(), n);
            assert!(parts.iter().all(|&s| (3..=7).contains(&s)));
        }
        for n in 10..=30 {
            let parts = gmp_partition(n, &[4, 5, 6]).expect("10..=30 partitions into 4..=6");
            assert_eq!(parts.iter().sum::<u32>(), n);
            assert!(parts.iter().all(|&s| (4..=6).contains(&s)));
        }
    }

    #[test]
    fn given_concentric_groups_and_circles_when_validated_then_enforces_defaults_bounds_and_depth() {
        let digest = [0x11; 32];
        assert_eq!(validate_group_params("Carpenters Guild", &digest, None), Ok(0));
        assert_eq!(validate_group_params("Chicago Chapter", &digest, Some(6)), Ok(7));
        assert!(validate_group_params("Too Deep", &digest, Some(7)).is_err());
        assert!(validate_group_params("   ", &digest, None).is_err());
        assert!(validate_group_params("Zero Charter", &[0u8; 32], None).is_err());

        // 0 bounds default to 3..=7
        assert_eq!(normalize_circle_bounds(0, 0), Ok((3, 7)));
        // Flexible concentric bounds (2-of-3 board, 12-member steward ring, up to 64 cap)
        assert_eq!(normalize_circle_bounds(2, 3), Ok((2, 3)));
        assert_eq!(normalize_circle_bounds(1, 64), Ok((1, 64)));
        assert!(normalize_circle_bounds(8, 7).is_err());
        assert!(normalize_circle_bounds(3, 65).is_err());

        let members = vec!["alice".into(), "bob".into(), "carol".into()];
        assert_eq!(
            validate_circle_params("Standards Circle", &digest, 0, 0, 2, &members, Some(1)),
            Ok((3, 7, 2))
        );
        // Reject duplicates, >max_size, >depth, quorum > members
        let dupes = vec!["alice".into(), "alice".into()];
        assert!(validate_circle_params("Dupes", &digest, 0, 0, 2, &dupes, None).is_err());
        assert!(validate_circle_params("TooMany", &digest, 2, 2, 2, &members, None).is_err());
        assert!(validate_circle_params("BadQuorum", &digest, 0, 0, 4, &members, None).is_err());
        assert!(validate_circle_params("TooDeep", &digest, 0, 0, 2, &members, Some(7)).is_err());
    }

    #[test]
    fn given_recall_and_opt_in_delegate_flows_when_voted_then_enforces_bayyinah_and_shura() {
        let evidence = [0x33; 32];
        assert!(validate_recall_proposal("badactor", "alice", &evidence, 1).is_err());
        assert!(validate_recall_proposal("alice", "alice", &evidence, 2).is_err());
        assert!(validate_recall_proposal("badactor", "alice", &[0u8; 32], 2).is_err());
        assert!(validate_recall_proposal("badactor", "alice", &evidence, 2).is_ok());

        let members: Vec<String> = vec![
            "alice".into(),
            "bob".into(),
            "carol".into(),
            "badactor".into(),
        ];
        let mut approvals = Vec::new();
        assert!(apply_recall_vote(&members, &mut approvals, "badactor", "badactor", 2).is_err());
        assert!(apply_recall_vote(&members, &mut approvals, "badactor", "outsider", 2).is_err());
        assert_eq!(
            apply_recall_vote(&members, &mut approvals, "badactor", "alice", 2),
            Ok(false)
        );
        assert!(apply_recall_vote(&members, &mut approvals, "badactor", "alice", 2).is_err());
        assert_eq!(
            apply_recall_vote(&members, &mut approvals, "badactor", "bob", 2),
            Ok(true)
        );

        // Opt-in delegate Shura selection (no ranking scores)
        let mut opt_ins = Vec::new();
        assert!(validate_delegate_opt_in("outsider", &members, &opt_ins, &evidence).is_err());
        assert!(validate_delegate_opt_in("bob", &members, &opt_ins, &[0u8; 32]).is_err());
        assert!(validate_delegate_opt_in("bob", &members, &opt_ins, &evidence).is_ok());
        opt_ins.push("bob".into());
        assert!(validate_delegate_opt_in("bob", &members, &opt_ins, &evidence).is_err());

        let mut voters = Vec::new();
        let mut choices = Vec::new();
        assert!(apply_delegate_vote(&members, &opt_ins, &mut voters, &mut choices, "alice", "carol", 2).is_err());
        assert_eq!(
            apply_delegate_vote(&members, &opt_ins, &mut voters, &mut choices, "alice", "bob", 2),
            Ok(None)
        );
        assert_eq!(
            apply_delegate_vote(&members, &opt_ins, &mut voters, &mut choices, "carol", "bob", 2),
            Ok(Some("bob".to_string()))
        );
    }

    #[test]
    fn given_concentric_auth_bindings_when_resolving_policy_then_prefers_exact_then_service_then_wildcard() {
        let bindings = vec![
            ("*".to_string(), "*".to_string(), 10),
            ("payrails".to_string(), "*".to_string(), 20),
            ("payrails".to_string(), "generateSplitIntent".to_string(), 30),
        ];
        assert_eq!(
            resolve_scoped_policy_circle(&bindings, "payrails", "generateSplitIntent"),
            Some(30)
        );
        assert_eq!(
            resolve_scoped_policy_circle(&bindings, "payrails", "createZakatRemittanceSplit"),
            Some(20)
        );
        assert_eq!(
            resolve_scoped_policy_circle(&bindings, "lease", "createLease"),
            Some(10)
        );
        assert_eq!(resolve_scoped_policy_circle(&[], "lease", "createLease"), None);
    }
}
