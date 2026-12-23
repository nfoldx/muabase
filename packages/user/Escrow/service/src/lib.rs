#![allow(non_snake_case)]

pub mod domain;
mod tables;
pub mod tahkim;
#[cfg(test)]
mod tests;

#[allow(clippy::too_many_arguments)]
#[psibase::service(name = "escrow", tables = "tables::tables")]
pub mod service {
    pub use crate::domain::{
        apply_fund_escrow, apply_milestone_release, apply_raise_dispute, apply_tahkim_vote,
        apply_tahkim_vote_outcome, build_validated_contract, parse_ruling,
        plan_escrow_funding_rail, plan_escrow_release_transfers, validate_contract_kind,
        validate_template_registration, EscrowSettlementRail, SHARIAH_REVIEWER_BADGE,
        STATUS_CREATED, STATUS_FUNDED,
    };
    use crate::tables::tables::*;
    use async_graphql::Object;
    use psibase::services::{
        credentials::Wrapper as CredentialsSvc,
        custody::Wrapper as CustodySvc,
        events,
        tokens::{Quantity, Wrapper as TokensSvc},
    };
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
        add_index("templateRegistered", 0);
        add_index("contractCreated", 0);
        add_index("escrowFunded", 0);
        add_index("milestoneReleased", 0);
        add_index("disputeRaised", 0);
        add_index("tahkimAwardSettled", 0);
    }

    #[pre_action(exclude(init))]
    fn check_init() {
        InitTable::read()
            .get_index_pk()
            .get(&())
            .expect("escrow service not initialized");
    }

    /// Registers a scholar-attested commercial contract template (`ISTISNA`, `MUDARABAH`, `MURABAHA_WORK`, etc.).
    /// Gated by an active `shariah-reviewer` domain badge in `creds`.
    #[action]
    pub fn registerTemplate(
        contract_kind: String,
        template_hash: Checksum256,
        certificate_hash: Checksum256,
        standard_ref: String,
    ) -> u64 {
        let scholar = get_sender();
        let has_reviewer_badge =
            CredentialsSvc::call().hasDomainBadge(scholar, SHARIAH_REVIEWER_BADGE.to_string());
        let normalized_kind = validate_template_registration(
            &contract_kind,
            scholar,
            &template_hash,
            &certificate_hash,
            &standard_ref,
            has_reviewer_badge,
        );

        let template_id = SeqIdRow::next_template();
        let row = ContractTemplate {
            template_id,
            contract_kind: normalized_kind,
            scholar_account: scholar,
            template_hash: template_hash.clone(),
            certificate_hash,
            standard_ref,
            active: true,
        };
        TemplateTable::new().put(&row).unwrap();
        Wrapper::emit()
            .history()
            .templateRegistered(template_id, scholar, template_hash);
        template_id
    }

    /// Creates an escrowed commercial contract pinned to a scholar-attested template hash,
    /// an explicit `custody_mode` + `payment_token_id` + `intent_hash`, and an odd-panel (>= 3) *tahkim* panel.
    #[action]
    pub fn createContract(
        template_id: u64,
        expected_template_hash: Checksum256,
        contractor: AccountNumber,
        arbitrators: Vec<AccountNumber>,
        milestone_amounts: Vec<u64>,
        terms_commitment_hash: Checksum256,
        payment_token_id: u32,
        custody_mode: String,
        custodian: Option<AccountNumber>,
        intent_hash: Checksum256,
    ) -> u64 {
        let funder = get_sender();
        let tpl = TemplateTable::read()
            .get_index_pk()
            .get(&template_id)
            .expect("ContractTemplate DNE");
        let contract_id = SeqIdRow::next_contract();
        let row = build_validated_contract(
            contract_id,
            &tpl,
            &expected_template_hash,
            funder,
            contractor,
            arbitrators,
            milestone_amounts,
            terms_commitment_hash,
            payment_token_id,
            custody_mode,
            custodian,
            intent_hash,
        );
        ContractTable::new().put(&row).unwrap();
        Wrapper::emit()
            .history()
            .contractCreated(contract_id, funder, contractor, row.total_escrow);
        contract_id
    }

    /// Funds the contract escrow (`CREATED` -> `FUNDED`), pulling real tokens via `tokens::debit`
    /// (`SELF_CUSTODY`) or locking `custody::lockEscrowBalance` (`SHURA_CO_CUSTODY` / `WADIAH_TRUST`).
    #[action]
    pub fn fundEscrow(contract_id: u64) {
        let sender = get_sender();
        let mut contract = ContractTable::read()
            .get_index_pk()
            .get(&contract_id)
            .expect("MuamalatContract DNE");

        let rail = apply_fund_escrow(&mut contract, sender);
        match rail {
            EscrowSettlementRail::TokensSelfCustody => {
                let memo = Memo::try_from(format!("Escrow #{} funding", contract.contract_id))
                    .unwrap();
                TokensSvc::call().debit(
                    contract.payment_token_id,
                    contract.funder,
                    Quantity::from(contract.total_escrow),
                    memo,
                );
            }
            EscrowSettlementRail::CustodyAmanah { custodian } => {
                CustodySvc::call().lockEscrowBalance(
                    custodian,
                    contract.payment_token_id,
                    contract.contract_id,
                    contract.funder,
                    contract.total_escrow,
                );
            }
        }

        ContractTable::new().put(&contract).unwrap();
        Wrapper::emit()
            .history()
            .escrowFunded(contract_id, contract.funder, contract.total_escrow);
    }

    fn execute_settlement_transfer(
        transfer: crate::domain::EscrowSettlementTransfer,
        reason: &str,
    ) {
        match transfer.rail {
            EscrowSettlementRail::TokensSelfCustody => {
                let tokens = TokensSvc::call();
                if let Some((recipient, amount)) = transfer.contractor_recipient {
                    let memo = Memo::try_from(format!(
                        "Escrow #{} {reason} contractor",
                        transfer.contract_id
                    ))
                    .unwrap();
                    tokens.credit(transfer.token_id, recipient, Quantity::from(amount), memo);
                }
                if let Some((funder, amount)) = transfer.funder_refund {
                    let memo = Memo::try_from(format!(
                        "Escrow #{} {reason} funder",
                        transfer.contract_id
                    ))
                    .unwrap();
                    tokens.credit(transfer.token_id, funder, Quantity::from(amount), memo);
                }
            }
            EscrowSettlementRail::CustodyAmanah { custodian } => {
                let custody = CustodySvc::call();
                if let Some((recipient, amount)) = transfer.contractor_recipient {
                    custody.releaseEscrowBalance(
                        custodian,
                        transfer.token_id,
                        transfer.contract_id,
                        recipient,
                        amount,
                    );
                }
                if let Some((funder, amount)) = transfer.funder_refund {
                    custody.releaseEscrowBalance(
                        custodian,
                        transfer.token_id,
                        transfer.contract_id,
                        funder,
                        amount,
                    );
                }
            }
        }
    }

    /// Happy-path milestone escrow release by funder (strictly blocked while `DISPUTED`),
    /// transferring real tokens or releasing Custody escrow balance to `contractor`.
    #[action]
    pub fn releaseMilestone(
        contract_id: u64,
        milestone_evidence_hash: Checksum256,
    ) -> Checksum256 {
        let mut contract = ContractTable::read()
            .get_index_pk()
            .get(&contract_id)
            .expect("MuamalatContract DNE");
        let leaf = apply_milestone_release(&mut contract, get_sender(), &milestone_evidence_hash);
        let idx = contract.milestones_released;
        let amount = contract.milestone_amounts[(idx - 1) as usize];

        let transfer = plan_escrow_release_transfers(&contract, amount, 0);
        execute_settlement_transfer(transfer, &format!("m{idx}"));

        MilestoneTable::new()
            .put(&MilestoneRecord {
                contract_id,
                milestone_index: idx,
                amount,
                milestone_evidence_hash,
                receipt_leaf_hash: leaf.clone(),
            })
            .unwrap();
        ContractTable::new().put(&contract).unwrap();
        Wrapper::emit()
            .history()
            .milestoneReleased(contract_id, idx, amount, leaf.clone());
        leaf
    }

    /// Freezes a `FUNDED` contract into `DISPUTED` state for odd-panel *tahkim* arbitration.
    #[action]
    pub fn raiseDispute(contract_id: u64, evidence_commitment_hash: Checksum256) {
        let sender = get_sender();
        let mut contract = ContractTable::read()
            .get_index_pk()
            .get(&contract_id)
            .expect("MuamalatContract DNE");
        let dispute = apply_raise_dispute(&mut contract, sender, evidence_commitment_hash.clone());
        ContractTable::new().put(&contract).unwrap();
        DisputeTable::new().put(&dispute).unwrap();
        Wrapper::emit()
            .history()
            .disputeRaised(contract_id, sender, evidence_commitment_hash);
    }

    /// Casts a *tahkim* arbitrator ruling vote; settles remaining frozen escrow on strict majority.
    #[action]
    pub fn castTahkimVote(
        contract_id: u64,
        ruling_kind: String,
        funder_amount: u64,
        contractor_amount: u64,
    ) -> Option<Checksum256> {
        let sender = get_sender();
        let mut contract = ContractTable::read()
            .get_index_pk()
            .get(&contract_id)
            .expect("MuamalatContract DNE");
        let mut dispute = DisputeTable::read()
            .get_index_pk()
            .get(&contract_id)
            .expect("TahkimDispute DNE");

        let ruling = parse_ruling(&ruling_kind, funder_amount, contractor_amount);
        let outcome = apply_tahkim_vote_outcome(&mut contract, &mut dispute, sender, ruling);
        if let Some(ref out) = outcome {
            let transfer = plan_escrow_release_transfers(
                &contract,
                out.contractor_payout,
                out.funder_refund,
            );
            execute_settlement_transfer(transfer, "tahkim");
        }
        ContractTable::new().put(&contract).unwrap();
        DisputeTable::new().put(&dispute).unwrap();
        if let Some(out) = outcome {
            Wrapper::emit().history().tahkimAwardSettled(
                contract_id,
                dispute.final_ruling.clone().unwrap_or_default(),
                out.receipt_leaf_hash.clone(),
            );
            Some(out.receipt_leaf_hash)
        } else {
            None
        }
    }

    #[event(history)]
    pub fn templateRegistered(
        template_id: u64,
        scholar: AccountNumber,
        template_hash: Checksum256,
    ) {
    }

    #[event(history)]
    pub fn contractCreated(
        contract_id: u64,
        funder: AccountNumber,
        contractor: AccountNumber,
        total_escrow: u64,
    ) {
    }

    #[event(history)]
    pub fn escrowFunded(contract_id: u64, funder: AccountNumber, total_escrow: u64) {}

    #[event(history)]
    pub fn milestoneReleased(
        contract_id: u64,
        milestone_index: u32,
        amount: u64,
        receipt_leaf_hash: Checksum256,
    ) {
    }

    #[event(history)]
    pub fn disputeRaised(
        contract_id: u64,
        raised_by: AccountNumber,
        evidence_commitment_hash: Checksum256,
    ) {
    }

    #[event(history)]
    pub fn tahkimAwardSettled(
        contract_id: u64,
        ruling: String,
        award_receipt_leaf_hash: Checksum256,
    ) {
    }

    struct Query;

    #[Object]
    impl Query {
        async fn template(&self, template_id: u64) -> Option<ContractTemplate> {
            TemplateTable::read().get_index_pk().get(&template_id)
        }

        async fn templates(&self) -> Vec<ContractTemplate> {
            TemplateTable::read().get_index_pk().iter().collect()
        }

        async fn contract(&self, contract_id: u64) -> Option<MuamalatContract> {
            ContractTable::read().get_index_pk().get(&contract_id)
        }

        async fn contracts(&self) -> Vec<MuamalatContract> {
            ContractTable::read().get_index_pk().iter().collect()
        }

        async fn dispute(&self, contract_id: u64) -> Option<TahkimDispute> {
            DisputeTable::read().get_index_pk().get(&contract_id)
        }

        async fn milestone(
            &self,
            contract_id: u64,
            milestone_index: u32,
        ) -> Option<MilestoneRecord> {
            MilestoneTable::read()
                .get_index_pk()
                .get(&(contract_id, milestone_index))
        }

        async fn milestones(&self, contract_id: u64) -> Vec<MilestoneRecord> {
            MilestoneTable::read()
                .get_index_pk()
                .range((contract_id, 0)..=(contract_id, u32::MAX))
                .collect()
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
