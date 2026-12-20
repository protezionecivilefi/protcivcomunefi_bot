// channel.ts — contratto UNICO che ogni adapter deve implementare.
// Aggiungere un canale = scrivere una classe che implementa Channel e registrarla.

import type { Alert, Severity } from "./core.ts";

export interface DeliveryResult {
  channel: string;
  ok: boolean;
  error?: string;
  recipients_count?: number;
}

export interface Channel {
  /** nome stabile del canale (chiave in alert_deliveries) */
  readonly name: string;
  /** severità minima che questo canale distribuisce (filtra il rumore) */
  readonly minSeverity: Severity;
  /** true se configurato/abilitato; se mancano credenziali → false (canale spento) */
  isEnabled(): Promise<boolean> | boolean;
  /** rende l'Alert nel formato del canale (utile per test/preview) */
  format(alert: Alert): unknown;
  /** invia; NON deve propagare: cattura e torna DeliveryResult con ok=false */
  send(alert: Alert): Promise<DeliveryResult>;
}

/** Piccolo retry con backoff per errori transitori (rete / 5xx). */
export async function withRetry<T>(fn: () => Promise<T>, tries = 3, baseMs = 400): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      if (i < tries - 1) await new Promise((r) => setTimeout(r, baseMs * 2 ** i));
    }
  }
  throw lastErr;
}
