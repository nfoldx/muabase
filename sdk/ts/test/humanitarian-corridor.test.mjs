import "./_loader.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const {
  createMuabaseClient,
  assertValidSha256Commitment,
  assertZakatTamlikSplitInvariant,
} = await import("../dist/client.js");
const { buildTableSseUrl, extractTableRows } = await import("../dist/stream.js");

const COMMITMENT_HASH =
  "0x9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
const DECLARATION_HASH =
  "0xe3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const LICENSE_HASH =
  "0x4b227777d4dd1fc61c6f884f48641d02b4d121d3fd328cb08b5531fcacdabf8a";

test("Zero-PII commitment guard rejects plaintext PII, short hex, and all-zero hashes", () => {
  assert.equal(assertValidSha256Commitment(COMMITMENT_HASH), COMMITMENT_HASH);

  assert.throws(
    () => assertValidSha256Commitment("Amina Qirimli | +90-555-0100"),
    /PII Guard Violation/,
  );
  assert.throws(() => assertValidSha256Commitment("0x1234abcd"), /PII Guard Violation/);
  assert.throws(
    () => assertValidSha256Commitment("0x" + "0".repeat(64)),
    /all-zero 32-byte digest/,
  );
});

test("ZAKAT_TAMLIK_100 enforces explicit mode, 100% principal conservation, and separate infraOpsVault", () => {
  const valid = assertZakatTamlikSplitInvariant({
    attestationId: 7,
    mode: "ZAKAT_TAMLIK_100",
    railType: "evm_safe",
    corridorJurisdiction: "TR",
    recipientBridgeVault: "0xSafeIstanbulBridgeVault000000000000000001",
    infraOpsVault: "0x0000000000000000000000000000000000005ada",
    zakatPrincipalAmount: 100_000,
    sadaqahTipAmount: 2_000,
    protocolFeeDeduction: 0,
    recipientCommitmentHash: COMMITMENT_HASH,
    settlementTrack: "EXTERNAL_ATTESTED",
    intentHash: DECLARATION_HASH,
  });
  assert.equal(valid.mode, "ZAKAT_TAMLIK_100");
  assert.equal(valid.zakatPrincipalAmount, 100_000);
  assert.equal(valid.sadaqahTipAmount, 2_000);
  assert.equal(valid.protocolFeeDeduction, 0);
  assert.equal(valid.settlementTrack, "EXTERNAL_ATTESTED");

  // Silent mode fallback must fail
  assert.throws(
    () =>
      assertZakatTamlikSplitInvariant({
        attestationId: 7,
        mode: undefined,
        railType: "evm_safe",
        corridorJurisdiction: "TR",
        recipientBridgeVault: "0xSafeIstanbulBridgeVault000000000000000001",
        zakatPrincipalAmount: 100_000,
        sadaqahTipAmount: 0,
        protocolFeeDeduction: 0,
        recipientCommitmentHash: COMMITMENT_HASH,
        settlementTrack: "CUSTODIAL_ATOMIC",
        intentHash: DECLARATION_HASH,
      }),
    /no silent default/i,
  );

  // Sadaqah tip > 0 requires non-charity infraOpsVault
  assert.throws(
    () =>
      assertZakatTamlikSplitInvariant({
        attestationId: 7,
        mode: "ZAKAT_TAMLIK_100",
        railType: "evm_safe",
        corridorJurisdiction: "TR",
        recipientBridgeVault: "0xSafeIstanbulBridgeVault000000000000000001",
        zakatPrincipalAmount: 100_000,
        sadaqahTipAmount: 500,
        protocolFeeDeduction: 0,
        recipientCommitmentHash: COMMITMENT_HASH,
        settlementTrack: "EXTERNAL_ATTESTED",
        intentHash: DECLARATION_HASH,
      }),
    /infraOpsVault is required/,
  );

  assert.throws(
    () =>
      assertZakatTamlikSplitInvariant({
        attestationId: 7,
        mode: "ZAKAT_TAMLIK_100",
        railType: "evm_safe",
        corridorJurisdiction: "TR",
        recipientBridgeVault: "0xSafeIstanbulBridgeVault000000000000000001",
        infraOpsVault: "charity",
        zakatPrincipalAmount: 100_000,
        sadaqahTipAmount: 500,
        protocolFeeDeduction: 0,
        recipientCommitmentHash: COMMITMENT_HASH,
        settlementTrack: "EXTERNAL_ATTESTED",
        intentHash: DECLARATION_HASH,
      }),
    /infraOpsVault cannot be 'charity'/,
  );

  assert.throws(
    () =>
      assertZakatTamlikSplitInvariant({
        attestationId: 7,
        mode: "ZAKAT_TAMLIK_100",
        railType: "evm_safe",
        corridorJurisdiction: "TR",
        recipientBridgeVault: "0xSafeIstanbulBridgeVault000000000000000001",
        zakatPrincipalAmount: 100_000,
        sadaqahTipAmount: 0,
        protocolFeeDeduction: 1,
        recipientCommitmentHash: COMMITMENT_HASH,
        settlementTrack: "CUSTODIAL_ATOMIC",
        intentHash: DECLARATION_HASH,
      }),
    /Tamlik Violation/,
  );
});

test("Headless SDK dispatches proposeRemittanceAttestation, attestBeneficiaryCommitment, createZakatRemittanceSplit, confirmRemittanceSettlement, Qabd receipt, and listBridgeCorridors", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    calls.push({ url: String(url), body });

    if (String(url).endsWith("/api/netting/graphql")) {
      return new Response(
        JSON.stringify({
          data: {
            listBridgeCorridors: [
              {
                deskId: 1,
                operator: "bosphorus",
                corridorJurisdiction: "TR",
                deskLabel: "Bosphorus Non-Custodial Sarf",
                licenseRegistryHash: LICENSE_HASH,
                evmSafeAddress: "0x90F8bf6A479f320ead074411a4B0e7944Ea8c9C1",
                btcTaprootDescriptor: "",
                solanaSquadsPda: "",
                fxSpreadBps: 75,
                maxPerTxUsdcCents: 2_500_000,
                sadaqahFeeSubsidySupported: true,
                active: true,
                lastUpdated: 1730000000,
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    return new Response(JSON.stringify({ ok: true, attestationId: 11, intentId: 22 }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  try {
    const client = createMuabaseClient({
      endpoint: "https://qirim.node.muabase.org/",
      locale: "muamalat",
      account: "donor-ali",
    });

    await client.stagedTx.proposeRemittanceAttestation({
      recipientCommitmentHash: COMMITMENT_HASH,
      corridorJurisdiction: "TR",
      nonCommercialPersonalDeclarationHash: DECLARATION_HASH,
      asnafCategory: "FUQARA",
      witnessQuorum: 2,
    });

    await client.stagedTx.attestBeneficiaryCommitment({
      attestationId: 11,
      recipientCommitmentHash: COMMITMENT_HASH,
    });

    const desks = await client.netting.listBridgeCorridors({
      corridorJurisdiction: "TR",
      activeOnly: true,
    });
    assert.equal(desks.length, 1);
    assert.equal(desks[0].fxSpreadBps, 75);

    const preview = client.payrails.previewZakatRemittanceSplit({
      attestationId: 11,
      mode: "ZAKAT_TAMLIK_100",
      railType: "evm_safe",
      corridorJurisdiction: "TR",
      recipientBridgeVault: desks[0].evmSafeAddress,
      infraOpsVault: "0x0000000000000000000000000000000000005ada",
      zakatPrincipalAmount: 50_000,
      sadaqahTipAmount: 375,
      recipientCommitmentHash: COMMITMENT_HASH,
      settlementTrack: "EXTERNAL_ATTESTED",
    });

    await client.payrails.createZakatRemittanceSplit({
      attestationId: 11,
      mode: "ZAKAT_TAMLIK_100",
      railType: "evm_safe",
      corridorJurisdiction: "TR",
      recipientBridgeVault: desks[0].evmSafeAddress,
      infraOpsVault: "0x0000000000000000000000000000000000005ada",
      zakatPrincipalAmount: 50_000,
      sadaqahTipAmount: 375,
      recipientCommitmentHash: COMMITMENT_HASH,
      settlementTrack: "EXTERNAL_ATTESTED",
      intentHash: preview.intentHash,
    });

    await client.payrails.confirmRemittanceSettlement({
      intentId: 22,
      externalTxRef: "0xsafe-tx-ref-99",
      settlementProofHash: LICENSE_HASH,
    });

    await client.stagedTx.confirmQabdReceipt({
      attestationId: 11,
      recipientCommitmentHash: COMMITMENT_HASH,
      qabdEvidenceHash: DECLARATION_HASH,
    });

    assert.equal(calls.length, 6);
    assert.equal(
      calls[0].url,
      "https://qirim.node.muabase.org/api/staged-tx/action/proposeRemittanceAttestation",
    );
    assert.equal(calls[0].body.asnaf_category, "FUQARA");
    assert.equal(
      calls[1].url,
      "https://qirim.node.muabase.org/api/staged-tx/action/attestBeneficiaryCommitment",
    );
    assert.equal(calls[1].body.domain_badge, "humanitarian-verifier");
    assert.equal(
      calls[3].url,
      "https://qirim.node.muabase.org/api/payrails/action/createZakatRemittanceSplit",
    );
    assert.equal(calls[3].body.mode, "ZAKAT_TAMLIK_100");
    assert.equal(calls[3].body.protocol_fee_deduction, 0);
    assert.equal(calls[3].body.zakat_principal_amount, 50_000);
    assert.equal(calls[3].body.sadaqah_tip_amount, 375);
    assert.equal(calls[3].body.settlement_track, "EXTERNAL_ATTESTED");
    assert.equal(calls[3].body.intent_hash, preview.intentHash);
    assert.equal(
      calls[4].url,
      "https://qirim.node.muabase.org/api/payrails/action/confirmRemittanceSettlement",
    );
    assert.equal(calls[4].body.settlement_proof_hash, LICENSE_HASH);
    assert.equal(
      calls[5].url,
      "https://qirim.node.muabase.org/api/staged-tx/action/confirmQabdReceipt",
    );
    assert.equal(calls[5].body.qabd_evidence_hash, DECLARATION_HASH);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("SSE/WS subscription URL builders and Relay GraphQL connection row extractor work cleanly", async () => {
  const { buildTableWsUrl } = await import("../dist/stream.js");

  const sseUrl = buildTableSseUrl(
    "https://qirim.node.muabase.org///",
    "staged-tx",
    "remittanceAttestationTable",
  );
  assert.equal(
    sseUrl,
    "https://qirim.node.muabase.org/events/sse?service=staged-tx&table=remittanceAttestationTable",
  );

  assert.equal(
    buildTableWsUrl("https://qirim.node.muabase.org/", "staged-tx", "remittanceAttestationTable"),
    "wss://qirim.node.muabase.org/events?service=staged-tx&table=remittanceAttestationTable",
  );
  assert.equal(
    buildTableWsUrl("http://127.0.0.1:8080/", "payrails", "remittanceIntentTable"),
    "ws://127.0.0.1:8080/events?service=payrails&table=remittanceIntentTable",
  );

  const relayRows = extractTableRows(
    {
      remittanceAttestations: {
        edges: [
          { node: { attestationId: 11, quorumSatisfied: true, verifiedWitnesses: ["v1", "v2"] } },
        ],
      },
    },
    "remittanceAttestations",
  );
  assert.equal(relayRows.length, 1);
  assert.equal(relayRows[0].quorumSatisfied, true);
  assert.deepEqual(
    extractTableRows({ streams: { nodes: [{ nftId: 1, deposited: "250.00" }] } }, "streams"),
    [{ nftId: 1, deposited: "250.00" }],
  );
  assert.deepEqual(extractTableRows(null, "any"), []);
  assert.deepEqual(extractTableRows({ single: { id: 7 } }, "single"), [{ id: 7 }]);
});

test("GIVEN subdomain transport and selective-disclosure privacy WHEN querying proofs or sealing PII THEN routing and decryption verify cleanly", async () => {
  const { sealSelectiveDisclosureEnvelope, openSelectiveDisclosureEnvelope } = await import(
    "../dist/privacy.js"
  );

  const client = createMuabaseClient({
    endpoint: "https://node.muabase.org",
    transport: "subdomain",
  });
  assert.equal(client.resolveGraphqlUrl("payrails"), "https://payrails.node.muabase.org/graphql");
  assert.equal(client.resolveGraphqlUrl("waqf"), "https://waqf.node.muabase.org/graphql");
  assert.equal(client.resolveGraphqlUrl("escrow"), "https://escrow.node.muabase.org/graphql");
  assert.equal(client.resolveGraphqlUrl("custody"), "https://custody.node.muabase.org/graphql");

  const auditorSecret = crypto.getRandomValues(new Uint8Array(32));
  const wrongSecret = crypto.getRandomValues(new Uint8Array(32));
  const pii = JSON.stringify({ beneficiary: "Amina Q.", iban: "TR0012345" });

  const envelope = await sealSelectiveDisclosureEnvelope(pii, [
    { viewerId: "auditor", secret: auditorSecret },
  ]);
  assert.ok(!JSON.stringify(envelope).includes("Amina"));
  assert.equal(assertValidSha256Commitment(envelope.commitmentHex), envelope.commitmentHex);

  const opened = await openSelectiveDisclosureEnvelope(envelope, "auditor", auditorSecret);
  assert.equal(opened, pii);

  await assert.rejects(() => openSelectiveDisclosureEnvelope(envelope, "auditor", wrongSecret));
  await assert.rejects(() => openSelectiveDisclosureEnvelope(envelope, "outsider", auditorSecret));
});

test("GIVEN dist/core.js React-free ESM entrypoint WHEN routing convenience namespaces THEN canonical slugs and exact integer splits are used", async () => {
  const sdk = await import("../dist/core.js");
  assert.equal(sdk.MUABASE_SERVICES.CLAIMS, "claims");
  assert.equal(sdk.MUABASE_SERVICES.NETTING, "netting");
  assert.equal(sdk.MUABASE_SERVICES.YIELDS, "yields");
  assert.equal(sdk.MUABASE_SERVICES.EVALS, "evals");
  assert.equal(sdk.MUABASE_SERVICES.PAYRAILS, "payrails");
  assert.equal(sdk.MUABASE_SERVICES.CUSTODY, "custody");

  // Integer commercial split conserves every cent (remainder goes to owner, matching Rust)
  const oddSplit = sdk.computeCommercialSplitCents(101);
  assert.equal(
    oddSplit.ownerAmountCents + oddSplit.riskPoolReserveCents + oddSplit.platformFeeCents,
    101,
  );
  assert.equal(oddSplit.riskPoolReserveCents, 4);
  assert.equal(oddSplit.platformFeeCents, 3);
  assert.equal(oddSplit.ownerAmountCents, 94);

  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response(JSON.stringify({ ok: true, leaseId: 42 }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  try {
    const client = sdk.createMuabaseClient({
      endpoint: "https://node.muabase.org",
      account: "member-1",
    });

    await client.claims.voteTriageCase({
      caseId: 9,
      approve: true,
      approvedAmount: { value: 250000 },
    });
    await client.netting.executeBilateralNetting({ invoice1Id: 1, invoice2Id: 2 });
    await client.yields.deposit({
      nftId: 7,
      amount: { value: 100_000 },
    });
    await client.stagedTx.proposeEvidenceAttestation({
      namespace: "irfan-markets",
      subjectDigest: COMMITMENT_HASH,
      requiredDomain: "oracle-reviewer",
      witnessQuorum: 2,
    });
    const splits = sdk.computeGovernedCommercialSplitCents(101, 300, 400);
    const leasePreview = client.lease.previewCreateLease({
      lessor: "host-chef",
      tokenId: 5,
      durationSec: 14_400,
      grossPayment: sdk.centsToQuantity(101),
      paymentTokenId: 1,
      preConditionEvidenceHash: COMMITMENT_HASH,
      protocolSaasFeeBps: 300,
      riskPoolFeeBps: 400,
      custodianAccount: "custody-dining",
      custodianFeeBps: 0,
      charitySinkAccount: "charity",
      settleImmediately: true,
    });
    await client.lease.createLease({
      lessor: "host-chef",
      tokenId: 5,
      durationSec: 14_400,
      grossPayment: sdk.centsToQuantity(101),
      paymentTokenId: 1,
      preConditionEvidenceHash: COMMITMENT_HASH,
      protocolSaasFeeBps: 300,
      riskPoolFeeBps: 400,
      custodianAccount: "custody-dining",
      custodianFeeBps: 0,
      charitySinkAccount: "charity",
      settleImmediately: true,
      intentHash: leasePreview.intentHash,
    });
    assert.equal(
      splits.ownerAmountCents +
        splits.riskPoolReserveCents +
        splits.platformFeeCents,
      101,
    );

    assert.deepEqual(
      calls.map((c) => c.url),
      [
        "https://node.muabase.org/api/claims/action/voteTriageCase",
        "https://node.muabase.org/api/netting/action/executeBilateralNetting",
        "https://node.muabase.org/api/yields/action/deposit",
        "https://node.muabase.org/api/staged-tx/action/proposeEvidenceAttestation",
        "https://node.muabase.org/api/lease/action/createLease",
      ],
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GIVEN invalid client, waqf, tahkim, or privacy inputs WHEN validated THEN clear errors are thrown before dispatch", async () => {
  const sdk = await import("../dist/core.js");

  assert.throws(() => sdk.createMuabaseClient({ endpoint: "not-a-url" }), /Invalid Muabase endpoint URL/);

  const client = sdk.createMuabaseClient({ endpoint: "https://node.muabase.org" });
  await assert.rejects(() => client.fetchStateProof({}), /keyHex or keyUtf8/);
  await assert.rejects(
    () =>
      client.waqf.createEndowment({
        label: "Masjid Endowment",
        corpusPrincipal: 10_000,
        shurutHash: COMMITMENT_HASH,
        scholarAttestationHash: DECLARATION_HASH,
        allowedCategories: ["EDUCATION"],
        maxSingleDisbursement: 1_000,
        boardMembers: ["alice", "bob"],
        quorumThreshold: 3,
        intentHash: COMMITMENT_HASH,
      }),
    /quorumThreshold/,
  );
  await assert.rejects(
    () =>
      client.escrow.createContract({
        templateId: 1,
        expectedTemplateHash: COMMITMENT_HASH,
        contractor: "builder",
        arbitrators: ["arb1", "arb1", "arb2"],
        milestoneAmounts: [500],
        termsCommitmentHash: DECLARATION_HASH,
        paymentTokenId: 1,
        custodyMode: "WADIAH_TRUST",
        custodian: "custody-1",
        intentHash: COMMITMENT_HASH,
      }),
    /distinct/,
  );

  // Privacy validation: duplicate viewerId, short secret, tampered version
  const s1 = crypto.getRandomValues(new Uint8Array(32));
  const s2 = crypto.getRandomValues(new Uint8Array(32));
  await assert.rejects(
    () => sdk.sealSelectiveDisclosureEnvelope("secret", [{ viewerId: "v1", secret: new Uint8Array(16) }]),
    /32 bytes/,
  );
  await assert.rejects(
    () =>
      sdk.sealSelectiveDisclosureEnvelope("secret", [
        { viewerId: "v1", secret: s1 },
        { viewerId: "v1", secret: s2 },
      ]),
    /Duplicate selective-disclosure viewerId/,
  );

  const env = await sdk.sealSelectiveDisclosureEnvelope("multi-viewer-payload", [
    { viewerId: "auditor", secret: s1 },
    { viewerId: "regulator", secret: s2 },
  ]);
  assert.equal(await sdk.openSelectiveDisclosureEnvelope(env, "regulator", s2), "multi-viewer-payload");
  await assert.rejects(
    () => sdk.openSelectiveDisclosureEnvelope({ ...env, version: 2 }, "auditor", s1),
    /Unsupported envelope version/,
  );
});
