-- Setup pg_cron + Vault per EmergenzeFirenze (da eseguire nel SQL Editor di Supabase)
-- Prima salva il segreto nel Vault (Dashboard > Integrations > Vault oppure SQL):
--   select vault.create_secret('<LA_TUA_SERVICE_ROLE_KEY>', 'emergenze_service_role_key');
--
-- Poi crea i job pg_cron:

select cron.schedule(
  'emergenze-tick',
  '*/5 * * * *',
  $$
  select net.http_post(
    url := 'https://qsmweajcqpqpzknwwurj.supabase.co/functions/v1/emergenze?mode=tick',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'emergenze_service_role_key' limit 1)
    ),
    body := '{}'::jsonb
  );
  $$
);

select cron.schedule(
  'emergenze-bollettino',
  '0 6 * * *',
  $$
  select net.http_post(
    url := 'https://qsmweajcqpqpzknwwurj.supabase.co/functions/v1/emergenze?mode=bollettino',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'emergenze_service_role_key' limit 1)
    ),
    body := '{}'::jsonb
  );
  $$
);

select cron.schedule(
  'emergenze-meteo-settimana',
  '30 6 * * 0',
  $$
  select net.http_post(
    url := 'https://qsmweajcqpqpzknwwurj.supabase.co/functions/v1/emergenze?mode=meteo_settimana',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'emergenze_service_role_key' limit 1)
    ),
    body := '{}'::jsonb
  );
  $$
);
