use crate::tables::tables::B2BInvoice;
use psibase::{AccountNumber, Checksum256};

/// Maximum allowed bridge FX spread (10.00% = 1000 bps) to prevent predatory corridor pricing
pub const MAX_BRIDGE_FX_SPREAD_BPS: u32 = 1000;

/// Ikhtisas badge authorizing accredited custodians to manage Wajahah clearing limits and Muqassah set-offs
pub const AMANAH_CUSTODIAN_BADGE: &str = "amanah-custodian";

/// Pure domain guard for `computeWajahahLimit`: requires non-zero `clearing_audit_hash`
/// and restricts updates to `SERVICE`, `node_b`, or an accredited `amanah-custodian` badge holder.
pub fn validate_wajahah_limit_update(
    caller: AccountNumber,
    service_account: AccountNumber,
    node_a: AccountNumber,
    node_b: AccountNumber,
    caller_is_amanah_custodian: bool,
    clearing_audit_hash: &Checksum256,
) {
    assert_ne!(node_a, node_b, "Corridor node_a and node_b must be distinct");
    muabase_core::validate_non_zero_digest(&clearing_audit_hash.0, "clearing_audit_hash")
        .unwrap_or_else(|e| panic!("{e}"));
    let authorized = caller == service_account || caller == node_b || caller_is_amanah_custodian;
    assert!(
        authorized,
        "Unauthorized: caller '{}' must be netting service, corridor node_b '{}', or hold '{}' badge",
        caller,
        node_b,
        AMANAH_CUSTODIAN_BADGE
    );
}

/// Pure domain guard for inter-custodian or bilateral Muqassah clearing authorization.
pub fn authorize_muqassah_clearing(
    caller: AccountNumber,
    service_account: AccountNumber,
    inv1: &B2BInvoice,
    caller_is_amanah_custodian: bool,
) {
    let authorized = caller == service_account
        || caller == inv1.creditor
        || caller == inv1.debtor
        || caller_is_amanah_custodian;
    assert!(
        authorized,
        "Unauthorized: caller '{}' must be an invoice counterparty, netting service, or '{}' custodian",
        caller,
        AMANAH_CUSTODIAN_BADGE
    );
}

/// Computes inter-chain Wajahah-Hawalah synthetic credit line:
/// L(A -> B) = min( alpha * V_settled(A)_90d * (1 - D_A)^k,  beta * R_Waqf(A) )
pub fn calculate_wajahah_limit(
    settled_volume_90d: u64,
    disputed_volume: u64,
    waqf_reserve: u64,
) -> u64 {
    let alpha_bps: u128 = 2500; // alpha = 0.25 (25%)
    let beta_bps: u128 = muabase_core::BPS_DENOMINATOR; // beta = 1.0 (100%)

    let v_settled = settled_volume_90d as u128;
    let v_disputed = disputed_volume as u128;

    // Compute dispute discount factor: (1 - D_A)^2
    // D_A = min(v_disputed / max(1, v_settled), 1)
    let dispute_ratio_ppm = (v_disputed * 1_000_000)
        .checked_div(v_settled)
        .map_or(1_000_000, |r| r.min(1_000_000));

    let trust_factor_ppm = 1_000_000 - dispute_ratio_ppm;
    // (1 - D_A)^2
    let trust_decay_ppm = (trust_factor_ppm * trust_factor_ppm) / 1_000_000;

    let volume_capacity = (v_settled * alpha_bps / muabase_core::BPS_DENOMINATOR)
        * trust_decay_ppm
        / 1_000_000;
    let reserve_capacity =
        (waqf_reserve as u128 * beta_bps) / muabase_core::BPS_DENOMINATOR;

    std::cmp::min(volume_capacity, reserve_capacity) as u64
}

/// Applies bilateral set-off (Muqassah) between two reciprocal invoices and returns the cancelled amount.
pub fn apply_bilateral_netting(inv1: &mut B2BInvoice, inv2: &mut B2BInvoice) -> u64 {
    assert_eq!(
        inv1.token_id, inv2.token_id,
        "Invoices must use identical denomination token"
    );
    assert_eq!(
        inv1.creditor, inv2.debtor,
        "Invoices must be reciprocal counter-parties"
    );
    assert_eq!(
        inv1.debtor, inv2.creditor,
        "Invoices must be reciprocal counter-parties"
    );
    assert!(!inv1.settled && !inv2.settled, "Invoices already settled");

    let net_cancel = std::cmp::min(inv1.remaining_balance.value, inv2.remaining_balance.value);
    inv1.remaining_balance = inv1.remaining_balance - net_cancel.into();
    inv2.remaining_balance = inv2.remaining_balance - net_cancel.into();

    if inv1.remaining_balance.value == 0 {
        inv1.settled = true;
    }
    if inv2.remaining_balance.value == 0 {
        inv2.settled = true;
    }
    net_cancel
}

pub fn validate_bridge_spread_and_cap(fx_spread_bps: u32, max_per_tx_usdc_cents: u64) {
    assert!(
        fx_spread_bps <= MAX_BRIDGE_FX_SPREAD_BPS,
        "fx_spread_bps {fx_spread_bps} exceeds maximum corridor spread cap ({MAX_BRIDGE_FX_SPREAD_BPS} bps)"
    );
    assert!(
        max_per_tx_usdc_cents > 0,
        "max_per_tx_usdc_cents must be strictly positive"
    );
}

#[allow(clippy::too_many_arguments)]
pub fn validate_bridge_desk_registration(
    corridor_jurisdiction: &str,
    desk_label: &str,
    license_registry_hash: &Checksum256,
    evm_safe_address: &str,
    btc_taproot_descriptor: &str,
    solana_squads_pda: &str,
    fx_spread_bps: u32,
    max_per_tx_usdc_cents: u64,
) {
    muabase_core::validate_iso_country_code(
        corridor_jurisdiction,
        "corridor_jurisdiction",
    )
    .unwrap_or_else(|e| panic!("{e}"));
    assert!(
        !desk_label.trim().is_empty() && desk_label.len() <= 96,
        "desk_label must be between 1 and 96 characters"
    );
    muabase_core::validate_non_zero_digest(
        &license_registry_hash.0,
        "license_registry_hash",
    )
    .unwrap_or_else(|e| panic!("{e}"));
    let has_non_custodial_vault = !evm_safe_address.trim().is_empty()
        || !btc_taproot_descriptor.trim().is_empty()
        || !solana_squads_pda.trim().is_empty();
    assert!(
        has_non_custodial_vault,
        "Non-Custodial Safe Harbor Violation: BridgeLiquidityDesk must publish at least one client-verifiable Safe, Taproot, or Squads multisig settlement address"
    );
    validate_bridge_spread_and_cap(fx_spread_bps, max_per_tx_usdc_cents);
}
