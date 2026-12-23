import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { CANONICAL_SERVICE_SLUGS, CANONICAL_TERMINOLOGY } from "./lib/catalog.mjs";
import { BLUEPRINTS_MANIFEST } from "./lib/scaffold.mjs";
import {
  BUNDLE_FILES,
  REPO_ROOT,
  collectSections,
  generateLlmsFull,
} from "./generate-llms-full.mjs";

const GEN_SCRIPT = resolve(REPO_ROOT, "tools", "generate-llms-full.mjs");

test("GIVEN llms.txt and spec/protocol-manifest.json WHEN audited THEN all 15 services, actions, GraphQL queries, and 30 dual-locale entries match", () => {
  const manifest = JSON.parse(readFileSync(resolve(REPO_ROOT, "spec", "protocol-manifest.json"), "utf8"));
  const llmsTxt = readFileSync(resolve(REPO_ROOT, "llms.txt"), "utf8");
  assert.equal(manifest.terminology.length, 30);
  assert.equal(CANONICAL_TERMINOLOGY.length, 30);

  for (const svc of manifest.services) {
    assert.ok(llmsTxt.includes(`"${svc.slug}"`), `llms.txt missing canonical slug "${svc.slug}"`);
    for (const action of svc.actions || []) {
      assert.ok(llmsTxt.includes(action), `llms.txt missing action ${svc.slug}.${action}`);
    }
    for (const query of svc.graphqlQueries || []) {
      assert.ok(llmsTxt.includes(query), `llms.txt missing GraphQL query ${svc.slug}.${query}`);
    }
  }

  for (const term of manifest.terminology) {
    assert.ok(llmsTxt.includes(`\`${term.key}\``), `llms.txt missing terminology key \`${term.key}\``);
    assert.ok(llmsTxt.includes(term.institutional), `llms.txt missing institutional term for ${term.key}`);
    assert.ok(llmsTxt.includes(term.muamalat), `llms.txt missing muamalat term for ${term.key}`);
  }
});

test("GIVEN llms-full.txt WHEN audited against canonical manifests and generator THEN stays byte-for-byte in sync with all services, terminology keys, and blueprints", () => {
  const outPath = resolve(REPO_ROOT, "llms-full.txt");
  assert.ok(existsSync(outPath), "llms-full.txt must exist at repository root");

  const actual = readFileSync(outPath, "utf8");
  const expected = generateLlmsFull(REPO_ROOT);
  assert.equal(
    actual,
    expected,
    "llms-full.txt is out of date; regenerate with: node tools/generate-llms-full.mjs",
  );

  // Every canonical service slug is mapped and documented
  assert.ok(!actual.includes("(unmapped)"), "All canonical services must have mapped package paths");
  for (const slug of CANONICAL_SERVICE_SLUGS) {
    assert.ok(actual.includes(`\`${slug}\``), `llms-full.txt missing canonical service slug \`${slug}\``);
  }

  // Every canonical terminology key is present
  for (const entry of CANONICAL_TERMINOLOGY) {
    assert.ok(
      actual.includes(`\`${entry.key}\``),
      `llms-full.txt missing canonical terminology key \`${entry.key}\``,
    );
  }

  // Every blueprint guide in blueprints/manifest.json is embedded
  const guides = BLUEPRINTS_MANIFEST.blueprints.filter((bp) => Boolean(bp.quickstartPath));
  for (const bp of guides) {
    assert.ok(
      actual.includes(`### FILE: \`${bp.quickstartPath}\``),
      `llms-full.txt missing blueprint guide ${bp.quickstartPath}`,
    );
  }

  // Sections are non-empty and deterministic
  const sections = collectSections(REPO_ROOT);
  assert.equal(sections.length, 7);
  for (const section of sections) {
    assert.ok(section.files.length > 0, `Section '${section.id}' must include at least one file`);
  }
});

test("GIVEN tools/generate-llms-full.mjs CLI WHEN invoked with --check, --list-sections, --section, and --bundle THEN all modes work cleanly", () => {
  const checkOut = execFileSync(process.execPath, [GEN_SCRIPT, "--check"], { encoding: "utf8" });
  assert.match(checkOut, /^OK: llms-full\.txt is up to date/);

  const listOut = execFileSync(process.execPath, [GEN_SCRIPT, "--list-sections"], { encoding: "utf8" });
  assert.match(listOut, /orientation/);
  assert.match(listOut, /docs/);
  assert.match(listOut, /api/);

  const docsSlice = execFileSync(
    process.execPath,
    [GEN_SCRIPT, "--section", "docs", "--stdout"],
    { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 },
  );
  assert.ok(docsSlice.includes("### FILE: `doc/MUABASE_SPEC.md`"));
  assert.ok(docsSlice.includes("### FILE: `doc/REGULATORY_THESIS.md`"));
  assert.ok(!docsSlice.includes("### FILE: `sdk/headless-sdk/src/client.ts`"));
  assert.ok(!docsSlice.includes("### FILE: `rust/muabase_core/src/lib.rs`"));

  const tmpDir = mkdtempSync(join(tmpdir(), "muabase-llm-bundle-"));
  try {
    const bundleOut = execFileSync(process.execPath, [GEN_SCRIPT, "--bundle", tmpDir], {
      encoding: "utf8",
    });
    assert.match(bundleOut, /Exported 7 upload-ready LLM context files/);
    assert.ok(existsSync(join(tmpDir, "00-llms-index.txt")));
    for (const spec of BUNDLE_FILES) {
      const p = join(tmpDir, spec.filename);
      assert.ok(existsSync(p), `Missing bundled file ${spec.filename}`);
      assert.ok(readFileSync(p, "utf8").length > 500, `Bundled file ${spec.filename} unexpectedly small`);
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
