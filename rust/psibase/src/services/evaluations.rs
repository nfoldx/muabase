#[crate::service(name = "evals", dispatch = false, psibase_mod = "crate")]
#[allow(non_snake_case, unused_variables)]
pub mod Service {
    use crate::{AccountNumber, Checksum256, Pack, ToSchema, Unpack};
    use async_graphql::SimpleObject;
    use serde::{Deserialize, Serialize};

    #[derive(
        Default, Pack, Unpack, ToSchema, SimpleObject, Serialize, Deserialize, Debug, Clone,
        PartialEq, Eq,
    )]
    #[fracpack(fracpack_mod = "fracpack")]
    pub struct RankedCandidateRecord {
        pub candidate_digest: Checksum256,
        pub rank: u32,
        pub schulze_wins: u32,
        pub pairwise_wins: u32,
        pub pairwise_losses: u32,
    }

    #[derive(
        Default, Pack, Unpack, ToSchema, SimpleObject, Serialize, Deserialize, Debug, Clone,
        PartialEq, Eq,
    )]
    #[fracpack(fracpack_mod = "fracpack")]
    pub struct RankingReceiptRecord {
        pub round_id: u64,
        pub namespace: AccountNumber,
        pub candidate_count: u32,
        pub total_ballots: u32,
        pub rankings: Vec<RankedCandidateRecord>,
        pub receipt_hash: Checksum256,
        pub verifier_quorum_hash: Option<Checksum256>,
    }

    /// Creates a tenant-isolated Schulze Condorcet ranking round over non-zero 32-byte artifact digests.
    #[action]
    fn createRankingRound(
        namespace: AccountNumber,
        candidate_digests: Vec<Checksum256>,
        conflict_set: Vec<AccountNumber>,
        required_domain: Option<String>,
    ) -> u64 {
        unimplemented!()
    }

    /// Records a pairwise Condorcet ballot (`winner_digest > loser_digest`) in an open `RankingRound`.
    #[action]
    fn recordPairwiseVote(
        round_id: u64,
        winner_digest: Checksum256,
        loser_digest: Checksum256,
        evidence_digest: Option<Checksum256>,
    ) {
        unimplemented!()
    }

    /// Finalizes a `RankingRound` using deterministic Schulze Condorcet strongest-path resolution
    /// and stores an immutable pull-based `RankingReceipt`.
    #[action]
    fn finalizeRankingRound(round_id: u64) -> RankingReceiptRecord {
        unimplemented!()
    }

    /// Anchors an immutable off-chain Condorcet tally receipt into `RankingReceiptTable`,
    /// validating non-zero SHA-256 `receipt_hash` and `verifier_quorum_hash` digests.
    #[action]
    fn anchorOffchainRankingReceipt(
        namespace: AccountNumber,
        round_id: u64,
        receipt_hash: Checksum256,
        candidate_count: u32,
        ballot_count: u32,
        verifier_quorum_hash: Checksum256,
    ) {
        unimplemented!()
    }

    /// Returns the immutable pull-based `RankingReceipt` for a finalized round.
    #[action]
    fn getRankingReceipt(round_id: u64) -> Option<RankingReceiptRecord> {
        unimplemented!()
    }

    #[event(history)]
    pub fn ranking_round_created(namespace: AccountNumber, round_id: u64) {}

    #[event(history)]
    pub fn ranking_round_finalized(
        namespace: AccountNumber,
        round_id: u64,
        receipt_hash: Checksum256,
    ) {
    }
}

#[test]
fn verify_schema() {
    crate::assert_schema_matches_package::<Wrapper>();
}
