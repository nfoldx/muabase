import "./_loader.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const {
  LIVE_SQL_VERSION,
  LiveSqlSubscriptionCache,
  and,
  assertSqlVisibility,
  between,
  bindSqlParams,
  buildSqlSseUrl,
  buildSqlWsUrl,
  createMuabaseClient,
  eq,
  evaluateLiveSql,
  gt,
  gte,
  inList,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  neq,
  not,
  notInList,
  or,
  parseLiveSql,
  selectFrom,
  selectView,
  sql,
} = await import("../dist/core.js");

const SAMPLE_ABI = {
  service: "lease",
  tables: [
    {
      name: "AssetPoolTable",
      visibility: "public",
      fields: [{ name: "token_id" }, { name: "title" }, { name: "tangible_ratio_bps" }],
    },
    {
      name: "LeaseTable",
      visibility: "public",
      fields: [
        { name: "id" },
        { name: "token_id" },
        { name: "lessee" },
        { name: "rent_cents" },
        { name: "status" },
        { name: "slug" },
        { name: "dispute_hash" },
      ],
    },
    {
      name: "PrivateSettlementTable",
      visibility: "private",
      fields: [{ name: "id" }, { name: "owner" }, { name: "payout_cents" }],
    },
  ],
  views: [
    {
      name: "mySettlements",
      params: [{ name: "min_cents" }],
      returnsRow: "PrivateSettlementTable",
    },
  ],
};

test("GIVEN muabase.live_sql.v1 parser, tagged template, and typed builder WHEN building queries THEN exact-integer evaluation, INNER JOIN, BigInt precision, and security gates hold", () => {
  const ast = parseLiveSql(
    "SELECT l.id AS lease_id, p.title, l.rent_cents " +
      "FROM LeaseTable l INNER JOIN AssetPoolTable p ON l.token_id = p.token_id " +
      "WHERE l.status IN ('ACTIVE', 'GRACE') AND l.rent_cents BETWEEN 15000 AND 50000 " +
      "AND l.slug LIKE 'rental/%' AND l.dispute_hash IS NULL " +
      "ORDER BY l.rent_cents DESC LIMIT 2 OFFSET 0",
  );
  assert.equal(ast.version, LIVE_SQL_VERSION);
  assertSqlVisibility(ast, SAMPLE_ABI);

  const sources = {
    LeaseTable: [
      {
        id: 1,
        token_id: 1042,
        lessee: "alice",
        rent_cents: 18000,
        status: "ACTIVE",
        slug: "rental/1",
        dispute_hash: null,
      },
      {
        id: 2,
        token_id: 1088,
        lessee: "bob",
        rent_cents: 26000,
        status: "GRACE",
        slug: "rental/2",
        dispute_hash: null,
      },
      {
        id: 3,
        token_id: 1042,
        lessee: "carol",
        rent_cents: 30000,
        status: "DISPUTED",
        slug: "rental/3",
        dispute_hash: "0xaa",
      },
    ],
    AssetPoolTable: [
      { token_id: 1042, title: "Cinema Camera", tangible_ratio_bps: 10000 },
      { token_id: 1088, title: "Solar Array", tangible_ratio_bps: 10000 },
    ],
  };

  const joinedRows = evaluateLiveSql(ast, sources);
  assert.deepEqual(joinedRows, [
    { lease_id: 2, title: "Solar Array", rent_cents: 26000 },
    { lease_id: 1, title: "Cinema Camera", rent_cents: 18000 },
  ]);

  // Tagged template sql`...` binds strings safely and enforces exact integer params
  const tagged = sql`SELECT id, rent_cents FROM LeaseTable WHERE lessee = ${"O'Connor"} AND rent_cents >= ${18000}`;
  assert.equal(
    tagged.toBoundSql(),
    "SELECT id, rent_cents FROM LeaseTable WHERE lessee = 'O''Connor' AND rent_cents >= 18000",
  );
  assert.throws(
    () => sql`SELECT * FROM LeaseTable WHERE rent_cents = ${18.5}`,
    /Floating-point/,
  );

  // Typed builder with nested predicates & BigInt precision beyond 2^53 - 1
  const builderQuery = selectFrom("LeaseTable", "l")
    .select("l.id", "l.rent_cents")
    .where(
      and(
        or(eq("l.status", "ACTIVE"), eq("l.status", "GRACE")),
        not(neq("l.lessee", "alice")),
        gte("l.rent_cents", 10000),
        lte("l.rent_cents", 20000),
        gt("l.id", 0),
        lt("l.id", 99),
        inList("l.token_id", [1042, 1088]),
        notInList("l.status", ["CANCELLED"]),
        between("l.rent_cents", 10000, 20000),
        isNull("l.dispute_hash"),
        not(isNotNull("l.dispute_hash")),
        like("l.slug", "rental/%"),
      ),
    )
    .orderBy("l.id", "ASC")
    .limit(5)
    .offset(0)
    .build();

  assert.deepEqual(evaluateLiveSql(builderQuery, sources), [{ id: 1, rent_cents: 18000 }]);

  // Exact 64-bit integer comparison via BigInt
  const bigRows = evaluateLiveSql(
    "SELECT id, amount FROM Ledger WHERE amount > $1",
    {
      Ledger: [
        { id: 1, amount: 9007199254740992n },
        { id: 2, amount: 9007199254740993n },
      ],
    },
    [9007199254740992n],
  );
  assert.deepEqual(bigRows, [{ id: 2, amount: 9007199254740993n }]);

  // View builder
  const viewSql = selectView("mySettlements", [1000])
    .select("id", "payout_cents")
    .where(gte("payout_cents", 1500))
    .toSql();
  assert.equal(
    viewSql,
    "SELECT id, payout_cents FROM mySettlements(1000) WHERE payout_cents >= 1500",
  );
});

test("GIVEN unsafe SQL, float literals, or private tables WHEN validated THEN rejects immediately with zero SQL RLS", async () => {
  for (const bad of [
    "",
    "INSERT INTO LeaseTable VALUES (1)",
    "UPDATE LeaseTable SET status = 'CLOSED'",
    "DELETE FROM LeaseTable",
    "DROP TABLE LeaseTable",
    "CREATE POLICY p ON LeaseTable USING (true)",
    "SELECT * FROM LeaseTable; DROP TABLE LeaseTable;",
    "SELECT * FROM LeaseTable WHERE rent_cents = 12.5",
    "SELECT * FROM LeaseTable CROSS JOIN AssetPoolTable",
    "SELECT * FROM LeaseTable FULL JOIN AssetPoolTable ON LeaseTable.token_id = AssetPoolTable.token_id",
    "SELECT AVG(rent_cents) FROM LeaseTable",
  ]) {
    assert.throws(() => parseLiveSql(bad));
  }

  // Bounded LEFT JOIN preserves unmatched rows and still blocks private tables with 403
  assert.throws(
    () =>
      assertSqlVisibility(
        parseLiveSql(
          "SELECT l.id FROM LeaseTable l LEFT JOIN PrivateSettlementTable s ON l.id = s.id",
        ),
        SAMPLE_ABI,
      ),
    /403 Forbidden/,
  );

  const leftJoined = evaluateLiveSql(
    "SELECT p.token_id, l.lessee FROM AssetPoolTable p LEFT JOIN LeaseTable l ON p.token_id = l.token_id ORDER BY p.token_id ASC",
    {
      AssetPoolTable: [
        { token_id: 1042, title: "Camera Kit" },
        { token_id: 1099, title: "Idle Tractor" },
      ],
      LeaseTable: [{ id: 1, token_id: 1042, lessee: "alice", rent_cents: 18000, status: "ACTIVE" }],
    },
  );
  assert.equal(leftJoined.length, 2);
  assert.equal(leftJoined[0].lessee, "alice");
  assert.equal(leftJoined[1].token_id, 1099);
  assert.equal(leftJoined[1].lessee, null);

  // GROUP BY + exact-integer COUNT / SUM / MAX
  const grouped = evaluateLiveSql(
    "SELECT status, COUNT(*) AS cnt, SUM(rent_cents) AS total_rent, MAX(rent_cents) AS peak_rent FROM LeaseTable GROUP BY status ORDER BY total_rent DESC",
    {
      LeaseTable: [
        { id: 1, rent_cents: 18000, status: "ACTIVE" },
        { id: 2, rent_cents: 12000, status: "ACTIVE" },
        { id: 3, rent_cents: 25000, status: "GRACE" },
      ],
    },
  );
  assert.equal(grouped.length, 2);
  assert.equal(grouped[0].status, "ACTIVE");
  assert.equal(grouped[0].cnt, 2);
  assert.equal(grouped[0].total_rent, 30000);
  assert.equal(grouped[0].peak_rent, 18000);

  // Single-source-of-truth parity against spec/golden-vectors.json
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const { CONSEQUENTIAL_CANONICAL_SERVICES } = await import("../dist/core.js");
  const golden = JSON.parse(readFileSync(resolve("../../spec/golden-vectors.json"), "utf8"));
  assert.deepEqual([...CONSEQUENTIAL_CANONICAL_SERVICES], golden.consequentialServices);
  for (const badSql of golden.liveSqlVectors.rejected) {
    assert.throws(() => parseLiveSql(badSql), `Expected golden rejected SQL to fail: ${badSql}`);
  }
  for (const goodSql of golden.liveSqlVectors.allowed) {
    assert.ok(parseLiveSql(goodSql), `Expected golden allowed SQL to parse: ${goodSql}`);
  }

  assert.throws(() => bindSqlParams("SELECT * FROM LeaseTable WHERE id = $1", [1.25]), /Floating-point/);

  assert.throws(
    () => assertSqlVisibility(parseLiveSql("SELECT * FROM PrivateSettlementTable"), SAMPLE_ABI),
    /403 Forbidden.*zero SQL RLS/,
  );
  assert.throws(
    () =>
      assertSqlVisibility(
        parseLiveSql(
          "SELECT l.id FROM LeaseTable l INNER JOIN PrivateSettlementTable s ON l.id = s.id",
        ),
        SAMPLE_ABI,
      ),
    /403 Forbidden/,
  );
});

test("GIVEN LiveSqlSubscriptionCache and SSE/WS builders WHEN snapshots arrive THEN deltas and URLs compute cleanly", () => {
  const cache = new LiveSqlSubscriptionCache({ keyField: "id" });
  const d1 = cache.applySnapshot(
    [
      { id: 1, rent_cents: 18000n },
      { id: 2, rent_cents: 22000n },
    ],
    { seqId: 1, blockNum: 10, stateRootHex: "a".repeat(64) },
  );
  assert.equal(d1.added.length, 2);
  assert.equal(d1.updated.length, 0);
  assert.equal(d1.removed.length, 0);

  const d2 = cache.applySnapshot(
    [
      { id: 1, rent_cents: 19500n },
      { id: 3, rent_cents: 30000n },
    ],
    { seqId: 2, blockNum: 11 },
  );
  assert.deepEqual(d2.added, [{ id: 3, rent_cents: 30000n }]);
  assert.deepEqual(d2.updated, [{ id: 1, rent_cents: 19500n }]);
  assert.deepEqual(d2.removed, [{ id: 2, rent_cents: 22000n }]);

  const sseUrl = buildSqlSseUrl(
    "https://node.muabase.org",
    "lease",
    "SELECT l.id FROM LeaseTable l INNER JOIN AssetPoolTable p ON l.token_id = p.token_id",
    { lastEventId: 4, includeProof: true },
  );
  assert.match(sseUrl, /^https:\/\/node\.muabase\.org\/events\/sse\?/);
  const sseParams = new URL(sseUrl).searchParams;
  assert.equal(sseParams.get("service"), "lease");
  assert.equal(sseParams.get("table"), "LeaseTable");
  assert.equal(sseParams.get("tables"), "LeaseTable,AssetPoolTable");
  assert.equal(sseParams.get("lastEventId"), "4");
  assert.equal(sseParams.get("includeProof"), "true");

  const wsUrl = buildSqlWsUrl("http://localhost:8080", "lease", "SELECT * FROM mySettlements(1000)");
  assert.match(wsUrl, /^ws:\/\/localhost:8080\/events\?/);
  assert.equal(new URL(wsUrl).searchParams.get("table"), "mySettlements");
});

test("GIVEN MuabaseClient.querySql WHEN hitting native /sql, /view/<name>, and 404 GraphQL fallback THEN resolves and filters accurately", async () => {
  const requests = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (url, init) => {
    const u = String(url);
    const body = JSON.parse(String(init?.body ?? "{}"));
    requests.push({ url: u, headers: init?.headers ?? {}, body });

    if (u.endsWith("/api/lease/sql") && body.sql.includes("NATIVE_OK")) {
      return new Response(
        JSON.stringify({ rows: [{ id: 10, status: "NATIVE_OK", rent_cents: 20000 }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (u.endsWith("/api/lease/view/mySettlements")) {
      return new Response(
        JSON.stringify([
          { id: 1, owner: "alice", payout_cents: 1100 },
          { id: 2, owner: "alice", payout_cents: 3500 },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (u.endsWith("/api/lease/sql")) {
      return new Response("Not Found", { status: 404 });
    }
    if (u.endsWith("/api/lease/graphql")) {
      return new Response(
        JSON.stringify({
          data: {
            leaseTable: [
              { id: 1, lessee: "alice", rent_cents: 18000 },
              { id: 2, lessee: "bob", rent_cents: 25000 },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response("Unexpected route", { status: 500 });
  };

  try {
    const client = createMuabaseClient({
      endpoint: "http://localhost:8080",
      account: "alice",
    });

    // 1. Native /sql path
    const nativeRows = await client.querySql(
      "lease",
      "SELECT id, rent_cents FROM LeaseTable WHERE status = 'NATIVE_OK'",
    );
    assert.deepEqual(nativeRows, [{ id: 10, status: "NATIVE_OK", rent_cents: 20000 }]);

    // 2. Caller-scoped #[view] path + client WHERE/ORDER/SELECT filtering
    const viewRows = await client.querySql(
      "lease",
      "SELECT id, payout_cents FROM mySettlements(1000) WHERE payout_cents >= 2000",
      { abi: SAMPLE_ABI },
    );
    assert.deepEqual(viewRows, [{ id: 2, payout_cents: 3500 }]);
    const viewReq = requests.find((r) => r.url.endsWith("/api/lease/view/mySettlements"));
    assert.equal(viewReq.headers["X-Psibase-Account"], "alice");
    assert.deepEqual(viewReq.body, { min_cents: 1000 });

    // 3. Automatic GraphQL fallback on 404 when columns are selected
    const fallbackRows = await client.querySql(
      "lease",
      sql`SELECT id, rent_cents FROM LeaseTable WHERE lessee = ${"alice"} AND rent_cents >= ${10000}`,
    );
    assert.deepEqual(fallbackRows, [{ id: 1, rent_cents: 18000 }]);

    // 4. Reject private table when ABI provided
    await assert.rejects(
      () => client.querySql("lease", "SELECT * FROM PrivateSettlementTable", { abi: SAMPLE_ABI }),
      /403 Forbidden/,
    );

    // 5. subscribeSql computes deltas across refresh() calls and closes cleanly
    let activeRows = [
      { id: 1, rent_cents: 18000 },
      { id: 2, rent_cents: 22000 },
    ];
    const deltas = [];
    const sub = client.subscribeSql(
      "lease",
      "SELECT id, rent_cents FROM LeaseTable ORDER BY id ASC",
      (d) => deltas.push(d),
      {
        pollIntervalMs: 0,
        keyField: "id",
        tableData: {
          get LeaseTable() {
            return activeRows;
          },
        },
      },
    );
    await new Promise((r) => setTimeout(r, 15));
    activeRows = [
      { id: 1, rent_cents: 19000 },
      { id: 3, rent_cents: 30000 },
    ];
    await sub.refresh();
    sub.close();

    assert.equal(deltas.length, 2);
    assert.equal(deltas[0].added.length, 2);
    assert.deepEqual(deltas[1].added, [{ id: 3, rent_cents: 30000 }]);
    assert.deepEqual(deltas[1].updated, [{ id: 1, rent_cents: 19000 }]);
    assert.deepEqual(deltas[1].removed, [{ id: 2, rent_cents: 22000 }]);
    assert.equal(sub.cache.snapshot().length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
