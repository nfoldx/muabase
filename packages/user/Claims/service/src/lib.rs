#![allow(non_snake_case)]

pub mod domain;
mod tables;
#[cfg(test)]
mod tests;

#[allow(clippy::too_many_arguments)]
#[psibase::service(name = "claims", tables = "tables::tables")]
pub mod service {
    pub use crate::domain::{apply_triage_vote, build_triage_case, MIN_TRIAGE_QUORUM};
    use crate::tables::tables::*;
    use async_graphql::Object;
    use psibase::services::events;
    use psibase::services::tokens::Quantity;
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
        add_index("triageCaseSubmitted", 0);
        add_index("triageCaseResolved", 0);
    }

    #[pre_action(exclude(init))]
    fn check_init() {
        InitTable::read()
            .get_index_pk()
            .get(&())
            .expect("claims service not initialized");
    }

    /// Submits a tenant-isolated k-of-n bounded triage case with non-zero SHA-256 evidence digests.
    #[action]
    pub fn submitTriageCase(
        namespace: AccountNumber,
        evidence_digests: Vec<Checksum256>,
        conflict_set: Vec<AccountNumber>,
        cap_amount: Quantity,
        required_approvals: u8,
    ) -> u64 {
        let proposer = get_sender();
        let case_id = CouncilIdRow::next_id();
        let case = build_triage_case(
            case_id,
            namespace,
            proposer,
            conflict_set,
            evidence_digests,
            cap_amount,
            required_approvals,
        );

        TriageCaseTable::new().put(&case).unwrap();
        Wrapper::emit()
            .history()
            .triageCaseSubmitted(case_id, namespace, proposer, cap_amount);

        case_id
    }

    /// Casts an independent voter's decision on a pending `TriageCase`.
    /// When quorum is reached, writes an immutable pull-based `TriageReceipt` without pushing
    /// domain-specific side effects into other services.
    #[action]
    pub fn voteTriageCase(case_id: u64, approve: bool, approved_amount: Quantity) {
        let voter = get_sender();
        let case = TriageCaseTable::read()
            .get_index_pk()
            .get(&case_id)
            .expect("TriageCase DNE");

        let (updated, receipt) = apply_triage_vote(case, voter, approve, approved_amount);
        TriageCaseTable::new().put(&updated).unwrap();

        if let Some(receipt) = receipt {
            let approved = receipt.approved;
            let amount = receipt.approved_amount;
            let namespace = receipt.namespace;
            let receipt_hash = receipt.receipt_hash.clone();
            TriageReceiptTable::new().put(&receipt).unwrap();
            Wrapper::emit()
                .history()
                .triageCaseResolved(case_id, namespace, approved, amount, receipt_hash);
        }
    }

    /// Returns the immutable `TriageReceipt` for a finalized case, if present.
    #[action]
    pub fn getTriageReceipt(case_id: u64) -> Option<TriageReceipt> {
        TriageReceiptTable::read().get_index_pk().get(&case_id)
    }

    #[event(history)]
    pub fn triageCaseSubmitted(
        case_id: u64,
        namespace: AccountNumber,
        proposer: AccountNumber,
        cap_amount: Quantity,
    ) {
    }

    #[event(history)]
    pub fn triageCaseResolved(
        case_id: u64,
        namespace: AccountNumber,
        approved: bool,
        approved_amount: Quantity,
        receipt_hash: Checksum256,
    ) {
    }

    struct Query;

    #[Object]
    impl Query {
        async fn get_triage_case(&self, case_id: u64) -> Option<TriageCase> {
            TriageCaseTable::read().get_index_pk().get(&case_id)
        }

        async fn get_triage_receipt(&self, case_id: u64) -> Option<TriageReceipt> {
            TriageReceiptTable::read().get_index_pk().get(&case_id)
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
    #[psibase::test_case(packages("Claims"))]
    fn package_installs(_chain: psibase::Chain) -> Result<(), psibase::Error> {
        Ok(())
    }
}
