import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const NPM_BIN = process.platform === "win32" ? "npm.cmd" : "npm";

function packAndExtract(pkgDir, destDir) {
  execFileSync(NPM_BIN, ["pack", "--silent", "--pack-destination", destDir], {
    cwd: pkgDir,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  const tgzName = readdirSync(destDir).find((f) => f.endsWith(".tgz"));
  assert.ok(tgzName, `expected .tgz output in ${destDir}`);
  const tgz = join(destDir, tgzName);
  const extractDir = join(destDir, "extracted");
  mkdirSync(extractDir, { recursive: true });
  execFileSync("tar", ["-xzf", tgz, "-C", extractDir]);
  return join(extractDir, "package");
}

test("GIVEN @muabase/cli packed via npm pack WHEN extracted outside the repo THEN CLI commands, init, setup, and doctor work standalone", () => {
  const workDir = mkdtempSync(join(tmpdir(), "muabase-pack-cli-"));
  try {
    const pkgRoot = packAndExtract(resolve("tools/muabase-cli"), workDir);
    const pkgJson = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8"));
    const cliBin = join(pkgRoot, pkgJson.bin.muabase);
    const muaBin = join(pkgRoot, pkgJson.bin.mua);
    assert.ok(existsSync(cliBin), `missing packed bin ${cliBin}`);
    assert.ok(existsSync(muaBin), `missing packed bin alias ${muaBin}`);
    assert.equal(muaBin, cliBin);

    const services = JSON.parse(
      execFileSync(process.execPath, [cliBin, "services", "--json"], {
        cwd: workDir,
        encoding: "utf8",
      }),
    );
    assert.equal(services.count, 15);

    const split = JSON.parse(
      execFileSync(process.execPath, [cliBin, "split", "--amount", "10000", "--json"], {
        cwd: workDir,
        encoding: "utf8",
      }),
    );
    assert.equal(split.ownerAmountCents, 9300);
    assert.equal(split.riskPoolReserveCents, 400);
    assert.equal(split.platformFeeCents, 300);

    const scaffoldDir = join(workDir, "sample-app");
    const initOut = JSON.parse(
      execFileSync(process.execPath, [cliBin, "init", scaffoldDir, "--template", "rental", "--json"], {
        cwd: workDir,
        encoding: "utf8",
      }),
    );
    assert.equal(initOut.ok, true);
    assert.ok(existsSync(join(scaffoldDir, "muabase.json")));

    const doctor = JSON.parse(
      execFileSync(process.execPath, [cliBin, "doctor", "--json"], {
        cwd: workDir,
        encoding: "utf8",
      }),
    );
    assert.equal(doctor.agents.llmsTxt, true);
    assert.equal(doctor.canonicalTerminologyKeys, 30);
    assert.equal(doctor.agents.skillsCount, 3);
    assert.equal(doctor.mcp.ok, true);
    assert.equal(doctor.mcp.toolCount, 17);

    const cloudDry = JSON.parse(
      execFileSync(
        process.execPath,
        [cliBin, "cloud", "init", scaffoldDir, "--mode", "federated", "--hosting", "hybrid", "--dry-run", "--json"],
        { cwd: workDir, encoding: "utf8" },
      ),
    );
    assert.equal(cloudDry.ok, true);
    assert.equal(cloudDry.manifest.mode, "federated");
    assert.equal(cloudDry.manifest.hosting, "hybrid");
    assert.equal(cloudDry.manifest.validators.length, 4);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("GIVEN @muabase/mcp packed via npm pack WHEN extracted outside the repo THEN stdio MCP server answers tools, resources, and Merkle verification standalone", async () => {
  const workDir = mkdtempSync(join(tmpdir(), "muabase-pack-mcp-"));
  try {
    const pkgRoot = packAndExtract(resolve("tools/muabase-mcp"), workDir);
    const pkgJson = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8"));
    const mcpBin = join(pkgRoot, pkgJson.bin["muabase-mcp"]);
    assert.ok(existsSync(mcpBin), `missing packed bin ${mcpBin}`);
    for (const [subpath, target] of Object.entries(pkgJson.exports)) {
      const mod = await import(pathToFileURL(join(pkgRoot, target)).href);
      assert.ok(Object.keys(mod).length > 0, `export ${subpath} -> ${target} has no named exports`);
    }

    const emptyRoot = "0".repeat(64);
    const requests = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      { jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "muabase://llms.txt" } },
      { jsonrpc: "2.0", id: 4, method: "resources/read", params: { uri: "muabase://quickstarts/fashion-guild" } },
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "muabase_verify_merkle_proof",
          arguments: {
            bundle: {
              version: "veritrie.state_proof.v1",
              anchor: { blockNum: 0, stateRoot: emptyRoot },
              proof: {
                isInclusion: false,
                emptyTree: true,
                singleEntry: false,
                targetKeyHex: "616c696365",
                steps: [],
              },
            },
          },
        },
      },
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: {
          name: "muabase_cloud_manage",
          arguments: {
            action: "export_snapshot",
            projectSlug: "packed-cloud",
            mode: "federated",
            hosting: "hybrid",
            dryRun: true,
          },
        },
      },
    ];

    const res = spawnSync(process.execPath, [mcpBin], {
      cwd: workDir,
      input: requests.map((r) => JSON.stringify(r)).join("\n") + "\n",
      encoding: "utf8",
    });
    assert.equal(res.status, 0, res.stderr);
    const responses = res.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const byId = new Map(responses.map((r) => [r.id, r]));

    assert.equal(byId.get(1).result.serverInfo.name, "muabase-mcp");
    assert.equal(byId.get(2).result.tools.length, 17);
    assert.match(byId.get(3).result.contents[0].text, /Muabase/i);
    assert.doesNotMatch(byId.get(3).result.contents[0].text, /not found/i);
    assert.match(byId.get(4).result.contents[0].text, /Fashion Guild|Rental/i);
    const proofPayload = JSON.parse(byId.get(5).result.content[0].text);
    assert.equal(proofPayload.verified, true);
    const cloudPayload = JSON.parse(byId.get(6).result.content[0].text);
    assert.equal(cloudPayload.verification.valid, true);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("GIVEN @muabase/sdk built and packed via npm pack WHEN imported outside the repo THEN core ESM exports work cleanly", async (t) => {
  const sdkDir = resolve("sdk/ts");
  if (!existsSync(join(sdkDir, "node_modules", ".bin", "tsc"))) {
    t.skip("sdk/ts devDependencies not installed in this environment");
    return;
  }

  const workDir = mkdtempSync(join(tmpdir(), "muabase-pack-sdk-"));
  try {
    const pkgRoot = packAndExtract(sdkDir, workDir);
    const coreUrl = pathToFileURL(join(pkgRoot, "dist", "core.js")).href;
    const mod = await import(coreUrl);
    assert.equal(mod.MUABASE_SERVICES.ESCROW, "escrow");
    assert.equal(typeof mod.createMuabaseClient, "function");
    const split = mod.computeCommercialSplitCents(10000);
    assert.equal(split.ownerAmountCents, 9300);
    assert.equal(split.riskPoolReserveCents, 400);
    assert.equal(split.platformFeeCents, 300);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("GIVEN create-muabase and @muabase/cli packed via npm pack WHEN create-muabase runs outside the repo THEN it resolves @muabase/cli/package.json and scaffolds cleanly", () => {
  const workDir = mkdtempSync(join(tmpdir(), "muabase-pack-create-"));
  try {
    const cliDir = join(workDir, "cli-pack");
    const createDir = join(workDir, "create-pack");
    mkdirSync(cliDir, { recursive: true });
    mkdirSync(createDir, { recursive: true });

    const cliPkgRoot = packAndExtract(resolve("tools/muabase-cli"), cliDir);
    const createPkgRoot = packAndExtract(resolve("tools/create-muabase"), createDir);

    const nmScope = join(createPkgRoot, "node_modules", "@muabase");
    mkdirSync(nmScope, { recursive: true });
    execFileSync("cp", ["-R", cliPkgRoot, join(nmScope, "cli")]);

    const createBin = join(createPkgRoot, "bin", "create-muabase.mjs");
    const scaffoldDir = join(workDir, "created-app");
    const out = JSON.parse(
      execFileSync(process.execPath, [createBin, scaffoldDir, "--template", "rental", "--json"], {
        cwd: workDir,
        encoding: "utf8",
      }),
    );
    assert.equal(out.ok, true);
    assert.ok(existsSync(join(scaffoldDir, "muabase.json")));
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
