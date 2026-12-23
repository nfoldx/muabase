use crate::service::{build_offchain_ranking_receipt, enforce_ranking_voter_badge};
use psibase::{account, Checksum256};

#[test]
fn given_condorcet_ranking_round_when_ballots_recorded_then_resolves_without_trust_score() {
    let a = [0x11; 32];
    let b = [0x22; 32];
    let c = [0x33; 32];

    let round = muabase_core::create_ranking_round(
        1,
        "grants",
        "board",
        vec![a, b, c],
        vec!["applicant".into()],
        Some("grant-reviewer".into()),
    )
    .unwrap();
    assert_eq!(round.required_domain.as_deref(), Some("grant-reviewer"));

    let mut r = muabase_core::record_pairwise_ballot(round, "v1", a, b, None).unwrap();
    r = muabase_core::record_pairwise_ballot(r, "v2", a, b, None).unwrap();
    r = muabase_core::record_pairwise_ballot(r, "v1", a, c, None).unwrap();
    r = muabase_core::record_pairwise_ballot(r, "v2", b, c, None).unwrap();

    let (finalized, receipt) = muabase_core::finalize_ranking_round(r).unwrap();
    assert!(finalized.finalized);
    assert_eq!(receipt.rankings[0].candidate_digest, a);
    assert_ne!(receipt.receipt_hash, [0u8; 32]);
}

#[test]
fn given_required_domain_when_checking_voter_badge_then_enforces_badge_only_gate() {
    enforce_ranking_voter_badge(None, false);
    enforce_ranking_voter_badge(Some("   "), false);
    enforce_ranking_voter_badge(Some("grant-reviewer"), true);
}

#[test]
#[cfg(not(target_family = "wasm"))]
#[should_panic(expected = "Voter does not hold required active domain badge 'grant-reviewer'")]
fn given_missing_voter_badge_when_checking_voter_badge_then_rejected() {
    enforce_ranking_voter_badge(Some("grant-reviewer"), false);
}

#[test]
fn given_valid_offchain_tally_anchor_when_built_then_stores_receipt_and_quorum_hash() {
    let receipt_hash = Checksum256::from([0xaa; 32]);
    let quorum_hash = Checksum256::from([0xbb; 32]);
    let anchored = build_offchain_ranking_receipt(
        account!("grants"),
        7,
        receipt_hash.clone(),
        4,
        19,
        quorum_hash.clone(),
    );
    assert_eq!(anchored.round_id, 7);
    assert_eq!(anchored.namespace, account!("grants"));
    assert_eq!(anchored.candidate_count, 4);
    assert_eq!(anchored.total_ballots, 19);
    assert!(anchored.rankings.is_empty());
    assert_eq!(anchored.receipt_hash, receipt_hash);
    assert_eq!(anchored.verifier_quorum_hash, Some(quorum_hash));
}

#[test]
#[cfg(not(target_family = "wasm"))]
#[should_panic(expected = "PII Guard Violation: receipt_hash must be a non-zero 32-byte SHA-256 digest")]
fn given_zero_receipt_hash_when_anchoring_offchain_receipt_then_rejected() {
    let _ = build_offchain_ranking_receipt(
        account!("grants"),
        7,
        Checksum256::from([0u8; 32]),
        3,
        10,
        Checksum256::from([0xbb; 32]),
    );
}

#[test]
#[cfg(not(target_family = "wasm"))]
#[should_panic(expected = "PII Guard Violation: verifier_quorum_hash must be a non-zero 32-byte SHA-256 digest")]
fn given_zero_verifier_quorum_hash_when_anchoring_offchain_receipt_then_rejected() {
    let _ = build_offchain_ranking_receipt(
        account!("grants"),
        7,
        Checksum256::from([0xaa; 32]),
        3,
        10,
        Checksum256::from([0u8; 32]),
    );
}

#[test]
#[cfg(not(target_family = "wasm"))]
#[should_panic(expected = "Off-chain ranking receipt requires at least 2 distinct candidates")]
fn given_fewer_than_two_candidates_when_anchoring_offchain_receipt_then_rejected() {
    let _ = build_offchain_ranking_receipt(
        account!("grants"),
        7,
        Checksum256::from([0xaa; 32]),
        1,
        10,
        Checksum256::from([0xbb; 32]),
    );
}

#[cfg(all(test, target_family = "wasm"))]
mod wasm_tests {
    #[psibase::test_case(packages("Evaluations"))]
    fn package_installs(_chain: psibase::Chain) -> Result<(), psibase::Error> {
        Ok(())
    }
}
