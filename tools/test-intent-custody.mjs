import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  INTENT_SPEC_VERSION,
  MAX_GOVERNED_SAAS_FEE_BPS,
  canonicalIntentPayload,
  computeIntentHash,
  previewIntent,
  evaluateSolvency,
  computeGovernedCommercialSplit,
  validateActionPayload,
} from "./lib/invariants.mjs";
import { generateScaffoldFiles } from "./lib/scaffold.mjs";
import { buildWaqfPublicSquareFiles } from "./lib/waqf-public-square.mjs";

const GOLDEN_VECTORS = JSON.parse(
  readFileSync(new URL("../spec/golden-vectors.json", import.meta.url), "utf8"),
);
const NON_ZERO_DIGEST = "0x" + "a".repeat(64);
const ZERO_DIGEST = "0x" + "0".repeat(64);

test("GIVEN spec/golden-vectors.json intentV1 WHEN serialized and hashed THEN matches rust/muabase_core byte-for-byte", () => {
  const { input, expectedVeriPackHex, expectedHashHex } = GOLDEN_VECTORS.intentV1;

  assert.equal(canonicalIntentPayload(input).toString("hex"), expectedVeriPackHex);
  assert.equal(computeIntentHash(input), expectedHashHex);
  assert.equal(computeIntentHash(input, true), `0x${expectedHashHex}`);

  const preview = previewIntent(input);
  assert.equal(preview.version, INTENT_SPEC_VERSION);
  assert.equal(preview.trustTier, "VERIFIABLE");
  assert.equal(preview.intentHash, `0x${expectedHashHex}`);
  assert.equal(preview.intentHashHex, expectedHashHex);
  assert.ok(preview.systemGuarantees.length > 0);
  assert.ok(preview.userChoices.length > 0);
  assert.throws(
    () => canonicalIntentPayload({ ...input, trustTier: "UNTRUSTED_TIER" }),
    /Invalid TrustTier/,
  );
});

test("GIVEN spec/golden-vectors.json solvencyCases WHEN evaluating solvency THEN returns SOLVENT, FROZEN_SHORTFALL, or FROZEN_STALE while keeping depositor exits open", () => {
  for (const sc of GOLDEN_VECTORS.solvencyCases) {
    const res = evaluateSolvency({
      totalLiabilities: sc.totalLiabilities,
      verifiedReserve: sc.verifiedReserve,
      attestedAtSec: sc.attestedAtSec,
      maxAgeSec: sc.maxAgeSec,
      nowSec: sc.nowSec,
    });
    assert.equal(res.status, sc.expectedStatus, sc.name);
    assert.equal(res.inflowsAllowed, sc.inflowsAllowed, sc.name);
    assert.equal(res.operatorFeesAllowed, sc.operatorFeesAllowed, sc.name);
    assert.equal(res.depositorWithdrawalsAllowed, sc.depositorWithdrawalsAllowed, sc.name);
    assert.equal(res.unilateralExitAllowed, true, sc.name);
  }
});

test("GIVEN spec/golden-vectors.json governedSplits WHEN saasFeeBps <= 500 THEN conserves exact integer sum and rejects > 500 bps", () => {
  assert.equal(MAX_GOVERNED_SAAS_FEE_BPS, 500);
  for (const c of GOLDEN_VECTORS.governedSplits.valid) {
    const split = computeGovernedCommercialSplit(
      c.grossCents,
      c.saasFeeBps,
      c.riskPoolFeeBps,
      c.custodianFeeBps,
    );
    assert.equal(split.platformFeeCents, c.expected.platformFeeCents);
    assert.equal(split.riskPoolReserveCents, c.expected.riskPoolReserveCents);
    assert.equal(split.custodianFeeCents, c.expected.custodianFeeCents);
    assert.equal(split.ownerAmountCents, c.expected.ownerAmountCents);
    assert.equal(split.sumCheck, true);
  }
  for (const bad of GOLDEN_VECTORS.governedSplits.rejected) {
    assert.throws(
      () =>
        computeGovernedCommercialSplit(
          bad.grossCents,
          bad.saasFeeBps,
          bad.riskPoolFeeBps,
          bad.custodianFeeBps,
        ),
      /Commercial Fee Ceiling Violation/,
    );
  }
});

test("GIVEN consequential action guards WHEN payrails tip lacks infraOpsVault, intentHash is zero, or arbitrators panel is even THEN rejects", () => {
  const missingInfraVault = validateActionPayload("payrails", "createZakatRemittanceSplit", {
    attestationId: 1,
    mode: "ZAKAT_TAMLIK_100",
    corridorJurisdiction: "TR",
    zakatPrincipalAmount: 100_000,
    sadaqahTipAmount: 500,
    protocolFeeDeduction: 0,
    recipientCommitmentHash: NON_ZERO_DIGEST,
    settlementTrack: "CUSTODIAL_ATOMIC",
    intentHash: NON_ZERO_DIGEST,
  });
  assert.equal(missingInfraVault.valid, false);
  assert.ok(missingInfraVault.errors.some((e) => /infraOpsVault/.test(e)));

  const charityInfraVault = validateActionPayload("payrails", "createZakatRemittanceSplit", {
    attestationId: 1,
    mode: "ZAKAT_TAMLIK_100",
    corridorJurisdiction: "TR",
    zakatPrincipalAmount: 100_000,
    sadaqahTipAmount: 500,
    infraOpsVault: "charity",
    protocolFeeDeduction: 0,
    recipientCommitmentHash: NON_ZERO_DIGEST,
    settlementTrack: "CUSTODIAL_ATOMIC",
    intentHash: NON_ZERO_DIGEST,
  });
  assert.equal(charityInfraVault.valid, false);
  assert.ok(charityInfraVault.errors.some((e) => /infraOpsVault/.test(e)));

  const zeroIntent = validateActionPayload("payrails", "createZakatRemittanceSplit", {
    attestationId: 1,
    mode: "ZAKAT_TAMLIK_100",
    corridorJurisdiction: "TR",
    zakatPrincipalAmount: 100_000,
    sadaqahTipAmount: 0,
    protocolFeeDeduction: 0,
    recipientCommitmentHash: NON_ZERO_DIGEST,
    settlementTrack: "CUSTODIAL_ATOMIC",
    intentHash: ZERO_DIGEST,
  });
  assert.equal(zeroIntent.valid, false);
  assert.ok(zeroIntent.errors.some((e) => /intentHash/i.test(e)));

  const zeroAuthIntent = validateActionPayload("auth-delg", "setEndowmentPolicy", {
    account: "waqf1",
    yieldAccount: "yields",
    approvedInvestments: ["pool1"],
    intentHash: ZERO_DIGEST,
  });
  assert.equal(zeroAuthIntent.valid, false);
  assert.ok(zeroAuthIntent.errors.some((e) => /intentHash/i.test(e)));

  const evenEscrow = validateActionPayload("escrow", "createContract", {
    templateId: 1,
    expectedTemplateHash: NON_ZERO_DIGEST,
    contractor: "builder",
    arbitrators: ["arb1", "arb2"],
    milestoneAmounts: [100_000],
    termsCommitmentHash: NON_ZERO_DIGEST,
    custodyMode: "WADIAH_TRUST",
    custodian: "custody",
    intentHash: NON_ZERO_DIGEST,
  });
  assert.equal(evenEscrow.valid, false);
  assert.ok(evenEscrow.errors.some((e) => /Tahkim Panel Invariant/.test(e)));

  const legacyScore = validateActionPayload("tokens", "configureAssetPool", {
    config: { tokenId: 1, tangibleRatioBps: 10_000, minTrustScore: 7000 },
  });
  assert.equal(legacyScore.valid, false);
  assert.ok(legacyScore.errors.some((e) => /numeric trust\/precision score/i.test(e)));
});

test("GIVEN generated templates and Waqf Public Square WHEN checking initial defaults THEN contain zero pre-checked opt-ins, zero pre-selected tip, and zero numeric trust scores", () => {
  const publicSquare = buildWaqfPublicSquareFiles({ appName: "test-waqf" });
  assert.match(publicSquare["public/index.html"], /id="contrib-tip-usd"[^>]*value="0"/);
  assert.match(publicSquare["src/App.tsx"], /useState<number>\(0\)/);
  assert.doesNotMatch(publicSquare["public/app.js"], /min_trust_score|min_precision_score|trust_score/);
  assert.match(publicSquare["sites-deploy.json"], /custody\.\{\{root\}\}/);
  assert.doesNotMatch(publicSquare["sites-deploy.json"], /branding\.\{\{root\}\}/);

  for (const tpl of ["rental", "humanitarian", "waqf", "escrow", "amanah"]) {
    const out = generateScaffoldFiles({ appName: `app-${tpl}`, template: tpl });
    const wf = out.files["src/workflow.ts"];
    assert.ok(wf.includes("previewIntent("), `${tpl} workflow.ts must call previewIntent before dispatch`);
    assert.doesNotMatch(wf, /minTrustScore|minPrecisionScore|autoReleaseOnAuditorAttest:\s*true/);
  }
});
