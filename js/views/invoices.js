/* =========================================================
   views/invoices.js — invoice tracker: aging, payments,
   printable preview, reconciliation to income.
   ========================================================= */
"use strict";

window.Views = window.Views || {};

const Invoices = (() => {

  /* ---- payment defaults ----------------------------------------------
     A paid invoice with no payment date/method is a reconciliation gap.
     Rather than leave it blank, fall back to the date the invoice (or its
     work order) was actually marked paid — read out of the audit trail —
     and to the way payments normally arrive. Both stay editable.
     The payment date decides which tax year the money counts in, so only
     real evidence fills it in unasked. A mere guess ("the day the invoice
     was created") is offered for review and never applied on its own. */
  const DEFAULT_PAYMENT_METHOD = "ACH / Direct Deposit";
  const BONUS_CATEGORY = Store.BONUS_CATEGORY;
  const isBonus = i => i.category === BONUS_CATEGORY;
  const incomeOn = inv => Store.linkedTo("income", "invoiceId", inv.id);
  const paymentsOn = inv => incomeOn(inv).filter(i => !isBonus(i));
  const loggedOn = inv => U.round2(U.sum(paymentsOn(inv), i => i.amount));
  const latest = list => list.map(i => i.date || "").sort().pop() || "";
  /** Payments (bonuses apart) your income has under another entry · and ones no entry records. */
  const elsewhereOn = inv => U.round2(U.sum(Store.invoiceReceipts(inv).filter(r => r.elsewhere && !r.bonus), r => r.amount));
  const neverLogged = inv => U.round2(U.sum(Store.invoiceReceipts(inv).filter(r => r.missing && !r.bonus), r => r.amount));
  /** …and the day the invoice gives for those ("" when it gives none). */
  const missingDay = inv => (Store.invoiceReceipts(inv).find(r => r.missing && !r.bonus) || {}).date || "";
  /** The day its latest payment came in, as your income has it. */
  const lastDay = inv => latest([...paymentsOn(inv), { date: elsewhereOn(inv) > 0.005 ? inv.incomeElsewhereDate : "" }]);
  /** An invoice nothing has come in on · one that is no longer written off. */
  const NOT_PAID = { amountPaid: null, bonusAmount: null, paymentDate: "", paymentMethod: "", incomeElsewhere: null, incomeElsewhereDate: "" };
  const NOT_WRITTEN_OFF = { writtenOffFrom: "", writtenOffWith: "" };
  /** The most its payment entries can add up to: what the invoice says came in, plus a bonus with
      no entry of its own (one deposit, one entry, for both). */
  const loggable = inv => U.round2(Store.invoiceReceived(inv) +
    Math.max((Number(inv.bonusAmount) || 0) - U.sum(incomeOn(inv).filter(isBonus), i => i.amount), 0));

  /** Saving this income entry would put more against its invoice than the invoice comes to: the
      question to ask first (HTML), or "" when there's nothing to ask. One payment typed in twice
      is how a year ends up overstated — in two different years, if the second is in January. */
  function alreadyLogged(vals, was) {
    const esc = U.escapeHtml, bonus = isBonus(vals), amount = Number(vals.amount) || 0;
    const same = was && !bonus && was.invoiceId === vals.invoiceId && was.workOrderId === vals.workOrderId && (Number(was.amount) || 0) >= amount && !isBonus(was);
    if (bonus || same || !(amount > 0)) return "";
    const list = l => l.map(i => `${esc(U.money(i.amount))} on ${esc(U.fmtDate(i.date))}`).join(", ");
    const inv = vals.invoiceId ? Store.get("invoice", vals.invoiceId) : null;
    if (inv) {
      const others = paymentsOn(inv).filter(i => !was || i.id !== was.id);
      const total = Math.max(Store.invoiceTotal(inv), loggable(inv));
      if (others.length && U.sum(others, i => i.amount) + amount > total + 0.005)
        return `<strong>${esc(inv.invoiceNumber)}</strong> comes to ${esc(U.money(Store.invoiceTotal(inv)))}, and your income already has ${list(others)} for it. If this ${esc(U.money(amount))} is the same money, cancel: logged twice, it's taxed twice.`;
      const there = Store.invoiceElsewhere(inv);
      if (there > 0.005)
        return `You marked ${esc(U.money(there))} of <strong>${esc(inv.invoiceNumber)}</strong> as already in another income entry. Unless you've taken it out of that entry, cancel: logged here too, it's taxed twice.`;
    }
    // the job's money is in already: through its invoice, when none is picked here — or, when one is, from before there was an invoice
    const w = Store.get("workOrder", vals.workOrderId || (inv && inv.workOrderId) || "");
    const matching = w ? WO.jobIncome(w).filter(i => (!was || i.id !== was.id) && !isBonus(i) && !(inv && i.invoiceId) && Math.abs((Number(i.amount) || 0) - amount) < 0.01) : [];
    return matching.length ? `Your income already has ${list(matching)} for <strong>${esc(w.woNumber || "this job")}</strong>. If this is the same money, cancel: logged twice, it's taxed twice.${
      inv ? ` To mark ${esc(inv.invoiceNumber)} paid with it, open the invoice and tap “Record payment”.` : ""}` : "";
  }

  /** Best-evidence payment date for an invoice, with the reason, most reliable first.
      sure: it says when the money came in, or when it was marked paid — not just a guess.
      A linked income entry outranks the audit trail: it's your own record of the day
      the money landed, and using it means filling this blank never re-dates income
      into another month (or tax year). */
  function paymentDateGuess(inv) {
    const w = inv.workOrderId ? Store.get("workOrder", inv.workOrderId) : null;
    const candidates = [
      [latest(paymentsOn(inv)) || latest(incomeOn(inv)), "linked income entry", true],
      [Store.statusChangedAt("invoice", inv.id, "Paid"), "date the invoice was marked paid", true],
      [w && Store.statusChangedAt("workOrder", w.id, "Paid"), "date the work order was marked paid", true],
      [w && Store.statusChangedAt("workOrder", w.id, "Closed"), "date the work order was closed", true],
      [w && w.paymentDate, "work order payment date", true],
      [U.localDateOf(inv.createdAt), "day the invoice was created — a guess", false],
      [inv.invoiceDate, "invoice date — a guess", false],
    ];
    const hit = candidates.find(c => c[0]);
    return hit ? { date: String(hit[0]).slice(0, 10), source: hit[1], sure: hit[2] } : { date: "", source: "", sure: false };
  }

  /** The blanks that can be filled on a paid invoice — {} when there's nothing to fix (or
      nothing but a guess to go on). */
  function paymentDefaults(inv) {
    if (!inv || inv.status !== "Paid") return {};
    const patch = {};
    if (!inv.paymentMethod) patch.paymentMethod = DEFAULT_PAYMENT_METHOD;
    if (!inv.paymentDate) {
      const g = paymentDateGuess(inv);
      if (g.sure) patch.paymentDate = g.date;
    }
    return patch;
  }

  /** Fill those blanks in and keep linked income dated to match. Returns the saved invoice. */
  function applyPaymentDefaults(inv, overrides = {}) {
    const patch = { ...paymentDefaults(inv), ...overrides };
    if (!Object.keys(patch).length) return inv;
    const saved = Store.update("invoice", inv.id, patch);
    if (saved && patch.paymentDate) syncIncomeDates(saved);
    return saved || inv;
  }

  /** Paid invoices still missing a payment date or method. */
  function needingPaymentInfo() {
    return Store.state.invoices.filter(i => i.status === "Paid" && (!i.paymentDate || !i.paymentMethod));
  }

  /** Fill every gap at once — runs at startup, so invoices entered before these
      defaults existed get cleaned up without anyone having to tap anything.
      A no-op once every paid invoice has a date and a method. Each fill lands in
      the audit trail, and the work order's own payment date is stamped to match. */
  function backfillPaymentInfo() {
    const fixed = [];
    for (const inv of needingPaymentInfo()) {
      if (!Object.keys(paymentDefaults(inv)).length) continue;
      const saved = applyPaymentDefaults(inv);
      if (!saved || saved === inv) continue;   // refused (a locked tax year)
      fixed.push(saved);
      const w = saved.workOrderId ? Store.get("workOrder", saved.workOrderId) : null;
      if (w && saved.paymentDate && !w.paymentDate && ["Paid", "Closed"].includes(w.status))
        Store.update("workOrder", w.id, { paymentDate: saved.paymentDate });
    }
    return fixed;
  }

  /** A paid invoice means the trip to that loss location definitely happened —
      log the home-office round trip if it never got recorded. Runs in the
      background (the distance comes off a routing service) and is a no-op for
      jobs that already have mileage. */
  function autoLogWorkOrderMileage(inv) {
    if (inv && inv.status === "Paid" && inv.workOrderId) WO.autoLogMileageOnPaid(inv.workOrderId);
  }

  /* ---- an invoice changed: its job and its income follow ---- */

  /** Cascade invoice status to the linked work order:
      Sent / Partial / Overdue → WO "Invoiced" · Paid → WO "Closed" (dates stamped).
      before: the invoice as it was · justPaid: this change is what made it Paid ·
      paidStatus: what a paid job becomes ("Paid" when that's what you tapped on the job). */
  function syncWorkOrder(inv, { before = null, justPaid = false, paidStatus = "Closed" } = {}) {
    if (!inv || !inv.workOrderId) return;
    const w = Store.get("workOrder", inv.workOrderId);
    if (!w) return;
    const name = w.woNumber || "Work order";
    // another invoice on the same job (a supplement, a second bill) is still owed: not done yet
    const moreOwed = Store.linkedTo("invoice", "workOrderId", w.id).some(i => i.id !== inv.id && isOutstanding(i));
    let patch = null, note = "";
    if (inv.status === "Paid" && !moreOwed) {
      const paidOn = inv.paymentDate || w.paymentDate || U.todayISO();
      if (["Paid", "Closed"].includes(w.status)) {
        // already settled: its payment date moves only with the invoice's
        if (w.paymentDate !== paidOn && (justPaid || !w.paymentDate || (before && w.paymentDate === before.paymentDate)))
          Store.update("workOrder", w.id, { paymentDate: paidOn });
        return;
      }
      if (w.status === "Loss") {
        if (!justPaid) return;   // an old payment on a job whose rest was lost — still a loss
        const rest = U.round2(U.sum(WO.lostInvoices(w).filter(i => i.id !== inv.id), Store.invoiceBalance));
        if (rest > 0.005) {      // another of its invoices is still written off: that part stays lost
          if (Store.update("workOrder", w.id, { lossAmount: rest })) UI.toast(`${name} is still a loss for ${U.money(rest)}`, "default", 5000);
          return;
        }
        patch = { status: paidStatus, paymentDate: paidOn, ...WO.NO_LOSS };
        note = " — it was marked as a loss, and got paid after all";
      } else if (w.status !== "Cancelled") {
        patch = { status: paidStatus, paymentDate: paidOn };
      }
    } else if (["Sent", "Partial", "Overdue", "Paid"].includes(inv.status) && [...SCHEMA.woOpenStatuses, "Submitted"].includes(w.status)) {
      patch = { status: "Invoiced", invoiceDate: inv.invoiceDate || w.invoiceDate || U.todayISO() };
    } else if (["Sent", "Partial", "Overdue"].includes(inv.status) && w.status === "Loss" && before && before.status === "Written Off") {
      patch = { status: "Invoiced", ...WO.NO_LOSS };   // it is owed again, so the job isn't a loss
    }
    if (patch && Store.update("workOrder", w.id, patch)) UI.toast(`${name} → ${patch.status} (auto)${note}`, "success");
  }

  /** A payment came back off an invoice: a job that was closed because of it is open again —
      unless another invoice, or other income on the job, did pay. */
  function reopenJob(inv) {
    const w = inv.workOrderId ? Store.get("workOrder", inv.workOrderId) : null;
    if (!w || !["Paid", "Closed"].includes(w.status)) return;
    if (Store.linkedTo("invoice", "workOrderId", w.id).some(i => i.id !== inv.id && i.status === "Paid")) return;
    if (Store.linkedTo("income", "workOrderId", w.id).some(i => i.invoiceId !== inv.id && !isBonus(i))) return;
    if (Store.update("workOrder", w.id, { status: "Invoiced", paymentDate: "" }))
      UI.toast(`${w.woNumber || "Work order"} → Invoiced (the payment was taken back)`, "success");
  }

  /** Everything that follows from an invoice being saved, wherever it was saved from.
      fromIncome: its payment date was just taken from its income entry, so that side is right. */
  function follow(before, saved, { jobStatus, fromIncome = false } = {}) {
    const wasPaid = !!before && before.status === "Paid", nowPaid = saved.status === "Paid";
    if (wasPaid && !nowPaid && saved.status !== "Written Off") reopenJob(saved);
    else syncWorkOrder(saved, { before, justPaid: nowPaid && !wasPaid, paidStatus: jobStatus || "Closed" });
    // only when this change moved the payment date: a date you corrected on the income entry
    // itself must not be undone by the next edit to the invoice
    if (!fromIncome && before && saved.paymentDate && saved.paymentDate !== before.paymentDate) {
      const moves = entriesToMove(saved), sameMoney = Math.abs((Number(saved.amountPaid) || 0) - (Number(before.amountPaid) || 0)) < 0.005;
      // no money was added, only its day corrected: that payment moves (a part-payment too), and a bonus that came with it
      if (sameMoney && before.paymentDate) moves.push(...incomeOn(saved).filter(i => i.date === before.paymentDate && !moves.includes(i)));
      moves.forEach(i => Store.update("income", i.id, { date: saved.paymentDate }));
    }
    if (!jobStatus) autoLogWorkOrderMileage(saved);   // (marking the job paid logs the trip itself, once the payment is settled)
  }

  /** The income entries that belong on an invoice's payment date and are dated otherwise. */
  function entriesToMove(inv) {
    if (!inv || !inv.paymentDate) return [];
    // Instalments keep the day each one arrived: more than one payment entry, or a lone entry
    // smaller than the invoice (a part-payment logged before the rest came). Moving them onto
    // the final payment date would shift an earlier payment into another month — or another
    // tax year.
    const pay = paymentsOn(inv);
    if (pay.length !== 1 || (Number(pay[0].amount) || 0) < Store.invoiceTotal(inv) - 0.005) return [];
    // a bonus that came with the payment moves with it; one that came on its own day stays there
    return [pay[0], ...incomeOn(inv).filter(i => isBonus(i) && i.date === pay[0].date)].filter(i => i.date !== inv.paymentDate);
  }
  /** Move them there, so the monthly income / net-profit / P&L views — and the tax year — land
      where the payment did. → how many moved (a locked year refuses). */
  function syncIncomeDates(inv) {
    return entriesToMove(inv).filter(i => Store.update("income", i.id, { date: inv.paymentDate })).length;
  }

  /** The other direction: income was logged or changed against an invoice. The entry is your
      record of the day the money landed, so the invoice takes its amount, status and payment
      date from it, and the job follows.
      entry, was: the entry just saved, and what it was before (null when it's new). */
  function followIncome(invoiceId, { method = "", entry = null, was = null } = {}) {
    const inv = invoiceId ? Store.get("invoice", invoiceId) : null;
    const lost = !!inv && inv.status === "Written Off";
    if (!inv || (lost && !incomeWithoutPayment(inv))) return;
    const pays = paymentsOn(inv), sum = loggedOn(inv);
    if (sum <= 0.005) return;   // nothing but a bonus — it doesn't count toward the invoiced amount
    const total = Store.invoiceTotal(inv), had = Store.invoiceReceived(inv);
    // An earlier payment that was never logged stays on the invoice: this one comes on top of it,
    // unless it is that very payment, logged at last. (The earlier one used to vanish: from the
    // invoice, and from the list of what's missing from your income.)
    const added = entry && !isBonus(entry) ? U.round2((Number(entry.amount) || 0) - (was && was.invoiceId === inv.id && !isBonus(was) ? Number(was.amount) || 0 : 0)) : 0;
    const quiet = U.round2(had - (sum - added)), isRest = Math.abs(added - (total - had)) < 0.01;
    const onTop = added > 0.005 && quiet > 0.005 &&
      (Math.abs(added - quiet) < 0.01 ? isRest && !!inv.paymentDate && entry.date > inv.paymentDate : isRest || added > quiet);
    const patch = {};
    if (inv.status !== "Paid") {
      patch.amountPaid = total > 0 ? Math.min(onTop ? U.round2(had + added) : Math.max(sum, had), total) : sum;
      // (part of a written-off invoice came in after all: the rest stays written off)
      patch.status = patch.amountPaid >= total - 0.005 ? "Paid" : lost ? inv.status : "Partial";
      if (lost && patch.status === "Paid") Object.assign(patch, NOT_WRITTEN_OFF);
      if (!inv.paymentMethod) patch.paymentMethod = method || DEFAULT_PAYMENT_METHOD;
    }
    // (its date stays put while it says when a payment came that isn't logged yet)
    const after = { ...inv, ...patch }, day = lastDay(after);
    if (day && day !== inv.paymentDate && (neverLogged(after) <= 0.005 || (!inv.paymentDate && after.status === "Paid"))) patch.paymentDate = day;
    if (!Object.keys(patch).some(k => patch[k] !== inv[k])) return;
    // the entry's day was corrected: a bonus from the same deposit goes along
    const along = entry && was && was.date && was.date !== entry.date && patch.paymentDate && was.date === inv.paymentDate && !pays.some(i => i.date === was.date)
      ? incomeOn(inv).filter(i => isBonus(i) && i.date === was.date) : [];
    const saved = Store.update("invoice", inv.id, patch);
    if (!saved) {
      UI.toast(`The income is saved, but ${inv.invoiceNumber || "its invoice"} couldn't be updated to match — it is in a locked tax year`, "error", 6500);
      return;
    }
    if (lost && saved.status === "Paid") setBilled(saved, true);   // what it billed was reimbursed after all
    if (lost && saved.status !== "Paid") { WO.lessLost(saved.workOrderId, U.round2(saved.amountPaid - had)); return; }
    along.forEach(i => Store.update("income", i.id, { date: saved.paymentDate }));
    if (saved.status !== inv.status) UI.toast(`Invoice ${inv.invoiceNumber} → ${saved.status}`, "success");
    follow(inv, saved, { fromIncome: true });
  }

  /* ---- recording a payment ---- */

  /** Which tax year a payment date lands in, in words — under every payment-date box.
      ok: false means the date can't be used, and why. */
  function yearNote(iso, billed) {
    const y = U.yearOf(iso);
    if (!y) return { ok: false, text: "Pick the day the money reached you." };
    if (iso > U.todayISO()) return { ok: false, text: "That day hasn't come yet. Income counts in the year the money is received, so record the payment when it arrives." };
    if (Store.isYearLocked(y)) return { ok: false, text: `Tax year ${y} is locked — check the date, or unlock ${y} on the Taxes page.` };
    const by = U.yearOf(billed);
    return { ok: true, text: `Counts as ${y} income` +
      (by && by !== y ? ` — billed in ${by}, but income goes to the year it's received.` : ".") +
      (String(iso).slice(5, 7) === "01" ? ` Reached you by Dec 31? Use that day instead, and it's ${y - 1} income.` : "") };
  }

  /** Add the income entry for money received on an invoice. → the entry, or null (refused). */
  function logIncome(inv, amount, date, { bonus = false, notes } = {}) {
    const w = inv.workOrderId ? Store.get("workOrder", inv.workOrderId) : null;
    return Store.add("income", {
      date, clientId: inv.clientId, amount: U.round2(amount),
      paymentMethod: inv.paymentMethod || "", invoiceId: inv.id, workOrderId: inv.workOrderId || "",
      serviceType: (w && w.serviceType) || "",
      category: bonus ? BONUS_CATEGORY : "Service Income (Invoiced)", is1099: true,
      notes: notes || `${bonus ? "Bonus on" : "Payment of"} ${inv.invoiceNumber}`,
    });
  }

  /** Income already logged on the invoice's job for this same amount, tied to no invoice: the
      payment was entered before the invoice was. It gets tied to the invoice, not added again. */
  function looseIncome(inv, amount) {
    if (!inv.workOrderId || !(amount > 0.005)) return null;
    return Store.linkedTo("income", "workOrderId", inv.workOrderId)
      .find(i => !i.invoiceId && !isBonus(i) && Math.abs((Number(i.amount) || 0) - amount) < 0.01) || null;
  }

  /** Income from this client tied to no job and no invoice, that this payment could be in: the same
      amount, or a bigger deposit that covered several jobs. Only you can tell, so it's shown, not
      tied: two jobs often have the same fee. → "" or what to say, ending in what to do about it. */
  function untiedNote(clientId, amount, since, then) {
    if (!clientId || !(amount > 0.005)) return "";
    const hits = Store.all("income").filter(i => !i.invoiceId && !i.workOrderId && !isBonus(i) && i.clientId === clientId &&
      i.date >= (since || "") && (Number(i.amount) || 0) >= amount - 0.005);
    if (!hits.length) return "";
    const list = U.sortBy(hits, i => i.date).reverse().slice(0, 3).map(i => `${U.money(i.amount)} on ${U.fmtDate(i.date)}`);
    return `Your income already has ${list.join(", ")}${hits.length > 3 ? ` and ${hits.length - 3} more` : ""} from this client, not tied to any job. If this payment is in there, ${then}: logged again, it's taxed twice.`;
  }
  const jobStart = inv => (Store.get("workOrder", inv.workOrderId || "") || {}).dateAssigned || inv.invoiceDate || "";

  /** Money received on an invoice, all in one go: the invoice's payment fields, the income
      entries and the job — each on the day it arrived.
      earlierDate: when an earlier part-payment that was never logged came in ("" = leave it).
      tie: an income entry that already records this payment. log: false — your income already has
      it, in an entry that isn't this invoice's. → the saved invoice, or null. */
  function recordPayment(id, { date, amount, method, bonus = 0, earlierDate = "", tie = null, log = true, jobStatus } = {}) {
    const before = Store.get("invoice", id);
    if (!before) { UI.toast("That invoice no longer exists — it was deleted (possibly on your other device)", "error", 5000); return null; }
    const total = Store.invoiceTotal(before);
    const had = Number(before.amountPaid) || 0;
    const now = U.round2(had + amount);
    if (total > 0 && now > total + 0.005) {   // recorded on the other device while this box was open
      UI.toast(`${before.invoiceNumber} already has ${U.money(had)} of its ${U.money(total)}: a payment was recorded while this was open, so nothing was added. Cancel, and look at the invoice again.`, "error", 8000);
      return null;
    }
    tie = tie && Store.get("income", tie.id);
    if (tie && !Store.canUpdate("income", tie, { invoiceId: id, date })) {
      const y = U.yearOf(tie.date);
      UI.toast(`That ${U.money(tie.amount)} already counts in ${y}, and ${y} is locked. To mark ${before.invoiceNumber} paid with it, unlock ${y} on the Taxes page. Adding it again would count it twice.`, "error", 9000);
      return null;
    }
    const patch = {
      status: now >= total - 0.005 ? "Paid" : "Partial", amountPaid: now,
      paymentDate: had > 0.005 && before.paymentDate > date ? before.paymentDate : date,   // (always its latest payment's)
      paymentMethod: method || DEFAULT_PAYMENT_METHOD,
    };
    if (bonus > 0) patch.bonusAmount = U.round2(bonus);
    if (before.status === "Written Off") Object.assign(patch, NOT_WRITTEN_OFF);
    if (!log && !tie) Object.assign(patch, { incomeElsewhere: U.round2(Store.invoiceElsewhere(before) + amount + bonus), incomeElsewhereDate: date });
    const earlier = neverLogged(before), there = elsewhereOn(before);   // paid before today: not in your income · in it, elsewhere
    // Nothing is logged now, so an earlier part that was never logged stays that way. The invoice's
    // date is the only record of the day it came (the missing part is dated by it), so it keeps
    // that day: December money must not turn up on next year's list. (This payment's own day is
    // kept with "in another entry", above.)
    if (!log && earlier > 0.005 && (earlierDate || before.paymentDate)) patch.paymentDate = earlierDate || before.paymentDate;
    const saved = Store.update("invoice", id, patch);
    if (!saved) return null;
    if (before.status === "Written Off") setBilled(saved, true);   // paid after all: what it billed was reimbursed
    if (tie) Store.update("income", tie.id, { invoiceId: id, date });
    if (log) {
      const due = U.round2(now - loggedOn(saved) - earlier - there);
      if (earlier > 0.005 && earlierDate) logIncome(saved, earlier, earlierDate, { notes: `Part-payment of ${saved.invoiceNumber}` });
      if (due > 0.005) logIncome(saved, due, date, { notes: `${saved.status === "Partial" ? "Part-payment" : had > 0.005 ? "Balance" : "Payment"} of ${saved.invoiceNumber}` });
      if (bonus > 0 && !incomeOn(saved).some(isBonus)) logIncome(saved, bonus, date, { bonus: true });
    }
    follow(before, saved, { jobStatus });
    return saved;
  }

  /** The form every payment goes through.
      o: {title, facts (html), billed, date, amount, owed (null: no invoice), method,
          bonus (undefined: not asked), earlier: {amount, date}, tie: income entry,
          untied: a note on income this could already be in (untiedNote),
          alts: [{label, run}], saveLabel, save(values) → false keeps it open} */
  function paymentForm(o) {
    const esc = U.escapeHtml;
    const askBonus = o.bonus !== undefined;
    const m = UI.modal({
      title: o.title,
      body: `
        <div class="pay-facts">${o.facts}</div>
        <div class="form-grid">
          <div class="field">
            <label for="pay-date">Day the money reached you<span class="req"> *</span></label>
            <input type="date" id="pay-date" value="${esc(o.date || U.todayISO())}">
            <div class="hint" id="pay-year"></div>
          </div>
          <div class="field">
            <label for="pay-amt">Amount received<span class="req"> *</span></label>
            <input type="number" inputmode="decimal" step="0.01" min="0" id="pay-amt" value="${o.amount > 0 ? U.round2(o.amount).toFixed(2) : ""}" placeholder="0.00">
            <div class="hint" id="pay-amt-hint"></div>
          </div>
          <div class="field">
            <label for="pay-method">Payment method</label>
            <select id="pay-method">${[...new Set([o.method || DEFAULT_PAYMENT_METHOD, ...SCHEMA.paymentMethods])].map((x, i) => `<option ${i ? "" : "selected"}>${esc(x)}</option>`).join("")}</select>
          </div>
          ${askBonus ? `<div class="field">
            <label for="pay-bonus">Bonus on top (optional)</label>
            <input type="number" inputmode="decimal" step="0.01" min="0" id="pay-bonus" value="${o.bonus > 0 ? U.round2(o.bonus).toFixed(2) : ""}" placeholder="0.00">
            <div class="hint">Extra the client added. It's income, but never shows on the invoice.</div>
          </div>` : ""}
          ${o.earlier ? `<div class="field span-2">
            <label for="pay-earlier">An earlier ${esc(U.money(o.earlier.amount))} was never logged as income — when did it arrive?</label>
            <input type="date" id="pay-earlier" value="${esc(o.earlier.date || "")}">
            <div class="hint" id="pay-earlier-year"></div>
          </div>` : ""}
          <div class="field span-2"><div class="checkbox-field">
            <input type="checkbox" id="pay-log" checked>
            <label for="pay-log">${o.tie
              ? `Tie it to the ${esc(U.money(o.tie.amount))} already in your income on ${esc(U.fmtDate(o.tie.date))}, instead of adding it again`
              : "Log it as income"}</label></div>
            <div class="hint"${o.untied && !o.tie ? ` style="color:var(--amber);font-weight:600"` : ""}>${o.tie ? "That entry is on this job and matches this amount. Untick if this is a different payment: it's then added as well."
              : o.untied ? esc(o.untied)
              : "Untick only if this money is already in your Income list — one deposit that covered several jobs, say."}</div>
          </div>
        </div>
        ${(o.alts || []).length ? `<div class="pay-alts">${o.alts.map((a, i) => `<button type="button" class="btn btn-sm btn-ghost" data-pay-alt="${i}">${esc(a.label)}</button>`).join("")}</div>` : ""}`,
      footer: `<button class="btn" id="pay-cancel">Cancel</button>
               <button class="btn btn-primary" id="pay-save">${esc(o.saveLabel || "Record payment")}</button>`,
    });
    const q = id => m.body.querySelector("#" + id);
    const num = id => { const x = q(id); return x ? U.round2(x.value) : 0; };
    const day = (id, billed) => { const d = U.readDate(q(id)); return { iso: d.iso, ...(d.problem ? { ok: false, text: d.problem } : yearNote(d.iso, billed)) }; };
    // blank is fine here, half a date isn't
    const early = () => { const d = U.readDate(q("pay-earlier")); return d.iso || d.problem ? day("pay-earlier") : { iso: "", text: "Leave it blank to leave that payment out for now — it stays on your to-do list." }; };
    const paint = (el, note) => { if (el) { el.textContent = note.text; el.style.color = note.ok === false ? "var(--red)" : note.ok ? "var(--green)" : ""; el.style.fontWeight = note.ok === undefined ? "" : "600"; } };

    /** The amount against what's owed: → {ok, text, amount, bonus} */
    function amountNote() {
      const amount = num("pay-amt"), bonus = num("pay-bonus");
      if (!(amount > 0)) return { ok: false, text: "How much came in?" };
      if (o.owed == null) return { text: "", amount, bonus };
      const over = U.round2(amount - o.owed);
      if (over > 0.005) {
        return askBonus && o.owed > 0
          ? { text: `${U.money(over)} more than the ${U.money(o.owed)} owed — that part is logged as a bonus.`, amount: o.owed, bonus: U.round2(bonus + over) }
          : { ok: false, text: `Only ${U.money(o.owed)} is owed on this invoice.` };
      }
      return { text: over < -0.005 ? `A part-payment: ${U.money(-over)} is still owed after it.` : "Paid in full.", amount, bonus };
    }
    function refresh() {
      paint(q("pay-year"), day("pay-date", o.billed));
      paint(q("pay-amt-hint"), amountNote());
      if (o.earlier) paint(q("pay-earlier-year"), early());
    }
    m.body.addEventListener("input", refresh);
    m.body.addEventListener("change", refresh);
    refresh();

    m.body.querySelectorAll("[data-pay-alt]").forEach(b => b.addEventListener("click", () => { m.close(); o.alts[Number(b.getAttribute("data-pay-alt"))].run(); }));
    m.footerEl.querySelector("#pay-cancel").addEventListener("click", () => m.close());
    m.footerEl.querySelector("#pay-save").addEventListener("click", () => {
      const on = day("pay-date", o.billed), amt = amountNote(), before = o.earlier ? early() : { iso: "" };
      const bad = [on, amt, before].find(x => x.ok === false);
      if (bad) { UI.toast(bad.text, "error", 5000); return; }
      const ticked = q("pay-log").checked;
      const done = o.save({
        date: on.iso, amount: amt.amount, bonus: amt.bonus, method: q("pay-method").value,
        earlierDate: before.iso, tie: o.tie && ticked ? o.tie : null, log: ticked || !!o.tie,
      });
      if (done !== false) m.close();
    });
    return m;
  }

  /** Record a payment on an invoice. jobStatus / date / alts / onDone: when it's asked from the job
      being marked Paid (see settleJob). */
  function openPayment(inv, { jobStatus, date, alts, onDone } = {}) {
    inv = Store.get("invoice", inv.id) || inv;
    const esc = U.escapeHtml;
    const total = Store.invoiceTotal(inv), had = Number(inv.amountPaid) || 0, owed = Math.max(U.round2(total - had), 0);
    const logged = loggedOn(inv), earlier = neverLogged(inv);
    // income that's already there — on the invoice, or on its job — says when this money came
    const tie = logged > had + 0.005 ? null : looseIncome(inv, owed);
    const onBooks = logged > had + 0.005 ? latest(paymentsOn(inv)) : tie ? tie.date : "";
    return paymentForm({
      title: `💵 Record payment — ${esc(inv.invoiceNumber || "invoice")}`,
      facts: `<strong>${esc(Store.clientName(inv.clientId) || "No client")}</strong>${inv.workOrderId ? " · " + esc(Store.woLabel(inv.workOrderId)) : ""} · invoice ${esc(U.money(total))}${had > 0.005 ? `, ${esc(U.money(had))} already received` : ""} · <strong>${esc(U.money(owed))} owed</strong>
        <div class="pay-sub">The invoice, the job and your income all take this date.</div>`,
      billed: inv.invoiceDate, date: onBooks || date || "", amount: owed, owed: total > 0 ? owed : null, method: inv.paymentMethod,
      bonus: incomeOn(inv).some(isBonus) ? undefined : Number(inv.bonusAmount) || 0,
      earlier: earlier > 0.005 ? { amount: earlier, date: missingDay(inv) } : null,
      tie, alts, untied: untiedNote(inv.clientId, owed, jobStart(inv), "untick this"),
      save: v => {
        const saved = recordPayment(inv.id, { ...v, jobStatus });
        if (!saved) return false;
        UI.toast(`${saved.invoiceNumber} → ${saved.status} · ${U.money(v.amount + v.bonus)} ${v.log ? `counts in ${U.yearOf(v.date)}` : "— already in your income, not added again"}`, "success", 4500);
        App.rerender();
        if (onDone) setTimeout(() => onDone(saved), 0);   // once this form has closed
      },
    });
  }

  /** A job is being marked Paid or Closed. If its money isn't on the books yet, ask for it now,
      so "paid" always has the income behind it, on the day it arrived.
      setStatus(patch): changes just the job's status · onLoss: it will never be paid ·
      date: the payment date typed on the job · wasLoss: it was marked as a loss until now.
      → true when there was something to ask (setStatus then runs, or not, from the form). */
  function settleJob(w, status, { setStatus, onLoss, date = "", wasLoss = false } = {}) {
    const invoices = Store.linkedTo("invoice", "workOrderId", w.id), live = invoices.filter(i => i.status !== "Written Off");
    // (a written-off invoice is what gets paid when the job was a loss, or when it's the only one there is)
    const payable = i => isOutstanding(i) || ((i.status === "Draft" || (i.status === "Written Off" && (wasLoss || !live.length))) && Store.invoiceBalance(i) > 0.005);
    const owed = U.sortBy(invoices.filter(payable), i => i.invoiceDate || "");
    const alts = [
      { label: w.status === status ? "Leave it out of my income" : `Just mark it ${status}`, run: () => setStatus({}) },
      ...(wasLoss ? [] : [{ label: "📉 It won't be paid — mark as a loss", run: onLoss }]),
    ];
    if (owed.length) {
      openPayment(owed[0], {
        jobStatus: status, alts, date,
        onDone: saved => {
          const now = Store.get("workOrder", w.id);
          if (!now) return;
          // part-paid, or the next invoice on the same job: ask again only for a different one
          if (saved.status === "Paid" && settleJob(now, status, { setStatus, onLoss, date, wasLoss })) return;
          setStatus(saved.status === "Paid" ? { paymentDate: saved.paymentDate } : null);
        },
      });
      return true;
    }
    if (live.length) {
      // Every live invoice is settled, or has nothing to pay. One saved without an amount can't take
      // the payment: say so. (It was passed over without a word, the job went Paid with no income,
      // and "Log its payment" did nothing however often it was tapped.)
      const empty = live.find(i => i.status !== "Paid" && Store.invoiceTotal(i) <= 0.005);
      if (empty && !live.some(i => Store.invoiceReceived(i) > 0.005) && !WO.jobIncome(w).length && !(Number(w.incomeElsewhere) > 0))
        UI.toast(`${empty.invoiceNumber || "This job's invoice"} has no amount yet, so no payment could be recorded and no income is logged for ${w.woNumber || "this job"}. Open the invoice, enter what it billed, then tap “Record payment”.`, "error", 9000);
      return false;
    }
    // no invoice: what has come in so far, against the fee
    const got = WO.jobIncome(w).filter(i => !isBonus(i)), rest = WO.pendingFee(w);
    if ((got.length || Number(w.incomeElsewhere) > 0) && rest <= 0.005) return false;
    const esc = U.escapeHtml;
    paymentForm({
      title: `💵 Payment for ${esc(w.woNumber || "this job")}`,
      facts: `<strong>${esc(Store.clientName(w.clientId) || "No client")}</strong>${w.insuredName ? " · " + esc(U.truncate(w.insuredName, 40)) : ""}
        <div class="pay-sub">${got.length ? `Your income already has ${esc(got.map(i => `${U.money(i.amount)} on ${U.fmtDate(i.date)}`).join(", "))} for this job, which leaves ${esc(U.money(rest))} of its fee. If nothing more is coming, use “${esc(alts[0].label)}”.`
          : "There's no invoice for this job, and no income logged. What came in goes straight to your income, tied to the job."}</div>`,
      billed: w.reportSubmittedDate || w.dateAssigned, date, amount: rest, owed: null, alts,
      untied: untiedNote(w.clientId, rest, w.dateAssigned, "untick this"),
      save: v => {
        const cur = Store.get("workOrder", w.id);
        if (!cur || WO.jobIncome(cur).some(i => !isBonus(i) && !got.some(g => g.id === i.id))) {
          UI.toast(cur ? `Income for ${w.woNumber || "this job"} was logged while this was open, so nothing was added. Cancel, and look at the job again.` : "This job was deleted while this was open, so nothing was added", "error", 8000);
          return false;
        }
        if (v.log && !Store.add("income", {
          date: v.date, clientId: w.clientId || "", amount: v.amount, paymentMethod: v.method, invoiceId: "", workOrderId: w.id,
          serviceType: w.serviceType || "", category: "Service Income (1099)", is1099: true, notes: `Payment for ${w.woNumber || "job"}`,
        })) return false;
        setTimeout(() => setStatus({ paymentDate: v.date, ...(v.log ? {} : { incomeElsewhere: U.round2((Number(w.incomeElsewhere) || 0) + v.amount) }) }), 0);   // once this form has closed
      },
    });
    return true;
  }

  /** Money the invoice says came in that no income entry records: offer to log it, on the day it
      arrived. Says nothing when income covers it.
      earlier: {amount, date} — the part of it that had come in before, and is asked for apart: it
      arrived on another day, perhaps in another year · day: when the money came, if that's known. */
  function offerIncome(inv, { earlier = null, day: known = "" } = {}) {
    inv = Store.get("invoice", inv.id) || inv;
    const missing = Store.invoiceReceipts(inv).filter(r => r.missing);
    if (!missing.length) return null;
    const esc = U.escapeHtml;
    const pay = missing.find(r => !r.bonus), bonus = missing.find(r => r.bonus);
    if (!pay || !(earlier && pay.amount > earlier.amount + 0.005)) earlier = null;
    const main = pay ? U.round2(pay.amount - (earlier ? earlier.amount : 0)) : 0;
    // the same payment, logged on the job before the invoice existed: tie the two together
    const tie = pay && (looseIncome(inv, pay.amount) || (earlier && looseIncome(inv, main)));
    if (tie) {
      const on = U.fmtDate(tie.date), y = U.yearOf(tie.date), whole = Math.abs((Number(tie.amount) || 0) - pay.amount) < 0.01;
      if (Store.isYearLocked(y)) { inIncomeAlready(inv, { day: tie.date, amount: tie.amount }); return null; }   // it counts there, and stays as filed
      if (!Store.update("income", tie.id, { invoiceId: inv.id })) return null;
      // its own date is your record of the day it came. A year apart, the invoice asks which one is right.
      const apart = !!inv.paymentDate && U.yearOf(inv.paymentDate) !== y;
      if (!apart) followIncome(inv.id);
      UI.toast(`${U.money(tie.amount)} already in your income (${on}) is now tied to ${inv.invoiceNumber}, and counts in ${y}${apart && whole ? `. The invoice says ${U.fmtDate(inv.paymentDate)}: open it to pick the right day` : ""}`, "success", apart ? 7000 : 5000);
      App.rerender();
      return bonus || !whole ? offerIncome(inv, { day: whole ? "" : earlier.date }) : null;
    }
    const what = [pay ? U.money(pay.amount) : "", bonus ? `a ${U.money(bonus.amount)} bonus` : ""].filter(Boolean).join(" plus ");
    const start = known || (pay || bonus).date, untied = untiedNote(inv.clientId, main || bonus.amount, jobStart(inv), "tap “Already in my income”");
    const m = UI.modal({
      title: "💵 Log income for this payment?",
      size: "sm",
      body: `<p style="margin:0 0 12px;font-size:14px;line-height:1.55"><strong>${esc(what)}</strong> came in on <strong>${esc(inv.invoiceNumber)}</strong> and isn't in your income yet. Until it is, no tax year counts it.</p>
        ${untied ? `<p style="margin:0 0 12px;font-size:13px;line-height:1.5;color:var(--amber);font-weight:600">${esc(untied)}</p>` : ""}
        ${earlier ? `<div class="field"><label for="oi-earlier">Day the earlier ${esc(U.money(earlier.amount))} reached you</label>
          <input type="date" id="oi-earlier" value="${esc(earlier.date || "")}">
          <div class="hint" id="oi-earlier-year"></div></div>` : ""}
        <div class="field"><label for="oi-date">Day the ${esc(earlier ? `other ${U.money(main)}` : "money")} reached you</label>
          <input type="date" id="oi-date" value="${esc(start)}">
          <div class="hint" id="oi-year"></div></div>`,
      footer: `<button class="btn btn-left" id="oi-have" title="One deposit that covered several jobs, say">Already in my income</button>
               <button class="btn" id="oi-no">Not now</button><button class="btn btn-primary" id="oi-yes">Log income</button>`,
    });
    /** What a box says → {ok, text, iso}, with its tax year written under it. */
    const read = id => {
      const box = m.body.querySelector("#" + id), hint = m.body.querySelector(`#${id === "oi-date" ? "oi" : id}-year`);
      const d = U.readDate(box), n = d.problem ? { ok: false, text: d.problem } : yearNote(d.iso, inv.invoiceDate);
      hint.textContent = n.text; hint.style.color = n.ok ? "var(--green)" : d.iso || d.problem ? "var(--red)" : ""; hint.style.fontWeight = "600";
      return { ...n, iso: d.iso };
    };
    const readAll = () => [...(earlier ? [read("oi-earlier")] : []), read("oi-date")];
    m.body.addEventListener("input", readAll); m.body.addEventListener("change", readAll);
    readAll();
    m.footerEl.querySelector("#oi-no").addEventListener("click", () => m.close());
    m.footerEl.querySelector("#oi-have").addEventListener("click", () => { const n = read("oi-date"); m.close(); inIncomeAlready(inv, { day: n.ok ? n.iso : "" }); });
    m.footerEl.querySelector("#oi-yes").addEventListener("click", () => {
      const days = readAll(), bad = days.find(n => !n.ok);
      if (bad) { UI.toast(bad.text, "error", 5000); return; }
      const day = days[days.length - 1].iso;
      if (earlier && !logIncome(inv, earlier.amount, days[0].iso, { notes: `Part-payment of ${inv.invoiceNumber}` })) return;
      if (main > 0.005 && !logIncome(inv, main, day)) return;
      if (bonus && !logIncome(inv, bonus.amount, day, { bonus: true })) return;
      m.close();
      const last = pay ? lastDay(inv) : "";   // the invoice's date is its latest payment's
      if (last && last !== inv.paymentDate) {
        const saved = Store.update("invoice", inv.id, { paymentDate: last });
        if (saved) syncWorkOrder(saved, { before: inv });
      }
      UI.toast(`${what} logged — ${[...new Set(days.map(n => U.yearOf(n.iso)))].sort().join(" and ")} income`, "success", 4000);
      App.rerender();
    });
    return m;
  }

  /** What no entry records on this invoice is in your income all the same, in an entry of its own
      (one deposit for several jobs): remembered, so it isn't asked for again or logged twice.
      amount: how much of it (all, unless told otherwise) · no: it isn't, after all. */
  function inIncomeAlready(inv, { day = "", amount = null, no = false } = {}) {
    inv = Store.get("invoice", inv.id) || inv;
    const gap = amount ?? U.sum(Store.invoiceReceipts(inv).filter(r => r.missing), r => r.amount);
    const saved = Store.update("invoice", inv.id, no ? { incomeElsewhere: null, incomeElsewhereDate: "" }
      : { incomeElsewhere: U.round2(Store.invoiceElsewhere(inv) + gap), incomeElsewhereDate: day || inv.paymentDate || "" });
    if (!saved) { refused(inv); return; }
    if (!no) UI.toast(`${inv.invoiceNumber}: that money is in another income entry, so it isn't added again`, "success", 5000);
    App.rerender();
    if (no) offerIncome(saved);
  }

  /** The invoice says less came in than its income entries do (the payment was taken back, or
      its amount corrected): the income has to follow, or the year stays overstated. */
  async function offerIncomeRemoval(inv) {
    inv = Store.get("invoice", inv.id) || inv;
    const esc = U.escapeHtml;
    const linked = [...incomeOn(inv)], logged = loggedOn(inv), said = Store.invoiceReceived(inv);
    if (!linked.length || logged <= loggable(inv) + 0.005) return;
    if (said > 0.005) {
      UI.toast(`${inv.invoiceNumber} says ${U.money(said)} came in, but ${U.money(logged)} of income is logged for it — correct its entries on the Income page`, "error", 7000);
      return;
    }
    const one = linked.length === 1;
    const years = [...new Set(linked.map(i => U.yearOf(i.date)).filter(Boolean))].sort().join(" and ");
    const ok = await UI.confirm("Take the income back out?",
      `<strong>${esc(inv.invoiceNumber)}</strong> isn't paid any more, but <strong>${esc(U.money(U.sum(linked, i => i.amount)))}</strong> is still logged as income for it and counts in ${esc(years || "your totals")}. Remove ${one ? "that entry" : `those ${linked.length} entries`}?`,
      { danger: true, confirmLabel: one ? "Remove the entry" : "Remove them" });
    if (!ok) return;
    const n = linked.filter(i => Store.remove("income", i.id)).length;
    if (n) UI.toast(`Removed ${n} income entr${n > 1 ? "ies" : "y"}`, "success");
    App.rerender();
  }

  /** An income entry for an invoice was deleted, and the invoice still says that money came in:
      was it never paid? */
  async function incomeRemoved(invoiceId) {
    const inv = invoiceId ? Store.get("invoice", invoiceId) : null;
    // (a written-off one too: part of it had come in after all, and that entry is gone or smaller)
    const lost = !!inv && inv.status === "Written Off";
    if (!inv || !(lost || ["Paid", "Partial"].includes(inv.status))) return;
    const missing = neverLogged(inv);
    if (missing <= 0.005) return;
    const left = Math.max(U.round2(Store.invoiceReceived(inv) - missing), 0), esc = U.escapeHtml;
    const ok = await UI.confirm(`Is ${inv.invoiceNumber} unpaid, then?`,
      `<strong>${esc(inv.invoiceNumber)}</strong> still says ${esc(U.money(Store.invoiceReceived(inv)))} came in, but ${left ? `only ${esc(U.money(left))} is` : "nothing is"} logged as income for it now. ` +
      `If the money didn't come in, correct the invoice too. If it did, leave it and log the income again.`,
      { confirmLabel: left ? `Lower it to ${U.money(left)}` : lost ? "It didn't come in" : "Mark it unpaid" });
    if (!ok) return;
    const saved = Store.update("invoice", inv.id, left
      ? { status: lost ? inv.status : "Partial", amountPaid: left, paymentDate: latest([...paymentsOn(inv), { date: elsewhereOn(inv) ? inv.incomeElsewhereDate : "" }]) }
      : { status: lost ? inv.status : "Sent", ...NOT_PAID });
    if (!saved) { refused(inv); return; }
    if (lost) WO.moreLost(saved.workOrderId, missing);   // it stays written off, and that much of the job is a loss again
    else { follow(inv, saved); UI.toast(`${inv.invoiceNumber} → ${saved.status}`, "success"); }
    App.rerender();
  }

  /** "Not paid after all": the invoice owes its full amount again, the income logged for it goes,
      and the job reopens. */
  async function undoPayment(inv) {
    inv = Store.get("invoice", inv.id);
    if (!inv) return;
    const esc = U.escapeHtml;
    const linked = [...incomeOn(inv)];
    const years = [...new Set(linked.map(i => U.yearOf(i.date)).filter(Boolean))].sort();
    const locked = years.find(Store.isYearLocked);
    if (locked) { UI.toast(`The income for ${inv.invoiceNumber} is in tax year ${locked}, which is locked — unlock it on the Taxes page first`, "error", 6000); return; }
    const ok = await UI.confirm("Not paid after all?",
      `<strong>${esc(inv.invoiceNumber)}</strong> goes back to <strong>Sent</strong>, with ${esc(U.money(Store.invoiceTotal(inv)))} owed.` +
      (linked.length ? ` The income logged for it — <strong>${esc(U.money(U.sum(linked, i => i.amount)))}</strong>, counted in ${esc(years.join(" and "))} — is removed.` : ""),
      { danger: true, confirmLabel: "Take the payment back" });
    if (!ok) return;
    const saved = takeBack(inv);
    if (!saved) return;
    follow(inv, saved);
    UI.toast(`${inv.invoiceNumber} is unpaid again${linked.length ? " — its income was removed" : ""}`, "success", 4500);
    App.rerender();
  }

  /** A payment taken back, no questions asked: the invoice is owed again (one written off stays
      so) and the income logged for it goes. → the saved invoice, or null when refused. */
  function takeBack(inv) {
    const linked = [...incomeOn(inv)];
    const saved = Store.update("invoice", inv.id, { status: inv.status === "Written Off" ? inv.status : "Sent", ...NOT_PAID });
    if (!saved) { refused(inv); return null; }
    linked.forEach(i => Store.remove("income", i.id));
    return saved;
  }

  /** Say why an invoice change didn't take. */
  function refused(inv) {
    UI.toast(Store.get("invoice", inv.id)
      ? `${inv.invoiceNumber || "This invoice"} wasn't changed — its tax year is locked (unlock it on the Taxes page)`
      : `${inv.invoiceNumber || "This invoice"} no longer exists — it was deleted (possibly on your other device)`, "error", 5500);
    App.rerender();
  }

  /* ---- reimbursables billed on an invoice ---- */

  /** Trips and expenses marked "reimbursed" because this invoice billed them. (billedInvoiceId
      says so; ones billed by an earlier build carry only the note.) */
  function billedOn(inv) {
    const tag = `Billed on ${inv.invoiceNumber}.`;
    const mine = r => r.billedInvoiceId ? r.billedInvoiceId === inv.id
      : !!inv.workOrderId && r.workOrderId === inv.workOrderId && String(r.notes || "").includes(tag);
    return ["expense", "mileage"].flatMap(type => Store.all(type).filter(r => r.reimbursable && mine(r)).map(r => ({ type, r })));
  }
  /** Mark them reimbursed — or, when the invoice is written off or deleted, not: what it billed is
      the business's own cost again (deductible, or billable on another invoice). → how many. */
  function setBilled(inv, on) {
    const patch = { reimbursed: on, billedInvoiceId: inv.id };
    return billedOn(inv).filter(({ type, r }) => !!r.reimbursed !== on &&
      Store.canUpdate(type, r, patch) && Store.update(type, r.id, patch)).length;   // (one in a locked year stays as filed)
  }

  /** Give up on an invoice. With a job behind it, that's the job's loss. */
  async function writeOff(inv) {
    const w = inv.workOrderId ? Store.get("workOrder", inv.workOrderId) : null;
    const others = w ? Store.linkedTo("invoice", "workOrderId", w.id).filter(i => i.id !== inv.id) : [];
    const paidOther = others.find(i => i.status === "Paid");
    // (its only open invoice, on a job that isn't settled: then the job itself is the loss)
    if (w && !["Loss", "Paid", "Closed"].includes(w.status) && !paidOther && !others.some(i => isOutstanding(i) || i.status === "Draft")) { WO.openLoss(w); return; }
    const ok = await UI.confirm("Write this invoice off?",
      `<strong>${U.escapeHtml(inv.invoiceNumber)}</strong> stays on file as <strong>Written Off</strong> and is no longer counted as owed (${U.escapeHtml(U.money(Store.invoiceBalance(inv)))}). It was never income, so no tax year changes.` +
      (paidOther ? ` ${U.escapeHtml(w.woNumber || "The job")} isn't marked as a loss, because ${U.escapeHtml(paidOther.invoiceNumber)} was paid.` : ""),
      { confirmLabel: "Write it off" });
    if (!ok) return;
    if (!writeOffNow(inv)) { refused(inv); return; }
    UI.toast(`${inv.invoiceNumber} written off`, "success");
    if (paidOther) syncWorkOrder(paidOther);   // nothing more is owed on the job: it can close
    App.rerender();
  }
  /** job: written off because this job was marked as a loss — undoing the loss brings back just
      those. → the saved invoice, or null when refused. */
  function writeOffNow(inv, job = "") {
    const saved = Store.update("invoice", inv.id, { status: "Written Off", writtenOffFrom: inv.status, writtenOffWith: job });
    if (saved) setBilled(saved, false);
    return saved;
  }
  /** Back from Written Off: owed again (or a draft again), and so is what it billed. */
  function reopen(inv) {
    const saved = Store.update("invoice", inv.id, { status: (Number(inv.amountPaid) || 0) > 0.005 ? "Partial" : inv.writtenOffFrom === "Draft" ? "Draft" : "Sent", ...NOT_WRITTEN_OFF });
    if (saved) setBilled(saved, true);
    return saved;
  }

  function openEditor(rec, presets, { afterSave } = {}) {
    return UI.openForm("invoice", rec, {
      presets,
      onSave: vals => {
        const before = rec ? (Store.get("invoice", rec.id) || rec) : null;
        const say = text => { UI.toast(text, "error", 6000); return false; };   // the form stays open
        // auto-derive Partial/Paid status from amounts if user left status stale
        const tot = Store.invoiceTotal(vals);
        let paid = Number(vals.amountPaid) || 0;
        const had = before ? Store.invoiceReceived(before) : 0;
        const wasPaid = !!before && before.status === "Paid";
        // "Written Off" picked here does what the Write off button does. The rest of the form is
        // saved first; then it asks about the loss. (It used to leave the job on Invoiced and out
        // of the losses, and a bounced payment in the year's income.)
        const dropped = vals.status === "Written Off" && !(before && before.status === "Written Off");
        if (dropped) vals.status = before && !wasPaid ? before.status : "Sent";
        // "Paid" taken off again — recorded by mistake, a check that bounced. Amount Paid still
        // holds the full amount from when it was marked paid, and used to snap it right back.
        if (wasPaid && ["Draft", "Sent", "Overdue"].includes(vals.status) && (paid <= 0.005 || paid >= tot - 0.005)) {
          Object.assign(vals, NOT_PAID);
          paid = 0;
        }
        if (wasPaid && vals.status === "Partial" && tot > 0 && paid >= tot - 0.005)
          return say("For a part-payment, put what has actually come in under Amount Paid");
        // "Paid" picked in the Status box with Amount Paid left blank means paid in full — what
        // Record payment enters. (It used to save a Paid invoice showing its whole balance still
        // due, and never offered to log the income.)
        if (vals.status === "Paid" && paid <= 0.005 && tot > 0) { vals.amountPaid = tot; paid = tot; }
        // …and so does "Paid" picked on one that was part-paid: the rest is in as well
        if (vals.status === "Paid" && !wasPaid && paid < tot - 0.005) {
          if (Math.abs(paid - (Number(before && before.amountPaid) || 0)) > 0.005)
            return say(`Amount Paid is ${U.money(paid)} of ${U.money(tot)}. If the rest is in too, put ${U.money(tot)} there. If not, set the status to Partial.`);
          vals.amountPaid = tot; paid = tot;
        }
        if (paid > 0.005 && paid < tot - 0.005 && ["Draft", "Sent", "Paid"].includes(vals.status)) vals.status = "Partial";
        // (a written-off one too, when this edit is what brings the money in: it was paid after all)
        if (tot > 0 && paid >= tot - 0.005 && (vals.status !== "Written Off" || paid > had + 0.005)) vals.status = "Paid";
        if (paid <= 0.005 && vals.status === "Partial") vals.status = "Sent";

        // more than it billed: the extra is a bonus, which has its own box (as in Record payment)
        const over = tot > 0 && vals.status !== "Written Off" ? U.round2(paid - tot) : 0;
        let moved = "";
        if (over > 0.005) {
          const bonus = Number(vals.bonusAmount) || 0;
          if (bonus > 0 && over > bonus + 0.005 && !(before && Number(before.amountPaid) === paid && Number(before.bonusAmount) === bonus))
            return say(`Amount Paid is ${U.money(over)} more than the invoice, but Bonus says ${U.money(bonus)}. Put the ${U.money(tot)} it billed in Amount Paid, and everything on top in Bonus.`);
          if (!(bonus > 0)) { vals.bonusAmount = over; moved = ` — the ${U.money(over)} above what it billed is in Bonus`; }
          if (over <= (Number(vals.bonusAmount) || 0) + 0.005) { vals.amountPaid = tot; paid = tot; }
        }
        const came = paid > had + 0.005;   // money this edit adds
        const dateTyped = (vals.paymentDate || "") !== ((before && before.paymentDate) || "");
        if (paid > 0.005 || vals.status === "Paid") {
          // No date, or only the date of an earlier part-payment: the day this money came — from
          // the income entry that already records it, else today. (A Paid invoice being edited
          // for something else is only given a date there is real evidence for.)
          if (!vals.paymentDate || (came && had > 0.005 && !dateTyped)) {
            const now = { ...(before || {}), ...vals };
            const tie = came && looseIncome(now, U.round2(paid - had));
            const guess = before ? paymentDateGuess(now) : { date: "", sure: false };
            const day = came ? (before && loggedOn(before) > had + 0.005 && latest(paymentsOn(before))) || (tie && tie.date) || U.todayISO()
              : guess.sure ? guess.date : "";
            vals.paymentDate = came && had > 0.005 && before.paymentDate > day ? before.paymentDate : day;
          }
          if (!vals.paymentMethod) vals.paymentMethod = DEFAULT_PAYMENT_METHOD;
          if (came || dateTyped) {
            const n = yearNote(vals.paymentDate, vals.invoiceDate);
            if (vals.paymentDate && !n.ok) return say(n.text);
            const filed = !came && before && before.paymentDate && incomeOn(before).find(i => i.date === before.paymentDate && Store.isYearLocked(U.yearOf(i.date)));
            if (filed) return say(`The ${U.money(filed.amount)} received on ${U.fmtDate(filed.date)} counts in ${U.yearOf(filed.date)}, which is locked. To correct its date, unlock ${U.yearOf(filed.date)} on the Taxes page first.`);
          }
        } else if (vals.status !== "Written Off") {
          if (dateTyped && vals.paymentDate) return say("There's a payment date but no amount. Set the status to Paid (or enter what came in under Amount Paid) — or clear the date.");
          vals.paymentDate = "";   // nothing has come in: a leftover date would only mislead the next payment
          if (before && before.incomeElsewhere) Object.assign(vals, { incomeElsewhere: null, incomeElsewhereDate: "" });
        }
        const off = vals.status === "Written Off";
        if (before && off !== (before.status === "Written Off")) Object.assign(vals, NOT_WRITTEN_OFF, off ? { writtenOffFrom: before.status } : {});

        const quiet = before && came ? neverLogged(before) : 0, earlier = quiet > 0.005 ? { amount: quiet, date: missingDay(before) } : null;
        const saved = rec ? Store.update("invoice", rec.id, vals) : Store.add("invoice", vals);
        if (!saved) return false;   // refused (a locked tax year — the notice says so): the form stays open with what was typed
        if (before && before.status !== saved.status && [before.status, saved.status].includes("Written Off")) setBilled(saved, saved.status !== "Written Off");
        follow(before, saved);
        // part of a written-off invoice came in after all: its job lost that much less (as when the
        // same money is logged on the Income page)
        if (before && before.status === "Written Off" && saved.status === "Written Off" && came) WO.lessLost(saved.workOrderId, U.round2(paid - had));
        // Its job or client was corrected: the income logged for it carries the old one (logIncome
        // stamps both on each entry), and goes along. (It stayed on the old job: the right one looked
        // paid with nothing received.) An entry in a locked year stays as filed.
        for (const k of ["workOrderId", "clientId"]) {
          if (!before || !before[k] || before[k] === saved[k]) continue;
          incomeOn(saved).filter(i => i[k] === before[k]).forEach(i => {
            const to = { [k]: saved[k] || "" };
            if (Store.canUpdate("income", i, to)) Store.update("income", i.id, to);
          });
        }
        UI.toast((rec ? "Invoice updated" : `Invoice ${saved.invoiceNumber} added`) + moved, "success", moved ? 6000 : undefined);
        if (afterSave) afterSave(saved); else App.rerender();
        // the income side: log what came in (with any bonus), or take back what didn't
        let asked = null;
        if (loggedOn(saved) > loggable(saved) + 0.005) { if (had > Store.invoiceReceived(saved) + 0.005) asked = offerIncomeRemoval(saved); }
        else offerIncome(saved, { earlier, day: came ? saved.paymentDate : "" });
        if (dropped) Promise.resolve(asked).then(() => {
          const now = Store.get("invoice", saved.id);
          if (now && !["Paid", "Written Off"].includes(now.status)) writeOff(now);
        });
      },
      deleteFn: r => deleteInvoice(r),
    });
  }

  /** Delete an invoice, and don't leave the rest of the books pointing at it. */
  async function deleteInvoice(r) {
    const inv = Store.get("invoice", r.id) || r;
    const linked = [...incomeOn(inv)], billed = billedOn(inv);
    if (!Store.remove("invoice", inv.id)) { App.rerender(); return; }
    const free = { reimbursed: false, billedInvoiceId: "" };
    billed.forEach(({ type, r: x }) => { if (Store.canUpdate(type, x, free)) Store.update(type, x.id, free); });
    const w = inv.workOrderId ? Store.get("workOrder", inv.workOrderId) : null;
    // the job was only "Invoiced" because of this one: it is waiting to be billed again
    const back = w && w.status === "Invoiced" && !Store.linkedTo("invoice", "workOrderId", w.id).length &&
      Store.update("workOrder", w.id, { status: w.reportSubmittedDate ? "Submitted" : "Report Drafting" });
    UI.toast(`Invoice deleted${back ? ` · ${w.woNumber || "its job"} is ${back.status} again` : ""}`);
    // …or it was the one thing still owed on a job whose other invoice is paid: that job is done
    const settled = w && Store.linkedTo("invoice", "workOrderId", w.id).find(i => i.status === "Paid");
    if (settled) syncWorkOrder(settled);
    App.rerender();
    if (!linked.length) return;
    const one = linked.length === 1, esc = U.escapeHtml;
    const gone = await UI.confirm("Delete its income too?",
      `${one ? "An income entry was" : `${linked.length} income entries were`} logged for <strong>${esc(inv.invoiceNumber)}</strong> (${esc(U.money(U.sum(linked, i => i.amount)))}, ${esc(linked.map(i => U.fmtDate(i.date)).join(", "))}). ` +
      `Delete ${one ? "it" : "them"} as well? If the money really came in, cancel: the income stays, tied to ${w ? "the job" : "the client"} instead.`,
      { danger: true, confirmLabel: one ? "Delete the entry" : "Delete them" });
    linked.forEach(i => (gone ? Store.remove("income", i.id) : Store.update("income", i.id, { invoiceId: "", workOrderId: i.workOrderId || inv.workOrderId || "" })));
    App.rerender();
  }

  /** Derived, no-manual-work verification of an invoice against logged income. */
  function verifiedBadge(inv) {
    const missing = Store.invoiceReceipts(inv).filter(r => r.missing);
    if (Store.invoiceOverLogged(inv)) return UI.badge("⚠ More income logged than billed", "amber");
    if (inv.status === "Paid") {
      if (!missing.length) return UI.badge(Store.invoiceElsewhere(inv) ? "✓ Paid · in another income entry" : "✓ Paid · income logged", "green");
      return missing.every(r => r.bonus) ? UI.badge("⚠ Bonus not in income", "amber") : UI.badge("⚠ Paid — income missing", "amber");
    }
    if (missing.length) return UI.badge("⚠ Payment not in income", "amber");
    if (incomeWithoutPayment(inv)) return UI.badge("⚠ Income logged — not marked paid", "amber");
    if (Store.invoiceIsOverdue(inv)) return UI.badge("Overdue", "red");
    if (["Sent", "Partial"].includes(inv.status)) return UI.badge("Awaiting payment", "blue");
    if (inv.status === "Written Off") return UI.badge("Written off", "slate");
    return UI.badge("Draft", "slate");
  }
  /** Income is logged for an invoice that says nothing was received — one of the two is wrong. */
  const incomeWithoutPayment = inv => inv.status !== "Paid" && loggedOn(inv) > loggable(inv) + 0.005;
  /** The same, asked of an income entry: it counts in a year, but its invoice says it wasn't paid. */
  function notMarkedPaid(i) {
    const inv = i.invoiceId && !isBonus(i) ? Store.get("invoice", i.invoiceId) : null;
    return !!inv && incomeWithoutPayment(inv);
  }
  /** Money came in on this invoice that no income entry records — in a given year, or ever. A
      payment with no date yet can belong to any year since it was billed, so it counts in those. */
  const notInIncome = (inv, year) => Store.invoiceReceipts(inv).some(r => r.missing &&
    (!year || (r.date ? U.yearOf(r.date) === Number(year) : !(U.yearOf(inv.invoiceDate) > Number(year)))));
  /** The payment date on the invoice falls in a year none of its income entries do. The money
      counts in the entry's year, and the invoice says that's the wrong one. (Paid in parts across
      New Year, it has a right date in each year. And with a payment not logged here at all, the
      date may be that one's.) */
  function yearMismatch(inv) {
    const y = inv.status === "Paid" ? U.yearOf(inv.paymentDate) : null, pays = y ? paymentsOn(inv) : [];
    return pays.length > 0 && !pays.some(i => U.yearOf(i.date) === y) && !Store.invoiceReceipts(inv).some(r => !r.entry && !r.bonus);
  }
  /** …settled: one of the two dates is the right one, and both sides take it. */
  function alignDates(inv, day) {
    const last = U.sortBy(paymentsOn(inv), i => i.date || "").pop();
    const moves = last && last.date !== day ? [last, ...incomeOn(inv).filter(i => isBonus(i) && i.date === last.date)] : [];
    if (moves.some(i => !Store.update("income", i.id, { date: day }))) return;   // refused: a locked tax year (it says so)
    if (inv.paymentDate !== day) {
      const saved = Store.update("invoice", inv.id, { paymentDate: day });
      if (!saved) { refused(inv); return; }
      syncWorkOrder(saved, { before: inv });
    }
    UI.toast(`${inv.invoiceNumber} counts as ${U.yearOf(day)} income`, "success");
    App.rerender();
  }

  /** Mark an invoice sent, overdue… — "Paid" goes through the payment form. */
  function markStatus(inv, status) {
    if (status === "Paid") { openPayment(inv); return; }
    const before = Store.get("invoice", inv.id) || inv;
    const saved = Store.update("invoice", inv.id, { status });
    if (!saved) { refused(inv); return; }   // (this used to announce "Marked …" over an invoice that hadn't changed)
    follow(before, saved);
    UI.toast(`Marked ${status.toLowerCase()}`, "success");
    App.rerender();
  }

  /** Next free INV-<year>-NNN for this calendar year: one past the highest already used in it
      (each year starts again at 001). */
  function nextNumber(yr = new Date().getFullYear()) {
    // (four digits at most: "INV-2026-21688" is a P number, not a place in the sequence)
    const used = Store.state.invoices.map(i => new RegExp(`^INV-${yr}-(\\d{1,4})$`, "i").exec(String(i.invoiceNumber || "").trim())).filter(Boolean);
    return `INV-${yr}-${String(Math.max(0, ...used.map(x => Number(x[1]))) + 1).padStart(3, "0")}`;
  }

  /** Sent (or part-paid, or overdue) with money still owed — what "outstanding" counts everywhere. */
  const isOutstanding = inv => ["Sent", "Partial", "Overdue"].includes(inv.status) && Store.invoiceBalance(inv) > 0.005;
  /** What the client owes on it now: nothing on a draft that hasn't gone out, or on one written off. */
  const owed = inv => (isOutstanding(inv) ? Store.invoiceBalance(inv) : 0);

  function agingBucket(inv) {
    if (!isOutstanding(inv)) return null;
    const late = inv.dueDate ? -U.daysFromToday(inv.dueDate) : 0;
    return late <= 0 ? "Current" : late <= 30 ? "1–30" : late <= 60 ? "31–60" : late <= 90 ? "61–90" : "90+";
  }

  /* ---- printable preview ---- */
  function preview(inv) {
    const s = Store.state.settings;
    const c = Store.get("client", inv.clientId) || {};
    const w = inv.workOrderId ? Store.get("workOrder", inv.workOrderId) : null;
    const svc = inv.feeType === "Hourly" ? (Number(inv.hours) || 0) * (Number(inv.rate) || 0) : Number(inv.flatFee) || 0;
    const rows = [
      [inv.serviceDescription || "Professional engineering services",
        inv.feeType === "Hourly" ? `${U.num(inv.hours, 2)} hrs × ${U.money(inv.rate)}` : "Flat fee", svc],
      Number(inv.mileageReimb) ? ["Mileage reimbursement", "", Number(inv.mileageReimb)] : null,
      Number(inv.expenseReimb) ? ["Expense reimbursement", "", Number(inv.expenseReimb)] : null,
      Number(inv.otherCharges) ? ["Other charges", "", Number(inv.otherCharges)] : null,
    ].filter(Boolean);
    const total = Store.invoiceTotal(inv);
    const bal = Store.invoiceBalance(inv);

    const m = UI.modal({
      title: `🧾 Invoice ${U.escapeHtml(inv.invoiceNumber)}`,
      size: "lg",
      body: `
        <div class="invoice-doc" id="invoice-print">
          <div style="display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap">
            <div>
              <div style="display:flex;align-items:center;gap:14px;margin-bottom:10px">
                <svg viewBox="0 0 100 90" width="48" height="43" aria-hidden="true"><path d="M30 0 L64 0 L98 90 L4 90 Z" fill="#1e3350"/><path d="M44 16 L51 16 L60 57 L33 57 Z" fill="#fff"/><path d="M5 73 L29 58 L35 67 L11 82 Z" fill="#fff"/></svg>
                <div style="border-left:1.5px solid #1e3350;padding-left:14px">
                  <div style="font-weight:800;font-size:18px;letter-spacing:.22em;color:#1e3350">ANSTETT</div>
                  <div style="font-size:9px;letter-spacing:.18em;color:#94a3b8">— CONSULTING, LLC —</div>
                </div>
              </div>
              <h1>INVOICE</h1>
              <div style="font-size:13px;margin-top:6px;color:#475569">
                <strong style="color:#0f172a">${U.escapeHtml(s.businessName)}</strong><br>
                ${U.escapeHtml(s.businessAddress || "").replace(/\n/g, "<br>")}${s.businessAddress ? "<br>" : ""}
                ${U.escapeHtml(s.businessEmail || "")}${s.businessEmail ? "<br>" : ""}${U.escapeHtml(s.businessPhone || "")}
              </div>
            </div>
            <div style="text-align:right;font-size:13px">
              <div><strong>Invoice #:</strong> ${U.escapeHtml(inv.invoiceNumber)}</div>
              <div><strong>Date:</strong> ${U.fmtDate(inv.invoiceDate)}</div>
              ${inv.dueDate ? `<div><strong>Due:</strong> ${U.fmtDate(inv.dueDate)}</div>` : ""}
              ${w ? `<div><strong>Ref:</strong> ${U.escapeHtml(w.woNumber || "")}${w.claimNumber ? " / Claim " + U.escapeHtml(w.claimNumber) : ""}</div>` : ""}
            </div>
          </div>
          <div style="margin-top:18px;font-size:13px">
            <strong>Bill to:</strong><br>
            ${U.escapeHtml(c.name || "")}<br>
            ${c.contactName ? U.escapeHtml(c.contactName) + "<br>" : ""}
            ${U.escapeHtml(c.billingAddress || "").replace(/\n/g, "<br>")}
          </div>
          <table>
            <thead><tr><th>Description</th><th>Detail</th><th style="text-align:right">Amount</th></tr></thead>
            <tbody>
              ${rows.map(r => `<tr><td>${U.escapeHtml(r[0])}</td><td>${U.escapeHtml(r[1])}</td><td style="text-align:right">${U.money(r[2])}</td></tr>`).join("")}
              <tr class="inv-total-row"><td colspan="2">Total</td><td style="text-align:right">${U.money(total)}</td></tr>
              ${Number(inv.amountPaid) ? `<tr><td colspan="2">Paid${inv.paymentDate ? " " + U.fmtDate(inv.paymentDate) : ""}${inv.paymentMethod ? " · " + U.escapeHtml(inv.paymentMethod) : ""}</td><td style="text-align:right">−${U.money(inv.amountPaid)}</td></tr>
              <tr class="inv-total-row"><td colspan="2">Balance due</td><td style="text-align:right">${U.money(bal)}</td></tr>` : ""}
            </tbody>
          </table>
          ${inv.notes ? `<div style="margin-top:16px;font-size:12.5px;color:#475569"><strong>Notes / remittance:</strong><br>${U.escapeHtml(inv.notes).replace(/\n/g, "<br>")}</div>` : ""}
          <div style="margin-top:22px;font-size:11px;color:#94a3b8">Thank you for your business.</div>
        </div>`,
      footer: `<button class="btn" id="inv-pv-close">Close</button>
               <button class="btn btn-primary" id="inv-pv-print">🖨️ Print / Save PDF</button>`,
    });
    m.footerEl.querySelector("#inv-pv-close").addEventListener("click", () => m.close());
    m.footerEl.querySelector("#inv-pv-print").addEventListener("click", () => UI.printDoc(m.body.querySelector("#invoice-print")));
  }

  function openDetail(inv) {
    inv = Store.get("invoice", inv.id) || inv;
    const total = Store.invoiceTotal(inv);
    const bal = Store.invoiceBalance(inv);
    const got = U.sortBy(Store.invoiceReceipts(inv), r => r.date || "9999");
    const owed = ["Draft", "Sent", "Partial", "Overdue"].includes(inv.status);
    // each payment, and the tax year it counts in — by the day it arrived, never the invoice's own date
    const counts = got.length
      ? got.map(r => `${U.money(r.amount)}${r.bonus ? " bonus" : ""} · ${r.date ? U.fmtDate(r.date) : "no date yet"} ${r.date && !Store.received(r) ? UI.badge("that day hasn't come yet", "amber") : r.entry ? UI.badge(`${U.yearOf(r.date) || "?"} income`, "green") : r.elsewhere ? UI.badge("in another income entry", "green") : UI.badge("not in income yet", "amber")}`).join("<br>")
      : inv.status === "Written Off" ? "Never received, so no year counts it" : `Nothing received yet — it counts in the year it's paid`;
    const m = UI.modal({
      title: `🧾 ${U.escapeHtml(inv.invoiceNumber)} ${UI.statusBadge(SCHEMA.invoiceStatuses, Store.invoiceIsOverdue(inv) ? "Overdue" : inv.status)}`,
      body: `
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px">
          <button class="btn btn-sm btn-primary" data-act="edit">✏️ Edit</button>
          <button class="btn btn-sm" data-act="preview">🖨️ Preview / Print</button>
          ${inv.status === "Draft" ? `<button class="btn btn-sm" data-act="sent">📤 Mark sent</button>` : ""}
          ${owed ? `<button class="btn btn-sm" data-act="paid">💵 Record payment</button>` : ""}
          ${got.some(r => r.missing) ? `<button class="btn btn-sm" data-act="log">💵 Log it as income</button>
          <button class="btn btn-sm" data-act="have" title="One deposit that covered several jobs, say">✓ Already in my income</button>` : ""}
          ${got.some(r => r.elsewhere) ? `<button class="btn btn-sm" data-act="havenot">↩︎ Not in my income after all</button>` : ""}
          ${incomeWithoutPayment(inv) ? `<button class="btn btn-sm" data-act="match">✅ Match it to the income logged</button>` : ""}
          ${["Sent", "Partial"].includes(inv.status) && Store.invoiceIsOverdue(inv) ? `<button class="btn btn-sm" data-act="overdue">🔴 Mark overdue</button>` : ""}
          ${["Paid", "Partial"].includes(inv.status) ? `<button class="btn btn-sm" data-act="unpay">↩︎ Not paid after all</button>` : ""}
          ${owed && inv.status !== "Draft" ? `<button class="btn btn-sm" data-act="writeoff">📉 Write off</button>` : ""}
          ${inv.status === "Written Off" ? `<button class="btn btn-sm" data-act="reopen">↩︎ Still owed after all</button>` : ""}
        </div>
        ${UI.detailGrid([
          ["Client", U.escapeHtml(Store.clientName(inv.clientId))],
          ["Work order", inv.workOrderId ? U.escapeHtml(Store.woLabel(inv.workOrderId)) : "—"],
          ["Invoice date", U.fmtDate(inv.invoiceDate)],
          ["Due date", U.fmtDate(inv.dueDate)],
          ["Billing", inv.feeType === "Hourly" ? `${U.num(inv.hours, 2)} hrs × ${U.money(inv.rate)}` : U.money(inv.flatFee)],
          ["Mileage reimb.", inv.mileageReimb ? U.money(inv.mileageReimb) : "—"],
          ["Expense reimb.", inv.expenseReimb ? U.money(inv.expenseReimb) : "—"],
          ["Total", `<strong>${U.money(total)}</strong>`],
          ["Paid", U.money(Store.invoiceReceived(inv)) + (inv.paymentDate ? ` on ${U.fmtDate(inv.paymentDate)}` : "")],
          ["Counts as income", counts],
          inv.bonusAmount ? ["Bonus (not billed)", `<strong style="color:var(--green)">${U.money(inv.bonusAmount)}</strong>`] : null,
          ["Verified", verifiedBadge(inv)],
          ["Balance", inv.status === "Written Off" ? `Written off — ${U.money(bal)} not received` : `<strong style="color:${bal > 0.005 ? "var(--amber)" : "var(--green)"}">${U.money(bal)}</strong>`],
          ["Payment method", U.escapeHtml(inv.paymentMethod || "")],
          inv.serviceDescription ? ["Description", U.escapeHtml(inv.serviceDescription).replace(/\n/g, "<br>")] : null,
          inv.notes ? ["Notes", U.escapeHtml(inv.notes).replace(/\n/g, "<br>")] : null,
          inv.auditNotes ? ["Audit notes", U.escapeHtml(inv.auditNotes).replace(/\n/g, "<br>")] : null,
        ])}
        <div style="font-size:11.5px;color:var(--text-3);margin-top:12px">Created ${U.fmtDateTime(inv.createdAt)} · Modified ${U.fmtDateTime(inv.updatedAt)}</div>`,
      footer: `<button class="btn" id="inv-close">Close</button>`,
    });
    if (yearMismatch(inv)) {   // two dates for one payment, a year apart: which is right?
      const days = [inv.paymentDate, latest(paymentsOn(inv))];
      m.body.insertAdjacentHTML("afterbegin", `<div class="travel-ask">
        <div class="travel-ask-text"><strong>📅 Which day did this money reach you?</strong> The invoice says ${U.fmtDate(days[0])}, but its income entry says ${U.fmtDate(days[1])}, and that is the year it counts in now.</div>
        <div class="travel-choices">${days.map(d => `<button class="btn btn-sm" data-align="${U.escapeHtml(d)}">${U.fmtDate(d)} (${U.yearOf(d)})</button>`).join("")}</div></div>`);
      m.body.querySelectorAll("[data-align]").forEach(b => b.addEventListener("click", () => { m.close(); alignDates(inv, b.getAttribute("data-align")); }));
    }
    const extra = Store.invoiceOverLogged(inv);
    if (extra) {   // one payment entered twice, or a bonus nobody noted
      m.body.insertAdjacentHTML("afterbegin", `<div class="travel-ask">
        <div class="travel-ask-text"><strong>⚠ ${U.money(extra)} more income is logged for this invoice than it billed.</strong> If one payment was logged twice, open the extra entry and delete it. If the client added a bonus, put it in the invoice's Bonus box.</div>
        <div class="travel-choices">${U.sortBy(incomeOn(inv), i => i.date || "").map(i => `<button class="btn btn-sm" data-inc="${i.id}">${U.fmtDate(i.date)} · ${U.money(i.amount)}</button>`).join("")}</div></div>`);
      m.body.querySelectorAll("[data-inc]").forEach(b => b.addEventListener("click", () => {
        const i = Store.get("income", b.getAttribute("data-inc"));
        m.close();
        if (i) Income.openEditor(i);
      }));
    }
    m.footerEl.querySelector("#inv-close").addEventListener("click", () => m.close());
    m.body.addEventListener("click", e => {
      const act = e.target.closest("[data-act]")?.getAttribute("data-act");
      if (!act) return;
      m.close();
      if (act === "edit") openEditor(inv);
      else if (act === "preview") preview(inv);
      else if (act === "sent") markStatus(inv, "Sent");
      else if (act === "paid") openPayment(inv);
      else if (act === "overdue") markStatus(inv, "Overdue");
      else if (act === "log") offerIncome(inv);
      else if (act === "have") inIncomeAlready(inv);
      else if (act === "havenot") inIncomeAlready(inv, { no: true });
      else if (act === "match") { followIncome(inv.id); App.rerender(); }
      else if (act === "unpay") undoPayment(inv);
      else if (act === "writeoff") writeOff(inv);
      else if (act === "reopen") {
        const w = inv.workOrderId ? Store.get("workOrder", inv.workOrderId) : null;
        if (w && w.status === "Loss") { WO.undoLoss(w); return; }   // the job was the loss: both come back
        const saved = reopen(inv);
        if (!saved) { refused(inv); return; }
        follow(inv, saved);
        UI.toast(`${inv.invoiceNumber} is owed again`, "success");
        App.rerender();
      }
    });
  }

  return { openEditor, openDetail, preview, markStatus, openPayment, settleJob, undoPayment, takeBack, alignDates, writeOff, writeOffNow, reopen,
    offerIncome, followIncome, incomeRemoved, alreadyLogged, incomeWithoutPayment, notMarkedPaid, notInIncome, yearMismatch, yearNote,
    agingBucket, isOutstanding, owed, nextNumber, syncWorkOrder, verifiedBadge, entriesToMove, syncIncomeDates, autoLogWorkOrderMileage,
    paymentDateGuess, paymentDefaults, applyPaymentDefaults, needingPaymentInfo, backfillPaymentInfo, DEFAULT_PAYMENT_METHOD };
})();

Views.invoices = {
  title: "Invoices",
  render(el) {
    const S = Store.state;
    const open = S.invoices.filter(Invoices.isOutstanding);
    const overdue = open.filter(Store.invoiceIsOverdue);
    const buckets = { "Current": 0, "1–30": 0, "31–60": 0, "61–90": 0, "90+": 0 };
    open.forEach(i => { const b = Invoices.agingBucket(i); if (b) buckets[b] += Store.invoiceBalance(i); });
    const yr = App.viewYear();
    const got = Store.invoiceMoneyIn(yr);   // by the day each payment arrived, whenever it was billed
    const notInIncome = S.invoices.filter(i => Invoices.notInIncome(i));

    el.innerHTML = UI.pageHeader("Invoices & Payments", "Billing, aging, and payment reconciliation.",
      `${App.yearPickerHtml()}<button class="btn btn-primary" id="inv-add">＋ New Invoice</button>`) + `
      <div class="stat-grid" style="grid-template-columns:repeat(auto-fill,minmax(170px,1fr))">
        ${UI.statCard({ label: "Outstanding", value: U.money(U.sum(open, Store.invoiceBalance)), sub: `${open.length} invoice(s)`, color: "blue" })}
        ${UI.statCard({ label: "Overdue", value: U.money(U.sum(overdue, Store.invoiceBalance)), sub: `${overdue.length} invoice(s)`, color: overdue.length ? "red" : "green" })}
        ${UI.statCard({ label: `Collected in ${yr}`, value: U.money(got.total), sub: got.bonus ? `incl. ${U.money(got.bonus)} bonuses` : "by the date each was paid", color: "green", onClickRoute: "invoices", link: "collected" })}
        ${UI.statCard({ label: "Payments not in income", value: String(notInIncome.length), sub: notInIncome.length ? "no tax year counts these yet — tap to see them" : "all reconciled", color: notInIncome.length ? "amber" : "green",
          ...(notInIncome.length ? { onClickRoute: "invoices", link: "unlogged" } : {}) })}
      </div>
      <div class="card">
        <div class="card-title">⏳ Aging (open balances)</div>
        ${Charts.hbar({ items: Object.entries(buckets).map(([name, value], i) => ({ name: name === "Current" ? "Current (not yet due)" : name + " days late", value, color: ["#16a34a", "#f59e0b", "#f97316", "#ef4444", "#991b1b"][i] })), maxItems: 5 })}
      </div>
      <div id="inv-list"></div>`;

    const newInvoice = () => Invoices.openEditor(null, { invoiceNumber: Invoices.nextNumber() });
    el.querySelector("#inv-add").addEventListener("click", newInvoice);
    const LINKS = { collected: { paidyr: String(yr) }, unlogged: { status: "unlogged" } };
    el.querySelectorAll(".stat-card[data-route]").forEach(x => {
      const open = () => App.go("invoices", { freshLists: true, lists: { "inv-list": { filters: LINKS[x.getAttribute("data-link")] } } });
      x.addEventListener("click", open);
      x.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
    });

    UI.listView(el.querySelector("#inv-list"), {
      data: () => Store.all("invoice"),   // the live list — a sync swaps the whole state object
      searchText: i => [i.invoiceNumber, Store.clientName(i.clientId), i.serviceDescription, Store.woLabel(i.workOrderId)].join(" "),
      filters: [
        { id: "status", label: "Status",
          options: [{ value: "open", label: "Outstanding (open balance)" }, { value: "awaiting", label: "Awaiting payment (not overdue)" },
            { value: "pastdue", label: "Past due (balance owed)" }, { value: "unlogged", label: "Payment not in income yet" },
            { value: "yearmix", label: "Paid and counted in different years" },
            { value: "overlogged", label: "More income logged than it billed" },
            ...SCHEMA.invoiceStatuses.map(s => s.value)],
          apply: (i, v, all) => v === "open" ? Invoices.isOutstanding(i)
            : v === "pastdue" ? Store.invoiceIsOverdue(i)
            : v === "unlogged" ? Invoices.notInIncome(i, all.paidyr)
            : v === "yearmix" ? Invoices.yearMismatch(i)
            : v === "overlogged" ? Store.invoiceOverLogged(i) > 0
            : v === "awaiting" ? ["Sent", "Partial"].includes(i.status) && Store.invoiceBalance(i) > 0.005 && !Store.invoiceIsOverdue(i)
            : v === "Overdue" ? Store.invoiceIsOverdue(i) || i.status === "Overdue"
            : i.status === v },
        { id: "yr", label: "Billed in", options: () => [...new Set([...App.yearsWithData(), ...Store.all("invoice").map(i => U.yearOf(i.invoiceDate)).filter(Boolean)])].sort((a, b) => b - a),
          apply: (i, v) => U.yearOf(i.invoiceDate) === Number(v) },
        { id: "paidyr", label: "Paid in", options: () => App.yearsWithData(),
          // (with "not in income yet", a payment that has no date is in no year, and has to show in each)
          apply: (i, v, all) => all.status === "unlogged" || Store.invoiceReceipts(i).some(r => U.yearOf(r.date) === Number(v) && Store.received(r)) },
        { id: "client", label: "Client", options: () => Store.all("client").map(c => ({ value: c.id, label: c.name })), apply: (i, v) => i.clientId === v },
      ],
      columns: [
        { label: "Invoice #", value: i => i.invoiceNumber },
        { label: "WO # / P #", value: i => Store.woLabel(i.workOrderId) || "—", sortVal: i => Store.woLabel(i.workOrderId) || "" },
        { label: "Status", html: i => UI.statusBadge(SCHEMA.invoiceStatuses, Store.invoiceIsOverdue(i) ? "Overdue" : i.status), sortVal: i => i.status },
        { label: "Client", value: i => Store.clientName(i.clientId) },
        { label: "Date", value: i => U.fmtDate(i.invoiceDate), sortVal: i => i.invoiceDate || "" },
        { label: "Paid on", value: i => i.paymentDate ? U.fmtDate(i.paymentDate) : "—", sortVal: i => i.paymentDate || "" },
        { label: "Total", html: i => U.money(Store.invoiceTotal(i)) + (Number(i.bonusAmount) ? ` <span style="color:var(--green);font-size:11px">+${U.money(i.bonusAmount)} bonus</span>` : ""), sortVal: i => Store.invoiceTotal(i), num: true },
        { label: "Balance", html: i => { const b = Invoices.owed(i); return b ? `<strong>${U.money(b)}</strong>` : i.status === "Draft" ? `<span style="color:var(--text-3)">not sent</span>` : "—"; }, sortVal: i => Invoices.owed(i), num: true },
        { label: "Verified", html: i => Invoices.verifiedBadge(i), sortVal: i => i.status === "Paid" ? 0 : 1 },
      ],
      defaultSort: { col: 4, dir: -1 },   // Date, newest first
      rowClass: i => Store.invoiceIsOverdue(i) ? "row-warn" : "",
      onRow: i => Invoices.openDetail(i),
      card: i => `<div class="record-card">
        <div class="record-card-top">
          <div class="record-card-title">${U.escapeHtml(i.invoiceNumber)}</div>
          <div class="record-card-amount">${U.money(Store.invoiceTotal(i))}</div>
        </div>
        <div class="record-card-sub">${U.escapeHtml(Store.woLabel(i.workOrderId) || "no WO")} · ${U.escapeHtml(Store.clientName(i.clientId))} · ${U.fmtDate(i.invoiceDate)}${i.paymentDate ? ` · paid ${U.fmtDate(i.paymentDate)}` : ""}</div>
        <div class="record-card-meta">
          ${Invoices.verifiedBadge(i)}
          ${Number(i.bonusAmount) ? UI.badge(`+${U.money(i.bonusAmount)} bonus`, "green") : ""}
          ${Invoices.owed(i) ? UI.badge(`${U.money(Invoices.owed(i))} due`, "amber") : ""}
        </div>
      </div>`,
      empty: { icon: "🧾", title: "No invoices yet", sub: "Create invoices here or straight from a work order.", actionLabel: "＋ New Invoice", actionId: "inv-empty-add", onAction: newInvoice },
    });
    Charts.bindTooltips(el);
  },
};
