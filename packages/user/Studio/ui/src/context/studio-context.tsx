import React, {
    createContext,
    useContext,
    useMemo,
    useState,
    useCallback,
    useEffect,
} from "react";
import {
    computeCommercialSplitCents,
    computeSha256Hex,
    createMuabaseClient,
    MUABASE_SERVICES,
    MuabaseClient,
} from "@muabase/headless-sdk";
import type {
    MuabaseTransportMode,
    TerminologyLocale,
} from "@muabase/headless-sdk/types";

import {
    INITIAL_TABLE_ROWS,
    STUDIO_ACCOUNTS,
    STUDIO_TABLES,
    StudioAccountProfile,
    formatTerm,
} from "../lib/studio-data";
import { validateStudioActionInvariants } from "../lib/studio-invariants";
import {
    buildStudioPortableExitBundle,
    createDefaultCloudManifest,
    evaluateStudioHybridBftTopology,
    STUDIO_ENVIRONMENT_PROFILES,
    verifyStudioAnchorBundle,
    type CloudAnchorTarget,
    type CloudManifest,
    type CloudValidatorPeer,
    type StudioCloudIntentPreview,
    type StudioEnvironmentProfileId,
} from "../lib/studio-cloud";

export { computeSha256Hex };

export interface StudioEventLog {
    id: string;
    timestamp: string;
    service: string;
    action: string;
    account: string;
    latencyMs: number;
    status: "success" | "reverted";
    mode: "live" | "sandbox";
    summary: string;
    payload: Record<string, any>;
}

export type StudioConnectionStatus = "checking" | "live" | "sandbox";

export interface StudioCloudAnchorEvent {
    blockNum: number;
    stateRoot: string;
    targetChain: CloudAnchorTarget;
    anchorDigest: string;
    verified: boolean;
    timestamp: string;
}

interface StudioContextValue {
    endpoint: string;
    setEndpoint: (url: string) => void;
    environmentProfile: StudioEnvironmentProfileId;
    selectEnvironmentProfile: (id: StudioEnvironmentProfileId) => void;
    cloudApiEndpoint: string;
    setCloudApiEndpoint: (url: string) => void;
    cloudManifest: CloudManifest;
    cloudProvisioned: boolean;
    cloudAnchorTimeline: StudioCloudAnchorEvent[];
    lastExitBundle: Record<string, any> | null;
    provisionCloudEnvironment: (
        nextManifest: CloudManifest,
        preview: StudioCloudIntentPreview,
    ) => Promise<{ ok: boolean; message: string }>;
    updateCloudValidators: (
        validators: CloudValidatorPeer[],
        preview: StudioCloudIntentPreview,
    ) => Promise<{ ok: boolean; message: string }>;
    updateCloudSponsorPolicy: (
        sponsorPolicy: CloudManifest["sponsorPolicy"],
        preview: StudioCloudIntentPreview,
    ) => Promise<{ ok: boolean; message: string }>;
    verifyCloudCheckpointAnchor: (
        targetChain?: CloudAnchorTarget,
    ) => Promise<{ ok: boolean; valid: boolean; message: string; stateRoot?: string }>;
    exportCloudPortableSnapshot: (
        preview: StudioCloudIntentPreview,
    ) => Promise<{ ok: boolean; bundle: Record<string, any>; message: string }>;
    transport: MuabaseTransportMode;
    setTransport: (mode: MuabaseTransportMode) => void;
    connectionStatus: StudioConnectionStatus;
    latencyMs: number | null;
    checkConnection: () => Promise<void>;
    locale: TerminologyLocale;
    setLocale: (locale: TerminologyLocale) => void;
    toggleLocale: () => void;
    activeAccount: StudioAccountProfile;
    setActiveAccountByName: (name: string) => void;
    client: MuabaseClient;
    tables: Record<string, Record<string, any>[]>;
    events: StudioEventLog[];
    eventStreamPaused: boolean;
    setEventStreamPaused: (paused: boolean) => void;
    clearEvents: () => void;
    term: (canonicalKey: string) => string;
    executeStudioAction: (
        service: string,
        action: string,
        payload: Record<string, any>,
    ) => Promise<{ ok: boolean; message: string; mode: "live" | "sandbox"; result?: any }>;
    executeGraphqlQuery: (
        service: string,
        query: string,
        variables?: Record<string, any>,
    ) => Promise<{
        ok: boolean;
        mode: "live" | "sandbox";
        elapsedMs: number;
        data?: any;
        error?: string;
    }>;
    resetStudioState: () => void;
}

const StudioContext = createContext<StudioContextValue | null>(null);

function makeEventId(): string {
    return `evt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

const INITIAL_EVENTS: StudioEventLog[] = [
    {
        id: "evt-init-3",
        timestamp: "Just now",
        service: "payrails",
        action: "generateSplitIntent",
        account: "asset-owner",
        latencyMs: 0.16,
        status: "success",
        mode: "sandbox",
        summary:
            "0-Key split routed: 93% ($167.40) owner, 4% ($7.20) risk_pool, 3% ($5.40) SaaS",
        payload: {
            leaseId: 101,
            railType: "stripe_connect",
            grossAmountCents: 18000,
        },
    },
    {
        id: "evt-init-2",
        timestamp: "1m ago",
        service: "staged-tx",
        action: "proposeEvidenceAttestation",
        account: "alice",
        latencyMs: 0.19,
        status: "success",
        mode: "sandbox",
        summary:
            "Dual-witness Bayyinah digest proposed (namespace: dining-guild, quorum: 2)",
        payload: {
            namespace: "dining-guild",
            subjectDigest:
                "0x8f2d4a6c1e9b03758f2d4a6c1e9b03758f2d4a6c1e9b03758f2d4a6c1e9b0375",
            witnessQuorum: 2,
        },
    },
    {
        id: "evt-init-1",
        timestamp: "3m ago",
        service: "tokens",
        action: "configureAssetPool",
        account: "custodian",
        latencyMs: 0.21,
        status: "success",
        mode: "sandbox",
        summary:
            "AssetPool #1042 registered with tangibleRatioBps = 10000 (>= 5100 floor)",
        payload: {
            tokenId: 1042,
            tangibleRatioBps: 10000,
            charitySinkAccount: "charity",
        },
    },
];

export const StudioProvider: React.FC<{ children: React.ReactNode }> = ({
    children,
}) => {
    const initialLocalEndpoint =
        typeof window !== "undefined"
            ? window.location.origin
            : "http://localhost:8080";
    const [environmentProfile, setEnvironmentProfile] =
        useState<StudioEnvironmentProfileId>("dev");
    const [profileEndpoints, setProfileEndpoints] = useState<
        Record<StudioEnvironmentProfileId, string>
    >({
        dev: initialLocalEndpoint,
        "cloud-anchored": STUDIO_ENVIRONMENT_PROFILES[1].defaultEndpoint,
        "hybrid-federated": STUDIO_ENVIRONMENT_PROFILES[2].defaultEndpoint,
        sandbox: STUDIO_ENVIRONMENT_PROFILES[3].defaultEndpoint,
    });
    const [cloudApiEndpoint, setCloudApiEndpoint] = useState<string>(
        "https://api.cloud.muabase.dev",
    );
    const [cloudManifest, setCloudManifest] = useState<CloudManifest>(() =>
        createDefaultCloudManifest({
            projectSlug: "amanah-app",
            mode: "anchored",
            hosting: "managed",
            region: "us-east",
            custodyMode: "SHURA_CO_CUSTODY",
        }),
    );
    const [cloudProvisioned, setCloudProvisioned] = useState<boolean>(false);
    const [cloudAnchorTimeline, setCloudAnchorTimeline] = useState<
        StudioCloudAnchorEvent[]
    >([
        {
            blockNum: 128,
            stateRoot:
                "3e8f1a4c9d2b07163e8f1a4c9d2b07163e8f1a4c9d2b07163e8f1a4c9d2b0716",
            targetChain: "bitcoin_op_return",
            anchorDigest:
                "7a1c4b2e8f9035127a1c4b2e8f9035127a1c4b2e8f9035127a1c4b2e8f903512",
            verified: true,
            timestamp: "2m ago",
        },
        {
            blockNum: 64,
            stateRoot:
                "19a2b3c4d5e6f70819a2b3c4d5e6f70819a2b3c4d5e6f70819a2b3c4d5e6f708",
            targetChain: "bitcoin_op_return",
            anchorDigest:
                "4c2d9e1f0a8376544c2d9e1f0a8376544c2d9e1f0a8376544c2d9e1f0a837654",
            verified: true,
            timestamp: "11m ago",
        },
    ]);
    const [lastExitBundle, setLastExitBundle] = useState<Record<
        string,
        any
    > | null>(null);
    const [transport, setTransport] = useState<MuabaseTransportMode>("gateway");
    const [connectionStatus, setConnectionStatus] =
        useState<StudioConnectionStatus>("checking");
    const [latencyMs, setLatencyMs] = useState<number | null>(null);
    const [locale, setLocale] = useState<TerminologyLocale>("institutional");
    const [accountName, setAccountName] = useState<string>("alice");
    const [tables, setTables] =
        useState<Record<string, Record<string, any>[]>>(INITIAL_TABLE_ROWS);
    const [events, setEvents] = useState<StudioEventLog[]>(INITIAL_EVENTS);
    const [eventStreamPaused, setEventStreamPaused] = useState<boolean>(false);

    const endpoint = profileEndpoints[environmentProfile] || initialLocalEndpoint;

    const setEndpoint = useCallback(
        (url: string) => {
            setProfileEndpoints((prev) => ({
                ...prev,
                [environmentProfile]: url,
            }));
        },
        [environmentProfile],
    );

    const selectEnvironmentProfile = useCallback(
        (id: StudioEnvironmentProfileId) => {
            setEnvironmentProfile(id);
            if (id === "cloud-anchored") {
                setCloudManifest((prev) => ({ ...prev, mode: "anchored", hosting: "managed" }));
            } else if (id === "hybrid-federated") {
                setCloudManifest((prev) => ({
                    ...prev,
                    mode: "federated",
                    hosting: "hybrid",
                }));
            }
        },
        [],
    );

    const activeAccount = useMemo(
        () =>
            STUDIO_ACCOUNTS.find((a) => a.account === accountName) ??
            STUDIO_ACCOUNTS[0],
        [accountName],
    );

    const client = useMemo(() => {
        const clientEndpoint = endpoint.startsWith("sandbox://")
            ? "http://localhost:8080"
            : endpoint;
        try {
            return createMuabaseClient({
                endpoint: clientEndpoint,
                locale,
                account: activeAccount.account,
                transport,
            });
        } catch {
            return createMuabaseClient({
                endpoint: "http://localhost:8080",
                locale,
                account: activeAccount.account,
                transport: "gateway",
            });
        }
    }, [endpoint, locale, activeAccount.account, transport]);

    const pushEvent = useCallback(
        (evt: StudioEventLog) => {
            if (!eventStreamPaused) {
                setEvents((prev) => [evt, ...prev].slice(0, 200));
            }
        },
        [eventStreamPaused],
    );

    const checkConnection = useCallback(async () => {
        if (environmentProfile === "sandbox" || endpoint.startsWith("sandbox://")) {
            setConnectionStatus("sandbox");
            setLatencyMs(null);
            return;
        }
        setConnectionStatus("checking");
        const t0 = performance.now();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 2500);
        try {
            const clean = endpoint.replace(/\/$/, "");
            const res = await fetch(`${clean}/common/thisservice`, {
                method: "GET",
                signal: controller.signal,
            });
            const rtt = Number(Math.max(0.1, performance.now() - t0).toFixed(2));
            if (res.ok) {
                setConnectionStatus("live");
                setLatencyMs(rtt);
            } else {
                setConnectionStatus("sandbox");
                setLatencyMs(null);
            }
        } catch {
            setConnectionStatus("sandbox");
            setLatencyMs(null);
        } finally {
            clearTimeout(timer);
        }
    }, [endpoint, environmentProfile]);

    useEffect(() => {
        void checkConnection();
    }, [checkConnection]);

    const toggleLocale = useCallback(() => {
        setLocale((prev) =>
            prev === "institutional" ? "muamalat" : "institutional",
        );
    }, []);

    const term = useCallback(
        (canonicalKey: string) => formatTerm(canonicalKey, locale),
        [locale],
    );

    const clearEvents = useCallback(() => {
        setEvents([]);
    }, []);

    const executeStudioAction = useCallback(
        async (
            service: string,
            action: string,
            payload: Record<string, any>,
        ): Promise<{
            ok: boolean;
            message: string;
            mode: "live" | "sandbox";
            result?: any;
        }> => {
            const t0 = performance.now();

            // Hardcoded commercial invariant validation (delegated to @muabase/headless-sdk guards)
            const violation = validateStudioActionInvariants(service, action, payload);
            if (violation) {
                const revertEvent: StudioEventLog = {
                    id: makeEventId(),
                    timestamp: new Date().toLocaleTimeString(),
                    service,
                    action,
                    account: activeAccount.account,
                    latencyMs: Number(Math.max(0.05, performance.now() - t0).toFixed(2)),
                    status: "reverted",
                    mode: connectionStatus === "live" ? "live" : "sandbox",
                    summary: violation.summary,
                    payload,
                };
                pushEvent(revertEvent);
                return {
                    ok: false,
                    mode: revertEvent.mode,
                    message: violation.message,
                };
            }

            // Try live psinode RPC call first, marking sandbox fallback explicitly when offline
            let mode: "live" | "sandbox" = "live";
            let rpcResult: any = undefined;
            try {
                rpcResult = await client.transact(service, action, payload);
            } catch {
                mode = "sandbox";
            }

            const elapsed = Number(
                Math.max(0.05, performance.now() - t0).toFixed(2),
            );

            let summary = `${mode === "sandbox" ? "[Sandbox] " : ""}Executed ${service}::${action}`;

            setTables((prev) => {
                const next = { ...prev };

                if (service === "tokens" && action === "configureAssetPool") {
                    const cfg = payload.config ?? payload;
                    const newRow = {
                        tokenId: Number(
                            cfg.tokenId || Math.floor(1000 + Math.random() * 8000),
                        ),
                        title: String(
                            cfg.title || `RWA Asset Pool #${cfg.tokenId || 1099}`,
                        ),
                        tangibleRatioBps: Number(cfg.tangibleRatioBps ?? 10000),
                        requiredDomainBadge: String(
                            cfg.requiredDomainBadge || "rwa-appraiser",
                        ),
                        appraiserAccount: String(
                            cfg.appraiserAccount || activeAccount.account,
                        ),
                        priorityWindowSec: Number(cfg.priorityWindowSec ?? 86400),
                        maxHolders: Number(cfg.maxHolders ?? 99),
                        custodianAccount: String(cfg.custodianAccount || "custody"),
                        charitySinkAccount: String(
                            cfg.charitySinkAccount || "charity",
                        ),
                        legalWrapperHash: String(
                            cfg.legalWrapperHash || "0x" + "a1b2c3d4".repeat(8),
                        ),
                    };
                    next.AssetPoolTable = [newRow, ...(prev.AssetPoolTable || [])];
                    summary = `Configured AssetPool #${newRow.tokenId} (${(newRow.tangibleRatioBps / 100).toFixed(1)}% tangible backing)`;
                } else if (service === "lease" && action === "createLease") {
                    const grossVal =
                        typeof payload.grossPayment === "object"
                            ? Number(payload.grossPayment.value ?? 1800000)
                            : Number(payload.grossPayment ?? 1800000);
                    const newLeaseId =
                        Math.max(
                            100,
                            ...(prev.LeaseTable || []).map((r) =>
                                Number(r.leaseId || 100),
                            ),
                        ) + 1;
                    const newRow = {
                        leaseId: newLeaseId,
                        lessor: String(payload.lessor || "asset-owner"),
                        lessee: activeAccount.account,
                        tokenId: Number(payload.tokenId || 1042),
                        durationSec: Number(payload.durationSec || 345600),
                        grossPayment: grossVal,
                        status: "Active",
                        isProgressiveBuyout: Boolean(payload.isProgressiveBuyout),
                        charitySinkAccount: String(
                            payload.charitySinkAccount || "charity",
                        ),
                        preConditionEvidenceHash: String(
                            payload.preConditionEvidenceHash ||
                                "0x" + "c4f1e2d3".repeat(8),
                        ),
                    };
                    next.LeaseTable = [
                        newRow,
                        ...(prev.LeaseTable || []),
                    ];
                    summary = `Created Lease #${newLeaseId} ($${(grossVal / 10000).toFixed(2)}) with 93%/4%/3% split`;
                } else if (
                    service === "lease" &&
                    action === "confirmCleanReturn"
                ) {
                    const targetId = Number(payload.leaseId);
                    next.LeaseTable = (prev.LeaseTable || []).map(
                        (r) =>
                            Number(r.leaseId) === targetId
                                ? { ...r, status: "ReturnedClean" }
                                : r,
                    );
                    summary = `Confirmed clean return for Lease #${targetId} with post-condition digest`;
                } else if (
                    service === "lease" &&
                    action === "processLateReturn"
                ) {
                    const targetId = Number(payload.leaseId);
                    const penaltyVal =
                        typeof payload.charityPenaltyAmount === "object"
                            ? Number(payload.charityPenaltyAmount.value ?? 0)
                            : Number(payload.charityPenaltyAmount ?? 0);
                    next.LeaseTable = (prev.LeaseTable || []).map(
                        (r) =>
                            Number(r.leaseId) === targetId
                                ? { ...r, status: "Completed" }
                                : r,
                    );
                    summary = `Processed late return for Lease #${targetId}: 100% of deterrence ($${(penaltyVal / 10000).toFixed(2)}) routed to ${payload.charitySinkAccount || "charity"}`;
                } else if (service === "custody") {
                    if (action === "deposit") {
                        const custodian = String(payload.custodian || "custody");
                        const comp = String(payload.compartment || "WADIAH_DEPOSIT");
                        const assetId = Number(payload.assetId ?? 1);
                        const amt = Number(payload.amount ?? 0);
                        const existing = prev.CompartmentTable || [];
                        const matchIdx = existing.findIndex(
                            (r) =>
                                r.custodian === custodian &&
                                r.compartment === comp &&
                                Number(r.assetId) === assetId,
                        );
                        if (matchIdx >= 0) {
                            next.CompartmentTable = existing.map((r, i) =>
                                i === matchIdx
                                    ? {
                                          ...r,
                                          totalLiabilities: Number(r.totalLiabilities) + amt,
                                          lastVerifiedReserve: Number(r.lastVerifiedReserve) + amt,
                                      }
                                    : r,
                            );
                        } else {
                            next.CompartmentTable = [
                                {
                                    custodian,
                                    compartment: comp,
                                    assetId,
                                    totalLiabilities: amt,
                                    lastVerifiedReserve: amt,
                                    status: "SOLVENT",
                                    lastProofHash: String(payload.intentHash || "0x" + "1".repeat(64)),
                                },
                                ...existing,
                            ];
                        }
                        summary = `Deposited ${amt} into ${comp} under custodian ${custodian}`;
                    } else if (action === "attestReserve") {
                        const nextId =
                            Math.max(
                                0,
                                ...(prev.ReserveAttestationTable || []).map((r) =>
                                    Number(r.attestationId || 0),
                                ),
                            ) + 1;
                        const custodian = String(payload.custodian || "custody");
                        const comp = String(payload.compartment || "WADIAH_DEPOSIT");
                        const assetId = Number(payload.assetId ?? 1);
                        const reserve = Number(payload.verifiedReserve ?? 0);
                        next.ReserveAttestationTable = [
                            {
                                attestationId: nextId,
                                custodian,
                                compartment: comp,
                                auditor: activeAccount.account,
                                verifiedReserve: reserve,
                                proofHash: String(payload.proofHash || "0x" + "9".repeat(64)),
                            },
                            ...(prev.ReserveAttestationTable || []),
                        ];
                        next.CompartmentTable = (prev.CompartmentTable || []).map((r) =>
                            r.custodian === custodian &&
                            r.compartment === comp &&
                            Number(r.assetId) === assetId
                                ? {
                                      ...r,
                                      lastVerifiedReserve: reserve,
                                      status:
                                          reserve >= Number(r.totalLiabilities)
                                              ? "SOLVENT"
                                              : "FROZEN_SHORTFALL",
                                      lastProofHash: String(payload.proofHash || r.lastProofHash),
                                  }
                                : r,
                        );
                        summary = `CPA Reserve Attestation #${nextId} recorded for ${comp} (${reserve})`;
                    } else if (action === "purifyFloatInterest") {
                        const nextId =
                            Math.max(
                                0,
                                ...(prev.PurificationLedgerTable || []).map((r) =>
                                    Number(r.entryId || 0),
                                ),
                            ) + 1;
                        const amt = Number(payload.amount ?? 0);
                        next.PurificationLedgerTable = [
                            {
                                entryId: nextId,
                                custodian: String(payload.custodian || "custody"),
                                assetId: Number(payload.assetId ?? 1),
                                amount: amt,
                                charitySinkAccount: "charity",
                                statementHash: String(payload.statementHash || "0x" + "4".repeat(64)),
                            },
                            ...(prev.PurificationLedgerTable || []),
                        ];
                        summary = `Tathir Purification #${nextId}: 100% of float (${amt}) routed to 'charity'`;
                    } else if (action === "setCustodyPolicy") {
                        summary = `Custody policy updated to ${payload.mode || "SHURA_CO_CUSTODY"}`;
                    }
                } else if (
                    service === "staged-tx" &&
                    (action === "proposeEvidenceAttestation" ||
                        action === "proposeRemittanceAttestation")
                ) {
                    const nextId =
                        Math.max(
                            500,
                            ...(prev.EvidenceAttestationTable || []).map((r) =>
                                Number(r.attestationId || 500),
                            ),
                        ) + 1;
                    const newRow = {
                        attestationId: nextId,
                        namespace: String(
                            payload.namespace ||
                                (action === "proposeRemittanceAttestation"
                                    ? "humanitarian-corridor"
                                    : "default-app"),
                        ),
                        proposer: String(activeAccount.account),
                        requiredDomain: String(
                            payload.requiredDomain ||
                                (action === "proposeRemittanceAttestation"
                                    ? "humanitarian-verifier"
                                    : "verified-auditor"),
                        ),
                        witnessQuorum: Number(payload.witnessQuorum || 2),
                        subjectDigest: String(
                            payload.subjectDigest ?? payload.recipientCommitmentHash,
                        ),
                        quorumSatisfied: "Pending Witnesses",
                    };
                    next.EvidenceAttestationTable = [
                        newRow,
                        ...(prev.EvidenceAttestationTable || []),
                    ];
                    summary =
                        action === "proposeRemittanceAttestation"
                            ? `Zero-PII Asnaf attestation #${nextId} (${payload.corridorJurisdiction || "TR"} / ${payload.asnafCategory || "FUQARA"})`
                            : `Evidence attestation #${nextId} proposed in namespace '${newRow.namespace}' (quorum >= ${newRow.witnessQuorum})`;
                } else if (
                    service === MUABASE_SERVICES.EVALS &&
                    action === "recordPairwiseVote"
                ) {
                    const winnerDigest = String(
                        payload.winnerDigest ?? payload.winner_digest ?? "",
                    ).toLowerCase();
                    const loserDigest = String(
                        payload.loserDigest ?? payload.loser_digest ?? "",
                    ).toLowerCase();
                    const updated = (prev.CondorcetRankingTable || []).map((r) => {
                        const candidate = String(r.candidateDigest || "").toLowerCase();
                        if (candidate === winnerDigest) {
                            return { ...r, pairwiseWins: Number(r.pairwiseWins) + 1 };
                        }
                        if (candidate === loserDigest) {
                            return {
                                ...r,
                                pairwiseLosses: Number(r.pairwiseLosses) + 1,
                            };
                        }
                        return r;
                    });
                    updated.sort(
                        (a, b) =>
                            Number(b.pairwiseWins) -
                            Number(b.pairwiseLosses) -
                            (Number(a.pairwiseWins) - Number(a.pairwiseLosses)),
                    );
                    next.CondorcetRankingTable = updated.map((r, idx) => ({
                        ...r,
                        schulzeRank: idx + 1,
                    }));
                    summary = `Condorcet pairwise ballot recorded: ${winnerDigest.slice(0, 10)}… > ${loserDigest.slice(0, 10)}…`;
                } else if (
                    service === MUABASE_SERVICES.PAYRAILS &&
                    action === "generateSplitIntent"
                ) {
                    const grossCents = Math.max(
                        0,
                        Math.trunc(Number(payload.grossAmountCents || 18000)),
                    );
                    const split = computeCommercialSplitCents(grossCents);
                    const nextId =
                        Math.max(
                            900,
                            ...(prev.SplitIntentTable || []).map((r) =>
                                Number(r.intentId || 900),
                            ),
                        ) + 1;
                    const newRow = {
                        intentId: nextId,
                        leaseId: Number(payload.leaseId || 101),
                        mode: "COMMERCIAL_93_4_3",
                        railType: String(payload.railType || "stripe_connect"),
                        grossAmountCents: grossCents,
                        owner93Cents: split.ownerAmountCents,
                        riskPool4Cents: split.riskPoolReserveCents,
                        saasOperator3Cents: split.platformFeeCents,
                        lenderAccount: String(
                            payload.lenderAccount || "asset-owner",
                        ),
                    };
                    next.SplitIntentTable = [
                        newRow,
                        ...(prev.SplitIntentTable || []),
                    ];
                    summary = `Non-custodial split #${nextId} (${newRow.railType}): 93% ($${(split.ownerAmountCents / 100).toFixed(2)}) / 4% ($${(split.riskPoolReserveCents / 100).toFixed(2)}) / 3% ($${(split.platformFeeCents / 100).toFixed(2)})`;
                } else if (
                    service === MUABASE_SERVICES.PAYRAILS &&
                    action === "createZakatRemittanceSplit"
                ) {
                    const principal = Math.max(
                        0,
                        Math.trunc(Number(payload.zakatPrincipalAmount || 100000)),
                    );
                    const tip = Math.max(
                        0,
                        Math.trunc(Number(payload.sadaqahTipAmount || 0)),
                    );
                    const nextId =
                        Math.max(
                            900,
                            ...(prev.SplitIntentTable || []).map((r) =>
                                Number(r.intentId || 900),
                            ),
                        ) + 1;
                    const newRow = {
                        intentId: nextId,
                        leaseId: 0,
                        mode: "ZAKAT_TAMLIK_100",
                        railType: String(payload.railType || "evm_safe"),
                        grossAmountCents: principal,
                        owner93Cents: principal,
                        riskPool4Cents: tip,
                        saasOperator3Cents: 0,
                        lenderAccount: `corridor-${String(payload.corridorJurisdiction || "TR").toLowerCase()}`,
                    };
                    next.SplitIntentTable = [
                        newRow,
                        ...(prev.SplitIntentTable || []),
                    ];
                    summary = `ZAKAT_TAMLIK_100 #${nextId}: 100% ($${(principal / 100).toFixed(2)}) beneficiary principal, $0 fee, +$${(tip / 100).toFixed(2)} Sadaqah ops tip`;
                } else if (
                    service === MUABASE_SERVICES.CLAIMS &&
                    action === "submitTriageCase"
                ) {
                    const nextId =
                        Math.max(
                            700,
                            ...(prev.TriageCaseTable || []).map((r) =>
                                Number(r.caseId || 700),
                            ),
                        ) + 1;
                    const capVal =
                        typeof payload.capAmount === "object"
                            ? Number(payload.capAmount.value ?? 500000)
                            : Number(payload.capAmount ?? 500000);
                    const digests = Array.isArray(payload.evidenceDigests)
                        ? payload.evidenceDigests
                        : [];
                    const newRow = {
                        caseId: nextId,
                        namespace: String(payload.namespace || "fashion-guild"),
                        proposer: activeAccount.account,
                        capAmount: capVal,
                        approvedAmount: 0,
                        requiredApprovals: Number(payload.requiredApprovals ?? 2),
                        status: "Pending",
                        primaryEvidenceDigest: String(
                            digests[0] || "0x" + "d5e6f7a8".repeat(8),
                        ),
                    };
                    next.TriageCaseTable = [
                        newRow,
                        ...(prev.TriageCaseTable || []),
                    ];
                    summary = `Submitted Triage Case #${nextId} in '${newRow.namespace}' (cap $${(capVal / 10000).toFixed(2)}, quorum ${newRow.requiredApprovals})`;
                } else if (
                    service === MUABASE_SERVICES.NETTING &&
                    action === "executeBilateralNetting"
                ) {
                    const nextId =
                        Math.max(
                            800,
                            ...(prev.InvoiceNettingTable || []).map((r) =>
                                Number(r.nettingId || 800),
                            ),
                        ) + 1;
                    const newRow = {
                        nettingId: nextId,
                        invoice1Id: Number(payload.invoice1Id || 501),
                        invoice2Id: Number(payload.invoice2Id || 502),
                        partyA: activeAccount.account,
                        partyB: "asset-owner",
                        clearedAmountUsd4: Number(
                            payload.clearedAmountUsd4 || 28500000,
                        ),
                        status: "ClearedZeroFee",
                    };
                    next.InvoiceNettingTable = [
                        newRow,
                        ...(prev.InvoiceNettingTable || []),
                    ];
                    summary = `Executed zero-fee bilateral netting #${nextId} between Invoice #${newRow.invoice1Id} & #${newRow.invoice2Id}`;
                } else if (
                    service === MUABASE_SERVICES.WAQF &&
                    action === "createEndowment"
                ) {
                    const nextId =
                        Math.max(
                            1,
                            ...(prev.EndowmentTable || []).map((r) =>
                                Number(r.endowmentId || 1),
                            ),
                        ) + 1;
                    const newRow = {
                        endowmentId: nextId,
                        name: String(payload.name || `Community Waqf #${nextId}`),
                        stewardAccount: activeAccount.account,
                        principalCents: Number(payload.principalCents || 10000000),
                        availableYieldCents: 0,
                        boardQuorum: Number(payload.boardQuorum || 2),
                        shurutCapBps: Number(payload.shurutCapBps || 1500),
                    };
                    next.EndowmentTable = [
                        newRow,
                        ...(prev.EndowmentTable || []),
                    ];
                    summary = `Created Waqf Endowment #${nextId} ($${(newRow.principalCents / 100).toLocaleString()} locked corpus)`;
                } else if (service === "groups") {
                    if (action === "createGroup") {
                        const nextId =
                            Math.max(
                                0,
                                ...(prev.GroupTable || []).map((r) =>
                                    Number(r.groupId || 0),
                                ),
                            ) + 1;
                        const newRow = {
                            groupId: nextId,
                            parentGroupId: Number(payload.parentGroupId || 0),
                            concentricDepth: payload.parentGroupId ? 1 : 0,
                            label: String(payload.label || `Group #${nextId}`),
                            founder: activeAccount.account,
                            requiredDomain: String(
                                payload.requiredDomain || "verified-member",
                            ),
                            charterHash: String(
                                payload.charterHash ||
                                    payload.charter_hash ||
                                    "0x00",
                            ),
                        };
                        next.GroupTable = [newRow, ...(prev.GroupTable || [])];
                        summary = `Created Group #${nextId} ('${newRow.label}')`;
                    } else if (action === "createCircle") {
                        const nextId =
                            Math.max(
                                0,
                                ...(prev.CircleTable || []).map((r) =>
                                    Number(r.circleId || 0),
                                ),
                            ) + 1;
                        const minSize = Number(payload.minSize ?? payload.min_size ?? 3) || 3;
                        const maxSize = Number(payload.maxSize ?? payload.max_size ?? 7) || 7;
                        const newRow = {
                            circleId: nextId,
                            parentGroupId: Number(payload.parentGroupId || payload.parent_group_id || 0),
                            namespace: String(payload.namespace || "fashion-guild"),
                            label: String(payload.label || `Circle #${nextId}`),
                            minSize,
                            maxSize,
                            quorumThreshold: Number(payload.quorumThreshold ?? payload.quorum_threshold ?? 2),
                            callCount: 0,
                            status: "ACTIVE",
                            mandateHash: String(
                                payload.mandateHash ||
                                    payload.mandate_hash ||
                                    "0x00",
                            ),
                        };
                        next.CircleTable = [newRow, ...(prev.CircleTable || [])];
                        summary = `Created Circle #${nextId} ('${newRow.label}', ${minSize}–${maxSize} peers)`;
                    }
                }

                return next;
            });

            const newEvt: StudioEventLog = {
                id: makeEventId(),
                timestamp: new Date().toLocaleTimeString(),
                service,
                action,
                account: activeAccount.account,
                latencyMs: elapsed,
                status: "success",
                mode,
                summary,
                payload,
            };
            pushEvent(newEvt);

            return { ok: true, mode, message: summary, result: rpcResult };
        },
        [activeAccount.account, client, connectionStatus, pushEvent],
    );

    const executeGraphqlQuery = useCallback(
        async (
            service: string,
            query: string,
            variables?: Record<string, any>,
        ) => {
            const t0 = performance.now();
            try {
                const data = await client.query(service, query, variables);
                const elapsedMs = Number(
                    Math.max(0.05, performance.now() - t0).toFixed(2),
                );
                return { ok: true, mode: "live" as const, elapsedMs, data };
            } catch {
                const matchingTables = STUDIO_TABLES.filter(
                    (t) => t.service === service,
                );
                const data: Record<string, any> = {};
                for (const t of matchingTables) {
                    const fieldName =
                        t.tableName.charAt(0).toLowerCase() +
                        t.tableName.slice(1);
                    data[fieldName] = tables[t.id] || [];
                }
                const elapsedMs = Number(
                    Math.max(0.08, performance.now() - t0).toFixed(2),
                );
                return { ok: true, mode: "sandbox" as const, elapsedMs, data };
            }
        },
        [client, tables],
    );

    const provisionCloudEnvironment = useCallback(
        async (
            nextManifest: CloudManifest,
            preview: StudioCloudIntentPreview,
        ): Promise<{ ok: boolean; message: string }> => {
            const t0 = performance.now();
            if (nextManifest.mode === "federated") {
                const evalRes = evaluateStudioHybridBftTopology(
                    nextManifest.validators,
                );
                if (!evalRes.valid) {
                    const errMsg = `Hybrid Federated Anti-Theater Violation: ${evalRes.errors.join("; ")}`;
                    pushEvent({
                        id: makeEventId(),
                        timestamp: new Date().toLocaleTimeString(),
                        service: "muabase.cloud.v1",
                        action: "provisionInstance",
                        account: activeAccount.account,
                        latencyMs: Number(Math.max(0.05, performance.now() - t0).toFixed(2)),
                        status: "reverted",
                        mode: "sandbox",
                        summary: `REVERTED: ${errMsg}`,
                        payload: { nextManifest, intentHash: preview.intentHash },
                    });
                    return { ok: false, message: errMsg };
                }
            }

            setCloudManifest(nextManifest);
            setCloudProvisioned(true);
            const targetProfile: StudioEnvironmentProfileId =
                nextManifest.mode === "federated"
                    ? "hybrid-federated"
                    : "cloud-anchored";
            setEnvironmentProfile(targetProfile);
            setProfileEndpoints((prev) => ({
                ...prev,
                [targetProfile]: nextManifest.origins.rpcEndpoint,
            }));

            const message = `Provisioned Managed Cloud (${nextManifest.mode}/${nextManifest.hosting}) at ${nextManifest.origins.rpcEndpoint} [intent ${preview.intentHash.slice(0, 14)}…]`;
            pushEvent({
                id: makeEventId(),
                timestamp: new Date().toLocaleTimeString(),
                service: "muabase.cloud.v1",
                action: "provisionInstance",
                account: activeAccount.account,
                latencyMs: Number(Math.max(0.12, performance.now() - t0).toFixed(2)),
                status: "success",
                mode: connectionStatus === "live" ? "live" : "sandbox",
                summary: message,
                payload: { manifest: nextManifest, intentHash: preview.intentHash },
            });
            return { ok: true, message };
        },
        [activeAccount.account, connectionStatus, pushEvent],
    );

    const updateCloudValidators = useCallback(
        async (
            validators: CloudValidatorPeer[],
            preview: StudioCloudIntentPreview,
        ): Promise<{ ok: boolean; message: string }> => {
            const t0 = performance.now();
            const evalRes = evaluateStudioHybridBftTopology(validators);
            if (!evalRes.valid) {
                const errMsg = `Hybrid BFT Anti-Theater Violation: ${evalRes.errors.join("; ")}`;
                pushEvent({
                    id: makeEventId(),
                    timestamp: new Date().toLocaleTimeString(),
                    service: "muabase.cloud.v1",
                    action: "configureHybridPeers",
                    account: activeAccount.account,
                    latencyMs: Number(Math.max(0.05, performance.now() - t0).toFixed(2)),
                    status: "reverted",
                    mode: "sandbox",
                    summary: `REVERTED: ${errMsg}`,
                    payload: { validators, intentHash: preview.intentHash },
                });
                return { ok: false, message: errMsg };
            }
            setCloudManifest((prev) => ({
                ...prev,
                mode: "federated",
                hosting: "hybrid",
                validators,
            }));
            const message = `Validated Hybrid 3f+1 Federated topology (${evalRes.managedCount} managed + ${evalRes.externalCount} independent external peers, quorum=${evalRes.quorumThreshold})`;
            pushEvent({
                id: makeEventId(),
                timestamp: new Date().toLocaleTimeString(),
                service: "muabase.cloud.v1",
                action: "configureHybridPeers",
                account: activeAccount.account,
                latencyMs: Number(Math.max(0.1, performance.now() - t0).toFixed(2)),
                status: "success",
                mode: "sandbox",
                summary: message,
                payload: { evaluation: evalRes, intentHash: preview.intentHash },
            });
            return { ok: true, message };
        },
        [activeAccount.account, pushEvent],
    );

    const updateCloudSponsorPolicy = useCallback(
        async (
            sponsorPolicy: CloudManifest["sponsorPolicy"],
            preview: StudioCloudIntentPreview,
        ): Promise<{ ok: boolean; message: string }> => {
            const t0 = performance.now();
            setCloudManifest((prev) => ({ ...prev, sponsorPolicy }));
            const message = `Configured creds::configureSponsorPolicy for @${sponsorPolicy.sponsorAccount}: ${sponsorPolicy.maxSponsoredActionsPerDay} actions/day, ${sponsorPolicy.dailyCpuBudgetUs.toLocaleString()} µs CPU`;
            pushEvent({
                id: makeEventId(),
                timestamp: new Date().toLocaleTimeString(),
                service: "creds",
                action: "configureSponsorPolicy",
                account: activeAccount.account,
                latencyMs: Number(Math.max(0.1, performance.now() - t0).toFixed(2)),
                status: "success",
                mode: connectionStatus === "live" ? "live" : "sandbox",
                summary: message,
                payload: { sponsorPolicy, intentHash: preview.intentHash },
            });
            return { ok: true, message };
        },
        [activeAccount.account, connectionStatus, pushEvent],
    );

    const verifyCloudCheckpointAnchor = useCallback(
        async (
            targetChain?: CloudAnchorTarget,
        ): Promise<{ ok: boolean; valid: boolean; message: string; stateRoot?: string }> => {
            const t0 = performance.now();
            const nextBlock =
                (cloudAnchorTimeline[0]?.blockNum ?? 128) +
                cloudManifest.anchoring.anchorIntervalCommits;
            const effectiveManifest: CloudManifest = targetChain
                ? {
                      ...cloudManifest,
                      anchoring: { ...cloudManifest.anchoring, targetChain },
                  }
                : cloudManifest;
            const bundle = await buildStudioPortableExitBundle(
                effectiveManifest,
                nextBlock,
            );
            const verified = await verifyStudioAnchorBundle(bundle);
            const eventItem: StudioCloudAnchorEvent = {
                blockNum: verified.blockNum,
                stateRoot: verified.stateRoot,
                targetChain: effectiveManifest.anchoring.targetChain,
                anchorDigest: verified.anchorDigest,
                verified: verified.valid,
                timestamp: new Date().toLocaleTimeString(),
            };
            setCloudAnchorTimeline((prev) => [eventItem, ...prev].slice(0, 12));
            const message = verified.valid
                ? `Verified veritrie.state_proof.v1 anchor #${verified.blockNum} (${effectiveManifest.anchoring.targetChain})`
                : `Anchor verification failed: ${verified.reason}`;
            pushEvent({
                id: makeEventId(),
                timestamp: new Date().toLocaleTimeString(),
                service: "muabase.cloud.v1",
                action: "verifyAnchor",
                account: activeAccount.account,
                latencyMs: Number(Math.max(0.15, performance.now() - t0).toFixed(2)),
                status: verified.valid ? "success" : "reverted",
                mode: "sandbox",
                summary: message,
                payload: {
                    blockNum: verified.blockNum,
                    stateRoot: verified.stateRoot,
                    anchorDigest: verified.anchorDigest,
                },
            });
            return {
                ok: verified.valid,
                valid: verified.valid,
                message,
                stateRoot: verified.stateRoot,
            };
        },
        [activeAccount.account, cloudAnchorTimeline, cloudManifest, pushEvent],
    );

    const exportCloudPortableSnapshot = useCallback(
        async (
            preview: StudioCloudIntentPreview,
        ): Promise<{ ok: boolean; bundle: Record<string, any>; message: string }> => {
            const t0 = performance.now();
            const blockNum = cloudAnchorTimeline[0]?.blockNum ?? 128;
            const bundle = await buildStudioPortableExitBundle(
                cloudManifest,
                blockNum,
            );
            const check = await verifyStudioAnchorBundle(bundle);
            setLastExitBundle(bundle);
            const message = `Exported & verified portable VeriTrie exit snapshot (${bundle.projectSlug}, block #${bundle.blockNum}, stateRoot ${check.stateRoot.slice(0, 14)}…)`;
            pushEvent({
                id: makeEventId(),
                timestamp: new Date().toLocaleTimeString(),
                service: "muabase.cloud.v1",
                action: "exportExitSnapshot",
                account: activeAccount.account,
                latencyMs: Number(Math.max(0.18, performance.now() - t0).toFixed(2)),
                status: check.valid ? "success" : "reverted",
                mode: "sandbox",
                summary: message,
                payload: {
                    version: bundle.version,
                    blockNum: bundle.blockNum,
                    stateRoot: bundle.stateRoot,
                    intentHash: preview.intentHash,
                },
            });
            return { ok: check.valid, bundle, message };
        },
        [activeAccount.account, cloudAnchorTimeline, cloudManifest, pushEvent],
    );

    const resetStudioState = useCallback(() => {
        setTables(INITIAL_TABLE_ROWS);
        setEvents(INITIAL_EVENTS);
    }, []);

    return (
        <StudioContext.Provider
            value={{
                endpoint,
                setEndpoint,
                environmentProfile,
                selectEnvironmentProfile,
                cloudApiEndpoint,
                setCloudApiEndpoint,
                cloudManifest,
                cloudProvisioned,
                cloudAnchorTimeline,
                lastExitBundle,
                provisionCloudEnvironment,
                updateCloudValidators,
                updateCloudSponsorPolicy,
                verifyCloudCheckpointAnchor,
                exportCloudPortableSnapshot,
                transport,
                setTransport,
                connectionStatus,
                latencyMs,
                checkConnection,
                locale,
                setLocale,
                toggleLocale,
                activeAccount,
                setActiveAccountByName: setAccountName,
                client,
                tables,
                events,
                eventStreamPaused,
                setEventStreamPaused,
                clearEvents,
                term,
                executeStudioAction,
                executeGraphqlQuery,
                resetStudioState,
            }}
        >
            {children}
        </StudioContext.Provider>
    );
};

export function useStudio() {
    const ctx = useContext(StudioContext);
    if (!ctx) {
        throw new Error("useStudio must be used inside StudioProvider");
    }
    return ctx;
}
