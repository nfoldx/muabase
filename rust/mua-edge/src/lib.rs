//! `mua-edge` — Outer-tier off-chain async edge for Muabase.
//!
//! Strictly outside deterministic Wasm (`verivm`) and consensus (`muanode`):
//! 1. **Commit-verified webhooks**: gates outbound webhook delivery on verified
//!    `veritrie.diff_proof.v1` transitions via `mua-replica::ReplicaIngestor`.
//! 2. **Cron & transactional email**: off-chain scheduled job triggers and zero-PII
//!    email dispatch envelopes.
//! 3. **Zero-dep S3/R2 SigV4 presigner**: binds `x-amz-checksum-sha256` and
//!    content-addressed `blobs/<sha256>` keys without exposing bucket secrets to browsers.
//! 4. **Isolated ephemeral Realtime Presence & Broadcast**: bounded in-memory rooms
//!    explicitly tagged `trustTier = "OPAQUE"` (`ephemeral: true, verifiable: false`)
//!    with zero contention on `CowArt`, `DwalEngine`, or `PinnedStatePool`.

use axum::{
    extract::{Query, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use mua_replica::{ReplicaError, ReplicaIngestor};
use muabase_core::{sha256_bytes, to_hex};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use tokio::sync::broadcast;
use veritrie::{checksum_to_hex, AnchoredDiffProof, ArtRoot, DiffOp};

/// Pure-Rust RFC 2104 HMAC-SHA256 using `muabase_core::sha256_bytes` (zero extra deps).
pub fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    const BLOCK_LEN: usize = 64;
    let mut k_block = [0u8; BLOCK_LEN];
    if key.len() > BLOCK_LEN {
        let h = sha256_bytes(key);
        k_block[..32].copy_from_slice(&h);
    } else {
        k_block[..key.len()].copy_from_slice(key);
    }

    let mut ipad = [0x36u8; BLOCK_LEN];
    let mut opad = [0x5cu8; BLOCK_LEN];
    for i in 0..BLOCK_LEN {
        ipad[i] ^= k_block[i];
        opad[i] ^= k_block[i];
    }

    let mut inner = Vec::with_capacity(BLOCK_LEN + msg.len());
    inner.extend_from_slice(&ipad);
    inner.extend_from_slice(msg);
    let inner_hash = sha256_bytes(&inner);

    let mut outer = Vec::with_capacity(BLOCK_LEN + 32);
    outer.extend_from_slice(&opad);
    outer.extend_from_slice(&inner_hash);
    sha256_bytes(&outer)
}

// ---------------------------------------------------------------------------
// 1. Commit-Verified Webhooks (Auditable Edge)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebhookSubscription {
    pub id: String,
    pub key_prefix: String,
    pub target_url: String,
    pub signing_secret: String,
    #[serde(default = "default_max_retries")]
    pub max_retries: u32,
}

fn default_max_retries() -> u32 {
    5
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebhookDelivery {
    pub idempotency_key: String,
    pub subscription_id: String,
    pub block_num: u32,
    pub state_root_hex: String,
    pub op: String,
    pub key_utf8: String,
    pub target_url: String,
    pub payload_json: String,
    pub hmac_sha256_hex: String,
    pub trust_tier: String,
}

/// Verifies `veritrie.diff_proof.v1` transitions before emitting idempotent, signed webhook deliveries.
/// Supports an optional on-disk JSONL delivery log so idempotency survives process restarts.
pub struct WebhookEngine {
    ingestor: ReplicaIngestor,
    subscriptions: Vec<WebhookSubscription>,
    delivered_keys: BTreeSet<String>,
    delivery_log_path: Option<PathBuf>,
}

impl WebhookEngine {
    pub fn from_snapshot(root: ArtRoot, block_num: u32) -> Self {
        Self {
            ingestor: ReplicaIngestor::from_snapshot(root, block_num),
            subscriptions: Vec::new(),
            delivered_keys: BTreeSet::new(),
            delivery_log_path: None,
        }
    }

    /// Attaches an append-only JSONL delivery log and reloads previously delivered
    /// `idempotency_key`s from disk so restarts never double-fire webhooks.
    pub fn with_delivery_log(mut self, path: PathBuf) -> Result<Self, String> {
        if path.exists() {
            let raw = std::fs::read_to_string(&path)
                .map_err(|e| format!("failed to read delivery log '{}': {e}", path.display()))?;
            for line in raw.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(rec) = serde_json::from_str::<WebhookDelivery>(trimmed) {
                    self.delivered_keys.insert(rec.idempotency_key);
                }
            }
        }
        self.delivery_log_path = Some(path);
        Ok(self)
    }

    pub fn delivered_count(&self) -> usize {
        self.delivered_keys.len()
    }

    pub fn register_subscription(&mut self, sub: WebhookSubscription) -> Result<(), String> {
        if sub.id.trim().is_empty() || sub.target_url.trim().is_empty() {
            return Err("WebhookSubscription requires non-empty id and target_url".into());
        }
        if sub.signing_secret.len() < 16 {
            return Err("WebhookSubscription signing_secret must be at least 16 bytes".into());
        }
        self.subscriptions.push(sub);
        Ok(())
    }

    /// Verifies `diff` cryptographically against the current VeriTrie root, then emits
    /// signed, idempotent webhook deliveries for every matching committed mutation.
    pub fn process_diff_proof(
        &mut self,
        diff: &AnchoredDiffProof,
    ) -> Result<Vec<WebhookDelivery>, ReplicaError> {
        self.ingestor.ingest_diff_proof(diff)?;

        let state_root_hex = checksum_to_hex(&diff.anchor.state_root);
        let mut out = Vec::new();
        for m in &diff.proof.mutations {
            let key_utf8 = String::from_utf8_lossy(&m.key).into_owned();
            let op_str = match m.op {
                DiffOp::Upsert => "upsert",
                DiffOp::Remove => "remove",
            };
            for sub in &self.subscriptions {
                if !key_utf8.starts_with(&sub.key_prefix) {
                    continue;
                }
                let idemp_preimage = format!(
                    "mua-edge.webhook.v1:{}:{}:{}:{}",
                    sub.id, diff.anchor.block_num, state_root_hex, key_utf8
                );
                let idempotency_key = to_hex(&sha256_bytes(idemp_preimage.as_bytes()));
                if !self.delivered_keys.insert(idempotency_key.clone()) {
                    continue;
                }
                let payload_json = json!({
                    "version": "mua-edge.webhook.v1",
                    "idempotencyKey": idempotency_key,
                    "blockNum": diff.anchor.block_num,
                    "stateRoot": state_root_hex,
                    "op": op_str,
                    "key": key_utf8,
                    "valueHex": to_hex(&m.value),
                    "trustTier": "AUDITABLE",
                })
                .to_string();
                let sig = hmac_sha256(sub.signing_secret.as_bytes(), payload_json.as_bytes());
                let delivery = WebhookDelivery {
                    idempotency_key,
                    subscription_id: sub.id.clone(),
                    block_num: diff.anchor.block_num,
                    state_root_hex: state_root_hex.clone(),
                    op: op_str.into(),
                    key_utf8: key_utf8.clone(),
                    target_url: sub.target_url.clone(),
                    payload_json,
                    hmac_sha256_hex: to_hex(&sig),
                    trust_tier: "AUDITABLE".into(),
                };
                if let Some(log_path) = &self.delivery_log_path {
                    if let Some(parent) = log_path.parent() {
                        let _ = std::fs::create_dir_all(parent);
                    }
                    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(log_path) {
                        if let Ok(line) = serde_json::to_string(&delivery) {
                            let _ = writeln!(f, "{line}");
                        }
                    }
                }
                out.push(delivery);
            }
        }
        Ok(out)
    }
}

// ---------------------------------------------------------------------------
// 2. Cron Scheduler & Zero-PII Transactional Email Envelope
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CronJob {
    pub id: String,
    pub interval_sec: u64,
    pub last_run_sec: u64,
    pub target_service: String,
    pub target_method: String,
    pub payload_json: String,
}

#[derive(Default)]
pub struct CronScheduler {
    jobs: Vec<CronJob>,
}

impl CronScheduler {
    pub fn add_job(&mut self, job: CronJob) -> Result<(), String> {
        if job.id.trim().is_empty() || job.interval_sec == 0 {
            return Err("CronJob requires non-empty id and interval_sec > 0".into());
        }
        self.jobs.push(job);
        Ok(())
    }

    pub fn poll_due(&mut self, now_sec: u64) -> Vec<CronJob> {
        let mut due = Vec::new();
        for job in &mut self.jobs {
            if now_sec >= job.last_run_sec.saturating_add(job.interval_sec) {
                job.last_run_sec = now_sec;
                due.push(job.clone());
            }
        }
        due
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailDispatchEnvelope {
    pub idempotency_key: String,
    pub template_id: String,
    pub recipient_commitment_hex: String,
    pub provider: String,
    pub trust_tier: String,
}

pub fn build_email_dispatch_envelope(
    template_id: &str,
    recipient_commitment_hex: &str,
    provider: &str,
    event_id: &str,
) -> Result<EmailDispatchEnvelope, String> {
    if template_id.trim().is_empty() || provider.trim().is_empty() {
        return Err("template_id and provider must be non-empty".into());
    }
    let clean = recipient_commitment_hex.trim().strip_prefix("0x").unwrap_or(recipient_commitment_hex.trim());
    if clean.len() != 64 || !clean.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("recipient_commitment_hex must be a 32-byte zero-PII SHA-256 hex digest".into());
    }
    let idemp = to_hex(&sha256_bytes(
        format!("mua-edge.email.v1:{template_id}:{clean}:{event_id}").as_bytes(),
    ));
    Ok(EmailDispatchEnvelope {
        idempotency_key: idemp,
        template_id: template_id.trim().into(),
        recipient_commitment_hex: format!("0x{}", clean.to_ascii_lowercase()),
        provider: provider.trim().into(),
        trust_tier: "PRIVATE_EDGE".into(),
    })
}

// ---------------------------------------------------------------------------
// 3. Zero-Dep S3/R2 SigV4 Presigned PUT URL Generator
// ---------------------------------------------------------------------------

/// Server-side S3 / Cloudflare R2 credentials held strictly by `mua-edge` (never sent by browsers).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct S3ServerCredentials {
    pub endpoint_host: String,
    pub bucket: String,
    pub region: String,
    pub access_key_id: String,
    pub secret_access_key: String,
}

impl S3ServerCredentials {
    /// Loads server-side S3/R2 credentials from `MUA_EDGE_S3_*` environment variables.
    pub fn from_env() -> Option<Self> {
        let endpoint_host = std::env::var("MUA_EDGE_S3_ENDPOINT_HOST").ok()?;
        let bucket = std::env::var("MUA_EDGE_S3_BUCKET").ok()?;
        let access_key_id = std::env::var("MUA_EDGE_S3_ACCESS_KEY_ID").ok()?;
        let secret_access_key = std::env::var("MUA_EDGE_S3_SECRET_ACCESS_KEY").ok()?;
        let region = std::env::var("MUA_EDGE_S3_REGION").unwrap_or_else(|_| "auto".into());
        if endpoint_host.trim().is_empty()
            || bucket.trim().is_empty()
            || access_key_id.trim().is_empty()
            || secret_access_key.trim().is_empty()
        {
            return None;
        }
        Some(Self {
            endpoint_host,
            bucket,
            region,
            access_key_id,
            secret_access_key,
        })
    }
}

/// Parses a single SSE event block (`event: diff_proof\nid: <n>\ndata: <json>`) emitted by `muanode`.
pub fn parse_sse_diff_proof_frame(frame: &str) -> Option<(u32, String)> {
    let mut is_diff = false;
    let mut id: Option<u32> = None;
    let mut data_lines = Vec::new();
    for line in frame.lines() {
        let l = line.trim_end_matches('\r');
        if let Some(ev) = l.strip_prefix("event:") {
            is_diff = ev.trim() == "diff_proof";
        } else if let Some(raw_id) = l.strip_prefix("id:") {
            id = raw_id.trim().parse::<u32>().ok();
        } else if let Some(d) = l.strip_prefix("data:") {
            data_lines.push(d.trim_start());
        }
    }
    if !is_diff || data_lines.is_empty() {
        return None;
    }
    Some((id.unwrap_or(0), data_lines.join("\n")))
}

/// Public client request for a presigned PUT URL (contains zero bucket secrets).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct S3ClientPresignRequest {
    /// 64-hex lowercase SHA-256 commitment of the blob (auto-binds content-addressed key & SigV4 payload).
    pub sha256_hex: String,
    /// ISO8601 basic UTC timestamp `YYYYMMDDTHHMMSSZ` (e.g. `20261226T000000Z`).
    pub amz_date: String,
    #[serde(default = "default_presign_expires")]
    pub expires_sec: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct S3PresignRequest {
    pub endpoint_host: String,
    pub bucket: String,
    pub region: String,
    pub access_key_id: String,
    pub secret_access_key: String,
    /// 64-hex lowercase SHA-256 commitment of the blob (auto-binds content-addressed key & SigV4 payload).
    pub sha256_hex: String,
    /// ISO8601 basic UTC timestamp `YYYYMMDDTHHMMSSZ` (e.g. `20261226T000000Z`).
    pub amz_date: String,
    pub expires_sec: u32,
}

fn default_presign_expires() -> u32 {
    300
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct S3PresignedUpload {
    pub url: String,
    pub object_key: String,
    pub sha256_commitment: String,
    pub required_headers: BTreeMap<String, String>,
}

fn uri_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

/// Generates a deterministic AWS SigV4 presigned `PUT` URL for S3 / Cloudflare R2
/// that cryptographically binds both `blobs/<sha256>` and `x-amz-content-sha256`
/// (in `X-Amz-SignedHeaders`, canonical headers, and canonical request payload hash).
pub fn presign_s3_put_url(req: &S3PresignRequest) -> Result<S3PresignedUpload, String> {
    let clean_sha = req
        .sha256_hex
        .trim()
        .strip_prefix("0x")
        .or_else(|| req.sha256_hex.trim().strip_prefix("0X"))
        .unwrap_or(req.sha256_hex.trim())
        .to_ascii_lowercase();
    if clean_sha.len() != 64 || !clean_sha.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("sha256_hex must be a 64-char hex SHA-256 digest".into());
    }
    if req.amz_date.len() != 16 || !req.amz_date.ends_with('Z') {
        return Err("amz_date must use YYYYMMDDTHHMMSSZ format".into());
    }
    if req.expires_sec == 0 || req.expires_sec > 3600 {
        return Err("expires_sec must be in [1, 3600]".into());
    }
    if req.bucket.trim().is_empty() || req.endpoint_host.trim().is_empty() {
        return Err("bucket and endpoint_host must be non-empty".into());
    }

    let date_stamp = &req.amz_date[..8];
    let object_key = format!("blobs/{clean_sha}");
    let canonical_uri = format!("/{}/{}", req.bucket.trim(), object_key);
    let credential_scope = format!("{date_stamp}/{}/s3/aws4_request", req.region.trim());
    let credential = format!("{}/{credential_scope}", req.access_key_id.trim());

    let signed_headers = "host;x-amz-content-sha256";
    let query_params = [
        ("X-Amz-Algorithm", "AWS4-HMAC-SHA256".to_string()),
        ("X-Amz-Credential", uri_encode(&credential)),
        ("X-Amz-Date", req.amz_date.clone()),
        ("X-Amz-Expires", req.expires_sec.to_string()),
        ("X-Amz-SignedHeaders", uri_encode(signed_headers)),
    ];
    let canonical_query = query_params
        .iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("&");

    let host = req.endpoint_host.trim();
    let canonical_headers = format!("host:{host}\nx-amz-content-sha256:{clean_sha}\n");
    let canonical_request = format!(
        "PUT\n{canonical_uri}\n{canonical_query}\n{canonical_headers}\n{signed_headers}\n{clean_sha}"
    );
    let hashed_canonical_req = to_hex(&sha256_bytes(canonical_request.as_bytes()));
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{}\n{credential_scope}\n{hashed_canonical_req}",
        req.amz_date
    );

    let k_date = hmac_sha256(
        format!("AWS4{}", req.secret_access_key).as_bytes(),
        date_stamp.as_bytes(),
    );
    let k_region = hmac_sha256(&k_date, req.region.trim().as_bytes());
    let k_service = hmac_sha256(&k_region, b"s3");
    let k_signing = hmac_sha256(&k_service, b"aws4_request");
    let signature = to_hex(&hmac_sha256(&k_signing, string_to_sign.as_bytes()));

    let url = format!(
        "https://{host}{canonical_uri}?{canonical_query}&X-Amz-Signature={signature}"
    );

    let mut required_headers = BTreeMap::new();
    required_headers.insert("x-amz-content-sha256".into(), clean_sha.clone());

    Ok(S3PresignedUpload {
        url,
        object_key,
        sha256_commitment: format!("0x{clean_sha}"),
        required_headers,
    })
}

// ---------------------------------------------------------------------------
// 4. Isolated Ephemeral Realtime Presence & Broadcast (TrustTier::Opaque)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresenceMember {
    pub member_id: String,
    pub state: Value,
    pub updated_at_sec: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EphemeralBroadcastEnvelope {
    pub room: String,
    pub event: String,
    pub sender: String,
    pub payload: Value,
    pub ephemeral: bool,
    pub verifiable: bool,
    pub trust_tier: String,
}

pub struct PresenceBroadcastHub {
    max_rooms: usize,
    max_members_per_room: usize,
    presence_ttl_sec: u64,
    rooms: RwLock<BTreeMap<String, BTreeMap<String, PresenceMember>>>,
    bus: broadcast::Sender<EphemeralBroadcastEnvelope>,
}

impl PresenceBroadcastHub {
    pub fn new(max_rooms: usize, max_members_per_room: usize, presence_ttl_sec: u64) -> Self {
        let (tx, _) = broadcast::channel(256);
        Self {
            max_rooms,
            max_members_per_room,
            presence_ttl_sec,
            rooms: RwLock::new(BTreeMap::new()),
            bus: tx,
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<EphemeralBroadcastEnvelope> {
        self.bus.subscribe()
    }

    pub fn track_presence(
        &self,
        room: &str,
        member_id: &str,
        state: Value,
        now_sec: u64,
    ) -> Result<usize, String> {
        let room_key = room.trim();
        let member_key = member_id.trim();
        if room_key.is_empty() || member_key.is_empty() {
            return Err("room and member_id must be non-empty".into());
        }
        let mut rooms = self.rooms.write().unwrap();
        if !rooms.contains_key(room_key) && rooms.len() >= self.max_rooms {
            return Err(format!("Exceeded max_rooms ({})", self.max_rooms));
        }
        let members = rooms.entry(room_key.to_string()).or_default();
        if !members.contains_key(member_key) && members.len() >= self.max_members_per_room {
            return Err(format!(
                "Room '{room_key}' exceeded max_members_per_room ({})",
                self.max_members_per_room
            ));
        }
        members.insert(
            member_key.to_string(),
            PresenceMember {
                member_id: member_key.to_string(),
                state,
                updated_at_sec: now_sec,
            },
        );
        Ok(members.len())
    }

    pub fn list_presence(&self, room: &str, now_sec: u64) -> Vec<PresenceMember> {
        let mut rooms = self.rooms.write().unwrap();
        let Some(members) = rooms.get_mut(room.trim()) else {
            return Vec::new();
        };
        let ttl = self.presence_ttl_sec;
        members.retain(|_, m| now_sec.saturating_sub(m.updated_at_sec) < ttl);
        members.values().cloned().collect()
    }

    pub fn broadcast(
        &self,
        room: &str,
        event: &str,
        sender: &str,
        payload: Value,
    ) -> Result<EphemeralBroadcastEnvelope, String> {
        if room.trim().is_empty() || event.trim().is_empty() {
            return Err("room and event must be non-empty".into());
        }
        let env = EphemeralBroadcastEnvelope {
            room: room.trim().into(),
            event: event.trim().into(),
            sender: sender.trim().into(),
            payload,
            ephemeral: true,
            verifiable: false,
            trust_tier: "OPAQUE".into(),
        };
        let _ = self.bus.send(env.clone());
        Ok(env)
    }
}

// ---------------------------------------------------------------------------
// 5. Axum HTTP Router for mua-edge
// ---------------------------------------------------------------------------

pub struct EdgeState {
    pub realtime: PresenceBroadcastHub,
    pub webhooks: Mutex<WebhookEngine>,
    pub s3_credentials: Option<S3ServerCredentials>,
}

impl Default for EdgeState {
    fn default() -> Self {
        Self {
            realtime: PresenceBroadcastHub::new(256, 512, 30),
            webhooks: Mutex::new(WebhookEngine::from_snapshot(ArtRoot::empty(), 0)),
            s3_credentials: None,
        }
    }
}

#[derive(Deserialize)]
struct PresenceQuery {
    room: String,
    #[serde(default)]
    now_sec: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrackPresenceRequest {
    room: String,
    member_id: String,
    state: Value,
    #[serde(default)]
    now_sec: u64,
}

#[derive(Deserialize)]
struct BroadcastRequest {
    room: String,
    event: String,
    sender: String,
    payload: Value,
}

async fn edge_status_handler() -> Json<Value> {
    Json(json!({
        "service": "mua-edge",
        "trustTier": "OUTER_EDGE",
        "capabilities": ["diff_proof_webhooks", "cron", "email", "s3_sigv4_presign", "opaque_realtime_presence"],
    }))
}

async fn presign_handler(
    State(state): State<Arc<EdgeState>>,
    Json(req): Json<S3ClientPresignRequest>,
) -> Result<Json<S3PresignedUpload>, (StatusCode, String)> {
    let creds = state.s3_credentials.as_ref().ok_or_else(|| {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            "S3/R2 server credentials are not configured on mua-edge".into(),
        )
    })?;
    presign_s3_put_url(&S3PresignRequest {
        endpoint_host: creds.endpoint_host.clone(),
        bucket: creds.bucket.clone(),
        region: creds.region.clone(),
        access_key_id: creds.access_key_id.clone(),
        secret_access_key: creds.secret_access_key.clone(),
        sha256_hex: req.sha256_hex,
        amz_date: req.amz_date,
        expires_sec: req.expires_sec,
    })
    .map(Json)
    .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

async fn track_presence_handler(
    State(state): State<Arc<EdgeState>>,
    Json(req): Json<TrackPresenceRequest>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let count = state
        .realtime
        .track_presence(&req.room, &req.member_id, req.state, req.now_sec)
        .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    Ok(Json(json!({
        "room": req.room,
        "memberCount": count,
        "ephemeral": true,
        "verifiable": false,
        "trustTier": "OPAQUE",
    })))
}

async fn register_webhook_handler(
    State(state): State<Arc<EdgeState>>,
    Json(sub): Json<WebhookSubscription>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let sub_id = sub.id.clone();
    state
        .webhooks
        .lock()
        .unwrap()
        .register_subscription(sub)
        .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    Ok(Json(json!({ "registered": true, "id": sub_id, "trustTier": "AUDITABLE" })))
}

async fn presence_handler(
    State(state): State<Arc<EdgeState>>,
    Query(q): Query<PresenceQuery>,
) -> Json<Value> {
    let members = state.realtime.list_presence(&q.room, q.now_sec);
    Json(json!({
        "room": q.room,
        "members": members,
        "ephemeral": true,
        "verifiable": false,
        "trustTier": "OPAQUE",
    }))
}

async fn broadcast_handler(
    State(state): State<Arc<EdgeState>>,
    Json(req): Json<BroadcastRequest>,
) -> Result<Json<EphemeralBroadcastEnvelope>, (StatusCode, String)> {
    state
        .realtime
        .broadcast(&req.room, &req.event, &req.sender, req.payload)
        .map(Json)
        .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

pub fn build_edge_router(state: Arc<EdgeState>) -> Router {
    Router::new()
        .route("/edge/status", get(edge_status_handler))
        .route("/edge/presign", post(presign_handler))
        .route("/edge/webhooks/subscriptions", post(register_webhook_handler))
        .route(
            "/edge/realtime/presence",
            get(presence_handler).post(track_presence_handler),
        )
        .route("/edge/realtime/broadcast", post(broadcast_handler))
        .with_state(state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use veritrie::{BlockHeaderAnchor, CowArt, Merkleizer};

    #[test]
    fn given_diff_proof_when_valid_or_tampered_then_webhooks_fire_idempotently_only_on_verified_commits() {
        let art = CowArt::new();
        let pre = ArtRoot::empty();
        let post = art.upsert(&pre, b"orders/42", br#"{"status":"PAID"}"#);
        let post_root = Merkleizer::compute_root(&post);

        let anchor = BlockHeaderAnchor {
            block_num: 1,
            block_id: format!("00000001{}", &checksum_to_hex(&post_root)[8..]),
            producer: "prod1".into(),
            state_root: post_root,
            header_signature: "sig1".into(),
        };
        let diff = Merkleizer::prove_diff_roots(&pre, &post, anchor);

        let mut engine = WebhookEngine::from_snapshot(pre, 0);
        engine
            .register_subscription(WebhookSubscription {
                id: "sub-orders".into(),
                key_prefix: "orders/".into(),
                target_url: "https://hooks.example.org/orders".into(),
                signing_secret: "super-secret-webhook-key-2026".into(),
                max_retries: 3,
            })
            .unwrap();

        // Tampered diff fails verification and emits ZERO webhooks
        let mut tampered = diff.clone();
        tampered.proof.mutations[0].value = b"tampered".to_vec();
        assert!(engine.process_diff_proof(&tampered).is_err());

        // Valid diff emits 1 signed idempotent webhook
        let deliveries = engine.process_diff_proof(&diff).unwrap();
        assert_eq!(deliveries.len(), 1);
        assert_eq!(deliveries[0].subscription_id, "sub-orders");
        assert_eq!(deliveries[0].trust_tier, "AUDITABLE");
        assert_eq!(deliveries[0].hmac_sha256_hex.len(), 64);

        // Replaying the same block fails monotonicity
        assert!(engine.process_diff_proof(&diff).is_err());

        // Persistent delivery log reloads delivered idempotency keys across restarts
        let log_path = std::env::temp_dir().join(format!(
            "mua_edge_delivery_log_{}.jsonl",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&log_path);
        let mut persisted = WebhookEngine::from_snapshot(ArtRoot::empty(), 0)
            .with_delivery_log(log_path.clone())
            .unwrap();
        persisted
            .register_subscription(WebhookSubscription {
                id: "sub-orders".into(),
                key_prefix: "orders/".into(),
                target_url: "https://hooks.example.org/orders".into(),
                signing_secret: "super-secret-webhook-key-2026".into(),
                max_retries: 3,
            })
            .unwrap();
        assert_eq!(persisted.process_diff_proof(&diff).unwrap().len(), 1);

        let reloaded = WebhookEngine::from_snapshot(ArtRoot::empty(), 0)
            .with_delivery_log(log_path.clone())
            .unwrap();
        assert_eq!(reloaded.delivered_count(), 1);
        let _ = std::fs::remove_file(&log_path);

        // SSE frame parser extracts diff_proof frames cleanly
        let parsed = parse_sse_diff_proof_frame("event: diff_proof\nid: 7\ndata: {\"version\":\"veritrie.diff_proof.v1\"}\n").unwrap();
        assert_eq!(parsed.0, 7);
        assert!(parsed.1.contains("veritrie.diff_proof.v1"));
    }

    #[test]
    fn given_cron_email_sigv4_and_presence_when_exercised_then_outer_edge_invariants_hold() {
        // 1. Cron scheduler
        let mut cron = CronScheduler::default();
        cron.add_job(CronJob {
            id: "nightly-solvency".into(),
            interval_sec: 3600,
            last_run_sec: 1000,
            target_service: "custody".into(),
            target_method: "checkSolvency".into(),
            payload_json: "{}".into(),
        })
        .unwrap();
        assert!(cron.poll_due(4000).is_empty());
        assert_eq!(cron.poll_due(4600).len(), 1);
        assert!(cron.poll_due(4601).is_empty());

        // 2. Zero-PII email envelope
        let env = build_email_dispatch_envelope("receipt-paid", &"a".repeat(64), "postmark", "blk-1").unwrap();
        assert_eq!(env.trust_tier, "PRIVATE_EDGE");
        assert!(build_email_dispatch_envelope("receipt", "alice@example.com", "postmark", "1").is_err());

        // 3. Zero-dep S3/R2 SigV4 presigner
        let presigned = presign_s3_put_url(&S3PresignRequest {
            endpoint_host: "r2.example.com".into(),
            bucket: "muabase-blobs".into(),
            region: "auto".into(),
            access_key_id: "AKIAEXAMPLE".into(),
            secret_access_key: "secret-key-example".into(),
            sha256_hex: "b".repeat(64),
            amz_date: "20261226T000000Z".into(),
            expires_sec: 300,
        })
        .unwrap();
        assert_eq!(presigned.object_key, format!("blobs/{}", "b".repeat(64)));
        assert!(presigned.url.contains("X-Amz-Algorithm=AWS4-HMAC-SHA256"));
        assert!(presigned.url.contains("X-Amz-SignedHeaders=host%3Bx-amz-content-sha256"));
        assert!(presigned.url.contains("X-Amz-Signature="));

        // 4. Isolated OPAQUE presence & broadcast hub
        let hub = PresenceBroadcastHub::new(4, 2, 30);
        let mut rx = hub.subscribe();
        assert_eq!(hub.track_presence("doc-1", "alice", json!({"cursor": 12}), 100).unwrap(), 1);
        assert_eq!(hub.list_presence("doc-1", 120).len(), 1);
        assert_eq!(hub.list_presence("doc-1", 131).len(), 0); // expired after 30s TTL

        let msg = hub.broadcast("doc-1", "typing", "alice", json!({"active": true})).unwrap();
        assert!(msg.ephemeral);
        assert!(!msg.verifiable);
        assert_eq!(msg.trust_tier, "OPAQUE");
        let received = rx.try_recv().unwrap();
        assert_eq!(received.event, "typing");
    }

    #[tokio::test]
    async fn given_edge_router_when_presign_or_presence_called_then_server_creds_and_opaque_tags_enforced() {
        let state = Arc::new(EdgeState {
            realtime: PresenceBroadcastHub::new(8, 8, 30),
            webhooks: Mutex::new(WebhookEngine::from_snapshot(ArtRoot::empty(), 0)),
            s3_credentials: Some(S3ServerCredentials {
                endpoint_host: "r2.example.com".into(),
                bucket: "muabase-blobs".into(),
                region: "auto".into(),
                access_key_id: "AKIAEXAMPLE".into(),
                secret_access_key: "server-held-secret-only".into(),
            }),
        });
        let _router = build_edge_router(state.clone());

        let presigned = presign_handler(
            State(state.clone()),
            Json(S3ClientPresignRequest {
                sha256_hex: "c".repeat(64),
                amz_date: "20261226T000000Z".into(),
                expires_sec: 300,
            }),
        )
        .await
        .unwrap()
        .0;
        assert!(presigned.url.contains("host%3Bx-amz-content-sha256"));

        let tracked = track_presence_handler(
            State(state.clone()),
            Json(TrackPresenceRequest {
                room: "r1".into(),
                member_id: "alice".into(),
                state: json!({"typing": true}),
                now_sec: 100,
            }),
        )
        .await
        .unwrap()
        .0;
        assert_eq!(tracked["trustTier"], "OPAQUE");
        assert_eq!(tracked["verifiable"], false);

        let listed = presence_handler(
            State(state),
            Query(PresenceQuery {
                room: "r1".into(),
                now_sec: 110,
            }),
        )
        .await
        .0;
        assert_eq!(listed["members"].as_array().unwrap().len(), 1);
        assert_eq!(listed["trustTier"], "OPAQUE");
    }
}
