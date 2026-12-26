//! Commit-verified outbound HTTP webhook delivery, persistent on-disk retry queue +
//! dead-letter log, SSE `veritrie.diff_proof.v1` tailer, and cron/zero-PII email worker.

use crate::{
    build_email_dispatch_envelope, parse_sse_diff_proof_frame, EdgeState, EmailDispatchEnvelope,
    WebhookDelivery,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use veritrie::{
    hex_to_bytes, hex_to_checksum, AnchoredDiffProof, BlockHeaderAnchor, DiffMutation, DiffOp,
    DiffProof, DiffProofChild, DiffProofNode, DiffProofNodeKind, ValueTag,
};

pub fn current_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn current_unix_sec_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

// ---------------------------------------------------------------------------
// 1. JSON Parser for `veritrie.diff_proof.v1` -> `AnchoredDiffProof`
// ---------------------------------------------------------------------------

fn parse_diff_node_value(v: &Value) -> Result<DiffProofNode, String> {
    let kind_str = v
        .get("kind")
        .and_then(Value::as_str)
        .ok_or_else(|| "diff_proof node missing 'kind'".to_string())?;
    let kind = match kind_str {
        "empty" => DiffProofNodeKind::Empty,
        "leaf" => DiffProofNodeKind::Leaf,
        "opaque" => DiffProofNodeKind::Opaque,
        "split" => DiffProofNodeKind::Split,
        other => return Err(format!("unknown diff_proof node kind '{other}'")),
    };
    let edge_prefix = match v.get("edgePrefixHex").and_then(Value::as_str) {
        Some(h) if !h.is_empty() => {
            hex_to_bytes(h).ok_or_else(|| "invalid edgePrefixHex in diff_proof node".to_string())?
        }
        _ => Vec::new(),
    };
    let core_hash = match v.get("coreHash").and_then(Value::as_str) {
        Some(h) if !h.is_empty() => {
            hex_to_checksum(h).ok_or_else(|| "invalid coreHash in diff_proof node".to_string())?
        }
        _ => [0u8; 32],
    };
    let has_terminal = v
        .get("hasTerminal")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let terminal_hash = match v.get("terminalHash").and_then(Value::as_str) {
        Some(h) if !h.is_empty() => hex_to_checksum(h)
            .ok_or_else(|| "invalid terminalHash in diff_proof node".to_string())?,
        _ => [0u8; 32],
    };
    let mut children = Vec::new();
    if let Some(arr) = v.get("children").and_then(Value::as_array) {
        for ch in arr {
            let branch_byte = ch
                .get("branchByte")
                .and_then(Value::as_u64)
                .ok_or_else(|| "diff_proof child missing branchByte".to_string())?
                as u8;
            let node_val = ch
                .get("node")
                .ok_or_else(|| "diff_proof child missing node".to_string())?;
            children.push(DiffProofChild {
                branch_byte,
                node: Box::new(parse_diff_node_value(node_val)?),
            });
        }
    }
    Ok(DiffProofNode {
        kind,
        edge_prefix,
        core_hash,
        has_terminal,
        terminal_hash,
        children,
    })
}

/// Parses a `veritrie.diff_proof.v1` JSON string emitted by `muanode` into `AnchoredDiffProof`.
pub fn parse_anchored_diff_proof_json(raw: &str) -> Result<AnchoredDiffProof, String> {
    let v: Value =
        serde_json::from_str(raw).map_err(|e| format!("invalid diff_proof JSON: {e}"))?;
    let version = v
        .get("version")
        .and_then(Value::as_str)
        .ok_or_else(|| "diff_proof missing 'version'".to_string())?
        .to_string();

    let anchor_val = v
        .get("anchor")
        .ok_or_else(|| "diff_proof missing 'anchor'".to_string())?;
    let block_num = anchor_val
        .get("blockNum")
        .and_then(Value::as_u64)
        .ok_or_else(|| "diff_proof anchor missing 'blockNum'".to_string())? as u32;
    let block_id = anchor_val
        .get("blockId")
        .and_then(Value::as_str)
        .ok_or_else(|| "diff_proof anchor missing 'blockId'".to_string())?
        .to_string();
    let producer = anchor_val
        .get("producer")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let state_root_hex = anchor_val
        .get("stateRoot")
        .and_then(Value::as_str)
        .ok_or_else(|| "diff_proof anchor missing 'stateRoot'".to_string())?;
    let state_root = hex_to_checksum(state_root_hex)
        .ok_or_else(|| "invalid stateRoot hex in diff_proof anchor".to_string())?;
    let header_signature = anchor_val
        .get("headerSignature")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    let proof_val = v
        .get("proof")
        .ok_or_else(|| "diff_proof missing 'proof'".to_string())?;
    let pre_state_root_hex = proof_val
        .get("preStateRoot")
        .and_then(Value::as_str)
        .ok_or_else(|| "diff_proof proof missing 'preStateRoot'".to_string())?;
    let pre_state_root = hex_to_checksum(pre_state_root_hex)
        .ok_or_else(|| "invalid preStateRoot hex in diff_proof".to_string())?;
    let pre_skeleton = match proof_val.get("preSkeleton") {
        Some(sk) => parse_diff_node_value(sk)?,
        None => DiffProofNode::default(),
    };

    let raw_mutations = proof_val
        .get("mutations")
        .and_then(Value::as_array)
        .ok_or_else(|| "diff_proof proof missing 'mutations'".to_string())?;
    let mut mutations = Vec::with_capacity(raw_mutations.len());
    for m in raw_mutations {
        let op = match m.get("op").and_then(Value::as_str) {
            Some("upsert") => DiffOp::Upsert,
            Some("remove") => DiffOp::Remove,
            other => return Err(format!("unknown mutation op '{other:?}'")),
        };
        let key_hex = m
            .get("keyHex")
            .and_then(Value::as_str)
            .ok_or_else(|| "mutation missing 'keyHex'".to_string())?;
        let key = hex_to_bytes(key_hex).ok_or_else(|| "invalid mutation keyHex".to_string())?;
        let value_tag = match m.get("valueTag").and_then(Value::as_u64).unwrap_or(0) {
            0 => ValueTag::Bytes,
            1 => ValueTag::Subtree,
            _ => ValueTag::Bytes,
        };
        let value_redacted = m
            .get("valueRedacted")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let value = match m.get("valueHex").and_then(Value::as_str) {
            Some(h) if !h.is_empty() => {
                hex_to_bytes(h).ok_or_else(|| "invalid mutation valueHex".to_string())?
            }
            _ => Vec::new(),
        };
        let entry_hash = match m.get("entryHash").and_then(Value::as_str) {
            Some(h) if !h.is_empty() => {
                hex_to_checksum(h).ok_or_else(|| "invalid mutation entryHash".to_string())?
            }
            _ => [0u8; 32],
        };
        mutations.push(DiffMutation {
            op,
            key,
            value_tag,
            value,
            value_redacted,
            entry_hash,
        });
    }

    Ok(AnchoredDiffProof {
        version,
        anchor: BlockHeaderAnchor {
            block_num,
            block_id,
            producer,
            state_root,
            header_signature,
        },
        proof: DiffProof {
            pre_state_root,
            pre_skeleton,
            mutations,
        },
    })
}

// ---------------------------------------------------------------------------
// 2. Persistent On-Disk Retry Queue + Dead-Letter Log (Exponential Backoff)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingWebhookDelivery {
    pub delivery: WebhookDelivery,
    pub attempts: u32,
    pub max_retries: u32,
    pub next_attempt_ms: u64,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadLetterWebhookRecord {
    pub delivery: WebhookDelivery,
    pub attempts: u32,
    pub max_retries: u32,
    pub failed_at_ms: u64,
    pub last_error: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RetryOutcome {
    Scheduled { attempts: u32, next_attempt_ms: u64 },
    DeadLettered { attempts: u32 },
}

pub struct WebhookRetryQueue {
    pending: Vec<PendingWebhookDelivery>,
    dead_letters: Vec<DeadLetterWebhookRecord>,
    base_backoff_ms: u64,
    retry_queue_path: Option<PathBuf>,
    dead_letter_path: Option<PathBuf>,
}

impl Default for WebhookRetryQueue {
    fn default() -> Self {
        Self::new(1_000)
    }
}

impl WebhookRetryQueue {
    pub fn new(base_backoff_ms: u64) -> Self {
        Self {
            pending: Vec::new(),
            dead_letters: Vec::new(),
            base_backoff_ms: base_backoff_ms.max(1),
            retry_queue_path: None,
            dead_letter_path: None,
        }
    }

    /// Attaches persistent on-disk files for the retry queue (rewritten on mutation)
    /// and dead-letter log (append-only JSONL), reloading any existing records.
    pub fn with_paths(
        mut self,
        retry_queue_path: PathBuf,
        dead_letter_path: PathBuf,
    ) -> Result<Self, String> {
        if retry_queue_path.exists() {
            let raw = std::fs::read_to_string(&retry_queue_path).map_err(|e| {
                format!(
                    "failed to read retry queue '{}': {e}",
                    retry_queue_path.display()
                )
            })?;
            for line in raw.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(item) = serde_json::from_str::<PendingWebhookDelivery>(trimmed) {
                    self.pending.push(item);
                }
            }
        }
        if dead_letter_path.exists() {
            let raw = std::fs::read_to_string(&dead_letter_path).map_err(|e| {
                format!(
                    "failed to read dead-letter log '{}': {e}",
                    dead_letter_path.display()
                )
            })?;
            for line in raw.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(rec) = serde_json::from_str::<DeadLetterWebhookRecord>(trimmed) {
                    self.dead_letters.push(rec);
                }
            }
        }
        self.retry_queue_path = Some(retry_queue_path);
        self.dead_letter_path = Some(dead_letter_path);
        Ok(self)
    }

    pub fn pending_count(&self) -> usize {
        self.pending.len()
    }

    pub fn dead_letter_count(&self) -> usize {
        self.dead_letters.len()
    }

    pub fn dead_letters(&self) -> &[DeadLetterWebhookRecord] {
        &self.dead_letters
    }

    fn persist_pending(&self) {
        if let Some(path) = &self.retry_queue_path {
            if let Some(parent) = path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let mut buf = String::new();
            for item in &self.pending {
                if let Ok(line) = serde_json::to_string(item) {
                    buf.push_str(&line);
                    buf.push('\n');
                }
            }
            let _ = std::fs::write(path, buf);
        }
    }

    fn append_dead_letter(&self, rec: &DeadLetterWebhookRecord) {
        if let Some(path) = &self.dead_letter_path {
            if let Some(parent) = path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
                if let Ok(line) = serde_json::to_string(rec) {
                    let _ = writeln!(f, "{line}");
                }
            }
        }
    }

    fn compute_backoff_ms(&self, attempts: u32) -> u64 {
        let shift = attempts.saturating_sub(1).min(10);
        self.base_backoff_ms.saturating_mul(1u64 << shift)
    }

    /// Records an initial failed delivery attempt (`attempts = 1`), either scheduling
    /// an exponential-backoff retry or moving immediately to the dead-letter log if `max_retries == 0`.
    pub fn enqueue_failed(
        &mut self,
        delivery: WebhookDelivery,
        max_retries: u32,
        now_ms: u64,
        error: String,
    ) -> RetryOutcome {
        self.record_attempt_failure(
            PendingWebhookDelivery {
                delivery,
                attempts: 0,
                max_retries,
                next_attempt_ms: now_ms,
                last_error: None,
            },
            now_ms,
            error,
        )
    }

    /// Records a failed attempt for a pending delivery. After `max_retries` retries
    /// (total failed attempts > `max_retries`), writes to the dead-letter log.
    pub fn record_attempt_failure(
        &mut self,
        mut item: PendingWebhookDelivery,
        now_ms: u64,
        error: String,
    ) -> RetryOutcome {
        item.attempts = item.attempts.saturating_add(1);
        item.last_error = Some(error.clone());
        if item.attempts > item.max_retries {
            let rec = DeadLetterWebhookRecord {
                delivery: item.delivery,
                attempts: item.attempts,
                max_retries: item.max_retries,
                failed_at_ms: now_ms,
                last_error: error,
            };
            self.append_dead_letter(&rec);
            self.dead_letters.push(rec);
            self.persist_pending();
            return RetryOutcome::DeadLettered {
                attempts: item.attempts,
            };
        }
        let delay = self.compute_backoff_ms(item.attempts);
        item.next_attempt_ms = now_ms.saturating_add(delay);
        let next_attempt_ms = item.next_attempt_ms;
        let attempts = item.attempts;
        self.pending.push(item);
        self.persist_pending();
        RetryOutcome::Scheduled {
            attempts,
            next_attempt_ms,
        }
    }

    /// Drains all pending deliveries whose `next_attempt_ms <= now_ms`.
    pub fn drain_due(&mut self, now_ms: u64) -> Vec<PendingWebhookDelivery> {
        let mut due = Vec::new();
        let mut remaining = Vec::with_capacity(self.pending.len());
        for item in self.pending.drain(..) {
            if item.next_attempt_ms <= now_ms {
                due.push(item);
            } else {
                remaining.push(item);
            }
        }
        self.pending = remaining;
        if !due.is_empty() {
            self.persist_pending();
        }
        due
    }
}

// ---------------------------------------------------------------------------
// 3. Zero-Dep Async HTTP/1.1 POST Client (Webhooks & Email Provider Endpoint)
// ---------------------------------------------------------------------------

fn parse_http_url(url: &str) -> Result<(String, u16, String), String> {
    let trimmed = url.trim();
    let rest = trimmed
        .strip_prefix("http://")
        .ok_or_else(|| format!("Only plain http:// targets are supported in zero-dep transport (got '{trimmed}')"))?;
    let (host_port, path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/"),
    };
    if host_port.is_empty() {
        return Err("Empty host in HTTP URL".into());
    }
    let (host, port) = if let Some(colon) = host_port.rfind(':') {
        let p = host_port[colon + 1..]
            .parse::<u16>()
            .map_err(|_| format!("Invalid port in URL '{trimmed}'"))?;
        (host_port[..colon].to_string(), p)
    } else {
        (host_port.to_string(), 80u16)
    };
    Ok((host, port, path.to_string()))
}

pub async fn post_json_http(
    url: &str,
    body: &str,
    extra_headers: &[(&str, &str)],
    timeout: Duration,
) -> Result<u16, String> {
    let (host, port, path) = parse_http_url(url)?;
    let mut stream = tokio::time::timeout(timeout, TcpStream::connect((host.as_str(), port)))
        .await
        .map_err(|_| format!("HTTP POST connect timeout to {host}:{port}"))?
        .map_err(|e| format!("HTTP POST connect failed to {host}:{port}: {e}"))?;

    let mut req = format!(
        "POST {path} HTTP/1.1\r\nHost: {host}:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
        body.len()
    );
    for (k, v) in extra_headers {
        req.push_str(&format!("{k}: {v}\r\n"));
    }
    req.push_str("\r\n");
    req.push_str(body);

    tokio::time::timeout(timeout, stream.write_all(req.as_bytes()))
        .await
        .map_err(|_| "HTTP POST write timeout".to_string())?
        .map_err(|e| format!("HTTP POST write failed: {e}"))?;

    let mut reader = BufReader::new(stream);
    let mut status_line = String::new();
    tokio::time::timeout(timeout, reader.read_line(&mut status_line))
        .await
        .map_err(|_| "HTTP POST read timeout".to_string())?
        .map_err(|e| format!("HTTP POST read failed: {e}"))?;

    let status_code = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or_else(|| format!("Malformed HTTP status line: '{}'", status_line.trim()))?;

    if (200..=299).contains(&status_code) {
        Ok(status_code)
    } else {
        Err(format!("Webhook target returned HTTP {status_code}"))
    }
}

pub async fn dispatch_webhook_delivery(
    delivery: &WebhookDelivery,
    timeout: Duration,
) -> Result<u16, String> {
    post_json_http(
        &delivery.target_url,
        &delivery.payload_json,
        &[
            ("X-Muabase-Signature", &delivery.hmac_sha256_hex),
            ("X-Muabase-Idempotency-Key", &delivery.idempotency_key),
            ("X-Muabase-Trust-Tier", &delivery.trust_tier),
        ],
        timeout,
    )
    .await
}

pub async fn dispatch_email_envelope(
    endpoint: &str,
    envelope: &EmailDispatchEnvelope,
    timeout: Duration,
) -> Result<u16, String> {
    let body = serde_json::to_string(envelope).map_err(|e| e.to_string())?;
    post_json_http(
        endpoint,
        &body,
        &[
            ("X-Muabase-Idempotency-Key", &envelope.idempotency_key),
            ("X-Muabase-Trust-Tier", &envelope.trust_tier),
        ],
        timeout,
    )
    .await
}

pub async fn deliver_or_enqueue_webhooks(
    state: &Arc<EdgeState>,
    deliveries: Vec<WebhookDelivery>,
) {
    let timeout = Duration::from_secs(5);
    for delivery in deliveries {
        if let Err(err) = dispatch_webhook_delivery(&delivery, timeout).await {
            let max_retries = state
                .webhooks
                .lock()
                .unwrap()
                .max_retries_for(&delivery.subscription_id);
            state
                .retry_queue
                .lock()
                .unwrap()
                .enqueue_failed(delivery, max_retries, current_unix_ms(), err);
        }
    }
}

/// Processes a single raw SSE `diff_proof` frame: parses into `AnchoredDiffProof`,
/// verifies through `WebhookEngine::process_diff_proof` (`ReplicaIngestor`), and
/// dispatches signed HTTP POST webhooks (or enqueues failures for exponential retry).
pub async fn handle_sse_diff_proof_frame(
    state: &Arc<EdgeState>,
    frame: &str,
) -> Result<(u32, usize), String> {
    let Some((ev_id, data_json)) = parse_sse_diff_proof_frame(frame) else {
        return Ok((0, 0));
    };
    let diff = parse_anchored_diff_proof_json(&data_json)?;
    let deliveries = {
        let mut engine = state.webhooks.lock().unwrap();
        engine
            .process_diff_proof(&diff)
            .map_err(|e| format!("diff_proof verification rejected: {e:?}"))?
    };
    let count = deliveries.len();
    deliver_or_enqueue_webhooks(state, deliveries).await;
    Ok((ev_id, count))
}

// ---------------------------------------------------------------------------
// 4. Live SSE Tailer (`muanode` -> `mua-edge`) + Retry & Cron Background Loops
// ---------------------------------------------------------------------------

async fn drain_sse_buffer(
    buf: &mut String,
    state: &Arc<EdgeState>,
    last_event_id: &mut u32,
) {
    // Normalize CRLF to LF for uniform SSE frame splitting on "\n\n"
    if buf.contains('\r') {
        *buf = buf.replace("\r\n", "\n");
    }
    while let Some(idx) = buf.find("\n\n") {
        let frame = buf[..idx].to_string();
        buf.drain(..idx + 2);
        if let Ok((ev_id, _)) = handle_sse_diff_proof_frame(state, &frame).await {
            if ev_id > *last_event_id {
                *last_event_id = ev_id;
            }
        }
    }
}

/// Background task that tails `muanode`'s `/native/events/diff` SSE stream (supporting
/// HTTP/1.1 chunked transfer encoding), cryptographically verifies every `veritrie.diff_proof.v1`
/// frame via `WebhookEngine::process_diff_proof`, and dispatches signed HTTP webhooks.
pub fn spawn_sse_tailer(
    muanode_addr: String,
    state: Arc<EdgeState>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut last_event_id: u32 = 0;
        loop {
            if let Ok(mut stream) = TcpStream::connect(&muanode_addr).await {
                let req = format!(
                    "GET /native/events/diff?lastEventId={last_event_id} HTTP/1.1\r\nHost: {muanode_addr}\r\nAccept: text/event-stream\r\nLast-Event-ID: {last_event_id}\r\nConnection: keep-alive\r\n\r\n"
                );
                if stream.write_all(req.as_bytes()).await.is_ok() {
                    let mut reader = BufReader::new(stream);
                    let mut line = String::new();
                    let mut is_chunked = false;
                    // Read HTTP response headers
                    while reader.read_line(&mut line).await.unwrap_or(0) > 0 {
                        let lower = line.to_ascii_lowercase();
                        if lower.starts_with("transfer-encoding:") && lower.contains("chunked") {
                            is_chunked = true;
                        }
                        let is_empty = line.trim().is_empty();
                        line.clear();
                        if is_empty {
                            break;
                        }
                    }

                    let mut sse_buf = String::new();
                    if is_chunked {
                        loop {
                            line.clear();
                            if reader.read_line(&mut line).await.unwrap_or(0) == 0 {
                                break;
                            }
                            let size_hex = line.trim().split(';').next().unwrap_or("").trim();
                            if size_hex.is_empty() {
                                continue;
                            }
                            let Ok(chunk_len) = usize::from_str_radix(size_hex, 16) else {
                                break;
                            };
                            if chunk_len == 0 {
                                break;
                            }
                            let mut chunk = vec![0u8; chunk_len];
                            if reader.read_exact(&mut chunk).await.is_err() {
                                break;
                            }
                            // Consume trailing CRLF after chunk payload
                            let mut crlf = [0u8; 2];
                            let _ = reader.read_exact(&mut crlf).await;
                            sse_buf.push_str(&String::from_utf8_lossy(&chunk));
                            drain_sse_buffer(&mut sse_buf, &state, &mut last_event_id).await;
                        }
                    } else {
                        while reader.read_line(&mut line).await.unwrap_or(0) > 0 {
                            sse_buf.push_str(&line);
                            line.clear();
                            drain_sse_buffer(&mut sse_buf, &state, &mut last_event_id).await;
                        }
                    }
                }
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    })
}

/// Processes all currently due webhook retries once (returns `(succeeded, rescheduled, dead_lettered)`).
pub async fn run_webhook_retry_tick(state: &Arc<EdgeState>) -> (usize, usize, usize) {
    let now_ms = current_unix_ms();
    let due = state.retry_queue.lock().unwrap().drain_due(now_ms);
    let mut succeeded = 0;
    let mut rescheduled = 0;
    let mut dead_lettered = 0;
    let timeout = Duration::from_secs(5);

    for item in due {
        match dispatch_webhook_delivery(&item.delivery, timeout).await {
            Ok(_) => succeeded += 1,
            Err(err) => {
                let outcome = state.retry_queue.lock().unwrap().record_attempt_failure(
                    item,
                    current_unix_ms(),
                    err,
                );
                match outcome {
                    RetryOutcome::Scheduled { .. } => rescheduled += 1,
                    RetryOutcome::DeadLettered { .. } => dead_lettered += 1,
                }
            }
        }
    }
    (succeeded, rescheduled, dead_lettered)
}

/// Background worker that retries failed webhook deliveries with exponential backoff
/// and writes exhausted deliveries to the dead-letter log.
pub fn spawn_webhook_retry_worker(
    state: Arc<EdgeState>,
    poll_interval: Duration,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(poll_interval);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            ticker.tick().await;
            let _ = run_webhook_retry_tick(&state).await;
        }
    })
}

/// Polls `CronScheduler` for due jobs at `now_sec` and dispatches zero-PII
/// `EmailDispatchEnvelope` payloads to `state.email_endpoint` when configured.
pub async fn run_cron_tick(state: &Arc<EdgeState>, now_sec: u64) -> usize {
    let due_jobs = state.cron.lock().unwrap().poll_due(now_sec);
    let mut dispatched = 0;
    let timeout = Duration::from_secs(5);

    for job in due_jobs {
        if let Some(endpoint) = state.email_endpoint.as_deref() {
            if let Ok(payload) = serde_json::from_str::<Value>(&job.payload_json) {
                if let (Some(template_id), Some(recipient_commitment)) = (
                    payload.get("templateId").and_then(Value::as_str),
                    payload.get("recipientCommitmentHex").and_then(Value::as_str),
                ) {
                    let provider = payload
                        .get("provider")
                        .and_then(Value::as_str)
                        .unwrap_or("smtp-http");
                    let event_id = format!("cron:{}:{now_sec}", job.id);
                    if let Ok(envelope) = build_email_dispatch_envelope(
                        template_id,
                        recipient_commitment,
                        provider,
                        &event_id,
                    ) {
                        if dispatch_email_envelope(endpoint, &envelope, timeout)
                            .await
                            .is_ok()
                        {
                            dispatched += 1;
                        }
                    }
                }
            }
        }
    }
    dispatched
}

/// Background worker that drives `CronScheduler` and emits zero-PII email envelopes.
pub fn spawn_cron_worker(
    state: Arc<EdgeState>,
    poll_interval: Duration,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(poll_interval);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            ticker.tick().await;
            let _ = run_cron_tick(&state, current_unix_sec_now()).await;
        }
    })
}
