// HTTP side of `ask`: auth, conversation bookkeeping, and the SSE stream. All I/O
// is injected (AskDeps) so the whole request path runs under test.
//
// Everything that can be rejected is rejected BEFORE the stream opens, as plain
// JSON with a real status code: 401 no/invalid session, 403 not admin, 404 someone
// else's (or no such) conversation, 400 bad body. Once the stream is open the
// status is 200 and a failure arrives as an `error` event.
import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import type { AskContext, AskTool } from "./types.ts";
import type { AskStore } from "./store.ts";
import { type AskMessage, type LoopOptions, type ModelTurn, runAskLoop } from "./loop.ts";
import { ASK_TIME_ZONE, buildSystem } from "./prompt.ts";

export const ASK_CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export const ALLOWED_ROLES = ["admin", "super_admin"] as const;
export const MAX_MESSAGE_CHARS = 4000;
/** Prior messages replayed to the model (text only; old tool results are not replayed). */
export const HISTORY_LIMIT = 30;

export interface AskDeps {
  store: AskStore;
  db: SupabaseClient;
  tools: AskTool[];
  /** Resolved per request, inside the stream, so a misconfigured model is an `error` event. */
  resolveModelTurn: () => Promise<{ model: string; turn: ModelTurn }>;
  now?: () => Date;
  loop?: Partial<Pick<LoopOptions, "maxToolRounds" | "softDeadlineMs" | "hardDeadlineMs" | "toolTimeoutMs" | "maxResultChars">>;
  /** ms between keep-alive comments; 0 disables (tests). */
  pingMs?: number;
}

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { ...ASK_CORS, "Content-Type": "application/json" } });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Conversation title: the first message, cut at a word boundary. No model call. */
export function titleFrom(message: string, max = 60): string {
  const one = message.replace(/\s+/g, " ").trim();
  if (one.length <= max) return one;
  const cut = one.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > max * 0.5 ? cut.slice(0, sp) : cut).replace(/[\s.,;:!?-]+$/, "")}…`;
}

export async function handleAsk(req: Request, deps: AskDeps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: ASK_CORS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const { store } = deps;
  const now = deps.now ?? (() => new Date());

  // ── Authn + role ──────────────────────────────────────────────────────────
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return json({ error: "Missing authorization" }, 401);
  let caller;
  try {
    caller = await store.getCaller(token);
  } catch (e) {
    return json({ error: String(e instanceof Error ? e.message : e) }, 500);
  }
  if (!caller) return json({ error: "Invalid session" }, 401);
  if (!caller.role || !(ALLOWED_ROLES as readonly string[]).includes(caller.role)) {
    return json({ error: "Forbidden — this chat is for admins only." }, 403);
  }
  const role = caller.role as AskContext["role"];

  // ── Body ──────────────────────────────────────────────────────────────────
  const body = await req.json().catch(() => null) as { conversation_id?: unknown; message?: unknown } | null;
  const message = typeof body?.message === "string" ? body.message.trim() : "";
  if (!message) return json({ error: "message is required" }, 400);
  if (message.length > MAX_MESSAGE_CHARS) {
    return json({ error: `message is too long (${message.length} characters; the limit is ${MAX_MESSAGE_CHARS})` }, 400);
  }
  const givenId = body?.conversation_id;
  if (givenId != null && (typeof givenId !== "string" || !UUID_RE.test(givenId))) {
    return json({ error: "conversation_id is not valid" }, 400);
  }

  // ── Conversation: must be the caller's own ────────────────────────────────
  let conversationId: string;
  let history: AskMessage[] = [];
  try {
    if (givenId) {
      const owner = await store.getConversationOwner(givenId);
      // Same answer for "not yours" and "does not exist": a caller cannot probe for ids.
      if (owner !== caller.userId) return json({ error: "Conversation not found" }, 404);
      conversationId = givenId;
      history = (await store.listMessages(conversationId, HISTORY_LIMIT))
        .filter((m) => (m.role === "user" || m.role === "assistant") && m.content.trim())
        .map((m) => ({ role: m.role, content: m.content }));
      // The API requires the first message to be the user's.
      while (history.length && history[0].role !== "user") history.shift();
    } else {
      conversationId = await store.createConversation(caller.userId, titleFrom(message));
    }
    await store.insertMessage({ conversationId, role: "user", content: message });
    await store.touchConversation(conversationId, now().toISOString());
  } catch (e) {
    return json({ error: String(e instanceof Error ? e.message : e) }, 500);
  }

  const ctx: AskContext = { userId: caller.userId, role, nowIso: now().toISOString(), timeZone: ASK_TIME_ZONE };

  // ── Stream ────────────────────────────────────────────────────────────────
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const write = (s: string) => {
        if (!open) return;
        try {
          controller.enqueue(enc.encode(s));
        } catch {
          open = false; // client went away; keep working so the answer is still saved
        }
      };
      const send = (event: string, data: unknown) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      const pingMs = deps.pingMs ?? 10_000;
      const ping = pingMs > 0 ? setInterval(() => write(": ping\n\n"), pingMs) : undefined;

      try {
        const { turn } = await deps.resolveModelTurn();
        const result = await runAskLoop({
          ...deps.loop,
          modelTurn: turn,
          tools: deps.tools,
          db: deps.db,
          ctx,
          system: buildSystem(ctx),
          messages: [...history, { role: "user", content: message }],
          emit: send,
        });
        const messageId = await store.insertMessage({
          conversationId,
          role: "assistant",
          content: result.text,
          toolTrace: result.toolTrace,
          sources: result.sources,
        });
        await store.touchConversation(conversationId, new Date().toISOString()).catch((e) =>
          console.warn(`[ask] touch failed: ${e instanceof Error ? e.message : e}`)
        );
        console.log(JSON.stringify({
          at: "ask.done", conversation_id: conversationId, stopped_by: result.stoppedBy,
          model_turns: result.modelTurns, tool_rounds: result.toolRounds,
          tools: result.toolTrace.map((t) => `${t.tool}:${t.ok ? "ok" : t.skipped ? "skipped" : "unreadable"}`),
          usage: result.usage,
        }));
        send("done", { conversation_id: conversationId, message_id: messageId, sources: result.sources });
      } catch (e) {
        console.error(`[ask] failed: ${e instanceof Error ? e.stack ?? e.message : e}`);
        // conversation_id rides along so a brand-new conversation is not orphaned in the UI.
        send("error", { message: String(e instanceof Error ? e.message : e).slice(0, 400), conversation_id: conversationId });
      } finally {
        if (ping) clearInterval(ping);
        if (open) {
          try { controller.close(); } catch { /* already closed */ }
        }
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      ...ASK_CORS,
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
