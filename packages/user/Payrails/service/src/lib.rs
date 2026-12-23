#![allow(non_snake_case)]

pub mod domain;
mod tables;
#[cfg(test)]
mod tests;

#[allow(clippy::too_many_arguments)]
#[psibase::service(name = "payrails", tables = "tables::tables")]
pub mod service {
    pub use crate::domain::{
        build_bounty_payout_payload, build_commercial_split_payload, build_corridor_receipt,
        build_remittance_multisig_payload, compute_bounty_receipt_leaf, compute_corridor_split,
        compute_governed_split_amounts, compute_split_amounts, resolve_infra_ops_vault,
        validate_intent_hash, validate_rail_type, validate_remittance_confirmation,
        validate_settlement_caller, validate_settlement_track, validate_zakat_remittance_split,
    };
    use crate::tables::tables::*;
    use async_graphql::Object;
    use psibase::services::events;
    use psibase::services::staged_tx::Wrapper as StagedTxSvc;
    use psibase::*;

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
        add_index("configRegistered", 0);
        add_index("intentGenerated", 0);
        add_index("intentSettled", 0);
        add_index("remitGenerated", 0);
        add_index("remitSettled", 0);
        add_index("complianceReceipt", 0);
        add_index("bountyPayoutGenerated", 0);
    }

    #[pre_action(exclude(init))]
    fn check_init() {
        InitTable::read()
            .get_index_pk()
            .get(&())
            .expect("payrails service not initialized");
    }

    /// Registers a user's client-side non-custodial wallet & payment credentials
    #[action]
    pub fn registerVaultConfig(
        btc_taproot_descriptor: String,
        evm_safe_address: String,
        solana_squads_pda: String,
        stripe_connect_account: String,
        charity_sink_stripe: String,
    ) {
        let account = get_sender();
        let config = VaultConfig {
            account,
            btc_taproot_descriptor,
            evm_safe_address,
            solana_squads_pda,
            stripe_connect_account,
            charity_sink_stripe,
        };
        VaultConfigTable::new().put(&config).unwrap();
        Wrapper::emit().history().configRegistered(account);
    }

    /// Generates governed multi-party commercial settlement payload (bounded by 500 bps SaaS ceiling)
    #[action]
    pub fn generateSplitIntent(
        lease_id: u64,
        rail_type: String,
        gross_amount_cents: u64,
        lender_account: AccountNumber,
        saas_fee_bps: u16,
        risk_pool_fee_bps: u16,
        settlement_track: String,
        intent_hash: Checksum256,
    ) -> u64 {
        let payer = get_sender();
        validate_rail_type(&rail_type);
        let settlement_track = validate_settlement_track(&settlement_track);
        validate_intent_hash(&intent_hash);

        let (lender_amount_cents, risk_pool_amount_cents, saas_amount_cents) =
            compute_governed_split_amounts(gross_amount_cents, saas_fee_bps, risk_pool_fee_bps);

        let lender_config = VaultConfigTable::read().get_index_pk().get(&lender_account);
        let stripe_acct = lender_config
            .as_ref()
            .map(|c| c.stripe_connect_account.as_str())
            .unwrap_or("acct_unregistered");

        let payload_json = build_commercial_split_payload(
            lease_id,
            &rail_type,
            &settlement_track,
            &intent_hash,
            gross_amount_cents,
            lender_account,
            stripe_acct,
            lender_amount_cents,
            risk_pool_amount_cents,
            saas_amount_cents,
        );

        let intent_id = IntentIdRow::next_id();
        let intent = SplitIntent {
            intent_id,
            lease_id,
            payer,
            rail_type,
            settlement_track,
            intent_hash,
            gross_amount_cents,
            saas_fee_bps,
            risk_pool_fee_bps,
            lender_amount_cents,
            risk_pool_amount_cents,
            saas_amount_cents,
            payload_json,
            external_tx_ref: None,
            settlement_proof_hash: None,
            settled: false,
        };

        SplitIntentTable::new().put(&intent).unwrap();
        Wrapper::emit()
            .history()
            .intentGenerated(intent_id, lease_id, payer, gross_amount_cents);

        intent_id
    }

    fn record_external_settlement(
        external_tx_ref: &str,
        settlement_proof_hash: &Checksum256,
        payer: AccountNumber,
        settled: &mut bool,
        tx_ref_slot: &mut Option<String>,
        proof_slot: &mut Option<Checksum256>,
    ) {
        assert!(
            !external_tx_ref.trim().is_empty(),
            "external_tx_ref settlement confirmation hash must be non-empty"
        );
        validate_settlement_caller(get_sender(), payer, settlement_proof_hash, *settled);
        *tx_ref_slot = Some(external_tx_ref.to_string());
        *proof_slot = Some(settlement_proof_hash.clone());
        *settled = true;
    }

    /// Confirms that an external settlement has completed via an independent co-attestor (`!= payer`)
    /// with a non-zero `settlement_proof_hash`.
    #[action]
    pub fn confirmSettlement(
        intent_id: u64,
        external_tx_ref: String,
        settlement_proof_hash: Checksum256,
    ) {
        let mut intent = SplitIntentTable::read()
            .get_index_pk()
            .get(&intent_id)
            .expect("Intent DNE");

        record_external_settlement(
            &external_tx_ref,
            &settlement_proof_hash,
            intent.payer,
            &mut intent.settled,
            &mut intent.external_tx_ref,
            &mut intent.settlement_proof_hash,
        );

        SplitIntentTable::new().put(&intent).unwrap();
        Wrapper::emit()
            .history()
            .intentSettled(intent_id, intent.lease_id, external_tx_ref);
    }

    /// Generates a non-custodial Zakat *Tamlik* or Humanitarian Corridor settlement split intent.
    #[action]
    pub fn createZakatRemittanceSplit(
        attestation_id: u64,
        mode: CorridorSplitMode,
        rail_type: String,
        corridor_jurisdiction: String,
        recipient_bridge_vault: String,
        infra_ops_vault: Option<String>,
        zakat_principal_amount: u64,
        sadaqah_tip_amount: u64,
        protocol_fee_deduction: u64,
        recipient_commitment_hash: Checksum256,
        settlement_track: String,
        intent_hash: Checksum256,
    ) -> u64 {
        let donor = get_sender();
        validate_rail_type(&rail_type);
        let settlement_track = validate_settlement_track(&settlement_track);
        validate_intent_hash(&intent_hash);

        let (recipient_amount, tip_routed_amount, fee_deducted) = validate_zakat_remittance_split(
            mode,
            &corridor_jurisdiction,
            &recipient_bridge_vault,
            zakat_principal_amount,
            sadaqah_tip_amount,
            protocol_fee_deduction,
            &recipient_commitment_hash,
        );

        let resolved_infra_vault =
            resolve_infra_ops_vault(tip_routed_amount, infra_ops_vault.as_deref());

        let quorum_ok = StagedTxSvc::call()
            .verifyRemittanceQuorum(attestation_id, recipient_commitment_hash.clone());
        assert!(
            quorum_ok,
            "Remittance settlement blocked: beneficiary attestation quorum not satisfied"
        );

        let payload_json = build_remittance_multisig_payload(
            mode,
            &rail_type,
            &settlement_track,
            &intent_hash,
            &corridor_jurisdiction,
            &recipient_bridge_vault,
            resolved_infra_vault.as_deref(),
            recipient_amount,
            tip_routed_amount,
            fee_deducted,
            attestation_id,
            &recipient_commitment_hash,
        );

        let intent_id = IntentIdRow::next_id();
        let intent = ZakatRemittanceIntent {
            intent_id,
            attestation_id,
            donor,
            mode,
            rail_type,
            settlement_track,
            intent_hash,
            corridor_jurisdiction,
            recipient_bridge_vault,
            infra_ops_vault: resolved_infra_vault,
            zakat_principal_amount,
            recipient_amount,
            sadaqah_tip_amount: tip_routed_amount,
            protocol_fee_deducted: fee_deducted,
            recipient_commitment_hash,
            payload_json,
            external_tx_ref: None,
            settlement_proof_hash: None,
            settled: false,
        };

        RemittanceIntentTable::new().put(&intent).unwrap();
        Wrapper::emit().history().remitGenerated(
            intent_id,
            attestation_id,
            donor,
            recipient_amount,
            tip_routed_amount,
        );

        intent_id
    }

    /// Confirms external non-custodial execution of a Zakat / Humanitarian remittance split.
    /// Requires independent co-attestor (`!= donor`), non-zero `settlement_proof_hash`, witness quorum,
    /// and confirmed beneficiary Qabd in `staged-tx` for `ZAKAT_TAMLIK_100`.
    #[action]
    pub fn confirmRemittanceSettlement(
        intent_id: u64,
        external_tx_ref: String,
        settlement_proof_hash: Checksum256,
    ) {
        let mut intent = RemittanceIntentTable::read()
            .get_index_pk()
            .get(&intent_id)
            .expect("ZakatRemittanceIntent DNE");

        record_external_settlement(
            &external_tx_ref,
            &settlement_proof_hash,
            intent.donor,
            &mut intent.settled,
            &mut intent.external_tx_ref,
            &mut intent.settlement_proof_hash,
        );

        let staged_tx = StagedTxSvc::call();
        let quorum_ok = staged_tx.verifyRemittanceQuorum(
            intent.attestation_id,
            intent.recipient_commitment_hash.clone(),
        );
        let qabd_confirmed = if intent.mode == CorridorSplitMode::ZAKAT_TAMLIK_100 {
            staged_tx.verifyQabdConfirmed(
                intent.attestation_id,
                intent.recipient_commitment_hash.clone(),
            )
        } else {
            true
        };

        validate_remittance_confirmation(
            intent.mode,
            intent.protocol_fee_deducted,
            intent.recipient_amount,
            intent.zakat_principal_amount,
            quorum_ok,
            qabd_confirmed,
        );

        let receipt = build_corridor_receipt(&intent, &external_tx_ref, &settlement_proof_hash);

        RemittanceIntentTable::new().put(&intent).unwrap();
        CorridorReceiptTable::new().put(&receipt).unwrap();
        Wrapper::emit()
            .history()
            .remitSettled(intent_id, intent.attestation_id, external_tx_ref);
        Wrapper::emit()
            .history()
            .complianceReceipt(intent_id, receipt.receipt_leaf_hash);
    }

    /// Generates a zero-fee non-custodial bounty payout intent gated synchronously by
    /// `staged-tx::verifyEvidenceQuorum` (`witnessQuorum >= 2`) and namespace replay protection.
    #[action]
    pub fn createBountyPayoutSplit(
        attestation_id: u64,
        namespace: AccountNumber,
        bounty_id: u64,
        rail_type: String,
        recipient_vault: String,
        payout_amount_cents: u64,
        deliverable_digest: Checksum256,
        settlement_track: String,
        intent_hash: Checksum256,
    ) -> u64 {
        let payer = get_sender();
        let settlement_track = validate_settlement_track(&settlement_track);
        validate_intent_hash(&intent_hash);

        let replay_table = BountyDigestReplayTable::new();
        let replay_key = (namespace, deliverable_digest.clone());
        let already_paid = replay_table.get_index_pk().get(&replay_key).is_some();

        muabase_core::validate_bounty_payout_params(
            bounty_id,
            &rail_type,
            &recipient_vault,
            payout_amount_cents,
            &deliverable_digest.0,
            already_paid,
        )
        .unwrap_or_else(|e| panic!("{e}"));

        let quorum_ok = StagedTxSvc::call().verifyEvidenceQuorum(
            attestation_id,
            namespace,
            deliverable_digest.clone(),
        );
        assert!(
            quorum_ok,
            "Bounty payout blocked: deliverable witness quorum not satisfied"
        );

        let intent_id = IntentIdRow::next_id();
        let payload_json = build_bounty_payout_payload(
            attestation_id,
            namespace,
            bounty_id,
            &rail_type,
            &settlement_track,
            &intent_hash,
            &recipient_vault,
            payout_amount_cents,
            &deliverable_digest,
        );
        let receipt_leaf_hash = compute_bounty_receipt_leaf(
            intent_id,
            namespace,
            payer,
            &recipient_vault,
            payout_amount_cents,
            &deliverable_digest,
        );

        let intent = BountyPayoutIntent {
            intent_id,
            attestation_id,
            namespace,
            bounty_id,
            payer,
            rail_type,
            settlement_track,
            intent_hash,
            recipient_vault,
            payout_amount_cents,
            deliverable_digest: deliverable_digest.clone(),
            payload_json,
            receipt_leaf_hash: receipt_leaf_hash.clone(),
        };
        BountyPayoutIntentTable::new().put(&intent).unwrap();
        replay_table
            .put(&BountyDigestReplayRow {
                namespace,
                deliverable_digest,
                intent_id,
            })
            .unwrap();
        Wrapper::emit().history().bountyPayoutGenerated(
            intent_id,
            attestation_id,
            bounty_id,
            payout_amount_cents,
            receipt_leaf_hash,
        );
        intent_id
    }

    #[event(history)]
    pub fn configRegistered(account: AccountNumber) {}

    #[event(history)]
    pub fn intentGenerated(intent_id: u64, lease_id: u64, payer: AccountNumber, gross: u64) {}

    #[event(history)]
    pub fn intentSettled(intent_id: u64, lease_id: u64, external_ref: String) {}

    #[event(history)]
    pub fn remitGenerated(
        intent_id: u64,
        attestation_id: u64,
        donor: AccountNumber,
        principal: u64,
        sadaqah_tip: u64,
    ) {
    }

    #[event(history)]
    pub fn remitSettled(intent_id: u64, attestation_id: u64, external_ref: String) {}

    #[event(history)]
    pub fn complianceReceipt(intent_id: u64, receipt_leaf_hash: Checksum256) {}

    #[event(history)]
    pub fn bountyPayoutGenerated(
        intent_id: u64,
        attestation_id: u64,
        bounty_id: u64,
        payout_amount_cents: u64,
        receipt_leaf_hash: Checksum256,
    ) {
    }

    struct Query;

    #[Object]
    impl Query {
        async fn get_vault_config(&self, account: AccountNumber) -> Option<VaultConfig> {
            VaultConfigTable::read().get_index_pk().get(&account)
        }

        async fn get_split_intent(&self, intent_id: u64) -> Option<SplitIntent> {
            SplitIntentTable::read().get_index_pk().get(&intent_id)
        }

        async fn get_remittance_intent(&self, intent_id: u64) -> Option<ZakatRemittanceIntent> {
            RemittanceIntentTable::read().get_index_pk().get(&intent_id)
        }

        async fn get_bounty_payout_intent(&self, intent_id: u64) -> Option<BountyPayoutIntent> {
            BountyPayoutIntentTable::read().get_index_pk().get(&intent_id)
        }

        async fn remittance_intent_table(
            &self,
            corridor_jurisdiction: Option<String>,
        ) -> Vec<ZakatRemittanceIntent> {
            RemittanceIntentTable::read()
                .get_index_pk()
                .iter()
                .filter(|row| {
                    corridor_jurisdiction
                        .as_deref()
                        .map_or(true, |code| row.corridor_jurisdiction == code)
                })
                .collect()
        }

        async fn corridor_receipt(&self, intent_id: u64) -> Option<CorridorReceipt> {
            CorridorReceiptTable::read().get_index_pk().get(&intent_id)
        }

        async fn corridor_conservation(
            &self,
            corridor_jurisdiction: String,
        ) -> CorridorConservation {
            let mut agg = CorridorConservation {
                corridor_jurisdiction: corridor_jurisdiction.clone(),
                ..Default::default()
            };
            for r in CorridorReceiptTable::read().get_index_pk().iter() {
                if r.corridor_jurisdiction == corridor_jurisdiction {
                    agg.settled_count = agg.settled_count.saturating_add(1);
                    agg.total_principal_delivered = agg
                        .total_principal_delivered
                        .saturating_add(r.recipient_amount);
                    agg.total_sadaqah_tips =
                        agg.total_sadaqah_tips.saturating_add(r.sadaqah_tip_amount);
                    agg.total_fees_deducted = agg
                        .total_fees_deducted
                        .saturating_add(r.protocol_fee_deducted);
                }
            }
            agg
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
    }
}
