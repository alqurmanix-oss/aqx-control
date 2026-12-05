/* AQX Administration Auth Client — standalone AQX-Engine project */
(function(){
 "use strict";
 const URL="https://vuszqzgldbsscuxdfhdz.supabase.co";
 const KEY="sb_publishable_cI7C0sL9M4OLvsa-JGAAFQ_KfqlkI7X";
 const GATEWAY=URL+"/functions/v1/aqx-admin-gateway";
 if(!window.supabase?.createClient)throw new Error("Supabase Auth SDK failed to load.");
 const client=window.supabase.createClient(URL,KEY,{auth:{
  persistSession:true,autoRefreshToken:true,detectSessionInUrl:true,flowType:"pkce",
  storage:window.localStorage,storageKey:"aqx_admin_auth_v1"
 }});
 async function gateway(action,payload={},requireAuth=true){
  const {data:{session}}=await client.auth.getSession();
  if(requireAuth&&!session?.access_token)throw new Error("يلزم تسجيل الدخول أولًا.");
  const headers={"Content-Type":"application/json","apikey":KEY};
  if(session?.access_token)headers.Authorization="Bearer "+session.access_token;
  const response=await fetch(GATEWAY,{method:"POST",headers,body:JSON.stringify({action,...payload}),cache:"no-store",credentials:"omit"});
  const result=await response.json().catch(()=>({ok:false,error:"INVALID_RESPONSE"}));
  if(!response.ok||result?.ok!==true)throw new Error(result?.error==="SESSION_EXPIRED"?"انتهت صلاحية جلسة الإدارة.":result?.error==="ACCESS_DENIED"?"هذا البريد غير مصرح له بدخول الإدارة.":result?.message||result?.error||"تعذر التحقق من بوابة الإدارة.");
  return result;
 }
 async function clear(){await client.auth.signOut({scope:"local"});}
 async function requireSession(){
  try{await gateway("session.validate");return true;}
  catch{await clear();location.replace("aqx-admin-login.html");return false;}
 }
 window.AQXAdmin={client,gateway,clear,requireSession,startSession:()=>gateway("session.start"),logout:async()=>{try{await gateway("session.logout");}finally{await clear();}}};
})();