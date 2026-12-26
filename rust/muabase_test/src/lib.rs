//! In-process deterministic unit-test harness (`TestContext`) for Muabase Rust services.
//!
//! Runs actions, caller-scoped views, private/public table access checks, controllable clock,
//! deterministic PRNG, and stubbed outbound HTTP calls in milliseconds without booting `psinode`.

use muabase_core::{
    authorize_live_sql, execute_live_sql, execute_live_sql_on_rows, parse_live_sql,
    referenced_tables, AccessError, ServiceAbiSchema, SqlLiteral, SqlSource, TableAccessGate,
    ViewContext,
};
use serde::{de::DeserializeOwned, Serialize};
use std::collections::BTreeMap;
use std::fmt;
use std::panic::{catch_unwind, AssertUnwindSafe};

pub const DEFAULT_EPOCH_SECS: u64 = 1_700_000_000;
pub const DEFAULT_RNG_SEED: u64 = 0x5EED_CAFE_BABE_1234;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TestClock {
    now_secs: u64,
}

impl TestClock {
    pub const fn new(initial_secs: u64) -> Self {
        Self {
            now_secs: initial_secs,
        }
    }

    pub const fn now_secs(&self) -> u64 {
        self.now_secs
    }

    pub fn set_secs(&mut self, secs: u64) {
        self.now_secs = secs;
    }

    pub fn advance_secs(&mut self, delta: u64) {
        self.now_secs = self.now_secs.saturating_add(delta);
    }
}

/// Deterministic SplitMix64 PRNG for reproducible tests.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TestRng {
    state: u64,
}

impl TestRng {
    pub const fn new(seed: u64) -> Self {
        Self { state: seed }
    }

    pub fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
}

/// Ordered in-memory multi-table key-value store matching VeriTrie/CowArt prefix semantics.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TableStore {
    tables: BTreeMap<String, BTreeMap<Vec<u8>, Vec<u8>>>,
}

impl TableStore {
    pub fn put(&mut self, table: &str, key: impl AsRef<[u8]>, value: impl AsRef<[u8]>) {
        self.tables
            .entry(table.to_string())
            .or_default()
            .insert(key.as_ref().to_vec(), value.as_ref().to_vec());
    }

    pub fn get(&self, table: &str, key: impl AsRef<[u8]>) -> Option<&[u8]> {
        self.tables
            .get(table)
            .and_then(|t| t.get(key.as_ref()))
            .map(|v| v.as_slice())
    }

    pub fn remove(&mut self, table: &str, key: impl AsRef<[u8]>) -> bool {
        self.tables
            .get_mut(table)
            .and_then(|t| t.remove(key.as_ref()))
            .is_some()
    }

    pub fn put_json<T: Serialize>(
        &mut self,
        table: &str,
        key: impl AsRef<[u8]>,
        value: &T,
    ) -> Result<(), String> {
        let bytes = serde_json::to_vec(value).map_err(|e| format!("JSON encode failed: {e}"))?;
        self.put(table, key, bytes);
        Ok(())
    }

    pub fn get_json<T: DeserializeOwned>(
        &self,
        table: &str,
        key: impl AsRef<[u8]>,
    ) -> Result<Option<T>, String> {
        let Some(bytes) = self.get(table, key) else {
            return Ok(None);
        };
        serde_json::from_slice(bytes)
            .map(Some)
            .map_err(|e| format!("JSON decode failed: {e}"))
    }

    pub fn list_json<T: DeserializeOwned>(&self, table: &str) -> Result<Vec<T>, String> {
        let Some(rows) = self.tables.get(table) else {
            return Ok(Vec::new());
        };
        rows.values()
            .map(|raw| {
                serde_json::from_slice(raw).map_err(|e| format!("JSON decode failed: {e}"))
            })
            .collect()
    }

    pub fn scan_prefix_json<T: DeserializeOwned>(
        &self,
        table: &str,
        prefix: impl AsRef<[u8]>,
    ) -> Result<Vec<T>, String> {
        let Some(rows) = self.tables.get(table) else {
            return Ok(Vec::new());
        };
        let p = prefix.as_ref();
        rows.iter()
            .filter(|(k, _)| k.starts_with(p))
            .map(|(_, raw)| {
                serde_json::from_slice(raw).map_err(|e| format!("JSON decode failed: {e}"))
            })
            .collect()
    }

    pub fn table_names(&self) -> Vec<String> {
        self.tables.keys().cloned().collect()
    }

    pub fn len(&self, table: &str) -> usize {
        self.tables.get(table).map_or(0, BTreeMap::len)
    }
}

/// Immutable read-only datastore view passed into `#[view]` functions.
pub struct ReadOnlyTableStore<'a> {
    inner: &'a TableStore,
}

impl<'a> ReadOnlyTableStore<'a> {
    pub fn get(&self, table: &str, key: impl AsRef<[u8]>) -> Option<&[u8]> {
        self.inner.get(table, key)
    }

    pub fn get_json<T: DeserializeOwned>(
        &self,
        table: &str,
        key: impl AsRef<[u8]>,
    ) -> Result<Option<T>, String> {
        self.inner.get_json(table, key)
    }

    pub fn list_json<T: DeserializeOwned>(&self, table: &str) -> Result<Vec<T>, String> {
        self.inner.list_json(table)
    }

    pub fn scan_prefix_json<T: DeserializeOwned>(
        &self,
        table: &str,
        prefix: impl AsRef<[u8]>,
    ) -> Result<Vec<T>, String> {
        self.inner.scan_prefix_json(table, prefix)
    }

    pub fn len(&self, table: &str) -> usize {
        self.inner.len(table)
    }

    pub fn is_empty(&self, table: &str) -> bool {
        self.len(table) == 0
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpStubRequest {
    pub method: String,
    pub url: String,
    pub body: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpStubResponse {
    pub status: u16,
    pub body: String,
}

#[derive(Debug, Clone, Default)]
pub struct HttpStubResponder {
    stubs: Vec<(String, String, HttpStubResponse)>,
    recorded: Vec<HttpStubRequest>,
}

impl HttpStubResponder {
    pub fn register(
        &mut self,
        method: impl Into<String>,
        url_prefix: impl Into<String>,
        status: u16,
        body: impl Into<String>,
    ) {
        self.stubs.push((
            method.into().to_uppercase(),
            url_prefix.into(),
            HttpStubResponse {
                status,
                body: body.into(),
            },
        ));
    }

    pub fn fetch(
        &mut self,
        method: &str,
        url: &str,
        body: impl Into<String>,
    ) -> Result<HttpStubResponse, String> {
        let method_upper = method.to_uppercase();
        let req = HttpStubRequest {
            method: method_upper.clone(),
            url: url.to_string(),
            body: body.into(),
        };
        self.recorded.push(req);

        for (m, prefix, resp) in &self.stubs {
            if m == &method_upper && url.starts_with(prefix.as_str()) {
                return Ok(resp.clone());
            }
        }
        Err(format!("No HTTP stub registered for {method_upper} {url}"))
    }

    pub fn recorded_requests(&self) -> &[HttpStubRequest] {
        &self.recorded
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TxError<E> {
    Action(E),
    Panicked(String),
}

impl<E: fmt::Display> fmt::Display for TxError<E> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Action(err) => write!(f, "Action error: {err}"),
            Self::Panicked(msg) => write!(f, "Action panicked (rolled back): {msg}"),
        }
    }
}

impl<E: fmt::Debug + fmt::Display> std::error::Error for TxError<E> {}

/// Active transactional context passed into `TestContext::with_action_tx`.
pub struct ActionTx<'a> {
    pub db: &'a mut TableStore,
    sender: &'a str,
    now_secs: u64,
    rng: &'a mut TestRng,
}

impl<'a> ActionTx<'a> {
    pub const fn sender(&self) -> &'a str {
        self.sender
    }

    pub const fn now_secs(&self) -> u64 {
        self.now_secs
    }

    pub fn next_u64(&mut self) -> u64 {
        self.rng.next_u64()
    }
}

/// Self-contained in-process test harness for Muabase services.
pub struct TestContext {
    service: String,
    sender: String,
    pub clock: TestClock,
    pub rng: TestRng,
    pub db: TableStore,
    pub http: HttpStubResponder,
    abi: Option<ServiceAbiSchema>,
    committed_txs: u64,
}

impl TestContext {
    pub fn new(service: impl Into<String>) -> Self {
        Self {
            service: service.into(),
            sender: "alice".to_string(),
            clock: TestClock::new(DEFAULT_EPOCH_SECS),
            rng: TestRng::new(DEFAULT_RNG_SEED),
            db: TableStore::default(),
            http: HttpStubResponder::default(),
            abi: None,
            committed_txs: 0,
        }
    }

    pub fn with_abi(mut self, abi: ServiceAbiSchema) -> Self {
        self.abi = Some(abi);
        self
    }

    pub fn as_account(&mut self, account: impl Into<String>) -> &mut Self {
        self.sender = account.into();
        self
    }

    pub fn sender(&self) -> &str {
        &self.sender
    }

    pub fn service(&self) -> &str {
        &self.service
    }

    pub fn committed_tx_count(&self) -> u64 {
        self.committed_txs
    }

    /// Executes an action closure atomically. Any `Err` or panic unwind rolls back
    /// all writes to `self.db` and `self.rng` completely.
    pub fn with_action_tx<T, E, F>(&mut self, f: F) -> Result<T, TxError<E>>
    where
        F: FnOnce(&mut ActionTx<'_>) -> Result<T, E>,
    {
        let db_snapshot = self.db.clone();
        let rng_snapshot = self.rng;
        let sender = self.sender.clone();
        let now = self.clock.now_secs();

        let result = catch_unwind(AssertUnwindSafe(|| {
            let mut tx = ActionTx {
                db: &mut self.db,
                sender: &sender,
                now_secs: now,
                rng: &mut self.rng,
            };
            f(&mut tx)
        }));

        match result {
            Ok(Ok(val)) => {
                self.committed_txs += 1;
                Ok(val)
            }
            Ok(Err(err)) => {
                self.db = db_snapshot;
                self.rng = rng_snapshot;
                Err(TxError::Action(err))
            }
            Err(payload) => {
                self.db = db_snapshot;
                self.rng = rng_snapshot;
                let msg = payload
                    .downcast_ref::<&str>()
                    .map(|s| (*s).to_string())
                    .or_else(|| payload.downcast_ref::<String>().cloned())
                    .unwrap_or_else(|| "non-string panic".to_string());
                Err(TxError::Panicked(msg))
            }
        }
    }

    /// Executes a read-only `#[view]` closure scoped to the active caller.
    pub fn call_view<T, F>(&self, f: F) -> T
    where
        F: FnOnce(&ViewContext<'_>, &ReadOnlyTableStore<'_>) -> T,
    {
        let vctx = ViewContext::new(&self.service, &self.sender);
        let ro = ReadOnlyTableStore { inner: &self.db };
        f(&vctx, &ro)
    }

    /// Simulates a direct client read of a table, enforcing `TableAccessGate` when an ABI is attached.
    pub fn direct_read_json<T: DeserializeOwned>(&self, table: &str) -> Result<Vec<T>, String> {
        if let Some(abi) = &self.abi {
            TableAccessGate::assert_direct_read(abi, table, &self.sender)
                .map_err(|e: AccessError| e.to_string())?;
        }
        self.db.list_json(table)
    }

    /// Executes a read-only `muabase.live_sql.v1` query against public tables, enforcing
    /// zero-RLS `TableAccessGate` visibility whenever an ABI is attached.
    pub fn query_sql(&self, sql: &str) -> Result<Vec<serde_json::Value>, String> {
        let query = parse_live_sql(sql).map_err(|e| e.to_string())?;
        if let Some(abi) = &self.abi {
            authorize_live_sql(abi, &query, &self.sender).map_err(|e| e.to_string())?;
        }
        if matches!(query.source, SqlSource::View { .. }) {
            return Err("View queries must be executed via TestContext::query_view_sql".into());
        }
        let mut tables = BTreeMap::new();
        for name in referenced_tables(&query) {
            let rows = self.db.list_json::<serde_json::Value>(&name)?;
            tables.insert(name, rows);
        }
        execute_live_sql(&query, &tables).map_err(|e| e.to_string())
    }

    /// Executes a read-only `muabase.live_sql.v1` query over a caller-scoped `#[view]`
    /// function (`SELECT ... FROM myView(...) WHERE ...`).
    pub fn query_view_sql<R, F>(&self, sql: &str, view_fn: F) -> Result<Vec<serde_json::Value>, String>
    where
        R: Serialize,
        F: FnOnce(&ViewContext<'_>, &[SqlLiteral], &ReadOnlyTableStore<'_>) -> Result<Vec<R>, String>,
    {
        let query = parse_live_sql(sql).map_err(|e| e.to_string())?;
        if let Some(abi) = &self.abi {
            authorize_live_sql(abi, &query, &self.sender).map_err(|e| e.to_string())?;
        }
        let (view_name, view_args, view_alias) = match &query.source {
            SqlSource::View { name, args, alias } => {
                (name.clone(), args.clone(), alias.clone())
            }
            SqlSource::Table { name, .. } => {
                return Err(format!(
                    "query_view_sql requires FROM view(...), got table '{name}'"
                ));
            }
        };

        let vctx = ViewContext::new(&self.service, &self.sender);
        let ro = ReadOnlyTableStore { inner: &self.db };
        let typed_rows = view_fn(&vctx, &view_args, &ro)?;
        let json_rows: Vec<serde_json::Value> = typed_rows
            .into_iter()
            .map(|r| serde_json::to_value(r).map_err(|e| format!("JSON encode failed: {e}")))
            .collect::<Result<_, _>>()?;

        execute_live_sql_on_rows(&query, &view_name, view_alias.as_deref(), &json_rows)
            .map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use muabase_core::{FieldAbi, ScalarType, TableAbi, TableVisibility, ViewAbi};
    use serde::Deserialize;
    use serde_json::json;

    #[derive(Debug, Clone, Serialize, Deserialize)]
    struct FlavorRow {
        slug: String,
        price_cents: u64,
    }

    #[derive(Debug, Clone, Serialize, Deserialize)]
    struct OrderRow {
        id: u64,
        buyer: String,
        total_cents: u64,
    }

    fn test_abi() -> ServiceAbiSchema {
        let mut abi = ServiceAbiSchema::new("cold-flower");
        abi.tables.push(TableAbi {
            name: "FlavorTable".into(),
            visibility: TableVisibility::Public,
            primary_key: "slug".into(),
            fields: vec![
                FieldAbi {
                    name: "slug".into(),
                    ty: ScalarType::String,
                    optional: false,
                },
                FieldAbi {
                    name: "price_cents".into(),
                    ty: ScalarType::Cents,
                    optional: false,
                },
            ],
            indexes: vec![],
        });
        abi.tables.push(TableAbi {
            name: "OrderTable".into(),
            visibility: TableVisibility::Private,
            primary_key: "id".into(),
            fields: vec![
                FieldAbi {
                    name: "id".into(),
                    ty: ScalarType::U64,
                    optional: false,
                },
                FieldAbi {
                    name: "buyer".into(),
                    ty: ScalarType::Account,
                    optional: false,
                },
                FieldAbi {
                    name: "total_cents".into(),
                    ty: ScalarType::Cents,
                    optional: false,
                },
            ],
            indexes: vec![],
        });
        abi.views.push(ViewAbi {
            name: "myOrders".into(),
            params: vec![],
            returns_row: "OrderTable".into(),
            returns_list: true,
        });
        abi
    }

    #[test]
    fn given_public_and_private_tables_when_querying_sql_then_public_and_view_work_while_private_denies_403() {
        let mut ctx = TestContext::new("cold-flower").with_abi(test_abi());
        ctx.db
            .put_json(
                "FlavorTable",
                "bastani",
                &FlavorRow {
                    slug: "bastani".into(),
                    price_cents: 1500,
                },
            )
            .unwrap();
        ctx.db
            .put_json(
                "OrderTable",
                "1",
                &OrderRow {
                    id: 1,
                    buyer: "alice".into(),
                    total_cents: 1500,
                },
            )
            .unwrap();
        ctx.db
            .put_json(
                "OrderTable",
                "2",
                &OrderRow {
                    id: 2,
                    buyer: "bob".into(),
                    total_cents: 3000,
                },
            )
            .unwrap();
        ctx.db
            .put_json(
                "OrderTable",
                "3",
                &OrderRow {
                    id: 3,
                    buyer: "alice".into(),
                    total_cents: 800,
                },
            )
            .unwrap();

        assert_eq!(
            ctx.db.table_names(),
            vec!["FlavorTable".to_string(), "OrderTable".to_string()]
        );

        // Both alice and bob can query public FlavorTable via SQL
        ctx.as_account("alice");
        let alice_flavors = ctx
            .query_sql("SELECT slug, price_cents FROM FlavorTable WHERE price_cents >= 1000")
            .unwrap();
        assert_eq!(alice_flavors, vec![json!({"slug": "bastani", "price_cents": 1500})]);

        ctx.as_account("bob");
        let bob_flavors = ctx
            .query_sql("SELECT slug FROM FlavorTable")
            .unwrap();
        assert_eq!(bob_flavors, vec![json!({"slug": "bastani"})]);

        // Direct SQL read on private OrderTable fails with 403 Forbidden (zero SQL RLS)
        let denied = ctx.query_sql("SELECT * FROM OrderTable").unwrap_err();
        assert!(denied.contains("403 Forbidden"));

        // Caller-scoped view SQL filters by caller and evaluates SQL WHERE/SELECT
        let my_orders_fn = |vctx: &ViewContext<'_>, _args: &[SqlLiteral], db: &ReadOnlyTableStore<'_>| {
            let rows: Vec<OrderRow> = db.list_json("OrderTable")?;
            Ok(rows
                .into_iter()
                .filter(|r| r.buyer == vctx.caller())
                .collect())
        };

        ctx.as_account("alice");
        let alice_orders = ctx
            .query_view_sql(
                "SELECT id, total_cents FROM myOrders() WHERE total_cents >= 1000",
                my_orders_fn,
            )
            .unwrap();
        assert_eq!(alice_orders, vec![json!({"id": 1, "total_cents": 1500})]);

        ctx.as_account("bob");
        let bob_orders = ctx
            .query_view_sql(
                "SELECT id, total_cents FROM myOrders() WHERE total_cents >= 1000",
                my_orders_fn,
            )
            .unwrap();
        assert_eq!(bob_orders, vec![json!({"id": 2, "total_cents": 3000})]);
    }
}
