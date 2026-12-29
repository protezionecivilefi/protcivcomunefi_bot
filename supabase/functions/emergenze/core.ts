// core/ — produce l'oggetto Alert CANONICO, agnostico dal canale.
// Il core NON sa nulla di Telegram/HTML/Web Push: produce testo NEUTRO.
// Ogni adapter (channels/*) formatta l'Alert come serve al proprio canale.

export type Severity = "info" | "attenzione" | "allerta" | "critico";

export const SEV_ORDER: Record<Severity, number> = {
  info: 0,
  attenzione: 1,
  allerta: 2,
  critico: 3,
};

export interface Alert {
  /** id univoco e stabile per questo evento → idempotenza/dedup di distribuzione */
  id: string;
  severity: Severity;
  /** sorgente logica: sir_idro, pc_firenze, ingv, dpc_allerta, meteo, flood, sir_pluvio, bollettino, lamma */
  source: string;

  // Contesto idro (opzionale: non tutte le fonti lo hanno)
  station_code?: string | null;
  river?: string | null;
  location?: string | null;
  level_m?: number | null;
  thresholds?: { guardia?: number | null; allarme?: number | null } | null;
  rate_cm_h?: number | null;

  // Tempi
  ts_data?: string | null;   // timestamp del dato osservato (stringa già leggibile)
  ts_emitted: string;        // ISO di emissione dell'alert

  // Testi NEUTRI (nessuna formattazione di canale)
  title: string;
  body_short: string;        // una riga, per notifiche push / social
  body_long: string;         // multi-riga, con \n e "• " dove serve

  link?: string | null;      // pagina di dettaglio / fonte
  cta?: string | null;       // call to action (es. "non entrare nei sottopassi")

  // Presentazione (neutra): emoji suggerita + se la notifica è silenziosa
  emoji?: string;
  silent?: boolean;

  // Etichetta fonte già pronta (neutra), es. "Dato osservato · Fonte: SIR Toscana · dati 10/11 20.40"
  source_label?: string;
  // Disclaimer da accodare (true per fonti idro non validate)
  disclaimer?: boolean;
}

/** Costruttore con default comodi. */
export function makeAlert(a: Omit<Alert, "ts_emitted"> & { ts_emitted?: string }): Alert {
  return { ts_emitted: new Date().toISOString(), ...a };
}

export const PC_FIRENZE_URL = "https://protezionecivile.comune.fi.it/";

export const DISCLAIMER_PLAIN =
  "Dati in tempo reale e non validati. Uso indicativo: in emergenza segui sempre la Protezione Civile del Comune di Firenze (Sala Operativa H24: 055 7890): https://protezionecivile.comune.fi.it/";

export const SITO = "https://protcivcomunefi-bot-prot-civ-comune-fi.vercel.app/";
