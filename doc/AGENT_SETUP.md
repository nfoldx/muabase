# Muabase Agent Setup Guide (MCP, Skills, Plugins & Connectors)

This guide enables AI coding agents—Claude Code, Cursor, OpenAI Codex, Antigravity, Windsurf, VS Code Copilot, or any generic MCP client—to connect to Muabase with zero external runtime dependencies.

## 1. Prerequisites

- **Node.js 20+** (`node --version`)
- Optional: A running `psinode` instance (default `http://localhost:8080`). Even without a running node, the Muabase MCP server works offline for service discovery, invariant validation, exact split math, SHA-256 hashing, dual-locale translation, and Merkle proof verification.

Verify the MCP server works immediately:
```bash
node tools/muabase-mcp/bin/muabase-mcp.mjs --help
node --test tools/test-muabase-mcp.mjs
```

## 2. One-Command Installer (Recommended)

Preview what will be configured on your machine (`setup` invokes `tools/muabase-agent-setup.mjs` under the hood):
```bash
node tools/muabase-cli/bin/muabase.mjs setup --target all --dry-run
```

Apply configuration for one or all supported agents:
```bash
# Install MCP + Skills for detected coding agents
node tools/muabase-cli/bin/muabase.mjs setup --target all

# Or target a specific agent:
node tools/muabase-cli/bin/muabase.mjs setup --target claude
node tools/muabase-cli/bin/muabase.mjs setup --target cursor
node tools/muabase-cli/bin/muabase.mjs setup --target codex
node tools/muabase-cli/bin/muabase.mjs setup --target antigravity
node tools/muabase-cli/bin/muabase.mjs setup --target vscode
node tools/muabase-cli/bin/muabase.mjs setup --target windsurf
```

You can also customize `--endpoint`, `--transport (gateway|subdomain)`, `--account`, and `--locale (institutional|muamalat)`.

## 3. Manual Configuration by Agent

### Claude Code (Plugin + `.mcp.json`)
This repository includes both `.mcp.json` (auto-discovered when opening the repo) and `.claude-plugin/plugin.json` (bundling the MCP server + all 3 Agent Skills):
```bash
claude mcp add muabase -- node /ABSOLUTE/PATH/TO/muabase/tools/muabase-mcp/bin/muabase-mcp.mjs
```

### Cursor (`.cursor/mcp.json`)
```json
{
  "mcpServers": {
    "muabase": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/muabase/tools/muabase-mcp/bin/muabase-mcp.mjs"],
      "env": {
        "MUABASE_ENDPOINT": "http://localhost:8080",
        "MUABASE_TRANSPORT": "gateway",
        "MUABASE_ACCOUNT": "alice",
        "MUABASE_LOCALE": "institutional"
      }
    }
  }
}
```

### OpenAI Codex (`~/.codex/config.toml`)
```toml
[mcp_servers.muabase]
command = "node"
args = ["/ABSOLUTE/PATH/TO/muabase/tools/muabase-mcp/bin/muabase-mcp.mjs"]

[mcp_servers.muabase.env]
MUABASE_ENDPOINT = "http://localhost:8080"
MUABASE_TRANSPORT = "gateway"
MUABASE_ACCOUNT = "alice"
MUABASE_LOCALE = "institutional"
```

### Antigravity / Windsurf / VS Code
- **Antigravity**: Repo skills auto-discover directly from `.agents/skills/` (including Remote Agents; or copy `.agents/skills/muabase*` into `~/.gemini/config/skills/` globally) and register the MCP server in `~/.gemini/config/mcp_config.json`.
- **VS Code (`.vscode/mcp.json`)**: Uses `"servers": { "muabase": { "type": "stdio", "command": "node", "args": [...] } }`.
- **Windsurf**: Add the `muabase` entry to `~/.codeium/windsurf/mcp_config.json`.

## 4. Available MCP Tools, Resources & Prompts

| Type | Name | Purpose |
| :--- | :--- | :--- |
| Tool | `muabase_list_services` | Exact 15 canonical Wasm service slugs, tables, and actions |
| Tool | `muabase_get_invariants` | Hardcoded bps floors, unit scales, split formulas, zero-PII rules |
| Tool | `muabase_translate_term` | Translate `institutional` ↔ `muamalat` ↔ canonical service slug |
| Tool | `muabase_compute_split` | Exact integer `COMMERCIAL_93_4_3` and `ZAKAT_TAMLIK_100` math |
| Tool | `muabase_hash_evidence` | 32-byte `0x`-prefixed SHA-256 Ricardian / salted commitment digest |
| Tool | `muabase_preview_intent` | Build deterministic pre-flight `muabase.intent.v1` `IntentPreview` and `intentHash` |
| Tool | `muabase_check_solvency` | Evaluate compartmental custody solvency (`SOLVENT` / `FROZEN_*`) and *Taṭhīr* sweep |
| Tool | `muabase_validate_action` | Offline pre-flight invariant guard check before sending writes |
| Tool | `muabase_query_graphql` | Live GraphQL query against `psinode` VeriTrie tables |
| Tool | `muabase_query_sql` | Bounded read-only `muabase.live_sql.v1` query over public tables or `#[view]`s (zero SQL RLS) |
| Tool | `muabase_call_action` | Guarded Wasm action dispatch (supports `dryRun: true`) |
| Tool | `muabase_fetch_state_proof` | Fetch `veritrie.state_proof.v1` proof from `POST /native/proof/state` |
| Tool | `muabase_verify_merkle_proof` | Offline cryptographic Merkle proof verification |
| Tool | `muabase_health` | Check `psinode` connectivity, RTT latency, and active transport |
| Tool | `muabase_scaffold_app` | Generate a complete zero-middleware project (`rental`, `dining`, `coop`, `forecasting`, `humanitarian`, `waqf`, `escrow`, `amanah`, `blank`) in 1 call |
| Tool | `muabase_cloud_manage` | Manage Verifiable Managed Cloud (`muabase.cloud.v1`: `init`, `provision`, `deploy`, `status`, `peers`, `configure_sponsor`, `export_snapshot`) with `dryRun` and Hybrid `3f + 1` peer validation |
| Tool | `muabase_cloud_verify_anchor` | Verify external Bitcoin `OP_RETURN` / EVM / transparency checkpoint anchors against `veritrie.state_proof.v1` |
| Resource | `muabase://llms.txt` | Full machine context reference |
| Resource | `muabase://services` | Structured JSON manifest of all 15 services |
| Resource | `muabase://terminology` | 30-key dual-locale dictionary JSON |
| Resource | `muabase://quickstarts/{name}` | Unified reference app blueprints (`blueprints/*.md`) |
| Prompt | `build-muabase-app` | Guided zero-middleware app scaffolding |
| Prompt | `audit-muabase-invariants` | Protocol invariant & slug compliance audit |

> Optional: Set `MUABASE_CLOUD_API` (default `https://api.cloud.muabase.dev`) and `MUABASE_CLOUD_TOKEN` when targeting a live Managed Cloud control-plane endpoint, or pass `dryRun: true` / `--dry-run --json` for zero-network preflight & verification.

## 5. Verification Checklist

1. Run `node tools/muabase-cli/bin/muabase.mjs setup --verify` and `node tools/muabase-cli/bin/muabase.mjs doctor --json` to confirm the MCP server responds to `initialize` and `tools/list` (`17` tools).
2. In your agent, call `muabase_health`, `muabase_list_services`, and `muabase_cloud_manage` (`action: "init"`, `dryRun: true`).
3. Open **Muabase Studio → Agents & MCP Hub (`/agents`)** or **Managed Cloud (`/cloud`)** for interactive MCP tool testing, 1:1 CLI/MCP parity drawers, and environment-bound config snippets.
