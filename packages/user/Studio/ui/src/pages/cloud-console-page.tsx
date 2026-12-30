import React, { useMemo, useState } from "react";
import { toast } from "sonner";
import {
    AlertOctagon,
    CheckCircle2,
    Cloud,
    Download,
    Fuel,
    GlobeLock,
    HardDriveDownload,
    Plus,
    Server,
    ShieldCheck,
    Trash2,
} from "lucide-react";

import { Badge } from "@shared/shadcn/ui/badge";
import { Button } from "@shared/shadcn/ui/button";
import {
    Card,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
} from "@shared/shadcn/ui/card";

import { AgentParityPanel } from "../components/agent-parity-bar";
import { ExplicitIntentDrawer } from "../components/explicit-intent-drawer";
import { useCloud } from "../context/cloud-context";
import { useStudio } from "../context/studio-context";
import {
    buildCloudPanelParitySpecs,
    buildStudioCloudIntentPreview,
    CANONICAL_SERVICE_LIST,
    createDefaultCloudManifest,
    createDefaultStudioHybridValidators,
    evaluateStudioHybridBftTopology,
    normalizeCloudSlug,
    VALID_ANCHOR_TARGETS,
    VALID_CLOUD_REGIONS,
    type CloudAnchorTarget,
    type CloudCustodyMode,
    type CloudHostingTopology,
    type CloudManifest,
    type CloudRegionId,
    type CloudTrustMode,
    type CloudValidatorPeer,
    type StudioCloudIntentPreview,
} from "../lib/studio-cloud";

type PendingCloudAction =
    | { kind: "provision"; manifest: CloudManifest }
    | { kind: "peers"; validators: CloudValidatorPeer[] }
    | { kind: "sponsor"; sponsorPolicy: CloudManifest["sponsorPolicy"] }
    | { kind: "exit" };

export const CloudConsolePage: React.FC = () => {
    const { locale, environmentProfile, selectEnvironmentProfile } = useStudio();
    const {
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
    } = useCloud();

    // 1. Provisioning draft state
    const [projectSlug, setProjectSlug] = useState<string>(
        cloudManifest.projectSlug,
    );
    const [mode, setMode] = useState<CloudTrustMode>(cloudManifest.mode);
    const [hosting, setHosting] = useState<CloudHostingTopology>(
        cloudManifest.hosting,
    );
    const [region, setRegion] = useState<CloudRegionId>(cloudManifest.region);
    const [custodyMode, setCustodyMode] = useState<CloudCustodyMode>(
        cloudManifest.custodyMode,
    );
    const [targetChain, setTargetChain] = useState<CloudAnchorTarget>(
        cloudManifest.anchoring.targetChain,
    );
    const [anchorInterval, setAnchorInterval] = useState<number>(
        cloudManifest.anchoring.anchorIntervalCommits,
    );

    // 2. Hybrid 3f + 1 BFT validator editor state
    const [validators, setValidators] = useState<CloudValidatorPeer[]>(
        cloudManifest.validators,
    );
    const [newPeerAccount, setNewPeerAccount] = useState<string>("");
    const [newPeerOperator, setNewPeerOperator] = useState<string>("");
    const [newPeerProvider, setNewPeerProvider] = useState<string>("scaleway");
    const [newPeerEndpoint, setNewPeerEndpoint] = useState<string>("");

    // 3. Sponsor policy editor state
    const [sponsorAccount, setSponsorAccount] = useState<string>(
        cloudManifest.sponsorPolicy.sponsorAccount,
    );
    const [maxActionsPerDay, setMaxActionsPerDay] = useState<number>(
        cloudManifest.sponsorPolicy.maxSponsoredActionsPerDay,
    );
    const [dailyCpuBudgetUs, setDailyCpuBudgetUs] = useState<number>(
        cloudManifest.sponsorPolicy.dailyCpuBudgetUs,
    );
    const [allowedServices, setAllowedServices] = useState<string[]>(
        cloudManifest.sponsorPolicy.allowedServices,
    );

    // Explicit IntentDrawer state (never pre-checked)
    const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
    const [pendingPreview, setPendingPreview] =
        useState<StudioCloudIntentPreview | null>(null);
    const [pendingAction, setPendingAction] =
        useState<PendingCloudAction | null>(null);
    const [isDispatching, setIsDispatching] = useState<boolean>(false);

    const draftManifest = useMemo<CloudManifest>(() => {
        const base = createDefaultCloudManifest({
            projectSlug,
            mode,
            hosting,
            region,
            custodyMode,
            targetChain,
            anchorIntervalCommits: anchorInterval,
            validators,
        });
        return {
            ...base,
            sponsorPolicy: {
                sponsorAccount: sponsorAccount.trim() || "cloud-sponsor",
                maxSponsoredActionsPerDay: Math.max(
                    0,
                    Math.trunc(Number(maxActionsPerDay) || 0),
                ),
                dailyCpuBudgetUs: Math.max(
                    0,
                    Math.trunc(Number(dailyCpuBudgetUs) || 0),
                ),
                allowedServices:
                    allowedServices.length > 0 ? allowedServices : ["creds"],
            },
        };
    }, [
        projectSlug,
        mode,
        hosting,
        region,
        custodyMode,
        targetChain,
        anchorInterval,
        validators,
        sponsorAccount,
        maxActionsPerDay,
        dailyCpuBudgetUs,
        allowedServices,
    ]);

    const bftEvaluation = useMemo(
        () => evaluateStudioHybridBftTopology(validators),
        [validators],
    );

    const paritySpecs = useMemo(
        () => buildCloudPanelParitySpecs(draftManifest, cloudApiEndpoint),
        [draftManifest, cloudApiEndpoint],
    );

    const openIntentForProvision = async () => {
        if (mode === "federated" && !bftEvaluation.valid) {
            toast.error("Blocked by Hybrid BFT Anti-Theater Guard", {
                description: bftEvaluation.errors[0],
            });
            return;
        }
        const preview = await buildStudioCloudIntentPreview({
            action: "provisionInstance",
            manifest: draftManifest,
            custodyMode,
        });
        setPendingAction({ kind: "provision", manifest: draftManifest });
        setPendingPreview(preview);
        setDrawerOpen(true);
    };

    const openIntentForPeers = async () => {
        if (!bftEvaluation.valid) {
            toast.error("Blocked by Hybrid BFT Anti-Theater Guard", {
                description: bftEvaluation.errors[0],
            });
            return;
        }
        const preview = await buildStudioCloudIntentPreview({
            action: "configureHybridPeers",
            manifest: {
                ...draftManifest,
                mode: "federated",
                hosting: "hybrid",
                validators,
            },
            custodyMode,
            params: {
                external_count: String(bftEvaluation.externalCount),
                managed_count: String(bftEvaluation.managedCount),
                quorum_threshold: String(bftEvaluation.quorumThreshold),
                validator_count: String(bftEvaluation.validatorCount),
            },
        });
        setPendingAction({ kind: "peers", validators });
        setPendingPreview(preview);
        setDrawerOpen(true);
    };

    const openIntentForSponsor = async () => {
        const sponsorPolicy = draftManifest.sponsorPolicy;
        const preview = await buildStudioCloudIntentPreview({
            action: "configureSponsorQuota",
            manifest: draftManifest,
            custodyMode,
            params: {
                allowed_services: sponsorPolicy.allowedServices.join(","),
                daily_cpu_budget_us: String(sponsorPolicy.dailyCpuBudgetUs),
                max_actions_per_day: String(
                    sponsorPolicy.maxSponsoredActionsPerDay,
                ),
                sponsor_account: sponsorPolicy.sponsorAccount,
            },
        });
        setPendingAction({ kind: "sponsor", sponsorPolicy });
        setPendingPreview(preview);
        setDrawerOpen(true);
    };

    const openIntentForExit = async () => {
        const blockNum = cloudAnchorTimeline[0]?.blockNum ?? 128;
        const preview = await buildStudioCloudIntentPreview({
            action: "exportExitSnapshot",
            manifest: draftManifest,
            custodyMode,
            params: {
                block_num: String(blockNum),
                cold_backup: draftManifest.anchoring.coldSegmentBackup,
            },
        });
        setPendingAction({ kind: "exit" });
        setPendingPreview(preview);
        setDrawerOpen(true);
    };

    const handleConfirmIntent = async (preview: StudioCloudIntentPreview) => {
        if (!pendingAction) return;
        setIsDispatching(true);
        try {
            if (pendingAction.kind === "provision") {
                const res = await provisionCloudEnvironment(
                    pendingAction.manifest,
                    preview,
                );
                if (res.ok) toast.success(res.message);
                else toast.error(res.message);
            } else if (pendingAction.kind === "peers") {
                const res = await updateCloudValidators(
                    pendingAction.validators,
                    preview,
                );
                if (res.ok) {
                    setTopology("hybrid-bft");
                    toast.success(res.message);
                } else {
                    toast.error(res.message);
                }
            } else if (pendingAction.kind === "sponsor") {
                const res = await updateCloudSponsorPolicy(
                    pendingAction.sponsorPolicy,
                    preview,
                );
                if (res.ok) toast.success(res.message);
                else toast.error(res.message);
            } else if (pendingAction.kind === "exit") {
                const res = await exportCloudPortableSnapshot(preview);
                if (res.ok) toast.success(res.message);
                else toast.error(res.message);
            }
            setDrawerOpen(false);
        } finally {
            setIsDispatching(false);
        }
    };

    const handleAddExternalPeer = () => {
        const slug = normalizeCloudSlug(projectSlug);
        const idx = validators.length + 1;
        const peer: CloudValidatorPeer = {
            account:
                newPeerAccount.trim() || `${slug}-peer-ext-${idx}`,
            operatorId:
                newPeerOperator.trim() || `independent-org-${idx}`,
            provider: newPeerProvider.trim() || "scaleway",
            endpoint:
                newPeerEndpoint.trim() ||
                `https://val-${idx}.peer-${idx}.example.org`,
            role: "external",
            jurisdiction: "CH",
        };
        setValidators((prev) => [...prev, peer]);
        setNewPeerAccount("");
        setNewPeerOperator("");
        setNewPeerEndpoint("");
    };

    const handleLoadTrapPreset = () => {
        const slug = normalizeCloudSlug(projectSlug);
        setTopology("hybrid-bft");
        setValidators([0, 1, 2, 3].map((i) => ({
            account: `${slug}-cloud-fake-${i}`,
            operatorId: "muabase-cloud",
            provider: "muabase-cloud",
            endpoint: `https://fake-${i}.${slug}.muabase.cloud`,
            role: "managed",
        })));
    };

    const handleLoadCompliantPreset = () => {
        setTopology("hybrid-bft");
        setValidators(createDefaultStudioHybridValidators(projectSlug, region));
    };

    const toggleServiceInSponsor = (slug: string) => {
        setAllowedServices((prev) =>
            prev.includes(slug)
                ? prev.filter((s) => s !== slug)
                : [...prev, slug],
        );
    };

    const handleDownloadExitBundle = () => {
        if (!lastExitBundle) return;
        const blob = new Blob([JSON.stringify(lastExitBundle, null, 2)], {
            type: "application/json",
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${lastExitBundle.projectSlug || "muabase"}-exit-snapshot.json`;
        a.click();
        URL.revokeObjectURL(url);
        toast.success("Downloaded muabase.exit_snapshot.v1 JSON bundle");
    };

    return (
        <div className="mx-auto max-w-7xl space-y-6">
            {/* Hero Banner */}
            <div className="border-border relative overflow-hidden rounded-xl border bg-gradient-to-br from-sky-950/35 via-zinc-900/90 to-zinc-950 p-6">
                <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
                    <div className="space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                            <Badge className="bg-sky-500/20 font-mono text-sky-300">
                                muabase.cloud.v1
                            </Badge>
                            <Badge
                                variant="outline"
                                className="border-emerald-500/40 font-mono text-xs text-emerald-300"
                            >
                                15 Canonical Wasm Services &bull; Zero Lock-In
                            </Badge>
                            {cloudProvisioned && (
                                <Badge className="bg-emerald-500/20 text-emerald-300">
                                    Provisioned ({cloudManifest.mode}/
                                    {cloudManifest.hosting})
                                </Badge>
                            )}
                        </div>
                        <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
                            <Cloud className="h-6 w-6 text-sky-400" />
                            Muabase Cloud Console
                        </h1>
                        <p className="text-muted-foreground max-w-3xl text-xs leading-relaxed sm:text-sm">
                            Automate day-2 operational toil—wildcard TLS for
                            isolated <code>sites</code> and{" "}
                            <code>supervisor.&#123;&#123;root&#125;&#125;</code>{" "}
                            WebAuthn signing origins, L1/L2{" "}
                            <code>veritrie.state_proof.v1</code> checkpoint
                            anchoring, <code>segments.cold</code> backups,{" "}
                            <code>creds</code> gasless sponsor budgets, and
                            multi-org Hybrid <code>3f + 1</code> BFT peering—with
                            1-command cryptographic exit back to self-hosted{" "}
                            <code>muanode</code>.
                        </p>
                    </div>
                    <div className="border-border bg-zinc-950/70 space-y-1.5 rounded-lg border p-3 text-xs">
                        <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                            Muabase Cloud API Endpoint ($MUABASE_CLOUD_API)
                        </div>
                        <input
                            type="url"
                            aria-label="Muabase Cloud API Endpoint"
                            value={cloudApiEndpoint}
                            onChange={(e) => setCloudApiEndpoint(e.target.value)}
                            className="border-border bg-background w-64 rounded border px-2 py-1 font-mono text-xs text-emerald-300"
                        />
                    </div>
                </div>
            </div>

            {!isCloudControlPlaneActive && (
                <div className="border-amber-500/30 bg-amber-500/5 flex flex-col justify-between gap-3 rounded-xl border px-4 py-3 sm:flex-row sm:items-center">
                    <div className="space-y-0.5 text-xs">
                        <div className="font-medium text-amber-200">
                            Running in{" "}
                            <span className="font-mono">
                                {environmentProfile}
                            </span>{" "}
                            mode — local/self-hosted Studio needs no Muabase
                            Cloud account.
                        </div>
                        <p className="text-muted-foreground">
                            Checkpoint verification and{" "}
                            <code>muabase.exit_snapshot.v1</code> export work
                            locally right now. Switch to a Muabase Cloud profile
                            when ready to provision hosted or Hybrid{" "}
                            <code>3f + 1</code> nodes.
                        </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() =>
                                selectEnvironmentProfile("cloud-anchored")
                            }
                            className="border-sky-500/40 bg-sky-500/10 text-xs text-sky-300 hover:bg-sky-500/20"
                        >
                            Switch to Muabase Cloud
                        </Button>
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() =>
                                selectEnvironmentProfile("hybrid-federated")
                            }
                            className="border-emerald-500/40 bg-emerald-500/10 text-xs text-emerald-300 hover:bg-emerald-500/20"
                        >
                            Hybrid Federated
                        </Button>
                    </div>
                </div>
            )}

            {/* 1. Provisioning & Custody Posture */}
            <Card className="studio-containment-panel">
                <CardHeader className="pb-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <CardTitle className="flex items-center gap-2 text-base">
                                <Server className="h-4 w-4 text-sky-400" />
                                1. Managed Anchor &amp; Hybrid BFT Provisioning
                            </CardTitle>
                            <CardDescription className="text-xs">
                                Default production runs{" "}
                                <code>muanode --mode anchor</code>; opt up to
                                multi-org Hybrid <code>3f + 1</code> BFT without
                                changing service code.
                            </CardDescription>
                        </div>
                        <Button
                            onClick={() => void openIntentForProvision()}
                            disabled={
                                mode === "federated" && !bftEvaluation.valid
                            }
                            className="bg-emerald-600 text-white hover:bg-emerald-500 disabled:opacity-40"
                        >
                            <ShieldCheck className="mr-1.5 h-4 w-4" />
                            Review Intent &amp; Provision
                        </Button>
                    </div>
                </CardHeader>
                <CardContent className="space-y-4">
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                        <label className="space-y-1 text-xs">
                            <span className="text-muted-foreground font-medium">
                                Project Slug
                            </span>
                            <input
                                type="text"
                                value={projectSlug}
                                onChange={(e) => setProjectSlug(e.target.value)}
                                className="border-border bg-background w-full rounded border px-2.5 py-1.5 font-mono text-xs"
                            />
                        </label>
                        <label className="space-y-1 text-xs">
                            <span className="text-muted-foreground font-medium">
                                Trust Mode &amp; Hosting
                            </span>
                            <select
                                aria-label="Muabase Cloud Trust Mode"
                                value={mode}
                                onChange={(e) => {
                                    const next = e.target.value as CloudTrustMode;
                                    setMode(next);
                                    setHosting(next === "anchored" ? "managed" : "hybrid");
                                }}
                                className="border-border bg-background w-full rounded border px-2.5 py-1.5 font-mono text-xs"
                            >
                                <option value="anchored">
                                    anchored / managed (Default Prod)
                                </option>
                                <option value="witnessed">
                                    witnessed / hybrid (External Witnesses)
                                </option>
                                <option value="federated">
                                    federated / hybrid (3f + 1 Multi-Org)
                                </option>
                            </select>
                        </label>
                        <label className="space-y-1 text-xs">
                            <span className="text-muted-foreground font-medium">
                                Region
                            </span>
                            <select
                                aria-label="Cloud Region"
                                value={region}
                                onChange={(e) =>
                                    setRegion(e.target.value as CloudRegionId)
                                }
                                className="border-border bg-background w-full rounded border px-2.5 py-1.5 font-mono text-xs"
                            >
                                {VALID_CLOUD_REGIONS.map((r) => (
                                    <option key={r} value={r}>
                                        {r}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className="space-y-1 text-xs">
                            <span className="text-muted-foreground font-medium">
                                Custody Posture
                            </span>
                            <select
                                aria-label="Cloud Custody Posture"
                                value={custodyMode}
                                onChange={(e) =>
                                    setCustodyMode(
                                        e.target.value as CloudCustodyMode,
                                    )
                                }
                                className="border-border bg-background w-full rounded border px-2.5 py-1.5 font-mono text-xs"
                            >
                                <option value="SELF_CUSTODY">
                                    SELF_CUSTODY (0-key)
                                </option>
                                <option value="SHURA_CO_CUSTODY">
                                    SHURA_CO_CUSTODY (Unilateral Exit)
                                </option>
                                <option value="WADIAH_TRUST">
                                    WADIAH_TRUST (Full Reserve)
                                </option>
                            </select>
                        </label>
                        <label className="space-y-1 text-xs">
                            <span className="text-muted-foreground font-medium">
                                External Anchor Target
                            </span>
                            <select
                                aria-label="External Anchor Target"
                                value={targetChain}
                                onChange={(e) =>
                                    setTargetChain(
                                        e.target.value as CloudAnchorTarget,
                                    )
                                }
                                className="border-border bg-background w-full rounded border px-2.5 py-1.5 font-mono text-xs"
                            >
                                {VALID_ANCHOR_TARGETS.map((t) => (
                                    <option key={t} value={t}>
                                        {t}
                                    </option>
                                ))}
                            </select>
                        </label>
                    </div>
                    <div className="flex flex-wrap items-center gap-4 text-xs">
                        <label className="flex items-center gap-2">
                            <span className="text-muted-foreground">
                                Anchor Cadence (commits):
                            </span>
                            <input
                                type="number"
                                min={1}
                                step={1}
                                value={anchorInterval}
                                onChange={(e) =>
                                    setAnchorInterval(
                                        Math.max(1, Number(e.target.value) || 1),
                                    )
                                }
                                className="border-border bg-background w-24 rounded border px-2 py-1 font-mono text-xs"
                            />
                        </label>
                        <span className="text-muted-foreground font-mono text-[11px]">
                            RPC: <code>{draftManifest.origins.rpcEndpoint}</code>{" "}
                            &bull; Backup:{" "}
                            <code>{draftManifest.anchoring.coldSegmentBackup}</code>
                        </span>
                    </div>
                    <AgentParityPanel spec={paritySpecs.provision} />
                </CardContent>
            </Card>

            {/* 2. Hybrid 3f + 1 BFT Peer-Diversity Checker */}
            <Card className="studio-containment-panel">
                <CardHeader className="pb-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <CardTitle className="flex items-center gap-2 text-base">
                                {bftEvaluation.valid ? (
                                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                                ) : (
                                    <AlertOctagon className="h-4 w-4 text-rose-400" />
                                )}
                                2. Hybrid 3f + 1 BFT Peer-Diversity Checker
                                (Anti-Theater Invariant)
                            </CardTitle>
                            <CardDescription className="text-xs">
                                Rejects any topology where a single cloud
                                operator or infrastructure provider reaches{" "}
                                <code>quorum = floor(2N/3) + 1</code> or retains
                                a Joint-Consensus exit veto.
                            </CardDescription>
                        </div>
                        <div className="flex flex-wrap gap-2">
                            <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={handleLoadCompliantPreset}
                                className="text-xs"
                            >
                                Load 1+3 Multi-Org Set
                            </Button>
                            <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={handleLoadTrapPreset}
                                className="border-rose-500/40 text-xs text-rose-300 hover:bg-rose-500/10"
                            >
                                Test Single-Vendor BFT Trap
                            </Button>
                            <Button
                                type="button"
                                size="sm"
                                disabled={!bftEvaluation.valid}
                                onClick={() => void openIntentForPeers()}
                                className="bg-emerald-600 text-xs text-white hover:bg-emerald-500 disabled:opacity-40"
                            >
                                Apply Hybrid Peers
                            </Button>
                        </div>
                    </div>
                </CardHeader>
                <CardContent className="space-y-4">
                    <div
                        className={`rounded-lg border p-3 text-xs ${
                            bftEvaluation.valid
                                ? "border-emerald-500/30 bg-emerald-950/20 text-emerald-200"
                                : "border-rose-500/40 bg-rose-950/25 text-rose-200"
                        }`}
                    >
                        <div className="flex flex-wrap items-center justify-between gap-2 font-mono">
                            <span>
                                N={bftEvaluation.validatorCount} &bull; f=
                                {bftEvaluation.faultToleranceF} &bull; Quorum=
                                {bftEvaluation.quorumThreshold} &bull; Managed=
                                {bftEvaluation.managedCount} &bull; External=
                                {bftEvaluation.externalCount} &bull; Providers=
                                {bftEvaluation.uniqueProviders}
                            </span>
                            <Badge
                                variant="outline"
                                className={
                                    bftEvaluation.valid
                                        ? "border-emerald-500/40 text-emerald-300"
                                        : "border-rose-500/40 text-rose-300"
                                }
                            >
                                {bftEvaluation.valid
                                    ? "ANTI-THEATER PASS"
                                    : "BLOCKED: SINGLE-VENDOR QUORUM"}
                            </Badge>
                        </div>
                        {!bftEvaluation.valid && (
                            <ul className="mt-2 list-disc space-y-1 pl-5 text-[11px] text-rose-300">
                                {bftEvaluation.errors.map((err, i) => (
                                    <li key={i}>{err}</li>
                                ))}
                            </ul>
                        )}
                    </div>

                    <div className="space-y-2">
                        {validators.map((peer, idx) => (
                            <div
                                key={`${peer.account}-${idx}`}
                                className="border-border flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-zinc-950/60 px-3 py-2 font-mono text-xs"
                            >
                                <div className="flex flex-wrap items-center gap-2">
                                    <Badge
                                        variant="outline"
                                        className={
                                            peer.role === "managed"
                                                ? "border-sky-500/40 text-sky-300"
                                                : "border-emerald-500/40 text-emerald-300"
                                        }
                                    >
                                        {peer.role}
                                    </Badge>
                                    <span className="font-semibold text-zinc-100">
                                        {peer.account}
                                    </span>
                                    <span className="text-zinc-400">
                                        op={peer.operatorId}
                                    </span>
                                    <span className="text-amber-300">
                                        provider={peer.provider}
                                    </span>
                                    <span className="text-zinc-500">
                                        {peer.endpoint}
                                    </span>
                                </div>
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    onClick={() =>
                                        setValidators((prev) =>
                                            prev.filter((_, i) => i !== idx),
                                        )
                                    }
                                    aria-label={`Remove validator ${peer.account}`}
                                    className="h-7 px-2 text-zinc-400 hover:text-rose-400"
                                >
                                    <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                            </div>
                        ))}
                    </div>

                    <div className="grid gap-2 sm:grid-cols-5">
                        <input
                            type="text"
                            placeholder="peer account"
                            value={newPeerAccount}
                            onChange={(e) => setNewPeerAccount(e.target.value)}
                            className="border-border bg-background rounded border px-2 py-1.5 font-mono text-xs"
                        />
                        <input
                            type="text"
                            placeholder="operatorId (unique)"
                            value={newPeerOperator}
                            onChange={(e) => setNewPeerOperator(e.target.value)}
                            className="border-border bg-background rounded border px-2 py-1.5 font-mono text-xs"
                        />
                        <input
                            type="text"
                            placeholder="provider (e.g. scaleway)"
                            value={newPeerProvider}
                            onChange={(e) => setNewPeerProvider(e.target.value)}
                            className="border-border bg-background rounded border px-2 py-1.5 font-mono text-xs"
                        />
                        <input
                            type="url"
                            placeholder="https://val.peer.org"
                            value={newPeerEndpoint}
                            onChange={(e) => setNewPeerEndpoint(e.target.value)}
                            className="border-border bg-background rounded border px-2 py-1.5 font-mono text-xs"
                        />
                        <Button
                            type="button"
                            variant="outline"
                            onClick={handleAddExternalPeer}
                            className="text-xs"
                        >
                            <Plus className="mr-1 h-3.5 w-3.5" />
                            Add External Peer
                        </Button>
                    </div>
                    <AgentParityPanel spec={paritySpecs.peers} />
                </CardContent>
            </Card>

            {/* 3. Live Anchor Timeline & Isolated WebAuthn Origins */}
            <div className="grid gap-6 lg:grid-cols-12">
                <Card className="studio-containment-panel lg:col-span-6">
                    <CardHeader className="pb-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                                <CardTitle className="flex items-center gap-2 text-base">
                                    <GlobeLock className="h-4 w-4 text-emerald-400" />
                                    3. Anchor Timeline &amp; Isolated Origins
                                </CardTitle>
                                <CardDescription className="text-xs">
                                    Consensus-anchored <code>sites</code> TLS
                                    &amp; isolated WebAuthn{" "}
                                    <code>supervisor</code> signing boundaries.
                                </CardDescription>
                            </div>
                            <Button
                                type="button"
                                size="sm"
                                onClick={() =>
                                    void verifyCloudCheckpointAnchor(
                                        targetChain,
                                    ).then((res) => {
                                        if (res.valid) toast.success(res.message);
                                        else toast.error(res.message);
                                    })
                                }
                                className="bg-emerald-600 text-xs text-white hover:bg-emerald-500"
                            >
                                Verify Latest Anchor
                            </Button>
                        </div>
                    </CardHeader>
                    <CardContent className="space-y-4">
                        <div className="border-border space-y-1.5 rounded-lg border bg-zinc-950/60 p-3 font-mono text-xs">
                            <div className="flex justify-between gap-2">
                                <span className="text-zinc-400">
                                    sites Wildcard TLS:
                                </span>
                                <span className="text-emerald-300">
                                    {draftManifest.origins.sitesWildcard}{" "}
                                    (strict CSP)
                                </span>
                            </div>
                            <div className="flex justify-between gap-2">
                                <span className="text-zinc-400">
                                    Isolated WebAuthn:
                                </span>
                                <span className="text-sky-300">
                                    {draftManifest.origins.supervisorOrigin}
                                </span>
                            </div>
                            <div className="flex justify-between gap-2">
                                <span className="text-zinc-400">
                                    Cold Segment Backup:
                                </span>
                                <span className="text-amber-300">
                                    {draftManifest.anchoring.coldSegmentBackup}{" "}
                                    (active)
                                </span>
                            </div>
                        </div>

                        <div className="space-y-2">
                            {cloudAnchorTimeline.map((evt, idx) => (
                                <div
                                    key={`${evt.blockNum}-${idx}`}
                                    className="border-border flex flex-wrap items-center justify-between gap-2 rounded border bg-zinc-950/40 px-3 py-2 font-mono text-[11px]"
                                >
                                    <div className="flex items-center gap-2">
                                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                                        <span className="font-semibold text-zinc-100">
                                            Block #{evt.blockNum}
                                        </span>
                                        <Badge
                                            variant="outline"
                                            className="text-[10px]"
                                        >
                                            {evt.targetChain}
                                        </Badge>
                                    </div>
                                    <div className="text-zinc-400">
                                        root: {evt.stateRoot.slice(0, 12)}… &bull;{" "}
                                        {evt.timestamp}
                                    </div>
                                </div>
                            ))}
                        </div>
                        <AgentParityPanel spec={paritySpecs.anchor} />
                    </CardContent>
                </Card>

                {/* 4. Gasless Sponsor Budget (creds) */}
                <Card className="studio-containment-panel lg:col-span-6">
                    <CardHeader className="pb-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                                <CardTitle className="flex items-center gap-2 text-base">
                                    <Fuel className="h-4 w-4 text-amber-400" />
                                    4. Gasless Sponsor Budget (creds)
                                </CardTitle>
                                <CardDescription className="text-xs">
                                    Deterministic integer quotas compiled to{" "}
                                    <code>creds::configureSponsorPolicy</code>{" "}
                                    with zero speculative gas tokens.
                                </CardDescription>
                            </div>
                            <Button
                                type="button"
                                size="sm"
                                onClick={() => void openIntentForSponsor()}
                                className="bg-emerald-600 text-xs text-white hover:bg-emerald-500"
                            >
                                Apply Sponsor Policy
                            </Button>
                        </div>
                    </CardHeader>
                    <CardContent className="space-y-4">
                        <div className="grid gap-3 sm:grid-cols-3">
                            <label className="space-y-1 text-xs">
                                <span className="text-muted-foreground font-medium">
                                    Sponsor Account
                                </span>
                                <input
                                    type="text"
                                    value={sponsorAccount}
                                    onChange={(e) =>
                                        setSponsorAccount(e.target.value)
                                    }
                                    className="border-border bg-background w-full rounded border px-2 py-1.5 font-mono text-xs"
                                />
                            </label>
                            <label className="space-y-1 text-xs">
                                <span className="text-muted-foreground font-medium">
                                    Max Actions / Day
                                </span>
                                <input
                                    type="number"
                                    min={0}
                                    step={1}
                                    value={maxActionsPerDay}
                                    onChange={(e) =>
                                        setMaxActionsPerDay(
                                            Math.max(
                                                0,
                                                Math.trunc(
                                                    Number(e.target.value) || 0,
                                                ),
                                            ),
                                        )
                                    }
                                    className="border-border bg-background w-full rounded border px-2 py-1.5 font-mono text-xs"
                                />
                            </label>
                            <label className="space-y-1 text-xs">
                                <span className="text-muted-foreground font-medium">
                                    Daily CPU (µs)
                                </span>
                                <input
                                    type="number"
                                    min={0}
                                    step={1000}
                                    value={dailyCpuBudgetUs}
                                    onChange={(e) =>
                                        setDailyCpuBudgetUs(
                                            Math.max(
                                                0,
                                                Math.trunc(
                                                    Number(e.target.value) || 0,
                                                ),
                                            ),
                                        )
                                    }
                                    className="border-border bg-background w-full rounded border px-2 py-1.5 font-mono text-xs"
                                />
                            </label>
                        </div>

                        <div>
                            <div className="text-muted-foreground mb-1.5 text-[11px] font-medium">
                                Allowed Canonical Wasm Services (15-service
                                catalog):
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                                {CANONICAL_SERVICE_LIST.map((slug) => {
                                    const active =
                                        allowedServices.includes(slug);
                                    return (
                                        <button
                                            key={slug}
                                            type="button"
                                            onClick={() =>
                                                toggleServiceInSponsor(slug)
                                            }
                                            className={`rounded px-2 py-0.5 font-mono text-[11px] transition-colors ${
                                                active
                                                    ? "bg-emerald-600 text-white"
                                                    : "bg-muted text-muted-foreground hover:text-foreground"
                                            }`}
                                        >
                                            {slug}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        <AgentParityPanel spec={paritySpecs.sponsor} />
                    </CardContent>
                </Card>
            </div>

            {/* 5. 1-Click Cryptographic Exit to Self-Host */}
            <Card className="studio-containment-panel border-emerald-500/30">
                <CardHeader className="pb-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <CardTitle className="flex items-center gap-2 text-base">
                                <HardDriveDownload className="h-4 w-4 text-emerald-400" />
                                5. 1-Click Cryptographic Exit to Self-Host
                                (muabase.exit_snapshot.v1)
                            </CardTitle>
                            <CardDescription className="text-xs">
                                Export a portable <code>VeriTrie</code> snapshot
                                + <code>veritrie.state_proof.v1</code> +{" "}
                                <code>veritrie.diff_proof.v1</code> +{" "}
                                <code>MUA1</code> checkpoint bundle to restore on
                                self-hosted <code>muanode</code>. Paired with{" "}
                                <code>{custodyMode}</code>, the cloud operator
                                cannot hold state or funds hostage.
                            </CardDescription>
                        </div>
                        <div className="flex flex-wrap gap-2">
                            {lastExitBundle && (
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={handleDownloadExitBundle}
                                    className="text-xs"
                                >
                                    <Download className="mr-1.5 h-3.5 w-3.5" />
                                    Download JSON Bundle
                                </Button>
                            )}
                            <Button
                                type="button"
                                onClick={() => void openIntentForExit()}
                                className="bg-emerald-600 text-xs text-white hover:bg-emerald-500"
                            >
                                <HardDriveDownload className="mr-1.5 h-4 w-4" />
                                Review Intent &amp; Export Snapshot
                            </Button>
                        </div>
                    </div>
                </CardHeader>
                <CardContent className="space-y-4">
                    {lastExitBundle ? (
                        <div className="space-y-3 rounded-lg border border-emerald-500/30 bg-emerald-950/15 p-3">
                            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs">
                                <span className="text-emerald-300">
                                    Verified Exit Snapshot &bull; Block #
                                    {lastExitBundle.blockNum} &bull; stateRoot:{" "}
                                    {String(lastExitBundle.stateRoot).slice(
                                        0,
                                        20,
                                    )}
                                    …
                                </span>
                                <Badge className="bg-emerald-500/20 text-emerald-300">
                                    {lastExitBundle.unilateralExitAction?.reason ||
                                        lastExitBundle.unilateralExitAction
                                            ?.custodyMode}
                                </Badge>
                            </div>
                            <pre className="overflow-x-auto rounded border border-zinc-800 bg-zinc-950 p-2.5 font-mono text-[11px] text-emerald-300">
                                {(
                                    lastExitBundle.selfHostRestore?.commands ||
                                    []
                                ).join("\n")}
                            </pre>
                        </div>
                    ) : (
                        <div className="border-border rounded-lg border bg-zinc-950/50 p-3 text-xs text-zinc-400">
                            Click{" "}
                            <strong className="text-zinc-200">
                                Review Intent &amp; Export Snapshot
                            </strong>{" "}
                            or run the CLI/MCP command below to generate a
                            cryptographically verified exit archive at any time.
                        </div>
                    )}
                    <AgentParityPanel spec={paritySpecs.exit} defaultExpanded />
                </CardContent>
            </Card>

            <ExplicitIntentDrawer
                open={drawerOpen}
                onOpenChange={setDrawerOpen}
                preview={pendingPreview}
                locale={locale}
                isDispatching={isDispatching}
                confirmLabel={
                    pendingPreview
                        ? `Confirm ${pendingPreview.action} (${pendingPreview.custodyMode})`
                        : "Confirm Cloud Action"
                }
                onConfirm={handleConfirmIntent}
            />
        </div>
    );
};
