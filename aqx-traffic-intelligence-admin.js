(() => {
  "use strict";
  const API = "https://rtrqvxurtcefxxbuqjgf.supabase.co/functions/v1/aqx-advertiser-admin";
  const $ = id => document.getElementById(id);
  const number = value => new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(Number(value) || 0);
  const percent = value => new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Number(value) || 0) + "%";
  const classNames = {
    human_likely: "بشر مرجح",
    bot_likely: "بوت مرجح",
    suspicious: "مشبوه",
    unknown: "غير محسوم",
    verified_crawler: "زاحف موثّق"
  };
  const deviceNames = { desktop: "كمبيوتر", mobile: "هاتف", tablet: "جهاز لوحي", unknown: "غير معروف" };
  let busy = false;

  function localDateValue(date) {
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  }
  function initDates() {
    const today = new Date();
    const from = new Date(today);
    from.setDate(from.getDate() - 6);
    $("from-date").value = localDateValue(from);
    $("to-date").value = localDateValue(today);
  }
  function dateRange() {
    const fromValue = $("from-date").value;
    const toValue = $("to-date").value;
    if (!fromValue || !toValue) throw new Error("حدد تاريخ البداية والنهاية.");
    const from = new Date(fromValue + "T00:00:00");
    const to = new Date(toValue + "T00:00:00");
    if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime()) || to < from) throw new Error("نطاق التاريخ غير صحيح.");
    to.setDate(to.getDate() + 1);
    if (to.getTime() - from.getTime() > 366 * 86400000) throw new Error("أقصى فترة مسموحة 366 يومًا.");
    return { from: from.toISOString(), to: to.toISOString() };
  }
  async function request(action, payload = {}) {
    const { data, error } = await window.AQXAdmin.client.auth.getSession();
    const token = data?.session?.access_token;
    if (error || !token) throw new Error("انتهت جلسة الإدارة. سجّل الدخول مرة أخرى.");
    const response = await fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },
      body: JSON.stringify({ action, ...payload }),
      cache: "no-store",
      credentials: "omit"
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.success !== true) {
      const messages = {
        ADMIN_AUTH_REQUIRED: "يلزم تسجيل الدخول إلى لوحة الإدارة.",
        ADMIN_SESSION_INVALID: "جلسة الإدارة غير صالحة أو منتهية.",
        ADMIN_PERMISSION_DENIED: "هذا الحساب لا يملك صلاحية الإدارة.",
        GEOIP_SOURCE_DOWNLOAD_FAILED: "تعذر تنزيل قاعدة المواقع من المصدر.",
        GEOIP_SOURCE_CHECKSUM_MISMATCH: "فشل التحقق من سلامة ملف قاعدة المواقع؛ لم يتم تفعيله.",
        GEOIP_IMPORT_INCOMPLETE: "الاستيراد غير مكتمل؛ ظلت القاعدة الحالية كما هي."
      };
      throw new Error(messages[result.error] || result.error || "تعذر تنفيذ الطلب.");
    }
    return result.result;
  }
  function setError(id, message) {
    const el = $(id);
    el.textContent = message || "";
    el.style.display = message ? "block" : "none";
  }
  function cell(value) {
    const td = document.createElement("td");
    td.textContent = value == null ? "" : String(value);
    return td;
  }
  function renderTable(id, rows, columns, emptyLabel = "لا توجد بيانات في الفترة المحددة.") {
    const body = $(id);
    body.replaceChildren();
    const values = Array.isArray(rows) ? rows : [];
    if (!values.length) {
      const tr = document.createElement("tr");
      const td = cell(emptyLabel);
      td.colSpan = columns.length;
      td.className = "empty";
      tr.append(td);
      body.append(tr);
      return;
    }
    for (const row of values) {
      const tr = document.createElement("tr");
      for (const column of columns) {
        let value = typeof column.value === "function" ? column.value(row) : row[column.key];
        tr.append(cell(value));
      }
      body.append(tr);
    }
  }
  function countryName(code) {
    if (!code || code === "ZZ") return "غير معروفة (ZZ)";
    try { return new Intl.DisplayNames(["ar"], { type: "region" }).of(code) || code; }
    catch { return code; }
  }
  function renderGeo(geo) {
    const rows = Number(geo?.rows || 0);
    const pending = geo?.pending_dataset || {};
    const active = rows > 0 && pending.status === "active";
    $("geo-dot").classList.toggle("ok", active);
    $("geo-status").textContent = active ? "مفعّلة" : "بانتظار الاستيراد";
    $("geo-detail").textContent = active
      ? "الإصدار " + (pending.version || "—") + " · " + number(rows) + " نطاق IP محليًا · لا تُرسل عناوين الزوار إلى مزود API."
      : "قاعدة " + (pending.name || "IP to Country Lite") + " · إصدار " + (pending.version || "2026-12") + " · " + number(pending.expected_records || 711243) + " سجل متوقع · لم يتم تحميلها بعد.";
    $("import-geoip").disabled = active;
    $("import-geoip").textContent = active ? "قاعدة المواقع مفعّلة" : "تحميل قاعدة المواقع وتفعيلها";
  }
  function render(report) {
    const classes = report?.by_class || [];
    const findClass = key => classes.find(x => x.traffic_class === key) || {};
    const total = Number(report?.total_assessments || 0);
    const bots = Number(findClass("bot_likely").events || 0);
    const suspicious = Number(findClass("suspicious").events || 0);
    const human = Number(findClass("human_likely").events || 0);
    const unknown = Number(findClass("unknown").events || 0);
    const weightedRisk = classes.reduce((sum, row) => sum + Number(row.average_risk_score || 0) * Number(row.events || 0), 0);
    $("total").textContent = number(total);
    $("human").textContent = number(human);
    $("bots").textContent = number(bots);
    $("suspicious").textContent = number(suspicious);
    $("unknown").textContent = number(unknown);
    $("risk").textContent = (total ? (weightedRisk / total).toFixed(1) : "0.0") + " / 100";
    $("bot-rate").textContent = percent(total ? bots * 100 / total : 0);
    $("placements").textContent = number((report?.by_placement || []).length);
    renderTable("classes", classes, [
      { value: r => classNames[r.traffic_class] || r.traffic_class },
      { value: r => number(r.events) },
      { value: r => Number(r.average_risk_score || 0).toFixed(1) }
    ]);
    renderTable("countries", report?.by_country, [
      { value: r => countryName(r.country_code) },
      { value: r => number(r.events) }
    ]);
    renderTable("sites", report?.by_site, [
      { key: "site_host" },
      { value: r => number(r.events) }
    ]);
    renderTable("devices", report?.by_device, [
      { value: r => deviceNames[r.device_type] || r.device_type },
      { value: r => number(r.events) }
    ]);
    renderTable("slots", report?.by_placement, [
      { key: "placement_key" },
      { value: r => number(r.events) },
      { value: r => number(r.human_likely) },
      { value: r => number(r.bot_likely) },
      { value: r => number(r.suspicious) },
      { value: r => number(r.unknown) }
    ]);
    renderTable("daily", report?.daily, [
      { key: "date" },
      { value: r => number(r.events) },
      { value: r => number(r.human_likely) },
      { value: r => number(r.bot_likely) },
      { value: r => number(r.suspicious) },
      { value: r => number(r.unknown) }
    ]);
    renderGeo(report?.geoip);
  }
  async function load() {
    if (busy) return;
    busy = true;
    $("refresh").disabled = true;
    setError("error", "");
    try {
      const range = dateRange();
      const placementKey = $("placement").value || null;
      const report = await request("traffic.dashboard", { ...range, placement_key: placementKey });
      if (report?.ok !== true) throw new Error(report?.reason || "تعذر تحميل التقرير.");
      render(report);
    } catch (error) {
      setError("error", error instanceof Error ? error.message : "تعذر تحميل التقرير.");
    } finally {
      busy = false;
      $("refresh").disabled = false;
    }
  }
  async function importGeo() {
    if (busy) return;
    const accepted = window.confirm("سيتم تنزيل ملف قاعدة IP to Country Lite (حوالي 30 ميجابايت)، والتحقق من SHA-1، ثم استيراد النطاقات إلى قاعدة AQX المحلية. لن يتم إرسال عناوين IP للزوار إلى DB-IP. هل تريد المتابعة؟");
    if (!accepted) return;
    busy = true;
    $("import-geoip").disabled = true;
    setError("geo-error", "");
    try {
      const result = await request("geoip.import");
      setError("geo-error", "");
      window.alert("تم استيراد وتفعيل " + number(result?.imported) + " نطاق IP بنجاح. الإصدار: " + (result?.dataset_version || "—"));
      await load();
    } catch (error) {
      setError("geo-error", error instanceof Error ? error.message : "فشل استيراد قاعدة المواقع.");
      $("import-geoip").disabled = false;
    } finally {
      busy = false;
    }
  }
  async function start() {
    if (window.AQX_PAGE_SESSION_READY && !(await window.AQX_PAGE_SESSION_READY)) return;
    initDates();
    $("refresh").addEventListener("click", load);
    $("import-geoip").addEventListener("click", importGeo);
    $("logout").addEventListener("click", async () => {
      try { await window.AQXAdmin.logout(); } finally { location.replace("aqx-admin-login.html"); }
    });
    await load();
  }
  document.addEventListener("DOMContentLoaded", start, { once: true });
})();