// PartnersPage — public two-path partner program, in the "Momentum OS" design.
//   Path A — Working-capital partners (short-term business funding / MCA side).
//            COMPLIANCE: never the word "loan" anywhere in Path A copy.
//   Path B — Lending partners (term loans, LOC, equipment financing, SBA) — loan terms OK.
// The signup form posts to the `partner-signup` edge function, which records the chosen
// path as a "[path: …]" prefix on referral_partners.notes (no schema column for it).
// All page CSS is pt-/os- prefixed on purpose: this page injects unlayered <style>, which
// outranks any Tailwind utility sharing a class name (memory unlayered-css-beats-tailwind).
import { useState } from "react";
import ScrollToTop from "../components/ui/ScrollToTop";
import SEO from "../components/seo/SEO";
import { OS_CSS, useOSFonts, OSSection, Eyebrow, Display, Lede } from "../components/landing/os/OSKit";
import OSNav from "../components/landing/os/OSNav";
import OSFooter from "../components/landing/os/OSFooter";
import supabase from "../supabase";
import { trackLead } from "../lib/measure";
import { PARTNER_TYPES, type PartnerPath } from "../services/referralService";

const PATH_OPTIONS: { value: PartnerPath; label: string }[] = [
  { value: "working_capital", label: "Working-capital partner (short-term business funding)" },
  { value: "lending", label: "Lending partner (term loans, lines of credit, equipment, SBA)" },
  { value: "both", label: "Both" },
];

const TYPE_GROUPS: { label: string; path: PartnerPath }[] = [
  { label: "Working-capital partners", path: "working_capital" },
  { label: "Lending partners", path: "lending" },
  { label: "Other", path: "both" },
];

const BOTH_PATHS = [
  "No cost to you or your client",
  "Paid 5 business days after we're paid",
  "Simple written partner agreement",
  "Status updates on every file",
];

const STEPS = [
  { code: "01", title: "Send the intro", body: "Make an introduction or share your partner link. That's all we need from you." },
  { code: "02", title: "We qualify & package", body: "Our team does all the qualifying, packaging and closing. Your client is never charged an upfront fee." },
  { code: "03", title: "You're kept updated", body: "We'll tell you where the file stands, and when your client is funded." },
  { code: "04", title: "You get paid", body: "Your fee is paid within 5 business days after MFunding is paid by the funder or lender." },
];

const FAQ = [
  {
    q: "Do my clients pay anything?",
    a: <>No. Your client is <strong>never charged an upfront fee</strong>, and there is <strong>no cost</strong> to you or to them. MFunding is compensated by the funder or lender.</>,
  },
  {
    q: "How do I get paid?",
    a: <>Under a simple written partner agreement. Your fee is paid within <strong>5 business days</strong> after MFunding is paid by the funder or lender on a funded transaction.</>,
  },
  {
    q: "What if my client isn't approved?",
    a: <>Then <strong>no fee</strong> is owed, and it costs neither you nor your client anything. Fees are paid only on funded transactions.</>,
  },
  {
    q: "I'm a CPA or accountant. Can I take a referral fee?",
    a: <>Professional rules may require you to <strong>disclose a referral fee to your client</strong>. If you'd rather not take one, you can choose to <strong>decline the fee</strong> and still refer.</>,
  },
  {
    q: "How do SBA referrals work?",
    a: <>On SBA loans, referral fees are paid <strong>only as permitted by SBA rules</strong> and are <strong>disclosed on SBA Form 159</strong>.</>,
  },
  {
    q: "Which path should I pick?",
    a: <>Pick the side your clients fit. If you see both kinds of businesses, choose <strong>Both</strong> on the form and we'll set you up for each.</>,
  },
];

interface FormState { name: string; company: string; path: PartnerPath; partner_type: string; email: string; phone: string; notes: string }
const EMPTY: FormState = { name: "", company: "", path: "working_capital", partner_type: "merchant_services", email: "", phone: "", notes: "" };

export default function PartnersPage() {
  useOSFonts();
  const [form, setForm] = useState<FormState>(EMPTY);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function set<K extends keyof FormState>(k: K, v: FormState[K]) { setForm((f) => ({ ...f, [k]: v })); }

  /** "Join this path" — preselect the path (and a matching type if the current one doesn't fit), then go to the form. */
  function choosePath(path: PartnerPath) {
    setForm((f) => {
      const current = PARTNER_TYPES.find((t) => t.value === f.partner_type);
      const fits = path === "both" || current?.path === path || current?.path === "both";
      const fallback = PARTNER_TYPES.find((t) => t.path === path)?.value ?? f.partner_type;
      return { ...f, path, partner_type: fits ? f.partner_type : fallback };
    });
    document.getElementById("apply")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const { data, error } = await supabase.functions.invoke("partner-signup", { body: form });
      if (error) throw new Error(error.message);
      if ((data as { error?: string })?.error) throw new Error((data as { error: string }).error);
      setSubmitted(true);
      trackLead("partners", "partner_signup");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="os-root">
      <style>{OS_CSS}</style>
      <style>{PARTNERS_CSS}</style>
      <SEO
        title="Partner Program — Refer a Business, Get Paid When It's Funded"
        description="Two ways to partner with Momentum Funding on business funding referrals. Working-capital partners earn 1 point per funded deal; lending partners earn 0.5% on funded term, line-of-credit and equipment financing. No cost to you or your client."
        keywords="business funding referral partner program, ISO partner program, merchant services referral, CPA referral fee, refer clients for business funding"
      />
      <ScrollToTop />
      <OSNav />

      {submitted ? (
        <OSSection tone="ink">
          <div className="pt-success">
            <span className="pt-success-mark" aria-hidden>✓</span>
            <h1 className="pt-success-title">THANKS, {form.name.split(" ")[0]?.toUpperCase()}.</h1>
            <p className="pt-success-body">
              We'll review your application and reach out with your written partner agreement and partner link.
            </p>
            <a href="/" className="pt-backlink">← Back to home</a>
          </div>
        </OSSection>
      ) : (
        <>
          {/* ── Hero ─────────────────────────────────────────────── */}
          <OSSection tone="ink">
            <div className="pt-head">
              <Eyebrow>PARTNER PROGRAM</Eyebrow>
              <h1 className="os-display">
                REFER A BUSINESS.<br /><span className="os-go">GET PAID WHEN IT'S FUNDED.</span>
              </h1>
              <Lede>
                Two ways to partner on business funding. Send us a business that needs capital. Our team qualifies,
                packages and closes, and <strong>you're paid when it funds.</strong>
              </Lede>
              <ul className="pt-chips" aria-label="Both paths include">
                {BOTH_PATHS.map((c) => <li key={c} className="pt-chip">✓ {c}</li>)}
              </ul>
              <div className="pt-hero-ctas">
                <a href="#paths" className="pt-btn pt-btn-go">Pick your path <span aria-hidden>↓</span></a>
                <a href="#apply" className="pt-btn pt-btn-ghost">Apply to partner</a>
              </div>
            </div>
          </OSSection>

          {/* ── Pick your path ───────────────────────────────────── */}
          <OSSection tone="panel" id="paths">
            <div className="pt-sec-head">
              <Eyebrow>PICK YOUR PATH</Eyebrow>
              <Display>TWO PATHS. <span className="os-go">ONE TEAM.</span></Display>
            </div>
            <div className="pt-paths">
              {/* Path A — NEVER the word "loan" in this card. */}
              <article className={`pt-path ${form.path === "working_capital" ? "pt-path-on" : ""}`} aria-labelledby="path-a-title">
                <p className="pt-path-tag">PATH A</p>
                <h3 id="path-a-title" className="pt-path-title">Working-capital partners</h3>
                <p className="pt-path-sub">Short-term business funding · merchant cash advance</p>

                <h4 className="pt-path-label">Who it's for</h4>
                <ul className="pt-list">
                  <li>Merchant-services / card-processing agents</li>
                  <li>Trucking dispatchers and freight-factoring companies</li>
                  <li>Commercial truck &amp; business insurance agents</li>
                  <li>Restaurant / contractor distributors and equipment sellers</li>
                  <li>Brokers / ISOs with declines or overflow</li>
                </ul>

                <h4 className="pt-path-label">What you earn</h4>
                <div className="pt-earn">
                  <p className="pt-earn-big"><strong>1 point</strong> <span>of the funded amount, per funded deal</span></p>
                  <p className="pt-earn-ex">e.g. <strong>$500</strong> on a <strong>$50,000</strong> funding</p>
                  <p className="pt-earn-line">+ <strong>0.5 point</strong> on renewals of a merchant you referred, for <strong>12 months</strong> after first funding</p>
                  <p className="pt-earn-note">Brokers / ISOs sending packaged files: split terms by written agreement. Talk to us.</p>
                </div>

                <h4 className="pt-path-label">What to send us</h4>
                <ul className="pt-list">
                  <li>Owner's name and best phone number</li>
                  <li>Business name and roughly how much capital they're after</li>
                  <li>A line on what it's for</li>
                  <li>Brokers / ISOs: the packaged file</li>
                </ul>

                <button type="button" className="pt-btn pt-btn-go pt-path-cta" onClick={() => choosePath("working_capital")}>
                  Join as a working-capital partner <span aria-hidden>→</span>
                </button>
              </article>

              {/* Path B — loan terminology is correct here. */}
              <article className={`pt-path ${form.path === "lending" ? "pt-path-on" : ""}`} aria-labelledby="path-b-title">
                <p className="pt-path-tag">PATH B</p>
                <h3 id="path-b-title" className="pt-path-title">Lending partners</h3>
                <p className="pt-path-sub">Term loans · lines of credit · equipment financing · SBA</p>

                <h4 className="pt-path-label">Who it's for</h4>
                <ul className="pt-list">
                  <li>CPAs and bookkeepers</li>
                  <li>Business brokers (business-acquisition buyers)</li>
                  <li>Franchise consultants and franchise sales</li>
                  <li>Community bank &amp; credit union loan officers, for borrowers you can't approve</li>
                  <li>Commercial real estate and insurance agents</li>
                </ul>

                <h4 className="pt-path-label">What you earn</h4>
                <div className="pt-earn">
                  <p className="pt-earn-big"><strong>0.5%</strong> <span>of the funded amount</span></p>
                  <p className="pt-earn-ex">e.g. <strong>$500</strong> on a <strong>$100,000</strong> loan</p>
                  <p className="pt-earn-line">On <strong>term loans</strong>, <strong>lines of credit</strong> and <strong>equipment financing</strong></p>
                  <p className="pt-earn-note"><strong>SBA:</strong> referral fees are paid only as permitted by SBA rules and disclosed on SBA Form 159.</p>
                  <p className="pt-earn-note"><strong>CPAs / accountants:</strong> professional rules may require disclosing a referral fee to your client. You can choose to decline the fee.</p>
                </div>

                <h4 className="pt-path-label">What to send us</h4>
                <ul className="pt-list">
                  <li>Borrower's name and best contact</li>
                  <li>Business name, the financing they need and what it's for</li>
                  <li>Anything you already know, like why the bank passed</li>
                </ul>

                <button type="button" className="pt-btn pt-btn-go pt-path-cta" onClick={() => choosePath("lending")}>
                  Join as a lending partner <span aria-hidden>→</span>
                </button>
              </article>
            </div>
            <p className="pt-clients">
              <strong>Funded clients:</strong> $100 gift card for each business you refer that we fund.
            </p>
          </OSSection>

          {/* ── How it works ─────────────────────────────────────── */}
          <OSSection tone="ink">
            <div className="pt-sec-head">
              <Eyebrow>HOW IT WORKS</Eyebrow>
              <Display>YOU INTRODUCE. <span className="os-go">WE DO THE REST.</span></Display>
            </div>
            <ol className="pt-steps">
              {STEPS.map((p) => (
                <li className="pt-perk" key={p.code}>
                  <span className="pt-perk-code" aria-hidden>{p.code}</span>
                  <p className="pt-perk-title">{p.title}</p>
                  <p className="pt-perk-body">{p.body}</p>
                </li>
              ))}
            </ol>
          </OSSection>

          {/* ── FAQ (accordions, closed by default) ──────────────── */}
          <OSSection tone="panel">
            <div className="pt-sec-head">
              <Eyebrow>FAQ</Eyebrow>
              <Display>QUESTIONS PARTNERS ASK</Display>
            </div>
            <div className="pt-faq">
              {FAQ.map((f) => (
                <details key={f.q} className="pt-faq-item">
                  <summary className="pt-faq-q">{f.q}<span className="pt-faq-plus" aria-hidden>+</span></summary>
                  <p className="pt-faq-a">{f.a}</p>
                </details>
              ))}
            </div>
          </OSSection>

          {/* ── Signup form ──────────────────────────────────────── */}
          <OSSection tone="ink" id="apply">
            <div className="pt-wrap">
              <form onSubmit={handleSubmit} className="pt-formcard" aria-labelledby="apply-title">
                <h2 id="apply-title" className="pt-form-title">APPLY TO PARTNER</h2>
                <div className="pt-row2">
                  <label className="pt-field">
                    <span className="pt-flabel">Your name *</span>
                    <input required autoComplete="name" value={form.name} onChange={(e) => set("name", e.target.value)} className="pt-input" />
                  </label>
                  <label className="pt-field">
                    <span className="pt-flabel">Company</span>
                    <input autoComplete="organization" value={form.company} onChange={(e) => set("company", e.target.value)} className="pt-input" />
                  </label>
                  <label className="pt-field">
                    <span className="pt-flabel">Email *</span>
                    <input required type="email" autoComplete="email" value={form.email} onChange={(e) => set("email", e.target.value)} className="pt-input" />
                  </label>
                  <label className="pt-field">
                    <span className="pt-flabel">Phone</span>
                    <input type="tel" autoComplete="tel" value={form.phone} onChange={(e) => set("phone", e.target.value)} className="pt-input" />
                  </label>
                  <label className="pt-field pt-span2">
                    <span className="pt-flabel">Which path? *</span>
                    <select required value={form.path} onChange={(e) => set("path", e.target.value as PartnerPath)} className="pt-input pt-select">
                      {PATH_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  </label>
                  <label className="pt-field pt-span2">
                    <span className="pt-flabel">I'm a…</span>
                    <select value={form.partner_type} onChange={(e) => set("partner_type", e.target.value)} className="pt-input pt-select">
                      {TYPE_GROUPS.map((g) => (
                        <optgroup key={g.path} label={g.label}>
                          {PARTNER_TYPES.filter((t) => t.path === g.path).map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                        </optgroup>
                      ))}
                    </select>
                  </label>
                  <label className="pt-field pt-span2">
                    <span className="pt-flabel">Anything else?</span>
                    <textarea value={form.notes} onChange={(e) => set("notes", e.target.value)} className="pt-input pt-textarea"
                      placeholder="e.g. the kinds of businesses you work with, or roughly how many you see a month" />
                  </label>
                </div>
                {error && <p className="pt-error" role="alert">{error}</p>}
                <button type="submit" disabled={submitting} className="pt-submit">
                  {submitting ? "Submitting…" : "Apply to partner"}
                  <span aria-hidden>→</span>
                </button>
              </form>

              <p className="pt-fine os-mono">
                Fees are paid only on funded transactions, under a written partner agreement, and only where permitted by law.
                MFunding is a broker and does not make loans or advances.
              </p>
              <p className="pt-fine os-mono">MFunding is a brand of Agentic Voice Inc.</p>
            </div>
          </OSSection>
        </>
      )}
      <OSFooter />
    </div>
  );
}

const PARTNERS_CSS = `
.pt-wrap{max-width:720px;margin:0 auto}
.pt-head{text-align:center;max-width:860px;margin:0 auto}
.pt-head .os-eyebrow,.pt-head .os-lede{margin-inline:auto}
.pt-head .os-lede{max-width:40em}
.pt-sec-head{text-align:center;margin-bottom:32px}
.pt-sec-head .os-eyebrow{margin-inline:auto}

#paths,#apply{scroll-margin-top:72px}

/* hero chips + CTAs */
.pt-chips{list-style:none;padding:0;margin:24px auto 0;display:flex;flex-wrap:wrap;justify-content:center;gap:8px}
.pt-chip{font-family:'Space Mono','Space Mono Fallback',monospace;font-size:12px;letter-spacing:.02em;color:var(--tx);
  border:1px solid var(--hair);background:var(--panel);border-radius:999px;padding:7px 12px}
.pt-hero-ctas{display:flex;flex-wrap:wrap;justify-content:center;gap:12px;margin-top:28px}
.pt-btn{display:inline-flex;align-items:center;justify-content:center;gap:10px;font-weight:700;font-size:15px;
  padding:14px 22px;border-radius:10px;text-decoration:none;cursor:pointer;border:1px solid transparent;
  font-family:'Inter','Inter Fallback',sans-serif;transition:transform .15s,box-shadow .15s,border-color .15s}
.pt-btn-go{background:var(--go);color:var(--on-green);box-shadow:0 10px 30px -8px rgba(22,217,146,.5)}
.pt-btn-go:hover{transform:translateY(-2px);box-shadow:0 16px 40px -10px rgba(22,217,146,.6)}
.pt-btn-ghost{background:transparent;color:var(--tx);border-color:var(--hair)}
.pt-btn-ghost:hover{border-color:var(--go-text)}
.pt-btn:focus-visible,.pt-faq-q:focus-visible{outline:2px solid var(--go-text);outline-offset:3px}

/* path cards */
.pt-paths{display:grid;grid-template-columns:1fr 1fr;gap:18px;max-width:1080px;margin:0 auto}
.pt-path{display:flex;flex-direction:column;background:linear-gradient(180deg,var(--panel),var(--panel2));
  border:1px solid var(--hair);border-radius:16px;padding:28px 26px;transition:border-color .2s,box-shadow .2s}
.pt-path-on{border-color:var(--go-text);box-shadow:0 0 0 1px var(--go-text),0 20px 50px -24px rgba(22,217,146,.45)}
.pt-path-tag{font-family:'Space Mono','Space Mono Fallback',monospace;font-weight:700;font-size:12px;letter-spacing:.14em;color:var(--go-text);margin:0}
.pt-path-title{font-family:'Anton','Anton Fallback',sans-serif;font-size:30px;line-height:1.05;letter-spacing:.01em;color:var(--tx);
  margin:8px 0 6px;text-transform:uppercase}
.pt-path-sub{font-size:14px;color:var(--muted);margin:0 0 6px}
.pt-path-label{font-family:'Space Mono','Space Mono Fallback',monospace;font-weight:700;font-size:12px;letter-spacing:.1em;
  text-transform:uppercase;color:var(--muted);margin:22px 0 10px}
.pt-list{list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:7px}
.pt-list li{position:relative;padding-left:18px;font-size:14.5px;line-height:1.45;color:var(--lede)}
.pt-list li::before{content:"";position:absolute;left:0;top:.55em;width:7px;height:7px;border-radius:2px;background:var(--go-text)}
.pt-earn{border:1px solid var(--hair);border-radius:12px;background:var(--ink2);padding:16px 18px}
.pt-earn p{margin:0}
.pt-earn strong{color:var(--tx)}
.pt-earn-big{font-size:15px;color:var(--lede)}
.pt-earn-big strong{font-family:'Anton','Anton Fallback',sans-serif;font-weight:400;font-size:34px;letter-spacing:.01em;color:var(--go-text);
  text-shadow:0 0 30px rgba(22,217,146,.22);margin-right:6px}
.pt-earn-ex{font-family:'Space Mono','Space Mono Fallback',monospace;font-size:13px;color:var(--lede);margin-top:6px !important}
.pt-earn-line{font-size:14px;line-height:1.5;color:var(--lede);margin-top:10px !important}
.pt-earn-note{font-size:13px;line-height:1.5;color:var(--muted);margin-top:10px !important;
  padding-top:10px;border-top:1px dashed var(--hair)}
.pt-path-cta{margin-top:auto;width:100%}
.pt-path ul:last-of-type{margin-bottom:24px}
.pt-clients{text-align:center;font-size:14px;color:var(--lede);margin:24px auto 0;max-width:720px}
.pt-clients strong{color:var(--tx)}

/* how it works */
.pt-steps{list-style:none;padding:0;margin:0 auto;display:grid;grid-template-columns:repeat(4,1fr);gap:14px;max-width:1080px}
.pt-perk{background:linear-gradient(180deg,var(--panel),var(--panel2));border:1px solid var(--hair);
  border-radius:14px;padding:22px 20px}
.pt-perk-code{font-family:'Anton','Anton Fallback',sans-serif;font-size:28px;line-height:1;color:var(--go-text);
  text-shadow:0 0 30px rgba(22,217,146,.22)}
.pt-perk-title{font-family:'Space Mono','Space Mono Fallback',monospace;font-weight:700;font-size:14px;letter-spacing:.03em;color:var(--tx);margin:14px 0 8px}
.pt-perk-body{font-size:13.5px;line-height:1.5;color:var(--lede);margin:0}

/* faq */
.pt-faq{max-width:760px;margin:0 auto;display:flex;flex-direction:column;gap:10px}
.pt-faq-item{border:1px solid var(--hair);border-radius:12px;background:linear-gradient(180deg,var(--panel),var(--panel2))}
.pt-faq-q{list-style:none;cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:16px;
  padding:16px 20px;font-weight:600;font-size:15px;color:var(--tx);border-radius:12px}
.pt-faq-q::-webkit-details-marker{display:none}
.pt-faq-plus{font-family:'Space Mono','Space Mono Fallback',monospace;font-size:18px;color:var(--go-text);transition:transform .2s}
.pt-faq-item[open] .pt-faq-plus{transform:rotate(45deg)}
.pt-faq-a{margin:0;padding:0 20px 18px;font-size:14.5px;line-height:1.6;color:var(--lede)}
.pt-faq-a strong{color:var(--tx)}

/* form */
.pt-formcard{background:linear-gradient(180deg,var(--panel),var(--panel2));border:1px solid var(--hair);
  border-radius:16px;padding:28px;scroll-margin-top:90px}
.pt-form-title{font-family:'Space Mono','Space Mono Fallback',monospace;font-weight:700;font-size:14px;letter-spacing:.1em;color:var(--tx);margin:0 0 20px}
.pt-row2{display:grid;grid-template-columns:1fr 1fr;gap:16px}
.pt-field{display:flex;flex-direction:column;gap:7px}
.pt-span2{grid-column:1 / -1}
.pt-flabel{font-size:13px;font-weight:500;color:var(--muted)}
.pt-input{width:100%;padding:12px 14px;border-radius:10px;border:1px solid var(--hair);
  background:var(--ink2);color:var(--tx);font-size:15px;font-family:'Inter','Inter Fallback',sans-serif;
  transition:border-color .15s,box-shadow .15s;outline:none}
.pt-input::placeholder{color:var(--faint)}
.pt-input:focus{border-color:var(--go-text);box-shadow:0 0 0 3px rgba(22,217,146,.12)}
.pt-textarea{resize:vertical;min-height:80px}
.pt-select{appearance:none;cursor:pointer;
  background-image:url("data:image/svg+xml,%3csvg xmlns='http://www.w3.org/2000/svg' fill='none' viewBox='0 0 20 20'%3e%3cpath stroke='%238695A6' stroke-linecap='round' stroke-linejoin='round' stroke-width='1.5' d='M6 8l4 4 4-4'/%3e%3c/svg%3e");
  background-position:right .8rem center;background-repeat:no-repeat;background-size:1.2em 1.2em;padding-right:2.4rem}
.pt-select option,.pt-select optgroup{background:var(--ink2);color:var(--tx)}
.pt-error{color:#e0554f;font-size:14px;margin:16px 0 0}
.pt-submit{width:100%;margin-top:18px;background:var(--go);color:var(--on-green);font-weight:700;
  font-size:15px;padding:15px 24px;border:none;border-radius:10px;cursor:pointer;
  display:inline-flex;align-items:center;justify-content:center;gap:10px;
  box-shadow:0 10px 30px -8px rgba(22,217,146,.5);transition:transform .15s,box-shadow .15s}
.pt-submit:hover:not(:disabled){transform:translateY(-2px);box-shadow:0 16px 40px -10px rgba(22,217,146,.6)}
.pt-submit:disabled{opacity:.65;cursor:not-allowed}
.pt-fine{text-align:center;font-size:12px;line-height:1.6;letter-spacing:.03em;color:var(--faint);margin:18px 0 0}

/* success */
.pt-success{text-align:center;max-width:520px;margin:0 auto;padding:40px 20px}
.pt-success-mark{display:inline-grid;place-items:center;width:64px;height:64px;border-radius:50%;
  background:var(--go);color:var(--on-green);font-size:30px;font-weight:700;margin-bottom:22px}
.pt-success-title{font-family:'Anton','Anton Fallback',sans-serif;font-size:30px;letter-spacing:.01em;color:var(--tx);margin:0 0 12px}
.pt-success-body{font-size:16px;line-height:1.55;color:var(--lede);margin:0 0 20px}
.pt-backlink{color:var(--go-text);text-decoration:none;font-weight:600;font-size:14px}
.pt-backlink:hover{text-decoration:underline}

@media (max-width:960px){
  .pt-steps{grid-template-columns:1fr 1fr}
}
@media (max-width:760px){
  .pt-paths{grid-template-columns:1fr}
}
@media (max-width:640px){
  .pt-steps{grid-template-columns:1fr}
  .pt-row2{grid-template-columns:1fr}
  .pt-path{padding:22px 18px}
  .pt-path-title{font-size:26px}
  .pt-formcard{padding:22px 18px}
}
`;
