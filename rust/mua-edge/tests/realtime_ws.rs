use futures_util::{SinkExt, StreamExt};
use mua_edge::{build_edge_router, EdgeState, EphemeralWsFrame, PresenceBroadcastHub};
use serde_json::json;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::net::TcpListener;
use tokio::time::timeout;
use tokio_tungstenite::{connect_async, tungstenite::Message};

async fn spawn_edge_server(hub: PresenceBroadcastHub) -> (SocketAddr, Arc<EdgeState>) {
    let state = Arc::new(EdgeState {
        realtime: hub,
        ..EdgeState::default()
    });
    let app = build_edge_router(state.clone());
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind ephemeral loopback port");
    let addr = listener.local_addr().expect("local_addr");
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    (addr, state)
}

fn assert_opaque_tags(frame: &EphemeralWsFrame) {
    assert!(frame.ephemeral, "every WS frame must have ephemeral=true");
    assert!(!frame.verifiable, "every WS frame must have verifiable=false");
    assert_eq!(
        frame.trust_tier, "OPAQUE",
        "every WS frame must have trustTier=OPAQUE"
    );
}

async fn recv_frame<S>(ws: &mut S, label: &str) -> EphemeralWsFrame
where
    S: StreamExt<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Unpin,
{
    let msg = timeout(Duration::from_secs(3), ws.next())
        .await
        .unwrap_or_else(|_| panic!("timed out waiting for frame on {label}"))
        .unwrap_or_else(|| panic!("stream ended unexpectedly on {label}"))
        .unwrap_or_else(|e| panic!("ws read error on {label}: {e}"));
    match msg {
        Message::Text(txt) => {
            let frame: EphemeralWsFrame = serde_json::from_str(&txt)
                .unwrap_or_else(|e| panic!("invalid JSON frame on {label}: {e} ({txt})"));
            assert_opaque_tags(&frame);
            frame
        }
        other => panic!("expected Text frame on {label}, got {other:?}"),
    }
}

#[tokio::test]
async fn given_live_ws_room_hub_when_clients_exchange_presence_and_broadcast_then_room_isolation_eviction_and_opaque_tags_hold() {
    let (addr, state) = spawn_edge_server(PresenceBroadcastHub::new(8, 8, 30)).await;

    let (mut alice, _) = connect_async(format!(
        "ws://{addr}/edge/realtime/ws?room=doc-alpha&memberId=alice"
    ))
    .await
    .expect("alice connect");
    let alice_self_join = recv_frame(&mut alice, "alice self join").await;
    assert_eq!(alice_self_join.frame_type, "presence_join");
    assert_eq!(alice_self_join.room, "doc-alpha");
    assert_eq!(alice_self_join.member_id.as_deref(), Some("alice"));

    let (mut bob, _) = connect_async(format!(
        "ws://{addr}/edge/realtime/ws?room=doc-alpha&memberId=bob"
    ))
    .await
    .expect("bob connect");
    let bob_self_join = recv_frame(&mut bob, "bob self join").await;
    assert_eq!(bob_self_join.frame_type, "presence_join");
    assert_eq!(bob_self_join.member_id.as_deref(), Some("bob"));

    let alice_sees_bob_join = recv_frame(&mut alice, "alice sees bob join").await;
    assert_eq!(alice_sees_bob_join.frame_type, "presence_join");
    assert_eq!(alice_sees_bob_join.member_id.as_deref(), Some("bob"));

    // Connect charlie to a completely separate room
    let (mut charlie, _) = connect_async(format!(
        "ws://{addr}/edge/realtime/ws?room=doc-beta&memberId=charlie"
    ))
    .await
    .expect("charlie connect");
    let charlie_self_join = recv_frame(&mut charlie, "charlie self join").await;
    assert_eq!(charlie_self_join.frame_type, "presence_join");
    assert_eq!(charlie_self_join.room, "doc-beta");

    // 1. Presence update from alice -> delivered to bob
    alice
        .send(Message::Text(
            json!({ "type": "presence_update", "state": { "cursor": 42, "typing": true } })
                .to_string(),
        ))
        .await
        .unwrap();
    let alice_upd = recv_frame(&mut alice, "alice own update").await;
    let bob_upd = recv_frame(&mut bob, "bob sees alice update").await;
    assert_eq!(alice_upd.frame_type, "presence_update");
    assert_eq!(bob_upd.frame_type, "presence_update");
    assert_eq!(bob_upd.member_id.as_deref(), Some("alice"));
    assert_eq!(bob_upd.state, Some(json!({ "cursor": 42, "typing": true })));

    // 2. Bidirectional broadcast delivery within doc-alpha
    let t0 = Instant::now();
    alice
        .send(Message::Text(
            json!({ "type": "broadcast", "event": "cursor_move", "payload": { "x": 10, "y": 20 } })
                .to_string(),
        ))
        .await
        .unwrap();
    let bob_rx = recv_frame(&mut bob, "bob receives broadcast").await;
    let _alice_echo = recv_frame(&mut alice, "alice echo broadcast").await;
    let elapsed = t0.elapsed();
    assert_eq!(bob_rx.frame_type, "broadcast");
    assert_eq!(bob_rx.room, "doc-alpha");
    assert_eq!(bob_rx.sender.as_deref(), Some("alice"));
    assert_eq!(bob_rx.event.as_deref(), Some("cursor_move"));
    assert_eq!(bob_rx.payload, Some(json!({ "x": 10, "y": 20 })));
    assert!(
        elapsed < Duration::from_millis(200),
        "loopback broadcast delivery unexpectedly slow: {elapsed:?}"
    );

    // Reverse direction: bob -> alice
    bob.send(Message::Text(
        json!({ "type": "broadcast", "event": "ack", "payload": { "ok": true } }).to_string(),
    ))
    .await
    .unwrap();
    let alice_rx = recv_frame(&mut alice, "alice receives bob broadcast").await;
    let _bob_echo = recv_frame(&mut bob, "bob echo broadcast").await;
    assert_eq!(alice_rx.frame_type, "broadcast");
    assert_eq!(alice_rx.sender.as_deref(), Some("bob"));
    assert_eq!(alice_rx.event.as_deref(), Some("ack"));

    // 3. Zero cross-room leakage: charlie in doc-beta must receive NOTHING
    let leaked = timeout(Duration::from_millis(80), charlie.next()).await;
    assert!(
        leaked.is_err(),
        "cross-room leakage detected on charlie: {leaked:?}"
    );

    // 4. Automatic presence_leave eviction on disconnect
    alice.close(None).await.unwrap();
    drop(alice);
    let bob_sees_leave = recv_frame(&mut bob, "bob sees alice leave").await;
    assert_eq!(bob_sees_leave.frame_type, "presence_leave");
    assert_eq!(bob_sees_leave.room, "doc-alpha");
    assert_eq!(bob_sees_leave.member_id.as_deref(), Some("alice"));

    let now_sec = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let remaining = state.realtime.list_presence("doc-alpha", now_sec);
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].member_id, "bob");

    // Closing all sockets prunes empty rooms so max_rooms slots are freed
    bob.close(None).await.unwrap();
    charlie.close(None).await.unwrap();
    drop(bob);
    drop(charlie);
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(state.realtime.room_count(), 0);
}

#[tokio::test]
async fn given_live_ws_room_hub_when_payload_oversized_or_capacity_exceeded_then_outer_edge_bounds_reject() {
    let hub = PresenceBroadcastHub::new(2, 2, 30).with_max_message_bytes(256);
    let (addr, _state) = spawn_edge_server(hub).await;

    let (mut alice, _) = connect_async(format!(
        "ws://{addr}/edge/realtime/ws?room=r1&memberId=alice"
    ))
    .await
    .expect("alice connect");
    let _ = recv_frame(&mut alice, "alice join").await;

    let (mut bob, _) = connect_async(format!(
        "ws://{addr}/edge/realtime/ws?room=r1&memberId=bob"
    ))
    .await
    .expect("bob connect");
    let _ = recv_frame(&mut bob, "bob join").await;
    let _ = recv_frame(&mut alice, "alice sees bob join").await;

    // 1. max_members_per_room (2) overflow rejected at upgrade with HTTP 429
    let err_member = connect_async(format!(
        "ws://{addr}/edge/realtime/ws?room=r1&memberId=overflow-member"
    ))
    .await
    .expect_err("3rd member in full room must be rejected");
    match err_member {
        tokio_tungstenite::tungstenite::Error::Http(resp) => {
            assert_eq!(resp.status().as_u16(), 429);
        }
        other => panic!("expected HTTP 429 rejection for member overflow, got {other:?}"),
    }

    // 2. max_rooms (2) overflow rejected at upgrade with HTTP 429
    let (mut charlie, _) = connect_async(format!(
        "ws://{addr}/edge/realtime/ws?room=r2&memberId=charlie"
    ))
    .await
    .expect("charlie connect to 2nd room");
    let _ = recv_frame(&mut charlie, "charlie join").await;

    let err_room = connect_async(format!(
        "ws://{addr}/edge/realtime/ws?room=r3&memberId=dave"
    ))
    .await
    .expect_err("3rd room must be rejected when max_rooms=2");
    match err_room {
        tokio_tungstenite::tungstenite::Error::Http(resp) => {
            assert_eq!(resp.status().as_u16(), 429);
        }
        other => panic!("expected HTTP 429 rejection for room overflow, got {other:?}"),
    }

    // 3. Oversized payload (> 256 bytes) rejected with OPAQUE error frame and NOT broadcast to bob
    let oversized_payload = "x".repeat(400);
    alice
        .send(Message::Text(
            json!({ "type": "broadcast", "event": "huge", "payload": oversized_payload }).to_string(),
        ))
        .await
        .unwrap();
    let err_frame = recv_frame(&mut alice, "alice oversized error").await;
    assert_eq!(err_frame.frame_type, "error");
    assert!(
        err_frame
            .error
            .as_deref()
            .unwrap_or("")
            .contains("max_message_bytes"),
        "expected max_message_bytes error, got {:?}",
        err_frame.error
    );

    let bob_got_oversized = timeout(Duration::from_millis(80), bob.next()).await;
    assert!(
        bob_got_oversized.is_err(),
        "oversized payload must never be broadcast to peers: {bob_got_oversized:?}"
    );
}

#[tokio::test]
async fn given_live_ws_room_hub_when_subscriber_lags_or_ttl_expires_then_drop_handling_and_ttl_eviction_hold() {
    let hub = PresenceBroadcastHub::new(4, 4, 1).with_room_channel_capacity(4);
    let (addr, state) = spawn_edge_server(hub).await;

    // Deterministic lagged-subscriber check on the room's bounded broadcast channel (capacity=4)
    let mut slow_rx = state.realtime.subscribe_room("lag-room").unwrap();

    let (mut alice, _) = connect_async(format!(
        "ws://{addr}/edge/realtime/ws?room=lag-room&memberId=alice"
    ))
    .await
    .expect("alice connect");
    let _ = recv_frame(&mut alice, "alice join").await;

    let (mut bob, _) = connect_async(format!(
        "ws://{addr}/edge/realtime/ws?room=lag-room&memberId=bob"
    ))
    .await
    .expect("bob connect");
    let _ = recv_frame(&mut bob, "bob join").await;
    let _ = recv_frame(&mut alice, "alice sees bob join").await;

    // Flood 20 messages quickly while bob & slow_rx haven't drained; verify bounded lag drop
    // and that bob stays healthy with all frames tagged OPAQUE.
    for i in 0..20u32 {
        alice
            .send(Message::Text(
                json!({ "type": "broadcast", "event": "burst", "payload": { "seq": i } }).to_string(),
            ))
            .await
            .unwrap();
    }
    // Drain at least one broadcast frame on bob (may see lagged notice frame first, all tagged OPAQUE)
    let mut saw_burst = false;
    for _ in 0..25 {
        match timeout(Duration::from_millis(200), bob.next()).await {
            Ok(Some(Ok(Message::Text(txt)))) => {
                let f: EphemeralWsFrame = serde_json::from_str(&txt).unwrap();
                assert_opaque_tags(&f);
                if f.frame_type == "broadcast" && f.event.as_deref() == Some("burst") {
                    saw_burst = true;
                }
            }
            _ => break,
        }
    }
    assert!(saw_burst, "bob should continue receiving broadcasts after burst");
    assert!(
        matches!(
            slow_rx.try_recv(),
            Err(tokio::sync::broadcast::error::TryRecvError::Lagged(n)) if n > 0
        ),
        "bounded room channel must drop lagged frames for slow subscribers instead of growing memory"
    );
    drop(slow_rx);

    // Wait past the 1s TTL without heartbeats -> presence_leave eviction fires automatically
    let mut saw_ttl_leave = false;
    let deadline = Instant::now() + Duration::from_secs(4);
    while Instant::now() < deadline {
        match timeout(Duration::from_millis(500), bob.next()).await {
            Ok(Some(Ok(Message::Text(txt)))) => {
                let f: EphemeralWsFrame = serde_json::from_str(&txt).unwrap();
                assert_opaque_tags(&f);
                if f.frame_type == "presence_leave" {
                    saw_ttl_leave = true;
                    break;
                }
            }
            Ok(Some(Ok(Message::Close(_)))) | Ok(None) => {
                saw_ttl_leave = true;
                break;
            }
            _ => {}
        }
    }
    assert!(saw_ttl_leave, "TTL expiry must trigger automatic presence_leave eviction");
}
