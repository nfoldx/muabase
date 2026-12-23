#![allow(non_snake_case)]

pub mod domain;
mod tables;
#[cfg(test)]
mod tests;

#[psibase::service(name = "riskpool", tables = "tables::tables")]
pub mod service {
    pub use crate::domain::{
        compute_distributable_surplus, validate_contribution, validate_payout,
        validate_triage_receipt_payout, DEFAULT_SURPLUS_REBATE_BPS,
    };
    use crate::tables::tables::*;
    use async_graphql::Object;
    use psibase::services::events;
    use psibase::services::tokens::{Quantity, Wrapper as Tokens};
    use psibase::services::transact::Wrapper as Transact;
    use psibase::*;

    pub const CLAIM_COUNCIL: AccountNumber = account!("claims");

    #[action]
    fn init() {
        let table = InitTable::new();
        if table.get_index_pk().get(&()).is_none() {
            table.put(&InitRow {}).unwrap();

            // Default pool 1
            RiskPoolTable::new()
                .put(&RiskPool {
                    pool_id: 1,
                    token_id: 1,
                    total_contributions: 0.into(),
                    total_claims_paid: 0.into(),
                    reserve_balance: 0.into(),
                    current_epoch: 1,
                    surplus_rebate_bps: DEFAULT_SURPLUS_REBATE_BPS,
                })
                .unwrap();
        }

        let add_index = |method: &str, col: u8| {
            events::Wrapper::call().addIndex(
                EventDb::HistoryEvent,
                Wrapper::SERVICE,
                MethodNumber::from(method),
                col,
            );
        };
        add_index("contributionReceived", 0);
        add_index("payoutDisbursed", 0);
        add_index("surplusDistributed", 0);
    }

    #[pre_action(exclude(init))]
    fn check_init() {
        InitTable::read()
            .get_index_pk()
            .get(&())
            .expect("riskpool service not initialized");
    }

    /// Receives member risk pool contribution from Lease or group members
    #[action]
    pub fn contribute(pool_id: u32, amount: Quantity, from: AccountNumber) {
        validate_contribution(amount);
        let mut pool = RiskPoolTable::read()
            .get_index_pk()
            .get(&pool_id)
            .expect("Pool DNE");

        pool.total_contributions = pool.total_contributions + amount;
        pool.reserve_balance = pool.reserve_balance + amount;
        RiskPoolTable::new().put(&pool).unwrap();

        let contrib_table = ContributionRecordTable::new();
        let mut record = contrib_table
            .get_index_pk()
            .get(&(pool.current_epoch, from))
            .unwrap_or(ContributionRecord {
                epoch_id: pool.current_epoch,
                account: from,
                contributed_amount: 0.into(),
                incident_count: 0,
            });

        record.contributed_amount = record.contributed_amount + amount;
        contrib_table.put(&record).unwrap();

        Wrapper::emit()
            .history()
            .contributionReceived(pool_id, from, amount);
    }

    /// Disburses instant repair / damage payout, strictly verified via `claims::getTriageReceipt`
    /// when `triage_case_id` is provided (or directly authorized by `CLAIM_COUNCIL` / `SERVICE`).
    #[action]
    pub fn disbursePayout(
        claim_id: u64,
        pool_id: u32,
        recipient: AccountNumber,
        amount: Quantity,
        evidence_hash: Checksum256,
        triage_case_id: Option<u64>,
    ) {
        let sender = get_sender();
        assert!(
            PayoutRecordTable::read()
                .get_index_pk()
                .get(&claim_id)
                .is_none(),
            "Payout already disbursed for claim_id"
        );

        if let Some(case_id) = triage_case_id {
            let receipt = psibase::services::claims::Wrapper::call().getTriageReceipt(case_id);
            let already_disbursed: u64 = PayoutRecordTable::read()
                .get_index_by_triage_case()
                .range((Some(case_id), 0)..=(Some(case_id), u64::MAX))
                .map(|p| p.amount.value)
                .fold(0u64, |acc, v| acc.saturating_add(v));
            validate_triage_receipt_payout(
                receipt.as_ref(),
                amount,
                already_disbursed,
                &evidence_hash,
            );
            let receipt = receipt.unwrap();
            assert!(
                sender == CLAIM_COUNCIL
                    || sender == SERVICE
                    || sender == recipient
                    || sender == receipt.namespace,
                "Unauthorized caller '{}' for triaged risk pool payout",
                sender
            );
        } else {
            assert!(
                sender == CLAIM_COUNCIL || sender == SERVICE,
                "Only Claims or RiskPool governance may disburse without triage_case_id"
            );
        }

        let mut pool = RiskPoolTable::read()
            .get_index_pk()
            .get(&pool_id)
            .expect("Pool DNE");
        validate_payout(amount, pool.reserve_balance);
        muabase_core::validate_non_zero_digest(&evidence_hash.0, "evidence_hash")
            .unwrap_or_else(|e| panic!("{e}"));

        pool.reserve_balance = pool.reserve_balance - amount;
        pool.total_claims_paid = pool.total_claims_paid + amount;
        RiskPoolTable::new().put(&pool).unwrap();

        let payout = PayoutRecord {
            claim_id,
            triage_case_id,
            pool_id,
            recipient,
            amount,
            evidence_hash,
            authorized_by: sender,
            timestamp: Transact::call().currentBlock().time.seconds(),
        };
        PayoutRecordTable::new().put(&payout).unwrap();

        // Credit recipient from risk pool reserve
        Tokens::call().credit(
            pool.token_id,
            recipient,
            amount,
            "Risk Pool Payout".into(),
        );

        Wrapper::emit()
            .history()
            .payoutDisbursed(claim_id, recipient, amount);
    }

    /// Pull-based triaged claim payout unconditionally verified against `claims::getTriageReceipt(triage_case_id)`.
    #[action]
    pub fn disburseTriagedPayout(
        triage_case_id: u64,
        pool_id: u32,
        recipient: AccountNumber,
        amount: Quantity,
        evidence_hash: Checksum256,
    ) {
        disbursePayout(
            triage_case_id,
            pool_id,
            recipient,
            amount,
            evidence_hash,
            Some(triage_case_id),
        );
    }

    /// Distributes underwriting surplus pro-rata back to zero-incident members at epoch end
    #[action]
    pub fn distributeSurplus(pool_id: u32, epoch_id: u32) {
        assert_eq!(
            get_sender(),
            SERVICE,
            "Only riskpool governance may settle epoch surplus"
        );
        let mut pool = RiskPoolTable::read()
            .get_index_pk()
            .get(&pool_id)
            .expect("Pool DNE");
        assert_eq!(epoch_id, pool.current_epoch, "Can only settle current epoch");

        let total_in = pool.total_contributions.value;
        let total_out = pool.total_claims_paid.value;

        let distributable =
            compute_distributable_surplus(total_in, total_out, pool.surplus_rebate_bps);
        if distributable > 0 {
            pool.reserve_balance = pool.reserve_balance - distributable.into();

            Wrapper::emit()
                .history()
                .surplusDistributed(pool_id, epoch_id, distributable.into());
        }

        // Advance epoch
        pool.current_epoch += 1;
        pool.total_contributions = 0.into();
        pool.total_claims_paid = 0.into();
        RiskPoolTable::new().put(&pool).unwrap();
    }

    #[event(history)]
    pub fn contributionReceived(pool_id: u32, contributor: AccountNumber, amount: Quantity) {}

    #[event(history)]
    pub fn payoutDisbursed(claim_id: u64, recipient: AccountNumber, amount: Quantity) {}

    #[event(history)]
    pub fn surplusDistributed(pool_id: u32, epoch_id: u32, distributable_surplus: Quantity) {}

    struct Query;

    #[Object]
    impl Query {
        async fn get_pool(&self, pool_id: u32) -> Option<RiskPool> {
            RiskPoolTable::read().get_index_pk().get(&pool_id)
        }

        async fn get_payout(&self, claim_id: u64) -> Option<PayoutRecord> {
            PayoutRecordTable::read().get_index_pk().get(&claim_id)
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

#[cfg(all(test, target_family = "wasm"))]
mod wasm_tests {
    #[psibase::test_case(packages("RiskPool"))]
    fn package_installs(_chain: psibase::Chain) -> Result<(), psibase::Error> {
        Ok(())
    }
}
