// dispatch/ — prende Alert e li invia a TUTTI i canali attivi.
// - scopre i canali attivi (registry) e filtra per severità
// - dedup: non reinvia lo stesso Alert.id su un canale GIÀ SERVITO (ok=true)
// - isola le eccezioni: un canale che fallisce non blocca gli altri
// - invio in parallelo, con retry/backoff dentro ogni adapter

import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import type { Channel, DeliveryResult } from "./channel.ts";
import { type Alert, SEV_ORDER } from "./core.ts";

export async function dispatch(
  alerts: Alert[],
  channels: Channel[],
  db: SupabaseClient,
): Promise<DeliveryResult[]> {
  const results: DeliveryResult[] = [];

  for (const alert of alerts) {
    // 1) canali che accettano questa severità e sono abilitati
    const eligible: Channel[] = [];
    for (const ch of channels) {
      if (SEV_ORDER[alert.severity] < SEV_ORDER[ch.minSeverity]) continue;
      let on = false;
      try { on = await ch.isEnabled(); } catch { on = false; }
      if (on) eligible.push(ch);
    }
    if (!eligible.length) continue;

    // 2) dedup: canali che hanno GIÀ ricevuto con successo questo alert.id
    const { data: done } = await db
      .from("alert_deliveries")
      .select("channel")
      .eq("alert_id", alert.id)
      .eq("ok", true);
    const served = new Set((done ?? []).map((r: { channel: string }) => r.channel));
    const todo = eligible.filter((ch) => !served.has(ch.name));
    if (!todo.length) continue;

    // 3) invio in parallelo, errori isolati (ogni adapter non propaga)
    const settled = await Promise.allSettled(todo.map((ch) => ch.send(alert)));

    for (let i = 0; i < todo.length; i++) {
      const ch = todo[i];
      const s = settled[i];
      const res: DeliveryResult = s.status === "fulfilled"
        ? s.value
        : { channel: ch.name, ok: false, error: s.reason instanceof Error ? s.reason.message : String(s.reason) };
      results.push(res);

      // 4) log della consegna (upsert: un successivo successo sovrascrive un errore → retry ai tick dopo)
      await db.from("alert_deliveries").upsert({
        alert_id: alert.id,
        channel: ch.name,
        ok: res.ok,
        error: res.error ?? null,
        recipients_count: res.recipients_count ?? null,
        severity: alert.severity,
      }, { onConflict: "alert_id,channel" });
    }
  }
  return results;
}
