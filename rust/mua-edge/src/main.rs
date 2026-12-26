use mua_edge::{
    build_edge_router, parse_sse_diff_proof_frame, EdgeState, PresenceBroadcastHub,
    S3ServerCredentials, WebhookEngine,
};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use veritrie::ArtRoot;

async fn spawn_sse_tailer(muanode_addr: String, state: Arc<EdgeState>) {
    let mut last_event_id: u32 = 0;
    loop {
        if let Ok(mut stream) = TcpStream::connect(&muanode_addr).await {
            let req = format!(
                "GET /native/events/diff?lastEventId={last_event_id} HTTP/1.1\r\nHost: {muanode_addr}\r\nAccept: text/event-stream\r\nLast-Event-ID: {last_event_id}\r\nConnection: keep-alive\r\n\r\n"
            );
            if stream.write_all(req.as_bytes()).await.is_ok() {
                let mut reader = BufReader::new(stream);
                let mut line = String::new();
                // Skip HTTP response headers
                while reader.read_line(&mut line).await.unwrap_or(0) > 0 {
                    let is_empty = line.trim().is_empty();
                    line.clear();
                    if is_empty {
                        break;
                    }
                }
                let mut frame = String::new();
                while reader.read_line(&mut line).await.unwrap_or(0) > 0 {
                    if line.trim().is_empty() {
                        if let Some((ev_id, _data)) = parse_sse_diff_proof_frame(&frame) {
                            if ev_id > last_event_id {
                                last_event_id = ev_id;
                            }
                            let _ = &state.webhooks;
                        }
                        frame.clear();
                    } else {
                        frame.push_str(&line);
                    }
                    line.clear();
                }
            }
        }
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    }
}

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
    let state = Arc::new(EdgeState {
        realtime: PresenceBroadcastHub::new(256, 512, 30),
        webhooks: Mutex::new(webhooks),
        s3_credentials: S3ServerCredentials::from_env(),
    });

    if let Ok(muanode_addr) = std::env::var("MUA_EDGE_MUANODE_ADDR") {
        if !muanode_addr.trim().is_empty() {
            tokio::spawn(spawn_sse_tailer(muanode_addr, state.clone()));
        }
    }

    let app = build_edge_router(state);
    let addr: SocketAddr = bind.parse().expect("invalid MUA_EDGE_BIND_ADDR");
    println!("mua-edge listening on http://{addr}");
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("bind failed");
    axum::serve(listener, app).await.expect("server failed");
}
