// ask — the owner's general chat over the business. "How did the setters do last
// week?", "How many submissions do we have, and what product fits each?", with
// natural follow-ups. Admin + super_admin only. READ-ONLY. Conversations are saved.
//
// POST { conversation_id?: string, message: string }   Authorization: Bearer <user JWT>
//   → text/event-stream:
//       status { label }                         a lookup (or the model) is working
//       delta  { text }                          answer text, as it is generated
//       done   { conversation_id, message_id, sources }
//       error  { message }
//
// Pieces (each one small, each one tested without the network):
//   handler.ts  auth, conversation ownership, persistence, the SSE stream
//   loop.ts     the tool-use loop and every limit on it
//   prompt.ts   the system prompt + relative dates resolved in code
//   model.ts    which model answers (llm_settings.task_overrides.ask, else the
//               most capable configured Claude model)
//   redact.ts   strips SSNs / EINs / credentials from lookup results before the
//               model sees them
//   tools/*     the lookups (owned by the data layer; exports TOOLS)
//
// House doctrine carried here: code computes ground truth and the model explains
// it — the model only ever sees what a lookup returned, an unreadable source can
// never become a zero, and nothing in this function writes anything except the
// conversation itself.
//
// Auth: verify_jwt = true (config.toml) PLUS the in-code role check in handler.ts.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { serviceClient } from "../_shared/ghl.ts";
import { getKey, streamAnthropicTurnWithKey } from "../_shared/llm.ts";
import { handleAsk } from "./handler.ts";
import { resolveAskModel } from "./model.ts";
import { supabaseAskStore } from "./store.ts";
import { TOOLS } from "./tools/index.ts";

Deno.serve((req) => {
  // _shared/ghl.ts builds the client from the esm.sh build of supabase-js; the
  // contract types name the jsr build. Same library, same runtime object.
  const db = serviceClient() as unknown as SupabaseClient;
  return handleAsk(req, {
    db,
    store: supabaseAskStore(db),
    tools: TOOLS,
    resolveModelTurn: async () => {
      const { model } = await resolveAskModel(db);
      // The key comes ONLY from public.llm_provider_keys, loaded once per question.
      const key = await getKey(serviceClient(), "anthropic");
      return {
        model,
        turn: (r) => streamAnthropicTurnWithKey(key, { ...r, model, maxTokens: 8000, effort: "medium" }),
      };
    },
  });
});
