/* =========================================================
   schemas.js — entity field definitions, categories, statuses.
   These drive form generation, list rendering, and exports.
   ========================================================= */
"use strict";

const SCHEMA = {};

/* ---------- Status vocabularies (label → badge color) ---------- */
SCHEMA.workOrderStatuses = [
  { value: "New",             color: "blue" },
  { value: "Review Documents",color: "purple" },
  { value: "Scheduled",       color: "teal" },
  { value: "Inspected",       color: "accent" },
  { value: "Report Drafting", color: "amber" },
  { value: "Submitted",       color: "purple" },
  { value: "Invoiced",        color: "blue" },
  { value: "Paid",            color: "green" },
  { value: "Closed",          color: "slate" },
  { value: "Loss",            color: "red" },     // work done that couldn't be billed or collected
  { value: "Cancelled",       color: "red" },
];
SCHEMA.woOpenStatuses = ["New", "Review Documents", "Scheduled", "Inspected", "Report Drafting"];

/* ---------- Why a job ended as a loss ---------- */
SCHEMA.lossReasons = ["Client won't accept an invoice", "Claim withdrawn or cancelled after work was done",
  "Not covered by the work order", "Missed the billing deadline", "Fee waived or work redone at no charge",
  "Invoiced, but never paid", "Other"];

SCHEMA.invoiceStatuses = [
  { value: "Draft",       color: "slate" },
  { value: "Sent",        color: "blue" },
  { value: "Partial",     color: "amber" },
  { value: "Paid",        color: "green" },
  { value: "Overdue",     color: "red" },
  { value: "Written Off", color: "slate" },
];

SCHEMA.assetStatuses = [
  { value: "Active",   color: "green" },
  { value: "Sold",     color: "blue" },
  { value: "Disposed", color: "slate" },
  { value: "Replaced", color: "amber" },
];

SCHEMA.receiptStatuses = [
  { value: "Attached",         color: "green" },
  { value: "Referenced",       color: "blue" },
  { value: "Missing",          color: "red" },
  { value: "Not Required",     color: "slate" },
  { value: "Needs CPA Review", color: "amber" },
];

SCHEMA.statusColor = (list, value) => (list.find(s => s.value === value) || {}).color || "slate";

/* ---------- Pick lists ---------- */
SCHEMA.jobTypes = ["Wind", "Hail", "Water", "Fire", "Structural", "Vehicle Impact", "Snow/Ice", "Roof",
  "Building Envelope", "Foundation", "Collapse", "Lightning", "Plumbing", "Mold/Moisture", "Other"];

SCHEMA.serviceTypes = ["Forensic Engineering Report", "Engineering Consulting", "Forensic Inspection",
  "Report Writing", "Expert Consulting", "Property Inspection", "Claim Support", "Building-Envelope Review",
  "Roof Inspection", "Structural Observation", "Document Review", "Field Investigation", "Expert Testimony",
  "Other Professional Engineering Services"];

SCHEMA.feeTypes = ["Flat Fee", "Hourly", "T&E", "Do-Not-Exceed Budget"];

SCHEMA.paymentMethods = ["ACH / Direct Deposit", "Check", "Credit Card", "Debit Card", "Zelle", "PayPal",
  "Venmo", "Wire Transfer", "Cash", "Other"];

SCHEMA.tripTypes = ["Inspection", "Client Meeting", "Supply Run", "Administrative", "Training", "Other"];

/* How a job's travel counts on the return: the IRS standard mileage for the
   round trip in your own vehicle (logged for you once the job is paid), or
   what getting there actually cost — rental car and its fuel, airfare,
   rideshare — entered as expenses on the job. Parking, tolls and lodging are
   expenses under either. Blank means "not decided yet — ask me": the app asks
   the moment a job comes in, and again when it's paid if it still doesn't say. */
SCHEMA.travelMethods = { MILEAGE: "IRS mileage", EXPENSES: "Expenses", NONE: "No travel" };

SCHEMA.incomeCategories = ["Service Income (1099)", "Service Income (Invoiced)", "Consulting Income",
  "Expert Testimony", "Bonus / Incentive Income", "Reimbursement Received", "Interest Income", "Other Business Income"];

SCHEMA.paymentTermsOptions = ["Due on Receipt", "Net 15", "Net 30", "Net 45", "Net 60"];

/* ---------- US states (for sourcing income to the right state return) ---------- */
SCHEMA.usStates = [
  ["AL", "Alabama"], ["AK", "Alaska"], ["AZ", "Arizona"], ["AR", "Arkansas"], ["CA", "California"],
  ["CO", "Colorado"], ["CT", "Connecticut"], ["DE", "Delaware"], ["DC", "District of Columbia"],
  ["FL", "Florida"], ["GA", "Georgia"], ["HI", "Hawaii"], ["ID", "Idaho"], ["IL", "Illinois"],
  ["IN", "Indiana"], ["IA", "Iowa"], ["KS", "Kansas"], ["KY", "Kentucky"], ["LA", "Louisiana"],
  ["ME", "Maine"], ["MD", "Maryland"], ["MA", "Massachusetts"], ["MI", "Michigan"], ["MN", "Minnesota"],
  ["MS", "Mississippi"], ["MO", "Missouri"], ["MT", "Montana"], ["NE", "Nebraska"], ["NV", "Nevada"],
  ["NH", "New Hampshire"], ["NJ", "New Jersey"], ["NM", "New Mexico"], ["NY", "New York"],
  ["NC", "North Carolina"], ["ND", "North Dakota"], ["OH", "Ohio"], ["OK", "Oklahoma"], ["OR", "Oregon"],
  ["PA", "Pennsylvania"], ["PR", "Puerto Rico"], ["RI", "Rhode Island"], ["SC", "South Carolina"],
  ["SD", "South Dakota"], ["TN", "Tennessee"], ["TX", "Texas"], ["UT", "Utah"], ["VT", "Vermont"],
  ["VA", "Virginia"], ["WA", "Washington"], ["WV", "West Virginia"], ["WI", "Wisconsin"], ["WY", "Wyoming"],
];
/** A percentage coerced into 0–100, defaulting to the configured field-work split. */
SCHEMA.clampPct = v => {
  const n = v === "" || v == null ? (Store.state.settings.defaultFieldWorkPct ?? 50) : Number(v);
  return Math.min(Math.max(isNaN(n) ? 50 : n, 0), 100);
};
/** "MD 50% / VA 50%" — a one-line summary of a state source (see Store.incomeStateSource). */
SCHEMA.describeSplit = src => {
  if (!src) return "—";
  const { workState, officeState } = src;
  if (!workState || !officeState || workState === officeState) {
    const only = workState || officeState;
    return only ? `${only} 100%` : "—";
  }
  const p = SCHEMA.clampPct(src.pct);
  return `${workState} ${p}% / ${officeState} ${100 - p}%`;
};
SCHEMA.stateName = code => {
  const hit = SCHEMA.usStates.find(([c]) => c === String(code || "").toUpperCase());
  return hit ? hit[1] : (code || "");
};
SCHEMA._stateCodes = new Set(SCHEMA.usStates.map(([c]) => c));
SCHEMA._stateNameRes = [...SCHEMA.usStates].sort((a, b) => b[1].length - a[1].length)   // longest first: "West Virginia" before "Virginia"
  .map(([c, n]) => [c, new RegExp(`\\b${n.toUpperCase()}\\b`)]);
SCHEMA._stateCodeRes = [
  /,\s*([A-Z]{2})\s+\d{5}/,                    // "…, VA 22152"
  /\b([A-Z]{2})\s+\d{5}(?:-\d{4})?\s*$/m,      // "… Washington DC 20007" — no comma before the state
  /,\s*([A-Z]{2})\s*$/m,                       // "…, MD"
];
/** Pull a state code out of an address ("… Springfield, VA 22152", "… Washington DC 20007" or "…, MD").
    The code by the ZIP is tried before any spelled-out name — a street or town named after a
    state ("Wisconsin Ave NW, Washington DC", "Indiana PA", "California MD") used to win. */
SCHEMA.stateFromAddress = address => {
  const s = String(address || "").toUpperCase();
  for (const re of SCHEMA._stateCodeRes) {
    const m = s.match(re);
    if (m && SCHEMA._stateCodes.has(m[1])) return m[1];
  }
  // "Washington, D.C." / "Washington DC" with no ZIP — before the name search turns it into WA
  if (/\bWASHINGTON,?\s+D\.?\s?C\b/.test(s)) return "DC";
  const named = SCHEMA._stateNameRes.find(([, re]) => re.test(s));
  return named ? named[0] : "";
};
/** The state an address itself ends with ("…, VA 22152", "Fairfax VA", "…, Virginia"), or "".
    A street named after one ("Maryland Ave, Alexandria") says nothing about where it is. */
SCHEMA.stateAtEnd = address => {
  const parts = String(address || "").split(/[,\n]/).map(s => s.trim()).filter(Boolean), last = parts.pop() || "";
  const code = /(?:^|\s)([A-Z]{2})$/.exec(last);
  if (code && SCHEMA._stateCodes.has(code[1])) return code[1];
  return parts.length || /\d{5}(?:-\d{4})?$/.test(last) ? SCHEMA.stateFromAddress(", " + last) : "";
};

/* ---------- Expense categories → Schedule C-style mapping ----------
   scheduleC is the *organizer line* the CPA will map to; the app does
   not decide final deductibility. */
SCHEMA.expenseCategories = [
  { name: "Office Supplies",               scheduleC: "Supplies (Line 22)" },
  { name: "Inspection Supplies",           scheduleC: "Supplies (Line 22)" },
  { name: "Engineering Tools",             scheduleC: "Supplies (Line 22) / Depreciation review" },
  { name: "Measuring Equipment",           scheduleC: "Supplies (Line 22) / Depreciation review" },
  { name: "Cameras / Photo Equipment",     scheduleC: "Supplies (Line 22) / Depreciation review" },
  { name: "Computer Equipment",            scheduleC: "Depreciation / Sec. 179 review (Line 13)" },
  { name: "Software Subscriptions",        scheduleC: "Other Expenses (Line 27a)" },
  { name: "Phone",                         scheduleC: "Utilities (Line 25) — business-use %" },
  { name: "Internet",                      scheduleC: "Utilities (Line 25) — business-use %" },
  { name: "Home Office Expenses",          scheduleC: "Form 8829 / Simplified method — CPA review" },
  { name: "Professional Liability Insurance", scheduleC: "Insurance (Line 15)" },
  { name: "General Business Insurance",    scheduleC: "Insurance (Line 15)" },
  { name: "Licenses",                      scheduleC: "Taxes & Licenses (Line 23)" },
  { name: "PE Registration Fees",          scheduleC: "Taxes & Licenses (Line 23)" },
  { name: "Business Registration Fees",    scheduleC: "Taxes & Licenses (Line 23)" },
  { name: "Continuing Education",          scheduleC: "Other Expenses (Line 27a)" },
  { name: "Professional Dues",             scheduleC: "Other Expenses (Line 27a)" },
  { name: "Legal Fees",                    scheduleC: "Legal & Professional (Line 17)" },
  { name: "Accounting / Bookkeeping Fees", scheduleC: "Legal & Professional (Line 17)" },
  { name: "Advertising & Marketing",       scheduleC: "Advertising (Line 8)" },
  { name: "Website / Domain / Hosting",    scheduleC: "Advertising (Line 8) / Other (27a)" },
  { name: "Printing",                      scheduleC: "Office Expense (Line 18)" },
  { name: "Postage",                       scheduleC: "Office Expense (Line 18)" },
  { name: "Travel",                        scheduleC: "Travel (Line 24a)" },
  { name: "Meals",                         scheduleC: "Meals (Line 24b) — generally 50%, CPA review" },
  { name: "Parking",                       scheduleC: "Car & Truck (Line 9)" },
  { name: "Tolls",                         scheduleC: "Car & Truck (Line 9)" },
  { name: "Vehicle — Fuel (actual method)",     scheduleC: "Car & Truck (Line 9) — actual method only" },
  { name: "Vehicle — Repairs/Maint. (actual method)", scheduleC: "Car & Truck (Line 9) — actual method only" },
  { name: "Bank Fees",                     scheduleC: "Other Expenses (Line 27a)" },
  { name: "Payment Processing Fees",       scheduleC: "Commissions & Fees (Line 10)" },
  { name: "Business Taxes & Licenses",     scheduleC: "Taxes & Licenses (Line 23)" },
  { name: "Contractors / Subcontractors",  scheduleC: "Contract Labor (Line 11) — 1099 review" },
  { name: "Equipment / Assets (may need depreciation)", scheduleC: "Depreciation / Sec. 179 review (Line 13)" },
  { name: "Miscellaneous Business",        scheduleC: "Other Expenses (Line 27a)" },
];
SCHEMA.expenseCategoryNames = SCHEMA.expenseCategories.map(c => c.name);

/* ---------- Home-office utility bills ----------
   The house's utility bills are the home office's operating cost. They live in the
   Home Office section, not in expenses: they are indirect costs that the office's
   share of the house applies to (Form 8829 / CPA), so they never enter the
   expense totals or the Schedule C organizer. */
SCHEMA.utilityServices = ["Electric", "Natural Gas", "Water & Sewer", "Internet", "Trash & Recycling", "Other"];
SCHEMA.scheduleCFor = name => (SCHEMA.expenseCategories.find(c => c.name === name) || {}).scheduleC || "Uncategorized — needs review";

/** Categories that suggest depreciation / Sec. 179 review when large */
SCHEMA.assetLikeCategories = ["Computer Equipment", "Engineering Tools", "Measuring Equipment",
  "Cameras / Photo Equipment", "Equipment / Assets (may need depreciation)"];

SCHEMA.assetCategories = ["Laptop / Computer", "Camera", "Drone", "Measuring Tools", "Moisture Meter",
  "Ladder", "Printer / Scanner", "Phone", "Office Furniture", "Software License", "Engineering Equipment",
  "Vehicle", "Other"];

/* ---------- Form 1099-NEC reporting threshold, by the year the payments were made ----------
   $600 through 2025; $2,000 for payments made in 2026 (P.L. 119-21 §70433); indexed after
   that — $2,100 for 2027 (Rev. Proc. 2026-35). It decides who must send a form, not what
   is income or what is deductible. */
SCHEMA.nec1099Threshold = year => {
  const y = Number(year) || new Date().getFullYear();
  return y <= 2025 ? 600 : y === 2026 ? 2000 : 2100;
};

/* ---------- IRS quarterly estimated tax due dates ----------
   The 15th, or the next business day when that is a weekend or a legal holiday (IRC §7503):
   Martin Luther King Jr. Day (third Monday of January), and DC's Emancipation Day (April 16,
   or the weekday nearest it). Each row carries the tax year it pays — Q4 falls due in January
   of the next one. */
SCHEMA.taxDueDate = (year, month) => {
  const d = new Date(Date.UTC(year, month - 1, 15));
  const off = () => {
    const day = d.getUTCDate(), wd = d.getUTCDay();
    if (wd === 0 || wd === 6) return true;
    if (month === 1) return wd === 1 && day >= 15 && day <= 21;
    return month === 4 && (day === 16 || (day === 15 && wd === 5) || (day === 17 && wd === 1));
  };
  while (off()) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};
SCHEMA.quarterDueDates = year => {
  year = Number(year);
  return [
    { q: "Q1", year, period: `Jan 1 – Mar 31, ${year}`, due: SCHEMA.taxDueDate(year, 4) },
    { q: "Q2", year, period: `Apr 1 – May 31, ${year}`, due: SCHEMA.taxDueDate(year, 6) },
    { q: "Q3", year, period: `Jun 1 – Aug 31, ${year}`, due: SCHEMA.taxDueDate(year, 9) },
    { q: "Q4", year, period: `Sep 1 – Dec 31, ${year}`, due: SCHEMA.taxDueDate(year + 1, 1) },
  ];
};

/* =========================================================
   Field definitions per entity — drive FormBuilder.
   type: text|number|money|percent|date|select|textarea|checkbox|
         client|workorder|invoice|expenseCategory
   ========================================================= */

const F = (key, label, type = "text", extra = {}) => ({ key, label, type, ...extra });

SCHEMA.fields = {};

/* ---------- Work Order ---------- */
SCHEMA.fields.workOrder = [
  F("_s1", "Assignment", "section"),
  F("woNumber", "Work Order #", "text", { required: true, placeholder: "e.g. P#99001" }),
  F("projectNumber", "Project #", "text"),
  F("dateAssigned", "Date Assigned", "date", { default: () => U.todayISO() }),
  F("status", "Status", "select", { options: SCHEMA.workOrderStatuses.map(s => s.value), default: "New", required: true }),
  F("clientId", "Client / Company", "client", { required: true }),
  F("fieldEngineer", "Field Engineer", "text", { defaultFromSettings: "engineerName" }),
  F("peNumber", "PE Number", "peNumber", {
    hint: "Manage state-specific PE numbers in Settings",
    default: () => {
      const pes = (Store.state.settings.peNumbers || []).filter(p => p.number);
      return pes.length === 1 ? pes[0].number : (Store.state.settings.peNumber || "");
    } }),
  F("coaNumber", "Company Certificate / COA #", "text", { defaultFromSettings: "coaNumber" }),

  F("_s2", "Claim Information", "section"),
  F("insuranceCarrier", "Insurance Carrier", "text"),
  F("carrierContact", "Carrier / Client Contact", "text"),
  F("carrierContactPhone", "Carrier Contact Phone", "tel"),
  F("claimNumber", "Claim #", "text"),
  F("policyNumber", "Policy #", "text"),
  F("catNumber", "CAT Name / #", "text"),
  F("dateOfLoss", "Date of Loss", "date"),
  F("jobType", "Job Type (peril)", "select", { options: SCHEMA.jobTypes }),
  F("serviceType", "Service Type", "select", { options: SCHEMA.serviceTypes, default: "Forensic Engineering Report" }),
  F("residentialCommercial", "Property Class", "select", { options: ["Residential", "Commercial", "Mixed-Use", "Other"] }),

  F("_s3", "Insured / Property", "section"),
  F("insuredName", "Insured Name", "text"),
  F("insuredContact", "Insured Contact Name", "text"),
  F("insuredPhone", "Insured Phone", "tel"),
  F("insuredEmail", "Insured Email", "email"),
  F("lossLocation", "Loss Location Address", "textarea", { span2: true }),
  F("descriptionOfLoss", "Description of Loss", "textarea", { span2: true }),
  F("descriptionOfProperty", "Description of Property", "textarea", { span2: true }),
  F("scopeOfService", "Scope of Service", "textarea", { span2: true }),
  F("additionalNotes", "Additional Notes / Instructions", "textarea", { span2: true }),

  F("_s3b", "Where the Work Was Performed (state taxes)", "section"),
  F("workState", "Field / Inspection State", "usState", {
    hint: "The state you physically inspected in. Auto-filled from the loss-location address on PDF import.",
    actionBtn: {
      label: "📍 Use the loss-location state",
      showIf: v => !!String(v.lossLocation || "").trim(),
      onClick({ values, setValue, rerender }) {
        const code = SCHEMA.stateFromAddress(values.lossLocation);
        if (!code) { UI.toast("No state found in the loss-location address — pick it manually", "error", 5000); return; }
        setValue("workState", code);
        UI.toast(`Field state set to ${code} — ${SCHEMA.stateName(code)}`, "success");
        rerender();   // reveals the field/office split %
      },
    } }),
  F("officeState", "Office / Admin State", "usState", { defaultFromSettings: "officeState",
    hint: "Where the research, analysis, and report writing happen — your office." }),
  F("fieldWorkPct", "% of the fee earned in the field state", "percent", {
    default: () => Store.state.settings.defaultFieldWorkPct ?? 50,
    showIf: r => !!r.workState && !!r.officeState && r.workState !== r.officeState,
    hint: r => {
      const p = SCHEMA.clampPct(r.fieldWorkPct);
      return `${p}% of this job's income is sourced to ${r.workState} (on-site inspection) and ${100 - p}% to ${r.officeState} ` +
        `(research, analysis, report write-up at your office). Change the default in Settings. Final state sourcing is your CPA's call.`;
    } }),

  F("_s4", "Other Parties", "section"),
  F("paContact", "Public Adjuster Contact", "text"),
  F("paPhoneEmail", "Public Adjuster Phone / Email", "text"),
  F("attorneyContact", "Attorney Contact", "text"),
  F("attorneyPhoneEmail", "Attorney Phone / Email", "text"),

  F("_s5", "Schedule", "section"),
  F("inspectionDate", "Inspection Date", "date"),
  F("reportDueDate", "Report Due Date", "date"),
  F("reportSubmittedDate", "Report Submitted", "date"),
  F("invoiceDate", "Invoice Date", "date"),
  F("paymentDate", "Payment Date", "date", { hint: "The day the money reached you. It counts as income in that day's year." }),

  F("_s5b", "Loss — work done that wasn't paid", "section", { showIf: r => r.status === "Loss" }),
  F("lossDate", "Date Written Off", "date", { showIf: r => r.status === "Loss",
    hint: r => `Listed with ${U.yearOf(r.lossDate) || new Date().getFullYear()}'s losses. No year's income changes: the fee was never received.` }),
  F("lossAmount", "Amount Lost", "money", { showIf: r => r.status === "Loss",
    hint: "The fee and reimbursables you won't receive. Leave it blank to use what the job had coming." }),
  F("lossReason", "Reason", "select", { options: SCHEMA.lossReasons, showIf: r => r.status === "Loss" }),
  F("lossNotes", "What Happened", "textarea", { span2: true, showIf: r => r.status === "Loss" }),

  F("_s6", "Fees & Reimbursables", "section"),
  F("feeType", "Fee Type", "select", { options: SCHEMA.feeTypes, default: "Flat Fee" }),
  F("flatFee", "Flat Fee Amount", "money", { showIf: r => r.feeType === "Flat Fee" || r.feeType === "Do-Not-Exceed Budget" }),
  F("hourlyRate", "Hourly Rate", "money", { defaultFromSettings: "defaultHourlyRate" }),
  F("estimatedHours", "Estimated Hours", "number", { step: 0.25 }),
  F("actualHours", "Actual Hours", "number", { step: 0.25 }),
  F("mileageAllowed", "Mileage Reimbursable?", "checkbox"),
  F("mileageReimbType", "Mileage Reimbursed As", "select", { options: ["Per mile (IRS/agreed rate)", "Flat fee"], default: "Per mile (IRS/agreed rate)", showIf: r => !!r.mileageAllowed }),
  F("mileageFlatFee", "Mileage Flat Fee Amount", "money", { showIf: r => !!r.mileageAllowed && r.mileageReimbType === "Flat fee" }),
  F("mileageAmount", "Mileage Rate Note", "text", { placeholder: "e.g. IRS rate, $0.70/mi, cap 145 mi", showIf: r => !!r.mileageAllowed && r.mileageReimbType !== "Flat fee" }),
  F("parkingTolls", "Parking / Tolls Budget", "money"),

  F("_s6b", "Travel Deduction", "section"),
  F("travelMethod", "Account for this job's travel with", "select", {
    options: [SCHEMA.travelMethods.MILEAGE, SCHEMA.travelMethods.EXPENSES, SCHEMA.travelMethods.NONE],
    emptyLabel: "Not decided yet — ask me",
    hint: "You're asked when a job comes in, and again when it's paid if this is still blank. IRS mileage: you drive your own " +
      "vehicle — the round trip from your home base is logged when the job is paid (don't also log that vehicle's gas or repairs). " +
      "Expenses: rental car and its fuel, flight, rideshare — enter what getting there costs as expenses on this job; no mileage " +
      "is logged. Either way, parking, tolls and lodging go in as expenses." }),

  F("_s7", "Remittance & Delivery", "section"),
  F("reportRemittance", "Report Remittance Instructions", "textarea", { span2: true, placeholder: "e.g. upload PDF to COR system, email to claims@…" }),
  F("invoiceRemittance", "Invoice Remittance Instructions", "textarea", { span2: true }),
  F("uploadLocation", "Upload Location / System", "text", { placeholder: "e.g. COR system, client portal" }),
  F("signatureName", "Engineer Signature (name)", "text"),
  F("signatureDate", "Signature Date", "date"),

  F("_s8", "Notes & Review", "section"),
  F("internalNotes", "Internal Notes", "textarea", { span2: true }),
  F("cpaNotes", "CPA Notes", "textarea", { span2: true }),
  F("auditNotes", "Audit Notes", "textarea", { span2: true }),
  F("cpaReview", "Flag for CPA review", "checkbox"),
];

/* ---------- Client ---------- */
SCHEMA.fields.client = [
  F("_s1", "Client", "section"),
  F("name", "Client / Company Name", "text", { required: true }),
  F("contactName", "Contact Name", "text"),
  F("email", "Email", "email"),
  F("phone", "Phone", "tel"),
  F("billingAddress", "Billing Address", "textarea", { span2: true }),

  F("_s2", "Defaults", "section"),
  F("defaultHourlyRate", "Default Hourly Rate", "money"),
  F("defaultFlatFee", "Default Flat Fee", "money"),
  F("paymentTerms", "Default Payment Terms", "select", { options: SCHEMA.paymentTermsOptions, default: "Net 30" }),
  F("remittanceInstructions", "Default Invoice / Remittance Instructions", "textarea", { span2: true }),

  F("_s3", "1099 / Tax", "section"),
  F("expects1099", "1099 expected from this client", "checkbox", { hint: "Clients paying you at or above the 1099-NEC threshold for the year ($600 through 2025, $2,000 for 2026, $2,100 for 2027)" }),
  F("w9Provided", "W-9 provided to this client", "checkbox"),

  F("_s4", "Notes", "section"),
  F("notes", "Notes", "textarea", { span2: true }),
  F("cpaNotes", "CPA Notes", "textarea", { span2: true }),
];

/* ---------- Invoice ---------- */
SCHEMA.fields.invoice = [
  F("_s1", "Invoice", "section"),
  F("invoiceNumber", "Invoice #", "text", { required: true }),
  F("clientId", "Client", "client", { required: true }),
  F("workOrderId", "Linked Work Order", "workorder"),
  F("invoiceDate", "Invoice Date", "date", { default: () => U.todayISO(), required: true }),
  F("dueDate", "Due Date", "date"),
  F("status", "Status", "select", { options: SCHEMA.invoiceStatuses.map(s => s.value), default: "Draft", required: true }),
  F("serviceDescription", "Service Description", "textarea", { span2: true }),

  F("_s2", "Amounts", "section"),
  F("feeType", "Billing Basis", "select", { options: ["Flat Fee", "Hourly"], default: "Flat Fee" }),
  F("flatFee", "Flat Fee", "money", { showIf: r => r.feeType !== "Hourly" }),
  F("hours", "Hours", "number", { step: 0.25, showIf: r => r.feeType === "Hourly" }),
  F("rate", "Hourly Rate", "money", { showIf: r => r.feeType === "Hourly" }),
  F("mileageReimb", "Mileage Reimbursement", "money", {
    actionBtn: {
      label: "📍 Calculate from work order route",
      showIf: v => !!v.workOrderId,
      async onClick({ values, btn, setValue, hint }) {
        const w = Store.get("workOrder", values.workOrderId);
        if (!w) { UI.toast("Link a work order first", "error"); return; }
        btn.disabled = true; btn.textContent = "Calculating…";
        try {
          if (w.mileageReimbType === "Flat fee") {
            setValue("mileageReimb", Number(w.mileageFlatFee) || 0);
            hint(`Flat mileage fee from ${w.woNumber || "work order"}`);
          } else {
            const res = await WO.calcRouteMileageReimb(w);
            setValue("mileageReimb", res.amount);
            hint(`${U.num(res.miles, 1)} mi round trip × ${Store.fmtRate(res.rate)}/mi = ${U.money(res.amount)} — edit if you made extra stops`);
          }
        } catch (e) { UI.toast(e.message, "error", 6000); }
        finally { btn.disabled = false; btn.textContent = "📍 Calculate from work order route"; }
      },
    } }),
  F("expenseReimb", "Expense Reimbursement", "money"),
  F("otherCharges", "Other Charges", "money"),

  F("_s3", "Payment", "section"),
  F("amountPaid", "Amount Paid (invoiced amount)", "money"),
  F("bonusAmount", "Bonus / Incentive Received", "money", { span2: false,
    hint: "Extra $ the client added on top of the invoice (not billed). Tracked as income against the work order; never shown on the printed invoice." }),
  F("paymentDate", "Payment Date", "date", {
    hint: r => r.paymentDate ? Invoices.yearNote(r.paymentDate, r.invoiceDate).text
      : "The day the money reached you. It counts as income in that year, whenever the invoice went out." }),
  F("paymentMethod", "Payment Method", "select", { options: SCHEMA.paymentMethods, allowEmpty: true }),

  F("_s4", "Notes", "section"),
  F("notes", "Notes", "textarea", { span2: true }),
  F("auditNotes", "Audit Notes", "textarea", { span2: true }),
];

/* ---------- Income ---------- */
SCHEMA.fields.income = [
  F("_s1", "Income", "section"),
  F("date", "Date Received", "date", { default: () => U.todayISO(), required: true,
    hint: r => Invoices.yearNote(r.date, (Store.get("invoice", r.invoiceId) || {}).invoiceDate).text }),
  F("clientId", "Client / Source", "client"),
  F("sourceOther", "Other Source (if not a client)", "text", { showIf: r => !r.clientId }),
  F("amount", "Amount", "money", { required: true }),
  F("paymentMethod", "Payment Method", "select", { options: SCHEMA.paymentMethods, allowEmpty: true }),
  F("invoiceId", "Linked Invoice", "invoice"),
  F("workOrderId", "Linked Work Order", "workorder"),
  F("serviceType", "Service Type", "select", { options: SCHEMA.serviceTypes, allowEmpty: true }),
  F("category", "Income Category", "select", { options: SCHEMA.incomeCategories, default: "Service Income (1099)" }),

  F("_s1b", "State the Work Was Performed In", "section"),
  F("workState", "Field / Inspection State", "usState", {
    hint: r => {
      const src = Store.incomeStateSource(r);
      if (r.workState) return "Overriding the linked work order for this payment.";
      return src.from === "workOrder"
        ? `Inherited from ${src.label}: ${SCHEMA.describeSplit(src)}. Leave blank to keep it in sync.`
        : src.from === "settings"
          ? `No work order linked — this is being sourced entirely to ${src.officeState || "your office state"}. Pick a state here if the work happened elsewhere.`
          : "Link a work order above, or pick the state this income was earned in.";
    } }),
  F("fieldWorkPct", "% earned in the field state", "percent", {
    showIf: r => !!r.workState,
    default: () => Store.state.settings.defaultFieldWorkPct ?? 50,
    hint: r => {
      const p = SCHEMA.clampPct(r.fieldWorkPct);
      const office = Store.incomeStateSource(r).officeState || "your office state";
      return `${p}% to ${r.workState}, ${100 - p}% to ${office} (office research and report write-up).`;
    } }),

  F("_s2", "1099 Tracking", "section"),
  F("is1099", "This is 1099 income", "checkbox", { default: true }),

  F("_s3", "Notes & Review", "section"),
  F("notes", "Notes", "textarea", { span2: true }),
  F("auditNotes", "Audit Notes", "textarea", { span2: true }),
  F("cpaReview", "Flag for CPA review", "checkbox"),
];

/* ---------- Expense ---------- */
SCHEMA.fields.expense = [
  F("_s1", "Expense", "section"),
  F("date", "Date", "date", { default: () => U.todayISO(), required: true }),
  F("vendor", "Vendor", "text", { required: true, placeholder: "e.g. Home Depot, Adobe" }),
  F("amount", "Amount", "money", { required: true }),
  F("paymentMethod", "Payment Method", "select", { options: SCHEMA.paymentMethods, allowEmpty: true }),
  F("category", "Category", "expenseCategory", { required: true }),
  F("subcategory", "Subcategory / Detail", "text", { placeholder: "optional detail" }),
  F("businessPurpose", "Business Purpose", "textarea", { span2: true, required: false,
    hint: "IRS substantiation: what was this for and how does it relate to the business?" }),
  F("workOrderId", "Linked Work Order", "workorder"),
  F("clientId", "Linked Client", "client"),

  F("_s2", "Receipt & Substantiation", "section"),
  F("receiptStatus", "Receipt", "select", { options: SCHEMA.receiptStatuses.map(s => s.value), default: "Missing" }),
  F("_file", "Attach Receipt (photo, PDF, or email printout)", "file", { span2: true,
    hint: "Stored in this browser (IndexedDB) and included in JSON backups. Status flips to Attached automatically." }),
  F("receiptRef", "Receipt Reference", "text", { placeholder: "filename, cloud link, or folder location" }),
  F("sourceRef", "Source / Document Reference", "text", { placeholder: "bank stmt line, card ending 1234…" }),

  F("_s3", "Deductibility & Reimbursement", "section"),
  F("deductible", "Deductible (subject to CPA confirmation)", "checkbox", { default: true }),
  F("businessUsePct", "Business-Use %", "percent", { default: 100, hint: "Personal-use % is the remainder" }),
  F("reimbursable", "Reimbursable by client", "checkbox"),
  F("reimbursed", "Already reimbursed", "checkbox", { showIf: r => !!r.reimbursable,
    hint: "Reimbursed expenses generally shouldn't also be deducted — CPA review" }),

  F("_s4", "Notes & Review", "section"),
  F("notes", "Notes", "textarea", { span2: true }),
  F("auditNotes", "Audit Notes", "textarea", { span2: true }),
  F("cpaReview", "Flag for CPA review", "checkbox"),
];

/* ---------- Home-office utility bill (Home Office page) ---------- */
SCHEMA.fields.officeBill = [
  F("_s1", "Utility bill", "section"),
  F("date", "Bill date", "date", { default: () => U.todayISO(), required: true,
    hint: "The date on the bill — or on the payment, when there's no copy of the bill" }),
  F("utility", "Utility", "text", { required: true, placeholder: "e.g. Dominion Energy" }),
  F("service", "Service", "select", { options: SCHEMA.utilityServices, default: "Electric", required: true, allowEmpty: false }),
  F("amount", "Amount billed", "money", { required: true }),
  F("billMonth", "Bill month", "text", { placeholder: "YYYY-MM",
    hint: "The month this bill is for. Leave blank and it's the bill date's month." }),
  F("dueDate", "Due date", "date"),
  F("account", "Account", "text", { placeholder: "ending 1234" }),
  F("property", "Service address", "text", { span2: true, default: () => ((Store.state.homeOffice || {}).address || "") }),
  F("paymentNote", "Payment", "text", { span2: true, placeholder: "e.g. Paid Oct 2 by Apple Pay · Auto Pay on Nov 1" }),

  F("_s2", "Bill copy", "section"),
  F("receiptStatus", "Bill copy", "select", { options: SCHEMA.receiptStatuses.map(s => s.value), default: "Missing" }),
  F("_file", "Attach the bill (PDF, photo, or email printout)", "file", { span2: true,
    hint: "Stored in this browser (IndexedDB) and included in JSON backups. Status flips to Attached automatically." }),
  F("receiptRef", "Bill reference", "text", { placeholder: "filename or folder location" }),
  F("sourceRef", "Source / document reference", "text"),

  F("_s3", "Notes & Review", "section"),
  F("notes", "Notes", "textarea", { span2: true }),
  F("auditNotes", "Audit Notes", "textarea", { span2: true }),
  F("cpaReview", "Flag for CPA review", "checkbox"),
];

/* ---------- Mileage trip ---------- */
SCHEMA.fields.mileage = [
  F("_s1", "Trip", "section"),
  F("date", "Date", "date", { default: () => U.todayISO(), required: true }),
  F("tripType", "Trip Type", "select", { options: SCHEMA.tripTypes, default: "Inspection" }),
  F("startLocation", "Start Location", "text", { placeholder: "office / home base address",
    hint: "Defaults to your office — set it under Settings → Home base (use a full street address so miles can auto-calculate)",
    // the office street address (Home base, else the business address), or blank — never the
    // "Home office" label, which can't be routed
    default: () => Store.officeAddress() }),
  F("destination", "Destination", "text", { required: false, placeholder: "loss location / client address" }),
  F("businessPurpose", "Business Purpose", "text", { placeholder: "e.g. Roof inspection for claim #…", span2: true }),
  F("clientId", "Client", "client"),
  F("workOrderId", "Linked Work Order", "workorder"),

  F("_s2", "Distance", "section"),
  F("roundTrip", "Round trip", "checkbox", { default: true }),
  F("miles", "Miles Driven (total)", "number", { required: true, step: 0.1,
    actionBtn: {
      label: "📍 Calculate from addresses",
      async onClick({ values, btn, setValue, hint }) {
        let from = String(values.startLocation || "").trim();
        const to = String(values.destination || "").trim();
        // your Home base label ("Home office") stands for the office: route from its street address
        const label = String(Store.state.settings.homeBase || "").trim().toLowerCase();
        if (from && !/\d/.test(from) && (from.toLowerCase() === label || /^home( office)?$/i.test(from))) {
          from = Store.officeAddress();
          if (!from) { UI.toast("Set your office street address in Settings (Home base or Business address), or type the start address", "error", 6000); return; }
        }
        if (!from || !to) { UI.toast("Fill in Start Location and Destination first", "error"); return; }
        btn.disabled = true; btn.textContent = "Calculating…";
        try {
          const oneWay = await U.drivingMiles(from, to);
          if (oneWay > Store.maxRouteMiles && !(await UI.confirm("Check the addresses",
            `That route comes out <strong>${U.num(oneWay, 1)} miles each way</strong>. Use it anyway?`, { confirmLabel: "Use it" }))) return;
          const total = U.round2(values.roundTrip ? oneWay * 2 : oneWay);
          setValue("miles", total);
          hint(`${U.num(oneWay, 1)} mi one-way${values.roundTrip ? " × 2 (round trip)" : ""} = ${U.num(total, 1)} mi — edit the number if you made extra stops`);
          UI.toast(`Calculated ${U.num(total, 1)} miles`, "success");
        } catch (e) {
          UI.toast(e.message, "error", 6000);
        } finally {
          btn.disabled = false; btn.textContent = "📍 Calculate from addresses";
        }
      },
    } }),
  F("odometerStart", "Odometer Start", "number"),
  F("odometerEnd", "Odometer End", "number"),
  F("parking", "Parking", "money"),
  F("tolls", "Tolls", "money"),

  F("_s3", "Reimbursement", "section"),
  F("reimbursable", "Reimbursable by client", "checkbox"),
  F("reimbursed", "Already reimbursed", "checkbox", { showIf: r => !!r.reimbursable }),

  F("_s4", "Notes & Review", "section"),
  F("notes", "Notes", "textarea", { span2: true }),
  F("auditNotes", "Audit Notes", "textarea", { span2: true }),
  F("cpaReview", "Flag for CPA review", "checkbox"),
];

/* ---------- Receipt / document ---------- */
SCHEMA.fields.receipt = [
  F("_s1", "Receipt / Document", "section"),
  F("date", "Receipt Date", "date", { default: () => U.todayISO(), required: true }),
  F("vendor", "Vendor", "text", { required: true }),
  F("amount", "Amount", "money"),
  F("paymentMethod", "Payment Method", "select", { options: SCHEMA.paymentMethods, allowEmpty: true }),
  F("status", "Status", "select", { options: SCHEMA.receiptStatuses.map(s => s.value), default: "Referenced" }),
  F("reference", "Reference", "text", { placeholder: "filename, cloud link, or physical folder", span2: true }),
  F("expenseId", "Linked Expense", "expense"),
  F("workOrderId", "Linked Work Order", "workorder"),
  F("_file", "Attach Image / PDF (stored in this browser)", "file", { span2: true,
    hint: "Images are resized and stored locally in IndexedDB. Keep originals too." }),
  F("notes", "Notes", "textarea", { span2: true }),
];

/* ---------- Asset ---------- */
SCHEMA.fields.asset = [
  F("_s1", "Asset / Equipment", "section"),
  F("purchaseDate", "Purchase Date", "date", { default: () => U.todayISO(), required: true }),
  F("name", "Item Name", "text", { required: true, placeholder: "e.g. DJI Mavic 3 drone" }),
  F("vendor", "Vendor", "text"),
  F("cost", "Cost", "money", { required: true }),
  F("category", "Category", "select", { options: SCHEMA.assetCategories }),
  F("businessUsePct", "Business-Use %", "percent", { default: 100 }),
  F("status", "Status", "select", { options: SCHEMA.assetStatuses.map(s => s.value), default: "Active" }),
  F("receiptRef", "Receipt Reference", "text"),
  F("expenseId", "Linked Expense", "expense"),

  F("_s2", "Depreciation Review", "section"),
  F("askCpaDepreciation", "Ask CPA about depreciation / Section 179", "checkbox", { default: true }),
  F("depreciationStatus", "Depreciation Review Status", "select",
    { options: ["Not Reviewed", "Sent to CPA", "CPA Reviewed", "Expensed (per CPA)", "Depreciating (per CPA)"], default: "Not Reviewed" }),

  F("_s3", "Notes", "section"),
  F("notes", "Notes", "textarea", { span2: true }),
  F("auditNotes", "Audit Notes", "textarea", { span2: true }),
];

/* ---------- Contractor ---------- */
SCHEMA.fields.contractor = [
  F("_s1", "Contractor", "section"),
  F("name", "Contractor Name", "text", { required: true }),
  F("businessName", "Business Name", "text"),
  F("email", "Email", "email"),
  F("phone", "Phone", "tel"),
  F("address", "Address", "textarea", { span2: true }),
  F("tinNote", "EIN / TIN note", "text", {
    placeholder: "e.g. 'W-9 on file in Tax Docs folder' — do NOT store full SSN here",
    hint: "Store the W-9 securely elsewhere; keep only a pointer here.", span2: true }),
  F("w9Received", "W-9 received", "checkbox"),

  F("_s2", "1099 Review", "section"),
  F("may1099", "Possible 1099-NEC filing required", "checkbox", { hint: "Paid at or above the year's threshold for services ($600 through 2025, $2,000 for 2026, $2,100 for 2027) — CPA review" }),
  F("cpaReview", "Flag for CPA review", "checkbox"),

  F("_s3", "Notes", "section"),
  F("notes", "Notes", "textarea", { span2: true }),
];

/* ---------- Contractor payment ---------- */
SCHEMA.fields.contractorPayment = [
  F("date", "Payment Date", "date", { default: () => U.todayISO(), required: true }),
  F("amount", "Amount", "money", { required: true }),
  F("paymentMethod", "Payment Method", "select", { options: SCHEMA.paymentMethods, allowEmpty: true }),
  F("workOrderId", "Linked Work Order", "workorder"),
  F("notes", "Notes", "text", { span2: true }),
];

/* ---------- Tax payment ---------- */
SCHEMA.fields.taxPayment = [
  F("date", "Date Paid", "date", { default: () => U.todayISO(), required: true }),
  F("taxYear", "Tax Year", "number", { required: true }),
  F("quarter", "Quarter", "select", { options: ["Q1", "Q2", "Q3", "Q4"], required: true }),
  F("jurisdiction", "Jurisdiction", "select", { options: ["Federal (IRS)", "State", "Local/Other"], default: "Federal (IRS)" }),
  F("amount", "Amount", "money", { required: true }),
  F("method", "Payment Method", "select", { options: ["EFTPS", "IRS Direct Pay", "Check", "State Portal", "Other"], allowEmpty: true }),
  F("confirmation", "Confirmation #", "text"),
  F("notes", "Notes", "text", { span2: true }),
];

/* ---------- Entity registry (labels + storage keys) ---------- */
SCHEMA.entities = {
  workOrder:  { store: "workOrders",  label: "Work Order",  plural: "Work Orders",  icon: "📋", route: "workorders" },
  client:     { store: "clients",     label: "Client",      plural: "Clients",      icon: "🏢", route: "clients" },
  invoice:    { store: "invoices",    label: "Invoice",     plural: "Invoices",     icon: "🧾", route: "invoices" },
  income:     { store: "income",      label: "Income Entry",plural: "Income",       icon: "💵", route: "income" },
  expense:    { store: "expenses",    label: "Expense",     plural: "Expenses",     icon: "💳", route: "expenses" },
  mileage:    { store: "mileage",     label: "Mileage Trip",plural: "Mileage",      icon: "🚗", route: "mileage" },
  receipt:    { store: "receipts",    label: "Receipt",     plural: "Receipts",     icon: "📎", route: "receipts" },
  asset:      { store: "assets",      label: "Asset",       plural: "Assets",       icon: "🛠️", route: "assets" },
  contractor: { store: "contractors", label: "Contractor",  plural: "Contractors",  icon: "👷", route: "contractors" },
  taxPayment: { store: "taxPayments", label: "Tax Payment", plural: "Tax Payments", icon: "🏛️", route: "taxes" },
  officeBill: { store: "officeBills", label: "Utility Bill", plural: "Utility Bills", icon: "💡", route: "homeoffice" },
};

/* ---------- The required disclaimer ---------- */
SCHEMA.DISCLAIMER = "This app is for bookkeeping, record organization, audit-readiness, and tax planning support only. It does not provide legal, accounting, or tax advice. It does not guarantee IRS acceptance of any deduction, tax position, mileage entry, expense category, home office deduction, depreciation treatment, or filing position. Final deductibility, tax treatment, estimated payments, depreciation, mileage, home office deductions, contractor reporting, 1099 treatment, and filing decisions should be confirmed with a qualified CPA or tax professional.";
