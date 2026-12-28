import type { MuabaseStreamOptions } from "./stream.js";

export const LIVE_SQL_VERSION = "muabase.live_sql.v1" as const;
export const MAX_LIVE_SQL_JOINS = 2;

export type SqlParamValue = string | number | bigint | boolean | null;

export type SqlCompareOp = "=" | "!=" | "<" | "<=" | ">" | ">=";

export type SqlLiteral =
  | { kind: "null" }
  | { kind: "bool"; value: boolean }
  | { kind: "int"; value: bigint }
  | { kind: "string"; value: string }
  | { kind: "hex"; value: string }
  | { kind: "param"; index: number };

export interface SqlColumnRef {
  tableOrAlias?: string;
  column: string;
  outputAlias?: string;
}

export type SqlJoinKind = "inner" | "left";

export type SqlAggregateFunc = "COUNT" | "SUM" | "MIN" | "MAX";

export interface SqlAggregateRef {
  func: SqlAggregateFunc;
  column?: SqlColumnRef;
  outputAlias?: string;
}

export type SqlSelectItem =
  | { kind: "column"; column: SqlColumnRef }
  | { kind: "aggregate"; aggregate: SqlAggregateRef };

export interface SqlJoinClause {
  kind?: SqlJoinKind;
  table: string;
  alias?: string;
  left: SqlColumnRef;
  right: SqlColumnRef;
}

export interface SqlOrderBy {
  column: SqlColumnRef;
  descending: boolean;
}

export type SqlExpr =
  | { kind: "comparison"; column: SqlColumnRef; op: SqlCompareOp; rhs: SqlLiteral }
  | { kind: "between"; column: SqlColumnRef; low: SqlLiteral; high: SqlLiteral; negated: boolean }
  | { kind: "inList"; column: SqlColumnRef; list: SqlLiteral[]; negated: boolean }
  | { kind: "isNull"; column: SqlColumnRef; negated: boolean }
  | { kind: "like"; column: SqlColumnRef; pattern: SqlLiteral; negated: boolean }
  | { kind: "and"; left: SqlExpr; right: SqlExpr }
  | { kind: "or"; left: SqlExpr; right: SqlExpr }
  | { kind: "not"; child: SqlExpr };

export type LiveSqlProjection =
  | { kind: "all" }
  | { kind: "tableAll"; tableOrAlias: string }
  | { kind: "columns"; columns: SqlColumnRef[] }
  | { kind: "items"; items: SqlSelectItem[] };

export type LiveSqlSource =
  | { kind: "table"; name: string; alias?: string }
  | { kind: "view"; name: string; args: SqlLiteral[]; alias?: string };

export interface LiveSqlAst {
  version: typeof LIVE_SQL_VERSION;
  projection: LiveSqlProjection;
  source: LiveSqlSource;
  joins: SqlJoinClause[];
  where?: SqlExpr;
  groupBy?: SqlColumnRef[];
  orderBy: SqlOrderBy[];
  limit?: number;
  offset?: number;
}

export interface ParameterizedLiveSql {
  sql: string;
  params: SqlParamValue[];
  toBoundSql(): string;
}

export interface LiveSqlAbiTable {
  name: string;
  visibility?: "public" | "private";
  fields?: ReadonlyArray<{ name: string }>;
}

export interface LiveSqlAbiView {
  name: string;
  params?: ReadonlyArray<{ name: string }>;
  returnsRow?: string;
}

export interface LiveSqlAbiLike {
  service: string;
  tables: ReadonlyArray<LiveSqlAbiTable>;
  views?: ReadonlyArray<LiveSqlAbiView>;
}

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

type TokKind =
  | "end"
  | "ident"
  | "string"
  | "int"
  | "hex"
  | "param"
  | "star"
  | "comma"
  | "dot"
  | "lparen"
  | "rparen"
  | "semicolon"
  | "eq"
  | "neq"
  | "lt"
  | "lte"
  | "gt"
  | "gte"
  | "minus";

interface Token {
  kind: TokKind;
  text: string;
  upper: string;
  pos: number;
}

function isIdentStart(ch: string): boolean {
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_";
}

function isIdentChar(ch: string): boolean {
  return isIdentStart(ch) || (ch >= "0" && ch <= "9");
}

function isHexDigit(ch: string): boolean {
  return (
    (ch >= "0" && ch <= "9") ||
    (ch >= "a" && ch <= "f") ||
    (ch >= "A" && ch <= "F")
  );
}

function assertValidSqlIdent(ident: string, label: string): string {
  if (!ident || !isIdentStart(ident[0])) {
    throw new Error(`Invalid SQL ${label} identifier: '${ident}'`);
  }
  for (let i = 1; i < ident.length; i++) {
    if (!isIdentChar(ident[i])) {
      throw new Error(`Invalid SQL ${label} identifier: '${ident}'`);
    }
  }
  const upper = ident.toUpperCase();
  if (FORBIDDEN_KEYWORDS.has(upper)) {
    throw new Error(`Forbidden SQL keyword '${upper}' in ${label}`);
  }
  return ident;
}

function tokenizeSql(sqlText: string): Token[] {
  const tokens: Token[] = [];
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

    const singleMap: Record<string, TokKind> = {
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
  private readonly tokens: Token[];
  private pos = 0;

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)];
  }

  private advance(): Token {
    const cur = this.peek(0);
    if (this.pos + 1 < this.tokens.length) {
      this.pos++;
    }
    return cur;
  }

  private matchKw(kw: string): boolean {
    const t = this.peek(0);
    return t.kind === "ident" && t.upper === kw;
  }

  private consumeKw(kw: string): boolean {
    if (this.matchKw(kw)) {
      this.advance();
      return true;
    }
    return false;
  }

  private parseIdent(context: string): Token {
    const t = this.peek(0);
    if (t.kind !== "ident") {
      throw new Error(`Expected ${context} at offset ${t.pos}`);
    }
    return this.advance();
  }

  private parseColumnRef(): SqlColumnRef {
    const first = this.parseIdent("column identifier");
    if (this.peek(0).kind === "dot") {
      this.advance();
      const col = this.parseIdent("column name after '.'");
      return { tableOrAlias: first.text, column: col.text };
    }
    return { column: first.text };
  }

  private parseOptionalAlias(): string | undefined {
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

  private parseLiteral(): SqlLiteral {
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

  private parseNonNegInt(clause: string): number {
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

  private parseProjection(): LiveSqlProjection {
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

    const items: SqlSelectItem[] = [];
    let hasAgg = false;
    while (true) {
      if (this.peek(0).kind === "ident" && this.peek(1).kind === "lparen") {
        const fnUpper = this.peek(0).upper;
        if (fnUpper === "AVG") {
          throw new Error(
            `AVG() is prohibited in ${LIVE_SQL_VERSION} because it produces floating-point values; use exact-integer SUM() and COUNT()`,
          );
        }
        if (fnUpper !== "COUNT" && fnUpper !== "SUM" && fnUpper !== "MIN" && fnUpper !== "MAX") {
          throw new Error(
            `Unsupported SQL function '${fnUpper}(...)' in ${LIVE_SQL_VERSION}; supported: COUNT, SUM, MIN, MAX`,
          );
        }
        this.advance(); // func
        this.advance(); // (
        let column: SqlColumnRef | undefined;
        if (this.peek(0).kind === "star") {
          if (fnUpper !== "COUNT") {
            throw new Error(`Only COUNT(*) accepts '*' argument, not ${fnUpper}(*)`);
          }
          this.advance();
        } else {
          column = this.parseColumnRef();
        }
        if (this.peek(0).kind !== "rparen") {
          throw new Error(`Expected ')' closing ${fnUpper}(...)`);
        }
        this.advance();
        let outputAlias: string | undefined;
        if (this.consumeKw("AS")) {
          outputAlias = this.parseIdent("aggregate alias after AS").text;
        }
        hasAgg = true;
        items.push({
          kind: "aggregate",
          aggregate: { func: fnUpper as SqlAggregateFunc, column, outputAlias },
        });
        if (this.peek(0).kind === "comma") {
          this.advance();
          continue;
        }
        break;
      }

      const col = this.parseColumnRef();
      if (this.consumeKw("AS")) {
        const aliasTok = this.parseIdent("projection alias after AS");
        col.outputAlias = aliasTok.text;
      }
      items.push({ kind: "column", column: col });
      if (this.peek(0).kind === "comma") {
        this.advance();
        continue;
      }
      break;
    }
    if (hasAgg) {
      return { kind: "items", items };
    }
    return {
      kind: "columns",
      columns: items.map((it) => (it as { kind: "column"; column: SqlColumnRef }).column),
    };
  }

  private parseSource(): LiveSqlSource {
    const nameTok = this.parseIdent("table or view name after FROM");
    if (this.peek(0).kind === "lparen") {
      this.advance();
      const args: SqlLiteral[] = [];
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

  private parseJoins(source: LiveSqlSource): SqlJoinClause[] {
    const joins: SqlJoinClause[] = [];
    while (true) {
      for (const kw of ["CROSS", "RIGHT", "FULL", "NATURAL"]) {
        if (this.matchKw(kw)) {
          throw new Error(
            `Unbounded or unsupported join (${kw}) is prohibited in ${LIVE_SQL_VERSION}; use bounded INNER JOIN or LEFT JOIN`,
          );
        }
      }
      if (!this.matchKw("INNER") && !this.matchKw("LEFT") && !this.matchKw("JOIN")) {
        break;
      }
      if (source.kind === "view") {
        throw new Error("JOIN cannot be combined with a FROM view(...) call");
      }
      if (joins.length >= MAX_LIVE_SQL_JOINS) {
        throw new Error(`Exceeded maximum of ${MAX_LIVE_SQL_JOINS} JOIN clauses`);
      }
      let kind: SqlJoinKind = "inner";
      if (this.consumeKw("LEFT")) {
        this.consumeKw("OUTER");
        if (!this.consumeKw("JOIN")) {
          throw new Error("Expected JOIN after LEFT");
        }
        kind = "left";
      } else if (this.consumeKw("INNER")) {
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
      joins.push({ kind, table: tblTok.text, alias, left, right });
    }
    return joins;
  }

  private parseOr(): SqlExpr {
    let left = this.parseAnd();
    while (this.consumeKw("OR")) {
      const right = this.parseAnd();
      left = { kind: "or", left, right };
    }
    return left;
  }

  private parseAnd(): SqlExpr {
    let left = this.parseNot();
    while (this.consumeKw("AND")) {
      const right = this.parseNot();
      left = { kind: "and", left, right };
    }
    return left;
  }

  private parseNot(): SqlExpr {
    if (this.consumeKw("NOT")) {
      return { kind: "not", child: this.parseNot() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): SqlExpr {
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
      const list: SqlLiteral[] = [];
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

    const opMap: Partial<Record<TokKind, SqlCompareOp>> = {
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

  public parseQuery(): LiveSqlAst {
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

    const groupBy: SqlColumnRef[] = [];
    if (this.consumeKw("GROUP")) {
      if (!this.consumeKw("BY")) {
        throw new Error("Expected BY after GROUP");
      }
      while (true) {
        groupBy.push(this.parseColumnRef());
        if (this.peek(0).kind === "comma") {
          this.advance();
          continue;
        }
        break;
      }
    }

    const orderBy: SqlOrderBy[] = [];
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

    let limit: number | undefined;
    let offset: number | undefined;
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
      ...(groupBy.length > 0 ? { groupBy } : {}),
      orderBy,
      limit,
      offset,
    };
  }
}

export function parseLiveSql(sqlText: string): LiveSqlAst {
  if (typeof sqlText !== "string") {
    throw new Error("SQL query must be a string");
  }
  const tokens = tokenizeSql(sqlText);
  return new SqlParser(tokens).parseQuery();
}

export function formatSqlLiteral(value: SqlParamValue): string {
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

export function bindSqlParams(sqlText: string, params: ReadonlyArray<SqlParamValue> = []): string {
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

  // Re-validate final bound SQL
  parseLiveSql(out);
  return out;
}

export function sql(
  strings: TemplateStringsArray,
  ...values: SqlParamValue[]
): ParameterizedLiveSql {
  let queryText = "";
  for (let i = 0; i < strings.length; i++) {
    queryText += strings[i];
    if (i < values.length) {
      queryText += `$${i + 1}`;
    }
  }
  const params = [...values];
  // Validate query structure and exact integer params eagerly
  const bound = bindSqlParams(queryText, params);
  return {
    sql: queryText,
    params,
    toBoundSql: () => bound,
  };
}

export interface SqlPredicate {
  toSql(): string;
}

function formatColRefIdent(col: string): string {
  const parts = col.split(".");
  if (parts.length === 1) {
    return assertValidSqlIdent(parts[0], "column");
  }
  if (parts.length === 2) {
    return `${assertValidSqlIdent(parts[0], "table")}.${assertValidSqlIdent(parts[1], "column")}`;
  }
  throw new Error(`Invalid SQL column reference '${col}'`);
}

function makePred(toSqlFn: () => string): SqlPredicate {
  return { toSql: toSqlFn };
}

export function eq(col: string, val: SqlParamValue): SqlPredicate {
  const c = formatColRefIdent(col);
  const lit = formatSqlLiteral(val);
  return makePred(() => `${c} = ${lit}`);
}

export function neq(col: string, val: SqlParamValue): SqlPredicate {
  const c = formatColRefIdent(col);
  const lit = formatSqlLiteral(val);
  return makePred(() => `${c} != ${lit}`);
}

export function gt(col: string, val: SqlParamValue): SqlPredicate {
  const c = formatColRefIdent(col);
  const lit = formatSqlLiteral(val);
  return makePred(() => `${c} > ${lit}`);
}

export function gte(col: string, val: SqlParamValue): SqlPredicate {
  const c = formatColRefIdent(col);
  const lit = formatSqlLiteral(val);
  return makePred(() => `${c} >= ${lit}`);
}

export function lt(col: string, val: SqlParamValue): SqlPredicate {
  const c = formatColRefIdent(col);
  const lit = formatSqlLiteral(val);
  return makePred(() => `${c} < ${lit}`);
}

export function lte(col: string, val: SqlParamValue): SqlPredicate {
  const c = formatColRefIdent(col);
  const lit = formatSqlLiteral(val);
  return makePred(() => `${c} <= ${lit}`);
}

export function inList(col: string, vals: ReadonlyArray<SqlParamValue>): SqlPredicate {
  if (vals.length === 0) {
    throw new Error("inList requires at least one literal");
  }
  const c = formatColRefIdent(col);
  const listSql = vals.map((v) => formatSqlLiteral(v)).join(", ");
  return makePred(() => `${c} IN (${listSql})`);
}

export function notInList(col: string, vals: ReadonlyArray<SqlParamValue>): SqlPredicate {
  if (vals.length === 0) {
    throw new Error("notInList requires at least one literal");
  }
  const c = formatColRefIdent(col);
  const listSql = vals.map((v) => formatSqlLiteral(v)).join(", ");
  return makePred(() => `${c} NOT IN (${listSql})`);
}

export function between(
  col: string,
  low: SqlParamValue,
  high: SqlParamValue,
): SqlPredicate {
  const c = formatColRefIdent(col);
  const l = formatSqlLiteral(low);
  const h = formatSqlLiteral(high);
  return makePred(() => `${c} BETWEEN ${l} AND ${h}`);
}

export function isNull(col: string): SqlPredicate {
  const c = formatColRefIdent(col);
  return makePred(() => `${c} IS NULL`);
}

export function isNotNull(col: string): SqlPredicate {
  const c = formatColRefIdent(col);
  return makePred(() => `${c} IS NOT NULL`);
}

export function like(col: string, pattern: string): SqlPredicate {
  const c = formatColRefIdent(col);
  if (typeof pattern !== "string") {
    throw new Error("like pattern must be a string");
  }
  const pat = formatSqlLiteral(pattern);
  return makePred(() => `${c} LIKE ${pat}`);
}

export function and(...preds: SqlPredicate[]): SqlPredicate {
  if (preds.length === 0) {
    throw new Error("and(...) requires at least one predicate");
  }
  return makePred(() => `(${preds.map((p) => p.toSql()).join(" AND ")})`);
}

export function or(...preds: SqlPredicate[]): SqlPredicate {
  if (preds.length === 0) {
    throw new Error("or(...) requires at least one predicate");
  }
  return makePred(() => `(${preds.map((p) => p.toSql()).join(" OR ")})`);
}

export function not(pred: SqlPredicate): SqlPredicate {
  return makePred(() => `NOT (${pred.toSql()})`);
}

interface BuilderState {
  sourceKind: "table" | "view";
  sourceName: string;
  sourceAlias?: string;
  viewArgs: SqlParamValue[];
  selectCols: string[];
  joins: Array<{ table: string; alias?: string; leftCol: string; rightCol: string }>;
  wherePreds: SqlPredicate[];
  orderBys: Array<{ col: string; dir: "ASC" | "DESC" }>;
  limitNum?: number;
  offsetNum?: number;
}

export class LiveSqlQueryBuilder {
  private readonly state: BuilderState;

  constructor(initial: BuilderState) {
    this.state = initial;
  }

  public select(...cols: string[]): this {
    for (const raw of cols) {
      const trimmed = raw.trim();
      if (trimmed === "*" || /^[A-Za-z_][A-Za-z0-9_]*\.\*$/.test(trimmed)) {
        this.state.selectCols.push(trimmed);
        continue;
      }
      const asMatch = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?)\s+AS\s+([A-Za-z_][A-Za-z0-9_]*)$/i);
      if (asMatch) {
        this.state.selectCols.push(
          `${formatColRefIdent(asMatch[1])} AS ${assertValidSqlIdent(asMatch[2], "alias")}`,
        );
      } else {
        this.state.selectCols.push(formatColRefIdent(trimmed));
      }
    }
    return this;
  }

  public innerJoin(
    table: string,
    leftCol: string,
    rightCol: string,
    alias?: string,
  ): this {
    if (this.state.sourceKind === "view") {
      throw new Error("JOIN cannot be combined with a FROM view(...) call");
    }
    if (this.state.joins.length >= MAX_LIVE_SQL_JOINS) {
      throw new Error(`Exceeded maximum of ${MAX_LIVE_SQL_JOINS} INNER JOIN clauses`);
    }
    this.state.joins.push({
      table: assertValidSqlIdent(table, "table"),
      alias: alias ? assertValidSqlIdent(alias, "alias") : undefined,
      leftCol: formatColRefIdent(leftCol),
      rightCol: formatColRefIdent(rightCol),
    });
    return this;
  }

  public where(predicate: SqlPredicate): this {
    this.state.wherePreds.push(predicate);
    return this;
  }

  public orderBy(col: string, dir: "ASC" | "DESC" = "ASC"): this {
    this.state.orderBys.push({ col: formatColRefIdent(col), dir });
    return this;
  }

  public limit(n: number): this {
    if (!Number.isSafeInteger(n) || n < 0) {
      throw new Error(`LIMIT must be a non-negative integer, got ${n}`);
    }
    this.state.limitNum = n;
    return this;
  }

  public offset(n: number): this {
    if (!Number.isSafeInteger(n) || n < 0) {
      throw new Error(`OFFSET must be a non-negative integer, got ${n}`);
    }
    this.state.offsetNum = n;
    return this;
  }

  public toSql(): string {
    const proj =
      this.state.selectCols.length > 0 ? this.state.selectCols.join(", ") : "*";
    let fromPart = assertValidSqlIdent(this.state.sourceName, this.state.sourceKind);
    if (this.state.sourceKind === "view") {
      fromPart += `(${this.state.viewArgs.map((a) => formatSqlLiteral(a)).join(", ")})`;
    }
    if (this.state.sourceAlias) {
      fromPart += ` ${assertValidSqlIdent(this.state.sourceAlias, "alias")}`;
    }

    const parts = [`SELECT ${proj} FROM ${fromPart}`];
    for (const j of this.state.joins) {
      const aliasPart = j.alias ? ` ${j.alias}` : "";
      parts.push(`INNER JOIN ${j.table}${aliasPart} ON ${j.leftCol} = ${j.rightCol}`);
    }
    if (this.state.wherePreds.length > 0) {
      const combined =
        this.state.wherePreds.length === 1
          ? this.state.wherePreds[0].toSql()
          : this.state.wherePreds.map((p) => `(${p.toSql()})`).join(" AND ");
      parts.push(`WHERE ${combined}`);
    }
    if (this.state.orderBys.length > 0) {
      parts.push(`ORDER BY ${this.state.orderBys.map((o) => `${o.col} ${o.dir}`).join(", ")}`);
    }
    if (this.state.limitNum !== undefined) {
      parts.push(`LIMIT ${this.state.limitNum}`);
      if (this.state.offsetNum !== undefined) {
        parts.push(`OFFSET ${this.state.offsetNum}`);
      }
    } else if (this.state.offsetNum !== undefined) {
      throw new Error("OFFSET requires a preceding LIMIT clause");
    }

    const built = parts.join(" ");
    parseLiveSql(built);
    return built;
  }

  public build(): ParameterizedLiveSql {
    const built = this.toSql();
    return {
      sql: built,
      params: [],
      toBoundSql: () => built,
    };
  }
}

export function selectFrom(table: string, alias?: string): LiveSqlQueryBuilder {
  return new LiveSqlQueryBuilder({
    sourceKind: "table",
    sourceName: assertValidSqlIdent(table, "table"),
    sourceAlias: alias ? assertValidSqlIdent(alias, "alias") : undefined,
    viewArgs: [],
    selectCols: [],
    joins: [],
    wherePreds: [],
    orderBys: [],
  });
}

export function selectView(
  viewName: string,
  args: ReadonlyArray<SqlParamValue> = [],
  alias?: string,
): LiveSqlQueryBuilder {
  for (const arg of args) {
    formatSqlLiteral(arg);
  }
  return new LiveSqlQueryBuilder({
    sourceKind: "view",
    sourceName: assertValidSqlIdent(viewName, "view"),
    sourceAlias: alias ? assertValidSqlIdent(alias, "alias") : undefined,
    viewArgs: [...args],
    selectCols: [],
    joins: [],
    wherePreds: [],
    orderBys: [],
  });
}

export function referencedSqlTables(ast: LiveSqlAst): string[] {
  if (ast.source.kind !== "table") {
    return [];
  }
  const seen = new Set<string>([ast.source.name]);
  const out = [ast.source.name];
  for (const j of ast.joins) {
    if (!seen.has(j.table)) {
      seen.add(j.table);
      out.push(j.table);
    }
  }
  return out;
}

export function assertSqlVisibility(ast: LiveSqlAst, abi: LiveSqlAbiLike): void {
  if (ast.source.kind === "view") {
    if (ast.joins.length > 0) {
      throw new Error("JOIN cannot be combined with a FROM view(...) call");
    }
    const view = abi.views?.find((v) => v.name === ast.source.name);
    if (!view) {
      throw new Error(`404 Not Found: view '${abi.service}::${ast.source.name}' not found`);
    }
    return;
  }

  for (const tableName of referencedSqlTables(ast)) {
    const tbl = abi.tables.find((t) => t.name === tableName);
    if (!tbl) {
      throw new Error(`404 Not Found: table '${abi.service}::${tableName}' not found`);
    }
    if (tbl.visibility !== "public") {
      throw new Error(
        `403 Forbidden: table '${abi.service}::${tableName}' is private; read via a #[view] instead of direct SQL (zero SQL RLS)`,
      );
    }
  }
}

export function resolveSqlLiteralValue(
  lit: SqlLiteral,
  params: ReadonlyArray<SqlParamValue> = [],
): SqlParamValue {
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
      formatSqlLiteral(raw); // validate no floats
      return typeof raw === "number" ? BigInt(raw) : raw;
    }
  }
}

function matchLike(text: string, pattern: string): boolean {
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

function normalizeHex(val: string): string {
  return val.toLowerCase().startsWith("0x") ? val.toLowerCase() : `0x${val.toLowerCase()}`;
}

function toBigIntIfInteger(val: unknown): bigint | null {
  if (typeof val === "bigint") {
    return val;
  }
  if (typeof val === "number" && Number.isInteger(val)) {
    return BigInt(val);
  }
  return null;
}

function compareRuntimeWithLiteral(
  lhs: unknown,
  lit: SqlLiteral,
  params: ReadonlyArray<SqlParamValue>,
): number | null {
  if (lhs === undefined || lhs === null) {
    return null;
  }
  if (lit.kind === "null") {
    return null;
  }
  if (lit.kind === "param") {
    const bound = resolveSqlLiteralValue(lit, params);
    if (bound === null) {
      return null;
    }
    if (typeof bound === "bigint") {
      const li = toBigIntIfInteger(lhs);
      return li === null ? null : li < bound ? -1 : li > bound ? 1 : 0;
    }
    if (typeof bound === "boolean") {
      return typeof lhs === "boolean" ? (lhs === bound ? 0 : lhs ? 1 : -1) : null;
    }
    if (typeof bound === "string") {
      if (typeof lhs !== "string") {
        return null;
      }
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
    if (typeof lhs !== "string") {
      return null;
    }
    const a = normalizeHex(lhs);
    const b = normalizeHex(lit.value);
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (lit.kind === "string") {
    if (typeof lhs !== "string") {
      return null;
    }
    return lhs < lit.value ? -1 : lhs > lit.value ? 1 : 0;
  }
  return null;
}

function compareRuntimeValues(a: unknown, b: unknown): number | null {
  if (a === null || a === undefined || b === null || b === undefined) {
    return null;
  }
  const ai = toBigIntIfInteger(a);
  const bi = toBigIntIfInteger(b);
  if (ai !== null && bi !== null) {
    return ai < bi ? -1 : ai > bi ? 1 : 0;
  }
  if (typeof a === "boolean" && typeof b === "boolean") {
    return a === b ? 0 : a ? 1 : -1;
  }
  if (typeof a === "string" && typeof b === "string") {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  return null;
}

interface RowSegment {
  tableName: string;
  alias?: string;
  row: Record<string, any>;
}

function getColFromSegments(segments: RowSegment[], ref: SqlColumnRef): any {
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

function evalSqlExpr(
  expr: SqlExpr,
  segments: RowSegment[],
  params: ReadonlyArray<SqlParamValue>,
): boolean {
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
      if (cmp === null) {
        return false;
      }
      switch (expr.op) {
        case "=":
          return cmp === 0;
        case "!=":
          return cmp !== 0;
        case "<":
          return cmp < 0;
        case "<=":
          return cmp <= 0;
        case ">":
          return cmp > 0;
        case ">=":
          return cmp >= 0;
      }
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
      if (typeof val !== "string") {
        return false;
      }
      const pat = resolveSqlLiteralValue(expr.pattern, params);
      if (typeof pat !== "string") {
        return false;
      }
      const matched = matchLike(val, pat);
      return expr.negated ? !matched : matched;
    }
  }
}

export function evaluateLiveSql<T = Record<string, any>>(
  queryOrAst: string | ParameterizedLiveSql | LiveSqlAst,
  sources: Record<string, ReadonlyArray<Record<string, any>>>,
  params: ReadonlyArray<SqlParamValue> = [],
): T[] {
  let ast: LiveSqlAst;
  let effectiveParams = params;
  if (typeof queryOrAst === "string") {
    ast = parseLiveSql(queryOrAst);
  } else if ("toBoundSql" in queryOrAst) {
    ast = parseLiveSql(queryOrAst.sql);
    effectiveParams = queryOrAst.params;
  } else {
    ast = queryOrAst;
  }

  const primaryName = ast.source.name;
  const primaryAlias = ast.source.alias;
  const baseRows = sources[primaryName] ?? [];

  let combined: RowSegment[][] = baseRows.map((row) => [
    { tableName: primaryName, alias: primaryAlias, row },
  ]);

  for (const join of ast.joins) {
    const rightRows = sources[join.table] ?? [];
    const next: RowSegment[][] = [];
    for (const segs of combined) {
      let matched = false;
      for (const rrow of rightRows) {
        const candidate: RowSegment[] = [
          ...segs,
          { tableName: join.table, alias: join.alias, row: rrow },
        ];
        const lv = getColFromSegments(candidate, join.left);
        const rv = getColFromSegments(candidate, join.right);
        if (compareRuntimeValues(lv, rv) === 0) {
          matched = true;
          next.push(candidate);
        }
      }
      if (!matched && join.kind === "left") {
        next.push([...segs, { tableName: join.table, alias: join.alias, row: {} }]);
      }
    }
    combined = next;
  }

  if (ast.where) {
    combined = combined.filter((segs) => evalSqlExpr(ast.where!, segs, effectiveParams));
  }

  const hasGroupOrAgg =
    (ast.groupBy && ast.groupBy.length > 0) || ast.projection.kind === "items";

  if (hasGroupOrAgg) {
    const groups = new Map<string, RowSegment[][]>();
    const groupCols = ast.groupBy ?? [];
    if (groupCols.length === 0) {
      groups.set("", combined);
    } else {
      for (const segs of combined) {
        const key = groupCols
          .map((c) => {
            const v = getColFromSegments(segs, c);
            return typeof v === "bigint" ? `${v}n` : JSON.stringify(v ?? null);
          })
          .join("\x1f");
        const bucket = groups.get(key);
        if (bucket) bucket.push(segs);
        else groups.set(key, [segs]);
      }
    }

    const outRows: Record<string, any>[] = [];
    for (const bucket of groups.values()) {
      const sample = bucket[0];
      const obj: Record<string, any> = {};
      if (ast.projection.kind === "items") {
        for (const item of ast.projection.items) {
          if (item.kind === "column") {
            const key = item.column.outputAlias ?? item.column.column;
            obj[key] = sample ? (getColFromSegments(sample, item.column) ?? null) : null;
          } else {
            const agg = item.aggregate;
            const key =
              agg.outputAlias ??
              `${agg.func.toLowerCase()}_${agg.column ? agg.column.column : "all"}`;
            if (agg.func === "COUNT") {
              obj[key] = agg.column
                ? bucket.filter((s) => {
                    const v = getColFromSegments(s, agg.column!);
                    return v !== null && v !== undefined;
                  }).length
                : bucket.length;
            } else if (agg.func === "SUM") {
              let sum = 0n;
              let seen = false;
              for (const s of bucket) {
                const v = getColFromSegments(s, agg.column!);
                if (v === null || v === undefined) continue;
                if (typeof v === "bigint") sum += v;
                else if (typeof v === "number" && Number.isInteger(v)) sum += BigInt(v);
                else throw new Error(`SUM(${agg.column!.column}) encountered non-integer value`);
                seen = true;
              }
              obj[key] = !seen
                ? null
                : sum >= BigInt(Number.MIN_SAFE_INTEGER) && sum <= BigInt(Number.MAX_SAFE_INTEGER)
                  ? Number(sum)
                  : sum.toString();
            } else {
              let best: any = null;
              for (const s of bucket) {
                const v = getColFromSegments(s, agg.column!);
                if (v === null || v === undefined) continue;
                if (best === null) {
                  best = v;
                } else {
                  const cmp = compareRuntimeValues(v, best);
                  if ((agg.func === "MIN" && cmp === -1) || (agg.func === "MAX" && cmp === 1)) {
                    best = v;
                  }
                }
              }
              obj[key] = best;
            }
          }
        }
      } else if (ast.projection.kind === "columns") {
        for (const col of ast.projection.columns) {
          const key = col.outputAlias ?? col.column;
          obj[key] = sample ? (getColFromSegments(sample, col) ?? null) : null;
        }
      } else if (ast.projection.kind === "all" && sample) {
        for (const seg of sample) {
          Object.assign(obj, seg.row);
        }
      } else if (ast.projection.kind === "tableAll" && sample) {
        const qualifier = ast.projection.tableOrAlias;
        const seg = sample.find((s) => s.tableName === qualifier || s.alias === qualifier);
        if (seg) Object.assign(obj, seg.row);
      }
      outRows.push(obj);
    }

    if (ast.orderBy.length > 0) {
      outRows.sort((a, b) => {
        for (const ord of ast.orderBy) {
          const va = a[ord.column.column];
          const vb = b[ord.column.column];
          const aNull = va === null || va === undefined;
          const bNull = vb === null || vb === undefined;
          const cmp = aNull && bNull ? 0 : aNull ? 1 : bNull ? -1 : (compareRuntimeValues(va, vb) ?? 0);
          if (cmp !== 0) return ord.descending ? -cmp : cmp;
        }
        return 0;
      });
    }
    const start = ast.offset ?? 0;
    const end = ast.limit !== undefined ? start + ast.limit : undefined;
    return outRows.slice(start, end) as T[];
  }

  if (ast.orderBy.length > 0) {
    combined.sort((a, b) => {
      for (const ord of ast.orderBy) {
        const va = getColFromSegments(a, ord.column);
        const vb = getColFromSegments(b, ord.column);
        const aNull = va === null || va === undefined;
        const bNull = vb === null || vb === undefined;
        let cmp = 0;
        if (aNull && bNull) {
          cmp = 0;
        } else if (aNull) {
          cmp = 1;
        } else if (bNull) {
          cmp = -1;
        } else {
          cmp = compareRuntimeValues(va, vb) ?? 0;
        }
        if (cmp !== 0) {
          return ord.descending ? -cmp : cmp;
        }
      }
      return 0;
    });
  }

  const start = ast.offset ?? 0;
  const end = ast.limit !== undefined ? start + ast.limit : undefined;
  const sliced = combined.slice(start, end);

  return sliced.map((segs) => {
    if (ast.projection.kind === "all") {
      const merged: Record<string, any> = {};
      for (const seg of segs) {
        Object.assign(merged, seg.row);
      }
      return merged as T;
    }
    if (ast.projection.kind === "tableAll") {
      const qualifier = ast.projection.tableOrAlias;
      const seg = segs.find((s) => s.tableName === qualifier || s.alias === qualifier);
      if (!seg) {
        throw new Error(`Unknown table or alias '${qualifier}' in SELECT ${qualifier}.*`);
      }
      return { ...seg.row } as T;
    }
    const obj: Record<string, any> = {};
    if (ast.projection.kind === "columns") {
      for (const col of ast.projection.columns) {
        const key = col.outputAlias ?? col.column;
        obj[key] = getColFromSegments(segs, col) ?? null;
      }
    }
    return obj as T;
  });
}

function toCamelCaseField(name: string): string {
  return name.charAt(0).toLowerCase() + name.slice(1);
}

function collectExprCols(expr: SqlExpr, out: SqlColumnRef[]): void {
  switch (expr.kind) {
    case "and":
    case "or":
      collectExprCols(expr.left, out);
      collectExprCols(expr.right, out);
      return;
    case "not":
      collectExprCols(expr.child, out);
      return;
    case "comparison":
    case "between":
    case "inList":
    case "isNull":
    case "like":
      out.push(expr.column);
  }
}

export interface SqlGraphqlFallbackQuery {
  table: string;
  gqlField: string;
  graphql: string;
}

export function buildLiveSqlGraphqlFallback(
  ast: LiveSqlAst,
  abi?: LiveSqlAbiLike,
): SqlGraphqlFallbackQuery[] | null {
  if (ast.source.kind !== "table") {
    return null;
  }

  const tables = [
    { name: ast.source.name, alias: ast.source.alias },
    ...ast.joins.map((j) => ({ name: j.table, alias: j.alias })),
  ];

  const neededByTable = new Map<string, Set<string>>();
  for (const t of tables) {
    const schemaFields = abi?.tables.find((tbl) => tbl.name === t.name)?.fields;
    if (schemaFields && schemaFields.length > 0) {
      neededByTable.set(
        t.name,
        new Set(schemaFields.map((f) => f.name)),
      );
    } else {
      neededByTable.set(t.name, new Set());
    }
  }

  // If no ABI field schema exists and query uses `*` or `alias.*`, we cannot know fields
  const hasWildcardWithoutAbi = tables.some((t) => {
    const set = neededByTable.get(t.name)!;
    if (set.size > 0) return false;
    if (ast.projection.kind === "all") return true;
    return (
      ast.projection.kind === "tableAll" &&
      (ast.projection.tableOrAlias === t.name || ast.projection.tableOrAlias === t.alias)
    );
  });
  if (hasWildcardWithoutAbi) {
    return null;
  }

  const refs: SqlColumnRef[] = [];
  if (ast.projection.kind === "columns") {
    refs.push(...ast.projection.columns);
  }
  for (const j of ast.joins) {
    refs.push(j.left, j.right);
  }
  if (ast.where) {
    collectExprCols(ast.where, refs);
  }
  for (const o of ast.orderBy) {
    refs.push(o.column);
  }

  for (const ref of refs) {
    if (ref.tableOrAlias) {
      const target = tables.find(
        (t) => t.name === ref.tableOrAlias || t.alias === ref.tableOrAlias,
      );
      if (target) {
        neededByTable.get(target.name)!.add(ref.column);
      }
    } else if (tables.length === 1) {
      neededByTable.get(tables[0].name)!.add(ref.column);
    } else {
      // Unqualified column across multiple tables without ABI: request on all tables
      for (const t of tables) {
        neededByTable.get(t.name)!.add(ref.column);
      }
    }
  }

  const queries: SqlGraphqlFallbackQuery[] = [];
  for (const t of tables) {
    const cols = Array.from(neededByTable.get(t.name) ?? []);
    if (cols.length === 0) {
      return null;
    }
    const gqlField = toCamelCaseField(t.name);
    queries.push({
      table: t.name,
      gqlField,
      graphql: `{ ${gqlField} { ${cols.join(" ")} } }`,
    });
  }
  return queries;
}

export function normalizeSqlInput(
  sqlInput: string | ParameterizedLiveSql,
  params?: ReadonlyArray<SqlParamValue>,
): { boundSql: string; ast: LiveSqlAst } {
  if (typeof sqlInput === "string") {
    const boundSql = params && params.length > 0 ? bindSqlParams(sqlInput, params) : sqlInput;
    const ast = parseLiveSql(boundSql);
    return { boundSql, ast };
  }
  const boundSql = sqlInput.toBoundSql();
  const ast = parseLiveSql(boundSql);
  return { boundSql, ast };
}

function buildSqlStreamParams(
  service: string,
  sqlInput: string | ParameterizedLiveSql,
  options?: MuabaseStreamOptions & { params?: ReadonlyArray<SqlParamValue> },
): string {
  const { boundSql, ast } = normalizeSqlInput(sqlInput, options?.params);
  const queryParams = new URLSearchParams({
    service,
    table: ast.source.name,
  });
  const tables = referencedSqlTables(ast);
  if (tables.length > 1) {
    queryParams.set("tables", tables.join(","));
  }
  queryParams.set("sql", boundSql);
  if (options?.prefix) {
    queryParams.set("prefix", options.prefix);
  }
  if (options?.lastEventId !== undefined && options?.lastEventId !== null) {
    queryParams.set("lastEventId", String(options.lastEventId));
  }
  if (options?.includeProof) {
    queryParams.set("includeProof", "true");
  }
  return queryParams.toString();
}

export function buildSqlSseUrl(
  endpoint: string,
  service: string,
  sqlQuery: string | ParameterizedLiveSql,
  options?: MuabaseStreamOptions & { params?: ReadonlyArray<SqlParamValue> },
): string {
  const base = endpoint.replace(/\/+$/, "");
  return `${base}/events/sse?${buildSqlStreamParams(service, sqlQuery, options)}`;
}

export function buildSqlWsUrl(
  endpoint: string,
  service: string,
  sqlQuery: string | ParameterizedLiveSql,
  options?: MuabaseStreamOptions & { params?: ReadonlyArray<SqlParamValue> },
): string {
  const base = endpoint.replace(/\/+$/, "").replace(/^http(s?):\/\//i, "ws$1://");
  return `${base}/events?${buildSqlStreamParams(service, sqlQuery, options)}`;
}

export interface LiveSqlDelta<T = Record<string, any>> {
  rows: T[];
  added: T[];
  updated: T[];
  removed: T[];
  seqId?: number;
  blockNum?: number;
  stateRootHex?: string;
}

function canonicalRowString(row: unknown): string {
  if (typeof row === "bigint") {
    return JSON.stringify(row.toString());
  }
  if (row === null || typeof row !== "object") {
    return JSON.stringify(row);
  }
  if (Array.isArray(row)) {
    return `[${row.map(canonicalRowString).join(",")}]`;
  }
  const keys = Object.keys(row as Record<string, unknown>).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalRowString((row as Record<string, unknown>)[k])}`)
    .join(",")}}`;
}

export class LiveSqlSubscriptionCache<T = Record<string, any>> {
  private readonly keyField?: string;
  private rowsByKey = new Map<string, { row: T; serialized: string }>();

  constructor(options: { keyField?: string } = {}) {
    this.keyField = options.keyField;
  }

  private rowKey(row: T, index: number): string {
    const rec = row as Record<string, unknown>;
    if (this.keyField && rec && rec[this.keyField] !== undefined && rec[this.keyField] !== null) {
      return `${this.keyField}:${String(rec[this.keyField])}`;
    }
    if (rec && rec.id !== undefined && rec.id !== null) {
      return `id:${String(rec.id)}`;
    }
    if (rec && rec.slug !== undefined && rec.slug !== null) {
      return `slug:${String(rec.slug)}`;
    }
    return `row:${index}:${canonicalRowString(row)}`;
  }

  public snapshot(): T[] {
    return Array.from(this.rowsByKey.values(), (entry) => entry.row);
  }

  public applySnapshot(
    nextRows: ReadonlyArray<T>,
    meta?: { seqId?: number; blockNum?: number; stateRootHex?: string },
  ): LiveSqlDelta<T> {
    const nextMap = new Map<string, { row: T; serialized: string }>();
    const added: T[] = [];
    const updated: T[] = [];
    const removed: T[] = [];

    for (let i = 0; i < nextRows.length; i++) {
      const row = nextRows[i];
      const key = this.rowKey(row, i);
      const serialized = canonicalRowString(row);
      const prev = this.rowsByKey.get(key);
      if (!prev) {
        added.push(row);
      } else if (prev.serialized !== serialized) {
        updated.push(row);
      }
      nextMap.set(key, { row, serialized });
    }

    for (const [key, prev] of this.rowsByKey.entries()) {
      if (!nextMap.has(key)) {
        removed.push(prev.row);
      }
    }

    this.rowsByKey = nextMap;
    return {
      rows: [...nextRows],
      added,
      updated,
      removed,
      seqId: meta?.seqId,
      blockNum: meta?.blockNum,
      stateRootHex: meta?.stateRootHex,
    };
  }
}
