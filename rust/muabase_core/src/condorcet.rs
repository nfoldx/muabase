//! Tenant-isolated Schulze Condorcet pairwise ranking (`RankingRound` -> immutable `RankingReceipt`).
//!
//! Domain-agnostic primitive for `evals`: ranks **only** non-zero 32-byte artifact digests
//! (structurally impossible to rank human accounts), enforces recusal (`voter ∉ conflict_set`),
//! and resolves pairwise ballots via deterministic Floyd-Warshall strongest-path Schulze ranking.

use crate::codec::veritrie_leaf_hash;
use crate::validation::validate_non_zero_digest;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PairwiseBallot {
    pub voter: String,
    pub winner_digest: [u8; 32],
    pub loser_digest: [u8; 32],
    pub evidence_digest: Option<[u8; 32]>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RankingRound {
    pub round_id: u64,
    pub namespace: String,
    pub owner: String,
    pub candidate_digests: Vec<[u8; 32]>,
    pub conflict_set: Vec<String>,
    pub required_domain: Option<String>,
    pub ballots: Vec<PairwiseBallot>,
    pub finalized: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RankedCandidate {
    pub candidate_digest: [u8; 32],
    pub rank: u32,
    pub schulze_wins: u32,
    pub pairwise_wins: u32,
    pub pairwise_losses: u32,
}

/// Immutable pull-based ranking receipt consumed by downstream app services.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RankingReceipt {
    pub round_id: u64,
    pub namespace: String,
    pub total_ballots: u32,
    pub rankings: Vec<RankedCandidate>,
    pub receipt_hash: [u8; 32],
}

fn normalize_non_empty(value: &str, field: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(format!("{field} cannot be empty"));
    }
    Ok(trimmed.to_string())
}

pub fn create_ranking_round(
    round_id: u64,
    namespace: impl Into<String>,
    owner: impl Into<String>,
    candidate_digests: Vec<[u8; 32]>,
    conflict_set: Vec<String>,
    required_domain: Option<String>,
) -> Result<RankingRound, String> {
    let namespace = normalize_non_empty(&namespace.into(), "namespace")?;
    let owner = normalize_non_empty(&owner.into(), "owner")?;

    if candidate_digests.len() < 2 {
        return Err("RankingRound requires at least 2 distinct candidate artifact digests".into());
    }

    let mut deduped = Vec::with_capacity(candidate_digests.len());
    for (idx, digest) in candidate_digests.iter().enumerate() {
        validate_non_zero_digest(digest, &format!("candidate_digests[{idx}]"))?;
        if deduped.contains(digest) {
            return Err("Duplicate candidate digest in RankingRound".into());
        }
        deduped.push(*digest);
    }

    let mut normalized_conflicts = Vec::with_capacity(conflict_set.len());
    for acct in conflict_set {
        let clean = normalize_non_empty(&acct, "conflict_set entry")?;
        if !normalized_conflicts.contains(&clean) {
            normalized_conflicts.push(clean);
        }
    }

    let required_domain = match required_domain {
        Some(d) if !d.trim().is_empty() => Some(d.trim().to_string()),
        _ => None,
    };

    Ok(RankingRound {
        round_id,
        namespace,
        owner,
        candidate_digests: deduped,
        conflict_set: normalized_conflicts,
        required_domain,
        ballots: Vec::new(),
        finalized: false,
    })
}

/// Records a pairwise ballot `(winner_digest > loser_digest)` for an open `RankingRound`.
/// Enforces recusal, candidate membership, non-self comparison, and one vote per voter per unordered pair.
pub fn record_pairwise_ballot(
    mut round: RankingRound,
    voter: impl Into<String>,
    winner_digest: [u8; 32],
    loser_digest: [u8; 32],
    evidence_digest: Option<[u8; 32]>,
) -> Result<RankingRound, String> {
    if round.finalized {
        return Err("RankingRound is already finalized".into());
    }
    let voter = normalize_non_empty(&voter.into(), "voter")?;
    if round.conflict_set.contains(&voter) {
        return Err("Conflict recusal violation: voter is in conflict_set".into());
    }
    validate_non_zero_digest(&winner_digest, "winner_digest")?;
    validate_non_zero_digest(&loser_digest, "loser_digest")?;
    if winner_digest == loser_digest {
        return Err("winner_digest and loser_digest must be distinct".into());
    }
    if !round.candidate_digests.contains(&winner_digest) {
        return Err("winner_digest is not registered in this RankingRound".into());
    }
    if !round.candidate_digests.contains(&loser_digest) {
        return Err("loser_digest is not registered in this RankingRound".into());
    }
    if let Some(ev) = &evidence_digest {
        validate_non_zero_digest(ev, "evidence_digest")?;
    }

    // Prevent duplicate ballot on the same unordered candidate pair by the same voter
    let already_voted_pair = round.ballots.iter().any(|b| {
        b.voter == voter
            && ((b.winner_digest == winner_digest && b.loser_digest == loser_digest)
                || (b.winner_digest == loser_digest && b.loser_digest == winner_digest))
    });
    if already_voted_pair {
        return Err("Voter already submitted a pairwise ballot for this candidate pair".into());
    }

    round.ballots.push(PairwiseBallot {
        voter,
        winner_digest,
        loser_digest,
        evidence_digest,
    });
    Ok(round)
}

/// Computes deterministic Schulze Condorcet strongest-path rankings and emits an immutable `RankingReceipt`.
pub fn finalize_ranking_round(mut round: RankingRound) -> Result<(RankingRound, RankingReceipt), String> {
    if round.finalized {
        return Err("RankingRound is already finalized".into());
    }
    if round.ballots.is_empty() {
        return Err("Cannot finalize RankingRound with zero ballots".into());
    }

    let n = round.candidate_digests.len();
    let mut d = vec![vec![0u32; n]; n];
    let mut direct_wins = vec![0u32; n];
    let mut direct_losses = vec![0u32; n];

    for ballot in &round.ballots {
        let w = round
            .candidate_digests
            .iter()
            .position(|c| *c == ballot.winner_digest)
            .ok_or_else(|| "Unknown winner_digest".to_string())?;
        let l = round
            .candidate_digests
            .iter()
            .position(|c| *c == ballot.loser_digest)
            .ok_or_else(|| "Unknown loser_digest".to_string())?;
        d[w][l] += 1;
        direct_wins[w] += 1;
        direct_losses[l] += 1;
    }

    // Strongest path matrix p[i][j] using Schulze Floyd-Warshall
    let mut p = vec![vec![0u32; n]; n];
    for i in 0..n {
        for j in 0..n {
            if i != j && d[i][j] > d[j][i] {
                p[i][j] = d[i][j];
            }
        }
    }
    for k in 0..n {
        for i in 0..n {
            if i == k {
                continue;
            }
            for j in 0..n {
                if j == i || j == k {
                    continue;
                }
                let via_k = p[i][k].min(p[k][j]);
                if via_k > p[i][j] {
                    p[i][j] = via_k;
                }
            }
        }
    }

    let mut ranked: Vec<RankedCandidate> = (0..n)
        .map(|i| {
            let mut schulze_wins = 0u32;
            for j in 0..n {
                if i != j && p[i][j] > p[j][i] {
                    schulze_wins += 1;
                }
            }
            RankedCandidate {
                candidate_digest: round.candidate_digests[i],
                rank: 0,
                schulze_wins,
                pairwise_wins: direct_wins[i],
                pairwise_losses: direct_losses[i],
            }
        })
        .collect();

    // Deterministic sort: Schulze wins desc -> net pairwise wins desc -> digest lexicographic asc
    ranked.sort_by(|a, b| {
        b.schulze_wins
            .cmp(&a.schulze_wins)
            .then_with(|| {
                let net_a = i64::from(a.pairwise_wins) - i64::from(a.pairwise_losses);
                let net_b = i64::from(b.pairwise_wins) - i64::from(b.pairwise_losses);
                net_b.cmp(&net_a)
            })
            .then_with(|| a.candidate_digest.cmp(&b.candidate_digest))
    });

    for (idx, item) in ranked.iter_mut().enumerate() {
        item.rank = (idx + 1) as u32;
    }

    round.finalized = true;
    let mut receipt = RankingReceipt {
        round_id: round.round_id,
        namespace: round.namespace.clone(),
        total_ballots: round.ballots.len() as u32,
        rankings: ranked,
        receipt_hash: [0u8; 32],
    };
    let key = format!("ranking/{}/{}", receipt.namespace, receipt.round_id);
    let value = serde_json::to_vec(&receipt).map_err(|e| e.to_string())?;
    receipt.receipt_hash = veritrie_leaf_hash(key.as_bytes(), &value);

    Ok((round, receipt))
}
