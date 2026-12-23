#[cfg(all(test, target_family = "wasm"))]
mod wasm_tests {
    #[psibase::test_case(packages("Escrow"))]
    fn package_installs(_chain: psibase::Chain) -> Result<(), psibase::Error> {
        Ok(())
    }
}

#[cfg(test)]
mod unit_tests {
    use crate::domain::{
        apply_fund_escrow, apply_milestone_release, apply_raise_dispute, apply_tahkim_vote,
        apply_tahkim_vote_outcome, build_validated_contract, parse_ruling,
        plan_escrow_release_transfers, validate_contract_kind, validate_template_registration,
        EscrowSettlementRail, CONTRACT_KIND_ISTISNA, MAX_MILESTONES_PER_CONTRACT,
        RULING_AWARD_CONTRACTOR, RULING_REFUND_FUNDER, RULING_SPLIT, STATUS_DISPUTED,
        STATUS_FUNDED, STATUS_SETTLED,
    };
    use crate::tables::tables::ContractTemplate;
    use psibase::{account, Checksum256};

    fn sample_template() -> ContractTemplate {
        ContractTemplate {
            template_id: 1,
            contract_kind: CONTRACT_KIND_ISTISNA.into(),
            scholar_account: account!("scholar"),
            template_hash: Checksum256::from([0xaa; 32]),
            certificate_hash: Checksum256::from([0xbb; 32]),
            standard_ref: "AAOIFI-11".into(),
            active: true,
        }
    }

    #[test]
    fn given_shariah_reviewer_badge_when_registering_extensible_contract_kinds_then_normalized_and_accepted() {
        for kind in ["ISTISNA", "MUDARABAH", "MURABAHA_WORK", "IJARAH_BUILD", "  SALAM-2026  "] {
            let normalized = validate_template_registration(
                kind,
                account!("scholar"),
                &Checksum256::from([0xaa; 32]),
                &Checksum256::from([0xbb; 32]),
                "AAOIFI-11",
                true,
            );
            assert_eq!(normalized, kind.trim());
        }
        let max_64 = "A".repeat(64);
        assert_eq!(validate_contract_kind(&max_64), max_64);
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "shariah-reviewer")]
    fn given_scholar_without_reviewer_badge_when_registering_template_then_rejected() {
        let _ = validate_template_registration(
            "MURABAHA_WORK",
            account!("unbadged"),
            &Checksum256::from([0xaa; 32]),
            &Checksum256::from([0xbb; 32]),
            "AAOIFI-8",
            false,
        );
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "contract_kind must be 1..=64")]
    fn given_overlong_contract_kind_when_validated_then_rejected() {
        let _ = validate_contract_kind(&"X".repeat(65));
    }

    #[test]
    fn given_scholar_attested_istisna_when_milestones_released_then_escrow_settles_with_receipt() {
        let tpl = sample_template();
        let mut c = build_validated_contract(
            1,
            &tpl,
            &tpl.template_hash,
            account!("buyer"),
            account!("builder"),
            vec![account!("arb1"), account!("arb2"), account!("arb3")],
            vec![40_000, 60_000],
            Checksum256::from([0xcc; 32]),
            1,
            "SELF_CUSTODY".into(),
            None,
            Checksum256::from([0xee; 32]),
        );
        let rail = apply_fund_escrow(&mut c, account!("buyer"));
        assert_eq!(rail, EscrowSettlementRail::TokensSelfCustody);
        assert_eq!(c.status, STATUS_FUNDED);

        let ev1 = Checksum256::from([0x01; 32]);
        let r1 = apply_milestone_release(&mut c, account!("buyer"), &ev1);
        assert_ne!(r1, Checksum256::from([0u8; 32]));
        assert_eq!(c.released_amount, 40_000);
        assert_eq!(c.milestone_evidence_hashes, vec![ev1]);
        assert_eq!(c.status, STATUS_FUNDED);

        let transfer1 = plan_escrow_release_transfers(&c, 40_000, 0);
        assert_eq!(transfer1.rail, EscrowSettlementRail::TokensSelfCustody);
        assert_eq!(transfer1.contractor_recipient, Some((account!("builder"), 40_000)));
        assert_eq!(transfer1.funder_refund, None);

        let ev2 = Checksum256::from([0x02; 32]);
        let r2 = apply_milestone_release(&mut c, account!("buyer"), &ev2);
        assert_ne!(r2, r1);
        assert_eq!(c.released_amount, 100_000);
        assert_eq!(c.milestone_evidence_hashes.len(), 2);
        assert_eq!(c.status, STATUS_SETTLED);
    }

    #[test]
    fn given_five_arbitrator_panel_with_wadiah_custody_when_strict_majority_decides_then_custody_release_planned() {
        let tpl = sample_template();
        let mut c = build_validated_contract(
            2,
            &tpl,
            &tpl.template_hash,
            account!("buyer"),
            account!("builder"),
            vec![
                account!("arb1"),
                account!("arb2"),
                account!("arb3"),
                account!("arb4"),
                account!("arb5"),
            ],
            vec![40_000, 60_000],
            Checksum256::from([0xcc; 32]),
            7,
            "WADIAH_TRUST".into(),
            Some(account!("amin")),
            Checksum256::from([0xef; 32]),
        );
        let rail = apply_fund_escrow(&mut c, account!("buyer"));
        assert_eq!(
            rail,
            EscrowSettlementRail::CustodyAmanah {
                custodian: account!("amin"),
            }
        );
        let _ = apply_milestone_release(&mut c, account!("buyer"), &Checksum256::from([0x01; 32]));

        let mut d = apply_raise_dispute(&mut c, account!("builder"), Checksum256::from([0xdd; 32]));
        assert_eq!(c.status, STATUS_DISPUTED);

        let split = parse_ruling(RULING_SPLIT, 20_000, 40_000);
        // 2 votes out of 5 is NOT a strict majority (requires 3)
        assert!(apply_tahkim_vote_outcome(&mut c, &mut d, account!("arb1"), split.clone()).is_none());
        assert!(apply_tahkim_vote_outcome(&mut c, &mut d, account!("arb2"), split.clone()).is_none());
        // Dissenting vote does not prevent majority
        assert!(apply_tahkim_vote_outcome(
            &mut c,
            &mut d,
            account!("arb3"),
            parse_ruling(RULING_REFUND_FUNDER, 0, 0)
        )
        .is_none());
        // 3rd matching vote settles remaining escrow
        let outcome = apply_tahkim_vote_outcome(&mut c, &mut d, account!("arb4"), split)
            .expect("3-of-5 strict majority settles award");
        assert_eq!(outcome.contractor_payout, 40_000);
        assert_eq!(outcome.funder_refund, 20_000);
        assert!(d.resolved);
        assert_eq!(c.status, STATUS_SETTLED);
        assert_eq!(c.released_amount, 80_000);
        assert_eq!(c.refunded_amount, 20_000);
        assert_eq!(c.released_amount + c.refunded_amount, c.total_escrow);

        let transfer = plan_escrow_release_transfers(
            &c,
            outcome.contractor_payout,
            outcome.funder_refund,
        );
        assert_eq!(
            transfer.rail,
            EscrowSettlementRail::CustodyAmanah {
                custodian: account!("amin"),
            }
        );
        assert_eq!(transfer.token_id, 7);
        assert_eq!(transfer.contractor_recipient, Some((account!("builder"), 40_000)));
        assert_eq!(transfer.funder_refund, Some((account!("buyer"), 20_000)));
    }

    #[test]
    fn given_disputed_contract_when_panel_awards_contractor_or_refunds_funder_then_settles_exact_remaining() {
        let tpl = sample_template();
        for (cid, kind, exp_rel, exp_ref) in [
            (10, RULING_AWARD_CONTRACTOR, 50_000, 0),
            (11, RULING_REFUND_FUNDER, 0, 50_000),
        ] {
            let mut c = build_validated_contract(
                cid,
                &tpl,
                &tpl.template_hash,
                account!("buyer"),
                account!("builder"),
                vec![account!("arb1"), account!("arb2"), account!("arb3")],
                vec![50_000],
                Checksum256::from([0xcc; 32]),
                1,
                "SELF_CUSTODY".into(),
                None,
                Checksum256::from([0xab; 32]),
            );
            let _ = apply_fund_escrow(&mut c, account!("buyer"));
            let mut d = apply_raise_dispute(&mut c, account!("buyer"), Checksum256::from([0xdd; 32]));
            let ruling = parse_ruling(kind, 0, 0);
            assert!(apply_tahkim_vote(&mut c, &mut d, account!("arb1"), ruling.clone()).is_none());
            assert!(apply_tahkim_vote(&mut c, &mut d, account!("arb3"), ruling).is_some());
            assert_eq!(c.released_amount, exp_rel);
            assert_eq!(c.refunded_amount, exp_ref);
            assert_eq!(c.status, STATUS_SETTLED);
        }
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "PII Guard Violation: intent_hash")]
    fn given_zero_intent_hash_when_creating_contract_then_rejected() {
        let tpl = sample_template();
        let _ = build_validated_contract(
            12,
            &tpl,
            &tpl.template_hash,
            account!("buyer"),
            account!("builder"),
            vec![account!("arb1"), account!("arb2"), account!("arb3")],
            vec![50_000],
            Checksum256::from([0xcc; 32]),
            1,
            "SELF_CUSTODY".into(),
            None,
            Checksum256::from([0u8; 32]),
        );
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "Invalid tahkim arbitrator panel")]
    fn given_even_arbitrator_panel_when_creating_contract_then_rejected() {
        let tpl = sample_template();
        let _ = build_validated_contract(
            13,
            &tpl,
            &tpl.template_hash,
            account!("buyer"),
            account!("builder"),
            vec![
                account!("arb1"),
                account!("arb2"),
                account!("arb3"),
                account!("arb4"),
            ],
            vec![50_000],
            Checksum256::from([0xcc; 32]),
            1,
            "SELF_CUSTODY".into(),
            None,
            Checksum256::from([0xab; 32]),
        );
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "custodian account is required")]
    fn given_wadiah_trust_without_custodian_when_creating_contract_then_rejected() {
        let tpl = sample_template();
        let _ = build_validated_contract(
            14,
            &tpl,
            &tpl.template_hash,
            account!("buyer"),
            account!("builder"),
            vec![account!("arb1"), account!("arb2"), account!("arb3")],
            vec![50_000],
            Checksum256::from([0xcc; 32]),
            1,
            "WADIAH_TRUST".into(),
            None,
            Checksum256::from([0xab; 32]),
        );
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "Milestone release blocked")]
    fn given_disputed_contract_when_funder_attempts_unilateral_release_then_blocked() {
        let tpl = sample_template();
        let mut c = build_validated_contract(
            3,
            &tpl,
            &tpl.template_hash,
            account!("buyer"),
            account!("builder"),
            vec![account!("arb1"), account!("arb2"), account!("arb3")],
            vec![50_000],
            Checksum256::from([0xcc; 32]),
            1,
            "SELF_CUSTODY".into(),
            None,
            Checksum256::from([0xab; 32]),
        );
        c.status = STATUS_FUNDED.into();
        let _ = apply_raise_dispute(&mut c, account!("buyer"), Checksum256::from([0xdd; 32]));
        let _ = apply_milestone_release(&mut c, account!("buyer"), &Checksum256::from([0x01; 32]));
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "Scholar template attestation verification failed")]
    fn given_revoked_template_when_creating_contract_then_rejected() {
        let mut tpl = sample_template();
        tpl.active = false;
        let _ = build_validated_contract(
            4,
            &tpl,
            &tpl.template_hash,
            account!("buyer"),
            account!("builder"),
            vec![account!("arb1"), account!("arb2"), account!("arb3")],
            vec![50_000],
            Checksum256::from([0xcc; 32]),
            1,
            "SELF_CUSTODY".into(),
            None,
            Checksum256::from([0xab; 32]),
        );
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "milestone_amounts cannot exceed")]
    fn given_excessive_milestone_count_when_creating_contract_then_rejected_to_prevent_entry_id_collision() {
        let tpl = sample_template();
        let _ = build_validated_contract(
            5,
            &tpl,
            &tpl.template_hash,
            account!("buyer"),
            account!("builder"),
            vec![account!("arb1"), account!("arb2"), account!("arb3")],
            vec![1; MAX_MILESTONES_PER_CONTRACT + 1],
            Checksum256::from([0xcc; 32]),
            1,
            "SELF_CUSTODY".into(),
            None,
            Checksum256::from([0xab; 32]),
        );
    }
}
