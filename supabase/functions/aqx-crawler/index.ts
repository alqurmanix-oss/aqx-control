import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const allowedOrigins = new Set([
  "https://search.alqurmanix.com",
  "https://publishers.alqurmanix.com",
  "https://analytics.alqurmanix.com",
  "http://localhost:5173",
  "http://localhost:3000"
]);
const corsFor = (origin?: string) => ({
  ...(origin && allowedOrigins.has(origin) ? {"Access-Control-Allow-Origin": origin} : {}),
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-aqx-worker-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
  "Content-Type": "application/json"
});
const json = (body: unknown, status = 200, origin?: string) =>
  new Response(JSON.stringify(body), { status, headers: corsFor(origin) });

const urlBase = Deno.env.get("SUPABASE_URL");
const secretJson = Deno.env.get("SUPABASE_SECRET_KEYS");
const legacySecret = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const serviceKey = secretJson ? JSON.parse(secretJson).default : legacySecret;
if (!urlBase || !serviceKey) throw new Error("Missing Supabase server credentials");
const db = createClient(urlBase, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } }).schema("aqx");

function isPublicIp(ip: string): boolean {
  if (ip.includes(":")) {
    const x = ip.toLowerCase();
    // Only globally routable IPv6 unicast space; reject loopback, ULA, link-local,
    // IPv4-mapped, multicast, unspecified, and documentation/special ranges.
    return x.startsWith("2") && !x.startsWith("2001:db8:") && !x.startsWith("2001:10:");
  }
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a,b] = p;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51) return false;
  if (a === 203 && b === 0) return false;
  return true;
}

async function validateTarget(raw: string): Promise<URL> {
  const u = new URL(raw);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("Only HTTP and HTTPS URLs are allowed");
  if (u.username || u.password) throw new Error("Credentials in URLs are not allowed");
  if (u.port && !["80", "443"].includes(u.port)) throw new Error("Non-standard ports are blocked");
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("Local and internal hostnames are blocked");
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":")) {
    if (!isPublicIp(host)) throw new Error("Private or reserved IP addresses are blocked");
    throw new Error("IP-literal URLs are not accepted; use a public hostname");
  }
  let records: string[] = [];
  try {
    const [a, aaaa] = await Promise.all([
      Deno.resolveDns(host, "A").catch(() => [] as string[]),
      Deno.resolveDns(host, "AAAA").catch(() => [] as string[]),
    ]);
    records = [...a, ...aaaa];
  } catch {
    throw new Error("DNS validation failed");
  }
  if (records.length === 0 || records.some(ip => !isPublicIp(ip))) {
    throw new Error("Hostname does not resolve exclusively to public IP addresses");
  }
  return u;
}

async function safeFetch(raw: string, headers: HeadersInit, maxBytes: number) {
  let current = raw;
  for (let hop = 0; hop <= 4; hop++) {
    const target = await validateTarget(current);
    const response = await fetch(target, {
      method: "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(12000),
    });
    if ([301,302,303,307,308].includes(response.status)) {
      const location = response.headers.get("location");
      if (!location) return response;
      current = new URL(location, target).toString();
      await response.body?.cancel();
      continue;
    }
    if (!response.body) return { response, body: new Uint8Array() };
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error("Response exceeded the configured size limit");
      }
      chunks.push(value);
    }
    const body = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.length; }
    return { response, body };
  }
  throw new Error("Too many redirects");
}

function robotsAllows(text: string, path: string): boolean {
  const lines = text.split(/\r?\n/).map(x => x.split("#")[0].trim());
  let active = false;
  let specific = false;
  let rules: {allow:boolean; path:string}[] = [];
  const groups: {agents:string[]; rules:{allow:boolean;path:string}[]}[] = [];
  let group: {agents:string[]; rules:{allow:boolean;path:string}} | null = null;
  for (const line of lines) {
    const i = line.indexOf(":");
    if (i < 0) continue;
    const key = line.slice(0,i).trim().toLowerCase();
    const value = line.slice(i+1).trim();
    if (key === "user-agent") {
      if (!group || group.rules.length > 0) { group = {agents:[],rules:[]}; groups.push(group); }
      group.agents.push(value.toLowerCase());
    } else if ((key === "allow" || key === "disallow") && group && value !== "") {
      group.rules.push({allow:key === "allow",path:value});
    }
  }
  const exact = groups.filter(g => g.agents.some(a => a === "aqxbot"));
  const selected = exact.length ? exact : groups.filter(g => g.agents.includes("*"));
  rules = selected.flatMap(g => g.rules);
  const matching = rules.filter(r => path.startsWith(r.path)).sort((a,b) => b.path.length-a.path.length);
  return matching.length === 0 || matching[0].allow;
}

function extractHtml(html: string, pageUrl?: string) {
  const decodeEntities = (s: string) => s
    .replace(/&#(\d+);?/g, (_, n) => { const c=Number(n); return c>0&&c<=0x10ffff?String.fromCodePoint(c):" "; })
    .replace(/&#x([0-9a-f]+);?/gi, (_, n) => { const c=parseInt(n,16); return c>0&&c<=0x10ffff?String.fromCodePoint(c):" "; })
    .replace(/&nbsp;/gi," ").replace(/&amp;/gi,"&").replace(/&quot;/gi,'"')
    .replace(/&apos;|&#39;/gi,"'").replace(/&lt;/gi,"<").replace(/&gt;/gi,">");
  const plain = (s:string) => decodeEntities(s.replace(/<[^>]*>/g," ")).replace(/\s+/g," ").trim();
  const meta = (keys:string[]) => {
    for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
      const attrs:Record<string,string>={};
      for (const a of m[0].matchAll(/([a-z:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) attrs[a[1].toLowerCase()]=a[2]??a[3]??"";
      if (keys.includes((attrs.name??attrs.property??"").toLowerCase()) && attrs.content) return plain(attrs.content).slice(0,2000);
    }
    return null;
  };
  const extractDivByClass = (classes:RegExp):string|null => {
    const openRe=/<div\b[^>]*>/gi;
    let match:RegExpExecArray|null;
    while ((match=openRe.exec(html))!==null) {
      const cls=match[0].match(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      if (!cls || !classes.test(cls[1]??cls[2]??"")) continue;
      const tagRe=/<\/?div\b[^>]*>/gi; tagRe.lastIndex=match.index;
      let depth=0, t:RegExpExecArray|null, close=-1;
      while ((t=tagRe.exec(html))!==null) {
        if (/^<\/div/i.test(t[0])) depth--;
        else if (!/\/\s*>$/.test(t[0])) depth++;
        if (depth===0) { close=tagRe.lastIndex; break; }
      }
      if (close>match.index) return html.slice(match.index,close);
    }
    return null;
  };
  const pagePath=pageUrl?new URL(pageUrl).pathname:"";
  const isBloggerListing=/\/search(?:\/|$)/i.test(pagePath);
  const heading=[...html.matchAll(/<h1\b([^>]*)>([\s\S]*?)<\/h1>/gi)]
    .map(m=>({attrs:m[1],value:plain(m[2])}))
    .find(x=>/(?:post-title|entry-title)/i.test(x.attrs))?.value
    ?? [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map(m=>plain(m[1])).find(Boolean) ?? "";
  const title=isBloggerListing?null:(heading||meta(["og:title","twitter:title"])||plain(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]??"")||null)?.slice(0,500);
  const description=meta(["description","og:description","twitter:description"]);
  const thumbnail=meta(["og:image","twitter:image","twitter:image:src"]);
  const authorMeta=meta(["author","article:author","parsely-author","sailthru.author"]);
  const authorMarkup=html.match(/<(?:a|span)[^>]*class=["'][^"']*(?:author-name|fn)[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|span)>/i)?.[1]??html.match(/<a\b[^>]*rel=["']author["'][^>]*>([\s\S]*?)<\/a>/i)?.[1]??"";
  const author=authorMeta||(plain(authorMarkup).length<=160?plain(authorMarkup):"")||null;
  const languageAttr=html.match(/<html\b[^>]*\blang=["']([^"']+)["']/i)?.[1]?.trim();
  const languageValue=(languageAttr||meta(["content-language","og:locale","dc.language","language"])||"").replace(/_/g,"-").toLowerCase();
  const language=/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(languageValue)?languageValue:(/[\u0600-\u06ff]/.test(plain(html))?"ar":null);
  const published=meta(["article:published_time","datepublished","pubdate","publish-date"])
    ?? html.match(/<time\b[^>]*datetime=["']([^"']+)["']/i)?.[1]
    ?? html.match(/<abbr\b[^>]*class=["'][^"']*published[^"']*["'][^>]*title=["']([^"']+)["']/i)?.[1]
    ?? null;
  const modified=meta(["article:modified_time","datemodified","og:updated_time"]);
  const keywords=[...new Set((meta(["keywords","news_keywords"])??"").split(/[,،|]/).map(x=>x.trim()).filter(Boolean))].slice(0,40);
  const sourceCategories:string[]=[];
  const sourceTags:string[]=[];
  const breadcrumbs:string[]=[];
  const structuredArticleBodies:string[]=[];
  const addUnique=(target:string[],value:unknown)=>{
    if(typeof value!=="string") return;
    const clean=plain(value).replace(/^[#\/]+|[\/]+$/g,"").trim().slice(0,180);
    if(clean.length>=2 && !target.some(x=>x.toLowerCase()===clean.toLowerCase())) target.push(clean);
  };
  const walkStructured=(value:unknown,depth=0)=>{
    if(depth>7 || !value || typeof value!=="object") return;
    if(Array.isArray(value)){for(const item of value.slice(0,100)) walkStructured(item,depth+1);return;}
    const obj=value as Record<string,unknown>;
    const typeValue=obj["@type"];
    const types=(Array.isArray(typeValue)?typeValue:[typeValue]).filter((x):x is string=>typeof x==="string");
    const isArticle=types.some(x=>/Article|BlogPosting|NewsArticle|Report|TechArticle/i.test(x));
    if(isArticle){
      if(typeof obj.articleBody==="string" && obj.articleBody.trim().length>80) structuredArticleBodies.push(obj.articleBody);
      const sections=obj.articleSection;
      if(typeof sections==="string") addUnique(sourceCategories,sections);
      else if(Array.isArray(sections)) sections.forEach(x=>addUnique(sourceCategories,x));
      const articleTags=obj.keywords;
      if(typeof articleTags==="string") articleTags.split(/[,،|]/).forEach(x=>addUnique(sourceTags,x));
      else if(Array.isArray(articleTags)) articleTags.forEach(x=>addUnique(sourceTags,x));
      const about=obj.about;
      if(typeof about==="string") addUnique(sourceCategories,about);
      else if(Array.isArray(about)) about.forEach(x=>addUnique(sourceCategories,typeof x==="string"?x:(x as Record<string,unknown>)?.name));
    }
    if(types.some(x=>/BreadcrumbList/i.test(x))){
      const elements=(obj.itemListElement as unknown[])??[];
      if(Array.isArray(elements)) for(const el of elements.slice(0,20)){
        const item=el as Record<string,unknown>;
        const nested=item?.item as Record<string,unknown>|undefined;
        addUnique(breadcrumbs,item?.name);
        addUnique(breadcrumbs,nested?.name);
      }
    }
    for(const [key,val] of Object.entries(obj)){
      if(["articleSection","keywords","about","itemListElement"].includes(key)) continue;
      if(val && typeof val==="object") walkStructured(val,depth+1);
    }
  };
  for(const script of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)){
    try{walkStructured(JSON.parse(script[1].trim()));}catch{/* Ignore malformed third-party JSON-LD. */}
  }
  for(const key of ["article:section","section","category","parsely-section","sailthru.tags"]){
    const value=meta([key]); if(value) value.split(/[,،|]/).forEach(x=>addUnique(sourceCategories,x));
  }
  for(const match of html.matchAll(/<a\b([^>]*href=["'][^"']*\/search\/label\/[^"']*["'][^>]*)>([\s\S]*?)<\/a>/gi)){
    addUnique(sourceCategories,match[2]);
  }
  for(const match of html.matchAll(/<a\b[^>]*rel=["'][^"']*tag[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi)){
    addUnique(sourceTags,match[1]);
  }
  // Breadcrumbs remain separate; navigation labels are not treated as article categories.
  sourceCategories.splice(30); sourceTags.splice(40); breadcrumbs.splice(20);
  const extractDivById = (ids:RegExp):string|null => {
    const openRe=/<div\b[^>]*>/gi;
    let match:RegExpExecArray|null;
    while ((match=openRe.exec(html))!==null) {
      const id=match[0].match(/\bid\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      if (!id || !ids.test(id[1]??id[2]??"")) continue;
      const tagRe=/<\/?div\b[^>]*>/gi; tagRe.lastIndex=match.index;
      let depth=0, t:RegExpExecArray|null, close=-1;
      while ((t=tagRe.exec(html))!==null) {
        if (/^<\/div/i.test(t[0])) depth--;
        else if (!/\/\s*>$/.test(t[0])) depth++;
        if (depth===0) { close=tagRe.lastIndex; break; }
      }
      if (close>match.index) return html.slice(match.index,close);
    }
    return null;
  };
  const articleBody=extractDivByClass(/(?:^|\s)(?:post-body|entry-content|post-content|article-body|post-body-container)(?:\s|$)/i)
    ?? extractDivById(/^(?:post-body|post-body-[^ ]+|article-body|entry-content)$/i)
    ?? html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[0]
    ?? html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[0]
    ?? null;
  const bodyFound=!!articleBody;
  let body=articleBody??"";
  body=body
    .replace(/<(script|style|noscript|svg|iframe|form|nav|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi," ")
    .replace(/<(?:div|section)\b[^>]*(?:class|id)=["'][^"']*(?:comment|sidebar|widget|related|share|social|advert|adsbygoogle|breadcrumb|author-box)[^"']*["'][^>]*>[\s\S]*?<\/(?:div|section)>/gi," ");
  if (body.replace(/<[^>]*>/g," ").trim().length < 80 && structuredArticleBodies.length) {
    body = '<div class="post-body">' + structuredArticleBodies.sort((x,y)=>y.length-x.length)[0] + '</div>';
  }
  const htmlParagraphCount=[...body.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].filter(m=>plain(m[1]).length>0).length;
  const text=decodeEntities(body
    .replace(/<br\b[^>]*>/gi,"\n")
    .replace(/<\/(?:p|div|section|article|h[1-6]|li|blockquote|tr)>/gi,"\n")
    .replace(/<(?:p|div|section|article|h[1-6]|li|blockquote|tr)\b[^>]*>/gi,"\n")
    .replace(/<[^>]+>/g," "))
    .split(/\r?\n/).map(x=>x.replace(/[ \t]+/g," ").trim()).filter(Boolean).join("\n")
    .slice(0,250000);
  const paragraphCount=Math.max(htmlParagraphCount,text.split(/\n+/).filter(line=>line.trim().length>20).length);
  const arabicChars=(text.match(/[\u0600-\u06ff]/g)||[]).length;
  const latinChars=(text.match(/[A-Za-z]/g)||[]).length;
  const detectedLanguage=arabicChars>Math.max(20,latinChars*1.2)?"ar":language;
  const openingText=text.slice(0,280).replace(/\s+/g," ").trim();
  const links=[...html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>/gi)].map(m=>m[1]).slice(0,100);
  const canonical=html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i)?.[1]??html.match(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical["']/i)?.[1]??null;
  const adElements=[...html.matchAll(/<(?:iframe|ins|div|section)[^>]*(?:id|class|data-ad-slot|data-aqx-ad)=[^>]*(?:ad|ads|advert|sponsor)[^>]*>/gi)].slice(0,50).map(m=>m[0].slice(0,240));
  const adScripts=[...html.matchAll(/<script[^>]+src=["'][^"']*(?:doubleclick|googlesyndication|adsbygoogle|adservice|adnxs)[^"']*["'][^>]*>/gi)].slice(0,30).map(m=>m[0].slice(0,240));
  return {title,description,thumbnail,author,language:detectedLanguage,published,modified,keywords,sourceCategories,sourceTags,breadcrumbs,links,openingText,canonical,text,isIndexable:!isBloggerListing&&text.length>=200,
    wordCount:text?text.trim().split(/\s+/).length:0,
    characterCount:text.length,
    characterCountNoSpaces:text.replace(/\s/g,"").length,
    paragraphCount,
    bodyFound,
    extractionStatus:bodyFound&&text.length>0&&paragraphCount>0?"complete":"partial",
    adInventory:{detected_elements:adElements,detected_scripts:adScripts,estimated_slots:adElements.length+adScripts.length,scan_type:"html_markup_detection"}};
}

async function seed(urlText: string) {
  const target = await validateTarget(urlText);
  const normalized = target.toString();
  const { data, error } = await db.rpc("register_seed_url", { p_url: normalized });
  if (error) throw new Error(error.message);
  return { accepted: true, normalized_url: normalized, registration: data?.[0] ?? data };
}

async function runOne() {
  const { data: messages, error: claimError } = await db.rpc("claim_crawl_message");
  if (claimError) throw new Error(claimError.message);
  const msg = Array.isArray(messages) ? messages[0] : null;
  if (!msg) return { processed: false, reason: "queue_empty" };

  const payload = msg.message ?? {};
  const jobId = payload.job_id;
  const urlId = payload.url_id;
  let websiteId = payload.website_id ?? null;
  const retryTransient = async (reason: string) => {
    const readCount = Math.max(1, Number(msg.read_ct ?? 1));
    const delaySeconds = Math.min(3600, 60 * (2 ** Math.min(readCount - 1, 6)));
    const { data, error } = await db.rpc("reschedule_crawl_message", {
      p_msg_id: msg.msg_id,
      p_job_id: jobId,
      p_delay_seconds: delaySeconds,
      p_error: reason.slice(0, 1000),
    });
    if (error) throw new Error("Unable to schedule crawl retry: " + error.message);
    const result = Array.isArray(data) ? data[0] : data;
    return { rescheduled: result?.rescheduled === true, attempts: result?.attempts ?? null, max_attempts: result?.max_attempts ?? null, retry_delay_seconds: result?.rescheduled ? delaySeconds : null };
  };
  try {
    const { data: urlRow, error: urlError } = await db.from("urls").select("id,url,host,website_id").eq("id",urlId).single();
    if (urlError || !urlRow) throw new Error("Queued URL record was not found");
    websiteId = websiteId ?? urlRow.website_id;
    if (!websiteId) throw new Error("Queued URL has no website_id");
    await db.from("crawl_jobs").update({status:"running",started_at:new Date().toISOString(),worker_id:"aqx-edge-worker",lease_expires_at:new Date(Date.now()+60000).toISOString()}).eq("id",jobId);

    const target = await validateTarget(urlRow.url);
    const robotsUrl = new URL("/robots.txt", target.origin).toString();
    let robotsText = "";
    let robotsStatus = 0;
    let allowed = false;
    const { data: cachedRobots, error: cacheReadError } = await db.from("robots_cache")
      .select("http_status,body,crawl_allowed,expires_at")
      .eq("website_id", websiteId).eq("robots_url", robotsUrl)
      .gt("expires_at", new Date().toISOString()).maybeSingle();
    if (cacheReadError) throw new Error("Unable to read robots cache: " + cacheReadError.message);
    if (cachedRobots) {
      robotsStatus = cachedRobots.http_status ?? 0;
      robotsText = cachedRobots.body ?? "";
      allowed = cachedRobots.crawl_allowed === true;
    } else {
      try {
        const robots = await safeFetch(robotsUrl, {"User-Agent":"AQXBot/1.0 (+https://alqurmanix.com/bot)"}, 256000);
        robotsStatus = robots.response.status;
        if (robotsStatus === 200) robotsText = new TextDecoder().decode(robots.body);
        if (robotsStatus >= 500 || robotsStatus === 429) throw new Error("Robots server temporarily unavailable");
        if (robotsStatus === 401 || robotsStatus === 403) throw new Error("Robots policy denies crawling");
        allowed = robotsAllows(robotsText, target.pathname + target.search);
        const { error: cacheWriteError } = await db.from("robots_cache").upsert({
          website_id:websiteId,robots_url:robotsUrl,fetched_at:new Date().toISOString(),
          expires_at:new Date(Date.now()+3600000).toISOString(),http_status:robotsStatus,body:robotsText,
          crawl_allowed:allowed,parsed_rules:{checked:true,user_agent:"AQXBot/1.0"}
        },{onConflict:"website_id,robots_url"});
        if (cacheWriteError) throw new Error("Unable to store robots cache: " + cacheWriteError.message);
      } catch (e) {
        if (e instanceof Error && e.message.includes("denies crawling")) throw e;
        throw new Error("Unable to verify robots.txt; crawl deferred: " + String(e));
      }
    }
    if (!allowed) throw new Error("Blocked by robots.txt");
    const fetched = await safeFetch(urlRow.url, {"User-Agent":"AQXBot/1.0 (+https://aqx.example/bot)","Accept":"text/html,application/xhtml+xml;q=0.9,*/*;q=0.1"}, 2000000);
    const status = fetched.response.status;
    const contentType = fetched.response.headers.get("content-type") ?? "";
    const now = new Date().toISOString();
    await db.from("crawl_results").insert({job_id:jobId,url_id:urlId,fetched_at:now,http_status:status,mime_type:contentType,response_bytes:fetched.body.length});
    if (status === 429 || status >= 500) {
      const retry = await retryTransient("HTTP " + status + " from origin");
      return {processed:true,url:urlRow.url,http_status:status,stored:false,reason:"transient_http_failure",...retry};
    }
    if (!fetched.response.ok || !(contentType.includes("text/html") || contentType.includes("application/xhtml+xml"))) {
      await db.from("urls").update({crawl_status:status===404?"not_found":"failed",http_status:status,last_seen_at:now}).eq("id",urlId);
      await db.from("crawl_jobs").update({status:"succeeded",finished_at:now,lease_expires_at:null}).eq("id",jobId);
      await db.rpc("archive_crawl_message",{p_msg_id:msg.msg_id});
      return {processed:true,url:urlRow.url,http_status:status,stored:false,reason:"non_html_or_http_error"};
    }

    const html = new TextDecoder().decode(fetched.body);

    // Blogger label pages are taxonomy indexes, not articles. Read their
    // dedicated public label feed and enqueue only the actual post URLs.
    const labelMatch = target.pathname.match(/^\/search\/label\/([^/]+)\/?$/i);
    if (labelMatch && /blogspot\.com$/i.test(target.hostname)) {
      let label = labelMatch[1];
      try { label = decodeURIComponent(label.replace(/\+/g, "%20")); } catch { /* Keep the URL segment as-is. */ }
      const feedUrl = new URL("/feeds/posts/default/-/" + encodeURIComponent(label), target.origin);
      feedUrl.searchParams.set("alt", "rss");
      feedUrl.searchParams.set("max-results", "100");
      let feedStatus = 0;
      let feedPosts = 0;
      let queuedPosts = 0;
      let feedError: string | null = null;
      if (!robotsAllows(robotsText, feedUrl.pathname + feedUrl.search)) {
        feedError = "label_feed_disallowed_by_robots";
      } else {
        try {
          const feed = await safeFetch(feedUrl.toString(), {
            "User-Agent":"AQXBot/1.0 (+https://alqurmanix.com/bot)",
            "Accept":"application/rss+xml,application/xml,text/xml,*/*;q=0.5"
          }, 4000000);
          feedStatus = feed.response.status;
          if (feedStatus === 429 || feedStatus >= 500) {
            const retry = await retryTransient("Blogger label feed HTTP " + feedStatus);
            return {processed:true,url:urlRow.url,http_status:status,stored:false,reason:"label_feed_transient_failure",...retry};
          }
          if (feedStatus === 200) {
            const xml = new TextDecoder().decode(feed.body);
            const items = [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)];
            const cleanXmlText = (value: string) => value
              .replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/i, "$1")
              .replace(/&lt;/gi,"<").replace(/&gt;/gi,">").replace(/&quot;/gi,'"')
              .replace(/&#39;|&apos;/gi,"'").replace(/&amp;/gi,"&")
              .replace(/<[^>]*>/g," ").replace(/\s+/g," ").trim();
            for (const item of items) {
              const itemXml = item[1];
              const rawLink = itemXml.match(/<link[^>]*>\s*([\s\S]*?)\s*<\/link>/i)?.[1]?.trim();
              if (!rawLink) continue;
              let postUrl: URL;
              try { postUrl = new URL(cleanXmlText(rawLink), target.origin); } catch { continue; }
              if (!["http:","https:"].includes(postUrl.protocol) || postUrl.hostname.toLowerCase() !== target.hostname.toLowerCase()) continue;
              if (/\/search(?:\/|$)|\/feeds\//i.test(postUrl.pathname)) continue;
              const canonicalPostUrl = postUrl.toString();
              const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalPostUrl));
              const hash = [...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,"0")).join("");
              const {data: inserted,error: insertError} = await db.from("urls").upsert({
                website_id:websiteId,url:canonicalPostUrl,normalized_url:canonicalPostUrl,url_hash:"\\x"+hash,
                host:postUrl.hostname,path:postUrl.pathname,query_string:postUrl.search||null,
                discovered_from_url_id:urlId,crawl_status:"queued",page_type:"article",
                page_role:"content",classification_source:"blogger_label_feed",is_displayable:true
              },{onConflict:"url",ignoreDuplicates:true}).select("id").maybeSingle();
              if (insertError) continue;
              let postId = inserted?.id ?? null;
              if (!postId) {
                const {data: existingPost,error: existingPostError}=await db.from("urls").select("id").eq("url",canonicalPostUrl).maybeSingle();
                if (existingPostError || !existingPost) continue;
                postId = existingPost.id;
              }
              const {error: classifyPostError} = await db.from("urls").update({
                page_type:"article",page_role:"content",classification_source:"blogger_label_feed",is_displayable:true
              }).eq("id",postId);
              if (classifyPostError) console.warn("Blogger feed article classification failed",classifyPostError.message);
              const itemTitle = cleanXmlText(itemXml.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
              const {error: relationError} = await db.from("url_relationships").upsert({
                source_url_id:urlId,target_url_id:postId,relation_type:"category_member",anchor_text:itemTitle || label
              },{onConflict:"source_url_id,target_url_id,relation_type",ignoreDuplicates:true});
              if (relationError) console.warn("Blogger category relationship failed",relationError.message);
              const {error: enqueueError} = await db.rpc("enqueue_crawl_job",{p_url_id:postId,p_priority:7});
              if (!enqueueError) queuedPosts++;
              feedPosts++;
            }
          } else {
            feedError = "label_feed_http_" + feedStatus;
          }
        } catch (e) {
          feedError = String(e).slice(0,250);
        }
      }
      const categoryNow = new Date().toISOString();
      const {error: categoryUpdateError} = await db.from("urls").update({
        page_type:"category",page_role:"taxonomy",is_displayable:false,
        classification_source:"blogger_label_feed",crawl_status:"fetched",
        http_status:status,last_seen_at:categoryNow,
        metadata:{aqx_category_label:label,aqx_category_feed_url:feedUrl.toString(),
          aqx_category_feed_status:feedStatus,aqx_category_posts_found:feedPosts,
          aqx_category_posts_queued:queuedPosts,aqx_category_feed_error:feedError}
      }).eq("id",urlId);
      if (categoryUpdateError) throw new Error("Unable to store Blogger category metadata: " + categoryUpdateError.message);
      await db.from("crawl_jobs").update({status:"succeeded",finished_at:categoryNow,lease_expires_at:null}).eq("id",jobId);
      await db.rpc("archive_crawl_message",{p_msg_id:msg.msg_id});
      return {processed:true,url:urlRow.url,page_type:"category",category:label,feed_url:feedUrl.toString(),
        feed_http_status:feedStatus,posts_found:feedPosts,posts_queued:queuedPosts,feed_error:feedError};
    }

    let extracted = extractHtml(html, urlRow.url);

    // Blogger fallback: some themes return a valid post page while the main body
    // selector is hidden/renamed. Use the public RSS content:encoded for that post.
    if (extracted.wordCount < 20 && /blogspot\.com$/i.test(target.hostname)) {
      try {
        // Blogger mobile rendering often exposes the post body when custom desktop themes do not.
        const mobileUrl = new URL(urlRow.url);
        mobileUrl.searchParams.set("m","1");
        const mobile = await safeFetch(mobileUrl.toString(), {
          "User-Agent":"Mozilla/5.0 (compatible; AQXBot/1.0; +https://alqurmanix.com/bot)",
          "Accept":"text/html,application/xhtml+xml;q=0.9,*/*;q=0.1"
        }, 2000000);
        if (mobile.response.status === 200) {
          const mobileHtml = new TextDecoder().decode(mobile.body);
          const mobileExtracted = extractHtml(mobileHtml,urlRow.url);
          if (mobileExtracted.wordCount > extracted.wordCount) extracted = mobileExtracted;
        }
        const feedUrl = new URL("/feeds/posts/default?alt=rss&max-results=100", target.origin).toString();
        const feed = await safeFetch(feedUrl, {
          "User-Agent":"AQXBot/1.0 (+https://alqurmanix.com/bot)",
          "Accept":"application/rss+xml,application/xml,text/xml,*/*;q=0.5"
        }, 4000000);
        if (feed.response.status === 200) {
          const xml = new TextDecoder().decode(feed.body);
          const wanted = new URL(urlRow.url);
          const items = [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)];
          for (const item of items) {
            const itemXml = item[1];
            const link = itemXml.match(/<link[^>]*>\s*([\s\S]*?)\s*<\/link>/i)?.[1]?.trim();
            if (!link) continue;
            let samePost = false;
            try {
              const candidate = new URL(link, target.origin);
              samePost = candidate.hostname.toLowerCase() === wanted.hostname.toLowerCase()
                && candidate.pathname.replace(/\/+$/,"") === wanted.pathname.replace(/\/+$/,"");
            } catch {}
            if (!samePost) continue;
            const encoded = itemXml.match(/<content:encoded\b[^>]*>([\s\S]*?)<\/content:encoded>/i)?.[1]
              ?? itemXml.match(/<description\b[^>]*>([\s\S]*?)<\/description>/i)?.[1]
              ?? "";
            const content = encoded.replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/i,"$1")
              .replace(/&lt;/gi,"<").replace(/&gt;/gi,">").replace(/&quot;/gi,'"')
              .replace(/&#39;|&apos;/gi,"'").replace(/&amp;/gi,"&");
            if (content.replace(/<[^>]*>/g," ").trim().length < 80) continue;
            const rssExtracted = extractHtml('<html><body><div class="post-body entry-content">'+content+'</div></body></html>',urlRow.url);
            if (rssExtracted.wordCount > extracted.wordCount) {
              extracted = {
                ...extracted,
                text:rssExtracted.text,
                openingText:rssExtracted.openingText,
                wordCount:rssExtracted.wordCount,
                characterCount:rssExtracted.characterCount,
                characterCountNoSpaces:rssExtracted.characterCountNoSpaces,
                paragraphCount:rssExtracted.paragraphCount,
                bodyFound:rssExtracted.bodyFound,
                extractionStatus:rssExtracted.extractionStatus,
                isIndexable:rssExtracted.isIndexable,
                links:[...new Set([...extracted.links,...rssExtracted.links])]
              };
            }
            break;
          }
        }
      } catch (fallbackError) {
        console.warn("Blogger RSS content fallback failed",String(fallbackError).slice(0,250));
      }
    }
    const fingerprint = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(extracted.text));
    const fingerprintHex = [...new Uint8Array(fingerprint)].map(b=>b.toString(16).padStart(2,"0")).join("");
    const {data: existingPage}=await db.from("pages").select("author_name,published_at,modified_at,language_code").eq("url_id",urlId).maybeSingle();
    const { data: page, error: pageError } = await db.from("pages").upsert({
      url_id:urlId,title:extracted.title || null,description:extracted.description,extracted_text:extracted.text,is_indexable:extracted.isIndexable,
      thumbnail_url:extracted.thumbnail,opening_text:extracted.openingText,keywords:extracted.keywords,
      structured_data:{aqx_ad_inventory:extracted.adInventory,aqx_source_categories:extracted.sourceCategories??[],aqx_source_tags:extracted.sourceTags??[],aqx_breadcrumbs:extracted.breadcrumbs??[]},
      reading_time_minutes:Math.max(1,Math.ceil((extracted.wordCount||0)/200)),
      word_count:extracted.wordCount,character_count:extracted.characterCount,
      character_count_no_spaces:extracted.characterCountNoSpaces,paragraph_count:extracted.paragraphCount,
      author_name:extracted.author ?? existingPage?.author_name ?? null,language_code:extracted.language ?? existingPage?.language_code ?? null,
      published_at:extracted.published && !Number.isNaN(Date.parse(extracted.published)) ? new Date(extracted.published).toISOString() : existingPage?.published_at ?? null,
      modified_at:extracted.modified && !Number.isNaN(Date.parse(extracted.modified)) ? new Date(extracted.modified).toISOString() : existingPage?.modified_at ?? null,
      canonical_url:extracted.canonical ? new URL(extracted.canonical,urlRow.url).toString() : urlRow.url,
      content_fingerprint:"\\x" + fingerprintHex,
      extraction_status:extracted.extractionStatus,fetched_at:now,updated_at:now
    },{onConflict:"url_id"}).select("id,word_count").single();
    if (pageError) throw new Error(pageError.message);

    await db.from("urls").update({canonical_url: extracted.canonical ? new URL(extracted.canonical,urlRow.url).toString() : urlRow.url}).eq("id",urlId);
    const {data: taxonomyClassification, error: taxonomyClassificationError} = await db.rpc("classify_page_taxonomy",{p_page_id:page.id});
    if (taxonomyClassificationError) console.warn("AQX taxonomy classification failed",taxonomyClassificationError.message);
    const {data: pageIdentity, error: pageIdentityError} = await db.rpc("register_page_identity",{p_page_id:page.id});
    if (pageIdentityError) console.warn("AQX page identity registration failed",pageIdentityError.message);
    const {data: similarityScan, error: similarityScanError} = await db.rpc("detect_similar_page_candidates",{p_page_id:page.id});
    if (similarityScanError) console.warn("AQX similarity scan failed",similarityScanError.message);

    await db.from("urls").update({crawl_status:"fetched",http_status:status,content_type:contentType,last_seen_at:now}).eq("id",urlId);
    await db.from("crawl_jobs").update({status:"succeeded",finished_at:now,lease_expires_at:null}).eq("id",jobId);
    await db.from("content_versions").upsert({page_id:page.id,content_fingerprint:"\\x" + fingerprintHex,title:extracted.title || null,extracted_text:extracted.text,captured_at:now},{onConflict:"page_id,content_fingerprint"});

    let discovered = 0;
    for (const href of extracted.links) {
      if (discovered >= 15) break;
      try {
        const linked = new URL(href,urlRow.url);
        if (!["http:","https:"].includes(linked.protocol) || linked.hostname.toLowerCase() !== target.hostname.toLowerCase()) continue;
        const clean = linked.toString();
        const h = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(clean));
        const { data: linkUrl, error: linkError } = await db.from("urls").upsert({
          website_id:websiteId,url:clean,normalized_url:clean,url_hash:"\\x" + [...new Uint8Array(h)].map(b=>b.toString(16).padStart(2,"0")).join(""),
          host:linked.hostname,path:linked.pathname,query_string:linked.search || null,discovered_from_url_id:urlId,crawl_status:"queued"
        },{onConflict:"url",ignoreDuplicates:true}).select("id").maybeSingle();
        if (linkError) continue;
        let linkUrlId = linkUrl?.id ?? null;
        if (!linkUrlId) {
          const {data: existingLink, error: existingLinkError} = await db.from("urls").select("id").eq("url",clean).maybeSingle();
          if (existingLinkError || !existingLink) continue;
          linkUrlId = existingLink.id;
        }
        await db.from("url_relationships").upsert({source_url_id:urlId,target_url_id:linkUrlId,relation_type:"link"},{onConflict:"source_url_id,target_url_id,relation_type",ignoreDuplicates:true});
        const {error: enqueueError} = await db.rpc("enqueue_crawl_job",{p_url_id:linkUrlId,p_priority:4});
        if (!enqueueError) discovered++;
      } catch { /* Ignore malformed links; never follow them blindly. */ }
    }
    await db.rpc("archive_crawl_message",{p_msg_id:msg.msg_id});
    const sitemapDiscovery = target.pathname === "/" ? await discoverSitemapUrls(websiteId,urlRow.url,robotsText,100) : {sitemaps_checked:0,sitemap_urls_found:0,sitemap_urls_queued:0};
    return {processed:true,url:urlRow.url,http_status:status,title:extracted.title,words:page.word_count,discovered_same_host_links:discovered,sitemap_discovery:sitemapDiscovery,fingerprint:fingerprintHex,taxonomy_classification:taxonomyClassification??null,taxonomy_error:taxonomyClassificationError?.message??null,page_identity:pageIdentity??null,identity_error:pageIdentityError?.message??null,similarity_scan:similarityScan??null,similarity_error:similarityScanError?.message??null};
  } catch (e) {
    const errorText = String(e);
    if (errorText.includes("temporarily unavailable") || errorText.includes("crawl deferred") || errorText.toLowerCase().includes("fetch failed") || errorText.toLowerCase().includes("network") || errorText.toLowerCase().includes("timeout") || errorText.toLowerCase().includes("timed out") || errorText.toLowerCase().includes("connection reset")) {
      try {
        const retry = await retryTransient(errorText);
        return {processed:true,failed:false,deferred:true,error:errorText.slice(0,500),job_id:jobId,...retry};
      } catch (retryError) {
        return {processed:true,failed:false,deferred:true,error:errorText.slice(0,500),retry_schedule_error:String(retryError).slice(0,300),job_id:jobId};
      }
    }
    const now = new Date().toISOString();
    await db.from("crawl_jobs").update({status:"failed",finished_at:now,error_message:errorText.slice(0,1000),lease_expires_at:null}).eq("id",jobId);
    await db.from("urls").update({crawl_status:"failed"}).eq("id",urlId);
    await db.rpc("archive_crawl_message",{p_msg_id:msg.msg_id});
    return {processed:true,failed:true,error:errorText.slice(0,500),job_id:jobId};
  }
}


async function discoverSubdomains() {
  const root = "alqurmanix.com";
  const candidates = new Map<string,Set<string>>();
  const add = (raw: string, source: string) => {
    for (const part of raw.split(/[\r\n, ]+/)) {
      let token = part.trim();
      if (/^https?:\/\//i.test(token)) { try { token = new URL(token).hostname; } catch {} }
      const host = token.toLowerCase().replace(/^\*\./,"").replace(/\.$/,"");
      if (host === root || !host.endsWith("." + root) || host.includes("*")) continue;
      if (!/^[a-z0-9.-]+$/.test(host) || host.includes("..")) continue;
      if (!candidates.has(host)) candidates.set(host,new Set());
      candidates.get(host)!.add(source);
    }
  };
  const sources: {name:string,url:string,parse:(x:any)=>string[],text?:boolean}[] = [
    {
      name:"crt.sh",
      url:"https://crt.sh/?q=%25.alqurmanix.com&output=json",
      parse:(x:any)=>Array.isArray(x)?x.flatMap((r:any)=>[r.name_value??"",r.common_name??""]):[]
    },
    {
      name:"certspotter",
      url:"https://api.certspotter.com/v1/issuances?domain=alqurmanix.com&include_subdomains=true&expand=dns_names",
      parse:(x:any)=>Array.isArray(x)?x.flatMap((r:any)=>Array.isArray(r.dns_names)?r.dns_names:[]):[]
    },
    {
      name:"threatminer",
      url:"https://api.threatminer.org/v2/domain.php?q=alqurmanix.com&rt=5",
      parse:(x:any)=>Array.isArray(x?.results)?x.results:[],
    },
    {
      name:"alienvault_otx",
      url:"https://otx.alienvault.com/api/v1/indicators/domain/alqurmanix.com/passive_dns",
      parse:(x:any)=>Array.isArray(x?.passive_dns)?x.passive_dns.flatMap((r:any)=>[r.hostname??""]):[],
    },
    {
      name:"hackertarget",
      url:"https://api.hackertarget.com/hostsearch/?q=alqurmanix.com",
      text:true,
      parse:(x:any)=>String(x).split(/\r?\n/).filter((line:string)=>line.includes(",")).map((line:string)=>line.split(",")[0]),
    },
    {
      name:"urlscan",
      url:"https://urlscan.io/api/v1/search/?q=domain:alqurmanix.com&size=100",
      parse:(x:any)=>Array.isArray(x?.results)?x.results.flatMap((r:any)=>[r.page?.domain??"",r.task?.domain??"",r.page?.url??""]):[],
    },
    {
      name:"buffer_over",
      url:"https://dns.bufferover.run/dns?q=.alqurmanix.com",
      parse:(x:any)=>[...(Array.isArray(x?.FDNS_A)?x.FDNS_A:[]),...(Array.isArray(x?.RDNS)?x.RDNS:[])].map((v:any)=>String(v).split(",").slice(1).join(",")),
    },
    {
      name:"anubis",
      url:"https://jldc.me/anubis/subdomains/alqurmanix.com",
      parse:(x:any)=>Array.isArray(x)?x:(Array.isArray(x?.subdomains)?x.subdomains:[]),
    },
    {
      name:"rapid_dns",
      url:"https://rapiddns.io/subdomain/alqurmanix.com?full=1",
      text:true,
      parse:(x:any)=>String(x).match(/[a-z0-9.-]+\\.alqurmanix\\.com/gi)??[],
    },
    {
      name:"wayback_cdx",
      url:"https://web.archive.org/cdx/search/cdx?url=*.alqurmanix.com/*&output=json&fl=original&collapse=urlkey&filter=statuscode:200",
      text:true,
      parse:(x:any)=>String(x).split(/\r?\n/).slice(1).map((line:string)=>line.replace(/^\\[\"']?|[\"']?\\]$/g,"")),
    }
  ];
  const sourceResults:any[] = [];
  await Promise.all(sources.map(async source => {
    try {
      const response = await fetch(source.url,{headers:{"Accept":source.text?"text/plain,application/json":"application/json","User-Agent":"AQX-Subdomain-Discovery/1.0"},signal:AbortSignal.timeout(15000)});
      if (!response.ok) throw new Error("HTTP "+response.status);
      const body = await response.text();
      const data = source.text ? body : JSON.parse(body);
      const names = source.parse(data);
      for (const name of names) add(name,source.name);
      sourceResults.push({source:source.name,status:"ok",names_received:names.length});
    } catch (e) {
      sourceResults.push({source:source.name,status:"unavailable",error:String(e).slice(0,180)});
    }
  }));
  // Previously observed names are candidates only; current DNS validation is still mandatory.
  add("fr.alqurmanix.com","historical_public_scan_2026-10-24");
  add("id.alqurmanix.com","historical_public_scan_2026-10-24");
  // Bounded DNS-only wordlist check. A random-label wildcard test runs first to avoid false positives.
  const labels = [
    "api","app","auth","account","accounts","login","admin","dashboard","panel","console","portal",
    "web","search","publish","publishers","analytics","stats","data","cdn","static","assets","img",
    "images","media","files","upload","downloads","docs","help","support","status","blog","news",
    "shop","store","products","services","links","link","short","shortlink","go","url","redirect",
    "track","tracking","pixel","ads","ad","marketing","mail","email","dev","test","staging","beta",
    "demo","sandbox","preview","mobile","m","en","ar","fr","es","de","ru","tr","pt","it","id",
    "wallet","cash","earn","pay","payment","payments","billing","community","forum","social",
    "profile","profiles","favorites","saved","bookmarks","academy","learn","education","courses",
    "video","videos","live","stream","events","gateway","edge","worker","crawler","bot","robots",
    "sitemap","server","monitor","monitoring","logs","metrics","security","verify","verification",
    "domain","domains","sites","websites","publisher","submit","webmaster","food","food-aqx",
    "aqx-food","q-food","tech","digital","ramadan","rwaq","hub","control","favorites","cash",
    "finance","newsroom","press","media-kit","images-cdn","cdn1","api-v1","api-v2","accounting"
  ];
  const wildcardName = "aqx-wildcard-check-" + crypto.randomUUID().replace(/-/g,"").slice(0,12) + "." + root;
  let wildcardDns = false;
  try {
    const [wa,waaaa] = await Promise.all([
      Deno.resolveDns(wildcardName,"A").catch(()=>[] as string[]),
      Deno.resolveDns(wildcardName,"AAAA").catch(()=>[] as string[])
    ]);
    wildcardDns = wa.length + waaaa.length > 0;
  } catch {}
  if (wildcardDns) {
    sourceResults.push({source:"bounded_dns_wordlist",status:"skipped_wildcard_dns",labels_tested:0});
  } else {
    let resolvedWordlist = 0;
    for (let i=0;i<labels.length;i+=8) {
      const batch = labels.slice(i,i+8);
      await Promise.all(batch.map(async label=>{
        const host = label + "." + root;
        try {
          const [a,aaaa] = await Promise.all([
            Deno.resolveDns(host,"A").catch(()=>[] as string[]),
            Deno.resolveDns(host,"AAAA").catch(()=>[] as string[])
          ]);
          const records = [...a,...aaaa];
          if (records.length && records.every(isPublicIp)) {
            add(host,"bounded_dns_wordlist");
            resolvedWordlist++;
          }
        } catch {}
      }));
    }
    sourceResults.push({source:"bounded_dns_wordlist",status:"ok",labels_tested:labels.length,resolved_candidates:resolvedWordlist,wildcard_dns:false});
  }

  const {data: existingDomains,error: existingError} = await db.from("domains").select("hostname");
  if (existingError) throw new Error("Unable to read existing domains: "+existingError.message);
  const existing = new Set((existingDomains??[]).map((d:any)=>String(d.hostname).toLowerCase()));
  const all = [...candidates.entries()].filter(([host])=>!existing.has(host)).slice(0,120);
  const validated:any[] = [];
  const rejected:any[] = [];
  for (let i=0;i<all.length;i+=4) {
    const batch = all.slice(i,i+4);
    const results = await Promise.all(batch.map(async ([host,provenance])=>{
      try {
        await validateTarget("https://"+host+"/");
        const {data,error} = await db.rpc("register_seed_url",{p_url:"https://"+host+"/"});
        if (error) throw new Error(error.message);
        await db.from("domains").update({verification_method:"certificate_transparency_dns"}).eq("hostname",host);
        return {host,source:[...provenance],dns_validated:true,seeded:true,registration:data?.[0]??data};
      } catch(e) {
        return {host,source:[...provenance],dns_validated:false,seeded:false,error:String(e).slice(0,180)};
      }
    }));
    for (const item of results) (item.seeded?validated:rejected).push(item);
  }
  return {
    root_domain:root,
    discovery_mode:"passive_certificate_transparency_plus_dns_validation",
    source_results:sourceResults,
    candidate_count:candidates.size,
    already_registered:existing.size,
    dns_validated_and_seeded:validated.length,
    rejected_or_unresolvable:rejected.length,
    seeded_hosts:validated,
    rejected_hosts:rejected.slice(0,30)
  };
}

function fetchedRobotsUrl(url: string) { return url; }


async function discoverSitemapUrls(websiteId: string, pageUrl: string, robotsText: string, maxUrls = 100) {
  const page = new URL(pageUrl);
  const candidates = new Set<string>([
    new URL("/sitemap.xml", page.origin).toString(),
    new URL("/feeds/posts/default?alt=rss", page.origin).toString(),
  ]);
  for (const line of robotsText.split(/\r?\n/)) {
    const match = line.match(/^\s*sitemap\s*:\s*(https?:\/\/\S+)/i);
    if (match) candidates.add(match[1].trim());
  }
  const seen = new Set<string>();
  const found = new Set<string>();
  const queue = [...candidates].slice(0,5);
  let checked = 0;
  while (queue.length && checked < 5 && found.size < maxUrls) {
    const sitemapUrl = queue.shift()!;
    if (seen.has(sitemapUrl)) continue;
    seen.add(sitemapUrl);
    try {
      const target = await validateTarget(sitemapUrl);
      if (target.hostname.toLowerCase() !== page.hostname.toLowerCase()) continue;
      const res = await safeFetch(sitemapUrl, {"User-Agent":"AQXBot/1.0 (+https://alqurmanix.com/bot)","Accept":"application/xml,text/xml,*/*;q=0.5"}, 2000000);
      checked++;
      const status = res.response.status;
      const xml = status === 200 ? new TextDecoder().decode(res.body) : "";
      const isIndex = /<sitemapindex[\s>]/i.test(xml);
      const isAtom = /<feed[\s>]/i.test(xml);
      const isRss = /<rss[\s>]/i.test(xml);
      await db.from("sitemap_sources").upsert({
        website_id:websiteId,sitemap_url:sitemapUrl,source_type:isIndex?"sitemap_index":isAtom?"atom":isRss?"rss":"sitemap",
        last_fetched_at:new Date().toISOString(),status:status===200?"active":"failed",
        metadata:{http_status:status,bytes:res.body.length}
      },{onConflict:"website_id,sitemap_url"});
      if (status !== 200 || !xml) continue;
      const locs = [...xml.matchAll(/<loc[^>]*>\s*([\s\S]*?)\s*<\/loc>/gi)].map(m=>m[1].trim().replace(/&amp;/g,"&"));
      const rssPostLinks = isRss
        ? [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)]
            .map(m => m[1].match(/<link[^>]*>\s*([\s\S]*?)\s*<\/link>/i)?.[1]?.trim())
            .filter((x): x is string => Boolean(x))
        : [];
      const atomPostLinks = isAtom
        ? [...xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)].flatMap(m =>
            [...m[1].matchAll(/<link\b([^>]*)\/?\s*>/gi)]
              .filter(x => !/rel=["']self["']/i.test(x[1]))
              .map(x => x[1].match(/href=["']([^"']+)["']/i)?.[1])
              .filter((x): x is string => Boolean(x))
          )
        : [];
      for (const loc of [...locs, ...rssPostLinks, ...atomPostLinks]) {
        if (isIndex) {
          if (queue.length < 5 && !seen.has(loc)) queue.push(loc);
        } else {
          try {
            const u = new URL(loc, sitemapUrl);
            if (["http:","https:"].includes(u.protocol) && u.hostname.toLowerCase()===page.hostname.toLowerCase()) found.add(u.toString());
          } catch {}
        }
      }
      if (isAtom || isRss) {
        const tags = [...xml.matchAll(/<link\b[^>]*>/gi)].map(m=>m[0]);
        for (const tag of tags) {
          const rel = tag.match(/\brel=["']([^"']+)["']/i)?.[1]?.toLowerCase();
          const type = tag.match(/\btype=["']([^"']+)["']/i)?.[1]?.toLowerCase() ?? "";
          const href = tag.match(/\bhref=["']([^"']+)["']/i)?.[1]?.replace(/&amp;/g,"&");
          if (href && rel === "alternate" && (!type || type.includes("text/html"))) {
            try {
              const u = new URL(href);
              if (["http:","https:"].includes(u.protocol) && u.hostname.toLowerCase()===page.hostname.toLowerCase()) found.add(u.toString());
            } catch {}
          }
        }
      }
    } catch {}
  }
  let queued = 0;
  for (const rawUrl of found) {
    if (rawUrl===pageUrl || queued>=maxUrls) continue;
    try {
      const u = await validateTarget(rawUrl);
      const digest = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(u.toString()));
      const hex = [...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,"0")).join("");
      const {data: inserted,error: insertError} = await db.from("urls").upsert({
        website_id:websiteId,url:u.toString(),normalized_url:u.toString(),url_hash:"\\x"+hex,
        host:u.hostname,path:u.pathname,query_string:u.search||null,crawl_status:"queued"
      },{onConflict:"url",ignoreDuplicates:true}).select("id").maybeSingle();
      if (insertError) continue;
      let id = inserted?.id ?? null;
      if (!id) {
        const {data: existing,error: existingError}=await db.from("urls").select("id").eq("url",u.toString()).maybeSingle();
        if (existingError || !existing) continue;
        id=existing.id;
      }
      const {error: enqueueError}=await db.rpc("enqueue_crawl_job",{p_url_id:id,p_priority:6});
      if (!enqueueError) queued++;
    } catch {}
  }
  return {sitemaps_checked:checked,sitemap_urls_found:found.size,sitemap_urls_queued:queued};
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("Origin") ?? undefined;
  if (origin && !allowedOrigins.has(origin)) return json({error:"Origin not allowed"},403,origin);
  if (req.method === "OPTIONS") return new Response("ok",{headers:corsFor(origin)});
  if (req.method !== "POST") return json({error:"POST required"},405,origin);
  try {
    const body = await req.json();
    if (body.action === "seed") {
      const authorization = req.headers.get("Authorization") ?? "";
      if (!authorization.startsWith("Bearer ")) return json({error:"Authentication required"},401,origin);
      const { data: authData, error: authError } = await db.auth.getUser(authorization.slice(7));
      if (authError || !authData.user) return json({error:"Invalid user session"},401,origin);
      if (typeof body.url !== "string") return json({error:"url is required"},400,origin);
      return json(await seed(body.url),202,origin);
    }
    if (body.action === "discover_subdomains") {
      const workerToken = req.headers.get("x-aqx-worker-token") ?? "";
      const { data: validWorker, error: workerError } = await db.rpc("verify_worker_token",{p_token:workerToken});
      if (workerError || validWorker !== true) return json({error:"Worker authentication required"},401,origin);
      return json(await discoverSubdomains(),200,origin);
    }
    if (body.action === "run") {
      const workerToken = req.headers.get("x-aqx-worker-token") ?? "";
      const { data: validWorker, error: workerError } = await db.rpc("verify_worker_token",{p_token:workerToken});
      if (workerError || validWorker !== true) return json({error:"Worker authentication required"},401,origin);
      const limit = Math.max(1,Math.min(Number(body.limit)||1,3));
      const results = [];
      for (let i=0;i<limit;i++) {
        const r = await runOne();
        results.push(r);
        if (!r.processed) break;
      }
      return json({results},200,origin);
    }
    return json({error:"action must be seed or run"},400,origin);
  } catch (e) {
    return json({error:String(e).slice(0,700)},400,origin);
  }
});