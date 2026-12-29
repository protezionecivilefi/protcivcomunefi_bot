// channels/mastodon.ts — pubblica un toot pubblico (broadcast, nessun destinatario).
// Abilitato solo se in em_config ci sono mastodon_instance + mastodon_token.

import type { Channel, DeliveryResult } from "../channel.ts";
import { withRetry } from "../channel.ts";
import { type Alert, SITO } from "../core.ts";

export class MastodonChannel implements Channel {
  readonly name = "mastodon";
  readonly minSeverity = "allerta" as const; // su un canale pubblico solo le allerte vere
  constructor(private instance: string, private token: string) {}

  isEnabled(): boolean {
    return Boolean(this.instance && this.token);
  }

  format(a: Alert): string {
    const parts = [`${a.emoji ? a.emoji + " " : ""}${a.title}`];
    if (a.body_short) parts.push(a.body_short);
    if (a.cta) parts.push(`👉 ${a.cta}`);
    parts.push(a.link ? a.link : SITO);
    parts.push("#Firenze #allertameteo #EmergenzeFirenze");
    let txt = parts.join("\n\n");
    if (txt.length > 490) txt = txt.slice(0, 487) + "…";
    return txt;
  }

  async send(a: Alert): Promise<DeliveryResult> {
    try {
      const base = this.instance.replace(/\/+$/, "");
      await withRetry(async () => {
        const r = await fetch(`${base}/api/v1/statuses`, {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${this.token}`,
            "Content-Type": "application/json",
            "Idempotency-Key": a.id, // Mastodon dedup lato server
          },
          body: JSON.stringify({ status: this.format(a), visibility: "public", language: "it" }),
        });
        if (!r.ok) throw new Error(`Mastodon ${r.status}: ${(await r.text()).slice(0, 180)}`);
      });
      return { channel: this.name, ok: true, recipients_count: 1 };
    } catch (e) {
      return { channel: this.name, ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }
}
