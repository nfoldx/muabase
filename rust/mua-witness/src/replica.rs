//! `mua-replica` — Auditable-tier off-consensus read replica fed strictly by verified
//! `veritrie.diff_proof.v1` transitions (`pre_state_root -> post_state_root`).
//!
//! Keeps heavy SQL / OLAP / PostGIS / pgvector read workloads completely off Verifiable Core
//! consensus nodes while maintaining cryptographic root parity with the anchored chain.

use veritrie::{
    AnchoredDiffProof, ArtRoot, Checksum256, CowArt, DiffOp, Merkleizer, DIFF_PROOF_VERSION,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReplicaError {
    UnsupportedVersion(String),
    NonMonotonicBlock { current: u32, incoming: u32 },
    PreStateRootMismatch { expected: Checksum256, got: Checksum256 },
    PostStateRootMismatch { expected: Checksum256, computed: Checksum256 },
}

/// Auditable replica state machine ingesting verified `veritrie.diff_proof.v1` batches.
pub struct ReplicaIngestor {
    art: CowArt,
    root: ArtRoot,
    current_block_num: u32,
    current_state_root: Checksum256,
}

impl ReplicaIngestor {
    pub fn from_snapshot(root: ArtRoot, block_num: u32) -> Self {
        let state_root = Merkleizer::compute_root(&root);
        Self {
            art: CowArt::new(),
            root,
            current_block_num: block_num,
            current_state_root: state_root,
        }
    }

    pub fn block_num(&self) -> u32 {
        self.current_block_num
    }

    pub fn state_root(&self) -> Checksum256 {
        self.current_state_root
    }

    pub fn get(&self, key: &[u8]) -> Option<Vec<u8>> {
        self.art.get(&self.root, key)
    }

    /// Verify and atomically apply a `veritrie.diff_proof.v1` batch.
    /// Rejects non-monotonic heights, `pre_state_root` mismatches, or tampered mutations
    /// whose resulting root fails to match `anchor.state_root`.
    pub fn ingest_diff_proof(&mut self, diff: &AnchoredDiffProof) -> Result<usize, ReplicaError> {
        if diff.version != DIFF_PROOF_VERSION {
            return Err(ReplicaError::UnsupportedVersion(diff.version.clone()));
        }
        if diff.anchor.block_num <= self.current_block_num {
            return Err(ReplicaError::NonMonotonicBlock {
                current: self.current_block_num,
                incoming: diff.anchor.block_num,
            });
        }
        if diff.proof.pre_state_root != self.current_state_root {
            return Err(ReplicaError::PreStateRootMismatch {
                expected: self.current_state_root,
                got: diff.proof.pre_state_root,
            });
        }

        let mut next_root = self.root.clone();
        for m in &diff.proof.mutations {
            match m.op {
                DiffOp::Upsert => {
                    next_root = self.art.upsert(&next_root, &m.key, &m.value);
                }
                DiffOp::Remove => {
                    next_root = self.art.remove(&next_root, &m.key).0;
                }
            }
        }

        let computed_post = Merkleizer::compute_root(&next_root);
        if computed_post != diff.anchor.state_root {
            return Err(ReplicaError::PostStateRootMismatch {
                expected: diff.anchor.state_root,
                computed: computed_post,
            });
        }

        self.root = next_root;
        self.current_block_num = diff.anchor.block_num;
        self.current_state_root = computed_post;
        Ok(diff.proof.mutations.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use veritrie::{checksum_to_hex, BlockHeaderAnchor};

    #[test]
    fn replica_ingests_valid_diff_proof_and_rejects_tampering_or_rollback() {
        let art = CowArt::new();
        let mut pre = ArtRoot::empty();
        pre = art.upsert(&pre, b"receipt/1", br#"{"amount":100}"#);
        let mut post = art.upsert(&pre, b"receipt/2", br#"{"amount":200}"#);
        post = art.remove(&post, b"receipt/1").0;
        let post_root = Merkleizer::compute_root(&post);

        let anchor = BlockHeaderAnchor {
            block_num: 10,
            block_id: format!("0000000a{}", &checksum_to_hex(&post_root)[8..]),
            producer: "prod1".into(),
            state_root: post_root,
            header_signature: "sig10".into(),
        };
        let diff = Merkleizer::prove_diff_roots(&pre, &post, anchor);

        let mut replica = ReplicaIngestor::from_snapshot(pre, 9);
        assert_eq!(replica.ingest_diff_proof(&diff).unwrap(), 2);
        assert_eq!(replica.block_num(), 10);
        assert_eq!(replica.state_root(), post_root);
        assert_eq!(replica.get(b"receipt/1"), None);
        assert_eq!(replica.get(b"receipt/2").unwrap(), br#"{"amount":200}"#);

        // Replaying same block_num fails monotonicity
        assert!(matches!(
            replica.ingest_diff_proof(&diff),
            Err(ReplicaError::NonMonotonicBlock { current: 10, incoming: 10 })
        ));

        // Tampered mutation value fails post_state_root check
        let mut tampered = diff.clone();
        tampered.anchor.block_num = 11;
        tampered.proof.pre_state_root = post_root;
        tampered.proof.mutations[1].value = b"tampered".to_vec();
        assert!(matches!(
            replica.ingest_diff_proof(&tampered),
            Err(ReplicaError::PostStateRootMismatch { .. })
        ));
    }
}
