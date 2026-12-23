/**
 * Zero-dependency muabase.live_sql.v1 parser, parameter binder, in-memory evaluator,
 * GraphQL fallback compiler, and SSE/WS URL helpers for @muabase/cli and @muabase/mcp.
 */

import { resolveServiceUrl } from "./http.mjs";

export const LIVE_SQL_VERSION = "muabase.live_sql.v1";
export const MAX_LIVE_SQL_JOINS = 2;

const FORBIDDEN_KEYWORDS = new Set([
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
]);

const CLAUSE_BOUNDARIES = new Set([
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
]);

function isIdentStart(ch) {
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_";
}

function isIdentChar(ch) {
  return isIdentStart(ch) || (ch >= "0" && ch <= "9");
}

function isHexDigit(ch) {
  return (
    (ch >= "0" && ch <= "9") ||
    (ch >= "a" && ch <= "f") ||
    (ch >= "A" && ch <= "F")
  );
}

function tokenizeSql(sqlText) {
  const tokens = [];
  const n = sqlText.length;
  let i = 0;

  while (i < n) {
    const c = sqlText[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }

    if (c === "-" && i + 1 < n && sqlText[i + 1] === "-") {
      i += 2;
      while (i < n && sqlText[i] !== "\n") {
        i++;
      }
      continue;
    }

    if (c === "'") {
      const start = i++;
      let val = "";
      let closed = false;
      while (i < n) {
        if (sqlText[i] === "'") {
          if (i + 1 < n && sqlText[i + 1] === "'") {
            val += "'";
            i += 2;
            continue;
          }
          closed = true;
          i++;
          break;
        }
        val += sqlText[i++];
      }
      if (!closed) {
        throw new Error(`Unterminated string literal at offset ${start}`);
      }
      tokens.push({ kind: "string", text: val, upper: "", pos: start });
      continue;
    }

    if (c === "0" && i + 1 < n && (sqlText[i + 1] === "x" || sqlText[i + 1] === "X")) {
      const start = i;
      i += 2;
      let hex = "0x";
      while (i < n && isHexDigit(sqlText[i])) {
        hex += sqlText[i++].toLowerCase();
      }
      if (hex.length === 2 || (i < n && isIdentChar(sqlText[i]))) {
        throw new Error(`Invalid hexadecimal literal at offset ${start}`);
      }
      tokens.push({ kind: "hex", text: hex, upper: "", pos: start });
      continue;
    }

    if ((c === "x" || c === "X") && i + 1 < n && sqlText[i + 1] === "'") {
      const start = i;
      i += 2;
      let hex = "0x";
      let closed = false;
      while (i < n) {
        if (sqlText[i] === "'") {
          closed = true;
          i++;
          break;
        }
        if (!isHexDigit(sqlText[i])) {
          throw new Error(`Invalid character in X'...' hex literal at offset ${i}`);
        }
        hex += sqlText[i++].toLowerCase();
      }
      if (!closed || hex.length === 2) {
        throw new Error(`Invalid X'...' hex literal at offset ${start}`);
      }
      tokens.push({ kind: "hex", text: hex, upper: "", pos: start });
      continue;
    }

    if (c === "$") {
      const start = i++;
      const dstart = i;
      while (i < n && sqlText[i] >= "0" && sqlText[i] <= "9") {
        i++;
      }
      if (i === dstart) {
        throw new Error(`Expected parameter index after '$' at offset ${start}`);
      }
      const idxStr = sqlText.slice(dstart, i);
      if (Number(idxStr) < 1) {
        throw new Error("Parameter placeholders must be 1-based positive integers ($1, $2, ...)");
      }
      tokens.push({ kind: "param", text: idxStr, upper: "", pos: start });
      continue;
    }

    if (c >= "0" && c <= "9") {
      const start = i;
      while (i < n && sqlText[i] >= "0" && sqlText[i] <= "9") {
        i++;
      }
      if (i < n && (sqlText[i] === "." || sqlText[i] === "e" || sqlText[i] === "E")) {
        throw new Error(
          "Floating-point literals are prohibited in muabase.live_sql.v1; use exact integer minor units or basis points",
        );
      }
      if (i < n && isIdentStart(sqlText[i])) {
        throw new Error(`Invalid numeric token at offset ${start}`);
      }
      tokens.push({ kind: "int", text: sqlText.slice(start, i), upper: "", pos: start });
      continue;
    }

    if (isIdentStart(c)) {
      const start = i++;
      while (i < n && isIdentChar(sqlText[i])) {
        i++;
      }
      const text = sqlText.slice(start, i);
      const upper = text.toUpperCase();
      if (FORBIDDEN_KEYWORDS.has(upper)) {
        throw new Error(
          `Forbidden SQL keyword '${upper}' in read-only live SQL query (zero DML/DDL/RLS)`,
        );
      }
      tokens.push({ kind: "ident", text, upper, pos: start });
      continue;
    }

    const two = sqlText.slice(i, i + 2);
    if (two === "!=" || two === "<>") {
      tokens.push({ kind: "neq", text: two, upper: "", pos: i });
      i += 2;
      continue;
    }
    if (two === "<=") {
      tokens.push({ kind: "lte", text: two, upper: "", pos: i });
      i += 2;
      continue;
    }
    if (two === ">=") {
      tokens.push({ kind: "gte", text: two, upper: "", pos: i });
      i += 2;
      continue;
    }

    const singleMap = {
      "*": "star",
      ",": "comma",
      ".": "dot",
      "(": "lparen",
      ")": "rparen",
      ";": "semicolon",
      "=": "eq",
      "<": "lt",
      ">": "gt",
      "-": "minus",
    };
    const kind = singleMap[c];
    if (!kind) {
      throw new Error(`Unexpected character '${c}' at offset ${i}`);
    }
    tokens.push({ kind, text: c, upper: "", pos: i });
    i++;
  }

  tokens.push({ kind: "end", text: "", upper: "", pos: n });
  return tokens;
}

class SqlParser {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
  }

  peek(offset = 0) {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)];
  }

  advance() {
    const cur = this.peek(0);
    if (this.pos + 1 < this.tokens.length) {
      this.pos++;
    }
    return cur;
  }

  matchKw(kw) {
    const t = this.peek(0);
    return t.kind === "ident" && t.upper === kw;
  }

  consumeKw(kw) {
    if (this.matchKw(kw)) {
      this.advance();
      return true;
    }
    return false;
  }

  parseIdent(context) {
    const t = this.peek(0);
    if (t.kind !== "ident") {
      throw new Error(`Expected ${context} at offset ${t.pos}`);
    }
    return this.advance();
  }

  parseColumnRef() {
    const first = this.parseIdent("column identifier");
    if (this.peek(0).kind === "dot") {
      this.advance();
      const col = this.parseIdent("column name after '.'");
      return { tableOrAlias: first.text, column: col.text };
    }
    return { column: first.text };
  }

  parseOptionalAlias() {
    if (this.consumeKw("AS")) {
      const tok = this.parseIdent("alias after AS");
      if (CLAUSE_BOUNDARIES.has(tok.upper)) {
        throw new Error(`Reserved keyword '${tok.upper}' cannot be used as an alias`);
      }
      return tok.text;
    }
    const next = this.peek(0);
    if (next.kind === "ident" && !CLAUSE_BOUNDARIES.has(next.upper)) {
      this.advance();
      return next.text;
    }
    return undefined;
  }

  parseLiteral() {
    const t = this.peek(0);
    switch (t.kind) {
      case "string":
        this.advance();
        return { kind: "string", value: t.text };
      case "hex":
        this.advance();
        return { kind: "hex", value: t.text };
      case "param":
        this.advance();
        return { kind: "param", index: Number(t.text) };
      case "minus": {
        this.advance();
        const num = this.peek(0);
        if (num.kind !== "int") {
          throw new Error("Expected integer digits after unary '-'");
        }
        this.advance();
        return { kind: "int", value: -BigInt(num.text) };
      }
      case "int":
        this.advance();
        return { kind: "int", value: BigInt(t.text) };
      case "ident":
        if (t.upper === "TRUE") {
          this.advance();
          return { kind: "bool", value: true };
        }
        if (t.upper === "FALSE") {
          this.advance();
          return { kind: "bool", value: false };
        }
        if (t.upper === "NULL") {
          this.advance();
          return { kind: "null" };
        }
        break;
      default:
        break;
    }
    throw new Error(`Expected literal value at offset ${t.pos}`);
  }

  parseNonNegInt(clause) {
    const t = this.peek(0);
    if (t.kind !== "int") {
      throw new Error(`${clause} requires a non-negative integer literal`);
    }
    this.advance();
    const num = Number(t.text);
    if (!Number.isSafeInteger(num)) {
      throw new Error(`${clause} exceeds safe JS integer bounds`);
    }
    return num;
  }

  parseProjection() {
    if (this.peek(0).kind === "star") {
      this.advance();
      return { kind: "all" };
    }
    if (
      this.peek(0).kind === "ident" &&
      this.peek(1).kind === "dot" &&
      this.peek(2).kind === "star"
    ) {
      const tableOrAlias = this.advance().text;
      this.advance();
      this.advance();
      return { kind: "tableAll", tableOrAlias };
    }

    const columns = [];
    while (true) {
      const col = this.parseColumnRef();
      if (this.consumeKw("AS")) {
        const aliasTok = this.parseIdent("projection alias after AS");
        col.outputAlias = aliasTok.text;
      }
      columns.push(col);
      if (this.peek(0).kind === "comma") {
        this.advance();
        continue;
      }
      break;
    }
    return { kind: "columns", columns };
  }

  parseSource() {
    const nameTok = this.parseIdent("table or view name after FROM");
    if (this.peek(0).kind === "lparen") {
      this.advance();
      const args = [];
      if (this.peek(0).kind !== "rparen") {
        while (true) {
          args.push(this.parseLiteral());
          if (this.peek(0).kind === "comma") {
            this.advance();
            continue;
          }
          break;
        }
      }
      if (this.peek(0).kind !== "rparen") {
        throw new Error("Expected ')' closing view argument list");
      }
      this.advance();
      const alias = this.parseOptionalAlias();
      return { kind: "view", name: nameTok.text, args, alias };
    }
    const alias = this.parseOptionalAlias();
    return { kind: "table", name: nameTok.text, alias };
  }

  parseJoins(source) {
    const joins = [];
    while (true) {
      for (const kw of ["CROSS", "LEFT", "RIGHT", "FULL", "OUTER", "NATURAL"]) {
        if (this.matchKw(kw)) {
          throw new Error(
            `Unbounded or outer joins (${kw}) are prohibited in ${LIVE_SQL_VERSION}; use bounded INNER JOIN`,
          );
        }
      }
      if (!this.matchKw("INNER") && !this.matchKw("JOIN")) {
        break;
      }
      if (source.kind === "view") {
        throw new Error("JOIN cannot be combined with a FROM view(...) call");
      }
      if (joins.length >= MAX_LIVE_SQL_JOINS) {
        throw new Error(`Exceeded maximum of ${MAX_LIVE_SQL_JOINS} INNER JOIN clauses`);
      }
      if (this.consumeKw("INNER")) {
        if (!this.consumeKw("JOIN")) {
          throw new Error("Expected JOIN after INNER");
        }
      } else {
        this.consumeKw("JOIN");
      }

      const tblTok = this.parseIdent("joined table name");
      if (CLAUSE_BOUNDARIES.has(tblTok.upper)) {
        throw new Error(`Expected table name, got keyword '${tblTok.upper}'`);
      }
      const alias = this.parseOptionalAlias();
      if (!this.consumeKw("ON")) {
        throw new Error("JOIN requires an explicit equi-join ON <left_col> = <right_col> clause");
      }
      const left = this.parseColumnRef();
      if (this.peek(0).kind !== "eq") {
        throw new Error("JOIN ON clause must use '=' equi-join operator");
      }
      this.advance();
      const right = this.parseColumnRef();
      joins.push({ table: tblTok.text, alias, left, right });
    }
    return joins;
  }

  parseOr() {
    let left = this.parseAnd();
    while (this.consumeKw("OR")) {
      const right = this.parseAnd();
      left = { kind: "or", left, right };
    }
    return left;
  }

  parseAnd() {
    let left = this.parseNot();
    while (this.consumeKw("AND")) {
      const right = this.parseNot();
      left = { kind: "and", left, right };
    }
    return left;
  }

  parseNot() {
    if (this.consumeKw("NOT")) {
      return { kind: "not", child: this.parseNot() };
    }
    return this.parsePrimary();
  }

  parsePrimary() {
    if (this.peek(0).kind === "lparen") {
      this.advance();
      const inner = this.parseOr();
      if (this.peek(0).kind !== "rparen") {
        throw new Error("Expected ')' closing grouped predicate");
      }
      this.advance();
      return inner;
    }

    const column = this.parseColumnRef();

    if (this.consumeKw("IS")) {
      const negated = this.consumeKw("NOT");
      if (!this.consumeKw("NULL")) {
        throw new Error("Expected NULL after IS");
      }
      return { kind: "isNull", column, negated };
    }

    const trailingNot = this.consumeKw("NOT");

    if (this.consumeKw("IN")) {
      if (this.peek(0).kind !== "lparen") {
        throw new Error("Expected '(' after IN");
      }
      this.advance();
      if (this.matchKw("SELECT")) {
        throw new Error(`Subqueries in IN (...) are unsupported in ${LIVE_SQL_VERSION}`);
      }
      const list = [];
      while (true) {
        list.push(this.parseLiteral());
        if (this.peek(0).kind === "comma") {
          this.advance();
          continue;
        }
        break;
      }
      if (this.peek(0).kind !== "rparen") {
        throw new Error("Expected ')' closing IN list");
      }
      this.advance();
      return { kind: "inList", column, list, negated: trailingNot };
    }

    if (this.consumeKw("BETWEEN")) {
      const low = this.parseLiteral();
      if (!this.consumeKw("AND")) {
        throw new Error("Expected AND in BETWEEN predicate");
      }
      const high = this.parseLiteral();
      return { kind: "between", column, low, high, negated: trailingNot };
    }

    if (this.consumeKw("LIKE")) {
      const pattern = this.parseLiteral();
      if (pattern.kind !== "string" && pattern.kind !== "param") {
        throw new Error("LIKE pattern must be a string literal or parameter");
      }
      return { kind: "like", column, pattern, negated: trailingNot };
    }

    if (trailingNot) {
      throw new Error("Expected IN, BETWEEN, or LIKE after NOT");
    }

    const opMap = {
      eq: "=",
      neq: "!=",
      lt: "<",
      lte: "<=",
      gt: ">",
      gte: ">=",
    };
    const op = opMap[this.peek(0).kind];
    if (!op) {
      throw new Error(`Expected comparison operator at offset ${this.peek(0).pos}`);
    }
    this.advance();
    const rhs = this.parseLiteral();
    return { kind: "comparison", column, op, rhs };
  }

  parseQuery() {
    if (this.peek(0).kind === "end") {
      throw new Error("Live SQL query cannot be empty");
    }
    if (!this.consumeKw("SELECT")) {
      throw new Error("Live SQL queries must begin with SELECT");
    }

    const projection = this.parseProjection();
    if (!this.consumeKw("FROM")) {
      throw new Error("Expected FROM clause");
    }
    const source = this.parseSource();
    const joins = this.parseJoins(source);
    const where = this.consumeKw("WHERE") ? this.parseOr() : undefined;

    const orderBy = [];
    if (this.consumeKw("ORDER")) {
      if (!this.consumeKw("BY")) {
        throw new Error("Expected BY after ORDER");
      }
      while (true) {
        const column = this.parseColumnRef();
        let descending = false;
        if (this.consumeKw("DESC")) {
          descending = true;
        } else {
          this.consumeKw("ASC");
        }
        orderBy.push({ column, descending });
        if (this.peek(0).kind === "comma") {
          this.advance();
          continue;
        }
        break;
      }
    }

    let limit;
    let offset;
    if (this.consumeKw("LIMIT")) {
      limit = this.parseNonNegInt("LIMIT");
      if (this.consumeKw("OFFSET")) {
        offset = this.parseNonNegInt("OFFSET");
      }
    } else if (this.matchKw("OFFSET")) {
      throw new Error("OFFSET requires a preceding LIMIT clause");
    }

    if (this.peek(0).kind === "semicolon") {
      this.advance();
      if (this.peek(0).kind !== "end") {
        throw new Error(`Multi-statement SQL is prohibited in ${LIVE_SQL_VERSION}`);
      }
    } else if (this.peek(0).kind !== "end") {
      throw new Error(`Unexpected token '${this.peek(0).text}' at offset ${this.peek(0).pos}`);
    }

    return {
      version: LIVE_SQL_VERSION,
      projection,
      source,
      joins,
      where,
      orderBy,
      limit,
      offset,
    };
  }
}

export function parseLiveSql(sqlText) {
  if (typeof sqlText !== "string") {
    throw new Error("SQL query must be a string");
  }
  return new SqlParser(tokenizeSql(sqlText)).parseQuery();
}

export function formatSqlLiteral(value) {
  if (value === null) {
    return "NULL";
  }
  if (typeof value === "boolean") {
    return value ? "TRUE" : "FALSE";
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || !Number.isInteger(value) || !Number.isSafeInteger(value)) {
      throw new Error(
        `Floating-point or unsafe numeric SQL parameter (${value}) is prohibited in ${LIVE_SQL_VERSION}; use exact integer minor units or basis points`,
      );
    }
    return String(value);
  }
  if (typeof value === "string") {
    return `'${value.replace(/'/g, "''")}'`;
  }
  throw new Error(`Unsupported SQL parameter type: ${typeof value}`);
}

export function bindSqlParams(sqlText, params = []) {
  parseLiveSql(sqlText);
  const formatted = params.map((v) => formatSqlLiteral(v));
  let out = "";
  let i = 0;
  const n = sqlText.length;

  while (i < n) {
    const c = sqlText[i];
    if (c === "'") {
      out += c;
      i++;
      while (i < n) {
        const sc = sqlText[i++];
        out += sc;
        if (sc === "'") {
          if (i < n && sqlText[i] === "'") {
            out += sqlText[i++];
            continue;
          }
          break;
        }
      }
      continue;
    }
    if (c === "-" && i + 1 < n && sqlText[i + 1] === "-") {
      while (i < n && sqlText[i] !== "\n") {
        out += sqlText[i++];
      }
      continue;
    }
    if (c === "$") {
      let j = i + 1;
      while (j < n && sqlText[j] >= "0" && sqlText[j] <= "9") {
        j++;
      }
      if (j > i + 1) {
        const idx = Number(sqlText.slice(i + 1, j));
        if (idx < 1 || idx > formatted.length) {
          throw new Error(`Missing SQL parameter binding for $${idx}`);
        }
        out += formatted[idx - 1];
        i = j;
        continue;
      }
    }
    out += c;
    i++;
  }

  parseLiveSql(out);
  return out;
}

export function normalizeSqlInput(sqlText, params = []) {
  const boundSql = params && params.length > 0 ? bindSqlParams(sqlText, params) : sqlText;
  const ast = parseLiveSql(boundSql);
  return { boundSql, ast };
}

export function referencedSqlTables(ast) {
  if (ast.source.kind !== "table") {
    return [];
  }
  const seen = new Set([ast.source.name]);
  const out = [ast.source.name];
  for (const j of ast.joins) {
    if (!seen.has(j.table)) {
      seen.add(j.table);
      out.push(j.table);
    }
  }
  return out;
}

export function resolveSqlLiteralValue(lit, params = []) {
  switch (lit.kind) {
    case "null":
      return null;
    case "bool":
      return lit.value;
    case "int":
      return lit.value;
    case "string":
    case "hex":
      return lit.value;
    case "param": {
      if (lit.index < 1 || lit.index > params.length) {
        throw new Error(`Unbound SQL parameter $${lit.index}`);
      }
      const raw = params[lit.index - 1];
      formatSqlLiteral(raw);
      return typeof raw === "number" ? BigInt(raw) : raw;
    }
  }
}

function matchLike(text, pattern) {
  let ti = 0;
  let pi = 0;
  let starP = -1;
  let starT = 0;
  while (ti < text.length) {
    if (pi < pattern.length && (pattern[pi] === "_" || pattern[pi] === text[ti])) {
      ti++;
      pi++;
    } else if (pi < pattern.length && pattern[pi] === "%") {
      starP = pi++;
      starT = ti;
    } else if (starP !== -1) {
      pi = starP + 1;
      ti = ++starT;
    } else {
      return false;
    }
  }
  while (pi < pattern.length && pattern[pi] === "%") {
    pi++;
  }
  return pi === pattern.length;
}

function normalizeHex(val) {
  return val.toLowerCase().startsWith("0x") ? val.toLowerCase() : `0x${val.toLowerCase()}`;
}

function toBigIntIfInteger(val) {
  if (typeof val === "bigint") return val;
  if (typeof val === "number" && Number.isInteger(val)) return BigInt(val);
  return null;
}

function compareRuntimeWithLiteral(lhs, lit, params) {
  if (lhs === undefined || lhs === null || lit.kind === "null") return null;
  if (lit.kind === "param") {
    const bound = resolveSqlLiteralValue(lit, params);
    if (bound === null) return null;
    if (typeof bound === "bigint") {
      const li = toBigIntIfInteger(lhs);
      return li === null ? null : li < bound ? -1 : li > bound ? 1 : 0;
    }
    if (typeof bound === "boolean") {
      return typeof lhs === "boolean" ? (lhs === bound ? 0 : lhs ? 1 : -1) : null;
    }
    if (typeof bound === "string") {
      if (typeof lhs !== "string") return null;
      if (bound.toLowerCase().startsWith("0x") || lhs.toLowerCase().startsWith("0x")) {
        const a = normalizeHex(lhs);
        const b = normalizeHex(bound);
        return a < b ? -1 : a > b ? 1 : 0;
      }
      return lhs < bound ? -1 : lhs > bound ? 1 : 0;
    }
    return null;
  }
  if (lit.kind === "int") {
    const li = toBigIntIfInteger(lhs);
    return li === null ? null : li < lit.value ? -1 : li > lit.value ? 1 : 0;
  }
  if (lit.kind === "bool") {
    return typeof lhs === "boolean" ? (lhs === lit.value ? 0 : lhs ? 1 : -1) : null;
  }
  if (lit.kind === "hex") {
    if (typeof lhs !== "string") return null;
    const a = normalizeHex(lhs);
    const b = normalizeHex(lit.value);
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (lit.kind === "string") {
    if (typeof lhs !== "string") return null;
    return lhs < lit.value ? -1 : lhs > lit.value ? 1 : 0;
  }
  return null;
}

function compareRuntimeValues(a, b) {
  if (a === null || a === undefined || b === null || b === undefined) return null;
  const ai = toBigIntIfInteger(a);
  const bi = toBigIntIfInteger(b);
  if (ai !== null && bi !== null) return ai < bi ? -1 : ai > bi ? 1 : 0;
  if (typeof a === "boolean" && typeof b === "boolean") return a === b ? 0 : a ? 1 : -1;
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
  return null;
}

function getColFromSegments(segments, ref) {
  if (ref.tableOrAlias) {
    for (const seg of segments) {
      if (seg.tableName === ref.tableOrAlias || seg.alias === ref.tableOrAlias) {
        return seg.row[ref.column];
      }
    }
    return undefined;
  }
  for (const seg of segments) {
    if (Object.prototype.hasOwnProperty.call(seg.row, ref.column)) {
      return seg.row[ref.column];
    }
  }
  return undefined;
}

function evalSqlExpr(expr, segments, params) {
  switch (expr.kind) {
    case "and":
      return evalSqlExpr(expr.left, segments, params) && evalSqlExpr(expr.right, segments, params);
    case "or":
      return evalSqlExpr(expr.left, segments, params) || evalSqlExpr(expr.right, segments, params);
    case "not":
      return !evalSqlExpr(expr.child, segments, params);
    case "isNull": {
      const val = getColFromSegments(segments, expr.column);
      const empty = val === null || val === undefined;
      return expr.negated ? !empty : empty;
    }
    case "comparison": {
      const val = getColFromSegments(segments, expr.column);
      const cmp = compareRuntimeWithLiteral(val, expr.rhs, params);
      if (cmp === null) return false;
      if (expr.op === "=") return cmp === 0;
      if (expr.op === "!=") return cmp !== 0;
      if (expr.op === "<") return cmp < 0;
      if (expr.op === "<=") return cmp <= 0;
      if (expr.op === ">") return cmp > 0;
      if (expr.op === ">=") return cmp >= 0;
      return false;
    }
    case "between": {
      const val = getColFromSegments(segments, expr.column);
      const lo = compareRuntimeWithLiteral(val, expr.low, params);
      const hi = compareRuntimeWithLiteral(val, expr.high, params);
      const matched = lo !== null && lo >= 0 && hi !== null && hi <= 0;
      return expr.negated ? !matched : matched;
    }
    case "inList": {
      const val = getColFromSegments(segments, expr.column);
      let found = false;
      for (const item of expr.list) {
        if (compareRuntimeWithLiteral(val, item, params) === 0) {
          found = true;
          break;
        }
      }
      return expr.negated ? !found : found;
    }
    case "like": {
      const val = getColFromSegments(segments, expr.column);
      if (typeof val !== "string") return false;
      const pat = resolveSqlLiteralValue(expr.pattern, params);
      if (typeof pat !== "string") return false;
      const matched = matchLike(val, pat);
      return expr.negated ? !matched : matched;
    }
  }
}

export function evaluateLiveSql(queryOrAst, sources, params = []) {
  const ast = typeof queryOrAst === "string" ? parseLiveSql(queryOrAst) : queryOrAst;
  const primaryName = ast.source.name;
  const primaryAlias = ast.source.alias;
  const baseRows = sources[primaryName] ?? [];

  let combined = baseRows.map((row) => [
    { tableName: primaryName, alias: primaryAlias, row },
  ]);

  for (const join of ast.joins) {
    const rightRows = sources[join.table] ?? [];
    const next = [];
    for (const segs of combined) {
      for (const rrow of rightRows) {
        const candidate = [
          ...segs,
          { tableName: join.table, alias: join.alias, row: rrow },
        ];
        const lv = getColFromSegments(candidate, join.left);
        const rv = getColFromSegments(candidate, join.right);
        if (compareRuntimeValues(lv, rv) === 0) {
          next.push(candidate);
        }
      }
    }
    combined = next;
  }

  if (ast.where) {
    combined = combined.filter((segs) => evalSqlExpr(ast.where, segs, params));
  }

  if (ast.orderBy.length > 0) {
    combined.sort((a, b) => {
      for (const ord of ast.orderBy) {
        const va = getColFromSegments(a, ord.column);
        const vb = getColFromSegments(b, ord.column);
        const aNull = va === null || va === undefined;
        const bNull = vb === null || vb === undefined;
        let cmp = 0;
        if (aNull && bNull) cmp = 0;
        else if (aNull) cmp = 1;
        else if (bNull) cmp = -1;
        else cmp = compareRuntimeValues(va, vb) ?? 0;
        if (cmp !== 0) return ord.descending ? -cmp : cmp;
      }
      return 0;
    });
  }

  const start = ast.offset ?? 0;
  const end = ast.limit !== undefined ? start + ast.limit : undefined;
  const sliced = combined.slice(start, end);

  return sliced.map((segs) => {
    if (ast.projection.kind === "all") {
      const merged = {};
      for (const seg of segs) Object.assign(merged, seg.row);
      return merged;
    }
    if (ast.projection.kind === "tableAll") {
      const qualifier = ast.projection.tableOrAlias;
      const seg = segs.find((s) => s.tableName === qualifier || s.alias === qualifier);
      if (!seg) {
        throw new Error(`Unknown table or alias '${qualifier}' in SELECT ${qualifier}.*`);
      }
      return { ...seg.row };
    }
    const obj = {};
    for (const col of ast.projection.columns) {
      const key = col.outputAlias ?? col.column;
      obj[key] = getColFromSegments(segs, col) ?? null;
    }
    return obj;
  });
}

function toCamelCaseField(name) {
  return name.charAt(0).toLowerCase() + name.slice(1);
}

function collectExprCols(expr, out) {
  if (!expr) return;
  if (expr.kind === "and" || expr.kind === "or") {
    collectExprCols(expr.left, out);
    collectExprCols(expr.right, out);
    return;
  }
  if (expr.kind === "not") {
    collectExprCols(expr.child, out);
    return;
  }
  out.push(expr.column);
}

export function buildLiveSqlGraphqlFallback(ast, abi) {
  if (ast.source.kind !== "table") return null;

  const tables = [
    { name: ast.source.name, alias: ast.source.alias },
    ...ast.joins.map((j) => ({ name: j.table, alias: j.alias })),
  ];

  const neededByTable = new Map();
  for (const t of tables) {
    const schemaFields = abi?.tables?.find((tbl) => tbl.name === t.name)?.fields;
    neededByTable.set(
      t.name,
      schemaFields && schemaFields.length > 0
        ? new Set(schemaFields.map((f) => f.name))
        : new Set(),
    );
  }

  const hasWildcardWithoutAbi = tables.some((t) => {
    const set = neededByTable.get(t.name);
    if (set.size > 0) return false;
    if (ast.projection.kind === "all") return true;
    return (
      ast.projection.kind === "tableAll" &&
      (ast.projection.tableOrAlias === t.name || ast.projection.tableOrAlias === t.alias)
    );
  });
  if (hasWildcardWithoutAbi) return null;

  const refs = [];
  if (ast.projection.kind === "columns") refs.push(...ast.projection.columns);
  for (const j of ast.joins) refs.push(j.left, j.right);
  if (ast.where) collectExprCols(ast.where, refs);
  for (const o of ast.orderBy) refs.push(o.column);

  for (const ref of refs) {
    if (ref.tableOrAlias) {
      const target = tables.find(
        (t) => t.name === ref.tableOrAlias || t.alias === ref.tableOrAlias,
      );
      if (target) neededByTable.get(target.name).add(ref.column);
    } else if (tables.length === 1) {
      neededByTable.get(tables[0].name).add(ref.column);
    } else {
      for (const t of tables) neededByTable.get(t.name).add(ref.column);
    }
  }

  const queries = [];
  for (const t of tables) {
    const cols = Array.from(neededByTable.get(t.name) ?? []);
    if (cols.length === 0) return null;
    const gqlField = toCamelCaseField(t.name);
    queries.push({
      table: t.name,
      gqlField,
      graphql: `{ ${gqlField} { ${cols.join(" ")} } }`,
    });
  }
  return queries;
}

export function extractGraphqlRows(res, gqlField) {
  if (!res) return [];
  const data = res.data ?? res;
  if (Array.isArray(data)) return data;
  const candidate = data[gqlField] ?? Object.values(data)[0];
  if (Array.isArray(candidate)) return candidate;
  if (candidate && Array.isArray(candidate.edges)) {
    return candidate.edges.map((e) => e.node);
  }
  if (candidate && typeof candidate === "object") return [candidate];
  return [];
}

export function resolveSqlUrl(endpoint, service, transport = "gateway") {
  return resolveServiceUrl(endpoint, service, "/sql", transport);
}

export function resolveViewUrl(endpoint, service, viewName, transport = "gateway") {
  return resolveServiceUrl(endpoint, service, `/view/${encodeURIComponent(viewName)}`, transport);
}

export function buildSqlSseUrl(endpoint, service, sqlText, options = {}) {
  const { boundSql, ast } = normalizeSqlInput(sqlText, options.params);
  const queryParams = new URLSearchParams({
    service,
    table: ast.source.name,
  });
  const tables = referencedSqlTables(ast);
  if (tables.length > 1) {
    queryParams.set("tables", tables.join(","));
  }
  queryParams.set("sql", boundSql);
  if (options.prefix) {
    queryParams.set("prefix", options.prefix);
  }
  if (options.lastEventId !== undefined && options.lastEventId !== null) {
    queryParams.set("lastEventId", String(options.lastEventId));
  }
  if (options.includeProof) {
    queryParams.set("includeProof", "true");
  }
  return `${endpoint.replace(/\/+$/, "")}/events/sse?${queryParams.toString()}`;
}
