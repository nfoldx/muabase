# Muabase: Ethical & Shariah Compliance Specification

> **Classical Jurisprudence Framework (*Fiqh al-Mu‘amalat*) & Mathematical Invariant Model**  
> *Authoritative Reference for Shariah Supervisory Boards (SSBs), Islamic Financial Institutions (IFIs), Ethical Cooperatives, and Legal Auditors.*

---

## 1. Executive Summary & Juridical Philosophy

Muabase is a verifiable, real-time backend—fusing a deterministic Wasm runtime (`psibase`), verifiable persistent trie storage (`VeriTrie` / `libraries/veritrie`), and tiered execution (`anchor` default production / `standalone` local dev / `bft` adversarial opt-in)—engineered to enforce commercial, custodial, and evidentiary invariants aligned with classical Hanafi-Maturidi epistemology and Islamic commercial jurisprudence (**Fiqh al-Mu‘amalat**).

Many conventional payment platforms, custodial exchanges, and smart contract networks expose participants to structural failures:
1. **High Intermediary Take-Rates & Late-Fee Extraction (*Riba*):** Centralized marketplaces often charge 20%–35% platform take-rates or retain borrower late fees and cancellation penalties as revenue.
2. **Commingling (*Khalt*) & Hidden Rehypothecation:** Pooled omnibus custodians blend depositor funds, *Zakat*, *Waqf* principal, and operating fees, leaving depositors trapped when paper audits fail too late.
3. **Contractual Ambiguity (*Gharar*) & Dark-Pattern Coercion:** Opaque terms, pre-checked opt-ins, silent defaults, discretionary fee changes, and unverified dispute or people-ranking algorithms erode informed moral agency (*Niyyah* and *Ikhtiyār*).
4. **Speculative Token Dynamics (*Maysir* & *Qimar*) & Unbacked Debt Discounting (*Bay‘ al-Dayn*):** Networks reliant on volatile gas tokens or secondary trading of unbacked receivables decouple claims from tangible economic assets.

Muabase addresses these failure modes under a unified Four-Pillar Thesis (**Constrain the Machine, Free the Human** — see [`OPINIONS.md`](./OPINIONS.md) and [`doc/REGULATORY_THESIS.md`](./doc/REGULATORY_THESIS.md)):
1. **Epistemic Hygiene (*Ḥawāss*, *Khabar*, *ʿAql*) Across a Concentric Core–Witness–Edge Boundary:** Legible UX (*ḥawāss*), Circle-governed accredited domain testimony (*khabar* via `creds` `domain_badge` and `staged-tx` dual-witness *Bayyinah*), and deterministic Wasm state verification (*ʿaql* via `muabase_core` and `custody`).
2. **Hard System Constraints (*Amānah* Infrastructure):** Software-as-Free-Speech (protocol authors hold 0 keys and extract 0 rent) paired with explicit deployment custody choices (`SELF_CUSTODY`, `SHURA_CO_CUSTODY`, `WADIAH_TRUST`), 7-compartment zero-*khalt* segregation, live CPA Proof of Solvency, shortfall/stale circuit breakers keeping user exits open, and *Taṭhīr* 100% purification to `"charity"`.
3. **Preserved Moral Agency (*Niyyah*, *Ikhtiyār*, *Taklīf*):** Every consequential action surfaces a deterministic `muabase.intent.v1` `IntentPreview` separating *What the System Guarantees* from *What You Are Choosing* and passes an explicit caller-supplied `intent_hash` (`64-hex`), while banning pre-checked opt-ins, silent financial defaults, engagement feeds, and global numeric person-scoring.
4. **Automating Toil Protects Human *Waqt* & *ʿAql*:** Deterministic Wasm absorbs double-entry accounting, `u128` fixed-point math, Merkle sealing, and selective-disclosure encryption automatically so human time (*waqt*) and intellect (*ʿaql*) stay free for worship, stewardship, and high-value judgment.

```mermaid
flowchart TD
    subgraph Core_Jurisprudence ["Classical Fiqh al-Mu'amalat & Epistemic Core"]
        Riba["Prohibition of Riba & Khalt\n(No Interest / Zero Commingling)"]
        Gharar["Prohibition of Gharar & Coercion\n(IntentPreview + Ricardian Bayyinah)"]
        Maysir["Prohibition of Maysir & Vanity\n(Zero Speculative Tokens / No People-Ranking)"]
        Dayn["Prohibition of Bay' al-Dayn\n(>= 51% Tangible Asset Backing Floor)"]
    end

    subgraph State_Invariants ["State-Transition Invariants in Wasm"]
        CharitySink["charity_sink & tathir_purification\n100% Punitive Fees & Float Interest to 'charity'"]
        EvidenceGate["evidence_gate & intent_preview\n2-Witness Badge Gate + Explicit intent_hash"]
        CondorcetEvals["evals (Ju'alah Halaqa)\nObjective Artifact-Only Tournaments"]
        TangibleFloor["tangible_floor >= 5100 bps\nAppraiser-Attested Tangible Floor"]
    end

    subgraph Affirmative_Institutions ["Affirmative Ethical Institutions"]
        Ijarah["lease (Ijarah al-Manafi')\nGoverned <= 500 bps SaaS / 93% Owner"]
        RiskPool["risk_pool (Takaful Pool)\nMember-Owned Mutual Risk Pool"]
        Custody["amanah_custody & shura_cocustody\n7 Compartments + Solvency Proof + Mirath"]
        Waqf["principal_lock (Hifz Asl al-Waqf)\nImmutable Corpus Preservation"]
        Muqassah["netting (Muqassah)\nZero-Fee Automated Debt Clearance"]
    end

    Riba --> CharitySink
    Gharar --> EvidenceGate
    Maysir --> CondorcetEvals
    Dayn --> TangibleFloor

    CharitySink --> Affirmative_Institutions
    EvidenceGate --> Affirmative_Institutions
    CondorcetEvals --> Affirmative_Institutions
    TangibleFloor --> Affirmative_Institutions
```

---

## 2. Foundational Legal Maxims & Invariant Mapping

The protocol operationalizes classical legal maxims (*Al-Qawa‘id al-Fiqhiyyah*) established across the four Sunni *madhahib* (Hanafi, Maliki, Shafi‘i, Hanbali) and codified in the *Majallah al-Ahkam al-‘Adliyyah*:

### 2.1 The Principle of Risk-Reward Symmetry (*Al-Ghunm bi al-Ghurm*)
> *“Entitlement to revenue corresponds to exposure to liability.”* (Majallah, Art. 87; Hedaya)

In Muabase, capital providers cannot receive guaranteed returns without assuming asset liability:
- In rental and lease contracts (`packages/user/Lease`), the asset owner (*Mu’jir*) bears structural risk and depreciation while the lessee (*Musta’jir*) pays strictly for temporary right-of-use (*Manfa‘ah*).
- In fractional co-buying pools (`packages/user/Tokens`), rental yields and physical risks are distributed pro-rata according to digital equity ownership (*Musharakah*).

### 2.2 Benefit Accompanies Liability (*Al-Kharaj bi al-Daman*) & Purification (*Taṭhīr*)
> *“Revenue is justified by risk-bearing.”* (Sunan Abu Dawud, Tirmidhi; Majallah, Art. 85)

Platforms, custodians, and lenders are strictly barred from profiting from time-value extensions, debtor distress, or idle-deposit float interest. Punitive late fees (`lease`) and unavoidable legacy banking float interest (`custody::purifyFloatInterest`) route 100% away from the operator/creditor to `"charity"` (`charity_sink` / `tathir_purification`).

### 2.3 Prohibition of Deception & Uncertainty (*Nahy ‘an al-Gharar*) & Valid *Niyyah*/*Ikhtiyār*
> *“The Prophet (peace be upon him) prohibited sales involving Gharar (uncertainty/hazard).”* (Sahih Muslim)

Every consequential action executes deterministic WebAssembly code over unambiguous Ricardian contracts and surfaces a pre-flight `muabase.intent.v1` `IntentPreview` (`intent_preview`) requiring a caller-supplied `intent_hash`, barring hidden fees, silent defaults, and pre-checked opt-ins.

### 2.4 Sanctity of Stipulations (*Al-Muslimun ‘ala Shurutihim*) & Protection of *Waqt*/*ʿAql*
> *“Muslims are bound by their stipulations, except a stipulation that makes lawful what is unlawful or unlawful what is lawful.”* (Tirmidhi, Abu Dawud)

Deterministic Wasm automates mechanical conservation, *shurut* caps, and Merkle sealing so human time (*waqt*) and intellect (*ʿaql*) are spared bureaucratic toil while contractual stipulations execute faithfully.

---

## 3. Comprehensive Dual-Locale Terminology Dictionary (30 Canonical Keys)

Muabase isolates presentation terminology in off-chain dictionaries (`@muabase/headless-sdk` and [`spec/protocol-manifest.json`](./spec/protocol-manifest.json)) while keeping all 15 Wasm service slugs neutral and permanent. The table below establishes all **30** canonical keys:

| Canonical Key (`key`) | Institutional Primitive (`"institutional"`) | Jurisprudential Locale (`"muamalat"`) | Transliteration & Linguistic Root | Classical Legal Basis & AAOIFI Standard Citation | Underlying Wasm Service |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `asset_pool` | RWA Asset Series / Series LLC | **Sukuk al-Qirad / Musharakah** | *Ṣukūk al-Qirāḍ / Mushārakah* (شراكة / صكوك) | Fractional co-ownership of real physical assets (*A‘yān*) with shared equity, risk, and liability. **AAOIFI Standard No. 12 (Sharika) & No. 17 (Investment Sukuk).** | `"tokens"` |
| `lease` | Fixed Lease / P2P Rental | **Ijarah al-A‘yan wa al-Manafi‘** | *Ijārah al-A‘yān wa al-Manāfi‘* (إجارة المنافع) | Legal separation of permanent asset corpus (*‘Ayn*) from temporary right-of-use (*Manfa‘ah*). **AAOIFI Standard No. 9 (Ijarah).** | `"lease"` |
| `equity_lease` | Progressive Lease-to-Own / Equity Lease | **Musharakah Mutanaqisah** | *Mushārakah Mutanāqiṣah* (مشاركة متناقصة) | Diminishing partnership where lessee gradually acquires fractional equity shares alongside declining rental payments. **AAOIFI Standard No. 12 (Musharakah).** | `"lease"` |
| `risk_pool` | Mutual Risk Pool | **Takaful (Tabarru‘ & Ta‘awun)** | *Takāful, Tabarru‘, Ta‘āwun* (تكافل / تبرع) | Member-owned mutual risk pool operating on cooperative loss-sharing (*Tabarru‘* & *Ta‘awun*). Underwriting surplus (*Fā’iḍ*) returned pro-rata. **AAOIFI Standard No. 26 (Takaful).** | `"riskpool"` / `"yields"` |
| `claim_council` | Peer Triage Committee | **Majlis al-Tahkim & Shura** | *Majlis al-Taḥkīm* (مجلس التحكيم والشورى) | Impartial arbitration by qualified peers (*Ḥakam*) evaluating verifiable physical evidence (*Bayyinah*). **AAOIFI Standard No. 5 (Guarantees & Testimony).** | `"claims"` |
| `evals` | Objective Bounty & Claim Ranking | **Ju‘alah Halaqa** | *Ju‘ālah* (جعالة / حلقة) | Performance-based compensation for verified work items or deliverables, ranked via Condorcet-consistent pairwise tournaments over 32-byte digests (never people). **AAOIFI Standard No. 15 (Ju'alah).** | `"evals"` |
| `principal_lock` | Trust Principal Preservation Lock | **Hifz Asl al-Waqf** | *Ḥifẓ Aṣl al-Waqf* (حفظ أصل الوقف) | Strict preservation of trust corpus (*Aṣl*); state transitions reject outward principal transfers, allowing only generated yield (*Manfa‘ah*) to flow. **AAOIFI Standard No. 33 (Waqf).** | `"auth-delg"` / `"waqf"` |
| `priority_window` | Co-Owner Right of First Refusal | **Haqq al-Shuf‘ah** | *Ḥaqq al-Shuf‘ah* (حق الشفعة) | Mandatory exclusive pre-emption window for existing fractional co-owners (*Shurakā’*) before units can be offered to external parties. **Majallah al-Ahkam al-‘Adliyyah, Arts. 950–1044.** | `"tokens"` / `"token-swap"` |
| `charity_sink` | Public Endowment Charity Sink | **Masraf al-Sadaqah** | *Maṣraf al-Ṣadaqah* (مصرف الصدقة) | Absolute non-profiteering rule: punitive late fees and purified float interest route irrevocably to `"charity"`. **AAOIFI Standard No. 3 (Default in Payment).** | `"lease"` / `"custody"` |
| `netting` | Multilateral Invoice Netting | **Muqassah** | *Muqāṣṣah* (مقاصة) | Algorithmic set-off between reciprocal trading partners extinguishing obligations without physical money transfers. **AAOIFI Standard No. 4 (Settlement of Debt by Barter).** | `"netting"` |
| `liquidity_bridge` | Earned-Respect Liquidity Bridge | **Wajahah & Hawalah** | *Wajāhah wa Ḥawālah* (وجاهة وحوالة) | Debt novation and liquidity routing backed by verified 90-day settled commercial volume, clearing audit hashes, and locked Waqf reserves without interest. **AAOIFI Standard No. 7 (Hawalah).** | `"netting"` |
| `domain_badge` | Domain Competence Credential | **Ikhtisas (Domain Specialization)** | *Ikhtiṣāṣ* (اختصاص) | Circle-governed soulbound capability verification (`"humanitarian-verifier"`, `"cpa-auditor"`, `"shariah-reviewer"`, `"rwa-appraiser"`, `"amanah-custodian"`). **AAOIFI Standard No. 5.** | `"creds"` |
| `tangible_floor` | Tangible Asset Backing Floor (>= 51%) | **Nisbat al-‘Ayn al-Haqiqiyyah** | *Nisbat al-‘Ayn* (نسبة العين الحقيقية) | Mathematical floor enforcing $\ge 51\%$ tangible asset/usufruct backing (attested by `"rwa-appraiser"`) to bar naked debt trading (*Bay‘ al-Dayn*). **AAOIFI Standard No. 21 & No. 17.** | `"tokens"` |
| `evidence_gate` | Dual-Witness Evidentiary Gate | **Bayyinah (Dual Proof / Attestation)** | *Bayyinah* (بينة عادلة) | Two-witness quorum verification of physical evidence digests (receipt hashes, condition photos) by badged witnesses outside `conflict_set`. **Qur'an 2:282; AAOIFI Standard No. 5.** | `"staged-tx"` |
| `payrails` | Non-Custodial Multi-Chain Splits | **Amanah Ghayr Hiyaziyyah (Trustee Escrow)** | *Amānah Ghayr Ḥiyāziyyah* (أمانة غير حيازية) | Fiduciary settlement without possession; zero-key client-side multisig (Taproot Miniscript, EVM Safe) and direct payment splits eliminating custodial commingling. **Majallah, Arts. 762–832.** | `"payrails"` |
| `group` | Group / Trade Guild & Cooperative | **Jama'ah / Niqabah (Sharikah)** | *Jamā'ah / Niqābah* (جماعة / نقابة) | Recursive standing community, trade guild, chapter, or time-bounded cohort (`MAX_CONCENTRIC_DEPTH = 8`). | `"groups"` |
| `circle` | Decision Circle / Roundtable & Review Panel | **Halaqat al-Shura / Majlis** | *Ḥalaqat al-Shūrā / Majlis* (حلقة الشورى) | Bounded deliberation unit (default 3–7 peers, flexible 1–64) executing quorum governance, evidence-gated recall, and opt-in *Shura* delegation. **Qur'an 42:38.** | `"groups"` |
| `zakat_tamlik` | Zero-Fee Direct Principal Vault (100% Beneficiary Delivery) | **Zakat Tamlik Vault (Tamlik al-Asnaf 100%)** | *Tamlīk al-Zakāh li al-Aṣnāf* (تمليك الزكاة للأصناف) | Mandatory 100% transfer of Zakat corpus ownership (*Tamlīk*) directly to eligible recipients (*Aṣnāf*) with zero fee deduction and confirmed *Qabd*. **Qur'an 9:60; AAOIFI Standard No. 35.** | `"payrails"` |
| `asnaf_gate` | Zero-PII Dual-Witness Beneficiary Eligibility Gate | **Asnaf Verification Gate (Bayyinat Istihqaq al-Zakat)** | *Bayyinat Istiḥqāq al-Zakāh* (بينة استحقاق الزكاة) | Salted 32-byte SHA-256 beneficiary commitment attested by $\ge 2$ witnesses holding `"humanitarian-verifier"` (*Ikhtiṣāṣ*) plus confirmed *Qabd* receipt without exposing PII on-chain. **Qur'an 2:282 & 9:60; AAOIFI Std 5 & 35.** | `"staged-tx"` |
| `fx_bridge` | Licensed Non-Custodial Bridge Liquidity Desk | **Bridge Liquidity Desk (Maktab al-Sarf wa al-Hawalah)** | *Maktab al-Ṣarf wa al-Ḥawālah* (مكتب الصرف والحوالة) | Non-custodial directory of licensed bridge-country exchange houses publishing Safe/Taproot multisig vaults and transparent FX spreads without platform custody. **AAOIFI Standard No. 1 & No. 7.** | `"netting"` |
| `sadaqah_tip` | Optional Donor Infrastructure & FX Subsidy Split | **Tabarru‘ / Sadaqah Nafilah Infrastructure Split** | *Ṣadaqah Nāfilah / Tabarru‘* (صدقة نافلة / تبرع) | Separate voluntary donor gratuity (*Tabarru‘*) to an explicit `infra_ops_vault` (distinct from `"charity"`) so Zakat principal remains 100% intact. **AAOIFI Standard No. 35.** | `"payrails"` |
| `remittance` | Non-Commercial P2P Personal Remittance Attestation | **Hawalah Shakhsiyyah & Iqrar Ghayr Tijari** | *Ḥawālah Shakhṣiyyah wa Iqrār* (حوالة شخصية وإقرار) | Standardized Ricardian declaration confirming non-commercial peer-to-peer personal remittance to verified non-SDN individuals. **Majallah, Art. 1587 (Iqrar); OFAC GL 6.** | `"staged-tx"` |
| `waqf` | Perpetual Endowment & Corpus Lock | **Waqf Endowment (Hifz Asl al-Waqf)** | *Waqf / Ḥifẓ Aṣl al-Waqf* (وقف / حفظ أصل الوقف) | Rule-locked endowment corpus preservation, donor *shurut* periodic tranche caps, quorum/auditor yield attestation, and multi-party key recovery. **AAOIFI Standard No. 33 (Waqf).** | `"waqf"` |
| `escrow` | Commercial Milestone Escrow & 2-of-3 Arbitration | **Commercial Muamalat & Native Tahkim Arbitration** | *Mu‘āmalāt wa Taḥkīm* (معاملات وتحكيم) | Scholar-attested *Istisna‘* / *Mudarabah* milestone escrow, custody posture selection, dispute freeze, and 2-of-3 *Tahkim* arbitrator rulings. **AAOIFI Standard No. 11 & No. 13.** | `"escrow"` |
| `amanah_custody` | Full-Reserve Segregated Custody | **Wadi‘ah Yad Amanah & Bayt al-Mal** | *Wadī‘ah Yad Amānah* (وديعة يد أمانة) | Full-reserve 7-compartment custodial ledger prohibiting commingling (*khalt*), rehypothecation, or shadow credit. **Majallah, Arts. 762–774; AAOIFI Governance Std.** | `"custody"` |
| `shura_cocustody` | 2-of-3 Co-Custody & Exit Protection | **Shura Co-Custody (Amin + Guardian)** | *Shūrā* Co-Custody (شورى / أمين) | 2-of-3 co-custody between User, *Amin* Custodian, and Guardian Circle (`groups`) guaranteeing custodian-bypassing `UNILATERAL_USER_EXIT`. **Qur'an 42:38.** | `"custody"` |
| `solvency_proof` | Continuous Merkle Proof of Solvency | **Bayyinat al-Mala’ah (100% Reserve Proof)** | *Bayyinat al-Malā’ah* (بينة الملاءة) | Live CPA-attested `verified_reserve >= total_liabilities` within `max_attestation_age_sec`; triggers shortfall/stale inflow & fee freeze while keeping user withdrawals open. **Qur'an 2:282.** | `"custody"` |
| `tathir_purification` | Automated Float & Penalty Purification | **Tathir al-Mal (100% Charity Sink)** | *Taṭhīr al-Māl* (تطهير المال) | Deterministic routing of 100% of unavoidable legacy banking float interest (`purifyFloatInterest`) and punitive penalties directly to `"charity"`. **AAOIFI Standard No. 3 & No. 21.** | `"custody"` |
| `mirath_recovery` | Estate & Account Recovery Policy | **Mirath & Hifz al-Mal (Fara’id Recovery)** | *Mīrāth / Farā’iḍ* (ميراث / حفظ المال) | Timelocked 2-of-3 `LOST_KEY` and estate inheritance migration (`MIRATH_ESTATE`) bound to a pre-registered `mirath_directive_hash`. **Qur'an 4:11–12.** | `"custody"` |
| `intent_preview` | Deterministic Pre-Flight Intent Receipt | **Legible Niyyah & Ikhtiyar Summary** | *Niyyah wa Ikhtiyār* (نية واختيار) | Canonical `muabase.intent.v1` pre-flight receipt separating system guarantees from user choices prior to signing `intent_hash`. **Hadith: *Innama al-A‘mal bi al-Niyyat* (Bukhari 1).** | `"staged-tx"` |

---

## 4. Hardcoded Invariant Specifications & Fiqh Proofs

### 4.1 Invariant 1: Zero-*Riba* Restitution & Community Charity Sink (`charity_sink`)

#### The Classical Fiqh Problem
In traditional finance, lenders and rental platforms charge interest on overdue payments, compounding debt and profiting from the debtor’s financial distress (*Riba al-Jahiliyyah*). When a renter returns equipment late or a borrower delays repayment, charging an additional time-value fee is unanimously prohibited by classical consensus (*Ijma‘*). However, without a financial deterrent, delinquent actors may abuse the lessor's capital.

#### The Mathematical Solution in Muabase
In `packages/user/Lease` (`processLateReturn`), any late-return settlement accepts two explicit non-negative integer inputs totaling $P_{\text{total}} = C_{\text{actual}} + S_{\text{deterrent}}$:
1. **Actual Direct Compensatory Damage ($C_{\text{actual}}$ / `actual_cost`):** Directly provable costs incurred by the injured party (e.g., dry cleaning, repair fees, documented kitchen prep costs), gated when $C_{\text{actual}} > 0$ by either bilateral `lessee_co_signed == true` (`caller == lessee`) or an approved `claims::getTriageReceipt` with $\text{approvedAmount} \ge C_{\text{actual}}$.
2. **Punitive Deterrence Surcharge ($S_{\text{deterrent}}$ / `late_deterrent_penalty`):** An enforced penalty designed to deter willful negligence.

$$
\Delta \text{Balance}(\text{Lessor}) = C_{\text{actual}}
$$

$$
\Delta \text{Balance}(\text{CharitySink}) = S_{\text{deterrent}}
$$

$$
\forall \text{ transaction } t, \quad \frac{\partial \text{Balance}(\text{Lessor})}{\partial S_{\text{deterrent}}} = 0
$$

100% of $S_{\text{deterrent}}$ is routed unconditionally by the state transition to `"charity"` (`charity_sink_account`, which cannot equal `lessor`). Under no circumstances can the lessor, lender, or node operator receive more than their verified compensatory restitution ($C_{\text{actual}}$).

#### Shariah Citation
> *“If a debtor defaults willfully, a penalty may be imposed upon him, provided that the penalty is spent on charitable purposes under the supervision of the Shariah Supervisory Board, and no part of it is taken by the creditor as income.”*  
> — **AAOIFI Shariah Standard No. 3 (Default in Payment by a Debtor), Clause 5/1**

---

### 4.2 Invariant 2: Binary *Bayyinah* Dual-Witness Evidentiary Gate (`evidence_gate`)

#### The Classical Fiqh Problem
Disputes in digital commerce are frequently compromised by fraudulent reviews, bot farms, and unilateral platform adjudication without verifiable witnesses. Islamic law requires verifiable testimony (*Shahadah*) and documentary proof (*Bayyinah*) provided by independent, domain-qualified witnesses—without turning human probity into speculative numeric leaderboards.

#### The Mathematical Solution in Muabase
In `packages/system/StagedTx` and `packages/user/Claims`, escrow releases and evidence claims require a cryptographic 2-witness quorum outside `conflict_set` holding active Circle-governed domain competence badges (`Ikhtisas`):

$$
\text{Quorum Valid} \iff \sum_{i=1}^{n} \mathbb{I}\left(\text{Sign}(W_i, H(M)) \land W_i \notin \text{ConflictSet} \land \text{DomainBadge}(W_i) \in \mathcal{D}\right) \ge 2
$$

Where:
- $H(M)$ is the 32-byte SHA-256 digest of the physical evidence (e.g., photo of returned item, itemized POS receipt hash).
- $W_i \notin \text{ConflictSet}$ enforces automatic conflict-of-interest recusal (proposer and counterparties cannot witness).
- $\text{DomainBadge}(W_i) \in \mathcal{D}$ verifies an active Circle-governed specialization badge in `creds` (`"humanitarian-verifier"`, `"cpa-auditor"`, `"shariah-reviewer"`, `"rwa-appraiser"`, `"amanah-custodian"`), recallable via `creds::revokeDomainBadgeByRecall`.

#### Shariah Citation
> *“And bring to witness two witnesses from among your men. And if there are not two men, then a man and two women from those whom you accept of witnesses…”*  
> — **Qur'an 2:282 (Ayat al-Mudayanah)**

---

### 4.3 Invariant 3: Objective *Ju‘alah* Curation vs Elimination of Vanity Contests (`evals`)

#### The Classical Fiqh Problem
Web2 social networks rank individuals based on vanity metrics (followers, likes, popularity contests), fostering deceptive self-promotion and information cascades. Islamic jurisprudence prohibits vanity speculation and requires that compensation be tied to defined, verified work deliverables (*Ju‘alah*).

#### The Mathematical Solution in Muabase
Muabase prohibits global numeric people-scoring (`trust_score` / `precision_score` are retired) and relies strictly on artifact-only `evals` ranking paired with `groups` evidence-gated binary recall (`quorum >= 2`, target recused) and opt-in *Shura* delegation.
- **Humans are never ranked.**
- Only verifiable 32-byte SHA-256 artifact digests (representing work items, dishes, claims, grants, or proposals owned in any app's own `namespace`) can be registered in an `evals` `RankingRound`.
- Ranking is computed via Wasm-native **Schulze Condorcet Tournaments** in `packages/user/Evaluations` (or anchored via `anchorOffchainRankingReceipt`), emitting an immutable pull-based `RankingReceipt`.

#### Shariah Citation
> *“Ju‘alah is a contract in which one party offers a specified compensation to whoever accomplishes a determined or undetermined service requiring an effort.”*  
> — **AAOIFI Shariah Standard No. 15 (Ju'alah), Clause 2**

---

### 4.4 Invariant 4: Tangible Asset Parity Floor & Prohibition of Debt Trading (`tangible_floor`)

#### The Classical Fiqh Problem
The trading of debt contracts (*Bay‘ al-Dayn*) at a discount or premium is strictly prohibited because trading monetary obligations against money of a different amount constitutes *Riba al-Fadl*. Under AAOIFI standards, a bundle of assets containing both debt receivables and tangible physical assets can only be traded at non-par if tangible assets constitute a predominant share.

#### The Mathematical Solution in Muabase
In `packages/user/Tokens` and `packages/user/TokenSwap`, RWA tokens are attested by an accredited `"rwa-appraiser"` (`appraiser_attestation_hash`) and annotated with a verifiable tangible backing ratio:

$$
\text{TangibleRatio}_{\text{bps}} = \frac{\text{Value of Physical Real Assets (A‘yān)} + \text{Usufruct (Manāfi‘)}}{\text{Total Portfolio Valuation}} \times 10{,}000
$$

The consensus engine enforces the strict invariant:

$$
\text{TangibleRatio}_{\text{bps}} \ge 5100 \quad (51.00\%)
$$

If an asset pool's physical backing drops below 51%, secondary market trading at a discount or premium is **automatically halted by the state machine** (`TokenSwap` reads `AssetPoolConfig` authoritatively from `tokens`).

#### Shariah Citation
> *“If the assets of a Sukuk pool represent a mixture of tangible assets, usufructs, services, and debts/cash, it is permissible to trade the Sukuk at market value provided that the tangible assets and usufructs constitute the majority of the pool (at least 51%). If they do not, the rules of debt exchange (Sarf and Bay' al-Dayn) apply.”*  
> — **AAOIFI Shariah Standard No. 17 (Investment Sukuk), Clause 5/1/8/5**

---

### 4.5 Invariant 5: Right of First Refusal (*Haqq al-Shuf‘ah* / `priority_window`)

#### The Classical Fiqh Problem
When an owner of a fractional property or business asset sells their share to an unknown third party, existing co-owners face operational friction, unwanted partners, and potential loss of harmony. Classical Islamic law gives existing co-owners the legal right of pre-emption (*Shuf‘ah*) to acquire the outgoing partner's share at fair market value before outside buyers.

#### The Mathematical Solution in Muabase
When a co-owner lists their digital shares (`Tokens` / `TokenSwap`) for sale:
1. An on-chain pre-emption lock (`priority_window_sec`, default $86{,}400\text{ seconds} = 24\text{ hours}$) is automatically activated.
2. During this window, only existing shareholders of that specific `tokenId` series can purchase the offered units.
3. External accounts attempting to fill a listing during this window are rejected with `Haqq al-Shuf'ah Violation`.

#### Shariah Citation
> *“The Prophet (peace be upon him) decreed the right of pre-emption (Shuf‘ah) in every undivided joint property.”*  
> — **Sahih al-Bukhari, Hadith 2257; Majallah, Art. 950**

---

### 4.6 Invariant 6: Trust Corpus Preservation Lock (*Hifz Asl al-Waqf* / `principal_lock`)

#### The Classical Fiqh Problem
Endowments (*Awqaf*) are established to create perpetual public benefit. A central tenet of Waqf jurisprudence is that the principal corpus (*Asl*) can never be sold, pledged, gifted, or consumed; only the generated productive fruit or rental yield (*Manfa‘ah* / *Thamarah*) may be distributed to beneficiaries.

#### The Mathematical Solution in Muabase
In `packages/system/AuthDelegate` (`setEndowmentPolicy`, timelocked scholar-attested `proposeTargetMigration`/`executeTargetMigration`), `packages/user/Waqf`, and `packages/user/Custody` (`WAQF_CORPUS`):
- Corpus accounts and endowments are permanently locked (`principal_locked == true`).
- Outward asset transfer or withdrawal actions attempting to debit principal for consumption are rejected at state transition (`Waqf Corpus Lock Violation`).
- Generated rental/investment yield flows into `yield_balance` and releases strictly under immutable *shurut* categories, per-disbursement caps, and cumulative `PeriodPolicy` bounds.

#### Shariah Citation
> *“Give the property as an endowment: its corpus may not be sold, gifted, or inherited, and its fruits shall be spent for charitable purposes.”*  
> — **Hadith of Umar ibn al-Khattab on the Waqf of Khaybar (Sahih al-Bukhari, Hadith 2772; AAOIFI Standard No. 33)**

---

### 4.7 Invariant 7: Multilateral Debt Clearance & Liquidity Routing (`netting` & `liquidity_bridge`)

#### The Classical Fiqh Problem
Commercial supply chains suffer from liquidity crunches when businesses wait 60–90 days for invoice payment. Predatory factoring companies exploit this by buying invoices at steep discounts (charging 2%–5% per invoice), which constitutes prohibited debt discounting (*Bay‘ al-Dayn*).

#### The Mathematical Solution in Muabase
In `packages/user/Netting`:
1. **Algorithmic Set-Off (*Muqassah*):** On-chain, `executeBilateralNetting(invoice_1_id, invoice_2_id)` cancels reciprocal B2B obligations registered via `registerInvoice` at zero factoring cost ($0\%$ interest, $0\%$ factoring fee).
2. **Audit-Backed Novation (*Wajahah & Hawalah*):** `computeWajahahLimit` binds trade credit lines to verified 90-day settled volume, `clearing_audit_hash`, and locked `waqf` reserves, callable by corridor counterparties or accredited `"amanah-custodian"` badge holders.

#### Shariah Citation
> *“Muqassah (set-off) is the clearing of reciprocal debts between two parties, and it is legally permissible and encouraged to extinguish obligations without cash transfer.”*  
> — **AAOIFI Shariah Standard No. 4 (Settlement of Debt by Barter), Clause 2**

---

### 4.8 Invariant 8: Non-Custodial Trustee Settlement (`payrails`)

#### The Classical Fiqh Problem
Under classical law, a deposit or escrow held by a fiduciary is a trust (*Amanah*). If a platform mixes user payments with its own operating treasury, it violates trust. Where deployments opt for `SELF_CUSTODY`, zero intermediary possession eliminates commingling altogether.

#### The Mathematical Solution in Muabase
In `packages/user/Payrails`:
- Node operators hold **zero private keys** over `SELF_CUSTODY` / `EXTERNAL_ATTESTED` user funds.
- Settlement intents declare `settlement_track` (`"EXTERNAL_ATTESTED"` or `"CUSTODIAL_ATOMIC"`), governed SaaS caps (`<= 500 bps`), and an explicit `intent_hash`, settling directly via Taproot Miniscript, EVM Safe, Solana Squads, or Stripe Connect destination charges, confirmed by an independent co-attestor (`!= payer`).

#### Shariah Citation
> *“An item held in trust (Amanah) is not subject to liability if lost or destroyed without negligence or transgression by the trustee.”*  
> — **Majallah al-Ahkam al-‘Adliyyah, Art. 768**

---

### 4.9 Invariant 9: Zero-Fee Zakat *Tamlik* Routing, *Qabd* & Zero-PII *Asnaf* Gate (`zakat_tamlik` & `asnaf_gate`)

#### The Classical Fiqh Problem
Across all four classical Sunni *madhahib* and AAOIFI Shariah Standard No. 35, valid discharge of obligatory **Zakat** requires **Tamlik** (*Tamlīk al-Zakāh*): transferring full, unencumbered ownership directly to eligible human recipients (*Aṣnāf*; Qur'an 9:60) with confirmed possession (*Qabd*), without deducting platform fees from the Zakat principal and without exposing vulnerable recipients' PII (*Satr* / *La Darar wa la Dirar*).

#### The Mathematical Solution in Muabase
1. **Strict Zero-Fee Principal Conservation (`CorridorSplitMode::ZAKAT_TAMLIK_100`):** Let $Z_{\text{principal}} > 0$ denote the donor's obligatory Zakat principal, $T_{\text{sadaqah}} \ge 0$ denote an optional voluntary *Sadaqah Nafilah* tip routed to an explicit `infra_ops_vault` (distinct from `"charity"` when $T_{\text{sadaqah}} > 0$), and $F_{\text{deducted}}$ denote any fee deducted from $Z_{\text{principal}}$:

   $$
   \text{Mode} = \text{ZakatTamlik}_{100} \implies F_{\text{deducted}} = 0 \quad \land \quad \text{Amount}(\text{recipientBridgeVault}) = Z_{\text{principal}}
   $$

   Any non-zero fee deduction immediately panics in Wasm (`Tamlik Violation`).

2. **Zero-PII Salted Commitments, Dual-Witness Badge Gate & *Qabd* Receipt:** `packages/system/StagedTx` stores only 32-byte salted SHA-256 commitments $C$ alongside ISO-3166-1 alpha-2 bridge codes (`"TR"`, `"AE"`, `"UA"`, `"UZ"`) and non-commercial declarations:

   $$
   \text{Release Permitted} \iff |\mathcal{W}_{\text{verified}}(C)| \ge 2 \land \text{QabdConfirmed}(C) \land \forall w \in \mathcal{W}_{\text{verified}}(C): \; \text{badge}(w) = \text{"humanitarian-verifier"}
   $$

   `Payrails::confirmRemittanceSettlement` enforces both `verifyRemittanceQuorum` and `verifyQabdConfirmed` synchronously before sealing the double-entry `CorridorReceipt`.

#### Shariah Citation
> *“Zakah expenditures are only for the poor (al-Fuqara’) and for the needy (al-Masakin)… and for those in bondage, for those in debt (al-Gharimin), for the cause of Allah, and for the stranded traveler (Ibn al-Sabil)—an obligation ordained by Allah.”*  
> — **Qur'an 9:60 (Surat al-Tawbah); AAOIFI Shariah Standard No. 35 (Zakah), Clauses 2/1 & 9/1**

---

### 4.10 Invariant 10: Full-Reserve *Wadi‘ah Yad Amanah*, Zero *Khalt*, Continuous Solvency & *Taṭhīr* (`custody`)

#### The Classical Fiqh Problem
When an institution *does* hold custody of deposits (*Wadi‘ah Yad Amanah*), commingling (*khalt*) trust balances with operating P&L, lending out deposits via fractional-reserve rehypothecation, locking depositors inside an insolvent custodian, or capturing legacy banking float interest transforms the trustee (*Amin*) into a liable transgressor (*Damin*).

#### The Mathematical Solution in Muabase
Inside `packages/user/Custody` and `rust/muabase_core/src/custody.rs`:
1. **7 Segregated Compartments (Zero *Khalt*):** `WADIAH_DEPOSIT`, `ZAKAT_TRUST`, `WAQF_CORPUS`, `TAKAFUL_POOL`, `ESCROW_ADL`, `OPERATOR_OPS`, and `CHARITY_SINK`. Cross-transfers from segregated trust compartments to `OPERATOR_OPS` panic with `Commingling Violation`.
2. **Continuous Proof of Solvency (`solvency_proof`):** Accredited `"cpa-auditor"` badge holders (never the custodian itself) attest `verified_reserve` via `attestReserve`. The live state machine enforces:

   $$
   \text{SolvencyStatus} = \begin{cases}
   \text{SOLVENT}, & \text{if } L = 0 \text{ or } (R \ge L \land \text{Age} \le A_{\max}) \\
   \text{FROZEN SHORTFALL}, & \text{if } R < L \\
   \text{FROZEN STALE}, & \text{if } \text{Age} > A_{\max}
   \end{cases}
   $$

   Whenever status is `FROZEN_SHORTFALL` or `FROZEN_STALE`, new deposits and `OPERATOR_OPS` fee draws are **blocked**, while `WADIAH_DEPOSIT` depositor withdrawals and `UNILATERAL_USER_EXIT` remain **unconditionally open**.
3. **2-of-3 *Shura* Co-Custody & *Mīrāth* Recovery (`shura_cocustody`, `mirath_recovery`):** Under `SHURA_CO_CUSTODY`, `LOST_KEY` and `MIRATH_ESTATE` (bound to a pre-registered `mirath_directive_hash`) require Custodian + Guardian Circle quorum after `timelock_sec`, whereas `UNILATERAL_USER_EXIT` requires User + Guardian Circle—allowing depositors to exit without custodian consent.
4. **Automated *Taṭhīr* Float Purification (`tathir_purification`):** `purifyFloatInterest` routes 100% of unavoidable legacy banking float interest into `CHARITY_SINK` owned exclusively by `"charity"`.

#### Shariah Citation
> *“He who transgresses against the trust or mixes it without permission becomes a liable guarantor (Damin); and unlawful or non-compliant accruals must be purified in totality to public charity (Tathir).”*  
> — **Majallah, Arts. 768–790; AAOIFI Shariah Standard No. 21 & Governance Standards**

---

### 4.11 Invariant 11: Preserved Moral Agency (*Niyyah*, *Ikhtiyār*, *Taklīf*) & Pre-Flight Intent (`intent_preview`)

#### The Classical Fiqh Problem
Actions carry legal and moral weight only when grounded in conscious intention (*Niyyah*) and uncoerced choice (*Ikhtiyār*). Software dark patterns—pre-checked acceptances, buried fee schedules, and misleading UI copy—corrupt *niyyah* and manufacture *Gharar*.

#### The Mathematical Solution in Muabase
1. Every consequential state transition in `custody`, `lease`, `payrails`, `waqf`, `escrow`, `auth-delg`, `staged-tx`, and `groups` requires a non-zero 32-byte `intent_hash` computed over the canonical `muabase.intent.v1` preimage (`IntentPreview`), explicitly separating `system_guarantees` from `user_choices`, exact integer `flows`, `custody_mode`, and `reversibility`.
2. Proposals (`staged-tx::proposeExplicit`, `waqf::proposeDisbursement`) separate proposal from consent via explicit booleans rather than silent implicit acceptance.

#### Shariah Citation
> *“Actions are judged only by intentions (Innama al-A‘mal bi al-Niyyat), and every person shall have what they intended.”*  
> — **Sahih al-Bukhari, Hadith 1; Majallah, Art. 2**

---

## 5. Developer Integration & Dual-Locale SDK Usage

Applications resolve canonical terminology in `"institutional"` or `"muamalat"` mode from `@muabase/headless-sdk` and [`spec/protocol-manifest.json`](./spec/protocol-manifest.json) without extra on-chain RPC calls:

```typescript
import { createMuabaseClient } from "@muabase/headless-sdk";
import manifest from "./spec/protocol-manifest.json";

const client = createMuabaseClient({
  endpoint: "https://node.muabase.org",
  locale: "muamalat", // Renders classical Fiqh al-Mu'amalat labels across UI helpers
});

const leaseTerm = manifest.terminology.find((t) => t.key === "lease")?.muamalat;
console.log(leaseTerm);
// Output: "Ijarah al-A‘yan wa al-Manafi‘"
```

### Creating a Governed Usufruct Lease with Explicit `intentHash`
```typescript
const lease = await client.lease.createLease({
  lessor: "asset-owner",
  tokenId: 1042,
  durationSec: 3 * 86400, // 3 days
  grossPayment: { value: 1500000 }, // $150.00
  paymentTokenId: 1,
  preConditionEvidenceHash: "0x" + "a".repeat(64), // Cryptographic Bayyinah
  protocolSaasFeeBps: 300,  // Governed <= 500 bps SaaS cap
  riskPoolFeeBps: 400,
  charitySinkAccount: "charity", // Zero-Riba Charity Sink
  settleImmediately: false,
  intentHash: "0x" + "9".repeat(64), // SHA-256 of muabase.intent.v1 IntentPreview
});
```

---

## 6. Software-as-Free-Speech & Continuous Prudential Proof

> [!NOTE]
> **Not Legal Advice or a Fatwa:** The items below describe architectural design properties intended to separate open-source software publication from custodial intermediation and to enforce continuous verifiable prudential safeguards where custody is explicitly elected. Formal regulatory classification and Shariah permissibility depend on jurisdiction, deployment configuration, and operator conduct, and must be evaluated by independent legal counsel and an organization's Shariah Supervisory Board (SSB).

See [`doc/REGULATORY_THESIS.md`](./doc/REGULATORY_THESIS.md) for the complete analysis explaining why legacy point-in-time paper licensing regimes (such as NYDFS BitLicense `23 NYCRR § 200`) fail both institutions and depositors, and how Muabase replaces compliance theater with deterministic protections:
1. **Software-as-Free-Speech:** Protocol authors hold 0 private keys, extract 0 rent, and publish deterministic tools with no native speculative utility token.
2. **Explicit Custody Posture (`SELF_CUSTODY` / `SHURA_CO_CUSTODY` / `WADIAH_TRUST`):** Non-custodial deployments operate with 0 operator keys via `payrails` (`EXTERNAL_ATTESTED`); custodial deployments bind themselves to 7-compartment segregation, live CPA Proof of Solvency, shortfall/stale circuit breakers keeping user exits open, and 100% *Taṭhīr* float purification (`custody`).
3. **Non-Commercial P2P Remittance Attestations (e.g., OFAC GL 6 Alignment):** `PersonalRemittanceAttestation` embeds a mandatory 32-byte Ricardian declaration digest (`non_commercial_personal_declaration_hash`) plus verified *Qabd* receipt (`confirmQabdReceipt`) routed via licensed bridge desks (`"TR"`, `"AE"`, `"UA"`, `"UZ"`).
4. **Badge-Only Circle Governance & AAOIFI Auditability:** Accredited specializations (`domain_badge`) replace numeric human scoring, while double-entry receipts and `veritrie.state_proof.v1` proofs provide continuous auditability for SSBs and CPA auditors.

---

## 7. Shariah Compliance Verification Checklist for Auditors

When conducting an institutional Shariah audit of a Muabase deployment, verify the following configuration parameters:

| Verification Item | Required Parameter / Invariant | Validation Method |
| :--- | :--- | :--- |
| **Charity Sink & *Taṭhīr* Route** | `charity_sink_account == "charity"` (`!= lessor`) | Verify `Lease` routes punitive late fees and `Custody::purifyFloatInterest` routes 100% of float interest to `"charity"`. |
| **Tangible Backing Floor** | `tangible_ratio_bps >= 5100` + `"rwa-appraiser"` | Query `Tokens` `AssetPoolConfigTable` for backing ratio and valid `appraiser_attestation_hash`. |
| **Witness Verification Gate** | `witness_quorum >= 2`, `domain_badge` active | Verify `StagedTx` enforces independent Circle-badged witnesses outside `conflict_set`. |
| **Pre-emption Window** | `priority_window_sec >= 86400` | Ensure co-owners receive minimum 24-hour exclusive purchase window. |
| **Custody Segregation & Solvency** | Zero *Khalt*; `verified_reserve >= total_liabilities` | Inspect `Custody::prudential_snapshot` across all 7 compartments and verify `FROZEN_SHORTFALL`/`FROZEN_STALE` keeps user withdrawals open. |
| **Explicit *Niyyah* (`intent_hash`)** | Non-zero `muabase.intent.v1` `intent_hash` | Confirm consequential actions reject zero `intent_hash` and surface unmanipulated `IntentPreview`. |
| **Waqf Corpus Lock** | `principal_locked == true` | Confirm outward principal debits in `Waqf`, `AuthDelegate`, and `Custody` (`WAQF_CORPUS`) abort cleanly. |
| **Zakat Tamlik 100% + *Qabd*** | `mode == ZAKAT_TAMLIK_100 && protocol_fee_deducted == 0 && qabd_confirmed` | Verify `Payrails::createZakatRemittanceSplit` panics on non-zero fees and `confirmRemittanceSettlement` requires `StagedTx::verifyQabdConfirmed`. |
| **Zero-PII Asnaf Quorum** | `witness_quorum >= 2 && badge == "humanitarian-verifier"` | Verify `StagedTx::verifyRemittanceQuorum` blocks settlement below 2 qualified witnesses and stores only 32-byte SHA-256 digests. |

For institutional audit review, inspect the service source, deterministic `muabase_test` rollbacks, and `node --test tools/test-*.mjs` invariant checks with your organization's Shariah Supervisory Board and independent legal counsel.
