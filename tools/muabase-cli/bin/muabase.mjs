#!/usr/bin/env node
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, basename, dirname, join } from "node:path";
import { parseArgs as nodeParseArgs } from "node:util";
import {
  MUABASE_SERVICES,
  CANONICAL_TERMINOLOGY,
  MUABASE_INVARIANTS,
  translateTerminology,
} from "../../lib/catalog.mjs";
import {
  sha256Hex,
  computeCommercialSplitCents,
  computeGovernedCommercialSplit,
  computeZakatTamlikSplit,
  diffServiceAbi,
  previewIntent,
} from "../../lib/invariants.mjs";
import {
  CLOUD_MANIFEST_VERSION,
  DEFAULT_CLOUD_API_ENDPOINT,
  buildCloudIntentPreview,
  buildCloudManifest,
  buildDefaultHybridValidators,
  buildSponsorPolicyWasmAction,
  createCloudControlPlaneClient,
} from "../../lib/cloud.mjs";
import {
  createCloudControlPlaneServer,
  createProcessRuntimeDriver,
} from "../../lib/cloud-server.mjs";
import { checkNodeHealth } from "../../lib/http.mjs";
import {
  REPO_ROOT,
  MCP_BIN,
  SKILLS_DIR,
  SKILL_NAMES,
  getAgentConfigPaths,
  verifyMcpServer,
} from "../../lib/agent-targets.mjs";
import { SCAFFOLD_TEMPLATES, writeScaffoldToDisk } from "../../lib/scaffold.mjs";
import { buildDevPlan, findPsinodeBinary, runDevStack } from "../../lib/dev-runner.mjs";
import { generateClientFromFile } from "../../lib/codegen.mjs";
import { createMuabaseMcpServer, startStdioServer } from "../../muabase-mcp/src/server.mjs";
import { runAgentSetup } from "../../muabase-agent-setup.mjs";

function printHelp() {
  process.stdout.write(`Muabase CLI (v1.0.0) — Zero-Dependency Human & AI Agent Interface

Usage:
  muabase <command> [options]

Commands:
  init <dir>              Scaffold a zero-middleware Muabase app (with .mcp.json + AGENTS.md + tests)
                          --template <${Object.keys(SCAFFOLD_TEMPLATES).join("|")}> (default: rental)
                          --endpoint <url>  --transport <gateway|subdomain>  --locale <institutional|muamalat>
  dev [dir]               Boot local muanode + mua-edge + Studio (dev|anchored|witnessed|federated) + hot-reload watcher
                          --mode <dev|anchored|witnessed|federated>  --port <8080>  --edge-port <8085>  --studio-port <54323>
                          --anchor-interval <64>  --data <dir>  --binary <path>  --edge-binary <path>  --no-edge  --no-studio  --dry-run
  cloud <subcommand>      Manage Verifiable Managed Cloud (muabase.cloud.v1):
                          init [dir]              Generate muabase.cloud.json (--mode anchored|witnessed|federated --hosting managed|hybrid)
                          provision               Provision managed anchored or hybrid witnessed/federated deployment
                          deploy                  Deploy canonical Wasm services (--services) & sites (--sites)
                          status                  Inspect finality, checkpoint lag, cold backups & origin health
                          peers                   Validate/configure external 3f+1 federated peers (--peers|--peers-file)
                          verify-anchor           Verify L1/L2 checkpoint anchor against veritrie.state_proof.v1
                          export-snapshot         Export & verify portable VeriTrie exit bundle (--out <file>)
                          env [dir]               Export frontend .env vars (--framework vite|nextjs|expo|raw --out .env.local)
                          preview <branch> [dir]  Create isolated VeriTrie PR preview branch (--pr <num> --dry-run)
                          serve                   Start local runnable muabase.cloud.v1 control-plane server (--host 127.0.0.1 --port 8787 --data <dir> --spawn-runtime)
  gen <abi.json>          Generate strict TypeScript client (public tables, #[view]s, branded unit types)
                          --out <dir> (default: ./src/generated)
  schema-diff <old> <new> Diff two muabase.service_abi.v1 JSON schemas (exits 2 on breaking changes)
  branch <name>           Fork an isolated local preview branch from a data dir (--from <dir> --out <dir>)
  doctor                  Check Node, psinode connectivity, MCP handshake, and installed agent configs
  services                List all 15 canonical Wasm services, VeriTrie tables, and actions
  invariants              Print hardcoded mathematical invariants and unit conventions
  translate [query]       Translate institutional <-> muamalat <-> canonical Wasm service slug
  query <service> <gql>   Run a GraphQL query against psinode VeriTrie tables
  sql <svc> <SELECT...>   Validate or execute a read-only muabase.live_sql.v1 query (--params '[...]' --dry-run)
  preview <svc> <act> <json> Build deterministic muabase.intent.v1 IntentPreview + SHA-256 intentHash
                          --custody-mode <SELF_CUSTODY|SHURA_CO_CUSTODY|WADIAH_TRUST>
                          --reversibility <REVERSIBLE|TIMELOCKED_MIGRATION|IRREVERSIBLE_CORPUS_LOCK|DISPUTE_FREEZABLE>
  call <svc> <act> <json> Pre-flight validate invariants and dispatch a Wasm action (--dry-run supported)
  split                   Exact integer split math (--mode COMMERCIAL_93_4_3|ZAKAT_TAMLIK_100 --amount <int>)
                          Optional governed bounds: --saas-bps <= 500 --risk-pool-bps <int> --custodian-bps <int>
  hash <text>             Compute 32-byte 0x-prefixed SHA-256 Ricardian / zero-PII digest (--salt <str>)
  mcp                     Start the Muabase MCP stdio server
  setup                   Configure MCP + Agent Skills for Claude, Cursor, Codex, Antigravity, VS Code, Windsurf

Global Flags:
  --json                  Emit pure machine-readable JSON (ideal for AI agents)
  --endpoint <url>        psinode RPC endpoint (default: $MUABASE_ENDPOINT or http://localhost:8080)
  --cloud-endpoint <url>  Managed Cloud API URL (default: $MUABASE_CLOUD_API or ${DEFAULT_CLOUD_API_ENDPOINT})
  --transport <mode>      gateway | subdomain (default: gateway)
  --account <name>        Active account (default: alice)
  --locale <locale>       institutional | muamalat (default: institutional)
  -v, --version           Print version
  -h, --help              Show help
`);
}

function parseFlags(argv) {
  const { values, positionals } = nodeParseArgs({
    args: argv,
    strict: false,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      "no-studio": { type: "boolean", default: false },
      "no-edge": { type: "boolean", default: false },
      "spawn-runtime": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
      endpoint: { type: "string", default: process.env.MUABASE_ENDPOINT || "http://localhost:8080" },
      "cloud-endpoint": {
        type: "string",
        default: process.env.MUABASE_CLOUD_API || DEFAULT_CLOUD_API_ENDPOINT,
      },
      transport: { type: "string", default: process.env.MUABASE_TRANSPORT || "gateway" },
      account: { type: "string", default: process.env.MUABASE_ACCOUNT || "alice" },
      locale: { type: "string", default: process.env.MUABASE_LOCALE || "institutional" },
      template: { type: "string" },
      name: { type: "string" },
      mode: { type: "string" },
      "custody-mode": { type: "string" },
      reversibility: { type: "string" },
      out: { type: "string" },
      port: { type: "string" },
      host: { type: "string" },
      token: { type: "string" },
      "edge-port": { type: "string" },
      "studio-port": { type: "string" },
      "anchor-interval": { type: "string" },
      data: { type: "string" },
      binary: { type: "string" },
      "edge-binary": { type: "string" },
      watch: { type: "string", multiple: true },
      amount: { type: "string" },
      tip: { type: "string" },
      fee: { type: "string" },
      "saas-bps": { type: "string" },
      "risk-pool-bps": { type: "string" },
      "custodian-bps": { type: "string" },
      salt: { type: "string" },
      params: { type: "string" },
      config: { type: "string" },
      hosting: { type: "string" },
      topology: { type: "string" },
      region: { type: "string" },
      "anchor-target": { type: "string" },
      "target-chain": { type: "string" },
      "intent-hash": { type: "string" },
      peers: { type: "string" },
      "peers-file": { type: "string" },
      proof: { type: "string" },
      "anchor-bundle": { type: "string" },
      "expected-root": { type: "string" },
      services: { type: "string" },
      sites: { type: "string" },
      "key-utf8": { type: "string" },
      "block-num": { type: "string" },
      framework: { type: "string" },
      branch: { type: "string" },
      pr: { type: "string" },
    },
  });

  return {
    positionals,
    flags: {
      ...values,
      dryRun: Boolean(values["dry-run"]),
      noStudio: Boolean(values["no-studio"]),
      noEdge: Boolean(values["no-edge"]),
      spawnRuntime: Boolean(values["spawn-runtime"]),
      edgePort: values["edge-port"],
      edgeBinary: values["edge-binary"],
      studioPort: values["studio-port"],
      anchorInterval: values["anchor-interval"],
      custodyMode: values["custody-mode"],
      saasBps: values["saas-bps"],
      riskPoolBps: values["risk-pool-bps"],
      custodianBps: values["custodian-bps"],
      cloudEndpoint: values["cloud-endpoint"],
      anchorTarget: values["anchor-target"] || values["target-chain"],
      intentHash: values["intent-hash"],
      peersFile: values["peers-file"],
      anchorBundle: values["anchor-bundle"],
      expectedRoot: values["expected-root"],
      keyUtf8: values["key-utf8"],
      blockNum: values["block-num"],
      framework: values.framework,
      branch: values.branch,
      pr: values.pr,
    },
  };
}

function emit(data, asJson, humanLines) {
  if (asJson || !humanLines) {
    process.stdout.write(JSON.stringify(data, null, 2) + "\n");
  } else {
    process.stdout.write(humanLines.join("\n") + "\n");
  }
}

async function runDoctor(flags) {
  const mcpCheck = await verifyMcpServer({
    endpoint: flags.endpoint,
    transport: flags.transport,
  }).catch((err) => ({ ok: false, error: err.message }));

  const health = await checkNodeHealth(flags.endpoint, { timeoutMs: 1500 });
  const binInfo = findPsinodeBinary({ explicitPath: flags.binary });
  const nodeHealth = health.connected
    ? { ...health, binary: binInfo.path }
    : { connected: false, endpoint: health.endpoint, mode: "offline-sandbox-ready", binary: binInfo.path };

  const configPaths = getAgentConfigPaths();
  const detectedConfigs = Object.fromEntries(
    Object.entries(configPaths).map(([k, p]) => [k, existsSync(p)]),
  );

  const agents = {
    repoMcpJson: existsSync(join(REPO_ROOT, ".mcp.json")),
    claudePlugin: existsSync(join(REPO_ROOT, ".claude-plugin", "plugin.json")),
    agentsMd: existsSync(join(REPO_ROOT, "AGENTS.md")),
    llmsTxt: existsSync(join(REPO_ROOT, "llms.txt")),
    skillsCount: SKILL_NAMES.filter((s) =>
      existsSync(join(SKILLS_DIR, s, "SKILL.md")),
    ).length,
    detectedConfigs,
  };

  const report = {
    ok: Boolean(mcpCheck.ok),
    nodeVersion: process.version,
    canonicalServices: MUABASE_SERVICES.length,
    canonicalTerminologyKeys: CANONICAL_TERMINOLOGY.length,
    mcp: mcpCheck,
    psinode: nodeHealth,
    agents,
  };

  emit(report, flags.json, [
    `Muabase Doctor`,
    `  Node.js:          ${report.nodeVersion}`,
    `  Canonical Catalog:${report.canonicalServices} Wasm services, ${report.canonicalTerminologyKeys} dual-locale keys`,
    `  MCP Server:       ${mcpCheck.ok ? `OK (${mcpCheck.serverInfo?.name}@${mcpCheck.serverInfo?.version}, ${mcpCheck.toolCount} tools)` : `ERROR (${mcpCheck.error})`}`,
    `  psinode RPC:      ${nodeHealth.connected ? `LIVE at ${nodeHealth.endpoint} (${nodeHealth.latencyMs} ms)` : `Offline (${nodeHealth.endpoint}) — offline catalog & sandbox ready`}`,
    `  Repo Agent Files: .mcp.json=${agents.repoMcpJson}, plugin=${agents.claudePlugin}, AGENTS.md=${agents.agentsMd}, skills=${agents.skillsCount}/${SKILL_NAMES.length}`,
  ]);
}

function loadCloudManifestFromFlags(flags, fallbackDir = ".") {
  const explicitConfig = flags.config ? resolve(flags.config) : null;
  if (explicitConfig && !existsSync(explicitConfig)) {
    throw new Error(`Cloud config file not found: ${explicitConfig}`);
  }
  const defaultConfig = resolve(fallbackDir, "muabase.cloud.json");
  const configPath = explicitConfig || (existsSync(defaultConfig) ? defaultConfig : null);
  const existing = configPath ? JSON.parse(readFileSync(configPath, "utf8")) : {};

  return buildCloudManifest({
    ...existing,
    ...(flags.name ? { projectSlug: flags.name } : {}),
    ...(flags.mode && flags.mode !== "inspect" && flags.mode !== "configure" ? { mode: flags.mode } : {}),
    ...(flags.hosting ? { hosting: flags.hosting } : {}),
    ...(flags.topology ? { hosting: flags.topology } : {}),
    ...(flags.region ? { region: flags.region } : {}),
    ...(flags.custodyMode ? { custodyMode: flags.custodyMode } : {}),
    ...(flags.anchorTarget ? { targetChain: flags.anchorTarget } : {}),
    ...(flags.anchorInterval ? { anchorIntervalCommits: Number(flags.anchorInterval) } : {}),
  });
}

function parseValidatorsFromFlags(flags, manifest) {
  if (flags.peersFile) {
    return JSON.parse(readFileSync(resolve(flags.peersFile), "utf8"));
  }
  if (flags.peers) {
    const raw = flags.peers.trim();
    if (raw.startsWith("[") || raw.startsWith("{")) {
      return JSON.parse(raw);
    }
    return JSON.parse(readFileSync(resolve(raw), "utf8"));
  }
  if (Array.isArray(manifest.validators) && manifest.validators.length > 0) {
    return manifest.validators;
  }
  return buildDefaultHybridValidators(manifest.projectSlug, manifest.region);
}

async function runCloudCommand(rest, flags) {
  const [subcmd, ...subRest] = rest;
  if (!subcmd) {
    throw new Error(
      "Usage: muabase cloud <init|provision|deploy|status|peers|verify-anchor|export-snapshot> [options]",
    );
  }

  const cloudClient = createCloudControlPlaneClient({
    cloudEndpoint: flags.cloudEndpoint,
  });

  switch (subcmd) {
    case "init": {
      const targetDir = subRest[0] || ".";
      const configPath = resolve(targetDir, "muabase.cloud.json");
      const projectSlug = flags.name || basename(resolve(targetDir));
      const manifest = buildCloudManifest({
        projectSlug,
        mode: flags.mode || "anchored",
        ...(flags.hosting || flags.topology ? { hosting: flags.hosting || flags.topology } : {}),
        region: flags.region || "us-east",
        custodyMode: flags.custodyMode || "SHURA_CO_CUSTODY",
        targetChain: flags.anchorTarget || "transparency_log",
        anchorIntervalCommits: flags.anchorInterval ? Number(flags.anchorInterval) : 64,
      });
      const intentPreview = buildCloudIntentPreview({
        action: "provisionInstance",
        manifest,
        custodyMode: manifest.custodyMode,
      });
      const sponsorAction = buildSponsorPolicyWasmAction(manifest, flags.account);
      if (!flags.dryRun) {
        mkdirSync(dirname(configPath), { recursive: true });
        writeFileSync(configPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
      }
      emit(
        {
          ok: true,
          dryRun: flags.dryRun,
          version: CLOUD_MANIFEST_VERSION,
          configPath,
          manifest,
          intentPreview,
          sponsorAction,
        },
        flags.json,
        [
          `${flags.dryRun ? "[dry-run] " : ""}Initialized ${CLOUD_MANIFEST_VERSION} manifest -> ${configPath}`,
          `  Trust Mode: ${manifest.mode} (hosting=${manifest.hosting}, region=${manifest.region}, custody=${manifest.custodyMode})`,
          `  Origins:    ${manifest.origins.sitesWildcard} | WebAuthn=${manifest.origins.supervisorOrigin}`,
          `  Anchor:     ${manifest.anchoring.targetChain} every ${manifest.anchoring.anchorIntervalCommits} commits`,
          `  IntentHash: ${intentPreview.intentHash}`,
        ],
      );
      return;
    }

    case "provision": {
      const manifest = loadCloudManifestFromFlags(flags, subRest[0] || ".");
      const res = await cloudClient.provision({
        manifest,
        custodyMode: flags.custodyMode || manifest.custodyMode,
        intentHash: flags.intentHash,
        dryRun: flags.dryRun,
      });
      emit(res, flags.json, [
        `Muabase Cloud Provision (${manifest.mode}/${manifest.hosting}${res.dryRun ? ", dry-run" : ""})`,
        `  Project:    ${manifest.projectSlug}`,
        `  Endpoint:   ${manifest.origins.rpcEndpoint}`,
        `  IntentHash: ${res.intentPreview.intentHash}`,
      ]);
      return;
    }

    case "deploy": {
      const manifest = loadCloudManifestFromFlags(flags);
      const wasmServices = flags.services
        ? flags.services.trim().startsWith("[")
          ? JSON.parse(flags.services)
          : flags.services
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
        : [];
      const res = await cloudClient.deploy({
        manifest,
        projectSlug: manifest.projectSlug,
        wasmServices,
        sitesBundleDigest: flags.sites,
        strictCsp: true,
        custodyMode: flags.custodyMode || manifest.custodyMode,
        intentHash: flags.intentHash,
        dryRun: flags.dryRun,
      });
      emit(res, flags.json, [
        `Muabase Cloud Deploy (${manifest.projectSlug}${res.dryRun ? ", dry-run" : ""})`,
        `  Services:   ${wasmServices.join(", ") || "(none)"}`,
        `  Sites CSP:  strict (${manifest.origins.sitesWildcard})`,
        `  IntentHash: ${res.intentPreview.intentHash}`,
      ]);
      return;
    }

    case "status": {
      const manifest = loadCloudManifestFromFlags(flags, subRest[0] || ".");
      const res = await cloudClient.status({
        manifest,
        projectSlug: manifest.projectSlug,
        dryRun: flags.dryRun,
      });
      const st = res.simulatedStatus || res.data;
      emit(res, flags.json, [
        `Muabase Cloud Status (${manifest.projectSlug}${res.dryRun ? ", dry-run" : ""})`,
        `  Trust Mode: ${st?.mode || manifest.mode} (${st?.hosting || manifest.hosting}, ${st?.health || "unknown"})`,
        `  Origins:    ${manifest.origins.sitesWildcard} | ${manifest.origins.supervisorOrigin}`,
      ]);
      return;
    }

    case "peers": {
      const manifest = loadCloudManifestFromFlags(flags);
      const validators = parseValidatorsFromFlags(flags, manifest);
      const mode = flags.mode === "configure" ? "configure" : "inspect";
      const res = await cloudClient.peers({
        manifest,
        projectSlug: manifest.projectSlug,
        validators,
        mode,
        custodyMode: flags.custodyMode || manifest.custodyMode,
        intentHash: flags.intentHash,
        dryRun: flags.dryRun,
      });
      emit(res, flags.json, [
        `Hybrid 3f + 1 Federated Validator Topology (${manifest.projectSlug})`,
        `  Validators: N=${res.evaluation.validatorCount} (f=${res.evaluation.faultToleranceF}, quorum=${res.evaluation.quorumThreshold})`,
        `  Mix:        managed=${res.evaluation.managedCount}, external=${res.evaluation.externalCount}`,
        `  Anti-Theater Guard: PASS`,
      ]);
      return;
    }

    case "verify-anchor": {
      const stateProof = flags.proof ? JSON.parse(readFileSync(resolve(flags.proof), "utf8")) : undefined;
      const checkpointBundle = flags.anchorBundle
        ? JSON.parse(readFileSync(resolve(flags.anchorBundle), "utf8"))
        : undefined;
      const res = await cloudClient.verifyAnchor({
        stateProof,
        checkpointBundle,
        targetChain: flags.anchorTarget || "transparency_log",
        expectedStateRoot: flags.expectedRoot,
        endpoint: flags.proof || flags.dryRun ? undefined : flags.endpoint,
        keyUtf8: flags.keyUtf8 || "cloud/checkpoint/latest",
        dryRun: flags.dryRun,
      });
      if (!res.valid) {
        process.stderr.write(JSON.stringify(res, null, 2) + "\n");
        process.exit(1);
      }
      emit(res, flags.json, [
        `Verified External Checkpoint Anchor (${res.targetChain})`,
        `  Block #${res.blockNum} | stateRoot: ${res.stateRoot}`,
        `  Anchor Digest: ${res.anchorDigest}`,
      ]);
      return;
    }

    case "export-snapshot": {
      const manifest = loadCloudManifestFromFlags(flags, subRest[0] || ".");
      const res = await cloudClient.exportSnapshot({
        manifest,
        projectSlug: manifest.projectSlug,
        custodyMode: flags.custodyMode || manifest.custodyMode,
        intentHash: flags.intentHash,
        blockNum: flags.blockNum ? Number(flags.blockNum) : 128,
        dryRun: flags.dryRun,
      });
      if (flags.out && res.exitBundle) {
        const outPath = resolve(flags.out);
        mkdirSync(dirname(outPath), { recursive: true });
        writeFileSync(outPath, JSON.stringify(res.exitBundle, null, 2) + "\n", "utf8");
        res.writtenFile = outPath;
      }
      emit(res, flags.json, [
        `Exported Portable VeriTrie Exit Snapshot (${res.exitBundle.projectSlug}${res.dryRun ? ", dry-run" : ""})`,
        `  Block #${res.exitBundle.blockNum} | stateRoot: ${res.exitBundle.stateRoot}`,
        `  Verified:   stateProof=${res.verification.stateProofValid}, diffProof=${res.verification.diffProofValid}, checkpoint=${res.verification.checkpointValid}`,
        `  IntentHash: ${res.intentPreview.intentHash}`,
        ...(res.writtenFile ? [`  Saved to:   ${res.writtenFile}`] : []),
      ]);
      return;
    }

    case "env": {
      const manifest = loadCloudManifestFromFlags(flags, subRest[0] || ".");
      const framework = flags.framework || "vite";
      const res = await cloudClient.env({
        manifest,
        projectSlug: manifest.projectSlug,
        framework,
        branch: flags.branch,
        dryRun: flags.dryRun,
      });
      const dotenv = res.dotenv || res.data?.dotenv || "";
      if (flags.out && dotenv) {
        const outPath = resolve(flags.out);
        mkdirSync(dirname(outPath), { recursive: true });
        writeFileSync(outPath, dotenv, "utf8");
        res.writtenFile = outPath;
      }
      emit(res, flags.json, [
        `Muabase Cloud Frontend Env (${manifest.projectSlug}, framework=${framework}${res.dryRun ? ", dry-run" : ""})`,
        ...(dotenv ? dotenv.trimEnd().split("\n").map((l) => `  ${l}`) : []),
        ...(res.writtenFile ? [`  Saved to: ${res.writtenFile}`] : []),
      ]);
      return;
    }

    case "preview": {
      const branchName = subRest[0];
      if (!branchName) {
        throw new Error("Usage: muabase cloud preview <branch-name> [dir] [--pr <num>] [--dry-run]");
      }
      const manifest = loadCloudManifestFromFlags(flags, subRest[1] || ".");
      const res = await cloudClient.createPreviewBranch({
        manifest,
        projectSlug: manifest.projectSlug,
        branchName,
        prNumber: flags.pr !== undefined ? Number(flags.pr) : null,
        custodyMode: flags.custodyMode || manifest.custodyMode,
        intentHash: flags.intentHash,
        dryRun: flags.dryRun,
      });
      emit(res, flags.json, [
        `Muabase Cloud Preview Branch (${manifest.projectSlug}/${res.branchName || branchName}${res.dryRun ? ", dry-run" : ""})`,
        `  IntentHash: ${res.intentPreview?.intentHash || res.data?.intentHash || ""}`,
        ...(res.data?.branch?.rpcUrl ? [`  RPC URL:    ${res.data.branch.rpcUrl}`] : []),
        ...(res.data?.branch?.edgeUrl ? [`  Edge URL:   ${res.data.branch.edgeUrl}`] : []),
      ]);
      return;
    }

    case "serve": {
      const host = flags.host || "127.0.0.1";
      const port = flags.port !== undefined ? Number(flags.port) : 8787;
      const stateDir = flags.data ? resolve(flags.data) : resolve(".", ".muabase", "cloud-state");
      const apiToken = flags.token || process.env.MUABASE_CLOUD_TOKEN || "";
      const runtimeDriver = flags.spawnRuntime
        ? createProcessRuntimeDriver({
            muanodeBin: flags.binary || "muanode",
            muaEdgeBin: flags.edgeBinary || "mua-edge",
            host,
            dataRoot: resolve(stateDir, "runtimes"),
          })
        : null;
      if (flags.dryRun) {
        emit(
          {
            ok: true,
            dryRun: true,
            service: "mua-cloud",
            version: CLOUD_MANIFEST_VERSION,
            host,
            port,
            url: `http://${host}:${port}`,
            stateDir,
            authRequired: Boolean(apiToken),
            spawnRuntime: Boolean(flags.spawnRuntime),
          },
          flags.json,
          [
            `Muabase Cloud Control Plane (${CLOUD_MANIFEST_VERSION}, dry-run)`,
            `  Bind:      http://${host}:${port}`,
            `  State Dir: ${stateDir}`,
            `  Runtime:   ${flags.spawnRuntime ? "process (muanode + mua-edge)" : "declarative"}`,
          ],
        );
        return;
      }
      const ctrl = createCloudControlPlaneServer({ stateDir, apiToken, runtimeDriver });
      const bound = await ctrl.listen(port, host);
      emit(
        {
          ok: true,
          service: "mua-cloud",
          version: CLOUD_MANIFEST_VERSION,
          ...bound,
          stateDir,
          spawnRuntime: Boolean(flags.spawnRuntime),
        },
        flags.json,
        [
          `Muabase Cloud Control Plane (${CLOUD_MANIFEST_VERSION}) listening on ${bound.url}`,
          `  State Dir: ${stateDir}`,
        ],
      );
      await new Promise((resolvePromise) => {
        const stop = () => ctrl.close().then(resolvePromise);
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
      });
      return;
    }

    default:
      throw new Error(
        `Unknown cloud subcommand '${subcmd}'. Expected: init, provision, deploy, status, peers, verify-anchor, export-snapshot, env, preview, serve.`,
      );
  }
}

async function main() {
  const rawArgs = process.argv.slice(2);
  if (rawArgs[0] === "setup") {
    await runAgentSetup(rawArgs.slice(1));
    return;
  }

  const { positionals, flags } = parseFlags(rawArgs);
  const [cmd, ...rest] = positionals;

  if (flags.version) {
    process.stdout.write("1.0.0\n");
    return;
  }
  if (!cmd || flags.help) {
    printHelp();
    return;
  }

  switch (cmd) {
    case "init": {
      const targetDir = rest[0] || "./my-muabase-app";
      const template = flags.template || "rental";
      const appName = flags.name || basename(resolve(targetDir));
      const res = writeScaffoldToDisk(targetDir, {
        appName,
        template,
        endpoint: flags.endpoint,
        transport: flags.transport,
        locale: flags.locale,
        account: flags.account,
        mcpBinPath: MCP_BIN,
      });
      emit(
        {
          ok: true,
          appName: res.appName,
          template: res.template.id,
          directory: res.directory,
          files: Object.keys(res.files),
        },
        flags.json,
        [
          `Scaffolded Muabase app '${res.appName}' (${res.template.title}) in ${res.directory}`,
          `Files (${res.fileCount}): ${Object.keys(res.files).join(", ")}`,
          `Next: cd ${targetDir} && node --test test/invariants.test.mjs`,
        ],
      );
      return;
    }

    case "dev": {
      const projectDir = rest[0] || ".";
      const plan = buildDevPlan({
        projectDir,
        mode: flags.mode || "dev",
        anchorInterval: flags.anchorInterval ? Number(flags.anchorInterval) : 64,
        port: flags.port ? Number(flags.port) : 8080,
        edgePort: flags.edgePort ? Number(flags.edgePort) : 8085,
        studioPort: flags.studioPort ? Number(flags.studioPort) : 54323,
        dataDir: flags.data,
        binary: flags.binary,
        edgeBinary: flags.edgeBinary,
        watchDirs: flags.watch,
        noStudio: flags.noStudio,
        noEdge: flags.noEdge,
      });
      const out = await runDevStack(plan, {
        dryRun: flags.dryRun,
        onReload: ({ target, filename }) => {
          if (!flags.json) {
            process.stderr.write(
              `[muabase dev] change detected in ${target}${filename ? `/${filename}` : ""} (preserving open SSE clients)\n`,
            );
          }
        },
      });
      emit(out, flags.json, [
        `Muabase Dev (${out.mode} mode, runtime=${out.runtime}${out.dryRun ? ", dry-run" : ""})`,
        `  Endpoint:  ${out.endpoint}`,
        `  Realtime:  ${out.nativeDiffSseUrl}`,
        `  muanode:   ${out.muanode.found ? out.muanode.binary : `not found (Docker Compose: ${out.dockerComposeFallback})`}`,
        `  mua-edge:  ${out.edge.enabled ? (out.edge.found ? `${out.edge.binary} (${out.edge.endpoint})` : `not found (${out.edge.endpoint})`) : "disabled"}`,
        `  Studio:    ${out.studio.enabled ? out.studio.url : "disabled"}`,
        `  Watching:  ${out.watchTargets.length ? out.watchTargets.join(", ") : "(none)"}`,
      ]);
      return;
    }

    case "gen": {
      const abiPath = rest[0];
      if (!abiPath) {
        throw new Error("Usage: muabase gen <abi.json> [--out <dir>] [--json]");
      }
      const outDir = flags.out || "./src/generated";
      const res = generateClientFromFile(abiPath, outDir);
      emit(res, flags.json, [
        `Generated typed client for '${res.service}' -> ${res.outputFile}`,
        `  Public tables:  ${res.publicTables.join(", ") || "(none)"}`,
        `  Private tables: ${res.privateTables.join(", ") || "(none — accessible via #[view] only)"}`,
        `  Views:          ${res.views.join(", ") || "(none)"}`,
        `  Actions:        ${res.actions.join(", ") || "(none)"}`,
      ]);
      return;
    }

    case "doctor":
      await runDoctor(flags);
      return;

    case "services":
      emit(
        { count: MUABASE_SERVICES.length, services: MUABASE_SERVICES },
        flags.json,
        MUABASE_SERVICES.map(
          (s) => `${s.slug.padEnd(12)} tables=[${s.tables.join(",")}]  actions=${s.actions.length}`,
        ),
      );
      return;

    case "invariants":
      emit(MUABASE_INVARIANTS, flags.json);
      return;

    case "translate": {
      const matches = translateTerminology(rest[0] || "");
      emit(
        { query: rest[0] || null, count: matches.length, matches },
        flags.json,
        matches.map(
          (m) => `${m.key.padEnd(22)} -> "${m.service}" | ${m.institutional} | ${m.muamalat}`,
        ),
      );
      return;
    }

    case "split": {
      const mode = flags.mode || "COMMERCIAL_93_4_3";
      const amount = Number(flags.amount);
      let res;
      if (mode === "ZAKAT_TAMLIK_100") {
        res = computeZakatTamlikSplit(amount, Number(flags.tip || 0), Number(flags.fee || 0));
      } else if (
        mode === "COMMERCIAL_GOVERNED" ||
        flags.saasBps !== undefined ||
        flags.riskPoolBps !== undefined ||
        flags.custodianBps !== undefined
      ) {
        res = computeGovernedCommercialSplit(
          amount,
          flags.saasBps !== undefined ? Number(flags.saasBps) : 300,
          flags.riskPoolBps !== undefined ? Number(flags.riskPoolBps) : 400,
          flags.custodianBps !== undefined ? Number(flags.custodianBps) : 0,
        );
      } else {
        res = computeCommercialSplitCents(amount);
      }
      emit(res, flags.json);
      return;
    }

    case "preview": {
      const [service, action, payloadStr] = rest;
      if (!service || !action || !payloadStr) {
        throw new Error(
          "Usage: muabase preview <service> <action> '<json>' [--custody-mode <MODE>] [--reversibility <KIND>] [--json]",
        );
      }
      const parsed = JSON.parse(payloadStr);
      const hasEnvelope =
        parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        (parsed.params !== undefined ||
          parsed.flows !== undefined ||
          parsed.custodyMode !== undefined ||
          parsed.custody_mode !== undefined ||
          parsed.reversibility !== undefined);
      const rawParams = hasEnvelope
        ? parsed.params && typeof parsed.params === "object"
          ? parsed.params
          : {}
        : parsed && typeof parsed === "object"
          ? parsed
          : {};
      const params = {};
      for (const [k, v] of Object.entries(rawParams)) {
        if (v === undefined || v === null) continue;
        params[k] = typeof v === "object" ? JSON.stringify(v) : String(v);
      }
      const custodyMode =
        flags.custodyMode || parsed?.custodyMode || parsed?.custody_mode || "WADIAH_TRUST";
      const defaultRev =
        service === "waqf" && action === "createEndowment"
          ? "IRREVERSIBLE_CORPUS_LOCK"
          : service === "escrow"
            ? "DISPUTE_FREEZABLE"
            : service === "auth-delg" || action === "setCustodyPolicy"
              ? "TIMELOCKED_MIGRATION"
              : "REVERSIBLE";
      const reversibility = flags.reversibility || parsed?.reversibility || defaultRev;
      const preview = previewIntent({
        service,
        action,
        custodyMode,
        reversibility,
        params,
        flows: Array.isArray(parsed?.flows) ? parsed.flows : [],
        systemGuarantees: parsed?.systemGuarantees,
        userChoices: parsed?.userChoices,
      });
      emit(preview, flags.json, [
        `IntentPreview (${preview.version})`,
        `  Service/Action: ${preview.service}.${preview.action}`,
        `  Custody Mode:   ${preview.custodyMode}`,
        `  Reversibility:  ${preview.reversibility}`,
        `  Intent Hash:    ${preview.intentHash}`,
        `  Guarantees:     ${preview.systemGuarantees.join(" | ")}`,
        `  Your Choices:   ${preview.userChoices.join(" | ")}`,
      ]);
      return;
    }

    case "hash": {
      const input = rest.join(" ");
      if (!input) {
        throw new Error("Usage: muabase hash <text> [--salt <salt>] [--json]");
      }
      const raw = flags.salt ? `${flags.salt}:${input}` : input;
      const digest = sha256Hex(raw, true);
      emit({ algorithm: "SHA-256", salted: Boolean(flags.salt), digest }, flags.json, [digest]);
      return;
    }

    case "query": {
      const [service, query] = rest;
      if (!service || !query) {
        throw new Error("Usage: muabase query <service> <graphql> [--json]");
      }
      const srv = createMuabaseMcpServer({
        endpoint: flags.endpoint,
        transport: flags.transport,
        account: flags.account,
        locale: flags.locale,
      });
      const out = await srv.callTool("muabase_query_graphql", { service, query });
      const parsed = JSON.parse(out.content[0].text);
      if (out.isError) {
        process.stderr.write(JSON.stringify(parsed, null, 2) + "\n");
        process.exit(1);
      }
      emit(parsed, true);
      return;
    }

    case "sql": {
      const [service, sqlText] = rest;
      if (!service || !sqlText) {
        throw new Error('Usage: muabase sql <service> "<SELECT ...>" [--params \'[...]\'] [--dry-run] [--json]');
      }
      let params = [];
      if (flags.params) {
        params = JSON.parse(flags.params);
        if (!Array.isArray(params)) {
          throw new Error("--params must be a JSON array");
        }
      }
      const srv = createMuabaseMcpServer({
        endpoint: flags.endpoint,
        transport: flags.transport,
        account: flags.account,
        locale: flags.locale,
      });
      const out = await srv.callTool("muabase_query_sql", {
        service,
        sql: sqlText,
        params,
        dryRun: flags.dryRun,
      });
      const parsed = JSON.parse(out.content[0].text);
      if (out.isError) {
        process.stderr.write(JSON.stringify(parsed, null, 2) + "\n");
        process.exit(1);
      }
      emit(parsed, true);
      return;
    }

    case "call": {
      const [service, action, payloadStr] = rest;
      if (!service || !action || !payloadStr) {
        throw new Error("Usage: muabase call <service> <action> '<json>' [--dry-run] [--json]");
      }
      const payload = JSON.parse(payloadStr);
      const srv = createMuabaseMcpServer({
        endpoint: flags.endpoint,
        transport: flags.transport,
        account: flags.account,
        locale: flags.locale,
      });
      const out = await srv.callTool("muabase_call_action", {
        service,
        action,
        payload,
        dryRun: flags.dryRun,
      });
      const parsed = JSON.parse(out.content[0].text);
      if (out.isError) {
        process.stderr.write(JSON.stringify(parsed, null, 2) + "\n");
        process.exit(1);
      }
      emit(parsed, true);
      return;
    }

    case "cloud":
      await runCloudCommand(rest, flags);
      return;

    case "schema-diff": {
      const [oldPath, newPath] = rest;
      if (!oldPath || !newPath) {
        throw new Error("Usage: muabase schema-diff <old-abi.json> <new-abi.json> [--json]");
      }
      const oldAbi = JSON.parse(readFileSync(resolve(oldPath), "utf8"));
      const newAbi = JSON.parse(readFileSync(resolve(newPath), "utf8"));
      const report = diffServiceAbi(oldAbi, newAbi);
      emit(report, flags.json, [
        `Schema Diff (${report.service}): ${report.changes.length} change(s)`,
        `  Breaking: ${report.isBreaking} | Requires IntentPreview: ${report.requiresIntentPreview}`,
        ...report.changes.map((c) => `  - [${c.kind}] ${c.target}: ${c.detail}`),
      ]);
      if (report.isBreaking) {
        process.exit(2);
      }
      return;
    }

    case "branch": {
      const branchName = (rest[0] || flags.name || "").trim();
      const fromDir = rest[1] || flags.dataDir;
      const outDir = flags.out || (branchName ? resolve(".muabase", "branches", branchName) : "");
      if (!branchName || !fromDir) {
        throw new Error("Usage: muabase branch <name> <from-data-dir> [--out <dir>] [--json]");
      }
      const resolvedFrom = resolve(fromDir);
      const resolvedOut = resolve(outDir);
      if (!existsSync(resolvedFrom)) {
        throw new Error(`Source data directory not found: ${resolvedFrom}`);
      }
      mkdirSync(resolvedOut, { recursive: true });
      cpSync(resolvedFrom, resolvedOut, { recursive: true, force: true });
      const manifest = {
        version: "muabase.branch.v1",
        branchName,
        parentDataDir: resolvedFrom,
        outDir: resolvedOut,
      };
      writeFileSync(
        join(resolvedOut, "branch-manifest.json"),
        JSON.stringify(manifest, null, 2) + "\n",
        "utf8",
      );
      emit(manifest, flags.json, [
        `Created Muabase Preview Branch '${branchName}'`,
        `  Parent: ${resolvedFrom}`,
        `  Branch: ${resolvedOut}`,
      ]);
      return;
    }

    case "mcp":
      startStdioServer({
        endpoint: flags.endpoint,
        transport: flags.transport,
        account: flags.account,
        locale: flags.locale,
      });
      return;

    default:
      throw new Error(`Unknown command '${cmd}'. Run 'muabase --help' for usage.`);
  }
}

main().catch((err) => {
  process.stderr.write(`Error: ${err.message}\n`);
  process.exit(1);
});
