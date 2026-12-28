// The tool-use loop behind `ask`. No network and no database of its own: the model
// turn and the tools are injected, so every branch here runs under test.
//
//   model turn ──► text only ───────────────────────────────► done
//        │
//        └─► tool_use blocks ─► run ALL of them in parallel ─► one user message
//                               carrying every tool_result ─► next model turn
//
// LIMITS (all enforced here, in code — the prompt is not a control):
//   • maxToolRounds  — rounds of lookups per question. The round after the last
//                      allowed one is NOT run: every call in it is answered "not
//                      run", and the model gets one turn to answer with what it has.
//   • softDeadlineMs — past this, lookups stop the same way.
//   • hardDeadlineMs — the model call itself is aborted. Kept well under the 150s
//                      gateway limit so the caller always gets an answer or an
//                      error, never a silent 504.
//   • toolTimeoutMs  — one lookup. A timeout is reported as UNREADABLE, never empty.
//   • maxResultChars — a result larger than this is not cut to fit (a cut-off list
//                      reads as a complete one); it is reported unreadable-too-large.
//
// A tool that throws, times out, returns the wrong shape or says `unreadable` all
// reach the model as an is_error tool_result that says the source could not be
// read. None of them can turn into a zero.
import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import type { AnthropicContentBlock, AnthropicTurnRequest, AnthropicTurnResult } from "../_shared/llm.ts";
import type { AskContext, AskSource, AskTool, AskToolResult } from "./types.ts";
import { redactDeep, redactString } from "./redact.ts";

export type ModelTurn = (
  req: Pick<AnthropicTurnRequest, "system" | "messages" | "tools" | "signal" | "onText">,
) => Promise<AnthropicTurnResult>;

export type AskMessage = { role: "user" | "assistant"; content: string | AnthropicContentBlock[] };

export interface TraceEntry {
  tool: string;
  label: string;
  input: Record<string, unknown>;
  ok: boolean;
  basis?: string;
  truncated?: boolean;
  unreadable?: true;
  /** Set when the lookup was never attempted (budget used up) — distinct from unreadable. */
  skipped?: true;
  reason?: string;
  ms: number;
}

export type StoppedBy =
  | "answered"
  | "tool_round_cap"
  | "soft_deadline"
  | "hard_deadline"
  | "max_tokens"
  | "refusal"
  | "model_error";

export interface LoopResult {
  text: string;
  toolTrace: TraceEntry[];
  sources: AskSource[];
  stoppedBy: StoppedBy;
  modelTurns: number;
  toolRounds: number;
  usage: Record<string, number>;
}

export interface LoopOptions {
  modelTurn: ModelTurn;
  tools: AskTool[];
  db: SupabaseClient;
  ctx: AskContext;
  system: string | AnthropicContentBlock[];
  /** History plus the new user message. Not mutated. */
  messages: AskMessage[];
  emit: (event: "status" | "delta", data: Record<string, unknown>) => void;
  maxToolRounds?: number;
  softDeadlineMs?: number;
  hardDeadlineMs?: number;
  toolTimeoutMs?: number;
  maxResultChars?: number;
  now?: () => number;
}

export const LOOP_DEFAULTS = {
  maxToolRounds: 8,
  softDeadlineMs: 90_000,
  hardDeadlineMs: 125_000,
  toolTimeoutMs: 20_000,
  maxResultChars: 80_000,
} as const;

const errText = (e: unknown) => String(e instanceof Error ? e.message : e).slice(0, 300);

/** Only in-app paths ("/admin/…") may become clickable sources. A tool's data can
 *  carry text someone else wrote: a `javascript:` href, a protocol-relative
 *  `//host`, or any absolute URL must not ride out as a link the owner clicks. */
export function cleanSources(raw: unknown): AskSource[] {
  if (!Array.isArray(raw)) return [];
  const out: AskSource[] = [];
  for (const s of raw) {
    const label = typeof s?.label === "string" ? s.label.trim().slice(0, 120) : "";
    const href = typeof s?.href === "string" ? s.href.trim() : "";
    const safe = /^\/(?![\/\\])[^\s\\]*$/.test(href);
    if (label && safe) out.push({ label, href });
  }
  return out;
}

export function dedupeSources(list: AskSource[]): AskSource[] {
  const seen = new Set<string>();
  return list.filter((s) => (seen.has(s.href) ? false : (seen.add(s.href), true)));
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out after ${Math.round(ms / 1000)}s`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

function toolSpecs(tools: AskTool[]): AnthropicContentBlock[] {
  return tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema }));
}

export async function runAskLoop(o: LoopOptions): Promise<LoopResult> {
  const now = o.now ?? (() => Date.now());
  const maxToolRounds = o.maxToolRounds ?? LOOP_DEFAULTS.maxToolRounds;
  const softDeadlineMs = o.softDeadlineMs ?? LOOP_DEFAULTS.softDeadlineMs;
  const hardDeadlineMs = o.hardDeadlineMs ?? LOOP_DEFAULTS.hardDeadlineMs;
  const toolTimeoutMs = o.toolTimeoutMs ?? LOOP_DEFAULTS.toolTimeoutMs;
  const maxResultChars = o.maxResultChars ?? LOOP_DEFAULTS.maxResultChars;

  const started = now();
  const byName = new Map(o.tools.map((t) => [t.name, t]));
  const specs = toolSpecs(o.tools);
  const messages: AskMessage[] = [...o.messages];
  const toolTrace: TraceEntry[] = [];
  const sources: AskSource[] = [];
  const usage: Record<string, number> = {};
  const textParts: string[] = [];
  let modelTurns = 0;
  let toolRounds = 0;
  let stoppedBy: StoppedBy = "answered";
  /** Set once lookups have been refused; the next turn must be the answer. */
  let wrappingUp: StoppedBy | null = null;

  const say = (text: string) => {
    const lead = textParts.length ? "\n\n" : "";
    o.emit("delta", { text: lead + text });
    textParts.push(text);
  };
  const unfinished = () => {
    const labels = [...new Set(toolTrace.filter((t) => t.skipped).map((t) => t.label))];
    return labels.length ? ` Not finished: ${labels.join("; ")}.` : "";
  };

  for (;;) {
    const elapsed = now() - started;
    if (elapsed >= hardDeadlineMs) {
      stoppedBy = "hard_deadline";
      say(`I ran out of time before finishing this answer.${unfinished()} Ask again, or narrow the question.`);
      break;
    }

    o.emit("status", { label: modelTurns === 0 ? "Thinking" : wrappingUp ? "Writing the answer" : "Reading the results" });

    const ac = new AbortController();
    const kill = setTimeout(() => ac.abort(new Error("hard deadline reached")), hardDeadlineMs - elapsed);
    let turnText = "";
    let res: AnthropicTurnResult;
    try {
      res = await o.modelTurn({
        system: o.system,
        messages,
        tools: specs,
        signal: ac.signal,
        onText: (t) => {
          if (!turnText && textParts.length) o.emit("delta", { text: "\n\n" });
          turnText += t;
          o.emit("delta", { text: t });
        },
      });
    } catch (e) {
      if (turnText) textParts.push(turnText);
      const timedOut = ac.signal.aborted;
      // Nothing to show at all → this is a failure, not an answer.
      if (!textParts.length && !toolTrace.length) throw e;
      stoppedBy = timedOut ? "hard_deadline" : "model_error";
      say(
        timedOut
          ? `I ran out of time before finishing this answer.${unfinished()} What is above is incomplete.`
          : `The model call failed before this answer was finished (${errText(e)}).${unfinished()} What is above is incomplete.`,
      );
      break;
    } finally {
      clearTimeout(kill);
    }
    modelTurns++;
    for (const [k, v] of Object.entries(res.usage ?? {})) usage[k] = (usage[k] ?? 0) + v;
    if (turnText) textParts.push(turnText);

    const uses = res.content.filter((b) => b?.type === "tool_use");

    if (res.stopReason === "refusal") {
      stoppedBy = "refusal";
      say("The model declined to answer this one. Try asking it a different way.");
      break;
    }
    if (res.stopReason === "max_tokens") {
      // A tool call cut off by the length limit may be half an input. Never run it.
      stoppedBy = "max_tokens";
      say(`This answer hit the length limit and was cut off.${unfinished()} Ask for a narrower slice.`);
      break;
    }
    if (!uses.length) {
      if (wrappingUp) stoppedBy = wrappingUp;
      if (!textParts.length) say("I did not get an answer back from the model. Ask again.");
      break;
    }

    // The assistant turn goes back VERBATIM (thinking blocks included).
    messages.push({ role: "assistant", content: res.content });

    if (wrappingUp) {
      // Told to stop looking things up, and it asked again. Do not loop.
      stoppedBy = wrappingUp;
      say(`I hit the limit on lookups for one question before finishing.${unfinished()} Ask a narrower follow-up and I will pick it up from there.`);
      break;
    }

    const overRounds = toolRounds >= maxToolRounds;
    const overTime = now() - started >= softDeadlineMs;
    const invalid = new Set(res.invalidToolInputIds ?? []);

    let results: AnthropicContentBlock[];
    if (overRounds || overTime) {
      wrappingUp = overRounds ? "tool_round_cap" : "soft_deadline";
      const why = overRounds
        ? `the limit of ${maxToolRounds} rounds of lookups for one question is used up`
        : "the time allowed for one question is nearly used up";
      results = uses.map((u) => {
        const tool = byName.get(String(u.name));
        toolTrace.push({
          tool: String(u.name),
          label: tool?.statusLabel ?? String(u.name),
          input: (u.input ?? {}) as Record<string, unknown>,
          ok: false,
          skipped: true,
          reason: `not run — ${why}`,
          ms: 0,
        });
        return {
          type: "tool_result",
          tool_use_id: u.id,
          is_error: true,
          content:
            `NOT RUN: ${why}. This lookup did not happen, so you know nothing from it — it is not an empty result. ` +
            `Do not call any more tools. Answer now from the results you already have, and say plainly which part of the question was not finished.`,
        };
      });
    } else {
      toolRounds++;
      results = await Promise.all(uses.map(async (u) => {
        const name = String(u.name);
        const tool = byName.get(name);
        const input = (u.input && typeof u.input === "object" ? u.input : {}) as Record<string, unknown>;
        const t0 = now();
        let r: AskToolResult;
        if (!tool) {
          r = { ok: false, unreadable: true, reason: `there is no lookup named "${name}"` };
        } else if (invalid.has(String(u.id))) {
          r = { ok: false, unreadable: true, reason: "the lookup request was malformed (its input was not valid JSON), so it was not run" };
        } else {
          o.emit("status", { label: tool.statusLabel });
          try {
            const got = await withTimeout(tool.run(o.db, input, o.ctx), toolTimeoutMs, tool.statusLabel);
            if (got && got.ok === true && typeof got.basis === "string") r = got;
            else if (got && got.ok === false && typeof got.reason === "string") r = { ok: false, unreadable: true, reason: got.reason };
            else r = { ok: false, unreadable: true, reason: "the lookup returned something this chat could not interpret" };
          } catch (e) {
            r = { ok: false, unreadable: true, reason: `the lookup failed: ${errText(e)}` };
          }
        }

        let content = "";
        if (r.ok) {
          content = JSON.stringify(redactDeep({ ok: true, basis: r.basis, truncated: r.truncated === true, data: r.data }));
          if (content.length > maxResultChars) {
            r = {
              ok: false,
              unreadable: true,
              reason: `the result was too large to read in one go (${content.length.toLocaleString("en-US")} characters); ask for a narrower date range or fewer records`,
            };
          }
        }
        // The same guard on the two strings that leave by another door: an
        // unreadable reason (it can echo a database message) and the basis line.
        if (r.ok) r = { ...r, basis: redactString(r.basis) };
        else r = { ...r, reason: redactString(r.reason) };
        const ms = now() - t0;
        const label = tool?.statusLabel ?? name;
        if (r.ok) {
          sources.push(...cleanSources(r.sources));
          toolTrace.push({ tool: name, label, input, ok: true, basis: r.basis, ...(r.truncated ? { truncated: true } : {}), ms });
          return { type: "tool_result", tool_use_id: u.id, content };
        }
        toolTrace.push({ tool: name, label, input, ok: false, unreadable: true, reason: r.reason, ms });
        return {
          type: "tool_result",
          tool_use_id: u.id,
          is_error: true,
          content: JSON.stringify({
            ok: false,
            unreadable: true,
            reason: r.reason,
            note: "This source could NOT BE READ. That is not a count of zero and not an empty list. Tell the user it could not be read and why.",
          }),
        };
      }));
    }

    // Every result for the turn in ONE user message.
    messages.push({ role: "user", content: results });
  }

  return {
    text: textParts.join("\n\n").trim(),
    toolTrace,
    sources: dedupeSources(sources),
    stoppedBy,
    modelTurns,
    toolRounds,
    usage,
  };
}
