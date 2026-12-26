//! Shared vertical-agnostic protocol primitives and composable governance engines
//! reused across all Muabase Wasm services:
//! - Kernel primitives: cryptographic digests & VeriTrie leaf hashing (`codec`),
//!   zero-PII commitment guards & exact integer splits (`validation`), double-entry
//!   conservation ledger (`ledger`), selective-disclosure envelopes (`privacy`),
//!   private-by-default table view gates & ABI schemas (`views`), zero-RLS live SQL
//!   parser/authorizer/executor (`sql`), WebAuthn P-256 passkeys (`webauthn`), and
//!   anti-Sybil sponsored quotas (`sponsorship`).
//! - Composable governance & receipt engines: tenant-isolated 2-witness *Bayyinah*
//!   evidence attestation (`attestation`), *k*-of-*n* bounded triage (`triage`),
//!   Schulze Condorcet pairwise artifact ranking (`condorcet`), and active-member
//!   quorum / compliance policy hooks (`compliance`).

pub mod attestation;
pub mod codec;
pub mod compliance;
pub mod condorcet;
pub mod custody;
pub mod groups;
pub mod intent;
pub mod ledger;
pub mod privacy;
pub mod sponsorship;
pub mod sql;
pub mod triage;
pub mod validation;
pub mod views;
pub mod webauthn;

pub use attestation::{
    apply_evidence_witness, build_attestation_receipt, ensure_unique_subject_digest,
    propose_evidence_attestation, validate_bounty_payout_params, validate_witness_credentials,
    verify_evidence_quorum, AttestationReceipt, EvidenceAttestation, MIN_EVIDENCE_WITNESS_QUORUM,
};
pub use codec::{
    from_hex, from_hex_fixed, sha256_bytes, to_hex, veritrie_leaf_hash, VERITRIE_LEAF_DOMAIN_TAG,
    VERITRIE_VALUE_TAG_BYTES,
};
pub use compliance::{record_active_member_approval, CompliancePolicy, ReviewerAttestation};
pub use condorcet::{
    create_ranking_round, finalize_ranking_round, record_pairwise_ballot, PairwiseBallot,
    RankedCandidate, RankingReceipt, RankingRound,
};
pub use custody::{
    approve_recovery_request, assert_solvent_for_inflow_or_fee, build_prudential_snapshot,
    build_recovery_request, evaluate_optimistic_challenge, evaluate_solvency,
    execute_recovery_request, purify_float_interest, validate_compartment_transfer,
    validate_proof_receipt_envelope, validate_shura_custody_policy, AttestationEvidenceKind,
    ChallengeOutcome, CompartmentKind, CompartmentLedger, ProofReceiptEnvelope,
    PrudentialSnapshot, RecoveryKind, RecoveryRequest, RecoveryRole, ReserveAttestation,
    ShuraCustodyPolicy, SolvencyStatus, PROOF_RECEIPT_VERSION,
};
pub use groups::{
    apply_delegate_vote, apply_recall_vote, gmp_partition, normalize_circle_bounds,
    partition_default_circles, resolve_scoped_policy_circle, validate_circle_params,
    validate_delegate_opt_in, validate_group_params, validate_recall_proposal, CircleLifecycle,
    CircleStatus, DEFAULT_MAX_CIRCLE_SIZE, DEFAULT_MIN_CIRCLE_SIZE, DEFAULT_VIDEO_PARTITION_SIZES,
    MAX_CIRCLE_SIZE_HARD_CAP, MAX_CONCENTRIC_DEPTH, MIN_RECALL_QUORUM,
};
pub use intent::{
    build_intent_preview, canonical_intent_payload, compute_intent_hash, verify_action_intent_ack,
    verify_intent_ack, CanonicalIntentV1, CustodyMode, IntentFlowLine, IntentPreview,
    ReversibilityKind, TrustTier, INTENT_SPEC_VERSION,
};
pub use ledger::{JournalEntry, JournalLine};
pub use privacy::{
    compute_salted_commitment, SelectiveDisclosureEnvelope, ViewKeyGrant, PRIVACY_ENVELOPE_VERSION,
};
pub use sponsorship::{
    authorize_sponsored_usage, configure_sponsor_policy, SponsorAccountUsage, SponsorPolicy,
};
pub use sql::{
    authorize_live_sql, execute_live_sql, execute_live_sql_on_rows, execute_live_sql_paged,
    parse_live_sql, referenced_tables, select_best_index, LiveSqlError, LiveSqlPage, LiveSqlQuery,
    SqlAggregate, SqlAggregateFunc, SqlColumnRef, SqlCompareOp, SqlExpr, SqlJoin, SqlJoinKind,
    SqlLiteral, SqlOrderBy, SqlProjection, SqlSelectItem, SqlSource, LIVE_SQL_VERSION,
    MAX_LIVE_SQL_GROUPS, MAX_LIVE_SQL_JOINS,
};
pub use triage::{
    apply_triage_vote, build_triage_receipt, create_triage_case, TriageCase, TriageReceipt,
    TriageStatus, MIN_TRIAGE_QUORUM,
};
pub use validation::{
    compute_commercial_split, compute_fixed_point_vested, compute_governed_commercial_split,
    next_seq_id, parse_non_zero_digest_hex, validate_custodian_fee, validate_iso_country_code,
    validate_non_zero_digest, CommercialSplit, BPS_DENOMINATOR, CANONICAL_CHARITY_SINK,
    CANONICAL_PLATFORM_ACCOUNT, CANONICAL_RISK_POOL_ACCOUNT, DEFAULT_RISK_POOL_FEE_BPS,
    DEFAULT_SAAS_FEE_BPS, MAX_GOVERNED_SAAS_FEE_BPS, MIN_TANGIBLE_RATIO_BPS,
};
pub use views::{
    diff_service_abi, AbiChange, AbiDiffKind, AbiDiffReport, AccessError, ActionAbi, FieldAbi,
    IndexAbi, ScalarType, ServiceAbiSchema, TableAbi, TableAccessGate, TableVisibility, ViewAbi,
    ViewContext, SERVICE_ABI_VERSION,
};
pub use webauthn::{
    encode_base64url_no_pad, is_consequential_service, register_passkey_policy,
    register_session_key_grant, validate_p256_spki, validate_session_key_authorization,
    validate_webauthn_assertion, PasskeyRegistration, SessionKeyGrant, SessionOriginKind,
    VerifiedWebAuthnEnvelope, WebAuthnAssertion, CONSEQUENTIAL_CANONICAL_SERVICES,
    MAX_SESSION_TTL_SEC, MIN_AUTH_DATA_LEN, P256_SPKI_DER_LEN, P256_SPKI_PREFIX, WEBAUTHN_FLAG_UP,
    WEBAUTHN_FLAG_UV,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn given_hex_and_digest_guards_when_validated_then_accepts_canonical_and_rejects_malformed_or_zero() {
        let digest = sha256_bytes(b"beneficiary-packet-1");
        let hex = to_hex(&digest);
        assert_eq!(parse_non_zero_digest_hex(&hex, "commitment").unwrap(), digest);
        assert_eq!(
            parse_non_zero_digest_hex(&format!("0x{hex}"), "commitment").unwrap(),
            digest
        );
        assert_eq!(
            parse_non_zero_digest_hex(&format!("0X{}", hex.to_uppercase()), "commitment").unwrap(),
            digest
        );

        assert!(validate_non_zero_digest(&[0u8; 32], "commitment").is_err());
        assert!(parse_non_zero_digest_hex(&"0".repeat(64), "commitment").is_err());
        assert!(parse_non_zero_digest_hex("0x123", "commitment").is_err());
        assert!(parse_non_zero_digest_hex("Amina Qirimli", "commitment").is_err());

        assert!(validate_iso_country_code("TR", "corridor").is_ok());
        assert!(validate_iso_country_code("tr", "corridor").is_err());
        assert!(validate_iso_country_code("TUR", "corridor").is_err());
        assert!(validate_iso_country_code("T1", "corridor").is_err());

        assert!(validate_custodian_fee(0, 0).is_ok());
        assert!(validate_custodian_fee(150, 42).is_ok());
        assert!(validate_custodian_fee(150, 0).is_err());

        assert_eq!(next_seq_id(0).unwrap(), 1);
        assert!(next_seq_id(u64::MAX).is_err());
    }

    #[test]
    fn given_commercial_gross_amount_when_split_computed_then_conserves_exact_total_without_u64_overflow() {
        let split = compute_commercial_split(1_001, 300, 400, 0).unwrap();
        assert_eq!(split.saas_amount, 30);
        assert_eq!(split.risk_pool_amount, 40);
        assert_eq!(split.custodian_amount, 0);
        assert_eq!(split.net_owner_amount, 931);
        assert_eq!(
            split.net_owner_amount
                + split.risk_pool_amount
                + split.saas_amount
                + split.custodian_amount,
            1_001
        );

        // Overflow-safe even at u64::MAX
        let huge = compute_commercial_split(u64::MAX, 300, 400, 100).unwrap();
        assert_eq!(
            (huge.net_owner_amount as u128)
                + (huge.risk_pool_amount as u128)
                + (huge.saas_amount as u128)
                + (huge.custodian_amount as u128),
            u64::MAX as u128
        );

        assert!(compute_commercial_split(0, 300, 400, 0).is_err());
        assert!(compute_commercial_split(10_000, 5_000, 5_000, 0).is_err());
    }

    #[test]
    fn given_double_entry_journal_when_balanced_then_conserves_and_emits_veritrie_receipt_hash() {
        let entry = JournalEntry::transfer(
            7,
            "zakat_fuqara",
            "corridor-pool",
            "bridge-tr",
            100_000,
            [0x11; 32],
        )
        .unwrap();
        assert!(entry.validate_balanced().is_ok());
        let h1 = entry.receipt_leaf_hash("receipt/corridor").unwrap();
        let h2 = entry.receipt_leaf_hash("receipt/corridor").unwrap();
        assert_eq!(h1, h2);
        assert_ne!(h1, [0u8; 32]);

        // Fan-out omits zero legs and rejects zero commitment or overflow
        let fan = JournalEntry::fan_out(
            9,
            "corridor:TR",
            "donor:ali",
            &[("bridge:0x1".into(), 100_000), ("ops:0x2".into(), 0)],
            [0x22; 32],
        )
        .unwrap();
        assert_eq!(fan.lines.len(), 2);
        assert!(JournalEntry::transfer(10, "x", "a", "b", 100, [0u8; 32]).is_err());
        assert!(JournalEntry::transfer(11, "x", "a", "b", u64::MAX, [0x11; 32]).is_err());

        let unbalanced = JournalEntry {
            entry_id: 8,
            category: "zakat_fuqara".into(),
            lines: vec![
                JournalLine { account: "corridor-pool".into(), delta: -100_000 },
                JournalLine { account: "bridge-tr".into(), delta: 99_000 },
            ],
            commitment_hash: [0x11; 32],
        };
        assert!(unbalanced.validate_balanced().is_err());
    }

    #[test]
    fn given_compliance_policy_and_scholar_attestation_when_enforced_then_violations_fail_deterministically() {
        let tpl = sha256_bytes(b"istisna-milestone-v1");
        let att = ReviewerAttestation {
            reviewer_account: "shariah-brd".into(),
            template_hash: tpl,
            certificate_hash: sha256_bytes(b"aaoifi-cert-2026"),
            standard_ref: "AAOIFI-11".into(),
            revoked: false,
        };
        assert!(att.validate_active(&tpl).is_ok());
        assert!(att.validate_active(&[0xaa; 32]).is_err());

        let mut revoked_att = att.clone();
        revoked_att.revoked = true;
        assert!(revoked_att.validate_active(&tpl).is_err());

        let mut empty_ref_att = att;
        empty_ref_att.standard_ref = "   ".into();
        assert!(empty_ref_att.validate_active(&tpl).is_err());

        let policy = CompliancePolicy {
            max_single_disbursement: 500_000,
            allowed_categories: vec!["scholarship".into(), "utility".into()],
            allowlist_recipients: vec!["masjid-ops".into()],
            require_zero_fee_tamlik: true,
        };
        assert!(policy.validate_disbursement("masjid-ops", "scholarship", 250_000, 0).is_ok());
        assert!(policy.validate_disbursement("masjid-ops", "scholarship", 250_000, 1).is_err());
        assert!(policy.validate_disbursement("masjid-ops", "unapproved", 10_000, 0).is_err());
        assert!(policy.validate_disbursement("masjid-ops", "utility", 600_000, 0).is_err());
        assert!(policy.validate_disbursement("outsider", "utility", 10_000, 0).is_err());

        // Active-board quorum counting ignores rotated-out and excluded seats
        let board = vec!["chair", "treas2", "trustee"];
        let mut approvals = vec!["treas_rotated"];
        assert!(record_active_member_approval(&board, &mut approvals, "outsider", None, 2).is_err());
        assert!(record_active_member_approval(&board, &mut approvals, "chair", Some(&"chair"), 2).is_err());
        assert!(!record_active_member_approval(&board, &mut approvals, "chair", None, 2).unwrap());
        assert!(record_active_member_approval(&board, &mut approvals, "chair", None, 2).is_err());
        assert!(record_active_member_approval(&board, &mut approvals, "treas2", None, 2).unwrap());
    }

    #[test]
    fn given_selective_disclosure_envelope_when_opened_with_view_key_then_pii_matches_commitment_and_tampering_fails() {
        let pii = br#"{"beneficiary":"Amina Q.","iban":"TR0012345"}"#;
        let salt = [0x42u8; 32];
        let content_key = [0x77u8; 32];
        let nonce = [0x99u8; 16];
        let auditor_secret = [0x12u8; 32];
        let wrong_secret = [0x34u8; 32];

        let env = SelectiveDisclosureEnvelope::seal(
            pii,
            &salt,
            &content_key,
            &nonce,
            &[("auditor-1", auditor_secret)],
        );
        let serialized = serde_json::to_string(&env).unwrap();
        assert!(!serialized.contains("Amina"));
        assert!(!serialized.contains("TR0012345"));

        let opened = env.open_for_viewer("auditor-1", &auditor_secret).unwrap();
        assert_eq!(opened, pii);

        assert!(env.open_for_viewer("auditor-1", &wrong_secret).is_err());
        assert!(env.open_for_viewer("random-user", &auditor_secret).is_err());

        let mut tampered_ct = env.clone();
        tampered_ct.ciphertext_hex.replace_range(0..2, "ff");
        assert!(tampered_ct.open_for_viewer("auditor-1", &auditor_secret).is_err());

        let mut bad_ver = env;
        bad_ver.version = "muabase.privacy.v99".into();
        assert!(bad_ver.open_for_viewer("auditor-1", &auditor_secret).is_err());
    }

    #[test]
    fn given_triage_case_when_voted_by_independent_peers_then_clamps_to_min_and_emits_receipt() {
        // Rejects quorum < 2, empty evidence, zero digest, or zero cap
        assert!(create_triage_case(1, "rental-app", "alice", vec!["bob".into()], vec![[0x11; 32]], 50_000, 1).is_err());
        assert!(create_triage_case(1, "rental-app", "alice", vec!["bob".into()], vec![], 50_000, 2).is_err());
        assert!(create_triage_case(1, "rental-app", "alice", vec!["bob".into()], vec![[0u8; 32]], 50_000, 2).is_err());
        assert!(create_triage_case(1, "rental-app", "alice", vec!["bob".into()], vec![[0x11; 32]], 0, 2).is_err());

        let case = create_triage_case(
            7,
            "rental-app",
            "alice",
            vec!["bob".into()],
            vec![[0x11; 32], [0x22; 32]],
            50_000,
            2,
        )
        .unwrap();

        // Conflict recusal: proposer & counterparty cannot vote
        assert!(apply_triage_vote(case.clone(), "alice", true, 40_000).is_err());
        assert!(apply_triage_vote(case.clone(), "bob", false, 0).is_err());
        // Cap bound enforced
        assert!(apply_triage_vote(case.clone(), "peer1", true, 50_001).is_err());
        assert!(apply_triage_vote(case.clone(), "peer1", true, 0).is_err());

        let (c1, r1) = apply_triage_vote(case, "peer1", true, 45_000).unwrap();
        assert_eq!(c1.status, TriageStatus::Pending);
        assert!(r1.is_none());
        // Double-vote rejected
        assert!(apply_triage_vote(c1.clone(), "peer1", true, 40_000).is_err());

        let (c2, r2) = apply_triage_vote(c1, "peer2", true, 40_000).unwrap();
        assert_eq!(c2.status, TriageStatus::Approved);
        assert_eq!(c2.approved_amount, 40_000);
        let receipt = r2.expect("finalizing vote emits TriageReceipt");
        assert!(receipt.approved);
        assert_eq!(receipt.namespace, "rental-app");
        assert_eq!(receipt.approved_amount, 40_000);
        assert_ne!(receipt.receipt_hash, [0u8; 32]);
        // Post-finalization vote rejected
        assert!(apply_triage_vote(c2, "peer3", true, 30_000).is_err());
    }

    #[test]
    fn given_evidence_attestation_when_two_qualified_witnesses_attest_then_quorum_receipt_passes() {
        let digest = sha256_bytes(b"halal-batch-409");
        assert!(propose_evidence_attestation(
            1,
            "halal-trace",
            "producer",
            digest,
            None,
            Some("food-auditor".into()),
            1,
            vec![],
        )
        .is_err());

        let att = propose_evidence_attestation(
            1,
            "halal-trace",
            "producer",
            digest,
            Some(sha256_bytes(b"batch-schema-v1")),
            Some("food-auditor".into()),
            2,
            vec!["distributor".into()],
        )
        .unwrap();

        // Recusal, wrong badge, inactive badge, and wrong digest all fail
        assert!(apply_evidence_witness(att.clone(), "producer", &digest, "food-auditor", true).is_err());
        assert!(apply_evidence_witness(att.clone(), "distributor", &digest, "food-auditor", true).is_err());
        assert!(apply_evidence_witness(att.clone(), "aud1", &digest, "wrong-badge", true).is_err());
        assert!(apply_evidence_witness(att.clone(), "aud1", &digest, "food-auditor", false).is_err());
        assert!(apply_evidence_witness(att.clone(), "aud1", &[0x99; 32], "food-auditor", true).is_err());

        let (a1, r1) = apply_evidence_witness(att, "aud1", &digest, "food-auditor", true).unwrap();
        assert!(r1.is_none());
        assert!(verify_evidence_quorum(&a1, "halal-trace", &digest).is_err());

        let (a2, r2) = apply_evidence_witness(a1, "aud2", &digest, "food-auditor", true).unwrap();
        let receipt = r2.expect("second witness satisfies quorum and emits receipt");
        assert_eq!(receipt.namespace, "halal-trace");
        assert_ne!(receipt.receipt_hash, [0u8; 32]);
        assert!(verify_evidence_quorum(&a2, "halal-trace", &digest).is_ok());
        // Cross-namespace verification rejected
        assert!(verify_evidence_quorum(&a2, "other-app", &digest).is_err());
        // Replay of duplicate (namespace, subject_digest) rejected
        assert!(ensure_unique_subject_digest(false, "halal-trace").is_ok());
        assert!(ensure_unique_subject_digest(true, "halal-trace").is_err());

        // Quorum-gated bounty payout validation rejects zero amount, zero digest, empty vault, or replay
        assert!(validate_bounty_payout_params(7, "evm_safe", "0xsafe", 250_000, &digest, false).is_ok());
        assert!(validate_bounty_payout_params(7, "evm_safe", "0xsafe", 250_000, &digest, true).is_err());
        assert!(validate_bounty_payout_params(0, "evm_safe", "0xsafe", 250_000, &digest, false).is_err());
        assert!(validate_bounty_payout_params(7, "evm_safe", "   ", 250_000, &digest, false).is_err());
        assert!(validate_bounty_payout_params(7, "evm_safe", "0xsafe", 0, &digest, false).is_err());
        assert!(validate_bounty_payout_params(7, "evm_safe", "0xsafe", 250_000, &[0u8; 32], false).is_err());
        // Direct validate_witness_credentials checks (covering staged-tx require_active_badge_always)
        assert!(validate_witness_credentials(None, "master_appraiser", false, false).is_ok());
        assert_eq!(
            validate_witness_credentials(None, "master_appraiser", false, true).unwrap_err(),
            "Witness does not hold an active domain badge: master_appraiser"
        );
        assert_eq!(
            validate_witness_credentials(Some("master_appraiser"), "wrong", true, true).unwrap_err(),
            "Witness must attest with the required domain badge: master_appraiser"
        );
    }

    #[test]
    fn given_condorcet_ranking_round_when_ballots_recorded_then_schulze_resolves_deterministic_receipt() {
        let a = sha256_bytes(b"proposal-a");
        let b = sha256_bytes(b"proposal-b");
        let c = sha256_bytes(b"proposal-c");

        // Rejects <2 candidates or duplicate candidates
        assert!(create_ranking_round(1, "grants", "board", vec![a], vec![], None).is_err());
        assert!(create_ranking_round(1, "grants", "board", vec![a, a], vec![], None).is_err());

        let round = create_ranking_round(
            1,
            "grants",
            "board",
            vec![a, b, c],
            vec!["applicant".into()],
            Some("grant-reviewer".into()),
        )
        .unwrap();

        // Recusal and self-comparison fail
        assert!(record_pairwise_ballot(round.clone(), "applicant", a, b, None).is_err());
        assert!(record_pairwise_ballot(round.clone(), "v1", a, a, None).is_err());

        // Strong Condorcet winner A beats B (3-0) and C (2-1); B beats C (2-1)
        let mut r = record_pairwise_ballot(round, "v1", a, b, None).unwrap();
        // Duplicate voter pair fails even in reverse order
        assert!(record_pairwise_ballot(r.clone(), "v1", b, a, None).is_err());
        r = record_pairwise_ballot(r, "v2", a, b, None).unwrap();
        r = record_pairwise_ballot(r, "v3", a, b, None).unwrap();
        r = record_pairwise_ballot(r, "v1", a, c, None).unwrap();
        r = record_pairwise_ballot(r, "v2", a, c, None).unwrap();
        r = record_pairwise_ballot(r, "v3", c, a, None).unwrap();
        r = record_pairwise_ballot(r, "v1", b, c, None).unwrap();
        r = record_pairwise_ballot(r, "v2", b, c, None).unwrap();
        r = record_pairwise_ballot(r, "v3", c, b, None).unwrap();

        let (finalized, receipt) = finalize_ranking_round(r).unwrap();
        assert!(finalized.finalized);
        assert_eq!(receipt.namespace, "grants");
        assert_eq!(receipt.total_ballots, 9);
        assert_eq!(receipt.rankings[0].candidate_digest, a);
        assert_eq!(receipt.rankings[0].rank, 1);
        assert_eq!(receipt.rankings[1].candidate_digest, b);
        assert_eq!(receipt.rankings[1].rank, 2);
        assert_eq!(receipt.rankings[2].candidate_digest, c);
        assert_eq!(receipt.rankings[2].rank, 3);
        assert_ne!(receipt.receipt_hash, [0u8; 32]);
    }

    #[test]
    fn given_webauthn_passkey_when_verifying_assertion_then_enforces_challenge_rpid_scope_and_sign_count() {
        let mut spki = P256_SPKI_PREFIX.to_vec();
        spki.push(0x04);
        spki.extend_from_slice(&[0xab; 64]);
        let cred_hash = sha256_bytes(b"cred-passkey-1");
        let rp_hash = sha256_bytes(b"waqf.muabase.org");
        let tx_hash = sha256_bytes(b"staged-tx-propose-42");

        // Self-recovery, bad SPKI, or empty scope rejected
        assert!(register_passkey_policy("alice", cred_hash, rp_hash, spki.clone(), vec!["staged-tx".into()], "alice", false).is_err());
        assert!(register_passkey_policy("alice", cred_hash, rp_hash, vec![0u8; 10], vec!["staged-tx".into()], "board", false).is_err());
        assert!(register_passkey_policy("alice", cred_hash, rp_hash, spki.clone(), vec![], "board", false).is_err());

        let mut reg = register_passkey_policy(
            "alice",
            cred_hash,
            rp_hash,
            spki,
            vec!["staged-tx".into(), "evals".into()],
            "board-recover",
            false,
        )
        .unwrap();

        let build_assertion = |rp: [u8; 32], flags: u8, sign_count: u32, challenge_bytes: &[u8; 32], origin: &str| {
            let mut auth_data = Vec::with_capacity(37);
            auth_data.extend_from_slice(&rp);
            auth_data.push(flags);
            auth_data.extend_from_slice(&sign_count.to_be_bytes());
            let client_data_json = format!(
                r#"{{"type":"webauthn.get","challenge":"{}","origin":"{}"}}"#,
                encode_base64url_no_pad(challenge_bytes),
                origin
            )
            .into_bytes();
            WebAuthnAssertion {
                credential_id_hash: cred_hash,
                authenticator_data: auth_data,
                client_data_json,
            }
        };

        // Synced passkey (signCount 0 -> 0) succeeds for allowed service
        let synced = build_assertion(rp_hash, WEBAUTHN_FLAG_UP | WEBAUTHN_FLAG_UV, 0, &tx_hash, "https://waqf.muabase.org");
        let v0 = validate_webauthn_assertion(&reg, &synced, "staged-tx", &tx_hash, Some("https://waqf.muabase.org")).unwrap();
        assert_eq!(v0.new_sign_count, 0);
        assert!(v0.user_verified);
        assert_ne!(v0.signed_digest, [0u8; 32]);

        // Hardware authenticator monotonic bump (0 -> 5) succeeds, then rollback (5 -> 5) reverts
        let hw1 = build_assertion(rp_hash, WEBAUTHN_FLAG_UP, 5, &tx_hash, "https://waqf.muabase.org");
        let v1 = validate_webauthn_assertion(&reg, &hw1, "evals", &tx_hash, None).unwrap();
        reg.sign_count = v1.new_sign_count;
        assert!(validate_webauthn_assertion(&reg, &hw1, "evals", &tx_hash, None).is_err());

        // Disallowed service, wrong rpIdHash, wrong challenge, missing UP flag, wrong origin all revert
        let hw2 = build_assertion(rp_hash, WEBAUTHN_FLAG_UP, 6, &tx_hash, "https://waqf.muabase.org");
        assert!(validate_webauthn_assertion(&reg, &hw2, "tokens", &tx_hash, None).is_err());
        assert!(validate_webauthn_assertion(&reg, &hw2, "staged-tx", &tx_hash, Some("https://evil.example")).is_err());
        let bad_rp = build_assertion([0x99; 32], WEBAUTHN_FLAG_UP, 6, &tx_hash, "https://waqf.muabase.org");
        assert!(validate_webauthn_assertion(&reg, &bad_rp, "staged-tx", &tx_hash, None).is_err());
        let bad_up = build_assertion(rp_hash, 0x00, 6, &tx_hash, "https://waqf.muabase.org");
        assert!(validate_webauthn_assertion(&reg, &bad_up, "staged-tx", &tx_hash, None).is_err());
        let bad_chal = build_assertion(rp_hash, WEBAUTHN_FLAG_UP, 6, &[0x77; 32], "https://waqf.muabase.org");
        assert!(validate_webauthn_assertion(&reg, &bad_chal, "staged-tx", &tx_hash, None).is_err());
    }

    #[test]
    fn given_sponsor_policy_when_enforcing_quotas_then_allows_badged_or_voucher_members_and_blocks_sybil_drain() {
        // Open anonymous faucet (neither badge nor voucher) rejected
        assert!(configure_sponsor_policy(
            "waqf",
            None,
            false,
            vec!["staged-tx::attestEvidence".into()],
            5,
            1_000_000,
            16_384,
            3600,
            5_000_000,
            20_000_000,
        )
        .is_err());

        let policy = configure_sponsor_policy(
            "waqf",
            Some("contributor".into()),
            true,
            vec![
                "staged-tx::proposeEvidenceAttestation".into(),
                "evals::recordPairwiseVote".into(),
            ],
            2,
            1_000_000,
            8_192,
            3_600,
            2_500_000,
            3_000_000,
        )
        .unwrap();

        // Unbadged account without voucher rejected
        assert!(authorize_sponsored_usage(
            policy.clone(),
            None,
            "sybil",
            "evals::recordPairwiseVote",
            false,
            false,
            400_000,
            1024,
            7_200,
        )
        .is_err());

        // Disallowed action rejected even with badge
        assert!(authorize_sponsored_usage(
            policy.clone(),
            None,
            "alice",
            "tokens::credit",
            true,
            false,
            400_000,
            1024,
            7_200,
        )
        .is_err());

        // Walk-up voucher user succeeds within caps, hits per-account tx cap on 3rd tx, then resets on next epoch
        let (p1, u1) = authorize_sponsored_usage(
            policy,
            None,
            "newcomer",
            "evals::recordPairwiseVote",
            false,
            true,
            400_000,
            4_096,
            7_200,
        )
        .unwrap();
        let (p2, u2) = authorize_sponsored_usage(
            p1,
            Some(u1),
            "newcomer",
            "evals::recordPairwiseVote",
            false,
            true,
            400_000,
            4_096,
            7_250,
        )
        .unwrap();
        assert_eq!(u2.tx_count_in_epoch, 2);
        // 3rd tx in same epoch blocked by max_tx_per_epoch == 2
        assert!(authorize_sponsored_usage(
            p2.clone(),
            Some(u2.clone()),
            "newcomer",
            "evals::recordPairwiseVote",
            false,
            true,
            100_000,
            0,
            7_300,
        )
        .is_err());
        // Storage cap blocks extra byte allocation even on next epoch
        assert!(authorize_sponsored_usage(
            p2.clone(),
            Some(u2.clone()),
            "newcomer",
            "evals::recordPairwiseVote",
            false,
            true,
            400_000,
            1,
            10_800,
        )
        .is_err());
        // Next epoch resets tx/CPU counter when storage delta is 0
        let (p3, u3) = authorize_sponsored_usage(
            p2,
            Some(u2),
            "newcomer",
            "evals::recordPairwiseVote",
            false,
            true,
            900_000,
            0,
            10_800,
        )
        .unwrap();
        assert_eq!(u3.tx_count_in_epoch, 1);
        assert_eq!(p3.total_spent_cpu_ns, 1_700_000);

        // Lifetime sponsor budget ceiling protects against multi-account Sybil drain
        let (p4, _) = authorize_sponsored_usage(
            p3,
            None,
            "member2",
            "staged-tx::proposeEvidenceAttestation",
            true,
            false,
            1_000_000,
            1024,
            10_800,
        )
        .unwrap();
        assert!(authorize_sponsored_usage(
            p4,
            None,
            "member3",
            "staged-tx::proposeEvidenceAttestation",
            true,
            false,
            500_000,
            1024,
            10_800,
        )
        .is_err());
    }

    #[test]
    fn given_intent_preview_when_hashed_then_matches_canonical_golden_vector_and_enforces_ack() {
        use std::collections::BTreeMap;

        let vectors: serde_json::Value =
            serde_json::from_str(include_str!("../../../spec/golden-vectors.json")).unwrap();
        let intent_vec = &vectors["intentV1"];
        let input = &intent_vec["input"];

        let mut params = BTreeMap::new();
        for (k, v) in input["params"].as_object().unwrap() {
            params.insert(k.clone(), v.as_str().unwrap().to_string());
        }

        let flows: Vec<IntentFlowLine> = input["flows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| IntentFlowLine {
                from: f["from"].as_str().unwrap().to_string(),
                to: f["to"].as_str().unwrap().to_string(),
                amount: f["amount"].as_u64().unwrap(),
                compartment: f["compartment"].as_str().unwrap().to_string(),
            })
            .collect();

        let service = input["service"].as_str().unwrap();
        let action = input["action"].as_str().unwrap();
        let trust_tier = TrustTier::parse(input["trustTier"].as_str().unwrap()).unwrap();
        let custody_mode = CustodyMode::parse(input["custodyMode"].as_str().unwrap()).unwrap();
        let reversibility =
            ReversibilityKind::parse(input["reversibility"].as_str().unwrap()).unwrap();

        let preimage = canonical_intent_payload(
            service,
            action,
            trust_tier,
            custody_mode,
            reversibility,
            &params,
            &flows,
        )
        .unwrap();
        assert_eq!(
            to_hex(&preimage),
            intent_vec["expectedVeriPackHex"].as_str().unwrap()
        );

        let preview = build_intent_preview(
            service,
            action,
            trust_tier,
            custody_mode,
            reversibility,
            params,
            flows,
            vec!["100% Zakat principal intact (0 protocol fee)".into()],
            vec!["Routing $1000.00 to TR Zakat trust".into()],
        )
        .unwrap();

        assert_eq!(preview.version, INTENT_SPEC_VERSION);
        assert_eq!(preview.trust_tier, TrustTier::Verifiable);
        assert_eq!(
            to_hex(&preview.intent_hash),
            intent_vec["expectedHashHex"].as_str().unwrap()
        );
        assert!(verify_intent_ack(&preview.intent_hash, &preview.intent_hash).is_ok());
        assert!(verify_intent_ack(&preview.intent_hash, &[0u8; 32]).is_err());
        assert!(verify_intent_ack(&preview.intent_hash, &[0x22; 32]).is_err());
        assert_eq!(
            verify_action_intent_ack(
                service,
                action,
                trust_tier,
                custody_mode,
                reversibility,
                &preview.params,
                &preview.flows,
                &preview.intent_hash,
            )
            .unwrap(),
            preview.intent_hash
        );
        assert!(verify_action_intent_ack(
            service,
            action,
            trust_tier,
            custody_mode,
            reversibility,
            &preview.params,
            &preview.flows,
            &[0x22; 32],
        )
        .is_err());

        // Optimistic challenge hook for custody::attestReserve & payrails::confirmSettlement
        let env = ProofReceiptEnvelope {
            version: PROOF_RECEIPT_VERSION.into(),
            evidence_kind: AttestationEvidenceKind::CpaReserveProof,
            attester_account: "cpa-auditor-1".into(),
            domain_badge: "cpa-auditor".into(),
            subject_digest: [0x33; 32],
            transcript_hash: [0x44; 32],
            attested_at_sec: 1_000,
            challenge_window_sec: 3_600,
        };
        assert!(validate_proof_receipt_envelope(&env).is_ok());
        assert_eq!(
            evaluate_optimistic_challenge(&env, &[0x55; 32], 2_000).unwrap(),
            ChallengeOutcome::Upheld {
                new_solvency_status: SolvencyStatus::FrozenShortfall,
                revoke_domain_badge: "cpa-auditor".into(),
                revoked_attester: "cpa-auditor-1".into(),
            }
        );
        assert!(matches!(
            evaluate_optimistic_challenge(&env, &[0x55; 32], 5_000).unwrap(),
            ChallengeOutcome::RejectedChallenge(_)
        ));
        assert!(matches!(
            evaluate_optimistic_challenge(&env, &[0x44; 32], 2_000).unwrap(),
            ChallengeOutcome::RejectedChallenge(_)
        ));

        for case in vectors["governedSplits"]["valid"].as_array().unwrap() {
            let split = compute_governed_commercial_split(
                case["grossCents"].as_u64().unwrap(),
                case["saasFeeBps"].as_u64().unwrap() as u16,
                case["riskPoolFeeBps"].as_u64().unwrap() as u16,
                case["custodianFeeBps"].as_u64().unwrap() as u16,
                MAX_GOVERNED_SAAS_FEE_BPS,
            )
            .unwrap();
            let exp = &case["expected"];
            assert_eq!(split.net_owner_amount, exp["ownerAmountCents"].as_u64().unwrap());
            assert_eq!(split.risk_pool_amount, exp["riskPoolReserveCents"].as_u64().unwrap());
            assert_eq!(split.saas_amount, exp["platformFeeCents"].as_u64().unwrap());
            assert_eq!(split.custodian_amount, exp["custodianFeeCents"].as_u64().unwrap());
        }
        for bad in vectors["governedSplits"]["rejected"].as_array().unwrap() {
            assert!(compute_governed_commercial_split(
                bad["grossCents"].as_u64().unwrap(),
                bad["saasFeeBps"].as_u64().unwrap() as u16,
                bad["riskPoolFeeBps"].as_u64().unwrap() as u16,
                bad["custodianFeeBps"].as_u64().unwrap() as u16,
                MAX_GOVERNED_SAAS_FEE_BPS,
            )
            .is_err());
        }

        for sc in vectors["solvencyCases"].as_array().unwrap() {
            let att = match (sc["verifiedReserve"].as_u64(), sc["attestedAtSec"].as_u64()) {
                (Some(res), Some(attested_at)) => Some(ReserveAttestation {
                    custodian: "amin1".into(),
                    compartment: CompartmentKind::WadiahDeposit,
                    asset_id: 1,
                    auditor: "cpa1".into(),
                    verified_reserve: res,
                    proof_hash: [0xaa; 32],
                    attested_at,
                    max_age_sec: sc["maxAgeSec"].as_u64().unwrap(),
                }),
                _ => None,
            };
            let status = evaluate_solvency(
                sc["totalLiabilities"].as_u64().unwrap(),
                att.as_ref(),
                sc["nowSec"].as_u64().unwrap(),
            );
            assert_eq!(
                status.as_str(),
                sc["expectedStatus"].as_str().unwrap(),
                "solvency case {}",
                sc["name"]
            );
        }
    }

    #[test]
    fn given_amanah_custody_when_evaluating_segregation_solvency_purification_and_recovery_then_enforces_invariants() {
        // Compartment anti-commingling
        assert!(validate_compartment_transfer(
            CompartmentKind::WadiahDeposit,
            CompartmentKind::EscrowAdl
        )
        .is_ok());
        assert!(validate_compartment_transfer(
            CompartmentKind::WadiahDeposit,
            CompartmentKind::OperatorOps
        )
        .is_err());
        assert!(validate_compartment_transfer(
            CompartmentKind::ZakatTrust,
            CompartmentKind::WadiahDeposit
        )
        .is_err());
        assert!(validate_compartment_transfer(
            CompartmentKind::WaqfCorpus,
            CompartmentKind::CharitySink
        )
        .is_err());

        // Solvency evaluation & freeze gating
        let att_ok = ReserveAttestation {
            custodian: "amin1".into(),
            compartment: CompartmentKind::WadiahDeposit,
            asset_id: 1,
            auditor: "cpa1".into(),
            verified_reserve: 500_000,
            proof_hash: [0xaa; 32],
            attested_at: 1_000,
            max_age_sec: 3_600,
        };
        assert_eq!(evaluate_solvency(400_000, Some(&att_ok), 2_000), SolvencyStatus::Solvent);
        assert_eq!(
            evaluate_solvency(600_000, Some(&att_ok), 2_000),
            SolvencyStatus::FrozenShortfall
        );
        assert_eq!(
            evaluate_solvency(400_000, Some(&att_ok), 5_000),
            SolvencyStatus::FrozenStale
        );
        assert_eq!(evaluate_solvency(400_000, None, 2_000), SolvencyStatus::FrozenStale);
        assert!(assert_solvent_for_inflow_or_fee(SolvencyStatus::Solvent).is_ok());
        assert!(assert_solvent_for_inflow_or_fee(SolvencyStatus::FrozenShortfall).is_err());
        assert!(assert_solvent_for_inflow_or_fee(SolvencyStatus::FrozenStale).is_err());

        // Tathir float interest purification
        let entry = purify_float_interest(1, "amin1", 12_500, [0xbb; 32]).unwrap();
        assert!(entry.validate_balanced().is_ok());
        assert_eq!(entry.lines[1].account, "charity:charity");
        assert_eq!(entry.lines[1].delta, 12_500);

        // Shura co-custody, Mirath recovery, and UnilateralUserExit
        let policy = ShuraCustodyPolicy {
            account: "fatima".into(),
            mode: CustodyMode::ShuraCoCustody,
            custodian: Some("amin1".into()),
            guardian_circle_id: Some(7),
            timelock_sec: 86_400,
            mirath_directive_hash: Some([0xcc; 32]),
        };
        assert!(validate_shura_custody_policy(&policy).is_ok());

        let req = build_recovery_request(
            1,
            &policy,
            RecoveryKind::MirathEstate,
            "amin1",
            "heir1",
            [0xdd; 32],
            1_000,
            RecoveryRole::Custodian,
        )
        .unwrap();
        // Missing guardian approval and active timelock fail
        assert!(execute_recovery_request(req.clone(), 100_000).is_err());
        let req2 = approve_recovery_request(req, RecoveryRole::GuardianCircle).unwrap();
        assert!(execute_recovery_request(req2.clone(), 50_000).is_err());
        let done = execute_recovery_request(req2, 90_000).unwrap();
        assert!(done.executed);

        // Unilateral user exit requires User + GuardianCircle (bypasses unresponsive custodian)
        let exit_req = build_recovery_request(
            2,
            &policy,
            RecoveryKind::UnilateralUserExit,
            "fatima",
            "fatima-hw",
            [0xee; 32],
            1_000,
            RecoveryRole::User,
        )
        .unwrap();
        let exit_req2 = approve_recovery_request(exit_req, RecoveryRole::GuardianCircle).unwrap();
        assert!(execute_recovery_request(exit_req2, 90_000).unwrap().executed);

        // PrudentialSnapshot leaf digest
        let ledger = CompartmentLedger {
            custodian: "amin1".into(),
            compartment: CompartmentKind::WadiahDeposit,
            asset_id: 1,
            total_liabilities: 400_000,
            status: SolvencyStatus::Solvent,
        };
        let snap = build_prudential_snapshot(&ledger, Some(&att_ok), 12_500, 2_000).unwrap();
        assert_ne!(snap.receipt_leaf_hash, [0u8; 32]);
        assert!(snap.zero_commingling_enforced);
    }

    #[test]
    fn given_governed_splits_and_fixed_point_vesting_when_computed_then_enforces_ceilings_and_integer_monotonicity() {
        assert!(compute_governed_commercial_split(10_000, 300, 400, 0, MAX_GOVERNED_SAAS_FEE_BPS).is_ok());
        assert!(compute_governed_commercial_split(10_000, 501, 400, 0, MAX_GOVERNED_SAAS_FEE_BPS).is_err());

        assert!(compute_fixed_point_vested(1_000_000, 10, 0).is_err());
        assert_eq!(compute_fixed_point_vested(1_000_000, 0, 100).unwrap(), 0);
        // Exact half-life -> 50% vested
        assert_eq!(compute_fixed_point_vested(1_000_000, 100, 100).unwrap(), 500_000);
        // 2 half-lives -> 75% vested
        assert_eq!(compute_fixed_point_vested(1_000_000, 200, 100).unwrap(), 750_000);
        // Monotonic fractional progression
        let v_quarter = compute_fixed_point_vested(1_000_000, 25, 100).unwrap();
        let v_half = compute_fixed_point_vested(1_000_000, 50, 100).unwrap();
        let v_three_q = compute_fixed_point_vested(1_000_000, 75, 100).unwrap();
        assert!(v_quarter > 0 && v_quarter < v_half && v_half < v_three_q && v_three_q < 500_000);
        // 1/2 half-life ≈ 1 - 2^(-0.5) ≈ 292_893
        assert!((v_half as i64 - 292_893).abs() <= 2);
        // Saturated after 64 half-lives
        assert_eq!(compute_fixed_point_vested(1_000_000, 6_400, 100).unwrap(), 1_000_000);
    }
}
