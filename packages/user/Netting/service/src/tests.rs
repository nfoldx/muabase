use crate::domain::{
    apply_bilateral_netting, authorize_muqassah_clearing, calculate_wajahah_limit,
    validate_bridge_desk_registration, validate_wajahah_limit_update,
};
use crate::tables::tables::B2BInvoice;
use psibase::{account, Checksum256, TimePointSec};

#[test]
fn test_wajahah_limit_zero_disputes_capped_by_volume_or_reserve() {
    // 100,000 settled, 0 disputed -> 25% = 25,000 volume capacity; reserve = 50,000 -> limit = 25,000
    assert_eq!(calculate_wajahah_limit(100_000, 0, 50_000), 25_000);
    // Capped by waqf reserve when reserve < volume capacity
    assert_eq!(calculate_wajahah_limit(100_000, 0, 10_000), 10_000);
}

#[test]
fn test_wajahah_limit_quadratic_dispute_decay() {
    // 100,000 settled, 20,000 disputed -> D_A = 0.2 -> (1 - 0.2)^2 = 0.64
    // Volume capacity = 25,000 * 0.64 = 16,000
    assert_eq!(calculate_wajahah_limit(100_000, 20_000, 50_000), 16_000);
    // 100% disputed -> limit collapses to 0
    assert_eq!(calculate_wajahah_limit(100_000, 100_000, 50_000), 0);
}

#[test]
fn given_wajahah_limit_update_when_called_by_service_node_b_or_amanah_custodian_then_allowed() {
    let audit = Checksum256::from([0x77; 32]);
    let svc = account!("netting");
    let node_a = account!("custody-a");
    let node_b = account!("custody-b");
    let custodian = account!("custodian");

    validate_wajahah_limit_update(svc, svc, node_a, node_b, false, &audit);
    validate_wajahah_limit_update(node_b, svc, node_a, node_b, false, &audit);
    validate_wajahah_limit_update(custodian, svc, node_a, node_b, true, &audit);
}

#[test]
#[cfg(not(target_family = "wasm"))]
#[should_panic(expected = "PII Guard Violation: clearing_audit_hash must be a non-zero 32-byte SHA-256 digest")]
fn given_zero_clearing_audit_hash_when_updating_wajahah_limit_then_rejected() {
    validate_wajahah_limit_update(
        account!("netting"),
        account!("netting"),
        account!("custody-a"),
        account!("custody-b"),
        true,
        &Checksum256::from([0u8; 32]),
    );
}

#[test]
#[cfg(not(target_family = "wasm"))]
#[should_panic(expected = "Unauthorized: caller 'custody-a' must be netting service, corridor node_b 'custody-b', or hold 'amanah-custodian' badge")]
fn given_unbadged_node_a_when_updating_wajahah_limit_then_rejected() {
    validate_wajahah_limit_update(
        account!("custody-a"),
        account!("netting"),
        account!("custody-a"),
        account!("custody-b"),
        false,
        &Checksum256::from([0x77; 32]),
    );
}

#[test]
fn test_bridge_liquidity_desk_accepts_non_custodial_safe_and_taproot() {
    validate_bridge_desk_registration(
        "TR",
        "Bosphorus Non-Custodial Sarf Desk",
        &Checksum256::from([0x5a; 32]),
        "0x90F8bf6A479f320ead074411a4B0e7944Ea8c9C1",
        "tr(xpub661MyMwAqRbcFtXgS5sYJABqqG9YLmC4Q1Rdap9gSE8NqtwybGhePY2gZ29ESFjqJoCu1Rupje8YtGqsefD265TMg7usUDFdp6W1EGMcet8)",
        "",
        85, // 0.85% FX spread
        2_500_000,
    );
}

#[test]
#[cfg(not(target_family = "wasm"))]
#[should_panic(
    expected = "Non-Custodial Safe Harbor Violation: BridgeLiquidityDesk must publish at least one client-verifiable Safe, Taproot, or Squads multisig settlement address"
)]
fn test_bridge_liquidity_desk_rejects_missing_non_custodial_vaults() {
    validate_bridge_desk_registration(
        "AE",
        "Custodial Desk Without Multisig",
        &Checksum256::from([0x5a; 32]),
        "",
        "   ",
        "",
        50,
        1_000_000,
    );
}

#[test]
#[cfg(not(target_family = "wasm"))]
#[should_panic(expected = "exceeds maximum corridor spread cap (1000 bps)")]
fn test_bridge_liquidity_desk_rejects_excessive_fx_spread() {
    validate_bridge_desk_registration(
        "UA",
        "Kyiv Relief Bridge",
        &Checksum256::from([0x5a; 32]),
        "0x90F8bf6A479f320ead074411a4B0e7944Ea8c9C1",
        "",
        "",
        1250,
        1_000_000,
    );
}

#[test]
fn given_reciprocal_invoices_when_bilateral_netting_runs_then_cancels_minimum_and_settles_zeroed_side()
{
    let mut inv1 = B2BInvoice {
        invoice_id: 1,
        creditor: account!("alice"),
        debtor: account!("bob"),
        token_id: 1,
        gross_amount: 10_000.into(),
        remaining_balance: 10_000.into(),
        due_date: TimePointSec::from(0),
        invoice_hash: Checksum256::from([0x11; 32]),
        settled: false,
    };
    let mut inv2 = B2BInvoice {
        invoice_id: 2,
        creditor: account!("bob"),
        debtor: account!("alice"),
        token_id: 1,
        gross_amount: 6_000.into(),
        remaining_balance: 6_000.into(),
        due_date: TimePointSec::from(0),
        invoice_hash: Checksum256::from([0x22; 32]),
        settled: false,
    };

    authorize_muqassah_clearing(account!("alice"), account!("netting"), &inv1, false);
    authorize_muqassah_clearing(account!("custodian"), account!("netting"), &inv1, true);

    let cancelled = apply_bilateral_netting(&mut inv1, &mut inv2);
    assert_eq!(cancelled, 6_000);
    assert_eq!(inv1.remaining_balance.value, 4_000);
    assert!(!inv1.settled);
    assert_eq!(inv2.remaining_balance.value, 0);
    assert!(inv2.settled);
    assert_eq!(calculate_wajahah_limit(0, 0, 50_000), 0);
}

#[test]
#[cfg(not(target_family = "wasm"))]
#[should_panic(expected = "Unauthorized: caller 'mallory' must be an invoice counterparty, netting service, or 'amanah-custodian' custodian")]
fn given_unbadged_third_party_when_clearing_muqassah_then_rejected() {
    let inv1 = B2BInvoice {
        invoice_id: 1,
        creditor: account!("alice"),
        debtor: account!("bob"),
        token_id: 1,
        gross_amount: 10_000.into(),
        remaining_balance: 10_000.into(),
        due_date: TimePointSec::from(0),
        invoice_hash: Checksum256::from([0x11; 32]),
        settled: false,
    };
    authorize_muqassah_clearing(account!("mallory"), account!("netting"), &inv1, false);
}
