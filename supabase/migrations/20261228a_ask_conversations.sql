-- "Ask" — saved conversations for the owner's general chat (owner decision 2026-12-28).
--
-- Scope confirmed by the owner: admin + super_admin only, READ-ONLY over the
-- business data, conversations saved per user.
--
-- WHO WRITES WHAT
--   • The `ask` edge function writes both tables with the SERVICE ROLE (it creates
--     the conversation, appends the user turn and the assistant turn, and stores
--     the tool trace + sources). There is therefore NO client INSERT policy on
--     either table, and no client UPDATE/DELETE on messages at all.
--   • The signed-in user may, on THEIR OWN conversations only and only while their
--     profile role is admin or super_admin:
--         SELECT   the conversation and its messages
--         UPDATE   the conversation's title (column-level grant: title only)
--         DELETE   the conversation (messages go with it, ON DELETE CASCADE)
--
-- The role test is public.is_admin_or_super(auth.uid()) — the same SECURITY
-- DEFINER helper the rest of the admin RLS uses. A user demoted to closer/user
-- loses access to their old conversations immediately; nothing is deleted.
--
-- Additive only: two new tables, no change to any existing object.

create table if not exists public.ask_conversations (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  title       text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.ask_messages (
  id               uuid primary key default gen_random_uuid(),
  conversation_id  uuid not null references public.ask_conversations (id) on delete cascade,
  role             text not null check (role in ('user', 'assistant')),
  content          text not null,
  -- What the assistant looked up to produce this turn (tool name, input, basis,
  -- ok/unreadable). Written by the edge function; shape owned by ask/index.ts.
  tool_trace       jsonb,
  -- Deep links into the app the answer rests on: [{ label, href }].
  sources          jsonb,
  created_at       timestamptz not null default now()
);

comment on table public.ask_conversations is
  'Saved "Ask" chat conversations, one row per conversation, owned by one admin/super_admin. Written by the ask edge function (service role); the owner may read, retitle and delete their own.';
comment on table public.ask_messages is
  'Turns of an Ask conversation. Insert-only from the ask edge function (service role). Clients can only read the messages of their own conversations.';

-- The conversation list: "my conversations, most recently active first".
create index if not exists ask_conversations_user_updated_idx
  on public.ask_conversations (user_id, updated_at desc);
-- A conversation's transcript, in order.
create index if not exists ask_messages_conversation_created_idx
  on public.ask_messages (conversation_id, created_at);

-- A new message makes its conversation the most recently active one, so the list
-- ordering never depends on the writer remembering to touch updated_at.
create or replace function public.ask_touch_conversation()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  update public.ask_conversations
     set updated_at = now()
   where id = new.conversation_id;
  return new;
end;
$$;

drop trigger if exists ask_messages_touch_conversation on public.ask_messages;
create trigger ask_messages_touch_conversation
  after insert on public.ask_messages
  for each row execute function public.ask_touch_conversation();

-- ── Privileges ───────────────────────────────────────────────────────────────
-- Start from nothing for the client roles, then grant exactly what the policies
-- below are meant to allow. RLS alone would already block the writes; the grants
-- make "no client INSERT" true at the privilege layer as well.
revoke all on public.ask_conversations from anon, authenticated;
revoke all on public.ask_messages      from anon, authenticated;
revoke all on function public.ask_touch_conversation() from public, anon, authenticated;

-- The writer. This project's default privileges already hand service_role full
-- rights on a new table (pg_default_acl, checked 2026-12-28), but only when the
-- migration runs as a role those defaults are defined for. Granted by name so
-- the `ask` function can write no matter which role applies this file.
grant select, insert, update, delete on public.ask_conversations to service_role;
grant select, insert, update, delete on public.ask_messages      to service_role;

grant select, delete   on public.ask_conversations to authenticated;
grant update (title)   on public.ask_conversations to authenticated;
grant select           on public.ask_messages      to authenticated;

-- ── Row level security ───────────────────────────────────────────────────────
alter table public.ask_conversations enable row level security;
alter table public.ask_messages      enable row level security;

drop policy if exists ask_conversations_select_own on public.ask_conversations;
create policy ask_conversations_select_own on public.ask_conversations
  for select to authenticated
  using (user_id = (select auth.uid()) and public.is_admin_or_super((select auth.uid())));

drop policy if exists ask_conversations_update_own on public.ask_conversations;
create policy ask_conversations_update_own on public.ask_conversations
  for update to authenticated
  using      (user_id = (select auth.uid()) and public.is_admin_or_super((select auth.uid())))
  with check (user_id = (select auth.uid()) and public.is_admin_or_super((select auth.uid())));

drop policy if exists ask_conversations_delete_own on public.ask_conversations;
create policy ask_conversations_delete_own on public.ask_conversations
  for delete to authenticated
  using (user_id = (select auth.uid()) and public.is_admin_or_super((select auth.uid())));

drop policy if exists ask_messages_select_own on public.ask_messages;
create policy ask_messages_select_own on public.ask_messages
  for select to authenticated
  using (
    public.is_admin_or_super((select auth.uid()))
    and exists (
      select 1
        from public.ask_conversations c
       where c.id = ask_messages.conversation_id
         and c.user_id = (select auth.uid())
    )
  );

-- No INSERT policy on either table, and no UPDATE/DELETE policy on ask_messages:
-- with RLS on, the absence of a policy is a denial. The service role bypasses RLS.
