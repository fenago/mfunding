// staff-alert-email: emails STAFF when a merchant sends documents, signs, replies, or
// calls and nobody picks up. Reads staff_alert_outbox (migration 20270101a) and sends
// everything due as ONE email, so a busy minute can never become a flood.
//
// Recipients come only from platform_settings.staff_alert_emails {enabled,to,cc}.
// Nothing in the request or the outbox can choose who is emailed.
//
// Auth: cron-only. verify_jwt = false; gated by the shared secret, like ghl-doc-sweep.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { corsHeaders, getGhlConfig, sendEmailToContact, serviceClient, upsertContact } from "../_shared/ghl.ts";
import { type AlertItem, buildAlertEmail } from "../_shared/staffAlerts.ts";

const MAX_ATTEMPTS = 5;
const SITE = "https://mfunding.net";
const DOC_LABEL: Record<string, string> = {
  bank_statement: "Bank statement", voided_check: "Voided check", application: "Application", id: "ID",
};

interface OutboxRow {
  id: string; kind: string; notification_id: string | null; deal_id: string | null; customer_id: string | null;
  ghl_contact_id: string | null; title: string; detail: string | null; event_at: string; attempts: number;
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const db = serviceClient();
  const url = new URL(req.url);
  const provided = url.searchParams.get("secret") ?? req.headers.get("x-ghl-secret") ?? "";
  const { data: gc } = await db.rpc("get_ghl_config");
  const expected = (gc?.webhook_secret as string | undefined) ?? Deno.env.get("GHL_WEBHOOK_SECRET") ?? "";
  if (!expected || provided !== expected) return json({ error: "forbidden" }, 403);

  const { data: setting, error: settingErr } = await db.from("platform_settings")
    .select("value").eq("key", "staff_alert_emails").maybeSingle();
  if (settingErr) return json({ ok: false, error: `settings unreadable: ${settingErr.message}` }, 500);
  const cfgv = (setting?.value ?? {}) as { enabled?: boolean; to?: string | null; cc?: string[] };
  // Left pending on purpose: switching it on delivers what was waiting.
  if (!cfgv.enabled || !cfgv.to) return json({ ok: true, sent: 0, reason: "off or no recipient" });

  const { data: claimed, error: claimErr } = await db.rpc("claim_staff_alerts", { p_limit: 25 });
  if (claimErr) return json({ ok: false, error: `claim failed: ${claimErr.message}` }, 500);
  const rows = (claimed ?? []) as OutboxRow[];
  if (!rows.length) return json({ ok: true, sent: 0 });

  const settle = async (ids: string[], patch: Record<string, unknown>) => {
    if (!ids.length) return;
    const { error } = await db.from("staff_alert_outbox").update(patch).in("id", ids);
    if (error) console.error("[staff-alert-email] could not record outcome:", error.message);
  };

  const toSend: OutboxRow[] = [];
  const skipped: string[] = [];
  let messageId: string | null = null;
  try {
    const items: AlertItem[] = [];
    for (const r of rows) {
      let business: string | null = null, dealNumber: string | null = null, owner: string | null = null;
      if (r.deal_id) {
        const { data: d, error } = await db.from("deals")
          .select("deal_number, assigned_closer_id, customer:customers!customer_id(business_name, first_name, last_name)")
          .eq("id", r.deal_id).maybeSingle();
        if (error) throw new Error(`deal read failed: ${error.message}`);
        const c = d?.customer as unknown as { business_name?: string; first_name?: string; last_name?: string } | null;
        business = c?.business_name?.trim() || [c?.first_name, c?.last_name].filter(Boolean).join(" ").trim() || null;
        dealNumber = (d?.deal_number as string | null) ?? null;
        if (d?.assigned_closer_id) {
          const { data: p } = await db.from("profiles").select("first_name").eq("id", d.assigned_closer_id).maybeSingle();
          owner = (p?.first_name as string | null) ?? null;
        }
      }

      let files: string[] = [];
      if (r.kind === "documents" && r.customer_id) {
        // Same 10-minute bucket the notification rolled up.
        const start = Math.floor(Date.parse(r.event_at) / 600_000) * 600_000;
        const { data: docs, error } = await db.from("customer_documents")
          .select("document_type, filename").eq("customer_id", r.customer_id)
          .gte("created_at", new Date(start).toISOString()).lt("created_at", new Date(start + 600_000).toISOString())
          .order("created_at");
        if (error) throw new Error(`documents read failed: ${error.message}`);
        // The signed application is filed as a document too; the signature alert says it.
        if (docs?.length && docs.every((d) => d.document_type === "application")) {
          const { count } = await db.from("staff_alert_outbox").select("id", { count: "exact", head: true })
            .eq("deal_id", r.deal_id ?? "").eq("kind", "merchant_signed")
            .gte("event_at", new Date(start - 3_600_000).toISOString());
          if (count) { skipped.push(r.id); continue; }
        }
        files = (docs ?? []).map((d) => `${DOC_LABEL[String(d.document_type)] ?? "Document"}: ${d.filename}`);
      }

      items.push({
        kind: r.kind, title: r.title, detail: r.detail, eventAt: r.event_at, business, dealNumber, owner, files,
        link: r.kind === "missed_call" && r.ghl_contact_id
          ? `https://app.vibereach.io/v2/location/${gc?.location_id ?? "t7NmVR4WCy927j4Zon4b"}/contacts/detail/${r.ghl_contact_id}`
          : `${SITE}/admin/deals/${r.deal_id}`,
      });
      toSend.push(r);
    }

    if (items.length) {
      const cfg = await getGhlConfig(db);
      const up = await upsertContact(cfg, { email: cfgv.to, tags: ["internal-alerts"], source: "Staff Alert" });
      const contactId = up.data?.contact?.id;
      if (!contactId) throw new Error(up.error || "no contact id for the alert recipient");
      const mail = buildAlertEmail(items);
      const sent = await sendEmailToContact(cfg, contactId, mail.subject, mail.html, { text: mail.text, emailCc: cfgv.cc ?? [] });
      if (!sent.ok) throw new Error(sent.error || `send failed (${sent.status})`);
      messageId = sent.data?.messageId ?? null;
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[staff-alert-email] send failed:", msg);
    for (const r of rows) {
      const dead = r.attempts >= MAX_ATTEMPTS;
      await settle([r.id], {
        status: dead ? "failed" : "pending", last_error: msg.slice(0, 500),
        due_at: new Date(Date.now() + r.attempts * 120_000).toISOString(),
      });
    }
    return json({ ok: false, error: msg }, 500);
  }
  await settle(toSend.map((r) => r.id), {
    status: "sent", sent_at: new Date().toISOString(), ghl_message_id: messageId, last_error: null,
  });
  await settle(skipped, { status: "skipped", last_error: "covered by the signature alert" });
  return json({ ok: true, sent: toSend.length, skipped: skipped.length, message_id: messageId });
});
