#!/usr/bin/env node
/**
 * Deterministic, zero-dependency generator for Muabase's `llms-full.txt`
 * and modular LLM context slices/bundles.
 *
 * Compiles the authoritative Muabase documentation, canonical manifests,
 * specifications, benchmarks, agent skills, reference blueprints, TypeScript
 * Headless SDK, C++20 `veritrie` headers, and Rust `muabase_core` modules
 * into LLM-ready Markdown files following the llmstxt.org convention.
 *
 * Usage:
 *   node tools/generate-llms-full.mjs                           # write ./llms-full.txt
 *   node tools/generate-llms-full.mjs --check                   # verify ./llms-full.txt is up to date
 *   node tools/generate-llms-full.mjs --list-sections           # show sections, presets, and token sizes
 *   node tools/generate-llms-full.mjs --section docs --out ...  # emit a focused section/preset slice
 *   node tools/generate-llms-full.mjs --section api --stdout    # stream slice to stdout (e.g. pipe to pbcopy)
 *   node tools/generate-llms-full.mjs --bundle <dir>            # export upload-ready multi-file folder
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(__dirname, "..");

const SERVICE_PACKAGE_MAP = {
  tokens: "packages/user/Tokens",
  lease: "packages/user/Lease",
  "staged-tx": "packages/system/StagedTx",
  evals: "packages/user/Evaluations",
  claims: "packages/user/Claims",
  riskpool: "packages/user/RiskPool",
  payrails: "packages/user/Payrails",
  netting: "packages/user/Netting",
  yields: "packages/user/Yields",
  "auth-delg": "packages/system/AuthDelegate",
  creds: "packages/system/Credentials",
  waqf: "packages/user/Waqf",
  escrow: "packages/user/Escrow",
  custody: "packages/user/Custody",
  groups: "packages/user/Groups",
};

export const SECTION_PRESETS = {
  all: ["orientation", "manifests", "specs", "skills", "blueprints", "sdk", "core"],
  docs: ["orientation", "manifests", "specs", "skills", "blueprints"],
  api: ["orientation", "manifests", "sdk"],
};

export const BUNDLE_FILES = [
  { filename: "01-orientation-and-manifests.txt", sections: ["orientation", "manifests"] },
  { filename: "02-specs-and-compliance.txt", sections: ["specs"] },
  { filename: "03-skills-and-tooling.txt", sections: ["skills"] },
  { filename: "04-blueprints.txt", sections: ["blueprints"] },
  { filename: "05-sdk.txt", sections: ["sdk"] },
  { filename: "06-core-engine.txt", sections: ["core"] },
];

const EXT_TO_LANG = {
  ".json": "json",
  ".ts": "typescript",
  ".tsx": "tsx",
  ".mjs": "javascript",
  ".js": "javascript",
  ".rs": "rust",
  ".hpp": "cpp",
  ".h": "cpp",
  ".cpp": "cpp",
  ".toml": "toml",
};

function listFilesSorted(dirPath, ext, repoRoot) {
  if (!existsSync(dirPath)) return [];
  const results = [];
  const entries = readdirSync(dirPath).sort((a, b) => a.localeCompare(b));
  for (const entry of entries) {
    const full = join(dirPath, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...listFilesSorted(full, ext, repoRoot));
    } else if (entry.endsWith(ext)) {
      results.push(relative(repoRoot, full).replace(/\\/g, "/"));
    }
  }
  return results;
}

function listSdkFiles(repoRoot) {
  const sdkSrc = join(repoRoot, "sdk", "ts", "src");
  const topLevel = readdirSync(sdkSrc)
    .filter((f) => f.endsWith(".ts") && statSync(join(sdkSrc, f)).isFile())
    .sort((a, b) => a.localeCompare(b))
    .map((f) => `sdk/ts/src/${f}`);

  const services = listFilesSorted(join(sdkSrc, "services"), ".ts", repoRoot);
  const react = listFilesSorted(join(sdkSrc, "react"), ".ts", repoRoot);
  return [...topLevel, ...services, ...react];
}

function safeFence(content) {
  let maxRun = 0;
  for (const m of content.matchAll(/`+/g)) {
    if (m[0].length > maxRun) maxRun = m[0].length;
  }
  return "`".repeat(Math.max(3, maxRun + 1));
}

export function collectSections(repoRoot = REPO_ROOT) {
  const blueprintsManifestPath = join(repoRoot, "blueprints", "manifest.json");
  const blueprintsManifest = JSON.parse(readFileSync(blueprintsManifestPath, "utf8"));
  const blueprintFiles = blueprintsManifest.blueprints
    .filter((bp) => Boolean(bp.quickstartPath))
    .map((bp) => ({
      path: bp.quickstartPath,
      label: `${bp.title} (\`${bp.id}\`)`,
    }));

  const sdkFiles = listSdkFiles(repoRoot).map((path) => ({ path, label: path }));
  const veritrieBase = existsSync(join(repoRoot, "libraries", "veritrie", "include", "veritrie"))
    ? "libraries/veritrie"
    : existsSync(join(repoRoot, "..", "VeriTrie", "include", "veritrie"))
      ? "../VeriTrie"
      : existsSync(join(repoRoot, "..", "veritrie", "include", "veritrie"))
        ? "../veritrie"
        : "libraries/veritrie";
  const cppIncludeDir = join(repoRoot, veritrieBase, "include", "veritrie");
  const cppHeaders = existsSync(cppIncludeDir)
    ? readdirSync(cppIncludeDir)
        .filter((f) => f.endsWith(".hpp") && statSync(join(cppIncludeDir, f)).isFile())
        .sort((a, b) => a.localeCompare(b))
        .map((f) => `${veritrieBase}/include/veritrie/${f}`)
        .map((path) => ({ path, label: path }))
    : [];
  const rustCoreFiles = listFilesSorted(
    join(repoRoot, "rust", "muabase_core", "src"),
    ".rs",
    repoRoot,
  ).map((path) => ({ path, label: path }));

  return [
    {
      id: "part-1",
      slug: "orientation",
      title: "Part 1: Core Orientation, Design Convictions & Agent Rules",
      files: [
        { path: "llms.txt", label: "Canonical Machine Context & Quick Reference" },
        { path: "OPINIONS.md", label: "Design Convictions & Architectural Trade-offs" },
        { path: "AGENTS.md", label: "AI Agent Instructions & Hard Rules" },
      ],
    },
    {
      id: "part-2",
      slug: "manifests",
      title: "Part 2: Canonical Machine Manifests (Single Source of Truth)",
      files: [
        { path: "spec/protocol-manifest.json", label: "15 Wasm Services, 30 Dual-Locale Keys & Invariants" },
        { path: "blueprints/manifest.json", label: "Unified Capability-Tagged Reference Blueprints Registry" },
      ],
    },
    {
      id: "part-3",
      slug: "specs",
      title: "Part 3: Specifications, Jurisprudence, Verifiable Frontends & Benchmarks",
      files: [
        { path: "doc/MUABASE_SPEC.md", label: "Muabase Technical Specification" },
        { path: "compliance.md", label: "Ethical & Shariah Compliance Specification (Fiqh al-Mu'amalat)" },
        { path: "doc/REGULATORY_THESIS.md", label: "Software-as-Free-Speech, Continuous Solvency & Toil Automation Thesis" },
        { path: "doc/src/default-apps/sites.md", label: "Verifiable On-Chain Frontends (`sites`) & CSP Isolation" },
        { path: "bench/README.md", label: "Reproducible Storage, Fanout & Merkle Benchmarks" },
        { path: `${veritrieBase}/README.md`, label: "VeriTrie Hermetic Storage Engine Architecture & Trade-offs" },
        { path: "doc/AGENT_SETUP.md", label: "One-Command Multi-Agent & MCP Setup Guide" },
        { path: "doc/BUILD_FROM_SOURCE.md", label: "Building Muabase from Source" },
        { path: "CONTRIBUTING.md", label: "Contributing Guide & Fast Local Checks" },
        { path: "SECURITY.md", label: "Security Policy" },
      ],
    },
    {
      id: "part-4",
      slug: "skills",
      title: "Part 4: Agent Skills & Zero-Dependency CLI / MCP Tooling",
      files: [
        { path: ".agents/skills/muabase/SKILL.md", label: "Core Muabase Skill" },
        { path: "tools/muabase-cli/README.md", label: "@muabase/cli Reference" },
        { path: "tools/muabase-mcp/README.md", label: "@muabase/mcp Server Reference" },
      ],
    },
    {
      id: "part-5",
      slug: "blueprints",
      title: "Part 5: Reference App Blueprints",
      files: blueprintFiles,
    },
    {
      id: "part-6",
      slug: "sdk",
      title: "Part 6: `@muabase/sdk` Public API & Service Clients",
      files: sdkFiles,
    },
    {
      id: "part-7",
      slug: "core",
      title: "Part 7: Core Engine Interfaces (`veritrie` C++20 Headers & `muabase_core` Rust)",
      files: [...cppHeaders, ...rustCoreFiles],
    },
  ];
}

export function resolveSelectedSections(allSections, selectorList) {
  if (!selectorList || selectorList.length === 0) {
    return allSections;
  }

  const wanted = new Set();
  const validSlugs = new Set(allSections.map((s) => s.slug));
  const validIds = new Set(allSections.map((s) => s.id));

  for (const raw of selectorList) {
    for (const token of String(raw).split(",")) {
      const key = token.trim().toLowerCase();
      if (!key) continue;
      if (SECTION_PRESETS[key]) {
        for (const slug of SECTION_PRESETS[key]) wanted.add(slug);
      } else if (validSlugs.has(key)) {
        wanted.add(key);
      } else if (validIds.has(key)) {
        const match = allSections.find((s) => s.id === key);
        if (match) wanted.add(match.slug);
      } else {
        const allowed = [...Object.keys(SECTION_PRESETS), ...validSlugs, ...validIds].join(", ");
        throw new Error(`Unknown section/preset '${token}'. Allowed: ${allowed}`);
      }
    }
  }

  const selected = allSections.filter((s) => wanted.has(s.slug));
  if (selected.length === 0) {
    throw new Error("No sections matched the provided --section / --part filter.");
  }
  return selected;
}

function buildRepositoryMap(repoRoot) {
  const protocolManifest = JSON.parse(
    readFileSync(join(repoRoot, "spec", "protocol-manifest.json"), "utf8"),
  );

  const lines = [
    "## Repository Architecture Map",
    "",
    "| Layer | Path | Purpose |",
    "| :--- | :--- | :--- |",
    "| Storage & Merkle Engine (Rust) | `nfoldx/veritrie` | DWAL, `CowArt`, `PinnedStatePool`, `live_sql` (`muabase.live_sql.v1`), `veritrie.state_proof.v1` SHA-256 proofs, `--mode dev|anchored|witnessed|federated` |",
    "| Core Rust Invariants | `rust/muabase_core/` | Shared validation, attestation, triage, Schulze Condorcet, privacy commitments, `#[view]` & zero-RLS live SQL gates, WebAuthn P-256 |",
    "| In-Process Test Harness | `rust/muabase_test/` | Atomic rollback `TestContext`, private table & live SQL enforcement, deterministic clock/RNG |",
    "| Headless TypeScript SDK | `sdk/ts/` | `@muabase/sdk` — typed clients for all 15 services, live SQL (`querySql` / `useMuabaseSql`) & GraphQL (`useMuabaseTable`), offline Merkle verification |",
    "| Agent & Developer Tooling | `tools/` | Zero-dependency `@muabase/cli` (incl. `cloud`), `@muabase/mcp` (17 tools / 11 resources / 2 prompts), `lib/cloud.mjs` (`muabase.cloud.v1`), `verify-merkle-proof.mjs`, `checkpoint-anchor.mjs`, `github-attest.mjs` |",
    "| Studio UI | `packages/user/Studio/ui/` | Unified Local + Managed Cloud console (`/cloud`, environment switcher, 1:1 CLI/MCP parity), table inspector, Wasm action playground, invariant simulator, Agents & MCP Hub |",
    "| Specs & Blueprints | `spec/`, `blueprints/`, `doc/` | Single-source `protocol-manifest.json`, `blueprints/manifest.json`, 8 reference app blueprints, mdBook docs |",
    "| Reproducible Benchmarks | `bench/` | C++20 `veritrie_bench` (vs SQLite WAL) and `realtime_fanout_bench` |",
    "",
    "### Canonical 15 Wasm Services -> Package Paths",
    "",
    "| Canonical Slug | Category | Package Path | Tables |",
    "| :--- | :--- | :--- | :--- |",
  ];

  for (const svc of protocolManifest.services) {
    const pkgPath = SERVICE_PACKAGE_MAP[svc.slug] || "(unmapped)";
    const tables = (svc.tables || []).map((t) => `\`${t}\``).join(", ");
    lines.push(`| \`${svc.slug}\` | ${svc.category} | \`${pkgPath}\` | ${tables} |`);
  }

  return lines.join("\n");
}

function renderFileSection(repoRoot, fileEntry) {
  const absPath = join(repoRoot, fileEntry.path);
  if (!existsSync(absPath)) {
    throw new Error(`Missing source file for llms-full.txt: ${fileEntry.path}`);
  }
  const raw = readFileSync(absPath, "utf8").replace(/\r\n/g, "\n").trimEnd();
  const ext = extname(fileEntry.path).toLowerCase();
  const isMarkdown = ext === ".md" || ext === ".txt";

  const header = [
    `---`,
    "",
    `### FILE: \`${fileEntry.path}\``,
    fileEntry.label !== fileEntry.path ? `> ${fileEntry.label}` : null,
    "",
  ]
    .filter((line) => line !== null)
    .join("\n");

  if (isMarkdown) {
    return `${header}\n${raw}\n`;
  }

  const lang = EXT_TO_LANG[ext] || "";
  const fence = safeFence(raw);
  return `${header}\n${fence}${lang}\n${raw}\n${fence}\n`;
}

export function generateLlmsFull(repoRoot = REPO_ROOT, options = {}) {
  const allSections = collectSections(repoRoot);
  const sections = resolveSelectedSections(allSections, options.sections);
  const isFiltered = sections.length !== allSections.length;
  const allFiles = sections.flatMap((s) => s.files);

  const tocLines = ["## Table of Contents", ""];
  for (const section of sections) {
    tocLines.push(`- **${section.title}** (${section.files.length} files, \`--section ${section.slug}\`)`);
    for (const f of section.files) {
      const desc = f.label !== f.path ? ` — ${f.label}` : "";
      tocLines.push(`  - \`${f.path}\`${desc}`);
    }
  }

  const bodyParts = [];
  for (const section of sections) {
    bodyParts.push(
      `================================================================================\n## ${section.title}\n================================================================================`,
    );
    for (const f of section.files) {
      bodyParts.push(renderFileSection(repoRoot, f));
    }
  }

  const sectionSummary = isFiltered
    ? `> - Filtered slice: ${sections.map((s) => `\`${s.slug}\``).join(", ")} (${allFiles.length} files across ${sections.length} of ${allSections.length} parts)`
    : `> - Included authoritative sources: ${allFiles.length} files across ${sections.length} parts`;

  const title = isFiltered
    ? `# Muabase — Context Slice (${sections.map((s) => s.slug).join(", ")})`
    : "# Muabase — Complete Repository Context (`llms-full.txt`)";

  const header = [
    title,
    "",
    "> **Single-file full-context reference for large-context LLMs (Gemini, Claude, ChatGPT, etc.).**",
    "> Muabase is a verifiable, real-time backend—fusing a deterministic WebAssembly application runtime, verifiable storage engine (`VeriTrie` / `libraries/veritrie`), live SQL-style/GraphQL/SSE subscriptions (`muabase.live_sql.v1`, zero SQL RLS), verifiable on-chain frontends (`sites`), offline SHA-256 Merkle proofs (`veritrie.state_proof.v1`), and `3f + 1` BFT consensus into one runtime with zero backend middleware.",
    ">",
    "> - Compact machine index: `llms.txt`",
    sectionSummary,
    "> - Regenerate deterministically: `node tools/generate-llms-full.mjs` (verify with `--check`, slice with `--section`, or export multi-file folders with `--bundle <dir>`)",
    "",
    tocLines.join("\n"),
    "",
    buildRepositoryMap(repoRoot),
    "",
  ].join("\n");

  return `${header}\n${bodyParts.join("\n")}\n`;
}

export function writeBundle(repoRoot = REPO_ROOT, bundleDir) {
  mkdirSync(bundleDir, { recursive: true });
  const written = [];

  const indexContent = readFileSync(join(repoRoot, "llms.txt"), "utf8");
  const indexPath = join(bundleDir, "00-llms-index.txt");
  writeFileSync(indexPath, indexContent, "utf8");
  written.push({
    filename: "00-llms-index.txt",
    path: indexPath,
    sections: ["llms.txt"],
    bytes: Buffer.byteLength(indexContent, "utf8"),
  });

  for (const spec of BUNDLE_FILES) {
    const content = generateLlmsFull(repoRoot, { sections: spec.sections });
    const dest = join(bundleDir, spec.filename);
    writeFileSync(dest, content, "utf8");
    written.push({
      filename: spec.filename,
      path: dest,
      sections: spec.sections,
      bytes: Buffer.byteLength(content, "utf8"),
    });
  }

  return written;
}

function formatSectionReport(repoRoot) {
  const allSections = collectSections(repoRoot);
  const sectionSizes = new Map();

  const lines = [
    "Muabase LLM Context Sections:",
    "",
    "Individual sections (--section <slug> or --part <id>):",
  ];

  for (const s of allSections) {
    let bytes = 0;
    for (const f of s.files) {
      bytes += statSync(join(repoRoot, f.path)).size;
    }
    sectionSizes.set(s.slug, { bytes, files: s.files.length });
    lines.push(
      `  ${s.slug.padEnd(12)} (${s.id})  ${String(s.files.length).padStart(2)} files  ${(bytes / 1024).toFixed(1).padStart(6)} KiB  ~${Math.round(bytes / 4).toLocaleString("en-US").padStart(7)} tok  ${s.title}`,
    );
  }

  lines.push("", "Composite presets (--section <preset>):");
  for (const [preset, slugs] of Object.entries(SECTION_PRESETS)) {
    let bytes = 0;
    let files = 0;
    for (const slug of slugs) {
      const info = sectionSizes.get(slug);
      bytes += info.bytes;
      files += info.files;
    }
    lines.push(
      `  ${preset.padEnd(12)}           ${String(files).padStart(2)} files  ${(bytes / 1024).toFixed(1).padStart(6)} KiB  ~${Math.round(bytes / 4).toLocaleString("en-US").padStart(7)} tok  [${slugs.join(", ")}]`,
    );
  }

  return lines.join("\n") + "\n";
}

function printHelp() {
  process.stdout.write(
    [
      "Usage: node tools/generate-llms-full.mjs [options]",
      "",
      "Options:",
      "  --check                     Verify ./llms-full.txt is byte-for-byte up to date",
      "  --list-sections             Print available sections, presets, and estimated token counts",
      "  --section <name[,name...]>  Filter by section slug or preset (all, docs, api, orientation, manifests, specs, skills, blueprints, sdk, core)",
      "  --part <id[,id...]>         Alias for --section accepting part-1..part-7",
      "  --out <path>                Write output to a custom file path (default: ./llms-full.txt)",
      "  --stdout                    Emit generated context to stdout (e.g. pipe to pbcopy/xclip)",
      "  --bundle <dir>              Export upload-ready modular .txt files into <dir> (for Gemini Gems / NotebookLM / Claude Projects)",
      "  -h, --help                  Show this help message",
      "",
    ].join("\n"),
  );
}

function main(argv) {
  let checkOnly = false;
  let toStdout = false;
  let listOnly = false;
  let outPath = join(REPO_ROOT, "llms-full.txt");
  let bundleDir = null;
  const sectionSelectors = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--check") {
      checkOnly = true;
    } else if (arg === "--stdout") {
      toStdout = true;
    } else if (arg === "--list-sections") {
      listOnly = true;
    } else if (arg === "--section" || arg === "--part") {
      const next = argv[i + 1];
      if (!next) {
        console.error(`Missing value for ${arg}`);
        process.exit(1);
      }
      sectionSelectors.push(next);
      i += 1;
    } else if (arg === "--out") {
      const next = argv[i + 1];
      if (!next) {
        console.error("Missing path argument for --out");
        process.exit(1);
      }
      outPath = resolve(process.cwd(), next);
      i += 1;
    } else if (arg === "--bundle") {
      const next = argv[i + 1];
      if (!next) {
        console.error("Missing directory argument for --bundle");
        process.exit(1);
      }
      bundleDir = resolve(process.cwd(), next);
      i += 1;
    } else if (arg === "-h" || arg === "--help") {
      printHelp();
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(1);
    }
  }

  if (listOnly) {
    process.stdout.write(formatSectionReport(REPO_ROOT));
    return;
  }

  if (bundleDir) {
    const files = writeBundle(REPO_ROOT, bundleDir);
    process.stdout.write(`Exported ${files.length} upload-ready LLM context files to ${bundleDir}\n`);
    for (const f of files) {
      process.stdout.write(
        `  ${f.filename.padEnd(34)} ${(f.bytes / 1024).toFixed(1).padStart(6)} KiB  ~${Math.round(f.bytes / 4).toLocaleString("en-US").padStart(7)} tok\n`,
      );
    }
    return;
  }

  const content = generateLlmsFull(REPO_ROOT, {
    sections: sectionSelectors.length ? sectionSelectors : undefined,
  });

  if (toStdout) {
    process.stdout.write(content);
    return;
  }

  if (checkOnly) {
    if (!existsSync(outPath)) {
      console.error(`Missing ${outPath}. Run: node tools/generate-llms-full.mjs`);
      process.exit(1);
    }
    const existing = readFileSync(outPath, "utf8");
    if (existing !== content) {
      console.error(`${outPath} is out of date. Run: node tools/generate-llms-full.mjs`);
      process.exit(1);
    }
    process.stdout.write(
      `OK: ${relative(REPO_ROOT, outPath)} is up to date (${Buffer.byteLength(content, "utf8")} bytes).\n`,
    );
    return;
  }

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, content, "utf8");
  const bytes = Buffer.byteLength(content, "utf8");
  const lines = content.split("\n").length;
  const approxTokens = Math.round(bytes / 4);
  const selected = resolveSelectedSections(collectSections(REPO_ROOT), sectionSelectors);
  const fileCount = selected.reduce((acc, s) => acc + s.files.length, 0);
  process.stdout.write(
    `Generated ${outPath}\n` +
      `  Parts:         ${selected.length}\n` +
      `  Source files:  ${fileCount}\n` +
      `  Lines:         ${lines.toLocaleString("en-US")}\n` +
      `  Size:          ${(bytes / 1024).toFixed(1)} KiB (${bytes.toLocaleString("en-US")} bytes)\n` +
      `  Est. tokens:   ~${approxTokens.toLocaleString("en-US")}\n`,
  );
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main(process.argv.slice(2));
}
