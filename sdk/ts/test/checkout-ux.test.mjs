import "./_loader.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const {
  centsToQuantity,
  createIntentActionController,
  createMuabaseClient,
  formatIntentFlowSummary,
  formatMinorUnitsUsd,
  previewIntentBundle,
  verifyIntentBundleAck,
} = await import("../dist/core.js");

test("GIVEN lease + payrails checkout previews WHEN bundled via previewIntentBundle THEN a single deterministic bundleIntentHash merges flows, guarantees, and strictest custody/reversibility", () => {
  const client = createMuabaseClient({
    endpoint: "http://127.0.0.1:8080",
    account: "renter1",
  });

  const leasePreview = client.lease.previewCreateLease({
    lessor: "lender1",
    tokenId: 42,
    durationSec: 4 * 86_400,
    grossPayment: centsToQuantity(18000),
    paymentTokenId: 1,
    preConditionEvidenceHash: "0x" + "a".repeat(64),
    protocolSaasFeeBps: 300,
    riskPoolFeeBps: 400,
    custodianAccount: "escrow-vault",
    custodianFeeBps: 0,
    charitySinkAccount: "charity",
    settleImmediately: false,
  });

  const splitPreview = client.payrails.previewSplitIntent({
    leaseId: 1,
    railType: "stripe_connect",
    grossAmountCents: 18000,
    lenderAccount: "lender1",
    saasFeeBps: 300,
    riskPoolFeeBps: 400,
    settlementTrack: "EXTERNAL_ATTESTED",
  });

  const bundleA = previewIntentBundle([leasePreview, splitPreview]);
  const bundleB = previewIntentBundle([leasePreview, splitPreview]);

  assert.equal(bundleA.version, "muabase.intent_bundle.v1");
  assert.equal(bundleA.bundleIntentHash, bundleB.bundleIntentHash);
  assert.equal(bundleA.intentHash, bundleA.bundleIntentHash);
  assert.match(bundleA.bundleIntentHash, /^0x[0-9a-f]{64}$/);
  assert.equal(bundleA.steps.length, 2);
  assert.equal(bundleA.custodyMode, "WADIAH_TRUST");
  assert.equal(bundleA.reversibility, "DISPUTE_FREEZABLE");
  assert.ok(bundleA.systemGuarantees.length >= 3);
  assert.ok(bundleA.flows.length >= 6);

  verifyIntentBundleAck(bundleA.bundleIntentHash, bundleB.bundleIntentHash);
  assert.throws(
    () => verifyIntentBundleAck(bundleA.bundleIntentHash, "0x" + "f".repeat(64)),
    /Intent Acknowledgment Mismatch/,
  );

  // Exact integer USD formatting (zero float division)
  assert.equal(formatMinorUnitsUsd(18000), "$180.00");
  assert.equal(formatMinorUnitsUsd(16740), "$167.40");
  assert.equal(formatMinorUnitsUsd(720), "$7.20");
  assert.equal(formatMinorUnitsUsd(540), "$5.40");
  assert.equal(formatMinorUnitsUsd(1800000n, 4), "$180.0000");

  const splitFlows = formatIntentFlowSummary(splitPreview, 2);
  assert.deepEqual(
    splitFlows.map((f) => `${f.to}:${f.formattedAmount}`),
    ["lender1:$167.40", "riskpool:$7.20", "payrails:$5.40"],
  );
});

test("GIVEN transactBatch WHEN step 2 resolves leaseId dynamically from step 1 THEN single bundleIntentHash header links both steps cleanly", async () => {
  const client = createMuabaseClient({
    endpoint: "http://127.0.0.1:8080",
    account: "renter1",
  });

  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    calls.push({ url: String(url), headers: init?.headers, body });
    if (String(url).includes("lease/action/createLease")) {
      return new Response(JSON.stringify({ leaseId: 777, status: "ACTIVE" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ splitIntentId: 901, leaseId: body.lease_id }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  try {
    const bundleHash = "0x" + "9".repeat(64);
    const res = await client.transactBatch(
      [
        {
          service: "lease",
          method: "createLease",
          args: { lessor: "lender1", token_id: 42, intent_hash: bundleHash },
        },
        {
          service: "payrails",
          method: "generateSplitIntent",
          args: (prev) => ({
            lease_id: prev[0].leaseId,
            gross_amount_cents: 18000,
            intent_hash: bundleHash,
          }),
        },
      ],
      { bundleIntentHash: bundleHash, expectedBundleHash: bundleHash },
    );

    assert.equal(res.stepCount, 2);
    assert.equal(res.bundleIntentHash, bundleHash);
    assert.equal(res.results[0].leaseId, 777);
    assert.equal(res.results[1].leaseId, 777);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].headers["X-Muabase-Bundle-Intent-Hash"], bundleHash);
    assert.equal(calls[0].headers["X-Muabase-Bundle-Step"], "1/2");
    assert.equal(calls[1].headers["X-Muabase-Bundle-Step"], "2/2");
    assert.equal(calls[1].body.lease_id, 777);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GIVEN createIntentActionController WHEN stepping through prepare -> step-up sign -> confirm THEN state machine enforces preview before execution", async () => {
  const client = createMuabaseClient({
    endpoint: "http://127.0.0.1:8080",
    account: "renter1",
  });

  const observedStatuses = [];
  let signedPreviewHash = null;
  let executedCtx = null;

  const controller = createIntentActionController(
    {
      requiresStepUp: true,
      buildPreview: (grossAmountCents) =>
        client.payrails.previewSplitIntent({
          leaseId: 12,
          railType: "stripe_connect",
          grossAmountCents,
          lenderAccount: "lender1",
          saasFeeBps: 300,
          riskPoolFeeBps: 400,
          settlementTrack: "EXTERNAL_ATTESTED",
        }),
      signStepUp: async (preview) => {
        signedPreviewHash = preview.intentHash;
        return "webauthn-sig-ok";
      },
      execute: async (grossAmountCents, ctx) => {
        executedCtx = ctx;
        return { ok: true, grossAmountCents, intentHash: ctx.intentHash };
      },
    },
    (state) => observedStatuses.push(state.status),
  );

  // Confirming before prepare() must fail closed
  await assert.rejects(() => controller.confirm(), /before prepare/);
  controller.reset();

  const preview = await controller.prepare(18000);
  assert.equal(controller.getState().status, "awaiting_signature");
  assert.equal(controller.getState().formattedFlows[0].formattedAmount, "$167.40");

  const result = await controller.confirm();
  assert.equal(result.ok, true);
  assert.equal(signedPreviewHash, preview.intentHash);
  assert.equal(executedCtx.stepUpSignature, "webauthn-sig-ok");
  assert.equal(controller.getState().status, "confirmed");
  assert.ok(observedStatuses.includes("submitting"));
  assert.ok(observedStatuses.includes("confirmed"));
});
