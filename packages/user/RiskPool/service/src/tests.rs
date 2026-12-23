use crate::domain::{
    compute_distributable_surplus, validate_contribution, validate_payout,
    validate_triage_receipt_payout,
};
use psibase::services::claims::service::TriageReceipt;
use psibase::{account, Checksum256};

fn sample_receipt(approved: bool, approved_amount: u64) -> TriageReceipt {
    TriageReceipt {
        case_id: 42,
        namespace: account!("lease"),
        approved,
        approved_amount: approved_amount.into(),
        evidence_digests: vec![Checksum256::from([0x11; 32])],
        deciding_voters: vec![account!("peer1"), account!("peer2")],
        receipt_hash: Checksum256::from([0x99; 32]),
    }
}

#[test]
fn test_surplus_distribution_when_contributions_exceed_claims() {
    // 10,000 in, 4,000 out -> 6,000 surplus * 50% (5000 bps) = 3,000 distributable
    assert_eq!(compute_distributable_surplus(10_000, 4_000, 5000), 3_000);
}

#[test]
fn test_surplus_distribution_zero_when_claims_equal_or_exceed_contributions() {
    assert_eq!(compute_distributable_surplus(5_000, 5_000, 5000), 0);
    assert_eq!(compute_distributable_surplus(4_000, 6_000, 5000), 0);
}

#[test]
#[cfg(not(target_family = "wasm"))]
#[should_panic(expected = "surplus_rebate_bps must be within 0..=10000")]
fn given_rebate_bps_over_10000_when_computing_surplus_then_rejected() {
    let _ = compute_distributable_surplus(10_000, 1_000, 10_001);
}

#[test]
fn test_validate_contribution_and_payout_guards() {
    validate_contribution(100.into());
    validate_payout(250.into(), 500.into());
}

#[test]
#[cfg(not(target_family = "wasm"))]
#[should_panic(expected = "Insufficient risk pool reserves")]
fn given_payout_exceeding_reserve_when_validated_then_rejected() {
    validate_payout(501.into(), 500.into());
}

#[test]
fn given_approved_triage_receipt_when_payout_within_cap_then_passes() {
    let receipt = sample_receipt(true, 40_000);
    let evidence = Checksum256::from([0x11; 32]);
    validate_triage_receipt_payout(Some(&receipt), 25_000.into(), 0, &evidence);
    validate_triage_receipt_payout(Some(&receipt), 15_000.into(), 25_000, &evidence);
}

#[test]
#[cfg(not(target_family = "wasm"))]
#[should_panic(expected = "TriageReceipt not found for triage_case_id")]
fn given_missing_triage_receipt_when_validating_payout_then_rejected() {
    validate_triage_receipt_payout(None, 100.into(), 0, &Checksum256::from([0x11; 32]));
}

#[test]
#[cfg(not(target_family = "wasm"))]
#[should_panic(expected = "Claims triage case 42 is not approved")]
fn given_unapproved_triage_receipt_when_validating_payout_then_rejected() {
    let receipt = sample_receipt(false, 0);
    validate_triage_receipt_payout(Some(&receipt), 100.into(), 0, &Checksum256::from([0x11; 32]));
}

#[test]
#[cfg(not(target_family = "wasm"))]
#[should_panic(expected = "exceeds approved TriageReceipt amount 40000")]
fn given_payout_exceeding_triage_receipt_amount_when_validating_then_rejected() {
    let receipt = sample_receipt(true, 40_000);
    validate_triage_receipt_payout(
        Some(&receipt),
        15_001.into(),
        25_000,
        &Checksum256::from([0x11; 32]),
    );
}
