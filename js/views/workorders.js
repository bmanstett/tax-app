/* =========================================================
   views/workorders.js — forensic engineering job tracker:
   list, detail view, quick actions, alerts.
   ========================================================= */
"use strict";

window.Views = window.Views || {};

const WO = (() => {

  const TM = SCHEMA.travelMethods;   // how a job's travel counts: IRS mileage / Expenses / No travel

  /* ---- derived helpers ---- */
  /* Everything linked to a job. These come off Store's lookup tables (rebuilt only
     when a record changes), so a list of a few hundred jobs — which asks this several
     times per row — no longer walks every invoice, expense and trip for each one.
     The arrays are shared: read them, never change them in place. */
  const linkedRecs = (type, w) => Store.linkedTo(type, "workOrderId", w.id);
  /** Income received for a job: the entries linked to it, plus any linked only to one of its invoices. */
  function jobIncome(w) {
    return Store.cached("jobIncome:" + w.id, () => {
      const direct = linkedRecs("income", w);
      const viaInvoice = linkedRecs("invoice", w).flatMap(i => Store.linkedTo("income", "invoiceId", i.id)).filter(i => !i.workOrderId);
      return viaInvoice.length ? [...direct, ...viaInvoice] : direct;
    });
  }
  function linked(w) {
    return {
      invoices: linkedRecs("invoice", w),
      income: jobIncome(w),
      expenses: linkedRecs("expense", w),
      mileage: linkedRecs("mileage", w),
      receipts: linkedRecs("receipt", w),
    };
  }
  /** Invoices still standing — one written off no longer bills anything. */
  const liveInvoices = w => linkedRecs("invoice", w).filter(i => i.status !== "Written Off");

  /** Work that was done but couldn't be billed or collected (see "marking a loss" below). */
  const isLoss = w => w.status === "Loss";

  /** Billing stage derived purely from linked records — no manual updating. */
  function billingState(w) {
    const L = linked(w), live = liveInvoices(w);
    if (isLoss(w)) return { label: L.income.length ? "Loss — part paid" : "Loss — not paid", color: "red", rank: 3 };
    if (live.some(i => i.status === "Partial") || (live.some(i => i.status === "Paid") && live.some(Invoices.isOutstanding))) return { label: "Part paid", color: "amber", rank: 1 };
    if (live.some(i => i.status === "Paid")) return { label: "Paid ✓", color: "green", rank: 2 };
    if (live.length) return { label: "Invoiced ✓", color: "blue", rank: 1 };
    if (L.income.length || Number(w.incomeElsewhere) > 0) return { label: "Income logged", color: "green", rank: 2 };
    return { label: "Not invoiced", color: "slate", rank: 0 };
  }

  /** What's off about a job → [{key, text, color}]. Filters match on key, never on text. */
  function warnings(w) {
    const L = linked(w);
    const out = [];
    // status vs. reality checks (catches manual status changes that don't match the records)
    const live = liveInvoices(w), settledNow = PAID.includes(w.status), came = L.income.length > 0 || Number(w.incomeElsewhere) > 0;
    const status = text => out.push({ key: "status", text, color: "amber" });
    if ((settledNow || w.status === "Invoiced") && !live.length && !came)
      status(`Marked ${w.status} — ${L.invoices.length ? "its invoice is written off" : "no invoice or income linked"}`);
    if (settledNow && live.length && !came && !live.some(i => i.status === "Paid")) status(`Marked ${w.status} — invoice not paid`);
    else if (settledNow && live.some(Invoices.isOutstanding)) status(`Marked ${w.status} — ${U.money(U.sum(live.filter(Invoices.isOutstanding), Store.invoiceBalance))} still owed`);
    // its money counts in a year, but the job doesn't say it was paid — or says another year
    if (["Submitted", "Invoiced"].includes(w.status) && !live.some(i => i.status !== "Paid") && !isPendingInvoice(w) && L.income.some(i => Store.received(i) && !isBonus(i)))
      status("Its money is in your income — not marked Paid");
    if (settledNow && w.paymentDate && L.income.length && !L.income.some(i => U.yearOf(i.date) === U.yearOf(w.paymentDate)))
      status(`Says paid in ${U.yearOf(w.paymentDate)}, but its income counts in ${U.yearOf(U.sortBy(L.income, i => i.date || "").pop().date) || "no year"}`);
    if (isLoss(w) && L.invoices.some(Invoices.isOutstanding))
      out.push({ key: "status", text: "Marked as a loss — invoice still open", color: "amber" });
    if (SCHEMA.woOpenStatuses.includes(w.status) && w.reportDueDate) {
      const dd = U.daysFromToday(w.reportDueDate);
      if (dd < 0) out.push({ key: "overdue", text: `Report overdue by ${-dd}d`, color: "red" });
      else if (dd <= 5) out.push({ key: "duesoon", text: `Report due in ${dd}d`, color: "amber" });
    }
    if (isUnbilled(w)) out.push({ key: "unbilled", text: "Submitted — not invoiced", color: "amber" });
    if (L.invoices.some(Store.invoiceIsOverdue)) out.push({ key: "invoverdue", text: "Invoice overdue", color: "red" });
    // travel: a job that doesn't say mileage or expenses yet is asked (when it comes in,
    // and again if paid); one that does is held to it (a trip for IRS mileage, linked
    // expenses for Expenses)
    const done = tripDone(w);
    let travelExpensesMissing = false;
    if (needsTravelChoice(w)) {
      out.push({ key: "travel", text: isPaid(w) ? "Paid — IRS mileage or expenses?" : "IRS mileage or expenses?", color: "amber" });
    } else if (w.travelMethod === TM.EXPENSES || w.travelMethod === TM.NONE) {
      travelExpensesMissing = w.travelMethod === TM.EXPENSES && done && !L.expenses.length;
      if (travelExpensesMissing) out.push({ key: "noexpenses", text: "Travel counted as expenses — none linked", color: "amber" });
      // an app-logged IRS trip here (e.g. from a device still on an older build) deducts
      // the drive twice — trips you logged yourself are your call
      if (L.mileage.some(m => m.autoLogged))
        out.push({ key: "doubletrip", text: `Auto-logged mileage on a job counted as ${w.travelMethod === TM.EXPENSES ? "expenses" : "no travel"}`, color: "red" });
    } else if (!L.mileage.length && done && (w.mileageAllowed || (w.travelMethod === TM.MILEAGE && isSettled(w))) && !sharedDrive(w)) {
      out.push({ key: "nomiles", text: "No mileage logged", color: "amber" });
    }
    if ((Number(w.parkingTolls) || 0) > 0 && !L.expenses.length && !travelExpensesMissing)
      out.push({ key: "parking", text: "Parking/tolls expected — no expenses linked", color: "amber" });
    return out;
  }

  /** The job's money. Only what has been received is income; what is billed (or still to be
      billed) is shown apart, as what the job comes to once that is paid. Costs the client
      reimbursed count as costs: the money that repaid them came in with the invoice, so it is
      in the income too. (Left out, a $200 rental the client paid back read as $200 of profit.) */
  function jobFinancials(w) {
    const L = linked(w);
    const elsewhere = U.round2(U.sum(L.invoices, Store.invoiceElsewhere) + (L.invoices.length ? 0 : Number(w.incomeElsewhere) || 0));   // in another income entry
    const income = U.round2(U.sum(L.income.filter(Store.received), r => r.amount) + elsewhere);
    const invoiced = U.sum(L.invoices, Store.invoiceTotal);
    const owed = U.round2(U.sum(L.invoices.filter(Invoices.isOutstanding), Store.invoiceBalance));
    const costs = U.sum(L.expenses, e => e.amount);
    const miCost = U.sum(L.mileage, Store.tripDeduction);
    const profit = U.round2(income - costs - miCost);
    const toCome = isPendingInvoice(w) ? pendingFee(w) + unbilledCosts(w) : isLoss(w) ? 0 : U.sum(openInvoices(w), Store.invoiceBalance);   // (a draft not sent yet, too)
    const hrs = Number(w.actualHours) || 0;
    return {
      income, elsewhere, invoiced, owed, costs: U.round2(costs + miCost), profit, whenPaid: toCome > 0.005 ? U.round2(profit + toCome) : null,
      ehr: hrs && (income || isLoss(w)) ? U.round2(profit / hrs) : null, miles: U.sum(L.mileage, m => m.miles),
    };
  }

  /** How this job's income is sourced between states (shape matches Store.incomeStateSource). */
  function stateSource(w) {
    return {
      workState: String(w.workState || "").toUpperCase(),
      officeState: String(w.officeState || Store.state.settings.officeState || "").toUpperCase(),
      pct: w.fieldWorkPct,
    };
  }
  /** "MD 50% / VA 50%" for display; "—" when nothing is set yet. */
  const stateSplitText = w => SCHEMA.describeSplit(stateSource(w));

  function feeText(w) {
    if (w.feeType === "Hourly") return `${U.money(w.hourlyRate)}/hr`;
    if (w.feeType === "T&E") return "T&E";
    return w.flatFee ? U.money(w.flatFee) : (w.feeType || "—");
  }

  /** Expected service fee for a job that hasn't been invoiced yet (organizer estimate). */
  function expectedFee(w) {
    if (w.feeType === "Hourly" || w.feeType === "T&E") {
      const hrs = Number(w.actualHours) || Number(w.estimatedHours) || 0;
      return U.round2(hrs * (Number(w.hourlyRate) || 0));
    }
    return Number(w.flatFee) || 0; // Flat Fee / Do-Not-Exceed Budget
  }

  const isBonus = i => i.category === Store.BONUS_CATEGORY;
  /** …less what has come in for it without an invoice (a retainer, say). */
  const pendingFee = w => Math.max(U.round2(expectedFee(w) - U.sum(jobIncome(w).filter(i => !isBonus(i)), i => i.amount) - (Number(w.incomeElsewhere) || 0)), 0);
  /** Costs the client is to be billed for that are on no invoice yet — what Create invoice adds to the fee. */
  function unbilledCosts(w) {
    const L = linked(w), waits = r => !!r.reimbursable && !r.reimbursed;
    const flat = w.mileageReimbType === "Flat fee" ? Number(w.mileageFlatFee) || 0 : 0;
    const miles = flat || U.sum(L.mileage.filter(waits), m => Store.tripDeduction(m) + (Number(m.parking) || 0) + (Number(m.tolls) || 0));
    return U.round2((w.mileageAllowed ? miles : 0) + U.sum(L.expenses.filter(waits), e => e.amount));
  }

  /** true when the job is expected to produce an invoice but none exists yet (and it hasn't
      been paid in full without one) */
  function isPendingInvoice(w) {
    if (w.status !== "Submitted" && !SCHEMA.woOpenStatuses.includes(w.status)) return false;
    return !liveInvoices(w).length && (!jobIncome(w).length || pendingFee(w) > 0.005);
  }
  /** The report is in and nothing has been billed for it. */
  const isUnbilled = w => w.status === "Submitted" && isPendingInvoice(w);

  /* ---- quick status change ---- */
  const PAID = ["Paid", "Closed"];
  const STATUS_DATE_STAMPS = { Inspected: "inspectionDate", Submitted: "reportSubmittedDate", Invoiced: "invoiceDate", Paid: "paymentDate" };

  /** Why a change to a job didn't take. */
  function refused(w) {
    if (!Store.get("workOrder", w.id)) {
      UI.toast(`${w.woNumber || "This work order"} no longer exists — it was deleted (possibly on your other device)`, "error", 5000);
      App.rerender();
    } else if (!document.getElementById("modal-root").children.length) {
      UI.toast(`${w.woNumber || "This work order"} is in a locked tax year — unlock the year on the Taxes page to change it`, "error", 5500);
    }
  }

  /** The day the last of a job's money came in, as far as its records say ("" when they don't). */
  const lastPaid = w => [...jobIncome(w).filter(i => Store.received(i) && !isBonus(i)).map(i => i.date),
    ...linkedRecs("invoice", w).filter(i => i.status === "Paid").map(i => i.paymentDate)].filter(Boolean).sort().pop() || "";

  /** Move a job to a status, with everything that goes along. "Paid" and "Closed" first ask for
      the payment when it isn't on the books yet, and leaving them asks whether what's in the
      income came in at all; "Loss" asks what was lost, and leaving it brings back what was
      written off. (asked: that question has been answered.) also: other fields to save with it. */
  function changeStatus(w, status, { onDone, asked = false, also = {} } = {}) {
    w = Store.get("workOrder", w.id) || w;
    if (!status || status === w.status) return;
    const settles = PAID.includes(status);
    if (PAID.includes(w.status) && !settles && !asked) {
      askTakeBack(w, status, { go: (patch, took) => {
        if (status !== "Loss") { changeStatus(w, status, { onDone, asked: true, also: patch }); return; }
        if (took) Store.update("workOrder", w.id, { status: liveInvoices(w).length ? "Invoiced" : "Submitted", ...patch });   // owed again, until the loss is confirmed
        App.rerender();
        // (given up after a payment was taken back: the page that asked still shows the job as Paid)
        openLoss(w, { onDone, onCancel: took && onDone ? () => onDone(Store.get("workOrder", w.id) || w) : null });
      } });
      return;
    }
    if (status === "Loss") { openLoss(w, { onDone }); return; }
    if (isLoss(w) && !settles && status !== "Cancelled" && !asked) { undoLoss(w, { status, onDone }); return; }
    if (settles && !asked && askForPayment(w, status, { onDone })) return;
    const patch = { status, ...(isLoss(w) ? NO_LOSS : {}), ...also };
    const dateField = STATUS_DATE_STAMPS[status];
    const notes = [];
    // the day the money came in, when the books say — not the day this was tapped
    if (settles && !patch.paymentDate && lastPaid(w)) patch.paymentDate = lastPaid(w);
    if (dateField && !w[dateField] && !patch[dateField]) { patch[dateField] = U.todayISO(); notes.push("today's date stamped"); }
    if (status === "Inspected" && !w.reportDueDate) {
      patch.reportDueDate = U.addDaysISO(patch.inspectionDate || w.inspectionDate, 7);
      if (patch.reportDueDate) notes.push(`report due ${U.fmtDateShort(patch.reportDueDate)}`);
    }
    if (status === "Submitted" && !w.invoiceDate) {
      patch.invoiceDate = patch.reportSubmittedDate || w.reportSubmittedDate;
      if (patch.invoiceDate) notes.push("invoice date = submit date");
    }
    // refused: nothing changed, so nothing is announced as done and nothing follows
    if (!Store.update("workOrder", w.id, patch)) { refused(w); return; }
    // a paid/closed job settles its invoice too: fill any blank payment date or method
    if (settles) {
      const filled = Store.state.invoices
        .filter(i => i.workOrderId === w.id && i.status === "Paid" && Object.keys(Invoices.paymentDefaults(i)).length)
        .map(i => Invoices.applyPaymentDefaults(i));
      if (filled.length) notes.push("invoice payment info filled in");
    }
    UI.toast(`${w.woNumber || "Work order"} → ${status}${notes.length ? " · " + notes.join(" · ") : ""}`, "success");
    App.rerender();
    if (onDone) onDone(Store.get("workOrder", w.id));
    // the money's in — log the drive to the loss location if it never got logged
    if (settles) autoLogMileageOnPaid(w.id);
  }

  /** What came in for a job, as its records have it → [{what, amount, date, year, locked, note, undo}],
      latest first. */
  function moneyIn(w) {
    const out = [], via = new Set();
    for (const inv of linkedRecs("invoice", w)) {
      const got = Store.invoiceReceipts(inv);
      if (!["Paid", "Partial"].includes(inv.status) || !got.length) continue;
      via.add(inv.id);
      const locked = got.some(r => r.entry && Store.isYearLocked(U.yearOf(r.date))) || !Store.canUpdate("invoice", inv, { status: "Sent", amountPaid: null, paymentDate: "" });
      out.push({ what: inv.invoiceNumber, amount: U.sum(got, r => r.amount), date: got.map(r => r.date).sort().pop(), years: [...new Set(got.map(r => U.yearOf(r.date)).filter(Boolean))].sort(), locked,
        there: got.some(r => r.elsewhere), undo: () => !!Invoices.takeBack(Store.get("invoice", inv.id) || inv) });
    }
    for (const i of jobIncome(w)) if (!via.has(i.invoiceId)) out.push({ what: "logged on the job", amount: Number(i.amount) || 0, date: i.date, years: [U.yearOf(i.date)].filter(Boolean),
      locked: Store.isYearLocked(U.yearOf(i.date)), undo: () => Store.remove("income", i.id) });
    if (!linkedRecs("invoice", w).length && Number(w.incomeElsewhere) > 0)
      out.push({ what: "in another income entry", amount: Number(w.incomeElsewhere), date: w.paymentDate, years: [], there: true, undo: () => true });
    return U.sortBy(out, r => r.date || "", -1);
  }

  /** "Paid" is coming off a job, and its money is in the income: did it come in at all? What
      didn't is taken back out, so no year counts it. go(patch, took): carry on with the change.
      saved: the form has changed the status already, so closing this leaves the income alone. */
  function askTakeBack(w, status, { go, saved = false }) {
    const rows = moneyIn(w), cleared = { paymentDate: "", incomeElsewhere: null };
    if (!rows.length) { go(w.paymentDate ? { paymentDate: "" } : {}, false); return null; }
    const esc = U.escapeHtml, first = rows.findIndex(r => !r.locked);
    const m = UI.modal({
      title: `↩︎ ${esc(w.woNumber || "This job")} wasn't paid?`,
      body: `<p class="loss-intro">${saved ? "It is" : "It goes"} from Paid to <strong>${esc(status)}</strong>, and this is in your income for it. Tick what <strong>didn't come in after all</strong>: it's taken back out, so no year counts it.</p>
        ${rows.map((r, i) => `<div class="checkbox-field"><input type="checkbox" id="tb-${i}" ${i === first ? "checked" : ""} ${r.locked ? "disabled" : ""}>
          <label for="tb-${i}"><strong>${esc(U.money(r.amount))}</strong> ${r.date ? `on ${esc(U.fmtDate(r.date))}` : ""} · ${esc(r.what)}${r.years.length ? ` · counts in ${esc(r.years.join(" and "))}` : ""}${
            r.locked ? " — that year is locked, so it stays as filed" : r.there ? ". The income entry it's part of stays: correct it on the Income page" : ""}</label></div>`).join("")}`,
      footer: `${saved ? "" : `<button class="btn" id="tb-cancel">Cancel</button>`}<button class="btn" id="tb-go"></button>`,
    });
    const picked = () => rows.filter((r, i) => m.body.querySelector("#tb-" + i).checked);
    const btn = m.footerEl.querySelector("#tb-go");
    const paint = () => {
      const some = picked().length > 0;
      btn.textContent = some ? "Take it out of my income" : "Keep it in my income";
      btn.className = `btn ${some ? "btn-danger" : "btn-primary"}`;
    };
    m.body.addEventListener("change", paint);
    paint();
    if (!saved) m.footerEl.querySelector("#tb-cancel").addEventListener("click", () => m.close());
    btn.addEventListener("click", () => {
      const off = picked();
      m.close();
      if (!saved && status !== "Loss" && !Store.canUpdate("workOrder", w, { status, ...cleared })) { refused(w); return; }
      const took = off.filter(r => r.undo());
      if (took.length) UI.toast(`${U.money(U.sum(took, r => r.amount))} taken back: ${w.woNumber || "the job"} isn't in your income for it any more`, "success", 5000);
      go(took.length === rows.length ? cleared : {}, took.length > 0);
    });
    return m;
  }

  /** A job marked Paid or Closed with its money not on the books: ask for the payment, so income
      lands in the year it arrived. date: the payment date typed in the form, or the one on a job
      that was marked paid before now · wasLoss: it was a loss until now.
      → true when there was something to ask. */
  function askForPayment(w, status, { onDone, date = PAID.includes(w.status) ? w.paymentDate || "" : "", wasLoss = isLoss(w) } = {}) {
    return Invoices.settleJob(w, status, {
      date, wasLoss,
      onLoss: () => openLoss(w, { onDone }),
      // also: null — it was only part-paid, so the job's status stays where it is
      setStatus: also => {
        const now = Store.get("workOrder", w.id);
        if (!now) return;
        // (unless the form had already saved it as paid: part of it is still owed)
        if (!also && now.status === status) Store.update("workOrder", now.id, { status: "Invoiced", paymentDate: "" });
        if (also && now.status !== status) { changeStatus(now, status, { onDone, asked: true, also }); return; }
        if (also && Object.keys(also).some(k => now[k] !== also[k])) Store.update("workOrder", now.id, also);
        App.rerender();
        if (onDone) onDone(Store.get("workOrder", w.id));
        if (also) autoLogMileageOnPaid(w.id);
      },
    });
  }

  /* ---- marking a loss ------------------------------------------------------
     Work that was done but can't be billed, or was billed and never paid. On the
     cash basis the fee was never income, so no year's income changes and there is
     nothing to deduct for the fee itself (Treas. Reg. §1.166-1(e); IRS Topic 453).
     What the job cost — its expenses and mileage — counts like any other job's.
     The job stops asking to be invoiced, and is listed with that year's losses. */
  const NO_LOSS = { lossDate: "", lossAmount: null, lossReason: "", lossNotes: "" };

  /** Marked Paid or Closed, with nothing to say the money came in: no income on it, none on its
      invoices, and not said to be in another entry. So no tax year counts it. (One with no payment
      date can belong to any year since it was assigned.) */
  const paidNoIncome = (w, year) => PAID.includes(w.status) && !jobIncome(w).length && !(Number(w.incomeElsewhere) > 0) &&
    !linkedRecs("invoice", w).some(i => Store.invoiceReceived(i) > 0.005) && (w.status === "Paid" || expectedFee(w) > 0 || linkedRecs("invoice", w).length > 0) &&
    (!year || (w.paymentDate ? U.yearOf(w.paymentDate) === Number(year) : !(U.yearOf(w.dateAssigned) > Number(year))));

  /** What a job still had coming: the open balance of its invoices (of the written-off ones, when
      none is open), else the fee not yet received and the costs the client was to be billed for. */
  function amountAtStake(w) {
    const open = openInvoices(w), list = open.length ? open : lostInvoices(w);
    return list.length ? U.round2(U.sum(list, Store.invoiceBalance)) : liveInvoices(w).length ? 0 : U.round2(pendingFee(w) + unbilledCosts(w));
  }
  /** The invoices a loss left unpaid: those written off because of it. (Ones an earlier build wrote
      off don't say why: they all count. One you wrote off by itself, before, doesn't.) */
  function lostInvoices(w) {
    const off = linkedRecs("invoice", w).filter(i => i.status === "Written Off" && Store.invoiceBalance(i) > 0.005);
    const its = off.filter(i => i.writtenOffWith === w.id);
    return its.length ? its : off.filter(i => !i.writtenOffFrom);
  }
  /** Some of a lost job's money came in after all: that much less was lost. */
  function lessLost(id, came) {
    const w = Store.get("workOrder", id);
    if (!w || !isLoss(w) || w.lossAmount == null || !(came > 0.005)) return;
    const left = Math.max(U.round2(Number(w.lossAmount) - came), 0);
    if (Store.update("workOrder", w.id, { lossAmount: left })) UI.toast(`${w.woNumber || "The job"}: ${U.money(came)} came in after all — ${U.money(left)} is still a loss`, "success", 6000);
  }
  /** …and the other way: income logged for a lost job was deleted or lowered, so that much is a
      loss after all. */
  function moreLost(id, gone) {
    const w = Store.get("workOrder", id);
    if (!w || !isLoss(w) || w.lossAmount == null || !(gone > 0.005)) return;
    const lost = U.round2(Number(w.lossAmount) + gone);
    if (Store.update("workOrder", w.id, { lossAmount: lost })) UI.toast(`${w.woNumber || "The job"}: ${U.money(gone)} didn't come in after all — ${U.money(lost)} is a loss again`, "success", 6000);
  }
  /** An income entry that sat on a job with no invoice was deleted, or moved off the job. */
  function incomeLeftJob(was) {
    const w = was && was.workOrderId && !was.invoiceId && !isBonus(was) && Store.received(was) ? Store.get("workOrder", was.workOrderId) : null;
    if (w && !liveInvoices(w).length) moreLost(w.id, Number(was.amount) || 0);
  }
  /** Income was logged for a job that has no invoice to follow it. A job that only waited for this
      money is paid now; one marked as a loss got paid after all, or lost less. */
  function incomeForJob(i, was) {
    const w = i.workOrderId ? Store.get("workOrder", i.workOrderId) : null;
    if (!w || i.invoiceId || isBonus(i) || !Store.received(i) || liveInvoices(w).length) return;
    const came = U.round2((Number(i.amount) || 0) - (was && was.workOrderId === w.id && !was.invoiceId ? Number(was.amount) || 0 : 0));
    if (was && came < -0.005 && !isBonus(was) && Store.received(was)) moreLost(w.id, -came);   // lowered: that much is lost after all
    if (!(came > 0.005)) return;
    const lost = isLoss(w) ? Number(w.lossAmount) || 0 : 0;
    if (lost && came < lost - 0.005) { lessLost(w.id, came); return; }
    if (lost || ([...PAID, "Cancelled"].every(s => s !== w.status) && ["Submitted", "Invoiced", "Loss"].includes(w.status) && expectedFee(w) > 0 && pendingFee(w) <= 0.005))
      changeStatus(w, "Paid", { asked: true, also: { paymentDate: i.date } });
  }
  /** Invoices a loss leaves with nothing left to collect. */
  const openInvoices = w => linkedRecs("invoice", w).filter(i => Invoices.isOutstanding(i) || (i.status === "Draft" && Store.invoiceBalance(i) > 0.005));

  /** Can this day be the day a loss is recorded? "" = yes. */
  function lossDateProblem(iso) {
    const y = U.yearOf(iso);
    return !y ? "Pick the day you wrote it off"
      : iso > U.todayISO() ? "That day hasn't come yet"
      : Store.isYearLocked(y) ? `Tax year ${y} is locked — pick a day in an open year, or unlock ${y} on the Taxes page` : "";
  }

  /** Mark a job as a loss: when, how much, why. Any open invoice is written off with it. */
  function openLoss(w, { onDone, onCancel } = {}) {
    w = Store.get("workOrder", w.id) || w;
    const esc = U.escapeHtml;
    const open = openInvoices(w), got = U.round2(U.sum(jobIncome(w), i => i.amount));
    let marked = false;
    const m = UI.modal({
      title: `📉 Mark ${esc(w.woNumber || "this job")} as a loss`,
      onClose: () => { if (!marked && onCancel) onCancel(); },   // Cancel, the X or Escape
      body: `
        <p class="loss-intro">For work you did that can't be invoiced, or was invoiced and won't be paid. It stops asking for an invoice and is listed with the year's losses.</p>
        <div class="form-grid">
          <div class="field"><label for="ls-date">Date written off<span class="req"> *</span></label>
            <input type="date" id="ls-date" value="${esc(U.todayISO())}"><div class="hint" id="ls-year"></div></div>
          <div class="field"><label for="ls-amt">Amount not received</label>
            <input type="number" inputmode="decimal" step="0.01" min="0" id="ls-amt" value="${amountAtStake(w) ? amountAtStake(w).toFixed(2) : ""}" placeholder="0.00">
            ${got > 0.005 ? `<div class="hint">${esc(U.money(got))} did come in for this job. That stays in your income.</div>` : ""}</div>
          <div class="field span-2"><label for="ls-why">Why wasn't it paid?</label>
            <select id="ls-why"><option value="">— pick one (optional) —</option>${SCHEMA.lossReasons.map(r => `<option ${open.length && r === "Invoiced, but never paid" ? "selected" : ""}>${esc(r)}</option>`).join("")}</select></div>
          <div class="field span-2"><label for="ls-notes">What happened (optional)</label>
            <textarea id="ls-notes" placeholder="Who you spoke with, what they said — useful if anyone asks later">${esc(w.lossNotes || "")}</textarea></div>
          ${open.length ? `<div class="field span-2"><div class="checkbox-field"><input type="checkbox" id="ls-inv" checked>
            <label for="ls-inv">Write off ${esc(open.map(i => `${i.invoiceNumber} (${U.money(Store.invoiceBalance(i))})`).join(" and "))} too</label></div></div>` : ""}
        </div>
        <div class="loss-tax"><strong>On your taxes:</strong> you never received this money, so it was never income and there's nothing to deduct for the fee itself. The job's expenses and mileage still count.</div>`,
      footer: `<button class="btn" id="ls-cancel">Cancel</button>
               <button class="btn btn-danger" id="ls-save">Mark as a loss</button>`,
    });
    const q = id => m.body.querySelector("#" + id);
    let day = "";   // the date in the box, once it's a whole one
    const paint = () => {
      const d = U.readDate(q("ls-date")), h = q("ls-year");
      day = d.iso;
      const bad = d.problem || lossDateProblem(day);
      h.textContent = bad || `Listed with ${U.yearOf(day)}'s losses`;
      h.style.color = bad ? "var(--red)" : "";
      return bad;
    };
    q("ls-date").addEventListener("input", paint); q("ls-date").addEventListener("change", paint);
    paint();
    m.footerEl.querySelector("#ls-cancel").addEventListener("click", () => m.close());
    m.footerEl.querySelector("#ls-save").addEventListener("click", () => {
      const bad = paint();
      if (bad) { UI.toast(bad, "error", 5000); return; }
      const saved = Store.update("workOrder", w.id, {
        status: "Loss", lossDate: day, lossAmount: q("ls-amt").value === "" ? null : U.round2(q("ls-amt").value),
        lossReason: q("ls-why").value, lossNotes: q("ls-notes").value.trim(),
      });
      if (!saved) { refused(w); return; }
      const alsoInvoices = !!(q("ls-inv") && q("ls-inv").checked);
      marked = true;
      m.close();
      afterLoss(saved, { writeOff: alsoInvoices });
      App.rerender();
      if (onDone) onDone(Store.get("workOrder", w.id));
      autoLogMileageOnPaid(w.id);   // you drove there all the same (last: it may ask how, on top of everything)
    });
    return m;
  }

  /** What goes with a job becoming a loss, wherever it was marked. */
  function afterLoss(w, { writeOff = false } = {}) {
    const done = writeOff ? openInvoices(w).map(i => Invoices.writeOffNow(i, w.id)).filter(Boolean) : [];
    // "Submitted" had filled in an invoice date for an invoice that was never made
    const tidy = { ...(w.invoiceDate && !linkedRecs("invoice", w).length ? { invoiceDate: "" } : {}), ...(w.paymentDate && !jobIncome(w).length ? { paymentDate: "" } : {}) };
    if (Object.keys(tidy).length && Store.canUpdate("workOrder", w, tidy)) Store.update("workOrder", w.id, tidy);
    UI.toast(`📉 ${w.woNumber || "Job"} marked as a loss${w.lossAmount ? ` — ${U.money(w.lossAmount)} not received` : ""}${done.length ? ` · ${done.map(i => i.invoiceNumber).join(", ")} written off` : ""}`, "success", 5000);
  }

  /** "Not a loss after all": back to where it was (or to the status picked), with what it's owed
      open again. */
  async function undoLoss(w, { onDone, status } = {}) {
    w = Store.get("workOrder", w.id) || w;
    const esc = U.escapeHtml;
    const back = lostInvoices(w);
    status = status || (back.length || liveInvoices(w).length ? "Invoiced" : w.reportSubmittedDate ? "Submitted" : w.inspectionDate ? "Report Drafting" : "New");
    const ok = await UI.confirm("Not a loss after all?",
      `<strong>${esc(w.woNumber || "This job")}</strong> goes back to <strong>${esc(status)}</strong>${back.length
        ? `, and ${esc(back.map(i => `${i.invoiceNumber} (${U.money(Store.invoiceBalance(i))})`).join(" and "))} ${back.length > 1 ? "are" : "is"} owed again` : ""}. The loss details are cleared.`,
      { confirmLabel: "Not a loss" });
    if (!ok) return;
    if (!Store.canUpdate("workOrder", w, { status, ...NO_LOSS })) { UI.toast(`${w.woNumber || "This work order"} is in a locked tax year — unlock the year on the Taxes page to change it`, "error", 5500); return; }
    back.forEach(i => Invoices.reopen(Store.get("invoice", i.id) || i));
    changeStatus(w, status, { asked: true, onDone });
  }

  /** A paid job's Payment Date was corrected in the form. The money moves with it: its own date is
      what picks the year it counts in. (Only when it's clear which payment is meant.) */
  async function movePayment(before, w) {
    const day = w.paymentDate, old = before.paymentDate;
    if (!old || !day || day === old) return;
    const invs = linkedRecs("invoice", w).filter(i => i.status === "Paid" && i.paymentDate === old);
    const loose = linkedRecs("income", w).filter(i => !i.invoiceId && i.date === old);
    if (invs.length + loose.length !== 1) return;
    const from = U.yearOf(old), to = U.yearOf(day), what = U.money(invs.length ? Store.invoiceReceived(invs[0]) : loose[0].amount);
    if (from !== to && !(await UI.confirm(`Count it in ${to} instead?`,
      `<strong>${U.escapeHtml(what)}</strong> for ${U.escapeHtml(w.woNumber || "this job")} is in your income on ${U.escapeHtml(U.fmtDate(old))}, so it counts in ${from}. Moved to ${U.escapeHtml(U.fmtDate(day))}, it counts in <strong>${to}</strong>.`,
      { confirmLabel: `Move it to ${to}` }))) return;
    if (invs.length) Invoices.alignDates(Store.get("invoice", invs[0].id) || invs[0], day);
    else if (Store.update("income", loose[0].id, { date: day })) UI.toast(`${what} moved to ${U.fmtDate(day)} — ${to} income`, "success", 4500);
    App.rerender();
  }

  function openStatusSheet(w, opts) {
    UI.sheet({
      title: `Status — ${w.woNumber || "Work Order"} (now: ${w.status})`,
      items: SCHEMA.workOrderStatuses.map(s => ({
        icon: s.value === w.status ? "✅" : `<span style="color:var(--${s.color === "accent" ? "accent" : s.color})">●</span>`,
        label: s.value === "Loss" ? "Loss — work done, not paid" : s.value,
        action: () => changeStatus(w, s.value, opts),
      })),
    });
  }

  /* ---- CRUD ---- */
  function openEditor(rec, presets, opts = {}) {
    // a job from before the Travel Deduction field that already has its trip logged is IRS mileage
    if (rec && rec.travelMethod === undefined && hasMileage(rec)) presets = { ...presets, travelMethod: TM.MILEAGE };
    UI.openForm("workOrder", rec, {
      presets,
      onSave: vals => {
        const before = rec ? (Store.get("workOrder", rec.id) || rec) : null;
        const now = s => vals.status === s && !(before && before.status === s);
        // the payment date says which year the money counts in: it has to be a day it can have come
        if (PAID.includes(vals.status) && vals.paymentDate && !(before && before.paymentDate === vals.paymentDate)) {
          const n = Invoices.yearNote(vals.paymentDate);
          if (!n.ok) { UI.toast(n.text, "error", 6000); return false; }
        }
        if (vals.status === "Loss") {
          if (!vals.lossDate) vals.lossDate = U.todayISO();
          const bad = (!before || before.lossDate !== vals.lossDate) && lossDateProblem(vals.lossDate);
          if (bad) { UI.toast(bad, "error", 5000); return false; }
          if (vals.lossAmount == null) vals.lossAmount = amountAtStake({ ...(before || {}), ...vals }) || null;   // (also on a job that was a loss already: the box says a blank means this)
        } else if (before && isLoss(before)) Object.assign(vals, NO_LOSS);
        // A corrected P# takes its Project # along while that is still only the copy made from the
        // old number: Ledger finds a job's folder by Project # alone, so a stale one had the job
        // added a second time. (A job already tied to its folder keeps the number its folder gave it.)
        const typedPN = String(vals.projectNumber || "").trim(), fromWO = projectFromWO(vals), fromOld = before ? projectFromWO(before) : "";
        if (!typedPN) vals.projectNumber = fromWO;
        else if (fromWO && fromOld && fromWO !== fromOld && Store.plainNumber(typedPN) === fromOld) {
          if (!before.jobFolder && !before.intakeKey) vals.projectNumber = fromWO;
          else UI.toast(`Project # is still ${typedPN}, and Ledger finds this job's folder by it. If P#${fromWO} is the right number, correct Project # too.`, "error", 8000);
        }
        const saved = rec ? Store.update("workOrder", rec.id, vals) : Store.add("workOrder", vals);
        if (!saved) {   // refused — the form stays open with what was typed
          if (rec && !Store.get("workOrder", rec.id)) UI.toast("This work order no longer exists — it was deleted (possibly on your other device)", "error", 5000);
          return false;
        }
        UI.toast(rec ? "Work order updated" : "Work order added", "success");
        if (opts.afterSave) opts.afterSave(saved);
        App.rerender();
        const wasPaid = !!before && PAID.includes(before.status), wasLoss = !!before && isLoss(before), paid = PAID.includes(saved.status);
        // "Paid" taken off: is its money really in?
        if (wasPaid && !paid) {
          setTimeout(() => askTakeBack(saved, saved.status, { saved: true, go: patch => {
            if (Object.keys(patch).some(k => (saved[k] || "") !== (patch[k] || ""))) Store.update("workOrder", saved.id, patch);
            App.rerender();
            if (saved.status === "Loss") markedLossInForm(Store.get("workOrder", saved.id) || saved);
          } }), 0);   // once this form has closed
          return;
        }
        if (now("Loss")) { markedLossInForm(saved); return; }
        if (wasLoss && !paid && !["Loss", "Cancelled"].includes(saved.status)) {   // no longer a loss: what it wrote off is owed again
          const back = lostInvoices(saved).map(i => Invoices.reopen(i)).filter(Boolean);
          if (back.length) { UI.toast(`${back.map(i => i.invoiceNumber).join(", ")} ${back.length > 1 ? "are" : "is"} owed again`, "success", 5000); App.rerender(); }
        }
        if (wasPaid && paid) movePayment(before, saved);
        // marked Paid or Closed here, with its money not on the books: ask for the payment first
        const asked = paid && !wasPaid && askForPayment(saved, saved.status, { date: saved.paymentDate, wasLoss });
        if (paid && !wasPaid && !asked && lastPaid(saved) && !saved.paymentDate) Store.update("workOrder", saved.id, { paymentDate: lastPaid(saved) });
        travelAfterEdit(before, saved, { asked });
        if (!rec && !asked) askOnArrival(saved);   // a job that just came in: IRS mileage or expenses?
      },
      deleteFn: r => { if (Store.remove("workOrder", r.id)) UI.toast("Work order deleted"); App.rerender(); },
      deleteNote: r => {
        const L = linked(r), n = (list, one, many) => (list.length ? `${list.length} ${list.length > 1 ? many || one + "s" : one}` : "");
        const kept = [n(L.invoices, "invoice"), n(L.income, "income entry", "income entries"), n(L.expenses, "expense"), n(L.mileage, "trip"), n(L.receipts, "receipt")].filter(Boolean);
        // (while another work order carries its Project #, Ledger files the folder under that one and offers no "Add it back")
        const shared = Inbox.sameProject(r).length > 0;
        return [
          kept.length ? `It has ${kept.join(", ")} linked. They stay on the books, but no longer say which job they were for.` : "",
          !(r.jobFolder || r.intakeKey) ? ""
            : shared ? "Its job folder isn't touched. Another work order carries this Project #, so Ledger files the folder under that one."
            : "Its job folder isn't touched, and Ledger won't add it back by itself. To bring it back, use Settings → Ledger → Add it back on your computer.",
        ].filter(Boolean).join(" ");
      },
    });
  }

  /** A P# typed only as the Work Order # is the job's Project # too. Ledger matches a job folder to
      its record by Project # alone, so a blank one meant the job was added a second time. (A bare
      number counts only on an FCGA job: other clients number their own way.) */
  function projectFromWO(vals) {
    const m = /^\s*(P\s*#?\s*)?(\d{4,})\s*$/i.exec(vals.woNumber || "");
    return m && (m[1] || /\bfcg/i.test(Store.clientName(vals.clientId))) ? m[2] : "";
  }

  /** "Loss" picked in the form: its open invoice still has to go, which the form can't ask. */
  async function markedLossInForm(w) {
    const open = openInvoices(w);
    const writeOff = open.length > 0 && await UI.confirm("Write off the invoice too?",
      `${U.escapeHtml(open.map(i => `${i.invoiceNumber} (${U.money(Store.invoiceBalance(i))})`).join(" and "))} ${open.length > 1 ? "are" : "is"} still open. Written off, ${open.length > 1 ? "they are" : "it is"} no longer counted as owed.`,
      { confirmLabel: "Write it off" });
    const now = Store.get("workOrder", w.id) || w, lost = amountAtStake(now);
    if (now.lossAmount == null && lost) Store.update("workOrder", w.id, { lossAmount: lost });   // (a payment taken back just now: this is what it leaves)
    afterLoss(Store.get("workOrder", w.id) || w, { writeOff });
    App.rerender();
    autoLogMileageOnPaid(w.id);
  }

  function duplicate(w) {
    const copy = { ...U.clone(w) };
    delete copy.id; delete copy.createdAt; delete copy.updatedAt;
    Object.assign(copy, {
      woNumber: "", projectNumber: "", status: "New", dateAssigned: U.todayISO(),
      inspectionDate: "", reportDueDate: "", reportSubmittedDate: "", invoiceDate: "", paymentDate: "",
      actualHours: "", signatureDate: "", ...NO_LOSS,
      travelMethod: "",   // a new trip — ask again rather than assume the last one's
    });
    openEditor(null, copy);
    UI.toast("Duplicated — set the new WO # and dates");
  }

  /** Per-mile reimbursement rate for a job: a "$0.70/mi"-style rate parsed from
      the work order's mileage note, else the configured IRS/agreed rate. */
  function mileageBillRate(w) {
    const m = String(w.mileageAmount || "").match(/\$?\s*(\d+(?:\.\d+)?)\s*(?:\/|per)\s*mi/i);
    if (m) { const r = Number(m[1]); if (r > 0 && r < 10) return r; }
    // IRS rate for the year the driving happened (inspection), else assignment year
    return Store.mileageRateOn(w.inspectionDate || w.dateAssigned || U.todayISO());
  }

  /** Where trips start: a street address from Settings (Home base, else the business
      address), or "" — then nothing is routed (see Store.officeAddress). */
  const routeStart = () => Store.officeAddress();

  /** The job's loss location as a single-line address (blank when there isn't one). */
  const lossAddress = w => U.addressLine(w && w.lossLocation);
  /** The same, for finding the place: with the job's Field / Inspection State when the address
      names no state ("1420 Main St, Springfield" alone is in Massachusetts). */
  const routeAddress = w => {
    const a = lossAddress(w);
    return a && w.workState && !SCHEMA.stateAtEnd(a) ? `${a}, ${w.workState}` : a;
  };

  /** Auto-calculate a mileage reimbursement from the office → loss-location round trip. */
  async function calcRouteMileageReimb(w) {
    const from = routeStart();
    if (!from) throw new Error("Set your office address in Settings → Home base first");
    const to = routeAddress(w);
    if (!to) throw new Error("This work order has no loss-location address to route to");
    const oneWay = await U.drivingMiles(from, to);
    // a bad address lookup must not land on a client's invoice
    if (oneWay > Store.maxRouteMiles) throw new Error(`the route came out ${U.num(oneWay, 1)} mi each way — check Settings → Home base and the job's address`);
    const miles = U.round2(oneWay * 2);
    const rate = mileageBillRate(w);
    return { oneWay: U.round2(oneWay), miles, rate, amount: U.round2(miles * rate) };
  }

  /* ---- directions: copy the address and open Google Maps ---- */

  /** Copy the loss location and hand it to Google Maps, pre-loaded as the
      destination. Both happen inside the tap so the phone doesn't block either. */
  function openDirections(w) {
    const to = routeAddress(w);
    if (!to) { UI.toast("This work order has no loss-location address yet — add one under Insured & property", "error", 5000); return; }
    const copying = U.copyText(to);                       // starts inside the user gesture
    const url = U.mapsDirectionsUrl(to);
    // (no "noopener" in the features: with it window.open() always returns null, which
    // looked like a blocked popup and sent this page to Google Maps as well)
    const win = window.open(url, "_blank");               // ditto — never after an await
    if (win) { try { win.opener = null; } catch (e) { /* cross-origin already — fine */ } }
    else location.href = url;                             // popup really blocked: go there directly
    copying.then(ok => UI.toast(ok
      ? `📋 Copied — ${U.truncate(to, 40)} · opening Google Maps`
      : `Opening Google Maps — ${U.truncate(to, 40)}`, "success", 4500));
  }

  /* ---- automatic mileage on payment ------------------------------------
     The drive to a loss location is a deduction whether or not anyone
     remembers to log it. Once a job set to IRS mileage is paid — or marked
     as a loss, since the drive was made all the same — the home-office round
     trip is calculated from the addresses and written to the mileage log. (A
     job that doesn't say yet is asked — see "travel" below — and one counted
     as expenses never gets a trip.) */

  const hasMileage = w => linkedRecs("mileage", w).length > 0;

  /* One drive can serve two jobs: a supplement, or two P#s at one property, seen on the same
     visit. Each is its own work order, but the miles go in the log once, under whichever job
     got them first. */
  const driveKey = (date, address) => {
    const a = U.addressLine(address).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    return date && a ? `${date}|${a}` : "";
  };
  /** The trip already in the log for this job's drive (same day, same address) that isn't this
      job's own, or null. */
  function sharedDrive(w) {
    const key = driveKey(tripDateFor(w), lossAddress(w));
    if (!key) return null;
    const drives = Store.cached("drives", () => {
      const byDrive = new Map();
      for (const t of Store.state.mileage) {
        const job = t.workOrderId && Store.get("workOrder", t.workOrderId);
        for (const k of [driveKey(t.date, t.destination), driveKey(t.date, job && job.lossLocation)]) {
          if (k && !byDrive.has(k)) byDrive.set(k, t);
        }
      }
      return byDrive;
    });
    const t = drives.get(key);
    return t && t.workOrderId !== w.id ? t : null;
  }
  /** Where that trip is, for a message: "P#99002". */
  const driveOwner = t => (t.workOrderId && Store.woLabel(t.workOrderId)) || "a trip with no work order";

  /** True once the job has actually been paid — a paid invoice, or the work
      order itself moved to Paid/Closed. */
  function isPaid(w) {
    if (["Paid", "Closed"].includes(w.status)) return true;
    return linkedRecs("invoice", w).some(i => i.status === "Paid");
  }
  /** Nothing more is coming in for this job: it was paid, or marked as a loss. */
  const isSettled = w => isPaid(w) || isLoss(w);

  /** The day the driving happened, best evidence first. The inspection is the
      trip; the invoice dates are only a fallback for jobs logged after the fact. */
  function tripDateFor(w) {
    const inv = linkedRecs("invoice", w).find(i => i.status === "Paid");
    return w.inspectionDate || w.reportSubmittedDate || w.dateAssigned ||
      (inv && (inv.paymentDate || inv.invoiceDate)) || w.paymentDate || U.todayISO();
  }

  /** The trip would land in a locked tax year — nothing can be logged for it. */
  const tripYearLocked = w => Store.isYearLocked(U.yearOf(tripDateFor(w)));

  /** The drive (or flight) has plausibly happened: the job is inspected or further along, or paid. */
  const TRIP_DONE = ["Inspected", "Report Drafting", "Submitted", "Invoiced", "Paid", "Closed"];
  // (a loss may have fallen through before anyone drove out — its dates, or an invoice for it, say there was a trip)
  const onSite = w => [w.inspectionDate, w.reportSubmittedDate].some(d => d && d <= U.todayISO());
  const tripDone = w => w.status === "Cancelled" ? onSite(w)   // (a cancellation fee was paid: that alone is no trip)
    : isLoss(w) ? onSite(w) || linkedRecs("invoice", w).length > 0 : TRIP_DONE.includes(w.status) || isPaid(w);

  /** The trip has happened, the job isn't counted as expenses or no travel, and nothing is
      in the mileage log for it — miles that are deductible but not being deducted. */
  const tripNotLogged = w => w.status !== "Cancelled" && tripDone(w) &&
    w.travelMethod !== TM.EXPENSES && w.travelMethod !== TM.NONE && !hasMileage(w) && !sharedDrive(w);
  /** Those jobs by the year the drive was in, which is the year its miles count in. */
  const missingTrips = year => Store.all("workOrder").filter(w => tripNotLogged(w) && U.yearOf(tripDateFor(w)) === Number(year));

  /** Jobs set to IRS mileage that are settled, have an address to route to, and no trip logged yet. */
  function pendingAutoMileage() {
    return Store.all("workOrder").filter(w =>
      w.travelMethod === TM.MILEAGE && isSettled(w) && tripDone(w) && lossAddress(w) && !hasMileage(w) && !sharedDrive(w) && !tripYearLocked(w));
  }

  /* Jobs whose distance lookup is in the air right now. A lookup takes a couple
     of seconds, and marking an invoice paid can fire this from more than one
     place — without the guard both calls would pass the "no mileage yet" check
     and the job would end up with the same trip logged twice. */
  const inFlight = new Set();

  /** Why a job isn't getting IRS mileage logged, when its travel method rules it out. */
  const notMileageReason = w => !w.travelMethod ? "IRS mileage or expenses not chosen yet"
    : w.travelMethod === TM.EXPENSES ? "this job's travel counts as expenses" : "no travel on this job";

  /** Log the home-office → loss-location round trip for one paid job set to IRS
      mileage. chosenFrom: the user just picked IRS mileage on a job whose method
      was this ("" = not chosen) and the pick isn't saved yet.
      Idempotent: a job that already has any trip linked is left alone.
      → {status: "logged"|"skipped"|"failed", reason?, trip?, miles?, oneWay?} */
  async function autoLogMileage(w, { chosenFrom } = {}) {
    const chosen = chosenFrom !== undefined;
    w = Store.get("workOrder", w.id) || w;
    if (!chosen && w.travelMethod !== TM.MILEAGE) return { status: "skipped", reason: notMileageReason(w) };
    if (!isSettled(w)) return { status: "skipped", reason: "not paid yet" };
    if (!tripDone(w)) return { status: "skipped", reason: "no inspection date, so no trip to log" };
    const logged = () => {
      const other = !hasMileage(w) && sharedDrive(w);
      return hasMileage(w) ? "mileage already logged" : other ? `this drive is already logged on ${driveOwner(other)}` : "";
    };
    if (logged()) return { status: "skipped", reason: logged() };
    if (inFlight.has(w.id)) return { status: "skipped", reason: "already being calculated" };
    const to = lossAddress(w);
    if (!to) return { status: "failed", reason: "no loss-location address on the work order" };
    const from = routeStart();
    if (!from) return { status: "failed", reason: "no street address in Settings (Home base or Business address)" };
    const date = tripDateFor(w);
    if (Store.isYearLocked(U.yearOf(date))) return { status: "skipped", reason: `tax year ${U.yearOf(date)} is locked` };

    inFlight.add(w.id);
    let route;
    try { route = await U.drivingRoute(from, routeAddress(w)); }
    finally { inFlight.delete(w.id); }
    // the lookup takes a moment — the trip may have landed, or the choice changed, meanwhile
    if (logged()) return { status: "skipped", reason: logged() };
    const now = Store.get("workOrder", w.id);
    if (!now) return { status: "skipped", reason: "the work order is gone" };   // deleted meanwhile — no orphan trip
    const nowMethod = now.travelMethod || "";
    if (nowMethod !== TM.MILEAGE && !(chosen && nowMethod === chosenFrom))
      return { status: "skipped", reason: notMileageReason(now) };

    const oneWay = U.round2(route.miles);
    // never logged on its own: a longer trip you really drove can still be added by hand
    if (oneWay > Store.maxRouteMiles)
      return { status: "failed", reason: `the route came out ${U.num(oneWay, 1)} mi each way from ${U.truncate(from, 40)} — check Settings → Home base and the job's address` };
    const miles = U.round2(oneWay * 2);
    const billed = !!now.mileageAllowed && !isLoss(now);   // the client agreed to cover it, and the job is paid
    const trip = Store.add("mileage", {
      date, tripType: "Inspection",
      startLocation: from, destination: to, roundTrip: true, miles,
      businessPurpose: `${w.jobType || "Site"} inspection — ${w.woNumber || "work order"}${w.claimNumber ? ", claim " + w.claimNumber : ""}`,
      clientId: w.clientId || "", workOrderId: w.id,
      reimbursable: billed, reimbursed: billed,
      autoLogged: true, autoApprox: !!route.approx,
      notes: `Auto-logged when this job was ${isLoss(now) ? "marked as a loss" : "paid"} — round trip from the home office, ${U.num(oneWay, 1)} mi each way by road.` +
        (route.approx ? ` The exact street number wasn't on the map, so this routes to ${U.truncate(route.matchedTo, 60)} — check the miles.` : " Edit the miles if the actual route differed."),
    });
    if (!trip) return { status: "failed", reason: "the trip could not be saved" };
    return { status: "logged", trip, miles, oneWay, approx: !!route.approx };
  }

  /* Addresses that couldn't be routed are parked here so the background sweep
     doesn't re-try (and re-nag) on every launch. Per-browser, never synced —
     "Log mileage for paid jobs" in Settings → Data health clears it and retries. */
  const SKIP_KEY = "anstett_automileage_skip";
  const skipList = () => { try { return JSON.parse(localStorage.getItem(SKIP_KEY)) || []; } catch (e) { return []; } };
  function skipAdd(id, reason) {
    const next = skipList().filter(x => x.id !== id).concat([{ id, reason, at: U.nowISO() }]);
    try { localStorage.setItem(SKIP_KEY, JSON.stringify(next.slice(-300))); } catch (e) { /* full — no matter */ }
  }
  const skipClear = () => { try { localStorage.removeItem(SKIP_KEY); } catch (e) { /* no matter */ } };
  /* The network or the map service failed (offline, a 408/429, a 5xx, or neither address lookup
     would answer): that says nothing about the address, so the job is left for the next launch
     instead of being parked. Other refusals (a 400 or 403 from the routing, an address that
     can't be found) still park, as before. */
  const routeErrorIsTransient = e => !navigator.onLine || e instanceof TypeError || !!(e && e.lookupDown) ||
    /failed \((408|429|5\d\d)\)/.test(String((e && e.message) || ""));

  /** Work through every paid job missing its mileage, one at a time.
      → {total, logged, miles, skipped, failed:[{wo, reason}]} */
  async function backfillPaidMileage({ onProgress, useSkipList = false } = {}) {
    const skipped = new Set(useSkipList ? skipList().map(x => x.id) : []);
    const todo = pendingAutoMileage().filter(w => !skipped.has(w.id));
    const out = { total: todo.length, logged: 0, miles: 0, approx: 0, skipped: 0, failed: [] };
    let n = 0;
    for (const w of todo) {
      if (onProgress) onProgress(++n, todo.length, w);
      try {
        const r = await autoLogMileage(w);
        if (r.status === "logged") { out.logged++; out.miles = U.round2(out.miles + r.miles); if (r.approx) out.approx++; }
        else { out.skipped++; if (r.status === "failed") { out.failed.push({ wo: w, reason: r.reason }); skipAdd(w.id, r.reason); } }
      } catch (e) {
        out.failed.push({ wo: w, reason: e.message });
        if (!routeErrorIsTransient(e)) skipAdd(w.id, e.message);
        else if (useSkipList) break;   // the background sweep, and the service is down: stop — the next launch retries
      }
    }
    return out;
  }

  /** A job was just paid (or marked as a loss) on this device. Set to IRS mileage → log the trip
      in the background; nothing chosen yet → ask; expenses / no travel → nothing to log. */
  function autoLogMileageOnPaid(wOrId) {
    const w = Store.get("workOrder", typeof wOrId === "string" ? wOrId : wOrId && wOrId.id);
    if (!w || inFlight.has(w.id)) return;
    if (needsTravelChoice(w)) { openTravelChooser([w]); return; }
    if (!pendingAutoMileage().some(x => x.id === w.id)) {
      // set to IRS mileage and paid, but nothing can be logged — say why instead of staying silent
      if (w.travelMethod === TM.MILEAGE && isSettled(w) && tripDone(w) && !hasMileage(w)) {
        const other = sharedDrive(w);
        if (other) { UI.toast(`🚗 ${w.woNumber || "This job"} shares its drive with ${driveOwner(other)}, where the miles are already logged. They count once.`, "default", 6000); return; }
        const why = tripYearLocked(w) ? `tax year ${U.yearOf(tripDateFor(w))} is locked`
          : !lossAddress(w) ? "no loss-location address on the work order" : "";
        if (why) UI.toast(`${w.woNumber || "Work order"} is set to IRS mileage, but no trip was logged — ${why}`, "error", 7000);
      }
      return;
    }
    UI.toast("🚗 Calculating this job's round-trip mileage…");
    autoLogMileage(w).then(r => {
      if (r.status === "logged") {
        UI.toast(`🚗 Mileage logged — ${U.num(r.miles, 1)} mi round trip from the home office ≈ ${U.money(Store.tripDeduction(r.trip))} deduction`, "success", 6000);
        App.rerenderIfIdle();   // never rebuild the page under a half-typed form
      } else if (r.status === "failed") {
        UI.toast(`Mileage not auto-logged (${r.reason}) — add the trip from the work order`, "error", 6000);
      }
    }).catch(e => UI.toast(`Mileage not auto-logged (${e.message}) — add the trip from the work order`, "error", 6000));
  }

  /** Startup sweep: catch up any paid job whose trip was never logged — jobs
      entered before this existed, imported, or synced in from another device. */
  async function autoMileageSweep() {
    if (!navigator.onLine || !routeStart()) return null;   // offline, or no office address to route from
    // Let the launch sync land first: the other device may have logged these trips already, and a
    // sweep that got ahead of it logged the same drive a second time. (Ledger waits the same way.)
    const until = Date.now() + 15000;
    while (typeof Sync !== "undefined" && Sync.busy && Date.now() < until) await new Promise(r => setTimeout(r, 250));
    if (!navigator.onLine) return null;   // the connection went while waiting
    const todo = pendingAutoMileage().filter(w => !skipList().some(x => x.id === w.id));
    if (!todo.length) return null;
    UI.toast(`🚗 Logging round-trip mileage for ${todo.length} paid job${todo.length > 1 ? "s" : ""}…`, "default", 4000);
    const res = await backfillPaidMileage({ useSkipList: true });
    if (res.logged) {
      UI.toast(`🚗 Logged ${res.logged} trip${res.logged > 1 ? "s" : ""} — ${U.num(res.miles, 0)} mi from the home office. Review them under Mileage.`, "success", 7000);
      App.rerenderIfIdle();
    }
    if (res.failed.length) {
      UI.toast(`${res.failed.length} job${res.failed.length > 1 ? "s" : ""} couldn't be routed — see Settings → Data health`, "error", 6000);
    }
    return res;
  }

  /* ---- travel: IRS mileage or actual expenses? --------------------------
     Drove your own vehicle to the loss location → the IRS standard mileage
     for the round trip. Flew in and rented a car → what the transportation
     actually cost, entered as expenses on the job. (Parking, tolls and
     lodging are expenses either way.) Each job says which (the "Travel
     Deduction" field); one that doesn't say yet is asked the moment it comes
     in — and again when it's paid — instead of having mileage logged for it
     behind your back. */

  /* Jobs whose answer is being saved right now (an IRS-mileage pick waits on a
     route lookup) — so a second tap can't race the first one. */
  const choosing = new Set();

  /** No travel method chosen and no trip logged → the job is asked: the moment it comes in,
      and again when it's paid if it still doesn't say. Cancelled jobs, losses nobody drove out
      for, jobs in a locked tax year, and jobs whose answer is being saved are left alone. */
  function needsTravelChoice(w) {
    return !!w && !w.travelMethod && w.status !== "Cancelled" && (!isLoss(w) || tripDone(w)) && !choosing.has(w.id) &&
      !hasMileage(w) && Store.canUpdate("workOrder", w, { travelMethod: TM.MILEAGE }) && !tripYearLocked(w);
  }

  /** Every job waiting on that answer, oldest trip first. */
  const travelChoicePending = () => U.sortBy(Store.all("workOrder").filter(needsTravelChoice), tripDateFor);

  /** One line on how the job's travel is counted — detail view and job summary. */
  function travelText(w) {
    const L = linked(w);
    const miles = `${U.num(U.sum(L.mileage, m => m.miles), 1)} mi logged`;
    const other = L.mileage.length ? null : sharedDrive(w);
    switch (w.travelMethod) {
      case TM.MILEAGE:
        return `IRS mileage — ${L.mileage.length ? miles : other ? `this drive is logged on ${driveOwner(other)}` : !isSettled(w) ? "the trip is logged when the job is paid" : tripDone(w) ? "trip not logged yet" : "no inspection date, so no trip"}`;
      case TM.EXPENSES:
        return `Expenses — ${L.expenses.length ? `${L.expenses.length} linked (${U.money(U.sum(L.expenses, e => e.amount))})` : "none linked yet"}`;
      case TM.NONE:
        return "No travel on this job";
      default:
        return L.mileage.length ? `IRS mileage — ${miles}` : "Not chosen yet — IRS mileage or expenses?";
    }
  }

  /** The job is over and the drive was made: its trip can be logged now. */
  const tripReady = w => isSettled(w) && tripDone(w) && !hasMileage(w) && !sharedDrive(w);

  /** After "IRS mileage" is saved: what's become of the trip, when nothing was logged just now. */
  function tripNote(w) {
    if (hasMileage(w)) return "trip already logged";
    const other = sharedDrive(w);
    return other ? `the drive is already logged on ${driveOwner(other)}, so it isn't logged again` : "the round trip is logged when the job is paid";
  }

  /** Save a travel choice; for IRS mileage on a paid job, log the round trip too.
      The choice is written in the same tick as the trip, so another device never
      sees "IRS mileage" without its trip and logs the drive a second time.
      → {saved, method, status: "logged"|"saved"|"failed", trip?, miles?, reason?} */
  async function chooseTravel(wOrId, method) {
    const w = Store.get("workOrder", typeof wOrId === "string" ? wOrId : wOrId.id);
    if (!w) return { saved: false, method, status: "failed", reason: "the work order is gone" };
    if (choosing.has(w.id)) return { saved: false, method, status: "failed", reason: "the last answer for this job is still being saved" };
    const prev = w.travelMethod || "";
    choosing.add(w.id);
    try {
      let r = null;
      if (method === TM.MILEAGE && tripReady(w)) {
        try { r = await autoLogMileage(w, { chosenFrom: prev }); }
        catch (e) { r = { status: "failed", reason: e.message }; }
        // changed from somewhere else (the form, another device) during the lookup → that wins
        const cur = Store.get("workOrder", w.id);
        if (!cur) return { saved: false, method, status: "failed", reason: "the work order is gone" };
        if ((cur.travelMethod || "") !== prev && cur.travelMethod !== method)
          return { saved: false, method, status: "failed", reason: `it was changed to ${cur.travelMethod || "“ask me”"} meanwhile` };
      }
      if (!Store.update("workOrder", w.id, { travelMethod: method }))
        return { saved: false, method, status: "failed", reason: "the work order couldn't be saved" };
      if (r && (r.status === "logged" || r.status === "failed")) return { ...r, saved: true, method };
      return { saved: true, method, status: "saved", reason: r ? r.reason : "" };
    } finally {
      choosing.delete(w.id);
    }
  }

  /** "IRS mileage" was saved on a paid job but no trip exists — say why, so a
      success message never covers for a missing trip. "" when all is well. */
  function mileageGap(w, r) {
    if (r.method !== TM.MILEAGE || r.status !== "saved" || !tripReady(w)) return "";
    return r.reason || (tripYearLocked(w) ? `tax year ${U.yearOf(tripDateFor(w))} is locked` : "the trip couldn't be logged");
  }

  /* The job detail on screen, so a travel choice made from elsewhere can refresh it. */
  let detailOnScreen = null;   // {id, m}

  /** Redraw what shows this job: the page underneath and its detail (the detail
      only when nothing is open on top of it). onDone: the caller refreshes its own
      part of the page instead (Settings, where a full rebuild would throw away
      unsaved typing and the Data health results). */
  function afterTravelChange(id, { onDone } = {}) {
    const refresh = () => (onDone ? onDone() : App.rerenderIfIdle());
    const d = detailOnScreen;
    if (d && d.id === id && d.m.el.isConnected && document.getElementById("modal-root").lastElementChild === d.m.el) {
      d.m.close();
      refresh();   // before the detail comes back — an open modal would block it
      const w = Store.get("workOrder", id);
      if (w) openDetail(w);
      return;
    }
    refresh();
  }

  /** New expense, pre-filled for this job's travel (rental car, airfare, fuel, lodging…). */
  function openTravelExpense(w, { onDone } = {}) {
    const where = lossAddress(w);
    return UI.openForm("expense", null, {
      title: "Travel Expense",
      presets: {
        date: tripDateFor(w), category: "Travel", workOrderId: w.id, clientId: w.clientId || "",
        businessPurpose: `Travel for ${w.jobType ? w.jobType.toLowerCase() + " " : ""}inspection — ${w.woNumber || "work order"}` +
          (w.claimNumber ? `, claim ${w.claimNumber}` : "") + (where ? ` (${U.truncate(where, 60)})` : ""),
      },
      onSave: v => {
        if (!Store.add("expense", v)) return false;   // refused (locked year): the form stays open
        UI.toast("Travel expense added", "success");
        setTimeout(() => afterTravelChange(w.id, { onDone }), 0);   // once this form has closed
      },
    });
  }

  /** Act on a choice made for one job, with feedback: log the trip (IRS mileage),
      or open an expense form so the costs get entered (Expenses). */
  function applyTravelChoice(w, method, { onDone } = {}) {
    const wo = w.woNumber || "Work order";
    // the question is now put on every device as a job arrives — if the other device answered
    // first, this dialog is stale, and a tap on it must not overwrite that answer
    const already = alreadyAnswered(w);
    if (already) {
      UI.toast(`${wo} is already set to ${already}`, "default", 5000);
      afterTravelChange(w.id, { onDone });
      return Promise.resolve({ saved: false, method, status: "already", current: already });
    }
    if (method === TM.MILEAGE && tripReady(w)) UI.toast("🚗 Calculating this job's round-trip mileage…");
    return chooseTravel(w, method).then(r => {
      afterTravelChange(w.id, { onDone });
      const gap = r.saved ? mileageGap(w, r) : "";
      if (!r.saved) UI.toast(`Couldn't save the travel choice — ${r.reason}`, "error", 6000);
      else if (r.status === "logged") UI.toast(`🚗 IRS mileage — ${U.num(r.miles, 1)} mi round trip from the home office logged ≈ ${U.money(Store.tripDeduction(r.trip))} deduction`, "success", 6000);
      else if (r.status === "failed") UI.toast(`${wo} set to IRS mileage, but the trip wasn't logged (${r.reason}) — add it with 🚗 Add mileage on the job`, "error", 7000);
      else if (gap) UI.toast(`${wo} set to IRS mileage, but no trip was logged — ${gap}`, "error", 7000);
      else if (method === TM.MILEAGE) UI.toast(`${wo}: IRS mileage — ${tripNote(w)}`, "success", 5000);
      else if (method === TM.EXPENSES) {
        const noExpenses = !linked(w).expenses.length;
        if (noExpenses && tripDone(w)) {
          // the trip happened — capture what it cost now
          UI.toast(`💳 ${wo}: travel counts as expenses — no mileage logged`, "success", 4500);
          openTravelExpense(w, { onDone });
        } else {
          UI.toast(`💳 ${wo}: travel counts as expenses — no mileage logged${noExpenses ? ". Add the rental, flight or rideshare as expenses on the job once you have them" : ""}`, "success", 6000);
        }
      } else UI.toast(`${wo}: no travel — nothing to log`, "success");
      return r;
    }).catch(e => UI.toast(`Couldn't save the travel choice — ${e.message}`, "error", 6000));
  }

  /* Jobs with a travel question on screen right now — never two prompts for one job. */
  const asking = new Set();

  /** The job's current travel method if it has one — i.e. the dialog showing the question is
      stale (answered meanwhile, usually on the other device). "" when it still needs an answer. */
  function alreadyAnswered(w) {
    const cur = Store.get("workOrder", w.id);
    return (cur && cur.travelMethod) || "";
  }

  /** Ask how travel counts on one or more jobs — as they come in, or once paid. One job:
      answering closes the dialog. Several: each row is answered in place. onDone: see
      afterTravelChange. arrived: the jobs just came in (wording only). */
  function openTravelChooser(list, { onDone, arrived = false } = {}) {
    list = (list || []).filter(w => w && !asking.has(w.id));
    if (!list.length) return null;
    const esc = U.escapeHtml;
    const single = list.length === 1;
    let chosen = false;
    list.forEach(w => asking.add(w.id));

    const choices = () => `
      <button type="button" class="btn btn-sm btn-primary" data-travel-pick="${esc(TM.MILEAGE)}">🚗 IRS mileage</button>
      <button type="button" class="btn btn-sm" data-travel-pick="${esc(TM.EXPENSES)}">💳 Expenses</button>
      <button type="button" class="btn btn-sm btn-ghost" data-travel-pick="${esc(TM.NONE)}">No travel</button>`;
    const row = w => {
      const ex = linked(w).expenses;
      const where = lossAddress(w), other = sharedDrive(w);
      return `<div class="travel-row" data-travel-row="${esc(w.id)}">
        <div class="travel-job">
          <div class="travel-job-title">${esc(w.woNumber || "Work order")}${w.jobType ? " · " + esc(w.jobType) : ""}${w.insuredName ? ` <span>· ${esc(U.truncate(w.insuredName, 30))}</span>` : ""}</div>
          <div class="travel-job-sub">${where ? "📍 " + esc(U.truncate(where, 64)) : "No loss-location address"} · ${
            w.inspectionDate ? "inspection " + esc(U.fmtDateShort(w.inspectionDate))
            : isPaid(w) ? "trip " + esc(U.fmtDateShort(tripDateFor(w)))
            : "assigned " + esc(U.fmtDateShort(w.dateAssigned || tripDateFor(w)))}</div>
          ${ex.length ? `<div class="travel-job-sub">💳 ${ex.length} expense${ex.length > 1 ? "s" : ""} already linked (${esc(U.money(U.sum(ex, e => e.amount)))})</div>` : ""}
          ${other ? `<div class="travel-job-sub">🚗 A trip there on that day is logged on ${esc(driveOwner(other))}. The same drive isn't logged twice.</div>` : ""}
        </div>
        <div class="travel-choices" data-travel-choices>${choices()}</div>
      </div>`;
    };
    const rate = Store.mileageRateOn(tripDateFor(list[0]) || U.todayISO());

    const m = UI.modal({
      title: single
        ? `🚗 ${esc(list[0].woNumber || "Work order")}${isPaid(list[0]) ? " is paid" : arrived ? " just came in" : ""} — IRS mileage or expenses?`
        : `🚗 IRS mileage or expenses? — ${list.length} ${arrived ? "new " : ""}jobs`,
      body: `
        <p class="travel-intro">How do you get to the loss location — your own vehicle, or a rental, flight or rideshare — and how should that count on your taxes?</p>
        <ul class="travel-help">
          <li><strong>🚗 IRS mileage</strong> — you drive your own vehicle. The round trip from your home base is logged at the IRS rate (${Store.fmtRate(rate)}/mi) once the job is paid; that covers the car's running costs, so don't also log its gas or repairs.</li>
          <li><strong>💳 Expenses</strong> — you don't drive your own vehicle: rental car and its fuel, flight, rideshare… Enter what getting there actually costs as expenses on the job. No mileage is logged.</li>
          <li>Either way, <strong>parking, tolls, lodging and meals</strong> still go in as expenses on the job.</li>
        </ul>
        <div class="travel-list">${list.map(row).join("")}</div>
        <div class="travel-note">For a vehicle you own, the IRS generally expects one method (standard mileage or actual costs) for the whole year — confirm with your CPA.</div>`,
      footer: `<button class="btn" id="travel-later">${single ? "Decide later" : "Done"}</button>`,
      onClose: () => {
        list.forEach(w => asking.delete(w.id));
        const still = single && !chosen && Store.get("workOrder", list[0].id);
        if (still && needsTravelChoice(still)) UI.toast(`${still.woNumber || "The job"} stays on your to-do list until you choose — Dashboard or the job's page`, "default", 4500);
        if (!single) { if (onDone) onDone(); else App.rerenderIfIdle(); }
      },
    });
    m.footerEl.querySelector("#travel-later").addEventListener("click", () => m.close());

    /** Several jobs: answer one row and show how it went, right in the row. */
    function answerRow(rowEl, w, method) {
      const box = rowEl.querySelector("[data-travel-choices]");
      const already = alreadyAnswered(w);
      if (already) { box.innerHTML = `<span class="travel-status ok">✓ already set to ${esc(already)}</span>`; return; }
      box.innerHTML = `<span class="travel-status">${method === TM.MILEAGE && tripReady(w) ? "🚗 Calculating the round trip…" : "Saving…"}</span>`;
      chooseTravel(w, method).then(r => {
        const gap = r.saved ? mileageGap(w, r) : "";
        box.innerHTML =
          !r.saved ? `<span class="travel-status bad">Couldn't save — ${esc(r.reason)}</span>`
          : r.status === "logged" ? `<span class="travel-status ok">✓ IRS mileage — ${esc(U.num(r.miles, 1))} mi logged ≈ ${esc(U.money(Store.tripDeduction(r.trip)))}</span>`
          : r.status === "failed" ? `<span class="travel-status bad">IRS mileage set — trip not logged (${esc(r.reason)}). Add it from the job.</span>`
          : gap ? `<span class="travel-status bad">IRS mileage set — no trip logged (${esc(gap)}).</span>`
          : method === TM.EXPENSES ? `<span class="travel-status ok">✓ Expenses</span><button type="button" class="btn btn-sm" data-travel-expense="${esc(w.id)}">💳 Add expense</button>`
          : method === TM.MILEAGE ? `<span class="travel-status ok">✓ IRS mileage — ${esc(tripNote(w))}</span>`
          : `<span class="travel-status ok">✓ No travel</span>`;
      }).catch(e => { box.innerHTML = `<span class="travel-status bad">Couldn't save — ${esc(e.message)}</span>`; });
    }

    m.body.addEventListener("click", e => {
      const add = e.target.closest("[data-travel-expense]");
      if (add) { const w = Store.get("workOrder", add.getAttribute("data-travel-expense")); if (w) openTravelExpense(w, { onDone }); return; }
      const pick = e.target.closest("[data-travel-pick]");
      if (!pick) return;
      const rowEl = pick.closest("[data-travel-row]");
      const w = rowEl && Store.get("workOrder", rowEl.getAttribute("data-travel-row"));
      if (!w) return;
      const method = pick.getAttribute("data-travel-pick");
      if (single) { chosen = true; m.close(); applyTravelChoice(w, method, { onDone }); }
      else answerRow(rowEl, w, method);
    });
    return m;
  }

  /* ---- asking the moment a job comes in ------------------------------------
     The question is put when a job arrives, from wherever it comes: the form,
     an FCGA PDF import, Ledger (the intake agent's inbox on the desktop), or a
     sync from the other device. A job added here by hand is asked right away.
     Jobs that show up in the background are asked at the next idle moment (no
     form open, nothing being typed). Each device remembers which jobs it has
     seen, so nothing is asked twice — and the jobs already on the books when
     this build arrived aren't sprung on you all at once (they wait on the
     dashboard's list and on their own page). Per browser, never synced. */
  const SEEN_KEY = "anstett_wo_seen";
  const seenIds = () => { try { return new Set(JSON.parse(localStorage.getItem(SEEN_KEY)) || []); } catch (e) { return new Set(); } };
  const seenExists = () => { try { return localStorage.getItem(SEEN_KEY) !== null; } catch (e) { return false; } };
  const saveSeen = set => { try { localStorage.setItem(SEEN_KEY, JSON.stringify([...set].slice(-6000))); } catch (e) { /* full — no matter */ } };
  const askQueue = new Set();   // ids waiting for an idle moment

  /** Count every work order now on the books as seen — nobody is asked about them.
      For a restore, demo data, a wipe, and the first run of this build. */
  function reseedArrivals() {
    saveSeen(new Set(Store.all("workOrder").map(w => w.id)));
    askQueue.clear();
  }

  /** First run of this build on a device: what's on the books now counts as seen, nothing is
      asked. Runs before the first sync pull, so a pull can't be mistaken for history. */
  function seedArrivals() { if (!seenExists()) reseedArrivals(); }

  /** Work orders that arrived since the last look (Ledger, a sync, an import) get the
      travel question queued. → the new records. */
  function noticeArrivals() {
    // "Sync & refresh" is about to reload the page: leave arrivals unseen — the question would
    // be closed by the reload, and a job is asked about once. The launch that follows asks.
    if (typeof AppUpdate !== "undefined" && AppUpdate.applying) return [];
    if (!seenExists()) { reseedArrivals(); return []; }
    const seen = seenIds();
    const fresh = Store.all("workOrder").filter(w => !seen.has(w.id));
    if (!fresh.length) return fresh;
    // A device with no history (fresh install, "Start fresh", "Erase everything") that suddenly
    // holds several jobs got them from a sync or a restore: that's the books, not new arrivals.
    // Remember them without asking — they wait on the dashboard's list. A single first job is asked.
    if (!seen.size && fresh.length > 1) { reseedArrivals(); return []; }
    fresh.forEach(w => seen.add(w.id));
    saveSeen(seen);
    askWhenIdle(fresh.map(w => w.id));
    return fresh;
  }

  /** Ask about these jobs as soon as nothing else is going on. */
  function askWhenIdle(ids) {
    ids.forEach(id => askQueue.add(id));
    flushTravelAsk();
  }

  /** Put the queued question now if the app is idle. → true when the dialog opened. */
  function flushTravelAsk() {
    if (!askQueue.size) return false;
    if (document.getElementById("modal-root").children.length || document.getElementById("sheet-root").children.length) return false;
    const ae = document.activeElement;
    if (ae && /INPUT|TEXTAREA|SELECT/.test(ae.tagName)) return false;
    const list = U.sortBy([...askQueue].map(id => Store.get("workOrder", id)).filter(needsTravelChoice), tripDateFor);
    askQueue.clear();
    if (!list.length) return false;
    openTravelChooser(list, { arrived: true });
    return true;
  }

  /** A job the user just added on this device (the form, a PDF import): ask right away,
      once its form has closed. */
  function askOnArrival(w) {
    if (seenExists()) { const seen = seenIds(); seen.add(w.id); saveSeen(seen); }
    setTimeout(() => {
      const cur = Store.get("workOrder", w.id);
      if (cur && needsTravelChoice(cur)) openTravelChooser([cur], { arrived: true });
    }, 0);
  }

  /** Switched a job to expenses / no travel after a trip was already auto-logged:
      offer to take that trip back out, so the drive isn't deducted twice. Trips you
      logged yourself are never touched. */
  async function offerRemoveAutoTrips(w) {
    const auto = Store.state.mileage.filter(m => m.workOrderId === w.id && m.autoLogged);
    if (!auto.length) return;
    const esc = U.escapeHtml;
    const one = auto.length === 1;
    const ok = await UI.confirm("Remove the auto-logged mileage?",
      `<strong>${esc(w.woNumber || "This job")}</strong> now counts ${w.travelMethod === TM.EXPENSES ? "its travel as <strong>expenses</strong>" : "<strong>no travel</strong>"}, ` +
      `but it still has ${one ? "an auto-logged IRS mileage trip" : `${auto.length} auto-logged IRS mileage trips`} ` +
      `(${esc(U.num(U.sum(auto, m => m.miles), 1))} mi ≈ ${esc(U.money(U.sum(auto, Store.tripDeduction)))}). ` +
      `Remove ${one ? "it" : "them"} so the drive isn't deducted twice?`,
      { confirmLabel: one ? "Remove trip" : "Remove trips", danger: true });
    if (!ok) return;
    const removed = auto.filter(m => Store.remove("mileage", m.id)).length;
    if (removed) UI.toast(`Removed ${removed} auto-logged trip${removed > 1 ? "s" : ""} from ${w.woNumber || "the job"}`, "success");
    afterTravelChange(w.id);
  }

  /** After the work-order form saves: a job that just became paid, or whose travel
      method just changed, gets its mileage log brought in line. asked: the payment is
      being asked for, and the trip follows once that's answered. */
  function travelAfterEdit(before, w, { asked = false } = {}) {
    const was = (before && before.travelMethod) || "";
    const now = w.travelMethod || "";
    if (now === TM.EXPENSES || now === TM.NONE) { if (was !== now) offerRemoveAutoTrips(w); return; }
    const paidNow = ["Paid", "Closed"].includes(w.status) && !(before && ["Paid", "Closed"].includes(before.status));
    if ((paidNow && !asked) || (now === TM.MILEAGE && was !== now)) autoLogMileageOnPaid(w.id);
  }

  function createInvoiceFrom(w, detailModal) {
    const client = Store.get("client", w.clientId);
    const L = linked(w);
    const billableTrips = L.mileage.filter(Store.awaitsBilling);
    const loggedMi = U.round2(U.sum(billableTrips, m => Store.tripDeduction(m) + (Number(m.parking) || 0) + (Number(m.tolls) || 0)));
    const flatMi = w.mileageReimbType === "Flat fee" ? (Number(w.mileageFlatFee) || 0) : 0;
    const miReimb = flatMi || loggedMi;
    // when mileage is billable per-mile but no trips are logged, calculate from the route —
    // unless the job's travel counts as expenses or no travel: you didn't drive there
    const drove = w.travelMethod !== TM.EXPENSES && w.travelMethod !== TM.NONE;
    const autoCalc = drove && w.mileageAllowed && w.mileageReimbType !== "Flat fee" && !billableTrips.length && !!(w.lossLocation || "").trim();
    const exReimb = U.round2(U.sum(L.expenses.filter(Store.awaitsBilling), e => e.amount));
    const terms = (client && client.paymentTerms) || Store.state.settings.defaultPaymentTerms || "Net 30";
    const days = { "Due on Receipt": 0, "Net 15": 15, "Net 30": 30, "Net 45": 45, "Net 60": 60 }[terms] ?? 30;
    // (the invoice page's own form: one already paid is dated and logged as income the same way)
    const m = Invoices.openEditor(null, {
      invoiceNumber: Invoices.nextNumber(), clientId: w.clientId, workOrderId: w.id,
      invoiceDate: U.todayISO(), dueDate: U.addDaysISO(U.todayISO(), days),
      status: "Draft",
      serviceDescription: `${w.serviceType || "Professional engineering services"} — ${w.jobType ? w.jobType + " loss, " : ""}claim ${w.claimNumber || "—"} (${w.woNumber || "WO"})`,
      feeType: w.feeType === "Hourly" ? "Hourly" : "Flat Fee",
      flatFee: w.flatFee || (client && client.defaultFlatFee) || "",
      hours: w.actualHours || "", rate: w.hourlyRate || (client && client.defaultHourlyRate) || "",
      mileageReimb: w.mileageAllowed ? miReimb : 0, expenseReimb: exReimb,
      notes: w.invoiceRemittance || (client && client.remittanceInstructions) || "",
    }, {
      afterSave: inv => {
        const job = Store.get("workOrder", w.id);
        if (job && inv.workOrderId === job.id && [...SCHEMA.woOpenStatuses, "Submitted"].includes(job.status))
          Store.update("workOrder", job.id, { status: "Invoiced", invoiceDate: inv.invoiceDate });
        // what this invoice bills is no longer waiting to be billed (a line left at zero billed nothing)
        const bill = (type, amount) => {
          if (!(Number(amount) > 0)) return;
          linkedRecs(type, w).filter(Store.awaitsBilling).forEach(r => {
            const patch = { reimbursed: true, billedInvoiceId: inv.id, notes: ((r.notes || "") + ` Billed on ${inv.invoiceNumber}.`).trim() };
            if (Store.canUpdate(type, r, patch)) Store.update(type, r.id, patch);
          });
        };
        bill("mileage", inv.mileageReimb);
        bill("expense", inv.expenseReimb);
        if (detailModal) detailModal.close();
        App.go("invoices", { freshLists: true });   // the new invoice must be in view
      },
    });
    // fill the mileage line from the route once the form is open (non-blocking)
    if (autoCalc && m && m.body) {
      // the lookup takes a few seconds, and changing any dropdown rebuilds the form's inputs
      // meanwhile — so the amount is written to the field that's on the form when it arrives
      const liveField = () => (m.el.isConnected ? m.body.querySelector('[data-key="mileageReimb"]') : null);
      const field = liveField();
      if (field) {
        field.disabled = true;
        UI.toast("Calculating mileage from the route…");
        calcRouteMileageReimb(w).then(res => {
          const f = liveField();
          if (!f) return;                                   // form saved or cancelled meanwhile
          f.disabled = false;
          // the form was rebuilt and an amount typed by hand since: keep it
          if (f !== field && f.value !== "" && Number(f.value) !== Number(field.value)) return;
          f.value = res.amount;
          UI.toast(`Mileage: ${U.num(res.miles, 1)} mi × ${Store.fmtRate(res.rate)}/mi = ${U.money(res.amount)} — edit if needed`, "success", 5000);
        }).catch(e => {
          const f = liveField();
          if (!f) return;
          f.disabled = false;
          UI.toast(`Mileage not auto-calculated (${e.message}). Use 📍 Calculate on the field.`, "error", 6000);
        });
      }
    } else if (!drove && w.mileageAllowed && w.mileageReimbType !== "Flat fee" && !billableTrips.length && m) {
      UI.toast(`Mileage line left at ${U.money(miReimb)} — this job's travel counts as ${w.travelMethod === TM.EXPENSES ? "expenses" : "no travel"}, so no route was calculated. Fill it in yourself if you did drive.`, "default", 6500);
    }
    return m;
  }

  function exportSummary(w) {
    const L = linked(w);
    const fin = jobFinancials(w);
    const lines = [
      `WORK ORDER SUMMARY — ${Store.state.settings.businessName}`,
      `Exported ${U.fmtDateTime(U.nowISO())}`,
      ``,
      `WO #: ${w.woNumber || ""}    Project #: ${w.projectNumber || ""}    Status: ${w.status}`,
      `Client: ${Store.clientName(w.clientId)}    Carrier: ${w.insuranceCarrier || ""}`,
      `Claim #: ${w.claimNumber || ""}    Policy #: ${w.policyNumber || ""}    CAT: ${w.catNumber || ""}`,
      `Insured: ${w.insuredName || ""}    Loss location: ${(w.lossLocation || "").replace(/\n/g, ", ")}`,
      `State sourcing of income: ${stateSplitText(w)}`,
      `Job type: ${w.jobType || ""} / ${w.residentialCommercial || ""}    Date of loss: ${U.fmtDate(w.dateOfLoss)}`,
      `Assigned: ${U.fmtDate(w.dateAssigned)}  Inspected: ${U.fmtDate(w.inspectionDate)}  Report due: ${U.fmtDate(w.reportDueDate)}  Submitted: ${U.fmtDate(w.reportSubmittedDate)}`,
      `Fee: ${w.feeType || ""} ${feeText(w)}    Hours (est/actual): ${w.estimatedHours || "—"}/${w.actualHours || "—"}`,
      ``,
      `Scope: ${w.scopeOfService || ""}`,
      `Description of loss: ${w.descriptionOfLoss || ""}`,
      ``,
      `FINANCIALS`,
      `  Invoiced: ${U.money(fin.invoiced)}   Income received: ${U.money(fin.income)}   Still owed: ${U.money(fin.owed)}   Job costs: ${U.money(fin.costs)}   Profit so far: ${U.money(fin.profit)}${fin.ehr != null ? `   Effective rate: ${U.money(fin.ehr)}/hr` : ""}`,
      ...(isLoss(w) ? [`  MARKED AS A LOSS ${U.fmtDate(w.lossDate)}: ${U.money(w.lossAmount)} not received${w.lossReason ? ` — ${w.lossReason}` : ""}${w.lossNotes ? `. ${w.lossNotes}` : ""}`] : []),
      `  Linked: ${L.invoices.length} invoice(s), ${L.expenses.length} expense(s), ${L.mileage.length} mileage trip(s) (${U.num(fin.miles, 1)} mi), ${L.receipts.length} receipt(s)`,
      `  Travel deduction: ${travelText(w)}`,
      ``,
      `Internal notes: ${w.internalNotes || ""}`,
      `CPA notes: ${w.cpaNotes || ""}`,
      `Audit notes: ${w.auditNotes || ""}`,
    ];
    U.download(`${(w.woNumber || "workorder").replace(/\W+/g, "-")}-summary.txt`, lines.join("\n"), "text/plain");
    UI.toast("Job summary downloaded", "success");
  }

  /* ---- detail modal ---- */
  function openDetail(w) {
    w = Store.get("workOrder", w.id) || w;
    const L = linked(w);
    const fin = jobFinancials(w);
    const warns = warnings(w);
    const dg = UI.detailGrid;
    const val = v => v ? U.escapeHtml(v) : "";
    const multiline = v => v ? U.escapeHtml(v).replace(/\n/g, "<br>") : "";

    const askTravel = needsTravelChoice(w);
    const badges = warns.filter(x => !(askTravel && x.key === "travel"));   // the banner below asks it

    const m = UI.modal({
      title: `📋 ${U.escapeHtml(w.woNumber || "Work Order")} ${UI.statusBadge(SCHEMA.workOrderStatuses, w.status)}`,
      size: "lg",
      onClose: () => { if (detailOnScreen && detailOnScreen.m === m) detailOnScreen = null; },
      body: `
        ${badges.length ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:14px">${badges.map(x => UI.badge(x.text, x.color)).join("")}</div>` : ""}
        ${askTravel ? `
        <div class="travel-ask" id="wo-travel-ask">
          <div class="travel-ask-text"><strong>🚗 IRS mileage or expenses?</strong> ${isPaid(w) ? "This job is paid — choose" : "Choose"} how getting to the loss location counts on your taxes. Your own vehicle: IRS mileage${isPaid(w) ? "" : " (the round trip is logged when the job is paid)"}. Rental car, flight or rideshare: expenses. (Parking, tolls and lodging are expenses either way.)</div>
          <div class="travel-choices">
            <button type="button" class="btn btn-sm btn-primary" data-travel-pick="${U.escapeHtml(TM.MILEAGE)}">🚗 IRS mileage</button>
            <button type="button" class="btn btn-sm" data-travel-pick="${U.escapeHtml(TM.EXPENSES)}">💳 Expenses</button>
            <button type="button" class="btn btn-sm btn-ghost" data-travel-pick="${U.escapeHtml(TM.NONE)}">No travel</button>
          </div>
        </div>` : ""}
        ${isLoss(w) ? `
        <div class="loss-note">
          <strong>📉 Marked as a loss</strong>${w.lossDate ? ` on ${U.fmtDate(w.lossDate)}` : ""}${w.lossAmount ? ` — <strong>${U.money(w.lossAmount)}</strong> not received` : ""}${w.lossReason ? ` · ${val(w.lossReason)}` : ""}
          ${w.lossNotes ? `<div>${multiline(w.lossNotes)}</div>` : ""}
          <div class="loss-note-sub">No year counts this as income, because it was never received. The job's expenses and mileage still count, in the year you paid them.</div>
        </div>` : ""}
        <div class="wo-status-track" id="wo-status-track" title="Tap a stage to change status">
          ${SCHEMA.workOrderStatuses.map(s => `<button type="button" class="status-chip badge-${s.color}${s.value === w.status ? " current" : ""}" data-status="${U.escapeHtml(s.value)}">${U.escapeHtml(s.value)}</button>`).join("")}
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px" id="wo-actions">
          ${lossAddress(w) ? `<button class="btn btn-sm btn-go" data-act="directions" title="Copy the loss location and open Google Maps">🧭 Directions</button>` : ""}
          <button class="btn btn-sm btn-primary" data-act="edit">✏️ Edit</button>
          <button class="btn btn-sm" data-act="mileage">🚗 Add mileage</button>
          <button class="btn btn-sm" data-act="expense">💳 Add expense</button>
          <button class="btn btn-sm" data-act="receipt">📎 Add receipt</button>
          ${!liveInvoices(w).length && !isLoss(w) ? `<button class="btn btn-sm" data-act="invoice">🧾 Create invoice</button>` : ""}
          ${SCHEMA.woOpenStatuses.includes(w.status) ? `<button class="btn btn-sm" data-act="submitted">📤 Mark submitted</button>` : ""}
          ${["Submitted", "Invoiced"].includes(w.status) ? `<button class="btn btn-sm" data-act="paid">✅ Mark paid</button>` : ""}
          ${paidNoIncome(w) ? `<button class="btn btn-sm btn-primary" data-act="logpay">💵 Log its payment</button>` : ""}
          ${!["Loss", "Paid", "Closed"].includes(w.status) ? `<button class="btn btn-sm" data-act="loss" title="For work you did that can't be invoiced or won't be paid">📉 Mark as loss</button>` : ""}
          ${isLoss(w) ? `<button class="btn btn-sm" data-act="unloss">↩︎ Not a loss after all</button>` : ""}
          <button class="btn btn-sm" data-act="duplicate">🧬 Duplicate</button>
          <button class="btn btn-sm" data-act="export">⬇️ Export summary</button>
        </div>

        <div class="card" style="margin-bottom:14px">
          <div class="card-title">💼 Job financials (estimates)</div>
          <div class="detail-grid">
            ${isPendingInvoice(w) ? `<div class="detail-item"><div class="detail-label">Pending fee (not invoiced)</div><div class="detail-value" style="font-weight:800;color:var(--purple)">${U.money(pendingFee(w))}</div></div>` : ""}
            <div class="detail-item"><div class="detail-label">Invoiced</div><div class="detail-value">${U.money(fin.invoiced)}</div></div>
            ${fin.owed > 0.005 ? `<div class="detail-item"><div class="detail-label">Still owed</div><div class="detail-value" style="color:var(--amber);font-weight:700">${U.money(fin.owed)}</div></div>` : ""}
            <div class="detail-item"><div class="detail-label">Income received</div><div class="detail-value">${U.money(fin.income)}${fin.elsewhere ? `<div style="font-size:11px;color:var(--text-3)">${U.money(fin.elsewhere)} of it in another income entry</div>` : ""}</div></div>
            ${isLoss(w) ? `<div class="detail-item"><div class="detail-label">Not received (loss)</div><div class="detail-value" style="color:var(--red);font-weight:700">${U.money(w.lossAmount)}</div></div>` : ""}
            <div class="detail-item"><div class="detail-label">Job costs</div><div class="detail-value">${U.money(fin.costs)}</div></div>
            <div class="detail-item"><div class="detail-label">${fin.whenPaid != null ? "Profit so far" : isLoss(w) ? "Net on this job" : "Est. profit"}</div><div class="detail-value" style="font-weight:800;color:${fin.profit >= 0 ? "var(--green)" : "var(--red)"}">${U.money(fin.profit)}</div></div>
            ${fin.whenPaid != null ? `<div class="detail-item"><div class="detail-label">Profit once paid</div><div class="detail-value">${U.money(fin.whenPaid)}</div></div>` : ""}
            ${fin.ehr != null ? `<div class="detail-item"><div class="detail-label">Effective rate</div><div class="detail-value">${U.money(fin.ehr)}/hr</div></div>` : ""}
            <div class="detail-item"><div class="detail-label">Miles logged</div><div class="detail-value">${U.num(fin.miles, 1)}</div></div>
          </div>
        </div>

        <h3 style="font-size:13px;margin:14px 0 6px;color:var(--accent-strong);text-transform:uppercase;letter-spacing:.05em">Assignment & claim</h3>
        ${dg([
          ["Client", val(Store.clientName(w.clientId))],
          ["Project #", val(w.projectNumber)],
          ["Assigned", U.fmtDate(w.dateAssigned)],
          ["Field engineer", val(w.fieldEngineer)],
          ["PE #", val(w.peNumber)],
          ["COA #", val(w.coaNumber)],
          ["Carrier", val(w.insuranceCarrier)],
          w.carrierContact ? ["Carrier contact", val(w.carrierContact) + (w.carrierContactPhone ? "<br>" + val(w.carrierContactPhone) : "")] : null,
          ["Claim #", val(w.claimNumber)],
          ["Policy #", val(w.policyNumber)],
          ["CAT", val(w.catNumber)],
          ["Date of loss", U.fmtDate(w.dateOfLoss)],
          ["Job type", val(w.jobType)],
          ["Service", val(w.serviceType)],
          ["Property class", val(w.residentialCommercial)],
        ])}

        <h3 style="font-size:13px;margin:14px 0 6px;color:var(--accent-strong);text-transform:uppercase;letter-spacing:.05em">Insured & property</h3>
        ${dg([
          ["Insured", val(w.insuredName)],
          ["Insured contact", val(w.insuredContact)],
          ["Phone", val(w.insuredPhone)],
          ["Email", val(w.insuredEmail)],
          ["Loss location", multiline(w.lossLocation)],
          ["Work performed in", (() => {
            const src = stateSource(w);
            if (!src.workState && !src.officeState) return "";
            const txt = U.escapeHtml(stateSplitText(w));
            return src.workState && src.officeState && src.workState !== src.officeState
              ? `${txt}<div style="font-size:11px;color:var(--text-3)">${U.escapeHtml(src.workState)} inspection · ${U.escapeHtml(src.officeState)} office work</div>`
              : txt;
          })()],
          ["Description of loss", multiline(w.descriptionOfLoss)],
          ["Property", multiline(w.descriptionOfProperty)],
          ["Scope of service", multiline(w.scopeOfService)],
          ["Instructions", multiline(w.additionalNotes)],
          w.paContact ? ["Public adjuster", val(w.paContact) + (w.paPhoneEmail ? "<br>" + val(w.paPhoneEmail) : "")] : null,
          w.attorneyContact ? ["Attorney", val(w.attorneyContact) + (w.attorneyPhoneEmail ? "<br>" + val(w.attorneyPhoneEmail) : "")] : null,
        ])}

        <h3 style="font-size:13px;margin:14px 0 6px;color:var(--accent-strong);text-transform:uppercase;letter-spacing:.05em">Schedule, fees & delivery</h3>
        ${dg([
          ["Inspection", U.fmtDate(w.inspectionDate)],
          ["Report due", U.fmtDate(w.reportDueDate)],
          ["Report submitted", U.fmtDate(w.reportSubmittedDate)],
          ["Invoice date", U.fmtDate(w.invoiceDate)],
          ["Payment date", U.fmtDate(w.paymentDate)],
          ["Fee", `${val(w.feeType)} · ${val(feeText(w))}`],
          ["Hours est / actual", `${val(w.estimatedHours) || "—"} / ${val(w.actualHours) || "—"}`],
          ["Mileage reimbursable", w.mileageAllowed
            ? (w.mileageReimbType === "Flat fee"
              ? `Yes — flat fee ${w.mileageFlatFee ? U.money(w.mileageFlatFee) : "(amount not set)"}`
              : "Yes" + (w.mileageAmount ? " — " + val(w.mileageAmount) : " — per mile"))
            : "No"],
          ["Parking/tolls budget", w.parkingTolls ? U.money(w.parkingTolls) : "—"],
          ["Travel deduction", val(travelText(w))],
          ["Upload location", val(w.uploadLocation)],
          ["Report remittance", multiline(w.reportRemittance)],
          ["Invoice remittance", multiline(w.invoiceRemittance)],
          w.signatureName ? ["Signature", `${val(w.signatureName)} · ${U.fmtDate(w.signatureDate)}`] : null,
        ])}

        ${(w.internalNotes || w.cpaNotes || w.auditNotes) ? `
        <h3 style="font-size:13px;margin:14px 0 6px;color:var(--accent-strong);text-transform:uppercase;letter-spacing:.05em">Notes</h3>
        ${dg([
          w.internalNotes ? ["Internal", multiline(w.internalNotes)] : null,
          w.cpaNotes ? ["CPA", multiline(w.cpaNotes)] : null,
          w.auditNotes ? ["Audit", multiline(w.auditNotes)] : null,
        ])}` : ""}

        <h3 style="font-size:13px;margin:16px 0 6px;color:var(--accent-strong);text-transform:uppercase;letter-spacing:.05em">Linked records</h3>
        ${linkedList("🧾 Invoices", L.invoices.map(i => `${i.invoiceNumber} — ${U.money(Store.invoiceTotal(i))} — ${i.status}`))}
        ${linkedList("💵 Income", L.income.map(i => `${U.fmtDate(i.date)} — ${U.money(i.amount)} — ${i.date && !Store.received(i) ? "not counted until that day" : `counts in ${U.yearOf(i.date) || "?"}`}`))}
        ${linkedList("💳 Expenses", L.expenses.map(e => `${U.fmtDate(e.date)} — ${e.vendor} — ${U.money(e.amount)}${e.reimbursable ? (e.reimbursed ? " (reimbursed)" : " (reimbursable)") : ""}`))}
        ${linkedList("🚗 Mileage", L.mileage.map(t => `${U.fmtDate(t.date)} — ${U.num(t.miles, 1)} mi — ${U.truncate(t.destination || "?", 34)}`))}
        ${linkedList("📎 Receipts", L.receipts.map(r => `${U.fmtDate(r.date)} — ${r.vendor}${r.amount ? " — " + U.money(r.amount) : ""}`))}
        <div style="font-size:11.5px;color:var(--text-3);margin-top:12px">Created ${U.fmtDateTime(w.createdAt)} · Modified ${U.fmtDateTime(w.updatedAt)} · Full history in the Audit Trail</div>
      `,
      footer: `<button class="btn" id="wo-close">Close</button>`,
    });

    function linkedList(title, items) {
      if (!items.length) return "";
      return `<div style="margin-bottom:8px"><div style="font-size:12.5px;font-weight:700;margin-bottom:3px">${title}</div>
        ${items.map(x => `<div style="font-size:12.5px;color:var(--text-2);padding:2px 0 2px 10px;border-left:2px solid var(--border)">${U.escapeHtml(x)}</div>`).join("")}</div>`;
    }

    detailOnScreen = { id: w.id, m };
    m.footerEl.querySelector("#wo-close").addEventListener("click", () => m.close());
    const ask = m.body.querySelector("#wo-travel-ask");
    if (ask) ask.addEventListener("click", e => {
      const pick = e.target.closest("[data-travel-pick]");
      if (!pick) return;
      ask.querySelectorAll("button").forEach(b => { b.disabled = true; });
      applyTravelChoice(w, pick.getAttribute("data-travel-pick"));
    });
    m.body.querySelector("#wo-status-track").addEventListener("click", e => {
      const status = e.target.closest("[data-status]")?.getAttribute("data-status");
      if (!status) return;
      // (against what is stored: a page left behind by a change made elsewhere is redrawn, not ignored)
      const cur = Store.get("workOrder", w.id) || w;
      if (status === cur.status) { if (cur.status !== w.status) { m.close(); openDetail(cur); } return; }
      changeStatus(w, status, { onDone: nw => { m.close(); openDetail(nw); } });
    });
    m.body.querySelector("#wo-actions").addEventListener("click", e => {
      const act = e.target.closest("[data-act]")?.getAttribute("data-act");
      if (!act) return;
      const presets = { workOrderId: w.id, clientId: w.clientId };
      switch (act) {
        case "directions": openDirections(w); break;
        case "edit": m.close(); openEditor(w); break;
        case "mileage":
          // dated to the inspection (the day of the drive), not to today
          UI.openForm("mileage", null, { presets: { ...presets, ...(w.inspectionDate ? { date: w.inspectionDate } : {}), businessPurpose: `Inspection — ${w.jobType || "site"} (${w.woNumber || ""})`.trim(), destination: lossAddress(w), reimbursable: !!w.mileageAllowed },
            // a refused save keeps the form open with what was typed
            onSave: v => {
              const y = U.yearOf(v.date);
              if (Store.isYearLocked(y)) { UI.toast(`Tax year ${y} is locked — pick the trip's date in an open year, or unlock ${y} on the Taxes page`, "error", 6000); return false; }
              if (!Store.add("mileage", v)) return false;
              UI.toast("Mileage logged", "success"); App.rerender(); m.close(); openDetail(w);
            } });
          break;
        case "expense":
          UI.openForm("expense", null, { presets: { ...presets, businessPurpose: `Job expense — ${w.woNumber || ""}`.trim() },
            onSave: v => { if (!Store.add("expense", v)) return false; UI.toast("Expense added", "success"); App.rerender(); m.close(); openDetail(w); } });
          break;
        case "receipt":
          UI.openForm("receipt", null, { presets: { workOrderId: w.id },
            onSave: v => { if (!Store.add("receipt", v)) return false; UI.toast("Receipt saved", "success"); App.rerender(); m.close(); openDetail(w); } });
          break;
        case "invoice": createInvoiceFrom(w, m); break;
        case "submitted":
          changeStatus(w, "Submitted", { onDone: () => m.close() }); break;
        case "paid":
          changeStatus(w, "Paid", { onDone: () => m.close() }); break;
        case "logpay": askForPayment(w, w.status, { onDone: nw => { m.close(); openDetail(nw); } }); break;
        case "loss": openLoss(w, { onDone: nw => { m.close(); openDetail(nw); } }); break;
        case "unloss": undoLoss(w, { onDone: nw => { m.close(); openDetail(nw); } }); break;
        case "duplicate": m.close(); duplicate(w); break;
        case "export": exportSummary(w); break;
      }
    });
  }

  return { openEditor, openDetail, duplicate, createInvoiceFrom, warnings, jobFinancials, jobIncome, feeText, linked, changeStatus, openStatusSheet, expectedFee, isPendingInvoice, isUnbilled, tripNotLogged, missingTrips,
    openLoss, undoLoss, isLoss, isSettled, tripReady, sharedDrive, driveOwner, NO_LOSS, billingState, calcRouteMileageReimb, mileageBillRate, stateSource, stateSplitText,
    pendingFee, lostInvoices, lessLost, moreLost, incomeLeftJob, incomeForJob, amountAtStake, paidNoIncome,
    lossAddress, routeAddress, openDirections, isPaid, tripDateFor, pendingAutoMileage, autoLogMileage, autoLogMileageOnPaid, backfillPaidMileage, autoMileageSweep, skipList, skipClear, routeStart,
    needsTravelChoice, travelChoicePending, travelText, chooseTravel, openTravelChooser, openTravelExpense,
    noticeArrivals, reseedArrivals, seedArrivals, askWhenIdle, flushTravelAsk };
})();

Views.workorders = {
  title: "Work Orders",
  render(el) {
    el.innerHTML = UI.pageHeader("Work Orders",
      "Forensic engineering assignments — from work order to paid.",
      `<button class="btn" id="wo-import">📄 Import FCGA PDF</button>
       <button class="btn btn-primary" id="wo-add">＋ New Work Order</button>`) +
      `<div id="wo-list"></div>` + UI.disclaimerHtml();

    el.querySelector("#wo-add").addEventListener("click", () => WO.openEditor(null));
    el.querySelector("#wo-import").addEventListener("click", () => ImportWO.openImportModal());
    el.querySelector("#wo-list").addEventListener("click", e => {
      // tap a status badge → bottom sheet with all stages
      const s = e.target.closest("[data-wo-status]");
      if (s) { const w = Store.get("workOrder", s.getAttribute("data-wo-status")); if (w) WO.openStatusSheet(w); return; }
      // tap 🧭 → copy the loss location and open Google Maps
      const d = e.target.closest("[data-wo-go]");
      if (d) { const w = Store.get("workOrder", d.getAttribute("data-wo-go")); if (w) WO.openDirections(w); }
    });

    const goBtn = (w, label) => WO.lossAddress(w)
      ? `<button type="button" class="btn-go" data-lv-stop data-wo-go="${w.id}" title="Copy the address and open Google Maps">🧭${label ? " " + label : ""}</button>`
      : (label ? "" : "—");

    UI.listView(el.querySelector("#wo-list"), {
      data: () => Store.all("workOrder"),
      searchText: w => [w.woNumber, w.projectNumber, Store.clientName(w.clientId), w.claimNumber, w.insuredName, w.lossLocation, w.jobType, w.insuranceCarrier, w.workState, SCHEMA.stateName(w.workState)].join(" "),
      filters: [
        { id: "status", label: "Status", multi: true, options: SCHEMA.workOrderStatuses.map(s => s.value), apply: (w, v) => w.status === v },
        { id: "client", label: "Client", options: () => Store.all("client").map(c => ({ value: c.id, label: c.name })), apply: (w, v) => w.clientId === v },
        // same test as Store.yearData: a job belongs to the year it was assigned or inspected in
        { id: "yr", label: "Year",
          options: () => [...new Set([...App.yearsWithData(), ...Store.all("workOrder").flatMap(w => [U.yearOf(w.dateAssigned), U.yearOf(w.inspectionDate)]).filter(Boolean)])].sort((a, b) => b - a),
          apply: (w, v) => U.yearOf(w.dateAssigned) === Number(v) || U.yearOf(w.inspectionDate) === Number(v) },
        { id: "state", label: "State",
          options: () => [...new Set(Store.all("workOrder").map(w => w.workState).filter(Boolean))].sort()
            .map(c => ({ value: c, label: `${c} — ${SCHEMA.stateName(c)}` })),
          apply: (w, v) => w.workState === v },
        { id: "jobType", label: "Job Type", options: SCHEMA.jobTypes, apply: (w, v) => w.jobType === v },
        { id: "flag", label: "Alert", options: () => [
            { value: "pending", label: "Not yet invoiced (pending fees)" },
            { value: "unbilled", label: "Submitted, not invoiced" },
            { value: "overdue", label: "Report overdue" },
            { value: "nomiles", label: "Missing mileage" },
            { value: "notrip", label: "Trip done, no mileage logged" },
            { value: "travel", label: "Travel: mileage or expenses?" },
            { value: "status", label: "Status doesn't match the money" },
            ...App.yearsWithData().filter(y => Store.all("workOrder").some(w => WO.paidNoIncome(w, y))).map(y => ({ value: "noincome:" + y, label: `Marked paid in ${y}, no income logged` })),
            // one per year that has any (the dashboard's tile opens the year in view)
            ...Store.lossYears().map(y => ({ value: "loss:" + y, label: `Marked as a loss in ${y}` })),
            ...[...new Set(Store.all("workOrder").filter(WO.tripNotLogged).map(w => U.yearOf(WO.tripDateFor(w))))].sort((a, b) => b - a)
              .map(y => ({ value: "notrip:" + y, label: `Trip in ${y}, no mileage logged` })),
          ],
          apply: (w, v) => {
            if (v.startsWith("loss:")) return Store.lossSummary(v.slice(5)).jobs.some(j => j.id === w.id);
            if (v.startsWith("noincome:")) return WO.paidNoIncome(w, v.slice(9));
            if (v.startsWith("notrip:")) return WO.tripNotLogged(w) && U.yearOf(WO.tripDateFor(w)) === Number(v.slice(7));
            if (v === "pending") return WO.isPendingInvoice(w);
            if (v === "notrip") return WO.tripNotLogged(w);
            if (v === "unbilled") return WO.isUnbilled(w);
            const warns = WO.warnings(w);
            if (v === "overdue") return warns.some(x => x.key === "overdue");
            if (v === "nomiles") return warns.some(x => x.key === "nomiles");
            if (v === "status") return warns.some(x => x.key === "status");
            if (v === "travel") return warns.some(x => ["travel", "noexpenses", "doubletrip"].includes(x.key));
            return true;
          } },
      ],
      columns: [
        { label: "WO #", value: w => w.woNumber || "—", sortVal: w => w.woNumber || "" },
        { label: "Status", html: w => `<span class="status-tap" data-lv-stop data-wo-status="${w.id}" title="Tap to change status">${UI.statusBadge(SCHEMA.workOrderStatuses, w.status)}<span class="status-caret">▾</span></span>`, sortVal: w => SCHEMA.workOrderStatuses.findIndex(s => s.value === w.status) },
        { label: "Billing", html: w => { const b = WO.billingState(w); return UI.badge(b.label, b.color); }, sortVal: w => WO.billingState(w).rank },
        { label: "Client", value: w => Store.clientName(w.clientId) || "—" },
        { label: "Claim #", value: w => w.claimNumber || "—" },
        { label: "Type", html: w => w.jobType ? UI.badge(w.jobType, "slate") : "—", sortVal: w => w.jobType || "" },
        { label: "State", html: w => w.workState ? UI.badge(WO.stateSplitText(w), "purple") : "—", sortVal: w => w.workState || "" },
        { label: "Assigned", value: w => U.fmtDate(w.dateAssigned), sortVal: w => w.dateAssigned || "" },
        { label: "Report due", html: w => {
            if (!w.reportDueDate) return "—";
            const dd = U.daysFromToday(w.reportDueDate);
            const open = SCHEMA.woOpenStatuses.includes(w.status);
            const cls = open && dd < 0 ? "var(--red)" : open && dd <= 5 ? "var(--amber)" : "inherit";
            return `<span style="color:${cls};font-weight:${open && dd <= 5 ? 700 : 400}">${U.fmtDate(w.reportDueDate)}</span>`;
          }, sortVal: w => w.reportDueDate || "" },
        { label: "Fee", value: w => WO.feeText(w), sortVal: w => Number(w.flatFee) || Number(w.hourlyRate) || 0, num: true },
        { label: "⚠", html: w => WO.warnings(w).map(x => `<span title="${U.escapeHtml(x.text)}">${x.color === "red" ? "🔴" : "🟡"}</span>`).join("") || "", sortVal: w => WO.warnings(w).length },
        { label: "Go", html: w => goBtn(w), sortVal: w => WO.lossAddress(w) ? 0 : 1 },
      ],
      defaultSort: { col: 7, dir: -1 },   // Assigned, newest first
      rowClass: w => WO.warnings(w).length ? "row-warn" : "",
      onRow: w => WO.openDetail(w),
      card: w => {
        const warns = WO.warnings(w);
        return `<div class="record-card">
          <div class="record-card-top">
            <div class="record-card-title">${U.escapeHtml(w.woNumber || "WO")} · ${U.escapeHtml(w.jobType || "")}</div>
            <span class="status-tap" data-lv-stop data-wo-status="${w.id}" title="Tap to change status">${UI.statusBadge(SCHEMA.workOrderStatuses, w.status)}<span class="status-caret">▾</span></span>
          </div>
          <div class="record-card-sub">${U.escapeHtml(Store.clientName(w.clientId))} · ${U.escapeHtml(U.truncate(w.insuredName || w.lossLocation || "", 36))}</div>
          <div class="record-card-meta">
            ${goBtn(w, "Directions")}
            ${w.reportDueDate ? UI.badge(`Due ${U.fmtDateShort(w.reportDueDate)}`, SCHEMA.woOpenStatuses.includes(w.status) && U.daysFromToday(w.reportDueDate) < 0 ? "red" : "slate") : ""}
            ${w.workState ? UI.badge("📍 " + WO.stateSplitText(w), "purple") : ""}
            ${UI.badge(WO.feeText(w), "blue")}
            ${(() => { const b = WO.billingState(w); return b.rank ? UI.badge(b.label, b.color) : ""; })()}
            ${warns.map(x => UI.badge(x.text, x.color)).join("")}
          </div>
        </div>`;
      },
      empty: { icon: "📋", title: "No work orders yet", sub: "Add your first assignment, or load demo data from Settings to explore.", actionLabel: "＋ New Work Order", actionId: "wo-empty-add", onAction: () => WO.openEditor(null) },
    });
  },
};
