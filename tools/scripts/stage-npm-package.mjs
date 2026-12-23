#!/usr/bin/env node
/**
 * Zero-dependency npm packager for @muabase/cli and @muabase/mcp.
 *
 * Keeps direct in-repo execution (`node tools/muabase-cli/bin/muabase.mjs` and
 * `node tools/muabase-mcp/bin/muabase-mcp.mjs`) working with zero build step,
 * while staging self-contained `dist/` directories for `npm pack` / `npm publish`
 * with all shared `tools/lib/*.mjs`, `verify-merkle-proof.mjs`, and static
 * docs/skills assets bundled inside the package root.
 */
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { QUICKSTART_FILES } from "../muabase-mcp/src/schemas.mjs";
import { SKILL_NAMES } from "../lib/agent-targets.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const TOOLS_DIR = resolve(__dirname, "..");
const REPO_ROOT = resolve(TOOLS_DIR, "..");

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
}

function copyRewritten(srcPath, destPath, replacements = [], executable = false) {
  ensureDir(dirname(destPath));
  let content = readFileSync(srcPath, "utf8");
  for (const [pattern, replacement] of replacements) {
    content = content.replace(pattern, replacement);
  }
  writeFileSync(destPath, content, "utf8");
  if (executable) {
    chmodSync(destPath, 0o755);
  }
}

function copyStaticFile(srcPath, destPath) {
  if (!existsSync(srcPath)) {
    throw new Error(`Required static asset missing: ${srcPath}`);
  }
  ensureDir(dirname(destPath));
  copyFileSync(srcPath, destPath);
}

function copyCommonAssets(distDir) {
  const assetsDir = join(distDir, "assets");
  copyStaticFile(join(REPO_ROOT, "llms.txt"), join(assetsDir, "llms.txt"));
  copyStaticFile(
    join(REPO_ROOT, "spec", "protocol-manifest.json"),
    join(assetsDir, "spec", "protocol-manifest.json"),
  );
  copyStaticFile(
    join(REPO_ROOT, "blueprints", "manifest.json"),
    join(assetsDir, "blueprints", "manifest.json"),
  );

  for (const skill of SKILL_NAMES) {
    copyStaticFile(
      join(REPO_ROOT, ".agents", "skills", skill, "SKILL.md"),
      join(assetsDir, "skills", skill, "SKILL.md"),
    );
  }

  for (const relPath of Object.values(QUICKSTART_FILES)) {
    copyStaticFile(join(REPO_ROOT, relPath), join(assetsDir, relPath));
  }
}

function assertSelfContained(distDir) {
  const escapingImportRe = /(?:from|import\s*\()\s*["']\.\.\/\.\.\//g;

  function walk(dir) {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) {
        walk(full);
      } else if (entry.endsWith(".mjs")) {
        const text = readFileSync(full, "utf8");
        if (escapingImportRe.test(text)) {
          throw new Error(`Staged module escapes package root via '../../': ${full}`);
        }
      }
    }
  }

  walk(distDir);
}

function listLibModules() {
  return readdirSync(join(TOOLS_DIR, "lib"))
    .filter((file) => file.endsWith(".mjs"))
    .sort();
}

const MCP_SRC_FILES = [
  "schemas.mjs",
  "server.mjs",
  "stdio.mjs",
];

function stageMcpSources(distDir) {
  copyRewritten(
    join(TOOLS_DIR, "muabase-mcp", "bin", "muabase-mcp.mjs"),
    join(distDir, "bin", "muabase-mcp.mjs"),
    [],
    true,
  );

  for (const file of MCP_SRC_FILES) {
    copyRewritten(
      join(TOOLS_DIR, "muabase-mcp", "src", file),
      join(distDir, "src", file),
      [
        [/from "\.\.\/\.\.\/lib\//g, 'from "../lib/'],
        [/import\("\.\.\/\.\.\/verify-merkle-proof\.mjs"\)/g, 'import("../verify-merkle-proof.mjs")'],
      ],
    );
  }

  copyRewritten(
    join(TOOLS_DIR, "checkpoint-anchor.mjs"),
    join(distDir, "checkpoint-anchor.mjs"),
    [],
    true,
  );

  copyRewritten(
    join(TOOLS_DIR, "verify-merkle-proof.mjs"),
    join(distDir, "verify-merkle-proof.mjs"),
    [],
    true,
  );
}

export function stageMcp() {
  const pkgDir = join(TOOLS_DIR, "muabase-mcp");
  const distDir = join(pkgDir, "dist");
  rmSync(distDir, { recursive: true, force: true });
  ensureDir(distDir);

  stageMcpSources(distDir);
  for (const file of listLibModules()) {
    copyStaticFile(join(TOOLS_DIR, "lib", file), join(distDir, "lib", file));
  }
  copyCommonAssets(distDir);
  assertSelfContained(distDir);
  return distDir;
}

export function stageCli() {
  const pkgDir = join(TOOLS_DIR, "muabase-cli");
  const distDir = join(pkgDir, "dist");
  rmSync(distDir, { recursive: true, force: true });
  ensureDir(distDir);

  copyRewritten(
    join(TOOLS_DIR, "muabase-cli", "bin", "muabase.mjs"),
    join(distDir, "bin", "muabase.mjs"),
    [
      [/from "\.\.\/\.\.\/lib\//g, 'from "../lib/'],
      [/from "\.\.\/\.\.\/muabase-mcp\/src\//g, 'from "../src/'],
      [/from "\.\.\/\.\.\/muabase-agent-setup\.mjs"/g, 'from "../lib/muabase-agent-setup.mjs"'],
    ],
    true,
  );

  stageMcpSources(distDir);

  for (const file of listLibModules()) {
    copyStaticFile(join(TOOLS_DIR, "lib", file), join(distDir, "lib", file));
  }

  copyRewritten(
    join(TOOLS_DIR, "muabase-agent-setup.mjs"),
    join(distDir, "lib", "muabase-agent-setup.mjs"),
    [[/from "\.\/lib\/agent-targets\.mjs"/g, 'from "./agent-targets.mjs"']],
  );

  copyCommonAssets(distDir);
  assertSelfContained(distDir);
  return distDir;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const target = process.argv[2] || "all";
  if (target === "mcp") {
    const out = stageMcp();
    process.stderr.write(`Staged @muabase/mcp -> ${out}\n`);
  } else if (target === "cli") {
    const out = stageCli();
    process.stderr.write(`Staged @muabase/cli -> ${out}\n`);
  } else if (target === "all") {
    process.stderr.write(`Staged @muabase/mcp -> ${stageMcp()}\n`);
    process.stderr.write(`Staged @muabase/cli -> ${stageCli()}\n`);
  } else {
    console.error(`Unknown staging target '${target}'. Expected: mcp | cli | all`);
    process.exit(1);
  }
}
