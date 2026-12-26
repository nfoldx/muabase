//! Bounded read-only live SQL parser, zero-RLS `TableAccessGate` / `#[view]`
//! authorizer, and exact-integer in-memory executor (`muabase.live_sql.v1`).

use crate::views::{AccessError, FieldAbi, ScalarType, ServiceAbiSchema, TableAbi, TableAccessGate};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

pub const LIVE_SQL_VERSION: &str = "muabase.live_sql.v1";
pub const MAX_LIVE_SQL_JOINS: usize = 2;
pub const MAX_LIVE_SQL_GROUPS: usize = 4096;

const FORBIDDEN_KEYWORDS: &[&str] = &[
    "INSERT",
    "UPDATE",
    "DELETE",
    "DROP",
    "ALTER",
    "CREATE",
    "TRUNCATE",
    "POLICY",
    "GRANT",
    "REVOKE",
    "PRAGMA",
    "ATTACH",
    "SECURITY",
    "EXECUTE",
    "BEGIN",
    "COMMIT",
    "ROLLBACK",
];

const CLAUSE_BOUNDARIES: &[&str] = &[
    "INNER",
    "JOIN",
    "LEFT",
    "RIGHT",
    "FULL",
    "CROSS",
    "OUTER",
    "NATURAL",
    "WHERE",
    "ORDER",
    "LIMIT",
    "OFFSET",
    "GROUP",
    "HAVING",
    "UNION",
    "ON",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum SqlLiteral {
    Null,
    Bool(bool),
    Int(i128),
    Str(String),
    Hex(String),
    Param(u32),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SqlCompareOp {
    Eq,
    Neq,
    Lt,
    Lte,
    Gt,
    Gte,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SqlColumnRef {
    pub table_or_alias: Option<String>,
    pub column: String,
    pub output_alias: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum SqlSource {
    Table {
        name: String,
        alias: Option<String>,
    },
    View {
        name: String,
        args: Vec<SqlLiteral>,
        alias: Option<String>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SqlJoinKind {
    #[default]
    Inner,
    Left,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum SqlAggregateFunc {
    Count,
    Sum,
    Min,
    Max,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SqlAggregate {
    pub func: SqlAggregateFunc,
    /// `None` is permitted only for `COUNT(*)`.
    pub column: Option<SqlColumnRef>,
    pub output_alias: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum SqlSelectItem {
    Column(SqlColumnRef),
    Aggregate(SqlAggregate),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum SqlProjection {
    All,
    TableAll(String),
    Columns(Vec<SqlColumnRef>),
    Items(Vec<SqlSelectItem>),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SqlJoin {
    #[serde(default)]
    pub kind: SqlJoinKind,
    pub table: String,
    pub alias: Option<String>,
    pub left: SqlColumnRef,
    pub right: SqlColumnRef,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SqlOrderBy {
    pub column: SqlColumnRef,
    pub descending: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum SqlExpr {
    Comparison {
        column: SqlColumnRef,
        op: SqlCompareOp,
        rhs: SqlLiteral,
    },
    Between {
        column: SqlColumnRef,
        low: SqlLiteral,
        high: SqlLiteral,
        negated: bool,
    },
    InList {
        column: SqlColumnRef,
        list: Vec<SqlLiteral>,
        negated: bool,
    },
    IsNull {
        column: SqlColumnRef,
        negated: bool,
    },
    Like {
        column: SqlColumnRef,
        pattern: SqlLiteral,
        negated: bool,
    },
    And(Box<SqlExpr>, Box<SqlExpr>),
    Or(Box<SqlExpr>, Box<SqlExpr>),
    Not(Box<SqlExpr>),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LiveSqlQuery {
    pub projection: SqlProjection,
    pub source: SqlSource,
    pub joins: Vec<SqlJoin>,
    pub where_expr: Option<SqlExpr>,
    #[serde(default)]
    pub group_by: Vec<SqlColumnRef>,
    pub order_by: Vec<SqlOrderBy>,
    pub limit: Option<u64>,
    pub offset: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveSqlPage {
    pub rows: Vec<Value>,
    pub has_more: bool,
    pub next_offset: Option<u64>,
    pub total_matched: u64,
    pub index_used: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LiveSqlError {
    Syntax(String),
    ForbiddenKeyword(String),
    FloatProhibited(String),
    UnboundedJoin(String),
    Access(AccessError),
    ViewNotFound { service: String, view: String },
    SchemaMismatch(String),
}

impl LiveSqlError {
    pub fn status_code(&self) -> u16 {
        match self {
            Self::Access(AccessError::PrivateTableDenied { .. }) => 403,
            Self::Access(AccessError::TableNotFound { .. }) | Self::ViewNotFound { .. } => 404,
            _ => 400,
        }
    }
}

impl fmt::Display for LiveSqlError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Syntax(msg)
            | Self::ForbiddenKeyword(msg)
            | Self::FloatProhibited(msg)
            | Self::UnboundedJoin(msg)
            | Self::SchemaMismatch(msg) => write!(f, "{msg}"),
            Self::Access(err) => write!(f, "{err}"),
            Self::ViewNotFound { service, view } => {
                write!(f, "View '{service}::{view}' not found")
            }
        }
    }
}

impl std::error::Error for LiveSqlError {}

impl From<AccessError> for LiveSqlError {
    fn from(err: AccessError) -> Self {
        Self::Access(err)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum TokKind {
    End,
    Ident(String, String), // raw, upper
    Str(String),
    Int(String),
    Hex(String),
    Param(u32),
    Star,
    Comma,
    Dot,
    LParen,
    RParen,
    Semicolon,
    Eq,
    Neq,
    Lt,
    Lte,
    Gt,
    Gte,
    Minus,
}

#[derive(Debug, Clone)]
struct Token {
    kind: TokKind,
    pos: usize,
}

fn is_ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_'
}

fn is_ident_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn tokenize(sql: &str) -> Result<Vec<Token>, LiveSqlError> {
    let bytes = sql.as_bytes();
    let n = bytes.len();
    let mut i = 0;
    let mut tokens = Vec::new();

    while i < n {
        let b = bytes[i];
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if b == b'-' && i + 1 < n && bytes[i + 1] == b'-' {
            i += 2;
            while i < n && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }

        if b == b'\'' {
            let start = i;
            i += 1;
            let mut val = String::new();
            let mut closed = false;
            while i < n {
                if bytes[i] == b'\'' {
                    if i + 1 < n && bytes[i + 1] == b'\'' {
                        val.push('\'');
                        i += 2;
                        continue;
                    }
                    closed = true;
                    i += 1;
                    break;
                }
                let ch = sql[i..]
                    .chars()
                    .next()
                    .ok_or_else(|| LiveSqlError::Syntax("Invalid UTF-8 in string".into()))?;
                val.push(ch);
                i += ch.len_utf8();
            }
            if !closed {
                return Err(LiveSqlError::Syntax(format!(
                    "Unterminated string literal at offset {start}"
                )));
            }
            tokens.push(Token {
                kind: TokKind::Str(val),
                pos: start,
            });
            continue;
        }

        if b == b'0' && i + 1 < n && (bytes[i + 1] == b'x' || bytes[i + 1] == b'X') {
            let start = i;
            i += 2;
            let mut hex = String::from("0x");
            while i < n && bytes[i].is_ascii_hexdigit() {
                hex.push((bytes[i] as char).to_ascii_lowercase());
                i += 1;
            }
            if hex.len() == 2 || (i < n && is_ident_char(bytes[i])) {
                return Err(LiveSqlError::Syntax(format!(
                    "Invalid hexadecimal literal at offset {start}"
                )));
            }
            tokens.push(Token {
                kind: TokKind::Hex(hex),
                pos: start,
            });
            continue;
        }

        if (b == b'x' || b == b'X') && i + 1 < n && bytes[i + 1] == b'\'' {
            let start = i;
            i += 2;
            let mut hex = String::from("0x");
            let mut closed = false;
            while i < n {
                if bytes[i] == b'\'' {
                    closed = true;
                    i += 1;
                    break;
                }
                if !bytes[i].is_ascii_hexdigit() {
                    return Err(LiveSqlError::Syntax(format!(
                        "Invalid character in X'...' hex literal at offset {i}"
                    )));
                }
                hex.push((bytes[i] as char).to_ascii_lowercase());
                i += 1;
            }
            if !closed || hex.len() == 2 {
                return Err(LiveSqlError::Syntax(format!(
                    "Invalid X'...' hex literal at offset {start}"
                )));
            }
            tokens.push(Token {
                kind: TokKind::Hex(hex),
                pos: start,
            });
            continue;
        }

        if b == b'$' {
            let start = i;
            i += 1;
            let dstart = i;
            while i < n && bytes[i].is_ascii_digit() {
                i += 1;
            }
            if i == dstart {
                return Err(LiveSqlError::Syntax(format!(
                    "Expected parameter index after '$' at offset {start}"
                )));
            }
            let idx: u32 = sql[dstart..i]
                .parse()
                .map_err(|_| LiveSqlError::Syntax("Invalid parameter index".into()))?;
            if idx == 0 {
                return Err(LiveSqlError::Syntax(
                    "Parameter placeholders must be 1-based positive integers ($1, $2, ...)".into(),
                ));
            }
            tokens.push(Token {
                kind: TokKind::Param(idx),
                pos: start,
            });
            continue;
        }

        if b.is_ascii_digit() {
            let start = i;
            while i < n && bytes[i].is_ascii_digit() {
                i += 1;
            }
            if i < n && (bytes[i] == b'.' || bytes[i] == b'e' || bytes[i] == b'E') {
                return Err(LiveSqlError::FloatProhibited(
                    "Floating-point literals are prohibited in muabase.live_sql.v1; use exact integer minor units or basis points".into(),
                ));
            }
            if i < n && is_ident_start(bytes[i]) {
                return Err(LiveSqlError::Syntax(format!(
                    "Invalid numeric token at offset {start}"
                )));
            }
            tokens.push(Token {
                kind: TokKind::Int(sql[start..i].to_string()),
                pos: start,
            });
            continue;
        }

        if is_ident_start(b) {
            let start = i;
            i += 1;
            while i < n && is_ident_char(bytes[i]) {
                i += 1;
            }
            let raw = sql[start..i].to_string();
            let upper = raw.to_ascii_uppercase();
            if FORBIDDEN_KEYWORDS.contains(&upper.as_str()) {
                return Err(LiveSqlError::ForbiddenKeyword(format!(
                    "Forbidden SQL keyword '{upper}' in read-only live SQL query (zero DML/DDL/RLS)"
                )));
            }
            tokens.push(Token {
                kind: TokKind::Ident(raw, upper),
                pos: start,
            });
            continue;
        }

        if b == b'!' && i + 1 < n && bytes[i + 1] == b'=' {
            tokens.push(Token {
                kind: TokKind::Neq,
                pos: i,
            });
            i += 2;
            continue;
        }
        if b == b'<' && i + 1 < n && bytes[i + 1] == b'>' {
            tokens.push(Token {
                kind: TokKind::Neq,
                pos: i,
            });
            i += 2;
            continue;
        }
        if b == b'<' && i + 1 < n && bytes[i + 1] == b'=' {
            tokens.push(Token {
                kind: TokKind::Lte,
                pos: i,
            });
            i += 2;
            continue;
        }
        if b == b'>' && i + 1 < n && bytes[i + 1] == b'=' {
            tokens.push(Token {
                kind: TokKind::Gte,
                pos: i,
            });
            i += 2;
            continue;
        }

        let kind = match b {
            b'*' => TokKind::Star,
            b',' => TokKind::Comma,
            b'.' => TokKind::Dot,
            b'(' => TokKind::LParen,
            b')' => TokKind::RParen,
            b';' => TokKind::Semicolon,
            b'=' => TokKind::Eq,
            b'<' => TokKind::Lt,
            b'>' => TokKind::Gt,
            b'-' => TokKind::Minus,
            other => {
                return Err(LiveSqlError::Syntax(format!(
                    "Unexpected character '{}' at offset {i}",
                    other as char
                )))
            }
        };
        tokens.push(Token { kind, pos: i });
        i += 1;
    }

    tokens.push(Token {
        kind: TokKind::End,
        pos: n,
    });
    Ok(tokens)
}

struct Parser {
    tokens: Vec<Token>,
    pos: usize,
}

impl Parser {
    fn new(tokens: Vec<Token>) -> Self {
        Self { tokens, pos: 0 }
    }

    fn peek(&self, offset: usize) -> &Token {
        let idx = (self.pos + offset).min(self.tokens.len() - 1);
        &self.tokens[idx]
    }

    fn advance(&mut self) -> Token {
        let cur = self.peek(0).clone();
        if self.pos + 1 < self.tokens.len() {
            self.pos += 1;
        }
        cur
    }

    fn match_kw(&self, kw: &str) -> bool {
        matches!(&self.peek(0).kind, TokKind::Ident(_, upper) if upper == kw)
    }

    fn consume_kw(&mut self, kw: &str) -> bool {
        if self.match_kw(kw) {
            self.advance();
            true
        } else {
            false
        }
    }

    fn parse_ident(&mut self, context: &str) -> Result<(String, String), LiveSqlError> {
        match &self.peek(0).kind {
            TokKind::Ident(raw, upper) => {
                let out = (raw.clone(), upper.clone());
                self.advance();
                Ok(out)
            }
            _ => Err(LiveSqlError::Syntax(format!(
                "Expected {context} at offset {}",
                self.peek(0).pos
            ))),
        }
    }

    fn parse_column_ref(&mut self) -> Result<SqlColumnRef, LiveSqlError> {
        let (first, _) = self.parse_ident("column identifier")?;
        if matches!(self.peek(0).kind, TokKind::Dot) {
            self.advance();
            let (col, _) = self.parse_ident("column name after '.'")?;
            Ok(SqlColumnRef {
                table_or_alias: Some(first),
                column: col,
                output_alias: None,
            })
        } else {
            Ok(SqlColumnRef {
                table_or_alias: None,
                column: first,
                output_alias: None,
            })
        }
    }

    fn parse_optional_alias(&mut self) -> Result<Option<String>, LiveSqlError> {
        if self.consume_kw("AS") {
            let (raw, upper) = self.parse_ident("alias after AS")?;
            if CLAUSE_BOUNDARIES.contains(&upper.as_str()) {
                return Err(LiveSqlError::Syntax(format!(
                    "Reserved keyword '{upper}' cannot be used as an alias"
                )));
            }
            return Ok(Some(raw));
        }
        if let TokKind::Ident(raw, upper) = &self.peek(0).kind {
            if !CLAUSE_BOUNDARIES.contains(&upper.as_str()) {
                let alias = raw.clone();
                self.advance();
                return Ok(Some(alias));
            }
        }
        Ok(None)
    }

    fn parse_literal(&mut self) -> Result<SqlLiteral, LiveSqlError> {
        let tok = self.peek(0).clone();
        match tok.kind {
            TokKind::Str(s) => {
                self.advance();
                Ok(SqlLiteral::Str(s))
            }
            TokKind::Hex(h) => {
                self.advance();
                Ok(SqlLiteral::Hex(h))
            }
            TokKind::Param(idx) => {
                self.advance();
                Ok(SqlLiteral::Param(idx))
            }
            TokKind::Minus => {
                self.advance();
                match &self.peek(0).kind {
                    TokKind::Int(digits) => {
                        let neg = format!("-{digits}");
                        let val: i128 = neg.parse().map_err(|_| {
                            LiveSqlError::Syntax(format!("Integer overflow in literal '{neg}'"))
                        })?;
                        self.advance();
                        Ok(SqlLiteral::Int(val))
                    }
                    _ => Err(LiveSqlError::Syntax(
                        "Expected integer digits after unary '-'".into(),
                    )),
                }
            }
            TokKind::Int(digits) => {
                let val: i128 = digits.parse().map_err(|_| {
                    LiveSqlError::Syntax(format!("Integer overflow in literal '{digits}'"))
                })?;
                self.advance();
                Ok(SqlLiteral::Int(val))
            }
            TokKind::Ident(_, upper) if upper == "TRUE" => {
                self.advance();
                Ok(SqlLiteral::Bool(true))
            }
            TokKind::Ident(_, upper) if upper == "FALSE" => {
                self.advance();
                Ok(SqlLiteral::Bool(false))
            }
            TokKind::Ident(_, upper) if upper == "NULL" => {
                self.advance();
                Ok(SqlLiteral::Null)
            }
            _ => Err(LiveSqlError::Syntax(format!(
                "Expected literal value at offset {}",
                tok.pos
            ))),
        }
    }

    fn parse_u64(&mut self, clause: &str) -> Result<u64, LiveSqlError> {
        match &self.peek(0).kind {
            TokKind::Int(digits) => {
                let v: u64 = digits.parse().map_err(|_| {
                    LiveSqlError::Syntax(format!("{clause} requires an unsigned 64-bit integer"))
                })?;
                self.advance();
                Ok(v)
            }
            _ => Err(LiveSqlError::Syntax(format!(
                "{clause} requires a non-negative integer literal"
            ))),
        }
    }

    fn parse_projection(&mut self) -> Result<SqlProjection, LiveSqlError> {
        if matches!(self.peek(0).kind, TokKind::Star) {
            self.advance();
            return Ok(SqlProjection::All);
        }
        if let (TokKind::Ident(table, _), TokKind::Dot, TokKind::Star) = (
            &self.peek(0).kind,
            &self.peek(1).kind,
            &self.peek(2).kind,
        ) {
            let table_name = table.clone();
            self.advance();
            self.advance();
            self.advance();
            return Ok(SqlProjection::TableAll(table_name));
        }

        let mut items = Vec::new();
        let mut has_agg = false;
        loop {
            if let TokKind::Ident(_, upper) = &self.peek(0).kind {
                if matches!(self.peek(1).kind, TokKind::LParen) {
                    let upper_owned = upper.clone();
                    if upper_owned == "AVG" {
                        return Err(LiveSqlError::FloatProhibited(
                            "AVG() is prohibited in muabase.live_sql.v1 because it produces floating-point values; use exact-integer SUM() and COUNT()".into(),
                        ));
                    }
                    let func = match upper_owned.as_str() {
                        "COUNT" => SqlAggregateFunc::Count,
                        "SUM" => SqlAggregateFunc::Sum,
                        "MIN" => SqlAggregateFunc::Min,
                        "MAX" => SqlAggregateFunc::Max,
                        other => {
                            return Err(LiveSqlError::Syntax(format!(
                                "Unsupported SQL function '{other}(...)' in {LIVE_SQL_VERSION}; supported: COUNT, SUM, MIN, MAX"
                            )));
                        }
                    };
                    self.advance(); // func name
                    self.advance(); // '('
                    let column = if matches!(self.peek(0).kind, TokKind::Star) {
                        if func != SqlAggregateFunc::Count {
                            return Err(LiveSqlError::Syntax(format!(
                                "Only COUNT(*) accepts '*' argument, not {upper_owned}(*)"
                            )));
                        }
                        self.advance();
                        None
                    } else {
                        Some(self.parse_column_ref()?)
                    };
                    if !matches!(self.peek(0).kind, TokKind::RParen) {
                        return Err(LiveSqlError::Syntax(format!(
                            "Expected ')' closing {upper_owned}(...)"
                        )));
                    }
                    self.advance();
                    let output_alias = if self.consume_kw("AS") {
                        let (alias, _) = self.parse_ident("aggregate alias after AS")?;
                        Some(alias)
                    } else {
                        None
                    };
                    has_agg = true;
                    items.push(SqlSelectItem::Aggregate(SqlAggregate {
                        func,
                        column,
                        output_alias,
                    }));
                    if matches!(self.peek(0).kind, TokKind::Comma) {
                        self.advance();
                        continue;
                    }
                    break;
                }
            }

            let mut col = self.parse_column_ref()?;
            if self.consume_kw("AS") {
                let (alias, _) = self.parse_ident("projection alias after AS")?;
                col.output_alias = Some(alias);
            }
            items.push(SqlSelectItem::Column(col));
            if matches!(self.peek(0).kind, TokKind::Comma) {
                self.advance();
                continue;
            }
            break;
        }
        if has_agg {
            Ok(SqlProjection::Items(items))
        } else {
            let cols = items
                .into_iter()
                .map(|it| match it {
                    SqlSelectItem::Column(c) => c,
                    SqlSelectItem::Aggregate(_) => unreachable!(),
                })
                .collect();
            Ok(SqlProjection::Columns(cols))
        }
    }

    fn parse_source(&mut self) -> Result<SqlSource, LiveSqlError> {
        let (name, _) = self.parse_ident("table or view name after FROM")?;
        if matches!(self.peek(0).kind, TokKind::LParen) {
            self.advance();
            let mut args = Vec::new();
            if !matches!(self.peek(0).kind, TokKind::RParen) {
                loop {
                    args.push(self.parse_literal()?);
                    if matches!(self.peek(0).kind, TokKind::Comma) {
                        self.advance();
                        continue;
                    }
                    break;
                }
            }
            if !matches!(self.peek(0).kind, TokKind::RParen) {
                return Err(LiveSqlError::Syntax(
                    "Expected ')' closing view argument list".into(),
                ));
            }
            self.advance();
            let alias = self.parse_optional_alias()?;
            Ok(SqlSource::View { name, args, alias })
        } else {
            let alias = self.parse_optional_alias()?;
            Ok(SqlSource::Table { name, alias })
        }
    }

    fn parse_joins(&mut self, source: &SqlSource) -> Result<Vec<SqlJoin>, LiveSqlError> {
        let mut joins = Vec::new();
        loop {
            for disallowed in ["CROSS", "RIGHT", "FULL", "NATURAL"] {
                if self.match_kw(disallowed) {
                    return Err(LiveSqlError::UnboundedJoin(format!(
                        "Unbounded or unsupported join ({disallowed}) is prohibited in {LIVE_SQL_VERSION}; use bounded INNER JOIN or LEFT JOIN"
                    )));
                }
            }
            if !self.match_kw("INNER") && !self.match_kw("LEFT") && !self.match_kw("JOIN") {
                break;
            }
            if matches!(source, SqlSource::View { .. }) {
                return Err(LiveSqlError::UnboundedJoin(
                    "JOIN cannot be combined with a FROM view(...) call".into(),
                ));
            }
            if joins.len() >= MAX_LIVE_SQL_JOINS {
                return Err(LiveSqlError::UnboundedJoin(format!(
                    "Exceeded maximum of {MAX_LIVE_SQL_JOINS} JOIN clauses"
                )));
            }
            let kind = if self.consume_kw("LEFT") {
                let _ = self.consume_kw("OUTER");
                if !self.consume_kw("JOIN") {
                    return Err(LiveSqlError::Syntax("Expected JOIN after LEFT".into()));
                }
                SqlJoinKind::Left
            } else if self.consume_kw("INNER") {
                if !self.consume_kw("JOIN") {
                    return Err(LiveSqlError::Syntax("Expected JOIN after INNER".into()));
                }
                SqlJoinKind::Inner
            } else if self.consume_kw("JOIN") {
                SqlJoinKind::Inner
            } else {
                return Err(LiveSqlError::Syntax("Expected JOIN".into()));
            };
            let (table, upper) = self.parse_ident("joined table name")?;
            if CLAUSE_BOUNDARIES.contains(&upper.as_str()) {
                return Err(LiveSqlError::Syntax(format!(
                    "Expected table name, got keyword '{upper}'"
                )));
            }
            let alias = self.parse_optional_alias()?;
            if !self.consume_kw("ON") {
                return Err(LiveSqlError::UnboundedJoin(
                    "JOIN requires an explicit equi-join ON <left_col> = <right_col> clause"
                        .into(),
                ));
            }
            let left = self.parse_column_ref()?;
            if !matches!(self.peek(0).kind, TokKind::Eq) {
                return Err(LiveSqlError::UnboundedJoin(
                    "JOIN ON clause must use '=' equi-join operator".into(),
                ));
            }
            self.advance();
            let right = self.parse_column_ref()?;
            joins.push(SqlJoin {
                kind,
                table,
                alias,
                left,
                right,
            });
        }
        Ok(joins)
    }

    fn parse_or(&mut self) -> Result<SqlExpr, LiveSqlError> {
        let mut left = self.parse_and()?;
        while self.consume_kw("OR") {
            let right = self.parse_and()?;
            left = SqlExpr::Or(Box::new(left), Box::new(right));
        }
        Ok(left)
    }

    fn parse_and(&mut self) -> Result<SqlExpr, LiveSqlError> {
        let mut left = self.parse_not()?;
        while self.consume_kw("AND") {
            let right = self.parse_not()?;
            left = SqlExpr::And(Box::new(left), Box::new(right));
        }
        Ok(left)
    }

    fn parse_not(&mut self) -> Result<SqlExpr, LiveSqlError> {
        if self.consume_kw("NOT") {
            let child = self.parse_not()?;
            return Ok(SqlExpr::Not(Box::new(child)));
        }
        self.parse_primary()
    }

    fn parse_primary(&mut self) -> Result<SqlExpr, LiveSqlError> {
        if matches!(self.peek(0).kind, TokKind::LParen) {
            self.advance();
            let inner = self.parse_or()?;
            if !matches!(self.peek(0).kind, TokKind::RParen) {
                return Err(LiveSqlError::Syntax(
                    "Expected ')' closing grouped predicate".into(),
                ));
            }
            self.advance();
            return Ok(inner);
        }

        let column = self.parse_column_ref()?;

        if self.consume_kw("IS") {
            let negated = self.consume_kw("NOT");
            if !self.consume_kw("NULL") {
                return Err(LiveSqlError::Syntax("Expected NULL after IS".into()));
            }
            return Ok(SqlExpr::IsNull { column, negated });
        }

        let trailing_not = self.consume_kw("NOT");

        if self.consume_kw("IN") {
            if !matches!(self.peek(0).kind, TokKind::LParen) {
                return Err(LiveSqlError::Syntax("Expected '(' after IN".into()));
            }
            self.advance();
            if self.match_kw("SELECT") {
                return Err(LiveSqlError::Syntax(format!(
                    "Subqueries in IN (...) are unsupported in {LIVE_SQL_VERSION}"
                )));
            }
            let mut list = Vec::new();
            loop {
                list.push(self.parse_literal()?);
                if matches!(self.peek(0).kind, TokKind::Comma) {
                    self.advance();
                    continue;
                }
                break;
            }
            if !matches!(self.peek(0).kind, TokKind::RParen) {
                return Err(LiveSqlError::Syntax("Expected ')' closing IN list".into()));
            }
            self.advance();
            return Ok(SqlExpr::InList {
                column,
                list,
                negated: trailing_not,
            });
        }

        if self.consume_kw("BETWEEN") {
            let low = self.parse_literal()?;
            if !self.consume_kw("AND") {
                return Err(LiveSqlError::Syntax(
                    "Expected AND in BETWEEN predicate".into(),
                ));
            }
            let high = self.parse_literal()?;
            return Ok(SqlExpr::Between {
                column,
                low,
                high,
                negated: trailing_not,
            });
        }

        if self.consume_kw("LIKE") {
            let pattern = self.parse_literal()?;
            if !matches!(pattern, SqlLiteral::Str(_) | SqlLiteral::Param(_)) {
                return Err(LiveSqlError::Syntax(
                    "LIKE pattern must be a string literal or parameter".into(),
                ));
            }
            return Ok(SqlExpr::Like {
                column,
                pattern,
                negated: trailing_not,
            });
        }

        if trailing_not {
            return Err(LiveSqlError::Syntax(
                "Expected IN, BETWEEN, or LIKE after NOT".into(),
            ));
        }

        let op = match self.peek(0).kind {
            TokKind::Eq => SqlCompareOp::Eq,
            TokKind::Neq => SqlCompareOp::Neq,
            TokKind::Lt => SqlCompareOp::Lt,
            TokKind::Lte => SqlCompareOp::Lte,
            TokKind::Gt => SqlCompareOp::Gt,
            TokKind::Gte => SqlCompareOp::Gte,
            _ => {
                return Err(LiveSqlError::Syntax(format!(
                    "Expected comparison operator at offset {}",
                    self.peek(0).pos
                )))
            }
        };
        self.advance();
        let rhs = self.parse_literal()?;
        Ok(SqlExpr::Comparison { column, op, rhs })
    }

    fn parse_query(&mut self) -> Result<LiveSqlQuery, LiveSqlError> {
        if matches!(self.peek(0).kind, TokKind::End) {
            return Err(LiveSqlError::Syntax("Live SQL query cannot be empty".into()));
        }
        if !self.consume_kw("SELECT") {
            return Err(LiveSqlError::Syntax(
                "Live SQL queries must begin with SELECT".into(),
            ));
        }
        let projection = self.parse_projection()?;
        if !self.consume_kw("FROM") {
            return Err(LiveSqlError::Syntax("Expected FROM clause".into()));
        }
        let source = self.parse_source()?;
        let joins = self.parse_joins(&source)?;
        let where_expr = if self.consume_kw("WHERE") {
            Some(self.parse_or()?)
        } else {
            None
        };

        let mut group_by = Vec::new();
        if self.consume_kw("GROUP") {
            if !self.consume_kw("BY") {
                return Err(LiveSqlError::Syntax("Expected BY after GROUP".into()));
            }
            loop {
                group_by.push(self.parse_column_ref()?);
                if matches!(self.peek(0).kind, TokKind::Comma) {
                    self.advance();
                    continue;
                }
                break;
            }
        }

        let mut order_by = Vec::new();
        if self.consume_kw("ORDER") {
            if !self.consume_kw("BY") {
                return Err(LiveSqlError::Syntax("Expected BY after ORDER".into()));
            }
            loop {
                let column = self.parse_column_ref()?;
                let descending = if self.consume_kw("DESC") {
                    true
                } else {
                    self.consume_kw("ASC");
                    false
                };
                order_by.push(SqlOrderBy { column, descending });
                if matches!(self.peek(0).kind, TokKind::Comma) {
                    self.advance();
                    continue;
                }
                break;
            }
        }

        let mut limit = None;
        let mut offset = None;
        if self.consume_kw("LIMIT") {
            limit = Some(self.parse_u64("LIMIT")?);
            if self.consume_kw("OFFSET") {
                offset = Some(self.parse_u64("OFFSET")?);
            }
        } else if self.match_kw("OFFSET") {
            return Err(LiveSqlError::Syntax(
                "OFFSET requires a preceding LIMIT clause".into(),
            ));
        }

        if matches!(self.peek(0).kind, TokKind::Semicolon) {
            self.advance();
            if !matches!(self.peek(0).kind, TokKind::End) {
                return Err(LiveSqlError::Syntax(format!(
                    "Multi-statement SQL is prohibited in {LIVE_SQL_VERSION}"
                )));
            }
        } else if !matches!(self.peek(0).kind, TokKind::End) {
            return Err(LiveSqlError::Syntax(format!(
                "Unexpected token at offset {}",
                self.peek(0).pos
            )));
        }

        Ok(LiveSqlQuery {
            projection,
            source,
            joins,
            where_expr,
            group_by,
            order_by,
            limit,
            offset,
        })
    }
}

pub fn parse_live_sql(sql: &str) -> Result<LiveSqlQuery, LiveSqlError> {
    let tokens = tokenize(sql)?;
    let mut parser = Parser::new(tokens);
    parser.parse_query()
}

fn is_integer_scalar(ty: &ScalarType) -> bool {
    matches!(
        ty,
        ScalarType::U64
            | ScalarType::I64
            | ScalarType::Cents
            | ScalarType::Bps
            | ScalarType::TokenUnits4
    )
}

fn check_literal_type(
    field_name: &str,
    ty: &ScalarType,
    optional: bool,
    lit: &SqlLiteral,
) -> Result<(), LiveSqlError> {
    match lit {
        SqlLiteral::Param(_) => Ok(()),
        SqlLiteral::Null => {
            if optional || matches!(ty, ScalarType::Json) {
                Ok(())
            } else {
                Err(LiveSqlError::SchemaMismatch(format!(
                    "Field '{field_name}' is non-optional and cannot match literal NULL"
                )))
            }
        }
        SqlLiteral::Int(v) => match ty {
            ScalarType::U64 | ScalarType::Cents | ScalarType::Bps | ScalarType::TokenUnits4 => {
                if *v < 0 || *v > u64::MAX as i128 {
                    Err(LiveSqlError::SchemaMismatch(format!(
                        "Field '{field_name}' expects unsigned 64-bit integer, got {v}"
                    )))
                } else {
                    Ok(())
                }
            }
            ScalarType::I64 => {
                if *v < i64::MIN as i128 || *v > i64::MAX as i128 {
                    Err(LiveSqlError::SchemaMismatch(format!(
                        "Field '{field_name}' expects signed 64-bit integer, got {v}"
                    )))
                } else {
                    Ok(())
                }
            }
            ScalarType::Json => Ok(()),
            other => Err(LiveSqlError::SchemaMismatch(format!(
                "Field '{field_name}' has type {other:?}, incompatible with integer literal {v}"
            ))),
        },
        SqlLiteral::Bool(_) => match ty {
            ScalarType::Bool | ScalarType::Json => Ok(()),
            other => Err(LiveSqlError::SchemaMismatch(format!(
                "Field '{field_name}' has type {other:?}, incompatible with boolean literal"
            ))),
        },
        SqlLiteral::Str(_) => match ty {
            ScalarType::String | ScalarType::Account | ScalarType::Hex32 | ScalarType::Json => {
                Ok(())
            }
            other if is_integer_scalar(other) => Err(LiveSqlError::SchemaMismatch(format!(
                "Integer field '{field_name}' ({other:?}) requires an exact integer literal, not a string"
            ))),
            other => Err(LiveSqlError::SchemaMismatch(format!(
                "Field '{field_name}' has type {other:?}, incompatible with string literal"
            ))),
        },
        SqlLiteral::Hex(_) => match ty {
            ScalarType::Hex32 | ScalarType::String | ScalarType::Json => Ok(()),
            other => Err(LiveSqlError::SchemaMismatch(format!(
                "Field '{field_name}' has type {other:?}, incompatible with hex literal"
            ))),
        },
    }
}

struct TableScope<'a> {
    tables: Vec<(&'a TableAbi, Option<String>)>,
}

impl<'a> TableScope<'a> {
    fn resolve_col(&self, col_ref: &SqlColumnRef) -> Result<&'a FieldAbi, LiveSqlError> {
        if let Some(qualifier) = &col_ref.table_or_alias {
            let mut matched_table = None;
            for (t, alias) in &self.tables {
                if t.name == *qualifier || alias.as_deref() == Some(qualifier.as_str()) {
                    matched_table = Some(*t);
                    break;
                }
            }
            let table = matched_table.ok_or_else(|| {
                LiveSqlError::SchemaMismatch(format!(
                    "Unknown table or alias '{qualifier}' in column '{qualifier}.{}'",
                    col_ref.column
                ))
            })?;
            return table
                .fields
                .iter()
                .find(|f| f.name == col_ref.column)
                .ok_or_else(|| {
                    LiveSqlError::SchemaMismatch(format!(
                        "Column '{}' does not exist on table '{}'",
                        col_ref.column, table.name
                    ))
                });
        }

        let mut found: Vec<&'a FieldAbi> = Vec::new();
        for (t, _) in &self.tables {
            if let Some(f) = t.fields.iter().find(|f| f.name == col_ref.column) {
                found.push(f);
            }
        }
        match found.len() {
            0 => Err(LiveSqlError::SchemaMismatch(format!(
                "Unknown column '{}' in query scope",
                col_ref.column
            ))),
            1 => Ok(found[0]),
            _ => Err(LiveSqlError::SchemaMismatch(format!(
                "Ambiguous column '{}' across joined tables; qualify with table or alias",
                col_ref.column
            ))),
        }
    }

    fn has_qualifier(&self, qualifier: &str) -> bool {
        self.tables
            .iter()
            .any(|(t, alias)| t.name == qualifier || alias.as_deref() == Some(qualifier))
    }
}

fn validate_expr_against_scope(
    expr: &SqlExpr,
    scope: &TableScope<'_>,
) -> Result<(), LiveSqlError> {
    match expr {
        SqlExpr::And(l, r) | SqlExpr::Or(l, r) => {
            validate_expr_against_scope(l, scope)?;
            validate_expr_against_scope(r, scope)
        }
        SqlExpr::Not(inner) => validate_expr_against_scope(inner, scope),
        SqlExpr::IsNull { column, .. } => {
            scope.resolve_col(column)?;
            Ok(())
        }
        SqlExpr::Comparison { column, rhs, .. } => {
            let f = scope.resolve_col(column)?;
            check_literal_type(&f.name, &f.ty, f.optional, rhs)
        }
        SqlExpr::Between {
            column, low, high, ..
        } => {
            let f = scope.resolve_col(column)?;
            check_literal_type(&f.name, &f.ty, f.optional, low)?;
            check_literal_type(&f.name, &f.ty, f.optional, high)
        }
        SqlExpr::InList { column, list, .. } => {
            let f = scope.resolve_col(column)?;
            for item in list {
                check_literal_type(&f.name, &f.ty, f.optional, item)?;
            }
            Ok(())
        }
        SqlExpr::Like {
            column, pattern, ..
        } => {
            let f = scope.resolve_col(column)?;
            if !matches!(
                f.ty,
                ScalarType::String | ScalarType::Account | ScalarType::Hex32 | ScalarType::Json
            ) {
                return Err(LiveSqlError::SchemaMismatch(format!(
                    "LIKE cannot be applied to non-string field '{}' ({:?})",
                    f.name, f.ty
                )));
            }
            check_literal_type(&f.name, &f.ty, f.optional, pattern)
        }
    }
}

fn validate_projection_and_order(
    query: &LiveSqlQuery,
    scope: &TableScope<'_>,
) -> Result<(), LiveSqlError> {
    match &query.projection {
        SqlProjection::All => {}
        SqlProjection::TableAll(alias) => {
            if !scope.has_qualifier(alias) {
                return Err(LiveSqlError::SchemaMismatch(format!(
                    "Unknown table or alias '{alias}' in SELECT {alias}.*"
                )));
            }
        }
        SqlProjection::Columns(cols) => {
            for col in cols {
                scope.resolve_col(col)?;
            }
        }
        SqlProjection::Items(items) => {
            for item in items {
                match item {
                    SqlSelectItem::Column(col) => {
                        scope.resolve_col(col)?;
                    }
                    SqlSelectItem::Aggregate(agg) => {
                        if let Some(col) = &agg.column {
                            let f = scope.resolve_col(col)?;
                            if agg.func == SqlAggregateFunc::Sum && !is_integer_scalar(&f.ty) {
                                return Err(LiveSqlError::SchemaMismatch(format!(
                                    "SUM() requires an exact integer column, got '{}' ({:?})",
                                    f.name, f.ty
                                )));
                            }
                        }
                    }
                }
            }
        }
    }
    if let Some(expr) = &query.where_expr {
        validate_expr_against_scope(expr, scope)?;
    }
    for gb in &query.group_by {
        scope.resolve_col(gb)?;
    }
    for ord in &query.order_by {
        // Allow ORDER BY to reference an aggregate output alias as well as table columns
        let is_agg_alias = match &query.projection {
            SqlProjection::Items(items) => ord.column.table_or_alias.is_none()
                && items.iter().any(|it| match it {
                    SqlSelectItem::Aggregate(a) => {
                        a.output_alias.as_deref() == Some(ord.column.column.as_str())
                    }
                    SqlSelectItem::Column(c) => {
                        c.output_alias.as_deref() == Some(ord.column.column.as_str())
                    }
                }),
            _ => false,
        };
        if !is_agg_alias {
            scope.resolve_col(&ord.column)?;
        }
    }
    Ok(())
}

/// Enforces Muabase's zero-RLS visibility boundary against a `ServiceAbiSchema`:
/// direct `SELECT` / `JOIN` queries may read `Public` tables only (returning `403`
/// on private tables), whereas `FROM view(...)` calls validate against `ViewAbi`
/// and expose only what the deterministic `#[view]` returns.
pub fn authorize_live_sql(
    abi: &ServiceAbiSchema,
    query: &LiveSqlQuery,
    caller: &str,
) -> Result<(), LiveSqlError> {
    match &query.source {
        SqlSource::Table { name, alias } => {
            TableAccessGate::assert_direct_read(abi, name, caller)?;
            let primary = abi.table(name).ok_or_else(|| AccessError::TableNotFound {
                service: abi.service.clone(),
                table: name.clone(),
            })?;
            let mut tables_in_scope = vec![(primary, alias.clone())];

            for join in &query.joins {
                TableAccessGate::assert_direct_read(abi, &join.table, caller)?;
                let joined_table =
                    abi.table(&join.table)
                        .ok_or_else(|| AccessError::TableNotFound {
                            service: abi.service.clone(),
                            table: join.table.clone(),
                        })?;
                tables_in_scope.push((joined_table, join.alias.clone()));
                let join_scope = TableScope {
                    tables: tables_in_scope.clone(),
                };
                join_scope.resolve_col(&join.left)?;
                join_scope.resolve_col(&join.right)?;
            }

            let full_scope = TableScope {
                tables: tables_in_scope,
            };
            validate_projection_and_order(query, &full_scope)?;
            Ok(())
        }
        SqlSource::View { name, args, alias } => {
            if !query.joins.is_empty() {
                return Err(LiveSqlError::UnboundedJoin(
                    "JOIN cannot be combined with a FROM view(...) call".into(),
                ));
            }
            let view = abi
                .views
                .iter()
                .find(|v| v.name == *name)
                .ok_or_else(|| LiveSqlError::ViewNotFound {
                    service: abi.service.clone(),
                    view: name.clone(),
                })?;

            if args.len() != view.params.len() {
                return Err(LiveSqlError::SchemaMismatch(format!(
                    "View '{}::{}' expects {} argument(s), got {}",
                    abi.service,
                    view.name,
                    view.params.len(),
                    args.len()
                )));
            }
            for (param, arg) in view.params.iter().zip(args.iter()) {
                check_literal_type(&param.name, &param.ty, param.optional, arg)?;
            }

            if let Some(return_table) = abi.table(&view.returns_row) {
                let scope = TableScope {
                    tables: vec![(return_table, alias.clone())],
                };
                validate_projection_and_order(query, &scope)?;
            }
            Ok(())
        }
    }
}

pub fn referenced_tables(query: &LiveSqlQuery) -> Vec<String> {
    match &query.source {
        SqlSource::Table { name, .. } => {
            let mut seen = BTreeSet::new();
            let mut out = Vec::new();
            if seen.insert(name.clone()) {
                out.push(name.clone());
            }
            for j in &query.joins {
                if seen.insert(j.table.clone()) {
                    out.push(j.table.clone());
                }
            }
            out
        }
        SqlSource::View { .. } => Vec::new(),
    }
}

fn match_like(text: &str, pattern: &str) -> bool {
    let t = text.as_bytes();
    let p = pattern.as_bytes();
    let (mut ti, mut pi) = (0usize, 0usize);
    let mut star_p = None;
    let mut star_t = 0usize;

    while ti < t.len() {
        if pi < p.len() && (p[pi] == b'_' || p[pi] == t[ti]) {
            ti += 1;
            pi += 1;
        } else if pi < p.len() && p[pi] == b'%' {
            star_p = Some(pi);
            pi += 1;
            star_t = ti;
        } else if let Some(sp) = star_p {
            pi = sp + 1;
            star_t += 1;
            ti = star_t;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == b'%' {
        pi += 1;
    }
    pi == p.len()
}

fn normalize_hex(s: &str) -> String {
    if let Some(rest) = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
        format!("0x{}", rest.to_ascii_lowercase())
    } else {
        format!("0x{}", s.to_ascii_lowercase())
    }
}

fn json_to_int(val: &Value) -> Option<i128> {
    if let Some(i) = val.as_i64() {
        Some(i as i128)
    } else {
        val.as_u64().map(|u| u as i128)
    }
}

fn compare_value_literal(val: &Value, lit: &SqlLiteral) -> Result<Option<Ordering>, LiveSqlError> {
    match lit {
        SqlLiteral::Param(idx) => Err(LiveSqlError::SchemaMismatch(format!(
            "Unbound SQL parameter ${idx}"
        ))),
        SqlLiteral::Null => Ok(None),
        SqlLiteral::Int(rhs) => {
            let Some(lhs) = json_to_int(val) else {
                return Ok(None);
            };
            Ok(Some(lhs.cmp(rhs)))
        }
        SqlLiteral::Bool(rhs) => {
            let Some(lhs) = val.as_bool() else {
                return Ok(None);
            };
            Ok(Some(lhs.cmp(rhs)))
        }
        SqlLiteral::Str(rhs) => {
            let Some(lhs) = val.as_str() else {
                return Ok(None);
            };
            Ok(Some(lhs.cmp(rhs.as_str())))
        }
        SqlLiteral::Hex(rhs) => {
            let Some(lhs) = val.as_str() else {
                return Ok(None);
            };
            Ok(Some(normalize_hex(lhs).cmp(&normalize_hex(rhs))))
        }
    }
}

fn compare_values(a: &Value, b: &Value) -> Option<Ordering> {
    if a.is_null() || b.is_null() {
        return None;
    }
    if let (Some(ai), Some(bi)) = (json_to_int(a), json_to_int(b)) {
        return Some(ai.cmp(&bi));
    }
    if let (Some(ab), Some(bb)) = (a.as_bool(), b.as_bool()) {
        return Some(ab.cmp(&bb));
    }
    if let (Some(as_), Some(bs)) = (a.as_str(), b.as_str()) {
        return Some(as_.cmp(bs));
    }
    None
}

fn compare_for_sort(a: &Value, b: &Value) -> Ordering {
    match (a.is_null(), b.is_null()) {
        (true, true) => Ordering::Equal,
        (true, false) => Ordering::Greater,
        (false, true) => Ordering::Less,
        (false, false) => compare_values(a, b).unwrap_or(Ordering::Equal),
    }
}

struct CombinedRow<'a> {
    segments: Vec<(&'a str, Option<&'a str>, Option<&'a Map<String, Value>>)>,
}

impl<'a> CombinedRow<'a> {
    fn get(&self, col_ref: &SqlColumnRef) -> Option<&'a Value> {
        if let Some(q) = &col_ref.table_or_alias {
            for (tname, alias, map_opt) in &self.segments {
                if *tname == q || *alias == Some(q.as_str()) {
                    return map_opt.and_then(|m| m.get(&col_ref.column));
                }
            }
            return None;
        }
        for (_, _, map_opt) in &self.segments {
            if let Some(v) = map_opt.and_then(|m| m.get(&col_ref.column)) {
                return Some(v);
            }
        }
        None
    }

    fn find_segment(&self, qualifier: &str) -> Option<&'a Map<String, Value>> {
        for (tname, alias, map_opt) in &self.segments {
            if *tname == qualifier || *alias == Some(qualifier) {
                return *map_opt;
            }
        }
        None
    }

    fn to_merged_object(&self) -> Value {
        let mut out = Map::new();
        for (_, _, map_opt) in &self.segments {
            if let Some(map) = map_opt {
                for (k, v) in *map {
                    out.insert(k.clone(), v.clone());
                }
            }
        }
        Value::Object(out)
    }
}

fn eval_expr(expr: &SqlExpr, row: &CombinedRow<'_>) -> Result<bool, LiveSqlError> {
    match expr {
        SqlExpr::And(l, r) => Ok(eval_expr(l, row)? && eval_expr(r, row)?),
        SqlExpr::Or(l, r) => Ok(eval_expr(l, row)? || eval_expr(r, row)?),
        SqlExpr::Not(inner) => Ok(!eval_expr(inner, row)?),
        SqlExpr::IsNull { column, negated } => {
            let is_null = match row.get(column) {
                None => true,
                Some(v) => v.is_null(),
            };
            Ok(if *negated { !is_null } else { is_null })
        }
        SqlExpr::Comparison { column, op, rhs } => {
            let Some(lhs) = row.get(column) else {
                return Ok(false);
            };
            let Some(ord) = compare_value_literal(lhs, rhs)? else {
                return Ok(false);
            };
            Ok(match op {
                SqlCompareOp::Eq => ord == Ordering::Equal,
                SqlCompareOp::Neq => ord != Ordering::Equal,
                SqlCompareOp::Lt => ord == Ordering::Less,
                SqlCompareOp::Lte => ord != Ordering::Greater,
                SqlCompareOp::Gt => ord == Ordering::Greater,
                SqlCompareOp::Gte => ord != Ordering::Less,
            })
        }
        SqlExpr::Between {
            column,
            low,
            high,
            negated,
        } => {
            let Some(lhs) = row.get(column) else {
                return Ok(false);
            };
            let ge = matches!(
                compare_value_literal(lhs, low)?,
                Some(o) if o != Ordering::Less
            );
            let le = matches!(
                compare_value_literal(lhs, high)?,
                Some(o) if o != Ordering::Greater
            );
            let matched = ge && le;
            Ok(if *negated { !matched } else { matched })
        }
        SqlExpr::InList {
            column,
            list,
            negated,
        } => {
            let Some(lhs) = row.get(column) else {
                return Ok(false);
            };
            let mut matched = false;
            for item in list {
                if matches!(
                    compare_value_literal(lhs, item)?,
                    Some(o) if o == Ordering::Equal
                ) {
                    matched = true;
                    break;
                }
            }
            Ok(if *negated { !matched } else { matched })
        }
        SqlExpr::Like {
            column,
            pattern,
            negated,
        } => {
            let pat = match pattern {
                SqlLiteral::Str(s) => s.as_str(),
                SqlLiteral::Param(idx) => {
                    return Err(LiveSqlError::SchemaMismatch(format!(
                        "Unbound SQL parameter ${idx}"
                    )))
                }
                _ => return Ok(false),
            };
            let Some(lhs) = row.get(column).and_then(Value::as_str) else {
                return Ok(false);
            };
            let matched = match_like(lhs, pat);
            Ok(if *negated { !matched } else { matched })
        }
    }
}

fn aggregate_default_name(agg: &SqlAggregate) -> String {
    if let Some(alias) = &agg.output_alias {
        return alias.clone();
    }
    let fn_name = match agg.func {
        SqlAggregateFunc::Count => "count",
        SqlAggregateFunc::Sum => "sum",
        SqlAggregateFunc::Min => "min",
        SqlAggregateFunc::Max => "max",
    };
    match &agg.column {
        None => format!("{fn_name}_all"),
        Some(c) => format!("{fn_name}_{}", c.column),
    }
}

fn compute_aggregate(
    agg: &SqlAggregate,
    group_rows: &[&CombinedRow<'_>],
) -> Result<Value, LiveSqlError> {
    match agg.func {
        SqlAggregateFunc::Count => {
            let count: u64 = match &agg.column {
                None => group_rows.len() as u64,
                Some(col) => group_rows
                    .iter()
                    .filter(|r| matches!(r.get(col), Some(v) if !v.is_null()))
                    .count() as u64,
            };
            Ok(Value::Number(count.into()))
        }
        SqlAggregateFunc::Sum => {
            let col = agg.column.as_ref().ok_or_else(|| {
                LiveSqlError::Syntax("SUM() requires a column argument".into())
            })?;
            let mut acc: i128 = 0;
            let mut seen = false;
            for r in group_rows {
                if let Some(v) = r.get(col) {
                    if v.is_null() {
                        continue;
                    }
                    let n = json_to_int(v).ok_or_else(|| {
                        LiveSqlError::SchemaMismatch(format!(
                            "SUM({}) encountered non-integer value",
                            col.column
                        ))
                    })?;
                    acc = acc.checked_add(n).ok_or_else(|| {
                        LiveSqlError::SchemaMismatch(format!(
                            "SUM({}) overflowed exact 128-bit integer bounds",
                            col.column
                        ))
                    })?;
                    seen = true;
                }
            }
            if !seen {
                return Ok(Value::Null);
            }
            if acc >= 0 {
                if let Ok(u) = u64::try_from(acc) {
                    return Ok(Value::Number(u.into()));
                }
            } else if let Ok(i) = i64::try_from(acc) {
                return Ok(Value::Number(i.into()));
            }
            Ok(Value::String(acc.to_string()))
        }
        SqlAggregateFunc::Min | SqlAggregateFunc::Max => {
            let col = agg.column.as_ref().ok_or_else(|| {
                LiveSqlError::Syntax("MIN()/MAX() requires a column argument".into())
            })?;
            let want = if agg.func == SqlAggregateFunc::Min {
                Ordering::Less
            } else {
                Ordering::Greater
            };
            let mut best: Option<&Value> = None;
            for r in group_rows {
                if let Some(v) = r.get(col) {
                    if v.is_null() {
                        continue;
                    }
                    best = match best {
                        None => Some(v),
                        Some(cur) => {
                            if compare_values(v, cur) == Some(want) {
                                Some(v)
                            } else {
                                Some(cur)
                            }
                        }
                    };
                }
            }
            Ok(best.cloned().unwrap_or(Value::Null))
        }
    }
}

fn execute_combined_rows_with_meta(
    query: &LiveSqlQuery,
    rows: Vec<CombinedRow<'_>>,
    index_used: Option<String>,
) -> Result<LiveSqlPage, LiveSqlError> {
    let mut filtered = Vec::new();
    for row in rows {
        if let Some(expr) = &query.where_expr {
            if !eval_expr(expr, &row)? {
                continue;
            }
        }
        filtered.push(row);
    }

    let is_grouped_or_agg =
        !query.group_by.is_empty() || matches!(query.projection, SqlProjection::Items(_));

    let mut projected_all: Vec<Value> = if is_grouped_or_agg {
        let mut groups: BTreeMap<String, Vec<&CombinedRow<'_>>> = BTreeMap::new();
        if query.group_by.is_empty() {
            groups.insert(String::new(), filtered.iter().collect());
        } else {
            for row in &filtered {
                let mut key_parts = Vec::with_capacity(query.group_by.len());
                for gb in &query.group_by {
                    let v = row.get(gb).unwrap_or(&Value::Null);
                    key_parts.push(v.to_string());
                }
                let group_key = key_parts.join("\x1f");
                if !groups.contains_key(&group_key) && groups.len() >= MAX_LIVE_SQL_GROUPS {
                    return Err(LiveSqlError::SchemaMismatch(format!(
                        "GROUP BY exceeded maximum of {MAX_LIVE_SQL_GROUPS} groups"
                    )));
                }
                groups.entry(group_key).or_default().push(row);
            }
        }

        let mut out_rows = Vec::with_capacity(groups.len());
        for (_k, group_rows) in groups {
            let sample = group_rows.first().copied();
            let mut map = Map::new();
            match &query.projection {
                SqlProjection::Items(items) => {
                    for item in items {
                        match item {
                            SqlSelectItem::Column(col) => {
                                let key = col
                                    .output_alias
                                    .as_deref()
                                    .unwrap_or(col.column.as_str())
                                    .to_string();
                                let val = sample
                                    .and_then(|r| r.get(col))
                                    .cloned()
                                    .unwrap_or(Value::Null);
                                map.insert(key, val);
                            }
                            SqlSelectItem::Aggregate(agg) => {
                                let key = aggregate_default_name(agg);
                                let val = compute_aggregate(agg, &group_rows)?;
                                map.insert(key, val);
                            }
                        }
                    }
                }
                SqlProjection::Columns(cols) => {
                    for col in cols {
                        let key = col
                            .output_alias
                            .as_deref()
                            .unwrap_or(col.column.as_str())
                            .to_string();
                        let val = sample
                            .and_then(|r| r.get(col))
                            .cloned()
                            .unwrap_or(Value::Null);
                        map.insert(key, val);
                    }
                }
                SqlProjection::All => {
                    if let Some(s) = sample {
                        if let Value::Object(obj) = s.to_merged_object() {
                            map = obj;
                        }
                    }
                }
                SqlProjection::TableAll(alias) => {
                    if let Some(seg) = sample.and_then(|s| s.find_segment(alias)) {
                        map = seg.clone();
                    }
                }
            }
            out_rows.push(Value::Object(map));
        }

        if !query.order_by.is_empty() {
            out_rows.sort_by(|a, b| {
                for ord in &query.order_by {
                    let va = a.get(&ord.column.column).unwrap_or(&Value::Null);
                    let vb = b.get(&ord.column.column).unwrap_or(&Value::Null);
                    let cmp = compare_for_sort(va, vb);
                    if cmp != Ordering::Equal {
                        return if ord.descending { cmp.reverse() } else { cmp };
                    }
                }
                Ordering::Equal
            });
        }
        out_rows
    } else {
        if !query.order_by.is_empty() {
            filtered.sort_by(|a, b| {
                for ord in &query.order_by {
                    let va = a.get(&ord.column).unwrap_or(&Value::Null);
                    let vb = b.get(&ord.column).unwrap_or(&Value::Null);
                    let cmp = compare_for_sort(va, vb);
                    if cmp != Ordering::Equal {
                        return if ord.descending { cmp.reverse() } else { cmp };
                    }
                }
                Ordering::Equal
            });
        }
        let mut out_rows = Vec::with_capacity(filtered.len());
        for row in filtered {
            let projected = match &query.projection {
                SqlProjection::All => row.to_merged_object(),
                SqlProjection::TableAll(alias) => Value::Object(
                    row.find_segment(alias)
                        .cloned()
                        .unwrap_or_default(),
                ),
                SqlProjection::Columns(cols) => {
                    let mut map = Map::new();
                    for col in cols {
                        let key = col
                            .output_alias
                            .as_deref()
                            .unwrap_or(col.column.as_str())
                            .to_string();
                        let val = row.get(col).cloned().unwrap_or(Value::Null);
                        map.insert(key, val);
                    }
                    Value::Object(map)
                }
                SqlProjection::Items(_) => unreachable!(),
            };
            out_rows.push(projected);
        }
        out_rows
    };

    let total_matched = projected_all.len() as u64;
    let offset = usize::try_from(query.offset.unwrap_or(0)).unwrap_or(usize::MAX);
    let limit = query
        .limit
        .map(|l| usize::try_from(l).unwrap_or(usize::MAX))
        .unwrap_or(usize::MAX);

    let page_rows: Vec<Value> = projected_all
        .drain(..)
        .skip(offset)
        .take(limit)
        .collect();
    let end_idx = (offset as u64).saturating_add(page_rows.len() as u64);
    let has_more = end_idx < total_matched;
    let next_offset = if has_more { Some(end_idx) } else { None };

    Ok(LiveSqlPage {
        rows: page_rows,
        has_more,
        next_offset,
        total_matched,
        index_used,
    })
}

fn collect_equality_filter_cols(
    expr: &SqlExpr,
    primary_name: &str,
    primary_alias: Option<&str>,
    out: &mut BTreeSet<String>,
) {
    let matches_primary = |col: &SqlColumnRef| match &col.table_or_alias {
        None => true,
        Some(q) => q == primary_name || primary_alias == Some(q.as_str()),
    };
    match expr {
        SqlExpr::And(l, r) => {
            collect_equality_filter_cols(l, primary_name, primary_alias, out);
            collect_equality_filter_cols(r, primary_name, primary_alias, out);
        }
        SqlExpr::Comparison {
            column,
            op: SqlCompareOp::Eq,
            ..
        } if matches_primary(column) => {
            out.insert(column.column.clone());
        }
        SqlExpr::InList {
            column,
            negated: false,
            ..
        } if matches_primary(column) => {
            out.insert(column.column.clone());
        }
        _ => {}
    }
}

/// Selects the best matching primary or secondary index from `TableAbi` for a query's `WHERE` clause.
pub fn select_best_index(abi: &ServiceAbiSchema, query: &LiveSqlQuery) -> Option<String> {
    let SqlSource::Table { name, alias } = &query.source else {
        return None;
    };
    let table = abi.table(name)?;
    let mut eq_cols = BTreeSet::new();
    if let Some(expr) = &query.where_expr {
        collect_equality_filter_cols(expr, name, alias.as_deref(), &mut eq_cols);
    }
    if eq_cols.contains(&table.primary_key) {
        return Some(format!("pk:{}", table.primary_key));
    }
    for idx in &table.indexes {
        if let Some(first_field) = idx.fields.first() {
            if eq_cols.contains(first_field) {
                return Some(idx.name.clone());
            }
        }
    }
    None
}

fn build_joined_rows<'a>(
    query: &'a LiveSqlQuery,
    tables: &'a BTreeMap<String, Vec<Value>>,
) -> Result<Vec<CombinedRow<'a>>, LiveSqlError> {
    let (primary_name, primary_alias) = match &query.source {
        SqlSource::Table { name, alias } => (name.as_str(), alias.as_deref()),
        SqlSource::View { name, .. } => {
            return Err(LiveSqlError::SchemaMismatch(format!(
                "View '{name}(...)' must be executed via execute_live_sql_on_rows"
            )));
        }
    };

    let primary_rows = tables.get(primary_name).map(Vec::as_slice).unwrap_or(&[]);
    let mut combined: Vec<CombinedRow<'a>> = Vec::with_capacity(primary_rows.len());
    for row in primary_rows {
        let map = row.as_object().ok_or_else(|| {
            LiveSqlError::SchemaMismatch(format!("Row in '{primary_name}' must be a JSON object"))
        })?;
        combined.push(CombinedRow {
            segments: vec![(primary_name, primary_alias, Some(map))],
        });
    }

    for join in &query.joins {
        let join_rows = tables.get(&join.table).map(Vec::as_slice).unwrap_or(&[]);
        let mut next = Vec::new();
        for base in &combined {
            let mut matched_any = false;
            for rrow in join_rows {
                let rmap = rrow.as_object().ok_or_else(|| {
                    LiveSqlError::SchemaMismatch(format!(
                        "Row in joined table '{}' must be a JSON object",
                        join.table
                    ))
                })?;
                let mut candidate_segments = base.segments.clone();
                candidate_segments.push((join.table.as_str(), join.alias.as_deref(), Some(rmap)));
                let candidate = CombinedRow {
                    segments: candidate_segments,
                };
                if let (Some(lv), Some(rv)) =
                    (candidate.get(&join.left), candidate.get(&join.right))
                {
                    if compare_values(lv, rv) == Some(Ordering::Equal) {
                        matched_any = true;
                        next.push(candidate);
                    }
                }
            }
            if !matched_any && join.kind == SqlJoinKind::Left {
                let mut null_segments = base.segments.clone();
                null_segments.push((join.table.as_str(), join.alias.as_deref(), None));
                next.push(CombinedRow {
                    segments: null_segments,
                });
            }
        }
        combined = next;
    }

    Ok(combined)
}

pub fn execute_live_sql_paged(
    query: &LiveSqlQuery,
    tables: &BTreeMap<String, Vec<Value>>,
    abi: Option<&ServiceAbiSchema>,
) -> Result<LiveSqlPage, LiveSqlError> {
    let combined = build_joined_rows(query, tables)?;
    let index_used = abi.and_then(|s| select_best_index(s, query));
    execute_combined_rows_with_meta(query, combined, index_used)
}

pub fn execute_live_sql(
    query: &LiveSqlQuery,
    tables: &BTreeMap<String, Vec<Value>>,
) -> Result<Vec<Value>, LiveSqlError> {
    Ok(execute_live_sql_paged(query, tables, None)?.rows)
}

pub fn execute_live_sql_on_rows(
    query: &LiveSqlQuery,
    source_name: &str,
    source_alias: Option<&str>,
    rows: &[Value],
) -> Result<Vec<Value>, LiveSqlError> {
    let mut combined = Vec::with_capacity(rows.len());
    for row in rows {
        let map = row.as_object().ok_or_else(|| {
            LiveSqlError::SchemaMismatch(format!("Row in '{source_name}' must be a JSON object"))
        })?;
        combined.push(CombinedRow {
            segments: vec![(source_name, source_alias, Some(map))],
        });
    }
    Ok(execute_combined_rows_with_meta(query, combined, None)?.rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::views::{IndexAbi, TableAbi, TableVisibility, ViewAbi};
    use serde_json::json;

    fn sample_abi() -> ServiceAbiSchema {
        let mut abi = ServiceAbiSchema::new("lease");
        abi.tables.push(TableAbi {
            name: "AssetPoolTable".into(),
            visibility: TableVisibility::Public,
            primary_key: "token_id".into(),
            fields: vec![
                FieldAbi {
                    name: "token_id".into(),
                    ty: ScalarType::U64,
                    optional: false,
                },
                FieldAbi {
                    name: "title".into(),
                    ty: ScalarType::String,
                    optional: false,
                },
                FieldAbi {
                    name: "tangible_ratio_bps".into(),
                    ty: ScalarType::Bps,
                    optional: false,
                },
            ],
            indexes: vec![],
        });
        abi.tables.push(TableAbi {
            name: "LeaseTable".into(),
            visibility: TableVisibility::Public,
            primary_key: "id".into(),
            fields: vec![
                FieldAbi {
                    name: "id".into(),
                    ty: ScalarType::U64,
                    optional: false,
                },
                FieldAbi {
                    name: "token_id".into(),
                    ty: ScalarType::U64,
                    optional: false,
                },
                FieldAbi {
                    name: "lessee".into(),
                    ty: ScalarType::Account,
                    optional: false,
                },
                FieldAbi {
                    name: "rent_cents".into(),
                    ty: ScalarType::Cents,
                    optional: false,
                },
                FieldAbi {
                    name: "status".into(),
                    ty: ScalarType::String,
                    optional: false,
                },
            ],
            indexes: vec![IndexAbi {
                name: "idx_lease_status".into(),
                fields: vec!["status".into()],
                unique: false,
            }],
        });
        abi.tables.push(TableAbi {
            name: "PrivateSettlementTable".into(),
            visibility: TableVisibility::Private,
            primary_key: "id".into(),
            fields: vec![
                FieldAbi {
                    name: "id".into(),
                    ty: ScalarType::U64,
                    optional: false,
                },
                FieldAbi {
                    name: "owner".into(),
                    ty: ScalarType::Account,
                    optional: false,
                },
                FieldAbi {
                    name: "payout_cents".into(),
                    ty: ScalarType::Cents,
                    optional: false,
                },
            ],
            indexes: vec![],
        });
        abi.views.push(ViewAbi {
            name: "mySettlements".into(),
            params: vec![FieldAbi {
                name: "min_cents".into(),
                ty: ScalarType::Cents,
                optional: false,
            }],
            returns_row: "PrivateSettlementTable".into(),
            returns_list: true,
        });
        abi
    }

    #[test]
    fn given_public_and_private_tables_when_authorizing_and_executing_sql_then_zero_rls_gate_is_enforced() {
        let abi = sample_abi();

        // Direct read on private table fails with 403
        let priv_q = parse_live_sql("SELECT * FROM PrivateSettlementTable").unwrap();
        let err = authorize_live_sql(&abi, &priv_q, "alice").unwrap_err();
        assert_eq!(err.status_code(), 403);
        assert!(err.to_string().contains("is private"));

        // Join against a private table also fails with 403
        let priv_join = parse_live_sql(
            "SELECT l.id FROM LeaseTable l INNER JOIN PrivateSettlementTable s ON l.id = s.id",
        )
        .unwrap();
        let join_err = authorize_live_sql(&abi, &priv_join, "alice").unwrap_err();
        assert_eq!(join_err.status_code(), 403);

        // Public join query authorizes and executes cleanly with exact integer comparisons
        let join_q = parse_live_sql(
            "SELECT l.id AS lease_id, p.title, l.rent_cents \
             FROM LeaseTable l \
             INNER JOIN AssetPoolTable p ON l.token_id = p.token_id \
             WHERE l.status IN ('ACTIVE', 'GRACE') AND l.rent_cents >= 15000 \
             ORDER BY l.rent_cents DESC LIMIT 2",
        )
        .unwrap();
        authorize_live_sql(&abi, &join_q, "alice").unwrap();
        assert_eq!(
            referenced_tables(&join_q),
            vec!["LeaseTable", "AssetPoolTable"]
        );

        let mut tables = BTreeMap::new();
        tables.insert(
            "AssetPoolTable".into(),
            vec![
                json!({"token_id": 1042, "title": "Camera Kit", "tangible_ratio_bps": 10000}),
                json!({"token_id": 1088, "title": "Solar Inverter", "tangible_ratio_bps": 10000}),
            ],
        );
        tables.insert(
            "LeaseTable".into(),
            vec![
                json!({"id": 1, "token_id": 1042, "lessee": "alice", "rent_cents": 18000, "status": "ACTIVE"}),
                json!({"id": 2, "token_id": 1088, "lessee": "bob", "rent_cents": 25000, "status": "GRACE"}),
                json!({"id": 3, "token_id": 1042, "lessee": "carol", "rent_cents": 9000, "status": "ACTIVE"}),
            ],
        );

        let rows = execute_live_sql(&join_q, &tables).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["lease_id"], 2);
        assert_eq!(rows[0]["title"], "Solar Inverter");
        assert_eq!(rows[1]["lease_id"], 1);
    }

    #[test]
    fn given_view_sql_query_when_authorized_and_executed_then_filters_returned_rows() {
        let abi = sample_abi();
        let q = parse_live_sql(
            "SELECT id, payout_cents FROM mySettlements(1000) WHERE payout_cents BETWEEN 1500 AND 5000 ORDER BY id DESC",
        )
        .unwrap();
        authorize_live_sql(&abi, &q, "alice").unwrap();
        assert!(referenced_tables(&q).is_empty());

        let view_rows = vec![
            json!({"id": 1, "owner": "alice", "payout_cents": 1200}),
            json!({"id": 2, "owner": "alice", "payout_cents": 2500}),
            json!({"id": 3, "owner": "alice", "payout_cents": 4000}),
        ];
        let out = execute_live_sql_on_rows(&q, "mySettlements", None, &view_rows).unwrap();
        assert_eq!(out.len(), 2);
        assert_eq!(out[0], json!({"id": 3, "payout_cents": 4000}));
        assert_eq!(out[1], json!({"id": 2, "payout_cents": 2500}));
    }

    #[test]
    fn given_unsafe_or_float_sql_when_parsed_then_rejected() {
        assert!(matches!(
            parse_live_sql("CREATE POLICY p ON LeaseTable USING (true)"),
            Err(LiveSqlError::ForbiddenKeyword(_))
        ));
        assert!(matches!(
            parse_live_sql("DROP TABLE LeaseTable"),
            Err(LiveSqlError::ForbiddenKeyword(_))
        ));
        assert!(matches!(
            parse_live_sql("SELECT * FROM LeaseTable WHERE rent_cents = 12.50"),
            Err(LiveSqlError::FloatProhibited(_))
        ));
        assert!(matches!(
            parse_live_sql("SELECT * FROM LeaseTable CROSS JOIN AssetPoolTable"),
            Err(LiveSqlError::UnboundedJoin(_))
        ));
        assert!(matches!(
            parse_live_sql("SELECT * FROM LeaseTable; SELECT * FROM AssetPoolTable"),
            Err(LiveSqlError::Syntax(_))
        ));
        assert!(matches!(
            parse_live_sql("SELECT AVG(rent_cents) FROM LeaseTable"),
            Err(LiveSqlError::FloatProhibited(_))
        ));
    }

    #[test]
    fn given_left_join_aggregates_and_pagination_when_executed_then_exact_integer_results_and_index_hints_work() {
        let abi = sample_abi();
        let mut tables = BTreeMap::new();
        tables.insert(
            "AssetPoolTable".into(),
            vec![
                json!({"token_id": 1042, "title": "Camera Kit", "tangible_ratio_bps": 10000}),
                json!({"token_id": 1088, "title": "Solar Inverter", "tangible_ratio_bps": 10000}),
                json!({"token_id": 1099, "title": "Idle Tractor", "tangible_ratio_bps": 10000}),
            ],
        );
        tables.insert(
            "LeaseTable".into(),
            vec![
                json!({"id": 1, "token_id": 1042, "lessee": "alice", "rent_cents": 18000, "status": "ACTIVE"}),
                json!({"id": 2, "token_id": 1042, "lessee": "bob", "rent_cents": 12000, "status": "ACTIVE"}),
                json!({"id": 3, "token_id": 1088, "lessee": "carol", "rent_cents": 25000, "status": "GRACE"}),
            ],
        );

        // LEFT JOIN preserves unmatched AssetPoolTable row with null right-hand columns
        let lj = parse_live_sql(
            "SELECT p.token_id, p.title, l.lessee \
             FROM AssetPoolTable p \
             LEFT JOIN LeaseTable l ON p.token_id = l.token_id \
             ORDER BY p.token_id ASC",
        )
        .unwrap();
        authorize_live_sql(&abi, &lj, "alice").unwrap();
        let lj_rows = execute_live_sql(&lj, &tables).unwrap();
        assert_eq!(lj_rows.len(), 4);
        assert_eq!(lj_rows[3]["token_id"], 1099);
        assert!(lj_rows[3]["lessee"].is_null());

        // LEFT JOIN against private table still rejected with 403
        let bad_lj = parse_live_sql(
            "SELECT p.token_id FROM AssetPoolTable p LEFT JOIN PrivateSettlementTable s ON p.token_id = s.id",
        )
        .unwrap();
        assert_eq!(authorize_live_sql(&abi, &bad_lj, "alice").unwrap_err().status_code(), 403);

        // GROUP BY + COUNT(*) + SUM(rent_cents) + MIN + MAX
        let agg_q = parse_live_sql(
            "SELECT status, COUNT(*) AS lease_count, SUM(rent_cents) AS total_rent, MAX(rent_cents) AS max_rent \
             FROM LeaseTable \
             GROUP BY status \
             ORDER BY total_rent DESC",
        )
        .unwrap();
        authorize_live_sql(&abi, &agg_q, "alice").unwrap();
        let agg_rows = execute_live_sql(&agg_q, &tables).unwrap();
        assert_eq!(agg_rows.len(), 2);
        assert_eq!(agg_rows[0]["status"], "ACTIVE");
        assert_eq!(agg_rows[0]["lease_count"], 2);
        assert_eq!(agg_rows[0]["total_rent"], 30000);
        assert_eq!(agg_rows[0]["max_rent"], 18000);

        // SUM on string column rejected
        let bad_sum = parse_live_sql("SELECT SUM(status) FROM LeaseTable").unwrap();
        assert!(authorize_live_sql(&abi, &bad_sum, "alice").is_err());

        // Pagination metadata + secondary index hint
        let paged_q = parse_live_sql(
            "SELECT id, rent_cents FROM LeaseTable WHERE status = 'ACTIVE' ORDER BY id ASC LIMIT 1 OFFSET 0",
        )
        .unwrap();
        let page = execute_live_sql_paged(&paged_q, &tables, Some(&abi)).unwrap();
        assert_eq!(page.rows.len(), 1);
        assert!(page.has_more);
        assert_eq!(page.next_offset, Some(1));
        assert_eq!(page.total_matched, 2);
        assert_eq!(page.index_used.as_deref(), Some("idx_lease_status"));
    }

    #[test]
    fn given_golden_vectors_json_when_checked_then_rust_sql_and_consequential_services_match_single_source_of_truth() {
        let raw = include_str!("../../../spec/golden-vectors.json");
        let doc: Value = serde_json::from_str(raw).unwrap();

        let golden_services: Vec<&str> = doc["consequentialServices"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect();
        assert_eq!(
            golden_services,
            crate::webauthn::CONSEQUENTIAL_CANONICAL_SERVICES.to_vec()
        );

        for bad in doc["liveSqlVectors"]["rejected"].as_array().unwrap() {
            assert!(
                parse_live_sql(bad.as_str().unwrap()).is_err(),
                "Expected golden rejected SQL to fail: {bad}"
            );
        }
        for good in doc["liveSqlVectors"]["allowed"].as_array().unwrap() {
            assert!(
                parse_live_sql(good.as_str().unwrap()).is_ok(),
                "Expected golden allowed SQL to parse: {good}"
            );
        }
    }
}
