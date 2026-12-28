// ─────────────── MarketplacesPanel — Loanable and Elite Funders on a line ───────────────
//
// Where the two marketplaces fit: AFTER a line's direct funders and AFTER 1 West,
// in their own clearly separate position. Rendered on the Product Lines page (per
// line) and on the Funder Cheat Sheet (per product tab).
//
// LIVE comes from platform_settings.marketplaces_live, never from code. Until the
// setting says so a marketplace reads "being set up — not available for
// submissions yet" and nothing more about why: funder paper state is not
// team-facing (owner rule). A setting that could not be READ shows nobody as live
// and says the read failed — that is not the same answer as "nobody is live".
//
// Every figure is the company's own printed figure from marketplaceCatalog.ts;
// what a company does not print reads "not published". Class names are prefixed
// `mkp-` so this file's <style> can never collide with a Tailwind utility.
import { useEffect, useState } from "react";
import {
  MARKETPLACES,
  NOT_LIVE_WORDING,
  NOT_OFFERED_WORDING,
  NOT_PUBLISHED,
  ONE_MARKETPLACE_AT_A_TIME,
  ONE_WEST_ROUTING_LINE,
  isMarketplaceLive,
  type Marketplace,
  type MarketplaceKind,
  type MarketplaceProduct,
  type MarketplacesLiveRead,
} from "@/components/admin/products/marketplaceCatalog";
import { loadMarketplacesLive, todayISO } from "@/lib/marketplacesLiveClient";

const CSS = `
.mkp{margin:14px 0 0;border:1px dashed var(--line,#cbd5e1);border-radius:12px;padding:12px 14px;background:var(--panel,#fff);color:var(--ink,#0f172a);font-size:13px;line-height:1.5}
.mkp-eyebrow{font-size:11px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--ink-soft,#475569)}
.mkp-lead{margin:4px 0 0}
.mkp-routes{margin:8px 0 0;padding:0 0 0 18px}
.mkp-routes li{margin:2px 0}
.mkp-flag{margin:10px 0 0;padding:8px 10px;border-radius:8px;border:1px solid var(--c,#b7791f);background:var(--c-bg,#faf1dd);color:var(--ink,#0f172a);font-weight:600}
.mkp-card{margin:12px 0 0;padding:10px 12px;border:1px solid var(--line,#e2e8f0);border-radius:10px}
.mkp-name{font-size:15px;font-weight:800}
.mkp-badge{display:inline-block;margin-left:8px;padding:1px 9px;border-radius:999px;font-size:11px;font-weight:800;letter-spacing:.03em;vertical-align:2px}
.mkp-badge.mkp-setup{background:var(--c-bg,#faf1dd);color:var(--c,#b7791f);border:1px solid var(--c,#b7791f)}
.mkp-badge.mkp-live{background:var(--a-bg,#dcfce7);color:var(--a,#166534);border:1px solid var(--a,#22c55e)}
.mkp-route{margin:4px 0 0;font-weight:600}
.mkp-scroll{overflow-x:auto;margin:8px 0 0}
.mkp-table{width:100%;border-collapse:collapse;font-size:12px}
.mkp-table th{text-align:left;font-weight:700;color:var(--ink-soft,#475569);padding:4px 8px 4px 0;border-bottom:1px solid var(--line,#e2e8f0);vertical-align:bottom}
.mkp-table td{padding:4px 8px 4px 0;border-bottom:1px solid var(--line-soft,#f1f5f9);vertical-align:top}
.mkp-ours{display:block;color:var(--ink-soft,#475569);font-size:11px}
.mkp-unk{color:var(--c,#b7791f);font-style:italic}
.mkp-more{margin:8px 0 0}
.mkp-more summary{cursor:pointer;font-weight:700}
.mkp-dl{margin:6px 0 0;display:grid;grid-template-columns:minmax(120px,190px) 1fr;gap:4px 12px}
.mkp-dl dt{font-weight:700}
.mkp-dl dd{margin:0}
.mkp-caution{margin:8px 0 0;padding:6px 10px;border-radius:8px;border:1px solid var(--d,#c0433d);background:var(--d-bg,#fae8e7);color:var(--ink,#0f172a);font-weight:600}
.mkp-none{margin:6px 0 0;color:var(--ink-soft,#475569)}
`;

const unk = (text: string) => <span className="mkp-unk">{text}</span>;

function ProductRow({ m, p }: { m: Marketplace; p: MarketplaceProduct }) {
  return (
    <tr>
      <td>
        <b>{p.name}</b>
        {/* What WE call it — an advance is never a "loan" in our words. */}
        {p.ourName.toLowerCase() !== p.name.toLowerCase() && <span className="mkp-ours">we call it: {p.ourName}</span>}
      </td>
      <td>{(p.amount ?? m.range).text}</td>
      <td>{p.minCredit === null ? unk(NOT_PUBLISHED) : p.minCredit === "n/a" ? "N/A (as printed)" : p.minCredit}</td>
      <td>{p.minRevenue ? p.minRevenue.text : unk(NOT_PUBLISHED)}</td>
      <td>{p.minMonthsInBusiness === null ? unk(NOT_PUBLISHED) : `${p.minMonthsInBusiness} months`}</td>
      <td>{p.term === NOT_PUBLISHED ? unk(NOT_PUBLISHED) : p.term}</td>
      <td>{p.closeTime === NOT_PUBLISHED ? unk(NOT_PUBLISHED) : p.closeTime}</td>
      <td>{p.payment === NOT_PUBLISHED ? unk(NOT_PUBLISHED) : p.payment}</td>
      <td>{/^not /.test(p.commissionPrinted) ? unk(p.commissionPrinted) : p.commissionPrinted}</td>
      <td>
        {p.docs ? (
          <>
            {p.docs.map((d) => d.ours).join(" · ")}
            <span className="mkp-ours">
              {m.name} prints: {p.docs.map((d) => `“${d.printed}”`).join(", ")}
            </span>
          </>
        ) : p.docsCount !== null ? (
          <>
            {p.docsCount} documents <span className="mkp-ours">checklist not on file</span>
          </>
        ) : (
          unk(NOT_PUBLISHED)
        )}
      </td>
    </tr>
  );
}

function Card({ m, products, live }: { m: Marketplace; products: MarketplaceProduct[]; live: boolean }) {
  const notOffered = m.products.filter((p) => p.offer === "not_offered");
  const unplaced = m.products.filter((p) => p.offer === "offered" && p.lines.length === 0);
  return (
    <div className="mkp-card">
      <div>
        <span className="mkp-name">{m.name}</span>
        <span className={`mkp-badge ${live ? "mkp-live" : "mkp-setup"}`}>{live ? "Live" : NOT_LIVE_WORDING.replace(/^./, (c) => c.toUpperCase())}</span>
      </div>
      <p className="mkp-route">{m.routing}</p>
      {m.cautions.map((c) => (
        <p className="mkp-caution" key={c}>
          {c}
        </p>
      ))}
      <div className="mkp-scroll">
        <table className="mkp-table">
          <thead>
            <tr>
              <th>Product (as {m.name} names it)</th>
              <th>Range</th>
              <th>Min credit</th>
              <th>Min revenue</th>
              <th>Time in business</th>
              <th>Term</th>
              <th>Close time</th>
              <th>Payment</th>
              <th>{m.commissionLabel}</th>
              <th>Documents</th>
            </tr>
          </thead>
          <tbody>
            {products.map((p) => (
              <ProductRow key={p.id} m={m} p={p} />
            ))}
          </tbody>
        </table>
      </div>
      {products.some((p) => p.conditions.length > 0) && (
        <p className="mkp-none">
          {products
            .filter((p) => p.conditions.length > 0)
            .map((p) => `${p.name}: ${p.conditions.join("; ")}`)
            .join(" · ")}
        </p>
      )}
      <details className="mkp-more">
        <summary>How a deal is sent, how we are paid, who works the merchant</summary>
        <dl className="mkp-dl">
          <dt>Status</dt>
          <dd>{live ? "Live — it can be offered after the direct funders and after 1 West." : `${m.name} is ${NOT_LIVE_WORDING}. Do not send a file and do not promise it to a merchant.`}</dd>
          <dt>How a deal is sent</dt>
          <dd>{m.howSent.join(" ")}</dd>
          <dt>How we are paid</dt>
          <dd>{m.howPaid}</dd>
          <dt>Who works the merchant</dt>
          <dd>{m.whoWorksMerchant}</dd>
          <dt>Merchant minimums</dt>
          <dd>{m.merchantMinimums}</dd>
          <dt>Lenders</dt>
          <dd>{m.lenders}</dd>
          {unplaced.length > 0 && (
            <>
              <dt>Also named</dt>
              <dd>{unplaced.map((p) => `${p.name} (${p.ourName})`).join(" · ")} — listed by {m.name}; not placed here.</dd>
            </>
          )}
          {notOffered.length > 0 && (
            <>
              <dt>{NOT_OFFERED_WORDING.replace(/^./, (c) => c.toUpperCase())}</dt>
              <dd>
                {notOffered.map((p) => p.name).join(" · ")} — {m.name} lists {notOffered.length === 1 ? "it" : "them"}; we do not offer {notOffered.length === 1 ? "it" : "them"}. Never submit, never quote.
              </dd>
            </>
          )}
          <dt>Source</dt>
          <dd>{m.source}. Every figure is {m.name}'s own; none is confirmed by a person there.</dd>
        </dl>
      </details>
    </div>
  );
}

/**
 * `lineId` — one of OUR product lines (Product Lines page).
 * `kinds` — product kinds (cheat-sheet tab). Give one or the other.
 */
export function MarketplacesPanel({ lineId, kinds }: { lineId?: string; kinds?: MarketplaceKind[] }) {
  // Until the read lands nobody is live — and that is shown as "checking", not as an answer.
  const [read, setRead] = useState<MarketplacesLiveRead | null>(null);
  useEffect(() => {
    let cancelled = false;
    void loadMarketplacesLive().then((r) => {
      if (!cancelled) setRead(r);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const rows = MARKETPLACES.map((m) => ({
    m,
    products: m.products.filter((p) => p.offer === "offered" && (lineId ? (p.lines as string[]).includes(lineId) : !!p.kind && (kinds ?? []).includes(p.kind))),
  })).filter((x) => x.products.length > 0);
  if (!rows.length) return null;
  const today = todayISO();

  return (
    <section className="mkp" aria-label="Marketplaces">
      <style>{CSS}</style>
      <p className="mkp-eyebrow">Marketplaces — after the direct funders, and after 1 West</p>
      <p className="mkp-lead">
        A marketplace shows one file to many lenders. These never go ahead of a direct funder or of 1 West. <b>{ONE_MARKETPLACE_AT_A_TIME}</b>
      </p>
      <ul className="mkp-routes">
        <li>{ONE_WEST_ROUTING_LINE}</li>
        {rows.map(({ m }) => (
          <li key={m.id}>{m.routing}</li>
        ))}
      </ul>
      {read === null && <p className="mkp-none">Checking which marketplaces are live…</p>}
      {read?.status === "unreadable" && (
        <p className="mkp-flag" role="status">
          Couldn't read which marketplaces are live ({read.reason}). They are shown as not available — that is not the same as none being live. Reload to try again.
        </p>
      )}
      {rows.map(({ m, products }) => (
        <Card key={m.id} m={m} products={products} live={read?.status === "ok" && isMarketplaceLive(read.live, m.id, today)} />
      ))}
    </section>
  );
}
