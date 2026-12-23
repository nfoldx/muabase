import type { TerminologyLocale } from "@muabase/headless-sdk/types";
import protocolManifest from "../../../../../../spec/protocol-manifest.json";

export interface TerminologyMapping {
    key: string;
    institutional: string;
    muamalat: string;
    service: string;
    description: string;
}

export const CANONICAL_TERMINOLOGY: TerminologyMapping[] =
    protocolManifest.terminology;

export const STUDIO_CANONICAL_SERVICES = protocolManifest.services.map((s) => ({
    slug: s.slug,
    category: s.category,
    tables: s.tables.length,
    actions: s.actions.length,
}));

export function formatTerm(
    canonicalKey: string,
    locale: TerminologyLocale,
): string {
    const found = CANONICAL_TERMINOLOGY.find((t) => t.key === canonicalKey);
    if (!found) return canonicalKey;
    return locale === "muamalat" ? found.muamalat : found.institutional;
}

export interface StudioAccountProfile {
    account: string;
    role: string;
    domainBadges: string[];
}

export const STUDIO_ACCOUNTS: StudioAccountProfile[] = [
    {
        account: "alice",
        role: "Lead Builder & Verified Humanitarian Witness",
        domainBadges: ["rwa-appraiser", "humanitarian-verifier"],
    },
    {
        account: "asset-owner",
        role: "RWA Lessor, Cooperative Host & Amanah Custodian",
        domainBadges: ["amanah-custodian", "solar-operator"],
    },
    {
        account: "chef-omar",
        role: "Supper Club Host & Dining Verifier",
        domainBadges: ["verified-diner", "michelin-alumni"],
    },
    {
        account: "inspector-1",
        role: "Shariah Reviewer, Auditor & Humanitarian Witness",
        domainBadges: [
            "humanitarian-verifier",
            "cpa-auditor",
            "shariah-reviewer",
        ],
    },
    {
        account: "charity",
        role: "Public Endowment & Tathir Charity Sink Vault",
        domainBadges: ["endowment-vault", "tathir-sink"],
    },
];

export interface StudioTableDefinition {
    id: string;
    tableName: string;
    service: string;
    canonicalKey: string;
    primaryKey: string;
    indexes?: string[];
    invariantNote?: string;
    description: string;
    graphqlQuery: string;
    columns: Array<{
        key: string;
        label: string;
        type: "string" | "number" | "bps" | "usd4" | "cents" | "hash" | "badge" | "boolean";
        nullable?: boolean;
    }>;
}

export const STUDIO_TABLES: StudioTableDefinition[] = [
    {
        id: "AssetPoolTable",
        tableName: "AssetPoolTable",
        service: "tokens",
        canonicalKey: "asset_pool",
        primaryKey: "tokenId",
        indexes: ["tokenId (PK)", "custodianAccount", "tangibleRatioBps"],
        invariantNote: "tangibleRatioBps >= 5100 (Bay' al-Dayn floor); badge-gated appraiser verification; charitySinkAccount defaults to 'charity'.",
        description:
            "Registered RWA asset series with >= 5100 bps tangible floor, co-owner ROFR windows, accredited appraiser badges, and charity sink routing.",
        graphqlQuery: `{
  token(tokenId: "1042") {
    id
    nftId
    precision
    issuedSupply
    maxIssuedSupply
  }
}`,
        columns: [
            { key: "tokenId", label: "Token ID", type: "number" },
            { key: "title", label: "Series Title", type: "string" },
            { key: "tangibleRatioBps", label: "Tangible Ratio", type: "bps" },
            { key: "requiredDomainBadge", label: "Required Badge", type: "badge" },
            { key: "priorityWindowSec", label: "ROFR Window (s)", type: "number" },
            { key: "charitySinkAccount", label: "Charity Sink", type: "badge" },
            { key: "legalWrapperHash", label: "Legal Digest H(M)", type: "hash" },
        ],
    },
    {
        id: "LeaseTable",
        tableName: "LeaseTable",
        service: "lease",
        canonicalKey: "lease",
        primaryKey: "leaseId",
        indexes: ["leaseId (PK)", "lessor", "lessee", "status"],
        invariantNote: "Currency values use 4-decimal integer units ($1.00 = 10000). Late deterrences route 100% to charity sink.",
        description:
            "Active and completed P2P rentals, supper club bookings, and progressive equity leases (93% Owner / 4% Mutual Risk Pool / 3% SaaS).",
        graphqlQuery: `{
  leasesByLessor(lessor: "asset-owner") {
    leaseId
    lessor
    lessee
    tokenId
    durationSec
    grossPayment {
      value
    }
    status
    isProgressiveBuyout
    charitySinkAccount
    preConditionEvidenceHash
  }
}`,
        columns: [
            { key: "leaseId", label: "Lease ID", type: "number" },
            { key: "lessor", label: "Lessor", type: "badge" },
            { key: "lessee", label: "Lessee", type: "badge" },
            { key: "tokenId", label: "Token ID", type: "number" },
            { key: "grossPayment", label: "Gross Payment", type: "usd4" },
            { key: "status", label: "Status", type: "badge" },
            { key: "preConditionEvidenceHash", label: "Pre-Condition H(M)", type: "hash" },
        ],
    },
    {
        id: "EvidenceAttestationTable",
        tableName: "EvidenceAttestationTable",
        service: "staged-tx",
        canonicalKey: "evidence_gate",
        primaryKey: "attestationId",
        indexes: ["attestationId (PK)", "namespace + attestationId", "subjectDigest"],
        invariantNote: "Tenant-isolated by namespace; witnessQuorum >= 2; subjectDigest must be non-zero 32-byte SHA-256 with zero PII on-chain.",
        description:
            "Tenant-isolated 2-witness Bayyinah evidence attestations emitting immutable pull-based AttestationReceipts.",
        graphqlQuery: `{
  evidenceAttestations(first: 20) {
    edges {
      node {
        attestationId
        namespace
        proposer
        requiredDomain
        witnessQuorum
        subjectDigest
        quorumSatisfied
      }
    }
  }
}`,
        columns: [
            { key: "attestationId", label: "Attestation ID", type: "number" },
            { key: "namespace", label: "Namespace", type: "badge" },
            { key: "proposer", label: "Proposer", type: "badge" },
            { key: "requiredDomain", label: "Domain Badge", type: "badge" },
            { key: "witnessQuorum", label: "Witness Quorum", type: "number" },
            { key: "subjectDigest", label: "Subject SHA-256", type: "hash" },
            { key: "quorumSatisfied", label: "Receipt Ready", type: "badge" },
        ],
    },
    {
        id: "CondorcetRankingTable",
        tableName: "RankingRoundTable",
        service: "evals",
        canonicalKey: "evals",
        primaryKey: "candidateDigest",
        indexes: ["roundId (PK)", "namespace + roundId"],
        invariantNote: "Candidates are strictly non-zero 32-byte SHA-256 artifact digests — human accounts are structurally impossible to rank.",
        description:
            "Tenant-isolated Schulze Condorcet pairwise ranking rounds over artifact digests emitting immutable RankingReceipts.",
        graphqlQuery: `{
  rankingRounds(first: 20) {
    edges {
      node {
        roundId
        namespace
        owner
        candidateDigests
        requiredDomain
        finalized
      }
    }
  }
}`,
        columns: [
            { key: "roundId", label: "Round ID", type: "number" },
            { key: "namespace", label: "Namespace", type: "badge" },
            { key: "label", label: "Artifact Label", type: "string" },
            { key: "candidateDigest", label: "Artifact SHA-256", type: "hash" },
            { key: "schulzeRank", label: "Condorcet Rank", type: "number" },
            { key: "pairwiseWins", label: "Pairwise Wins", type: "number" },
            { key: "pairwiseLosses", label: "Pairwise Losses", type: "number" },
        ],
    },
    {
        id: "TriageCaseTable",
        tableName: "TriageCaseTable",
        service: "claims",
        canonicalKey: "claim_council",
        primaryKey: "caseId",
        indexes: ["caseId (PK)", "namespace + caseId"],
        invariantNote: "Tenant-isolated k-of-n bounded triage: non-empty SHA-256 evidenceDigests, voter recusal outside conflictSet, requiredApprovals >= 2, conservative min within capAmount.",
        description:
            "Tenant-isolated peer triage cases emitting immutable pull-based TriageReceipts consumed by downstream app services.",
        graphqlQuery: `{
  getTriageCase(caseId: 701) {
    caseId
    namespace
    proposer
    capAmount {
      value
    }
    approvedAmount {
      value
    }
    requiredApprovals
    status
    evidenceDigests
  }
}`,
        columns: [
            { key: "caseId", label: "Case ID", type: "number" },
            { key: "namespace", label: "Namespace", type: "badge" },
            { key: "proposer", label: "Proposer", type: "badge" },
            { key: "capAmount", label: "Cap Amount", type: "usd4" },
            { key: "approvedAmount", label: "Approved (Min)", type: "usd4" },
            { key: "status", label: "Triage Status", type: "badge" },
            { key: "primaryEvidenceDigest", label: "Evidence H(M)", type: "hash" },
        ],
    },
    {
        id: "SplitIntentTable",
        tableName: "SplitIntentTable",
        service: "payrails",
        canonicalKey: "payrails",
        primaryKey: "intentId",
        indexes: ["intentId (PK)", "leaseId", "railType"],
        invariantNote: "0 operator keys. COMMERCIAL_93_4_3 uses exact integer cents; ZAKAT_TAMLIK_100 enforces protocolFeeDeduction === 0.",
        description:
            "0-Key Non-Custodial multi-party payment splits across Stripe Connect, Bitcoin Taproot Miniscript, and EVM Safe.",
        graphqlQuery: `{
  getSplitIntent(intentId: 901) {
    intentId
    leaseId
    payer
    railType
    settlementTrack
    grossAmountCents
    lenderAmountCents
    riskPoolAmountCents
    saasAmountCents
    settled
  }
}`,
        columns: [
            { key: "intentId", label: "Intent ID", type: "number" },
            { key: "mode", label: "Split Mode", type: "badge" },
            { key: "railType", label: "Settlement Rail", type: "badge" },
            { key: "grossAmountCents", label: "Gross Total", type: "cents" },
            { key: "owner93Cents", label: "Primary Recipient", type: "cents" },
            { key: "riskPool4Cents", label: "Reserve / Tip", type: "cents" },
            { key: "saasOperator3Cents", label: "Protocol Fee", type: "cents" },
        ],
    },
    {
        id: "InvoiceNettingTable",
        tableName: "InvoiceNettingTable",
        service: "netting",
        canonicalKey: "netting",
        primaryKey: "nettingId",
        indexes: ["nettingId (PK)", "partyA", "partyB"],
        invariantNote: "Zero-fee par-value set-off (Muqassah) between reciprocal B2B trade invoices.",
        description:
            "Zero-fee bilateral and cyclic B2B trade credit clearing and Wajahah liquidity routing.",
        graphqlQuery: `{
  getInvoice(invoiceId: 801) {
    invoiceId
    creditor
    debtor
    tokenId
    grossAmount {
      value
    }
    remainingBalance {
      value
    }
    dueDate
    invoiceHash
    settled
  }
}`,
        columns: [
            { key: "nettingId", label: "Netting ID", type: "number" },
            { key: "invoice1Id", label: "Invoice #1", type: "number" },
            { key: "invoice2Id", label: "Invoice #2", type: "number" },
            { key: "partyA", label: "Counterparty A", type: "badge" },
            { key: "partyB", label: "Counterparty B", type: "badge" },
            { key: "clearedAmountUsd4", label: "Cleared Obligations", type: "usd4" },
            { key: "status", label: "Netting Status", type: "badge" },
        ],
    },
    {
        id: "BridgeCorridorTable",
        tableName: "BridgeCorridorTable",
        service: "netting",
        canonicalKey: "fx_bridge",
        primaryKey: "deskId",
        indexes: ["deskId (PK)", "corridorJurisdiction", "active"],
        invariantNote: "ISO-3166-1 alpha-2 corridor codes; transparent FX spread bps; non-custodial EVM Safe / rail routing.",
        description:
            "Licensed non-custodial humanitarian and remittance bridge liquidity desks indexed by jurisdiction.",
        graphqlQuery: `{
  listBridgeCorridors(activeOnly: true) {
    deskId
    operator
    corridorJurisdiction
    fxSpreadBps
    evmSafeAddress
    active
  }
}`,
        columns: [
            { key: "deskId", label: "Desk ID", type: "number" },
            { key: "operatorAccount", label: "Operator", type: "badge" },
            { key: "corridorJurisdiction", label: "Corridor", type: "badge" },
            { key: "fxSpreadBps", label: "FX Spread", type: "bps" },
            { key: "evmSafeAddress", label: "Bridge Vault", type: "hash" },
            { key: "active", label: "Active", type: "boolean" },
        ],
    },
    {
        id: "StreamTable",
        tableName: "StreamTable",
        service: "yields",
        canonicalKey: "principal_lock",
        primaryKey: "poolId",
        indexes: ["poolId (PK)", "principalGuardLocked"],
        invariantNote: "Continuous u128 fixed-point half-life vesting streams; Hifz Asl al-Waqf principal lock lives in auth-delg / custody.",
        description:
            "Continuous u128 fixed-point vesting yield streams powering cooperative and research distributions.",
        graphqlQuery: `{
  streams(first: 20) {
    edges {
      node {
        nftId
        tokenId
        halfLifeSeconds
        deposited
        claimed
        vested
        claimable
        unclaimed
        lastDepositTimestamp
      }
    }
  }
}`,
        columns: [
            { key: "poolId", label: "Pool ID", type: "number" },
            { key: "poolName", label: "Cooperative Pool", type: "string" },
            { key: "principalLockedUsd4", label: "Locked Principal", type: "usd4" },
            { key: "grossYieldBps", label: "Gross Yield", type: "bps" },
            { key: "effectivePayoutBps", label: "Smoothed Payout", type: "bps" },
            { key: "reserveBalanceUsd4", label: "Stabilization Reserve", type: "usd4" },
            { key: "principalGuardLocked", label: "Principal Guard", type: "boolean" },
        ],
    },
    {
        id: "EndowmentTable",
        tableName: "EndowmentTable",
        service: "waqf",
        canonicalKey: "waqf",
        primaryKey: "endowmentId",
        indexes: ["endowmentId (PK)", "stewardAccount"],
        invariantNote: "2-of-3 board quorum, donor shurut disbursement caps, and immutable principal preservation.",
        description:
            "Perpetual corpus-locked endowments with yield attestations, shurut period caps, and multi-steward board approvals.",
        graphqlQuery: `{
  endowments {
    endowmentId
    label
    founder
    corpusPrincipal
    yieldBalance
    totalDisbursed
    quorumThreshold
    principalLocked
  }
}`,
        columns: [
            { key: "endowmentId", label: "Waqf ID", type: "number" },
            { key: "name", label: "Endowment Name", type: "string" },
            { key: "stewardAccount", label: "Lead Steward", type: "badge" },
            { key: "principalCents", label: "Locked Corpus", type: "cents" },
            { key: "availableYieldCents", label: "Distributable Yield", type: "cents" },
            { key: "shurutCapBps", label: "Shurut Cap", type: "bps" },
        ],
    },
    {
        id: "ContractTable",
        tableName: "ContractTable",
        service: "escrow",
        canonicalKey: "escrow",
        primaryKey: "contractId",
        indexes: ["contractId (PK)", "contractType", "status"],
        invariantNote: "Scholar-attested templates; milestone release gated by evidence; 2-of-3 Tahkim arbitration on dispute.",
        description:
            "Commercial Istisna' & Mudarabah milestone escrow contracts with native 2-of-3 Tahkim arbitration.",
        graphqlQuery: `{
  contracts {
    contractId
    contractKind
    funder
    contractor
    totalEscrow
    releasedAmount
    status
    templateHash
  }
}`,
        columns: [
            { key: "contractId", label: "Contract ID", type: "number" },
            { key: "contractType", label: "Structure", type: "badge" },
            { key: "counterpartyA", label: "Party A", type: "badge" },
            { key: "counterpartyB", label: "Party B", type: "badge" },
            { key: "escrowCents", label: "Escrow Value", type: "cents" },
            { key: "status", label: "Status", type: "badge" },
            { key: "templateHash", label: "Template H(M)", type: "hash" },
        ],
    },
    {
        id: "CredentialTable",
        tableName: "CredentialTable",
        service: "creds",
        canonicalKey: "domain_badge",
        primaryKey: "account",
        indexes: ["account (PK)", "primaryBadge", "active"],
        invariantNote: "Soulbound accredited domain badges only (e.g., humanitarian-verifier, cpa-auditor, shariah-reviewer, amanah-custodian). Zero numeric person scores.",
        description:
            "Soulbound accredited domain competence badges issued by verified authorities.",
        graphqlQuery: `{
  credentialTable {
    account
    primaryBadge
    issuer
    badgeHash
    active
  }
}`,
        columns: [
            { key: "account", label: "Account", type: "badge" },
            { key: "primaryBadge", label: "Accredited Badge", type: "badge" },
            { key: "issuer", label: "Authorized Issuer", type: "badge" },
            { key: "badgeHash", label: "Credential H(M)", type: "hash" },
            { key: "active", label: "Active", type: "boolean" },
        ],
    },
    {
        id: "GroupTable",
        tableName: "GroupTable",
        service: "groups",
        canonicalKey: "group",
        primaryKey: "groupId",
        indexes: ["groupId (PK)", "parentGroupId"],
        invariantNote: "Recursive Groups bounded by MAX_CONCENTRIC_DEPTH = 8. Badge-gated membership with evidence-gated recall (quorum >= 2, target recused).",
        description:
            "Standing and concentric recursive Groups (communities, trade guild cooperatives, chapters, or time-bounded cohorts).",
        graphqlQuery: `{
  group(groupId: 1) {
    groupId
    parentGroupId
    concentricDepth
    account
    founder
    label
    requiredDomain
    charterHash
  }
}`,
        columns: [
            { key: "groupId", label: "Group ID", type: "number" },
            { key: "parentGroupId", label: "Parent Group", type: "number" },
            { key: "concentricDepth", label: "Depth", type: "number" },
            { key: "label", label: "Group Label", type: "string" },
            { key: "founder", label: "Founder", type: "badge" },
            { key: "requiredDomain", label: "Required Badge", type: "badge" },
            { key: "charterHash", label: "Charter H(M)", type: "hash" },
        ],
    },
    {
        id: "CircleTable",
        tableName: "CircleTable",
        service: "groups",
        canonicalKey: "circle",
        primaryKey: "circleId",
        indexes: ["circleId (PK)", "parentGroupId", "namespace"],
        invariantNote: "Default 3–7 peers (flexible 1–64 concentric rings). Persistent across 1..N synchronous calls and powers scoped auth-delg policies.",
        description:
            "Bounded multi-call Decision Circles / Roundtables & Review Panels with opt-in Shura delegation.",
        graphqlQuery: `{
  circle(circleId: 1) {
    circleId
    parentGroupId
    namespace
    label
    minSize
    maxSize
    quorumThreshold
    callCount
    status
    mandateHash
  }
}`,
        columns: [
            { key: "circleId", label: "Circle ID", type: "number" },
            { key: "namespace", label: "Namespace", type: "badge" },
            { key: "label", label: "Circle / Roundtable", type: "string" },
            { key: "minSize", label: "Min", type: "number" },
            { key: "maxSize", label: "Max", type: "number" },
            { key: "quorumThreshold", label: "Quorum", type: "number" },
            { key: "callCount", label: "Calls", type: "number" },
            { key: "status", label: "Status", type: "badge" },
            { key: "mandateHash", label: "Mandate H(M)", type: "hash" },
        ],
    },
    {
        id: "CompartmentTable",
        tableName: "CompartmentTable",
        service: "custody",
        canonicalKey: "amanah_custody",
        primaryKey: "compartment",
        indexes: ["custodian + compartment + assetId (PK)", "status"],
        invariantNote: "Zero commingling (khalt): segregated compartments block OPERATOR_OPS transfers; FROZEN_SHORTFALL/FROZEN_STALE block inflows/fees while keeping depositor exits open.",
        description:
            "Segregated Amanah custody compartments enforcing full-reserve liabilities and continuous solvency status.",
        graphqlQuery: `{
  compartments(custodian: "custody") {
    custodian
    compartment
    assetId
    totalLiabilities
    lastVerifiedReserve
    status
    lastProofHash
  }
}`,
        columns: [
            { key: "custodian", label: "Custodian", type: "badge" },
            { key: "compartment", label: "Compartment", type: "badge" },
            { key: "assetId", label: "Asset ID", type: "number" },
            { key: "totalLiabilities", label: "Liabilities", type: "cents" },
            { key: "lastVerifiedReserve", label: "CPA Reserve", type: "cents" },
            { key: "status", label: "Solvency", type: "badge" },
            { key: "lastProofHash", label: "Proof H(M)", type: "hash" },
        ],
    },
    {
        id: "ReserveAttestationTable",
        tableName: "ReserveAttestationTable",
        service: "custody",
        canonicalKey: "solvency_proof",
        primaryKey: "attestationId",
        indexes: ["attestationId (PK)", "custodian", "compartment"],
        invariantNote: "Only accounts holding the accredited 'cpa-auditor' badge in creds may record live Proof of Reserve attestations.",
        description:
            "CPA-attested Continuous Proof of Solvency snapshots with attestation timestamps and proof hashes.",
        graphqlQuery: `{
  reserveAttestations(custodian: "custody") {
    attestationId
    custodian
    compartment
    auditor
    verifiedReserve
    proofHash
  }
}`,
        columns: [
            { key: "attestationId", label: "Attestation ID", type: "number" },
            { key: "custodian", label: "Custodian", type: "badge" },
            { key: "compartment", label: "Compartment", type: "badge" },
            { key: "auditor", label: "CPA Auditor", type: "badge" },
            { key: "verifiedReserve", label: "Verified Reserve", type: "cents" },
            { key: "proofHash", label: "Proof H(M)", type: "hash" },
        ],
    },
    {
        id: "PurificationLedgerTable",
        tableName: "PurificationLedgerTable",
        service: "custody",
        canonicalKey: "tathir_purification",
        primaryKey: "entryId",
        indexes: ["entryId (PK)", "custodian"],
        invariantNote: "Tathir Purification: 100% of unavoidable legacy float interest routes directly to 'charity' in CHARITY_SINK.",
        description:
            "Immutable ledger of purified legacy banking float interest routed 100% to charity.",
        graphqlQuery: `{
  purificationLedger(custodian: "custody") {
    entryId
    custodian
    assetId
    amount
    charitySinkAccount
    statementHash
  }
}`,
        columns: [
            { key: "entryId", label: "Entry ID", type: "number" },
            { key: "custodian", label: "Custodian", type: "badge" },
            { key: "assetId", label: "Asset ID", type: "number" },
            { key: "amount", label: "Purified Float", type: "cents" },
            { key: "charitySinkAccount", label: "Charity Sink", type: "badge" },
            { key: "statementHash", label: "Statement H(M)", type: "hash" },
        ],
    },
];

export const INITIAL_TABLE_ROWS: Record<string, Record<string, any>[]> = {
    GroupTable: [
        {
            groupId: 1,
            parentGroupId: 0,
            concentricDepth: 0,
            label: "Atelier Garment Makers Cooperative",
            founder: "asset-owner",
            requiredDomain: "garment-cooperative",
            charterHash:
                "0xa1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
        },
        {
            groupId: 2,
            parentGroupId: 0,
            concentricDepth: 0,
            label: "Regional Tastemakers Syndicate",
            founder: "chef-omar",
            requiredDomain: "verified-diner",
            charterHash:
                "0xb2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3",
        },
    ],
    CircleTable: [
        {
            circleId: 1,
            parentGroupId: 1,
            namespace: "fashion-guild",
            label: "Textile Quality Review Panel #1",
            minSize: 3,
            maxSize: 7,
            quorumThreshold: 2,
            callCount: 2,
            status: "ACTIVE",
            mandateHash:
                "0xc3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4",
        },
        {
            circleId: 2,
            parentGroupId: 2,
            namespace: "dining-guild",
            label: "Supper Club Tasting Roundtable #1",
            minSize: 3,
            maxSize: 7,
            quorumThreshold: 3,
            callCount: 1,
            status: "ACTIVE",
            mandateHash:
                "0xd4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5",
        },
    ],
    AssetPoolTable: [
        {
            tokenId: 1042,
            title: "Chanel Classic Flap Archive Series #1042",
            tangibleRatioBps: 10000,
            requiredDomainBadge: "rwa-appraiser",
            appraiserAccount: "alice",
            priorityWindowSec: 86400,
            maxHolders: 99,
            custodianAccount: "custody",
            charitySinkAccount: "charity",
            legalWrapperHash:
                "0x8a4f2c91e03b77d215a9e41028c3f6b7d8e9a0123456789abcdef0123456789a",
        },
        {
            tokenId: 2010,
            title: "Brooklyn Community Solar Microgrid PPA #2010",
            tangibleRatioBps: 9400,
            requiredDomainBadge: "solar-operator",
            appraiserAccount: "asset-owner",
            priorityWindowSec: 86400,
            maxHolders: 250,
            custodianAccount: "asset-owner",
            charitySinkAccount: "charity",
            legalWrapperHash:
                "0x3f91b7c4d2e8016a54f209c8e1174a6b90d3c2e1f4a5b6c7d8e9f0a1b2c3d4e5",
        },
        {
            tokenId: 3005,
            title: "Leica M11 Cinema Lens Co-Op Kit #3005",
            tangibleRatioBps: 10000,
            requiredDomainBadge: "rwa-appraiser",
            appraiserAccount: "alice",
            priorityWindowSec: 172800,
            maxHolders: 24,
            custodianAccount: "asset-owner",
            charitySinkAccount: "charity",
            legalWrapperHash:
                "0x7c1d5e9a2b4f803165e2d9c4b7a0f1234567890abcdef1234567890abcdef123",
        },
    ],
    LeaseTable: [
        {
            leaseId: 101,
            lessor: "asset-owner",
            lessee: "alice",
            tokenId: 1042,
            durationSec: 345600,
            grossPayment: 1800000,
            status: "Active",
            isProgressiveBuyout: false,
            charitySinkAccount: "charity",
            preConditionEvidenceHash:
                "0x4b9e2d1c8a7f6054321fedcba9876543210fedcba9876543210fedcba9876543",
        },
        {
            leaseId: 102,
            lessor: "chef-omar",
            lessee: "alice",
            tokenId: 3001,
            durationSec: 14400,
            grossPayment: 2400000,
            status: "ReturnedClean",
            isProgressiveBuyout: false,
            charitySinkAccount: "charity",
            preConditionEvidenceHash:
                "0x9d1a3c5e7f0b2468ace13579bdf02468ace13579bdf02468ace13579bdf02468",
        },
        {
            leaseId: 103,
            lessor: "asset-owner",
            lessee: "inspector-1",
            tokenId: 2010,
            durationSec: 2592000,
            grossPayment: 14500000,
            status: "Active",
            isProgressiveBuyout: true,
            charitySinkAccount: "charity",
            preConditionEvidenceHash:
                "0x1f2e3d4c5b6a79801f2e3d4c5b6a79801f2e3d4c5b6a79801f2e3d4c5b6a7980",
        },
    ],
    EvidenceAttestationTable: [
        {
            attestationId: 501,
            namespace: "dining-guild",
            proposer: "alice",
            requiredDomain: "verified-diner",
            witnessQuorum: 2,
            subjectDigest:
                "0x8f2d4a6c1e9b03758f2d4a6c1e9b03758f2d4a6c1e9b03758f2d4a6c1e9b0375",
            quorumSatisfied: "Receipt Ready",
        },
        {
            attestationId: 502,
            namespace: "halal-trace",
            proposer: "inspector-1",
            requiredDomain: "food-auditor",
            witnessQuorum: 2,
            subjectDigest:
                "0x4b9e2d1c8a7f6054321fedcba9876543210fedcba9876543210fedcba9876543",
            quorumSatisfied: "Receipt Ready",
        },
    ],
    CondorcetRankingTable: [
        {
            roundId: 1,
            namespace: "dining-guild",
            label: "Sufra Woodfire Supper Club (SoHo)",
            candidateDigest:
                "0x1111111111111111111111111111111111111111111111111111111111111111",
            schulzeRank: 1,
            pairwiseWins: 42,
            pairwiseLosses: 4,
        },
        {
            roundId: 1,
            namespace: "dining-guild",
            label: "Al-Andalus Tasting Room (TriBeCa)",
            candidateDigest:
                "0x2222222222222222222222222222222222222222222222222222222222222222",
            schulzeRank: 2,
            pairwiseWins: 35,
            pairwiseLosses: 11,
        },
        {
            roundId: 2,
            namespace: "oss-grants",
            label: "Zero-Copy VeriTrie B-Tree Compaction Patch",
            candidateDigest:
                "0x3333333333333333333333333333333333333333333333333333333333333333",
            schulzeRank: 1,
            pairwiseWins: 19,
            pairwiseLosses: 1,
        },
    ],
    TriageCaseTable: [
        {
            caseId: 701,
            namespace: "fashion-guild",
            proposer: "asset-owner",
            capAmount: 650000,
            approvedAmount: 600000,
            requiredApprovals: 2,
            status: "Approved (Receipt)",
            primaryEvidenceDigest:
                "0x5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b",
        },
    ],
    SplitIntentTable: [
        {
            intentId: 901,
            leaseId: 101,
            mode: "COMMERCIAL_93_4_3",
            railType: "stripe_connect",
            grossAmountCents: 18000,
            owner93Cents: 16740,
            riskPool4Cents: 720,
            saasOperator3Cents: 540,
            lenderAccount: "asset-owner",
        },
        {
            intentId: 902,
            leaseId: 102,
            mode: "COMMERCIAL_93_4_3",
            railType: "bitcoin_taproot",
            grossAmountCents: 24000,
            owner93Cents: 22320,
            riskPool4Cents: 960,
            saasOperator3Cents: 720,
            lenderAccount: "chef-omar",
        },
        {
            intentId: 903,
            leaseId: 0,
            mode: "ZAKAT_TAMLIK_100",
            railType: "evm_safe",
            grossAmountCents: 100000,
            owner93Cents: 100000,
            riskPool4Cents: 1500,
            saasOperator3Cents: 0,
            lenderAccount: "corridor-tr-safe",
        },
    ],
    InvoiceNettingTable: [
        {
            nettingId: 801,
            invoice1Id: 410,
            invoice2Id: 411,
            partyA: "asset-owner",
            partyB: "chef-omar",
            clearedAmountUsd4: 42000000,
            status: "ClearedZeroFee",
        },
    ],
    BridgeCorridorTable: [
        {
            deskId: 1,
            operatorAccount: "anatolia-bridge",
            corridorJurisdiction: "TR",
            fxSpreadBps: 45,
            evmSafeAddress:
                "0x71c9a2e4b8f013579bdf02468ace13579bdf02468ace13579bdf02468ace1357",
            active: true,
        },
        {
            deskId: 2,
            operatorAccount: "gulf-corridor",
            corridorJurisdiction: "AE",
            fxSpreadBps: 30,
            evmSafeAddress:
                "0x2468ace13579bdf02468ace13579bdf02468ace13579bdf02468ace13579bdf0",
            active: true,
        },
    ],
    StreamTable: [
        {
            poolId: 1,
            poolName: "MizanVest Workforce Housing & Solar Trust I",
            principalLockedUsd4: 2500000000,
            grossYieldBps: 1140,
            effectivePayoutBps: 1025,
            reserveBalanceUsd4: 112500000,
            principalGuardLocked: true,
        },
    ],
    EndowmentTable: [
        {
            endowmentId: 1,
            name: "Al-Noor Community Masjid & Scholarship Waqf",
            stewardAccount: "charity",
            principalCents: 50000000,
            availableYieldCents: 3850000,
            boardQuorum: 2,
            shurutCapBps: 1500,
        },
    ],
    ContractTable: [
        {
            contractId: 401,
            contractType: "Istisna'",
            counterpartyA: "asset-owner",
            counterpartyB: "alice",
            escrowCents: 1250000,
            status: "Milestone1Funded",
            templateHash:
                "0x6e5d4c3b2a1908f76e5d4c3b2a1908f76e5d4c3b2a1908f76e5d4c3b2a1908f7",
        },
    ],
    CredentialTable: [
        {
            account: "alice",
            primaryBadge: "humanitarian-verifier",
            issuer: "charity",
            badgeHash:
                "0x1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b",
            active: true,
        },
        {
            account: "inspector-1",
            primaryBadge: "cpa-auditor",
            issuer: "charity",
            badgeHash:
                "0x2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c",
            active: true,
        },
        {
            account: "asset-owner",
            primaryBadge: "amanah-custodian",
            issuer: "charity",
            badgeHash:
                "0x3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d",
            active: true,
        },
    ],
    CompartmentTable: [
        {
            custodian: "custody",
            compartment: "WADIAH_DEPOSIT",
            assetId: 1,
            totalLiabilities: 12500000,
            lastVerifiedReserve: 12500000,
            status: "SOLVENT",
            lastProofHash:
                "0x9182736455aabbcc9182736455aabbcc9182736455aabbcc9182736455aabbcc",
        },
        {
            custodian: "custody",
            compartment: "ZAKAT_TRUST",
            assetId: 1,
            totalLiabilities: 5000000,
            lastVerifiedReserve: 5000000,
            status: "SOLVENT",
            lastProofHash:
                "0x82736455aabbcc9182736455aabbcc9182736455aabbcc9182736455aabbcc91",
        },
        {
            custodian: "custody",
            compartment: "CHARITY_SINK",
            assetId: 1,
            totalLiabilities: 18500,
            lastVerifiedReserve: 18500,
            status: "SOLVENT",
            lastProofHash:
                "0x736455aabbcc9182736455aabbcc9182736455aabbcc9182736455aabbcc9182",
        },
    ],
    ReserveAttestationTable: [
        {
            attestationId: 1,
            custodian: "custody",
            compartment: "WADIAH_DEPOSIT",
            auditor: "inspector-1",
            verifiedReserve: 12500000,
            proofHash:
                "0x9182736455aabbcc9182736455aabbcc9182736455aabbcc9182736455aabbcc",
        },
    ],
    PurificationLedgerTable: [
        {
            entryId: 1,
            custodian: "custody",
            assetId: 1,
            amount: 18500,
            charitySinkAccount: "charity",
            statementHash:
                "0x4a5b6c7d8e9f01234a5b6c7d8e9f01234a5b6c7d8e9f01234a5b6c7d8e9f0123",
        },
    ],
};
