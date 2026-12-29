// Generic campaign create / edit form — any channel (Cold Email = Instantly,
// Google Ads, live transfer, referral, …). Opened from the Campaign Scorecard
// ("New campaign" in the header, "Edit" on a heatmap row or in Campaign setup).
//
// The CAMPAIGN TYPE comes first (services/campaignTypes.ts). Picking one on
// create pre-fills channel, team (worked_by), UTMs, which tracking fields show,
// and a cost template (list + labor + dialer, hours × rate, per-lead, …). Every
// pre-fill is an editable default; nothing already typed is overwritten.
//
// Writes go through saveCampaign (mustWrite). campaigns RLS allows writes for
// super_admin only, so callers render the triggers for super admins only.
//
// Tracking is the point of this form: an attribution tag, UTMs and a tagged
// link are suggested from the name + channel the moment you type, and stay
// editable. A field the user has typed in stops following the suggestion.
import { useEffect, useMemo, useState } from "react";
import {
  CHANNEL_META, SELECTABLE_CHANNELS, STATUSES, checklistForChannel, normalizeDialTag, saveCampaign, suggestDialTag,
  validateDialTag,
  type Campaign, type CampaignChannel, type CampaignInput, type CampaignStatus, type CampaignType, type ServicingMode,
} from "@/services/campaignService";
import { COST_KIND_LABEL, saveCampaignCost, taggedLink } from "@/services/scorecardService";
import {
  CAMPAIGN_TYPES, CAMPAIGN_TYPE_META, WORKED_BY_SUGGESTIONS, type CostTemplateLine, type TrackingField,
} from "@/services/campaignTypes";

const inputCls =
  "mt-0.5 w-full px-2 py-1.5 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-xs text-gray-900 dark:text-gray-100 disabled:opacity-60";
const labelCls = "text-[11px] text-gray-500 dark:text-gray-400";

const slugify = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);

const isEmailChannel = (ch: CampaignChannel) => ch === "email" || ch === "cold_email";

/** Suggested utm_source / utm_medium for a type (else channel). Always editable. */
function suggestUtm(channel: CampaignChannel, partner: string, type: CampaignType | ""): { source: string; medium: string } {
  const p = slugify(partner) || "";
  if (type) {
    const u = CAMPAIGN_TYPE_META[type].utm;
    return { source: u.source ?? (p && p !== "house" ? p : channel.replace(/_/g, "-")), medium: u.medium };
  }
  switch (channel) {
    case "email":
    case "cold_email":
      return { source: "instantly", medium: "email" };
    case "google_ads":
      return { source: "google", medium: "cpc" };
    case "seo":
      return { source: "google", medium: "organic" };
    case "social":
      return { source: p && p !== "house" ? p : "social", medium: "paid_social" };
    case "referral":
      return { source: p && p !== "house" ? p : "referral", medium: "referral" };
    default:
      return { source: p && p !== "house" ? p : channel.replace(/_/g, "-"), medium: channel.replace(/_/g, "-") };
  }
}

type Form = {
  campaign_type: CampaignType | "";
  name: string; channel: CampaignChannel; partner: string; status: CampaignStatus;
  start_date: string; end_date: string; servicing_mode: ServicingMode; points: string;
  budget: string; cpl: string; leads_purchased: string; notes: string;
  worked_by: string; list_source: string; market: string; list_size: string;
  attribution_tag: string; utm_source: string; utm_medium: string; utm_campaign: string; utm_content: string;
  instantly_campaign_id: string; dial_tag: string; tracking_phone: string; tracking_email: string;
};
type AutoKey = "attribution_tag" | "utm_source" | "utm_medium" | "utm_campaign" | "dial_tag";
const AUTO_KEYS: AutoKey[] = ["attribution_tag", "utm_source", "utm_medium", "utm_campaign", "dial_tag"];

/** A cost-template line as edited in the form (strings so inputs stay controlled). */
type CostRow = { key: string; on: boolean; kind: CostTemplateLine["kind"]; description: string; unit: string; qtyHint: string; quantity: string; unit_cost: string };
const costRowsFor = (type: CampaignType | "", leadsPurchased: string): CostRow[] =>
  (type ? CAMPAIGN_TYPE_META[type].costs : []).map((l) => ({
    key: l.key, on: l.on, kind: l.kind, description: l.description, unit: l.unit, qtyHint: l.qtyHint,
    quantity: l.defaultQty === "leads_purchased" ? leadsPurchased : l.defaultQty != null ? String(l.defaultQty) : "",
    unit_cost: l.unit_cost != null ? String(l.unit_cost) : "",
  }));
const rowAmount = (r: CostRow) => Number(r.quantity) * Number(r.unit_cost);

const numStr = (n: number | null | undefined) => (n == null ? "" : String(n));

function formOf(c: Campaign | null): Form {
  if (!c) {
    return {
      campaign_type: "",
      name: "", channel: "email", partner: "House", status: "planned", start_date: "", end_date: "",
      servicing_mode: "broker", points: "8", budget: "", cpl: "", leads_purchased: "", notes: "",
      worked_by: "", list_source: "", market: "", list_size: "",
      attribution_tag: "", utm_source: "", utm_medium: "", utm_campaign: "", utm_content: "", instantly_campaign_id: "",
      dial_tag: "", tracking_phone: "", tracking_email: "",
    };
  }
  return {
    campaign_type: c.campaign_type ?? "",
    worked_by: c.worked_by ?? "", list_source: c.list_source ?? "", market: c.market ?? "", list_size: numStr(c.list_size),
    dial_tag: c.dial_tag ?? "", tracking_phone: c.tracking_phone ?? "", tracking_email: c.tracking_email ?? "",
    name: c.name, channel: c.channel, partner: c.partner ?? "", status: c.status,
    start_date: c.start_date ?? "", end_date: c.end_date ?? "",
    servicing_mode: c.servicing_mode ?? "broker", points: String(c.points ?? 8),
    budget: c.budget ? String(c.budget) : "", cpl: numStr(c.cost_per_lead_contracted),
    leads_purchased: numStr(c.leads_purchased), notes: c.notes ?? "",
    attribution_tag: c.attribution_tag ?? "", utm_source: c.utm_source ?? "", utm_medium: c.utm_medium ?? "",
    utm_campaign: c.utm_campaign ?? "", utm_content: c.utm_content ?? "",
    instantly_campaign_id: c.instantly_campaign_id ?? "",
  };
}

export default function CampaignFormModal({
  campaign, onClose, onSaved,
}: {
  /** null = create a new campaign */
  campaign: Campaign | null;
  onClose: () => void;
  /** Called after a successful save with the saved row. */
  onSaved: (c: Campaign) => void;
}) {
  const isNew = campaign == null;
  const [form, setForm] = useState<Form>(() => formOf(campaign));
  // Fields still following the suggestion: every auto field on create, only the
  // blank ones on edit (never overwrite something already saved).
  const [auto, setAuto] = useState<Set<AutoKey>>(
    // dial_tag is never auto-filled on edit: saving it would mint a tag the
    // campaign never had.
    () => new Set(AUTO_KEYS.filter((k) => isNew || (k !== "dial_tag" && !formOf(campaign)[k]))),
  );
  // Fields the user typed in — a later type pick never overwrites them.
  const [touched, setTouched] = useState<Set<keyof Form>>(new Set());
  const [pickingType, setPickingType] = useState<boolean>(isNew || !campaign?.campaign_type);
  const [showUtm, setShowUtm] = useState(false);
  const [baseUrl, setBaseUrl] = useState("https://mfunding.net/apply");
  const [copied, setCopied] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState<Campaign | null>(null);
  // first cost line(s) from the type's template (create only)
  const [costRows, setCostRows] = useState<CostRow[]>([]);
  const [costDate, setCostDate] = useState(new Date().toISOString().slice(0, 10));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const meta = form.campaign_type ? CAMPAIGN_TYPE_META[form.campaign_type] : null;
  const tracking = new Set<TrackingField>(meta?.tracking ?? (isEmailChannel(form.channel) ? ["instantly_id", "utm"] : ["utm"]));

  // Re-derive suggestions whenever name / channel / partner / type move.
  useEffect(() => {
    const slug = slugify(form.name);
    const utm = suggestUtm(form.channel, form.partner, form.campaign_type);
    setForm((f) => {
      const next = { ...f };
      if (auto.has("attribution_tag")) next.attribution_tag = slug ? `cmp-${slug}` : "";
      if (auto.has("utm_source")) next.utm_source = utm.source;
      if (auto.has("utm_medium")) next.utm_medium = utm.medium;
      if (auto.has("utm_campaign")) next.utm_campaign = slug;
      if (auto.has("dial_tag")) {
        const usesDial = f.campaign_type ? CAMPAIGN_TYPE_META[f.campaign_type].tracking.includes("dial_tag") : false;
        next.dial_tag = usesDial && slug ? suggestDialTag(f.list_source || f.name) : "";
      }
      return next;
    });
  }, [form.name, form.channel, form.partner, form.campaign_type, form.list_source, auto]);

  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const v = e.target.value;
    setForm((f) => ({ ...f, [k]: v }));
    setTouched((t) => (t.has(k) ? t : new Set(t).add(k)));
    if ((AUTO_KEYS as string[]).includes(k)) setAuto((a) => { const n = new Set(a); n.delete(k as AutoKey); return n; });
  };
  const resuggest = (k: AutoKey) => setAuto((a) => new Set(a).add(k));

  /** Pick a type. On create it pre-fills untouched fields + the cost template;
   *  on edit it only changes campaign_type (the code was minted from the channel). */
  function pickType(t: CampaignType) {
    const m = CAMPAIGN_TYPE_META[t];
    setForm((f) => {
      const next: Form = { ...f, campaign_type: t };
      if (isNew) {
        if (!touched.has("channel")) next.channel = m.channel;
        if (!touched.has("worked_by")) next.worked_by = m.worked_by ?? "";
        if (!touched.has("servicing_mode")) next.servicing_mode = m.servicing_mode;
      }
      return next;
    });
    if (isNew) setCostRows(costRowsFor(t, form.leads_purchased));
    setPickingType(false);
  }

  const link = useMemo(
    () => taggedLink(baseUrl, { source: form.utm_source, medium: form.utm_medium, campaign: form.utm_campaign, content: form.utm_content }),
    [baseUrl, form.utm_source, form.utm_medium, form.utm_campaign, form.utm_content],
  );

  async function copy(text: string, key: string) {
    try { await navigator.clipboard?.writeText(text); setCopied(key); setTimeout(() => setCopied((c) => (c === key ? null : c)), 1500); }
    catch { setCopied(null); }
  }

  const numOrNull = (s: string) => (s.trim() === "" ? null : Number(s));
  const setCost = (i: number, patch: Partial<CostRow>) => setCostRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const costTotal = costRows.filter((r) => r.on).reduce((s, r) => s + (Number.isFinite(rowAmount(r)) ? rowAmount(r) : 0), 0);

  async function save() {
    setErr(null);
    const name = form.name.trim();
    if (!name) { setErr("Name is required"); return; }
    if (!form.campaign_type) { setErr("Pick a campaign type"); return; }
    const pts = Number(form.points);
    if (!Number.isFinite(pts) || pts < 0 || pts > 30) { setErr("Points must be between 0 and 30"); return; }
    for (const [k, v] of [["Budget", form.budget], ["Contracted cost per lead", form.cpl], ["Leads purchased", form.leads_purchased], ["List size", form.list_size]] as const) {
      if (v.trim() !== "" && (!Number.isFinite(Number(v)) || Number(v) < 0)) { setErr(`${k} must be a number ≥ 0`); return; }
    }
    if (form.end_date && form.start_date && form.end_date < form.start_date) { setErr("End date is before start date"); return; }
    const lines = isNew ? costRows.filter((r) => r.on) : [];
    for (const r of lines) {
      const a = rowAmount(r);
      if (!Number.isFinite(a) || a <= 0) { setErr(`Cost line "${r.description}": enter quantity and unit cost (or untick it)`); return; }
    }

    // Dial tag: the DB is the only thing that knows collisions / reserved prefixes.
    const dialTag = normalizeDialTag(form.dial_tag);
    const dialChanged = dialTag !== (campaign?.dial_tag ?? "");
    if (dialTag && dialChanged) {
      try {
        const chk = await validateDialTag(dialTag, campaign?.id ?? null);
        if (!chk.valid) { setErr(`Dial tag: ${chk.problem ?? "not usable"}`); return; }
      } catch (e) { setErr(`Can't check the dial tag: ${e instanceof Error ? e.message : String(e)}`); return; }
    }

    const payload: Partial<CampaignInput> = {
      name, partner: form.partner.trim() || "House", status: form.status,
      start_date: form.start_date || null, end_date: form.end_date || null,
      servicing_mode: form.servicing_mode, points: pts,
      budget: Number(form.budget || 0),
      cost_per_lead_contracted: numOrNull(form.cpl),
      leads_purchased: numOrNull(form.leads_purchased) == null ? null : Math.round(Number(form.leads_purchased)),
      notes: form.notes.trim() || null,
      campaign_type: form.campaign_type,
      worked_by: form.worked_by.trim() || null,
      list_source: form.list_source.trim() || null,
      market: form.market.trim() || null,
      list_size: numOrNull(form.list_size) == null ? null : Math.round(Number(form.list_size)),
      tracking_phone: form.tracking_phone.trim() || null,
      tracking_email: form.tracking_email.trim() || null,
      attribution_tag: form.attribution_tag.trim() || null,
      utm_source: form.utm_source.trim() || null, utm_medium: form.utm_medium.trim() || null,
      utm_campaign: form.utm_campaign.trim() || null, utm_content: form.utm_content.trim() || null,
    };
    if (dialChanged) payload.dial_tag = dialTag || null;
    // Only send instantly_campaign_id when there is something to write, so a save
    // never depends on that column for campaigns that don't use it.
    const iid = form.instantly_campaign_id.trim();
    if (iid || (campaign?.instantly_campaign_id ?? null) !== null) payload.instantly_campaign_id = iid || null;

    setSaving(true);
    try {
      let c: Campaign;
      if (isNew) {
        c = await saveCampaign(null, { ...payload, channel: form.channel, spent: 0, setup_checklist: checklistForChannel(form.channel) });
        const failed: string[] = [];
        for (const r of lines) {
          try {
            await saveCampaignCost(null, {
              campaign_id: c.id, kind: r.kind, description: r.description.trim() || null, amount: rowAmount(r),
              quantity: Number(r.quantity), unit: r.unit || null, unit_cost: Number(r.unit_cost),
              incurred_on: costDate, period_end: null,
            });
          } catch (e) {
            failed.push(`${r.description}: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        if (failed.length) setErr(`Campaign created, but ${failed.length} cost line(s) didn't save — add them in Campaign setup. ${failed.join(" · ")}`);
      } else {
        c = await saveCampaign(campaign.id, payload);
      }
      setSaved(c);
      onSaved(c);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  const AutoHint = ({ k }: { k: AutoKey }) =>
    auto.has(k) ? <span className="ml-1 text-[9px] px-1 rounded bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300">auto</span>
      : <button type="button" onClick={() => resuggest(k)} className="ml-1 text-[9px] text-blue-600 dark:text-blue-400 hover:underline">re-suggest</button>;

  const tag = form.attribution_tag.trim();
  const utmC = form.utm_campaign.trim();
  const hasSavedUtm = !!(campaign?.utm_source || campaign?.utm_medium || campaign?.utm_campaign);
  const utmVisible = tracking.has("utm") || showUtm || hasSavedUtm;
  const typeChannels = meta ? [...new Set([...meta.channels, ...SELECTABLE_CHANNELS])] : SELECTABLE_CHANNELS;
  const savedLines = isNew && saved ? costRows.filter((r) => r.on).length : 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="w-full max-w-3xl max-h-[92vh] overflow-y-auto rounded-2xl bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 shadow-xl"
        onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 z-10 flex items-center justify-between gap-2 px-5 py-3 border-b border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800">
          <div>
            <h2 className="text-base font-bold text-gray-900 dark:text-white">{isNew ? "New campaign" : `Edit ${campaign.code ?? campaign.name}`}</h2>
            <p className="text-[11px] text-gray-400">Pick the type first — it pre-fills channel, team, tracking and costs. Edit anything.</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 text-lg leading-none px-2" aria-label="Close">×</button>
        </div>

        {saved && isNew ? (
          <div className="p-5 space-y-3">
            <div className="rounded-xl border border-green-300 bg-green-50 dark:bg-green-900/20 dark:border-green-800 p-4">
              <div className="text-sm text-green-800 dark:text-green-200">Created <b className="font-mono">{saved.code ?? saved.name}</b> — it shows as <b>NOT STARTED</b> on the scorecard until leads arrive.</div>
              <div className="flex flex-wrap gap-1.5 mt-2 text-[11px]">
                {saved.code && <Chip onCopy={() => copy(saved.code!, "code")} copied={copied === "code"}>code <b className="font-mono">{saved.code}</b></Chip>}
                {saved.campaign_type && <Chip>type <b>{CAMPAIGN_TYPE_META[saved.campaign_type]?.label ?? saved.campaign_type}</b></Chip>}
                {saved.worked_by && <Chip>team <b>{saved.worked_by}</b></Chip>}
                {saved.attribution_tag && <Chip onCopy={() => copy(saved.attribution_tag!, "tag")} copied={copied === "tag"}>GHL tag <b className="font-mono">{saved.attribution_tag}</b></Chip>}
                {saved.dial_tag && <Chip onCopy={() => copy(saved.dial_tag!, "dtag")} copied={copied === "dtag"}>dial tag <b className="font-mono">{saved.dial_tag}</b></Chip>}
                {saved.utm_campaign && <Chip>utm_campaign <b className="font-mono">{saved.utm_campaign}</b></Chip>}
                <Chip>{saved.setup_checklist.length} setup reminders attached</Chip>
                {savedLines > 0 && <Chip>{savedLines} cost line(s) logged</Chip>}
              </div>
            </div>
            {link && utmVisible && (
              <div className="flex items-center gap-2">
                <code className="flex-1 text-[11px] bg-gray-50 dark:bg-gray-900 rounded px-2 py-1.5 break-all text-gray-700 dark:text-gray-300">{link}</code>
                <button onClick={() => copy(link, "link2")} className="text-[11px] px-2 py-1 rounded border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200">{copied === "link2" ? "Copied ✓" : "Copy link"}</button>
              </div>
            )}
            {err && <div className="text-[11px] text-amber-700 dark:text-amber-300">{err}</div>}
            <div className="flex justify-end"><button onClick={onClose} className="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold">Done</button></div>
          </div>
        ) : (
          <div className="p-5 space-y-4">
            {/* ── Type (first) ── */}
            <Section title="Campaign type" subtitle="Lead source × who works it. Every type is judged on the same scorecard."
              right={!pickingType && meta ? <button type="button" onClick={() => setPickingType(true)} className="text-[11px] text-blue-600 dark:text-blue-400 hover:underline">Change</button> : undefined}>
              {pickingType ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {CAMPAIGN_TYPES.map((t) => {
                    const m = CAMPAIGN_TYPE_META[t];
                    const on = form.campaign_type === t;
                    return (
                      <button key={t} type="button" onClick={() => pickType(t)}
                        className={`text-left rounded-lg border p-2.5 transition ${on ? "border-blue-500 ring-1 ring-blue-500 bg-blue-50 dark:bg-blue-900/20" : "border-gray-200 dark:border-gray-700 hover:border-blue-400"}`}>
                        <div className="flex items-center gap-1.5">
                          <span className={`text-[9px] px-1 rounded font-semibold ${m.chip}`}>{m.short}</span>
                          <span className="text-xs font-semibold text-gray-800 dark:text-gray-100">{m.label}</span>
                        </div>
                        <div className="text-[10px] text-gray-500 dark:text-gray-400 mt-0.5">{m.hint}</div>
                      </button>
                    );
                  })}
                </div>
              ) : meta ? (
                <div className="flex items-start gap-2">
                  <span className={`text-[10px] px-1.5 py-0.5 rounded font-semibold ${meta.chip}`}>{meta.short}</span>
                  <div>
                    <div className="text-xs font-semibold text-gray-800 dark:text-gray-100">{meta.label}</div>
                    <div className="text-[10px] text-gray-500 dark:text-gray-400">{meta.hint}{!isNew && " Changing the type on an existing campaign only relabels it — channel and code stay."}</div>
                  </div>
                </div>
              ) : null}
            </Section>

            {(!pickingType || !isNew) && <>
            {/* ── Basics ── */}
            <Section title="Campaign">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                <label className={`col-span-2 ${labelCls}`}>Name<input autoFocus className={inputCls} value={form.name} onChange={set("name")} placeholder="e.g. Kyle's agents — CA UCC list Jan" /></label>
                <label className={labelCls}>Channel
                  <select className={inputCls} value={form.channel} onChange={set("channel")} disabled={!isNew} title={!isNew ? "Channel is fixed after create (the code is minted from it)" : undefined}>
                    {typeChannels.map((ch) => <option key={ch} value={ch}>{ch === "email" ? "Cold Email (Instantly)" : CHANNEL_META[ch]?.label ?? ch}</option>)}
                    {!typeChannels.includes(form.channel) && <option value={form.channel}>{CHANNEL_META[form.channel]?.label ?? form.channel}</option>}
                  </select>
                </label>
                <label className={labelCls}>Partner / vendor<input className={inputCls} value={form.partner} onChange={set("partner")} placeholder="House" /></label>
                <label className={labelCls}>Status
                  <select className={inputCls} value={form.status} onChange={set("status")}>{STATUSES.map((s) => <option key={s}>{s}</option>)}</select>
                </label>
                <label className={labelCls}>Start<input type="date" className={inputCls} value={form.start_date} onChange={set("start_date")} /></label>
                <label className={labelCls}>End<input type="date" className={inputCls} value={form.end_date} onChange={set("end_date")} /></label>
              </div>
            </Section>

            {/* ── Who works it / where the list came from ── */}
            <Section title="Source & team" subtitle="Who works the leads, where the list came from — what the scorecard's Compare by groups on">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                <label className={`col-span-2 ${labelCls}`}>Worked by (team)
                  <input className={inputCls} list="campaign-worked-by" value={form.worked_by} onChange={set("worked_by")} placeholder="In-house setters (PH)" />
                  <datalist id="campaign-worked-by">{WORKED_BY_SUGGESTIONS.map((w) => <option key={w} value={w} />)}</datalist>
                </label>
                <label className={labelCls}>Market (state / region)<input className={inputCls} value={form.market} onChange={set("market")} placeholder="e.g. CA, Nationwide" /></label>
                <label className={labelCls}>List size (records)<input type="number" min="0" className={inputCls} value={form.list_size} onChange={set("list_size")} placeholder="—" /></label>
                <label className={`col-span-2 md:col-span-4 ${labelCls}`}>List source / vendor
                  <input className={inputCls} value={form.list_source} onChange={set("list_source")} placeholder="e.g. UCC – CA state file · Aged MCA – <vendor> · Synergy" />
                </label>
              </div>
            </Section>

            {/* ── Money ── */}
            <Section title="Economics">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                <label className={labelCls}>Servicing mode
                  <select className={inputCls} value={form.servicing_mode} onChange={set("servicing_mode")}>
                    <option value="broker">Broker (100% of fee)</option>
                    <option value="co_broker">Co-broker (50%)</option>
                    <option value="referral">Referral (25%)</option>
                  </select>
                </label>
                <label className={labelCls}>Points<input type="number" step="0.25" className={inputCls} value={form.points} onChange={set("points")} /></label>
                <label className={labelCls}>Budget ($)<input type="number" min="0" className={inputCls} value={form.budget} onChange={set("budget")} placeholder="0" /></label>
                <label className={labelCls}>Contracted cost / lead ($)<input type="number" min="0" step="0.01" className={inputCls} value={form.cpl} onChange={set("cpl")} placeholder="—" /></label>
                <label className={labelCls}>Leads purchased<input type="number" min="0" className={inputCls} value={form.leads_purchased} onChange={set("leads_purchased")} placeholder="—" /></label>
                <label className={`col-span-2 md:col-span-3 ${labelCls}`}>Notes<input className={inputCls} value={form.notes} onChange={set("notes")} placeholder="Offer, list, audience, anything you'll want to remember" /></label>
              </div>
              <p className="text-[10px] text-gray-400 mt-1">Points default <b>8</b>. Bitty pays a buy/sell spread, not points — set the spread-equivalent on the deal.</p>
            </Section>

            {/* ── Tracking ── */}
            <Section title="Tracking" subtitle="How a lead gets marked as this campaign's">
              <div className="flex flex-wrap items-center gap-1 text-[11px] rounded-lg bg-blue-50 dark:bg-blue-900/20 px-2.5 py-2 text-gray-700 dark:text-gray-200">
                <span className="font-semibold mr-1">Attribution:</span>
                {tracking.has("instantly_id") && <><Step on={!!form.instantly_campaign_id.trim()}>Instantly ID</Step><span className="text-gray-400">→</span></>}
                <Step on={!!tag}>GHL tag {tag ? <b className="font-mono">{tag}</b> : "—"}</Step>
                {tracking.has("dial_tag") && <><span className="text-gray-400">→</span><Step on={!!form.dial_tag.trim()}>dial tag {form.dial_tag.trim() ? <b className="font-mono">{normalizeDialTag(form.dial_tag)}</b> : "—"}</Step></>}
                {utmVisible && <><span className="text-gray-400">→</span><Step on={!!utmC}>utm_campaign {utmC ? <b className="font-mono">{utmC}</b> : "—"}</Step></>}
                <span className="text-gray-400">→</span>
                <span className="px-1.5 py-0.5 rounded bg-white/70 dark:bg-gray-900/40">this campaign</span>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mt-2">
                <label className={`col-span-2 ${labelCls}`}>Attribution tag (GHL)<AutoHint k="attribution_tag" />
                  <input className={`${inputCls} font-mono`} value={form.attribution_tag} onChange={set("attribution_tag")} placeholder="cmp-…" />
                </label>
                {tracking.has("dial_tag") && (
                  <label className={`col-span-2 ${labelCls}`}>Dial tag (Lead Machine → GHL)<AutoHint k="dial_tag" />
                    <input className={`${inputCls} font-mono`} value={form.dial_tag} onChange={set("dial_tag")} placeholder="dial-<list>-<mmdd>" />
                    <span className="block text-[10px] text-gray-400 mt-0.5">The one tag that joins the pushed list to this campaign. Checked for collisions on save.</span>
                  </label>
                )}
                {tracking.has("instantly_id") && (
                  <label className={`col-span-2 ${labelCls}`}>Instantly campaign ID
                    <input className={`${inputCls} font-mono`} value={form.instantly_campaign_id} onChange={set("instantly_campaign_id")} placeholder="paste from Instantly → campaign URL / settings" />
                    <span className="block text-[10px] text-gray-400 mt-0.5">Paste the campaign ID from Instantly so replies attribute here.</span>
                  </label>
                )}
                {tracking.has("tracking_phone") && (
                  <label className={`col-span-2 ${labelCls}`}>Tracking phone (dedicated GHL number)
                    <input className={`${inputCls} font-mono`} value={form.tracking_phone} onChange={set("tracking_phone")} placeholder="+1…" />
                    <span className="block text-[10px] text-gray-400 mt-0.5">The number the vendor / telemarketers transfer to — inbound calls on it attribute here.</span>
                  </label>
                )}
                {tracking.has("tracking_email") && (
                  <label className={`col-span-2 ${labelCls}`}>Tracking email (inbound alias)
                    <input className={`${inputCls} font-mono`} value={form.tracking_email} onChange={set("tracking_email")} placeholder="leads+vendor@…" />
                    <span className="block text-[10px] text-gray-400 mt-0.5">The address the vendor emails real-time leads to — they attribute here.</span>
                  </label>
                )}
              </div>

              {utmVisible ? (
                <>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mt-2">
                    <label className={labelCls}>utm_source<AutoHint k="utm_source" /><input className={`${inputCls} font-mono`} value={form.utm_source} onChange={set("utm_source")} /></label>
                    <label className={labelCls}>utm_medium<AutoHint k="utm_medium" /><input className={`${inputCls} font-mono`} value={form.utm_medium} onChange={set("utm_medium")} /></label>
                    <label className={labelCls}>utm_campaign<AutoHint k="utm_campaign" /><input className={`${inputCls} font-mono`} value={form.utm_campaign} onChange={set("utm_campaign")} /></label>
                    <label className={labelCls}>utm_content<input className={`${inputCls} font-mono`} value={form.utm_content} onChange={set("utm_content")} placeholder="variant-a" /></label>
                  </div>
                  <label className={`block mt-2 ${labelCls}`}>Landing URL<input className={inputCls} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} /></label>
                  <div className="flex items-center gap-2 mt-1">
                    <code className="flex-1 text-[11px] bg-gray-50 dark:bg-gray-900 rounded px-2 py-1.5 break-all text-gray-700 dark:text-gray-300">{link || "enter a valid URL"}</code>
                    {link && (
                      <button type="button" onClick={() => copy(link, "link")}
                        className={`text-[11px] px-2 py-1 rounded border ${copied === "link" ? "border-green-500 text-green-700 dark:text-green-300" : "border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200"}`}>
                        {copied === "link" ? "Copied ✓" : "Copy"}
                      </button>
                    )}
                  </div>
                  <p className="text-[10px] text-gray-400 mt-1">The scorecard counts a deal by its campaign (deals.campaign_id). UTMs on a link resolve to this campaign at intake.</p>
                </>
              ) : (
                <button type="button" onClick={() => setShowUtm(true)} className="mt-2 text-[11px] text-blue-600 dark:text-blue-400 hover:underline">+ UTMs / tagged link</button>
              )}
            </Section>

            {/* ── Cost template (create only) ── */}
            {isNew && (
              <Section title="First cost lines" subtitle="Pre-filled from the type — rates are editable defaults. More lines later in Campaign setup."
                right={costRows.length > 0 ? <span className="text-[11px] font-semibold text-gray-700 dark:text-gray-200">{costTotal.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 })}</span> : undefined}>
                {costRows.length === 0 ? (
                  <p className="text-[10px] text-gray-400">No cost template for this type. No cost = the scorecard shows "no cost" until you add lines in Campaign setup.</p>
                ) : (
                  <>
                    <table className="w-full text-[11px]">
                      <thead className="text-gray-400 text-left"><tr><th className="p-1 w-6" /><th className="p-1">Kind</th><th className="p-1">Description</th><th className="p-1">Quantity</th><th className="p-1">Unit cost ($)</th><th className="p-1 text-right">Amount</th></tr></thead>
                      <tbody>
                        {costRows.map((r, i) => {
                          const a = rowAmount(r);
                          return (
                            <tr key={r.key} className={`border-t border-gray-100 dark:border-gray-700 ${r.on ? "" : "opacity-50"}`}>
                              <td className="p-1"><input type="checkbox" checked={r.on} onChange={(e) => setCost(i, { on: e.target.checked })} aria-label={`Log ${r.description}`} /></td>
                              <td className="p-1 whitespace-nowrap">{COST_KIND_LABEL[r.kind]}</td>
                              <td className="p-1"><input className={inputCls} value={r.description} onChange={(e) => setCost(i, { description: e.target.value })} /></td>
                              <td className="p-1"><input type="number" min="0" className={inputCls} value={r.quantity} onChange={(e) => setCost(i, { quantity: e.target.value })} placeholder={r.qtyHint} title={`${r.qtyHint} (${r.unit})`} /></td>
                              <td className="p-1"><input type="number" min="0" step="0.01" className={inputCls} value={r.unit_cost} onChange={(e) => setCost(i, { unit_cost: e.target.value })} placeholder={`$ / ${r.unit}`} /></td>
                              <td className="p-1 text-right tabular-nums font-semibold">{Number.isFinite(a) && a > 0 ? a.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }) : "—"}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    <div className="flex items-center gap-2 mt-1.5">
                      <label className={`${labelCls} flex items-center gap-1.5`}>Incurred on<input type="date" className={`${inputCls} w-auto mt-0`} value={costDate} onChange={(e) => setCostDate(e.target.value)} /></label>
                      <span className="text-[10px] text-gray-400">Quantity × unit cost. Untick a line to skip it.</span>
                    </div>
                  </>
                )}
              </Section>
            )}

            {isNew && (
              <p className="text-[10px] text-gray-400">On create: a code is minted (e.g. <span className="font-mono">{CHANNEL_META[form.channel]?.short ?? "OTH"}-…-2026-00x</span>) and <b>{checklistForChannel(form.channel).length}</b> {CHANNEL_META[form.channel]?.label ?? form.channel} setup reminders are attached.</p>
            )}
            </>}

            {err && <div className="text-[11px] text-red-600 dark:text-red-400">{err}</div>}
            <div className="flex items-center justify-end gap-2 pt-1">
              <button onClick={onClose} className="px-3 py-1.5 rounded-lg text-xs text-gray-600 dark:text-gray-300">Cancel</button>
              <button onClick={save} disabled={saving || !form.campaign_type} className="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold disabled:opacity-50">
                {saving ? "Saving…" : isNew ? "Create campaign" : "Save changes"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Section({ title, subtitle, right, children }: { title: string; subtitle?: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-gray-200 dark:border-gray-700 p-3">
      <div className="flex items-start justify-between gap-2 mb-2">
        <div>
          <div className="text-xs font-bold text-gray-800 dark:text-gray-100">{title}</div>
          {subtitle && <div className="text-[10px] text-gray-400">{subtitle}</div>}
        </div>
        {right}
      </div>
      {children}
    </div>
  );
}

function Step({ on, children }: { on: boolean; children: React.ReactNode }) {
  return (
    <span className={`px-1.5 py-0.5 rounded ${on ? "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200" : "bg-gray-100 text-gray-400 dark:bg-gray-700 dark:text-gray-400"}`}>
      {on ? "✓ " : ""}{children}
    </span>
  );
}

function Chip({ children, onCopy, copied }: { children: React.ReactNode; onCopy?: () => void; copied?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white dark:bg-gray-900 border border-green-200 dark:border-green-800 text-gray-700 dark:text-gray-200">
      {children}
      {onCopy && <button type="button" onClick={onCopy} className="text-blue-600 dark:text-blue-400 text-[10px]">{copied ? "copied ✓" : "copy"}</button>}
    </span>
  );
}
