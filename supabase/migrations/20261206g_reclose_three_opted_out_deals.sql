-- Re-close three opted-out deals the GHL stage mirror resurrected on 2026-09-04
--
-- MF-2026-0271, MF-2026-0288, MF-2026-0303: merchants who asked not to be
-- contacted (dnd:added 8/28, 8/31, 9/3). The 9/4 DND cleanup closed them at
-- 23:47:39 (status dead, lost_reason opted_out). 29 seconds later, at
-- 23:48:08-09, ghl-webhook received GHL's OpportunityStageUpdate echo for the
-- same opportunities ("from":"dead","to":"new" in activity_log) and wrote
-- status = 'new' — leaving lost_reason = 'opted_out' on an open deal.
--
-- The 2026-10-31 07:20 updated_at on these rows is NOT the reset: score-lead-
-- nightly rewrote 420 deal rows in that same minute. activity_log is the record.
--
-- CAN IT RECUR? No, by two guards added after 9/4 (verified in code 2026-12-06):
--   • ghl-webhook refuses to move a dead deal whose customer is do_not_contact
--     (Liberty Electrical fix, 9/11), and refuses any echo that changes a PARKED
--     (nurture/declined/dead) deal's status (PARKED_STATUSES, 9/13).
--   • trigger zz_deals_refuse_dnd_revive (user-session writers).
-- A scan on 2026-12-06 found exactly these three DND/opted-out deals open and
-- no others.
--
-- Both suppress switches are on: these merchants are DND and their GHL
-- opportunities are already lost — no stage move, no portal notice.

begin;
select set_config('app.suppress_ghl_stage_sync', 'on', true);
select set_config('app.suppress_merchant_notify', 'on', true);

with fixed as (
  update public.deals d
     set status = 'dead',
         previous_status = 'new',
         lost_reason = 'opted_out'
   where d.deal_number in ('MF-2026-0271', 'MF-2026-0288', 'MF-2026-0303')
     and d.status = 'new'
     and d.lost_reason = 'opted_out'
     and exists (select 1 from public.customers c where c.id = d.customer_id and c.do_not_contact)
  returning d.id, d.deal_number
)
insert into public.activity_log (entity_type, entity_id, interaction_type, subject, content, old_status, new_status)
select 'deal', f.id, 'note', 'dnd:deal-reclosed',
       'Deal re-closed — merchant opted out (do-not-contact). A GHL stage echo on 2026-09-04 23:48 had '
       || 'moved it back to new 29s after the DND close; that echo is now refused by ghl-webhook. '
       || 'Corrected 2026-12-06 with GHL stage sync and merchant notices suppressed.',
       'new', 'dead'
  from fixed f;
commit;
