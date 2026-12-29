// The live application's own reads and writes of mca_applications. Everything the
// screen needs from the database is here; the edge-function calls are in
// @/lib/applicationLinkClient.
//
// SSN: the read asks for SELECT_COLUMNS (no `*`, no owner_ssn, the second owner
// picked field by field), and every write asks for `id` back and nothing else —
// mustWrite's own `.select()` would otherwise bring the whole row, SSN included,
// back into the browser.
import supabase from "@/supabase";
import { mustWrite } from "@/supabase/writes";
import { SELECT_COLUMNS } from "@/lib/universalAppStorage";

type Row = Record<string, unknown>;

export type ApplicationRead = { kind: "ok"; row: Row | null } | { kind: "unreadable"; why: string };

/** The deal's saved application. A failed read is "unreadable", never "none yet" — saving over it would mint a second application. */
export async function readApplication(dealId: string): Promise<ApplicationRead> {
  const { data, error } = await supabase.from("mca_applications").select(SELECT_COLUMNS).eq("deal_id", dealId).maybeSingle();
  if (error) return { kind: "unreadable", why: error.message };
  return { kind: "ok", row: (data as unknown as Row | null) ?? null };
}

type IdResult = { data: { id: string }[] | null; error: { message: string } | null };
type Returning = { select: (columns?: string) => PromiseLike<unknown> };
/**
 * Makes a write hand back only the row's id. mustWrite calls `.select()` on what
 * it is given; this answers that call with `.select("id")`.
 */
function idOnly(builder: Returning): PromiseLike<IdResult> & { select: () => PromiseLike<IdResult> } {
  const run = () => builder.select("id") as PromiseLike<IdResult>;
  return { select: run, then: (ok, bad) => run().then(ok, bad) };
}

/**
 * The stored owners list, for merging a second-owner answer into.
 *
 * ⚠ This is the one read that brings a second owner's SSN into the browser's
 * memory (it lives inside the list). It runs only at the moment a second-owner
 * answer is being saved, the result is merged and written straight back, and it is
 * never put in React state or drawn. A server-side merge would remove it.
 */
async function storedOwners(applicationId: string): Promise<unknown> {
  const { data, error } = await supabase.from("mca_applications").select("additional_owners").eq("id", applicationId).maybeSingle();
  if (error) throw new Error(`The second owner's saved details could not be read (${error.message}), so nothing was changed.`);
  return (data as Row | null)?.additional_owners ?? null;
}

/**
 * Save one patch. Creates the draft row the first time. Returns the row id.
 * `buildPatch` is called with the stored owners list when (and only when) the
 * patch touches the second owner.
 */
export async function saveApplication(args: {
  applicationId: string | null;
  dealId: string;
  customerId: string | null;
  touchesOwners: boolean;
  buildPatch: (owners: unknown) => Row;
}): Promise<string> {
  const { applicationId, dealId, customerId, touchesOwners, buildPatch } = args;
  if (applicationId) {
    const patch = buildPatch(touchesOwners ? await storedOwners(applicationId) : undefined);
    await mustWrite("save the application", idOnly(supabase.from("mca_applications").update(patch).eq("id", applicationId)));
    return applicationId;
  }
  const body = { ...buildPatch(undefined), deal_id: dealId, customer_id: customerId, status: "draft" };
  const rows = await mustWrite<{ id: string }>("save the application", idOnly(supabase.from("mca_applications").insert(body)));
  const id = rows[0]?.id;
  if (!id) throw new Error("The application was saved but its id did not come back. Close and reopen before typing more.");
  return id;
}

/** The ask, the use of funds and the revenue also live on the deal and the customer — keep them in step. Returns why, when one did not land. */
export async function mirrorToRecord(args: { dealId: string; customerId: string | null; deal: Row; customer: Row }): Promise<string | null> {
  const failed: string[] = [];
  if (Object.keys(args.deal).length > 0) {
    try {
      await mustWrite("save the ask on the deal", supabase.from("deals").update(args.deal).eq("id", args.dealId));
    } catch (e) {
      failed.push(e instanceof Error ? e.message : String(e));
    }
  }
  if (args.customerId && Object.keys(args.customer).length > 0) {
    try {
      await mustWrite("save the merchant's revenue", supabase.from("customers").update(args.customer).eq("id", args.customerId));
    } catch (e) {
      failed.push(e instanceof Error ? e.message : String(e));
    }
  }
  return failed.length ? `The application saved, but the deal record did not take the new numbers. ${failed.join(" ")}` : null;
}
