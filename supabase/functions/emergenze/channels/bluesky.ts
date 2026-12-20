// channels/bluesky.ts — STUB. Mostra che aggiungere un canale = un piccolo file.
// Interfaccia implementata; send() non ancora attivo.

import type { Channel, DeliveryResult } from "../channel.ts";
import type { Alert } from "../core.ts";

export class BlueskyChannel implements Channel {
  readonly name = "bluesky";
  readonly minSeverity = "allerta" as const;

  // Spento finché non implementato (così non entra mai nel dispatch).
  isEnabled(): boolean {
    return false;
  }

  format(a: Alert): string {
    return `${a.emoji ? a.emoji + " " : ""}${a.title}\n${a.body_short}`;
  }

  // deno-lint-ignore require-await
  async send(_a: Alert): Promise<DeliveryResult> {
    // TODO: creare sessione com.atproto.server.createSession con handle+app-password
    //       (da em_config: bluesky_handle, bluesky_app_password) e postare via
    //       com.atproto.repo.createRecord (app.bsky.feed.post). Poi togliere lo stub
    //       e far tornare isEnabled() true quando le credenziali ci sono.
    throw new Error("NotImplementedError: adapter Bluesky non ancora implementato (stub)");
  }
}
