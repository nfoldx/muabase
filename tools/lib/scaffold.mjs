import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { buildMcpEntry, REPO_ROOT } from "./agent-targets.mjs";
import { buildWaqfPublicSquareFiles } from "./waqf-public-square.mjs";

export const BLUEPRINTS_MANIFEST = JSON.parse(
  readFileSync(resolve(REPO_ROOT, "blueprints/manifest.json"), "utf8"),
);

const _baseTemplates = Object.fromEntries(
  BLUEPRINTS_MANIFEST.blueprints.map((bp) => [bp.id, bp]),
);
if (!_baseTemplates["amanah-cooperative"]) {
  _baseTemplates["amanah-cooperative"] = _baseTemplates.amanah;
}

export const SCAFFOLD_TEMPLATES = _baseTemplates;

const WORKFLOW_SNIPPETS = {
  rental: `  // 1. Register tangible RWA asset pool (>= 5100 bps floor, badge-gated)
  //    Upload pre-condition rental photos via uploadVerifiedBlob (@muabase/sdk/storage)
  await client.tokens.configureAssetPool({
    tokenId: 1042,
    legalWrapperHash: "0x" + "a".repeat(64),
    maxHolders: 99,
    requiredDomainBadge: "rwa-appraiser",
    appraiserAccount: "appraiser",
    appraiserAttestationHash: "0x" + "b".repeat(64),
    tangibleRatioBps: 10000,
    priorityWindowSec: 86400,
    custodianAccount: "custody",
    custodianFeeBps: 0,
    charitySinkAccount: "charity",
  });

  // 2. Preview deterministic muabase.intent.v1 digest before signing usufruct lease
  const leasePreview = await previewIntent({
    service: "lease",
    action: "createLease",
    custodyMode: "WADIAH_TRUST",
    reversibility: "DISPUTE_FREEZABLE",
    params: {
      duration_sec: String(4 * 86400),
      gross_payment: "1800000",
      payment_token_id: "1",
      token_id: "1042",
    },
    flows: [{ from: "alice", to: "asset-owner", amount: 1800000, compartment: "WADIAH_DEPOSIT" }],
  });

  // 3. Create 4-day usufruct lease ($180.00 = 1800000 in 4-decimal integer units)
  const preConditionHash = await fingerprintArtifact("lease-pre-condition-photo");
  const lease = await client.lease.createLease({
    lessor: "asset-owner",
    tokenId: 1042,
    durationSec: 4 * 86400,
    grossPayment: centsToQuantity(18000),
    paymentTokenId: 1,
    preConditionEvidenceHash: preConditionHash,
    protocolSaasFeeBps: 300,
    riskPoolFeeBps: 400,
    custodianAccount: "custody",
    custodianFeeBps: 0,
    charitySinkAccount: "charity",
    settleImmediately: false,
    intentHash: leasePreview.intentHash,
  });

  // 4. Preview & emit governed 93%/4%/3% commercial split intent (SaaS <= 500 bps)
  const splitPreview = await previewIntent({
    service: "payrails",
    action: "generateSplitIntent",
    custodyMode: "SELF_CUSTODY",
    reversibility: "REVERSIBLE",
    params: {
      gross_amount_cents: "18000",
      lease_id: String(lease?.leaseId ?? 1),
      rail_type: "stripe_connect",
      risk_pool_fee_bps: "400",
      saas_fee_bps: "300",
      settlement_track: "EXTERNAL_ATTESTED",
    },
    flows: [
      { from: "alice", to: "asset-owner", amount: 16740, compartment: "WADIAH_DEPOSIT" },
      { from: "alice", to: "riskpool", amount: 720, compartment: "TAKAFUL_POOL" },
      { from: "alice", to: "payrails", amount: 540, compartment: "OPERATOR_OPS" },
    ],
  });

  return client.payrails.generateSplitIntent({
    leaseId: lease?.leaseId ?? 1,
    railType: "stripe_connect",
    grossAmountCents: 18000,
    lenderAccount: "asset-owner",
    saasFeeBps: 300,
    riskPoolFeeBps: 400,
    settlementTrack: "EXTERNAL_ATTESTED",
    intentHash: splitPreview.intentHash,
  });`,
  dining: `  const venueA = await fingerprintArtifact({
    kind: "venue",
    namespace: "dining-guild",
    slug: "nyc-tatiana",
    name: "Tatiana by Kwame",
    city: "New York",
    photoSha256: "0x" + "a".repeat(64),
  });
  const venueB = await fingerprintArtifact({
    kind: "venue",
    namespace: "dining-guild",
    slug: "nyc-via-carota",
    name: "Via Carota",
    city: "New York",
    photoSha256: "0x" + "b".repeat(64),
  });
  const receiptDigest = await fingerprintArtifact("POS-RECEIPT-42");

  // 0. Low-stakes bookmarks/drafts use createEphemeralSessionKey (WebAuthn + IntentPreview on supper-club splits)
  const originCommitment = await deriveSessionOriginCommitment({
    kind: "magic-link",
    identifier: "alice@example.com",
    appSalt: process.env.MUABASE_OAUTH_SALT || "dining-guild-salt-2026",
  });
  await createEphemeralSessionKey({
    account: "alice",
    originKind: "MAGIC_LINK_BRIDGE",
    originCommitment,
    allowedServices: ["dining-notes"],
    allowedMethods: ["toggleBookmark", "saveDraftReview"],
    ttlSec: 3600,
    maxActions: 100,
  });

  // 1. Optional 2-witness SHA-256 receipt attestation for high-trust critic reviews
  await client.stagedTx.proposeEvidenceAttestation({
    namespace: "dining-guild",
    subjectDigest: receiptDigest,
    requiredDomain: "verified-diner",
    witnessQuorum: 2,
    conflictSet: ["chef-omar"],
  });

  // 2. Bind a small editorial circle for a collaborative curated guide
  await client.groups.createBoundCircle({
    account: "nyc-best-guide",
    namespace: "dining-guild",
    label: "NYC Verified Gems",
    charterText: "Independent tastemaker dining list",
    members: ["alice", "bob", "carol"],
  });

  // 3. Open Condorcet ranking round over venue fingerprints (people are never ranked)
  const { roundId } = await client.evals.createRankingRound({
    namespace: "dining-guild",
    candidateDigests: [venueA, venueB],
    requiredDomain: "verified-diner",
  });

  // 4. Submit pairwise Condorcet ballot
  return client.evals.recordPairwiseVote({
    roundId,
    winnerDigest: venueA,
    loserDigest: venueB,
    evidenceDigest: receiptDigest,
  });`,
  coop: `  // 1. Compute a reserve-smoothed distribution band and deposit into continuous yield stream
  const band = computeYieldSmoothingBand({
    grossRevenueCents: 5_000_000,
    operatingExpensesCents: 1_400_000,
    portfolioValuationCents: 30_000_000,
    reserveBalanceCents: 250_000,
    targetYieldMinBps: 800,
    targetYieldMaxBps: 1200,
  });
  const streamNftId = await client.yields.create({
    halfLifeSeconds: 7_776_000,
    tokenId: 1,
  });
  await client.yields.deposit({
    nftId: streamNftId ?? 1,
    amount: centsToQuantity(band.distributableCents),
  });

  // 2. Execute zero-fee bilateral B2B invoice netting (Muqassah)
  return client.netting.executeBilateralNetting({
    invoice1Id: 501,
    invoice2Id: 502,
  });`,
  forecasting: `  const outcomeYes = await fingerprintArtifact({
    kind: "outcome",
    namespace: "irfan-markets",
    slug: "sol-q4-yes",
    label: "Yes",
    resolutionCriteria: "Verified meter > 10 GWh",
  });
  const outcomeNo = await fingerprintArtifact({
    kind: "outcome",
    namespace: "irfan-markets",
    slug: "sol-q4-no",
    label: "No",
    resolutionCriteria: "Verified meter <= 10 GWh",
  });

  // 1. Open objective Condorcet ranking round over outcome artifact digests (badge-gated)
  const { roundId } = await client.evals.createRankingRound({
    namespace: "irfan-markets",
    candidateDigests: [outcomeYes, outcomeNo],
    requiredDomain: "forecast-verifier",
  });

  // 2. Preview deterministic IntentPreview and lock 100% principal in segregated custody
  const depositPreview = await previewIntent({
    service: "custody",
    action: "deposit",
    custodyMode: "WADIAH_TRUST",
    reversibility: "REVERSIBLE",
    params: {
      amount: "50000",
      asset_id: "1",
      compartment: "WADIAH_DEPOSIT",
      custodian: "custody",
      round_id: String(roundId ?? 1),
    },
    flows: [{ from: "alice", to: "custody", amount: 50_000, compartment: "WADIAH_DEPOSIT" }],
  });

  return client.custody.deposit({
    custodian: "custody",
    compartment: "WADIAH_DEPOSIT",
    assetId: 1,
    amount: 50_000,
    intentHash: depositPreview.intentHash,
  });`,
  humanitarian: `  // 1. Discover active non-custodial bridge corridor
  const [desk] = await client.netting.listBridgeCorridors({
    corridorJurisdiction: "TR",
    activeOnly: true,
  });

  // 2. Propose zero-PII salted SHA-256 beneficiary commitment (quorum >= 2)
  const { attestationId } = await client.stagedTx.proposeRemittanceAttestation({
    recipientCommitmentHash: "0x" + "d".repeat(64),
    corridorJurisdiction: "TR",
    nonCommercialPersonalDeclarationHash: "0x" + "e".repeat(64),
    asnafCategory: "FUQARA",
    witnessQuorum: 2,
  });

  // 3. Preview deterministic IntentPreview prior to dispatch (default sadaqahTipAmount is strictly 0)
  const preview = await previewIntent({
    service: "payrails",
    action: "createZakatRemittanceSplit",
    custodyMode: "WADIAH_TRUST",
    reversibility: "REVERSIBLE",
    params: {
      attestation_id: String(attestationId ?? 1),
      corridor_jurisdiction: "TR",
      mode: "ZAKAT_TAMLIK_100",
      protocol_fee_deduction: "0",
      recipient_commitment_hash: "0x" + "d".repeat(64),
      sadaqah_tip_amount: "0",
      settlement_track: "CUSTODIAL_ATOMIC",
      zakat_principal_amount: "100000",
    },
    flows: [{ from: "alice", to: "custody-tr", amount: 100_000, compartment: "ZAKAT_TRUST" }],
  });

  // 4. Route 100% Zakat principal intact (protocolFeeDeduction MUST be 0; explicit infraOpsVault required only if tip > 0)
  return client.payrails.createZakatRemittanceSplit({
    attestationId,
    mode: "ZAKAT_TAMLIK_100",
    railType: "evm_safe",
    corridorJurisdiction: "TR",
    recipientBridgeVault: desk?.evmSafeAddress || "0x71c9a2e4b8f013579bdf02468ace13579bdf0246",
    zakatPrincipalAmount: 100_000,
    sadaqahTipAmount: 0,
    protocolFeeDeduction: 0,
    recipientCommitmentHash: "0x" + "d".repeat(64),
    settlementTrack: "CUSTODIAL_ATOMIC",
    intentHash: preview.intentHash,
  });`,
  waqf: `  // 1. Preview deterministic IntentPreview for irreversible Waqf corpus lock
  const createPreview = await previewIntent({
    service: "waqf",
    action: "createEndowment",
    custodyMode: "WADIAH_TRUST",
    reversibility: "IRREVERSIBLE_CORPUS_LOCK",
    params: {
      corpus_principal: "25000000",
      label: "Community Masjid & Open-Source Waqf",
      quorum_threshold: "2",
      shurut_hash: "0x" + "a".repeat(64),
    },
    flows: [{ from: "alice", to: "waqf", amount: 25_000_000, compartment: "WAQF_CORPUS" }],
  });

  // 2. Create rule-locked Waqf endowment (principal_lock + 2-of-3 board quorum)
  const endowment = await client.waqf.createEndowment({
    label: "Community Masjid & Open-Source Waqf",
    corpusPrincipal: 25_000_000, // $250,000.00 in integer cents
    shurutHash: "0x" + "a".repeat(64),
    scholarAttestationHash: "0x" + "b".repeat(64),
    allowedCategories: ["bounties", "scholarship"],
    maxSingleDisbursement: 250_000,
    boardMembers: ["chair", "treas", "trustee"],
    quorumThreshold: 2,
    custodianAccount: "custody",
    intentHash: createPreview.intentHash,
  });

  // 3. Preview & lock periodic shurut tranche cap (autoReleaseOnAuditorAttest defaults to false)
  const policyPreview = await previewIntent({
    service: "waqf",
    action: "configurePeriodPolicy",
    custodyMode: "WADIAH_TRUST",
    reversibility: "TIMELOCKED_MIGRATION",
    params: {
      endowment_id: String(endowment?.endowmentId ?? 1),
      max_period_yield_bps: "500",
      period_cap_bps: "200",
      tranche_category: "bounties",
    },
    flows: [],
  });

  return client.waqf.configurePeriodPolicy({
    endowmentId: endowment?.endowmentId ?? 1,
    periodCapBps: 200,
    maxPeriodYieldBps: 500,
    trancheCategory: "bounties",
    trancheSinkAccount: "evals",
    allowAuditorCoAttest: true,
    autoReleaseOnAuditorAttest: false,
    intentHash: policyPreview.intentHash,
  });`,
  escrow: `  const templateHash = "0x" + "a".repeat(64);
  const certificateHash = "0x" + "b".repeat(64);
  const termsCommitmentHash = "0x" + "c".repeat(64);

  // 1. Register scholar-attested Istisna' milestone template
  const tpl = await client.escrow.registerTemplate({
    contractKind: "ISTISNA",
    templateHash,
    certificateHash,
    standardRef: "AAOIFI-11",
  });

  // 2. Preview deterministic IntentPreview for odd-panel Tahkim milestone escrow
  const preview = await previewIntent({
    service: "escrow",
    action: "createContract",
    custodyMode: "WADIAH_TRUST",
    reversibility: "DISPUTE_FREEZABLE",
    params: {
      contractor: "builder-co",
      custodian: "custody",
      milestone_total: "500000",
      payment_token_id: "1",
      template_id: String(tpl?.templateId ?? 1),
    },
    flows: [{ from: "alice", to: "custody", amount: 500_000, compartment: "ESCROW_ADL" }],
  });

  // 3. Instantiate milestone escrow with 3-arbitrator Tahkim panel
  return client.escrow.createContract({
    templateId: tpl?.templateId ?? 1,
    expectedTemplateHash: templateHash,
    contractor: "builder-co",
    arbitrators: ["arb1", "arb2", "arb3"],
    milestoneAmounts: [250_000, 250_000],
    termsCommitmentHash,
    paymentTokenId: 1,
    custodyMode: "WADIAH_TRUST",
    custodian: "custody",
    intentHash: preview.intentHash,
  });`,
  amanah: `  // 1. Preview deterministic IntentPreview before activating 2-of-3 Shura / Mirath custody policy
  const policyPreview = await previewIntent({
    service: "custody",
    action: "setCustodyPolicy",
    custodyMode: "SHURA_CO_CUSTODY",
    reversibility: "TIMELOCKED_MIGRATION",
    params: {
      custodian: "custody",
      guardian_circle_id: "1",
      mode: "SHURA_CO_CUSTODY",
      timelock_sec: "604800",
    },
    flows: [],
  });

  await client.custody.setCustodyPolicy({
    mode: "SHURA_CO_CUSTODY",
    custodian: "custody",
    guardianCircleId: 1,
    timelockSec: 604800,
    mirathDirectiveHash: "0x" + "f".repeat(64),
    intentHash: policyPreview.intentHash,
  });

  // 2. Preview deterministic IntentPreview before depositing into segregated WADIAH_DEPOSIT compartment
  const depositPreview = await previewIntent({
    service: "custody",
    action: "deposit",
    custodyMode: "WADIAH_TRUST",
    reversibility: "REVERSIBLE",
    params: {
      amount: "500000",
      asset_id: "1",
      compartment: "WADIAH_DEPOSIT",
      custodian: "custody",
    },
    flows: [{ from: "alice", to: "custody", amount: 500_000, compartment: "WADIAH_DEPOSIT" }],
  });

  return client.custody.deposit({
    custodian: "custody",
    compartment: "WADIAH_DEPOSIT",
    assetId: 1,
    amount: 500_000,
    intentHash: depositPreview.intentHash,
  });`,
  "saas-starter": `  // 1. OAuth / magic-link -> zero-PII ephemeral session key for low-stakes writes (zero popup fatigue)
  const originCommitment = await deriveSessionOriginCommitment({
    kind: "magic-link",
    identifier: "alice@example.com",
    appSalt: process.env.MUABASE_OAUTH_SALT || "saas-starter-dev-salt-2026",
  });
  const session = await createEphemeralSessionKey({
    account: "alice",
    originKind: "MAGIC_LINK_BRIDGE",
    originCommitment,
    allowedServices: ["notes"],
    allowedMethods: ["saveDraft", "toggleBookmark"],
    ttlSec: 3600,
    maxActions: 250,
  });

  // 2. Upload media/attachments directly to S3/R2 with SHA-256 content-addressed verification
  //    (Obtain presignedUrl via POST http://127.0.0.1:8085/edge/presign with { sha256Hex, amzDate })
  const attachment = await uploadVerifiedBlob({
    presignedUrl:
      process.env.MUABASE_PRESIGNED_PUT_URL ||
      "https://r2.example.com/muabase-blobs/blobs/<sha256>?X-Amz-Algorithm=AWS4-HMAC-SHA256",
    data: JSON.stringify({ title: "Q4 Workspace Brief", author: "alice" }),
    contentType: "application/json",
  });

  // 3. Query public tables / #[view]s via muabase.live_sql.v1 with LEFT JOIN + exact-integer COUNT/SUM/GROUP BY
  const analyticsSql =
    "SELECT w.id, COUNT(o.id) AS order_count, SUM(o.amount_cents) AS gross_cents " +
    "FROM Workspaces w LEFT JOIN Orders o ON w.id = o.workspace_id " +
    "WHERE w.owner = $1 GROUP BY w.id ORDER BY gross_cents DESC LIMIT 20";

  // 4. Register a commit-verified mua-edge webhook & track OPAQUE collaborative presence
  //    (For HTTPS webhook targets in production, route through a TLS-terminating egress proxy.)
  const edgeEndpoint = process.env.MUABASE_EDGE_URL || "http://127.0.0.1:8085";
  const webhookConfig = {
    url: edgeEndpoint + "/edge/webhooks/subscriptions",
    subscription: {
      id: "saas-orders-hook",
      keyPrefix: "tbl/payrails/orders/",
      targetUrl: "http://127.0.0.1:9000/hooks/muabase",
      signingSecret: "replace-with-32-byte-secret-key!",
      maxRetries: 5,
    },
  };
  const opaquePresence = {
    wsUrl: edgeEndpoint.replace(/^http/, "ws") + "/edge/realtime/ws?room=workspace-1&memberId=alice",
    ephemeral: true,
    verifiable: false,
    trustTier: "OPAQUE",
  };

  // 5. Step up to WebAuthn + deterministic IntentPreview (muabase.intent.v1) for consequential financial actions
  const depositPreview = await previewIntent({
    service: "custody",
    action: "deposit",
    custodyMode: "SHURA_CO_CUSTODY",
    reversibility: "REVERSIBLE",
    params: {
      amount: "25000",
      asset_id: "1",
      attachment_sha256: attachment.sha256Commitment,
      compartment: "WADIAH_DEPOSIT",
      custodian: "custody",
    },
    flows: [{ from: "alice", to: "custody", amount: 25_000, compartment: "WADIAH_DEPOSIT" }],
  });

  const depositReceipt = await client.custody.deposit({
    custodian: "custody",
    compartment: "WADIAH_DEPOSIT",
    assetId: 1,
    amount: 25_000,
    intentHash: depositPreview.intentHash,
  });

  return {
    sessionIdHash: session.registration.session_id_hash,
    attachmentCommitment: attachment.sha256Commitment,
    analyticsSql,
    webhookConfig,
    opaquePresence,
    depositReceipt,
  };`,
  blank: `  // Query live VeriTrie state directly with zero backend middleware
  return client.query("tokens", '{ token(tokenId: "1") { id nftId precision issuedSupply maxIssuedSupply } }');`,
};

export function generateScaffoldFiles({
  appName = "my-muabase-app",
  template = "rental",
  endpoint = "http://localhost:8080",
  transport = "gateway",
  locale = "institutional",
  account = "alice",
  mcpBinPath = "tools/muabase-mcp/bin/muabase-mcp.mjs",
} = {}) {
  const tpl = SCAFFOLD_TEMPLATES[template];
  if (!tpl) {
    throw new Error(
      `Unknown template '${template}'. Available templates: ${Object.keys(SCAFFOLD_TEMPLATES).join(", ")}`,
    );
  }

  const workflowSnippet = WORKFLOW_SNIPPETS[template] || WORKFLOW_SNIPPETS[tpl.id];
  const sdkHelpers = [
    "previewIntent",
    "fingerprintArtifact",
    "centsToQuantity",
    "computeYieldSmoothingBand",
  ].filter((name) => workflowSnippet.includes(`${name}(`));
  const sdkImportLine =
    sdkHelpers.length > 0
      ? `import { ${sdkHelpers.join(", ")} } from "@muabase/sdk";\n`
      : "";
  const authHelpers = [
    "deriveSessionOriginCommitment",
    "createEphemeralSessionKey",
  ].filter((name) => workflowSnippet.includes(`${name}(`));
  const authImportLine =
    authHelpers.length > 0
      ? `import { ${authHelpers.join(", ")} } from "@muabase/sdk/auth";\n`
      : "";
  const storageHelpers = [
    "uploadVerifiedBlob",
    "uploadEncryptedBlob",
    "fetchVerifiedBlob",
  ].filter((name) => workflowSnippet.includes(`${name}(`));
  const storageImportLine =
    storageHelpers.length > 0
      ? `import { ${storageHelpers.join(", ")} } from "@muabase/sdk/storage";\n`
      : "";
  const mcpEntry = buildMcpEntry({ endpoint, transport, account, locale, mcpBinPath });
  const hasPublicSquareUi = Array.isArray(tpl.features) && tpl.features.includes("sites-public-square-ui");

  const pkgJson = {
    name: appName,
    version: "0.1.0",
    private: true,
    type: "module",
    scripts: {
      start: "node --experimental-strip-types src/workflow.ts",
      db: "mua dev",
      "cloud:env": "mua cloud env",
      "cloud:preview": "mua cloud preview",
      "setup:agents": "mua setup --target all",
      "test:invariants": "node --test test/invariants.test.mjs",
      ...(hasPublicSquareUi
        ? {
            preview: "node scripts/preview.mjs",
            build: "vite build",
          }
        : {}),
    },
    dependencies: {
      "@muabase/sdk": "^1.0.0",
      ...(hasPublicSquareUi ? { react: "^19.1.0", "react-dom": "^19.1.0" } : {}),
    },
    devDependencies: {
      "@muabase/cli": "^0.1.0",
      ...(hasPublicSquareUi
        ? {
            "@types/react": "^19.1.0",
            typescript: "^5.7.3",
            vite: "^5.4.1",
          }
        : {}),
    },
  };

  const baseInvariantTest = `import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("muabase.json preserves canonical protocol invariants", () => {
  const cfg = JSON.parse(readFileSync(new URL("../muabase.json", import.meta.url), "utf8"));
  assert.ok(cfg.invariants.tangibleRatioFloorBps >= 5100);
  assert.ok(cfg.invariants.witnessQuorumMin >= 2);
  assert.equal(cfg.invariants.zakatProtocolFeeDeduction, 0);
  assert.equal(cfg.invariants.charitySinkAccount, "charity");
});

test("src/workflow.ts surfaces previewIntent before consequential actions with zero trust scores or pre-checked opt-ins", () => {
  const wf = readFileSync(new URL("../src/workflow.ts", import.meta.url), "utf8");
  assert.doesNotMatch(wf, /minTrustScore|minPrecisionScore|min_trust_score|min_precision_score/);
  assert.doesNotMatch(wf, /autoReleaseOnAuditorAttest:\\s*true/);
  if (wf.includes("previewIntent(")) {
    const previewIdx = wf.indexOf("previewIntent(");
    const dispatchCandidates = [
      "createLease(",
      "createZakatRemittanceSplit(",
      "createEndowment(",
      "createContract(",
      "setCustodyPolicy(",
      "deposit(",
    ]
      .map((m) => wf.indexOf(m))
      .filter((idx) => idx >= 0);
    assert.ok(dispatchCandidates.length > 0 && previewIdx < Math.min(...dispatchCandidates));
  }
});
`;

  const invariantTest = hasPublicSquareUi
    ? `${baseInvariantTest}
import { buildReceiptProof, verifyReceiptProof } from "../public/merkle.js";

test("Public Square static bundle enforces strict CSP (script-src 'self', zero external CDNs)", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /script-src 'self'/);
  assert.doesNotMatch(html, /<script(?![^>]*src="\\.\\/app\\.js")/i);
  assert.doesNotMatch(html, /(?:src|href)=["']https?:\\/\\//i);
  assert.doesNotMatch(html, /id="contrib-tip-usd"[^>]*value="[1-9]/);

  const deploy = JSON.parse(readFileSync(new URL("../sites-deploy.json", import.meta.url), "utf8"));
  const cspAction = deploy.find((a) => a.service === "sites" && a.method === "setCsp");
  assert.ok(cspAction, "sites-deploy.json must configure strict sites::setCsp");
  assert.match(cspAction.data.csp, /script-src 'self'/);
  assert.doesNotMatch(cspAction.data.csp, /unsafe-inline/);
});

test("Public Square offline veritrie.state_proof.v1 receipt proof verifies and rejects tampering", async () => {
  const proof = await buildReceiptProof({
    keyUtf8: "receipt/waqf/contribution/1",
    receiptPayload: { mode: "ZAKAT_TAMLIK_100", principalCents: 25_000, protocolFeeDeduction: 0 },
  });
  assert.equal((await verifyReceiptProof(proof)).valid, true);
  const tampered = structuredClone(proof);
  tampered.valueHex = tampered.valueHex.replace(/^.{2}/, "00");
  assert.equal((await verifyReceiptProof(tampered)).valid, false);
});
`
    : baseInvariantTest;

  const files = {
    "package.json": JSON.stringify(pkgJson, null, 2) + "\n",

    "muabase.json": JSON.stringify(
      {
        name: appName,
        template: tpl.id,
        category: tpl.category,
        endpoint,
        transport,
        locale,
        account,
        services: tpl.services,
        features: tpl.features,
        invariants: {
          tangibleRatioFloorBps: 5100,
          witnessQuorumMin: 2,
          charitySinkAccount: "charity",
          zakatProtocolFeeDeduction: 0,
        },
      },
      null,
      2,
    ) + "\n",

    ".mcp.json": JSON.stringify(
      {
        mcpServers: {
          muabase: mcpEntry,
        },
      },
      null,
      2,
    ) + "\n",

    "AGENTS.md": `# ${appName} — Muabase Agent Guide

This app runs directly on **Muabase** (VeriTrie Wasm-in-Database on \`psibase\`) with **zero intermediate backend servers**.

- **Template**: \`${tpl.id}\` (${tpl.title})
- **Category**: \`${tpl.category}\`
- **Canonical Wasm Services**: ${tpl.services.map((s) => `\`"${s}"\``).join(", ")}
- **MCP Server**: Pre-configured in \`.mcp.json\`. Call \`muabase_list_services\`, \`muabase_preview_intent\`, \`muabase_validate_action\`, and \`muabase_query_graphql\` before modifying protocol calls.
- **Hardcoded Invariants**:
  - Exact integer units only (no raw floats in \`{ value }\` or minor-unit cents).
  - \`tangibleRatioBps >= 5100\`, \`witnessQuorum >= 2\`, \`protocolFeeDeduction === 0\` for \`ZAKAT_TAMLIK_100\`, \`saasFeeBps <= 500\`.
  - 64-hex-char SHA-256 digests with zero beneficiary PII on-chain.
`,

    "src/client.ts": `import { createMuabaseClient } from "@muabase/sdk";

export const muabase = createMuabaseClient({
  endpoint: process.env.NEXT_PUBLIC_MUABASE_RPC_URL || "${endpoint}",
  transport: "${transport}",
  locale: "${locale}",
  account: "${account}",
});
`,

    "src/workflow.ts": `import { muabase as client } from "./client.ts";
${sdkImportLine}${authImportLine}${storageImportLine}
/**
 * ${tpl.title}
 * ${tpl.description}
 */
export async function runPrimaryWorkflow() {
${workflowSnippet}
}
`,

    "test/invariants.test.mjs": invariantTest,
    ...(hasPublicSquareUi
      ? buildWaqfPublicSquareFiles({ appName, endpoint, transport, locale, account })
      : {}),
  };

  return {
    appName,
    template: tpl,
    fileCount: Object.keys(files).length,
    files,
  };
}

export function writeScaffoldToDisk(targetDir, options = {}) {
  const result = generateScaffoldFiles(options);
  const absDir = resolve(targetDir);
  const written = [];
  for (const [relPath, content] of Object.entries(result.files)) {
    const full = resolve(absDir, relPath);
    if (!existsSync(dirname(full))) {
      mkdirSync(dirname(full), { recursive: true });
    }
    writeFileSync(full, content, "utf8");
    written.push(full);
  }
  return { ...result, directory: absDir, written };
}
