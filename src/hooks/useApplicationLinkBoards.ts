// useApplicationLinkBoards — "does this deal have an application LINK, and how
// far did the merchant get with it?" for a list of deals, in one batched read.
//
// Reads public.deal_application_link_status(uuid[]) — our own application_links
// table, answered per deal. See src/lib/applicationLinkBoard.ts for what each
// fact means and how it may be worded.
//
// WHY A FUNCTION AND NOT THE TABLE. The table's row-level security shows a link
// exactly when its APPLICATION is readable, and a closer who is not a processor
// can read an application only on a deal they own — while still SEEING
// unassigned deals. For an unassigned deal with a link the table read returns no
// rows and HTTP 200: the same bytes as "no link". The function returns a row for
// every deal it answered for, so a deal it did not answer for is `unreadable`
// here instead of a false `none`. (supabase/migrations/20261229o.)
//
// UNREADABLE IS NEVER "NO LINK". While the read is out every deal is
// `checking`; if any part of it fails every deal is `unreadable`. Only a deal
// the read actually answered for may be `none`.
import { useCallback, useEffect, useMemo, useState } from "react";
import supabase from "@/supabase";
import {
  LINK_COLUMNS,
  linkBoardsByDeal,
  linkBoardsFromStatusRows,
  type LinkBoard,
  type LinkRecord,
} from "@/lib/applicationLinkBoard";

type State =
  | { kind: "checking" }
  | { kind: "unreadable"; why: string }
  | { kind: "ready"; byDeal: Map<string, LinkBoard> };

/** Deal ids per request — keeps the request address well under size limits. */
const CHUNK = 100;

/** PostgREST's code for "no such function" — the migration is not applied yet. */
const FUNCTION_MISSING = "PGRST202";

export async function readLinkBoards(ids: string[]): Promise<State> {
  if (ids.length === 0) return { kind: "ready", byDeal: new Map() };
  try {
    const rows: unknown[] = [];
    let functionMissing = false;
    for (let i = 0; i < ids.length && !functionMissing; i += CHUNK) {
      const { data, error } = await supabase.rpc("deal_application_link_status", {
        p_deal_ids: ids.slice(i, i + CHUNK),
      });
      if (error) {
        if (error.code === FUNCTION_MISSING) functionMissing = true;
        else return { kind: "unreadable", why: error.message };
      } else if (!Array.isArray(data)) {
        return { kind: "unreadable", why: "the application links read came back empty-handed" };
      } else {
        rows.push(...data);
      }
    }
    if (!functionMissing) {
      const byDeal = linkBoardsFromStatusRows(rows, ids);
      return byDeal
        ? { kind: "ready", byDeal }
        : { kind: "unreadable", why: "the application links read came back in a shape this screen does not know" };
    }
  } catch (e) {
    return { kind: "unreadable", why: e instanceof Error ? e.message : String(e) };
  }
  // ONLY when the database says the function does not exist (the migration has
  // not been applied): the direct table read this hook shipped with, so a
  // deploy ahead of the migration behaves exactly as before rather than turning
  // every "not sent" on every board into "could not read". It carries the gap
  // described at the top of this file, and is dead code once 20261229o is in.
  return readLinkBoardsFromTable(ids);
}

async function readLinkBoardsFromTable(ids: string[]): Promise<State> {
  const rows: LinkRecord[] = [];
  try {
    for (let i = 0; i < ids.length; i += CHUNK) {
      const { data, error } = await supabase
        .from("application_links")
        .select(LINK_COLUMNS)
        .in("deal_id", ids.slice(i, i + CHUNK));
      if (error) return { kind: "unreadable", why: error.message };
      if (!Array.isArray(data)) return { kind: "unreadable", why: "the application links read came back empty-handed" };
      rows.push(...(data as unknown as LinkRecord[]));
    }
  } catch (e) {
    return { kind: "unreadable", why: e instanceof Error ? e.message : String(e) };
  }
  return { kind: "ready", byDeal: linkBoardsByDeal(rows, ids) };
}

export interface ApplicationLinkBoards {
  linkFor: (dealId: string | null | undefined) => LinkBoard;
  reload: () => void;
}

export default function useApplicationLinkBoards(dealIds: (string | null | undefined)[]): ApplicationLinkBoards {
  const [state, setState] = useState<State>({ kind: "checking" });

  const ids = useMemo(() => {
    const set = new Set<string>();
    for (const id of dealIds) if (id) set.add(id);
    return [...set].sort();
  }, [dealIds]);
  const idKey = ids.join(",");

  const load = useCallback(async () => {
    setState(await readLinkBoards(ids));
    // idKey is the real dependency — see the memo above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idKey]);

  useEffect(() => {
    void load();
  }, [load]);

  const linkFor = useCallback(
    (dealId: string | null | undefined): LinkBoard => {
      if (state.kind !== "ready") return state;
      if (!dealId) return { kind: "none" };
      // A deal this read was never asked about has not been answered for.
      return state.byDeal.get(dealId) ?? { kind: "checking" };
    },
    [state],
  );

  return { linkFor, reload: () => void load() };
}
