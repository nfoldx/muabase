//! Production `federated` (`3f + 1`) multi-org BFT hardening & automated L1/L2 checkpoint anchoring.
//!
//! Enforces:
//! 1. Strict `3f + 1` anti-theater diversity (`n >= 4`, `f = (n - 1) / 3`, `quorum = n - f >= 2f + 1`):
//!    - Every validator has a unique non-empty `id`, non-empty `org`, and non-empty `provider`.
//!    - At least 4 independent operators (`orgs.len() >= 4`) and no single org holds `> f` seats.
//!    - At least 2 distinct cloud/bare-metal providers and **no single provider holds `>= quorum` (`>= 2f + 1`) seats**.
//! 2. Cryptographic Ed25519 `QuorumCertificate` (`muabase.bft_qc.v1`) verification and `EquivocationGuard`.
//! 3. Automated L1/L2 checkpoint anchoring (`muabase.checkpoint_anchor.v1`) with byte-exact `MUA1`
//!    56-byte Bitcoin `OP_RETURN` and `muabase.checkpoint.v1:` SHA-256 digest parity with
//!    `tools/checkpoint-anchor.mjs`.

use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use muabase_core::{from_hex, to_hex};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use veritrie::{checksum_to_hex, Checksum256};

pub const BFT_QC_VERSION: &str = "muabase.bft_qc.v1";
pub const BFT_VOTE_DOMAIN: &str = "muabase.bft_vote.v1:";
pub const CHECKPOINT_ANCHOR_VERSION: &str = "muabase.checkpoint_anchor.v1";
pub const CHECKPOINT_DIGEST_DOMAIN: &str = "muabase.checkpoint.v1:";
pub const MUA1_OP_RETURN_MAGIC: [u8; 4] = *b"MUA1";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ValidatorSeat {
    pub id: String,
    pub org: String,
    pub provider: String,
    /// Optional 32-byte Ed25519 verifying key (64 hex chars). Required for cryptographic
    /// `QuorumCertificate` verification in production `federated` deployments.
    #[serde(default)]
    pub public_key_hex: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct QuorumBounds {
    pub total: usize,
    pub max_faults_f: usize,
    pub quorum: usize,
    pub distinct_orgs: usize,
    pub distinct_providers: usize,
}

/// Enforce strict `3f + 1` anti-theater diversity across independent operators and cloud providers.
pub fn validate_federated_validator_set(
    validators: &[ValidatorSeat],
) -> Result<QuorumBounds, String> {
    let n = validators.len();
    if n < 4 {
        return Err("Federated mode requires at least 4 validators (3f + 1, f >= 1)".into());
    }
    let f = (n - 1) / 3;
    let quorum = n - f; // >= 2f + 1

    let mut seen_ids = BTreeSet::new();
    let mut seen_keys = BTreeSet::new();
    let mut org_counts: BTreeMap<&str, usize> = BTreeMap::new();
    let mut provider_counts: BTreeMap<&str, usize> = BTreeMap::new();

    for seat in validators {
        let id = seat.id.trim();
        let org = seat.org.trim();
        let provider = seat.provider.trim();
        if id.is_empty() || org.is_empty() || provider.is_empty() {
            return Err(
                "Federated validator seats must have non-empty id, org, and provider".into(),
            );
        }
        if !seen_ids.insert(id) {
            return Err(format!("Duplicate federated validator id '{id}'"));
        }
        if !seat.public_key_hex.trim().is_empty() {
            let pk_bytes = from_hex(seat.public_key_hex.trim())
                .map_err(|e| format!("Invalid public_key_hex for '{id}': {e}"))?;
            let pk_arr: [u8; 32] = pk_bytes
                .try_into()
                .map_err(|_| format!("public_key_hex for '{id}' must be 32 bytes"))?;
            VerifyingKey::from_bytes(&pk_arr)
                .map_err(|e| format!("Invalid Ed25519 key for '{id}': {e}"))?;
            if !seen_keys.insert(pk_arr) {
                return Err(format!("Duplicate Ed25519 public key on validator '{id}'"));
            }
        }
        *org_counts.entry(org).or_insert(0) += 1;
        *provider_counts.entry(provider).or_insert(0) += 1;
    }

    if org_counts.len() < 4 {
        return Err(format!(
            "Anti-theater federated guard: requires >= 4 independent orgs (got {})",
            org_counts.len()
        ));
    }
    for (org, count) in &org_counts {
        if *count > f {
            return Err(format!(
                "Anti-theater federated guard: org '{org}' holds {count} seats (must be <= f={f})"
            ));
        }
    }
    if provider_counts.len() < 2 {
        return Err(format!(
            "Anti-theater federated guard: requires >= 2 distinct cloud providers (got {})",
            provider_counts.len()
        ));
    }
    for (provider, count) in &provider_counts {
        if *count >= quorum {
            return Err(format!(
                "Anti-theater federated guard: provider '{provider}' holds {count} seats (must be < quorum={quorum})"
            ));
        }
    }

    Ok(QuorumBounds {
        total: n,
        max_faults_f: f,
        quorum,
        distinct_orgs: org_counts.len(),
        distinct_providers: provider_counts.len(),
    })
}

/// Canonical SHA-256 commitment over a sorted validator set.
pub fn compute_validator_set_hash(validators: &[ValidatorSeat]) -> Checksum256 {
    let mut rows: Vec<String> = validators
        .iter()
        .map(|v| {
            format!(
                "{}|{}|{}|{}",
                v.id.trim(),
                v.org.trim(),
                v.provider.trim(),
                v.public_key_hex.trim().to_ascii_lowercase()
            )
        })
        .collect();
    rows.sort();
    let payload = format!("muabase.validator_set.v1:{}", rows.join("\n"));
    verivm::sha256_bytes(payload.as_bytes())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidatorVote {
    pub validator_id: String,
    pub public_key_hex: String,
    pub signature_hex: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuorumCertificate {
    pub version: String,
    pub block_num: u32,
    pub round: u32,
    pub state_root: String,
    pub validator_set_hash: String,
    pub votes: Vec<ValidatorVote>,
}

fn vote_signing_payload(
    block_num: u32,
    round: u32,
    state_root_hex: &str,
    validator_set_hash_hex: &str,
) -> String {
    format!("{BFT_VOTE_DOMAIN}{block_num}:{round}:{state_root_hex}:{validator_set_hash_hex}")
}

/// Produce a real Ed25519 vote for `(block_num, round, state_root)` under `validator_set_hash`.
pub fn sign_bft_vote(
    validator_id: impl Into<String>,
    signing_key: &SigningKey,
    block_num: u32,
    round: u32,
    state_root: &Checksum256,
    validator_set_hash: &Checksum256,
) -> ValidatorVote {
    let state_root_hex = checksum_to_hex(state_root);
    let set_hash_hex = checksum_to_hex(validator_set_hash);
    let msg = vote_signing_payload(block_num, round, &state_root_hex, &set_hash_hex);
    let sig = signing_key.sign(msg.as_bytes());
    ValidatorVote {
        validator_id: validator_id.into(),
        public_key_hex: to_hex(&signing_key.verifying_key().to_bytes()),
        signature_hex: to_hex(&sig.to_bytes()),
    }
}

/// Cryptographically verify a `QuorumCertificate` (`muabase.bft_qc.v1`) against `validators`.
pub fn verify_quorum_certificate(
    validators: &[ValidatorSeat],
    qc: &QuorumCertificate,
) -> Result<QuorumBounds, String> {
    if qc.version != BFT_QC_VERSION {
        return Err(format!("Unsupported QuorumCertificate version '{}'", qc.version));
    }
    let bounds = validate_federated_validator_set(validators)?;
    let expected_set_hash = checksum_to_hex(&compute_validator_set_hash(validators));
    if qc.validator_set_hash.to_ascii_lowercase() != expected_set_hash {
        return Err("QuorumCertificate validator_set_hash mismatch".into());
    }

    let seat_map: BTreeMap<&str, &ValidatorSeat> =
        validators.iter().map(|v| (v.id.as_str(), v)).collect();
    let msg = vote_signing_payload(
        qc.block_num,
        qc.round,
        &qc.state_root.to_ascii_lowercase(),
        &expected_set_hash,
    );

    let mut seen_signers = BTreeSet::new();
    let mut signer_orgs = BTreeSet::new();
    let mut signer_providers = BTreeSet::new();

    for vote in &qc.votes {
        let seat = seat_map
            .get(vote.validator_id.as_str())
            .ok_or_else(|| format!("Unknown validator '{}' in QuorumCertificate", vote.validator_id))?;
        if !seen_signers.insert(vote.validator_id.as_str()) {
            return Err(format!("Duplicate vote from validator '{}'", vote.validator_id));
        }
        if seat.public_key_hex.trim().is_empty() {
            return Err(format!(
                "Validator '{}' has no configured Ed25519 public_key_hex",
                seat.id
            ));
        }
        if !seat
            .public_key_hex
            .trim()
            .eq_ignore_ascii_case(vote.public_key_hex.trim())
        {
            return Err(format!(
                "Vote public key mismatch for validator '{}'",
                seat.id
            ));
        }
        let pk_bytes: [u8; 32] = from_hex(seat.public_key_hex.trim())?
            .try_into()
            .map_err(|_| "public_key_hex must be 32 bytes".to_string())?;
        let vk = VerifyingKey::from_bytes(&pk_bytes)
            .map_err(|e| format!("Invalid Ed25519 public key: {e}"))?;
        let sig_bytes: [u8; 64] = from_hex(vote.signature_hex.trim())?
            .try_into()
            .map_err(|_| "signature_hex must be 64 bytes".to_string())?;
        let sig = Signature::from_bytes(&sig_bytes);
        vk.verify_strict(msg.as_bytes(), &sig)
            .map_err(|_| format!("Invalid Ed25519 signature from validator '{}'", seat.id))?;

        signer_orgs.insert(seat.org.as_str());
        signer_providers.insert(seat.provider.as_str());
    }

    if seen_signers.len() < bounds.quorum {
        return Err(format!(
            "Insufficient BFT quorum votes: got {}, required {}",
            seen_signers.len(),
            bounds.quorum
        ));
    }
    if signer_providers.len() < 2 {
        return Err(
            "Anti-theater quorum guard: signing votes must span >= 2 distinct providers".into(),
        );
    }
    if signer_orgs.len() < bounds.quorum {
        return Err(format!(
            "Anti-theater quorum guard: signing votes must span >= {} distinct orgs (got {})",
            bounds.quorum,
            signer_orgs.len()
        ));
    }
    Ok(bounds)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EquivocationEvidence {
    pub validator_id: String,
    pub block_num: u32,
    pub round: u32,
    pub first_state_root: String,
    pub first_signature_hex: String,
    pub second_state_root: String,
    pub second_signature_hex: String,
}

/// Tracks validator votes per `(block_num, round, validator_id)` and emits cryptographic
/// `EquivocationEvidence` if any Byzantine validator double-signs conflicting state roots.
#[derive(Default)]
pub struct EquivocationGuard {
    seen: BTreeMap<(u32, u32, String), (String, String)>,
}

impl EquivocationGuard {
    pub fn record_vote(
        &mut self,
        block_num: u32,
        round: u32,
        state_root_hex: &str,
        vote: &ValidatorVote,
    ) -> Result<(), Box<EquivocationEvidence>> {
        let key = (block_num, round, vote.validator_id.clone());
        if let Some((prev_root, prev_sig)) = self.seen.get(&key) {
            if prev_root != state_root_hex {
                return Err(Box::new(EquivocationEvidence {
                    validator_id: vote.validator_id.clone(),
                    block_num,
                    round,
                    first_state_root: prev_root.clone(),
                    first_signature_hex: prev_sig.clone(),
                    second_state_root: state_root_hex.to_string(),
                    second_signature_hex: vote.signature_hex.clone(),
                }));
            }
            return Ok(());
        }
        self.seen.insert(
            key,
            (state_root_hex.to_string(), vote.signature_hex.clone()),
        );
        Ok(())
    }
}

/// Policy controlling automated L1/L2 checkpoint anchoring in `muanode`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointAnchorPolicy {
    /// Emit a checkpoint anchor every `interval_blocks` commits (`0` disables automatic anchoring).
    pub interval_blocks: u32,
    /// Target anchor rail: `"transparency_log"`, `"bitcoin_op_return"`, `"evm_l2_calldata"`, or `"none"`.
    pub target_chain: String,
}

impl CheckpointAnchorPolicy {
    pub fn for_mode(mode: crate::NodeMode) -> Self {
        match mode {
            crate::NodeMode::Dev => Self {
                interval_blocks: 0,
                target_chain: "none".to_string(),
            },
            crate::NodeMode::Anchored => Self {
                interval_blocks: 64,
                target_chain: "transparency_log".to_string(),
            },
            crate::NodeMode::Witnessed => Self {
                interval_blocks: 16,
                target_chain: "transparency_log".to_string(),
            },
            crate::NodeMode::Federated => Self {
                interval_blocks: 1,
                target_chain: "evm_l2_calldata".to_string(),
            },
        }
    }
}

/// Canonical 56-byte Bitcoin `OP_RETURN` commitment matching `tools/checkpoint-anchor.mjs`:
/// `"MUA1" (4B) || block_num (4B BE) || state_root (32B) || block_id[0..16] (16B)`.
pub fn encode_mua1_op_return(
    block_num: u32,
    state_root: &Checksum256,
    block_id_hex: &str,
) -> Result<[u8; 56], String> {
    let block_id_bytes = from_hex(block_id_hex)?;
    if block_id_bytes.len() < 16 {
        return Err("block_id_hex must be at least 16 bytes".into());
    }
    let mut out = [0u8; 56];
    out[0..4].copy_from_slice(&MUA1_OP_RETURN_MAGIC);
    out[4..8].copy_from_slice(&block_num.to_be_bytes());
    out[8..40].copy_from_slice(state_root);
    out[40..56].copy_from_slice(&block_id_bytes[0..16]);
    Ok(out)
}

/// Canonical checkpoint anchor digest matching `tools/checkpoint-anchor.mjs`:
/// `SHA-256("muabase.checkpoint.v1:" || op_return_56)`.
pub fn compute_checkpoint_anchor_digest(op_return_56: &[u8; 56]) -> Checksum256 {
    let mut buf = Vec::with_capacity(CHECKPOINT_DIGEST_DOMAIN.len() + 56);
    buf.extend_from_slice(CHECKPOINT_DIGEST_DOMAIN.as_bytes());
    buf.extend_from_slice(op_return_56);
    verivm::sha256_bytes(&buf)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointAnchorBundle {
    pub version: String,
    pub block_num: u32,
    pub block_id: String,
    pub producer: String,
    pub state_root: String,
    pub header_signature: String,
    pub target_chain: String,
    pub bitcoin_op_return_hex: String,
    pub bitcoin_op_return_bytes: usize,
    pub anchor_digest: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quorum_certificate: Option<QuorumCertificate>,
}

pub fn build_checkpoint_anchor_bundle(
    block_num: u32,
    block_id: &str,
    producer: &str,
    state_root: &Checksum256,
    header_signature: &str,
    target_chain: &str,
    quorum_certificate: Option<QuorumCertificate>,
) -> Result<CheckpointAnchorBundle, String> {
    let op_return = encode_mua1_op_return(block_num, state_root, block_id)?;
    let digest = compute_checkpoint_anchor_digest(&op_return);
    Ok(CheckpointAnchorBundle {
        version: CHECKPOINT_ANCHOR_VERSION.to_string(),
        block_num,
        block_id: block_id.to_string(),
        producer: producer.to_string(),
        state_root: checksum_to_hex(state_root),
        header_signature: header_signature.to_string(),
        target_chain: target_chain.to_string(),
        bitcoin_op_return_hex: to_hex(&op_return),
        bitcoin_op_return_bytes: op_return.len(),
        anchor_digest: checksum_to_hex(&digest),
        quorum_certificate,
    })
}

/// Offline verification of a `CheckpointAnchorBundle`'s `MUA1` OP_RETURN payload and SHA-256 digest.
pub fn verify_checkpoint_anchor_bundle(bundle: &CheckpointAnchorBundle) -> Result<(), String> {
    if bundle.version != CHECKPOINT_ANCHOR_VERSION {
        return Err(format!("Unsupported checkpoint anchor version '{}'", bundle.version));
    }
    let root_bytes: [u8; 32] = from_hex(&bundle.state_root)?
        .try_into()
        .map_err(|_| "state_root must be 32 bytes".to_string())?;
    let expected_op = encode_mua1_op_return(bundle.block_num, &root_bytes, &bundle.block_id)?;
    if bundle.bitcoin_op_return_hex.to_ascii_lowercase() != to_hex(&expected_op) {
        return Err("bitcoin_op_return_hex mismatch".into());
    }
    let expected_digest = checksum_to_hex(&compute_checkpoint_anchor_digest(&expected_op));
    if bundle.anchor_digest.to_ascii_lowercase() != expected_digest {
        return Err("anchor_digest mismatch".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_keys_and_seats() -> (Vec<SigningKey>, Vec<ValidatorSeat>) {
        let seeds = [[0x11u8; 32], [0x22u8; 32], [0x33u8; 32], [0x44u8; 32]];
        let keys: Vec<SigningKey> = seeds.iter().map(SigningKey::from_bytes).collect();
        let seats = vec![
            ValidatorSeat {
                id: "v1".into(),
                org: "org-alpha".into(),
                provider: "hetzner".into(),
                public_key_hex: to_hex(&keys[0].verifying_key().to_bytes()),
            },
            ValidatorSeat {
                id: "v2".into(),
                org: "org-beta".into(),
                provider: "ovh".into(),
                public_key_hex: to_hex(&keys[1].verifying_key().to_bytes()),
            },
            ValidatorSeat {
                id: "v3".into(),
                org: "org-gamma".into(),
                provider: "baremetal".into(),
                public_key_hex: to_hex(&keys[2].verifying_key().to_bytes()),
            },
            ValidatorSeat {
                id: "v4".into(),
                org: "org-delta".into(),
                provider: "hetzner".into(),
                public_key_hex: to_hex(&keys[3].verifying_key().to_bytes()),
            },
        ];
        (keys, seats)
    }

    #[test]
    fn anti_theater_diversity_rejects_provider_and_org_concentration_loopholes() {
        let (_, good) = mk_keys_and_seats();
        let bounds = validate_federated_validator_set(&good).unwrap();
        assert_eq!(bounds.total, 4);
        assert_eq!(bounds.max_faults_f, 1);
        assert_eq!(bounds.quorum, 3);

        // Provider concentration loophole: 3 of 4 on AWS (>= quorum=3) must REJECT!
        let mut aws_heavy = good.clone();
        aws_heavy[0].provider = "aws".into();
        aws_heavy[1].provider = "aws".into();
        aws_heavy[2].provider = "aws".into();
        aws_heavy[3].provider = "hetzner".into();
        let err = validate_federated_validator_set(&aws_heavy).unwrap_err();
        assert!(err.contains("provider 'aws'"), "unexpected err: {err}");

        // Org concentration loophole: 2 of 4 in same org (> f=1) must REJECT!
        let mut org_heavy = good.clone();
        org_heavy[1].org = org_heavy[0].org.clone();
        assert!(validate_federated_validator_set(&org_heavy).is_err());

        // Duplicate validator id must REJECT!
        let mut dup_id = good.clone();
        dup_id[3].id = dup_id[0].id.clone();
        assert!(validate_federated_validator_set(&dup_id).is_err());
    }

    #[test]
    fn quorum_certificate_and_equivocation_guard_enforce_ed25519_bft_safety() {
        let (keys, seats) = mk_keys_and_seats();
        let set_hash = compute_validator_set_hash(&seats);
        let root_a = verivm::sha256_bytes(b"state-root-a");
        let root_b = verivm::sha256_bytes(b"state-root-b");

        let votes = vec![
            sign_bft_vote("v1", &keys[0], 10, 0, &root_a, &set_hash),
            sign_bft_vote("v2", &keys[1], 10, 0, &root_a, &set_hash),
            sign_bft_vote("v3", &keys[2], 10, 0, &root_a, &set_hash),
        ];
        let qc = QuorumCertificate {
            version: BFT_QC_VERSION.to_string(),
            block_num: 10,
            round: 0,
            state_root: checksum_to_hex(&root_a),
            validator_set_hash: checksum_to_hex(&set_hash),
            votes: votes.clone(),
        };
        verify_quorum_certificate(&seats, &qc).unwrap();

        // Tampered state root fails Ed25519 verification
        let mut bad_qc = qc.clone();
        bad_qc.state_root = checksum_to_hex(&root_b);
        assert!(verify_quorum_certificate(&seats, &bad_qc).is_err());

        // Insufficient votes (2 < quorum=3) rejected
        let mut short_qc = qc.clone();
        short_qc.votes.pop();
        assert!(verify_quorum_certificate(&seats, &short_qc).is_err());

        // Equivocation guard catches Byzantine double-sign at (block=10, round=0)
        let mut guard = EquivocationGuard::default();
        guard
            .record_vote(10, 0, &checksum_to_hex(&root_a), &votes[0])
            .unwrap();
        let double_vote = sign_bft_vote("v1", &keys[0], 10, 0, &root_b, &set_hash);
        let evidence = guard
            .record_vote(10, 0, &checksum_to_hex(&root_b), &double_vote)
            .unwrap_err();
        assert_eq!(evidence.validator_id, "v1");
        assert_eq!(evidence.first_state_root, checksum_to_hex(&root_a));
        assert_eq!(evidence.second_state_root, checksum_to_hex(&root_b));
    }

    #[test]
    fn checkpoint_anchor_bundle_encodes_mua1_56_bytes_and_rejects_tampering() {
        let root = verivm::sha256_bytes(b"checkpoint-root");
        let block_id = checksum_to_hex(&verivm::sha256_bytes(b"block-id-7"));
        let bundle = build_checkpoint_anchor_bundle(
            7,
            &block_id,
            "v1",
            &root,
            "deadbeef",
            "bitcoin_op_return",
            None,
        )
        .unwrap();
        assert_eq!(bundle.bitcoin_op_return_bytes, 56);
        assert!(bundle.bitcoin_op_return_hex.starts_with("4d554131")); // "MUA1"
        verify_checkpoint_anchor_bundle(&bundle).unwrap();

        let mut tampered = bundle.clone();
        tampered.anchor_digest = "00".repeat(32);
        assert!(verify_checkpoint_anchor_bundle(&tampered).is_err());
    }
}
