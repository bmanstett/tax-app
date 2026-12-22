/* =========================================================
   alerts.js — "what needs attention" engine + CPA / IRS-audit
   readiness scores. Every check returns records that fail, so
   panels can link straight to the fix.
   ========================================================= */
"use strict";

const Alerts = (() => {

  /** An expense big enough (or equipment-like enough) to raise the depreciation / Sec. 179 question. */
  function isLargeExpense(e) {
    const amt = Number(e.amount) || 0;
    return amt >= (Number(Store.state.settings.largeExpenseThreshold) || 2500) ||
      (SCHEMA.assetLikeCategories.includes(e.category) && amt >= 1000);
  }

  /** All substantiation / workflow checks for a tax year.
      Each: {id, icon, title, sub, route, severity: 'bad'|'warn'|'info', weight, items[], list}
      The dashboard needs these five times over for one draw (three scores, the attention
      panel, the nav badge) — they're worked out once per draw and shared. Read-only. */
  function runChecks(year) {
    return Store.cachedTurn("checks:" + Number(year), () => computeChecks(year));
  }
  function computeChecks(year) {
    const S = Store.state;
    const d = Store.yearData(year);
    const checks = [];
    const push = (c) => { c.count = c.items.length; checks.push(c); };
    // list: the filters that show exactly a check's records on its page (see App.go's
    // `lists`) — tapping "Expenses missing receipts" then opens just those expenses
    const yr = String(year);
    const expList = flag => ({ "exp-list": { filters: { yr, flag } } });
    const incList = flag => ({ "inc-list": { filters: { yr, flag } } });
    const woList = flag => ({ "wo-list": { filters: { flag } } });
    const invList = status => ({ "inv-list": { filters: { status } } });
    const today = U.todayISO(), thisYear = new Date().getFullYear();

    /* --- Expenses --- */
    push({
      id: "exp-missing-receipt", icon: "🧾", route: "expenses", severity: "bad", weight: 3,
      title: "Expenses missing receipts",
      sub: "Attach or reference a receipt, or mark 'Not Required' for small items",
      items: d.expenses.filter(e => !e.receiptStatus || e.receiptStatus === "Missing"),
      list: expList("noreceipt"),
    });
    push({
      id: "exp-missing-purpose", icon: "✍️", route: "expenses", severity: "bad", weight: 3,
      title: "Expenses missing a business purpose",
      sub: "IRS substantiation generally expects a documented business purpose",
      items: d.expenses.filter(e => !String(e.businessPurpose || "").trim()),
      list: expList("nopurpose"),
    });
    push({
      id: "exp-uncategorized", icon: "🏷️", route: "expenses", severity: "bad", weight: 2,
      title: "Uncategorized expenses",
      sub: "Assign a Schedule C-style category for the CPA organizer",
      items: d.expenses.filter(e => !e.category),
      list: expList("uncategorized"),
    });
    push({
      id: "exp-cpa-review", icon: "👀", route: "expenses", severity: "warn", weight: 1,
      title: "Expenses flagged for CPA review",
      sub: "Resolve or document these before year-end",
      items: d.expenses.filter(e => e.cpaReview),
      list: expList("cpa"),
    });
    push({
      id: "exp-reimb-unbilled", icon: "↩️", route: "expenses", severity: "warn", weight: 2,
      title: "Reimbursable expenses not yet reimbursed",
      sub: "Add them to an invoice so you don't eat the cost",
      items: d.expenses.filter(Store.awaitsBilling),
      list: expList("reimb"),
    });
    const threshold = Number(S.settings.largeExpenseThreshold) || 2500;
    push({
      id: "exp-large", icon: "💰", route: "expenses", severity: "info", weight: 1,
      title: `Large expenses (over ${U.money(threshold, { cents: false })}) — depreciation / Sec. 179 review`,
      sub: "Big equipment purchases may need to be capitalized — ask your CPA",
      items: d.expenses.filter(isLargeExpense),
      list: expList("large"),
    });
    push({
      id: "exp-double-dip", icon: "⚖️", route: "expenses", severity: "info", weight: 1,
      title: "Costs clients reimbursed — how to deduct them is your CPA's call",
      sub: "What the client pays back is in your gross income in the year their invoice is paid, and the app leaves the cost out of your deductions. The CPA packet shows the total",
      items: d.expenses.filter(e => e.reimbursable && e.reimbursed && e.deductible !== false),
      list: expList("doubledip"),
    });

    /* --- Mileage --- */
    push({
      id: "mi-missing-purpose", icon: "🚗", route: "mileage", severity: "bad", weight: 3,
      title: "Mileage trips missing purpose or destination",
      sub: "IRS mileage substantiation expects date, miles, destination, and purpose",
      items: d.mileage.filter(m => !String(m.businessPurpose || "").trim() || !String(m.destination || "").trim()),
      list: { "mi-list": { filters: { yr, flag: "incomplete" } } },
    });
    push({
      id: "mi-rate", icon: "⛽", route: "settings", severity: "warn", weight: 1,
      title: `The ${year} mileage rate isn't set yet`,
      sub: `Trips use ${Store.fmtRate(Store.mileageRate(year))} a mile, the last rate known. Once the IRS has announced ${year}'s, enter it in Settings`,
      items: d.mileage.length && !Store.mileageRateKnown(year) ? [{}] : [],
    });

    /* --- Income --- counted in the year it is received: a payment missing from income, or
       income with no payment behind it, puts a year's total wrong */
    push({
      id: "inv-not-in-income", icon: "💵", route: "invoices", severity: "bad", weight: 3,
      title: `Invoice payments from ${year} missing from your income`,
      sub: "Marked paid, but no income entry records the money. Open each one and tap “Log it as income” — or “Already in my income”, if one deposit covered several jobs",
      items: S.invoices.filter(i => Invoices.notInIncome(i, year)),
      list: { "inv-list": { filters: { status: "unlogged", paidyr: yr } } },
    });
    push({
      id: "wo-paid-no-income", icon: "💵", route: "workorders", severity: "warn", weight: 2,
      title: `Jobs marked paid with no income logged`,
      sub: `No income is tied to them. Open each one and tap “Log its payment”. If the money is already in your Income list, untick “Log it as income” there, so it isn't counted twice`,
      items: S.workOrders.filter(w => WO.paidNoIncome(w, year)),
      list: woList("noincome:" + yr),
    });
    push({
      id: "inc-not-paid", icon: "⚖️", route: "income", severity: "bad", weight: 3,
      title: `Counted in ${year}, but the invoice isn't marked paid`,
      sub: "One of the two is wrong: mark the invoice paid, or delete the income entry",
      items: d.income.filter(Invoices.notMarkedPaid),
      list: incList("notpaid"),
    });
    push({
      id: "inc-over-billed", icon: "✌️", route: "invoices", severity: "bad", weight: 3,
      title: "More income logged than the invoice billed",
      sub: "One payment may be in your income twice. Open each one to see its entries",
      items: S.invoices.filter(i => Store.invoiceOverLogged(i) && Store.invoiceReceipts(i).some(r => U.yearOf(r.date) === Number(year))),
      list: { "inv-list": { filters: { status: "overlogged", paidyr: yr } } },
    });
    push({
      id: "inc-year-mismatch", icon: "📅", route: "invoices", severity: "bad", weight: 3,
      title: "Paid in one year, counted as income in another",
      sub: "The invoice and its income entry have different dates. Open it and tap the right year",
      items: S.invoices.filter(Invoices.yearMismatch),
      list: invList("yearmix"),
    });
    push({
      id: "inc-future", icon: "⏭️", route: "income", severity: "bad", weight: 2,
      title: "Income dated in the future",
      sub: "Left out of every total until that day comes. If the money is already in, correct the date",
      items: Number(year) < thisYear ? [] : S.income.filter(i => i.date > today),
      list: { "inc-list": { filters: { flag: "future" } } },   // (next year's too: early January is where they tend to be)
    });
    push({
      id: "inc-unlinked", icon: "💵", route: "income", severity: "warn", weight: 2,
      title: "Income not linked to an invoice or 1099 source",
      sub: "Link to an invoice/client or note the source for reconciliation",
      items: d.income.filter(i => !i.invoiceId && !i.is1099 && !i.clientId),
      list: incList("unlinked"),
    });
    push({
      id: "inc-cpa-review", icon: "👀", route: "income", severity: "warn", weight: 1,
      title: "Income entries flagged for CPA review",
      sub: "",
      items: d.income.filter(i => i.cpaReview),
      list: incList("cpa"),
    });

    /* --- Work orders / invoices --- */
    const wos = S.workOrders;
    push({
      id: "wo-uninvoiced", icon: "📋", route: "workorders", severity: "warn", weight: 2,
      title: "Reports submitted but not invoiced",
      sub: "Create the invoice so revenue isn't missed",
      items: wos.filter(WO.isUnbilled),
      list: woList("unbilled"),
    });
    push({
      id: "wo-travel-choice", icon: "🚗", route: "workorders", action: "travel-choice", severity: "warn", weight: 1,
      title: "Jobs to decide: IRS mileage or expenses?",
      sub: "Tap to choose how each job's travel counts — asked as jobs come in; no mileage is logged until you do",
      items: wos.filter(WO.needsTravelChoice),
    });
    push({
      id: "wo-overdue-report", icon: "⏰", route: "workorders", severity: "warn", weight: 1,
      title: "Reports past their due date",
      sub: "",
      items: wos.filter(w => SCHEMA.woOpenStatuses.includes(w.status) &&
        w.reportDueDate && U.daysFromToday(w.reportDueDate) < 0),
      list: woList("overdue"),
    });
    push({
      id: "inv-overdue", icon: "🔴", route: "invoices", severity: "bad", weight: 2,
      title: "Overdue invoices",
      sub: "Follow up on payment",
      items: S.invoices.filter(Store.invoiceIsOverdue),
      list: invList("pastdue"),
    });
    push({
      id: "inv-unpaid", icon: "🧾", route: "invoices", severity: "info", weight: 1,
      title: "Invoices sent, awaiting payment",
      sub: "",
      items: S.invoices.filter(i => ["Sent", "Partial"].includes(i.status) && Store.invoiceBalance(i) > 0.005 && !Store.invoiceIsOverdue(i)),
      list: invList("awaiting"),
    });
    push({
      id: "inv-paid-missing-info", icon: "❓", route: "invoices", action: "paid-missing-info", severity: "warn", weight: 1,
      title: "Invoices marked paid but missing payment date or method",
      sub: "Tap to fill in the date each was marked paid — review and apply",
      items: S.invoices.filter(i => i.status === "Paid" && (!i.paymentDate || !i.paymentMethod)),
    });

    /* --- State sourcing --- */
    push({
      id: "inc-no-state", icon: "📍", route: "income", severity: "warn", weight: 2,
      title: "Income not sourced to a state",
      sub: "Set the field state on the work order (or the payment) so your CPA can file the right state returns",
      items: d.income.filter(i => !Store.incomeStateSplit(i).length),
      list: incList("nostate"),
    });
    // a job with a loss address but no field state silently sources 100% to the office
    // state — which is wrong whenever the inspection was actually out of state
    push({
      id: "wo-no-state", icon: "🗺️", route: "settings", severity: "warn", weight: 2,
      title: "Work orders missing the state the inspection was performed in",
      sub: "Settings → Data health → “Set work states from loss locations” fills these in from the addresses",
      items: d.workOrders.filter(w => !w.workState && String(w.lossLocation || "").trim()),
    });

    /* --- Assets --- */
    push({
      id: "asset-depr", icon: "🛠️", route: "assets", severity: "info", weight: 1,
      title: "Assets awaiting depreciation / Section 179 review",
      sub: "Bring these to your CPA at year-end",
      items: S.assets.filter(a => a.askCpaDepreciation && ["Not Reviewed", "Sent to CPA"].includes(a.depreciationStatus || "Not Reviewed")),
      list: { "as-list": { filters: { depr: "pending" } } },
    });

    /* --- Contractors --- */
    push({
      id: "ctr-1099", icon: "👷", route: "contractors", severity: "warn", weight: 2,
      title: "Contractor payments that may require a 1099-NEC",
      sub: `${U.money(SCHEMA.nec1099Threshold(year), { cents: false })} or more paid for services in ${year} — confirm with CPA; collect W-9s`,
      items: S.contractors.filter(c => {
        const paid = U.sum((c.payments || []).filter(p => U.yearOf(p.date) === Number(year)), p => p.amount);
        return paid >= SCHEMA.nec1099Threshold(year) && !c.w9Received;
      }),
    });

    /* --- Home office --- */
    const ho = S.homeOffice;
    push({
      id: "ho-review", icon: "🏠", route: "homeoffice", severity: "info", weight: 1,
      title: "Home office needs CPA confirmation",
      sub: "Fields entered but not yet reviewed with CPA",
      items: (ho.usedRegularlyExclusively && ho.cpaReview) ? [ho] : [],
    });

    /* --- PE / professional licenses --- */
    const peExpiring = (S.settings.peNumbers || [])
      .filter(p => p.number && p.expires)
      .map(p => ({ ...p, daysLeft: U.daysFromToday(p.expires) }))
      .filter(p => p.daysLeft <= 183)
      .sort((a, b) => a.daysLeft - b.daysLeft);
    push({
      id: "pe-expiring", icon: "📜", route: "settings",
      severity: peExpiring.some(p => p.daysLeft <= 60) ? "bad" : "warn", weight: 2,
      title: "PE / license renewal coming up (within 6 months)",
      sub: peExpiring.map(p => `${p.state ? p.state + " " : ""}${p.number} — ${p.daysLeft < 0 ? "EXPIRED" : "in " + p.daysLeft + "d"} (${U.fmtDate(p.expires)})`).join(" · "),
      items: peExpiring,
    });

    /* --- Quarterly taxes --- */
    // (January's payment is last year's Q4: it is due while the pages already show the new year)
    const quarters = [...(Number(year) === thisYear ? SCHEMA.quarterDueDates(thisYear - 1) : []), ...SCHEMA.quarterDueDates(year)];
    const dueSoon = quarters.filter(q => {
      const dd = U.daysFromToday(q.due);
      return dd >= -10 && dd <= 21 && !quarterPaid(q);
    });
    push({
      id: "tax-quarter", icon: "🏛️", route: "taxes", severity: "warn", weight: 2,
      title: "Quarterly estimated tax due soon (or just passed)",
      sub: dueSoon.map(q => `${q.q} ${q.year} due ${U.fmtDate(q.due)}`).join(" · "),
      items: dueSoon,
    });

    /* --- 1099 reconciliation --- */
    const recon = reconcile1099(year);
    push({
      id: "ten99-mismatch", icon: "🔀", route: "income", severity: "warn", weight: 2,
      title: "1099 totals that don't match recorded income",
      sub: "Compare each client's 1099 to what you recorded — CPA review",
      items: recon.filter(r => r.received && Math.abs(r.difference) > 0.5),
    });

    /* --- Data hygiene --- */
    push({
      id: "dupes", icon: "👯", route: "settings", action: "duplicates", severity: "warn", weight: 1,
      title: "Possible duplicate records",
      sub: "Tap to compare each pair side by side and delete the extra",
      items: Store.findDuplicates(),
    });
    push({
      id: "backup", icon: "💾", route: "settings", severity: "info", weight: 1,
      title: "Backup reminder",
      sub: "Export a JSON backup — data lives only in this browser",
      items: Store.backupDue() ? [{}] : [],
    });

    /* --- Last year's books --- the pages move to the new year on January 1, but what's left to
       finish in the old one doesn't: it stays on the list until the return is due, or the year
       is locked */
    const last = thisYear - 1;
    if (Number(year) === thisYear && today <= SCHEMA.taxDueDate(thisYear, 4) && !Store.isYearLocked(last)) {
      const open = U.sortBy(runChecks(last).filter(c => c.count && c.severity !== "info" && DATED_CHECKS.includes(c.id)), c => c.count, -1);
      push({
        id: "last-year", icon: "🗓️", route: "dashboard", action: "year:" + last, severity: "warn", weight: 0,
        title: `Still to finish in ${last}`,
        sub: open.length ? `Tap to open ${last}. Most of it: ${open[0].title}` : "",
        items: open.flatMap(c => c.items),
      });
    }

    return checks;
  }
  /** The checks that look at one tax year's records — the rest are the same whichever year is in view. */
  const DATED_CHECKS = ["exp-missing-receipt", "exp-missing-purpose", "exp-uncategorized", "exp-cpa-review", "exp-reimb-unbilled",
    "exp-double-dip", "mi-missing-purpose", "mi-rate", "inv-not-in-income", "wo-paid-no-income", "inc-not-paid", "inc-over-billed", "inc-unlinked", "inc-cpa-review",
    "inc-no-state", "wo-no-state", "ctr-1099", "ten99-mismatch"];

  /** The federal estimated payment is logged for this quarter (a row of SCHEMA.quarterDueDates).
      A state payment alone doesn't settle the IRS's. */
  const quarterPaid = q => Store.state.taxPayments.some(p => Number(p.taxYear) === q.year && p.quarter === q.q && isFederal(p));
  const isFederal = p => !["State", "Local/Other"].includes(p.jurisdiction);

  /** 1099 reconciliation rows for a year. */
  function reconcile1099(year) {
    const S = Store.state;
    const rows = [];
    for (const c of S.clients) {
      const incomeTotal = U.sum(Store.yearData(year).income.filter(i => i.is1099 && Store.incomeClientId(i) === c.id), i => i.amount);
      const rec = S.form1099s.find(f => f.clientId === c.id && Number(f.taxYear) === Number(year));
      const expected = c.expects1099 || incomeTotal >= SCHEMA.nec1099Threshold(year);
      if (!expected && !rec && incomeTotal === 0) continue;
      const amountReceived = rec ? Number(rec.amountReceived) || 0 : 0;
      rows.push({
        clientId: c.id, clientName: c.name, taxYear: Number(year),
        expected, received: !!(rec && rec.received),
        appTotal: U.round2(incomeTotal), amountReceived: U.round2(amountReceived),
        difference: U.round2(amountReceived - incomeTotal),
        notes: rec ? rec.notes : "",
      });
    }
    return rows;
  }

  /** CPA readiness = documentation completeness for handing off to a CPA. */
  function cpaScore(year) {
    const checks = runChecks(year);
    const ids = ["exp-missing-receipt", "exp-missing-purpose", "exp-uncategorized", "exp-cpa-review",
      "inv-not-in-income", "inc-not-paid", "inc-over-billed", "inc-year-mismatch", "inc-future",
      "inc-unlinked", "inc-cpa-review", "mi-missing-purpose", "wo-uninvoiced", "inv-paid-missing-info",
      "asset-depr", "ctr-1099", "ten99-mismatch", "dupes"];
    return scoreFrom(checks, ids, year);
  }

  /** IRS audit readiness = substantiation depth (receipts, purposes, logs, allocations). */
  function auditScore(year) {
    const checks = runChecks(year);
    const ids = ["exp-missing-receipt", "exp-missing-purpose", "exp-uncategorized", "mi-missing-purpose",
      "inv-not-in-income", "inc-not-paid", "inc-over-billed", "inc-year-mismatch", "inc-future",
      "exp-large", "inc-unlinked", "ten99-mismatch", "ho-review", "dupes"];
    return scoreFrom(checks, ids, year);
  }

  /** Business health = operational (billing, collections, cash discipline). */
  function healthScore(year) {
    const checks = runChecks(year);
    const ids = ["wo-uninvoiced", "wo-overdue-report", "inv-overdue", "exp-reimb-unbilled", "tax-quarter", "backup"];
    return scoreFrom(checks, ids, year);
  }

  function scoreFrom(checks, ids, year) {
    const d = Store.yearData(year);
    const volume = d.expenses.length + d.mileage.length + d.income.length + Store.state.invoices.length;
    const relevant = checks.filter(c => ids.includes(c.id));
    let penalty = 0;
    const detail = [];
    for (const c of relevant) {
      const per = c.severity === "bad" ? 4 : c.severity === "warn" ? 2.5 : 1.5;
      const p = Math.min(c.count * per * (c.weight || 1), 24);
      penalty += p;
      detail.push({ id: c.id, title: c.title, count: c.count, penalty: U.round2(p), severity: c.severity, route: c.route, action: c.action, list: c.list });
    }
    // With almost no data, a perfect score is misleading — floor it informatively
    let score = Math.max(0, Math.round(100 - penalty));
    if (volume < 3 && score === 100) score = 100;
    return { score, detail: U.sortBy(detail.filter(x => x.count > 0), x => x.penalty, -1), checks: relevant };
  }

  /** Items for the "needs attention" panel, most severe first. */
  function attention(year) {
    const sevRank = { bad: 0, warn: 1, info: 2 };
    return U.sortBy(runChecks(year).filter(c => c.count > 0), c => sevRank[c.severity] * 1e9 - c.count, 1);
  }

  /** Mileage substantiation score (per requirement #8). */
  function mileageScore(year) {
    const trips = Store.yearData(year).mileage;
    if (!trips.length) return { score: 100, complete: 0, total: 0 };
    const complete = trips.filter(m => m.date && m.miles && String(m.destination || "").trim() && String(m.businessPurpose || "").trim()).length;
    return { score: Math.round(complete / trips.length * 100), complete, total: trips.length };
  }

  return { runChecks, attention, quarterPaid, isFederal, cpaScore, auditScore, healthScore, mileageScore, reconcile1099, isLargeExpense };
})();
