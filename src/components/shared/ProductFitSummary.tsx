// ─────────────── ProductFitSummary — "which of our products fits?" ───────────────
//
// OWNER REQUEST 2026-12-07: every underwriting run should answer, once and saved,
// the merchant checked against ALL our products, which fit, a recommendation, and
// what to check.
//
// READ-ONLY RENDER of deal_underwriting.product_fit. Nothing is computed here:
// underwrite-deal wrote the snapshot when the run happened (src/lib/underwritingFit.ts),
// so View costs no work and shows exactly what was decided at the time. A NULL
// snapshot is shown as "not saved for this version" — never as "nothing fits".
//
// Language: the row/recommendation text is produced by the fit module, which keeps
// "loan" off the advance lines. Nothing here shows commission or funder paper state.
//
// READING ORDER (uwFit/v2, 2026-12-27): the PATH first, then what to CONFIRM before
// submitting, then anything else to check, then — secondary — what the pick already
// passed and why every other line is not the pick. A v1 snapshot has none of the v2
// lists; it renders the way it always did (headline, table, "To check").
import type { UwFitSnapshot, UwFitVerdict } from "@/lib/underwritingFit";
import type { OneWestBackup } from "@/lib/oneWestBackup";
import type { OtherMarketplaces } from "@/lib/otherMarketplaces";

const CHECK_CLS: Record<string, string> = {
  pass: "text-emerald-700 dark:text-emerald-300",
  fail: "text-red-700 dark:text-red-300",
  confirm: "text-amber-700 dark:text-amber-300",
};
const CHECK_WORD: Record<string, string> = { pass: "Met", fail: "Not met", confirm: "Confirm" };
const DOC_WORD: Record<string, string> = { on_file: "On file", possible: "May be on file", needed: "Needed" };

/** 1 West is always the backup (owner, 2026-12-28): product, minimums check, documents, what the underwriter weighs, how to send. */
function OneWestBackupBlock({ b }: { b: OneWestBackup }) {
  const h = "text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 mt-2";
  const li = "text-xs text-gray-800 dark:text-gray-200";
  return (
    <div className="mx-4 mb-3 rounded-lg border border-sky-200 bg-sky-50/60 dark:border-sky-800 dark:bg-sky-900/20 px-3 py-2">
      <p className="text-sm font-semibold text-gray-900 dark:text-white">{b.headline}</p>
      <p className="text-xs text-gray-700 dark:text-gray-300 mt-0.5">{b.why}</p>
      {b.facts && (
        <p className="text-[11px] text-gray-600 dark:text-gray-400 mt-1">
          1 West says: {b.facts.amount} · {b.facts.term} · {b.facts.repayment} · collateral: {b.facts.collateral} · funds {b.facts.time_to_fund}
          {b.source ? ` (${b.source.sheet} sheet, Updated ${b.source.updated})` : ""}
        </p>
      )}
      {b.minimums.length > 0 && (
        <>
          <p className={h}>Minimums check</p>
          <ul className="mt-0.5 space-y-0.5">
            {b.minimums.map((c, i) => (
              <li key={i} className={li}>
                <span className={`font-semibold ${CHECK_CLS[c.status]}`}>{CHECK_WORD[c.status]}:</span> {c.label} — {c.detail}
              </li>
            ))}
          </ul>
        </>
      )}
      {b.contested.filter((c) => c.field !== "How to submit").map((c, i) => (
        <p key={i} className="mt-1 text-xs rounded border border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-200 px-2 py-1">
          <span className="font-semibold">1 West's sheets disagree on {c.field.toLowerCase()}:</span>{" "}
          {c.values.map((v) => `${v.value} (${v.source})`).join(" vs ")}. {c.note}
        </p>
      ))}
      {b.readiness.length > 0 && (
        <>
          <p className={h}>Ready to submit?</p>
          <ul className="mt-0.5 space-y-0.5">
            {b.readiness.map((c, i) => (
              <li key={i} className={li}>
                <span className={`font-semibold ${CHECK_CLS[c.status]}`}>{CHECK_WORD[c.status]}:</span> {c.label} — {c.detail}
              </li>
            ))}
          </ul>
        </>
      )}
      {b.documents.length > 0 && (
        <>
          <p className={h}>Documents for a full submission</p>
          <ul className="mt-0.5 space-y-0.5">
            {b.documents.map((d, i) => (
              <li key={i} className={li}>
                <span className={`font-semibold ${d.status === "on_file" ? CHECK_CLS.pass : d.status === "possible" ? CHECK_CLS.confirm : "text-gray-600 dark:text-gray-300"}`}>
                  {DOC_WORD[d.status]}:
                </span>{" "}
                {d.doc}
                {d.evidence ? ` — ${d.evidence}` : ""}
              </li>
            ))}
          </ul>
        </>
      )}
      {b.one_west_says?.weighs && (
        <>
          <p className={h}>1 West says — {b.one_west_says.weighs.title.toLowerCase()}</p>
          <p className={li}>“{b.one_west_says.weighs.text}”</p>
        </>
      )}
      {b.one_west_says && (
        <>
          <p className={h}>1 West says — not a fit for</p>
          <ul className="list-disc pl-5 mt-0.5 space-y-0.5">
            {b.one_west_says.not_a_fit_for.map((x, i) => (
              <li key={i} className={`${li} ${b.warnings.includes(x) ? "font-semibold text-red-700 dark:text-red-300" : ""}`}>
                {x}
                {b.warnings.includes(x) ? " — this file matches" : ""}
              </li>
            ))}
          </ul>
          <p className="text-[11px] text-gray-600 dark:text-gray-400 mt-1">1 West says — send us this deal for: {b.one_west_says.send_us_for.join(" · ")}</p>
        </>
      )}
      <p className={h}>How to send</p>
      <p className={li}>{b.how_to_send.text}</p>
      {b.how_to_send.one_west_says && <p className={li}>1 West says: “{b.how_to_send.one_west_says}”</p>}
      {(b.passed_over.length > 0 || b.not_cleared.length > 0) && (
        <details className="mt-2">
          <summary className="text-[11px] text-gray-600 dark:text-gray-400 cursor-pointer">Why not 1 West's other products</summary>
          <ul className="list-disc pl-5 mt-0.5 space-y-0.5">
            {b.passed_over.map((o, i) => (
              <li key={i} className={li}>
                <span className="font-semibold">{o.product}:</span> {o.reason}
              </li>
            ))}
            {b.not_cleared.map((o, i) => (
              <li key={`n${i}`} className={li}>
                <span className="font-semibold">{o.product}:</span> {o.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** Other marketplaces that list this product — only ever rendered AFTER the 1 West backup, and only when the
 *  saved fit carries the block (a marketplace was live when the run happened, or the live setting could not be read). */
function OtherMarketplacesBlock({ o }: { o: OtherMarketplaces }) {
  const h = "text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 mt-2";
  const li = "text-xs text-gray-800 dark:text-gray-200";
  return (
    <div className="mx-4 mb-3 rounded-lg border border-dashed border-gray-300 dark:border-gray-600 px-3 py-2">
      <p className="text-sm font-semibold text-gray-900 dark:text-white">{o.heading}</p>
      <p className="text-xs text-gray-700 dark:text-gray-300 mt-0.5">After 1 West, never instead of it or of a direct funder. {o.caution}</p>
      {o.flag && (
        <p className="mt-1 text-xs rounded border border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-200 px-2 py-1" role="status">
          {o.flag}
        </p>
      )}
      {o.settings === "read" && o.options.length === 0 && <p className={`${li} mt-1`}>None to offer on this file.</p>}
      {o.options.map((x) => (
        <div key={x.product_id} className="mt-2 rounded border border-gray-200 dark:border-gray-700 px-2 py-1.5">
          <p className="text-xs font-semibold text-gray-900 dark:text-white">
            {x.marketplace} — {x.our_name}
            {x.our_name.toLowerCase() !== x.product.toLowerCase() ? ` (${x.marketplace} calls it “${x.product}”)` : ""}
          </p>
          <p className={li}>{x.routing}</p>
          {x.cautions.map((c, i) => (
            <p key={i} className="mt-1 text-xs rounded border border-red-300 bg-red-50 text-red-900 dark:border-red-700 dark:bg-red-900/30 dark:text-red-200 px-2 py-1">
              {c}
            </p>
          ))}
          <p className="text-[11px] text-gray-600 dark:text-gray-400 mt-1">
            {x.marketplace} prints: {x.facts.amount} · {x.facts.term} · {x.facts.payment} · closes in {x.facts.close_time} · minimums: {x.facts.minimums} ({x.source})
          </p>
          <p className={h}>Minimums check</p>
          <ul className="mt-0.5 space-y-0.5">
            {x.minimums.map((c, i) => (
              <li key={i} className={li}>
                <span className={`font-semibold ${CHECK_CLS[c.status]}`}>{CHECK_WORD[c.status]}:</span> {c.label} — {c.detail}
              </li>
            ))}
          </ul>
          <p className={h}>Documents</p>
          {x.documents ? (
            <ul className="list-disc pl-5 mt-0.5 space-y-0.5">
              {x.documents.map((d, i) => (
                <li key={i} className={li}>
                  {d.ours}
                  {d.ours.toLowerCase() !== d.printed.toLowerCase() ? ` (${x.marketplace} prints: “${d.printed}”)` : ""}
                </li>
              ))}
            </ul>
          ) : (
            <p className={li}>{x.documents_note}</p>
          )}
          <p className={h}>How to send</p>
          <ul className="list-disc pl-5 mt-0.5 space-y-0.5">
            {x.how_to_send.map((s, i) => (
              <li key={i} className={li}>
                {s}
              </li>
            ))}
          </ul>
          <p className={`${li} mt-1`}>
            <span className="font-semibold">Who works the merchant:</span> {x.who_works_merchant}
          </p>
        </div>
      ))}
      {o.not_shown.length > 0 && (
        <details className="mt-2">
          <summary className="text-[11px] text-gray-600 dark:text-gray-400 cursor-pointer">Not offered on this file ({o.not_shown.length})</summary>
          <ul className="list-disc pl-5 mt-0.5 space-y-0.5">
            {o.not_shown.map((n, i) => (
              <li key={i} className={li}>
                <span className="font-semibold">
                  {n.marketplace}
                  {n.product ? ` — ${n.product}` : ""}:
                </span>{" "}
                {n.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

const VERDICT: Record<UwFitVerdict, { label: string; cls: string }> = {
  fits: { label: "Fits", cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300" },
  maybe: { label: "Maybe", cls: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300" },
  no: { label: "No", cls: "bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300" },
};

const REC_CLS: Record<string, string> = {
  line: "border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-900/20",
  line_if: "border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20",
  relief: "border-red-300 dark:border-red-700 bg-red-50 dark:bg-red-900/20",
  none: "border-gray-300 dark:border-gray-600 bg-gray-50 dark:bg-gray-900/40",
};

const fmtK = (x: number) => (x >= 1000 ? `$${Math.round(x / 1000)}K` : `$${Math.round(x)}`);
/** A ceiling is never rounded UP — $9,788 reads "$9.7K", not "$10K". */
const fmtCeil = (x: number) => (x >= 1000 ? `$${Math.floor(x / 100) / 10}K` : `$${Math.floor(x)}`);

export default function ProductFitSummary({ fit }: { fit: UwFitSnapshot | null | undefined }) {
  if (!fit) {
    return (
      <div className="rounded-xl border border-dashed border-gray-300 dark:border-gray-600 px-4 py-3">
        <p className="text-sm text-gray-600 dark:text-gray-300">
          <strong>Product fit wasn't saved for this version.</strong> Re-run underwriting to check this merchant against every
          product line. This does not mean nothing fits.
        </p>
      </div>
    );
  }
  if (fit.status !== "ok") {
    return (
      <div className="rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 px-4 py-3">
        <p className="text-sm text-amber-800 dark:text-amber-200">
          <strong>{fit.recommendation?.headline ?? "Product fit couldn't be worked out for this run."}</strong>{" "}
          {fit.status_reason ? `(${fit.status_reason})` : ""} This is not a "nothing fits" answer.
        </p>
      </div>
    );
  }
  const rec = fit.recommendation;
  const confirm = rec.confirm ?? [];
  const passed = rec.passed ?? [];
  const ruledOut = rec.ruled_out ?? [];
  const isV2 = rec.ruled_out !== undefined || rec.confirm !== undefined;
  // v2 carries the picked funder's open requirements as `confirm`; the same items are
  // also on to_check (for older readers) — don't print them twice.
  const alsoCheck = confirm.length
    ? fit.to_check.filter((t) => !confirm.includes(t.replace(/\.$/, "")) && !(rec.funder && t.startsWith(`${rec.funder} needs `)) && !/^Confirm .+ funds /.test(t))
    : fit.to_check;
  const ceiling = rec.ceiling;
  return (
    <section className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 overflow-hidden">
      <div className="px-4 pt-3 pb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="text-sm font-semibold text-gray-900 dark:text-white">Which of our products fits</h4>
        <span className="text-[11px] text-gray-400">
          saved with this run · {new Date(fit.computed_at).toLocaleDateString()}
        </span>
      </div>

      {/* The recommendation first — it is what the reader came for. */}
      <div className={`mx-4 mb-3 rounded-lg border px-3 py-2 ${rec.payoff ? REC_CLS.line_if : REC_CLS[rec.kind] ?? REC_CLS.none}`}>
        <p className="text-sm font-semibold text-gray-900 dark:text-white">{rec.headline}</p>
        <p className="text-xs text-gray-700 dark:text-gray-300 mt-0.5">{rec.detail}</p>
        {rec.if_registered && (
          <p className="mt-2 text-xs rounded border border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-200 px-2 py-1">
            <span className="font-semibold">
              Blocked by registration: {rec.if_registered.line}
              {rec.if_registered.funder ? ` (${rec.if_registered.funder})` : ""}
              {rec.if_registered.amount != null ? ` at about ${fmtK(rec.if_registered.amount)}` : ""}.
            </span>{" "}
            {rec.if_registered.reason}
          </p>
        )}
        {confirm.length > 0 && (
          <div className="mt-2">
            <p className="text-xs font-semibold text-gray-900 dark:text-white">Confirm before submitting</p>
            <ul className="list-disc pl-5 mt-0.5 space-y-0.5">
              {confirm.map((c, i) => (
                <li key={i} className="text-xs text-gray-800 dark:text-gray-200">
                  {c}
                </li>
              ))}
            </ul>
          </div>
        )}
        {ceiling && (ceiling.advance != null || ceiling.credit != null) && (
          <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-2">
            This run supports up to{" "}
            {ceiling.advance != null && <>{fmtCeil(ceiling.advance)} as an advance (on a weekly payment)</>}
            {ceiling.advance != null && ceiling.credit != null && " · "}
            {ceiling.credit != null && <>{fmtCeil(ceiling.credit)} as a loan or line of credit</>}
            {ceiling.ask != null && <> · asked for {fmtK(ceiling.ask)}</>}.{" "}
            {rec.payoff
              ? `That is new money on top of the advances. Paying them off instead, the statements carry up to ${fmtCeil(rec.payoff.supports)}.`
              : "No amount here goes above that."}
          </p>
        )}
      </div>

      {rec.one_west_backup && <OneWestBackupBlock b={rec.one_west_backup} />}
      {rec.other_marketplaces && <OtherMarketplacesBlock o={rec.other_marketplaces} />}

      {fit.basis.note && (
        <p className="mx-4 mb-2 text-xs text-amber-800 dark:text-amber-300">{fit.basis.note}</p>
      )}

      {alsoCheck.length > 0 && (
        <div className="px-4 pb-3">
          <p className="text-xs font-semibold text-gray-700 dark:text-gray-200 mb-1">{confirm.length ? "Also check" : "To check"}</p>
          <ul className="list-disc pl-5 space-y-0.5">
            {alsoCheck.map((t, i) => (
              <li key={i} className="text-xs text-gray-700 dark:text-gray-300">
                {t}
              </li>
            ))}
          </ul>
        </div>
      )}

      {passed.length > 0 && (
        <details className="mx-4 mb-2 text-xs">
          <summary className="cursor-pointer text-gray-600 dark:text-gray-300">
            What {rec.funder ?? "the pick"} already passes ({passed.length})
          </summary>
          <ul className="mt-1 space-y-0.5">
            {passed.map((g, i) => (
              <li key={i} className="text-gray-700 dark:text-gray-300">
                <span className="font-medium">{g.label}</span> — {g.detail}
                {g.cite && <span className="text-gray-400"> · source: {g.cite}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}

      {isV2 && ruledOut.length > 0 && (
        <details className="mx-4 mb-2 text-xs">
          <summary className="cursor-pointer text-gray-600 dark:text-gray-300">Why the other lines are not the pick ({ruledOut.length})</summary>
          <ul className="mt-1 space-y-1">
            {ruledOut.map((o) => (
              <li key={o.line_id} className="text-gray-700 dark:text-gray-300">
                <span className="font-medium">{o.line}</span>
                {o.workable && <span className="ml-1 px-1 rounded bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">workable</span>} — {o.reason}
              </li>
            ))}
          </ul>
        </details>
      )}

      <p className="px-4 pt-1 pb-1 text-[11px] font-semibold uppercase tracking-wide text-gray-400">Every product line</p>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-left text-gray-500 dark:text-gray-400 border-y border-gray-100 dark:border-gray-700">
              <th className="px-4 py-1.5 font-medium">Product</th>
              <th className="px-2 py-1.5 font-medium">Needs</th>
              <th className="px-2 py-1.5 font-medium">This merchant</th>
              <th className="px-2 py-1.5 font-medium">Fit</th>
            </tr>
          </thead>
          <tbody>
            {fit.rows.map((r) => (
              <tr key={r.id} className="border-b border-gray-50 dark:border-gray-700/50 align-top">
                <td className="px-4 py-1.5">
                  <span className="font-medium text-gray-900 dark:text-white">{r.line}</span>{" "}
                  <span className="text-gray-500 dark:text-gray-400">({r.funder})</span>
                </td>
                <td className="px-2 py-1.5 text-gray-700 dark:text-gray-300">{r.needs}</td>
                <td className="px-2 py-1.5 text-gray-700 dark:text-gray-300">
                  {r.merchant}
                  {r.note && <span className="block text-[11px] text-gray-500 dark:text-gray-400">{r.note}</span>}
                </td>
                <td className="px-2 py-1.5 whitespace-nowrap">
                  <span className={`px-1.5 py-0.5 rounded font-semibold ${VERDICT[r.verdict].cls}`}>{VERDICT[r.verdict].label}</span>
                  {r.amount != null && r.verdict !== "no" && (
                    <span className="ml-1 text-gray-500 dark:text-gray-400">~{fmtK(r.amount)}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
