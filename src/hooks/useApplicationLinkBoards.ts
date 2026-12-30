// useApplicationLinkBoards — "does this deal have an application LINK, and how
// far did the merchant get with it?" for a list of deals, in one batched read.
//
// Reads application_links (our own table; staff can read a link exactly when
// they can read its application). See src/lib/applicationLinkBoard.ts for what
// each fact means and how it may be worded.
//
// UNREADABLE IS NEVER "NO LINK". While the read is out every deal is
// `checking`; if any part of it fails every deal is `unreadable`. Only a read
// that came back whole may answer `none`.
import { useCallback, useEffect, useMemo, useState } from "react";
import supabase from "@/supabase";
import { LINK_COLUMNS, linkBoardsByDeal, type LinkBoard, type LinkRecord } from "@/lib/applicationLinkBoard";

type State =
  | { kind: "checking" }
  | { kind: "unreadable"; why: string }
  | { kind: "ready"; byDeal: Map<string, LinkBoard> };

/** Deal ids per request — keeps the request address well under size limits. */
const CHUNK = 100;

export async function readLinkBoards(ids: string[]): Promise<State> {
  if (ids.length === 0) return { kind: "ready", byDeal: new Map() };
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
