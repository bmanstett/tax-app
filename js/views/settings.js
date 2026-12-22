/* =========================================================
   views/settings.js — business profile, tax assumptions,
   backup/restore, data tools, and the Audit Trail view.
   ========================================================= */
"use strict";

window.Views = window.Views || {};

Views.settings = {
  title: "Settings & Backup",
  render(el) {
    // `s` is only safe for reading while building the markup below. Every save handler
    // must go through live() instead: a background sync (Store.applySynced) swaps in a
    // brand-new state object, and writing to a captured one is silently thrown away.
    const live = () => Store.state.settings;
    const s = live();
    const rates = s.mileageRates || {};
    const ratesH2 = s.mileageRatesH2 || {};
    // every year with a rate set, plus this year and last (shown at the published rate until one is saved)
    const thisYear = new Date().getFullYear();
    const rateYears = [...new Set([...Object.keys(rates), ...Object.keys(ratesH2), thisYear, thisYear - 1].map(Number).filter(Boolean))].sort((a, b) => b - a);
    const rateInp = "width:92px;padding:8px;border:1px solid var(--border-strong);border-radius:8px;background:var(--bg-elev);color:var(--text)";
    const rateRowHtml = (y, r1, r2) => {
      const irs = Store.IRS_MILEAGE[y];
      // placeholders are what a blank box really means: the first falls back to the published
      // rate (or the latest known one); the published July 1 rate follows only while the first
      // box is blank or holds the published figure — any other rate there runs all year
      const ph1 = irs ? irs[0] : Store.mileageRate(y);
      const ph2 = irs && irs[1] && (!(Number(r1) > 0) || Math.abs(Number(r1) - irs[0]) < 0.0005) ? irs[1] : "—";
      return `<div style="display:flex;gap:8px;align-items:center;margin-bottom:7px;flex-wrap:wrap" data-rate-row="${y}">
        <span style="width:44px;font-weight:700">${y}</span>
        <input type="number" step="0.005" min="0" data-rate-year="${y}" value="${r1 ?? ""}" placeholder="${ph1}" style="${rateInp}" title="Rate for the year (or January–June)">
        <span style="font-size:12px;color:var(--text-3)">$/mi</span>
        <input type="number" step="0.005" min="0" data-rate-year-h2="${y}" value="${r2 ?? ""}" placeholder="${ph2}" style="${rateInp}" title="Rate from July 1 — only when the IRS changed it mid-year">
        <span style="font-size:12px;color:var(--text-3)">from Jul 1</span>
        ${irs ? `<span style="font-size:11.5px;color:var(--text-3)">IRS: ${irs.map(Store.fmtRate).join(" → ")}</span>`
          : Store.mileageRateKnown(y) ? "" : `<span style="font-size:11.5px;color:var(--amber)">not set — trips use ${Store.fmtRate(Store.mileageRate(y))} for now</span>`}
      </div>`;
    };

    function peExpiryBadge(expires) {
      if (!expires) return "";
      const dd = U.daysFromToday(expires);
      if (dd < 0) return UI.badge(`Expired ${-dd}d ago`, "red");
      if (dd <= 60) return UI.badge(`Renew — ${dd}d left`, "red");
      if (dd <= 183) return UI.badge(`Renew soon — ${dd}d`, "amber");
      return UI.badge("Current", "green");
    }
    function peRowHtml(state, number, expires) {
      const inp = "padding:8px;border:1px solid var(--border-strong);border-radius:8px;background:var(--bg-elev);color:var(--text)";
      return `<div class="pe-row" style="display:flex;gap:8px;align-items:center;margin-bottom:7px;flex-wrap:wrap">
        <input type="text" data-pe-state maxlength="2" value="${U.escapeHtml(state || "")}" placeholder="ST"
          style="width:52px;${inp};text-transform:uppercase;text-align:center">
        <input type="text" data-pe-num value="${U.escapeHtml(number || "")}" placeholder="PE / license number"
          style="flex:1;min-width:120px;${inp}">
        <label style="display:flex;align-items:center;gap:5px;font-size:11px;color:var(--text-3)">Exp
          <input type="date" data-pe-exp value="${U.escapeHtml(expires || "")}" title="License expiration date" style="${inp}"></label>
        <span data-pe-badge>${peExpiryBadge(expires)}</span>
        <button class="btn btn-sm btn-ghost" data-pe-remove type="button" title="Remove">✕</button>
      </div>`;
    }

    el.innerHTML = UI.pageHeader("Settings & Backup", "Business profile, tax assumptions, and data management. Data lives only in this browser — back up regularly.") + `
      <div class="grid-2">
        <div>
          <div class="card" data-own-save>
            <div class="card-title">🏢 Business profile</div>
            <div class="form-grid">
              <div class="field span-2"><label>Business name</label><input type="text" id="st-bizname" value="${U.escapeHtml(s.businessName)}"></div>
              <div class="field span-2"><label>Entity type (for your records)</label><input type="text" id="st-entity" value="${U.escapeHtml(s.entityType)}"></div>
              <div class="field"><label>Owner name</label><input type="text" id="st-owner" value="${U.escapeHtml(s.ownerName || "")}"></div>
              <div class="field"><label>Field engineer (default)</label><input type="text" id="st-engineer" value="${U.escapeHtml(s.engineerName || "")}"></div>
              <div class="field"><label>Company COA / certificate #</label><input type="text" id="st-coa" value="${U.escapeHtml(s.coaNumber || "")}"></div>
              <div class="field span-2">
                <label>PE numbers by state</label>
                <div id="st-pes">
                  ${(s.peNumbers || []).map(p => peRowHtml(p.state, p.number, p.expires)).join("")}
                </div>
                <button class="btn btn-sm" id="st-add-pe" type="button">＋ Add PE number</button>
                <div class="hint">One row per state license (e.g. VA — 0402068317). Add the expiration date to get a renewal alert within 6 months. Work order forms let you pick from this list, and PDF imports auto-match the loss-location state.</div>
              </div>
              <div class="field"><label>Business start date</label><input type="date" id="st-start" value="${U.escapeHtml(s.businessStartDate || "")}"></div>
              <div class="field"><label>Office / admin state</label>
                <select id="st-officestate">
                  <option value="">—</option>
                  ${SCHEMA.usStates.map(([c, n]) => `<option value="${c}" ${(s.officeState || "") === c ? "selected" : ""}>${c} — ${U.escapeHtml(n)}</option>`).join("")}
                </select></div>
              <div class="field span-2"><label>Default field-work split (% sourced to the inspection state)</label>
                <input type="number" min="0" max="100" step="5" id="st-fieldpct" value="${s.defaultFieldWorkPct ?? 50}">
                <div class="hint">When a job is inspected out of state, this much of its income is sourced to the inspection state and the rest to ${U.escapeHtml(s.officeState || "your office state")} — where the research, analysis, and report write-up happen. Each work order can override it. Confirm the split with your CPA.</div></div>
              <div class="field"><label>Home base (mileage start)</label><input type="text" id="st-homebase" value="${U.escapeHtml(s.homeBase || "")}"></div>
              <div class="field span-2"><label>Business address (shows on invoices)</label><textarea id="st-address">${U.escapeHtml(s.businessAddress || "")}</textarea></div>
              <div class="field"><label>Business email</label><input type="email" id="st-email" value="${U.escapeHtml(s.businessEmail || "")}"></div>
              <div class="field"><label>Business phone</label><input type="tel" id="st-phone" value="${U.escapeHtml(s.businessPhone || "")}"></div>
              <div class="field"><label>Default hourly rate</label><input type="number" step="0.01" id="st-rate" value="${s.defaultHourlyRate || ""}"></div>
              <div class="field"><label>Default payment terms</label>
                <select id="st-terms">${SCHEMA.paymentTermsOptions.map(o => `<option ${s.defaultPaymentTerms === o ? "selected" : ""}>${o}</option>`).join("")}</select></div>
            </div>
            <button class="btn btn-primary" id="st-save-profile">Save profile</button>
          </div>

          <div class="card" data-own-save>
            <div class="card-title">🧮 Tax assumptions</div>
            <div class="card-sub">Used for reserve estimates only. Set with your CPA. Estimates ≠ advice.</div>
            <div class="form-grid">
              <div class="field"><label>Tax year in view</label><input type="text" value="${App.viewYear()}" disabled>
                <div class="hint">Follows the calendar: on January 1 every page moves to the new year. To look at another year, use the year menu at the top of the Dashboard, Income or Expenses page.</div></div>
              <div class="field"><label>SE tax rate % (of 92.35% of net)</label><input type="number" step="0.1" id="st-se" value="${s.seTaxRatePct}"></div>
              <div class="field"><label>Federal reserve % of net</label><input type="number" step="0.5" id="st-fed" value="${s.federalReservePct}"></div>
              <div class="field"><label>State reserve % of net</label><input type="number" step="0.5" id="st-state" value="${s.stateReservePct}"></div>
              <div class="field"><label>Large-expense review threshold ($)</label><input type="number" id="st-large" value="${s.largeExpenseThreshold}"></div>
              <div class="field"><label>Backup reminder (days)</label><input type="number" id="st-bakdays" value="${s.backupReminderDays}"></div>
            </div>
            <div class="form-section-title" style="grid-column:auto">Standard mileage rate by tax year ($/mile)</div>
            <div id="st-rates">
              ${rateYears.map(y => rateRowHtml(y, rates[y], ratesH2[y])).join("")}
            </div>
            <button class="btn btn-sm" id="st-add-rate" style="margin-bottom:10px">＋ Add year</button>
            <button class="btn btn-sm" id="st-irs-rates" style="margin-bottom:10px">Use the IRS rates</button>
            <div class="hint" style="font-size:11.5px;color:var(--text-3);margin-bottom:10px">Leave a year blank to use the published IRS rate. The second box is only for a year the IRS changed the rate mid-year (2026: 72.5¢ through June, 76¢ from July 1) — trips are priced by their date. A rate of your own in the first box, with the second left blank, applies all year. Check irs.gov each January and confirm with your CPA.</div>
            <button class="btn btn-primary" id="st-save-tax">Save tax assumptions</button>
          </div>
        </div>

        <div>
          <div class="card" id="st-sync-card" data-own-save>
            <div class="card-title">☁️ Phone & desktop sync</div>
            ${Sync.config.enabled ? `
              <div class="card-sub">Syncing with <strong>${U.escapeHtml(Sync.config.repoFull)}</strong> (private GitHub repo).
                ${Sync.config.lastSyncAt ? `Last sync: ${U.fmtDateTime(Sync.config.lastSyncAt)}.` : "First sync pending."}
                ${Sync.lastError ? `<div style="color:var(--red);font-weight:700;margin-top:4px">${U.escapeHtml(Sync.lastError)}</div>` : ""}
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">
                <button class="btn btn-primary" id="st-sync-now">🔄 Sync now</button>
                <button class="btn" id="st-sync-off">Turn off on this device</button>
              </div>
              <div class="hint" style="font-size:11.5px;color:var(--text-3)">Changes sync automatically — when the app opens, a few seconds after every edit, and every few minutes while open. Receipts included. Turning sync off keeps all data on this device.</div>
            ` : `
              <div class="card-sub">Keep this device and your other devices on the same books automatically — work orders, expenses, receipts, everything. Data goes to a <strong>private</strong> GitHub repo that only your account can see.</div>
              <div class="field" style="margin-bottom:8px">
                <label>GitHub access token</label>
                <input type="password" id="st-sync-token" placeholder="github_pat_… " autocomplete="off">
              </div>
              <div class="field" style="margin-bottom:8px">
                <label>Data repository</label>
                <input type="text" id="st-sync-repo" value="bmanstett/tax-app-data">
              </div>
              <button class="btn btn-primary" id="st-sync-enable">Turn on sync</button>
              <div class="hint" style="font-size:11.5px;color:var(--text-3);margin-top:8px">
                <strong>One-time setup (same token on every device):</strong><br>
                1. Open <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">github.com/settings/personal-access-tokens/new</a> (sign in as the account that owns the data repo).<br>
                2. Name it <em>tax-app-sync</em>, set Expiration to <em>Custom → 1 year out</em>.<br>
                3. Repository access → <em>Only select repositories</em> → pick <em>tax-app-data</em>.<br>
                4. Permissions → Repository permissions → <em>Contents</em> → <em>Read and write</em>.<br>
                5. Generate, copy the token, and paste it above — here and once on each other device.
              </div>
            `}
          </div>

          <div class="card" id="st-inbox-card">
            <div class="card-title">📥 Ledger — work-order &amp; expense inbox (this computer)</div>
            ${!Inbox.supported() ? `
              <div class="card-sub">Needs Chrome or Edge on the computer that holds your Work Orders folder. Your phone gets these work orders, expenses and utility bills through sync.</div>
            ` : `
              <div class="card-sub" id="st-inbox-status">Checking…</div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px" id="st-inbox-actions"></div>
              <div class="hint" style="font-size:11.5px;color:var(--text-3)">Dispatch (the intake agent) files each FCGA work-order email into <em>Work Orders\\CYxx\\P#…</em> with a <em>job.json</em>. The app picks those up when it opens, adds new work orders with the PDF attached (and asks how you'll get to each one — IRS mileage or expenses), and applies FCGA revisions to fields you haven't changed yourself. It also logs the expenses the Crew files in <em>Work Orders\\CYxx\\Receipts</em> (a receipt plus a matching <em>.expense.json</em>), with the receipt attached. The house's utility bills it files in <em>Receipts\\Home Office</em> (a bill plus a matching <em>.office.json</em>) go into the Home Office section's utility-bill log, never into expenses. Choose your <strong>Work Orders</strong> folder once; if the browser asks, pick <em>Allow on every visit</em>.</div>
            `}
          </div>

          <div class="card">
            <div class="card-title">💾 Backup & restore</div>
            <div class="card-sub">${s.lastBackupAt ? `Last backup: ${U.fmtDateTime(s.lastBackupAt)}` : "No backup exported yet"} ${Store.backupDue() ? UI.badge("Backup due", "amber") : UI.badge("Backed up recently", "green")}</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">
              <button class="btn btn-primary" id="st-export">⬇️ Export JSON backup</button>
              <button class="btn" id="st-import">⬆️ Import / restore JSON</button>
              <input type="file" id="st-import-file" accept=".json,application/json" style="display:none">
            </div>
            <div class="hint" style="font-size:11.5px;color:var(--text-3)">The backup includes every record — clients, work orders, invoices, income, expenses, mileage, receipts (with attachments), assets, contractors, home office, tax data, settings, and the audit log. Store copies somewhere safe (cloud drive, external disk).</div>
          </div>

          <div class="card">
            <div class="card-title">🔄 App version</div>
            <div class="card-sub">Running <strong>${U.escapeHtml(AppUpdate.version || "—")}</strong>. New versions load automatically the next time you open the app — this checks right now, and the banner tells you when one is waiting.</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button class="btn" id="st-check-update">Check for updates</button>
            </div>
          </div>

          <div class="card">
            <div class="card-title">🩺 Data health</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
              <button class="btn" id="st-integrity">Run integrity check</button>
              <button class="btn" id="st-dupes">Review duplicates</button>
              <button class="btn" id="st-fix-paid">Complete paid-invoice payment info</button>
              <button class="btn" id="st-fix-incdates">Sync income dates to invoice payments</button>
              <button class="btn" id="st-fix-states">Set work states from loss locations</button>
              <button class="btn" id="st-fix-mileage">🚗 Log mileage for paid jobs</button>
            </div>
            <div class="hint" style="font-size:11.5px;color:var(--text-3);margin-bottom:8px">“Sync income dates” re-dates each invoice-linked income entry to that invoice’s <strong>payment date</strong>, so the monthly charts and the tax year land where the invoice was actually paid. It shows you the list before changing anything.</div>
            <div id="st-health-out"></div>
          </div>

          <div class="card">
            <div class="card-title">🧪 Demo data</div>
            <div class="card-sub">${Store.state.demoDataLoaded ? "Demo data has been loaded into this browser." : "Explore the app with realistic sample records."}</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              ${!Store.state.demoDataLoaded && !Store.state.workOrders.length ? `<button class="btn" id="st-demo-load">Load demo data</button>` : ""}
              <button class="btn btn-danger" id="st-reset">🗑️ Clear ALL data</button>
            </div>
          </div>

          <div class="card">
            <div class="card-title">🔒 Locked tax years</div>
            ${Store.state.lockedYears.length
              ? Store.state.lockedYears.map(y => `<div class="score-line"><span>Tax year ${y}</span><span>${UI.badge("Locked", "red")}</span></div>`).join("") +
                `<div class="hint" style="font-size:11.5px;color:var(--text-3);margin-top:6px">Unlock from the Taxes page (with confirmation).</div>`
              : `<div class="card-sub">No years locked. Lock a year from the Taxes page after your CPA export.</div>`}
          </div>

          <div class="disclaimer">${U.escapeHtml(SCHEMA.DISCLAIMER)}</div>
        </div>
      </div>`;

    const g = id => el.querySelector(id);

    // Work-order inbox card (filled in async: the remembered folder lives in IndexedDB)
    async function paintInbox() {
      const status = g("#st-inbox-status"), actions = g("#st-inbox-actions");
      if (!status || !actions) return;
      const name = await Inbox.folderName();
      const last = Inbox.last;
      const btn = (id, label, primary) => `<button class="btn ${primary ? "btn-primary" : ""}" id="${id}">${label}</button>`;
      if (name === null) {
        status.innerHTML = "Not set up on this computer yet.";
        actions.innerHTML = btn("st-inbox-choose", "📁 Choose Work Orders folder", true);
      } else {
        const esc = U.escapeHtml, { problems = [], leftOut = [] } = last || {}, news = Inbox.recent;
        const lastTxt = !last ? "Not checked yet this session."
          : last.needsPermission ? `<span style="color:var(--amber);font-weight:700">Needs your OK — click Check now.</span>`
          : last.error ? `<span style="color:var(--red);font-weight:700">${esc(last.error)}</span>`
          : `Last check ${U.fmtDateTime(last.at)}${last.imported.length || problems.length ? "" : " — nothing new"}.`;
        status.innerHTML = `Watching <strong>${esc(name)}</strong>. ${lastTxt}` +
          (problems.length ? `<div class="inbox-list"><strong style="color:var(--amber)">⚠️ Left alone until it's fixed</strong>
            <ul>${problems.map(r => `<li><strong>${esc(r.label)}</strong>: ${esc(r.text)}</li>`).join("")}</ul></div>` : "") +
          (news.length ? `<div class="inbox-list"><strong>Since the app was opened</strong>
            <ul>${news.map(r => `<li><strong>${esc(r.label)}</strong> (${esc(r.kind)})${r.text ? `: ${esc(U.truncate(r.text, 160))}` : ""}</li>`).join("")}</ul></div>` : "") +
          (leftOut.length ? `<div class="inbox-list"><strong>Deleted in the app, so not added again</strong>
            <ul>${leftOut.map(r => `<li><strong>${esc(r.label)}</strong>${r.who ? ` · ${esc(r.who)}` : ""} · deleted ${esc(U.fmtDate(U.localDateOf(r.at)))}
              <button type="button" class="btn btn-sm" data-inbox-back="${esc(r.pn)}">Add it back</button></li>`).join("")}</ul></div>` : "");
        actions.innerHTML = btn("st-inbox-scan", "📥 Check now", true) + btn("st-inbox-choose", "Change folder") + btn("st-inbox-off", "Stop watching");
      }
      const run = async fn => {
        try { await fn(); } catch (e) { if (e && e.name !== "AbortError") UI.toast("Inbox: " + (e.message || e), "error", 6000); }
        paintInbox();
      };
      const c = g("#st-inbox-choose"), sc = g("#st-inbox-scan"), off = g("#st-inbox-off");
      if (c) c.addEventListener("click", () => run(() => Inbox.choose()));
      if (sc) sc.addEventListener("click", () => run(() => Inbox.scan({ interactive: true })));
      if (off) off.addEventListener("click", () => run(async () => { await Inbox.disconnect(); UI.toast("Inbox turned off on this computer"); }));
      status.querySelectorAll("[data-inbox-back]").forEach(b => b.addEventListener("click", () => {
        b.disabled = true;
        run(() => Inbox.addBack(b.getAttribute("data-inbox-back")));
      }));
    }
    if (Inbox.supported()) paintInbox();

    // PE numbers editor — auto-saves on every change (no separate button needed)
    function readPeNumbers() {
      return [...el.querySelectorAll("#st-pes .pe-row")].map(row => ({
        state: row.querySelector("[data-pe-state]").value.trim().toUpperCase(),
        number: row.querySelector("[data-pe-num]").value.trim(),
        expires: U.readDate(row.querySelector("[data-pe-exp]")).iso,
      })).filter(p => p.number);
    }
    function savePeNumbers() {
      if (UI.halfTyped(el.querySelectorAll("#st-pes [data-pe-exp]"))) return;   // a date without its year would save as no date
      const peNumbers = readPeNumbers();
      const cur = live();
      cur.peNumbers = peNumbers;
      cur.peNumber = peNumbers.length ? peNumbers[0].number : "";
      Store.markSettingsChanged();   // persists + stamps for sync
      // (a row with no number yet isn't saved, and still counts as unsaved)
      el.querySelectorAll("#st-pes .pe-row").forEach(row => { if (row.querySelector("[data-pe-num]").value.trim()) row.querySelectorAll("input").forEach(UI.settle); });
      App.refreshNav();
    }
    g("#st-add-pe").addEventListener("click", () => {
      g("#st-pes").insertAdjacentHTML("beforeend", peRowHtml("", "", ""));
    });
    g("#st-pes").addEventListener("click", e => {
      const btn = e.target.closest("[data-pe-remove]");
      if (btn) { btn.closest(".pe-row").remove(); savePeNumbers(); }
    });
    g("#st-pes").addEventListener("input", e => {
      const exp = e.target.closest("[data-pe-exp]");
      if (exp) { const b = exp.closest(".pe-row").querySelector("[data-pe-badge]"); if (b) b.innerHTML = peExpiryBadge(U.readDate(exp).problem ? "" : U.readDate(exp).iso); }
    });
    // save when a field loses focus (change fires on blur for text + on pick for date)
    const midDate = box => box.matches("[data-pe-exp]") && !!U.readDate(box).problem;
    g("#st-pes").addEventListener("change", e => {
      if (e.target === document.activeElement && midDate(e.target)) return;   // a date box says "change" at every digit of the year
      savePeNumbers();
    });
    g("#st-pes").addEventListener("focusout", e => { if (midDate(e.target)) UI.toast(U.readDate(e.target).problem, "error", 4500); });

    /* Both cards save only the boxes that were changed. The profile syncs as one piece, and this
       page may have been drawn before the other device's last change came in: writing every box
       back put the old values over it. */
    const text = b => b.value.trim(), num = b => Number(b.value) || 0;
    /** The changed boxes of a card → the settings they stand for, or null when one is half typed. */
    function changedBoxes(map) {
      const boxes = Object.entries(map).map(([key, [id, read]]) => ({ key, box: g(id), read }));
      if (UI.halfTyped(boxes.map(b => b.box))) return null;
      const changed = boxes.filter(b => UI.touched(b.box));
      return { values: Object.fromEntries(changed.map(b => [b.key, b.read(b.box)])), done: () => changed.forEach(b => UI.settle(b.box)) };
    }

    g("#st-save-profile").addEventListener("click", () => {
      const cur = live();
      const c = changedBoxes({
        businessName: ["#st-bizname", b => text(b) || cur.businessName],
        entityType: ["#st-entity", text],
        ownerName: ["#st-owner", text],
        engineerName: ["#st-engineer", text],
        coaNumber: ["#st-coa", text],
        businessStartDate: ["#st-start", b => U.readDate(b).iso],
        officeState: ["#st-officestate", b => b.value],
        defaultFieldWorkPct: ["#st-fieldpct", b => Math.min(Math.max(num(b), 0), 100)],
        homeBase: ["#st-homebase", text],
        businessAddress: ["#st-address", b => b.value],
        businessEmail: ["#st-email", text],
        businessPhone: ["#st-phone", text],
        defaultHourlyRate: ["#st-rate", num],
        defaultPaymentTerms: ["#st-terms", b => b.value],
      });
      if (!c) return;
      if (!Object.keys(c.values).length) { UI.toast("Nothing here has changed since it was last saved"); return; }
      Object.assign(cur, c.values);
      Store.markSettingsChanged(); UI.toast("Profile saved", "success"); App.refreshNav();
      c.done();
    });

    g("#st-save-tax").addEventListener("click", () => {
      const cur = live();
      const c = changedBoxes({
        seTaxRatePct: ["#st-se", num],
        federalReservePct: ["#st-fed", num],
        stateReservePct: ["#st-state", num],
        largeExpenseThreshold: ["#st-large", b => num(b) || 2500],
        backupReminderDays: ["#st-bakdays", b => num(b) || 14],
      });
      if (!c) return;
      const rateBoxes = [...el.querySelectorAll("[data-rate-year], [data-rate-year-h2]")];
      if (UI.halfTyped(rateBoxes)) return;
      const changedRates = rateBoxes.filter(UI.touched);
      if (!changedRates.length && !Object.keys(c.values).length) { UI.toast("Nothing here has changed since it was last saved"); return; }
      const rateSets = { mileageRates: { ...(cur.mileageRates || {}) }, mileageRatesH2: { ...(cur.mileageRatesH2 || {}) } };
      changedRates.forEach(b => {
        const h2 = b.hasAttribute("data-rate-year-h2"), set = rateSets[h2 ? "mileageRatesH2" : "mileageRates"];
        const y = Number(b.getAttribute(h2 ? "data-rate-year-h2" : "data-rate-year")), v = Number(b.value);
        if (v > 0) set[y] = v; else delete set[y];   // a blank year falls back to the published IRS rate
      });
      Object.assign(cur, c.values, changedRates.length ? rateSets : {});
      Store.logAudit("updated", "settings", { id: "assumptions" }, [{ field: "taxAssumptions", from: "", to: "updated" }]);
      Store.markSettingsChanged(); UI.toast("Tax assumptions saved", "success"); App.refreshNav();
      c.done();
      // the rate rows again, with what their blanks mean now (nothing else on the page is redrawn: it may hold typing)
      const years = new Set([...rateBoxes.map(b => Number(b.getAttribute("data-rate-year") || b.getAttribute("data-rate-year-h2")))]);
      g("#st-rates").innerHTML = [...years].sort((a, b) => b - a).map(y => rateRowHtml(y, rateSets.mileageRates[y], rateSets.mileageRatesH2[y])).join("");
    });

    g("#st-add-rate").addEventListener("click", () => {
      const y = prompt("Tax year for the new rate (e.g. " + (thisYear + 1) + "):", String(thisYear + 1));
      const yr = Number(y);
      if (!yr || yr < 2000 || yr > 2100) return;
      if (el.querySelector(`[data-rate-row="${yr}"]`)) return;   // already listed
      el.querySelector("#st-rates").insertAdjacentHTML("beforeend", rateRowHtml(yr, "", ""));
    });
    g("#st-rates").addEventListener("input", e => {
      const y = e.target.getAttribute("data-rate-year");
      if (!y) return;
      const irs = Store.IRS_MILEAGE[y], h2 = el.querySelector(`[data-rate-year-h2="${y}"]`), v = Number(e.target.value);
      if (h2) h2.placeholder = irs && irs[1] && (!(v > 0) || Math.abs(v - irs[0]) < 0.0005) ? irs[1] : "—";
    });
    // fill every listed year the IRS has published — still needs "Save tax assumptions"
    g("#st-irs-rates").addEventListener("click", () => {
      let n = 0;
      el.querySelectorAll("[data-rate-row]").forEach(row => {
        const irs = Store.IRS_MILEAGE[Number(row.getAttribute("data-rate-row"))];
        if (!irs) return;
        row.querySelector("[data-rate-year]").value = irs[0];
        row.querySelector("[data-rate-year-h2]").value = irs[1] || "";
        n++;
      });
      UI.toast(n ? "IRS rates filled in — tap “Save tax assumptions” to keep them" : "No published rate on file for these years", n ? "success" : "default", 4500);
    });

    /* ---- sync ---- */
    const syncEnable = g("#st-sync-enable");
    if (syncEnable) syncEnable.addEventListener("click", async () => {
      const token = g("#st-sync-token").value.trim();
      const repo = g("#st-sync-repo").value.trim();
      if (!token) { UI.toast("Paste the access token first", "error"); return; }
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { UI.toast("Repository should look like owner/name", "error"); return; }
      // demo data on a device that has never synced would be merged into the real books everywhere
      if (Store.state.demoDataLoaded && !Sync.config.lastSyncAt) {
        const go = await UI.confirm("Demo data is on this device",
          "Turning sync on now merges the sample clients, work orders, income, expenses and tax payments into your real books on every device, and replaces your real home-office numbers with the sample ones. Clear it first: Demo data → <strong>Clear ALL data</strong>, then turn sync on.",
          { danger: true, confirmLabel: "Sync the demo data anyway" });
        if (!go) return;
      }
      syncEnable.disabled = true; syncEnable.textContent = "Connecting…";
      try {
        await Sync.enable(repo, token);
        UI.toast("Sync is on — this device now stays up to date automatically", "success", 5000);
        App.rerender();
      } catch (err) {
        UI.toast(err.message, "error", 8000);
        syncEnable.disabled = false; syncEnable.textContent = "Turn on sync";
      }
    });
    const syncNow = g("#st-sync-now");
    if (syncNow) syncNow.addEventListener("click", async () => {
      syncNow.disabled = true; syncNow.textContent = "Syncing…";
      await Sync.now();
      if (!App.rerenderIfIdle()) { syncNow.disabled = false; syncNow.textContent = "🔄 Sync now"; }   // something typed here isn't saved yet
    });
    const syncOff = g("#st-sync-off");
    if (syncOff) syncOff.addEventListener("click", async () => {
      const ok = await UI.confirm("Turn off sync on this device?",
        "This device stops sending and receiving changes. Nothing is deleted — local data stays, and other devices keep syncing.", { confirmLabel: "Turn off" });
      if (ok) { Sync.disable(); UI.toast("Sync turned off on this device"); App.rerender(); }
    });

    /* ---- backup / restore ---- */
    g("#st-export").addEventListener("click", async () => {
      UI.toast("Preparing backup…");
      const json = await Store.exportJSON(true);
      U.download(`anstett-books-backup-${U.todayISO()}.json`, json);
      Store.markBackedUp();
      // the year-end checklist asks for a backup of the finished year: last year while it's still
      // being closed (January to April), this year once December is here
      const today = U.todayISO(), y = U.yearOf(today);
      const closing = today.slice(5) < "05-01" && !Store.isYearLocked(y - 1) ? y - 1 : today.slice(5, 7) === "12" ? y : null;
      if (closing) Store.setYearCheck(closing, "backup", true);
      UI.toast("Backup exported ✓", "success");
      setTimeout(() => App.rerenderIfIdle(), 400);
    });

    g("#st-import").addEventListener("click", () => g("#st-import-file").click());
    g("#st-import-file").addEventListener("change", async e => {
      const file = e.target.files[0];
      if (!file) return;
      const text = await file.text();
      // validate before scary confirm
      let parsed = null, errs = ["Could not parse file."];
      try { parsed = JSON.parse(text); errs = Store.validateImport(parsed); } catch (err) { errs = ["Invalid JSON: " + err.message]; }
      if (errs.length) { UI.toast("Import blocked: " + errs[0], "error", 6000); e.target.value = ""; return; }
      const counts = parsed.data || parsed;
      const syncOn = Sync.config.enabled;
      const ok = await UI.confirm("Restore from backup?",
        `This <strong>replaces all current data</strong> with the backup${parsed.exportedAt ? ` from <strong>${U.fmtDateTime(parsed.exportedAt)}</strong>` : ""}: ` +
        `${(counts.workOrders || []).length} work orders, ${(counts.invoices || []).length} invoices, ${(counts.expenses || []).length} expenses, ${(counts.income || []).length} income entries, ${(counts.mileage || []).length} trips. This cannot be undone.` +
        (syncOn ? "<br><br><strong>Sync is on:</strong> the restored records also replace the copies on your other devices. Records added after this backup are kept." : ""),
        { danger: true, confirmLabel: "Replace my data", requireText: "RESTORE" });
      e.target.value = "";
      if (!ok) return;
      try {
        await Store.importJSON(text, { asNewest: syncOn });
        UI.toast("Backup restored ✓", "success");
        UI.clearListState();   // old filters would point at records that are gone
        WO.reseedArrivals();   // and the restored jobs aren't "new arrivals" to be asked about
        App.go("dashboard");
      } catch (err) { UI.toast("Import failed: " + err.message, "error", 7000); }
    });

    /* ---- data health ---- */
    g("#st-integrity").addEventListener("click", () => {
      const issues = Store.integrityCheck();
      g("#st-health-out").innerHTML = issues.length
        ? `<div style="font-size:12.5px;font-weight:700;color:var(--red);margin-bottom:5px">${issues.length} issue(s):</div>` +
          issues.map(i => `<div style="font-size:12.5px;color:var(--text-2);padding:3px 0;border-bottom:1px dashed var(--border)">• ${U.escapeHtml(i)}</div>`).join("")
        : `<div style="font-size:13px;color:var(--green);font-weight:700">✓ No integrity issues found.</div>`;
    });
    g("#st-fix-incdates").addEventListener("click", async () => {
      const out = g("#st-health-out");
      const moves = Store.state.invoices.flatMap(inv => Invoices.entriesToMove(inv).map(entry => ({ inv, entry })));
      const undated = Store.state.invoices.filter(i => i.status === "Paid" && !i.paymentDate).length;
      const undatedNote = undated ? `<div class="hint" style="font-size:12px;color:var(--amber);margin-top:5px">${undated} paid invoice${undated > 1 ? "s have" : " has"} no payment date — tap “Complete paid-invoice payment info” first, then run this again.</div>` : "";
      if (!moves.length) {
        out.innerHTML = `<div style="font-size:13px;font-weight:700;color:var(--text-2)">No changes — income dates already match invoice payment dates.</div>` + undatedNote;
        return;
      }
      // a date you corrected on the income entry itself may be the right one, so show the list
      // first — above all where the money would change tax years
      const esc = U.escapeHtml, crosses = m => U.yearOf(m.entry.date) !== U.yearOf(m.inv.paymentDate);
      const n = moves.length, ny = moves.filter(crosses).length;
      const ok = await UI.confirm(`Re-date ${n} income entr${n > 1 ? "ies" : "y"}?`,
        `Each moves to its invoice's payment date.${ny ? ` <strong>${ny} would change tax year.</strong>` : ""} If the date on an income entry is the right one, cancel, open its invoice, and correct the payment date there.
        <div style="max-height:220px;overflow:auto;margin-top:10px">${U.sortBy(moves, m => (crosses(m) ? 0 : 1)).map(m => `<div style="font-size:12.5px;padding:3px 0;border-bottom:1px dashed var(--border)">${esc(m.inv.invoiceNumber || "Invoice")} · ${esc(U.money(m.entry.amount))}: ${esc(U.fmtDate(m.entry.date))} → ${esc(U.fmtDate(m.inv.paymentDate))}${crosses(m) ? ` <strong style="color:var(--amber)">${U.yearOf(m.entry.date) || "?"} → ${U.yearOf(m.inv.paymentDate)}</strong>` : ""}</div>`).join("")}</div>`,
        { confirmLabel: `Re-date ${n > 1 ? "them" : "it"}` });
      if (!ok) return;
      // (only what still is as it was listed: a sync may have corrected either date meanwhile)
      const done = moves.filter(m => {
        const inv = Store.get("invoice", m.inv.id), entry = Store.get("income", m.entry.id);
        return inv && entry && inv.paymentDate === m.inv.paymentDate && entry.date === m.entry.date && Store.update("income", entry.id, { date: inv.paymentDate });
      }).length;
      out.innerHTML = `<div style="font-size:13px;font-weight:700;color:${done ? "var(--green)" : "var(--amber)"}">${done ? `✓ Re-dated ${done} income entr${done > 1 ? "ies" : "y"} to match invoice payment dates.` : "Nothing changed."}${done < n ? ` ${n - done} left alone — in a locked tax year, or changed meanwhile.` : ""}</div>` + undatedNote;
      if (done) UI.toast(`Updated ${done} income date${done > 1 ? "s" : ""}`, "success");
      App.refreshNav();
    });
    // backfill: read the inspection state off each work order's loss-location address
    g("#st-fix-states").addEventListener("click", () => {
      const cur = live();
      if (!cur.officeState) {
        g("#st-health-out").innerHTML = `<div style="font-size:12.5px;color:var(--red);font-weight:700">Set your office / admin state in the Business profile above first, then run this.</div>`;
        return;
      }
      const todo = Store.all("workOrder").filter(w => !w.workState && String(w.lossLocation || "").trim());
      let filled = 0;
      const unreadable = [], lockedOut = [];
      todo.forEach(w => {
        const name = w.woNumber || w.projectNumber || "(unnumbered)";
        const code = SCHEMA.stateFromAddress(w.lossLocation);
        if (!code) { unreadable.push(name); return; }
        if (Store.update("workOrder", w.id, {
          workState: code,
          officeState: w.officeState || cur.officeState,
          fieldWorkPct: w.fieldWorkPct == null || w.fieldWorkPct === "" ? (cur.defaultFieldWorkPct ?? 50) : w.fieldWorkPct,
        })) filled++; else lockedOut.push(name);
      });
      g("#st-health-out").innerHTML =
        `<div style="font-size:13px;font-weight:700;color:${filled ? "var(--green)" : "var(--text-2)"}">${filled
          ? `✓ Set the field state on ${filled} work order${filled > 1 ? "s" : ""} from their loss-location addresses. Linked income now sources to the right state.`
          : todo.length ? "No states could be read from the remaining loss-location addresses." : "Every work order with a loss location already has a field state."}</div>` +
        (unreadable.length ? `<div class="hint" style="font-size:12px;color:var(--amber);margin-top:5px">No state found in the address for: ${U.escapeHtml(unreadable.slice(0, 12).join(", "))}${unreadable.length > 12 ? ` and ${unreadable.length - 12} more` : ""} — set those by hand on each work order.</div>` : "") +
        (lockedOut.length ? `<div class="hint" style="font-size:12px;color:var(--amber);margin-top:5px">In a locked tax year, left unchanged: ${U.escapeHtml(lockedOut.slice(0, 12).join(", "))}${lockedOut.length > 12 ? ` and ${lockedOut.length - 12} more` : ""} — unlock the year on the Taxes page to set them.</div>` : "") +
        `<div class="hint" style="font-size:12px;color:var(--text-3);margin-top:5px">Review each job afterwards: this reads the address only, so a job you inspected somewhere other than the loss address needs a manual fix.</div>`;
      if (filled) { UI.toast(`Set the work state on ${filled} work order${filled > 1 ? "s" : ""}`, "success"); App.refreshNav(); }
    });
    // backfill: home-office round trip on every paid IRS-mileage job that has no mileage logged
    g("#st-fix-mileage").addEventListener("click", async () => {
      const btn = g("#st-fix-mileage");
      const out = g("#st-health-out");
      if (!WO.routeStart()) {
        out.innerHTML = `<div style="font-size:12.5px;color:var(--red);font-weight:700">Set your <strong>Home base</strong> (a full street address) in the Business profile above first — that's where every trip starts from.</div>`;
        return;
      }
      // The jobs nothing gets logged for, named rather than skipped silently: paid jobs that
      // don't say IRS mileage or expenses yet, and IRS-mileage jobs that can't have a trip
      // (no loss location to route to, or a trip date in a locked tax year).
      const woList = ws => U.escapeHtml(ws.slice(0, 8).map(w => w.woNumber || "(unnumbered)").join(", ")) + (ws.length > 8 ? ` and ${ws.length - 8} more` : "");
      const missingTrip = () => Store.all("workOrder").filter(w => w.travelMethod === SCHEMA.travelMethods.MILEAGE && WO.tripReady(w));
      const tripLocked = w => Store.isYearLocked(U.yearOf(WO.tripDateFor(w)));
      const travelNotes = () => {
        const undecided = WO.travelChoicePending().length;
        const locked = missingTrip().filter(tripLocked);
        const noAddress = missingTrip().filter(w => !tripLocked(w) && !WO.lossAddress(w));
        const line = (html, extra = "") => `<div class="hint" style="font-size:12px;color:var(--amber);margin-top:6px${extra}">${html}</div>`;
        return (undecided ? line(`<span>${undecided} job${undecided > 1 ? "s don't" : " doesn't"} say IRS mileage or expenses yet — nothing is logged for ${undecided > 1 ? "them" : "it"} until you choose.</span>
            <button class="btn btn-sm" type="button" data-travel-choose>Choose now</button>`, ";display:flex;gap:8px;align-items:center;flex-wrap:wrap") : "") +
          (noAddress.length ? line(`${noAddress.length} paid IRS-mileage job${noAddress.length > 1 ? "s have" : " has"} no loss-location address to route to: ${woList(noAddress)} — add the address, or log the trip by hand.`) : "") +
          (locked.length ? line(`${locked.length} paid IRS-mileage job${locked.length > 1 ? "s have" : " has"} no trip, and the trip date is in a locked tax year: ${woList(locked)} — unlock the year (Taxes) to log ${locked.length > 1 ? "them" : "it"}.`) : "");
      };
      // answering the chooser refreshes just these lines — rebuilding Settings would throw
      // away the results above and anything typed but not yet saved on this page
      const paintNotes = () => {
        const box = out.querySelector("[data-travel-notes]");
        if (!box) return;
        box.innerHTML = travelNotes();
        const b = box.querySelector("[data-travel-choose]");
        if (b) b.addEventListener("click", () => WO.openTravelChooser(WO.travelChoicePending(), { onDone: () => { paintNotes(); App.refreshNav(); } }));
      };
      const notesBox = `<div data-travel-notes></div>`;
      WO.skipClear();  // retry anything a background sweep gave up on
      const todo = WO.pendingAutoMileage();
      if (!todo.length) {
        const stuck = missingTrip().filter(w => tripLocked(w) || !WO.lossAddress(w)).length;
        out.innerHTML = (stuck
          ? `<div style="font-size:13px;color:var(--text-2);font-weight:700">Nothing more can be logged automatically right now.</div>`
          : `<div style="font-size:13px;color:var(--green);font-weight:700">✓ Every paid IRS-mileage job already has its trip logged.</div>`) + notesBox;
        paintNotes();
        return;
      }
      btn.disabled = true;
      const label = btn.textContent;
      const res = await WO.backfillPaidMileage({
        onProgress: (n, total, w) => {
          btn.textContent = `Calculating ${n}/${total}…`;
          out.innerHTML = `<div style="font-size:12.5px;color:var(--text-2)">Routing ${U.escapeHtml(w.woNumber || "work order")} — ${n} of ${total}. Each address is looked up once a second (free OpenStreetMap routing), so this takes a moment.</div>`;
        },
      });
      btn.disabled = false; btn.textContent = label;
      out.innerHTML =
        `<div style="font-size:13px;font-weight:700;color:${res.logged ? "var(--green)" : "var(--text-2)"}">${res.logged
          ? `✓ Logged ${res.logged} round trip${res.logged > 1 ? "s" : ""} from your home office — ${U.num(res.miles, 0)} miles total. Review them under Mileage and adjust any where you took a different route.`
          : "No trips were logged."}</div>` +
        (res.failed.length ? `<div class="hint" style="font-size:12px;color:var(--amber);margin-top:5px">Couldn't route ${res.failed.length} job(s): ${U.escapeHtml(res.failed.slice(0, 8).map(f => `${f.wo.woNumber || "(unnumbered)"} — ${f.reason}`).join(" · "))}${res.failed.length > 8 ? ` and ${res.failed.length - 8} more` : ""}. Fix the loss-location address on those, or log the trip by hand.</div>` : "") +
        notesBox +
        `<div class="hint" style="font-size:12px;color:var(--text-3);margin-top:5px">From now on this happens on its own: every job is asked IRS mileage or expenses the moment it comes in (and again when it's paid, if it still isn't set), and IRS mileage logs the round trip for you once the job is paid.</div>`;
      paintNotes();
      if (res.logged) { UI.toast(`Logged ${res.logged} trip${res.logged > 1 ? "s" : ""} — ${U.num(res.miles, 0)} mi`, "success", 5000); App.refreshNav(); }
    });
    g("#st-check-update").addEventListener("click", async () => {
      const btn = g("#st-check-update");
      btn.disabled = true; btn.textContent = "Checking…";
      await AppUpdate.check({ silent: false });
      btn.disabled = false; btn.textContent = "Check for updates";
    });
    g("#st-dupes").addEventListener("click", () => {
      const all = Store.findDuplicates({ includeIgnored: true }), open = all.filter(p => !p.ignored).length;
      if (!open) g("#st-health-out").innerHTML = `<div style="font-size:13px;color:var(--green);font-weight:700">✓ No duplicates detected.${all.length ? ` ${all.length} pair${all.length > 1 ? "s" : ""} you kept can be looked at again.` : ""}</div>`;
      else g("#st-health-out").innerHTML = `<div style="font-size:12.5px;color:var(--text-2)">${open} possible duplicate pair${open > 1 ? "s" : ""} — reviewing ${open > 1 ? "them" : "it"} now.</div>`;
      if (all.length) DataHealth.openDuplicates();   // (a pair kept by mistake can be undone there)
    });
    g("#st-fix-paid").addEventListener("click", () => {
      const n = Invoices.needingPaymentInfo().length;
      g("#st-health-out").innerHTML = n
        ? `<div style="font-size:12.5px;color:var(--text-2)">${n} paid invoice(s) missing payment date or method — completing them now.</div>`
        : `<div style="font-size:13px;color:var(--green);font-weight:700">✓ Every paid invoice has a payment date and method.</div>`;
      if (n) DataHealth.openPaymentInfoFix();
    });

    /* ---- demo / reset ---- */
    const demoBtn = g("#st-demo-load");
    if (demoBtn) demoBtn.addEventListener("click", () => { Demo.load(); UI.clearListState(); WO.reseedArrivals(); UI.toast("Demo data loaded — explore!", "success"); App.go("dashboard"); });
    g("#st-reset").addEventListener("click", async () => {
      const ok = await UI.confirm("Erase everything?",
        "This permanently deletes <strong>all</strong> clients, work orders, invoices, income, expenses, mileage, receipts, assets, contractors, tax data, settings, and the audit log from this browser. Export a backup first!" +
        (Sync.config.enabled ? "<br><br><strong>Sync is on.</strong> This erases this device only and turns sync off here — otherwise the next sync would pull everything straight back. Your other devices and the private data repo keep their copy. You'll need your GitHub token to turn sync back on." : "") +
        (Inbox.supported() ? "<br><br>Ledger is disconnected from the job folders too, or it would add every job back. The folders themselves aren't touched." : ""),
        { danger: true, confirmLabel: "Erase all data", requireText: "DELETE" });
      if (!ok) return;
      const syncWasOn = Sync.config.enabled;
      if (syncWasOn) Sync.disable();   // first: resetAll() fires the save listeners that schedule a sync
      if (Inbox.supported()) await Inbox.disconnect().catch(() => {});
      Store.resetAll(); Sync.forgetLastSync(); UI.clearListState(); WO.reseedArrivals(); IncomeMap.forget();
      UI.toast(syncWasOn ? "This device cleared — sync turned off here" : "All data cleared");
      App.go("dashboard");
    });
  },
};

/* ================================================================
   AUDIT TRAIL
   ================================================================ */
Views.audit = {
  title: "Audit Trail",
  render(el) {
    const log = () => Store.state.auditLog;   // read live — a sync swaps the whole state object
    const types = [...new Set(log().map(a => a.recordType))];
    let filterType = "", q = "", shown = 100;

    el.innerHTML = UI.pageHeader("Audit Trail",
      "Every create, edit, and delete — with field-level before/after values. This is your defensibility layer.") + `
      <div class="toolbar">
        <div class="search-box"><input type="text" id="au-q" placeholder="Search log…"></div>
        <select id="au-type"><option value="">Type: All</option>${types.map(t => `<option value="${t}">${U.escapeHtml(SCHEMA.entities[t] ? SCHEMA.entities[t].label : t)}</option>`).join("")}</select>
        <button class="btn btn-sm" id="au-export">⬇️ Export log CSV</button>
      </div>
      <div class="card" id="au-list"></div>`;

    const txt = v => v == null || (Array.isArray(v) && !v.length) ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
    const actionBadge = a => a === "created" ? UI.badge("Created", "green") : a === "deleted" ? UI.badge("Deleted", "red") : a === "imported" ? UI.badge("Imported", "purple") : UI.badge("Updated", "blue");

    function render() {
      let rows = log();
      if (filterType) rows = rows.filter(a => a.recordType === filterType);
      if (q) {
        const qq = q.toLowerCase();
        rows = rows.filter(a => (a.recordLabel + " " + a.recordType + " " + a.changes.map(c => c.field).join(" ")).toLowerCase().includes(qq));
      }
      const list = el.querySelector("#au-list");
      list.innerHTML = rows.length ? rows.slice(0, shown).map(a => `
        <div class="audit-entry">
          <div class="au-head">
            <span class="au-what">${actionBadge(a.action)} ${U.escapeHtml(SCHEMA.entities[a.recordType] ? SCHEMA.entities[a.recordType].label : a.recordType)}: ${U.escapeHtml(a.recordLabel)}</span>
            <span class="au-when">${U.fmtDateTime(a.at)}</span>
          </div>
          ${a.changes && a.changes.length ? `<div class="au-changes">${a.changes.slice(0, 8).map(c => `
            <span class="chg"><strong>${U.escapeHtml(c.field)}</strong>: <span class="old">${U.escapeHtml(U.truncate(txt(c.from), 42)) || "(empty)"}</span> → <span class="new">${U.escapeHtml(U.truncate(txt(c.to), 42)) || "(empty)"}</span></span>`).join("")}
            ${a.changes.length > 8 ? `<span class="chg" style="color:var(--text-3)">…and ${a.changes.length - 8} more field(s)</span>` : ""}</div>` : ""}
        </div>`).join("") + (rows.length > shown ? `<button class="btn btn-sm" id="au-more" style="margin-top:10px">Show more (${rows.length - shown} remaining)</button>` : "")
        : UI.emptyState({ icon: "📜", title: "No audit entries yet", sub: "Every change you make is recorded here automatically." });
      const more = list.querySelector("#au-more");
      if (more) more.addEventListener("click", () => { shown += 200; render(); });
    }
    render();

    el.querySelector("#au-q").addEventListener("input", U.debounce(e => { q = e.target.value; shown = 100; render(); }, 200));
    el.querySelector("#au-type").addEventListener("change", e => { filterType = e.target.value; shown = 100; render(); });
    el.querySelector("#au-export").addEventListener("click", () => {
      const csv = U.toCSV(log(), [
        { key: "at", label: "Timestamp" }, { key: "action", label: "Action" },
        { key: "recordType", label: "Record Type" }, { key: "recordId", label: "Record ID" },
        { key: "recordLabel", label: "Record" },
        { label: "Changes", value: a => (a.changes || []).map(c => `${c.field}: "${txt(c.from)}" -> "${txt(c.to)}"`).join("; ") },
      ]);
      U.download("audit-trail.csv", csv, "text/csv");
      UI.toast("Audit log exported", "success");
    });
  },
};
