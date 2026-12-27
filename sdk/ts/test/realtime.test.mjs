import "./_loader.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const {
  buildTableSseUrl,
  buildTableWsUrl,
  createMuabaseClient,
  parseTableUpdateEvent,
} = await import("../dist/core.js");

test("GIVEN realtime stream options WHEN building SSE/WS URLs and parsing tableUpdate frames THEN query params and payloads round-trip cleanly", () => {
  const sseUrl = buildTableSseUrl("https://node.muabase.org/", "lease", "LeaseTable", {
    prefix: "drop/42/",
    lastEventId: 17,
    includeProof: true,
  });
  assert.equal(
    sseUrl,
    "https://node.muabase.org/events/sse?service=lease&table=LeaseTable&prefix=drop%2F42%2F&lastEventId=17&includeProof=true",
  );

  const wsUrl = buildTableWsUrl("https://node.muabase.org", "tokens", "AssetPoolTable", {
    lastEventId: 3,
  });
  assert.equal(
    wsUrl,
    "wss://node.muabase.org/events?service=tokens&table=AssetPoolTable&lastEventId=3",
  );

  const parsed = parseTableUpdateEvent(
    JSON.stringify({
      event: "tableUpdate",
      seqId: 18,
      blockNum: 99,
      service: "lease",
      table: "LeaseTable",
      writtenRanges: 1,
      stateRootHex: "a".repeat(64),
    }),
  );
  assert.equal(parsed?.seqId, 18);
  assert.equal(parsed?.service, "lease");
  assert.equal(parseTableUpdateEvent("not-json"), null);
});

test("GIVEN a native action gateway call WHEN server returns 422 ACTION_REVERTED THEN client sends X-Psibase-Account and throws structured revert detail", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init?.headers ?? {} });
    return new Response(
      JSON.stringify({
        ok: false,
        status: 422,
        code: "ACTION_REVERTED",
        service: "tokens",
        method: "configureAssetPool",
        error: "Bay' al-Dayn Violation",
      }),
      { status: 422, headers: { "Content-Type": "application/json" } },
    );
  };

  try {
    const client = createMuabaseClient({ endpoint: "http://localhost:8080", account: "alice" });
    await assert.rejects(
      () => client.transact("tokens", "configureAssetPool", { token_id: 1 }),
      /\[422\] \(tokens::configureAssetPool\): ACTION_REVERTED: Bay' al-Dayn Violation/,
    );
    assert.equal(calls[0].headers["X-Psibase-Account"], "alice");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GIVEN Ed25519 signed state_proof.v1 WHEN verified via SDK verifyStateProof and verifyAnchorHeaderAsync THEN valid passes and forgery or rollback fails", async () => {
  const {
    buildSingleEntryReceiptProof,
    verifyStateProof,
    verifyAnchorHeaderAsync,
    bytesToHex,
  } = await import("../dist/merkle.js");

  const kp = await globalThis.crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  const proof = await buildSingleEntryReceiptProof({
    keyUtf8: "custody/solvency/1",
    receiptPayload: { status: "SOLVENT", verifiedReserve: 500000 },
    blockNum: 100,
    producer: "muanode-prod-1",
  });
  const payload = new TextEncoder().encode(
    `muabase.header.v1:${proof.anchor.blockNum}:${proof.anchor.blockId}:${proof.anchor.producer}:${proof.anchor.stateRoot}`,
  );
  const sigBuf = await globalThis.crypto.subtle.sign("Ed25519", kp.privateKey, payload);
  proof.anchor.headerSignature = bytesToHex(new Uint8Array(sigBuf));

  const ok = await verifyStateProof(proof, {
    publicKey: kp.publicKey,
    minBlockNum: 100,
    expectedProducer: "muanode-prod-1",
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.blockNum, 100);

  const rollback = await verifyStateProof(proof, { publicKey: kp.publicKey, minBlockNum: 101 });
  assert.equal(rollback.valid, false);
  assert.match(rollback.reason ?? "", /rollback/i);

  const forged = structuredClone(proof);
  forged.anchor.headerSignature = "00".repeat(64);
  const badSig = await verifyAnchorHeaderAsync(forged.anchor, { publicKey: kp.publicKey });
  assert.equal(badSig.valid, false);
});
