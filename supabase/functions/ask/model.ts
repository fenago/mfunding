// Which model answers `ask`. Never hardcoded at the call site; resolved per request:
//
//   1. llm_settings.task_overrides.ask  — the super-admin's explicit pick. Wins
//      outright. A non-Anthropic provider there is REFUSED by name: the loop
//      speaks Anthropic's tool protocol, and quietly answering on some other model
//      than the one chosen would be the defect, not the fix.
//   2. Otherwise the most capable Claude model the platform already has configured:
//      the active llm_settings model, the models on the underwriting_models card,
//      and the platform's own assistant default.
import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";

export const ASK_TASK = "ask";
/** What the platform uses for its assistant role when nothing is configured
 *  (same default as deal-assistant). Always a candidate. */
export const ASK_BASELINE_MODEL = "claude-opus-5";

const FAMILY: Record<string, number> = { mythos: 4, fable: 4, opus: 3, sonnet: 2, haiku: 1 };

/** Sortable capability score: family first, then version. Unknown ids score 0. */
export function claudeRank(model: string): number {
  const m = /claude-(mythos|fable|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?:$|[-_])/i.exec(model);
  if (!m) return 0;
  return FAMILY[m[1].toLowerCase()] * 1000 + Number(m[2]) * 10 + Number(m[3] ?? 0);
}

export interface AskModelInputs {
  override?: { provider?: string; model?: string } | null;
  active?: { provider?: string; model?: string } | null;
  /** platform_settings.underwriting_models value. */
  underwriting?: Record<string, unknown> | null;
}

export function chooseAskModel(i: AskModelInputs): { model: string; why: string } {
  const ov = i.override;
  if (ov?.provider && ov.provider !== "anthropic") {
    throw new Error(
      `The "ask" chat is set to provider "${ov.provider}" in Admin → Settings (AI models), ` +
        `but it can only run on an Anthropic (Claude) model. Nothing was run and no other model was substituted.`,
    );
  }
  if (ov?.model) return { model: ov.model, why: "llm_settings.task_overrides.ask" };

  const candidates: string[] = [ASK_BASELINE_MODEL];
  if (i.active?.model && (i.active.provider ?? "anthropic") === "anthropic") candidates.push(i.active.model);
  for (const v of Object.values(i.underwriting ?? {})) {
    if (typeof v === "string" && /^claude-/i.test(v.trim())) candidates.push(v.trim());
  }
  const best = [...new Set(candidates)].sort((a, b) => claudeRank(b) - claudeRank(a))[0];
  return { model: best, why: "most capable configured Claude model" };
}

export async function resolveAskModel(db: SupabaseClient): Promise<{ model: string; why: string }> {
  const [{ data: ls, error: lsErr }, { data: pm, error: pmErr }] = await Promise.all([
    db.from("llm_settings").select("provider, model, task_overrides").eq("id", 1).maybeSingle(),
    db.from("platform_settings").select("value").eq("key", "underwriting_models").maybeSingle(),
  ]);
  // The override is the owner's explicit choice. If the row that holds it cannot be
  // read, running on a default would silently ignore that choice — so fail instead.
  if (lsErr) throw new Error(`Could not read the AI model settings: ${lsErr.message}`);
  if (pmErr) console.warn(`[ask] platform_settings.underwriting_models unreadable: ${pmErr.message}`);
  const overrides = (ls?.task_overrides ?? {}) as Record<string, { provider?: string; model?: string }>;
  return chooseAskModel({
    override: overrides[ASK_TASK] ?? null,
    active: ls ? { provider: ls.provider as string, model: ls.model as string } : null,
    underwriting: (pm?.value ?? null) as Record<string, unknown> | null,
  });
}
