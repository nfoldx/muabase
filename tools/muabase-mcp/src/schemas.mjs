import { BLUEPRINTS_MANIFEST, SCAFFOLD_TEMPLATES } from "../../lib/scaffold.mjs";

export const SERVER_INFO = {
  name: "muabase-mcp",
  version: "1.0.0",
};

export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-03-26", "2024-11-05"];

export const QUICKSTART_FILES = Object.fromEntries(
  BLUEPRINTS_MANIFEST.blueprints
    .filter((bp) => Boolean(bp.quickstartPath))
    .map((bp) => [bp.slug, bp.quickstartPath]),
);

export const TOOLS = [
  {
    name: "muabase_list_services",
    description:
      "List all 15 canonical Muabase Wasm service slugs, VeriTrie tables, actions, and dual-locale keys. Always call this before writing Muabase SDK or GraphQL code so you never hallucinate a service slug.",
    inputSchema: {
      type: "object",
      properties: {
        filter: {
          type: "string",
          description: "Optional substring filter on service slug, table, action, or description.",
        },
      },
    },
  },
  {
    name: "muabase_get_invariants",
    description:
      "Return Muabase's hardcoded mathematical invariants, basis-point scales, 4-decimal currency vs integer-cent rules, 93/4/3 & ZAKAT_TAMLIK_100 split formulas, zero-PII hash rules, and charity sink defaults.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "muabase_translate_term",
    description:
      "Translate between Muabase canonical keys, 'institutional' presentation terms, and 'muamalat' (Fiqh al-Mu'amalat) terms, and return the canonical underlying Wasm service slug.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Canonical key (e.g. 'lease', 'zakat_tamlik', 'amanah_custody'), institutional term, or muamalat term (e.g. 'Ijarah', 'Amanah Custody'). Omit to return the full 30-key dictionary.",
        },
        locale: {
          type: "string",
          enum: ["institutional", "muamalat"],
          description: "Optional preferred target locale.",
        },
      },
    },
  },
  {
    name: "muabase_compute_split",
    description:
      "Compute exact integer payout splits with zero floating-point drift for COMMERCIAL_93_4_3 (93% owner / 4% risk_pool / 3% SaaS), COMMERCIAL_GOVERNED (saasFeeBps <= 500 ceiling), or ZAKAT_TAMLIK_100 (100% beneficiary principal + optional separate Sadaqah tip).",
    inputSchema: {
      type: "object",
      properties: {
        mode: {
          type: "string",
          enum: ["COMMERCIAL_93_4_3", "COMMERCIAL_GOVERNED", "ZAKAT_TAMLIK_100"],
          description: "Split mode.",
        },
        amountMinorUnits: {
          type: "integer",
          description: "Gross amount in integer minor units (e.g. cents: $180.00 = 18000).",
        },
        saasFeeBps: {
          type: "integer",
          description: "Optional governed SaaS fee in basis points (must be <= 500 bps).",
        },
        riskPoolFeeBps: {
          type: "integer",
          description: "Optional mutual risk pool contribution in basis points (default 400 bps).",
        },
        custodianFeeBps: {
          type: "integer",
          description: "Optional custodian fee in basis points (default 0 bps).",
        },
        sadaqahTipAmount: {
          type: "integer",
          description: "Optional separate Sadaqah tip in minor units (ZAKAT_TAMLIK_100 only).",
        },
        protocolFeeDeduction: {
          type: "integer",
          description: "Must be 0 for ZAKAT_TAMLIK_100 (non-zero triggers Tamlik Violation).",
        },
      },
      required: ["mode", "amountMinorUnits"],
    },
  },
  {
    name: "muabase_hash_evidence",
    description:
      "Compute a 32-byte 0x-prefixed SHA-256 Ricardian evidence digest or zero-PII salted beneficiary commitment hash for Muabase actions.",
    inputSchema: {
      type: "object",
      properties: {
        input: {
          type: "string",
          description: "Raw text, receipt JSON, or salted beneficiary payload to hash.",
        },
        salt: {
          type: "string",
          description: "Optional salt prepended before hashing (recommended for zero-PII commitments).",
        },
        prefix0x: {
          type: "boolean",
          description: "Include '0x' prefix (default true).",
        },
      },
      required: ["input"],
    },
  },
  {
    name: "muabase_preview_intent",
    description:
      "Build a deterministic muabase.intent.v1 IntentPreview & SHA-256 intentHash contrasting locked protocol invariants against explicit user choices (custody mode, reversibility, exact flows) prior to signature or dispatch.",
    inputSchema: {
      type: "object",
      properties: {
        service: { type: "string", description: "Canonical Wasm service slug (e.g. 'payrails', 'custody', 'waqf')." },
        action: { type: "string", description: "Wasm action method name." },
        custodyMode: {
          type: "string",
          enum: ["SELF_CUSTODY", "SHURA_CO_CUSTODY", "WADIAH_TRUST"],
          description: "Custody posture governing asset control and recourse.",
        },
        reversibility: {
          type: "string",
          enum: ["REVERSIBLE", "TIMELOCKED_MIGRATION", "IRREVERSIBLE_CORPUS_LOCK", "DISPUTE_FREEZABLE"],
          description: "Reversibility / governance lock classification surfaced prior to signature.",
        },
        params: {
          type: "object",
          description: "Canonical string-valued parameter map sorted deterministically by UTF-8 key order.",
        },
        flows: {
          type: "array",
          description: "Ordered exact integer asset flows [{ from, to, amount, compartment }].",
          items: {
            type: "object",
            properties: {
              from: { type: "string" },
              to: { type: "string" },
              amount: { type: "integer" },
              compartment: { type: "string" },
            },
            required: ["from", "to", "amount", "compartment"],
          },
        },
        systemGuarantees: {
          type: "array",
          items: { type: "string" },
          description: "Optional explicit invariant guarantees list.",
        },
        userChoices: {
          type: "array",
          items: { type: "string" },
          description: "Optional explicit user consequence choices list.",
        },
      },
      required: ["service", "action", "custodyMode", "reversibility"],
    },
  },
  {
    name: "muabase_check_solvency",
    description:
      "Evaluate WADIAH_TRUST compartmental full-reserve solvency (SOLVENT, FROZEN_SHORTFALL, FROZEN_STALE) and verify Tathir 100% float-interest purification routing to 'charity'. Auto-freeze blocks new inflows & operator fees while keeping depositor withdrawals & UnilateralUserExit open.",
    inputSchema: {
      type: "object",
      properties: {
        totalLiabilities: {
          type: "integer",
          description: "Total compartment liabilities in integer minor units.",
        },
        verifiedReserve: {
          type: "integer",
          description: "CPA-attested reserve in integer minor units (omit if no attestation exists).",
        },
        attestedAtSec: {
          type: "integer",
          description: "Unix epoch seconds when the reserve proof was attested.",
        },
        maxAgeSec: {
          type: "integer",
          description: "Maximum attestation freshness window in seconds (default 86400).",
        },
        nowSec: {
          type: "integer",
          description: "Evaluation Unix epoch seconds (defaults to current timestamp).",
        },
        hasAttestation: {
          type: "boolean",
          description: "Whether an auditor attestation is on record.",
        },
        purifyFloatAmount: {
          type: "integer",
          description: "Optional float interest amount in minor units to evaluate under Tathir purification.",
        },
        charitySinkAccount: {
          type: "string",
          description: "Destination sink account for purified float interest (must be 'charity').",
        },
      },
      required: ["totalLiabilities"],
    },
  },
  {
    name: "muabase_validate_action",
    description:
      "Validate a Muabase Wasm service action payload offline against canonical service slugs and hardcoded protocol invariants before dispatching.",
    inputSchema: {
      type: "object",
      properties: {
        service: { type: "string", description: "Canonical Wasm service slug (e.g. 'tokens', 'lease', 'payrails', 'custody')." },
        action: { type: "string", description: "Action method name (e.g. 'configureAssetPool', 'createLease', 'deposit')." },
        payload: { type: "object", description: "JSON action arguments." },
      },
      required: ["service", "action", "payload"],
    },
  },
  {
    name: "muabase_query_graphql",
    description:
      "Execute a live GraphQL query against a Muabase Wasm service on psinode (VeriTrie storage engine).",
    inputSchema: {
      type: "object",
      properties: {
        service: { type: "string", description: "Canonical Wasm service slug (e.g. 'lease', 'tokens', 'custody', 'netting')." },
        query: { type: "string", description: "GraphQL query string." },
        variables: { type: "object", description: "Optional GraphQL variables." },
        endpoint: { type: "string", description: "Optional psinode endpoint override." },
        transport: { type: "string", enum: ["gateway", "subdomain"], description: "Optional transport override." },
      },
      required: ["service", "query"],
    },
  },
  {
    name: "muabase_query_sql",
    description:
      "Validate and execute a bounded read-only muabase.live_sql.v1 SELECT query against public VeriTrie tables, bounded INNER JOINs, or caller-scoped #[view] functions (zero SQL RLS) with automatic GraphQL fallback or dryRun inspection.",
    inputSchema: {
      type: "object",
      properties: {
        service: { type: "string", description: "Canonical Wasm service slug (e.g. 'lease', 'tokens', 'custody', 'netting')." },
        sql: { type: "string", description: "Read-only SELECT query conforming to muabase.live_sql.v1." },
        params: {
          type: "array",
          description: "Optional positional $1..$N parameter bindings (exact integers, strings, booleans, or null).",
        },
        dryRun: {
          type: "boolean",
          description: "If true, validate SQL and return AST summary, boundSql, target URL, sseUrl, and GraphQL fallback without sending HTTP.",
        },
        endpoint: { type: "string", description: "Optional psinode endpoint override." },
        transport: { type: "string", enum: ["gateway", "subdomain"], description: "Optional transport override." },
        account: { type: "string", description: "Optional caller account override for #[view] queries." },
      },
      required: ["service", "sql"],
    },
  },
  {
    name: "muabase_call_action",
    description:
      "Pre-flight validate commercial invariants and dispatch a Wasm service action to psinode. Set dryRun=true to inspect the resolved URL and invariant checks without sending.",
    inputSchema: {
      type: "object",
      properties: {
        service: { type: "string", description: "Canonical Wasm service slug." },
        action: { type: "string", description: "Wasm action method name." },
        payload: { type: "object", description: "Action arguments JSON." },
        account: { type: "string", description: "Optional sender account override." },
        endpoint: { type: "string", description: "Optional psinode endpoint override." },
        transport: { type: "string", enum: ["gateway", "subdomain"], description: "Optional transport override." },
        dryRun: { type: "boolean", description: "If true, validate and return resolved request without sending HTTP." },
      },
      required: ["service", "action", "payload"],
    },
  },
  {
    name: "muabase_fetch_state_proof",
    description:
      "Fetch an anchored veritrie.state_proof.v1 state inclusion/non-inclusion proof from psinode POST /native/proof/state.",
    inputSchema: {
      type: "object",
      properties: {
        db: { type: "string", description: "VeriTrie database name (default 'service')." },
        keyHex: { type: "string", description: "Hex-encoded state key." },
        keyUtf8: { type: "string", description: "UTF-8 state key (alternative to keyHex)." },
        endpoint: { type: "string", description: "Optional psinode endpoint override." },
      },
    },
  },
  {
    name: "muabase_verify_merkle_proof",
    description:
      "Cryptographically verify a veritrie.state_proof.v1 anchored Merkle proof bundle offline.",
    inputSchema: {
      type: "object",
      properties: {
        bundle: { type: "object", description: "Full veritrie.state_proof.v1 proof bundle JSON." },
        expectedRoot: { type: "string", description: "Optional expected 32-byte root hex." },
        expectedKeyHex: { type: "string", description: "Optional expected key hex." },
      },
      required: ["bundle"],
    },
  },
  {
    name: "muabase_health",
    description:
      "Check connectivity, RTT latency, and active configuration for the target psinode endpoint.",
    inputSchema: {
      type: "object",
      properties: {
        endpoint: { type: "string", description: "Optional psinode endpoint override." },
      },
    },
  },
  {
    name: "muabase_scaffold_app",
    description:
      "Generate a complete, zero-middleware Muabase project (muabase.json, .mcp.json, AGENTS.md, typed @muabase/headless-sdk client, vertical workflow, and invariant test) in one call instead of reinventing backend infrastructure.",
    inputSchema: {
      type: "object",
      properties: {
        appName: { type: "string", description: "Project package name (e.g. 'my-rental-app')." },
        template: {
          type: "string",
          enum: Object.keys(SCAFFOLD_TEMPLATES),
          description:
            "Vertical template: rental, dining, coop, forecasting, humanitarian, waqf, escrow, amanah (or amanah-cooperative), or blank.",
        },
        endpoint: { type: "string", description: "Optional psinode RPC endpoint." },
        transport: { type: "string", enum: ["gateway", "subdomain"] },
        locale: { type: "string", enum: ["institutional", "muamalat"] },
        account: { type: "string", description: "Default Muabase account." },
      },
    },
  },
  {
    name: "muabase_cloud_manage",
    description:
      "Manage Muabase Verifiable Managed Cloud deployments (muabase.cloud.v1) with dryRun=true preflight, deterministic muabase.intent.v1 IntentPreview + intentHash confirmation, Hybrid 3f + 1 BFT anti-theater validator quorum checks, creds gasless sponsor budgets, and 1-command portable VeriTrie exit snapshots (never a 16th Wasm service slug).",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "init",
            "provision",
            "deploy",
            "status",
            "peers",
            "configure_sponsor",
            "export_snapshot",
          ],
          description: "Managed Cloud lifecycle operation.",
        },
        projectSlug: { type: "string", description: "Deployment slug (lowercase alphanumeric/hyphen)." },
        mode: {
          type: "string",
          enum: ["anchored", "witnessed", "federated"],
          description: "Trust mode ('anchored' default prod, 'witnessed' live external witnesses, or 'federated' 3f + 1 multi-org consensus).",
        },
        hosting: {
          type: "string",
          enum: ["managed", "hybrid"],
          description: "Hosting topology ('managed' for anchored, or 'hybrid' for witnessed/federated with external independent peers).",
        },
        region: {
          type: "string",
          enum: ["us-east", "eu-central", "me-south", "ap-southeast"],
          description: "Primary cloud region.",
        },
        custodyMode: {
          type: "string",
          enum: ["SELF_CUSTODY", "SHURA_CO_CUSTODY", "WADIAH_TRUST"],
          description: "Custody posture governing asset exit & recovery.",
        },
        anchorTarget: {
          type: "string",
          enum: ["bitcoin_op_return", "evm_l2_calldata", "transparency_log"],
          description: "External checkpoint anchor target.",
        },
        anchorIntervalCommits: {
          type: "integer",
          description: "Merkle checkpoint sealing cadence in commits (>= 1).",
        },
        manifest: { type: "object", description: "Optional full muabase.cloud.v1 manifest object." },
        validators: {
          type: "array",
          description: "Hybrid 3f + 1 validator set [{ account, operatorId, provider, endpoint, role, publicKey? }].",
        },
        peersMode: {
          type: "string",
          enum: ["inspect", "configure"],
          description: "For action='peers': inspect or configure Hybrid BFT validator set.",
        },
        wasmServices: {
          type: "array",
          items: { type: "string" },
          description: "Canonical Wasm service slugs to deploy (subset of the 15 canonical slugs).",
        },
        wasmArtifactDigests: {
          type: "object",
          description: "Map of canonical Wasm service slug -> 64-hex SHA-256 Wasm artifact digest.",
        },
        sitesBundleDigest: {
          type: "string",
          description: "Optional 64-hex SHA-256 digest of strict-CSP sites bundle.",
        },
        strictCsp: {
          type: "boolean",
          description: "Enforce strict sites CSP and isolated supervisor.{{root}} signing origin (must be true).",
        },
        sponsorPolicy: {
          type: "object",
          description: "Gasless sponsor budget mapped to creds::configureSponsorPolicy.",
        },
        blockNum: {
          type: "integer",
          description: "Target block height for export_snapshot.",
        },
        intentHash: {
          type: "string",
          description: "Explicit caller-confirmed muabase.intent.v1 SHA-256 digest required when dryRun=false on consequential mutations.",
        },
        cloudEndpoint: {
          type: "string",
          description: "Optional Managed Cloud control-plane URL override ($MUABASE_CLOUD_API).",
        },
        dryRun: {
          type: "boolean",
          description: "If true, validate topology/invariants and return IntentPreview + HTTP request plan with zero network I/O.",
        },
      },
      required: ["action"],
    },
  },
  {
    name: "muabase_cloud_verify_anchor",
    description:
      "Verify an external L1/L2 checkpoint anchor (Bitcoin OP_RETURN MUA1, EVM calldata, or transparency log) against a veritrie.state_proof.v1 bundle offline or from a live node endpoint.",
    inputSchema: {
      type: "object",
      properties: {
        stateProof: { type: "object", description: "Optional veritrie.state_proof.v1 bundle JSON." },
        checkpointBundle: { type: "object", description: "Optional muabase.checkpoint_anchor.v1 bundle JSON." },
        targetChain: {
          type: "string",
          enum: ["bitcoin_op_return", "evm_l2_calldata", "transparency_log"],
          description: "Target external anchor format.",
        },
        expectedStateRoot: { type: "string", description: "Optional expected 32-byte stateRoot hex." },
        endpoint: { type: "string", description: "Optional node RPC endpoint to fetch /native/proof/state." },
        keyUtf8: { type: "string", description: "Optional state proof UTF-8 key when fetching from endpoint." },
        dryRun: { type: "boolean", description: "If true, verify deterministic sample anchor offline." },
      },
    },
  },
];

export const PROMPTS = [
  {
    name: "build-muabase-app",
    description:
      "Guided workflow for building a zero-middleware frontend or Wasm integration on Muabase using canonical slugs, @muabase/headless-sdk, IntentPreview, and hardcoded commercial invariants.",
    arguments: [
      {
        name: "vertical",
        description:
          "Application vertical (e.g. 'fashion-guild', 'beli-competitor', 'mizanvest', 'irfan-markets', 'humanitarian-corridor', 'waqf-masjid-treasury', 'escrow-tahkim', 'amanah-cooperative').",
        required: true,
      },
      {
        name: "locale",
        description: "Presentation terminology locale: 'institutional' or 'muamalat'.",
        required: false,
      },
    ],
  },
  {
    name: "audit-muabase-invariants",
    description:
      "Audit a codebase or PR against Muabase's canonical 15 service slugs, basis-point floors, integer currency units, governed commercial splits (saasFeeBps <= 500) & ZAKAT_TAMLIK_100 splits, badge-only verification, continuous Proof of Solvency, IntentPreview gates, and zero-PII rules.",
    arguments: [
      {
        name: "target",
        description: "File, directory, or feature description to audit.",
        required: true,
      },
    ],
  },
];
