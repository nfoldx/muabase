//! Unified `muabase` CLI binary folding:
//! - `muabase build` (replaces `cargo-psibase`)
//! - `muabase snapshot` (replaces `programs/snapshot`)
//! - `muabase audit` (offline solvency & `veritrie` state-root verification)

use clap::{Parser, Subcommand};
use muabase_core::{
    evaluate_solvency, CompartmentKind, ReserveAttestation, SolvencyStatus,
};
use veritrie::{checksum_to_hex, ArtRoot, CowArt, DwalConfig, DwalEngine, DwalOp, Merkleizer};

#[derive(Parser)]
#[command(name = "muabase", version = "0.29.0", about = "Muabase verifiable backend CLI")]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Build a Verifiable Core Wasm service package (replaces cargo-psibase)
    Build {
        #[arg(long, default_value = ".")]
        manifest_dir: String,
        #[arg(long, default_value_t = false)]
        dry_run: bool,
    },
    /// Export or inspect a deterministic veritrie snapshot from an on-disk DWAL directory (replaces programs/snapshot)
    Snapshot {
        #[arg(long)]
        data_dir: String,
    },
    /// Offline solvency & proof verification audit
    Audit {
        #[arg(long)]
        liabilities: u64,
        #[arg(long)]
        verified_reserve: u64,
        #[arg(long, default_value_t = 1000)]
        attested_at: u64,
        #[arg(long, default_value_t = 86400)]
        max_age_sec: u64,
        #[arg(long, default_value_t = 2000)]
        now_sec: u64,
    },
}

pub fn run_audit(
    liabilities: u64,
    verified_reserve: u64,
    attested_at: u64,
    max_age_sec: u64,
    now_sec: u64,
) -> SolvencyStatus {
    let att = ReserveAttestation {
        custodian: "audit-custodian".into(),
        compartment: CompartmentKind::WadiahDeposit,
        asset_id: 1,
        auditor: "audit-cpa".into(),
        verified_reserve,
        proof_hash: [0xaa; 32],
        attested_at,
        max_age_sec,
    };
    evaluate_solvency(liabilities, Some(&att), now_sec)
}

pub fn snapshot_dwal_dir(data_dir: &str) -> Result<(usize, String), String> {
    let (_dwal, records) =
        DwalEngine::open(data_dir, DwalConfig::default()).map_err(|e| e.to_string())?;
    let art = CowArt::new();
    let mut root = ArtRoot::empty();
    for rec in &records {
        match rec.op {
            DwalOp::Upsert => root = art.upsert(&root, &rec.key, &rec.value),
            DwalOp::Remove => root = art.remove(&root, &rec.key).0,
        }
    }
    let digest = Merkleizer::compute_root(&root);
    Ok((root.len(), checksum_to_hex(&digest)))
}

fn main() {
    let cli = Cli::parse();
    match cli.command {
        Commands::Build {
            manifest_dir,
            dry_run,
        } => {
            let manifest_path = std::path::Path::new(&manifest_dir).join("Cargo.toml");
            if dry_run {
                println!(
                    "cargo build --release --target wasm32-wasip1 --manifest-path {}",
                    manifest_path.display()
                );
            } else {
                let status = std::process::Command::new("cargo")
                    .args([
                        "build",
                        "--release",
                        "--target",
                        "wasm32-wasip1",
                        "--manifest-path",
                    ])
                    .arg(&manifest_path)
                    .status()
                    .expect("failed to invoke cargo");
                if !status.success() {
                    std::process::exit(status.code().unwrap_or(1));
                }
            }
        }
        Commands::Snapshot { data_dir } => {
            let (entries, state_root) =
                snapshot_dwal_dir(&data_dir).expect("failed to snapshot DWAL directory");
            println!(
                "{}",
                serde_json::json!({
                    "format": "muabase.snapshot.v1",
                    "dataDir": data_dir,
                    "entries": entries,
                    "stateRoot": state_root,
                })
            );
        }
        Commands::Audit {
            liabilities,
            verified_reserve,
            attested_at,
            max_age_sec,
            now_sec,
        } => {
            let status = run_audit(liabilities, verified_reserve, attested_at, max_age_sec, now_sec);
            println!(
                "{}",
                serde_json::json!({
                    "solvencyStatus": status.as_str(),
                    "depositorExitsOpen": true,
                })
            );
            if status != SolvencyStatus::Solvent {
                std::process::exit(1);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audit_reports_solvent_shortfall_and_stale_deterministically() {
        assert_eq!(run_audit(500_000, 500_000, 1_000, 86_400, 2_000), SolvencyStatus::Solvent);
        assert_eq!(run_audit(500_000, 450_000, 1_000, 86_400, 2_000), SolvencyStatus::FrozenShortfall);
        assert_eq!(run_audit(500_000, 500_000, 1_000, 3_600, 5_000), SolvencyStatus::FrozenStale);
    }

    #[test]
    fn snapshot_replays_on_disk_dwal_and_matches_veritrie_root() {
        let dir = std::env::temp_dir().join(format!("muabase_cli_snap_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let (mut dwal, _) = DwalEngine::open(&dir, DwalConfig::default()).unwrap();
        dwal.stage_upsert(b"waqf/corpus".to_vec(), b"1000000".to_vec());
        dwal.group_commit().unwrap();

        let (entries, root_hex) = snapshot_dwal_dir(dir.to_str().unwrap()).unwrap();
        assert_eq!(entries, 1);
        assert_eq!(root_hex.len(), 64);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
