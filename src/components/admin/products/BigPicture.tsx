// The big picture: one diagram from the phone call to the funder, across all
// six product lines. Sits above the tabs so it is the first thing anyone sees;
// clicking a line opens that line's tab.
//
// The content is a SUMMARY of lines.ts / flows.ts (both carry the sources).
// Change a funder or a gate there first, then the one-liner here.
// Every class is `fp-bp-` prefixed (unlayered page stylesheet).
// Folded by default (owner: it takes too much space); the open state is
// remembered per browser, but a first-ever load is always closed.

import { useState } from "react";

const OPEN_KEY = "products.bigpicture.open";

function readOpen(): boolean {
  try {
    return window.localStorage.getItem(OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

type Row = {
  id: string;
  name: string;
  color: string;
  when: string;
  funders: string[];
  app: { label: string; pending?: boolean };
  docs: string;
  speed: string;
};

const ROWS: Row[] = [
  {
    id: "term",
    name: "Term & Line of Credit",
    color: "#2f6fb0",
    when: "Big ask for their revenue · 12+ months · credit 575+ · $25K+/mo",
    funders: ["UCS", "GoKapital", "1 West"],
    app: {
      label: "Our Loan V1 application (send from VibeReach → Documents until the app button is confirmed)",
      pending: true,
    },
    docs: "4 months statements · P&L + balance sheet over $100K",
    speed: "1–3 days to decide",
  },
  {
    id: "asset",
    name: "Asset-Backed",
    color: "#3c6e71",
    when: "$100K+ · asset-backed (collateral types unpublished; never the owner's home) · can wait 2–4 weeks · $100K+/yr · 550+",
    funders: ["1 West"],
    app: { label: "1 West Package form (or a Lead)" },
    docs: "No list published — ask 1 West",
    speed: "2–4 weeks to fund",
  },
  {
    id: "wc",
    name: "Working Capital",
    color: "#1f8a5b",
    when: "Clean statements · 6–12+ months · $4K–$20K+/mo",
    funders: ["Reliant", "Green Note"],
    app: { label: "MCA application" },
    docs: "3 months statements",
    speed: "24–48 hours",
  },
  {
    id: "micro",
    name: "Micro",
    color: "#0f9d6b",
    when: "Small ask (up to $100K) or thin revenue · 12+ months · credit 500+",
    funders: ["Bitty", "True Advance"],
    app: { label: "MCA application" },
    docs: "3 months statements",
    speed: "Automatic decision",
  },
  {
    id: "bridge",
    name: "Bridge",
    color: "#b7791f",
    when: "Messy statements — bounced payments, overdrafts, existing advances",
    funders: ["Lendini", "LCF"],
    app: { label: "MCA application" },
    docs: "3 months + month-to-date · ID + voided check before funding",
    speed: "24–72 hours",
  },
  {
    id: "gig",
    name: "Gig",
    color: "#7a5bc0",
    when: "1099 / sole proprietor · personal bank account OK · up to $15K",
    funders: ["Giggle"],
    app: { label: "None — send our Giggle link" },
    docs: "Merchant connects their bank on Giggle's site",
    speed: "Giggle decides",
  },
  {
    id: "relief",
    name: "Debt Relief",
    color: "#c0433d",
    when: "Buried in advances ($50K+ owed) or asking to consolidate",
    funders: ["VCF bank loan (if current)", "VCF restructuring (if behind)"],
    app: { label: "VCF's own forms" },
    docs: "Every advance contract · debt schedule · statements · ID",
    speed: "Review in 1–2 hours",
  },
];

export function BigPicture({ onPick }: { onPick: (lineId: string) => void }) {
  const [open, setOpen] = useState<boolean>(readOpen);
  const toggle = () => {
    const next = !open;
    setOpen(next);
    try {
      window.localStorage.setItem(OPEN_KEY, next ? "1" : "0");
    } catch {
      /* storage blocked — the toggle still works for this visit */
    }
  };

  return (
    <section
      className={`fp-bp${open ? "" : " shut"}`}
      aria-label="The big picture"
    >
      <style>{CSS}</style>
      <button
        type="button"
        className="fp-sectoggle fp-bp-toggle"
        aria-expanded={open}
        onClick={toggle}
      >
        <span className="fp-bp-title">
          The big picture — from the call to the funder
        </span>
        <span className="fp-caret">{open ? "Hide" : "Show +"}</span>
      </button>

      {open ? (
        <>
          <div className="fp-bp-flow">
            {/* 1 — the call */}
            <div className="fp-bp-start">
              <div className="fp-bp-node fp-bp-call">
                <div className="fp-bp-ic">📞</div>
                <b>Merchant on the call</b>
                <span>
                  Setter asks 5 things: monthly revenue · how much · months in
                  business · credit score · what it's for
                </span>
              </div>
              <div className="fp-bp-arrow">➜</div>
              <div className="fp-bp-node fp-bp-fit">
                <div className="fp-bp-ic">⚖️</div>
                <b>Product Fit check</b>
                <span>
                  Type the answers into the Product Fit card — it picks the line
                  and the funder order
                </span>
              </div>
              <div className="fp-bp-arrow">➜</div>
            </div>

            {/* 2 — the lines */}
            <div className="fp-bp-lines">
              {ROWS.map((r) => (
                <button
                  type="button"
                  key={r.id}
                  className="fp-bp-row"
                  onClick={() => onPick(r.id)}
                  style={{ ["--c" as string]: r.color }}
                >
                  <div className="fp-bp-name">
                    <span className="fp-bp-dot" />
                    {r.name}
                  </div>
                  <div className="fp-bp-when">{r.when}</div>
                  <div className="fp-bp-chain">
                    {r.funders.map((f, i) => (
                      <span key={f} className="fp-bp-chainitem">
                        {i > 0 ? (
                          <span className="fp-bp-then">then</span>
                        ) : null}
                        <span
                          className={`fp-bp-funder${i === 0 ? " first" : ""}`}
                        >
                          {f}
                        </span>
                      </span>
                    ))}
                  </div>
                  <div className="fp-bp-meta">
                    <span
                      className={`fp-bp-app${r.app.pending ? " pending" : ""}`}
                    >
                      📝 {r.app.label}
                      {r.app.pending ? <em>in progress</em> : null}
                    </span>
                    <span>📄 {r.docs}</span>
                    <span>⏱ {r.speed}</span>
                  </div>
                </button>
              ))}
            </div>
          </div>

          <div className="fp-bp-stops">
            <b>Stop — don't submit an advance</b>
            <span>In a debt-settlement program</span>
            <span>Revenue under $2,500/mo</span>
            <span>
              Asking more than ~2× monthly revenue as an advance → redirect to
              Term or a smaller amount
            </span>
          </div>
          <div className="fp-bp-stops">
            <b>Fits nowhere, or not ready?</b>
            <span>Send it to 1 West as a Lead — business + one contact, up to 25%. Never consumer credit, never a hard stop above</span>
          </div>
          <div className="fp-bp-foot">
            Click a line to open its tab — section 2 has the step-by-step
            picture, the application fields and every funder's documents.
          </div>
        </>
      ) : null}
    </section>
  );
}

const CSS = `
.fcs .fp-bp{margin:18px 0 22px;padding:18px;border:1px solid var(--line);border-radius:var(--radius);background:var(--panel);box-shadow:var(--shadow)}
.fcs .fp-bp.shut{padding:8px 18px}
.fcs .fp-bp-title{font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-faint)}
.fcs .fp-bp-toggle{align-items:center;margin-bottom:14px}
.fcs .fp-bp-toggle:hover .fp-bp-title{color:var(--accent-ink)}
.fcs .fp-bp.shut .fp-bp-toggle{margin-bottom:0;padding:4px 0;border-bottom:0}
.fcs .fp-bp-flow{display:grid;grid-template-columns:minmax(220px,300px) 1fr;gap:0;align-items:center}
.fcs .fp-bp-start{display:flex;flex-direction:column;align-items:stretch;gap:6px;padding-right:6px}
.fcs .fp-bp-node{border-radius:12px;padding:12px 14px;border:2px solid var(--line);background:var(--ground);display:flex;flex-direction:column;gap:4px}
.fcs .fp-bp-node b{font-size:15px;color:var(--ink)}
.fcs .fp-bp-node span{font-size:12.5px;color:var(--ink-soft);line-height:1.4}
.fcs .fp-bp-ic{font-size:22px;line-height:1}
.fcs .fp-bp-call{border-color:var(--b)}
.fcs .fp-bp-fit{border-color:var(--accent)}
.fcs .fp-bp-arrow{align-self:center;font-size:22px;color:var(--ink-faint);transform:rotate(90deg);line-height:1}
.fcs .fp-bp-start .fp-bp-arrow:last-child{transform:none;align-self:flex-end;margin-right:-14px;font-size:26px;color:var(--accent)}
.fcs .fp-bp-lines{display:flex;flex-direction:column;gap:8px;border-left:3px solid var(--accent);padding-left:18px;position:relative}
.fcs .fp-bp-row{position:relative;text-align:left;font:inherit;color:inherit;cursor:pointer;display:grid;grid-template-columns:170px minmax(200px,1fr) auto;gap:4px 16px;align-items:center;
  padding:10px 14px;border:1px solid var(--line);border-left:6px solid var(--c);border-radius:10px;background:var(--panel);transition:transform .08s,box-shadow .08s}
.fcs .fp-bp-row::before{content:"";position:absolute;left:-21px;top:50%;width:18px;border-top:3px solid var(--accent)}
.fcs .fp-bp-row:hover{transform:translateX(2px);box-shadow:var(--shadow)}
.fcs .fp-bp-name{font-weight:800;font-size:14.5px;display:flex;align-items:center;gap:8px;color:var(--ink)}
.fcs .fp-bp-dot{width:10px;height:10px;border-radius:50%;background:var(--c);flex:none}
.fcs .fp-bp-when{font-size:12.5px;color:var(--ink-soft);line-height:1.35}
.fcs .fp-bp-chain{display:flex;flex-wrap:wrap;align-items:center;gap:4px;justify-content:flex-end}
.fcs .fp-bp-chainitem{display:inline-flex;align-items:center;gap:4px}
.fcs .fp-bp-then{font-size:10px;font-weight:800;text-transform:uppercase;color:var(--ink-faint)}
.fcs .fp-bp-then::before{content:"→ "}
.fcs .fp-bp-funder{font-size:12px;font-weight:700;padding:3px 9px;border-radius:999px;background:var(--chip);color:var(--chip-ink);white-space:nowrap}
.fcs .fp-bp-funder.first{background:var(--c);color:#fff}
.fcs .fp-bp-meta{grid-column:1 / -1;display:flex;flex-wrap:wrap;gap:6px 16px;font-size:12px;color:var(--ink-soft);padding-top:4px;border-top:1px dashed var(--line-soft)}
.fcs .fp-bp-app{font-weight:700;color:var(--ink)}
.fcs .fp-bp-app.pending em{font-style:normal;margin-left:6px;font-size:10px;font-weight:800;text-transform:uppercase;padding:1px 6px;border-radius:4px;background:var(--c-bg);color:var(--c)}
.fcs .fp-bp-stops{margin-top:14px;display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;padding:10px 14px;border-radius:10px;background:var(--d-bg);color:var(--d);font-size:12.5px}
.fcs .fp-bp-stops b{font-weight:800;text-transform:uppercase;font-size:11px;letter-spacing:.05em}
.fcs .fp-bp-stops span::before{content:"✕ "}
.fcs .fp-bp-foot{margin-top:10px;font-size:12px;color:var(--ink-faint)}
@media (max-width:900px){.fcs .fp-bp-flow{grid-template-columns:1fr}.fcs .fp-bp-start .fp-bp-arrow:last-child{transform:rotate(90deg);align-self:center;margin:0}
  .fcs .fp-bp-row{grid-template-columns:1fr}.fcs .fp-bp-chain{justify-content:flex-start}}
`;
