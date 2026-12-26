import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  MUABASE_SERVICES,
  CANONICAL_TERMINOLOGY,
  MUABASE_INVARIANTS,
  CANONICAL_SERVICE_SLUGS,
  translateTerminology,
} from "../../lib/catalog.mjs";
import {
  sha256Hex,
  computeCommercialSplitCents,
  computeGovernedCommercialSplit,
  computeZakatTamlikSplit,
  previewIntent,
  evaluateSolvency,
  validateActionPayload,
  resolveGraphqlUrl,
  resolveActionUrl,
} from "../../lib/invariants.mjs";
import {
  LIVE_SQL_VERSION,
  buildLiveSqlGraphqlFallback,
  buildSqlSseUrl,
  evaluateLiveSql,
  extractGraphqlRows,
  normalizeSqlInput,
  resolveSqlLiteralValue,
  resolveSqlUrl,
  resolveViewUrl,
} from "../../lib/live-sql.mjs";
import { fetchJsonWithTiming, fetchStateProof, checkNodeHealth } from "../../lib/http.mjs";
import { REPO_ROOT } from "../../lib/agent-targets.mjs";
import { generateScaffoldFiles } from "../../lib/scaffold.mjs";
import {
  CLOUD_MANIFEST_VERSION,
  DEFAULT_CLOUD_API_ENDPOINT,
  buildCloudIntentPreview,
  buildCloudManifest,
  buildSponsorPolicyWasmAction,
  createCloudControlPlaneClient,
} from "../../lib/cloud.mjs";
import {
  SERVER_INFO,
  SUPPORTED_PROTOCOL_VERSIONS,
  QUICKSTART_FILES,
  TOOLS,
  PROMPTS,
} from "./schemas.mjs";
import { runStdioTransport } from "./stdio.mjs";

export { TOOLS, PROMPTS };

export function createMuabaseMcpServer(config = {}) {
  const state = {
    endpoint: (config.endpoint || process.env.MUABASE_ENDPOINT || "http://localhost:8080").replace(/\/$/, ""),
    cloudEndpoint: (
      config.cloudEndpoint ||
      process.env.MUABASE_CLOUD_API ||
      DEFAULT_CLOUD_API_ENDPOINT
    ).replace(/\/$/, ""),
    transport: config.transport || process.env.MUABASE_TRANSPORT || "gateway",
    account: config.account || process.env.MUABASE_ACCOUNT || "alice",
    locale: config.locale || process.env.MUABASE_LOCALE || "institutional",
    fetchImpl: config.fetchImpl || globalThis.fetch,
  };

  function okResult(data) {
    return {
      content: [
        {
          type: "text",
          text: typeof data === "string" ? data : JSON.stringify(data, null, 2),
        },
      ],
    };
  }

  function errResult(message, details) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify(
            details ? { error: message, ...details } : { error: message },
            null,
            2,
          ),
        },
      ],
    };
  }

  async function callTool(name, args = {}) {
    switch (name) {
      case "muabase_list_services": {
        const q = args.filter ? String(args.filter).toLowerCase() : "";
        const services = q
          ? MUABASE_SERVICES.filter(
              (s) =>
                s.slug.includes(q) ||
                s.description.toLowerCase().includes(q) ||
                s.tables.some((t) => t.toLowerCase().includes(q)) ||
                s.actions.some((a) => a.toLowerCase().includes(q)) ||
                s.canonicalKeys.some((k) => k.toLowerCase().includes(q)),
            )
          : MUABASE_SERVICES;
        return okResult({
          count: services.length,
          totalCanonicalServices: MUABASE_SERVICES.length,
          services,
        });
      }

      case "muabase_get_invariants":
        return okResult(MUABASE_INVARIANTS);

      case "muabase_translate_term": {
        const q = args.query ? String(args.query).trim() : "";
        if (!q) {
          return okResult({
            count: CANONICAL_TERMINOLOGY.length,
            activeLocale: args.locale || state.locale,
            entries: CANONICAL_TERMINOLOGY,
          });
        }
        return okResult({
          query: args.query,
          activeLocale: args.locale || state.locale,
          matches: translateTerminology(q),
          note: "Institutional and Muamalat terms are presentation labels only. Always use the canonical Wasm 'service' slug for API/SDK calls.",
        });
      }

      case "muabase_compute_split": {
        try {
          if (args.mode === "COMMERCIAL_93_4_3" || args.mode === "COMMERCIAL_GOVERNED") {
            if (
              args.mode === "COMMERCIAL_GOVERNED" ||
              args.saasFeeBps !== undefined ||
              args.riskPoolFeeBps !== undefined ||
              args.custodianFeeBps !== undefined
            ) {
              return okResult(
                computeGovernedCommercialSplit(
                  args.amountMinorUnits,
                  args.saasFeeBps ?? 300,
                  args.riskPoolFeeBps ?? 400,
                  args.custodianFeeBps ?? 0,
                ),
              );
            }
            return okResult(computeCommercialSplitCents(args.amountMinorUnits));
          }
          if (args.mode === "ZAKAT_TAMLIK_100") {
            return okResult(
              computeZakatTamlikSplit(
                args.amountMinorUnits,
                args.sadaqahTipAmount ?? 0,
                args.protocolFeeDeduction ?? 0,
              ),
            );
          }
          return errResult(`Unsupported split mode '${args.mode}'.`);
        } catch (err) {
          return errResult(err.message);
        }
      }

      case "muabase_hash_evidence": {
        const raw = args.salt ? `${args.salt}:${args.input}` : String(args.input);
        const digest = sha256Hex(raw, args.prefix0x !== false);
        return okResult({
          algorithm: "SHA-256",
          bytes: 32,
          salted: Boolean(args.salt),
          digest,
        });
      }

      case "muabase_preview_intent": {
        try {
          const preview = previewIntent({
            service: args.service,
            action: args.action,
            custodyMode: args.custodyMode,
            reversibility: args.reversibility,
            params: args.params || {},
            flows: args.flows || [],
            systemGuarantees: args.systemGuarantees,
            userChoices: args.userChoices,
          });
          return okResult(preview);
        } catch (err) {
          return errResult(err.message);
        }
      }

      case "muabase_check_solvency": {
        try {
          const solvency = evaluateSolvency({
            totalLiabilities: args.totalLiabilities,
            verifiedReserve: args.verifiedReserve,
            attestedAtSec: args.attestedAtSec,
            maxAgeSec: args.maxAgeSec,
            nowSec: args.nowSec,
            hasAttestation: args.hasAttestation,
          });
          let purification = null;
          if (args.purifyFloatAmount !== undefined) {
            const floatAmt = Number(args.purifyFloatAmount);
            if (!Number.isSafeInteger(floatAmt) || floatAmt <= 0) {
              return errResult(`purifyFloatAmount must be a positive safe integer, got ${args.purifyFloatAmount}`);
            }
            const sink = String(args.charitySinkAccount ?? "charity").trim();
            if (sink !== "charity") {
              return errResult(`Tathir Violation: 100% of purified float interest must route directly to 'charity', got '${sink}'.`);
            }
            purification = {
              rule: "TATHIR_100_CHARITY_SINK",
              purifiedToCharityAmount: floatAmt,
              operatorRetainedAmount: 0,
              charitySinkAccount: "charity",
              compartment: "CHARITY_SINK",
            };
          }
          return okResult(purification ? { ...solvency, purification } : solvency);
        } catch (err) {
          return errResult(err.message);
        }
      }

      case "muabase_validate_action": {
        const result = validateActionPayload(args.service, args.action, args.payload);
        return okResult({
          service: args.service,
          action: args.action,
          ...result,
        });
      }

      case "muabase_query_graphql": {
        if (!CANONICAL_SERVICE_SLUGS.has(args.service)) {
          return errResult(
            `Non-canonical service slug '${args.service}'. Call muabase_list_services for exact slugs.`,
          );
        }
        const ep = (args.endpoint || state.endpoint).replace(/\/$/, "");
        const tr = args.transport || state.transport;
        let url;
        try {
          url = resolveGraphqlUrl(ep, args.service, tr);
        } catch (err) {
          return errResult(err.message);
        }

        try {
          const res = await fetchJsonWithTiming(
            url,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ query: args.query, variables: args.variables }),
            },
            state.fetchImpl,
          );
          if (!res.ok) {
            return errResult(`GraphQL HTTP ${res.status} from ${url}`, {
              status: res.status,
              elapsedMs: res.elapsedMs,
              response: res.parsed,
            });
          }
          return okResult({ url, elapsedMs: res.elapsedMs, ...res.parsed });
        } catch (err) {
          return errResult(`Failed to reach psinode at ${url}: ${err.message}`, {
            url,
            hint: "Ensure psinode is running or pass a custom endpoint.",
          });
        }
      }

      case "muabase_query_sql": {
        if (!CANONICAL_SERVICE_SLUGS.has(args.service)) {
          return errResult(
            `Non-canonical service slug '${args.service}'. Call muabase_list_services for exact slugs.`,
          );
        }
        const params = Array.isArray(args.params) ? args.params : [];
        let normalized;
        try {
          normalized = normalizeSqlInput(args.sql, params);
        } catch (err) {
          return errResult(err.message);
        }
        const { boundSql, ast } = normalized;
        const ep = (args.endpoint || state.endpoint).replace(/\/$/, "");
        const tr = args.transport || state.transport;
        const sender = args.account || state.account;

        let targetUrl;
        let gqlUrl;
        try {
          targetUrl =
            ast.source.kind === "view"
              ? resolveViewUrl(ep, args.service, ast.source.name, tr)
              : resolveSqlUrl(ep, args.service, tr);
          gqlUrl = resolveGraphqlUrl(ep, args.service, tr);
        } catch (err) {
          return errResult(err.message);
        }

        const sseUrl = buildSqlSseUrl(ep, args.service, boundSql);
        const graphqlFallback = buildLiveSqlGraphqlFallback(ast);

        if (args.dryRun) {
          const safeSource =
            ast.source.kind === "view"
              ? {
                  ...ast.source,
                  args: ast.source.args.map((lit) =>
                    lit.kind === "int" ? { ...lit, value: lit.value.toString() } : lit,
                  ),
                }
              : ast.source;
          return okResult({
            dryRun: true,
            version: LIVE_SQL_VERSION,
            service: args.service,
            astSummary: {
              source: safeSource,
              joins: ast.joins.map((j) => j.table),
              hasWhere: Boolean(ast.where),
              orderBy: ast.orderBy.length,
              limit: ast.limit ?? null,
              offset: ast.offset ?? null,
            },
            boundSql,
            sqlUrl: targetUrl,
            sseUrl,
            graphqlFallback,
          });
        }

        if (ast.source.kind === "view") {
          const viewArgs = ast.source.args.map((lit) => {
            const v = resolveSqlLiteralValue(lit, []);
            return typeof v === "bigint" ? v.toString() : v;
          });
          const headers = { "Content-Type": "application/json" };
          if (sender && sender !== "anonymous") {
            headers["X-Psibase-Account"] = sender;
          }
          try {
            const res = await fetchJsonWithTiming(
              targetUrl,
              {
                method: "POST",
                headers,
                body: JSON.stringify(viewArgs.length > 0 ? { args: viewArgs } : {}),
              },
              state.fetchImpl,
            );
            if (!res.ok) {
              return errResult(`View ${args.service}::${ast.source.name} HTTP ${res.status}`, {
                status: res.status,
                elapsedMs: res.elapsedMs,
                response: res.parsed,
              });
            }
            const rawRows = Array.isArray(res.parsed)
              ? res.parsed
              : Array.isArray(res.parsed?.rows)
                ? res.parsed.rows
                : extractGraphqlRows(res.parsed, ast.source.name);
            const rows = evaluateLiveSql(ast, { [ast.source.name]: rawRows });
            return okResult({
              url: targetUrl,
              version: LIVE_SQL_VERSION,
              mode: "view",
              elapsedMs: res.elapsedMs,
              rows,
            });
          } catch (err) {
            return errResult(`Failed to reach psinode at ${targetUrl}: ${err.message}`, {
              url: targetUrl,
            });
          }
        }

        try {
          const headers = { "Content-Type": "application/json" };
          if (sender && sender !== "anonymous") {
            headers["X-Psibase-Account"] = sender;
          }
          const res = await fetchJsonWithTiming(
            targetUrl,
            {
              method: "POST",
              headers,
              body: JSON.stringify({ version: LIVE_SQL_VERSION, sql: boundSql }),
            },
            state.fetchImpl,
          );
          if (res.ok) {
            const rows = Array.isArray(res.parsed)
              ? res.parsed
              : Array.isArray(res.parsed?.rows)
                ? res.parsed.rows
                : extractGraphqlRows(res.parsed, ast.source.name);
            return okResult({
              url: targetUrl,
              version: LIVE_SQL_VERSION,
              mode: "sql",
              elapsedMs: res.elapsedMs,
              rows,
            });
          }
          if ((res.status === 404 || res.status === 405 || res.status === 501) && graphqlFallback) {
            const sources = {};
            let totalMs = res.elapsedMs;
            for (const fb of graphqlFallback) {
              const gqlRes = await fetchJsonWithTiming(
                gqlUrl,
                {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ query: fb.graphql }),
                },
                state.fetchImpl,
              );
              totalMs += gqlRes.elapsedMs;
              if (!gqlRes.ok) {
                return errResult(`GraphQL fallback HTTP ${gqlRes.status} from ${gqlUrl}`, {
                  status: gqlRes.status,
                  response: gqlRes.parsed,
                });
              }
              sources[fb.table] = extractGraphqlRows(gqlRes.parsed, fb.gqlField);
            }
            const rows = evaluateLiveSql(ast, sources);
            return okResult({
              url: gqlUrl,
              version: LIVE_SQL_VERSION,
              mode: "graphql-fallback",
              elapsedMs: totalMs,
              rows,
            });
          }
          return errResult(`SQL HTTP ${res.status} from ${targetUrl}`, {
            status: res.status,
            elapsedMs: res.elapsedMs,
            response: res.parsed,
          });
        } catch (err) {
          return errResult(`Failed to reach psinode at ${targetUrl}: ${err.message}`, {
            url: targetUrl,
            hint: "Ensure psinode is running or pass dryRun: true to inspect the validated query.",
          });
        }
      }

      case "muabase_call_action": {
        const validation = validateActionPayload(args.service, args.action, args.payload);
        if (!validation.valid) {
          return errResult("Blocked by Muabase pre-flight invariant guard", validation);
        }

        const ep = (args.endpoint || state.endpoint).replace(/\/$/, "");
        const tr = args.transport || state.transport;
        const sender = args.account || state.account;
        let url;
        try {
          url = resolveActionUrl(ep, args.service, args.action, tr);
        } catch (err) {
          return errResult(err.message);
        }

        const headers = {
          "Content-Type": "application/json",
          "X-Psibase-Account": sender,
        };

        if (args.dryRun) {
          return okResult({
            dryRun: true,
            url,
            method: "POST",
            headers,
            body: args.payload,
            validation,
          });
        }

        try {
          const res = await fetchJsonWithTiming(
            url,
            {
              method: "POST",
              headers,
              body: JSON.stringify(args.payload),
            },
            state.fetchImpl,
          );
          if (!res.ok) {
            return errResult(`Action HTTP ${res.status} from ${url}`, {
              status: res.status,
              elapsedMs: res.elapsedMs,
              response: res.parsed,
            });
          }
          return okResult({
            ok: true,
            url,
            account: sender,
            elapsedMs: res.elapsedMs,
            warnings: validation.warnings,
            result: res.parsed,
          });
        } catch (err) {
          return errResult(`Failed to reach psinode at ${url}: ${err.message}`, {
            url,
            hint: "Use dryRun: true to validate offline, or start psinode.",
          });
        }
      }

      case "muabase_fetch_state_proof": {
        if (!args.keyHex && args.keyUtf8 === undefined) {
          return errResult("Provide either keyHex or keyUtf8.");
        }
        const ep = (args.endpoint || state.endpoint).replace(/\/$/, "");
        try {
          const { data } = await fetchStateProof(
            ep,
            { db: args.db || "service", keyHex: args.keyHex, keyUtf8: args.keyUtf8 },
            state.fetchImpl,
          );
          return okResult(data);
        } catch (err) {
          return errResult(err.message, err.body ? { url: err.url, body: err.body } : undefined);
        }
      }

      case "muabase_verify_merkle_proof": {
        try {
          const verifier = await import("../../verify-merkle-proof.mjs");
          const options = {};
          if (args.expectedRoot) options.expectedRoot = args.expectedRoot;
          if (args.expectedKeyHex) options.expectedKeyBytes = verifier.hexToBytes(args.expectedKeyHex);
          const result = verifier.verifyAnchoredProof(args.bundle, options);
          if (!result.valid) {
            return errResult(result.reason || "Merkle proof verification failed", {
              verified: false,
              ...result,
            });
          }
          return okResult({ verified: true, ...result });
        } catch (err) {
          return errResult(`Merkle proof verification failed: ${err.message}`);
        }
      }

      case "muabase_health": {
        const ep = (args.endpoint || state.endpoint).replace(/\/$/, "");
        const health = await checkNodeHealth(ep, { fetchImpl: state.fetchImpl });
        return okResult({
          ...health,
          transport: state.transport,
          account: state.account,
          locale: state.locale,
          ...(health.connected ? {} : { mode: "offline-catalog-ready" }),
        });
      }

      case "muabase_scaffold_app": {
        try {
          const scaffold = generateScaffoldFiles({
            appName: args.appName || "my-muabase-app",
            template: args.template || "rental",
            endpoint: args.endpoint || state.endpoint,
            transport: args.transport || state.transport,
            locale: args.locale || state.locale,
            account: args.account || state.account,
          });
          return okResult(scaffold);
        } catch (err) {
          return errResult(err.message);
        }
      }

      case "muabase_cloud_manage": {
        try {
          const action = String(args.action || "").trim();
          const baseManifestInput =
            args.manifest && typeof args.manifest === "object"
              ? { ...args.manifest }
              : {};
          if (args.projectSlug) baseManifestInput.projectSlug = args.projectSlug;
          if (args.mode) baseManifestInput.mode = args.mode;
          if (args.hosting) baseManifestInput.hosting = args.hosting;
          if (args.region) baseManifestInput.region = args.region;
          if (args.custodyMode) baseManifestInput.custodyMode = args.custodyMode;
          if (args.anchorTarget) baseManifestInput.targetChain = args.anchorTarget;
          if (args.anchorIntervalCommits !== undefined) {
            baseManifestInput.anchorIntervalCommits = args.anchorIntervalCommits;
          }
          if (args.validators !== undefined) baseManifestInput.validators = args.validators;
          if (args.sponsorPolicy !== undefined) baseManifestInput.sponsorPolicy = args.sponsorPolicy;

          const cloudClient = createCloudControlPlaneClient({
            cloudEndpoint: args.cloudEndpoint || state.cloudEndpoint,
            fetchImpl: state.fetchImpl,
          });

          switch (action) {
            case "init": {
              const manifest = buildCloudManifest(baseManifestInput);
              const intentPreview = buildCloudIntentPreview({
                action: "provisionInstance",
                manifest,
                custodyMode: manifest.custodyMode,
              });
              return okResult({
                ok: true,
                dryRun: Boolean(args.dryRun),
                version: CLOUD_MANIFEST_VERSION,
                manifest,
                intentPreview,
                sponsorAction: buildSponsorPolicyWasmAction(manifest, state.account),
              });
            }

            case "provision": {
              const manifest = buildCloudManifest(baseManifestInput);
              return okResult(
                await cloudClient.provision({
                  manifest,
                  custodyMode: args.custodyMode || manifest.custodyMode,
                  intentHash: args.intentHash,
                  dryRun: Boolean(args.dryRun),
                }),
              );
            }

            case "deploy": {
              const manifest = buildCloudManifest(baseManifestInput);
              return okResult(
                await cloudClient.deploy({
                  manifest,
                  projectSlug: manifest.projectSlug,
                  wasmServices: args.wasmServices || [],
                  wasmArtifactDigests: args.wasmArtifactDigests || {},
                  sitesBundleDigest: args.sitesBundleDigest,
                  strictCsp: args.strictCsp !== undefined ? Boolean(args.strictCsp) : true,
                  custodyMode: args.custodyMode || manifest.custodyMode,
                  intentHash: args.intentHash,
                  dryRun: Boolean(args.dryRun),
                }),
              );
            }

            case "status": {
              const manifest = buildCloudManifest(baseManifestInput);
              return okResult(
                await cloudClient.status({
                  manifest,
                  projectSlug: manifest.projectSlug,
                  dryRun: Boolean(args.dryRun),
                }),
              );
            }

            case "peers": {
              const manifest = buildCloudManifest({
                ...baseManifestInput,
                mode: "federated",
                hosting: "hybrid",
              });
              return okResult(
                await cloudClient.peers({
                  manifest,
                  projectSlug: manifest.projectSlug,
                  validators: args.validators ?? manifest.validators,
                  mode: args.peersMode || "inspect",
                  custodyMode: args.custodyMode || manifest.custodyMode,
                  intentHash: args.intentHash,
                  dryRun: Boolean(args.dryRun),
                }),
              );
            }

            case "configure_sponsor": {
              const manifest = buildCloudManifest(baseManifestInput);
              return okResult(
                await cloudClient.configureSponsor({
                  manifest,
                  projectSlug: manifest.projectSlug,
                  sponsorPolicy: args.sponsorPolicy || manifest.sponsorPolicy,
                  custodyMode: args.custodyMode || manifest.custodyMode,
                  intentHash: args.intentHash,
                  dryRun: Boolean(args.dryRun),
                }),
              );
            }

            case "export_snapshot": {
              const manifest = buildCloudManifest(baseManifestInput);
              return okResult(
                await cloudClient.exportSnapshot({
                  manifest,
                  projectSlug: manifest.projectSlug,
                  custodyMode: args.custodyMode || manifest.custodyMode,
                  intentHash: args.intentHash,
                  blockNum: args.blockNum !== undefined ? Number(args.blockNum) : 128,
                  dryRun: Boolean(args.dryRun),
                }),
              );
            }

            default:
              return errResult(
                `Unknown cloud action '${action}'. Expected init, provision, deploy, status, peers, configure_sponsor, or export_snapshot.`,
              );
          }
        } catch (err) {
          return errResult(err.message, err.response ? { status: err.status, response: err.response } : undefined);
        }
      }

      case "muabase_cloud_verify_anchor": {
        try {
          const cloudClient = createCloudControlPlaneClient({
            cloudEndpoint: state.cloudEndpoint,
            fetchImpl: state.fetchImpl,
          });
          const result = await cloudClient.verifyAnchor({
            stateProof: args.stateProof,
            checkpointBundle: args.checkpointBundle,
            targetChain: args.targetChain || "bitcoin_op_return",
            expectedStateRoot: args.expectedStateRoot,
            endpoint: args.endpoint || (args.stateProof || args.dryRun ? undefined : state.endpoint),
            keyUtf8: args.keyUtf8 || "cloud/checkpoint/latest",
            dryRun: Boolean(args.dryRun),
          });
          if (!result.valid) {
            return errResult(result.reason || "Cloud anchor verification failed", result);
          }
          return okResult(result);
        } catch (err) {
          return errResult(err.message);
        }
      }

      default:
        return errResult(`Unknown tool '${name}'.`);
    }
  }

  function listResources() {
    const resources = [
      {
        uri: "muabase://llms.txt",
        name: "Muabase llms.txt (Machine Context)",
        description: "Canonical AI developer reference with all 15 service slugs, invariants, dual-locale table, and SDK patterns.",
        mimeType: "text/markdown",
      },
      {
        uri: "muabase://services",
        name: "Canonical Wasm Services Manifest",
        description: "Structured JSON of all 15 canonical Wasm service slugs, tables, and actions.",
        mimeType: "application/json",
      },
      {
        uri: "muabase://terminology",
        name: "Dual-Locale Terminology Dictionary (30 Keys)",
        description: "Institutional vs Fiqh al-Mu'amalat presentation label mappings to canonical Wasm services.",
        mimeType: "application/json",
      },
    ];
    for (const key of Object.keys(QUICKSTART_FILES)) {
      resources.push({
        uri: `muabase://quickstarts/${key}`,
        name: `Quickstart: ${key}`,
        description: `Muabase reference quickstart guide (${QUICKSTART_FILES[key]}).`,
        mimeType: "text/markdown",
      });
    }
    return resources;
  }

  function readResource(uri) {
    if (uri === "muabase://services") {
      return {
        contents: [{ uri, mimeType: "application/json", text: JSON.stringify(MUABASE_SERVICES, null, 2) }],
      };
    }
    if (uri === "muabase://terminology") {
      return {
        contents: [{ uri, mimeType: "application/json", text: JSON.stringify(CANONICAL_TERMINOLOGY, null, 2) }],
      };
    }
    if (uri === "muabase://llms.txt") {
      const p = resolve(REPO_ROOT, "llms.txt");
      const text = existsSync(p) ? readFileSync(p, "utf8") : "# Muabase llms.txt not found";
      return { contents: [{ uri, mimeType: "text/markdown", text }] };
    }
    if (uri.startsWith("muabase://quickstarts/")) {
      const key = uri.slice("muabase://quickstarts/".length);
      const rel = QUICKSTART_FILES[key];
      if (!rel) throw new Error(`Unknown quickstart resource: ${uri}`);
      const p = resolve(REPO_ROOT, rel);
      const text = existsSync(p) ? readFileSync(p, "utf8") : `Quickstart file missing: ${rel}`;
      return { contents: [{ uri, mimeType: "text/markdown", text }] };
    }
    throw new Error(`Unknown resource URI: ${uri}`);
  }

  function getPrompt(name, args = {}) {
    if (name === "build-muabase-app") {
      const vertical = args.vertical || "p2p-rental";
      const locale = args.locale || state.locale;
      return {
        description: `Build a zero-middleware Muabase app for ${vertical}`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Build a zero-middleware Muabase application for the '${vertical}' vertical using presentation locale '${locale}'.`,
                "",
                "Requirements:",
                "1. Call `muabase_list_services` and `muabase_get_invariants` first so every Wasm service slug and unit convention is 100% canonical.",
                "2. Use `@muabase/headless-sdk` (`createMuabaseClient`, `useMuabaseTable`, `previewIntent`) directly against `psinode` with no intermediate backend.",
                "3. Enforce hardcoded invariants: `tangibleRatioBps >= 5100`, integer currency units (`{ value }` 4-decimal for tokens/lease, integer minor units for payrails/waqf/escrow/custody), exact `COMMERCIAL_93_4_3` / `COMMERCIAL_GOVERNED` (`saasFeeBps <= 500`) or `ZAKAT_TAMLIK_100` splits, `witnessQuorum >= 2`, badge-only verification (`requiredDomain`), and 32-byte SHA-256 hashes (zero PII on-chain).",
                "4. Call `muabase_preview_intent` before consequential actions and validate every action payload using `muabase_validate_action`.",
              ].join("\n"),
            },
          },
        ],
      };
    }
    if (name === "audit-muabase-invariants") {
      const target = args.target || "workspace";
      return {
        description: `Audit ${target} against Muabase invariants`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Audit '${target}' for Muabase protocol compliance:`,
                "1. Verify all Wasm service slugs match `muabase_list_services` (no retired 'branding' or stale slugs like 'claimcouncil', 'creditclear', 'tokenstream', 'mutualshield', 'takaful', 'settle', 'auth-delegate').",
                "2. Verify no raw floats are passed to `{ value }` or minor-unit fields.",
                "3. Verify `tangibleRatioBps >= 5100`, `witnessQuorum >= 2`, `saasFeeBps <= 500`, `protocolFeeDeduction === 0` for `ZAKAT_TAMLIK_100`, explicit `infraOpsVault` if `sadaqahTipAmount > 0`, and 64-hex-char SHA-256 digests with zero PII.",
                "4. Verify institutional/muamalat presentation terms are never used as Wasm service slugs, no numeric trust scores remain (`minTrustScore` / `trustScoreBps`), and consequential writes pass explicit `IntentPreview` (`intentHash`) checks.",
              ].join("\n"),
            },
          },
        ],
      };
    }
    throw new Error(`Unknown prompt: ${name}`);
  }

  async function handleMessage(msg) {
    if (!msg || msg.jsonrpc !== "2.0" || !msg.method) {
      return {
        jsonrpc: "2.0",
        id: msg?.id ?? null,
        error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" },
      };
    }

    if (msg.id === undefined) {
      return null;
    }

    try {
      switch (msg.method) {
        case "initialize": {
          const requested = msg.params?.protocolVersion;
          const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
            ? requested
            : SUPPORTED_PROTOCOL_VERSIONS[0];
          return {
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              protocolVersion,
              capabilities: {
                tools: { listChanged: false },
                resources: { subscribe: false, listChanged: false },
                prompts: { listChanged: false },
              },
              serverInfo: SERVER_INFO,
              instructions:
                "Muabase MCP Server: use muabase_list_services and muabase_get_invariants before generating code, muabase_validate_action before dispatching writes, and muabase_query_graphql to inspect live VeriTrie tables.",
            },
          };
        }
        case "ping":
          return { jsonrpc: "2.0", id: msg.id, result: {} };
        case "tools/list":
          return { jsonrpc: "2.0", id: msg.id, result: { tools: TOOLS } };
        case "tools/call": {
          const result = await callTool(msg.params?.name, msg.params?.arguments || {});
          return { jsonrpc: "2.0", id: msg.id, result };
        }
        case "resources/list":
          return { jsonrpc: "2.0", id: msg.id, result: { resources: listResources() } };
        case "resources/read": {
          const result = readResource(msg.params?.uri);
          return { jsonrpc: "2.0", id: msg.id, result };
        }
        case "prompts/list":
          return { jsonrpc: "2.0", id: msg.id, result: { prompts: PROMPTS } };
        case "prompts/get": {
          const result = getPrompt(msg.params?.name, msg.params?.arguments || {});
          return { jsonrpc: "2.0", id: msg.id, result };
        }
        default:
          return {
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32601, message: `Method not found: ${msg.method}` },
          };
      }
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32603, message: err?.message || "Internal error" },
      };
    }
  }

  return { state, handleMessage, callTool };
}

export function startStdioServer(config = {}) {
  return runStdioTransport(createMuabaseMcpServer(config));
}
