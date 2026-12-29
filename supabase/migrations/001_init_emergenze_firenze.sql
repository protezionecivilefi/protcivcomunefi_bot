-- EmergenzeFirenze — schema iniziale per Supabase (ProtCivComuneFi_BOT)
-- Nota: RLS abilitato su tutte le tabelle public. L'accesso avviene tramite Edge Functions (service_role).

create extension if not exists pg_cron with schema extensions;
create extension if not exists pg_net with schema extensions;

create table if not exists public.em_config (
  chiave text primary key,
  valore text not null,
  aggiornato_il timestamptz not null default now()
);
alter table public.em_config enable row level security;

create table if not exists public.em_fonti (
  chiave text primary key,
  nome text not null,
  url text not null,
  tipo text not null check (tipo in ('osservato', 'previsione', 'allerta')),
  attiva boolean not null default true,
  aggiornato_il timestamptz not null default now()
);
alter table public.em_fonti enable row level security;

create table if not exists public.em_letture (
  id bigint generated always as identity primary key,
  codice text not null,
  fiume text,
  nome text,
  livello_m double precision,
  soglia1_m double precision,
  soglia2_m double precision,
  rateo double precision,
  ts_sir text,
  inserito_il timestamptz not null default now()
);
create index if not exists idx_em_letture_inserito on public.em_letture (inserito_il desc);
create index if not exists idx_em_letture_codice_inserito on public.em_letture (codice, inserito_il desc);
alter table public.em_letture enable row level security;

create table if not exists public.em_stato (
  codice text primary key,
  fiume text,
  nome text,
  ultimo_livello double precision,
  ultimo_stato text not null default 'calma',
  rapido_attivo boolean not null default false,
  aggiornato_il timestamptz not null default now()
);
alter table public.em_stato enable row level security;

create table if not exists public.em_pluvio (
  id bigint generated always as identity primary key,
  codice text not null,
  nome text,
  quota_m double precision,
  cumulate jsonb,
  max_mm double precision,
  ts_sir text,
  inserito_il timestamptz not null default now()
);
create index if not exists idx_em_pluvio_inserito on public.em_pluvio (inserito_il desc);
create index if not exists idx_em_pluvio_codice_inserito on public.em_pluvio (codice, inserito_il desc);
alter table public.em_pluvio enable row level security;

create table if not exists public.em_pc_stato (
  chiave text primary key,
  hash text not null,
  testo text,
  colore text,
  aggiornato_il timestamptz not null default now()
);
alter table public.em_pc_stato enable row level security;

create table if not exists public.em_pc_bollettini (
  hash text primary key,
  colore text,
  estratto text,
  testo text,
  inserito_il timestamptz not null default now()
);
create index if not exists idx_em_pc_bollettini_inserito on public.em_pc_bollettini (inserito_il desc);
alter table public.em_pc_bollettini enable row level security;

create table if not exists public.em_sismi (
  event_id bigint primary key,
  ts timestamptz not null,
  mag double precision,
  mag_type text,
  profondita_km double precision,
  luogo text,
  lat double precision,
  lon double precision,
  distanza_km double precision,
  inserito_il timestamptz not null default now()
);
create index if not exists idx_em_sismi_ts on public.em_sismi (ts desc);
alter table public.em_sismi enable row level security;

create table if not exists public.em_allerta_dpc (
  hash text primary key,
  data_bollettino text,
  colore_oggi text,
  livello_oggi integer,
  colore_domani text,
  livello_domani integer,
  dettagli jsonb,
  inserito_il timestamptz not null default now()
);
create index if not exists idx_em_allerta_dpc_inserito on public.em_allerta_dpc (inserito_il desc);
alter table public.em_allerta_dpc enable row level security;

create table if not exists public.em_meteo (
  ora_riferimento text primary key,
  pioggia_12h_mm double precision,
  prob_max_12h double precision,
  payload jsonb,
  inserito_il timestamptz not null default now()
);
create index if not exists idx_em_meteo_inserito on public.em_meteo (inserito_il desc);
alter table public.em_meteo enable row level security;

create table if not exists public.em_flood (
  giorno text primary key,
  discharge_oggi double precision,
  discharge_max_7g double precision,
  discharge_median double precision,
  payload jsonb,
  inserito_il timestamptz not null default now()
);
create index if not exists idx_em_flood_inserito on public.em_flood (inserito_il desc);
alter table public.em_flood enable row level security;

create table if not exists public.em_lamma (
  id bigint generated always as identity primary key,
  aggiornamento text,
  giorni jsonb,
  inserito_il timestamptz not null default now()
);
create index if not exists idx_em_lamma_inserito on public.em_lamma (inserito_il desc);
alter table public.em_lamma enable row level security;

create table if not exists public.em_push (
  chiave text primary key,
  hash text not null,
  aggiornato_il timestamptz not null default now()
);
alter table public.em_push enable row level security;

create table if not exists public.alert_deliveries (
  alert_id text not null,
  channel text not null,
  ok boolean not null,
  error text,
  recipients_count integer,
  severity text,
  ts timestamptz not null default now(),
  primary key (alert_id, channel)
);
alter table public.alert_deliveries enable row level security;

create table if not exists public.push_subscriptions (
  id bigint generated always as identity primary key,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  opt_in boolean not null default true,
  last_ok timestamptz,
  creato_il timestamptz not null default now()
);
alter table public.push_subscriptions enable row level security;

-- Seed registry fonti dati per Firenze
insert into public.em_fonti (chiave, nome, url, tipo, attiva) values
  ('sir_idro',     'SIR Toscana (Idrometria)',            'https://www.sir.toscana.it/monitoraggio/stazioni.php?type=idro', 'osservato', true),
  ('sir_pluvio',   'SIR Toscana (Pluviometri a monte)',   'https://www.sir.toscana.it/monitoraggio/stazioni.php?type=pluvio', 'osservato', true),
  ('pc_firenze',   'Protezione Civile Comune di Firenze', 'https://protezionecivile.comune.fi.it/', 'osservato', true),
  ('ingv',         'INGV (Terremoti)',                    'https://webservices.ingv.it/fdsnws/event/1/query', 'osservato', true),
  ('dpc_allerta',  'DPC / allertameteo.app (Firenze)',    'https://allertameteo.app/api/alert/Firenze', 'allerta', true),
  ('meteo',        'Open-Meteo Forecast (Firenze)',       'https://api.open-meteo.com/v1/forecast?latitude=43.7696&longitude=11.2558&hourly=precipitation_probability,precipitation,rain,showers,snowfall,snow_depth,cloud_cover_high,cloud_cover_mid,wind_speed_180m,wind_speed_120m,wind_speed_80m&timezone=Europe%2FRome', 'previsione', true),
  ('flood',        'Open-Meteo Flood / GloFAS (Firenze)', 'https://flood-api.open-meteo.com/v1/flood?latitude=43.7696&longitude=11.2558&daily=river_discharge,river_discharge_mean,river_discharge_median,river_discharge_max,river_discharge_min,river_discharge_p25,river_discharge_p75&ensemble=true', 'previsione', true),
  ('lamma',        'LaMMA Toscana (Firenze)',             'https://www.lamma.toscana.it/previ/ita/xml/comuni_web/dati/firenze.xml', 'previsione', true)
on conflict (chiave) do nothing;

-- Seed soglie/configurazione base (inserire telegram_bot_token e telegram_chat_id da Supabase Dashboard)
insert into public.em_config (chiave, valore) values
  ('telegram_bot_token',  ''),
  ('telegram_chat_id',    ''),
  ('meteo_push_mm_ora',   '15'),
  ('meteo_push_mm_12h',   '40'),
  ('meteo_push_prob_min', '70'),
  ('flood_push_discharge','200'),
  ('flood_push_ratio',    '4'),
  ('pluvio_push_mm',      '40'),
  ('vapid_subject',       'mailto:protezionecivile@comune.fi.it')
on conflict (chiave) do nothing;
