/* =========================================================
   app.js — router, navigation, quick-add, theme, save
   indicator, first-run welcome. Load order: last.
   ========================================================= */
"use strict";

const App = (() => {

  const NAV = [
    { group: "Overview", items: [
      { route: "dashboard", icon: "📊", label: "Dashboard" },
    ]},
    { group: "Operations", items: [
      { route: "workorders", icon: "📋", label: "Work Orders" },
      { route: "clients", icon: "🏢", label: "Clients" },
      { route: "invoices", icon: "🧾", label: "Invoices" },
    ]},
    { group: "Money", items: [
      { route: "income", icon: "💵", label: "Income" },
      { route: "expenses", icon: "💳", label: "Expenses" },
      { route: "mileage", icon: "🚗", label: "Mileage" },
      { route: "receipts", icon: "📎", label: "Receipts" },
      { route: "map", icon: "🗺️", label: "Income Map" },
    ]},
    { group: "Tax & Assets", items: [
      { route: "assets", icon: "🛠️", label: "Assets" },
      { route: "homeoffice", icon: "🏠", label: "Home Office" },
      { route: "contractors", icon: "👷", label: "Contractors" },
      { route: "taxes", icon: "🏛️", label: "Taxes" },
      { route: "taxsavings", icon: "💡", label: "Tax Savings" },
    ]},
    { group: "Records", items: [
      { route: "reports", icon: "📦", label: "Reports & Exports" },
      { route: "audit", icon: "📜", label: "Audit Trail" },
      { route: "settings", icon: "⚙️", label: "Settings & Backup" },
    ]},
  ];
  const BOTTOM = ["dashboard", "workorders", "expenses", "mileage"];

  let currentRoute = "dashboard";
  let viewYearState = null;

  /* ---------- year handling ----------
     The year in view is the calendar's own: on January 1 every page moves to the new year by
     itself. Picking another year from the menu holds until this year is picked again, or the
     app is reopened. */
  const clockYear = () => new Date().getFullYear();
  function viewYear() { return viewYearState ?? clockYear(); }
  function pickYear(y) { viewYearState = Number(y) && Number(y) !== clockYear() ? Number(y) : null; }

  /* A list keeps its Year filter through a reload (see UI.listView); the year in view doesn't,
     and a link that opens another year (go's `year`) never told the lists. So the year the
     lists were last drawn under is kept beside them, and a page drawn under another year
     brings them along first: a list left on last year never sits under this year's totals.
     (A list you set to some other year yourself is left alone, as the year menu leaves it.) */
  const LIST_YEAR_KEY = "anstett_list_year";
  let listYear = null;
  function listsFollowYear() {
    const now = viewYear();
    let was = listYear;
    if (was === null) { try { was = Number(sessionStorage.getItem(LIST_YEAR_KEY)) || null; } catch (e) { /* private mode: the lists weren't kept either */ } }
    if (was !== now) {
      if (was) UI.moveListYears(was, now);
      try { sessionStorage.setItem(LIST_YEAR_KEY, String(now)); } catch (e) { /* memory only */ }
    }
    listYear = now;
  }

  function yearsWithData() {
    const ys = new Set([viewYear(), clockYear()]), S = Store.state;
    for (const r of [...S.income, ...S.expenses, ...S.mileage]) ys.add(U.yearOf(r.date));
    for (const i of S.invoices) ys.add(U.yearOf(i.paymentDate));
    for (const p of S.taxPayments) ys.add(Number(p.taxYear));
    for (const y of Store.lossYears()) ys.add(y);
    return [...ys].filter(Boolean).sort((a, b) => b - a);
  }

  /** The calendar moved on while the app was open (a phone keeps it open for weeks): bring the
      page along. While something is being typed it waits, and tries again a moment later. */
  let shownYear = clockYear();
  function noticeNewYear() {
    const y = clockYear();
    if (y === shownYear) return;
    if (viewYearState === null) UI.moveListYears(shownYear, y);
    // (with another year picked too: the year menu on screen has to list the new year before
    // the notice below points at it)
    if (!rerenderIfIdle()) return;
    shownYear = y;
    pickYear(viewYearState);   // the year that was picked may be this one now
    UI.toast(viewYear() === y ? `📅 ${y} is here — every page now shows ${y}. Pick ${y - 1} from the year menu to finish last year.`
      : `📅 ${y} is here. You're still looking at ${viewYear()}: pick ${y} from the year menu.`, "default", 9000);
  }

  function yearPickerHtml() {
    return `<select id="year-picker" class="btn" style="padding-right:28px" title="Tax year in view">
      ${yearsWithData().map(y => `<option value="${y}" ${y === viewYear() ? "selected" : ""}>Tax year ${y}${Store.isYearLocked(y) ? " 🔒" : ""}</option>`).join("")}
    </select>`;
  }

  /* ---------- routing ---------- */
  /** Show a page. freshLists: a deep link (a dashboard tile, "see the new invoice") —
      filters left from earlier are dropped so they can't hide what the link is for.
      lists: the filters the link wants instead, keyed by list ({"wo-list": {filters: {…}}}),
      so the page opens on exactly the records the tile was counting.
      year: the tax year to show, when it isn't the one in view. */
  function go(route, { freshLists = false, lists = null, year = null } = {}) {
    if (!Views[route]) route = "dashboard";
    if (year) pickYear(year);
    currentRoute = route;
    if (location.hash !== "#/" + route) history.replaceState(null, "", "#/" + route);
    if (freshLists || lists) UI.withFreshLists(() => render(), lists); else render();
  }

  /** Draw the current page. keepScroll: it's the same page with fresh data (a record
      changed, a sync came in), so stay where the user was instead of jumping to the top. */
  function render({ keepScroll = false } = {}) {
    clearTimeout(redrawTimer);
    const main = document.getElementById("main");
    const scroll = keepScroll ? { main: main.scrollTop, win: window.scrollY } : null;
    main.scrollTop = 0; window.scrollTo(0, 0);
    if (!keepScroll) UI.closeListPanels();   // a fresh page opens with its filter panels shut
    listsFollowYear();
    const view = Views[currentRoute] || Views.dashboard;
    document.getElementById("mobile-title").textContent = view.title;
    try {
      view.render(main);
    } catch (e) {
      console.error(e);
      main.innerHTML = `<div class="card"><div class="card-title">Something went wrong rendering this page</div>
        <div class="card-sub">${U.escapeHtml(e.message)}</div>
        <button class="btn" onclick="App.go('dashboard')">Back to dashboard</button></div>`;
    }
    const yp = main.querySelector("#year-picker");
    if (yp) yp.addEventListener("change", e => {
      const from = viewYear();
      pickYear(e.target.value);
      UI.moveListYears(from, viewYear());
      UI.keepTyped(render);   // (Home Office: its details aren't per year, and may be half typed)
    });
    refreshNav();
    if (scroll) { main.scrollTop = scroll.main; window.scrollTo(0, scroll.win); }
  }

  function rerender() { render({ keepScroll: true }); }

  /** Rerender only if the user isn't mid-edit. Background syncs pull changes from the
      other device at any moment; rebuilding the page under a half-typed field (or an
      open form, or a Settings card not saved yet) would throw that typing away. The page
      is redrawn as soon as it no longer would. → true when it was redrawn now. */
  let redrawTimer = 0;
  function rerenderIfIdle() {
    clearTimeout(redrawTimer);
    const ae = document.activeElement;
    if ((ae && /INPUT|TEXTAREA|SELECT/.test(ae.tagName)) || UI.unsaved() ||
        document.getElementById("modal-root").children.length || document.getElementById("sheet-root").children.length ||
        document.querySelector(".imap.dragging, .imap-card:not([hidden])")) {   // a finger on the Income Map, or its card being read
      redrawTimer = setTimeout(rerenderIfIdle, 3000);
      return false;
    }
    render({ keepScroll: true });
    // a job that came in while a form was open gets its travel question now (never let it
    // fail the caller — syncs and Ledger scans call this)
    try { WO.flushTravelAsk(); } catch (e) { console.warn("Travel question skipped:", e); }
    return true;
  }

  /** Housekeeping that should hold true no matter how records got here — typed in,
      imported, or pulled from another device. Safe to run repeatedly. */
  function tidyData({ announce = false } = {}) {
    const fixed = Invoices.backfillPaymentInfo();
    if (fixed.length && announce) {
      UI.toast(`Filled in the payment date and method on ${fixed.length} paid invoice${fixed.length > 1 ? "s" : ""} — see Settings → Data health`, "success", 6000);
    }
    return fixed;
  }

  /* ---------- navigation chrome ---------- */
  function refreshNav() {
    let attentionCount = 0;
    try { attentionCount = Alerts.attention(viewYear()).reduce((t, a) => t + (a.severity !== "info" ? a.count : 0), 0); }
    catch (e) { console.error("Attention badge skipped:", e); }

    document.getElementById("sidebar-nav").innerHTML = NAV.map(g => `
      <div class="nav-group-label">${g.group}</div>
      ${g.items.map(it => `
        <a class="nav-item ${currentRoute === it.route ? "active" : ""}" href="#/${it.route}">
          <span class="nav-icon">${it.icon}</span>${it.label}
          ${it.route === "dashboard" && attentionCount ? `<span class="nav-badge">${attentionCount}</span>` : ""}
        </a>`).join("")}
    `).join("");

    const allItems = NAV.flatMap(g => g.items);
    document.getElementById("bottom-nav").innerHTML =
      BOTTOM.map(r => {
        const it = allItems.find(x => x.route === r);
        return `<a class="bnav-item ${currentRoute === r ? "active" : ""}" href="#/${r}">
          <span class="bn-icon">${it.icon}</span>${it.label.split(" ")[0]}</a>`;
      }).join("") +
      `<a class="bnav-item ${!BOTTOM.includes(currentRoute) ? "active" : ""}" href="#" id="bnav-more">
        <span class="bn-icon">☰</span>More</a>`;

    const more = document.getElementById("bnav-more");
    if (more) more.addEventListener("click", e => {
      e.preventDefault();
      UI.sheet({
        title: "All sections",
        items: allItems.filter(x => !BOTTOM.includes(x.route)).map(it => ({
          icon: it.icon, label: it.label, action: () => go(it.route),
        })),
      });
    });
  }

  /* ---------- quick add ---------- */
  function quickAdd() {
    UI.sheet({
      title: "Quick add",
      items: [
        { icon: "💳", label: "Expense", action: () => Expenses.openEditor(null) },
        { icon: "🚗", label: "Inspection trip", action: () => Mileage.quickTrip() },
        { icon: "🛣️", label: "Mileage (full)", action: () => Mileage.openEditor(null) },
        { icon: "📋", label: "Work order", action: () => WO.openEditor(null) },
        { icon: "📄", label: "Import WO PDF", action: () => ImportWO.openImportModal() },
        { icon: "🧾", label: "Invoice", action: () => Invoices.openEditor(null, { invoiceNumber: Invoices.nextNumber() }) },
        { icon: "💵", label: "Income / payment", action: () => Income.openEditor(null) },
        { icon: "📎", label: "Receipt / document", action: () => Receipts.openEditor(null) },
        { icon: "🏛️", label: "Tax payment", action: () => Taxes.addPayment() },
        { icon: "🏢", label: "Client", action: () => Clients.openEditor(null) },
      ],
    });
  }

  /* ---------- theme ---------- */
  const THEME_KEY = "anstett_theme";   // a tiny copy index.html can read before anything loads
  function applyTheme(t) {
    document.documentElement.setAttribute("data-theme", t);
    try { localStorage.setItem(THEME_KEY, t); } catch (e) { /* private mode — no matter */ }
  }
  /** Apply a theme; the books are only re-saved when it actually changed (this used to
      rewrite every record to storage — and kick off a sync — on each launch). */
  function setTheme(t) {
    applyTheme(t);
    if (Store.state.settings.theme === t) return;
    Store.state.settings.theme = t;
    Store.save();
  }
  function toggleTheme() {
    setTheme(document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark");
  }

  /* ---------- first run ---------- */
  function firstRunWelcome() {
    const m = UI.modal({
      title: "👋 Welcome to your Books & Tax Organizer",
      size: "sm",
      body: `
        <p style="font-size:14px;line-height:1.6;margin:0 0 12px">Purpose-built for <strong>Anstett Consulting, LLC</strong> — work orders, invoices, income, expenses, mileage, receipts, and quarterly taxes, all organized for a clean CPA hand-off.</p>
        <p style="font-size:13px;color:var(--text-2);margin:0 0 12px">Your data stays <strong>in this browser</strong> (localStorage + IndexedDB). Nothing is uploaded anywhere. Export JSON backups regularly from Settings.</p>
        <div class="disclaimer" style="margin:0 0 4px;font-size:11.5px">${U.escapeHtml(SCHEMA.DISCLAIMER)}</div>`,
      footer: `<button class="btn" id="fr-fresh">Start fresh</button>
               <button class="btn btn-primary" id="fr-demo">Load demo data</button>`,
      onClose: () => {},
    });
    m.footerEl.querySelector("#fr-fresh").addEventListener("click", () => {
      Store.state.demoDataLoaded = false; Store.save(); WO.reseedArrivals(); m.close(); render();
    });
    m.footerEl.querySelector("#fr-demo").addEventListener("click", () => {
      Demo.load(); WO.reseedArrivals(); m.close(); UI.toast("Demo data loaded — clear it anytime in Settings", "success", 4000); render();
    });
  }

  /* ---------- init ---------- */
  function init() {
    // PWA: offline cache + fresh-code-when-online (no-op on file://)
    if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
      navigator.serviceWorker.register("sw.js").catch(e => console.warn("Service worker registration failed:", e));
    }
    // Ask the browser not to evict localStorage/IndexedDB under storage pressure
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

    Store.load();
    WO.seedArrivals();   // first run of this build: what's on the books now is "seen", not new
    Sync.init();
    setTheme(Store.state.settings.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));

    // save indicator
    const indicator = document.getElementById("save-indicator");
    const indicatorText = document.getElementById("save-indicator-text");
    Store.onSave(when => {
      indicator.classList.remove("saving");
      indicatorText.textContent = "Saved " + when.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    });

    // routing
    window.addEventListener("hashchange", () => {
      const r = location.hash.replace(/^#\//, "") || "dashboard";
      if (r !== currentRoute) { currentRoute = Views[r] ? r : "dashboard"; render(); }
    });
    currentRoute = (() => {
      const r = location.hash.replace(/^#\//, "");
      return Views[r] ? r : "dashboard";
    })();

    document.getElementById("theme-toggle").addEventListener("click", toggleTheme);
    document.getElementById("theme-toggle-mobile").addEventListener("click", toggleTheme);
    document.getElementById("fab").addEventListener("click", quickAdd);

    // keyboard: "n" for quick add when not typing
    document.addEventListener("keydown", e => {
      if (e.key === "n" && !e.metaKey && !e.ctrlKey && !e.altKey &&
          !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) &&
          !document.getElementById("modal-root").children.length) {
        e.preventDefault(); quickAdd();
      }
    });

    AppUpdate.init();   // first: if a bad build can't draw, the update banner can still replace it
    try { render(); } catch (e) { console.error("First draw failed:", e); }
    Inbox.init();   // work orders filed by the intake agent (desktop Chrome/Edge only)

    // every work order that comes in is asked: IRS mileage or expenses? Jobs that arrive in
    // the background (Ledger, a sync) wait for an idle moment — these are the moments
    setTimeout(() => WO.noticeArrivals(), 1500);
    const askTravel = () => WO.flushTravelAsk();
    // the same moments notice a new calendar year (see noticeNewYear)
    const idleMoment = () => { noticeNewYear(); askTravel(); };
    document.addEventListener("visibilitychange", () => { if (!document.hidden) setTimeout(idleMoment, 800); });
    window.addEventListener("focus", () => setTimeout(idleMoment, 800));
    setInterval(idleMoment, 45 * 1000);

    // complete any paid invoice still missing its payment date/method
    setTimeout(() => { if (tidyData({ announce: true }).length) render(); }, 600);

    // and log the home-office round trip on any paid job that never got one
    setTimeout(() => WO.autoMileageSweep().catch(e => console.warn("Mileage sweep failed:", e)), 2500);

    // first-run experience
    const hasData = Store.state.workOrders.length || Store.state.expenses.length || Store.state.income.length || Store.state.clients.length;
    if (!hasData && !Store.state.demoDataLoaded && !localStorage.getItem("anstett_welcomed")) {
      localStorage.setItem("anstett_welcomed", "1");
      firstRunWelcome();
    } else if (Store.backupDue() && hasData) {
      setTimeout(() => UI.toast("💾 Backup reminder — export a JSON backup from Settings", "default", 5000), 1200);
    }
  }

  document.addEventListener("DOMContentLoaded", init);

  return { go, rerender, rerenderIfIdle, render, viewYear, yearsWithData, yearPickerHtml, refreshNav, quickAdd, tidyData };
})();
