//! `mua-witness` — Consolidated outer-tier witness crate combining:
//! - [`watch`]: Falsifiable anchor watcher (Ed25519 header verification, monotonic `block_num`,
//!   `MUA1` equivocation detection, `verivm.trace.v1` oracle replay, and `sites` manifests).
//! - [`attest`]: Attested proof-receipt envelopes and optimistic fraud challenge hooks.
//! - [`replica`]: Auditable off-consensus read replica fed by verified `veritrie.diff_proof.v1`.

pub mod attest;
pub mod replica;
pub mod watch;

pub use attest::{build_receipt_envelope, process_challenge, ChallengeEnforcementPlan};
pub use replica::{ReplicaError, ReplicaIngestor};
pub use watch::{
    compute_sites_manifest_root, header_signature_payload, verify_sites_manifest,
    verify_trace_replay, AnchorWatcher, WatchAlert, WatchedAnchor,
};
