//! Pure commercial Muamalat escrow & odd-panel (>= 3) Tahkim arbitration state-transition rules.

use crate::tables::tables::{ContractTemplate, MuamalatContract, TahkimDispute};
use crate::tahkim::{TahkimPanel, TahkimRuling, TahkimVote};
use muabase_core::{validate_non_zero_digest, CustodyMode, JournalEntry, ReviewerAttestation};
use psibase::{AccountNumber, Checksum256};

pub const CONTRACT_KIND_ISTISNA: &str = "ISTISNA";
pub const CONTRACT_KIND_MUDARABAH: &str = "MUDARABAH";
pub const SHARIAH_REVIEWER_BADGE: &str = "shariah-reviewer";
pub const MAX_CONTRACT_KIND_LEN: usize = 64;

pub const STATUS_CREATED: &str = "CREATED";
pub const STATUS_FUNDED: &str = "FUNDED";
pub const STATUS_DISPUTED: &str = "DISPUTED";
pub const STATUS_SETTLED: &str = "SETTLED";

pub const RULING_AWARD_CONTRACTOR: &str = "AWARD_CONTRACTOR";
pub const RULING_REFUND_FUNDER: &str = "REFUND_FUNDER";
pub const RULING_SPLIT: &str = "SPLIT";

pub const RECEIPT_PREFIX_MILESTONE: &str = "receipt/escrow";
pub const RECEIPT_PREFIX_TAHKIM: &str = "receipt/tahkim";

/// Bounds milestones per contract so `contract_id * ENTRY_ID_STRIDE + (idx + 1)`
/// can never collide with `TAHKIM_AWARD_ENTRY_OFFSET` or the next contract's entry IDs.
pub const ENTRY_ID_STRIDE: u64 = 1000;
pub const TAHKIM_AWARD_ENTRY_OFFSET: u64 = 999;
pub const MAX_MILESTONES_PER_CONTRACT: usize = (TAHKIM_AWARD_ENTRY_OFFSET - 1) as usize;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EscrowSettlementRail {
    TokensSelfCustody,
    CustodyAmanah { custodian: AccountNumber },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EscrowSettlementTransfer {
    pub rail: EscrowSettlementRail,
    pub token_id: u32,
    pub contract_id: u64,
    pub contractor_recipient: Option<(AccountNumber, u64)>,
    pub funder_refund: Option<(AccountNumber, u64)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TahkimVoteOutcome {
    pub receipt_leaf_hash: Checksum256,
    pub contractor_payout: u64,
    pub funder_refund: u64,
}

/// Validates and returns normalized `contract_kind` (non-empty trimmed ASCII alphanumeric, `_`, or `-`, up to 64 chars).
pub fn validate_contract_kind(contract_kind: &str) -> String {
    let trimmed = contract_kind.trim();
    assert!(
        !trimmed.is_empty() && trimmed.len() <= MAX_CONTRACT_KIND_LEN,
        "contract_kind must be 1..={MAX_CONTRACT_KIND_LEN} non-empty characters"
    );
    assert!(
        trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'),
        "contract_kind may only contain ASCII alphanumeric characters, '_' or '-'"
    );
    trimmed.to_string()
}

pub fn validate_template_registration(
    contract_kind: &str,
    scholar: AccountNumber,
    template_hash: &Checksum256,
    certificate_hash: &Checksum256,
    standard_ref: &str,
    has_reviewer_badge: bool,
) -> String {
    let normalized_kind = validate_contract_kind(contract_kind);
    assert!(
        has_reviewer_badge,
        "Unauthorized template registration: scholar '{}' does not hold active '{SHARIAH_REVIEWER_BADGE}' badge",
        scholar
    );
    let att = ReviewerAttestation {
        reviewer_account: scholar.to_string(),
        template_hash: template_hash.0,
        certificate_hash: certificate_hash.0,
        standard_ref: standard_ref.to_string(),
        revoked: false,
    };
    att.validate_active(&template_hash.0)
        .expect("Invalid scholar template attestation");
    normalized_kind
}

pub fn parse_ruling(
    ruling_kind: &str,
    funder_amount: u64,
    contractor_amount: u64,
) -> TahkimRuling {
    match ruling_kind {
        RULING_AWARD_CONTRACTOR => TahkimRuling::AwardCounterparty,
        RULING_REFUND_FUNDER => TahkimRuling::RefundFunder,
        RULING_SPLIT => TahkimRuling::Split {
            funder_amount,
            counterparty_amount: contractor_amount,
        },
        _ => panic!(
            "ruling_kind must be {RULING_AWARD_CONTRACTOR}, {RULING_REFUND_FUNDER}, or {RULING_SPLIT}"
        ),
    }
}

#[allow(clippy::too_many_arguments)]
pub fn build_validated_contract(
    contract_id: u64,
    tpl: &ContractTemplate,
    expected_template_hash: &Checksum256,
    funder: AccountNumber,
    contractor: AccountNumber,
    arbitrators: Vec<AccountNumber>,
    milestone_amounts: Vec<u64>,
    terms_commitment_hash: Checksum256,
    payment_token_id: u32,
    custody_mode: String,
    custodian: Option<AccountNumber>,
    intent_hash: Checksum256,
) -> MuamalatContract {
    let att = ReviewerAttestation {
        reviewer_account: tpl.scholar_account.to_string(),
        template_hash: tpl.template_hash.0,
        certificate_hash: tpl.certificate_hash.0,
        standard_ref: tpl.standard_ref.clone(),
        revoked: !tpl.active,
    };
    att.validate_active(&expected_template_hash.0)
        .expect("Scholar template attestation verification failed");

    assert!(funder != contractor, "Funder and contractor must be distinct");
    assert!(
        payment_token_id > 0,
        "payment_token_id must be a positive token ID"
    );
    validate_non_zero_digest(&terms_commitment_hash.0, "terms_commitment_hash")
        .unwrap_or_else(|e| panic!("{e}"));
    validate_non_zero_digest(&intent_hash.0, "intent_hash").unwrap_or_else(|e| panic!("{e}"));

    let parsed_custody_mode =
        CustodyMode::parse(&custody_mode).unwrap_or_else(|e| panic!("{e}"));
    match parsed_custody_mode {
        CustodyMode::SelfCustody => {
            if let Some(c) = custodian {
                assert!(c.value != 0, "custodian account cannot be empty when Some");
            }
        }
        CustodyMode::ShuraCoCustody | CustodyMode::WadiahTrust => {
            let cust = custodian.expect(
                "custodian account is required for SHURA_CO_CUSTODY or WADIAH_TRUST escrow",
            );
            assert!(cust.value != 0, "custodian account must be non-empty");
            assert!(
                cust != funder && cust != contractor,
                "custodian must be distinct from funder and contractor"
            );
            assert!(
                !arbitrators.contains(&cust),
                "custodian cannot also sit on the tahkim arbitrator panel"
            );
        }
    }

    let arb_names: Vec<String> = arbitrators.iter().map(|a| a.to_string()).collect();
    let _panel = TahkimPanel::new(arb_names).expect("Invalid tahkim arbitrator panel");
    assert!(
        !arbitrators.contains(&funder) && !arbitrators.contains(&contractor),
        "Arbitrators must be independent of funder and contractor"
    );
    assert!(
        !milestone_amounts.is_empty() && milestone_amounts.iter().all(|&m| m > 0),
        "All milestone_amounts must be strictly positive"
    );
    assert!(
        milestone_amounts.len() <= MAX_MILESTONES_PER_CONTRACT,
        "milestone_amounts cannot exceed {MAX_MILESTONES_PER_CONTRACT} entries per contract"
    );
    let total_escrow = milestone_amounts
        .iter()
        .try_fold(0u64, |acc, &m| acc.checked_add(m))
        .expect("total_escrow overflow");

    MuamalatContract {
        contract_id,
        template_id: tpl.template_id,
        template_hash: tpl.template_hash.clone(),
        contract_kind: tpl.contract_kind.clone(),
        funder,
        contractor,
        arbitrators,
        payment_token_id,
        custody_mode: parsed_custody_mode.as_str().to_string(),
        custodian,
        intent_hash,
        total_escrow,
        released_amount: 0,
        refunded_amount: 0,
        milestone_amounts,
        milestone_evidence_hashes: Vec::new(),
        milestones_released: 0,
        terms_commitment_hash,
        status: STATUS_CREATED.to_string(),
        last_receipt_leaf_hash: None,
    }
}

pub fn plan_escrow_funding_rail(contract: &MuamalatContract) -> EscrowSettlementRail {
    let mode = CustodyMode::parse(&contract.custody_mode).unwrap_or_else(|e| panic!("{e}"));
    match mode {
        CustodyMode::SelfCustody => EscrowSettlementRail::TokensSelfCustody,
        CustodyMode::ShuraCoCustody | CustodyMode::WadiahTrust => {
            let custodian = contract
                .custodian
                .expect("custodian required for non-self-custody escrow");
            assert!(custodian.value != 0, "custodian account must be non-empty");
            EscrowSettlementRail::CustodyAmanah { custodian }
        }
    }
}

pub fn apply_fund_escrow(
    contract: &mut MuamalatContract,
    sender: AccountNumber,
) -> EscrowSettlementRail {
    assert_eq!(sender, contract.funder, "Only funder may fund escrow");
    assert_eq!(
        contract.status, STATUS_CREATED,
        "Contract is not in {STATUS_CREATED} state"
    );
    let rail = plan_escrow_funding_rail(contract);
    contract.status = STATUS_FUNDED.to_string();
    rail
}

pub fn plan_escrow_release_transfers(
    contract: &MuamalatContract,
    contractor_payout: u64,
    funder_refund: u64,
) -> EscrowSettlementTransfer {
    assert!(
        contractor_payout > 0 || funder_refund > 0,
        "Escrow release transfer must have at least one positive leg"
    );
    let rail = plan_escrow_funding_rail(contract);
    EscrowSettlementTransfer {
        rail,
        token_id: contract.payment_token_id,
        contract_id: contract.contract_id,
        contractor_recipient: (contractor_payout > 0)
            .then_some((contract.contractor, contractor_payout)),
        funder_refund: (funder_refund > 0).then_some((contract.funder, funder_refund)),
    }
}

pub fn apply_milestone_release(
    contract: &mut MuamalatContract,
    sender: AccountNumber,
    milestone_evidence_hash: &Checksum256,
) -> Checksum256 {
    assert_eq!(sender, contract.funder, "Only funder may release a milestone");
    assert_eq!(
        contract.status, STATUS_FUNDED,
        "Milestone release blocked: contract status is '{}' (must be {STATUS_FUNDED})",
        contract.status
    );
    validate_non_zero_digest(&milestone_evidence_hash.0, "milestone_evidence_hash")
        .unwrap_or_else(|e| panic!("{e}"));
    let idx = contract.milestones_released as usize;
    assert!(
        idx < contract.milestone_amounts.len(),
        "All milestones already released"
    );
    let amount = contract.milestone_amounts[idx];

    let entry_id = contract
        .contract_id
        .checked_mul(ENTRY_ID_STRIDE)
        .and_then(|base| base.checked_add(idx as u64 + 1))
        .expect("milestone entry_id overflow");
    let entry = JournalEntry::transfer(
        entry_id,
        format!("{}:milestone_{}", contract.contract_kind, idx + 1),
        format!("escrow:{}", contract.contract_id),
        format!("contractor:{}", contract.contractor),
        amount,
        milestone_evidence_hash.0,
    )
    .expect("Milestone double-entry conservation violated");

    let leaf = Checksum256::from(
        entry
            .receipt_leaf_hash(RECEIPT_PREFIX_MILESTONE)
            .expect("Milestone receipt digest failed"),
    );

    contract.released_amount = contract
        .released_amount
        .checked_add(amount)
        .expect("released_amount overflow");
    contract
        .milestone_evidence_hashes
        .push(milestone_evidence_hash.clone());
    contract.milestones_released += 1;
    contract.last_receipt_leaf_hash = Some(leaf.clone());
    if (contract.milestones_released as usize) == contract.milestone_amounts.len() {
        contract.status = STATUS_SETTLED.to_string();
    }
    leaf
}

pub fn apply_raise_dispute(
    contract: &mut MuamalatContract,
    sender: AccountNumber,
    evidence_commitment_hash: Checksum256,
) -> TahkimDispute {
    assert!(
        sender == contract.funder || sender == contract.contractor,
        "Only funder or contractor may raise a dispute"
    );
    assert_eq!(
        contract.status, STATUS_FUNDED,
        "Disputes may only be raised on a {STATUS_FUNDED} contract"
    );
    validate_non_zero_digest(&evidence_commitment_hash.0, "evidence_commitment_hash")
        .unwrap_or_else(|e| panic!("{e}"));
    contract.status = STATUS_DISPUTED.to_string();
    TahkimDispute {
        contract_id: contract.contract_id,
        raised_by: sender,
        evidence_commitment_hash,
        votes_json: vec![],
        resolved: false,
        final_ruling: None,
        award_receipt_leaf_hash: None,
    }
}

pub fn apply_tahkim_vote_outcome(
    contract: &mut MuamalatContract,
    dispute: &mut TahkimDispute,
    arbitrator: AccountNumber,
    ruling: TahkimRuling,
) -> Option<TahkimVoteOutcome> {
    assert_eq!(
        contract.status, STATUS_DISPUTED,
        "Contract is not in {STATUS_DISPUTED} state"
    );
    assert!(!dispute.resolved, "Dispute is already resolved");

    let remaining = contract
        .total_escrow
        .checked_sub(contract.released_amount)
        .expect("released_amount exceeds total_escrow");

    let mut panel = TahkimPanel::new(
        contract
            .arbitrators
            .iter()
            .map(|a| a.to_string())
            .collect(),
    )
    .expect("Corrupt panel");
    for raw in &dispute.votes_json {
        let v: TahkimVote = serde_json::from_str(raw).expect("Corrupt stored TahkimVote");
        panel.votes.push(v);
    }

    let resolved = panel
        .cast_vote(&arbitrator.to_string(), ruling, remaining)
        .expect("Tahkim vote rejected");

    dispute.votes_json = panel
        .votes
        .iter()
        .map(|v| serde_json::to_string(v).unwrap())
        .collect();

    if let Some(final_ruling) = resolved {
        let (funder_back, contractor_pay) = match final_ruling {
            TahkimRuling::AwardCounterparty => (0, remaining),
            TahkimRuling::RefundFunder => (remaining, 0),
            TahkimRuling::Split {
                funder_amount,
                counterparty_amount,
            } => (funder_amount, counterparty_amount),
        };
        assert_eq!(
            funder_back.checked_add(contractor_pay),
            Some(remaining),
            "Tahkim award must conserve remaining escrow"
        );

        let entry_id = contract
            .contract_id
            .checked_mul(ENTRY_ID_STRIDE)
            .and_then(|base| base.checked_add(TAHKIM_AWARD_ENTRY_OFFSET))
            .expect("tahkim award entry_id overflow");
        let entry = JournalEntry::fan_out(
            entry_id,
            "tahkim_award",
            format!("escrow:{}", contract.contract_id),
            &[
                (format!("funder:{}", contract.funder), funder_back),
                (format!("contractor:{}", contract.contractor), contractor_pay),
            ],
            dispute.evidence_commitment_hash.0,
        )
        .expect("Tahkim award conservation violated");

        let leaf = Checksum256::from(
            entry
                .receipt_leaf_hash(RECEIPT_PREFIX_TAHKIM)
                .expect("Tahkim award receipt digest failed"),
        );

        contract.released_amount = contract
            .released_amount
            .checked_add(contractor_pay)
            .expect("released_amount overflow");
        contract.refunded_amount = contract
            .refunded_amount
            .checked_add(funder_back)
            .expect("refunded_amount overflow");
        contract.status = STATUS_SETTLED.to_string();
        contract.last_receipt_leaf_hash = Some(leaf.clone());
        dispute.resolved = true;
        dispute.final_ruling = Some(serde_json::to_string(&final_ruling).unwrap());
        dispute.award_receipt_leaf_hash = Some(leaf.clone());
        Some(TahkimVoteOutcome {
            receipt_leaf_hash: leaf,
            contractor_payout: contractor_pay,
            funder_refund: funder_back,
        })
    } else {
        None
    }
}

pub fn apply_tahkim_vote(
    contract: &mut MuamalatContract,
    dispute: &mut TahkimDispute,
    arbitrator: AccountNumber,
    ruling: TahkimRuling,
) -> Option<Checksum256> {
    apply_tahkim_vote_outcome(contract, dispute, arbitrator, ruling)
        .map(|o| o.receipt_leaf_hash)
}
