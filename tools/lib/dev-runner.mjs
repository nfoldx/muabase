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

export function findMuanodeBinary({
  explicitPath,
  repoRoot = REPO_ROOT,
  env = process.env,
} = {}) {
  const exe = process.platform === "win32" ? "muanode.exe" : "muanode";
  const candidates = [];
  if (explicitPath) candidates.push(resolve(explicitPath));
  if (env.MUABASE_NODE_BIN) candidates.push(resolve(env.MUABASE_NODE_BIN));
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

export async function waitForHealthCheck(
  url,
  { timeoutMs = 15_000, intervalMs = 200, fetchImpl = globalThis.fetch } = {},
) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "health check timed out";
  while (Date.now() < deadline) {
    try {
      const res = await fetchImpl(url, { method: "GET" });
      if (res.ok) {
        return { ok: true, url, status: res.status };
      }
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return { ok: false, url, error: lastError };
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
  const muanodeBinInfo = findMuanodeBinary({ explicitPath: binary, repoRoot, env });
  const psinodeBinInfo = findPsinodeBinary({ explicitPath: binary, repoRoot, env });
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
  const composeFile = join(repoRoot, "docker-compose.muabase.yml");
  const runtime = muanodeBinInfo.found
    ? "muanode"
    : psinodeBinInfo.found
      ? "psinode"
      : "docker-compose";

  return {
    ok: true,
    runtime,
    mode,
    defaultProductionMode: DEFAULT_PRODUCTION_MODE,
    localDevMode: DEFAULT_LOCAL_DEV_MODE,
    multiSovereignOptInMode: "federated",
    anchorInterval: parsedAnchorInterval,
    projectDir: resolvedProjectDir,
    dataDir: resolvedDataDir,
    endpoint: `http://127.0.0.1:${parsedPort}`,
    realtimeSseUrl: `http://127.0.0.1:${parsedPort}/events/sse`,
    nativeDiffSseUrl: `http://127.0.0.1:${parsedPort}/native/events/diff`,
    studio: {
      enabled: studioEnabled,
      port: parsedStudioPort,
      url: studioEnabled ? `http://127.0.0.1:${parsedStudioPort}` : null,
      dir: studioEnabled ? studioDir : null,
      healthUrl: studioEnabled ? `http://127.0.0.1:${parsedStudioPort}` : null,
    },
    muanode: {
      found: muanodeBinInfo.found,
      binary: muanodeBinInfo.path,
      bindAddr: `127.0.0.1:${parsedPort}`,
      healthUrl: `http://127.0.0.1:${parsedPort}/native/status`,
      env: {
        MUABASE_NODE_MODE: mode,
        MUABASE_BIND_ADDR: `127.0.0.1:${parsedPort}`,
        MUABASE_DATA_DIR: resolvedDataDir,
      },
    },
    psinode: {
      found: psinodeBinInfo.found,
      binary: psinodeBinInfo.path,
      args: psinodeArgs,
    },
    edge: {
      enabled: !noEdge,
      found: edgeBinInfo.found,
      binary: edgeBinInfo.path,
      endpoint: !noEdge ? `http://127.0.0.1:${parsedEdgePort}` : null,
      bindAddr: `127.0.0.1:${parsedEdgePort}`,
      healthUrl: !noEdge ? `http://127.0.0.1:${parsedEdgePort}/edge/status` : null,
      deliveryLog: join(resolvedDataDir, "mua-edge-deliveries.jsonl"),
      retryQueueLog: join(resolvedDataDir, "mua-edge-retry-queue.jsonl"),
      deadLetterLog: join(resolvedDataDir, "mua-edge-dead-letters.jsonl"),
    },
    dockerComposeFallback: `MUABASE_NODE_MODE=${mode} MUABASE_PORT=${parsedPort} MUA_EDGE_PORT=${parsedEdgePort} docker compose -f "${composeFile}" up`,
    dockerFallback: `docker run --rm -p ${parsedPort}:8080 -e MUABASE_NODE_MODE=${mode} -v "${resolvedDataDir}:/data" ghcr.io/nfoldx/muabase:latest muanode`,
    watchTargets: resolvedWatchTargets,
    hotReloadPolicy: "preserve-sse-connections",
  };
}

export async function runDevStack(
  plan,
  { dryRun = false, onReload, healthTimeoutMs = 15_000, spawnStudio = true } = {},
) {
  if (dryRun) {
    return { ...plan, dryRun: true };
  }

  mkdirSync(plan.dataDir, { recursive: true });

  const children = [];
  const watchers = [];
  let primaryProc;
  let primaryHealthUrl = null;

  if (plan.muanode?.found && plan.muanode.binary) {
    primaryProc = spawn(plan.muanode.binary, [], {
      stdio: "inherit",
      env: {
        ...process.env,
        ...plan.muanode.env,
      },
    });
    primaryHealthUrl = plan.muanode.healthUrl;
    children.push(primaryProc);
  } else if (plan.psinode?.found && plan.psinode.binary) {
    primaryProc = spawn(plan.psinode.binary, plan.psinode.args, {
      stdio: "inherit",
      env: process.env,
    });
    children.push(primaryProc);
  } else {
    const composeFile = join(REPO_ROOT, "docker-compose.muabase.yml");
    if (existsSync(composeFile)) {
      primaryProc = spawn(
        "docker",
        ["compose", "-f", composeFile, "up"],
        {
          stdio: "inherit",
          env: {
            ...process.env,
            MUABASE_NODE_MODE: plan.mode,
            MUABASE_DATA_DIR: plan.dataDir,
            MUABASE_PORT: String(new URL(plan.endpoint).port || 8080),
            MUA_EDGE_PORT: plan.edge?.endpoint ? String(new URL(plan.edge.endpoint).port || 8085) : "8085",
          },
        },
      );
      children.push(primaryProc);
    } else {
      throw new Error(
        `Neither 'muanode' nor 'psinode' binary was found locally.\n` +
          `Build Rust-native binaries:\n  cargo build --release --manifest-path rust/Cargo.toml --bin muanode --bin mua-edge\n` +
          `Or boot with Docker Compose:\n  ${plan.dockerComposeFallback}`,
      );
    }
  }

  const health = {};
  if (primaryHealthUrl) {
    health.muanode = await waitForHealthCheck(primaryHealthUrl, { timeoutMs: healthTimeoutMs });
  }

  if (plan.edge?.enabled && plan.edge.found && plan.edge.binary) {
    const edgeProc = spawn(plan.edge.binary, [], {
      stdio: "inherit",
      env: {
        ...process.env,
        MUA_EDGE_BIND_ADDR: plan.edge.bindAddr,
        MUA_EDGE_MUANODE_ADDR: plan.endpoint.replace(/^https?:\/\//, ""),
        MUA_EDGE_DELIVERY_LOG: plan.edge.deliveryLog,
        MUA_EDGE_RETRY_QUEUE_LOG: plan.edge.retryQueueLog,
        MUA_EDGE_DEAD_LETTER_LOG: plan.edge.deadLetterLog,
      },
    });
    children.push(edgeProc);
    if (plan.edge.healthUrl) {
      health.edge = await waitForHealthCheck(plan.edge.healthUrl, { timeoutMs: healthTimeoutMs });
    }
  }

  if (
    spawnStudio &&
    plan.studio?.enabled &&
    plan.studio.dir &&
    existsSync(join(plan.studio.dir, "node_modules"))
  ) {
    const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
    const studioProc = spawn(
      npmCmd,
      ["run", "dev", "--", "--host", "127.0.0.1", "--port", String(plan.studio.port || 54323)],
      {
        cwd: plan.studio.dir,
        stdio: "inherit",
        env: {
          ...process.env,
          VITE_MUABASE_ENDPOINT: plan.endpoint,
          ...(plan.edge?.endpoint ? { VITE_MUABASE_EDGE_ENDPOINT: plan.edge.endpoint } : {}),
        },
      },
    );
    children.push(studioProc);
    if (plan.studio.healthUrl) {
      health.studio = await waitForHealthCheck(plan.studio.healthUrl, { timeoutMs: healthTimeoutMs });
    }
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
    primaryProc.once("error", (err) => {
      shutdown();
      rejectPromise(err);
    });
    primaryProc.once("exit", (code) => {
      shutdown();
      resolvePromise({ ...plan, dryRun: false, health, exitCode: code ?? 0 });
    });
  });
}
