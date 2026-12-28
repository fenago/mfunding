// askService — everything the Ask page says to the backend.
//
//   • streamAsk()            POST /functions/v1/ask and hand each SSE event to the page
//   • listConversations()    the signed-in admin's saved conversations (RLS: own rows)
//   • listMessages()         one conversation's messages
//   • rename / delete        the only two writes the client is allowed
//
// The client NEVER inserts a conversation or a message — the edge function does,
// with the service role. So a brand-new chat has no id until `done` returns one.
//
// EVERY READ RETURNS A Readable<T>. A failed read is "unreadable", carrying the
// real error text; it is never coalesced into an empty list. An empty list here
// would render as "No conversations yet", which is a lie when the table could
// not be reached (and it cannot be, until the migration is applied).

import supabase from "@/supabase";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "@/config";
import { mustWrite } from "@/supabase/writes";
import { readResult, type Readable } from "@/lib/readable";
import { createAskSseParser, normalizeSources, type AskEvent, type AskSource } from "@/lib/askSse";

export type { AskEvent, AskSource };

export interface AskConversation {
  id: string;
  title: string | null;
  created_at: string;
  updated_at: string;
}

/** One lookup the assistant ran. Shape written by the `ask` edge function. */
export interface AskToolTraceEntry {
  tool: string;
  label: string;
  input: Record<string, unknown> | null;
  /** false = this source could NOT be read; the answer was written without it. */
  ok: boolean;
  /** The lookup's own statement of what it counted and how. */
  basis: string | null;
  /** The lookup hit a row cap — the figure is a floor, not a total. */
  truncated: boolean;
  /**
   * The lookup was NEVER ATTEMPTED (the per-question lookup or time budget was
   * used up). ok is false, but this is a different fact from "could not be read":
   * nothing was tried, so nothing is wrong with the source.
   */
  skipped: boolean;
  /** Why it could not be read, or why it was not run (only when ok is false). */
  reason: string | null;
  ms: number | null;
}

export interface AskMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  toolTrace: AskToolTraceEntry[];
  sources: AskSource[];
  created_at: string;
}

/**
 * tool_trace is free-form jsonb. Read it defensively: an entry we cannot
 * recognise is kept (as "Lookup") rather than dropped, because dropping it would
 * under-report what the answer was built from.
 */
export function normalizeToolTrace(value: unknown): AskToolTraceEntry[] {
  if (!Array.isArray(value)) return [];
  const out: AskToolTraceEntry[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const e = raw as Record<string, unknown>;
    const s = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
    const tool = s(e.tool) ?? s(e.name) ?? "lookup";
    const reason = s(e.reason) ?? s(e.error);
    const input = e.input ?? e.args;
    out.push({
      tool,
      label: s(e.label) ?? tool.replace(/_/g, " "),
      input: input && typeof input === "object" ? (input as Record<string, unknown>) : null,
      // Unreadable if it says so in ANY of the ways the contract allows.
      ok: !(e.ok === false || e.unreadable === true || (e.ok !== true && !!reason)),
      basis: s(e.basis),
      truncated: e.truncated === true,
      skipped: e.skipped === true,
      reason,
      ms: typeof e.ms === "number" ? e.ms : null,
    });
  }
  return out;
}

export async function listConversations(): Promise<Readable<AskConversation[]>> {
  const res = await supabase
    .from("ask_conversations")
    .select("id, title, created_at, updated_at")
    .order("updated_at", { ascending: false })
    .limit(200);
  return readResult<AskConversation[]>(res, []);
}

export async function listMessages(conversationId: string): Promise<Readable<AskMessage[]>> {
  const res = await supabase
    .from("ask_messages")
    .select("id, role, content, tool_trace, sources, created_at")
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: true })
    .limit(1000);
  if (res.error) return { kind: "unreadable", why: res.error.message };
  const rows = (res.data ?? []) as Array<{
    id: string;
    role: string;
    content: string | null;
    tool_trace: unknown;
    sources: unknown;
    created_at: string;
  }>;
  return {
    kind: "ok",
    value: rows.map((r) => ({
      id: r.id,
      role: r.role === "user" ? "user" : "assistant",
      content: r.content ?? "",
      toolTrace: normalizeToolTrace(r.tool_trace),
      sources: normalizeSources(r.sources),
      created_at: r.created_at,
    })),
  };
}

/** Throws DbWriteError (with the real reason) if the rename did not land. */
export async function renameConversation(id: string, title: string): Promise<void> {
  await mustWrite(
    "Rename conversation",
    supabase.from("ask_conversations").update({ title }).eq("id", id),
  );
}

/** Throws DbWriteError if nothing was deleted (RLS, or already gone). */
export async function deleteConversation(id: string): Promise<void> {
  await mustWrite("Delete conversation", supabase.from("ask_conversations").delete().eq("id", id));
}

/** The function could not be reached, or refused before the stream opened. */
export class AskUnreachableError extends Error {
  constructor(message: string, public status: number | null) {
    super(message);
    this.name = "AskUnreachableError";
  }
}

export const isAbort = (e: unknown): boolean =>
  e instanceof DOMException ? e.name === "AbortError" : (e as { name?: string } | null)?.name === "AbortError";

/** Pull the server's own words out of a non-2xx body ({ error } or { message }). */
async function refusalText(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  try {
    const body = JSON.parse(text) as { error?: unknown; message?: unknown; msg?: unknown };
    const said = [body.error, body.message, body.msg].find((v) => typeof v === "string" && v.trim());
    if (typeof said === "string") return said;
  } catch {
    /* not JSON — fall through to the raw text */
  }
  return text.trim().slice(0, 300);
}

/**
 * Ask a question and stream the reply.
 *
 * Resolves when the stream has ended — after a `done` or an `error` event has
 * been delivered to `onEvent`. If the body ends with NEITHER, a synthetic
 * `error` is delivered: a reply that just stops is not a finished answer and
 * must not be presented as one.
 *
 * Rejects with AskUnreachableError when the function could not be reached or
 * answered non-2xx, and with an AbortError when `signal` aborts (Stop button).
 */
export async function streamAsk(opts: {
  conversationId: string | null;
  message: string;
  signal: AbortSignal;
  onEvent: (event: AskEvent) => void;
}): Promise<void> {
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw new AskUnreachableError(`Could not read your sign-in session: ${sessionError.message}`, null);
  const token = sessionData.session?.access_token;
  if (!token) throw new AskUnreachableError("You are signed out. Sign in again to ask a question.", 401);

  let res: Response;
  try {
    res = await fetch(`${SUPABASE_URL}/functions/v1/ask`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        apikey: SUPABASE_ANON_KEY,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify(
        opts.conversationId
          ? { conversation_id: opts.conversationId, message: opts.message }
          : { message: opts.message },
      ),
      signal: opts.signal,
    });
  } catch (e) {
    if (isAbort(e)) throw e;
    throw new AskUnreachableError(
      `The Ask service could not be reached (${e instanceof Error ? e.message : "network error"}).`,
      null,
    );
  }

  if (!res.ok) {
    const said = await refusalText(res);
    throw new AskUnreachableError(
      `The Ask service answered HTTP ${res.status}${said ? `: ${said}` : res.status === 404 ? " — the function is not deployed." : "."}`,
      res.status,
    );
  }
  if (!res.body) {
    throw new AskUnreachableError("The Ask service answered with no reply body.", res.status);
  }
  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("text/event-stream")) {
    const said = await refusalText(res);
    throw new AskUnreachableError(
      `The Ask service answered, but not with a reply stream (${contentType || "no content type"})${said ? `: ${said}` : "."}`,
      res.status,
    );
  }

  const parser = createAskSseParser();
  const decoder = new TextDecoder();
  const reader = res.body.getReader();
  let ended = false; // saw done or error
  const deliver = (events: AskEvent[]) => {
    for (const ev of events) {
      if (ended) return; // nothing after the terminal event is meaningful
      if (ev.type === "done" || ev.type === "error") ended = true;
      opts.onEvent(ev);
    }
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      deliver(parser.push(decoder.decode(value, { stream: true })));
      if (ended) break;
    }
    if (!ended) deliver(parser.push(decoder.decode()));
    if (!ended) deliver(parser.flush());
  } catch (e) {
    if (isAbort(e)) throw e;
    if (!ended) {
      ended = true;
      opts.onEvent({
        type: "error",
        message: `The connection dropped before the reply finished (${e instanceof Error ? e.message : "network error"}).`,
      });
    }
  } finally {
    reader.cancel().catch(() => undefined);
  }

  if (!ended) {
    opts.onEvent({
      type: "error",
      message: "The reply ended before the assistant said it was finished, so it may be incomplete.",
    });
  }
}
