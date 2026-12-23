import "./_loader.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const {
  assertDistinctCandidateDigests,
  assertNamespace,
  assertNonEmptyEvidenceDigests,
  assertTangibleRatioBps,
  assertWitnessQuorum,
  centsToQuantity,
  computeGovernedCommercialSplitCents,
  computeSha256Hex,
  computeYieldSmoothingBand,
  createMuabaseClient,
  fingerprintArtifact,
} = await import("../dist/core.js");

test("GIVEN subdomain transport with a raw IP endpoint WHEN resolving GraphQL or action URL THEN an actionable error is thrown instead of an unresolvable host", () => {
  const client = createMuabaseClient({
    endpoint: "http://127.0.0.1:8080",
    transport: "subdomain",
  });
  assert.throws(
    () => client.resolveGraphqlUrl("payrails"),
    /muabase\.localhost:8080/,
  );
  assert.throws(
    () => client.resolveActionUrl("payrails", "generateSplitIntent"),
    /muabase\.localhost:8080/,
  );

  const localHostClient = createMuabaseClient({
    endpoint: "http://muabase.localhost:8080",
    transport: "subdomain",
  });
  assert.equal(
    localHostClient.resolveGraphqlUrl("payrails"),
    "http://payrails.muabase.localhost:8080/graphql",
  );
  assert.equal(
    localHostClient.resolveActionUrl("payrails", "generateSplitIntent"),
    "http://payrails.muabase.localhost:8080/action/generateSplitIntent",
  );
});

test("GIVEN guards and computeSha256Hex WHEN invoked THEN enforce tangible floor, witness quorum, namespace, and distinct 32-byte digests", async () => {
  assert.equal(assertTangibleRatioBps(5100), 5100);
  assert.throws(() => assertTangibleRatioBps(5099), /Bay' al-Dayn/);
  assert.equal(assertWitnessQuorum(2), 2);
  assert.throws(() => assertWitnessQuorum(1), /Bayyinah/);

  assert.equal(assertNamespace("halal-trace"), "halal-trace");
  assert.throws(() => assertNamespace(""), /namespace/i);
  assert.throws(() => assertNamespace("bad namespace!"), /namespace/i);

  const digestA = "0x" + "1".repeat(64);
  const digestB = "0x" + "2".repeat(64);
  assert.deepEqual(assertNonEmptyEvidenceDigests([digestA]), [digestA]);
  assert.throws(() => assertNonEmptyEvidenceDigests([]), /evidence/i);
  assert.throws(() => assertNonEmptyEvidenceDigests(["0x" + "0".repeat(64)]), /zero/i);

  assert.deepEqual(assertDistinctCandidateDigests([digestA, digestB]), [digestA, digestB]);
  assert.throws(() => assertDistinctCandidateDigests([digestA]), /at least 2/i);
  assert.throws(() => assertDistinctCandidateDigests([digestA, digestA]), /duplicate/i);

  const digest = await computeSha256Hex("muabase-receipt-1");
  assert.match(digest, /^0x[0-9a-f]{64}$/);
  assert.equal(await computeSha256Hex("muabase-receipt-1", false), digest.slice(2));
});

test("GIVEN 1:1 canonical service namespaces and horizontal helpers WHEN invoked THEN canonical Wasm slugs, normalized snake_case wire params, integer amounts, and cent-conserving splits are emitted", async () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal("./recipes" in (pkg.exports ?? {}), false);

  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response(JSON.stringify({ leaseId: 77, ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  try {
    const client = createMuabaseClient({ endpoint: "https://node.muabase.org", account: "alice" });
    const digestA = "0x" + "1".repeat(64);
    const digestB = "0x" + "2".repeat(64);
    const digestC = "0x" + "3".repeat(64);

    // Core client exposes strictly the 15 canonical protocol services (no upstream branding host utility)
    assert.equal("guild" in client, false);
    assert.equal("coop" in client, false);
    assert.equal("forecasting" in client, false);
    assert.equal("dining" in client, false);
    assert.equal("takaful" in client, false);
    assert.equal("branding" in client, false);
    assert.equal("custody" in client, true);
    assert.equal("groups" in client, true);
    assert.equal(typeof client.custody.deposit, "function");
    assert.equal(typeof client.custody.previewDeposit, "function");
    assert.equal(typeof client.groups.createGroup, "function");
    assert.equal(typeof client.groups.createCircle, "function");
    assert.equal("startCircleCall" in client.groups, false);
    assert.equal("updateTrustScore" in client.creds, false);
    assert.equal("updatePrecisionScore" in client.creds, false);
    assert.equal("generateInvestmentIntent" in client.payrails, false);
    assert.equal("settleCancellation" in client.lease, false);
    assert.equal(typeof client.riskpool.contribute, "function");
    assert.equal(typeof client.riskpool.disbursePayout, "function");
    assert.equal(typeof client.riskpool.disburseTriagedPayout, "function");
    assert.equal(typeof client.riskpool.distributeSurplus, "function");
    assert.equal("disburseClaim" in client.riskpool, false);
    assert.equal("rebateSurplus" in client.riskpool, false);
    assert.equal(typeof client.authDelg.setEndowmentPolicy, "function");

    // Client-side 30-key i18n replaces on-chain branding RPC
    assert.equal(client.translateTerm("amanah_custody", "muamalat"), "Wadi‘ah Yad Amanah & Bayt al-Mal");
    assert.equal(client.translateTerm("amanah_custody", "institutional"), "Full-Reserve Segregated Custody");

    await client.claims.submitTriageCase({
      namespace: "fashion-guild",
      evidenceDigests: [digestA, digestB, digestC],
      conflictSet: ["asset-owner", "renter-1"],
      capAmount: centsToQuantity(114),
      requiredApprovals: 2,
    });
    assert.equal(calls[0].url, "https://node.muabase.org/api/claims/action/submitTriageCase");
    assert.equal(calls[0].body.namespace, "fashion-guild");
    assert.equal(calls[0].body.cap_amount.value, 11400);
    assert.equal(calls[0].body.evidence_digests.length, 3);
    assert.equal(calls[0].body.required_approvals, 2);

    await client.netting.executeBilateralNetting({ invoice1Id: 30, invoice2Id: 40 });
    assert.equal(calls[1].url, "https://node.muabase.org/api/netting/action/executeBilateralNetting");
    assert.deepEqual(calls[1].body, { invoice_1_id: 30, invoice_2_id: 40 });

    await client.claims.voteTriageCase({
      caseId: 12,
      approve: true,
      approvedAmount: { value: 50000 },
    });
    assert.equal(calls[2].url, "https://node.muabase.org/api/claims/action/voteTriageCase");
    assert.deepEqual(calls[2].body, {
      case_id: 12,
      approve: true,
      approved_amount: { value: 50000 },
    });

    await client.stagedTx.proposeEvidenceAttestation({
      namespace: "halal-trace",
      subjectDigest: digestA,
      requiredDomain: "food-auditor",
      witnessQuorum: 2,
      conflictSet: ["distributor"],
    });
    assert.equal(calls[3].url, "https://node.muabase.org/api/staged-tx/action/proposeEvidenceAttestation");
    assert.equal(calls[3].body.namespace, "halal-trace");
    assert.equal(calls[3].body.witness_quorum, 2);
    assert.equal("min_trust_score" in calls[3].body, false);
    assert.equal("min_precision_score" in calls[3].body, false);

    await client.evals.createRankingRound({
      namespace: "research-grants",
      candidateDigests: [digestA, digestB],
      requiredDomain: "grant-reviewer",
    });
    assert.equal(calls[4].url, "https://node.muabase.org/api/evals/action/createRankingRound");
    assert.deepEqual(calls[4].body.candidate_digests, [digestA, digestB]);
    assert.equal("min_trust_score" in calls[4].body, false);

    await client.evals.recordPairwiseVote({
      roundId: 1,
      winnerDigest: digestA,
      loserDigest: digestB,
    });
    assert.equal(calls[5].url, "https://node.muabase.org/api/evals/action/recordPairwiseVote");
    assert.equal(calls[5].body.winner_digest, digestA);

    await client.yields.create({ halfLifeSeconds: 2_592_000, tokenId: 1 });
    assert.equal(calls[6].url, "https://node.muabase.org/api/yields/action/create");
    assert.deepEqual(calls[6].body, { half_life_seconds: 2_592_000, token_id: 1 });

    await client.yields.deposit({ nftId: 42, amount: { value: 500_000 } });
    assert.equal(calls[7].url, "https://node.muabase.org/api/yields/action/deposit");
    assert.deepEqual(calls[7].body, { nft_id: 42, amount: { value: 500_000 } });

    await client.yields.claim({ nftId: 42 });
    assert.equal(calls[8].url, "https://node.muabase.org/api/yields/action/claim");
    assert.deepEqual(calls[8].body, { nft_id: 42 });

    await client.netting.registerInvoice({
      debtor: "solar-vendor",
      tokenId: 1,
      grossAmount: { value: 250_000 },
      dueDateSec: 1_800_000_000,
      invoiceHash: digestA,
    });
    assert.equal(calls[9].url, "https://node.muabase.org/api/netting/action/registerInvoice");
    assert.equal(calls[9].body.debtor, "solar-vendor");
    assert.equal(calls[9].body.due_date, new Date(1_800_000_000 * 1000).toISOString());

    // Lease and Payrails normalize to consistent snake_case wire params when composed directly
    const splits = computeGovernedCommercialSplitCents(101, 300, 400);
    const leasePreview = client.lease.previewCreateLease({
      lessor: "chef-omar",
      tokenId: 5,
      durationSec: 14_400,
      grossPayment: centsToQuantity(101),
      paymentTokenId: 1,
      preConditionEvidenceHash: digestA,
      protocolSaasFeeBps: 300,
      riskPoolFeeBps: 400,
      custodianAccount: "custody-dining",
      custodianFeeBps: 0,
      charitySinkAccount: "charity",
      settleImmediately: true,
    });
    const leaseRes = await client.lease.createLease({
      lessor: "chef-omar",
      tokenId: 5,
      durationSec: 14_400,
      grossPayment: centsToQuantity(101),
      paymentTokenId: 1,
      preConditionEvidenceHash: digestA,
      protocolSaasFeeBps: 300,
      riskPoolFeeBps: 400,
      custodianAccount: "custody-dining",
      custodianFeeBps: 0,
      charitySinkAccount: "charity",
      settleImmediately: true,
      intentHash: leasePreview.intentHash,
    });
    const splitPreview = client.payrails.previewSplitIntent({
      leaseId: leaseRes.leaseId ?? 77,
      railType: "stripe_connect",
      grossAmountCents: 101,
      lenderAccount: "chef-omar",
      saasFeeBps: 300,
      riskPoolFeeBps: 400,
      settlementTrack: "EXTERNAL_ATTESTED",
    });
    await client.payrails.generateSplitIntent({
      leaseId: leaseRes.leaseId ?? 77,
      railType: "stripe_connect",
      grossAmountCents: 101,
      lenderAccount: "chef-omar",
      saasFeeBps: 300,
      riskPoolFeeBps: 400,
      settlementTrack: "EXTERNAL_ATTESTED",
      intentHash: splitPreview.intentHash,
    });
    assert.equal(
      splits.ownerAmountCents +
        splits.riskPoolReserveCents +
        splits.platformFeeCents,
      101,
    );
    assert.equal(calls.at(-2).url, "https://node.muabase.org/api/lease/action/createLease");
    assert.equal(calls.at(-2).body.token_id, 5);
    assert.equal(calls.at(-2).body.gross_payment.value, 10100);
    assert.equal(calls.at(-2).body.protocol_saas_fee_bps, 300);
    assert.equal(calls.at(-2).body.custodian_account, "custody-dining");
    assert.equal(calls.at(-2).body.settle_immediately, true);
    assert.match(calls.at(-2).body.intent_hash, /^0x[0-9a-f]{64}$/);
    assert.equal(calls.at(-1).url, "https://node.muabase.org/api/payrails/action/generateSplitIntent");
    assert.equal(calls.at(-1).body.gross_amount_cents, 101);
    assert.equal(calls.at(-1).body.lender_account, "chef-omar");
    assert.equal(calls.at(-1).body.saas_fee_bps, 300);
    assert.equal(calls.at(-1).body.settlement_track, "EXTERNAL_ATTESTED");
    assert.match(calls.at(-1).body.intent_hash, /^0x[0-9a-f]{64}$/);

    await client.authDelg.setEndowmentPolicy({
      account: "waqf-corpus",
      yield_account: "waqf-yield",
      approved_investments: ["sukuk-1"],
      intent_hash: digestA,
    });
    assert.equal(calls.at(-1).url, "https://node.muabase.org/api/auth-delg/action/setEndowmentPolicy");
    assert.deepEqual(calls.at(-1).body, {
      account: "waqf-corpus",
      yield_account: "waqf-yield",
      approved_investments: ["sukuk-1"],
      intent_hash: digestA,
    });

    await client.waqf.configurePeriodPolicy({
      endowmentId: 1,
      periodCapBps: 200,
      maxPeriodYieldBps: 500,
      trancheCategory: "grants",
      trancheSinkAccount: "charity",
      auditorBadgeDomain: "cpa-auditor",
      allowAuditorCoAttest: true,
      autoReleaseOnAuditorAttest: false,
      intentHash: digestA,
    });
    assert.equal(calls.at(-1).url, "https://node.muabase.org/api/waqf/action/configurePeriodPolicy");
    assert.equal(calls.at(-1).body.period_cap_bps, 200);
    assert.equal(calls.at(-1).body.tranche_sink_account, "charity");
    assert.equal(calls.at(-1).body.intent_hash, digestA);

    await client.waqf.proposeYieldAttestation({
      endowmentId: 1,
      periodId: "2026-Q4",
      statementHash: digestA,
      grossYield: 300_000,
      custodyExpenses: 20_000,
      netYield: 280_000,
      autoReleaseTranche: true,
    });
    assert.equal(calls.at(-1).url, "https://node.muabase.org/api/waqf/action/proposeYieldAttestation");
    assert.equal(calls.at(-1).body.net_yield, 280_000);
    assert.equal(calls.at(-1).body.auto_release_tranche, true);

    await client.waqf.attestYieldAsAuditor(1, "cpa-auditor");
    assert.equal(calls.at(-1).url, "https://node.muabase.org/api/waqf/action/attestYieldAsAuditor");
    assert.equal(calls.at(-1).body.domain_badge, "cpa-auditor");

    await client.waqf.releasePeriodTranche({
      endowmentId: 1,
      periodId: "2026-Q4",
      amount: 100_000,
      evidenceHash: digestA,
    });
    assert.equal(calls.at(-1).url, "https://node.muabase.org/api/waqf/action/releasePeriodTranche");
    assert.equal(calls.at(-1).body.amount, 100_000);

    await assert.rejects(
      () =>
        client.waqf.proposeYieldAttestation({
          endowmentId: 1,
          periodId: "2026-Q4",
          statementHash: digestA,
          grossYield: 300_000,
          custodyExpenses: 10_000,
          netYield: 280_000,
          autoReleaseTranche: true,
        }),
      /Yield Conservation Violation/,
    );

    await client.payrails.createBountyPayoutSplit({
      attestationId: 1,
      namespace: "waqf",
      bountyId: 7,
      railType: "evm_safe",
      recipientVault: "0x71c9a2e4b8f013579bdf02468ace13579bdf0246",
      payoutAmountCents: 250_000,
      deliverableDigest: digestA,
      settlementTrack: "EXTERNAL_ATTESTED",
      intentHash: digestB,
    });
    assert.equal(calls.at(-1).url, "https://node.muabase.org/api/payrails/action/createBountyPayoutSplit");
    assert.equal(calls.at(-1).body.payout_amount_cents, 250_000);
    assert.equal(calls.at(-1).body.settlement_track, "EXTERNAL_ATTESTED");
    assert.equal(calls.at(-1).body.intent_hash, digestB);

    await client.riskpool.contribute({ poolId: 1, amount: { value: 10000 }, from: "alice" });
    assert.equal(calls.at(-1).url, "https://node.muabase.org/api/riskpool/action/contribute");
    assert.deepEqual(calls.at(-1).body, { pool_id: 1, amount: { value: 10000 }, from: "alice" });

    await client.riskpool.disbursePayout({
      claimId: 9,
      poolId: 1,
      recipient: "bob",
      amount: { value: 5000 },
      evidenceHash: digestA,
      triageCaseId: 5,
    });
    assert.equal(calls.at(-1).url, "https://node.muabase.org/api/riskpool/action/disbursePayout");
    assert.deepEqual(calls.at(-1).body, {
      claim_id: 9,
      pool_id: 1,
      recipient: "bob",
      amount: { value: 5000 },
      evidence_hash: digestA,
      triage_case_id: 5,
    });

    await client.riskpool.distributeSurplus({ poolId: 1, epochId: 3 });
    assert.equal(calls.at(-1).url, "https://node.muabase.org/api/riskpool/action/distributeSurplus");
    assert.deepEqual(calls.at(-1).body, { pool_id: 1, epoch_id: 3 });

    await client.groups.createGroup({
      label: "Tokyo Omakase Club",
      requiredDomain: "sommelier_l3",
      charterHash: digestA,
    });
    assert.equal(calls.at(-1).url, "https://node.muabase.org/api/groups/action/createGroup");
    assert.deepEqual(calls.at(-1).body, {
      account: null,
      parent_group_id: null,
      label: "Tokyo Omakase Club",
      charter_hash: digestA,
      required_domain: "sommelier_l3",
      ends_at: null,
    });

    await client.groups.createCircle({
      namespace: "dining-guild",
      label: "Tasting Roundtable #1",
      mandateHash: digestB,
    });
    assert.equal(calls.at(-1).url, "https://node.muabase.org/api/groups/action/createCircle");
    assert.equal(calls.at(-1).body.min_size, 3);
    assert.equal(calls.at(-1).body.max_size, 7);
    assert.equal(calls.at(-1).body.lifecycle, 0);
    assert.equal("min_trust_score" in calls.at(-1).body, false);

    await assert.rejects(
      () =>
        client.groups.createCircle({
          namespace: "dining-guild",
          label: "Invalid Circle",
          mandateHash: digestB,
          minSize: 8,
          maxSize: 4,
        }),
      /Circle bounds Violation/,
    );

    // Service namespaces enforce domain invariants centrally on core inputs
    await assert.rejects(
      () =>
        client.tokens.configureAssetPool({
          tokenId: 1042,
          legalWrapperHash: digestA,
          maxHolders: 100,
          requiredDomainBadge: "accredited-member",
          appraiserAccount: "appraiser-1",
          appraiserAttestationHash: digestB,
          tangibleRatioBps: 5000,
          priorityWindowSec: 86_400,
          custodianAccount: "custody-nyc",
          custodianFeeBps: 50,
          charitySinkAccount: "charity",
        }),
      /Bay' al-Dayn/,
    );
    await assert.rejects(
      () =>
        client.stagedTx.proposeEvidenceAttestation({
          namespace: "irfan-markets",
          subjectDigest: "plaintext-not-sha256",
          requiredDomain: "oracle-reviewer",
          witnessQuorum: 2,
        }),
      /64-hex-char|SHA-256|hex/i,
    );
    await assert.rejects(
      () =>
        client.evals.recordPairwiseVote({
          roundId: 1,
          winnerDigest: digestA,
          loserDigest: digestA,
        }),
      /distinct/i,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GIVEN buildSingleEntryReceiptProof WHEN verified by SDK and tools/verify-merkle-proof.mjs THEN both pass and reject tampering", async () => {
  const { buildSingleEntryReceiptProof, verifySingleEntryReceiptProof } = await import("../dist/merkle.js");
  const { verifyAnchoredProof } = await import("../../../tools/verify-merkle-proof.mjs");

  const bundle = await buildSingleEntryReceiptProof({
    keyUtf8: "receipt/waqf/donation/42",
    receiptPayload: { mode: "ZAKAT_TAMLIK_100", principalCents: 100_000, protocolFeeDeduction: 0 },
  });

  assert.equal(bundle.version, "veritrie.state_proof.v1");
  assert.equal(bundle.valueTag, 0);

  const sdkCheck = await verifySingleEntryReceiptProof(bundle);
  assert.equal(sdkCheck.valid, true);

  const cliCheck = verifyAnchoredProof(bundle);
  assert.equal(cliCheck.valid, true);

  const tampered = structuredClone(bundle);
  tampered.valueHex = tampered.valueHex.replace(/^.{2}/, "ff");
  assert.equal((await verifySingleEntryReceiptProof(tampered)).valid, false);
  assert.equal(verifyAnchoredProof(tampered).valid, false);

  const redacted = await buildSingleEntryReceiptProof({
    keyUtf8: "waqf/disbursement/redacted/1",
    receiptPayload: { amount: 250000, corridor: "ZAKAT_TAMLIK_100" },
    blockNum: 9,
    producer: "aliph",
    redactValue: true,
  });
  assert.equal(redacted.valueRedacted, true);
  assert.equal(redacted.valueHex, "");
  assert.match(redacted.entryHash ?? "", /^[0-9a-f]{64}$/);
  assert.equal((await verifySingleEntryReceiptProof(redacted)).valid, true);
  assert.equal(verifyAnchoredProof(redacted).valid, true);

  const leakedVal = structuredClone(redacted);
  leakedVal.valueHex = "aa";
  assert.equal((await verifySingleEntryReceiptProof(leakedVal)).valid, false);
  assert.equal(verifyAnchoredProof(leakedVal).valid, false);

  const wrongHash = structuredClone(redacted);
  wrongHash.entryHash = wrongHash.entryHash.replace(/^.{2}/, "ff");
  assert.equal((await verifySingleEntryReceiptProof(wrongHash)).valid, false);
  assert.equal(verifyAnchoredProof(wrongHash).valid, false);
});

test("GIVEN creds.enableGaslessActions and horizontal dining/circle/lease composition WHEN invoked THEN internal quotas, 4-decimal scaling, and Circle bindings work cleanly", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  let nextId = 10;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    calls.push({ url: String(url), body });
    return new Response(JSON.stringify(++nextId));
  };

  try {
    const client = createMuabaseClient({ endpoint: "https://node.muabase.org", account: "alice" });

    await client.creds.enableGaslessActions({
      allowedActions: ["evals::recordPairwiseVote"],
      requiredDomainBadge: "verified-diner",
      allowVoucherOnboarding: true,
      dailyActionsPerUser: 40,
      maxDailySponsoredUsers: 200,
      totalSponsoredDays: 15,
    });
    assert.equal(calls[0].url, "https://node.muabase.org/api/creds/action/configureSponsorPolicy");
    assert.equal(calls[0].body.max_tx_per_epoch, 40);
    assert.equal(calls[0].body.max_cpu_ns_per_epoch, 10_000_000);
    assert.equal(calls[0].body.epoch_budget_cpu_ns, 2_000_000_000);
    assert.equal(calls[0].body.total_budget_cpu_ns, 30_000_000_000);

    const venueA = await fingerprintArtifact({
      kind: "venue",
      namespace: "dining-guild",
      slug: "nyc-l-artusi",
      name: "L'Artusi",
      city: "New York",
      photoSha256: "0x" + "1".repeat(64),
    });
    const venueB = await fingerprintArtifact({
      kind: "venue",
      namespace: "dining-guild",
      slug: "nyc-via-carota",
      name: "Via Carota",
      city: "New York",
    });
    assert.match(venueA, /^0x[0-9a-f]{64}$/);
    assert.notEqual(venueA, venueB);

    await client.evals.createRankingRound({
      namespace: "dining-guild",
      candidateDigests: [venueA, venueB],
      requiredDomain: "verified-diner",
    });
    assert.equal(calls[1].url, "https://node.muabase.org/api/evals/action/createRankingRound");
    assert.deepEqual(calls[1].body.candidate_digests, [venueA, venueB]);
    assert.equal(calls[1].body.required_domain, "verified-diner");

    await client.evals.recordPairwiseVote({
      roundId: 7,
      winnerDigest: venueA,
      loserDigest: venueB,
      evidenceDigest: "0x" + "2".repeat(64),
    });
    assert.equal(calls[2].url, "https://node.muabase.org/api/evals/action/recordPairwiseVote");
    assert.equal(calls[2].body.winner_digest, venueA);
    assert.equal(calls[2].body.loser_digest, venueB);

    await client.evals.finalizeRankingRound(7);
    assert.equal(calls[3].url, "https://node.muabase.org/api/evals/action/finalizeRankingRound");

    const visitDigest = await fingerprintArtifact(new TextEncoder().encode("POS-RECEIPT-42"));
    await client.stagedTx.proposeEvidenceAttestation({
      namespace: "dining-guild",
      subjectDigest: visitDigest,
      requiredDomain: "verified-diner",
      witnessQuorum: 2,
      conflictSet: ["venue-42"],
    });
    assert.equal(calls[4].url, "https://node.muabase.org/api/staged-tx/action/proposeEvidenceAttestation");
    assert.deepEqual(calls[4].body.conflict_set, ["venue-42"]);
    assert.match(calls[4].body.subject_digest, /^0x[0-9a-f]{64}$/);

    const guide = await client.groups.createBoundCircle({
      account: "nyc-best-guide",
      namespace: "dining-guild",
      label: "NYC Hidden Gems",
      charterText: "Independent tastemaker dining list",
      members: ["alice", "bob", "carol"],
    });
    assert.equal(calls[5].url, "https://node.muabase.org/api/groups/action/createGroup");
    assert.equal(calls[6].url, "https://node.muabase.org/api/groups/action/createCircle");
    assert.equal(calls[7].url, "https://node.muabase.org/api/groups/action/bindAuthPolicy");
    assert.equal(calls[7].body.intent_hash, guide.policyPreview.intentHash);

    const totalBookingCents = 2 * 6000;
    const bookingSplit = computeGovernedCommercialSplitCents(totalBookingCents, 300, 400);
    const leasePreview = client.lease.previewCreateLease({
      lessor: "chef-omar",
      tokenId: 5,
      durationSec: 14_400,
      grossPayment: centsToQuantity(totalBookingCents),
      paymentTokenId: 1,
      preConditionEvidenceHash: venueA,
      protocolSaasFeeBps: 300,
      riskPoolFeeBps: 400,
      custodianAccount: "dining-custody",
      custodianFeeBps: 0,
      charitySinkAccount: "charity",
      settleImmediately: false,
    });
    const splitPreview = client.payrails.previewSplitIntent({
      leaseId: 1,
      railType: "stripe_connect",
      grossAmountCents: totalBookingCents,
      lenderAccount: "chef-omar",
      saasFeeBps: 300,
      riskPoolFeeBps: 400,
      settlementTrack: "EXTERNAL_ATTESTED",
    });
    assert.equal(bookingSplit.ownerAmountCents, 11160);
    assert.ok(leasePreview.intentHash);
    assert.ok(splitPreview.intentHash);

    await client.lease.processLateReturn({
      leaseId: 88,
      actualCost: centsToQuantity(3500),
      lateDeterrentPenalty: centsToQuantity(1500),
      postConditionEvidenceHash: venueB,
      lesseeCoSigned: true,
    });
    assert.equal(calls[8].url, "https://node.muabase.org/api/lease/action/processLateReturn");
    assert.deepEqual(calls[8].body.actual_cost, { value: 350_000 });
    assert.deepEqual(calls[8].body.late_deterrent_penalty, { value: 150_000 });
    assert.equal(calls[8].body.lessee_co_signed, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GIVEN direct rental, treasury band, and prediction compositions WHEN executed THEN live Wasm ABIs, IntentPreviews, and exact integer scales are used", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    calls.push({ url: String(url), body });
    return new Response(JSON.stringify({ leaseId: 55, ok: true }), { status: 200 });
  };

  try {
    const client = createMuabaseClient({ endpoint: "https://node.muabase.org", account: "alice" });
    const digestA = "0x" + "a".repeat(64);
    const digestB = "0x" + "b".repeat(64);

    // Tokens live Wasm calls
    await client.tokens.getAssetPool(1042);
    assert.equal(calls.at(-1).url, "https://node.muabase.org/api/tokens/action/getAssetPool");
    assert.deepEqual(calls.at(-1).body, { token_id: 1042 });
    await client.tokens.credit({ tokenId: 1042, receiver: "bob", amount: { value: 10_000 }, memo: "share" });
    assert.equal(calls.at(-1).url, "https://node.muabase.org/api/tokens/action/credit");
    assert.deepEqual(calls.at(-1).body, {
      token_id: 1042,
      debitor: "bob",
      amount: { value: 10_000 },
      memo: "share",
    });

    // Direct rental checkout preview, clean return with artifact digest, and late/damaged return
    const grossRentalCents = 3 * 6000;
    const rentalSplits = computeGovernedCommercialSplitCents(grossRentalCents, 300, 400);
    const leasePreview = client.lease.previewCreateLease({
      lessor: "asset-owner",
      tokenId: 1042,
      durationSec: 3 * 86_400,
      grossPayment: centsToQuantity(grossRentalCents),
      paymentTokenId: 1,
      preConditionEvidenceHash: digestA,
      protocolSaasFeeBps: 300,
      riskPoolFeeBps: 400,
      custodianAccount: "rental-custody",
      custodianFeeBps: 0,
      charitySinkAccount: "charity",
      settleImmediately: false,
    });
    const splitPreview = client.payrails.previewSplitIntent({
      leaseId: 1,
      railType: "stripe_connect",
      grossAmountCents: grossRentalCents,
      lenderAccount: "asset-owner",
      saasFeeBps: 300,
      riskPoolFeeBps: 400,
      settlementTrack: "EXTERNAL_ATTESTED",
    });
    assert.equal(rentalSplits.ownerAmountCents, 16_740);
    assert.ok(leasePreview.intentHash);
    assert.ok(splitPreview.intentHash);

    const postDigest = await fingerprintArtifact("clean-return-photo");
    await client.lease.confirmCleanReturn({
      leaseId: 55,
      postConditionEvidenceHash: postDigest,
    });
    assert.equal(calls.at(-1).url, "https://node.muabase.org/api/lease/action/confirmCleanReturn");
    assert.equal(calls.at(-1).body.lease_id, 55);
    assert.match(calls.at(-1).body.post_condition_evidence_hash, /^0x[0-9a-f]{64}$/);

    await client.lease.processLateReturn({
      leaseId: 55,
      actualCost: centsToQuantity(2500),
      lateDeterrentPenalty: centsToQuantity(1000),
      postConditionEvidenceHash: digestB,
      lesseeCoSigned: true,
    });
    assert.equal(calls.at(-1).url, "https://node.muabase.org/api/lease/action/processLateReturn");
    assert.deepEqual(calls.at(-1).body.actual_cost, { value: 250_000 });
    assert.deepEqual(calls.at(-1).body.late_deterrent_penalty, { value: 100_000 });

    // Cooperative yield smoothing band deposits into live yields stream
    const distHigh = computeYieldSmoothingBand({
      grossRevenueCents: 2_000_000,
      operatingExpensesCents: 400_000,
      portfolioValuationCents: 10_000_000,
      reserveBalanceCents: 100_000,
      targetYieldMinBps: 800,
      targetYieldMaxBps: 1200,
    });
    assert.equal(distHigh.netYieldBps, 1600);
    assert.equal(distHigh.effectivePayoutBps, 1200);
    assert.equal(distHigh.reserveSurplusAddedCents, 400_000);
    assert.equal(distHigh.distributableCents, 1_200_000);
    await client.yields.deposit({ nftId: 9, amount: centsToQuantity(distHigh.distributableCents) });
    assert.equal(calls.at(-1).url, "https://node.muabase.org/api/yields/action/deposit");
    assert.deepEqual(calls.at(-1).body, { nft_id: 9, amount: { value: 120_000_000 } });

    const distEmptyReserve = computeYieldSmoothingBand({
      grossRevenueCents: 600_000,
      operatingExpensesCents: 100_000,
      portfolioValuationCents: 10_000_000,
      reserveBalanceCents: 0,
      targetYieldMinBps: 800,
      targetYieldMaxBps: 1200,
    });
    assert.equal(distEmptyReserve.netYieldBps, 500);
    assert.equal(distEmptyReserve.reserveDrawCents, 0);
    assert.equal(distEmptyReserve.effectivePayoutBps, 500);

    // Prediction/research outcome fingerprinting + custody + yields + bounty payout preview & dispatch
    const outA = await fingerprintArtifact({
      kind: "outcome",
      namespace: "irfan-markets",
      marketSlug: "sol-q4",
      label: "Yes",
      resolutionCriteria: "Verified meter > 10 GWh",
    });
    const outB = await fingerprintArtifact({
      kind: "outcome",
      namespace: "irfan-markets",
      marketSlug: "sol-q4",
      label: "No",
      resolutionCriteria: "Verified meter <= 10 GWh",
    });
    assert.notEqual(outA, outB);

    const depositPreview = client.custody.previewDeposit({
      custodian: "forecast-custody",
      compartment: "WADIAH_DEPOSIT",
      assetId: 1,
      amount: 50_000,
    });
    await client.custody.deposit({
      custodian: "forecast-custody",
      compartment: "WADIAH_DEPOSIT",
      assetId: 1,
      amount: 50_000,
      intentHash: depositPreview.intentHash,
    });
    await client.yields.deposit({
      nftId: 9,
      amount: centsToQuantity(1_500),
    });
    assert.equal(calls.at(-2).url, "https://node.muabase.org/api/custody/action/deposit");
    assert.equal(calls.at(-2).body.compartment, "WADIAH_DEPOSIT");
    assert.equal(calls.at(-2).body.amount, 50_000);
    assert.equal(calls.at(-1).url, "https://node.muabase.org/api/yields/action/deposit");
    assert.deepEqual(calls.at(-1).body, { nft_id: 9, amount: { value: 150_000 } });

    const bountyPreview = client.payrails.previewBountyPayoutSplit({
      attestationId: 1,
      namespace: "irfan-markets",
      bountyId: 2,
      railType: "evm_safe",
      recipientVault: "0x90F8bf6A479f320ead074411a4B0e7944Ea8c9C1",
      payoutAmountCents: 25_000,
      deliverableDigest: digestA,
      settlementTrack: "EXTERNAL_ATTESTED",
    });
    await client.payrails.createBountyPayoutSplit({
      attestationId: 1,
      namespace: "irfan-markets",
      bountyId: 2,
      railType: "evm_safe",
      recipientVault: "0x90F8bf6A479f320ead074411a4B0e7944Ea8c9C1",
      payoutAmountCents: 25_000,
      deliverableDigest: digestA,
      settlementTrack: "EXTERNAL_ATTESTED",
      intentHash: bountyPreview.intentHash,
    });
    assert.equal(calls.at(-1).url, "https://node.muabase.org/api/payrails/action/createBountyPayoutSplit");
    assert.equal(calls.at(-1).body.payout_amount_cents, 25_000);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GIVEN horizontal SDK helpers WHEN invoked THEN canonical artifact fingerprinting, quantity scaling, yield bands, bounty preview, camelCase auth-delg, and createBoundCircle work cleanly", async () => {
  const {
    centsToQuantity,
    computeYieldSmoothingBand,
    fingerprintArtifact,
  } = await import("../dist/core.js");

  // 1. Deterministic object fingerprinting regardless of key order + rejects empty
  const h1 = await fingerprintArtifact({ b: 2, nested: { z: true, a: [1, 2] }, a: "x" });
  const h2 = await fingerprintArtifact({ a: "x", nested: { a: [1, 2], z: true }, b: 2 });
  assert.equal(h1, h2);
  assert.match(h1, /^0x[0-9a-f]{64}$/);
  assert.equal(
    await fingerprintArtifact(new TextEncoder().encode("raw-bytes")),
    await fingerprintArtifact("raw-bytes"),
  );
  await assert.rejects(() => fingerprintArtifact(""), /non-empty/i);
  await assert.rejects(() => fingerprintArtifact({}), /defined property/i);

  // 2. Integer quantity scaling
  assert.deepEqual(centsToQuantity(12_000), { value: 1_200_000 });
  assert.deepEqual(centsToQuantity(250, 2), { value: 250 });
  assert.throws(() => centsToQuantity(-1), /non-negative integer/i);
  assert.throws(() => centsToQuantity(12.5), /non-negative integer/i);

  // 3. Yield smoothing band calculator
  const surplus = computeYieldSmoothingBand({
    grossRevenueCents: 2_000_000,
    operatingExpensesCents: 400_000,
    portfolioValuationCents: 10_000_000,
    targetYieldMinBps: 800,
    targetYieldMaxBps: 1200,
    reserveBalanceCents: 100_000,
  });
  assert.equal(surplus.netYieldBps, 1600);
  assert.equal(surplus.effectivePayoutBps, 1200);
  assert.equal(surplus.distributableCents, 1_200_000);
  assert.equal(surplus.reserveTotalBalanceCents, 500_000);

  const draw = computeYieldSmoothingBand({
    grossRevenueCents: 600_000,
    operatingExpensesCents: 100_000,
    portfolioValuationCents: 10_000_000,
    targetYieldMinBps: 800,
    targetYieldMaxBps: 1200,
    reserveBalanceCents: 500_000,
  });
  assert.equal(draw.netYieldBps, 500);
  assert.equal(draw.reserveDrawCents, 300_000);
  assert.equal(draw.effectivePayoutBps, 800);
  assert.equal(draw.reserveTotalBalanceCents, 200_000);

  // 4. previewBountyPayoutSplit + camelCase authDelg + groups.createBoundCircle
  const calls = [];
  const originalFetch = globalThis.fetch;
  let seq = 20;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    calls.push({ url: String(url), body });
    return new Response(JSON.stringify(++seq), { status: 200 });
  };
  try {
    const client = createMuabaseClient({ endpoint: "https://node.muabase.org", account: "alice" });
    const digestA = "0x" + "a".repeat(64);
    const bountyPreview = client.payrails.previewBountyPayoutSplit({
      attestationId: 1,
      namespace: "research",
      bountyId: 9,
      railType: "evm_safe",
      recipientVault: "bob",
      payoutAmountCents: 15_000,
      deliverableDigest: digestA,
      settlementTrack: "EXTERNAL_ATTESTED",
    });
    assert.match(bountyPreview.intentHash, /^0x[0-9a-f]{64}$/);
    assert.equal(bountyPreview.flows[0].to, "bob");

    const policyPreview = client.authDelg.previewSetEndowmentPolicy({
      account: "pool-1",
      yieldAccount: "pool-yield",
      approvedInvestments: ["spv-1"],
    });
    await client.authDelg.setEndowmentPolicy({
      account: "pool-1",
      yieldAccount: "pool-yield",
      approvedInvestments: ["spv-1"],
      intentHash: policyPreview.intentHash,
    });
    assert.equal(calls.at(-1).url, "https://node.muabase.org/api/auth-delg/action/setEndowmentPolicy");
    assert.equal(calls.at(-1).body.yield_account, "pool-yield");
    assert.equal(calls.at(-1).body.intent_hash, policyPreview.intentHash);

    const bound = await client.groups.createBoundCircle({
      account: "club-1",
      namespace: "clubs",
      label: "Book Club",
      charterText: "Shared curation rules",
      members: ["alice", "bob", "carol"],
      serviceName: "evals",
      methodName: "finalizeRankingRound",
    });
    assert.equal(bound.groupId, 22);
    assert.equal(bound.circleId, 23);
    assert.equal(calls.at(-3).url, "https://node.muabase.org/api/groups/action/createGroup");
    assert.equal(calls.at(-2).url, "https://node.muabase.org/api/groups/action/createCircle");
    assert.equal(calls.at(-1).url, "https://node.muabase.org/api/groups/action/bindAuthPolicy");
    assert.equal(calls.at(-1).body.intent_hash, bound.policyPreview.intentHash);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
