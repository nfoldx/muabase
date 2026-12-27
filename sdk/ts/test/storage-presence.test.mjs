import "./_loader.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";

const {
  buildEphemeralWsUrl,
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

// Minimal zero-dep RFC 6455 loopback WebSocket hub mirroring `mua-edge` `/edge/realtime/ws`
// so SDK tests exercise Node's real `globalThis.WebSocket` over live loopback TCP (zero mocks).
function encodeWsTextFrame(text) {
  const payload = Buffer.from(text, "utf8");
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  }
  const header = Buffer.alloc(4);
  header[0] = 0x81;
  header[1] = 126;
  header.writeUInt16BE(payload.length, 2);
  return Buffer.concat([header, payload]);
}

function decodeWsClientFrames(buf) {
  const frames = [];
  let offset = 0;
  while (offset + 2 <= buf.length) {
    const opcode = buf[offset] & 0x0f;
    const masked = (buf[offset + 1] & 0x80) !== 0;
    let len = buf[offset + 1] & 0x7f;
    let pos = offset + 2;
    if (len === 126) {
      if (pos + 2 > buf.length) break;
      len = buf.readUInt16BE(pos);
      pos += 2;
    } else if (len === 127) {
      break;
    }
    const maskLen = masked ? 4 : 0;
    if (pos + maskLen + len > buf.length) break;
    const mask = masked ? buf.subarray(pos, pos + 4) : null;
    pos += maskLen;
    const payload = Buffer.from(buf.subarray(pos, pos + len));
    if (mask) {
      for (let i = 0; i < payload.length; i++) {
        payload[i] ^= mask[i & 3];
      }
    }
    frames.push({ opcode, payload });
    offset = pos + len;
  }
  return { frames, remaining: buf.subarray(offset) };
}

function startLoopbackEdgeWsServer() {
  const rooms = new Map();
  const socketsByMember = new Map();
  let connectionCount = 0;

  const broadcastToRoom = (room, frameObj) => {
    const raw = encodeWsTextFrame(JSON.stringify(frameObj));
    const peers = rooms.get(room);
    if (!peers) return;
    for (const peer of peers) {
      if (!peer.destroyed) peer.write(raw);
    }
  };

  const server = http.createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });

  server.on("upgrade", (req, socket) => {
    const parsedUrl = new URL(req.url, "http://127.0.0.1");
    if (parsedUrl.pathname !== "/edge/realtime/ws") {
      socket.destroy();
      return;
    }
    const room = parsedUrl.searchParams.get("room") ?? "";
    const memberId = parsedUrl.searchParams.get("memberId") ?? "";
    const key = req.headers["sec-websocket-key"];
    if (!room || !memberId || typeof key !== "string") {
      socket.destroy();
      return;
    }

    const accept = crypto
      .createHash("sha1")
      .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );

    connectionCount += 1;
    if (!rooms.has(room)) rooms.set(room, new Set());
    rooms.get(room).add(socket);
    socketsByMember.set(`${room}:${memberId}`, socket);

    broadcastToRoom(room, {
      type: "presence_join",
      room,
      memberId,
      state: {},
      ephemeral: true,
      verifiable: false,
      trustTier: "OPAQUE",
    });

    let pending = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      const { frames, remaining } = decodeWsClientFrames(pending);
      pending = remaining;
      for (const f of frames) {
        if (f.opcode === 0x8) {
          socket.end();
          return;
        }
        if (f.opcode === 0x1) {
          const msg = JSON.parse(f.payload.toString("utf8"));
          if (msg.type === "presence_update") {
            broadcastToRoom(room, {
              type: "presence_update",
              room,
              memberId,
              state: msg.state,
              ephemeral: true,
              verifiable: false,
              trustTier: "OPAQUE",
            });
          } else if (msg.type === "broadcast") {
            broadcastToRoom(room, {
              type: "broadcast",
              room,
              sender: memberId,
              event: msg.event,
              payload: msg.payload,
              ephemeral: true,
              verifiable: false,
              trustTier: "OPAQUE",
            });
          }
        }
      }
    });

    socket.on("close", () => {
      const peers = rooms.get(room);
      if (peers) {
        peers.delete(socket);
        broadcastToRoom(room, {
          type: "presence_leave",
          room,
          memberId,
          ephemeral: true,
          verifiable: false,
          trustTier: "OPAQUE",
        });
        if (peers.size === 0) rooms.delete(room);
      }
    });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        endpoint: `http://127.0.0.1:${port}`,
        getConnectionCount: () => connectionCount,
        dropMember: (room, memberId) => {
          const s = socketsByMember.get(`${room}:${memberId}`);
          if (s && !s.destroyed) s.destroy();
        },
        sendRawToRoom: (room, obj) => broadcastToRoom(room, obj),
        close: () =>
          new Promise((res) => {
            for (const peers of rooms.values()) {
              for (const s of peers) s.destroy();
            }
            server.close(() => res());
          }),
      });
    });
  });
}

function waitForFrame(frames, predicate, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      const match = frames.find(predicate);
      if (match) return resolve(match);
      if (Date.now() - start > timeoutMs) {
        return reject(new Error("Timed out waiting for expected ephemeral WebSocket frame"));
      }
      setTimeout(tick, 10);
    };
    tick();
  });
}

test("GIVEN createEphemeralChannel WebSocket client WHEN connected to a live loopback server THEN presence, broadcast, OPAQUE filtering, and bounded reconnect work end to end", async () => {
  assert.equal(
    buildEphemeralWsUrl("http://127.0.0.1:8085/", "doc-1", "alice"),
    "ws://127.0.0.1:8085/edge/realtime/ws?room=doc-1&memberId=alice",
  );
  assert.equal(
    buildEphemeralWsUrl("https://edge.example.org", "doc-1", "alice"),
    "wss://edge.example.org/edge/realtime/ws?room=doc-1&memberId=alice",
  );

  const srv = await startLoopbackEdgeWsServer();
  const alice = createEphemeralChannel({
    edgeEndpoint: srv.endpoint,
    room: "doc-live",
    reconnect: { enabled: true, maxAttempts: 4, baseDelayMs: 25, maxDelayMs: 100 },
  });
  const bob = createEphemeralChannel({
    edgeEndpoint: srv.endpoint,
    room: "doc-live",
    reconnect: { enabled: false },
  });
  const charlie = createEphemeralChannel({
    edgeEndpoint: srv.endpoint,
    room: "doc-other",
    reconnect: { enabled: false },
  });

  const aliceFrames = [];
  const bobFrames = [];
  const charlieFrames = [];
  const unsubAlice = alice.onMessage((f) => aliceFrames.push(f));
  bob.onMessage((f) => bobFrames.push(f));
  charlie.onMessage((f) => charlieFrames.push(f));

  try {
    assert.equal(alice.ephemeral, true);
    assert.equal(alice.verifiable, false);
    assert.equal(alice.trustTier, "OPAQUE");

    await alice.connect("alice", { cursor: 1 });
    await bob.connect("bob", { cursor: 2 });
    await charlie.connect("charlie", { cursor: 99 });

    // Bob receives alice's presence update and bidirectional broadcasts
    alice.updatePresence({ cursor: 42, typing: true });
    const upd = await waitForFrame(
      bobFrames,
      (f) => f.type === "presence_update" && f.memberId === "alice" && f.state?.cursor === 42,
    );
    assert.equal(upd.ephemeral, true);
    assert.equal(upd.verifiable, false);
    assert.equal(upd.trustTier, "OPAQUE");

    alice.sendBroadcast("cursor_move", { x: 11, y: 22 });
    const bcast = await waitForFrame(
      bobFrames,
      (f) => f.type === "broadcast" && f.sender === "alice" && f.event === "cursor_move",
    );
    assert.deepEqual(bcast.payload, { x: 11, y: 22 });
    assert.equal(bcast.trustTier, "OPAQUE");

    // Epistemic hygiene: spoofed frame claiming verifiable=true is dropped by SDK client
    srv.sendRawToRoom("doc-live", {
      type: "broadcast",
      room: "doc-live",
      sender: "spoof",
      event: "fake_commit",
      payload: {},
      ephemeral: false,
      verifiable: true,
      trustTier: "VERIFIABLE",
    });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(
      bobFrames.some((f) => f.event === "fake_commit"),
      false,
      "SDK must drop non-OPAQUE frames on ephemeral channel",
    );

    // Zero cross-room leakage to charlie
    assert.equal(
      charlieFrames.some((f) => f.room === "doc-live"),
      false,
      "charlie must never receive doc-live frames",
    );

    // Unexpected server drop triggers bounded exponential-backoff reconnect & re-sends lastState
    const connsBeforeDrop = srv.getConnectionCount();
    bobFrames.length = 0;
    srv.dropMember("doc-live", "alice");

    const rejoined = await waitForFrame(
      bobFrames,
      (f) => f.type === "presence_update" && f.memberId === "alice" && f.state?.cursor === 42,
      2000,
    );
    assert.equal(rejoined.trustTier, "OPAQUE");
    assert.ok(srv.getConnectionCount() > connsBeforeDrop, "alice should have reconnected");

    // Unsubscribe stops delivering frames to that callback
    unsubAlice();
    const countAfterUnsub = aliceFrames.length;
    bob.sendBroadcast("ping", { n: 1 });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(aliceFrames.length, countAfterUnsub);
  } finally {
    alice.close();
    bob.close();
    charlie.close();
    await srv.close();
  }
});
