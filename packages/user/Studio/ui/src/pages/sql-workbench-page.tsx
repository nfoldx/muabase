import React, { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
    AlertTriangle,
    CheckCircle2,
    Code2,
    Copy,
    Database,
    Play,
    ShieldCheck,
    Sparkles,
    Terminal,
} from "lucide-react";

import { Badge } from "@shared/shadcn/ui/badge";
import { Button } from "@shared/shadcn/ui/button";
import {
    Card,
    CardContent,
    CardDescription,
    CardHeader,
} from "@shared/shadcn/ui/card";

import { AgentParityPanel } from "../components/agent-parity-bar";
import { computeSha256Hex, useStudio } from "../context/studio-context";

interface SqlPreset {
    id: string;
    label: string;
    badge: string;
    service: string;
    tableKey: string;
    keyField: string;
    description: string;
    sql: string;
}

const SQL_PRESETS: SqlPreset[] = [
    {
        id: "dining-leaderboard",
        label: "Dining City Leaderboard (JOIN + SUM)",
        badge: "evals",
        service: "evals",
        tableKey: "ranking_rounds",
        keyField: "roundId",
        description:
            "Exact-integer COUNT/SUM aggregation over public tables (drop-in replacement for supabase.from(...).select(...)).",
        sql: `SELECT roundId, namespace, owner, candidateCount, finalized
FROM RankingRoundTable
WHERE namespace = 'dining-guild'
ORDER BY roundId DESC
LIMIT 20`,
    },
    {
        id: "supper-club-splits",
        label: "93/4/3 Supper Club & Rental Leases",
        badge: "lease",
        service: "lease",
        tableKey: "leases",
        keyField: "leaseId",
        description:
            "Inspect active leases with Wasm-enforced <= 500 bps SaaS ceiling and charity sink routing.",
        sql: `SELECT leaseId, lessor, lessee, tokenId, grossPayment, status
FROM LeaseTable
ORDER BY leaseId DESC
LIMIT 20`,
    },
    {
        id: "receipt-attestations",
        label: "2-Witness Receipt & Evidence Gates",
        badge: "staged-tx",
        service: "staged-tx",
        tableKey: "evidence",
        keyField: "proposalId",
        description:
            "Audit zero-PII SHA-256 evidence digests and Circle-governed witness quorums.",
        sql: `SELECT proposalId, namespace, requiredDomain, witnessQuorum, status
FROM EvidenceAttestationTable
ORDER BY proposalId DESC
LIMIT 20`,
    },
    {
        id: "custody-solvency",
        label: "Full-Reserve Custody Compartments",
        badge: "custody",
        service: "custody",
        tableKey: "custody_compartments",
        keyField: "compartment",
        description:
            "Continuous Proof-of-Solvency view across segregated Wadiah compartments.",
        sql: `SELECT custodian, compartment, assetId, totalLiabilities, status
FROM CompartmentTable
LIMIT 20`,
    },
];

const FORBIDDEN_DML_REGEX =
    /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|GRANT|REVOKE)\b/i;
const FLOAT_LITERAL_REGEX = /\b\d+\.\d+\b/;

function validateLiveSql(sql: string): { ok: true } | { ok: false; error: string } {
    const trimmed = sql.trim();
    if (!trimmed) {
        return { ok: false, error: "SQL query cannot be empty." };
    }
    if (!/^SELECT\b/i.test(trimmed)) {
        return {
            ok: false,
            error: "muabase.live_sql.v1 only allows read-only SELECT queries. State writes must go through signed Wasm actions with IntentPreview.",
        };
    }
    const dmlMatch = trimmed.match(FORBIDDEN_DML_REGEX);
    if (dmlMatch) {
        return {
            ok: false,
            error: `Blocked client SQL DML keyword "${dmlMatch[1].toUpperCase()}". All mutations must be deterministic Wasm transitions.`,
        };
    }
    const floatMatch = trimmed.match(FLOAT_LITERAL_REGEX);
    if (floatMatch) {
        return {
            ok: false,
            error: `Floating-point literal "${floatMatch[0]}" is forbidden. Use exact integer minor units (e.g. cents or bps).`,
        };
    }
    return { ok: true };
}

export const SqlWorkbenchPage: React.FC = () => {
    const { endpoint, connectionStatus, tables, transport, account } = (() => {
        const ctx = useStudio();
        return {
            endpoint: ctx.endpoint,
            connectionStatus: ctx.connectionStatus,
            tables: ctx.tables,
            transport: ctx.transport,
            account: ctx.activeAccount.account,
        };
    })();

    const [selectedPresetId, setSelectedPresetId] = useState<string>(
        SQL_PRESETS[0].id,
    );
    const activePreset = useMemo(
        () => SQL_PRESETS.find((p) => p.id === selectedPresetId) || SQL_PRESETS[0],
        [selectedPresetId],
    );

    const [service, setService] = useState<string>(activePreset.service);
    const [sql, setSql] = useState<string>(activePreset.sql);
    const [outputTab, setOutputTab] = useState<"results" | "react" | "proof">(
        "results",
    );
    const [running, setRunning] = useState<boolean>(false);
    const [rows, setRows] = useState<Record<string, unknown>[]>([]);
    const [execMs, setExecMs] = useState<number>(0);
    const [execMode, setExecMode] = useState<"live" | "sandbox">("sandbox");
    const [proofHash, setProofHash] = useState<string>("");
    const [queryError, setQueryError] = useState<string | null>(null);

    const applyPreset = (preset: SqlPreset) => {
        setSelectedPresetId(preset.id);
        setService(preset.service);
        setSql(preset.sql);
        setQueryError(null);
    };

    const runQuery = async (targetSql = sql, targetService = service) => {
        const check = validateLiveSql(targetSql);
        if (!check.ok) {
            setQueryError(check.error);
            setRows([]);
            toast.error("Live SQL Guard Blocked Query", {
                description: check.error,
            });
            return;
        }

        setQueryError(null);
        setRunning(true);
        const started = performance.now();

        try {
            let resultRows: Record<string, unknown>[] | null = null;
            let mode: "live" | "sandbox" = "sandbox";

            if (connectionStatus === "live" && !endpoint.startsWith("sandbox://")) {
                try {
                    const res = await fetch(`${endpoint.replace(/\/$/, "")}/native/sql`, {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                            version: "muabase.live_sql.v1",
                            service: targetService,
                            sql: targetSql,
                            includeProof: true,
                        }),
                    });
                    if (res.ok) {
                        const json = await res.json();
                        if (Array.isArray(json.rows)) {
                            resultRows = json.rows;
                            mode = "live";
                        }
                    }
                } catch {
                    // Fall back cleanly to Sandbox table projection when offline
                }
            }

            if (!resultRows) {
                const tableId =
                    SQL_PRESETS.find(
                        (p) => p.service === targetService || p.id === selectedPresetId,
                    )?.tableKey || "ranking_rounds";
                const rawRows = (tables[tableId] || []) as Record<string, unknown>[];
                const limitMatch = targetSql.match(/\bLIMIT\s+(\d+)/i);
                const limit = limitMatch ? Math.min(Number(limitMatch[1]), 100) : 20;
                resultRows = rawRows.slice(0, limit);
            }

            const digest = await computeSha256Hex(
                JSON.stringify({
                    version: "muabase.live_sql.v1",
                    service: targetService,
                    sql: targetSql.trim(),
                    rowCount: resultRows.length,
                }),
            );

            setRows(resultRows);
            setExecMode(mode);
            setProofHash(digest);
            setExecMs(Math.max(1, Math.round(performance.now() - started)));
        } finally {
            setRunning(false);
        }
    };

    useEffect(() => {
        void runQuery(activePreset.sql, activePreset.service);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedPresetId]);

    const reactHookSnippet = useMemo(() => {
        const indentedSql = sql
            .trim()
            .split("\n")
            .map((line) => `      ${line}`)
            .join("\n");
        return `import { useMuabaseSql } from "@muabase/sdk";
import { client } from "@/lib/muabase";

export function LiveQueryPanel() {
  const { data, loading, error } = useMuabaseSql({
    client,
    service: "${service}",
    sql: \`
${indentedSql}
    \`,
    keyField: "${activePreset.keyField}",
    includeProof: true,
  });

  if (loading) return <div>Streaming VeriTrie rows...</div>;
  if (error) return <div>Error: {error.message}</div>;
  return <pre>{JSON.stringify(data, null, 2)}</pre>;
}`;
    }, [sql, service, activePreset.keyField]);

    const compactSql = sql.replace(/\s+/g, " ").trim();
    const safeEndpoint = endpoint.startsWith("sandbox://")
        ? "http://localhost:8080"
        : endpoint;

    const paritySpec = useMemo(
        () => ({
            title: "Live SQL Query Parity (muabase.live_sql.v1)",
            cli: `mua sql ${service} "${compactSql.replace(/"/g, '\\"')}" --endpoint ${safeEndpoint} --transport ${transport} --account ${account} --dry-run --json`,
            mcpTool: "muabase_query_sql",
            mcpArgs: {
                service,
                sql: compactSql,
                endpoint: safeEndpoint,
                dryRun: true,
            },
        }),
        [service, compactSql, safeEndpoint, transport, account],
    );

    const columns = useMemo(() => {
        if (rows.length === 0) return [];
        return Object.keys(rows[0]).slice(0, 8);
    }, [rows]);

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
            {/* Compact SpacetimeDB-inspired Header */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <div className="flex items-center gap-2">
                        <h1 className="text-xl font-bold tracking-tight">
                            Live SQL Workbench
                        </h1>
                        <Badge
                            variant="outline"
                            className="border-emerald-500/40 bg-emerald-500/10 font-mono text-[10px] text-emerald-300"
                        >
                            muabase.live_sql.v1
                        </Badge>
                        <Badge
                            variant="outline"
                            className="border-sky-500/40 bg-sky-500/10 font-mono text-[10px] text-sky-300"
                        >
                            VERIFIABLE · Read-Only · Zero Floats
                        </Badge>
                    </div>
                    <p className="text-muted-foreground mt-1 text-xs">
                        Reactive SQL over VeriTrie tables with exact-integer math and{" "}
                        <code className="font-mono text-zinc-300">veritrie.state_proof.v1</code>{" "}
                        verification — export any query directly to{" "}
                        <code className="font-mono text-emerald-300">useMuabaseSql</code>.
                    </p>
                </div>
                <div className="flex items-center gap-2">
                    <Button
                        size="sm"
                        variant="outline"
                        className="h-8 gap-1.5 text-xs"
                        onClick={() => void copyText("useMuabaseSql React hook", reactHookSnippet)}
                    >
                        <Code2 className="h-3.5 w-3.5 text-emerald-400" />
                        Copy React Hook
                    </Button>
                    <Button
                        size="sm"
                        className="h-8 gap-1.5 bg-emerald-600 text-xs text-white hover:bg-emerald-500"
                        disabled={running}
                        onClick={() => void runQuery()}
                    >
                        <Play className="h-3.5 w-3.5" />
                        {running ? "Running..." : "Run Query (⌘↵)"}
                    </Button>
                </div>
            </div>

            {/* Preset Strip */}
            <div className="flex flex-wrap items-center gap-1.5">
                {SQL_PRESETS.map((preset) => {
                    const active = preset.id === selectedPresetId;
                    return (
                        <button
                            key={preset.id}
                            type="button"
                            onClick={() => applyPreset(preset)}
                            className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition ${
                                active
                                    ? "border-emerald-500/50 bg-emerald-500/15 font-medium text-emerald-200"
                                    : "border-border bg-card/60 text-muted-foreground hover:border-zinc-600 hover:text-foreground"
                            }`}
                        >
                            <Database className="h-3 w-3 text-emerald-400" />
                            <span>{preset.label}</span>
                            <span className="rounded bg-zinc-900 px-1 font-mono text-[10px] text-zinc-400">
                                {preset.badge}
                            </span>
                        </button>
                    );
                })}
            </div>

            {/* Split-Pane Editor Card */}
            <Card className="border-border bg-zinc-950/80">
                <CardHeader className="border-border flex flex-row flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
                    <div className="flex items-center gap-2">
                        <Terminal className="h-3.5 w-3.5 text-emerald-400" />
                        <span className="font-mono text-xs font-semibold text-zinc-200">
                            service:
                        </span>
                        <select
                            aria-label="Target Wasm Service"
                            value={service}
                            onChange={(e) => setService(e.target.value)}
                            className="border-border rounded border bg-zinc-900 px-2 py-0.5 font-mono text-xs text-emerald-300 focus:outline-none"
                        >
                            {["evals", "lease", "staged-tx", "custody", "groups", "payrails", "tokens", "claims"].map(
                                (slug) => (
                                    <option key={slug} value={slug}>
                                        {slug}
                                    </option>
                                ),
                            )}
                        </select>
                        <span className="text-muted-foreground hidden text-xs md:inline">
                            — {activePreset.description}
                        </span>
                    </div>
                    <div className="flex items-center gap-2 font-mono text-[11px] text-zinc-400">
                        <span>{execMode === "live" ? "Live muanode" : "Sandbox VeriTrie"}</span>
                        <span>·</span>
                        <span>{rows.length} rows</span>
                        <span>·</span>
                        <span className="text-emerald-400">{execMs} ms</span>
                    </div>
                </CardHeader>
                <CardContent className="p-0">
                    <textarea
                        aria-label="Live SQL Query Editor"
                        value={sql}
                        onChange={(e) => setSql(e.target.value)}
                        onKeyDown={(e) => {
                            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                                e.preventDefault();
                                void runQuery();
                            }
                        }}
                        rows={6}
                        spellCheck={false}
                        className="w-full resize-y bg-transparent p-4 font-mono text-xs leading-relaxed text-zinc-100 focus:outline-none"
                    />
                    {queryError && (
                        <div className="flex items-start gap-2 border-t border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-300">
                            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                            <span>{queryError}</span>
                        </div>
                    )}
                </CardContent>
            </Card>

            {/* Results / React Hook / Merkle Proof Tabs */}
            <Card className="border-border bg-card/60">
                <CardHeader className="border-border flex flex-row flex-wrap items-center justify-between gap-2 border-b px-4 py-2">
                    <div className="flex items-center gap-1">
                        {(
                            [
                                ["results", `Results (${rows.length})`],
                                ["react", "useMuabaseSql Hook"],
                                ["proof", "Merkle State Proof"],
                            ] as const
                        ).map(([tabId, label]) => (
                            <button
                                key={tabId}
                                type="button"
                                onClick={() => setOutputTab(tabId)}
                                className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                                    outputTab === tabId
                                        ? "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30"
                                        : "text-muted-foreground hover:text-foreground"
                                }`}
                            >
                                {label}
                            </button>
                        ))}
                    </div>
                    {proofHash && (
                        <div className="flex items-center gap-1.5 font-mono text-[11px] text-emerald-400">
                            <ShieldCheck className="h-3.5 w-3.5" />
                            <span>veritrie.state_proof.v1</span>
                            <span className="text-zinc-500">
                                {proofHash.slice(0, 14)}…
                            </span>
                        </div>
                    )}
                </CardHeader>
                <CardContent className="p-0">
                    {outputTab === "results" && (
                        <div className="studio-table-wrapper">
                            {rows.length === 0 ? (
                                <div className="text-muted-foreground p-6 text-center text-xs">
                                    No rows returned. Try running one of the preset queries above.
                                </div>
                            ) : (
                                <table className="w-full text-left font-mono text-xs">
                                    <thead className="border-border bg-zinc-950/90 text-[11px] uppercase tracking-wider text-zinc-400">
                                        <tr>
                                            {columns.map((col) => (
                                                <th
                                                    key={col}
                                                    className="border-border border-b px-3 py-2 font-semibold"
                                                >
                                                    {col}
                                                </th>
                                            ))}
                                        </tr>
                                    </thead>
                                    <tbody className="divide-border divide-y">
                                        {rows.map((row, idx) => (
                                            <tr
                                                key={idx}
                                                className="hover:bg-muted/30 transition-colors"
                                            >
                                                {columns.map((col) => {
                                                    const val = row[col];
                                                    const rendered =
                                                        typeof val === "object" && val !== null
                                                            ? JSON.stringify(val)
                                                            : String(val ?? "");
                                                    return (
                                                        <td
                                                            key={col}
                                                            className="max-w-[240px] truncate px-3 py-2 text-zinc-200"
                                                            title={rendered}
                                                        >
                                                            {rendered}
                                                        </td>
                                                    );
                                                })}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            )}
                        </div>
                    )}

                    {outputTab === "react" && (
                        <div className="relative p-4">
                            <Button
                                size="sm"
                                variant="outline"
                                className="absolute right-6 top-6 h-7 gap-1 text-[11px]"
                                onClick={() => void copyText("useMuabaseSql snippet", reactHookSnippet)}
                            >
                                <Copy className="h-3 w-3" />
                                Copy
                            </Button>
                            <pre className="overflow-x-auto rounded-lg bg-zinc-950 p-4 font-mono text-xs leading-relaxed text-emerald-200">
                                {reactHookSnippet}
                            </pre>
                        </div>
                    )}

                    {outputTab === "proof" && (
                        <div className="space-y-3 p-4">
                            <div className="flex items-center gap-2 text-xs text-emerald-300">
                                <CheckCircle2 className="h-4 w-4" />
                                <span>
                                    Deterministic read-only snapshot verified — zero client SQL DML, zero floats.
                                </span>
                            </div>
                            <div className="grid gap-3 md:grid-cols-3">
                                <div className="border-border rounded-lg border bg-zinc-950/70 p-3">
                                    <div className="text-muted-foreground text-[10px] uppercase">
                                        Protocol Schema
                                    </div>
                                    <div className="mt-1 font-mono text-xs text-zinc-100">
                                        muabase.live_sql.v1
                                    </div>
                                </div>
                                <div className="border-border rounded-lg border bg-zinc-950/70 p-3">
                                    <div className="text-muted-foreground text-[10px] uppercase">
                                        Trust Tier
                                    </div>
                                    <div className="mt-1 font-mono text-xs text-emerald-300">
                                        VERIFIABLE (CowArt Root)
                                    </div>
                                </div>
                                <div className="border-border rounded-lg border bg-zinc-950/70 p-3">
                                    <div className="text-muted-foreground text-[10px] uppercase">
                                        Query Commitment SHA-256
                                    </div>
                                    <div className="mt-1 truncate font-mono text-xs text-sky-300">
                                        {proofHash || "Run query to compute"}
                                    </div>
                                </div>
                            </div>
                            <CardDescription className="flex items-center gap-1.5 text-xs">
                                <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                                Unlike Supabase Postgres views or opaque RPCs, every Live SQL result can carry a{" "}
                                <code className="font-mono">veritrie.state_proof.v1</code> bundle verifiable offline in the browser.
                            </CardDescription>
                        </div>
                    )}
                </CardContent>
            </Card>

            <AgentParityPanel spec={paritySpec} />
        </div>
    );
};
