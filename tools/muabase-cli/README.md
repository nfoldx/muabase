# `@muabase/cli`

[![npm version](https://img.shields.io/npm/v/@muabase/cli)](https://www.npmjs.com/package/@muabase/cli)
[![License: MIT OR Apache-2.0](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue.svg)](https://github.com/nfoldx/muabase)

Zero-dependency, JSON-first CLI (`muabase` / `mua`) for humans and AI agents building on **[Muabase](https://github.com/nfoldx/muabase)** (requires Node.js 20+).

## Install

```bash
# Install once globally (provides both `muabase` and `mua`)
npm install -g @muabase/cli

# Or run directly without installing
npx @muabase/cli doctor --json

# Or scaffold an app in one command via create-muabase
npm create muabase my-app -- --template rental
```

## Quick Start

```bash
# Scaffold an app (12 templates: rental, saas-starter, dining, coop, forecasting,
# humanitarian, waqf, escrow, amanah, frontier-evals, agent-treasury, blank)
mua init ./my-app --template rental --json

# Check Node.js, 15-service/30-key catalog, MCP handshake, node RPC, and agent configs
mua doctor --json

# Preview or boot local muanode (dev | anchored | witnessed | federated) + Studio + watcher
mua dev ./my-app --mode dev --dry-run --json

# Initialize, preflight Managed/Hybrid Cloud, and export a portable VeriTrie exit snapshot
mua cloud init ./my-app --mode anchored --hosting hybrid --custody-mode SHURA_CO_CUSTODY --json
mua cloud provision --config ./my-app/muabase.cloud.json --dry-run --json
mua cloud export-snapshot --config ./my-app/muabase.cloud.json --out ./exit.json --dry-run --json

# Generate strict TypeScript client from a muabase.service_abi.v1 schema
mua gen ./service.abi.json --out ./src/generated
```

## Commands

| Command | Purpose |
| :--- | :--- |
| `init <dir>` | Scaffold a project with `AGENTS.md`, `.mcp.json`, SDK client, and invariant tests |
| `dev [dir]` | Launch or `--dry-run` validate local `muanode` (`dev \| anchored \| witnessed \| federated`) + Studio |
| `cloud <subcmd>` | Manage Verifiable Cloud (`muabase.cloud.v1`: `init`, `provision`, `deploy`, `status`, `peers`, `verify-anchor`, `export-snapshot`) |
| `gen <abi.json>` | Emit strict TypeScript client (`public` tables, `#[view]` readers, integer unit types) |
| `doctor` | Verify Node.js, 15-service/30-key catalog, MCP handshake, node RTT, and agent configs |
| `services` | List the 15 canonical Wasm service slugs, tables, and actions |
| `invariants` | Print hardcoded basis-point floors, unit scales, split formulas, and zero-PII rules |
| `translate [query]` | Translate between `institutional`, `muamalat`, and canonical Wasm service slug |
| `query <svc> <gql>` | Run a GraphQL query against `muanode` VeriTrie tables |
| `sql <svc> "<SELECT>"` | Validate or run a read-only `muabase.live_sql.v1` query (`--params`, `--dry-run`) |
| `preview <svc> <act> <json>` | Generate deterministic `muabase.intent.v1` `IntentPreview` & SHA-256 `intentHash` |
| `call <svc> <act> <json>` | Validate invariants and dispatch a Wasm action (`--dry-run` supported) |
| `split` | Compute exact integer splits (`COMMERCIAL_93_4_3`, `COMMERCIAL_GOVERNED` <= 500 bps SaaS, or `ZAKAT_TAMLIK_100`) |
| `hash <text>` | Generate 32-byte `0x`-prefixed SHA-256 Ricardian / salted zero-PII digests |
| `mcp` | Start the `@muabase/mcp` stdio server |
| `setup` | Configure MCP and Agent Skills for Claude Code, Cursor, Codex, Antigravity, VS Code, Windsurf |

Pass `--json` to emit structured JSON across offline and online commands.

## Related Packages

- [`create-muabase`](https://www.npmjs.com/package/create-muabase) — One-command app scaffolder (`npm create muabase`)
- [`@muabase/sdk`](https://www.npmjs.com/package/@muabase/sdk) — Zero-middleware TypeScript & React SDK
- [`@muabase/mcp`](https://www.npmjs.com/package/@muabase/mcp) — Official 17-tool MCP server for AI coding agents

## License

Dual-licensed under `MIT OR Apache-2.0`. See [github.com/nfoldx/muabase](https://github.com/nfoldx/muabase).
