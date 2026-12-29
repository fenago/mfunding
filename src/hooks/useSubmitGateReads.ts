// The three reads the submit gates are judged on (new application only).
//
// Every read is one of three things and stays that way: a row, a known absence,
// or "could not read". A failed read never becomes "no underwriting" or "nobody
// confirmed" — src/lib/submitGates.ts words each case differently.
import { useCallback, useEffect, useState } from "react";
import supabase from "@/supabase";
import type { OverrideRow, Read, UwAttemptRow, UwRunRow } from "@/lib/submitGates";

export type SubmitGateReads = { run: Read<UwRunRow | null>; attempt: Read<UwAttemptRow | null>; overrides: Read<OverrideRow[]> };

const failed = (e: unknown): { ok: false; why: string } => ({ ok: false, why: e instanceof Error ? e.message : String(e) });

/**
 * The three reads the gates are judged on. `reads` is null until they land.
 *
 * `hiddenFromViewer`: the deal's underwriting is behind the closer money wall
 * for this login. RLS then answers with NO ROWS and no error, which is
 * indistinguishable from "never underwritten" — so it is reported as
 * unreadable instead of being read at all.
 */
export function useSubmitGateReads(dealId: string, enabled: boolean, hiddenFromViewer: boolean) {
  const [reads, setReads] = useState<SubmitGateReads | null>(null);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (!enabled) { setReads(null); return; }
    let alive = true;
    (async () => {
      if (hiddenFromViewer) {
        const hidden = { ok: false as const, why: "this deal is not assigned to you, so its underwriting is hidden from your login" };
        if (alive) setReads({ run: hidden, attempt: hidden, overrides: hidden });
        return;
      }
      const [run, attempt, overrides] = await Promise.all([
        (async (): Promise<Read<UwRunRow | null>> => {
          try {
            const { data, error } = await supabase.from("deal_underwriting")
              .select("version, created_at, metrics, per_statement, product_fit")
              .eq("deal_id", dealId).order("version", { ascending: false }).limit(1).maybeSingle();
            return error ? failed(error.message) : { ok: true, value: (data as UwRunRow | null) ?? null };
          } catch (e) { return failed(e); }
        })(),
        (async (): Promise<Read<UwAttemptRow | null>> => {
          try {
            const { data, error } = await supabase.from("deal_underwriting_attempts")
              .select("started_at, finished_at, outcome, detail, underwriting_id")
              .eq("deal_id", dealId).order("started_at", { ascending: false }).limit(1).maybeSingle();
            return error ? failed(error.message) : { ok: true, value: (data as UwAttemptRow | null) ?? null };
          } catch (e) { return failed(e); }
        })(),
        (async (): Promise<Read<OverrideRow[]>> => {
          try {
            const { data, error } = await supabase.from("deal_submit_overrides")
              .select("kind, lender_id, by_name, reason, confirmed_months, created_at")
              .eq("deal_id", dealId).order("created_at", { ascending: false });
            if (error) return failed(error.message);
            if (data == null) return failed("the read came back empty");
            return { ok: true, value: data as OverrideRow[] };
          } catch (e) { return failed(e); }
        })(),
      ]);
      if (alive) setReads({ run, attempt, overrides });
    })();
    return () => { alive = false; };
  }, [dealId, enabled, hiddenFromViewer, tick]);

  return { reads, reload };
}
