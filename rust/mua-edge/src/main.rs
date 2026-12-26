use mua_edge::{build_edge_router, EdgeState};
use std::net::SocketAddr;
use std::sync::Arc;

#[tokio::main]
async fn main() {
    let bind = std::env::var("MUA_EDGE_BIND_ADDR").unwrap_or_else(|_| "127.0.0.1:8085".into());
    let state = Arc::new(EdgeState::default());
    let app = build_edge_router(state);
    let addr: SocketAddr = bind.parse().expect("invalid MUA_EDGE_BIND_ADDR");
    println!("mua-edge listening on http://{addr}");
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("bind failed");
    axum::serve(listener, app).await.expect("server failed");
}
