#!/usr/bin/env node
// Zero-dependency off-chain GitHub / CI deliverable attestation bridge for Muabase.
// Canonicalizes git diffs, immutable Git Tree OIDs, sorted CI artifact SHA-256 manifests,
// and non-PII OIDC claim commitments into deterministic 32-byte SHA-256 digests and
// ready-to-push `staged-tx` + `payrails` action payloads (zero static private keys in CI).

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs as nodeParseArgs } from 'node:util';
import { fetchJsonWithTiming } from './lib/http.mjs';

export const GITHUB_ATTEST_VERSION = 'muabase.github_attest.v1';

const DOMAIN_DIFF = 'muabase.github_diff.v1:';
const DOMAIN_ARTIFACTS = 'muabase.github_artifacts.v1:';
const DOMAIN_OIDC = 'muabase.github_oidc.v1:';
const DOMAIN_EVENT_KEY = 'muabase.github_event.v1:';
const DOMAIN_ENVELOPE = 'muabase.github_attest.v1:';
const DOMAIN_SCHEMA = 'muabase.deliverable_schema.v1';

const GIT_SHA_RE = /^[0-9a-f]{40}$/i;
const HEX_64_RE = /^(?:0x)?[0-9a-f]{64}$/i;
const ZERO_HEX_64 = '0'.repeat(64);
const ALLOWED_RAILS = new Set(['stripe_connect', 'evm_safe', 'bitcoin_taproot', 'solana_squads']);
const ALLOWED_SOURCE_KINDS = new Set(['git_pr', 'ci_artifact', 'dataset_commit']);
const FORBIDDEN_PII_KEYS = new Set([
  'email',
  'author_email',
  'committer_email',
  'actor_email',
  'user_email',
  'full_name',
  'phone',
  'iban',
  'ssn',
  'street_address',
]);

function sha256Hex(domainPrefix, payload) {
  const h = createHash('sha256');
  if (domainPrefix) h.update(Buffer.from(domainPrefix, 'utf8'));
  h.update(Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8'));
  return `0x${h.digest('hex')}`;
}

export function canonicalJsonStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(',')}]`;
  }
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(value[k])}`).join(',')}}`;
}

function assertGitSha(value, label) {
  if (typeof value !== 'string' || !GIT_SHA_RE.test(value.trim())) {
    throw new Error(`${label} must be a 40-char hexadecimal git SHA`);
  }
  return value.trim().toLowerCase();
}

function assertNonZeroHex32(value, label) {
  if (typeof value !== 'string' || !HEX_64_RE.test(value)) {
    throw new Error(`${label} must be a 32-byte (64-hex-char) SHA-256 digest`);
  }
  const clean = value.replace(/^0x/i, '').toLowerCase();
  if (clean === ZERO_HEX_64) {
    throw new Error(`${label} must be non-zero`);
  }
  return `0x${clean}`;
}

function assertNoForbiddenPiiKeys(obj, path = '') {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    obj.forEach((item, idx) => assertNoForbiddenPiiKeys(item, `${path}[${idx}]`));
    return;
  }
  for (const [key, val] of Object.entries(obj)) {
    if (FORBIDDEN_PII_KEYS.has(key.toLowerCase())) {
      throw new Error(`Zero-PII Violation: forbidden PII field '${path ? `${path}.` : ''}${key}'`);
    }
    assertNoForbiddenPiiKeys(val, path ? `${path}.${key}` : key);
  }
}

/**
 * Deterministic canonicalization of a unified git diff:
 * - Normalizes CRLF -> LF
 * - Splits by `diff --git ` file headers and sorts sections lexicographically
 *   so diff traversal order cannot alter the resulting digest.
 */
export function canonicalizeDiff(rawDiff) {
  if (typeof rawDiff !== 'string') {
    throw new Error('rawDiff must be a string');
  }
  const lf = rawDiff.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!lf.trim()) return '';
  if (!lf.includes('diff --git ')) {
    return lf.endsWith('\n') ? lf : `${lf}\n`;
  }
  const parts = lf.split(/(?=^diff --git )/m).filter((chunk) => chunk.trim().length > 0);
  const normalized = parts
    .map((chunk) => (chunk.endsWith('\n') ? chunk : `${chunk}\n`))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return normalized.join('');
}

export function hashGitDiff(rawDiff) {
  return sha256Hex(DOMAIN_DIFF, canonicalizeDiff(rawDiff));
}

export function hashArtifactFiles(filePaths) {
  const manifest = (filePaths || []).map((filePath) => {
    const abs = resolve(filePath);
    const bytes = readFileSync(abs);
    const stat = statSync(abs);
    return {
      name: basename(abs),
      bytes: stat.size,
      sha256: `0x${createHash('sha256').update(bytes).digest('hex')}`,
    };
  });
  return hashArtifactManifest(manifest);
}

export function hashArtifactManifest(entries) {
  const normalized = (entries || [])
    .map((entry) => {
      if (!entry || typeof entry.name !== 'string' || !entry.name.trim()) {
        throw new Error('Artifact entry requires a non-empty name');
      }
      if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0) {
        throw new Error(`Artifact '${entry.name}' bytes must be a non-negative integer`);
      }
      return {
        name: entry.name.trim(),
        bytes: entry.bytes,
        sha256: assertNonZeroHex32(entry.sha256, `artifact[${entry.name}].sha256`),
      };
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.sha256.localeCompare(b.sha256)));

  const canonical = canonicalJsonStringify(normalized);
  return {
    artifacts: normalized,
    artifactsDigest: sha256Hex(DOMAIN_ARTIFACTS, canonical),
  };
}

/**
 * Extracts ONLY non-PII machine claims from a GitHub Actions OIDC JWT payload
 * (never actor email, display name, or runner IP) and hashes them deterministically.
 */
export function hashOidcCommitment(rawClaims) {
  if (!rawClaims || typeof rawClaims !== 'object') {
    return null;
  }
  const sanitized = {
    aud: rawClaims.aud ? String(rawClaims.aud) : '',
    iss: rawClaims.iss ? String(rawClaims.iss) : '',
    jti: rawClaims.jti ? String(rawClaims.jti) : '',
    ref: rawClaims.ref ? String(rawClaims.ref) : '',
    repository_id: rawClaims.repository_id ? String(rawClaims.repository_id) : '',
    run_attempt: rawClaims.run_attempt ? String(rawClaims.run_attempt) : '',
    run_id: rawClaims.run_id ? String(rawClaims.run_id) : '',
    sha: rawClaims.sha ? String(rawClaims.sha).toLowerCase() : '',
    workflow_ref: rawClaims.workflow_ref ? String(rawClaims.workflow_ref) : '',
  };
  return sha256Hex(DOMAIN_OIDC, canonicalJsonStringify(sanitized));
}

export function decodeJwtPayloadUnsafe(jwtToken) {
  if (typeof jwtToken !== 'string') {
    throw new Error('OIDC JWT must be a string');
  }
  const parts = jwtToken.trim().split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid OIDC JWT format (expected 3 dot-separated segments)');
  }
  const padded = parts[1].replace(/-/g, '+').replace(/_/g, '/');
  const json = Buffer.from(padded, 'base64').toString('utf8');
  return JSON.parse(json);
}

export function computeEventKeyHash({
  sourceKind = 'git_pr',
  repo,
  prNumber = 0,
  baseSha,
  headSha,
  bountyId,
}) {
  if (!ALLOWED_SOURCE_KINDS.has(sourceKind)) {
    throw new Error(`Unsupported sourceKind '${sourceKind}'. Expected: ${[...ALLOWED_SOURCE_KINDS].join(', ')}`);
  }
  if (typeof repo !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo.trim())) {
    throw new Error(`repo must be in 'owner/name' format, got '${repo}'`);
  }
  if (!Number.isSafeInteger(prNumber) || prNumber < 0) {
    throw new Error(`prNumber must be a non-negative integer, got ${prNumber}`);
  }
  if (!Number.isSafeInteger(bountyId) || bountyId <= 0) {
    throw new Error(`bountyId must be a positive integer, got ${bountyId}`);
  }
  const cleanBase = assertGitSha(baseSha, 'baseSha');
  const cleanHead = assertGitSha(headSha, 'headSha');
  const canonical = canonicalJsonStringify({
    bountyId,
    baseSha: cleanBase,
    headSha: cleanHead,
    prNumber,
    repo: repo.trim().toLowerCase(),
    sourceKind,
  });
  return sha256Hex(DOMAIN_EVENT_KEY, canonical);
}

export function buildDeliverableAttestationBundle({
  sourceKind = 'git_pr',
  repo,
  prNumber = 0,
  baseSha,
  headSha,
  treeSha,
  mergeCommitSha = null,
  rawDiff = '',
  diffDigest = null,
  artifacts = [],
  oidcClaims = null,
  oidcCommitmentHash = null,
  bountyId,
  namespace = 'waqf',
  proposer = 'ci-bridge',
  requiredDomain = 'bounty-verifier',
  witnessQuorum = 2,
  conflictSet = [],
  payoutCents = null,
  railType = 'evm_safe',
  recipientVault = null,
}) {
  if (!Number.isSafeInteger(witnessQuorum) || witnessQuorum < 2) {
    throw new Error(`Bayyinah Violation: witnessQuorum (${witnessQuorum}) must be >= 2`);
  }
  if (typeof namespace !== 'string' || !namespace.trim()) {
    throw new Error('namespace must be a non-empty tenant account name');
  }
  if (typeof proposer !== 'string' || !proposer.trim()) {
    throw new Error('proposer must be a non-empty account name');
  }
  if (typeof requiredDomain !== 'string' || !requiredDomain.trim()) {
    throw new Error('requiredDomain must be a non-empty domain_badge identifier');
  }

  const cleanBase = assertGitSha(baseSha, 'baseSha');
  const cleanHead = assertGitSha(headSha, 'headSha');
  const cleanTree = assertGitSha(treeSha, 'treeSha');
  const cleanMerge = mergeCommitSha ? assertGitSha(mergeCommitSha, 'mergeCommitSha') : null;

  const computedDiffDigest = diffDigest
    ? assertNonZeroHex32(diffDigest, 'diffDigest')
    : hashGitDiff(rawDiff);

  const { artifacts: sortedArtifacts, artifactsDigest } = hashArtifactManifest(artifacts);
  const resolvedOidcCommitment = oidcCommitmentHash
    ? assertNonZeroHex32(oidcCommitmentHash, 'oidcCommitmentHash')
    : hashOidcCommitment(oidcClaims);

  const eventKeyHash = computeEventKeyHash({
    sourceKind,
    repo,
    prNumber,
    baseSha: cleanBase,
    headSha: cleanHead,
    bountyId,
  });
  const schemaHash = sha256Hex('', DOMAIN_SCHEMA);

  const envelope = {
    artifactsDigest,
    baseSha: cleanBase,
    bountyId,
    diffDigest: computedDiffDigest,
    eventKeyHash,
    headSha: cleanHead,
    mergeCommitSha: cleanMerge,
    namespace: namespace.trim(),
    oidcCommitmentHash: resolvedOidcCommitment,
    prNumber,
    repo: repo.trim().toLowerCase(),
    sourceKind,
    treeSha: cleanTree,
    version: GITHUB_ATTEST_VERSION,
  };
  assertNoForbiddenPiiKeys(envelope);

  const subjectDigest = sha256Hex(DOMAIN_ENVELOPE, canonicalJsonStringify(envelope));
  const normalizedConflicts = [...new Set([proposer.trim(), ...conflictSet.map((c) => String(c).trim()).filter(Boolean)])];

  const proposeAction = {
    sender: proposer.trim(),
    service: 'staged-tx',
    method: 'proposeEvidenceAttestation',
    data: {
      namespace: namespace.trim(),
      subject_digest: subjectDigest,
      schema_hash: schemaHash,
      required_domain: requiredDomain.trim(),
      witness_quorum: witnessQuorum,
      conflict_set: normalizedConflicts,
    },
  };

  const maintainerCosignTemplateAction = {
    sender: '<maintainer-account-with-domain-badge>',
    service: 'staged-tx',
    method: 'attestEvidence',
    data: {
      attestation_id: '<attestation-id-from-propose>',
      subject_digest: subjectDigest,
      domain_badge: requiredDomain.trim(),
    },
  };

  let payoutAction = null;
  if (payoutCents !== null && payoutCents !== undefined) {
    if (!Number.isSafeInteger(payoutCents) || payoutCents <= 0) {
      throw new Error(`payoutCents must be a positive safe integer, got ${payoutCents}`);
    }
    if (!ALLOWED_RAILS.has(railType)) {
      throw new Error(`Unsupported railType '${railType}'. Expected: ${[...ALLOWED_RAILS].join(', ')}`);
    }
    if (typeof recipientVault !== 'string' || !recipientVault.trim()) {
      throw new Error('recipientVault must be a non-empty non-custodial Safe, Taproot, Squads, or Stripe Connect destination');
    }
    payoutAction = {
      sender: namespace.trim(),
      service: 'payrails',
      method: 'createBountyPayoutSplit',
      data: {
        attestation_id: '<attestation-id-from-propose>',
        namespace: namespace.trim(),
        bounty_id: bountyId,
        rail_type: railType,
        recipient_vault: recipientVault.trim(),
        payout_amount_cents: payoutCents,
        deliverable_digest: subjectDigest,
      },
    };
  }

  return {
    version: GITHUB_ATTEST_VERSION,
    zeroCustody: true,
    zeroPii: true,
    envelope,
    artifacts: sortedArtifacts,
    schemaHash,
    eventKeyHash,
    subjectDigest,
    witnessPolicy: {
      requiredDomain: requiredDomain.trim(),
      witnessQuorum,
      conflictSet: normalizedConflicts,
      ciSelfQuorumForbidden: true,
    },
    actions: {
      propose: [proposeAction],
      maintainerCosignTemplate: [maintainerCosignTemplateAction],
      bountyPayoutTemplate: payoutAction ? [payoutAction] : [],
    },
  };
}

export function verifyDeliverableAttestationBundle(bundle) {
  try {
    if (!bundle || typeof bundle !== 'object') {
      return { valid: false, reason: 'Attestation bundle must be an object' };
    }
    if (bundle.version !== GITHUB_ATTEST_VERSION) {
      return { valid: false, reason: `Unsupported attestation bundle version: ${bundle.version}` };
    }
    assertNoForbiddenPiiKeys(bundle);

    const env = bundle.envelope;
    const pol = bundle.witnessPolicy;
    if (!env || typeof env !== 'object' || !pol || typeof pol !== 'object') {
      return { valid: false, reason: 'Bundle missing envelope or witnessPolicy' };
    }
    if (!Number.isSafeInteger(pol.witnessQuorum) || pol.witnessQuorum < 2) {
      return { valid: false, reason: `Bayyinah Violation: witnessQuorum (${pol.witnessQuorum}) must be >= 2` };
    }

    const proposeAct = bundle.actions?.propose?.[0];
    const payoutAct = bundle.actions?.bountyPayoutTemplate?.[0] || null;
    if (!proposeAct || proposeAct.service !== 'staged-tx' || proposeAct.method !== 'proposeEvidenceAttestation') {
      return { valid: false, reason: 'Bundle missing canonical staged-tx::proposeEvidenceAttestation action' };
    }

    const recomputed = buildDeliverableAttestationBundle({
      sourceKind: env.sourceKind,
      repo: env.repo,
      prNumber: env.prNumber,
      baseSha: env.baseSha,
      headSha: env.headSha,
      treeSha: env.treeSha,
      mergeCommitSha: env.mergeCommitSha,
      diffDigest: env.diffDigest,
      artifacts: bundle.artifacts || [],
      oidcCommitmentHash: env.oidcCommitmentHash,
      bountyId: env.bountyId,
      namespace: env.namespace,
      proposer: proposeAct.sender,
      requiredDomain: pol.requiredDomain,
      witnessQuorum: pol.witnessQuorum,
      conflictSet: pol.conflictSet || [],
      payoutCents: payoutAct ? payoutAct.data.payout_amount_cents : null,
      railType: payoutAct ? payoutAct.data.rail_type : 'evm_safe',
      recipientVault: payoutAct ? payoutAct.data.recipient_vault : null,
    });

    const ok =
      recomputed.subjectDigest === bundle.subjectDigest &&
      recomputed.eventKeyHash === bundle.eventKeyHash &&
      recomputed.schemaHash === bundle.schemaHash &&
      recomputed.envelope.artifactsDigest === env.artifactsDigest &&
      proposeAct.data?.subject_digest === bundle.subjectDigest &&
      proposeAct.data?.witness_quorum === pol.witnessQuorum &&
      (!payoutAct || payoutAct.data?.deliverable_digest === bundle.subjectDigest);

    return ok
      ? {
          valid: true,
          version: bundle.version,
          eventKeyHash: bundle.eventKeyHash,
          subjectDigest: bundle.subjectDigest,
          witnessQuorum: pol.witnessQuorum,
        }
      : { valid: false, reason: 'Deliverable attestation digest or action payload mismatch' };
  } catch (err) {
    return { valid: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

function readGitMetadata(gitDir, baseSha, headSha) {
  const execGit = (args) =>
    execFileSync('git', ['-C', resolve(gitDir), ...args], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });

  const resolvedHead = execGit(['rev-parse', headSha || 'HEAD']).trim();
  const resolvedBase = execGit(['rev-parse', baseSha || `${resolvedHead}^`]).trim();
  const resolvedTree = execGit(['rev-parse', `${resolvedHead}^{tree}`]).trim();
  const rawDiff = execGit(['diff', '--no-ext-diff', '--binary', `${resolvedBase}..${resolvedHead}`]);
  return { baseSha: resolvedBase, headSha: resolvedHead, treeSha: resolvedTree, rawDiff };
}

const USAGE = `Muabase GitHub / CI Deliverable Attestation Bridge (zero-dependency, zero CI private keys)

Usage:
  node tools/github-attest.mjs --repo <owner/name> --bounty-id <int> [options]
  node tools/github-attest.mjs --verify <attestation.json>

Options:
  --source-kind <git_pr|ci_artifact|dataset_commit>  Deliverable source kind (default: git_pr)
  --repo <owner/name>        Repository identifier
  --pr <int>                 Pull request number (default: 0)
  --bounty-id <int>          Target Muabase bounty ID (required)
  --git-dir <path>           Read base/head/tree/diff directly from local git checkout
  --base <sha>               40-char base commit SHA
  --head <sha>               40-char head commit SHA
  --tree <sha>               40-char immutable git tree OID (HEAD^{tree})
  --merge-commit <sha>       Optional 40-char merge commit SHA
  --diff-file <path>         Read unified diff from file instead of invoking git
  --artifact <path>          CI artifact file to include in sorted SHA-256 manifest (repeatable)
  --oidc-jwt-env <var>       Env var containing GitHub OIDC JWT (extracts zero-PII claims only)
  --oidc-claims-file <path>  JSON file of OIDC claims (extracts zero-PII claims only)
  --namespace <account>      Tenant namespace account (default: waqf)
  --proposer <account>       Proposer account name (default: ci-bridge)
  --required-domain <badge>  Maintainer domain_badge required for co-sign (default: bounty-verifier)
  --witness-quorum <int>     Required independent witnesses >= 2 (default: 2)
  --payout-cents <int>       Optional integer USD cents payout for payrails template
  --rail <rail>              stripe_connect | evm_safe | bitcoin_taproot | solana_squads
  --recipient-vault <addr>   Non-custodial payout destination (Safe / Taproot / Stripe acct)
  --out <path>               Write bundle JSON to file
  --endpoint <url>           Optional psinode RPC URL (used only with --submit)
  --submit                   Dispatch staged-tx::proposeEvidenceAttestation to --endpoint
  --dry-run                  Build & verify bundle offline without network calls (default)
  --verify <path>            Verify an existing muabase.github_attest.v1 JSON bundle offline
  -h, --help                 Show this help`;

function parseCliArgs(argv) {
  const { values, positionals } = nodeParseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      help: { type: 'boolean', short: 'h', default: false },
      verify: { type: 'string' },
      'source-kind': { type: 'string', default: 'git_pr' },
      repo: { type: 'string' },
      pr: { type: 'string', default: '0' },
      'bounty-id': { type: 'string' },
      'git-dir': { type: 'string' },
      base: { type: 'string' },
      head: { type: 'string' },
      tree: { type: 'string' },
      'merge-commit': { type: 'string' },
      'diff-file': { type: 'string' },
      artifact: { type: 'string', multiple: true },
      'oidc-jwt-env': { type: 'string' },
      'oidc-claims-file': { type: 'string' },
      namespace: { type: 'string', default: 'waqf' },
      proposer: { type: 'string', default: 'ci-bridge' },
      'required-domain': { type: 'string', default: 'bounty-verifier' },
      'witness-quorum': { type: 'string', default: '2' },
      'payout-cents': { type: 'string' },
      rail: { type: 'string', default: 'evm_safe' },
      'recipient-vault': { type: 'string' },
      out: { type: 'string' },
      endpoint: { type: 'string', default: process.env.MUABASE_ENDPOINT || '' },
      submit: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  if (positionals.length > 0) {
    throw new Error(`Unexpected positional argument: ${positionals[0]}`);
  }
  return values;
}

async function runCli() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(`${USAGE}\n`);
    process.exit(0);
  }
  if (args.length === 0) {
    process.stderr.write(`${USAGE}\n`);
    process.exit(2);
  }

  const values = parseCliArgs(args);

  if (values.verify) {
    const bundle = JSON.parse(readFileSync(resolve(values.verify), 'utf8'));
    const result = verifyDeliverableAttestationBundle(bundle);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exit(result.valid ? 0 : 1);
  }

  let baseSha = values.base;
  let headSha = values.head;
  let treeSha = values.tree;
  let rawDiff = '';

  if (values['git-dir']) {
    const gitMeta = readGitMetadata(values['git-dir'], baseSha, headSha);
    baseSha = baseSha || gitMeta.baseSha;
    headSha = headSha || gitMeta.headSha;
    treeSha = treeSha || gitMeta.treeSha;
    rawDiff = gitMeta.rawDiff;
  }
  if (values['diff-file']) {
    rawDiff = readFileSync(resolve(values['diff-file']), 'utf8');
  }

  let oidcClaims = null;
  if (values['oidc-claims-file']) {
    oidcClaims = JSON.parse(readFileSync(resolve(values['oidc-claims-file']), 'utf8'));
  } else if (values['oidc-jwt-env']) {
    const token = process.env[values['oidc-jwt-env']];
    if (token) oidcClaims = decodeJwtPayloadUnsafe(token);
  }

  const { artifacts } = hashArtifactFiles(values.artifact || []);

  const bundle = buildDeliverableAttestationBundle({
    sourceKind: values['source-kind'],
    repo: values.repo || process.env.GITHUB_REPOSITORY || '',
    prNumber: Number(values.pr),
    baseSha,
    headSha,
    treeSha,
    mergeCommitSha: values['merge-commit'] || null,
    rawDiff,
    artifacts,
    oidcClaims,
    bountyId: Number(values['bounty-id']),
    namespace: values.namespace,
    proposer: values.proposer,
    requiredDomain: values['required-domain'],
    witnessQuorum: Number(values['witness-quorum']),
    payoutCents: values['payout-cents'] !== undefined ? Number(values['payout-cents']) : null,
    railType: values.rail,
    recipientVault: values['recipient-vault'] || null,
  });

  const verification = verifyDeliverableAttestationBundle(bundle);
  if (!verification.valid) {
    throw new Error(`Internal self-verification failed: ${verification.reason}`);
  }

  let submission = { submitted: false, mode: 'dry-run' };
  if (values.submit && !values['dry-run']) {
    if (!values.endpoint) {
      throw new Error('--submit requires --endpoint or MUABASE_ENDPOINT');
    }
    const proposeAction = bundle.actions.propose[0];
    const base = values.endpoint.replace(/\/$/, '');
    const url = `${base}/api/${proposeAction.service}/action/${proposeAction.method}`;
    const res = await fetchJsonWithTiming(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Muabase-Account': proposeAction.sender,
      },
      body: JSON.stringify(proposeAction.data),
    });
    submission = { submitted: res.ok, status: res.status, endpoint: url, response: res.parsed };
  }

  const output = { ...bundle, submission };
  const serialized = `${JSON.stringify(output, null, 2)}\n`;
  if (values.out) {
    writeFileSync(resolve(values.out), serialized, 'utf8');
  }
  process.stdout.write(serialized);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  runCli().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
