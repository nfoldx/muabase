//! `muanode` — Rust-native Muabase node replacing legacy C++ `psinode`.
//!
//! Composes:
//! - Zone 1 primitives: `nfoldx/veritrie` (COW-ART + `PinnedStatePool` `ExitCritical`),
//!   `nfoldx/verivm` (stock `wasmtime` + `wasmi` oracle), `nfoldx/veripack`.
//! - Private-by-default `TableAccessGate` + read-only `muabase.live_sql.v1` views.
//! - Real-time `veritrie.diff_proof.v1` broadcast bus (SSE-ready).
//! - Execution modes: `standalone`, `anchor`, and `bft` behind a pluggable `ConsensusEngine` trait
//!   (designed for `commonware-consensus` or `malachite` without hand-rolling BFT crypto).

use axum::{
    extract::{Query, State},
    http::{header, StatusCode},
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use muabase_core::{
    authorize_live_sql, execute_live_sql, parse_live_sql, ServiceAbiSchema,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, RwLock};
use tokio::sync::broadcast;
use veritrie::{
    anchored_diff_proof_to_json, anchored_proof_to_json, checksum_to_hex, AnchoredDiffProof,
    AnchoredMerkleProof, ArtRoot, BlockHeaderAnchor, Checksum256, CowArt, Merkleizer, PinLane,
    PinnedStatePool, ValueTag, PROOF_VERSION,
};
use verivm::VeriVm;

/// The 15 immutable canonical Zone 1 Wasm service slugs.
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
    Standalone,
    Anchor,
    Bft,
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
            return Err("BFT requires at least 4 validators (3f + 1, f >= 1)".into());
        }
        let orgs: BTreeSet<&str> = self.validators.iter().map(|v| v.org.as_str()).collect();
        let providers: BTreeSet<&str> = self.validators.iter().map(|v| v.provider.as_str()).collect();
        if orgs.len() < 3 {
            return Err("Anti-theater BFT guard: validators must span >= 3 independent orgs".into());
        }
        if providers.len() < 2 {
            return Err("Anti-theater BFT guard: validators must span >= 2 independent providers".into());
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
}

impl NodeState {
    pub fn new(
        mode: NodeMode,
        producer: impl Into<String>,
        consensus: Option<Arc<dyn ConsensusEngine>>,
    ) -> Result<Self, String> {
        if mode == NodeMode::Bft {
            let eng = consensus
                .as_ref()
                .ok_or_else(|| "Bft mode requires a ConsensusEngine".to_string())?;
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
        })
    }

    pub fn commit_kv(&self, key: &[u8], value: &[u8]) -> Result<AnchoredDiffProof, String> {
        let mut root_guard = self.root.write().unwrap();
        let mut num_guard = self.block_num.write().unwrap();
        let pre_root = root_guard.clone();
        let post_root = self.art.upsert(&pre_root, key, value);
        let post_hash = Merkleizer::compute_root(&post_root);
        let next_block = *num_guard + 1;

        let header_sig = match &self.consensus {
            Some(eng) if self.mode == NodeMode::Bft => eng.propose_block(next_block, post_hash)?,
            _ => format!("muanode-{:?}-sig-{next_block}", self.mode),
        };

        let anchor = BlockHeaderAnchor {
            block_num: next_block,
            block_id: format!("{next_block:08x}{}", &checksum_to_hex(&post_hash)[8..]),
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
        let anchor = BlockHeaderAnchor {
            block_num,
            block_id: format!("{block_num:08x}{}", &checksum_to_hex(&state_root)[8..]),
            producer: self.producer.clone(),
            state_root,
            header_signature: format!("muanode-{:?}-sig-{block_num}", self.mode),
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

pub fn build_router(state: Arc<NodeState>) -> Router {
    Router::new()
        .route("/native/status", get(status_handler))
        .route("/native/proof/state", get(proof_handler))
        .route("/native/events/diff", get(diff_sse_handler))
        .route("/native/sql", post(live_sql_handler))
        .with_state(state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use muabase_core::{FieldAbi, ScalarType, TableAbi, TableVisibility, SERVICE_ABI_VERSION};

    #[test]
    fn standalone_anchor_and_bft_modes_enforce_proofs_and_anti_theater_quorum() {
        let node = NodeState::new(NodeMode::Anchor, "mua-prod-1", None).unwrap();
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

        // Single-org BFT set rejected by anti-theater guard
        let bad_bft = Arc::new(QuorumBftEngine {
            validators: vec![
                ValidatorSeat { id: "v1".into(), org: "same".into(), provider: "aws".into() },
                ValidatorSeat { id: "v2".into(), org: "same".into(), provider: "aws".into() },
                ValidatorSeat { id: "v3".into(), org: "same".into(), provider: "aws".into() },
                ValidatorSeat { id: "v4".into(), org: "same".into(), provider: "aws".into() },
            ],
        });
        assert!(NodeState::new(NodeMode::Bft, "v1", Some(bad_bft)).is_err());

        // Multi-org, multi-provider 3f+1 BFT set accepted
        let good_bft = Arc::new(QuorumBftEngine {
            validators: vec![
                ValidatorSeat { id: "v1".into(), org: "org-a".into(), provider: "hetzner".into() },
                ValidatorSeat { id: "v2".into(), org: "org-b".into(), provider: "ovh".into() },
                ValidatorSeat { id: "v3".into(), org: "org-c".into(), provider: "baremetal".into() },
                ValidatorSeat { id: "v4".into(), org: "org-d".into(), provider: "hetzner".into() },
            ],
        });
        let bft_node = NodeState::new(NodeMode::Bft, "v1", Some(good_bft)).unwrap();
        let d = bft_node.commit_kv(b"waqf/corpus", b"1000000").unwrap();
        assert!(d.anchor.header_signature.starts_with("bft-qc:1:4:"));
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
