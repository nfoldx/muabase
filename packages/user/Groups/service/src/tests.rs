use crate::domain::{
    apply_delegate_opt_in, apply_delegate_vote, apply_recall_vote, build_auth_policy_binding,
    build_circle, build_dynamic_auth_policy, build_group, build_recall_case, finalize_circle,
    normalize_binding_scope,
};
use crate::tables::tables::{
    DelegateSelection, CIRCLE_LIFECYCLE_MILESTONE, CIRCLE_LIFECYCLE_STANDING, CIRCLE_STATUS_ACTIVE,
    CIRCLE_STATUS_CLOSED,
};
use psibase::{account, Checksum256};

#[test]
fn given_group_and_circle_defaults_when_built_then_defaults_to_3_to_7_and_allows_concentric_rings() {
    let charter = Checksum256::from([0x11; 32]);
    let root = build_group(
        1,
        Some(account!("carpenters")),
        None,
        None,
        account!("alice"),
        "Carpenters Guild".into(),
        charter.clone(),
        Some("guild-carpenter".into()),
        None,
        1_000,
    );
    assert_eq!(root.concentric_depth, 0);
    assert_eq!(root.required_domain.as_deref(), Some("guild-carpenter"));

    let chapter = build_group(
        2,
        None,
        Some(1),
        Some(root.concentric_depth),
        account!("alice"),
        "Chicago Chapter".into(),
        charter.clone(),
        None,
        Some(9_000),
        1_000,
    );
    assert_eq!(chapter.concentric_depth, 1);

    // 0/0 bounds default to 3..=7
    let video_circle = build_circle(
        10,
        Some(2),
        None,
        Some(chapter.concentric_depth),
        account!("carpenters"),
        account!("alice"),
        "Apprenticeship Circle".into(),
        charter.clone(),
        CIRCLE_LIFECYCLE_MILESTONE,
        0,
        0,
        2,
        None,
        vec![account!("alice"), account!("bob"), account!("carol")],
    );
    assert_eq!(video_circle.min_size, 3);
    assert_eq!(video_circle.max_size, 7);
    assert_eq!(video_circle.concentric_depth, 2);
    assert_eq!(video_circle.status, CIRCLE_STATUS_ACTIVE);

    // Flexible concentric ring (2-of-3 guardian board nested inside circle 10)
    let guardian_circle = build_circle(
        11,
        Some(1),
        Some(10),
        Some(video_circle.concentric_depth),
        account!("carpenters"),
        account!("alice"),
        "Guardian Circle".into(),
        charter,
        CIRCLE_LIFECYCLE_STANDING,
        2,
        3,
        2,
        Some("guardian".into()),
        vec![account!("alice"), account!("bob"), account!("carol")],
    );
    assert_eq!(guardian_circle.min_size, 2);
    assert_eq!(guardian_circle.max_size, 3);
    assert_eq!(guardian_circle.concentric_depth, 3);
    assert_eq!(guardian_circle.required_domain.as_deref(), Some("guardian"));
}

#[test]
fn given_active_circle_when_auth_dyn_policies_bound_then_requires_intent_hash_and_persists_until_closed()
{
    let digest = Checksum256::from([0x22; 32]);
    let intent = Checksum256::from([0x33; 32]);
    let circle = build_circle(
        1,
        None,
        None,
        None,
        account!("masjid"),
        account!("chair"),
        "Masjid Shura Circle".into(),
        digest,
        CIRCLE_LIFECYCLE_MILESTONE,
        0,
        0,
        2,
        None,
        vec![account!("chair"), account!("treas"), account!("trustee")],
    );

    let binding = build_auth_policy_binding(
        account!("masjid"),
        "payrails",
        "generateSplitIntent",
        &circle,
        &intent,
    );
    assert_eq!(binding.circle_id, 1);
    assert_eq!(binding.service_name, "payrails");
    assert_eq!(binding.method_name, "generateSplitIntent");

    let policy = build_dynamic_auth_policy(Some(&circle));
    assert_eq!(policy.threshold, 2);
    assert_eq!(policy.authorizers.len(), 3);

    assert_eq!(
        normalize_binding_scope(" ", "generateSplitIntent"),
        ("*".to_string(), "*".to_string())
    );
    assert_eq!(
        normalize_binding_scope("payrails", ""),
        ("payrails".to_string(), "*".to_string())
    );

    let closed = finalize_circle(circle, account!("chair"), Checksum256::from([0x99; 32]));
    assert_eq!(closed.status, CIRCLE_STATUS_CLOSED);
    let closed_policy = build_dynamic_auth_policy(Some(&closed));
    assert!(closed_policy.authorizers.is_empty());
}

#[test]
#[cfg(not(target_family = "wasm"))]
#[should_panic(expected = "PII Guard Violation: intent_hash must be a non-zero 32-byte SHA-256 digest")]
fn given_zero_intent_hash_when_binding_auth_policy_then_rejected() {
    let circle = build_circle(
        1,
        None,
        None,
        None,
        account!("masjid"),
        account!("chair"),
        "Masjid Shura Circle".into(),
        Checksum256::from([0x22; 32]),
        CIRCLE_LIFECYCLE_MILESTONE,
        0,
        0,
        2,
        None,
        vec![account!("chair"), account!("treas"), account!("trustee")],
    );
    let _ = build_auth_policy_binding(
        account!("masjid"),
        "payrails",
        "*",
        &circle,
        &Checksum256::from([0u8; 32]),
    );
}

#[test]
fn given_recall_and_delegate_selection_when_voted_then_executes_without_people_ranking() {
    let evidence = Checksum256::from([0x44; 32]);
    let intent = Checksum256::from([0x55; 32]);
    let circle = build_circle(
        1,
        Some(1),
        None,
        Some(0),
        account!("guild"),
        account!("alice"),
        "Standards Circle".into(),
        evidence.clone(),
        CIRCLE_LIFECYCLE_STANDING,
        0,
        0,
        2,
        None,
        vec![
            account!("alice"),
            account!("bob"),
            account!("carol"),
            account!("dave"),
        ],
    );

    let recall = build_recall_case(1, 1, 1, account!("dave"), account!("alice"), evidence.clone(), 2);
    let (after_one, exec1) = apply_recall_vote(recall, &circle, account!("alice"));
    assert!(!exec1);
    let (after_two, exec2) = apply_recall_vote(after_one, &circle, account!("bob"));
    assert!(exec2);
    assert!(after_two.executed);

    let selection = DelegateSelection {
        selection_id: 1,
        circle_id: 1,
        opener: account!("alice"),
        term_end_sec: 10_000,
        opt_in_candidates: vec![],
        mandate_hashes: vec![],
        voters: vec![],
        choices: vec![],
        elected_delegate: None,
    };
    let s1 = apply_delegate_opt_in(selection, &circle, account!("carol"), evidence);
    let (s2, w1) = apply_delegate_vote(s1, &circle, account!("alice"), account!("carol"), intent.clone());
    assert!(w1.is_none());
    let (s3, w2) = apply_delegate_vote(s2, &circle, account!("bob"), account!("carol"), intent);
    assert_eq!(w2, Some(account!("carol")));
    assert_eq!(s3.elected_delegate, Some(account!("carol")));
}

#[test]
#[cfg(not(target_family = "wasm"))]
#[should_panic(expected = "PII Guard Violation: intent_hash must be a non-zero 32-byte SHA-256 digest")]
fn given_zero_intent_hash_when_voting_delegate_then_rejected() {
    let evidence = Checksum256::from([0x44; 32]);
    let circle = build_circle(
        1,
        Some(1),
        None,
        Some(0),
        account!("guild"),
        account!("alice"),
        "Standards Circle".into(),
        evidence.clone(),
        CIRCLE_LIFECYCLE_STANDING,
        0,
        0,
        2,
        None,
        vec![account!("alice"), account!("bob"), account!("carol")],
    );
    let selection = DelegateSelection {
        selection_id: 1,
        circle_id: 1,
        opener: account!("alice"),
        term_end_sec: 10_000,
        opt_in_candidates: vec![],
        mandate_hashes: vec![],
        voters: vec![],
        choices: vec![],
        elected_delegate: None,
    };
    let s1 = apply_delegate_opt_in(selection, &circle, account!("carol"), evidence);
    let _ = apply_delegate_vote(
        s1,
        &circle,
        account!("alice"),
        account!("carol"),
        Checksum256::from([0u8; 32]),
    );
}

#[test]
#[cfg(not(target_family = "wasm"))]
#[should_panic(expected = "Conflict recusal violation")]
fn given_recall_case_when_target_votes_then_panics_with_recusal_error() {
    let evidence = Checksum256::from([0x55; 32]);
    let circle = build_circle(
        1,
        Some(1),
        None,
        Some(0),
        account!("guild"),
        account!("alice"),
        "Standards Circle".into(),
        evidence.clone(),
        CIRCLE_LIFECYCLE_STANDING,
        0,
        0,
        2,
        None,
        vec![account!("alice"), account!("bob"), account!("dave")],
    );
    let recall = build_recall_case(1, 1, 1, account!("dave"), account!("alice"), evidence, 2);
    let _ = apply_recall_vote(recall, &circle, account!("dave"));
}

#[cfg(all(test, target_family = "wasm"))]
mod wasm_tests {
    #[psibase::test_case(packages("Groups"))]
    fn package_installs(_chain: psibase::Chain) -> Result<(), psibase::Error> {
        Ok(())
    }
}
