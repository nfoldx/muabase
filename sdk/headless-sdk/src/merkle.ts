/**
 * Zero-dependency WebCrypto `veritrie.*` proof codecs (`state_proof.v1`, `range_proof.v1`, `diff_proof.v1`).
 * Cryptographically mirrors `tools/verify-merkle-proof.mjs` and
 * `libraries/veritrie/src/merkle_verify.cpp` (domain tags 0x01 / 0x02 / 0x03).
 */

export const VERITRIE_STATE_PROOF_VERSION = "veritrie.state_proof.v1";
export const VERITRIE_RANGE_PROOF_VERSION = "veritrie.range_proof.v1";
export const VERITRIE_DIFF_PROOF_VERSION = "veritrie.diff_proof.v1";

const DOMAIN_TAG_ENTRY = 0x01;
const DOMAIN_TAG_SPLIT_CORE = 0x02;
const DOMAIN_TAG_ROOT_ENVELOPE = 0x03;
const VALUE_TAG_BYTES = 0x00;

export interface VeriTrieMerkleSibling {
  branchByte: number;
  isLeaf: boolean;
  edgePrefixHex: string;
  coreHash: string;
}

export interface VeriTrieMerkleStep {
  edgePrefixHex: string;
  hasTerminal: boolean;
  terminalHash: string;
  siblings: VeriTrieMerkleSibling[];
}

export interface AnchorVerificationOptions {
  minBlockNum?: number;
  expectedProducer?: string;
  requireSignature?: boolean;
  publicKey?: CryptoKey;
}

export interface VeriTrieStateProofBundle {
  version: typeof VERITRIE_STATE_PROOF_VERSION;
  db: string;
  keyHex: string;
  valueTag: number;
  valueHex: string;
  valueRedacted?: boolean;
  entryHash?: string;
  anchor: {
    blockNum: number;
    blockId: string;
    producer: string;
    stateRoot: string;
    headerSignature: string;
    anchored: boolean;
  };
  proof: {
    isInclusion: boolean;
    emptyTree: boolean;
    singleEntry: boolean;
    targetKeyHex: string;
    rootPrefixHex: string;
    steps: VeriTrieMerkleStep[];
  };
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/^0x/i, "");
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error(`Invalid hex string: '${hex}'`);
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function u16le(n: number): Uint8Array {
  const buf = new Uint8Array(2);
  buf[0] = n & 0xff;
  buf[1] = (n >>> 8) & 0xff;
  return buf;
}

function u32le(n: number): Uint8Array {
  const buf = new Uint8Array(4);
  buf[0] = n & 0xff;
  buf[1] = (n >>> 8) & 0xff;
  buf[2] = (n >>> 16) & 0xff;
  buf[3] = (n >>> 24) & 0xff;
  return buf;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function sha256Bytes(data: Uint8Array): Promise<Uint8Array> {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    data as unknown as BufferSource,
  );
  return new Uint8Array(digest);
}

export async function hashVeriTrieEntry(
  keyBytes: Uint8Array,
  valueTag: number,
  valueBytes: Uint8Array,
): Promise<Uint8Array> {
  const payload = concatBytes([
    new Uint8Array([DOMAIN_TAG_ENTRY]),
    u32le(keyBytes.length),
    keyBytes,
    new Uint8Array([valueTag]),
    u32le(valueBytes.length),
    valueBytes,
  ]);
  return sha256Bytes(payload);
}

export async function hashVeriTrieRootEnvelope(
  rootPrefix: Uint8Array,
  coreHash: Uint8Array,
): Promise<Uint8Array> {
  const payload = concatBytes([
    new Uint8Array([DOMAIN_TAG_ROOT_ENVELOPE]),
    u16le(rootPrefix.length),
    rootPrefix,
    coreHash,
  ]);
  return sha256Bytes(payload);
}

export async function hashVeriTrieSplitCore(
  hasTerminal: boolean,
  terminalHash: Uint8Array,
  children: Array<{ branchByte: number; isLeaf: boolean; edgePrefix: Uint8Array; coreHash: Uint8Array }>,
): Promise<Uint8Array> {
  const parts: Uint8Array[] = [
    new Uint8Array([DOMAIN_TAG_SPLIT_CORE, hasTerminal ? 1 : 0]),
  ];
  if (hasTerminal) parts.push(terminalHash);
  parts.push(u16le(children.length));
  for (const c of children) {
    parts.push(new Uint8Array([c.isLeaf ? 1 : 0, c.branchByte]));
    parts.push(u16le(c.edgePrefix.length));
    if (c.edgePrefix.length > 0) parts.push(c.edgePrefix);
    parts.push(c.coreHash);
  }
  return sha256Bytes(concatBytes(parts));
}

export async function verifyAnchorHeaderAsync(
  anchor: VeriTrieStateProofBundle["anchor"],
  options: AnchorVerificationOptions = {},
): Promise<{ valid: boolean; reason?: string }> {
  if (!anchor || !Number.isInteger(anchor.blockNum) || anchor.blockNum < 0) {
    return { valid: false, reason: "Invalid anchor.blockNum" };
  }
  if (options.minBlockNum !== undefined && anchor.blockNum < options.minBlockNum) {
    return {
      valid: false,
      reason: `Non-monotonic blockNum rollback: got ${anchor.blockNum}, expected >= ${options.minBlockNum}`,
    };
  }
  if (options.expectedProducer && anchor.producer !== options.expectedProducer) {
    return { valid: false, reason: `Anchor producer mismatch: ${anchor.producer}` };
  }
  if (options.requireSignature || options.publicKey) {
    const rawSig = (anchor.headerSignature ?? "").trim();
    if (!rawSig) {
      return { valid: false, reason: "Missing required anchor.headerSignature" };
    }
    if (options.publicKey) {
      const payload = new TextEncoder().encode(
        `muabase.header.v1:${anchor.blockNum}:${anchor.blockId.toLowerCase()}:${anchor.producer}:${anchor.stateRoot.replace(/^0x/i, "").toLowerCase()}`,
      );
      const sigBytes = hexToBytes(rawSig);
      const alg = options.publicKey.algorithm.name === "ECDSA"
        ? { name: "ECDSA", hash: "SHA-256" }
        : options.publicKey.algorithm.name;
      const ok = await globalThis.crypto.subtle.verify(
        alg,
        options.publicKey,
        sigBytes as unknown as BufferSource,
        payload as unknown as BufferSource,
      );
      if (!ok) {
        return { valid: false, reason: "Invalid cryptographic anchor.headerSignature" };
      }
    }
  }
  return { valid: true };
}

/**
 * Full multi-step `veritrie.state_proof.v1` verifier (single-entry, multi-step leaf/terminal,
 * Private-Edge `valueRedacted`, plus optional `headerSignature` & monotonic `blockNum` checks).
 */
export async function verifyStateProof(
  bundle: VeriTrieStateProofBundle,
  options: AnchorVerificationOptions = {},
): Promise<{ valid: boolean; reason?: string; stateRoot?: string; blockNum?: number }> {
  try {
    if (!bundle || bundle.version !== VERITRIE_STATE_PROOF_VERSION) {
      return { valid: false, reason: "Unsupported proof version" };
    }
    const headerCheck = await verifyAnchorHeaderAsync(bundle.anchor, options);
    if (!headerCheck.valid) return headerCheck;
    if (bundle.proof.singleEntry) {
      const single = await verifySingleEntryReceiptProof(bundle);
      return single.valid ? { ...single, blockNum: bundle.anchor.blockNum } : single;
    }
    if (!bundle.proof.isInclusion || bundle.proof.emptyTree || !bundle.proof.steps?.length) {
      return { valid: false, reason: "Invalid multi-step inclusion proof structure" };
    }
    const keyBytes = hexToBytes(bundle.proof.targetKeyHex ?? bundle.keyHex);
    const entryHash = bundle.valueRedacted
      ? hexToBytes(bundle.entryHash ?? "")
      : await hashVeriTrieEntry(keyBytes, bundle.valueTag ?? 0, hexToBytes(bundle.valueHex ?? ""));
    if (entryHash.length !== 32) {
      return { valid: false, reason: "Invalid entryHash length" };
    }

    const steps = bundle.proof.steps.map((s) => ({
      edgePrefix: hexToBytes(s.edgePrefixHex),
      hasTerminal: Boolean(s.hasTerminal),
      terminalHash: hexToBytes(s.terminalHash),
      siblings: (s.siblings ?? []).map((sib) => ({
        branchByte: sib.branchByte,
        isLeaf: Boolean(sib.isLeaf),
        edgePrefix: hexToBytes(sib.edgePrefixHex),
        coreHash: hexToBytes(sib.coreHash),
      })),
    }));

    const splitPositions: number[] = [];
    let depth = 0;
    for (let i = 0; i < steps.length; i++) {
      splitPositions.push(depth + steps[i].edgePrefix.length);
      if (i + 1 < steps.length) depth = splitPositions[i] + 1;
    }

    const lastIdx = steps.length - 1;
    const lastStep = steps[lastIdx];
    const lastSplit = splitPositions[lastIdx];
    let curCore: Uint8Array;
    if (keyBytes.length === lastSplit) {
      if (!lastStep.hasTerminal) return { valid: false, reason: "Terminal flag false at key end" };
      curCore = await hashVeriTrieSplitCore(true, entryHash, lastStep.siblings);
    } else {
      const leafBranch = keyBytes[lastSplit];
      const leafEdge = keyBytes.subarray(lastSplit + 1);
      const merged = [
        ...lastStep.siblings,
        { branchByte: leafBranch, isLeaf: true, edgePrefix: leafEdge, coreHash: entryHash },
      ].sort((a, b) => a.branchByte - b.branchByte);
      curCore = await hashVeriTrieSplitCore(lastStep.hasTerminal, lastStep.terminalHash, merged);
    }

    for (let idx = steps.length - 1; idx > 0; idx--) {
      const i = idx - 1;
      const step = steps[i];
      const b = keyBytes[splitPositions[i]];
      const merged = [
        ...step.siblings,
        { branchByte: b, isLeaf: false, edgePrefix: steps[i + 1].edgePrefix, coreHash: curCore },
      ].sort((a, b) => a.branchByte - b.branchByte);
      curCore = await hashVeriTrieSplitCore(step.hasTerminal, step.terminalHash, merged);
    }

    const computedRoot = bytesToHex(await hashVeriTrieRootEnvelope(steps[0].edgePrefix, curCore));
    const expectedRoot = bundle.anchor.stateRoot.replace(/^0x/i, "").toLowerCase();
    return computedRoot === expectedRoot
      ? { valid: true, stateRoot: computedRoot, blockNum: bundle.anchor.blockNum }
      : { valid: false, reason: "Computed multi-step stateRoot mismatch" };
  } catch (err) {
    return { valid: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Builds a deterministic, offline-verifiable single-entry `veritrie.state_proof.v1` receipt proof
 * compatible with `node tools/verify-merkle-proof.mjs`.
 * Set `redactValue: true` to emit a Private-Edge commitment-only proof withholding raw `valueHex`.
 */
export async function buildSingleEntryReceiptProof(params: {
  keyUtf8: string;
  receiptPayload: Record<string, unknown>;
  blockNum?: number;
  producer?: string;
  anchored?: boolean;
  redactValue?: boolean;
}): Promise<VeriTrieStateProofBundle> {
  const enc = new TextEncoder();
  const keyBytes = enc.encode(params.keyUtf8);
  const valueBytes = enc.encode(JSON.stringify(params.receiptPayload));
  const entryHash = await hashVeriTrieEntry(keyBytes, VALUE_TAG_BYTES, valueBytes);
  const rootHash = await hashVeriTrieRootEnvelope(keyBytes, entryHash);
  const stateRootHex = bytesToHex(rootHash);
  const blockIdHex = bytesToHex(await sha256Bytes(concatBytes([rootHash, keyBytes])));
  const keyHex = bytesToHex(keyBytes);
  const redact = Boolean(params.redactValue);

  return {
    version: VERITRIE_STATE_PROOF_VERSION,
    db: "service",
    keyHex,
    valueTag: VALUE_TAG_BYTES,
    valueHex: redact ? "" : bytesToHex(valueBytes),
    ...(redact ? { valueRedacted: true, entryHash: bytesToHex(entryHash) } : {}),
    anchor: {
      blockNum: params.blockNum ?? 1,
      blockId: blockIdHex,
      producer: params.producer ?? "local",
      stateRoot: stateRootHex,
      headerSignature: "",
      anchored: params.anchored ?? false,
    },
    proof: {
      isInclusion: true,
      emptyTree: false,
      singleEntry: true,
      targetKeyHex: keyHex,
      rootPrefixHex: keyHex,
      steps: [],
    },
  };
}

/**
 * Verifies a single-entry `veritrie.state_proof.v1` receipt proof locally via WebCrypto SHA-256.
 * Supports both full-value proofs and Private-Edge commitment-only (`valueRedacted: true`) proofs.
 */
export async function verifySingleEntryReceiptProof(
  bundle: VeriTrieStateProofBundle,
): Promise<{ valid: boolean; reason?: string; stateRoot?: string }> {
  try {
    if (!bundle || bundle.version !== VERITRIE_STATE_PROOF_VERSION) {
      return { valid: false, reason: "Unsupported proof version" };
    }
    if (!bundle.proof?.isInclusion || !bundle.proof?.singleEntry || bundle.proof?.emptyTree) {
      return {
        valid: false,
        reason: "Only single-entry inclusion receipts are supported by lightweight verifier",
      };
    }
    const keyBytes = hexToBytes(bundle.proof.targetKeyHex ?? bundle.keyHex);
    const rootPrefix = hexToBytes(bundle.proof.rootPrefixHex ?? "");
    if (bytesToHex(keyBytes) !== bytesToHex(rootPrefix)) {
      return { valid: false, reason: "rootPrefixHex does not match targetKeyHex" };
    }
    let entryHash: Uint8Array;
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
      entryHash = await hashVeriTrieEntry(keyBytes, bundle.valueTag, valueBytes);
    }
    const computedRoot = bytesToHex(await hashVeriTrieRootEnvelope(keyBytes, entryHash));
    const expectedRoot = bundle.anchor.stateRoot.replace(/^0x/i, "").toLowerCase();
    return computedRoot === expectedRoot
      ? { valid: true, stateRoot: computedRoot }
      : { valid: false, reason: "Computed stateRoot does not match anchor.stateRoot" };
  } catch (err) {
    return { valid: false, reason: err instanceof Error ? err.message : String(err) };
  }
}
