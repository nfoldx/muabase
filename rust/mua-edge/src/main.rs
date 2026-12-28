use mua_edge::{
    build_edge_router, spawn_cron_worker, spawn_sse_tailer, spawn_webhook_retry_worker,
    CronScheduler, EdgeState, PresenceBroadcastHub, S3ServerCredentials, WebhookEngine,
    WebhookRetryQueue,
};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use veritrie::ArtRoot;

#[tokio::main]
async fn main() {
    let bind = std::env::var("MUA_EDGE_BIND_ADDR").unwrap_or_else(|_| "127.0.0.1:8085".into());
    let mut webhooks = WebhookEngine::from_snapshot(ArtRoot::empty(), 0);
    if let Ok(log_path) = std::env::var("MUA_EDGE_DELIVERY_LOG") {
        if !log_path.trim().is_empty() {
            webhooks = webhooks
                .with_delivery_log(PathBuf::from(log_path))
                .expect("failed to initialize mua-edge delivery log");
        }
    }

    let mut retry_queue = WebhookRetryQueue::default();
    if let (Ok(rq_path), Ok(dl_path)) = (
        std::env::var("MUA_EDGE_RETRY_QUEUE_LOG"),
        std::env::var("MUA_EDGE_DEAD_LETTER_LOG"),
    ) {
        if !rq_path.trim().is_empty() && !dl_path.trim().is_empty() {
            retry_queue = retry_queue
                .with_paths(PathBuf::from(rq_path), PathBuf::from(dl_path))
                .expect("failed to initialize mua-edge retry/dead-letter logs");
        }
    }

    let email_endpoint = std::env::var("MUA_EDGE_EMAIL_ENDPOINT")
        .ok()
        .filter(|s| !s.trim().is_empty());

    let state = Arc::new(EdgeState {
        realtime: PresenceBroadcastHub::new(256, 512, 30),
        webhooks: Mutex::new(webhooks),
        inbound_webhooks: Mutex::new(mua_edge::InboundWebhookBridge::default()),
        retry_queue: Mutex::new(retry_queue),
        cron: Mutex::new(CronScheduler::default()),
        email_endpoint,
        s3_credentials: S3ServerCredentials::from_env(),
    });

    if let Ok(muanode_addr) = std::env::var("MUA_EDGE_MUANODE_ADDR") {
        if !muanode_addr.trim().is_empty() {
            spawn_sse_tailer(muanode_addr, state.clone());
        }
    }
    spawn_webhook_retry_worker(state.clone(), Duration::from_secs(1));
    spawn_cron_worker(state.clone(), Duration::from_secs(1));

    let app = build_edge_router(state);
    let addr: SocketAddr = bind.parse().expect("invalid MUA_EDGE_BIND_ADDR");
    println!("mua-edge listening on http://{addr}");
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("bind failed");
    axum::serve(listener, app).await.expect("server failed");
}
