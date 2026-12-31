// Every call the one-link application makes to an edge function, in one file.
//
//   application-link  (signed-in staff)  send · status · revoke
//   application-page  (public, by token) load · save · finish · start
//
// The functions are being written alongside this; each response is read
// defensively through the small parsers below, so if a field is named or shaped
// differently the fix is here and nowhere else.
//
// TWO RULES THE PARSERS KEEP
//   · A failed or unrecognised answer is "unreadable" — never "not sent", "not
//     opened" or "not delivered". Delivery is exactly what the server said, or
//     "unreadable".
//   · Nothing sensitive is asked for: the only thing this file learns about an SSN
//     is { status, masked }.
import supabase from "@/supabase";
import { parseEdgeError } from "./edgeError";
import { readOnFile, type OnFile } from "./universalAppStorage";
import { parseStatementsRequest, type StatementsRequest } from "@/components/admin/application/statementsRequest";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);
const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

// ── Shapes ───────────────────────────────────────────────────────────────────
export type LinkState = "none" | "open" | "completed" | "expired" | "revoked";
/**
 * What GoHighLevel says about the email. Each is a different fact:
 *   none        the link was never emailed (not a failure, and not "could not check")
 *   confirmed   delivered
 *   unconfirmed sent, no delivery word yet
 *   failed      GoHighLevel says it bounced or was rejected — its reason is in deliveryDetail
 *   unreadable  we could not check
 */
export type Delivery = "none" | "confirmed" | "unconfirmed" | "failed" | "unreadable";

export type LinkInfo = {
  state: LinkState;
  sentAt: string | null;
  sentTo: string | null;
  firstOpenedAt: string | null;
  /** null = the server did not say — not zero. */
  openCount: number | null;
  completedAt: string | null;
  expiresAt: string | null;
};

/** The server answers for qualify / send / sign only. `missing` holds field keys. */
export type ServerStep = { stage: string; ready: boolean; blockers: string[]; missing: string[] };

export type LinkStatus = {
  link: LinkInfo;
  url: string | null;
  gapCount: number | null;
  delivery: Delivery;
  /** GoHighLevel's own words about a failed delivery. Quoted as theirs, never reworded. */
  deliveryDetail: string | null;
  /** Anything the server wants said alongside the status. */
  note: string | null;
  /** The automatic bank-statements request. null = the server did not say (an older server) — show nothing. */
  statementsRequest: StatementsRequest | null;
  /** null = the server sent no steps. */
  steps: ServerStep[] | null;
};

export type SendResult =
  | { ok: true; url: string | null; sentTo: string | null; gapCount: number | null; gapLine: string | null; reusedLink: boolean; warnings: string[] }
  | { ok: false; reason: string; message: string; missing: string[] };

const LINK_STATES: LinkState[] = ["none", "open", "completed", "expired", "revoked"];

export function parseDelivery(v: unknown): Delivery {
  if (v === null || v === undefined) return "none";
  return v === "confirmed" || v === "unconfirmed" || v === "failed" ? v : "unreadable";
}

export function parseLink(v: unknown): LinkInfo | null {
  if (!isObj(v) || !LINK_STATES.includes(v.state as LinkState)) return null;
  return {
    state: v.state as LinkState,
    sentAt: str(v.sentAt),
    sentTo: str(v.sentTo),
    firstOpenedAt: str(v.firstOpenedAt),
    openCount: numOrNull(v.openCount),
    completedAt: str(v.completedAt),
    expiresAt: str(v.expiresAt),
  };
}

function parseSteps(v: unknown): ServerStep[] | null {
  if (!Array.isArray(v)) return null;
  const out: ServerStep[] = [];
  for (const s of v) {
    if (!isObj(s) || typeof s.stage !== "string" || typeof s.ready !== "boolean") return null;
    out.push({ stage: s.stage, ready: s.ready, blockers: strList(s.blockers), missing: strList(s.missing) });
  }
  return out;
}

/** A `status` answer, or null when it is not one we can read. */
export function parseStatus(data: unknown): LinkStatus | null {
  if (!isObj(data) || data.ok === false) return null;
  const link = parseLink(data.link);
  if (!link) return null;
  return {
    link, url: str(data.url), gapCount: numOrNull(data.gapCount),
    delivery: parseDelivery(data.delivery), deliveryDetail: str(data.deliveryDetail), note: str(data.note),
    statementsRequest: parseStatementsRequest(data.statementsRequest),
    steps: parseSteps(data.steps),
  };
}

/** Used only when the server names a refusal without a message (it always sends one). */
export const SEND_REFUSAL: Record<string, string> = {
  not_ready: "Not sent — the qualifying and send answers are not all in yet.",
  lane_required: "Not sent — pick the product first, so the right application goes out.",
  do_not_contact: "Not sent — this merchant is marked Do Not Contact.",
  dnd_unreadable: "Not sent — we could not check whether this merchant is marked Do Not Contact.",
};

export function parseSend(data: unknown): SendResult | null {
  if (!isObj(data)) return null;
  if (data.ok === true) {
    return { ok: true, url: str(data.url), sentTo: str(data.sentTo), gapCount: numOrNull(data.gapCount), gapLine: str(data.gapLine), reusedLink: data.reusedLink === true, warnings: strList(data.warnings) };
  }
  if (data.ok === false) {
    const reason = str(data.reason) ?? "refused";
    return { ok: false, reason, message: str(data.message) ?? SEND_REFUSAL[reason] ?? str(data.error) ?? `Not sent (${reason.replace(/_/g, " ")}).`, missing: strList(data.missing) };
  }
  return null;
}

// ── Calls ────────────────────────────────────────────────────────────────────
type Invoke = (name: string, body: Obj) => Promise<unknown>;

/** Runs one function. Throws with the server's own words; a refusal sent as JSON on a non-2xx is returned as data. */
const invoke: Invoke = async (name, body) => {
  try {
    const { data, error } = await supabase.functions.invoke(name, { body });
    if (error) throw error;
    return data;
  } catch (e) {
    const parsed = await parseEdgeError(e, "The request did not go through. Nothing was changed — try again.");
    if (parsed.body && (parsed.body.ok === false || typeof parsed.body.reason === "string")) return parsed.body;
    throw new Error(parsed.message);
  }
};

export type StatusRead = { kind: "ok"; status: LinkStatus } | { kind: "unreadable"; why: string };

export async function readLinkStatus(dealId: string): Promise<StatusRead> {
  try {
    const status = parseStatus(await invoke("application-link", { action: "status", dealId }));
    return status ? { kind: "ok", status } : { kind: "unreadable", why: "the answer was not one this screen understands" };
  } catch (e) {
    return { kind: "unreadable", why: e instanceof Error ? e.message : String(e) };
  }
}

/** Throws when the send could not be attempted or the answer is unreadable — the caller says "we cannot tell whether it went". */
export async function sendApplicationLink(dealId: string): Promise<SendResult> {
  const r = parseSend(await invoke("application-link", { action: "send", dealId }));
  if (!r) throw new Error("The send returned an answer this screen does not understand. Check the status before sending again.");
  return r;
}

export async function revokeApplicationLink(dealId: string): Promise<void> {
  const data = await invoke("application-link", { action: "revoke", dealId });
  if (isObj(data) && data.ok === false) throw new Error(str(data.message) ?? str(data.error) ?? `Not revoked (${String(data.reason ?? "refused").replace(/_/g, " ")}).`);
}

export type SecondOwnerSave = { saved: string[]; cleared: string[]; ignored: string[]; rejected: { key: string; why: string }[] };

/**
 * Save second-owner answers. The server merges them into the stored owners list
 * (which holds that person's SSN), so the list is never read into the browser.
 * A value saves; null clears that one line. Throws with the server's words when
 * nothing could be saved.
 */
export async function saveSecondOwner(dealId: string, answers: Record<string, string | number | boolean | null>): Promise<SecondOwnerSave> {
  const data = await invoke("application-link", { action: "saveOwner2", dealId, answers });
  if (!isObj(data) || data.ok !== true) {
    throw new Error((isObj(data) && (str(data.message) ?? str(data.error))) || "The second owner's details were not saved. Nothing was changed.");
  }
  const rejected = Array.isArray(data.rejected)
    ? data.rejected.flatMap((r) => (isObj(r) && typeof r.key === "string" ? [{ key: r.key, why: str(r.why) ?? "that answer was not accepted" }] : []))
    : [];
  return { saved: strList(data.saved), cleared: strList(data.cleared), ignored: strList(data.ignored), rejected };
}

// ── The merchant's page ──────────────────────────────────────────────────────
export type GapInput = "text" | "number" | "money" | "date" | "select" | "yesno" | "phone" | "email" | "state" | "percent";
export type Gap = { key: string; label: string; input: GapInput; options?: string[]; choices?: { yes: string; no: string }; help?: string };
/** "unavailable" = the server refused to open it for a reason of its own; its message says why. */
export type PageState = "open" | "completed" | "expired" | "revoked" | "invalid" | "unavailable";
export type Primitive = string | number | boolean | null;

export type PageView = {
  answers: Record<string, Primitive>;
  sensitive: Record<string, OnFile>;
};

export type PageLoad = {
  state: PageState;
  businessName: string | null;
  product: string | null;
  productLabel: string | null;
  /** "advance" pages never use lending words. null = the server did not say; the page then uses neither set. */
  paper: "advance" | "loan" | null;
  view: PageView;
  gaps: Gap[];
  /** Keys the server will accept a correction for. */
  editable: string[];
  /** The server's own sentence for a link that cannot be opened. */
  message: string | null;
  /** The document to sign, when one has been made. An https address or nothing. */
  signingUrl: string | null;
  /** Where the application stands after the questions, in the server's word. null = it did not say. */
  stage: string | null;
  /** When it was signed. null = the server did not say — NOT "unsigned". */
  signedAt: string | null;
  /** The merchant's bank-statements page, once signed. null = no link on file. */
  statementsUrl: string | null;
};

/** The four facts `load` and `checkSigned` both carry about where a finished application stands. */
export type SignFacts = Pick<PageLoad, "signingUrl" | "stage" | "signedAt" | "statementsUrl">;
export function parseSignFacts(data: unknown): SignFacts | null {
  if (!isObj(data) || data.ok !== true) return null;
  return {
    signingUrl: httpsUrl(data.signingUrl),
    stage: str(data.stage) ?? (isObj(data.view) ? str(data.view.stage) : null),
    signedAt: str(data.signedAt),
    statementsUrl: httpsUrl(data.statementsUrl),
  };
}

/** Only an https address is ever opened from this page. */
export const httpsUrl = (v: unknown): string | null => {
  const s = str(v);
  if (!s) return null;
  try {
    return new URL(s).protocol === "https:" ? s : null;
  } catch {
    return null;
  }
};

/** A fresh answer laid over the page. A fact the answer does not carry keeps the value the page already had — a blank never erases something known. */
export function mergeSignFacts<T extends SignFacts>(page: T, facts: SignFacts): T {
  return {
    ...page,
    stage: facts.stage ?? page.stage,
    signedAt: facts.signedAt ?? page.signedAt,
    statementsUrl: facts.statementsUrl ?? page.statementsUrl,
    // Once signed there is nothing left to sign, whatever link the page was holding.
    signingUrl: facts.signedAt || (facts.stage && SIGNED_STAGES.has(facts.stage)) ? null : facts.signingUrl ?? page.signingUrl,
  };
}

const SIGNED_STAGES = new Set(["signed_need_statements", "statements_received"]);
/**
 * What a returning visitor finds:
 *   signed   the server says it is signed (a signed stage, or a signing time)
 *   to_sign  a document exists and nothing says it is signed
 *   unknown  the server said neither — the page claims neither
 */
export function signState(p: Pick<PageLoad, "signingUrl" | "stage" | "signedAt">): "signed" | "to_sign" | "unknown" {
  if (p.signedAt || (p.stage && SIGNED_STAGES.has(p.stage))) return "signed";
  return p.signingUrl ? "to_sign" : "unknown";
}

// ── Back from signing ────────────────────────────────────────────────────────
// The document's "redirect after signing" is ONE fixed address
// (/application/signed) that cannot carry the merchant's link. So the browser
// remembers the last application link it opened — the token alone, nothing about
// the person — and the fixed page sends them back to it.

/** A real token is `<link id>.<signature>` (applicationLink.ts → tokenFor). The word "signed" can never be one. */
const TOKEN_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[A-Za-z0-9_-]{16,160}$/;
export const looksLikeToken = (v: unknown): v is string => typeof v === "string" && TOKEN_RE.test(v);

export const REMEMBERED_TOKEN_KEY = "mf.application.token";
type TokenStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;
function browserStore(): TokenStore | null {
  try {
    return typeof window !== "undefined" && window.localStorage ? window.localStorage : null;
  } catch {
    return null; // storage switched off — the fixed page then shows its plain thank-you
  }
}
/** One key, newest wins. Anything that is not shaped like a token is not kept. */
export function rememberToken(token: string, store: TokenStore | null = browserStore()): void {
  if (!store || !looksLikeToken(token)) return;
  try {
    store.setItem(REMEMBERED_TOKEN_KEY, token);
  } catch {
    /* full or blocked — nothing to do */
  }
}
export function recallToken(store: TokenStore | null = browserStore()): string | null {
  if (!store) return null;
  try {
    const t = store.getItem(REMEMBERED_TOKEN_KEY);
    return looksLikeToken(t) ? t : null;
  } catch {
    return null;
  }
}
/** A link the server no longer honours is forgotten — but only if it is the one remembered; a newer link is left alone. */
export function forgetToken(token: string, store: TokenStore | null = browserStore()): void {
  if (!store) return;
  try {
    if (store.getItem(REMEMBERED_TOKEN_KEY) === token) store.removeItem(REMEMBERED_TOKEN_KEY);
  } catch {
    /* nothing to do */
  }
}
/** The states in which a link is dead for good. "unavailable" is not one: that is our side, and it passes. */
export const DEAD_LINK_STATES = ["invalid", "expired", "revoked"];

/** Seconds after arriving from the signed page at which the server is asked "is it signed?". */
export const CONFIRM_AT_MS = [0, 5_000, 15_000, 30_000];
/**
 * Asks until the server says "signed" or the list runs out. A signature can take
 * a few seconds to become readable, and the server reads the document at most
 * once a minute per link — so "not yet", "too soon" and an answer that could not
 * be read are all the same here: quiet, and try again at the next time.
 * Resolves true only on the server's own word.
 */
export async function confirmSigned(
  ask: () => Promise<SignFacts | null>,
  opts: { at?: number[]; wait?: (ms: number) => Promise<void>; alive?: () => boolean; onFacts?: (f: SignFacts) => void } = {},
): Promise<boolean> {
  const at = opts.at ?? CONFIRM_AT_MS;
  const wait = opts.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const alive = opts.alive ?? (() => true);
  let prev = 0;
  for (const t of at) {
    if (t > prev) await wait(t - prev);
    prev = t;
    if (!alive()) return false;
    let facts: SignFacts | null = null;
    try {
      facts = await ask();
    } catch {
      facts = null;
    }
    if (!alive()) return false;
    if (facts) {
      opts.onFacts?.(facts);
      if (signState(facts) === "signed") return true;
    }
  }
  return false;
}

const INPUTS: GapInput[] = ["text", "number", "money", "date", "select", "yesno", "phone", "email", "state", "percent"];

export function parseGaps(v: unknown): Gap[] {
  if (!Array.isArray(v)) return [];
  const out: Gap[] = [];
  for (const g of v) {
    if (!isObj(g) || typeof g.key !== "string" || typeof g.label !== "string") continue;
    const options = strList(g.options);
    out.push({
      key: g.key,
      label: g.label,
      input: INPUTS.includes(g.input as GapInput) ? (g.input as GapInput) : "text",
      ...(options.length ? { options } : {}),
      ...(isObj(g.choices) && str(g.choices.yes) && str(g.choices.no) ? { choices: { yes: str(g.choices.yes)!, no: str(g.choices.no)! } } : {}),
      ...(str(g.help) ? { help: str(g.help)! } : {}),
    });
  }
  return out;
}

export function parseView(v: unknown): PageView {
  const answers: Record<string, Primitive> = {};
  const sensitive: Record<string, OnFile> = {};
  if (isObj(v)) {
    if (isObj(v.answers)) {
      for (const [k, a] of Object.entries(v.answers)) if (a === null || ["string", "number", "boolean"].includes(typeof a)) answers[k] = a as Primitive;
    }
    if (isObj(v.sensitive)) {
      for (const [k, s] of Object.entries(v.sensitive)) {
        const f = readOnFile(s);
        if (f) sensitive[k] = f;
      }
    }
  }
  return { answers, sensitive };
}

export function parsePageLoad(data: unknown): PageLoad | null {
  if (!isObj(data) || typeof data.ok !== "boolean") return null;
  const raw = str(data.state) ?? (data.ok === false ? str(data.reason) : null);
  const state: PageState | null =
    raw === "open" || raw === "completed" || raw === "expired" || raw === "revoked" ? raw
      : raw === "invalid" || raw === "invalid_link" ? "invalid"
      : data.ok === false ? "unavailable" : null;
  if (!state) return null;
  return {
    state,
    businessName: str(data.businessName),
    product: str(data.product),
    productLabel: str(data.productLabel),
    paper: data.paper === "advance" || data.paper === "loan" ? data.paper : null,
    view: parseView(data.view),
    gaps: parseGaps(data.gaps),
    editable: strList(data.editable),
    message: str(data.message),
    signingUrl: httpsUrl(data.signingUrl),
    stage: str(data.stage) ?? (isObj(data.view) ? str(data.view.stage) : null),
    signedAt: str(data.signedAt),
    statementsUrl: httpsUrl(data.statementsUrl),
  };
}

export type Rejected = { key: string; why: string };
export type PageSave = { ok: true; gaps: Gap[]; saved: string[]; rejected: Rejected[] } | { ok: false; message: string };
export type PageFinish =
  | { ok: true; signingUrl: string | null; emailed: boolean }
  | { ok: false; reason: string; message: string | null; gaps: Gap[]; staffMissing: string[] };

/** What the page needs from the server. The page takes this as a prop, so it can be drawn and tested without a network. */
export type ApplicationPageApi = {
  load: (token: string) => Promise<PageLoad>;
  save: (token: string, answers: Record<string, Primitive>) => Promise<PageSave>;
  finish: (token: string) => Promise<PageFinish>;
  /**
   * "Signed yet?" — asked when the merchant comes back to this tab from the
   * document. null = no answer we can read; the page then changes nothing.
   */
  checkSigned?: (token: string) => Promise<SignFacts | null>;
};

const PAGE_DOWN = "We couldn't reach your application just now.";

export const applicationPageApi: ApplicationPageApi = {
  async load(token) {
    const r = parsePageLoad(await invoke("application-page", { token, action: "load" }));
    if (!r) throw new Error(PAGE_DOWN);
    return r;
  },
  async save(token, answers) {
    try {
      const data = await invoke("application-page", { token, action: "save", answers });
      if (isObj(data) && data.ok === true) {
        const rejected: Rejected[] = Array.isArray(data.rejected)
          ? data.rejected.flatMap((r) => (isObj(r) && typeof r.key === "string" ? [{ key: r.key, why: str(r.why) ?? "that answer was not accepted" }] : []))
          : [];
        return { ok: true, gaps: parseGaps(data.gaps), saved: strList(data.saved), rejected };
      }
      return { ok: false, message: (isObj(data) && (str(data.message) ?? str(data.error))) || "That answer was not saved. Please try again." };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : "That answer was not saved. Please try again." };
    }
  },
  async checkSigned(token) {
    try {
      return parseSignFacts(await invoke("application-page", { token, action: "checkSigned" }));
    } catch {
      return null;
    }
  },
  async finish(token) {
    const data = await invoke("application-page", { token, action: "finish", disclosureInitialed: true });
    if (isObj(data) && data.ok === true) return { ok: true, signingUrl: httpsUrl(data.signingUrl), emailed: data.emailed === true };
    if (isObj(data) && data.ok === false) {
      return { ok: false, reason: str(data.reason) ?? "refused", message: str(data.message), gaps: parseGaps(data.gaps), staffMissing: strList(data.staffMissing) };
    }
    throw new Error(PAGE_DOWN);
  },
};


// ── Just signed, and this browser does not know who they are ─────────────────
export type StatementsLinkAnswer = { ok: true; path: string } | { ok: false; message: string };
/** Our own bank-statements page as a path, or null for anything else. */
export function statementsPath(url: unknown): string | null {
  const m = typeof url === "string" ? url.match(/^https:\/\/my\.mfunding\.net(\/connect-bank\/[A-Za-z0-9_-]{24,200})$/) : null;
  return m ? m[1] : null;
}
export async function findStatementsLink(email: string): Promise<StatementsLinkAnswer> {
  const down = "We couldn't check that just now. Please try again in a moment, or call us.";
  try {
    const data = await invoke("application-page", { action: "statementsLink", email });
    const path = isObj(data) && data.ok === true ? statementsPath(data.statementsUrl) : null;
    return path ? { ok: true, path } : { ok: false, message: (isObj(data) && str(data.message)) || down };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : down };
  }
}
/** The page of whoever signed in THIS browser within the last day. An older link left in a shared browser is not used. */
export async function statementsPathFor(
  token: string,
  opts: { now?: () => number; ask?: (token: string) => Promise<SignFacts | null>; wait?: (ms: number) => Promise<void> } = {},
): Promise<string | null> {
  const ask = opts.ask ?? applicationPageApi.checkSigned;
  if (!ask) return null;
  let last: SignFacts | null = null;
  // A signature made seconds ago can take a moment to be readable.
  await confirmSigned(() => ask(token), { at: [0, 4_000, 9_000, 15_000], wait: opts.wait, onFacts: (f) => { last = f; } });
  const f = last as SignFacts | null;
  const at = f?.signedAt ? Date.parse(f.signedAt) : NaN;
  return Number.isFinite(at) && (opts.now ?? Date.now)() - at < 24 * 60 * 60_000 ? statementsPath(f!.statementsUrl) : null;
}

// ── Starting an application from a public form ───────────────────────────────
/**
 *   link      a new application was made; `url` opens it
 *   existing  we already hold an application for this merchant — no link is handed
 *             out on a public form (it would show their answers to anyone who knows
 *             their email). The form says so and points to their email / our phone.
 *   invalid   some answers were not accepted; `fields` names them
 *   refused   anything else, in the server's words (includes "please wait a moment")
 */
export type StartResult =
  | { kind: "link"; url: string }
  | { kind: "existing" }
  | { kind: "invalid"; fields: string[]; message: string }
  | { kind: "refused"; message: string };

export const START_EXISTING = "We already have your application — check your email for your link or call us.";

export function parseStart(data: unknown): StartResult | null {
  if (!isObj(data)) return null;
  if (data.ok === true) {
    const url = str(data.url);
    if (url) return { kind: "link", url };
    // url:null is only ever "we already have one" — with or without the flag, there is no link to open.
    return { kind: "existing" };
  }
  if (data.ok === false) {
    const message = str(data.message) ?? "We couldn't start your application just now. Please try again, or call us.";
    return data.reason === "invalid" ? { kind: "invalid", fields: strList(data.invalid), message } : { kind: "refused", message };
  }
  return null;
}

/** No screen in this repo calls this yet — it is here so the public form that will does not re-invent the parsing. */
export async function startApplication(answers: Record<string, Primitive>): Promise<StartResult> {
  const r = parseStart(await invoke("application-page", { ...answers, action: "start" }));
  if (!r) throw new Error(PAGE_DOWN);
  return r;
}
