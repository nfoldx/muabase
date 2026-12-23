# Groups & Concentric Circles (`groups`)

## 1. Architectural Purpose

`packages/user/Groups` (`"groups"`) is Muabase's canonical, composable community and Circle governance primitive.

It cleanly separates **who belongs** from **who deliberates and signs**:
- **`Group` (`group`):** Recursive, scale-free community, trade guild, chapter, or time-bounded cohort (`parent_group_id`, optional `ends_at`, `charter_hash`, `creds` badge gate via `required_domain`, concentric depth bounded by `MAX_CONCENTRIC_DEPTH = 8`).
- **`Circle` (`circle`):** Bounded peer deliberation, review, and stewardship unit (*Halaqat al-Shura* / Roundtable / Panel), **defaulting to 3–7 peers** (`min_size = 3`, `max_size = 7`) and flexibly configurable (`1 <= min_size <= max_size <= 64`) for concentric trust rings, 2-of-3 boards, and 2-witness gates.

```mermaid
graph TD
    Group["Group (Recursive / Concentric, depth < 8)\nTrade Guild -> Chapter -> Cohort"]
    Partition["Inlined gmp_partition (default [3,4,5,6,7])"]
    Circle["Circle (default 3–7 peers, standalone or nested)\ncreds Domain Badge Gate"]
    AuthDyn["auth-dyn Policy Hook (get_policy / has_policy)\n(service, method) -> (service, *) -> (*, *)"]
    Recall["proposeRecall / voteRecall\nEvidence-Gated Bayyinah >= 2"]
    Shura["openDelegateSelection / optInCandidate / voteDelegate\nTerm-Limited Mandate + intent_hash"]

    Group -->|"partitionGroupIntoCircles"| Partition
    Partition --> Circle
    Group --> Circle
    Circle -->|"bindAuthPolicy(intent_hash)"| AuthDyn
    Circle --> Recall
    Circle --> Shura
```

---

## 2. Concentric Governance & Hanafi-Maturidi Alignment

1. **Circle Lifecycle (`CircleTable`):** A `Circle` stays `Active` across deliberation rounds until a milestone/decision completes (`closeCircle(decision_receipt_hash)`).
2. **Concentric Permissions (`auth-dyn`):** A single treasury or guild account can map different concentric Circles to exact `(service, method)` pairs, service wildcards `(service, "*")`, or fallback `("*", "*")` via `bindAuthPolicy(..., intent_hash)`.
3. **No Global People-Ranking:**
   - **Bad-actor accountability:** Evidence-gated binary recall (`proposeRecall` / `voteRecall` requiring non-zero 32-byte `evidence_digest`, `required_approvals >= 2`, and target recusal).
   - **Leadership selection:** Opt-in single-delegate *Shura* consensus (`openDelegateSelection` / `optInCandidate` / `voteDelegate(..., intent_hash)`) with a 32-byte `mandate_hash`, `creds` badge verification when `required_domain` is set, and bounded `term_end_sec`, emitting no persistent human rank score or loser ordering.

---

## 3. Dual-Locale Presentation Keys

| Canonical Key | Institutional Label | Muamalat Label | Service |
| :--- | :--- | :--- | :--- |
| `group` | **Group / Trade Guild & Cooperative** | *Jama‘ah / Niqabah (Sharikah)* | `"groups"` |
| `circle` | **Decision Circle / Roundtable & Review Panel** | *Halaqat al-Shura / Majlis* | `"groups"` |
