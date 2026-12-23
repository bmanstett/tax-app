/* =========================================================
   store.js — persistence, CRUD + audit trail, tax math,
   backup/restore, integrity checks, IndexedDB attachments.
   ========================================================= */
"use strict";

const Store = (() => {
  const LS_KEY = "anstett_books_v1";
  const SCHEMA_VERSION = 1;

  /* ---------- default state ---------- */
  function defaultSettings() {
    const y = new Date().getFullYear();
    return {
      businessName: "Anstett Consulting, LLC",
      entityType: "PLLC (single-member LLC — sole proprietor for tax purposes)",
      ownerName: "",
      engineerName: "",
      peNumber: "",            // legacy single value — migrated into peNumbers
      peNumbers: [],           // [{state: "VA", number: "0402068317"}, …]
      coaNumber: "",
      businessStartDate: "",
      officeState: "VA",           // where admin/research/report work happens
      defaultFieldWorkPct: 50,     // % of a job's fee sourced to the inspection state
      homeBase: "Home office",
      businessAddress: "",
      businessEmail: "",
      businessPhone: "",
      defaultHourlyRate: 0,
      defaultPaymentTerms: "Net 30",
      defaultInvoiceNotes: "",
      taxYear: y,
      // Editable assumptions — clearly labeled estimates, confirm with CPA.
      seTaxRatePct: 15.3,          // self-employment tax rate applied to 92.35% of net
      federalReservePct: 15,       // federal income tax reserve % of net profit
      stateReservePct: 4,          // state income tax reserve % of net profit
      mileageRates: {},            // $/mile by tax year — blank years use the published IRS rate (see IRS_MILEAGE)
      mileageRatesH2: {},          // $/mile from July 1, for years the IRS changed the rate mid-year
      largeExpenseThreshold: 2500, // flag for review above this
      backupReminderDays: 14,
      lastBackupAt: null,
      theme: "light",
    };
  }

  function defaultState() {
    return {
      schemaVersion: SCHEMA_VERSION,
      createdAt: U.nowISO(),
      clients: [],
      workOrders: [],
      invoices: [],
      income: [],
      expenses: [],
      mileage: [],
      receipts: [],
      assets: [],
      contractors: [],       // each has payments: []
      taxPayments: [],
      officeBills: [],        // the house's utility bills — Home Office page, never expenses (see SCHEMA.utilityServices)
      homeOffice: {
        usedRegularlyExclusively: false,
        address: "",
        officeSqFt: 0, homeSqFt: 0,
        utilities: 0, internet: 0, insurance: 0, repairs: 0,
        mortgageInterestRentNote: "", propertyTaxNote: "",
        cpaNotes: "", cpaReview: true, updatedAt: null,
      },
      form1099s: [],          // {id, clientId, taxYear, expected, received, amountReceived, notes}
      yearChecklists: {},     // { "2026": { itemKey: true } }
      lockedYears: [],        // [2025]
      dupeIgnores: [],        // duplicate pairs reviewed and kept ("id1~id2")
      tombstones: [],         // {id, type, at} — deleted records, so deletions sync across devices
      settingsUpdatedAt: null,// stamped by Sync when settings change, so newest settings win
      auditLog: [],           // {id, at, action, recordType, recordId, recordLabel, changes:[{field,from,to}]}
      settings: defaultSettings(),
      demoDataLoaded: false,
    };
  }

  /* ---------- state + persistence ---------- */
  let state = null;
  let saveListeners = [];

  /* ---------- derived-data cache ----------
     `rev` counts changes. Every write path ends in save() or swaps the whole state,
     and each of those bumps it — so anything worked out purely from the records (the
     lookup tables below, a year's slice, its tax summary) can be kept until the next
     bump — or midnight, when a day that was still to come arrives (see `received`). A page
     that asks the same question for every row it draws now gets it answered once, instead
     of re-scanning every collection each time. */
  let rev = 0;
  let cacheRev = -1, cacheState = null, cacheUntil = 0, cache = new Map();
  function cached(key, fn) {
    if (cacheRev !== rev || cacheState !== state || Date.now() >= cacheUntil) {
      cache = new Map(); cacheRev = rev; cacheState = state;
      cacheUntil = new Date().setHours(24, 0, 0, 0);
    }
    if (cache.has(key)) return cache.get(key);
    const v = fn();
    cache.set(key, v);
    return v;
  }

  /* The same, for answers that also lean on things outside the records — today's date,
     a dialog that's mid-save. Those are kept only until the current burst of work is
     over: the page that asks five times while it draws gets one computation, and the
     next tap starts clean. */
  let turnRev = -1, turnState = null, turnCache = new Map(), turnTimer = 0;
  function cachedTurn(key, fn) {
    if (turnRev !== rev || turnState !== state) { turnCache = new Map(); turnRev = rev; turnState = state; }
    if (turnCache.has(key)) return turnCache.get(key);
    if (!turnTimer) turnTimer = setTimeout(() => { turnTimer = 0; turnCache = new Map(); }, 0);
    const v = fn();
    turnCache.set(key, v);
    return v;
  }

  function load() {
    rev++;
    try {
      const rawStr = localStorage.getItem(LS_KEY);
      if (!rawStr) { state = defaultState(); return state; }
      const raw = JSON.parse(rawStr);
      state = migrate(raw);
    } catch (e) {
      console.error("Failed to load saved data:", e);
      state = defaultState();
    }
    return state;
  }

  /** Merge loaded data over defaults so new fields appear after app updates. */
  function migrate(raw) {
    const base = defaultState();
    const merged = { ...base, ...raw };
    merged.settings = { ...base.settings, ...(raw.settings || {}) };
    merged.homeOffice = { ...base.homeOffice, ...(raw.homeOffice || {}) };
    // migrate legacy single PE number into the state-specific list
    if (!Array.isArray(merged.settings.peNumbers)) merged.settings.peNumbers = [];
    if (merged.settings.peNumber && !merged.settings.peNumbers.length) {
      merged.settings.peNumbers = [{ state: "", number: merged.settings.peNumber }];
    }
    // future: if (raw.schemaVersion < 2) { ...transform... }
    merged.schemaVersion = SCHEMA_VERSION;
    return merged;
  }

  const persist = U.debounce(() => {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(state));
      saveListeners.forEach(fn => fn(new Date()));
    } catch (e) {
      console.error("Save failed:", e);
      // UI is a top-level const, not a window property: `window.UI` was always false, so this never showed
      if (typeof UI !== "undefined") UI.toast("⚠️ Save failed — storage may be full. Export a backup now.", "error", 6000);
    }
  }, 150);

  function save() { rev++; persist(); }
  function onSave(fn) { saveListeners.push(fn); }

  /* ---------- year lock ---------- */
  function isYearLocked(year) { return state.lockedYears.includes(Number(year)); }
  function recordYear(rec) {
    const d = rec.date || rec.invoiceDate || rec.purchaseDate || rec.dateAssigned || null;
    return d ? U.yearOf(d) : null;
  }
  /** True when the record sits in a locked tax year (so edits to it will be refused). */
  function recordLocked(rec) {
    const y = recordYear(rec);
    return !!(y && isYearLocked(y));
  }
  /* A refused edit says so:
     - every time while a form or dialog is open (it is the user's own edit that was refused),
       a few seconds apart at most;
     - otherwise once per locked year per session: background writers (Ledger, payment
       backfill, the tidy-up after a sync) would repeat it on every scan and launch. */
  const lockToasted = new Set();
  let lockToastAt = 0;
  function lockGuard(rec) {
    const y = recordYear(rec);
    if (!(y && isYearLocked(y))) return false;
    if (typeof UI !== "undefined") {
      const dlg = document.getElementById("modal-root");
      const inForm = !!(dlg && dlg.children.length);
      if (inForm ? Date.now() - lockToastAt > 4000 : !lockToasted.has(y)) {
        lockToasted.add(y);
        lockToastAt = Date.now();
        UI.toast(`Tax year ${y} is locked — that change wasn't saved. Unlock it on the Taxes page to edit.`, "error", 5000);
      }
    }
    return true;
  }

  /* What may still change on a record from a locked year. Locking a year freezes its tax
     records, but the work carries over: a job assigned in December is inspected in January,
     and a December invoice is paid in February, after the year it was billed in was locked.
     None of that touches the locked year, because income counts in the year it is received:
     - a job or an invoice that brought nothing in that year and wasn't settled in it isn't
       that year's tax record yet: anything about it may change except its own date;
     - one that was part-paid in it can still make progress (the fields below);
     - every date involved has to be in an open year (an inspection in the locked year is a
       trip in the locked year).
     Anything else — a job or invoice settled in the locked year, a payment that falls in it —
     is refused, as before. Where a job's folder is (Ledger's link) isn't tax data at all. */
  const CARRYOVER_FIELDS = {
    invoice: ["status", "amountPaid", "bonusAmount", "paymentDate", "paymentMethod",
      "incomeElsewhere", "incomeElsewhereDate", "writtenOffFrom", "writtenOffWith"],
    workOrder: ["status", "inspectionDate", "reportDueDate", "reportSubmittedDate", "invoiceDate", "paymentDate",
      "travelMethod", "lossDate", "lossAmount", "lossReason", "lossNotes", "incomeElsewhere"],
  };
  const OWN_DATE = { invoice: "invoiceDate", workOrder: "dateAssigned" };
  const YEAR_DATES = ["inspectionDate", "reportSubmittedDate", "invoiceDate", "paymentDate", "lossDate"];
  const FOLDER_LINK = ["jobFolder", "intakeKey"];
  const locked = iso => !!iso && isYearLocked(U.yearOf(iso));
  const isBlank = v => v === undefined || v === null || v === "" || v === false;
  const sameValue = (a, b) => (isBlank(a) && isBlank(b)) || JSON.stringify(a) === JSON.stringify(b) || String(a) === String(b);

  /** Settled inside a locked year (or, with no date, settled there as far as anyone knows). */
  function settledInLocked(rec) {
    const day = { Paid: rec.paymentDate, Closed: rec.paymentDate, Loss: rec.lossDate };
    return rec.status in day && (locked(day[rec.status]) || !day[rec.status]);
  }
  /** Money logged for this job or invoice in a locked year. */
  function paidInLocked(type, rec) {
    const on = (field, id) => linkedTo("income", field, id).some(i => locked(i.date));
    return type === "invoice" ? locked(rec.paymentDate) || on("invoiceId", rec.id)
      : on("workOrderId", rec.id) || linkedTo("invoice", "workOrderId", rec.id).some(i => on("invoiceId", i.id));
  }

  function carriesOver(type, before, after) {
    const fields = CARRYOVER_FIELDS[type];
    if (!fields) return false;
    const changed = Object.keys(after).filter(k => k !== "updatedAt" && !sameValue(before[k], after[k]));
    if (!changed.length) return false;
    if (type === "workOrder" && changed.every(k => FOLDER_LINK.includes(k))) return true;
    if (settledInLocked(before)) return false;   // that is the locked year's own record
    const open = !paidInLocked(type, before);
    if (!changed.every(k => fields.includes(k) || (open && k !== OWN_DATE[type]))) return false;
    // a part-payment that came in then can be added to, not taken back
    if (locked(before.paymentDate) && (Number(after.amountPaid) || 0) < (Number(before.amountPaid) || 0)) return false;
    // (a job's invoice date is only a note until it's settled — "submitted" fills it in with that
    // day — so it may move on to the day the invoice really went out)
    for (const k of changed.filter(k => YEAR_DATES.includes(k))) {
      if (locked(after[k]) || (!["paymentDate", "invoiceDate"].includes(k) && locked(before[k]))) return false;
    }
    // how the travel counts belongs to the year of the drive
    if (changed.includes("travelMethod") && locked(after.inspectionDate || after.reportSubmittedDate)) return false;
    return !locked(U.todayISO());   // a change with no date of its own happens today
  }
  /** True when update() would take this change — no notice shown, nothing written. */
  function canUpdate(type, rec, patch) {
    const next = { ...rec, ...patch };
    return !(recordLocked(rec) || recordLocked(next)) || (recordLocked(rec) && carriesOver(type, rec, next));
  }
  /** True when add() would take this record. A locked year takes no new ones, except a job that
      isn't settled in it: assigned on December 30, entered in January. */
  const canAdd = (type, rec) => !recordLocked(rec) || (type === "workOrder" && !settledInLocked(rec) && !locked(rec.invoiceDate));

  /* ---------- year-end checklist ---------- */
  /** Tick or untick a year-end checklist item (Taxes page; the backup and CPA exports tick
      theirs). Every change leaves an audit entry, and sync settles each item by its newest
      entry on every device — which is how an untick reaches the other device. Keep the
      entry's shape: Sync's merge reads it. */
  function setYearCheck(year, key, value) {
    const y = String(year), on = !!value;
    const list = state.yearChecklists[y] = state.yearChecklists[y] || {};
    if (!!list[key] === on) return;
    logAudit("updated", "settings", { id: "yearChecklist" }, [{ field: `${y}:${key}`, from: !on, to: on }]);
    list[key] = on;
    save();
  }

  /* ---------- audit trail ---------- */
  function logAudit(action, recordType, rec, changes = []) {
    state.auditLog.unshift({
      id: U.uid("au"), at: U.nowISO(), action, recordType,
      recordId: rec.id, recordLabel: labelFor(recordType, rec), changes,
    });
    if (state.auditLog.length > 4000) state.auditLog.length = 4000; // cap
  }

  function labelFor(type, rec) {
    switch (type) {
      case "workOrder": return rec.woNumber || rec.projectNumber || "(work order)";
      case "client": return rec.name || "(client)";
      case "invoice": return rec.invoiceNumber || "(invoice)";
      case "income": return `${U.fmtDate(rec.date)} ${U.money(rec.amount)}`;
      case "expense": return `${rec.vendor || "?"} ${U.money(rec.amount)}`;
      case "mileage": return `${U.fmtDate(rec.date)} ${U.num(rec.miles, 1)} mi`;
      case "receipt": return `${rec.vendor || "?"} ${rec.amount ? U.money(rec.amount) : ""}`.trim();
      case "asset": return rec.name || "(asset)";
      case "contractor": return rec.name || "(contractor)";
      case "taxPayment": return `${rec.taxYear} ${rec.quarter} ${U.money(rec.amount)}`;
      case "officeBill": return `${rec.utility || "?"} ${U.money(rec.amount)} ${U.fmtDate(rec.date)}`.trim();
      default: return rec.id;
    }
  }

  /* ---------- generic CRUD ---------- */
  function coll(type) { return state[SCHEMA.entities[type].store]; }

  function add(type, data) {
    if (!canAdd(type, data)) { lockGuard(data); return null; }
    const rec = { id: U.uid(type.slice(0, 2)), createdAt: U.nowISO(), updatedAt: U.nowISO(), ...data };
    coll(type).unshift(rec);
    logAudit("created", type, rec, []);
    save();
    return rec;
  }

  /** background: the app's own bookkeeping on one computer (Ledger's folder link, an FCGA
      revision), not something you typed. It is stamped just after the version it was based on
      instead of now, so it still travels to the other devices, but never beats an edit made on
      the phone that this computer hasn't pulled yet. (Ledger looks again at its next scan.) */
  function update(type, id, data, { background = false } = {}) {
    const list = coll(type);
    const idx = list.findIndex(r => r.id === id);
    if (idx < 0) return null;
    const before = list[idx];
    if (!canUpdate(type, before, data)) { lockGuard(recordLocked(before) ? before : { ...before, ...data }); return null; }
    const base = background ? Date.parse(before.updatedAt || before.createdAt || "") : NaN;
    const after = { ...before, ...data, updatedAt: isNaN(base) ? U.nowISO() : new Date(base + 1).toISOString() };
    const changes = U.diff(before, after, ["updatedAt", "createdAt", "id"]);
    list[idx] = after;
    if (changes.length) logAudit("updated", type, after, changes);
    save();
    return after;
  }

  function remove(type, id) {
    const list = coll(type);
    const idx = list.findIndex(r => r.id === id);
    if (idx < 0) return false;
    if (lockGuard(list[idx])) return false;
    const [rec] = list.splice(idx, 1);
    state.tombstones = state.tombstones || [];
    // (a deleted job's P# stays on its marker too: the audit trail is capped, and Ledger asks for years)
    state.tombstones.push({ id, type, at: U.nowISO(), ...(type === "workOrder" && rec.projectNumber ? { projectNumber: String(rec.projectNumber) } : {}) });
    if (state.tombstones.length > 2000) state.tombstones.splice(0, state.tombstones.length - 2000);
    // (a job's P# goes with it: that is how Ledger knows not to add a deleted job again)
    logAudit("deleted", type, rec, type === "workOrder" && rec.projectNumber ? [{ field: "projectNumber", from: rec.projectNumber, to: "" }] : []);
    save();
    return true;
  }

  /** One record by id — off a lookup table rebuilt only when something changes. */
  function get(type, id) {
    if (id == null || id === "") return null;
    return cached("id:" + type, () => {
      const m = new Map();
      for (const r of coll(type)) if (!m.has(r.id)) m.set(r.id, r);   // first one wins, as find() did
      return m;
    }).get(id) || null;
  }
  function all(type) { return coll(type); }

  /** Every record of a type that points at `id` through `field`, in list order —
      linkedTo("invoice", "workOrderId", w.id) → that job's invoices. The arrays are
      shared with the cache: read them, never change them. */
  const NO_RECORDS = Object.freeze([]);
  function linkedTo(type, field, id) {
    if (id == null || id === "") return NO_RECORDS;
    return cached(`by:${type}.${field}`, () => {
      const m = new Map();
      for (const r of coll(type)) {
        const k = r[field];
        if (k == null || k === "") continue;
        const list = m.get(k);
        if (list) list.push(r); else m.set(k, [r]);
      }
      return m;
    }).get(id) || NO_RECORDS;
  }

  /* ---------- lookups ---------- */
  const clientName = id => (get("client", id) || {}).name || "";
  const woLabel = id => { const w = get("workOrder", id); return w ? (w.woNumber || w.projectNumber || "WO") : ""; };
  const invLabel = id => (get("invoice", id) || {}).invoiceNumber || "";

  /* ---------- invoice math ---------- */
  function invoiceTotal(inv) {
    const svc = inv.feeType === "Hourly"
      ? (Number(inv.hours) || 0) * (Number(inv.rate) || 0)
      : (Number(inv.flatFee) || 0);
    return U.round2(svc + (Number(inv.mileageReimb) || 0) + (Number(inv.expenseReimb) || 0) + (Number(inv.otherCharges) || 0));
  }
  function invoiceBalance(inv) { return U.round2(invoiceTotal(inv) - (Number(inv.amountPaid) || 0)); }

  const BONUS_CATEGORY = "Bonus / Incentive Income";
  /** What an invoice says has been received toward what it billed (one marked Paid with the
      amount left blank: all of it). A bonus typed into Amount Paid as well as into its own box
      is left out here, so it isn't counted twice. */
  function invoiceReceived(inv) {
    const total = invoiceTotal(inv), bonus = Number(inv.bonusAmount) || 0;
    const said = Number(inv.amountPaid) || (inv.status === "Paid" ? total : 0);
    return bonus > 0 && said > total ? U.round2(Math.max(total, said - bonus)) : said;
  }

  /** Every payment on an invoice, by the day it arrived → [{date, amount, bonus, entry|null,
      elsewhere, missing}]. The income logged against it is the record. Money the invoice says was
      paid beyond that is either `elsewhere` (you said another income entry holds it: one deposit
      for several jobs) or `missing`: never logged, listed on the invoice's payment date — or on
      no date, when an entry is dated that day already: nobody has said when the rest came. (The
      invoice's own date never decides a year — billed in December, paid in January is
      January's money.) */
  function invoiceReceipts(inv) {
    const out = linkedTo("income", "invoiceId", inv.id)
      .map(i => ({ date: i.date || "", amount: Number(i.amount) || 0, bonus: i.category === BONUS_CATEGORY, entry: i }));
    const short = (said, bonus) => U.round2(said - U.sum(out.filter(r => r.bonus === bonus), r => r.amount));
    const pay = short(invoiceReceived(inv), false);
    // (one entry for the whole amount, bonus included, covers the bonus too)
    const extra = U.round2(short(Number(inv.bonusAmount) || 0, true) + Math.min(pay, 0));
    let there = Math.max(Number(inv.incomeElsewhere) || 0, 0);
    const unsaid = out.some(r => !r.bonus && r.date && r.date === inv.paymentDate);
    for (const [rest, bonus] of [[pay, false], [extra, true]]) {
      if (!(rest > 0.005)) continue;
      const held = Math.min(there, rest), gap = U.round2(rest - held);
      there = U.round2(there - held);
      if (held > 0.005) out.push({ date: inv.incomeElsewhereDate || inv.paymentDate || "", amount: U.round2(held), bonus, entry: null, elsewhere: true });
      if (gap > 0.005) out.push({ date: unsaid ? "" : inv.paymentDate || "", amount: gap, bonus, entry: null, missing: true });
    }
    return out;
  }
  /** What an invoice brought in that is in your income under another entry. */
  const invoiceElsewhere = inv => (Number(inv.incomeElsewhere) > 0 ? U.round2(U.sum(invoiceReceipts(inv).filter(r => r.elsewhere), r => r.amount)) : 0);

  /** Invoice money received in year y → {total, bonus, unlogged, invoices} — unlogged is the
      part no income entry records yet; invoices: the ones it came in on. */
  function invoiceMoneyIn(y) {
    y = Number(y);
    return cached("invoiceMoney:" + y, () => {
      const out = { total: 0, bonus: 0, unlogged: 0, invoices: [] };
      for (const inv of state.invoices) {
        const got = invoiceReceipts(inv).filter(r => inYear(r.date, y) && received(r));
        if (!got.length) continue;
        out.invoices.push(inv);
        out.total += U.sum(got, r => r.amount);
        out.bonus += U.sum(got.filter(r => r.bonus), r => r.amount);
        out.unlogged += U.sum(got.filter(r => r.missing), r => r.amount);
      }
      for (const k of ["total", "bonus", "unlogged"]) out[k] = U.round2(out[k]);
      return out;
    });
  }
  /** Income logged for an invoice beyond everything it says was billed or paid, bonus included:
      one payment logged twice (in two different years, perhaps), or a bonus nobody noted. 0 = none. */
  function invoiceOverLogged(inv) {
    const logged = U.sum(linkedTo("income", "invoiceId", inv.id), i => i.amount);
    const over = U.round2(logged - Math.max(invoiceTotal(inv), invoiceReceived(inv)) - (Number(inv.bonusAmount) || 0));
    return over > 0.005 ? over : 0;
  }
  function invoiceIsOverdue(inv) {
    return ["Sent", "Partial", "Overdue"].includes(inv.status) &&
      inv.dueDate && U.daysFromToday(inv.dueDate) < 0 && invoiceBalance(inv) > 0.005;
  }

  /* ---------- mileage math ----------
     The IRS standard mileage rates, $ per mile, as published. A year normally has one;
     when the IRS changes it mid-year (2011, 2022, 2026) the second figure applies to
     trips from July 1. Settings can override any year (mileageRates = the whole year or
     January–June; mileageRatesH2 = from July 1). A year with nothing in Settings uses
     these — and Settings is checked against them, so a stale rate doesn't quietly
     under-deduct every mile. Add each new year's rate here when the IRS announces it. */
  const IRS_MILEAGE = {
    2022: [0.585, 0.625], 2023: [0.655], 2024: [0.67], 2025: [0.70],
    2026: [0.725, 0.76],   // Notice 2026-10; Announcement 2026-11 (76¢ from July 1, 2026)
  };

  /** False when nothing says what a year's rate is: not Settings, not the table above. The
      latest earlier rate stands in until something does. */
  const mileageRateKnown = year => Number((state.settings.mileageRates || {})[year]) > 0 || !!IRS_MILEAGE[year];

  /** The rate for a year — for a split year, the January–June one. */
  function mileageRate(year) {
    const rates = state.settings.mileageRates || {};
    if (rates[year] != null && Number(rates[year]) > 0) return Number(rates[year]);
    if (IRS_MILEAGE[year]) return IRS_MILEAGE[year][0];
    // a year nothing is known about yet: the most recent rate in effect before it
    const known = [...new Set([...Object.keys(rates), ...Object.keys(IRS_MILEAGE)].map(Number))]
      .filter(y => y < Number(year) && (IRS_MILEAGE[y] || Number(rates[y]) > 0)).sort((a, b) => b - a);
    if (known.length) return mileageRateH2(known[0]) ?? mileageRate(known[0]);
    const ys = Object.keys(rates).map(Number).sort((a, b) => b - a);
    return ys.length ? Number(rates[ys[0]]) : 0.70;
  }
  /** The rate from July 1 of a year, if it has one (set in Settings, or published for a
      year Settings says nothing about) — else null. */
  function mileageRateH2(year) {
    const h2 = state.settings.mileageRatesH2 || {};
    if (h2[year] != null && Number(h2[year]) > 0) return Number(h2[year]);
    const rates = state.settings.mileageRates || {}, irs = IRS_MILEAGE[year];
    if (!irs || !irs[1]) return null;
    // a first-half rate that is the published one (typed in, or filled in by an earlier build)
    // is "using the IRS rates": the published July 1 rate follows. A different rate is the
    // owner's own, for the whole year.
    const set = rates[year] != null && Number(rates[year]) > 0;
    return !set || Math.abs(Number(rates[year]) - irs[0]) < 0.0005 ? irs[1] : null;
  }
  /** The rate that applies to a trip on a given day. */
  function mileageRateOn(iso) {
    const y = U.yearOf(iso) || new Date().getFullYear();
    const h2 = mileageRateH2(y);
    return h2 != null && Number(String(iso || "").slice(5, 7)) >= 7 ? h2 : mileageRate(y);
  }
  /** "$0.70" · "$0.725" — as many decimals as the rate has (half-cents are real). */
  const fmtRate = r => "$" + (Math.round(Number(r) * 1000) % 10 ? Number(r).toFixed(3) : Number(r).toFixed(2));
  /** A year's rate for display: "$0.70/mi", or "$0.725/mi Jan–Jun · $0.76/mi Jul–Dec". */
  function mileageRateText(year) {
    const h2 = mileageRateH2(year);
    return h2 != null && h2 !== mileageRate(year)
      ? `${fmtRate(mileageRate(year))}/mi Jan–Jun · ${fmtRate(h2)}/mi Jul–Dec`
      : `${fmtRate(mileageRate(year))}/mi${mileageRateKnown(year) ? "" : ` (last known rate, until ${year}'s is set)`}`;
  }
  /** How a year's configured rate compares with the published one.
      → {known, matches, irs: [h1, h2|null], set: [h1, h2|null], extra} where extra is the
      deduction this year's logged trips would gain (or lose, if negative) at the IRS rates. */
  function mileageRateCheck(year) {
    year = Number(year);
    const irs = IRS_MILEAGE[year];
    const set = [mileageRate(year), mileageRateH2(year)];
    if (!irs) return { known: false, matches: true, irs: null, set, extra: 0 };
    const irsOn = iso => (irs[1] && Number(String(iso || "").slice(5, 7)) >= 7 ? irs[1] : irs[0]);
    const trips = yearData(year).mileage;
    const extra = U.round2(U.sum(trips, t => (Number(t.miles) || 0) * (irsOn(t.date) - mileageRateOn(t.date))));
    const same = Math.abs(set[0] - irs[0]) < 0.0005 && Math.abs((set[1] ?? set[0]) - (irs[1] ?? irs[0])) < 0.0005;
    return { known: true, matches: same, irs: [irs[0], irs[1] || null], set, extra };
  }
  /** Put the published rates into Settings for a year (one tap from the Tax Savings page). */
  function useIrsMileageRates(year) {
    const irs = IRS_MILEAGE[Number(year)];
    if (!irs) return false;
    const s = state.settings;
    s.mileageRates = { ...(s.mileageRates || {}), [year]: irs[0] };
    const h2 = { ...(s.mileageRatesH2 || {}) };
    if (irs[1]) h2[year] = irs[1]; else delete h2[year];
    s.mileageRatesH2 = h2;
    logAudit("updated", "settings", { id: "assumptions" }, [{ field: `mileageRate${year}`, from: "", to: irs.join(" / ") }]);
    markSettingsChanged();
    return true;
  }
  function tripDeduction(trip) {
    return U.round2((Number(trip.miles) || 0) * mileageRateOn(trip.date));
  }

  /* ---------- expense math ---------- */
  /** Estimated deductible amount for organizer purposes (CPA confirms). */
  function expenseDeductibleAmt(e) {
    if (e.deductible === false) return 0;
    if (e.reimbursable && e.reimbursed) return 0; // avoid double-dipping; CPA review
    const pct = e.businessUsePct == null ? 100 : Number(e.businessUsePct);
    return U.round2((Number(e.amount) || 0) * Math.min(Math.max(pct, 0), 100) / 100);
  }

  /* ---------- year filters ---------- */
  const inYear = (iso, y) => U.yearOf(iso) === Number(y);
  /** The day it's dated has come. A payment expected next week isn't income yet, whatever has
      been typed in: it is in no total until its day (and is listed as a to-do until then). */
  const received = r => !!r.date && r.date <= U.todayISO();
  /** One tax year's slice of every collection. Worked out once per change and shared
      by everything that asks — treat it as read-only (filter/map it, never sort or
      push in place). */
  function yearData(y) {
    y = Number(y);
    return cached("year:" + y, () => ({
      income: state.income.filter(r => inYear(r.date, y) && received(r)),
      expenses: state.expenses.filter(r => inYear(r.date, y)),
      mileage: state.mileage.filter(r => inYear(r.date, y)),
      invoices: state.invoices.filter(r => inYear(r.invoiceDate, y)),
      assets: state.assets.filter(r => inYear(r.purchaseDate, y)),
      taxPayments: state.taxPayments.filter(r => Number(r.taxYear) === y),
      workOrders: state.workOrders.filter(r => inYear(r.dateAssigned, y) || inYear(r.inspectionDate, y)),
    }));
  }

  /** Jobs marked as a loss in year y — work done that couldn't be billed or collected → {jobs,
      amount}. The fee was never income, so it is in none of the totals below; what the job
      cost (its expenses and mileage) is, like any other job's. */
  function lossSummary(y) {
    y = Number(y);
    return cached("loss:" + y, () => {
      const jobs = state.workOrders.filter(w => w.status === "Loss" && inYear(w.lossDate || w.dateAssigned, y));
      return { year: y, jobs, amount: U.round2(U.sum(jobs, w => w.lossAmount)) };
    });
  }
  /** The years that have any, newest first. */
  function lossYears() {
    return cached("lossYears", () => [...new Set(state.workOrders.filter(w => w.status === "Loss")
      .map(w => U.yearOf(w.lossDate || w.dateAssigned)).filter(Boolean))].sort((a, b) => b - a));
  }
  /** A trip or expense the client should be billed for and hasn't been — unless its job was
      marked as a loss: there's no one left to bill, so it is the business's own cost. */
  const awaitsBilling = r => !!r.reimbursable && !r.reimbursed && (get("workOrder", r.workOrderId) || {}).status !== "Loss";

  /* ---------- tax estimates (organizer-level, CPA confirms) ---------- */
  function taxSummary(y) {
    y = Number(y);
    return cached("tax:" + y, () => computeTaxSummary(y));
  }
  function computeTaxSummary(y) {
    const d = yearData(y);
    const s = state.settings;
    const grossIncome = U.sum(d.income, r => r.amount);
    const deductibleExpenses = U.sum(d.expenses, expenseDeductibleAmt);
    const mileageDeduction = U.sum(d.mileage, tripDeduction);
    const netProfit = U.round2(grossIncome - deductibleExpenses - mileageDeduction);
    const seBase = Math.max(netProfit, 0) * 0.9235;
    const seTax = U.round2(seBase * (Number(s.seTaxRatePct) || 0) / 100);
    const fedReserve = U.round2(Math.max(netProfit, 0) * (Number(s.federalReservePct) || 0) / 100);
    const stateReserve = U.round2(Math.max(netProfit, 0) * (Number(s.stateReservePct) || 0) / 100);
    const totalReserve = U.round2(seTax + fedReserve + stateReserve);
    const paid = U.sum(d.taxPayments, r => r.amount);
    return {
      year: y, grossIncome, deductibleExpenses, mileageDeduction, netProfit,
      seTax, fedReserve, stateReserve, totalReserve,
      taxPaymentsMade: paid, reserveRemaining: U.round2(totalReserve - paid),
      mileageMiles: U.sum(d.mileage, r => r.miles), mileageRate: mileageRate(y), mileageRateText: mileageRateText(y),
    };
  }

  /* ---------- home-office utility bills ----------
     The house's bills are the office's operating cost. They stay out of the expense
     totals above: the office's share of the house applies to them, and the method
     (simplified or actual, Form 8829) is the CPA's call. */

  /** The month a bill is for: its billMonth when it carries one (a bill logged from its
      payment confirmation pays the month before), else its bill date's month. */
  function billMonthOf(b) {
    return /^\d{4}-\d{2}$/.test(String(b.billMonth || "")) ? b.billMonth : String(b.date || "").slice(0, 7);
  }

  /** The office's share of the house (office sq ft ÷ home sq ft, %), or 0 when either is missing. */
  function officePct() {
    const ho = state.homeOffice || {};
    return ho.officeSqFt && ho.homeSqFt ? Math.min(Number(ho.officeSqFt) / Number(ho.homeSqFt) * 100, 100) : 0;
  }

  /** Utility bills logged for a tax year (by bill date): totals by service and by utility, which
      months each utility's bills cover, and the office's share at the square-footage ratio
      (an organizer estimate for the CPA, not a deduction). */
  function officeBillSummary(y) {
    y = Number(y);
    const all = state.officeBills || [];
    const bills = all.filter(b => inYear(b.date, y));
    const total = U.round2(U.sum(bills, b => b.amount));
    const group = (keyFn) => {
      const out = {};
      for (const b of bills) {
        const k = keyFn(b);
        out[k] = out[k] || { key: k, total: 0, count: 0 };
        out[k].total = U.round2(out[k].total + (Number(b.amount) || 0));
        out[k].count++;
      }
      return Object.values(out);
    };
    const byService = group(b => b.service || "Other")
      .sort((a, b) => SCHEMA.utilityServices.indexOf(a.key) - SCHEMA.utilityServices.indexOf(b.key));
    const byUtility = group(b => b.utility || "—").map(u => {
      const sample = bills.find(b => (b.utility || "—") === u.key) || {};
      // months of year y this utility's bills cover — from every year's bills, since a bill
      // paid in January can be for December
      const months = [...new Set(all.filter(b => (b.utility || "—") === u.key).map(billMonthOf)
        .filter(m => m.startsWith(y + "-")))].sort();
      return { ...u, service: sample.service || "", months };
    }).sort((a, b) => b.total - a.total);
    const pct = officePct();
    return { year: y, bills, total, count: bills.length, byService, byUtility, pct,
      officeShare: pct ? U.round2(total * pct / 100) : null };
  }

  /* ---------- state sourcing (which state's return the income belongs on) ----------
     A forensic job is usually split: the inspection happens on site (often out of
     state) while the research, analysis, and report write-up happen at the office.
     The work order carries that split; income inherits it unless it overrides. */

  /** The work order behind an income entry — linked directly, else via its invoice. */
  function incomeWorkOrder(inc) {
    if (!inc) return null;
    // (a link to a job that was deleted falls through to the invoice's own job)
    return (inc.workOrderId && get("workOrder", inc.workOrderId)) ||
      (inc.invoiceId && get("workOrder", (get("invoice", inc.invoiceId) || {}).workOrderId)) || null;
  }

  /** Its client and service type: its own, else its invoice's or its job's. An entry logged with
      only the invoice picked still belongs in that client's 1099 total. */
  function incomeClientId(inc) {
    return inc.clientId || (get("invoice", inc.invoiceId) || {}).clientId || (incomeWorkOrder(inc) || {}).clientId || "";
  }
  const incomeServiceType = inc => inc.serviceType || (incomeWorkOrder(inc) || {}).serviceType || "";

  /** Where an income entry's state split comes from and what it is.
      → {from: "income"|"workOrder"|"settings", label, workState, officeState, pct} */
  function incomeStateSource(inc) {
    const s = state.settings;
    const w = incomeWorkOrder(inc);
    if (inc && inc.workState) {
      return {
        from: "income", label: "this entry",
        workState: String(inc.workState).toUpperCase(),
        officeState: ((w && w.officeState) || s.officeState || "").toUpperCase(),
        pct: inc.fieldWorkPct,
      };
    }
    if (w && w.workState) {
      return {
        from: "workOrder", label: w.woNumber || w.projectNumber || "the linked work order",
        workState: String(w.workState).toUpperCase(),
        officeState: String(w.officeState || s.officeState || "").toUpperCase(),
        pct: w.fieldWorkPct,
      };
    }
    return {
      from: "settings", label: "office default",
      workState: "",
      officeState: String((w && w.officeState) || s.officeState || "").toUpperCase(),
      pct: null,
    };
  }

  /** How one income entry splits across states → [{state, pct, amount}].
      Empty array means the entry can't be sourced yet (no office state set). */
  function incomeStateSplit(inc) {
    const src = incomeStateSource(inc);
    const amount = U.round2(Number(inc.amount) || 0);
    const { workState, officeState } = src;
    if (!workState || !officeState || workState === officeState) {
      const only = workState || officeState;
      return only ? [{ state: only, pct: 100, amount }] : [];
    }
    const p = SCHEMA.clampPct(src.pct);
    const fieldAmt = U.round2(amount * p / 100);
    return [
      { state: workState, pct: p, amount: fieldAmt },
      { state: officeState, pct: 100 - p, amount: U.round2(amount - fieldAmt) },  // absorbs rounding
    ];
  }

  /** Income for a tax year allocated by state, for the CPA's state returns.
      → {states:[{state, name, amount, entries}], unassigned:{amount, entries}, total} */
  function stateIncomeSummary(y) {
    const rows = {};
    let unassigned = { amount: 0, entries: 0 };
    let total = 0;
    for (const inc of yearData(y).income) {
      total += Number(inc.amount) || 0;
      const parts = incomeStateSplit(inc);
      if (!parts.length) { unassigned.amount += Number(inc.amount) || 0; unassigned.entries++; continue; }
      for (const p of parts) {
        rows[p.state] = rows[p.state] || { state: p.state, name: SCHEMA.stateName(p.state), amount: 0, entries: 0 };
        rows[p.state].amount = U.round2(rows[p.state].amount + p.amount);
        rows[p.state].entries++;
      }
    }
    return {
      states: U.sortBy(Object.values(rows), r => r.amount, -1),
      unassigned: { amount: U.round2(unassigned.amount), entries: unassigned.entries },
      total: U.round2(total),
    };
  }

  /* ---------- duplicate detection ---------- */

  /** Stable id for a duplicate pair — record ids sorted, so "keep both"
      survives reloads and syncs to the other devices. */
  function dupeKey(ids) { return [...ids].sort().join("~"); }

  /* A number without its dressing: "99001" for "P#99001", "P 99001" or 99001; anything longer
     ("P#99001-S1", "WO-2026-014") is a number of its own and stays as typed, in lower case. */
  function plainNumber(v) {
    const s = String(v ?? "").trim(), m = /^(?:P\s*#?\s*)?(\d+)$/i.exec(s);
    return m ? m[1] : s.toLowerCase();
  }
  /** What a work order goes by: its WO / P number, else its project number. "" when it has neither. */
  function jobNumber(w) { return plainNumber(w.woNumber) || plainNumber(w.projectNumber); }

  /** Which job a record is for: its linked work order (an income entry's can come through its
      invoice), else the one named in the record itself — "P#99001", "project 99001", or one of
      your WO numbers. "" when nothing says, or when it names several. */
  function jobOf(type, r) {
    const w = type === "income" ? incomeWorkOrder(r) : get("workOrder", r.workOrderId);
    if (w) return jobNumber(w) || "id:" + w.id;
    const inv = (type === "income" && r.invoiceId && get("invoice", r.invoiceId)) || {};
    const text = [r.businessPurpose, r.serviceDescription, r.destination, r.subcategory, r.sourceRef, r.receiptRef, r.reference,
      r.invoiceNumber, r.notes, r.auditNotes, inv.invoiceNumber, inv.serviceDescription].filter(Boolean).join(" ").toLowerCase();
    const named = new Set([...text.matchAll(/\b(?:p|proj(?:ect)?|job|w\.?o\.?|work\s?order)\s*(?:no\.?|number)?\s*[#:]?\s*(\d{4,7})\b(?!-)/g)].map(m => m[1]));
    for (const x of state.workOrders) {
      const no = String(x.woNumber || "").trim().toLowerCase();
      const at = no.length > 4 ? text.indexOf(no) : -1;
      if (at >= 0 && !/[\w-]/.test(text.charAt(at + no.length)) && !/[\w-]/.test(text.charAt(at - 1))) named.add(jobNumber(x));
    }
    return named.size === 1 ? [...named][0] : "";
  }

  /** True when two look-alike records are plainly for different work: different work orders
      (P#s), or — for payments that don't say which job — different invoices. */
  function differentJobs(type, a, b) {
    if (type === "workOrder") {
      const pa = plainNumber(a.projectNumber), pb = plainNumber(b.projectNumber);
      return !!pa && !!pb && pa !== pb;
    }
    const ja = jobOf(type, a), jb = jobOf(type, b);
    if (ja && jb) return ja !== jb;
    return !!a.invoiceId && !!b.invoiceId && a.invoiceId !== b.invoiceId;
  }

  /** Pairs of records that look like the same thing entered twice.
      Each: {type, key, ids:[a,b], records:[a,b], label, ignored} — a was entered first.
      Two records for different work orders (P#s) are never a pair, however alike they are:
      one client paying two jobs the same fee on the same day is two payments. When either
      record doesn't say which job it's for, they are still compared.
      Pairs the user marked "keep both" are filtered out unless asked for. */
  function findDuplicates({ includeIgnored = false } = {}) {
    const all = cached("dupes", scanDuplicates);
    return includeIgnored ? all : all.filter(p => !p.ignored);
  }
  function scanDuplicates() {
    const dupes = [];
    const ignored = new Set(state.dupeIgnores || []);
    const key = (parts) => parts.join("|").toLowerCase();
    const check = (type, list, keyFn, describe) => {
      const groups = new Map();
      for (const r of list) {
        const k = keyFn(r);
        if (!k) continue;
        if (groups.has(k)) groups.get(k).push(r); else groups.set(k, [r]);
      }
      for (const group of groups.values()) {
        if (group.length < 2) continue;
        const recs = U.sortBy(group, r => r.createdAt || "");   // oldest first: the later one is the suspect
        const couldBeSame = (a, b) => !differentJobs(type, a, b);
        const pair = (a, b, on) => dupes.push({ type, key: dupeKey([a.id, b.id]), ids: [a.id, b.id], records: [a, b], label: describe(b), ignored: on });
        // Records you've said are separate stay separate from each other as a set: three charges
        // reviewed as A–B and A–C aren't brought up again as B–C.
        const apart = new Map(recs.map(r => [r.id, new Set([r.id])]));
        recs.forEach((b, i) => recs.slice(0, i).forEach(a => {
          if (!couldBeSame(a, b) || !ignored.has(dupeKey([a.id, b.id]))) return;
          pair(a, b, true);
          const merged = new Set([...apart.get(a.id), ...apart.get(b.id)]);
          merged.forEach(id => apart.set(id, merged));
        }));
        recs.forEach((b, i) => {
          const a = recs.slice(0, i).find(x => couldBeSame(x, b) && !apart.get(b.id).has(x.id));
          if (a) pair(a, b, false);
        });
      }
    };
    check("expense", state.expenses, r => r.date && r.amount ? key([r.date, r.vendor, r.amount]) : null,
      r => `Expense: ${r.vendor} ${U.money(r.amount)} on ${U.fmtDate(r.date)}`);
    check("income", state.income, r => r.date && r.amount ? key([r.date, incomeClientId(r) || r.sourceOther, r.amount]) : null,
      r => `Income: ${U.money(r.amount)} on ${U.fmtDate(r.date)}`);
    check("mileage", state.mileage, r => r.date && r.miles ? key([r.date, r.destination, r.miles]) : null,
      r => `Mileage: ${U.num(r.miles, 1)} mi to ${r.destination || "?"} on ${U.fmtDate(r.date)}`);
    check("invoice", state.invoices, r => r.invoiceNumber ? key([r.invoiceNumber]) : null,
      r => `Invoice #: ${r.invoiceNumber} (duplicate number)`);
    check("workOrder", state.workOrders, r => jobNumber(r) || null,
      r => `Work Order #: ${r.woNumber || r.projectNumber} (duplicate number)`);
    return dupes;
  }

  /** "Keep both" / undo for a duplicate pair. Keys of pairs whose records are
      gone are pruned so the list can't grow forever. */
  function setDuplicateIgnored(pairKey, on = true) {
    const live = new Set([...state.expenses, ...state.income, ...state.mileage, ...state.invoices, ...state.workOrders].map(r => r.id));
    const keep = (state.dupeIgnores || []).filter(k => k !== pairKey && k.split("~").every(id => live.has(id)));
    state.dupeIgnores = on ? [...keep, pairKey] : keep;
    // noted in the audit trail, which is how sync tells a later "undo" from a pair the other
    // device simply hasn't reviewed yet
    logAudit("updated", "settings", { id: "dupeReview" }, [{ field: on ? "keptBoth" : "undidKeptBoth", from: "", to: pairKey }]);
    save();
  }

  /** Date (YYYY-MM-DD, local) a record's status was last changed to `status`,
      read back out of the audit trail. Null when the trail doesn't show it —
      e.g. the record was created with that status already set. */
  function statusChangedAt(type, id, status) {
    const hit = (state.auditLog || []).find(a =>            // audit log is newest-first
      a.recordType === type && a.recordId === id &&
      (a.changes || []).some(c => c.field === "status" && c.to === status));
    return hit ? U.localDateOf(hit.at) : null;
  }

  /* ---------- integrity check ---------- */
  function integrityCheck() {
    const issues = [];
    const has = (type, id) => !id || !!get(type, id);
    const scan = (type, list, refs) => {
      for (const r of list) for (const [field, refType] of refs) {
        if (r[field] && !has(refType, r[field]))
          issues.push(`${SCHEMA.entities[type].label} "${labelFor(type, r)}" references a missing ${refType} (${field}).`);
      }
    };
    scan("workOrder", state.workOrders, [["clientId", "client"]]);
    scan("invoice", state.invoices, [["clientId", "client"], ["workOrderId", "workOrder"]]);
    scan("income", state.income, [["clientId", "client"], ["invoiceId", "invoice"], ["workOrderId", "workOrder"]]);
    scan("expense", state.expenses, [["clientId", "client"], ["workOrderId", "workOrder"]]);
    scan("mileage", state.mileage, [["clientId", "client"], ["workOrderId", "workOrder"]]);
    scan("receipt", state.receipts, [["expenseId", "expense"], ["workOrderId", "workOrder"]]);
    scan("asset", state.assets, [["expenseId", "expense"]]);
    for (const e of state.expenses) {
      if ((Number(e.amount) || 0) < 0) issues.push(`Expense "${labelFor("expense", e)}" has a negative amount.`);
      if (e.date && U.parseDate(e.date) > new Date(Date.now() + 86400000)) issues.push(`Expense "${labelFor("expense", e)}" is dated in the future.`);
    }
    for (const m of state.mileage) {
      if (m.odometerStart && m.odometerEnd && Number(m.odometerEnd) < Number(m.odometerStart))
        issues.push(`Mileage trip on ${U.fmtDate(m.date)}: odometer end is before start.`);
    }
    for (const i of state.invoices) {
      if ((Number(i.amountPaid) || 0) - invoiceTotal(i) > 0.01)
        issues.push(`Invoice ${i.invoiceNumber}: Amount Paid is more than it billed. Put the ${U.money(invoiceTotal(i))} it billed in Amount Paid, and anything on top in Bonus.`);
      if (invoiceOverLogged(i))
        issues.push(`Invoice ${i.invoiceNumber}: ${U.money(U.sum(linkedTo("income", "invoiceId", i.id), x => x.amount))} is logged as income for it, ${U.money(invoiceOverLogged(i))} more than it billed. If one payment was logged twice, delete the extra entry; if it was a bonus, note it on the invoice.`);
      if (i.status === "Paid" && (!i.paymentDate || !i.paymentMethod))
        issues.push(`Invoice ${i.invoiceNumber} is marked Paid but is missing payment date or method.`);
    }
    for (const w of state.workOrders) {
      if (!w.projectNumber && /^\s*P\s*#?\s*\d{4,}\s*$/i.test(w.woNumber || ""))
        issues.push(`Work order ${w.woNumber} has no Project #, so Ledger would add it again from its job folder. Open it and save: the number is filled in from the Work Order #.`);
    }
    for (const i of state.income) {
      if (i.date && i.date > U.todayISO())
        issues.push(`Income "${labelFor("income", i)}" is dated in the future — money counts once it has been received.`);
    }
    // the same invoice number on two different jobs isn't a double entry (see findDuplicates),
    // but two invoices can't go out under one number
    const byNumber = U.groupBy(state.invoices.filter(i => i.invoiceNumber), i => String(i.invoiceNumber).trim().toLowerCase());
    for (const list of Object.values(byNumber)) {
      if (list.some(i => differentJobs("invoice", list[0], i)))
        issues.push(`Invoice number ${list[0].invoiceNumber} is used on ${list.length} invoices for different jobs — renumber all but one.`);
    }
    // two jobs at one address can share a drive, and one drive is one deduction
    const byDrive = U.groupBy(state.mileage.filter(m => m.date && m.miles && String(m.destination || "").trim()),
      m => [m.date, String(m.destination).trim().toLowerCase(), m.miles].join("|"));
    for (const list of Object.values(byDrive)) {
      if (list.some(m => differentJobs("mileage", list[0], m)))
        issues.push(`${list.length} trips of ${U.num(list[0].miles, 1)} mi to ${list[0].destination} on ${U.fmtDate(list[0].date)} are logged for different jobs — if you made that drive once, keep the miles on one of them.`);
    }
    return issues;
  }

  /* ---------- export / import ---------- */
  async function exportJSON(includeAttachments = true) {
    const payload = {
      app: "Anstett Consulting — Books & Tax Organizer",
      exportedAt: U.nowISO(),
      schemaVersion: SCHEMA_VERSION,
      data: U.clone(state),
    };
    if (includeAttachments) {
      try { payload.attachments = await Attachments.exportAll(); }
      catch (e) { console.warn("Attachment export failed:", e); payload.attachments = []; }
    }
    return JSON.stringify(payload, null, 2);
  }

  function validateImport(obj) {
    const errors = [];
    if (!obj || typeof obj !== "object") { errors.push("Not a JSON object."); return errors; }
    const data = obj.data || obj; // accept raw state too
    if (typeof data !== "object") { errors.push("No data section found."); return errors; }
    if (data.schemaVersion && Number(data.schemaVersion) > SCHEMA_VERSION)
      errors.push(`Backup schema v${data.schemaVersion} is newer than this app (v${SCHEMA_VERSION}). Update the app first.`);
    for (const k of ["clients", "workOrders", "invoices", "income", "expenses", "mileage"]) {
      if (data[k] != null && !Array.isArray(data[k])) errors.push(`"${k}" should be a list.`);
    }
    const looksLikeOurs = ["clients", "workOrders", "expenses", "settings"].some(k => k in data);
    if (!looksLikeOurs) errors.push("This JSON doesn't look like a backup from this app.");
    return errors;
  }

  /** asNewest: sync is on. Left as they are, restored records lose the merge that follows —
      the repo's copies are newer, and its tombstones delete what the backup brings back — so
      the restore would quietly undo itself a second later. They are stamped as edited now,
      in the same tick as the swap, so no sync pass can ever see them unstamped. */
  async function importJSON(text, { asNewest = false } = {}) {
    let obj;
    try { obj = JSON.parse(text); }
    catch (e) { throw new Error("Invalid JSON file: " + e.message); }
    const errors = validateImport(obj);
    if (errors.length) throw new Error(errors.join(" "));
    const data = obj.data || obj;
    state = migrate(data);
    if (asNewest) {
      const now = U.nowISO();
      // every collection sync merges (the utility bills were missing from a list kept by hand here)
      for (const k of [...Object.values(SCHEMA.entities).map(e => e.store), "form1099s"])
        for (const r of (state[k] || [])) r.updatedAt = now;
      // a contractor's payments are merged one by one, each by its own stamp (see Sync): a restored
      // one has to outlast a later correction or delete of it, as the expense beside it does
      for (const c of (state.contractors || [])) for (const p of (c.payments || [])) if (p && typeof p === "object") p.updatedAt = now;
      state.settingsUpdatedAt = now;
      state.homeOffice.updatedAt = now;
      if (state.settings.taxPlan) state.settings.taxPlan.updatedAt = now;   // it carries its own stamp (taxideas.js)
    }
    rev++;
    logAudit("imported", "settings", { id: "backup" }, [{ field: "restore", from: "", to: obj.exportedAt || "unknown export date" }]);
    localStorage.setItem(LS_KEY, JSON.stringify(state)); // immediate, not debounced
    if (Array.isArray(obj.attachments) && obj.attachments.length) {
      try { await Attachments.importAll(obj.attachments); }
      catch (e) { console.warn("Attachment import failed:", e); }
    }
    saveListeners.forEach(fn => fn(new Date()));
    return state;
  }

  /** Replace state with a synced/merged snapshot (persists immediately, no audit entry). */
  function applySynced(next) {
    state = migrate(next);
    rev++;
    // a full disk must not abort the sync pass before it has pushed this device's edits
    let stored = true;
    try { localStorage.setItem(LS_KEY, JSON.stringify(state)); }
    catch (e) {
      stored = false;
      console.error("Save failed:", e);
      if (typeof UI !== "undefined") UI.toast("⚠️ Save failed — storage may be full. Export a backup now.", "error", 6000);
    }
    if (stored) saveListeners.forEach(fn => fn(new Date()));
    return state;
  }

  function resetAll() {
    state = defaultState();
    rev++;
    localStorage.setItem(LS_KEY, JSON.stringify(state));
    Attachments.clearAll().catch(() => {});
    saveListeners.forEach(fn => fn(new Date()));
  }

  function backupDue() {
    const s = state.settings;
    if (!s.lastBackupAt) return state.auditLog.length > 5; // only nag once they have data
    return U.daysBetween(s.lastBackupAt.slice(0, 10), U.todayISO()) >= (s.backupReminderDays || 14);
  }
  function markBackedUp() {
    // (the date only — not markSettingsChanged: exporting on a phone that hasn't pulled yet
    // would stamp its stale profile newest and undo a settings edit made on the computer.
    // Sync keeps the later date of the two copies instead — Sync's merge.)
    state.settings.lastBackupAt = U.nowISO();
    save();
  }

  /** Stamp settings as edited on this device *now*, then persist. Multi-device
      sync compares settingsUpdatedAt to decide whose profile wins, so this
      guarantees a fresh local edit is never overwritten by an older remote copy. */
  function markSettingsChanged() { state.settingsUpdatedAt = U.nowISO(); save(); }

  /** True for settings nobody has filled in: every value still the factory default (the
      theme, the last-backup date and the year-based values aside). A new install looks like
      this, and sync never lets it replace a real profile (see Sync's merge). */
  const FACTORY_IGNORED = ["theme", "lastBackupAt", "taxYear", "mileageRates", "mileageRatesH2"];
  function isFactorySettings(s) {
    if (!s) return true;
    const d = defaultSettings();
    return Object.keys(d).every(k => FACTORY_IGNORED.includes(k) ||
      JSON.stringify(s[k] === undefined ? d[k] : s[k]) === JSON.stringify(d[k]));
  }

  /** Where trips are routed from: Settings → Home base when it's a street address, else the
      business address. "" when neither is one — a label like "Home office" can't be routed
      (geocoded, it once came out 1,334.8 miles from Alexandria and logged five 2,669.54-mile
      round trips). */
  function officeAddress() {
    const s = state.settings || {};
    const street = a => (/\d/.test(a || "") ? U.addressLine(a) : "");
    return street(s.homeBase) || street(s.businessAddress);
  }

  /* ---------- IndexedDB attachments (receipt images/PDFs) ---------- */
  const Attachments = (() => {
    const DB = "anstett_attachments", STORE = "files";
    let dbp = null;
    function open() {
      if (dbp) return dbp;
      dbp = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      return dbp;
    }
    async function tx(mode, fn) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const store = t.objectStore(STORE);
        const out = fn(store);
        t.oncomplete = () => resolve(out && out.result !== undefined ? out.result : undefined);
        t.onerror = () => reject(t.error);
      });
    }
    return {
      /** put({id, name, type, dataUrl}) */
      put: rec => tx("readwrite", s => s.put(rec)),
      get: async id => {
        const db = await open();
        return new Promise((resolve, reject) => {
          const req = db.transaction(STORE).objectStore(STORE).get(id);
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => reject(req.error);
        });
      },
      delete: id => tx("readwrite", s => s.delete(id)),
      exportAll: async () => {
        const db = await open();
        return new Promise((resolve, reject) => {
          const req = db.transaction(STORE).objectStore(STORE).getAll();
          req.onsuccess = () => resolve(req.result || []);
          req.onerror = () => reject(req.error);
        });
      },
      importAll: async recs => { for (const r of recs) await tx("readwrite", s => s.put(r)); },
      clearAll: () => tx("readwrite", s => s.clear()),
      listIds: async () => {
        const db = await open();
        return new Promise((resolve, reject) => {
          const req = db.transaction(STORE).objectStore(STORE).getAllKeys();
          req.onsuccess = () => resolve(req.result || []);
          req.onerror = () => reject(req.error);
        });
      },
      /** Resize an image File to ≤1400px and return a dataURL (PDFs pass through). */
      fileToDataUrl: file => new Promise((resolve, reject) => {
        if (!/^image\//.test(file.type)) {
          const r = new FileReader();
          r.onload = () => resolve(r.result);
          r.onerror = reject;
          r.readAsDataURL(file);
          return;
        }
        const img = new Image();
        const url = URL.createObjectURL(file);
        img.onload = () => {
          const max = 1400;
          const scale = Math.min(1, max / Math.max(img.width, img.height));
          const c = document.createElement("canvas");
          c.width = Math.round(img.width * scale);
          c.height = Math.round(img.height * scale);
          c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
          URL.revokeObjectURL(url);
          resolve(c.toDataURL("image/jpeg", 0.82));
        };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Could not read image")); };
        img.src = url;
      }),
    };
  })();

  /* ---------- public API ---------- */
  return {
    load, save, onSave, defaultSettings,
    get state() { return state; },
    get rev() { return rev; },
    cached, cachedTurn,
    add, update, remove, get, all, linkedTo,
    clientName, woLabel, invLabel, canAdd,
    invoiceTotal, invoiceBalance, invoiceIsOverdue, invoiceReceived, invoiceReceipts, invoiceElsewhere, invoiceMoneyIn, invoiceOverLogged, BONUS_CATEGORY,
    mileageRate, mileageRateKnown, mileageRateH2, mileageRateOn, mileageRateText, mileageRateCheck, useIrsMileageRates, fmtRate, IRS_MILEAGE,
    tripDeduction, expenseDeductibleAmt,
    yearData, received, taxSummary, lossSummary, lossYears, awaitsBilling, billMonthOf, officePct, officeBillSummary,
    incomeWorkOrder, incomeClientId, incomeServiceType, incomeStateSource, incomeStateSplit, stateIncomeSummary,
    findDuplicates, setDuplicateIgnored, plainNumber, jobNumber, statusChangedAt, integrityCheck,
    exportJSON, importJSON, validateImport, resetAll, applySynced,
    isYearLocked, recordLocked, canUpdate, setYearCheck, backupDue, markBackedUp, markSettingsChanged,
    isFactorySettings, officeAddress,
    /** A route longer than this each way is refused when logged automatically and needs your
        OK when calculated in a form: the longest real drive so far is about 190 miles, and a
        bad start address once produced 1,334.8. */
    maxRouteMiles: 500,
    logAudit, labelFor,
    Attachments,
  };
})();
