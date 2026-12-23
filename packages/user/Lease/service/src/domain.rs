//! Pure UsufructLease validation, commercial split conservation, and Anti-Riba late-return rules.

use crate::tables::tables::{UsufructLease, STATUS_ACTIVE, STATUS_CREATED};
use muabase_core::{
    compute_governed_commercial_split, validate_custodian_fee, validate_non_zero_digest,
    CommercialSplit, DEFAULT_RISK_POOL_FEE_BPS as CORE_DEFAULT_RISK_POOL_FEE_BPS,
    DEFAULT_SAAS_FEE_BPS, MAX_GOVERNED_SAAS_FEE_BPS,
};
use psibase::services::claims::service::TriageReceipt;
use psibase::{AccountNumber, Checksum256};

pub const DEFAULT_PROTOCOL_SAAS_FEE_BPS: u16 = DEFAULT_SAAS_FEE_BPS;
pub const DEFAULT_RISK_POOL_FEE_BPS: u16 = CORE_DEFAULT_RISK_POOL_FEE_BPS;

#[allow(clippy::too_many_arguments)]
pub fn validate_lease_creation(
    lessee: AccountNumber,
    lessor: AccountNumber,
    duration_sec: u64,
    gross_payment: u64,
    pre_condition_evidence_hash: &Checksum256,
    protocol_saas_fee_bps: u16,
    risk_pool_fee_bps: u16,
    custodian_account: AccountNumber,
    custodian_fee_bps: u16,
    charity_sink_account: AccountNumber,
    intent_hash: &Checksum256,
) -> CommercialSplit {
    assert_ne!(lessee, lessor, "Lessee and lessor must be distinct");
    assert!(gross_payment > 0, "Gross payment must be positive");
    assert!(duration_sec > 0, "Duration must be positive");
    assert_ne!(
        charity_sink_account, lessor,
        "Riba Violation: Charity sink cannot be the lessor"
    );
    validate_non_zero_digest(&pre_condition_evidence_hash.0, "pre_condition_evidence_hash")
        .unwrap_or_else(|e| panic!("{e}"));
    validate_non_zero_digest(&intent_hash.0, "intent_hash").unwrap_or_else(|e| panic!("{e}"));
    validate_custodian_fee(custodian_fee_bps, custodian_account.value)
        .unwrap_or_else(|e| panic!("{e}"));
    compute_governed_commercial_split(
        gross_payment,
        protocol_saas_fee_bps,
        risk_pool_fee_bps,
        custodian_fee_bps,
        MAX_GOVERNED_SAAS_FEE_BPS,
    )
    .unwrap_or_else(|e| panic!("{e}"))
}

pub fn validate_settlement_and_compute_split(
    lease: &UsufructLease,
    caller: AccountNumber,
    service_acct: AccountNumber,
) -> CommercialSplit {
    assert!(
        caller == service_acct || caller == lease.lessee,
        "Only lease or lessee may settle lease payment"
    );
    assert_eq!(
        lease.status, STATUS_CREATED,
        "Lease payment already settled or not in CREATED state"
    );
    validate_non_zero_digest(&lease.intent_hash.0, "intent_hash")
        .unwrap_or_else(|e| panic!("{e}"));
    validate_custodian_fee(lease.custodian_fee_bps, lease.custodian_account.value)
        .unwrap_or_else(|e| panic!("{e}"));
    let split = compute_governed_commercial_split(
        lease.gross_payment.value,
        lease.protocol_saas_fee_bps,
        lease.risk_pool_fee_bps,
        lease.custodian_fee_bps,
        MAX_GOVERNED_SAAS_FEE_BPS,
    )
    .unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(
        lease.net_owner_amount.value, split.net_owner_amount,
        "Stored net_owner_amount does not match governed split"
    );
    assert_eq!(
        lease.risk_pool_amount.value, split.risk_pool_amount,
        "Stored risk_pool_amount does not match governed split"
    );
    assert_eq!(
        lease.saas_amount.value, split.saas_amount,
        "Stored saas_amount does not match governed split"
    );
    assert_eq!(
        lease.custodian_amount.value, split.custodian_amount,
        "Stored custodian_amount does not match governed split"
    );
    split
}

pub fn validate_return_finalization(
    lease: &UsufructLease,
    caller: AccountNumber,
    service_acct: AccountNumber,
    post_condition_evidence_hash: &Checksum256,
) {
    assert!(
        caller == lease.lessor || caller == service_acct,
        "Only lessor or lease may finalize lease return"
    );
    assert_eq!(lease.status, STATUS_ACTIVE, "Lease not active");
    validate_non_zero_digest(
        &post_condition_evidence_hash.0,
        "post_condition_evidence_hash",
    )
    .unwrap_or_else(|e| panic!("{e}"));
}

#[allow(clippy::too_many_arguments)]
pub fn validate_late_return(
    lease: &UsufructLease,
    caller: AccountNumber,
    service_acct: AccountNumber,
    actual_cost: u64,
    post_condition_evidence_hash: &Checksum256,
    triage_case_id: Option<u64>,
    lessee_co_signed: bool,
    triage_receipt: Option<&TriageReceipt>,
) {
    assert_eq!(lease.status, STATUS_ACTIVE, "Lease not active");
    validate_non_zero_digest(
        &post_condition_evidence_hash.0,
        "post_condition_evidence_hash",
    )
    .unwrap_or_else(|e| panic!("{e}"));
    assert_ne!(
        lease.charity_sink_account, lease.lessor,
        "Riba Violation: Creditor/lessor can never receive late penalties"
    );

    if actual_cost > 0 {
        if lessee_co_signed {
            assert_eq!(
                caller, lease.lessee,
                "lessee_co_signed requires caller to be lease.lessee; otherwise supply verified claims triage_case_id"
            );
        } else {
            assert!(
                caller == lease.lessor || caller == service_acct,
                "Only lessor or lease may finalize lease return"
            );
            let case_id = triage_case_id.expect(
                "claims::submitTriageCase receipt required when actual_cost > 0 without lessee co-signature",
            );
            let receipt = triage_receipt.expect("Missing triage receipt");
            assert_eq!(
                receipt.case_id, case_id,
                "TriageReceipt case_id mismatch"
            );
            assert!(
                receipt.approved && receipt.approved_amount.value >= actual_cost,
                "Claims TriageReceipt must be approved for at least actual_cost ({actual_cost})"
            );
        }
    } else if lessee_co_signed {
        assert_eq!(
            caller, lease.lessee,
            "lessee_co_signed requires caller to be lease.lessee"
        );
    } else {
        assert!(
            caller == lease.lessor || caller == service_acct,
            "Only lessor or lease may finalize lease return"
        );
    }
}
