// Pure TypeScript / WebCrypto module (zero external imports) so it runs identically
// in Vite browser builds and directly in Node 22+ tests.

export const CLOUD_MANIFEST_VERSION = "muabase.cloud.v1" as const;
export const CLOUD_EXIT_SNAPSHOT_VERSION = "muabase.exit_snapshot.v1" as const;
export const INTENT_SPEC_VERSION = "muabase.intent.v1" as const;
export const PROOF_VERSION = "veritrie.state_proof.v1" as const;
export const DIFF_PROOF_VERSION = "veritrie.diff_proof.v1" as const;
export const CHECKPOINT_ANCHOR_VERSION = "muabase.checkpoint_anchor.v1" as const;
export const MANAGED_CLOUD_OPERATOR_ID = "muabase-cloud" as const;

export type StudioEnvironmentProfileId =
    | "dev"
    | "cloud-anchored"
    | "hybrid-federated"
    | "sandbox";

export type CloudTrustMode = "anchored" | "witnessed" | "federated";
export type CloudHostingTopology = "managed" | "hybrid";
export type CloudTopologyMode = CloudHostingTopology;
export type CloudRegionId =
    | "us-east"
    | "eu-central"
    | "me-south"
    | "ap-southeast";
export type CloudAnchorTarget =
    | "bitcoin_op_return"
    | "evm_l2_calldata"
    | "transparency_log";
export type CloudCustodyMode =
    | "SELF_CUSTODY"
    | "SHURA_CO_CUSTODY"
    | "WADIAH_TRUST";
export type CloudReversibilityKind =
    | "REVERSIBLE"
    | "TIMELOCKED_MIGRATION"
    | "IRREVERSIBLE_CORPUS_LOCK"
    | "DISPUTE_FREEZABLE";

export interface StudioEnvironmentProfile {
    id: StudioEnvironmentProfileId;
    label: string;
    shortLabel: string;
    executionMode: "dev" | "anchored" | "witnessed" | "federated";
    hosting: "self-hosted" | "managed" | "hybrid";
    defaultEndpoint: string;
    defaultCloudApiEndpoint: string;
    description: string;
}

export const STUDIO_ENVIRONMENT_PROFILES: readonly StudioEnvironmentProfile[] = [
    {
        id: "dev",
        label: "Local muanode (dev)",
        shortLabel: "Local (dev)",
        executionMode: "dev",
        hosting: "self-hosted",
        defaultEndpoint: "http://localhost:8080",
        defaultCloudApiEndpoint: "https://api.cloud.muabase.dev",
        description: "Local dev sandbox DWAL runtime (http://localhost:8080)",
    },
    {
        id: "cloud-anchored",
        label: "Managed Cloud (anchored)",
        shortLabel: "Cloud (anchored)",
        executionMode: "anchored",
        hosting: "managed",
        defaultEndpoint: "https://app.muabase.cloud",
        defaultCloudApiEndpoint: "https://api.cloud.muabase.dev",
        description:
            "Managed --mode anchored with L1/L2 checkpoints, isolated origins & sponsor budget",
    },
    {
        id: "hybrid-federated",
        label: "Hybrid Federated",
        shortLabel: "Hybrid Federated",
        executionMode: "federated",
        hosting: "hybrid",
        defaultEndpoint: "https://fed.muabase.cloud",
        defaultCloudApiEndpoint: "https://api.cloud.muabase.dev",
        description:
            "3f + 1 Joint Consensus pairing managed node(s) with independent external peers",
    },
    {
        id: "sandbox",
        label: "Sandbox",
        shortLabel: "Sandbox",
        executionMode: "dev",
        hosting: "self-hosted",
        defaultEndpoint: "sandbox://veritrie-local",
        defaultCloudApiEndpoint: "https://api.cloud.muabase.dev",
        description: "Offline in-browser VeriTrie & invariant simulator",
    },
];

export interface CloudValidatorPeer {
    account: string;
    operatorId: string;
    provider: string;
    endpoint: string;
    role: "managed" | "external";
    jurisdiction?: string;
    region?: string;
    publicKey?: string;
}

export interface CloudManifest {
    version: typeof CLOUD_MANIFEST_VERSION;
    projectSlug: string;
    mode: CloudTrustMode;
    hosting: CloudHostingTopology;
    region: CloudRegionId;
    custodyMode: CloudCustodyMode;
    origins: {
        rootDomain: string;
        rpcEndpoint: string;
        sitesWildcard: string;
        supervisorOrigin: string;
        isolatedWebAuthn: boolean;
    };
    anchoring: {
        enabled: boolean;
        anchorIntervalCommits: number;
        targetChain: CloudAnchorTarget;
        coldSegmentBackup: string;
    };
    sponsorPolicy: {
        sponsorAccount: string;
        maxSponsoredActionsPerDay: number;
        dailyCpuBudgetUs: number;
        allowedServices: string[];
    };
    validators: CloudValidatorPeer[];
}

export interface HybridBftEvaluation {
    valid: boolean;
    validatorCount: number;
    faultToleranceF: number;
    quorumThreshold: number;
    managedCount: number;
    externalCount: number;
    uniqueExternalOperators: number;
    uniqueProviders: number;
    maxOperatorCount: number;
    maxProviderCount: number;
    operatorCounts: Record<string, number>;
    providerCounts: Record<string, number>;
    errors: string[];
}

export interface StudioCloudIntentPreview {
    version: typeof INTENT_SPEC_VERSION;
    service: string;
    action: string;
    custodyMode: CloudCustodyMode;
    reversibility: CloudReversibilityKind;
    params: Record<string, string>;
    flows: Array<{
        from: string;
        to: string;
        amount: number;
        compartment: string;
    }>;
    systemGuarantees: string[];
    userChoices: string[];
    canonicalPayload: string;
    intentHash: string;
    intentHashHex: string;
}

export const CANONICAL_SERVICE_LIST: readonly string[] = [
    "tokens",
    "lease",
    "staged-tx",
    "evals",
    "claims",
    "riskpool",
    "payrails",
    "netting",
    "yields",
    "auth-delg",
    "creds",
    "waqf",
    "escrow",
    "custody",
    "groups",
];

export const VALID_CLOUD_REGIONS: readonly CloudRegionId[] = [
    "us-east",
    "eu-central",
    "me-south",
    "ap-southeast",
];

export const VALID_ANCHOR_TARGETS: readonly CloudAnchorTarget[] = [
    "bitcoin_op_return",
    "evm_l2_calldata",
    "transparency_log",
];

function bytesToHex(bytes: Uint8Array): string {
    return Array.from(bytes)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
}

function hexToBytes(hex: string): Uint8Array {
    const clean = String(hex || "").replace(/^0x/i, "");
    const out = new Uint8Array(clean.length / 2);
    for (let i = 0; i < out.length; i += 1) {
        out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
}

function u16le(n: number): Uint8Array {
    return new Uint8Array([n & 0xff, (n >>> 8) & 0xff]);
}

function u32le(n: number): Uint8Array {
    return new Uint8Array([
        n & 0xff,
        (n >>> 8) & 0xff,
        (n >>> 16) & 0xff,
        (n >>> 24) & 0xff,
    ]);
}

function u32be(n: number): Uint8Array {
    return new Uint8Array([
        (n >>> 24) & 0xff,
        (n >>> 16) & 0xff,
        (n >>> 8) & 0xff,
        n & 0xff,
    ]);
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
    const total = parts.reduce((acc, p) => acc + p.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const p of parts) {
        out.set(p, offset);
        offset += p.length;
    }
    return out;
}

async function sha256Bytes(bytes: Uint8Array): Promise<Uint8Array> {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
    return new Uint8Array(digest);
}

async function sha256HexUtf8(text: string, prefix0x = false): Promise<string> {
    const hex = bytesToHex(await sha256Bytes(new TextEncoder().encode(text)));
    return prefix0x ? `0x${hex}` : hex;
}

// Compact zero-dependency Keccak-256 matching tools/checkpoint-anchor.mjs
const KECCAK_RC: readonly bigint[] = [
    0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
    0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
    0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
    0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
    0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
    0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
const KECCAK_ROT: readonly number[][] = [
    [0, 36, 3, 41, 18],
    [1, 44, 10, 45, 2],
    [62, 6, 43, 15, 61],
    [28, 55, 25, 21, 56],
    [27, 20, 39, 8, 14],
];
const MASK_64 = (1n << 64n) - 1n;

function rotl64(x: bigint, n: number): bigint {
    const shift = BigInt(n);
    return shift === 0n ? x : ((x << shift) | (x >> (64n - shift))) & MASK_64;
}

function keccak256HexUtf8(input: string): string {
    const msg = new TextEncoder().encode(input);
    const rate = 136;
    const state = new Array<bigint>(25).fill(0n);
    const padLen = rate - (msg.length % rate);
    const padded = new Uint8Array(msg.length + padLen);
    padded.set(msg);
    padded[msg.length] |= 0x01;
    padded[padded.length - 1] |= 0x80;

    const b = new Array<bigint>(25).fill(0n);
    const c = new Array<bigint>(5).fill(0n);
    for (let offset = 0; offset < padded.length; offset += rate) {
        for (let i = 0; i < rate / 8; i += 1) {
            let lane = 0n;
            for (let j = 0; j < 8; j += 1) {
                lane |= BigInt(padded[offset + i * 8 + j]) << BigInt(8 * j);
            }
            state[i] ^= lane;
        }
        for (let round = 0; round < 24; round += 1) {
            for (let x = 0; x < 5; x += 1) {
                c[x] =
                    state[x] ^
                    state[x + 5] ^
                    state[x + 10] ^
                    state[x + 15] ^
                    state[x + 20];
            }
            for (let x = 0; x < 5; x += 1) {
                const d = c[(x + 4) % 5] ^ rotl64(c[(x + 1) % 5], 1);
                for (let y = 0; y < 25; y += 5) state[x + y] ^= d;
            }
            for (let x = 0; x < 5; x += 1) {
                for (let y = 0; y < 5; y += 1) {
                    b[y + ((2 * x + 3 * y) % 5) * 5] = rotl64(
                        state[x + y * 5],
                        KECCAK_ROT[x][y],
                    );
                }
            }
            for (let y = 0; y < 25; y += 5) {
                for (let x = 0; x < 5; x += 1) {
                    state[x + y] =
                        b[x + y] ^
                        ((~b[((x + 1) % 5) + y] & MASK_64) &
                            b[((x + 2) % 5) + y]);
                }
            }
            state[0] ^= KECCAK_RC[round];
        }
    }

    const out = new Uint8Array(32);
    for (let i = 0; i < 4; i += 1) {
        const lane = state[i];
        for (let j = 0; j < 8; j += 1) {
            out[i * 8 + j] = Number((lane >> BigInt(8 * j)) & 0xffn);
        }
    }
    return bytesToHex(out);
}

function compareUtf8Bytes(a: string, b: string): number {
    const enc = new TextEncoder();
    const ba = enc.encode(a);
    const bb = enc.encode(b);
    const len = Math.min(ba.length, bb.length);
    for (let i = 0; i < len; i += 1) {
        if (ba[i] !== bb[i]) return ba[i] - bb[i];
    }
    return ba.length - bb.length;
}

export function normalizeCloudSlug(raw = "my-muabase-app"): string {
    const clean = String(raw || "my-muabase-app")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-")
        .replace(/^-+|-+$/g, "");
    return clean || "my-muabase-app";
}

export function createDefaultStudioHybridValidators(
    projectSlug = "my-muabase-app",
    region: CloudRegionId = "us-east",
): CloudValidatorPeer[] {
    const slug = normalizeCloudSlug(projectSlug);
    return [
        {
            account: `${slug}-cloud-1`,
            operatorId: MANAGED_CLOUD_OPERATOR_ID,
            provider: "muabase-cloud",
            endpoint: `https://val-1.${slug}.muabase.cloud`,
            role: "managed",
            region,
        },
        {
            account: `${slug}-peer-coop`,
            operatorId: "coop-validator-eu",
            provider: "hetzner",
            endpoint: "https://val.coop-eu.example.org",
            role: "external",
            jurisdiction: "DE",
        },
        {
            account: `${slug}-peer-custodian`,
            operatorId: "amin-custodian-me",
            provider: "ovh",
            endpoint: "https://val.amin-me.example.org",
            role: "external",
            jurisdiction: "AE",
        },
        {
            account: `${slug}-peer-guardian`,
            operatorId: "community-guardian-us",
            provider: "gcp",
            endpoint: "https://val.guardian-us.example.org",
            role: "external",
            jurisdiction: "US",
        },
    ];
}

export function createDefaultCloudManifest(
    options: {
        projectSlug?: string;
        mode?: CloudTrustMode;
        hosting?: CloudHostingTopology;
        region?: CloudRegionId;
        custodyMode?: CloudCustodyMode;
        targetChain?: CloudAnchorTarget;
        anchorIntervalCommits?: number;
        validators?: CloudValidatorPeer[];
    } = {},
): CloudManifest {
    const projectSlug = normalizeCloudSlug(options.projectSlug || "amanah-app");
    const mode: CloudTrustMode = options.mode || "anchored";
    const hosting: CloudHostingTopology =
        options.hosting || (mode === "anchored" ? "managed" : "hybrid");
    const region: CloudRegionId = options.region || "us-east";
    const custodyMode: CloudCustodyMode =
        options.custodyMode || "SHURA_CO_CUSTODY";
    const rootDomain = `${projectSlug}.muabase.cloud`;
    const targetChain: CloudAnchorTarget =
        options.targetChain || "bitcoin_op_return";
    const anchorIntervalCommits = Math.max(
        1,
        Math.trunc(Number(options.anchorIntervalCommits ?? 64)),
    );

    return {
        version: CLOUD_MANIFEST_VERSION,
        projectSlug,
        mode,
        hosting,
        region,
        custodyMode,
        origins: {
            rootDomain,
            rpcEndpoint: `https://${rootDomain}`,
            sitesWildcard: `*.${rootDomain}`,
            supervisorOrigin: `https://supervisor.${rootDomain}`,
            isolatedWebAuthn: true,
        },
        anchoring: {
            enabled: true,
            anchorIntervalCommits,
            targetChain,
            coldSegmentBackup: "segments.cold",
        },
        sponsorPolicy: {
            sponsorAccount: "cloud-sponsor",
            maxSponsoredActionsPerDay: 1000,
            dailyCpuBudgetUs: 5_000_000,
            allowedServices: ["auth-delg", "creds", "staged-tx", "lease", "payrails"],
        },
        validators:
            options.validators ??
            createDefaultStudioHybridValidators(projectSlug, region),
    };
}

/**
 * Mirrors tools/lib/cloud.mjs::evaluateHybridBftTopology 1:1.
 */
export function evaluateStudioHybridBftTopology(
    validators: CloudValidatorPeer[] = [],
): HybridBftEvaluation {
    const errors: string[] = [];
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
    const faultToleranceF =
        validatorCount >= 4 ? Math.floor((validatorCount - 1) / 3) : 0;
    const quorumThreshold =
        validatorCount > 0 ? Math.floor((2 * validatorCount) / 3) + 1 : 3;

    if (validatorCount < 4) {
        errors.push(
            `Hybrid BFT requires at least 4 validators (3f + 1, f >= 1), got ${validatorCount}.`,
        );
    }

    const accounts = new Set<string>();
    const endpoints = new Set<string>();
    const publicKeys = new Set<string>();
    const externalOperatorIds = new Set<string>();
    const operatorCounts: Record<string, number> = {};
    const providerCounts: Record<string, number> = {};
    let managedCount = 0;
    let externalCount = 0;

    for (let i = 0; i < validators.length; i += 1) {
        const v = validators[i];
        const account = String(v?.account ?? "").trim();
        const operatorId = String(v?.operatorId ?? "").trim();
        const provider = String(v?.provider ?? "").trim();
        const endpoint = String(v?.endpoint ?? "").trim();
        const role = String(v?.role ?? "").trim();
        const publicKey =
            v?.publicKey !== undefined && v?.publicKey !== null
                ? String(v.publicKey).trim()
                : "";

        if (!account) errors.push(`Validator[${i}] missing non-empty account.`);
        if (!operatorId) {
            errors.push(`Validator[${i}] missing non-empty operatorId.`);
        }
        if (!provider) {
            errors.push(`Validator[${i}] missing non-empty provider.`);
        }
        if (!endpoint) {
            errors.push(`Validator[${i}] missing non-empty endpoint.`);
        }
        if (role !== "managed" && role !== "external") {
            errors.push(
                `Validator[${i}] (${account || i}) role must be 'managed' or 'external', got '${role}'.`,
            );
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

    const maxOperatorEntry = Object.entries(operatorCounts).sort(
        (a, b) => b[1] - a[1],
    )[0];
    const maxProviderEntry = Object.entries(providerCounts).sort(
        (a, b) => b[1] - a[1],
    )[0];
    const maxOperatorCount = maxOperatorEntry ? maxOperatorEntry[1] : 0;
    const maxProviderCount = maxProviderEntry ? maxProviderEntry[1] : 0;

    if (managedCount < 1) {
        errors.push(
            "Hybrid BFT requires at least 1 managed cloud validator paired with external peers.",
        );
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

export async function buildStudioCloudIntentPreview(input: {
    action: string;
    manifest: CloudManifest;
    custodyMode?: CloudCustodyMode;
    params?: Record<string, string | number | boolean | undefined | null>;
    userChoices?: string[];
}): Promise<StudioCloudIntentPreview> {
    const m = input.manifest;
    const chosenCustody: CloudCustodyMode =
        input.custodyMode || m.custodyMode || "SHURA_CO_CUSTODY";
    const reversibility: CloudReversibilityKind =
        input.action === "configureHybridPeers" ||
        (input.action === "provisionInstance" && m.mode === "federated")
            ? "TIMELOCKED_MIGRATION"
            : "REVERSIBLE";

    const rawParams: Record<string, string> = {
        anchor_interval: String(m.anchoring.anchorIntervalCommits),
        hosting: m.hosting,
        mode: m.mode,
        project_slug: m.projectSlug,
        region: m.region,
        target_chain: m.anchoring.targetChain,
    };
    for (const [k, v] of Object.entries(input.params ?? {})) {
        if (v === undefined || v === null) continue;
        rawParams[k.trim()] =
            typeof v === "object" ? JSON.stringify(v) : String(v).trim();
    }

    const sortedEntries = Object.entries(rawParams).sort((a, b) =>
        compareUtf8Bytes(a[0], b[0]),
    );
    const sortedParams: Record<string, string> = Object.fromEntries(sortedEntries);

    const enc = new TextEncoder();
    const vpStr = (s: string): Uint8Array => {
        const b = enc.encode(s);
        return concatBytes([u32le(b.length), b]);
    };
    const custodyTag =
        chosenCustody === "SELF_CUSTODY" ? 0 : chosenCustody === "SHURA_CO_CUSTODY" ? 1 : 2;
    const revTag =
        reversibility === "REVERSIBLE"
            ? 0
            : reversibility === "TIMELOCKED_MIGRATION"
              ? 1
              : reversibility === "IRREVERSIBLE_CORPUS_LOCK"
                ? 2
                : 3;
    const vpParts: Uint8Array[] = [
        vpStr(INTENT_SPEC_VERSION),
        vpStr(CLOUD_MANIFEST_VERSION),
        vpStr(input.action.trim()),
        new Uint8Array([0, custodyTag, revTag]),
        u32le(sortedEntries.length),
    ];
    for (const [k, v] of sortedEntries) {
        vpParts.push(vpStr(k), vpStr(v));
    }
    vpParts.push(u32le(0)); // flows: []
    const canonicalPayloadBytes = concatBytes(vpParts);
    const canonicalPayload = bytesToHex(canonicalPayloadBytes);
    const intentHashHex = bytesToHex(await sha256Bytes(canonicalPayloadBytes));

    const systemGuarantees = [
        "Zero protocol-author keys exist in software, cloud control-plane, or on-chain state.",
        "1-command portable VeriTrie snapshot + veritrie.state_proof.v1 exit to self-hosted psinode stays open.",
        `Isolated sites (${m.origins.sitesWildcard}) and WebAuthn origin (${m.origins.supervisorOrigin}) prevent key leakage.`,
    ];
    if (m.mode === "federated" || input.action === "configureHybridPeers") {
        systemGuarantees.push(
            "Anti-theater 3f + 1 federated invariant blocks single-vendor quorum concentration (managed nodes < 2f + 1).",
        );
    }
    if (input.action === "configureSponsorQuota") {
        systemGuarantees.push(
            "Gasless sponsor limits compile deterministically to creds::configureSponsorPolicy (zero volatile gas token).",
        );
    }

    const defaultChoices = [
        `Trust mode: ${m.mode} (${m.hosting}) in region '${m.region}'`,
        `Custody posture: ${chosenCustody} (user exit preserved)`,
        `External anchor target: ${m.anchoring.targetChain} every ${m.anchoring.anchorIntervalCommits} commits`,
    ];
    if (m.mode === "federated") {
        defaultChoices.push(
            `Hybrid federated validator peers: ${m.validators.length} nodes`,
        );
    }

    return {
        version: INTENT_SPEC_VERSION,
        service: CLOUD_MANIFEST_VERSION,
        action: input.action.trim(),
        custodyMode: chosenCustody,
        reversibility,
        params: sortedParams,
        flows: [],
        systemGuarantees,
        userChoices:
            input.userChoices && input.userChoices.length > 0
                ? input.userChoices
                : defaultChoices,
        canonicalPayload,
        intentHash: `0x${intentHashHex}`,
        intentHashHex,
    };
}

export async function buildStudioPortableExitBundle(
    manifest: CloudManifest,
    blockNum = 128,
): Promise<Record<string, any>> {
    const cleanBlock = Math.max(1, Math.trunc(Number(blockNum)));
    const keyUtf8 = `cloud/exit/${manifest.projectSlug}`;
    const valuePayload = {
        projectSlug: manifest.projectSlug,
        mode: manifest.mode,
        hosting: manifest.hosting,
        custodyMode: manifest.custodyMode,
        rootDomain: manifest.origins.rootDomain,
        blockNum: cleanBlock,
    };
    const enc = new TextEncoder();
    const keyBytes = enc.encode(keyUtf8);
    const valueBytes = enc.encode(JSON.stringify(valuePayload));

    const entryHash = await sha256Bytes(
        concatBytes([
            new Uint8Array([0x01]),
            u32le(keyBytes.length),
            keyBytes,
            new Uint8Array([0x00]),
            u32le(valueBytes.length),
            valueBytes,
        ]),
    );
    const stateRootBuf = await sha256Bytes(
        concatBytes([
            new Uint8Array([0x03]),
            u16le(keyBytes.length),
            keyBytes,
            entryHash,
        ]),
    );
    const stateRoot = bytesToHex(stateRootBuf);
    const blockId = bytesToHex(
        await sha256Bytes(concatBytes([stateRootBuf, keyBytes])),
    );
    const keyHex = bytesToHex(keyBytes);
    const valueHex = bytesToHex(valueBytes);
    const producer =
        manifest.topology === "hybrid-bft"
            ? manifest.validators[0]?.account || `${manifest.projectSlug}-cloud-1`
            : `${manifest.projectSlug}-anchor-1`;

    const stateProof = {
        version: PROOF_VERSION,
        db: "service",
        keyHex,
        valueTag: 0,
        valueHex,
        anchor: {
            blockNum: cleanBlock,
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
            blockNum: cleanBlock,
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

    const opReturnPayload = concatBytes([
        enc.encode("MUA1"),
        u32be(cleanBlock),
        stateRootBuf,
        hexToBytes(blockId.slice(0, 32)),
    ]);
    const bitcoinOpReturnHex = bytesToHex(opReturnPayload);
    const anchorDigest = bytesToHex(
        await sha256Bytes(
            concatBytes([enc.encode("muabase.checkpoint.v1:"), opReturnPayload]),
        ),
    );
    const selector = keccak256HexUtf8(
        "anchorCheckpoint(uint64,bytes32,bytes32)",
    ).slice(0, 8);
    const evmHeightWord = BigInt(cleanBlock).toString(16).padStart(64, "0");
    const evmCalldata = `0x${selector}${evmHeightWord}${stateRoot}${blockId}`;

    const checkpoint = {
        version: CHECKPOINT_ANCHOR_VERSION,
        chainId: blockId,
        blockNum: cleanBlock,
        blockId,
        producer,
        stateRoot,
        headerSignature: "",
        targetChain: manifest.anchoring.targetChain,
        bitcoinOpReturnHex,
        bitcoinOpReturnBytes: opReturnPayload.length,
        evmCalldata,
        anchorDigest,
        recordExternalAnchorAction: [
            {
                sender: "producers+3",
                service: "producers",
                method: "recordExternalAnchor",
                data: {
                    chain_type: manifest.anchoring.targetChain,
                    block_height: cleanBlock,
                    tx_hash: anchorDigest,
                    state_root: stateRoot,
                },
            },
        ],
    };

    const coldSegments = [
        {
            segmentId: "segments.cold.0001",
            keyRange: "[0x00, 0xff)",
            stateRoot,
            sha256: await sha256HexUtf8(
                `cold:${manifest.projectSlug}:${cleanBlock}:${stateRoot}`,
                false,
            ),
        },
    ];

    const snapshotDigest = await sha256HexUtf8(
        JSON.stringify({
            projectSlug: manifest.projectSlug,
            blockNum: cleanBlock,
            stateRoot,
            segments: coldSegments,
        }),
        false,
    );

    const unilateralExitAction =
        manifest.custodyMode === "SELF_CUSTODY"
            ? {
                  custodyMode: "SELF_CUSTODY",
                  note: "Keys remain 100% client-held; point @muabase/headless-sdk endpoint to your self-hosted psinode URL.",
              }
            : {
                  custodyMode: manifest.custodyMode,
                  service: "custody",
                  method: "proposeRecovery",
                  reason: "UNILATERAL_USER_EXIT",
                  note: "User + Guardian Circle unlock funds after timelock without managed cloud operator permission.",
              };

    return {
        version: CLOUD_EXIT_SNAPSHOT_VERSION,
        exportedAt: new Date().toISOString(),
        projectSlug: manifest.projectSlug,
        blockNum: cleanBlock,
        stateRoot,
        snapshotDigest,
        manifest,
        coldSegments,
        stateProof,
        diffProof,
        checkpoint,
        unilateralExitAction,
        selfHostRestore: {
            snapshotFile: `${manifest.projectSlug}-block-${cleanBlock}.veritrie.snapshot`,
            commands: [
                `node tools/verify-merkle-proof.mjs ./exit-state-proof.json --expected-root ${stateRoot}`,
                `psibase-load-snapshot ./${manifest.projectSlug}-block-${cleanBlock}.veritrie.snapshot --verify-state-root ${stateRoot}`,
                `psinode ./data --mode anchored --anchor-interval ${manifest.anchoring.anchorIntervalCommits} --listen 127.0.0.1:8080`,
            ],
        },
    };
}

export async function verifyStudioAnchorBundle(bundle: Record<string, any>): Promise<{
    valid: boolean;
    stateRoot: string;
    blockNum: number;
    anchorDigest: string;
    reason?: string;
}> {
    try {
        const sp = bundle.stateProof;
        const cp = bundle.checkpoint;
        if (!sp || !cp || sp.version !== PROOF_VERSION) {
            return {
                valid: false,
                stateRoot: "",
                blockNum: 0,
                anchorDigest: "",
                reason: "Missing veritrie.state_proof.v1 or checkpoint payload.",
            };
        }
        const keyBytes = hexToBytes(sp.proof?.targetKeyHex || sp.keyHex);
        const valueBytes = hexToBytes(sp.valueHex || "");
        const entryHash = await sha256Bytes(
            concatBytes([
                new Uint8Array([0x01]),
                u32le(keyBytes.length),
                keyBytes,
                new Uint8Array([sp.valueTag ?? 0]),
                u32le(valueBytes.length),
                valueBytes,
            ]),
        );
        const computedRoot = bytesToHex(
            await sha256Bytes(
                concatBytes([
                    new Uint8Array([0x03]),
                    u16le(keyBytes.length),
                    keyBytes,
                    entryHash,
                ]),
            ),
        );
        const expectedRoot = String(sp.anchor?.stateRoot || "").toLowerCase();
        if (
            computedRoot !== expectedRoot ||
            String(cp.stateRoot || "").toLowerCase() !== expectedRoot
        ) {
            return {
                valid: false,
                stateRoot: expectedRoot,
                blockNum: Number(sp.anchor?.blockNum || 0),
                anchorDigest: String(cp.anchorDigest || ""),
                reason: "VeriTrie stateRoot mismatch against anchored checkpoint.",
            };
        }
        return {
            valid: true,
            stateRoot: computedRoot,
            blockNum: Number(sp.anchor?.blockNum || 0),
            anchorDigest: String(cp.anchorDigest || ""),
        };
    } catch (err) {
        return {
            valid: false,
            stateRoot: "",
            blockNum: 0,
            anchorDigest: "",
            reason: err instanceof Error ? err.message : String(err),
        };
    }
}

export interface AgentParityCommandSpec {
    title: string;
    cli: string;
    mcpTool: string;
    mcpArgs: Record<string, any>;
}

export function buildStudioRouteParitySpec(input: {
    pathname: string;
    endpoint: string;
    transport: string;
    account: string;
    locale: string;
    manifest: CloudManifest;
}): AgentParityCommandSpec {
    const ep = input.endpoint.startsWith("sandbox://")
        ? "http://localhost:8080"
        : input.endpoint;
    const baseFlags = `--endpoint ${ep} --transport ${input.transport} --account ${input.account} --locale ${input.locale}`;

    if (input.pathname === "/cloud") {
        return {
            title: "Managed Cloud Provision & Exit Parity",
            cli: `node tools/muabase-cli/bin/muabase.mjs cloud provision --name ${input.manifest.projectSlug} --mode ${input.manifest.mode} --hosting ${input.manifest.hosting} --region ${input.manifest.region} --custody-mode ${input.manifest.custodyMode} --anchor-target ${input.manifest.anchoring.targetChain} --dry-run --json`,
            mcpTool: "muabase_cloud_manage",
            mcpArgs: {
                action: "provision",
                projectSlug: input.manifest.projectSlug,
                mode: input.manifest.mode,
                hosting: input.manifest.hosting,
                region: input.manifest.region,
                custodyMode: input.manifest.custodyMode,
                anchorTarget: input.manifest.anchoring.targetChain,
                dryRun: true,
            },
        };
    }
    if (input.pathname === "/tables") {
        return {
            title: "Live SQL & VeriTrie State Proof Parity",
            cli: `node tools/muabase-cli/bin/muabase.mjs sql custody "SELECT custodian, compartment, assetId, totalLiabilities, status FROM CompartmentTable LIMIT 20" ${baseFlags} --dry-run --json`,
            mcpTool: "muabase_query_sql",
            mcpArgs: {
                service: "custody",
                sql: "SELECT custodian, compartment, assetId, totalLiabilities, status FROM CompartmentTable LIMIT 20",
                endpoint: ep,
                dryRun: true,
            },
        };
    }
    if (input.pathname === "/actions") {
        return {
            title: "IntentPreview + Validated Wasm Action Parity",
            cli: `node tools/muabase-cli/bin/muabase.mjs call tokens configureAssetPool '{"config":{"tokenId":1088,"tangibleRatioBps":10000}}' ${baseFlags} --dry-run --json`,
            mcpTool: "muabase_call_action",
            mcpArgs: {
                service: "tokens",
                action: "configureAssetPool",
                payload: { config: { tokenId: 1088, tangibleRatioBps: 10000 } },
                endpoint: ep,
                dryRun: true,
            },
        };
    }
    if (input.pathname === "/invariants") {
        return {
            title: "Governed Split & Solvency Invariants Parity",
            cli: `node tools/muabase-cli/bin/muabase.mjs split --mode COMMERCIAL_GOVERNED --amount 24000 --saas-bps 300 --risk-pool-bps 400 --json`,
            mcpTool: "muabase_compute_split",
            mcpArgs: {
                mode: "COMMERCIAL_GOVERNED",
                amountMinorUnits: 24000,
                saasFeeBps: 300,
                riskPoolFeeBps: 400,
            },
        };
    }
    if (input.pathname === "/sdk") {
        return {
            title: "Strict ABI Client Generation & Dual-Locale Parity",
            cli: `node tools/muabase-cli/bin/muabase.mjs translate --json`,
            mcpTool: "muabase_translate_term",
            mcpArgs: { locale: input.locale },
        };
    }
    if (input.pathname === "/agents") {
        return {
            title: "Multi-Agent MCP & Skills Setup Parity",
            cli: `node tools/muabase-cli/bin/muabase.mjs setup --target all ${baseFlags} --dry-run`,
            mcpTool: "muabase_health",
            mcpArgs: { endpoint: ep },
        };
    }
    return {
        title: "Workspace Diagnostics & Canonical Catalog Parity",
        cli: `node tools/muabase-cli/bin/muabase.mjs doctor ${baseFlags} --json`,
        mcpTool: "muabase_list_services",
        mcpArgs: {},
    };
}

export function buildCloudPanelParitySpecs(
    manifest: CloudManifest,
    cloudApiEndpoint: string,
): Record<
    "provision" | "peers" | "anchor" | "sponsor" | "exit",
    AgentParityCommandSpec
> {
    const cloudFlag = `--cloud-endpoint ${cloudApiEndpoint}`;
    return {
        provision: {
            title: "Provision Instance (muabase.cloud.v1)",
            cli: `node tools/muabase-cli/bin/muabase.mjs cloud provision --name ${manifest.projectSlug} --mode ${manifest.mode} --hosting ${manifest.hosting} --region ${manifest.region} --custody-mode ${manifest.custodyMode} --anchor-target ${manifest.anchoring.targetChain} --anchor-interval ${manifest.anchoring.anchorIntervalCommits} ${cloudFlag} --dry-run --json`,
            mcpTool: "muabase_cloud_manage",
            mcpArgs: {
                action: "provision",
                projectSlug: manifest.projectSlug,
                mode: manifest.mode,
                hosting: manifest.hosting,
                region: manifest.region,
                custodyMode: manifest.custodyMode,
                anchorTarget: manifest.anchoring.targetChain,
                anchorIntervalCommits: manifest.anchoring.anchorIntervalCommits,
                cloudEndpoint: cloudApiEndpoint,
                dryRun: true,
            },
        },
        peers: {
            title: "Validate & Configure Hybrid 3f + 1 BFT Peers",
            cli: `node tools/muabase-cli/bin/muabase.mjs cloud peers --name ${manifest.projectSlug} --mode configure --custody-mode ${manifest.custodyMode} ${cloudFlag} --dry-run --json`,
            mcpTool: "muabase_cloud_manage",
            mcpArgs: {
                action: "peers",
                projectSlug: manifest.projectSlug,
                peersMode: "configure",
                validators: manifest.validators,
                custodyMode: manifest.custodyMode,
                cloudEndpoint: cloudApiEndpoint,
                dryRun: true,
            },
        },
        anchor: {
            title: "Verify L1/L2 Checkpoint Anchor (veritrie.state_proof.v1)",
            cli: `node tools/muabase-cli/bin/muabase.mjs cloud verify-anchor --anchor-target ${manifest.anchoring.targetChain} --dry-run --json`,
            mcpTool: "muabase_cloud_verify_anchor",
            mcpArgs: {
                targetChain: manifest.anchoring.targetChain,
                dryRun: true,
            },
        },
        sponsor: {
            title: "Configure Gasless Sponsor Policy (creds::configureSponsorPolicy)",
            cli: `node tools/muabase-cli/bin/muabase.mjs call creds configureSponsorPolicy '${JSON.stringify({ sponsorAccount: manifest.sponsorPolicy.sponsorAccount, maxActionsPerDay: manifest.sponsorPolicy.maxSponsoredActionsPerDay, dailyCpuBudgetUs: manifest.sponsorPolicy.dailyCpuBudgetUs, allowedServices: manifest.sponsorPolicy.allowedServices })}' --dry-run --json`,
            mcpTool: "muabase_cloud_manage",
            mcpArgs: {
                action: "configure_sponsor",
                projectSlug: manifest.projectSlug,
                sponsorPolicy: manifest.sponsorPolicy,
                custodyMode: manifest.custodyMode,
                cloudEndpoint: cloudApiEndpoint,
                dryRun: true,
            },
        },
        exit: {
            title: "Export Cryptographic VeriTrie Snapshot to Self-Host",
            cli: `node tools/muabase-cli/bin/muabase.mjs cloud export-snapshot --name ${manifest.projectSlug} --custody-mode ${manifest.custodyMode} --out ./muabase-exit-snapshot.json ${cloudFlag} --dry-run --json`,
            mcpTool: "muabase_cloud_manage",
            mcpArgs: {
                action: "export_snapshot",
                projectSlug: manifest.projectSlug,
                custodyMode: manifest.custodyMode,
                cloudEndpoint: cloudApiEndpoint,
                dryRun: true,
            },
        },
    };
}
