# EmergenzeFirenze — allerta idro-meteo e rischi per Firenze

Sistema civico di monitoraggio e allerta in tempo reale per **Firenze**: legge i livelli dei fiumi dal **SIR Toscana** (Arno, Sieve, Mugnone, Ema, Greve), i pluviometri a monte, la **Protezione Civile del Comune di Firenze**, i terremoti **INGV**, le allerte **DPC** e le previsioni **Open-Meteo / GloFAS / LaMMA**, e distribuisce avvisi azionabili su **Telegram (`@protcivcomunefi_bot`)** e **Web Push**.

## Architettura

- **Backend (Supabase `ProtCivComuneFi_BOT` — `qsmweajcqpqpzknwwurj`):**
  - `supabase/migrations/001_init_emergenze_firenze.sql` — schema tabelle con RLS, registry fonti `em_fonti`, config `em_config`
  - `supabase/functions/emergenze/` — motore principale (schedulato con `pg_cron` ogni 5 min `mode=tick`, ogni mattina `mode=bollettino`, ogni domenica `mode=meteo_settimana`)
  - `supabase/functions/opendata/` — API pubblica read-only JSON/CSV
  - `supabase/functions/subscribe/` — endpoint iscrizione Web Push (VAPID)
- **Frontend PWA (Vercel — `protcivcomunefi-bot`):**
  - `site/` servito come sito statico tramite `vercel.json` (`outputDirectory: "site"`)

## Stazioni monitorate (SIR Toscana)

- **Arno:** Incisa Valle (`TOS01004591`), Nave di Rosano (`TOS01004659`), Firenze Uffizi (`TOS01004679`), Ponte a Signa (`TOS01004811`), Montelupo (`TOS01004901`)
- **Sieve:** Bilancino (`TOS01004611`), S. Piero a Sieve (`TOS01004621`), Dicomano (`TOS01004625`), Fornacina (`TOS01004641`)
- **Mugnone:** Ponte alle Mosse (`TOS01004702`)
- **Ema:** Strada in Chianti (`TOS01004725`), Grassina (`TOS19000704`), Ponte a Niccheri (`TOS03004729`)
- **Greve:** Greve in Chianti (`TOS01004705`), Tavarnuzze (`TOS01004723`), Ponte di Scandicci (`TOS01004731`)

> Nota: al momento SIR Toscana non espone una stazione idrometrica dedicata sul torrente Terzolle nel feed pubblico `stazioni.php?type=idro`.

## Setup Telegram

Per attivare l'invio su **`@protcivcomunefi_bot`**, aggiorna le due chiavi nella tabella `em_config` su Supabase (SQL Editor o Table Editor):

```sql
update public.em_config set valore = '<BOT_TOKEN_DA_BOTFATHER>' where chiave = 'telegram_bot_token';
update public.em_config set valore = '<CHAT_ID_CANALE_O_GRUPPO>' where chiave = 'telegram_chat_id';
```

## Open data

Endpoint pubblico (JSON/CSV):
`https://qsmweajcqpqpzknwwurj.supabase.co/functions/v1/opendata`

## Emergenze ufficiali

In emergenza fa sempre fede la **Protezione Civile del Comune di Firenze** — Sala Operativa H24: **055 7890** — [protezionecivile.comune.fi.it](https://protezionecivile.comune.fi.it/).
