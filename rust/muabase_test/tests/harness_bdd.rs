use muabase_core::{
    FieldAbi, ScalarType, ServiceAbiSchema, TableAbi, TableVisibility, ViewContext,
};
use muabase_test::{ReadOnlyTableStore, TestContext, TxError};
use serde::{Deserialize, Serialize};
use std::time::Instant;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Flavor {
    slug: String,
    stock: u64,
    price_cents: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Order {
    id: u64,
    buyer: String,
    flavor: String,
    qty: u64,
    created_at: u64,
    stripe_session_id: String,
}

fn shop_abi() -> ServiceAbiSchema {
    let mut abi = ServiceAbiSchema::new("cold-flower");
    abi.tables.push(TableAbi {
        name: "flavors".into(),
        visibility: TableVisibility::Public,
        primary_key: "slug".into(),
        fields: vec![FieldAbi {
            name: "slug".into(),
            ty: ScalarType::String,
            optional: false,
        }],
    });
    abi.tables.push(TableAbi {
        name: "orders".into(),
        visibility: TableVisibility::Private,
        primary_key: "id".into(),
        fields: vec![FieldAbi {
            name: "id".into(),
            ty: ScalarType::U64,
            optional: false,
        }],
    });
    abi
}

fn my_orders(ctx: &ViewContext<'_>, db: &ReadOnlyTableStore<'_>) -> Vec<Order> {
    db.list_json::<Order>("orders")
        .unwrap()
        .into_iter()
        .filter(|o| o.buyer == ctx.caller())
        .collect()
}

#[test]
fn given_inventory_of_one_when_action_returns_err_or_panics_then_mutations_roll_back_atomically() {
    let mut ctx = TestContext::new("cold-flower");
    ctx.db
        .put_json(
            "flavors",
            "bastani",
            &Flavor {
                slug: "bastani".into(),
                stock: 1,
                price_cents: 1500,
            },
        )
        .unwrap();

    // Err rollback
    let err_res: Result<(), TxError<&str>> = ctx.with_action_tx(|tx| {
        let mut f: Flavor = tx.db.get_json("flavors", "bastani").unwrap().unwrap();
        f.stock -= 1;
        tx.db.put_json("flavors", "bastani", &f).unwrap();
        Err("SoldOut")
    });
    assert_eq!(err_res, Err(TxError::Action("SoldOut")));
    let after_err: Flavor = ctx.db.get_json("flavors", "bastani").unwrap().unwrap();
    assert_eq!(after_err.stock, 1);
    assert_eq!(ctx.committed_tx_count(), 0);

    // Panic rollback
    let panic_res: Result<(), TxError<&str>> = ctx.with_action_tx(|tx| {
        let mut f: Flavor = tx.db.get_json("flavors", "bastani").unwrap().unwrap();
        f.stock = 0;
        tx.db.put_json("flavors", "bastani", &f).unwrap();
        panic!("invariant violated");
    });
    assert!(matches!(panic_res, Err(TxError::Panicked(msg)) if msg.contains("invariant violated")));
    let after_panic: Flavor = ctx.db.get_json("flavors", "bastani").unwrap().unwrap();
    assert_eq!(after_panic.stock, 1);
}

#[test]
fn given_private_orders_and_public_flavors_when_reading_directly_vs_via_view_then_visibility_is_enforced() {
    let mut ctx = TestContext::new("cold-flower").with_abi(shop_abi());
    ctx.db
        .put_json(
            "flavors",
            "sheer-yakh",
            &Flavor {
                slug: "sheer-yakh".into(),
                stock: 10,
                price_cents: 1500,
            },
        )
        .unwrap();
    ctx.db
        .put_json(
            "orders",
            "1",
            &Order {
                id: 1,
                buyer: "alice".into(),
                flavor: "sheer-yakh".into(),
                qty: 2,
                created_at: ctx.clock.now_secs(),
                stripe_session_id: "cs_1".into(),
            },
        )
        .unwrap();
    ctx.db
        .put_json(
            "orders",
            "2",
            &Order {
                id: 2,
                buyer: "bob".into(),
                flavor: "sheer-yakh".into(),
                qty: 1,
                created_at: ctx.clock.now_secs(),
                stripe_session_id: "cs_2".into(),
            },
        )
        .unwrap();

    // Public direct read works
    let flavors: Vec<Flavor> = ctx.direct_read_json("flavors").unwrap();
    assert_eq!(flavors.len(), 1);

    // Private direct read rejected with 403
    let err = ctx.direct_read_json::<Order>("orders").unwrap_err();
    assert!(err.contains("403 Forbidden"));

    // Caller-scoped views return only caller's rows
    ctx.as_account("alice");
    let alice_orders = ctx.call_view(my_orders);
    assert_eq!(alice_orders.len(), 1);
    assert_eq!(alice_orders[0].id, 1);

    ctx.as_account("bob");
    let bob_orders = ctx.call_view(my_orders);
    assert_eq!(bob_orders.len(), 1);
    assert_eq!(bob_orders[0].id, 2);
}

#[test]
fn given_controllable_clock_and_http_stub_when_running_offline_checkout_then_state_and_timing_are_deterministic() {
    let start = Instant::now();

    let mut ctx = TestContext::new("cold-flower");
    ctx.clock.advance_secs(86_400);
    ctx.http.register(
        "POST",
        "https://api.stripe.com/v1/checkout/sessions",
        200,
        r#"{"id":"cs_test_001"}"#,
    );

    let resp = ctx
        .http
        .fetch(
            "POST",
            "https://api.stripe.com/v1/checkout/sessions",
            r#"{"amount":1500}"#,
        )
        .unwrap();
    assert_eq!(resp.status, 200);
    assert_eq!(ctx.http.recorded_requests().len(), 1);

    let session_id = serde_json::from_str::<serde_json::Value>(&resp.body).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();

    let order_id: u64 = ctx
        .with_action_tx::<u64, String, _>(|tx| {
            let id = (tx.next_u64() % 10_000) + 1;
            let order = Order {
                id,
                buyer: tx.sender().to_string(),
                flavor: "bastani".into(),
                qty: 1,
                created_at: tx.now_secs(),
                stripe_session_id: session_id.clone(),
            };
            tx.db.put_json("orders", id.to_string(), &order)?;
            Ok(id)
        })
        .unwrap();

    let stored: Order = ctx.db.get_json("orders", order_id.to_string()).unwrap().unwrap();
    assert_eq!(stored.stripe_session_id, "cs_test_001");
    assert_eq!(stored.created_at, 1_700_086_400);
    assert_eq!(ctx.committed_tx_count(), 1);

    // CI fixture speed budget (< 50 ms)
    assert!(
        start.elapsed().as_millis() < 50,
        "Cold TestContext fixture exceeded 50 ms budget: {:?}",
        start.elapsed()
    );
}
