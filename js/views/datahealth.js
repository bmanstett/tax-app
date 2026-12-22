/* =========================================================
   views/datahealth.js — the review screens behind the
   "what needs attention" panel: side-by-side duplicate
   review, and one-tap payment-info completion for invoices
   marked paid without a date or method.
   ========================================================= */
"use strict";

const DataHealth = (() => {

  const TYPE_META = {
    expense:   { icon: "💳", label: "Expense",    open: r => Expenses.openEditor(r) },
    income:    { icon: "💵", label: "Income",     open: r => Income.openEditor(r) },
    mileage:   { icon: "🚗", label: "Mileage",    open: r => Mileage.openEditor(r) },
    invoice:   { icon: "🧾", label: "Invoice",    open: r => Invoices.openDetail(r) },
    workOrder: { icon: "📋", label: "Work order", open: r => WO.openDetail(r) },
  };

  /* ================= duplicate review ================= */

  /** Whether a cost or a trip is the client's to repay, and where that stands. */
  const billed = r => (r.reimbursable ? (r.reimbursed ? "yes, billed" : "yes, not billed yet") : "");

  /** The fields that matter when deciding which copy to keep. */
  function facts(type, r) {
    const wo = r.workOrderId ? Store.woLabel(r.workOrderId) : "";
    switch (type) {
      case "expense": return [
        ["Date", U.fmtDate(r.date)], ["Vendor", r.vendor], ["Amount", U.money(r.amount)],
        ["Category", r.category], ["Business purpose", r.businessPurpose],
        ["Work order", wo || "not linked"], ["Receipt", r.attachmentId ? "📎 attached" : (r.receiptStatus || "")],
        ["Billed to the client", billed(r)], ["Notes", r.notes],
      ];
      case "income": return [
        ["Date", U.fmtDate(r.date)], ["Client / source", Store.clientName(r.clientId) || r.sourceOther],
        ["Amount", U.money(r.amount)], ["Category", r.category], ["Invoice", Store.invLabel(r.invoiceId)],
        ["Work order", (w => (w ? Store.woLabel(w.id) : "not linked"))(Store.incomeWorkOrder(r))], ["Notes", r.notes],
      ];
      case "mileage": return [
        ["Date", U.fmtDate(r.date)], ["Destination", r.destination], ["Miles", U.num(r.miles, 1)],
        ["Purpose", r.businessPurpose], ["Work order", wo || "not linked"], ["Billed to the client", billed(r)],
        ["Parking & tolls", (Number(r.parking) || 0) + (Number(r.tolls) || 0) ? U.money((Number(r.parking) || 0) + (Number(r.tolls) || 0)) : ""], ["Notes", r.notes],
      ];
      case "invoice": return [
        ["Invoice #", r.invoiceNumber], ["Status", r.status], ["Client", Store.clientName(r.clientId)],
        ["Invoice date", U.fmtDate(r.invoiceDate)], ["Total", U.money(Store.invoiceTotal(r))],
        ["Received", Store.invoiceReceived(r) ? `${U.money(Store.invoiceReceived(r))}${r.paymentDate ? ` on ${U.fmtDate(r.paymentDate)}` : ""}` : ""],
        ["Work order", wo || "not linked"], ["Description", U.truncate(r.serviceDescription || "", 70)],
      ];
      case "workOrder": return [
        ["WO #", r.woNumber], ["Status", r.status], ["Client", Store.clientName(r.clientId)],
        ["Assigned", U.fmtDate(r.dateAssigned)], ["Fee", WO.feeText(r)], ["Claim #", r.claimNumber],
        ["Loss location", U.truncate((r.lossLocation || "").split("\n")[0], 44)],
      ];
      default: return [];
    }
  }

  /* Deleting one of a pair hands what it had to the one that's kept: the records linked to it,
     and whatever the kept one has blank. (They used to be left pointing at nothing: the payment
     lost its P#, and its state, and the job it was for went back to "not invoiced".) */
  const LINKS = {
    workOrder: [["invoice", "workOrderId", "invoice", "invoices"], ["income", "workOrderId", "income entry", "income entries"], ["expense", "workOrderId", "expense", "expenses"],
      ["mileage", "workOrderId", "trip", "trips"], ["receipt", "workOrderId", "receipt", "receipts"]],
    invoice: [["income", "invoiceId", "income entry", "income entries"], ["expense", "billedInvoiceId", "billed expense", "billed expenses"], ["mileage", "billedInvoiceId", "billed trip", "billed trips"]],
    expense: [["receipt", "expenseId", "receipt", "receipts"], ["asset", "expenseId", "asset", "assets"]],
  };
  const FILLED = {
    workOrder: () => [...SCHEMA.fields.workOrder.map(f => f.key).filter(k => k && k[0] !== "_" && k !== "status" && !(k in WO.NO_LOSS)), "projectNumber", "jobFolder"],   // (not Ledger's intakeKey: it says which revisions this copy has had)
    invoice: () => ["workOrderId", "clientId"],
    income: () => ["invoiceId", "workOrderId", "clientId", "serviceType", "paymentMethod", "reference", "workState", "fieldWorkPct", "notes"],
    expense: () => ["workOrderId", "clientId", "businessPurpose", "paymentMethod", "attachmentId", "attachmentName", "receiptRef", "intakeKey", "intakeFile", ...REPAID, "notes"],
    mileage: () => ["workOrderId", "clientId", "businessPurpose", "startLocation", "parking", "tolls", ...REPAID, "notes"],
  };
  // an unticked box counts as blank: what one copy says was billed to the client was billed
  const REPAID = ["reimbursable", "reimbursed", "billedInvoiceId"];
  const PAYMENT = ["status", "amountPaid", "bonusAmount", "paymentDate", "paymentMethod", "incomeElsewhere", "incomeElsewhereDate"];

  /** Everything that points at a record → [{type, rec, patch}] to point it at `to` instead. */
  function linksOf(type, r, to) {
    const moves = (LINKS[type] || []).flatMap(([t, field]) => Store.all(t).filter(x => x[field] === r.id).map(x => ({ type: t, rec: x, patch: { [field]: to.id } })));
    // a contractor's payments sit inside the contractor's own record
    if (type === "workOrder") for (const c of Store.all("contractor")) {
      if ((c.payments || []).some(p => p.workOrderId === r.id))
        moves.push({ type: "contractor", rec: c, patch: { payments: c.payments.map(p => (p.workOrderId === r.id ? { ...p, workOrderId: to.id, updatedAt: U.nowISO() } : p)) } });
    }
    return moves;
  }
  /** What the kept record takes over because it has nothing there itself. */
  function fillsFor(type, from, to) {
    const blank = v => v === undefined || v === null || v === "" || v === false, out = {};
    for (const k of FILLED[type]()) if (blank(to[k]) && !blank(from[k])) out[k] = from[k];
    // the copy being deleted is the one the payment was recorded on
    if (type === "invoice" && Store.invoiceReceived(from) > 0.005 && !(Store.invoiceReceived(to) > 0.005))
      for (const k of PAYMENT) if ((from[k] ?? "") !== (to[k] ?? "")) out[k] = from[k] ?? (k === "status" ? to.status : null);
    if (type === "expense" && out.attachmentId) out.receiptStatus = "Attached";
    // a job that got further in the copy being deleted (its invoice and payment move over with it)
    if (type === "workOrder") {
      const order = SCHEMA.workOrderStatuses.map(s => s.value), ended = ["Loss", "Cancelled"];
      if (![from.status, to.status].some(s => ended.includes(s)) && order.indexOf(from.status) > order.indexOf(to.status)) out.status = from.status;
      // "its money is in another income entry" (marked paid with "Log it as income" unticked) was
      // said of this job: the kept copy takes it, unless it has income or such a note of its own
      if (Number(from.incomeElsewhere) > 0 && !(Number(to.incomeElsewhere) > 0) && !WO.jobIncome(to).some(i => i.category !== Store.BONUS_CATEGORY)) out.incomeElsewhere = from.incomeElsewhere;
    }
    return out;
  }

  /** "1 invoice · 2 income entries": what's linked to a record. */
  function linkedNote(type, r) {
    return (LINKS[type] || []).map(([t, field, one, many]) => {
      const n = Store.all(t).filter(x => x[field] === r.id).length;
      return n ? `${n} ${n > 1 ? many : one}` : "";
    }).filter(Boolean).join(" · ");
  }

  /** Delete one of a pair, after handing over what it had. → true when it's gone. */
  async function mergeInto(type, from, to) {
    const esc = U.escapeHtml, name = TYPE_META[type].label.toLowerCase();
    if (Store.recordLocked(from)) { UI.toast(`This ${name} is in a locked tax year, so it can't be deleted. Delete the other one, or unlock the year on the Taxes page.`, "error", 6000); return false; }
    const moves = to ? linksOf(type, from, to) : [], linked = linkedNote(type, from);
    const stuck = moves.filter(m => !Store.canUpdate(m.type, m.rec, m.patch));
    if (stuck.length) {
      UI.toast(`${stuck.length} record${stuck.length > 1 ? "s" : ""} linked to this ${name} (${stuck.slice(0, 2).map(m => Store.labelFor(m.type, m.rec)).join(", ")}) ${stuck.length > 1 ? "are" : "is"} in a locked tax year and can't move to the other one. Delete the other one instead, or unlock the year on the Taxes page.`, "error", 9000);
      return false;
    }
    const fills = to ? fillsFor(type, from, to) : {};
    // (said before the question, which promises they will be filled in)
    const cantFill = `a locked tax year stops the ${name} you'd keep from taking over what this one has. Nothing was deleted. Unlock the year on the Taxes page first.`;
    if (Object.keys(fills).length && !Store.canUpdate(type, to, fills)) { UI.toast(`This ${name} has details the other is missing, and ${cantFill}`, "error", 9000); return false; }
    const ok = await UI.confirm(`Delete this ${name}?`,
      `<strong>${esc(Store.labelFor(type, from))}</strong> will be removed.${linked ? ` What's linked to it (${esc(linked)}) moves to the one you keep.` : ""}${Object.keys(fills).some(k => k !== "status") ? " Anything the one you keep has blank is filled in from it." : ""}${fills.status ? ` The one you keep becomes <strong>${esc(fills.status)}</strong>, as this one is.` : ""} The deletion is recorded in the audit trail, and syncs to your other devices.`,
      { danger: true, confirmLabel: "Delete" });
    if (!ok) return false;
    // (looked up again: a sync may have changed either one while the question was open)
    const gone = Store.get(type, from.id), kept = to && Store.get(type, to.id);
    if (!gone) return true;
    if (to && !kept) { UI.toast("The other one of this pair is gone, so nothing was deleted", "error", 5000); return false; }
    const patch = kept ? fillsFor(type, gone, kept) : {};
    // refused (a year was locked meanwhile): nothing is deleted, or what only this copy had would be gone
    if (kept && Object.keys(patch).length && !(Store.canUpdate(type, kept, patch) && Store.update(type, kept.id, patch))) {
      UI.toast(cantFill[0].toUpperCase() + cantFill.slice(1), "error", 9000);
      return false;
    }
    if (kept) linksOf(type, gone, kept).forEach(m => Store.update(m.type, m.rec.id, m.patch));
    if (!Store.remove(type, gone.id)) return false;
    // its receipt photo goes with it, unless the kept one has it now
    if (type === "expense" && gone.attachmentId && !patch.attachmentId && !Store.all("receipt").some(x => x.attachmentId === gone.attachmentId))
      Store.Attachments.delete(gone.attachmentId).catch(() => {});
    if (kept) {
      const invoice = type === "invoice" ? kept.id : type === "income" ? (Store.get("income", kept.id) || {}).invoiceId : "";
      if (invoice) Invoices.followIncome(invoice);   // money that moved to an invoice marks it paid
      if (type === "invoice") Invoices.syncWorkOrder(Store.get("invoice", kept.id));   // the extra copy was all that was still owed: the job can close
    }
    UI.toast(`${TYPE_META[type].label} deleted${linked && kept ? `. ${linked} moved to the one you kept` : ""}`, "success", 4500);
    // the entry that went may be what marked its invoice paid: ask, as deleting it on the Income page does
    if (type === "income") await Invoices.incomeRemoved(gone.invoiceId);
    return true;
  }

  function recordCardHtml(type, r, which, other) {
    const linked = linkedNote(type, r);
    return `<div style="flex:1;min-width:230px;border:1px solid var(--border);border-radius:10px;padding:10px;background:var(--bg-elev)">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:7px">
        <strong style="font-size:12px;color:var(--text-3)">${which === 0 ? "Entered first" : "Entered later"}</strong>
        <span style="font-size:11px;color:var(--text-3)">${U.fmtDateTime(r.createdAt)}</span>
      </div>
      ${facts(type, r).filter(f => f[1] !== "" && f[1] != null).map(f => `
        <div style="display:flex;justify-content:space-between;gap:10px;font-size:12.5px;padding:2px 0">
          <span style="color:var(--text-3)">${U.escapeHtml(f[0])}</span>
          <span style="text-align:right;color:var(--text)">${U.escapeHtml(String(f[1]))}</span>
        </div>`).join("")}
      ${linked ? `<div style="font-size:11.5px;color:var(--text-3);margin-top:6px">🔗 ${U.escapeHtml(linked)} linked. If you delete this one, they move to the one you keep.</div>` : ""}
      <div style="display:flex;gap:6px;margin-top:9px">
        <button class="btn btn-sm" data-dh="open" data-type="${type}" data-id="${r.id}">Open</button>
        <button class="btn btn-sm btn-danger" data-dh="del" data-type="${type}" data-id="${r.id}" data-keep="${other ? other.id : ""}">🗑️ Delete this one</button>
      </div>
    </div>`;
  }

  function openDuplicates() {
    // (with nothing left to review, it opens on the pairs that were kept, so one can be undone)
    let showIgnored = !Store.findDuplicates().length;

    const m = UI.modal({
      title: "👯 Possible duplicate records",
      size: "lg",
      body: "",
      footer: `<button class="btn" id="dh-close">Close</button>`,
    });

    function paint() {
      const pairs = Store.findDuplicates({ includeIgnored: showIgnored });
      const ignoredCount = Store.findDuplicates({ includeIgnored: true }).filter(p => p.ignored).length;
      const open = pairs.filter(p => !p.ignored);

      m.body.innerHTML = `
        <div class="hint" style="font-size:12.5px;color:var(--text-2);margin-bottom:12px">
          These records match on date, amount, and who or where — the usual sign of an entry logged twice.
          Compare each pair, then delete the extra or keep both. Records for different work orders (P#s) are never
          listed: if a pair here is for two jobs, open each one and link it to its own work order.
        </div>
        ${open.length || (showIgnored && pairs.length) ? pairs.map(p => `
          <div style="border:1px solid var(--border-strong);border-radius:12px;padding:11px;margin-bottom:12px;${p.ignored ? "opacity:.6" : ""}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:9px">
              <div style="font-weight:700;font-size:13.5px">${TYPE_META[p.type].icon} ${U.escapeHtml(p.label)}</div>
              ${p.ignored
                ? `${UI.badge("Kept both", "slate")} <button class="btn btn-sm" data-dh="unignore" data-key="${p.key}">Undo</button>`
                : `<button class="btn btn-sm" data-dh="ignore" data-key="${p.key}">✓ Not a duplicate — keep both</button>`}
            </div>
            <div style="display:flex;gap:10px;flex-wrap:wrap">
              ${U.sortBy(p.records, r => r.createdAt || "").map((r, i, two) => recordCardHtml(p.type, r, i, two[1 - i])).join("")}
            </div>
          </div>`).join("")
        : `<div class="empty-state" style="padding:20px"><div class="es-icon">✅</div>
             <div class="es-title">No duplicates to review</div>
             <div class="es-sub">Every record looks unique.</div></div>`}
        ${ignoredCount ? `<button class="btn btn-sm" id="dh-toggle-ignored">${showIgnored ? "Hide" : "Show"} ${ignoredCount} pair(s) you kept</button>` : ""}`;

      const t = m.body.querySelector("#dh-toggle-ignored");
      if (t) t.addEventListener("click", () => { showIgnored = !showIgnored; paint(); });
    }

    m.body.addEventListener("click", async e => {
      const btn = e.target.closest("[data-dh]");
      if (!btn) return;
      const act = btn.getAttribute("data-dh");
      const type = btn.getAttribute("data-type");
      const id = btn.getAttribute("data-id");

      if (act === "open") {
        const rec = Store.get(type, id);
        if (rec) { m.close(); TYPE_META[type].open(rec); }
        return;
      }
      if (act === "ignore" || act === "unignore") {
        Store.setDuplicateIgnored(btn.getAttribute("data-key"), act === "ignore");
        paint(); App.refreshNav();
        return;
      }
      if (act === "del") {
        const rec = Store.get(type, id), keep = btn.getAttribute("data-keep"), kept = Store.get(type, keep);
        if (!rec) { paint(); return; }
        if (keep && !kept) { UI.toast("The other one of this pair is gone, so nothing was deleted", "error", 5000); paint(); return; }
        if (!(await mergeInto(type, rec, kept))) return;
        paint(); App.rerender();
      }
    });

    m.footerEl.querySelector("#dh-close").addEventListener("click", () => { m.close(); App.rerender(); });
    paint();
  }

  /* ================= paid invoices missing payment info ================= */

  function openPaymentInfoFix() {
    const invoices = Invoices.needingPaymentInfo();
    if (!invoices.length) { UI.toast("Every paid invoice already has a payment date and method ✓", "success"); return; }

    const rows = invoices.map(inv => ({ inv, guess: Invoices.paymentDateGuess(inv) }));

    const m = UI.modal({
      title: "❓ Complete the payment record",
      size: "lg",
      body: `
        <div class="hint" style="font-size:12.5px;color:var(--text-2);margin-bottom:12px">
          ${rows.length} invoice${rows.length > 1 ? "s are" : " is"} marked <strong>Paid</strong> without a payment date or method.
          Each date below is the best evidence on file — the linked income entry, or the day the invoice or its work order was
          marked paid, from the audit trail. The date decides which tax year the money counts in, so correct any you know
          differently, then apply.
        </div>
        <div class="field" style="max-width:300px;margin-bottom:14px">
          <label>Payment method to use where one is missing</label>
          <select id="dh-method">${SCHEMA.paymentMethods.map(o =>
            `<option ${o === Invoices.DEFAULT_PAYMENT_METHOD ? "selected" : ""}>${U.escapeHtml(o)}</option>`).join("")}</select>
        </div>
        ${rows.map(({ inv, guess }) => `
          <div style="border:1px solid var(--border);border-radius:10px;padding:10px;margin-bottom:9px;background:var(--bg-elev)">
            <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap">
              <div>
                <div style="font-weight:700;font-size:13.5px">${U.escapeHtml(inv.invoiceNumber || "(no number)")}</div>
                <div style="font-size:12px;color:var(--text-3)">${U.escapeHtml(Store.clientName(inv.clientId) || "—")} · ${U.money(Store.invoiceTotal(inv))}${inv.workOrderId ? " · " + U.escapeHtml(Store.woLabel(inv.workOrderId)) : ""}</div>
              </div>
              <div style="font-size:12px;color:var(--text-3);text-align:right">
                ${inv.paymentMethod ? `Method: ${U.escapeHtml(inv.paymentMethod)}` : UI.badge("method missing", "amber")}
              </div>
            </div>
            <div style="display:flex;gap:9px;align-items:center;flex-wrap:wrap;margin-top:8px">
              ${inv.paymentDate
                ? `<div style="font-size:12.5px">Payment date: <strong>${U.fmtDate(inv.paymentDate)}</strong> ✓</div>`
                : `<label style="font-size:12px;color:var(--text-3)">Payment date
                     <input type="date" data-dh-date="${inv.id}" value="${U.escapeHtml(guess.date)}"
                       style="margin-left:6px;padding:7px;border:1px solid var(--border-strong);border-radius:8px;background:var(--bg-elev);color:var(--text)">
                   </label>
                   <span style="font-size:11.5px;color:${guess.sure ? "var(--text-3)" : "var(--amber)"}">${guess.source ? (guess.sure ? "from the " : "") + U.escapeHtml(guess.source) : "no date found — pick one"}</span>
                   <span class="hint" data-dh-year="${inv.id}" style="flex-basis:100%;font-size:11.5px"></span>`}
            </div>
          </div>`).join("")}`,
      footer: `<button class="btn" id="dh-pay-cancel">Cancel</button>
               <button class="btn btn-primary" id="dh-pay-apply">Apply to ${rows.length} invoice${rows.length > 1 ? "s" : ""}</button>`,
    });

    // under each date: the tax year it puts the money in
    const byId = new Map(rows.map(r => [r.inv.id, r.inv]));
    const paintYear = box => {
      const id = box.getAttribute("data-dh-date"), out = m.body.querySelector(`[data-dh-year="${id}"]`);
      const d = U.readDate(box);
      const n = d.problem ? { ok: false, text: d.problem } : d.iso ? Invoices.yearNote(d.iso, byId.get(id).invoiceDate) : { ok: true, text: "" };
      out.textContent = n.text;
      out.style.color = n.ok ? "" : "var(--red)";
      return n;
    };
    m.body.querySelectorAll("[data-dh-date]").forEach(box => {
      paintYear(box);
      box.addEventListener("input", () => paintYear(box));
      box.addEventListener("change", () => paintYear(box));
    });

    m.footerEl.querySelector("#dh-pay-cancel").addEventListener("click", () => m.close());
    m.footerEl.querySelector("#dh-pay-apply").addEventListener("click", () => {
      // a day in a locked year is skipped below; it doesn't hold up the others
      const filed = box => { const d = U.readDate(box); return !d.problem && !!d.iso && Store.isYearLocked(U.yearOf(d.iso)); };
      const bad = [...m.body.querySelectorAll("[data-dh-date]")].find(box => !paintYear(box).ok && !filed(box));
      if (bad) { UI.toast(paintYear(bad).text, "error", 5000); bad.focus(); return; }
      const method = m.body.querySelector("#dh-method").value;
      let applied = 0, skipped = 0, locked = 0;
      for (const row of rows) {
        const inv = Store.get("invoice", row.inv.id), overrides = {};   // as it is now: a sync may have filled it in
        if (!inv || inv.status !== "Paid" || (inv.paymentDate && inv.paymentMethod)) continue;
        if (!inv.paymentDate) {
          const field = m.body.querySelector(`[data-dh-date="${inv.id}"]`);
          const val = field ? U.readDate(field).iso : "";
          if (!val) { skipped++; continue; }
          if (filed(field)) { locked++; continue; }
          overrides.paymentDate = val;
        }
        if (!inv.paymentMethod) overrides.paymentMethod = method;
        const saved = Invoices.applyPaymentDefaults(inv, overrides);
        if (saved === inv) { locked++; continue; }   // refused: its tax year is locked
        Invoices.syncWorkOrder(saved, { before: inv });   // the job's own payment date, when it had none
        applied++;
      }
      m.close();
      const rest = [skipped ? `${skipped} skipped (no date)` : "", locked ? `${locked} in a locked tax year, left as ${locked > 1 ? "they were" : "it was"}` : ""].filter(Boolean).join(" · ");
      UI.toast(applied ? `Payment info completed on ${applied} invoice${applied > 1 ? "s" : ""}${rest ? " · " + rest : ""}`
        : `Nothing changed${rest ? " — " + rest : ""}`, applied ? "success" : "default", 4500);
      App.rerender();
    });
  }

  /* ================= dispatcher for attention-panel taps ================= */
  function run(action) {
    if (action === "duplicates") openDuplicates();
    else if (action === "paid-missing-info") openPaymentInfoFix();
    else if (action === "travel-choice") {
      if (!WO.openTravelChooser(WO.travelChoicePending())) UI.toast("Every job already says IRS mileage or expenses ✓", "success");
    }
    else if (/^year:\d{4}$/.test(action)) App.go("dashboard", { year: action.slice(5) });   // "still to finish in 2026"
  }

  return { openDuplicates, openPaymentInfoFix, run };
})();
