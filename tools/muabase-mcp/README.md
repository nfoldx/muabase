# `@muabase/mcp`

[![npm version](https://img.shields.io/npm/v/@muabase/mcp)](https://www.npmjs.com/package/@muabase/mcp)
[![License: MIT OR Apache-2.0](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue.svg)](https://github.com/nfoldx/muabase)

Zero-dependency **Model Context Protocol (MCP)** server for **[Muabase](https://github.com/nfoldx/muabase)** (`muanode` + `VeriTrie` + `VeriVM` + `VeriPack`). Gives AI coding agents direct access to canonical Wasm services, live SQL/GraphQL queries, commercial & custody invariants, `IntentPreview` hashing, and offline SHA-256 Merkle proof verification.

## Quick Start

```bash
npx -y @muabase/mcp --endpoint http://127.0.0.1:8080
```

Or add to `.mcp.json` (Claude Code, Cursor, Antigravity, OpenAI Codex, VS Code, Windsurf):

```json
{
  "mcpServers": {
    "muabase": {
      "command": "npx",
      "args": ["-y", "@muabase/mcp"]
    }
  }
}
```

Or configure all supported AI coding agents automatically in one command:

```bash
npx @muabase/cli setup --target all
```

## Capabilities

- **17 Tools**: `muabase_list_services`, `muabase_get_invariants`, `muabase_translate_term`, `muabase_compute_split`, `muabase_hash_evidence`, `muabase_preview_intent`, `muabase_check_solvency`, `muabase_validate_action`, `muabase_query_graphql`, `muabase_query_sql`, `muabase_call_action`, `muabase_fetch_state_proof`, `muabase_verify_merkle_proof`, `muabase_health`, `muabase_scaffold_app`, `muabase_cloud_manage`, `muabase_cloud_verify_anchor`.
- **11+ Resources**: `muabase://llms.txt`, `muabase://services`, `muabase://terminology`, and `muabase://quickstarts/*` blueprint guides.
- **2 Prompts**: `build-muabase-app`, `audit-muabase-invariants`.

See [`doc/AGENT_SETUP.md`](https://github.com/nfoldx/muabase/blob/main/doc/AGENT_SETUP.md) for full multi-agent setup instructions.

## License

Dual-licensed under `MIT OR Apache-2.0`. See [github.com/nfoldx/muabase](https://github.com/nfoldx/muabase).
