import React, { useState } from "react";
import { toast } from "sonner";
import { Code2, Copy, Globe, Layers, Sparkles } from "lucide-react";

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
import { CANONICAL_TERMINOLOGY } from "../lib/studio-data";

export const SdkGeneratorPage: React.FC = () => {
    const { endpoint, locale, toggleLocale, activeAccount, term } = useStudio();
    const [selectedBlueprint, setSelectedBlueprint] = useState<
        "rental" | "dining" | "coop" | "humanitarian" | "reactive"
    >("rental");

    const codeSnippets: Record<
        "rental" | "dining" | "coop" | "humanitarian" | "reactive",
        { title: string; code: string }
    > = {
        rental: {
            title: `P2P Rental & 1-Tap Atomic 93%/4%/3% Checkout (${term("lease")})`,
            code: `import {
  centsToQuantity,
  createMuabaseClient,
  fingerprintArtifact,
  previewIntentBundle,
} from "@muabase/sdk";

// Connect directly to muanode VeriTrie Wasm DB (Zero Backend Middleware)
export const client = createMuabaseClient({
  endpoint: "${endpoint}",
  locale: "${locale}",
  account: "${activeAccount.account}",
});

// 1. Register ${term("asset_pool")} with >= 5100 bps ${term("tangible_floor")}
const legalWrapperHash = await fingerprintArtifact("Closet Co-Op Charter v1");
const appraiserAttestationHash = await fingerprintArtifact({ appraiser: "alice", tokenId: 1042 });
await client.tokens.configureAssetPool({
  tokenId: 1042,
  legalWrapperHash,
  maxHolders: 99,
  requiredDomainBadge: "rwa-appraiser",
  appraiserAccount: "alice",
  appraiserAttestationHash,
  tangibleRatioBps: 10000,  // 100% tangible asset backing (>= 5100 invariant)
  priorityWindowSec: 86400, // 24h ${term("priority_window")}
  custodianAccount: "custody",
  custodianFeeBps: 0,
  charitySinkAccount: "charity",
});

// 2. Build ONE unified IntentBundlePreview for lease + 93/4/3 Stripe Connect split
const preConditionEvidenceHash = await fingerprintArtifact("Pre-rental condition photo");
const leasePreview = client.lease.previewCreateLease({
  lessor: "asset-owner",
  tokenId: 1042,
  durationSec: 4 * 86400,
  grossPayment: centsToQuantity(18_000),
  paymentTokenId: 1,
  preConditionEvidenceHash,
  protocolSaasFeeBps: 300, // <= 500 bps hard cap
  riskPoolFeeBps: 400,     // 4% mutual damage pool
  custodianAccount: "custody",
  custodianFeeBps: 0,
  charitySinkAccount: "charity",
  settleImmediately: false,
});
const splitPreview = client.payrails.previewSplitIntent({
  leaseId: 1, // bound dynamically from step 0 in transactBatch
  railType: "stripe_connect",
  grossAmountCents: 18_000,
  lenderAccount: "asset-owner",
  saasFeeBps: 300,
  riskPoolFeeBps: 400,
  settlementTrack: "EXTERNAL_ATTESTED",
});
const bundle = previewIntentBundle([leasePreview, splitPreview]);

// 3. Commit atomically under ONE Face ID / Passkey bundleIntentHash
await client.transactBatch(
  [
    { service: "lease", method: "createLease", args: { ...leasePreview.params, intent_hash: bundle.bundleIntentHash } },
    {
      service: "payrails",
      method: "generateSplitIntent",
      args: (prev) => ({
        lease_id: prev[0]?.leaseId ?? 1,
        rail_type: "stripe_connect",
        gross_amount_cents: 18_000,
        lender_account: "asset-owner",
        saas_fee_bps: 300,
        risk_pool_fee_bps: 400,
        settlement_track: "EXTERNAL_ATTESTED",
        intent_hash: bundle.bundleIntentHash,
      }),
    },
  ],
  { bundleIntentHash: bundle.bundleIntentHash },
);`,
        },
        dining: {
            title: `Verified Dining, Editorial Circles & 93/4/3 Supper Clubs (${term("evals")} + ${term("groups")})`,
            code: `import {
  createMuabaseClient,
  fingerprintArtifact,
  useMuabaseSql,
} from "@muabase/sdk";

export const client = createMuabaseClient({
  endpoint: "${endpoint}",
  locale: "${locale}",
  account: "${activeAccount.account}",
});

// 1. Fingerprint venues canonically (dish photos stay fast on R2 / S3 / Supabase Storage)
const venueA = await fingerprintArtifact({ kind: "venue", slug: "nyc-tatiana", city: "New York" });
const venueB = await fingerprintArtifact({ kind: "venue", slug: "nyc-via-carota", city: "New York" });

// 2. Record head-to-head choice in a deterministic Schulze Condorcet round (${term("evals")})
const { roundId } = await client.evals.createRankingRound({
  namespace: "dining-guild",
  candidateDigests: [venueA, venueB],
  requiredDomain: "verified-diner",
});
await client.evals.recordPairwiseVote({ roundId, winnerDigest: venueA, loserDigest: venueB });

// 3. Co-edit a city guide without Postgres RLS spaghetti (3-7 person Circle)
await client.groups.createBoundCircle({
  account: "nyc-halal-guide",
  namespace: "dining-guild",
  label: "NYC Best Late-Night Spots",
  charterText: "Independent, non-sponsored dining picks updated quarterly.",
  members: ["alice-foodie", "omar-critic", "maya-chef"],
  quorumThreshold: 2,
});

// 4. Drop-in replacement for supabase.from(...).select(...) with Live SQL
// const { data } = useMuabaseSql({ client, service: "evals", sql: "SELECT roundId, owner, finalized FROM RankingRoundTable LIMIT 20" });`,
        },
        coop: {
            title: `Real Estate & Solar Co-Op Yield Stream & Netting (${term("principal_lock")})`,
            code: `import { createMuabaseClient } from "@muabase/sdk";

export const client = createMuabaseClient({
  endpoint: "${endpoint}",
  locale: "${locale}",
  account: "${activeAccount.account}",
});

// 1. Open a continuous u128 fixed-point yield stream and fund cooperative payouts
const streamNftId = await client.yields.create({
  halfLifeSeconds: 7_776_000, // 90-day half-life
  tokenId: 1,
});
await client.yields.deposit({
  nftId: streamNftId ?? 1,
  amount: { value: 360_000_000 }, // $36,000.00 in 4-decimal units
});

// 2. Execute zero-fee B2B invoice netting (${term("netting")})
await client.netting.executeBilateralNetting({
  invoice1Id: 501,
  invoice2Id: 502,
});`,
        },
        humanitarian: {
            title: `Zero-Fee Zakat Tamlik 100% Corridor (${term("zakat_tamlik")} + ${term("asnaf_gate")})`,
            code: `import { createMuabaseClient } from "@muabase/sdk";

export const client = createMuabaseClient({
  endpoint: "${endpoint}",
  locale: "${locale}",
  account: "${activeAccount.account}",
});

// 1. Discover licensed non-custodial bridge corridor
const [desk] = await client.netting.listBridgeCorridors({
  corridorJurisdiction: "TR",
  activeOnly: true,
});

// 2. Propose zero-PII salted SHA-256 beneficiary commitment
const { attestationId } = await client.stagedTx.proposeRemittanceAttestation({
  recipientCommitmentHash: "0x" + "d".repeat(64),
  corridorJurisdiction: "TR",
  nonCommercialPersonalDeclarationHash: "0x" + "e".repeat(64),
  asnafCategory: "FUQARA",
  witnessQuorum: 2,
});

// 3. Preview deterministic IntentPreview and dispatch 100% principal split (protocolFeeDeduction === 0)
const zakatPreview = client.payrails.previewZakatRemittanceSplit({
  attestationId,
  mode: "ZAKAT_TAMLIK_100",
  railType: "evm_safe",
  corridorJurisdiction: "TR",
  recipientBridgeVault: desk.evmSafeAddress,
  infraOpsVault: "0x0000000000000000000000000000000000005ada",
  zakatPrincipalAmount: 100_000, // 100% delivered intact
  sadaqahTipAmount: 1_500,       // Optional separate Sadaqah ops tip
  protocolFeeDeduction: 0,
  recipientCommitmentHash: "0x" + "d".repeat(64),
  settlementTrack: "EXTERNAL_ATTESTED",
});
await client.payrails.createZakatRemittanceSplit({
  attestationId,
  mode: "ZAKAT_TAMLIK_100",
  railType: "evm_safe",
  corridorJurisdiction: "TR",
  recipientBridgeVault: desk.evmSafeAddress,
  infraOpsVault: "0x0000000000000000000000000000000000005ada",
  zakatPrincipalAmount: 100_000,
  sadaqahTipAmount: 1_500,
  protocolFeeDeduction: 0,
  recipientCommitmentHash: "0x" + "d".repeat(64),
  settlementTrack: "EXTERNAL_ATTESTED",
  intentHash: zakatPreview.intentHash,
});`,
        },
        reactive: {
            title: "SpacetimeDB-Style Reactive Table Hook (useMuabaseTable)",
            code: `import React from "react";
import { createMuabaseClient, useMuabaseTable } from "@muabase/sdk";

const client = createMuabaseClient({
  endpoint: "${endpoint}",
  locale: "${locale}",
  account: "${activeAccount.account}",
});

export function LiveLeasesFeed() {
  const { data: leases, loading } = useMuabaseTable({
    client,
    service: "lease",
    table: "leasesByLessor",
    transport: "sse",
    query: '{ leasesByLessor(lessor: "asset-owner") { leaseId lessor lessee tokenId grossPayment { value } status } }',
    pollIntervalMs: 2000,
  });

  if (loading) return <div>Syncing VeriTrie state...</div>;

  return (
    <ul>
      {leases.map((lease) => (
        <li key={lease.leaseId}>
          Lease #{lease.leaseId}: {lease.lessor} -> {lease.lessee} (status {lease.status})
        </li>
      ))}
    </ul>
  );
}`,
        },
    };

    const currentSnippet = codeSnippets[selectedBlueprint];

    return (
        <div className="mx-auto max-w-7xl space-y-6">
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                <div>
                    <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
                        <Code2 className="h-6 w-6 text-emerald-400" />
                        Headless SDK Generator &amp; Dual-Locale Dictionary
                    </h1>
                    <p className="text-muted-foreground text-xs">
                        Generate zero-middleware{" "}
                        <code className="text-foreground">
                            @muabase/sdk
                        </code>{" "}
                        TypeScript snippets and inspect all {CANONICAL_TERMINOLOGY.length}{" "}
                        canonical dual-locale terminology mappings.
                    </p>
                </div>
                <Button
                    variant="outline"
                    size="sm"
                    onClick={toggleLocale}
                    className="border-amber-500/30 bg-amber-500/10 text-xs text-amber-300"
                >
                    <Globe className="mr-1.5 h-3.5 w-3.5" />
                    Switch Active Locale ({locale})
                </Button>
            </div>

            {/* SDK Code Generator Card */}
            <Card>
                <CardHeader className="pb-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                            <CardTitle className="flex items-center gap-2 text-base">
                                <Sparkles className="h-4 w-4 text-emerald-400" />
                                {currentSnippet.title}
                            </CardTitle>
                            <CardDescription className="text-xs">
                                Configured for endpoint{" "}
                                <code>{endpoint}</code>, account{" "}
                                <code>@{activeAccount.account}</code>, and
                                locale <code>&quot;{locale}&quot;</code>.
                            </CardDescription>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                            {(
                                [
                                    ["rental", "P2P Rental"],
                                    ["dining", "Dining & Condorcet"],
                                    ["coop", "Solar Co-Op & Netting"],
                                    ["humanitarian", "Zakat 100% Corridor"],
                                    ["reactive", "useMuabaseTable Hook"],
                                ] as const
                            ).map(([key, label]) => (
                                <button
                                    key={key}
                                    type="button"
                                    onClick={() => setSelectedBlueprint(key)}
                                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                                        selectedBlueprint === key
                                            ? "bg-emerald-600 text-white"
                                            : "bg-muted text-muted-foreground hover:text-foreground"
                                    }`}
                                >
                                    {label}
                                </button>
                            ))}
                        </div>
                    </div>
                </CardHeader>
                <CardContent className="space-y-3">
                    <div className="relative">
                        <pre className="border-border bg-zinc-950 overflow-x-auto rounded-lg border p-4 font-mono text-xs leading-relaxed text-emerald-300">
                            {currentSnippet.code}
                        </pre>
                        <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                                navigator.clipboard.writeText(
                                    currentSnippet.code,
                                );
                                toast.success(
                                    "Copied TypeScript SDK code to clipboard",
                                );
                            }}
                            className="absolute top-3 right-3 h-7 text-xs"
                        >
                            <Copy className="mr-1.5 h-3.5 w-3.5" />
                            Copy Code
                        </Button>
                    </div>
                </CardContent>
            </Card>

            {/* 30-Key Canonical Terminology Disambiguation Table */}
            <Card>
                <CardHeader className="pb-3">
                    <div className="flex items-center justify-between">
                        <div>
                            <CardTitle className="flex items-center gap-2 text-base">
                                <Layers className="h-4 w-4 text-amber-400" />
                                Dual-Locale Terminology Dictionary (
                                <code>@muabase/sdk/i18n</code>)
                            </CardTitle>
                            <CardDescription className="text-xs">
                                Institutional and Muamalat terms are
                                presentation labels; Wasm service slugs always
                                remain canonical.
                            </CardDescription>
                        </div>
                        <Badge variant="outline" className="font-mono text-xs">
                            {CANONICAL_TERMINOLOGY.length} Canonical Keys
                        </Badge>
                    </div>
                </CardHeader>
                <CardContent>
                    <div
                        tabIndex={0}
                        role="region"
                        aria-label="Dual-Locale Terminology Dictionary"
                        className="studio-table-wrapper border-border rounded-lg border"
                    >
                        <table className="text-left text-xs">
                            <thead className="bg-muted/90 text-muted-foreground border-b">
                                <tr>
                                    <th
                                        scope="col"
                                        className="px-3.5 py-2.5 font-mono text-[11px]"
                                    >
                                        Canonical Key
                                    </th>
                                    <th
                                        scope="col"
                                        className="px-3.5 py-2.5 font-mono text-[11px]"
                                    >
                                        Institutional Locale (&quot;institutional&quot;)
                                    </th>
                                    <th
                                        scope="col"
                                        className="px-3.5 py-2.5 font-mono text-[11px]"
                                    >
                                        Jurisprudential Locale (&quot;muamalat&quot;)
                                    </th>
                                    <th
                                        scope="col"
                                        className="px-3.5 py-2.5 font-mono text-[11px]"
                                    >
                                        Wasm Service
                                    </th>
                                </tr>
                            </thead>
                            <tbody className="divide-border divide-y">
                                {CANONICAL_TERMINOLOGY.map((item) => (
                                    <tr
                                        key={item.key}
                                        className="hover:bg-muted/30"
                                    >
                                        <th
                                            scope="row"
                                            className="border-border border-r px-3.5 py-2 font-mono font-semibold text-emerald-400"
                                        >
                                            {item.key}
                                        </th>
                                        <td
                                            className={`px-3.5 py-2 ${
                                                locale === "institutional"
                                                    ? "font-semibold text-white"
                                                    : "text-muted-foreground"
                                            }`}
                                        >
                                            {item.institutional}
                                        </td>
                                        <td
                                            className={`px-3.5 py-2 ${
                                                locale === "muamalat"
                                                    ? "font-semibold text-amber-300"
                                                    : "text-muted-foreground"
                                            }`}
                                        >
                                            {item.muamalat}
                                        </td>
                                        <td className="px-3.5 py-2 font-mono">
                                            <Badge
                                                variant="outline"
                                                className="font-mono text-[10px]"
                                            >
                                                &quot;{item.service}&quot;
                                            </Badge>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </CardContent>
            </Card>
        </div>
    );
};
