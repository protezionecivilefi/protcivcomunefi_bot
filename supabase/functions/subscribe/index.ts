// Edge Function "subscribe" — endpoint PUBBLICO per le notifiche Web Push della PWA.
//   GET    /functions/v1/subscribe            -> { vapid_public_key }
//   POST   /functions/v1/subscribe            -> registra una subscription { endpoint, keys{p256dh,auth} }
//   POST   /functions/v1/subscribe?a=unsub    -> rimuove una subscription { endpoint }
// verify_jwt=false (pubblico) + CORS. Scrive su push_subscriptions con il service_role.

import { createClient } from "jsr:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const url = new URL(req.url);

  if (req.method === "GET") {
    const { data } = await db.from("em_config").select("valore").eq("chiave", "vapid_public_key").maybeSingle();
    return json({ vapid_public_key: data?.valore ?? null });
  }

  if (req.method === "POST") {
    let body: any = {};
    try { body = await req.json(); } catch { /* vuoto */ }

    if (url.searchParams.get("a") === "unsub") {
      const endpoint = body?.endpoint;
      if (!endpoint) return json({ error: "endpoint mancante" }, 400);
      await db.from("push_subscriptions").delete().eq("endpoint", endpoint);
      return json({ ok: true, unsubscribed: true });
    }

    const endpoint = body?.endpoint;
    const p256dh = body?.keys?.p256dh;
    const auth = body?.keys?.auth;
    if (!endpoint || !p256dh || !auth) return json({ error: "subscription incompleta" }, 400);
    const { error } = await db.from("push_subscriptions").upsert({
      endpoint, p256dh, auth,
      user_agent: (req.headers.get("user-agent") ?? "").slice(0, 200),
      opt_in: true,
    }, { onConflict: "endpoint" });
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true, subscribed: true });
  }

  return json({ error: "metodo non supportato" }, 405);
});
