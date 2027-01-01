# `create-muabase`

[![npm version](https://img.shields.io/npm/v/create-muabase)](https://www.npmjs.com/package/create-muabase)
[![License: MIT OR Apache-2.0](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue.svg)](https://github.com/nfoldx/muabase)

Scaffold a zero-middleware **[Muabase](https://github.com/nfoldx/muabase)** app in one command:

```bash
npm create muabase my-app -- --template rental
cd my-app
npm test
```

## Available Templates

| Template | What It Builds |
| --- | --- |
| `rental` | P2P Luxury / Equipment Rental (`93/4/3` commercial split) |
| `saas-starter` | Turnkey SaaS Starter (Session Keys, Live SQL, R2 Blobs, Webhooks, OPAQUE Presence) |
| `dining` | Verified Dining & Curation (Bayyinah + Condorcet ranking) |
| `coop` | Real Estate & Solar Co-Op + B2B Invoice Netting |
| `forecasting` | Principal-Protected Positive-Sum Forecasting |
| `humanitarian` | Zero-Fee `ZAKAT_TAMLIK_100` Humanitarian Corridor |
| `waqf` | Programmable Waqf & Public Square Treasury OS |
| `escrow` | Commercial Milestone Escrow + 2-of-3 Tahkim Arbitration |
| `amanah` | Full-Reserve Amanah Custody & Shura Co-Custody Cooperative |
| `frontier-evals` | Frontier Eval & Safety Attestation Registry |
| `agent-treasury` | Bounded Agentic Treasury & Open-Safety Bounty Rail |
| `blank` | Minimal Zero-Middleware Muabase Starter |

Each scaffold includes `muabase.json`, typed `@muabase/sdk` client wiring, deterministic invariant tests, `AGENTS.md`, and `.mcp.json` pre-wired for `@muabase/mcp`.

## Related Packages

- [`@muabase/cli`](https://www.npmjs.com/package/@muabase/cli) — Full CLI (`muabase` / `mua`)
- [`@muabase/sdk`](https://www.npmjs.com/package/@muabase/sdk) — Zero-middleware TypeScript & React SDK
- [`@muabase/mcp`](https://www.npmjs.com/package/@muabase/mcp) — Official 17-tool MCP server for AI coding agents

## License

Dual-licensed under `MIT OR Apache-2.0`. See [github.com/nfoldx/muabase](https://github.com/nfoldx/muabase).
