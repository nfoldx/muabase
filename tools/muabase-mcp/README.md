# @muabase/mcp

Zero-dependency Model Context Protocol (MCP) server for **Muabase** (`psibase` + `VeriTrie` / `libraries/veritrie`).

## Quick Start

```bash
node tools/muabase-mcp/bin/muabase-mcp.mjs --endpoint http://localhost:8080
```

## Capabilities

- **17 Tools**: `muabase_list_services`, `muabase_get_invariants`, `muabase_translate_term`, `muabase_compute_split`, `muabase_hash_evidence`, `muabase_preview_intent`, `muabase_check_solvency`, `muabase_validate_action`, `muabase_query_graphql`, `muabase_query_sql`, `muabase_call_action`, `muabase_fetch_state_proof`, `muabase_verify_merkle_proof`, `muabase_health`, `muabase_scaffold_app`, `muabase_cloud_manage`, `muabase_cloud_verify_anchor`.
- **11 Resources**: `muabase://llms.txt`, `muabase://services`, `muabase://terminology`, `muabase://quickstarts/*` (8 blueprint guides).
- **2 Prompts**: `build-muabase-app`, `audit-muabase-invariants`.

See [`doc/AGENT_SETUP.md`](../../doc/AGENT_SETUP.md) for 1-command setup across Claude Code, Cursor, OpenAI Codex, Antigravity, VS Code, and Windsurf.
