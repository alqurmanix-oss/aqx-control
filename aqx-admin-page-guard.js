/* AQX protected-page session gate.
   Uses the single AQX-Engine Supabase Auth session and server-side gateway validation.
   Public login/signup and the security handoff page intentionally do not load this file. */
(function () {
  "use strict";
  const root = document.documentElement;
  root.classList.add("aqx-session-pending");
  const style = document.createElement("style");
  style.textContent = "html.aqx-session-pending body{visibility:hidden!important}";
  document.head.appendChild(style);

  window.AQX_PAGE_SESSION_READY = (async function () {
    try {
      if (!window.AQXAdmin || typeof window.AQXAdmin.requireSession !== "function") {
        throw new Error("تعذر تحميل نظام جلسة الإدارة الموحد.");
      }
      const valid = await window.AQXAdmin.requireSession();
      if (!valid) return false;
      root.classList.remove("aqx-session-pending");
      return true;
    } catch (error) {
      root.classList.remove("aqx-session-pending");
      location.replace("aqx-admin-login.html");
      return false;
    }
  })();
})();