#!/usr/bin/env node
// Zero-dependency offline verifier for VeriTrie JSON proofs:
//   - veritrie.state_proof.v1 (full & Private-Edge valueRedacted commitments)
//   - veritrie.range_proof.v1 (omission-resistant ordered range completeness)
//   - veritrie.diff_proof.v1  (sparse skeleton state-transition pre_root -> post_root)
// Cryptographically mirrors libraries/veritrie/src/merkle_verify.cpp and detail/merkle_hash.hpp (domain tags 0x01/0x02/0x03).

import { createHash, verify as cryptoVerify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs as nodeParseArgs } from 'node:util';

export const PROOF_VERSION = 'veritrie.state_proof.v1';
export const RANGE_PROOF_VERSION = 'veritrie.range_proof.v1';
export const DIFF_PROOF_VERSION = 'veritrie.diff_proof.v1';

const DOMAIN_TAG_ENTRY = 0x01;
const DOMAIN_TAG_SPLIT_CORE = 0x02;
const DOMAIN_TAG_ROOT_ENVELOPE = 0x03;
const ZERO_HASH = Buffer.alloc(32, 0);

export function hexToBytes(hex) {
  if (typeof hex !== 'string') throw new Error('Expected hex string');
  const clean = hex.startsWith('0x') || hex.startsWith('0X') ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error(`Invalid hex string: ${hex}`);
  }
  return Buffer.from(clean, 'hex');
}

export function hexToChecksum(hex) {
  const buf = hexToBytes(hex);
  if (buf.length !== 32) throw new Error(`Expected 32-byte digest, got ${buf.length}`);
  return buf;
}

function assertByte(value, label) {
  if (!Number.isInteger(value) || value < 0 || value > 255) {
    throw new Error(`${label} must be an integer in [0, 255], got ${value}`);
  }
  return value;
}

function u16le(n) {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n, 0);
  return b;
}

function u32le(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n, 0);
  return b;
}

function bytesEqual(a, b) {
  return a.length === b.length && Buffer.compare(a, b) === 0;
}

function startsWith(buf, prefix) {
  return buf.length >= prefix.length && Buffer.compare(buf.subarray(0, prefix.length), prefix) === 0;
}

function keySuccessor(k) {
  return Buffer.concat([k, Buffer.from([0x00])]);
}

function leafOutsideRange(key, lower, upper) {
  if (Buffer.compare(key, lower) < 0) return true;
  if (upper.length > 0 && Buffer.compare(key, upper) >= 0) return true;
  return false;
}

function subtreeOutsideRange(prefix, lower, upper) {
  if (Buffer.compare(prefix, lower) < 0 && !startsWith(lower, prefix)) return true;
  if (upper.length > 0 && Buffer.compare(prefix, upper) >= 0) return true;
  return false;
}

export function hashEntry(key, tag, value) {
  assertByte(tag, 'valueTag');
  const h = createHash('sha256');
  h.update(Buffer.from([DOMAIN_TAG_ENTRY]));
  h.update(u32le(key.length));
  if (key.length > 0) h.update(key);
  h.update(Buffer.from([tag]));
  h.update(u32le(value.length));
  if (value.length > 0) h.update(value);
  return h.digest();
}

function hashSplitCore(hasTerminal, terminalHash, children) {
  const h = createHash('sha256');
  h.update(Buffer.from([DOMAIN_TAG_SPLIT_CORE]));
  h.update(Buffer.from([hasTerminal ? 1 : 0]));
  if (hasTerminal) h.update(terminalHash);
  h.update(u16le(children.length));
  for (const c of children) {
    h.update(Buffer.from([c.isLeaf ? 1 : 0, c.branchByte]));
    h.update(u16le(c.edgePrefix.length));
    if (c.edgePrefix.length > 0) h.update(c.edgePrefix);
    h.update(c.coreHash);
  }
  return h.digest();
}

export function hashRootEnvelope(rootPrefix, coreHash) {
  const h = createHash('sha256');
  h.update(Buffer.from([DOMAIN_TAG_ROOT_ENVELOPE]));
  h.update(u16le(rootPrefix.length));
  if (rootPrefix.length > 0) h.update(rootPrefix);
  h.update(coreHash);
  return h.digest();
}

function strictlySortedSiblings(sibs) {
  for (let i = 1; i < sibs.length; i++) {
    if (sibs[i - 1].branchByte >= sibs[i].branchByte) return false;
  }
  return true;
}

function insertSiblingSorted(sibs, extra) {
  const out = [];
  let inserted = false;
  for (const s of sibs) {
    if (s.branchByte === extra.branchByte) return null;
    if (!inserted && extra.branchByte < s.branchByte) {
      out.push(extra);
      inserted = true;
    }
    out.push(s);
  }
  if (!inserted) out.push(extra);
  return out;
}

function decodeSibling(s) {
  if (!s || typeof s !== 'object') throw new Error('Invalid proof sibling');
  return {
    branchByte: assertByte(s.branchByte, 'sibling.branchByte'),
    isLeaf: Boolean(s.isLeaf),
    edgePrefix: hexToBytes(s.edgePrefixHex),
    coreHash: hexToChecksum(s.coreHash),
  };
}

function decodeStep(step) {
  if (!step || typeof step !== 'object') throw new Error('Invalid proof step');
  if (step.siblings !== undefined && !Array.isArray(step.siblings)) {
    throw new Error('Proof step siblings must be an array');
  }
  return {
    edgePrefix: hexToBytes(step.edgePrefixHex),
    hasTerminal: Boolean(step.hasTerminal),
    terminalHash: hexToChecksum(step.terminalHash),
    siblings: (step.siblings || []).map(decodeSibling),
  };
}

/**
 * Shared bottom-up fold over split nodes from leaf/terminal split back to the root envelope.
 * Mirrors `fold_proof_to_root` in `libraries/veritrie/src/merkle_verify.cpp`.
 */
function foldSplitPath(steps, splitPositions, targetKey, bottomCore) {
  let curCore = bottomCore;
  for (let idx = steps.length - 1; idx > 0; idx--) {
    const i = idx - 1;
    const step = steps[i];
    const b = targetKey[splitPositions[i]];
    const merged = insertSiblingSorted(step.siblings, {
      branchByte: b,
      isLeaf: false,
      edgePrefix: steps[i + 1].edgePrefix,
      coreHash: curCore,
    });
    if (!merged || (!step.hasTerminal && merged.length < 2)) {
      return null;
    }
    curCore = hashSplitCore(step.hasTerminal, step.terminalHash, merged);
  }
  return hashRootEnvelope(steps[0].edgePrefix, curCore);
}

function verifyInclusionByDigest({ bundle, proof, steps, targetKey, entryHash, expectedRoot, modeLabel = 'inclusion' }) {
  if (proof.emptyTree || bytesEqual(expectedRoot, ZERO_HASH)) {
    return { valid: false, reason: 'Inclusion proof cannot match empty root' };
  }

  if (proof.singleEntry) {
    const rootPrefix = hexToBytes(proof.rootPrefixHex ?? '');
    if (steps.length !== 0 || !bytesEqual(rootPrefix, targetKey)) {
      return { valid: false, reason: 'Invalid single-entry inclusion metadata' };
    }
    const computed = hashRootEnvelope(targetKey, entryHash);
    return bytesEqual(computed, expectedRoot)
      ? { valid: true, mode: modeLabel, blockNum: bundle.anchor.blockNum, stateRoot: bundle.anchor.stateRoot }
      : { valid: false, reason: 'Single-entry root mismatch' };
  }

  if (steps.length === 0) return { valid: false, reason: 'Missing proof steps' };

  const k = steps.length;
  const splitPositions = new Array(k).fill(0);
  let depth = 0;
  for (let i = 0; i < k; i++) {
    const step = steps[i];
    if (!strictlySortedSiblings(step.siblings)) return { valid: false, reason: 'Unsorted siblings' };
    if (targetKey.length < depth + step.edgePrefix.length || !startsWith(targetKey.subarray(depth), step.edgePrefix)) {
      return { valid: false, reason: 'Key prefix mismatch along proof path' };
    }
    splitPositions[i] = depth + step.edgePrefix.length;
    if (i + 1 < k) {
      if (targetKey.length <= splitPositions[i]) return { valid: false, reason: 'Key truncated before leaf' };
      depth = splitPositions[i] + 1;
    }
  }

  let bottomCore;
  const last = steps[k - 1];
  const lastSplit = splitPositions[k - 1];
  if (targetKey.length === lastSplit) {
    if (!last.hasTerminal || last.siblings.length === 0) {
      return { valid: false, reason: 'Invalid terminal split node' };
    }
    bottomCore = hashSplitCore(true, entryHash, last.siblings);
  } else {
    if (!last.hasTerminal && last.siblings.length === 0) {
      return { valid: false, reason: 'Degenerate split node' };
    }
    const b = targetKey[lastSplit];
    const rem = targetKey.subarray(lastSplit + 1);
    const merged = insertSiblingSorted(last.siblings, {
      branchByte: b,
      isLeaf: true,
      edgePrefix: rem,
      coreHash: entryHash,
    });
    if (!merged) return { valid: false, reason: 'Duplicate branch byte at leaf step' };
    bottomCore = hashSplitCore(last.hasTerminal, last.terminalHash, merged);
  }

  const computed = foldSplitPath(steps, splitPositions, targetKey, bottomCore);
  if (!computed) return { valid: false, reason: 'Invalid internal split node fold' };

  return bytesEqual(computed, expectedRoot)
    ? { valid: true, mode: modeLabel, blockNum: bundle.anchor.blockNum, stateRoot: bundle.anchor.stateRoot }
    : { valid: false, reason: 'Computed root does not match anchored stateRoot' };
}

function verifyNonInclusionProof({ bundle, proof, steps, targetKey, expectedRoot }) {
  if (proof.emptyTree) {
    const ok = steps.length === 0 && !proof.singleEntry && bytesEqual(expectedRoot, ZERO_HASH);
    return ok
      ? { valid: true, mode: 'non-inclusion', blockNum: bundle.anchor.blockNum, stateRoot: bundle.anchor.stateRoot }
      : { valid: false, reason: 'Empty-tree non-inclusion mismatch' };
  }
  if (bytesEqual(expectedRoot, ZERO_HASH)) return { valid: false, reason: 'Non-empty proof against zero root' };

  if (proof.singleEntry) {
    const witnessKey = hexToBytes(proof.witnessKeyHex ?? '');
    const witnessCoreHash = hexToChecksum(proof.witnessCoreHash);
    if (steps.length !== 0 || bytesEqual(witnessKey, targetKey)) {
      return { valid: false, reason: 'Invalid single-entry non-inclusion witness' };
    }
    const computed = hashRootEnvelope(witnessKey, witnessCoreHash);
    return bytesEqual(computed, expectedRoot)
      ? { valid: true, mode: 'non-inclusion', blockNum: bundle.anchor.blockNum, stateRoot: bundle.anchor.stateRoot }
      : { valid: false, reason: 'Single-entry witness root mismatch' };
  }

  if (steps.length === 0) return { valid: false, reason: 'Missing non-inclusion proof steps' };

  const k = steps.length;
  const splitPositions = new Array(k).fill(0);
  let depth = 0;
  for (let i = 0; i + 1 < k; i++) {
    const step = steps[i];
    if (!strictlySortedSiblings(step.siblings)) return { valid: false, reason: 'Unsorted siblings' };
    if (targetKey.length <= depth + step.edgePrefix.length || !startsWith(targetKey.subarray(depth), step.edgePrefix)) {
      return { valid: false, reason: 'Prefix mismatch in non-inclusion path' };
    }
    splitPositions[i] = depth + step.edgePrefix.length;
    depth = splitPositions[i] + 1;
  }

  const last = steps[k - 1];
  if (!strictlySortedSiblings(last.siblings)) return { valid: false, reason: 'Unsorted final siblings' };
  if ((last.hasTerminal && last.siblings.length === 0) || (!last.hasTerminal && last.siblings.length < 2)) {
    return { valid: false, reason: 'Invalid final split node cardinality' };
  }

  const splitPos = depth + last.edgePrefix.length;
  const pfxMatches = targetKey.length >= splitPos && startsWith(targetKey.subarray(depth), last.edgePrefix);
  let provenAbsent = false;
  if (!pfxMatches) {
    provenAbsent = true;
  } else if (targetKey.length === splitPos) {
    provenAbsent = !last.hasTerminal;
  } else {
    const b = targetKey[splitPos];
    const sib = last.siblings.find((s) => s.branchByte === b);
    if (!sib) {
      provenAbsent = true;
    } else if (sib.isLeaf) {
      const rem = targetKey.subarray(splitPos + 1);
      provenAbsent = !bytesEqual(rem, sib.edgePrefix);
    }
  }
  if (!provenAbsent) return { valid: false, reason: 'Final split node does not prove absence' };

  const bottomCore = hashSplitCore(last.hasTerminal, last.terminalHash, last.siblings);
  const computed = foldSplitPath(steps, splitPositions, targetKey, bottomCore);
  if (!computed) return { valid: false, reason: 'Invalid non-inclusion internal fold' };

  return bytesEqual(computed, expectedRoot)
    ? { valid: true, mode: 'non-inclusion', blockNum: bundle.anchor.blockNum, stateRoot: bundle.anchor.stateRoot }
    : { valid: false, reason: 'Computed non-inclusion root mismatch' };
}

function summarizeCanonicalDigests(slice, depth) {
  if (slice.length === 1) {
    const e = slice[0];
    return {
      count: 1,
      edgePrefix: e.key.subarray(depth),
      coreHash: e.entryHash,
    };
  }
  const firstK = slice[0].key;
  const lastK = slice[slice.length - 1].key;
  const maxLcp = Math.min(firstK.length, lastK.length);
  let lcp = 0;
  while (depth + lcp < maxLcp && firstK[depth + lcp] === lastK[depth + lcp]) lcp++;

  const splitPos = depth + lcp;
  let hasTerminal = false;
  let termHash = ZERO_HASH;
  let idx = 0;
  if (slice[0].key.length === splitPos) {
    hasTerminal = true;
    termHash = slice[0].entryHash;
    idx = 1;
  }

  const children = [];
  while (idx < slice.length) {
    const b = slice[idx].key[splitPos];
    const start = idx;
    while (idx < slice.length && slice[idx].key[splitPos] === b) idx++;
    const csum = summarizeCanonicalDigests(slice.slice(start, idx), splitPos + 1);
    children.push({
      branchByte: b,
      isLeaf: csum.count === 1,
      edgePrefix: csum.edgePrefix,
      coreHash: csum.coreHash,
    });
  }

  return {
    count: slice.length,
    edgePrefix: firstK.subarray(depth, splitPos),
    coreHash: hashSplitCore(hasTerminal, termHash, children),
  };
}

function decodeRangeNode(raw, depth = 0) {
  if (depth > 512) throw new Error('RangeProofNode recursion limit exceeded');
  if (!raw || typeof raw !== 'object') throw new Error('Invalid RangeProofNode');
  return {
    edgePrefix: hexToBytes(raw.edgePrefixHex),
    hasPrunedTerminal: Boolean(raw.hasPrunedTerminal),
    prunedTerminalHash: hexToChecksum(raw.prunedTerminalHash),
    prunedSiblings: (raw.prunedSiblings || []).map(decodeSibling),
    expandedChildren: (raw.expandedChildren || []).map((c) => {
      if (!c || typeof c !== 'object') throw new Error('Invalid expanded child');
      return {
        branchByte: assertByte(c.branchByte, 'expandedChild.branchByte'),
        node: decodeRangeNode(c.node, depth + 1),
      };
    }),
  };
}

function verifyRangeNode(node, depth, prefixBuf, slice, lower, upperEff) {
  if (!strictlySortedSiblings(node.prunedSiblings)) return null;
  for (let i = 1; i < node.expandedChildren.length; i++) {
    if (node.expandedChildren[i - 1].branchByte >= node.expandedChildren[i].branchByte) return null;
  }

  const p = Buffer.concat([prefixBuf, node.edgePrefix]);
  const splitPos = p.length;
  for (const e of slice) {
    if (e.key.length < splitPos || !startsWith(e.key.subarray(depth), node.edgePrefix)) return null;
  }

  let hasTerminal = false;
  let termHash = ZERO_HASH;
  let sIdx = 0;

  if (slice.length > 0 && slice[0].key.length === splitPos) {
    if (node.hasPrunedTerminal) return null;
    hasTerminal = true;
    termHash = slice[0].entryHash;
    sIdx = 1;
  } else if (node.hasPrunedTerminal) {
    if (!leafOutsideRange(p, lower, upperEff)) return null;
    hasTerminal = true;
    termHash = node.prunedTerminalHash;
  }

  const allChildren = [];
  let pIdx = 0;
  let eIdx = 0;

  while (pIdx < node.prunedSiblings.length || eIdx < node.expandedChildren.length || sIdx < slice.length) {
    let minB = 256;
    if (pIdx < node.prunedSiblings.length) minB = Math.min(minB, node.prunedSiblings[pIdx].branchByte);
    if (eIdx < node.expandedChildren.length) minB = Math.min(minB, node.expandedChildren[eIdx].branchByte);
    if (sIdx < slice.length) minB = Math.min(minB, slice[sIdx].key[splitPos]);

    const hasP = pIdx < node.prunedSiblings.length && node.prunedSiblings[pIdx].branchByte === minB;
    const hasE = eIdx < node.expandedChildren.length && node.expandedChildren[eIdx].branchByte === minB;

    if (hasP) {
      const hasS = sIdx < slice.length && slice[sIdx].key[splitPos] === minB;
      if (hasE || hasS) return null;
      const sib = node.prunedSiblings[pIdx++];
      const kChild = Buffer.concat([p, Buffer.from([minB]), sib.edgePrefix]);
      const outside = sib.isLeaf
        ? leafOutsideRange(kChild, lower, upperEff)
        : subtreeOutsideRange(kChild, lower, upperEff);
      if (!outside) return null;
      allChildren.push(sib);
      continue;
    }

    const sStart = sIdx;
    while (sIdx < slice.length && slice[sIdx].key[splitPos] === minB) sIdx++;
    const childSlice = slice.slice(sStart, sIdx);

    if (hasE) {
      const childRes = verifyRangeNode(
        node.expandedChildren[eIdx].node,
        splitPos + 1,
        Buffer.concat([p, Buffer.from([minB])]),
        childSlice,
        lower,
        upperEff,
      );
      if (!childRes || childRes.branchCardinality < 2) return null;
      allChildren.push({
        branchByte: minB,
        isLeaf: false,
        edgePrefix: childRes.edgePrefix,
        coreHash: childRes.coreHash,
      });
      eIdx++;
    } else {
      const csum = summarizeCanonicalDigests(childSlice, splitPos + 1);
      allChildren.push({
        branchByte: minB,
        isLeaf: csum.count === 1,
        edgePrefix: csum.edgePrefix,
        coreHash: csum.coreHash,
      });
    }
  }

  const deg = (hasTerminal ? 1 : 0) + allChildren.length;
  if (deg < 2 || !strictlySortedSiblings(allChildren)) return null;

  return {
    branchCardinality: deg,
    edgePrefix: node.edgePrefix,
    coreHash: hashSplitCore(hasTerminal, termHash, allChildren),
  };
}

export function verifyRangeProof(bundle, options = {}) {
  try {
    if (!bundle || typeof bundle !== 'object' || bundle.version !== RANGE_PROOF_VERSION) {
      return { valid: false, reason: 'Unsupported or missing range proof version' };
    }
    if (!bundle.anchor || !bundle.proof) {
      return { valid: false, reason: 'Missing anchor or proof object' };
    }
    const anchorRoot = hexToChecksum(bundle.anchor.stateRoot);
    const expectedRoot = options.expectedRoot ? hexToChecksum(options.expectedRoot) : anchorRoot;
    if (options.expectedRoot && !bytesEqual(expectedRoot, anchorRoot)) {
      return { valid: false, reason: 'Anchor stateRoot does not match expectedRoot' };
    }

    const p = bundle.proof;
    const lowerKey = hexToBytes(p.lowerKeyHex ?? '');
    const upperKey = hexToBytes(p.upperKeyHex ?? '');
    if (upperKey.length > 0 && Buffer.compare(lowerKey, upperKey) >= 0) {
      return { valid: false, reason: 'Range lowerKey must be strictly < upperKey' };
    }

    const limit = p.limit ?? 0;
    if (!Number.isInteger(limit) || limit < 0) {
      return { valid: false, reason: 'Invalid range proof limit' };
    }

    const modeCount =
      (p.emptyTree ? 1 : 0) +
      (p.singleEntry ? 1 : 0) +
      (p.prunedRoot ? 1 : 0) +
      (p.rootNode !== null && p.rootNode !== undefined ? 1 : 0);
    if (modeCount !== 1) {
      return { valid: false, reason: 'Range proof must specify exactly one root mode' };
    }

    if (!Array.isArray(p.entries)) return { valid: false, reason: 'Range proof entries must be an array' };
    const verifiedDigests = [];
    let prevKey = null;
    for (const rawE of p.entries) {
      const key = hexToBytes(rawE.keyHex);
      const tag = rawE.valueTag === undefined ? 0 : rawE.valueTag;
      if (tag !== 0 && tag !== 1) return { valid: false, reason: `Invalid range entry valueTag: ${tag}` };
      if (prevKey && Buffer.compare(prevKey, key) >= 0) {
        return { valid: false, reason: 'Range entries are not strictly sorted' };
      }
      if (leafOutsideRange(key, lowerKey, upperKey)) {
        return { valid: false, reason: 'Range entry lies outside [lowerKey, upperKey)' };
      }
      const val = hexToBytes(rawE.valueHex ?? '');
      const redacted = Boolean(rawE.valueRedacted);
      let entryHash;
      if (redacted) {
        entryHash = hexToChecksum(rawE.entryHash);
        if (val.length !== 0 || bytesEqual(entryHash, ZERO_HASH)) {
          return { valid: false, reason: 'Redacted range entry requires empty valueHex and non-zero entryHash' };
        }
      } else {
        entryHash = hashEntry(key, tag, val);
      }
      verifiedDigests.push({ key, entryHash });
      prevKey = key;
    }

    const nextKey = hexToBytes(p.nextKeyHex ?? '');
    const nextEntryHash = hexToChecksum(p.nextEntryHash ?? ZERO_HASH.toString('hex'));
    let effectiveUpper;
    if (!p.hasMore) {
      if (limit > 0 && p.entries.length > limit) {
        return { valid: false, reason: 'Range entry count exceeds limit' };
      }
      if (nextKey.length !== 0 || !bytesEqual(nextEntryHash, ZERO_HASH)) {
        return { valid: false, reason: 'Unexpected pagination witness when hasMore is false' };
      }
      effectiveUpper = upperKey;
    } else {
      if (limit === 0 || p.entries.length !== limit || bytesEqual(nextEntryHash, ZERO_HASH)) {
        return { valid: false, reason: 'Invalid hasMore pagination boundary witness' };
      }
      if (Buffer.compare(prevKey, nextKey) >= 0 || (upperKey.length > 0 && Buffer.compare(nextKey, upperKey) >= 0)) {
        return { valid: false, reason: 'Pagination nextKey out of order or bounds' };
      }
      verifiedDigests.push({ key: nextKey, entryHash: nextEntryHash });
      effectiveUpper = keySuccessor(nextKey);
    }

    if (p.emptyTree) {
      return verifiedDigests.length === 0 && bytesEqual(expectedRoot, ZERO_HASH)
        ? { valid: true, mode: 'range', blockNum: bundle.anchor.blockNum, stateRoot: bundle.anchor.stateRoot, entries: 0 }
        : { valid: false, reason: 'Empty-tree range proof mismatch' };
    }
    if (bytesEqual(expectedRoot, ZERO_HASH)) {
      return { valid: false, reason: 'Non-empty range proof against zero stateRoot' };
    }

    const rootPrefix = hexToBytes(p.rootPrefixHex ?? '');
    const rootCoreHash = hexToChecksum(p.rootCoreHash ?? ZERO_HASH.toString('hex'));

    if (p.singleEntry) {
      if (verifiedDigests.length === 1) {
        if (rootPrefix.length > 0 && !bytesEqual(rootPrefix, verifiedDigests[0].key)) {
          return { valid: false, reason: 'Single-entry range rootPrefix mismatch' };
        }
        const computed = hashRootEnvelope(verifiedDigests[0].key, verifiedDigests[0].entryHash);
        return bytesEqual(computed, expectedRoot)
          ? { valid: true, mode: 'range', blockNum: bundle.anchor.blockNum, stateRoot: bundle.anchor.stateRoot, entries: p.entries.length }
          : { valid: false, reason: 'Single-entry range root mismatch' };
      }
      if (verifiedDigests.length === 0) {
        if (!leafOutsideRange(rootPrefix, lowerKey, effectiveUpper)) {
          return { valid: false, reason: 'Single-entry witness falls inside range' };
        }
        const computed = hashRootEnvelope(rootPrefix, rootCoreHash);
        return bytesEqual(computed, expectedRoot)
          ? { valid: true, mode: 'range', blockNum: bundle.anchor.blockNum, stateRoot: bundle.anchor.stateRoot, entries: 0 }
          : { valid: false, reason: 'Single-entry witness root mismatch' };
      }
      return { valid: false, reason: 'Invalid single-entry range digest count' };
    }

    if (p.prunedRoot) {
      if (verifiedDigests.length !== 0 || !subtreeOutsideRange(rootPrefix, lowerKey, effectiveUpper)) {
        return { valid: false, reason: 'Invalid prunedRoot boundary witness' };
      }
      const computed = hashRootEnvelope(rootPrefix, rootCoreHash);
      return bytesEqual(computed, expectedRoot)
        ? { valid: true, mode: 'range', blockNum: bundle.anchor.blockNum, stateRoot: bundle.anchor.stateRoot, entries: 0 }
        : { valid: false, reason: 'Pruned-root range hash mismatch' };
    }

    const decodedRoot = decodeRangeNode(p.rootNode, 0);
    const top = verifyRangeNode(decodedRoot, 0, Buffer.alloc(0), verifiedDigests, lowerKey, effectiveUpper);
    if (!top || top.branchCardinality < 2) {
      return { valid: false, reason: 'Range proof tree verification failed' };
    }
    const computed = hashRootEnvelope(top.edgePrefix, top.coreHash);
    return bytesEqual(computed, expectedRoot)
      ? {
          valid: true,
          mode: 'range',
          blockNum: bundle.anchor.blockNum,
          stateRoot: bundle.anchor.stateRoot,
          entries: p.entries.length,
          hasMore: Boolean(p.hasMore),
        }
      : { valid: false, reason: 'Computed range root does not match anchored stateRoot' };
  } catch (err) {
    return { valid: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

function decodeDiffNode(raw, depth = 0) {
  if (depth > 512) throw new Error('DiffProofNode recursion limit exceeded');
  if (!raw || typeof raw !== 'object') throw new Error('Invalid DiffProofNode');
  if (!['empty', 'leaf', 'opaque', 'split'].includes(raw.kind)) {
    throw new Error(`Invalid DiffProofNode kind: ${raw.kind}`);
  }
  return {
    kind: raw.kind,
    edgePrefix: hexToBytes(raw.edgePrefixHex ?? ''),
    coreHash: hexToChecksum(raw.coreHash ?? ZERO_HASH.toString('hex')),
    hasTerminal: Boolean(raw.hasTerminal),
    terminalHash: hexToChecksum(raw.terminalHash ?? ZERO_HASH.toString('hex')),
    children: (raw.children || []).map((c) => {
      if (!c || typeof c !== 'object') throw new Error('Invalid diff child');
      return {
        branchByte: assertByte(c.branchByte, 'diffChild.branchByte'),
        node: decodeDiffNode(c.node, depth + 1),
      };
    }),
  };
}

function hashDiffSkeletonNode(node, isRoot) {
  if (node.kind === 'empty') {
    if (!isRoot || node.edgePrefix.length !== 0 || node.hasTerminal || node.children.length !== 0) {
      return null;
    }
    return ZERO_HASH;
  }
  if (node.kind === 'leaf' || node.kind === 'opaque') {
    if (node.hasTerminal || node.children.length !== 0) return null;
    return isRoot ? hashRootEnvelope(node.edgePrefix, node.coreHash) : node.coreHash;
  }
  if (node.kind === 'split') {
    if ((node.hasTerminal ? 1 : 0) + node.children.length < 2) return null;
    const sibs = [];
    for (let i = 0; i < node.children.length; i++) {
      const ch = node.children[i];
      if (!ch.node || ch.node.kind === 'empty') return null;
      if (i > 0 && node.children[i - 1].branchByte >= ch.branchByte) return null;
      const chCore = hashDiffSkeletonNode(ch.node, false);
      if (!chCore) return null;
      sibs.push({
        branchByte: ch.branchByte,
        isLeaf: ch.node.kind === 'leaf',
        edgePrefix: ch.node.edgePrefix,
        coreHash: chCore,
      });
    }
    const core = hashSplitCore(node.hasTerminal, node.terminalHash, sibs);
    return isRoot ? hashRootEnvelope(node.edgePrefix, core) : core;
  }
  return null;
}

function makeEmptyDiffNode() {
  return {
    kind: 'empty',
    edgePrefix: Buffer.alloc(0),
    coreHash: ZERO_HASH,
    hasTerminal: false,
    terminalHash: ZERO_HASH,
    children: [],
  };
}

function cloneDiffNode(node) {
  return {
    kind: node.kind,
    edgePrefix: Buffer.from(node.edgePrefix),
    coreHash: Buffer.from(node.coreHash),
    hasTerminal: node.hasTerminal,
    terminalHash: Buffer.from(node.terminalHash),
    children: node.children.map((c) => ({ branchByte: c.branchByte, node: cloneDiffNode(c.node) })),
  };
}

function normalizeDiffSplit(node) {
  const deg = (node.hasTerminal ? 1 : 0) + node.children.length;
  if (deg >= 2) return node;
  if (deg === 0) return makeEmptyDiffNode();
  if (node.hasTerminal) {
    return {
      kind: 'leaf',
      edgePrefix: node.edgePrefix,
      coreHash: node.terminalHash,
      hasTerminal: false,
      terminalHash: ZERO_HASH,
      children: [],
    };
  }
  const only = node.children[0];
  const merged = cloneDiffNode(only.node);
  merged.edgePrefix = Buffer.concat([node.edgePrefix, Buffer.from([only.branchByte]), only.node.edgePrefix]);
  return merged;
}

function splitEdgeForUpsert(existing, remKey, newEntryHash) {
  const maxLcp = Math.min(existing.edgePrefix.length, remKey.length);
  let lcp = 0;
  while (lcp < maxLcp && existing.edgePrefix[lcp] === remKey[lcp]) lcp++;

  const oldB = existing.edgePrefix[lcp];
  const trimmed = cloneDiffNode(existing);
  trimmed.edgePrefix = existing.edgePrefix.subarray(lcp + 1);

  const parent = {
    kind: 'split',
    edgePrefix: remKey.subarray(0, lcp),
    coreHash: ZERO_HASH,
    hasTerminal: false,
    terminalHash: ZERO_HASH,
    children: [],
  };

  if (lcp === remKey.length) {
    parent.hasTerminal = true;
    parent.terminalHash = newEntryHash;
    parent.children.push({ branchByte: oldB, node: trimmed });
  } else {
    const newB = remKey[lcp];
    const nleaf = {
      kind: 'leaf',
      edgePrefix: remKey.subarray(lcp + 1),
      coreHash: newEntryHash,
      hasTerminal: false,
      terminalHash: ZERO_HASH,
      children: [],
    };
    if (newB < oldB) {
      parent.children.push({ branchByte: newB, node: nleaf });
      parent.children.push({ branchByte: oldB, node: trimmed });
    } else {
      parent.children.push({ branchByte: oldB, node: trimmed });
      parent.children.push({ branchByte: newB, node: nleaf });
    }
  }
  return parent;
}

function applyDiffMutation(node, depth, mut, mutHash) {
  const kRem = mut.key.subarray(depth);
  if (node.kind === 'empty') {
    if (mut.op === 'remove') return node;
    return {
      kind: 'leaf',
      edgePrefix: kRem,
      coreHash: mutHash,
      hasTerminal: false,
      terminalHash: ZERO_HASH,
      children: [],
    };
  }
  if (node.kind === 'leaf') {
    if (bytesEqual(kRem, node.edgePrefix)) {
      if (mut.op === 'remove') return makeEmptyDiffNode();
      const next = cloneDiffNode(node);
      next.coreHash = mutHash;
      return next;
    }
    if (mut.op === 'remove') return node;

    const maxLcp = Math.min(node.edgePrefix.length, kRem.length);
    let lcp = 0;
    while (lcp < maxLcp && node.edgePrefix[lcp] === kRem[lcp]) lcp++;
    if (lcp === node.edgePrefix.length) {
      const newB = kRem[lcp];
      return {
        kind: 'split',
        edgePrefix: node.edgePrefix,
        coreHash: ZERO_HASH,
        hasTerminal: true,
        terminalHash: node.coreHash,
        children: [
          {
            branchByte: newB,
            node: {
              kind: 'leaf',
              edgePrefix: kRem.subarray(lcp + 1),
              coreHash: mutHash,
              hasTerminal: false,
              terminalHash: ZERO_HASH,
              children: [],
            },
          },
        ],
      };
    }
    return splitEdgeForUpsert(node, kRem, mutHash);
  }
  if (node.kind === 'opaque') {
    if (startsWith(kRem, node.edgePrefix)) return null;
    if (mut.op === 'remove') return node;
    return splitEdgeForUpsert(node, kRem, mutHash);
  }
  if (node.kind === 'split') {
    if (!startsWith(kRem, node.edgePrefix)) {
      if (mut.op === 'remove') return node;
      return splitEdgeForUpsert(node, kRem, mutHash);
    }
    if (kRem.length === node.edgePrefix.length) {
      const next = cloneDiffNode(node);
      if (mut.op === 'upsert') {
        next.hasTerminal = true;
        next.terminalHash = mutHash;
        return next;
      }
      next.hasTerminal = false;
      next.terminalHash = ZERO_HASH;
      return normalizeDiffSplit(next);
    }

    const plen = node.edgePrefix.length;
    const b = kRem[plen];
    const childDep = depth + plen + 1;
    const idx = node.children.findIndex((c) => c.branchByte >= b);
    const next = cloneDiffNode(node);

    if (idx === -1 || node.children[idx].branchByte !== b) {
      if (mut.op === 'remove') return node;
      const insertAt = idx === -1 ? next.children.length : idx;
      next.children.splice(insertAt, 0, {
        branchByte: b,
        node: {
          kind: 'leaf',
          edgePrefix: kRem.subarray(plen + 1),
          coreHash: mutHash,
          hasTerminal: false,
          terminalHash: ZERO_HASH,
          children: [],
        },
      });
      return next;
    }

    const updatedChild = applyDiffMutation(next.children[idx].node, childDep, mut, mutHash);
    if (!updatedChild) return null;
    if (updatedChild.kind === 'empty') {
      next.children.splice(idx, 1);
      return normalizeDiffSplit(next);
    }
    next.children[idx].node = updatedChild;
    return next;
  }
  return null;
}

export function verifyDiffProof(bundle, options = {}) {
  try {
    if (!bundle || typeof bundle !== 'object' || bundle.version !== DIFF_PROOF_VERSION) {
      return { valid: false, reason: 'Unsupported or missing diff proof version' };
    }
    if (!bundle.anchor || !bundle.proof) {
      return { valid: false, reason: 'Missing anchor or diff proof object' };
    }

    const anchorPostRoot = hexToChecksum(bundle.anchor.stateRoot);
    const expectedPostRoot = options.expectedRoot ? hexToChecksum(options.expectedRoot) : anchorPostRoot;
    if (options.expectedRoot && !bytesEqual(expectedPostRoot, anchorPostRoot)) {
      return { valid: false, reason: 'Anchor stateRoot does not match expectedRoot' };
    }

    const p = bundle.proof;
    const preRoot = hexToChecksum(p.preStateRoot);
    if (options.expectedPreRoot && !bytesEqual(preRoot, hexToChecksum(options.expectedPreRoot))) {
      return { valid: false, reason: 'Diff preStateRoot does not match expectedPreRoot' };
    }

    let working = decodeDiffNode(p.preSkeleton, 0);
    const computedPre = hashDiffSkeletonNode(working, true);
    if (!computedPre || !bytesEqual(computedPre, preRoot)) {
      return { valid: false, reason: 'Pre-state skeleton root does not match preStateRoot' };
    }

    if (!Array.isArray(p.mutations)) {
      return { valid: false, reason: 'Diff mutations must be an array' };
    }

    let prevKey = null;
    for (const rawM of p.mutations) {
      if (!rawM || (rawM.op !== 'upsert' && rawM.op !== 'remove')) {
        return { valid: false, reason: `Invalid diff mutation op: ${rawM?.op}` };
      }
      const key = hexToBytes(rawM.keyHex);
      if (prevKey && Buffer.compare(prevKey, key) >= 0) {
        return { valid: false, reason: 'Diff mutations must be strictly sorted by unique key' };
      }
      const tag = rawM.valueTag === undefined ? 0 : rawM.valueTag;
      if (tag !== 0 && tag !== 1) {
        return { valid: false, reason: `Invalid mutation valueTag: ${tag}` };
      }
      const val = hexToBytes(rawM.valueHex ?? '');
      const redacted = Boolean(rawM.valueRedacted);

      let mutHash = ZERO_HASH;
      if (rawM.op === 'remove') {
        if (redacted || val.length !== 0) {
          return { valid: false, reason: 'Remove diff mutation must not carry value or redaction' };
        }
      } else if (redacted) {
        mutHash = hexToChecksum(rawM.entryHash);
        if (val.length !== 0 || bytesEqual(mutHash, ZERO_HASH)) {
          return { valid: false, reason: 'Redacted upsert requires empty valueHex and non-zero entryHash' };
        }
      } else {
        mutHash = hashEntry(key, tag, val);
      }

      working = applyDiffMutation(working, 0, { op: rawM.op, key }, mutHash);
      if (!working) {
        return { valid: false, reason: 'Diff skeleton missing witness steps along mutation path' };
      }
      prevKey = key;
    }

    const computedPost = hashDiffSkeletonNode(working, true);
    if (!computedPost || !bytesEqual(computedPost, expectedPostRoot)) {
      return { valid: false, reason: 'Computed post-state root does not match post stateRoot' };
    }

    return {
      valid: true,
      mode: 'diff',
      blockNum: bundle.anchor.blockNum,
      preStateRoot: p.preStateRoot,
      stateRoot: bundle.anchor.stateRoot,
      mutations: p.mutations.length,
    };
  } catch (err) {
    return { valid: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

export const HEADER_SIGNATURE_DOMAIN = 'muabase.header.v1';

export function headerSignaturePayload(anchor) {
  const blockNum = anchor?.blockNum;
  const blockId = String(anchor?.blockId ?? '').toLowerCase();
  const producer = String(anchor?.producer ?? '');
  const stateRoot = String(anchor?.stateRoot ?? '').replace(/^0x/i, '').toLowerCase();
  return Buffer.from(`${HEADER_SIGNATURE_DOMAIN}:${blockNum}:${blockId}:${producer}:${stateRoot}`, 'utf8');
}

export function verifyAnchorHeader(anchor, options = {}) {
  if (!anchor || typeof anchor !== 'object') {
    return { valid: false, reason: 'Missing proof anchor object' };
  }
  if (!Number.isInteger(anchor.blockNum) || anchor.blockNum < 0) {
    return { valid: false, reason: `Invalid anchor.blockNum: ${anchor.blockNum}` };
  }
  if (options.minBlockNum !== undefined) {
    if (!Number.isInteger(options.minBlockNum) || options.minBlockNum < 0) {
      return { valid: false, reason: `Invalid minBlockNum option: ${options.minBlockNum}` };
    }
    if (anchor.blockNum < options.minBlockNum) {
      return {
        valid: false,
        reason: `Non-monotonic blockNum rollback: got ${anchor.blockNum}, expected >= ${options.minBlockNum}`,
      };
    }
  }
  if (options.expectedProducer && anchor.producer !== options.expectedProducer) {
    return {
      valid: false,
      reason: `Anchor producer mismatch: got '${anchor.producer}', expected '${options.expectedProducer}'`,
    };
  }
  if (options.requireSignature || options.publicKeyPem) {
    const rawSig = String(anchor.headerSignature ?? '').trim();
    if (!rawSig) {
      return { valid: false, reason: 'Missing required anchor.headerSignature' };
    }
    if (options.publicKeyPem) {
      const sigBytes = /^[0-9a-fA-F]+$/.test(rawSig.replace(/^0x/i, ''))
        ? hexToBytes(rawSig)
        : Buffer.from(rawSig, 'base64');
      const payload = headerSignaturePayload(anchor);
      let verified = false;
      try {
        verified = cryptoVerify(null, payload, options.publicKeyPem, sigBytes);
      } catch {
        try {
          verified = cryptoVerify('sha256', payload, options.publicKeyPem, sigBytes);
        } catch {
          verified = false;
        }
      }
      if (!verified) {
        return { valid: false, reason: 'Invalid cryptographic anchor.headerSignature' };
      }
    }
  }
  return { valid: true };
}

export function verifyAnchoredProof(bundle, options = {}) {
  try {
    if (!bundle || typeof bundle !== 'object') {
      return { valid: false, reason: 'Invalid proof bundle' };
    }
    if (bundle.anchor && (options.minBlockNum !== undefined || options.publicKeyPem || options.requireSignature || options.expectedProducer)) {
      const headerCheck = verifyAnchorHeader(bundle.anchor, options);
      if (!headerCheck.valid) return headerCheck;
    }
    if (bundle.version === RANGE_PROOF_VERSION) {
      return verifyRangeProof(bundle, options);
    }
    if (bundle.version === DIFF_PROOF_VERSION) {
      return verifyDiffProof(bundle, options);
    }
    if (bundle.version !== PROOF_VERSION) {
      return { valid: false, reason: 'Unsupported or missing proof version' };
    }
    if (!bundle.anchor || typeof bundle.anchor !== 'object') {
      return { valid: false, reason: 'Missing proof anchor object' };
    }
    if (!bundle.proof || typeof bundle.proof !== 'object') {
      return { valid: false, reason: 'Missing proof object' };
    }
    if (typeof bundle.proof.isInclusion !== 'boolean') {
      return { valid: false, reason: 'Proof missing boolean isInclusion flag' };
    }

    const anchorRoot = hexToChecksum(bundle.anchor.stateRoot);
    const expectedRoot = options.expectedRoot ? hexToChecksum(options.expectedRoot) : anchorRoot;

    if (options.expectedRoot && !bytesEqual(expectedRoot, anchorRoot)) {
      return { valid: false, reason: 'Anchor stateRoot does not match expectedRoot' };
    }

    const proof = bundle.proof;
    const targetKey = hexToBytes(proof.targetKeyHex);
    if (options.expectedKeyBytes && !bytesEqual(targetKey, Buffer.from(options.expectedKeyBytes))) {
      return { valid: false, reason: 'Proof targetKey does not match expected key' };
    }

    const valueTag = bundle.valueTag === undefined ? 0 : bundle.valueTag;
    if (!Number.isInteger(valueTag) || (valueTag !== 0 && valueTag !== 1)) {
      return { valid: false, reason: `Invalid valueTag: ${valueTag}` };
    }
    const valueBytes = hexToBytes(bundle.valueHex ?? '');

    if (proof.steps !== undefined && !Array.isArray(proof.steps)) {
      return { valid: false, reason: 'Proof steps must be an array' };
    }
    const steps = (proof.steps || []).map(decodeStep);

    if (bundle.valueRedacted) {
      if (!proof.isInclusion) {
        return { valid: false, reason: 'valueRedacted is valid only on inclusion proofs' };
      }
      if (valueBytes.length !== 0) {
        return { valid: false, reason: 'Redacted proof must have empty valueHex' };
      }
      const entryHash = hexToChecksum(bundle.entryHash);
      if (bytesEqual(entryHash, ZERO_HASH)) {
        return { valid: false, reason: 'Redacted proof requires non-zero entryHash' };
      }
      if (options.expectedValueBytes) {
        const expectedDigest = hashEntry(targetKey, valueTag, Buffer.from(options.expectedValueBytes));
        if (!bytesEqual(expectedDigest, entryHash)) {
          return { valid: false, reason: 'Redacted entryHash does not match expected value' };
        }
      }
      return verifyInclusionByDigest({
        bundle,
        proof,
        steps,
        targetKey,
        entryHash,
        expectedRoot,
        modeLabel: 'redacted-inclusion',
      });
    }

    if (options.expectedValueBytes && !bytesEqual(valueBytes, Buffer.from(options.expectedValueBytes))) {
      return { valid: false, reason: 'Proof value does not match expected value' };
    }

    return proof.isInclusion
      ? verifyInclusionByDigest({
          bundle,
          proof,
          steps,
          targetKey,
          entryHash: hashEntry(targetKey, valueTag, valueBytes),
          expectedRoot,
        })
      : verifyNonInclusionProof({ bundle, proof, steps, targetKey, expectedRoot });
  } catch (err) {
    return { valid: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

function parseCliArgs(args) {
  const { values, positionals } = nodeParseArgs({
    args,
    strict: true,
    allowPositionals: true,
    options: {
      stdin: { type: 'boolean', default: false },
      'expected-root': { type: 'string' },
      'expected-pre-root': { type: 'string' },
      'expected-key-utf8': { type: 'string' },
      'expected-key-hex': { type: 'string' },
      'expected-value-utf8': { type: 'string' },
      'expected-value-hex': { type: 'string' },
    },
  });

  if (positionals.length > (values.stdin ? 0 : 1)) {
    throw new Error(`Unexpected positional argument: ${positionals[values.stdin ? 0 : 1]}`);
  }
  const inputPath = values.stdin ? '--stdin' : positionals[0] || null;
  if (!inputPath) {
    throw new Error('Missing proof input path or --stdin');
  }

  const options = {};
  if (values['expected-root']) options.expectedRoot = values['expected-root'];
  if (values['expected-pre-root']) options.expectedPreRoot = values['expected-pre-root'];
  if (values['expected-key-utf8'] !== undefined) {
    options.expectedKeyBytes = Buffer.from(values['expected-key-utf8'], 'utf8');
  }
  if (values['expected-key-hex'] !== undefined) {
    options.expectedKeyBytes = hexToBytes(values['expected-key-hex']);
  }
  if (values['expected-value-utf8'] !== undefined) {
    options.expectedValueBytes = Buffer.from(values['expected-value-utf8'], 'utf8');
  }
  if (values['expected-value-hex'] !== undefined) {
    options.expectedValueBytes = hexToBytes(values['expected-value-hex']);
  }
  return { inputPath, options };
}

const USAGE =
  'Usage: node tools/verify-merkle-proof.mjs <proof.json|--stdin> ' +
  '[--expected-root <hex>] [--expected-pre-root <hex>] ' +
  '[--expected-key-utf8 <str>|--expected-key-hex <hex>] ' +
  '[--expected-value-utf8 <str>|--expected-value-hex <hex>]';

function runCli() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE);
    process.exit(0);
  }
  if (args.length === 0) {
    console.error(USAGE);
    process.exit(2);
  }

  const { inputPath, options } = parseCliArgs(args);

  const raw = inputPath === '--stdin' ? readFileSync(0, 'utf8') : readFileSync(inputPath, 'utf8');
  const bundle = JSON.parse(raw);
  const res = verifyAnchoredProof(bundle, options);
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.valid ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    runCli();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  }
}
