import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';
import { CANONICAL_SERVICE_SLUGS, CANONICAL_TERMINOLOGY } from './lib/catalog.mjs';
import { BLUEPRINTS_MANIFEST } from './lib/scaffold.mjs';

// Core psibase system service `producers` is used alongside Muabase's 15 canonical services in blueprints.
const VALID_SERVICES = new Set([...CANONICAL_SERVICE_SLUGS, 'producers']);
const BLUEPRINTS_WITH_GUIDES = BLUEPRINTS_MANIFEST.blueprints.filter((bp) => Boolean(bp.quickstartPath));
const HASH_FIELD_RE = /(?:^|_)hash$/;

function extractSdkTerminology(sdkI18nSource) {
  const match = sdkI18nSource.match(
    /export const CANONICAL_TERMINOLOGY:\s*readonly TerminologyEntry\[\]\s*=\s*(\[[\s\S]*?\n\]);/,
  );
  assert.ok(match, 'Could not parse CANONICAL_TERMINOLOGY array in sdk/headless-sdk/src/i18n.ts');
  return JSON.parse(JSON.stringify(vm.runInNewContext(`(${match[1]})`)));
}

test('GIVEN blueprints/manifest.json WHEN auditing all reference blueprints THEN files exist, CLI/SDK snippets use canonical slugs, and all action JSON blocks & 32-byte hashes validate', () => {
  assert.equal(BLUEPRINTS_WITH_GUIDES.length, 8);

  for (const bp of BLUEPRINTS_WITH_GUIDES) {
    const path = bp.quickstartPath;
    assert.ok(existsSync(path), `Missing blueprint guide: ${path}`);
    for (const svc of bp.services) {
      assert.ok(CANONICAL_SERVICE_SLUGS.has(svc), `Blueprint '${bp.id}' lists non-canonical service '${svc}'`);
    }

    const md = readFileSync(path, 'utf8');

    // Guard against fictional CLI drift, unresolvable IP subdomains, and syntax-breaking quotes
    assert.ok(!md.includes('psinode --database'), `${path} must not use fictional --database flag`);
    assert.ok(!md.includes('psibase create-account'), `${path} must not use fictional create-account subcommand`);
    assert.ok(!md.includes('psibase boot --host'), `${path} must use psibase -a ... boot -p ...`);
    assert.ok(!md.includes('psibase push --host'), `${path} must use psibase -a ... push <file>`);
    assert.ok(!/https?:\/\/[a-z0-9-]+\.127\.0\.0\.1/.test(md), `${path} must not use unresolvable *.127.0.0.1 subdomain URLs`);
    assert.ok(!md.includes("table: 'Ju'alahBountyTable'"), `${path} contains unescaped quote syntax error`);
    assert.ok(
      !/service:\s*['"](?:eval|tokenstream|claimcouncil|creditclear|lease-eng|claim-coun|mut-shield|cred-clear|tok-stream|waqf-treas|ext-vault|settle|takaful|evaluation|credential|guilds|subgroups|fractals)['"]/.test(md),
      `${path} uses non-canonical service slug`,
    );

    // Parse every fenced ```json block in blueprints declaring runnable action JSON
    if (bp.hasActionJson) {
      const jsonBlocks = [...md.matchAll(/```json\n([\s\S]*?)```/g)];
      assert.ok(jsonBlocks.length >= 2, `${path} should include runnable JSON action examples`);
      for (const [, raw] of jsonBlocks) {
        const parsed = JSON.parse(raw);
        assert.ok(Array.isArray(parsed), `${path} push JSON block must be an action array`);
        for (const action of parsed) {
          assert.ok(action.sender && action.service && action.method && action.data, 'Incomplete action object');
          assert.ok(VALID_SERVICES.has(action.service), `Non-canonical service '${action.service}' in ${path}`);
          for (const [key, val] of Object.entries(action.data)) {
            if (HASH_FIELD_RE.test(key) && typeof val === 'string' && !val.startsWith('<')) {
              const clean = val.replace(/^0x/i, '');
              assert.match(clean, /^[0-9a-fA-F]{64}$/, `${path} field '${key}' must be 64 hex chars, got length ${clean.length}`);
            }
          }
        }
      }
    }
  }
});

test('GIVEN docs, blueprints, Studio UI, and tools WHEN scanned for drifted service slugs or retired actions THEN only canonical Wasm slugs appear', () => {
  const STALE_SLUGS = [
    'claimcouncil',
    'creditclear',
    'tokenstream',
    'mutualshield',
    'psinode-saas',
    'auth-delegate',
    'lease-eng',
    'claim-coun',
    'mut-shield',
    'cred-clear',
    'tok-stream',
    'waqf-treas',
    'ext-vault',
    'takaful',
    'guilds',
    'subgroups',
    'fractals',
  ];
  const FILES = [
    'llms.txt',
    'compliance.md',
    'doc/MUABASE_SPEC.md',
    'doc/REGULATORY_THESIS.md',
    'doc/src/default-apps/README.md',
    'doc/src/blueprints/README.md',
    'packages/user/Groups/README.md',
    '.agents/skills/muabase/SKILL.md',
    '.agents/skills/muabase-humanitarian-waqf/SKILL.md',
    '.agents/skills/muabase-studio/SKILL.md',
    ...BLUEPRINTS_WITH_GUIDES.map((bp) => bp.quickstartPath),
    'packages/user/Studio/ui/src/lib/studio-data.ts',
    'packages/user/Studio/ui/src/lib/studio-cloud.ts',
    'packages/user/Studio/ui/src/context/studio-context.tsx',
    'packages/user/Studio/ui/src/components/agent-parity-bar.tsx',
    'packages/user/Studio/ui/src/pages/overview-page.tsx',
    'packages/user/Studio/ui/src/pages/actions-playground-page.tsx',
    'packages/user/Studio/ui/src/pages/invariants-studio-page.tsx',
    'packages/user/Studio/ui/src/pages/cloud-console-page.tsx',
    'tools/lib/catalog.mjs',
    'tools/lib/cloud.mjs',
    'tools/lib/scaffold.mjs',
  ];

  const RETIRED_ACTIONS = [
    'submitDamageClaim',
    'voteDamageClaim',
    'recordAttestation',
    "createJu'alahBounty",
    "resolveJu'alahBounty",
    "claimJu'alahReward",
    'createPod',
    'createTastemakerGuild',
    '@muabase/headless-sdk/recipes',
    'createRentalRecipe',
    'createDiningRecipe',
    'createCoopRecipe',
    'createHumanitarianRecipe',
  ];

  for (const file of FILES) {
    assert.ok(existsSync(file), `Missing audited file: ${file}`);
    const content = readFileSync(file, 'utf8');
    for (const stale of STALE_SLUGS) {
      const staleRe = new RegExp(`(?<![a-z0-9-])${stale.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}(?![a-z0-9-])`);
      assert.ok(
        !staleRe.test(content),
        `${file} must not reference stale service slug '${stale}'`,
      );
    }
    for (const retired of RETIRED_ACTIONS) {
      assert.ok(
        !content.includes(retired),
        `${file} must not reference retired action '${retired}' (use tenant-isolated composable primitives)`,
      );
    }
  }

  for (const path of ['llms.txt', 'compliance.md', '.agents/skills/muabase/SKILL.md']) {
    const md = readFileSync(path, 'utf8');
    for (const bad of ['"credentials"', '"settle"', '"evaluation"', '"credential"', '"branding"']) {
      assert.ok(!md.includes(bad), `${path} must not contain non-canonical service slug ${bad}`);
    }
  }

  const defaultAppsReadme = readFileSync('doc/src/default-apps/README.md', 'utf8');
  assert.ok(
    !defaultAppsReadme.includes('services (`branding`'),
    'doc/src/default-apps/README.md must not list branding as a canonical protocol service',
  );
});

test('GIVEN llms.txt, compliance.md, README.md, MUABASE_SPEC.md, AGENTS.md, and SDK i18n WHEN audited THEN canonical slugs, 30 terminology entries, wire schemas, and blueprint tables stay in sync', () => {
  // Guard against known AGENTS.md / SKILL.md contradictions & stale slugs
  const agentsMd = readFileSync('AGENTS.md', 'utf8');
  assert.ok(agentsMd.includes('`riskpool`'), 'AGENTS.md must list canonical slug riskpool');
  assert.ok(agentsMd.includes('`groups`'), 'AGENTS.md must list canonical slug groups');
  assert.ok(agentsMd.includes('`custody`'), 'AGENTS.md must list canonical slug custody');
  assert.ok(!agentsMd.includes('`claims`, `takaful`,'), 'AGENTS.md must not list legacy slug takaful as canonical');
  const skillMd = readFileSync('.agents/skills/muabase/SKILL.md', 'utf8');
  assert.ok(skillMd.includes('| `"riskpool"` |'), 'SKILL.md must list canonical slug riskpool');
  assert.ok(skillMd.includes('| `"groups"` |'), 'SKILL.md must list canonical slug groups');
  assert.ok(skillMd.includes('| `"custody"` |'), 'SKILL.md must list canonical slug custody');
  assert.ok(!skillMd.includes('"payrails", "waqf", "muamalat"'), 'SKILL.md must use "escrow" instead of stale "muamalat"');
  assert.ok(!skillMd.includes('"eval" Condorcet'), 'SKILL.md must use canonical "evals" instead of "eval"');
  assert.ok(
    skillMd.includes('configurePeriodPolicy') && skillMd.includes('releasePeriodTranche'),
    'SKILL.md must document configurePeriodPolicy and releasePeriodTranche',
  );
  const llmsTxt = readFileSync('llms.txt', 'utf8');
  assert.ok(
    llmsTxt.includes('configurePeriodPolicy') && llmsTxt.includes('releasePeriodTranche'),
    'llms.txt must document configurePeriodPolicy and releasePeriodTranche',
  );
  const blueprintsManifestRaw = readFileSync('blueprints/manifest.json', 'utf8');
  assert.ok(
    !blueprintsManifestRaw.includes('shurut-capped bounty tranches'),
    'blueprints/manifest.json must use period tranches instead of bounty tranches',
  );

  // Verify doc/MUABASE_SPEC.md carries all normative wire, proof, and ABI identifiers
  const muabaseSpec = readFileSync('doc/MUABASE_SPEC.md', 'utf8');
  for (const wireId of [
    'muabase.intent.v1',
    'veritrie.state_proof.v1',
    'veritrie.range_proof.v1',
    'veritrie.diff_proof.v1',
    'muabase.service_abi.v1',
    'muabase.cloud.v1',
    'muabase.exit_snapshot.v1',
  ]) {
    assert.ok(muabaseSpec.includes(wireId), `doc/MUABASE_SPEC.md missing normative schema '${wireId}'`);
  }

  // Verify exact field-by-field parity between sdk/headless-sdk/src/i18n.ts and spec/protocol-manifest.json
  const protocolManifest = JSON.parse(readFileSync('spec/protocol-manifest.json', 'utf8'));
  const sdkI18nEntries = extractSdkTerminology(readFileSync('sdk/headless-sdk/src/i18n.ts', 'utf8'));
  assert.equal(CANONICAL_TERMINOLOGY.length, 30);
  assert.deepEqual(
    sdkI18nEntries,
    protocolManifest.terminology,
    'sdk/headless-sdk/src/i18n.ts CANONICAL_TERMINOLOGY must match spec/protocol-manifest.json 1:1',
  );

  const docTargets = ['llms.txt', 'compliance.md', 'README.md'];
  const docContents = Object.fromEntries(docTargets.map((p) => [p, readFileSync(p, 'utf8')]));
  for (const entry of CANONICAL_TERMINOLOGY) {
    for (const docPath of docTargets) {
      assert.ok(
        docContents[docPath].includes(`\`${entry.key}\``),
        `${docPath} missing canonical terminology key \`${entry.key}\``,
      );
    }
  }

  // Verify README.md and doc/src/blueprints/README.md blueprint tables stay aligned with blueprints/manifest.json
  const readmeLines = docContents['README.md'].split('\n');
  const bookBpLines = readFileSync('doc/src/blueprints/README.md', 'utf8').split('\n');
  const summaryMd = readFileSync('doc/src/SUMMARY.md', 'utf8');
  const llmsIndex = readFileSync('llms.txt', 'utf8');
  for (const bp of BLUEPRINTS_WITH_GUIDES) {
    const fileBase = `${bp.slug}.md`;
    const readmeRow = readmeLines.find((l) => l.startsWith('|') && l.includes(`(${bp.quickstartPath})`));
    const bookRow = bookBpLines.find((l) => l.startsWith('|') && l.includes(`(${fileBase})`));
    assert.ok(readmeRow, `README.md missing blueprint table row for ${bp.quickstartPath}`);
    assert.ok(bookRow, `doc/src/blueprints/README.md missing blueprint table row for ${fileBase}`);
    // Titles come from blueprints/manifest.json verbatim
    assert.ok(readmeRow.startsWith(`| **${bp.title}** |`), `README.md row for ${bp.slug} must use manifest title`);
    assert.ok(bookRow.startsWith(`| **${bp.title}** |`), `doc/src/blueprints/README.md row for ${bp.slug} must use manifest title`);
    assert.ok(summaryMd.includes(`[${bp.title}](blueprints/${fileBase})`), `doc/src/SUMMARY.md must use manifest title for ${bp.slug}`);
    assert.ok(llmsIndex.includes(`[${bp.title} (\`${bp.quickstartPath}\`)]`), `llms.txt must use manifest title for ${bp.slug}`);
    for (const svc of bp.services) {
      assert.ok(readmeRow.includes(`\`${svc}\``), `README.md row for ${bp.slug} missing service \`${svc}\``);
      assert.ok(bookRow.includes(`\`${svc}\``), `doc/src/blueprints/README.md row for ${bp.slug} missing service \`${svc}\``);
    }
  }
});

test('GIVEN Muabase user Wasm service packages WHEN auditing CMakeLists.txt, Cargo.toml, and service slugs THEN every package is wired for build, default bundles, index, install, CTest, and 1:1 slug parity', () => {
  const alignedPkgs = [
    { pkg: 'Claims', slug: 'claims', inPrivDefault: true },
    { pkg: 'Custody', slug: 'custody', inPrivDefault: true },
    { pkg: 'Escrow', slug: 'escrow', inPrivDefault: true },
    { pkg: 'Groups', slug: 'groups', inPrivDefault: true },
    { pkg: 'Lease', slug: 'lease', inPrivDefault: true },
    { pkg: 'Netting', slug: 'netting', inPrivDefault: true },
    { pkg: 'Payrails', slug: 'payrails', inPrivDefault: true },
    { pkg: 'RiskPool', slug: 'riskpool', inPrivDefault: true },
    { pkg: 'Waqf', slug: 'waqf', inPrivDefault: true },
    { pkg: 'Yields', slug: 'yields', inPrivDefault: false },
  ];
  const rootCmake = readFileSync('CMakeLists.txt', 'utf8');
  const pkgsCmake = readFileSync('packages/CMakeLists.txt', 'utf8');
  const userCargo = readFileSync('packages/user/Cargo.toml', 'utf8');

  const extractBlock = (re, label) => {
    const m = rootCmake.match(re);
    assert.ok(m, `CMakeLists.txt missing ${label} block`);
    return m[0];
  };

  const devDefault = extractBlock(/OUTPUT \$\{SERVICE_DIR\}\/DevDefault\.psi[\s\S]*?\n\)/, 'DevDefault');
  const prodDefault = extractBlock(/OUTPUT \$\{SERVICE_DIR\}\/ProdDefault\.psi[\s\S]*?\n\)/, 'ProdDefault');
  const privDefault = extractBlock(/OUTPUT \$\{SERVICE_DIR\}\/PrivDefault\.psi[\s\S]*?\n\)/, 'PrivDefault');
  const pkgIndex = extractBlock(/write_package_index\(package-index[\s\S]*?\)/, 'package-index');
  const installBlock = extractBlock(/install\(\s*FILES \$\{SERVICE_DIR\}\/index\.json[\s\S]*?COMPONENT ServerData\)/, 'ServerData install');

  for (const { pkg, slug, inPrivDefault } of alignedPkgs) {
    assert.ok(CANONICAL_SERVICE_SLUGS.has(slug), `${pkg} slug '${slug}' missing from CANONICAL_SERVICE_SLUGS`);
    assert.ok(userCargo.includes(`"${pkg}"`), `packages/user/Cargo.toml missing member ${pkg}`);
    assert.ok(
      pkgsCmake.includes(`add_usr_cargo_psibase_test(${pkg})`),
      `packages/CMakeLists.txt missing add_usr_cargo_psibase_test(${pkg})`,
    );
    assert.ok(
      rootCmake.includes(`OUTPUT \${SERVICE_DIR}/${pkg}.psi`) &&
        rootCmake.includes(`PATH packages/user/${pkg}`),
      `CMakeLists.txt missing cargo_psibase_package target for ${pkg}`,
    );
    const wordRe = new RegExp(`\\b${pkg}\\b`);
    assert.match(devDefault, wordRe, `DevDefault missing ${pkg}`);
    assert.match(prodDefault, wordRe, `ProdDefault missing ${pkg}`);
    if (inPrivDefault) {
      assert.match(privDefault, wordRe, `PrivDefault missing ${pkg}`);
    }
    assert.match(pkgIndex, wordRe, `package-index missing ${pkg}`);
    assert.ok(
      installBlock.includes(`\${SERVICE_DIR}/${pkg}.psi`),
      `ServerData install missing \${SERVICE_DIR}/${pkg}.psi`,
    );

    const pkgToml = readFileSync(`packages/user/${pkg}/Cargo.toml`, 'utf8');
    const svcToml = readFileSync(`packages/user/${pkg}/service/Cargo.toml`, 'utf8');
    const svcLib = readFileSync(`packages/user/${pkg}/service/src/lib.rs`, 'utf8');
    assert.ok(pkgToml.includes(`name = "${slug}-pkg"`), `${pkg}/Cargo.toml must name crate "${slug}-pkg"`);
    assert.ok(pkgToml.includes(`package-name = "${pkg}"`), `${pkg}/Cargo.toml must set package-name = "${pkg}"`);
    assert.ok(pkgToml.includes(`services = ["${slug}"]`), `${pkg}/Cargo.toml must list services = ["${slug}"]`);
    assert.ok(svcToml.includes(`name = "${slug}"`), `${pkg}/service/Cargo.toml must name crate "${slug}"`);
    assert.ok(
      svcLib.includes(`#[psibase::service(name = "${slug}"`),
      `${pkg}/service/src/lib.rs must declare #[psibase::service(name = "${slug}"...)]`,
    );
  }
});

test('GIVEN spec/protocol-manifest.json and blueprints/manifest.json WHEN audited against SDK and Studio THEN canonical slugs and registries stay in sync', () => {
  const manifest = JSON.parse(readFileSync('spec/protocol-manifest.json', 'utf8'));
  assert.equal(manifest.services.length, 15);
  assert.equal(manifest.terminology.length, 30);

  const expectedTrustTiers = [
    'VERIFIABLE',
    'FALSIFIABLE',
    'ATTESTED',
    'ACCOUNTABLE',
    'AUDITABLE',
    'PROBABILISTIC',
    'OPAQUE',
  ];
  assert.deepEqual(manifest.invariants?.trustTiers, expectedTrustTiers);
  const coreProfile = manifest.invariants?.deploymentProfiles?.coreKernel?.services ?? [];
  const domainProfile = manifest.invariants?.deploymentProfiles?.optInDomain?.services ?? [];
  assert.equal(coreProfile.length + domainProfile.length, 15);
  assert.deepEqual(
    new Set([...coreProfile, ...domainProfile]),
    CANONICAL_SERVICE_SLUGS,
    'deploymentProfiles must partition all 15 canonical service slugs cleanly',
  );
  const bpManifest = JSON.parse(readFileSync('blueprints/manifest.json', 'utf8'));
  const trustTierSet = new Set(expectedTrustTiers);
  for (const bp of bpManifest.blueprints) {
    assert.ok(trustTierSet.has(bp.trustTier), `Blueprint '${bp.id}' has invalid trustTier '${bp.trustTier}'`);
    for (const et of bp.edgeTrustTiers ?? []) {
      assert.ok(trustTierSet.has(et), `Blueprint '${bp.id}' has invalid edgeTrustTier '${et}'`);
    }
  }

  for (const termEntry of manifest.terminology) {
    assert.ok(
      CANONICAL_SERVICE_SLUGS.has(termEntry.service),
      `Terminology key '${termEntry.key}' references non-canonical service '${termEntry.service}'`,
    );
  }
  assert.equal(manifest.invariants?.circleDefaults?.defaultMinSize, 3);
  assert.equal(manifest.invariants?.circleDefaults?.defaultMaxSize, 7);

  const sdkServicesTs = readFileSync('sdk/headless-sdk/src/services/slugs.ts', 'utf8');
  assert.ok(!sdkServicesTs.includes('"guilds"'), 'sdk/headless-sdk/src/services/slugs.ts must not contain legacy slug "guilds"');
  for (const svc of manifest.services) {
    assert.ok(
      sdkServicesTs.includes(`"${svc.slug}"`),
      `sdk/headless-sdk/src/services/slugs.ts missing canonical slug "${svc.slug}" from spec/protocol-manifest.json`,
    );
  }

  const groupsSvc = manifest.services.find((s) => s.slug === 'groups');
  assert.ok(groupsSvc, 'spec/protocol-manifest.json missing groups service');
  const groupsParityFiles = [
    'packages/user/Groups/service/src/lib.rs',
    'rust/psibase/src/services/groups.rs',
    'sdk/headless-sdk/src/services/groups.ts',
  ];
  for (const filePath of groupsParityFiles) {
    const text = readFileSync(filePath, 'utf8');
    for (const action of groupsSvc.actions) {
      assert.ok(text.includes(action), `${filePath} missing aligned groups action '${action}'`);
    }
  }

  const riskpoolSvc = manifest.services.find((s) => s.slug === 'riskpool');
  assert.deepEqual(riskpoolSvc?.actions, ['contribute', 'disbursePayout', 'disburseTriagedPayout', 'distributeSurplus']);
  const riskpoolParityFiles = [
    'packages/user/RiskPool/service/src/lib.rs',
    'rust/psibase/src/services/riskpool.rs',
    'sdk/headless-sdk/src/services/riskpool.ts',
    'llms.txt',
    '.agents/skills/muabase/SKILL.md',
  ];
  for (const filePath of riskpoolParityFiles) {
    const text = readFileSync(filePath, 'utf8');
    for (const action of riskpoolSvc.actions) {
      assert.ok(text.includes(action), `${filePath} missing aligned riskpool action '${action}'`);
    }
    assert.ok(!text.includes('disburseClaim'), `${filePath} must not contain stale action 'disburseClaim'`);
    assert.ok(!text.includes('rebateSurplus'), `${filePath} must not contain stale action 'rebateSurplus'`);
  }

  const studioDataTs = readFileSync('packages/user/Studio/ui/src/lib/studio-data.ts', 'utf8');
  assert.ok(
    studioDataTs.includes('spec/protocol-manifest.json'),
    'Studio studio-data.ts must derive canonical services & terminology from spec/protocol-manifest.json',
  );

  // Verify every blueprint with a guide has a matching mdBook include under doc/src/blueprints/
  for (const bp of BLUEPRINTS_WITH_GUIDES) {
    const shimPath = `doc/src/blueprints/${bp.slug}.md`;
    assert.ok(existsSync(shimPath), `Missing mdBook blueprint shim: ${shimPath}`);
    assert.ok(
      readFileSync(shimPath, 'utf8').includes(`../../../${bp.quickstartPath}`),
      `${shimPath} must include ${bp.quickstartPath}`,
    );
  }
});
