// Edge Function "emergenze" — EmergenzeFirenze (port TypeScript della pipeline Python).
// Invocata da pg_cron su Supabase:
//   - "tick" (default): poll idrometrico SIR (Arno, Sieve, Mugnone, Ema, Greve) + pluviometri
//                       + Protezione Civile Firenze + INGV + DPC + Open-Meteo + GloFAS.
//   - "bollettino":     riepilogo giornaliero di tutti i fiumi (notifica silenziosa).
//   - "meteo_settimana": previsione 5 giorni LaMMA Firenze (domenica).
//   - "sismi_seed":     popolamento iniziale storico INGV senza notifiche.
//   - "selftest":       smoke test (nessun invio/scrittura).
//   - "preview":        anteprima formattazione su tutti i canali.
//   - "vapid_gen":      genera e salva chiavi VAPID in em_config (idempotente).
//
// Segreti: telegram_bot_token / telegram_chat_id letti dalla tabella em_config
// (RLS, accessibile solo col service_role). Se vuoti, il canale Telegram resta spento
// ma raccolta dati, opendata e gli altri canali continuano a funzionare regolarmente.

import { createClient } from "jsr:@supabase/supabase-js@2";
import { type Alert, makeAlert, PC_FIRENZE_URL, type Severity } from "./core.ts";
import type { Channel } from "./channel.ts";
import { dispatch } from "./dispatch.ts";
import { TelegramChannel } from "./channels/telegram.ts";
import { WebPushChannel } from "./channels/webpush.ts";
import { MastodonChannel } from "./channels/mastodon.ts";
import { BlueskyChannel } from "./channels/bluesky.ts";

// ===========================================================================
// CONFIG
// ===========================================================================
const RATEO_RAPIDO_M = 0.15;
const NOTIFICA_RIENTRO = true;

const DISCLAIMER =
  "ℹ️ Dati SIR Toscana acquisiti in tempo reale e <b>non validati</b>. " +
  "Uso indicativo: in emergenza segui sempre le indicazioni della Protezione Civile (H24: 055 7890) — " +
  `<a href="${PC_FIRENZE_URL}">pagina Protezione Civile Firenze</a>.`;

const FONTE_SIR =
  "🔗 Fonte: SIR Toscana\n" +
  "https://www.sir.toscana.it/monitoraggio/stazioni.php?type=idro";

const FONTE_PC =
  "🔗 Fonte: Protezione Civile Comune di Firenze\n" +
  PC_FIRENZE_URL;

// ===========================================================================
// ANAGRAFICA STAZIONI + PUNTI CRITICI (bacini fiorentini, codici SIR verificati)
// Nota: al momento SIR Toscana non espone una stazione idrometrica dedicata sul
// torrente Terzolle; monitoriamo Arno, Sieve, Mugnone, Ema e Greve.
// ===========================================================================
interface Stazione {
  codice: string; fiume: string; nome: string;
  posizione: string; bacino: string; ordine: number;
}
const STAZIONI_FIRENZE: Stazione[] = [
  // --- Arno: monte -> città -> valle ---
  { codice: "TOS01004591", fiume: "Arno", nome: "Incisa Valle", posizione: "monte", bacino: "Arno", ordine: 1 },
  { codice: "TOS01004659", fiume: "Arno", nome: "Nave di Rosano", posizione: "monte", bacino: "Arno", ordine: 2 },
  { codice: "TOS01004679", fiume: "Arno", nome: "Firenze Uffizi", posizione: "citta", bacino: "Arno", ordine: 3 },
  { codice: "TOS01004811", fiume: "Arno", nome: "Ponte a Signa", posizione: "valle", bacino: "Arno", ordine: 4 },
  { codice: "TOS01004901", fiume: "Arno", nome: "Montelupo", posizione: "valle", bacino: "Arno", ordine: 5 },
  // --- Sieve: monte -> confluenza Arno ---
  { codice: "TOS01004611", fiume: "Sieve", nome: "Bilancino", posizione: "monte", bacino: "Sieve", ordine: 1 },
  { codice: "TOS01004621", fiume: "Sieve", nome: "S. Piero a Sieve", posizione: "monte", bacino: "Sieve", ordine: 2 },
  { codice: "TOS01004625", fiume: "Sieve", nome: "Dicomano", posizione: "valle", bacino: "Sieve", ordine: 3 },
  { codice: "TOS01004641", fiume: "Sieve", nome: "Fornacina", posizione: "valle", bacino: "Sieve", ordine: 4 },
  // --- Mugnone (città) ---
  { codice: "TOS01004702", fiume: "Mugnone", nome: "Ponte alle Mosse", posizione: "citta", bacino: "Mugnone", ordine: 1 },
  // --- Ema: monte -> porta sud Firenze ---
  { codice: "TOS01004725", fiume: "Ema", nome: "Strada in Chianti", posizione: "monte", bacino: "Ema", ordine: 1 },
  { codice: "TOS19000704", fiume: "Ema", nome: "Grassina", posizione: "valle", bacino: "Ema", ordine: 2 },
  { codice: "TOS03004729", fiume: "Ema", nome: "Ponte a Niccheri", posizione: "citta", bacino: "Ema", ordine: 3 },
  // --- Greve: monte -> valle ---
  { codice: "TOS01004705", fiume: "Greve", nome: "Greve in Chianti", posizione: "monte", bacino: "Greve", ordine: 1 },
  { codice: "TOS01004723", fiume: "Greve", nome: "Tavarnuzze", posizione: "citta", bacino: "Greve", ordine: 2 },
  { codice: "TOS01004731", fiume: "Greve", nome: "Ponte di Scandicci", posizione: "valle", bacino: "Greve", ordine: 3 },
];
const CODICI_FIRENZE = new Set(STAZIONI_FIRENZE.map((s) => s.codice));
function meta(codice: string): Stazione | undefined {
  return STAZIONI_FIRENZE.find((s) => s.codice === codice);
}

const PUNTI_CRITICI: Record<string, any> = {
  "TOS01004591": {
    etichetta: "Arno a Incisa Valle (monte)",
    soglia1_significato: "guardia", soglia2_significato: "allarme",
    azioni_soglia1: "Arno in crescita nel Valdarno superiore. Monitora il transito dell'onda verso Firenze.",
    azioni_soglia2: "Onda di piena importante a monte di Firenze. Allontanati da argini e aree golenali.",
    punti: [],
  },
  "TOS01004659": {
    etichetta: "Arno a Nave di Rosano (ingresso FI)",
    soglia1_significato: "guardia", soglia2_significato: "allarme",
    azioni_soglia1: "Arno in salita poco a monte della città (dopo la confluenza con la Sieve). Attenzione a Rovezzano e Lungarni.",
    azioni_soglia2: "Piena in ingresso nell'area urbana fiorentina. Evita sottopassi, piani interrati e zone golenali.",
    punti: [],
  },
  "TOS01004679": {
    etichetta: "Arno a Firenze Uffizi (città)",
    soglia1_significato: "guardia", soglia2_significato: "allarme",
    azioni_soglia1: "Non sostare su banchine, piste ciclabili golenali o in locali interrati/seminterrati lungo l'Arno.",
    azioni_soglia2: "NON entrare nei sottopassi. Allontanati da Lungarni e piani interrati. Segui le indicazioni della Sala Operativa (055 7890).",
    punti: [
      { nome: "Lungarni, banchine e piste golenali", tipo: "argine", azione: "Vietata la sosta e il transito nelle aree golenali e lungo le spalle dell'Arno." },
      { nome: "Sottopassi cittadini", tipo: "sottopasso", azione: "Mai attraversare sottopassi allagati o chiusi da semaforo/transenne." },
    ],
  },
  "TOS01004811": {
    etichetta: "Arno a Ponte a Signa (valle)",
    soglia1_significato: "guardia", soglia2_significato: "allarme",
    azioni_soglia1: "Deflusso in aumento a valle di Firenze (Signa / Lastra a Signa).",
    azioni_soglia2: "Criticità a valle di Firenze: allontanati dalle aree perifluviali e golenali.",
    punti: [],
  },
  "TOS01004901": {
    etichetta: "Arno a Montelupo (valle)",
    soglia1_significato: "guardia", soglia2_significato: "allarme",
    azioni_soglia1: "Livelli in crescita verso Montelupo Fiorentino / Empoli.",
    azioni_soglia2: "Arno sopra allarme a valle: massima prudenza vicino agli argini.",
    punti: [],
  },
  "TOS01004611": {
    etichetta: "Sieve a Bilancino (monte)",
    soglia1_significato: "guardia", soglia2_significato: "allarme",
    azioni_soglia1: "Sieve in crescita sotto Bilancino. Tieni d'occhio gli afflussi dal Mugello.",
    azioni_soglia2: "Portata importante nella Sieve a monte: possibile contributo significativo alla piena dell'Arno.",
    punti: [],
  },
  "TOS01004621": {
    etichetta: "Sieve a S. Piero a Sieve (monte)",
    soglia1_significato: "guardia", soglia2_significato: "allarme",
    azioni_soglia1: "Sieve in crescita nel Mugello. Monitora Dicomano e Fornacina.",
    azioni_soglia2: "Onda di piena nella Sieve: allontanati da argini e aree golenali.",
    punti: [],
  },
  "TOS01004625": {
    etichetta: "Sieve a Dicomano (valle)",
    soglia1_significato: "guardia", soglia2_significato: "allarme",
    azioni_soglia1: "Sieve in crescita in media valle. Preavviso verso Pontassieve e Arno.",
    azioni_soglia2: "Sieve sopra allarme: rischio allagamenti locali e aumento dell'Arno a valle.",
    punti: [],
  },
  "TOS01004641": {
    etichetta: "Sieve a Fornacina (pre-Arno)",
    soglia1_significato: "guardia", soglia2_significato: "allarme",
    azioni_soglia1: "Sieve in crescita prima della confluenza in Arno a Pontassieve.",
    azioni_soglia2: "Forte apporto della Sieve in ingresso nell'Arno: monitora Nave di Rosano e Firenze Uffizi.",
    punti: [],
  },
  "TOS01004702": {
    etichetta: "Mugnone a Ponte alle Mosse (città)",
    soglia1_significato: "guardia", soglia2_significato: "allarme",
    azioni_soglia1: "Torrente cittadino in crescita: attenzione ai sottopassi e ai locali interrati in zona Cascine, Statuto, Cure e Romito.",
    azioni_soglia2: "Mugnone sopra allarme: NON accedere a sottopassi, garage o piani seminterrati vicino al torrente.",
    punti: [
      { nome: "Sottopassi e interrati area Mugnone", tipo: "sottopasso", azione: "Risposta rapida in caso di temporali forti: evitare sottopassi e seminterrati." },
    ],
  },
  "TOS01004725": {
    etichetta: "Ema a Strada in Chianti (monte)",
    soglia1_significato: "guardia", soglia2_significato: "allarme",
    azioni_soglia1: "Torrente Ema in crescita a monte. Tieni d'occhio Grassina e Ponte a Niccheri.",
    azioni_soglia2: "Piena nell'alta valle dell'Ema: possibili criticità verso Grassina e zona sud di Firenze.",
    punti: [],
  },
  "TOS19000704": {
    etichetta: "Ema a Grassina (media valle)",
    soglia1_significato: "guardia", soglia2_significato: "allarme",
    azioni_soglia1: "Ema in crescita a Grassina: attenzione ai tratti urbani e ai locali bassi.",
    azioni_soglia2: "Ema sopra allarme a Grassina: allontanati da argini e piani interrati.",
    punti: [],
  },
  "TOS03004729": {
    etichetta: "Ema a Ponte a Niccheri (porta sud FI)",
    soglia1_significato: "guardia", soglia2_significato: "allarme",
    azioni_soglia1: "Ema in crescita verso Galluzzo / Firenze sud. Prudenza nei sottopassi e lungo gli argini.",
    azioni_soglia2: "Ema sopra allarme in area urbana sud: evita zone golenali, sottopassi e piani interrati.",
    punti: [],
  },
  "TOS01004705": {
    etichetta: "Greve a Greve in Chianti (monte)",
    soglia1_significato: "guardia", soglia2_significato: "allarme",
    azioni_soglia1: "Torrente Greve in crescita a monte. Monitora Tavarnuzze e Scandicci.",
    azioni_soglia2: "Piena nell'alta valle della Greve: possibile arrivo verso l'area fiorentina.",
    punti: [],
  },
  "TOS01004723": {
    etichetta: "Greve a Tavarnuzze (ingresso FI)",
    soglia1_significato: "guardia", soglia2_significato: "allarme",
    azioni_soglia1: "Greve in crescita verso Galluzzo / Isolotto / Scandicci.",
    azioni_soglia2: "Greve sopra allarme: allontanati da argini, guadi e piani seminterrati.",
    punti: [],
  },
  "TOS01004731": {
    etichetta: "Greve a Ponte di Scandicci (valle)",
    soglia1_significato: "guardia", soglia2_significato: "allarme",
    azioni_soglia1: "Greve in crescita nel tratto di valle verso l'Arno.",
    azioni_soglia2: "Criticità lungo la Greve a Scandicci / Isolotto: evita argini e aree allagabili.",
    punti: [],
  },
};
function puntiCritici(codice: string): any {
  return PUNTI_CRITICI[codice] ?? {};
}

// ===========================================================================
// HTTP helper
// ===========================================================================
async function fetchText(url: string, timeoutMs = 15000): Promise<string> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        "User-Agent": "EmergenzeFirenze-monitor/1.0 (+progetto allerta Firenze)",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
    });
    if (!r.ok) throw new Error(`HTTP ${r.status} su ${url}`);
    return await r.text();
  } finally {
    clearTimeout(t);
  }
}

// ===========================================================================
// SIR SCRAPER (port di sir_scraper.py)
// ===========================================================================
const IDX = { codice: 0, fiume: 1, localita: 2, soglia1: 6, soglia2: 7, livello: 8, rateo_0: 10, rateo_1: 11, rateo_2: 12, timestamp: 13 };

interface Lettura {
  codice: string; fiume: string; nome: string; localita: string;
  posizione: string | null;
  livello_m: number | null; soglia1_m: number | null; soglia2_m: number | null;
  ratei: (number | null)[]; timestamp: string;
  sopra_soglia1: boolean | null; sopra_soglia2: boolean | null;
}

function toFloat(val: string | undefined): number | null {
  if (val === undefined || val === null) return null;
  const v = val.trim().replace(",", ".");
  if (["", "-", "n.d.", "nd", "N.D."].includes(v)) return null;
  const n = Number(v);
  return Number.isNaN(n) ? null : n;
}

async function sirFetchRaw(url: string): Promise<string> {
  const r1 = await fetchText(url);
  const m = r1.match(/stazioni\.php\?type=[a-z]+&(?:amp;)?extra=([A-Za-z0-9]+)/);
  if (!m) {
    if (r1.includes("Array(")) return r1;
    throw new Error("Hash 'extra' non trovato e nessun array inline: struttura SIR cambiata?");
  }
  return await fetchText(`${url}&extra=${m[1]}`);
}
const SIR_IDRO_URL = "https://www.sir.toscana.it/monitoraggio/stazioni.php?type=idro";

function splitRecords(text: string): string[][] {
  const records: string[][] = [];
  for (const stmt of text.split(";")) {
    const pos = stmt.indexOf("Array(");
    if (pos === -1) continue;
    const block = stmt.slice(pos + "Array(".length);
    const flat: string[] = [];
    const re = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/g;
    let mm: RegExpExecArray | null;
    while ((mm = re.exec(block)) !== null) flat.push(mm[1] !== undefined ? mm[1] : mm[2]);
    if (flat.length && /^TOS\d+/.test(flat[0])) records.push(flat);
  }
  return records;
}

function parsePayload(text: string, soloFirenze = true): Lettura[] {
  const out: Lettura[] = [];
  for (const rec of splitRecords(text)) {
    if (rec.length <= IDX.timestamp) continue;
    const codice = rec[IDX.codice];
    if (soloFirenze && !CODICI_FIRENZE.has(codice)) continue;
    const livello = toFloat(rec[IDX.livello]);
    const raw = [toFloat(rec[IDX.soglia1]), toFloat(rec[IDX.soglia2])].filter((v): v is number => v !== null).sort((a, b) => a - b);
    const s1 = raw.length >= 1 ? raw[0] : null;
    const s2 = raw.length >= 2 ? raw[1] : null;
    const m = meta(codice);
    out.push({
      codice, fiume: rec[IDX.fiume],
      nome: m?.nome ?? rec[IDX.localita], localita: rec[IDX.localita],
      posizione: m?.posizione ?? null,
      livello_m: livello, soglia1_m: s1, soglia2_m: s2,
      ratei: [toFloat(rec[IDX.rateo_0]), toFloat(rec[IDX.rateo_1]), toFloat(rec[IDX.rateo_2])],
      timestamp: rec[IDX.timestamp],
      sopra_soglia1: livello !== null && s1 !== null ? livello >= s1 : null,
      sopra_soglia2: livello !== null && s2 !== null ? livello >= s2 : null,
    });
  }
  return out;
}

// ===========================================================================
// ALERT ENGINE
// ===========================================================================
const RANK: Record<string, number> = { calma: 0, soglia1: 1, soglia2: 2 };
const EMOJI: Record<string, string> = { calma: "🟢", soglia1: "🟠", soglia2: "🔴" };

function statoDaLivello(l: Lettura): string {
  if (l.sopra_soglia2) return "soglia2";
  if (l.sopra_soglia1) return "soglia1";
  return "calma";
}
function trend(rateo: number | null): string {
  if (rateo === null) return "trend n.d.";
  if (rateo > 0.02) return `in salita (${rateo >= 0 ? "+" : ""}${rateo.toFixed(2)} m/intervallo)`;
  if (rateo < -0.02) return `in calo (${rateo.toFixed(2)} m/intervallo)`;
  return "stabile";
}
function fmtM(v: number | null): string {
  return v !== null ? `${v.toFixed(2)} m` : "n.d.";
}
function azioniPlain(codice: string, stato: string): string {
  const pc = puntiCritici(codice);
  const righe: string[] = [];
  if (stato === "soglia2" && pc.azioni_soglia2) righe.push(pc.azioni_soglia2);
  else if (stato === "soglia1" && pc.azioni_soglia1) righe.push(pc.azioni_soglia1);
  for (const p of pc.punti ?? []) righe.push(`• ${p.nome}: ${p.azione}`);
  return righe.join("\n");
}
function alertAllerta(cfg: Ctx, l: Lettura, stato: string): Alert {
  const pc = puntiCritici(l.codice);
  const et = pc.etichetta ?? `${l.fiume} - ${l.nome}`;
  const sig = String(pc[`${stato}_significato`] ?? stato);
  const soglia = stato === "soglia2" ? l.soglia2_m : l.soglia1_m;
  const sogliaS = soglia !== null ? `${soglia.toFixed(2)} m` : "?";
  const az = azioniPlain(l.codice, stato);
  const corpo = `Livello ${fmtM(l.livello_m)} (soglia ${sig} ${sogliaS}), ${trend(l.ratei[0])}.`
    + (az ? `\n${az}` : "") + `\n🕒 aggiornato ${l.timestamp}`;
  return makeAlert({
    id: `sir-${l.codice}-${stato}-${l.timestamp}`.replace(/\s+/g, "_"),
    severity: stato === "soglia2" ? "critico" : "allerta",
    source: "sir_idro",
    station_code: l.codice, river: l.fiume, location: et,
    level_m: l.livello_m, thresholds: { guardia: l.soglia1_m, allarme: l.soglia2_m },
    rate_cm_h: l.ratei[0] != null ? Math.round(l.ratei[0] * 100) : null,
    ts_data: l.timestamp, emoji: EMOJI[stato],
    title: `Allerta ${sig.toUpperCase()} — ${et}`,
    body_short: `${et}: ${fmtM(l.livello_m)} (soglia ${sig} ${sogliaS}), ${trend(l.ratei[0])}`,
    body_long: corpo,
    source_label: sourceLabel(cfg, "sir_idro", l.timestamp), link: SIR_IDRO_URL, disclaimer: true,
  });
}
function alertRapido(cfg: Ctx, l: Lettura): Alert {
  const pc = puntiCritici(l.codice);
  const et = pc.etichetta ?? `${l.fiume} - ${l.nome}`;
  const r = l.ratei[0]!;
  return makeAlert({
    id: `sir-${l.codice}-rapido-${l.timestamp}`.replace(/\s+/g, "_"),
    severity: "attenzione", source: "sir_idro",
    station_code: l.codice, river: l.fiume, location: et, level_m: l.livello_m,
    rate_cm_h: Math.round(r * 100), ts_data: l.timestamp, emoji: "⚡",
    title: `Salita rapida — ${et}`,
    body_short: `${et}: sotto soglia (${fmtM(l.livello_m)}) ma sale in fretta (${r >= 0 ? "+" : ""}${r.toFixed(2)} m/intervallo)`,
    body_long: `Livello ancora sotto soglia (${fmtM(l.livello_m)}) ma sta salendo in fretta (${r >= 0 ? "+" : ""}${r.toFixed(2)} m/intervallo). Tieni d'occhio.\n🕒 aggiornato ${l.timestamp}`,
    source_label: sourceLabel(cfg, "sir_idro", l.timestamp), link: SIR_IDRO_URL, disclaimer: true,
  });
}
function alertRientro(cfg: Ctx, l: Lettura): Alert {
  const pc = puntiCritici(l.codice);
  const et = pc.etichetta ?? `${l.fiume} - ${l.nome}`;
  return makeAlert({
    id: `sir-${l.codice}-rientro-${l.timestamp}`.replace(/\s+/g, "_"),
    severity: "info", source: "sir_idro", silent: true,
    station_code: l.codice, river: l.fiume, location: et, level_m: l.livello_m,
    ts_data: l.timestamp, emoji: "🟢",
    title: `Rientro — ${et}`,
    body_short: `${et}: livello tornato sotto soglia (${fmtM(l.livello_m)})`,
    body_long: `Livello tornato sotto soglia (${fmtM(l.livello_m)}). Situazione in normalizzazione.\n🕒 aggiornato ${l.timestamp}`,
    source_label: sourceLabel(cfg, "sir_idro", l.timestamp), link: SIR_IDRO_URL,
  });
}

interface StatoRow { codice: string; fiume: string; nome: string; ultimo_livello: number | null; ultimo_stato: string; rapido_attivo: boolean; aggiornato_il: string; }

function valuta(cfg: Ctx, letture: Lettura[], statoPrec: Record<string, any>): { alerts: Alert[]; nuovoStato: StatoRow[] } {
  const alerts: Alert[] = [];
  const nuovoStato: StatoRow[] = [];
  const ora = new Date().toISOString();
  for (const l of letture) {
    const prev = statoPrec[l.codice] ?? {};
    const prevStato = prev.ultimo_stato ?? "calma";
    const prevRapido = Boolean(prev.rapido_attivo ?? false);
    const corr = statoDaLivello(l);
    const rateo = l.ratei[0] ?? null;
    const rapido = rateo !== null && rateo >= RATEO_RAPIDO_M;

    if (RANK[corr] > RANK[prevStato]) alerts.push(alertAllerta(cfg, l, corr));
    else if (RANK[corr] < RANK[prevStato] && corr === "calma") {
      if (NOTIFICA_RIENTRO) alerts.push(alertRientro(cfg, l));
    }
    if (rapido && !prevRapido && corr === "calma") alerts.push(alertRapido(cfg, l));

    nuovoStato.push({
      codice: l.codice, fiume: l.fiume, nome: l.nome,
      ultimo_livello: l.livello_m, ultimo_stato: corr,
      rapido_attivo: rapido, aggiornato_il: ora,
    });
  }
  return { alerts, nuovoStato };
}
function rigaLettureDb(letture: Lettura[]): any[] {
  return letture.map((l) => ({
    codice: l.codice, fiume: l.fiume, nome: l.nome,
    livello_m: l.livello_m, soglia1_m: l.soglia1_m, soglia2_m: l.soglia2_m,
    rateo: l.ratei[0] ?? null, ts_sir: l.timestamp,
  }));
}

// ===========================================================================
// PROTEZIONE CIVILE FIRENZE (https://protezionecivile.comune.fi.it/)
// Banner Drupal: <div class="banner-content banner-content-allerta">
//   <div class="banner-content-bg">
//     <h2 class="banner-title">Informazioni dalla Sala Operativa</h2>
//     <p>Nessuna allerta </p>
//     <a href="..." class="btn btn-cta">Clicca</a>
//   </div>
// </div>
// ===========================================================================
const PC_URL_DEFAULT = PC_FIRENZE_URL;
const PC_EMOJI: Record<string, string> = { green: "🟢", lime: "🟢", yellow: "🟡", gold: "🟡", orange: "🟠", red: "🔴", darkred: "🔴" };
const RE_PREFISSO = /^\s*\d{1,2}[./]\d{1,2}[./]\d{2,4}\s+ore\s+\d{1,2}[:.]\d{2}\s*[-–:]\s*/i;

interface StatoPC { colore: string; testo: string; messaggioNorm: string; link?: string; }

function decodeEntities(s: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", agrave: "à", egrave: "è", igrave: "ì", ograve: "ò", ugrave: "ù", eacute: "é" };
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, e) => {
    if (e[0] === "#") {
      const code = (e[1] === "x" || e[1] === "X") ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isNaN(code) ? m : String.fromCodePoint(code);
    }
    return named[e] ?? m;
  });
}
function cleanPc(s: string): string {
  s = s.replace(/<[^>]+>/g, " ");
  s = decodeEntities(s);
  s = Array.from(s).filter((ch) => ch >= " ").join("");
  s = s.replace(/\s+/g, " ");
  return s.trim();
}
function detectPcColor(testo: string, imgCtx: string): string {
  const t = testo.toLowerCase();
  if (/\bross[ao]\b/.test(t)) return "red";
  if (/\barancion[ei]\b/.test(t)) return "orange";
  if (/\bgiall[ao]\b/.test(t)) return "yellow";
  if (/nessuna\s+allerta|\bverd[ei]\b|normalit/.test(t)) return "green";
  if (/allerta_3|rosso/i.test(imgCtx)) return "red";
  if (/allerta_2|arancione/i.test(imgCtx)) return "orange";
  if (/allerta_1|giallo/i.test(imgCtx)) return "yellow";
  return "green";
}
function parsePc(htmlText: string): StatoPC | null {
  const idx = htmlText.indexOf("banner-content-allerta");
  if (idx < 0) return null; // contenitore assente -> pagina non valida/WAF
  const imgCtx = htmlText.slice(Math.max(0, idx - 600), idx);
  const blocco = htmlText.slice(idx, idx + 2000);
  const h2 = blocco.match(/<h2[^>]*class="[^"]*banner-title[^"]*"[^>]*>([\s\S]*?)<\/h2>/i)
    ?? blocco.match(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i);
  const p = blocco.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
  const a = blocco.match(/<a[^>]*href="([^"]+)"[^>]*class="[^"]*btn-cta[^"]*"/i);
  const titolo = h2 ? cleanPc(h2[1]) : "";
  const corpo = p ? cleanPc(p[1]) : "";
  let testo = [titolo, corpo].filter(Boolean).join(" — ");
  if (!testo) return null;
  if (testo.length > 400) testo = testo.slice(0, 397) + "…";
  const colore = detectPcColor(corpo || testo, imgCtx);
  const link = a?.[1] ? (a[1].startsWith("http") ? a[1] : new URL(a[1], PC_FIRENZE_URL).toString()) : PC_FIRENZE_URL;
  return { colore, testo, messaggioNorm: testo.replace(RE_PREFISSO, "").trim().toLowerCase(), link };
}
function parsePcFull(htmlText: string): string | null {
  const idx = htmlText.indexOf("banner-content-allerta");
  if (idx < 0) return null;
  const t = cleanPc(htmlText.slice(idx, idx + 4000));
  return t && t.length > 10 ? t.slice(0, 4000) : null;
}
function pcEmoji(colore: string): string { return PC_EMOJI[colore.toLowerCase()] ?? "ℹ️"; }
function pcIsNormalita(colore: string): boolean { return ["green", "lime"].includes(colore.toLowerCase()); }
async function pcHash(st: StatoPC): Promise<string> {
  const data = new TextEncoder().encode(`${st.colore}|${st.messaggioNorm}`);
  const buf = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
function alertPc(cfg: Ctx, st: StatoPC, hash: string): Alert {
  const c = st.colore.toLowerCase();
  const sev: Severity = (c === "green" || c === "lime") ? "info" : (c === "red" || c === "darkred") ? "critico" : "allerta";
  return makeAlert({
    id: `pc-${hash}`, severity: sev, source: "pc_firenze", silent: pcIsNormalita(st.colore),
    emoji: pcEmoji(st.colore), title: "Protezione Civile Firenze", location: "Firenze",
    body_short: st.testo.length > 180 ? st.testo.slice(0, 177) + "…" : st.testo,
    body_long: st.testo,
    source_label: sourceLabel(cfg, "pc_firenze"), link: st.link ?? PC_FIRENZE_URL,
  });
}

// ===========================================================================
// BOLLETTINO
// ===========================================================================
function nowRome(): string {
  const f = new Intl.DateTimeFormat("it-IT", { timeZone: "Europe/Rome", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  return f.format(new Date()).replace(",", "");
}
function alertBollettino(cfg: Ctx, letture: Lettura[], extra = ""): Alert {
  letture.sort((a, b) => {
    if (a.fiume !== b.fiume) return a.fiume < b.fiume ? -1 : 1;
    return (meta(a.codice)?.ordine ?? 99) - (meta(b.codice)?.ordine ?? 99);
  });
  const righe = letture.map((l) => {
    const st = statoDaLivello(l);
    const et = puntiCritici(l.codice).etichetta ?? `${l.fiume} - ${l.nome}`;
    return `${EMOJI[st]} ${et}: ${fmtM(l.livello_m)} — ${trend(l.ratei[0])}`;
  });
  const inAllerta = letture.filter((l) => statoDaLivello(l) !== "calma");
  const body = [
    ...righe, "",
    inAllerta.length ? "⚠️ Alcune stazioni sono sopra soglia: vedi sopra." : "✅ Tutti i corsi d'acqua sotto le soglie di guardia.",
    ...(extra ? ["", "— Previsioni e allerte —", extra] : []),
  ].join("\n");
  return makeAlert({
    id: `bollettino-${new Date().toISOString().slice(0, 10)}`, severity: "info", source: "bollettino", silent: true,
    emoji: "📋", title: `Bollettino fiumi Firenze — ${nowRome()}`,
    body_short: inAllerta.length ? "Alcune stazioni sopra soglia" : "Tutti i fiumi sotto le soglie di guardia",
    body_long: body, source_label: sourceLabel(cfg, "sir_idro"), disclaimer: true,
  });
}

// ===========================================================================
// SISMI INGV (terremoti.ingv.it — web service FDSN)
// ===========================================================================
const FIRENZE_LAT = 43.7696, FIRENZE_LON = 11.2558;
const SISMA_RAGGIO_KM = 30;
const SISMA_MAG_MIN = 2.0;
const SISMA_WINDOW_MIN = 180;
const INGV_BASE = "https://webservices.ingv.it/fdsnws/event/1/query";

interface Sisma {
  event_id: number; ts: string; mag: number | null; mag_type: string | null;
  profondita_km: number | null; luogo: string | null;
  lat: number; lon: number; distanza_km: number;
}

function haversineKm(la1: number, lo1: number, la2: number, lo2: number): number {
  const R = 6371, toR = (x: number) => (x * Math.PI) / 180;
  const dLa = toR(la2 - la1), dLo = toR(lo2 - lo1);
  const a = Math.sin(dLa / 2) ** 2 + Math.cos(toR(la1)) * Math.cos(toR(la2)) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

async function ingvQuery(base: string, startIsoUtc: string): Promise<any[]> {
  const url = `${base}?starttime=${startIsoUtc}` +
    `&latitude=${FIRENZE_LAT}&longitude=${FIRENZE_LON}&maxradiuskm=${SISMA_RAGGIO_KM}` +
    `&minmagnitude=${SISMA_MAG_MIN}&format=geojson&orderby=time`;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { "User-Agent": "EmergenzeFirenze-monitor/1.0 (+progetto allerta Firenze)" } });
    if (r.status === 204) return [];
    if (!r.ok) throw new Error(`INGV ${r.status}`);
    const txt = await r.text();
    if (!txt.trim()) return [];
    return (JSON.parse(txt).features ?? []);
  } finally {
    clearTimeout(t);
  }
}

function sismaTimeRome(tsUtc: string): string {
  const d = new Date(tsUtc.endsWith("Z") ? tsUtc : tsUtc + "Z");
  return new Intl.DateTimeFormat("it-IT", { timeZone: "Europe/Rome", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(d).replace(",", "");
}
function alertSisma(cfg: Ctx, s: Sisma): Alert {
  const mag = s.mag ?? 0;
  const sev: Severity = mag >= 4 ? "critico" : mag >= 3 ? "allerta" : "attenzione";
  const emoji = mag >= 4 ? "🔴" : mag >= 3 ? "🟠" : "🟡";
  const magS = s.mag !== null ? `${s.mag_type ?? "M"} ${s.mag.toFixed(1)}` : "magnitudo n.d.";
  const prof = s.profondita_km !== null ? `\nProfondità: ${s.profondita_km.toFixed(0)} km` : "";
  return makeAlert({
    id: `sismi-${s.event_id}`, severity: sev, source: "ingv",
    location: s.luogo ?? "n.d.", ts_data: sismaTimeRome(s.ts), emoji,
    title: mag >= 4 ? "Terremoto forte vicino a Firenze" : "Terremoto vicino a Firenze",
    body_short: `${magS} · ${s.distanza_km.toFixed(0)} km da Firenze · ${s.luogo ?? ""}`,
    body_long: `Magnitudo ${magS} — ${s.distanza_km.toFixed(0)} km da Firenze\n📍 ${s.luogo ?? "località n.d."}\n🕒 ${sismaTimeRome(s.ts)} (ora italiana)${prof}`,
    source_label: sourceLabel(cfg, "ingv"),
    link: `https://terremoti.ingv.it/event/${s.event_id}`,
  });
}
function featureToSisma(f: any): Sisma {
  const [lon, lat, depth] = f.geometry.coordinates;
  return {
    event_id: f.properties.eventId, ts: f.properties.time,
    mag: f.properties.mag ?? null, mag_type: f.properties.magType ?? null,
    profondita_km: depth ?? null, luogo: f.properties.place ?? null,
    lat, lon, distanza_km: Math.round(haversineKm(FIRENZE_LAT, FIRENZE_LON, lat, lon) * 10) / 10,
  };
}

// ===========================================================================
// CANALI + STORAGE
// ===========================================================================
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

interface Ctx {
  token: string; chatId: string;
  conf: Record<string, string>;
  fonti: Record<string, { url: string; attiva: boolean; tipo: string; nome: string }>;
}
async function getCtx(): Promise<Ctx> {
  const [confRes, fontiRes] = await Promise.all([
    db.from("em_config").select("chiave,valore"),
    db.from("em_fonti").select("chiave,url,attiva,tipo,nome"),
  ]);
  const conf: Record<string, string> = {};
  for (const r of confRes.data ?? []) conf[r.chiave] = r.valore;
  const fonti: Record<string, any> = {};
  for (const r of fontiRes.data ?? []) fonti[r.chiave] = r;
  return { token: conf.telegram_bot_token ?? "", chatId: conf.telegram_chat_id ?? "", conf, fonti };
}
function fonteUrl(cfg: Ctx, chiave: string, fallback: string): string {
  return cfg.fonti[chiave]?.url ?? fallback;
}
function fonteAttiva(cfg: Ctx, chiave: string): boolean {
  const f = cfg.fonti[chiave];
  return f ? f.attiva !== false : true;
}
function sourceLabel(cfg: Ctx, chiave: string, oraDato?: string): string {
  const f = cfg.fonti[chiave];
  const nome = f?.nome ?? chiave;
  const badge = f?.tipo === "previsione" ? "🔭 Previsione"
    : f?.tipo === "allerta" ? "🚨 Allerta ufficiale"
    : "📡 Dato osservato";
  return `${badge} · Fonte: ${nome}${oraDato ? ` · dati ${oraDato}` : ""}`;
}
let CHANNELS: Channel[] = [];
function buildChannels(cfg: Ctx): Channel[] {
  return [
    new TelegramChannel(cfg.token, cfg.chatId),
    new WebPushChannel(db, cfg.conf.vapid_keys ?? "", cfg.conf.vapid_subject ?? ""),
    new MastodonChannel(cfg.conf.mastodon_instance ?? "", cfg.conf.mastodon_token ?? ""),
    new BlueskyChannel(),
  ];
}
function okSummary(results: { channel: string; ok: boolean; recipients_count?: number }[]): string {
  if (!results.length) return "nessun canale";
  return results.map((r) => `${r.channel}${r.ok ? "✓" : "✗"}${r.recipients_count != null ? `(${r.recipients_count})` : ""}`).join(" ");
}
async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function pushCambiato(chiave: string, firma: string): Promise<boolean> {
  const h = await sha256Hex(firma);
  const { data } = await db.from("em_push").select("hash").eq("chiave", chiave).maybeSingle();
  if (data?.hash === h) return false;
  await db.from("em_push").upsert({ chiave, hash: h }, { onConflict: "chiave" });
  return true;
}

// ===========================================================================
// JOBS
// ===========================================================================
const UA = "EmergenzeFirenze-monitor/1.0 (+progetto allerta Firenze)";
const METEO_URL_DEFAULT = "https://api.open-meteo.com/v1/forecast?latitude=43.7696&longitude=11.2558&hourly=precipitation_probability,precipitation,rain,showers,snowfall,snow_depth,cloud_cover_high,cloud_cover_mid,wind_speed_180m,wind_speed_120m,wind_speed_80m&timezone=Europe%2FRome";
const FLOOD_URL_DEFAULT = "https://flood-api.open-meteo.com/v1/flood?latitude=43.7696&longitude=11.2558&daily=river_discharge,river_discharge_mean,river_discharge_median,river_discharge_max,river_discharge_min,river_discharge_p25,river_discharge_p75&ensemble=true";
const DPC_URL_DEFAULT = "https://allertameteo.app/api/alert/Firenze";
const DPC_EMOJI: Record<string, string> = { verde: "🟢", giallo: "🟡", arancione: "🟠", rosso: "🔴" };
const num = (s: string | undefined, d: number) => { const n = Number(s); return Number.isFinite(n) ? n : d; };
const round1 = (x: number | null | undefined) => (x == null ? 0 : Math.round(x * 10) / 10);
const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

async function runSir(cfg: Ctx): Promise<string> {
  const letture = parsePayload(await sirFetchRaw(fonteUrl(cfg, "sir_idro", SIR_IDRO_URL)), true);
  if (!letture.length) return "SIR: nessuna lettura";
  const { data: statoRows } = await db.from("em_stato").select("*");
  const statoPrec: Record<string, any> = {};
  for (const r of statoRows ?? []) statoPrec[r.codice] = r;
  const { alerts, nuovoStato } = valuta(cfg, letture, statoPrec);
  await db.from("em_letture").insert(rigaLettureDb(letture)); // STORE FIRST
  const res = await dispatch(alerts, CHANNELS, db);
  await db.from("em_stato").upsert(nuovoStato, { onConflict: "codice" });
  return `SIR: ${letture.length} letture, ${alerts.length} allerte (${okSummary(res)})`;
}

async function runPc(cfg: Ctx): Promise<string> {
  if (!fonteAttiva(cfg, "pc_firenze")) return "PC: disattivata";
  const html = await fetchText(fonteUrl(cfg, "pc_firenze", PC_URL_DEFAULT), 22000);
  const st = parsePc(html);
  if (!st) return "PC: pagina non valida (struttura cambiata/WAF) — skip";
  if (!pcIsNormalita(st.colore)) {
    const full = parsePcFull(html);
    if (full) {
      await db.from("em_pc_bollettini").upsert(
        { hash: await sha256Hex(full), colore: st.colore, estratto: st.testo, testo: full },
        { onConflict: "hash", ignoreDuplicates: true });
    }
  }
  const h = await pcHash(st);
  const { data } = await db.from("em_pc_stato").select("hash").eq("chiave", "firenze").maybeSingle();
  if (data?.hash === h) return "PC: nessuna variazione";
  await db.from("em_pc_stato").upsert({ chiave: "firenze", hash: h, testo: st.testo, colore: st.colore, aggiornato_il: new Date().toISOString() }, { onConflict: "chiave" }); // STORE FIRST
  const res = await dispatch([alertPc(cfg, st, h)], CHANNELS, db);
  return `PC: aggiornamento (${okSummary(res)})`;
}

async function runSismi(cfg: Ctx, opts: { seed?: boolean; days?: number } = {}): Promise<string> {
  const start = opts.seed
    ? new Date(Date.now() - (opts.days ?? 90) * 86400000)
    : new Date(Date.now() - SISMA_WINDOW_MIN * 60000);
  const features = await ingvQuery(fonteUrl(cfg, "ingv", INGV_BASE), start.toISOString().slice(0, 19));
  if (!features.length) return "Sismi: nessun evento nella finestra";
  const sismi = features.filter((f) => f?.properties?.eventId != null).map(featureToSisma);
  const ids = sismi.map((s) => s.event_id);
  const { data: known } = await db.from("em_sismi").select("event_id").in("event_id", ids);
  const knownSet = new Set((known ?? []).map((r) => r.event_id));
  const nuovi = sismi.filter((s) => !knownSet.has(s.event_id));
  if (!nuovi.length) return "Sismi: nessuna novità";
  await db.from("em_sismi").upsert(nuovi, { onConflict: "event_id" }); // STORE FIRST
  if (!opts.seed) {
    await dispatch([...nuovi].reverse().map((s) => alertSisma(cfg, s)), CHANNELS, db);
  }
  return `Sismi: ${opts.seed ? "seed" : "inviati"} ${nuovi.length}`;
}

// --- DPC allerta colore (allertameteo.app) ---
async function fetchDpc(cfg: Ctx): Promise<any | null> {
  const r = await fetch(fonteUrl(cfg, "dpc_allerta", DPC_URL_DEFAULT), { headers: { "User-Agent": UA } });
  if (!r.ok) throw new Error(`DPC ${r.status}`);
  const d = (await r.json())?.data;
  if (!d?.oggi?.allerta) return null;
  return {
    dataBoll: d.bulletin_info?.data_bollettino ?? "", oraBoll: d.bulletin_info?.ora_bollettino ?? "",
    oggi: d.oggi.allerta, domani: d.domani?.allerta ?? {},
    dettagli_oggi: d.oggi.dettagli, dettagli_domani: d.domani?.dettagli, info: d.bulletin_info,
  };
}
function alertDpc(cfg: Ctx, d: any, hash: string): Alert {
  const liv = Math.max(d.oggi.livello ?? 1, d.domani.livello ?? 1);
  const sev: Severity = liv >= 4 ? "critico" : "allerta";
  const worstCol = (d.domani.livello ?? 1) > (d.oggi.livello ?? 1) ? d.domani.colore : d.oggi.colore;
  const det = d.dettagli_oggi || {};
  const body = [
    `Oggi: ${cap(d.oggi.colore)} — ${d.oggi.descrizione}`,
    `Domani: ${cap(d.domani.colore)} — ${d.domani.descrizione ?? "n.d."}`,
    ``,
    `• Idraulico: ${det.idraulico ?? "n.d."}`,
    `• Temporali: ${det.temporali ?? "n.d."}`,
    `• Idrogeologico: ${det.idrogeologico ?? "n.d."}`,
  ].join("\n");
  return makeAlert({
    id: `dpc-${hash}`, severity: sev, source: "dpc_allerta", location: "Firenze",
    emoji: DPC_EMOJI[(worstCol || "").toLowerCase()] ?? "🚨",
    title: "Allerta Protezione Civile — Firenze",
    body_short: `Oggi ${cap(d.oggi.colore)}, domani ${cap(d.domani.colore)}`,
    body_long: body,
    source_label: sourceLabel(cfg, "dpc_allerta", `boll. ${d.dataBoll} ${d.oraBoll}`.trim()),
    link: d.info?.link_pdf ?? fonteUrl(cfg, "dpc_allerta", DPC_URL_DEFAULT),
  });
}
async function runDpc(cfg: Ctx): Promise<string> {
  if (!fonteAttiva(cfg, "dpc_allerta")) return "DPC: disattivata";
  const d = await fetchDpc(cfg);
  if (!d) return "DPC: dati non disponibili";
  const hash = await sha256Hex(`${d.dataBoll}|${d.oggi.colore}|${d.oggi.livello}|${d.domani.colore}|${d.domani.livello}`);
  const { error } = await db.from("em_allerta_dpc").insert({
    hash, data_bollettino: d.dataBoll, colore_oggi: d.oggi.colore, livello_oggi: d.oggi.livello,
    colore_domani: d.domani.colore, livello_domani: d.domani.livello,
    dettagli: { oggi: d.dettagli_oggi, domani: d.dettagli_domani, info: d.info },
  });
  if (error) return "DPC: nessuna variazione";
  const allerta = (d.oggi.livello ?? 1) >= 2 || (d.domani.livello ?? 1) >= 2;
  if (!allerta) return "DPC: salvato (nessuna allerta)";
  const res = await dispatch([alertDpc(cfg, d, hash)], CHANNELS, db);
  return `DPC: allerta (${okSummary(res)})`;
}

// --- Meteo previsione (Open-Meteo) ---
async function fetchMeteo(cfg: Ctx): Promise<any | null> {
  const r = await fetch(fonteUrl(cfg, "meteo", METEO_URL_DEFAULT));
  if (!r.ok) throw new Error(`Meteo ${r.status}`);
  const j = await r.json(); const h = j.hourly;
  if (!h?.time) return null;
  const pref = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hour12: false }).format(new Date()).replace(" ", "T").slice(0, 13);
  let idx = h.time.findIndex((t: string) => t.slice(0, 13) === pref);
  if (idx < 0) idx = 0;
  const end = Math.min(idx + 12, h.time.length);
  let somma = 0, probMax = 0, peak = 0;
  for (let i = idx; i < end; i++) {
    const p = h.precipitation?.[i] ?? 0; somma += p; peak = Math.max(peak, p);
    probMax = Math.max(probMax, h.precipitation_probability?.[i] ?? 0);
  }
  return { oraRif: pref, pioggia12h: round1(somma), probMax12h: probMax, peakMmOra: round1(peak), payload: { da: h.time[idx], a: h.time[end - 1], hourly: h } };
}
function alertMeteo(cfg: Ctx, m: any): Alert {
  return makeAlert({
    id: `meteo-${m.oraRif}-${m.peakMmOra}`, severity: "attenzione", source: "meteo",
    ts_data: m.oraRif.replace("T", " "), emoji: "⛈️",
    title: "Pioggia forte prevista — Firenze",
    body_short: `Prossime 12h: ${m.pioggia12h} mm (picco ${m.peakMmOra} mm/h, prob ${m.probMax12h}%)`,
    body_long: `Prossime 12h: ${m.pioggia12h} mm totali · picco ${m.peakMmOra} mm/h · prob. max ${m.probMax12h}%`,
    source_label: sourceLabel(cfg, "meteo", `agg. ${m.oraRif.replace("T", " ")}`), disclaimer: true,
  });
}
async function runMeteo(cfg: Ctx): Promise<string> {
  if (!fonteAttiva(cfg, "meteo")) return "Meteo: disattivata";
  const m = await fetchMeteo(cfg);
  if (!m) return "Meteo: dati non disponibili";
  await db.from("em_meteo").upsert(
    { ora_riferimento: m.oraRif, pioggia_12h_mm: m.pioggia12h, prob_max_12h: m.probMax12h, payload: m.payload },
    { onConflict: "ora_riferimento", ignoreDuplicates: true },
  );
  const estremo = (m.peakMmOra >= num(cfg.conf.meteo_push_mm_ora, 15) || m.pioggia12h >= num(cfg.conf.meteo_push_mm_12h, 40))
    && m.probMax12h >= num(cfg.conf.meteo_push_prob_min, 70);
  if (!estremo) return `Meteo: salvato (12h ${m.pioggia12h}mm, picco ${m.peakMmOra}mm/h)`;
  if (!(await pushCambiato("meteo", `${m.oraRif}|${m.peakMmOra}|${m.pioggia12h}`))) return "Meteo: estremo già notificato";
  const res = await dispatch([alertMeteo(cfg, m)], CHANNELS, db);
  return `Meteo: avviso pioggia (${okSummary(res)})`;
}

// --- Portata fluviale prevista (Open-Meteo Flood / GloFAS) ---
async function fetchFlood(cfg: Ctx): Promise<any | null> {
  const r = await fetch(fonteUrl(cfg, "flood", FLOOD_URL_DEFAULT));
  if (!r.ok) throw new Error(`Flood ${r.status}`);
  const d = (await r.json())?.daily;
  if (!d?.time) return null;
  const disc = d.river_discharge ?? [];
  const maxArr = d.river_discharge_max ?? disc;
  const medArr = d.river_discharge_median ?? disc;
  const max7 = Math.max(...maxArr.slice(0, 7).filter((x: number) => x != null), 0);
  return { giorno: d.time[0], oggi: disc[0] ?? null, max7g: max7, median: medArr[0] ?? null, payload: { time: d.time.slice(0, 10), river_discharge: disc.slice(0, 10), max: maxArr.slice(0, 10), median: medArr.slice(0, 10) } };
}
function alertFlood(cfg: Ctx, f: any): Alert {
  return makeAlert({
    id: `flood-${f.giorno}-${round1(f.max7g)}`, severity: "attenzione", source: "flood",
    ts_data: f.giorno, emoji: "🌊", river: "Arno",
    title: "Portata fiume in forte aumento (previsione) — Firenze",
    body_short: `Oggi ~${round1(f.oggi)} m³/s · max 7g ${round1(f.max7g)} m³/s`,
    body_long: `Oggi ~${round1(f.oggi)} m³/s · max prossimi 7g ${round1(f.max7g)} m³/s (mediana ${round1(f.median)})\n⚠️ Modello globale ~5 km: verifica sempre col dato SIR locale.`,
    source_label: sourceLabel(cfg, "flood", `agg. ${f.giorno}`), disclaimer: true,
  });
}
async function runFlood(cfg: Ctx): Promise<string> {
  if (!fonteAttiva(cfg, "flood")) return "Flood: disattivata";
  const f = await fetchFlood(cfg);
  if (!f) return "Flood: dati non disponibili";
  await db.from("em_flood").upsert(
    { giorno: f.giorno, discharge_oggi: f.oggi, discharge_max_7g: f.max7g, discharge_median: f.median, payload: f.payload },
    { onConflict: "giorno", ignoreDuplicates: true },
  );
  const base = Math.max(f.median ?? 0, 1);
  const estremo = f.max7g >= num(cfg.conf.flood_push_discharge, 200) || f.max7g >= num(cfg.conf.flood_push_ratio, 4) * base;
  if (!estremo) return `Flood: salvato (oggi ${round1(f.oggi)} m³/s, max7g ${round1(f.max7g)})`;
  if (!(await pushCambiato("flood", `${f.giorno}|${round1(f.max7g)}`))) return "Flood: estremo già notificato";
  const res = await dispatch([alertFlood(cfg, f)], CHANNELS, db);
  return `Flood: avviso portata (${okSummary(res)})`;
}

// --- SIR pluviometri a monte dei bacini fiorentini (base nowcasting) ---
const SIR_PLUVIO_URL = "https://www.sir.toscana.it/monitoraggio/stazioni.php?type=pluvio";
// Vallombrosa, Consuma, Borgo S. Lorenzo, Dicomano, Le Croci (Barberino), Vaglia, Greve in Chianti, Incisa Valle, Firenze Università
const PLUVIO_MONTE = new Set([
  "TOS01000901", "TOS01001041", "TOS01000999", "TOS01001029",
  "TOS01000926", "TOS01000941", "TOS11000073", "TOS01004591", "TOS01001096",
]);
function parsePluvio(text: string): any[] {
  const out: any[] = [];
  for (const rec of splitRecords(text)) {
    if (!PLUVIO_MONTE.has(rec[0])) continue;
    const vals = rec.slice(4, 11).map((v) => toFloat(v.replace(/<[^>]+>/g, "")));
    const nums = vals.filter((x): x is number => x != null);
    out.push({ codice: rec[0], nome: rec[1], quota: toFloat(rec[17]), cumulate: vals, ts: rec[11], maxMm: nums.length ? Math.max(...nums) : 0 });
  }
  return out;
}
function alertPluvio(cfg: Ctx, sopra: any[]): Alert {
  const firma = sopra.map((s) => `${s.codice}:${round1(s.maxMm)}`).sort().join("|");
  const righe = sopra.map((s) => `• ${s.nome}: ${round1(s.maxMm)} mm (cumulata recente)`).join("\n");
  return makeAlert({
    id: `pluvio-${firma}`, severity: "allerta", source: "sir_pluvio",
    ts_data: sopra[0]?.ts ?? "", emoji: "🌧️", river: "Arno/Sieve/Mugnone/Ema/Greve",
    title: "Pioggia intensa nei bacini a monte di Firenze",
    body_short: `Pioggia intensa a monte (${sopra.map((s) => s.nome).join(", ")})`,
    body_long: `Possibile aumento dei livelli di Arno e affluenti nelle prossime ore — tieni d'occhio gli idrometri.\n${righe}`,
    source_label: sourceLabel(cfg, "sir_pluvio", `agg. ${sopra[0]?.ts ?? ""}`), disclaimer: true,
  });
}
async function runPluvio(cfg: Ctx): Promise<string> {
  if (!fonteAttiva(cfg, "sir_pluvio")) return "Pluvio: disattivata";
  const staz = parsePluvio(await sirFetchRaw(fonteUrl(cfg, "sir_pluvio", SIR_PLUVIO_URL)));
  if (!staz.length) return "Pluvio: nessuna stazione monte";
  await db.from("em_pluvio").insert(staz.map((s) => ({ codice: s.codice, nome: s.nome, quota_m: s.quota, cumulate: s.cumulate, max_mm: s.maxMm, ts_sir: s.ts }))); // STORE FIRST
  const sopra = staz.filter((s) => s.maxMm >= num(cfg.conf.pluvio_push_mm, 40));
  if (!sopra.length) return `Pluvio: salvato (${staz.length} staz, max ${round1(Math.max(...staz.map((s) => s.maxMm)))}mm)`;
  if (!(await pushCambiato("pluvio", sopra.map((s) => `${s.codice}:${round1(s.maxMm)}`).sort().join("|")))) return "Pluvio: estremo già notificato";
  const res = await dispatch([alertPluvio(cfg, sopra)], CHANNELS, db);
  return `Pluvio: avviso pioggia monte (${okSummary(res)})`;
}

// --- LaMMA: previsione settimanale (XML comuni_web) ---
const LAMMA_URL_DEFAULT = "https://www.lamma.toscana.it/previ/ita/xml/comuni_web/dati/firenze.xml";
function lammaEmoji(d: string): string {
  const s = (d || "").toLowerCase();
  if (s.includes("temporale")) return "⛈️";
  if (s.includes("pioggia") || s.includes("rovesc") || s.includes("pioviggine")) return s.includes("schiarit") ? "🌦️" : "🌧️";
  if (s.includes("neve")) return "❄️";
  if (s.includes("nebbia")) return "🌫️";
  if (s.includes("coperto")) return "☁️";
  if (s.includes("nuvolos")) return "⛅";
  if (s.includes("sereno")) return "☀️";
  if (s.includes("variabile")) return "🌤️";
  return "🌡️";
}
function parseLamma(xml: string): { aggiornamento: string; giorni: any[] } {
  const aggiornamento = xml.match(/<aggiornamento>(.*?)<\/aggiornamento>/)?.[1] ?? "";
  const giorni: any[] = [];
  const re = /<previsione idday="\d+" ora="giorno" datadescr="([^"]*)">([\s\S]*?)<\/previsione>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const body = m[2];
    const rischi: string[] = [];
    for (const r of body.matchAll(/<rischio descr="([^"]*)"[^>]*value="([^"]*)"/g)) {
      if (r[2] && r[2] !== "nessuno") rischi.push(`${r[1]}: ${r[2]}`);
    }
    giorni.push({
      giorno: m[1],
      cielo: body.match(/<simbolo descr="([^"]*)"/)?.[1] ?? "",
      tmin: body.match(/<temp temp_type="min">([^<]*)<\/temp>/)?.[1] ?? "",
      tmax: body.match(/<temp temp_type="max">([^<]*)<\/temp>/)?.[1] ?? "",
      prob: body.match(/<prob_rain>([^<]*)<\/prob_rain>/)?.[1] ?? "",
      rischi,
      allerta: body.match(/<allerta[^>]*value="([^"]*)"/)?.[1] ?? "nessuno",
    });
  }
  return { aggiornamento, giorni };
}
function alertLamma(cfg: Ctx, data: any): Alert {
  const righe = data.giorni.map((g: any) => {
    const t = g.tmin && g.tmax ? ` ${g.tmin}–${g.tmax}°C` : "";
    const p = g.prob ? ` · pioggia ${g.prob}%` : "";
    let line = `${lammaEmoji(g.cielo)} ${g.giorno}: ${g.cielo}${t}${p}`;
    if (g.allerta && g.allerta !== "nessuno") line += ` ⚠️ allerta ${g.allerta}`;
    else if (g.rischi.length) line += ` ⚠️ ${g.rischi.join(", ")}`;
    return line;
  }).join("\n");
  return makeAlert({
    id: `lamma-${data.aggiornamento}`.replace(/\s+/g, "_"), severity: "info", source: "lamma", silent: true,
    ts_data: data.aggiornamento, emoji: "🗓️",
    title: "Meteo settimana — Firenze", body_short: "Previsione 5 giorni LaMMA",
    body_long: righe, source_label: sourceLabel(cfg, "lamma", `agg. ${data.aggiornamento}`),
  });
}
async function fetchLamma(cfg: Ctx): Promise<any | null> {
  const data = parseLamma(await fetchText(fonteUrl(cfg, "lamma", LAMMA_URL_DEFAULT)));
  return data.giorni.length ? data : null;
}
async function runLammaSettimana(cfg: Ctx): Promise<string> {
  if (!fonteAttiva(cfg, "lamma")) return "LaMMA: disattivata";
  const data = await fetchLamma(cfg);
  if (!data) return "LaMMA: dati non disponibili";
  await db.from("em_lamma").insert({ aggiornamento: data.aggiornamento, giorni: data.giorni });
  const res = await dispatch([alertLamma(cfg, data)], CHANNELS, db);
  return `LaMMA: settimana inviata (${data.giorni.length} giorni, ${okSummary(res)})`;
}

async function runBollettino(cfg: Ctx): Promise<string> {
  const letture = parsePayload(await sirFetchRaw(fonteUrl(cfg, "sir_idro", SIR_IDRO_URL)), true);
  if (!letture.length) return "Bollettino: nessuna lettura";
  let extra = "";
  try { const d = await fetchDpc(cfg); if (d) extra += `🚨 Allerta DPC: oggi ${DPC_EMOJI[(d.oggi.colore || "").toLowerCase()] ?? "⚪"} ${cap(d.oggi.colore)}, domani ${DPC_EMOJI[(d.domani.colore || "").toLowerCase()] ?? "⚪"} ${cap(d.domani.colore)}\n`; } catch { /* opzionale */ }
  try { const m = await fetchMeteo(cfg); if (m) extra += `🔭 Pioggia prevista 12h: ${m.pioggia12h} mm (picco ${m.peakMmOra} mm/h, prob ${m.probMax12h}%)\n`; } catch { /* opzionale */ }
  try { const fl = await fetchFlood(cfg); if (fl) extra += `🔭 Portata prevista: oggi ~${round1(fl.oggi)} m³/s, max 7g ${round1(fl.max7g)} m³/s\n`; } catch { /* opzionale */ }
  const res = await dispatch([alertBollettino(cfg, letture, extra.trim())], CHANNELS, db);
  return `Bollettino inviato (${okSummary(res)})`;
}

// ===========================================================================
// ENTRYPOINT
// ===========================================================================
Deno.serve(async (req) => {
  let mode = new URL(req.url).searchParams.get("mode") ?? "";
  if (!mode) {
    try { mode = (await req.json())?.mode ?? ""; } catch { /* no body */ }
  }
  mode = mode || "tick";

  const out: Record<string, unknown> = { mode };
  try {
    const cfg = await getCtx();
    CHANNELS = buildChannels(cfg);
    if (mode === "bollettino") {
      out.bollettino = await runBollettino(cfg);
    } else if (mode === "sismi_seed") {
      out.sismi = await runSismi(cfg, { seed: true, days: 90 });
    } else if (mode === "meteo_settimana") {
      out.lamma = await runLammaSettimana(cfg);
    } else if (mode === "selftest") {
      const chans: unknown[] = [];
      for (const c of CHANNELS) {
        let en = false;
        try { en = await c.isEnabled(); } catch { en = false; }
        chans.push({ name: c.name, minSeverity: c.minSeverity, enabled: en });
      }
      out.channels = chans;
    } else if (mode === "webpush_check") {
      try {
        const webpush = await import("jsr:@negrel/webpush@0.3.0");
        const vk = await webpush.importVapidKeys(JSON.parse(cfg.conf.vapid_keys ?? "{}"), { extractable: false });
        const app = await webpush.ApplicationServer.new({ contactInformation: cfg.conf.vapid_subject ?? "mailto:protezionecivile@comune.fi.it", vapidKeys: vk });
        out.webpush_check = { ok: true, hasSubscribe: typeof (app as any).subscribe === "function" };
      } catch (e) {
        out.webpush_check = { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    } else if (mode === "preview") {
      const sample = makeAlert({
        id: "preview", severity: "allerta", source: "sir_idro",
        station_code: "TOS01004679", river: "Arno", location: "Arno a Firenze Uffizi (città)",
        level_m: 3.4, thresholds: { guardia: 3.0, allarme: 5.5 }, rate_cm_h: 22, ts_data: "22/12 11.00",
        emoji: "🟠", title: "Allerta GUARDIA — Arno a Firenze Uffizi (città)",
        body_short: "Arno a Firenze Uffizi: 3.40 m (soglia guardia 3.00 m), in salita",
        body_long: "Livello 3.40 m (soglia guardia 3.00 m), in salita (+0.22 m/intervallo).\nNon sostare su banchine, piste ciclabili golenali o in locali interrati.\n• Sottopassi cittadini: mai attraversare sottopassi allagati.\n🕒 aggiornato 22/12 11.00",
        source_label: "📡 Dato osservato · Fonte: SIR Toscana · dati 22/12 11.00", link: SIR_IDRO_URL, disclaimer: true,
      });
      out.preview = Object.fromEntries(CHANNELS.map((c) => [c.name, c.format(sample)]));
    } else if (mode === "vapid_gen") {
      const existing = cfg.conf.vapid_public_key;
      if (existing) { out.vapid_public_key = existing; out.note = "già presenti"; }
      else {
        const webpush = await import("jsr:@negrel/webpush@0.3.0");
        const keys = await webpush.generateVapidKeys({ extractable: true });
        const exported = await webpush.exportVapidKeys(keys);
        const b64urlToBytes = (s: string) => {
          const b = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
          return Uint8Array.from(b, (c) => c.charCodeAt(0));
        };
        const x = b64urlToBytes(exported.publicKey.x!);
        const y = b64urlToBytes(exported.publicKey.y!);
        const raw = new Uint8Array(65); raw[0] = 4; raw.set(x, 1); raw.set(y, 33);
        const pub = btoa(String.fromCharCode(...raw)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        await db.from("em_config").upsert([
          { chiave: "vapid_keys", valore: JSON.stringify(exported) },
          { chiave: "vapid_public_key", valore: pub },
          { chiave: "vapid_subject", valore: cfg.conf.vapid_subject ?? "mailto:protezionecivile@comune.fi.it" },
        ], { onConflict: "chiave" });
        out.vapid_public_key = pub;
      }
    } else {
      try { out.sir = await runSir(cfg); } catch (e) { out.sir = `ERRORE: ${e instanceof Error ? e.message : e}`; }
      try { out.pc = await runPc(cfg); } catch (e) { out.pc = `ERRORE: ${e instanceof Error ? e.message : e}`; }
      try { out.sismi = await runSismi(cfg); } catch (e) { out.sismi = `ERRORE: ${e instanceof Error ? e.message : e}`; }
      try { out.dpc = await runDpc(cfg); } catch (e) { out.dpc = `ERRORE: ${e instanceof Error ? e.message : e}`; }
      try { out.meteo = await runMeteo(cfg); } catch (e) { out.meteo = `ERRORE: ${e instanceof Error ? e.message : e}`; }
      try { out.flood = await runFlood(cfg); } catch (e) { out.flood = `ERRORE: ${e instanceof Error ? e.message : e}`; }
      try { out.pluvio = await runPluvio(cfg); } catch (e) { out.pluvio = `ERRORE: ${e instanceof Error ? e.message : e}`; }
    }
    out.ok = true;
  } catch (e) {
    out.ok = false;
    out.error = e instanceof Error ? e.message : String(e);
  }
  return new Response(JSON.stringify(out), { headers: { "Content-Type": "application/json" }, status: out.ok ? 200 : 500 });
});
