//! Unified `muabase` CLI binary folding:
//! - `muabase build` (replaces `cargo-psibase`)
//! - `muabase snapshot` (replaces `programs/snapshot`)
//! - `muabase audit` (offline solvency & `veritrie` state-root verification)

use clap::{Parser, Subcommand};
use muabase_core::{
    diff_service_abi, evaluate_solvency, AbiDiffReport, CompartmentKind, ReserveAttestation,
    ServiceAbiSchema, SolvencyStatus,
};
use veritrie::{
    checksum_to_hex, ArtRoot, CowArt, DaxExtentBuilder, DaxExtentView, DwalConfig, DwalEngine,
    DwalOp, Merkleizer,
};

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
    /// Compare two muabase.service_abi.v1 JSON schemas for breaking or visibility-widening migrations
    SchemaDiff {
        #[arg(long)]
        old: String,
        #[arg(long)]
        new: String,
    },
    /// Fork an isolated preview branch from an on-disk DWAL directory with VeriTrie state-root parity
    Branch {
        #[arg(long)]
        from_data_dir: String,
        #[arg(long)]
        out_dir: String,
        #[arg(long)]
        name: String,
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
    let dir_path = std::path::Path::new(data_dir);
    let art = CowArt::new();
    let mut root = ArtRoot::empty();

    let dax_path = dir_path.join("state.vdax");
    if dax_path.exists() {
        let bytes = DaxExtentBuilder::load_file(&dax_path, true).map_err(|e| e.to_string())?;
        let view = DaxExtentView::new(&bytes);
        let reader = view.parse_extent(false).map_err(|e| format!("{e:?}"))?;
        for (k, _tag, v) in reader.iter() {
            root = art.upsert(&root, k, v);
        }
        let computed = Merkleizer::compute_root(&root);
        if computed != reader.header().state_root {
            return Err("DAX extent state_root mismatch during snapshot".into());
        }
    }

    let (_dwal, records) =
        DwalEngine::open(data_dir, DwalConfig::default()).map_err(|e| e.to_string())?;
    for rec in &records {
        match rec.op {
            DwalOp::Upsert => root = art.upsert(&root, &rec.key, &rec.value),
            DwalOp::Remove => root = art.remove(&root, &rec.key).0,
        }
    }
    let digest = Merkleizer::compute_root(&root);
    Ok((root.len(), checksum_to_hex(&digest)))
}

pub fn run_schema_diff(old_path: &str, new_path: &str) -> Result<AbiDiffReport, String> {
    let old_raw = std::fs::read_to_string(old_path)
        .map_err(|e| format!("failed to read old ABI '{old_path}': {e}"))?;
    let new_raw = std::fs::read_to_string(new_path)
        .map_err(|e| format!("failed to read new ABI '{new_path}': {e}"))?;
    let old_abi: ServiceAbiSchema = serde_json::from_str(&old_raw)
        .map_err(|e| format!("invalid old ServiceAbiSchema JSON: {e}"))?;
    let new_abi: ServiceAbiSchema = serde_json::from_str(&new_raw)
        .map_err(|e| format!("invalid new ServiceAbiSchema JSON: {e}"))?;
    Ok(diff_service_abi(&old_abi, &new_abi))
}

pub fn create_preview_branch(
    from_data_dir: &str,
    out_dir: &str,
    branch_name: &str,
) -> Result<(usize, String), String> {
    let clean_name = branch_name.trim();
    if clean_name.is_empty() || clean_name.contains(['/', '\\', ' ']) {
        return Err("branch name must be non-empty without path separators or spaces".into());
    }
    let (_src_dwal, records) =
        DwalEngine::open(from_data_dir, DwalConfig::default()).map_err(|e| e.to_string())?;
    let (src_entries, src_root) = snapshot_dwal_dir(from_data_dir)?;

    std::fs::create_dir_all(out_dir)
        .map_err(|e| format!("failed to create branch dir '{out_dir}': {e}"))?;
    let src_dax = std::path::Path::new(from_data_dir).join("state.vdax");
    if src_dax.exists() {
        let dst_dax = std::path::Path::new(out_dir).join("state.vdax");
        std::fs::copy(&src_dax, &dst_dax)
            .map_err(|e| format!("failed to copy state.vdax to branch dir: {e}"))?;
    }
    let (mut dst_dwal, _) =
        DwalEngine::open(out_dir, DwalConfig::default()).map_err(|e| e.to_string())?;
    for rec in &records {
        match rec.op {
            DwalOp::Upsert => {
                let _ = dst_dwal.stage_upsert(rec.key.clone(), rec.value.clone());
            }
            DwalOp::Remove => {
                let _ = dst_dwal.stage_remove(rec.key.clone());
            }
        }
    }
    if !records.is_empty() {
        dst_dwal.group_commit().map_err(|e| e.to_string())?;
    }
    drop(dst_dwal);

    let (dst_entries, dst_root) = snapshot_dwal_dir(out_dir)?;
    if src_entries != dst_entries || src_root != dst_root {
        return Err(format!(
            "Preview branch state root mismatch: parent={src_root} ({src_entries}) vs branch={dst_root} ({dst_entries})"
        ));
    }

    let manifest = serde_json::json!({
        "version": "muabase.branch.v1",
        "branchName": clean_name,
        "parentDataDir": from_data_dir,
        "entries": dst_entries,
        "stateRoot": dst_root,
    });
    let manifest_path = std::path::Path::new(out_dir).join("branch-manifest.json");
    std::fs::write(
        &manifest_path,
        serde_json::to_string_pretty(&manifest).unwrap(),
    )
    .map_err(|e| format!("failed to write branch manifest: {e}"))?;

    Ok((dst_entries, dst_root))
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
        Commands::SchemaDiff { old, new } => {
            let report = run_schema_diff(&old, &new).expect("schema-diff failed");
            println!("{}", serde_json::to_string_pretty(&report).unwrap());
            if report.is_breaking {
                std::process::exit(2);
            }
        }
        Commands::Branch {
            from_data_dir,
            out_dir,
            name,
        } => {
            let (entries, state_root) =
                create_preview_branch(&from_data_dir, &out_dir, &name)
                    .expect("failed to create preview branch");
            println!(
                "{}",
                serde_json::json!({
                    "version": "muabase.branch.v1",
                    "branchName": name,
                    "parentDataDir": from_data_dir,
                    "outDir": out_dir,
                    "entries": entries,
                    "stateRoot": state_root,
                })
            );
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

        // Fork an isolated preview branch and verify exact VeriTrie state-root parity
        let branch_dir =
            std::env::temp_dir().join(format!("muabase_cli_branch_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&branch_dir);
        let (b_entries, b_root) = create_preview_branch(
            dir.to_str().unwrap(),
            branch_dir.to_str().unwrap(),
            "pr-42-preview",
        )
        .unwrap();
        assert_eq!(b_entries, entries);
        assert_eq!(b_root, root_hex);
        assert!(branch_dir.join("branch-manifest.json").exists());

        let _ = std::fs::remove_dir_all(&branch_dir);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn snapshot_and_branch_preserve_dax_compacted_state_plus_dwal_tail() {
        let dir = std::env::temp_dir().join(format!("muabase_cli_dax_{}", std::process::id()));
        let branch_dir =
            std::env::temp_dir().join(format!("muabase_cli_dax_branch_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&branch_dir);

        // Write base state.vdax + subsequent DWAL tail record
        let art = CowArt::new();
        let base_root = art.upsert(&ArtRoot::empty(), b"custody/base", b"500000");
        DaxExtentBuilder::write_atomic(&dir.join("state.vdax"), &base_root, 1, false).unwrap();
        let (mut dwal, _) = DwalEngine::open(&dir, DwalConfig::default()).unwrap();
        dwal.stage_upsert(b"custody/delta".to_vec(), b"250000".to_vec());
        dwal.group_commit().unwrap();
        drop(dwal);

        let expected_root = art.upsert(&base_root, b"custody/delta", b"250000");
        let expected_hex = checksum_to_hex(&Merkleizer::compute_root(&expected_root));

        let (entries, snap_hex) = snapshot_dwal_dir(dir.to_str().unwrap()).unwrap();
        assert_eq!(entries, 2);
        assert_eq!(snap_hex, expected_hex);

        let (b_entries, b_hex) = create_preview_branch(
            dir.to_str().unwrap(),
            branch_dir.to_str().unwrap(),
            "dax-branch",
        )
        .unwrap();
        assert_eq!(b_entries, 2);
        assert_eq!(b_hex, expected_hex);

        let _ = std::fs::remove_dir_all(&branch_dir);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
