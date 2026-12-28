// Persistence for `ask`, behind an interface so the handler runs under test with an
// in-memory store. Every read here THROWS on a database error: "could not read the
// conversation" must never be mistaken for "no such conversation" or "no history".
import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import type { AskSource } from "./types.ts";

export interface AskCaller { userId: string; role: string | null }
export interface StoredMessage { role: "user" | "assistant"; content: string }

export interface AskStore {
  /** null = the token is not a valid session. */
  getCaller(token: string): Promise<AskCaller | null>;
  /** null = no such conversation. */
  getConversationOwner(id: string): Promise<string | null>;
  createConversation(userId: string, title: string): Promise<string>;
  /** Oldest first, at most `limit` most recent. */
  listMessages(conversationId: string, limit: number): Promise<StoredMessage[]>;
  insertMessage(m: {
    conversationId: string;
    role: "user" | "assistant";
    content: string;
    toolTrace?: unknown[] | null;
    sources?: AskSource[] | null;
  }): Promise<string>;
  touchConversation(id: string, atIso: string): Promise<void>;
}

export function supabaseAskStore(db: SupabaseClient): AskStore {
  return {
    async getCaller(token) {
      const { data, error } = await db.auth.getUser(token);
      const user = data?.user;
      if (error || !user) return null;
      const { data: profile, error: pErr } = await db.from("profiles").select("role").eq("id", user.id).maybeSingle();
      if (pErr) throw new Error(`Could not read your profile: ${pErr.message}`);
      return { userId: user.id, role: (profile?.role as string | undefined) ?? null };
    },
    async getConversationOwner(id) {
      const { data, error } = await db.from("ask_conversations").select("user_id").eq("id", id).maybeSingle();
      if (error) throw new Error(`Could not read the conversation: ${error.message}`);
      return (data?.user_id as string | undefined) ?? null;
    },
    async createConversation(userId, title) {
      const { data, error } = await db.from("ask_conversations").insert({ user_id: userId, title }).select("id").single();
      if (error || !data) throw new Error(`Could not start the conversation: ${error?.message ?? "no row returned"}`);
      return data.id as string;
    },
    async listMessages(conversationId, limit) {
      const { data, error } = await db.from("ask_messages")
        .select("role, content, created_at")
        .eq("conversation_id", conversationId)
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) throw new Error(`Could not read the conversation history: ${error.message}`);
      return (data ?? []).reverse().map((r) => ({ role: r.role as "user" | "assistant", content: String(r.content ?? "") }));
    },
    async insertMessage(m) {
      const { data, error } = await db.from("ask_messages").insert({
        conversation_id: m.conversationId,
        role: m.role,
        content: m.content,
        tool_trace: m.toolTrace ?? null,
        sources: m.sources ?? null,
      }).select("id").single();
      if (error || !data) throw new Error(`Could not save the message: ${error?.message ?? "no row returned"}`);
      return data.id as string;
    },
    async touchConversation(id, atIso) {
      const { error } = await db.from("ask_conversations").update({ updated_at: atIso }).eq("id", id);
      if (error) throw new Error(`Could not update the conversation: ${error.message}`);
    },
  };
}
