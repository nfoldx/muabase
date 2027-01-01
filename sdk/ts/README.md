# `@muabase/sdk`

[![npm version](https://img.shields.io/npm/v/@muabase/sdk)](https://www.npmjs.com/package/@muabase/sdk)
[![License: MIT OR Apache-2.0](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue.svg)](https://github.com/nfoldx/muabase)

Zero-middleware TypeScript & React SDK for **[Muabase](https://github.com/nfoldx/muabase)** — the verifiable, real-time Wasm-in-Database backend powered by `VeriTrie`, `VeriVM`, and `VeriPack`.

## Install

```bash
npm install @muabase/sdk
```

Or scaffold a complete app in one command:

```bash
npm create muabase my-app -- --template rental
```

## Highlights

- **Direct-to-node client (`createMuabaseClient`)**: Dispatch signed actions, run live SQL-style queries (`muabase.live_sql.v1`), query GraphQL, and subscribe to Server-Sent Events (SSE) with zero intermediate app server or ORM.
- **Pre-flight Moral Agency (`previewIntent` / `computeIntentHash`)**: Deterministic `muabase.intent.v1` receipts separating *What the System Guarantees* from *What You Are Choosing* with explicit `intent_hash` verification before every consequential signature.
- **Offline SHA-256 Merkle verification (`verifyStateProof` / `verifyAnchorHeaderAsync`)**: Verify `veritrie.state_proof.v1` and Ed25519-signed checkpoints directly in the browser or Node.
- **15 Canonical Wasm Service Namespaces**: Typed helpers for `tokens`, `lease`, `staged-tx`, `evals`, `claims`, `riskpool`, `payrails`, `netting`, `yields`, `auth-delg`, `creds`, `waqf`, `escrow`, `custody`, and `groups`.
- **Exact Integer & Fixed-Point Guards**: Zero raw floats in money paths; deterministic commercial split helpers (`computeCommercialSplitCents`), `ZAKAT_TAMLIK_100` zero-fee guards, and dual-locale terminology (`@muabase/sdk/i18n`).
- **React 18/19 Hooks (`@muabase/sdk/react`)**: Optional `useMuabaseTable`, `useMuabaseSql`, and `useIntentAction` hooks.

## Quick Example

```ts
import {
  createMuabaseClient,
  computeCommercialSplitCents,
  previewIntent,
} from "@muabase/sdk";

const client = createMuabaseClient({
  endpoint: "http://127.0.0.1:8080",
  account: "alice",
});

// Deterministic integer split (93% owner / 4% risk pool / 3% platform)
const split = computeCommercialSplitCents(10_000);

// Deterministic pre-flight IntentPreview (muabase.intent.v1)
const preview = previewIntent({
  service: "lease",
  action: "book_lease",
  actor: "alice",
  trustTier: "VERIFIABLE",
  guarantees: ["Full-reserve escrow settlement", "Zero hidden fees"],
  choices: [`Total: ${split.grossCents} cents`],
  params: { grossCents: split.grossCents },
});

// Live read-only SQL over VeriTrie tables (zero SQL RLS)
const rows = await client.querySql(
  "lease",
  "SELECT id, status, daily_rate_cents FROM listings WHERE status = 'ACTIVE' LIMIT 20",
);
```

## Subpath Exports

| Subpath | Contents |
| --- | --- |
| `@muabase/sdk` | Full SDK (core + React hooks) |
| `@muabase/sdk/core` | Headless client, guards, intents, Merkle verification, SQL, and service helpers (zero React dependency) |
| `@muabase/sdk/react` | `useMuabaseTable`, `useMuabaseSql`, `useIntentAction` |
| `@muabase/sdk/intent` | `previewIntent`, `computeIntentHash`, `computeIntentHashAsync` |
| `@muabase/sdk/merkle` | Offline `veritrie.state_proof.v1` and Ed25519 checkpoint verification |
| `@muabase/sdk/sql` | `muabase.live_sql.v1` parser, validator, and evaluator |
| `@muabase/sdk/services` | Typed 1:1 namespaces for all 15 canonical Wasm services |
| `@muabase/sdk/i18n` | Dual-locale terminology dictionary (`institutional` / `fiqh`) |

## Related Packages

- [`create-muabase`](https://www.npmjs.com/package/create-muabase) — One-command app scaffolder (`npm create muabase`)
- [`@muabase/cli`](https://www.npmjs.com/package/@muabase/cli) — Zero-dependency JSON-first CLI (`muabase` / `mua`)
- [`@muabase/mcp`](https://www.npmjs.com/package/@muabase/mcp) — Official 17-tool Model Context Protocol (MCP) server for AI coding agents

## License

Dual-licensed under `MIT OR Apache-2.0`. See [github.com/nfoldx/muabase](https://github.com/nfoldx/muabase).
