use muanode::{build_router, NodeMode, NodeState};
use std::net::SocketAddr;
use std::sync::Arc;

#[tokio::main]
async fn main() {
    let mode_env = std::env::var("MUABASE_NODE_MODE").unwrap_or_else(|_| "standalone".into());
    let mode = match mode_env.as_str() {
        "anchor" => NodeMode::Anchor,
        "bft" => NodeMode::Bft,
        _ => NodeMode::Standalone,
    };
    let bind = std::env::var("MUABASE_BIND_ADDR").unwrap_or_else(|_| "127.0.0.1:8080".into());
    let producer = std::env::var("MUABASE_PRODUCER").unwrap_or_else(|_| "muanode-local".into());

    let state = Arc::new(NodeState::new(mode, producer, None).expect("failed to initialize muanode"));
    let app = build_router(state);
    let addr: SocketAddr = bind.parse().expect("invalid MUABASE_BIND_ADDR");
    println!("muanode listening on http://{addr} (mode={mode:?})");
    let listener = tokio::net::TcpListener::bind(addr).await.expect("bind failed");
    axum::serve(listener, app).await.expect("server failed");
}
