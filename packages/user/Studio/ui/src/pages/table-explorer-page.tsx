import React, { useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import {
    Activity,
    ArrowDown,
    ArrowUp,
    ArrowUpDown,
    Copy,
    Database,
    Download,
    Eye,
    Filter,
    KeyRound,
    Play,
    Plus,
    Search,
    ShieldCheck,
    Table2,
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

import { useStudio } from "../context/studio-context";
import { STUDIO_TABLES, StudioTableDefinition } from "../lib/studio-data";

function formatCellValue(
    value: any,
    type: StudioTableDefinition["columns"][number]["type"],
): React.ReactNode {
    if (value === undefined || value === null) {
        return <span className="text-muted-foreground italic">null</span>;
    }
    switch (type) {
        case "bps":
            return (
                <span className="font-mono text-emerald-400">
                    {Number(value)} bps ({(Number(value) / 100).toFixed(2)}%)
                </span>
            );
        case "usd4":
            return (
                <span className="font-mono font-medium">
                    $
                    {(Number(value) / 10000).toLocaleString(undefined, {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                    })}
                </span>
            );
        case "cents":
            return (
                <span className="font-mono font-medium">
                    $
                    {(Number(value) / 100).toLocaleString(undefined, {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                    })}
                </span>
            );
        case "hash": {
            const str = String(value);
            const short =
                str.length > 18
                    ? `${str.slice(0, 10)}…${str.slice(-6)}`
                    : str;
            return (
                <code
                    title={str}
                    className="bg-muted rounded px-1.5 py-0.5 font-mono text-[11px] text-amber-300"
                >
                    {short}
                </code>
            );
        }
        case "badge":
            return (
                <Badge variant="outline" className="font-mono text-[11px]">
                    {String(value)}
                </Badge>
            );
        case "boolean":
            return value ? (
                <Badge className="bg-emerald-500/20 text-[10px] text-emerald-300">
                    True
                </Badge>
            ) : (
                <Badge variant="secondary" className="text-[10px]">
                    False
                </Badge>
            );
        default:
            return <span>{String(value)}</span>;
    }
}

export const TableExplorerPage: React.FC = () => {
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const { tables, term, client, connectionStatus } = useStudio();

    const selectedTableId =
        searchParams.get("table") || STUDIO_TABLES[0].id;
    const selectedTable = useMemo(
        () =>
            STUDIO_TABLES.find((t) => t.id === selectedTableId) ??
            STUDIO_TABLES[0],
        [selectedTableId],
    );

    const [tableSearch, setTableSearch] = useState<string>("");
    const [filterText, setFilterText] = useState<string>("");
    const [activeView, setActiveView] = useState<"data" | "schema" | "subscribe">(
        "data",
    );
    const [sortKey, setSortKey] = useState<string | null>(null);
    const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
    const [inspectedRow, setInspectedRow] = useState<Record<string, any> | null>(
        null,
    );
    const [proofPreview, setProofPreview] = useState<string | null>(null);

    const visibleTables = useMemo(() => {
        const q = tableSearch.trim().toLowerCase();
        if (!q) return STUDIO_TABLES;
        return STUDIO_TABLES.filter(
            (t) =>
                t.tableName.toLowerCase().includes(q) ||
                t.service.toLowerCase().includes(q) ||
                term(t.canonicalKey).toLowerCase().includes(q),
        );
    }, [tableSearch, term]);

    const rows = tables[selectedTable.id] || [];

    const filteredRows = useMemo(() => {
        const q = filterText.trim().toLowerCase();
        const base = q
            ? rows.filter((row) =>
                  Object.values(row).some((val) =>
                      String(val).toLowerCase().includes(q),
                  ),
              )
            : [...rows];

        if (sortKey) {
            base.sort((a, b) => {
                const av = a[sortKey];
                const bv = b[sortKey];
                if (typeof av === "number" && typeof bv === "number") {
                    return sortDir === "asc" ? av - bv : bv - av;
                }
                return sortDir === "asc"
                    ? String(av ?? "").localeCompare(String(bv ?? ""))
                    : String(bv ?? "").localeCompare(String(av ?? ""));
            });
        }
        return base;
    }, [rows, filterText, sortKey, sortDir]);

    const tableCssVars = useMemo(() => {
        const vars: Record<string, string> = {};
        selectedTable.columns.forEach((col, idx) => {
            vars[`--label-${idx + 1}`] = `"${col.label}"`;
        });
        return vars as React.CSSProperties;
    }, [selectedTable]);

    const toggleSort = (key: string) => {
        if (sortKey === key) {
            setSortDir((d) => (d === "asc" ? "desc" : "asc"));
        } else {
            setSortKey(key);
            setSortDir("asc");
        }
    };

    const hookSnippet = `const { data, loading, error } = useMuabaseTable({
  client,
  service: "${selectedTable.service}",
  table: "${selectedTable.tableName}",
  transport: "sse",
  query: \`${selectedTable.graphqlQuery.replace(/\s+/g, " ").trim()}\`,
  pollIntervalMs: 2000,
});`;

    const mcpCallSnippet = JSON.stringify(
        {
            tool: "muabase_query_graphql",
            arguments: {
                service: selectedTable.service,
                query: selectedTable.graphqlQuery.replace(/\s+/g, " ").trim(),
            },
        },
        null,
        2,
    );

    const exportJson = () => {
        const blob = new Blob([JSON.stringify(filteredRows, null, 2)], {
            type: "application/json",
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${selectedTable.tableName}.json`;
        a.click();
        URL.revokeObjectURL(url);
        toast.success(`Exported ${filteredRows.length} rows as JSON`);
    };

    const exportCsv = () => {
        const headers = selectedTable.columns.map((c) => c.key);
        const csvLines = [
            headers.join(","),
            ...filteredRows.map((row) =>
                headers
                    .map((h) => JSON.stringify(row[h] ?? ""))
                    .join(","),
            ),
        ];
        const blob = new Blob([csvLines.join("\n")], { type: "text/csv" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${selectedTable.tableName}.csv`;
        a.click();
        URL.revokeObjectURL(url);
        toast.success(`Exported ${filteredRows.length} rows as CSV`);
    };

    const activeRow = inspectedRow ?? filteredRows[0] ?? null;

    const handleFetchMerkleProof = async () => {
        if (!activeRow) return;
        const pk = activeRow[selectedTable.primaryKey];
        const keyUtf8 = `${selectedTable.service}:${selectedTable.tableName}:${pk}`;
        if (connectionStatus === "live") {
            try {
                const proof = await client.fetchStateProof({
                    db: "service",
                    keyUtf8,
                });
                setProofPreview(JSON.stringify(proof, null, 2));
                toast.success("Fetched live veritrie.state_proof.v1 proof");
                return;
            } catch {
                // fall through to sandbox preview
            }
        }
        setProofPreview(
            JSON.stringify(
                {
                    version: "veritrie.state_proof.v1",
                    mode: "sandbox-preview",
                    endpoint: `${client.endpoint}/native/proof/state`,
                    request: { db: "service", keyUtf8 },
                    verifyCommand:
                        "node tools/verify-merkle-proof.mjs --proof proof.json",
                    mcpTool: "muabase_verify_merkle_proof",
                },
                null,
                2,
            ),
        );
        toast.info("Showing Merkle proof request template (Sandbox Mode)");
    };

    return (
        <div className="mx-auto max-w-7xl space-y-6">
            {/* Header */}
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                <div>
                    <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
                        <Database className="h-6 w-6 text-emerald-400" />
                        VeriTrie Real-Time Table Explorer
                    </h1>
                    <p className="text-muted-foreground text-xs">
                        Browse all {STUDIO_TABLES.length} memory-mapped Wasm
                        service tables with sorting, schema inspection, CSV/JSON
                        export, and Merkle state proofs.
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={exportCsv}
                        className="text-xs"
                    >
                        <Download className="mr-1.5 h-3.5 w-3.5" />
                        CSV
                    </Button>
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={exportJson}
                        className="text-xs"
                    >
                        <Download className="mr-1.5 h-3.5 w-3.5" />
                        JSON
                    </Button>
                    <Button
                        size="sm"
                        onClick={() =>
                            navigate(
                                `/actions?service=${selectedTable.service}`,
                            )
                        }
                        className="bg-emerald-600 text-white hover:bg-emerald-500"
                    >
                        <Plus className="mr-1.5 h-3.5 w-3.5" />
                        Run Action on &quot;{selectedTable.service}&quot;
                    </Button>
                </div>
            </div>

            <div className="grid gap-6 lg:grid-cols-12">
                {/* Left Table Selector Sidebar */}
                <div className="space-y-2.5 lg:col-span-3">
                    <div className="relative">
                        <Search className="text-muted-foreground absolute top-2.5 left-2.5 h-3.5 w-3.5" />
                        <input
                            type="search"
                            placeholder={`Filter ${STUDIO_TABLES.length} tables...`}
                            value={tableSearch}
                            onChange={(e) => setTableSearch(e.target.value)}
                            className="border-border bg-background w-full rounded-md border py-1.5 pr-3 pl-8 text-xs focus:outline-none"
                        />
                    </div>
                    <div className="max-h-[580px] space-y-1.5 overflow-y-auto pr-0.5">
                        {visibleTables.map((tbl) => {
                            const active = tbl.id === selectedTable.id;
                            const count = (tables[tbl.id] || []).length;
                            return (
                                <button
                                    key={tbl.id}
                                    type="button"
                                    onClick={() => {
                                        setSearchParams({ table: tbl.id });
                                        setInspectedRow(null);
                                        setProofPreview(null);
                                        setSortKey(null);
                                    }}
                                    className={`flex w-full flex-col rounded-lg border p-2.5 text-left transition-colors ${
                                        active
                                            ? "border-emerald-500/50 bg-emerald-500/10"
                                            : "border-border bg-card/50 hover:bg-muted/50"
                                    }`}
                                >
                                    <div className="flex items-center justify-between">
                                        <span className="font-mono text-xs font-semibold">
                                            {tbl.tableName}
                                        </span>
                                        <Badge
                                            variant="secondary"
                                            className="font-mono text-[10px]"
                                        >
                                            {count}
                                        </Badge>
                                    </div>
                                    <div className="mt-1 flex items-center justify-between text-[11px]">
                                        <span className="font-mono text-emerald-400">
                                            {tbl.service}
                                        </span>
                                        <span className="text-muted-foreground truncate pl-2">
                                            {term(tbl.canonicalKey)}
                                        </span>
                                    </div>
                                </button>
                            );
                        })}
                    </div>
                </div>

                {/* Right Table Data Grid, Schema & Inspector */}
                <div className="space-y-4 lg:col-span-9">
                    <Card>
                        <CardHeader className="pb-3">
                            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                                <div>
                                    <div className="flex flex-wrap items-center gap-2">
                                        <CardTitle className="font-mono text-lg">
                                            {selectedTable.tableName}
                                        </CardTitle>
                                        <Badge
                                            variant="outline"
                                            className="border-emerald-500/40 font-mono text-xs text-emerald-400"
                                        >
                                            &quot;{selectedTable.service}&quot;
                                        </Badge>
                                        <Badge
                                            variant="secondary"
                                            className="text-xs"
                                        >
                                            {term(selectedTable.canonicalKey)}
                                        </Badge>
                                    </div>
                                    <CardDescription className="mt-1 text-xs">
                                        {selectedTable.description}
                                    </CardDescription>
                                </div>

                                <div className="bg-muted inline-flex shrink-0 rounded-lg p-1">
                                    {(
                                        [
                                            ["data", "Data"],
                                            ["schema", "Schema"],
                                            ["subscribe", "Live Hook & MCP"],
                                        ] as const
                                    ).map(([tab, label]) => (
                                        <button
                                            key={tab}
                                            type="button"
                                            onClick={() => setActiveView(tab)}
                                            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                                                activeView === tab
                                                    ? "bg-emerald-600 text-white"
                                                    : "text-muted-foreground hover:text-foreground"
                                            }`}
                                        >
                                            {label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        </CardHeader>

                        <CardContent className="space-y-4">
                            {activeView === "data" && (
                                <>
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <div className="relative w-full sm:w-72">
                                            <Search className="text-muted-foreground absolute top-2.5 left-2.5 h-3.5 w-3.5" />
                                            <input
                                                type="search"
                                                placeholder="Search rows by any column..."
                                                value={filterText}
                                                onChange={(e) =>
                                                    setFilterText(e.target.value)
                                                }
                                                aria-label="Filter table rows"
                                                className="border-border bg-background w-full rounded-md border py-1.5 pr-3 pl-8 text-xs focus:outline-none"
                                            />
                                        </div>
                                        <span className="text-muted-foreground font-mono text-[11px]">
                                            Click column headers to sort &bull; Click row to inspect leaf
                                        </span>
                                    </div>

                                    <div
                                        tabIndex={0}
                                        role="region"
                                        aria-labelledby="studio-table-caption"
                                        className="studio-table-wrapper border-border rounded-lg border"
                                    >
                                        <table
                                            style={tableCssVars}
                                            className="text-left text-xs"
                                        >
                                            <caption
                                                id="studio-table-caption"
                                                className="sr-only"
                                            >
                                                {selectedTable.tableName} in Wasm
                                                service {selectedTable.service}
                                            </caption>
                                            <thead className="bg-muted/90 text-muted-foreground border-b backdrop-blur">
                                                <tr>
                                                    {selectedTable.columns.map(
                                                        (col) => (
                                                            <th
                                                                key={col.key}
                                                                scope="col"
                                                                className="border-border border-b px-3.5 py-2.5 font-mono text-[11px] font-semibold whitespace-nowrap"
                                                            >
                                                                <button
                                                                    type="button"
                                                                    onClick={() =>
                                                                        toggleSort(
                                                                            col.key,
                                                                        )
                                                                    }
                                                                    className="hover:text-foreground inline-flex items-center gap-1"
                                                                >
                                                                    {col.label}
                                                                    {sortKey ===
                                                                    col.key ? (
                                                                        sortDir ===
                                                                        "asc" ? (
                                                                            <ArrowUp className="h-3 w-3 text-emerald-400" />
                                                                        ) : (
                                                                            <ArrowDown className="h-3 w-3 text-emerald-400" />
                                                                        )
                                                                    ) : (
                                                                        <ArrowUpDown className="h-3 w-3 opacity-40" />
                                                                    )}
                                                                </button>
                                                            </th>
                                                        ),
                                                    )}
                                                    <th
                                                        scope="col"
                                                        className="border-border border-b px-3.5 py-2.5 text-right font-mono text-[11px] font-semibold"
                                                    >
                                                        Inspect
                                                    </th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-border divide-y">
                                                {filteredRows.length === 0 ? (
                                                    <tr>
                                                        <td
                                                            colSpan={
                                                                selectedTable
                                                                    .columns
                                                                    .length + 1
                                                            }
                                                            className="text-muted-foreground py-8 text-center text-xs"
                                                        >
                                                            No matching rows
                                                            found in{" "}
                                                            {
                                                                selectedTable.tableName
                                                            }
                                                            .
                                                        </td>
                                                    </tr>
                                                ) : (
                                                    filteredRows.map(
                                                        (row, rIdx) => {
                                                            const pkVal =
                                                                row[
                                                                    selectedTable
                                                                        .primaryKey
                                                                ] ?? rIdx;
                                                            const firstCol =
                                                                selectedTable
                                                                    .columns[0];
                                                            const restCols =
                                                                selectedTable.columns.slice(
                                                                    1,
                                                                );
                                                            const isSelected =
                                                                activeRow &&
                                                                activeRow[
                                                                    selectedTable
                                                                        .primaryKey
                                                                ] === pkVal;
                                                            return (
                                                                <tr
                                                                    key={String(
                                                                        pkVal,
                                                                    )}
                                                                    onClick={() => {
                                                                        setInspectedRow(
                                                                            row,
                                                                        );
                                                                        setProofPreview(
                                                                            null,
                                                                        );
                                                                    }}
                                                                    className={`cursor-pointer transition-colors ${
                                                                        isSelected
                                                                            ? "bg-emerald-500/10"
                                                                            : "hover:bg-muted/40"
                                                                    }`}
                                                                >
                                                                    <th
                                                                        scope="row"
                                                                        className="border-border border-r px-3.5 py-2.5 font-mono font-semibold whitespace-nowrap text-emerald-400"
                                                                    >
                                                                        {typeof row[
                                                                            firstCol
                                                                                .key
                                                                        ] ===
                                                                        "number"
                                                                            ? `#${row[firstCol.key]}`
                                                                            : String(
                                                                                  row[
                                                                                      firstCol
                                                                                          .key
                                                                                  ],
                                                                              )}
                                                                    </th>
                                                                    {restCols.map(
                                                                        (
                                                                            col,
                                                                        ) => (
                                                                            <td
                                                                                key={
                                                                                    col.key
                                                                                }
                                                                                className="px-3.5 py-2.5 whitespace-nowrap"
                                                                            >
                                                                                {formatCellValue(
                                                                                    row[
                                                                                        col
                                                                                            .key
                                                                                    ],
                                                                                    col.type,
                                                                                )}
                                                                            </td>
                                                                        ),
                                                                    )}
                                                                    <td className="px-3.5 py-2.5 text-right">
                                                                        <Button
                                                                            variant="ghost"
                                                                            size="sm"
                                                                            onClick={(
                                                                                e,
                                                                            ) => {
                                                                                e.stopPropagation();
                                                                                setInspectedRow(
                                                                                    row,
                                                                                );
                                                                            }}
                                                                            className="h-6 px-2 text-[11px]"
                                                                        >
                                                                            <Eye className="mr-1 h-3 w-3" />
                                                                            Leaf
                                                                        </Button>
                                                                    </td>
                                                                </tr>
                                                            );
                                                        },
                                                    )
                                                )}
                                            </tbody>
                                        </table>
                                    </div>

                                    <div className="text-muted-foreground flex flex-wrap items-center justify-between gap-2 text-xs">
                                        <span className="flex items-center gap-1.5">
                                            <Activity className="h-3.5 w-3.5 text-emerald-400" />
                                            Showing {filteredRows.length} of{" "}
                                            {rows.length} rows in{" "}
                                            <code className="text-foreground">
                                                {selectedTable.tableName}
                                            </code>
                                        </span>
                                        <span className="flex items-center gap-1.5 font-mono text-[11px]">
                                            <Filter className="h-3 w-3" />
                                            Endpoint: /api/
                                            {selectedTable.service}/graphql
                                        </span>
                                    </div>
                                </>
                            )}

                            {activeView === "schema" && (
                                <div className="space-y-4">
                                    {selectedTable.invariantNote && (
                                        <div className="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs">
                                            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                                            <div>
                                                <span className="font-semibold text-emerald-300">
                                                    Table Invariant:{" "}
                                                </span>
                                                <span className="text-zinc-200">
                                                    {selectedTable.invariantNote}
                                                </span>
                                            </div>
                                        </div>
                                    )}

                                    <div className="flex flex-wrap items-center gap-2 text-xs">
                                        <span className="text-muted-foreground flex items-center gap-1 font-semibold">
                                            <KeyRound className="h-3.5 w-3.5 text-amber-400" />
                                            Indexes:
                                        </span>
                                        {(
                                            selectedTable.indexes || [
                                                `${selectedTable.primaryKey} (PK)`,
                                            ]
                                        ).map((idx) => (
                                            <Badge
                                                key={idx}
                                                variant="outline"
                                                className="font-mono text-[11px]"
                                            >
                                                {idx}
                                            </Badge>
                                        ))}
                                    </div>

                                    <div className="border-border overflow-hidden rounded-lg border">
                                        <table className="w-full text-left text-xs">
                                            <thead className="bg-muted/80 text-muted-foreground border-b">
                                                <tr>
                                                    <th className="px-3.5 py-2 font-mono">
                                                        Column
                                                    </th>
                                                    <th className="px-3.5 py-2 font-mono">
                                                        Display Label
                                                    </th>
                                                    <th className="px-3.5 py-2 font-mono">
                                                        Wire / Scale Type
                                                    </th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-border divide-y">
                                                {selectedTable.columns.map(
                                                    (col) => (
                                                        <tr key={col.key}>
                                                            <td className="px-3.5 py-2 font-mono font-semibold text-emerald-400">
                                                                {col.key}
                                                                {col.key ===
                                                                    selectedTable.primaryKey && (
                                                                    <Badge className="ml-2 bg-amber-500/20 text-[10px] text-amber-300">
                                                                        PK
                                                                    </Badge>
                                                                )}
                                                            </td>
                                                            <td className="px-3.5 py-2">
                                                                {col.label}
                                                            </td>
                                                            <td className="px-3.5 py-2 font-mono text-zinc-300">
                                                                {col.type}
                                                            </td>
                                                        </tr>
                                                    ),
                                                )}
                                            </tbody>
                                        </table>
                                    </div>
                                </div>
                            )}

                            {activeView === "subscribe" && (
                                <div className="grid gap-4 md:grid-cols-2">
                                    <div className="space-y-2">
                                        <div className="flex items-center justify-between">
                                            <span className="flex items-center gap-1.5 text-xs font-semibold">
                                                <Table2 className="h-3.5 w-3.5 text-emerald-400" />
                                                React Live Subscription Hook
                                            </span>
                                            <Button
                                                size="sm"
                                                variant="outline"
                                                onClick={() => {
                                                    navigator.clipboard.writeText(
                                                        hookSnippet,
                                                    );
                                                    toast.success(
                                                        "Copied useMuabaseTable hook",
                                                    );
                                                }}
                                                className="h-7 text-xs"
                                            >
                                                <Copy className="mr-1 h-3 w-3" />
                                                Copy
                                            </Button>
                                        </div>
                                        <pre className="border-border overflow-x-auto rounded-lg border bg-zinc-950 p-3 font-mono text-xs text-emerald-300">
                                            {hookSnippet}
                                        </pre>
                                    </div>

                                    <div className="space-y-2">
                                        <div className="flex items-center justify-between">
                                            <span className="text-xs font-semibold">
                                                MCP Tool Call (for AI Agents)
                                            </span>
                                            <Button
                                                size="sm"
                                                variant="outline"
                                                onClick={() => {
                                                    navigator.clipboard.writeText(
                                                        mcpCallSnippet,
                                                    );
                                                    toast.success(
                                                        "Copied MCP tool call JSON",
                                                    );
                                                }}
                                                className="h-7 text-xs"
                                            >
                                                <Copy className="mr-1 h-3 w-3" />
                                                Copy
                                            </Button>
                                        </div>
                                        <pre className="border-border overflow-x-auto rounded-lg border bg-zinc-950 p-3 font-mono text-xs text-amber-200">
                                            {mcpCallSnippet}
                                        </pre>
                                    </div>
                                </div>
                            )}
                        </CardContent>
                    </Card>

                    {/* Row JSON Inspector & Merkle Proof + GraphQL Preview */}
                    <div className="grid gap-4 md:grid-cols-2">
                        <Card>
                            <CardHeader className="pb-2">
                                <div className="flex items-center justify-between gap-2">
                                    <CardTitle className="text-xs font-semibold uppercase">
                                        Selected Row (VeriTrie Leaf JSON)
                                    </CardTitle>
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={handleFetchMerkleProof}
                                        className="h-6 px-2 text-[11px] text-emerald-400"
                                    >
                                        <ShieldCheck className="mr-1 h-3 w-3" />
                                        Merkle Proof
                                    </Button>
                                </div>
                            </CardHeader>
                            <CardContent className="space-y-2">
                                <pre className="bg-muted/50 max-h-48 overflow-auto rounded-md p-3 font-mono text-xs text-emerald-300">
                                    {JSON.stringify(activeRow ?? {}, null, 2)}
                                </pre>
                                {proofPreview && (
                                    <pre className="border-emerald-500/30 bg-zinc-950 max-h-40 overflow-auto rounded-md border p-2.5 font-mono text-[11px] text-sky-300">
                                        {proofPreview}
                                    </pre>
                                )}
                            </CardContent>
                        </Card>

                        <Card>
                            <CardHeader className="pb-2">
                                <div className="flex items-center justify-between">
                                    <CardTitle className="text-xs font-semibold uppercase">
                                        Live GraphQL Query (
                                        {selectedTable.service})
                                    </CardTitle>
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={() =>
                                            navigate(
                                                `/actions?service=${selectedTable.service}&tab=graphql`,
                                            )
                                        }
                                        className="h-6 px-2 text-[11px] text-emerald-400"
                                    >
                                        <Play className="mr-1 h-3 w-3" />
                                        Open in Playground
                                    </Button>
                                </div>
                            </CardHeader>
                            <CardContent>
                                <pre className="bg-muted/50 max-h-48 overflow-auto rounded-md p-3 font-mono text-xs text-amber-200">
                                    {selectedTable.graphqlQuery}
                                </pre>
                            </CardContent>
                        </Card>
                    </div>
                </div>
            </div>
        </div>
    );
};
