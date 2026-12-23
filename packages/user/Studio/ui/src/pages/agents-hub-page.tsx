import React, { useMemo, useState } from "react";
import { toast } from "sonner";
import {
    Bot,
    CheckCircle2,
    Copy,
    FileCode2,
    Play,
    Plug,
    ShieldCheck,
    Sparkles,
    Terminal,
    Wrench,
} from "lucide-react";

import {
    assertZakatTamlikSplitInvariant,
} from "@muabase/headless-sdk";
import { Badge } from "@shared/shadcn/ui/badge";
import { Button } from "@shared/shadcn/ui/button";
import {
    Card,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
} from "@shared/shadcn/ui/card";

import { computeSha256Hex, useStudio } from "../context/studio-context";
import {
    CANONICAL_TERMINOLOGY,
    STUDIO_CANONICAL_SERVICES,
} from "../lib/studio-data";
import {
    buildStudioIntentPreview,
    computeGovernedCommercialSplitCents,
    evaluateStudioSolvency,
    validateStudioActionInvariants,
} from "../lib/studio-invariants";
import {
    buildStudioCloudIntentPreview,
    buildStudioPortableExitBundle,
    createDefaultCloudManifest,
    evaluateStudioHybridBftTopology,
    verifyStudioAnchorBundle,
} from "../lib/studio-cloud";

type AgentTarget =
    | "claude"
    | "cursor"
    | "codex"
    | "antigravity"
    | "vscode"
    | "windsurf";

type McpDemoTool =
    | "muabase_list_services"
    | "muabase_get_invariants"
    | "muabase_translate_term"
    | "muabase_compute_split"
    | "muabase_hash_evidence"
    | "muabase_preview_intent"
    | "muabase_check_solvency"
    | "muabase_validate_action"
    | "muabase_query_graphql"
    | "muabase_query_sql"
    | "muabase_call_action"
    | "muabase_fetch_state_proof"
    | "muabase_verify_merkle_proof"
    | "muabase_health"
    | "muabase_scaffold_app"
    | "muabase_cloud_manage"
    | "muabase_cloud_verify_anchor";

export const AgentsHubPage: React.FC = () => {
    const {
        endpoint,
        transport,
        locale,
        activeAccount,
        executeGraphqlQuery,
        executeStudioAction,
    } = useStudio();

    const [target, setTarget] = useState<AgentTarget>("claude");
    const [selectedTool, setSelectedTool] = useState<McpDemoTool>(
        "muabase_preview_intent",
    );
    const [toolArgsJson, setToolArgsJson] = useState<string>(
        JSON.stringify(
            {
                service: "payrails",
                action: "createZakatRemittanceSplit",
                custodyMode: "WADIAH_TRUST",
                reversibility: "REVERSIBLE",
                params: {
                    attestation_id: "1",
                    corridor_jurisdiction: "TR",
                    mode: "ZAKAT_TAMLIK_100",
                    protocol_fee_deduction: "0",
                    recipient_commitment_hash: `0x${"11".repeat(32)}`,
                    sadaqah_tip_amount: "0",
                    settlement_track: "CUSTODIAL_ATOMIC",
                    zakat_principal_amount: "100000",
                },
                flows: [
                    {
                        from: "donor",
                        to: "custody-tr",
                        amount: 100000,
                        compartment: "ZAKAT_TRUST",
                    },
                ],
            },
            null,
            2,
        ),
    );
    const [toolOutput, setToolOutput] = useState<string>("");

    const oneLineSetup = `node tools/muabase-cli/bin/muabase.mjs setup --target ${target} --endpoint ${endpoint} --transport ${transport} --account ${activeAccount.account} --locale ${locale}`;

    const targetConfigs = useMemo<
        Record<
            AgentTarget,
            { label: string; filePath: string; note: string; snippet: string }
        >
    >(() => {
        const jsonServer = {
            command: "node",
            args: ["tools/muabase-mcp/bin/muabase-mcp.mjs"],
            env: {
                MUABASE_ENDPOINT: endpoint,
                MUABASE_TRANSPORT: transport,
                MUABASE_ACCOUNT: activeAccount.account,
                MUABASE_LOCALE: locale,
            },
        };
        return {
            claude: {
                label: "Claude Code",
                filePath: ".mcp.json & .claude-plugin/plugin.json",
                note: "Auto-discovered at repo root via .mcp.json, or install via CLI / plugin manifest.",
                snippet: `claude mcp add muabase -- node tools/muabase-mcp/bin/muabase-mcp.mjs --endpoint ${endpoint} --transport ${transport} --account ${activeAccount.account} --locale ${locale}\n\n# Or auto-detected .mcp.json:\n${JSON.stringify({ mcpServers: { muabase: jsonServer } }, null, 2)}`,
            },
            cursor: {
                label: "Cursor",
                filePath: "~/.cursor/mcp.json",
                note: "Bundles MCP server + installs Agent Skills into ~/.cursor/skills/.",
                snippet: JSON.stringify({ mcpServers: { muabase: jsonServer } }, null, 2),
            },
            codex: {
                label: "OpenAI Codex",
                filePath: "~/.codex/config.toml",
                note: "Reads AGENTS.md automatically + registers [mcp_servers.muabase].",
                snippet: `[mcp_servers.muabase]\ncommand = "node"\nargs = ["tools/muabase-mcp/bin/muabase-mcp.mjs"]\n\n[mcp_servers.muabase.env]\nMUABASE_ENDPOINT = "${endpoint}"\nMUABASE_TRANSPORT = "${transport}"\nMUABASE_ACCOUNT = "${activeAccount.account}"\nMUABASE_LOCALE = "${locale}"`,
            },
            antigravity: {
                label: "Antigravity",
                filePath: "~/.gemini/config/mcp_config.json",
                note: "Registers MCP server and installs all 3 SKILL.md skills into ~/.gemini/config/skills/.",
                snippet: JSON.stringify({ mcpServers: { muabase: jsonServer } }, null, 2),
            },
            vscode: {
                label: "VS Code Copilot",
                filePath: ".vscode/mcp.json",
                note: "Workspace-scoped stdio MCP server for VS Code & GitHub Copilot agents.",
                snippet: JSON.stringify(
                    { servers: { muabase: { type: "stdio", ...jsonServer } } },
                    null,
                    2,
                ),
            },
            windsurf: {
                label: "Windsurf",
                filePath: "~/.codeium/windsurf/mcp_config.json",
                note: "Adds Muabase MCP server to Windsurf Cascade.",
                snippet: JSON.stringify({ mcpServers: { muabase: jsonServer } }, null, 2),
            },
        };
    }, [endpoint, transport, activeAccount.account, locale]);

    const toolTemplates: Record<McpDemoTool, Record<string, any>> = {
        muabase_list_services: { filter: "" },
        muabase_get_invariants: {},
        muabase_translate_term: { query: "Ijarah", locale },
        muabase_compute_split: {
            mode: "COMMERCIAL_GOVERNED",
            amountMinorUnits: 18000,
            saasFeeBps: 300,
            riskPoolFeeBps: 400,
        },
        muabase_hash_evidence: {
            input: "Beneficiary-TR-2026-0041",
            salt: "muabase-zero-pii-salt",
        },
        muabase_preview_intent: {
            service: "payrails",
            action: "createZakatRemittanceSplit",
            custodyMode: "WADIAH_TRUST",
            reversibility: "REVERSIBLE",
            params: {
                attestation_id: "1",
                corridor_jurisdiction: "TR",
                mode: "ZAKAT_TAMLIK_100",
                protocol_fee_deduction: "0",
                recipient_commitment_hash: `0x${"11".repeat(32)}`,
                sadaqah_tip_amount: "0",
                settlement_track: "CUSTODIAL_ATOMIC",
                zakat_principal_amount: "100000",
            },
            flows: [
                {
                    from: "donor",
                    to: "custody-tr",
                    amount: 100000,
                    compartment: "ZAKAT_TRUST",
                },
            ],
        },
        muabase_check_solvency: {
            compartment: "WADIAH_DEPOSIT",
            totalLiabilities: 100000,
            verifiedReserve: 100000,
            attestedAtSec: 1700000000,
            maxAgeSec: 86400,
            nowSec: 1700007200,
            floatInterestAmount: 42000,
        },
        muabase_validate_action: {
            service: "custody",
            action: "purifyFloatInterest",
            payload: {
                custodian: "custody",
                compartment: "WADIAH_DEPOSIT",
                assetId: 1,
                amount: 42000,
                charitySinkAccount: "charity",
                statementHash: `0x${"44".repeat(32)}`,
            },
        },
        muabase_query_graphql: {
            service: "custody",
            query: "{ compartmentTable { custodian compartment assetId totalLiabilities lastVerifiedReserve status } }",
        },
        muabase_query_sql: {
            service: "custody",
            sql: "SELECT custodian, compartment, assetId, totalLiabilities, status FROM CompartmentTable WHERE status = 'SOLVENT' ORDER BY totalLiabilities DESC LIMIT 20",
            dryRun: true,
        },
        muabase_call_action: {
            service: "custody",
            action: "attestReserve",
            payload: {
                custodian: "custody",
                compartment: "WADIAH_DEPOSIT",
                assetId: 1,
                verifiedReserve: 100000,
                proofHash: `0x${"99".repeat(32)}`,
            },
        },
        muabase_fetch_state_proof: {
            service: "custody",
            table: "CompartmentTable",
            key: "custody:WADIAH_DEPOSIT:1",
        },
        muabase_verify_merkle_proof: {
            leafHash: `0x${"ab".repeat(32)}`,
            rootHash: `0x${"ab".repeat(32)}`,
            proof: [],
        },
        muabase_health: { endpoint },
        muabase_scaffold_app: {
            targetDir: "./my-amanah-coop",
            template: "amanah-cooperative",
            locale,
        },
        muabase_cloud_manage: {
            action: "provision",
            projectSlug: "amanah-cloud",
            topology: "hybrid-bft",
            region: "us-east",
            custodyMode: "SHURA_CO_CUSTODY",
            dryRun: true,
        },
        muabase_cloud_verify_anchor: {
            targetChain: "bitcoin_op_return",
            dryRun: true,
        },
    };

    const handleSelectTool = (tool: McpDemoTool) => {
        setSelectedTool(tool);
        setToolArgsJson(JSON.stringify(toolTemplates[tool], null, 2));
        setToolOutput("");
    };

    const runMcpToolPreview = async () => {
        try {
            const args = JSON.parse(toolArgsJson);
            if (selectedTool === "muabase_list_services") {
                const q = String(args.filter || "").toLowerCase();
                const filtered = q
                    ? STUDIO_CANONICAL_SERVICES.filter(
                          (s) =>
                              s.slug.includes(q) ||
                              s.category.toLowerCase().includes(q),
                      )
                    : STUDIO_CANONICAL_SERVICES;
                setToolOutput(
                    JSON.stringify(
                        {
                            totalCanonicalServices:
                                STUDIO_CANONICAL_SERVICES.length,
                            services: filtered,
                        },
                        null,
                        2,
                    ),
                );
            } else if (selectedTool === "muabase_get_invariants") {
                setToolOutput(
                    JSON.stringify(
                        {
                            intentSpec: "muabase.intent.v1",
                            tangibleRatioBpsMin: 5100,
                            witnessQuorumMin: 2,
                            maxGovernedSaasFeeBps: 500,
                            zakatTamlikProtocolFeeDeduction: 0,
                            charitySinkAccount: "charity",
                            numericTrustScoresAllowed: false,
                            solvencyAutoFreezeOnShortfallOrStale: true,
                            tathirPurificationPct: 100,
                        },
                        null,
                        2,
                    ),
                );
            } else if (selectedTool === "muabase_compute_split") {
                if (args.mode === "ZAKAT_TAMLIK_100") {
                    try {
                        const checked = assertZakatTamlikSplitInvariant({
                            attestationId: 1,
                            mode: "ZAKAT_TAMLIK_100",
                            railType: "evm_safe",
                            corridorJurisdiction: "TR",
                            recipientBridgeVault: "",
                            infraOpsVault: args.infraOpsVault,
                            zakatPrincipalAmount: Math.trunc(
                                Number(args.amountMinorUnits || 100000),
                            ),
                            sadaqahTipAmount: Math.trunc(
                                Number(args.sadaqahTipAmount || 0),
                            ),
                            protocolFeeDeduction: Number(
                                args.protocolFeeDeduction ?? 0,
                            ),
                            recipientCommitmentHash: "",
                            settlementTrack:
                                args.settlementTrack ?? "CUSTODIAL_ATOMIC",
                            intentHash:
                                args.intentHash ?? `0x${"11".repeat(32)}`,
                        });
                        setToolOutput(
                            JSON.stringify(
                                {
                                    mode: "ZAKAT_TAMLIK_100",
                                    zakatPrincipalAmount:
                                        checked.zakatPrincipalAmount,
                                    beneficiaryReceivesAmount:
                                        checked.zakatPrincipalAmount,
                                    protocolFeeDeduction: 0,
                                    sadaqahTipAmount: checked.sadaqahTipAmount,
                                    principalPreserved100Pct: true,
                                },
                                null,
                                2,
                            ),
                        );
                    } catch (err) {
                        setToolOutput(
                            JSON.stringify(
                                {
                                    isError: true,
                                    error:
                                        err instanceof Error
                                            ? err.message
                                            : String(err),
                                },
                                null,
                                2,
                            ),
                        );
                    }
                } else {
                    try {
                        const split = computeGovernedCommercialSplitCents(
                            Math.trunc(Number(args.amountMinorUnits || 18000)),
                            args.saasFeeBps !== undefined
                                ? Number(args.saasFeeBps)
                                : 300,
                            args.riskPoolFeeBps !== undefined
                                ? Number(args.riskPoolFeeBps)
                                : 400,
                        );
                        setToolOutput(
                            JSON.stringify(
                                {
                                    mode:
                                        args.mode || "COMMERCIAL_GOVERNED",
                                    ...split,
                                },
                                null,
                                2,
                            ),
                        );
                    } catch (err) {
                        setToolOutput(
                            JSON.stringify(
                                {
                                    isError: true,
                                    error:
                                        err instanceof Error
                                            ? err.message
                                            : String(err),
                                },
                                null,
                                2,
                            ),
                        );
                    }
                }
            } else if (selectedTool === "muabase_hash_evidence") {
                const raw = args.salt
                    ? `${args.salt}:${args.input}`
                    : String(args.input || "");
                const digest = await computeSha256Hex(raw);
                setToolOutput(
                    JSON.stringify(
                        {
                            algorithm: "SHA-256",
                            bytes: 32,
                            salted: Boolean(args.salt),
                            digest,
                        },
                        null,
                        2,
                    ),
                );
            } else if (selectedTool === "muabase_preview_intent") {
                const preview = await buildStudioIntentPreview({
                    service: String(args.service || "payrails"),
                    action: String(
                        args.action || "createZakatRemittanceSplit",
                    ),
                    custodyMode: args.custodyMode || "WADIAH_TRUST",
                    reversibility: args.reversibility || "REVERSIBLE",
                    params: args.params || {},
                    flows: Array.isArray(args.flows) ? args.flows : [],
                });
                setToolOutput(JSON.stringify(preview, null, 2));
            } else if (selectedTool === "muabase_check_solvency") {
                const solvency = evaluateStudioSolvency({
                    totalLiabilities: Number(args.totalLiabilities ?? 0),
                    verifiedReserve: Number(args.verifiedReserve ?? 0),
                    attestedAtSec: Number(args.attestedAtSec ?? 1700000000),
                    maxAgeSec: Number(args.maxAgeSec ?? 86400),
                    nowSec: Number(args.nowSec ?? 1700007200),
                    hasAttestation: true,
                });
                const floatAmt = Math.max(
                    0,
                    Math.trunc(Number(args.floatInterestAmount ?? 0)),
                );
                setToolOutput(
                    JSON.stringify(
                        {
                            compartment: args.compartment || "WADIAH_DEPOSIT",
                            solvency,
                            tathirPurification: {
                                floatInterestAmount: floatAmt,
                                purifiedToCharitySink: floatAmt,
                                charitySinkAccount: "charity",
                                percentageToCharity: 100,
                            },
                        },
                        null,
                        2,
                    ),
                );
            } else if (selectedTool === "muabase_validate_action") {
                const violation = validateStudioActionInvariants(
                    String(args.service || ""),
                    String(args.action || ""),
                    args.payload || {},
                );
                setToolOutput(
                    JSON.stringify(
                        {
                            service: args.service,
                            action: args.action,
                            valid: violation === null,
                            violation,
                        },
                        null,
                        2,
                    ),
                );
            } else if (selectedTool === "muabase_translate_term") {
                const q = String(args.query || "").toLowerCase();
                const matches = CANONICAL_TERMINOLOGY.filter(
                    (t) =>
                        !q ||
                        t.key.toLowerCase().includes(q) ||
                        t.institutional.toLowerCase().includes(q) ||
                        t.muamalat.toLowerCase().includes(q) ||
                        t.service.toLowerCase().includes(q),
                );
                setToolOutput(
                    JSON.stringify(
                        {
                            totalDictionaryKeys:
                                CANONICAL_TERMINOLOGY.length,
                            query: args.query,
                            locale: args.locale || locale,
                            matches,
                        },
                        null,
                        2,
                    ),
                );
            } else if (selectedTool === "muabase_query_graphql") {
                const res = await executeGraphqlQuery(
                    String(args.service || "custody"),
                    String(args.query || ""),
                );
                setToolOutput(JSON.stringify(res, null, 2));
            } else if (selectedTool === "muabase_query_sql") {
                setToolOutput(
                    JSON.stringify(
                        {
                            mode: args.dryRun ? "dry-run-validated" : "studio-sql-preview",
                            version: "muabase.live_sql.v1",
                            service: String(args.service || "custody"),
                            sql: String(args.sql || ""),
                            note: "Live SQL queries evaluate public tables or #[view] outputs with zero SQL RLS via @muabase/mcp muabase_query_sql or @muabase/headless-sdk client.querySql().",
                        },
                        null,
                        2,
                    ),
                );
            } else if (selectedTool === "muabase_call_action") {
                const res = await executeStudioAction(
                    String(args.service || "custody"),
                    String(args.action || "attestReserve"),
                    args.payload || {},
                );
                setToolOutput(JSON.stringify(res, null, 2));
            } else if (selectedTool === "muabase_fetch_state_proof") {
                setToolOutput(
                    JSON.stringify(
                        {
                            mode: "studio-preview",
                            service: args.service || "custody",
                            table: args.table || "CompartmentTable",
                            key: args.key || "custody:WADIAH_DEPOSIT:1",
                            hint: "Live VeriTrie Merkle proofs (veritrie.state_proof.v1) are fetched from psinode POST /native/proof/state via @muabase/mcp.",
                        },
                        null,
                        2,
                    ),
                );
            } else if (selectedTool === "muabase_verify_merkle_proof") {
                const eq =
                    String(args.leafHash || "") ===
                    String(args.rootHash || "");
                setToolOutput(
                    JSON.stringify(
                        {
                            algorithm: "SHA-256 VeriTrie Radix-Merkle (veritrie.state_proof.v1)",
                            emptyProofRootMatch:
                                Array.isArray(args.proof) &&
                                args.proof.length === 0
                                    ? eq
                                    : undefined,
                            note: "Full branch hashing runs natively inside node tools/muabase-mcp/bin/muabase-mcp.mjs.",
                        },
                        null,
                        2,
                    ),
                );
            } else if (selectedTool === "muabase_health") {
                setToolOutput(
                    JSON.stringify(
                        {
                            endpoint: args.endpoint || endpoint,
                            transport,
                            canonicalServices: STUDIO_CANONICAL_SERVICES.length,
                            canonicalTerminologyKeys:
                                CANONICAL_TERMINOLOGY.length,
                            mcpToolCount: 17,
                        },
                        null,
                        2,
                    ),
                );
            } else if (selectedTool === "muabase_scaffold_app") {
                const tpl = args.template || "amanah-cooperative";
                setToolOutput(
                    JSON.stringify(
                        {
                            template: tpl,
                            targetDir: args.targetDir || "./my-amanah-coop",
                            cliEquivalent: `node tools/muabase-cli/bin/muabase.mjs init ${args.targetDir || "./my-amanah-coop"} --template ${tpl} --endpoint ${endpoint} --locale ${args.locale || locale} --json`,
                        },
                        null,
                        2,
                    ),
                );
            } else if (selectedTool === "muabase_cloud_manage") {
                const manifest = createDefaultCloudManifest({
                    projectSlug: args.projectSlug || "amanah-cloud",
                    topology: args.topology || "hybrid-bft",
                    region: args.region || "us-east",
                    custodyMode: args.custodyMode || "SHURA_CO_CUSTODY",
                });
                const bftEval =
                    manifest.topology === "hybrid-bft"
                        ? evaluateStudioHybridBftTopology(
                              args.validators || manifest.validators,
                          )
                        : null;
                const intentPreview = await buildStudioCloudIntentPreview({
                    action:
                        args.action === "export_snapshot"
                            ? "exportExitSnapshot"
                            : "provisionInstance",
                    manifest,
                    custodyMode: manifest.custodyMode,
                });
                setToolOutput(
                    JSON.stringify(
                        {
                            dryRun: args.dryRun !== false,
                            action: args.action || "provision",
                            manifest,
                            bftEval,
                            intentPreview,
                        },
                        null,
                        2,
                    ),
                );
            } else if (selectedTool === "muabase_cloud_verify_anchor") {
                const manifest = createDefaultCloudManifest({
                    targetChain: args.targetChain || "bitcoin_op_return",
                });
                const bundle = await buildStudioPortableExitBundle(manifest, 128);
                const verified = await verifyStudioAnchorBundle(bundle);
                setToolOutput(
                    JSON.stringify(
                        {
                            dryRun: args.dryRun !== false,
                            targetChain: manifest.anchoring.targetChain,
                            ...verified,
                            bitcoinOpReturnBytes:
                                bundle.checkpoint.bitcoinOpReturnBytes,
                        },
                        null,
                        2,
                    ),
                );
            }
            toast.success(`Executed MCP tool ${selectedTool}`);
        } catch (err: any) {
            toast.error("Invalid JSON arguments", {
                description: err?.message,
            });
        }
    };

    const currentTarget = targetConfigs[target];

    return (
        <div className="mx-auto max-w-7xl space-y-6">
            {/* Hero */}
            <div className="border-border relative overflow-hidden rounded-xl border bg-gradient-to-br from-amber-950/30 via-zinc-900/90 to-zinc-950 p-6">
                <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
                    <div className="space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                            <Badge className="bg-amber-500/20 text-amber-300">
                                Zero-Dependency MCP + Agent Skills + Plugin
                            </Badge>
                            <Badge variant="outline" className="font-mono text-xs">
                                17 MCP Tools &bull; 11 Resources &bull; 3 Skills &bull; JSON CLI
                            </Badge>
                        </div>
                        <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
                            <Bot className="h-6 w-6 text-amber-400" />
                            Agents &amp; MCP Connector Hub
                        </h1>
                        <p className="text-muted-foreground max-w-3xl text-xs leading-relaxed sm:text-sm">
                            Connect Claude Code, Cursor, OpenAI Codex,
                            Antigravity, VS Code, or Windsurf directly to
                            Muabase with zero runtime dependencies. Agents get
                            1-command app scaffolding, canonical slugs,{" "}
                            <code>muabase.intent.v1</code> pre-flight intent
                            previews, compartmental solvency checks, live
                            VeriTrie SQL-style &amp; GraphQL queries, and
                            offline Merkle proof verification.
                        </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                                const cmd = `node tools/muabase-cli/bin/muabase.mjs init ./my-amanah-coop --template amanah --endpoint ${endpoint} --locale ${locale} --json`;
                                navigator.clipboard.writeText(cmd);
                                toast.success("Copied 1-command muabase init CLI");
                            }}
                            className="shrink-0 border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"
                        >
                            <Terminal className="mr-1.5 h-4 w-4" />
                            Copy muabase init
                        </Button>
                        <Button
                            size="sm"
                            onClick={() => {
                                navigator.clipboard.writeText(oneLineSetup);
                                toast.success("Copied 1-command multi-agent setup CLI");
                            }}
                            className="shrink-0 bg-emerald-600 text-white hover:bg-emerald-500"
                        >
                            <Copy className="mr-1.5 h-4 w-4" />
                            Copy Agent Setup
                        </Button>
                    </div>
                </div>
            </div>

            {/* 1-Click Multi-Agent Config Generator */}
            <Card>
                <CardHeader className="pb-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                            <CardTitle className="flex items-center gap-2 text-base">
                                <Plug className="h-4 w-4 text-emerald-400" />
                                Connect Your Coding Agent
                            </CardTitle>
                            <CardDescription className="text-xs">
                                Pre-bound to{" "}
                                <code className="text-foreground">
                                    {endpoint}
                                </code>{" "}
                                (<code>{transport}</code>),{" "}
                                <code>@{activeAccount.account}</code>, locale{" "}
                                <code>&quot;{locale}&quot;</code>.
                            </CardDescription>
                        </div>

                        <div className="flex flex-wrap gap-1.5">
                            {(Object.keys(targetConfigs) as AgentTarget[]).map(
                                (key) => (
                                    <button
                                        key={key}
                                        type="button"
                                        onClick={() => setTarget(key)}
                                        className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                                            target === key
                                                ? "bg-emerald-600 text-white"
                                                : "bg-muted text-muted-foreground hover:text-foreground"
                                        }`}
                                    >
                                        {targetConfigs[key].label}
                                    </button>
                                ),
                            )}
                        </div>
                    </div>
                </CardHeader>
                <CardContent className="space-y-4">
                    {/* 1-Command CLI */}
                    <div className="border-border bg-muted/30 flex flex-col justify-between gap-2 rounded-lg border p-3 sm:flex-row sm:items-center">
                        <div className="min-w-0">
                            <div className="text-muted-foreground text-[11px] font-medium">
                                Automatic CLI Setup + Handshake Verification:
                            </div>
                            <code className="block truncate font-mono text-xs text-emerald-300">
                                {oneLineSetup}
                            </code>
                        </div>
                        <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                                navigator.clipboard.writeText(oneLineSetup);
                                toast.success("Copied CLI command");
                            }}
                            className="shrink-0 text-xs"
                        >
                            <Copy className="mr-1.5 h-3.5 w-3.5" />
                            Copy CLI
                        </Button>
                    </div>

                    {/* Config File Snippet */}
                    <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                            <span className="font-mono font-semibold text-amber-300">
                                {currentTarget.filePath}
                            </span>
                            <span className="text-muted-foreground text-[11px]">
                                {currentTarget.note}
                            </span>
                        </div>
                        <div className="relative">
                            <pre className="border-border overflow-x-auto rounded-lg border bg-zinc-950 p-4 font-mono text-xs text-emerald-300">
                                {currentTarget.snippet}
                            </pre>
                            <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                    navigator.clipboard.writeText(
                                        currentTarget.snippet,
                                    );
                                    toast.success(
                                        `Copied ${currentTarget.label} config`,
                                    );
                                }}
                                className="absolute top-3 right-3 h-7 text-xs"
                            >
                                <Copy className="mr-1.5 h-3.5 w-3.5" />
                                Copy
                            </Button>
                        </div>
                    </div>
                </CardContent>
            </Card>

            {/* Interactive MCP Tool Tester */}
            <div className="grid gap-6 lg:grid-cols-12">
                <Card className="lg:col-span-6">
                    <CardHeader className="pb-3">
                        <CardTitle className="flex items-center gap-2 text-base">
                            <Wrench className="h-4 w-4 text-emerald-400" />
                            Interactive MCP Tool Tester (All 17 Tools)
                        </CardTitle>
                        <CardDescription className="text-xs">
                            Preview exact JSON responses across all 17{" "}
                            <code>@muabase/mcp</code> tools directly inside
                            Studio.
                        </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-3">
                        <div className="flex flex-wrap gap-1.5">
                            {(Object.keys(toolTemplates) as McpDemoTool[]).map(
                                (tool) => (
                                    <button
                                        key={tool}
                                        type="button"
                                        onClick={() => handleSelectTool(tool)}
                                        className={`rounded px-2 py-1 font-mono text-[11px] transition-colors ${
                                            selectedTool === tool
                                                ? "bg-emerald-600 text-white"
                                                : "bg-muted text-muted-foreground hover:text-foreground"
                                        }`}
                                    >
                                        {tool}
                                    </button>
                                ),
                            )}
                        </div>

                        <textarea
                            rows={7}
                            value={toolArgsJson}
                            onChange={(e) => setToolArgsJson(e.target.value)}
                            aria-label="MCP tool JSON arguments"
                            className="border-border w-full rounded-lg border bg-zinc-950 p-3 font-mono text-xs text-amber-200 focus:outline-none"
                        />

                        <Button
                            size="sm"
                            onClick={runMcpToolPreview}
                            className="bg-emerald-600 text-white hover:bg-emerald-500"
                        >
                            <Play className="mr-1.5 h-3.5 w-3.5" />
                            Run {selectedTool}
                        </Button>
                    </CardContent>
                </Card>

                <Card className="lg:col-span-6">
                    <CardHeader className="pb-3">
                        <CardTitle className="flex items-center gap-2 text-base">
                            <Terminal className="h-4 w-4 text-amber-400" />
                            MCP Tool Response
                        </CardTitle>
                        <CardDescription className="text-xs">
                            Structured JSON-RPC tool payload returned to AI
                            agents.
                        </CardDescription>
                    </CardHeader>
                    <CardContent>
                        <pre className="border-border max-h-72 min-h-[210px] overflow-auto rounded-lg border bg-zinc-950 p-3 font-mono text-xs text-emerald-300">
                            {toolOutput ||
                                "// Click 'Run' to inspect the live MCP tool response."}
                        </pre>
                    </CardContent>
                </Card>
            </div>

            {/* Bundled Skills, Plugin & Machine Context Cards */}
            <div className="grid gap-4 md:grid-cols-3">
                <Card>
                    <CardHeader className="pb-2">
                        <CardTitle className="flex items-center gap-2 text-sm">
                            <Sparkles className="h-4 w-4 text-emerald-400" />
                            3 Agent Skills (SKILL.md)
                        </CardTitle>
                    </CardHeader>
                    <CardContent className="text-muted-foreground space-y-1.5 font-mono text-xs">
                        <div className="flex items-center gap-1.5 text-zinc-200">
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                            .agents/skills/muabase/SKILL.md
                        </div>
                        <div className="flex items-center gap-1.5 text-zinc-200">
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                            .agents/skills/muabase-studio/SKILL.md
                        </div>
                        <div className="flex items-center gap-1.5 text-zinc-200">
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                            .agents/skills/muabase-humanitarian-waqf/SKILL.md
                        </div>
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader className="pb-2">
                        <CardTitle className="flex items-center gap-2 text-sm">
                            <FileCode2 className="h-4 w-4 text-amber-400" />
                            Repo Discovery Files
                        </CardTitle>
                    </CardHeader>
                    <CardContent className="text-muted-foreground space-y-1.5 font-mono text-xs">
                        <div>.mcp.json (Auto MCP config)</div>
                        <div>.claude-plugin/plugin.json</div>
                        <div>AGENTS.md &amp; llms.txt</div>
                        <div>doc/AGENT_SETUP.md</div>
                        <div>doc/REGULATORY_THESIS.md</div>
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader className="pb-2">
                        <CardTitle className="flex items-center gap-2 text-sm">
                            <ShieldCheck className="h-4 w-4 text-blue-400" />
                            Built-In Invariant Guardrails
                        </CardTitle>
                    </CardHeader>
                    <CardContent className="text-muted-foreground text-xs leading-relaxed">
                        Every MCP write call validates the 15 canonical service
                        slugs, <code>tangibleRatioBps &ge; 5100</code>,{" "}
                        <code>witnessQuorum &ge; 2</code> with badge-only
                        accreditation, <code>saasFeeBps &le; 500</code>,{" "}
                        <code>protocolFeeDeduction === 0</code> for Zakat
                        Tamlik, deterministic <code>muabase.intent.v1</code>{" "}
                        hashes, and 64-hex SHA-256 commitments before touching{" "}
                        <code>psinode</code>.
                    </CardContent>
                </Card>
            </div>
        </div>
    );
};
