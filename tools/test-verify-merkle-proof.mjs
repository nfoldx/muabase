import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PROOF_VERSION,
  RANGE_PROOF_VERSION,
  DIFF_PROOF_VERSION,
  hashEntry,
  hashRootEnvelope,
  verifyAnchoredProof,
  verifyRangeProof,
  verifyDiffProof,
} from './verify-merkle-proof.mjs';
import { buildReceiptProof, verifyReceiptProof } from './lib/merkle-receipt.mjs';

const toolsDir = dirname(fileURLToPath(import.meta.url));
const proofToolPath =
  process.env.VERITRIE_PROOF_TOOL ||
  process.env.MUABASE_PROOF_TOOL ||
  resolve(toolsDir, '../build-native/veritrie-proof-tool');

test('GIVEN live C++ veritrie.state_proof.v1 proofs WHEN verified offline in JS THEN leaf, terminal, subtree, single-entry, and non-inclusion proofs pass and tampering fails', (t) => {
  const requireBinary = Boolean(
    process.env.REQUIRE_PROOF_TOOL ||
      process.env.VERITRIE_PROOF_TOOL ||
      process.env.MUABASE_PROOF_TOOL,
  );
  if (!existsSync(proofToolPath)) {
    if (requireBinary) {
      assert.fail(`Expected built C++ binary at ${proofToolPath}`);
    }
    t.skip(`Skipping live C++ proof vector test (binary not built at ${proofToolPath}; set REQUIRE_PROOF_TOOL=1 to enforce)`);
    return;
  }
  const stdout = execFileSync(proofToolPath, ['--emit-vectors'], { encoding: 'utf8' });
  const vectors = JSON.parse(stdout);

  for (const name of [
    'leafInclusion',
    'terminalInclusion',
    'subtreeInclusion',
    'nonInclusion',
    'singleEntryInclusion',
    'redactedInclusion',
    'rangeProof',
    'paginatedRangeProof',
    'emptyRangeProof',
    'diffProof',
  ]) {
    const res = verifyAnchoredProof(vectors[name]);
    assert.equal(res.valid, true, `${name} should verify offline: ${res.reason}`);
  }

  assert.equal(vectors.redactedInclusion.version, PROOF_VERSION);
  assert.equal(vectors.rangeProof.version, RANGE_PROOF_VERSION);
  assert.equal(vectors.diffProof.version, DIFF_PROOF_VERSION);

  assert.equal(
    verifyDiffProof(vectors.diffProof, {
      expectedPreRoot: vectors.diffProof.proof.preStateRoot,
    }).valid,
    true,
  );
  assert.equal(
    verifyDiffProof(vectors.diffProof, {
      expectedPreRoot: '00'.repeat(32),
    }).valid,
    false,
  );

  // Adversarial JS tampering checks against C++ fixtures
  const leakedRedacted = structuredClone(vectors.redactedInclusion);
  leakedRedacted.valueHex = 'deadbeef';
  assert.equal(verifyAnchoredProof(leakedRedacted).valid, false);

  const omittedRange = structuredClone(vectors.rangeProof);
  omittedRange.proof.entries.pop();
  assert.equal(verifyRangeProof(omittedRange).valid, false);

  const forgedPagination = structuredClone(vectors.paginatedRangeProof);
  assert.equal(forgedPagination.proof.hasMore, true);
  forgedPagination.proof.hasMore = false;
  forgedPagination.proof.nextKeyHex = '';
  assert.equal(verifyAnchoredProof(forgedPagination).valid, false);

  const mutatedDiff = structuredClone(vectors.diffProof);
  mutatedDiff.proof.mutations.pop();
  assert.equal(verifyDiffProof(mutatedDiff).valid, false);

  const collapsedDiff = structuredClone(vectors.diffProof);
  collapsedDiff.proof.preSkeleton.kind = 'opaque';
  collapsedDiff.proof.preSkeleton.children = [];
  assert.equal(verifyAnchoredProof(collapsedDiff).valid, false);

  // Tampering value must fail
  const tamperedValue = structuredClone(vectors.leafInclusion);
  tamperedValue.valueHex += '00';
  assert.equal(verifyAnchoredProof(tamperedValue).valid, false);

  // Tampering anchored stateRoot must fail
  const tamperedRoot = structuredClone(vectors.subtreeInclusion);
  tamperedRoot.anchor.stateRoot = 'f'.repeat(64);
  assert.equal(verifyAnchoredProof(tamperedRoot).valid, false);

  // Swapping non-inclusion target key onto a present key must fail
  const forgedAbsent = structuredClone(vectors.nonInclusion);
  forgedAbsent.proof.targetKeyHex = Buffer.from('receipt/0002', 'utf8').toString('hex');
  assert.equal(verifyAnchoredProof(forgedAbsent).valid, false);

  // Invalid branchByte (> 255) and invalid valueTag (> 1) must be rejected strictly
  const badBranch = structuredClone(vectors.leafInclusion);
  badBranch.proof.steps[0].siblings[0].branchByte = 256;
  assert.equal(verifyAnchoredProof(badBranch).valid, false);

  const badTag = structuredClone(vectors.leafInclusion);
  badTag.valueTag = 2;
  assert.equal(verifyAnchoredProof(badTag).valid, false);
});

test('GIVEN offline empty-tree, single-entry non-inclusion, and option-mismatch bundles WHEN verified THEN invariants hold without C++ binary', () => {
  const zeroRoot = '0'.repeat(64);
  const emptyAbsence = {
    version: PROOF_VERSION,
    anchor: { blockNum: 0, stateRoot: zeroRoot },
    proof: {
      isInclusion: false,
      emptyTree: true,
      singleEntry: false,
      targetKeyHex: Buffer.from('missing').toString('hex'),
      steps: [],
    },
  };
  assert.equal(verifyAnchoredProof(emptyAbsence).valid, true);
  assert.equal(
    verifyAnchoredProof(emptyAbsence, { expectedKeyBytes: Buffer.from('other') }).valid,
    false,
  );

  const witnessKey = Buffer.from('only-key', 'utf8');
  const witnessCore = hashEntry(witnessKey, 0, Buffer.from('val', 'utf8'));
  const singleRoot = hashRootEnvelope(witnessKey, witnessCore).toString('hex');
  const singleAbsence = {
    version: PROOF_VERSION,
    anchor: { blockNum: 1, stateRoot: singleRoot },
    proof: {
      isInclusion: false,
      emptyTree: false,
      singleEntry: true,
      targetKeyHex: Buffer.from('absent-key', 'utf8').toString('hex'),
      witnessKeyHex: witnessKey.toString('hex'),
      witnessCoreHash: witnessCore.toString('hex'),
      steps: [],
    },
  };
  assert.equal(verifyAnchoredProof(singleAbsence, { expectedRoot: singleRoot }).valid, true);
  assert.equal(verifyAnchoredProof(singleAbsence, { expectedRoot: 'a'.repeat(64) }).valid, false);

  // Claiming absence for the exact witness key must fail
  const forgedSelfAbsent = structuredClone(singleAbsence);
  forgedSelfAbsent.proof.targetKeyHex = witnessKey.toString('hex');
  assert.equal(verifyAnchoredProof(forgedSelfAbsent).valid, false);

  // Missing anchor/proof objects must fail gracefully
  assert.equal(verifyAnchoredProof({ version: PROOF_VERSION }).valid, false);
});

test('GIVEN buildReceiptProof WHEN verified by verifyAnchoredProof and verifyReceiptProof THEN full and Private-Edge redacted proofs match C++ parity', async () => {
  const receipt = await buildReceiptProof({
    keyUtf8: 'receipt/veritrie/parity/1',
    receiptPayload: { amount: 1000, currency: 'USD' },
  });
  assert.equal(receipt.version, 'veritrie.state_proof.v1');
  assert.equal(receipt.valueTag, 0);
  assert.equal(verifyAnchoredProof(receipt).valid, true);
  assert.equal((await verifyReceiptProof(receipt)).valid, true);

  const redacted = await buildReceiptProof({
    keyUtf8: 'receipt/veritrie/parity/1',
    receiptPayload: { amount: 1000, currency: 'USD' },
    redactValue: true,
  });
  assert.equal(redacted.valueRedacted, true);
  assert.equal(redacted.valueHex, '');
  assert.equal(redacted.anchor.stateRoot, receipt.anchor.stateRoot);
  assert.equal(verifyAnchoredProof(redacted).valid, true);
  assert.equal((await verifyReceiptProof(redacted)).valid, true);

  const leaked = structuredClone(redacted);
  leaked.valueHex = 'deadbeef';
  assert.equal((await verifyReceiptProof(leaked)).valid, false);
  assert.equal(verifyAnchoredProof(leaked).valid, false);
});
