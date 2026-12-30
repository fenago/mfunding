// ─────────────────────────────────────────────────────────────────────────────
// THE setter call script — the ONE copy.
//
// Read by BOTH /admin/setter-guide (section 08) and /admin/call-script, and the
// disposition list here is also what /admin/dialing-machine prints. There used
// to be two scripts that disagreed (this outcome-ladder one, and a transcribed
// "Easy Financing Script" that ended in a live transfer and carried its own
// qualifying numbers). One script now; change the words HERE and every page
// follows. The Easy Financing transcription is in git history (f51756e3).
//
// What the script works toward is the owner's outcome ladder (ruling 8/22),
// which is also exactly what the WAVV dispositions record:
//   1) full application + bank statements   2) full application
//   3) an appointment with the funding specialist
//
// RULES THAT ARE NOT STYLE:
//   • EMAIL ONLY. Company texting has been blocked since 2026-09-03 (every
//     outbound message refused by the carrier gateway). Nothing here may tell a
//     setter to text a merchant, ask "OK to text?", or promise a text.
//   • Statements = the last 4 months (owner ruling 12/28; STATEMENT_MONTHS).
//   • An advance is never a "loan". No promise of approval, speed or cost.
//   • The same three scripts are loaded in WAVV Manager → Settings → Call
//     Scripts. That copy is edited by hand in WAVV — when these words change,
//     that copy has to be changed to match.
//
// Disposition names + what each does to the board come from the MAPPING and
// IGNORED_DISPOSITIONS arrays in supabase/functions/wavv-disposition-sync/
// index.ts. If that file changes, change SETTER_DISPOSITIONS to match.
// ─────────────────────────────────────────────────────────────────────────────
import type { ReactNode } from "react";

/** Months of business bank statements we ask for on every deal. */
export const STATEMENT_MONTHS = 4;

/** The floor the Revenue Playbook qualifies a standard advance against
 *  (src/data/playbooks.ts, "Qualify + lock it in"). Shown to setters as an
 *  internal note — never read to a merchant, never a promise either way. */
export const QUALIFY_FLOOR = { monthsInBusiness: 6, monthlyRevenue: "$15K" } as const;

export type SetterCallScript = {
  /** Anchor id on /admin/call-script. */
  id: string;
  who: string;
  title: string;
  psych: ReactNode;
  opening: ReactNode;
  branches: { cue: string; line: ReactNode }[];
  qualify: ReactNode;
  closeLbl: string;
  close: ReactNode;
  objections: { q: string; a: ReactNode }[];
};

/** The outcome ladder — best first — and the WAVV disposition that records it. */
export const OUTCOME_LADDER: { rung: number; outcome: string; disposition: string }[] = [
  { rung: 1, outcome: "Full application + bank statements", disposition: "Full App + Statements" },
  { rung: 2, outcome: "Full application", disposition: "Full Application (or Application Sent, when you emailed the link)" },
  { rung: 3, outcome: "Appointment with the funding specialist + a confirmed email", disposition: "Appointment Set" },
];

export type SetterDisposition = {
  /** The name as it appears in WAVV. */
  label: string;
  /** The tag WAVV stamps on the contact. */
  tag: string;
  kind: "fwd" | "lost" | "none";
  /** What the board does. */
  move: string;
  /** When a setter picks it — plain words. */
  when: string;
  /** Ops detail for the Dialing Machine page. */
  note: ReactNode;
};

// The three rows WAVV added on 9/25 ("Application Sent", "Follow Up", "Wrong
// Number") are mapped in the sync but DORMANT: checked live on 2026-12-30, WAVV
// writes no tag on the contact for them, so no workflow fires and nothing moves.
// Each needs its tag set on the row in WAVV → Call Dispositions (Agency
// dashboard). When that is done, delete this constant and the "(once connected)"
// wording below — until then the pages must not claim a move that does not happen.
const NOT_CONNECTED_YET =
  " Not connected to the board yet — pick it anyway so the call is recorded right; the card will not move from this alone.";

export const SETTER_DISPOSITIONS: SetterDisposition[] = [
  {
    label: "Full App + Statements",
    tag: "wavv-full-app-statements",
    kind: "fwd",
    move: "→ Docs Collected",
    when: "You took the full application and the bank statements are in.",
    note: <>Top of the ladder. WAVV does not advance stages itself — our sync does.</>,
  },
  {
    label: "Full Application",
    tag: "wavv-full-application",
    kind: "fwd",
    move: "→ Application Sent",
    when: "You took the full application; statements still to come.",
    note: <>Second rung. The statements request is what is still open on this card.</>,
  },
  {
    label: "Application Sent",
    tag: "wavv-application-sent",
    kind: "fwd",
    move: "→ Application Sent (once connected)",
    when:
      "You emailed them the application link on this call." + NOT_CONNECTED_YET,
    note: (
      <>
        In WAVV since 9/25 (29 calls to 12/22). Mapped to Application Sent in the sync, but{" "}
        <b>WAVV is not stamping a tag for this row yet</b>, so the disposition itself moves
        nothing. The card still reaches Application Sent when the application is sent from the
        console, because that send moves it.
      </>
    ),
  },
  {
    label: "Partial Application",
    tag: "wavv-interested",
    kind: "fwd",
    move: "→ Qualifying",
    when: "You started the application but could not finish it on this call.",
    note: (
      <>
        This row was named <b>Interested</b> until 9/2; the tag did not change and it still moves
        the card to Qualifying (owner ruling).
      </>
    ),
  },
  {
    label: "Appointment Set",
    tag: "wavv-appointment-set",
    kind: "fwd",
    move: "→ Qualifying",
    when: "No application, but they booked a time with the funding specialist.",
    note: <>A booked call is a qualified conversation.</>,
  },
  {
    label: "Callback",
    tag: "wavv-callback",
    kind: "fwd",
    move: "→ Contacted",
    when: "You reached them and they asked you to call back.",
    note: <>Reached, not yet qualified — it leaves New Lead so it stops being cold-dialed.</>,
  },
  {
    label: "Follow Up",
    tag: "wavv-follow-up",
    kind: "fwd",
    move: "→ Contacted (once connected)",
    when: "You reached them and need to call again." + NOT_CONNECTED_YET,
    note: (
      <>
        In WAVV since 9/25 (75 calls to 12/22) &mdash; what setters now pick instead of Callback.
        Same treatment as Callback in the sync, but <b>WAVV is not stamping a tag for this row
        yet</b>, so the card does not move.
      </>
    ),
  },
  {
    label: "Not Interested",
    tag: "wavv-not-interested",
    kind: "lost",
    move: "Lost",
    when: "They said no.",
    note: (
      <>
        <b>WAVV sets this to Lost itself, at disposition time.</b> The card leaves the open board
        and lives under the Lost filter; our sync is only a backstop for calls WAVV misses.
      </>
    ),
  },
  {
    label: "Bad Number",
    tag: "wavv-bad-number",
    kind: "lost",
    move: "Lost",
    when: "The number is wrong or dead.",
    note: <>Same treatment — the merchant was never reachable on this record.</>,
  },
  {
    label: "Wrong Number",
    tag: "wavv-wrong-number",
    kind: "lost",
    move: "Lost (once connected)",
    when: "Someone answered, and it is not this merchant’s number." + NOT_CONNECTED_YET,
    note: (
      <>
        In WAVV since 9/25 (537 calls to 12/22) &mdash; what setters now pick instead of Bad
        Number. Same treatment as Bad Number in the sync, and <b>not</b> Do Not Contact: a wrong
        number is a dead record, not an opt-out. <b>WAVV is not stamping a tag for this row
        yet</b>, so these cards are still open in New Lead and still being redialed.
      </>
    ),
  },
  {
    label: "Do Not Contact",
    tag: "wavv-do-not-contact",
    kind: "lost",
    move: "DND, then Lost",
    when: "“Take me off your list” — immediately, no rebuttal.",
    note: (
      <>
        <b>The contact is marked DND first</b> — that is the durable suppression VibeReach actually
        enforces — and only then is the opportunity lost.
      </>
    ),
  },
  {
    label: "No Answer · Voice Message · Call Blocked · Agent Canceled · System Callback · Disconnected",
    tag: "— (no mapping)",
    kind: "none",
    move: "nothing moves",
    when: "Nobody was reached.",
    note: (
      <>
        Deliberate. The lead <b>stays in New Lead so it gets redialed</b>; a voicemail is not an
        outcome. A live call left on <b>None</b> also moves nothing — that is a conversation with
        no record, so never leave one that way.
      </>
    ),
  },
];

// Call scripts by lead type — one persona per script, read word-for-word.
export const SETTER_CALL_SCRIPTS: SetterCallScript[] = [
  {
    id: "ucc",
    who: "Script 1 — UCC leads",
    title: "They already have funding",
    psych: (
      <>
        This owner has funded before — they get twenty of these calls a day, so the win is
        sounding like a <b>person, not a pitch</b>. Two research-backed moves: open with{" "}
        <b>&ldquo;how've you been?&rdquo;</b> (the #1 performing first line across 90,000 analyzed
        cold calls — it makes them stop and think), and state <b>&ldquo;the reason for my
        call&rdquo;</b> inside the first 15 seconds (doubles success). Never sound like you've seen
        their file — the angle is a <b>working-capital review</b>, not &ldquo;I know about your
        advance.&rdquo;
      </>
    ),
    opening: (
      <>
        &ldquo;Hey <b>[First Name]</b>, how&rsquo;ve you been? <i>(pause — let them react)</i> This
        is <b>[Your Name]</b> over at MFunding. The reason for my call &mdash; we work with
        business owners who&rsquo;ve used working capital before, and a lot of them are reviewing
        their options right now: renewals, better positions, extra capital before the busy season.
        Quick one for you &mdash; if the right money showed up at the right price, what would you
        actually put it toward: <b>payroll, equipment, inventory, or just breathing room</b>?&rdquo;
      </>
    ),
    branches: [
      {
        cue: "Names a use",
        line: (
          <>
            &ldquo;Makes sense. And are you still carrying anything from the last advance, or is
            that mostly behind you?&rdquo; <i>(paydown intel — past halfway = renewal window)</i>
          </>
        ),
      },
      {
        cue: "“Nothing right now”",
        line: (
          <>
            &ldquo;Fair. Most owners I talk to aren&rsquo;t shopping today &mdash; they just want to
            know what they qualify for <i>before</i> the slow month or the big job shows up. Takes
            two minutes to have it on file. Worth doing?&rdquo;
          </>
        ),
      },
      {
        cue: "“Who is this again?”",
        line: (
          <>
            &ldquo;MFunding &mdash; we&rsquo;re a funding brokerage, so funders compete for our
            files instead of you taking one offer. And owners who&rsquo;ve funded before get the
            better end of that.&rdquo;
          </>
        ),
      },
      {
        cue: "The pivot",
        line: (
          <>
            &ldquo;Easiest way to do this: I grab a two-minute picture, our specialist prices you
            with a few funders, and you see real numbers &mdash; no cost, and no credit impact for
            this part. Fair enough?&rdquo; <i>(capture the application)</i>
          </>
        ),
      },
    ],
    qualify: (
      <>
        We already have the business name. <b>Get first: best cell number and email.</b> Then: owner
        first + last name &bull; entity type (LLC, corp, sole prop) &bull; EIN &bull; years in
        business &bull; industry &bull; business address &bull; &ldquo;Who do you bank with?&rdquo;
        (get the <b>bank name</b>) &bull; optional: owner home address &mdash; &ldquo;Funders
        usually want the owner&rsquo;s home address on the app &mdash; want to knock that out
        now?&rdquo;
      </>
    ),
    closeLbl: "The close — bank statements, then the fallbacks",
    close: (
      <>
        <b>Best outcome:</b> &ldquo;Last thing &mdash; offers get built off your last{" "}
        {STATEMENT_MONTHS} months of business bank statements. <b>Let me read your email back to
        make sure I have it right.</b> <i>(read it back)</i> I&rsquo;m emailing you a secure link
        right now &mdash; connect the bank or upload the statements from it, whichever is easier
        &mdash; and the specialist calls you with actual numbers instead of a sales pitch.&rdquo;{" "}
        <b>No statements?</b> Finish the application anyway — the specialist collects docs later.{" "}
        <b>No application?</b> &ldquo;No problem. Can I at least set you up with 15 minutes with the
        specialist &mdash; [time] or [time]? And what&rsquo;s the best email for you?&rdquo;
      </>
    ),
    objections: [
      {
        q: "“How did you get my info?”",
        a: (
          <>
            &ldquo;Fair question. When a business takes an advance, a UCC filing goes on public
            record &mdash; that&rsquo;s where we found you. That&rsquo;s all I can see &mdash;
            I&rsquo;m not inside your business.&rdquo;
          </>
        ),
      },
      {
        q: "“I'm not taking on more debt.”",
        a: (
          <>
            &ldquo;Respect that &mdash; and that&rsquo;s actually the best time to talk. Once
            you&rsquo;re past halfway paid down, funders compete for the renewal, usually on better
            terms than round one. Where are you at on it?&rdquo;
          </>
        ),
      },
      {
        q: "“My last advance was way too expensive.”",
        a: (
          <>
            &ldquo;Some of them are. That&rsquo;s literally why brokers exist &mdash; one file,
            several funders bidding, you see it in writing and toss it if it&rsquo;s not better
            than what you had. Nothing to lose but the two minutes.&rdquo;
          </>
        ),
      },
      {
        q: "“I get 20 of these calls a day.”",
        a: (
          <>
            &ldquo;I believe you, and I won&rsquo;t waste your time. Two minutes of questions, real
            numbers from the specialist, you decide. That&rsquo;s the whole thing.&rdquo;
          </>
        ),
      },
      {
        q: "“Not interested, I'm all set.”",
        a: (
          <>
            &ldquo;No problem at all. Can I ask &mdash; is it funding in general you&rsquo;re done
            with, or just the twenty guys a day calling about it?&rdquo; <i>(Pause. This gets a
            laugh and the real answer. If they're truly done: &ldquo;Want me to email you my info so
            you have it if that changes? What&rsquo;s the best address?&rdquo; — a yes is still a
            win.)</i>
          </>
        ),
      },
      {
        q: "“Take me off your list.”",
        a: (
          <>
            &ldquo;Done &mdash; I&rsquo;m marking you do-not-contact right now. Have a good
            one.&rdquo; <b>Disposition: Do Not Contact — always, immediately, no rebuttal.</b>
          </>
        ),
      },
    ],
  },
  {
    id: "aged",
    who: "Script 2 — Aged leads",
    title: "They asked about funding before",
    psych: (
      <>
        They raised their hand once — they wanted capital, and something killed it: timing, a slow
        broker, a bad offer. The research-backed play is the <b>warm recall hook</b> (reference the
        prior inquiry — it makes the call feel familiar, not cold) plus the <b>market-timing
        question</b>: &ldquo;has anything changed with cash flow since?&rdquo; And here the{" "}
        <b>&ldquo;how've you been?&rdquo;</b> opener is completely natural — they DID talk to
        somebody once.
      </>
    ),
    opening: (
      <>
        &ldquo;Hey <b>[First Name]</b>, how&rsquo;ve you been? <i>(pause)</i> <b>[Your Name]</b>{" "}
        with MFunding. Reason for my call &mdash; you&rsquo;d reached out a while back about
        working capital for <b>[Business Name]</b>, and nothing ever came of it. Usually that
        means the timing was off, or somebody&rsquo;s offer wasn&rsquo;t worth the paper. Which was
        it for you?&rdquo;
      </>
    ),
    branches: [
      {
        cue: "“Timing”",
        line: (
          <>
            &ldquo;Got it. Has anything changed with cash flow since &mdash; costs up, a big job
            coming, slow season ahead? A lot of owners who passed last year are re-checking their
            numbers now.&rdquo; <i>(pivot to capture)</i>
          </>
        ),
      },
      {
        cue: "“The offers were garbage”",
        line: (
          <>
            &ldquo;Good instinct &mdash; one funder&rsquo;s number isn&rsquo;t a market. We make
            several compete off the same file. Worst case, you confirm you were right to
            walk.&rdquo; <i>(pivot to capture)</i>
          </>
        ),
      },
      {
        cue: "“Got funded elsewhere”",
        line: (
          <>
            &ldquo;Glad it worked out. How far into it are you &mdash; mostly paid down?&rdquo;{" "}
            <i>(you are now on the UCC script — renewals price better past halfway)</i>
          </>
        ),
      },
      {
        cue: "“Don't remember / wasn't me”",
        line: (
          <>
            &ldquo;Could&rsquo;ve been a partner, or a good while back &mdash; no worries. While
            I&rsquo;ve got you: anything on the horizon money would make easier &mdash; payroll,
            equipment, expansion?&rdquo; If nothing &mdash; polite exit; offer to email your info and
            confirm the address.
          </>
        ),
      },
    ],
    qualify: (
      <>
        Same capture, same order: <b>cell + email first</b>, then owner name, entity type, EIN,
        years in business, industry, business address, bank name, optional home address.
      </>
    ),
    closeLbl: "The close — bank statements, then the fallbacks",
    close: (
      <>
        Same ladder as UCC: last {STATEMENT_MONTHS} months of statements through the emailed
        secure link (<b>read their email back first</b>) &rarr; application only &rarr; 15-minute
        appointment with the specialist + a confirmed email address.
      </>
    ),
    objections: [
      {
        q: "“I never inquired about anything.”",
        a: (
          <>
            &ldquo;No worries &mdash; could&rsquo;ve been a partner, or a good while back. Either
            way you&rsquo;ve got the right person on the phone: 30 seconds tells me whether
            [Business Name] qualifies for anything worth your time. What&rsquo;s monthly revenue
            running, roughly?&rdquo;
          </>
        ),
      },
      {
        q: "“The timing still isn't right.”",
        a: (
          <>
            &ldquo;Totally fine. Quick question though &mdash; when the time <i>is</i> right, is it
            usually because something good happens, or because something breaks? <i>(pause)</i>{" "}
            Either way, knowing what you qualify for beforehand costs nothing. Two minutes now,
            numbers on the shelf.&rdquo;
          </>
        ),
      },
      {
        q: "“Rates are too high everywhere.”",
        a: (
          <>
            &ldquo;Heard. Two things: this is based on your <b>revenue</b>, not your credit score
            &mdash; and I don&rsquo;t work for one funder, I make several of them compete for you.
            You see the real number in writing before you decide anything. Fair?&rdquo;
          </>
        ),
      },
      {
        q: "“Just send me some information.”",
        a: (
          <>
            &ldquo;Generic brochures are useless to you. Give me the two minutes, and what you get
            back is built on <i>your</i> actual business &mdash; that&rsquo;s information worth
            reading.&rdquo;
          </>
        ),
      },
      {
        q: "“I'm busy.”",
        a: (
          <>
            &ldquo;Totally get it. When&rsquo;s better &mdash; <b>[time]</b> or <b>[time]</b>?
            And what&rsquo;s the best email for you, in case we miss each other?&rdquo;
          </>
        ),
      },
      {
        q: "“Take me off your list.”",
        a: (
          <>
            Honor it instantly &mdash; <b>Disposition: Do Not Contact</b>, no rebuttal, ever.
          </>
        ),
      },
    ],
  },
  {
    id: "trigger",
    who: "Script 3 — Trigger leads",
    title: "They're shopping for funding right now",
    psych: (
      <>
        This owner is in-market <b>this week</b> — they&rsquo;ve applied somewhere and are waiting
        on numbers. The clock is running: whoever shows real numbers first usually wins. Your angle
        is never &ldquo;switch to us&rdquo; — it&rsquo;s <b>&ldquo;never take the first
        offer&rdquo;</b> — and if they say they&rsquo;re not looking, believe them and exit
        gracefully.
      </>
    ),
    opening: (
      <>
        &ldquo;Hey <b>[First Name]</b> &mdash; <b>[Your Name]</b> with MFunding. Reason for the
        call: when a business owner starts a funding application, that inquiry shows up across the
        industry &mdash; that&rsquo;s how I know. I&rsquo;m not here to talk you out of anything.
        I&rsquo;m here because you should <b>never take the first number you&rsquo;re shown</b>.
        Where are you in it &mdash; waiting on an offer, or already holding one?&rdquo;
      </>
    ),
    branches: [
      {
        cue: "“Still waiting on numbers”",
        line: (
          <>
            &ldquo;Perfect timing then. While they make you wait, we can work on a second set of
            numbers to put next to theirs. Comparing beats hoping.&rdquo;{" "}
            <i>(capture the application)</i>
          </>
        ),
      },
      {
        cue: "“I have an offer already”",
        line: (
          <>
            &ldquo;Congrats &mdash; you&rsquo;re in the driver&rsquo;s seat. What did they come in
            at? <i>(listen)</i> Whatever it is, a second bid either beats it or proves it. Costs
            you two minutes.&rdquo; <i>(capture the application)</i>
          </>
        ),
      },
      {
        cue: "“Already signed”",
        line: (
          <>
            &ldquo;Done deal &mdash; respect. One thing worth knowing: once you&rsquo;re past
            halfway paid down, a renewal or better position can open up. OK if I email you my info
            for when that hits? What&rsquo;s the best address?&rdquo;
          </>
        ),
      },
      {
        cue: "“I'm not looking”",
        line: (
          <>
            &ldquo;Then my data&rsquo;s off &mdash; it happens. Ten seconds while I&rsquo;ve got
            you: if capital ever <i>is</i> on the list, the first look has no credit impact and no
            obligation. OK if I email you my info? What&rsquo;s the best address?&rdquo;
          </>
        ),
      },
    ],
    qualify: (
      <>
        Same capture, same order: <b>cell + email first</b>, then owner name, entity type, EIN,
        years in business, industry, business address, bank name, optional home address.
      </>
    ),
    closeLbl: "The close — statements first, and move fast",
    close: (
      <>
        <b>Best outcome:</b> &ldquo;You&rsquo;re already pulling statements together for somebody
        else anyway &mdash; same documents, one more set of offers. <b>Let me read your email
        back to make sure I have it right.</b> <i>(read it back)</i> I&rsquo;m emailing you a secure
        link right now for your last {STATEMENT_MONTHS} months of business bank statements, and the
        specialist calls you with actual numbers.&rdquo; <b>No statements?</b> Finish the
        application anyway. <b>No application?</b> &ldquo;Timing matters on this one, so let&rsquo;s
        not sit on it &mdash; I&rsquo;ve got [time] today with the specialist, or [time] tomorrow.
        And what&rsquo;s the best email for you?&rdquo;
      </>
    ),
    objections: [
      {
        q: "“How do you know I'm looking?”",
        a: (
          <>
            &ldquo;When a business owner starts shopping for funding, that activity shows up in
            industry data that funders and brokers subscribe to &mdash; that&rsquo;s how it works
            behind the curtain. The upside for you is competition: you should never have to take
            the first offer.&rdquo;
          </>
        ),
      },
      {
        q: "“I'm already working with someone.”",
        a: (
          <>
            &ldquo;Keep working with them &mdash; seriously. All I&rsquo;m adding is a second bid.
            You wouldn&rsquo;t take one bid on a job at your business; don&rsquo;t take one on your
            money. If their deal is best, I&rsquo;ll be the first to tell you to sign it.&rdquo;
          </>
        ),
      },
      {
        q: "“I just got declined.”",
        a: (
          <>
            &ldquo;Then you called a bank or the wrong funder &mdash; declines are half my day. Our
            funders look at your revenue, not just a credit score, and every funder&rsquo;s box is
            different. What reason did they give you?&rdquo;
          </>
        ),
      },
      {
        q: "“I don't want my credit pulled again.”",
        a: (
          <>
            &ldquo;This conversation and the initial review have <b>no</b> credit impact. Nothing
            gets formally submitted to any funder without your OK first.&rdquo;
          </>
        ),
      },
      {
        q: "“Is this a loan?”",
        a: (
          <>
            &ldquo;For the working capital advance &mdash; no, it&rsquo;s not a loan and there&rsquo;s
            no interest rate. It&rsquo;s an advance based on your future revenue, with one fixed
            payback amount you&rsquo;ll see in writing before you decide anything. We also broker
            true loan products, and the specialist will tell you plainly which is which.&rdquo;
          </>
        ),
      },
      {
        q: "“Take me off your list.”",
        a: (
          <>
            Honor it instantly &mdash; <b>Disposition: Do Not Contact</b>, no rebuttal, ever.
          </>
        ),
      },
    ],
  },
];
