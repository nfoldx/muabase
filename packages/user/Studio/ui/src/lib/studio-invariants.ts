import {
    assertDistinctCandidateDigests,
    assertNamespace,
    assertNonEmptyEvidenceDigests,
    assertPositiveInteger,
    assertTangibleRatioBps,
    assertValidSha256Commitment,
    assertWitnessQuorum,
    assertZakatTamlikSplitInvariant,
    MUABASE_SERVICES,
} from "@muabase/headless-sdk";

export interface StudioInvariantViolation {
    summary: string;
    message: string;
}

/**
 * Validates Studio action payloads against canonical @muabase/headless-sdk guards
 * before live or sandbox dispatch.
 */
export function validateStudioActionInvariants(
    service: string,
    action: string,
    payload: Record<string, any>,
): StudioInvariantViolation | null {
    try {
        if (service === MUABASE_SERVICES.TOKENS && action === "configureAssetPool") {
            const cfg = payload.config ?? payload;
            const ratio = Number(cfg.tangibleRatioBps ?? 10000);
            assertTangibleRatioBps(ratio);
        }

        if (
            service === MUABASE_SERVICES.STAGED_TX &&
            (action === "proposeEvidenceAttestation" ||
                action === "proposeRemittanceAttestation")
        ) {
            const field =
                action === "proposeEvidenceAttestation"
                    ? "subjectDigest"
                    : "recipientCommitmentHash";
            if (action === "proposeEvidenceAttestation") {
                assertNamespace(String(payload.namespace ?? ""));
            }
            assertValidSha256Commitment(
                String(
                    payload.subjectDigest ??
                        payload.subject_digest ??
                        payload.recipientCommitmentHash ??
                        "",
                ),
                field,
            );
            assertWitnessQuorum(Number(payload.witnessQuorum ?? payload.witness_quorum ?? 2));
        }

        if (service === MUABASE_SERVICES.CLAIMS && action === "submitTriageCase") {
            assertNamespace(String(payload.namespace ?? ""));
            assertNonEmptyEvidenceDigests(
                payload.evidenceDigests ?? payload.evidence_digests ?? [],
            );
            const cap = payload.capAmount ?? payload.cap_amount;
            const capVal = typeof cap === "object" ? Number(cap?.value) : Number(cap);
            assertPositiveInteger(capVal, "capAmount.value");
            assertWitnessQuorum(
                Number(payload.requiredApprovals ?? payload.required_approvals ?? 2),
            );
        }

        if (service === MUABASE_SERVICES.EVALS && action === "createRankingRound") {
            assertNamespace(String(payload.namespace ?? ""));
            assertDistinctCandidateDigests(
                payload.candidateDigests ?? payload.candidate_digests ?? [],
            );
        }

        if (service === MUABASE_SERVICES.EVALS && action === "recordPairwiseVote") {
            const win = assertValidSha256Commitment(
                String(payload.winnerDigest ?? payload.winner_digest ?? ""),
                "winnerDigest",
            );
            const lose = assertValidSha256Commitment(
                String(payload.loserDigest ?? payload.loser_digest ?? ""),
                "loserDigest",
            );
            if (win === lose) {
                throw new Error("winnerDigest and loserDigest must be distinct");
            }
        }

        if (
            service === MUABASE_SERVICES.PAYRAILS &&
            action === "createZakatRemittanceSplit"
        ) {
            assertZakatTamlikSplitInvariant({
                attestationId: Number(payload.attestationId ?? 1),
                mode: payload.mode ?? "ZAKAT_TAMLIK_100",
                railType: payload.railType ?? "evm_safe",
                corridorJurisdiction: payload.corridorJurisdiction ?? "TR",
                recipientBridgeVault: payload.recipientBridgeVault ?? "",
                infraOpsVault: payload.infraOpsVault ?? payload.infra_ops_vault,
                zakatPrincipalAmount: Math.max(
                    1,
                    Math.trunc(Number(payload.zakatPrincipalAmount ?? 100000)),
                ),
                sadaqahTipAmount: Math.max(
                    0,
                    Math.trunc(Number(payload.sadaqahTipAmount ?? 0)),
                ),
                protocolFeeDeduction: Number(payload.protocolFeeDeduction ?? 0),
                recipientCommitmentHash: payload.recipientCommitmentHash ?? "",
                settlementTrack: payload.settlementTrack ?? payload.settlement_track,
                intentHash: String(payload.intentHash ?? payload.intent_hash ?? ""),
            });
        }

        const legacyKeys = [
            "minTrustScore",
            "min_trust_score",
            "minPrecisionScore",
            "min_precision_score",
            "trustScoreBps",
            "precisionScoreBps",
        ];
        const cfgObj =
            payload.config && typeof payload.config === "object"
                ? payload.config
                : payload;
        for (const k of legacyKeys) {
            if (payload[k] !== undefined || cfgObj[k] !== undefined) {
                throw new Error(
                    `Numeric score field '${k}' is prohibited; use accredited domain badges (requiredDomain / requiredDomainBadge)`,
                );
            }
        }

        if (service === MUABASE_SERVICES.LEASE && action === "settleCancellation") {
            throw new Error(
                "lease.settleCancellation is retired; use lease.processLateReturn",
            );
        }

        if (service === MUABASE_SERVICES.LEASE && action === "createLease") {
            const saasBps = payload.protocolSaasFeeBps ?? payload.saasFeeBps;
            if (saasBps !== undefined && (Number(saasBps) < 0 || Number(saasBps) > MAX_GOVERNED_SAAS_FEE_BPS)) {
                throw new Error(
                    `Commercial Fee Ceiling Violation: protocolSaasFeeBps (${saasBps}) exceeds ${MAX_GOVERNED_SAAS_FEE_BPS} bps`,
                );
            }
            if (!isNonZeroHex64(String(payload.intentHash ?? ""))) {
                throw new Error("lease.createLease requires a non-zero intentHash");
            }
        }

        if (service === MUABASE_SERVICES.PAYRAILS && action === "generateSplitIntent") {
            const saasBps = Number(payload.saasFeeBps ?? 300);
            if (!Number.isInteger(saasBps) || saasBps < 0 || saasBps > MAX_GOVERNED_SAAS_FEE_BPS) {
                throw new Error(
                    `Commercial Fee Ceiling Violation: saasFeeBps (${saasBps}) exceeds ${MAX_GOVERNED_SAAS_FEE_BPS} bps`,
                );
            }
            if (!isNonZeroHex64(String(payload.intentHash ?? ""))) {
                throw new Error("payrails.generateSplitIntent requires a non-zero intentHash");
            }
        }

        if (service === MUABASE_SERVICES.WAQF && action === "createEndowment") {
            if (!isNonZeroHex64(String(payload.shurutHash ?? ""))) {
                throw new Error("shurutHash must be a non-zero 32-byte SHA-256 digest");
            }
            if (!isNonZeroHex64(String(payload.scholarAttestationHash ?? ""))) {
                throw new Error("scholarAttestationHash must be a non-zero 32-byte SHA-256 digest");
            }
            if (!isNonZeroHex64(String(payload.intentHash ?? ""))) {
                throw new Error("waqf.createEndowment requires a non-zero intentHash");
            }
        }

        if (service === MUABASE_SERVICES.ESCROW && action === "createContract") {
            const arbs = Array.isArray(payload.arbitrators) ? payload.arbitrators : [];
            if (arbs.length < 3 || arbs.length % 2 === 0 || new Set(arbs).size !== arbs.length) {
                throw new Error(
                    "Tahkim Panel Invariant: arbitrators must be an odd-sized panel of >= 3 distinct accounts",
                );
            }
            if (!isNonZeroHex64(String(payload.intentHash ?? ""))) {
                throw new Error("escrow.createContract requires a non-zero intentHash");
            }
        }

        if (
            service === MUABASE_SERVICES.AUTH_DELG &&
            (action === "setEndowmentPolicy" || action === "proposeTargetMigration")
        ) {
            if (!isNonZeroHex64(String(payload.intentHash ?? ""))) {
                throw new Error(`auth-delg.${action} requires a non-zero intentHash`);
            }
        }

        if (service === MUABASE_SERVICES.GROUPS && (action === "bindAuthPolicy" || action === "voteDelegate")) {
            if (!isNonZeroHex64(String(payload.intentHash ?? ""))) {
                throw new Error(`groups.${action} requires a non-zero intentHash`);
            }
        }

        if (service === "custody") {
            if (action === "deposit") {
                assertPositiveInteger(Number(payload.amount), "amount");
                if (!VALID_COMPARTMENT_KINDS.includes(String(payload.compartment ?? "") as IntentCompartmentKind)) {
                    throw new Error(`Invalid compartment '${payload.compartment}'`);
                }
                if (!isNonZeroHex64(String(payload.intentHash ?? ""))) {
                    throw new Error("custody.deposit requires a non-zero intentHash");
                }
            } else if (action === "withdraw") {
                assertPositiveInteger(Number(payload.amount), "amount");
                const comp = String(payload.compartment ?? "");
                if (["WAQF_CORPUS", "ESCROW_ADL", "CHARITY_SINK"].includes(comp)) {
                    throw new Error(`Compartment Lock Violation: direct withdrawals prohibited for ${comp}`);
                }
                if (!isNonZeroHex64(String(payload.intentHash ?? ""))) {
                    throw new Error("custody.withdraw requires a non-zero intentHash");
                }
            } else if (action === "transferCompartment") {
                const from = String(payload.fromCompartment ?? "");
                const to = String(payload.toCompartment ?? "");
                if (from === "WAQF_CORPUS") {
                    throw new Error("Waqf Corpus Lock Violation: WAQF_CORPUS cannot transfer outward");
                }
                if (from === "ZAKAT_TRUST" && from !== to) {
                    throw new Error("Tamlik Segregation Violation: ZAKAT_TRUST cannot cross-transfer");
                }
                if (SEGREGATED_COMPARTMENTS.has(from) && to === "OPERATOR_OPS") {
                    throw new Error(`Commingling Violation: ${from} cannot transfer to OPERATOR_OPS`);
                }
                if (!isNonZeroHex64(String(payload.intentHash ?? ""))) {
                    throw new Error("custody.transferCompartment requires a non-zero intentHash");
                }
            } else if (action === "attestReserve") {
                assertValidSha256Commitment(String(payload.proofHash ?? ""), "proofHash");
                if (!Number.isSafeInteger(Number(payload.verifiedReserve)) || Number(payload.verifiedReserve) < 0) {
                    throw new Error("verifiedReserve must be a non-negative integer");
                }
            } else if (action === "purifyFloatInterest") {
                assertPositiveInteger(Number(payload.amount), "amount");
                assertValidSha256Commitment(String(payload.statementHash ?? ""), "statementHash");
                if (payload.charitySinkAccount && String(payload.charitySinkAccount) !== "charity") {
                    throw new Error("Tathir Violation: 100% of purified float interest must route to 'charity'");
                }
            } else if (action === "setCustodyPolicy") {
                if (!VALID_CUSTODY_MODES.includes(String(payload.mode ?? "") as IntentCustodyMode)) {
                    throw new Error(`Invalid CustodyMode '${payload.mode}'`);
                }
                if (!isNonZeroHex64(String(payload.intentHash ?? ""))) {
                    throw new Error("custody.setCustodyPolicy requires a non-zero intentHash");
                }
            }
        }

        return null;
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
            summary: `REVERTED: ${message}`,
            message,
        };
    }
}

export const INTENT_SPEC_VERSION = "muabase.intent.v1";
export const MAX_GOVERNED_SAAS_FEE_BPS = 500;

export type IntentCustodyMode =
    | "SELF_CUSTODY"
    | "SHURA_CO_CUSTODY"
    | "WADIAH_TRUST";

export type IntentReversibilityKind =
    | "REVERSIBLE"
    | "TIMELOCKED_MIGRATION"
    | "IRREVERSIBLE_CORPUS_LOCK"
    | "DISPUTE_FREEZABLE";

export type IntentCompartmentKind =
    | "WADIAH_DEPOSIT"
    | "ZAKAT_TRUST"
    | "WAQF_CORPUS"
    | "TAKAFUL_POOL"
    | "ESCROW_ADL"
    | "OPERATOR_OPS"
    | "CHARITY_SINK";

export const VALID_CUSTODY_MODES: IntentCustodyMode[] = [
    "SELF_CUSTODY",
    "SHURA_CO_CUSTODY",
    "WADIAH_TRUST",
];

export const VALID_REVERSIBILITY_KINDS: IntentReversibilityKind[] = [
    "REVERSIBLE",
    "TIMELOCKED_MIGRATION",
    "IRREVERSIBLE_CORPUS_LOCK",
    "DISPUTE_FREEZABLE",
];

export const VALID_COMPARTMENT_KINDS: IntentCompartmentKind[] = [
    "WADIAH_DEPOSIT",
    "ZAKAT_TRUST",
    "WAQF_CORPUS",
    "TAKAFUL_POOL",
    "ESCROW_ADL",
    "OPERATOR_OPS",
    "CHARITY_SINK",
];

const SEGREGATED_COMPARTMENTS = new Set<string>([
    "WADIAH_DEPOSIT",
    "ZAKAT_TRUST",
    "WAQF_CORPUS",
    "TAKAFUL_POOL",
    "ESCROW_ADL",
]);

export interface IntentFlowLine {
    from: string;
    to: string;
    amount: number;
    compartment: string;
}

export interface StudioIntentPreview {
    version: typeof INTENT_SPEC_VERSION;
    service: string;
    action: string;
    custodyMode: IntentCustodyMode;
    reversibility: IntentReversibilityKind;
    params: Record<string, string>;
    flows: IntentFlowLine[];
    systemGuarantees: string[];
    userChoices: string[];
    canonicalPayload: string;
    intentHash: string;
    intentHashHex: string;
}

export type SolvencyStatus = "SOLVENT" | "FROZEN_SHORTFALL" | "FROZEN_STALE";

export interface StudioSolvencyEvaluation {
    status: SolvencyStatus;
    totalLiabilities: number;
    verifiedReserve: number;
    shortfall: number;
    stale: boolean;
    inflowsAllowed: boolean;
    operatorFeesAllowed: boolean;
    depositorWithdrawalsAllowed: boolean;
    unilateralExitAllowed: boolean;
    reason: string;
}

function isNonZeroHex64(val: string): boolean {
    if (typeof val !== "string" || !/^(?:0x)?[0-9a-fA-F]{64}$/.test(val)) {
        return false;
    }
    return val.replace(/^0x/i, "") !== "0".repeat(64);
}

function compareUtf8Bytes(a: string, b: string): number {
    const enc = new TextEncoder();
    const ba = enc.encode(a);
    const bb = enc.encode(b);
    const len = Math.min(ba.length, bb.length);
    for (let i = 0; i < len; i++) {
        if (ba[i] !== bb[i]) return ba[i] - bb[i];
    }
    return ba.length - bb.length;
}

function validateSegment(val: unknown, field: string, forbidDelims = false): string {
    const trimmed = String(val ?? "").trim();
    if (!trimmed) throw new Error(`${field} cannot be empty`);
    if (trimmed.includes("\n") || trimmed.includes("\r")) {
        throw new Error(`${field} cannot contain newline characters`);
    }
    if (forbidDelims && (trimmed.includes("=") || trimmed.includes("&"))) {
        throw new Error(`${field} cannot contain '=' or '&'`);
    }
    return trimmed;
}

export function buildCanonicalIntentPayload(input: {
    service: string;
    action: string;
    custodyMode: IntentCustodyMode;
    reversibility: IntentReversibilityKind;
    params?: Record<string, string | number | boolean | undefined | null>;
    flows?: IntentFlowLine[];
}): string {
    const service = validateSegment(input.service, "service", true);
    const action = validateSegment(input.action, "action", true);
    if (!VALID_CUSTODY_MODES.includes(input.custodyMode)) {
        throw new Error(`Invalid custodyMode '${input.custodyMode}'`);
    }
    if (!VALID_REVERSIBILITY_KINDS.includes(input.reversibility)) {
        throw new Error(`Invalid reversibility '${input.reversibility}'`);
    }

    const cleanParams: Array<[string, string]> = [];
    for (const [rawKey, rawVal] of Object.entries(input.params ?? {})) {
        if (rawVal === undefined || rawVal === null) continue;
        const ck = validateSegment(rawKey, "param key", true);
        const sv = String(rawVal);
        if (sv.includes("\n") || sv.includes("\r")) {
            throw new Error(`param value for '${ck}' cannot contain newline characters`);
        }
        cleanParams.push([ck, sv.trim()]);
    }
    cleanParams.sort((a, b) => compareUtf8Bytes(a[0], b[0]));
    const paramsStr = cleanParams.map(([k, v]) => `${k}=${v}`).join("&");

    const flows = Array.isArray(input.flows) ? input.flows : [];
    const flowStr = flows
        .map((f) => {
            const from = validateSegment(f.from, "flow.from", false);
            const to = validateSegment(f.to, "flow.to", false);
            const comp = validateSegment(f.compartment, "flow.compartment", false);
            if (from.includes("->") || to.includes(":") || comp.includes(";")) {
                throw new Error("flow segments cannot contain delimiter sequences");
            }
            const amount = Number(f.amount);
            if (!Number.isSafeInteger(amount) || amount < 0) {
                throw new Error(`flow.amount must be a non-negative integer, got ${f.amount}`);
            }
            return `${from}->${to}:${amount}:${comp}`;
        })
        .join(";");

    return `${INTENT_SPEC_VERSION}\nservice=${service}\naction=${action}\ncustody_mode=${input.custodyMode}\nreversibility=${input.reversibility}\nparams=${paramsStr}\nflows=${flowStr}\n`;
}

export async function computeStudioIntentHash(input: {
    service: string;
    action: string;
    custodyMode: IntentCustodyMode;
    reversibility: IntentReversibilityKind;
    params?: Record<string, string | number | boolean | undefined | null>;
    flows?: IntentFlowLine[];
}): Promise<{ canonicalPayload: string; hex: string; prefixed: string }> {
    const canonicalPayload = buildCanonicalIntentPayload(input);
    const bytes = new TextEncoder().encode(canonicalPayload);
    const digestBuf = await crypto.subtle.digest("SHA-256", bytes);
    const hex = Array.from(new Uint8Array(digestBuf))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    return {
        canonicalPayload,
        hex,
        prefixed: `0x${hex}`,
    };
}

export async function buildStudioIntentPreview(input: {
    service: string;
    action: string;
    custodyMode: IntentCustodyMode;
    reversibility: IntentReversibilityKind;
    params?: Record<string, string | number | boolean | undefined | null>;
    flows?: IntentFlowLine[];
    systemGuarantees?: string[];
    userChoices?: string[];
}): Promise<StudioIntentPreview> {
    const sortedParams: Record<string, string> = {};
    const entries = Object.entries(input.params ?? {})
        .filter(([, v]) => v !== undefined && v !== null)
        .map(([k, v]) => [k.trim(), String(v).trim()] as [string, string])
        .sort((a, b) => compareUtf8Bytes(a[0], b[0]));
    for (const [k, v] of entries) {
        sortedParams[k] = v;
    }

    const flows = (input.flows ?? []).map((f) => ({
        from: f.from.trim(),
        to: f.to.trim(),
        amount: Math.trunc(Number(f.amount)),
        compartment: f.compartment.trim(),
    }));

    const { canonicalPayload, hex, prefixed } = await computeStudioIntentHash({
        ...input,
        params: sortedParams,
        flows,
    });

    const systemGuarantees =
        input.systemGuarantees && input.systemGuarantees.length > 0
            ? input.systemGuarantees
            : [
                  "Zero protocol-author keys exist in software or on-chain contract state.",
                  "Exact integer math enforced (0 floating-point rounding drift).",
                  "Segregated compartments prohibit commingling (khalt) into OPERATOR_OPS.",
                  ...(input.service === "payrails" &&
                  input.action === "createZakatRemittanceSplit"
                      ? [
                            "100% Zakat Tamlik principal preserved (protocolFeeDeduction === 0).",
                            "Any optional Sadaqah tip routes strictly to an explicit non-charity infraOpsVault.",
                        ]
                      : []),
                  ...(input.service === "waqf"
                      ? [
                            "Waqf corpus principal stays permanently locked (yield-only disbursement).",
                        ]
                      : []),
                  ...(input.service === "custody"
                      ? [
                            "Continuous solvency gating freezes inflows/operator fees on shortfall or stale proofs while keeping depositor exits open.",
                            "Tathir float interest routes 100% directly to 'charity' in CHARITY_SINK.",
                        ]
                      : []),
                  ...(input.service === "lease" ||
                  (input.service === "payrails" &&
                      input.action === "generateSplitIntent")
                      ? [
                            "Governed SaaS operator fee ceiling enforced at <= 500 bps (5.00%).",
                        ]
                      : []),
                  ...(input.service === "escrow"
                      ? [
                            "Odd-numbered Tahkim arbitrator panel (>= 3) & isolated ESCROW_ADL balance lock enforced.",
                        ]
                      : []),
              ];

    const flowSummary =
        flows.length > 0
            ? flows
                  .map(
                      (f) =>
                          `${f.from} -> ${f.to} : ${f.amount.toLocaleString()} [${f.compartment}]`,
                  )
                  .join("; ")
            : "No immediate balance transfer legs declared";

    const userChoices =
        input.userChoices && input.userChoices.length > 0
            ? input.userChoices
            : [
                  `Custody mode chosen: ${input.custodyMode}`,
                  `Reversibility profile: ${input.reversibility}`,
                  `Asset flow leg(s): ${flowSummary}`,
              ];

    return {
        version: INTENT_SPEC_VERSION,
        service: input.service.trim(),
        action: input.action.trim(),
        custodyMode: input.custodyMode,
        reversibility: input.reversibility,
        params: sortedParams,
        flows,
        systemGuarantees,
        userChoices,
        canonicalPayload,
        intentHash: prefixed,
        intentHashHex: hex,
    };
}

export function evaluateStudioSolvency(args: {
    totalLiabilities: number;
    verifiedReserve?: number | null;
    attestedAtSec?: number | null;
    maxAgeSec: number;
    nowSec: number;
    hasAttestation?: boolean;
}): StudioSolvencyEvaluation {
    const liabilities = Math.max(0, Math.trunc(Number(args.totalLiabilities ?? 0)));
    const maxAge = Math.max(1, Math.trunc(Number(args.maxAgeSec || 86400)));
    const now = Math.max(0, Math.trunc(Number(args.nowSec ?? 0)));
    const hasAtt =
        args.hasAttestation !== undefined
            ? args.hasAttestation
            : args.verifiedReserve !== undefined &&
              args.verifiedReserve !== null &&
              args.attestedAtSec !== undefined &&
              args.attestedAtSec !== null;

    if (liabilities === 0) {
        return {
            status: "SOLVENT",
            totalLiabilities: 0,
            verifiedReserve: Math.max(0, Math.trunc(Number(args.verifiedReserve ?? 0))),
            shortfall: 0,
            stale: false,
            inflowsAllowed: true,
            operatorFeesAllowed: true,
            depositorWithdrawalsAllowed: true,
            unilateralExitAllowed: true,
            reason: "Zero liabilities recorded; compartment is solvent.",
        };
    }

    if (!hasAtt) {
        return {
            status: "FROZEN_STALE",
            totalLiabilities: liabilities,
            verifiedReserve: 0,
            shortfall: liabilities,
            stale: true,
            inflowsAllowed: false,
            operatorFeesAllowed: false,
            depositorWithdrawalsAllowed: true,
            unilateralExitAllowed: true,
            reason: "No CPA reserve attestation recorded; inflows & operator fees are frozen while depositor exits stay open.",
        };
    }

    const reserve = Math.max(0, Math.trunc(Number(args.verifiedReserve ?? 0)));
    const attestedAt = Math.max(0, Math.trunc(Number(args.attestedAtSec ?? 0)));

    if (reserve < liabilities) {
        const shortfall = liabilities - reserve;
        return {
            status: "FROZEN_SHORTFALL",
            totalLiabilities: liabilities,
            verifiedReserve: reserve,
            shortfall,
            stale: now > attestedAt + maxAge,
            inflowsAllowed: false,
            operatorFeesAllowed: false,
            depositorWithdrawalsAllowed: true,
            unilateralExitAllowed: true,
            reason: `Reserve shortfall (${reserve} < ${liabilities}): new inflows and operator fees blocked; depositor withdrawals & UnilateralUserExit remain open.`,
        };
    }

    if (now > attestedAt + maxAge) {
        return {
            status: "FROZEN_STALE",
            totalLiabilities: liabilities,
            verifiedReserve: reserve,
            shortfall: 0,
            stale: true,
            inflowsAllowed: false,
            operatorFeesAllowed: false,
            depositorWithdrawalsAllowed: true,
            unilateralExitAllowed: true,
            reason: `Reserve attestation expired (${now - attestedAt}s > ${maxAge}s): new inflows and operator fees blocked until CPA refreshes proof; depositor exits remain open.`,
        };
    }

    return {
        status: "SOLVENT",
        totalLiabilities: liabilities,
        verifiedReserve: reserve,
        shortfall: 0,
        stale: false,
        inflowsAllowed: true,
        operatorFeesAllowed: true,
        depositorWithdrawalsAllowed: true,
        unilateralExitAllowed: true,
        reason: "Verified reserve >= total liabilities within freshness window.",
    };
}

export function computeGovernedCommercialSplitCents(
    grossAmountCents: number,
    saasFeeBps = 300,
    riskPoolFeeBps = 400,
    custodianFeeBps = 0,
) {
    const gross = Math.trunc(Number(grossAmountCents));
    if (!Number.isSafeInteger(gross) || gross <= 0) {
        throw new Error("grossAmountCents must be a positive integer");
    }
    if (saasFeeBps < 0 || saasFeeBps > MAX_GOVERNED_SAAS_FEE_BPS) {
        throw new Error(
            `Commercial Fee Ceiling Violation: saasFeeBps (${saasFeeBps}) exceeds ${MAX_GOVERNED_SAAS_FEE_BPS} bps`,
        );
    }
    const riskPoolReserveCents = Math.floor((gross * riskPoolFeeBps) / 10000);
    const platformFeeCents = Math.floor((gross * saasFeeBps) / 10000);
    const custodianFeeCents = Math.floor((gross * custodianFeeBps) / 10000);
    const ownerAmountCents =
        gross - riskPoolReserveCents - platformFeeCents - custodianFeeCents;
    return {
        grossAmountCents: gross,
        ownerAmountCents,
        riskPoolReserveCents,
        platformFeeCents,
        custodianFeeCents,
        sumCheck:
            ownerAmountCents +
                riskPoolReserveCents +
                platformFeeCents +
                custodianFeeCents ===
            gross,
    };
}

export function isConsequentialStudioAction(service: string, action: string): boolean {
    const key = `${service}.${action}`;
    return new Set([
        "payrails.createZakatRemittanceSplit",
        "payrails.generateSplitIntent",
        "payrails.createBountyPayoutSplit",
        "waqf.createEndowment",
        "waqf.configurePeriodPolicy",
        "escrow.createContract",
        "lease.createLease",
        "auth-delg.setEndowmentPolicy",
        "auth-delg.proposeTargetMigration",
        "groups.bindAuthPolicy",
        "groups.voteDelegate",
        "custody.deposit",
        "custody.withdraw",
        "custody.transferCompartment",
        "custody.attestReserve",
        "custody.purifyFloatInterest",
        "custody.setCustodyPolicy",
    ]).has(key);
}
