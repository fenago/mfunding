import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon, ScaleIcon } from "@heroicons/react/24/outline";
import supabase from "@/supabase";
import { loadBrokerRegistrations, type BrokerRegistrationsRead } from "@/lib/brokerRegistrationsClient";
import { mustWrite } from "@/supabase/writes";
import type { DealWithCustomer } from "@/types/deals";
import {
  ASSET_MIN,
  CREDIT_BANDS,
  USE_OF_FUNDS_OPTIONS,
  evaluateProductFit,
  fitSnapshot,
  normalizeUseOfFunds,
  type FitInput,
  type UseOfFunds,
} from "@/lib/productFit";
import ProductFitResult from "./ProductFitResult";
import { VERDICT_CHIP } from "./verdictChip";

/**
 * ProductFitQuickCheck — the setter pre-qualifier. STATED numbers only: what the
 * merchant says on the call. It never reads underwriting, commission or any
 * money-walled figure — the only numbers in it are the ones on the merchant's
 * own record (which the setter already sees) or the ones they typed.
 *
 * With a deal: prefilled from the record, and "Save" writes the stated facts back
 * (customers.monthly_revenue / time_in_business / credit_score_range, deals.
 * amount_requested / use_of_funds / existing_positions) plus the recommendation.
 * Only fields the setter actually changed are written, so a save never blanks a
 * value. Without a deal: a standalone calculator, nothing saved.
 */

type Tri = "" | "yes" | "no";

type Form = {
  revenue: string;
  ask: string;
  tib: string;
  credit: string;
  state: string;
  use: UseOfFunds | "";
  positions: string;
  owed: string;
  bank: "" | "business" | "personal";
  soleProp: Tri;
  settlement: Tri;
  behind: Tri;
  /** Asset-backed line: a business asset they could pledge. */
  asset: Tri;
  speed: boolean;
};

const EMPTY: Form = { revenue: "", ask: "", tib: "", credit: "", state: "", use: "", positions: "", owed: "", bank: "", soleProp: "", settlement: "", behind: "", asset: "", speed: false };

const num = (s: string): number | null => {
  const t = s.replace(/[$,\s]/g, "").toLowerCase();
  if (!t) return null;
  const m = t.match(/^(\d+(?:\.\d+)?)(k|m)?$/);
  if (!m) return null;
  return Number(m[1]) * (m[2] === "k" ? 1_000 : m[2] === "m" ? 1_000_000 : 1);
};
const triBool = (t: Tri): boolean | null => (t === "yes" ? true : t === "no" ? false : null);
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

const inputCls =
  "w-full rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900 focus:border-ocean-blue focus:outline-none dark:border-gray-600 dark:bg-gray-900 dark:text-white";
const labelCls = "block text-[10px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400";

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="block min-w-0">
      <span className={labelCls}>{label}</span>
      <div className="mt-0.5">{children}</div>
      {hint && <span className="text-[10px] text-gray-400 dark:text-gray-500">{hint}</span>}
    </label>
  );
}

function TriSelect({ value, onChange, yes = "Yes", no = "No" }: { value: Tri; onChange: (v: Tri) => void; yes?: string; no?: string }) {
  return (
    <select className={inputCls} value={value} onChange={(e) => onChange(e.target.value as Tri)}>
      <option value="">Don't know</option>
      <option value="yes">{yes}</option>
      <option value="no">{no}</option>
    </select>
  );
}

export default function ProductFitQuickCheck({
  deal,
  onSaved,
  defaultOpen = false,
}: {
  deal?: DealWithCustomer | null;
  onSaved?: () => void;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [form, setForm] = useState<Form>(EMPTY);
  const [initial, setInitial] = useState<Form>(EMPTY);
  const [saved, setSaved] = useState<{ line: string | null; at: string | null; source: string | null } | null>(null);
  const [prefillErr, setPrefillErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  // Prefill from the record. credit_score_range and the saved recommendation are
  // not on the loaded deal object, so read them (closers can read customers and
  // their own deal). An unreadable read is SAID, never shown as blank.
  // Keyed on the deal ID, not the object: other panels reload the deal on every
  // action, and re-prefilling then would wipe what the setter is mid-way typing.
  const dealRef = useRef(deal);
  dealRef.current = deal;
  const dealId = deal?.id ?? null;
  useEffect(() => {
    let cancelled = false;
    const deal = dealRef.current;
    setSaveMsg(null);
    if (!deal) {
      setForm(EMPTY);
      setInitial(EMPTY);
      setSaved(null);
      return;
    }
    const c = deal.customer;
    const base: Form = {
      ...EMPTY,
      revenue: str(c?.monthly_revenue && Number(c.monthly_revenue) > 0 ? Math.round(Number(c.monthly_revenue)) : ""),
      ask: str(deal.amount_requested && Number(deal.amount_requested) > 0 ? Math.round(Number(deal.amount_requested)) : ""),
      tib: str(c?.time_in_business ?? ""),
      state: c?.address_state ?? "",
      use: normalizeUseOfFunds(deal.use_of_funds) ?? "",
      positions: str(deal.existing_positions ?? ""),
    };
    setForm(base);
    setInitial(base);
    void (async () => {
      const [cust, dl] = await Promise.all([
        supabase.from("customers").select("credit_score_range").eq("id", deal.customer_id).maybeSingle(),
        supabase.from("deals").select("recommended_line, product_fit_at, product_fit_source").eq("id", deal.id).maybeSingle(),
      ]);
      if (cancelled) return;
      if (cust.error || dl.error) {
        setPrefillErr(`Couldn't read part of the record (${(cust.error ?? dl.error)?.message}). Credit and the last saved fit may be missing — don't assume they're blank.`);
      } else setPrefillErr(null);
      const credit = (cust.data as { credit_score_range: string | null } | null)?.credit_score_range ?? "";
      setForm((f) => ({ ...f, credit }));
      setInitial((f) => ({ ...f, credit }));
      const d = dl.data as { recommended_line: string | null; product_fit_at: string | null; product_fit_source: string | null } | null;
      setSaved(d ? { line: d.recommended_line, at: d.product_fit_at, source: d.product_fit_source } : null);
    })();
    return () => {
      cancelled = true;
    };
  }, [dealId]);

  // OUR broker registrations (platform_settings.broker_registrations). Until the read
  // lands the engine is told "not read yet", so a needed filing shows as a confirm
  // item for a moment and never as a block on a setting we have not seen.
  const [reg, setReg] = useState<BrokerRegistrationsRead>({ brokerRegistrations: null, brokerRegistrationsUnread: true });
  useEffect(() => {
    let cancelled = false;
    void loadBrokerRegistrations().then((r) => {
      if (!cancelled) setReg(r);
    });
    return () => {
      cancelled = true;
    };
  }, [dealId]);

  const input: FitInput = useMemo(
    () => ({
      ...reg,
      monthlyRevenue: num(form.revenue),
      revenueSource: "stated",
      ask: num(form.ask),
      monthsInBusiness: num(form.tib),
      creditScore: form.credit || null,
      state: form.state || null,
      useOfFunds: form.use || null,
      wantsSpeed: form.speed || null,
      existingPositions: num(form.positions),
      owedOnAdvances: num(form.owed),
      inDebtSettlement: triBool(form.settlement),
      behindOnPayments: triBool(form.behind),
      bankAccount: form.bank || null,
      soleProp1099: triBool(form.soleProp),
      b2bInvoices: triBool(form.asset),
      industry: deal?.customer?.industry ?? null,
      // Industry on list leads is scrambled — it can flag, never decide.
      industryTrusted: false,
    }),
    [form, deal, reg],
  );

  const hasEnough = input.monthlyRevenue !== null || input.ask !== null;
  const result = useMemo(() => (hasEnough ? evaluateProductFit(input) : null), [input, hasEnough]);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));

  async function save() {
    if (!deal || !result) return;
    setSaving(true);
    setSaveMsg(null);
    try {
      const now = new Date().toISOString();
      // Customer facts — only the ones the setter changed.
      const cPatch: Record<string, unknown> = {};
      if (form.revenue !== initial.revenue && input.monthlyRevenue !== null) cPatch.monthly_revenue = input.monthlyRevenue;
      if (form.tib !== initial.tib && input.monthsInBusiness !== null) cPatch.time_in_business = Math.round(input.monthsInBusiness!);
      if (form.credit !== initial.credit && form.credit) cPatch.credit_score_range = form.credit;
      if (Object.keys(cPatch).length) {
        await mustWrite("save stated merchant facts", supabase.from("customers").update(cPatch).eq("id", deal.customer_id));
      }
      const dPatch: Record<string, unknown> = {
        recommended_line: result.best?.id ?? null,
        product_fit: fitSnapshot(result, input),
        product_fit_at: now,
        product_fit_source: "stated",
        updated_at: now,
      };
      if (form.ask !== initial.ask && input.ask !== null) dPatch.amount_requested = input.ask;
      if (form.use !== initial.use && form.use) dPatch.use_of_funds = USE_OF_FUNDS_OPTIONS.find((o) => o.value === form.use)?.label ?? form.use;
      if (form.positions !== initial.positions && input.existingPositions !== null) {
        dPatch.existing_positions = Math.round(input.existingPositions!);
        dPatch.existing_positions_source = "manual";
        dPatch.existing_positions_synced_at = now;
      }
      // Read back what the database now holds — the message reports THAT, not what we sent.
      const rows = await mustWrite<{ recommended_line: string | null; amount_requested: number | null }>(
        "save product fit",
        supabase.from("deals").update(dPatch).eq("id", deal.id),
      );
      const back = rows[0];
      const wrote = [...Object.keys(cPatch), ...Object.keys(dPatch).filter((k) => !k.startsWith("product_fit") && k !== "updated_at" && k !== "recommended_line" && !k.startsWith("existing_positions_"))];
      setSaved({ line: back?.recommended_line ?? null, at: now, source: "stated" });
      setInitial(form);
      setSaveMsg({
        tone: "ok",
        text: `Saved ✓ — record now says ${back?.recommended_line ? `best line: ${back.recommended_line}` : "no line fits"}${back?.amount_requested ? `, ask $${Number(back.amount_requested).toLocaleString()}` : ""}${wrote.length ? ` · updated ${wrote.join(", ")}` : ""}.`,
      });
      onSaved?.();
    } catch (e) {
      setSaveMsg({ tone: "error", text: e instanceof Error ? e.message : "Save failed." });
    } finally {
      setSaving(false);
    }
  }

  const headChip = result?.best ? VERDICT_CHIP[result.best.verdict] : result ? VERDICT_CHIP.no : null;

  return (
    <div className="rounded-xl border border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-800">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full flex-wrap items-center gap-2 px-4 py-3 text-left"
      >
        {open ? <ChevronDownIcon className="h-4 w-4 text-gray-400" /> : <ChevronRightIcon className="h-4 w-4 text-gray-400" />}
        <ScaleIcon className="h-4 w-4 text-ocean-blue" />
        <span className="text-xs font-bold uppercase tracking-wide text-gray-700 dark:text-gray-200">Product fit — what can we actually place?</span>
        {result && headChip && (
          <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${headChip.cls}`}>
            {result.best ? `${result.best.tab} · ${headChip.label}` : result.catchAll ? "nothing fits → 1 West Lead" : "nothing fits"}
          </span>
        )}
        {result && result.reality.tone === "red" && (
          <span className="rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-semibold text-red-800 dark:bg-red-900/40 dark:text-red-200">
            ⚠ ask {result.reality.multiple?.toFixed(1)}× revenue
          </span>
        )}
        {saved?.at && (
          <span className="text-[11px] text-gray-400 dark:text-gray-500">
            saved {saved.line ?? "no fit"} · {saved.source} · {new Date(saved.at).toLocaleDateString()}
          </span>
        )}
      </button>

      {open && (
        <div className="space-y-4 border-t border-gray-200 px-4 py-3 dark:border-gray-700">
          {prefillErr && <div className="rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-800 dark:bg-amber-900/30 dark:text-amber-200">{prefillErr}</div>}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            <Field label="Monthly revenue (deposits) ⭐" hint="what they bank, e.g. 25k">
              <input className={inputCls} inputMode="decimal" value={form.revenue} onChange={(e) => set("revenue", e.target.value)} placeholder="$/mo" />
            </Field>
            <Field label="How much they want ⭐">
              <input className={inputCls} inputMode="decimal" value={form.ask} onChange={(e) => set("ask", e.target.value)} placeholder="$" />
            </Field>
            <Field label="Months in business">
              <input className={inputCls} inputMode="numeric" value={form.tib} onChange={(e) => set("tib", e.target.value)} placeholder="months" />
            </Field>
            <Field label="Credit score">
              <select className={inputCls} value={CREDIT_BANDS.includes(form.credit as (typeof CREDIT_BANDS)[number]) || !form.credit ? form.credit : "__other"} onChange={(e) => set("credit", e.target.value === "__other" ? form.credit : e.target.value)}>
                <option value="">Don't know</option>
                {CREDIT_BANDS.map((b) => (
                  <option key={b} value={b}>{b}</option>
                ))}
                {form.credit && !CREDIT_BANDS.includes(form.credit as (typeof CREDIT_BANDS)[number]) && <option value="__other">{form.credit} (on file)</option>}
              </select>
            </Field>
            <Field label="State">
              <input className={inputCls} maxLength={2} value={form.state} onChange={(e) => set("state", e.target.value.toUpperCase())} placeholder="FL" />
            </Field>
            <Field label="Use of funds">
              <select className={inputCls} value={form.use} onChange={(e) => set("use", e.target.value as UseOfFunds | "")}>
                <option value="">Don't know</option>
                {USE_OF_FUNDS_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </Field>
            <Field label="Open advances (#)">
              <input className={inputCls} inputMode="numeric" value={form.positions} onChange={(e) => set("positions", e.target.value)} placeholder="0" />
            </Field>
            <Field label="Roughly owed on them">
              <input className={inputCls} inputMode="decimal" value={form.owed} onChange={(e) => set("owed", e.target.value)} placeholder="$" />
            </Field>
            <Field label="Bank account">
              <select className={inputCls} value={form.bank} onChange={(e) => set("bank", e.target.value as Form["bank"])}>
                <option value="">Don't know</option>
                <option value="business">Business</option>
                <option value="personal">Personal</option>
              </select>
            </Field>
            <Field label="Sole prop / paid on 1099?">
              <TriSelect value={form.soleProp} onChange={(v) => set("soleProp", v)} />
            </Field>
            <Field label="In a debt-settlement program?">
              <TriSelect value={form.settlement} onChange={(v) => set("settlement", v)} />
            </Field>
            {(num(form.ask) ?? 0) >= ASSET_MIN && (
              <Field label="B2B with unpaid invoices?" hint="asset-backed: 1 West receivables financing, $10K+, 2+ years">
                <TriSelect value={form.asset} onChange={(v) => set("asset", v)} />
              </Field>
            )}
            {(num(form.positions) ?? 0) > 0 && (
              <Field label="Behind on any payment?">
                <TriSelect value={form.behind} onChange={(v) => set("behind", v)} yes="Behind" no="Current" />
              </Field>
            )}
            <label className="col-span-2 flex items-center gap-2 self-end text-xs text-gray-700 dark:text-gray-300 sm:col-span-1">
              <input type="checkbox" className="checkbox checkbox-xs" checked={form.speed} onChange={(e) => set("speed", e.target.checked)} />
              Needs it within 48 hours
            </label>
          </div>

          {result ? (
            <ProductFitResult result={result} compact />
          ) : (
            <div className="text-sm text-gray-500 dark:text-gray-400">Type their monthly revenue and the ask — the answer shows here as you type.</div>
          )}

          {deal && result && (
            <div className="flex flex-wrap items-center gap-3 border-t border-gray-200 pt-3 dark:border-gray-700">
              <button
                type="button"
                disabled={saving}
                onClick={() => void save()}
                className="rounded-lg bg-ocean-blue px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
              >
                {saving ? "Saving…" : "Save what they told me + this fit to the deal"}
              </button>
              <span className="text-[11px] text-gray-500 dark:text-gray-400">Writes only the fields you changed, marked as stated (unverified).</span>
              {saveMsg && (
                <span className={`text-xs font-medium ${saveMsg.tone === "ok" ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}`}>{saveMsg.text}</span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
