(() => {
  "use strict";
  const API = "https://vuszqzgldbsscuxdfhdz.supabase.co/functions/v1/aqx-command-center";
  const TOKEN_KEY = "aqx_admin_session_token";
  const EXPIRY_KEY = "aqx_admin_session_expires_at";
  const LOGIN_PAGE = "aqx-admin-login.html";
  const IDLE_MS = 15 * 60 * 1000;
  let lastActivity = Date.now();
  let idleTimer = 0;
  let ending = false;
  let validating = false;

  function token() {
    return localStorage.getItem(TOKEN_KEY) || "";
  }
  function clearLocal() {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(EXPIRY_KEY);
  }
  function redirect() {
    clearLocal();
    if (!location.pathname.endsWith("/" + LOGIN_PAGE) && !location.pathname.endsWith(LOGIN_PAGE)) {
      location.replace(LOGIN_PAGE);
    }
  }
  async function request(action, payload = {}) {
    const value = token();
    if (!/^[a-f0-9]{64}$/i.test(value)) throw new Error("ADMIN_SESSION_MISSING");
    const response = await fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + value },
      body: JSON.stringify({ action, payload }),
      cache: "no-store",
      credentials: "omit"
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || result?.ok !== true) {
      const error = new Error(result?.error || "ADMIN_SESSION_REJECTED");
      error.status = response.status;
      throw error;
    }
    return result.data ?? result;
  }
  async function validate() {
    if (validating) return false;
    validating = true;
    try {
      await request("overview");
      return true;
    } catch {
      redirect();
      return false;
    } finally {
      validating = false;
    }
  }
  async function logout() {
    if (ending) return;
    ending = true;
    try { await request("auth.logout"); } catch {}
    redirect();
  }
  function resetIdle() {
    clearTimeout(idleTimer);
    const remaining = IDLE_MS - (Date.now() - lastActivity);
    if (remaining <= 0) { logout(); return; }
    idleTimer = setTimeout(logout, remaining);
  }
  function activity() {
    if (ending) return;
    if (Date.now() - lastActivity >= IDLE_MS) { logout(); return; }
    lastActivity = Date.now();
    resetIdle();
  }

  window.AQXAdminSession = Object.freeze({
    get token() { return token(); },
    validate,
    request,
    logout
  });

  if (location.pathname.endsWith("/" + LOGIN_PAGE) || location.pathname.endsWith(LOGIN_PAGE)) return;

  ["pointerdown", "keydown", "touchstart", "scroll", "wheel"].forEach(type =>
    addEventListener(type, activity, { passive: true })
  );
  addEventListener("pageshow", async () => {
    if (Date.now() - lastActivity >= IDLE_MS || !(await validate())) return;
    resetIdle();
  });
  addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      if (Date.now() - lastActivity >= IDLE_MS) logout();
      else validate();
    }
  });
  resetIdle();
  validate();
  setInterval(() => {
    if (document.visibilityState === "visible" && !ending) validate();
  }, 60000);
})();