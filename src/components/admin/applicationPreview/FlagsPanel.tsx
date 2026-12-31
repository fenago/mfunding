// Flags summary — red first, then caution, then notes. Staff-facing only: this
// panel is never rendered in the merchant view. Each flag carries the funder's
// rule it comes from (shown as theirs) — or is marked as OUR rule when it has no
// funder — and, when there is one, where the merchant would fit instead. An unanswered field never produces a flag here.
import { useState } from "react";
import type { Alternative, Flag, FunderId, UProduct } from "@/lib/universalApp";
import type { AccountRoute } from "@/lib/applicationRoutes";
import { LEVEL_CLS } from "./tokens";
import { BTN, CARD, EYEBROW, H2, LevelChip, MUTED } from "./ui";

export function FlagsPanel({
  flags,
  alternatives,
  fieldLabels,
  funderLabels,
  productLabels,
  onFocusField,
  onSwitch,
  accountRoute = null,
}: {
  flags: Flag[];
  alternatives: Alternative[];
  fieldLabels: Map<string, string>;
  funderLabels: Record<FunderId, string>;
  productLabels: Record<UProduct, string>;
  onFocusField: (key: string) => void;
  onSwitch: (a: Alternative) => void;
  /** Set when the account is personal: where that merchant goes. */
  accountRoute?: AccountRoute | null;
}) {
  const red = flags.filter((f) => f.level === "red").length;
  const amber = flags.filter((f) => f.level === "amber").length;
  const info = flags.length - red - amber;

  return (
    <section className={CARD}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className={EYEBROW}>Flags · staff only</p>
          <h2 className={H2}>{red > 0 ? "Stop — red flag on this file" : amber > 0 ? "Check before sending" : flags.length > 0 ? "No red flags" : "No flags so far"}</h2>
        </div>
        <div className="flex gap-1.5 text-[11px] font-bold">
          <span className="rounded-full bg-red-100 px-2 py-0.5 text-red-800 dark:bg-red-900/40 dark:text-red-200">{red} red</span>
          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">{amber} caution</span>
          <span className="rounded-full bg-sky-100 px-2 py-0.5 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200">{info} note</span>
        </div>
      </div>

      {accountRoute && <AccountRouteCard route={accountRoute} />}

      {flags.length === 0 ? (
        <p className={`mt-2 ${MUTED}`}>Flags appear here the moment an answer is typed. A blank field is never flagged.</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {flags.map((f) => {
            const label = f.fieldKey ? fieldLabels.get(f.fieldKey) : null;
            // funder null = our own rule. It is never shown as a funder's.
            const who = f.funder ? (funderLabels[f.funder] ?? f.funder) : null;
            return (
              <li key={f.id} className={`rounded-lg border px-3 py-2 text-sm ${LEVEL_CLS[f.level]}`}>
                <div className="flex flex-wrap items-center gap-1.5">
                  <LevelChip level={f.level} />
                  <span className="rounded bg-white/70 px-1.5 py-px text-[10px] font-bold uppercase tracking-wide text-gray-800 dark:bg-black/30 dark:text-gray-100">
                    {who ?? (f.fieldKey === "business_state" ? "State rule" : "Our rule")} · {productLabels[f.product] ?? f.product}
                  </span>
                  {f.fieldKey && label && (
                    <button type="button" className="text-[11px] font-semibold underline" onClick={() => onFocusField(f.fieldKey as string)}>
                      {label}
                    </button>
                  )}
                </div>
                <p className="mt-1 font-semibold">{f.message}</p>
                <p className="mt-0.5 text-xs opacity-90">
                  <span className="font-semibold">{who ? `${who}'s rule:` : f.fieldKey === "business_state" ? "Where this comes from:" : "Our rule:"}</span> {f.basis}
                </p>
                {f.path && (
                  <p className="mt-0.5 text-xs">
                    <span className="font-bold">Would fit:</span> {f.path}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {red > 0 && (
        <div className="mt-3 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 dark:border-emerald-700 dark:bg-emerald-900/20">
          <p className="text-xs font-bold uppercase tracking-wide text-emerald-800 dark:text-emerald-200">Where this merchant fits instead</p>
          {alternatives.length === 0 ? (
            <p className="mt-1 text-sm font-semibold text-gray-900 dark:text-gray-100">
              {accountRoute?.open ? "Giggle, as shown above. No other product fits on what has been entered so far." : "Nothing fits on what has been entered so far."}
            </p>
          ) : (
            <ul className="mt-1 space-y-2">
              {alternatives.map((a, i) => (
                <li key={i} className="flex flex-wrap items-start justify-between gap-2">
                  <p className="min-w-0 flex-1 text-sm text-gray-900 dark:text-gray-100">
                    <strong>
                      {funderLabels[a.funder] ?? a.funder} — {productLabels[a.product] ?? a.product}
                    </strong>
                    <span className="block text-xs text-gray-700 dark:text-gray-300">{a.why}</span>
                  </p>
                  <button type="button" className={BTN} onClick={() => onSwitch(a)}>
                    Switch the preview to this
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

/** A personal account is a different route, not the end of the call. */
function AccountRouteCard({ route }: { route: AccountRoute }) {
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(route.link!);
      setCopied("yes");
    } catch {
      setCopied("no");
    }
  };
  return (
    <div className={`mt-3 rounded-lg border-2 px-3 py-2 ${route.open ? "border-emerald-500 bg-emerald-50 dark:border-emerald-600 dark:bg-emerald-900/20" : "border-amber-400 bg-amber-50 dark:border-amber-600 dark:bg-amber-900/20"}`}>
      <p className="text-sm font-bold text-gray-900 dark:text-white">{route.heading}</p>
      <p className="mt-1 text-sm text-gray-900 dark:text-gray-100">{route.why}</p>
      {route.checks.length > 0 && (
        <>
          <p className="mt-2 text-xs font-bold text-gray-900 dark:text-white">What Giggle needs:</p>
          <ul className="mt-0.5 space-y-0.5 text-xs text-gray-900 dark:text-gray-100">
            {route.checks.map((c) => (
              <li key={c.text} className={c.ok === false ? "font-semibold text-red-700 dark:text-red-300" : ""}>
                {c.ok === true ? "✓" : c.ok === false ? "✗" : "Ask:"} {c.text}
              </li>
            ))}
          </ul>
        </>
      )}
      {route.link && (
        <div className="mt-2">
          <button type="button" className={BTN} onClick={() => void copy()}>{copied === "yes" ? "Copied ✓" : "Copy the Giggle link"}</button>
          <p className="mt-1 break-all text-[11px] text-gray-700 dark:text-gray-300">{route.link}</p>
          <p className={MUTED}>{copied === "no" ? "Could not copy. Select the link above and copy it whole." : "Send it whole. A shortened or retyped link does not credit us."}</p>
        </div>
      )}
    </div>
  );
}
