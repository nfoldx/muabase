use psibase::services::claims::service::TriageReceipt;
use psibase::services::tokens::Quantity;
use psibase::Checksum256;

pub const DEFAULT_SURPLUS_REBATE_BPS: u16 = 5000;

/// Validates a member risk pool contribution amount.
pub fn validate_contribution(amount: Quantity) {
    assert!(amount.value > 0, "Contribution must be positive");
}

/// Validates payout amount and pool reserve solvency prior to disbursement.
pub fn validate_payout(amount: Quantity, reserve_balance: Quantity) {
    assert!(amount.value > 0, "Payout amount must be positive");
    assert!(
        reserve_balance >= amount,
        "Insufficient risk pool reserves"
    );
}

/// Validates a pull-based `claims::TriageReceipt` against a requested payout amount
/// and prior cumulative disbursements for the same triage case.
pub fn validate_triage_receipt_payout(
    receipt: Option<&TriageReceipt>,
    requested_amount: Quantity,
    already_disbursed_for_case: u64,
    evidence_hash: &Checksum256,
) {
    muabase_core::validate_non_zero_digest(&evidence_hash.0, "evidence_hash")
        .unwrap_or_else(|e| panic!("{e}"));
    assert!(requested_amount.value > 0, "Payout amount must be positive");
    let receipt = receipt.expect("TriageReceipt not found for triage_case_id");
    assert!(
        receipt.approved,
        "Claims triage case {} is not approved",
        receipt.case_id
    );
    let total_disbursed = already_disbursed_for_case
        .checked_add(requested_amount.value)
        .expect("Cumulative triage payout overflow");
    assert!(
        total_disbursed <= receipt.approved_amount.value,
        "Requested payout {} (cumulative {}) exceeds approved TriageReceipt amount {}",
        requested_amount.value,
        total_disbursed,
        receipt.approved_amount.value
    );
}

/// Computes the pro-rata underwriting surplus eligible for epoch-end rebate.
pub fn compute_distributable_surplus(
    total_in: u64,
    total_out: u64,
    surplus_rebate_bps: u16,
) -> u64 {
    assert!(
        (surplus_rebate_bps as u128) <= muabase_core::BPS_DENOMINATOR,
        "surplus_rebate_bps must be within 0..=10000"
    );
    if total_in > total_out {
        let surplus = total_in - total_out;
        (surplus as u128 * surplus_rebate_bps as u128 / muabase_core::BPS_DENOMINATOR)
            as u64
    } else {
        0
    }
}
