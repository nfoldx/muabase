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
        pub next_endowment_id: u64,
        pub next_proposal_id: u64,
        pub next_recovery_id: u64,
    }
    impl SeqIdRow {
        #[primary_key]
        fn pk(&self) {}

        pub fn next_endowment() -> u64 {
            let table = SeqIdTable::new();
            let mut row = table.get_index_pk().get(&()).unwrap_or_default();
            row.next_endowment_id = muabase_core::next_seq_id(row.next_endowment_id)
                .unwrap_or_else(|e| panic!("{e}"));
            table.put(&row).unwrap();
            row.next_endowment_id
        }

        pub fn next_proposal() -> u64 {
            let table = SeqIdTable::new();
            let mut row = table.get_index_pk().get(&()).unwrap_or_default();
            row.next_proposal_id = muabase_core::next_seq_id(row.next_proposal_id)
                .unwrap_or_else(|e| panic!("{e}"));
            table.put(&row).unwrap();
            row.next_proposal_id
        }

        pub fn next_recovery() -> u64 {
            let table = SeqIdTable::new();
            let mut row = table.get_index_pk().get(&()).unwrap_or_default();
            row.next_recovery_id = muabase_core::next_seq_id(row.next_recovery_id)
                .unwrap_or_else(|e| panic!("{e}"));
            table.put(&row).unwrap();
            row.next_recovery_id
        }
    }

    /// Rule-locked Waqf / Masjid Endowment with immutable corpus preservation (`Hifz Asl al-Waqf`).
    #[table(name = "EndowmentTable", index = 2)]
    #[derive(
        Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone, PartialEq, Eq,
    )]
    pub struct Endowment {
        pub endowment_id: u64,
        pub founder: AccountNumber,
        pub custodian_account: Option<AccountNumber>,
        pub intent_hash: Checksum256,
        pub label: String,
        pub corpus_principal: u64,
        pub yield_balance: u64,
        pub total_disbursed: u64,
        pub shurut_hash: Checksum256,
        pub scholar_attestation_hash: Checksum256,
        pub allowed_categories: Vec<String>,
        pub max_single_disbursement: u64,
        pub board_members: Vec<AccountNumber>,
        pub quorum_threshold: u32,
        pub principal_locked: bool,
    }
    impl Endowment {
        #[primary_key]
        fn pk(&self) -> u64 {
            self.endowment_id
        }
    }

    /// Board-quorum disbursement proposal & settled Merkle audit receipt.
    #[table(name = "DisbursementTable", index = 3)]
    #[derive(
        Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone, PartialEq, Eq,
    )]
    pub struct DisbursementProposal {
        pub proposal_id: u64,
        pub endowment_id: u64,
        pub proposer: AccountNumber,
        pub recipient: AccountNumber,
        pub category: String,
        pub amount: u64,
        pub evidence_commitment_hash: Checksum256,
        pub approvals: Vec<AccountNumber>,
        pub executed: bool,
        pub receipt_leaf_hash: Option<Checksum256>,
    }
    impl DisbursementProposal {
        #[primary_key]
        fn pk(&self) -> u64 {
            self.proposal_id
        }
    }

    /// Board-quorum treasurer key rotation / recovery proposal.
    #[table(name = "KeyRecoveryTable", index = 4)]
    #[derive(
        Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone, PartialEq, Eq,
    )]
    pub struct KeyRecoveryProposal {
        pub recovery_id: u64,
        pub endowment_id: u64,
        pub old_member: AccountNumber,
        pub new_member: AccountNumber,
        pub new_pubkey_spki_hash: Checksum256,
        pub approvals: Vec<AccountNumber>,
        pub executed: bool,
    }
    impl KeyRecoveryProposal {
        #[primary_key]
        fn pk(&self) -> u64 {
            self.recovery_id
        }
    }

    #[derive(Serialize, Deserialize, SimpleObject, Debug, Clone, PartialEq, Eq, Default)]
    pub struct AggregateTreasury {
        pub endowment_count: u64,
        pub total_corpus_locked: u64,
        pub total_yield_available: u64,
        pub total_disbursed: u64,
    }

    /// Companion *shurut* periodic tranche policy (preserves `EndowmentTable` binary layout).
    #[table(name = "PeriodPolicyTable", index = 5)]
    #[derive(
        Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone, PartialEq, Eq,
    )]
    pub struct PeriodPolicyRow {
        pub endowment_id: u64,
        pub period_cap_bps: u16,
        pub max_period_yield_bps: u16,
        pub tranche_category: String,
        pub tranche_sink_account: AccountNumber,
        pub auditor_badge_domain: String,
        pub allow_auditor_co_attest: bool,
        pub auto_release_on_auditor_attest: bool,
        pub intent_hash: Checksum256,
        pub locked: bool,
    }
    impl PeriodPolicyRow {
        #[primary_key]
        fn pk(&self) -> u64 {
            self.endowment_id
        }
    }

    /// Off-chain brokerage/Sukuk yield statement attestation awaiting board or auditor witness quorum.
    #[table(name = "YieldAttestationTable", index = 6)]
    #[derive(
        Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone, PartialEq, Eq,
    )]
    pub struct YieldAttestationRow {
        pub attestation_id: u64,
        pub endowment_id: u64,
        pub period_id: String,
        pub revision: u32,
        pub supersedes_attestation_id: Option<u64>,
        pub statement_hash: Checksum256,
        pub gross_yield: u64,
        pub custody_expenses: u64,
        pub net_yield: u64,
        pub proposer: AccountNumber,
        pub approvals: Vec<AccountNumber>,
        pub auditor_witness: Option<AccountNumber>,
        pub auto_release_tranche: bool,
        pub finalized: bool,
        pub tranche_released: u64,
        pub yield_receipt_hash: Option<Checksum256>,
        pub tranche_receipt_hash: Option<Checksum256>,
    }
    impl YieldAttestationRow {
        #[primary_key]
        fn pk(&self) -> u64 {
            self.attestation_id
        }

        #[secondary_key(1)]
        fn by_endowment_period(&self) -> (u64, String, u64) {
            (self.endowment_id, self.period_id.clone(), self.attestation_id)
        }
    }

    /// Per-period cumulative *shurut* budget ledger preventing split-draw cap bypass.
    #[table(name = "PeriodLedgerTable", index = 7)]
    #[derive(
        Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone, PartialEq, Eq,
    )]
    pub struct PeriodLedgerRow {
        pub endowment_id: u64,
        pub period_id: String,
        pub period_cap_amount: u64,
        pub yield_attested: u64,
        pub tranche_released: u64,
    }
    impl PeriodLedgerRow {
        #[primary_key]
        fn pk(&self) -> (u64, String) {
            (self.endowment_id, self.period_id.clone())
        }
    }

    #[table(name = "YieldSeqTable", index = 8)]
    #[derive(Serialize, Deserialize, ToSchema, Pack, Unpack, Debug, Default)]
    pub struct YieldSeqRow {
        pub next_attestation_id: u64,
    }
    impl YieldSeqRow {
        #[primary_key]
        fn pk(&self) {}

        pub fn next_attestation() -> u64 {
            let table = YieldSeqTable::new();
            let mut row = table.get_index_pk().get(&()).unwrap_or_default();
            row.next_attestation_id = muabase_core::next_seq_id(row.next_attestation_id)
                .unwrap_or_else(|e| panic!("{e}"));
            table.put(&row).unwrap();
            row.next_attestation_id
        }
    }
}
