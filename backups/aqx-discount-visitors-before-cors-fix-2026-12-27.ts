import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const PROJECT_URL = Deno.env.get("SUPABASE_URL");
const SECRET_JSON = Deno.env.get("SUPABASE_SECRET_KEYS");
const SERVICE_KEY = SECRET_JSON ? JSON.parse(SECRET_JSON).default : Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
if (!PROJECT_URL || !SERVICE_KEY) throw new Error("Missing server credentials");

const db = createClient(PROJECT_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } }).schema("aqx");
const ORIGIN = "https://control.alqurmanix.com";
const WEBSITE_ID = "8b6d201f-8b05-4e6e-a59b-43b88f971257";
const PAGE_ID = "27b4e125-f115-4866-ae59-2c3354be1c60";
const PAGE_URL = "https://aqx-alqurmani.blogspot.com/2026/12/discount-calculator-aqx.html";

function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": ORIGIN,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "content-type",
      "Cache-Control": "no-store",
      "Vary": "Origin"
    }
  });
}
async function hash(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(v => v.toString(16).padStart(2, "0")).join("");
}
async function readCount() {
  const { count, error } = await db.from("analytics_events")
    .select("id", { count: "exact", head: true })
    .eq("page_id", PAGE_ID)
    .eq("event_type", "page_view");
  if (error) throw error;
  const { data: latest, error: latestError } = await db.from("analytics_events")
    .select("occurred_at")
    .eq("page_id", PAGE_ID)
    .eq("event_type", "page_view")
    .order("occurred_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (latestError) throw latestError;
  return { total: count ?? 0, updated_at: latest?.occurred_at ?? null };
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("Origin") ?? "";
  if (origin !== ORIGIN) return new Response("Origin not allowed", { status: 403 });
  if (req.method === "OPTIONS") return new Response("ok", {
    headers: {
      "Access-Control-Allow-Origin": ORIGIN,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "content-type",
      "Vary": "Origin"
    }
  });
  try {
    if (req.method === "GET") return reply(await readCount());
    if (req.method !== "POST") return reply({ error: "Method not allowed" }, 405);

    const body = await req.json();
    const visitorId = typeof body.visitor_id === "string" ? body.visitor_id.slice(0, 128) : "";
    const sessionId = typeof body.session_id === "string" ? body.session_id.slice(0, 128) : "";
    if (!/^[a-zA-Z0-9-]{16,128}$/.test(visitorId) || !/^[a-zA-Z0-9-]{16,128}$/.test(sessionId)) {
      return reply({ error: "Invalid visitor session" }, 400);
    }

    const quota = await db.rpc("consume_analytics_quota", { p_website_id: WEBSITE_ID });
    if (quota.error) throw quota.error;
    if (quota.data !== true) return reply({ error: "Rate limit exceeded" }, 429);

    const visitorHash = "\\x" + await hash(WEBSITE_ID + ":" + visitorId);
    const sessionHash = "\\x" + await hash(WEBSITE_ID + ":" + sessionId);
    const since = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    const { data: existing, error: lookupError } = await db.from("analytics_events")
      .select("id")
      .eq("page_id", PAGE_ID)
      .eq("event_type", "page_view")
      .eq("session_key_hash", sessionHash)
      .gte("occurred_at", since)
      .limit(1)
      .maybeSingle();
    if (lookupError) throw lookupError;

    if (!existing) {
      const ua = req.headers.get("user-agent") ?? "";
      const bot = /bot|crawler|spider|headless|lighthouse|preview/i.test(ua);
      const device = /ipad|tablet/i.test(ua) ? "tablet" : (/mobile|android|iphone/i.test(ua) ? "mobile" : "desktop");
      const { error: insertError } = await db.from("analytics_events").insert({
        website_id: WEBSITE_ID,
        page_id: PAGE_ID,
        event_type: "page_view",
        visitor_key_hash: visitorHash,
        session_key_hash: sessionHash,
        device_type: device,
        source: "aqx_discount_calculator",
        traffic_class: bot ? "suspected_bot" : "unknown",
        bot_score: bot ? 65 : 0,
        classification_reasons: bot ? ["automated_user_agent"] : ["calculator_counter_session"],
        event_metadata: { page_url: PAGE_URL, counter_source: "aqx_discount_calculator" }
      });
      if (insertError) throw insertError;
    }

    return reply({ ok: true, ...(await readCount()) });
  } catch (error) {
    console.error("aqx-discount-visitors", error);
    return reply({ error: "Visitor counter unavailable" }, 500);
  }
});