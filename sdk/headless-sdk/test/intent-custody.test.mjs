import "./_loader.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const {
  INTENT_SPEC_VERSION,
  canonicalIntentPayload,
  computeIntentHash,
  computeIntentHashAsync,
  previewIntent,
  previewIntentAsync,
  verifyIntentAck,
} = await import("../dist/intent.js");

const {
  CANONICAL_TERMINOLOGY,
  getTerminologyDictionary,
  translateTerm,
} = await import("../dist/i18n.js");

const {
  MAX_GOVERNED_SAAS_FEE_BPS,
  MUABASE_SERVICES,
  assertNoSilentDefaults,
  centsToQuantity,
  computeGovernedCommercialSplitCents,
  computeYieldSmoothingBand,
  computeZakatTamlikSplit,
  createMuabaseClient,
  evaluateSolvencyStatus,
} = await import("../dist/core.js");

const GOLDEN_VECTORS = JSON.parse(
  readFileSync(new URL("../../../spec/golden-vectors.json", import.meta.url), "utf8"),
);
const HASH_11 = "0x" + "11".repeat(32);
const HASH_22 = "0x" + "22".repeat(32);
const HASH_33 = "0x" + "33".repeat(32);

test("IntentPreview matches spec/golden-vectors.json & rust/muabase_core/src/intent.rs byte-for-byte (sync + async + Payrails preview)", async () => {
  const {
    input: vectorInput,
    expectedPreimage,
    expectedHashHex,
  } = GOLDEN_VECTORS.intentV1;
  const input = {
    ...vectorInput,
    systemGuarantees: ["100% Tamlik delivery; 0 protocol fee"],
    userChoices: ["Donor selected CUSTODIAL_ATOMIC in TR corridor"],
  };

  assert.equal(canonicalIntentPayload(input), expectedPreimage);
  assert.equal(computeIntentHash(input), `0x${expectedHashHex}`);
  assert.equal(await computeIntentHashAsync(input), `0x${expectedHashHex}`);

  const previewSync = previewIntent(input);
  const previewAsync = await previewIntentAsync(input);
  assert.equal(previewSync.version, INTENT_SPEC_VERSION);
  assert.equal(previewSync.intentHash, `0x${expectedHashHex}`);
  assert.equal(previewAsync.intentHash, `0x${expectedHashHex}`);
  verifyIntentAck(previewSync.intentHash, previewSync.intentHash);
  verifyIntentAck(previewSync.intentHash, expectedHashHex);
  assert.throws(() => verifyIntentAck(previewSync.intentHash, HASH_22), /Intent Acknowledgment Mismatch/);
  assert.throws(() => verifyIntentAck(previewSync.intentHash, "0x" + "0".repeat(64)), /PII Guard Violation/);

  const client = createMuabaseClient({
    endpoint: "https://node.muabase.org",
    account: "donor",
  });
  const payrailsPreview = client.payrails.previewZakatRemittanceSplit({
    attestationId: 1,
    mode: "ZAKAT_TAMLIK_100",
    railType: "evm_safe",
    corridorJurisdiction: "TR",
    recipientBridgeVault: "custody-tr",
    zakatPrincipalAmount: 100_000,
    sadaqahTipAmount: 0,
    protocolFeeDeduction: 0,
    recipientCommitmentHash: HASH_11,
    settlementTrack: "CUSTODIAL_ATOMIC",
  });
  assert.equal(payrailsPreview.intentHash, `0x${expectedHashHex}`);

  // Delimiter rejection parity with muabase_core::intent
  assert.throws(
    () =>
      canonicalIntentPayload({
        ...input,
        flows: [{ from: "a->b", to: "c", amount: 1, compartment: "ZAKAT_TRUST" }],
      }),
    /delimiter/,
  );
  assert.throws(
    () =>
      canonicalIntentPayload({
        ...input,
        flows: [{ from: "a", to: "b:c", amount: 1, compartment: "ZAKAT_TRUST" }],
      }),
    /delimiter/,
  );
  assert.throws(
    () =>
      canonicalIntentPayload({
        ...input,
        flows: [{ from: "a", to: "b", amount: 1, compartment: "X;Y" }],
      }),
    /delimiter/,
  );
});

test("Client-side 30-key i18n dictionary omits retired numeric scores and includes all 6 new custody/intent keys", () => {
  const dict = getTerminologyDictionary();
  assert.equal(dict.length, 30);
  assert.equal(CANONICAL_TERMINOLOGY.length, 30);

  const keys = new Set(dict.map((e) => e.key));
  assert.equal(keys.has("trust_score"), false);
  assert.equal(keys.has("precision_score"), false);

  for (const requiredKey of [
    "amanah_custody",
    "shura_cocustody",
    "solvency_proof",
    "tathir_purification",
    "mirath_recovery",
    "intent_preview",
  ]) {
    assert.equal(keys.has(requiredKey), true, `missing i18n key: ${requiredKey}`);
  }

  assert.equal(translateTerm("amanah_custody", "muamalat"), "Wadi‘ah Yad Amanah & Bayt al-Mal");
  assert.equal(
    translateTerm("Wadi‘ah Yad Amanah & Bayt al-Mal", "institutional"),
    "Full-Reserve Segregated Custody",
  );
  assert.equal(translateTerm("Wadi‘ah Yad Amanah", "institutional"), "Full-Reserve Segregated Custody");
  assert.equal(translateTerm("intent_preview", "institutional"), "Deterministic Pre-Flight Intent Receipt");
  assert.equal(translateTerm("intent_preview", "muamalat"), "Legible Niyyah & Ikhtiyar Summary");
  assert.equal(translateTerm("unknown-custom-term", "muamalat"), "unknown-custom-term");
});

test("Custody & split guards validate governed commercial fee cap, Zakat split, solvency vectors, and silent-default prohibition", () => {
  assert.equal(MAX_GOVERNED_SAAS_FEE_BPS, 500);
  for (const c of GOLDEN_VECTORS.governedSplits.valid) {
    if (c.custodianFeeBps !== 0) continue;
    const split = computeGovernedCommercialSplitCents(c.grossCents, c.saasFeeBps, c.riskPoolFeeBps);
    assert.deepEqual(split, {
      ownerAmountCents: c.expected.ownerAmountCents,
      riskPoolReserveCents: c.expected.riskPoolReserveCents,
      platformFeeCents: c.expected.platformFeeCents,
    });
  }
  for (const bad of GOLDEN_VECTORS.governedSplits.rejected) {
    assert.throws(
      () => computeGovernedCommercialSplitCents(bad.grossCents, bad.saasFeeBps, bad.riskPoolFeeBps),
      /500/,
    );
  }

  const zSplit = computeZakatTamlikSplit({
    attestationId: 1,
    mode: "ZAKAT_TAMLIK_100",
    railType: "evm_safe",
    corridorJurisdiction: "TR",
    recipientBridgeVault: "vault-1",
    infraOpsVault: "ops-vault",
    zakatPrincipalAmount: 100_000,
    sadaqahTipAmount: 5_000,
    protocolFeeDeduction: 0,
    recipientCommitmentHash: HASH_11,
    settlementTrack: "CUSTODIAL_ATOMIC",
    intentHash: HASH_22,
  });
  assert.deepEqual(zSplit, {
    mode: "ZAKAT_TAMLIK_100",
    recipientAmount: 100_000,
    sadaqahTipAmount: 5_000,
    protocolFeeDeduction: 0,
    totalDonorOutflow: 105_000,
  });

  for (const sc of GOLDEN_VECTORS.solvencyCases) {
    assert.equal(
      evaluateSolvencyStatus({
        totalLiabilities: sc.totalLiabilities,
        verifiedReserve: sc.verifiedReserve,
        lastAttestedAtSec: sc.attestedAtSec,
        nowSec: sc.nowSec,
        maxAttestationAgeSec: sc.maxAgeSec,
      }),
      sc.expectedStatus,
      sc.name,
    );
  }

  assert.throws(
    () => assertNoSilentDefaults({ a: "ok", b: "" }, ["a", "b"], "TestAction"),
    /TestAction.*b/,
  );
});

test("Custody namespace covers all 4 pre-flight previews, 14 actions, and 8 camelCase GraphQL helpers", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    calls.push({ url: String(url), body });

    if (String(url).endsWith("/api/custody/graphql")) {
      const q = String(body.query ?? "");
      if (q.includes("custodian(")) {
        return new Response(JSON.stringify({ data: { custodian: { account: "custody-nyc", label: "Amanah NY", licenseRegistryHash: HASH_11, active: true, registeredAt: 100 } } }));
      }
      if (q.includes("custodians")) {
        return new Response(JSON.stringify({ data: { custodians: [{ account: "custody-nyc", label: "Amanah NY", licenseRegistryHash: HASH_11, active: true, registeredAt: 100 }] } }));
      }
      if (q.includes("compartment(")) {
        return new Response(JSON.stringify({ data: { compartment: { custodian: "custody-nyc", compartment: "WADIAH_DEPOSIT", assetId: 1, totalLiabilities: 1000, maxAttestationAgeSec: 3600, status: "SOLVENT", lastVerifiedReserve: 1000, lastAttestedAt: 100, lastProofHash: HASH_22 } } }));
      }
      if (q.includes("compartments(")) {
        return new Response(JSON.stringify({ data: { compartments: [{ custodian: "custody-nyc", compartment: "WADIAH_DEPOSIT", assetId: 1, totalLiabilities: 1000, maxAttestationAgeSec: 3600, status: "SOLVENT", lastVerifiedReserve: 1000, lastAttestedAt: 100, lastProofHash: HASH_22 }] } }));
      }
      if (q.includes("accountBalance(")) {
        return new Response(JSON.stringify({ data: { accountBalance: { custodian: "custody-nyc", compartment: "WADIAH_DEPOSIT", assetId: 1, owner: "alice", balance: 500 } } }));
      }
      if (q.includes("custodyPolicy(")) {
        return new Response(JSON.stringify({ data: { custodyPolicy: { account: "alice", mode: "SHURA_CO_CUSTODY", custodian: "custody-nyc", guardianCircleId: 4, timelockSec: 86400, mirathDirectiveHash: HASH_33, intentHash: HASH_11 } } }));
      }
      if (q.includes("recoveryRequest(")) {
        return new Response(JSON.stringify({ data: { recoveryRequest: { requestId: 1, account: "alice", kind: "LOST_KEY", proposer: "guardian-1", newController: "alice-new", evidenceHash: HASH_11, guardianApproved: true, custodianApproved: false, userApproved: false, createdAt: 10, unlockAt: 86410, executed: false } } }));
      }
      if (q.includes("prudentialSnapshot(")) {
        return new Response(JSON.stringify({ data: { prudentialSnapshot: { custodian: "custody-nyc", compartment: "WADIAH_DEPOSIT", assetId: 1, solvencyStatus: "SOLVENT", totalLiabilities: 1000, verifiedReserve: 1000, zeroComminglingEnforced: true, totalPurifiedToCharity: 25, lastAttestedAt: 100, receiptLeafHash: HASH_22 } } }));
      }
    }

    return new Response(JSON.stringify({ ok: true }));
  };

  try {
    assert.equal(MUABASE_SERVICES.CUSTODY, "custody");
    const client = createMuabaseClient({
      endpoint: "https://node.muabase.org",
      account: "alice",
    });

    const pDep = client.custody.previewDeposit({
      custodian: "custody-nyc",
      compartment: "WADIAH_DEPOSIT",
      assetId: 1,
      amount: 500,
    });
    const pWith = client.custody.previewWithdraw({
      custodian: "custody-nyc",
      compartment: "WADIAH_DEPOSIT",
      assetId: 1,
      amount: 200,
    });
    const pXfer = client.custody.previewTransferCompartment({
      custodian: "custody-nyc",
      fromCompartment: "WADIAH_DEPOSIT",
      toCompartment: "ESCROW_ADL",
      assetId: 1,
      amount: 100,
    });
    const pPol = client.custody.previewSetCustodyPolicy({
      mode: "SHURA_CO_CUSTODY",
      custodian: "custody-nyc",
      guardianCircleId: 4,
      timelockSec: 86400,
      mirathDirectiveHash: HASH_33,
    });
    assert.match(pDep.intentHash, /^0x[0-9a-f]{64}$/);
    assert.match(pWith.intentHash, /^0x[0-9a-f]{64}$/);
    assert.equal(pXfer.flows[0].to, "custody-nyc/ESCROW_ADL");
    assert.equal(pPol.reversibility, "TIMELOCKED_MIGRATION");

    await client.custody.registerCustodian({ label: "Amanah NY", licenseRegistryHash: HASH_11 });
    await client.custody.openCompartment({ compartment: "WADIAH_DEPOSIT", assetId: 1, maxAttestationAgeSec: 3600 });
    await client.custody.deposit({ custodian: "custody-nyc", compartment: "WADIAH_DEPOSIT", assetId: 1, amount: 500, intentHash: pDep.intentHash });
    await client.custody.withdraw({ custodian: "custody-nyc", compartment: "WADIAH_DEPOSIT", assetId: 1, amount: 200, intentHash: pWith.intentHash });
    await client.custody.transferCompartment({ custodian: "custody-nyc", fromCompartment: "WADIAH_DEPOSIT", toCompartment: "ESCROW_ADL", assetId: 1, amount: 100, intentHash: pXfer.intentHash });
    await client.custody.lockEscrowBalance({ custodian: "custody-nyc", assetId: 1, contractId: 10, payer: "alice", amount: 100 });
    await client.custody.releaseEscrowBalance({ custodian: "custody-nyc", assetId: 1, contractId: 10, recipient: "bob", amount: 100 });
    await client.custody.assertCompartmentSolvent({ custodian: "custody-nyc", compartment: "WADIAH_DEPOSIT", assetId: 1 });
    await client.custody.attestReserve({ custodian: "custody-nyc", compartment: "WADIAH_DEPOSIT", assetId: 1, verifiedReserve: 1000, proofHash: HASH_22 });
    await client.custody.purifyFloatInterest({ custodian: "custody-nyc", assetId: 1, amount: 25, statementHash: HASH_33 });
    await client.custody.setCustodyPolicy({ mode: "SHURA_CO_CUSTODY", custodian: "custody-nyc", guardianCircleId: 4, timelockSec: 86400, mirathDirectiveHash: HASH_33, intentHash: pPol.intentHash });
    await client.custody.proposeRecovery({ account: "alice", kind: "LOST_KEY", newController: "alice-new", evidenceHash: HASH_11 });
    await client.custody.approveRecovery(1);
    await client.custody.executeRecovery(1);

    assert.equal(calls.length, 14);
    assert.deepEqual(
      calls.map((c) => c.url.split("/").pop()),
      [
        "registerCustodian",
        "openCompartment",
        "deposit",
        "withdraw",
        "transferCompartment",
        "lockEscrowBalance",
        "releaseEscrowBalance",
        "assertCompartmentSolvent",
        "attestReserve",
        "purifyFloatInterest",
        "setCustodyPolicy",
        "proposeRecovery",
        "approveRecovery",
        "executeRecovery",
      ],
    );

    assert.equal((await client.custody.getCustodian("custody-nyc"))?.label, "Amanah NY");
    assert.equal((await client.custody.listCustodians()).length, 1);
    assert.equal((await client.custody.getCompartment("custody-nyc", "WADIAH_DEPOSIT", 1))?.status, "SOLVENT");
    assert.equal((await client.custody.listCompartments("custody-nyc")).length, 1);
    assert.equal((await client.custody.getAccountBalance("custody-nyc", "WADIAH_DEPOSIT", 1, "alice"))?.balance, 500);
    assert.equal((await client.custody.getCustodyPolicy("alice"))?.mode, "SHURA_CO_CUSTODY");
    assert.equal((await client.custody.getRecoveryRequest(1))?.kind, "LOST_KEY");
    assert.equal((await client.custody.getPrudentialSnapshot("custody-nyc", "WADIAH_DEPOSIT", 1))?.totalPurifiedToCharity, 25);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("All canonical service ABIs, previews, and direct workflow compositions validate parameters strictly and emit exact wire payloads", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    calls.push({ url: String(url), body });
    if (String(url).endsWith("/graphql")) {
      if (String(body.query).includes("endowmentMigration")) {
        return new Response(JSON.stringify({ data: { endowmentMigration: { account: "waqf-1", executed: false } } }));
      }
      if (String(body.query).includes("passkeys")) {
        return new Response(JSON.stringify({ data: { passkeys: { edges: [{ node: { credential_id_hash: HASH_11, active: true } }] } } }));
      }
      return new Response(JSON.stringify({ data: { ok: true } }));
    }
    if (String(url).endsWith("/tokens/action/getAssetPool")) {
      return new Response(JSON.stringify({ tokenId: 7, appraiserAccount: "appraiser-1" }));
    }
    return new Response(JSON.stringify({ ok: true, leaseId: 88, distributionId: "dist-1", reserveTotalBalanceCents: 1000 }));
  };

  try {
    const client = createMuabaseClient({ endpoint: "https://node.muabase.org", account: "alice" });

    // auth-delg previews, migration, passkeys
    const polPreview = client.authDelg.previewSetEndowmentPolicy({
      account: "waqf-1",
      yield_account: "waqf-yield",
      approved_investments: ["sukuk-a"],
    });
    assert.equal(polPreview.reversibility, "IRREVERSIBLE_CORPUS_LOCK");
    const migPreview = client.authDelg.previewProposeTargetMigration({
      account: "waqf-1",
      new_approved_investments: ["sukuk-b"],
      scholar_attestation_hash: HASH_22,
      timelock_sec: 86400,
    });
    assert.equal(migPreview.reversibility, "TIMELOCKED_MIGRATION");
    await client.authDelg.proposeTargetMigration({
      account: "waqf-1",
      new_approved_investments: ["sukuk-b"],
      scholar_attestation_hash: HASH_22,
      timelock_sec: 86400,
      intent_hash: migPreview.intentHash,
    });
    await client.authDelg.executeTargetMigration({ account: "waqf-1" });
    await client.authDelg.registerPasskey({
      account: "alice",
      credential_id_hash: HASH_11,
      rp_id_hash: HASH_22,
      pubkey_spki: "3059301306072a8648ce3d0201",
      allowed_services: ["lease", "payrails"],
      recovery_account: "guardian-1",
    });
    await client.authDelg.revokePasskey({ account: "alice", credential_id_hash: HASH_11 });
    assert.equal((await client.authDelg.getEndowmentMigration("waqf-1"))?.executed, false);
    assert.equal((await client.authDelg.listPasskeys("alice")).length, 1);

    // escrow milestone & Tahkim contract
    const escrowPrev = client.escrow.previewCreateContract({
      templateId: 1,
      expectedTemplateHash: HASH_11,
      contractor: "builder",
      arbitrators: ["arb1", "arb2", "arb3", "arb4", "arb5"],
      milestoneAmounts: [1000, 2000],
      termsCommitmentHash: HASH_22,
      paymentTokenId: 1,
      custodyMode: "WADIAH_TRUST",
      custodian: "custody-nyc",
    });
    assert.equal(escrowPrev.reversibility, "DISPUTE_FREEZABLE");
    await client.escrow.createContract({
      template_id: 1,
      expected_template_hash: HASH_11,
      contractor: "builder",
      arbitrators: ["arb1", "arb2", "arb3", "arb4", "arb5"],
      milestone_amounts: [1000, 2000],
      terms_commitment_hash: HASH_22,
      payment_token_id: 1,
      custody_mode: "WADIAH_TRUST",
      custodian: "custody-nyc",
      intent_hash: escrowPrev.intentHash,
    });
    await client.escrow.fundEscrow(1);
    await client.escrow.releaseMilestone({ contract_id: 1, milestone_evidence_hash: HASH_22 });
    await client.escrow.raiseDispute({ contract_id: 1, evidence_commitment_hash: HASH_33 });
    assert.equal(calls.at(-1).body.evidence_commitment_hash, HASH_33);

    // waqf previews & strict checks
    const waqfPrev = client.waqf.previewCreateEndowment({
      label: "Masjid Endowment",
      corpusPrincipal: 500_000,
      shurutHash: HASH_11,
      scholarAttestationHash: HASH_22,
      allowedCategories: ["EDUCATION"],
      maxSingleDisbursement: 50_000,
      boardMembers: ["b1", "b2"],
      quorumThreshold: 2,
      custodianAccount: "custody-waqf",
    });
    await client.waqf.createEndowment({
      label: "Masjid Endowment",
      corpusPrincipal: 500_000,
      shurutHash: HASH_11,
      scholarAttestationHash: HASH_22,
      allowedCategories: ["EDUCATION"],
      maxSingleDisbursement: 50_000,
      boardMembers: ["b1", "b2"],
      quorumThreshold: 2,
      custodianAccount: "custody-waqf",
      intentHash: waqfPrev.intentHash,
    });
    await client.waqf.proposeDisbursement({
      endowmentId: 1,
      recipient: "school-1",
      category: "EDUCATION",
      amount: 10_000,
      evidenceCommitmentHash: HASH_33,
      includeProposerApproval: false,
    });
    assert.equal(calls.at(-1).body.include_proposer_approval, false);
    await assert.rejects(
      () =>
        client.waqf.configurePeriodPolicy({
          endowmentId: 1,
          periodCapBps: 200,
          maxPeriodYieldBps: 500,
          trancheCategory: "grants",
          trancheSinkAccount: "",
          allowAuditorCoAttest: true,
          autoReleaseOnAuditorAttest: false,
          intentHash: HASH_11,
        }),
      /silent 'evals' default forbidden/i,
    );
    await assert.rejects(
      () =>
        client.waqf.proposeYieldAttestation({
          endowmentId: 1,
          periodId: "2026-Q4",
          statementHash: HASH_11,
          grossYield: 100,
          custodyExpenses: 10,
          netYield: 90,
        }),
      /silent true default forbidden/i,
    );

    // payrails confirmSettlement & lease settleLeasePayment / processLateReturn
    const splitPrev = client.payrails.previewSplitIntent({
      leaseId: 10,
      railType: "stripe_connect",
      grossAmountCents: 10_000,
      lenderAccount: "owner-1",
      saasFeeBps: 300,
      riskPoolFeeBps: 400,
      settlementTrack: "EXTERNAL_ATTESTED",
    });
    await client.payrails.generateSplitIntent({
      leaseId: 10,
      railType: "stripe_connect",
      grossAmountCents: 10_000,
      lenderAccount: "owner-1",
      saasFeeBps: 300,
      riskPoolFeeBps: 400,
      settlementTrack: "EXTERNAL_ATTESTED",
      intentHash: splitPrev.intentHash,
    });
    await client.payrails.confirmSettlement({
      intentId: 1,
      externalTxRef: "pi_123",
      settlementProofHash: HASH_22,
    });
    assert.equal(calls.at(-1).body.settlement_proof_hash, HASH_22);

    await client.lease.settleLeasePayment(88);
    await assert.rejects(
      () =>
        client.lease.processLateReturn({
          leaseId: 88,
          actualCost: { value: 5000 },
          lateDeterrentPenalty: { value: 0 },
          postConditionEvidenceHash: HASH_11,
          lesseeCoSigned: false,
        }),
      /triageCaseId/,
    );
    await client.lease.processLateReturn({
      leaseId: 88,
      actualCost: { value: 5000 },
      lateDeterrentPenalty: { value: 1000 },
      postConditionEvidenceHash: HASH_11,
      triageCaseId: 7,
      lesseeCoSigned: false,
    });
    assert.equal(calls.at(-1).body.triage_case_id, 7);
    assert.equal(calls.at(-1).body.lessee_co_signed, false);

    // creds, staged-tx, groups, evals, tokens, netting, riskpool
    await client.creds.authorizeIssuerCircle({ circleId: 3, domain: "rwa-appraiser" });
    await client.creds.revokeDomainBadgeByRecall({ account: "bad-actor", domain: "rwa-appraiser", recallEvidenceDigest: HASH_11 });
    const stagedPrev = client.stagedTx.previewProposeExplicit({
      actions: [{ sender: "alice", service: "tokens", method: "transfer", rawData: {} }],
      autoExec: false,
      acceptOnPropose: true,
    });
    await client.stagedTx.proposeExplicit({
      actions: [{ sender: "alice", service: "tokens", method: "transfer", rawData: {} }],
      autoExec: false,
      acceptOnPropose: true,
      intentHash: stagedPrev.intentHash,
    });
    await client.stagedTx.proposeRicardian({
      actions: [{ sender: "alice", service: "tokens", method: "transfer", rawData: {} }],
      autoExec: false,
      acceptOnPropose: true,
      ricardianHash: HASH_22,
      requiredWitnesses: 2,
      intentHash: HASH_33,
    });
    await client.stagedTx.proposeChainedRicardian({
      actions: [{ sender: "alice", service: "tokens", method: "transfer", rawData: {} }],
      autoExec: true,
      acceptOnPropose: false,
      ricardianHash: HASH_22,
      requiredWitnesses: 2,
      parentTxid: HASH_11,
      intentHash: HASH_33,
    });
    const bindPrev = client.groups.previewBindAuthPolicy({
      account: "treasury-1",
      serviceName: "custody",
      methodName: "withdraw",
      circleId: 3,
    });
    await client.groups.bindAuthPolicy({
      account: "treasury-1",
      serviceName: "custody",
      methodName: "withdraw",
      circleId: 3,
      intentHash: bindPrev.intentHash,
    });
    await client.groups.voteDelegate({
      selectionId: 1,
      candidate: "delegate-1",
      intentHash: HASH_11,
    });
    await client.evals.anchorOffchainRankingReceipt({
      namespace: "grants",
      roundId: 1,
      receiptHash: HASH_11,
      candidateCount: 3,
      ballotCount: 5,
      verifierQuorumHash: HASH_22,
    });
    await client.tokens.configureAssetPool({
      tokenId: 7,
      legalWrapperHash: HASH_11,
      maxHolders: 100,
      requiredDomainBadge: "accredited-member",
      appraiserAccount: "appraiser-1",
      appraiserAttestationHash: HASH_22,
      tangibleRatioBps: 7500,
      priorityWindowSec: 86400,
      custodianAccount: "custody-nyc",
      custodianFeeBps: 50,
      charitySinkAccount: "charity",
    });
    assert.equal(calls.at(-1).body.config.appraiser_account, "appraiser-1");
    assert.equal("min_trust_score" in calls.at(-1).body.config, false);
    assert.equal((await client.tokens.getAssetPool(7))?.appraiserAccount, "appraiser-1");

    await client.netting.computeWajahahLimit({
      nodeA: "desk-a",
      nodeB: "desk-b",
      settledVolume90d: { value: 1_000_000 },
      disputedVolume: { value: 0 },
      waqfReserve: { value: 50_000 },
      clearingAuditHash: HASH_33,
    });
    assert.equal(calls.at(-1).body.clearing_audit_hash, HASH_33);

    await client.riskpool.disburseTriagedPayout({
      triageCaseId: 9,
      poolId: 1,
      recipient: "bob",
      amount: { value: 2500 },
      evidenceHash: HASH_22,
    });
    assert.equal(calls.at(-1).body.triage_case_id, 9);

    // Core workflow compositions execute cleanly across all service namespaces with zero silent defaults
    await client.tokens.configureAssetPool({
      tokenId: 8,
      legalWrapperHash: HASH_11,
      maxHolders: 100,
      requiredDomainBadge: "accredited-member",
      appraiserAccount: "appraiser-1",
      appraiserAttestationHash: HASH_22,
      tangibleRatioBps: 8000,
      priorityWindowSec: 86_400,
      custodianAccount: "custody-coop",
      custodianFeeBps: 50,
      charitySinkAccount: "charity",
    });
    const yieldBand = computeYieldSmoothingBand({
      grossRevenueCents: 100_000,
      operatingExpensesCents: 10_000,
      portfolioValuationCents: 1_000_000,
      reserveBalanceCents: 0,
      targetYieldMinBps: 800,
      targetYieldMaxBps: 1200,
    });
    await client.yields.deposit({
      nftId: 9,
      amount: centsToQuantity(yieldBand.distributableCents),
    });

    const leasePreview = client.lease.previewCreateLease({
      lessor: "owner-1",
      tokenId: 1,
      durationSec: 2 * 86_400,
      grossPayment: centsToQuantity(5000),
      paymentTokenId: 1,
      preConditionEvidenceHash: HASH_11,
      protocolSaasFeeBps: 300,
      riskPoolFeeBps: 400,
      custodianAccount: "custody-rent",
      custodianFeeBps: 0,
      charitySinkAccount: "charity",
      settleImmediately: true,
    });
    const rentalRes = await client.lease.createLease({
      lessor: "owner-1",
      tokenId: 1,
      durationSec: 2 * 86_400,
      grossPayment: centsToQuantity(5000),
      paymentTokenId: 1,
      preConditionEvidenceHash: HASH_11,
      protocolSaasFeeBps: 300,
      riskPoolFeeBps: 400,
      custodianAccount: "custody-rent",
      custodianFeeBps: 0,
      charitySinkAccount: "charity",
      settleImmediately: true,
      intentHash: leasePreview.intentHash,
    });
    const splitPreview = client.payrails.previewSplitIntent({
      leaseId: rentalRes.leaseId ?? 1,
      railType: "stripe_connect",
      grossAmountCents: 5000,
      lenderAccount: "owner-1",
      saasFeeBps: 300,
      riskPoolFeeBps: 400,
      settlementTrack: "EXTERNAL_ATTESTED",
    });
    await client.payrails.generateSplitIntent({
      leaseId: rentalRes.leaseId ?? 1,
      railType: "stripe_connect",
      grossAmountCents: 5000,
      lenderAccount: "owner-1",
      saasFeeBps: 300,
      riskPoolFeeBps: 400,
      settlementTrack: "EXTERNAL_ATTESTED",
      intentHash: splitPreview.intentHash,
    });

    await client.stagedTx.proposeEvidenceAttestation({
      namespace: "dining",
      subjectDigest: HASH_11,
      requiredDomain: "verified-diner",
      witnessQuorum: 2,
    });

    await client.evals.createRankingRound({
      namespace: "markets",
      candidateDigests: [HASH_11, HASH_22],
      requiredDomain: "oracle-reviewer",
    });
    await client.evals.anchorOffchainRankingReceipt({
      namespace: "markets",
      roundId: 1,
      receiptHash: HASH_11,
      candidateCount: 2,
      ballotCount: 4,
      verifierQuorumHash: HASH_22,
    });

    const humPreview = client.payrails.previewZakatRemittanceSplit({
      attestationId: 1,
      mode: "ZAKAT_TAMLIK_100",
      railType: "evm_safe",
      corridorJurisdiction: "TR",
      recipientBridgeVault: "custody-tr",
      infraOpsVault: "ops-tr",
      zakatPrincipalAmount: 100_000,
      sadaqahTipAmount: 500,
      recipientCommitmentHash: HASH_11,
      settlementTrack: "EXTERNAL_ATTESTED",
    });
    await client.payrails.createZakatRemittanceSplit({
      attestationId: 1,
      mode: "ZAKAT_TAMLIK_100",
      railType: "evm_safe",
      corridorJurisdiction: "TR",
      recipientBridgeVault: "custody-tr",
      infraOpsVault: "ops-tr",
      zakatPrincipalAmount: 100_000,
      sadaqahTipAmount: 500,
      protocolFeeDeduction: 0,
      recipientCommitmentHash: HASH_11,
      settlementTrack: "EXTERNAL_ATTESTED",
      intentHash: humPreview.intentHash,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
