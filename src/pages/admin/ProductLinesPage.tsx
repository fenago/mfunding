// ─────────────────────────────────────────────────────────────────────────────
// Momentum Product Lines — /admin/products
//
// The Funder Cheat Sheet answers "which funder takes this deal". This page
// answers the question that comes before it: "what do we SELL, and who is
// behind each thing we sell".
//
// One tab per product line. Every line shows a PRIMARY and a SECONDARY funder
// in the same shape, and every funder slot carries the mapping back — the
// lender record it points at, the documents the figures came from, whether we
// can submit today, what we get paid, and what we do not know.
//
// The design decision that matters: GAPS ARE RENDERED, not hidden. A missing
// FICO floor prints as "not recorded" in warning colour rather than being left
// off the table, because a product sheet that lists only what we hold reads as
// complete and a closer then quotes a figure we never had. Several funders
// here have holes in exactly the fields a closer would assume are filled.
// ─────────────────────────────────────────────────────────────────────────────
import { useEffect, useState } from "react";
import supabase from "@/supabase";
import { FunderDisclosureStyles } from "@/components/admin/funder/styles";
import { Alert, Checklist, PlaybookStyles, Sec, type CheckItem } from "@/components/admin/funder/playbook";
import { BittySpreadCalc } from "@/components/admin/funder/BittySpreadCalc";
import { LendiniSpreadCalc } from "@/components/admin/funder/LendiniSpreadCalc";
import { WorkingCapitalCalc } from "@/components/admin/funder/WorkingCapitalCalc";
import { TermLocCalc } from "@/components/admin/funder/TermLocCalc";
import { SosLookup } from "@/components/admin/products/SosLookup";
import { COMING_SOON_LINES, LINES, ONE_WEST_CATCH_ALL, ONE_WEST_NOTES_RULE, OUR_LOAN_TEMPLATE, OUR_MCA_V2_TEMPLATE, type AppLink, type ComingSoonLine, type FunderSlot, type ProductLine } from "@/components/admin/products/lines";
import { PortalLogin, type CredState, type PortalCredRow } from "@/components/admin/products/PortalLogin";
import { PosterHandout } from "@/components/admin/products/PosterHandout";
import { LineFlowView } from "@/components/admin/products/LineFlowView";
import { BigPicture } from "@/components/admin/products/BigPicture";
import { MarketplacesPanel } from "@/components/admin/products/MarketplacesPanel";

function Slot({
  slot,
  creds,
  allEmpty,
  last,
}: {
  slot: FunderSlot;
  creds: CredState;
  allEmpty: boolean;
  /** Rendered as a last resort rather than a ranked funder. */
  last?: boolean;
}) {
  // Every card starts shut, the primary included. A closed card still carries
  // what it pays and how the file goes out (see `fp-pshut` below), so nothing
  // a scan needs is behind the click.
  const [open, setOpen] = useState(false);

  // What a closed card still has to say. Collapsing a card must not hide
  // whether we can submit to this funder or what it pays — those are the two
  // things somebody scanning the page is looking for.
  const howOut = slot.routes
    .map((r) => (r.kind === "email" ? r.value : r.kind === "selfserve" ? "merchant self-serve link" : "portal"))
    .join(" · ");

  return (
    <div className={`fp-pcard ${last ? "lastres" : slot.role === "Primary" ? "adv" : "spec"}`}>
      <button type="button" className="fp-ptoggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <div className="fp-ptop">
          <div>
            <span className="fp-pname">{slot.name}</span>
            <span className="fp-pkind">{last ? "Last resort" : slot.role}</span>
          </div>
          <div style={{ textAlign: "right" }}>
            <div className={`fp-vtag ${slot.liveToday ? "pref" : "no"}`}>
              {slot.liveToday ? "Can submit today" : "Cannot submit"}
            </div>
            <div className="fp-pmore">{open ? "Hide detail" : "Show detail"}</div>
          </div>
        </div>
      </button>

      <QuickLinks slot={slot} />

      {/* The tutorial sits outside the collapse: a closer looking for "how do I
          submit to this funder" must find it without opening the card. */}
      {slot.tutorial ? (
        <a className="fp-tutorial" href={slot.tutorial.url} target="_blank" rel="noreferrer">
          <span className="fp-tutorial-ic" aria-hidden="true">▶</span>
          <span>
            <b>{slot.tutorial.label}</b>
            {slot.tutorial.note ? <span className="fp-tutorial-note">{slot.tutorial.note}</span> : null}
          </span>
        </a>
      ) : null}

      {/* The product map also sits outside the collapse — "can 1 West take
          this?" is a question asked before anybody opens the detail. */}
      {slot.productMap?.length ? (
        <details className="fp-pmap">
          <summary className="fp-pmap-sum">What {slot.shortName ?? slot.name} can take — product map</summary>
          <div className="fp-pmap-scroll">
            <table className="fp-pmap-tab">
              <thead>
                <tr>
                  <th>{slot.shortName ?? slot.name} product</th>
                  <th>Their range</th>
                  <th>Momentum line</th>
                  <th>Where {slot.shortName ?? slot.name} sits</th>
                </tr>
              </thead>
              <tbody>
                {slot.productMap.map((r) => (
                  <tr key={r.product} className={r.primary ? "fp-pmap-pri" : r.stop ? "fp-pmap-stop" : r.soon ? "fp-pmap-soon" : undefined}>
                    <td><b>{r.product}</b>{r.inferred ? <span className="fp-unver">inferred</span> : null}</td>
                    <td>{r.range}</td>
                    <td>{r.line}</td>
                    <td><b>{r.position}</b></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {slot.productMapNote ? <div className="fp-pmap-note">{slot.productMapNote}</div> : null}
        </details>
      ) : null}

      {open ? null : (
        <div className="fp-pshut">
          <b>{slot.pay.headline}</b> · {howOut}
        </div>
      )}

      {open ? (
      <>
      <div className="fp-pline">
        <span className="fp-plk">Status</span>
        {slot.liveNote}
      </div>

      <div className="fp-pline">
        <span className="fp-plk">How the file goes out</span>
        {slot.routes.map((r) => (
          <div key={r.value} style={{ marginTop: 3 }}>
            <b>{r.kind === "selfserve" ? "Merchant self-serve link" : r.kind === "email" ? "Email" : "Portal"}</b> —{" "}
            {r.kind === "email" ? (
              <a className="fp-link" href={`mailto:${r.value}`}>{r.value}</a>
            ) : r.value.startsWith("http") ? (
              <a className="fp-link" href={r.value} target="_blank" rel="noreferrer">{r.value}</a>
            ) : (
              <span className="mono">{r.value}</span>
            )}
            {r.note ? <span style={{ color: "var(--ink-soft)" }}> · {r.note}</span> : null}
          </div>
        ))}
      </div>

      <PortalLogin
        lenderId={slot.lenderId}
        funderName={slot.name}
        portal={slot.portal}
        portalNote={slot.portalNote}
        creds={creds}
        allEmpty={allEmpty}
      />

      <div className="fp-ckgroup">Credit box — what they will look at</div>
      <div className="fp-rows">
        {slot.box.map((b) => (
          <Row key={b.k} k={b.k} v={b.v} missing={b.missing} />
        ))}
      </div>

      <div className="fp-ckgroup">What the merchant pays</div>
      <div className="fp-rows">
        {slot.pricing.map((p) => (
          <Row key={p.k} k={p.k} v={p.v} missing={p.missing} />
        ))}
      </div>

      <div className="fp-ckgroup">What we earn</div>
      <div className="fp-pline">
        <span className="fp-plk">Headline</span>
        <b style={{ fontSize: 15 }}>{slot.pay.headline}</b>
      </div>
      <div className="fp-pline">
        <span className="fp-plk">Basis</span>
        {slot.pay.basis}
      </div>
      <div className="fp-pline">
        <span className="fp-plk">When</span>
        {slot.pay.timing}
      </div>

      <div className="fp-pline">
        <span className="fp-plk">Track record</span>
        {slot.track}
      </div>

      {slot.contacts.length > 0 ? (
        <div className="fp-pline">
          <span className="fp-plk">Who to call</span>
          {slot.contacts.map((c) => (
            <div key={c.name} style={{ marginTop: 2 }}>
              <b>{c.name}</b>
              {c.title ? <span style={{ color: "var(--ink-soft)" }}> · {c.title}</span> : null}
              {c.email ? <> · <a className="fp-link" href={`mailto:${c.email}`}>{c.email}</a></> : null}
              {c.phone ? <> · <a className="fp-link" href={`tel:${c.phone.replace(/[^\d+]/g, "")}`}>{c.phone}</a></> : null}
            </div>
          ))}
        </div>
      ) : (
        <div className="fp-pline">
          <span className="fp-plk">Who to call</span>
          <span className="fp-miss">No named contact recorded — submissions inbox only.</span>
        </div>
      )}

      <div className="fp-ckgroup">Where these numbers come from</div>
      <div className="fp-pline">
        <ul className="fp-evid">
          {slot.evidence.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      </div>

      <div className="fp-gapbox">
        <b>What we do NOT know about {slot.name}</b>
        <ul>
          {slot.gaps.map((g) => (
            <li key={g}>{g}</li>
          ))}
        </ul>
      </div>
      </>
      ) : null}
    </div>
  );
}

function Row({ k, v, missing }: { k: string; v: string; missing?: boolean }) {
  return (
    <>
      <div className="fp-rk">{k}</div>
      <div className="fp-rv">{missing ? <span className="fp-miss">{v}</span> : v}</div>
    </>
  );
}

/**
 * Which sections start open, and a memory of what this person last had open.
 *
 * NOTHING starts open. Owner's rule for this page: every accordion is closed
 * on arrival, so the tab opens as a list of headings and the reader picks.
 * The remembered state still applies on a RETURN visit — it only ever holds
 * what this person opened themselves — and the storage key is versioned so
 * that the sections an earlier default opened for them do not survive as a
 * "preference" they never expressed.
 */
function useSections(lineId: string, hasCalc: boolean) {
  const key = `mf.productline.${lineId}.open.v3`;
  const base: Record<string, boolean> = {
    who: false,
    flow: false,
    funders: false,
    calc: false,
    checklist: false,
    questions: false,
  };

  const [open, setOpen] = useState<Record<string, boolean>>(() => {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw) return { ...base, ...(JSON.parse(raw) as Record<string, boolean>) };
    } catch {
      // Storage unavailable. The defaults are fine and nothing of record
      // lives here, so there is nothing to warn anybody about.
    }
    return base;
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(key, JSON.stringify(open));
    } catch {
      // Same.
    }
  }, [key, open]);

  const toggle = (k: string) => setOpen((o) => ({ ...o, [k]: !o[k] }));
  const setAll = (v: boolean) =>
    setOpen({ who: v, flow: v, funders: v, calc: hasCalc ? v : false, checklist: v, questions: v });

  return { open, toggle, setAll };
}

/** Every link a closer needs for one funder — where to log in, what to send the
 *  merchant, where the file goes. Rendered outside every collapse. */
function QuickLinks({ slot, label }: { slot: FunderSlot; label?: string }) {
  return (
      <div className="fp-qlinks">
          {label ? <span className="fp-qlabel">{label}</span> : null}
          {label && slot.tutorial ? (
            <a className="fp-qlink login" href={slot.tutorial.url} target="_blank" rel="noreferrer">▶ Step-by-step tutorial</a>
          ) : null}
          {slot.portal.filter((p) => !slot.routes.some((r) => r.kind === "selfserve" && r.value === p.url)).map((p) => (
            <a key={p.url} className="fp-qlink login" href={p.url} target="_blank" rel="noreferrer" title={p.note}>
              {p.signup ? "📝 Broker sign-up form" : "🔑 Broker login"} · {p.label}{p.unverified ? " (unverified)" : ""}
            </a>
          ))}
          {(slot.applications ?? []).map((a) => <AppChip key={a.label} a={a} />)}
          {slot.routes.map((r, i) =>
            r.kind === "email" ? (
              <a key={r.value} className="fp-qlink mail" href={`mailto:${r.value}`} title={r.note}>✉ {r.value}</a>
            ) : r.kind === "selfserve" && r.value.startsWith("http") ? (
              <a key={r.value} className="fp-qlink send" href={r.value} target="_blank" rel="noreferrer" title={r.note}>
                🔗 {i === slot.routes.findIndex((x) => x.kind === "selfserve") ? "Partner application link · send to merchant" : "Co-branded partner page"}
              </a>
            ) : null,
          )}
        </div>
  );
}

/** One application chip. Kept visibly distinct from logins (🔑) and partner links (🔗). */
function AppChip({ a }: { a: AppLink }) {
  const req = a.required === "required" ? "required" : a.required === "accepted" ? "accepted" : a.required === "not-used" ? "not used" : "";
  const title = [a.product ? `For: ${a.product}` : "", req ? `Funder: ${req}` : "", a.note ?? "", a.unverified ? "UNVERIFIED — open it before you rely on it." : ""]
    .filter(Boolean)
    .join("\n");
  const who = a.kind === "ours" ? "Our application" : a.kind === "merchant-link" ? "Merchant applies" : a.kind === "funder" ? "Funder's application" : "";
  const text = a.kind === "wrong" ? `⛔ ${a.label}` : a.kind === "missing" ? `⚠ ${a.label}` : `📄 ${who} · ${a.label}${a.unverified ? " (unverified)" : ""}`;
  if (!a.url) {
    return (
      <span className={`fp-qlink fp-app fp-app-${a.kind}`} title={title} tabIndex={0}>
        {text}
      </span>
    );
  }
  const internal = a.url.startsWith("/");
  return (
    <a className={`fp-qlink fp-app fp-app-${a.kind}`} href={a.url} target="_blank" rel={internal ? undefined : "noreferrer"} title={title}>
      {text}
    </a>
  );
}

/** "Which application goes out on this line" — one sentence, plus our template links where they apply. */
function LineAppNote({ line }: { line: ProductLine }) {
  const n = line.applicationNote;
  if (!n) return null;
  return (
    <div className={`fp-appnote fp-appnote-${n.tone}`}>
      <span className="fp-qlabel">Application for this line</span>
      <span className="fp-appnote-t">{n.text}</span>
      {n.showMcaTemplate ? (
        <span className="fp-qlinks">
          <a className="fp-qlink fp-app fp-app-ours" href={OUR_MCA_V2_TEMPLATE.url} target="_blank" rel="noreferrer" title={`Our MCA application — ${OUR_MCA_V2_TEMPLATE.how}. Opens the template in VibeReach.`}>
            📄 Our application · {OUR_MCA_V2_TEMPLATE.label}
          </a>
        </span>
      ) : null}
      {n.showLoanTemplate ? (
        <span className="fp-qlinks">
          <a className="fp-qlink fp-app fp-app-ours" href={OUR_LOAN_TEMPLATE.url} target="_blank" rel="noreferrer" title={`Our loan application — ${OUR_LOAN_TEMPLATE.how}. Opens the template in VibeReach.`}>
            📄 Our application · {OUR_LOAN_TEMPLATE.label}
          </a>
        </span>
      ) : null}
    </div>
  );
}

/** A line that is NOT offered yet. No funders, no checklist, no Product Fit — just the status and why. */
function ComingSoonView({ line }: { line: ComingSoonLine }) {
  return (
    <section className="fp-soon" aria-label={`${line.name} — coming soon`}>
      <h2>{line.name}</h2>
      <p className="fp-role">{line.products}</p>
      <span className="fp-soon-badge">Coming soon · {line.status}</span>
      <dl>
        {line.points.map((x) => (
          <div key={x.k} style={{ display: "contents" }}>
            <dt>{x.k}</dt>
            <dd>{x.v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function LineView({ line, creds }: { line: ProductLine; creds: CredState }) {
  const { open, toggle, setAll } = useSections(line.id, Boolean(line.calculator));
  // RLS hands an unauthorised reader an empty list rather than an error, so a
  // page-wide zero is the one signal we have that the emptiness may not be real.
  const allEmpty = creds.s === "ok" && creds.rows.length === 0;
  // "Which of these two funders is this one for?" was the question the flat
  // list made a closer answer mid-call. A check now names its funder and the
  // list collapses into one block per funder, with everything that is true
  // either way sitting in a shared block at the top.
  const sectionFor = (f?: "primary" | "secondary" | "secondary2" | "last"): string | undefined => {
    if (!f) return undefined;
    const slot = f === "primary" ? line.primary : f === "secondary" ? line.secondary : f === "secondary2" ? line.secondary2 : line.lastResort;
    if (!slot) return undefined;
    const nm = slot.shortName ?? slot.name;
    return f === "last" ? `${nm} — only if it goes here, and it goes here last` : `${nm} only`;
  };

  const checks: CheckItem[] = line.checklist.map((c) => ({
    id: c.id,
    group: c.group,
    label: c.label,
    hard: c.hard,
    section: sectionFor(c.funder),
    // A check that turns on a list prints the list, and a check that needs a
    // tool gets the tool. Sending a closer to another tab mid-call to find out
    // what "prohibited" means, or which website holds Michigan's register, is
    // the same as not telling them.
    why:
      c.list || c.tool ? (
        <>
          {c.why}
          {c.list ? (
            <span className="fp-cklist">
              {c.list.map((x) => (
                <span className="fp-cktag" key={x}>
                  {x}
                </span>
              ))}
            </span>
          ) : null}
          {c.tool === "sos" ? <SosLookup /> : null}
        </>
      ) : (
        c.why
      ),
  }));

  return (
    <>
      <div className="fp-head">
        <div>
          <h2>{line.name}</h2>
          <p className="fp-role">{line.tagline}</p>
          <div className="fp-idchips">
            <span className="fp-idchip">{line.range}</span>
            <span className="fp-idchip">
              {line.vocab === "advance"
                ? "Advance · never call it a loan"
                : line.vocab === "credit"
                  ? "Credit · lending language"
                  : line.vocab === "relief"
                    ? "Relief · not a loan, not an advance, not ours to name"
                    : "Mixed"}
            </span>
            <span className="fp-idchip">{line.primary.name}</span>
            {line.secondary ? <span className="fp-idchip">{line.secondary.name}</span> : null}
            {line.secondary2 ? <span className="fp-idchip">{line.secondary2.name}</span> : null}
          </div>
          <LineAppNote line={line} />
          <div className="fp-headlinks">
            {[line.primary, line.secondary, line.secondary2, line.lastResort].filter((x): x is FunderSlot => !!x).map((f) => (
              <QuickLinks key={f.lenderId} slot={f} label={f.shortName ?? f.name} />
            ))}
          </div>
        </div>
        <PosterHandout lineId={line.id} lineName={line.name} />
      </div>

      <div className="fp-allbar">
        <button type="button" className="fp-allb" onClick={() => setAll(true)}>
          Expand all
        </button>
        <button type="button" className="fp-allb" onClick={() => setAll(false)}>
          Collapse all
        </button>
      </div>

      <Sec n={1} title="Who this is for" open={open.who} onToggle={() => toggle("who")}>
        <div className="fp-panel">
          <div className="fp-pline">{line.whoFor}</div>
        </div>
        {line.warning ? (
          <div style={{ marginTop: 12 }}>
            <Alert tone={line.warning.tone} title={line.warning.title}>
              <p>{line.warning.body}</p>
            </Alert>
          </div>
        ) : null}
      </Sec>

      <Sec
        n={2}
        title="Start to finish — the picture, the application, the documents"
        sub="who does what, what the application must capture, what each funder needs"
        open={open.flow}
        onToggle={() => toggle("flow")}
      >
        <LineFlowView lineId={line.id} />
      </Sec>

      <Sec
        n={3}
        title={line.secondary2 ? "The three funders behind it" : line.secondary ? "The two funders behind it" : "The funder behind it"}
        sub="mapped back to the record and the documents"
        open={open.funders}
        onToggle={() => toggle("funders")}
      >
        <Slot slot={line.primary} creds={creds} allEmpty={allEmpty} />
        {line.secondary ? (
          <>
            <Slot slot={line.secondary} creds={creds} allEmpty={allEmpty} />
            {line.secondary2 ? <Slot slot={line.secondary2} creds={creds} allEmpty={allEmpty} /> : null}
          </>
        ) : (
          // A line with one funder says so in words. Padding the slot with a
          // funder that cannot serve this borrower would read as cover and
          // send somebody down a dead end mid-call.
          <div style={{ marginTop: 14 }}>
            <Alert tone="warn" title="No secondary funder on this line">
              <p>{line.noSecondary}</p>
            </Alert>
          </div>
        )}

        {line.lastResort ? (
          <>
            <div className="fp-lastbar">
              Everything above first. This one <b>after</b> — and that ordering is a rule, not a preference.
            </div>
            <Slot slot={line.lastResort} creds={creds} allEmpty={allEmpty} last />
          </>
        ) : null}

        {/* Loanable and Elite Funders: after the direct funders and after 1 West. Not live until the setting says so. */}
        <MarketplacesPanel lineId={line.id} />
      </Sec>

      {line.calculator ? (
        <Sec
          n={4}
          title="Price it"
          sub={
            line.calculator === "wc"
              ? "the funder sets the rate here and pays us points off it"
              : line.calculator === "term"
                ? "both funders publish a grid — and the grids disagree enough to move a file"
                : "one of the two funders in the book whose margin we choose ourselves"
          }
          open={open.calc}
          onToggle={() => toggle("calc")}
        >
          {line.calculator === "bitty" ? (
            <BittySpreadCalc />
          ) : line.calculator === "lendini" ? (
            <LendiniSpreadCalc />
          ) : line.calculator === "term" ? (
            <TermLocCalc />
          ) : (
            <WorkingCapitalCalc />
          )}
        </Sec>
      ) : null}

      <Sec
        n={line.calculator ? 5 : 4}
        title="Submission checklist"
        sub={`${line.checklist.length} items${
          line.checklist.some((c) => c.funder) ? " · split by funder" : ""
        } · ticks are saved in this browser only`}
        open={open.checklist}
        onToggle={() => toggle("checklist")}
      >
        <Checklist storageKey={`mf.productline.${line.id}.v1`} items={checks} />
      </Sec>

      <Sec
        n={line.calculator ? 6 : 5}
        title="Open questions on this line"
        sub={`${line.openQuestions.length} · each one is a blocker for something`}
        open={open.questions}
        onToggle={() => toggle("questions")}
      >
        <div className="fp-panel">
          <div className="fp-ladder">
            {line.openQuestions.map((q) => (
              <div className="fp-rung" key={q}>
                <span className="fp-rnum" />
                <span>
                  <span className="fp-rq">{q}</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      </Sec>

      <div className="fp-foot">
        <b>How to read this page.</b> Every figure traces to the funder record or a document named under “Where these
        numbers come from”. Anything marked <span className="fp-miss">not recorded</span> is a real gap in what we
        hold, printed rather than hidden — do not fill it in from memory on a call. Nothing on this page is a
        quote to a merchant.
      </div>
    </>
  );
}

export default function ProductLinesPage() {
  const [tab, setTab] = useState(LINES[0].id);
  // The catch-all rule is reference, not active work: folded by default.
  const [nofitOpen, setNofitOpen] = useState(false);
  const line = LINES.find((l) => l.id === tab) ?? LINES[0];
  const soon = COMING_SOON_LINES.find((l) => l.id === tab);
  const [creds, setCreds] = useState<CredState>({ s: "load" });

  // One query for every funder on every line, rather than one per card. The
  // password is NOT in this select — `secret_id` is a vault pointer and the
  // plaintext only comes back from the audited RPC.
  useEffect(() => {
    let cancelled = false;
    const ids = [
      ...new Set(
        LINES.flatMap((l) => [l.primary.lenderId, l.secondary?.lenderId ?? "", l.secondary2?.lenderId ?? "", l.lastResort?.lenderId ?? ""]).filter(
          Boolean,
        ),
      ),
    ];
    void (async () => {
      const { data, error } = await supabase
        .from("funder_portal_credentials")
        .select("id, lender_id, label, portal_url, username, secret_id, mfa_note, login_note, last_confirmed_on")
        .in("lender_id", ids)
        .order("label");
      if (cancelled) return;
      // A failure must stay distinguishable from an empty result all the way
      // to the screen; collapsing them here is how "no login on file" gets
      // printed over a login that exists.
      setCreds(error ? { s: "fail", why: error.message } : { s: "ok", rows: (data ?? []) as PortalCredRow[] });
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="fcs">
      <FunderDisclosureStyles />
      <PlaybookStyles />
      <style>{EXTRA_CSS}</style>
      <div className="wrap">
        <header>
          <div className="brandrow">
            <span className="logo" aria-hidden="true" />
            <span className="brandname">Momentum Funding</span>
          </div>
          <p className="eyebrow" style={{ marginTop: 14 }}>
            Internal · Product Lines
          </p>
          <h1>What we sell</h1>
          <p>
            {LINES.length} product lines, each with a <b>primary</b> and a <b>secondary</b> funder behind it. Every
            number maps back to a funder record and the document it came from — and every gap in what we hold is
            printed rather than hidden.
          </p>
        </header>

        {/* The catch-all routing rule sits above every tab: it is the answer
            when a file fits none of them, so it cannot live inside one. */}
        <details className="fp-nofit" open={nofitOpen} onToggle={(e) => setNofitOpen(e.currentTarget.open)}>
          <summary className="fp-nofit-sum">
            <b>{ONE_WEST_CATCH_ALL.title}</b>
            <span className="fp-caret">{nofitOpen ? "Hide" : "Show +"}</span>
          </summary>
          <p>{ONE_WEST_CATCH_ALL.body}</p>
          <p>{ONE_WEST_NOTES_RULE}</p>
        </details>

        <BigPicture onPick={setTab} />

        <div className="tabs" role="tablist" aria-label="Product line">
          {LINES.map((l) => (
            <button
              key={l.id}
              type="button"
              role="tab"
              className="tab"
              aria-selected={tab === l.id}
              onClick={() => setTab(l.id)}
            >
              {l.tab}
            </button>
          ))}
          {COMING_SOON_LINES.map((l) => (
            <button
              key={l.id}
              type="button"
              role="tab"
              className="tab fp-soontab"
              aria-selected={tab === l.id}
              onClick={() => setTab(l.id)}
            >
              {l.tab}
            </button>
          ))}
        </div>

        {soon ? <ComingSoonView line={soon} /> : <LineView key={line.id} line={line} creds={creds} />}
      </div>
    </div>
  );
}

const EXTRA_CSS = `
.fcs .fp-unver{display:inline-block;margin-left:6px;padding:0 5px;border-radius:4px;background:var(--c-bg);color:var(--c);font-size:9.5px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;vertical-align:1px}
.fcs .fp-pnote{margin-top:3px;font-size:12px;color:var(--ink-soft);line-height:1.5}
.fcs .fp-secret{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;padding:1px 6px;border-radius:5px;background:var(--chip);border:1px solid var(--line-soft)}
.fcs .fp-pbtn{font:inherit;font-size:12px;font-weight:700;padding:3px 10px;border-radius:6px;border:1px solid var(--line);background:var(--panel);color:var(--ink);cursor:pointer}
.fcs .fp-pbtn:hover:not(:disabled){border-color:var(--accent);color:var(--accent-ink)}
.fcs .fp-pbtn:disabled{opacity:.55;cursor:default}
.fcs .fp-phint{font-size:11.5px;color:var(--ink-faint)}
.fcs .fp-perr{font-size:11.5px;font-weight:700;color:var(--d)}
.fcs .fp-link{color:var(--accent-ink);text-decoration:none;border-bottom:1px solid color-mix(in srgb,var(--accent) 40%,transparent)}
.fcs .fp-headlinks{margin-top:8px}.fcs .fp-headlinks .fp-qlinks{margin-top:6px;align-items:center}
.fcs .fp-qlabel{font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;color:var(--ink-soft);margin-right:2px}
.fcs .fp-qlinks{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0 0}
.fcs .fp-qlink{font-size:12.5px;font-weight:600;padding:4px 10px;border-radius:999px;border:1px solid var(--line);background:var(--panel);color:var(--ink);text-decoration:none;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fcs .fp-qlink:hover{border-color:var(--accent);color:var(--accent-ink)}
.fcs .fp-qlink.send{border-color:color-mix(in srgb,#2f9e44 45%,var(--line));color:#1f7a33}
.fcs .fp-qlink.login{border-color:color-mix(in srgb,var(--accent) 45%,var(--line))}
.fcs .fp-qlink.fp-app{border-style:dashed}
.fcs .fp-qlink.fp-app-ours{border-color:color-mix(in srgb,#5b4bc4 55%,var(--line));color:#4335a8}
.fcs .fp-qlink.fp-app-funder,.fcs .fp-qlink.fp-app-merchant-link{border-color:color-mix(in srgb,#0b7285 55%,var(--line));color:#0b6070}
.fcs .fp-qlink.fp-app-missing{border-style:solid;border-color:color-mix(in srgb,#e8a400 60%,var(--line));background:color-mix(in srgb,#e8a400 10%,var(--panel));color:#7a5600;cursor:help}
.fcs .fp-qlink.fp-app-wrong{border-style:solid;border-color:#c92a2a;background:color-mix(in srgb,#c92a2a 10%,var(--panel));color:#a51d1d;font-weight:800;cursor:help}
.fcs .fp-appnote{margin-top:10px;padding:8px 12px;border-radius:10px;border:1px solid var(--line);background:var(--panel);font-size:13px;line-height:1.45}
.fcs .fp-appnote-stop{border-color:#c92a2a;background:color-mix(in srgb,#c92a2a 7%,var(--panel))}
.fcs .fp-appnote .fp-qlabel{display:block;margin-bottom:2px}
.fcs .fp-appnote .fp-qlinks{margin-top:6px}
.fcs .fp-tutorial{display:flex;gap:12px;align-items:flex-start;margin:12px 0;padding:12px 14px;border:2px solid var(--accent);border-radius:12px;background:color-mix(in srgb,var(--accent) 8%,var(--panel));color:var(--ink);text-decoration:none}
.fcs .fp-tutorial:hover{background:color-mix(in srgb,var(--accent) 15%,var(--panel))}
.fcs .fp-tutorial b{display:block;color:var(--accent-ink);font-size:14.5px}
.fcs .fp-tutorial-ic{flex:0 0 30px;height:30px;border-radius:999px;background:var(--accent);color:#fff;display:inline-flex;align-items:center;justify-content:center;font-size:12px}
.fcs .fp-tutorial-note{display:block;margin-top:3px;font-size:12.5px;color:var(--ink-soft);line-height:1.45}
.fcs .fp-link:hover{border-bottom-color:var(--accent)}
.fcs .fp-evid{margin:0;padding-left:18px;font-size:12.5px;color:var(--ink-soft);line-height:1.6}
.fcs .fp-evid li{break-inside:avoid}
.fcs .fp-gapbox{margin:0;padding:13px 18px;background:var(--c-bg);border-top:1px solid var(--line)}
.fcs .fp-gapbox > b{display:block;font-size:12px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--c);margin-bottom:6px}
.fcs .fp-gapbox ul{margin:0;padding-left:18px;font-size:13px;line-height:1.6}
.fcs .fp-gapbox li + li{margin-top:3px}
.fcs .fp-ptoggle{display:block;width:100%;padding:0;font:inherit;color:inherit;background:none;border:0;cursor:pointer;text-align:left}
.fcs .fp-ptoggle:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.fcs .fp-pmore{margin-top:5px;font-size:10px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:var(--ink-faint)}
.fcs .fp-ptoggle:hover .fp-pmore{color:var(--accent-ink)}
.fcs .fp-pshut{padding:12px 18px 14px;font-size:12.5px;color:var(--ink-soft);line-height:1.5}
.fcs .fp-pshut b{color:var(--ink)}
.fcs .fp-pmap{margin:10px 18px 0;border:1px solid var(--line);border-radius:10px;background:var(--panel)}
.fcs .fp-pmap-sum{cursor:pointer;padding:8px 12px;font-size:13px;font-weight:800;color:var(--accent-ink)}
.fcs .fp-pmap[open] .fp-pmap-sum{border-bottom:1px solid var(--line-soft)}
.fcs .fp-pmap-scroll{overflow-x:auto}
.fcs .fp-pmap-tab{width:100%;border-collapse:collapse;font-size:12.5px;line-height:1.45}
.fcs .fp-pmap-tab th{text-align:left;padding:6px 10px;font-size:10.5px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--ink-faint);border-bottom:1px solid var(--line)}
.fcs .fp-pmap-tab td{padding:6px 10px;border-bottom:1px solid var(--line-soft);vertical-align:top;color:var(--ink)}
.fcs .fp-pmap-tab tr.fp-pmap-pri td{background:color-mix(in srgb,var(--accent) 10%,var(--panel))}
.fcs .fp-pmap-tab tr.fp-pmap-stop td{background:var(--d-bg);color:var(--d)}
.fcs .fp-pmap-tab tr.fp-pmap-soon td{background:var(--c-bg);color:var(--ink)}
.fcs .fp-pmap-tab tr.fp-pmap-soon td:last-child b{color:var(--c)}
.fcs .tab.fp-soontab{color:var(--c)}
.fcs .fp-soon{margin-top:18px;padding:16px 18px;border:2px dashed var(--c);border-radius:var(--radius);background:color-mix(in srgb,var(--c-bg) 60%,var(--panel))}
.fcs .fp-soon h2{margin:0}
.fcs .fp-soon-badge{display:inline-block;margin:8px 0 4px;padding:2px 10px;border-radius:999px;background:var(--c-bg);color:var(--c);border:1px solid var(--c);font-size:11px;font-weight:800;letter-spacing:.06em;text-transform:uppercase}
.fcs .fp-soon dl{margin:10px 0 0;display:grid;grid-template-columns:minmax(120px,180px) 1fr;gap:6px 14px;font-size:13px;line-height:1.5}
.fcs .fp-soon dt{font-weight:800;color:var(--ink)}
.fcs .fp-soon dd{margin:0;color:var(--ink)}
.fcs .fp-pmap-note{padding:8px 12px 10px;font-size:11.5px;color:var(--ink-soft);line-height:1.5}
.fcs .fp-nofit{margin:16px 0 0;padding:12px 16px;border:2px solid var(--accent);border-radius:var(--radius);background:color-mix(in srgb,var(--accent) 7%,var(--panel))}
.fcs .fp-nofit-sum{display:flex;align-items:center;gap:10px;cursor:pointer;list-style:none}
.fcs .fp-nofit-sum::-webkit-details-marker{display:none}
.fcs .fp-nofit-sum:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.fcs .fp-nofit-sum:hover .fp-caret{color:var(--accent-ink)}
.fcs .fp-nofit b{display:block;font-size:14.5px;color:var(--accent-ink)}
.fcs .fp-nofit p{margin:6px 0 0;font-size:13px;line-height:1.55;color:var(--ink)}
.fcs .fp-cklist{display:block;margin-top:6px}
.fcs .fp-cktag{display:inline-block;margin:0 4px 4px 0;padding:1px 7px;border-radius:5px;background:var(--d-bg);color:var(--d);border:1px solid color-mix(in srgb,var(--d) 25%,transparent);font-size:11.5px;font-weight:700;line-height:1.7}
.fcs .fp-lastbar{margin:14px 0 0;padding:9px 14px;border:1px dashed var(--line);border-bottom:none;
  border-radius:var(--radius) var(--radius) 0 0;background:var(--c-bg);color:var(--c);font-size:12.5px;line-height:1.5}
.fcs .fp-pcard.lastres{border-style:dashed;border-top-left-radius:0;border-top-right-radius:0;margin-top:0;opacity:.94}
.fcs .fp-sos{display:block;margin-top:7px;padding:9px 11px;border:1px solid var(--line-soft);border-radius:8px;background:var(--panel)}
.fcs .fp-soslab{display:block;font-size:10px;font-weight:800;letter-spacing:.09em;text-transform:uppercase;color:var(--ink-faint);margin-bottom:4px}
.fcs .fp-sossel{font:inherit;font-size:13px;font-weight:700;color:var(--ink);padding:4px 7px;border:1px solid var(--line);border-radius:6px;background:var(--panel);max-width:260px}
.fcs .fp-sossel:focus{outline:2px solid var(--accent);outline-offset:1px}
.fcs .fp-soshint{display:block;margin-top:5px;font-size:11.5px;color:var(--ink-faint);line-height:1.45}
.fcs .fp-soshit{margin-top:7px}
.fcs .fp-sosgo{display:inline-block;padding:4px 11px;border-radius:6px;background:var(--accent);color:var(--accent-ink);
  font-size:12.5px;font-weight:800;text-decoration:none}
.fcs .fp-sosgo:hover{filter:brightness(1.07)}
.fcs .fp-soswarn{display:inline-block;margin-left:7px;padding:1px 6px;border-radius:4px;background:var(--c-bg);color:var(--c);font-size:10px;font-weight:800;letter-spacing:.04em;text-transform:uppercase}
.fcs .fp-sosmeta{margin-top:6px;font-size:11.5px;color:var(--ink-soft);line-height:1.5}
.fcs .fp-sosmeta b{color:var(--c)}

/* ── merchant handout ── sits in the line header, outside every accordion ── */
.fcs .fp-post{flex:0 1 310px;padding:11px 13px;border:1px solid var(--line);border-radius:10px;background:var(--panel)}
.fcs .fp-post.held{border-style:dashed;border-color:color-mix(in srgb,var(--c) 45%,transparent);background:var(--c-bg)}
.fcs .fp-postlab{display:block;font-size:10px;font-weight:800;letter-spacing:.09em;text-transform:uppercase;color:var(--ink-faint)}
.fcs .fp-post.held .fp-postlab{color:var(--c)}
.fcs .fp-postrow{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:7px}
/* --ground, not #fff: the accent lightens in dark mode, where white on it
   stops being readable. The page background inverts with the theme, so the
   label stays legible on both. */
.fcs .fp-postpdf{display:inline-block;padding:5px 13px;border-radius:7px;background:var(--accent);color:var(--ground);
  font-size:13px;font-weight:800;text-decoration:none}
.fcs .fp-postpdf:hover{filter:brightness(1.07)}
.fcs .fp-postalt{font-size:12px;font-weight:700;color:var(--accent-ink);text-decoration:none;
  border-bottom:1px solid color-mix(in srgb,var(--accent) 40%,transparent)}
.fcs .fp-postalt:hover{border-bottom-color:var(--accent)}
.fcs .fp-postchips{display:flex;flex-wrap:wrap;gap:4px;margin-top:8px}
.fcs .fp-postchip{padding:1px 7px;border-radius:5px;background:var(--chip);color:var(--chip-ink);
  font-size:10.5px;font-weight:700;line-height:1.7}
.fcs .fp-postwhy{margin-top:6px;font-size:12px;color:var(--ink-soft);line-height:1.5}
.fcs .fp-post.held .fp-postwhy{color:var(--ink)}
.fcs .fp-postpath{margin-top:7px;font-size:11px;color:var(--ink-faint);line-height:1.5}
`;
