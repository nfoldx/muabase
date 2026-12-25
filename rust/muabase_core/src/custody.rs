//! Verifiable *Amanah* Custody primitives (*Wadi‘ah Yad Amanah*, Continuous Proof of Solvency,
//! *Tathir* float purification, 2-of-3 *Shura* co-custody, and *Mirath* / unilateral exit recovery).
//!
//! Separates open-source software publication (0 keys held by protocol authors) from deployment-level
//! full-reserve fiduciary custody with strict compartment segregation and real-time cryptographic auditability.

use crate::codec::veritrie_leaf_hash;
use crate::intent::CustodyMode;
use crate::ledger::JournalEntry;
use crate::validation::{validate_non_zero_digest, CANONICAL_CHARITY_SINK};
use serde::{Deserialize, Serialize};

/// Segregated accounting compartments enforcing zero commingling (*khalt*).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum CompartmentKind {
    WadiahDeposit,
    ZakatTrust,
    WaqfCorpus,
    TakafulPool,
    EscrowAdl,
    OperatorOps,
    CharitySink,
}

impl CompartmentKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::WadiahDeposit => "WADIAH_DEPOSIT",
            Self::ZakatTrust => "ZAKAT_TRUST",
            Self::WaqfCorpus => "WAQF_CORPUS",
            Self::TakafulPool => "TAKAFUL_POOL",
            Self::EscrowAdl => "ESCROW_ADL",
            Self::OperatorOps => "OPERATOR_OPS",
            Self::CharitySink => "CHARITY_SINK",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim() {
            "WADIAH_DEPOSIT" => Ok(Self::WadiahDeposit),
            "ZAKAT_TRUST" => Ok(Self::ZakatTrust),
            "WAQF_CORPUS" => Ok(Self::WaqfCorpus),
            "TAKAFUL_POOL" => Ok(Self::TakafulPool),
            "ESCROW_ADL" => Ok(Self::EscrowAdl),
            "OPERATOR_OPS" => Ok(Self::OperatorOps),
            "CHARITY_SINK" => Ok(Self::CharitySink),
            other => Err(format!("Invalid CompartmentKind '{other}'")),
        }
    }

    pub fn is_segregated_trust(&self) -> bool {
        matches!(
            self,
            Self::WadiahDeposit
                | Self::ZakatTrust
                | Self::WaqfCorpus
                | Self::TakafulPool
                | Self::EscrowAdl
        )
    }
}

/// Real-time prudential solvency state of a custodial compartment.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SolvencyStatus {
    Solvent,
    FrozenShortfall,
    FrozenStale,
}

impl SolvencyStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Solvent => "SOLVENT",
            Self::FrozenShortfall => "FROZEN_SHORTFALL",
            Self::FrozenStale => "FROZEN_STALE",
        }
    }
}

/// Attestation proof provenance for external edges (`mua-attest`: TEE, zkTLS, OIDC, CPA reserve).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum AttestationEvidenceKind {
    TeeQuote,
    ZkTlsReceipt,
    OidcJwt,
    CpaReserveProof,
}

/// Structured proof-receipt envelope bound to `payrails::confirmSettlement` and `custody::attestReserve`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProofReceiptEnvelope {
    pub version: String,
    pub evidence_kind: AttestationEvidenceKind,
    pub attester_account: String,
    pub domain_badge: String,
    pub subject_digest: [u8; 32],
    pub transcript_hash: [u8; 32],
    pub attested_at_sec: u64,
    pub challenge_window_sec: u64,
}

/// Result of an optimistic fraud challenge against an attested reserve or settlement receipt.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChallengeOutcome {
    RejectedChallenge(&'static str),
    Upheld {
        new_solvency_status: SolvencyStatus,
        revoke_domain_badge: String,
        revoked_attester: String,
    },
}

pub const PROOF_RECEIPT_VERSION: &str = "muabase.proof_receipt.v1";

pub fn validate_proof_receipt_envelope(env: &ProofReceiptEnvelope) -> Result<(), String> {
    if env.version != PROOF_RECEIPT_VERSION {
        return Err(format!("Unsupported proof receipt version '{}'", env.version));
    }
    if env.attester_account.trim().is_empty() {
        return Err("attester_account cannot be empty".into());
    }
    if env.domain_badge.trim().is_empty() {
        return Err("domain_badge cannot be empty".into());
    }
    validate_non_zero_digest(&env.subject_digest, "subject_digest")?;
    validate_non_zero_digest(&env.transcript_hash, "transcript_hash")?;
    if env.challenge_window_sec == 0 {
        return Err("challenge_window_sec must be > 0".into());
    }
    Ok(())
}

/// Optimistic challenge hook for `custody::attestReserve` and `payrails::confirmSettlement`.
/// When a challenger submits a contradicting non-zero `counter_proof_hash` inside the active
/// challenge window, trips `FROZEN_SHORTFALL` (keeping depositor exits open) and emits the
/// badge-revocation target for `creds::revokeDomainBadgeByRecall`.
pub fn evaluate_optimistic_challenge(
    env: &ProofReceiptEnvelope,
    counter_proof_hash: &[u8; 32],
    now_sec: u64,
) -> Result<ChallengeOutcome, String> {
    validate_proof_receipt_envelope(env)?;
    validate_non_zero_digest(counter_proof_hash, "counter_proof_hash")?;
    let deadline = env.attested_at_sec.saturating_add(env.challenge_window_sec);
    if now_sec > deadline {
        return Ok(ChallengeOutcome::RejectedChallenge("Challenge window expired"));
    }
    if counter_proof_hash == &env.transcript_hash {
        return Ok(ChallengeOutcome::RejectedChallenge(
            "Counter-proof matches original transcript",
        ));
    }
    Ok(ChallengeOutcome::Upheld {
        new_solvency_status: SolvencyStatus::FrozenShortfall,
        revoke_domain_badge: env.domain_badge.clone(),
        revoked_attester: env.attester_account.clone(),
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CompartmentLedger {
    pub custodian: String,
    pub compartment: CompartmentKind,
    pub asset_id: u32,
    pub total_liabilities: u64,
    pub status: SolvencyStatus,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReserveAttestation {
    pub custodian: String,
    pub compartment: CompartmentKind,
    pub asset_id: u32,
    pub auditor: String,
    pub verified_reserve: u64,
    pub proof_hash: [u8; 32],
    pub attested_at: u64,
    pub max_age_sec: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ShuraCustodyPolicy {
    pub account: String,
    pub mode: CustodyMode,
    pub custodian: Option<String>,
    pub guardian_circle_id: Option<u64>,
    pub timelock_sec: u64,
    pub mirath_directive_hash: Option<[u8; 32]>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum RecoveryKind {
    LostKey,
    MirathEstate,
    UnilateralUserExit,
}

impl RecoveryKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::LostKey => "LOST_KEY",
            Self::MirathEstate => "MIRATH_ESTATE",
            Self::UnilateralUserExit => "UNILATERAL_USER_EXIT",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim() {
            "LOST_KEY" => Ok(Self::LostKey),
            "MIRATH_ESTATE" => Ok(Self::MirathEstate),
            "UNILATERAL_USER_EXIT" => Ok(Self::UnilateralUserExit),
            other => Err(format!("Invalid RecoveryKind '{other}'")),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecoveryRequest {
    pub request_id: u64,
    pub account: String,
    pub kind: RecoveryKind,
    pub proposer: String,
    pub new_controller: String,
    pub evidence_hash: [u8; 32],
    pub guardian_approved: bool,
    pub custodian_approved: bool,
    pub user_approved: bool,
    pub created_at: u64,
    pub unlock_at: u64,
    pub executed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrudentialSnapshot {
    pub custodian: String,
    pub compartment: CompartmentKind,
    pub asset_id: u32,
    pub total_liabilities: u64,
    pub verified_reserve: u64,
    pub solvency_status: SolvencyStatus,
    pub zero_commingling_enforced: bool,
    pub total_purified_to_charity: u64,
    pub last_attested_at: u64,
    pub receipt_leaf_hash: [u8; 32],
}

/// Hard anti-commingling guard: forbids moving segregated trust funds into operator P&L
/// (`OPERATOR_OPS`) or leaking corpus-locked `WAQF_CORPUS` / `ZAKAT_TRUST` across compartments.
pub fn validate_compartment_transfer(
    from: CompartmentKind,
    to: CompartmentKind,
) -> Result<(), String> {
    if from == to {
        return Ok(());
    }
    if from == CompartmentKind::WaqfCorpus {
        return Err(
            "Waqf Corpus Lock Violation: WAQF_CORPUS principal cannot transfer outward to another compartment"
                .into(),
        );
    }
    if from == CompartmentKind::ZakatTrust {
        return Err(
            "Tamlik Segregation Violation: ZAKAT_TRUST funds cannot cross-transfer into other compartments; disburse directly to verified Asnaf recipients"
                .into(),
        );
    }
    if from.is_segregated_trust() && to == CompartmentKind::OperatorOps {
        return Err(format!(
            "Commingling Violation: segregated compartment {} cannot transfer to OPERATOR_OPS",
            from.as_str()
        ));
    }
    if from == CompartmentKind::CharitySink {
        return Err("CharitySink funds are irrevocable and cannot leave CHARITY_SINK".into());
    }
    Ok(())
}

/// Evaluates continuous full-reserve solvency (`verified_reserve >= total_liabilities` and fresh proof).
pub fn evaluate_solvency(
    total_liabilities: u64,
    last_attestation: Option<&ReserveAttestation>,
    now_sec: u64,
) -> SolvencyStatus {
    if total_liabilities == 0 {
        return SolvencyStatus::Solvent;
    }
    match last_attestation {
        None => SolvencyStatus::FrozenStale,
        Some(att) => {
            if att.verified_reserve < total_liabilities {
                SolvencyStatus::FrozenShortfall
            } else if now_sec > att.attested_at.saturating_add(att.max_age_sec) {
                SolvencyStatus::FrozenStale
            } else {
                SolvencyStatus::Solvent
            }
        }
    }
}

/// Blocks new inflows and operator fee withdrawals whenever reserves fall short or proofs go stale.
/// User withdrawals and `UnilateralUserExit` remain open so depositors are never trapped.
pub fn assert_solvent_for_inflow_or_fee(status: SolvencyStatus) -> Result<(), String> {
    match status {
        SolvencyStatus::Solvent => Ok(()),
        SolvencyStatus::FrozenShortfall => Err(
            "Solvency Freeze (Reserve Shortfall): deposits and operator fee draws blocked until verified_reserve >= total_liabilities; user withdrawals remain open"
                .into(),
        ),
        SolvencyStatus::FrozenStale => Err(
            "Solvency Freeze (Stale Attestation): deposits and operator fee draws blocked until an accredited auditor refreshes the reserve proof; user withdrawals remain open"
                .into(),
        ),
    }
}

/// *Tathir* purification: routes 100% of unavoidable legacy float interest directly to `"charity"`.
pub fn purify_float_interest(
    entry_id: u64,
    custodian: &str,
    amount: u64,
    statement_hash: [u8; 32],
) -> Result<JournalEntry, String> {
    let custodian = custodian.trim();
    if custodian.is_empty() {
        return Err("custodian cannot be empty".into());
    }
    JournalEntry::transfer(
        entry_id,
        "tathir_float_purification",
        format!("custody:{custodian}:float"),
        format!("charity:{CANONICAL_CHARITY_SINK}"),
        amount,
        statement_hash,
    )
}

/// Validates a deployment's custody posture (`SELF_CUSTODY`, `SHURA_CO_CUSTODY`, or `WADIAH_TRUST`).
pub fn validate_shura_custody_policy(policy: &ShuraCustodyPolicy) -> Result<(), String> {
    if policy.account.trim().is_empty() {
        return Err("account cannot be empty".into());
    }
    if let Some(hash) = &policy.mirath_directive_hash {
        validate_non_zero_digest(hash, "mirath_directive_hash")?;
    }
    match policy.mode {
        CustodyMode::SelfCustody => Ok(()),
        CustodyMode::ShuraCoCustody => {
            if policy
                .custodian
                .as_deref()
                .map(str::trim)
                .unwrap_or("")
                .is_empty()
            {
                return Err("SHURA_CO_CUSTODY requires a custodian account".into());
            }
            if policy.guardian_circle_id.unwrap_or(0) == 0 {
                return Err("SHURA_CO_CUSTODY requires a non-zero guardian_circle_id".into());
            }
            if policy.timelock_sec == 0 {
                return Err("SHURA_CO_CUSTODY requires timelock_sec > 0 for exit/recovery safety".into());
            }
            Ok(())
        }
        CustodyMode::WadiahTrust => {
            if policy
                .custodian
                .as_deref()
                .map(str::trim)
                .unwrap_or("")
                .is_empty()
            {
                return Err("WADIAH_TRUST requires a custodian account".into());
            }
            Ok(())
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn build_recovery_request(
    request_id: u64,
    policy: &ShuraCustodyPolicy,
    kind: RecoveryKind,
    proposer: impl Into<String>,
    new_controller: impl Into<String>,
    evidence_hash: [u8; 32],
    now_sec: u64,
    proposer_role: RecoveryRole,
) -> Result<RecoveryRequest, String> {
    validate_shura_custody_policy(policy)?;
    let proposer = proposer.into().trim().to_string();
    let new_controller = new_controller.into().trim().to_string();
    if proposer.is_empty() || new_controller.is_empty() {
        return Err("proposer and new_controller must be non-empty".into());
    }
    validate_non_zero_digest(&evidence_hash, "evidence_hash")?;

    if kind == RecoveryKind::MirathEstate && policy.mirath_directive_hash.is_none() {
        return Err("MIRATH_ESTATE recovery requires a pre-registered mirath_directive_hash on CustodyPolicy".into());
    }
    if policy.mode == CustodyMode::SelfCustody {
        return Err("SELF_CUSTODY accounts do not participate in co-custody recovery".into());
    }

    let mut req = RecoveryRequest {
        request_id,
        account: policy.account.clone(),
        kind,
        proposer,
        new_controller,
        evidence_hash,
        guardian_approved: false,
        custodian_approved: false,
        user_approved: false,
        created_at: now_sec,
        unlock_at: now_sec.saturating_add(policy.timelock_sec),
        executed: false,
    };
    mark_role_approval(&mut req, proposer_role)?;
    Ok(req)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecoveryRole {
    User,
    Custodian,
    GuardianCircle,
}

fn mark_role_approval(req: &mut RecoveryRequest, role: RecoveryRole) -> Result<(), String> {
    match role {
        RecoveryRole::User => req.user_approved = true,
        RecoveryRole::Custodian => req.custodian_approved = true,
        RecoveryRole::GuardianCircle => req.guardian_approved = true,
    }
    Ok(())
}

pub fn approve_recovery_request(
    mut req: RecoveryRequest,
    role: RecoveryRole,
) -> Result<RecoveryRequest, String> {
    if req.executed {
        return Err("RecoveryRequest has already been executed".into());
    }
    mark_role_approval(&mut req, role)?;
    Ok(req)
}

pub fn execute_recovery_request(
    mut req: RecoveryRequest,
    now_sec: u64,
) -> Result<RecoveryRequest, String> {
    if req.executed {
        return Err("RecoveryRequest has already been executed".into());
    }
    if now_sec < req.unlock_at {
        return Err(format!(
            "Recovery timelock active until {} (current time {})",
            req.unlock_at, now_sec
        ));
    }
    let quorum_ok = match req.kind {
        RecoveryKind::LostKey | RecoveryKind::MirathEstate => {
            req.custodian_approved && req.guardian_approved
        }
        RecoveryKind::UnilateralUserExit => req.user_approved && req.guardian_approved,
    };
    if !quorum_ok {
        return Err(format!(
            "Recovery quorum not satisfied for {}",
            req.kind.as_str()
        ));
    }
    req.executed = true;
    Ok(req)
}

/// Builds a regulator- and depositor-verifiable `PrudentialSnapshot` sealed with `veritrie.state_proof.v1`.
pub fn build_prudential_snapshot(
    ledger: &CompartmentLedger,
    last_attestation: Option<&ReserveAttestation>,
    total_purified_to_charity: u64,
    now_sec: u64,
) -> Result<PrudentialSnapshot, String> {
    let solvency_status = evaluate_solvency(ledger.total_liabilities, last_attestation, now_sec);
    let verified_reserve = last_attestation.map(|a| a.verified_reserve).unwrap_or(0);
    let last_attested_at = last_attestation.map(|a| a.attested_at).unwrap_or(0);

    let mut snap = PrudentialSnapshot {
        custodian: ledger.custodian.clone(),
        compartment: ledger.compartment,
        asset_id: ledger.asset_id,
        total_liabilities: ledger.total_liabilities,
        verified_reserve,
        solvency_status,
        zero_commingling_enforced: true,
        total_purified_to_charity,
        last_attested_at,
        receipt_leaf_hash: [0u8; 32],
    };
    let key = format!(
        "prudential/{}/{}/{}",
        snap.custodian,
        snap.compartment.as_str(),
        snap.asset_id
    );
    let val = serde_json::to_vec(&snap).map_err(|e| e.to_string())?;
    snap.receipt_leaf_hash = veritrie_leaf_hash(key.as_bytes(), &val);
    Ok(snap)
}
