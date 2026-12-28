// askSse — the wire format of the Ask reply stream, and nothing else.
//
// PURE ON PURPOSE: no imports, no `import.meta.env`, no Supabase client. That is
// what lets `scripts/askSse.test.ts` run it under `deno test` (the only test
// runner this repo has) without booting the app.
//
// The `ask` edge function answers a POST with `text/event-stream`. EventSource
// cannot POST, so the page reads the body with fetch + ReadableStream and feeds
// the decoded text here. A network chunk boundary can fall ANYWHERE — mid-line,
// mid-JSON, between the `\r` and `\n` of one line ending — so the parser holds
// the unfinished tail and only emits an event once its blank-line terminator
// has arrived.

export interface AskSource {
  label: string;
  href: string;
}

export type AskEvent =
  /** A quiet working line — "Looking up submissions…". */
  | { type: "status"; label: string }
  /** Text to append to the answer. May be one token or the whole answer. */
  | { type: "delta"; text: string }
  | { type: "done"; conversationId: string | null; messageId: string | null; sources: AskSource[] }
  | { type: "error"; message: string };

interface RawEvent {
  event: string;
  data: string;
}

/** Keep only well-formed sources — a source with no label or href is not a link. */
export function normalizeSources(value: unknown): AskSource[] {
  if (!Array.isArray(value)) return [];
  const out: AskSource[] = [];
  for (const s of value) {
    if (!s || typeof s !== "object") continue;
    const label = (s as { label?: unknown }).label;
    const href = (s as { href?: unknown }).href;
    if (typeof href !== "string" || !href.trim()) continue;
    out.push({ label: typeof label === "string" && label.trim() ? label : href, href });
  }
  return out;
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/**
 * One raw SSE event → the typed event the page acts on.
 *
 * Returns null for events the page has no use for (keep-alive comments, an event
 * name this client does not know). A KNOWN event whose payload cannot be read is
 * NOT dropped — it becomes an `error`, because silently skipping a malformed
 * `delta` would show a shorter answer as though it were the whole one.
 */
export function toAskEvent(raw: RawEvent): AskEvent | null {
  const name = raw.event;
  if (name !== "status" && name !== "delta" && name !== "done" && name !== "error") return null;

  let body: unknown;
  try {
    body = JSON.parse(raw.data);
  } catch {
    // An error event that is plain text is still an error we can show verbatim.
    if (name === "error" && raw.data.trim()) return { type: "error", message: raw.data.trim() };
    return {
      type: "error",
      message: `The reply stream sent a "${name}" event that could not be read, so this answer may be incomplete.`,
    };
  }
  const o = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;

  switch (name) {
    case "status": {
      const label = str(o.label);
      return label ? { type: "status", label } : null;
    }
    case "delta": {
      const text = str(o.text);
      return text ? { type: "delta", text } : null;
    }
    case "done":
      return {
        type: "done",
        conversationId: str(o.conversation_id),
        messageId: str(o.message_id),
        sources: normalizeSources(o.sources),
      };
    case "error":
      return {
        type: "error",
        message: str(o.message) ?? str(o.error) ?? "The assistant reported an error without saying what it was.",
      };
  }
}

function parseBlock(block: string): RawEvent | null {
  let event = "message";
  const data: string[] = [];
  let sawField = false;
  for (const line of block.split("\n")) {
    if (!line || line.startsWith(":")) continue; // blank or comment / keep-alive
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1); // the spec strips ONE leading space
    if (field === "event") {
      event = value;
      sawField = true;
    } else if (field === "data") {
      data.push(value);
      sawField = true;
    }
  }
  if (!sawField) return null;
  return { event, data: data.join("\n") };
}

/**
 * Incremental SSE parser. `push` each decoded chunk as it arrives; it returns
 * the events that chunk COMPLETED (possibly none, possibly several). Call
 * `flush` once when the stream ends to collect a final event that arrived
 * without its trailing blank line.
 */
export function createAskSseParser() {
  let buffer = "";

  function drain(final: boolean): AskEvent[] {
    const out: AskEvent[] = [];
    // A trailing "\r" may be the first half of a "\r\n" split across two
    // chunks — hold it back until we can see what follows.
    let held = "";
    if (!final && buffer.endsWith("\r")) {
      held = "\r";
      buffer = buffer.slice(0, -1);
    }
    buffer = buffer.replace(/\r\n?/g, "\n");
    let cut: number;
    while ((cut = buffer.indexOf("\n\n")) !== -1) {
      const raw = parseBlock(buffer.slice(0, cut));
      buffer = buffer.slice(cut + 2);
      const ev = raw && toAskEvent(raw);
      if (ev) out.push(ev);
    }
    if (final) {
      const raw = buffer.trim() ? parseBlock(buffer) : null;
      buffer = "";
      const ev = raw && toAskEvent(raw);
      if (ev) out.push(ev);
    } else {
      buffer += held;
    }
    return out;
  }

  return {
    push(chunk: string): AskEvent[] {
      buffer += chunk;
      return drain(false);
    },
    flush(): AskEvent[] {
      return drain(true);
    },
  };
}
