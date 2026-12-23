// Browser/Node WebCrypto veritrie.state_proof.v1 codec (mirrors tools/verify-merkle-proof.mjs)
export const PROOF_VERSION = "veritrie.state_proof.v1";
const DOMAIN_TAG_ENTRY = 0x01;
const DOMAIN_TAG_ROOT_ENVELOPE = 0x03;
const VALUE_TAG_BYTES = 0x00;

function bytesToHex(bytes) {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex) {
  const clean = String(hex || "").replace(/^0x/i, "");
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error("Invalid hexadecimal encoding");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function u16le(n) {
  return new Uint8Array([n & 0xff, (n >>> 8) & 0xff]);
}

function u32le(n) {
  return new Uint8Array([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]);
}

function concatBytes(parts) {
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

async function sha256(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return new Uint8Array(digest);
}

export async function buildReceiptProof({
  keyUtf8,
  receiptPayload,
  blockNum = 1,
  producer = "local",
  anchored = false,
  redactValue = false,
}) {
  const enc = new TextEncoder();
  const keyBytes = enc.encode(keyUtf8);
  const valueBytes = enc.encode(JSON.stringify(receiptPayload));
  const entryHash = await sha256(
    concatBytes([new Uint8Array([DOMAIN_TAG_ENTRY]), u32le(keyBytes.length), keyBytes, new Uint8Array([VALUE_TAG_BYTES]), u32le(valueBytes.length), valueBytes]),
  );
  const rootHash = await sha256(
    concatBytes([new Uint8Array([DOMAIN_TAG_ROOT_ENVELOPE]), u16le(keyBytes.length), keyBytes, entryHash]),
  );
  const keyHex = bytesToHex(keyBytes);
  const stateRoot = bytesToHex(rootHash);
  const blockId = bytesToHex(await sha256(concatBytes([rootHash, keyBytes])));
  const redact = Boolean(redactValue);
  return {
    version: PROOF_VERSION,
    db: "service",
    keyHex,
    valueTag: VALUE_TAG_BYTES,
    valueHex: redact ? "" : bytesToHex(valueBytes),
    ...(redact ? { valueRedacted: true, entryHash: bytesToHex(entryHash) } : {}),
    anchor: { blockNum, blockId, producer, stateRoot, headerSignature: "", anchored },
    proof: { isInclusion: true, emptyTree: false, singleEntry: true, targetKeyHex: keyHex, rootPrefixHex: keyHex, steps: [] },
  };
}

export async function verifyReceiptProof(bundle) {
  try {
    if (!bundle || bundle.version !== PROOF_VERSION) {
      return { valid: false, reason: "Unsupported proof version" };
    }
    if (!bundle.proof?.isInclusion || !bundle.proof?.singleEntry || bundle.proof?.emptyTree) {
      return { valid: false, reason: "Expected single-entry inclusion receipt proof" };
    }
    const keyBytes = hexToBytes(bundle.proof.targetKeyHex || bundle.keyHex);
    const rootPrefix = hexToBytes(bundle.proof.rootPrefixHex || "");
    if (bytesToHex(keyBytes) !== bytesToHex(rootPrefix)) {
      return { valid: false, reason: "rootPrefixHex mismatch" };
    }
    let entryHash;
    if (bundle.valueRedacted) {
      if ((bundle.valueHex ?? "") !== "") {
        return { valid: false, reason: "Redacted proof must have empty valueHex" };
      }
      if (!bundle.entryHash) {
        return { valid: false, reason: "Redacted proof requires entryHash" };
      }
      entryHash = hexToBytes(bundle.entryHash);
      if (entryHash.length !== 32 || /^0+$/.test(bytesToHex(entryHash))) {
        return { valid: false, reason: "Redacted proof requires non-zero 32-byte entryHash" };
      }
    } else {
      const valueBytes = hexToBytes(bundle.valueHex);
      entryHash = await sha256(
        concatBytes([new Uint8Array([DOMAIN_TAG_ENTRY]), u32le(keyBytes.length), keyBytes, new Uint8Array([bundle.valueTag]), u32le(valueBytes.length), valueBytes]),
      );
    }
    const computedRoot = bytesToHex(
      await sha256(concatBytes([new Uint8Array([DOMAIN_TAG_ROOT_ENVELOPE]), u16le(keyBytes.length), keyBytes, entryHash])),
    );
    const expectedRoot = String(bundle.anchor?.stateRoot || "").replace(/^0x/i, "").toLowerCase();
    return computedRoot === expectedRoot
      ? { valid: true, stateRoot: computedRoot, blockNum: bundle.anchor.blockNum, anchored: Boolean(bundle.anchor.anchored) }
      : { valid: false, reason: "Root hash mismatch — receipt tampered" };
  } catch (err) {
    return { valid: false, reason: err instanceof Error ? err.message : String(err) };
  }
}
