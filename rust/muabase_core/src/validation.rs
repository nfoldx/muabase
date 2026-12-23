//! Shared non-leaky domain validation guards and conservation-preserving split arithmetic.

use crate::codec::from_hex_fixed;
use serde::{Deserialize, Serialize};

/// Basis points denominator (`10_000` bps = 100.00%).
pub const BPS_DENOMINATOR: u128 = 10_000;

/// Minimum tangible physical asset backing floor (`5_100` bps = 51.00%, Bay' al-Dayn guard).
pub const MIN_TANGIBLE_RATIO_BPS: u16 = 5_100;

/// Default SaaS operator fee in commercial 93/4/3 splits (`300` bps = 3.00%).
pub const DEFAULT_SAAS_FEE_BPS: u16 = 300;

/// Governed maximum SaaS operator fee ceiling (`500` bps = 5.00%) preventing extractive take-rates.
pub const MAX_GOVERNED_SAAS_FEE_BPS: u16 = 500;

/// Default mutual risk pool contribution in commercial 93/4/3 splits (`400` bps = 4.00%).
pub const DEFAULT_RISK_POOL_FEE_BPS: u16 = 400;

/// Canonical default charity sink account name.
pub const CANONICAL_CHARITY_SINK: &str = "charity";

/// Canonical SaaS operator account name.
pub const CANONICAL_PLATFORM_ACCOUNT: &str = "platform";

/// Canonical mutual risk pool service account name.
pub const CANONICAL_RISK_POOL_ACCOUNT: &str = "riskpool";

/// Rejects uninitialized all-zero 32-byte SHA-256 digests (zero-PII commitment guard).
pub fn validate_non_zero_digest(digest: &[u8; 32], field_name: &str) -> Result<(), String> {
    if *digest == [0u8; 32] {
        return Err(format!(
            "PII Guard Violation: {field_name} must be a non-zero 32-byte SHA-256 digest"
        ));
    }
    Ok(())
}

/// Ensures a non-zero custodian account is configured whenever `custodian_fee_bps > 0`.
pub fn validate_custodian_fee(
    custodian_fee_bps: u16,
    custodian_account_raw: u64,
) -> Result<(), &'static str> {
    if custodian_fee_bps > 0 && custodian_account_raw == 0 {
        return Err("custodian_account must be set when custodian_fee_bps > 0");
    }
    Ok(())
}

/// Computes an overflow-safe monotonically increasing sequence ID (`current + 1`).
pub fn next_seq_id(current: u64) -> Result<u64, &'static str> {
    current.checked_add(1).ok_or("Sequence ID overflow")
}

/// Parses an optional `0x`/`0X`-prefixed 32-byte SHA-256 hex string and rejects all-zero digests.
pub fn parse_non_zero_digest_hex(hex: &str, field_name: &str) -> Result<[u8; 32], String> {
    let digest = from_hex_fixed::<32>(hex, field_name).map_err(|_| {
        format!(
            "PII Guard Violation: {field_name} must be a 32-byte (64-hex-char) SHA-256 digest"
        )
    })?;
    validate_non_zero_digest(&digest, field_name)?;
    Ok(digest)
}

/// Enforces uppercase ISO-3166-1 alpha-2 bridge jurisdiction codes (e.g., `"TR"`, `"AE"`, `"UA"`).
pub fn validate_iso_country_code(code: &str, field_name: &str) -> Result<(), String> {
    if code.len() != 2 || !code.bytes().all(|b| b.is_ascii_uppercase()) {
        return Err(format!(
            "PII & Compliance Violation: {field_name} '{code}' must be a 2-letter uppercase ISO-3166-1 alpha-2 code (e.g., TR, AE, UA, UZ)"
        ));
    }
    Ok(())
}

/// Conservation-preserving commercial split breakdown (rounding remainder accrues to `net_owner_amount`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct CommercialSplit {
    pub net_owner_amount: u64,
    pub risk_pool_amount: u64,
    pub saas_amount: u64,
    pub custodian_amount: u64,
}

/// Computes an overflow-safe `u128` multi-party commercial split (e.g. 93% owner / 4% risk pool / 3% SaaS).
/// Any integer division truncation remainder accrues to `net_owner_amount`, guaranteeing exact conservation.
pub fn compute_commercial_split(
    gross_amount: u64,
    saas_bps: u16,
    risk_pool_bps: u16,
    custodian_bps: u16,
) -> Result<CommercialSplit, String> {
    if gross_amount == 0 {
        return Err("Gross amount must be positive".into());
    }
    let total_fee_bps = saas_bps as u128 + risk_pool_bps as u128 + custodian_bps as u128;
    if total_fee_bps >= BPS_DENOMINATOR {
        return Err(format!(
            "Total fee basis points ({total_fee_bps}) must be strictly less than {BPS_DENOMINATOR}"
        ));
    }
    let gross = gross_amount as u128;
    let saas_amount = (gross * saas_bps as u128 / BPS_DENOMINATOR) as u64;
    let risk_pool_amount = (gross * risk_pool_bps as u128 / BPS_DENOMINATOR) as u64;
    let custodian_amount = (gross * custodian_bps as u128 / BPS_DENOMINATOR) as u64;
    let total_deductions = saas_amount
        .checked_add(risk_pool_amount)
        .and_then(|v| v.checked_add(custodian_amount))
        .ok_or_else(|| "Commercial split deduction overflow".to_string())?;
    let net_owner_amount = gross_amount
        .checked_sub(total_deductions)
        .ok_or_else(|| "Commercial split deductions exceed gross amount".to_string())?;

    Ok(CommercialSplit {
        net_owner_amount,
        risk_pool_amount,
        saas_amount,
        custodian_amount,
    })
}

/// Computes a caller-consented commercial split bounded by a governed SaaS fee ceiling (`max_saas_bps`).
pub fn compute_governed_commercial_split(
    gross_amount: u64,
    saas_bps: u16,
    risk_pool_bps: u16,
    custodian_bps: u16,
    max_saas_bps: u16,
) -> Result<CommercialSplit, String> {
    if saas_bps > max_saas_bps {
        return Err(format!(
            "Commercial Fee Ceiling Violation: saas_bps ({saas_bps}) exceeds governed maximum ({max_saas_bps} bps)"
        ));
    }
    compute_commercial_split(gross_amount, saas_bps, risk_pool_bps, custodian_bps)
}

/// Deterministic integer fixed-point exponential half-life vesting (zero `f64`).
/// Computes `principal - floor(principal * 2^(-delta_sec / half_life_sec))` using `u128`
/// bit-shifts for whole half-lives and an 8-term `u128` Taylor approximation for `exp(-rem * ln2 / hl)`.
pub fn compute_fixed_point_vested(
    principal: u64,
    delta_sec: u64,
    half_life_sec: u32,
) -> Result<u64, String> {
    if half_life_sec == 0 {
        return Err("half_life_sec must be greater than 0".into());
    }
    if principal == 0 || delta_sec == 0 {
        return Ok(0);
    }

    let hl = u64::from(half_life_sec);
    let whole = delta_sec / hl;
    if whole >= 64 {
        return Ok(principal);
    }

    let rem = delta_sec % hl;
    if rem == 0 {
        let still_vesting = principal >> whole;
        return Ok(principal.saturating_sub(still_vesting));
    }

    const SCALE: u128 = 1_000_000_000_000;
    const LN2_SCALED: u128 = 693_147_180_560; // ln(2) * 1e12

    let u = (u128::from(rem) * LN2_SCALED) / u128::from(hl);
    let t1 = u;
    let t2 = (t1 * u) / (2 * SCALE);
    let t3 = (t2 * u) / (3 * SCALE);
    let t4 = (t3 * u) / (4 * SCALE);
    let t5 = (t4 * u) / (5 * SCALE);
    let t6 = (t5 * u) / (6 * SCALE);
    let t7 = (t6 * u) / (7 * SCALE);
    let t8 = (t7 * u) / (8 * SCALE);

    let factor = (SCALE + t2 + t4 + t6 + t8)
        .saturating_sub(t1 + t3 + t5 + t7)
        .min(SCALE);

    let still_vesting = (((u128::from(principal) * factor) / SCALE) >> whole) as u64;
    Ok(principal.saturating_sub(still_vesting.min(principal)))
}
