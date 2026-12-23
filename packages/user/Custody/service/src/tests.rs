#[cfg(all(test, target_family = "wasm"))]
mod wasm_tests {
    #[psibase::test_case(packages("Custody"))]
    fn package_installs(_chain: psibase::Chain) -> Result<(), psibase::Error> {
        Ok(())
    }
}

#[cfg(test)]
mod unit_tests {
    use crate::domain::{
        apply_compartment_transfer, apply_deposit, apply_lock_escrow_balance,
        apply_purify_float_interest, apply_recovery_approval, apply_recovery_execution,
        apply_release_escrow_balance, apply_reserve_attestation, apply_withdraw,
        build_compartment_record, build_custodian_record, build_custody_policy_record,
        build_prudential_snapshot_gql, build_recovery_record, is_recoverable_compartment,
        live_solvency_status, resolve_recovery_role,
    };
    use crate::tables::tables::{AccountBalanceRecord, CompartmentRecord, CustodianRecord};
    use muabase_core::custody::{CompartmentKind, RecoveryRole, SolvencyStatus};
    use psibase::{account, AccountNumber, Checksum256};

    fn h(byte: u8) -> Checksum256 {
        Checksum256::from([byte; 32])
    }

    fn sample_custodian() -> CustodianRecord {
        build_custodian_record(account!("amin1"), "Amin Trust".into(), h(0x11), 1_000)
    }

    fn sample_comp(cust: &CustodianRecord, kind: CompartmentKind) -> CompartmentRecord {
        build_compartment_record(cust, cust.account, kind.as_str(), 1, 3_600, false)
    }

    fn bal(cust: AccountNumber, kind: CompartmentKind, owner: AccountNumber, balance: u64) -> AccountBalanceRecord {
        AccountBalanceRecord {
            custodian: cust,
            compartment: kind.as_str().to_string(),
            asset_id: 1,
            owner,
            balance,
        }
    }

    #[test]
    fn given_custodian_and_wadiah_compartment_when_attested_then_deposits_solvency_and_withdrawals_work() {
        let cust = sample_custodian();
        let mut wadiah = sample_comp(&cust, CompartmentKind::WadiahDeposit);
        let mut alice_bal = bal(cust.account, CompartmentKind::WadiahDeposit, account!("alice"), 0);

        // Initial deposit succeeds (0 prior liabilities -> SOLVENT)
        apply_deposit(&mut wadiah, &mut alice_bal, 500_000, &h(0x21), 1_000);
        assert_eq!(wadiah.total_liabilities, 500_000);
        assert_eq!(alice_bal.balance, 500_000);
        // Without attestation, compartment transitions to FROZEN_STALE
        assert_eq!(wadiah.status, SolvencyStatus::FrozenStale.as_str());

        // Accredited CPA auditor attests reserves >= total_liabilities
        let att = apply_reserve_attestation(
            &mut wadiah,
            1,
            account!("cpa1"),
            true,
            800_000,
            h(0x31),
            1_100,
        );
        assert_eq!(att.verified_reserve, 800_000);
        assert_eq!(wadiah.status, SolvencyStatus::Solvent.as_str());
        assert_eq!(live_solvency_status(&wadiah, 2_000), SolvencyStatus::Solvent);

        // Second deposit succeeds while SOLVENT and within verified_reserve
        apply_deposit(&mut wadiah, &mut alice_bal, 200_000, &h(0x22), 2_000);
        assert_eq!(wadiah.total_liabilities, 700_000);
        assert_eq!(wadiah.status, SolvencyStatus::Solvent.as_str());

        // Deposit exceeding verified_reserve flips status to FROZEN_SHORTFALL
        apply_deposit(&mut wadiah, &mut alice_bal, 200_000, &h(0x23), 2_500);
        assert_eq!(wadiah.total_liabilities, 900_000);
        assert_eq!(wadiah.status, SolvencyStatus::FrozenShortfall.as_str());

        // User withdrawal from WADIAH_DEPOSIT remains OPEN even during FROZEN_SHORTFALL
        apply_withdraw(&mut wadiah, &mut alice_bal, 300_000, &h(0x24), 2_600);
        assert_eq!(alice_bal.balance, 600_000);
        assert_eq!(wadiah.total_liabilities, 600_000);
        assert_eq!(wadiah.status, SolvencyStatus::Solvent.as_str());

        // Past max_attestation_age_sec (1100 + 3600 = 4700), solvency becomes FROZEN_STALE
        assert_eq!(
            live_solvency_status(&wadiah, 5_000),
            SolvencyStatus::FrozenStale
        );
        // User withdrawal STILL remains OPEN during FROZEN_STALE
        apply_withdraw(&mut wadiah, &mut alice_bal, 100_000, &h(0x25), 5_000);
        assert_eq!(alice_bal.balance, 500_000);
    }

    #[test]
    fn given_zero_timestamp_attestation_when_checked_then_non_zero_proof_hash_marks_attested() {
        let cust = sample_custodian();
        let mut wadiah = sample_comp(&cust, CompartmentKind::WadiahDeposit);
        let mut alice_bal = bal(cust.account, CompartmentKind::WadiahDeposit, account!("alice"), 0);

        apply_deposit(&mut wadiah, &mut alice_bal, 100_000, &h(0x21), 0);
        let _ = apply_reserve_attestation(&mut wadiah, 1, account!("cpa1"), true, 200_000, h(0x31), 0);
        assert_eq!(live_solvency_status(&wadiah, 0), SolvencyStatus::Solvent);
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "Solvency Freeze (Stale Attestation)")]
    fn given_unattested_compartment_when_second_deposit_attempted_then_blocks_inflow() {
        let cust = sample_custodian();
        let mut wadiah = sample_comp(&cust, CompartmentKind::WadiahDeposit);
        let mut alice_bal = bal(cust.account, CompartmentKind::WadiahDeposit, account!("alice"), 0);
        apply_deposit(&mut wadiah, &mut alice_bal, 100_000, &h(0x21), 1_000);
        apply_deposit(&mut wadiah, &mut alice_bal, 50_000, &h(0x22), 1_100);
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "Solvency Freeze (Reserve Shortfall)")]
    fn given_shortfall_operator_ops_when_withdrawing_fees_then_blocked() {
        let cust = sample_custodian();
        let mut ops = sample_comp(&cust, CompartmentKind::OperatorOps);
        let mut ops_bal = bal(cust.account, CompartmentKind::OperatorOps, cust.account, 0);
        apply_deposit(&mut ops, &mut ops_bal, 500_000, &h(0x21), 1_000);
        let _ = apply_reserve_attestation(&mut ops, 1, account!("cpa1"), true, 400_000, h(0x31), 1_100);
        assert_eq!(ops.status, SolvencyStatus::FrozenShortfall.as_str());
        apply_withdraw(&mut ops, &mut ops_bal, 10_000, &h(0x22), 1_200);
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "Waqf Corpus Lock Violation")]
    fn given_waqf_corpus_when_withdraw_attempted_then_corpus_lock_rejects() {
        let cust = sample_custodian();
        let mut waqf = sample_comp(&cust, CompartmentKind::WaqfCorpus);
        let mut founder_bal = bal(cust.account, CompartmentKind::WaqfCorpus, account!("masjid"), 0);
        apply_deposit(&mut waqf, &mut founder_bal, 1_000_000, &h(0x21), 1_000);
        apply_withdraw(&mut waqf, &mut founder_bal, 100_000, &h(0x22), 1_100);
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "Commingling Violation")]
    fn given_wadiah_and_operator_ops_when_commingling_attempted_then_rejected() {
        let cust = sample_custodian();
        let mut wadiah = sample_comp(&cust, CompartmentKind::WadiahDeposit);
        let mut ops = sample_comp(&cust, CompartmentKind::OperatorOps);
        let mut from_bal = bal(cust.account, CompartmentKind::WadiahDeposit, account!("alice"), 500);
        let mut to_bal = bal(cust.account, CompartmentKind::OperatorOps, account!("alice"), 0);
        wadiah.total_liabilities = 500;
        apply_compartment_transfer(
            &mut wadiah,
            &mut ops,
            &mut from_bal,
            &mut to_bal,
            100,
            &h(0x41),
            1_000,
        );
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "Tamlik Segregation Violation")]
    fn given_zakat_trust_when_cross_compartment_transfer_attempted_then_rejected() {
        let cust = sample_custodian();
        let mut zakat = sample_comp(&cust, CompartmentKind::ZakatTrust);
        let mut wadiah = sample_comp(&cust, CompartmentKind::WadiahDeposit);
        let mut from_bal = bal(cust.account, CompartmentKind::ZakatTrust, account!("donor"), 500);
        let mut to_bal = bal(cust.account, CompartmentKind::WadiahDeposit, account!("donor"), 0);
        zakat.total_liabilities = 500;
        apply_compartment_transfer(
            &mut zakat,
            &mut wadiah,
            &mut from_bal,
            &mut to_bal,
            100,
            &h(0x41),
            1_000,
        );
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "does not hold active 'cpa-auditor' domain badge")]
    fn given_unbadged_caller_when_attesting_reserves_then_rejected() {
        let cust = sample_custodian();
        let mut wadiah = sample_comp(&cust, CompartmentKind::WadiahDeposit);
        apply_reserve_attestation(&mut wadiah, 1, account!("rando"), false, 100, h(0x55), 1_000);
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "Custodian cannot self-attest")]
    fn given_custodian_self_attestation_when_attesting_reserves_then_rejected() {
        let cust = sample_custodian();
        let mut wadiah = sample_comp(&cust, CompartmentKind::WadiahDeposit);
        apply_reserve_attestation(&mut wadiah, 1, cust.account, true, 100, h(0x55), 1_000);
    }

    #[test]
    fn given_escrow_lock_and_release_when_executed_then_moves_liabilities_between_wadiah_and_escrow_adl() {
        let cust = sample_custodian();
        let mut wadiah = sample_comp(&cust, CompartmentKind::WadiahDeposit);
        let mut escrow = sample_comp(&cust, CompartmentKind::EscrowAdl);
        let mut payer_bal = bal(cust.account, CompartmentKind::WadiahDeposit, account!("payer"), 0);
        let mut contractor_bal = bal(
            cust.account,
            CompartmentKind::WadiahDeposit,
            account!("builder"),
            0,
        );

        apply_deposit(&mut wadiah, &mut payer_bal, 500_000, &h(0x21), 1_000);
        let mut lock = apply_lock_escrow_balance(
            &mut wadiah,
            &mut escrow,
            &mut payer_bal,
            42,
            account!("payer"),
            300_000,
            None,
            1_100,
        );
        assert_eq!(payer_bal.balance, 200_000);
        assert_eq!(wadiah.total_liabilities, 200_000);
        assert_eq!(escrow.total_liabilities, 300_000);
        assert_eq!(lock.locked_amount, 300_000);

        apply_release_escrow_balance(
            &mut escrow,
            &mut wadiah,
            &mut contractor_bal,
            &mut lock,
            125_000,
            1_200,
        );
        assert_eq!(lock.released_amount, 125_000);
        assert_eq!(contractor_bal.balance, 125_000);
        assert_eq!(escrow.total_liabilities, 175_000);
        assert_eq!(wadiah.total_liabilities, 325_000);
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "Escrow Lock Violation")]
    fn given_escrow_adl_when_direct_withdraw_attempted_then_rejected() {
        let cust = sample_custodian();
        let mut escrow = sample_comp(&cust, CompartmentKind::EscrowAdl);
        let mut payer_bal = bal(cust.account, CompartmentKind::EscrowAdl, account!("payer"), 100);
        escrow.total_liabilities = 100;
        apply_withdraw(&mut escrow, &mut payer_bal, 50, &h(0x61), 1_000);
    }

    #[test]
    fn given_purification_and_prudential_snapshot_when_computed_then_credits_charity_and_seals_merkle() {
        let cust = sample_custodian();
        let mut charity_comp = sample_comp(&cust, CompartmentKind::CharitySink);
        let mut charity_bal = bal(
            cust.account,
            CompartmentKind::CharitySink,
            account!("charity"),
            0,
        );

        let pur = apply_purify_float_interest(
            &mut charity_comp,
            &mut charity_bal,
            1,
            cust.account,
            1,
            25_000,
            h(0x71),
            1_000,
        );
        assert_eq!(pur.charity_account, account!("charity"));
        assert_eq!(charity_bal.balance, 25_000);
        assert_eq!(charity_comp.total_liabilities, 25_000);

        let _ = apply_reserve_attestation(
            &mut charity_comp,
            1,
            account!("cpa1"),
            true,
            25_000,
            h(0x72),
            1_100,
        );
        let snap = build_prudential_snapshot_gql(&charity_comp, 25_000, 1_200);
        assert_eq!(snap.solvency_status, "SOLVENT");
        assert!(snap.zero_commingling_enforced);
        assert_eq!(snap.total_purified_to_charity, 25_000);
        assert_ne!(snap.receipt_leaf_hash, Checksum256::default());
    }

    #[test]
    fn given_shura_policy_when_mirath_or_unilateral_exit_reaches_quorum_and_timelock_then_executes() {
        let policy = build_custody_policy_record(
            account!("fatima"),
            "SHURA_CO_CUSTODY".into(),
            Some(account!("amin1")),
            Some(7),
            86_400,
            Some(h(0x81)),
            h(0x82),
        );

        // MirathEstate proposed by custodian, approved by guardian circle
        let role_c = resolve_recovery_role(
            account!("amin1"),
            policy.account,
            policy.custodian,
            false,
        );
        assert_eq!(role_c, RecoveryRole::Custodian);
        let mut req = build_recovery_record(
            1,
            &policy,
            "MIRATH_ESTATE",
            account!("amin1"),
            account!("heir1"),
            h(0x83),
            1_000,
            role_c,
        );
        let role_g = resolve_recovery_role(
            account!("guard1"),
            policy.account,
            policy.custodian,
            true,
        );
        assert_eq!(role_g, RecoveryRole::GuardianCircle);
        apply_recovery_approval(&mut req, role_g);
        let (old_pol, new_pol) = apply_recovery_execution(&mut req, &policy, 90_000);
        assert!(req.executed);
        assert_eq!(old_pol.mode, "SELF_CUSTODY");
        assert!(old_pol.custodian.is_none());
        assert_eq!(new_pol.unwrap().account, account!("heir1"));

        // UnilateralUserExit proposed by user, approved by guardian circle (bypasses custodian)
        let role_u = resolve_recovery_role(
            account!("fatima"),
            policy.account,
            policy.custodian,
            false,
        );
        let mut exit_req = build_recovery_record(
            2,
            &policy,
            "UNILATERAL_USER_EXIT",
            account!("fatima"),
            account!("fatimahw"),
            h(0x84),
            1_000,
            role_u,
        );
        apply_recovery_approval(&mut exit_req, RecoveryRole::GuardianCircle);
        let (old_exit, new_exit) = apply_recovery_execution(&mut exit_req, &policy, 90_000);
        assert!(exit_req.executed);
        assert_eq!(old_exit.mode, "SELF_CUSTODY");
        assert!(old_exit.custodian.is_none());
        assert_eq!(new_exit.unwrap().mode, "SELF_CUSTODY");

        assert!(is_recoverable_compartment("WADIAH_DEPOSIT"));
        assert!(is_recoverable_compartment("TAKAFUL_POOL"));
        assert!(!is_recoverable_compartment("WAQF_CORPUS"));
        assert!(!is_recoverable_compartment("ZAKAT_TRUST"));
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "Recovery timelock active")]
    fn given_quorum_approved_recovery_when_timelock_not_elapsed_then_rejects_execution() {
        let policy = build_custody_policy_record(
            account!("fatima"),
            "SHURA_CO_CUSTODY".into(),
            Some(account!("amin1")),
            Some(7),
            86_400,
            Some(h(0x81)),
            h(0x82),
        );
        let mut req = build_recovery_record(
            1,
            &policy,
            "LOST_KEY",
            account!("amin1"),
            account!("fatima2"),
            h(0x83),
            1_000,
            RecoveryRole::Custodian,
        );
        apply_recovery_approval(&mut req, RecoveryRole::GuardianCircle);
        let _ = apply_recovery_execution(&mut req, &policy, 50_000);
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "Unauthorized")]
    fn given_non_stakeholder_when_resolving_recovery_role_then_rejected() {
        let _ = resolve_recovery_role(
            account!("eve"),
            account!("fatima"),
            Some(account!("amin1")),
            false,
        );
    }

    #[test]
    fn given_custody_service_schema_when_compared_with_psibase_wrapper_then_all_actions_match_1_to_1() {
        let impl_schema = psibase::create_schema::<crate::Wrapper>();
        let wrapper_schema = psibase::create_schema::<psibase::services::custody::Wrapper>();

        assert_eq!(impl_schema.service, account!("custody"));
        assert_eq!(impl_schema.service, wrapper_schema.service);

        let mut matcher = psibase::fracpack::SchemaMatcher::new(
            &impl_schema.types,
            &wrapper_schema.types,
            psibase::fracpack::SchemaDifference::EQUIVALENT,
        );
        for (name, w_fn) in &wrapper_schema.actions {
            let impl_fn = impl_schema
                .actions
                .get(name)
                .unwrap_or_else(|| panic!("Missing action '{}' in Custody service", name));
            assert!(
                matcher.compare(&impl_fn.params, &w_fn.params),
                "Parameter types for action '{}' do not match psibase::services::custody",
                name
            );
            match (&impl_fn.result, &w_fn.result) {
                (Some(lhs), Some(rhs)) => assert!(
                    matcher.compare(lhs, rhs),
                    "Return type for action '{}' does not match psibase::services::custody",
                    name
                ),
                (None, None) => {}
                _ => panic!(
                    "Return type presence mismatch for action '{}'",
                    name
                ),
            }
        }
        assert_eq!(
            impl_schema.actions.len(),
            wrapper_schema.actions.len() + 1,
            "Custody should expose only the 15 canonical actions plus serveSys"
        );
    }
}
