// channels/webpush.ts — Web Push standard (VAPID).
// Legge le subscription da Supabase (push_subscriptions) e invia a tutti gli endpoint,
// rimuovendo quelli scaduti (404/410). Le chiavi VAPID stanno in em_config:
//   vapid_keys    = JSON esportato da @negrel/webpush (publicKey/privateKey JWK)
//   vapid_subject = "mailto:protezionecivile@comune.fi.it" o URL sito EmergenzeFirenze
// L'import della libreria è DINAMICO: un problema qui non tocca il core/altri canali.

import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import type { Channel, DeliveryResult } from "../channel.ts";
import { type Alert, SITO } from "../core.ts";

interface PushRow { id: number; endpoint: string; p256dh: string; auth: string }

export class WebPushChannel implements Channel {
  readonly name = "webpush";
  readonly minSeverity = "attenzione" as const; // niente push per i bollettini di routine (info)
  constructor(private db: SupabaseClient, private vapidKeysJson: string, private subject: string) {}

  isEnabled(): boolean {
    return Boolean(this.vapidKeysJson && this.subject);
  }

  format(a: Alert): Record<string, unknown> {
    return {
      title: `${a.emoji ? a.emoji + " " : ""}${a.title}`,
      body: a.body_short || a.body_long?.split("\n")[0] || "",
      url: a.link || SITO,
      tag: a.source,          // notifiche dello stesso tipo si sostituiscono
      severity: a.severity,
    };
  }

  async send(a: Alert): Promise<DeliveryResult> {
    try {
      const { data: subs } = await this.db.from("push_subscriptions").select("id,endpoint,p256dh,auth").eq("opt_in", true);
      const rows = (subs ?? []) as PushRow[];
      if (!rows.length) return { channel: this.name, ok: true, recipients_count: 0 };

      const webpush = await import("jsr:@negrel/webpush@0.3.0");
      const vapidKeys = await webpush.importVapidKeys(JSON.parse(this.vapidKeysJson), { extractable: false });
      const appServer = await webpush.ApplicationServer.new({ contactInformation: this.subject, vapidKeys });
      const payload = JSON.stringify(this.format(a));

      let okCount = 0;
      const expired: number[] = [];
      await Promise.allSettled(rows.map(async (row) => {
        try {
          const subscriber = appServer.subscribe({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } });
          await subscriber.pushTextMessage(payload, {});
          okCount++;
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          const status = (e as { response?: { status?: number } })?.response?.status;
          if (status === 404 || status === 410 || /\b(404|410)\b/.test(msg)) expired.push(row.id);
        }
      }));

      if (expired.length) await this.db.from("push_subscriptions").delete().in("id", expired);
      // last_ok sui destinatari serviti (best-effort, non blocca)
      this.db.from("push_subscriptions").update({ last_ok: new Date().toISOString() }).eq("opt_in", true).then(() => {});
      return { channel: this.name, ok: true, recipients_count: okCount };
    } catch (e) {
      return { channel: this.name, ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }
}
