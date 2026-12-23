# @muabase/cli

Zero-dependency, JSON-first CLI for humans and AI agents building on **Muabase** (requires Node.js 20+).

## Quick Start

```bash
# Scaffold an app (rental, dining, coop, forecasting, humanitarian, waqf, escrow, amanah, blank)
node tools/muabase-cli/bin/muabase.mjs init ./my-app --template rental --json

# Check Node.js, canonical catalog, MCP server handshake, psinode RPC, and agent files
node tools/muabase-cli/bin/muabase.mjs doctor --json

# Preview or boot local psinode (standalone | anchor | bft) + Studio + file watcher
node tools/muabase-cli/bin/muabase.mjs dev ./my-app --mode standalone --dry-run --json

# Initialize, preflight Managed Cloud (anchor or hybrid-bft), and export portable VeriTrie exit snapshot
node tools/muabase-cli/bin/muabase.mjs cloud init ./my-app --topology anchor --custody-mode SHURA_CO_CUSTODY --json
node tools/muabase-cli/bin/muabase.mjs cloud provision --config ./my-app/muabase.cloud.json --dry-run --json
node tools/muabase-cli/bin/muabase.mjs cloud export-snapshot --config ./my-app/muabase.cloud.json --out ./exit.json --dry-run --json

# Generate strict TypeScript client from a muabase.service_abi.v1 schema
node tools/muabase-cli/bin/muabase.mjs gen ./service.abi.json --out ./src/generated
```

## Commands

| Command | Purpose |
| :--- | :--- |
| `init <dir>` | Scaffold a project with `AGENTS.md`, `.mcp.json`, SDK client, and invariant tests |
| `dev [dir]` | Launch or `--dry-run` validate local `psinode` (`standalone \| anchor \| bft`) + Studio |
| `cloud <subcmd>` | Manage Verifiable Managed Cloud (`muabase.cloud.v1`: `init`, `provision`, `deploy`, `status`, `peers`, `verify-anchor`, `export-snapshot`) |
| `gen <abi.json>` | Emit strict TypeScript client (`public` tables, `#[view]` readers, integer unit types) |
| `doctor` | Verify Node.js, 15-service/30-key catalog, MCP handshake, node RTT, and agent configs |
| `services` | List the 15 canonical Wasm service slugs, tables, and actions |
| `invariants` | Print hardcoded basis-point floors, unit scales, split formulas, and zero-PII rules |
| `translate [query]` | Translate between `institutional`, `muamalat`, and canonical Wasm service slug |
| `query <svc> <gql>` | Run a GraphQL query against `psinode` VeriTrie tables |
| `sql <svc> "<SELECT>"` | Validate or run a read-only `muabase.live_sql.v1` query (`--params`, `--dry-run`) |
| `preview <svc> <act> <json>` | Generate deterministic `muabase.intent.v1` `IntentPreview` & SHA-256 `intentHash` |
| `call <svc> <act> <json>` | Validate invariants and dispatch a Wasm action (`--dry-run` supported) |
| `split` | Compute exact integer splits (`COMMERCIAL_93_4_3`, `COMMERCIAL_GOVERNED` <= 500 bps SaaS, or `ZAKAT_TAMLIK_100`) |
| `hash <text>` | Generate 32-byte `0x`-prefixed SHA-256 Ricardian / salted zero-PII digests |
| `mcp` | Start the `@muabase/mcp` stdio server |
| `setup` | Configure MCP and Agent Skills for Claude, Cursor, Codex, Antigravity, VS Code, Windsurf |

Pass `--json` to emit structured JSON across offline and online commands.
