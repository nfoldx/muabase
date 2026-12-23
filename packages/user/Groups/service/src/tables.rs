#[allow(clippy::module_inception)]
#[psibase::service_tables]
pub mod tables {
    use async_graphql::SimpleObject;
    use psibase::{AccountNumber, Checksum256, Pack, Table, ToSchema, Unpack};
    use serde::{Deserialize, Serialize};

    #[allow(dead_code)]
    pub const CIRCLE_LIFECYCLE_MILESTONE: u8 = 0;
    #[allow(dead_code)]
    pub const CIRCLE_LIFECYCLE_EPOCH: u8 = 1;
    #[allow(dead_code)]
    pub const CIRCLE_LIFECYCLE_STANDING: u8 = 2;

    pub const CIRCLE_STATUS_ACTIVE: u8 = 0;
    pub const CIRCLE_STATUS_CLOSED: u8 = 1;

    #[table(name = "InitTable", index = 0)]
    #[derive(Serialize, Deserialize, ToSchema, Pack, Unpack, Debug, Default)]
    pub struct InitRow {}
    impl InitRow {
        #[primary_key]
        fn pk(&self) {}
    }

    #[table(name = "SeqIdTable", index = 1)]
    #[derive(Serialize, Deserialize, ToSchema, Pack, Unpack, Debug, Default)]
    pub struct SeqIdRow {
        pub next_group_id: u64,
        pub next_circle_id: u64,
        pub next_recall_id: u64,
        pub next_selection_id: u64,
    }
    impl SeqIdRow {
        #[primary_key]
        fn pk(&self) {}

        pub fn next_group() -> u64 {
            let table = SeqIdTable::new();
            let mut row = table.get_index_pk().get(&()).unwrap_or_default();
            row.next_group_id = muabase_core::next_seq_id(row.next_group_id)
                .unwrap_or_else(|e| panic!("{e}"));
            table.put(&row).unwrap();
            row.next_group_id
        }

        pub fn next_circle() -> u64 {
            let table = SeqIdTable::new();
            let mut row = table.get_index_pk().get(&()).unwrap_or_default();
            row.next_circle_id = muabase_core::next_seq_id(row.next_circle_id)
                .unwrap_or_else(|e| panic!("{e}"));
            table.put(&row).unwrap();
            row.next_circle_id
        }

        pub fn next_recall() -> u64 {
            let table = SeqIdTable::new();
            let mut row = table.get_index_pk().get(&()).unwrap_or_default();
            row.next_recall_id = muabase_core::next_seq_id(row.next_recall_id)
                .unwrap_or_else(|e| panic!("{e}"));
            table.put(&row).unwrap();
            row.next_recall_id
        }

        pub fn next_selection() -> u64 {
            let table = SeqIdTable::new();
            let mut row = table.get_index_pk().get(&()).unwrap_or_default();
            row.next_selection_id = muabase_core::next_seq_id(row.next_selection_id)
                .unwrap_or_else(|e| panic!("{e}"));
            table.put(&row).unwrap();
            row.next_selection_id
        }
    }

    /// Standing or concentric recursive Group (trade guild, cooperative, chapter, or time-bounded cohort).
    #[table(name = "GroupTable", index = 2)]
    #[derive(Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone)]
    pub struct Group {
        pub group_id: u64,
        pub account: Option<AccountNumber>,
        pub parent_group_id: Option<u64>,
        pub concentric_depth: u8,
        pub founder: AccountNumber,
        pub label: String,
        pub charter_hash: Checksum256,
        pub required_domain: Option<String>,
        pub ends_at: Option<u64>,
        pub created_at: u64,
    }
    impl Group {
        #[primary_key]
        fn pk(&self) -> u64 {
            self.group_id
        }

        #[secondary_key(1)]
        fn by_account(&self) -> (Option<AccountNumber>, u64) {
            (self.account, self.group_id)
        }

        #[secondary_key(2)]
        fn by_parent(&self) -> (Option<u64>, u64) {
            (self.parent_group_id, self.group_id)
        }
    }

    /// Membership roster for a standing or concentric Group.
    #[table(name = "GroupMemberTable", index = 3)]
    #[derive(Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone)]
    pub struct GroupMember {
        pub group_id: u64,
        pub member: AccountNumber,
        pub role: String,
        pub active: bool,
        pub joined_at: u64,
    }
    impl GroupMember {
        #[primary_key]
        fn pk(&self) -> (u64, AccountNumber) {
            (self.group_id, self.member)
        }

        #[secondary_key(1)]
        fn by_member(&self) -> (AccountNumber, u64) {
            (self.member, self.group_id)
        }
    }

    /// Bounded deliberation, review, and stewardship Circle (default 3–7 peers; Halaqah).
    #[table(name = "CircleTable", index = 4)]
    #[derive(Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone)]
    pub struct Circle {
        pub circle_id: u64,
        pub parent_group_id: Option<u64>,
        pub parent_circle_id: Option<u64>,
        pub namespace: AccountNumber,
        pub creator: AccountNumber,
        pub label: String,
        pub mandate_hash: Checksum256,
        pub lifecycle: u8,
        pub status: u8,
        pub concentric_depth: u8,
        pub min_size: u16,
        pub max_size: u16,
        pub quorum_threshold: u8,
        pub required_domain: Option<String>,
        pub members: Vec<AccountNumber>,
        pub elected_delegate: Option<AccountNumber>,
        pub delegate_expires_at: Option<u64>,
        pub decision_receipt_hash: Option<Checksum256>,
    }
    impl Circle {
        #[primary_key]
        fn pk(&self) -> u64 {
            self.circle_id
        }

        #[secondary_key(1)]
        fn by_group(&self) -> (Option<u64>, u64) {
            (self.parent_group_id, self.circle_id)
        }

        #[secondary_key(2)]
        fn by_namespace(&self) -> (AccountNumber, u64) {
            (self.namespace, self.circle_id)
        }

        #[secondary_key(3)]
        fn by_parent_circle(&self) -> (Option<u64>, u64) {
            (self.parent_circle_id, self.circle_id)
        }
    }

    /// Action-scoped `auth-dyn` policy binding (`(service, method)` -> `(service, "*")` -> `("*", "*")`).
    #[table(name = "AuthPolicyBindingTable", index = 5)]
    #[derive(Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone)]
    pub struct AuthPolicyBinding {
        pub account: AccountNumber,
        pub service_name: String,
        pub method_name: String,
        pub circle_id: u64,
    }
    impl AuthPolicyBinding {
        #[primary_key]
        fn pk(&self) -> (AccountNumber, String, String) {
            (
                self.account,
                self.service_name.clone(),
                self.method_name.clone(),
            )
        }

        #[secondary_key(1)]
        fn by_circle(&self) -> (u64, AccountNumber, String, String) {
            (
                self.circle_id,
                self.account,
                self.service_name.clone(),
                self.method_name.clone(),
            )
        }
    }

    /// Evidence-gated binary recall case (zero subjective people-ranking).
    #[table(name = "RecallCaseTable", index = 6)]
    #[derive(Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone)]
    pub struct RecallCase {
        pub recall_id: u64,
        pub group_id: u64,
        pub circle_id: u64,
        pub target: AccountNumber,
        pub proposer: AccountNumber,
        pub evidence_digest: Checksum256,
        pub required_approvals: u8,
        pub approvals: Vec<AccountNumber>,
        pub executed: bool,
    }
    impl RecallCase {
        #[primary_key]
        fn pk(&self) -> u64 {
            self.recall_id
        }

        #[secondary_key(1)]
        fn by_group(&self) -> (u64, u64) {
            (self.group_id, self.recall_id)
        }
    }

    /// Opt-in single-delegate Shura selection (emits term-limited delegate without rank score).
    #[table(name = "DelegateSelectionTable", index = 7)]
    #[derive(Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone)]
    pub struct DelegateSelection {
        pub selection_id: u64,
        pub circle_id: u64,
        pub opener: AccountNumber,
        pub term_end_sec: u64,
        pub opt_in_candidates: Vec<AccountNumber>,
        pub mandate_hashes: Vec<Checksum256>,
        pub voters: Vec<AccountNumber>,
        pub choices: Vec<AccountNumber>,
        pub elected_delegate: Option<AccountNumber>,
    }
    impl DelegateSelection {
        #[primary_key]
        fn pk(&self) -> u64 {
            self.selection_id
        }

        #[secondary_key(1)]
        fn by_circle(&self) -> (u64, u64) {
            (self.circle_id, self.selection_id)
        }
    }
}
