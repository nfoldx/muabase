#[psibase::service_tables]
pub mod tables {
    use async_graphql::SimpleObject;
    use psibase::{AccountNumber, Checksum256, Pack, Table, ToSchema, Unpack};
    use serde::{Deserialize, Serialize};

    #[table(name = "RankingIdTable", index = 0)]
    #[derive(Default, Pack, Unpack, ToSchema, Serialize, Deserialize, Debug)]
    pub struct RankingIdRow {
        pub next_id: u64,
    }
    impl RankingIdRow {
        #[primary_key]
        pub fn pk(&self) {}

        pub fn next_id() -> u64 {
            let table = RankingIdTable::new();
            let mut row = table.get_index_pk().get(&()).unwrap_or_default();
            loop {
                row.next_id = muabase_core::next_seq_id(row.next_id)
                    .unwrap_or_else(|e| panic!("{e}"));
                if RankingRoundTable::read()
                    .get_index_pk()
                    .get(&row.next_id)
                    .is_none()
                    && RankingReceiptTable::read()
                        .get_index_pk()
                        .get(&row.next_id)
                        .is_none()
                {
                    break;
                }
            }
            table.put(&row).unwrap();
            row.next_id
        }
    }

    #[derive(
        Default, Pack, Unpack, ToSchema, SimpleObject, Serialize, Deserialize, Debug, Clone,
        PartialEq, Eq,
    )]
    pub struct PairwiseBallotRecord {
        pub voter: AccountNumber,
        pub winner_digest: Checksum256,
        pub loser_digest: Checksum256,
        pub evidence_digest: Option<Checksum256>,
    }

    /// Tenant-isolated Schulze Condorcet ranking round over non-zero 32-byte artifact digests.
    /// Structurally prevents ranking human accounts.
    #[table(name = "RankingRoundTable", index = 1)]
    #[derive(
        Default, Pack, Unpack, ToSchema, SimpleObject, Serialize, Deserialize, Debug, Clone,
        PartialEq, Eq,
    )]
    pub struct RankingRoundRecord {
        pub round_id: u64,
        pub namespace: AccountNumber,
        pub owner: AccountNumber,
        pub candidate_digests: Vec<Checksum256>,
        pub conflict_set: Vec<AccountNumber>,
        pub required_domain: Option<String>,
        pub ballots: Vec<PairwiseBallotRecord>,
        pub finalized: bool,
    }
    impl RankingRoundRecord {
        #[primary_key]
        pub fn pk(&self) -> u64 {
            self.round_id
        }

        #[secondary_key(1)]
        pub fn by_namespace(&self) -> (AccountNumber, u64) {
            (self.namespace, self.round_id)
        }
    }

    #[derive(
        Default, Pack, Unpack, ToSchema, SimpleObject, Serialize, Deserialize, Debug, Clone,
        PartialEq, Eq,
    )]
    pub struct RankedCandidateRecord {
        pub candidate_digest: Checksum256,
        pub rank: u32,
        pub schulze_wins: u32,
        pub pairwise_wins: u32,
        pub pairwise_losses: u32,
    }

    /// Immutable pull-based Schulze Condorcet or anchored off-chain ranking receipt consumed by downstream apps.
    #[table(name = "RankingReceiptTable", index = 2)]
    #[derive(
        Default, Pack, Unpack, ToSchema, SimpleObject, Serialize, Deserialize, Debug, Clone,
        PartialEq, Eq,
    )]
    pub struct RankingReceiptRecord {
        pub round_id: u64,
        pub namespace: AccountNumber,
        pub candidate_count: u32,
        pub total_ballots: u32,
        pub rankings: Vec<RankedCandidateRecord>,
        pub receipt_hash: Checksum256,
        pub verifier_quorum_hash: Option<Checksum256>,
    }
    impl RankingReceiptRecord {
        #[primary_key]
        pub fn pk(&self) -> u64 {
            self.round_id
        }

        #[secondary_key(1)]
        pub fn by_namespace(&self) -> (AccountNumber, u64) {
            (self.namespace, self.round_id)
        }
    }
}
