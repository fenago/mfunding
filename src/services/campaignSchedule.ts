// Hourly campaign schedule (Synergy telemarketing agents) → weekly cost lines.
//
// The owner sets agents × work days × hours/week × start/end when he builds the
// campaign. That schedule is stored on campaigns.schedule (migration
// 20261229l) and turned into ONE hourly_labor cost line per scheduled week:
//   incurred_on = that week's start, period_end = its last day,
//   quantity = agents × hours that week, unit 'hour', unit_cost = rate,
//   source = 'schedule'.
//
// Weeks that haven't started don't count: campaign_scorecard ignores any cost
// line with incurred_on > current_date, so cost/lead only reflects weeks the
// agents have actually begun working.
//
// Editing the schedule later replaces ONLY the generated lines dated after
// today (DB date, UTC). Lines whose week has started, and every line typed by
// hand (source NULL — including a generated line someone edited by hand), are
// never touched.
import supabase from "../supabase";
import { mustWrite } from "@/supabase/writes";

export type DayKey = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

export const DAYS: { key: DayKey; label: string; dow: number }[] = [
  { key: "mon", label: "Mon", dow: 1 },
  { key: "tue", label: "Tue", dow: 2 },
  { key: "wed", label: "Wed", dow: 3 },
  { key: "thu", label: "Thu", dow: 4 },
  { key: "fri", label: "Fri", dow: 5 },
  { key: "sat", label: "Sat", dow: 6 },
  { key: "sun", label: "Sun", dow: 0 },
];

/** Owner's plan (Dec 2026): 32 hrs/week on Mon, Wed, Thu, Fri — 8 hrs/day. */
export const DEFAULT_SCHEDULE_DAYS: DayKey[] = ["mon", "wed", "thu", "fri"];
export const DEFAULT_HOURS_PER_WEEK = 32;
export const DEFAULT_AGENTS = 1;

export interface CampaignSchedule {
  agents: number;
  days: DayKey[];
  hours_per_week: number;
  start: string; // YYYY-MM-DD
  end: string;   // YYYY-MM-DD, inclusive
  rate: number;  // $ per agent-hour
}

export interface ScheduleWeek {
  start: string;
  end: string;
  workdays: number;
  hours: number;   // agents × hours that week
  amount: number;  // hours × rate
}

const DAY_MS = 86_400_000;
const parse = (d: string) => {
  const [y, m, dd] = d.split("-").map(Number);
  return Date.UTC(y, (m || 1) - 1, dd || 1);
};
const fmt = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => fmt(parse(d) + n * DAY_MS);

/** Today as the DATABASE sees it (current_date is UTC on Supabase). */
export const dbToday = () => new Date().toISOString().slice(0, 10);

/** Next Monday on or after the given date (default today). */
export function nextMonday(from: string = dbToday()): string {
  const dow = new Date(parse(from)).getUTCDay();
  return addDays(from, (8 - dow) % 7);
}

export const hoursPerDay = (s: Pick<CampaignSchedule, "hours_per_week" | "days">) =>
  s.days.length ? s.hours_per_week / s.days.length : 0;

/** Last day of `weeks` whole weeks from start. */
export const endForWeeks = (start: string, weeks: number) => addDays(start, Math.max(1, Math.round(weeks)) * 7 - 1);

/** Whole-or-fractional weeks between start and end (inclusive), for display. */
export const weeksBetween = (start: string, end: string) => (parse(end) - parse(start) + DAY_MS) / (7 * DAY_MS);

const isValidDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(parse(d));

/**
 * Split a schedule into weeks starting on the schedule's start date. A partial
 * last week (end date mid-week) only counts the work days that fall inside it.
 */
export function scheduleWeeks(s: CampaignSchedule): ScheduleWeek[] {
  if (!isValidDate(s.start) || !isValidDate(s.end) || s.end < s.start) return [];
  if (!(s.agents > 0) || !(s.hours_per_week > 0) || s.days.length === 0) return [];
  const dows = new Set(DAYS.filter((d) => s.days.includes(d.key)).map((d) => d.dow));
  const perDay = hoursPerDay(s);
  const out: ScheduleWeek[] = [];
  for (let ws = s.start; ws <= s.end && out.length < 260; ws = addDays(ws, 7)) {
    const we = addDays(ws, 6) < s.end ? addDays(ws, 6) : s.end;
    let workdays = 0;
    for (let d = ws; d <= we; d = addDays(d, 1)) if (dows.has(new Date(parse(d)).getUTCDay())) workdays++;
    const hours = Math.round(s.agents * perDay * workdays * 100) / 100;
    if (hours <= 0) continue;
    out.push({ start: ws, end: we, workdays, hours, amount: Math.round(hours * s.rate * 100) / 100 });
  }
  return out;
}

export const weeklyCost = (s: Pick<CampaignSchedule, "agents" | "hours_per_week" | "rate">) => s.agents * s.hours_per_week * s.rate;

const shortDate = (d: string) => new Date(parse(d)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function lineFor(campaignId: string, s: CampaignSchedule, w: ScheduleWeek, team: string) {
  return {
    campaign_id: campaignId,
    kind: "hourly_labor" as const,
    description: `${team} — week of ${shortDate(w.start)} (${s.agents} agent${s.agents === 1 ? "" : "s"} × ${Math.round((w.hours / s.agents) * 100) / 100} hrs)`,
    amount: w.amount,
    quantity: w.hours,
    unit: "hour",
    unit_cost: s.rate,
    incurred_on: w.start,
    period_end: w.end,
    source: "schedule",
  };
}

export interface ScheduleSyncResult { removed: number; added: number; kept: number }

/**
 * Write the schedule's weekly cost lines.
 *  - mode "create": every week is written (a week that already started is a real cost).
 *  - mode "edit": generated lines dated after today are replaced; weeks that
 *    already started — and anything entered by hand — are left alone, and no
 *    week starting on/before today is (re)added.
 */
export async function syncScheduleCosts(
  campaignId: string, s: CampaignSchedule | null, mode: "create" | "edit", team = "Synergy telemarketers (Kyle)",
): Promise<ScheduleSyncResult> {
  const today = dbToday();
  const { data, error } = await supabase
    .from("campaign_costs").select("id, incurred_on, period_end")
    .eq("campaign_id", campaignId).eq("source", "schedule");
  if (error) throw new Error(`Can't read this campaign's scheduled cost lines: ${error.message}`);
  const existing = (data ?? []) as { id: string; incurred_on: string; period_end: string | null }[];
  const future = existing.filter((l) => l.incurred_on > today);
  const kept = existing.filter((l) => l.incurred_on <= today);
  const lastCovered = kept.reduce<string>((m, l) => ((l.period_end ?? l.incurred_on) > m ? (l.period_end ?? l.incurred_on) : m), "");

  const weeks = s ? scheduleWeeks(s) : [];
  const toAdd = weeks.filter((w) => (mode === "create" || w.start > today) && w.start > lastCovered);

  if (future.length) {
    await mustWrite("remove future scheduled cost lines", supabase.from("campaign_costs").delete().in("id", future.map((l) => l.id)));
  }
  if (toAdd.length && s) {
    await mustWrite("add scheduled weekly cost lines", supabase.from("campaign_costs").insert(toAdd.map((w) => lineFor(campaignId, s, w, team))));
  }
  return { removed: future.length, added: toAdd.length, kept: kept.length };
}
