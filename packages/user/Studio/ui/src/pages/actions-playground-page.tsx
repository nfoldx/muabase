import React, { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import {
    AlertTriangle,
    CheckCircle2,
    Code2,
    Copy,
    Hash,
    Play,
    ShieldAlert,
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
    CardTitle,
} from "@shared/shadcn/ui/card";

import { computeSha256Hex, useStudio } from "../context/studio-context";
import { STUDIO_TABLES } from "../lib/studio-data";
import {
    buildStudioIntentPreview,
    isConsequentialStudioAction,
    type IntentCustodyMode,
    type IntentFlowLine,
    type IntentReversibilityKind,
    type StudioIntentPreview,
} from "../lib/studio-invariants";
import { ExplicitIntentDrawer } from "../components/explicit-intent-drawer";

interface ActionTemplate {
    id: string;
    service: string;
    action: string;
    canonicalKey: string;
    custodyMode: IntentCustodyMode;
    reversibility: IntentReversibilityKind;
    description: string;
    invariantRule: string;
    defaultPayload: Record<string, any>;
    sdkSnippet: (payload: Record<string, any>) => string;
}

const ACTION_TEMPLATES: ActionTemplate[] = [
    {
        id: "custody.deposit",
        service: "custody",
        action: "deposit",
        canonicalKey: "amanah_custody",
        custodyMode: "WADIAH_TRUST",
        reversibility: "REVERSIBLE",
        description:
            "Deposit funds into a segregated Amanah custody compartment (WADIAH_DEPOSIT, ZAKAT_TRUST, WAQF_CORPUS, ESCROW_ADL).",
        invariantRule:
            "Requires live SOLVENT reserve proof and non-zero intentHash. Depositor withdrawals remain open even under FROZEN_SHORTFALL/FROZEN_STALE.",
        defaultPayload: {
            custodian: "custody",
            compartment: "WADIAH_DEPOSIT",
            assetId: 1,
            amount: 500000,
            intentHash: "0x" + "0".repeat(64),
        },
        sdkSnippet: (p) =>
            `await client.custody.deposit(${JSON.stringify(p, null, 2)});`,
    },
    {
        id: "custody.attestReserve",
        service: "custody",
        action: "attestReserve",
        canonicalKey: "solvency_proof",
        custodyMode: "WADIAH_TRUST",
        reversibility: "REVERSIBLE",
        description:
            "Submit a Continuous Proof of Solvency attestation for a segregated compartment (requires accredited 'cpa-auditor' badge).",
        invariantRule:
            "Requires 'cpa-auditor' credential badge and non-zero 32-byte proofHash. Shortfalls trigger instant SOLVENCY_FREEZE on inflows & operator fees.",
        defaultPayload: {
            custodian: "custody",
            compartment: "WADIAH_DEPOSIT",
            assetId: 1,
            verifiedReserve: 13000000,
            proofHash:
                "0x9182736455aabbcc9182736455aabbcc9182736455aabbcc9182736455aabbcc",
        },
        sdkSnippet: (p) =>
            `await client.custody.attestReserve(${JSON.stringify(p, null, 2)});`,
    },
    {
        id: "custody.purifyFloatInterest",
        service: "custody",
        action: "purifyFloatInterest",
        canonicalKey: "tathir_purification",
        custodyMode: "WADIAH_TRUST",
        reversibility: "IRREVERSIBLE_CORPUS_LOCK",
        description:
            "Tathir purification: route 100% of unavoidable legacy bank float interest directly into CHARITY_SINK ('charity').",
        invariantRule:
            "100% of float interest goes irreversibly to 'charity'; operator retains 0 bps.",
        defaultPayload: {
            custodian: "custody",
            assetId: 1,
            amount: 18500,
            statementHash:
                "0x4a5b6c7d8e9f01234a5b6c7d8e9f01234a5b6c7d8e9f01234a5b6c7d8e9f0123",
        },
        sdkSnippet: (p) =>
            `await client.custody.purifyFloatInterest(${JSON.stringify(p, null, 2)});`,
    },
    {
        id: "custody.setCustodyPolicy",
        service: "custody",
        action: "setCustodyPolicy",
        canonicalKey: "shura_cocustody",
        custodyMode: "SHURA_CO_CUSTODY",
        reversibility: "TIMELOCKED_MIGRATION",
        description:
            "Configure account posture (SELF_CUSTODY, SHURA_CO_CUSTODY, or WADIAH_TRUST) with 2-of-3 guardian recovery and Mirath directive hash.",
        invariantRule:
            "Requires non-zero intentHash and non-zero timelock for co-custody recovery without unilateral seizure.",
        defaultPayload: {
            mode: "SHURA_CO_CUSTODY",
            custodian: "custody",
            guardianCircleId: 1,
            timelockSec: 604800,
            mirathDirectiveHash:
                "0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
            intentHash: "0x" + "0".repeat(64),
        },
        sdkSnippet: (p) =>
            `await client.custody.setCustodyPolicy(${JSON.stringify(p, null, 2)});`,
    },
    {
        id: "tokens.configureAssetPool",
        service: "tokens",
        action: "configureAssetPool",
        canonicalKey: "asset_pool",
        custodyMode: "WADIAH_TRUST",
        reversibility: "REVERSIBLE",
        description:
            "Configure an RWA Asset Series / Sukuk al-Qirad pool with tangible backing floor (>= 5100 bps), badge-gated appraiser, and 24h ROFR.",
        invariantRule:
            "tangibleRatioBps MUST be >= 5100 (51%). Accredited badge required (zero numeric trust scores).",
        defaultPayload: {
            config: {
                tokenId: 1088,
                title: "Rolex Daytona Vintage Vault Series #1088",
                legalWrapperHash:
                    "0x9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8b",
                maxHolders: 99,
                requiredDomainBadge: "rwa-appraiser",
                appraiserAccount: "alice",
                appraiserAttestationHash:
                    "0x1122334455667788112233445566778811223344556677881122334455667788",
                tangibleRatioBps: 10000,
                priorityWindowSec: 86400,
                custodianAccount: "custody",
                custodianFeeBps: 0,
                charitySinkAccount: "charity",
            },
        },
        sdkSnippet: (p) =>
            `await client.tokens.configureAssetPool(${JSON.stringify(p.config ?? p, null, 2)});`,
    },
    {
        id: "lease.createLease",
        service: "lease",
        action: "createLease",
        canonicalKey: "lease",
        custodyMode: "WADIAH_TRUST",
        reversibility: "REVERSIBLE",
        description:
            "Create a fixed usufruct lease with governed commercial fee ceiling (protocolSaasFeeBps <= 500) and explicit IntentPreview digest.",
        invariantRule:
            "Integer 4-decimal units ($1.00 = 10000); protocolSaasFeeBps <= 500; late deterrence routes 100% to 'charity'. Requires intentHash.",
        defaultPayload: {
            lessor: "asset-owner",
            tokenId: 1042,
            nftId: 1,
            durationSec: 345600,
            grossPayment: { value: 1800000 },
            paymentTokenId: 1,
            preConditionEvidenceHash:
                "0x3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b",
            isProgressiveBuyout: false,
            buyoutEquityUnits: { value: 0 },
            protocolSaasFeeBps: 300,
            riskPoolFeeBps: 400,
            custodianAccount: "custody",
            custodianFeeBps: 0,
            charitySinkAccount: "charity",
            settleImmediately: false,
            intentHash: "0x" + "0".repeat(64),
        },
        sdkSnippet: (p) =>
            `const lease = await client.lease.createLease(${JSON.stringify(p, null, 2)});`,
    },
    {
        id: "staged-tx.proposeEvidenceAttestation",
        service: "staged-tx",
        action: "proposeEvidenceAttestation",
        canonicalKey: "evidence_gate",
        custodyMode: "SELF_CUSTODY",
        reversibility: "REVERSIBLE",
        description:
            "Propose a tenant-isolated 2-witness (Bayyinah) SHA-256 evidence attestation gated strictly by accredited domain badge.",
        invariantRule:
            "namespace non-empty, subjectDigest 32-byte SHA-256, witnessQuorum >= 2, badge-only requiredDomain.",
        defaultPayload: {
            namespace: "dining-guild",
            subjectDigest:
                "0x8f2d4a6c1e9b03758f2d4a6c1e9b03758f2d4a6c1e9b03758f2d4a6c1e9b0375",
            schemaHash:
                "0x1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a",
            requiredDomain: "verified-diner",
            witnessQuorum: 2,
            conflictSet: [],
        },
        sdkSnippet: (p) =>
            `await client.stagedTx.proposeEvidenceAttestation(${JSON.stringify(p, null, 2)});`,
    },
    {
        id: "evals.recordPairwiseVote",
        service: "evals",
        action: "recordPairwiseVote",
        canonicalKey: "evals",
        custodyMode: "SELF_CUSTODY",
        reversibility: "REVERSIBLE",
        description:
            "Submit a head-to-head pairwise ballot over 32-byte artifact digests into a tenant-isolated Schulze Condorcet round.",
        invariantRule:
            "Candidates are strictly non-zero 32-byte SHA-256 artifact digests; human accounts are never ranked.",
        defaultPayload: {
            roundId: 1,
            winnerDigest:
                "0x1111111111111111111111111111111111111111111111111111111111111111",
            loserDigest:
                "0x2222222222222222222222222222222222222222222222222222222222222222",
            evidenceDigest:
                "0x8f2d4a6c1e9b03758f2d4a6c1e9b03758f2d4a6c1e9b03758f2d4a6c1e9b0375",
        },
        sdkSnippet: (p) =>
            `await client.evals.recordPairwiseVote(${JSON.stringify(p, null, 2)});`,
    },
    {
        id: "payrails.generateSplitIntent",
        service: "payrails",
        action: "generateSplitIntent",
        canonicalKey: "payrails",
        custodyMode: "WADIAH_TRUST",
        reversibility: "REVERSIBLE",
        description:
            "Generate a governed commercial multi-party payout split (default 93% Owner / 4% Mutual Risk Pool / 3% SaaS, saasFeeBps <= 500).",
        invariantRule:
            "0 protocol-author keys; governed saasFeeBps <= 500 ceiling; requires explicit settlementTrack & non-zero intentHash.",
        defaultPayload: {
            leaseId: 101,
            railType: "stripe_connect",
            grossAmountCents: 18000,
            lenderAccount: "asset-owner",
            saasFeeBps: 300,
            riskPoolFeeBps: 400,
            settlementTrack: "EXTERNAL_ATTESTED",
            intentHash: "0x" + "0".repeat(64),
        },
        sdkSnippet: (p) =>
            `await client.payrails.generateSplitIntent(${JSON.stringify(p, null, 2)});`,
    },
    {
        id: "claims.submitTriageCase",
        service: "claims",
        action: "submitTriageCase",
        canonicalKey: "claim_council",
        custodyMode: "WADIAH_TRUST",
        reversibility: "DISPUTE_FREEZABLE",
        description:
            "Submit a tenant-isolated k-of-n bounded peer triage case with SHA-256 evidence digests.",
        invariantRule:
            "Requires non-empty SHA-256 evidenceDigests, positive capAmount, requiredApprovals >= 2, and voter recusal outside conflictSet.",
        defaultPayload: {
            namespace: "fashion-guild",
            evidenceDigests: [
                "0x4b9e2d1c8a7f6054321fedcba9876543210fedcba9876543210fedcba9876543",
                "0x7f8e9d0c1b2a39485766554433221100fedcba9876543210fedcba9876543210",
            ],
            conflictSet: ["alice"],
            capAmount: { value: 650000 },
            requiredApprovals: 2,
        },
        sdkSnippet: (p) =>
            `await client.claims.submitTriageCase(${JSON.stringify(p, null, 2)});`,
    },
    {
        id: "netting.executeBilateralNetting",
        service: "netting",
        action: "executeBilateralNetting",
        canonicalKey: "netting",
        custodyMode: "SELF_CUSTODY",
        reversibility: "REVERSIBLE",
        description:
            "Algorithmically net reciprocal B2B invoices with $0 cash wire or interest-bearing factoring.",
        invariantRule:
            "Extinguishes mutual debt obligations at par value (Muqassah).",
        defaultPayload: {
            invoice1Id: 510,
            invoice2Id: 511,
            clearedAmountUsd4: 48000000,
        },
        sdkSnippet: (p) =>
            `await client.netting.executeBilateralNetting(${JSON.stringify(p, null, 2)});`,
    },
    {
        id: "payrails.createZakatRemittanceSplit",
        service: "payrails",
        action: "createZakatRemittanceSplit",
        canonicalKey: "zakat_tamlik",
        custodyMode: "WADIAH_TRUST",
        reversibility: "REVERSIBLE",
        description:
            "Create a 100% principal delivery Zakat Tamlik remittance split (default optional tip = 0; explicit infraOpsVault required if tip > 0).",
        invariantRule:
            "protocolFeeDeduction MUST be 0; sadaqahTipAmount defaults to 0 (no silent tip); requires non-zero intentHash.",
        defaultPayload: {
            attestationId: 501,
            mode: "ZAKAT_TAMLIK_100",
            railType: "evm_safe",
            corridorJurisdiction: "TR",
            recipientBridgeVault:
                "0x71c9a2e4b8f013579bdf02468ace13579bdf0246",
            zakatPrincipalAmount: 100000,
            sadaqahTipAmount: 0,
            protocolFeeDeduction: 0,
            recipientCommitmentHash:
                "0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
            settlementTrack: "CUSTODIAL_ATOMIC",
            intentHash: "0x" + "0".repeat(64),
        },
        sdkSnippet: (p) =>
            `await client.payrails.createZakatRemittanceSplit(${JSON.stringify(p, null, 2)});`,
    },
    {
        id: "waqf.createEndowment",
        service: "waqf",
        action: "createEndowment",
        canonicalKey: "waqf",
        custodyMode: "WADIAH_TRUST",
        reversibility: "IRREVERSIBLE_CORPUS_LOCK",
        description:
            "Create a corpus-locked Waqf endowment treasury with immutable shurut hash, scholar attestation, and 2-of-3 board quorum.",
        invariantRule:
            "Corpus principal is permanently locked (IRREVERSIBLE_CORPUS_LOCK); requires shurutHash, scholarAttestationHash, and intentHash.",
        defaultPayload: {
            label: "Al-Noor Masjid Education Endowment",
            corpusPrincipal: 25000000,
            shurutHash:
                "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            scholarAttestationHash:
                "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            allowedCategories: ["education", "humanitarian"],
            maxSingleDisbursement: 250000,
            boardMembers: ["alice", "inspector-1", "asset-owner"],
            quorumThreshold: 2,
            custodianAccount: "custody",
            intentHash: "0x" + "0".repeat(64),
        },
        sdkSnippet: (p) =>
            `await client.waqf.createEndowment(${JSON.stringify(p, null, 2)});`,
    },
    {
        id: "escrow.createContract",
        service: "escrow",
        action: "createContract",
        canonicalKey: "escrow",
        custodyMode: "WADIAH_TRUST",
        reversibility: "DISPUTE_FREEZABLE",
        description:
            "Create a milestone escrow contract backed by odd-panel Tahkim arbitration (>= 3 distinct arbitrators) and segregated ESCROW_ADL lock.",
        invariantRule:
            "Odd arbitrator panel >= 3 distinct accounts; DISPUTE_FREEZABLE posture; explicit custodian if not SELF_CUSTODY; non-zero intentHash.",
        defaultPayload: {
            templateId: 1,
            expectedTemplateHash:
                "0x6e5d4c3b2a1908f76e5d4c3b2a1908f76e5d4c3b2a1908f76e5d4c3b2a1908f7",
            contractor: "asset-owner",
            arbitrators: ["arb1", "arb2", "arb3"],
            milestoneAmounts: [500000, 500000],
            termsCommitmentHash:
                "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
            paymentTokenId: 1,
            custodyMode: "WADIAH_TRUST",
            custodian: "custody",
            intentHash: "0x" + "0".repeat(64),
        },
        sdkSnippet: (p) =>
            `await client.escrow.createContract(${JSON.stringify(p, null, 2)});`,
    },
    {
        id: "auth-delg.setEndowmentPolicy",
        service: "auth-delg",
        action: "setEndowmentPolicy",
        canonicalKey: "endowment_policy",
        custodyMode: "SHURA_CO_CUSTODY",
        reversibility: "TIMELOCKED_MIGRATION",
        description:
            "Bind institutional endowment treasury authorization policy with explicit intentHash acknowledgment.",
        invariantRule:
            "Requires explicit IntentPreview acknowledgment before altering treasury delegation targets.",
        defaultPayload: {
            account: "waqf-treasury",
            yieldAccount: "yields",
            approvedInvestments: ["solar-pool-1"],
            intentHash: "0x" + "0".repeat(64),
        },
        sdkSnippet: (p) =>
            `await client.authDelg.setEndowmentPolicy(${JSON.stringify(p, null, 2)});`,
    },
    {
        id: "groups.createGroup",
        service: "groups",
        action: "createGroup",
        canonicalKey: "group",
        custodyMode: "SELF_CUSTODY",
        reversibility: "REVERSIBLE",
        description:
            "Create a standing or concentric recursive Group gated by accredited domain badge (zero numeric trust scores).",
        invariantRule:
            "Charter requires non-zero 32-byte SHA-256 commitment and optional requiredDomain badge.",
        defaultPayload: {
            account: "garment-coop",
            parentGroupId: 0,
            label: "Local Garment Makers Guild",
            charterHash:
                "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
            requiredDomain: "garment-cooperative",
            endsAt: null,
        },
        sdkSnippet: (p) =>
            `await client.groups.createGroup(${JSON.stringify(p, null, 2)});`,
    },
    {
        id: "groups.bindAuthPolicy",
        service: "groups",
        action: "bindAuthPolicy",
        canonicalKey: "circle",
        custodyMode: "SHURA_CO_CUSTODY",
        reversibility: "TIMELOCKED_MIGRATION",
        description:
            "Bind a bounded Decision Circle authorization policy to a target service/method with explicit intentHash confirmation.",
        invariantRule:
            "Scoped auth policy binding requires explicit IntentPreview confirmation (TIMELOCKED_MIGRATION).",
        defaultPayload: {
            account: "garment-coop",
            serviceName: "custody",
            methodName: "approveRecovery",
            circleId: 1,
            intentHash: "0x" + "0".repeat(64),
        },
        sdkSnippet: (p) =>
            `await client.groups.bindAuthPolicy(${JSON.stringify(p, null, 2)});`,
    },
];

function extractIntentSummary(
    tpl: ActionTemplate,
    payload: Record<string, any>,
    activeAccountName: string,
): {
    custodyMode: IntentCustodyMode;
    reversibility: IntentReversibilityKind;
    params: Record<string, string>;
    flows: IntentFlowLine[];
} {
    const custodyMode =
        (payload.custodyMode as IntentCustodyMode) ||
        (payload.mode === "SELF_CUSTODY" ||
        payload.mode === "SHURA_CO_CUSTODY" ||
        payload.mode === "WADIAH_TRUST"
            ? (payload.mode as IntentCustodyMode)
            : tpl.custodyMode);

    const params: Record<string, string> = {};
    for (const [k, v] of Object.entries(payload)) {
        if (k === "intentHash" || k === "intent_hash" || v === undefined || v === null) {
            continue;
        }
        if (typeof v === "object" && "value" in v) {
            params[k] = String(v.value);
        } else if (Array.isArray(v)) {
            params[k] = v.join(",");
        } else if (typeof v === "object") {
            params[k] = JSON.stringify(v);
        } else {
            params[k] = String(v);
        }
    }

    const flows: IntentFlowLine[] = [];
    if (tpl.service === "custody" && tpl.action === "deposit") {
        flows.push({
            from: activeAccountName,
            to: String(payload.custodian || "custody"),
            amount: Math.max(0, Math.trunc(Number(payload.amount ?? 0))),
            compartment: String(payload.compartment || "WADIAH_DEPOSIT"),
        });
    } else if (tpl.service === "custody" && tpl.action === "purifyFloatInterest") {
        flows.push({
            from: String(payload.custodian || "custody"),
            to: "charity",
            amount: Math.max(0, Math.trunc(Number(payload.amount ?? 0))),
            compartment: "CHARITY_SINK",
        });
    } else if (tpl.id === "payrails.createZakatRemittanceSplit") {
        const principal = Math.max(
            0,
            Math.trunc(Number(payload.zakatPrincipalAmount ?? 0)),
        );
        flows.push({
            from: activeAccountName,
            to: `custody-${String(payload.corridorJurisdiction || "TR").toLowerCase()}`,
            amount: principal,
            compartment: "ZAKAT_TRUST",
        });
        const tip = Math.max(0, Math.trunc(Number(payload.sadaqahTipAmount ?? 0)));
        if (tip > 0) {
            flows.push({
                from: activeAccountName,
                to: String(payload.infraOpsVault || "UNSPECIFIED_INFRA_VAULT"),
                amount: tip,
                compartment: "OPERATOR_OPS",
            });
        }
    } else if (tpl.id === "payrails.generateSplitIntent") {
        const gross = Math.max(0, Math.trunc(Number(payload.grossAmountCents ?? 0)));
        const saasBps = Math.max(0, Math.trunc(Number(payload.saasFeeBps ?? 300)));
        const riskBps = Math.max(0, Math.trunc(Number(payload.riskPoolFeeBps ?? 400)));
        const riskAmt = Math.floor((gross * riskBps) / 10000);
        const saasAmt = Math.floor((gross * saasBps) / 10000);
        const ownerAmt = Math.max(0, gross - riskAmt - saasAmt);
        flows.push(
            {
                from: activeAccountName,
                to: String(payload.lenderAccount || "asset-owner"),
                amount: ownerAmt,
                compartment: "WADIAH_DEPOSIT",
            },
            {
                from: activeAccountName,
                to: "riskpool",
                amount: riskAmt,
                compartment: "TAKAFUL_POOL",
            },
            {
                from: activeAccountName,
                to: "platform",
                amount: saasAmt,
                compartment: "OPERATOR_OPS",
            },
        );
    } else if (tpl.id === "waqf.createEndowment") {
        flows.push({
            from: activeAccountName,
            to: "waqf",
            amount: Math.max(0, Math.trunc(Number(payload.corpusPrincipal ?? 0))),
            compartment: "WAQF_CORPUS",
        });
    } else if (tpl.id === "escrow.createContract") {
        const total = Array.isArray(payload.milestoneAmounts)
            ? payload.milestoneAmounts.reduce(
                  (acc: number, x: unknown) => acc + Math.max(0, Math.trunc(Number(x || 0))),
                  0,
              )
            : 0;
        flows.push({
            from: activeAccountName,
            to: String(payload.custodian || payload.contractor || "custody"),
            amount: total,
            compartment: "ESCROW_ADL",
        });
    } else if (tpl.id === "lease.createLease") {
        const gross =
            typeof payload.grossPayment === "object"
                ? Math.trunc(Number(payload.grossPayment?.value ?? 0))
                : Math.trunc(Number(payload.grossPayment ?? 0));
        flows.push({
            from: activeAccountName,
            to: String(payload.lessor || "asset-owner"),
            amount: Math.max(0, gross),
            compartment: "WADIAH_DEPOSIT",
        });
    }

    return {
        custodyMode,
        reversibility: tpl.reversibility,
        params,
        flows,
    };
}

export const ActionsPlaygroundPage: React.FC = () => {
    const [searchParams] = useSearchParams();
    const {
        executeStudioAction,
        executeGraphqlQuery,
        endpoint,
        locale,
        activeAccount,
        term,
    } = useStudio();

    const initialService = searchParams.get("service");
    const initialTab =
        searchParams.get("tab") === "graphql" ? "graphql" : "reducer";

    const [mode, setMode] = useState<"reducer" | "graphql">(initialTab);
    const [selectedTemplateId, setSelectedTemplateId] = useState<string>(() => {
        if (initialService) {
            const match = ACTION_TEMPLATES.find(
                (t) => t.service === initialService,
            );
            if (match) return match.id;
        }
        return ACTION_TEMPLATES[0].id;
    });

    const selectedTemplate = useMemo(
        () =>
            ACTION_TEMPLATES.find((t) => t.id === selectedTemplateId) ??
            ACTION_TEMPLATES[0],
        [selectedTemplateId],
    );

    const [jsonText, setJsonText] = useState<string>(() =>
        JSON.stringify(selectedTemplate.defaultPayload, null, 2),
    );
    const [tangibleRatioInput, setTangibleRatioInput] =
        useState<string>("10000");
    const [evidenceHashInput, setEvidenceHashInput] = useState<string>(
        "0x8f2d4a6c1e9b03758f2d4a6c1e9b03758f2d4a6c1e9b03758f2d4a6c1e9b0375",
    );
    const [hashSourceText, setHashSourceText] = useState<string>(
        "POS Receipt #8841 - Sufra Woodfire Supper Club - $240.00",
    );
    const [lastResult, setLastResult] = useState<{
        ok: boolean;
        message: string;
        timestamp: string;
    } | null>(null);

    // ExplicitIntentDrawer gate state
    const [intentDrawerOpen, setIntentDrawerOpen] = useState(false);
    const [pendingPreview, setPendingPreview] =
        useState<StudioIntentPreview | null>(null);
    const [pendingPayload, setPendingPayload] =
        useState<Record<string, any> | null>(null);
    const [isDispatchingIntent, setIsDispatchingIntent] = useState(false);

    // GraphQL state
    const [gqlService, setGqlService] = useState<string>(
        initialService || "custody",
    );
    const [gqlQuery, setGqlQuery] = useState<string>(
        STUDIO_TABLES.find((t) => t.service === (initialService || "custody"))
            ?.graphqlQuery || STUDIO_TABLES[1].graphqlQuery,
    );
    const [gqlOutput, setGqlOutput] = useState<string>("");
    const [gqlMeta, setGqlMeta] = useState<{
        mode: "live" | "sandbox";
        elapsedMs: number;
    } | null>(null);

    // Modern Web Guidance: validate-input-after-interaction WeakMap fallback
    const formRef = useRef<HTMLFormElement | null>(null);
    useEffect(() => {
        const form = formRef.current;
        if (!form) return;
        const dirtyState = new WeakMap<HTMLInputElement, boolean>();

        const updateState = (input: HTMLInputElement) => {
            const isValid = input.checkValidity();
            input.classList.toggle("user-invalid-fallback", !isValid);
            input.classList.toggle("user-valid-fallback", isValid);
            if (!isValid) {
                input.setAttribute("aria-invalid", "true");
            } else {
                input.removeAttribute("aria-invalid");
            }
        };

        const handleBlur = (e: Event) => {
            const target = e.target;
            if (target instanceof HTMLInputElement) {
                dirtyState.set(target, true);
                updateState(target);
            }
        };

        const handleInput = (e: Event) => {
            const target = e.target;
            if (target instanceof HTMLInputElement && dirtyState.get(target)) {
                updateState(target);
            }
        };

        form.addEventListener("blur", handleBlur, true);
        form.addEventListener("input", handleInput, true);
        return () => {
            form.removeEventListener("blur", handleBlur, true);
            form.removeEventListener("input", handleInput, true);
        };
    }, [selectedTemplateId]);

    const handleSelectTemplate = (tpl: ActionTemplate) => {
        setSelectedTemplateId(tpl.id);
        setJsonText(JSON.stringify(tpl.defaultPayload, null, 2));
        setLastResult(null);
    };

    const generateDigestAndApply = async () => {
        const digest = await computeSha256Hex(hashSourceText);
        setEvidenceHashInput(digest);
        try {
            const parsed = JSON.parse(jsonText);
            if ("evidenceHash" in parsed) parsed.evidenceHash = digest;
            if ("recipientCommitmentHash" in parsed)
                parsed.recipientCommitmentHash = digest;
            if ("preConditionEvidenceHash" in parsed)
                parsed.preConditionEvidenceHash = digest;
            if ("proofHash" in parsed) parsed.proofHash = digest;
            if ("statementHash" in parsed) parsed.statementHash = digest;
            if (parsed.config && "legalWrapperHash" in parsed.config) {
                parsed.config.legalWrapperHash = digest;
            }
            setJsonText(JSON.stringify(parsed, null, 2));
            toast.success("Generated 32-byte SHA-256 Digest", {
                description: digest,
            });
        } catch {
            // ignore JSON parse error while editing
        }
    };

    const dispatchFinalPayload = async (finalPayload: Record<string, any>) => {
        const res = await executeStudioAction(
            selectedTemplate.service,
            selectedTemplate.action,
            finalPayload,
        );
        setLastResult({
            ok: res.ok,
            message: res.message,
            timestamp: new Date().toLocaleTimeString(),
        });
        if (res.ok) {
            toast.success(
                `Executed ${selectedTemplate.service}::${selectedTemplate.action}`,
                { description: res.message },
            );
        } else {
            toast.error("Transaction Reverted by Protocol Guard", {
                description: res.message,
            });
        }
    };

    const handleRunReducer = async (e: React.FormEvent) => {
        e.preventDefault();
        try {
            const parsed = JSON.parse(jsonText);
            if (
                isConsequentialStudioAction(
                    selectedTemplate.service,
                    selectedTemplate.action,
                )
            ) {
                const summary = extractIntentSummary(
                    selectedTemplate,
                    parsed,
                    activeAccount.account,
                );
                const preview = await buildStudioIntentPreview({
                    service: selectedTemplate.service,
                    action: selectedTemplate.action,
                    custodyMode: summary.custodyMode,
                    reversibility: summary.reversibility,
                    params: summary.params,
                    flows: summary.flows,
                });
                setPendingPayload(parsed);
                setPendingPreview(preview);
                setIntentDrawerOpen(true);
                return;
            }

            await dispatchFinalPayload(parsed);
        } catch (err: any) {
            toast.error("Invalid JSON Payload", {
                description: err?.message || "Check JSON syntax",
            });
        }
    };

    const handleConfirmExplicitIntent = async (preview: StudioIntentPreview) => {
        if (!pendingPayload) return;
        setIsDispatchingIntent(true);
        try {
            const nextPayload = { ...pendingPayload };
            if ("intentHash" in nextPayload) {
                nextPayload.intentHash = preview.intentHash;
                setJsonText(JSON.stringify(nextPayload, null, 2));
            }
            setIntentDrawerOpen(false);
            await dispatchFinalPayload(nextPayload);
        } finally {
            setIsDispatchingIntent(false);
        }
    };

    const handleRunGraphql = async () => {
        const res = await executeGraphqlQuery(gqlService, gqlQuery);
        setGqlMeta({ mode: res.mode, elapsedMs: res.elapsedMs });
        const responseObj = {
            data: res.data,
            extensions: {
                engine: "VeriTrie Verifiable Wasm",
                mode: res.mode,
                executionTimeMs: res.elapsedMs,
            },
        };
        setGqlOutput(JSON.stringify(responseObj, null, 2));
        toast.success(
            `Queried /api/${gqlService}/graphql in ${res.elapsedMs} ms (${res.mode})`,
        );
    };

    return (
        <div className="mx-auto max-w-7xl space-y-6">
            {/* Header & Mode Switcher */}
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                <div>
                    <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
                        <Terminal className="h-6 w-6 text-emerald-400" />
                        Wasm Action Runner &amp; GraphQL Playground
                    </h1>
                    <p className="text-muted-foreground text-xs">
                        Dispatch transactions directly to canonical Wasm services
                        with live commercial invariant verification.
                    </p>
                </div>

                <div className="bg-muted inline-flex rounded-lg p-1">
                    <button
                        type="button"
                        onClick={() => setMode("reducer")}
                        className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                            mode === "reducer"
                                ? "bg-emerald-600 text-white"
                                : "text-muted-foreground hover:text-foreground"
                        }`}
                    >
                        Wasm Action / Reducer Runner
                    </button>
                    <button
                        type="button"
                        onClick={() => setMode("graphql")}
                        className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                            mode === "graphql"
                                ? "bg-emerald-600 text-white"
                                : "text-muted-foreground hover:text-foreground"
                        }`}
                    >
                        VeriTrie GraphQL Playground
                    </button>
                </div>
            </div>

            {mode === "reducer" ? (
                <div className="grid gap-6 lg:grid-cols-12">
                    {/* Left List of Canonical Actions */}
                    <div className="space-y-2 lg:col-span-4">
                        <p className="text-muted-foreground px-1 text-xs font-semibold uppercase">
                            Canonical Wasm Actions (llms.txt)
                        </p>
                        <div className="space-y-1.5">
                            {ACTION_TEMPLATES.map((tpl) => {
                                const active = tpl.id === selectedTemplate.id;
                                return (
                                    <button
                                        key={tpl.id}
                                        type="button"
                                        onClick={() =>
                                            handleSelectTemplate(tpl)
                                        }
                                        className={`flex w-full flex-col rounded-lg border p-3 text-left transition-colors ${
                                            active
                                                ? "border-emerald-500/50 bg-emerald-500/10"
                                                : "border-border bg-card/50 hover:bg-muted/50"
                                        }`}
                                    >
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="font-mono text-xs font-semibold text-emerald-400">
                                                {tpl.service}::{tpl.action}
                                            </span>
                                            <Badge
                                                variant="outline"
                                                className="text-[10px]"
                                            >
                                                {term(tpl.canonicalKey)}
                                            </Badge>
                                        </div>
                                        <p className="text-muted-foreground mt-1 line-clamp-2 text-[11px]">
                                            {tpl.description}
                                        </p>
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    {/* Right Action Builder & Validator */}
                    <div className="space-y-4 lg:col-span-8">
                        <Card>
                            <CardHeader className="pb-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div>
                                        <CardTitle className="font-mono text-base">
                                            POST /api/{selectedTemplate.service}
                                            /action/{selectedTemplate.action}
                                        </CardTitle>
                                        <CardDescription className="mt-1 text-xs">
                                            {selectedTemplate.description}
                                        </CardDescription>
                                    </div>
                                    <Badge className="bg-amber-500/15 font-mono text-xs text-amber-300">
                                        {term(selectedTemplate.canonicalKey)}
                                    </Badge>
                                </div>
                            </CardHeader>

                            <CardContent>
                                <form
                                    ref={formRef}
                                    noValidate
                                    onSubmit={handleRunReducer}
                                    className="space-y-4"
                                >
                                    {/* Hardcoded Invariant Banner */}
                                    <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs">
                                        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                                        <div>
                                            <span className="font-semibold text-amber-300">
                                                Protocol Invariant Guard:{" "}
                                            </span>
                                            <span className="text-zinc-200">
                                                {selectedTemplate.invariantRule}
                                            </span>
                                        </div>
                                    </div>

                                    {/* Interactive Invariant Quick-Test Controls (following validate-input-after-interaction) */}
                                    <div className="grid gap-4 rounded-lg border border-white/10 bg-zinc-900/50 p-3.5 sm:grid-cols-2">
                                        <div className="studio-field">
                                            <label
                                                htmlFor="tangible-ratio-input"
                                                className="text-xs font-semibold"
                                            >
                                                Tangible Backing Floor (
                                                <code>tangibleRatioBps</code>)
                                            </label>
                                            {/* MANDATORY per validate-input-after-interaction: Place format hints above the input */}
                                            <span
                                                id="tangible-ratio-hint"
                                                className="studio-hint"
                                            >
                                                Required integer: 5100 to 10000
                                                bps (51.00% – 100.00%)
                                            </span>
                                            <input
                                                id="tangible-ratio-input"
                                                type="number"
                                                required
                                                min={5100}
                                                max={10000}
                                                value={tangibleRatioInput}
                                                onChange={(e) => {
                                                    const val = e.target.value;
                                                    setTangibleRatioInput(val);
                                                    try {
                                                        const parsed =
                                                            JSON.parse(jsonText);
                                                        if (parsed.config) {
                                                            parsed.config.tangibleRatioBps =
                                                                Number(val);
                                                            setJsonText(
                                                                JSON.stringify(
                                                                    parsed,
                                                                    null,
                                                                    2,
                                                                ),
                                                            );
                                                        }
                                                    } catch {
                                                        // ignore
                                                    }
                                                }}
                                                aria-describedby="tangible-ratio-hint"
                                                aria-errormessage="tangible-ratio-err"
                                                className="border-border bg-background w-full rounded border px-2.5 py-1.5 font-mono text-xs"
                                            />
                                            <div
                                                id="tangible-ratio-err"
                                                className="studio-error-msg"
                                            >
                                                <AlertTriangle className="h-3.5 w-3.5" />
                                                Bay&apos; al-Dayn Violation: Must
                                                be &ge; 5100 bps (51%).
                                            </div>
                                        </div>

                                        <div className="studio-field">
                                            <label
                                                htmlFor="evidence-hash-input"
                                                className="text-xs font-semibold"
                                            >
                                                Ricardian SHA-256 Digest (
                                                <code>evidenceHash</code>)
                                            </label>
                                            {/* MANDATORY per validate-input-after-interaction: Place format hints above the input */}
                                            <span
                                                id="evidence-hash-hint"
                                                className="studio-hint"
                                            >
                                                Format: 0x + 64 hexadecimal
                                                characters (32 bytes)
                                            </span>
                                            <input
                                                id="evidence-hash-input"
                                                type="text"
                                                required
                                                pattern="^0x[0-9a-fA-F]{64}$"
                                                value={evidenceHashInput}
                                                onChange={(e) => {
                                                    const val = e.target.value;
                                                    setEvidenceHashInput(val);
                                                    try {
                                                        const parsed =
                                                            JSON.parse(jsonText);
                                                        if (
                                                            "evidenceHash" in
                                                            parsed
                                                        )
                                                            parsed.evidenceHash =
                                                                val;
                                                        if (
                                                            "preConditionEvidenceHash" in
                                                            parsed
                                                        )
                                                            parsed.preConditionEvidenceHash =
                                                                val;
                                                        setJsonText(
                                                            JSON.stringify(
                                                                parsed,
                                                                null,
                                                                2,
                                                            ),
                                                        );
                                                    } catch {
                                                        // ignore
                                                    }
                                                }}
                                                aria-describedby="evidence-hash-hint"
                                                aria-errormessage="evidence-hash-err"
                                                className="border-border bg-background w-full rounded border px-2.5 py-1.5 font-mono text-xs"
                                            />
                                            <div
                                                id="evidence-hash-err"
                                                className="studio-error-msg"
                                            >
                                                <AlertTriangle className="h-3.5 w-3.5" />
                                                Must be a 66-char 0x-prefixed
                                                SHA-256 hex digest.
                                            </div>
                                        </div>
                                    </div>

                                    {/* 1-Click WebCrypto SHA-256 Evidence Hasher */}
                                    <div className="border-border bg-muted/30 flex flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-center">
                                        <div className="flex-1">
                                            <label
                                                htmlFor="hash-source"
                                                className="text-muted-foreground block text-[11px] font-medium"
                                            >
                                                WebCrypto SHA-256 Receipt / Photo
                                                Digest Helper:
                                            </label>
                                            <input
                                                id="hash-source"
                                                type="text"
                                                value={hashSourceText}
                                                onChange={(e) =>
                                                    setHashSourceText(
                                                        e.target.value,
                                                    )
                                                }
                                                className="bg-transparent font-mono text-xs focus:outline-none w-full"
                                            />
                                        </div>
                                        <Button
                                            type="button"
                                            variant="outline"
                                            size="sm"
                                            onClick={generateDigestAndApply}
                                            className="shrink-0 text-xs"
                                        >
                                            <Hash className="mr-1.5 h-3.5 w-3.5 text-emerald-400" />
                                            Hash &amp; Inject SHA-256
                                        </Button>
                                    </div>

                                    {/* Action JSON Payload Editor */}
                                    <div className="space-y-1.5">
                                        <div className="flex items-center justify-between">
                                            <label
                                                htmlFor="action-json-editor"
                                                className="font-mono text-xs font-semibold"
                                            >
                                                Action Arguments JSON Payload
                                            </label>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setTangibleRatioInput(
                                                        "4000",
                                                    );
                                                    const broken =
                                                        structuredClone(
                                                            selectedTemplate.defaultPayload,
                                                        );
                                                    if (broken.config) {
                                                        broken.config.tangibleRatioBps = 4000;
                                                    }
                                                    setJsonText(
                                                        JSON.stringify(
                                                            broken,
                                                            null,
                                                            2,
                                                        ),
                                                    );
                                                }}
                                                className="text-[11px] text-amber-400 underline hover:text-amber-300"
                                            >
                                                Test &lt;51% Revert Guard
                                            </button>
                                        </div>
                                        <textarea
                                            id="action-json-editor"
                                            rows={10}
                                            value={jsonText}
                                            onChange={(e) =>
                                                setJsonText(e.target.value)
                                            }
                                            className="border-border bg-zinc-950 w-full rounded-lg border p-3 font-mono text-xs text-emerald-300 focus:outline-none"
                                        />
                                    </div>

                                    <div className="flex items-center justify-between gap-3">
                                        <Button
                                            type="submit"
                                            className="bg-emerald-600 text-white hover:bg-emerald-500"
                                        >
                                            <Play className="mr-1.5 h-4 w-4" />
                                            {isConsequentialStudioAction(
                                                selectedTemplate.service,
                                                selectedTemplate.action,
                                            )
                                                ? "Review Intent & Execute"
                                                : "Execute"}{" "}
                                            {selectedTemplate.service}::
                                            {selectedTemplate.action}
                                        </Button>

                                        <div className="flex flex-wrap items-center gap-1.5">
                                            <Button
                                                type="button"
                                                variant="outline"
                                                size="sm"
                                                onClick={() => {
                                                    try {
                                                        const parsed =
                                                            JSON.parse(jsonText);
                                                        navigator.clipboard.writeText(
                                                            selectedTemplate.sdkSnippet(
                                                                parsed,
                                                            ),
                                                        );
                                                        toast.success(
                                                            "Copied TypeScript SDK call",
                                                        );
                                                    } catch {
                                                        toast.error(
                                                            "Fix JSON before copying SDK snippet",
                                                        );
                                                    }
                                                }}
                                                className="text-xs"
                                            >
                                                <Code2 className="mr-1.5 h-3.5 w-3.5" />
                                                SDK
                                            </Button>
                                            <Button
                                                type="button"
                                                variant="outline"
                                                size="sm"
                                                onClick={() => {
                                                    try {
                                                        const parsed =
                                                            JSON.parse(jsonText);
                                                        const curlCmd = `curl -sS -X POST "${endpoint.replace(/\/$/, "")}/api/${selectedTemplate.service}/action/${selectedTemplate.action}" -H "Content-Type: application/json" -H "X-Psibase-Account: ${activeAccount.account}" -d '${JSON.stringify(parsed)}'`;
                                                        navigator.clipboard.writeText(
                                                            curlCmd,
                                                        );
                                                        toast.success(
                                                            "Copied curl command",
                                                        );
                                                    } catch {
                                                        toast.error(
                                                            "Fix JSON before copying curl",
                                                        );
                                                    }
                                                }}
                                                className="text-xs"
                                            >
                                                <Terminal className="mr-1.5 h-3.5 w-3.5" />
                                                cURL
                                            </Button>
                                            <Button
                                                type="button"
                                                variant="outline"
                                                size="sm"
                                                onClick={() => {
                                                    try {
                                                        const parsed =
                                                            JSON.parse(jsonText);
                                                        const mcpCall = JSON.stringify(
                                                            {
                                                                tool: "muabase_call_action",
                                                                arguments: {
                                                                    service:
                                                                        selectedTemplate.service,
                                                                    action: selectedTemplate.action,
                                                                    payload: parsed,
                                                                    dryRun: false,
                                                                },
                                                            },
                                                            null,
                                                            2,
                                                        );
                                                        navigator.clipboard.writeText(
                                                            mcpCall,
                                                        );
                                                        toast.success(
                                                            "Copied MCP muabase_call_action JSON",
                                                        );
                                                    } catch {
                                                        toast.error(
                                                            "Fix JSON before copying MCP call",
                                                        );
                                                    }
                                                }}
                                                className="text-xs"
                                            >
                                                <Sparkles className="mr-1.5 h-3.5 w-3.5 text-amber-400" />
                                                MCP
                                            </Button>
                                        </div>
                                    </div>
                                </form>

                                {lastResult && (
                                    <div
                                        className={`mt-4 flex items-start gap-2.5 rounded-lg border p-3 font-mono text-xs ${
                                            lastResult.ok
                                                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                                                : "border-rose-500/40 bg-rose-500/10 text-rose-300"
                                        }`}
                                    >
                                        {lastResult.ok ? (
                                            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                                        ) : (
                                            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                                        )}
                                        <div>
                                            <div className="font-semibold">
                                                {lastResult.ok
                                                    ? `Committed to VeriTrie (${lastResult.timestamp})`
                                                    : `State Transition Reverted (${lastResult.timestamp})`}
                                            </div>
                                            <div className="mt-0.5">
                                                {lastResult.message}
                                            </div>
                                        </div>
                                    </div>
                                )}
                            </CardContent>
                        </Card>
                    </div>
                </div>
            ) : (
                /* VeriTrie GraphQL Playground */
                <div className="grid gap-6 lg:grid-cols-12">
                    <Card className="lg:col-span-6">
                        <CardHeader className="pb-3">
                            <div className="flex items-center justify-between">
                                <CardTitle className="text-sm font-semibold">
                                    GraphQL Query Editor
                                </CardTitle>
                                <select
                                    aria-label="Target Wasm Service"
                                    value={gqlService}
                                    onChange={(e) => {
                                        const svc = e.target.value;
                                        setGqlService(svc);
                                        const found = STUDIO_TABLES.find(
                                            (t) => t.service === svc,
                                        );
                                        if (found)
                                            setGqlQuery(found.graphqlQuery);
                                    }}
                                    className="border-border bg-background rounded border px-2 py-1 font-mono text-xs"
                                >
                                    {STUDIO_TABLES.map((t) => (
                                        <option key={t.id} value={t.service}>
                                            /api/{t.service}/graphql (
                                            {t.tableName})
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <CardDescription className="text-xs">
                                Query Wasm tables directly without external
                                subgraph indexers.
                            </CardDescription>
                        </CardHeader>
                        <CardContent className="space-y-3">
                            <textarea
                                rows={12}
                                value={gqlQuery}
                                onChange={(e) => setGqlQuery(e.target.value)}
                                aria-label="GraphQL Query"
                                className="border-border bg-zinc-950 w-full rounded-lg border p-3 font-mono text-xs text-amber-200 focus:outline-none"
                            />
                            <div className="flex items-center justify-between">
                                <Button
                                    onClick={handleRunGraphql}
                                    className="bg-emerald-600 text-white hover:bg-emerald-500"
                                >
                                    <Play className="mr-1.5 h-4 w-4" />
                                    Run Query
                                </Button>
                                <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={() => {
                                        navigator.clipboard.writeText(
                                            `const data = await client.query("${gqlService}", \`${gqlQuery}\`);`,
                                        );
                                        toast.success(
                                            "Copied client.query() snippet",
                                        );
                                    }}
                                    className="text-xs"
                                >
                                    <Copy className="mr-1.5 h-3.5 w-3.5" />
                                    Copy client.query()
                                </Button>
                            </div>
                        </CardContent>
                    </Card>

                    <Card className="lg:col-span-6">
                        <CardHeader className="pb-3">
                            <div className="flex items-center justify-between">
                                <CardTitle className="text-sm font-semibold">
                                    VeriTrie GraphQL Response
                                </CardTitle>
                                <Badge
                                    variant="outline"
                                    className="border-emerald-500/40 font-mono text-[10px] text-emerald-400"
                                >
                                    {gqlMeta
                                        ? `${gqlMeta.elapsedMs} ms · ${gqlMeta.mode}`
                                        : "Ready"}
                                </Badge>
                            </div>
                            <CardDescription className="text-xs">
                                Real-time response payload from{" "}
                                <code>/api/{gqlService}/graphql</code>
                            </CardDescription>
                        </CardHeader>
                        <CardContent>
                            <pre className="border-border bg-zinc-950 h-[300px] overflow-auto rounded-lg border p-3 font-mono text-xs text-emerald-300">
                                {gqlOutput ||
                                    "// Click 'Run Query' to inspect live VeriTrie records"}
                            </pre>
                        </CardContent>
                    </Card>
                </div>
            )}

            <ExplicitIntentDrawer
                open={intentDrawerOpen}
                onOpenChange={setIntentDrawerOpen}
                preview={pendingPreview}
                locale={locale}
                isDispatching={isDispatchingIntent}
                confirmLabel={`Sign & Dispatch ${selectedTemplate.service}::${selectedTemplate.action}`}
                onConfirm={handleConfirmExplicitIntent}
            />
        </div>
    );
};
