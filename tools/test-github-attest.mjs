import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GITHUB_ATTEST_VERSION,
  buildDeliverableAttestationBundle,
  canonicalizeDiff,
  computeEventKeyHash,
  hashGitDiff,
  hashOidcCommitment,
  verifyDeliverableAttestationBundle,
} from './github-attest.mjs';

const BASE_SHA = '1'.repeat(40);
const HEAD_SHA = '2'.repeat(40);
const TREE_SHA = '3'.repeat(40);

test('GIVEN git diffs with CRLF or reordered file chunks WHEN canonicalized and hashed THEN digests match identically', () => {
  const diffA = [
    'diff --git a/z.rs b/z.rs',
    '--- a/z.rs',
    '+++ b/z.rs',
    '@@ -1 +1 @@',
    '-old',
    '+new',
    'diff --git a/a.rs b/a.rs',
    '--- a/a.rs',
    '+++ b/a.rs',
    '@@ -1 +1 @@',
    '-foo',
    '+bar',
  ].join('\r\n');

  const diffB = [
    'diff --git a/a.rs b/a.rs',
    '--- a/a.rs',
    '+++ b/a.rs',
    '@@ -1 +1 @@',
    '-foo',
    '+bar',
    'diff --git a/z.rs b/z.rs',
    '--- a/z.rs',
    '+++ b/z.rs',
    '@@ -1 +1 @@',
    '-old',
    '+new',
  ].join('\n');

  assert.equal(canonicalizeDiff(diffA), canonicalizeDiff(diffB));
  assert.equal(hashGitDiff(diffA), hashGitDiff(diffB));
});

test('GIVEN merged PR metadata and OIDC claims WHEN building attestation bundle THEN emits deterministic zero-PII staged-tx & payrails actions and blocks replay/tampering', () => {
  const bundle = buildDeliverableAttestationBundle({
    repo: 'tseyt/muabase',
    prNumber: 42,
    baseSha: BASE_SHA,
    headSha: HEAD_SHA,
    treeSha: TREE_SHA,
    rawDiff: 'diff --git a/lib.rs b/lib.rs\n+pub fn ok() {}\n',
    artifacts: [
      { name: 'b.wasm', bytes: 2048, sha256: `0x${'b'.repeat(64)}` },
      { name: 'a.json', bytes: 512, sha256: `0x${'a'.repeat(64)}` },
    ],
    oidcClaims: {
      aud: 'muabase',
      iss: 'https://token.actions.githubusercontent.com',
      repository_id: '998877',
      sha: HEAD_SHA,
      workflow_ref: 'tseyt/muabase/.github/workflows/muabase-attest.yml@refs/heads/main',
      run_id: '123456',
      jti: 'oidc-nonce-1',
      // Deliberately inject PII-like claim to confirm sanitizer strips it
      actor_email: 'contributor@example.com',
    },
    bountyId: 7,
    namespace: 'waqf',
    requiredDomain: 'bounty-verifier',
    witnessQuorum: 2,
    payoutCents: 250_000,
    railType: 'evm_safe',
    recipientVault: '0x71c9a2e4b8f013579bdf02468ace13579bdf0246',
  });

  assert.equal(bundle.version, GITHUB_ATTEST_VERSION);
  assert.equal(bundle.zeroCustody, true);
  assert.equal(bundle.zeroPii, true);
  assert.match(bundle.subjectDigest, /^0x[0-9a-f]{64}$/);
  assert.match(bundle.eventKeyHash, /^0x[0-9a-f]{64}$/);
  assert.equal(bundle.actions.propose[0].service, 'staged-tx');
  assert.equal(bundle.actions.propose[0].method, 'proposeEvidenceAttestation');
  assert.equal('min_trust_score' in bundle.actions.propose[0].data, false);
  assert.equal('min_precision_score' in bundle.actions.propose[0].data, false);
  assert.equal(bundle.actions.propose[0].data.required_domain, 'bounty-verifier');
  assert.equal(bundle.actions.bountyPayoutTemplate[0].service, 'payrails');
  assert.equal(bundle.actions.bountyPayoutTemplate[0].method, 'createBountyPayoutSplit');
  assert.equal(bundle.witnessPolicy.ciSelfQuorumForbidden, true);
  assert.equal('minTrustScore' in bundle.witnessPolicy, false);
  assert.equal('minPrecisionScore' in bundle.witnessPolicy, false);

  // Zero-PII guarantee: actor email never appears anywhere in serialized bundle
  const serialized = JSON.stringify(bundle);
  assert.ok(!serialized.includes('contributor@example.com'));
  assert.equal(
    hashOidcCommitment({ aud: 'muabase', sha: HEAD_SHA, actor_email: 'a@b.com' }),
    hashOidcCommitment({ aud: 'muabase', sha: HEAD_SHA, actor_email: 'other@b.com' }),
  );

  // Offline verification passes
  assert.equal(verifyDeliverableAttestationBundle(bundle).valid, true);

  // Cross-PR / cross-bounty replay produces a distinct eventKeyHash
  const otherPrKey = computeEventKeyHash({
    repo: 'tseyt/muabase',
    prNumber: 43,
    baseSha: BASE_SHA,
    headSha: HEAD_SHA,
    bountyId: 7,
  });
  assert.notEqual(otherPrKey, bundle.eventKeyHash);

  // Tampering with payout or digest fails offline verification
  const tamperedDigest = structuredClone(bundle);
  tamperedDigest.envelope.treeSha = 'f'.repeat(40);
  assert.equal(verifyDeliverableAttestationBundle(tamperedDigest).valid, false);

  const tamperedQuorum = structuredClone(bundle);
  tamperedQuorum.witnessPolicy.witnessQuorum = 1;
  assert.equal(verifyDeliverableAttestationBundle(tamperedQuorum).valid, false);

  // Rejects witnessQuorum < 2 at construction
  assert.throws(
    () =>
      buildDeliverableAttestationBundle({
        repo: 'tseyt/muabase',
        prNumber: 42,
        baseSha: BASE_SHA,
        headSha: HEAD_SHA,
        treeSha: TREE_SHA,
        bountyId: 7,
        witnessQuorum: 1,
      }),
    /Bayyinah Violation/,
  );

  // Rejects float payoutCents
  assert.throws(
    () =>
      buildDeliverableAttestationBundle({
        repo: 'tseyt/muabase',
        prNumber: 42,
        baseSha: BASE_SHA,
        headSha: HEAD_SHA,
        treeSha: TREE_SHA,
        bountyId: 7,
        payoutCents: 12.5,
        recipientVault: '0xabc',
      }),
    /positive safe integer/,
  );
});

test('GIVEN a real git checkout WHEN running tools/github-attest.mjs CLI THEN generates and verifies bundle offline', () => {
  const dir = mkdtempSync(join(tmpdir(), 'muabase-git-attest-'));
  try {
    const git = (args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
    git(['init', '-b', 'main']);
    git(['config', 'user.email', 'ci@example.invalid']);
    git(['config', 'user.name', 'CI']);
    writeFileSync(join(dir, 'README.md'), '# demo\n', 'utf8');
    git(['add', 'README.md']);
    git(['commit', '-m', 'init']);
    writeFileSync(join(dir, 'deliverable.txt'), 'verified work\n', 'utf8');
    git(['add', 'deliverable.txt']);
    git(['commit', '-m', 'deliverable']);

    const artifactPath = join(dir, 'report.json');
    writeFileSync(artifactPath, '{"ok":true}\n', 'utf8');
    const outPath = join(dir, 'attestation.json');

    const stdout = execFileSync(
      process.execPath,
      [
        'tools/github-attest.mjs',
        '--repo',
        'tseyt/muabase',
        '--pr',
        '99',
        '--bounty-id',
        '11',
        '--git-dir',
        dir,
        '--artifact',
        artifactPath,
        '--out',
        outPath,
        '--dry-run',
      ],
      { encoding: 'utf8' },
    );
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.submission.mode, 'dry-run');
    assert.equal(parsed.artifacts.length, 1);

    const verifyOut = JSON.parse(
      execFileSync(process.execPath, ['tools/github-attest.mjs', '--verify', outPath], {
        encoding: 'utf8',
      }),
    );
    assert.equal(verifyOut.valid, true);

    const helpOut = execFileSync(process.execPath, ['tools/github-attest.mjs', '--help'], {
      encoding: 'utf8',
    });
    assert.match(helpOut, /Usage:/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
