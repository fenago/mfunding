// Womb-to-tomb visual for one product line: the process as a connected
// stepper, what the application must capture (with the gaps in our MCA form
// called out), and each funder's document list by stage.
//
// Every class is `fp-wf-` prefixed: the product page injects an unlayered
// stylesheet, and an unprefixed class name would silently beat Tailwind
// (see memory: unlayered-css-beats-tailwind).
import { useState } from "react";
import { Alert } from "@/components/admin/funder/playbook";
import { FLOWS, OUR_APP_COLLECTS, type DocItem } from "@/components/admin/products/flows";
import { Swimlane } from "@/components/admin/products/Swimlane";

const WHEN_LABEL: Record<DocItem["when"], string> = {
  submit: "With the submission",
  contract: "At contract",
  funding: "Before funding",
  "post-approval": "After approval",
};
const WHEN_ORDER: DocItem["when"][] = ["submit", "contract", "funding", "post-approval"];

const FILE_LABEL: Record<DocItem["file"], string> = {
  type: "we can file it",
  other: "no document type — files as “other”",
  none: "funder handles it",
};

export function LineFlowView({ lineId }: { lineId: string }) {
  const flow = FLOWS[lineId];
  const [showApp, setShowApp] = useState(false);
  const [showSteps, setShowSteps] = useState(false);
  if (!flow) {
    return (
      <Alert tone="warn" title="No workflow written for this line yet">
        <p>Nothing has been mapped for this line, so nothing is shown rather than a guess.</p>
      </Alert>
    );
  }
  const gaps = flow.collect.filter((c) => c.gap);

  return (
    <div className="fp-wf">
      <style>{CSS}</style>

      {flow.blockers?.length ? (
        <div style={{ marginBottom: 14 }}>
          <Alert tone="stop" title="What blocks this line today">
            {flow.blockers.map((b) => (
              <p key={b}>{b}</p>
            ))}
          </Alert>
        </div>
      ) : null}

      {/* ── A. The process ─────────────────────────────────────────────── */}
      <div className="fp-wf-h">A · The picture — who does what, in order</div>
      <Swimlane lineId={lineId} />
      <button type="button" className="fp-wf-link" onClick={() => setShowSteps((v) => !v)}>
        {showSteps ? "Hide" : "Show"} the same steps as text
      </button>
      {showSteps ? (
      <ol className="fp-wf-steps" style={{ marginTop: 10 }}>
        {flow.steps.map((s, i) => (
          <li className="fp-wf-step" key={s.title}>
            <div className="fp-wf-node">{i + 1}</div>
            <div className="fp-wf-card">
              <div className="fp-wf-top">
                <span className="fp-wf-title">{s.title}</span>
                <span className={`fp-wf-who fp-wf-who-${s.who.toLowerCase()}`}>{s.who}</span>
              </div>
              <div className="fp-wf-detail">{s.detail}</div>
              {s.stops?.length ? (
                <div className="fp-wf-stops">
                  {s.stops.map((x) => (
                    <span className="fp-wf-stop" key={x}>
                      ✕ {x}
                    </span>
                  ))}
                </div>
              ) : null}
              {s.fallback ? <div className="fp-wf-fall">↳ If this fails: {s.fallback}</div> : null}
            </div>
          </li>
        ))}
      </ol>
      ) : null}

      {/* ── B. What to collect on the application ──────────────────────── */}
      <div className="fp-wf-h">
        B · What the application has to capture
        {gaps.length ? <span className="fp-wf-gapcount">{gaps.length} not on our MCA application</span> : null}
      </div>
      <div className="fp-wf-collect">
        {flow.collect.map((c) => (
          <div className={`fp-wf-ci${c.gap ? " fp-wf-gap" : ""}`} key={c.label}>
            <span className="fp-wf-mark">{c.gap ? "✕" : "✓"}</span>
            <span>
              <span className="fp-wf-cl">{c.label}</span>
              {c.gap ? <span className="fp-wf-tag">missing from our application</span> : null}
              {c.why ? <span className="fp-wf-why">{c.why}</span> : null}
            </span>
          </div>
        ))}
      </div>
      <button type="button" className="fp-wf-link" onClick={() => setShowApp((v) => !v)}>
        {showApp ? "Hide" : "Show"} what our MCA application collects today
      </button>
      {showApp ? (
        <div className="fp-wf-app">
          {OUR_APP_COLLECTS.map((g) => (
            <div key={g.group}>
              <div className="fp-wf-appg">{g.group}</div>
              <div className="fp-wf-chips">
                {g.fields.map((f) => (
                  <span className="fp-wf-chip" key={f}>
                    {f}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {/* ── C. Documents, funder by funder ─────────────────────────────── */}
      <div className="fp-wf-h">C · Documents each funder needs</div>
      <div className="fp-wf-funders">
        {flow.funders.map((f) => (
          <div className="fp-wf-fcard" key={`${f.funder}-${f.product ?? ""}`}>
            <div className="fp-wf-fname">
              {f.funder}
              {f.product ? <span className="fp-wf-prod">{f.product}</span> : null}
            </div>
            <div className="fp-wf-route">{f.route}</div>
            {WHEN_ORDER.filter((w) => f.docs.some((d) => d.when === w)).map((w) => (
              <div key={w}>
                <div className="fp-wf-when">{WHEN_LABEL[w]}</div>
                <ul className="fp-wf-docs">
                  {f.docs
                    .filter((d) => d.when === w)
                    .map((d) => (
                      <li key={d.doc} className="fp-wf-doc">
                        <span className={`fp-wf-dot fp-wf-dot-${d.file}`} title={FILE_LABEL[d.file]} />
                        <span>
                          {d.doc}
                          {d.condition ? <span className="fp-wf-cond">{d.condition}</span> : null}
                          {d.file === "other" ? <span className="fp-wf-tag">no document type</span> : null}
                          {d.conflict ? <span className="fp-wf-conf">⚠ {d.conflict}</span> : null}
                          <span className="fp-wf-src">{d.src}</span>
                        </span>
                      </li>
                    ))}
                </ul>
              </div>
            ))}
            {f.notes?.map((n) => (
              <div className="fp-wf-note" key={n}>
                {n}
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="fp-wf-legend">
        <span>
          <span className="fp-wf-dot fp-wf-dot-type" /> we have a document type for it
        </span>
        <span>
          <span className="fp-wf-dot fp-wf-dot-other" /> no document type — can only be filed as “other”
        </span>
        <span>
          <span className="fp-wf-dot fp-wf-dot-none" /> the funder collects it, not us
        </span>
      </div>
    </div>
  );
}

const CSS = `
.fp-wf{font-size:14px;color:var(--ink)}
.fp-wf-h{font-weight:700;font-size:13px;letter-spacing:.04em;text-transform:uppercase;color:var(--ink-soft);margin:18px 0 10px;display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.fp-wf-h:first-of-type{margin-top:4px}
.fp-wf-gapcount{background:var(--d-bg);color:var(--d);border-radius:999px;padding:2px 10px;font-size:11px;letter-spacing:0;text-transform:none}
.fp-wf-steps{list-style:none;margin:0;padding:0;position:relative}
.fp-wf-step{display:grid;grid-template-columns:34px 1fr;gap:12px;position:relative;padding-bottom:12px}
.fp-wf-step:not(:last-child)::before{content:"";position:absolute;left:16px;top:32px;bottom:0;width:2px;background:var(--line)}
.fp-wf-node{width:34px;height:34px;border-radius:50%;background:var(--accent);color:#fff;font-weight:700;display:flex;align-items:center;justify-content:center;font-size:13px;position:relative;z-index:1}
.fp-wf-card{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:10px 14px;box-shadow:var(--shadow)}
.fp-wf-top{display:flex;justify-content:space-between;gap:10px;align-items:baseline;flex-wrap:wrap}
.fp-wf-title{font-weight:700}
.fp-wf-who{font-size:11px;border-radius:999px;padding:2px 9px;background:var(--chip);color:var(--chip-ink);white-space:nowrap}
.fp-wf-who-setter{background:var(--b-bg);color:var(--b)}
.fp-wf-who-closer{background:var(--a-bg);color:var(--a)}
.fp-wf-who-processor{background:var(--c-bg);color:var(--c)}
.fp-wf-who-funder{background:var(--chip);color:var(--ink-soft)}
.fp-wf-who-merchant{background:var(--chip);color:var(--ink-soft)}
.fp-wf-detail{color:var(--ink-soft);margin-top:4px;line-height:1.45}
.fp-wf-stops{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.fp-wf-stop{font-size:12px;background:var(--d-bg);color:var(--d);border-radius:8px;padding:3px 8px}
.fp-wf-fall{margin-top:8px;font-size:12.5px;color:var(--b)}
.fp-wf-collect{display:grid;gap:6px}
.fp-wf-ci{display:grid;grid-template-columns:22px 1fr;gap:8px;padding:8px 12px;border:1px solid var(--line);border-radius:10px;background:var(--panel)}
.fp-wf-ci.fp-wf-gap{border-color:var(--d);background:var(--d-bg)}
.fp-wf-mark{font-weight:700;color:var(--a)}
.fp-wf-gap .fp-wf-mark{color:var(--d)}
.fp-wf-cl{font-weight:600}
.fp-wf-why{display:block;color:var(--ink-soft);font-size:12.5px;margin-top:2px}
.fp-wf-tag{display:inline-block;margin-left:8px;font-size:11px;border-radius:999px;padding:1px 8px;background:var(--d);color:#fff;vertical-align:1px}
.fp-wf-link{margin-top:8px;background:none;border:0;color:var(--b);cursor:pointer;font-size:13px;padding:0;text-decoration:underline}
.fp-wf-app{margin-top:8px;display:grid;gap:8px;padding:10px 12px;border:1px dashed var(--line);border-radius:10px}
.fp-wf-appg{font-size:12px;font-weight:700;color:var(--ink-soft);margin-bottom:4px}
.fp-wf-chips{display:flex;flex-wrap:wrap;gap:5px}
.fp-wf-chip{font-size:12px;background:var(--chip);color:var(--chip-ink);border-radius:999px;padding:2px 9px}
.fp-wf-funders{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:12px}
.fp-wf-fcard{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:12px 14px;box-shadow:var(--shadow)}
.fp-wf-fname{font-weight:700;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.fp-wf-prod{font-size:11px;font-weight:600;background:var(--b-bg);color:var(--b);border-radius:999px;padding:2px 9px}
.fp-wf-route{font-size:12.5px;color:var(--ink-soft);margin:4px 0 6px}
.fp-wf-when{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--ink-faint);margin-top:8px}
.fp-wf-docs{list-style:none;margin:4px 0 0;padding:0;display:grid;gap:5px}
.fp-wf-doc{display:grid;grid-template-columns:14px 1fr;gap:6px;line-height:1.4}
.fp-wf-dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-top:5px}
.fp-wf-dot-type{background:var(--a)}
.fp-wf-dot-other{background:var(--d)}
.fp-wf-dot-none{background:var(--ink-faint)}
.fp-wf-cond{display:inline-block;margin-left:6px;font-size:11px;background:var(--c-bg);color:var(--c);border-radius:999px;padding:1px 8px}
.fp-wf-conf{display:block;font-size:12px;color:var(--c);margin-top:2px}
.fp-wf-src{display:block;font-size:11px;color:var(--ink-faint);margin-top:1px}
.fp-wf-note{font-size:12.5px;color:var(--ink-soft);border-top:1px solid var(--line-soft);margin-top:8px;padding-top:6px}
.fp-wf-legend{display:flex;flex-wrap:wrap;gap:14px;margin-top:10px;font-size:12px;color:var(--ink-soft)}
.fp-wf-legend .fp-wf-dot{margin-right:5px;margin-top:0;vertical-align:0}
`;
