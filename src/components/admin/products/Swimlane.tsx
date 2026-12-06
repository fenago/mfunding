// Swimlane picture of one product line: a lane per role (setter, closer,
// processor, funder, merchant), each step a box in its owner's lane, arrows
// from step to step. Click a box for its detail. Data: flows.ts.
//
// Geometry is fixed-grid so the SVG connectors can be computed without
// measuring the DOM. Classes are `fp-sl-` prefixed (unlayered page CSS).
import { useEffect, useRef, useState } from "react";
import { FLOWS, type Who } from "@/components/admin/products/flows";

const LANE_ORDER: Who[] = ["Setter", "Closer", "Processor", "Merchant", "Funder"];
const LANE_COLOR: Record<Who, string> = {
  Setter: "var(--b)",
  Closer: "var(--a)",
  Processor: "var(--c)",
  Merchant: "#7a5bc0",
  Funder: "var(--ink-soft)",
};
const LABEL_W = 84;
const MIN_COL = 118;
const MAX_COL = 190;
const GAP = 24;
const LANE_H = 120;
const BOX_H = 98;

export function Swimlane({ lineId }: { lineId: string }) {
  const flow = FLOWS[lineId];
  const [sel, setSel] = useState<number | null>(null);
  // Fit the whole flow to the panel width so it reads as one picture; only
  // fall back to horizontal scroll when the boxes would get unreadably narrow.
  const wrapRef = useRef<HTMLDivElement>(null);
  const [avail, setAvail] = useState(1000);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setAvail(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  if (!flow) return null;
  const n = flow.steps.length;
  const COL_W = Math.max(MIN_COL, Math.min(MAX_COL, Math.floor((avail - 2 - LABEL_W - GAP / 2) / n - GAP)));

  const lanes = LANE_ORDER.filter((w) => flow.steps.some((s) => s.who === w));
  const laneIx = (w: Who) => lanes.indexOf(w);
  const x = (i: number) => LABEL_W + GAP / 2 + i * (COL_W + GAP);
  const y = (i: number) => laneIx(flow.steps[i].who) * LANE_H + (LANE_H - BOX_H) / 2;
  const width = LABEL_W + flow.steps.length * (COL_W + GAP) + GAP / 2;
  const height = lanes.length * LANE_H;

  const paths = flow.steps.slice(1).map((_, k) => {
    const a = k;
    const b = k + 1;
    const x1 = x(a) + COL_W;
    const y1 = y(a) + BOX_H / 2;
    const x2 = x(b);
    const y2 = y(b) + BOX_H / 2;
    const mx = x1 + GAP / 2;
    return `M${x1},${y1} H${mx} V${y2} H${x2 - 6}`;
  });

  const step = sel !== null ? flow.steps[sel] : null;

  return (
    <div className="fp-sl">
      <style>{CSS}</style>
      <div className="fp-sl-scroll" ref={wrapRef}>
        <div className="fp-sl-canvas" style={{ width, height }}>
          {lanes.map((w, i) => (
            <div key={w} className="fp-sl-lane" style={{ top: i * LANE_H, height: LANE_H, width }}>
              <div className="fp-sl-lanelab" style={{ width: LABEL_W, color: LANE_COLOR[w] }}>
                {w}
              </div>
            </div>
          ))}
          <svg className="fp-sl-svg" width={width} height={height} aria-hidden="true">
            <defs>
              <marker id={`fp-sl-arr-${lineId}`} viewBox="0 0 10 10" refX="6" refY="5" markerWidth="7" markerHeight="7" orient="auto">
                <path d="M0,0 L10,5 L0,10 z" fill="var(--ink-faint)" />
              </marker>
            </defs>
            {paths.map((d, i) => (
              <path key={i} d={d} fill="none" stroke="var(--ink-faint)" strokeWidth="2" markerEnd={`url(#fp-sl-arr-${lineId})`} />
            ))}
          </svg>
          {flow.steps.map((s, i) => (
            <button
              type="button"
              key={s.title}
              className={`fp-sl-box${sel === i ? " on" : ""}`}
              style={{ left: x(i), top: y(i), width: COL_W, height: BOX_H, ["--lc" as string]: LANE_COLOR[s.who] }}
              onClick={() => setSel(sel === i ? null : i)}
              title={s.detail}
            >
              <span className="fp-sl-num">{i + 1}</span>
              <span className="fp-sl-t">{s.title}</span>
              <span className="fp-sl-badges">
                {s.stops?.length ? <span className="fp-sl-stop">✕ {s.stops.length} stop{s.stops.length > 1 ? "s" : ""}</span> : null}
                {s.fallback ? <span className="fp-sl-plan">Plan B</span> : null}
              </span>
            </button>
          ))}
        </div>
      </div>
      {step ? (
        <div className="fp-sl-detail" style={{ ["--lc" as string]: LANE_COLOR[step.who] }}>
          <div className="fp-sl-dh">
            <b>
              {sel! + 1}. {step.title}
            </b>
            <span>{step.who}</span>
          </div>
          <p>{step.detail}</p>
          {step.stops?.map((x) => (
            <div key={x} className="fp-sl-dstop">
              ✕ {x}
            </div>
          ))}
          {step.fallback ? <div className="fp-sl-dplan">↳ Plan B: {step.fallback}</div> : null}
        </div>
      ) : (
        <div className="fp-sl-hint">Click any box for what happens at that step. Red = what stops the file · Plan B = where it goes if this funder says no.</div>
      )}
    </div>
  );
}

const CSS = `
.fp-sl{margin:4px 0 6px}
.fp-sl-scroll{overflow-x:auto;border:1px solid var(--line);border-radius:12px;background:var(--ground)}
.fp-sl-canvas{position:relative}
.fp-sl-lane{position:absolute;left:0;border-bottom:1px dashed var(--line)}
.fp-sl-lane:last-child{border-bottom:0}
.fp-sl-lanelab{position:absolute;left:0;top:0;bottom:0;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;
  background:var(--panel);border-right:1px solid var(--line)}
.fp-sl-svg{position:absolute;left:0;top:0;pointer-events:none}
.fp-sl-box{position:absolute;display:flex;flex-direction:column;align-items:flex-start;gap:3px;padding:7px 9px 7px 11px;text-align:left;font:inherit;cursor:pointer;
  background:var(--panel);color:var(--ink);border:1px solid var(--line);border-left:5px solid var(--lc);border-radius:10px;box-shadow:var(--shadow);overflow:hidden}
.fp-sl-box:hover,.fp-sl-box.on{outline:2px solid var(--lc);outline-offset:1px}
.fp-sl-num{font-size:10px;font-weight:800;color:var(--lc)}
.fp-sl-t{font-size:12.5px;font-weight:700;line-height:1.25;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
.fp-sl-badges{margin-top:auto;display:flex;gap:4px;flex-wrap:wrap}
.fp-sl-stop{font-size:10px;font-weight:800;padding:0 6px;border-radius:999px;background:var(--d-bg);color:var(--d)}
.fp-sl-plan{font-size:10px;font-weight:800;padding:0 6px;border-radius:999px;background:var(--b-bg);color:var(--b)}
.fp-sl-detail{margin-top:10px;padding:10px 14px;border:1px solid var(--line);border-left:5px solid var(--lc);border-radius:10px;background:var(--panel)}
.fp-sl-dh{display:flex;justify-content:space-between;gap:10px;align-items:baseline}
.fp-sl-dh span{font-size:11px;font-weight:800;text-transform:uppercase;color:var(--lc)}
.fp-sl-detail p{margin:6px 0 0;font-size:13px;color:var(--ink-soft);line-height:1.5}
.fp-sl-dstop{margin-top:6px;font-size:12.5px;color:var(--d)}
.fp-sl-dplan{margin-top:6px;font-size:12.5px;color:var(--b)}
.fp-sl-hint{margin-top:8px;font-size:12px;color:var(--ink-faint)}
`;
