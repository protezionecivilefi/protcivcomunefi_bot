// channels/telegram.ts — adapter Telegram (canale primario).
// Formatta l'Alert neutro in HTML Telegram e lo invia al canale.

import type { Channel, DeliveryResult } from "../channel.ts";
import { withRetry } from "../channel.ts";
import { type Alert, PC_FIRENZE_URL, SITO } from "../core.ts";

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export class TelegramChannel implements Channel {
  readonly name = "telegram";
  readonly minSeverity = "info" as const; // Telegram riceve tutto
  constructor(private token: string, private chatId: string) {}

  isEnabled(): boolean {
    return Boolean(this.token && this.chatId);
  }

  format(a: Alert): string {
    const head = `<b>${esc((a.emoji ? a.emoji + " " : "") + a.title)}</b>`;
    const parts = [head];
    if (a.body_long) parts.push(esc(a.body_long));
    if (a.cta) parts.push(`👉 ${esc(a.cta)}`);
    if (a.disclaimer) {
      parts.push(
        `ℹ️ ${esc("Dati in tempo reale e non validati. In emergenza segui sempre la Protezione Civile (H24: 055 7890) — ")}` +
        `<a href="${PC_FIRENZE_URL}">pagina Protezione Civile Firenze</a>.`,
      );
    }
    parts.push(`⚠️ <b>ATTENZIONE SISTEMA IN FASE DI TEST</b>`);
    const foot: string[] = [];
    if (a.source_label) foot.push(esc(a.source_label));
    if (a.link) foot.push(`🔗 ${esc(a.link)}`);
    foot.push(`🌐 <a href="${SITO}">Sito &amp; dati aperti</a>`);
    parts.push(foot.join("\n"));
    return parts.join("\n\n");
  }

  async send(a: Alert): Promise<DeliveryResult> {
    try {
      await withRetry(async () => {
        const r = await fetch(`https://api.telegram.org/bot${this.token}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: this.chatId,
            text: this.format(a),
            parse_mode: "HTML",
            disable_web_page_preview: true,
            disable_notification: Boolean(a.silent),
          }),
        });
        if (!r.ok) throw new Error(`Telegram ${r.status}: ${(await r.text()).slice(0, 180)}`);
      });
      return { channel: this.name, ok: true, recipients_count: 1 };
    } catch (e) {
      return { channel: this.name, ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }
}
