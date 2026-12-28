import React, { useMemo, useState } from "react";
import { toast } from "sonner";
import {
    Activity,
    CheckCircle2,
    Copy,
    Eye,
    FileCheck2,
    Radio,
    ShieldAlert,
    ShieldCheck,
    Upload,
    Webhook,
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
import { computeSha256Hex, useStudio } from "../context/studio-context";

interface InboundReceipt {
    id: string;
    providerId: string;
    signatureScheme: string;
    targetAction: string;
    settlementProofHash: string;
    trustTier: "ATTESTED";
    receivedAt: string;
}

interface PresencePeer {
    memberId: string;
    room: string;
    cursor: string;
    trustTier: "OPAQUE";
    ephemeral: true;
    verifiable: false;
}

const INITIAL_RECEIPTS: InboundReceipt[] = [
    {
        id: "rcpt_stripe_9343_01",
        providerId: "stripe-connect",
        signatureScheme: "stripe-v1",
        targetAction: "payrails::confirmSettlement",
        settlementProofHash:
            "0x7f4c9a2e8b10d3f5a6c7e90123456789abcdef0123456789abcdef0123456789",
        trustTier: "ATTESTED",
        receivedAt: "2m ago",
    },
    {
        id: "rcpt_stripe_9343_02",
        providerId: "stripe-connect",
        signatureScheme: "stripe-v1",
        targetAction: "payrails::confirmSettlement",
        settlementProofHash:
            "0x3a91e04b7c22d8f11234567890abcdef1234567890abcdef1234567890abcdef",
        trustTier: "ATTESTED",
        receivedAt: "9m ago",
    },
];

const INITIAL_PEERS: PresencePeer[] = [
    {
        memberId: "alice-foodie",
        room: "nyc-halal-guide",
        cursor: "section:ramen · line 14",
        trustTier: "OPAQUE",
        ephemeral: true,
        verifiable: false,
    },
    {
        memberId: "omar-critic",
        room: "nyc-halal-guide",
        cursor: "section:late-night · line 4",
        trustTier: "OPAQUE",
        ephemeral: true,
        verifiable: false,
    },
];

export const EdgeConsolePage: React.FC = () => {
    const { endpoint, transport, activeAccount } = useStudio();
    const edgeUrl = useMemo(() => {
        if (endpoint.startsWith("sandbox://")) return "http://127.0.0.1:8085";
        return endpoint.replace(":8080", ":8085");
    }, [endpoint]);

    const [receipts, setReceipts] = useState<InboundReceipt[]>(INITIAL_RECEIPTS);
    const [peers, setPeers] = useState<PresencePeer[]>(INITIAL_PEERS);
    const [blobName, setBlobName] = useState<string>("tatiana-short-rib.webp");
    const [blobFingerprint, setBlobFingerprint] = useState<string>("");
    const [activeRoom, setActiveRoom] = useState<string>("nyc-halal-guide");

    const simulateStripeWebhook = async () => {
        const proofHash = await computeSha256Hex(
            `stripe-connect:confirmSettlement:${Date.now()}`,
        );
        const next: InboundReceipt = {
            id: `rcpt_stripe_${String(receipts.length + 1).padStart(2, "0")}`,
            providerId: "stripe-connect",
            signatureScheme: "stripe-v1",
            targetAction: "payrails::confirmSettlement",
            settlementProofHash: proofHash,
            trustTier: "ATTESTED",
            receivedAt: "just now",
        };
        setReceipts((prev) => [next, ...prev]);
        toast.success("Stripe Connect Webhook Verified (ATTESTED)", {
            description: `Emitted 32-byte settlementProofHash -> payrails::confirmSettlement`,
        });
    };

    const simulatePresignBlob = async () => {
        const digest = await computeSha256Hex(
            `edge-presign:${blobName}:${Date.now()}`,
        );
        setBlobFingerprint(digest);
        toast.success("SHA-256 Blob Commitment Ready", {
            description: `${blobName} bound to ${digest.slice(0, 16)}… for R2/S3/Supabase Storage`,
        });
    };

    const simulatePresencePing = () => {
        setPeers((prev) => [
            {
                memberId: activeAccount.account,
                room: activeRoom,
                cursor: `editing:${Math.floor(Math.random() * 40) + 1}`,
                trustTier: "OPAQUE",
                ephemeral: true,
                verifiable: false,
            },
            ...prev.filter((p) => p.memberId !== activeAccount.account),
        ]);
        toast.info("OPAQUE Presence Frame Broadcast", {
            description: `Room "${activeRoom}" — ephemeral, non-verifiable, zero CowArt contention.`,
        });
    };

    const stripeRegisterCurl = `curl -X POST "${edgeUrl}/edge/webhooks/inbound/providers" \\
  -H "Content-Type: application/json" \\
  -d '{
    "providerId": "stripe-connect",
    "signingSecret": "whsec_your_stripe_signing_secret",
    "signatureScheme": "stripe-v1",
    "targetService": "payrails",
    "targetAction": "confirmSettlement",
    "replayWindowSec": 300
  }'`;

    const paritySpec = useMemo(
        () => ({
            title: "mua-edge Dev Server & Webhook Bridge Parity",
            cli: `mua dev --mode dev --port 8080 --edge-port 8085 --endpoint ${endpoint.startsWith("sandbox://") ? "http://localhost:8080" : endpoint} --transport ${transport} --dry-run --json`,
            mcpTool: "muabase_health",
            mcpArgs: {
                endpoint: endpoint.startsWith("sandbox://")
                    ? "http://localhost:8080"
                    : endpoint,
            },
        }),
        [endpoint, transport],
    );

    const copyText = async (label: string, text: string) => {
        try {
            await navigator.clipboard.writeText(text);
            toast.success(`Copied ${label}`);
        } catch {
            toast.error("Clipboard unavailable in this browser context");
        }
    };

    return (
        <div className="space-y-4">
            {/* Header with explicit trust-tier posture */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <div className="flex flex-wrap items-center gap-2">
                        <h1 className="text-xl font-bold tracking-tight">
                            mua-edge &amp; Realtime Console
                        </h1>
                        <Badge
                            variant="outline"
                            className="border-amber-500/40 bg-amber-500/10 font-mono text-[10px] text-amber-300"
                        >
                            ATTESTED Webhooks
                        </Badge>
                        <Badge
                            variant="outline"
                            className="border-sky-500/40 bg-sky-500/10 font-mono text-[10px] text-sky-300"
                        >
                            FALSIFIABLE Presign
                        </Badge>
                        <Badge
                            variant="outline"
                            className="border-zinc-500/40 bg-zinc-500/15 font-mono text-[10px] text-zinc-300"
                        >
                            OPAQUE Presence
                        </Badge>
                    </div>
                    <p className="text-muted-foreground mt-1 text-xs">
                        Replaces Supabase Edge Functions, Storage signing, and Realtime Presence — with explicit trust-tier boundaries so transient edge traffic never impersonates{" "}
                        <code className="font-mono text-emerald-300">VERIFIABLE</code> ledger state.
                    </p>
                </div>
                <div className="border-border rounded-md border bg-zinc-950/70 px-3 py-1.5 font-mono text-xs text-zinc-300">
                    Edge URL: <span className="text-sky-300">{edgeUrl}</span>
                </div>
            </div>

            {/* 3-Column SpacetimeDB-style dense cards */}
            <div className="grid gap-4 lg:grid-cols-3">
                {/* 1. Inbound Stripe Webhooks (ATTESTED) */}
                <Card className="border-border bg-card/60 lg:col-span-2">
                    <CardHeader className="flex flex-row items-center justify-between gap-2 pb-3">
                        <div>
                            <CardTitle className="flex items-center gap-2 text-sm">
                                <Webhook className="h-4 w-4 text-amber-400" />
                                Inbound Webhooks (Zero-Server Stripe Connect)
                            </CardTitle>
                            <CardDescription className="mt-0.5 text-xs">
                                Verifies <code className="font-mono">stripe-v1</code> signatures &amp; replay windows, then emits zero-PII{" "}
                                <code className="font-mono">ATTESTED</code> settlement proofs to{" "}
                                <code className="font-mono">payrails::confirmSettlement</code>.
                            </CardDescription>
                        </div>
                        <Button
                            size="sm"
                            className="h-7 gap-1 bg-amber-600 text-xs text-white hover:bg-amber-500"
                            onClick={() => void simulateStripeWebhook()}
                        >
                            <Activity className="h-3.5 w-3.5" />
                            Simulate Stripe Event
                        </Button>
                    </CardHeader>
                    <CardContent className="space-y-3">
                        <div className="space-y-1.5">
                            {receipts.map((rcpt) => (
                                <div
                                    key={rcpt.id}
                                    className="border-border flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-zinc-950/70 px-3 py-2 font-mono text-xs"
                                >
                                    <div className="flex items-center gap-2">
                                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                                        <span className="font-semibold text-zinc-100">
                                            {rcpt.providerId}
                                        </span>
                                        <Badge
                                            variant="outline"
                                            className="border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-300"
                                        >
                                            {rcpt.trustTier}
                                        </Badge>
                                        <span className="text-zinc-400">
                                            → {rcpt.targetAction}
                                        </span>
                                    </div>
                                    <div className="flex items-center gap-2 text-[11px] text-zinc-400">
                                        <span className="text-sky-300" title={rcpt.settlementProofHash}>
                                            {rcpt.settlementProofHash.slice(0, 14)}…
                                        </span>
                                        <span>{rcpt.receivedAt}</span>
                                    </div>
                                </div>
                            ))}
                        </div>

                        <div className="relative">
                            <Button
                                size="sm"
                                variant="outline"
                                className="absolute right-2 top-2 h-6 gap-1 text-[10px]"
                                onClick={() => void copyText("Stripe webhook registration curl", stripeRegisterCurl)}
                            >
                                <Copy className="h-3 w-3" />
                                Copy curl
                            </Button>
                            <pre className="overflow-x-auto rounded-lg bg-zinc-950 p-3 font-mono text-[11px] leading-relaxed text-zinc-300">
                                {stripeRegisterCurl}
                            </pre>
                        </div>
                    </CardContent>
                </Card>

                {/* 2. Verified Blob Presign (/edge/presign) */}
                <Card className="border-border bg-card/60">
                    <CardHeader className="pb-3">
                        <CardTitle className="flex items-center gap-2 text-sm">
                            <Upload className="h-4 w-4 text-sky-400" />
                            Verified Media Presign
                        </CardTitle>
                        <CardDescription className="text-xs">
                            Keep photos fast on R2, S3, or Supabase Storage while binding SHA-256 commitments via{" "}
                            <code className="font-mono">/edge/presign</code>.
                        </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-3">
                        <div className="space-y-1.5">
                            <label className="text-muted-foreground text-[11px] font-medium">
                                Dish / Listing Asset Filename
                            </label>
                            <input
                                type="text"
                                value={blobName}
                                onChange={(e) => setBlobName(e.target.value)}
                                className="border-border w-full rounded-md border bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-zinc-100 focus:outline-none"
                            />
                        </div>
                        <Button
                            size="sm"
                            variant="outline"
                            className="w-full gap-1.5 text-xs"
                            onClick={() => void simulatePresignBlob()}
                        >
                            <FileCheck2 className="h-3.5 w-3.5 text-sky-400" />
                            Compute SHA-256 &amp; Presign PUT
                        </Button>
                        {blobFingerprint && (
                            <div className="border-border rounded-lg border bg-zinc-950/80 p-2.5 font-mono text-[11px]">
                                <div className="flex items-center justify-between text-sky-300">
                                    <span>x-amz-content-sha256</span>
                                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                                </div>
                                <div className="mt-1 break-all text-zinc-300">
                                    {blobFingerprint}
                                </div>
                            </div>
                        )}
                    </CardContent>
                </Card>
            </div>

            {/* 3. OPAQUE Realtime Presence */}
            <Card className="border-border bg-card/60">
                <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-3">
                    <div>
                        <CardTitle className="flex items-center gap-2 text-sm">
                            <Radio className="h-4 w-4 text-zinc-300" />
                            OPAQUE Collaborative Presence (Ephemeral WebSocket)
                        </CardTitle>
                        <CardDescription className="text-xs">
                            Live co-editor cursors for shared city guides — explicitly tagged{" "}
                            <code className="font-mono text-zinc-300">
                                {"{ ephemeral: true, verifiable: false, trustTier: \"OPAQUE\" }"}
                            </code>{" "}
                            so transient presence never contends with CowArt.
                        </CardDescription>
                    </div>
                    <div className="flex items-center gap-2">
                        <input
                            type="text"
                            aria-label="Presence Room"
                            value={activeRoom}
                            onChange={(e) => setActiveRoom(e.target.value)}
                            className="border-border w-40 rounded-md border bg-zinc-950 px-2 py-1 font-mono text-xs text-zinc-200 focus:outline-none"
                        />
                        <Button
                            size="sm"
                            variant="outline"
                            className="h-7 gap-1 text-xs"
                            onClick={simulatePresencePing}
                        >
                            <Eye className="h-3.5 w-3.5" />
                            Broadcast Cursor
                        </Button>
                    </div>
                </CardHeader>
                <CardContent className="space-y-3">
                    <div className="grid gap-2 md:grid-cols-3">
                        {peers.map((peer) => (
                            <div
                                key={`${peer.room}-${peer.memberId}`}
                                className="border-border flex items-center justify-between rounded-lg border bg-zinc-950/70 px-3 py-2 font-mono text-xs"
                            >
                                <div>
                                    <div className="font-semibold text-zinc-100">
                                        @{peer.memberId}
                                    </div>
                                    <div className="text-[11px] text-zinc-400">
                                        {peer.room} · {peer.cursor}
                                    </div>
                                </div>
                                <Badge
                                    variant="outline"
                                    className="border-zinc-600 bg-zinc-900 text-[10px] text-zinc-300"
                                >
                                    OPAQUE
                                </Badge>
                            </div>
                        ))}
                    </div>
                    <div className="flex items-center gap-2 rounded-md border border-zinc-800 bg-zinc-950/60 px-3 py-2 text-[11px] text-zinc-400">
                        <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                        <span>
                            Endpoint:{" "}
                            <code className="font-mono text-zinc-200">
                                ws://127.0.0.1:8085/edge/realtime/ws?room={activeRoom}&amp;memberId={activeAccount.account}
                            </code>
                        </span>
                    </div>
                </CardContent>
            </Card>

            <AgentParityPanel spec={paritySpec} />
        </div>
    );
};
