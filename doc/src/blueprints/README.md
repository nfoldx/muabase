# Reference Apps & Blueprints

Every Muabase reference app composes the same 15 canonical Wasm services (`tokens`, `lease`, `staged-tx`, `evals`, `claims`, `riskpool`, `payrails`, `netting`, `yields`, `auth-delg`, `creds`, `waqf`, `escrow`, `custody`, `groups`), `veritrie.state_proof.v1` proofs, and `@muabase/headless-sdk`—tagged by capability rather than split into separate stacks.

| Blueprint | Category | Primary Users | Core Services | Key Guarantees | Guide |
|---|---|---|---|---|---|
| **P2P Luxury / Equipment Rental (93%/4%/3% Split)** | `marketplace` | Asset Owners, Borrowers, Peer Arbitrators | `tokens`, `lease`, `payrails`, `riskpool`, `claims`, `staged-tx`, `creds`, `custody` | `93/4/3` split, `>= 5100` bps floor, 24h co-owner ROFR, OAuth passkeys & gasless actions, 3-peer triage, `charity_sink` | [P2P Rental Blueprint](fashion-guild.md) |
| **Verified Dining & Curation (Bayyinah + Condorcet)** | `curation` | Diners, Critics, Tastemakers, Supper Club Hosts | `staged-tx`, `evals`, `lease`, `creds`, `payrails`, `groups`, `auth-delg` | OAuth-to-passkey onboarding, gasless receipts, `3–7` guide circles, Wasm Condorcet ranking, 93/4/3 supper club splits | [Dining Curation Blueprint](beli-competitor.md) |
| **Real Estate & Solar Co-Op + B2B Invoice Netting** | `cooperative` | Co-op Members, Property Managers, Investors | `tokens`, `yields`, `auth-delg`, `netting`, `custody`, `creds` | `>= 5100` bps tangible backing, full-reserve `custody`, `u128` yield streams, 24h ROFR, `principal_lock`, bilateral netting | [Cooperative Blueprint](mizanvest.md) |
| **Positive-Sum Ethical Forecasting (Principal-Protected)** | `forecasting` | Forecasters, Analysts, Oracles | `evals`, `yields`, `staged-tx`, `auth-delg`, `creds`, `payrails`, `custody` | `100%` `principal_lock` in `custody`, `u128` yield-funded *Ju‘alah* bounties, artifact-only Condorcet calibration, `>= 2` witness resolution | [Forecasting Blueprint](irfan-markets.md) |
| **Zero-Fee Zakat Tamlik 100% Humanitarian Corridor** | `humanitarian` | Donors, Diaspora Relief, Bridge Desks, Verifiers | `netting`, `staged-tx`, `payrails`, `creds` | `100%` *Tamlik* zero-fee principal (`ZAKAT_TAMLIK_100`), zero-PII commitments, `>= 2` verifiers, *Qabd* receipt, offline `veritrie.state_proof.v1` proofs | [Humanitarian Corridor Blueprint](humanitarian-corridor.md) |
| **Programmable Waqf & Public Square Treasury OS** | `endowment` | Endowment Founders, Masjid Boards, Treasurers, Auditors | `waqf`, `groups`, `auth-delg`, `staged-tx`, `evals`, `payrails`, `creds`, `custody` | Immutable *Hifz Asl al-Waqf* corpus lock, *shurut* period caps, 2-of-3 board quorum, explicit `intent_hash`, strict-CSP `sites` UI | [Waqf & Masjid Treasury Blueprint](waqf-masjid-treasury.md) |
| **Commercial Milestone Escrow + 2-of-3 Tahkim Arbitration** | `b2b-escrow` | SMEs, Suppliers, Investors, Scholars, Arbitrators | `escrow`, `staged-tx`, `creds`, `custody` | Scholar-attested *Istisna'* / *Mudarabah* template pinning, milestone escrow, zero-PII B2B terms, 2-of-3 *Tahkim* awards | [Escrow & Tahkim Blueprint](escrow-tahkim.md) |
| **Amanah Full-Reserve Custody & Shura Co-Custody Cooperative** | `custody` | Depositors, *Amin* Custodians, Guardian Circles, CPA Auditors | `custody`, `creds`, `groups`, `staged-tx`, `payrails`, `waqf` | 100% segregated *Wadi‘ah* compartments, continuous Merkle Proof of Solvency, `FROZEN_SHORTFALL`/`FROZEN_STALE` circuit breakers, *Taṭhīr* float purification, 2-of-3 *Shura* recovery & unilateral user exit | [Amanah Cooperative Blueprint](amanah-cooperative.md) |

Scaffold any blueprint in one command:

```bash
node tools/muabase-cli/bin/muabase.mjs init ./my-app --template <rental|dining|coop|forecasting|humanitarian|waqf|escrow|amanah|blank> --json
```
