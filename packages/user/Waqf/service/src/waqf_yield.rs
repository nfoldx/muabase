//! Off-chain *Waqf* brokerage/Sukuk yield attestation & *shurut*-capped period tranche releases.
//!
//! Enforces strict integer conservation (`gross_yield == net_yield + custody_expenses`),
//! immutable `principal_lock` (`corpus_principal` never mutated), anti-inflation per-period
//! yield bounds, cumulative periodic *shurut* tranche caps, opt-in auditor co-attestation,
//! unanimous-board statement restatements, and `veritrie.state_proof.v1` receipt leaves.

use muabase_core::{
    record_active_member_approval, validate_non_zero_digest, validate_witness_credentials,
    JournalEntry, BPS_DENOMINATOR,
};
use serde::{Deserialize, Serialize};

pub const WAQF_YIELD_RECEIPT_PREFIX: &str = "receipt/waqf/yield";
pub const WAQF_TRANCHE_RECEIPT_PREFIX: &str = "receipt/waqf/tranche";
pub const DEFAULT_AUDITOR_BADGE_DOMAIN: &str = "cpa-auditor";

/// Companion *shurut* budget policy for an endowment (preserves existing `Endowment` layout).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PeriodPolicy {
    pub endowment_id: u64,
    /// Periodic *shurut* spending ceiling in bps of locked `corpus_principal` (1..=10000).
    pub period_cap_bps: u16,
    /// Per-period anti-inflation yield ceiling in bps of locked `corpus_principal` (1..=10000).
    pub max_period_yield_bps: u16,
    /// Category under `endowment.allowed_categories` funded by released period tranches.
    pub tranche_category: String,
    /// Destination recipient/sink account (for example a grant pool, treasury, or charity sink).
    pub tranche_sink_account: String,
    /// Accredited auditor `domain_badge` required when `allow_auditor_co_attest` is enabled.
    pub auditor_badge_domain: String,
    /// Opt-in: allows 1 board member + 1 accredited Auditor witness to finalize yield attestations.
    pub allow_auditor_co_attest: bool,
    /// Opt-in: allows auditor-attested yield to auto-release the period tranche;
    /// when `false`, auditor attestation credits `yield_balance` while board quorum still releases spend.
    pub auto_release_on_auditor_attest: bool,
    pub intent_hash: [u8; 32],
    pub locked: bool,
}

/// Snapshot of immutable endowment fields needed to evaluate pure yield/tranche transitions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EndowmentContext {
    pub endowment_id: u64,
    pub corpus_principal: u64,
    pub yield_balance: u64,
    pub total_disbursed: u64,
    pub allowed_categories: Vec<String>,
    pub board_members: Vec<String>,
    pub quorum_threshold: u32,
    pub principal_locked: bool,
}

/// Off-chain brokerage/Sukuk yield statement attestation awaiting board or auditor quorum.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct YieldAttestationState {
    pub attestation_id: u64,
    pub endowment_id: u64,
    pub period_id: String,
    pub revision: u32,
    pub supersedes_attestation_id: Option<u64>,
    pub statement_hash: [u8; 32],
    pub gross_yield: u64,
    pub custody_expenses: u64,
    pub net_yield: u64,
    pub proposer: String,
    pub approvals: Vec<String>,
    pub auditor_witness: Option<String>,
    pub auto_release_tranche: bool,
    pub finalized: bool,
    pub tranche_released: u64,
    pub yield_receipt_hash: Option<[u8; 32]>,
    pub tranche_receipt_hash: Option<[u8; 32]>,
}

/// Per-period cumulative budget ledger preventing split-draw bypass of periodic *shurut* caps.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PeriodLedger {
    pub endowment_id: u64,
    pub period_id: String,
    pub period_cap_amount: u64,
    pub yield_attested: u64,
    pub tranche_released: u64,
}

impl PeriodLedger {
    pub fn new(endowment_id: u64, period_id: impl Into<String>, period_cap_amount: u64) -> Self {
        Self {
            endowment_id,
            period_id: period_id.into(),
            period_cap_amount,
            yield_attested: 0,
            tranche_released: 0,
        }
    }

    pub fn remaining_cap(&self) -> u64 {
        self.period_cap_amount
            .saturating_sub(self.tranche_released)
    }
}

/// Computes `floor(corpus_principal * bps / 10_000)` in `u128` without overflow.
pub fn compute_shurut_bps_cap(corpus_principal: u64, bps: u16) -> Result<u64, String> {
    if corpus_principal == 0 {
        return Err("corpus_principal must be positive".into());
    }
    if bps == 0 || u128::from(bps) > BPS_DENOMINATOR {
        return Err(format!("bps ({bps}) must be within 1..={BPS_DENOMINATOR}"));
    }
    let cap = (u128::from(corpus_principal) * u128::from(bps)) / BPS_DENOMINATOR;
    u64::try_from(cap).map_err(|_| "shurut cap overflow".into())
}

#[allow(clippy::too_many_arguments)]
pub fn configure_period_policy(
    endowment: &EndowmentContext,
    period_cap_bps: u16,
    max_period_yield_bps: u16,
    tranche_category: impl Into<String>,
    tranche_sink_account: impl Into<String>,
    auditor_badge_domain: Option<String>,
    allow_auditor_co_attest: bool,
    auto_release_on_auditor_attest: bool,
    intent_hash: [u8; 32],
) -> Result<PeriodPolicy, String> {
    if !endowment.principal_locked {
        return Err("Waqf Corpus Lock Violation: principal_lock must be active".into());
    }
    validate_non_zero_digest(&intent_hash, "intent_hash")?;
    compute_shurut_bps_cap(endowment.corpus_principal, period_cap_bps)?;
    compute_shurut_bps_cap(endowment.corpus_principal, max_period_yield_bps)?;

    let tranche_category = tranche_category.into().trim().to_string();
    if !endowment
        .allowed_categories
        .iter()
        .any(|c| c == &tranche_category)
    {
        return Err(format!(
            "Shurut Violation: tranche_category '{tranche_category}' is not in endowment.allowed_categories"
        ));
    }

    let tranche_sink_account = tranche_sink_account.into().trim().to_string();
    if tranche_sink_account.is_empty() {
        return Err("tranche_sink_account must be non-empty".into());
    }
    if auto_release_on_auditor_attest && !allow_auditor_co_attest {
        return Err("auto_release_on_auditor_attest requires allow_auditor_co_attest == true".into());
    }

    let auditor_badge_domain = match auditor_badge_domain {
        Some(d) if !d.trim().is_empty() => d.trim().to_string(),
        _ => DEFAULT_AUDITOR_BADGE_DOMAIN.to_string(),
    };

    Ok(PeriodPolicy {
        endowment_id: endowment.endowment_id,
        period_cap_bps,
        max_period_yield_bps,
        tranche_category,
        tranche_sink_account,
        auditor_badge_domain,
        allow_auditor_co_attest,
        auto_release_on_auditor_attest,
        intent_hash,
        locked: true,
    })
}

#[allow(clippy::too_many_arguments)]
pub fn propose_yield_attestation(
    attestation_id: u64,
    endowment: &EndowmentContext,
    policy: &PeriodPolicy,
    proposer: impl Into<String>,
    period_id: impl Into<String>,
    statement_hash: [u8; 32],
    gross_yield: u64,
    custody_expenses: u64,
    net_yield: u64,
    auto_release_tranche: bool,
    period_already_attested: bool,
    supersedes_attestation_id: Option<u64>,
    previous_revision: u32,
) -> Result<YieldAttestationState, String> {
    if !endowment.principal_locked {
        return Err("Waqf Corpus Lock Violation: principal_lock must be active".into());
    }
    let proposer = proposer.into().trim().to_string();
    if !endowment.board_members.iter().any(|m| m == &proposer) {
        return Err("Only an active board member may propose a yield attestation".into());
    }
    let period_id = period_id.into().trim().to_string();
    if period_id.is_empty() {
        return Err("period_id must be non-empty (e.g. '2026-Q4')".into());
    }
    validate_non_zero_digest(&statement_hash, "statement_hash")?;

    if net_yield == 0 {
        return Err("net_yield must be strictly positive".into());
    }
    let conserved = net_yield
        .checked_add(custody_expenses)
        .ok_or("Yield conservation overflow")?;
    if conserved != gross_yield {
        return Err(format!(
            "Yield Conservation Violation: gross_yield ({gross_yield}) != net_yield ({net_yield}) + custody_expenses ({custody_expenses})"
        ));
    }

    if period_already_attested && supersedes_attestation_id.is_none() {
        return Err(format!(
            "Period Replay Violation: period '{period_id}' already attested; submit a unanimous-board restatement superseding the prior attestation"
        ));
    }

    let max_period_yield =
        compute_shurut_bps_cap(endowment.corpus_principal, policy.max_period_yield_bps)?;
    if net_yield > max_period_yield {
        return Err(format!(
            "Yield Inflation Guard: net_yield ({net_yield}) exceeds max_period_yield ({max_period_yield}) for corpus ({})",
            endowment.corpus_principal
        ));
    }

    let revision = if supersedes_attestation_id.is_some() {
        previous_revision
            .checked_add(1)
            .ok_or("revision overflow")?
    } else {
        1
    };

    Ok(YieldAttestationState {
        attestation_id,
        endowment_id: endowment.endowment_id,
        period_id,
        revision,
        supersedes_attestation_id,
        statement_hash,
        gross_yield,
        custody_expenses,
        net_yield,
        proposer: proposer.clone(),
        approvals: vec![proposer],
        auditor_witness: None,
        auto_release_tranche,
        finalized: false,
        tranche_released: 0,
        yield_receipt_hash: None,
        tranche_receipt_hash: None,
    })
}

fn finalize_yield_credit(
    endowment: &mut EndowmentContext,
    policy: &PeriodPolicy,
    att: &mut YieldAttestationState,
    ledger: &mut PeriodLedger,
    perform_unlock: bool,
) -> Result<(), String> {
    if !endowment.principal_locked {
        return Err("Waqf Corpus Lock Violation: principal_lock must be active".into());
    }
    let locked_corpus_before = endowment.corpus_principal;

    let yield_entry = JournalEntry::transfer(
        att.attestation_id,
        format!("yield:{}", att.period_id),
        format!("offchain:statement:{}", att.period_id),
        format!("waqf:{}:yield", endowment.endowment_id),
        att.net_yield,
        att.statement_hash,
    )?;
    let yield_leaf = yield_entry.receipt_leaf_hash(WAQF_YIELD_RECEIPT_PREFIX)?;

    endowment.yield_balance = endowment
        .yield_balance
        .checked_add(att.net_yield)
        .ok_or("yield_balance overflow")?;
    ledger.yield_attested = ledger
        .yield_attested
        .checked_add(att.net_yield)
        .ok_or("ledger yield_attested overflow")?;
    att.yield_receipt_hash = Some(yield_leaf);
    att.finalized = true;

    if perform_unlock {
        let cap_remaining = ledger.remaining_cap();
        let unlock_amount = endowment.yield_balance.min(cap_remaining);
        if unlock_amount > 0 {
            let tranche_leaf = release_period_tranche(
                endowment,
                policy,
                ledger,
                att.attestation_id,
                unlock_amount,
                att.statement_hash,
            )?;
            att.tranche_released = unlock_amount;
            att.tranche_receipt_hash = Some(tranche_leaf);
        }
    }

    if endowment.corpus_principal != locked_corpus_before {
        return Err("Waqf Corpus Lock Violation: corpus_principal mutated".into());
    }
    Ok(())
}

/// Records an active board member's approval on a `YieldAttestationState`.
/// Standard attestations finalize at `quorum_threshold` (>= 2); restated periods
/// (`supersedes_attestation_id.is_some()`) require unanimous active board approval.
pub fn approve_yield_attestation_board(
    endowment: &mut EndowmentContext,
    policy: &PeriodPolicy,
    att: &mut YieldAttestationState,
    ledger: &mut PeriodLedger,
    approver: &str,
) -> Result<bool, String> {
    if att.finalized {
        return Err("YieldAttestation already finalized".into());
    }
    let required = if att.supersedes_attestation_id.is_some() {
        endowment.board_members.len()
    } else {
        endowment.quorum_threshold as usize
    };
    let quorum_reached = record_active_member_approval(
        &endowment.board_members,
        &mut att.approvals,
        approver.to_string(),
        None,
        required,
    )?;

    if quorum_reached {
        finalize_yield_credit(endowment, policy, att, ledger, att.auto_release_tranche)?;
        Ok(true)
    } else {
        Ok(false)
    }
}

/// Allows an accredited external Auditor witness (`domain_badge == policy.auditor_badge_domain`,
/// active badge in `creds`, not on the endowment board) to co-attest alongside the proposing board
/// member when `policy.allow_auditor_co_attest` is enabled.
///
/// To preserve trustee sovereignty, auto-release into `tranche_sink_account` only triggers when
/// `policy.auto_release_on_auditor_attest` is ALSO explicitly enabled.
#[allow(clippy::too_many_arguments)]
pub fn attest_yield_as_auditor(
    endowment: &mut EndowmentContext,
    policy: &PeriodPolicy,
    att: &mut YieldAttestationState,
    ledger: &mut PeriodLedger,
    auditor_witness: &str,
    domain_badge: &str,
    has_active_badge: bool,
) -> Result<bool, String> {
    if att.finalized {
        return Err("YieldAttestation already finalized".into());
    }
    if !policy.allow_auditor_co_attest {
        return Err("Auditor co-attestation is not enabled on this endowment's shurut policy".into());
    }
    if att.supersedes_attestation_id.is_some() {
        return Err("Restated period amendments require unanimous board approval".into());
    }
    if endowment.board_members.iter().any(|m| m == auditor_witness) || att.proposer == auditor_witness {
        return Err("Auditor witness must be independent of the endowment board and proposer".into());
    }
    validate_witness_credentials(
        Some(&policy.auditor_badge_domain),
        domain_badge,
        has_active_badge,
        true,
    )?;

    att.auditor_witness = Some(auditor_witness.to_string());
    let perform_unlock = att.auto_release_tranche && policy.auto_release_on_auditor_attest;
    finalize_yield_credit(endowment, policy, att, ledger, perform_unlock)?;
    Ok(true)
}

/// Releases a *shurut*-capped period tranche from `yield_balance` into `tranche_sink_account`
/// while strictly enforcing cumulative period cap conservation and `principal_lock`.
pub fn release_period_tranche(
    endowment: &mut EndowmentContext,
    policy: &PeriodPolicy,
    ledger: &mut PeriodLedger,
    entry_id: u64,
    amount: u64,
    evidence_hash: [u8; 32],
) -> Result<[u8; 32], String> {
    if !endowment.principal_locked {
        return Err("Waqf Corpus Lock Violation: principal_lock must be active".into());
    }
    validate_non_zero_digest(&evidence_hash, "evidence_hash")?;
    if amount == 0 {
        return Err("Tranche unlock amount must be strictly positive".into());
    }
    if amount > endowment.yield_balance {
        return Err(format!(
            "Waqf Corpus Lock Violation: tranche ({amount}) exceeds available yield ({}); corpus ({}) is locked",
            endowment.yield_balance, endowment.corpus_principal
        ));
    }
    let remaining = ledger.remaining_cap();
    if amount > remaining {
        return Err(format!(
            "Shurut Period Cap Violation: tranche ({amount}) exceeds remaining period cap ({remaining} of {})",
            ledger.period_cap_amount
        ));
    }

    let entry = JournalEntry::transfer(
        entry_id,
        policy.tranche_category.clone(),
        format!("waqf:{}:yield", endowment.endowment_id),
        format!("tranche-sink:{}:{}", policy.tranche_sink_account, ledger.period_id),
        amount,
        evidence_hash,
    )?;
    let leaf = entry.receipt_leaf_hash(WAQF_TRANCHE_RECEIPT_PREFIX)?;

    endowment.yield_balance -= amount;
    endowment.total_disbursed = endowment
        .total_disbursed
        .checked_add(amount)
        .ok_or("total_disbursed overflow")?;
    ledger.tranche_released = ledger
        .tranche_released
        .checked_add(amount)
        .ok_or("tranche_released overflow")?;

    Ok(leaf)
}

#[cfg(test)]
mod tests {
    use super::*;
    use muabase_core::sha256_bytes;

    #[test]
    fn given_waqf_yield_attestation_when_quorum_or_auditor_approves_then_enforces_conservation_caps_and_principal_lock() {
        let mut endowment = EndowmentContext {
            endowment_id: 1,
            corpus_principal: 10_000_000,
            yield_balance: 0,
            total_disbursed: 0,
            allowed_categories: vec!["bounties".into(), "scholarship".into()],
            board_members: vec!["chair".into(), "treas".into(), "trustee".into()],
            quorum_threshold: 2,
            principal_locked: true,
        };
        let intent = sha256_bytes(b"waqf-period-policy-intent");

        assert!(configure_period_policy(&endowment, 200, 500, "bounties", "evals", None, false, false, [0u8; 32]).is_err());
        assert!(configure_period_policy(&endowment, 200, 500, "luxury", "evals", None, false, false, intent).is_err());
        assert!(configure_period_policy(&endowment, 200, 500, "bounties", "evals", None, false, true, intent).is_err());

        let policy = configure_period_policy(&endowment, 200, 500, "bounties", "evals", None, true, false, intent).unwrap();
        assert_eq!(policy.auditor_badge_domain, DEFAULT_AUDITOR_BADGE_DOMAIN);
        let stmt = sha256_bytes(b"sukuk-statement-2026-Q4");

        assert!(propose_yield_attestation(1, &endowment, &policy, "treas", "2026-Q4", stmt, 300_000, 10_000, 280_000, true, false, None, 0).is_err());
        assert!(propose_yield_attestation(1, &endowment, &policy, "treas", "2026-Q4", stmt, 600_000, 0, 600_000, true, false, None, 0).is_err());
        assert!(propose_yield_attestation(1, &endowment, &policy, "treas", "2026-Q4", stmt, 300_000, 20_000, 280_000, true, true, None, 1).is_err());

        let mut att1 = propose_yield_attestation(1, &endowment, &policy, "treas", "2026-Q4", stmt, 300_000, 20_000, 280_000, true, false, None, 0).unwrap();
        let cap_q4 = compute_shurut_bps_cap(endowment.corpus_principal, policy.period_cap_bps).unwrap();
        assert_eq!(cap_q4, 200_000);
        let mut ledger_q4 = PeriodLedger::new(1, "2026-Q4", cap_q4);

        assert!(approve_yield_attestation_board(&mut endowment, &policy, &mut att1, &mut ledger_q4, "treas").is_err());
        assert!(approve_yield_attestation_board(&mut endowment, &policy, &mut att1, &mut ledger_q4, "chair").unwrap());
        assert!(att1.finalized);
        assert_eq!(endowment.corpus_principal, 10_000_000);
        assert_eq!(att1.tranche_released, 200_000);
        assert_eq!(endowment.yield_balance, 80_000);
        assert_eq!(ledger_q4.remaining_cap(), 0);
        assert!(att1.yield_receipt_hash.is_some());
        assert!(att1.tranche_receipt_hash.is_some());

        assert!(release_period_tranche(&mut endowment, &policy, &mut ledger_q4, 99, 1_000, stmt).is_err());

        let stmt_q1 = sha256_bytes(b"sukuk-statement-2027-Q1");
        let mut att2 = propose_yield_attestation(2, &endowment, &policy, "treas", "2027-Q1", stmt_q1, 150_000, 0, 150_000, true, false, None, 0).unwrap();
        let mut ledger_q1 = PeriodLedger::new(1, "2027-Q1", cap_q4);

        // Board member, inactive badge, or wrong badge domain must fail
        assert!(attest_yield_as_auditor(&mut endowment, &policy, &mut att2, &mut ledger_q1, "chair", "cpa-auditor", true).is_err());
        assert!(attest_yield_as_auditor(&mut endowment, &policy, &mut att2, &mut ledger_q1, "cpa-firm", "cpa-auditor", false).is_err());
        assert!(attest_yield_as_auditor(&mut endowment, &policy, &mut att2, &mut ledger_q1, "cpa-firm", "other-badge", true).is_err());
        assert!(attest_yield_as_auditor(&mut endowment, &policy, &mut att2, &mut ledger_q1, "cpa-firm", "cpa-auditor", true).unwrap());
        assert!(att2.finalized);
        assert_eq!(att2.tranche_released, 0);
        assert_eq!(endowment.yield_balance, 230_000);

        let stmt_restated = sha256_bytes(b"sukuk-statement-2026-Q4-amended");
        let mut att3 = propose_yield_attestation(3, &endowment, &policy, "treas", "2026-Q4", stmt_restated, 10_000, 0, 10_000, false, true, Some(1), 1).unwrap();
        assert_eq!(att3.revision, 2);
        assert!(!approve_yield_attestation_board(&mut endowment, &policy, &mut att3, &mut ledger_q4, "chair").unwrap());
        assert!(approve_yield_attestation_board(&mut endowment, &policy, &mut att3, &mut ledger_q4, "trustee").unwrap());
        assert_eq!(endowment.corpus_principal, 10_000_000);
    }
}

