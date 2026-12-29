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

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);
const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

// ── Shapes ───────────────────────────────────────────────────────────────────
export type LinkState = "none" | "open" | "completed" | "expired" | "revoked";
export type Delivery = "confirmed" | "unconfirmed" | "unreadable";

export type LinkInfo = {
  state: LinkState;
  sentAt: string | null;
  sentTo: string | null;
  firstOpenedAt: string | null;
  /** null = the server did not say — not zero. */
  openCount: number | null;
  completedAt: string | null;
};

export type ServerStep = { stage: string; ready: boolean; blockers: string[]; missingDocs: string[] };

export type LinkStatus = {
  link: LinkInfo;
  url: string | null;
  gapCount: number | null;
  delivery: Delivery;
  /** null = the server sent no steps. */
  steps: ServerStep[] | null;
  /** What is on file for each SSN. A key that is absent means the server did not say. */
  onFile: Partial<Record<string, OnFile | null>>;
};

export type SendResult =
  | { ok: true; url: string | null; sentTo: string | null; gapCount: number | null; gapLine: string | null }
  | { ok: false; reason: string; message: string; missing: string[] };

const LINK_STATES: LinkState[] = ["none", "open", "completed", "expired", "revoked"];

export function parseDelivery(v: unknown): Delivery {
  const s = isObj(v) ? v.state : v;
  return s === "confirmed" || s === "unconfirmed" ? s : "unreadable";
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
  };
}

function parseSteps(v: unknown): ServerStep[] | null {
  if (!Array.isArray(v)) return null;
  const out: ServerStep[] = [];
  for (const s of v) {
    if (!isObj(s) || typeof s.stage !== "string" || typeof s.ready !== "boolean") return null;
    const docs = Array.isArray(s.missingDocs) ? s.missingDocs.map((d) => (typeof d === "string" ? d : isObj(d) ? str(d.label) : null)).filter((d): d is string => !!d) : [];
    out.push({ stage: s.stage, ready: s.ready, blockers: strList(s.blockers), missingDocs: docs });
  }
  return out;
}

/** A `status` answer, or null when it is not one we can read. */
export function parseStatus(data: unknown): LinkStatus | null {
  if (!isObj(data) || data.ok === false) return null;
  const link = parseLink(data.link);
  if (!link) return null;
  // SSN state: looked for where publicApplicationView puts it (`sensitive`), at
  // the top level or under `view`.
  const sensitive = isObj(data.sensitive) ? data.sensitive : isObj(data.view) && isObj(data.view.sensitive) ? data.view.sensitive : null;
  const onFile: LinkStatus["onFile"] = {};
  if (sensitive) for (const key of ["owner_ssn", "owner2_ssn"]) if (key in sensitive) onFile[key] = readOnFile(sensitive[key]);
  return { link, url: str(data.url), gapCount: numOrNull(data.gapCount), delivery: parseDelivery(data.delivery), steps: parseSteps(data.steps), onFile };
}

/** Plain words for a refusal the server names. Anything else is shown as the server worded it. */
export const SEND_REFUSAL: Record<string, string> = {
  not_ready: "Not sent — the qualifying and send answers are not all in yet.",
  lane_required: "Not sent — pick the product first, so the right application goes out.",
  dnd: "Not sent — this merchant is marked Do Not Contact.",
  no_email: "Not sent — there is no email address to send it to.",
};

export function parseSend(data: unknown): SendResult | null {
  if (!isObj(data)) return null;
  if (data.ok === true) return { ok: true, url: str(data.url), sentTo: str(data.sentTo), gapCount: numOrNull(data.gapCount), gapLine: str(data.gapLine) };
  if (data.ok === false) {
    const reason = str(data.reason) ?? "refused";
    return { ok: false, reason, message: SEND_REFUSAL[reason] ?? str(data.error) ?? str(data.message) ?? `Not sent (${reason.replace(/_/g, " ")}).`, missing: strList(data.missing) };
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
  if (isObj(data) && data.ok === false) throw new Error(str(data.error) ?? str(data.message) ?? `Not revoked (${String(data.reason ?? "refused").replace(/_/g, " ")}).`);
}

// ── The merchant's page ──────────────────────────────────────────────────────
export type GapInput = "text" | "number" | "money" | "date" | "select" | "yesno" | "phone" | "email" | "state" | "percent";
export type Gap = { key: string; label: string; input: GapInput; options?: string[]; help?: string };
export type PageState = "open" | "completed" | "expired" | "revoked" | "invalid";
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
  needsFullSsn: boolean;
};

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
  if (!isObj(data)) return null;
  const raw = str(data.state) ?? (data.ok === false ? str(data.reason) : null);
  const state: PageState | null =
    raw === "open" || raw === "completed" || raw === "expired" || raw === "revoked" ? raw : raw === "none" || raw === "invalid" || raw === "not_found" ? "invalid" : null;
  if (!state) return null;
  return {
    state,
    businessName: str(data.businessName),
    product: str(data.product),
    productLabel: str(data.productLabel),
    paper: data.paper === "advance" || data.paper === "loan" ? data.paper : null,
    view: parseView(data.view),
    gaps: parseGaps(data.gaps),
    needsFullSsn: data.needsFullSsn === true,
  };
}

export type PageSave = { ok: true; gaps: Gap[] } | { ok: false; message: string };
export type PageFinish = { ok: true; signingUrl: string | null; emailed: boolean } | { ok: false; reason: string; gaps: Gap[] };

/** What the page needs from the server. The page takes this as a prop, so it can be drawn and tested without a network. */
export type ApplicationPageApi = {
  load: (token: string) => Promise<PageLoad>;
  save: (token: string, answers: Record<string, Primitive>) => Promise<PageSave>;
  finish: (token: string) => Promise<PageFinish>;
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
      if (isObj(data) && data.ok === true) return { ok: true, gaps: parseGaps(data.gaps) };
      return { ok: false, message: (isObj(data) && (str(data.error) ?? str(data.message))) || "That answer was not saved. Please try again." };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : "That answer was not saved. Please try again." };
    }
  },
  async finish(token) {
    const data = await invoke("application-page", { token, action: "finish", disclosureInitialed: true });
    if (isObj(data) && data.ok === true) return { ok: true, signingUrl: str(data.signingUrl), emailed: data.emailed === true };
    if (isObj(data) && data.ok === false) return { ok: false, reason: str(data.reason) ?? "refused", gaps: parseGaps(data.gaps) };
    throw new Error(PAGE_DOWN);
  },
};
