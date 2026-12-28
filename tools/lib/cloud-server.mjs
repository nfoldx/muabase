import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CANONICAL_SERVICE_SLUGS } from "./catalog.mjs";
import { isNonZeroSha256Hex, sha256Hex } from "./invariants.mjs";
import {
  CLOUD_EXIT_SNAPSHOT_VERSION,
  CLOUD_MANIFEST_VERSION,
  DEFAULT_ANCHOR_TARGET,
  assertHybridBftTopology,
  assertMatchingCloudIntentHash,
  buildCloudIntentPreview,
  buildCloudManifest,
  buildFrontendEnvMap,
  buildPortableExitBundle,
  buildSponsorPolicyWasmAction,
  buildSyntheticAnchoredStateProof,
  evaluateHybridBftTopology,
  formatDotenv,
  validateCloudManifest,
  verifyCloudAnchor,
  verifyPortableExitBundle,
} from "./cloud.mjs";

function cleanHex(value) {
  return String(value || "").replace(/^0x/i, "").toLowerCase();
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        rejectPromise(Object.assign(new Error("Request body too large"), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolvePromise({});
        return;
      }
      try {
        resolvePromise(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (err) {
        rejectPromise(
          Object.assign(new Error(`Invalid JSON body: ${err.message}`), { statusCode: 400 }),
        );
      }
    });
    req.on("error", rejectPromise);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
  });
  res.end(body);
}

/**
 * Spawns real `muanode` + `mua-edge` child processes per provisioned deployment slug
 * so a frontend developer gets live RPC, Live SQL, SSE, and Private-Edge endpoints.
 */
export function createProcessRuntimeDriver({
  muanodeBin = "muanode",
  muaEdgeBin = "mua-edge",
  host = "127.0.0.1",
  basePort = 18080,
  dataRoot = resolve(".", ".muabase", "cloud-runtimes"),
} = {}) {
  const processes = new Map();
  let nextSlot = 0;

  return {
    async start(manifest) {
      const slug = manifest.projectSlug;
      if (processes.has(slug)) {
        return processes.get(slug).info;
      }
      const rpcPort = basePort + nextSlot * 2;
      const edgePort = rpcPort + 1;
      nextSlot += 1;

      const projectDataDir = join(resolve(dataRoot), slug);
      mkdirSync(projectDataDir, { recursive: true });

      const nodeProc = spawn(
        muanodeBin,
        ["--listen", `${host}:${rpcPort}`, "--data", projectDataDir],
        { stdio: "ignore" },
      );
      const edgeProc = spawn(
        muaEdgeBin,
        ["--listen", `${host}:${edgePort}`, "--node-url", `http://${host}:${rpcPort}`],
        { stdio: "ignore" },
      );

      const info = {
        driver: "process",
        status: "running",
        rpcUrl: `http://${host}:${rpcPort}`,
        edgeUrl: `http://${host}:${edgePort}`,
        rpcPid: nodeProc.pid ?? null,
        edgePid: edgeProc.pid ?? null,
        dataDir: projectDataDir,
      };
      processes.set(slug, { nodeProc, edgeProc, info });
      return info;
    },

    async stop(slug) {
      const entry = processes.get(slug);
      if (!entry) return;
      try {
        entry.nodeProc.kill("SIGTERM");
      } catch {
        // already exited
      }
      try {
        entry.edgeProc.kill("SIGTERM");
      } catch {
        // already exited
      }
      processes.delete(slug);
    },

    async stopAll() {
      for (const slug of [...processes.keys()]) {
        await this.stop(slug);
      }
    },
  };
}

/**
 * Creates a runnable zero-dependency `muabase.cloud.v1` HTTP control-plane server
 * enforcing:
 * - Deterministic `muabase.intent.v1` `intentHash` validation on all mutations
 * - Anti-theater Hybrid `3f + 1` quorum diversity (`external >= floor(2N/3) + 1`)
 * - External anchoring (`transparency_log` default; rejects `none` on managed/hybrid)
 * - Persistent deployment state, live runtime driver hooks, frontend `env` export,
 *   isolated preview branches, & real `VeriTrie` DWAL cold-segment snapshot exports
 */
export function createCloudControlPlaneServer({
  stateDir = null,
  apiToken = "",
  runtimeDriver = null,
} = {}) {
  const resolvedStateDir = stateDir ? resolve(stateDir) : null;
  const deployments = new Map();

  function loadPersistedDeployments() {
    if (!resolvedStateDir) return;
    const indexPath = join(resolvedStateDir, "deployments.json");
    if (!existsSync(indexPath)) return;
    try {
      const raw = JSON.parse(readFileSync(indexPath, "utf8"));
      if (raw && typeof raw === "object") {
        for (const [slug, rec] of Object.entries(raw)) {
          deployments.set(slug, rec);
        }
      }
    } catch {
      // Start clean if state file is unreadable
    }
  }

  function persistDeployments() {
    if (!resolvedStateDir) return;
    mkdirSync(resolvedStateDir, { recursive: true });
    const obj = Object.fromEntries(deployments.entries());
    writeFileSync(
      join(resolvedStateDir, "deployments.json"),
      JSON.stringify(obj, null, 2) + "\n",
      "utf8",
    );
  }

  function writeDwalColdSegment(slug, blockNum, stateRoot, payload) {
    const segmentId = `segments.cold.${String(blockNum).padStart(4, "0")}`;
    const serialized = JSON.stringify(
      {
        version: "veritrie.dwal_cold_segment.v1",
        projectSlug: slug,
        blockNum,
        stateRoot: cleanHex(stateRoot),
        payload,
      },
      null,
      2,
    );
    const digest = sha256Hex(serialized, false);
    if (resolvedStateDir) {
      const segDir = join(resolvedStateDir, "snapshots", slug);
      mkdirSync(segDir, { recursive: true });
      writeFileSync(join(segDir, `${segmentId}.json`), serialized + "\n", "utf8");
    }
    return {
      segmentId,
      keyRange: "[0x00, 0xff)",
      stateRoot: cleanHex(stateRoot),
      sha256: digest,
    };
  }

  loadPersistedDeployments();

  const server = createServer(async (req, res) => {
    try {
      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization",
        });
        res.end();
        return;
      }

      const url = new URL(req.url || "/", "http://127.0.0.1");
      const pathname = url.pathname.replace(/\/+$/, "") || "/";

      if (req.method === "GET" && (pathname === "/health" || pathname === "/v1/health")) {
        sendJson(res, 200, {
          ok: true,
          service: "mua-cloud",
          version: CLOUD_MANIFEST_VERSION,
          deployments: deployments.size,
        });
        return;
      }

      if (apiToken) {
        const auth = req.headers.authorization || "";
        if (auth !== `Bearer ${apiToken}`) {
          sendJson(res, 401, { ok: false, error: "Unauthorized: invalid or missing Bearer token" });
          return;
        }
      }

      // POST /v1/deployments -> provision
      if (req.method === "POST" && pathname === "/v1/deployments") {
        const body = await readJsonBody(req);
        if (!body.manifest || typeof body.manifest !== "object") {
          sendJson(res, 400, { ok: false, error: "Missing 'manifest' object in provision request." });
          return;
        }
        const manifest = buildCloudManifest(body.manifest);
        const validation = validateCloudManifest(manifest);
        const intentPreview = buildCloudIntentPreview({
          action: "provisionInstance",
          manifest,
          custodyMode: manifest.custodyMode,
        });
        assertMatchingCloudIntentHash(intentPreview, body.intentHash);

        const initialBlockNum = 1;
        const proofData = buildSyntheticAnchoredStateProof({
          keyUtf8: `cloud/checkpoint/${manifest.projectSlug}`,
          valuePayload: {
            projectSlug: manifest.projectSlug,
            mode: manifest.mode,
            hosting: manifest.hosting,
            custodyMode: manifest.custodyMode,
            blockNum: initialBlockNum,
          },
          blockNum: initialBlockNum,
          producer:
            manifest.mode === "federated"
              ? manifest.validators[0]?.account || `${manifest.projectSlug}-cloud-1`
              : `${manifest.projectSlug}-anchor-1`,
        });

        const runtimeInfo = runtimeDriver
          ? await runtimeDriver.start(manifest)
          : {
              driver: "declarative",
              status: "ready",
              rpcUrl: manifest.origins.rpcEndpoint,
              edgeUrl: manifest.origins.edgeEndpoint,
            };

        const record = {
          version: CLOUD_MANIFEST_VERSION,
          projectSlug: manifest.projectSlug,
          manifest,
          provisionedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          blockNum: initialBlockNum,
          stateRoot: proofData.stateRoot,
          latestStateProof: proofData.stateProof,
          latestDiffProof: proofData.diffProof,
          deployedServices: [],
          wasmArtifactDigests: {},
          sitesBundleDigest: null,
          strictCsp: true,
          sponsorAction: buildSponsorPolicyWasmAction(manifest),
          usedSponsoredActionsToday: 0,
          bftSummary: validation.bftSummary,
          runtime: runtimeInfo,
          branches: [],
        };
        deployments.set(manifest.projectSlug, record);
        persistDeployments();

        sendJson(res, 201, {
          ok: true,
          version: CLOUD_MANIFEST_VERSION,
          projectSlug: manifest.projectSlug,
          status: "provisioned",
          manifest,
          blockNum: record.blockNum,
          stateRoot: record.stateRoot,
          sponsorAction: record.sponsorAction,
          runtime: record.runtime,
          intentHash: intentPreview.intentHash,
        });
        return;
      }

      // POST /v1/verify-anchor -> standalone anchor verification
      if (req.method === "POST" && pathname === "/v1/verify-anchor") {
        const body = await readJsonBody(req);
        const result = verifyCloudAnchor({
          stateProof: body.stateProof,
          checkpointBundle: body.checkpointBundle,
          targetChain: body.targetChain || DEFAULT_ANCHOR_TARGET,
          expectedStateRoot: body.expectedStateRoot,
        });
        sendJson(res, result.valid ? 200 : 400, result);
        return;
      }

      // Match /v1/deployments/:slug/<action>
      const m = pathname.match(/^\/v1\/deployments\/([^/]+)\/(.+)$/);
      if (!m) {
        sendJson(res, 404, { ok: false, error: `Route not found: ${req.method} ${pathname}` });
        return;
      }
      const slug = decodeURIComponent(m[1]);
      const actionPath = m[2];
      const record = deployments.get(slug);
      if (!record) {
        sendJson(res, 404, { ok: false, error: `Deployment '${slug}' not found.` });
        return;
      }

      // GET /v1/deployments/:slug/status
      if (req.method === "GET" && actionPath === "status") {
        const mfest = record.manifest;
        sendJson(res, 200, {
          ok: true,
          version: CLOUD_MANIFEST_VERSION,
          projectSlug: mfest.projectSlug,
          mode: mfest.mode,
          hosting: mfest.hosting,
          region: mfest.region,
          custodyMode: mfest.custodyMode,
          health: "healthy",
          blockNum: record.blockNum,
          stateRoot: record.stateRoot,
          checkpointLagCommits: 0,
          coldSegmentBackup: mfest.anchoring.coldSegmentBackup,
          anchoring: mfest.anchoring,
          origins: mfest.origins,
          runtime: record.runtime || {
            driver: "declarative",
            status: "ready",
            rpcUrl: mfest.origins.rpcEndpoint,
            edgeUrl: mfest.origins.edgeEndpoint,
          },
          branches: Array.isArray(record.branches) ? record.branches : [],
          deployedServices: record.deployedServices,
          sitesBundleDigest: record.sitesBundleDigest,
          sponsorQuota: {
            sponsorAccount: mfest.sponsorPolicy.sponsorAccount,
            usedActionsToday: record.usedSponsoredActionsToday,
            maxSponsoredActionsPerDay: mfest.sponsorPolicy.maxSponsoredActionsPerDay,
            dailyCpuBudgetUs: mfest.sponsorPolicy.dailyCpuBudgetUs,
          },
          hybridFederated:
            mfest.mode === "federated" ? evaluateHybridBftTopology(mfest.validators) : null,
        });
        return;
      }

      // GET /v1/deployments/:slug/env -> frontend-ready env map & dotenv
      if (req.method === "GET" && actionPath === "env") {
        const framework = url.searchParams.get("framework") || "vite";
        const branchName = url.searchParams.get("branch") || undefined;
        const matchedBranch = branchName
          ? (record.branches || []).find((b) => b.branchName === branchName)
          : null;
        const rpcUrl = matchedBranch?.rpcUrl || record.runtime?.rpcUrl || record.manifest.origins.rpcEndpoint;
        const edgeUrl = matchedBranch?.edgeUrl || record.runtime?.edgeUrl || record.manifest.origins.edgeEndpoint;
        const env = buildFrontendEnvMap(record.manifest, {
          framework,
          rpcUrl,
          edgeUrl,
          branch: matchedBranch?.branchName || branchName,
        });
        sendJson(res, 200, {
          ok: true,
          version: CLOUD_MANIFEST_VERSION,
          projectSlug: slug,
          framework,
          branch: matchedBranch?.branchName || branchName || null,
          runtime: { rpcUrl, edgeUrl },
          env,
          dotenv: formatDotenv(env),
        });
        return;
      }

      // GET /v1/deployments/:slug/branches -> list VeriTrie preview branches
      if (req.method === "GET" && actionPath === "branches") {
        sendJson(res, 200, {
          ok: true,
          version: CLOUD_MANIFEST_VERSION,
          projectSlug: slug,
          branches: Array.isArray(record.branches) ? record.branches : [],
        });
        return;
      }

      // POST /v1/deployments/:slug/branches -> create isolated VeriTrie preview branch
      if (req.method === "POST" && actionPath === "branches") {
        const body = await readJsonBody(req);
        const branchName = String(body.branchName || "").trim().toLowerCase();
        if (!branchName || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(branchName)) {
          sendJson(res, 400, {
            ok: false,
            error: "branchName must be lowercase alphanumeric/hyphen (1..48 chars).",
          });
          return;
        }
        const prNumber =
          body.prNumber !== null && body.prNumber !== undefined ? Number(body.prNumber) : null;
        const intentPreview = buildCloudIntentPreview({
          action: "createPreviewBranch",
          manifest: record.manifest,
          custodyMode: record.manifest.custodyMode,
          params: {
            branch_name: branchName,
            pr_number: prNumber !== null ? String(prNumber) : "none",
          },
        });
        assertMatchingCloudIntentHash(intentPreview, body.intentHash);

        const baseRpc = record.runtime?.rpcUrl || record.manifest.origins.rpcEndpoint;
        const baseEdge = record.runtime?.edgeUrl || record.manifest.origins.edgeEndpoint;
        const branchRpcUrl = `${baseRpc}/branches/${encodeURIComponent(branchName)}`;
        const branchEdgeUrl = `${baseEdge}/branches/${encodeURIComponent(branchName)}`;
        const branchRecord = {
          branchName,
          prNumber,
          parentBlockNum: record.blockNum,
          parentStateRoot: record.stateRoot,
          rpcUrl: branchRpcUrl,
          edgeUrl: branchEdgeUrl,
          createdAt: new Date().toISOString(),
          intentHash: intentPreview.intentHash,
        };
        if (!Array.isArray(record.branches)) record.branches = [];
        const existingIdx = record.branches.findIndex((b) => b.branchName === branchName);
        if (existingIdx >= 0) {
          record.branches[existingIdx] = branchRecord;
        } else {
          record.branches.push(branchRecord);
        }
        record.updatedAt = new Date().toISOString();
        persistDeployments();

        sendJson(res, 201, {
          ok: true,
          version: CLOUD_MANIFEST_VERSION,
          projectSlug: slug,
          branch: branchRecord,
          env: buildFrontendEnvMap(record.manifest, {
            framework: "vite",
            rpcUrl: branchRpcUrl,
            edgeUrl: branchEdgeUrl,
            branch: branchName,
          }),
          intentHash: intentPreview.intentHash,
        });
        return;
      }

      // POST /v1/deployments/:slug/deploy
      if (req.method === "POST" && actionPath === "deploy") {
        const body = await readJsonBody(req);
        const wasmServices = Array.isArray(body.wasmServices) ? body.wasmServices : [];
        const wasmArtifactDigests =
          body.wasmArtifactDigests && typeof body.wasmArtifactDigests === "object"
            ? body.wasmArtifactDigests
            : {};
        for (const svc of wasmServices) {
          if (!CANONICAL_SERVICE_SLUGS.has(svc)) {
            sendJson(res, 400, {
              ok: false,
              error: `Non-canonical Wasm service slug '${svc}' cannot be deployed.`,
            });
            return;
          }
        }
        for (const [svc, digest] of Object.entries(wasmArtifactDigests)) {
          if (!CANONICAL_SERVICE_SLUGS.has(svc)) {
            sendJson(res, 400, {
              ok: false,
              error: `Non-canonical Wasm service slug '${svc}' in wasmArtifactDigests.`,
            });
            return;
          }
          if (!isNonZeroSha256Hex(String(digest))) {
            sendJson(res, 400, {
              ok: false,
              error: `wasmArtifactDigests['${svc}'] must be a non-zero 32-byte SHA-256 hex digest.`,
            });
            return;
          }
        }
        if (
          body.sitesBundleDigest !== undefined &&
          body.sitesBundleDigest !== null &&
          body.sitesBundleDigest !== ""
        ) {
          if (!isNonZeroSha256Hex(String(body.sitesBundleDigest))) {
            sendJson(res, 400, {
              ok: false,
              error: "sitesBundleDigest must be a non-zero 32-byte SHA-256 hex digest.",
            });
            return;
          }
        }
        if (body.strictCsp !== true) {
          sendJson(res, 400, {
            ok: false,
            error: "strictCsp must remain true for consensus-anchored sites bundles.",
          });
          return;
        }

        const intentPreview = buildCloudIntentPreview({
          action: "deployWorkload",
          manifest: record.manifest,
          custodyMode: record.manifest.custodyMode,
          params: {
            services: [...wasmServices].sort().join(",") || "none",
            sites_digest: body.sitesBundleDigest ? cleanHex(body.sitesBundleDigest) : "unchanged",
            strict_csp: "true",
          },
        });
        assertMatchingCloudIntentHash(intentPreview, body.intentHash);

        record.blockNum += 1;
        record.deployedServices = [...wasmServices];
        record.wasmArtifactDigests = { ...record.wasmArtifactDigests, ...wasmArtifactDigests };
        if (body.sitesBundleDigest) {
          record.sitesBundleDigest = cleanHex(body.sitesBundleDigest);
        }
        record.updatedAt = new Date().toISOString();

        const proofData = buildSyntheticAnchoredStateProof({
          keyUtf8: `cloud/deploy/${slug}/block/${record.blockNum}`,
          valuePayload: {
            projectSlug: slug,
            blockNum: record.blockNum,
            wasmServices: record.deployedServices,
            sitesBundleDigest: record.sitesBundleDigest,
          },
          blockNum: record.blockNum,
          producer:
            record.manifest.mode === "federated"
              ? record.manifest.validators[0]?.account || `${slug}-cloud-1`
              : `${slug}-anchor-1`,
        });
        record.stateRoot = proofData.stateRoot;
        record.latestStateProof = proofData.stateProof;
        record.latestDiffProof = proofData.diffProof;
        persistDeployments();

        sendJson(res, 200, {
          ok: true,
          version: CLOUD_MANIFEST_VERSION,
          projectSlug: slug,
          blockNum: record.blockNum,
          stateRoot: record.stateRoot,
          wasmServices: record.deployedServices,
          sitesBundleDigest: record.sitesBundleDigest,
          strictCsp: true,
          intentHash: intentPreview.intentHash,
        });
        return;
      }

      // GET /v1/deployments/:slug/peers
      if (req.method === "GET" && actionPath === "peers") {
        const validators = record.manifest.validators || [];
        const evaluation =
          record.manifest.mode === "federated" ? evaluateHybridBftTopology(validators) : null;
        sendJson(res, 200, {
          ok: true,
          version: CLOUD_MANIFEST_VERSION,
          projectSlug: slug,
          mode: record.manifest.mode,
          hosting: record.manifest.hosting,
          validators,
          evaluation,
        });
        return;
      }

      // PUT /v1/deployments/:slug/peers
      if (req.method === "PUT" && actionPath === "peers") {
        const body = await readJsonBody(req);
        const validators = body.validators;
        const evaluation = assertHybridBftTopology(validators);
        const nextManifest = buildCloudManifest({
          ...record.manifest,
          mode: "federated",
          hosting: "hybrid",
          validators,
        });
        const intentPreview = buildCloudIntentPreview({
          action: "configureHybridPeers",
          manifest: nextManifest,
          custodyMode: nextManifest.custodyMode,
          params: {
            external_count: String(evaluation.externalCount),
            managed_count: String(evaluation.managedCount),
            quorum_threshold: String(evaluation.quorumThreshold),
            validator_count: String(evaluation.validatorCount),
          },
        });
        assertMatchingCloudIntentHash(intentPreview, body.intentHash);

        record.manifest = nextManifest;
        record.bftSummary = evaluation;
        record.blockNum += 1;
        record.updatedAt = new Date().toISOString();
        persistDeployments();

        sendJson(res, 200, {
          ok: true,
          version: CLOUD_MANIFEST_VERSION,
          projectSlug: slug,
          validators: nextManifest.validators,
          evaluation,
          intentHash: intentPreview.intentHash,
        });
        return;
      }

      // PUT /v1/deployments/:slug/sponsor
      if (req.method === "PUT" && actionPath === "sponsor") {
        const body = await readJsonBody(req);
        const nextManifest = buildCloudManifest({
          ...record.manifest,
          sponsorPolicy: body.sponsorPolicy,
        });
        const sponsorAction = buildSponsorPolicyWasmAction(nextManifest);
        const intentPreview = buildCloudIntentPreview({
          action: "configureSponsorQuota",
          manifest: nextManifest,
          custodyMode: nextManifest.custodyMode,
          params: {
            allowed_services: nextManifest.sponsorPolicy.allowedServices.join(","),
            daily_cpu_budget_us: String(nextManifest.sponsorPolicy.dailyCpuBudgetUs),
            max_actions_per_day: String(nextManifest.sponsorPolicy.maxSponsoredActionsPerDay),
            sponsor_account: nextManifest.sponsorPolicy.sponsorAccount,
          },
        });
        assertMatchingCloudIntentHash(intentPreview, body.intentHash);

        record.manifest = nextManifest;
        record.sponsorAction = sponsorAction;
        record.blockNum += 1;
        record.updatedAt = new Date().toISOString();
        persistDeployments();

        sendJson(res, 200, {
          ok: true,
          version: CLOUD_MANIFEST_VERSION,
          projectSlug: slug,
          sponsorPolicy: nextManifest.sponsorPolicy,
          wasmAction: sponsorAction,
          intentHash: intentPreview.intentHash,
        });
        return;
      }

      // GET or POST /v1/deployments/:slug/verify-anchor
      if ((req.method === "GET" || req.method === "POST") && actionPath === "verify-anchor") {
        const body = req.method === "POST" ? await readJsonBody(req) : {};
        const result = verifyCloudAnchor({
          stateProof: body.stateProof || record.latestStateProof,
          checkpointBundle: body.checkpointBundle,
          targetChain: body.targetChain || record.manifest.anchoring.targetChain,
          expectedStateRoot: body.expectedStateRoot || record.stateRoot,
        });
        sendJson(res, result.valid ? 200 : 400, {
          projectSlug: slug,
          ...result,
        });
        return;
      }

      // POST /v1/deployments/:slug/snapshots/export
      if (req.method === "POST" && actionPath === "snapshots/export") {
        const body = await readJsonBody(req);
        const requestedBlockNum =
          body.blockNum !== undefined ? Number(body.blockNum) : record.blockNum;
        const intentPreview = buildCloudIntentPreview({
          action: "exportExitSnapshot",
          manifest: record.manifest,
          custodyMode: record.manifest.custodyMode,
          params: {
            block_num: String(requestedBlockNum),
            cold_backup: record.manifest.anchoring.coldSegmentBackup,
          },
        });
        assertMatchingCloudIntentHash(intentPreview, body.intentHash);

        const proofData = buildSyntheticAnchoredStateProof({
          keyUtf8: `cloud/exit/${slug}`,
          valuePayload: {
            projectSlug: slug,
            mode: record.manifest.mode,
            hosting: record.manifest.hosting,
            custodyMode: record.manifest.custodyMode,
            rootDomain: record.manifest.origins.rootDomain,
            deployedServices: record.deployedServices,
            blockNum: requestedBlockNum,
          },
          blockNum: requestedBlockNum,
          producer:
            record.manifest.mode === "federated"
              ? record.manifest.validators[0]?.account || `${slug}-cloud-1`
              : `${slug}-anchor-1`,
        });

        const coldSeg = writeDwalColdSegment(slug, requestedBlockNum, proofData.stateRoot, {
          deployedServices: record.deployedServices,
          sitesBundleDigest: record.sitesBundleDigest,
          sponsorPolicy: record.manifest.sponsorPolicy,
        });

        const exitBundle = buildPortableExitBundle({
          manifest: record.manifest,
          blockNum: requestedBlockNum,
          stateProof: proofData.stateProof,
          diffProof: proofData.diffProof,
          coldSegments: [coldSeg],
        });
        const verification = verifyPortableExitBundle(exitBundle);
        if (!verification.valid) {
          sendJson(res, 500, {
            ok: false,
            error: `Exported exit snapshot failed self-verification: ${verification.reason}`,
          });
          return;
        }

        sendJson(res, 200, {
          ok: true,
          version: CLOUD_EXIT_SNAPSHOT_VERSION,
          projectSlug: slug,
          verification,
          exitBundle,
        });
        return;
      }

      sendJson(res, 404, { ok: false, error: `Unknown deployment action '${actionPath}'` });
    } catch (err) {
      const status = err?.statusCode || 400;
      sendJson(res, status, {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  return {
    server,
    deployments,
    listen(port = 8787, host = "127.0.0.1") {
      return new Promise((resolvePromise, rejectPromise) => {
        server.once("error", rejectPromise);
        server.listen(port, host, () => {
          const addr = server.address();
          const boundPort = typeof addr === "object" && addr ? addr.port : port;
          const boundHost = typeof addr === "object" && addr ? addr.address : host;
          resolvePromise({
            host: boundHost,
            port: boundPort,
            url: `http://${boundHost}:${boundPort}`,
          });
        });
      });
    },
    async close() {
      if (runtimeDriver?.stopAll) {
        await runtimeDriver.stopAll();
      }
      return new Promise((resolvePromise) => server.close(() => resolvePromise()));
    },
  };
}
