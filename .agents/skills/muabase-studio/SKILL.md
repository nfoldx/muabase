---
name: muabase-studio
description: Inspect VeriTrie tables, test Wasm reducers, simulate commercial/custody/intent invariants, and connect AI agents through Muabase Studio (packages/user/Studio/ui). Use when developing, previewing, or debugging with Muabase Studio.
---

# Muabase Studio Skill

Muabase Studio (`packages/user/Studio/ui`) is the browser-based developer console for Muabase — providing real-time VeriTrie table inspection, a reactive Live SQL Workbench, `mua-edge` webhook/presign/presence console, schema & Merkle state proof verification, Wasm action & GraphQL playground, commercial & *Amānah* custody invariant simulators, `IntentPreview` verification, Headless SDK generation, and an Agents & MCP Hub.

## Key Capabilities in Studio

- **Unified Environment Switcher (`Local muanode (dev)` | `Managed Cloud (anchored)` | `Hybrid Federated` | `Sandbox`) & `Cmd+K` Palette**: Switch all Studio consoles (`/tables`, `/sql`, `/actions`, `/edge`, `/invariants`, `/sdk`, `/cloud`, `/agents`) cleanly between local `muanode`, Managed Cloud endpoints, and the offline sandbox, and open the `CLI / MCP` 1:1 parity drawer (`mua ...`) from any route.
- **Table Explorer (`/tables`)**: Browse core VeriTrie tables (including `custody` compartments, `ReserveAttestationTable`, `PurificationLedgerTable`, `EvidenceAttestationTable`, `TriageCaseTable`, `RankingRoundTable`) with sorting, filtering, JSON/CSV export, Schema view, Live Subscription snippet copy, and Slide-over Row Inspector with `veritrie.state_proof.v1` state proof checks.
- **Live SQL Workbench (`/sql`)**: SpacetimeDB-inspired read-only `muabase.live_sql.v1` SQL editor with zero-float/zero-DML guards, live `muanode` or Sandbox execution, `veritrie.state_proof.v1` commitment metadata, and 1-click `useMuabaseSql` React hook + `mua sql` CLI export.
- **Actions & GraphQL Playground (`/actions`)**: Switch between schema-driven Form Mode and JSON Mode for every canonical action across all 15 services (`tokens` through `groups` and `custody`), test live GraphQL queries against `muanode` (including `prudential_snapshot`), and export `@muabase/sdk` TypeScript, `curl`, or MCP JSON calls.
- **`mua-edge` & Realtime Console (`/edge`)**: Inspect `ATTESTED` inbound Stripe Connect webhooks (`stripe-v1` → `payrails::confirmSettlement`), test `FALSIFIABLE` `/edge/presign` SHA-256 media commitments for R2/S3/Supabase Storage, and monitor `OPAQUE` ephemeral collaborative presence rooms.
- **Invariants Studio (`/invariants`)**: Interactive simulators for `COMMERCIAL_93_4_3` (with `<= 500 bps` SaaS ceiling), `ZAKAT_TAMLIK_100` zero-fee humanitarian splits, `>= 5100 bps` tangible asset floors, Dual-Witness SHA-256 gates, Schulze Condorcet artifact-only tournaments, `custody` continuous solvency & *Taṭhīr*, and `muabase.intent.v1` `IntentPreview` hashes.
- **Managed Cloud Console (`/cloud`)**: Provision `anchor` or multi-org Hybrid `3f + 1` `bft` deployments, visually block single-vendor BFT quorum concentration (`externalCount < floor(2N/3) + 1`), verify `veritrie.state_proof.v1` L1/L2 checkpoints and isolated `sites`/`supervisor.{{root}}` WebAuthn origins, configure `creds` gasless sponsor budgets, export verified `muabase.exit_snapshot.v1` bundles to self-host, sign off via `ExplicitIntentDrawer`, and copy 1:1 `mua --json --dry-run` and `@muabase/mcp` commands from every panel.
- **Agents & MCP Hub (`/agents`)**: 1-click `mua setup` snippets for Claude Code, Cursor, Codex, Antigravity, Windsurf, and VS Code, plus an interactive MCP Tool Tester covering all 17 `@muabase/mcp` tools.

## Agency, Anti-Coercion & Toil-Automation Rule in Studio

Follow the core agency rule in `.agents/skills/muabase/SKILL.md`. In Studio UI pages and simulators, enforce invariants in Wasm/SDK validation, render `IntentPreview` (`muabase.intent.v1`) with an explicit `intent_hash` on consequential forms, never render human scores/leaderboards or pre-checked defaults, and automate split, SHA-256, and Merkle checks.

## Running Studio Locally

```bash
cd packages/user/Studio/ui
yarn dev
```

Always verify canonical service slugs and quickstarts with `node --test tools/test-quickstarts.mjs tools/test-studio-cloud.mjs` after editing Studio files.
