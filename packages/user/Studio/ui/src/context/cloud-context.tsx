import React, {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useState,
} from "react";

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
import { useStudio } from "./studio-context";

export interface StudioCloudAnchorEvent {
    blockNum: number;
    stateRoot: string;
    targetChain: CloudAnchorTarget;
    anchorDigest: string;
    verified: boolean;
    timestamp: string;
}

export interface CloudContextValue {
    cloudApiEndpoint: string;
    setCloudApiEndpoint: (url: string) => void;
    cloudManifest: CloudManifest;
    cloudProvisioned: boolean;
    isCloudControlPlaneActive: boolean;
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
    ) => Promise<{
        ok: boolean;
        valid: boolean;
        message: string;
        stateRoot?: string;
    }>;
    exportCloudPortableSnapshot: (
        preview: StudioCloudIntentPreview,
    ) => Promise<{ ok: boolean; bundle: Record<string, any>; message: string }>;
}

const CloudContext = createContext<CloudContextValue | null>(null);

function makeCloudEventId(): string {
    return `evt-cloud-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

const INITIAL_ANCHOR_TIMELINE: StudioCloudAnchorEvent[] = [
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
];

export const CloudProvider: React.FC<{ children: React.ReactNode }> = ({
    children,
}) => {
    const {
        environmentProfile,
        activeAccount,
        connectionStatus,
        pushEvent,
        applyProfileEndpoint,
    } = useStudio();

    const [cloudApiEndpoint, setCloudApiEndpoint] = useState<string>(
        STUDIO_ENVIRONMENT_PROFILES[1].defaultCloudApiEndpoint,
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
    >(INITIAL_ANCHOR_TIMELINE);
    const [lastExitBundle, setLastExitBundle] = useState<Record<
        string,
        any
    > | null>(null);

    const isCloudControlPlaneActive =
        environmentProfile === "cloud-anchored" ||
        environmentProfile === "hybrid-federated";

    useEffect(() => {
        if (environmentProfile === "cloud-anchored") {
            setCloudManifest((prev) =>
                prev.mode === "anchored" && prev.hosting === "managed"
                    ? prev
                    : { ...prev, mode: "anchored", hosting: "managed" },
            );
        } else if (environmentProfile === "hybrid-federated") {
            setCloudManifest((prev) =>
                prev.mode === "federated" && prev.hosting === "hybrid"
                    ? prev
                    : { ...prev, mode: "federated", hosting: "hybrid" },
            );
        }
    }, [environmentProfile]);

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
                        id: makeCloudEventId(),
                        timestamp: new Date().toLocaleTimeString(),
                        service: "muabase.cloud.v1",
                        action: "provisionInstance",
                        account: activeAccount.account,
                        latencyMs: Number(
                            Math.max(0.05, performance.now() - t0).toFixed(2),
                        ),
                        status: "reverted",
                        mode: "sandbox",
                        summary: `REVERTED: ${errMsg}`,
                        payload: {
                            nextManifest,
                            intentHash: preview.intentHash,
                        },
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
            applyProfileEndpoint(targetProfile, nextManifest.origins.rpcEndpoint);

            const message = `Provisioned Muabase Cloud (${nextManifest.mode}/${nextManifest.hosting}) at ${nextManifest.origins.rpcEndpoint} [intent ${preview.intentHash.slice(0, 14)}…]`;
            pushEvent({
                id: makeCloudEventId(),
                timestamp: new Date().toLocaleTimeString(),
                service: "muabase.cloud.v1",
                action: "provisionInstance",
                account: activeAccount.account,
                latencyMs: Number(
                    Math.max(0.12, performance.now() - t0).toFixed(2),
                ),
                status: "success",
                mode: connectionStatus === "live" ? "live" : "sandbox",
                summary: message,
                payload: {
                    manifest: nextManifest,
                    intentHash: preview.intentHash,
                },
            });
            return { ok: true, message };
        },
        [
            activeAccount.account,
            applyProfileEndpoint,
            connectionStatus,
            pushEvent,
        ],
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
                    id: makeCloudEventId(),
                    timestamp: new Date().toLocaleTimeString(),
                    service: "muabase.cloud.v1",
                    action: "configureHybridPeers",
                    account: activeAccount.account,
                    latencyMs: Number(
                        Math.max(0.05, performance.now() - t0).toFixed(2),
                    ),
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
                id: makeCloudEventId(),
                timestamp: new Date().toLocaleTimeString(),
                service: "muabase.cloud.v1",
                action: "configureHybridPeers",
                account: activeAccount.account,
                latencyMs: Number(
                    Math.max(0.1, performance.now() - t0).toFixed(2),
                ),
                status: "success",
                mode: "sandbox",
                summary: message,
                payload: {
                    evaluation: evalRes,
                    intentHash: preview.intentHash,
                },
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
                id: makeCloudEventId(),
                timestamp: new Date().toLocaleTimeString(),
                service: "creds",
                action: "configureSponsorPolicy",
                account: activeAccount.account,
                latencyMs: Number(
                    Math.max(0.1, performance.now() - t0).toFixed(2),
                ),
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
        ): Promise<{
            ok: boolean;
            valid: boolean;
            message: string;
            stateRoot?: string;
        }> => {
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
                id: makeCloudEventId(),
                timestamp: new Date().toLocaleTimeString(),
                service: "muabase.cloud.v1",
                action: "verifyAnchor",
                account: activeAccount.account,
                latencyMs: Number(
                    Math.max(0.15, performance.now() - t0).toFixed(2),
                ),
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
        ): Promise<{
            ok: boolean;
            bundle: Record<string, any>;
            message: string;
        }> => {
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
                id: makeCloudEventId(),
                timestamp: new Date().toLocaleTimeString(),
                service: "muabase.cloud.v1",
                action: "exportExitSnapshot",
                account: activeAccount.account,
                latencyMs: Number(
                    Math.max(0.18, performance.now() - t0).toFixed(2),
                ),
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

    return (
        <CloudContext.Provider
            value={{
                cloudApiEndpoint,
                setCloudApiEndpoint,
                cloudManifest,
                cloudProvisioned,
                isCloudControlPlaneActive,
                cloudAnchorTimeline,
                lastExitBundle,
                provisionCloudEnvironment,
                updateCloudValidators,
                updateCloudSponsorPolicy,
                verifyCloudCheckpointAnchor,
                exportCloudPortableSnapshot,
            }}
        >
            {children}
        </CloudContext.Provider>
    );
};

export function useCloud(): CloudContextValue {
    const ctx = useContext(CloudContext);
    if (!ctx) {
        throw new Error("useCloud must be used inside CloudProvider");
    }
    return ctx;
}
