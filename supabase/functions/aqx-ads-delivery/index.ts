import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const DB_URL = Deno.env.get("SUPABASE_URL") || "";
const DB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || (() => {
  try { return JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default || ""; }
  catch { return ""; }
})();
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Max-Age": "600",
  "Cache-Control": "no-store",
  "Content-Type": "application/json; charset=utf-8"
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: cors });

function str(v: unknown, max = 1000): string {
  return typeof v === "string" ? v.slice(0, max) : "";
}
function safePageUrl(value: string): string | null {
  try {
    const u = new URL(value);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return (u.origin + u.pathname).slice(0, 2000);
  } catch { return null; }
}
function hostOf(value: string): string | null {
  try { return value ? new URL(value).hostname.toLowerCase().slice(0, 180) : null; }
  catch { return null; }
}
function validCountry(v: string | null): string | null {
  const c = (v || "").trim().toUpperCase();
  return /^[A-Z]{2}$/.test(c) && c !== "ZZ" ? c : null;
}
function getIp(req: Request): string {
  const raw = req.headers.get("cf-connecting-ip") ||
    req.headers.get("x-real-ip") ||
    (req.headers.get("x-forwarded-for") || "").split(",")[0].trim();
  return raw.slice(0, 80);
}
function isPublicIp(ip: string): boolean {
  if (!ip) return false;
  if (ip.includes(":")) {
    const v = ip.toLowerCase();
    return v !== "::1" && !v.startsWith("fc") && !v.startsWith("fd") && !v.startsWith("fe80:");
  }
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a,b] = p;
  return a !== 0 && a !== 10 && a !== 127 && a !== 169 &&
    !(a === 172 && b >= 16 && b <= 31) &&
    !(a === 192 && b === 168) && a < 224;
}
function countryName(code: string): string | null {
  try { return new Intl.DisplayNames(["en"], { type: "region" }).of(code) || null; }
  catch { return null; }
}
async function resolveCountry(ip: string) {
  if (!isPublicIp(ip)) return { code: "ZZ", name: null, region_code: null, region_name: null, city_name: null, postal_code: null, timezone: null, source: "aqx_local_geoip_unavailable" };
  const result = await rpc("aqx_geoip_lookup_server", { p_ip: ip });
  const row = Array.isArray(result.data) ? result.data[0] : result.data;
  const code = validCountry(typeof row?.country_code === "string" ? row.country_code : null) || "ZZ";
  return {
    code, name: countryName(code),
    region_code: str(row?.region_code, 80) || null,
    region_name: str(row?.region_name, 120) || null,
    city_name: str(row?.city_name, 120) || null,
    postal_code: str(row?.postal_code, 32) || null,
    timezone: str(row?.timezone, 80) || null,
    source: code === "ZZ" ? "aqx_local_geoip_no_match" : "aqx_local_geoip"
  };
}
function device(ua: string): string {
  if (/ipad|tablet/i.test(ua)) return "tablet";
  if (/mobile|iphone|android/i.test(ua)) return "mobile";
  if (/windows|macintosh|linux|x11/i.test(ua)) return "desktop";
  return "unknown";
}
function browser(ua: string): string {
  if (/edg\//i.test(ua)) return "Edge";
  if (/opr\//i.test(ua)) return "Opera";
  if (/firefox\//i.test(ua)) return "Firefox";
  if (/chrome\//i.test(ua)) return "Chrome";
  if (/safari\//i.test(ua)) return "Safari";
  return "Other";
}
function os(ua: string): string {
  if (/android/i.test(ua)) return "Android";
  if (/iphone|ipad|ios/i.test(ua)) return "iOS";
  if (/windows/i.test(ua)) return "Windows";
  if (/mac os|macintosh/i.test(ua)) return "macOS";
  if (/linux/i.test(ua)) return "Linux";
  return "Other";
}
function classify(ua: string, signals: any) {
  let score = 0;
  if (!ua || ua.length < 8) score += 30;
  if (/bot|crawler|spider|slurp|headless|phantom|selenium|playwright|puppeteer|curl|wget|python-requests|httpclient|scrapy|monitoring|uptime/i.test(ua)) score += 85;
  if (signals?.webdriver === true) score += 90;
  if (signals?.headless === true) score += 70;
  if (signals?.human_interaction === true) score -= 25;
  if (signals?.visibility_confirmed === true) score -= 10;
  score = Math.max(0, Math.min(100, score));
  return { score, kind: score >= 70 ? "bot_likely" : score <= 25 && signals?.human_interaction ? "human_likely" : "unknown" };
}
async function hmac(value: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(DB_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(sig)).map(x => x.toString(16).padStart(2, "0")).join("");
}
function b64url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function fromB64url(value: string): Uint8Array {
  const raw = atob(value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
async function signToken(payload: Record<string, unknown>): Promise<string> {
  const encoded = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  return encoded + "." + await hmac(encoded);
}
async function verifyToken(token: string): Promise<any | null> {
  if (token.length > 12000 || token.split(".").length !== 2) return null;
  const [encoded, signature] = token.split(".");
  const expected = await hmac(encoded);
  if (signature.length !== expected.length) return null;
  let diff = 0;
  for (let i = 0; i < signature.length; i++) diff |= signature.charCodeAt(i) ^ expected.charCodeAt(i);
  if (diff !== 0) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(fromB64url(encoded)));
    if (!payload || payload.exp < Date.now() || typeof payload.placement_key !== "string") return null;
    return payload;
  } catch { return null; }
}
async function rpc(name: string, body: unknown) {
  const response = await fetch(DB_URL.replace(/\/$/, "") + "/rest/v1/rpc/" + name, {
    method: "POST",
    headers: { apikey: DB_KEY, Authorization: "Bearer " + DB_KEY, "Content-Type": "application/json", "Cache-Control": "no-store" },
    body: JSON.stringify(body),
    cache: "no-store"
  });
  const raw = await response.text();
  let data: any = null;
  try { data = raw ? JSON.parse(raw) : null; } catch {}
  return { ok: response.ok, data };
}
async function record(row: Record<string, unknown>) {
  const response = await fetch(DB_URL.replace(/\/$/, "") + "/rest/v1/aqx_ad_event_log?on_conflict=event_id", {
    method: "POST",
    headers: {
      apikey: DB_KEY, Authorization: "Bearer " + DB_KEY,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates,return=minimal",
      "Cache-Control": "no-store"
    },
    body: JSON.stringify(row),
    cache: "no-store"
  });
  if (!response.ok && response.status !== 409) throw new Error("EVENT_WRITE_FAILED");
}
async function hasEvent(eventId: string): Promise<boolean> {
  const url = DB_URL.replace(/\/$/, "") + "/rest/v1/aqx_ad_event_log?select=id&event_id=eq." + encodeURIComponent(eventId) + "&limit=1";
  const response = await fetch(url, {
    headers: { apikey: DB_KEY, Authorization: "Bearer " + DB_KEY, "Cache-Control": "no-store" },
    cache: "no-store"
  });
  if (!response.ok) throw new Error("EVENT_LOOKUP_FAILED");
  const rows = await response.json();
  return Array.isArray(rows) && rows.length > 0;
}
function validImageCreative(ad: any): boolean {
  try {
    const image = new URL(str(ad.image_url, 2000));
    const destination = new URL(str(ad.click_url, 2000));
    return image.protocol === "https:" && destination.protocol === "https:" &&
      !image.username && !image.password && !destination.username && !destination.password;
  } catch { return false; }
}
function validExternalTag(ad: any): boolean {
  const code = str(ad.embed_code, 12000).trim();
  if (code.length < 10 || !/<(?:script|iframe)\b/i.test(code)) return false;
  if (/<\s*(?:object|embed|base|meta)\b/i.test(code)) return false;
  if (/(?:javascript|vbscript|data)\s*:/i.test(code)) return false;
  const attrs = code.match(/\b(?:src|href|action|formaction)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi) || [];
  for (const attr of attrs) {
    const value = attr.replace(/^[^=]+=\s*/, "").replace(/^["']|["']$/g, "").trim();
    if (!value || (!value.startsWith("https://") && !value.startsWith("//") && !value.startsWith("#") && !value.startsWith("/") && !value.startsWith("./") && !value.startsWith("../"))) return false;
  }
  return true;
}
function eventBase(token: any, ua: string, signals: any, assessedBot: any) {
  const bot = assessedBot || { score: Number(token.bot_score) || 0, kind: str(token.bot_class, 32) || "unknown" };
  return {
    placement_key: token.placement_key,
    ad_source: token.ad_source,
    ad_id: token.ad_id,
    campaign_id: token.campaign_id,
    creative_id: token.creative_id,
    static_ad_id: token.static_ad_id,
    country_code: token.country_code || "ZZ",
    country_name: token.country_name || null,
    region_code: token.region_code || null,
    region_name: token.region_name || null,
    city_name: token.city_name || null,
    postal_code: token.postal_code || null,
    timezone: token.timezone || null,
    language_code: token.language_code || null,
    device_type: token.device_type || "unknown",
    browser_family: token.browser_family || "Other",
    os_family: token.os_family || "Other",
    platform: "web",
    visitor_hash: token.visitor_hash || null,
    session_hash: token.session_hash || null,
    user_agent_hash: token.user_agent_hash || null,
    bot_class: bot.kind,
    bot_score: bot.score,
    referer_host: token.site_host || null,
    site_host: token.site_host || null,
    page_url: token.page_url || null
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return reply(405, { success: false, error: "METHOD_NOT_ALLOWED" });
  if (!DB_URL || !DB_KEY) return reply(503, { success: false, error: "AD_ENGINE_NOT_CONFIGURED" });

  try {
    const raw = await req.text();
    if (raw.length > 14000) return reply(413, { success: false, error: "REQUEST_TOO_LARGE" });
    let body: any;
    try { body = JSON.parse(raw || "{}"); } catch { return reply(400, { success: false, error: "INVALID_JSON" }); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return reply(400, { success: false, error: "INVALID_PAYLOAD" });

    const action = str(body.action, 20);
    if (action !== "serve" && action !== "track" && action !== "stats") return reply(400, { success: false, error: "UNSUPPORTED_ACTION" });
    if (action === "stats") {
      const placementKey = str(body.placement_key, 160);
      const days = Math.max(1, Math.min(365, Number(body.days) || 30));
      if (!placementKey) return reply(400, { success: false, error: "PLACEMENT_KEY_REQUIRED" });
      const statsIp = getIp(req);
      const statsUa = str(req.headers.get("user-agent"), 600);
      const statsRateKey = await hmac("stats-rate|" + (statsIp || statsUa || "unknown"));
      const statsRate = await rpc("aqx_ads_rate_limit_server", {
        p_visitor_hash: statsRateKey, p_max_requests: 60, p_window_seconds: 60
      });
      if (!statsRate.ok || statsRate.data !== true) {
        return reply(429, { success: false, error: "RATE_LIMITED", retry_after_seconds: 60 });
      }
      const fromRaw = str(body.from, 40);
      const toRaw = str(body.to, 40);
      let result;
      if (fromRaw || toRaw) {
        const fromDate = new Date(fromRaw);
        const toDate = new Date(toRaw);
        if (!fromRaw || !toRaw || !Number.isFinite(fromDate.getTime()) || !Number.isFinite(toDate.getTime()) || toDate <= fromDate) {
          return reply(400, { success: false, error: "INVALID_DATE_RANGE" });
        }
        if (toDate.getTime() - fromDate.getTime() > 366 * 24 * 60 * 60 * 1000) {
          return reply(400, { success: false, error: "DATE_RANGE_EXCEEDS_366_DAYS" });
        }
        result = await rpc("aqx_ads_public_placement_stats_range", {
          p_placement_key: placementKey,
          p_from: fromDate.toISOString(),
          p_to: toDate.toISOString()
        });
      } else {
        result = await rpc("aqx_ads_public_placement_stats", { p_placement_key: placementKey, p_days: days });
      }
      if (!result.ok || !result.data || result.data.ok !== true) {
        return reply(400, { success: false, error: result.data?.reason || "STATS_UNAVAILABLE" });
      }
      return reply(200, result.data);
    }

    const ua = str(req.headers.get("user-agent"), 600);
    const suppliedSignals = body.signals && typeof body.signals === "object" ? body.signals : {};
    const browserFetchValid = !!req.headers.get("origin") && req.headers.get("sec-fetch-mode") === "cors" && req.headers.get("sec-fetch-dest") === "empty";
    const signals = { ...suppliedSignals, browser_fetch_valid: browserFetchValid };
    let bot = { score: 0, kind: "unknown" };
    const ip = getIp(req);
    const geo = await resolveCountry(ip);
    const countryCode = geo.code;
    const language = str(body.language_code, 20) || str(req.headers.get("accept-language"), 20).split(",")[0] || "en";
    const deviceType = device(ua);
    const session = str(body.session_id, 120) || crypto.randomUUID();
    const visitor = await hmac((ip || ("no-ip:" + session)) + "|" + ua);
    const sessionHash = await hmac("session|" + session);
    const rateKey = await hmac("rate|" + (ip || ua || "unknown"));
    const rateCheck = await rpc("aqx_ads_rate_limit_server", {
      p_visitor_hash: rateKey,
      p_max_requests: 120,
      p_window_seconds: 60
    });
    if (!rateCheck.ok || rateCheck.data !== true) {
      return reply(429, { success: false, error: "RATE_LIMITED", retry_after_seconds: 60 });
    }
    const origin = req.headers.get("origin") || "";
    const originHost = hostOf(origin);
    const candidatePage = str(body.page_url, 2000) || str(req.headers.get("referer"), 2000);
    const pageUrlCandidate = safePageUrl(candidatePage);
    const pageHostCandidate = hostOf(pageUrlCandidate || "");
    const pageHost = originHost || pageHostCandidate;
    const pageUrl = pageUrlCandidate && (!originHost || pageHostCandidate === originHost)
      ? pageUrlCandidate
      : (originHost ? origin : null);

    if (action === "serve") {
      const placementKey = str(body.placement_key, 160);
      const width = Number(body.width_px);
      const height = Number(body.height_px);
      if (!placementKey || !Number.isInteger(width) || !Number.isInteger(height) ||
          width < 1 || width > 4096 || height < 1 || height > 4096) {
        return reply(400, { success: false, error: "INVALID_PLACEMENT_REQUEST" });
      }
      const requestId = crypto.randomUUID();
      const assessment = await rpc("aqx_traffic_assess_server", {
        p_request_id: requestId, p_fingerprint_hash: visitor, p_user_agent: ua,
        p_placement_key: placementKey, p_signals: { ...signals, country_code: countryCode, site_host: pageHost, device_type: deviceType }
      });
      if (!assessment.ok || !assessment.data?.traffic_class) return reply(503, { success: false, error: "TRAFFIC_ASSESSMENT_UNAVAILABLE" });
      bot = { score: Number(assessment.data.risk_score) || 0, kind: str(assessment.data.traffic_class, 32) || "unknown" };
      const selected = await rpc("aqx_ads_select_server", {
        p_request_id: requestId,
        p_placement_key: placementKey,
        p_width_px: width,
        p_height_px: height,
        p_country_code: countryCode,
        p_region_code: null,
        p_language_code: language,
        p_device_type: deviceType,
        p_platform: "web",
        p_category: str(body.category, 100) || null,
        p_visitor_hash: visitor,
        p_session_hash: sessionHash,
        p_site_host: pageHost
      });
      if (!selected.ok || !selected.data) return reply(500, { success: false, error: "AD_SELECTION_FAILED" });
      const ad = selected.data;
      const nonce = crypto.randomUUID();
      const source = ["advertiser", "aqx", "static", "advertise_here"].includes(ad.source) ? ad.source : "no_fill";
      const adId = source === "advertiser" ? (ad.creative_id || ad.ad_id || null) : (ad.ad_id || null);
      const creativeId = source === "advertiser" ? (ad.creative_id || null) : null;
      const campaignId = source === "advertiser" ? (ad.campaign_id || null) : null;
      const staticAdId = source === "static" ? adId : null;
      const baseRow = {
        event_id: source === "static" ? "static-request:" + requestId : "delivery:" + nonce + ":request",
        event_type: "ad_request",
        ad_source: source,
        delivery_token: source === "advertiser" ? (ad.delivery_token || null) : null,
        ad_id: adId,
        campaign_id: campaignId,
        creative_id: creativeId,
        static_ad_id: staticAdId,
        placement_key: placementKey,
        country_code: countryCode,
        country_name: geo.name,
        region_code: geo.region_code,
        region_name: geo.region_name,
        city_name: geo.city_name,
        postal_code: geo.postal_code,
        timezone: geo.timezone,
        language_code: language,
        device_type: deviceType,
        platform: "web",
        visitor_hash: visitor,
        session_hash: sessionHash,
        user_agent_hash: await hmac("ua|" + ua),
        bot_class: bot.kind,
        bot_score: bot.score,
        referer_host: pageHost,
        site_host: pageHost,
        page_url: pageUrl,
        event_time: new Date().toISOString(),
        metadata: {
          country_source: geo.source,
          origin,
          width_px: width,
          height_px: height,
          creative_type: ad.creative_type || "image",
          measurement_note: ad.creative_type === "html_tag"
            ? "third_party_tag_measurement_is_proxy_only"
            : "first_party_creative"
        }
      };
      if (source !== "advertiser") await record(baseRow);

      if (source === "no_fill") {
        return reply(200, {
          success: true, filled: false, placement_key: placementKey,
          geo: { country_code: countryCode, source: geo.source },
          reason: ad.reason || "no_eligible_ad"
        });
      }

      if (ad.creative_type === "html_tag") {
        if (!validExternalTag(ad)) return reply(200, { success: true, filled: false, placement_key: placementKey, reason: "external_tag_rejected" });
      } else if (!validImageCreative(ad)) {
        return reply(200, { success: true, filled: false, placement_key: placementKey, reason: "creative_url_invalid_or_insecure" });
      }

      let clickUrl = ad.click_url;
      if (source === "advertiser") {
        if (typeof ad.delivery_token !== "string" || ad.delivery_token.length < 32) {
          return reply(502, { success: false, error: "ADVERTISER_DELIVERY_TOKEN_MISSING" });
        }
        const issuedRedirect = await rpc("aqx_advertiser_issue_click_redirect_server", {
          p_delivery_token: ad.delivery_token
        });
        if (!issuedRedirect.ok || issuedRedirect.data?.success !== true ||
            typeof issuedRedirect.data?.redirect_token !== "string") {
          return reply(502, { success: false, error: "CLICK_REDIRECT_ISSUE_FAILED" });
        }
        clickUrl = "https://rtrqvxurtcefxxbuqjgf.supabase.co/functions/v1/aqx-advertiser-click-redirect?r=" +
          encodeURIComponent(issuedRedirect.data.redirect_token);
      }

      const token = await signToken({
        nonce,
        exp: Date.now() + 4 * 60 * 60 * 1000,
        placement_key: placementKey,
        ad_source: source,
        ad_id: adId,
        campaign_id: campaignId,
        creative_id: creativeId,
        static_ad_id: staticAdId,
        creative_type: ad.creative_type || "image",
        click_trackable: (ad.creative_type || "image") === "image",
        country_code: countryCode,
        country_name: geo.name,
        country_source: geo.source,
        region_code: geo.region_code,
        region_name: geo.region_name,
        city_name: geo.city_name,
        postal_code: geo.postal_code,
        timezone: geo.timezone,
        bot_class: bot.kind,
        bot_score: bot.score,
        language_code: language,
        device_type: deviceType,
        browser_family: browser(ua),
        os_family: os(ua),
        visitor_hash: visitor,
        session_hash: sessionHash,
        user_agent_hash: await hmac("ua|" + ua),
        site_host: pageHost,
        page_url: pageUrl
      });
      return reply(200, {
        success: true,
        filled: true,
        placement_key: placementKey,
        geo: { country_code: countryCode, source: geo.source },
        measurement: ad.creative_type === "html_tag"
          ? { impression: "tag_load_proxy", qualified_impression: "container_viewability_proxy", click: "provider_confirmation_required" }
          : { impression: "first_party_render", qualified_impression: "first_party_viewability", click: "first_party_click_event" },
        ad: {
          source, ad_id: adId, campaign_id: campaignId, creative_id: creativeId,
          title: ad.title, body_text: ad.body_text,
          creative_type: ad.creative_type || "image",
          embed_code: ad.creative_type === "html_tag" ? ad.embed_code : null,
          image_url: ad.image_url, click_url: clickUrl,
          call_to_action: ad.call_to_action,
          width, height
        },
        tracking_token: token
      });
    }

    const token = await verifyToken(str(body.tracking_token, 12000));
    if (!token) return reply(401, { success: false, error: "INVALID_OR_EXPIRED_TRACKING_TOKEN" });
    if (token.user_agent_hash !== await hmac("ua|" + ua)) return reply(401, { success: false, error: "TRACKING_CLIENT_MISMATCH" });
    const eventType = str(body.event_type, 40);
    if (!["impression", "qualified_impression", "click"].includes(eventType)) {
      return reply(400, { success: false, error: "INVALID_EVENT_TYPE" });
    }
    if (token.ad_source === "advertiser" && eventType === "click") {
      return reply(200, {
        success: true,
        recorded: false,
        billable: false,
        reason: "CLICK_RECORDED_BY_SERVER_REDIRECT"
      });
    }
    if (eventType === "qualified_impression") {
      const ratio = Number(body.visibility_ratio);
      const visibleMs = Number(body.visible_ms);
      if (!Number.isFinite(ratio) || ratio < 0.5 || ratio > 1 || !Number.isFinite(visibleMs) || visibleMs < 1000 || visibleMs > 300000) {
        return reply(400, { success: false, error: "VIEWABILITY_THRESHOLD_NOT_MET" });
      }
      if (token.ad_source !== "advertiser" && !await hasEvent(token.nonce + ":impression")) return reply(409, { success: false, error: "IMPRESSION_REQUIRED_FIRST" });
    }
    if (eventType === "click") {
      if (token.click_trackable !== true) return reply(409, { success: false, error: "EXTERNAL_PROVIDER_CLICK_NOT_VERIFIABLE" });
      if (token.ad_source !== "advertiser" && !await hasEvent(token.nonce + ":qualified_impression")) return reply(409, { success: false, error: "QUALIFIED_IMPRESSION_REQUIRED_FIRST" });
    }
    const visibility = Number(body.visibility_ratio);
    const visibleMs = Number(body.visible_ms);
    const ratio = Number.isFinite(visibility) ? Math.max(0, Math.min(1, visibility)) : null;
    const ms = Number.isFinite(visibleMs) ? Math.max(0, Math.min(300000, Math.floor(visibleMs))) : null;
    const measurementClass = token.creative_type === "html_tag"
      ? (eventType === "impression" ? "external_tag_load_proxy" : "external_container_viewability_proxy")
      : (eventType === "impression" ? "first_party_render" : eventType === "qualified_impression" ? "first_party_viewability" : "first_party_click");
    const trackAssessmentId = crypto.randomUUID();
    const trackAssessment = await rpc("aqx_traffic_assess_server", {
      p_request_id: trackAssessmentId, p_fingerprint_hash: token.visitor_hash || visitor,
      p_user_agent: ua, p_placement_key: token.placement_key,
      p_signals: { ...signals, country_code: token.country_code || countryCode, site_host: token.site_host || pageHost, device_type: token.device_type || deviceType, visibility_confirmed: eventType === "qualified_impression" && ratio !== null && ratio >= 0.5 && Number.isFinite(visibleMs) && visibleMs >= 1000 }
    });
    if (!trackAssessment.ok || !trackAssessment.data?.traffic_class) return reply(503, { success: false, error: "TRAFFIC_ASSESSMENT_UNAVAILABLE" });
    const eventBot = { kind: str(trackAssessment.data.traffic_class, 32) || "unknown", score: Number(trackAssessment.data.risk_score) || 0 };
    const rejectTraffic = ["bot_likely","suspicious","verified_crawler"].includes(eventBot.kind)
      || (token.ad_source === "advertiser" && ["qualified_impression","click"].includes(eventType) && eventBot.kind !== "human_likely");
    if (rejectTraffic) {
      await record({
        event_id: token.nonce + ":invalid:" + eventType,
        event_type: "invalid_event",
        ...eventBase(token, ua, signals, eventBot),
        invalid_reason: eventBot.kind === "bot_likely" ? "automated_traffic_likely" : eventBot.kind === "suspicious" ? "suspicious_traffic" : "human_likelihood_not_established",
        event_time: new Date().toISOString(),
        metadata: { rejected_event_type: eventType, traffic_class: eventBot.kind, traffic_risk_score: eventBot.score }
      });
      return reply(200, { success: true, recorded: false, billable: false, reason: "traffic_not_eligible" });
    }
    if (token.ad_source === "advertiser") {
      if (typeof token.delivery_token !== "string" || token.delivery_token.length < 32) {
        return reply(503, { success: false, error: "ADVERTISER_DELIVERY_TOKEN_MISSING" });
      }
      const billing = await rpc("aqx_advertiser_record_delivery_event_assessed_server", {
        p_delivery_token: token.delivery_token,
        p_event_type: eventType,
        p_assessment_id: trackAssessmentId
      });
      if (!billing.ok || billing.data?.accepted !== true) {
        return reply(409, { success: false, error: billing.data?.message || "ADVERTISER_EVENT_REJECTED", billable: false });
      }
      const enrichment = await rpc("aqx_ads_enrich_advertiser_event_server", {
        p_delivery_token: token.delivery_token,
        p_event_type: eventType,
        p_context: {
          bot_class: eventBot.kind,
          bot_score: eventBot.score,
          invalid_reason: null,
          browser_family: browser(ua),
          os_family: os(ua),
          platform: "web",
          site_host: token.site_host || null,
          page_url: token.page_url || null,
          user_agent_hash: token.user_agent_hash || null,
          visibility_ratio: ratio,
          visible_ms: ms,
          traffic_class: eventBot.kind,
          traffic_risk_score: eventBot.score
        }
      });
      return reply(200, { success: true, recorded: true, event_type: eventType, measurement_class: measurementClass,
        billable: billing.data.billable === true, amount: billing.data.amount || 0, traffic_class: eventBot.kind,
        enrichment: enrichment.ok ? enrichment.data : { enriched: false, pending: true } });
    }
    await record({
      event_id: token.nonce + ":" + eventType,
      event_type: eventType,
      ...eventBase(token, ua, signals, eventBot),
      invalid_reason: null,
      visibility_ratio: ratio,
      visible_ms: ms,
      event_time: new Date().toISOString(),
      metadata: {
        country_source: token.country_source || "unknown",
        measurement_class: measurementClass,
        click_confirmed_by_provider: false,
        traffic_class: eventBot.kind,
        traffic_risk_score: eventBot.score
      }
    });
    return reply(200, { success: true, recorded: true, event_type: eventType, measurement_class: measurementClass,
      billable: false, traffic_class: eventBot.kind });
  } catch (error) {
    return reply(500, { success: false, error: "AD_ENGINE_ERROR" });
  }
});