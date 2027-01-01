use muanode::{build_router, ConsensusEngine, NodeMode, NodeState, QuorumBftEngine, ValidatorSeat};
use std::net::SocketAddr;
use std::sync::Arc;

#[tokio::main]
async fn main() {
    let mode_env = std::env::var("MUABASE_NODE_MODE").unwrap_or_else(|_| "dev".into());
    let mode = match mode_env.as_str() {
        "anchored" => NodeMode::Anchored,
        "witnessed" => NodeMode::Witnessed,
        "federated" => NodeMode::Federated,
        _ => NodeMode::Dev,
    };
    let bind = std::env::var("MUABASE_BIND_ADDR").unwrap_or_else(|_| "127.0.0.1:8080".into());
    let producer = std::env::var("MUABASE_PRODUCER").unwrap_or_else(|_| "muanode-local".into());

    let consensus: Option<Arc<dyn ConsensusEngine>> = if mode == NodeMode::Federated {
        Some(Arc::new(QuorumBftEngine {
            validators: vec![
                ValidatorSeat { id: "v1".into(), org: "org-a".into(), provider: "hetzner".into() },
                ValidatorSeat { id: "v2".into(), org: "org-b".into(), provider: "ovh".into() },
                ValidatorSeat { id: "v3".into(), org: "org-c".into(), provider: "baremetal".into() },
                ValidatorSeat { id: "v4".into(), org: "org-d".into(), provider: "hetzner".into() },
            ],
        }))
    } else {
        None
    };

    let state = Arc::new(match std::env::var("MUABASE_DATA_DIR") {
        Ok(dir) if !dir.trim().is_empty() => {
            NodeState::open_with_dwal(dir, mode, producer, consensus)
                .expect("failed to initialize muanode with DWAL")
        }
        _ => NodeState::new(mode, producer, consensus).expect("failed to initialize muanode"),
    });
    #[cfg(unix)]
    if let Ok(uds_path) = std::env::var("MUABASE_UDS_PATH") {
        if !uds_path.trim().is_empty() {
            let uds_state = Arc::clone(&state);
            let uds_display = uds_path.clone();
            tokio::spawn(async move {
                if let Err(err) = muanode::veripack_transport::serve_veripack_uds(uds_state, &uds_path).await {
                    eprintln!("muanode VeriPack UDS server error ({uds_path}): {err}");
                }
            });
            println!("muanode VeriPack UDS listening on {uds_display}");
        }
    }

    let app = build_router(state);
    let addr: SocketAddr = bind.parse().expect("invalid MUABASE_BIND_ADDR");
    println!("muanode listening on http://{addr} (mode={mode:?})");
    let listener = tokio::net::TcpListener::bind(addr).await.expect("bind failed");
    axum::serve(listener, app).await.expect("server failed");
}
