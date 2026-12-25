//! `mua-attest` — Attested edge bridge for TEE / zkTLS / OIDC & CPA reserve-attestation
//! proof-receipt envelopes and optimistic fraud challenges.

use muabase_core::{
    evaluate_optimistic_challenge, validate_proof_receipt_envelope, AttestationEvidenceKind,
    ChallengeOutcome, ProofReceiptEnvelope, SolvencyStatus, PROOF_RECEIPT_VERSION,
};
use serde::{Deserialize, Serialize};

/// Action payload emitted when an optimistic challenge is upheld so `creds` can revoke
/// the offending attester's domain badge and `custody` trips `FROZEN_SHORTFALL`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChallengeEnforcementPlan {
    pub custody_solvency_status: String,
    pub depositor_exits_open: bool,
    pub revoke_service: String,
    pub revoke_method: String,
    pub attester_account: String,
    pub domain_badge: String,
}

pub fn build_receipt_envelope(
    evidence_kind: AttestationEvidenceKind,
    attester_account: impl Into<String>,
    domain_badge: impl Into<String>,
    subject_digest: [u8; 32],
    transcript_hash: [u8; 32],
    attested_at_sec: u64,
    challenge_window_sec: u64,
) -> Result<ProofReceiptEnvelope, String> {
    let env = ProofReceiptEnvelope {
        version: PROOF_RECEIPT_VERSION.to_string(),
        evidence_kind,
        attester_account: attester_account.into(),
        domain_badge: domain_badge.into(),
        subject_digest,
        transcript_hash,
        attested_at_sec,
        challenge_window_sec,
    };
    validate_proof_receipt_envelope(&env)?;
    Ok(env)
}

/// Evaluate a fraud challenge against a reserve or settlement proof-receipt envelope.
/// When upheld, returns a `ChallengeEnforcementPlan` tripping `FROZEN_SHORTFALL` (with
/// `depositor_exits_open: true`) and targeting `creds::revokeDomainBadgeByRecall`.
pub fn process_challenge(
    env: &ProofReceiptEnvelope,
    counter_proof_hash: &[u8; 32],
    now_sec: u64,
) -> Result<Option<ChallengeEnforcementPlan>, String> {
    match evaluate_optimistic_challenge(env, counter_proof_hash, now_sec)? {
        ChallengeOutcome::RejectedChallenge(_) => Ok(None),
        ChallengeOutcome::Upheld {
            new_solvency_status,
            revoke_domain_badge,
            revoked_attester,
        } => {
            debug_assert_eq!(new_solvency_status, SolvencyStatus::FrozenShortfall);
            Ok(Some(ChallengeEnforcementPlan {
                custody_solvency_status: new_solvency_status.as_str().to_string(),
                depositor_exits_open: true,
                revoke_service: "creds".to_string(),
                revoke_method: "revokeDomainBadgeByRecall".to_string(),
                attester_account: revoked_attester,
                domain_badge: revoke_domain_badge,
            }))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upheld_challenge_trips_frozen_shortfall_and_emits_creds_recall_while_keeping_exits_open() {
        let env = build_receipt_envelope(
            AttestationEvidenceKind::ZkTlsReceipt,
            "bridge-attest-1",
            "humanitarian-verifier",
            [0x11; 32],
            [0x22; 32],
            10_000,
            3_600,
        )
        .unwrap();

        let plan = process_challenge(&env, &[0x99; 32], 10_500)
            .unwrap()
            .expect("valid challenge inside window must be upheld");
        assert_eq!(plan.custody_solvency_status, "FROZEN_SHORTFALL");
        assert!(plan.depositor_exits_open);
        assert_eq!(plan.revoke_service, "creds");
        assert_eq!(plan.revoke_method, "revokeDomainBadgeByRecall");
        assert_eq!(plan.attester_account, "bridge-attest-1");
        assert_eq!(plan.domain_badge, "humanitarian-verifier");

        // Expired window is rejected
        assert!(process_challenge(&env, &[0x99; 32], 20_000).unwrap().is_none());
    }
}
