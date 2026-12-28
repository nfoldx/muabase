use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::post,
    Router,
};
use mua_edge::{
    build_edge_router, handle_sse_diff_proof_frame, hmac_sha256, post_json_http,
    spawn_cron_worker, spawn_sse_tailer, spawn_webhook_retry_worker, CronJob, CronScheduler,
    EdgeState, EmailDispatchEnvelope, PresenceBroadcastHub, WebhookEngine, WebhookRetryQueue,
    WebhookSubscription,
};
use muabase_core::to_hex;
use muanode::{build_router as build_muanode_router, NodeMode, NodeState};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::net::TcpListener;
use veritrie::{anchored_diff_proof_to_json, ArtRoot};

#[derive(Clone)]
struct CapturedWebhook {
    signature: String,
    idempotency_key: String,
    trust_tier: String,
    body: String,
}

#[derive(Default)]
struct ReceiverState {
    fail_mode: AtomicBool,
    attempts: AtomicUsize,
    webhooks: Mutex<Vec<CapturedWebhook>>,
    emails: Mutex<Vec<EmailDispatchEnvelope>>,
}

async fn webhook_receiver_handler(
    State(state): State<Arc<ReceiverState>>,
    headers: HeaderMap,
    body: String,
) -> StatusCode {
    state.attempts.fetch_add(1, Ordering::SeqCst);
    if state.fail_mode.load(Ordering::SeqCst) {
        return StatusCode::INTERNAL_SERVER_ERROR;
    }
    let sig = headers
        .get("x-muabase-signature")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let idemp = headers
        .get("x-muabase-idempotency-key")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let tier = headers
        .get("x-muabase-trust-tier")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    state.webhooks.lock().unwrap().push(CapturedWebhook {
        signature: sig,
        idempotency_key: idemp,
        trust_tier: tier,
        body,
    });
    StatusCode::OK
}

async fn email_receiver_handler(
    State(state): State<Arc<ReceiverState>>,
    body: String,
) -> StatusCode {
    if let Ok(env) = serde_json::from_str::<EmailDispatchEnvelope>(&body) {
        state.emails.lock().unwrap().push(env);
        StatusCode::OK
    } else {
        StatusCode::BAD_REQUEST
    }
}

#[tokio::test]
async fn e2e_muanode_sse_diff_proof_to_signed_webhook_retry_dead_letter_and_cron_email() {
    // 1. Boot real muanode on ephemeral 127.0.0.1:0
    let node_state = Arc::new(NodeState::new(NodeMode::Anchored, "e2e-prod-1", None).unwrap());
    let node_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let node_addr = node_listener.local_addr().unwrap();
    let node_app = build_muanode_router(node_state.clone());
    let node_handle = tokio::spawn(async move {
        let _ = axum::serve(node_listener, node_app).await;
    });

    // 2. Boot real local HTTP webhook + email provider receivers on ephemeral 127.0.0.1:0
    let receiver_state = Arc::new(ReceiverState::default());
    let receiver_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let receiver_addr = receiver_listener.local_addr().unwrap();
    let receiver_app = Router::new()
        .route("/hook", post(webhook_receiver_handler))
        .route("/email", post(email_receiver_handler))
        .with_state(receiver_state.clone());
    let receiver_handle = tokio::spawn(async move {
        let _ = axum::serve(receiver_listener, receiver_app).await;
    });

    // 3. Boot real mua-edge on ephemeral 127.0.0.1:0 with persistent logs
    let tmp_dir = std::env::temp_dir().join(format!(
        "mua_edge_e2e_{}_{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&tmp_dir).unwrap();
    let delivery_log = tmp_dir.join("deliveries.jsonl");
    let retry_log = tmp_dir.join("retry_queue.jsonl");
    let dead_letter_log = tmp_dir.join("dead_letters.jsonl");

    let webhooks = WebhookEngine::from_snapshot(ArtRoot::empty(), 0)
        .with_delivery_log(delivery_log.clone())
        .unwrap();
    let retry_queue = WebhookRetryQueue::new(25)
        .with_paths(retry_log.clone(), dead_letter_log.clone())
        .unwrap();

    let edge_state = Arc::new(EdgeState {
        realtime: PresenceBroadcastHub::new(16, 16, 30),
        webhooks: Mutex::new(webhooks),
        inbound_webhooks: Mutex::new(mua_edge::InboundWebhookBridge::default()),
        retry_queue: Mutex::new(retry_queue),
        cron: Mutex::new(CronScheduler::default()),
        email_endpoint: Some(format!("http://{receiver_addr}/email")),
        s3_credentials: None,
    });

    let edge_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let edge_addr = edge_listener.local_addr().unwrap();
    let edge_app = build_edge_router(edge_state.clone());
    let edge_handle = tokio::spawn(async move {
        let _ = axum::serve(edge_listener, edge_app).await;
    });

    let secret = "e2e-webhook-signing-secret-2026";
    // Register webhook subscription over real HTTP
    let sub_body = serde_json::to_string(&WebhookSubscription {
        id: "sub-orders-e2e".into(),
        key_prefix: "orders/".into(),
        target_url: format!("http://{receiver_addr}/hook"),
        signing_secret: secret.into(),
        max_retries: 2,
    })
    .unwrap();
    let status = post_json_http(
        &format!("http://{edge_addr}/edge/webhooks/subscriptions"),
        &sub_body,
        &[],
        Duration::from_secs(3),
    )
    .await
    .unwrap();
    assert_eq!(status, 200);

    // Spawn real SSE tailer, retry worker, and cron worker
    let tailer_handle = spawn_sse_tailer(node_addr.to_string(), edge_state.clone());
    let retry_handle = spawn_webhook_retry_worker(edge_state.clone(), Duration::from_millis(30));
    let cron_handle = spawn_cron_worker(edge_state.clone(), Duration::from_millis(40));

    // Give the SSE tailer a moment to connect
    tokio::time::sleep(Duration::from_millis(80)).await;

    // 4. Commit a KV/row in muanode -> verify real SSE diff_proof -> signed HTTP webhook delivery
    let diff = node_state
        .commit_kv(b"orders/order-101", br#"{"status":"PAID","cents":18000}"#)
        .unwrap();
    assert_eq!(diff.anchor.block_num, 1);

    let mut received = None;
    for _ in 0..40 {
        let guard = receiver_state.webhooks.lock().unwrap();
        if !guard.is_empty() {
            received = Some(guard[0].clone());
            break;
        }
        drop(guard);
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let hook = received.expect("expected signed webhook delivery from real muanode SSE stream");
    assert_eq!(hook.trust_tier, "AUDITABLE");
    assert_eq!(hook.idempotency_key.len(), 64);

    // Verify real HMAC-SHA256 signature matches X-Muabase-Signature
    let expected_sig = to_hex(&hmac_sha256(secret.as_bytes(), hook.body.as_bytes()));
    assert_eq!(hook.signature, expected_sig);
    let parsed_body: Value = serde_json::from_str(&hook.body).unwrap();
    assert_eq!(parsed_body["blockNum"], 1);
    assert_eq!(parsed_body["key"], "orders/order-101");
    assert_eq!(parsed_body["trustTier"], "AUDITABLE");

    // 5. Prove tampered diff_proof is rejected with ZERO additional deliveries
    let count_before = receiver_state.webhooks.lock().unwrap().len();
    let mut tampered = diff.clone();
    tampered.anchor.block_num = 2;
    tampered.proof.pre_state_root = diff.anchor.state_root;
    tampered.proof.mutations[0].value = b"TAMPERED_PAYLOAD".to_vec();
    let tampered_frame = format!(
        "event: diff_proof\nid: 2\ndata: {}\n",
        anchored_diff_proof_to_json(&tampered)
    );
    assert!(handle_sse_diff_proof_frame(&edge_state, &tampered_frame)
        .await
        .is_err());
    assert_eq!(receiver_state.webhooks.lock().unwrap().len(), count_before);

    // 6. Flip receiver into HTTP 500 fail_mode -> verify persistent retry queue + dead-letter log
    receiver_state.fail_mode.store(true, Ordering::SeqCst);
    receiver_state.attempts.store(0, Ordering::SeqCst);
    let _diff2 = node_state
        .commit_kv(b"orders/order-102", br#"{"status":"FAIL_TARGET"}"#)
        .unwrap();

    // Wait for initial attempt + max_retries (2) = 3 total attempts -> dead-lettered
    let mut dead_count = 0;
    for _ in 0..60 {
        dead_count = edge_state.retry_queue.lock().unwrap().dead_letter_count();
        if dead_count >= 1 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(dead_count, 1, "exhausted webhook should land in dead-letter log");
    assert_eq!(edge_state.retry_queue.lock().unwrap().pending_count(), 0);
    assert!(
        receiver_state.attempts.load(Ordering::SeqCst) >= 3,
        "expected initial delivery + 2 exponential-backoff retries"
    );
    // Verify dead-letter log persisted on disk and reloads cleanly
    let reloaded_rq = WebhookRetryQueue::new(25)
        .with_paths(retry_log.clone(), dead_letter_log.clone())
        .unwrap();
    assert_eq!(reloaded_rq.dead_letter_count(), 1);
    assert_eq!(reloaded_rq.dead_letters()[0].delivery.key_utf8, "orders/order-102");

    // 7. Register due CronJob over HTTP -> verify CronScheduler background loop emits zero-PII EmailDispatchEnvelope
    let recipient_commitment = "a".repeat(64);
    let cron_body = serde_json::to_string(&CronJob {
        id: "nightly-receipt-digest".into(),
        interval_sec: 1,
        last_run_sec: 0,
        target_service: "email".into(),
        target_method: "sendDigest".into(),
        payload_json: json!({
            "templateId": "receipt-digest",
            "recipientCommitmentHex": recipient_commitment,
            "provider": "postmark-http"
        })
        .to_string(),
    })
    .unwrap();
    let cron_status = post_json_http(
        &format!("http://{edge_addr}/edge/cron/jobs"),
        &cron_body,
        &[],
        Duration::from_secs(3),
    )
    .await
    .unwrap();
    assert_eq!(cron_status, 200);

    let mut received_email = None;
    for _ in 0..40 {
        let guard = receiver_state.emails.lock().unwrap();
        if !guard.is_empty() {
            received_email = Some(guard[0].clone());
            break;
        }
        drop(guard);
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let email = received_email.expect("expected CronScheduler to dispatch zero-PII email envelope");
    assert_eq!(email.template_id, "receipt-digest");
    assert_eq!(email.provider, "postmark-http");
    assert_eq!(email.trust_tier, "PRIVATE_EDGE");
    assert_eq!(email.recipient_commitment_hex, format!("0x{}", "a".repeat(64)));

    // Clean up background tasks & temp files
    tailer_handle.abort();
    retry_handle.abort();
    cron_handle.abort();
    edge_handle.abort();
    node_handle.abort();
    receiver_handle.abort();
    let _ = std::fs::remove_dir_all(&tmp_dir);
}
