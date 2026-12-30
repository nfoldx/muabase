import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import {
    Activity,
    ArrowRight,
    CheckCircle2,
    Code2,
    Cpu,
    Database,
    Globe,
    Layers,
    ShieldCheck,
    Sparkles,
    Terminal,
    Zap,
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

import { ExplicitIntentDrawer } from "../components/explicit-intent-drawer";
import { useCloud } from "../context/cloud-context";
import { useStudio, computeSha256Hex } from "../context/studio-context";
import { STUDIO_ENVIRONMENT_PROFILES } from "../lib/studio-cloud";
import { CANONICAL_TERMINOLOGY, STUDIO_TABLES } from "../lib/studio-data";
import {
    buildStudioIntentPreview,
    type StudioIntentPreview,
} from "../lib/studio-invariants";

export const OverviewPage: React.FC = () => {
    const navigate = useNavigate();
    const {
        locale,
        toggleLocale,
        term,
        tables,
        events,
        environmentProfile,
        executeStudioAction,
        activeAccount,
        connectionStatus,
        latencyMs,
    } = useStudio();
    const { cloudManifest, cloudAnchorTimeline } = useCloud();
    const activeProfileMeta =
        STUDIO_ENVIRONMENT_PROFILES.find((p) => p.id === environmentProfile) ??
        STUDIO_ENVIRONMENT_PROFILES[0];
    const latestAnchor = cloudAnchorTimeline[0] ?? null;

    const [intentOpen, setIntentOpen] = useState(false);
    const [pendingVertical, setPendingVertical] = useState<
        "pickle" | "beli" | null
    >(null);
    const [intentPreview, setIntentPreview] =
        useState<StudioIntentPreview | null>(null);
    const [dispatchingIntent, setDispatchingIntent] = useState(false);

    const totalRows = Object.values(tables).reduce(
        (acc, r) => acc + r.length,
        0,
    );

    const dispatchGatedVertical = async (
        vertical: "pickle" | "beli",
        preview: StudioIntentPreview,
    ) => {
        setDispatchingIntent(true);
        try {
            if (vertical === "pickle") {
                const hash = await computeSha256Hex(
                    `pickle-precondition-${Date.now()}`,
                );
                const res = await executeStudioAction("lease", "createLease", {
                    lessor: "asset-owner",
                    tokenId: 1042,
                    durationSec: 4 * 86400,
                    grossPayment: { value: 1800000 },
                    paymentTokenId: 1,
                    preConditionEvidenceHash: hash,
                    charitySinkAccount: "charity",
                    intentHash: preview.intentHash,
                });
                await executeStudioAction("payrails", "generateSplitIntent", {
                    leaseId: 104,
                    railType: "stripe_connect",
                    grossAmountCents: 18000,
                    lenderAccount: "asset-owner",
                    intentHash: preview.intentHash,
                });
                toast.success("1-Tap Rental Checkout Confirmed", {
                    description: res.message,
                });
            } else {
                const hash = await computeSha256Hex(`pos-receipt-${Date.now()}`);
                await executeStudioAction("staged-tx", "proposeEvidenceAttestation", {
                    namespace: "dining-guild",
                    subjectDigest: hash,
                    requiredDomain: "verified-diner",
                    witnessQuorum: 2,
                });
                await executeStudioAction("evals", "recordPairwiseVote", {
                    roundId: 1,
                    winnerDigest:
                        "0x1111111111111111111111111111111111111111111111111111111111111111",
                    loserDigest:
                        "0x2222222222222222222222222222222222222222222222222222222222222222",
                    evidenceDigest: hash,
                });
                const res = await executeStudioAction(
                    "payrails",
                    "generateSplitIntent",
                    {
                        leaseId: 201,
                        railType: "stripe_connect",
                        grossAmountCents: 20000,
                        lenderAccount: "host-chef",
                        saasFeeBps: 300,
                        riskPoolFeeBps: 400,
                        intentHash: preview.intentHash,
                    },
                );
                toast.success("Dining Condorcet Vote & 93/4/3 Supper-Club Split Confirmed", {
                    description: res.message,
                });
            }
            setIntentOpen(false);
        } finally {
            setDispatchingIntent(false);
        }
    };

    const runVerticalWorkflow = async (
        vertical: "pickle" | "beli" | "mizan" | "irfan",
    ) => {
        if (vertical === "pickle") {
            const preview = await buildStudioIntentPreview({
                service: "lease",
                action: "createLease+generateSplitIntent",
                custodyMode: "SELF_CUSTODY",
                reversibility: "REVERSIBLE",
                params: {
                    lessor: "asset-owner",
                    tokenId: 1042,
                    grossAmountCents: 18000,
                    saasFeeBps: 300,
                    riskPoolFeeBps: 400,
                    charitySinkAccount: "charity",
                },
                flows: [
                    { label: "Lender Payout (93%)", from: activeAccount.account, to: "asset-owner", amount: "$167.40" },
                    { label: "Mutual Risk Pool (4%)", from: activeAccount.account, to: "riskpool", amount: "$7.20" },
                    { label: "Platform SaaS Fee (3% <= 5% cap)", from: activeAccount.account, to: "payrails", amount: "$5.40" },
                ],
                systemGuarantees: [
                    "Platform SaaS fee hard-capped at <= 500 bps (5%) in deterministic Wasm.",
                    "Punitive late surcharges route 100% to 'charity' — never operator profit.",
                ],
                userChoices: [
                    "Book 4-day rental for token #1042 at $180.00 gross via 1 atomic Passkey confirmation.",
                ],
            });
            setPendingVertical("pickle");
            setIntentPreview(preview);
            setIntentOpen(true);
            return;
        } else if (vertical === "beli") {
            const preview = await buildStudioIntentPreview({
                service: "evals",
                action: "recordPairwiseVote+supperClubSplit",
                custodyMode: "SELF_CUSTODY",
                reversibility: "REVERSIBLE",
                params: {
                    namespace: "dining-guild",
                    hostAccount: "host-chef",
                    seats: 2,
                    grossAmountCents: 20000,
                    saasFeeBps: 300,
                    riskPoolFeeBps: 400,
                },
                flows: [
                    { label: "Host Chef Payout (93%)", from: activeAccount.account, to: "host-chef", amount: "$186.00" },
                    { label: "Shared Protection Pool (4%)", from: activeAccount.account, to: "riskpool", amount: "$8.00" },
                    { label: "Dining App Fee (3% <= 5% cap)", from: activeAccount.account, to: "payrails", amount: "$6.00" },
                ],
                systemGuarantees: [
                    "Condorcet venue rankings operate on 32-byte artifact digests only — humans are never numerically scored.",
                    "No-show punitive surcharges route 100% to food-rescue 'charity'; real prep cost reimburses the chef.",
                ],
                userChoices: [
                    "Record verified Condorcet dining ballot and confirm 2-seat supper-club booking ($200.00 gross).",
                ],
            });
            setPendingVertical("beli");
            setIntentPreview(preview);
            setIntentOpen(true);
            return;
        } else if (vertical === "mizan") {
            const hash = await computeSha256Hex(`solar-series-${Date.now()}`);
            const appraiserHash = await computeSha256Hex(
                `appraiser-${Date.now()}`,
            );
            const res = await executeStudioAction(
                "tokens",
                "configureAssetPool",
                {
                    config: {
                        tokenId: Math.floor(2100 + Math.random() * 800),
                        title: "Queens Workforce Solar Co-Op Series",
                        legalWrapperHash: hash,
                        maxHolders: 150,
                        requiredDomainBadge: "solar-operator",
                        appraiserAccount: "asset-owner",
                        appraiserAttestationHash: appraiserHash,
                        tangibleRatioBps: 10000,
                        priorityWindowSec: 86400,
                        custodianAccount: "custody",
                        custodianFeeBps: 0,
                        charitySinkAccount: "charity",
                    },
                },
            );
            toast.success("MizanVest Cooperative Asset Pool Configured", {
                description: res.message,
            });
        } else {
            const res = await executeStudioAction(
                "netting",
                "executeBilateralNetting",
                {
                    invoice1Id: 601,
                    invoice2Id: 602,
                    clearedAmountUsd4: 35000000,
                },
            );
            toast.success("Zero-Fee Multilateral Invoice Netting Executed", {
                description: res.message,
            });
        }
    };

    const quickstarts = [
        {
            id: "pickle" as const,
            title: "P2P Luxury Rental (Pickle Competitor)",
            badge: "lease + payrails",
            description:
                "Preview IntentPreview & execute a 4-day rental checkout with autonomous 93% owner / 4% mutual risk pool / 3% SaaS split and charity sink routing.",
            cta: "Preview & Simulate Rental",
        },
        {
            id: "beli" as const,
            title: "Verified Dining & Supper Clubs (Beli Competitor)",
            badge: "evals + groups + payrails",
            description:
                "Preview IntentPreview, hash a receipt (2-witness gate), cast a Condorcet dining ballot, and confirm a 93/4/3 supper-club booking.",
            cta: "Preview & Simulate Dining",
        },
        {
            id: "mizan" as const,
            title: "Real Estate & Solar Co-Op (MizanVest)",
            badge: "tokens + yields",
            description:
                "Configure a 100% tangible asset pool (>= 5100 bps invariant) with 24h co-owner ROFR and endowment principal preservation lock.",
            cta: "Register Co-Op Asset Series",
        },
        {
            id: "irfan" as const,
            title: "B2B Trade Clearinghouse (Netting)",
            badge: "netting",
            description:
                "Extinguish reciprocal B2B trade invoices algorithmically with $0 bank wire fees or interest-bearing factoring.",
            cta: "Execute Bilateral Netting",
        },
    ];

    return (
        <div className="mx-auto max-w-7xl space-y-6">
            <ExplicitIntentDrawer
                open={intentOpen}
                onOpenChange={setIntentOpen}
                preview={intentPreview}
                locale={locale}
                isDispatching={dispatchingIntent}
                confirmLabel={
                    pendingVertical === "beli"
                        ? "Confirm Dining Ballot & 93/4/3 Split"
                        : "Confirm 1-Tap Rental Checkout"
                }
                onConfirm={(preview) => {
                    if (pendingVertical) {
                        return dispatchGatedVertical(pendingVertical, preview);
                    }
                }}
            />

            {/* Deployment Identity & Telemetry Strip (Maincloud-inspired, local + cloud parity) */}
            <div className="border-border bg-card/60 flex flex-col justify-between gap-3 rounded-xl border px-4 py-3 lg:flex-row lg:items-center">
                <div className="flex flex-wrap items-center gap-2.5">
                    <span
                        className={`flex h-2.5 w-2.5 shrink-0 rounded-full ${
                            connectionStatus === "live"
                                ? "bg-emerald-400 shadow-[0_0_8px_#34d399]"
                                : "bg-sky-400 shadow-[0_0_8px_#38bdf8]"
                        }`}
                    />
                    <span className="font-mono text-sm font-semibold text-zinc-100">
                        {cloudManifest.projectSlug}
                    </span>
                    <Badge
                        variant="outline"
                        className="border-emerald-500/40 bg-emerald-500/10 font-mono text-[10px] text-emerald-300"
                    >
                        {connectionStatus === "live"
                            ? `Running · ${latencyMs ?? 0.2} ms`
                            : "Sandbox"}
                    </Badge>
                    <Badge
                        variant="outline"
                        className="border-sky-500/40 bg-sky-500/10 font-mono text-[10px] text-sky-300"
                    >
                        {activeProfileMeta.executionMode} ({activeProfileMeta.hosting})
                    </Badge>
                    <Badge
                        variant="outline"
                        className="border-amber-500/30 bg-amber-500/10 font-mono text-[10px] text-amber-300"
                    >
                        {cloudManifest.custodyMode}
                    </Badge>
                </div>

                <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-zinc-400">
                    <span>
                        <strong className="text-zinc-100">{STUDIO_TABLES.length}</strong>{" "}
                        tables
                    </span>
                    <span>
                        <strong className="text-zinc-100">{totalRows}</strong> rows
                    </span>
                    <span>
                        <strong className="text-zinc-100">{events.length}</strong>{" "}
                        events
                    </span>
                    {latestAnchor && (
                        <button
                            type="button"
                            onClick={() => navigate("/cloud")}
                            className="border-border bg-muted/40 hover:border-emerald-500/40 flex items-center gap-1.5 rounded border px-2 py-0.5 text-[10px] text-emerald-300 transition-colors"
                            title="Inspect verified checkpoint anchor & portable exit snapshot"
                        >
                            <span>Anchor #{latestAnchor.blockNum}</span>
                            <span className="text-zinc-400">
                                {latestAnchor.stateRoot.slice(0, 10)}…
                            </span>
                        </button>
                    )}
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => navigate("/sql")}
                        className="h-7 px-2.5 text-[11px]"
                    >
                        Live SQL
                    </Button>
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => navigate("/cloud")}
                        className="h-7 px-2.5 text-[11px]"
                    >
                        Deploy &amp; Exit
                    </Button>
                </div>
            </div>

            {/* Hero Banner */}
            <div className="border-border relative overflow-hidden rounded-xl border bg-gradient-to-br from-emerald-950/40 via-zinc-900/90 to-zinc-950 p-6">
                <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
                    <div className="space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                            <Badge className="bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30">
                                SpacetimeDB Speed + Supabase Ergonomics + Cryptographic Truth
                            </Badge>
                            <Badge variant="outline" className="font-mono text-xs">
                                Active Locale: {locale}
                            </Badge>
                        </div>
                        <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">
                            Muabase Studio Console
                        </h1>
                        <p className="text-muted-foreground max-w-3xl text-sm">
                            Inspect verifiable <code className="text-foreground">VeriTrie</code>{" "}
                            tables, run reactive <code className="text-emerald-400">Live SQL</code>,{" "}
                            dispatch canonical WebAssembly reducers, monitor{" "}
                            <code className="text-amber-300">mua-edge</code> Stripe webhooks &amp;{" "}
                            <code className="text-zinc-300">OPAQUE</code> presence, and export zero-middleware SDK hooks.
                        </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5">
                        <Button
                            onClick={() => navigate("/sql")}
                            className="bg-emerald-600 text-white hover:bg-emerald-500"
                        >
                            <Terminal className="mr-1.5 h-4 w-4" />
                            Live SQL Workbench
                        </Button>
                        <Button
                            variant="outline"
                            onClick={() => navigate("/tables")}
                        >
                            <Database className="mr-1.5 h-4 w-4" />
                            Explore Tables
                        </Button>
                        <Button
                            variant="outline"
                            onClick={() => navigate("/edge")}
                        >
                            <Activity className="mr-1.5 h-4 w-4 text-amber-400" />
                            Edge &amp; Webhooks
                        </Button>
                        <Button
                            variant="outline"
                            onClick={() => navigate("/agents")}
                            className="border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"
                        >
                            <Sparkles className="mr-1.5 h-4 w-4" />
                            Connect Agents (MCP)
                        </Button>
                    </div>
                </div>
            </div>

            {/* Top Telemetry Cards */}
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <Card className="studio-containment-panel">
                    <CardHeader className="pb-2">
                        <CardDescription className="flex items-center justify-between text-xs">
                            <span>VeriTrie Storage Engine</span>
                            <Cpu className="h-4 w-4 text-emerald-400" />
                        </CardDescription>
                        <CardTitle className="font-mono text-2xl">
                            {connectionStatus === "live"
                                ? `${latencyMs ?? 0.2} ms`
                                : "Sandbox"}
                        </CardTitle>
                    </CardHeader>
                    <CardContent className="text-muted-foreground text-xs">
                        {connectionStatus === "live"
                            ? "Live muanode connected across "
                            : "Local VeriTrie sandbox with "}
                        <strong className="text-foreground">{totalRows}</strong>{" "}
                        indexed rows in {STUDIO_TABLES.length} tables.
                    </CardContent>
                </Card>

                <Card className="studio-containment-panel">
                    <CardHeader className="pb-2">
                        <CardDescription className="flex items-center justify-between text-xs">
                            <span>{term("lease")} Split</span>
                            <Zap className="h-4 w-4 text-amber-400" />
                        </CardDescription>
                        <CardTitle className="font-mono text-2xl text-emerald-400">
                            93% / 4% / 3%
                        </CardTitle>
                    </CardHeader>
                    <CardContent className="text-muted-foreground text-xs">
                        93% Creator/Owner, 4% {term("risk_pool")}, 3% SaaS
                        (0% fee on Zakat Tamlik).
                    </CardContent>
                </Card>

                <Card className="studio-containment-panel">
                    <CardHeader className="pb-2">
                        <CardDescription className="flex items-center justify-between text-xs">
                            <span>{term("tangible_floor")}</span>
                            <ShieldCheck className="h-4 w-4 text-blue-400" />
                        </CardDescription>
                        <CardTitle className="font-mono text-2xl">
                            &ge; 5,100 bps
                        </CardTitle>
                    </CardHeader>
                    <CardContent className="text-muted-foreground text-xs">
                        Enforces 51% minimum physical backing; halts non-par debt
                        speculation.
                    </CardContent>
                </Card>

                <Card className="studio-containment-panel">
                    <CardHeader className="pb-2">
                        <CardDescription className="flex items-center justify-between text-xs">
                            <span>Dual-Locale Presentation</span>
                            <Globe className="h-4 w-4 text-purple-400" />
                        </CardDescription>
                        <CardTitle className="font-mono text-xl">
                            {locale === "institutional"
                                ? "Institutional"
                                : "Fiqh al-Mu‘amalat"}
                        </CardTitle>
                    </CardHeader>
                    <CardContent className="flex items-center justify-between text-xs">
                        <span className="text-muted-foreground">
                            {CANONICAL_TERMINOLOGY.length} canonical keys mapped
                        </span>
                        <button
                            type="button"
                            onClick={toggleLocale}
                            className="text-emerald-400 underline hover:text-emerald-300"
                        >
                            Switch locale
                        </button>
                    </CardContent>
                </Card>
            </div>

            {/* 1-Click Vertical Reference Simulators */}
            <div className="space-y-3">
                <div className="flex items-center justify-between">
                    <div>
                        <h2 className="flex items-center gap-2 text-base font-semibold">
                            <Sparkles className="h-4 w-4 text-emerald-400" />
                            1-Click Live Protocol Workflows
                        </h2>
                        <p className="text-muted-foreground text-xs">
                            Test end-to-end state transitions directly in Studio
                            and watch the{" "}
                            <code className="text-foreground">VeriTrie</code>{" "}
                            tables and event stream update in real time.
                        </p>
                    </div>
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => navigate("/sdk")}
                        className="text-xs"
                    >
                        <Code2 className="mr-1.5 h-3.5 w-3.5" />
                        View SDK Code
                    </Button>
                </div>

                <div className="grid gap-4 md:grid-cols-2">
                    {quickstarts.map((item) => (
                        <Card
                            key={item.id}
                            className="border-border/80 hover:border-emerald-500/40 flex flex-col justify-between transition-colors"
                        >
                            <CardHeader className="pb-3">
                                <div className="flex items-center justify-between gap-2">
                                    <CardTitle className="text-sm font-semibold">
                                        {item.title}
                                    </CardTitle>
                                    <Badge
                                        variant="secondary"
                                        className="font-mono text-[10px]"
                                    >
                                        {item.badge}
                                    </Badge>
                                </div>
                                <CardDescription className="text-xs leading-relaxed">
                                    {item.description}
                                </CardDescription>
                            </CardHeader>
                            <CardContent className="pt-0">
                                <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => runVerticalWorkflow(item.id)}
                                    className="w-full justify-between border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-300 hover:bg-emerald-500/20"
                                >
                                    <span className="flex items-center gap-1.5">
                                        <CheckCircle2 className="h-3.5 w-3.5" />
                                        {item.cta}
                                    </span>
                                    <ArrowRight className="h-3.5 w-3.5" />
                                </Button>
                            </CardContent>
                        </Card>
                    ))}
                </div>
            </div>

            {/* Canonical Wasm Services & Tables Directory */}
            <div className="space-y-3">
                <div className="flex items-center justify-between">
                    <div>
                        <h2 className="flex items-center gap-2 text-base font-semibold">
                            <Layers className="h-4 w-4 text-emerald-400" />
                            Canonical Wasm Services &amp; VeriTrie Tables
                        </h2>
                        <p className="text-muted-foreground text-xs">
                            Click any table to inspect live rows, filter records,
                            or run GraphQL subscriptions.
                        </p>
                    </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    {STUDIO_TABLES.map((tbl) => {
                        const rowCount = (tables[tbl.id] || []).length;
                        return (
                            <div
                                key={tbl.id}
                                onClick={() =>
                                    navigate(`/tables?table=${tbl.id}`)
                                }
                                className="border-border bg-card/60 hover:border-emerald-500/50 group flex cursor-pointer flex-col justify-between rounded-lg border p-3.5 transition-all"
                            >
                                <div className="space-y-1.5">
                                    <div className="flex items-center justify-between">
                                        <Badge
                                            variant="outline"
                                            className="font-mono text-[10px] text-emerald-400"
                                        >
                                            &quot;{tbl.service}&quot;
                                        </Badge>
                                        <span className="text-muted-foreground font-mono text-[11px]">
                                            {rowCount} rows
                                        </span>
                                    </div>
                                    <h3 className="font-mono text-sm font-semibold group-hover:text-emerald-400">
                                        {tbl.tableName}
                                    </h3>
                                    <p className="text-xs font-medium text-amber-300/90">
                                        {term(tbl.canonicalKey)}
                                    </p>
                                    <p className="text-muted-foreground line-clamp-2 text-[11px]">
                                        {tbl.description}
                                    </p>
                                </div>
                                <div className="mt-3 flex items-center justify-between border-t border-white/5 pt-2 text-[11px]">
                                    <span className="text-muted-foreground font-mono">
                                        PK: {tbl.primaryKey}
                                    </span>
                                    <span className="flex items-center gap-1 text-emerald-400">
                                        Open Table
                                        <ArrowRight className="h-3 w-3" />
                                    </span>
                                </div>
                            </div>
                        );
                    })}
                </div>
            </div>
        </div>
    );
};
