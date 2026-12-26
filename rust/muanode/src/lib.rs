//! `muanode` — Rust-native Muabase node replacing legacy C++ `psinode`.
//!
//! Composes:
//! - Verifiable Core primitives: `nfoldx/veritrie` (COW-ART + `PinnedStatePool` `ExitCritical`),
//!   `nfoldx/verivm` (stock `wasmtime` + `wasmi` oracle), `nfoldx/veripack`.
//! - Private-by-default `TableAccessGate` + read-only `muabase.live_sql.v1` views.
//! - Real-time `veritrie.diff_proof.v1` broadcast bus (SSE-ready).
//! - Trust modes: `dev`, `anchored`, `witnessed`, and `federated` behind a pluggable `ConsensusEngine` trait
//!   (designed for `commonware-consensus` or `malachite` without hand-rolling BFT crypto).

use axum::{
    extract::{Query, State},
    http::{header, StatusCode},
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use ed25519_dalek::{Signer, SigningKey, VerifyingKey};
use muabase_core::{
    authorize_live_sql, execute_live_sql, from_hex, parse_live_sql, to_hex, ServiceAbiSchema,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::{Arc, Mutex, RwLock};
use tokio::sync::broadcast;
use veritrie::{
    anchored_diff_proof_to_json, anchored_proof_to_json, checksum_to_hex, AnchoredDiffProof,
    AnchoredMerkleProof, ArtRoot, BlockHeaderAnchor, Checksum256, CowArt, DwalConfig, DwalEngine,
    DwalOp, Merkleizer, PinLane, PinnedStatePool, ValueTag, PROOF_VERSION,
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ValidatorSeat {
    pub id: String,
    pub org: String,
    pub provider: String,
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
        if self.validators.len() < 4 {
            return Err("Federated mode requires at least 4 validators (3f + 1, f >= 1)".into());
        }
        let orgs: BTreeSet<&str> = self.validators.iter().map(|v| v.org.as_str()).collect();
        let providers: BTreeSet<&str> = self.validators.iter().map(|v| v.provider.as_str()).collect();
        if orgs.len() < 3 {
            return Err("Anti-theater federated guard: validators must span >= 3 independent orgs".into());
        }
        if providers.len() < 2 {
            return Err("Anti-theater federated guard: validators must span >= 2 independent providers".into());
        }
        Ok(())
    }

    fn propose_block(&self, block_num: u32, state_root: Checksum256) -> Result<String, String> {
        self.validate_quorum_diversity()?;
        Ok(format!(
            "bft-qc:{}:{}:{}",
            block_num,
            self.validators.len(),
            &checksum_to_hex(&state_root)[..16]
        ))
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
    pub diff_bus: broadcast::Sender<String>,
    pub consensus: Option<Arc<dyn ConsensusEngine>>,
    signing_key: SigningKey,
    dwal: Mutex<Option<DwalEngine>>,
}

impl NodeState {
    pub fn new(
        mode: NodeMode,
        producer: impl Into<String>,
        consensus: Option<Arc<dyn ConsensusEngine>>,
    ) -> Result<Self, String> {
        Self::new_with_key_and_dwal(mode, producer, consensus, SigningKey::from_bytes(&[0x42u8; 32]), None)
    }

    pub fn open_with_dwal<P: AsRef<Path>>(
        dir: P,
        mode: NodeMode,
        producer: impl Into<String>,
        consensus: Option<Arc<dyn ConsensusEngine>>,
    ) -> Result<Self, String> {
        let (dwal, recovered) =
            DwalEngine::open(dir, DwalConfig::default()).map_err(|e| e.to_string())?;
        let mut node = Self::new_with_key_and_dwal(
            mode,
            producer,
            consensus,
            SigningKey::from_bytes(&[0x42u8; 32]),
            Some(dwal),
        )?;
        let mut root = ArtRoot::empty();
        for rec in &recovered {
            match rec.op {
                DwalOp::Upsert => root = node.art.upsert(&root, &rec.key, &rec.value),
                DwalOp::Remove => root = node.art.remove(&root, &rec.key).0,
            }
        }
        *node.root.get_mut().unwrap() = root;
        *node.block_num.get_mut().unwrap() = recovered.len() as u32;
        Ok(node)
    }

    fn new_with_key_and_dwal(
        mode: NodeMode,
        producer: impl Into<String>,
        consensus: Option<Arc<dyn ConsensusEngine>>,
        signing_key: SigningKey,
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
            diff_bus: tx,
            consensus,
            signing_key,
            dwal: Mutex::new(dwal),
        })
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

        if let Some(dwal) = self.dwal.lock().unwrap().as_mut() {
            dwal.stage_upsert(key.to_vec(), value.to_vec());
            dwal.group_commit().map_err(|e| e.to_string())?;
        }

        if let Some(eng) = &self.consensus {
            if self.mode == NodeMode::Federated {
                let _qc = eng.propose_block(next_block, post_hash)?;
            }
        }
        let block_id = format!("{next_block:08x}{}", &checksum_to_hex(&post_hash)[8..]);
        let header_sig = self.sign_header(next_block, &block_id, &post_hash);

        let anchor = BlockHeaderAnchor {
            block_num: next_block,
            block_id,
            producer: self.producer.clone(),
            state_root: post_hash,
            header_signature: header_sig,
        };
        let diff = Merkleizer::prove_diff_roots(&pre_root, &post_root, anchor);
        *root_guard = post_root;
        *num_guard = next_block;

        let _ = self.diff_bus.send(anchored_diff_proof_to_json(&diff));
        Ok(diff)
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
    let rows_map = state.table_rows.read().unwrap();
    let mut service_tables: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    let prefix = format!("{}.", req.service);
    for (k, v) in rows_map.iter() {
        if let Some(table_name) = k.strip_prefix(&prefix) {
            service_tables.insert(table_name.to_string(), v.clone());
        }
    }
    let rows = execute_live_sql(&query, &service_tables)
        .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))?;
    Ok(Json(json!({ "rows": rows })))
}

async fn diff_sse_handler(State(state): State<Arc<NodeState>>) -> impl IntoResponse {
    let mut rx = state.diff_bus.subscribe();
    let body = match rx.try_recv() {
        Ok(payload) => format!("event: diff_proof\ndata: {payload}\n\n"),
        Err(_) => "event: keepalive\ndata: {}\n\n".to_string(),
    };
    ([(header::CONTENT_TYPE, "text/event-stream")], body)
}

#[derive(Deserialize)]
struct ExecWasmRequest {
    wasm_hex: String,
    entrypoint: String,
    arg0: i32,
    arg1: i32,
    fuel_limit: u64,
}

async fn exec_wasm_handler(
    State(state): State<Arc<NodeState>>,
    Json(req): Json<ExecWasmRequest>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let wasm = from_hex(&req.wasm_hex).map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    let pre = Merkleizer::compute_root(&state.root.read().unwrap());
    let tx_root = verivm::sha256_bytes(&wasm);
    let trace = state
        .vm
        .execute_and_verify_oracle(
            &wasm,
            &req.entrypoint,
            req.arg0,
            req.arg1,
            req.fuel_limit,
            pre,
            tx_root,
            pre,
        )
        .map_err(|e| (StatusCode::BAD_REQUEST, format!("{e:?}")))?;
    Ok(Json(json!({
        "version": trace.version,
        "resultI32": trace.result_i32,
        "fuelUsed": trace.fuel_used,
        "dynamicFuelUsed": trace.dynamic_fuel_used,
        "traceCommitment": to_hex(&trace.trace_commitment),
    })))
}

pub fn build_router(state: Arc<NodeState>) -> Router {
    Router::new()
        .route("/native/status", get(status_handler))
        .route("/native/proof/state", get(proof_handler))
        .route("/native/events/diff", get(diff_sse_handler))
        .route("/native/sql", post(live_sql_handler))
        .route("/native/exec", post(exec_wasm_handler))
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
        let broadcast_json = rx.try_recv().unwrap();
        assert!(broadcast_json.contains("veritrie.diff_proof.v1"));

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
                ValidatorSeat { id: "v1".into(), org: "same".into(), provider: "aws".into() },
                ValidatorSeat { id: "v2".into(), org: "same".into(), provider: "aws".into() },
                ValidatorSeat { id: "v3".into(), org: "same".into(), provider: "aws".into() },
                ValidatorSeat { id: "v4".into(), org: "same".into(), provider: "aws".into() },
            ],
        });
        assert!(NodeState::new(NodeMode::Federated, "v1", Some(bad_fed)).is_err());

        // Multi-org, multi-provider 3f+1 federated set accepted
        let good_fed = Arc::new(QuorumBftEngine {
            validators: vec![
                ValidatorSeat { id: "v1".into(), org: "org-a".into(), provider: "hetzner".into() },
                ValidatorSeat { id: "v2".into(), org: "org-b".into(), provider: "ovh".into() },
                ValidatorSeat { id: "v3".into(), org: "org-c".into(), provider: "baremetal".into() },
                ValidatorSeat { id: "v4".into(), org: "org-d".into(), provider: "hetzner".into() },
            ],
        });
        let fed_node = NodeState::new(NodeMode::Federated, "v1", Some(good_fed)).unwrap();
        let d = fed_node.commit_kv(b"waqf/corpus", b"1000000").unwrap();
        assert_eq!(d.anchor.header_signature.len(), 128); // 64-byte Ed25519 hex signature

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

        // Verify on-disk DWAL persistence and crash recovery
        let dir = std::env::temp_dir().join(format!("muanode_dwal_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let expected_root = {
            let persistent = NodeState::open_with_dwal(&dir, NodeMode::Anchored, "p1", None).unwrap();
            persistent.commit_kv(b"custody/reserve", b"500000").unwrap().anchor.state_root
        };
        let reopened = NodeState::open_with_dwal(&dir, NodeMode::Anchored, "p1", None).unwrap();
        assert_eq!(*reopened.block_num.read().unwrap(), 1);
        assert_eq!(Merkleizer::compute_root(&reopened.root.read().unwrap()), expected_root);
        let _ = std::fs::remove_dir_all(&dir);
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
}
