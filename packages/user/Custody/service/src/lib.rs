#![allow(non_snake_case)]

pub mod domain;
mod tables;
#[cfg(test)]
mod tests;

#[allow(clippy::too_many_arguments)]
#[psibase::service(name = "custody", tables = "tables::tables")]
pub mod service {
    pub use crate::domain::{
        apply_compartment_transfer, apply_deposit, apply_lock_escrow_balance,
        apply_purify_float_interest, apply_recovery_approval, apply_recovery_execution,
        apply_release_escrow_balance, apply_reserve_attestation, apply_withdraw,
        build_compartment_record, build_custodian_record, build_custody_policy_record,
        build_prudential_snapshot_gql, build_recovery_record, is_recoverable_compartment,
        live_solvency_status, resolve_recovery_role, CPA_AUDITOR_BADGE,
        DEFAULT_CHARITY_COMP_MAX_AGE_SEC,
    };
    use crate::tables::tables::*;
    use async_graphql::Object;
    use muabase_core::custody::{CompartmentKind, SolvencyStatus};
    use muabase_core::CANONICAL_CHARITY_SINK;
    use psibase::services::{
        credentials::Wrapper as CredentialsSvc,
        events,
        groups::Wrapper as GroupsSvc,
        transact::{ServiceMethod, Wrapper as Transact},
    };
    use psibase::*;

    fn now_sec() -> u64 {
        Transact::call().currentBlock().time.seconds().seconds.max(0) as u64
    }

    fn load_or_default_balance(
        custodian: AccountNumber,
        compartment: &str,
        asset_id: u32,
        owner: AccountNumber,
    ) -> AccountBalanceRecord {
        AccountBalanceTable::read()
            .get_index_pk()
            .get(&(custodian, compartment.to_string(), asset_id, owner))
            .unwrap_or(AccountBalanceRecord {
                custodian,
                compartment: compartment.to_string(),
                asset_id,
                owner,
                balance: 0,
            })
    }

    fn is_guardian_circle_member(
        account: AccountNumber,
        guardian_circle_id: Option<u64>,
        caller: AccountNumber,
        method_name: &str,
    ) -> bool {
        if guardian_circle_id.unwrap_or(0) == 0 {
            return false;
        }
        let groups = GroupsSvc::call();
        if !groups.has_policy(account) {
            return false;
        }
        let policy = groups.get_policy(
            account,
            Some(ServiceMethod {
                service: Wrapper::SERVICE,
                method: MethodNumber::from(method_name),
            }),
        );
        if policy
            .authorizers
            .iter()
            .any(|auth| auth.account == caller && auth.weight > 0)
        {
            return true;
        }
        if method_name == "approveRecovery" {
            let propose_policy = groups.get_policy(
                account,
                Some(ServiceMethod {
                    service: Wrapper::SERVICE,
                    method: MethodNumber::from("proposeRecovery"),
                }),
            );
            return propose_policy
                .authorizers
                .iter()
                .any(|auth| auth.account == caller && auth.weight > 0);
        }
        false
    }

    #[action]
    fn init() {
        let table = InitTable::new();
        if table.get_index_pk().get(&()).is_none() {
            table.put(&InitRow {}).unwrap();
        }
        let add_index = |method: &str, col: u8| {
            events::Wrapper::call().addIndex(
                EventDb::HistoryEvent,
                Wrapper::SERVICE,
                MethodNumber::from(method),
                col,
            );
        };
        add_index("custodianRegistered", 0);
        add_index("compartmentOpened", 0);
        add_index("balanceDeposited", 0);
        add_index("balanceWithdrawn", 0);
        add_index("compartmentTransferred", 0);
        add_index("escrowBalanceLocked", 0);
        add_index("escrowBalanceReleased", 0);
        add_index("reserveAttested", 0);
        add_index("floatInterestPurified", 0);
        add_index("custodyPolicySet", 0);
        add_index("recoveryProposed", 0);
        add_index("recoveryApproved", 0);
        add_index("recoveryExecuted", 0);
    }

    #[pre_action(exclude(init, serveSys))]
    fn check_init() {
        InitTable::read()
            .get_index_pk()
            .get(&())
            .expect("custody service not initialized");
    }

    /// Registers a fiduciary custodian with a non-empty label and non-zero license registry hash.
    #[action]
    pub fn registerCustodian(label: String, license_registry_hash: Checksum256) {
        let account = get_sender();
        let rec = build_custodian_record(account, label, license_registry_hash, now_sec());
        CustodianTable::new().put(&rec).unwrap();
        Wrapper::emit().history().custodianRegistered(
            rec.account,
            rec.label,
            rec.license_registry_hash,
        );
    }

    /// Opens a segregated accounting compartment (`WADIAH_DEPOSIT`, `ZAKAT_TRUST`, `WAQF_CORPUS`,
    /// `TAKAFUL_POOL`, `ESCROW_ADL`, `OPERATOR_OPS`, or `CHARITY_SINK`) for the calling custodian.
    #[action]
    pub fn openCompartment(compartment: String, asset_id: u32, max_attestation_age_sec: u64) {
        let custodian = get_sender();
        let custodian_rec = CustodianTable::read()
            .get_index_pk()
            .get(&custodian)
            .expect("Custodian DNE");
        let parsed = CompartmentKind::parse(&compartment).unwrap_or_else(|e| panic!("{e}"));
        let comp_name = parsed.as_str().to_string();
        let already_exists = CompartmentTable::read()
            .get_index_pk()
            .get(&(custodian, comp_name, asset_id))
            .is_some();

        let rec = build_compartment_record(
            &custodian_rec,
            custodian,
            &compartment,
            asset_id,
            max_attestation_age_sec,
            already_exists,
        );
        CompartmentTable::new().put(&rec).unwrap();
        Wrapper::emit().history().compartmentOpened(
            rec.custodian,
            rec.compartment,
            rec.asset_id,
            rec.max_attestation_age_sec,
        );
    }

    /// Deposits funds into a custodian compartment, enforcing live solvency gating (`SOLVENT`)
    /// and a non-zero `intent_hash`.
    #[action]
    pub fn deposit(
        custodian: AccountNumber,
        compartment: String,
        asset_id: u32,
        amount: u64,
        intent_hash: Checksum256,
    ) {
        let owner = get_sender();
        let cust = CustodianTable::read()
            .get_index_pk()
            .get(&custodian)
            .expect("Custodian DNE");
        assert!(cust.active, "Custodian is inactive");

        let kind = CompartmentKind::parse(&compartment).unwrap_or_else(|e| panic!("{e}"));
        let comp_name = kind.as_str().to_string();
        let mut comp = CompartmentTable::read()
            .get_index_pk()
            .get(&(custodian, comp_name.clone(), asset_id))
            .expect("Compartment DNE");
        let mut bal = load_or_default_balance(custodian, &comp_name, asset_id, owner);

        apply_deposit(&mut comp, &mut bal, amount, &intent_hash, now_sec());

        CompartmentTable::new().put(&comp).unwrap();
        AccountBalanceTable::new().put(&bal).unwrap();
        Wrapper::emit().history().balanceDeposited(
            custodian,
            comp_name,
            asset_id,
            owner,
            amount,
            intent_hash,
        );
    }

    /// Withdraws funds from a custodian compartment.
    ///
    /// Enforces solvency gating for `OPERATOR_OPS` fee draws and locks `WAQF_CORPUS`/`ESCROW_ADL`,
    /// while keeping depositor trust withdrawals open during `FROZEN_SHORTFALL` or `FROZEN_STALE`.
    #[action]
    pub fn withdraw(
        custodian: AccountNumber,
        compartment: String,
        asset_id: u32,
        amount: u64,
        intent_hash: Checksum256,
    ) {
        let owner = get_sender();
        let kind = CompartmentKind::parse(&compartment).unwrap_or_else(|e| panic!("{e}"));
        let comp_name = kind.as_str().to_string();
        let mut comp = CompartmentTable::read()
            .get_index_pk()
            .get(&(custodian, comp_name.clone(), asset_id))
            .expect("Compartment DNE");
        let mut bal = AccountBalanceTable::read()
            .get_index_pk()
            .get(&(custodian, comp_name.clone(), asset_id, owner))
            .expect("AccountBalance DNE");

        apply_withdraw(&mut comp, &mut bal, amount, &intent_hash, now_sec());

        CompartmentTable::new().put(&comp).unwrap();
        AccountBalanceTable::new().put(&bal).unwrap();
        Wrapper::emit().history().balanceWithdrawn(
            custodian,
            comp_name,
            asset_id,
            owner,
            amount,
            intent_hash,
        );
    }

    /// Transfers caller balance between compartments while enforcing hard anti-commingling invariants.
    #[action]
    pub fn transferCompartment(
        custodian: AccountNumber,
        from_compartment: String,
        to_compartment: String,
        asset_id: u32,
        amount: u64,
        intent_hash: Checksum256,
    ) {
        let owner = get_sender();
        let from_name = CompartmentKind::parse(&from_compartment)
            .unwrap_or_else(|e| panic!("{e}"))
            .as_str()
            .to_string();
        let to_name = CompartmentKind::parse(&to_compartment)
            .unwrap_or_else(|e| panic!("{e}"))
            .as_str()
            .to_string();

        let comp_table = CompartmentTable::read();
        let mut from_comp = comp_table
            .get_index_pk()
            .get(&(custodian, from_name.clone(), asset_id))
            .expect("Source Compartment DNE");
        let mut to_comp = comp_table
            .get_index_pk()
            .get(&(custodian, to_name.clone(), asset_id))
            .expect("Destination Compartment DNE");

        let mut from_bal = AccountBalanceTable::read()
            .get_index_pk()
            .get(&(custodian, from_name.clone(), asset_id, owner))
            .expect("Source AccountBalance DNE");
        let mut to_bal = load_or_default_balance(custodian, &to_name, asset_id, owner);

        apply_compartment_transfer(
            &mut from_comp,
            &mut to_comp,
            &mut from_bal,
            &mut to_bal,
            amount,
            &intent_hash,
            now_sec(),
        );

        let comp_rw = CompartmentTable::new();
        comp_rw.put(&from_comp).unwrap();
        comp_rw.put(&to_comp).unwrap();
        let bal_rw = AccountBalanceTable::new();
        bal_rw.put(&from_bal).unwrap();
        bal_rw.put(&to_bal).unwrap();

        Wrapper::emit().history().compartmentTransferred(
            custodian,
            from_name,
            to_name,
            asset_id,
            owner,
            amount,
            intent_hash,
        );
    }

    /// Moves `payer`'s `WADIAH_DEPOSIT` balance into `ESCROW_ADL` and records an `EscrowLockRecord`.
    #[action]
    pub fn lockEscrowBalance(
        custodian: AccountNumber,
        asset_id: u32,
        contract_id: u64,
        payer: AccountNumber,
        amount: u64,
    ) {
        let sender = get_sender();
        assert!(
            sender == account!("escrow") || sender == custodian,
            "Only escrow service or custodian may lock escrow balance"
        );
        let cust = CustodianTable::read()
            .get_index_pk()
            .get(&custodian)
            .expect("Custodian DNE");
        assert!(cust.active, "Custodian is inactive");

        let wadiah_name = CompartmentKind::WadiahDeposit.as_str();
        let escrow_name = CompartmentKind::EscrowAdl.as_str();
        let comp_table = CompartmentTable::read();
        let mut wadiah_comp = comp_table
            .get_index_pk()
            .get(&(custodian, wadiah_name.to_string(), asset_id))
            .expect("WADIAH_DEPOSIT Compartment DNE");
        let mut escrow_comp = comp_table
            .get_index_pk()
            .get(&(custodian, escrow_name.to_string(), asset_id))
            .expect("ESCROW_ADL Compartment DNE");

        let mut payer_bal = AccountBalanceTable::read()
            .get_index_pk()
            .get(&(custodian, wadiah_name.to_string(), asset_id, payer))
            .expect("Payer WADIAH_DEPOSIT AccountBalance DNE");
        let existing_lock = EscrowLockTable::read()
            .get_index_pk()
            .get(&(custodian, asset_id, contract_id));

        let lock = apply_lock_escrow_balance(
            &mut wadiah_comp,
            &mut escrow_comp,
            &mut payer_bal,
            contract_id,
            payer,
            amount,
            existing_lock.as_ref(),
            now_sec(),
        );

        let comp_rw = CompartmentTable::new();
        comp_rw.put(&wadiah_comp).unwrap();
        comp_rw.put(&escrow_comp).unwrap();
        AccountBalanceTable::new().put(&payer_bal).unwrap();
        EscrowLockTable::new().put(&lock).unwrap();

        Wrapper::emit()
            .history()
            .escrowBalanceLocked(custodian, asset_id, contract_id, payer, amount);
    }

    /// Releases remaining locked `ESCROW_ADL` balance into `recipient`'s `WADIAH_DEPOSIT` compartment.
    #[action]
    pub fn releaseEscrowBalance(
        custodian: AccountNumber,
        asset_id: u32,
        contract_id: u64,
        recipient: AccountNumber,
        amount: u64,
    ) {
        let sender = get_sender();
        assert!(
            sender == account!("escrow") || sender == custodian,
            "Only escrow service or custodian may release escrow balance"
        );

        let wadiah_name = CompartmentKind::WadiahDeposit.as_str();
        let escrow_name = CompartmentKind::EscrowAdl.as_str();
        let comp_table = CompartmentTable::read();
        let mut escrow_comp = comp_table
            .get_index_pk()
            .get(&(custodian, escrow_name.to_string(), asset_id))
            .expect("ESCROW_ADL Compartment DNE");
        let mut wadiah_comp = comp_table
            .get_index_pk()
            .get(&(custodian, wadiah_name.to_string(), asset_id))
            .expect("WADIAH_DEPOSIT Compartment DNE");

        let mut lock = EscrowLockTable::read()
            .get_index_pk()
            .get(&(custodian, asset_id, contract_id))
            .expect("EscrowLockRecord DNE");
        let mut recipient_bal =
            load_or_default_balance(custodian, wadiah_name, asset_id, recipient);

        apply_release_escrow_balance(
            &mut escrow_comp,
            &mut wadiah_comp,
            &mut recipient_bal,
            &mut lock,
            amount,
            now_sec(),
        );

        let comp_rw = CompartmentTable::new();
        comp_rw.put(&escrow_comp).unwrap();
        comp_rw.put(&wadiah_comp).unwrap();
        AccountBalanceTable::new().put(&recipient_bal).unwrap();
        EscrowLockTable::new().put(&lock).unwrap();

        Wrapper::emit().history().escrowBalanceReleased(
            custodian,
            asset_id,
            contract_id,
            recipient,
            amount,
        );
    }

    /// Evaluates live compartment solvency at the current block timestamp.
    #[action]
    pub fn assertCompartmentSolvent(
        custodian: AccountNumber,
        compartment: String,
        asset_id: u32,
    ) -> bool {
        let comp_name = CompartmentKind::parse(&compartment)
            .unwrap_or_else(|e| panic!("{e}"))
            .as_str()
            .to_string();
        let comp = CompartmentTable::read()
            .get_index_pk()
            .get(&(custodian, comp_name, asset_id))
            .expect("Compartment DNE");
        live_solvency_status(&comp, now_sec()) == SolvencyStatus::Solvent
    }

    /// Records a CPA auditor (`cpa-auditor` domain badge) proof of reserve attestation.
    #[action]
    pub fn attestReserve(
        custodian: AccountNumber,
        compartment: String,
        asset_id: u32,
        verified_reserve: u64,
        proof_hash: Checksum256,
    ) {
        let auditor = get_sender();
        let cust = CustodianTable::read()
            .get_index_pk()
            .get(&custodian)
            .expect("Custodian DNE");
        assert!(cust.active, "Custodian is inactive");

        let comp_name = CompartmentKind::parse(&compartment)
            .unwrap_or_else(|e| panic!("{e}"))
            .as_str()
            .to_string();
        let mut comp = CompartmentTable::read()
            .get_index_pk()
            .get(&(custodian, comp_name.clone(), asset_id))
            .expect("Compartment DNE");

        let has_badge =
            CredentialsSvc::call().hasDomainBadge(auditor, CPA_AUDITOR_BADGE.to_string());
        let attestation_id = SeqIdRow::next_attestation();
        let rec = apply_reserve_attestation(
            &mut comp,
            attestation_id,
            auditor,
            has_badge,
            verified_reserve,
            proof_hash.clone(),
            now_sec(),
        );

        CompartmentTable::new().put(&comp).unwrap();
        ReserveAttestationTable::new().put(&rec).unwrap();
        Wrapper::emit().history().reserveAttested(
            attestation_id,
            custodian,
            comp_name,
            asset_id,
            auditor,
            verified_reserve,
            proof_hash,
        );
    }

    /// *Tathir* purification: routes 100% of unavoidable legacy float interest directly to `"charity"`
    /// in `CHARITY_SINK` and records an immutable `PurificationLedgerRecord`.
    #[action]
    pub fn purifyFloatInterest(
        custodian: AccountNumber,
        asset_id: u32,
        amount: u64,
        statement_hash: Checksum256,
    ) {
        let sender = get_sender();
        assert_eq!(
            sender, custodian,
            "Only the custodian account may purify float interest"
        );
        let cust = CustodianTable::read()
            .get_index_pk()
            .get(&custodian)
            .expect("Custodian DNE");
        assert!(cust.active, "Custodian is inactive");

        let charity_comp_name = CompartmentKind::CharitySink.as_str().to_string();
        let mut charity_comp = CompartmentTable::read()
            .get_index_pk()
            .get(&(custodian, charity_comp_name.clone(), asset_id))
            .unwrap_or_else(|| CompartmentRecord {
                custodian,
                compartment: charity_comp_name.clone(),
                asset_id,
                total_liabilities: 0,
                max_attestation_age_sec: DEFAULT_CHARITY_COMP_MAX_AGE_SEC,
                status: SolvencyStatus::Solvent.as_str().to_string(),
                last_verified_reserve: 0,
                last_attested_at: 0,
                last_proof_hash: Checksum256::default(),
            });

        let charity_account = AccountNumber::from_exact(CANONICAL_CHARITY_SINK)
            .expect("invalid canonical charity sink");
        let mut charity_bal =
            load_or_default_balance(custodian, &charity_comp_name, asset_id, charity_account);

        let entry_id = SeqIdRow::next_purification_entry();
        let rec = apply_purify_float_interest(
            &mut charity_comp,
            &mut charity_bal,
            entry_id,
            custodian,
            asset_id,
            amount,
            statement_hash.clone(),
            now_sec(),
        );

        CompartmentTable::new().put(&charity_comp).unwrap();
        AccountBalanceTable::new().put(&charity_bal).unwrap();
        PurificationLedgerTable::new().put(&rec).unwrap();

        Wrapper::emit().history().floatInterestPurified(
            entry_id,
            custodian,
            asset_id,
            amount,
            charity_account,
            statement_hash,
        );
    }

    /// Configures an account's custody posture (`SELF_CUSTODY`, `SHURA_CO_CUSTODY`, or `WADIAH_TRUST`).
    #[action]
    pub fn setCustodyPolicy(
        mode: String,
        custodian: Option<AccountNumber>,
        guardian_circle_id: Option<u64>,
        timelock_sec: u64,
        mirath_directive_hash: Option<Checksum256>,
        intent_hash: Checksum256,
    ) {
        let account = get_sender();
        let rec = build_custody_policy_record(
            account,
            mode,
            custodian,
            guardian_circle_id,
            timelock_sec,
            mirath_directive_hash,
            intent_hash,
        );
        CustodyPolicyTable::new().put(&rec).unwrap();
        Wrapper::emit().history().custodyPolicySet(
            account,
            rec.mode,
            rec.custodian,
            rec.guardian_circle_id,
            rec.timelock_sec,
        );
    }

    /// Proposes a `LOST_KEY`, `MIRATH_ESTATE`, or `UNILATERAL_USER_EXIT` recovery request.
    #[action]
    pub fn proposeRecovery(
        account: AccountNumber,
        kind: String,
        new_controller: AccountNumber,
        evidence_hash: Checksum256,
    ) -> u64 {
        let proposer = get_sender();
        let policy = CustodyPolicyTable::read()
            .get_index_pk()
            .get(&account)
            .expect("CustodyPolicy DNE");

        let is_guardian = if proposer == account || policy.custodian == Some(proposer) {
            false
        } else {
            is_guardian_circle_member(account, policy.guardian_circle_id, proposer, "proposeRecovery")
        };
        let role = resolve_recovery_role(proposer, account, policy.custodian, is_guardian);

        let request_id = SeqIdRow::next_recovery_request();
        let rec = build_recovery_record(
            request_id,
            &policy,
            &kind,
            proposer,
            new_controller,
            evidence_hash.clone(),
            now_sec(),
            role,
        );
        RecoveryRequestTable::new().put(&rec).unwrap();
        Wrapper::emit().history().recoveryProposed(
            request_id,
            account,
            rec.kind,
            proposer,
            new_controller,
            evidence_hash,
        );
        request_id
    }

    /// Approves an existing recovery request by user, custodian, or guardian circle member.
    #[action]
    pub fn approveRecovery(request_id: u64) {
        let approver = get_sender();
        let mut rec = RecoveryRequestTable::read()
            .get_index_pk()
            .get(&request_id)
            .expect("RecoveryRequest DNE");
        let policy = CustodyPolicyTable::read()
            .get_index_pk()
            .get(&rec.account)
            .expect("CustodyPolicy DNE");

        let is_guardian = if approver == rec.account || policy.custodian == Some(approver) {
            false
        } else {
            is_guardian_circle_member(
                rec.account,
                policy.guardian_circle_id,
                approver,
                "approveRecovery",
            )
        };
        let role = resolve_recovery_role(approver, rec.account, policy.custodian, is_guardian);

        apply_recovery_approval(&mut rec, role);
        RecoveryRequestTable::new().put(&rec).unwrap();
        Wrapper::emit()
            .history()
            .recoveryApproved(request_id, approver);
    }

    /// Executes a timelock-elapsed, quorum-approved recovery request and migrates recoverable custody
    /// control/balances to `new_controller`.
    #[action]
    pub fn executeRecovery(request_id: u64) {
        let mut rec = RecoveryRequestTable::read()
            .get_index_pk()
            .get(&request_id)
            .expect("RecoveryRequest DNE");
        let policy = CustodyPolicyTable::read()
            .get_index_pk()
            .get(&rec.account)
            .expect("CustodyPolicy DNE");

        let (updated_old_policy, maybe_new_policy) =
            apply_recovery_execution(&mut rec, &policy, now_sec());

        RecoveryRequestTable::new().put(&rec).unwrap();
        let policy_rw = CustodyPolicyTable::new();
        policy_rw.put(&updated_old_policy).unwrap();
        if let Some(new_policy) = maybe_new_policy {
            if policy_rw.get_index_pk().get(&new_policy.account).is_none() {
                policy_rw.put(&new_policy).unwrap();
            }
        }

        if rec.new_controller != rec.account {
            let owned_balances: Vec<AccountBalanceRecord> = AccountBalanceTable::read()
                .get_index_by_owner()
                .range((rec.account, AccountNumber::new(0), String::new(), 0)..)
                .take_while(|b| b.owner == rec.account)
                .filter(|b| b.balance > 0 && is_recoverable_compartment(&b.compartment))
                .collect();

            let bal_rw = AccountBalanceTable::new();
            for mut src in owned_balances {
                let amt = src.balance;
                let mut dst = load_or_default_balance(
                    src.custodian,
                    &src.compartment,
                    src.asset_id,
                    rec.new_controller,
                );
                dst.balance = dst
                    .balance
                    .checked_add(amt)
                    .expect("recovery destination balance overflow");
                src.balance = 0;
                bal_rw.put(&src).unwrap();
                bal_rw.put(&dst).unwrap();
            }
        }

        Wrapper::emit().history().recoveryExecuted(
            request_id,
            rec.account,
            rec.kind,
            rec.new_controller,
        );
    }

    #[event(history)]
    pub fn custodianRegistered(
        custodian: AccountNumber,
        label: String,
        license_registry_hash: Checksum256,
    ) {
    }

    #[event(history)]
    pub fn compartmentOpened(
        custodian: AccountNumber,
        compartment: String,
        asset_id: u32,
        max_attestation_age_sec: u64,
    ) {
    }

    #[event(history)]
    pub fn balanceDeposited(
        custodian: AccountNumber,
        compartment: String,
        asset_id: u32,
        owner: AccountNumber,
        amount: u64,
        intent_hash: Checksum256,
    ) {
    }

    #[event(history)]
    pub fn balanceWithdrawn(
        custodian: AccountNumber,
        compartment: String,
        asset_id: u32,
        owner: AccountNumber,
        amount: u64,
        intent_hash: Checksum256,
    ) {
    }

    #[event(history)]
    pub fn compartmentTransferred(
        custodian: AccountNumber,
        from_compartment: String,
        to_compartment: String,
        asset_id: u32,
        owner: AccountNumber,
        amount: u64,
        intent_hash: Checksum256,
    ) {
    }

    #[event(history)]
    pub fn escrowBalanceLocked(
        custodian: AccountNumber,
        asset_id: u32,
        contract_id: u64,
        payer: AccountNumber,
        amount: u64,
    ) {
    }

    #[event(history)]
    pub fn escrowBalanceReleased(
        custodian: AccountNumber,
        asset_id: u32,
        contract_id: u64,
        recipient: AccountNumber,
        amount: u64,
    ) {
    }

    #[event(history)]
    pub fn reserveAttested(
        attestation_id: u64,
        custodian: AccountNumber,
        compartment: String,
        asset_id: u32,
        auditor: AccountNumber,
        verified_reserve: u64,
        proof_hash: Checksum256,
    ) {
    }

    #[event(history)]
    pub fn floatInterestPurified(
        entry_id: u64,
        custodian: AccountNumber,
        asset_id: u32,
        amount: u64,
        charity_account: AccountNumber,
        statement_hash: Checksum256,
    ) {
    }

    #[event(history)]
    pub fn custodyPolicySet(
        account: AccountNumber,
        mode: String,
        custodian: Option<AccountNumber>,
        guardian_circle_id: Option<u64>,
        timelock_sec: u64,
    ) {
    }

    #[event(history)]
    pub fn recoveryProposed(
        request_id: u64,
        account: AccountNumber,
        kind: String,
        proposer: AccountNumber,
        new_controller: AccountNumber,
        evidence_hash: Checksum256,
    ) {
    }

    #[event(history)]
    pub fn recoveryApproved(request_id: u64, approver: AccountNumber) {}

    #[event(history)]
    pub fn recoveryExecuted(
        request_id: u64,
        account: AccountNumber,
        kind: String,
        new_controller: AccountNumber,
    ) {
    }

    struct Query;

    #[Object]
    impl Query {
        async fn custodian(&self, account: AccountNumber) -> Option<CustodianRecord> {
            CustodianTable::read().get_index_pk().get(&account)
        }

        async fn custodians(&self) -> Vec<CustodianRecord> {
            CustodianTable::read().get_index_pk().iter().collect()
        }

        async fn compartment(
            &self,
            custodian: AccountNumber,
            compartment: String,
            asset_id: u32,
        ) -> Option<CompartmentRecord> {
            let parsed = CompartmentKind::parse(&compartment).ok()?;
            CompartmentTable::read()
                .get_index_pk()
                .get(&(custodian, parsed.as_str().to_string(), asset_id))
        }

        async fn compartments(&self, custodian: Option<AccountNumber>) -> Vec<CompartmentRecord> {
            CompartmentTable::read()
                .get_index_pk()
                .iter()
                .filter(|c| custodian.map_or(true, |acc| c.custodian == acc))
                .collect()
        }

        async fn account_balance(
            &self,
            custodian: AccountNumber,
            compartment: String,
            asset_id: u32,
            owner: AccountNumber,
        ) -> Option<AccountBalanceRecord> {
            let parsed = CompartmentKind::parse(&compartment).ok()?;
            AccountBalanceTable::read().get_index_pk().get(&(
                custodian,
                parsed.as_str().to_string(),
                asset_id,
                owner,
            ))
        }

        async fn escrow_lock(
            &self,
            custodian: AccountNumber,
            asset_id: u32,
            contract_id: u64,
        ) -> Option<EscrowLockRecord> {
            EscrowLockTable::read()
                .get_index_pk()
                .get(&(custodian, asset_id, contract_id))
        }

        async fn custody_policy(&self, account: AccountNumber) -> Option<CustodyPolicyRecord> {
            CustodyPolicyTable::read().get_index_pk().get(&account)
        }

        async fn recovery_request(&self, request_id: u64) -> Option<RecoveryRequestRecord> {
            RecoveryRequestTable::read().get_index_pk().get(&request_id)
        }

        async fn reserve_attestations(
            &self,
            custodian: Option<AccountNumber>,
        ) -> Vec<ReserveAttestationRecord> {
            ReserveAttestationTable::read()
                .get_index_pk()
                .iter()
                .filter(|r| custodian.map_or(true, |acc| r.custodian == acc))
                .collect()
        }

        async fn purification_ledger(
            &self,
            custodian: Option<AccountNumber>,
        ) -> Vec<PurificationLedgerRecord> {
            PurificationLedgerTable::read()
                .get_index_pk()
                .iter()
                .filter(|r| custodian.map_or(true, |acc| r.custodian == acc))
                .collect()
        }

        async fn prudential_snapshot(
            &self,
            custodian: AccountNumber,
            compartment: String,
            asset_id: u32,
        ) -> Option<PrudentialSnapshotGql> {
            let parsed = CompartmentKind::parse(&compartment).ok()?;
            let comp_name = parsed.as_str().to_string();
            let comp = CompartmentTable::read()
                .get_index_pk()
                .get(&(custodian, comp_name, asset_id))?;

            let total_purified = PurificationLedgerTable::read()
                .get_index_by_custodian()
                .range((custodian, asset_id, 0)..)
                .take_while(|r| r.custodian == custodian && r.asset_id == asset_id)
                .fold(0u64, |acc, r| acc.saturating_add(r.amount));

            Some(build_prudential_snapshot_gql(
                &comp,
                total_purified,
                now_sec(),
            ))
        }
    }

    #[action]
    #[allow(non_snake_case)]
    fn serveSys(
        request: HttpRequest,
        _socket: Option<i32>,
        _user: Option<AccountNumber>,
    ) -> Option<HttpReply> {
        None.or_else(|| serve_graphql(&request, Query))
            .or_else(|| serve_graphiql(&request))
            .or_else(|| serve_simple_ui::<Wrapper>(&request))
    }
}
