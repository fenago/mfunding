-- Bulk-suppress switch for the deals.status → GHL stage trigger
--
-- WHY. trg_deals_stage_sync_to_ghl calls deal-stage-sync for EVERY status
-- change, from any writer (20260914a). That is right for real work and wrong for
-- a SQL backfill that corrects OUR records: each corrected row moves a GHL
-- opportunity, and entering Qualifying (MCA 03) or Bank Statements (MCA 06)
-- emails the merchant (canary-verified 9/14). There was no way to say "fix the
-- row, tell nobody".
--
-- HOW TO USE (transaction-local — it dies with the transaction, so it can never
-- be left on by accident):
--
--   begin;
--     select set_config('app.suppress_ghl_stage_sync', 'on', true);  -- no GHL stage move
--     select set_config('app.suppress_merchant_notify', 'on', true); -- no portal notice (20260926d)
--     -- select set_config('app.allow_stage_retreat', 'on', true);   -- only if rewinding down the ladder
--     update public.deals set status = ... where ...;
--   commit;
--
-- Absent or unreadable means SYNC — suppression requires the literal 'on', and a
-- guard that fails into silence is how GHL drifts from us and nobody notices.
-- A suppressed row still leaves a receipt in ghl_event_hook_log
-- (type 'deal_stage_sync', actions.suppressed = true), so a backfill is visible.
--
-- Body below is pg_get_functiondef(deals_stage_sync_to_ghl) as live on
-- 2026-12-06, with only the suppression block added.

create or replace function public.deals_stage_sync_to_ghl()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public', 'vault', 'net'
as $function$
declare
  v_secret text;
  v_anon   text;
  v_suppress boolean := false;
begin
  -- Bulk-suppress switch (see header). Its own block: any failure reading it
  -- resolves to SYNC.
  begin
    v_suppress := coalesce(current_setting('app.suppress_ghl_stage_sync', true), '') = 'on';
  exception when others then
    v_suppress := false;
  end;
  if v_suppress then
    begin
      insert into public.ghl_event_hook_log (type, contact_id, actions, ok)
      values ('deal_stage_sync', new.ghl_contact_id,
              jsonb_build_object('deal_id', new.id, 'deal_number', new.deal_number,
                                 'status', new.status, 'from_status', old.status,
                                 'suppressed', true,
                                 'reason', 'app.suppress_ghl_stage_sync=on — GHL stage NOT moved (bulk backfill)'),
              true);
    exception when others then
      raise warning 'deals_stage_sync_to_ghl: suppression receipt failed for deal %: %', new.id, sqlerrm;
    end;
    return null;
  end if;

  begin
    select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'GHL_WEBHOOK_SECRET' limit 1;
    select decrypted_secret into v_anon   from vault.decrypted_secrets where name = 'SUPABASE_ANON_KEY'  limit 1;
    if v_secret is null then
      raise warning 'deals_stage_sync_to_ghl: GHL_WEBHOOK_SECRET missing from vault — deal % not synced', new.id;
      return null;
    end if;
    perform net.http_post(
      url     := 'https://ehibjeonqpqskhcvizow.supabase.co/functions/v1/deal-stage-sync?secret=' || v_secret,
      headers := jsonb_build_object(
                   'Content-Type', 'application/json',
                   'Authorization', 'Bearer ' || coalesce(v_anon, '')),
      body    := jsonb_build_object('deal_id', new.id)
    );
  exception when others then
    raise warning 'deals_stage_sync_to_ghl: dispatch failed for deal %: %', new.id, sqlerrm;
  end;
  return null;  -- AFTER trigger
end;
$function$;

comment on function public.deals_stage_sync_to_ghl() is
  'AFTER UPDATE OF status trigger → deal-stage-sync edge fn (GHL stage mirror). '
  'Skipped (with a ghl_event_hook_log receipt) when the transaction set '
  'app.suppress_ghl_stage_sync = ''on'' — use for SQL backfills, together with '
  'app.suppress_merchant_notify. See migration 20261206f.';
