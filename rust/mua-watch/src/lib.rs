//! `mua-watch` — Falsifiable edge watcher & fraud-proof challenger.
//!
//! Responsibilities:
//! - Enforce monotonic `block_num` and detect `MUA1` L1/L2 anchor equivocation.
//! - Replay `verivm.trace.v1` witnesses on `verivm` (`wasmtime` + `wasmi` oracle) to detect execution fraud.
//! - Verify content-hashed `sites` manifests so static UI assets cannot silently drift.

use muabase_core::sha256_bytes;
use std::collections::BTreeMap;
use verivm::{Digest32, VeriVm, VeriVmError};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WatchedAnchor {
    pub block_num: u32,
    pub block_id: Digest32,
    pub state_root: Digest32,
    pub producer: String,
    pub header_signature: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WatchAlert {
    Rollback {
        seen_height: u32,
        incoming_height: u32,
    },
    Equivocation {
        block_num: u32,
        first_root: Digest32,
        conflicting_root: Digest32,
    },
    MissingSignature {
        block_num: u32,
    },
}

/// Stateful watcher enforcing monotonicity and detecting `MUA1` equivocation across anchors.
#[derive(Debug, Default)]
pub struct AnchorWatcher {
    highest_block: Option<u32>,
    anchors_by_height: BTreeMap<u32, WatchedAnchor>,
}

impl AnchorWatcher {
    pub fn new() -> Self {
        Self::default()
    }

    /// Observe a signed anchor. Returns `Err(WatchAlert)` on missing signature, rollback, or equivocation.
    pub fn observe(&mut self, anchor: WatchedAnchor) -> Result<(), WatchAlert> {
        if anchor.header_signature.trim().is_empty() {
            return Err(WatchAlert::MissingSignature {
                block_num: anchor.block_num,
            });
        }
        if let Some(prev) = self.anchors_by_height.get(&anchor.block_num) {
            if prev.state_root != anchor.state_root || prev.block_id != anchor.block_id {
                return Err(WatchAlert::Equivocation {
                    block_num: anchor.block_num,
                    first_root: prev.state_root,
                    conflicting_root: anchor.state_root,
                });
            }
            return Ok(());
        }
        if let Some(hi) = self.highest_block {
            if anchor.block_num < hi {
                return Err(WatchAlert::Rollback {
                    seen_height: hi,
                    incoming_height: anchor.block_num,
                });
            }
        }
        self.highest_block = Some(anchor.block_num);
        self.anchors_by_height.insert(anchor.block_num, anchor);
        Ok(())
    }

    pub fn highest_block(&self) -> Option<u32> {
        self.highest_block
    }
}

/// Replay a claimed `verivm.trace.v1` execution on stock `wasmtime` + `wasmi` oracle.
/// Returns `Ok(true)` if the claimed commitment matches, `Ok(false)` if fraud is proven.
#[allow(clippy::too_many_arguments)]
pub fn verify_trace_replay(
    vm: &VeriVm,
    wasm_bytes: &[u8],
    entrypoint: &str,
    arg0: i32,
    arg1: i32,
    fuel_limit: u64,
    pre_state_root: Digest32,
    tx_batch_root: Digest32,
    post_state_root: Digest32,
    claimed_trace_commitment: Digest32,
) -> Result<bool, VeriVmError> {
    let trace = vm.execute_and_verify_oracle(
        wasm_bytes,
        entrypoint,
        arg0,
        arg1,
        fuel_limit,
        pre_state_root,
        tx_batch_root,
        post_state_root,
    )?;
    Ok(trace.trace_commitment == claimed_trace_commitment)
}

/// Compute a deterministic content-addressed SHA-256 root over a `sites` asset manifest
/// (`path -> asset_bytes`) sorted lexicographically by path.
pub fn compute_sites_manifest_root(files: &BTreeMap<String, Vec<u8>>) -> Digest32 {
    let mut preimage = Vec::new();
    preimage.extend_from_slice(b"muabase.sites_manifest.v1\n");
    for (path, content) in files {
        let content_hash = sha256_bytes(content);
        preimage.extend_from_slice(&(path.len() as u32).to_le_bytes());
        preimage.extend_from_slice(path.as_bytes());
        preimage.extend_from_slice(&content_hash);
    }
    sha256_bytes(&preimage)
}

pub fn verify_sites_manifest(
    files: &BTreeMap<String, Vec<u8>>,
    expected_root: &Digest32,
) -> bool {
    &compute_sites_manifest_root(files) == expected_root
}

#[cfg(test)]
mod tests {
    use super::*;

    const ADD_WASM: &[u8] = &[
        0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
        0x01, 0x07, 0x01, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f,
        0x03, 0x02, 0x01, 0x00,
        0x07, 0x07, 0x01, 0x03, 0x61, 0x64, 0x64, 0x00, 0x00,
        0x0a, 0x09, 0x01, 0x07, 0x00, 0x20, 0x00, 0x20, 0x01, 0x6a, 0x0b,
    ];

    #[test]
    fn watcher_detects_rollback_equivocation_and_missing_signature() {
        let mut w = AnchorWatcher::new();
        let a100 = WatchedAnchor {
            block_num: 100,
            block_id: [0x11; 32],
            state_root: [0xaa; 32],
            producer: "prod1".into(),
            header_signature: "sig_100".into(),
        };
        assert!(w.observe(a100.clone()).is_ok());
        // Duplicate identical anchor is idempotent
        assert!(w.observe(a100.clone()).is_ok());

        // Conflicting root at same height -> Equivocation
        let mut eq = a100.clone();
        eq.state_root = [0xbb; 32];
        assert!(matches!(w.observe(eq), Err(WatchAlert::Equivocation { block_num: 100, .. })));

        // Lower height -> Rollback
        let mut rb = a100.clone();
        rb.block_num = 99;
        assert!(matches!(w.observe(rb), Err(WatchAlert::Rollback { seen_height: 100, incoming_height: 99 })));

        // Missing signature rejected
        let mut nosig = a100;
        nosig.block_num = 101;
        nosig.header_signature = String::new();
        assert!(matches!(w.observe(nosig), Err(WatchAlert::MissingSignature { block_num: 101 })));
    }

    #[test]
    fn trace_replay_and_sites_manifest_verification_detect_fraud() {
        let vm = VeriVm::new().unwrap();
        let pre = [0xaa; 32];
        let tx = [0xbb; 32];
        let post = [0xcc; 32];
        let good = vm
            .execute_and_verify_oracle(ADD_WASM, "add", 19, 23, 1_000, pre, tx, post)
            .unwrap();
        assert!(verify_trace_replay(&vm, ADD_WASM, "add", 19, 23, 1_000, pre, tx, post, good.trace_commitment).unwrap());
        assert!(!verify_trace_replay(&vm, ADD_WASM, "add", 19, 23, 1_000, pre, tx, post, [0xff; 32]).unwrap());

        let mut files = BTreeMap::new();
        files.insert("index.html".into(), b"<h1>Muabase</h1>".to_vec());
        files.insert("app.js".into(), b"console.log(1)".to_vec());
        let root = compute_sites_manifest_root(&files);
        assert!(verify_sites_manifest(&files, &root));
        files.insert("app.js".into(), b"console.log(2)".to_vec());
        assert!(!verify_sites_manifest(&files, &root));
    }
}
