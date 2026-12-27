import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.4";

const DB_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ADMIN_GATEWAY = "https://vuszqzgldbsscuxdfhdz.supabase.co/functions/v1/aqx-admin-gateway";
const ADMIN_ANON_KEY = "sb_publishable_cI7C0sL9M4OLvsa-JGAAFQ_KfqlkI7X";
const ALLOWED = new Set(["https://control.alqurmanix.com"]);
const db = createClient(DB_URL, SERVICE_KEY, { auth: { persistSession:false, autoRefreshToken:false } }).schema("aqx");
const cors = (origin:string|null) => ({
 "Access-Control-Allow-Origin": origin && ALLOWED.has(origin) ? origin : "https://control.alqurmanix.com",
 "Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info",
 "Access-Control-Allow-Methods":"POST, OPTIONS", "Vary":"Origin"
});
const reply=(data:unknown,status=200,origin:string|null=null)=>new Response(JSON.stringify(data),{status,headers:{...cors(origin),"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
async function authenticate(req:Request){
 const token=(req.headers.get("authorization")||"").replace(/^Bearer\s+/i,"");
 if(!token) throw new Error("AUTH_REQUIRED");
 const r=await fetch(ADMIN_GATEWAY,{method:"POST",headers:{"Authorization":"Bearer "+token,"apikey":ADMIN_ANON_KEY,"Content-Type":"application/json"},body:JSON.stringify({action:"session.validate"}),cache:"no-store"});
 const d=await r.json().catch(()=>({}));
 if(!r.ok||d.ok!==true) throw new Error("ADMIN_SESSION_INVALID");
 return d.admin||{};
}
async function rows(q:any){const {data,error}=await q;if(error)throw new Error("DATA_QUERY_FAILED: "+error.message);return data||[];}
Deno.serve(async(req:Request)=>{
 const origin=req.headers.get("origin");
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors(origin)});
 if(req.method!=="POST")return reply({ok:false,error:"METHOD_NOT_ALLOWED"},405,origin);
 if(origin&&!ALLOWED.has(origin))return reply({ok:false,error:"ORIGIN_NOT_ALLOWED"},403,origin);
 try{
  const admin=await authenticate(req);
  const body=await req.json().catch(()=>({}));
  const action=String(body.action||"");
  if(action==="snapshot"){
   const [websites,urls,pages,jobs,failed,analytics,platforms]=await Promise.all([
    db.from("websites").select("id",{count:"exact",head:true}),
    db.from("urls").select("id",{count:"exact",head:true}),
    db.from("pages").select("id",{count:"exact",head:true}),
    db.from("crawl_jobs").select("id",{count:"exact",head:true}).eq("status","queued"),
    db.from("crawl_jobs").select("id",{count:"exact",head:true}).eq("status","failed"),
    db.from("website_analytics_summary").select("*"),
    db.from("platform_analytics_summary").select("*")
   ]);
   for(const x of [websites,urls,pages,jobs,failed,analytics,platforms])if(x.error)throw new Error("SNAPSHOT_FAILED");
   const sum=(analytics.data||[]).reduce((a:any,x:any)=>({views:a.views+Number(x.total_views||0),visitors:a.visitors+Number(x.unique_visitors||0),human:a.human+Number(x.probable_human_views||0),bots:a.bots+Number(x.bot_views||0),unknown:a.unknown+Number(x.unclassified_views||0)}),{views:0,visitors:0,human:0,bots:0,unknown:0});
   return reply({ok:true,admin,counts:{websites:websites.count||0,urls:urls.count||0,pages:pages.count||0,queued:jobs.count||0,failed:failed.count||0,...sum},platforms:platforms.data||[],websiteAnalytics:analytics.data||[]},200,origin);
  }
  if(action==="websites.list"){
   const [sites,stats]=await Promise.all([rows(db.from("websites").select("*").order("created_at",{ascending:false}).limit(300)),rows(db.from("website_analytics_summary").select("*"))]);
   return reply({ok:true,data:sites.map((s:any)=>({...s,analytics:stats.find((a:any)=>a.website_id===s.id)||null}))},200,origin);
  }
  if(action==="websites.create"){
   const name=String(body.name||"").trim().slice(0,160);
   const rawUrl=String(body.site_url||"").trim();
   const description=String(body.description||"").trim().slice(0,1000);
   const websiteType=["blog","website","platform"].includes(String(body.website_type))?String(body.website_type):"website";
   const platform=String(body.platform_type||"other").trim().toLowerCase().slice(0,60);
   const language=String(body.default_language||"").trim().slice(0,12)||null;
   const country=String(body.country_code||"").trim().toUpperCase().slice(0,2)||null;
   if(!name||!rawUrl)return reply({ok:false,error:"NAME_AND_URL_REQUIRED"},400,origin);
   let parsedUrl:URL; try{parsedUrl=new URL(rawUrl)}catch{return reply({ok:false,error:"INVALID_SITE_URL"},400,origin)}
   if(!["http:","https:"].includes(parsedUrl.protocol)||!parsedUrl.hostname)return reply({ok:false,error:"INVALID_SITE_URL"},400,origin);
   const domain=parsedUrl.hostname.toLowerCase().replace(/^www\./,"");
   const canonical="https://"+domain;
   let sitemap=String(body.sitemap_url||"").trim();
   if(sitemap){try{const su=new URL(sitemap);if(!["http:","https:"].includes(su.protocol))throw new Error();sitemap=su.toString()}catch{return reply({ok:false,error:"INVALID_SITEMAP_URL"},400,origin)}}
   else sitemap=canonical+"/sitemap.xml";
   const {data:site,error:siteError}=await db.from("websites").insert({
    name,canonical_domain:domain,description:description||null,website_type:websiteType,
    status:"discovered",default_language:language,country_code:country,
    robots_txt_url:canonical+"/robots.txt",sitemap_url:sitemap,
    metadata:{registration_source:"aqx_admin_console",registered_url:parsedUrl.toString()},
    platform_type:platform,platform_type_confidence:0.95,tracking_enabled:false
   }).select("id,name,canonical_domain,website_type,platform_type,status,sitemap_url,created_at").single();
   if(siteError){if(siteError.code==="23505")return reply({ok:false,error:"DOMAIN_ALREADY_REGISTERED",message:"هذا النطاق مسجل بالفعل."},409,origin);throw new Error("WEBSITE_CREATE_FAILED: "+siteError.message)}
   const {error:mapError}=await db.from("sitemap_sources").insert({website_id:site.id,sitemap_url:sitemap,source_type:"sitemap",status:"discovered",metadata:{added_by:"admin",platform_type:platform}});
   if(mapError)throw new Error("SITEMAP_SOURCE_CREATE_FAILED: "+mapError.message);
   const {data:job,error:jobError}=await db.from("crawl_jobs").insert({website_id:site.id,job_type:"sitemap",priority:10,status:"queued",scheduled_at:new Date().toISOString(),max_attempts:3,dedupe_key:"admin:new-site:"+site.id}).select("id").single();
   if(jobError)throw new Error("INITIAL_CRAWL_QUEUE_FAILED: "+jobError.message);
   return reply({ok:true,data:{website:site,job_id:job.id,sitemap_url:sitemap}},201,origin);
  }
  if(action==="urls.list"){
   let q=db.from("url_catalog").select("*").order("fetched_at",{ascending:false,nullsFirst:false}).range(Math.max(0,Number(body.offset)||0),Math.max(0,Number(body.offset)||0)+99);
   if(body.website_id)q=q.eq("website_id",String(body.website_id));
   if(body.crawl_status)q=q.eq("crawl_status",String(body.crawl_status));
   if(body.indexable==="true")q=q.eq("is_indexable",true); if(body.indexable==="false")q=q.eq("is_indexable",false);
   return reply({ok:true,data:await rows(q)},200,origin);
  }
  if(action==="crawl.jobs"){
   const data=await rows(db.from("crawl_jobs").select("*").order("created_at",{ascending:false}).limit(200));
   const ids=[...new Set(data.map((x:any)=>x.url_id).filter(Boolean))];
   const urls=ids.length?await rows(db.from("urls").select("id,url").in("id",ids)): [];
   const siteIds=[...new Set(data.map((x:any)=>x.website_id).filter(Boolean))];
   const sites=siteIds.length?await rows(db.from("websites").select("id,name,canonical_domain").in("id",siteIds)):[];
   return reply({ok:true,data:data.map((j:any)=>({...j,url:urls.find((u:any)=>u.id===j.url_id)?.url||null,website:sites.find((s:any)=>s.id===j.website_id)||null}))},200,origin);
  }
  if(action==="sitemaps.list"){
   const [sitemaps,sites]=await Promise.all([rows(db.from("sitemap_sources").select("*").order("last_fetched_at",{ascending:false,nullsFirst:false})),rows(db.from("websites").select("id,name,canonical_domain"))]);
   return reply({ok:true,data:sitemaps.map((s:any)=>({...s,website:sites.find((w:any)=>w.id===s.website_id)||null}))},200,origin);
  }
  if(action==="analytics.overview"){
   const [websites,pages,countries,devices,platforms,taxonomy]=await Promise.all([
    rows(db.from("website_analytics_summary").select("*")),
    rows(db.from("page_analytics_summary").select("*").order("total_views",{ascending:false}).limit(100)),
    rows(db.from("page_country_analytics").select("*").order("views",{ascending:false}).limit(200)),
    rows(db.from("page_device_analytics").select("*").order("views",{ascending:false}).limit(200)),
    rows(db.from("platform_analytics_summary").select("*")),
    rows(db.from("taxonomy_analytics_summary").select("*").order("total_views",{ascending:false}).limit(100))
   ]);
   return reply({ok:true,data:{websites,pages,countries,devices,platforms,taxonomy}},200,origin);
  }
  if(action==="taxonomy.list"){
   const [nodes,summary]=await Promise.all([rows(db.from("taxonomy_nodes").select("*").order("node_type").order("name_ar")),rows(db.from("taxonomy_analytics_summary").select("*"))]);
   return reply({ok:true,data:nodes.map((n:any)=>({...n,analytics:summary.filter((s:any)=>s.taxonomy_node_id===n.id)}))},200,origin);
  }
  if(action==="search"){
   const term=String(body.q||"").trim().slice(0,120);
   if(term.length<2)return reply({ok:true,data:[]},200,origin);
   const safe=term.replace(/[,%()]/g," ").trim();
   const data=await rows(db.from("url_catalog").select("url_id,url,title,description,language_code,author_name,is_indexable,crawl_status,total_views").or("title.ilike.%"+safe+"%,description.ilike.%"+safe+"%").limit(50));
   return reply({ok:true,data},200,origin);
  }
  if(action==="crawl.enqueue"){
   const websiteId=body.website_id?String(body.website_id):null;
   const urlId=body.url_id?String(body.url_id):null;
   if(!websiteId&&!urlId)return reply({ok:false,error:"TARGET_REQUIRED"},400,origin);
   const jobType=urlId?"refresh":"sitemap";
   const {data,error}=await db.from("crawl_jobs").insert({website_id:websiteId,url_id:urlId,job_type:jobType,priority:10,status:"queued",scheduled_at:new Date().toISOString(),max_attempts:3,dedupe_key:"admin:"+jobType+":"+(urlId||websiteId)+":"+Date.now()}).select("id").single();
   if(error)throw new Error("JOB_CREATE_FAILED");
   return reply({ok:true,job:data},200,origin);
  }
  if(action==="crawl.retry"){
   const id=String(body.job_id||"");
   if(!id)return reply({ok:false,error:"JOB_ID_REQUIRED"},400,origin);
   const {data,error}=await db.from("crawl_jobs").update({status:"queued",attempts:0,scheduled_at:new Date().toISOString(),started_at:null,finished_at:null,error_code:null,error_message:null,lease_expires_at:null,worker_id:null}).eq("id",id).eq("status","failed").select("id").maybeSingle();
   if(error)throw new Error("JOB_RETRY_FAILED");
   if(!data)return reply({ok:false,error:"JOB_NOT_RETRYABLE"},409,origin);
   return reply({ok:true,job:data},200,origin);
  }
  return reply({ok:false,error:"UNKNOWN_ACTION"},400,origin);
 }catch(e){
  const msg=e instanceof Error?e.message:"INTERNAL_ERROR";
  const status=msg==="AUTH_REQUIRED"||msg==="ADMIN_SESSION_INVALID"?401:500;
  return reply({ok:false,error:status===401?msg:"ADMIN_API_ERROR",message:status===500?msg:undefined},status,origin);
 }
});