import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TOOLS } from "./muabase-mcp/src/schemas.mjs";
import { createMuabaseMcpServer } from "./muabase-mcp/src/server.mjs";
import { MUABASE_SERVICES, CANONICAL_TERMINOLOGY } from "./lib/catalog.mjs";
import { resolveActionUrl, resolveGraphqlUrl } from "./lib/invariants.mjs";
import { verifyMcpServer } from "./lib/agent-targets.mjs";

test("GIVEN Muabase MCP server WHEN initialized and listing tools/resources/prompts THEN exposes full canonical surface", async () => {
  const server = createMuabaseMcpServer({ endpoint: "http://localhost:8080" });

  const init = await server.handleMessage({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-03-26", clientInfo: { name: "test", version: "1.0" } },
  });
  assert.equal(init.result.protocolVersion, "2025-03-26");
  assert.equal(init.result.serverInfo.name, "muabase-mcp");

  const tools = await server.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  const names = tools.result.tools.map((t) => t.name);
  assert.equal(names.length, 17);
  assert.ok(names.includes("muabase_list_services"));
  assert.ok(names.includes("muabase_query_graphql"));
  assert.ok(names.includes("muabase_query_sql"));
  assert.ok(names.includes("muabase_call_action"));
  assert.ok(names.includes("muabase_compute_split"));
  assert.ok(names.includes("muabase_preview_intent"));
  assert.ok(names.includes("muabase_check_solvency"));
  assert.ok(names.includes("muabase_verify_merkle_proof"));
  assert.ok(names.includes("muabase_cloud_manage"));
  assert.ok(names.includes("muabase_cloud_verify_anchor"));

  const resources = await server.handleMessage({ jsonrpc: "2.0", id: 3, method: "resources/list" });
  assert.ok(resources.result.resources.some((r) => r.uri === "muabase://llms.txt"));
  assert.ok(resources.result.resources.some((r) => r.uri === "muabase://services"));

  const llms = await server.handleMessage({
    jsonrpc: "2.0",
    id: 4,
    method: "resources/read",
    params: { uri: "muabase://llms.txt" },
  });
  assert.ok(llms.result.contents[0].text.includes("Muabase"));

  const prompts = await server.handleMessage({ jsonrpc: "2.0", id: 5, method: "prompts/list" });
  assert.equal(prompts.result.prompts.length, 2);
});

test("GIVEN Muabase MCP tools WHEN computing splits, previewing intents, checking solvency, hashing evidence, translating terms, and validating invariants THEN math and guards are exact", async () => {
  const server = createMuabaseMcpServer();

  const servicesRes = await server.callTool("muabase_list_services", {});
  const servicesJson = JSON.parse(servicesRes.content[0].text);
  assert.equal(servicesJson.totalCanonicalServices, 15);
  assert.equal(MUABASE_SERVICES.length, 15);
  assert.equal(CANONICAL_TERMINOLOGY.length, 30);

  const commercial = await server.callTool("muabase_compute_split", {
    mode: "COMMERCIAL_93_4_3",
    amountMinorUnits: 18000,
  });
  const cJson = JSON.parse(commercial.content[0].text);
  assert.equal(cJson.ownerAmountCents, 16740);
  assert.equal(cJson.riskPoolReserveCents, 720);
  assert.equal(cJson.platformFeeCents, 540);
  assert.equal(cJson.sumCheck, true);

  const governedBad = await server.callTool("muabase_compute_split", {
    mode: "COMMERCIAL_GOVERNED",
    amountMinorUnits: 10000,
    saasFeeBps: 501,
  });
  assert.equal(governedBad.isError, true);
  assert.match(governedBad.content[0].text, /Commercial Fee Ceiling Violation/);

  const previewRes = await server.callTool("muabase_preview_intent", {
    service: "payrails",
    action: "createZakatRemittanceSplit",
    custodyMode: "WADIAH_TRUST",
    reversibility: "REVERSIBLE",
    params: {
      attestation_id: "1",
      corridor_jurisdiction: "TR",
      mode: "ZAKAT_TAMLIK_100",
      protocol_fee_deduction: "0",
      recipient_commitment_hash: "0x" + "1".repeat(64),
      sadaqah_tip_amount: "0",
      settlement_track: "CUSTODIAL_ATOMIC",
      zakat_principal_amount: "100000",
    },
    flows: [{ from: "donor", to: "custody-tr", amount: 100000, compartment: "ZAKAT_TRUST" }],
  });
  const pJson = JSON.parse(previewRes.content[0].text);
  assert.equal(pJson.version, "muabase.intent.v1");
  assert.equal(pJson.intentHash, "0x05a09ce5f0e59802d6833604e437571044af53bfd50604df7156c29b386d7f3e");

  const solvencyFrozen = await server.callTool("muabase_check_solvency", {
    totalLiabilities: 100000,
    verifiedReserve: 95000,
    attestedAtSec: 1000,
    maxAgeSec: 86400,
    nowSec: 2000,
    purifyFloatAmount: 500,
    charitySinkAccount: "charity",
  });
  const sJson = JSON.parse(solvencyFrozen.content[0].text);
  assert.equal(sJson.status, "FROZEN_SHORTFALL");
  assert.equal(sJson.inflowsAllowed, false);
  assert.equal(sJson.depositorWithdrawalsAllowed, true);
  assert.equal(sJson.purification.purifiedToCharityAmount, 500);

  const zakatBad = await server.callTool("muabase_compute_split", {
    mode: "ZAKAT_TAMLIK_100",
    amountMinorUnits: 100000,
    protocolFeeDeduction: 100,
  });
  assert.equal(zakatBad.isError, true);
  assert.match(zakatBad.content[0].text, /Tamlik Violation/);

  const hashRes = await server.callTool("muabase_hash_evidence", {
    input: "receipt-123",
    salt: "salt-xyz",
  });
  const hJson = JSON.parse(hashRes.content[0].text);
  assert.match(hJson.digest, /^0x[0-9a-f]{64}$/);

  const badPool = await server.callTool("muabase_call_action", {
    service: "tokens",
    action: "configureAssetPool",
    payload: { config: { tokenId: 1042, tangibleRatioBps: 4000 } },
    dryRun: true,
  });
  assert.equal(badPool.isError, true);
  assert.match(badPool.content[0].text, /Bay' al-Dayn Violation/);

  const zeroHash = await server.callTool("muabase_validate_action", {
    service: "staged-tx",
    action: "proposeEvidenceAttestation",
    payload: { namespace: "halal-trace", subjectDigest: "0x" + "0".repeat(64), witnessQuorum: 2 },
  });
  const zJson = JSON.parse(zeroHash.content[0].text);
  assert.equal(zJson.valid, false);
  assert.match(zJson.errors[0], /non-zero 32-byte SHA-256/);

  const badTriage = await server.callTool("muabase_validate_action", {
    service: "claims",
    action: "submitTriageCase",
    payload: {
      namespace: "rental-app",
      evidenceDigests: ["0x" + "a".repeat(64)],
      capAmount: { value: 50000 },
      requiredApprovals: 1,
    },
  });
  const tBadJson = JSON.parse(badTriage.content[0].text);
  assert.equal(tBadJson.valid, false);
  assert.match(tBadJson.errors[0], /requiredApprovals/);

  const dupCandidates = await server.callTool("muabase_validate_action", {
    service: "evals",
    action: "createRankingRound",
    payload: {
      namespace: "grants",
      candidateDigests: ["0x" + "a".repeat(64), "0x" + "a".repeat(64)],
    },
  });
  const dJson = JSON.parse(dupCandidates.content[0].text);
  assert.equal(dJson.valid, false);
  assert.match(dJson.errors[0], /duplicate/i);

  const goodPool = await server.callTool("muabase_call_action", {
    service: "tokens",
    action: "configureAssetPool",
    payload: { config: { tokenId: 1042, tangibleRatioBps: 10000 } },
    dryRun: true,
  });
  assert.equal(goodPool.isError, undefined);
  const gJson = JSON.parse(goodPool.content[0].text);
  assert.equal(gJson.dryRun, true);
  assert.equal(gJson.url, "http://localhost:8080/api/tokens/action/configureAssetPool");

  const termRes = await server.callTool("muabase_translate_term", { query: "Ijarah" });
  const tJson = JSON.parse(termRes.content[0].text);
  assert.equal(tJson.matches[0].service, "lease");

  // Subdomain raw-IP guard applies to both GraphQL and action URLs (IPv4 & IPv6)
  assert.throws(() => resolveGraphqlUrl("http://127.0.0.1:8080", "tokens", "subdomain"), /raw IP/);
  assert.throws(() => resolveActionUrl("http://127.0.0.1:8080", "tokens", "credit", "subdomain"), /raw IP/);
  assert.throws(() => resolveActionUrl("http://[::1]:8080", "tokens", "credit", "subdomain"), /raw IP/);
});

test("GIVEN muabase_verify_merkle_proof WHEN bundle is valid, key-mismatched, or root-tampered THEN returns accurate verified/isError status", async () => {
  const server = createMuabaseMcpServer();
  const emptyNonInclusion = {
    version: "veritrie.state_proof.v1",
    db: "service",
    anchor: {
      blockNum: 1,
      blockId: "1".repeat(64),
      producer: "prod1",
      stateRoot: "0".repeat(64),
    },
    valueTag: 0,
    valueHex: "",
    proof: {
      isInclusion: false,
      emptyTree: true,
      singleEntry: false,
      targetKeyHex: "616263",
      steps: [],
    },
  };

  const ok = await server.callTool("muabase_verify_merkle_proof", {
    bundle: emptyNonInclusion,
    expectedKeyHex: "616263",
  });
  assert.equal(ok.isError, undefined);
  const okJson = JSON.parse(ok.content[0].text);
  assert.equal(okJson.verified, true);
  assert.equal(okJson.valid, true);

  const wrongKey = await server.callTool("muabase_verify_merkle_proof", {
    bundle: emptyNonInclusion,
    expectedKeyHex: "deadbeef",
  });
  assert.equal(wrongKey.isError, true);
  const wrongKeyJson = JSON.parse(wrongKey.content[0].text);
  assert.equal(wrongKeyJson.verified, false);
  assert.equal(wrongKeyJson.valid, false);
  assert.match(wrongKeyJson.error, /targetKey/);

  const wrongRoot = await server.callTool("muabase_verify_merkle_proof", {
    bundle: emptyNonInclusion,
    expectedRoot: "f".repeat(64),
  });
  assert.equal(wrongRoot.isError, true);
  const wrongRootJson = JSON.parse(wrongRoot.content[0].text);
  assert.equal(wrongRootJson.verified, false);
  assert.equal(wrongRootJson.valid, false);
});

test("GIVEN muabase_query_sql WHEN invoked with dryRun, unsafe SQL, or mock fetch THEN validates muabase.live_sql.v1 and dispatches cleanly", async () => {
  const dryServer = createMuabaseMcpServer({ endpoint: "http://localhost:8080" });
  const dry = await dryServer.callTool("muabase_query_sql", {
    service: "lease",
    sql: "SELECT id, rent_cents FROM LeaseTable WHERE lessee = $1 AND rent_cents >= $2 LIMIT 5",
    params: ["alice", 15000],
    dryRun: true,
  });
  assert.equal(dry.isError, undefined);
  const dryJson = JSON.parse(dry.content[0].text);
  assert.equal(dryJson.dryRun, true);
  assert.equal(dryJson.version, "muabase.live_sql.v1");
  assert.equal(
    dryJson.boundSql,
    "SELECT id, rent_cents FROM LeaseTable WHERE lessee = 'alice' AND rent_cents >= 15000 LIMIT 5",
  );
  assert.equal(dryJson.sqlUrl, "http://localhost:8080/api/lease/sql");
  assert.match(dryJson.sseUrl, /events\/sse\?service=lease&table=LeaseTable/);
  assert.equal(dryJson.graphqlFallback.length, 1);

  for (const badSql of [
    "CREATE POLICY p ON LeaseTable USING (true)",
    "DROP TABLE LeaseTable",
    "SELECT * FROM LeaseTable WHERE rent_cents = 12.5",
    "SELECT * FROM LeaseTable CROSS JOIN AssetPoolTable",
  ]) {
    const errRes = await dryServer.callTool("muabase_query_sql", { service: "lease", sql: badSql });
    assert.equal(errRes.isError, true, `Expected rejection for: ${badSql}`);
  }

  const mockServer = createMuabaseMcpServer({
    endpoint: "http://localhost:8080",
    account: "alice",
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.endsWith("/api/lease/sql")) {
        return new Response("Not Found", { status: 404, headers: { "Content-Type": "text/plain" } });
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
      if (u.endsWith("/api/lease/view/myLeases")) {
        return new Response(
          JSON.stringify([
            { id: 1, lessee: "alice", rent_cents: 12000 },
            { id: 2, lessee: "alice", rent_cents: 22000 },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    },
  });

  const fb = await mockServer.callTool("muabase_query_sql", {
    service: "lease",
    sql: "SELECT id, rent_cents FROM LeaseTable WHERE lessee = 'alice'",
  });
  assert.equal(fb.isError, undefined);
  const fbJson = JSON.parse(fb.content[0].text);
  assert.equal(fbJson.mode, "graphql-fallback");
  assert.deepEqual(fbJson.rows, [{ id: 1, rent_cents: 18000 }]);

  const viewRes = await mockServer.callTool("muabase_query_sql", {
    service: "lease",
    sql: "SELECT id, rent_cents FROM myLeases() WHERE rent_cents >= 20000",
  });
  assert.equal(viewRes.isError, undefined);
  const viewJson = JSON.parse(viewRes.content[0].text);
  assert.equal(viewJson.mode, "view");
  assert.deepEqual(viewJson.rows, [{ id: 2, rent_cents: 22000 }]);
});

test("GIVEN muabase_cloud_manage and muabase_cloud_verify_anchor WHEN invoked THEN validate Hybrid BFT, intentHash, mock HTTP calls, and Merkle checkpoints", async () => {
  const dryServer = createMuabaseMcpServer({
    cloudEndpoint: "https://cloud.mock.test",
    fetchImpl: async () => {
      throw new Error("Unexpected network fetch during dryRun");
    },
  });

  const provDry = await dryServer.callTool("muabase_cloud_manage", {
    action: "provision",
    projectSlug: "mcp-cloud",
    mode: "anchored",
    hosting: "managed",
    region: "us-east",
    custodyMode: "SHURA_CO_CUSTODY",
    dryRun: true,
  });
  assert.equal(provDry.isError, undefined);
  const provDryJson = JSON.parse(provDry.content[0].text);
  assert.equal(provDryJson.dryRun, true);
  assert.match(provDryJson.intentPreview.intentHash, /^0x[0-9a-f]{64}$/);

  const missingIntent = await dryServer.callTool("muabase_cloud_manage", {
    action: "provision",
    projectSlug: "mcp-cloud",
    mode: "anchored",
    hosting: "managed",
    region: "us-east",
    custodyMode: "SHURA_CO_CUSTODY",
    dryRun: false,
  });
  assert.equal(missingIntent.isError, true);
  assert.match(missingIntent.content[0].text, /Explicit muabase\.intent\.v1 confirmation required/);

  const singleVendorPeers = await dryServer.callTool("muabase_cloud_manage", {
    action: "peers",
    projectSlug: "mcp-cloud",
    validators: [0, 1, 2, 3].map((i) => ({
      account: `cloud-${i}`,
      operatorId: "muabase-cloud",
      provider: "muabase-cloud",
      endpoint: `https://c-${i}.muabase.cloud`,
      role: "managed",
    })),
    dryRun: true,
  });
  assert.equal(singleVendorPeers.isError, true);
  assert.match(singleVendorPeers.content[0].text, /Hybrid (Federated|BFT) Anti-Theater Violation/);

  const badSlugDeploy = await dryServer.callTool("muabase_cloud_manage", {
    action: "deploy",
    projectSlug: "mcp-cloud",
    wasmServices: ["fake-16th-service"],
    dryRun: true,
  });
  assert.equal(badSlugDeploy.isError, true);
  assert.match(badSlugDeploy.content[0].text, /Non-canonical Wasm service slug/);

  const sponsorDry = await dryServer.callTool("muabase_cloud_manage", {
    action: "configure_sponsor",
    projectSlug: "mcp-cloud",
    sponsorPolicy: {
      sponsorAccount: "mcp-sponsor",
      maxSponsoredActionsPerDay: 2500,
      dailyCpuBudgetUs: 9000000,
      allowedServices: ["creds", "auth-delg", "lease"],
    },
    dryRun: true,
  });
  assert.equal(sponsorDry.isError, undefined);
  const sponsorJson = JSON.parse(sponsorDry.content[0].text);
  assert.equal(sponsorJson.sponsorAction.service, "creds");
  assert.equal(sponsorJson.sponsorAction.method, "configureSponsorPolicy");

  const mockServer = createMuabaseMcpServer({
    cloudEndpoint: "https://cloud.mock.test",
    fetchImpl: async (url, init) => {
      assert.equal(String(url), "https://cloud.mock.test/v1/deployments");
      assert.equal(init.method, "POST");
      return new Response(JSON.stringify({ id: "dep-mcp-1", status: "ready" }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  const provLive = await mockServer.callTool("muabase_cloud_manage", {
    action: "provision",
    projectSlug: "mcp-cloud",
    mode: "anchored",
    hosting: "managed",
    region: "us-east",
    custodyMode: "SHURA_CO_CUSTODY",
    intentHash: provDryJson.intentPreview.intentHash,
    dryRun: false,
  });
  assert.equal(provLive.isError, undefined);
  assert.equal(JSON.parse(provLive.content[0].text).data.id, "dep-mcp-1");

  const anchorDry = await dryServer.callTool("muabase_cloud_verify_anchor", {
    targetChain: "bitcoin_op_return",
    dryRun: true,
  });
  assert.equal(anchorDry.isError, undefined);
  const anchorJson = JSON.parse(anchorDry.content[0].text);
  assert.equal(anchorJson.valid, true);
  assert.equal(anchorJson.bitcoinOpReturnBytes, 56);

  const exportDry = await dryServer.callTool("muabase_cloud_manage", {
    action: "export_snapshot",
    projectSlug: "mcp-cloud",
    blockNum: 64,
    dryRun: true,
  });
  assert.equal(exportDry.isError, undefined);
  const exportJson = JSON.parse(exportDry.content[0].text);
  assert.equal(exportJson.verification.valid, true);
  assert.equal(exportJson.exitBundle.blockNum, 64);
});

test("GIVEN Muabase MCP stdio binary WHEN spawned with newline JSON-RPC THEN responds cleanly to initialize and tools/list", async () => {
  const res = await verifyMcpServer({
    endpoint: "http://localhost:8080",
    transport: "gateway",
    protocolVersion: "2024-11-05",
  });
  assert.equal(res.ok, true);
  assert.equal(res.serverInfo.name, "muabase-mcp");
  assert.equal(res.toolCount, 17);
});

test("GIVEN AGENTS.md and the core skill WHEN listing MCP tools THEN every tool in schemas.mjs is named", () => {
  for (const path of ["AGENTS.md", ".agents/skills/muabase/SKILL.md"]) {
    const doc = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    for (const { name } of TOOLS) {
      assert.ok(doc.includes(`\`${name}\``), `${path} must list MCP tool ${name}`);
    }
  }
});
