use crate::domain::{apply_triage_vote, build_triage_case};
use crate::tables::tables::{
    TriageCase, TRIAGE_STATUS_APPROVED, TRIAGE_STATUS_PENDING, TRIAGE_STATUS_REJECTED,
};
use psibase::{account, Checksum256};

fn sample_case(case_id: u64, cap_amount: u64) -> TriageCase {
    build_triage_case(
        case_id,
        account!("rental-app"),
        account!("alice"),
        vec![account!("bob")],
        vec![
            Checksum256::from([0x11; 32]),
            Checksum256::from([0x22; 32]),
            Checksum256::from([0x33; 32]),
        ],
        cap_amount.into(),
        2,
    )
}

#[test]
fn test_two_approvals_clamp_amount_to_minimum_and_emit_immutable_receipt() {
    let case = sample_case(1, 50_000);

    let (after_first, receipt_1) = apply_triage_vote(case, account!("peer1"), true, 45_000.into());
    assert_eq!(after_first.status, TRIAGE_STATUS_PENDING);
    assert_eq!(after_first.approved_amount.value, 45_000);
    assert!(receipt_1.is_none());

    let (after_second, receipt_2) =
        apply_triage_vote(after_first, account!("peer2"), true, 40_000.into());
    assert_eq!(after_second.status, TRIAGE_STATUS_APPROVED);
    assert_eq!(after_second.approved_amount.value, 40_000);
    let receipt = receipt_2.expect("finalizing approval must emit TriageReceipt");
    assert!(receipt.approved);
    assert_eq!(receipt.namespace, account!("rental-app"));
    assert_eq!(receipt.approved_amount.value, 40_000);
    assert_ne!(receipt.receipt_hash.0, [0u8; 32]);
}

#[test]
fn given_pending_case_when_two_peers_reject_then_rejected_with_zero_amount_receipt() {
    let (c1, r1) = apply_triage_vote(sample_case(3, 20_000), account!("peer1"), false, 0.into());
    assert!(r1.is_none());
    let (c2, r2) = apply_triage_vote(c1, account!("peer2"), false, 0.into());
    assert_eq!(c2.status, TRIAGE_STATUS_REJECTED);
    assert_eq!(c2.approved_amount.value, 0);
    let receipt = r2.expect("finalizing rejection must emit TriageReceipt");
    assert!(!receipt.approved);
    assert_eq!(receipt.approved_amount.value, 0);
}

#[test]
#[cfg(not(target_family = "wasm"))]
#[should_panic(expected = "Approved amount must be within 1..=cap_amount")]
fn given_pending_case_when_approved_amount_exceeds_cap_then_rejected() {
    let _ = apply_triage_vote(
        sample_case(4, 10_000),
        account!("peer1"),
        true,
        10_001.into(),
    );
}

#[test]
#[cfg(not(target_family = "wasm"))]
#[should_panic(expected = "Conflict recusal violation")]
fn test_conflict_set_member_cannot_vote_on_triage_case() {
    let _ = apply_triage_vote(sample_case(2, 10_000), account!("bob"), false, 0.into());
}

#[test]
#[cfg(not(target_family = "wasm"))]
#[should_panic(expected = "Bayyinah Violation")]
fn test_triage_case_rejects_quorum_below_two() {
    let _ = build_triage_case(
        5,
        account!("grants"),
        account!("alice"),
        vec![],
        vec![Checksum256::from([0xaa; 32])],
        1_000.into(),
        1,
    );
}
