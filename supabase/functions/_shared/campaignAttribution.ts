// campaignAttribution — the edge-side half of campaign attribution.
//
// A campaign claims a lead through ONE resolver, public.resolve_campaign_id()
// (migration 20261229j_campaign_attribution_keys.sql). Match order:
//   Instantly campaign id → attribution_tag → dial_tag → campaign code (all from
//   the tags the caller holds) → utm_campaign (+ utm_source when both sides
//   carry one). NULL when nothing matches.
//
// Rules every caller follows:
//   • Only ever fill a deal.campaign_id that would otherwise be NULL — never
//     override an attribution another path already made.
//   • Attribution is analytics. A failed resolve never fails an intake: the
//     error comes back as a value and the deal is created unattributed (the
//     deals_attribute_dial_campaign trigger still gets its chance).
//   • Read only what the inbound event already carries. No GHL reads are made
//     here (200k/day location cap; push architecture).

// deno-lint-ignore no-explicit-any
type RpcDb = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: any; error: { message: string } | null }> };

export interface AttributionInput {
  utmCampaign?: string | null;
  utmSource?: string | null;
  tags?: string[] | null;
  instantlyCampaignId?: string | null;
}

const clean = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s : null;
};

/**
 * Tags as GHL actually sends them: the workflow webhook gives a COMMA-SEPARATED
 * STRING ("real-time,synergy,merchant" — verified on ghl_webhook_events), the
 * contacts API an array. Accept both; lowercase, trimmed, de-duplicated.
 */
export function parseTags(...sources: unknown[]): string[] {
  const out = new Set<string>();
  for (const v of sources) {
    const parts = Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : [];
    for (const p of parts) {
      const t = clean(p)?.toLowerCase();
      if (t) out.add(t);
    }
  }
  return [...out];
}

/**
 * The contact's tags as a GHL webhook payload carries them, or NULL when the
 * payload genuinely has none to give.
 *
 * Observed on ghl_webhook_events (2026-12-29, 657,346 opportunity events):
 * top-level `tags` is a comma-separated STRING on every row that has the key
 * (including 58 empty strings — a contact with no tags), absent on 5 rows, and
 * `contact.tags` was never present. The native contact object (and the contacts
 * API) use an array, so that is accepted too.
 *
 * `[]` (key present, nothing in it) and `null` (key absent) are different
 * answers: [] means "this contact has no tags", null means "the payload didn't
 * say" — only the latter justifies a GHL read to find out.
 */
export function payloadTags(evt: unknown): string[] | null {
  if (!evt || typeof evt !== "object") return null;
  const e = evt as Record<string, unknown>;
  const c = (e.contact && typeof e.contact === "object" ? e.contact : {}) as Record<string, unknown>;
  const present = [e.tags, c.tags].filter((v) => typeof v === "string" || Array.isArray(v));
  return present.length ? parseTags(...present) : null;
}

/**
 * UTMs from a GHL attribution object (contact.attributionSource /
 * contact.lastAttributionSource). Observed on real rows: camelCase utmSource /
 * utmMedium / utmContent and the landing `url`, whose query string carries
 * utm_campaign. A camelCase utmCampaign (or `campaign`) is read when present but
 * was NOT seen on any stored row, so the url is the carrier relied on.
 */
export function utmFromGhlAttribution(a: unknown): { utmCampaign: string | null; utmSource: string | null } {
  if (!a || typeof a !== "object") return { utmCampaign: null, utmSource: null };
  const o = a as Record<string, unknown>;
  let utmCampaign = clean(o.utmCampaign) ?? clean(o.campaign);
  let utmSource = clean(o.utmSource);
  const url = clean(o.url);
  if (url && (!utmCampaign || !utmSource)) {
    try {
      const q = new URL(url).searchParams;
      utmCampaign = utmCampaign ?? clean(q.get("utm_campaign"));
      utmSource = utmSource ?? clean(q.get("utm_source"));
    } catch { /* not a URL — nothing to read */ }
  }
  return { utmCampaign, utmSource };
}

/**
 * The start-application form sends ONE campaign field (src/lib/startApplication.ts
 * composeCampaign): "<campaign or utm_campaign> | utm <source>/<medium>/<content>",
 * missing parts written "-". Split it back apart.
 */
export function parseStartCampaign(s: string | null | undefined): { campaign: string | null; utmSource: string | null } {
  const raw = clean(s);
  if (!raw) return { campaign: null, utmSource: null };
  const segs = raw.split(" | ").map((x) => x.trim());
  let campaign: string | null = null;
  let utmSource: string | null = null;
  for (const seg of segs) {
    if (/^utm\s/i.test(seg)) {
      const src = clean(seg.replace(/^utm\s+/i, "").split("/")[0]);
      utmSource = src && src !== "-" ? src : null;
    } else if (!campaign) {
      campaign = clean(seg);
    }
  }
  return { campaign, utmSource };
}

/** Calls resolve_campaign_id. Never throws: an error is returned, not raised. */
export async function resolveCampaignId(db: RpcDb, input: AttributionInput): Promise<{ id: string | null; error: string | null }> {
  const tags = parseTags(input.tags ?? []);
  const args = {
    p_utm_campaign: clean(input.utmCampaign),
    p_utm_source: clean(input.utmSource),
    p_tags: tags.length ? tags : null,
    p_instantly_campaign_id: clean(input.instantlyCampaignId),
  };
  if (!args.p_utm_campaign && !args.p_tags && !args.p_instantly_campaign_id) return { id: null, error: null };
  try {
    const { data, error } = await db.rpc("resolve_campaign_id", args);
    if (error) return { id: null, error: error.message };
    return { id: typeof data === "string" && data ? data : null, error: null };
  } catch (e) {
    return { id: null, error: e instanceof Error ? e.message : String(e) };
  }
}
