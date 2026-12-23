//! Private-by-default table visibility, caller-scoped `#[view]` context, and
//! `muabase.service_abi.v1` schema definitions shared with `muabase gen`.

use serde::{Deserialize, Serialize};
use std::fmt;

pub const SERVICE_ABI_VERSION: &str = "muabase.service_abi.v1";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TableVisibility {
    /// Default: clients cannot read this table directly; reads must go through a `#[view]`.
    #[default]
    Private,
    /// Explicitly world-readable by clients over GraphQL and SSE/WS subscriptions.
    Public,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ScalarType {
    String,
    Bool,
    U64,
    I64,
    Cents,
    Bps,
    TokenUnits4,
    Hex32,
    Account,
    Json,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldAbi {
    pub name: String,
    #[serde(rename = "type")]
    pub ty: ScalarType,
    #[serde(default)]
    pub optional: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableAbi {
    pub name: String,
    #[serde(default)]
    pub visibility: TableVisibility,
    pub primary_key: String,
    pub fields: Vec<FieldAbi>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionAbi {
    pub name: String,
    pub params: Vec<FieldAbi>,
    pub returns: Option<ScalarType>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewAbi {
    pub name: String,
    pub params: Vec<FieldAbi>,
    /// Name of a row struct (e.g. a table name) or scalar return descriptor.
    pub returns_row: String,
    #[serde(default)]
    pub returns_list: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceAbiSchema {
    pub version: String,
    pub service: String,
    #[serde(default)]
    pub tables: Vec<TableAbi>,
    #[serde(default)]
    pub actions: Vec<ActionAbi>,
    #[serde(default)]
    pub views: Vec<ViewAbi>,
}

impl ServiceAbiSchema {
    pub fn new(service: impl Into<String>) -> Self {
        Self {
            version: SERVICE_ABI_VERSION.to_string(),
            service: service.into(),
            tables: Vec::new(),
            actions: Vec::new(),
            views: Vec::new(),
        }
    }

    pub fn table(&self, name: &str) -> Option<&TableAbi> {
        self.tables.iter().find(|t| t.name == name)
    }

    pub fn public_tables(&self) -> impl Iterator<Item = &TableAbi> {
        self.tables
            .iter()
            .filter(|t| t.visibility == TableVisibility::Public)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AccessError {
    TableNotFound {
        service: String,
        table: String,
    },
    PrivateTableDenied {
        service: String,
        table: String,
        caller: String,
    },
}

impl AccessError {
    pub fn status_code(&self) -> u16 {
        match self {
            Self::TableNotFound { .. } => 404,
            Self::PrivateTableDenied { .. } => 403,
        }
    }
}

impl fmt::Display for AccessError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TableNotFound { service, table } => {
                write!(f, "Table '{service}::{table}' not found")
            }
            Self::PrivateTableDenied {
                service,
                table,
                caller,
            } => write!(
                f,
                "403 Forbidden: table '{service}::{table}' is private; caller '{caller}' must read via a #[view]"
            ),
        }
    }
}

impl std::error::Error for AccessError {}

/// Enforces private-by-default direct read access against a `ServiceAbiSchema`.
pub struct TableAccessGate;

impl TableAccessGate {
    pub fn assert_direct_read(
        abi: &ServiceAbiSchema,
        table_name: &str,
        caller: &str,
    ) -> Result<(), AccessError> {
        let Some(table) = abi.table(table_name) else {
            return Err(AccessError::TableNotFound {
                service: abi.service.clone(),
                table: table_name.to_string(),
            });
        };
        if table.visibility != TableVisibility::Public {
            return Err(AccessError::PrivateTableDenied {
                service: abi.service.clone(),
                table: table_name.to_string(),
                caller: caller.to_string(),
            });
        }
        Ok(())
    }
}

/// Read-only caller context passed to `#[view]` accessors so views can filter
/// private table rows strictly by `ctx.caller()` without mutating state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ViewContext<'a> {
    service: &'a str,
    caller: &'a str,
}

impl<'a> ViewContext<'a> {
    pub const fn new(service: &'a str, caller: &'a str) -> Self {
        Self { service, caller }
    }

    pub const fn service(&self) -> &'a str {
        self.service
    }

    pub const fn caller(&self) -> &'a str {
        self.caller
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Debug, Clone, PartialEq, Eq)]
    struct OrderRow {
        id: u64,
        buyer: String,
        total_cents: u64,
    }

    fn sample_shop_abi() -> ServiceAbiSchema {
        let mut abi = ServiceAbiSchema::new("shop");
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
        });
        abi.tables.push(TableAbi {
            name: "OrderTable".into(),
            visibility: TableVisibility::default(), // Private by default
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
        });
        abi.views.push(ViewAbi {
            name: "myOrders".into(),
            params: vec![],
            returns_row: "OrderTable".into(),
            returns_list: true,
        });
        abi
    }

    fn my_orders_view(ctx: &ViewContext<'_>, rows: &[OrderRow]) -> Vec<OrderRow> {
        rows.iter()
            .filter(|r| r.buyer == ctx.caller())
            .cloned()
            .collect()
    }

    #[test]
    fn given_private_and_public_tables_when_accessed_directly_or_via_view_then_access_is_enforced() {
        let abi = sample_shop_abi();

        // Direct read on public FlavorTable succeeds
        assert!(TableAccessGate::assert_direct_read(&abi, "FlavorTable", "alice").is_ok());

        // Direct read on private-by-default OrderTable is rejected with 403
        let denied = TableAccessGate::assert_direct_read(&abi, "OrderTable", "alice").unwrap_err();
        assert_eq!(denied.status_code(), 403);
        assert!(denied.to_string().contains("is private"));

        // Caller-scoped view returns only Alice's rows
        let rows = vec![
            OrderRow {
                id: 1,
                buyer: "alice".into(),
                total_cents: 1500,
            },
            OrderRow {
                id: 2,
                buyer: "bob".into(),
                total_cents: 3000,
            },
        ];
        let alice_ctx = ViewContext::new("shop", "alice");
        let alice_orders = my_orders_view(&alice_ctx, &rows);
        assert_eq!(alice_orders.len(), 1);
        assert_eq!(alice_orders[0].id, 1);

        // ABI JSON round-trips cleanly
        let json = serde_json::to_string(&abi).unwrap();
        let parsed: ServiceAbiSchema = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed, abi);
        assert_eq!(parsed.public_tables().count(), 1);
    }
}
