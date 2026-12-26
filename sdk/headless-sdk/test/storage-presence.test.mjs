import "./_loader.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const {
  createEphemeralChannel,
  fetchVerifiedBlob,
  openSelectiveDisclosureEnvelope,
  uploadEncryptedBlob,
  uploadVerifiedBlob,
} = await import("../dist/core.js");

test("GIVEN verifiable S3/R2 blob helpers WHEN uploading, encrypting, and downloading THEN SHA-256 commitments bind automatically and tampering fails closed", async () => {
  const bucket = new Map();
  let lastPutHeaders = null;

  const mockFetch = async (url, init = {}) => {
    if (init.method === "PUT") {
      lastPutHeaders = init.headers;
      bucket.set(url, new Uint8Array(init.body));
      return new Response(null, { status: 200 });
    }
    if (init.method === "GET") {
      const bytes = bucket.get(url);
      if (!bytes) return new Response(null, { status: 404 });
      return new Response(bytes, { status: 200 });
    }
    return new Response(null, { status: 405 });
  };

  // 1. Public blob upload & verified download
  const uploaded = await uploadVerifiedBlob({
    presignedUrl: "https://r2.example.com/muabase-blobs/blobs/test?sig=1",
    data: "receipt-pdf-bytes-v1",
    contentType: "application/pdf",
    fetchImpl: mockFetch,
  });
  assert.match(uploaded.sha256Commitment, /^0x[0-9a-f]{64}$/);
  assert.equal(uploaded.objectKey, `blobs/${uploaded.sha256Commitment.slice(2)}`);
  assert.equal(lastPutHeaders["x-amz-content-sha256"], uploaded.sha256Commitment.slice(2));

  const downloaded = await fetchVerifiedBlob({
    url: "https://r2.example.com/muabase-blobs/blobs/test?sig=1",
    expectedCommitment: uploaded.sha256Commitment,
    fetchImpl: mockFetch,
  });
  assert.equal(new TextDecoder().decode(downloaded), "receipt-pdf-bytes-v1");

  // Tampered object in bucket fails closed
  bucket.set(
    "https://r2.example.com/muabase-blobs/blobs/test?sig=1",
    new TextEncoder().encode("tampered-pdf"),
  );
  await assert.rejects(
    () =>
      fetchVerifiedBlob({
        url: "https://r2.example.com/muabase-blobs/blobs/test?sig=1",
        expectedCommitment: uploaded.sha256Commitment,
        fetchImpl: mockFetch,
      }),
    /integrity verification failed/,
  );

  // 2. Encrypted PII blob keeps plaintext out of S3/R2
  const viewerSecret = crypto.getRandomValues(new Uint8Array(32));
  const encRes = await uploadEncryptedBlob({
    presignedUrl: "https://r2.example.com/muabase-blobs/blobs/enc?sig=2",
    plaintext: JSON.stringify({ fullName: "Amina Qirimli", nationalId: "SECRET-99" }),
    viewers: [{ viewerId: "kyc-auditor", secret: viewerSecret }],
    fetchImpl: mockFetch,
  });
  const storedRaw = new TextDecoder().decode(
    bucket.get("https://r2.example.com/muabase-blobs/blobs/enc?sig=2"),
  );
  assert.doesNotMatch(storedRaw, /Amina Qirimli/);
  assert.doesNotMatch(storedRaw, /SECRET-99/);
  const opened = await openSelectiveDisclosureEnvelope(encRes.envelope, "kyc-auditor", viewerSecret);
  assert.match(opened, /Amina Qirimli/);
});

test("GIVEN ephemeral Realtime Presence & Broadcast channel WHEN calling mua-edge THEN envelopes are strictly tagged OPAQUE and non-verifiable", async () => {
  const mockFetch = async (url, init = {}) => {
    if (url.endsWith("/edge/realtime/broadcast") && init.method === "POST") {
      const body = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          ...body,
          ephemeral: true,
          verifiable: false,
          trustTier: "OPAQUE",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("/edge/realtime/presence")) {
      return new Response(
        JSON.stringify({
          room: "doc-1",
          members: [{ memberId: "alice", state: { cursor: 4 }, updatedAtSec: 100 }],
          ephemeral: true,
          verifiable: false,
          trustTier: "OPAQUE",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(null, { status: 404 });
  };

  const ch = createEphemeralChannel({
    edgeEndpoint: "http://127.0.0.1:8085",
    room: "doc-1",
    fetchImpl: mockFetch,
  });
  assert.equal(ch.trustTier, "OPAQUE");

  const msg = await ch.broadcast("cursor_move", "alice", { x: 10, y: 20 });
  assert.equal(msg.ephemeral, true);
  assert.equal(msg.verifiable, false);
  assert.equal(msg.trustTier, "OPAQUE");

  const pres = await ch.listPresence(105);
  assert.equal(pres.members.length, 1);
  assert.equal(pres.verifiable, false);
  assert.equal(pres.trustTier, "OPAQUE");
});
