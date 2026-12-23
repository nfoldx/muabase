# Muabase

![Muabase / Psibase Engine](./_img/logo-psibase-green.svg)

## What is Muabase

**Muabase** is a verifiable, real-time backend combining a deterministic WebAssembly runtime (`psibase`), verifiable persistent trie storage (`VeriTrie` / `libraries/veritrie`), offline SHA-256 Merkle proofs (`veritrie.state_proof.v1`), and optional `3f + 1` Byzantine fault-tolerant consensus in a single runtime.

Applications—from P2P rental marketplaces and verified pairwise curation to cooperatives, programmable *Waqf* treasuries, zero-fee humanitarian corridors, and milestone escrow with *Tahkim* arbitration—enforce commercial and stewardship invariants directly at state transitions without intermediate application servers or custodial key holding.

## This documentation

- [Reference apps & blueprints](./blueprints/README.md) — unified quickstart guides covering P2P rentals, verified dining curation, real-asset cooperatives, principal-protected forecasting, humanitarian corridors, programmable *Waqf* treasuries, milestone escrow, and full-reserve *Amanah* custody cooperatives
- [Specifications](./specifications/README.md) — core `psibase` / `VeriTrie` runtime and [Muabase protocol specification](./specifications/muabase-spec.md)
- [Development guides](./development/README.md) — building Rust/C++ Wasm services and frontend apps
- [Running infrastructure](./run-infrastructure/README.md) — operating `psinode` nodes and validators
- [Default apps](./default-apps/README.md) — system and default services bundled on the network
- [Contributing guide](./contribute/README.md) — contributing to Muabase and the underlying runtime
