#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync, cpSync } from "node:fs";
import { homedir } from "node:os";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs as nodeParseArgs } from "node:util";
import {
  SKILLS_DIR,
  SKILL_NAMES,
  AGENT_TARGET_NAMES,
  VALID_AGENT_TARGETS,
  getAgentConfigPaths,
  buildMcpEntry,
  buildCodexTomlBlock,
  verifyMcpServer,
} from "./lib/agent-targets.mjs";

export { buildMcpEntry, buildCodexTomlBlock, verifyMcpServer };

function printHelp() {
  process.stdout.write(`Muabase Multi-Agent Setup CLI (MCP + Skills + Verification)

Usage:
  node tools/muabase-agent-setup.mjs [options]

Options:
  --target <name>       Target agent: ${VALID_AGENT_TARGETS.join(" | ")} (default: all)
  --endpoint <url>      psinode endpoint (default: http://localhost:8080)
  --transport <mode>    gateway | subdomain (default: gateway)
  --account <name>      Default Muabase account (default: alice)
  --locale <locale>     institutional | muamalat (default: institutional)
  --dry-run             Print planned changes without writing files
  --verify              Verify the Muabase MCP server stdio handshake
  -h, --help            Show this help message and exit
`);
}

export function parseArgs(argv) {
  const { values } = nodeParseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      help: { type: "boolean", short: "h" },
      "dry-run": { type: "boolean", default: false },
      verify: { type: "boolean", default: false },
      target: { type: "string", default: "all" },
      endpoint: { type: "string", default: "http://localhost:8080" },
      transport: { type: "string", default: "gateway" },
      account: { type: "string", default: "alice" },
      locale: { type: "string", default: "institutional" },
    },
  });

  if (values.help) {
    printHelp();
    process.exit(0);
  }
  if (!VALID_AGENT_TARGETS.includes(values.target)) {
    throw new Error(
      `Invalid --target '${values.target}'. Expected one of: ${VALID_AGENT_TARGETS.join(", ")}`,
    );
  }
  return {
    target: values.target,
    endpoint: values.endpoint,
    transport: values.transport,
    account: values.account,
    locale: values.locale,
    dryRun: values["dry-run"],
    verify: values.verify,
  };
}

function mergeJsonMcpFile(filePath, rootKey, serverConfig, dryRun) {
  let existing = {};
  if (existsSync(filePath)) {
    try {
      existing = JSON.parse(readFileSync(filePath, "utf8"));
    } catch {
      existing = {};
    }
  }
  existing[rootKey] = {
    ...(existing[rootKey] || {}),
    muabase: serverConfig,
  };
  const rendered = JSON.stringify(existing, null, 2) + "\n";
  if (dryRun) {
    process.stdout.write(`[dry-run] Would write MCP config -> ${filePath}\n`);
    return { path: filePath, action: "dry-run" };
  }
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, rendered, "utf8");
  process.stdout.write(`[ok] Updated MCP config -> ${filePath}\n`);
  return { path: filePath, action: "written" };
}

function installSkillsTo(destDir, dryRun) {
  for (const name of SKILL_NAMES) {
    const src = join(SKILLS_DIR, name);
    const dst = join(destDir, name);
    if (!existsSync(src)) continue;
    if (dryRun) {
      process.stdout.write(`[dry-run] Would install skill '${name}' -> ${dst}\n`);
    } else {
      mkdirSync(destDir, { recursive: true });
      cpSync(src, dst, { recursive: true });
      process.stdout.write(`[ok] Installed skill '${name}' -> ${dst}\n`);
    }
  }
}

export async function runAgentSetup(argv) {
  const opts = parseArgs(argv);

  if (opts.verify) {
    const res = await verifyMcpServer(opts);
    process.stdout.write(
      `[verified] ${res.serverInfo?.name}@${res.serverInfo?.version} responding over stdio (${res.toolCount} tools ready)\n`,
    );
    return;
  }

  const home = homedir();
  const paths = getAgentConfigPaths(home);
  const entry = buildMcpEntry(opts);
  const targets = opts.target === "all" ? AGENT_TARGET_NAMES : [opts.target];

  for (const t of targets) {
    if (t === "claude") {
      mergeJsonMcpFile(paths.claude, "mcpServers", entry, opts.dryRun);
      installSkillsTo(join(home, ".claude", "skills"), opts.dryRun);
    } else if (t === "cursor") {
      mergeJsonMcpFile(paths.cursor, "mcpServers", entry, opts.dryRun);
      installSkillsTo(join(home, ".cursor", "skills"), opts.dryRun);
    } else if (t === "antigravity") {
      mergeJsonMcpFile(paths.antigravity, "mcpServers", entry, opts.dryRun);
      installSkillsTo(join(home, ".gemini", "config", "skills"), opts.dryRun);
    } else if (t === "windsurf") {
      mergeJsonMcpFile(paths.windsurf, "mcpServers", entry, opts.dryRun);
    } else if (t === "vscode") {
      mergeJsonMcpFile(paths.vscode, "servers", { type: "stdio", ...entry }, opts.dryRun);
    } else if (t === "codex") {
      const codexConfig = paths.codex;
      const block = buildCodexTomlBlock(opts);
      if (opts.dryRun) {
        process.stdout.write(`[dry-run] Would append Codex MCP block -> ${codexConfig}\n`);
      } else {
        mkdirSync(dirname(codexConfig), { recursive: true });
        let content = existsSync(codexConfig) ? readFileSync(codexConfig, "utf8") : "";
        const re = /# BEGIN MUABASE MCP[\s\S]*?# END MUABASE MCP/;
        content = re.test(content) ? content.replace(re, block) : `${content.trimEnd()}\n\n${block}\n`;
        writeFileSync(codexConfig, content, "utf8");
        process.stdout.write(`[ok] Updated Codex MCP config -> ${codexConfig}\n`);
      }
      installSkillsTo(join(home, ".codex", "skills"), opts.dryRun);
    }
  }

  const verify = await verifyMcpServer(opts);
  process.stdout.write(
    `[verified] ${verify.serverInfo?.name}@${verify.serverInfo?.version} stdio handshake OK (${verify.toolCount} tools).\n`,
  );
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runAgentSetup(process.argv.slice(2)).catch((err) => {
    process.stderr.write(`Setup failed: ${err.message}\n`);
    process.exit(1);
  });
}
