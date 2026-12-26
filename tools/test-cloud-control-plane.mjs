import test from "node:test";
import assert from "node:assert/strict";
import {
  CLOUD_EXIT_SNAPSHOT_VERSION,
  CLOUD_MANIFEST_VERSION,
  DEFAULT_ANCHOR_TARGET,
  assertHybridBftTopology,
  assertMatchingCloudIntentHash,
  buildCloudIntentPreview,
  buildCloudManifest,
  buildDefaultHybridValidators,
  buildPortableExitBundle,
  buildSyntheticAnchoredStateProof,
  createCloudControlPlaneClient,
  evaluateHybridBftTopology,
  validateAnchorTargetForHosting,
  validateCloudManifest,
  verifyCloudAnchor,
  verifyPortableExitBundle,
} from "./lib/cloud.mjs";

test("GIVEN muabase.cloud.v1 manifests WHEN building anchored/managed, witnessed/hybrid, and federated/hybrid topologies THEN valid configs pass and anti-theater/bad slugs/quotas fail", () => {
  const anchorManifest = buildCloudManifest({
    projectSlug: "amanah-hub",
    mode: "anchored",
    hosting: "managed",
    region: "eu-central",
    custodyMode: "SHURA_CO_CUSTODY",
  });
  assert.equal(anchorManifest.version, CLOUD_MANIFEST_VERSION);
  assert.equal(anchorManifest.mode, "anchored");
  assert.equal(anchorManifest.hosting, "managed");
  assert.equal(anchorManifest.origins.sitesWildcard, "*.amanah-hub.muabase.cloud");
  assert.equal(anchorManifest.origins.supervisorOrigin, "https://supervisor.amanah-hub.muabase.cloud");
  assert.equal(anchorManifest.origins.isolatedWebAuthn, true);
  assert.equal(anchorManifest.anchoring.targetChain, DEFAULT_ANCHOR_TARGET);
  assert.equal(DEFAULT_ANCHOR_TARGET, "transparency_log");
  assert.equal(validateCloudManifest(anchorManifest).valid, true);
  assert.equal(validateAnchorTargetForHosting("none", "self-hosted").valid, true);
  assert.equal(validateAnchorTargetForHosting("none", "managed").valid, false);
  assert.equal(validateAnchorTargetForHosting("none", "hybrid").valid, false);
  assert.throws(
    () =>
      buildCloudManifest({
        projectSlug: "bad-none-managed",
        mode: "anchored",
        hosting: "managed",
        targetChain: "none",
      }),
    /restricted to self-hosted/i,
  );
  assert.throws(
    () =>
      buildCloudManifest({
        projectSlug: "bad-none-hybrid",
        mode: "witnessed",
        hosting: "hybrid",
        targetChain: "none",
      }),
    /restricted to self-hosted/i,
  );

  const witnessedManifest = buildCloudManifest({
    projectSlug: "masjid-witness",
    mode: "witnessed",
    hosting: "hybrid",
    region: "me-south",
    custodyMode: "SHURA_CO_CUSTODY",
  });
  assert.equal(witnessedManifest.mode, "witnessed");
  assert.equal(witnessedManifest.hosting, "hybrid");
  assert.equal(validateCloudManifest(witnessedManifest).valid, true);

  assert.throws(
    () =>
      buildCloudManifest({
        projectSlug: "bad-witness-managed",
        mode: "witnessed",
        hosting: "managed",
      }),
    /Anti-theater violation/i,
  );
  assert.throws(
    () =>
      buildCloudManifest({
        projectSlug: "bad-fed-managed",
        mode: "federated",
        hosting: "managed",
      }),
    /Anti-theater violation/i,
  );

  const hybridManifest = buildCloudManifest({
    projectSlug: "waqf-mesh",
    mode: "federated",
    hosting: "hybrid",
    region: "me-south",
    custodyMode: "WADIAH_TRUST",
  });
  assert.equal(hybridManifest.mode, "federated");
  assert.equal(hybridManifest.hosting, "hybrid");
  assert.equal(hybridManifest.validators.length, 4);
  assert.equal(validateCloudManifest(hybridManifest).bftSummary.quorumThreshold, 3);

  assert.throws(
    () =>
      buildCloudManifest({
        projectSlug: "bad-slug",
        sponsorPolicy: { allowedServices: ["not-a-service"] },
      }),
    /non-canonical service slug/i,
  );

  assert.throws(
    () =>
      buildCloudManifest({
        projectSlug: "bad-quota",
        sponsorPolicy: { maxSponsoredActionsPerDay: 12.5 },
      }),
    /non-negative integer/,
  );

  assert.throws(
    () =>
      buildCloudManifest({
        projectSlug: "bad-region",
        region: "mars-1",
      }),
    /Invalid region/,
  );
});

test("GIVEN Hybrid 3f + 1 BFT anti-theater validator guard WHEN testing quorum concentration THEN single-vendor/provider sets are rejected and multi-org sets pass", () => {
  // 1. Fewer than 4 validators rejected
  const threeNodes = buildDefaultHybridValidators("small").slice(0, 3);
  const res3 = evaluateHybridBftTopology(threeNodes);
  assert.equal(res3.valid, false);
  assert.match(res3.errors.join(" "), /at least 4 validators/);

  // 2. 4-of-4 managed cloud single-operator fake BFT rejected
  const fakeManagedBft = [0, 1, 2, 3].map((i) => ({
    account: `cloud-${i}`,
    operatorId: "muabase-cloud",
    provider: "muabase-cloud",
    endpoint: `https://val-${i}.muabase.cloud`,
    role: "managed",
  }));
  assert.throws(() => assertHybridBftTopology(fakeManagedBft), /Hybrid BFT Anti-Theater Violation/);

  // 3. 2 managed + 2 external (managed holds liveness/exit veto for N=4, Q=3) rejected
  const twoManaged = buildDefaultHybridValidators("veto");
  twoManaged[1] = {
    account: "veto-cloud-2",
    operatorId: "muabase-cloud",
    provider: "digitalocean",
    endpoint: "https://val-2.muabase.cloud",
    role: "managed",
  };
  assert.throws(() => assertHybridBftTopology(twoManaged), /External validators \(2\) must meet or exceed BFT quorum threshold 3/);

  // 4. 3 external peers all hosted on AWS (single infrastructure provider >= Q) rejected
  const singleAws = buildDefaultHybridValidators("aws-trap").map((v, idx) =>
    idx === 0 ? v : { ...v, provider: "aws" },
  );
  assert.throws(() => assertHybridBftTopology(singleAws), /Single infrastructure provider 'aws'/);

  // 5. Duplicate external operatorId rejected
  const dupOp = buildDefaultHybridValidators("sybil-ext");
  dupOp[2] = { ...dupOp[2], operatorId: dupOp[1].operatorId };
  assert.throws(() => assertHybridBftTopology(dupOp), /duplicated across multiple external nodes/);

  // 6. Compliant 7-validator set (f = 2, Q = 5, 2 managed + 5 unique external across >= 3 providers) passes
  const sevenNodes = [
    {
      account: "cloud-1",
      operatorId: "muabase-cloud",
      provider: "muabase-cloud",
      endpoint: "https://c1.muabase.cloud",
      role: "managed",
    },
    {
      account: "cloud-2",
      operatorId: "muabase-cloud",
      provider: "cloudflare",
      endpoint: "https://c2.muabase.cloud",
      role: "managed",
    },
    {
      account: "ext-1",
      operatorId: "org-alpha",
      provider: "hetzner",
      endpoint: "https://v1.alpha.org",
      role: "external",
    },
    {
      account: "ext-2",
      operatorId: "org-beta",
      provider: "ovh",
      endpoint: "https://v2.beta.org",
      role: "external",
    },
    {
      account: "ext-3",
      operatorId: "org-gamma",
      provider: "gcp",
      endpoint: "https://v3.gamma.org",
      role: "external",
    },
    {
      account: "ext-4",
      operatorId: "org-delta",
      provider: "azure",
      endpoint: "https://v4.delta.org",
      role: "external",
    },
    {
      account: "ext-5",
      operatorId: "org-epsilon",
      provider: "bare-metal-ch",
      endpoint: "https://v5.epsilon.org",
      role: "external",
    },
  ];
  const eval7 = assertHybridBftTopology(sevenNodes);
  assert.equal(eval7.valid, true);
  assert.equal(eval7.faultToleranceF, 2);
  assert.equal(eval7.quorumThreshold, 5);
  assert.equal(eval7.externalCount, 5);
});

test("GIVEN Managed Cloud anchors and exit snapshots WHEN verifying proofs and tampering THEN real proofs verify and tampering fails", () => {
  const manifest = buildCloudManifest({
    projectSlug: "waqf-prod",
    mode: "federated",
    hosting: "hybrid",
    custodyMode: "SHURA_CO_CUSTODY",
    targetChain: "evm_l2_calldata",
  });

  const { stateProof } = buildSyntheticAnchoredStateProof({
    keyUtf8: "cloud/checkpoint/waqf-prod",
    valuePayload: { blockNum: 512, root: "ok" },
    blockNum: 512,
  });

  const anchorOk = verifyCloudAnchor({ stateProof, targetChain: "evm_l2_calldata" });
  assert.equal(anchorOk.valid, true);
  assert.equal(anchorOk.stateProofValid, true);
  assert.equal(anchorOk.checkpointValid, true);
  assert.equal(anchorOk.bitcoinOpReturnBytes, 56);
  assert.match(anchorOk.evmCalldata, /^0x[0-9a-f]+$/);
  assert.equal(anchorOk.recordExternalAnchorAction[0].service, "producers");

  const tamperedAnchor = verifyCloudAnchor({
    stateProof: {
      ...stateProof,
      anchor: { ...stateProof.anchor, stateRoot: "f".repeat(64) },
    },
  });
  assert.equal(tamperedAnchor.valid, false);

  const exitBundle = buildPortableExitBundle({ manifest, blockNum: 512 });
  assert.equal(exitBundle.version, CLOUD_EXIT_SNAPSHOT_VERSION);
  assert.equal(exitBundle.unilateralExitAction.reason, "UNILATERAL_USER_EXIT");
  const exitCheck = verifyPortableExitBundle(exitBundle);
  assert.equal(exitCheck.valid, true);
  assert.equal(exitCheck.stateProofValid, true);
  assert.equal(exitCheck.diffProofValid, true);
  assert.equal(exitCheck.checkpointValid, true);

  const tamperedExit = verifyPortableExitBundle({
    ...exitBundle,
    stateRoot: "a".repeat(64),
  });
  assert.equal(tamperedExit.valid, false);
});

test("GIVEN Managed Cloud HTTP control-plane client WHEN using dryRun and mock fetch THEN intentHash is enforced and dryRun makes zero HTTP requests", async () => {
  let fetchCalled = 0;
  const dryClient = createCloudControlPlaneClient({
    cloudEndpoint: "https://cloud.example.test",
    fetchImpl: async () => {
      fetchCalled += 1;
      throw new Error("Should not call fetch in dryRun");
    },
  });

  const manifest = buildCloudManifest({ projectSlug: "rental-cloud", mode: "anchored", hosting: "managed" });
  const preview = buildCloudIntentPreview({
    action: "provisionInstance",
    manifest,
    custodyMode: manifest.custodyMode,
  });
  const preview2 = buildCloudIntentPreview({
    action: "provisionInstance",
    manifest,
    custodyMode: manifest.custodyMode,
  });
  assert.equal(preview.intentHash, preview2.intentHash);
  assert.equal(preview.version, "muabase.intent.v1");

  const dryRes = await dryClient.provision({ manifest, dryRun: true });
  assert.equal(dryRes.dryRun, true);
  assert.equal(dryRes.intentPreview.intentHash, preview.intentHash);
  assert.equal(fetchCalled, 0);

  await assert.rejects(
    () => dryClient.provision({ manifest, dryRun: false }),
    /Explicit muabase\.intent\.v1 confirmation required/,
  );

  await assert.rejects(
    () => dryClient.provision({ manifest, intentHash: "0x" + "1".repeat(64), dryRun: false }),
    /IntentHash mismatch/,
  );

  const recordedRequests = [];
  const liveClient = createCloudControlPlaneClient({
    cloudEndpoint: "https://cloud.example.test",
    apiToken: "secret-tok",
    fetchImpl: async (url, init) => {
      recordedRequests.push({ url: String(url), method: init.method, body: JSON.parse(init.body || "{}") });
      return new Response(JSON.stringify({ id: "dep_123", status: "provisioning" }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    },
  });

  const liveRes = await liveClient.provision({
    manifest,
    intentHash: preview.intentHash,
    dryRun: false,
  });
  assert.equal(liveRes.ok, true);
  assert.equal(liveRes.data.id, "dep_123");
  assert.equal(recordedRequests.length, 1);
  assert.equal(recordedRequests[0].url, "https://cloud.example.test/v1/deployments");
  assert.equal(
    assertMatchingCloudIntentHash(preview, preview.intentHashHex),
    preview.intentHash,
  );
});
