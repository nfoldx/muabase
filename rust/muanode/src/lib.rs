//! `muanode` — Rust-native Muabase node replacing legacy C++ `psinode`.
//!
//! Composes:
//! - Verifiable Core primitives: `nfoldx/veritrie` (COW-ART + `PinnedStatePool` `ExitCritical`),
//!   `nfoldx/verivm` (stock `wasmtime` + `wasmi` oracle), `nfoldx/veripack`.
//! - Private-by-default `TableAccessGate` + read-only `muabase.live_sql.v1` views.
//! - Real-time `veritrie.diff_proof.v1` broadcast bus (SSE-ready).
//! - Trust modes: `dev`, `anchored`, `witnessed`, and `federated` behind a pluggable `ConsensusEngine` trait
//!   (designed for `commonware-consensus` or `malachite` without hand-rolling BFT crypto).

pub mod federated;
pub mod veripack_transport;

pub use federated::{
    CheckpointAnchorBundle, CheckpointAnchorPolicy, EquivocationEvidence, EquivocationGuard,
    QuorumBounds, QuorumCertificate, ValidatorSeat, ValidatorVote,
};

use axum::{
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    response::sse::{Event, KeepAlive, Sse},
    routing::{get, post},
    Json, Router,
};
use ed25519_dalek::{Signer, SigningKey, VerifyingKey};
use futures_core::Stream;
use muabase_core::{
    authorize_live_sql, execute_live_sql_paged, from_hex, parse_live_sql, select_best_index,
    to_hex, validate_session_key_authorization, ServiceAbiSchema, SessionKeyGrant, SqlCompareOp,
    SqlExpr, SqlLiteral, SqlSource,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, VecDeque};
use std::convert::Infallible;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;
use tokio::sync::broadcast;
use veritrie::{
    anchored_diff_proof_to_json, anchored_proof_to_json, checksum_to_hex, AnchoredDiffProof,
    AnchoredMerkleProof, ArtRoot, BlockHeaderAnchor, Checksum256, CowArt, DaxExtentBuilder,
    DaxExtentHeader, DaxExtentView, DwalConfig, DwalEngine, DwalOp, DwalStats, Merkleizer,
    PinLane, PinnedStatePool, ValueTag, PROOF_VERSION,
};
use verivm::VeriVm;

/// The 15 immutable canonical Verifiable Core Wasm service slugs.
pub const CANONICAL_SERVICE_SLUGS: [&str; 15] = [
    "tokens",
    "lease",
    "staged-tx",
    "evals",
    "claims",
    "riskpool",
    "payrails",
    "netting",
    "yields",
    "auth-delg",
    "creds",
    "waqf",
    "escrow",
    "custody",
    "groups",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NodeMode {
    Dev,
    Anchored,
    Witnessed,
    Federated,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum HostingTopology {
    SelfHosted,
    Managed,
    Hybrid,
}

pub fn validate_mode_and_hosting(mode: NodeMode, hosting: HostingTopology) -> Result<(), String> {
    match (mode, hosting) {
        (NodeMode::Dev, HostingTopology::SelfHosted) => Ok(()),
        (NodeMode::Dev, _) => Err("dev mode is restricted to self-hosted local sandboxes".into()),
        (NodeMode::Anchored, HostingTopology::SelfHosted | HostingTopology::Managed) => Ok(()),
        (NodeMode::Anchored, HostingTopology::Hybrid) => {
            Err("anchored mode uses self-hosted or managed hosting (use witnessed or federated for hybrid)".into())
        }
        (NodeMode::Witnessed, HostingTopology::Managed) => {
            Err("witnessed mode requires independent external witnesses (use self-hosted or hybrid, never managed-only)".into())
        }
        (NodeMode::Witnessed, HostingTopology::SelfHosted | HostingTopology::Hybrid) => Ok(()),
        (NodeMode::Federated, HostingTopology::Managed) => {
            Err("Anti-theater guard: federated mode forbids managed-only hosting (use self-hosted or hybrid)".into())
        }
        (NodeMode::Federated, HostingTopology::SelfHosted | HostingTopology::Hybrid) => Ok(()),
    }
}

/// Pluggable BFT consensus boundary (`commonware-consensus` / `malachite` adapter point).
pub trait ConsensusEngine: Send + Sync {
    fn engine_name(&self) -> &str;
    fn validate_quorum_diversity(&self) -> Result<(), String>;
    fn propose_block(&self, block_num: u32, state_root: Checksum256) -> Result<String, String>;
}

/// Deterministic 3f+1 anti-theater BFT consensus adapter enforcing multi-org/provider diversity.
pub struct QuorumBftEngine {
    pub validators: Vec<ValidatorSeat>,
}

impl ConsensusEngine for QuorumBftEngine {
    fn engine_name(&self) -> &str {
        "muanode-quorum-bft-adapter.v1"
    }

    fn validate_quorum_diversity(&self) -> Result<(), String> {
        federated::validate_federated_validator_set(&self.validators).map(|_| ())
    }

    fn propose_block(&self, block_num: u32, state_root: Checksum256) -> Result<String, String> {
        let bounds = federated::validate_federated_validator_set(&self.validators)?;
        Ok(format!(
            "bft-qc:{}:{}/{}:{}",
            block_num,
            bounds.quorum,
            bounds.total,
            &checksum_to_hex(&state_root)[..16]
        ))
    }
}

pub const MAX_DIFF_HISTORY: usize = 256;
pub const MAX_SCAN_ROWS: usize = 10_000;

/// Map `NodeMode` to its durability `DwalConfig`:
/// - `Dev`: buffered (no `fdatasync`).
/// - `Anchored`: group-commit `fdatasync` every 64 commits (matches anchor interval).
/// - `Witnessed`: group-commit `fdatasync` every 16 commits.
/// - `Federated`: strict per-commit `fdatasync` before BFT seal.
pub fn dwal_config_for_mode(mode: NodeMode) -> DwalConfig {
    match mode {
        NodeMode::Dev => DwalConfig::buffered(),
        NodeMode::Anchored => DwalConfig::group_commit(64),
        NodeMode::Witnessed => DwalConfig::group_commit(16),
        NodeMode::Federated => DwalConfig::strict_fsync(),
    }
}

pub struct NodeState {
    pub mode: NodeMode,
    pub producer: String,
    pub art: CowArt,
    pub vm: VeriVm,
    pub pin_pool: PinnedStatePool,
    pub root: RwLock<ArtRoot>,
    pub block_num: RwLock<u32>,
    pub schemas: RwLock<BTreeMap<String, ServiceAbiSchema>>,
    pub table_rows: RwLock<BTreeMap<String, Vec<Value>>>,
    pub session_grants: RwLock<BTreeMap<String, SessionKeyGrant>>,
    pub diff_bus: broadcast::Sender<(u32, String)>,
    diff_history: RwLock<VecDeque<(u32, String)>>,
    pub checkpoint_policy: CheckpointAnchorPolicy,
    checkpoints: RwLock<VecDeque<CheckpointAnchorBundle>>,
    pub consensus: Option<Arc<dyn ConsensusEngine>>,
    signing_key: SigningKey,
    data_dir: Option<PathBuf>,
    dwal: Mutex<Option<DwalEngine>>,
}

impl NodeState {
    pub fn new(
        mode: NodeMode,
        producer: impl Into<String>,
        consensus: Option<Arc<dyn ConsensusEngine>>,
    ) -> Result<Self, String> {
        Self::new_with_key_and_dwal(
            mode,
            producer,
            consensus,
            SigningKey::from_bytes(&[0x42u8; 32]),
            None,
            None,
        )
    }

    pub fn open_with_dwal<P: AsRef<Path>>(
        dir: P,
        mode: NodeMode,
        producer: impl Into<String>,
        consensus: Option<Arc<dyn ConsensusEngine>>,
    ) -> Result<Self, String> {
        let dir_path = dir.as_ref().to_path_buf();
        let dwal_cfg = dwal_config_for_mode(mode);
        let (dwal, recovered) =
            DwalEngine::open(&dir_path, dwal_cfg).map_err(|e| e.to_string())?;
        let mut node = Self::new_with_key_and_dwal(
            mode,
            producer,
            consensus,
            SigningKey::from_bytes(&[0x42u8; 32]),
            Some(dir_path.clone()),
            Some(dwal),
        )?;
        let mut root = ArtRoot::empty();
        let mut base_block_num: u32 = 0;
        let dax_path = dir_path.join("state.vdax");
        if dax_path.exists() {
            let bytes = DaxExtentBuilder::load_file(&dax_path, true).map_err(|e| e.to_string())?;
            let view = DaxExtentView::new(&bytes);
            let reader = view.parse_extent(false).map_err(|e| format!("{e:?}"))?;
            for (k, _tag, v) in reader.iter() {
                root = node.art.upsert(&root, k, v);
            }
            let computed = Merkleizer::compute_root(&root);
            if computed != reader.header().state_root {
                return Err("DAX extent state_root mismatch during recovery".into());
            }
            base_block_num = reader.header().checkpoint_block_num as u32;
        }
        for rec in &recovered {
            match rec.op {
                DwalOp::Upsert => root = node.art.upsert(&root, &rec.key, &rec.value),
                DwalOp::Remove => root = node.art.remove(&root, &rec.key).0,
            }
        }
        *node.root.get_mut().unwrap() = root;
        *node.block_num.get_mut().unwrap() = base_block_num.saturating_add(recovered.len() as u32);
        Ok(node)
    }

    fn new_with_key_and_dwal(
        mode: NodeMode,
        producer: impl Into<String>,
        consensus: Option<Arc<dyn ConsensusEngine>>,
        signing_key: SigningKey,
        data_dir: Option<PathBuf>,
        dwal: Option<DwalEngine>,
    ) -> Result<Self, String> {
        if mode == NodeMode::Federated {
            let eng = consensus
                .as_ref()
                .ok_or_else(|| "Federated mode requires a ConsensusEngine".to_string())?;
            eng.validate_quorum_diversity()?;
        }
        let vm = VeriVm::new().map_err(|e| format!("{e:?}"))?;
        let (tx, _) = broadcast::channel(256);
        Ok(Self {
            mode,
            producer: producer.into(),
            art: CowArt::new(),
            vm,
            pin_pool: PinnedStatePool::new(64, 16),
            root: RwLock::new(ArtRoot::empty()),
            block_num: RwLock::new(0),
            schemas: RwLock::new(BTreeMap::new()),
            table_rows: RwLock::new(BTreeMap::new()),
            session_grants: RwLock::new(BTreeMap::new()),
            diff_bus: tx,
            diff_history: RwLock::new(VecDeque::with_capacity(MAX_DIFF_HISTORY)),
            checkpoint_policy: CheckpointAnchorPolicy::for_mode(mode),
            checkpoints: RwLock::new(VecDeque::with_capacity(MAX_DIFF_HISTORY)),
            consensus,
            signing_key,
            data_dir,
            dwal: Mutex::new(dwal),
        })
    }

    pub fn set_checkpoint_policy(&mut self, policy: CheckpointAnchorPolicy) {
        self.checkpoint_policy = policy;
    }

    pub fn checkpoints(&self) -> Vec<CheckpointAnchorBundle> {
        self.checkpoints.read().unwrap().iter().cloned().collect()
    }

    pub fn dwal_stats(&self) -> Option<DwalStats> {
        self.dwal.lock().unwrap().as_ref().map(|d| d.stats())
    }

    pub fn flush_dwal(&self) -> Result<usize, String> {
        if let Some(dwal) = self.dwal.lock().unwrap().as_mut() {
            dwal.flush_and_sync().map_err(|e| e.to_string())
        } else {
            Ok(0)
        }
    }

    /// Compact the current `ArtRoot` snapshot to an immutable `state.vdax` extent
    /// (with Bloom filter + Merkle root + CRC32) and truncate `dwal.log` atomically
    /// with respect to `commit_kv` (holds `root` + `block_num` write locks across compaction).
    #[allow(clippy::readonly_write_lock)]
    pub fn compact_to_dax(&self) -> Result<DaxExtentHeader, String> {
        let dir = self
            .data_dir
            .as_ref()
            .ok_or_else(|| "compact_to_dax requires a persistent data_dir".to_string())?;
        let root_guard = self.root.write().unwrap();
        let num_guard = self.block_num.write().unwrap();
        let sync_on_create = self.mode != NodeMode::Dev;
        let header = DaxExtentBuilder::write_atomic(
            &dir.join("state.vdax"),
            &root_guard,
            *num_guard as u64,
            sync_on_create,
        )
        .map_err(|e| e.to_string())?;
        if let Some(dwal) = self.dwal.lock().unwrap().as_mut() {
            dwal.checkpoint_truncate().map_err(|e| e.to_string())?;
        }
        Ok(header)
    }

    pub fn verifying_key(&self) -> VerifyingKey {
        self.signing_key.verifying_key()
    }

    fn sign_header(&self, block_num: u32, block_id: &str, state_root: &Checksum256) -> String {
        let payload = format!(
            "muabase.header.v1:{block_num}:{}:{}:{}",
            block_id.to_lowercase(),
            self.producer,
            checksum_to_hex(state_root),
        );
        let sig = self.signing_key.sign(payload.as_bytes());
        to_hex(&sig.to_bytes())
    }

    pub fn commit_kv(&self, key: &[u8], value: &[u8]) -> Result<AnchoredDiffProof, String> {
        let mut root_guard = self.root.write().unwrap();
        let mut num_guard = self.block_num.write().unwrap();
        let pre_root = root_guard.clone();
        let post_root = self.art.upsert(&pre_root, key, value);
        let post_hash = Merkleizer::compute_root(&post_root);
        let next_block = *num_guard + 1;

        if let Some(eng) = &self.consensus {
            if self.mode == NodeMode::Federated {
                let _qc = eng.propose_block(next_block, post_hash)?;
            }
        }

        if let Some(dwal) = self.dwal.lock().unwrap().as_mut() {
            dwal.stage_upsert(key.to_vec(), value.to_vec());
            dwal.group_commit().map_err(|e| e.to_string())?;
        }
        let block_id = format!("{next_block:08x}{}", &checksum_to_hex(&post_hash)[8..]);
        let header_sig = self.sign_header(next_block, &block_id, &post_hash);

        let anchor = BlockHeaderAnchor {
            block_num: next_block,
            block_id: block_id.clone(),
            producer: self.producer.clone(),
            state_root: post_hash,
            header_signature: header_sig.clone(),
        };
        let diff = Merkleizer::prove_diff_roots(&pre_root, &post_root, anchor);
        *root_guard = post_root;
        *num_guard = next_block;

        if self.checkpoint_policy.interval_blocks > 0
            && next_block.is_multiple_of(self.checkpoint_policy.interval_blocks)
            && self.checkpoint_policy.target_chain != "none"
        {
            let bundle = federated::build_checkpoint_anchor_bundle(
                next_block,
                &block_id,
                &self.producer,
                &post_hash,
                &header_sig,
                &self.checkpoint_policy.target_chain,
                None,
            )?;
            let mut cps = self.checkpoints.write().unwrap();
            if cps.len() >= MAX_DIFF_HISTORY {
                cps.pop_front();
            }
            cps.push_back(bundle);
        }

        let diff_json = anchored_diff_proof_to_json(&diff);
        {
            let mut hist = self.diff_history.write().unwrap();
            if hist.len() >= MAX_DIFF_HISTORY {
                hist.pop_front();
            }
            hist.push_back((next_block, diff_json.clone()));
        }
        if self.diff_bus.receiver_count() > 0 {
            let _ = self.diff_bus.send((next_block, diff_json));
        }
        Ok(diff)
    }

    pub fn replay_diffs_after(&self, last_event_id: u32) -> Vec<(u32, String)> {
        self.diff_history
            .read()
            .unwrap()
            .iter()
            .filter(|(blk, _)| *blk > last_event_id)
            .cloned()
            .collect()
    }

    pub fn register_session_grant(&self, grant: SessionKeyGrant) -> Result<String, String> {
        let id_hex = to_hex(&grant.session_id_hash);
        self.session_grants
            .write()
            .unwrap()
            .insert(id_hex.clone(), grant);
        Ok(id_hex)
    }

    /// Enforces the Zone 1 Consequential Action Gate at the `muanode` admission boundary.
    /// Looks up `ActionAbi.requires_intent_preview` (fail-closed `true` when unknown).
    pub fn authorize_action_with_session(
        &self,
        session_id_hex: &str,
        service: &str,
        method: &str,
        has_financial_flows: bool,
        now_sec: u64,
    ) -> Result<u32, String> {
        let clean_id = session_id_hex
            .trim()
            .strip_prefix("0x")
            .unwrap_or(session_id_hex.trim())
            .to_ascii_lowercase();
        let requires_intent_preview = {
            let schemas = self.schemas.read().unwrap();
            schemas
                .get(service)
                .and_then(|s| s.actions.iter().find(|a| a.name == method))
                .map(|a| a.requires_intent_preview)
                .unwrap_or(true) // Fail-closed default
        };
        let mut grants = self.session_grants.write().unwrap();
        let grant = grants
            .get_mut(&clean_id)
            .ok_or_else(|| format!("Unknown ephemeral session key '{clean_id}'"))?;
        let next_used = validate_session_key_authorization(
            grant,
            service,
            method,
            requires_intent_preview,
            has_financial_flows,
            now_sec,
        )?;
        grant.actions_used = next_used;
        Ok(next_used)
    }

    /// Commits a structured row into `CowArt` (`tbl/{svc}/{table}/pk/{pk}`) and maintains
    /// secondary index prefix keys (`idx/{svc}/{table}/{index}/{val}/{pk}`) declared in `TableAbi`.
    pub fn commit_indexed_row(
        &self,
        service: &str,
        table: &str,
        row: Value,
    ) -> Result<AnchoredDiffProof, String> {
        let (pk_field, indexes) = {
            let schemas = self.schemas.read().unwrap();
            let schema = schemas
                .get(service)
                .ok_or_else(|| format!("Unknown service '{service}'"))?;
            let tbl = schema
                .table(table)
                .ok_or_else(|| format!("Unknown table '{service}::{table}'"))?;
            (tbl.primary_key.clone(), tbl.indexes.clone())
        };
        let pk_val = row
            .get(&pk_field)
            .map(json_scalar_key)
            .ok_or_else(|| format!("Row missing primary key '{pk_field}'"))?;
        let row_bytes = serde_json::to_vec(&row).map_err(|e| e.to_string())?;
        let pk_key = format!("tbl/{service}/{table}/pk/{pk_val}");
        let diff = self.commit_kv(pk_key.as_bytes(), &row_bytes)?;

        for idx in &indexes {
            if let Some(first_field) = idx.fields.first() {
                if let Some(val) = row.get(first_field) {
                    let fval = json_scalar_key(val);
                    let idx_key = format!("idx/{service}/{table}/{}/{fval}/{pk_val}", idx.name);
                    self.commit_kv(idx_key.as_bytes(), pk_val.as_bytes())?;
                }
            }
        }
        self.table_rows
            .write()
            .unwrap()
            .entry(format!("{service}.{table}"))
            .or_default()
            .push(row);
        Ok(diff)
    }

    /// Scans a secondary index prefix directly in `CowArt` (bounded by `MAX_SCAN_ROWS`)
    /// without cloning the full table.
    pub fn scan_indexed_rows(
        &self,
        service: &str,
        table: &str,
        index_name: &str,
        field_value: &str,
    ) -> Result<Vec<Value>, String> {
        let root_snap = self.root.read().unwrap().clone();
        let prefix = format!("idx/{service}/{table}/{index_name}/{field_value}/");
        let prefix_bytes = prefix.as_bytes();
        let mut out = Vec::new();
        for (k, entry) in root_snap.iter() {
            if k.starts_with(prefix_bytes) {
                if out.len() >= MAX_SCAN_ROWS {
                    return Err(format!(
                        "Index scan exceeded MAX_SCAN_ROWS ({MAX_SCAN_ROWS})"
                    ));
                }
                let pk_val = String::from_utf8_lossy(&entry.bytes);
                let pk_key = format!("tbl/{service}/{table}/pk/{pk_val}");
                if let Some(raw) = self.art.get(&root_snap, pk_key.as_bytes()) {
                    let row: Value = serde_json::from_slice(&raw).map_err(|e| e.to_string())?;
                    out.push(row);
                }
            }
        }
        Ok(out)
    }

    pub fn prove_key(&self, key: &[u8], lane: PinLane) -> Option<AnchoredMerkleProof> {
        let root_snap = self.root.read().unwrap().clone();
        let block_num = *self.block_num.read().unwrap();
        let _pin = self.pin_pool.try_pin(root_snap.clone(), lane)?;
        let state_root = Merkleizer::compute_root(&root_snap);
        let block_id = format!("{block_num:08x}{}", &checksum_to_hex(&state_root)[8..]);
        let header_signature = self.sign_header(block_num, &block_id, &state_root);
        let anchor = BlockHeaderAnchor {
            block_num,
            block_id,
            producer: self.producer.clone(),
            state_root,
            header_signature,
        };
        if let Some(val) = self.art.get(&root_snap, key) {
            Some(AnchoredMerkleProof {
                version: PROOF_VERSION.to_string(),
                anchor,
                value_tag: ValueTag::Bytes,
                value: val,
                value_redacted: false,
                entry_hash: [0u8; 32],
                proof: Merkleizer::prove_inclusion(&root_snap, key),
            })
        } else {
            Some(AnchoredMerkleProof {
                version: PROOF_VERSION.to_string(),
                anchor,
                value_tag: ValueTag::Bytes,
                value: Vec::new(),
                value_redacted: false,
                entry_hash: [0u8; 32],
                proof: Merkleizer::prove_non_inclusion(&root_snap, key),
            })
        }
    }
}

#[derive(Deserialize)]
struct ProofQuery {
    key: String,
    #[serde(default)]
    exit_critical: bool,
}

#[derive(Deserialize)]
struct LiveSqlRequest {
    service: String,
    sql: String,
    caller: Option<String>,
}

async fn status_handler(State(state): State<Arc<NodeState>>) -> Json<Value> {
    let root = state.root.read().unwrap().clone();
    let block_num = *state.block_num.read().unwrap();
    let state_root = checksum_to_hex(&Merkleizer::compute_root(&root));
    Json(json!({
        "node": "muanode",
        "mode": state.mode,
        "producer": state.producer,
        "blockNum": block_num,
        "stateRoot": state_root,
        "canonicalServices": CANONICAL_SERVICE_SLUGS,
    }))
}

async fn proof_handler(
    State(state): State<Arc<NodeState>>,
    Query(q): Query<ProofQuery>,
) -> Result<String, StatusCode> {
    let lane = if q.exit_critical {
        PinLane::ExitCritical
    } else {
        PinLane::Standard
    };
    let proof = state
        .prove_key(q.key.as_bytes(), lane)
        .ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
    Ok(anchored_proof_to_json(&proof))
}

fn json_scalar_key(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        _ => v.to_string(),
    }
}

fn find_eq_literal_for_col(expr: &SqlExpr, col_name: &str) -> Option<String> {
    match expr {
        SqlExpr::And(l, r) => {
            find_eq_literal_for_col(l, col_name).or_else(|| find_eq_literal_for_col(r, col_name))
        }
        SqlExpr::Comparison {
            column,
            op: SqlCompareOp::Eq,
            rhs,
        } if column.column == col_name => match rhs {
            SqlLiteral::Str(s) => Some(s.clone()),
            SqlLiteral::Int(i) => Some(i.to_string()),
            SqlLiteral::Bool(b) => Some(b.to_string()),
            SqlLiteral::Hex(h) => Some(h.clone()),
            _ => None,
        },
        _ => None,
    }
}

async fn live_sql_handler(
    State(state): State<Arc<NodeState>>,
    Json(req): Json<LiveSqlRequest>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let schemas = state.schemas.read().unwrap();
    let schema = schemas
        .get(&req.service)
        .ok_or_else(|| (StatusCode::NOT_FOUND, format!("Unknown service '{}'", req.service)))?;
    let query = parse_live_sql(&req.sql).map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))?;
    let caller = req.caller.as_deref().unwrap_or("anonymous");
    authorize_live_sql(schema, &query, caller)
        .map_err(|e| (StatusCode::FORBIDDEN, e.to_string()))?;

    let mut service_tables: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    let mut used_cow_art_index = false;

    if let (SqlSource::Table { name, .. }, Some(idx_name), Some(expr)) = (
        &query.source,
        select_best_index(schema, &query),
        query.where_expr.as_ref(),
    ) {
        if !idx_name.starts_with("pk:") && query.joins.is_empty() {
            if let Some(idx_abi) = schema
                .table(name)
                .and_then(|t| t.indexes.iter().find(|i| i.name == idx_name))
            {
                if let Some(first_field) = idx_abi.fields.first() {
                    if let Some(lit_val) = find_eq_literal_for_col(expr, first_field) {
                        let indexed_rows = state
                            .scan_indexed_rows(&req.service, name, &idx_name, &lit_val)
                            .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
                        if !indexed_rows.is_empty() {
                            service_tables.insert(name.clone(), indexed_rows);
                            used_cow_art_index = true;
                        }
                    }
                }
            }
        }
    }

    if !used_cow_art_index {
        let rows_map = state.table_rows.read().unwrap();
        let prefix = format!("{}.", req.service);
        for (k, v) in rows_map.iter() {
            if let Some(table_name) = k.strip_prefix(&prefix) {
                if v.len() > MAX_SCAN_ROWS {
                    return Err((
                        StatusCode::BAD_REQUEST,
                        format!(
                            "Full table scan on '{table_name}' ({} rows) exceeds MAX_SCAN_ROWS ({MAX_SCAN_ROWS}); add an indexed WHERE predicate",
                            v.len()
                        ),
                    ));
                }
                service_tables.insert(table_name.to_string(), v.clone());
            }
        }
    }

    let page = execute_live_sql_paged(&query, &service_tables, Some(schema))
        .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))?;
    Ok(Json(json!({
        "rows": page.rows,
        "hasMore": page.has_more,
        "nextOffset": page.next_offset,
        "totalMatched": page.total_matched,
        "indexUsed": page.index_used,
        "cowArtIndexScan": used_cow_art_index,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionActionAuthRequest {
    session_id_hex: String,
    service: String,
    method: String,
    #[serde(default)]
    has_financial_flows: bool,
    now_sec: u64,
}

async fn session_action_auth_handler(
    State(state): State<Arc<NodeState>>,
    Json(req): Json<SessionActionAuthRequest>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let actions_used = state
        .authorize_action_with_session(
            &req.session_id_hex,
            &req.service,
            &req.method,
            req.has_financial_flows,
            req.now_sec,
        )
        .map_err(|e| (StatusCode::FORBIDDEN, format!("STEP_UP_REQUIRED: {e}")))?;
    Ok(Json(json!({
        "authorized": true,
        "actionsUsed": actions_used,
    })))
}

#[derive(Deserialize)]
struct DiffStreamQuery {
    #[serde(rename = "lastEventId")]
    last_event_id: Option<u32>,
}

async fn diff_sse_handler(
    State(state): State<Arc<NodeState>>,
    headers: HeaderMap,
    Query(q): Query<DiffStreamQuery>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let header_id = headers
        .get("last-event-id")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u32>().ok());
    let mut cursor = q.last_event_id.or(header_id).unwrap_or(0);
    // Subscribe BEFORE snapshotting history so no commits are missed between replay and live tail
    let mut rx = state.diff_bus.subscribe();
    let backlog = state.replay_diffs_after(cursor);

    let stream = async_stream::stream! {
        for (blk, payload) in backlog {
            cursor = blk;
            yield Ok(Event::default().event("diff_proof").id(blk.to_string()).data(payload));
        }
        loop {
            match rx.recv().await {
                Ok((blk, payload)) => {
                    if blk <= cursor {
                        continue;
                    }
                    cursor = blk;
                    yield Ok(Event::default().event("diff_proof").id(blk.to_string()).data(payload));
                }
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    yield Ok(Event::default().event("resync_required").data("{}"));
                }
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    };

    Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("keepalive"),
    )
}

#[derive(Deserialize)]
struct ExecWasmRequest {
    wasm_hex: String,
    entrypoint: String,
    arg0: i32,
    arg1: i32,
    fuel_limit: u64,
    #[serde(default)]
    verify_oracle: bool,
}

async fn exec_wasm_handler(
    State(state): State<Arc<NodeState>>,
    Json(req): Json<ExecWasmRequest>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let wasm = from_hex(&req.wasm_hex).map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    let pre = Merkleizer::compute_root(&state.root.read().unwrap());
    let tx_root = verivm::sha256_bytes(&wasm);
    let trace = if req.verify_oracle {
        #[cfg(feature = "oracle")]
        {
            state.vm.execute_and_verify_oracle(
                &wasm,
                &req.entrypoint,
                req.arg0,
                req.arg1,
                req.fuel_limit,
                pre,
                tx_root,
                pre,
            )
        }
        #[cfg(not(feature = "oracle"))]
        {
            return Err((
                StatusCode::BAD_REQUEST,
                "verify_oracle requires building muanode with --features oracle".to_string(),
            ));
        }
    } else {
        state.vm.execute_i32_pair(
            verivm::BackendKind::Wasmtime,
            &wasm,
            &req.entrypoint,
            req.arg0,
            req.arg1,
            req.fuel_limit,
            pre,
            tx_root,
            pre,
        )
    }
    .map_err(|e| (StatusCode::BAD_REQUEST, format!("{e:?}")))?;
    Ok(Json(json!({
        "version": trace.version,
        "resultI32": trace.result_i32,
        "fuelUsed": trace.fuel_used,
        "dynamicFuelUsed": trace.dynamic_fuel_used,
        "traceCommitment": to_hex(&trace.trace_commitment),
        "oracleVerified": req.verify_oracle,
    })))
}

async fn checkpoints_handler(State(state): State<Arc<NodeState>>) -> Json<Value> {
    Json(json!({
        "policy": state.checkpoint_policy,
        "checkpoints": state.checkpoints(),
    }))
}

pub fn build_router(state: Arc<NodeState>) -> Router {
    Router::new()
        .route("/native/status", get(status_handler))
        .route("/native/proof/state", get(proof_handler))
        .route("/native/events/diff", get(diff_sse_handler))
        .route("/native/checkpoints", get(checkpoints_handler))
        .route("/native/sql", post(live_sql_handler))
        .route("/native/action/authorize", post(session_action_auth_handler))
        .route("/native/exec", post(exec_wasm_handler))
        .route("/native/veripack/rpc", post(veripack_transport::veripack_rpc_handler))
        .route("/native/veripack/events", get(veripack_transport::veripack_diff_sse_handler))
        .with_state(state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use muabase_core::{FieldAbi, ScalarType, TableAbi, TableVisibility, SERVICE_ABI_VERSION};

    #[test]
    fn dev_anchored_witnessed_and_federated_modes_enforce_proofs_and_anti_theater_quorum() {
        let node = NodeState::new(NodeMode::Anchored, "mua-prod-1", None).unwrap();
        let mut rx = node.diff_bus.subscribe();

        let diff = node
            .commit_kv(b"custody/solvency", br#"{"status":"SOLVENT"}"#)
            .unwrap();
        assert_eq!(diff.anchor.block_num, 1);
        let (blk_id, broadcast_json) = rx.try_recv().unwrap();
        assert_eq!(blk_id, 1);
        assert!(broadcast_json.contains("veritrie.diff_proof.v1"));
        assert_eq!(node.replay_diffs_after(0).len(), 1);
        assert_eq!(node.replay_diffs_after(1).len(), 0);

        let proof = node
            .prove_key(b"custody/solvency", PinLane::ExitCritical)
            .unwrap();
        assert!(proof.proof.is_inclusion);
        assert_eq!(proof.anchor.state_root, diff.anchor.state_root);

        // Witnessed mode initializes cleanly and enforces hybrid/self-hosted hosting
        let witnessed_node = NodeState::new(NodeMode::Witnessed, "mua-wit-1", None).unwrap();
        assert_eq!(witnessed_node.mode, NodeMode::Witnessed);
        assert!(validate_mode_and_hosting(NodeMode::Witnessed, HostingTopology::Hybrid).is_ok());
        assert!(validate_mode_and_hosting(NodeMode::Witnessed, HostingTopology::Managed).is_err());
        assert!(validate_mode_and_hosting(NodeMode::Federated, HostingTopology::Managed).is_err());
        assert!(validate_mode_and_hosting(NodeMode::Federated, HostingTopology::Hybrid).is_ok());
        assert!(validate_mode_and_hosting(NodeMode::Anchored, HostingTopology::Managed).is_ok());
        assert!(validate_mode_and_hosting(NodeMode::Dev, HostingTopology::SelfHosted).is_ok());
        assert!(validate_mode_and_hosting(NodeMode::Dev, HostingTopology::Managed).is_err());

        // Single-org federated set rejected by anti-theater guard
        let bad_fed = Arc::new(QuorumBftEngine {
            validators: vec![
                ValidatorSeat { id: "v1".into(), org: "same".into(), provider: "aws".into(), public_key_hex: String::new() },
                ValidatorSeat { id: "v2".into(), org: "same".into(), provider: "aws".into(), public_key_hex: String::new() },
                ValidatorSeat { id: "v3".into(), org: "same".into(), provider: "aws".into(), public_key_hex: String::new() },
                ValidatorSeat { id: "v4".into(), org: "same".into(), provider: "aws".into(), public_key_hex: String::new() },
            ],
        });
        assert!(NodeState::new(NodeMode::Federated, "v1", Some(bad_fed)).is_err());

        // Multi-org, multi-provider 3f+1 federated set accepted (< 2f+1 per provider)
        let good_fed: Arc<dyn ConsensusEngine> = Arc::new(QuorumBftEngine {
            validators: vec![
                ValidatorSeat { id: "v1".into(), org: "org-a".into(), provider: "hetzner".into(), public_key_hex: String::new() },
                ValidatorSeat { id: "v2".into(), org: "org-b".into(), provider: "ovh".into(), public_key_hex: String::new() },
                ValidatorSeat { id: "v3".into(), org: "org-c".into(), provider: "baremetal".into(), public_key_hex: String::new() },
                ValidatorSeat { id: "v4".into(), org: "org-d".into(), provider: "hetzner".into(), public_key_hex: String::new() },
            ],
        });
        let fed_node = NodeState::new(NodeMode::Federated, "v1", Some(Arc::clone(&good_fed))).unwrap();
        let d = fed_node.commit_kv(b"waqf/corpus", b"1000000").unwrap();
        assert_eq!(d.anchor.header_signature.len(), 128); // 64-byte Ed25519 hex signature

        // Automated L1/L2 checkpoint anchor sealed on federated commit
        let cps = fed_node.checkpoints();
        assert_eq!(cps.len(), 1);
        assert_eq!(cps[0].block_num, 1);
        assert_eq!(cps[0].bitcoin_op_return_bytes, 56);
        federated::verify_checkpoint_anchor_bundle(&cps[0]).unwrap();

        // Verify real Ed25519 header_signature cryptographically
        use ed25519_dalek::{Signature, Verifier};
        let sig_bytes = from_hex(&d.anchor.header_signature).unwrap();
        let sig = Signature::from_slice(&sig_bytes).unwrap();
        let payload = format!(
            "muabase.header.v1:{}:{}:{}:{}",
            d.anchor.block_num,
            d.anchor.block_id,
            d.anchor.producer,
            checksum_to_hex(&d.anchor.state_root),
        );
        assert!(fed_node.verifying_key().verify(payload.as_bytes(), &sig).is_ok());

        // Verify on-disk DWAL persistence, NodeMode fsync wiring, DAX compaction, and crash recovery
        let dir = std::env::temp_dir().join(format!("muanode_dwal_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let expected_root = {
            let persistent = NodeState::open_with_dwal(&dir, NodeMode::Anchored, "p1", None).unwrap();
            let r1 = persistent.commit_kv(b"custody/reserve", b"500000").unwrap().anchor.state_root;
            // Anchored mode coalesces fsyncs every 64 commits
            assert_eq!(persistent.dwal_stats().unwrap().fsync_count, 0);
            persistent.flush_dwal().unwrap();
            assert_eq!(persistent.dwal_stats().unwrap().fsync_count, 1);
            r1
        };
        let reopened = NodeState::open_with_dwal(&dir, NodeMode::Anchored, "p1", None).unwrap();
        assert_eq!(*reopened.block_num.read().unwrap(), 1);
        assert_eq!(Merkleizer::compute_root(&reopened.root.read().unwrap()), expected_root);

        // Compact live state to DAX extent, add one more DWAL write, and recover both
        let hdr = reopened.compact_to_dax().unwrap();
        assert_eq!(hdr.entry_count, 1);
        assert_eq!(hdr.state_root, expected_root);
        let root_after_dax = reopened
            .commit_kv(b"custody/pool", b"750000")
            .unwrap()
            .anchor
            .state_root;
        drop(reopened);

        let recovered_dax = NodeState::open_with_dwal(&dir, NodeMode::Anchored, "p1", None).unwrap();
        assert_eq!(*recovered_dax.block_num.read().unwrap(), 2);
        assert_eq!(
            Merkleizer::compute_root(&recovered_dax.root.read().unwrap()),
            root_after_dax
        );
        let _ = std::fs::remove_dir_all(&dir);

        // Federated mode enforces strict per-commit fdatasync
        let fed_dir =
            std::env::temp_dir().join(format!("muanode_fed_dwal_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&fed_dir);
        let fed_dwal = NodeState::open_with_dwal(&fed_dir, NodeMode::Federated, "v1", Some(good_fed))
            .unwrap();
        fed_dwal.commit_kv(b"waqf/k1", b"100").unwrap();
        assert_eq!(fed_dwal.dwal_stats().unwrap().fsync_count, 1);
        fed_dwal.commit_kv(b"waqf/k2", b"200").unwrap();
        assert_eq!(fed_dwal.dwal_stats().unwrap().fsync_count, 2);
        drop(fed_dwal);
        let _ = std::fs::remove_dir_all(&fed_dir);
    }

    #[test]
    fn live_sql_enforces_private_by_default_table_access_gate() {
        let schema = ServiceAbiSchema {
            version: SERVICE_ABI_VERSION.into(),
            service: "custody".into(),
            tables: vec![
                TableAbi {
                    name: "compartments".into(),
                    visibility: TableVisibility::Public,
                    primary_key: "id".into(),
                    fields: vec![FieldAbi {
                        name: "id".into(),
                        ty: ScalarType::U64,
                        optional: false,
                    }],
                    indexes: vec![],
                },
                TableAbi {
                    name: "private_keys".into(),
                    visibility: TableVisibility::Private,
                    primary_key: "id".into(),
                    fields: vec![FieldAbi {
                        name: "id".into(),
                        ty: ScalarType::U64,
                        optional: false,
                    }],
                    indexes: vec![],
                },
            ],
            views: vec![],
            actions: vec![],
        };
        let pub_q = parse_live_sql("SELECT id FROM compartments").unwrap();
        assert!(authorize_live_sql(&schema, &pub_q, "alice").is_ok());

        let priv_q = parse_live_sql("SELECT id FROM private_keys").unwrap();
        assert!(authorize_live_sql(&schema, &priv_q, "alice").is_err());
    }

    #[test]
    fn muanode_enforces_session_key_admission_and_cow_art_secondary_index_scan() {
        use muabase_core::{
            register_session_key_grant, ActionAbi, IndexAbi, SessionOriginKind, P256_SPKI_DER_LEN,
            P256_SPKI_PREFIX,
        };

        let node = NodeState::new(NodeMode::Dev, "local-1", None).unwrap();
        let schema = ServiceAbiSchema {
            version: SERVICE_ABI_VERSION.into(),
            service: "notes-app".into(),
            tables: vec![TableAbi {
                name: "notes".into(),
                visibility: TableVisibility::Public,
                primary_key: "id".into(),
                fields: vec![
                    FieldAbi { name: "id".into(), ty: ScalarType::U64, optional: false },
                    FieldAbi { name: "status".into(), ty: ScalarType::String, optional: false },
                ],
                indexes: vec![IndexAbi {
                    name: "idx_status".into(),
                    fields: vec!["status".into()],
                    unique: false,
                }],
            }],
            views: vec![],
            actions: vec![
                ActionAbi {
                    name: "saveDraft".into(),
                    params: vec![],
                    returns: None,
                    requires_intent_preview: false,
                },
                ActionAbi {
                    name: "deleteWorkspace".into(),
                    params: vec![],
                    returns: None,
                    requires_intent_preview: true,
                },
            ],
        };
        node.schemas.write().unwrap().insert("notes-app".into(), schema);

        // Commit indexed rows into CowArt and verify secondary-index prefix scan
        node.commit_indexed_row("notes-app", "notes", json!({"id": 1, "status": "DRAFT"}))
            .unwrap();
        node.commit_indexed_row("notes-app", "notes", json!({"id": 2, "status": "PUBLISHED"}))
            .unwrap();
        node.commit_indexed_row("notes-app", "notes", json!({"id": 3, "status": "DRAFT"}))
            .unwrap();
        let drafts = node
            .scan_indexed_rows("notes-app", "notes", "idx_status", "DRAFT")
            .unwrap();
        assert_eq!(drafts.len(), 2);

        // Register ephemeral session key and verify admission gate
        let mut spki = Vec::with_capacity(P256_SPKI_DER_LEN);
        spki.extend_from_slice(&P256_SPKI_PREFIX);
        spki.push(0x04);
        spki.extend_from_slice(&[0x22; 64]);
        let grant = register_session_key_grant(
            "alice",
            [0x55; 32],
            spki,
            SessionOriginKind::MagicLinkBridge,
            vec!["notes-app".into()],
            vec![],
            1_000,
            4_600,
            5,
        )
        .unwrap();
        let sid = node.register_session_grant(grant).unwrap();

        // Low-stakes action passes
        assert_eq!(
            node.authorize_action_with_session(&sid, "notes-app", "saveDraft", false, 2_000)
                .unwrap(),
            1
        );
        // Action with requires_intent_preview == true is blocked at node boundary
        assert!(node
            .authorize_action_with_session(&sid, "notes-app", "deleteWorkspace", false, 2_000)
            .is_err());
        // Unknown action defaults to fail-closed (requires_intent_preview == true)
        assert!(node
            .authorize_action_with_session(&sid, "notes-app", "unknownAction", false, 2_000)
            .is_err());
        // Consequential canonical service is always blocked
        assert!(node
            .authorize_action_with_session(&sid, "custody", "withdraw", false, 2_000)
            .is_err());
    }
}
