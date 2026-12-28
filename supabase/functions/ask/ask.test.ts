// ask — the loop, the request path, the stream parser, dates and model choice,
// with a scripted model and in-memory tools/store. No network, no database.
//
// Each test names the failure it exists to catch. Every one of them was seen RED
// (by breaking the line it guards) before it was accepted as green — a check that
// has never failed is not a check.
//
// Run: deno test --node-modules-dir=auto --allow-read=supabase/functions/ask supabase/functions/ask/ask.test.ts
// (--allow-read is for the one test that reads evals.md to check its tool names; without
//  the flag that test FAILS rather than skips.)
import { assert, assertEquals, assertRejects, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { type AnthropicContentBlock, type AnthropicTurnResult, consumeAnthropicStream } from "../_shared/llm.ts";
import type { AskContext, AskTool, AskToolResult } from "./types.ts";
import { type AskMessage, type ModelTurn, runAskLoop } from "./loop.ts";
import { handleAsk, titleFrom } from "./handler.ts";
import type { AskStore } from "./store.ts";
import { ASK_SYSTEM, buildSystem, localMidnightIso, resolveDateRanges } from "./prompt.ts";
import { chooseAskModel } from "./model.ts";
import { redactDeep } from "./redact.ts";

// ── fixtures ────────────────────────────────────────────────────────────────

const db = {} as SupabaseClient;
const ctx: AskContext = { userId: "u-admin", role: "super_admin", nowIso: "2026-12-28T15:00:00.000Z", timeZone: "America/New_York" };

const text = (t: string): AnthropicContentBlock => ({ type: "text", text: t });
const use = (id: string, name: string, input: Record<string, unknown> = {}): AnthropicContentBlock => ({ type: "tool_use", id, name, input });
const turn = (content: AnthropicContentBlock[], stopReason?: string, extra: Partial<AnthropicTurnResult> = {}): AnthropicTurnResult => ({
  content,
  stopReason: stopReason ?? (content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn"),
  usage: { input_tokens: 10, output_tokens: 5 },
  model: "test-model",
  invalidToolInputIds: [],
  ...extra,
});

/** A model that plays back a script and records every request it was sent. */
function scripted(script: Array<AnthropicTurnResult | ((req: Parameters<ModelTurn>[0]) => AnthropicTurnResult)>) {
  const requests: Array<{ messages: AskMessage[] }> = [];
  let i = 0;
  const model: ModelTurn = (req) => {
    requests.push({ messages: structuredClone(req.messages) as AskMessage[] });
    const step = script[Math.min(i++, script.length - 1)];
    const res = typeof step === "function" ? step(req) : step;
    for (const b of res.content) if (b.type === "text") req.onText?.(b.text);
    return Promise.resolve(res);
  };
  return { model, requests, calls: () => i };
}

function tool(name: string, run: AskTool["run"], statusLabel = `Looking up ${name}`): AskTool {
  return { name, description: name, input_schema: { type: "object", properties: {} }, statusLabel, run };
}

function collector() {
  const events: Array<{ event: string; data: Record<string, unknown> }> = [];
  return { events, emit: (event: string, data: Record<string, unknown>) => void events.push({ event, data }) };
}

/** The tool_result blocks the model was sent in request #n (0-based). */
function resultsIn(req: { messages: AskMessage[] }): AnthropicContentBlock[] {
  const last = req.messages[req.messages.length - 1];
  return Array.isArray(last.content) ? last.content.filter((b) => b.type === "tool_result") : [];
}

const userMsg = (t: string): AskMessage[] => [{ role: "user", content: t }];

// ── loop: unreadable is never zero ──────────────────────────────────────────

Deno.test("a tool that THROWS reaches the model as unreadable, not as an empty result", async () => {
  const m = scripted([turn([use("t1", "setters")]), turn([text("The setter scorecard could not be read.")])]);
  const c = collector();
  const r = await runAskLoop({
    modelTurn: m.model, db, ctx, system: "s", messages: userMsg("how did the setters do"), emit: c.emit,
    tools: [tool("setters", () => { throw new Error("connection terminated"); })],
  });

  const [res] = resultsIn(m.requests[1]);
  assertEquals(res.is_error, true);
  const payload = JSON.parse(res.content);
  assertEquals(payload.unreadable, true);
  assertStringIncludes(payload.reason, "connection terminated");
  assertStringIncludes(payload.note, "not a count of zero");
  assert(!("data" in payload), "an unreadable result must carry no data the model could read as empty");

  assertEquals(r.toolTrace.length, 1);
  assertEquals(r.toolTrace[0].ok, false);
  assertEquals(r.toolTrace[0].unreadable, true);
  assertStringIncludes(r.toolTrace[0].reason!, "connection terminated");
});

Deno.test("a tool that RETURNS unreadable keeps its own reason, in the result and in the trace", async () => {
  const m = scripted([turn([use("t1", "wavv")]), turn([text("ok")])]);
  const r = await runAskLoop({
    modelTurn: m.model, db, ctx, system: "s", messages: userMsg("q"), emit: collector().emit,
    tools: [tool("wavv", () => Promise.resolve({ ok: false, unreadable: true, reason: "WAVV key returns 401" }))],
  });
  const [res] = resultsIn(m.requests[1]);
  assertEquals(res.is_error, true);
  assertEquals(JSON.parse(res.content).reason, "WAVV key returns 401");
  assertEquals(r.toolTrace[0].reason, "WAVV key returns 401");
});

Deno.test("a tool that hangs is cut off and reported unreadable", async () => {
  const m = scripted([turn([use("t1", "slow")]), turn([text("ok")])]);
  let timer: number | undefined;
  const r = await runAskLoop({
    modelTurn: m.model, db, ctx, system: "s", messages: userMsg("q"), emit: collector().emit, toolTimeoutMs: 20,
    tools: [tool("slow", () => new Promise<AskToolResult>((res) => { timer = setTimeout(() => res({ ok: true, data: [], basis: "b" }), 5000); }))],
  });
  clearTimeout(timer);
  assertEquals(r.toolTrace[0].unreadable, true);
  assertStringIncludes(r.toolTrace[0].reason!, "timed out");
  assertEquals(resultsIn(m.requests[1])[0].is_error, true);
});

Deno.test("a tool returning the wrong shape is unreadable, not passed through", async () => {
  const m = scripted([turn([use("t1", "odd")]), turn([text("ok")])]);
  const r = await runAskLoop({
    modelTurn: m.model, db, ctx, system: "s", messages: userMsg("q"), emit: collector().emit,
    // deno-lint-ignore no-explicit-any
    tools: [tool("odd", () => Promise.resolve({ rows: [] } as any))],
  });
  assertEquals(r.toolTrace[0].unreadable, true);
  assertEquals(resultsIn(m.requests[1])[0].is_error, true);
});

Deno.test("a result too large to send is reported too-large, never cut to fit", async () => {
  const m = scripted([turn([use("t1", "big")]), turn([text("ok")])]);
  const r = await runAskLoop({
    modelTurn: m.model, db, ctx, system: "s", messages: userMsg("q"), emit: collector().emit, maxResultChars: 200,
    tools: [tool("big", () => Promise.resolve({ ok: true, basis: "all deals", data: "x".repeat(1000), sources: [{ label: "Deals", href: "/admin/deals" }] }))],
  });
  const [res] = resultsIn(m.requests[1]);
  assertEquals(res.is_error, true);
  assertStringIncludes(JSON.parse(res.content).reason, "too large");
  assert(!res.content.includes("xxxx"), "no part of the oversized data may be sent");
  assertEquals(r.toolTrace[0].unreadable, true);
  assertEquals(r.sources, [], "a result the model never saw must not be cited as a source");
});

Deno.test("an unknown tool name and a malformed tool input are answered with errors, and nothing runs", async () => {
  let ran = 0;
  const m = scripted([
    turn([use("t1", "no_such_tool"), use("t2", "real")], "tool_use", { invalidToolInputIds: ["t2"] }),
    turn([text("ok")]),
  ]);
  const r = await runAskLoop({
    modelTurn: m.model, db, ctx, system: "s", messages: userMsg("q"), emit: collector().emit,
    tools: [tool("real", () => { ran++; return Promise.resolve({ ok: true, data: 1, basis: "b" }); })],
  });
  assertEquals(ran, 0, "a tool must not run on an input that did not parse");
  const res = resultsIn(m.requests[1]);
  assertEquals(res.map((x) => x.tool_use_id), ["t1", "t2"]);
  assert(res.every((x) => x.is_error === true));
  assertStringIncludes(r.toolTrace[0].reason!, "no lookup named");
  assertStringIncludes(r.toolTrace[1].reason!, "malformed");
});

// ── loop: mechanics ─────────────────────────────────────────────────────────

Deno.test("every tool_use in a turn runs in parallel and all results go back in ONE user message", async () => {
  let inFlight = 0, peak = 0;
  const slow = (v: number): AskTool["run"] => async () => {
    inFlight++; peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, 15));
    inFlight--;
    return { ok: true, data: v, basis: `b${v}` };
  };
  const m = scripted([turn([text("checking"), use("a", "one"), use("b", "two")]), turn([text("done")])]);
  const c = collector();
  const r = await runAskLoop({
    modelTurn: m.model, db, ctx, system: "s", messages: userMsg("q"), emit: c.emit,
    tools: [tool("one", slow(1), "Looking up one"), tool("two", slow(2), "Looking up two")],
  });
  assertEquals(peak, 2, "the two lookups must overlap");
  const msgs = m.requests[1].messages;
  assertEquals(msgs.length, 3); // user, assistant(tool_use), user(tool_results)
  assertEquals(msgs[1].role, "assistant");
  assertEquals((msgs[1].content as AnthropicContentBlock[]).length, 3, "the assistant turn goes back verbatim");
  assertEquals(resultsIn(m.requests[1]).map((x) => x.tool_use_id), ["a", "b"]);
  assertEquals(c.events.filter((e) => e.event === "status").map((e) => e.data.label),
    ["Thinking", "Looking up one", "Looking up two", "Reading the results"]);
  assertEquals(r.text, "checking\n\ndone");
  assertEquals(c.events.filter((e) => e.event === "delta").map((e) => e.data.text).join(""), r.text,
    "what was streamed must equal what is stored");
  assertEquals(r.stoppedBy, "answered");
});

Deno.test("ITERATION CAP: lookups stop at the cap, the model is told, and it answers with what it has", async () => {
  let ran = 0;
  const always = (n: number) => turn([use(`t${n}`, "deals", { page: n })]);
  const m = scripted([always(1), always(2), always(3), turn([text("Here is what I found so far; the third page was not checked.")])]);
  const r = await runAskLoop({
    modelTurn: m.model, db, ctx, system: "s", messages: userMsg("q"), emit: collector().emit, maxToolRounds: 2,
    tools: [tool("deals", () => { ran++; return Promise.resolve({ ok: true, data: [ran], basis: `page ${ran}` }); }, "Looking up deals")],
  });
  assertEquals(ran, 2, "exactly maxToolRounds rounds of lookups may run");
  assertEquals(m.calls(), 4);
  const [refused] = resultsIn(m.requests[3]);
  assertEquals(refused.is_error, true);
  assertStringIncludes(refused.content, "NOT RUN");
  assertStringIncludes(refused.content, "not an empty result");
  assertEquals(r.stoppedBy, "tool_round_cap");
  assertEquals(r.toolTrace.map((t) => [t.ok, t.skipped ?? false]), [[true, false], [true, false], [false, true]]);
  assert(!r.toolTrace[2].unreadable, "a lookup that was never attempted is 'skipped', not 'unreadable'");
  assertStringIncludes(r.text, "third page was not checked");
});

Deno.test("ITERATION CAP: a model that keeps asking after being told to stop cannot loop forever", async () => {
  let ran = 0;
  const m = scripted([turn([use("t", "deals")])]); // asks for a lookup on every turn, forever
  const c = collector();
  const r = await runAskLoop({
    modelTurn: m.model, db, ctx, system: "s", messages: userMsg("q"), emit: c.emit, maxToolRounds: 3,
    tools: [tool("deals", () => { ran++; return Promise.resolve({ ok: true, data: [], basis: "b" }); }, "Looking up deals")],
  });
  assertEquals(ran, 3);
  assertEquals(m.calls(), 5, "3 rounds + the refused round + one last chance, then stop");
  assertEquals(r.stoppedBy, "tool_round_cap");
  assertStringIncludes(r.text, "limit on lookups");
  assertStringIncludes(r.text, "Not finished: Looking up deals");
  assert(c.events.some((e) => e.event === "delta" && String(e.data.text).includes("limit on lookups")), "the user must be told, not left with silence");
});

Deno.test("SOFT DEADLINE: past it, lookups are refused and the model wraps up", async () => {
  let clock = 0, ran = 0;
  const m = scripted([
    () => { clock = 95_000; return turn([use("t1", "deals")]); },
    turn([text("Out of time; nothing was looked up.")]),
  ]);
  const r = await runAskLoop({
    modelTurn: m.model, db, ctx, system: "s", messages: userMsg("q"), emit: collector().emit, now: () => clock,
    softDeadlineMs: 90_000, hardDeadlineMs: 125_000,
    tools: [tool("deals", () => { ran++; return Promise.resolve({ ok: true, data: [], basis: "b" }); })],
  });
  assertEquals(ran, 0);
  assertEquals(r.stoppedBy, "soft_deadline");
  assertStringIncludes(resultsIn(m.requests[1])[0].content, "time allowed");
});

Deno.test("HARD DEADLINE: no model call is started once the wall-clock budget is gone", async () => {
  let clock = 0;
  const m = scripted([() => { clock = 130_000; return turn([use("t1", "deals")]); }]);
  const r = await runAskLoop({
    modelTurn: m.model, db, ctx, system: "s", messages: userMsg("q"), emit: collector().emit, now: () => clock,
    softDeadlineMs: 200_000, hardDeadlineMs: 125_000,
    tools: [tool("deals", () => Promise.resolve({ ok: true, data: [], basis: "b" }))],
  });
  assertEquals(m.calls(), 1);
  assertEquals(r.stoppedBy, "hard_deadline");
  assertStringIncludes(r.text, "ran out of time");
});

Deno.test("a turn cut off by max_tokens never runs its (possibly half-written) tool call", async () => {
  let ran = 0;
  const m = scripted([turn([text("Partial"), use("t1", "deals")], "max_tokens")]);
  const r = await runAskLoop({
    modelTurn: m.model, db, ctx, system: "s", messages: userMsg("q"), emit: collector().emit,
    tools: [tool("deals", () => { ran++; return Promise.resolve({ ok: true, data: [], basis: "b" }); })],
  });
  assertEquals(ran, 0);
  assertEquals(r.stoppedBy, "max_tokens");
  assertStringIncludes(r.text, "cut off");
});

Deno.test("a model failure with nothing to show is an ERROR; with partial work it is a labelled partial answer", async () => {
  const boom: ModelTurn = () => Promise.reject(new Error("anthropic HTTP 529: overloaded"));
  await assertRejects(
    () => runAskLoop({ modelTurn: boom, db, ctx, system: "s", messages: userMsg("q"), emit: collector().emit, tools: [] }),
    Error, "529",
  );

  let n = 0;
  const second: ModelTurn = (req) => {
    if (n++ === 0) return scripted([turn([use("t1", "deals")])]).model(req);
    return Promise.reject(new Error("anthropic HTTP 529: overloaded"));
  };
  const r = await runAskLoop({
    modelTurn: second, db, ctx, system: "s", messages: userMsg("q"), emit: collector().emit,
    tools: [tool("deals", () => Promise.resolve({ ok: true, data: [1], basis: "b" }))],
  });
  assertEquals(r.stoppedBy, "model_error");
  assertStringIncludes(r.text, "incomplete");
  assertEquals(r.toolTrace.length, 1, "the lookups that did run are still recorded");
});

Deno.test("sources are de-duplicated and an unsafe href never becomes a link", async () => {
  const m = scripted([turn([use("a", "one"), use("b", "two")]), turn([text("ok")])]);
  const r = await runAskLoop({
    modelTurn: m.model, db, ctx, system: "s", messages: userMsg("q"), emit: collector().emit,
    tools: [
      tool("one", () => Promise.resolve({ ok: true, data: 1, basis: "b", sources: [
        { label: "Deals", href: "/admin/deals" }, { label: "Evil", href: "javascript:alert(1)" }, { label: "Proto", href: "//evil.example/x" },
      ] })),
      tool("two", () => Promise.resolve({ ok: true, data: 2, basis: "b", sources: [
        { label: "Deals again", href: "/admin/deals" }, { label: "Setters", href: "/admin/setter-performance" },
      ] })),
    ],
  });
  assertEquals(r.sources, [{ label: "Deals", href: "/admin/deals" }, { label: "Setters", href: "/admin/setter-performance" }]);
});

Deno.test("SSNs, EINs, credential lines and sensitive fields are withheld BEFORE the model sees a result", async () => {
  const m = scripted([turn([use("t1", "deal")]), turn([text("ok")])]);
  await runAskLoop({
    modelTurn: m.model, db, ctx, system: "s", messages: userMsg("q"), emit: collector().emit,
    tools: [tool("deal", () => Promise.resolve({ ok: true, basis: "1 deal", data: {
      business_name: "Synthetic Bakery LLC",
      owner_ssn: "123-45-6789",
      ein: "12-3456789",
      bank_account_number: 9988776655,
      notes: "Owner SSN is 987-65-4321, EIN 98-7654321.\nportal login: bob / password: hunter2\nCalled 754-555-0100 on 2026-12-22.",
      amount: 50000,
    } }))],
  });
  const sent = resultsIn(m.requests[1])[0].content as string;
  for (const secret of ["123-45-6789", "12-3456789", "9988776655", "987-65-4321", "98-7654321", "hunter2"]) {
    assert(!sent.includes(secret), `${secret} reached the model`);
  }
  // ...and the guard must not eat what it should leave alone.
  for (const keep of ["Synthetic Bakery LLC", "754-555-0100", "2026-12-22", "50000"]) assertStringIncludes(sent, keep);
  assertEquals(redactDeep({ routing: { bank: "Chase" } }), { routing: { bank: "Chase" } }, "only values are withheld, not whole sub-objects");
});

// ── request path ────────────────────────────────────────────────────────────

function memoryStore(seed: { callers: Record<string, { userId: string; role: string | null }> }) {
  const conversations = new Map<string, { user_id: string; title: string; updated_at: string }>();
  const messages: Array<{ id: string; conversationId: string; role: "user" | "assistant"; content: string; toolTrace?: unknown; sources?: unknown }> = [];
  let failHistory = false;
  let n = 0;
  const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  const store: AskStore = {
    getCaller: (t) => Promise.resolve(seed.callers[t] ?? null),
    getConversationOwner: (id) => Promise.resolve(conversations.get(id)?.user_id ?? null),
    createConversation: (userId, title) => { const id = uuid(); conversations.set(id, { user_id: userId, title, updated_at: "" }); return Promise.resolve(id); },
    listMessages: (id, limit) => failHistory
      ? Promise.reject(new Error("Could not read the conversation history: timeout"))
      : Promise.resolve(messages.filter((m) => m.conversationId === id).slice(-limit).map((m) => ({ role: m.role, content: m.content }))),
    insertMessage: (m) => { const id = uuid(); messages.push({ id, ...m }); return Promise.resolve(id); },
    touchConversation: (id, at) => { conversations.get(id)!.updated_at = at; return Promise.resolve(); },
  };
  return { store, conversations, messages, breakHistory: () => { failHistory = true; } };
}

const CALLERS = {
  "tok-owner": { userId: "u-owner", role: "super_admin" },
  "tok-admin": { userId: "u-admin", role: "admin" },
  "tok-closer": { userId: "u-closer", role: "closer" },
  "tok-user": { userId: "u-user", role: "user" },
  "tok-norole": { userId: "u-ghost", role: null },
};

const post = (token: string | null, body: unknown) =>
  new Request("http://x/functions/v1/ask", {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });

async function sse(res: Response) {
  const raw = await res.text();
  return raw.split("\n\n").filter((f) => f.startsWith("event:")).map((f) => {
    const [e, d] = f.split("\n");
    return { event: e.slice(7), data: JSON.parse(d.slice(6)) };
  });
}

function deps(s: ReturnType<typeof memoryStore>, m: ReturnType<typeof scripted>, tools: AskTool[] = []) {
  return { store: s.store, db, tools, pingMs: 0, resolveModelTurn: () => Promise.resolve({ model: "test-model", turn: m.model }) };
}

Deno.test("NON-ADMIN 403: closers, plain users and role-less accounts are refused before anything runs or is saved", async () => {
  for (const tok of ["tok-closer", "tok-user", "tok-norole"]) {
    const s = memoryStore({ callers: CALLERS });
    const m = scripted([turn([text("should never be produced")])]);
    const res = await handleAsk(post(tok, { message: "how many deals" }), deps(s, m));
    assertEquals(res.status, 403, tok);
    assertStringIncludes((await res.json()).error, "admins only");
    assertEquals(m.calls(), 0, "the model must not be called for a refused caller");
    assertEquals(s.messages.length, 0);
    assertEquals(s.conversations.size, 0);
  }
  const s = memoryStore({ callers: CALLERS });
  const m = scripted([turn([text("x")])]);
  assertEquals((await handleAsk(post(null, { message: "hi" }), deps(s, m))).status, 401);
  assertEquals((await handleAsk(post("tok-forged", { message: "hi" }), deps(s, m))).status, 401);
  assertEquals(m.calls(), 0);
});

Deno.test("admin and super_admin both pass", async () => {
  for (const tok of ["tok-owner", "tok-admin"]) {
    const s = memoryStore({ callers: CALLERS });
    const res = await handleAsk(post(tok, { message: "hello" }), deps(s, scripted([turn([text("Hi.")])])));
    assertEquals(res.status, 200);
    assertEquals(res.headers.get("content-type"), "text/event-stream");
    await res.text();
  }
});

Deno.test("CONVERSATION OWNERSHIP: another admin's conversation is 404, is not read, and nothing is written to it", async () => {
  const s = memoryStore({ callers: CALLERS });
  const first = await sse(await handleAsk(post("tok-owner", { message: "owner's private question" }), deps(s, scripted([turn([text("Owner's answer.")])]))));
  const convId = first.find((e) => e.event === "done")!.data.conversation_id as string;
  const before = s.messages.length;

  const m = scripted([turn([text("leak")])]);
  const res = await handleAsk(post("tok-admin", { conversation_id: convId, message: "what did he ask?" }), deps(s, m));
  assertEquals(res.status, 404);
  assertEquals(m.calls(), 0, "the other admin's history must never reach the model");
  assertEquals(s.messages.length, before, "nothing may be appended to someone else's conversation");

  // A conversation that does not exist answers the same way (no probing for ids).
  const none = await handleAsk(post("tok-admin", { conversation_id: "11111111-1111-4111-8111-111111111111", message: "x" }), deps(s, m));
  assertEquals(none.status, 404);
  assertEquals((await handleAsk(post("tok-admin", { conversation_id: "not-a-uuid", message: "x" }), deps(s, m))).status, 400);
});

Deno.test("happy path: stream order, saved rows, trace, sources, and history on the follow-up", async () => {
  const s = memoryStore({ callers: CALLERS });
  const subs = tool("submissions", () => Promise.resolve({
    ok: true, basis: "submissions 2026-12-21 to 2026-12-27, 3 records", data: [{ deal: "Synthetic Bakery LLC" }],
    sources: [{ label: "Deals", href: "/admin/deals" }],
  }), "Looking up submissions");
  const m1 = scripted([turn([use("t1", "submissions", { from: "2026-12-21", to: "2026-12-27" })]), turn([text("**3** submissions last week.")])]);
  const ev = await sse(await handleAsk(post("tok-owner", { message: "How many submissions did we have last week, and what fits each one of them?" }), deps(s, m1, [subs])));

  assertEquals(ev.map((e) => e.event), ["status", "status", "status", "delta", "done"]);
  assertEquals(ev[1].data.label, "Looking up submissions");
  const done = ev[4].data;
  assertEquals(done.sources, [{ label: "Deals", href: "/admin/deals" }]);
  assertEquals(Object.keys(done).sort(), ["conversation_id", "message_id", "sources"]);

  assertEquals(s.messages.map((x) => x.role), ["user", "assistant"]);
  const saved = s.messages[1];
  assertEquals(saved.id, done.message_id);
  assertEquals(saved.content, "**3** submissions last week.");
  const trace = saved.toolTrace as Array<Record<string, unknown>>;
  assertEquals(trace.length, 1);
  assertEquals([trace[0].tool, trace[0].ok, trace[0].basis], ["submissions", true, "submissions 2026-12-21 to 2026-12-27, 3 records"]);
  assertEquals(trace[0].input, { from: "2026-12-21", to: "2026-12-27" });
  const conv = s.conversations.get(done.conversation_id as string)!;
  assertEquals(conv.user_id, "u-owner");
  assert(conv.title.length <= 61 && conv.title.endsWith("…"), `title should be a short summary, got "${conv.title}"`);
  assert(conv.updated_at, "updated_at must be bumped");

  // Follow-up in the same conversation: the earlier exchange is replayed to the model.
  const m2 = scripted([turn([text("The bakery one.")])]);
  await sse(await handleAsk(post("tok-owner", { conversation_id: done.conversation_id, message: "which is the biggest?" }), deps(s, m2)));
  assertEquals(m2.requests[0].messages.map((x) => [x.role, x.content]), [
    ["user", "How many submissions did we have last week, and what fits each one of them?"],
    ["assistant", "**3** submissions last week."],
    ["user", "which is the biggest?"],
  ]);
  assertEquals(s.messages.length, 4);
});

Deno.test("history that cannot be READ fails the request; it is not treated as an empty conversation", async () => {
  const s = memoryStore({ callers: CALLERS });
  const ev = await sse(await handleAsk(post("tok-owner", { message: "first" }), deps(s, scripted([turn([text("a")])]))));
  const id = ev.at(-1)!.data.conversation_id;
  s.breakHistory();
  const m = scripted([turn([text("answering with amnesia")])]);
  const res = await handleAsk(post("tok-owner", { conversation_id: id, message: "and the second one?" }), deps(s, m));
  assertEquals(res.status, 500);
  assertStringIncludes((await res.json()).error, "history");
  assertEquals(m.calls(), 0);
});

Deno.test("a failure after the stream opens arrives as an `error` event, and no assistant row is saved", async () => {
  const s = memoryStore({ callers: CALLERS });
  const res = await handleAsk(post("tok-owner", { message: "hi" }), {
    store: s.store, db, tools: [], pingMs: 0,
    resolveModelTurn: () => Promise.reject(new Error('No API key configured for provider "anthropic".')),
  });
  assertEquals(res.status, 200);
  const ev = await sse(res);
  assertEquals(ev.at(-1)!.event, "error");
  assertStringIncludes(ev.at(-1)!.data.message, "No API key");
  assertEquals(s.messages.map((x) => x.role), ["user"]);
});

Deno.test("bad bodies are 400", async () => {
  const s = memoryStore({ callers: CALLERS });
  const m = scripted([turn([text("x")])]);
  assertEquals((await handleAsk(post("tok-owner", { message: "   " }), deps(s, m))).status, 400);
  assertEquals((await handleAsk(post("tok-owner", { message: "x".repeat(4001) }), deps(s, m))).status, 400);
  assertEquals((await handleAsk(new Request("http://x", { method: "GET" }), deps(s, m))).status, 405);
  assertEquals(titleFrom("How did the setters perform last week?"), "How did the setters perform last week?");
});

// ── stream parser ───────────────────────────────────────────────────────────

const frame = (o: Record<string, unknown>) => `event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`;
const RECORDED = [
  { type: "message_start", message: { model: "claude-test", usage: { input_tokens: 42, output_tokens: 1 } } },
  { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "need the " } },
  { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "scorecard" } },
  { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "SIG==" } },
  { type: "content_block_stop", index: 0 },
  { type: "ping" },
  { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Let me " } },
  { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "check — café." } },
  { type: "content_block_stop", index: 1 },
  { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu_1", name: "setters", input: {} } },
  { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"from":"2026-' } },
  { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '12-21","to":"2026-12-27"}' } },
  { type: "content_block_stop", index: 2 },
  { type: "content_block_start", index: 3, content_block: { type: "tool_use", id: "toolu_2", name: "noargs", input: {} } },
  { type: "content_block_stop", index: 3 },
  { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 77 } },
  { type: "message_stop" },
];

/** Deliver `s` in `size`-byte chunks so frames (and multi-byte characters) split mid-way. */
function chunked(s: string, size: number): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(s);
  let i = 0;
  return new ReadableStream({
    pull(c) {
      if (i >= bytes.length) return c.close();
      c.enqueue(bytes.slice(i, i += size));
    },
  });
}

Deno.test("the stream parser rebuilds text, thinking (with signature) and tool calls from arbitrarily split chunks", async () => {
  for (const size of [1, 7, 64, 100_000]) {
    const seen: string[] = [];
    const r = await consumeAnthropicStream(chunked(RECORDED.map(frame).join(""), size), (t) => seen.push(t));
    assertEquals(r.content, [
      { type: "thinking", thinking: "need the scorecard", signature: "SIG==" },
      { type: "text", text: "Let me check — café." },
      { type: "tool_use", id: "toolu_1", name: "setters", input: { from: "2026-12-21", to: "2026-12-27" } },
      { type: "tool_use", id: "toolu_2", name: "noargs", input: {} },
    ], `chunk size ${size}`);
    assertEquals(seen.join(""), "Let me check — café.");
    assertEquals(r.stopReason, "tool_use");
    assertEquals(r.usage, { input_tokens: 42, output_tokens: 77 });
    assertEquals(r.invalidToolInputIds, []);
  }
});

Deno.test("a stream cut off mid-answer throws; a truncated tool input is flagged, not guessed; an error event throws", async () => {
  const cut = RECORDED.slice(0, 10).map(frame).join("");
  await assertRejects(() => consumeAnthropicStream(chunked(cut, 50)), Error, "before message_stop");

  const bad = structuredClone(RECORDED);
  (bad[13].delta as Record<string, unknown>).partial_json = '12-21","to":'; // never closed
  const r = await consumeAnthropicStream(chunked(bad.map(frame).join(""), 50));
  assertEquals(r.invalidToolInputIds, ["toolu_1"]);
  assertEquals(r.content[2].input, {});

  const err = [RECORDED[0], { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }].map(frame).join("");
  await assertRejects(() => consumeAnthropicStream(chunked(err, 50)), Error, "Overloaded");
});

// ── dates, model, prompt ────────────────────────────────────────────────────

Deno.test("relative dates are resolved in US Eastern, Monday-to-Sunday weeks", () => {
  // Monday 2026-12-28, 10:00 ET.
  const mon = resolveDateRanges("2026-12-28T15:00:00.000Z", "America/New_York");
  assertEquals([mon.today, mon.weekday], ["2026-12-28", "Monday"]);
  assertEquals(mon.ranges["last week"], { from: "2026-12-21", to: "2026-12-27" });
  assertEquals(mon.ranges["this week (so far)"], { from: "2026-12-28", to: "2026-12-28" });
  assertEquals(mon.ranges["last month"], { from: "2026-11-01", to: "2026-11-30" });

  // 03:00 UTC on Monday is still SUNDAY evening in New York — the whole table shifts.
  const sunNight = resolveDateRanges("2026-12-28T03:00:00.000Z", "America/New_York");
  assertEquals([sunNight.today, sunNight.weekday], ["2026-12-27", "Sunday"]);
  assertEquals(sunNight.ranges["last week"], { from: "2026-12-14", to: "2026-12-20" });
  assertEquals(sunNight.ranges["this week (so far)"], { from: "2026-12-21", to: "2026-12-27" });

  // Year boundary: January's "last month" is December of the year before.
  const jan = resolveDateRanges("2027-01-02T17:00:00.000Z", "America/New_York");
  assertEquals(jan.ranges["last month"], { from: "2026-12-01", to: "2026-12-31" });
  assertEquals(jan.ranges["last week"], { from: "2026-12-21", to: "2026-12-27" });
});

Deno.test("the system prompt is a stable cached block followed by the per-request date block", () => {
  const a = buildSystem({ nowIso: "2026-12-28T15:00:00.000Z", timeZone: "America/New_York" });
  const b = buildSystem({ nowIso: "2026-12-29T15:00:00.000Z", timeZone: "America/New_York" });
  assertEquals(a[0], b[0], "the first block must be byte-identical across requests or the cache never hits");
  assertEquals(a[0].cache_control, { type: "ephemeral" });
  assert(!a[1].cache_control);
  assertStringIncludes(a[1].text, "last week: 2026-12-21 to 2026-12-27 | from 2026-12-21T00:00:00-05:00 | to (exclusive) 2026-12-28T00:00:00-05:00");
  // Offsets follow daylight time, and the changeover days take the offset in force AT local midnight.
  assertEquals(localMidnightIso("2026-07-01", "America/New_York"), "2026-07-01T00:00:00-04:00");
  assertEquals(localMidnightIso("2026-03-08", "America/New_York"), "2026-03-08T00:00:00-05:00"); // spring forward at 02:00
  assertEquals(localMidnightIso("2026-03-09", "America/New_York"), "2026-03-09T00:00:00-04:00");
  assertEquals(localMidnightIso("2026-11-01", "America/New_York"), "2026-11-01T00:00:00-04:00"); // fall back at 02:00
  assertEquals(localMidnightIso("2026-11-02", "America/New_York"), "2026-11-02T00:00:00-05:00");
  // A zone where UTC midnight falls AFTER the changeover but local midnight is before it.
  assertEquals(localMidnightIso("2026-10-04", "Australia/Sydney"), "2026-10-04T00:00:00+10:00");
  assertEquals(localMidnightIso("2026-10-05", "Australia/Sydney"), "2026-10-05T00:00:00+11:00");
  assert(!/\b20\d\d-\d\d-\d\d\b/.test(ASK_SYSTEM), "no date may be baked into the cached block");
});

Deno.test("model choice: an explicit ask override wins; otherwise the most capable configured Claude; a non-Claude override is refused", () => {
  assertEquals(chooseAskModel({ override: { model: "claude-sonnet-5" }, active: { provider: "anthropic", model: "claude-opus-5" } }).model, "claude-sonnet-5");
  // What the live settings hold today: sonnet-4-6 active, no overrides, no underwriting_models row.
  assertEquals(chooseAskModel({ active: { provider: "anthropic", model: "claude-sonnet-4-6" } }).model, "claude-opus-5");
  assertEquals(chooseAskModel({ active: { provider: "anthropic", model: "claude-sonnet-4-6" }, underwriting: { judge_model: "claude-opus-5-5", extraction_model: "claude-sonnet-5" } }).model, "claude-opus-5-5");
  assertEquals(chooseAskModel({ active: { provider: "openai", model: "gpt-x" } }).model, "claude-opus-5", "a non-Anthropic active model is not a candidate");
  let threw = "";
  try { chooseAskModel({ override: { provider: "gemini", model: "gemini-2.0" } }); } catch (e) { threw = String(e); }
  assertStringIncludes(threw, "no other model was substituted");
});

// ── integration: the REAL tools behind the loop ─────────────────────────────
// Added when the data side (tools/*), the model side (loop/prompt) and the page
// were merged. These run the real TOOLS array against a recording fake client.

import { cleanSources } from "./loop.ts";
import { TOOLS } from "./tools/index.ts";
import { redactMerchant } from "./tools/_lib.ts";
import { latestUnderwriting } from "./tools/productFit.ts";

const REAL_TOOL_NAMES = [
  "pipeline_summary", "list_deals", "get_deal", "list_submissions", "product_fit_for_deals", "setter_performance",
  "search_funders", "get_funder", "campaign_performance", "lead_source_performance", "commissions_summary",
  "documents_on_file", "staff_time_summary",
];

/** A PostgREST-shaped fake: every builder method chains, awaiting it resolves
 *  `answer(table, selectedColumns)`. Records every table and rpc that was touched. */
function fakeDb(answer: (table: string, cols: string) => { data?: unknown; error?: { message: string } | null; count?: number | null } = () => ({ data: [] })) {
  const touched: string[] = [];
  const rpcs: string[] = [];
  const builder = (table: string) => {
    let cols = "";
    const b: Record<string, unknown> = {};
    const settle = () => {
      const a = answer(table, cols);
      const data = a.data ?? [];
      return { data, error: a.error ?? null, count: a.count ?? (Array.isArray(data) ? data.length : null) };
    };
    const proxy: unknown = new Proxy(b, {
      get(_t, prop) {
        if (prop === "then") return (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(settle()).then(res, rej);
        if (prop === "select") return (c: string) => { cols = c; return proxy; };
        if (prop === "maybeSingle" || prop === "single") return () => { const s = settle(); return Promise.resolve({ ...s, data: Array.isArray(s.data) ? s.data[0] ?? null : s.data }); };
        if (["insert", "update", "upsert", "delete"].includes(String(prop))) return () => { throw new Error(`WRITE attempted on ${table}: ${String(prop)}`); };
        return () => proxy;
      },
    });
    return proxy;
  };
  const client = {
    from: (t: string) => { touched.push(t); return builder(t); },
    rpc: (name: string) => { rpcs.push(name); return Promise.resolve({ data: [], error: null }); },
  } as unknown as SupabaseClient;
  return { client, touched, rpcs };
}

const adminCtx: AskContext = { ...ctx, role: "admin" };
const realTool = (name: string) => TOOLS.find((t) => t.name === name)!;

Deno.test("the registry is the real 13 tools, each one satisfying the contract the loop relies on", () => {
  assertEquals(TOOLS.map((t) => t.name).sort(), [...REAL_TOOL_NAMES].sort(), "the stub registry (or a renamed tool) must not ship");
  for (const t of TOOLS) {
    assert(/^[a-z][a-z0-9_]{1,63}$/.test(t.name), `${t.name}: not a valid tool name`);
    assert(t.statusLabel.trim().length > 3, `${t.name}: no statusLabel`);
    assert(t.description.trim().length > 40, `${t.name}: no description`);
    assertEquals(t.input_schema.type, "object", `${t.name}: input_schema must be an object schema`);
    assertEquals(typeof t.run, "function");
    // Every required input must be declared, or the model is asked for a field it cannot see.
    const props = Object.keys((t.input_schema.properties ?? {}) as Record<string, unknown>);
    for (const r of (t.input_schema.required ?? []) as string[]) assert(props.includes(r), `${t.name}: required "${r}" is not a property`);
  }
});

Deno.test("every tool name written in the prompt or the eval set is a real tool", async () => {
  const evals = await Deno.readTextFile(new URL("./evals.md", import.meta.url));
  const real = new Set(REAL_TOOL_NAMES);
  // Backticked snake_case words in the eval set that are used AS tool names.
  const evalNames = [...evals.matchAll(/\*\*Tools:\*\*([^\n]*)/g)].flatMap((m) => [...m[1].matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((x) => x[1]));
  assert(evalNames.length > 15, "the eval set should name tools");
  for (const n of evalNames) assert(real.has(n), `evals.md names a lookup that does not exist: ${n}`);
  // The prompt's lookup list: "- name — what it does".
  const promptNames = [...ASK_SYSTEM.matchAll(/^- ([a-z]+(?:_[a-z]+)+) — /gm)].map((m) => m[1]);
  assertEquals([...promptNames].sort(), [...REAL_TOOL_NAMES].sort(), "the prompt must list exactly the real lookups");
  assertStringIncludes(ASK_SYSTEM, "carries its zone offset");
});

Deno.test("SUPER-ADMIN GATES read ctx.role, refuse before any read, and cannot be argued past by tool input", async () => {
  for (const name of ["commissions_summary", "staff_time_summary"]) {
    const f = fakeDb();
    // The model can put anything in the input; none of it is a role.
    const r = await realTool(name).run(f.client, { role: "super_admin", as: "super_admin", from_date: "2026-12-21", to_date: "2026-12-27" }, adminCtx);
    assertEquals(r.ok, false, `${name} answered an admin`);
    assert(!r.ok && /super admin/.test(r.reason));
    assertEquals(f.touched, [], `${name} read ${f.touched.join(", ")} before checking the role`);
  }
  // The same calls as the super admin do reach the tables.
  const f = fakeDb();
  const ok = await realTool("commissions_summary").run(f.client, {}, ctx);
  assertEquals(ok.ok, true);
  assert(f.touched.includes("commissions"));

  // lead sources: the live block is for both roles, the stored cost sheet is not.
  const a = fakeDb();
  const asAdmin = await realTool("lead_source_performance").run(a.client, { role: "super_admin" }, adminCtx);
  assert(asAdmin.ok && (asAdmin.data as Record<string, unknown>).stored_cost_sheet === "restricted to the super admin");
  assert(!a.touched.includes("lead_sources"), "an admin's question read the cost sheet");
  const s = fakeDb();
  await realTool("lead_source_performance").run(s.client, {}, ctx);
  assert(s.touched.includes("lead_sources"));

  // get_deal: the commission rows on one deal follow the same rule.
  const dealRow = { id: "11111111-1111-4111-8111-111111111111", deal_number: "MF-2026-0901", customer_id: null, status: "submitted_to_funder" };
  for (const [c, expectRead] of [[adminCtx, false], [ctx, true]] as const) {
    const g = fakeDb((table) => (table === "deals" ? { data: [dealRow] } : { data: [] }));
    const r = await realTool("get_deal").run(g.client, { deal_id: dealRow.id }, c);
    assert(r.ok, "get_deal should answer");
    assertEquals(g.touched.includes("commissions"), expectRead);
    if (!expectRead) assertEquals((r.data as Record<string, unknown>).commissions, "restricted to the super admin");
  }
});

Deno.test("no tool reads a secrets table, and no tool writes", async () => {
  const FORBIDDEN = ["llm_provider_keys", "payout_profiles", "lender_portal_credentials", "vault", "secrets", "decrypted_secrets"];
  const f = fakeDb(); // any insert/update/upsert/delete on this client throws
  const inputs: Record<string, Record<string, unknown>> = {
    setter_performance: { from: "2026-12-21T00:00:00-05:00", to: "2026-12-28T00:00:00-05:00" },
    staff_time_summary: { from_date: "2026-12-21", to_date: "2026-12-27" },
    product_fit_for_deals: { scope: "open" },
    get_deal: { business_name: "Synthetic Bakery" },
    documents_on_file: { business_name: "Synthetic Bakery" },
    get_funder: { name: "Synthetic Funder" },
  };
  for (const t of TOOLS) {
    const r = await t.run(f.client, inputs[t.name] ?? {}, ctx);
    assert(r.ok === true || (r.ok === false && r.unreadable === true), `${t.name} returned neither shape`);
    if (r.ok) assert(typeof r.basis === "string" && r.basis.length > 10, `${t.name}: success without a basis`);
  }
  for (const t of f.touched) assert(!FORBIDDEN.some((x) => t.includes(x)), `a tool read ${t}`);
});

Deno.test("a date with no zone offset is refused by the tools, not guessed", async () => {
  const f = fakeDb();
  for (const bad of ["2026-12-21", "2026-12-21T00:00:00"]) {
    const r = await realTool("setter_performance").run(f.client, { from: bad, to: "2026-12-28T00:00:00-05:00" }, ctx);
    assert(!r.ok && /zone offset/.test(r.reason), `"${bad}" was accepted`);
  }
  assertEquals(f.touched, []);
});

Deno.test("setter scorecard: a short read from the application-status check is reported, never treated as 'no phantom sends'", async () => {
  // Under the service role deal_application_status answers for nobody (it gates on
  // auth.uid()), so it returns 0 rows for N deals. That must surface as unreadable.
  const f = fakeDb((table) => {
    if (table === "platform_settings") return { data: [{ value: { last_status: "ok", last_sync_at: "2026-12-28T14:00:00Z" } }] };
    if (table === "deals") return { data: [{ id: "d1", application_sent_by: "s1", application_sent_at: "2026-12-22T15:00:00.000Z", assigned_closer_id: "s1", status: "application_sent" }] };
    return { data: [] };
  });
  const r = await realTool("setter_performance").run(f.client, { from: "2026-12-21T00:00:00-05:00", to: "2026-12-28T00:00:00-05:00" }, ctx);
  assert(r.ok);
  assertEquals(f.rpcs, ["deal_application_status"]);
  assertEquals((r.data as Record<string, unknown>).applications_sent_phantom_check, "unreadable");
  assertStringIncludes(r.basis, "returned 0 of 1 deals");
});

Deno.test("product fit: a v2 run reports headline, detail, confirm items, fallback path and ceiling; a v1 run reports none as ABSENT, not empty", async () => {
  const v2 = {
    engine: "uwFit/v2", computed_at: "2026-12-28T12:00:00.000Z", status: "ok", status_reason: null,
    basis: { revenue_used: 41000, revenue_statements: 52000, source: "conservative", note: "Left out deposits the underwriter flagged." },
    rows: [{ id: "term", line: "Term & LOC", funder: "Synthetic Credit Co", verdict: "maybe", needs: "680+ credit", merchant: "not on file", note: "confirm: credit", amount: 60000 }],
    recommendation: {
      kind: "line_if", line_id: "term", line: "Term & LOC", funder: "Synthetic Credit Co", amount: 60000,
      headline: "Best path: Term & LOC with Synthetic Credit Co — confirm credit first", detail: "Revenue and time in business clear their box.",
      product: "Term loan", confirm: ["Confirm the owner's credit score (680+ needed)"], cautions: ["3 NSFs in the latest month"],
      alternatives: [{ line_id: "wc", line: "Working Capital", funder: "Synthetic Advance Co", amount: 35000 }],
      ruled_out: [{ line_id: "micro", line: "Micro", reason: "ask is above the line's maximum", workable: false }],
      passed: [{ label: "$20K+/mo revenue", detail: "$41,000 ≥ $20,000", cite: "box row 4" }],
      unverified: [{ label: "680+ credit", detail: "not on file" }],
      ceiling: { advance: 35000, credit: 60000, ask: 75000 },
    },
    to_check: ["Latest statement is a partial month."],
  };
  const v1 = { status: "ok", status_reason: null, basis: v2.basis, rows: v2.rows, to_check: [], computed_at: "2026-12-07T12:00:00.000Z",
    recommendation: { kind: "line", line_id: "wc", line: "Working Capital", funder: "Synthetic Advance Co", amount: 30000, headline: "Working Capital fits", detail: "Clears the box." } };
  const f = fakeDb((table, cols) => {
    if (table !== "deal_underwriting") return { data: [] };
    const light = [{ id: "r2", deal_id: "dA", version: 3, created_at: "x" }, { id: "r1", deal_id: "dB", version: 1, created_at: "x" }];
    if (!cols.includes("product_fit")) return { data: light };
    return { data: [{ ...light[0], product_fit: v2, max_affordable_advance: 90000 }, { ...light[1], product_fit: v1 }] };
  });
  const out = await latestUnderwriting(f.client, ["dA", "dB", "dC"], true);
  assertEquals(out.error, undefined);
  const a = out.byDeal.get("dA")!.product_fit as Record<string, unknown>;
  const rec = a.recommendation as Record<string, unknown>;
  assertEquals(a.engine, "uwFit/v2");
  assertEquals([rec.headline, rec.detail, rec.funder, rec.amount, rec.product], [v2.recommendation.headline, v2.recommendation.detail, "Synthetic Credit Co", 60000, "Term loan"]);
  assertEquals(rec.confirm_before_submitting, v2.recommendation.confirm);
  assertEquals(rec.fallback_path_in_order, [{ line: "Working Capital", funder: "Synthetic Advance Co", amount: 35000 }]);
  assertEquals(rec.ceiling_this_run_supports, { advance: 35000, credit: 60000, merchant_asked_for: 75000 });
  assertEquals(a.to_check, v2.to_check);
  assertEquals((rec.requirements_unverified as unknown[]).length, 1);
  // The metric that v2 no longer treats as THE ceiling is labelled for what it is.
  assertEquals((out.byDeal.get("dA")!.key_metrics as Record<string, unknown>).revenue_only_advance_ceiling, 90000);

  const b = (out.byDeal.get("dB")!.product_fit as Record<string, unknown>);
  const recB = b.recommendation as Record<string, unknown>;
  assertEquals(recB.headline, "Working Capital fits");
  assertEquals(b.engine, "not recorded on this run");
  for (const k of ["confirm_before_submitting", "fallback_path_in_order", "ceiling_this_run_supports"]) assert(!(k in recB), `${k} was invented for a v1 run`);
  // A deal with no run is still returned, and says so.
  assertEquals(out.byDeal.get("dC")!.underwriting, "no_underwriting_run");
});

Deno.test("source links are in-app paths only; merchant phone and email typed into a note are masked", () => {
  assertEquals(
    cleanSources([
      { label: "Deal", href: "/admin/deals/1" }, { label: "Out", href: "https://evil.example/x" }, { label: "Http", href: "http://x" },
      { label: "Proto", href: "//evil.example" }, { label: "Back", href: "/\\evil.example" }, { label: "Js", href: "javascript:alert(1)" },
      { label: "", href: "/admin/deals" },
    ]),
    [{ label: "Deal", href: "/admin/deals/1" }],
  );
  const masked = redactMerchant("Owner said call (305) 555-0142 or 305-555-0143, +1 305.555.0144; email owner@syntheticbakery.example. Needs $45,000 by 2026-12-31, 2 positions.")!;
  for (const leak of ["555-0142", "555-0143", "555.0144", "owner@syntheticbakery.example"]) assert(!masked.includes(leak), `${leak} survived`);
  for (const keep of ["$45,000", "2026-12-31", "2 positions"]) assertStringIncludes(masked, keep);
  assertEquals(redactDeep({ owner_dob: "1980-01-02", date_of_birth: "1980-01-02", business: "Synthetic Bakery LLC" }),
    { owner_dob: "[withheld]", date_of_birth: "[withheld]", business: "Synthetic Bakery LLC" });
});
