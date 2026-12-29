// "Load a copy of a real deal" — the ONLY database access on the preview page,
// and it is three SELECTs. Nothing is written, no edge function is called.
//
// It reads the deal (with its customer), the saved application row
// (mca_applications — the same read MerchantApplicationModal makes) and the newest
// underwriting run's stored Product Fit (deal_underwriting.product_fit), then
// copies values into the preview's local answers using each field's own `storage`
// pointer ("mca_applications.ein", "deals.amount_requested", "customers.industry").
// A field with no storage pointer is simply not copied.
//
// A read that FAILED is reported as "could not be read" — never as "none on file".
import supabase from "@/supabase";
import type { Answers, FieldDef } from "@/lib/universalApp";
import type { UwFitSnapshot } from "@/lib/underwritingFit";
import type { FitState, LoadNote, LoadedMeta } from "./previewState";

export type LoadDealResult =
  | { ok: true; answers: Answers; fit: FitState; meta: LoadedMeta }
  | { ok: false; message: string };

type Row = Record<string, unknown>;

function coerce(f: FieldDef, raw: unknown): Answers[string] {
  if (raw === null || raw === undefined) return undefined;
  if (f.input === "number" || f.input === "money" || f.input === "percent") {
    if (typeof raw === "number") return Number.isFinite(raw) ? raw : undefined;
    const cleaned = String(raw).replace(/[^0-9.-]/g, "");
    if (cleaned === "" || cleaned === "-" || cleaned === ".") return undefined;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : undefined;
  }
  if (f.input === "yesno") {
    if (typeof raw === "boolean") return raw;
    const s = String(raw).trim().toLowerCase();
    if (["yes", "true", "y"].includes(s)) return true;
    if (["no", "false", "n"].includes(s)) return false;
    return undefined;
  }
  if (f.input === "date") {
    const s = String(raw).trim();
    return s === "" ? undefined : s.slice(0, 10);
  }
  if (typeof raw === "object") return undefined;
  const s = String(raw).trim();
  return s === "" ? undefined : s;
}

export async function loadDealCopy(dealNumberRaw: string, fields: FieldDef[]): Promise<LoadDealResult> {
  const dealNumber = dealNumberRaw.trim();
  if (!dealNumber) return { ok: false, message: "Type a deal number first." };

  const dealRead = await supabase
    .from("deals")
    .select("*, customer:customers!customer_id(*)")
    .ilike("deal_number", dealNumber)
    .limit(2);
  if (dealRead.error) return { ok: false, message: `Could not read deals (${dealRead.error.message}). That is a failed read, not "no such deal".` };
  const dealRows = (dealRead.data ?? []) as Row[];
  if (dealRows.length === 0) return { ok: false, message: `No deal with the number "${dealNumber}".` };
  if (dealRows.length > 1) return { ok: false, message: `More than one deal matches "${dealNumber}" — type the full deal number.` };
  const deal = dealRows[0];
  const customer = (deal.customer ?? null) as Row | null;
  const dealId = String(deal.id);
  const notes: LoadNote[] = [];

  const [appRead, uwRead] = await Promise.all([
    supabase.from("mca_applications").select("*").eq("deal_id", dealId).maybeSingle(),
    supabase.from("deal_underwriting").select("product_fit, created_at").eq("deal_id", dealId).order("created_at", { ascending: false }).limit(1),
  ]);

  let app: Row | null = null;
  if (appRead.error) notes.push({ tone: "warn", text: `The saved application could not be read (${appRead.error.message}) — application fields were not copied. This does not mean there is none.` });
  else if (!appRead.data) notes.push({ tone: "ok", text: "No saved application on this deal yet — only deal and customer values were copied." });
  else app = appRead.data as Row;

  let fit: FitState = null;
  if (uwRead.error) notes.push({ tone: "warn", text: `Stored Product Fit could not be read (${uwRead.error.message}) — this does not mean it has not run.` });
  else {
    const newest = ((uwRead.data ?? []) as Row[])[0];
    if (!newest) notes.push({ tone: "ok", text: "No underwriting run on this deal — Product Fit is simulated below." });
    else if (!newest.product_fit) notes.push({ tone: "ok", text: "The newest underwriting run has no saved Product Fit — it is simulated below." });
    else {
      fit = { source: "real", snapshot: newest.product_fit as UwFitSnapshot, at: (newest.created_at as string | null) ?? null };
      notes.push({ tone: "ok", text: "Stored Product Fit copied (read-only)." });
    }
  }

  const sources: Record<string, Row | null> = { mca_applications: app, deals: deal, customers: customer };
  const answers: Answers = {};
  let fieldsCopied = 0;
  let unmapped = 0;
  for (const f of fields) {
    if (!f.storage) {
      unmapped++;
      continue;
    }
    const dot = f.storage.indexOf(".");
    const table = dot < 0 ? "mca_applications" : f.storage.slice(0, dot);
    const column = dot < 0 ? f.storage : f.storage.slice(dot + 1);
    const row = sources[table];
    if (!row || !(column in row)) continue;
    const v = coerce(f, row[column]);
    if (v === undefined) continue;
    answers[f.key] = v;
    fieldsCopied++;
  }
  if (unmapped > 0) notes.push({ tone: "ok", text: `${unmapped} fields in the new application are not stored anywhere today, so they start blank.` });

  const businessName = (customer?.business_name as string | undefined) ?? (app?.business_legal_name as string | undefined) ?? null;
  return {
    ok: true,
    answers,
    fit,
    meta: { dealNumber: String(deal.deal_number ?? dealNumber), businessName, fieldsCopied, notes },
  };
}
