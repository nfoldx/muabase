mod db;
mod event;
mod policy;

pub fn sha256(data: &[u8]) -> [u8; 32] {
    muabase_core::sha256_bytes(data)
}

/// A service for staged transaction proposal and execution
///
/// A staged transaction allows an account (the proposer) to propose a set of
/// actions to be executed by another account (the executor). The set of actions
/// proposed is known as the staged transaction. The staged transaction is not
/// executed unless and until the executor's auth service authorizes the execution.
///
/// The rules for authorization may vary depending on the staged-tx policy enforced
/// by the executor's auth service.
///
/// This can be used, for example, to propose a transaction on behalf of an account
/// that is only authorized by the combined authorization of multiple other accounts
/// (a.k.a. a "multi-sig" or multi-signature transaction), among many other uses.
#[psibase::service(recursive = true, tables = "db::tables")]
pub mod service {
    pub use crate::db::tables::*;
    pub use crate::event::StagedTxEvent;
    use crate::policy::StagedTxPolicy;
    use fracpack::Pack;
    use psibase::services::transact::ServiceMethod;
    use psibase::services::{
        credentials::Wrapper as Credentials, events::Wrapper as Events,
        transact::Wrapper as Transact,
    };
    use psibase::*;
    use std::collections::HashSet;

    const ENABLE_PRINT: bool = false;

    /// Canonical soulbound domain badge required to verify humanitarian / Zakat beneficiaries.
    pub const HUMANITARIAN_VERIFIER_BADGE: &str = "humanitarian-verifier";

    /// Minimum binary Bayyinah witness quorum required for PersonalRemittanceAttestation.
    pub const MIN_REMITTANCE_WITNESS_QUORUM: u8 =
        muabase_core::MIN_EVIDENCE_WITNESS_QUORUM;

    /// Strictly parses and validates a 32-byte SHA-256 hex digest string (with optional `0x` prefix).
    /// Rejects any plaintext PII, malformed hex, non-32-byte length, or all-zero digest.
    pub fn validate_32_byte_commitment_hex(digest_hex: &str) -> [u8; 32] {
        muabase_core::parse_non_zero_digest_hex(digest_hex, "Commitment hash")
            .unwrap_or_else(|e| panic!("{e}"))
    }

    /// Ensures a `Checksum256` digest is non-zero (preventing empty/trivial commitment records).
    pub fn validate_non_zero_digest(digest: &Checksum256, field_name: &str) {
        muabase_core::validate_non_zero_digest(&digest.0, field_name)
            .unwrap_or_else(|e| panic!("{e}"));
    }

    /// Validates that `corridor_jurisdiction` is a canonical uppercase ISO-3166-1 alpha-2 country code
    /// (e.g., "TR", "AE", "UA", "UZ"), preventing free-form PII leakage in table metadata.
    pub fn validate_corridor_jurisdiction(corridor: &str) {
        muabase_core::validate_iso_country_code(corridor, "corridorJurisdiction")
            .unwrap_or_else(|e| panic!("{e}"));
    }

    fn fetch_witness_badge(witness: AccountNumber, domain_badge: &str) -> bool {
        Credentials::call().hasDomainBadge(witness, domain_badge.to_string())
    }

    pub fn is_humanitarian_verifier_badge(domain_badge: &str) -> bool {
        domain_badge == HUMANITARIAN_VERIFIER_BADGE || domain_badge == "humanitarian_verifier"
    }

    pub fn build_remittance_attestation(
        attestation_id: u64,
        proposer: AccountNumber,
        recipient_commitment_hash: Checksum256,
        corridor_jurisdiction: String,
        non_commercial_personal_declaration_hash: Checksum256,
        asnaf_category: Option<AsnafCategory>,
        witness_quorum: u8,
        created_at: TimePointUSec,
    ) -> PersonalRemittanceAttestation {
        assert!(
            witness_quorum >= MIN_REMITTANCE_WITNESS_QUORUM,
            "Bayyinah Violation: PersonalRemittanceAttestation requires witness_quorum >= {}, got {}",
            MIN_REMITTANCE_WITNESS_QUORUM,
            witness_quorum
        );
        validate_non_zero_digest(&recipient_commitment_hash, "recipientCommitmentHash");
        validate_non_zero_digest(
            &non_commercial_personal_declaration_hash,
            "nonCommercialPersonalDeclarationHash",
        );
        validate_corridor_jurisdiction(&corridor_jurisdiction);

        PersonalRemittanceAttestation {
            attestation_id,
            proposer,
            recipient_commitment_hash,
            corridor_jurisdiction,
            non_commercial_personal_declaration_hash,
            asnaf_category,
            witness_quorum,
            required_domain: HUMANITARIAN_VERIFIER_BADGE.to_string(),
            verified_witnesses: Vec::new(),
            quorum_satisfied: false,
            qabd_evidence_hash: None,
            qabd_confirmed: false,
            created_at,
        }
    }

    fn remittance_to_evidence_model(
        att: &PersonalRemittanceAttestation,
        required_domain: &str,
    ) -> muabase_core::EvidenceAttestation {
        muabase_core::EvidenceAttestation {
            attestation_id: att.attestation_id,
            namespace: "remittance".to_string(),
            proposer: att.proposer.to_string(),
            subject_digest: att.recipient_commitment_hash.0,
            schema_hash: Some(att.non_commercial_personal_declaration_hash.0),
            required_domain: Some(required_domain.to_string()),
            witness_quorum: att.witness_quorum,
            conflict_set: vec![att.proposer.to_string()],
            verified_witnesses: att
                .verified_witnesses
                .iter()
                .map(|a| a.to_string())
                .collect(),
            quorum_satisfied: att.quorum_satisfied,
        }
    }

    pub fn apply_remittance_witness_attestation(
        mut attestation: PersonalRemittanceAttestation,
        witness: AccountNumber,
        expected_commitment: &Checksum256,
        domain_badge: &str,
        has_active_badge: bool,
    ) -> PersonalRemittanceAttestation {
        assert!(
            is_humanitarian_verifier_badge(domain_badge),
            "Witness must attest with the required domain badge: {}",
            HUMANITARIAN_VERIFIER_BADGE
        );

        let normalized_required = if domain_badge == "humanitarian_verifier" {
            "humanitarian_verifier"
        } else {
            HUMANITARIAN_VERIFIER_BADGE
        };

        let model = remittance_to_evidence_model(&attestation, normalized_required);
        let (updated, _) = muabase_core::apply_evidence_witness(
            model,
            witness.to_string(),
            &expected_commitment.0,
            domain_badge,
            has_active_badge,
        )
        .unwrap_or_else(|e| panic!("{e}"));

        attestation.verified_witnesses.push(witness);
        attestation.quorum_satisfied = updated.quorum_satisfied;
        attestation
    }

    pub fn assert_remittance_quorum_satisfied(
        attestation: &PersonalRemittanceAttestation,
        expected_commitment: &Checksum256,
    ) {
        let model = remittance_to_evidence_model(attestation, HUMANITARIAN_VERIFIER_BADGE);
        muabase_core::verify_evidence_quorum(&model, "remittance", &expected_commitment.0)
            .unwrap_or_else(|e| {
                if e.starts_with("Evidence quorum not met") {
                    panic!(
                        "Remittance escrow release blocked: witness quorum not met ({} of {} verified {} witnesses)",
                        attestation.verified_witnesses.len(),
                        attestation.witness_quorum,
                        HUMANITARIAN_VERIFIER_BADGE
                    );
                }
                panic!("{e}");
            });
    }

    pub fn apply_qabd_receipt_confirmation(
        mut attestation: PersonalRemittanceAttestation,
        caller: AccountNumber,
        expected_commitment: &Checksum256,
        qabd_evidence_hash: Checksum256,
        caller_is_accredited: bool,
    ) -> PersonalRemittanceAttestation {
        validate_non_zero_digest(expected_commitment, "recipientCommitmentHash");
        validate_non_zero_digest(&qabd_evidence_hash, "qabdEvidenceHash");
        assert_eq!(
            attestation.recipient_commitment_hash,
            *expected_commitment,
            "Recipient commitment hash mismatch against PersonalRemittanceAttestation"
        );
        assert!(
            attestation.quorum_satisfied,
            "Qabd receipt blocked: witness quorum not yet satisfied"
        );
        assert!(
            !attestation.qabd_confirmed,
            "Qabd receipt has already been confirmed"
        );
        assert!(
            caller != attestation.proposer,
            "Conflict recusal violation: proposer cannot confirm Qabd receipt"
        );
        assert!(
            caller_is_accredited || attestation.verified_witnesses.contains(&caller),
            "Unauthorized Qabd confirmation: caller '{}' is not an accredited {} or attested witness",
            caller,
            HUMANITARIAN_VERIFIER_BADGE
        );

        attestation.qabd_evidence_hash = Some(qabd_evidence_hash);
        attestation.qabd_confirmed = true;
        attestation
    }

    pub fn is_qabd_confirmed(
        attestation: &PersonalRemittanceAttestation,
        expected_commitment: &Checksum256,
    ) -> bool {
        attestation.recipient_commitment_hash == *expected_commitment
            && attestation.quorum_satisfied
            && attestation.qabd_confirmed
            && attestation
                .qabd_evidence_hash
                .as_ref()
                .is_some_and(|h| h.0 != [0u8; 32])
    }

    pub fn validate_witness_eligibility(
        witness: AccountNumber,
        proposer: AccountNumber,
        parties: &[AccountNumber],
        required_domain: Option<&str>,
        domain_badge: &str,
        has_active_badge: bool,
    ) {
        assert!(
            witness != proposer,
            "Proposer cannot witness their own staged tx"
        );
        assert!(
            !parties.contains(&witness),
            "A party to the staged tx cannot act as its witness"
        );

        muabase_core::validate_witness_credentials(
            required_domain,
            domain_badge,
            has_active_badge,
            true,
        )
        .unwrap_or_else(|e| panic!("{e}"));
    }

    fn debug_print(msg: &str) {
        if ENABLE_PRINT {
            psibase::write_console(msg);
        }
    }

    /// Runs before every other action except 'init', verifies that the service
    /// has been initialized.
    #[pre_action(exclude(init))]
    fn check_init() {
        let table: InitTable = InitTable::new();
        table
            .get_index_pk()
            .get(&())
            .expect("service not initialized");
    }

    /// Initialize the staged-tx service
    #[action]
    fn init() {
        let table = InitTable::new();

        if table.get_index_pk().get(&()).is_none() {
            table.put(&InitRow {}).unwrap();
            let _ = LastUsed::get_next_id(); // Create this singleton on init instead of first use.
        }

        let updated = MethodNumber::from("updated");
        Events::call().addIndex(EventDb::HistoryEvent, SERVICE, updated, 0); // Index events related to specific txid
        Events::call().addIndex(EventDb::HistoryEvent, SERVICE, updated, 1); // Index events related to specific proposer/accepter/rejecter
    }

    fn ensure_not_rejected(actions: &[Action]) {
        let mut seen = HashSet::new();
        for action in actions {
            let key = (
                action.sender.value,
                action.service.value,
                action.method.value,
            );
            if !seen.insert(key) {
                continue;
            }
            let Some(policy) = StagedTxPolicy::new(action.sender) else {
                continue;
            };
            if policy.does_reject(
                Vec::new(),
                ServiceMethod::new(action.service, action.method),
            ) {
                abort_message(&format!("sender {} rejects the action", action.sender));
            }
        }
    }

    /// Proposes a new staged transaction containing the specified actions.
    /// Returns the ID of the database record containing the staged transaction.
    ///
    /// * `actions`: The actions to be staged
    /// * `auto_exec`: Enables automatic execution as soon as the transaction has enough approvals
    #[action]
    fn propose(actions: Vec<Action>, auto_exec: bool) -> u32 {
        ensure_not_rejected(&actions);
        let new_tx = StagedTx::add(actions, auto_exec);

        emit_update(new_tx.txid.clone(), StagedTxEvent::PROPOSED);

        // A proposal is also an implicit accept
        accept(new_tx.id, new_tx.txid);

        new_tx.id
    }

    /// Explicit staged transaction proposal separating proposal from optional acceptance and requiring intent_hash
    #[action]
    #[allow(non_snake_case)]
    fn proposeExplicit(
        actions: Vec<Action>,
        auto_exec: bool,
        accept_on_propose: bool,
        intent_hash: Checksum256,
    ) -> u32 {
        validate_non_zero_digest(&intent_hash, "intent_hash");
        ensure_not_rejected(&actions);
        let new_tx = StagedTx::add(actions, auto_exec);

        emit_update(new_tx.txid.clone(), StagedTxEvent::PROPOSED);

        if accept_on_propose {
            accept(new_tx.id, new_tx.txid);
        }

        new_tx.id
    }

    fn try_auto_execute(staged_tx: StagedTx) {
        if staged_tx.auto_exec && staged_tx.can_witness_execute() {
            let authorized = staged_tx
                .invocations()
                .iter()
                .all(|(sender, service_method)| {
                    StagedTxPolicy::new(*sender).map_or(true, |policy| {
                        policy.does_auth(staged_tx.accepters(), *service_method)
                    })
                });

            if authorized {
                execute_impl(staged_tx);
            }
        }
    }

    /// Proposes a new staged transaction with Ricardian legal hash, witness quorum, explicit accept flag, and intent_hash
    ///
    /// * `required_witnesses`: Number of qualified witnesses that must attest before execution (`0` or `>= 2`)
    /// * `required_domain`: Domain badge every witness must hold (`None` = any active badge)
    #[action]
    #[allow(non_snake_case)]
    fn proposeRicardian(
        actions: Vec<Action>,
        auto_exec: bool,
        accept_on_propose: bool,
        ricardian_hash: Option<Checksum256>,
        required_witnesses: u8,
        required_domain: Option<String>,
        intent_hash: Checksum256,
    ) -> u32 {
        validate_non_zero_digest(&intent_hash, "intent_hash");
        if required_witnesses > 0 {
            assert!(
                required_witnesses >= muabase_core::MIN_EVIDENCE_WITNESS_QUORUM,
                "Bayyinah Violation: required_witnesses ({}) must be 0 or >= {}",
                required_witnesses,
                muabase_core::MIN_EVIDENCE_WITNESS_QUORUM
            );
        }
        ensure_not_rejected(&actions);
        let new_tx = StagedTx::add_with_ricardian(
            actions,
            auto_exec,
            ricardian_hash,
            required_witnesses,
            required_domain,
        );

        emit_update(new_tx.txid.clone(), StagedTxEvent::PROPOSED);

        if accept_on_propose {
            accept(new_tx.id, new_tx.txid);
        }

        new_tx.id
    }

    /// Proposes a new staged transaction linked to a parent staged transaction txid
    /// to preserve chain continuity (Ittisal al-Sanad) across multi-step operations.
    #[action]
    #[allow(non_snake_case, clippy::too_many_arguments)]
    fn proposeChainedRicardian(
        actions: Vec<Action>,
        auto_exec: bool,
        accept_on_propose: bool,
        ricardian_hash: Option<Checksum256>,
        required_witnesses: u8,
        required_domain: Option<String>,
        parent_txid: Option<Checksum256>,
        intent_hash: Checksum256,
    ) -> u32 {
        validate_non_zero_digest(&intent_hash, "intent_hash");
        if required_witnesses > 0 {
            assert!(
                required_witnesses >= muabase_core::MIN_EVIDENCE_WITNESS_QUORUM,
                "Bayyinah Violation: required_witnesses ({}) must be 0 or >= {}",
                required_witnesses,
                muabase_core::MIN_EVIDENCE_WITNESS_QUORUM
            );
        }
        ensure_not_rejected(&actions);
        let new_tx = StagedTx::add_with_provenance(
            actions,
            auto_exec,
            ricardian_hash,
            required_witnesses,
            required_domain,
            parent_txid,
        );

        emit_update(new_tx.txid.clone(), StagedTxEvent::PROPOSED);

        if accept_on_propose {
            accept(new_tx.id, new_tx.txid);
        }

        new_tx.id
    }

    /// Attests to a staged transaction as a qualified witness.
    ///
    /// The witness must:
    /// * not be the proposer or a party to the staged actions, and
    /// * hold an active `domain_badge`, matching `required_domain` if one was set.
    #[action]
    #[allow(non_snake_case)]
    fn attestWitness(id: u32, txid: Checksum256, domain_badge: String) {
        let staged_tx = StagedTx::get(id, txid);
        assert!(
            staged_tx.required_witnesses > 0,
            "This staged tx does not require witnesses"
        );
        let witness = get_sender();

        let has_badge = fetch_witness_badge(witness, &domain_badge);
        let parties: Vec<AccountNumber> = staged_tx
            .action_list
            .actions
            .iter()
            .map(|a| a.sender)
            .collect();

        validate_witness_eligibility(
            witness,
            staged_tx.proposer,
            &parties,
            staged_tx.required_domain.as_deref(),
            &domain_badge,
            has_badge,
        );

        let table = WitnessAttestationTable::new();
        assert!(
            table.get_index_pk().get(&(id, witness)).is_none(),
            "Witness has already attested to this staged tx"
        );

        let attestation = WitnessAttestation {
            id,
            witness,
            domain_badge,
            timestamp: Transact::call().currentBlock().time,
        };
        table.put(&attestation).unwrap();

        try_auto_execute(staged_tx);
    }

    /// Indicates that the caller accepts the specified staged transaction
    ///
    /// Depending on the staging rules enforced by the auth service of the sender
    /// of the staged transaction, this could result in the execution of the transaction.
    ///
    /// * `id`: The ID of the database record containing the staged transaction
    /// * `txid`: The unique txid of the staged transaction
    #[action]
    fn accept(id: u32, txid: Checksum256) {
        let staged_tx = StagedTx::get(id, txid);

        staged_tx.accept();

        emit_update(staged_tx.txid.clone(), StagedTxEvent::ACCEPTED);

        try_auto_execute(staged_tx);
    }

    /// Indicates that the caller rejects the staged transaction
    ///
    /// * `id`: The ID of the database record containing the staged transaction
    /// * `txid`: The unique txid of the staged transaction
    #[action]
    fn reject(id: u32, txid: Checksum256) {
        let staged_tx = StagedTx::get(id, txid);

        staged_tx.reject();

        emit_update(staged_tx.txid.clone(), StagedTxEvent::REJECTED);

        let rejected = staged_tx
            .invocations()
            .iter()
            .any(|(sender, service_method)| {
                StagedTxPolicy::new(*sender).map_or(false, |policy| {
                    policy.does_reject(staged_tx.rejecters(), *service_method)
                })
            });

        if rejected {
            staged_tx.delete();
            emit_update(staged_tx.txid, StagedTxEvent::DELETED);
        }
    }

    /// Removes (deletes) a staged transaction
    ///
    /// A staged transaction can only be removed by its proposer.
    ///
    /// * `id`: The ID of the database record containing the staged transaction
    /// * `txid`: The unique txid of the staged transaction
    #[action]
    fn remove(id: u32, txid: Checksum256) {
        let staged_tx = StagedTx::get(id, txid);

        assert_eq!(
            staged_tx.proposer,
            get_sender(),
            "only the proposer can explicitly remove a staged transaction",
        );

        staged_tx.delete();
        emit_update(staged_tx.txid, StagedTxEvent::DELETED);
    }

    fn execute_impl(staged_tx: StagedTx) {
        debug_print("Executing staged tx\n");

        assert!(
            staged_tx.can_witness_execute(),
            "Staged transaction lacks required witness quorum ({} of {})",
            staged_tx.witness_count(),
            staged_tx.required_witnesses
        );

        let accepters = staged_tx.accepters();
        staged_tx.archive_and_delete(Transact::call().currentBlock().time);

        staged_tx
            .action_list
            .actions
            .into_iter()
            .for_each(|action| {
                debug_print(&format!(
                    "Executing action: {}@{}:{}\n",
                    &action.sender.to_string(),
                    &action.service.to_string(),
                    &action.method.to_string()
                ));

                if !StagedTxPolicy::new(action.sender)
                    .unwrap_or_else(|| {
                        abort_message(&format!("account {} does not exist", action.sender))
                    })
                    .does_auth(
                        accepters.clone(),
                        ServiceMethod::new(action.service, action.method),
                    )
                {
                    abort_message(&format!("Authorization for {} failed", action.sender));
                }
                let act = action.packed();
                unsafe { native_raw::call(act.as_ptr(), act.len() as u32, 0) };
            });

        emit_update(staged_tx.txid.clone(), StagedTxEvent::EXECUTED);
        emit_update(staged_tx.txid, StagedTxEvent::DELETED);
    }

    /// Executes a transaction
    ///
    /// This is only needed when automatic execution is disabled
    ///
    /// * `id`: The ID of the database record containing the staged transaction
    /// * `txid`: The unique txid of the staged transaction
    #[action]
    fn execute(id: u32, txid: Checksum256) {
        let staged_tx = StagedTx::get(id, txid);
        execute_impl(staged_tx);
    }

    /// Gets a staged transaction by id.
    ///
    /// * `id`: The ID of the database record containing the staged transaction
    #[action]
    fn get_staged_tx(id: u32) -> StagedTx {
        StagedTxTable::new()
            .get_index_pk()
            .get(&id)
            .expect("Unknown staged tx")
    }

    /// Registers a zero-PII `PersonalRemittanceAttestation` Ricardian record (OFAC GL 6 / Non-Commercial P2P)
    /// gated by a `witness_quorum >= 2` of soulbound `"humanitarian-verifier"` witnesses.
    #[action]
    #[allow(non_snake_case)]
    fn proposeRemittanceAttestation(
        recipient_commitment_hash: Checksum256,
        corridor_jurisdiction: String,
        non_commercial_personal_declaration_hash: Checksum256,
        asnaf_category: Option<AsnafCategory>,
        witness_quorum: u8,
    ) -> u64 {
        let attestation_id = RemittanceIdRow::next_id();
        let proposer = get_sender();
        let created_at = Transact::call().currentBlock().time;

        let record = build_remittance_attestation(
            attestation_id,
            proposer,
            recipient_commitment_hash.clone(),
            corridor_jurisdiction,
            non_commercial_personal_declaration_hash,
            asnaf_category,
            witness_quorum,
            created_at,
        );

        RemittanceAttestationTable::new().put(&record).unwrap();
        emit_update(recipient_commitment_hash, StagedTxEvent::PROPOSED);

        attestation_id
    }

    /// Co-signs a `PersonalRemittanceAttestation` as an independent witness holding an active
    /// soulbound `domain_badge` (`"humanitarian-verifier"`).
    #[action]
    #[allow(non_snake_case)]
    fn attestBeneficiaryCommitment(
        attestation_id: u64,
        recipient_commitment_hash: Checksum256,
        domain_badge: String,
    ) {
        let existing = RemittanceAttestationTable::new()
            .get_index_pk()
            .get(&attestation_id)
            .expect("Unknown PersonalRemittanceAttestation");
        let witness = get_sender();

        let has_badge = fetch_witness_badge(witness, &domain_badge);

        let updated_record = apply_remittance_witness_attestation(
            existing,
            witness,
            &recipient_commitment_hash,
            &domain_badge,
            has_badge,
        );

        let quorum_met = updated_record.quorum_satisfied;
        RemittanceAttestationTable::new()
            .put(&updated_record)
            .unwrap();

        emit_update(
            recipient_commitment_hash,
            if quorum_met {
                StagedTxEvent::EXECUTED
            } else {
                StagedTxEvent::ACCEPTED
            },
        );
    }

    /// Confirms actual beneficiary Qabd (possession) with a non-zero evidence digest
    #[action]
    #[allow(non_snake_case)]
    fn confirmQabdReceipt(
        attestation_id: u64,
        recipient_commitment_hash: Checksum256,
        qabd_evidence_hash: Checksum256,
    ) {
        let existing = RemittanceAttestationTable::new()
            .get_index_pk()
            .get(&attestation_id)
            .expect("Unknown PersonalRemittanceAttestation");
        let caller = get_sender();
        let caller_is_accredited = fetch_witness_badge(caller, HUMANITARIAN_VERIFIER_BADGE)
            || fetch_witness_badge(caller, "humanitarian_verifier");

        let updated = apply_qabd_receipt_confirmation(
            existing,
            caller,
            &recipient_commitment_hash,
            qabd_evidence_hash,
            caller_is_accredited,
        );
        RemittanceAttestationTable::new().put(&updated).unwrap();

        emit_update(recipient_commitment_hash, StagedTxEvent::EXECUTED);
    }

    /// Enforces `witness_quorum >= 2` for `Payrails` before settlement execution or confirmation.
    /// Aborts state execution if quorum is unmet or commitment hash mismatches.
    #[action]
    #[allow(non_snake_case)]
    fn verifyRemittanceQuorum(
        attestation_id: u64,
        recipient_commitment_hash: Checksum256,
    ) -> bool {
        let attestation = RemittanceAttestationTable::new()
            .get_index_pk()
            .get(&attestation_id)
            .expect("Unknown PersonalRemittanceAttestation");

        assert_remittance_quorum_satisfied(&attestation, &recipient_commitment_hash);
        true
    }

    /// Verifies actual beneficiary Qabd has been confirmed for a remittance attestation
    #[action]
    #[allow(non_snake_case)]
    fn verifyQabdConfirmed(
        attestation_id: u64,
        recipient_commitment_hash: Checksum256,
    ) -> bool {
        let attestation = RemittanceAttestationTable::new()
            .get_index_pk()
            .get(&attestation_id)
            .expect("Unknown PersonalRemittanceAttestation");

        is_qabd_confirmed(&attestation, &recipient_commitment_hash)
    }

    /// Fetches a `PersonalRemittanceAttestation` by ID.
    #[action]
    #[allow(non_snake_case)]
    fn getRemittanceAttestation(attestation_id: u64) -> PersonalRemittanceAttestation {
        RemittanceAttestationTable::new()
            .get_index_pk()
            .get(&attestation_id)
            .expect("Unknown PersonalRemittanceAttestation")
    }

    /// Proposes a tenant-isolated, domain-agnostic 2-witness Bayyinah evidence attestation.
    #[action]
    #[allow(non_snake_case)]
    fn proposeEvidenceAttestation(
        namespace: AccountNumber,
        subject_digest: Checksum256,
        schema_hash: Option<Checksum256>,
        required_domain: Option<String>,
        witness_quorum: u8,
        conflict_set: Vec<AccountNumber>,
    ) -> u64 {
        let replay_table = SubjectReplayTable::new();
        let replay_key = (namespace, subject_digest.clone());
        muabase_core::ensure_unique_subject_digest(
            replay_table.get_index_pk().get(&replay_key).is_some(),
            &namespace.to_string(),
        )
        .unwrap_or_else(|e| panic!("{e}"));

        let attestation_id = EvidenceIdRow::next_id();
        let proposer = get_sender();
        let created_at = Transact::call().currentBlock().time;

        let validated = muabase_core::propose_evidence_attestation(
            attestation_id,
            namespace.to_string(),
            proposer.to_string(),
            subject_digest.0,
            schema_hash.as_ref().map(|h| h.0),
            required_domain,
            witness_quorum,
            conflict_set.iter().map(|a| a.to_string()).collect(),
        )
        .unwrap_or_else(|e| panic!("{e}"));

        let mut normalized_conflicts = Vec::with_capacity(conflict_set.len() + 1);
        normalized_conflicts.push(proposer);
        for acct in conflict_set {
            if !normalized_conflicts.contains(&acct) {
                normalized_conflicts.push(acct);
            }
        }

        let record = EvidenceAttestation {
            attestation_id,
            namespace,
            proposer,
            subject_digest: subject_digest.clone(),
            schema_hash,
            required_domain: validated.required_domain,
            witness_quorum: validated.witness_quorum,
            conflict_set: normalized_conflicts,
            verified_witnesses: Vec::new(),
            quorum_satisfied: false,
            created_at,
        };

        EvidenceAttestationTable::new().put(&record).unwrap();
        replay_table
            .put(&SubjectReplayRow {
                namespace,
                subject_digest: subject_digest.clone(),
                attestation_id,
            })
            .unwrap();
        emit_update(subject_digest, StagedTxEvent::PROPOSED);
        attestation_id
    }

    fn evidence_to_model(existing: &EvidenceAttestation) -> muabase_core::EvidenceAttestation {
        muabase_core::EvidenceAttestation {
            attestation_id: existing.attestation_id,
            namespace: existing.namespace.to_string(),
            proposer: existing.proposer.to_string(),
            subject_digest: existing.subject_digest.0,
            schema_hash: existing.schema_hash.as_ref().map(|h| h.0),
            required_domain: existing.required_domain.clone(),
            witness_quorum: existing.witness_quorum,
            conflict_set: existing.conflict_set.iter().map(|a| a.to_string()).collect(),
            verified_witnesses: existing
                .verified_witnesses
                .iter()
                .map(|a| a.to_string())
                .collect(),
            quorum_satisfied: existing.quorum_satisfied,
        }
    }

    /// Co-signs a tenant-isolated `EvidenceAttestation` as an independent witness outside `conflict_set`.
    /// When `witness_quorum` is met, writes an immutable pull-based `AttestationReceipt`.
    #[action]
    #[allow(non_snake_case)]
    fn attestEvidence(
        attestation_id: u64,
        subject_digest: Checksum256,
        domain_badge: String,
    ) {
        let mut existing = EvidenceAttestationTable::new()
            .get_index_pk()
            .get(&attestation_id)
            .expect("Unknown EvidenceAttestation");
        let witness = get_sender();

        let has_badge = fetch_witness_badge(witness, &domain_badge);
        muabase_core::validate_witness_credentials(
            existing.required_domain.as_deref(),
            &domain_badge,
            has_badge,
            true,
        )
        .unwrap_or_else(|e| panic!("{e}"));

        let model = evidence_to_model(&existing);

        let (updated, receipt) = muabase_core::apply_evidence_witness(
            model,
            witness.to_string(),
            &subject_digest.0,
            &domain_badge,
            has_badge,
        )
        .unwrap_or_else(|e| panic!("{e}"));

        existing.verified_witnesses.push(witness);
        existing.quorum_satisfied = updated.quorum_satisfied;
        EvidenceAttestationTable::new().put(&existing).unwrap();

        if let Some(r) = receipt {
            AttestationReceiptTable::new()
                .put(&AttestationReceipt {
                    attestation_id: existing.attestation_id,
                    namespace: existing.namespace,
                    subject_digest: existing.subject_digest.clone(),
                    verified_witnesses: existing.verified_witnesses.clone(),
                    receipt_hash: Checksum256::from(r.receipt_hash),
                })
                .unwrap();
            emit_update(subject_digest, StagedTxEvent::EXECUTED);
        } else {
            emit_update(subject_digest, StagedTxEvent::ACCEPTED);
        }
    }

    /// Verifies that an `EvidenceAttestation` belongs to `expected_namespace`, matches `subject_digest`,
    /// and has satisfied `witness_quorum >= 2`.
    #[action]
    #[allow(non_snake_case)]
    fn verifyEvidenceQuorum(
        attestation_id: u64,
        expected_namespace: AccountNumber,
        subject_digest: Checksum256,
    ) -> bool {
        let existing = EvidenceAttestationTable::new()
            .get_index_pk()
            .get(&attestation_id)
            .expect("Unknown EvidenceAttestation");

        let model = evidence_to_model(&existing);

        muabase_core::verify_evidence_quorum(
            &model,
            &expected_namespace.to_string(),
            &subject_digest.0,
        )
        .unwrap_or_else(|e| panic!("{e}"));
        true
    }

    /// Returns the immutable pull-based `AttestationReceipt` once quorum is satisfied.
    #[action]
    #[allow(non_snake_case)]
    fn getAttestationReceipt(attestation_id: u64) -> Option<AttestationReceipt> {
        AttestationReceiptTable::new()
            .get_index_pk()
            .get(&attestation_id)
    }

    fn emit_update(txid: Checksum256, event_type: u8) {
        Wrapper::emit().history().updated(
            txid,
            get_sender(),
            Transact::call().currentBlock().time,
            StagedTxEvent::from(event_type).to_string(),
        );
    }

    #[event(history)]
    pub fn updated(
        txid: Checksum256,       // The txid of the staged transaction
        actor: AccountNumber,    // The sender of the action causing the event
        datetime: TimePointUSec, // The time of the event emission
        event_type: String,      // The type of event
    ) {
    }
}

#[cfg(test)]
mod tests;
