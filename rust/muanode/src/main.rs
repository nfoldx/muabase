use muanode::{
    build_router, CheckpointAnchorPolicy, ConsensusEngine, NodeMode, NodeState, QuorumBftEngine,
    ValidatorSeat,
};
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
        let validators: Vec<ValidatorSeat> = match std::env::var("MUABASE_VALIDATORS_JSON") {
            Ok(raw) if !raw.trim().is_empty() => serde_json::from_str(&raw)
                .expect("invalid MUABASE_VALIDATORS_JSON (expected JSON array of ValidatorSeat)"),
            _ => vec![
                ValidatorSeat { id: "v1".into(), org: "org-a".into(), provider: "hetzner".into(), public_key_hex: String::new() },
                ValidatorSeat { id: "v2".into(), org: "org-b".into(), provider: "ovh".into(), public_key_hex: String::new() },
                ValidatorSeat { id: "v3".into(), org: "org-c".into(), provider: "baremetal".into(), public_key_hex: String::new() },
                ValidatorSeat { id: "v4".into(), org: "org-d".into(), provider: "hetzner".into(), public_key_hex: String::new() },
            ],
        };
        Some(Arc::new(QuorumBftEngine { validators }))
    } else {
        None
    };

    let mut state_inner = match std::env::var("MUABASE_DATA_DIR") {
        Ok(dir) if !dir.trim().is_empty() => {
            NodeState::open_with_dwal(dir, mode, producer, consensus)
                .expect("failed to initialize muanode with DWAL")
        }
        _ => NodeState::new(mode, producer, consensus).expect("failed to initialize muanode"),
    };
    let mut policy = CheckpointAnchorPolicy::for_mode(mode);
    if let Ok(interval) = std::env::var("MUABASE_CHECKPOINT_INTERVAL") {
        if let Ok(parsed) = interval.trim().parse::<u32>() {
            policy.interval_blocks = parsed;
        }
    }
    if let Ok(chain) = std::env::var("MUABASE_ANCHOR_TARGET_CHAIN") {
        if !chain.trim().is_empty() {
            policy.target_chain = chain.trim().to_string();
        }
    }
    state_inner.set_checkpoint_policy(policy);
    let state = Arc::new(state_inner);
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
