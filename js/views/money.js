/* =========================================================
   views/money.js — Income (+1099 reconciliation), Expenses,
   and Receipts/Documents.
   ========================================================= */
"use strict";

window.Views = window.Views || {};

/* ================================================================
   INCOME
   ================================================================ */
const Income = (() => {
  /** Income is dated the day the money arrived, and counts in that year. Logging or changing an
      entry for an invoice brings the invoice along (its amount paid, status and payment date),
      and the work order with it — see Invoices.followIncome. */
  function openEditor(rec, presets) {
    const id = rec ? rec.id : "";
    UI.openForm("income", rec, {
      presets,
      onSave: (vals, form) => {
        const was = id ? Store.get("income", id) || rec : null;
        // a new or changed date has to be one the money can have arrived on
        if (vals.date > U.todayISO() && !(was && was.date === vals.date)) {
          UI.toast("That day hasn't come yet. Income counts in the year it's received, so log it once the money is in.", "error", 6000);
          return false;
        }
        fillFromLinks(vals, !was);
        // the same payment typed in twice counts twice, perhaps in two different years
        const twice = Invoices.alreadyLogged(vals, was);
        if (!twice) return save(vals, was);
        UI.confirm("Is this another payment?", twice, { confirmLabel: "Yes, log it too" })
          .then(yes => { if (yes && save(vals, was) !== false) form.close(); });
        return false;   // the form waits underneath for the answer
      },
      deleteFn: r => {
        const gone = Store.get("income", r.id) || r;
        const ok = Store.remove("income", r.id);
        if (ok) UI.toast("Income deleted");
        App.rerender();
        if (ok) { Invoices.incomeRemoved(gone.invoiceId); WO.incomeLeftJob(gone); }   // (a job marked as a loss lost that much after all)
      },
    });

    function save(vals, was) {
      const saved = was ? Store.update("income", was.id, vals) : Store.add("income", vals);
      if (!saved) return false;   // refused (a locked tax year — the notice says so): the form stays open with what was typed
      UI.toast(`${was ? "Income updated" : "Income added"} — counts in ${U.yearOf(saved.date)}`, "success");
      Invoices.followIncome(saved.invoiceId, { method: saved.paymentMethod, entry: saved, was });
      App.rerender();
      if (!saved.invoiceId) setTimeout(() => WO.incomeForJob(saved, was), 0);   // no invoice to follow it: the job itself may be paid now
      // it was logged on a job directly, and has left it (for another job, or onto an invoice)
      if (was && was.workOrderId && !was.invoiceId && (saved.invoiceId || saved.workOrderId !== was.workOrderId)) setTimeout(() => WO.incomeLeftJob(was), 0);
      // it was taken off an invoice, or lowered: does that invoice still say the money came in?
      const left = was && was.invoiceId;
      if (left && (left !== saved.invoiceId || (Number(saved.amount) || 0) < (Number(was.amount) || 0)))
        setTimeout(() => Invoices.incomeRemoved(left), 0);   // once this form has closed
    }
  }

  /** Picking the invoice (or the job) says whose money it is: fill the blanks from it, so the
      client's 1099 total, the job and the by-service figures all include it. A new entry for a
      job whose one open invoice is for just this much is that invoice's payment, and so is money
      for a job marked as a loss, when one invoice was written off with it. */
  function fillFromLinks(vals, isNew) {
    let inv = Store.get("invoice", vals.invoiceId) || {};
    if (isNew && !inv.id && vals.workOrderId && vals.category !== Store.BONUS_CATEGORY) {
      const open = Store.linkedTo("invoice", "workOrderId", vals.workOrderId).filter(Invoices.isOutstanding);
      if (open.length === 1 && Math.abs(Store.invoiceBalance(open[0]) - (Number(vals.amount) || 0)) < 0.01) {
        inv = open[0];
        vals.invoiceId = inv.id;
      }
      const job = Store.get("workOrder", vals.workOrderId), lost = job && !open.length && WO.isLoss(job) ? WO.lostInvoices(job) : [];
      if (lost.length === 1 && (Number(vals.amount) || 0) <= Store.invoiceBalance(lost[0]) + 0.005) {
        inv = lost[0];
        vals.invoiceId = inv.id;
      }
    }
    if (!vals.workOrderId) vals.workOrderId = inv.workOrderId || "";
    const w = Store.get("workOrder", vals.workOrderId) || {};
    if (!vals.clientId && !String(vals.sourceOther || "").trim()) vals.clientId = inv.clientId || w.clientId || "";
    if (!vals.serviceType) vals.serviceType = w.serviceType || "";
  }

  /** Compare each client's 1099-NEC with the income recorded here. A year's forms arrive in the
      January and February after it, so from January to April this opens on last year. */
  function open1099Tool() {
    const today = U.todayISO(), thisYear = U.yearOf(today);
    let year = App.viewYear();
    if (year === thisYear && today.slice(5) <= "04-30") year--;
    let rows = [];
    const typed = {};   // `${year}:${clientId}` → {received, amount}: what's been entered here, in every year looked at
    const esc = U.escapeHtml;
    const years = [...new Set([thisYear, thisYear - 1, year, ...App.yearsWithData()])].sort((a, b) => b - a);

    const m = UI.modal({
      title: "🔀 1099 Reconciliation",
      size: "lg",
      body: `
        <div class="field" style="max-width:190px;margin-bottom:12px"><label for="t99-year">Tax year of the forms</label>
          <select id="t99-year">${years.map(y => `<option ${y === year ? "selected" : ""}>${y}</option>`).join("")}</select></div>
        <p style="font-size:13px;color:var(--text-2);margin:0 0 12px">Compare each client's 1099-NEC to the income recorded in this app. Mismatches should go to your CPA with an explanation (timing differences are common — e.g. December invoices paid in January).</p>
        <div class="table-wrap"><table class="data-table">
          <thead><tr><th>Client</th><th>Expected</th><th>Received</th><th class="num">1099 amount</th><th class="num">App income (1099)</th><th class="num">Difference</th><th></th></tr></thead>
          <tbody id="t99-rows"></tbody>
        </table></div>
        <div class="disclaimer-inline">Timing differences between cash received and 1099 box amounts are normal — document the reason and let your CPA make the call.</div>`,
      footer: `<button class="btn btn-left" id="t99-export">⬇️ Export CSV</button>
               <button class="btn" id="t99-cancel">Cancel</button>
               <button class="btn btn-primary" id="t99-save">Save</button>`,
    });
    const box = (kind, i) => m.body.querySelector(`[data-${kind}="${i}"]`);
    /** Row i as entered: what's in its boxes. */
    const entered = i => ({ received: box("recv", i).checked, amount: U.round2(box("amt", i).value) });
    /** Its difference and badge follow what's typed. */
    function paint(i) {
      const r = rows[i], e = entered(i), off = U.round2(e.amount - r.appTotal), bad = e.received && Math.abs(off) > 0.5;
      const cell = box("diff", i);
      cell.textContent = e.received ? U.money(off) : "—";
      cell.style.color = bad ? "var(--red)" : "var(--green)";
      box("state", i).innerHTML = bad ? UI.badge("CPA review", "amber") : e.received ? UI.badge("Matches ✓", "green") : UI.badge("Pending", "slate");
    }
    function draw() {
      rows = Alerts.reconcile1099(year);
      m.body.querySelector("#t99-rows").innerHTML = rows.map((r, i) => {
        const t = typed[`${year}:${r.clientId}`] || { received: r.received, amount: r.amountReceived };
        return `<tr>
          <td>${esc(r.clientName)}</td>
          <td>${r.expected ? "Yes" : "No"}</td>
          <td><input type="checkbox" data-recv="${i}" aria-label="1099 received from ${esc(r.clientName)}" ${t.received ? "checked" : ""} style="width:18px;height:18px;accent-color:var(--green)"></td>
          <td class="num"><input type="number" inputmode="decimal" step="0.01" data-amt="${i}" aria-label="1099 amount from ${esc(r.clientName)}" value="${t.amount || ""}" style="width:110px;padding:6px;border:1px solid var(--border-strong);border-radius:7px;background:var(--bg-elev);color:var(--text);text-align:right"></td>
          <td class="num">${U.money(r.appTotal)}</td>
          <td class="num" data-diff="${i}" style="font-weight:700"></td>
          <td data-state="${i}"></td>
        </tr>`;
      }).join("") || `<tr><td colspan="7" style="text-align:center;color:var(--text-3);padding:22px">No 1099-relevant clients for ${year} yet.</td></tr>`;
      rows.forEach((r, i) => paint(i));
    }
    draw();
    m.body.querySelector("#t99-year").addEventListener("change", e => { year = Number(e.target.value); draw(); });
    m.body.querySelector("#t99-rows").addEventListener("input", e => {
      const i = e.target.getAttribute("data-amt") ?? e.target.getAttribute("data-recv");
      if (i == null) return;
      // an amount with no tick reads as "not received", and the form would be missed
      if (e.target.hasAttribute("data-amt") && Number(e.target.value) > 0) box("recv", i).checked = true;
      typed[`${year}:${rows[i].clientId}`] = entered(i);
      paint(i);
    });

    m.footerEl.querySelector("#t99-cancel").addEventListener("click", () => m.close());
    m.footerEl.querySelector("#t99-save").addEventListener("click", () => {
      const list = Store.state.form1099s, now = U.nowISO();
      let n = 0;
      for (const [key, t] of Object.entries(typed)) {
        const [y, clientId] = [Number(key.slice(0, 4)), key.slice(5)];
        let rec = list.find(f => f.clientId === clientId && Number(f.taxYear) === y);
        if (rec ? (!!rec.received === t.received && (Number(rec.amountReceived) || 0) === t.amount) : (!t.received && !t.amount)) continue;
        if (!rec) { rec = { id: U.uid("f9"), clientId, taxYear: y, expected: true, createdAt: now }; list.push(rec); }
        Object.assign(rec, { received: t.received, amountReceived: t.amount, updatedAt: now });
        n++;
      }
      if (n) Store.save();
      UI.toast(n ? "1099 reconciliation saved" : "Nothing had changed", n ? "success" : "default");
      m.close(); App.rerender();
    });
    m.footerEl.querySelector("#t99-export").addEventListener("click", () => {
      const csv = U.toCSV(rows.map((r, i) => ({ ...r, ...entered(i) })), [
        { key: "clientName", label: "Client" }, { label: "Tax Year", value: () => year },
        { label: "1099 Expected", value: r => r.expected ? "Yes" : "No" },
        { label: "1099 Received", value: r => r.received ? "Yes" : "No" },
        { key: "amount", label: "1099 Amount" }, { key: "appTotal", label: "App Income (1099)" },
        { label: "Difference", value: r => U.round2(r.amount - r.appTotal) },
      ]);
      U.download(`1099-reconciliation-${year}.csv`, csv, "text/csv");
    });
  }

  return { openEditor, open1099Tool };
})();

Views.income = {
  title: "Income",
  render(el) {
    const year = App.viewYear();
    const d = Store.yearData(year);
    const total = U.sum(d.income, i => i.amount);
    const t99 = U.sum(d.income.filter(i => i.is1099), i => i.amount);
    const unlinked = d.income.filter(i => !i.invoiceId && !i.is1099 && !i.clientId).length;   // the same test as the Flag filter below and the dashboard's check
    const st = Store.stateIncomeSummary(year);

    el.innerHTML = UI.pageHeader("Income", "Every dollar in, counted in the year it was received — whenever the work was done or billed.",
      `${App.yearPickerHtml()}
       <button class="btn" id="inc-map">🗺️ Map</button>
       <button class="btn" id="inc-1099">🔀 1099 Reconciliation</button>
       <button class="btn btn-primary" id="inc-add">＋ Log Income</button>`) + `
      <div class="stat-grid" style="grid-template-columns:repeat(auto-fill,minmax(170px,1fr))">
        ${UI.statCard({ label: `Gross income ${year}`, value: U.money(total), color: "green" })}
        ${UI.statCard({ label: "1099 income", value: U.money(t99), sub: `${U.money(total - t99)} other` })}
        ${UI.statCard({ label: "Entries", value: String(d.income.length) })}
        ${UI.statCard({ label: "Unlinked entries", value: String(unlinked), sub: unlinked ? "link to client/invoice" : "all linked", color: unlinked ? "amber" : "green" })}
        ${UI.statCard({
          label: "Income by state",
          value: st.states.length ? st.states.slice(0, 3).map(x => U.escapeHtml(x.state)).join(" · ") : "—",
          sub: st.states.length
            ? st.states.slice(0, 3).map(x => `${U.escapeHtml(x.state)} ${U.money(x.amount, { cents: false })}`).join(" · ") +
              (st.unassigned.entries ? ` · ${st.unassigned.entries} need a state` : "")
            : "set the field state on your work orders",
          color: st.unassigned.entries ? "amber" : "purple",
        })}
      </div>
      <div id="inc-list"></div>`;

    el.querySelector("#inc-add").addEventListener("click", () => Income.openEditor(null));
    el.querySelector("#inc-1099").addEventListener("click", () => Income.open1099Tool());
    el.querySelector("#inc-map").addEventListener("click", () => App.go("map"));

    // "MD 50% / VA 50%" — where this money was earned, for the CPA's state returns
    const stateText = r => SCHEMA.describeSplit(Store.incomeStateSource(r));

    // WO # for an income row — direct link, else via the linked invoice's work order
    const woNumFor = r => {
      const woId = r.workOrderId || (Store.get("invoice", r.invoiceId) || {}).workOrderId;
      return woId ? Store.woLabel(woId) : "";
    };

    UI.listView(el.querySelector("#inc-list"), {
      data: () => Store.all("income"),
      searchText: i => [Store.clientName(Store.incomeClientId(i)), i.sourceOther, i.category, i.serviceType, i.notes, Store.invLabel(i.invoiceId), woNumFor(i), stateText(i)].join(" "),
      filters: [
        { id: "yr", label: "Year", options: App.yearsWithData(), apply: (r, v) => U.yearOf(r.date) === Number(v) },
        { id: "client", label: "Client", options: () => Store.all("client").map(c => ({ value: c.id, label: c.name })), apply: (r, v) => Store.incomeClientId(r) === v },
        { id: "t99", label: "1099", options: [{ value: "yes", label: "1099 income" }, { value: "no", label: "Non-1099" }], apply: (r, v) => v === "yes" ? !!r.is1099 : !r.is1099 },
        { id: "state", label: "State",
          options: () => [...new Set(Store.all("income").flatMap(r => Store.incomeStateSplit(r).map(p => p.state)))].sort()
            .map(c => ({ value: c, label: `${c} — ${SCHEMA.stateName(c)}` })),
          apply: (r, v) => Store.incomeStateSplit(r).some(p => p.state === v) },
        { id: "flag", label: "Flag", options: [
            { value: "unlinked", label: "Not linked to an invoice or client" },
            { value: "nostate", label: "Needs a state" },
            { value: "notpaid", label: "Its invoice isn't marked paid" },
            { value: "future", label: "Dated in the future" },
            { value: "cpa", label: "CPA review" },
          ],
          apply: (r, v) => v === "unlinked" ? (!r.invoiceId && !r.is1099 && !r.clientId)
            : v === "nostate" ? !Store.incomeStateSplit(r).length
            : v === "notpaid" ? Invoices.notMarkedPaid(r)
            : v === "future" ? r.date > U.todayISO()
            : !!r.cpaReview },
      ],
      columns: [
        { label: "Date", value: r => U.fmtDate(r.date), sortVal: r => r.date || "" },
        { label: "Amount", html: r => `<strong>${U.money(r.amount)}</strong>`, sortVal: r => Number(r.amount) || 0, num: true },
        { label: "Client / source", value: r => r.sourceOther || Store.clientName(Store.incomeClientId(r)) || "—" },
        { label: "Category", value: r => r.category || "—" },
        { label: "Invoice", value: r => Store.invLabel(r.invoiceId) || "—" },
        { label: "Work order", value: r => woNumFor(r) || "—" },
        { label: "State", html: r => {
            const t = stateText(r);
            return t === "—" ? `<span style="color:var(--amber)" title="No state set — add one so this lands on the right state return">needs state</span>`
              : `${U.escapeHtml(t)}${r.workState ? ` <span title="Overridden on this entry" style="color:var(--text-3)">✎</span>` : ""}`;
          }, sortVal: r => stateText(r) },
        { label: "Method", value: r => r.paymentMethod || "—" },
        { label: "Flags", html: r => [r.date > U.todayISO() ? UI.badge("Not here yet", "amber") : "", r.is1099 ? UI.badge("1099", "blue") : "", r.cpaReview ? UI.badge("CPA", "amber") : ""].join(" ") },
      ],
      defaultSort: { col: 0, dir: -1 },
      onRow: r => Income.openEditor(r),
      card: r => {
        const wo = woNumFor(r);
        return `<div class="record-card">
        <div class="record-card-top">
          <div class="record-card-title">${U.escapeHtml(r.sourceOther || Store.clientName(Store.incomeClientId(r)) || "Income")}</div>
          <div class="record-card-amount" style="color:var(--green)">${U.money(r.amount)}</div>
        </div>
        <div class="record-card-sub">${U.fmtDate(r.date)} · ${U.escapeHtml(r.category || "")}</div>
        <div class="record-card-meta">${r.date > U.todayISO() ? UI.badge("Not here yet", "amber") : ""}${r.is1099 ? UI.badge("1099", "blue") : ""}${r.invoiceId ? UI.badge(Store.invLabel(r.invoiceId), "slate") : ""}${wo ? UI.badge("📋 " + wo, "teal") : ""}${(() => {
          const t = stateText(r);
          return t === "—" ? UI.badge("needs state", "amber") : UI.badge("📍 " + t, "purple");
        })()}${r.cpaReview ? UI.badge("CPA review", "amber") : ""}</div>
      </div>`;
      },
      empty: { icon: "💵", title: "No income logged", sub: "Log payments here — they reconcile against invoices and 1099s.", actionLabel: "＋ Log Income", actionId: "inc-empty-add", onAction: () => Income.openEditor(null) },
    });
  },
};

/* ================================================================
   EXPENSES
   ================================================================ */
const Expenses = (() => {
  function openEditor(rec, presets) {
    UI.openForm("expense", rec, {
      presets,
      onSave: vals => {
        if (!(rec ? Store.update("expense", rec.id, vals) : Store.add("expense", vals))) return false;   // refused (a locked tax year — the notice says so): the form stays open with what was typed
        UI.toast(rec ? "Expense updated" : "Expense added", "success");
        App.rerender();
      },
      deleteFn: async r => {
        // the record first: a locked year refuses (Store says so), and then the receipt must stay
        const attId = (Store.get("expense", r.id) || r).attachmentId;
        if (!Store.remove("expense", r.id)) { App.rerender(); return; }
        if (attId) await Store.Attachments.delete(attId).catch(() => {});
        UI.toast("Expense deleted"); App.rerender();
      },
    });
  }
  /** One-tap receipt attach straight from the list — no form needed. */
  function quickAttach(exp) {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*,.pdf";
    input.hidden = true;
    document.body.appendChild(input);
    input.addEventListener("change", async () => {
      const file = input.files[0];
      input.remove();
      if (!file) return;
      try {
        const dataUrl = await Store.Attachments.fileToDataUrl(file);
        // always a new id — a file stored under the old one never reaches the other device (see ui.js)
        const attId = U.uid("att");
        const old = (Store.get("expense", exp.id) || exp).attachmentId;
        await Store.Attachments.put({ id: attId, name: file.name, type: file.type, dataUrl });
        const patch = { attachmentId: attId, attachmentName: file.name };
        if (!exp.receiptStatus || exp.receiptStatus === "Missing" || exp.receiptStatus === "Referenced") patch.receiptStatus = "Attached";
        if (!Store.update("expense", exp.id, patch)) {   // refused — a locked tax year
          await Store.Attachments.delete(attId).catch(() => {});
          UI.toast("Not attached — this expense is in a locked tax year (unlock it on the Taxes page)", "error", 5500);
          return;
        }
        if (old && old !== attId) Store.Attachments.delete(old).catch(() => {});
        UI.toast(`Receipt attached — ${exp.vendor || "expense"}`, "success");
        App.rerender();
      } catch (err) { UI.toast("Couldn't store the file: " + err.message, "error", 5000); }
    });
    input.click();
  }

  function flags(e) {
    const out = [];
    if (!e.receiptStatus || e.receiptStatus === "Missing") out.push({ t: "No receipt", c: "red" });
    if (!String(e.businessPurpose || "").trim()) out.push({ t: "No purpose", c: "red" });
    if (!e.category) out.push({ t: "Uncategorized", c: "red" });
    if (e.cpaReview) out.push({ t: "CPA review", c: "amber" });
    if (Store.awaitsBilling(e)) out.push({ t: "Bill client", c: "amber" });
    if (e.reimbursable && e.reimbursed && e.deductible !== false) out.push({ t: "Reimbursed+deductible?", c: "amber" });
    if (e.deductible === false) out.push({ t: "Non-deductible", c: "slate" });
    if ((Number(e.businessUsePct) || 100) < 100) out.push({ t: `${e.businessUsePct}% business`, c: "purple" });
    return out;
  }
  return { openEditor, flags, quickAttach };
})();

Views.expenses = {
  title: "Expenses",
  render(el) {
    const year = App.viewYear();
    const d = Store.yearData(year);
    const total = U.sum(d.expenses, e => e.amount);
    const deductible = U.sum(d.expenses, Store.expenseDeductibleAmt);
    const missingReceipts = d.expenses.filter(e => !e.receiptStatus || e.receiptStatus === "Missing").length;
    const missingPurpose = d.expenses.filter(e => !String(e.businessPurpose || "").trim()).length;
    const reimbOpen = U.sum(d.expenses.filter(Store.awaitsBilling), e => e.amount);

    el.innerHTML = UI.pageHeader("Expenses", "Schedule C-style expense organizer with substantiation flags.",
      `${App.yearPickerHtml()}<button class="btn" id="exp-export">⬇️ Export CSV</button>
       <button class="btn btn-primary" id="exp-add">＋ Add Expense</button>`) + `
      <div class="stat-grid" style="grid-template-columns:repeat(auto-fill,minmax(170px,1fr))">
        ${UI.statCard({ label: `Total spent ${year}`, value: U.money(total), color: "red" })}
        ${UI.statCard({ label: "Est. deductible", value: U.money(deductible), sub: "after business-use % & reimbursements", color: "accent" })}
        ${UI.statCard({ label: "Missing receipts", value: String(missingReceipts), color: missingReceipts ? "red" : "green" })}
        ${UI.statCard({ label: "Missing purpose", value: String(missingPurpose), color: missingPurpose ? "red" : "green" })}
        ${UI.statCard({ label: "Reimbursable, unbilled", value: U.money(reimbOpen), color: reimbOpen ? "amber" : "green" })}
      </div>
      <div id="exp-list"></div>
      ${UI.disclaimerHtml()}`;

    el.querySelector("#exp-add").addEventListener("click", () => Expenses.openEditor(null));
    // one-tap attach / view receipt from list rows and cards
    el.querySelector("#exp-list").addEventListener("click", e => {
      const a = e.target.closest("[data-attach-exp]");
      if (a) { const r = Store.get("expense", a.getAttribute("data-attach-exp")); if (r) Expenses.quickAttach(r); return; }
      const v = e.target.closest("[data-view-att]");
      if (v) {
        const r = Store.get("expense", v.getAttribute("data-view-att"));
        if (r && r.attachmentId) UI.viewAttachment(r.attachmentId, `${r.vendor || "Expense"} — ${U.fmtDate(r.date)}`);
      }
    });
    el.querySelector("#exp-export").addEventListener("click", () => {
      const rows = Store.all("expense");
      const csv = U.toCSV(rows, [
        { key: "date", label: "Date" }, { key: "vendor", label: "Vendor" }, { key: "amount", label: "Amount" },
        { key: "category", label: "Category" }, { key: "subcategory", label: "Subcategory" },
        { label: "Schedule C line", value: r => SCHEMA.scheduleCFor(r.category) },
        { key: "businessPurpose", label: "Business Purpose" }, { key: "paymentMethod", label: "Payment Method" },
        { label: "Work Order", value: r => Store.woLabel(r.workOrderId) },
        { label: "Client", value: r => Store.clientName(r.clientId) },
        { key: "receiptStatus", label: "Receipt" }, { key: "receiptRef", label: "Receipt Ref" },
        { label: "Deductible", value: r => r.deductible === false ? "No" : "Yes" },
        { key: "businessUsePct", label: "Business Use %" },
        { label: "Reimbursable", value: r => r.reimbursable ? "Yes" : "No" },
        { label: "Reimbursed", value: r => r.reimbursed ? "Yes" : "No" },
        { label: "Est. Deductible Amt", value: Store.expenseDeductibleAmt },
        { key: "notes", label: "Notes" },
      ]);
      U.download(`expenses-all.csv`, csv, "text/csv");
      UI.toast("Expense CSV downloaded", "success");
    });

    UI.listView(el.querySelector("#exp-list"), {
      data: () => Store.all("expense"),
      searchText: e => [e.vendor, e.category, e.subcategory, e.businessPurpose, e.notes, Store.woLabel(e.workOrderId)].join(" "),
      filters: [
        { id: "yr", label: "Year", options: App.yearsWithData(), apply: (r, v) => U.yearOf(r.date) === Number(v) },
        { id: "cat", label: "Category", options: SCHEMA.expenseCategoryNames, apply: (r, v) => r.category === v },
        { id: "flag", label: "Flag", options: [
            { value: "noreceipt", label: "Missing receipt" }, { value: "nopurpose", label: "Missing purpose" },
            { value: "uncategorized", label: "Uncategorized" }, { value: "cpa", label: "CPA review" },
            { value: "reimb", label: "Reimbursable, unbilled" }, { value: "partial", label: "Partial business use" },
            { value: "large", label: "Large / equipment (depreciation review)" },
            { value: "doubledip", label: "Reimbursed but still deductible" },
          ],
          apply: (r, v) => v === "noreceipt" ? (!r.receiptStatus || r.receiptStatus === "Missing")
            : v === "nopurpose" ? !String(r.businessPurpose || "").trim()
            : v === "uncategorized" ? !r.category
            : v === "cpa" ? !!r.cpaReview
            : v === "reimb" ? Store.awaitsBilling(r)
            : v === "partial" ? (Number(r.businessUsePct) || 100) < 100
            : v === "large" ? Alerts.isLargeExpense(r)
            : v === "doubledip" ? !!(r.reimbursable && r.reimbursed && r.deductible !== false)
            : true },
      ],
      columns: [
        { label: "Date", value: r => U.fmtDate(r.date), sortVal: r => r.date || "" },
        { label: "Vendor", value: r => r.vendor || "—" },
        { label: "Amount", html: r => `<strong>${U.money(r.amount)}</strong>`, sortVal: r => Number(r.amount) || 0, num: true },
        { label: "Category", value: r => r.category || "⚠ none" },
        { label: "Purpose", value: r => U.truncate(r.businessPurpose || "", 34) || "⚠ missing" },
        { label: "Receipt", html: r => r.attachmentId
            ? `<span class="receipt-action" data-lv-stop data-view-att="${r.id}" title="View attached receipt">📎 ${UI.statusBadge(SCHEMA.receiptStatuses, r.receiptStatus || "Attached")}</span>`
            : `${UI.statusBadge(SCHEMA.receiptStatuses, r.receiptStatus || "Missing")} <button class="btn btn-sm receipt-attach-btn" data-lv-stop data-attach-exp="${r.id}" title="Attach a photo or PDF">📎 Attach</button>` },
        { label: "Flags", html: r => Expenses.flags(r).slice(0, 3).map(f => UI.badge(f.t, f.c)).join(" ") },
      ],
      defaultSort: { col: 0, dir: -1 },
      rowClass: r => Expenses.flags(r).some(f => f.c === "red") ? "row-warn" : "",
      onRow: r => Expenses.openEditor(r),
      card: r => `<div class="record-card">
        <div class="record-card-top">
          <div class="record-card-title">${U.escapeHtml(r.vendor || "Expense")}</div>
          <div class="record-card-amount">${U.money(r.amount)}</div>
        </div>
        <div class="record-card-sub">${U.fmtDate(r.date)} · ${U.escapeHtml(r.category || "uncategorized")}</div>
        <div class="record-card-meta">${Expenses.flags(r).slice(0, 3).map(f => UI.badge(f.t, f.c)).join("")}
          ${r.attachmentId
            ? `<button class="btn btn-sm" data-lv-stop data-view-att="${r.id}">📎 View receipt</button>`
            : `<button class="btn btn-sm receipt-attach-btn" data-lv-stop data-attach-exp="${r.id}">📷 Attach receipt</button>`}
        </div>
      </div>`,
      empty: { icon: "💳", title: "No expenses yet", sub: "Log every business expense with a receipt and purpose — future-you at tax time says thanks.", actionLabel: "＋ Add Expense", actionId: "exp-empty-add", onAction: () => Expenses.openEditor(null) },
    });
  },
};

/* ================================================================
   RECEIPTS / DOCUMENTS
   ================================================================ */
const Receipts = (() => {
  function openEditor(rec, presets) {
    UI.openForm("receipt", rec, {
      presets,
      onSave: vals => {
        if (!(rec ? Store.update("receipt", rec.id, vals) : Store.add("receipt", vals))) return false;   // refused (a locked tax year — the notice says so): the form stays open with what was typed
        UI.toast(rec ? "Receipt updated" : "Receipt saved", "success");
        App.rerender();
      },
      deleteFn: async r => {
        const attId = (Store.get("receipt", r.id) || r).attachmentId;
        if (!Store.remove("receipt", r.id)) { App.rerender(); return; }
        if (attId) await Store.Attachments.delete(attId).catch(() => {});
        UI.toast("Receipt deleted"); App.rerender();
      },
    });
  }

  async function view(rec) {
    if (!rec.attachmentId) { openEditor(rec); return; }
    const att = await Store.Attachments.get(rec.attachmentId);
    const m = UI.modal({
      title: `📎 ${U.escapeHtml(rec.vendor || "Receipt")} — ${U.fmtDate(rec.date)}`,
      size: "lg",
      body: att
        ? (att.type === "application/pdf"
          ? `<embed src="${att.dataUrl}" type="application/pdf" style="width:100%;height:70vh;border-radius:10px">`
          : `<img src="${att.dataUrl}" style="max-width:100%;border-radius:10px;display:block;margin:0 auto" alt="Receipt">`)
        : `<div class="empty-state"><div class="es-icon">🫥</div><div class="es-title">Attachment not found</div><div class="es-sub">It may have been cleared from this browser. Reference: ${U.escapeHtml(rec.reference || rec.attachmentName || "")}</div></div>`,
      footer: `<button class="btn btn-left" id="rc-edit">✏️ Edit details</button><button class="btn" id="rc-close">Close</button>`,
    });
    m.footerEl.querySelector("#rc-close").addEventListener("click", () => m.close());
    m.footerEl.querySelector("#rc-edit").addEventListener("click", () => { m.close(); openEditor(rec); });
  }
  return { openEditor, view };
})();

Views.receipts = {
  title: "Receipts",
  render(el) {
    const S = Store.state;
    const year = App.viewYear();
    const missingExp = S.expenses.filter(e => U.yearOf(e.date) === year && (!e.receiptStatus || e.receiptStatus === "Missing"));

    el.innerHTML = UI.pageHeader("Receipts & Documents", "Attach images/PDFs (stored in this browser) or reference where the original lives.",
      `${App.yearPickerHtml()}<button class="btn btn-primary" id="rc-add">＋ Add Receipt</button>`) + `
      ${missingExp.length ? `<div class="card" style="border-color:var(--red)">
        <div class="card-title">🚨 Missing receipt report — ${year}</div>
        <div class="card-sub">${missingExp.length} expense(s) have no receipt attached or referenced.</div>
        ${missingExp.slice(0, 10).map(e => `<div class="score-line" style="cursor:pointer" data-exp="${e.id}">
          <span>${U.fmtDate(e.date)} · ${U.escapeHtml(e.vendor)} · ${U.money(e.amount)}</span><span class="bad">Fix →</span></div>`).join("")}
      </div>` : ""}
      <div id="rc-list"></div>`;

    el.querySelector("#rc-add").addEventListener("click", () => Receipts.openEditor(null));
    el.querySelectorAll("[data-exp]").forEach(x => x.addEventListener("click", () => {
      const e = Store.get("expense", x.getAttribute("data-exp"));
      if (e) Expenses.openEditor(e);
    }));

    UI.listView(el.querySelector("#rc-list"), {
      data: () => Store.all("receipt"),
      searchText: r => [r.vendor, r.reference, r.notes, Store.woLabel(r.workOrderId)].join(" "),
      filters: [
        { id: "status", label: "Status", options: SCHEMA.receiptStatuses.map(s => s.value), apply: (r, v) => r.status === v },
        { id: "yr", label: "Year", options: App.yearsWithData(), apply: (r, v) => U.yearOf(r.date) === Number(v) },
      ],
      columns: [
        { label: "Date", value: r => U.fmtDate(r.date), sortVal: r => r.date || "" },
        { label: "Vendor", value: r => r.vendor || "—" },
        { label: "Amount", html: r => r.amount ? U.money(r.amount) : "—", sortVal: r => Number(r.amount) || 0, num: true },
        { label: "Status", html: r => UI.statusBadge(SCHEMA.receiptStatuses, r.status) },
        { label: "File / reference", html: r => r.attachmentId ? UI.badge("📷 " + U.truncate(r.attachmentName || "attached", 22), "green") : U.escapeHtml(U.truncate(r.reference || "—", 30)) },
        { label: "Linked", value: r => [r.expenseId ? "expense" : "", Store.woLabel(r.workOrderId)].filter(Boolean).join(", ") || "—" },
      ],
      defaultSort: { col: 0, dir: -1 },
      onRow: r => Receipts.view(r),
      card: r => `<div class="record-card">
        <div class="record-card-top">
          <div class="record-card-title">${U.escapeHtml(r.vendor || "Receipt")}</div>
          <div class="record-card-amount">${r.amount ? U.money(r.amount) : ""}</div>
        </div>
        <div class="record-card-sub">${U.fmtDate(r.date)} ${r.attachmentId ? "· 📷 attached" : r.reference ? "· " + U.escapeHtml(U.truncate(r.reference, 30)) : ""}</div>
        <div class="record-card-meta">${UI.statusBadge(SCHEMA.receiptStatuses, r.status)}</div>
      </div>`,
      empty: { icon: "📎", title: "No receipts yet", sub: "Snap a photo in the field or reference where the paper copy lives.", actionLabel: "＋ Add Receipt", actionId: "rc-empty-add", onAction: () => Receipts.openEditor(null) },
    });
  },
};
