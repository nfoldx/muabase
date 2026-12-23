#[allow(clippy::module_inception)]
#[psibase::service_tables]
pub mod tables {
    use async_graphql::SimpleObject;
    use psibase::services::tokens::Quantity;
    use psibase::{AccountNumber, Checksum256, Pack, Table, ToSchema, Unpack};
    use serde::{Deserialize, Serialize};

    pub const TRIAGE_STATUS_PENDING: u8 = 0;
    pub const TRIAGE_STATUS_APPROVED: u8 = 1;
    pub const TRIAGE_STATUS_REJECTED: u8 = 2;

    #[table(name = "InitTable", index = 0)]
    #[derive(Serialize, Deserialize, ToSchema, Pack, Unpack, Debug, Default)]
    pub struct InitRow {}
    impl InitRow {
        #[primary_key]
        fn pk(&self) {}
    }

    #[table(name = "CouncilIdTable", index = 1)]
    #[derive(Serialize, Deserialize, ToSchema, Pack, Unpack, Debug, Default)]
    pub struct CouncilIdRow {
        pub next_id: u64,
    }
    impl CouncilIdRow {
        #[primary_key]
        fn pk(&self) {}

        pub fn next_id() -> u64 {
            let table = CouncilIdTable::new();
            let mut row = table.get_index_pk().get(&()).unwrap_or_default();
            row.next_id = muabase_core::next_seq_id(row.next_id)
                .unwrap_or_else(|e| panic!("{e}"));
            table.put(&row).unwrap();
            row.next_id
        }
    }

    /// Tenant-isolated k-of-n bounded peer triage case (Majlis al-Tahkim).
    /// Domain-agnostic: any aligned app submits SHA-256 evidence digests, a conflict recusal set,
    /// and a positive cap amount, and pulls the resulting immutable `TriageReceipt` on finalization.
    #[table(name = "TriageCaseTable", index = 2)]
    #[derive(Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone)]
    pub struct TriageCase {
        pub case_id: u64,
        pub namespace: AccountNumber,
        pub proposer: AccountNumber,
        pub conflict_set: Vec<AccountNumber>,
        pub evidence_digests: Vec<Checksum256>,
        pub cap_amount: Quantity,
        pub approved_amount: Quantity,
        pub required_approvals: u8,
        pub status: u8,
        pub approvals: Vec<AccountNumber>,
        pub rejections: Vec<AccountNumber>,
    }
    impl TriageCase {
        #[primary_key]
        fn pk(&self) -> u64 {
            self.case_id
        }

        #[secondary_key(1)]
        fn by_namespace(&self) -> (AccountNumber, u64) {
            (self.namespace, self.case_id)
        }
    }

    /// Immutable pull-based resolution receipt written when a `TriageCase` reaches quorum.
    #[table(name = "TriageReceiptTable", index = 3)]
    #[derive(Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone)]
    pub struct TriageReceipt {
        pub case_id: u64,
        pub namespace: AccountNumber,
        pub approved: bool,
        pub approved_amount: Quantity,
        pub evidence_digests: Vec<Checksum256>,
        pub deciding_voters: Vec<AccountNumber>,
        pub receipt_hash: Checksum256,
    }
    impl TriageReceipt {
        #[primary_key]
        fn pk(&self) -> u64 {
            self.case_id
        }

        #[secondary_key(1)]
        fn by_namespace(&self) -> (AccountNumber, u64) {
            (self.namespace, self.case_id)
        }
    }
}
