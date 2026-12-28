import { createHash } from "node:crypto";
import { CANONICAL_SERVICE_SLUGS } from "./catalog.mjs";
import {
  VALID_CUSTODY_MODES,
  isNonZeroSha256Hex,
  previewIntent,
  sha256Hex,
} from "./invariants.mjs";
import { fetchJsonWithTiming, fetchStateProof } from "./http.mjs";
import {
  buildCheckpointAnchorBundle,
  verifyCheckpointAnchorBundle,
} from "../checkpoint-anchor.mjs";
import {
  DIFF_PROOF_VERSION,
  PROOF_VERSION,
  hashEntry,
  hashRootEnvelope,
  verifyAnchoredProof,
  verifyDiffProof,
} from "../verify-merkle-proof.mjs";

export const CLOUD_MANIFEST_VERSION = "muabase.cloud.v1";
export const CLOUD_EXIT_SNAPSHOT_VERSION = "muabase.exit_snapshot.v1";
export const DEFAULT_CLOUD_API_ENDPOINT = "https://api.cloud.muabase.dev";
export const MANAGED_CLOUD_OPERATOR_ID = "muabase-cloud";

export const VALID_CLOUD_MODES = Object.freeze(["anchored", "witnessed", "federated"]);
export const VALID_CLOUD_HOSTING = Object.freeze(["managed", "hybrid"]);
export const VALID_CLOUD_TOPOLOGIES = VALID_CLOUD_HOSTING;
export const VALID_CLOUD_REGIONS = Object.freeze([
  "us-east",
  "eu-central",
  "me-south",
  "ap-southeast",
]);
export const DEFAULT_ANCHOR_TARGET = "transparency_log";
export const VALID_ANCHOR_TARGETS = Object.freeze([
  "transparency_log",
  "bitcoin_op_return",
  "evm_l2_calldata",
]);
export const VALID_SELF_HOSTED_ANCHOR_TARGETS = Object.freeze([
  "none",
  ...VALID_ANCHOR_TARGETS,
]);

export function validateAnchorTargetForHosting(targetChain, hosting = "self-hosted") {
  const cleanTarget = String(targetChain || "").trim();
  const cleanHosting = String(hosting || "self-hosted").trim();
  if (cleanTarget === "none") {
    if (cleanHosting !== "self-hosted") {
      return {
        valid: false,
        reason:
          "Anchor target 'none' is restricted to self-hosted / air-gapped deployments; managed/hybrid cloud requires external anchoring (default: transparency_log).",
      };
    }
    return { valid: true, targetChain: "none", hosting: "self-hosted" };
  }
  if (!VALID_ANCHOR_TARGETS.includes(cleanTarget)) {
    const allowed =
      cleanHosting === "self-hosted" ? VALID_SELF_HOSTED_ANCHOR_TARGETS : VALID_ANCHOR_TARGETS;
    return {
      valid: false,
      reason: `Invalid anchoring.targetChain '${cleanTarget}' (expected ${allowed.join(", ")}).`,
    };
  }
  return { valid: true, targetChain: cleanTarget, hosting: cleanHosting };
}

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;
const DEFAULT_SPONSOR_SERVICES = Object.freeze([
  "auth-delg",
  "creds",
  "staged-tx",
  "lease",
  "payrails",
]);

function normalizeSlug(raw = "my-muabase-app") {
  const clean = String(raw || "my-muabase-app")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return clean || "my-muabase-app";
}

function cleanHex(value) {
  return String(value || "").replace(/^0x/i, "").toLowerCase();
}

export function buildDefaultHybridValidators(projectSlug = "my-muabase-app", region = "us-east") {
  const slug = normalizeSlug(projectSlug);
  return [
    {
      account: `${slug}-cloud-1`,
      operatorId: MANAGED_CLOUD_OPERATOR_ID,
      provider: "muabase-cloud",
      endpoint: `https://val-1.${slug}.muabase.cloud`,
      role: "managed",
      region,
      publicKey: sha256Hex(`pk:${slug}:managed:1`, true),
    },
    {
      account: `${slug}-peer-coop`,
      operatorId: "coop-validator-eu",
      provider: "hetzner",
      endpoint: "https://val.coop-eu.example.org",
      role: "external",
      jurisdiction: "DE",
      publicKey: sha256Hex(`pk:${slug}:external:coop`, true),
    },
    {
      account: `${slug}-peer-custodian`,
      operatorId: "amin-custodian-me",
      provider: "ovh",
      endpoint: "https://val.amin-me.example.org",
      role: "external",
      jurisdiction: "AE",
      publicKey: sha256Hex(`pk:${slug}:external:amin`, true),
    },
    {
      account: `${slug}-peer-guardian`,
      operatorId: "community-guardian-us",
      provider: "gcp",
      endpoint: "https://val.guardian-us.example.org",
      role: "external",
      jurisdiction: "US",
      publicKey: sha256Hex(`pk:${slug}:external:guardian`, true),
    },
  ];
}

/**
 * Evaluates Hybrid 3f + 1 BFT anti-theater invariants:
 *  - N >= 4 (3f + 1, f >= 1) with quorum Q = floor(2N/3) + 1
 *  - managedCount >= 1 and externalCount >= Q (managed nodes < Q and cannot veto liveness/exit)
 *  - Unique accounts, endpoints, publicKeys (when provided), and independent external operatorIds
 *  - No single operatorId or infrastructure provider controls >= Q validators
 */
export function evaluateHybridBftTopology(validators = []) {
  const errors = [];
  if (!Array.isArray(validators)) {
    return {
      valid: false,
      validatorCount: 0,
      faultToleranceF: 0,
      quorumThreshold: 3,
      managedCount: 0,
      externalCount: 0,
      uniqueExternalOperators: 0,
      uniqueProviders: 0,
      maxOperatorCount: 0,
      maxProviderCount: 0,
      operatorCounts: {},
      providerCounts: {},
      errors: ["Hybrid BFT validators must be an array."],
    };
  }

  const validatorCount = validators.length;
  const faultToleranceF = validatorCount >= 4 ? Math.floor((validatorCount - 1) / 3) : 0;
  const quorumThreshold = validatorCount > 0 ? Math.floor((2 * validatorCount) / 3) + 1 : 3;

  if (validatorCount < 4) {
    errors.push(
      `Hybrid BFT requires at least 4 validators (3f + 1, f >= 1), got ${validatorCount}.`,
    );
  }

  const accounts = new Set();
  const endpoints = new Set();
  const publicKeys = new Set();
  const externalOperatorIds = new Set();
  const operatorCounts = {};
  const providerCounts = {};
  let managedCount = 0;
  let externalCount = 0;

  for (let i = 0; i < validators.length; i += 1) {
    const v = validators[i];
    if (!v || typeof v !== "object") {
      errors.push(`Validator[${i}] must be an object.`);
      continue;
    }
    const account = String(v.account ?? "").trim();
    const operatorId = String(v.operatorId ?? "").trim();
    const provider = String(v.provider ?? "").trim();
    const endpoint = String(v.endpoint ?? "").trim();
    const role = String(v.role ?? "").trim();
    const publicKey = v.publicKey !== undefined && v.publicKey !== null ? String(v.publicKey).trim() : "";

    if (!account) errors.push(`Validator[${i}] missing non-empty account.`);
    if (!operatorId) errors.push(`Validator[${i}] missing non-empty operatorId.`);
    if (!provider) errors.push(`Validator[${i}] missing non-empty provider.`);
    if (!endpoint) errors.push(`Validator[${i}] missing non-empty endpoint.`);
    if (role !== "managed" && role !== "external") {
      errors.push(`Validator[${i}] (${account || i}) role must be 'managed' or 'external', got '${role}'.`);
    }

    if (account) {
      const key = account.toLowerCase();
      if (accounts.has(key)) {
        errors.push(`Duplicate validator account '${account}'.`);
      }
      accounts.add(key);
    }

    if (endpoint) {
      const epKey = endpoint.replace(/\/$/, "").toLowerCase();
      if (endpoints.has(epKey)) {
        errors.push(`Duplicate validator endpoint '${endpoint}'.`);
      }
      endpoints.add(epKey);
    }

    if (publicKey) {
      const pkKey = publicKey.toLowerCase();
      if (publicKeys.has(pkKey)) {
        errors.push(`Duplicate validator publicKey '${publicKey}'.`);
      }
      publicKeys.add(pkKey);
    }

    if (role === "managed") {
      managedCount += 1;
      if (operatorId && operatorId !== MANAGED_CLOUD_OPERATOR_ID) {
        errors.push(
          `Managed validator '${account || i}' must use operatorId '${MANAGED_CLOUD_OPERATOR_ID}', got '${operatorId}'.`,
        );
      }
    } else if (role === "external") {
      externalCount += 1;
      if (operatorId.toLowerCase() === MANAGED_CLOUD_OPERATOR_ID) {
        errors.push(
          `External validator '${account || i}' cannot share managed operatorId '${MANAGED_CLOUD_OPERATOR_ID}'.`,
        );
      } else if (operatorId) {
        const opKey = operatorId.toLowerCase();
        if (externalOperatorIds.has(opKey)) {
          errors.push(
            `External validator operatorId '${operatorId}' is duplicated across multiple external nodes (Sybil operator concentration).`,
          );
        }
        externalOperatorIds.add(opKey);
      }
    }

    if (operatorId) {
      const opKey = operatorId.toLowerCase();
      operatorCounts[opKey] = (operatorCounts[opKey] || 0) + 1;
    }
    if (provider) {
      const provKey = provider.toLowerCase();
      providerCounts[provKey] = (providerCounts[provKey] || 0) + 1;
    }
  }

  const maxOperatorEntry = Object.entries(operatorCounts).sort((a, b) => b[1] - a[1])[0];
  const maxProviderEntry = Object.entries(providerCounts).sort((a, b) => b[1] - a[1])[0];
  const maxOperatorCount = maxOperatorEntry ? maxOperatorEntry[1] : 0;
  const maxProviderCount = maxProviderEntry ? maxProviderEntry[1] : 0;

  if (managedCount < 1) {
    errors.push("Hybrid BFT requires at least 1 managed cloud validator paired with external peers.");
  }
  if (validatorCount >= 4 && externalCount < quorumThreshold) {
    errors.push(
      `External validators (${externalCount}) must meet or exceed BFT quorum threshold ${quorumThreshold} of ${validatorCount} (managed nodes=${managedCount} cannot hold quorum or liveness veto).`,
    );
  }
  if (maxOperatorEntry && maxOperatorCount >= quorumThreshold) {
    errors.push(
      `Single operator '${maxOperatorEntry[0]}' controls ${maxOperatorCount}/${validatorCount} validators (>= quorum ${quorumThreshold}); single-vendor BFT theater is rejected.`,
    );
  }
  if (maxProviderEntry && maxProviderCount >= quorumThreshold) {
    errors.push(
      `Single infrastructure provider '${maxProviderEntry[0]}' hosts ${maxProviderCount}/${validatorCount} validators (>= quorum ${quorumThreshold}); diversify cloud/bare-metal providers.`,
    );
  }

  return {
    valid: errors.length === 0,
    validatorCount,
    faultToleranceF,
    quorumThreshold,
    managedCount,
    externalCount,
    uniqueExternalOperators: externalOperatorIds.size,
    uniqueProviders: Object.keys(providerCounts).length,
    maxOperatorCount,
    maxProviderCount,
    operatorCounts,
    providerCounts,
    errors,
  };
}

export function assertHybridBftTopology(validators = []) {
  const result = evaluateHybridBftTopology(validators);
  if (!result.valid) {
    throw new Error(`Hybrid BFT Anti-Theater Violation: ${result.errors.join("; ")}`);
  }
  return result;
}

export function buildCloudManifest(options = {}) {
  const projectSlug = normalizeSlug(options.projectSlug || options.name || "my-muabase-app");
  const mode = String(options.mode || "anchored").trim();
  const defaultHosting = mode === "anchored" ? "managed" : "hybrid";
  const hosting = String(options.hosting || options.topology || defaultHosting).trim();
  const region = String(options.region || "us-east").trim();
  const custodyMode = String(options.custodyMode || options.custody_mode || "SHURA_CO_CUSTODY").trim();
  const rootDomain = String(options.rootDomain || `${projectSlug}.muabase.cloud`).trim();
  const targetChain = String(options.targetChain || options.anchorTarget || DEFAULT_ANCHOR_TARGET).trim();
  const anchorIntervalCommits =
    options.anchorIntervalCommits !== undefined ? Number(options.anchorIntervalCommits) : 64;

  const rawSponsor = options.sponsorPolicy && typeof options.sponsorPolicy === "object"
    ? options.sponsorPolicy
    : {};
  const allowedServices = Array.isArray(rawSponsor.allowedServices) && rawSponsor.allowedServices.length > 0
    ? rawSponsor.allowedServices.map(String)
    : [...DEFAULT_SPONSOR_SERVICES];

  const validators =
    options.validators !== undefined
      ? options.validators
      : mode === "federated"
        ? buildDefaultHybridValidators(projectSlug, region)
        : [];

  const rawAllowedOrigins = Array.isArray(options.allowedOrigins)
    ? options.allowedOrigins
    : Array.isArray(options.origins?.allowedOrigins)
      ? options.origins.allowedOrigins
      : [];
  const allowedOrigins = [...new Set(rawAllowedOrigins.map((o) => String(o).trim()).filter(Boolean))];

  const manifest = {
    version: CLOUD_MANIFEST_VERSION,
    projectSlug,
    mode,
    hosting,
    region,
    custodyMode,
    origins: {
      rootDomain,
      rpcEndpoint: String(options.rpcEndpoint || options.origins?.rpcEndpoint || `https://${rootDomain}`).replace(/\/$/, ""),
      edgeEndpoint: String(options.edgeEndpoint || options.origins?.edgeEndpoint || `https://edge.${rootDomain}`).replace(/\/$/, ""),
      sitesWildcard: `*.${rootDomain}`,
      supervisorOrigin: `https://supervisor.${rootDomain}`,
      isolatedWebAuthn: options.isolatedWebAuthn !== undefined ? Boolean(options.isolatedWebAuthn) : true,
      allowedOrigins,
    },
    anchoring: {
      enabled: options.anchoringEnabled !== undefined ? Boolean(options.anchoringEnabled) : true,
      anchorIntervalCommits,
      targetChain,
      coldSegmentBackup: "segments.cold",
    },
    sponsorPolicy: {
      sponsorAccount: String(rawSponsor.sponsorAccount || "cloud-sponsor").trim(),
      maxSponsoredActionsPerDay:
        rawSponsor.maxSponsoredActionsPerDay !== undefined
          ? Number(rawSponsor.maxSponsoredActionsPerDay)
          : 1000,
      dailyCpuBudgetUs:
        rawSponsor.dailyCpuBudgetUs !== undefined ? Number(rawSponsor.dailyCpuBudgetUs) : 5_000_000,
      allowedServices,
    },
    validators,
  };

  validateCloudManifest(manifest);
  return manifest;
}

export function validateCloudManifest(manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== "object") {
    throw new Error("Cloud manifest must be a JSON object.");
  }
  if (manifest.version !== CLOUD_MANIFEST_VERSION) {
    errors.push(`Unsupported cloud manifest version '${manifest.version}' (expected '${CLOUD_MANIFEST_VERSION}').`);
  }
  if (typeof manifest.projectSlug !== "string" || !SLUG_RE.test(manifest.projectSlug)) {
    errors.push("projectSlug must be lowercase alphanumeric/hyphen (1..48 chars).");
  }
  if (!VALID_CLOUD_MODES.includes(manifest.mode)) {
    errors.push(`Invalid mode '${manifest.mode}' (expected ${VALID_CLOUD_MODES.join(", ")}).`);
  }
  if (!VALID_CLOUD_HOSTING.includes(manifest.hosting)) {
    errors.push(`Invalid hosting '${manifest.hosting}' (expected ${VALID_CLOUD_HOSTING.join(", ")}).`);
  }
  if (manifest.mode === "anchored" && manifest.hosting === "hybrid") {
    errors.push("Invalid hosting 'hybrid' for mode 'anchored' (use 'managed', or choose mode 'witnessed' / 'federated' for 'hybrid').");
  }
  if ((manifest.mode === "witnessed" || manifest.mode === "federated") && manifest.hosting === "managed") {
    errors.push(`Anti-theater violation: mode '${manifest.mode}' forbids 'managed'-only hosting (use 'hybrid').`);
  }
  if (!VALID_CLOUD_REGIONS.includes(manifest.region)) {
    errors.push(`Invalid region '${manifest.region}' (expected ${VALID_CLOUD_REGIONS.join(", ")}).`);
  }
  if (!VALID_CUSTODY_MODES.includes(manifest.custodyMode)) {
    errors.push(`Invalid custodyMode '${manifest.custodyMode}' (expected ${VALID_CUSTODY_MODES.join(", ")}).`);
  }

  const origins = manifest.origins;
  if (!origins || typeof origins !== "object") {
    errors.push("Manifest missing origins configuration.");
  } else {
    if (!origins.rootDomain || typeof origins.rootDomain !== "string") {
      errors.push("origins.rootDomain is required.");
    }
    if (!origins.rpcEndpoint || typeof origins.rpcEndpoint !== "string") {
      errors.push("origins.rpcEndpoint is required.");
    }
    if (!origins.supervisorOrigin || !String(origins.supervisorOrigin).includes("supervisor.")) {
      errors.push("origins.supervisorOrigin must isolate signing on supervisor.{{root}}.");
    }
    if (origins.isolatedWebAuthn !== true) {
      errors.push("origins.isolatedWebAuthn must be true to prevent cross-origin passkey leakage.");
    }
  }

  const anchoring = manifest.anchoring;
  if (!anchoring || typeof anchoring !== "object") {
    errors.push("Manifest missing anchoring configuration.");
  } else {
    if (anchoring.enabled !== true) {
      errors.push("anchoring.enabled must remain true on Managed Cloud deployments.");
    }
    if (!Number.isSafeInteger(anchoring.anchorIntervalCommits) || anchoring.anchorIntervalCommits < 1) {
      errors.push("anchoring.anchorIntervalCommits must be a positive integer >= 1.");
    }
    const anchorCheck = validateAnchorTargetForHosting(anchoring.targetChain, manifest.hosting);
    if (!anchorCheck.valid) {
      errors.push(anchorCheck.reason);
    }
  }

  const sponsor = manifest.sponsorPolicy;
  if (!sponsor || typeof sponsor !== "object") {
    errors.push("Manifest missing sponsorPolicy configuration.");
  } else {
    if (!sponsor.sponsorAccount || typeof sponsor.sponsorAccount !== "string") {
      errors.push("sponsorPolicy.sponsorAccount must be non-empty.");
    }
    if (!Number.isSafeInteger(sponsor.maxSponsoredActionsPerDay) || sponsor.maxSponsoredActionsPerDay < 0) {
      errors.push("sponsorPolicy.maxSponsoredActionsPerDay must be a non-negative integer.");
    }
    if (!Number.isSafeInteger(sponsor.dailyCpuBudgetUs) || sponsor.dailyCpuBudgetUs < 0) {
      errors.push("sponsorPolicy.dailyCpuBudgetUs must be a non-negative integer.");
    }
    if (!Array.isArray(sponsor.allowedServices) || sponsor.allowedServices.length === 0) {
      errors.push("sponsorPolicy.allowedServices must list at least one canonical Wasm service slug.");
    } else {
      for (const svc of sponsor.allowedServices) {
        if (!CANONICAL_SERVICE_SLUGS.has(svc)) {
          errors.push(`sponsorPolicy.allowedServices contains non-canonical service slug '${svc}'.`);
        }
      }
    }
  }

  let bftSummary = null;
  if (manifest.mode === "federated") {
    bftSummary = evaluateHybridBftTopology(manifest.validators);
    if (!bftSummary.valid) {
      errors.push(`Hybrid Federated Anti-Theater Violation: ${bftSummary.errors.join("; ")}`);
    }
  }

  if (errors.length > 0) {
    throw new Error(errors.join(" "));
  }

  return { valid: true, bftSummary };
}

export function buildSponsorPolicyWasmAction(manifest, callerAccount = "alice") {
  validateCloudManifest(manifest);
  return {
    sender: callerAccount,
    service: "creds",
    method: "configureSponsorPolicy",
    data: {
      sponsor_account: manifest.sponsorPolicy.sponsorAccount,
      max_actions_per_day: manifest.sponsorPolicy.maxSponsoredActionsPerDay,
      daily_cpu_budget_us: manifest.sponsorPolicy.dailyCpuBudgetUs,
      allowed_services: manifest.sponsorPolicy.allowedServices,
    },
  };
}

export function buildCloudIntentPreview({
  action,
  manifest,
  custodyMode,
  params = {},
  userChoices,
} = {}) {
  const m = manifest && typeof manifest === "object" ? manifest : buildCloudManifest();
  validateCloudManifest(m);

  const chosenCustody = custodyMode || m.custodyMode || "SHURA_CO_CUSTODY";
  const reversibility =
    action === "configureHybridPeers" ||
    (action === "provisionInstance" && m.mode === "federated")
      ? "TIMELOCKED_MIGRATION"
      : "REVERSIBLE";

  const baseParams = {
    anchor_interval: String(m.anchoring.anchorIntervalCommits),
    hosting: m.hosting,
    mode: m.mode,
    project_slug: m.projectSlug,
    region: m.region,
    target_chain: m.anchoring.targetChain,
  };
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null) continue;
    baseParams[k] = typeof v === "object" ? JSON.stringify(v) : String(v);
  }

  const systemGuarantees = [
    "Zero protocol-author keys exist in software, cloud control-plane, or on-chain state.",
    "1-command portable VeriTrie snapshot + veritrie.state_proof.v1 exit to self-hosted muanode stays open.",
    `Isolated sites (${m.origins.sitesWildcard}) and WebAuthn origin (${m.origins.supervisorOrigin}) prevent key leakage.`,
  ];
  if (m.mode === "federated" || action === "configureHybridPeers") {
    systemGuarantees.push(
      "Anti-theater 3f + 1 federated invariant blocks single-vendor quorum concentration (managed nodes < 2f + 1).",
    );
  }
  if (action === "configureSponsorQuota") {
    systemGuarantees.push(
      "Gasless sponsor limits compile deterministically to creds::configureSponsorPolicy (zero volatile gas token).",
    );
  }
  if (action === "deployWorkload") {
    systemGuarantees.push(
      "Only the 15 canonical Wasm service slugs and strict-CSP consensus-anchored sites bundles are accepted.",
    );
  }

  const defaultChoices = [
    `Trust mode: ${m.mode} (${m.hosting}) in region '${m.region}'`,
    `Custody posture: ${chosenCustody} (user exit preserved)`,
    `External anchor target: ${m.anchoring.targetChain} every ${m.anchoring.anchorIntervalCommits} commits`,
  ];
  if (m.mode === "federated") {
    defaultChoices.push(`Hybrid federated validator peers: ${m.validators.length} nodes`);
  }

  return previewIntent({
    service: CLOUD_MANIFEST_VERSION,
    action,
    custodyMode: chosenCustody,
    reversibility,
    params: baseParams,
    flows: [],
    systemGuarantees,
    userChoices: Array.isArray(userChoices) && userChoices.length > 0 ? userChoices : defaultChoices,
  });
}

export function assertMatchingCloudIntentHash(preview, providedIntentHash) {
  if (!providedIntentHash || !isNonZeroSha256Hex(String(providedIntentHash))) {
    throw new Error(
      `Explicit muabase.intent.v1 confirmation required: pass --intent-hash ${preview.intentHash} (run with --dry-run first to inspect IntentPreview).`,
    );
  }
  if (cleanHex(providedIntentHash) !== cleanHex(preview.intentHash)) {
    throw new Error(
      `IntentHash mismatch: expected ${preview.intentHash} for current parameters, got ${providedIntentHash}.`,
    );
  }
  return preview.intentHash;
}

export function buildSyntheticAnchoredStateProof({
  keyUtf8 = "cloud/checkpoint/latest",
  valuePayload = { service: CLOUD_MANIFEST_VERSION, status: "ANCHORED" },
  blockNum = 128,
  producer = "muabase-cloud-anchor",
} = {}) {
  const keyBytes = Buffer.from(String(keyUtf8), "utf8");
  const valStr = typeof valuePayload === "string" ? valuePayload : JSON.stringify(valuePayload);
  const valueBytes = Buffer.from(valStr, "utf8");
  const entryHash = hashEntry(keyBytes, 0, valueBytes);
  const stateRootBuf = hashRootEnvelope(keyBytes, entryHash);
  const stateRoot = stateRootBuf.toString("hex");
  const blockId = createHash("sha256")
    .update(Buffer.concat([stateRootBuf, keyBytes]))
    .digest("hex");

  const keyHex = keyBytes.toString("hex");
  const valueHex = valueBytes.toString("hex");

  const stateProof = {
    version: PROOF_VERSION,
    db: "service",
    keyHex,
    valueTag: 0,
    valueHex,
    anchor: {
      blockNum,
      blockId,
      producer,
      stateRoot,
      headerSignature: "",
    },
    proof: {
      isInclusion: true,
      emptyTree: false,
      singleEntry: true,
      targetKeyHex: keyHex,
      rootPrefixHex: keyHex,
      steps: [],
    },
  };

  const diffProof = {
    version: DIFF_PROOF_VERSION,
    anchor: {
      blockNum,
      blockId,
      producer,
      stateRoot,
    },
    proof: {
      preStateRoot: "0".repeat(64),
      preSkeleton: { kind: "empty" },
      mutations: [
        {
          op: "upsert",
          keyHex,
          valueTag: 0,
          valueHex,
        },
      ],
    },
  };

  return { stateProof, diffProof, stateRoot, blockId, blockNum };
}

export function verifyCloudAnchor({
  stateProof,
  checkpointBundle,
  targetChain = DEFAULT_ANCHOR_TARGET,
  expectedStateRoot,
} = {}) {
  if (!VALID_ANCHOR_TARGETS.includes(targetChain)) {
    return {
      valid: false,
      stateProofValid: false,
      checkpointValid: false,
      reason: `Unsupported anchor target '${targetChain}' (expected ${VALID_ANCHOR_TARGETS.join(", ")}).`,
    };
  }
  if (!stateProof || typeof stateProof !== "object") {
    return {
      valid: false,
      stateProofValid: false,
      checkpointValid: false,
      reason: "Missing veritrie.state_proof.v1 bundle.",
    };
  }

  const spResult = verifyAnchoredProof(
    stateProof,
    expectedStateRoot ? { expectedRoot: cleanHex(expectedStateRoot) } : {},
  );
  if (!spResult.valid) {
    return {
      valid: false,
      stateProofValid: false,
      checkpointValid: false,
      reason: spResult.reason || "State proof verification failed.",
    };
  }

  const anchor = stateProof.anchor;
  const bundle =
    checkpointBundle ||
    buildCheckpointAnchorBundle({
      chainId: cleanHex(anchor.blockId),
      blockNum: anchor.blockNum,
      blockId: anchor.blockId,
      producer: anchor.producer || "muabase-cloud-anchor",
      stateRoot: anchor.stateRoot,
      headerSignature: anchor.headerSignature || "",
      targetChain,
    });

  const cpResult = verifyCheckpointAnchorBundle(bundle);
  if (!cpResult.valid) {
    return {
      valid: false,
      stateProofValid: true,
      checkpointValid: false,
      reason: cpResult.reason || "Checkpoint anchor verification failed.",
    };
  }

  if (cleanHex(bundle.stateRoot) !== cleanHex(anchor.stateRoot)) {
    return {
      valid: false,
      stateProofValid: true,
      checkpointValid: false,
      reason: "Checkpoint bundle stateRoot does not match veritrie.state_proof.v1 anchor.stateRoot.",
    };
  }
  if (bundle.blockNum !== anchor.blockNum) {
    return {
      valid: false,
      stateProofValid: true,
      checkpointValid: false,
      reason: "Checkpoint bundle blockNum does not match stateProof anchor.blockNum.",
    };
  }

  return {
    valid: true,
    stateProofValid: true,
    checkpointValid: true,
    proofMode: spResult.mode,
    blockNum: anchor.blockNum,
    blockId: anchor.blockId,
    producer: anchor.producer || "",
    stateRoot: cleanHex(anchor.stateRoot),
    targetChain: bundle.targetChain,
    anchorDigest: bundle.anchorDigest,
    bitcoinOpReturnHex: bundle.bitcoinOpReturnHex,
    bitcoinOpReturnBytes: bundle.bitcoinOpReturnBytes,
    evmCalldata: bundle.evmCalldata,
    recordExternalAnchorAction: bundle.recordExternalAnchorAction,
  };
}

export function buildPortableExitBundle({
  manifest,
  blockNum = 128,
  stateProof,
  diffProof,
  checkpointBundle,
  coldSegments,
} = {}) {
  const m = manifest ? manifest : buildCloudManifest();
  validateCloudManifest(m);

  const synthetic =
    stateProof && diffProof
      ? null
      : buildSyntheticAnchoredStateProof({
          keyUtf8: `cloud/exit/${m.projectSlug}`,
          valuePayload: {
            projectSlug: m.projectSlug,
            mode: m.mode,
            hosting: m.hosting,
            custodyMode: m.custodyMode,
            rootDomain: m.origins.rootDomain,
            blockNum,
          },
          blockNum,
          producer:
            m.mode === "federated"
              ? m.validators[0]?.account || `${m.projectSlug}-cloud-1`
              : `${m.projectSlug}-anchor-1`,
        });

  const resolvedStateProof = stateProof || synthetic.stateProof;
  const resolvedDiffProof = diffProof || synthetic.diffProof;
  const anchor = resolvedStateProof.anchor;

  const anchorCheck = verifyCloudAnchor({
    stateProof: resolvedStateProof,
    checkpointBundle,
    targetChain: m.anchoring.targetChain,
  });
  if (!anchorCheck.valid) {
    throw new Error(`Cannot build exit bundle with invalid anchor: ${anchorCheck.reason}`);
  }

  const diffCheck = verifyDiffProof(resolvedDiffProof, { expectedRoot: anchor.stateRoot });
  if (!diffCheck.valid) {
    throw new Error(`Cannot build exit bundle with invalid diff proof: ${diffCheck.reason}`);
  }

  const resolvedCheckpoint =
    checkpointBundle ||
    buildCheckpointAnchorBundle({
      chainId: anchor.blockId,
      blockNum: anchor.blockNum,
      blockId: anchor.blockId,
      producer: anchor.producer || `${m.projectSlug}-anchor-1`,
      stateRoot: anchor.stateRoot,
      headerSignature: anchor.headerSignature || "",
      targetChain: m.anchoring.targetChain,
    });

  const segments =
    Array.isArray(coldSegments) && coldSegments.length > 0
      ? coldSegments
      : [
          {
            segmentId: "segments.cold.0001",
            keyRange: "[0x00, 0xff)",
            stateRoot: cleanHex(anchor.stateRoot),
            sha256: sha256Hex(`cold:${m.projectSlug}:${anchor.blockNum}:${anchor.stateRoot}`, false),
          },
        ];

  const snapshotDigest = sha256Hex(
    JSON.stringify({
      projectSlug: m.projectSlug,
      blockNum: anchor.blockNum,
      stateRoot: cleanHex(anchor.stateRoot),
      segments,
    }),
    false,
  );

  const unilateralExitAction =
    m.custodyMode === "SELF_CUSTODY"
      ? {
          custodyMode: "SELF_CUSTODY",
          note: "Keys remain 100% client-held; point @muabase/sdk endpoint to your self-hosted muanode URL.",
        }
      : {
          custodyMode: m.custodyMode,
          service: "custody",
          method: "proposeRecovery",
          reason: "UNILATERAL_USER_EXIT",
          note: "User + Guardian Circle unlock funds after timelock without managed cloud operator permission.",
        };

  return {
    version: CLOUD_EXIT_SNAPSHOT_VERSION,
    exportedAt: new Date().toISOString(),
    projectSlug: m.projectSlug,
    blockNum: anchor.blockNum,
    stateRoot: cleanHex(anchor.stateRoot),
    snapshotDigest,
    manifest: m,
    coldSegments: segments,
    stateProof: resolvedStateProof,
    diffProof: resolvedDiffProof,
    checkpoint: resolvedCheckpoint,
    unilateralExitAction,
    selfHostRestore: {
      snapshotFile: `${m.projectSlug}-block-${anchor.blockNum}.veritrie.snapshot`,
      commands: [
        `node tools/verify-merkle-proof.mjs ./exit-state-proof.json --expected-root ${cleanHex(anchor.stateRoot)}`,
        `psibase-load-snapshot ./${m.projectSlug}-block-${anchor.blockNum}.veritrie.snapshot --verify-state-root ${cleanHex(anchor.stateRoot)}`,
        `muanode ./data --mode anchored --anchor-interval ${m.anchoring.anchorIntervalCommits} --listen 127.0.0.1:8080`,
      ],
    },
  };
}

export function verifyPortableExitBundle(exitBundle) {
  try {
    if (!exitBundle || typeof exitBundle !== "object") {
      return { valid: false, reason: "Exit bundle must be a JSON object." };
    }
    if (exitBundle.version !== CLOUD_EXIT_SNAPSHOT_VERSION) {
      return {
        valid: false,
        reason: `Unsupported exit snapshot version '${exitBundle.version}' (expected '${CLOUD_EXIT_SNAPSHOT_VERSION}').`,
      };
    }

    validateCloudManifest(exitBundle.manifest);

    const anchorRes = verifyCloudAnchor({
      stateProof: exitBundle.stateProof,
      checkpointBundle: exitBundle.checkpoint,
      targetChain: exitBundle.manifest.anchoring.targetChain,
      expectedStateRoot: exitBundle.stateRoot,
    });
    if (!anchorRes.valid) {
      return {
        valid: false,
        stateProofValid: anchorRes.stateProofValid,
        diffProofValid: false,
        checkpointValid: anchorRes.checkpointValid,
        reason: anchorRes.reason,
      };
    }

    const diffRes = verifyDiffProof(exitBundle.diffProof, {
      expectedRoot: cleanHex(exitBundle.stateRoot),
    });
    if (!diffRes.valid) {
      return {
        valid: false,
        stateProofValid: true,
        diffProofValid: false,
        checkpointValid: true,
        reason: diffRes.reason || "Diff proof verification failed.",
      };
    }

    if (exitBundle.blockNum !== anchorRes.blockNum) {
      return {
        valid: false,
        stateProofValid: true,
        diffProofValid: true,
        checkpointValid: true,
        reason: "Exit bundle blockNum does not match anchored stateProof blockNum.",
      };
    }

    const expectedSnapshotDigest = sha256Hex(
      JSON.stringify({
        projectSlug: exitBundle.manifest.projectSlug,
        blockNum: exitBundle.blockNum,
        stateRoot: cleanHex(exitBundle.stateRoot),
        segments: exitBundle.coldSegments,
      }),
      false,
    );
    if (cleanHex(exitBundle.snapshotDigest) !== expectedSnapshotDigest) {
      return {
        valid: false,
        stateProofValid: true,
        diffProofValid: true,
        checkpointValid: true,
        reason: "snapshotDigest mismatch against coldSegments/stateRoot.",
      };
    }

    return {
      valid: true,
      version: CLOUD_EXIT_SNAPSHOT_VERSION,
      projectSlug: exitBundle.manifest.projectSlug,
      blockNum: exitBundle.blockNum,
      stateRoot: cleanHex(exitBundle.stateRoot),
      anchorDigest: anchorRes.anchorDigest,
      stateProofValid: true,
      diffProofValid: true,
      checkpointValid: true,
    };
  } catch (err) {
    return {
      valid: false,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

export function createCloudControlPlaneClient({
  cloudEndpoint = process.env.MUABASE_CLOUD_API || DEFAULT_CLOUD_API_ENDPOINT,
  apiToken = process.env.MUABASE_CLOUD_TOKEN || "",
  fetchImpl = globalThis.fetch,
} = {}) {
  const baseUrl = String(cloudEndpoint || DEFAULT_CLOUD_API_ENDPOINT).replace(/\/$/, "");

  function buildHeaders() {
    const headers = { "Content-Type": "application/json" };
    if (apiToken) {
      headers.Authorization = `Bearer ${apiToken}`;
    }
    return headers;
  }

  function redactedHeaders() {
    const headers = { "Content-Type": "application/json" };
    if (apiToken) {
      headers.Authorization = "Bearer <redacted>";
    }
    return headers;
  }

  async function dispatch(method, path, body, extras = {}) {
    const url = `${baseUrl}${path}`;
    const res = await fetchJsonWithTiming(
      url,
      {
        method,
        headers: buildHeaders(),
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      },
      fetchImpl,
    );
    if (!res.ok) {
      const err = new Error(`Cloud control-plane HTTP ${res.status} from ${url}`);
      err.status = res.status;
      err.url = url;
      err.response = res.parsed;
      throw err;
    }
    return {
      ok: true,
      dryRun: false,
      url,
      elapsedMs: res.elapsedMs,
      ...extras,
      data: res.parsed,
    };
  }

  return {
    baseUrl,

    async provision({ manifest, custodyMode, intentHash, dryRun = false } = {}) {
      const m = buildCloudManifest(manifest || {});
      const chosenCustody = custodyMode || m.custodyMode;
      const intentPreview = buildCloudIntentPreview({
        action: "provisionInstance",
        manifest: m,
        custodyMode: chosenCustody,
      });

      const body = {
        version: CLOUD_MANIFEST_VERSION,
        manifest: { ...m, custodyMode: chosenCustody },
        intentHash: intentHash || intentPreview.intentHash,
      };
      const url = `${baseUrl}/v1/deployments`;
      if (dryRun) {
        return {
          ok: true,
          dryRun: true,
          version: CLOUD_MANIFEST_VERSION,
          request: { method: "POST", url, headers: redactedHeaders(), body },
          manifest: m,
          intentPreview,
          sponsorAction: buildSponsorPolicyWasmAction(m),
        };
      }

      assertMatchingCloudIntentHash(intentPreview, intentHash);
      return dispatch("POST", "/v1/deployments", body, { intentPreview });
    },

    async deploy({
      manifest,
      projectSlug,
      wasmServices = [],
      wasmArtifactDigests = {},
      sitesBundleDigest,
      strictCsp = true,
      custodyMode,
      intentHash,
      dryRun = false,
    } = {}) {
      const m = buildCloudManifest(
        manifest ? { ...manifest, ...(projectSlug ? { projectSlug } : {}) } : { projectSlug },
      );
      if (!Array.isArray(wasmServices)) {
        throw new Error("wasmServices must be an array of canonical Wasm service slugs.");
      }
      for (const svc of wasmServices) {
        if (!CANONICAL_SERVICE_SLUGS.has(svc)) {
          throw new Error(`Non-canonical Wasm service slug '${svc}' cannot be deployed.`);
        }
      }
      for (const [svc, digest] of Object.entries(wasmArtifactDigests || {})) {
        if (!CANONICAL_SERVICE_SLUGS.has(svc)) {
          throw new Error(`Non-canonical Wasm service slug '${svc}' in wasmArtifactDigests.`);
        }
        if (!isNonZeroSha256Hex(String(digest))) {
          throw new Error(`wasmArtifactDigests['${svc}'] must be a non-zero 32-byte SHA-256 hex digest.`);
        }
      }
      if (sitesBundleDigest !== undefined && sitesBundleDigest !== null && sitesBundleDigest !== "") {
        if (!isNonZeroSha256Hex(String(sitesBundleDigest))) {
          throw new Error("sitesBundleDigest must be a non-zero 32-byte SHA-256 hex digest.");
        }
      }
      if (strictCsp !== true) {
        throw new Error("strictCsp must remain true for consensus-anchored sites bundles.");
      }

      const chosenCustody = custodyMode || m.custodyMode;
      const intentPreview = buildCloudIntentPreview({
        action: "deployWorkload",
        manifest: m,
        custodyMode: chosenCustody,
        params: {
          services: [...wasmServices].sort().join(",") || "none",
          sites_digest: sitesBundleDigest ? cleanHex(sitesBundleDigest) : "unchanged",
          strict_csp: "true",
        },
      });

      const body = {
        version: CLOUD_MANIFEST_VERSION,
        projectSlug: m.projectSlug,
        wasmServices,
        wasmArtifactDigests,
        sitesBundleDigest: sitesBundleDigest || null,
        strictCsp: true,
        origins: m.origins,
        intentHash: intentHash || intentPreview.intentHash,
      };
      const url = `${baseUrl}/v1/deployments/${encodeURIComponent(m.projectSlug)}/deploy`;
      if (dryRun) {
        return {
          ok: true,
          dryRun: true,
          version: CLOUD_MANIFEST_VERSION,
          request: { method: "POST", url, headers: redactedHeaders(), body },
          intentPreview,
        };
      }

      assertMatchingCloudIntentHash(intentPreview, intentHash);
      return dispatch(
        "POST",
        `/v1/deployments/${encodeURIComponent(m.projectSlug)}/deploy`,
        body,
        { intentPreview },
      );
    },

    async status({ manifest, projectSlug, dryRun = false } = {}) {
      const m = buildCloudManifest(
        manifest ? { ...manifest, ...(projectSlug ? { projectSlug } : {}) } : { projectSlug },
      );
      const url = `${baseUrl}/v1/deployments/${encodeURIComponent(m.projectSlug)}/status`;
      if (dryRun) {
        return {
          ok: true,
          dryRun: true,
          version: CLOUD_MANIFEST_VERSION,
          request: { method: "GET", url, headers: redactedHeaders() },
          simulatedStatus: {
            projectSlug: m.projectSlug,
            mode: m.mode,
            hosting: m.hosting,
            region: m.region,
            custodyMode: m.custodyMode,
            health: "healthy",
            checkpointLagCommits: 0,
            coldSegmentBackup: m.anchoring.coldSegmentBackup,
            origins: m.origins,
            sponsorQuota: {
              sponsorAccount: m.sponsorPolicy.sponsorAccount,
              usedActionsToday: 0,
              maxSponsoredActionsPerDay: m.sponsorPolicy.maxSponsoredActionsPerDay,
              dailyCpuBudgetUs: m.sponsorPolicy.dailyCpuBudgetUs,
            },
            hybridFederated:
              m.mode === "federated" ? evaluateHybridBftTopology(m.validators) : null,
          },
        };
      }

      return dispatch("GET", `/v1/deployments/${encodeURIComponent(m.projectSlug)}/status`);
    },

    async peers({
      manifest,
      projectSlug,
      validators,
      mode = "inspect",
      custodyMode,
      intentHash,
      dryRun = false,
    } = {}) {
      const slug = normalizeSlug(projectSlug || manifest?.projectSlug || "my-muabase-app");
      const m = buildCloudManifest({
        ...(manifest || {}),
        projectSlug: slug,
        mode: "federated",
        hosting: "hybrid",
        ...(validators !== undefined ? { validators } : {}),
      });
      const evaluation = assertHybridBftTopology(m.validators);

      if (mode === "inspect") {
        const url = `${baseUrl}/v1/deployments/${encodeURIComponent(m.projectSlug)}/peers`;
        if (dryRun) {
          return {
            ok: true,
            dryRun: true,
            version: CLOUD_MANIFEST_VERSION,
            request: { method: "GET", url, headers: redactedHeaders() },
            projectSlug: m.projectSlug,
            validators: m.validators,
            evaluation,
          };
        }
        return dispatch("GET", `/v1/deployments/${encodeURIComponent(m.projectSlug)}/peers`, undefined, {
          evaluation,
        });
      }

      const chosenCustody = custodyMode || m.custodyMode;
      const intentPreview = buildCloudIntentPreview({
        action: "configureHybridPeers",
        manifest: m,
        custodyMode: chosenCustody,
        params: {
          external_count: String(evaluation.externalCount),
          managed_count: String(evaluation.managedCount),
          quorum_threshold: String(evaluation.quorumThreshold),
          validator_count: String(evaluation.validatorCount),
        },
      });
      const body = {
        version: CLOUD_MANIFEST_VERSION,
        projectSlug: m.projectSlug,
        validators: m.validators,
        evaluation,
        intentHash: intentHash || intentPreview.intentHash,
      };
      const url = `${baseUrl}/v1/deployments/${encodeURIComponent(m.projectSlug)}/peers`;
      if (dryRun) {
        return {
          ok: true,
          dryRun: true,
          version: CLOUD_MANIFEST_VERSION,
          request: { method: "PUT", url, headers: redactedHeaders(), body },
          evaluation,
          intentPreview,
        };
      }

      assertMatchingCloudIntentHash(intentPreview, intentHash);
      return dispatch(
        "PUT",
        `/v1/deployments/${encodeURIComponent(m.projectSlug)}/peers`,
        body,
        { evaluation, intentPreview },
      );
    },

    async configureSponsor({
      manifest,
      projectSlug,
      sponsorPolicy,
      custodyMode,
      intentHash,
      dryRun = false,
    } = {}) {
      const m = buildCloudManifest({
        ...(manifest || {}),
        ...(projectSlug ? { projectSlug } : {}),
        ...(sponsorPolicy ? { sponsorPolicy } : {}),
      });
      const chosenCustody = custodyMode || m.custodyMode;
      const sponsorAction = buildSponsorPolicyWasmAction(m);
      const intentPreview = buildCloudIntentPreview({
        action: "configureSponsorQuota",
        manifest: m,
        custodyMode: chosenCustody,
        params: {
          allowed_services: m.sponsorPolicy.allowedServices.join(","),
          daily_cpu_budget_us: String(m.sponsorPolicy.dailyCpuBudgetUs),
          max_actions_per_day: String(m.sponsorPolicy.maxSponsoredActionsPerDay),
          sponsor_account: m.sponsorPolicy.sponsorAccount,
        },
      });
      const body = {
        version: CLOUD_MANIFEST_VERSION,
        projectSlug: m.projectSlug,
        sponsorPolicy: m.sponsorPolicy,
        wasmAction: sponsorAction,
        intentHash: intentHash || intentPreview.intentHash,
      };
      const url = `${baseUrl}/v1/deployments/${encodeURIComponent(m.projectSlug)}/sponsor`;
      if (dryRun) {
        return {
          ok: true,
          dryRun: true,
          version: CLOUD_MANIFEST_VERSION,
          request: { method: "PUT", url, headers: redactedHeaders(), body },
          sponsorAction,
          intentPreview,
        };
      }

      assertMatchingCloudIntentHash(intentPreview, intentHash);
      return dispatch(
        "PUT",
        `/v1/deployments/${encodeURIComponent(m.projectSlug)}/sponsor`,
        body,
        { sponsorAction, intentPreview },
      );
    },

    async verifyAnchor({
      stateProof,
      checkpointBundle,
      targetChain = DEFAULT_ANCHOR_TARGET,
      expectedStateRoot,
      endpoint,
      keyUtf8 = "cloud/checkpoint/latest",
      dryRun = false,
    } = {}) {
      if (stateProof) {
        return verifyCloudAnchor({
          stateProof,
          checkpointBundle,
          targetChain,
          expectedStateRoot,
        });
      }
      if (dryRun || !endpoint) {
        const { stateProof: syntheticProof } = buildSyntheticAnchoredStateProof({ keyUtf8 });
        return {
          dryRun: true,
          simulated: true,
          ...verifyCloudAnchor({
            stateProof: syntheticProof,
            checkpointBundle,
            targetChain,
            expectedStateRoot,
          }),
        };
      }
      const { data: fetchedProof } = await fetchStateProof(
        endpoint,
        { db: "service", keyUtf8 },
        fetchImpl,
      );
      return verifyCloudAnchor({
        stateProof: fetchedProof,
        checkpointBundle,
        targetChain,
        expectedStateRoot,
      });
    },

    async exportSnapshot({
      manifest,
      projectSlug,
      custodyMode,
      intentHash,
      blockNum = 128,
      dryRun = false,
    } = {}) {
      const m = buildCloudManifest({
        ...(manifest || {}),
        ...(projectSlug ? { projectSlug } : {}),
        ...(custodyMode ? { custodyMode } : {}),
      });
      const chosenCustody = custodyMode || m.custodyMode;
      const intentPreview = buildCloudIntentPreview({
        action: "exportExitSnapshot",
        manifest: m,
        custodyMode: chosenCustody,
        params: {
          block_num: String(blockNum),
          cold_backup: m.anchoring.coldSegmentBackup,
        },
      });
      const exitBundle = buildPortableExitBundle({ manifest: m, blockNum });
      const verification = verifyPortableExitBundle(exitBundle);
      if (!verification.valid) {
        throw new Error(`Generated exit snapshot failed verification: ${verification.reason}`);
      }

      const url = `${baseUrl}/v1/deployments/${encodeURIComponent(m.projectSlug)}/snapshots/export`;
      const body = {
        version: CLOUD_MANIFEST_VERSION,
        projectSlug: m.projectSlug,
        blockNum,
        intentHash: intentHash || intentPreview.intentHash,
      };
      if (dryRun) {
        return {
          ok: true,
          dryRun: true,
          version: CLOUD_EXIT_SNAPSHOT_VERSION,
          request: { method: "POST", url, headers: redactedHeaders(), body },
          intentPreview,
          verification,
          exitBundle,
        };
      }

      assertMatchingCloudIntentHash(intentPreview, intentHash);
      try {
        const remote = await dispatch(
          "POST",
          `/v1/deployments/${encodeURIComponent(m.projectSlug)}/snapshots/export`,
          body,
          { intentPreview },
        );
        const remoteBundle = remote.data?.exitBundle || remote.data;
        const remoteVerification = verifyPortableExitBundle(remoteBundle);
        if (!remoteVerification.valid) {
          throw new Error(`Remote exit snapshot failed cryptographic verification: ${remoteVerification.reason}`);
        }
        return {
          ...remote,
          verification: remoteVerification,
          exitBundle: remoteBundle,
        };
      } catch (err) {
        if (err.status) throw err;
        throw new Error(`Failed to export snapshot from ${url}: ${err.message}`);
      }
    },

    async env({
      manifest,
      projectSlug,
      framework = "vite",
      rpcUrl,
      edgeUrl,
      branch,
      dryRun = false,
    } = {}) {
      const m = buildCloudManifest({
        ...(manifest || {}),
        ...(projectSlug ? { projectSlug } : {}),
      });
      const localEnv = buildFrontendEnvMap(m, { framework, rpcUrl, edgeUrl, branch });
      const dotenv = formatDotenv(localEnv);
      const query = new URLSearchParams({ framework: String(framework || "vite") });
      if (branch) query.set("branch", String(branch));
      const path = `/v1/deployments/${encodeURIComponent(m.projectSlug)}/env?${query.toString()}`;
      if (dryRun) {
        return {
          ok: true,
          dryRun: true,
          version: CLOUD_MANIFEST_VERSION,
          projectSlug: m.projectSlug,
          framework: String(framework || "vite"),
          env: localEnv,
          dotenv,
          request: { method: "GET", url: `${baseUrl}${path}`, headers: redactedHeaders() },
        };
      }
      return dispatch("GET", path, undefined, { projectSlug: m.projectSlug, framework });
    },

    async createPreviewBranch({
      manifest,
      projectSlug,
      branchName,
      prNumber = null,
      custodyMode,
      intentHash,
      dryRun = false,
    } = {}) {
      const m = buildCloudManifest({
        ...(manifest || {}),
        ...(projectSlug ? { projectSlug } : {}),
        ...(custodyMode ? { custodyMode } : {}),
      });
      const cleanBranch = normalizeSlug(branchName || (prNumber ? `pr-${prNumber}` : "preview-1"));
      const chosenCustody = custodyMode || m.custodyMode;
      const intentPreview = buildCloudIntentPreview({
        action: "createPreviewBranch",
        manifest: m,
        custodyMode: chosenCustody,
        params: {
          branch_name: cleanBranch,
          pr_number: prNumber !== null && prNumber !== undefined ? String(prNumber) : "none",
        },
      });
      const body = {
        version: CLOUD_MANIFEST_VERSION,
        projectSlug: m.projectSlug,
        branchName: cleanBranch,
        prNumber: prNumber !== null && prNumber !== undefined ? Number(prNumber) : null,
        intentHash: intentHash || intentPreview.intentHash,
      };
      const path = `/v1/deployments/${encodeURIComponent(m.projectSlug)}/branches`;
      if (dryRun) {
        return {
          ok: true,
          dryRun: true,
          version: CLOUD_MANIFEST_VERSION,
          projectSlug: m.projectSlug,
          branchName: cleanBranch,
          request: { method: "POST", url: `${baseUrl}${path}`, headers: redactedHeaders(), body },
          intentPreview,
        };
      }
      assertMatchingCloudIntentHash(intentPreview, intentHash);
      return dispatch("POST", path, body, { intentPreview, branchName: cleanBranch });
    },
  };
}

const FRAMEWORK_ENV_PREFIXES = Object.freeze({
  vite: "VITE_",
  nextjs: "NEXT_PUBLIC_",
  expo: "EXPO_PUBLIC_",
  raw: "",
});

/**
 * Generates framework-scoped public frontend environment variables for Vite, Next.js,
 * Expo/React Native, or raw usage so frontend developers can connect directly to
 * `muanode` + `mua-edge` with zero manual URL plumbing.
 */
export function buildFrontendEnvMap(
  manifest,
  { framework = "vite", rpcUrl, edgeUrl, branch } = {},
) {
  const m = buildCloudManifest(manifest || {});
  const fw = String(framework || "vite").trim().toLowerCase();
  if (!(fw in FRAMEWORK_ENV_PREFIXES)) {
    throw new Error(
      `Unsupported framework '${framework}' (expected vite, nextjs, expo, or raw).`,
    );
  }
  const prefix = FRAMEWORK_ENV_PREFIXES[fw];
  const resolvedRpc = String(rpcUrl || m.origins.rpcEndpoint).replace(/\/$/, "");
  const resolvedEdge = String(edgeUrl || m.origins.edgeEndpoint).replace(/\/$/, "");
  const appSalt = sha256Hex(`muabase.app_salt.v1:${m.projectSlug}:${m.origins.rootDomain}`, false);

  const env = {
    [`${prefix}MUABASE_RPC_URL`]: resolvedRpc,
    [`${prefix}MUABASE_EDGE_URL`]: resolvedEdge,
    [`${prefix}MUABASE_PROJECT_SLUG`]: m.projectSlug,
    [`${prefix}MUABASE_CUSTODY_MODE`]: m.custodyMode,
    [`${prefix}MUABASE_SPONSOR_ACCOUNT`]: m.sponsorPolicy.sponsorAccount,
    [`${prefix}MUABASE_APP_SALT`]: appSalt,
  };
  if (branch) {
    env[`${prefix}MUABASE_BRANCH`] = String(branch).trim();
  }
  return env;
}

export function formatDotenv(envMap = {}) {
  return (
    Object.entries(envMap)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${k}=${String(v)}`)
      .join("\n") + "\n"
  );
}

