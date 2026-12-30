import React, { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
    Bot,
    Cloud,
    Code2,
    Database,
    Globe,
    Layers,
    Play,
    RefreshCw,
    Search,
    ShieldCheck,
    Sparkles,
    Terminal,
    X,
} from "lucide-react";

import { Badge } from "@shared/shadcn/ui/badge";
import { useStudio } from "../context/studio-context";
import { CANONICAL_TERMINOLOGY, STUDIO_CANONICAL_SERVICES, STUDIO_TABLES } from "../lib/studio-data";
import { STUDIO_ENVIRONMENT_PROFILES } from "../lib/studio-cloud";

interface CommandItem {
    id: string;
    group: "Navigation" | "VeriTrie Tables" | "Wasm Services" | "Quick Actions";
    title: string;
    subtitle: string;
    badge?: string;
    icon: React.ReactNode;
    onSelect: () => void;
}

export const CommandPalette: React.FC<{
    open: boolean;
    onClose: () => void;
}> = ({ open, onClose }) => {
    const navigate = useNavigate();
    const {
        locale,
        toggleLocale,
        environmentProfile,
        selectEnvironmentProfile,
        checkConnection,
        resetStudioState,
        term,
    } = useStudio();
    const [query, setQuery] = useState("");
    const [activeIdx, setActiveIdx] = useState(0);
    const inputRef = useRef<HTMLInputElement | null>(null);

    useEffect(() => {
        if (open) {
            setQuery("");
            setActiveIdx(0);
            setTimeout(() => inputRef.current?.focus(), 10);
        }
    }, [open]);

    const items = useMemo<CommandItem[]>(() => {
        const nav: CommandItem[] = [
            {
                id: "nav-overview",
                group: "Navigation",
                title: "Studio Overview",
                subtitle: "Telemetry, 1-click vertical workflows, and service directory",
                icon: <Layers className="h-4 w-4 text-emerald-400" />,
                onSelect: () => navigate("/"),
            },
            {
                id: "nav-tables",
                group: "Navigation",
                title: "Table Explorer",
                subtitle: "Inspect live VeriTrie tables, schemas, and Merkle proofs",
                icon: <Database className="h-4 w-4 text-emerald-400" />,
                onSelect: () => navigate("/tables"),
            },
            {
                id: "nav-sql",
                group: "Navigation",
                title: "Live SQL Workbench",
                subtitle: "Run muabase.live_sql.v1 SELECT queries & export useMuabaseSql React hooks",
                badge: "SQL",
                icon: <Terminal className="h-4 w-4 text-emerald-400" />,
                onSelect: () => navigate("/sql"),
            },
            {
                id: "nav-actions",
                group: "Navigation",
                title: "Actions & GraphQL Playground",
                subtitle: "Run Wasm reducers in Form/JSON mode and live GraphQL queries",
                icon: <Play className="h-4 w-4 text-emerald-400" />,
                onSelect: () => navigate("/actions"),
            },
            {
                id: "nav-edge",
                group: "Navigation",
                title: "mua-edge & Realtime Console",
                subtitle: "Inbound Stripe webhooks (ATTESTED), /edge/presign blobs & OPAQUE presence",
                badge: "Edge",
                icon: <Sparkles className="h-4 w-4 text-amber-400" />,
                onSelect: () => navigate("/edge"),
            },
            {
                id: "nav-invariants",
                group: "Navigation",
                title: "Invariants Studio",
                subtitle: "93/4/3 splits, ZAKAT_TAMLIK_100, >=51% floor, Bayyinah, Condorcet",
                icon: <ShieldCheck className="h-4 w-4 text-emerald-400" />,
                onSelect: () => navigate("/invariants"),
            },
            {
                id: "nav-sdk",
                group: "Navigation",
                title: "Headless SDK & Dual-Locale Dictionary",
                subtitle: `Generate zero-middleware TypeScript & inspect ${CANONICAL_TERMINOLOGY.length} canonical keys`,
                icon: <Code2 className="h-4 w-4 text-emerald-400" />,
                onSelect: () => navigate("/sdk"),
            },
            {
                id: "nav-cloud",
                group: "Navigation",
                title: "Muabase Cloud Console",
                subtitle: "Anchored & Hybrid 3f+1 BFT provisioning, isolated origins, sponsor quotas & snapshot exit",
                badge: "Cloud",
                icon: <Cloud className="h-4 w-4 text-sky-400" />,
                onSelect: () => navigate("/cloud"),
            },
            {
                id: "nav-agents",
                group: "Navigation",
                title: "Agents & MCP Hub",
                subtitle: "1-click MCP & Skills setup for Claude, Cursor, Codex, Antigravity",
                badge: "MCP",
                icon: <Bot className="h-4 w-4 text-amber-400" />,
                onSelect: () => navigate("/agents"),
            },
        ];

        const tables: CommandItem[] = STUDIO_TABLES.map((t) => ({
            id: `tbl-${t.id}`,
            group: "VeriTrie Tables",
            title: t.tableName,
            subtitle: `${term(t.canonicalKey)} — ${t.description}`,
            badge: t.service,
            icon: <Database className="h-3.5 w-3.5 text-emerald-400" />,
            onSelect: () => navigate(`/tables?table=${t.id}`),
        }));

        const services: CommandItem[] = STUDIO_CANONICAL_SERVICES.map((s) => ({
            id: `svc-${s.slug}`,
            group: "Wasm Services",
            title: `Service "${s.slug}"`,
            subtitle: `Open ${s.slug} in Actions & GraphQL Playground (${s.category})`,
            badge: s.category,
            icon: <Terminal className="h-3.5 w-3.5 text-blue-400" />,
            onSelect: () => navigate(`/actions?service=${s.slug}`),
        }));

        const envQuickActions: CommandItem[] = STUDIO_ENVIRONMENT_PROFILES.map((prof) => ({
            id: `act-env-${prof.id}`,
            group: "Quick Actions",
            title: `Switch Environment: ${prof.label}${environmentProfile === prof.id ? " (active)" : ""}`,
            subtitle: prof.description,
            badge: prof.executionMode,
            icon: <Cloud className="h-4 w-4 text-sky-400" />,
            onSelect: () => selectEnvironmentProfile(prof.id),
        }));

        const quick: CommandItem[] = [
            ...envQuickActions,
            {
                id: "act-locale",
                group: "Quick Actions",
                title: `Switch Terminology Locale (currently "${locale}")`,
                subtitle: "Toggle Dual-Locale Presentation Engine between institutional and muamalat",
                icon: <Globe className="h-4 w-4 text-amber-400" />,
                onSelect: () => toggleLocale(),
            },
            {
                id: "act-ping",
                group: "Quick Actions",
                title: "Re-check muanode RPC Connection",
                subtitle: "Ping /common/thisservice and measure RTT latency",
                icon: <RefreshCw className="h-4 w-4 text-emerald-400" />,
                onSelect: () => void checkConnection(),
            },
            {
                id: "act-reset",
                group: "Quick Actions",
                title: "Reset Local Sandbox Tables",
                subtitle: "Restore initial VeriTrie demo seed data and clear synthetic writes",
                icon: <Sparkles className="h-4 w-4 text-purple-400" />,
                onSelect: () => resetStudioState(),
            },
        ];

        return [...nav, ...tables, ...services, ...quick];
    }, [navigate, locale, toggleLocale, environmentProfile, selectEnvironmentProfile, checkConnection, resetStudioState, term]);

    const filtered = useMemo(() => {
        const q = query.trim().toLowerCase();
        if (!q) return items.slice(0, 14);
        return items.filter(
            (item) =>
                item.title.toLowerCase().includes(q) ||
                item.subtitle.toLowerCase().includes(q) ||
                (item.badge && item.badge.toLowerCase().includes(q)) ||
                item.group.toLowerCase().includes(q),
        );
    }, [items, query]);

    useEffect(() => {
        setActiveIdx(0);
    }, [query]);

    useEffect(() => {
        if (!open) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                e.preventDefault();
                onClose();
            } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIdx((i) => Math.min(filtered.length - 1, i + 1));
            } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIdx((i) => Math.max(0, i - 1));
            } else if (e.key === "Enter" && filtered[activeIdx]) {
                e.preventDefault();
                filtered[activeIdx].onSelect();
                onClose();
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [open, filtered, activeIdx, onClose]);

    if (!open) return null;

    return (
        <div
            className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 px-4 pt-20 backdrop-blur-sm"
            role="dialog"
            aria-modal="true"
            aria-label="Muabase Studio Command Palette"
            onClick={onClose}
        >
            <div
                className="border-border bg-zinc-950 w-full max-w-xl overflow-hidden rounded-xl border shadow-2xl"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="border-border flex items-center gap-2.5 border-b px-3.5 py-3">
                    <Search className="text-muted-foreground h-4 w-4 shrink-0" />
                    <input
                        ref={inputRef}
                        type="text"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="Jump to table, Wasm service, reducer, invariant, or MCP setup..."
                        className="w-full bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
                    />
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close command palette"
                        className="text-muted-foreground hover:text-foreground rounded p-1"
                    >
                        <X className="h-4 w-4" />
                    </button>
                </div>

                <div className="max-h-96 overflow-y-auto p-2">
                    {filtered.length === 0 ? (
                        <div className="text-muted-foreground py-8 text-center text-xs">
                            No matching commands for &ldquo;{query}&rdquo;.
                        </div>
                    ) : (
                        filtered.map((item, idx) => (
                            <button
                                key={item.id}
                                type="button"
                                onMouseEnter={() => setActiveIdx(idx)}
                                onClick={() => {
                                    item.onSelect();
                                    onClose();
                                }}
                                className={`flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition-colors ${
                                    idx === activeIdx
                                        ? "bg-emerald-500/15 text-emerald-300"
                                        : "text-zinc-200 hover:bg-zinc-900"
                                }`}
                            >
                                <div className="flex min-w-0 items-center gap-2.5">
                                    <span className="shrink-0">{item.icon}</span>
                                    <div className="min-w-0">
                                        <div className="truncate text-xs font-semibold">
                                            {item.title}
                                        </div>
                                        <div className="text-muted-foreground truncate text-[11px]">
                                            {item.subtitle}
                                        </div>
                                    </div>
                                </div>
                                <div className="flex shrink-0 items-center gap-1.5">
                                    {item.badge && (
                                        <Badge
                                            variant="outline"
                                            className="font-mono text-[10px]"
                                        >
                                            {item.badge}
                                        </Badge>
                                    )}
                                    <span className="text-muted-foreground text-[10px]">
                                        {item.group}
                                    </span>
                                </div>
                            </button>
                        ))
                    )}
                </div>

                <div className="border-border text-muted-foreground flex items-center justify-between border-t bg-zinc-900/60 px-3.5 py-2 font-mono text-[10px]">
                    <span>↑↓ navigate &bull; ↵ open &bull; esc close</span>
                    <span>Muabase Studio ⌘K</span>
                </div>
            </div>
        </div>
    );
};
