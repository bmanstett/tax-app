/* =========================================================
   views/dashboard.js — overview: KPIs, charts, readiness,
   needs-attention panel.
   ========================================================= */
"use strict";

window.Views = window.Views || {};

Views.dashboard = {
  title: "Dashboard",
  render(el) {
    const S = Store.state;
    const year = App.viewYear();
    const t = Store.taxSummary(year);
    const d = Store.yearData(year);
    const wos = S.workOrders;
    const openWOs = wos.filter(w => SCHEMA.woOpenStatuses.includes(w.status));
    const unbilledWOs = wos.filter(WO.isUnbilled);
    const closedWOs = wos.filter(w => ["Paid", "Closed"].includes(w.status));
    const pendingWOs = wos.filter(WO.isPendingInvoice);
    const pendingFees = U.sum(pendingWOs, WO.pendingFee);
    const outstanding = S.invoices.filter(Invoices.isOutstanding);
    const overdue = outstanding.filter(Store.invoiceIsOverdue);
    const paidIn = Store.invoiceMoneyIn(year);   // by the day each payment arrived, whenever it was billed
    const loss = Store.lossSummary(year);        // work done that was never paid — in none of the income figures
    const toBill = { exp: d.expenses.filter(Store.awaitsBilling), mi: d.mileage.filter(Store.awaitsBilling) };
    const reimbUnbilled = U.sum(toBill.exp, e => e.amount) +
      U.sum(toBill.mi, m => Store.tripDeduction(m) + (Number(m.parking) || 0) + (Number(m.tolls) || 0));
    const missingReceipts = d.expenses.filter(e => !e.receiptStatus || e.receiptStatus === "Missing").length;

    const cpa = Alerts.cpaScore(year);
    const audit = Alerts.auditScore(year);
    const health = Alerts.healthScore(year);
    const attention = Alerts.attention(year);

    /* ---- monthly series ---- */
    const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);
    const mLabels = months.map(U.monthLabel);
    const incByM = months.map(m => U.sum(d.income.filter(r => U.monthKey(r.date) === m), r => r.amount));
    const expByM = months.map(m => U.sum(d.expenses.filter(r => U.monthKey(r.date) === m), r => Store.expenseDeductibleAmt(r)));
    const driveByM = months.map(m => U.sum(d.mileage.filter(r => U.monthKey(r.date) === m), Store.tripDeduction));
    const netByM = months.map((_, i) => U.round2(incByM[i] - expByM[i] - driveByM[i]));   // (adds up to the net-profit tile)
    const milesByM = months.map(m => U.sum(d.mileage.filter(r => U.monthKey(r.date) === m), r => r.miles));

    const incByClient = Object.entries(U.groupBy(d.income, r => Store.clientName(Store.incomeClientId(r)) || r.sourceOther || "Other"))
      .map(([name, rs]) => ({ name, value: U.sum(rs, r => r.amount) }));
    const incByService = Object.entries(U.groupBy(d.income.filter(Store.incomeServiceType), Store.incomeServiceType))
      .map(([name, rs]) => ({ name, value: U.sum(rs, r => r.amount) }));
    const expByCat = Object.entries(U.groupBy(d.expenses, r => r.category || "Uncategorized"))
      .map(([name, rs]) => ({ name, value: U.sum(rs, r => r.amount) }));

    /* ---- invoice aging ---- */
    const aging = { "Current": 0, "1–30 days": 0, "31–60 days": 0, "61–90 days": 0, "90+ days": 0 };
    for (const inv of outstanding) {
      const bal = Store.invoiceBalance(inv);
      const late = inv.dueDate ? -U.daysFromToday(inv.dueDate) : 0;
      const bucket = late <= 0 ? "Current" : late <= 30 ? "1–30 days" : late <= 60 ? "31–60 days" : late <= 90 ? "61–90 days" : "90+ days";
      aging[bucket] += bal;
    }

    /* ---- profit per job / effective hourly rate ----
       Jobs money came in for in this year, and this year's losses. An invoice that hasn't been
       paid isn't profit yet. */
    const jobProfit = wos.filter(w => WO.isLoss(w) ? loss.jobs.includes(w) : WO.jobIncome(w).some(i => U.yearOf(i.date) === year && Store.received(i)))
      .map(w => { const f = WO.jobFinancials(w); return { wo: w, profit: f.profit, ehr: f.ehr, loss: WO.isLoss(w) }; })
      .filter(j => j.profit || !j.loss);

    // January's payment is last year's Q4: it's due while this page already shows the new year
    const now = new Date().getFullYear();
    const dueQ = [...(year === now ? SCHEMA.quarterDueDates(year - 1).filter(q => q.q === "Q4" && U.daysFromToday(q.due) >= -10) : []), ...SCHEMA.quarterDueDates(year)];
    // (the federal payment: a state one doesn't settle the IRS's)
    const paidByQ = q => U.sum(S.taxPayments.filter(p => Number(p.taxYear) === q.year && p.quarter === q.q && Alerts.isFederal(p)), p => p.amount);
    const per = year === now ? "YTD" : String(year);   // "so far this year", or the year that was picked

    /* ---- where each tile lands: its page, filtered to exactly the records it counts ----
       link(key, lists) registers the list filters for a tile / attention line and returns
       the key that goes in its data-link attribute (see App.go's `lists`). */
    const yr = String(year);
    const LINKS = {};
    const link = (key, lists) => { if (!lists) return ""; LINKS[key] = lists; return key; };
    // unbilled reimbursables live in two lists — open the one that actually has some
    const reimbExp = toBill.exp.length, reimbMi = toBill.mi.length;
    const reimbInMileageOnly = !reimbExp && reimbMi > 0;

    el.innerHTML = `
      ${UI.pageHeader("Dashboard", `${S.settings.businessName} — tax year <strong>${year}</strong>. Figures are organizer estimates, not tax advice.`, App.yearPickerHtml())}

      <div class="stat-grid">
        ${UI.statCard({ label: `${per} Gross Income`, value: U.money(t.grossIncome), sub: `money received in ${year}`, color: "green", icon: "💵", onClickRoute: "income", link: link("income", { "inc-list": { filters: { yr } } }) })}
        ${UI.statCard({ label: `${per} Expenses (deductible est.)`, value: U.money(t.deductibleExpenses), sub: `+ ${U.money(t.mileageDeduction)} est. mileage`, color: "red", icon: "💳", onClickRoute: "expenses", link: link("expenses", { "exp-list": { filters: { yr } } }) })}
        ${UI.statCard({ label: "Estimated Net Profit", value: U.money(t.netProfit), sub: "before CPA adjustments", color: "accent", icon: "📈" })}
        ${(() => {
          // (guarded: a launch that mixed this file with an older page must still draw the dashboard)
          let ts = null;
          try { if (typeof TaxIdeas !== "undefined") ts = TaxIdeas.summary(year); } catch (e) { console.warn("Tax-savings tile skipped:", e); }
          if (!ts) return "";
          return UI.statCard({ label: "Tax-Saving Ideas", value: ts.potential > 0 ? "≈ " + U.money(ts.potential, { cents: false }) : `${ts.open} open`,
            sub: ts.potential > 0 ? `est. tax you could still save · ${ts.open} idea${ts.open === 1 ? "" : "s"} open` : "legal ways to lower taxable income",
            color: "green", icon: "💡", onClickRoute: "taxsavings" });
        })()}
        ${UI.statCard({ label: "Total Tax Reserve (est.)", value: U.money(t.totalReserve), sub: `SE ${U.money(t.seTax, { cents: false })} · Fed ${U.money(t.fedReserve, { cents: false })} · State ${U.money(t.stateReserve, { cents: false })}`, color: "purple", icon: "🏛️", onClickRoute: "taxes" })}
        ${UI.statCard({ label: "Pending Fees (not yet invoiced)", value: U.money(pendingFees), sub: `${pendingWOs.length} work order(s) awaiting invoice`, color: "purple", icon: "⏳", onClickRoute: "workorders", link: link("pending", { "wo-list": { filters: { flag: "pending" } } }) })}
        ${UI.statCard({ label: "Outstanding Invoices", value: U.money(U.sum(outstanding, Store.invoiceBalance)), sub: `${outstanding.length} open · ${overdue.length} overdue · not income until paid`, color: overdue.length ? "red" : "blue", icon: "🧾", onClickRoute: "invoices", link: link("outstanding", { "inv-list": { filters: { status: "open" } } }) })}
        ${UI.statCard({ label: "Work Orders", value: `${openWOs.length} open`, sub: `${unbilledWOs.length} unbilled · ${closedWOs.length} closed`, color: "teal", icon: "📋", onClickRoute: "workorders", link: link("openwos", { "wo-list": { filters: { status: SCHEMA.woOpenStatuses } } }) })}
        ${UI.statCard({ label: `Business Miles (${per})`, value: U.num(t.mileageMiles, 0), sub: `≈ ${U.money(t.mileageDeduction)} deduction @ ${t.mileageRateText}`, color: "amber", icon: "🚗", onClickRoute: "mileage", link: link("miles", { "mi-list": { filters: { yr } } }) })}
        ${UI.statCard({ label: "Unbilled Reimbursables", value: U.money(reimbUnbilled), sub: reimbExp && reimbMi ? `${reimbExp} expense${reimbExp === 1 ? "" : "s"} (opens these) + ${reimbMi} trip${reimbMi === 1 ? "" : "s"} on Mileage` : "expenses + mileage not yet invoiced", color: "amber", icon: "↩️", onClickRoute: reimbInMileageOnly ? "mileage" : "expenses",
          link: link("reimb", reimbInMileageOnly ? { "mi-list": { filters: { yr, flag: "reimb" } } } : { "exp-list": { filters: { yr, flag: "reimb" } } }) })}
        ${UI.statCard({ label: "Missing Receipts", value: String(missingReceipts), sub: missingReceipts ? "fix before year-end" : "all clear 🎉", color: missingReceipts ? "red" : "green", icon: "📎", onClickRoute: "expenses", link: link("noreceipt", { "exp-list": { filters: { yr, flag: "noreceipt" } } }) })}
        ${UI.statCard({ label: `Invoices Paid in ${year}`, value: String(paidIn.invoices.length), sub: `${U.money(paidIn.total)} received`, color: "green", icon: "✅", onClickRoute: "invoices", link: link("paidinv", { "inv-list": { filters: { paidyr: yr } } }) })}
        ${loss.jobs.length ? UI.statCard({ label: `Work Not Paid in ${year}`, value: U.money(loss.amount), sub: `${loss.jobs.length} job${loss.jobs.length === 1 ? "" : "s"} marked as a loss · never counted as income`, color: "red", icon: "📉", onClickRoute: "workorders", link: link("loss", { "wo-list": { filters: { flag: "loss:" + year } } }) }) : ""}
      </div>

      <div class="grid-23">
        <div>
          <div class="card">
            <div class="card-title">📊 Monthly income vs. expenses</div>
            <div class="card-sub">Income received vs. estimated deductible expenses by month</div>
            ${Charts.barChart({ labels: mLabels, series: [
              { name: "Income", color: "#16a34a", values: incByM },
              { name: "Expenses", color: "#ef4444", values: expByM }] })}
          </div>
          <div class="card">
            <div class="card-title">📈 Monthly net profit</div>
            <div class="card-sub">Income received minus estimated deductible expenses and mileage</div>
            ${Charts.lineChart({ labels: mLabels, series: [{ name: "Net profit", color: "#0ea5e9", values: netByM }] })}
          </div>
          <div class="grid-2">
            <div class="card">
              <div class="card-title">🏢 Income by client</div>
              ${Charts.donut({ items: incByClient, centerLabel: `${per} income` })}
            </div>
            <div class="card">
              <div class="card-title">🧰 Income by service type</div>
              ${incByService.length ? Charts.hbar({ items: incByService }) : UI.emptyState({ icon: "🧰", title: "No service types yet", sub: "It comes from each paid job's service type" })}
            </div>
          </div>
          <div class="grid-2">
            <div class="card">
              <div class="card-title">💳 Expenses by category</div>
              ${Charts.donut({ items: expByCat, centerLabel: `${per} spend` })}
            </div>
            <div class="card">
              <div class="card-title">🚗 Mileage by month</div>
              ${Charts.barChart({ labels: mLabels, series: [{ name: "Miles", color: "#f59e0b", values: milesByM }], money: false, height: 200 })}
            </div>
          </div>
          <div class="grid-2">
            <div class="card">
              <div class="card-title">⏳ Invoice aging (open balances)</div>
              ${Charts.hbar({ items: Object.entries(aging).map(([name, value], i) => ({ name, value, color: ["#16a34a", "#f59e0b", "#f97316", "#ef4444", "#991b1b"][i] })), maxItems: 5 })}
            </div>
            <div class="card">
              <div class="card-title">💼 Profit per job</div>
              <div class="card-sub">Jobs with money received in ${year}: what each has made so far, over all years${jobProfit.some(j => j.ehr != null) ? " · effective $/hr where hours logged" : ""}</div>
              ${jobProfit.length ? Charts.hbar({ items: U.sortBy(jobProfit, j => j.profit, -1).map(j => ({
                name: `${j.wo.woNumber || "WO"} — ${Store.clientName(j.wo.clientId)}`, color: j.profit < 0 ? "#ef4444" : undefined,
                value: j.profit, sub: [j.loss ? "loss" : "", j.ehr != null ? `${U.money(j.ehr, { cents: false })}/hr` : ""].filter(Boolean).join(" · ") })) })
              : UI.emptyState({ icon: "💼", title: `No jobs paid in ${year} yet`, sub: "A job appears once its payment is in" })}
            </div>
          </div>
        </div>

        <div>
          <div class="card">
            <div class="card-title">🚨 What needs attention</div>
            <div class="card-sub">Most important first — tap to jump there</div>
            ${attention.length ? attention.slice(0, 9).map(a => `
              <div class="attention-item sev-${a.severity}" role="${a.action ? "button" : "link"}" tabindex="0" ${a.action ? `data-action="${a.action}"` : `data-route="${a.route}" data-link="${link("att-" + a.id, a.list)}"`}>
                <div class="attention-icon">${a.icon}</div>
                <div class="attention-text">
                  <div class="attention-title">${U.escapeHtml(a.title)}</div>
                  ${a.sub ? `<div class="attention-sub">${U.escapeHtml(a.sub)}</div>` : ""}
                </div>
                <div class="attention-count">${a.count}</div>
              </div>`).join("")
            : `<div class="empty-state" style="padding:18px"><div class="es-icon">🎉</div><div class="es-title">All clear</div><div class="es-sub">No open action items for ${year}.</div></div>`}
          </div>

          <div class="card">
            <div class="card-title">🎯 Readiness scores</div>
            <div class="card-sub">Higher = better documented. Tap a line to fix.</div>
            <div style="display:flex;justify-content:space-around;gap:6px;flex-wrap:wrap">
              ${Charts.scoreRing(cpa.score, { size: 105, label: "CPA ready" })}
              ${Charts.scoreRing(audit.score, { size: 105, label: "Audit ready" })}
              ${Charts.scoreRing(health.score, { size: 105, label: "Biz health" })}
            </div>
            <div style="margin-top:10px">
              ${[...cpa.detail, ...audit.detail].filter((x, i, arr) => arr.findIndex(y => y.id === x.id) === i).slice(0, 6).map(x => `
                <div class="score-line" role="${x.action ? "button" : "link"}" tabindex="0" ${x.action ? `data-action="${x.action}"` : `data-route="${x.route}" data-link="${link("att-" + x.id, x.list)}"`} style="cursor:pointer">
                  <span>${U.escapeHtml(U.truncate(x.title, 46))}</span><span class="${x.severity === "bad" ? "bad" : "warn"}">−${x.penalty}</span>
                </div>`).join("") || `<div class="score-line"><span>No deductions — well documented</span><span class="ok">✓</span></div>`}
            </div>
          </div>

          <div class="card">
            <div class="card-title">🏛️ Quarterly estimated taxes — ${year}</div>
            <div class="card-sub">Reserve estimate vs. payments logged. Each quarter shows its federal payment. Confirm amounts with your CPA.</div>
            ${Charts.gaugeBar(t.taxPaymentsMade, t.totalReserve, { label: "Reserve funded" })}
            <div style="margin-top:12px">
              ${dueQ.map(q => {
                const paid = paidByQ(q);
                const dd = U.daysFromToday(q.due);
                const status = paid > 0 ? UI.badge(`Paid ${U.money(paid, { cents: false })}`, "green")
                  : dd < 0 ? UI.badge("Not logged", "red")
                  : dd <= 21 ? UI.badge(`Due in ${dd}d`, "amber") : UI.badge("Upcoming", "slate");
                return `<div class="score-line"><span><strong>${q.q}${q.year === year ? "" : ` of ${q.year}`}</strong> · due ${U.fmtDate(q.due)}</span><span>${status}</span></div>`;
              }).join("")}
            </div>
            <button class="btn btn-sm" style="margin-top:10px" data-route="taxes">Open tax planner →</button>
          </div>

          <div class="card">
            <div class="card-title">✅ Tax readiness checklist</div>
            ${(() => {
              const items = Reports.checklistItems(year);
              const done = items.filter(i => i.done).length;
              return `${Charts.gaugeBar(done, items.length, { label: `${done} of ${items.length} complete`, money: false })}
                <button class="btn btn-sm" style="margin-top:10px" data-route="taxes">Open year-end checklist →</button>`;
            })()}
          </div>
        </div>
      </div>
      ${UI.disclaimerHtml()}
    `;

    // every tile, attention line and button goes to its page, filtered to what it counts.
    // (Listeners go on the elements, never on `el` itself: #main outlives every render.)
    const follow = x => App.go(x.getAttribute("data-route"), { freshLists: true, lists: LINKS[x.getAttribute("data-link")] || null });
    el.querySelectorAll("[data-route]").forEach(x => {
      x.addEventListener("click", () => follow(x));
      // tiles are focusable — Enter / Space opens them (a <button> already does that itself)
      if (x.tagName !== "BUTTON") x.addEventListener("keydown", e => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); follow(x); }
      });
    });
    // some attention items open a review screen instead of just jumping to a page
    el.querySelectorAll("[data-action]").forEach(x => {
      const run = () => DataHealth.run(x.getAttribute("data-action"));
      x.addEventListener("click", run);
      if (x.tagName !== "BUTTON") x.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); run(); } });
    });
    Charts.bindTooltips(el);
  },
};
