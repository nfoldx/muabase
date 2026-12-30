import React, { useEffect, useMemo, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import {
    Activity,
    Bot,
    ChevronDown,
    ChevronUp,
    Cloud,
    Code2,
    Database,
    Globe,
    Layers,
    PanelLeftClose,
    PanelLeftOpen,
    Pause,
    Play,
    RefreshCw,
    RotateCcw,
    Search,
    ShieldCheck,
    Sparkles,
    Terminal,
    Trash2,
    UserCheck,
    Zap,
} from "lucide-react";

import { Badge } from "@shared/shadcn/ui/badge";
import { Button } from "@shared/shadcn/ui/button";

import { useCloud } from "../context/cloud-context";
import { useStudio, StudioEventLog } from "../context/studio-context";
import {
    CANONICAL_TERMINOLOGY,
    STUDIO_ACCOUNTS,
    STUDIO_CANONICAL_SERVICES,
    STUDIO_TABLES,
} from "../lib/studio-data";
import {
    STUDIO_ENVIRONMENT_PROFILES,
    type StudioEnvironmentProfileId,
} from "../lib/studio-cloud";
import { AgentParityDrawer } from "./agent-parity-bar";
import { CommandPalette } from "./command-palette";

export const StudioLayout: React.FC = () => {
    const location = useLocation();
    const {
        endpoint,
        setEndpoint,
        environmentProfile,
        selectEnvironmentProfile,
        transport,
        setTransport,
        connectionStatus,
        latencyMs,
        checkConnection,
        locale,
        toggleLocale,
        activeAccount,
        setActiveAccountByName,
        tables,
        events,
        eventStreamPaused,
        setEventStreamPaused,
        clearEvents,
        resetStudioState,
    } = useStudio();

    const [drawerMode, setDrawerMode] = useState<"collapsed" | "normal" | "tall">(
        "normal",
    );
    const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(false);
    const [editingEndpoint, setEditingEndpoint] = useState<boolean>(false);
    const [commandOpen, setCommandOpen] = useState<boolean>(false);
    const [parityOpen, setParityOpen] = useState<boolean>(false);
    const [eventFilterStatus, setEventFilterStatus] = useState<
        "all" | "success" | "reverted"
    >("all");
    const [eventFilterService, setEventFilterService] = useState<string>("all");
    const [eventSearch, setEventSearch] = useState<string>("");
    const [expandedEventId, setExpandedEventId] = useState<string | null>(null);

    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
                e.preventDefault();
                setCommandOpen((prev) => !prev);
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, []);

    const totalRows = Object.values(tables).reduce(
        (acc, rows) => acc + rows.length,
        0,
    );

    const filteredEvents = useMemo(() => {
        const q = eventSearch.trim().toLowerCase();
        return events.filter((evt) => {
            if (
                eventFilterStatus !== "all" &&
                evt.status !== eventFilterStatus
            ) {
                return false;
            }
            if (
                eventFilterService !== "all" &&
                evt.service !== eventFilterService
            ) {
                return false;
            }
            if (
                q &&
                !evt.summary.toLowerCase().includes(q) &&
                !evt.service.toLowerCase().includes(q) &&
                !evt.action.toLowerCase().includes(q) &&
                !evt.account.toLowerCase().includes(q)
            ) {
                return false;
            }
            return true;
        });
    }, [events, eventFilterStatus, eventFilterService, eventSearch]);

    const { cloudManifest, isCloudControlPlaneActive } = useCloud();

    const activeProfileMeta =
        STUDIO_ENVIRONMENT_PROFILES.find((p) => p.id === environmentProfile) ??
        STUDIO_ENVIRONMENT_PROFILES[0];

    const cloudNavBadge =
        environmentProfile === "hybrid-federated"
            ? "Federated"
            : environmentProfile === "cloud-anchored"
              ? "Anchored"
              : "Exit-Ready";

    const navGroups = [
        {
            title: "Data & Runtime",
            items: [
                {
                    to: "/",
                    label: "Studio Overview",
                    icon: <Layers className="h-4 w-4" />,
                    badge: `${STUDIO_CANONICAL_SERVICES.length} Svcs`,
                },
                {
                    to: "/tables",
                    label: "Table Explorer",
                    icon: <Database className="h-4 w-4" />,
                    badge: `${STUDIO_TABLES.length} Tables`,
                },
                {
                    to: "/sql",
                    label: "Live SQL",
                    icon: <Terminal className="h-4 w-4" />,
                    badge: "Verifiable",
                },
                {
                    to: "/actions",
                    label: "Actions & Reducers",
                    icon: <Play className="h-4 w-4" />,
                    badge: "GraphQL",
                },
                {
                    to: "/edge",
                    label: "Edge & Realtime",
                    icon: <Activity className="h-4 w-4" />,
                    badge: "mua-edge",
                },
            ],
        },
        {
            title: "Verify & Build",
            items: [
                {
                    to: "/invariants",
                    label: "Invariants Studio",
                    icon: <ShieldCheck className="h-4 w-4" />,
                    badge: "Guards",
                },
                {
                    to: "/sdk",
                    label: "SDK & Locales",
                    icon: <Code2 className="h-4 w-4" />,
                    badge: `${CANONICAL_TERMINOLOGY.length} Keys`,
                },
                {
                    to: "/agents",
                    label: "Agents & MCP Hub",
                    icon: <Bot className="h-4 w-4" />,
                    badge: "17 Tools",
                },
            ],
        },
        {
            title: "Deployment & Cloud",
            items: [
                {
                    to: "/cloud",
                    label: "Muabase Cloud",
                    icon: <Cloud className="h-4 w-4" />,
                    badge: cloudNavBadge,
                },
            ],
        },
    ];

    const statusDotClass =
        connectionStatus === "live"
            ? "bg-emerald-400 shadow-[0_0_8px_#34d399]"
            : connectionStatus === "checking"
              ? "bg-amber-400 animate-pulse"
              : "bg-sky-400 shadow-[0_0_8px_#38bdf8]";

    return (
        <div className="bg-background text-foreground flex h-svh w-full flex-col overflow-hidden">
            <CommandPalette
                open={commandOpen}
                onClose={() => setCommandOpen(false)}
            />
            <AgentParityDrawer
                open={parityOpen}
                onOpenChange={setParityOpen}
                pathname={location.pathname}
            />

            {/* Top Telemetry Bar */}
            <header className="border-border bg-card/85 flex h-14 shrink-0 items-center justify-between gap-2 border-b px-3 backdrop-blur">
                <div className="flex min-w-0 items-center gap-2.5">
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setSidebarCollapsed((p) => !p)}
                        title={
                            sidebarCollapsed
                                ? "Expand sidebar"
                                : "Collapse sidebar for wider tables"
                        }
                        className="text-muted-foreground hover:text-foreground h-8 w-8 p-0"
                    >
                        {sidebarCollapsed ? (
                            <PanelLeftOpen className="h-4 w-4" />
                        ) : (
                            <PanelLeftClose className="h-4 w-4" />
                        )}
                    </Button>

                    <div className="flex items-center gap-2">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30">
                            <Zap className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                                <span className="truncate text-sm font-bold tracking-tight">
                                    Muabase Studio
                                </span>
                                <Badge
                                    variant="outline"
                                    className="hidden border-emerald-500/40 bg-emerald-500/10 text-[10px] text-emerald-400 sm:inline-flex"
                                >
                                    VeriTrie Wasm DB
                                </Badge>
                            </div>
                        </div>
                    </div>

                    <div className="bg-border mx-1 hidden h-6 w-px xl:block" />

                    {/* Unified Environment / Profile Switcher */}
                    <div className="border-border bg-muted/40 hidden items-center gap-1.5 rounded-md border px-2 py-1 sm:flex">
                        <Cloud className="h-3.5 w-3.5 text-sky-400" />
                        <select
                            aria-label="Active Environment Profile"
                            value={environmentProfile}
                            onChange={(e) =>
                                selectEnvironmentProfile(
                                    e.target.value as StudioEnvironmentProfileId,
                                )
                            }
                            className="bg-transparent font-mono text-xs font-medium text-zinc-100 focus:outline-none"
                        >
                            {STUDIO_ENVIRONMENT_PROFILES.map((prof) => (
                                <option
                                    key={prof.id}
                                    value={prof.id}
                                    className="bg-zinc-900 text-white"
                                >
                                    {prof.label}
                                </option>
                            ))}
                        </select>
                    </div>

                    {/* Live RPC Endpoint & Connection Health Pill */}
                    <div className="border-border bg-muted/30 hidden items-center gap-2 rounded-md border px-2.5 py-1 lg:flex">
                        <span
                            className={`flex h-2 w-2 shrink-0 rounded-full ${statusDotClass}`}
                        />
                        {editingEndpoint ? (
                            <input
                                type="url"
                                value={endpoint}
                                onChange={(e) => setEndpoint(e.target.value)}
                                onBlur={() => setEditingEndpoint(false)}
                                onKeyDown={(e) =>
                                    e.key === "Enter" &&
                                    setEditingEndpoint(false)
                                }
                                autoFocus
                                className="border-border bg-background w-48 rounded border px-1.5 py-0.5 font-mono text-xs"
                            />
                        ) : (
                            <button
                                type="button"
                                onClick={() => setEditingEndpoint(true)}
                                className="text-muted-foreground hover:text-foreground max-w-[175px] truncate font-mono text-xs transition-colors"
                                title="Click to change muanode or Muabase Cloud RPC endpoint"
                            >
                                {endpoint}
                            </button>
                        )}
                        <select
                            aria-label="RPC transport mode"
                            value={transport}
                            onChange={(e) =>
                                setTransport(
                                    e.target.value as "gateway" | "subdomain",
                                )
                            }
                            className="bg-transparent font-mono text-[10px] text-zinc-400 focus:outline-none"
                        >
                            <option value="gateway" className="bg-zinc-900">
                                gateway
                            </option>
                            <option value="subdomain" className="bg-zinc-900">
                                subdomain
                            </option>
                        </select>
                        <Badge
                            variant="secondary"
                            className={`font-mono text-[10px] ${
                                connectionStatus === "live"
                                    ? "text-emerald-400"
                                    : "text-sky-300"
                            }`}
                        >
                            {connectionStatus === "live"
                                ? `Live · ${latencyMs ?? 0.2} ms`
                                : connectionStatus === "checking"
                                  ? "Pinging..."
                                  : "Sandbox"}
                        </Badge>
                        <button
                            type="button"
                            onClick={() => void checkConnection()}
                            title="Re-ping muanode endpoint"
                            className="text-muted-foreground hover:text-foreground"
                        >
                            <RefreshCw className="h-3 w-3" />
                        </button>
                    </div>
                </div>

                {/* Right Controls: CLI/MCP Parity, Cmd+K, Account Switcher, Dual-Locale Engine, Reset */}
                <div className="flex items-center gap-2">
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setParityOpen(true)}
                        title="Inspect 1:1 @muabase/cli --json --dry-run and @muabase/mcp parity commands"
                        className="hidden gap-1.5 border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-300 hover:bg-emerald-500/20 md:inline-flex"
                    >
                        <Terminal className="h-3.5 w-3.5" />
                        <span>CLI / MCP</span>
                    </Button>
                    <button
                        type="button"
                        onClick={() => setCommandOpen(true)}
                        className="border-border bg-muted/40 text-muted-foreground hover:text-foreground flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs transition-colors"
                        title="Open Command Palette (Cmd+K / Ctrl+K)"
                    >
                        <Search className="h-3.5 w-3.5" />
                        <span className="hidden xl:inline">Jump to...</span>
                        <kbd className="bg-background border-border rounded border px-1 font-mono text-[10px]">
                            ⌘K
                        </kbd>
                    </button>

                    {/* Soulbound Account Selector */}
                    <div className="border-border bg-muted/40 hidden items-center gap-1.5 rounded-md border px-2 py-1 md:flex">
                        <UserCheck className="h-3.5 w-3.5 text-emerald-400" />
                        <select
                            aria-label="Active Studio Account"
                            value={activeAccount.account}
                            onChange={(e) =>
                                setActiveAccountByName(e.target.value)
                            }
                            className="bg-transparent font-mono text-xs font-medium focus:outline-none"
                        >
                            {STUDIO_ACCOUNTS.map((acc) => (
                                <option
                                    key={acc.account}
                                    value={acc.account}
                                    className="bg-zinc-900 text-white"
                                >
                                    @{acc.account} ({acc.domainBadges[0]})
                                </option>
                            ))}
                        </select>
                        <Badge
                            variant="outline"
                            className="hidden border-blue-500/30 bg-blue-500/10 font-mono text-[10px] text-blue-300 xl:inline-flex"
                        >
                            {activeAccount.domainBadges[0]}
                        </Badge>
                    </div>

                    {/* Dual-Locale Engine Switcher */}
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={toggleLocale}
                        className="gap-1.5 border-amber-500/30 bg-amber-500/10 text-xs text-amber-300 hover:bg-amber-500/20"
                        title="Toggle SDK Dual-Locale Engine ('institutional' vs 'muamalat')"
                    >
                        <Globe className="h-3.5 w-3.5" />
                        <span className="hidden sm:inline">Locale:</span>
                        <span className="font-mono font-semibold">
                            {locale}
                        </span>
                    </Button>

                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={resetStudioState}
                        title="Reset VeriTrie sandbox tables to initial seed state"
                        className="text-muted-foreground hover:text-foreground h-8 px-2"
                    >
                        <RotateCcw className="h-3.5 w-3.5" />
                    </Button>
                </div>
            </header>

            {/* Main Studio Workspace */}
            <div className="flex min-h-0 flex-1 overflow-hidden">
                {/* Left Sidebar Navigation */}
                <aside
                    className={`border-border bg-card/40 flex shrink-0 flex-col justify-between border-r transition-all ${
                        sidebarCollapsed ? "w-14 p-2" : "w-60 p-3"
                    }`}
                >
                    <div className="space-y-4">
                        {!sidebarCollapsed && (
                            <div className="border-border bg-muted/30 space-y-1.5 rounded-lg border px-2.5 py-2">
                                <div className="flex items-center justify-between gap-1.5">
                                    <span className="truncate font-mono text-xs font-semibold text-zinc-100">
                                        {cloudManifest.projectSlug}
                                    </span>
                                    <Badge
                                        variant="outline"
                                        className={`font-mono text-[9px] ${
                                            isCloudControlPlaneActive
                                                ? "border-sky-500/40 bg-sky-500/10 text-sky-300"
                                                : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                                        }`}
                                    >
                                        {activeProfileMeta.executionMode}
                                    </Badge>
                                </div>
                                <div className="text-muted-foreground flex items-center justify-between font-mono text-[10px]">
                                    <span>{activeProfileMeta.hosting}</span>
                                    <span className="truncate text-amber-300/90">
                                        {cloudManifest.custodyMode}
                                    </span>
                                </div>
                            </div>
                        )}

                        <nav
                            className="space-y-3"
                            aria-label="Studio Navigation"
                        >
                            {navGroups.map((group, groupIdx) => (
                                <div key={group.title} className="space-y-1">
                                    {!sidebarCollapsed ? (
                                        <p className="text-muted-foreground px-2.5 text-[10px] font-semibold tracking-wider uppercase">
                                            {group.title}
                                        </p>
                                    ) : (
                                        groupIdx > 0 && (
                                            <div className="bg-border mx-1 my-1.5 h-px" />
                                        )
                                    )}
                                    {group.items.map((item) => (
                                        <NavLink
                                            key={item.to}
                                            to={item.to}
                                            end={item.to === "/"}
                                            title={item.label}
                                            className={({ isActive }) =>
                                                `flex items-center rounded-md py-2 text-xs font-medium transition-colors ${
                                                    sidebarCollapsed
                                                        ? "justify-center px-1"
                                                        : "justify-between px-2.5"
                                                } ${
                                                    isActive
                                                        ? "bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30"
                                                        : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                                                }`
                                            }
                                        >
                                            <span className="flex items-center gap-2.5">
                                                {item.icon}
                                                {!sidebarCollapsed && item.label}
                                            </span>
                                            {!sidebarCollapsed && (
                                                <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 font-mono text-[10px]">
                                                    {item.badge}
                                                </span>
                                            )}
                                        </NavLink>
                                    ))}
                                </div>
                            ))}
                        </nav>

                        {!sidebarCollapsed && (
                            <div className="border-border bg-muted/25 space-y-2 rounded-lg border p-3">
                                <div className="flex items-center justify-between">
                                    <span className="flex items-center gap-1.5 text-xs font-semibold">
                                        <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
                                        Protocol Guards
                                    </span>
                                    <Badge
                                        variant="outline"
                                        className="border-emerald-500/30 text-[10px] text-emerald-400"
                                    >
                                        Active
                                    </Badge>
                                </div>
                                <ul className="text-muted-foreground space-y-1.5 font-mono text-[11px]">
                                    <li className="flex items-center justify-between">
                                        <span>Commercial:</span>
                                        <span className="text-foreground font-semibold">
                                            93% / 4% / 3%
                                        </span>
                                    </li>
                                    <li className="flex items-center justify-between">
                                        <span>Zakat Tamlik:</span>
                                        <span className="text-emerald-400 font-semibold">
                                            100% / 0% Fee
                                        </span>
                                    </li>
                                    <li className="flex items-center justify-between">
                                        <span>Tangible Floor:</span>
                                        <span className="text-emerald-400 font-semibold">
                                            &ge; 5100 bps
                                        </span>
                                    </li>
                                    <li className="flex items-center justify-between">
                                        <span>Witness Gate:</span>
                                        <span className="text-foreground font-semibold">
                                            Quorum &ge; 2
                                        </span>
                                    </li>
                                    <li className="flex items-center justify-between">
                                        <span>Charity Sink:</span>
                                        <span className="text-amber-300">
                                            charity
                                        </span>
                                    </li>
                                </ul>
                            </div>
                        )}
                    </div>

                    {!sidebarCollapsed && (
                        <div className="border-border bg-muted/20 space-y-1.5 rounded-lg border p-2.5 text-[11px]">
                            <div className="flex items-center justify-between font-medium">
                                <span className="flex items-center gap-1.5 text-emerald-400">
                                    <ShieldCheck className="h-3.5 w-3.5" />0
                                    Author Keys
                                </span>
                                <span className="font-mono text-[10px]">
                                    {totalRows} rows
                                </span>
                            </div>
                            <p className="text-muted-foreground leading-tight">
                                Software-as-Free-Speech + Continuous Prudential
                                Proof + Toil Automation.
                            </p>
                        </div>
                    )}
                </aside>

                {/* Center Content + Bottom Live Reducer & Event Stream */}
                <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
                    <main className="min-h-0 flex-1 overflow-y-auto p-6">
                        <Outlet />
                    </main>

                    {/* SpacetimeDB-style Live Reducer & Event Stream Footer */}
                    <footer className="border-border bg-card/80 shrink-0 border-t">
                        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-1.5">
                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() =>
                                        setDrawerMode((m) =>
                                            m === "collapsed"
                                                ? "normal"
                                                : "collapsed",
                                        )
                                    }
                                    className="flex items-center gap-2 text-xs font-medium"
                                >
                                    <Terminal className="h-3.5 w-3.5 text-emerald-400" />
                                    <span>Live Wasm Reducer &amp; Event Stream</span>
                                    <Badge
                                        variant="secondary"
                                        className="font-mono text-[10px]"
                                    >
                                        {filteredEvents.length}/{events.length}
                                    </Badge>
                                </button>

                                {drawerMode !== "collapsed" && (
                                    <div className="hidden items-center gap-1.5 sm:flex">
                                        {(
                                            ["all", "success", "reverted"] as const
                                        ).map((st) => (
                                            <button
                                                key={st}
                                                type="button"
                                                onClick={() =>
                                                    setEventFilterStatus(st)
                                                }
                                                className={`rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors ${
                                                    eventFilterStatus === st
                                                        ? "bg-emerald-500/20 text-emerald-300"
                                                        : "text-muted-foreground hover:text-foreground"
                                                }`}
                                            >
                                                {st}
                                            </button>
                                        ))}
                                        <select
                                            aria-label="Filter stream by service"
                                            value={eventFilterService}
                                            onChange={(e) =>
                                                setEventFilterService(
                                                    e.target.value,
                                                )
                                            }
                                            className="border-border bg-background rounded border px-1.5 py-0.5 font-mono text-[10px]"
                                        >
                                            <option value="all">all svcs</option>
                                            <option value="muabase.cloud.v1">
                                                muabase.cloud.v1
                                            </option>
                                            {STUDIO_CANONICAL_SERVICES.map(
                                                (s) => (
                                                    <option
                                                        key={s.slug}
                                                        value={s.slug}
                                                    >
                                                        {s.slug}
                                                    </option>
                                                ),
                                            )}
                                        </select>
                                        <input
                                            type="search"
                                            value={eventSearch}
                                            onChange={(e) =>
                                                setEventSearch(e.target.value)
                                            }
                                            placeholder="Filter logs..."
                                            className="border-border bg-background w-32 rounded border px-2 py-0.5 font-mono text-[10px] focus:outline-none"
                                        />
                                    </div>
                                )}
                            </div>

                            <div className="flex items-center gap-2 text-[11px]">
                                <span className="text-muted-foreground hidden items-center gap-1 md:flex">
                                    <Activity
                                        className={`h-3 w-3 ${
                                            connectionStatus === "live"
                                                ? "text-emerald-400"
                                                : "text-sky-400"
                                        }`}
                                    />
                                    {connectionStatus === "live"
                                        ? "muanode SSE/WS Live"
                                        : "VeriTrie Local Sandbox"}
                                </span>
                                <button
                                    type="button"
                                    onClick={() =>
                                        setEventStreamPaused(!eventStreamPaused)
                                    }
                                    title={
                                        eventStreamPaused
                                            ? "Resume event stream"
                                            : "Pause event stream"
                                    }
                                    className="text-muted-foreground hover:text-foreground flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px]"
                                >
                                    {eventStreamPaused ? (
                                        <Play className="h-3 w-3 text-amber-400" />
                                    ) : (
                                        <Pause className="h-3 w-3" />
                                    )}
                                </button>
                                <button
                                    type="button"
                                    onClick={clearEvents}
                                    title="Clear event log"
                                    className="text-muted-foreground hover:text-foreground rounded px-1 py-0.5"
                                >
                                    <Trash2 className="h-3 w-3" />
                                </button>
                                <button
                                    type="button"
                                    onClick={() =>
                                        setDrawerMode((m) =>
                                            m === "tall" ? "normal" : "tall",
                                        )
                                    }
                                    title="Toggle tall log view"
                                    className="text-muted-foreground hover:text-foreground rounded px-1 py-0.5"
                                >
                                    {drawerMode === "tall" ? (
                                        <ChevronDown className="h-3.5 w-3.5" />
                                    ) : (
                                        <ChevronUp className="h-3.5 w-3.5" />
                                    )}
                                </button>
                                <button
                                    type="button"
                                    onClick={() =>
                                        setDrawerMode((m) =>
                                            m === "collapsed"
                                                ? "normal"
                                                : "collapsed",
                                        )
                                    }
                                    className="text-muted-foreground hover:text-foreground text-xs"
                                >
                                    {drawerMode === "collapsed"
                                        ? "Expand"
                                        : "Hide"}
                                </button>
                            </div>
                        </div>

                        {drawerMode !== "collapsed" && (
                            <div
                                className={`border-border overflow-y-auto border-t bg-zinc-950/75 px-4 py-2 font-mono text-xs ${
                                    drawerMode === "tall"
                                        ? "max-h-64"
                                        : "max-h-32"
                                }`}
                            >
                                {filteredEvents.length === 0 ? (
                                    <div className="text-muted-foreground py-3 text-center text-[11px]">
                                        No events match the current filter.
                                    </div>
                                ) : (
                                    filteredEvents.map(
                                        (evt: StudioEventLog) => {
                                            const isExpanded =
                                                expandedEventId === evt.id;
                                            return (
                                                <div
                                                    key={evt.id}
                                                    className="border-b border-white/5 py-1 last:border-b-0"
                                                >
                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            setExpandedEventId(
                                                                isExpanded
                                                                    ? null
                                                                    : evt.id,
                                                            )
                                                        }
                                                        className="flex w-full flex-wrap items-center justify-between gap-2 text-left hover:bg-white/5"
                                                    >
                                                        <div className="flex items-center gap-2">
                                                            <span
                                                                className={`inline-block h-2 w-2 rounded-full ${
                                                                    evt.status ===
                                                                    "success"
                                                                        ? "bg-emerald-400"
                                                                        : "bg-rose-500"
                                                                }`}
                                                            />
                                                            <span className="text-muted-foreground text-[11px]">
                                                                {evt.timestamp}
                                                            </span>
                                                            <Badge
                                                                variant="outline"
                                                                className="px-1.5 py-0 font-mono text-[10px]"
                                                            >
                                                                {evt.service}::
                                                                {evt.action}
                                                            </Badge>
                                                            <span
                                                                className={
                                                                    evt.status ===
                                                                    "reverted"
                                                                        ? "text-rose-400"
                                                                        : "text-zinc-200"
                                                                }
                                                            >
                                                                {evt.summary}
                                                            </span>
                                                        </div>
                                                        <div className="text-muted-foreground flex items-center gap-2 text-[11px]">
                                                            <span className="text-zinc-500">
                                                                [{evt.mode}]
                                                            </span>
                                                            <span>
                                                                @{evt.account}
                                                            </span>
                                                            <span className="text-emerald-400">
                                                                {evt.latencyMs}{" "}
                                                                ms
                                                            </span>
                                                        </div>
                                                    </button>
                                                    {isExpanded && (
                                                        <pre className="mt-1.5 overflow-x-auto rounded bg-black/60 p-2 text-[11px] text-emerald-300">
                                                            {JSON.stringify(
                                                                evt.payload,
                                                                null,
                                                                2,
                                                            )}
                                                        </pre>
                                                    )}
                                                </div>
                                            );
                                        },
                                    )
                                )}
                            </div>
                        )}
                    </footer>
                </div>
            </div>
        </div>
    );
};
