// Documents on file for a deal or merchant — names, types and review status only.
//
// MIRRORS the customer_documents read used across the app (e.g.
// src/components/admin/FunderResponsesBoard.tsx: id, filename, document_type,
// created_at by customer_id, newest first) and the Doc Review queue's status
// vocabulary (pending / approved / rejected). A REJECTED document is excluded
// from underwriting and from funder submissions.
//
// NEVER returned: storage paths, file contents, extracted statement text, the
// classification payload, or content hashes.
import type { AskTool } from "../types.ts";
import { businessOf, countBy, dealHref, limitOf, LIST_CAP, ok, redactMerchant, resolveDealIds, type Row, str, unreadable, uuid } from "./_lib.ts";

export const documentTools: AskTool[] = [
  {
    name: "documents_on_file",
    statusLabel: "Checking documents on file",
    description:
      "Which documents are on file for a deal's merchant: file name, document type (bank_statement, application, id, voided_check, other…), review status (pending / approved / rejected), upload date, and counts by type and status. " +
      "Find the merchant by deal number, deal id or business/owner name. It does not read what is inside a document.",
    input_schema: {
      type: "object",
      properties: {
        deal_number: { type: "string" },
        deal_id: { type: "string" },
        business_name: { type: "string" },
        document_type: { type: "string", description: "Only this type, e.g. bank_statement." },
        limit: { type: "integer", description: `Files to list (default 40, max ${LIST_CAP}).` },
      },
    },
    async run(db, input) {
      const r = await resolveDealIds(db, input);
      if (r.error) return unreadable(r.error.startsWith("give one") ? r.error : `Could not look up the deal: ${r.error}`);
      if (r.ids.length === 0) return ok({ found: false }, `No deal found by ${r.how}. The lookup ran and matched nothing.`);
      const { data: deals, error } = await db.from("deals").select("id,deal_number,status,customer_id,created_at,customer:customers!customer_id(business_name,first_name,last_name)").in("id", r.ids.slice(0, 20)).order("created_at", { ascending: false });
      if (error) return unreadable(`Could not read the deal: ${error.message}`);
      const ds = (deals ?? []) as unknown as Row[];
      const custIds = [...new Set(ds.map((d) => d.customer_id).filter(Boolean))] as string[];
      if (custIds.length > 1 && !uuid(input.deal_id)) {
        const matches = ds.map((d) => ({ deal_number: d.deal_number, business: businessOf(d.customer as Row), status: d.status, href: dealHref(d.id) }));
        return ok({ found: true, multiple_matches: true, matches }, `${custIds.length} different merchants match ${r.how}. Ask again with one deal_number.`,
          { sources: matches.map((m) => ({ label: `${m.deal_number} · ${m.business}`, href: m.href })) });
      }
      const d = ds[0];
      if (!d?.customer_id) return unreadable(`Deal ${d?.deal_number ?? r.ids[0]} has no merchant record attached, so its documents cannot be located.`);
      const limit = limitOf(input.limit, 40);
      const docType = str(input.document_type);
      let q = db.from("customer_documents").select("filename,document_type,status,created_at,reviewed_at,review_notes,file_size,mime_type", { count: "exact" }).eq("customer_id", d.customer_id);
      if (docType) q = q.eq("document_type", docType);
      const res = await q.order("created_at", { ascending: false }).range(0, 999);
      if (res.error) return unreadable(`Could not read customer_documents: ${res.error.message}`);
      const all = (res.data ?? []) as Row[];
      const total = res.count ?? all.length;
      if (total > all.length) return unreadable(`This merchant has ${total} documents, more than the ${all.length} read in one page; counts would be short.`);
      const business = businessOf(d.customer as Row);
      const files = all.slice(0, limit).map((x) => ({
        filename: redactMerchant(x.filename, 160), document_type: x.document_type, status: x.status, uploaded_at: x.created_at,
        reviewed_at: x.reviewed_at, review_notes: redactMerchant(x.review_notes, 200), size_kb: x.file_size ? Math.round(x.file_size / 1024) : null, mime_type: x.mime_type,
      }));
      return ok(
        {
          found: true, deal_number: d.deal_number, business, deal_status: d.status,
          total_documents: total, by_type: countBy(all, "document_type"), by_status: countBy(all, "status"),
          by_type_and_status: countBy(all, (x) => `${x.document_type} / ${x.status}`),
          newest_upload_at: all[0]?.created_at ?? null, returned: files.length, documents: files,
          note: "Rejected documents are held out of underwriting and funder submissions.",
        },
        `customer_documents for ${business} (deal ${d.deal_number}, found by ${r.how})${docType ? `, document_type = ${docType}` : ""}: ${total} documents (all read), ${files.length} listed newest first. ` +
          `Documents are filed against the merchant, so they are shared by all of that merchant's deals.` +
          (total === 0 ? " The read succeeded and nothing is on file." : ""),
        { sources: [{ label: `${d.deal_number} · ${business}`, href: dealHref(d.id) }, { label: "Doc Review", href: "/admin/documents" }], truncated: files.length < total },
      );
    },
  },
];
