// Staff time and pay — summaries only.
//
// MIRRORS src/services/timeTracking.ts as used by /admin/time-pay:
//  • hours = listAllEntries(periodStart, periodEnd): time_entries with work_date
//    between the two dates INCLUSIVE; totalHoursByUser() sums `hours` per person.
//  • cost = hours × staff_rates.hourly_rate ("weekly hours x rate = cost").
//  • pay runs = listAllPayRuns(): period, hours, amount, status, paid_at.
//
// Super admin only (the page is `roles: SUPER`).
//
// payout_profiles is NEVER read: no bank, Wise, GCash, Zelle or tax-form detail
// can come out of this tool because the table is not in any query here.
import type { AskTool } from "../types.ts";
import { dateOnly, fetchAll, ok, type Row, sanitizeLike, staffNames, str, superOnly, unreadable } from "./_lib.ts";

export const staffTools: AskTool[] = [
  {
    name: "staff_time_summary",
    statusLabel: "Reading staff hours",
    description:
      "Hours logged per staff member between two calendar dates (inclusive), days worked, their hourly rate and the cost of those hours, plus pay runs recorded for periods overlapping the range (amount, status, paid date). Super admin only. " +
      "It never includes how or where anyone is paid (no bank or payout account details).",
    input_schema: {
      type: "object",
      properties: {
        from_date: { type: "string", description: "First work date, YYYY-MM-DD (inclusive). Weeks run Monday to Sunday." },
        to_date: { type: "string", description: "Last work date, YYYY-MM-DD (inclusive)." },
        person: { type: "string", description: "Only staff whose name contains this." },
      },
      required: ["from_date", "to_date"],
    },
    async run(db, input, ctx) {
      const gate = superOnly(ctx, "Staff time and pay");
      if (gate) return gate;
      const f = dateOnly(input.from_date, "from_date");
      const t = dateOnly(input.to_date, "to_date");
      if (f.error || t.error) return unreadable((f.error ?? t.error)!);
      if (!f.d || !t.d) return unreadable("from_date and to_date are both required (YYYY-MM-DD, inclusive)");
      if (f.d > t.d) return unreadable("from_date must not be after to_date");

      const res = await fetchAll(() =>
        db.from("time_entries").select("id,user_id,work_date,hours", { count: "exact" }).gte("work_date", f.d).lte("work_date", t.d)
          .order("work_date", { ascending: false }).order("id", { ascending: false }));
      if (res.error !== undefined) return unreadable(`Could not read time_entries: ${res.error}`);
      if (res.truncated) return unreadable(`${res.total} time entries in that range, more than this lookup reads. Use a shorter range.`);
      const entries = res.rows;

      const notes: string[] = [];
      const rates = await db.from("staff_rates").select("user_id,hourly_rate,currency,expected_weekly_hours,weekly_hours_cap");
      if (rates.error) notes.push(`Hourly rates could not be read (${rates.error.message}); rate and cost are null, meaning unknown.`);
      const rateBy = new Map(((rates.data ?? []) as Row[]).map((x) => [x.user_id, x]));

      const runs = await db.from("pay_runs").select("user_id,period_start,period_end,hours,hourly_rate,amount,currency,status,paid_at").lte("period_start", t.d).gte("period_end", f.d).order("period_start", { ascending: false }).limit(1000);
      if (runs.error) notes.push(`Pay runs could not be read (${runs.error.message}); pay_runs is null, meaning unknown.`);
      const runRows = (runs.data ?? []) as Row[];

      const names = await staffNames(db, [...entries.map((e) => e.user_id as string), ...runRows.map((x) => x.user_id as string)]);
      if (names.error) notes.push(`Staff names could not be read (${names.error}); people are shown by id.`);
      const nm = (id: string) => names.names.get(id) ?? id;

      const byUser = new Map<string, { hours: number; days: Set<string> }>();
      for (const e of entries) {
        const a = byUser.get(e.user_id) ?? { hours: 0, days: new Set<string>() };
        a.hours += Number(e.hours) || 0;
        a.days.add(e.work_date);
        byUser.set(e.user_id, a);
      }
      const who = str(input.person) ? sanitizeLike(str(input.person)!).toLowerCase() : null;
      const people = [...byUser.entries()].map(([id, a]) => {
        const rate = rateBy.get(id);
        const hourly = rates.error ? null : rate ? Number(rate.hourly_rate) : null;
        const hours = Math.round(a.hours * 100) / 100;
        return {
          person: nm(id), hours, days_worked: a.days.size,
          hourly_rate: hourly, currency: rate?.currency ?? null,
          cost_of_hours: hourly != null ? Math.round(hours * hourly * 100) / 100 : null,
          expected_weekly_hours: rate?.expected_weekly_hours ?? null, weekly_hours_cap: rate?.weekly_hours_cap ?? null,
        };
      }).filter((p) => !who || p.person.toLowerCase().includes(who)).sort((x, y) => y.hours - x.hours);

      const payRuns = runs.error ? null : runRows.map((x) => ({
        person: nm(x.user_id), period_start: x.period_start, period_end: x.period_end, hours: Number(x.hours), hourly_rate: Number(x.hourly_rate),
        amount: Number(x.amount), currency: x.currency, status: x.status, paid_at: x.paid_at,
      })).filter((p) => !who || p.person.toLowerCase().includes(who));

      const totalHours = Math.round(people.reduce((s, p) => s + p.hours, 0) * 100) / 100;
      const costKnown = people.every((p) => p.cost_of_hours != null);
      return ok(
        {
          range: { from_date: f.d, to_date: t.d },
          total_hours: totalHours,
          total_cost_of_hours: costKnown ? Math.round(people.reduce((s, p) => s + (p.cost_of_hours ?? 0), 0) * 100) / 100 : null,
          people: people.slice(0, 50),
          pay_runs: payRuns ? payRuns.slice(0, 50) : null,
          notes,
        },
        `time_entries with work_date ${f.d} to ${t.d} inclusive: ${entries.length} entries (all read) for ${byUser.size} people${who ? `, ${people.length} matching "${who}"` : ""}. Cost = hours × the person's current hourly rate` +
          `${costKnown ? "" : " (total cost is null because at least one person has no rate on file)"}. ` +
          `${payRuns ? `${payRuns.length} pay run(s) overlap the range.` : "Pay runs unreadable."} Payout account details are never read.` +
          (notes.length ? ` CAVEATS: ${notes.join(" ")}` : ""),
        { sources: [{ label: "Time & Pay", href: "/admin/time-pay" }], truncated: people.length > 50 || (payRuns?.length ?? 0) > 50 },
      );
    },
  },
];
