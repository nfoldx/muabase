//! Pure non-custodial commercial/corridor split math, payload builders, and compliance receipts.

use crate::tables::tables::{CorridorReceipt, CorridorSplitMode, ZakatRemittanceIntent};
use muabase_core::{
    compute_commercial_split, compute_governed_commercial_split, validate_iso_country_code,
    validate_non_zero_digest, JournalEntry, CANONICAL_CHARITY_SINK, CANONICAL_PLATFORM_ACCOUNT,
    CANONICAL_RISK_POOL_ACCOUNT, DEFAULT_RISK_POOL_FEE_BPS, DEFAULT_SAAS_FEE_BPS,
    MAX_GOVERNED_SAAS_FEE_BPS,
};
use psibase::{AccountNumber, Checksum256};

pub const RECEIPT_KEY_PREFIX: &str = "receipt/corridor";
pub const SETTLEMENT_TRACK_CUSTODIAL_ATOMIC: &str = "CUSTODIAL_ATOMIC";
pub const SETTLEMENT_TRACK_EXTERNAL_ATTESTED: &str = "EXTERNAL_ATTESTED";

pub fn validate_settlement_track(settlement_track: &str) -> String {
    let trimmed = settlement_track.trim();
    assert!(
        trimmed == SETTLEMENT_TRACK_CUSTODIAL_ATOMIC
            || trimmed == SETTLEMENT_TRACK_EXTERNAL_ATTESTED,
        "settlement_track must be '{SETTLEMENT_TRACK_CUSTODIAL_ATOMIC}' or '{SETTLEMENT_TRACK_EXTERNAL_ATTESTED}', got '{trimmed}'"
    );
    trimmed.to_string()
}

pub fn custody_posture_for_track(settlement_track: &str) -> &'static str {
    if settlement_track == SETTLEMENT_TRACK_CUSTODIAL_ATOMIC {
        "amanah_full_reserve_custody"
    } else {
        "non_custodial_external_attested"
    }
}

pub fn validate_intent_hash(intent_hash: &Checksum256) {
    validate_non_zero_digest(&intent_hash.0, "intent_hash").unwrap_or_else(|e| panic!("{e}"));
}

pub fn validate_settlement_caller(
    sender: AccountNumber,
    payer: AccountNumber,
    settlement_proof_hash: &Checksum256,
    already_settled: bool,
) {
    assert!(!already_settled, "Intent has already been settled");
    assert!(
        sender.value != 0,
        "Settlement co-attestor must be non-empty"
    );
    assert_ne!(
        sender, payer,
        "Payer cannot self-confirm external settlement without independent co-attestor"
    );
    validate_non_zero_digest(&settlement_proof_hash.0, "settlement_proof_hash")
        .unwrap_or_else(|e| panic!("{e}"));
}

pub fn validate_rail_type(rail_type: &str) {
    assert!(
        !rail_type.trim().is_empty(),
        "rail_type must be non-empty"
    );
}

pub fn compute_governed_split_amounts(
    gross_amount_cents: u64,
    saas_fee_bps: u16,
    risk_pool_fee_bps: u16,
) -> (u64, u64, u64) {
    let split = compute_governed_commercial_split(
        gross_amount_cents,
        saas_fee_bps,
        risk_pool_fee_bps,
        0,
        MAX_GOVERNED_SAAS_FEE_BPS,
    )
    .unwrap_or_else(|e| panic!("{e}"));
    (split.net_owner_amount, split.risk_pool_amount, split.saas_amount)
}

pub fn compute_split_amounts(gross_amount_cents: u64) -> (u64, u64, u64) {
    let split = compute_commercial_split(
        gross_amount_cents,
        DEFAULT_SAAS_FEE_BPS,
        DEFAULT_RISK_POOL_FEE_BPS,
        0,
    )
    .unwrap_or_else(|e| panic!("{e}"));
    (split.net_owner_amount, split.risk_pool_amount, split.saas_amount)
}

#[allow(clippy::too_many_arguments)]
pub fn build_commercial_split_payload(
    lease_id: u64,
    rail_type: &str,
    settlement_track: &str,
    intent_hash: &Checksum256,
    gross_amount_cents: u64,
    lender_account: AccountNumber,
    stripe_acct: &str,
    lender_amount_cents: u64,
    risk_pool_amount_cents: u64,
    saas_amount_cents: u64,
) -> String {
    match rail_type {
        "stripe_connect" => serde_json::json!({
            "payment_method_types": ["card", "apple_pay", "google_pay"],
            "settlement_track": settlement_track,
            "intent_hash": intent_hash.to_string(),
            "amount": gross_amount_cents,
            "currency": "usd",
            "transfer_data": {
                "destination": stripe_acct,
                "amount": lender_amount_cents
            },
            "application_fee_amount": saas_amount_cents + risk_pool_amount_cents,
            "metadata": {
                "lease_id": lease_id,
                "risk_pool_allocation_cents": risk_pool_amount_cents,
                "protocol_saas_cents": saas_amount_cents
            }
        })
        .to_string(),
        "bitcoin_taproot" => serde_json::json!({
            "psbt_type": "miniscript_p2tr_3_of_5",
            "settlement_track": settlement_track,
            "intent_hash": intent_hash.to_string(),
            "total_sats": gross_amount_cents,
            "outputs": [
                { "recipient": "lender_p2tr", "amount_sats": lender_amount_cents },
                { "recipient": "risk_pool_p2tr", "amount_sats": risk_pool_amount_cents },
                { "recipient": "saas_host_p2tr", "amount_sats": saas_amount_cents }
            ]
        })
        .to_string(),
        "evm_safe" => serde_json::json!({
            "safe_multisend": true,
            "settlement_track": settlement_track,
            "intent_hash": intent_hash.to_string(),
            "token": "USDC_OR_PAXG",
            "transfers": [
                { "to": lender_account.to_string(), "amount": lender_amount_cents },
                { "to": CANONICAL_RISK_POOL_ACCOUNT, "amount": risk_pool_amount_cents },
                { "to": CANONICAL_PLATFORM_ACCOUNT, "amount": saas_amount_cents }
            ]
        })
        .to_string(),
        _ => serde_json::json!({
            "standard": "generic_non_custodial_split",
            "settlement_track": settlement_track,
            "intent_hash": intent_hash.to_string(),
            "gross": gross_amount_cents,
            "splits": {
                "lender": lender_amount_cents,
                "risk_pool": risk_pool_amount_cents,
                "saas": saas_amount_cents
            }
        })
        .to_string(),
    }
}

/// Validates and resolves `infra_ops_vault`:
/// When `sadaqah_tip_amount > 0`, forbids silent fallback to `"charity"` / `None`.
pub fn resolve_infra_ops_vault(
    sadaqah_tip_amount: u64,
    infra_ops_vault: Option<&str>,
) -> Option<String> {
    let cleaned = infra_ops_vault
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    if sadaqah_tip_amount > 0 {
        let vault = cleaned.expect(
            "Explicit infra_ops_vault is required when sadaqah_tip_amount > 0 (silent fallback to 'charity' forbidden)",
        );
        assert!(
            !vault.eq_ignore_ascii_case(CANONICAL_CHARITY_SINK),
            "infra_ops_vault must be distinct from '{CANONICAL_CHARITY_SINK}' when sadaqah_tip_amount > 0"
        );
        Some(vault)
    } else {
        cleaned
    }
}

/// Computes and validates corridor routing splits.
/// Panics if `mode == CorridorSplitMode::ZAKAT_TAMLIK_100` and `protocol_fee_deduction > 0`.
pub fn compute_corridor_split(
    mode: CorridorSplitMode,
    zakat_principal_amount: u64,
    sadaqah_tip_amount: u64,
    protocol_fee_deduction: u64,
) -> (u64, u64, u64) {
    assert!(
        zakat_principal_amount > 0,
        "Principal amount must be strictly positive"
    );

    match mode {
        CorridorSplitMode::ZAKAT_TAMLIK_100 => {
            assert!(
                protocol_fee_deduction == 0,
                "Tamlik Violation: ZAKAT_TAMLIK_100 strictly forbids deducting any protocol fee, gas, or FX spread ({protocol_fee_deduction}) from zakatPrincipalAmount ({zakat_principal_amount})"
            );
            (zakat_principal_amount, sadaqah_tip_amount, 0)
        }
        CorridorSplitMode::COMMERCIAL_93_4_3 => {
            let (owner_93, risk_pool_4, saas_3) = compute_split_amounts(zakat_principal_amount);
            let total_protocol_fee = risk_pool_4 + saas_3;
            (owner_93, sadaqah_tip_amount, total_protocol_fee)
        }
    }
}

pub fn validate_zakat_remittance_split(
    mode: CorridorSplitMode,
    corridor_jurisdiction: &str,
    recipient_bridge_vault: &str,
    zakat_principal_amount: u64,
    sadaqah_tip_amount: u64,
    protocol_fee_deduction: u64,
    recipient_commitment_hash: &Checksum256,
) -> (u64, u64, u64) {
    validate_non_zero_digest(&recipient_commitment_hash.0, "recipient_commitment_hash")
        .unwrap_or_else(|e| panic!("{e}"));
    validate_iso_country_code(corridor_jurisdiction, "corridor_jurisdiction")
        .unwrap_or_else(|e| panic!("{e}"));
    assert!(
        !recipient_bridge_vault.trim().is_empty(),
        "recipient_bridge_vault must be a non-empty non-custodial vault or licensed bridge settlement address"
    );

    compute_corridor_split(
        mode,
        zakat_principal_amount,
        sadaqah_tip_amount,
        protocol_fee_deduction,
    )
}

pub fn validate_remittance_confirmation(
    mode: CorridorSplitMode,
    protocol_fee_deducted: u64,
    recipient_amount: u64,
    zakat_principal_amount: u64,
    quorum_ok: bool,
    qabd_confirmed: bool,
) {
    assert!(
        quorum_ok,
        "Remittance settlement confirmation blocked: witness quorum not satisfied"
    );
    if mode == CorridorSplitMode::ZAKAT_TAMLIK_100 {
        assert!(
            protocol_fee_deducted == 0 && recipient_amount == zakat_principal_amount,
            "Tamlik Violation: ZAKAT_TAMLIK_100 intent cannot settle with fee deduction"
        );
        assert!(
            qabd_confirmed,
            "Tamlik Qabd Violation: beneficiary possession (qabd) not yet confirmed in staged-tx"
        );
    }
}

#[allow(clippy::too_many_arguments)]
pub fn build_remittance_multisig_payload(
    mode: CorridorSplitMode,
    rail_type: &str,
    settlement_track: &str,
    intent_hash: &Checksum256,
    corridor_jurisdiction: &str,
    recipient_bridge_vault: &str,
    infra_ops_vault: Option<&str>,
    recipient_amount: u64,
    sadaqah_tip_amount: u64,
    protocol_fee_deducted: u64,
    attestation_id: u64,
    recipient_commitment_hash: &Checksum256,
) -> String {
    let resolved_ops = resolve_infra_ops_vault(sadaqah_tip_amount, infra_ops_vault);
    let total_debited = recipient_amount
        .checked_add(sadaqah_tip_amount)
        .and_then(|v| v.checked_add(protocol_fee_deducted))
        .expect("Remittance total_debited overflow");

    let mut transfers = vec![serde_json::json!({
        "leg": "zakat_tamlik_principal",
        "to": recipient_bridge_vault,
        "amount": recipient_amount,
        "fee_deducted": protocol_fee_deducted
    })];

    if sadaqah_tip_amount > 0 {
        let vault = resolved_ops.expect("Explicit infra_ops_vault required when sadaqah_tip_amount > 0");
        transfers.push(serde_json::json!({
            "leg": "sadaqah_infra_tip",
            "to": vault,
            "amount": sadaqah_tip_amount
        }));
    }

    serde_json::json!({
        "custody": custody_posture_for_track(settlement_track),
        "mode": mode.as_str(),
        "rail_type": rail_type,
        "settlement_track": settlement_track,
        "intent_hash": intent_hash.to_string(),
        "corridor_jurisdiction": corridor_jurisdiction,
        "attestation_id": attestation_id,
        "recipient_commitment_hash": recipient_commitment_hash.to_string(),
        "total_debited": total_debited,
        "transfers": transfers
    })
    .to_string()
}

pub fn build_corridor_receipt(
    intent: &ZakatRemittanceIntent,
    external_tx_ref: &str,
    settlement_proof_hash: &Checksum256,
) -> CorridorReceipt {
    validate_non_zero_digest(&settlement_proof_hash.0, "settlement_proof_hash")
        .unwrap_or_else(|e| panic!("{e}"));
    let ops_vault = resolve_infra_ops_vault(
        intent.sadaqah_tip_amount,
        intent.infra_ops_vault.as_deref(),
    );
    let ops_account = ops_vault
        .map(|v| format!("ops:{v}"))
        .unwrap_or_else(|| "ops:none".to_string());
    let entry = JournalEntry::fan_out(
        intent.intent_id,
        format!("corridor:{}", intent.corridor_jurisdiction),
        format!("donor:{}", intent.donor),
        &[
            (
                format!("bridge:{}", intent.recipient_bridge_vault),
                intent.recipient_amount,
            ),
            (ops_account, intent.sadaqah_tip_amount),
            ("protocol:fee".to_string(), intent.protocol_fee_deducted),
        ],
        intent.recipient_commitment_hash.0,
    )
    .expect("Double-entry corridor conservation violated");

    let leaf = entry
        .receipt_leaf_hash(RECEIPT_KEY_PREFIX)
        .expect("Double-entry corridor receipt digest failed");

    CorridorReceipt {
        intent_id: intent.intent_id,
        attestation_id: intent.attestation_id,
        corridor_jurisdiction: intent.corridor_jurisdiction.clone(),
        recipient_amount: intent.recipient_amount,
        sadaqah_tip_amount: intent.sadaqah_tip_amount,
        protocol_fee_deducted: intent.protocol_fee_deducted,
        recipient_commitment_hash: intent.recipient_commitment_hash.clone(),
        external_tx_ref: external_tx_ref.to_string(),
        settlement_proof_hash: settlement_proof_hash.clone(),
        receipt_leaf_hash: Checksum256::from(leaf),
    }
}

pub const BOUNTY_RECEIPT_KEY_PREFIX: &str = "receipt/bounty";

#[allow(clippy::too_many_arguments)]
pub fn build_bounty_payout_payload(
    attestation_id: u64,
    namespace: AccountNumber,
    bounty_id: u64,
    rail_type: &str,
    settlement_track: &str,
    intent_hash: &Checksum256,
    recipient_vault: &str,
    payout_amount_cents: u64,
    deliverable_digest: &Checksum256,
) -> String {
    serde_json::json!({
        "custody": custody_posture_for_track(settlement_track),
        "kind": "bounty_deliverable_payout",
        "attestation_id": attestation_id,
        "namespace": namespace.to_string(),
        "bounty_id": bounty_id,
        "rail_type": rail_type,
        "settlement_track": settlement_track,
        "intent_hash": intent_hash.to_string(),
        "recipient_vault": recipient_vault,
        "payout_amount_cents": payout_amount_cents,
        "protocol_fee_deducted": 0,
        "deliverable_digest": deliverable_digest.to_string()
    })
    .to_string()
}

pub fn compute_bounty_receipt_leaf(
    intent_id: u64,
    namespace: AccountNumber,
    payer: AccountNumber,
    recipient_vault: &str,
    payout_amount_cents: u64,
    deliverable_digest: &Checksum256,
) -> Checksum256 {
    let entry = JournalEntry::transfer(
        intent_id,
        format!("bounty:{namespace}"),
        format!("payer:{payer}"),
        format!("vault:{recipient_vault}"),
        payout_amount_cents,
        deliverable_digest.0,
    )
    .expect("Double-entry bounty payout conservation violated");
    let leaf = entry
        .receipt_leaf_hash(BOUNTY_RECEIPT_KEY_PREFIX)
        .expect("Bounty receipt digest failed");
    Checksum256::from(leaf)
}
