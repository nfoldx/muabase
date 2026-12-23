//! Anti-Sybil sponsored onboarding & rolling-epoch resource quota policies for `creds`.
//!
//! Lets institutional sponsors cover initial CPU/storage quotas for `domain_badge` members
//! or single-use onboarding voucher holders while enforcing strict action allowlists,
//! per-account rolling epoch limits, and global sponsor budget ceilings.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SponsorPolicy {
    pub sponsor: String,
    /// Optional soulbound `domain_badge` granting automatic sponsorship eligibility.
    pub required_domain_badge: Option<String>,
    /// Permits walk-up onboarding via time-limited `creds::issue` vouchers without an existing badge.
    pub allow_voucher_onboarding: bool,
    /// Strict `"<service>::<method>"` allowlist (e.g. `"staged-tx::attestEvidence"`, `"evals::recordPairwiseVote"`).
    pub allowed_actions: Vec<String>,
    pub max_tx_per_epoch: u32,
    pub max_cpu_ns_per_epoch: u64,
    pub max_storage_bytes_per_account: u64,
    pub epoch_duration_sec: u64,
    pub epoch_budget_cpu_ns: u64,
    pub total_budget_cpu_ns: u64,
    pub current_epoch: u64,
    pub current_epoch_spent_cpu_ns: u64,
    pub total_spent_cpu_ns: u64,
    pub active: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SponsorAccountUsage {
    pub sponsor: String,
    pub beneficiary: String,
    pub epoch_index: u64,
    pub tx_count_in_epoch: u32,
    pub cpu_ns_in_epoch: u64,
    pub total_storage_bytes: u64,
}

#[allow(clippy::too_many_arguments)]
pub fn configure_sponsor_policy(
    sponsor: impl Into<String>,
    required_domain_badge: Option<String>,
    allow_voucher_onboarding: bool,
    allowed_actions: Vec<String>,
    max_tx_per_epoch: u32,
    max_cpu_ns_per_epoch: u64,
    max_storage_bytes_per_account: u64,
    epoch_duration_sec: u64,
    epoch_budget_cpu_ns: u64,
    total_budget_cpu_ns: u64,
) -> Result<SponsorPolicy, String> {
    let sponsor = sponsor.into().trim().to_string();
    if sponsor.is_empty() {
        return Err("Sponsor account must be non-empty".into());
    }
    let required_domain_badge = match required_domain_badge {
        Some(b) if !b.trim().is_empty() => Some(b.trim().to_string()),
        _ => None,
    };
    if required_domain_badge.is_none() && !allow_voucher_onboarding {
        return Err(
            "Anti-Sybil Violation: sponsor policy must require a domain_badge or onboarding voucher"
                .into(),
        );
    }

    let mut normalized_actions = Vec::new();
    for act in allowed_actions {
        let clean = act.trim().to_string();
        if !clean.contains("::") || clean.starts_with("::") || clean.ends_with("::") {
            return Err(format!(
                "allowed_actions entry '{clean}' must use '<service>::<method>' format"
            ));
        }
        if !normalized_actions.contains(&clean) {
            normalized_actions.push(clean);
        }
    }
    if normalized_actions.is_empty() {
        return Err("Sponsor policy must specify at least one allowed action".into());
    }
    if max_tx_per_epoch == 0 {
        return Err("max_tx_per_epoch must be strictly positive".into());
    }
    if max_cpu_ns_per_epoch == 0 || epoch_budget_cpu_ns == 0 || total_budget_cpu_ns == 0 {
        return Err("CPU quota limits and budgets must be strictly positive".into());
    }
    if max_cpu_ns_per_epoch > epoch_budget_cpu_ns || epoch_budget_cpu_ns > total_budget_cpu_ns {
        return Err(
            "Quota hierarchy violated: require max_cpu_ns_per_epoch <= epoch_budget_cpu_ns <= total_budget_cpu_ns"
                .into(),
        );
    }
    if epoch_duration_sec == 0 {
        return Err("epoch_duration_sec must be strictly positive".into());
    }

    Ok(SponsorPolicy {
        sponsor,
        required_domain_badge,
        allow_voucher_onboarding,
        allowed_actions: normalized_actions,
        max_tx_per_epoch,
        max_cpu_ns_per_epoch,
        max_storage_bytes_per_account,
        epoch_duration_sec,
        epoch_budget_cpu_ns,
        total_budget_cpu_ns,
        current_epoch: 0,
        current_epoch_spent_cpu_ns: 0,
        total_spent_cpu_ns: 0,
        active: true,
    })
}

#[allow(clippy::too_many_arguments)]
pub fn authorize_sponsored_usage(
    mut policy: SponsorPolicy,
    existing_usage: Option<SponsorAccountUsage>,
    beneficiary: impl Into<String>,
    action_key: &str,
    has_required_badge: bool,
    has_active_voucher: bool,
    cpu_ns: u64,
    storage_bytes_delta: u64,
    now_sec: u64,
) -> Result<(SponsorPolicy, SponsorAccountUsage), String> {
    if !policy.active {
        return Err("Sponsor policy is inactive".into());
    }
    let beneficiary = beneficiary.into().trim().to_string();
    if beneficiary.is_empty() {
        return Err("Beneficiary account must be non-empty".into());
    }

    let badge_ok = policy.required_domain_badge.is_some() && has_required_badge;
    let voucher_ok = policy.allow_voucher_onboarding && has_active_voucher;
    if !badge_ok && !voucher_ok {
        return Err(
            "Anti-Sybil Violation: beneficiary lacks required domain_badge or active onboarding voucher"
                .into(),
        );
    }

    if !policy.allowed_actions.iter().any(|a| a == action_key) {
        return Err(format!(
            "Sponsored action '{action_key}' is not in sponsor allowlist"
        ));
    }
    if cpu_ns == 0 {
        return Err("Sponsored cpu_ns charge must be strictly positive".into());
    }

    let epoch_index = now_sec / policy.epoch_duration_sec;
    if epoch_index > policy.current_epoch {
        policy.current_epoch = epoch_index;
        policy.current_epoch_spent_cpu_ns = 0;
    }

    let mut usage = existing_usage.unwrap_or(SponsorAccountUsage {
        sponsor: policy.sponsor.clone(),
        beneficiary,
        epoch_index,
        tx_count_in_epoch: 0,
        cpu_ns_in_epoch: 0,
        total_storage_bytes: 0,
    });
    if usage.epoch_index < epoch_index {
        usage.epoch_index = epoch_index;
        usage.tx_count_in_epoch = 0;
        usage.cpu_ns_in_epoch = 0;
    }

    let next_tx_count = usage
        .tx_count_in_epoch
        .checked_add(1)
        .ok_or("Per-account tx_count overflow")?;
    if next_tx_count > policy.max_tx_per_epoch {
        return Err(format!(
            "Anti-Sybil Rate Limit: account exceeded max_tx_per_epoch ({})",
            policy.max_tx_per_epoch
        ));
    }

    let next_acct_cpu = usage
        .cpu_ns_in_epoch
        .checked_add(cpu_ns)
        .ok_or("Per-account cpu_ns overflow")?;
    if next_acct_cpu > policy.max_cpu_ns_per_epoch {
        return Err(format!(
            "Anti-Sybil Rate Limit: account exceeded max_cpu_ns_per_epoch ({})",
            policy.max_cpu_ns_per_epoch
        ));
    }

    let next_storage = usage
        .total_storage_bytes
        .checked_add(storage_bytes_delta)
        .ok_or("Per-account storage overflow")?;
    if next_storage > policy.max_storage_bytes_per_account {
        return Err(format!(
            "Anti-Sybil Storage Cap: account exceeded max_storage_bytes_per_account ({})",
            policy.max_storage_bytes_per_account
        ));
    }

    let next_epoch_budget = policy
        .current_epoch_spent_cpu_ns
        .checked_add(cpu_ns)
        .ok_or("Sponsor epoch budget overflow")?;
    if next_epoch_budget > policy.epoch_budget_cpu_ns {
        return Err("Sponsor epoch CPU budget exhausted".into());
    }

    let next_total_budget = policy
        .total_spent_cpu_ns
        .checked_add(cpu_ns)
        .ok_or("Sponsor total budget overflow")?;
    if next_total_budget > policy.total_budget_cpu_ns {
        return Err("Sponsor lifetime CPU budget exhausted".into());
    }

    usage.tx_count_in_epoch = next_tx_count;
    usage.cpu_ns_in_epoch = next_acct_cpu;
    usage.total_storage_bytes = next_storage;
    policy.current_epoch_spent_cpu_ns = next_epoch_budget;
    policy.total_spent_cpu_ns = next_total_budget;

    Ok((policy, usage))
}
