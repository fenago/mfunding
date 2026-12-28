// Shared contract for the `ask` chat function. Do not change without updating
// index.ts (model loop) and tools/* (lookups) together.
import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";

export interface AskSource { label: string; href: string }

export interface AskContext {
  userId: string;
  role: "admin" | "super_admin";
  /** "now" for every tool in one turn, ISO string. */
  nowIso: string;
  /** IANA zone used to interpret "last week", "today". */
  timeZone: string;
}

export type AskToolResult =
  | { ok: true; data: unknown; basis: string; sources?: AskSource[]; truncated?: boolean }
  | { ok: false; unreadable: true; reason: string };

export interface AskTool {
  name: string;
  description: string;
  // JSON Schema for the tool input (Anthropic tool format).
  input_schema: Record<string, unknown>;
  /** Short present-tense label shown to the user while it runs, e.g. "Looking up submissions". */
  statusLabel: string;
  run(db: SupabaseClient, input: Record<string, unknown>, ctx: AskContext): Promise<AskToolResult>;
}
