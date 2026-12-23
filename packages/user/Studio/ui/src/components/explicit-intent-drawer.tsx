import React, { useEffect, useState } from "react";
import {
    AlertTriangle,
    ArrowRight,
    CheckCircle2,
    Copy,
    Lock,
    ShieldCheck,
    Sparkles,
} from "lucide-react";

import { Badge } from "@shared/shadcn/ui/badge";
import { Button } from "@shared/shadcn/ui/button";
import { Checkbox } from "@shared/shadcn/ui/checkbox";
import {
    Sheet,
    SheetContent,
    SheetDescription,
    SheetFooter,
    SheetHeader,
    SheetTitle,
} from "@shared/shadcn/ui/sheet";
import type { TerminologyLocale } from "@muabase/headless-sdk/types";

import type {
    IntentCustodyMode,
    IntentReversibilityKind,
    StudioIntentPreview,
} from "../lib/studio-invariants";

export interface ExplicitIntentDrawerProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    preview: StudioIntentPreview | null;
    locale: TerminologyLocale;
    confirmLabel?: string;
    isDispatching?: boolean;
    onConfirm: (preview: StudioIntentPreview) => void | Promise<void>;
}

const CUSTODY_LABELS: Record<
    IntentCustodyMode,
    { institutional: string; muamalat: string; summary: string }
> = {
    SELF_CUSTODY: {
        institutional: "Self-Custody (Direct User Keys)",
        muamalat: "Direct Personal Possession (Qabd Shakhsī)",
        summary:
            "Signatory retains direct key control with zero custodian intermediary.",
    },
    SHURA_CO_CUSTODY: {
        institutional: "2-of-3 Co-Custody Governance",
        muamalat: "2-of-3 Shūra Co-Custody & Mīrāth",
        summary:
            "User, guardian circle, and fiduciary custodian enforce timelocked recovery without unilateral seizure.",
    },
    WADIAH_TRUST: {
        institutional: "Segregated Full-Reserve Custody",
        muamalat: "Wadī‘ah Yad Amānah (Full-Reserve Trust)",
        summary:
            "100% reserve-backed segregated compartment; commingling into operator P&L is blocked at runtime.",
    },
};

const REVERSIBILITY_META: Record<
    IntentReversibilityKind,
    {
        institutional: string;
        muamalat: string;
        badgeClass: string;
        note: string;
    }
> = {
    REVERSIBLE: {
        institutional: "REVERSIBLE",
        muamalat: "REVERSIBLE (User Exit Preserved)",
        badgeClass:
            "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
        note: "Subject to open balance exit or cancellation before external settlement finality.",
    },
    TIMELOCKED_MIGRATION: {
        institutional: "TIMELOCKED_MIGRATION",
        muamalat: "TIMELOCKED_MIGRATION (Delayed Shūṭ)",
        badgeClass:
            "border-sky-500/40 bg-sky-500/15 text-sky-300",
        note: "Policy transitions enforce a mandatory public timelock window before taking effect.",
    },
    IRREVERSIBLE_CORPUS_LOCK: {
        institutional: "IRREVERSIBLE_CORPUS_LOCK",
        muamalat: "IRREVERSIBLE_CORPUS_LOCK (Ḥifẓ Aṣl al-Waqf)",
        badgeClass:
            "border-amber-500/40 bg-amber-500/15 text-amber-300",
        note: "Endowed corpus principal is permanently locked; only accrued distributable yield may be disbursed.",
    },
    DISPUTE_FREEZABLE: {
        institutional: "DISPUTE_FREEZABLE",
        muamalat: "DISPUTE_FREEZABLE (Taḥkīm Arbitration)",
        badgeClass:
            "border-violet-500/40 bg-violet-500/15 text-violet-300",
        note: "Locked milestone funds remain isolated in ESCROW_ADL and can be frozen for odd-panel arbitration.",
    },
};

export const ExplicitIntentDrawer: React.FC<ExplicitIntentDrawerProps> = ({
    open,
    onOpenChange,
    preview,
    locale,
    confirmLabel,
    isDispatching = false,
    onConfirm,
}) => {
    // Explicit consent is NEVER pre-checked and ALWAYS resets when preview or drawer state changes.
    const [confirmed, setConfirmed] = useState(false);
    const [copiedHash, setCopiedHash] = useState(false);

    useEffect(() => {
        setConfirmed(false);
        setCopiedHash(false);
    }, [open, preview?.intentHash]);

    const handleCopyHash = async () => {
        if (!preview) return;
        try {
            await navigator.clipboard.writeText(preview.intentHash);
            setCopiedHash(true);
            setTimeout(() => setCopiedHash(false), 1500);
        } catch {
            // Clipboard unavailable in restricted context
        }
    };

    const custodyInfo = preview ? CUSTODY_LABELS[preview.custodyMode] : null;
    const reversibilityInfo = preview
        ? REVERSIBILITY_META[preview.reversibility]
        : null;

    const titleText =
        locale === "muamalat"
            ? "Niyyah & Ikhtiyār Pre-Flight Review"
            : "Pre-Flight Transaction Summary";

    const subtitleText =
        locale === "muamalat"
            ? "Inspect locked protocol guarantees and confirm your chosen consequences before signing."
            : "Review locked system invariants alongside your selected custody mode, reversibility, and asset flows.";

    return (
        <Sheet open={open} onOpenChange={onOpenChange}>
            <SheetContent
                side="right"
                className="border-border bg-zinc-950 flex w-full flex-col gap-0 overflow-y-auto border-l p-0 text-zinc-100 sm:max-w-2xl"
            >
                <SheetHeader className="border-border border-b bg-zinc-900/60 px-6 py-4">
                    <div className="flex flex-wrap items-center gap-2 pr-6">
                        <Badge
                            variant="outline"
                            className="border-emerald-500/40 bg-emerald-500/10 font-mono text-[10px] text-emerald-300"
                        >
                            {preview?.version ?? "muabase.intent.v1"}
                        </Badge>
                        {preview && (
                            <Badge
                                variant="outline"
                                className="border-border bg-zinc-900 font-mono text-[11px] text-zinc-200"
                            >
                                {preview.service}.{preview.action}
                            </Badge>
                        )}
                        <Badge
                            variant="outline"
                            className="border-border bg-zinc-900 text-[10px] text-zinc-400"
                        >
                            locale: {locale}
                        </Badge>
                    </div>
                    <SheetTitle className="mt-1 text-base font-semibold text-zinc-100">
                        {titleText}
                    </SheetTitle>
                    <SheetDescription className="text-xs text-zinc-400">
                        {subtitleText}
                    </SheetDescription>
                </SheetHeader>

                {preview ? (
                    <div className="flex-1 space-y-5 p-6">
                        {/* Side-by-side / Stacked Contrast: System Guarantees vs User Choices */}
                        <div className="grid gap-4 md:grid-cols-2">
                            {/* System Guarantees */}
                            <section className="rounded-lg border border-emerald-500/30 bg-emerald-950/20 p-4">
                                <div className="mb-2.5 flex items-center gap-2">
                                    <Lock className="h-4 w-4 shrink-0 text-emerald-400" />
                                    <h3 className="text-xs font-semibold uppercase tracking-wide text-emerald-300">
                                        What the System Guarantees (Locked Invariants)
                                    </h3>
                                </div>
                                <ul className="space-y-2 text-xs leading-relaxed text-zinc-300">
                                    {preview.systemGuarantees.map((item, idx) => (
                                        <li
                                            key={idx}
                                            className="flex items-start gap-2"
                                        >
                                            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                                            <span>{item}</span>
                                        </li>
                                    ))}
                                </ul>
                            </section>

                            {/* User Choices & Consequences */}
                            <section className="border-border rounded-lg border bg-zinc-900/60 p-4">
                                <div className="mb-2.5 flex items-center gap-2">
                                    <Sparkles className="h-4 w-4 shrink-0 text-sky-400" />
                                    <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-200">
                                        {locale === "muamalat"
                                            ? "What You Are Choosing (Your Ikhtiyār & Consequences)"
                                            : "What You Are Choosing (Posture & Consequences)"}
                                    </h3>
                                </div>

                                <div className="space-y-3 text-xs">
                                    {custodyInfo && (
                                        <div className="rounded border border-zinc-800 bg-zinc-950/70 p-2.5">
                                            <div className="text-[10px] uppercase tracking-wider text-zinc-500">
                                                Custody Posture
                                            </div>
                                            <div className="mt-0.5 font-medium text-zinc-100">
                                                {locale === "muamalat"
                                                    ? custodyInfo.muamalat
                                                    : custodyInfo.institutional}
                                            </div>
                                            <div className="mt-0.5 font-mono text-[10px] text-zinc-400">
                                                {preview.custodyMode}
                                            </div>
                                            <p className="mt-1 text-[11px] text-zinc-400">
                                                {custodyInfo.summary}
                                            </p>
                                        </div>
                                    )}

                                    {reversibilityInfo && (
                                        <div className="rounded border border-zinc-800 bg-zinc-950/70 p-2.5">
                                            <div className="flex items-center justify-between gap-2">
                                                <span className="text-[10px] uppercase tracking-wider text-zinc-500">
                                                    Reversibility
                                                </span>
                                                <Badge
                                                    variant="outline"
                                                    className={`font-mono text-[10px] ${reversibilityInfo.badgeClass}`}
                                                >
                                                    {preview.reversibility}
                                                </Badge>
                                            </div>
                                            <div className="mt-1 font-medium text-zinc-200">
                                                {locale === "muamalat"
                                                    ? reversibilityInfo.muamalat
                                                    : reversibilityInfo.institutional}
                                            </div>
                                            <p className="mt-1 text-[11px] text-zinc-400">
                                                {reversibilityInfo.note}
                                            </p>
                                        </div>
                                    )}

                                    <ul className="space-y-1.5 text-[11px] text-zinc-300">
                                        {preview.userChoices.map((choice, idx) => (
                                            <li
                                                key={idx}
                                                className="flex items-start gap-2"
                                            >
                                                <ArrowRight className="mt-0.5 h-3 w-3 shrink-0 text-sky-400" />
                                                <span>{choice}</span>
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            </section>
                        </div>

                        {/* Exact Asset Flows */}
                        <section className="border-border rounded-lg border bg-zinc-900/40 p-4">
                            <div className="mb-2 flex items-center justify-between">
                                <h4 className="text-xs font-semibold uppercase tracking-wide text-zinc-300">
                                    Exact Integer Asset Flows
                                </h4>
                                <span className="font-mono text-[10px] text-zinc-500">
                                    {preview.flows.length} transfer leg(s)
                                </span>
                            </div>
                            {preview.flows.length > 0 ? (
                                <div className="space-y-1.5">
                                    {preview.flows.map((flow, idx) => (
                                        <div
                                            key={idx}
                                            className="flex flex-wrap items-center justify-between gap-2 rounded border border-zinc-800 bg-zinc-950/70 px-3 py-2 font-mono text-xs"
                                        >
                                            <div className="flex items-center gap-1.5 text-zinc-200">
                                                <span>{flow.from}</span>
                                                <ArrowRight className="h-3 w-3 text-zinc-500" />
                                                <span>{flow.to}</span>
                                            </div>
                                            <div className="flex items-center gap-2">
                                                <span className="font-semibold text-emerald-300">
                                                    {flow.amount.toLocaleString()}
                                                </span>
                                                <Badge
                                                    variant="outline"
                                                    className="border-zinc-700 bg-zinc-900 text-[10px] text-zinc-300"
                                                >
                                                    [{flow.compartment}]
                                                </Badge>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            ) : (
                                <div className="rounded border border-zinc-800 bg-zinc-950/50 px-3 py-2 text-xs text-zinc-400">
                                    No immediate asset transfer flows; this action updates governance or attestation state.
                                </div>
                            )}
                        </section>

                        {/* Deterministic Intent Hash & Canonical Preimage */}
                        <section className="border-border rounded-lg border bg-zinc-900/40 p-4">
                            <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-semibold uppercase tracking-wide text-zinc-300">
                                    Deterministic intentHash (SHA-256)
                                </span>
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={handleCopyHash}
                                    className="h-7 gap-1.5 px-2 text-[11px]"
                                >
                                    {copiedHash ? (
                                        <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                                    ) : (
                                        <Copy className="h-3 w-3" />
                                    )}
                                    {copiedHash ? "Copied" : "Copy"}
                                </Button>
                            </div>
                            <div className="mt-2 break-all rounded border border-zinc-800 bg-zinc-950 p-2.5 font-mono text-xs text-emerald-300">
                                {preview.intentHash}
                            </div>

                            <details className="mt-3">
                                <summary className="cursor-pointer text-[11px] font-medium text-zinc-400 hover:text-zinc-200">
                                    Inspect canonical {preview.version} UTF-8 preimage &amp; sorted parameters
                                </summary>
                                <pre className="mt-2 max-h-40 overflow-auto rounded border border-zinc-800 bg-zinc-950 p-2.5 font-mono text-[11px] text-zinc-300">
                                    {preview.canonicalPayload}
                                </pre>
                            </details>
                        </section>

                        {/* Unchecked-by-default Explicit Confirmation Checkbox */}
                        <label className="border-border flex cursor-pointer items-start gap-3 rounded-lg border bg-zinc-900/70 p-3.5 transition-colors hover:border-zinc-700">
                            <Checkbox
                                checked={confirmed}
                                onCheckedChange={(checked) =>
                                    setConfirmed(checked === true)
                                }
                                className="mt-0.5"
                                id="explicit-intent-confirm-checkbox"
                            />
                            <span className="text-xs leading-relaxed text-zinc-200">
                                I have reviewed the locked invariants and chosen the consequences above
                            </span>
                        </label>
                    </div>
                ) : (
                    <div className="flex flex-1 items-center justify-center p-6 text-xs text-zinc-400">
                        <AlertTriangle className="mr-2 h-4 w-4 text-amber-400" />
                        No intent preview available.
                    </div>
                )}

                <SheetFooter className="border-border border-t bg-zinc-900/60 px-6 py-4 sm:flex-row sm:justify-between">
                    <Button
                        type="button"
                        variant="outline"
                        onClick={() => onOpenChange(false)}
                        disabled={isDispatching}
                    >
                        Cancel
                    </Button>
                    <Button
                        type="button"
                        disabled={!preview || !confirmed || isDispatching}
                        onClick={() => preview && confirmed && onConfirm(preview)}
                        className="bg-emerald-600 text-white hover:bg-emerald-500 disabled:opacity-40"
                    >
                        {isDispatching
                            ? "Dispatching..."
                            : confirmLabel || "Sign & Dispatch Action"}
                    </Button>
                </SheetFooter>
            </SheetContent>
        </Sheet>
    );
};
