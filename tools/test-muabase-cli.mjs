import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMuabaseMcpServer } from "./muabase-mcp/src/server.mjs";
import { getAgentConfigPaths, SKILL_NAMES } from "./lib/agent-targets.mjs";
import {
  buildDefaultHybridValidators,
  buildSyntheticAnchoredStateProof,
  verifyPortableExitBundle,
} from "./lib/cloud.mjs";

const CLI = "tools/muabase-cli/bin/muabase.mjs";

function cleanChildEnv() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function runCli(args) {
  return execFileSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: cleanChildEnv(),
  });
}

test("GIVEN muabase CLI WHEN running doctor, services, split, hash, preview, and call --dry-run with --json THEN returns valid structured JSON", () => {
  const doctor = JSON.parse(runCli(["doctor", "--json"]));
  assert.equal(doctor.ok, true);
  assert.equal(doctor.canonicalServices, 15);
  assert.equal(doctor.canonicalTerminologyKeys, 30);
  assert.equal(doctor.mcp.toolCount, 17);

  const services = JSON.parse(runCli(["services", "--json"]));
  assert.equal(services.count, 15);

  const sqlDry = JSON.parse(
    runCli([
      "sql",
      "lease",
      "SELECT id, rent_cents FROM LeaseTable WHERE lessee = $1 AND rent_cents >= $2",
      "--params",
      '["alice",15000]',
      "--dry-run",
      "--json",
    ]),
  );
  assert.equal(sqlDry.dryRun, true);
  assert.equal(sqlDry.version, "muabase.live_sql.v1");
  assert.equal(
    sqlDry.boundSql,
    "SELECT id, rent_cents FROM LeaseTable WHERE lessee = 'alice' AND rent_cents >= 15000",
  );

  const split = JSON.parse(
    runCli(["split", "--mode", "COMMERCIAL_93_4_3", "--amount", "18000", "--json"]),
  );
  assert.equal(split.ownerAmountCents, 16740);
  assert.equal(split.riskPoolReserveCents, 720);
  assert.equal(split.platformFeeCents, 540);

  const governedSplit = JSON.parse(
    runCli(["split", "--mode", "COMMERCIAL_GOVERNED", "--amount", "10000", "--saas-bps", "500", "--json"]),
  );
  assert.equal(governedSplit.platformFeeCents, 500);
  assert.equal(governedSplit.sumCheck, true);
  assert.throws(
    () => runCli(["split", "--mode", "COMMERCIAL_GOVERNED", "--amount", "10000", "--saas-bps", "501", "--json"]),
    /Commercial Fee Ceiling Violation/,
  );

  const previewOut = JSON.parse(
    runCli([
      "preview",
      "payrails",
      "createZakatRemittanceSplit",
      JSON.stringify({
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
      }),
      "--json",
    ]),
  );
  assert.equal(previewOut.version, "muabase.intent.v1");
  assert.equal(
    previewOut.intentHash,
    "0x05a09ce5f0e59802d6833604e437571044af53bfd50604df7156c29b386d7f3e",
  );

  const hashed = JSON.parse(runCli(["hash", "receipt-42", "--salt", "s1", "--json"]));
  assert.match(hashed.digest, /^0x[0-9a-f]{64}$/);
  assert.equal(hashed.salted, true);

  const dryRun = JSON.parse(
    runCli([
      "call",
      "tokens",
      "configureAssetPool",
      JSON.stringify({ config: { tokenId: 1042, tangibleRatioBps: 10000 } }),
      "--dry-run",
      "--json",
    ]),
  );
  assert.equal(dryRun.dryRun, true);
  assert.equal(dryRun.validation.valid, true);
});

test("GIVEN muabase init WHEN scaffolding humanitarian and amanah apps THEN generates files and invariant tests pass", () => {
  for (const tplArg of ["humanitarian", "amanah", "amanah-cooperative"]) {
    const dir = mkdtempSync(join(tmpdir(), `muabase-scaffold-${tplArg}-`));
    try {
      const out = JSON.parse(
        runCli([
          "init",
          dir,
          "--template",
          tplArg,
          "--locale",
          "muamalat",
          "--json",
        ]),
      );
      assert.equal(out.ok, true);
      assert.ok(existsSync(join(dir, ".mcp.json")));
      assert.ok(existsSync(join(dir, "AGENTS.md")));
      assert.ok(existsSync(join(dir, "muabase.json")));
      assert.ok(existsSync(join(dir, "test", "invariants.test.mjs")));

      // Execute the generated project's own invariant test
      execFileSync(process.execPath, ["--test", join(dir, "test", "invariants.test.mjs")], {
        encoding: "utf8",
        env: cleanChildEnv(),
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("GIVEN Muabase CLI and MCP scaffolders WHEN generating all 10 templates THEN files validate, invariant tests pass, and zero stale actions or queries remain", async () => {
  const server = createMuabaseMcpServer({ endpoint: "http://localhost:8080" });
  const retiredTokens = [
    "recordGrossRevenue",
    "distributeCoopYield",
    "allocateYieldStake",
    "claimYieldReward",
    "purchaseDigitalShares",
    "assetPoolTable",
    "leaseTable",
    "rankingRoundTable",
    "revenueRecordTable",
    "@muabase/headless-sdk/recipes",
    "createRentalRecipe",
    "createDiningRecipe",
    "createCoopRecipe",
    "createForecastingRecipe",
    "createHumanitarianRecipe",
  ];

  for (const tpl of [
    "rental",
    "dining",
    "coop",
    "forecasting",
    "humanitarian",
    "waqf",
    "escrow",
    "amanah",
    "saas-starter",
    "blank",
  ]) {
    const mcpRes = await server.callTool("muabase_scaffold_app", {
      appName: `demo-${tpl}`,
      template: tpl,
      locale: "institutional",
    });
    assert.equal(mcpRes.isError, undefined, `MCP scaffold failed for ${tpl}`);
    const parsed = JSON.parse(mcpRes.content[0].text);
    assert.ok(parsed.files[".mcp.json"]);
    assert.ok(parsed.files["AGENTS.md"]);
    const wf = parsed.files["src/workflow.ts"];
    for (const stale of retiredTokens) {
      assert.ok(!wf.includes(stale), `${tpl} workflow.ts must not reference stale '${stale}'`);
    }

    const dir = mkdtempSync(join(tmpdir(), `muabase-all-${tpl}-`));
    try {
      const cliOut = JSON.parse(runCli(["init", dir, "--template", tpl, "--json"]));
      assert.equal(cliOut.ok, true);
      execFileSync(process.execPath, ["--test", join(dir, "test", "invariants.test.mjs")], {
        encoding: "utf8",
        env: cleanChildEnv(),
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const coopRes = await server.callTool("muabase_scaffold_app", {
    appName: "demo-coop",
    template: "coop",
  });
  const coopParsed = JSON.parse(coopRes.content[0].text);
  assert.ok(coopParsed.files["src/workflow.ts"].includes("client.yields.deposit"));
  assert.ok(coopParsed.files["src/workflow.ts"].includes("client.netting.executeBilateralNetting"));

  const diningRes = await server.callTool("muabase_scaffold_app", {
    appName: "demo-dining",
    template: "dining",
  });
  const diningParsed = JSON.parse(diningRes.content[0].text);
  assert.ok(diningParsed.files["src/workflow.ts"].includes("fingerprintArtifact"));
  assert.ok(diningParsed.files["src/workflow.ts"].includes("createRankingRound"));
  assert.ok(diningParsed.files["src/workflow.ts"].includes("createBoundCircle"));

  const rentalRes = await server.callTool("muabase_scaffold_app", {
    appName: "demo-rental",
    template: "rental",
  });
  const rentalParsed = JSON.parse(rentalRes.content[0].text);
  assert.ok(!rentalParsed.files["src/workflow.ts"].includes("config: {"));
  assert.ok(rentalParsed.files["src/workflow.ts"].includes("protocolSaasFeeBps: 300"));
});

test("GIVEN muabase dev --dry-run --json WHEN invoked on a scaffolded app THEN validates mode, ports, watch targets, and rejects invalid modes", () => {
  const dir = mkdtempSync(join(tmpdir(), "muabase-dev-"));
  try {
    runCli(["init", dir, "--template", "rental", "--json"]);

    const devPlan = JSON.parse(
      runCli([
        "dev",
        dir,
        "--mode",
        "anchored",
        "--anchor-interval",
        "32",
        "--port",
        "8091",
        "--dry-run",
        "--json",
      ]),
    );
    assert.equal(devPlan.ok, true);
    assert.equal(devPlan.dryRun, true);
    assert.equal(devPlan.mode, "anchored");
    assert.equal(devPlan.anchorInterval, 32);
    assert.equal(devPlan.endpoint, "http://127.0.0.1:8091");
    assert.equal(devPlan.realtimeSseUrl, "http://127.0.0.1:8091/events/sse");
    assert.equal(devPlan.hotReloadPolicy, "preserve-sse-connections");
    assert.ok(devPlan.psinode.args.includes("--anchor-interval"));
    assert.ok(devPlan.psinode.args.includes("32"));
    assert.ok(devPlan.watchTargets.some((p) => p.endsWith("muabase.json")));
    assert.ok(devPlan.muanode && devPlan.muanode.healthUrl.endsWith("/native/status"));
    assert.ok(devPlan.edge && devPlan.edge.healthUrl.endsWith("/edge/status"));
    assert.match(devPlan.dockerComposeFallback, /docker-compose\.muabase\.yml/);
    assert.match(devPlan.dockerFallback, /ghcr\.io\/nfoldx\/muabase/);

    assert.throws(
      () => runCli(["dev", dir, "--mode", "invalid-mode", "--dry-run", "--json"]),
      /Invalid execution mode/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("GIVEN muabase setup --target antigravity --dry-run WHEN executed THEN targets ~/.gemini/config/mcp_config.json and ~/.gemini/config/skills", () => {
  const paths = getAgentConfigPaths("/tmp/fake-home");
  assert.equal(paths.antigravity, join("/tmp/fake-home", ".gemini", "config", "mcp_config.json"));

  const out = runCli(["setup", "--target", "antigravity", "--dry-run"]);
  assert.match(out, /\.gemini[\\/]config[\\/]mcp_config\.json/);
  assert.match(out, /\.gemini[\\/]config[\\/]skills[\\/]muabase/);
  assert.doesNotMatch(out, /\.gemini[\\/]antigravity[\\/]/);
});

test("GIVEN .agents/skills WHEN audited THEN all canonical SKILL.md files exist and doctor counts them", () => {
  for (const skill of SKILL_NAMES) {
    assert.ok(existsSync(join(".agents", "skills", skill, "SKILL.md")), `Missing .agents/skills/${skill}/SKILL.md`);
  }
  const doctor = JSON.parse(runCli(["doctor", "--json"]));
  assert.equal(doctor.agents.skillsCount, SKILL_NAMES.length);
});

test("GIVEN muabase init --template waqf WHEN scaffolded THEN ships strict-CSP Public Square UI, React 19 source, sites manifest, and Merkle receipts verified by verify-merkle-proof.mjs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "muabase-waqf-square-"));
  try {
    const out = JSON.parse(runCli(["init", dir, "--template", "waqf", "--json"]));
    assert.equal(out.ok, true);
    assert.equal(out.template, "waqf");
    assert.ok(existsSync(join(dir, "public", "index.html")));
    assert.ok(existsSync(join(dir, "public", "app.js")));
    assert.ok(existsSync(join(dir, "public", "merkle.js")));
    assert.ok(existsSync(join(dir, "public", "styles.css")));
    assert.ok(existsSync(join(dir, "src", "App.tsx")));
    assert.ok(existsSync(join(dir, "sites-deploy.json")));
    assert.ok(existsSync(join(dir, "scripts", "preview.mjs")));

    // Run generated app's own invariant & CSP tests
    execFileSync(process.execPath, ["--test", join(dir, "test", "invariants.test.mjs")], {
      encoding: "utf8",
      env: cleanChildEnv(),
    });

    // Cross-verify a receipt generated by the scaffolded Public Square UI with tools/verify-merkle-proof.mjs
    const { buildReceiptProof } = await import(`file://${join(dir, "public", "merkle.js")}`);
    const proof = await buildReceiptProof({
      keyUtf8: "receipt/waqf/contribution/e2e",
      receiptPayload: { mode: "ZAKAT_TAMLIK_100", principalCents: 100_000, protocolFeeDeduction: 0 },
    });
    const proofPath = join(dir, "receipt.state_proof.v1.json");
    writeFileSync(proofPath, JSON.stringify(proof), "utf8");
    const verifyOut = JSON.parse(
      execFileSync(process.execPath, ["tools/verify-merkle-proof.mjs", proofPath], {
        encoding: "utf8",
      }),
    );
    assert.equal(verifyOut.valid, true);

    // Verify dev boot plan
    const devPlan = JSON.parse(
      runCli(["dev", dir, "--mode", "dev", "--dry-run", "--json"]),
    );
    assert.equal(devPlan.ok, true);
    assert.equal(devPlan.mode, "dev");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("GIVEN muabase cloud CLI subcommands WHEN running init, provision, deploy, status, peers, verify-anchor, and export-snapshot THEN handles dry-run, anti-theater guards, and exit verification", () => {
  const dir = mkdtempSync(join(tmpdir(), "muabase-cloud-cli-"));
  try {
    const initRes = JSON.parse(
      runCli([
        "cloud",
        "init",
        dir,
        "--name",
        "waqf-cloud",
        "--mode",
        "federated",
        "--hosting",
        "hybrid",
        "--region",
        "eu-central",
        "--custody-mode",
        "SHURA_CO_CUSTODY",
        "--anchor-target",
        "bitcoin_op_return",
        "--json",
      ]),
    );
    assert.equal(initRes.ok, true);
    const configPath = join(dir, "muabase.cloud.json");
    assert.ok(existsSync(configPath));
    assert.equal(initRes.manifest.mode, "federated");
    assert.equal(initRes.manifest.hosting, "hybrid");
    assert.equal(initRes.manifest.validators.length, 4);

    const provDry = JSON.parse(
      runCli(["cloud", "provision", "--config", configPath, "--dry-run", "--json"]),
    );
    assert.equal(provDry.dryRun, true);
    assert.equal(provDry.intentPreview.version, "muabase.intent.v1");
    assert.equal(provDry.intentPreview.service, "muabase.cloud.v1");
    assert.match(provDry.intentPreview.intentHash, /^0x[0-9a-f]{64}$/);

    const deployDry = JSON.parse(
      runCli([
        "cloud",
        "deploy",
        "--config",
        configPath,
        "--services",
        "waqf,custody,staged-tx",
        "--sites",
        "0x" + "a".repeat(64),
        "--dry-run",
        "--json",
      ]),
    );
    assert.equal(deployDry.dryRun, true);
    assert.deepEqual(deployDry.request.body.wasmServices, ["waqf", "custody", "staged-tx"]);

    assert.throws(
      () =>
        runCli([
          "cloud",
          "deploy",
          "--config",
          configPath,
          "--services",
          "non-canonical-svc",
          "--dry-run",
          "--json",
        ]),
      /Non-canonical Wasm service slug/,
    );

    const statusDry = JSON.parse(
      runCli(["cloud", "status", "--config", configPath, "--dry-run", "--json"]),
    );
    assert.equal(statusDry.simulatedStatus.mode, "federated");
    assert.equal(statusDry.simulatedStatus.hosting, "hybrid");
    assert.equal(statusDry.simulatedStatus.hybridFederated.quorumThreshold, 3);

    const peersOk = JSON.parse(
      runCli(["cloud", "peers", "--config", configPath, "--dry-run", "--json"]),
    );
    assert.equal(peersOk.evaluation.valid, true);
    assert.equal(peersOk.evaluation.externalCount, 3);

    const badPeers = buildDefaultHybridValidators("waqf-cloud").map((v) => ({
      ...v,
      operatorId: "muabase-cloud",
      role: "managed",
    }));
    const badPeersFile = join(dir, "bad-peers.json");
    writeFileSync(badPeersFile, JSON.stringify(badPeers), "utf8");
    assert.throws(
      () =>
        runCli([
          "cloud",
          "peers",
          "--config",
          configPath,
          "--peers-file",
          badPeersFile,
          "--dry-run",
          "--json",
        ]),
      /Hybrid (Federated|BFT) Anti-Theater Violation/,
    );

    const { stateProof } = buildSyntheticAnchoredStateProof({
      keyUtf8: "cloud/checkpoint/waqf-cloud",
      valuePayload: { blockNum: 256 },
      blockNum: 256,
    });
    const proofFile = join(dir, "state-proof.json");
    writeFileSync(proofFile, JSON.stringify(stateProof), "utf8");
    const verifyRes = JSON.parse(
      runCli([
        "cloud",
        "verify-anchor",
        "--proof",
        proofFile,
        "--anchor-target",
        "evm_l2_calldata",
        "--json",
      ]),
    );
    assert.equal(verifyRes.valid, true);
    assert.equal(verifyRes.stateProofValid, true);
    assert.equal(verifyRes.checkpointValid, true);
    assert.equal(verifyRes.blockNum, 256);

    const exitFile = join(dir, "exit-snapshot.json");
    const exportRes = JSON.parse(
      runCli([
        "cloud",
        "export-snapshot",
        "--config",
        configPath,
        "--out",
        exitFile,
        "--dry-run",
        "--json",
      ]),
    );
    assert.equal(exportRes.dryRun, true);
    assert.equal(exportRes.verification.valid, true);
    assert.ok(existsSync(exitFile));
    const exitBundle = JSON.parse(readFileSync(exitFile, "utf8"));
    assert.equal(verifyPortableExitBundle(exitBundle).valid, true);

    const serveDry = JSON.parse(
      runCli(["cloud", "serve", "--host", "127.0.0.1", "--port", "8799", "--dry-run", "--json"]),
    );
    assert.equal(serveDry.ok, true);
    assert.equal(serveDry.dryRun, true);
    assert.equal(serveDry.url, "http://127.0.0.1:8799");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("GIVEN muabase CLI schema-diff and branch WHEN invoked THEN detects visibility widening and forks preview branch", () => {
  const dir = mkdtempSync(join(tmpdir(), "muabase-schema-branch-"));
  try {
    const oldPath = join(dir, "old.abi.json");
    const newPath = join(dir, "new.abi.json");
    const oldAbi = {
      version: "muabase.service_abi.v1",
      service: "shop",
      tables: [
        {
          name: "Orders",
          visibility: "private",
          primaryKey: "id",
          fields: [{ name: "id", type: "u64", optional: false }],
        },
      ],
      actions: [],
      views: [],
    };
    const widenedAbi = {
      ...oldAbi,
      tables: [{ ...oldAbi.tables[0], visibility: "public" }],
    };
    writeFileSync(oldPath, JSON.stringify(oldAbi), "utf8");
    writeFileSync(newPath, JSON.stringify(widenedAbi), "utf8");

    const diffRes = JSON.parse(runCli(["schema-diff", oldPath, newPath, "--json"]));
    assert.equal(diffRes.isBreaking, false);
    assert.equal(diffRes.requiresIntentPreview, true);
    assert.equal(diffRes.changes[0].kind, "visibility_widened");

    const srcData = join(dir, "data-main");
    const branchOut = join(dir, "data-pr-7");
    mkdirSync(srcData, { recursive: true });
    writeFileSync(join(srcData, "seed.txt"), "ok", "utf8");
    const branchRes = JSON.parse(
      runCli(["branch", "pr-7", srcData, "--out", branchOut, "--json"]),
    );
    assert.equal(branchRes.version, "muabase.branch.v1");
    assert.equal(branchRes.branchName, "pr-7");
    assert.ok(existsSync(join(branchOut, "branch-manifest.json")));
    assert.ok(existsSync(join(branchOut, "seed.txt")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
