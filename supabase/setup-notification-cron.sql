-- Apply 0045 first. In Supabase Vault create secrets:
-- mypro_notification_url: https://<public-agent-host>/api/v1/internal/notification-tick
-- mypro_notification_cron_secret: same random secret as the Render agent env.
-- This named cron schedule can be applied again to update it.
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.schedule('mypro-notification-minute','* * * * *',$job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name='mypro_notification_url'),
    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||
      (select decrypted_secret from vault.decrypted_secrets where name='mypro_notification_cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
$job$);
-- Inspect without exposing credentials:
select jobname,schedule,active from cron.job where jobname='mypro-notification-minute';
select started_at,finished_at,status,queued,reason from public.notification_scheduler_status;
