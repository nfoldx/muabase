//! Pure *Amanah* custody, compartment anti-commingling, continuous solvency,
//! *Tathir* purification, and 2-of-3 *Shura*/*Mirath* recovery rules.

use crate::tables::tables::{
    AccountBalanceRecord, CompartmentRecord, CustodianRecord, CustodyPolicyRecord,
    EscrowLockRecord, PrudentialSnapshotGql, PurificationLedgerRecord, RecoveryRequestRecord,
    ReserveAttestationRecord,
};
use muabase_core::custody::{
    approve_recovery_request, assert_solvent_for_inflow_or_fee, build_prudential_snapshot,
    build_recovery_request, evaluate_solvency, execute_recovery_request, purify_float_interest,
    validate_compartment_transfer, validate_shura_custody_policy, CompartmentKind,
    CompartmentLedger, RecoveryKind, RecoveryRequest, RecoveryRole, ReserveAttestation,
    ShuraCustodyPolicy, SolvencyStatus,
};
use muabase_core::intent::CustodyMode;
use muabase_core::{validate_non_zero_digest, CANONICAL_CHARITY_SINK};
use psibase::{AccountNumber, Checksum256};

pub const CPA_AUDITOR_BADGE: &str = "cpa-auditor";
pub const DEFAULT_CHARITY_COMP_MAX_AGE_SEC: u64 = 86_400;
pub const PURIFICATION_RECEIPT_PREFIX: &str = "receipt/custody/purification";

pub fn build_custodian_record(
    account: AccountNumber,
    label: String,
    license_registry_hash: Checksum256,
    now_sec: u64,
) -> CustodianRecord {
    let trimmed = label.trim().to_string();
    assert!(!trimmed.is_empty(), "Custodian label must be non-empty");
    validate_non_zero_digest(&license_registry_hash.0, "license_registry_hash")
        .unwrap_or_else(|e| panic!("{e}"));
    CustodianRecord {
        account,
        label: trimmed,
        license_registry_hash,
        active: true,
        registered_at: now_sec,
    }
}

pub fn build_compartment_record(
    custodian_rec: &CustodianRecord,
    custodian: AccountNumber,
    compartment: &str,
    asset_id: u32,
    max_attestation_age_sec: u64,
    already_exists: bool,
) -> CompartmentRecord {
    assert!(
        custodian_rec.active && custodian_rec.account == custodian,
        "Custodian must be active and registered"
    );
    assert!(
        !already_exists,
        "Compartment already opened for this custodian and asset"
    );
    let kind = CompartmentKind::parse(compartment).unwrap_or_else(|e| panic!("{e}"));
    assert!(
        max_attestation_age_sec > 0,
        "max_attestation_age_sec must be > 0"
    );
    CompartmentRecord {
        custodian,
        compartment: kind.as_str().to_string(),
        asset_id,
        total_liabilities: 0,
        max_attestation_age_sec,
        status: SolvencyStatus::Solvent.as_str().to_string(),
        last_verified_reserve: 0,
        last_attested_at: 0,
        last_proof_hash: Checksum256::default(),
    }
}

pub fn compartment_attestation(comp: &CompartmentRecord) -> Option<ReserveAttestation> {
    if comp.last_proof_hash.0 == [0u8; 32] {
        return None;
    }
    let kind = CompartmentKind::parse(&comp.compartment).unwrap_or_else(|e| panic!("{e}"));
    Some(ReserveAttestation {
        custodian: comp.custodian.to_string(),
        compartment: kind,
        asset_id: comp.asset_id,
        auditor: String::new(),
        verified_reserve: comp.last_verified_reserve,
        proof_hash: comp.last_proof_hash.0,
        attested_at: comp.last_attested_at,
        max_age_sec: comp.max_attestation_age_sec,
    })
}

pub fn live_solvency_status(comp: &CompartmentRecord, now_sec: u64) -> SolvencyStatus {
    let att = compartment_attestation(comp);
    evaluate_solvency(comp.total_liabilities, att.as_ref(), now_sec)
}

pub fn apply_deposit(
    comp: &mut CompartmentRecord,
    bal: &mut AccountBalanceRecord,
    amount: u64,
    intent_hash: &Checksum256,
    now_sec: u64,
) {
    assert!(amount > 0, "Deposit amount must be positive");
    validate_non_zero_digest(&intent_hash.0, "intent_hash").unwrap_or_else(|e| panic!("{e}"));
    let _kind = CompartmentKind::parse(&comp.compartment).unwrap_or_else(|e| panic!("{e}"));
    let status = live_solvency_status(comp, now_sec);
    assert_solvent_for_inflow_or_fee(status).unwrap_or_else(|e| panic!("{e}"));

    comp.total_liabilities = comp
        .total_liabilities
        .checked_add(amount)
        .expect("total_liabilities overflow");
    bal.balance = bal
        .balance
        .checked_add(amount)
        .expect("account balance overflow");
    comp.status = live_solvency_status(comp, now_sec).as_str().to_string();
}

pub fn apply_withdraw(
    comp: &mut CompartmentRecord,
    bal: &mut AccountBalanceRecord,
    amount: u64,
    intent_hash: &Checksum256,
    now_sec: u64,
) {
    assert!(amount > 0, "Withdraw amount must be positive");
    validate_non_zero_digest(&intent_hash.0, "intent_hash").unwrap_or_else(|e| panic!("{e}"));
    let kind = CompartmentKind::parse(&comp.compartment).unwrap_or_else(|e| panic!("{e}"));

    if kind == CompartmentKind::WaqfCorpus {
        panic!("Waqf Corpus Lock Violation: WAQF_CORPUS principal cannot be withdrawn");
    }
    if kind == CompartmentKind::EscrowAdl {
        panic!(
            "Escrow Lock Violation: ESCROW_ADL funds can only be released via releaseEscrowBalance"
        );
    }
    if kind == CompartmentKind::OperatorOps {
        let status = live_solvency_status(comp, now_sec);
        assert_solvent_for_inflow_or_fee(status).unwrap_or_else(|e| panic!("{e}"));
    }
    if kind == CompartmentKind::CharitySink {
        let canonical_charity = AccountNumber::from_exact(CANONICAL_CHARITY_SINK)
            .expect("invalid canonical charity sink");
        assert_eq!(
            bal.owner, canonical_charity,
            "Only canonical charity sink account may withdraw from CHARITY_SINK"
        );
    }

    assert!(
        bal.balance >= amount,
        "Insufficient compartment balance for withdrawal"
    );
    assert!(
        comp.total_liabilities >= amount,
        "Compartment liability underflow"
    );
    bal.balance -= amount;
    comp.total_liabilities -= amount;
    comp.status = live_solvency_status(comp, now_sec).as_str().to_string();
}

pub fn apply_compartment_transfer(
    from_comp: &mut CompartmentRecord,
    to_comp: &mut CompartmentRecord,
    from_bal: &mut AccountBalanceRecord,
    to_bal: &mut AccountBalanceRecord,
    amount: u64,
    intent_hash: &Checksum256,
    now_sec: u64,
) {
    assert!(amount > 0, "Transfer amount must be positive");
    validate_non_zero_digest(&intent_hash.0, "intent_hash").unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(
        from_comp.custodian, to_comp.custodian,
        "Cross-custodian compartment transfer is forbidden"
    );
    assert_eq!(
        from_comp.asset_id, to_comp.asset_id,
        "Cross-asset compartment transfer is forbidden"
    );

    let from_kind =
        CompartmentKind::parse(&from_comp.compartment).unwrap_or_else(|e| panic!("{e}"));
    let to_kind = CompartmentKind::parse(&to_comp.compartment).unwrap_or_else(|e| panic!("{e}"));
    validate_compartment_transfer(from_kind, to_kind).unwrap_or_else(|e| panic!("{e}"));
    assert!(
        from_kind != to_kind,
        "Source and destination compartments must differ"
    );

    if from_kind == CompartmentKind::OperatorOps {
        assert_solvent_for_inflow_or_fee(live_solvency_status(from_comp, now_sec))
            .unwrap_or_else(|e| panic!("{e}"));
    }
    assert_solvent_for_inflow_or_fee(live_solvency_status(to_comp, now_sec))
        .unwrap_or_else(|e| panic!("{e}"));

    assert!(
        from_bal.balance >= amount,
        "Insufficient balance in source compartment"
    );
    assert!(
        from_comp.total_liabilities >= amount,
        "Source compartment liability underflow"
    );

    from_bal.balance -= amount;
    from_comp.total_liabilities -= amount;
    to_bal.balance = to_bal
        .balance
        .checked_add(amount)
        .expect("destination account balance overflow");
    to_comp.total_liabilities = to_comp
        .total_liabilities
        .checked_add(amount)
        .expect("destination total_liabilities overflow");

    from_comp.status = live_solvency_status(from_comp, now_sec)
        .as_str()
        .to_string();
    to_comp.status = live_solvency_status(to_comp, now_sec).as_str().to_string();
}

#[allow(clippy::too_many_arguments)]
pub fn apply_lock_escrow_balance(
    wadiah_comp: &mut CompartmentRecord,
    escrow_comp: &mut CompartmentRecord,
    payer_bal: &mut AccountBalanceRecord,
    contract_id: u64,
    payer: AccountNumber,
    amount: u64,
    existing_lock: Option<&EscrowLockRecord>,
    now_sec: u64,
) -> EscrowLockRecord {
    assert!(amount > 0, "Escrow lock amount must be positive");
    assert!(
        existing_lock.is_none(),
        "EscrowLockRecord already exists for contract_id"
    );
    assert_eq!(
        wadiah_comp.compartment,
        CompartmentKind::WadiahDeposit.as_str()
    );
    assert_eq!(escrow_comp.compartment, CompartmentKind::EscrowAdl.as_str());
    validate_compartment_transfer(CompartmentKind::WadiahDeposit, CompartmentKind::EscrowAdl)
        .unwrap_or_else(|e| panic!("{e}"));

    assert!(
        payer_bal.balance >= amount,
        "Insufficient WADIAH_DEPOSIT balance for escrow lock"
    );
    assert!(
        wadiah_comp.total_liabilities >= amount,
        "WADIAH_DEPOSIT liability underflow"
    );

    payer_bal.balance -= amount;
    wadiah_comp.total_liabilities -= amount;
    escrow_comp.total_liabilities = escrow_comp
        .total_liabilities
        .checked_add(amount)
        .expect("ESCROW_ADL liability overflow");

    wadiah_comp.status = live_solvency_status(wadiah_comp, now_sec)
        .as_str()
        .to_string();
    escrow_comp.status = live_solvency_status(escrow_comp, now_sec)
        .as_str()
        .to_string();

    EscrowLockRecord {
        custodian: wadiah_comp.custodian,
        asset_id: wadiah_comp.asset_id,
        contract_id,
        payer,
        locked_amount: amount,
        released_amount: 0,
    }
}

pub fn apply_release_escrow_balance(
    escrow_comp: &mut CompartmentRecord,
    wadiah_comp: &mut CompartmentRecord,
    recipient_bal: &mut AccountBalanceRecord,
    lock: &mut EscrowLockRecord,
    amount: u64,
    now_sec: u64,
) {
    assert!(amount > 0, "Escrow release amount must be positive");
    assert_eq!(escrow_comp.compartment, CompartmentKind::EscrowAdl.as_str());
    assert_eq!(
        wadiah_comp.compartment,
        CompartmentKind::WadiahDeposit.as_str()
    );
    validate_compartment_transfer(CompartmentKind::EscrowAdl, CompartmentKind::WadiahDeposit)
        .unwrap_or_else(|e| panic!("{e}"));

    let remaining = lock
        .locked_amount
        .checked_sub(lock.released_amount)
        .expect("EscrowLock underflow");
    assert!(
        amount <= remaining,
        "Release amount exceeds remaining locked escrow balance"
    );
    assert!(
        escrow_comp.total_liabilities >= amount,
        "ESCROW_ADL liability underflow"
    );

    escrow_comp.total_liabilities -= amount;
    wadiah_comp.total_liabilities = wadiah_comp
        .total_liabilities
        .checked_add(amount)
        .expect("WADIAH_DEPOSIT liability overflow");
    recipient_bal.balance = recipient_bal
        .balance
        .checked_add(amount)
        .expect("recipient balance overflow");
    lock.released_amount += amount;

    escrow_comp.status = live_solvency_status(escrow_comp, now_sec)
        .as_str()
        .to_string();
    wadiah_comp.status = live_solvency_status(wadiah_comp, now_sec)
        .as_str()
        .to_string();
}

pub fn apply_reserve_attestation(
    comp: &mut CompartmentRecord,
    attestation_id: u64,
    auditor: AccountNumber,
    has_cpa_badge: bool,
    verified_reserve: u64,
    proof_hash: Checksum256,
    now_sec: u64,
) -> ReserveAttestationRecord {
    assert!(
        has_cpa_badge,
        "Auditor '{}' does not hold active '{}' domain badge",
        auditor,
        CPA_AUDITOR_BADGE
    );
    assert_ne!(
        auditor, comp.custodian,
        "Custodian cannot self-attest own reserves"
    );
    validate_non_zero_digest(&proof_hash.0, "proof_hash").unwrap_or_else(|e| panic!("{e}"));
    let _kind = CompartmentKind::parse(&comp.compartment).unwrap_or_else(|e| panic!("{e}"));

    comp.last_verified_reserve = verified_reserve;
    comp.last_attested_at = now_sec;
    comp.last_proof_hash = proof_hash.clone();
    comp.status = live_solvency_status(comp, now_sec).as_str().to_string();

    ReserveAttestationRecord {
        attestation_id,
        custodian: comp.custodian,
        compartment: comp.compartment.clone(),
        asset_id: comp.asset_id,
        auditor,
        verified_reserve,
        proof_hash,
        attested_at: now_sec,
    }
}

#[allow(clippy::too_many_arguments)]
pub fn apply_purify_float_interest(
    charity_comp: &mut CompartmentRecord,
    charity_bal: &mut AccountBalanceRecord,
    entry_id: u64,
    custodian: AccountNumber,
    asset_id: u32,
    amount: u64,
    statement_hash: Checksum256,
    now_sec: u64,
) -> PurificationLedgerRecord {
    assert!(amount > 0, "Purification amount must be positive");
    validate_non_zero_digest(&statement_hash.0, "statement_hash")
        .unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(
        charity_comp.compartment,
        CompartmentKind::CharitySink.as_str()
    );

    let journal = purify_float_interest(entry_id, &custodian.to_string(), amount, statement_hash.0)
        .unwrap_or_else(|e| panic!("{e}"));
    let _leaf = journal
        .receipt_leaf_hash(PURIFICATION_RECEIPT_PREFIX)
        .unwrap_or_else(|e| panic!("{e}"));

    let charity_account =
        AccountNumber::from_exact(CANONICAL_CHARITY_SINK).expect("invalid canonical charity sink");
    assert_eq!(charity_bal.owner, charity_account);

    charity_comp.total_liabilities = charity_comp
        .total_liabilities
        .checked_add(amount)
        .expect("CHARITY_SINK liability overflow");
    charity_bal.balance = charity_bal
        .balance
        .checked_add(amount)
        .expect("charity balance overflow");
    charity_comp.status = live_solvency_status(charity_comp, now_sec)
        .as_str()
        .to_string();

    PurificationLedgerRecord {
        entry_id,
        custodian,
        asset_id,
        amount,
        charity_account,
        statement_hash,
        purified_at: now_sec,
    }
}

pub fn policy_to_core(p: &CustodyPolicyRecord) -> ShuraCustodyPolicy {
    ShuraCustodyPolicy {
        account: p.account.to_string(),
        mode: CustodyMode::parse(&p.mode).unwrap_or_else(|e| panic!("{e}")),
        custodian: p.custodian.map(|c| c.to_string()),
        guardian_circle_id: p.guardian_circle_id,
        timelock_sec: p.timelock_sec,
        mirath_directive_hash: p.mirath_directive_hash.as_ref().map(|h| h.0),
    }
}

pub fn request_to_core(r: &RecoveryRequestRecord) -> RecoveryRequest {
    RecoveryRequest {
        request_id: r.request_id,
        account: r.account.to_string(),
        kind: RecoveryKind::parse(&r.kind).unwrap_or_else(|e| panic!("{e}")),
        proposer: r.proposer.to_string(),
        new_controller: r.new_controller.to_string(),
        evidence_hash: r.evidence_hash.0,
        guardian_approved: r.guardian_approved,
        custodian_approved: r.custodian_approved,
        user_approved: r.user_approved,
        created_at: r.created_at,
        unlock_at: r.unlock_at,
        executed: r.executed,
    }
}

pub fn build_custody_policy_record(
    account: AccountNumber,
    mode: String,
    custodian: Option<AccountNumber>,
    guardian_circle_id: Option<u64>,
    timelock_sec: u64,
    mirath_directive_hash: Option<Checksum256>,
    intent_hash: Checksum256,
) -> CustodyPolicyRecord {
    validate_non_zero_digest(&intent_hash.0, "intent_hash").unwrap_or_else(|e| panic!("{e}"));
    let parsed_mode = CustodyMode::parse(&mode).unwrap_or_else(|e| panic!("{e}"));
    if let Some(c) = custodian {
        assert_ne!(c, AccountNumber::new(0), "custodian cannot be empty");
        assert_ne!(c, account, "custodian must be distinct from account");
    }

    let rec = CustodyPolicyRecord {
        account,
        mode: parsed_mode.as_str().to_string(),
        custodian,
        guardian_circle_id,
        timelock_sec,
        mirath_directive_hash,
        intent_hash,
    };
    let core_policy = policy_to_core(&rec);
    validate_shura_custody_policy(&core_policy).unwrap_or_else(|e| panic!("{e}"));
    rec
}

pub fn resolve_recovery_role(
    caller: AccountNumber,
    account: AccountNumber,
    custodian: Option<AccountNumber>,
    is_guardian_member: bool,
) -> RecoveryRole {
    if caller == account {
        RecoveryRole::User
    } else if custodian == Some(caller) {
        RecoveryRole::Custodian
    } else if is_guardian_member {
        RecoveryRole::GuardianCircle
    } else {
        panic!("Unauthorized: caller must be account owner, policy custodian, or active member of guardian_circle_id");
    }
}

#[allow(clippy::too_many_arguments)]
pub fn build_recovery_record(
    request_id: u64,
    policy: &CustodyPolicyRecord,
    kind: &str,
    proposer: AccountNumber,
    new_controller: AccountNumber,
    evidence_hash: Checksum256,
    now_sec: u64,
    proposer_role: RecoveryRole,
) -> RecoveryRequestRecord {
    assert_ne!(
        proposer,
        AccountNumber::new(0),
        "proposer cannot be empty"
    );
    assert_ne!(
        new_controller,
        AccountNumber::new(0),
        "new_controller cannot be empty"
    );
    let parsed_kind = RecoveryKind::parse(kind).unwrap_or_else(|e| panic!("{e}"));
    let core_policy = policy_to_core(policy);
    let core_req = build_recovery_request(
        request_id,
        &core_policy,
        parsed_kind,
        proposer.to_string(),
        new_controller.to_string(),
        evidence_hash.0,
        now_sec,
        proposer_role,
    )
    .unwrap_or_else(|e| panic!("{e}"));

    RecoveryRequestRecord {
        request_id: core_req.request_id,
        account: policy.account,
        kind: core_req.kind.as_str().to_string(),
        proposer,
        new_controller,
        evidence_hash,
        guardian_approved: core_req.guardian_approved,
        custodian_approved: core_req.custodian_approved,
        user_approved: core_req.user_approved,
        created_at: core_req.created_at,
        unlock_at: core_req.unlock_at,
        executed: core_req.executed,
    }
}

pub fn apply_recovery_approval(req: &mut RecoveryRequestRecord, role: RecoveryRole) {
    let updated = approve_recovery_request(request_to_core(req), role)
        .unwrap_or_else(|e| panic!("{e}"));
    req.guardian_approved = updated.guardian_approved;
    req.custodian_approved = updated.custodian_approved;
    req.user_approved = updated.user_approved;
}

pub fn apply_recovery_execution(
    req: &mut RecoveryRequestRecord,
    policy: &CustodyPolicyRecord,
    now_sec: u64,
) -> (CustodyPolicyRecord, Option<CustodyPolicyRecord>) {
    let executed = execute_recovery_request(request_to_core(req), now_sec)
        .unwrap_or_else(|e| panic!("{e}"));
    req.executed = executed.executed;

    let kind = RecoveryKind::parse(&req.kind).unwrap_or_else(|e| panic!("{e}"));
    let self_custody_for = |account: AccountNumber, intent_hash: Checksum256| CustodyPolicyRecord {
        account,
        mode: CustodyMode::SelfCustody.as_str().to_string(),
        custodian: None,
        guardian_circle_id: None,
        timelock_sec: 0,
        mirath_directive_hash: None,
        intent_hash,
    };

    match kind {
        RecoveryKind::UnilateralUserExit => {
            let old_updated = self_custody_for(req.account, req.evidence_hash.clone());
            let new_policy = if req.new_controller != req.account {
                Some(self_custody_for(
                    req.new_controller,
                    req.evidence_hash.clone(),
                ))
            } else {
                None
            };
            (old_updated, new_policy)
        }
        RecoveryKind::LostKey => {
            if req.new_controller != req.account {
                let old_updated = self_custody_for(req.account, req.evidence_hash.clone());
                let new_policy = CustodyPolicyRecord {
                    account: req.new_controller,
                    mode: policy.mode.clone(),
                    custodian: policy.custodian,
                    guardian_circle_id: policy.guardian_circle_id,
                    timelock_sec: policy.timelock_sec,
                    mirath_directive_hash: policy.mirath_directive_hash.clone(),
                    intent_hash: req.evidence_hash.clone(),
                };
                (old_updated, Some(new_policy))
            } else {
                (policy.clone(), None)
            }
        }
        RecoveryKind::MirathEstate => {
            if req.new_controller != req.account {
                let old_updated = self_custody_for(req.account, req.evidence_hash.clone());
                let new_policy = self_custody_for(req.new_controller, req.evidence_hash.clone());
                (old_updated, Some(new_policy))
            } else {
                (self_custody_for(req.account, req.evidence_hash.clone()), None)
            }
        }
    }
}

pub fn is_recoverable_compartment(compartment: &str) -> bool {
    matches!(
        CompartmentKind::parse(compartment),
        Ok(CompartmentKind::WadiahDeposit | CompartmentKind::TakafulPool)
    )
}

pub fn build_prudential_snapshot_gql(
    comp: &CompartmentRecord,
    total_purified_to_charity: u64,
    now_sec: u64,
) -> PrudentialSnapshotGql {
    let kind = CompartmentKind::parse(&comp.compartment).unwrap_or_else(|e| panic!("{e}"));
    let ledger = CompartmentLedger {
        custodian: comp.custodian.to_string(),
        compartment: kind,
        asset_id: comp.asset_id,
        total_liabilities: comp.total_liabilities,
        status: live_solvency_status(comp, now_sec),
    };
    let att = compartment_attestation(comp);
    let snap = build_prudential_snapshot(&ledger, att.as_ref(), total_purified_to_charity, now_sec)
        .unwrap_or_else(|e| panic!("{e}"));

    PrudentialSnapshotGql {
        custodian: comp.custodian,
        compartment: snap.compartment.as_str().to_string(),
        asset_id: snap.asset_id,
        solvency_status: snap.solvency_status.as_str().to_string(),
        total_liabilities: snap.total_liabilities,
        verified_reserve: snap.verified_reserve,
        zero_commingling_enforced: snap.zero_commingling_enforced,
        total_purified_to_charity: snap.total_purified_to_charity,
        last_attested_at: snap.last_attested_at,
        receipt_leaf_hash: Checksum256::from(snap.receipt_leaf_hash),
    }
}
