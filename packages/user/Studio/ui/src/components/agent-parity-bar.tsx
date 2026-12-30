import React, { useState } from "react";
import { toast } from "sonner";
import {
    Bot,
    CheckCircle2,
    ChevronDown,
    ChevronUp,
    Copy,
    Terminal,
} from "lucide-react";

import { Badge } from "@shared/shadcn/ui/badge";
import { Button } from "@shared/shadcn/ui/button";
import {
    Sheet,
    SheetContent,
    SheetDescription,
    SheetHeader,
    SheetTitle,
} from "@shared/shadcn/ui/sheet";

import {
    buildCloudPanelParitySpecs,
    buildStudioRouteParitySpec,
    type AgentParityCommandSpec,
} from "../lib/studio-cloud";
import { useCloud } from "../context/cloud-context";
import { useStudio } from "../context/studio-context";

export const AgentParityPanel: React.FC<{
    spec: AgentParityCommandSpec;
    defaultExpanded?: boolean;
}> = ({ spec, defaultExpanded = false }) => {
    const [expanded, setExpanded] = useState<boolean>(defaultExpanded);
    const [copiedKind, setCopiedKind] = useState<"cli" | "mcp" | null>(null);

    const mcpPayload = JSON.stringify(
        { tool: spec.mcpTool, arguments: spec.mcpArgs },
        null,
        2,
    );

    const copyText = async (kind: "cli" | "mcp", text: string) => {
        try {
            await navigator.clipboard.writeText(text);
            setCopiedKind(kind);
            toast.success(
                kind === "cli"
                    ? "Copied @muabase/cli --json --dry-run command"
                    : `Copied @muabase/mcp ${spec.mcpTool} payload`,
            );
            setTimeout(() => setCopiedKind(null), 1500);
        } catch {
            toast.error("Clipboard unavailable in this browser context");
        }
    };

    return (
        <div className="border-border rounded-lg border bg-zinc-950/70">
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <button
                    type="button"
                    onClick={() => setExpanded((p) => !p)}
                    className="flex items-center gap-2 text-left text-[11px] font-medium text-zinc-300 hover:text-white"
                >
                    <Terminal className="h-3.5 w-3.5 text-emerald-400" />
                    <span>1:1 CLI &amp; MCP Parity</span>
                    <Badge
                        variant="outline"
                        className="border-amber-500/30 bg-amber-500/10 font-mono text-[10px] text-amber-300"
                    >
                        {spec.mcpTool}
                    </Badge>
                    {expanded ? (
                        <ChevronUp className="h-3 w-3 text-zinc-500" />
                    ) : (
                        <ChevronDown className="h-3 w-3 text-zinc-500" />
                    )}
                </button>
                <div className="flex items-center gap-1.5">
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void copyText("cli", spec.cli)}
                        className="h-6 px-2 font-mono text-[10px]"
                    >
                        {copiedKind === "cli" ? (
                            <CheckCircle2 className="mr-1 h-3 w-3 text-emerald-400" />
                        ) : (
                            <Copy className="mr-1 h-3 w-3" />
                        )}
                        Copy CLI
                    </Button>
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void copyText("mcp", mcpPayload)}
                        className="h-6 px-2 font-mono text-[10px]"
                    >
                        {copiedKind === "mcp" ? (
                            <CheckCircle2 className="mr-1 h-3 w-3 text-emerald-400" />
                        ) : (
                            <Copy className="mr-1 h-3 w-3" />
                        )}
                        Copy MCP
                    </Button>
                </div>
            </div>
            {expanded && (
                <div className="border-border space-y-2 border-t px-3 py-2.5">
                    <div>
                        <div className="mb-1 font-mono text-[10px] uppercase tracking-wide text-zinc-500">
                            @muabase/cli (--json --dry-run)
                        </div>
                        <pre className="overflow-x-auto rounded border border-zinc-800 bg-black/70 p-2 font-mono text-[11px] text-emerald-300">
                            {spec.cli}
                        </pre>
                    </div>
                    <div>
                        <div className="mb-1 font-mono text-[10px] uppercase tracking-wide text-zinc-500">
                            @muabase/mcp JSON-RPC Arguments
                        </div>
                        <pre className="max-h-40 overflow-auto rounded border border-zinc-800 bg-black/70 p-2 font-mono text-[11px] text-amber-200">
                            {mcpPayload}
                        </pre>
                    </div>
                </div>
            )}
        </div>
    );
};

export const AgentParityDrawer: React.FC<{
    open: boolean;
    onOpenChange: (open: boolean) => void;
    pathname: string;
}> = ({ open, onOpenChange, pathname }) => {
    const { endpoint, transport, activeAccount, locale } = useStudio();
    const { cloudApiEndpoint, cloudManifest } = useCloud();

    const routeSpec = buildStudioRouteParitySpec({
        pathname,
        endpoint,
        transport,
        account: activeAccount.account,
        locale,
        manifest: cloudManifest,
    });
    const cloudSpecs = buildCloudPanelParitySpecs(
        cloudManifest,
        cloudApiEndpoint,
    );

    return (
        <Sheet open={open} onOpenChange={onOpenChange}>
            <SheetContent
                side="right"
                className="border-border bg-zinc-950 flex w-full flex-col gap-0 overflow-y-auto border-l p-0 text-zinc-100 sm:max-w-2xl"
            >
                <SheetHeader className="border-border border-b bg-zinc-900/60 px-6 py-4">
                    <div className="flex items-center gap-2 pr-6">
                        <Badge className="bg-amber-500/20 font-mono text-[10px] text-amber-300">
                            Zero Click-Ops Lock-In
                        </Badge>
                        <Badge
                            variant="outline"
                            className="font-mono text-[10px]"
                        >
                            route: {pathname}
                        </Badge>
                    </div>
                    <SheetTitle className="mt-1 flex items-center gap-2 text-base font-semibold text-zinc-100">
                        <Bot className="h-4 w-4 text-amber-400" />
                        1:1 Agent-First CLI &amp; MCP Parity
                    </SheetTitle>
                    <SheetDescription className="text-xs text-zinc-400">
                        Every Studio control maps directly to a deterministic,
                        zero-dependency <code>@muabase/cli --json --dry-run</code>{" "}
                        command and <code>@muabase/mcp</code> tool payload.
                    </SheetDescription>
                </SheetHeader>

                <div className="space-y-4 p-6">
                    <section className="space-y-2">
                        <h3 className="text-xs font-semibold uppercase tracking-wide text-emerald-300">
                            Active Route Command ({routeSpec.title})
                        </h3>
                        <AgentParityPanel spec={routeSpec} defaultExpanded />
                    </section>

                    <section className="space-y-2">
                        <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-300">
                            Muabase Cloud Control-Plane Commands (muabase.cloud.v1)
                        </h3>
                        <div className="space-y-2.5">
                            {Object.entries(cloudSpecs).map(([key, spec]) => (
                                <div key={key} className="space-y-1">
                                    <div className="text-[11px] font-medium text-zinc-400">
                                        {spec.title}
                                    </div>
                                    <AgentParityPanel spec={spec} />
                                </div>
                            ))}
                        </div>
                    </section>
                </div>
            </SheetContent>
        </Sheet>
    );
};
