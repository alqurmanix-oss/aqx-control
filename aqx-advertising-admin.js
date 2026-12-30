(() => {
  "use strict";
  const API = "https://rtrqvxurtcefxxbuqjgf.supabase.co/functions/v1/aqx-advertiser-admin";
  const $ = id => document.getElementById(id);
  const state = { campaigns: [], creatives: [], stats: null, busy: false };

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
        ADMIN_PERMISSION_DENIED: "حسابك لا يملك صلاحية إدارة الإعلانات.",
        CAMPAIGN_NOT_PENDING_REVIEW: "الحملة لم تعد في قائمة المراجعة.",
        CAMPAIGN_APPROVAL_REQUIREMENTS_NOT_MET: "لا يمكن اعتماد الحملة: توجد متطلبات غير مكتملة.",
        REVIEW_REASON_REQUIRED: "اكتب سبب الرفض أو التقييد."
      };
      throw new Error(messages[result.error] || result.error || "تعذر تنفيذ الطلب.");
    }
    return result.result;
  }

  function node(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }
  function field(parent, label, value) {
    const wrap = node("div", "detail");
    wrap.append(node("small", "", label), node("b", "", value || "—"));
    parent.append(wrap);
  }
  function money(v) {
    return v == null ? "—" : new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(v)) + " USD";
  }
  function date(v) {
    if (!v) return "—";
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString("ar-EG");
  }
  function makeAction(label, cls, onClick) {
    const b = node("button", "review-btn " + cls, label);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  }
  function summaryList(values) {
    return Array.isArray(values) && values.length ? values.join("، ") : "غير محدد";
  }
  function campaignCard(c) {
    const card = node("article", "review-card");
    const top = node("div", "card-top");
    top.append(node("span", "status-chip", "بانتظار مراجعة الحملة"), node("span", "code", c.advertiser?.advertiser_code || "—"));
    card.append(top, node("h2", "", c.campaign_name));
    card.append(node("p", "muted", (c.advertiser?.display_name || "معلن") + " · " + (c.advertiser?.contact_email || "لا يوجد بريد")));
    const grid = node("div", "detail-grid");
    field(grid, "هدف الحملة", c.objective);
    field(grid, "نموذج الشراء", c.buying_model?.toUpperCase());
    field(grid, "الميزانية الإجمالية", money(c.total_budget));
    field(grid, "الميزانية اليومية", money(c.daily_budget));
    field(grid, "المزايدة", money(c.bid_amount));
    field(grid, "حالة حساب المعلن", (c.advertiser?.status || "—") + " / " + (c.advertiser?.verification_status || "—"));
    field(grid, "الفوترة", c.billing?.status || "غير مسجلة");
    field(grid, "فترة الحملة", date(c.starts_at) + " — " + date(c.ends_at));
    field(grid, "الدول", summaryList(c.targeting?.countries));
    field(grid, "الأجهزة", summaryList(c.targeting?.devices));
    field(grid, "المنصات", summaryList(c.targeting?.platforms));
    field(grid, "المساحات", summaryList(c.targeting?.placement_keys));
    card.append(grid);
    if (c.landing_url) {
      const link = node("a", "external-link", "فتح رابط الوجهة");
      try { const u = new URL(c.landing_url); if (u.protocol === "https:") { link.href = u.href; link.target = "_blank"; link.rel = "noopener noreferrer"; card.append(link); } } catch {}
    }
    const actions = node("div", "card-actions");
    actions.append(
      makeAction("اعتماد الحملة", "approve", () => reviewCampaign(c.id, "approved")),
      makeAction("رفض الحملة", "reject", () => reviewCampaign(c.id, "rejected"))
    );
    card.append(actions);
    return card;
  }
  function creativeCard(c) {
    const card = node("article", "review-card");
    const top = node("div", "card-top");
    top.append(node("span", "status-chip amber", "مادة إعلانية بانتظار المراجعة"), node("span", "code", c.advertiser?.advertiser_code || "—"));
    card.append(top, node("h2", "", c.creative_name));
    card.append(node("p", "muted", (c.advertiser?.display_name || "معلن") + " · " + (c.campaign?.campaign_name || "حملة غير معروفة")));
    if (c.asset_url) {
      try {
        const u = new URL(c.asset_url);
        if (u.protocol === "https:") {
          if (["image"].includes(c.creative_type)) {
            const img = node("img", "creative-preview");
            img.src = u.href; img.alt = c.creative_name || "معاينة المادة الإعلانية"; img.loading = "lazy"; img.referrerPolicy = "no-referrer";
            card.append(img);
          }
          const link = node("a", "external-link", "فتح ملف المادة الإعلانية");
          link.href = u.href; link.target = "_blank"; link.rel = "noopener noreferrer"; card.append(link);
        }
      } catch {}
    }
    const grid = node("div", "detail-grid");
    field(grid, "النوع", c.creative_type);
    field(grid, "الأبعاد", c.width_px && c.height_px ? c.width_px + " × " + c.height_px : "—");
    field(grid, "مدة الفيديو", c.duration_seconds ? c.duration_seconds + " ثانية" : "—");
    field(grid, "زر الإجراء", c.call_to_action || "—");
    field(grid, "العنوان", c.headline || "—");
    field(grid, "النص", c.body_text || "—");
    field(grid, "رابط النقر", c.click_url || "—");
    card.append(grid);
    const actions = node("div", "card-actions");
    actions.append(
      makeAction("اعتماد المادة", "approve", () => reviewCreative(c.id, "approved")),
      makeAction("رفض المادة", "reject", () => reviewCreative(c.id, "rejected")),
      makeAction("تقييد المادة", "restrict", () => reviewCreative(c.id, "restricted"))
    );
    card.append(actions);
    return card;
  }
  function render() {
    $("campaign-count").textContent = state.campaigns.length;
    $("creative-count").textContent = state.creatives.length;
    $("campaign-queue").replaceChildren();
    $("creative-queue").replaceChildren();
    if (!state.campaigns.length) $("campaign-queue").append(node("div", "empty", "لا توجد حملات تنتظر المراجعة حاليًا."));
    else state.campaigns.forEach(c => $("campaign-queue").append(campaignCard(c)));
    if (!state.creatives.length) $("creative-queue").append(node("div", "empty", "لا توجد مواد إعلانية تنتظر المراجعة حاليًا."));
    else state.creatives.forEach(c => $("creative-queue").append(creativeCard(c)));
    $("last-updated").textContent = "آخر تحديث: " + new Date().toLocaleString("ar-EG");
  }
  function number(value) {
    return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(Number(value) || 0);
  }
  function percent(value) {
    return new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value) || 0);
  }
  function countryName(code) {
    if (!code) return "";
    try { return new Intl.DisplayNames(["ar"], { type: "region" }).of(code) || code; }
    catch { return code; }
  }
  function renderTable(id, rows, columns) {
    const body = $(id);
    body.replaceChildren();
    for (const row of Array.isArray(rows) ? rows : []) {
      const tr = node("tr");
      for (const column of columns) {
        const value = typeof column.value === "function" ? column.value(row) : row[column.key];
        tr.append(node("td", "", value == null ? "" : value));
      }
      body.append(tr);
    }
  }
  function renderStats(report) {
    state.stats = report || {};
    const t = report?.totals || {};
    const values = {
      "stat-requests": number(t.ad_requests),
      "stat-impressions": number(t.impressions),
      "stat-qualified": number(t.qualified_impressions),
      "stat-clicks": number(t.clicks),
      "stat-visitors": number(t.unique_visitors),
      "stat-sessions": number(t.unique_sessions),
      "stat-ctr": percent(t.ctr_percent) + "%",
      "stat-viewability": percent(t.viewability_percent) + "%",
      "stat-billable-impressions": number(t.billable_impressions),
      "stat-billable-clicks": number(t.billable_clicks),
      "stat-spend": Number(t.billable_spend_usd || 0).toFixed(2) + " USD",
      "stat-excluded": number(t.excluded_events)
    };
    for (const [id, value] of Object.entries(values)) $(id).textContent = value;
    const period = report?.period || {};
    $("stats-period").textContent = period.from && period.to
      ? "من " + date(period.from) + " إلى " + date(period.to)
      : "آخر 30 يومًا";
    renderTable("stats-days", report?.by_day, [
      { key: "day_label" }, { value: r => number(r.impressions) },
      { value: r => number(r.qualified_impressions) }, { value: r => number(r.clicks) }
    ]);
    renderTable("stats-countries", report?.by_country, [
      { value: r => countryName(r.country_code) }, { value: r => number(r.impressions) },
      { value: r => number(r.qualified_impressions) }, { value: r => number(r.clicks) },
      { value: r => number(r.unique_visitors) }
    ]);
    renderTable("stats-regions", report?.by_region, [
      { key: "country_code" }, { value: r => r.region_name || r.region_code || "" },
      { value: r => number(r.impressions) }, { value: r => number(r.clicks) },
      { value: r => number(r.unique_visitors) }
    ]);
    renderTable("stats-cities", report?.by_city, [
      { key: "city_name" }, { key: "region_name" },
      { value: r => number(r.impressions) }, { value: r => number(r.clicks) },
      { value: r => number(r.unique_visitors) }
    ]);
    renderTable("stats-postal", report?.by_postal_code, [
      { key: "postal_code" }, { key: "city_name" },
      { value: r => number(r.impressions) }, { value: r => number(r.clicks) }
    ]);
    renderTable("stats-timezones", report?.by_timezone, [
      { key: "timezone" }, { value: r => number(r.impressions) }, { value: r => number(r.clicks) }
    ]);
    renderTable("stats-devices", report?.by_device, [
      { key: "device_type" }, { value: r => number(r.impressions) },
      { value: r => number(r.qualified_impressions) }, { value: r => number(r.clicks) }
    ]);
    renderTable("stats-browsers", report?.by_browser, [
      { key: "browser" }, { value: r => number(r.impressions) }, { value: r => number(r.clicks) }
    ]);
    renderTable("stats-os", report?.by_os, [
      { key: "operating_system" }, { value: r => number(r.impressions) }, { value: r => number(r.clicks) }
    ]);
    renderTable("stats-sources", report?.by_source, [
      { key: "ad_source" }, { value: r => number(r.impressions) },
      { value: r => number(r.qualified_impressions) }, { value: r => number(r.clicks) }
    ]);
    renderTable("stats-sites", report?.by_site, [
      { key: "site_host" }, { value: r => number(r.impressions) },
      { value: r => number(r.qualified_impressions) }, { value: r => number(r.clicks) },
      { value: r => number(r.unique_visitors) }
    ]);
    renderTable("stats-campaigns", report?.by_campaign, [
      { value: r => r.campaign_name || r.campaign_id || "" }, { value: r => r.ad_id || "" },
      { key: "ad_source" }, { value: r => number(r.impressions) },
      { value: r => number(r.qualified_impressions) }, { value: r => number(r.clicks) }
    ]);
  }
  async function loadStats() {
    $("stats-error").hidden = true;
    $("stats-refresh").disabled = true;
    try {
      const report = await request("placement.stats", { placement_key: "AQX_COMMENTS_300X250", days: 30 });
      renderStats(report);
    } catch (e) {
      $("stats-error").textContent = e.message;
      $("stats-error").hidden = false;
    } finally {
      $("stats-refresh").disabled = false;
    }
  }
  const ONCLICKA_ADMIN_API = "https://waogeijdnbuwylqppthr.supabase.co/functions/v1/aqx-onclicka-admin";
  function isoDay(offset = 0) { const d = new Date(); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10); }
  async function onclickaRequest(action) {
    const { data, error } = await window.AQXAdmin.client.auth.getSession();
    const token = data?.session?.access_token;
    if (error || !token) throw new Error("انتهت جلسة الإدارة. سجّل الدخول مرة أخرى.");
    const response = await fetch(ONCLICKA_ADMIN_API, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },
      body: JSON.stringify({ action, date1: $("onclicka-date1").value, date2: $("onclicka-date2").value }),
      cache: "no-store", credentials: "omit"
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.success !== true) {
      const messages = {
        ADMIN_SESSION_INVALID_OR_FORBIDDEN: "جلسة الإدارة غير صالحة أو لا تملك صلاحية الوصول.",
        ONCLICKA_REQUEST_FAILED: "رفضت OnClickA طلب الإحصاءات. تحقق من صلاحية الاتصال.",
        SERVER_CONFIGURATION_MISSING: "إعداد الاتصال الآمن غير مكتمل على الخادم.",
        INVALID_DATE_RANGE: "راجع نطاق التاريخ المحدد."
      };
      const detail = result.details ?? result.responsePreview ?? result.detail ?? null;
      const diagnostic = [
        messages[result.error] || result.error || "تعذر تحميل إحصائيات OnClickA.",
        result.upstreamStatus ? "رمز استجابة OnClickA: " + result.upstreamStatus : "",
        detail ? "تفاصيل الاستجابة: " + JSON.stringify(detail).slice(0, 900) : "",
        result.status ? "رمز قاعدة البيانات: " + result.status : ""
      ].filter(Boolean).join(" · ");
      throw new Error(diagnostic);
    }
    return result;
  }
  function renderOnclicka(data) {
    const totals = data?.totals || {};
    $("onclicka-impressions").textContent = number(totals.impressions);
    $("onclicka-clicks").textContent = number(totals.clicks);
    $("onclicka-money").textContent = money(totals.money);
    $("onclicka-count").textContent = number(data?.saved ?? data?.count ?? data?.rows?.length ?? 0);
    const body = $("onclicka-days");
    body.replaceChildren();
    const rows = Array.isArray(data?.records) ? data.records :
      (Array.isArray(data?.rows) ? data.rows.map(x => x.record && typeof x.record === "object" ? { date: x.report_date, ...x.record } : x) : []);
    if (!rows.length) {
      const tr = node("tr"); tr.append(node("td", "", "لا توجد بيانات محفوظة في هذا النطاق حتى الآن."));
      body.append(tr);
    } else {
      rows.forEach(r => {
        const tr = node("tr");
        tr.append(node("td", "", r.date || r.day || r.report_date || "—"),
          node("td", "", number(r.impressions)), node("td", "", number(r.clicks)),
          node("td", "", money(r.money)));
        body.append(tr);
      });
    }
    $("onclicka-status").textContent = "الفترة: " + data.date1 + " — " + data.date2 + " · المصدر: OnClickA Partners API";
  }
  async function loadOnclickaStats() {
    $("onclicka-error").hidden = true;
    $("onclicka-refresh").disabled = true;
    try { renderOnclicka(await onclickaRequest("stats")); }
    catch (e) { $("onclicka-error").textContent = e.message; $("onclicka-error").hidden = false; }
    finally { $("onclicka-refresh").disabled = false; }
  }
  async function syncOnclicka() {
    $("onclicka-error").hidden = true;
    $("onclicka-sync").disabled = true;
    $("onclicka-sync").textContent = "جارٍ الاتصال…";
    try {
      const result = await onclickaRequest("sync");
      renderOnclicka(result);
      $("onclicka-status").textContent = "اكتملت المزامنة · " + result.saved + " سجل · " + result.date1 + " — " + result.date2;
      await loadOnclickaStats();
    } catch (e) {
      $("onclicka-error").textContent = e.message;
      $("onclicka-error").hidden = false;
    } finally {
      $("onclicka-sync").disabled = false;
      $("onclicka-sync").textContent = "مزامنة الآن";
    }
  }
  $("onclicka-date1").value = isoDay(-29);
  $("onclicka-date2").value = isoDay(0);
  $("onclicka-sync").addEventListener("click", syncOnclicka);
  $("onclicka-refresh").addEventListener("click", loadOnclickaStats);
  async function loadOnclickaSpots() {
    const button = $("onclicka-spots");
    const panel = $("onclicka-spots-panel");
    $("onclicka-error").hidden = true;
    button.disabled = true;
    button.textContent = "جارٍ جلب المساحات…";
    try {
      const result = await onclickaRequest("spots");
      const data = result.data;
      const list = Array.isArray(data) ? data :
        (Array.isArray(data?.data) ? data.data :
        (Array.isArray(data?.spots) ? data.spots :
        (Array.isArray(data?.results) ? data.results : null)));
      $("onclicka-spots-count").textContent = list ? list.length + " مساحة" : "استجابة الحساب";
      $("onclicka-spots-data").textContent = JSON.stringify(data, null, 2);
      panel.hidden = false;
      $("onclicka-status").textContent = "تم الاتصال بمساحات OnClickA · HTTP " + result.upstreamStatus;
    } catch (e) {
      $("onclicka-error").textContent = e.message;
      $("onclicka-error").hidden = false;
    } finally {
      button.disabled = false;
      button.textContent = "جلب المساحات الإعلانية";
    }
  }
  $("onclicka-spots").addEventListener("click", loadOnclickaSpots);

  async function load() {
    if (state.busy) return;
    state.busy = true; $("refresh").disabled = true; $("refresh").textContent = "جارٍ التحديث…";
    $("load-error").hidden = true;
    try {
      const data = await request("review.queue");
      state.campaigns = Array.isArray(data?.campaigns) ? data.campaigns : [];
      state.creatives = Array.isArray(data?.creatives) ? data.creatives : [];
      render();
      await loadStats();
    } catch (e) {
      $("load-error").textContent = e.message;
      $("load-error").hidden = false;
    } finally {
      state.busy = false; $("refresh").disabled = false; $("refresh").textContent = "تحديث القائمة";
    }
  }
  async function reviewCampaign(id, decision) {
    let reason = null;
    if (decision === "rejected") {
      reason = prompt("اكتب سبب رفض الحملة (مطلوب):");
      if (!reason || reason.trim().length < 3) return;
    } else if (!confirm("تأكيد اعتماد الحملة؟ ستنتقل إلى حالة معتمدة ولن تُفعّل تلقائيًا من هذه الخطوة.")) return;
    try {
      await request("campaign.review", { campaign_id: id, decision, reason });
      alert(decision === "approved" ? "تم اعتماد الحملة." : "تم رفض الحملة.");
      await load();
    } catch (e) { alert(e.message); }
  }
  async function reviewCreative(id, decision) {
    let reason = null;
    if (decision !== "approved") {
      reason = prompt(decision === "restricted" ? "اكتب سبب تقييد المادة (مطلوب):" : "اكتب سبب رفض المادة (مطلوب):");
      if (!reason || reason.trim().length < 3) return;
    } else if (!confirm("تأكيد اعتماد المادة الإعلانية؟")) return;
    try {
      await request("creative.review", { creative_id: id, decision, reason });
      alert(decision === "approved" ? "تم اعتماد المادة الإعلانية." : decision === "rejected" ? "تم رفض المادة الإعلانية." : "تم تقييد المادة الإعلانية.");
      await load();
    } catch (e) { alert(e.message); }
  }
  $("refresh").addEventListener("click", load);
  $("stats-refresh").addEventListener("click", loadStats);
  window.AQXAdvertisingAdminReady = (async () => {
    const ready = await window.AQX_PAGE_SESSION_READY;
    if (ready) { await load(); await loadOnclickaStats(); }
  })();
})();