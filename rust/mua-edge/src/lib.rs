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

pub mod delivery;
pub use delivery::{
    dispatch_email_envelope, dispatch_webhook_delivery, handle_sse_diff_proof_frame,
    parse_anchored_diff_proof_json, post_json_http, run_cron_tick, run_webhook_retry_tick,
    spawn_cron_worker, spawn_sse_tailer, spawn_webhook_retry_worker, DeadLetterWebhookRecord,
    PendingWebhookDelivery, RetryOutcome, WebhookRetryQueue,
};

use axum::{
    body::Bytes,
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path, Query, State,
    },
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use futures_util::{SinkExt, StreamExt};
use mua_witness::{ReplicaError, ReplicaIngestor};
use muabase_core::{sha256_bytes, to_hex};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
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

    pub fn max_retries_for(&self, subscription_id: &str) -> u32 {
        self.subscriptions
            .iter()
            .find(|s| s.id == subscription_id)
            .map(|s| s.max_retries)
            .unwrap_or_else(default_max_retries)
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

pub const DEFAULT_MAX_MESSAGE_BYTES: usize = 16 * 1024;
pub const DEFAULT_ROOM_CHANNEL_CAPACITY: usize = 128;

fn current_unix_sec() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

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

/// Outbound WebSocket frame emitted by the isolated `OPAQUE` realtime room hub.
/// Every constructor hard-tags `ephemeral: true, verifiable: false, trustTier: "OPAQUE"`
/// so UIs can never confuse ephemeral frames with `veritrie.diff_proof.v1` committed state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EphemeralWsFrame {
    #[serde(rename = "type")]
    pub frame_type: String,
    pub room: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub member_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sender: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub event: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub payload: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub ephemeral: bool,
    pub verifiable: bool,
    pub trust_tier: String,
}

impl EphemeralWsFrame {
    fn base(frame_type: &str, room: &str) -> Self {
        Self {
            frame_type: frame_type.into(),
            room: room.into(),
            member_id: None,
            sender: None,
            event: None,
            state: None,
            payload: None,
            error: None,
            ephemeral: true,
            verifiable: false,
            trust_tier: "OPAQUE".into(),
        }
    }

    pub fn presence_join(room: &str, member_id: &str, state: Value) -> Self {
        let mut frame = Self::base("presence_join", room);
        frame.member_id = Some(member_id.into());
        frame.state = Some(state);
        frame
    }

    pub fn presence_update(room: &str, member_id: &str, state: Value) -> Self {
        let mut frame = Self::base("presence_update", room);
        frame.member_id = Some(member_id.into());
        frame.state = Some(state);
        frame
    }

    pub fn presence_leave(room: &str, member_id: &str) -> Self {
        let mut frame = Self::base("presence_leave", room);
        frame.member_id = Some(member_id.into());
        frame
    }

    pub fn broadcast(room: &str, event: &str, sender: &str, payload: Value) -> Self {
        let mut frame = Self::base("broadcast", room);
        frame.event = Some(event.into());
        frame.sender = Some(sender.into());
        frame.payload = Some(payload);
        frame
    }

    pub fn error(room: &str, message: impl Into<String>) -> Self {
        let mut frame = Self::base("error", room);
        frame.error = Some(message.into());
        frame
    }
}

struct TrackedMember {
    member: PresenceMember,
    connection_id: Option<u64>,
}

struct RoomState {
    members: BTreeMap<String, TrackedMember>,
    bus: broadcast::Sender<EphemeralWsFrame>,
}

impl RoomState {
    fn new(channel_capacity: usize) -> Self {
        let (bus, _) = broadcast::channel(channel_capacity.max(1));
        Self {
            members: BTreeMap::new(),
            bus,
        }
    }
}

pub struct PresenceBroadcastHub {
    max_rooms: usize,
    max_members_per_room: usize,
    presence_ttl_sec: u64,
    max_message_bytes: usize,
    room_channel_capacity: usize,
    next_conn_id: AtomicU64,
    rooms: RwLock<BTreeMap<String, RoomState>>,
}

impl PresenceBroadcastHub {
    pub fn new(max_rooms: usize, max_members_per_room: usize, presence_ttl_sec: u64) -> Self {
        Self {
            max_rooms,
            max_members_per_room,
            presence_ttl_sec,
            max_message_bytes: DEFAULT_MAX_MESSAGE_BYTES,
            room_channel_capacity: DEFAULT_ROOM_CHANNEL_CAPACITY,
            next_conn_id: AtomicU64::new(1),
            rooms: RwLock::new(BTreeMap::new()),
        }
    }

    pub fn with_max_message_bytes(mut self, max_message_bytes: usize) -> Self {
        self.max_message_bytes = max_message_bytes.max(64);
        self
    }

    pub fn with_room_channel_capacity(mut self, capacity: usize) -> Self {
        self.room_channel_capacity = capacity.max(1);
        self
    }

    pub fn max_message_bytes(&self) -> usize {
        self.max_message_bytes
    }

    pub fn presence_ttl_sec(&self) -> u64 {
        self.presence_ttl_sec
    }

    pub fn room_count(&self) -> usize {
        self.rooms.read().unwrap().len()
    }

    /// Subscribes strictly to a single room's bounded broadcast channel (zero cross-room fan-out).
    pub fn subscribe_room(&self, room: &str) -> Result<broadcast::Receiver<EphemeralWsFrame>, String> {
        let room_key = room.trim();
        if room_key.is_empty() {
            return Err("room must be non-empty".into());
        }
        let mut rooms = self.rooms.write().unwrap();
        if !rooms.contains_key(room_key) && rooms.len() >= self.max_rooms {
            return Err(format!("Exceeded max_rooms ({})", self.max_rooms));
        }
        let capacity = self.room_channel_capacity;
        let state = rooms
            .entry(room_key.to_string())
            .or_insert_with(|| RoomState::new(capacity));
        Ok(state.bus.subscribe())
    }

    /// Non-mutating capacity check performed before accepting a WebSocket upgrade.
    pub fn check_join_capacity(&self, room: &str, member_id: &str) -> Result<(), String> {
        let room_key = room.trim();
        let member_key = member_id.trim();
        if room_key.is_empty() || member_key.is_empty() {
            return Err("room and member_id must be non-empty".into());
        }
        let now_sec = current_unix_sec();
        let rooms = self.rooms.read().unwrap();
        match rooms.get(room_key) {
            Some(room_state) => {
                let active_members = room_state
                    .members
                    .values()
                    .filter(|t| now_sec.saturating_sub(t.member.updated_at_sec) < self.presence_ttl_sec)
                    .count();
                let already_active = room_state
                    .members
                    .get(member_key)
                    .map(|t| now_sec.saturating_sub(t.member.updated_at_sec) < self.presence_ttl_sec)
                    .unwrap_or(false);
                if !already_active && active_members >= self.max_members_per_room {
                    return Err(format!(
                        "Room '{room_key}' exceeded max_members_per_room ({})",
                        self.max_members_per_room
                    ));
                }
            }
            None => {
                if rooms.len() >= self.max_rooms {
                    return Err(format!("Exceeded max_rooms ({})", self.max_rooms));
                }
            }
        }
        Ok(())
    }

    /// Atomically joins a WebSocket member into `room`, enforces `max_rooms` and
    /// `max_members_per_room`, subscribes to the room's isolated broadcast channel,
    /// and emits a `presence_join` frame.
    pub fn join_ws_member(
        &self,
        room: &str,
        member_id: &str,
        initial_state: Value,
        now_sec: u64,
    ) -> Result<(u64, broadcast::Receiver<EphemeralWsFrame>), String> {
        let room_key = room.trim();
        let member_key = member_id.trim();
        if room_key.is_empty() || member_key.is_empty() {
            return Err("room and member_id must be non-empty".into());
        }
        let mut rooms = self.rooms.write().unwrap();
        if let Some(existing_room) = rooms.get_mut(room_key) {
            Self::evict_expired_locked(room_key, existing_room, self.presence_ttl_sec, now_sec);
        }
        if !rooms.contains_key(room_key) && rooms.len() >= self.max_rooms {
            return Err(format!("Exceeded max_rooms ({})", self.max_rooms));
        }
        let capacity = self.room_channel_capacity;
        let room_state = rooms
            .entry(room_key.to_string())
            .or_insert_with(|| RoomState::new(capacity));
        if !room_state.members.contains_key(member_key)
            && room_state.members.len() >= self.max_members_per_room
        {
            return Err(format!(
                "Room '{room_key}' exceeded max_members_per_room ({})",
                self.max_members_per_room
            ));
        }
        let conn_id = self.next_conn_id.fetch_add(1, Ordering::Relaxed);
        room_state.members.insert(
            member_key.to_string(),
            TrackedMember {
                member: PresenceMember {
                    member_id: member_key.to_string(),
                    state: initial_state.clone(),
                    updated_at_sec: now_sec,
                },
                connection_id: Some(conn_id),
            },
        );
        let rx = room_state.bus.subscribe();
        let _ = room_state
            .bus
            .send(EphemeralWsFrame::presence_join(room_key, member_key, initial_state));
        Ok((conn_id, rx))
    }

    /// Updates a connected WebSocket member's presence state and broadcasts `presence_update`.
    pub fn update_ws_presence(
        &self,
        room: &str,
        member_id: &str,
        connection_id: u64,
        state: Value,
        now_sec: u64,
    ) -> Result<EphemeralWsFrame, String> {
        let room_key = room.trim();
        let member_key = member_id.trim();
        let mut rooms = self.rooms.write().unwrap();
        let Some(room_state) = rooms.get_mut(room_key) else {
            return Err(format!("Room '{room_key}' does not exist"));
        };
        let Some(tracked) = room_state.members.get_mut(member_key) else {
            return Err(format!("Member '{member_key}' is not present in room '{room_key}'"));
        };
        if tracked.connection_id == Some(connection_id) || tracked.connection_id.is_none() {
            tracked.member.state = state.clone();
            tracked.member.updated_at_sec = now_sec;
            tracked.connection_id = Some(connection_id);
        }
        let frame = EphemeralWsFrame::presence_update(room_key, member_key, state);
        let _ = room_state.bus.send(frame.clone());
        Ok(frame)
    }

    /// Refreshes a connected WebSocket member's heartbeat timestamp (and optional state).
    pub fn heartbeat_ws_presence(
        &self,
        room: &str,
        member_id: &str,
        connection_id: u64,
        state: Option<Value>,
        now_sec: u64,
    ) -> Result<Option<EphemeralWsFrame>, String> {
        let room_key = room.trim();
        let member_key = member_id.trim();
        let mut rooms = self.rooms.write().unwrap();
        let Some(room_state) = rooms.get_mut(room_key) else {
            return Err(format!("Room '{room_key}' does not exist"));
        };
        let Some(tracked) = room_state.members.get_mut(member_key) else {
            return Err(format!("Member '{member_key}' is not present in room '{room_key}'"));
        };
        if tracked.connection_id == Some(connection_id) || tracked.connection_id.is_none() {
            tracked.member.updated_at_sec = now_sec;
            if let Some(new_state) = state {
                tracked.member.state = new_state.clone();
                let frame = EphemeralWsFrame::presence_update(room_key, member_key, new_state);
                let _ = room_state.bus.send(frame.clone());
                return Ok(Some(frame));
            }
        }
        Ok(None)
    }

    /// Evicts a WebSocket member on disconnect (guarded by `connection_id` so reconnects
    /// are never clobbered by a previous socket's teardown) and emits `presence_leave`.
    pub fn leave_ws_member(&self, room: &str, member_id: &str, connection_id: u64) -> bool {
        let room_key = room.trim();
        let member_key = member_id.trim();
        let mut rooms = self.rooms.write().unwrap();
        let mut removed = false;
        let mut prune_room = false;
        if let Some(room_state) = rooms.get_mut(room_key) {
            let matches_conn = room_state
                .members
                .get(member_key)
                .map(|t| t.connection_id == Some(connection_id))
                .unwrap_or(false);
            if matches_conn {
                room_state.members.remove(member_key);
                let _ = room_state
                    .bus
                    .send(EphemeralWsFrame::presence_leave(room_key, member_key));
                removed = true;
            }
            if room_state.members.is_empty() && room_state.bus.receiver_count() == 0 {
                prune_room = true;
            }
        }
        if prune_room {
            rooms.remove(room_key);
        }
        removed
    }

    fn evict_expired_locked(
        room_key: &str,
        room_state: &mut RoomState,
        ttl: u64,
        now_sec: u64,
    ) -> Vec<String> {
        let expired: Vec<String> = room_state
            .members
            .iter()
            .filter(|(_, t)| now_sec.saturating_sub(t.member.updated_at_sec) >= ttl)
            .map(|(k, _)| k.clone())
            .collect();
        for member_key in &expired {
            room_state.members.remove(member_key);
            let _ = room_state
                .bus
                .send(EphemeralWsFrame::presence_leave(room_key, member_key));
        }
        expired
    }

    /// Evicts TTL-expired members in a single room, emitting `presence_leave` for each.
    pub fn evict_expired_in_room(&self, room: &str, now_sec: u64) -> Vec<String> {
        let room_key = room.trim();
        let mut rooms = self.rooms.write().unwrap();
        let mut evicted = Vec::new();
        let mut prune_room = false;
        if let Some(room_state) = rooms.get_mut(room_key) {
            evicted = Self::evict_expired_locked(room_key, room_state, self.presence_ttl_sec, now_sec);
            if room_state.members.is_empty() && room_state.bus.receiver_count() == 0 {
                prune_room = true;
            }
        }
        if prune_room {
            rooms.remove(room_key);
        }
        evicted
    }

    /// Evicts TTL-expired members across all rooms, emitting `presence_leave` for each.
    pub fn evict_expired_presence(&self, now_sec: u64) -> Vec<(String, String)> {
        let mut rooms = self.rooms.write().unwrap();
        let mut all_evicted = Vec::new();
        let mut empty_rooms = Vec::new();
        for (room_key, room_state) in rooms.iter_mut() {
            let evicted =
                Self::evict_expired_locked(room_key, room_state, self.presence_ttl_sec, now_sec);
            for m in evicted {
                all_evicted.push((room_key.clone(), m));
            }
            if room_state.members.is_empty() && room_state.bus.receiver_count() == 0 {
                empty_rooms.push(room_key.clone());
            }
        }
        for room_key in empty_rooms {
            rooms.remove(&room_key);
        }
        all_evicted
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
        let capacity = self.room_channel_capacity;
        let room_state = rooms
            .entry(room_key.to_string())
            .or_insert_with(|| RoomState::new(capacity));
        if !room_state.members.contains_key(member_key)
            && room_state.members.len() >= self.max_members_per_room
        {
            return Err(format!(
                "Room '{room_key}' exceeded max_members_per_room ({})",
                self.max_members_per_room
            ));
        }
        let is_new = !room_state.members.contains_key(member_key);
        room_state.members.insert(
            member_key.to_string(),
            TrackedMember {
                member: PresenceMember {
                    member_id: member_key.to_string(),
                    state: state.clone(),
                    updated_at_sec: now_sec,
                },
                connection_id: None,
            },
        );
        let frame = if is_new {
            EphemeralWsFrame::presence_join(room_key, member_key, state)
        } else {
            EphemeralWsFrame::presence_update(room_key, member_key, state)
        };
        let _ = room_state.bus.send(frame);
        Ok(room_state.members.len())
    }

    pub fn list_presence(&self, room: &str, now_sec: u64) -> Vec<PresenceMember> {
        let room_key = room.trim();
        let mut rooms = self.rooms.write().unwrap();
        let Some(room_state) = rooms.get_mut(room_key) else {
            return Vec::new();
        };
        Self::evict_expired_locked(room_key, room_state, self.presence_ttl_sec, now_sec);
        let members = room_state
            .members
            .values()
            .map(|t| t.member.clone())
            .collect();
        if room_state.members.is_empty() && room_state.bus.receiver_count() == 0 {
            rooms.remove(room_key);
        }
        members
    }

    pub fn broadcast(
        &self,
        room: &str,
        event: &str,
        sender: &str,
        payload: Value,
    ) -> Result<EphemeralBroadcastEnvelope, String> {
        let room_key = room.trim();
        let event_key = event.trim();
        let sender_key = sender.trim();
        if room_key.is_empty() || event_key.is_empty() {
            return Err("room and event must be non-empty".into());
        }
        let payload_bytes = serde_json::to_vec(&payload)
            .map(|v| v.len())
            .unwrap_or(usize::MAX);
        if payload_bytes > self.max_message_bytes {
            return Err(format!(
                "Payload exceeds max_message_bytes ({})",
                self.max_message_bytes
            ));
        }
        let env = EphemeralBroadcastEnvelope {
            room: room_key.into(),
            event: event_key.into(),
            sender: sender_key.into(),
            payload: payload.clone(),
            ephemeral: true,
            verifiable: false,
            trust_tier: "OPAQUE".into(),
        };
        let frame = EphemeralWsFrame::broadcast(room_key, event_key, sender_key, payload);
        let rooms = self.rooms.read().unwrap();
        if let Some(room_state) = rooms.get(room_key) {
            let _ = room_state.bus.send(frame);
        }
        Ok(env)
    }
}

// ---------------------------------------------------------------------------
// 4b. Inbound External-Attestation Webhook Bridge (Stripe / Courier / Fiat)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboundWebhookProvider {
    pub provider_id: String,
    pub signing_secret: String,
    /// `"stripe-v1"` (`Stripe-Signature: t=<ts>,v1=<hex>`) or `"hmac-sha256"` (`X-Muabase-Signature: sha256=<hex>`).
    #[serde(default = "default_signature_scheme")]
    pub signature_scheme: String,
    #[serde(default = "default_inbound_target_service")]
    pub target_service: String,
    #[serde(default = "default_inbound_target_action")]
    pub target_action: String,
    #[serde(default = "default_replay_window_sec")]
    pub replay_window_sec: u64,
}

fn default_signature_scheme() -> String {
    "hmac-sha256".into()
}

fn default_inbound_target_service() -> String {
    "payrails".into()
}

fn default_inbound_target_action() -> String {
    "confirmSettlement".into()
}

fn default_replay_window_sec() -> u64 {
    300
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboundAttestationReceipt {
    pub provider_id: String,
    pub event_id: String,
    pub event_type: String,
    pub external_ref_id: Option<String>,
    /// Deterministic 0x-prefixed 32-byte SHA-256 commitment over the verified webhook payload (zero PII).
    pub settlement_proof_hash: String,
    pub target_service: String,
    pub target_action: String,
    pub received_at_sec: u64,
    pub trust_tier: String,
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn verify_stripe_v1_signature(
    secret: &str,
    header_val: &str,
    raw_body: &[u8],
    now_sec: u64,
    replay_window_sec: u64,
) -> Result<(), String> {
    let mut timestamp: Option<u64> = None;
    let mut v1_sigs: Vec<&str> = Vec::new();
    for part in header_val.split(',') {
        let trimmed = part.trim();
        if let Some(t_str) = trimmed.strip_prefix("t=") {
            timestamp = t_str.parse::<u64>().ok();
        } else if let Some(v1) = trimmed.strip_prefix("v1=") {
            v1_sigs.push(v1.trim());
        }
    }
    let ts = timestamp.ok_or_else(|| "Missing or invalid 't=' timestamp in Stripe-Signature".to_string())?;
    if v1_sigs.is_empty() {
        return Err("Missing 'v1=' digest in Stripe-Signature".into());
    }
    let skew = now_sec.abs_diff(ts);
    if skew > replay_window_sec {
        return Err(format!(
            "Stripe-Signature timestamp outside replay window ({skew}s > {replay_window_sec}s)"
        ));
    }
    let mut signed_payload = Vec::with_capacity(32 + raw_body.len());
    signed_payload.extend_from_slice(ts.to_string().as_bytes());
    signed_payload.push(b'.');
    signed_payload.extend_from_slice(raw_body);
    let expected_hex = to_hex(&hmac_sha256(secret.as_bytes(), &signed_payload));
    if v1_sigs
        .iter()
        .any(|cand| constant_time_eq(cand.to_ascii_lowercase().as_bytes(), expected_hex.as_bytes()))
    {
        Ok(())
    } else {
        Err("Stripe-Signature HMAC verification failed".into())
    }
}

fn verify_hmac_sha256_signature(
    secret: &str,
    header_val: &str,
    raw_body: &[u8],
) -> Result<(), String> {
    let provided = header_val
        .trim()
        .strip_prefix("sha256=")
        .unwrap_or_else(|| header_val.trim())
        .to_ascii_lowercase();
    let expected_hex = to_hex(&hmac_sha256(secret.as_bytes(), raw_body));
    if constant_time_eq(provided.as_bytes(), expected_hex.as_bytes()) {
        Ok(())
    } else {
        Err("HMAC-SHA256 webhook signature verification failed".into())
    }
}

/// Verifies inbound external provider webhooks (Stripe Connect, shipping couriers, etc.)
/// and records zero-PII `ATTESTED` settlement receipts ready for `payrails::confirmSettlement`.
#[derive(Default)]
pub struct InboundWebhookBridge {
    providers: BTreeMap<String, InboundWebhookProvider>,
    seen_events: BTreeSet<String>,
    receipts: Vec<InboundAttestationReceipt>,
}

impl InboundWebhookBridge {
    pub fn register_provider(&mut self, provider: InboundWebhookProvider) -> Result<(), String> {
        let id = provider.provider_id.trim();
        if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            return Err("providerId must be non-empty alphanumeric/hyphen/underscore".into());
        }
        if provider.signing_secret.len() < 16 {
            return Err("signingSecret must be at least 16 bytes".into());
        }
        if provider.signature_scheme != "stripe-v1" && provider.signature_scheme != "hmac-sha256" {
            return Err("signatureScheme must be 'stripe-v1' or 'hmac-sha256'".into());
        }
        self.providers.insert(id.to_string(), provider);
        Ok(())
    }

    pub fn ingest_webhook(
        &mut self,
        provider_id: &str,
        signature_header: &str,
        raw_body: &[u8],
        now_sec: u64,
    ) -> Result<(InboundAttestationReceipt, bool), (StatusCode, String)> {
        let provider = self.providers.get(provider_id).ok_or_else(|| {
            (
                StatusCode::NOT_FOUND,
                format!("Unknown inbound webhook provider '{provider_id}'"),
            )
        })?;

        match provider.signature_scheme.as_str() {
            "stripe-v1" => verify_stripe_v1_signature(
                &provider.signing_secret,
                signature_header,
                raw_body,
                now_sec,
                provider.replay_window_sec,
            )
            .map_err(|e| (StatusCode::UNAUTHORIZED, e))?,
            _ => verify_hmac_sha256_signature(&provider.signing_secret, signature_header, raw_body)
                .map_err(|e| (StatusCode::UNAUTHORIZED, e))?,
        }

        let parsed: Value = serde_json::from_slice(raw_body)
            .map_err(|e| (StatusCode::BAD_REQUEST, format!("Invalid JSON webhook body: {e}")))?;
        let raw_body_hash = to_hex(&sha256_bytes(raw_body));
        let event_id = parsed
            .get("id")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("evt_{}", &raw_body_hash[..24]));
        let event_type = parsed
            .get("type")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "external.event".into());
        let external_ref_id = parsed
            .get("data")
            .and_then(|d| d.get("object"))
            .and_then(|o| o.get("id"))
            .and_then(|v| v.as_str())
            .or_else(|| parsed.get("externalRefId").and_then(|v| v.as_str()))
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let dedup_key = format!("{provider_id}:{event_id}");
        if !self.seen_events.insert(dedup_key) {
            if let Some(existing) = self
                .receipts
                .iter()
                .find(|r| r.provider_id == provider_id && r.event_id == event_id)
                .cloned()
            {
                return Ok((existing, true));
            }
        }

        let proof_preimage = format!(
            "mua-edge.inbound.v1:{provider_id}:{event_id}:{raw_body_hash}"
        );
        let settlement_proof_hash = format!("0x{}", to_hex(&sha256_bytes(proof_preimage.as_bytes())));
        let receipt = InboundAttestationReceipt {
            provider_id: provider_id.to_string(),
            event_id,
            event_type,
            external_ref_id,
            settlement_proof_hash,
            target_service: provider.target_service.clone(),
            target_action: provider.target_action.clone(),
            received_at_sec: now_sec,
            trust_tier: "ATTESTED".into(),
        };
        self.receipts.push(receipt.clone());
        Ok((receipt, false))
    }

    pub fn list_receipts(&self, provider_filter: Option<&str>) -> Vec<InboundAttestationReceipt> {
        self.receipts
            .iter()
            .filter(|r| provider_filter.map(|p| r.provider_id == p).unwrap_or(true))
            .cloned()
            .collect()
    }
}

// ---------------------------------------------------------------------------
// 5. Axum HTTP Router for mua-edge
// ---------------------------------------------------------------------------

pub struct EdgeState {
    pub realtime: PresenceBroadcastHub,
    pub webhooks: Mutex<WebhookEngine>,
    pub inbound_webhooks: Mutex<InboundWebhookBridge>,
    pub retry_queue: Mutex<WebhookRetryQueue>,
    pub cron: Mutex<CronScheduler>,
    pub email_endpoint: Option<String>,
    pub s3_credentials: Option<S3ServerCredentials>,
}

impl Default for EdgeState {
    fn default() -> Self {
        Self {
            realtime: PresenceBroadcastHub::new(256, 512, 30),
            webhooks: Mutex::new(WebhookEngine::from_snapshot(ArtRoot::empty(), 0)),
            inbound_webhooks: Mutex::new(InboundWebhookBridge::default()),
            retry_queue: Mutex::new(WebhookRetryQueue::default()),
            cron: Mutex::new(CronScheduler::default()),
            email_endpoint: None,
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

async fn webhook_stats_handler(State(state): State<Arc<EdgeState>>) -> Json<Value> {
    let delivered = state.webhooks.lock().unwrap().delivered_count();
    let rq = state.retry_queue.lock().unwrap();
    Json(json!({
        "deliveredCount": delivered,
        "pendingRetries": rq.pending_count(),
        "deadLetterCount": rq.dead_letter_count(),
        "trustTier": "AUDITABLE",
    }))
}

async fn register_cron_job_handler(
    State(state): State<Arc<EdgeState>>,
    Json(job): Json<CronJob>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let id = job.id.clone();
    state
        .cron
        .lock()
        .unwrap()
        .add_job(job)
        .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    Ok(Json(json!({ "registered": true, "id": id, "trustTier": "OUTER_EDGE" })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EmailDispatchRequest {
    template_id: String,
    recipient_commitment_hex: String,
    provider: String,
    event_id: String,
}

async fn dispatch_email_handler(
    State(state): State<Arc<EdgeState>>,
    Json(req): Json<EmailDispatchRequest>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let envelope = build_email_dispatch_envelope(
        &req.template_id,
        &req.recipient_commitment_hex,
        &req.provider,
        &req.event_id,
    )
    .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    let mut delivered = false;
    if let Some(endpoint) = state.email_endpoint.as_deref() {
        dispatch_email_envelope(endpoint, &envelope, Duration::from_secs(5))
            .await
            .map_err(|e| (StatusCode::BAD_GATEWAY, e))?;
        delivered = true;
    }
    Ok(Json(json!({
        "delivered": delivered,
        "envelope": envelope,
    })))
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RealtimeWsQuery {
    room: String,
    member_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum InboundWsFrame {
    PresenceUpdate {
        state: Value,
    },
    Broadcast {
        event: String,
        payload: Value,
    },
    Heartbeat {
        #[serde(default)]
        state: Option<Value>,
    },
}

struct PresenceLeaveGuard {
    state: Arc<EdgeState>,
    room: String,
    member_id: String,
    connection_id: u64,
}

impl Drop for PresenceLeaveGuard {
    fn drop(&mut self) {
        self.state
            .realtime
            .leave_ws_member(&self.room, &self.member_id, self.connection_id);
    }
}

async fn realtime_ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<Arc<EdgeState>>,
    Query(q): Query<RealtimeWsQuery>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let room = q.room.trim().to_string();
    let member_id = q.member_id.trim().to_string();
    if room.is_empty() || member_id.is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            "room and memberId query parameters must be non-empty".into(),
        ));
    }
    state
        .realtime
        .check_join_capacity(&room, &member_id)
        .map_err(|e| (StatusCode::TOO_MANY_REQUESTS, e))?;

    // Hard socket-level memory ceiling (2x configured max_message_bytes, at least 64 KiB)
    // so oversized inbound frames can be cleanly rejected with an OPAQUE error frame without
    // allowing unbounded memory allocation on gigantic frames.
    let hard_frame_cap = state
        .realtime
        .max_message_bytes()
        .saturating_mul(2)
        .max(64 * 1024);

    Ok(ws
        .max_message_size(hard_frame_cap)
        .max_frame_size(hard_frame_cap)
        .on_upgrade(move |socket| handle_realtime_ws(socket, state, room, member_id)))
}

async fn handle_realtime_ws(
    socket: WebSocket,
    state: Arc<EdgeState>,
    room: String,
    member_id: String,
) {
    let (mut ws_tx, mut ws_rx) = socket.split();
    let (conn_id, room_rx) = match state.realtime.join_ws_member(
        &room,
        &member_id,
        json!({}),
        current_unix_sec(),
    ) {
        Ok(res) => res,
        Err(err) => {
            let err_frame = EphemeralWsFrame::error(&room, err);
            if let Ok(text) = serde_json::to_string(&err_frame) {
                let _ = ws_tx.send(Message::Text(text)).await;
            }
            let _ = ws_tx.send(Message::Close(None)).await;
            return;
        }
    };

    let _leave_guard = PresenceLeaveGuard {
        state: state.clone(),
        room: room.clone(),
        member_id: member_id.clone(),
        connection_id: conn_id,
    };

    // Move `room_rx` into an inner block so it drops BEFORE `_leave_guard`, allowing
    // `leave_ws_member` to observe `receiver_count() == 0` and immediately prune empty rooms.
    let mut room_rx = room_rx;
    {
        let max_bytes = state.realtime.max_message_bytes();
        let sweep_secs = (state.realtime.presence_ttl_sec() / 2).clamp(1, 10);
        let mut ttl_interval = tokio::time::interval(Duration::from_secs(sweep_secs));
        ttl_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        // Consume the immediate first tick so we don't sweep at t=0.
        ttl_interval.tick().await;

        loop {
            tokio::select! {
                biased;
                recv = room_rx.recv() => {
                    match recv {
                        Ok(frame) => {
                            if let Ok(text) = serde_json::to_string(&frame) {
                                if ws_tx.send(Message::Text(text)).await.is_err() {
                                    break;
                                }
                            }
                        }
                        Err(broadcast::error::RecvError::Lagged(skipped)) => {
                            let notice = EphemeralWsFrame::error(
                                &room,
                                format!("Dropped {skipped} lagged ephemeral frames"),
                            );
                            if let Ok(text) = serde_json::to_string(&notice) {
                                if ws_tx.send(Message::Text(text)).await.is_err() {
                                    break;
                                }
                            }
                        }
                        Err(broadcast::error::RecvError::Closed) => break,
                    }
                }
                incoming = ws_rx.next() => {
                    match incoming {
                        Some(Ok(Message::Text(text))) => {
                            if text.len() > max_bytes {
                                let err_frame = EphemeralWsFrame::error(
                                    &room,
                                    format!("Message exceeds max_message_bytes ({max_bytes})"),
                                );
                                if let Ok(raw) = serde_json::to_string(&err_frame) {
                                    if ws_tx.send(Message::Text(raw)).await.is_err() {
                                        break;
                                    }
                                }
                                continue;
                            }
                            match serde_json::from_str::<InboundWsFrame>(&text) {
                                Ok(InboundWsFrame::PresenceUpdate { state: new_state }) => {
                                    if let Err(err) = state.realtime.update_ws_presence(
                                        &room,
                                        &member_id,
                                        conn_id,
                                        new_state,
                                        current_unix_sec(),
                                    ) {
                                        let err_frame = EphemeralWsFrame::error(&room, err);
                                        if let Ok(raw) = serde_json::to_string(&err_frame) {
                                            if ws_tx.send(Message::Text(raw)).await.is_err() {
                                                break;
                                            }
                                        }
                                    }
                                }
                                Ok(InboundWsFrame::Heartbeat { state: maybe_state }) => {
                                    if let Err(err) = state.realtime.heartbeat_ws_presence(
                                        &room,
                                        &member_id,
                                        conn_id,
                                        maybe_state,
                                        current_unix_sec(),
                                    ) {
                                        let err_frame = EphemeralWsFrame::error(&room, err);
                                        if let Ok(raw) = serde_json::to_string(&err_frame) {
                                            if ws_tx.send(Message::Text(raw)).await.is_err() {
                                                break;
                                            }
                                        }
                                    }
                                }
                                Ok(InboundWsFrame::Broadcast { event, payload }) => {
                                    let _ = state.realtime.heartbeat_ws_presence(
                                        &room,
                                        &member_id,
                                        conn_id,
                                        None,
                                        current_unix_sec(),
                                    );
                                    if let Err(err) = state.realtime.broadcast(
                                        &room,
                                        &event,
                                        &member_id,
                                        payload,
                                    ) {
                                        let err_frame = EphemeralWsFrame::error(&room, err);
                                        if let Ok(raw) = serde_json::to_string(&err_frame) {
                                            if ws_tx.send(Message::Text(raw)).await.is_err() {
                                                break;
                                            }
                                        }
                                    }
                                }
                                Err(err) => {
                                    let err_frame = EphemeralWsFrame::error(
                                        &room,
                                        format!("Invalid ephemeral frame: {err}"),
                                    );
                                    if let Ok(raw) = serde_json::to_string(&err_frame) {
                                        if ws_tx.send(Message::Text(raw)).await.is_err() {
                                            break;
                                        }
                                    }
                                }
                            }
                        }
                        Some(Ok(Message::Binary(bin))) => {
                            let msg = if bin.len() > max_bytes {
                                format!("Message exceeds max_message_bytes ({max_bytes})")
                            } else {
                                "Binary frames are not supported; send UTF-8 JSON text frames".into()
                            };
                            let err_frame = EphemeralWsFrame::error(&room, msg);
                            if let Ok(raw) = serde_json::to_string(&err_frame) {
                                if ws_tx.send(Message::Text(raw)).await.is_err() {
                                    break;
                                }
                            }
                        }
                        Some(Ok(Message::Ping(data))) => {
                            let _ = state.realtime.heartbeat_ws_presence(
                                &room,
                                &member_id,
                                conn_id,
                                None,
                                current_unix_sec(),
                            );
                            if ws_tx.send(Message::Pong(data)).await.is_err() {
                                break;
                            }
                        }
                        Some(Ok(Message::Pong(_))) => {
                            let _ = state.realtime.heartbeat_ws_presence(
                                &room,
                                &member_id,
                                conn_id,
                                None,
                                current_unix_sec(),
                            );
                        }
                        Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                    }
                }
                _ = ttl_interval.tick() => {
                    let evicted = state.realtime.evict_expired_in_room(&room, current_unix_sec());
                    if evicted.iter().any(|m| m == &member_id) {
                        break;
                    }
                }
            }
        }
    }
    drop(room_rx);
}

#[derive(Deserialize)]
struct InboundReceiptsQuery {
    provider: Option<String>,
}

async fn register_inbound_provider_handler(
    State(state): State<Arc<EdgeState>>,
    Json(provider): Json<InboundWebhookProvider>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let id = provider.provider_id.clone();
    let scheme = provider.signature_scheme.clone();
    state
        .inbound_webhooks
        .lock()
        .unwrap()
        .register_provider(provider)
        .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    Ok(Json(json!({
        "registered": true,
        "providerId": id,
        "signatureScheme": scheme,
        "trustTier": "ATTESTED",
    })))
}

async fn ingest_inbound_webhook_handler(
    State(state): State<Arc<EdgeState>>,
    Path(provider_id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, (StatusCode, String)> {
    let sig_header = headers
        .get("stripe-signature")
        .or_else(|| headers.get("x-muabase-signature"))
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let now_sec = current_unix_sec();
    let (receipt, duplicate) = state
        .inbound_webhooks
        .lock()
        .unwrap()
        .ingest_webhook(&provider_id, sig_header, &body, now_sec)?;
    Ok(Json(json!({
        "accepted": true,
        "duplicate": duplicate,
        "receipt": receipt,
    })))
}

async fn list_inbound_receipts_handler(
    State(state): State<Arc<EdgeState>>,
    Query(q): Query<InboundReceiptsQuery>,
) -> Json<Value> {
    let receipts = state
        .inbound_webhooks
        .lock()
        .unwrap()
        .list_receipts(q.provider.as_deref());
    Json(json!({
        "receipts": receipts,
        "trustTier": "ATTESTED",
    }))
}

pub fn build_edge_router(state: Arc<EdgeState>) -> Router {
    Router::new()
        .route("/edge/status", get(edge_status_handler))
        .route("/edge/presign", post(presign_handler))
        .route("/edge/webhooks/subscriptions", post(register_webhook_handler))
        .route("/edge/webhooks/stats", get(webhook_stats_handler))
        .route(
            "/edge/webhooks/inbound/providers",
            post(register_inbound_provider_handler),
        )
        .route(
            "/edge/webhooks/inbound/receipts",
            get(list_inbound_receipts_handler),
        )
        .route(
            "/edge/webhooks/inbound/:provider",
            post(ingest_inbound_webhook_handler),
        )
        .route("/edge/cron/jobs", post(register_cron_job_handler))
        .route("/edge/email/dispatch", post(dispatch_email_handler))
        .route(
            "/edge/realtime/presence",
            get(presence_handler).post(track_presence_handler),
        )
        .route("/edge/realtime/broadcast", post(broadcast_handler))
        .route("/edge/realtime/ws", get(realtime_ws_handler))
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

        // 4. Isolated OPAQUE presence & broadcast hub (per-room channel)
        let hub = PresenceBroadcastHub::new(4, 2, 30);
        let mut rx = hub.subscribe_room("doc-1").unwrap();
        assert_eq!(hub.track_presence("doc-1", "alice", json!({"cursor": 12}), 100).unwrap(), 1);
        let join_frame = rx.try_recv().unwrap();
        assert_eq!(join_frame.frame_type, "presence_join");
        assert!(join_frame.ephemeral && !join_frame.verifiable && join_frame.trust_tier == "OPAQUE");
        assert_eq!(hub.list_presence("doc-1", 120).len(), 1);
        assert_eq!(hub.list_presence("doc-1", 131).len(), 0); // expired after 30s TTL
        let leave_frame = rx.try_recv().unwrap();
        assert_eq!(leave_frame.frame_type, "presence_leave");
        assert_eq!(leave_frame.member_id.as_deref(), Some("alice"));

        let msg = hub.broadcast("doc-1", "typing", "alice", json!({"active": true})).unwrap();
        assert!(msg.ephemeral);
        assert!(!msg.verifiable);
        assert_eq!(msg.trust_tier, "OPAQUE");
        let received = rx.try_recv().unwrap();
        assert_eq!(received.frame_type, "broadcast");
        assert_eq!(received.event.as_deref(), Some("typing"));
        assert!(received.ephemeral && !received.verifiable && received.trust_tier == "OPAQUE");
    }

    #[tokio::test]
    async fn given_edge_router_when_presign_or_presence_called_then_server_creds_and_opaque_tags_enforced() {
        let state = Arc::new(EdgeState {
            realtime: PresenceBroadcastHub::new(8, 8, 30),
            webhooks: Mutex::new(WebhookEngine::from_snapshot(ArtRoot::empty(), 0)),
            inbound_webhooks: Mutex::new(InboundWebhookBridge::default()),
            retry_queue: Mutex::new(WebhookRetryQueue::default()),
            cron: Mutex::new(CronScheduler::default()),
            email_endpoint: None,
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

    #[test]
    fn given_stripe_v1_and_hmac_inbound_webhooks_when_verified_then_attested_receipts_deduplicate_and_bad_sigs_reject() {
        let mut bridge = InboundWebhookBridge::default();
        let stripe_secret = "whsec_test_stripe_secret_2026";
        bridge
            .register_provider(InboundWebhookProvider {
                provider_id: "stripe-connect".into(),
                signing_secret: stripe_secret.into(),
                signature_scheme: "stripe-v1".into(),
                target_service: "payrails".into(),
                target_action: "confirmSettlement".into(),
                replay_window_sec: 300,
            })
            .unwrap();

        let payload = br#"{"id":"evt_123","type":"payment_intent.succeeded","data":{"object":{"id":"pi_999"}}}"#;
        let ts = 1_766_880_000u64;
        let mut signed = Vec::new();
        signed.extend_from_slice(ts.to_string().as_bytes());
        signed.push(b'.');
        signed.extend_from_slice(payload);
        let sig_hex = to_hex(&hmac_sha256(stripe_secret.as_bytes(), &signed));
        let header = format!("t={ts},v1={sig_hex}");

        // Valid Stripe v1 webhook produces ATTESTED receipt
        let (receipt, dup) = bridge
            .ingest_webhook("stripe-connect", &header, payload, ts + 5)
            .unwrap();
        assert!(!dup);
        assert_eq!(receipt.provider_id, "stripe-connect");
        assert_eq!(receipt.event_id, "evt_123");
        assert_eq!(receipt.external_ref_id.as_deref(), Some("pi_999"));
        assert_eq!(receipt.target_service, "payrails");
        assert_eq!(receipt.target_action, "confirmSettlement");
        assert_eq!(receipt.trust_tier, "ATTESTED");
        assert!(receipt.settlement_proof_hash.starts_with("0x"));
        assert_eq!(receipt.settlement_proof_hash.len(), 66);

        // Idempotent replay returns identical receipt with duplicate=true
        let (receipt2, dup2) = bridge
            .ingest_webhook("stripe-connect", &header, payload, ts + 10)
            .unwrap();
        assert!(dup2);
        assert_eq!(receipt2.settlement_proof_hash, receipt.settlement_proof_hash);
        assert_eq!(bridge.list_receipts(Some("stripe-connect")).len(), 1);

        // Stale timestamp outside replay window fails 401
        let stale = bridge.ingest_webhook("stripe-connect", &header, payload, ts + 600);
        assert_eq!(stale.unwrap_err().0, StatusCode::UNAUTHORIZED);

        // Tampered signature fails 401
        let bad = bridge.ingest_webhook("stripe-connect", "t=1766880000,v1=deadbeef", payload, ts + 5);
        assert_eq!(bad.unwrap_err().0, StatusCode::UNAUTHORIZED);

        // Generic HMAC-SHA256 courier webhook
        let courier_secret = "courier-webhook-secret-2026";
        bridge
            .register_provider(InboundWebhookProvider {
                provider_id: "courier".into(),
                signing_secret: courier_secret.into(),
                signature_scheme: "hmac-sha256".into(),
                target_service: "staged-tx".into(),
                target_action: "confirmDelivery".into(),
                replay_window_sec: 300,
            })
            .unwrap();
        let courier_body = br#"{"id":"deliv_42","type":"courier.delivered","externalRefId":"pkg_77"}"#;
        let courier_sig = format!(
            "sha256={}",
            to_hex(&hmac_sha256(courier_secret.as_bytes(), courier_body))
        );
        let (c_rec, c_dup) = bridge
            .ingest_webhook("courier", &courier_sig, courier_body, ts + 15)
            .unwrap();
        assert!(!c_dup);
        assert_eq!(c_rec.external_ref_id.as_deref(), Some("pkg_77"));
        assert_eq!(bridge.list_receipts(None).len(), 2);
    }
}
