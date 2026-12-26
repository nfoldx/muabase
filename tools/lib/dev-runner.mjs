import { existsSync, mkdirSync, watch as fsWatch } from "node:fs";
import { spawn } from "node:child_process";
import { resolve, join, delimiter } from "node:path";
import { REPO_ROOT } from "./agent-targets.mjs";

export const VALID_EXECUTION_MODES = ["dev", "anchored", "witnessed", "federated"];
export const DEFAULT_LOCAL_DEV_MODE = "dev";
export const DEFAULT_PRODUCTION_MODE = "anchored";

function isValidPort(port) {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

export function findPsinodeBinary({
  explicitPath,
  repoRoot = REPO_ROOT,
  env = process.env,
} = {}) {
  const candidates = [];
  if (explicitPath) candidates.push(resolve(explicitPath));
  if (env.MUABASE_PSINODE_BIN) candidates.push(resolve(env.MUABASE_PSINODE_BIN));
  candidates.push(join(repoRoot, "build", "psinode"));
  candidates.push(join(repoRoot, "psidk", "bin", "psinode"));

  const pathEntries = (env.PATH || "").split(delimiter).filter(Boolean);
  for (const dir of pathEntries) {
    candidates.push(join(dir, "psinode"));
  }

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return { found: true, path: candidate, searched: candidates };
    }
  }
  return { found: false, path: null, searched: candidates };
}

export function findMuaEdgeBinary({
  explicitPath,
  repoRoot = REPO_ROOT,
  env = process.env,
} = {}) {
  const exe = process.platform === "win32" ? "mua-edge.exe" : "mua-edge";
  const candidates = [];
  if (explicitPath) candidates.push(resolve(explicitPath));
  if (env.MUABASE_EDGE_BIN) candidates.push(resolve(env.MUABASE_EDGE_BIN));
  candidates.push(join(repoRoot, "rust", "target", "release", exe));
  candidates.push(join(repoRoot, "rust", "target", "debug", exe));

  const pathEntries = (env.PATH || "").split(delimiter).filter(Boolean);
  for (const dir of pathEntries) {
    candidates.push(join(dir, exe));
  }

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return { found: true, path: candidate, searched: candidates };
    }
  }
  return { found: false, path: null, searched: candidates };
}

export function buildDevPlan({
  projectDir = ".",
  mode = DEFAULT_LOCAL_DEV_MODE,
  anchorInterval = 64,
  port = 8080,
  edgePort = 8085,
  studioPort = 54323,
  dataDir,
  binary,
  edgeBinary,
  watchDirs,
  noStudio = false,
  noEdge = false,
  repoRoot = REPO_ROOT,
  env = process.env,
} = {}) {
  if (!VALID_EXECUTION_MODES.includes(mode)) {
    throw new Error(
      `Invalid execution mode '${mode}'. Expected one of: ${VALID_EXECUTION_MODES.join(", ")}`,
    );
  }
  const parsedPort = Number(port);
  const parsedEdgePort = Number(edgePort);
  const parsedStudioPort = Number(studioPort);
  const parsedAnchorInterval = Number(anchorInterval);
  if (!isValidPort(parsedPort)) {
    throw new Error(`Invalid --port '${port}' (must be an integer 1..65535)`);
  }
  if (!noEdge && !isValidPort(parsedEdgePort)) {
    throw new Error(`Invalid --edge-port '${edgePort}' (must be an integer 1..65535)`);
  }
  if (!noStudio && !isValidPort(parsedStudioPort)) {
    throw new Error(`Invalid --studio-port '${studioPort}' (must be an integer 1..65535)`);
  }
  if (!Number.isInteger(parsedAnchorInterval) || parsedAnchorInterval < 1) {
    throw new Error(`Invalid --anchor-interval '${anchorInterval}' (must be a positive integer)`);
  }

  const resolvedProjectDir = resolve(projectDir);
  const resolvedDataDir = dataDir
    ? resolve(dataDir)
    : join(resolvedProjectDir, ".muabase", "data");
  const binInfo = findPsinodeBinary({ explicitPath: binary, repoRoot, env });
  const edgeBinInfo = findMuaEdgeBinary({ explicitPath: edgeBinary, repoRoot, env });

  const psinodeArgs = [
    resolvedDataDir,
    "--mode",
    mode,
    "--listen",
    `127.0.0.1:${parsedPort}`,
  ];
  if (mode === "anchored" || mode === "witnessed") {
    psinodeArgs.push("--anchor-interval", String(parsedAnchorInterval));
  }

  const defaultWatchCandidates = [
    join(resolvedProjectDir, "src"),
    join(resolvedProjectDir, "services"),
    join(resolvedProjectDir, "muabase.json"),
  ];
  const resolvedWatchTargets = (
    watchDirs && watchDirs.length > 0
      ? watchDirs.map((d) => resolve(resolvedProjectDir, d))
      : defaultWatchCandidates
  ).filter((p) => existsSync(p));

  const studioDir = join(repoRoot, "packages", "user", "Studio", "ui");
  const studioEnabled = !noStudio && existsSync(join(studioDir, "package.json"));

  return {
    ok: true,
    mode,
    defaultProductionMode: DEFAULT_PRODUCTION_MODE,
    localDevMode: DEFAULT_LOCAL_DEV_MODE,
    multiSovereignOptInMode: "federated",
    anchorInterval: parsedAnchorInterval,
    projectDir: resolvedProjectDir,
    dataDir: resolvedDataDir,
    endpoint: `http://127.0.0.1:${parsedPort}`,
    realtimeSseUrl: `http://127.0.0.1:${parsedPort}/events/sse`,
    studio: {
      enabled: studioEnabled,
      url: studioEnabled ? `http://127.0.0.1:${parsedStudioPort}` : null,
      dir: studioEnabled ? studioDir : null,
    },
    psinode: {
      found: binInfo.found,
      binary: binInfo.path,
      args: psinodeArgs,
    },
    edge: {
      enabled: !noEdge,
      found: edgeBinInfo.found,
      binary: edgeBinInfo.path,
      endpoint: !noEdge ? `http://127.0.0.1:${parsedEdgePort}` : null,
      bindAddr: `127.0.0.1:${parsedEdgePort}`,
      deliveryLog: join(resolvedDataDir, "mua-edge-deliveries.jsonl"),
    },
    dockerFallback: `docker run --rm -p ${parsedPort}:${parsedPort} -v "${resolvedDataDir}:/data" ghcr.io/tseyt/muabase-psinode:latest /data --mode ${mode} --listen 0.0.0.0:${parsedPort}`,
    watchTargets: resolvedWatchTargets,
    hotReloadPolicy: "preserve-sse-connections",
  };
}

export async function runDevStack(plan, { dryRun = false, onReload } = {}) {
  if (dryRun) {
    return { ...plan, dryRun: true };
  }

  if (!plan.psinode.found || !plan.psinode.binary) {
    throw new Error(
      `Prebuilt 'psinode' binary not found in PATH, build/, or psidk/bin/. ` +
        `Run with Docker instead:\n  ${plan.dockerFallback}\n` +
        `Or build from source: see doc/BUILD_FROM_SOURCE.md`,
    );
  }

  mkdirSync(plan.dataDir, { recursive: true });

  const children = [];
  const watchers = [];

  const nodeProc = spawn(plan.psinode.binary, plan.psinode.args, {
    stdio: "inherit",
    env: process.env,
  });
  children.push(nodeProc);

  if (plan.edge?.enabled && plan.edge.found && plan.edge.binary) {
    const edgeProc = spawn(plan.edge.binary, [], {
      stdio: "inherit",
      env: {
        ...process.env,
        MUA_EDGE_BIND_ADDR: plan.edge.bindAddr,
        MUA_EDGE_MUANODE_ADDR: plan.endpoint.replace(/^https?:\/\//, ""),
        MUA_EDGE_DELIVERY_LOG: plan.edge.deliveryLog,
      },
    });
    children.push(edgeProc);
  }

  for (const target of plan.watchTargets) {
    try {
      const w = fsWatch(target, { recursive: false }, (eventType, filename) => {
        if (onReload) {
          onReload({ eventType, target, filename: filename || null });
        }
      });
      watchers.push(w);
    } catch {
      // Non-fatal if OS watch limit is reached for a target
    }
  }

  const shutdown = () => {
    for (const w of watchers) w.close();
    for (const child of children) {
      if (!child.killed) child.kill("SIGTERM");
    }
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  return new Promise((resolvePromise, rejectPromise) => {
    nodeProc.once("error", (err) => {
      shutdown();
      rejectPromise(err);
    });
    nodeProc.once("exit", (code) => {
      shutdown();
      resolvePromise({ ...plan, dryRun: false, exitCode: code ?? 0 });
    });
  });
}
