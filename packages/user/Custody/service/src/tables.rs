#[psibase::service_tables]
#[allow(clippy::module_inception)]
pub mod tables {
    use async_graphql::SimpleObject;
    use psibase::{AccountNumber, Checksum256, Pack, Table, ToSchema, Unpack};
    use serde::{Deserialize, Serialize};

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
        pub next_attestation_id: u64,
        pub next_recovery_request_id: u64,
        pub next_purification_entry_id: u64,
    }
    impl SeqIdRow {
        #[primary_key]
        fn pk(&self) {}

        pub fn next_attestation() -> u64 {
            let table = SeqIdTable::new();
            let mut row = table.get_index_pk().get(&()).unwrap_or_default();
            row.next_attestation_id = muabase_core::next_seq_id(row.next_attestation_id)
                .unwrap_or_else(|e| panic!("{e}"));
            table.put(&row).unwrap();
            row.next_attestation_id
        }

        pub fn next_recovery_request() -> u64 {
            let table = SeqIdTable::new();
            let mut row = table.get_index_pk().get(&()).unwrap_or_default();
            row.next_recovery_request_id = muabase_core::next_seq_id(row.next_recovery_request_id)
                .unwrap_or_else(|e| panic!("{e}"));
            table.put(&row).unwrap();
            row.next_recovery_request_id
        }

        pub fn next_purification_entry() -> u64 {
            let table = SeqIdTable::new();
            let mut row = table.get_index_pk().get(&()).unwrap_or_default();
            row.next_purification_entry_id =
                muabase_core::next_seq_id(row.next_purification_entry_id)
                    .unwrap_or_else(|e| panic!("{e}"));
            table.put(&row).unwrap();
            row.next_purification_entry_id
        }
    }

    #[table(name = "CustodianTable", index = 2)]
    #[derive(
        Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone, PartialEq, Eq,
    )]
    pub struct CustodianRecord {
        pub account: AccountNumber,
        pub label: String,
        pub license_registry_hash: Checksum256,
        pub active: bool,
        pub registered_at: u64,
    }
    impl CustodianRecord {
        #[primary_key]
        fn pk(&self) -> AccountNumber {
            self.account
        }
    }

    #[table(name = "CompartmentTable", index = 3)]
    #[derive(
        Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone, PartialEq, Eq,
    )]
    pub struct CompartmentRecord {
        pub custodian: AccountNumber,
        pub compartment: String,
        pub asset_id: u32,
        pub total_liabilities: u64,
        pub max_attestation_age_sec: u64,
        pub status: String,
        pub last_verified_reserve: u64,
        pub last_attested_at: u64,
        pub last_proof_hash: Checksum256,
    }
    impl CompartmentRecord {
        #[primary_key]
        fn pk(&self) -> (AccountNumber, String, u32) {
            (self.custodian, self.compartment.clone(), self.asset_id)
        }
    }

    #[table(name = "AccountBalanceTable", index = 4)]
    #[derive(
        Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone, PartialEq, Eq,
    )]
    pub struct AccountBalanceRecord {
        pub custodian: AccountNumber,
        pub compartment: String,
        pub asset_id: u32,
        pub owner: AccountNumber,
        pub balance: u64,
    }
    impl AccountBalanceRecord {
        #[primary_key]
        fn pk(&self) -> (AccountNumber, String, u32, AccountNumber) {
            (
                self.custodian,
                self.compartment.clone(),
                self.asset_id,
                self.owner,
            )
        }

        #[secondary_key(1)]
        fn by_owner(&self) -> (AccountNumber, AccountNumber, String, u32) {
            (
                self.owner,
                self.custodian,
                self.compartment.clone(),
                self.asset_id,
            )
        }
    }

    #[table(name = "EscrowLockTable", index = 5)]
    #[derive(
        Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone, PartialEq, Eq,
    )]
    pub struct EscrowLockRecord {
        pub custodian: AccountNumber,
        pub asset_id: u32,
        pub contract_id: u64,
        pub payer: AccountNumber,
        pub locked_amount: u64,
        pub released_amount: u64,
    }
    impl EscrowLockRecord {
        #[primary_key]
        fn pk(&self) -> (AccountNumber, u32, u64) {
            (self.custodian, self.asset_id, self.contract_id)
        }
    }

    #[table(name = "ReserveAttestationTable", index = 6)]
    #[derive(
        Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone, PartialEq, Eq,
    )]
    pub struct ReserveAttestationRecord {
        pub attestation_id: u64,
        pub custodian: AccountNumber,
        pub compartment: String,
        pub asset_id: u32,
        pub auditor: AccountNumber,
        pub verified_reserve: u64,
        pub proof_hash: Checksum256,
        pub attested_at: u64,
    }
    impl ReserveAttestationRecord {
        #[primary_key]
        fn pk(&self) -> u64 {
            self.attestation_id
        }

        #[secondary_key(1)]
        fn by_compartment(&self) -> (AccountNumber, String, u32, u64) {
            (
                self.custodian,
                self.compartment.clone(),
                self.asset_id,
                self.attestation_id,
            )
        }
    }

    #[table(name = "CustodyPolicyTable", index = 7)]
    #[derive(
        Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone, PartialEq, Eq,
    )]
    pub struct CustodyPolicyRecord {
        pub account: AccountNumber,
        pub mode: String,
        pub custodian: Option<AccountNumber>,
        pub guardian_circle_id: Option<u64>,
        pub timelock_sec: u64,
        pub mirath_directive_hash: Option<Checksum256>,
        pub intent_hash: Checksum256,
    }
    impl CustodyPolicyRecord {
        #[primary_key]
        fn pk(&self) -> AccountNumber {
            self.account
        }
    }

    #[table(name = "RecoveryRequestTable", index = 8)]
    #[derive(
        Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone, PartialEq, Eq,
    )]
    pub struct RecoveryRequestRecord {
        pub request_id: u64,
        pub account: AccountNumber,
        pub kind: String,
        pub proposer: AccountNumber,
        pub new_controller: AccountNumber,
        pub evidence_hash: Checksum256,
        pub guardian_approved: bool,
        pub custodian_approved: bool,
        pub user_approved: bool,
        pub created_at: u64,
        pub unlock_at: u64,
        pub executed: bool,
    }
    impl RecoveryRequestRecord {
        #[primary_key]
        fn pk(&self) -> u64 {
            self.request_id
        }

        #[secondary_key(1)]
        fn by_account(&self) -> (AccountNumber, u64) {
            (self.account, self.request_id)
        }
    }

    #[table(name = "PurificationLedgerTable", index = 9)]
    #[derive(
        Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone, PartialEq, Eq,
    )]
    pub struct PurificationLedgerRecord {
        pub entry_id: u64,
        pub custodian: AccountNumber,
        pub asset_id: u32,
        pub amount: u64,
        pub charity_account: AccountNumber,
        pub statement_hash: Checksum256,
        pub purified_at: u64,
    }
    impl PurificationLedgerRecord {
        #[primary_key]
        fn pk(&self) -> u64 {
            self.entry_id
        }

        #[secondary_key(1)]
        fn by_custodian(&self) -> (AccountNumber, u32, u64) {
            (self.custodian, self.asset_id, self.entry_id)
        }
    }

    #[derive(Serialize, Deserialize, SimpleObject, Debug, Clone, PartialEq, Eq)]
    pub struct PrudentialSnapshotGql {
        pub custodian: AccountNumber,
        pub compartment: String,
        pub asset_id: u32,
        pub solvency_status: String,
        pub total_liabilities: u64,
        pub verified_reserve: u64,
        pub zero_commingling_enforced: bool,
        pub total_purified_to_charity: u64,
        pub last_attested_at: u64,
        pub receipt_leaf_hash: Checksum256,
    }
}
