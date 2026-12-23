import { existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoCandidate = resolve(__dirname, "../..");
const bundledAssetsDir = resolve(__dirname, "../assets");
const bundledMcpBin = resolve(__dirname, "../bin/muabase-mcp.mjs");

export const REPO_ROOT = existsSync(resolve(repoCandidate, "llms.txt"))
  ? repoCandidate
  : existsSync(resolve(bundledAssetsDir, "llms.txt"))
    ? bundledAssetsDir
    : repoCandidate;

export const MCP_BIN = existsSync(resolve(repoCandidate, "tools/muabase-mcp/bin/muabase-mcp.mjs"))
  ? resolve(repoCandidate, "tools/muabase-mcp/bin/muabase-mcp.mjs")
  : existsSync(bundledMcpBin)
    ? bundledMcpBin
    : resolve(repoCandidate, "tools/muabase-mcp/bin/muabase-mcp.mjs");

export const SKILLS_DIR = existsSync(resolve(REPO_ROOT, ".agents/skills"))
  ? resolve(REPO_ROOT, ".agents/skills")
  : resolve(REPO_ROOT, "skills");

export const SKILL_NAMES = ["muabase", "muabase-studio", "muabase-humanitarian-waqf"];
export const AGENT_TARGET_NAMES = ["claude", "cursor", "codex", "antigravity", "vscode", "windsurf"];
export const VALID_AGENT_TARGETS = ["all", ...AGENT_TARGET_NAMES];

export function getAgentConfigPaths(home = homedir(), repoRoot = REPO_ROOT) {
  return {
    claude: join(home, ".claude.json"),
    cursor: join(home, ".cursor", "mcp.json"),
    codex: join(home, ".codex", "config.toml"),
    antigravity: join(home, ".gemini", "config", "mcp_config.json"),
    vscode: join(repoRoot, ".vscode", "mcp.json"),
    windsurf: join(home, ".codeium", "windsurf", "mcp_config.json"),
  };
}

export function buildMcpEntry({
  endpoint = "http://localhost:8080",
  transport = "gateway",
  account = "alice",
  locale = "institutional",
  mcpBinPath = MCP_BIN,
} = {}) {
  return {
    command: "node",
    args: [mcpBinPath],
    env: {
      MUABASE_ENDPOINT: endpoint,
      MUABASE_TRANSPORT: transport,
      MUABASE_ACCOUNT: account,
      MUABASE_LOCALE: locale,
    },
  };
}

export function buildCodexTomlBlock(opts = {}) {
  const mcpBinPath = opts.mcpBinPath || MCP_BIN;
  return [
    "# BEGIN MUABASE MCP",
    "[mcp_servers.muabase]",
    'command = "node"',
    `args = ["${mcpBinPath.replace(/\\/g, "\\\\")}"]`,
    "",
    "[mcp_servers.muabase.env]",
    `MUABASE_ENDPOINT = "${opts.endpoint || "http://localhost:8080"}"`,
    `MUABASE_TRANSPORT = "${opts.transport || "gateway"}"`,
    `MUABASE_ACCOUNT = "${opts.account || "alice"}"`,
    `MUABASE_LOCALE = "${opts.locale || "institutional"}"`,
    "# END MUABASE MCP",
  ].join("\n");
}

export async function verifyMcpServer(opts = {}) {
  const endpoint = opts.endpoint || "http://localhost:8080";
  const transport = opts.transport || "gateway";
  const protocolVersion = opts.protocolVersion || "2025-03-26";
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [MCP_BIN, "--endpoint", endpoint, "--transport", transport], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let buf = "";
    const responses = [];
    const timer = setTimeout(() => {
      child.kill();
      rejectPromise(new Error("MCP verification timed out after 5s"));
    }, 5000);

    child.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const lines = buf.split("\n");
      buf = lines.pop() || "";
      for (const line of lines) {
        if (line.trim()) responses.push(JSON.parse(line));
      }
      if (responses.length >= 2) {
        clearTimeout(timer);
        child.kill();
        resolvePromise({
          ok: true,
          serverInfo: responses[0]?.result?.serverInfo,
          toolCount: responses[1]?.result?.tools?.length || 0,
          responses,
        });
      }
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });
    child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion } }) + "\n",
    );
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
  });
}
