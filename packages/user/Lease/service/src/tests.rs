#[cfg(all(test, target_family = "wasm"))]
mod wasm_tests {
    #[psibase::test_case(packages("Lease"))]
    fn package_installs(_chain: psibase::Chain) -> Result<(), psibase::Error> {
        Ok(())
    }
}

#[cfg(test)]
mod unit_tests {
    use crate::domain::{
        validate_late_return, validate_lease_creation, validate_return_finalization,
        validate_settlement_and_compute_split, DEFAULT_PROTOCOL_SAAS_FEE_BPS,
        DEFAULT_RISK_POOL_FEE_BPS,
    };
    use crate::tables::tables::{UsufructLease, STATUS_ACTIVE, STATUS_COMPLETED, STATUS_CREATED};
    use psibase::services::claims::service::TriageReceipt;
    use psibase::{account, AccountNumber, Checksum256};

    fn sample_lease(status: u8) -> UsufructLease {
        UsufructLease {
            lease_id: 1,
            lessor: account!("lessor-1"),
            lessee: account!("lessee-1"),
            token_id: 10,
            nft_id: None,
            duration_sec: 86_400,
            gross_payment: 100_0000.into(),
            payment_token_id: 1,
            start_time: None,
            due_time: None,
            returned_time: None,
            pre_condition_evidence_hash: Checksum256::from([0x11; 32]),
            post_condition_evidence_hash: None,
            status,
            is_progressive_buyout: false,
            buyout_equity_units: 0.into(),
            protocol_saas_fee_bps: DEFAULT_PROTOCOL_SAAS_FEE_BPS,
            risk_pool_fee_bps: DEFAULT_RISK_POOL_FEE_BPS,
            custodian_fee_bps: 200,
            net_owner_amount: 91_0000.into(),
            risk_pool_amount: 4_0000.into(),
            saas_amount: 3_0000.into(),
            custodian_amount: 2_0000.into(),
            settle_immediately: true,
            intent_hash: Checksum256::from([0x77; 32]),
            custodian_account: account!("custodian"),
            charity_sink_account: account!("waqf-sink"),
        }
    }

    fn sample_triage_receipt(case_id: u64, approved: bool, amount: u64) -> TriageReceipt {
        TriageReceipt {
            case_id,
            namespace: account!("lease"),
            approved,
            approved_amount: amount.into(),
            evidence_digests: vec![Checksum256::from([0xbb; 32])],
            deciding_voters: vec![account!("peer1"), account!("peer2")],
            receipt_hash: Checksum256::from([0x99; 32]),
        }
    }

    #[test]
    fn given_valid_lease_params_when_created_and_settled_then_commercial_split_conserves_gross() {
        let pre = Checksum256::from([0xaa; 32]);
        let intent = Checksum256::from([0x77; 32]);
        let split = validate_lease_creation(
            account!("lessee-1"),
            account!("lessor-1"),
            86_400,
            100_0000,
            &pre,
            DEFAULT_PROTOCOL_SAAS_FEE_BPS,
            DEFAULT_RISK_POOL_FEE_BPS,
            account!("custodian"),
            200,
            account!("waqf-sink"),
            &intent,
        );
        assert_eq!(split.saas_amount, 3_0000);
        assert_eq!(split.risk_pool_amount, 4_0000);
        assert_eq!(split.custodian_amount, 2_0000);
        assert_eq!(split.net_owner_amount, 91_0000);
        assert_eq!(
            split.saas_amount + split.risk_pool_amount + split.custodian_amount + split.net_owner_amount,
            100_0000
        );

        let lease = sample_lease(STATUS_CREATED);
        let settled =
            validate_settlement_and_compute_split(&lease, account!("lease"), account!("lease"));
        assert_eq!(settled, split);
    }

    #[test]
    fn given_late_return_with_actual_cost_when_lessee_cosigns_or_claims_receipt_covers_cost_then_accepted() {
        let lease = sample_lease(STATUS_ACTIVE);
        let post = Checksum256::from([0xbb; 32]);

        // Zero actual_cost (only penalty) needs neither co-sign nor triage receipt
        validate_late_return(&lease, lease.lessor, account!("lease"), 0, &post, None, false, None);

        // Positive actual_cost co-signed by lessee succeeds
        validate_late_return(
            &lease,
            lease.lessee,
            account!("lease"),
            25_000,
            &post,
            None,
            true,
            None,
        );

        // Positive actual_cost without lessee co-sign backed by approved Claims TriageReceipt succeeds
        let receipt = sample_triage_receipt(42, true, 30_000);
        validate_late_return(
            &lease,
            lease.lessor,
            account!("lease"),
            25_000,
            &post,
            Some(42),
            false,
            Some(&receipt),
        );
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "Commercial Fee Ceiling Violation")]
    fn given_saas_fee_above_500_bps_when_creating_lease_then_rejected() {
        let _ = validate_lease_creation(
            account!("lessee-1"),
            account!("lessor-1"),
            86_400,
            100_0000,
            &Checksum256::from([0xaa; 32]),
            501,
            DEFAULT_RISK_POOL_FEE_BPS,
            AccountNumber::new(0),
            0,
            account!("waqf-sink"),
            &Checksum256::from([0x77; 32]),
        );
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "PII Guard Violation: intent_hash")]
    fn given_zero_intent_hash_when_creating_lease_then_rejected() {
        let _ = validate_lease_creation(
            account!("lessee-1"),
            account!("lessor-1"),
            86_400,
            100_0000,
            &Checksum256::from([0xaa; 32]),
            DEFAULT_PROTOCOL_SAAS_FEE_BPS,
            DEFAULT_RISK_POOL_FEE_BPS,
            AccountNumber::new(0),
            0,
            account!("waqf-sink"),
            &Checksum256::from([0u8; 32]),
        );
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "claims::submitTriageCase receipt required")]
    fn given_positive_actual_cost_without_lessee_cosign_or_triage_case_then_rejected() {
        let lease = sample_lease(STATUS_ACTIVE);
        validate_late_return(
            &lease,
            lease.lessor,
            account!("lease"),
            25_000,
            &Checksum256::from([0xbb; 32]),
            None,
            false,
            None,
        );
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "lessee_co_signed requires caller to be lease.lessee")]
    fn given_lessor_spoofing_lessee_cosign_when_processing_late_return_then_rejected() {
        let lease = sample_lease(STATUS_ACTIVE);
        validate_late_return(
            &lease,
            lease.lessor,
            account!("lease"),
            25_000,
            &Checksum256::from([0xbb; 32]),
            None,
            true,
            None,
        );
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "Claims TriageReceipt must be approved for at least actual_cost")]
    fn given_underfunded_or_rejected_triage_receipt_when_processing_late_return_then_rejected() {
        let lease = sample_lease(STATUS_ACTIVE);
        let receipt = sample_triage_receipt(42, true, 10_000);
        validate_late_return(
            &lease,
            lease.lessor,
            account!("lease"),
            25_000,
            &Checksum256::from([0xbb; 32]),
            Some(42),
            false,
            Some(&receipt),
        );
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "custodian_account must be set")]
    fn given_nonzero_custodian_fee_and_zero_account_when_creating_lease_then_rejected() {
        let _ = validate_lease_creation(
            account!("lessee-1"),
            account!("lessor-1"),
            86_400,
            100_0000,
            &Checksum256::from([0xaa; 32]),
            DEFAULT_PROTOCOL_SAAS_FEE_BPS,
            DEFAULT_RISK_POOL_FEE_BPS,
            AccountNumber::new(0),
            100,
            account!("waqf-sink"),
            &Checksum256::from([0x77; 32]),
        );
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "already settled")]
    fn given_already_active_lease_when_replaying_settlement_then_rejected() {
        let lease = sample_lease(STATUS_ACTIVE);
        let _ = validate_settlement_and_compute_split(
            &lease,
            account!("lessee-1"),
            account!("lease"),
        );
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "Riba Violation")]
    fn given_lessor_as_charity_sink_when_processing_late_return_then_riba_violation_panics() {
        let mut lease = sample_lease(STATUS_ACTIVE);
        lease.charity_sink_account = lease.lessor;
        validate_late_return(
            &lease,
            lease.lessor,
            account!("lease"),
            0,
            &Checksum256::from([0xbb; 32]),
            None,
            false,
            None,
        );
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "Lease not active")]
    fn given_completed_lease_when_replaying_late_return_then_rejected() {
        let lease = sample_lease(STATUS_COMPLETED);
        validate_return_finalization(
            &lease,
            lease.lessor,
            account!("lease"),
            &Checksum256::from([0xbb; 32]),
        );
    }
}
