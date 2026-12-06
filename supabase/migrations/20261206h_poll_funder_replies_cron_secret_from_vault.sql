-- poll-funder-replies cron (jobid 1): stop storing the webhook secret in plain text
--
-- cron.job.command for job 1 carried the GHL webhook secret as a literal in the
-- URL, readable by anyone who can select from cron.job (and in every backup /
-- audit that dumps it). Every other secret-gated job reads it from the vault at
-- run time. Verified before the change: the literal was byte-identical to
-- vault 'GHL_WEBHOOK_SECRET', so behaviour is unchanged.
--
-- Same schedule (*/10 * * * *), same URL and body. Added to match the other
-- jobs: Content-Type, the anon bearer (harmless — the fn is verify_jwt=false and
-- gates on ?secret=), and an explicit pg_net timeout so a slow run records its
-- real status instead of "Timeout of 5000 ms reached".
--
-- The secret itself is NOT rotated here — it is shared by many GHL workflow
-- webhooks, triggers and edge functions (see the 2026-12-06 audit report).

select cron.alter_job(
  job_id  := 1,
  command := $cmd$
  select net.http_post(
    url := 'https://ehibjeonqpqskhcvizow.supabase.co/functions/v1/poll-funder-replies?secret='
           || (select decrypted_secret from vault.decrypted_secrets where name = 'GHL_WEBHOOK_SECRET'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'SUPABASE_ANON_KEY')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  );
  $cmd$
);
