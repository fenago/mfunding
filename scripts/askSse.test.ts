// Ask reply-stream (SSE) parser — the cases a real network produces.
// Run: deno test --unstable-sloppy-imports scripts/askSse.test.ts
import { createAskSseParser, toAskEvent, type AskEvent } from "../src/lib/askSse.ts";

function eq<T>(actual: T, expected: T, msg: string) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${msg}: expected ${e}, got ${a}`);
}

const ev = (name: string, data: unknown) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

Deno.test("one whole event in one chunk", () => {
  const p = createAskSseParser();
  eq(p.push(ev("status", { label: "Looking up submissions…" })), [
    { type: "status", label: "Looking up submissions…" },
  ], "status");
  eq(p.flush(), [], "nothing left");
});

Deno.test("an event split across chunks emits only once it is complete", () => {
  const wire = ev("delta", { text: "Setters made **412** dials." });
  // Split at EVERY possible byte offset — the boundary can fall anywhere.
  for (let cut = 1; cut < wire.length; cut++) {
    const p = createAskSseParser();
    const got: AskEvent[] = [...p.push(wire.slice(0, cut)), ...p.push(wire.slice(cut)), ...p.flush()];
    eq(got, [{ type: "delta", text: "Setters made **412** dials." }], `split at ${cut}`);
  }
});

Deno.test("a chunk split one character at a time still yields every event in order", () => {
  const wire =
    ev("status", { label: "Reading call logs…" }) +
    ev("delta", { text: "A" }) +
    ev("delta", { text: "B" }) +
    ev("done", { conversation_id: "c1", message_id: "m1", sources: [{ label: "Setter Performance", href: "/admin/setter-performance" }] });
  const p = createAskSseParser();
  const got: AskEvent[] = [];
  for (const ch of wire) got.push(...p.push(ch));
  got.push(...p.flush());
  eq(got, [
    { type: "status", label: "Reading call logs…" },
    { type: "delta", text: "A" },
    { type: "delta", text: "B" },
    { type: "done", conversationId: "c1", messageId: "m1", sources: [{ label: "Setter Performance", href: "/admin/setter-performance" }] },
  ], "char-by-char");
});

Deno.test("several events in one chunk all come out of that one push", () => {
  const p = createAskSseParser();
  const got = p.push(
    ev("status", { label: "Looking up deals…" }) + ev("delta", { text: "| Deal | Fit |\n|---|---|\n" }) + ev("delta", { text: "| A | Term |" }),
  );
  eq(got.map((g) => g.type), ["status", "delta", "delta"], "three events");
  eq(got[1], { type: "delta", text: "| Deal | Fit |\n|---|---|\n" }, "newlines inside JSON survive");
});

Deno.test("error event carries the server's message", () => {
  const p = createAskSseParser();
  eq(p.push(ev("delta", { text: "Partial" }) + ev("error", { message: "LLM provider returned 529" })), [
    { type: "delta", text: "Partial" },
    { type: "error", message: "LLM provider returned 529" },
  ], "delta then error");
});

Deno.test("a plain-text error event is shown verbatim, not swallowed", () => {
  eq(toAskEvent({ event: "error", data: "upstream timed out" }), { type: "error", message: "upstream timed out" }, "plain error");
});

Deno.test("a known event with unreadable JSON becomes an error, never a silent skip", () => {
  const p = createAskSseParser();
  const got = p.push("event: delta\ndata: {not json\n\n");
  eq(got.length, 1, "one event");
  eq(got[0].type, "error", "malformed delta is an error");
});

Deno.test("CRLF line endings, including a CRLF split across chunks", () => {
  const wire = 'event: delta\r\ndata: {"text":"hi"}\r\n\r\nevent: done\r\ndata: {"conversation_id":"c","message_id":"m","sources":[]}\r\n\r\n';
  for (let cut = 1; cut < wire.length; cut++) {
    const p = createAskSseParser();
    const got = [...p.push(wire.slice(0, cut)), ...p.push(wire.slice(cut)), ...p.flush()];
    eq(got, [
      { type: "delta", text: "hi" },
      { type: "done", conversationId: "c", messageId: "m", sources: [] },
    ], `crlf split at ${cut}`);
  }
});

Deno.test("keep-alive comments and unknown events are ignored", () => {
  const p = createAskSseParser();
  eq(p.push(": ping\n\n" + "event: heartbeat\ndata: {}\n\n" + ev("delta", { text: "x" })), [{ type: "delta", text: "x" }], "only the delta");
});

Deno.test("flush emits a final event that arrived without its blank line", () => {
  const p = createAskSseParser();
  eq(p.push('event: done\ndata: {"conversation_id":"c9","message_id":"m9","sources":[]}'), [], "not yet terminated");
  eq(p.flush(), [{ type: "done", conversationId: "c9", messageId: "m9", sources: [] }], "flushed");
});

Deno.test("done drops malformed sources and tolerates a missing list", () => {
  eq(
    toAskEvent({ event: "done", data: JSON.stringify({ conversation_id: "c", message_id: "m", sources: [{ label: "ok", href: "/admin/deals" }, { label: "no href" }, null, { href: "/admin/x" }] }) }),
    { type: "done", conversationId: "c", messageId: "m", sources: [{ label: "ok", href: "/admin/deals" }, { label: "/admin/x", href: "/admin/x" }] },
    "sources filtered",
  );
  eq(toAskEvent({ event: "done", data: "{}" }), { type: "done", conversationId: null, messageId: null, sources: [] }, "empty done");
});
