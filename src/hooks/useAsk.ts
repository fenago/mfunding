// useAsk — one conversation's thread + the streaming turn in flight.
//
// The page owns WHICH conversation is open (it is in the URL); this hook owns
// what is in it. Three things it is careful about:
//
//   1. A read that failed is `unreadable`, never an empty thread. An empty
//      thread renders the starter questions, which would make a conversation we
//      could not load look like a brand-new one.
//   2. A reply that errored, was stopped, or just ended keeps whatever text had
//      arrived and is LABELLED as such — partial text is never passed off as a
//      finished answer.
//   3. A new chat has no id until the server's `done` event. When the page then
//      puts that id in the URL, the hook must not wipe the answer it just
//      streamed and reload — `ownedId` is how it knows the thread on screen
//      already belongs to that id.

import { useCallback, useEffect, useRef, useState } from "react";
import { loading, ok, type Readable } from "@/lib/readable";
import {
  AskUnreachableError,
  isAbort,
  listMessages,
  streamAsk,
  type AskMessage,
} from "@/services/askService";

export interface AskThreadMessage extends AskMessage {
  /** Still receiving text. */
  streaming?: boolean;
  /** The user pressed Stop. */
  stopped?: boolean;
  /** Why this reply failed — the server's words, or the transport's. */
  error?: string;
  /** The Ask service itself could not be reached (vs. it failed mid-answer). */
  unreachable?: boolean;
  /** The saved row (and so its "How I got this" trace) could not be re-read. */
  traceUnreadable?: string;
}

let localSeq = 0;
const localId = (kind: string) => `local-${kind}-${Date.now()}-${++localSeq}`;

export function useAsk(
  conversationId: string | null,
  /** A turn ended. `id` is null when a new chat failed before the server named it. */
  onConversation: (id: string | null, wasNew: boolean) => void,
) {
  const [thread, setThread] = useState<Readable<AskThreadMessage[]>>(
    conversationId ? loading() : ok([]),
  );
  const [status, setStatus] = useState<string | null>(null);
  const [streaming, setStreaming] = useState(false);

  /** The conversation the thread currently on screen belongs to. */
  const ownedId = useRef<string | null>(null);
  /** Bumped whenever the thread is replaced, so stale async work can tell. */
  const epoch = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const onConversationRef = useRef(onConversation);
  onConversationRef.current = onConversation;

  const load = useCallback(async (id: string) => {
    const mine = ++epoch.current;
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
    setStatus(null);
    ownedId.current = id;
    setThread(loading());
    const res = await listMessages(id);
    if (epoch.current !== mine) return; // the user moved on
    setThread(res);
  }, []);

  const reset = useCallback(() => {
    epoch.current++;
    abortRef.current?.abort();
    abortRef.current = null;
    ownedId.current = null;
    setStreaming(false);
    setStatus(null);
    setThread(ok([]));
  }, []);

  useEffect(() => {
    if (conversationId === ownedId.current) return; // already showing it (see note 3)
    if (conversationId) void load(conversationId);
    else reset();
  }, [conversationId, load, reset]);

  // Leaving the page mid-reply stops the request rather than leaking it.
  useEffect(() => () => abortRef.current?.abort(), []);

  const patchLastAssistant = useCallback(
    (mine: number, patch: (m: AskThreadMessage) => AskThreadMessage) => {
      if (epoch.current !== mine) return;
      setThread((t) => {
        if (t.kind !== "ok") return t;
        const i = t.value.length - 1;
        if (i < 0 || t.value[i].role !== "assistant") return t;
        const next = t.value.slice();
        next[i] = patch(next[i]);
        return ok(next);
      });
    },
    [],
  );

  const send = useCallback(
    async (text: string) => {
      const message = text.trim();
      if (!message || abortRef.current) return;
      if (thread.kind !== "ok") return; // never append to a thread we could not read

      const mine = epoch.current;
      const startedIn = ownedId.current;
      const controller = new AbortController();
      abortRef.current = controller;
      const now = new Date().toISOString();
      setThread((t) =>
        t.kind !== "ok"
          ? t
          : ok([
              ...t.value,
              { id: localId("u"), role: "user", content: message, toolTrace: [], sources: [], created_at: now },
              { id: localId("a"), role: "assistant", content: "", toolTrace: [], sources: [], created_at: now, streaming: true },
            ]),
      );
      setStreaming(true);
      setStatus(null);

      let finishedId: string | null = null;
      let finished = false;
      try {
        await streamAsk({
          conversationId: startedIn,
          message,
          signal: controller.signal,
          onEvent: (ev) => {
            if (epoch.current !== mine) return;
            switch (ev.type) {
              case "status":
                setStatus(ev.label);
                break;
              case "delta":
                setStatus(null);
                patchLastAssistant(mine, (m) => ({ ...m, content: m.content + ev.text }));
                break;
              case "done":
                finished = true;
                finishedId = ev.conversationId ?? startedIn;
                patchLastAssistant(mine, (m) => ({
                  ...m,
                  id: ev.messageId ?? m.id,
                  sources: ev.sources,
                  streaming: false,
                }));
                break;
              case "error":
                patchLastAssistant(mine, (m) => ({ ...m, streaming: false, error: ev.message }));
                break;
            }
          },
        });
      } catch (e) {
        if (isAbort(e)) {
          patchLastAssistant(mine, (m) => ({ ...m, streaming: false, stopped: true }));
        } else {
          patchLastAssistant(mine, (m) => ({
            ...m,
            streaming: false,
            unreachable: e instanceof AskUnreachableError,
            error: e instanceof Error ? e.message : "The Ask service could not be reached.",
          }));
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        if (epoch.current === mine) {
          setStreaming(false);
          setStatus(null);
        }
      }

      if (epoch.current !== mine) return;

      if (!finished || !finishedId) {
        // Errored or stopped. The server may still have saved the question (and
        // created the conversation) — let the page refresh its list to find out.
        onConversationRef.current(startedIn, false);
        return;
      }

      const id: string = finishedId;
      ownedId.current = id;
      onConversationRef.current(id, startedIn !== id);

      // `done` carries the sources but not the trace — that lives on the saved
      // row. Re-read the conversation so "How I got this" is the stored record.
      const saved = await listMessages(id);
      if (epoch.current !== mine || ownedId.current !== id) return;
      if (saved.kind === "ok" && saved.value.length > 0) {
        setThread(saved);
      } else {
        const why =
          saved.kind === "unreadable"
            ? saved.why
            : "the saved reply was not found when it was read back";
        patchLastAssistant(mine, (m) => ({ ...m, traceUnreadable: why }));
      }
    },
    [thread.kind, patchLastAssistant],
  );

  const stop = useCallback(() => abortRef.current?.abort(), []);

  const reload = useCallback(() => {
    if (ownedId.current) void load(ownedId.current);
  }, [load]);

  /** Drop a failed/stopped question + reply pair so it can be asked again cleanly. */
  const dropLastTurn = useCallback(() => {
    setThread((t) => {
      if (t.kind !== "ok") return t;
      const v = t.value;
      const last = v[v.length - 1];
      if (!last || last.role !== "assistant" || last.streaming) return t;
      const cut = v[v.length - 2]?.role === "user" ? 2 : 1;
      return ok(v.slice(0, v.length - cut));
    });
  }, []);

  return { thread, status, streaming, send, stop, reset, reload, dropLastTurn };
}
