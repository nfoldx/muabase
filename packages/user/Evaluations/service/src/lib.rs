mod db;

#[psibase::service(name = "evals", tables = "db::tables", recursive = true)]
#[allow(non_snake_case)]
pub mod service {
    pub use crate::db::tables::*;
    use psibase::*;

    /// Pure domain guard checking whether a Condorcet voter holds an active `required_domain` badge.
    pub fn enforce_ranking_voter_badge(required_domain: Option<&str>, voter_has_badge: bool) {
        if let Some(domain) = required_domain {
            let clean = domain.trim();
            if !clean.is_empty() {
                assert!(
                    voter_has_badge,
                    "Voter does not hold required active domain badge '{}'",
                    clean
                );
            }
        }
    }

    /// Pure domain builder validating an off-chain Condorcet tally receipt anchor.
    pub fn build_offchain_ranking_receipt(
        namespace: AccountNumber,
        round_id: u64,
        receipt_hash: Checksum256,
        candidate_count: u32,
        ballot_count: u32,
        verifier_quorum_hash: Checksum256,
    ) -> RankingReceiptRecord {
        assert!(round_id > 0, "round_id must be positive");
        assert!(
            candidate_count >= 2,
            "Off-chain ranking receipt requires at least 2 distinct candidates"
        );
        assert!(
            ballot_count > 0,
            "Off-chain ranking receipt requires at least 1 ballot"
        );
        muabase_core::validate_non_zero_digest(&receipt_hash.0, "receipt_hash")
            .unwrap_or_else(|e| panic!("{e}"));
        muabase_core::validate_non_zero_digest(&verifier_quorum_hash.0, "verifier_quorum_hash")
            .unwrap_or_else(|e| panic!("{e}"));

        RankingReceiptRecord {
            round_id,
            namespace,
            candidate_count,
            total_ballots: ballot_count,
            rankings: Vec::new(),
            receipt_hash,
            verifier_quorum_hash: Some(verifier_quorum_hash),
        }
    }

    /// Creates a tenant-isolated Schulze Condorcet ranking round over non-zero 32-byte artifact digests.
    #[action]
    fn createRankingRound(
        namespace: AccountNumber,
        candidate_digests: Vec<Checksum256>,
        conflict_set: Vec<AccountNumber>,
        required_domain: Option<String>,
    ) -> u64 {
        let owner = get_sender();
        let round_id = RankingIdRow::next_id();

        let validated = muabase_core::create_ranking_round(
            round_id,
            namespace.to_string(),
            owner.to_string(),
            candidate_digests.iter().map(|d| d.0).collect(),
            conflict_set.iter().map(|a| a.to_string()).collect(),
            required_domain,
        )
        .unwrap_or_else(|e| panic!("{e}"));

        let mut normalized_conflicts = Vec::with_capacity(conflict_set.len());
        for acct in conflict_set {
            if !normalized_conflicts.contains(&acct) {
                normalized_conflicts.push(acct);
            }
        }

        let record = RankingRoundRecord {
            round_id,
            namespace,
            owner,
            candidate_digests,
            conflict_set: normalized_conflicts,
            required_domain: validated.required_domain,
            ballots: Vec::new(),
            finalized: false,
        };
        RankingRoundTable::new().put(&record).unwrap();
        Wrapper::emit()
            .history()
            .ranking_round_created(namespace, round_id);
        round_id
    }

    /// Records a pairwise Condorcet ballot (`winner_digest > loser_digest`) in an open `RankingRound`.
    #[action]
    fn recordPairwiseVote(
        round_id: u64,
        winner_digest: Checksum256,
        loser_digest: Checksum256,
        evidence_digest: Option<Checksum256>,
    ) {
        let voter = get_sender();
        let mut record = RankingRoundTable::read()
            .get_index_pk()
            .get(&round_id)
            .expect("RankingRound DNE");

        if let Some(ref domain) = record.required_domain {
            let voter_has_badge = psibase::services::credentials::Wrapper::call()
                .hasDomainBadge(voter, domain.clone());
            enforce_ranking_voter_badge(Some(domain), voter_has_badge);
        }

        let model = muabase_core::RankingRound {
            round_id: record.round_id,
            namespace: record.namespace.to_string(),
            owner: record.owner.to_string(),
            candidate_digests: record.candidate_digests.iter().map(|d| d.0).collect(),
            conflict_set: record.conflict_set.iter().map(|a| a.to_string()).collect(),
            required_domain: record.required_domain.clone(),
            ballots: record
                .ballots
                .iter()
                .map(|b| muabase_core::PairwiseBallot {
                    voter: b.voter.to_string(),
                    winner_digest: b.winner_digest.0,
                    loser_digest: b.loser_digest.0,
                    evidence_digest: b.evidence_digest.as_ref().map(|e| e.0),
                })
                .collect(),
            finalized: record.finalized,
        };

        let _updated = muabase_core::record_pairwise_ballot(
            model,
            voter.to_string(),
            winner_digest.0,
            loser_digest.0,
            evidence_digest.as_ref().map(|e| e.0),
        )
        .unwrap_or_else(|e| panic!("{e}"));

        record.ballots.push(PairwiseBallotRecord {
            voter,
            winner_digest,
            loser_digest,
            evidence_digest,
        });
        RankingRoundTable::new().put(&record).unwrap();
    }

    /// Finalizes a `RankingRound` using deterministic Schulze Condorcet strongest-path resolution
    /// and stores an immutable pull-based `RankingReceipt`.
    #[action]
    fn finalizeRankingRound(round_id: u64) -> RankingReceiptRecord {
        let sender = get_sender();
        let mut record = RankingRoundTable::read()
            .get_index_pk()
            .get(&round_id)
            .expect("RankingRound DNE");
        assert!(
            sender == record.owner || sender == record.namespace,
            "Only round owner or namespace may finalize RankingRound"
        );

        let model = muabase_core::RankingRound {
            round_id: record.round_id,
            namespace: record.namespace.to_string(),
            owner: record.owner.to_string(),
            candidate_digests: record.candidate_digests.iter().map(|d| d.0).collect(),
            conflict_set: record.conflict_set.iter().map(|a| a.to_string()).collect(),
            required_domain: record.required_domain.clone(),
            ballots: record
                .ballots
                .iter()
                .map(|b| muabase_core::PairwiseBallot {
                    voter: b.voter.to_string(),
                    winner_digest: b.winner_digest.0,
                    loser_digest: b.loser_digest.0,
                    evidence_digest: b.evidence_digest.as_ref().map(|e| e.0),
                })
                .collect(),
            finalized: record.finalized,
        };

        let (_finalized, receipt) =
            muabase_core::finalize_ranking_round(model).unwrap_or_else(|e| panic!("{e}"));

        record.finalized = true;
        RankingRoundTable::new().put(&record).unwrap();

        let receipt_record = RankingReceiptRecord {
            round_id: record.round_id,
            namespace: record.namespace,
            candidate_count: record.candidate_digests.len() as u32,
            total_ballots: receipt.total_ballots,
            rankings: receipt
                .rankings
                .into_iter()
                .map(|c| RankedCandidateRecord {
                    candidate_digest: Checksum256::from(c.candidate_digest),
                    rank: c.rank,
                    schulze_wins: c.schulze_wins,
                    pairwise_wins: c.pairwise_wins,
                    pairwise_losses: c.pairwise_losses,
                })
                .collect(),
            receipt_hash: Checksum256::from(receipt.receipt_hash),
            verifier_quorum_hash: None,
        };
        RankingReceiptTable::new().put(&receipt_record).unwrap();
        Wrapper::emit().history().ranking_round_finalized(
            record.namespace,
            record.round_id,
            receipt_record.receipt_hash.clone(),
        );
        receipt_record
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
        let sender = get_sender();
        assert!(
            RankingReceiptTable::read()
                .get_index_pk()
                .get(&round_id)
                .is_none(),
            "RankingReceipt already anchored for round_id {}",
            round_id
        );

        let receipt_record = build_offchain_ranking_receipt(
            namespace,
            round_id,
            receipt_hash.clone(),
            candidate_count,
            ballot_count,
            verifier_quorum_hash,
        );

        if let Some(mut round) = RankingRoundTable::read().get_index_pk().get(&round_id) {
            assert!(!round.finalized, "RankingRound is already finalized");
            assert_eq!(
                round.namespace, namespace,
                "Off-chain receipt namespace mismatch with RankingRound"
            );
            assert!(
                sender == round.owner || sender == round.namespace,
                "Only round owner or namespace may anchor receipt for an existing RankingRound"
            );
            round.finalized = true;
            RankingRoundTable::new().put(&round).unwrap();
        }

        RankingReceiptTable::new().put(&receipt_record).unwrap();
        Wrapper::emit()
            .history()
            .ranking_round_finalized(namespace, round_id, receipt_hash);
    }

    /// Returns the immutable pull-based `RankingReceipt` for a finalized round.
    #[action]
    fn getRankingReceipt(round_id: u64) -> Option<RankingReceiptRecord> {
        RankingReceiptTable::read().get_index_pk().get(&round_id)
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

#[cfg(test)]
mod tests;
