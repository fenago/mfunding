// ─────────────────────────────────────────────────────────────────────────────
// The Call Script — the setters' script, laid out for reading mid-call.
//
// ONE SCRIPT. The words are NOT written in this file: they come from
// src/data/setterCallScripts.tsx, the same source Setter Guide section 08
// renders, so the two pages cannot disagree. This page only adds the big-type
// layout: green bars are what the setter SAYS, amber boxes are internal notes.
//
// History: until 2026-12-29 this page was a verbatim transcription of the
// "Easy Financing Script" PDF (git f51756e3) — a second script that used
// another company name, ended in a live transfer to an "underwriter", and
// carried its own qualifying numbers ($10K deposits, 550 credit). It was
// retired in favour of the outcome-ladder scripts because those are what the
// WAVV dispositions record (Full App + Statements / Full Application /
// Appointment Set) and what the setters are measured on.
//
// Audience: setters (role `closer`), processors, admin, super_admin — same as
// the Setter Guide.
//
// Theming: the app drives dark mode with a `dark` class on <html> (see
// lib/theme-context), so the dark token block is scoped to `.dark .efs`.
// ─────────────────────────────────────────────────────────────────────────────
import {
  OUTCOME_LADDER,
  QUALIFY_FLOOR,
  SETTER_CALL_SCRIPTS,
  SETTER_DISPOSITIONS,
  STATEMENT_MONTHS,
} from "@/data/setterCallScripts";

const CSS = `
.efs{
  --ink:#0f2942; --ink-soft:#40546b; --ink-faint:#728299;
  --ground:#eef2f7; --panel:#ffffff; --line:#dde5ee; --line-soft:#eaeff5;
  --accent:#0f9d6b; --accent-ink:#0a7a52; --accent-wash:#e7f6ef;
  --gold:#b5822a; --gold-ink:#8a6018; --gold-soft:#fbf3e2;
  --danger:#c0392b; --danger-ink:#a1301f; --danger-soft:#fbeae7;
  --blue:#2f6fb0; --blue-soft:#e8f0f8;
  --shadow:0 1px 2px rgba(15,41,66,.05),0 6px 22px rgba(15,41,66,.06);
  background:var(--ground); color:var(--ink); min-height:100%;
  font-family:-apple-system,"SF Pro Text",system-ui,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
  font-size:18px; line-height:1.62; -webkit-font-smoothing:antialiased;
}
.dark .efs{
  --ink:#e9eef5; --ink-soft:#aab9c9; --ink-faint:#7f92a6;
  --ground:#0a141d; --panel:#101d29; --line:#233240; --line-soft:#18242f;
  --accent:#2fc98d; --accent-ink:#5bd9a8; --accent-wash:#0e2a22;
  --gold:#d9ab52; --gold-ink:#e8c477; --gold-soft:#241d0f;
  --danger:#ef6a5a; --danger-ink:#ff8a7a; --danger-soft:#2a1512;
  --blue:#6aa6e0; --blue-soft:#12202e;
  --shadow:0 1px 2px rgba(0,0,0,.35),0 8px 26px rgba(0,0,0,.3);
}
.efs *{box-sizing:border-box}
.efs .wrap{max-width:900px;margin:0 auto;padding:32px 22px 90px}
.efs h1,.efs h2,.efs h3{text-wrap:balance;margin:0;letter-spacing:-.02em}

/* ── Header ─────────────────────────────────────────────────────────────── */
.efs .brand{display:flex;align-items:center;gap:10px}
.efs .logo{width:26px;height:26px;border-radius:8px;background:linear-gradient(135deg,var(--accent),var(--gold));box-shadow:var(--shadow)}
.efs .brand b{font-weight:800;font-size:15px}
.efs .eyebrow{font-size:12px;font-weight:800;letter-spacing:.18em;text-transform:uppercase;color:var(--accent-ink);margin:20px 0 6px}
.efs header h1{font-size:clamp(30px,5vw,44px);font-weight:850;line-height:1.03;margin-bottom:.3em}
.efs .lede{color:var(--ink-soft);font-size:17px;max-width:66ch}
.efs .lede b{color:var(--ink)}

/* ── Legend: spoken vs note vs gate ─────────────────────────────────────── */
.efs .legend{display:grid;grid-template-columns:repeat(auto-fit,minmax(232px,1fr));gap:11px;margin-top:20px}
.efs .lg{border:1px solid var(--line);border-radius:12px;background:var(--panel);box-shadow:var(--shadow);padding:11px 14px;font-size:14px;color:var(--ink-soft);line-height:1.45}
.efs .lg b{display:block;font-size:12px;font-weight:800;letter-spacing:.09em;text-transform:uppercase;margin-bottom:3px}
.efs .lg.say{border-left:5px solid var(--accent)} .efs .lg.say b{color:var(--accent-ink)}
.efs .lg.nt{border-left:5px solid var(--gold)} .efs .lg.nt b{color:var(--gold)}
.efs .lg.gt{border-left:5px solid var(--blue)} .efs .lg.gt b{color:var(--blue)}

/* ── Sticky jump bar ────────────────────────────────────────────────────── */
.efs .jump{position:sticky;top:0;z-index:20;margin:22px -22px 0;padding:11px 22px;
  background:color-mix(in srgb,var(--ground) 88%,transparent);backdrop-filter:blur(10px);
  border-top:1px solid var(--line);border-bottom:1px solid var(--line);
  display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.efs .jump a{font-size:13.5px;font-weight:800;letter-spacing:.02em;text-decoration:none;
  padding:6px 13px;border-radius:999px;border:1px solid var(--line);background:var(--panel);
  color:var(--ink-soft);white-space:nowrap;transition:all .12s}
.efs .jump a:hover{border-color:var(--accent);color:var(--accent-ink)}
.efs .jump a.hot{background:color-mix(in srgb,var(--danger) 12%,var(--panel));border-color:var(--danger);color:var(--danger-ink)}

/* ── Gate strip — the pass/fail thresholds ──────────────────────────────── */
.efs .gates{margin-top:26px;border:2px solid color-mix(in srgb,var(--blue) 45%,transparent);
  border-radius:16px;background:var(--blue-soft);box-shadow:var(--shadow);padding:16px 18px}
.efs .gates .gh{font-size:12.5px;font-weight:800;letter-spacing:.11em;text-transform:uppercase;color:var(--blue);margin-bottom:11px}
.efs .grid5{display:grid;grid-template-columns:repeat(auto-fit,minmax(168px,1fr));gap:10px}
.efs .gate{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:11px 13px}
.efs .gate .v{font-size:20px;font-weight:850;color:var(--ink);line-height:1.15;letter-spacing:-.02em}
.efs .gate .k{font-size:12.5px;font-weight:700;color:var(--ink-faint);text-transform:uppercase;letter-spacing:.06em;margin-top:4px}

/* ── Sections ───────────────────────────────────────────────────────────── */
.efs section{margin-top:44px;scroll-margin-top:78px}
.efs .kicker{display:flex;align-items:baseline;gap:12px;margin-bottom:20px;padding-bottom:10px;border-bottom:3px solid var(--accent)}
.efs .kicker .n{font-size:13px;font-weight:850;color:var(--accent);letter-spacing:.1em;text-transform:uppercase;white-space:nowrap}
.efs .kicker h2{font-size:clamp(22px,3.2vw,28px);font-weight:850}
.efs .subhead{font-size:16px;color:var(--ink-soft);margin:0 0 18px;max-width:70ch}

/* ── SAY: the spoken script. The star of the page. ──────────────────────── */
.efs .say-block{border-left:6px solid var(--accent);background:var(--panel);
  border-radius:0 14px 14px 0;box-shadow:var(--shadow);padding:16px 20px;margin:14px 0}
.efs .say-block .tag{font-size:11px;font-weight:850;letter-spacing:.13em;text-transform:uppercase;color:var(--accent-ink);margin-bottom:6px}
.efs .say-line{font-size:20px;font-weight:700;line-height:1.55;color:var(--ink)}
.efs .say-line .var{font-family:ui-monospace,"SF Mono",Menlo,Consolas,monospace;font-size:.88em;font-weight:800;
  background:var(--accent-wash);color:var(--accent-ink);padding:1px 7px;border-radius:6px;white-space:nowrap}
.efs .orbar{display:flex;align-items:center;gap:12px;margin:16px 0}
.efs .orbar span{font-size:13px;font-weight:850;letter-spacing:.14em;text-transform:uppercase;color:var(--ink-faint)}
.efs .orbar i{flex:1;height:1px;background:var(--line)}

/* ── Questions ──────────────────────────────────────────────────────────── */
.efs .q{margin-top:22px;padding-top:20px;border-top:1px solid var(--line)}
.efs .q:first-of-type{border-top:0;padding-top:0;margin-top:0}
.efs .qhead{display:grid;grid-template-columns:46px 1fr;gap:15px;align-items:start}
.efs .qn{width:44px;height:44px;border-radius:12px;background:var(--accent);color:#fff;
  display:grid;place-items:center;font-size:19px;font-weight:850;font-variant-numeric:tabular-nums;box-shadow:var(--shadow)}
.efs .qlbl{font-size:11.5px;font-weight:850;letter-spacing:.13em;text-transform:uppercase;color:var(--ink-faint);margin-bottom:2px}
.efs .qtext{font-size:21px;font-weight:800;line-height:1.45;color:var(--ink);letter-spacing:-.01em}
.efs .qtext .cond{font-weight:700;color:var(--danger-ink);font-size:.85em;white-space:nowrap}
.efs .qtext .thresh{display:inline-block;font-size:.7em;font-weight:850;letter-spacing:.04em;
  background:color-mix(in srgb,var(--blue) 16%,transparent);color:var(--blue);
  border:1px solid color-mix(in srgb,var(--blue) 45%,transparent);
  padding:2px 9px;border-radius:999px;vertical-align:middle;margin-left:6px;white-space:nowrap}
.efs .fu{margin:12px 0 0 61px;padding:11px 0 11px 16px;border-left:3px dashed color-mix(in srgb,var(--accent) 55%,transparent)}
.efs .fu .flbl{font-size:11px;font-weight:850;letter-spacing:.12em;text-transform:uppercase;color:var(--accent-ink);margin-bottom:2px}
.efs .fu .ftext{font-size:18.5px;font-weight:750;line-height:1.5;color:var(--ink)}

/* ── NOTE: internal coaching. Deliberately NOT bold, clearly "not spoken". ─ */
.efs .nt{margin:13px 0 0 61px;border-radius:12px;background:var(--gold-soft);
  border-left:5px solid var(--gold);padding:13px 16px}
.efs .nt .nh{font-size:11px;font-weight:850;letter-spacing:.13em;text-transform:uppercase;color:var(--gold);margin-bottom:4px}
.efs .nt .nb{font-size:16px;font-weight:400;line-height:1.6;color:var(--ink-soft)}
.efs .nt .nb b{color:var(--ink);font-weight:750}
.efs .nt.rec{background:var(--danger-soft);border-left-color:var(--danger)}
.efs .nt.rec .nh{color:var(--danger-ink)}
.efs .nt.rec .nb{color:var(--ink);font-weight:600}
.efs .nt.flush{margin-left:0}

/* ── DISCLOSURE — the loudest block on the page ─────────────────────────── */
.efs .disc{margin-top:20px;border:3px solid var(--accent);border-radius:18px;background:var(--panel);
  box-shadow:0 10px 34px color-mix(in srgb,var(--accent) 22%,transparent);overflow:hidden}
.efs .disc .dh{background:var(--accent);color:#fff;padding:12px 22px;font-size:13px;
  font-weight:850;letter-spacing:.15em;text-transform:uppercase}
.efs .disc .db{padding:22px 24px 24px}
.efs .disc .dline{font-size:clamp(21px,3.1vw,26px);font-weight:800;line-height:1.45;color:var(--ink);letter-spacing:-.015em}
.efs .disc .dline+.dline{margin-top:18px;padding-top:18px;border-top:1px solid var(--line)}
.efs .disc .dnote{display:block;margin-top:9px;font-size:15px;font-weight:750;letter-spacing:.02em;
  text-transform:uppercase;color:var(--danger-ink)}

/* ── Recap lists ────────────────────────────────────────────────────────── */
.efs .layer{margin-top:18px}
.efs .layer .lh{font-size:18px;font-weight:750;color:var(--ink);margin-bottom:10px}
.efs ul.dash{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:8px}
.efs ul.dash li{display:grid;grid-template-columns:16px 1fr;gap:11px;align-items:baseline;
  background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:11px 14px;
  font-size:17px;font-weight:700;color:var(--ink)}
.efs ul.dash li .mk{color:var(--accent);font-weight:850}

/* ── Rebuttals ──────────────────────────────────────────────────────────── */
.efs .reb{margin-top:16px;border:1px solid var(--line);border-radius:16px;background:var(--panel);
  box-shadow:var(--shadow);padding:18px 20px;border-top:4px solid var(--gold)}
.efs .reb .ask{font-size:12px;font-weight:850;letter-spacing:.12em;text-transform:uppercase;color:var(--gold);margin-bottom:5px}
.efs .reb .askq{font-size:18px;font-weight:750;color:var(--ink-soft);line-height:1.5;margin-bottom:14px}
.efs .reb .youlbl{font-size:11px;font-weight:850;letter-spacing:.13em;text-transform:uppercase;color:var(--accent-ink);margin-bottom:5px}
.efs .reb blockquote{margin:0;font-size:20px;font-weight:750;line-height:1.55;color:var(--ink);
  border-left:5px solid var(--accent);padding-left:16px}

.efs .plain{font-size:18px;font-weight:700;line-height:1.6;color:var(--ink);margin:0}
.efs footer{margin-top:56px;padding-top:18px;border-top:1px solid var(--line);color:var(--ink-faint);font-size:13.5px;line-height:1.6}

@media (max-width:620px){
  .efs .wrap{padding:22px 15px 80px}
  .efs .jump{margin:18px -15px 0;padding:10px 15px}
  .efs .fu,.efs .nt{margin-left:0}
  .efs .qhead{grid-template-columns:38px 1fr;gap:12px}
  .efs .qn{width:36px;height:36px;font-size:16px;border-radius:10px}
}
@media print{
  .efs{background:#fff;font-size:12pt}
  .efs .wrap{max-width:100%;padding:0}
  .efs .jump{display:none}
  .efs section,.efs .q,.efs .disc,.efs .reb{break-inside:avoid}
  .efs .disc{box-shadow:none}
}
`;

// The rules that ride along on every call, whichever script is open. Same rules
// as Setter Guide section 05.
const EVERY_CALL: string[] = [
  "Open with the recording notice: “this call may be recorded.”",
  "It’s an advance, working capital, or funding — never “a loan.”",
  "No upfront fees. No guarantees of approval, rate, amount, or how fast it funds.",
  "Call only 8am–9pm the merchant’s local time.",
  "“Take me off your list” → Do Not Contact, on the spot. No rebuttal.",
  "Everything we send goes by email — read the address back before you send.",
];

export default function CallScriptPage() {
  return (
    <div className="efs">
      <style>{CSS}</style>
      <div className="wrap">
        <header>
          <div className="brand">
            <span className="logo" aria-hidden="true" />
            <b>Momentum Funding</b>
          </div>
          <p className="eyebrow">The Call Script</p>
          <h1>The call script</h1>
          <p className="lede">
            This is <b>the</b> script &mdash; the same words as Setter Guide section 08. Open the
            one that matches the <b>Source</b> on the opportunity (<b>UCC</b>, <b>Aged</b> or{" "}
            <b>Trigger</b>) and work the <b>goal ladder</b> below. The green bars are what you{" "}
            <b>say out loud</b>. The amber boxes are <b>internal notes</b> &mdash; never read to the
            merchant.
          </p>

          <div className="legend">
            <div className="lg say">
              <b>Green bar</b>
              What you say out loud.
            </div>
            <div className="lg nt">
              <b>Amber box &mdash; internal</b>
              Coaching note. Never read this to the merchant.
            </div>
            <div className="lg gt">
              <b>Blue box</b>
              The goal ladder, and the outcome to record in WAVV.
            </div>
          </div>
        </header>

        {/* Sticky jump bar — a setter mid-call taps straight to the part they need */}
        <nav className="jump" aria-label="Jump to section">
          {SETTER_CALL_SCRIPTS.map((s) => (
            <a key={s.id} href={`#${s.id}`}>
              {s.who}
            </a>
          ))}
          <a href="#every-call" className="hot">
            Every call
          </a>
          <a href="#after">After the call</a>
        </nav>

        {/* The goal ladder — what every call is working toward */}
        <div className="gates">
          <div className="gh">The goal ladder &mdash; get the highest rung you can</div>
          <div className="grid5">
            {OUTCOME_LADDER.map((r) => (
              <div className="gate" key={r.rung}>
                <div className="v">
                  {r.rung}. {r.outcome}
                </div>
                <div className="k">Record in WAVV: {r.disposition}</div>
              </div>
            ))}
          </div>
        </div>

        {/* ───────────────────────── EVERY CALL ───────────────────────── */}
        <section id="every-call">
          <div className="kicker">
            <span className="n">Every call</span>
            <h2>The rules that never change</h2>
          </div>
          <ul className="dash">
            {EVERY_CALL.map((r) => (
              <li key={r}>
                <span className="mk">&ndash;</span>
                {r}
              </li>
            ))}
          </ul>
          <div className="nt flush">
            <div className="nh">Note &mdash; internal, do not say</div>
            <div className="nb">
              Bank statements means the <b>last {STATEMENT_MONTHS} months</b> of business
              statements. The floor for a standard advance is{" "}
              <b>{QUALIFY_FLOOR.monthsInBusiness}+ months in business</b> and{" "}
              <b>{QUALIFY_FLOOR.monthlyRevenue}+ a month in revenue</b>. Write down what they tell
              you; <b>never tell a merchant they do or don&rsquo;t qualify</b> &mdash; the funding
              specialist decides what fits.
            </div>
          </div>
        </section>

        {/* ───────────────────────── THE SCRIPTS ───────────────────────── */}
        {SETTER_CALL_SCRIPTS.map((s) => (
          <section id={s.id} key={s.id}>
            <div className="kicker">
              <span className="n">{s.who}</span>
              <h2>{s.title}</h2>
            </div>

            <div className="nt flush">
              <div className="nh">Who you&rsquo;re talking to &mdash; internal, do not say</div>
              <div className="nb">{s.psych}</div>
            </div>

            <div className="say-block">
              <div className="tag">Opening (~15 seconds)</div>
              <p className="say-line">{s.opening}</p>
            </div>

            {s.branches.map((b) => (
              <div className="say-block" key={b.cue}>
                <div className="tag">If: {b.cue}</div>
                <p className="say-line">{b.line}</p>
              </div>
            ))}

            <div className="nt flush">
              <div className="nh">Capture the application &mdash; cell + email first, in this order</div>
              <div className="nb">{s.qualify}</div>
            </div>

            <div className="say-block">
              <div className="tag">{s.closeLbl}</div>
              <p className="say-line">{s.close}</p>
            </div>

            {s.objections.map((o) => (
              <div className="reb" key={o.q}>
                <div className="ask">If they say</div>
                <div className="askq">{o.q}</div>
                <div className="youlbl">You say</div>
                <blockquote>{o.a}</blockquote>
              </div>
            ))}
          </section>
        ))}

        {/* ───────────────────────── AFTER THE CALL ───────────────────────── */}
        <section id="after">
          <div className="kicker">
            <span className="n">After the call</span>
            <h2>Record what happened in WAVV</h2>
          </div>
          <p className="subhead">
            Every live call gets a disposition &mdash; it is what moves the merchant&rsquo;s card on
            the board. Pick the one that matches what happened.
          </p>
          {SETTER_DISPOSITIONS.map((d) => (
            <div className="reb" key={d.tag}>
              <div className="ask">{d.kind === "none" ? "Nothing moves" : `Card: ${d.move}`}</div>
              <div className="askq">{d.label}</div>
              <p className="plain">{d.when}</p>
            </div>
          ))}
        </section>

        <footer>
          One script. These are the same words as Setter Guide section 08, and the same three
          scripts are loaded in the WAVV dialer under Call Scripts. Internal reference &mdash; not a
          merchant-facing document.
        </footer>
      </div>
    </div>
  );
}
