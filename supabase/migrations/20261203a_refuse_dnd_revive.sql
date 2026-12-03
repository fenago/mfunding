-- A do-not-contact merchant's parked deal is not revivable by a setter.
--
-- Setters (role=closer, incl. processors) can now "Bring back" a parked deal
-- (nurture / declined / dead) from the Operations console. The UI disables the
-- button when the customer is do_not_contact, but the UI is not the guarantee:
-- the DND trigger (20260904b) kills open deals when the flag flips ON and never
-- looks again, so a revive written by any non-admin path (console stage rail,
-- devtools, a future screen) would put an opted-out merchant back on the board.
--
-- Rule: parked → active on a deal whose customer is do_not_contact is refused
-- unless the caller is admin/super_admin (their existing path stays open) or a
-- server context with no auth.uid() (service-role jobs, which own their logic).
-- Clearing a false-positive DND flag first (processor_set_dnd off, or an admin)
-- re-opens the revive, which is the intended order.

create or replace function public.deals_refuse_dnd_revive()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
begin
  if new.status is not distinct from old.status then
    return new;
  end if;
  -- Only a revive: from a parked status to a non-parked one.
  if old.status not in ('nurture', 'declined', 'dead') or new.status in ('nurture', 'declined', 'dead') then
    return new;
  end if;
  if v_uid is null then
    return new;
  end if;
  if exists (select 1 from public.profiles p where p.id = v_uid and p.role in ('admin', 'super_admin')) then
    return new;
  end if;
  if exists (select 1 from public.customers c where c.id = new.customer_id and c.do_not_contact is true) then
    raise exception
      'This merchant is marked Do Not Contact, so deal % can''t be brought back from here. '
      'If the flag is wrong, clear Do Not Contact first (or ask an admin).',
      coalesce(new.deal_number, new.id::text)
      using errcode = 'P0001';
  end if;
  return new;
end;
$function$;

drop trigger if exists zz_deals_refuse_dnd_revive on public.deals;
create trigger zz_deals_refuse_dnd_revive
  before update of status on public.deals
  for each row execute function public.deals_refuse_dnd_revive();
