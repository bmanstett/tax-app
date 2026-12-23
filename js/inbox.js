/* =========================================================
   inbox.js — "Ledger", the Tax App side of the FCGA agents:
   picks up work orders filed by Dispatch (the intake agent).

   The intake agent (Claude) files each FCGA work-order email into
   Work Orders\CYxx\P#xxxxx_…\ and writes a job.json there using this
   app's work-order field names. Pick the Work Orders folder once
   (Settings → 📥 Work-order inbox). After that, whenever the app opens
   or comes back into focus, it:
     • adds work orders it hasn't seen, with the work-order PDF attached;
     • applies FCGA revisions (e.g. mileage No → Yes) to existing work
       orders, without overwriting fields you have edited yourself;
     • stamps job.json so the agent knows the tracker is up to date, and
       puts the stamp right where it names another work order of the job;
     • asks, for each new job, how its travel counts (IRS mileage or
       expenses) — the app's own question; nothing of it goes into job.json.
   A job you delete in the app stays deleted: its folder is left out until
   you ask for it back (Settings → Ledger) or FCGA re-sends the work order.
   (While another work order carries its P#, the folder goes with that one.)
   A job folder and a tracker record are matched by project number (P#)
   only. FCGA gives every assignment its own P#, even a second or third
   report on a claim it has worked before, so the same claim number on a
   new P# is always a new work order, never a revision of the old one.
   When you have entered a second work order under a job's own project
   number (a "- Supplemental" for more work on it), the folder stays with
   the job's own record: the one numbered as the plain P#. With none or
   several numbered that way, it is the one Ledger has already filed, then
   the one entered first (findExisting has the rule in full).

   Expenses: the Crew saves a receipt into Work Orders\CYxx\Receipts\ and
   writes a "<name>.expense.json" beside it (this app's expense field
   names; format in README → "Expenses the Crew files"). Ledger adds the
   expense with the receipt attached, then stamps the file so it is never
   logged twice. A file it can't take is reported and left for you.

   Utility bills: the house's bills (the home office's operating cost) go
   into Work Orders\CYxx\Receipts\Home Office\ as the bill plus a
   "<name>.office.json". Ledger adds each to the Home Office section's
   utility-bill log — never to expenses — with the bill attached, and
   stamps the file the same way (README → "Utility bills the Crew files").
   Needs Chrome or Edge on the computer that holds the folder. Phones
   get the records through the normal GitHub sync.
   ========================================================= */
"use strict";

const Inbox = (() => {
  const DB = "anstett_inbox", STORE = "handles", KEY = "workOrdersRoot";
  const FIELDS = [
    "woNumber", "projectNumber", "dateAssigned", "status", "fieldEngineer", "peNumber", "coaNumber",
    "insuranceCarrier", "carrierContact", "carrierContactPhone", "claimNumber", "policyNumber", "catNumber",
    "dateOfLoss", "jobType", "serviceType", "residentialCommercial", "insuredName", "insuredContact",
    "insuredPhone", "insuredEmail", "lossLocation", "workState", "descriptionOfLoss", "descriptionOfProperty",
    "scopeOfService", "additionalNotes", "paContact", "paPhoneEmail", "attorneyContact", "attorneyPhoneEmail",
    "feeType", "flatFee", "mileageAllowed", "mileageAmount", "reportRemittance", "invoiceRemittance",
    "uploadLocation",
  ];

  /** Expense fields Ledger takes from an .expense.json (everything else in "expense" is ignored). */
  const EXPENSE_FIELDS = [
    "date", "vendor", "amount", "paymentMethod", "category", "subcategory", "businessPurpose",
    "sourceRef", "receiptRef", "receiptStatus", "businessUsePct", "deductible", "reimbursable", "reimbursed",
    "notes", "auditNotes", "cpaReview",
  ];

  /** Utility-bill fields Ledger takes from an .office.json's "bill" (everything else is ignored). */
  const BILL_FIELDS = [
    "date", "utility", "service", "amount", "billMonth", "dueDate", "account", "property", "paymentNote",
    "sourceRef", "receiptRef", "receiptStatus", "notes", "auditNotes", "cpaReview",
  ];

  let root = null;          // FileSystemDirectoryHandle for "Work Orders"
  let running = null;       // the scan in progress (a Promise), so a second one never starts beside it
  let lastScanAt = 0;
  let last = null;          // { at, imported, problems, leftOut, needsPermission, error }
  let loud = false;         // "Check now": report every problem again, not just new ones
  let problems = [];        // what this scan couldn't take, and why (Settings lists it)
  let leftOut = [];         // jobs this scan left out because they were deleted in the app
  const warned = new Set(); // problems already reported this session
  const wanted = new Set(); // deleted P#s the user has asked to have back
  const recent = [];        // what came in since the app was opened, newest first

  const supported = () => typeof window.showDirectoryPicker === "function";

  /* ---------- remembered folder (IndexedDB can store directory handles) ---------- */
  function idb(mode, fn) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open(DB, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(STORE);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        tx.oncomplete = () => { db.close(); resolve(req ? req.result : undefined); };
        tx.onerror = () => { db.close(); reject(tx.error); };
      };
    });
  }
  const loadRoot = () => idb("readonly", s => s.get(KEY)).catch(() => null);
  const saveRoot = h => idb("readwrite", s => s.put(h, KEY));
  const clearRoot = () => idb("readwrite", s => s.delete(KEY));

  /* ---------- folder walk ---------- */
  // Work Orders\CYxx\P#…  and  Work Orders\CYxx\<Complete | Peer Review Pending | Working | …>\P#…
  async function* jobDirs(dir) {
    const yy = new Date().getFullYear() % 100;
    for await (const [name, h] of dir.entries()) {
      const m = /^CY(\d{2})$/i.exec(name);
      if (h.kind !== "directory" || !m || Number(m[1]) < yy - 1) continue;
      for await (const [n2, h2] of h.entries()) {
        if (h2.kind !== "directory") continue;
        if (/^P#/i.test(n2)) { yield { handle: h2, path: `${name}/${n2}` }; continue; }
        for await (const [n3, h3] of h2.entries()) {
          if (h3.kind === "directory" && /^P#/i.test(n3)) yield { handle: h3, path: `${name}/${n2}/${n3}` };
        }
      }
    }
  }

  async function readJson(dir, name) {
    try {
      const fh = await dir.getFileHandle(name);
      return JSON.parse(await (await fh.getFile()).text());
    } catch (e) { return null; }
  }

  /** One line in the job's "00_Agent Log.md" (shared with Dispatch, Recon, Scribe, …). Resolves
      to whether the line went in. The log is written back whole with the line added, so a log
      that is there but cannot be read just now is left as it is, and the line is not written.
      A read that fails is tried once more, whatever went wrong. A new log is started only where
      the second look finds none, and not over a file that turns out to hold something after
      all; a log that is there and empty (or holds only white space) gets its heading. What
      another program writes to the log between Ledger's last look and its own write is still
      replaced. (Up to and including build 2026.12.23-1 any failed read counted as no log yet,
      and the line could then replace every agent's lines.) */
  async function agentLog(dir, text) {
    try {
      let prior = null, none = false;
      for (let again = 0; prior === null; again++) {
        try { prior = await (await (await dir.getFileHandle("00_Agent Log.md")).getFile()).text(); }
        catch (e) {
          if (!again) continue;                              // look once more, whatever went wrong
          if (!(e && e.name === "NotFoundError")) throw e;   // it is there and cannot be read: leave it
          none = true; prior = "";
        }
      }
      if (!prior.trim()) prior = "# Agent log\r\n\r\n";    // no log yet, or an empty one: it begins with its heading
      const d = new Date();
      const p2 = n => String(n).padStart(2, "0");
      const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
      const line = `- ${stamp} \u00b7 **Ledger** \u00b7 ${text}\r\n`;
      const fh = await dir.getFileHandle("00_Agent Log.md", { create: true });
      if (none && (await fh.getFile()).size) throw new Error("the agent log is there after all");
      const w = await fh.createWritable();
      await w.write(prior + (prior.endsWith("\n") ? "" : "\r\n") + line);
      await w.close();
      return true;
    } catch (e) { console.warn("Ledger: could not read or write the agent log", e); return false; }
  }

  /** Stamps job.json: when Ledger logged the job, and under which tracker record
      (pipeline.trackerWO), so the Crew's status check can confirm it's the job's own P#. */
  async function markLogged(dir, job, at, woNumber) {
    try {
      job.pipeline = { ...(job.pipeline || {}), trackerLogged: at, ...(woNumber ? { trackerWO: woNumber } : {}) };
      const fh = await dir.getFileHandle("job.json");
      const w = await fh.createWritable();
      await w.write(JSON.stringify(job, null, 2));
      await w.close();
    } catch (e) { console.warn("Inbox: could not stamp job.json", e); }
  }

  /* ---------- re-sent work orders already noted as not applied ----------
     A re-sent work order that a locked tax year keeps out of your record gets one line in the
     job's agent log (see applyJob). What remembers that the line is in is this list, kept in
     this browser: the Project # and the PDF's hash of each, the newest 200. It is not part of
     the books and does not sync. job.json's stamp cannot be what remembers it, because the stamp
     may not go in: while job.json could not be written (another program had it open, it was
     read-only), the log got the line again at every scan (builds 2026.12.21-1 to 2026.12.23-1).
     Where the browser will not keep the list, it holds until the app is closed or reloaded. */
  const NOTED_KEY = "anstett_ledger_noted";
  const notedNow = new Set();
  const notedList = () => { try { const v = JSON.parse(localStorage.getItem(NOTED_KEY)); return Array.isArray(v) ? v : []; } catch (e) { return []; } };
  const wasNoted = k => notedNow.has(k) || notedList().includes(k);
  function noteIt(k) {
    notedNow.add(k);
    try { localStorage.setItem(NOTED_KEY, JSON.stringify(notedList().filter(x => x !== k).concat(k).slice(-200))); } catch (e) { /* full, or not allowed: this session only */ }
  }

  /* ---------- record helpers ---------- */
  /** "99001", "P#99001", 99001 → "99001"; "" when there is no number. */
  const pnOf = v => (String(v ?? "").match(/\d+/) || [""])[0];
  /** The P# in a job-folder path: "CY26/Complete/P#99002_Supplement for P#99003" → "99002". */
  const folderPN = p => { const m = /^P#\s*(\d+)/i.exec(String(p || "").split("/").pop()); return m ? m[1] : ""; };

  /** The tracker record for this work order: same project number, nothing else.
      Never by claim number: FCGA opens a new P# for every assignment, including a
      supplement or a third report on the same claim, and each is its own work order.
      (Before 2026-09-29 a claim-number match filed one job onto another job's record.)
      When several records carry the number (a "- Supplemental" entered under the job's own
      Project #, a job that got in twice), the folder goes with the job's own record, not with
      whichever comes first in the list. These tests in turn, each one only settling what the one
      before it left level:
        1. numbered as the plain P# ("P#99001", however it is typed): what job.json calls the job;
        2. already tied to a job folder by Ledger;
        3. and not to another P#'s folder (a link left on a record that was renumbered since);
        4. numbered exactly "P#99001", the one form the Crew's status check accepts in
           pipeline.trackerWO;
        5. entered first.
      (Until build 2026.12.23-1 the first in the list won, as a rule the newest: a supplemental added
      later took over the job's folder, its PDF, FCGA's revisions and the stamp.) */
  function findExisting(wo) {
    const pn = pnOf(wo.projectNumber);
    if (!pn) return null;
    let pool = Store.all("workOrder").filter(w => pnOf(w.projectNumber) === pn);
    if (pool.length < 2) return pool[0] || null;
    const elsewhere = w => { const f = folderPN(w.jobFolder); return !!f && f !== pn; };
    for (const own of [w => Store.plainNumber(w.woNumber) === pn, w => !!(w.intakeKey || w.jobFolder), w => !elsewhere(w), w => w.woNumber === `P#${pn}`]) {
      const some = pool.filter(own);
      if (some.length) pool = some;
    }
    // (by when it was entered, then by id: the same pick on every device, whatever the order of its list)
    return pool.reduce((a, b) => {
      const ta = a.createdAt || "", tb = b.createdAt || "";
      return tb < ta || (tb === ta && String(b.id) < String(a.id)) ? b : a;
    });
  }

  /** job.json says this job is logged under another record than rec, the one its folder goes
      with: a second work order entered under the job's own Project # had taken the folder over
      (see findExisting). Returns the name in the stamp and whether another record under this P#
      carries it, or null where the stamp is to be left as it is.
      The stamp is put right only where the Crew's status check already has something to report
      for this job (the stamp reads something other than P#<n>), so that can never add a line to
      its report. The line goes when rec is numbered exactly P#<n>; when it is not, but the stamp
      names another record under this P#, the line names the right record from then on. A stamp
      that already reads P#<n>, a job logged before the stamp named a record, and a record you
      renamed to anything but exactly P#<n>, with no other one under its old name, are all left
      alone. */
  function strayStamp(job, rec, pn) {
    const p = job.pipeline || {}, under = p.trackerLogged && p.trackerWO;
    if (!under || !rec.woNumber || under === rec.woNumber || under === `P#${pn}`) return null;
    const other = Store.all("workOrder").some(w => w.id !== rec.id && pnOf(w.projectNumber) === pn && w.woNumber === under);
    return other || rec.woNumber === `P#${pn}` ? { under, other } : null;
  }

  /** Names rec in job.json as the record this job is logged under, and leaves the day it was
      logged as it is. It stamps the copy on disk now, not the one read when the scan began (the
      Crew writes job.json too), and only while that still names `under`. True when it took:
      nothing is said, in the app or in the job's log, until job.json reads back with the new
      name, or a file that cannot be written would get a log line at every scan. */
  async function nameRecord(dir, rec, under) {
    const job = await readJson(dir, "job.json"), p = job && job.pipeline;
    if (!p || !p.trackerLogged || p.trackerWO !== under) return false;
    await markLogged(dir, job, p.trackerLogged, rec.woNumber);
    const after = await readJson(dir, "job.json");
    return !!(after && after.pipeline && after.pipeline.trackerWO === rec.woNumber);
  }

  /** P# → when its work order was deleted in the app, on any device (deletion marks sync, and so
      does the audit trail — which is trimmed as it grows, so both are read). */
  const deletedJobs = () => Store.cached("deletedJobs", () => {
    const out = new Map();
    const note = (pn, at) => { if (pn && !(out.get(pn) >= at)) out.set(pn, at); };
    for (const t of Store.state.tombstones || []) if (t.type === "workOrder" && t.projectNumber) note(pnOf(t.projectNumber), t.at);
    for (const a of Store.state.auditLog || []) {
      if (a.action !== "deleted" || a.recordType !== "workOrder") continue;
      const c = (a.changes || []).find(x => x.field === "projectNumber");
      // (deletions noted by earlier builds have only the label: "P#10001", "P#10001 - Supplemental")
      const lead = /^\s*P\s*#?\s*(\d+)/i.exec(a.recordLabel || "");
      note(c ? pnOf(c.from) : lead ? lead[1] : Store.plainNumber(a.recordLabel), a.at);
    }
    return out;
  });

  /** The FCGA revisions this record hasn't had yet. Each lists what changed from the version before
      it, so when two came in since the last look, both count. (Only the last one used to: a fee
      raised in the first and a phone number fixed in the second left the old fee.) */
  function unseenRevisions(job, w) {
    const revs = job.revisions || [];
    if (!w.intakeKey) return revs;   // entered by hand, and only now meeting its folder
    const had = (Store.state.auditLog || []).find(a => a.recordType === "workOrder" && a.recordId === w.id &&
      (a.action === "created" || (a.changes || []).some(c => c.field === "intakeKey" && c.to === w.intakeKey)));
    const since = Date.parse((had && had.at) || w.createdAt || "");
    const later = revs.filter(r => Date.parse(r.at) > since);
    return later.length ? later : revs.slice(-1);
  }
  /** Those revisions as one change per field: every value it had on the way, and what it is now. */
  function revisedFields(job, w) {
    const out = new Map();
    for (const rev of unseenRevisions(job, w)) for (const c of rev.changes || []) {
      if (!FIELDS.includes(c.field)) continue;
      const f = out.get(c.field) || { field: c.field, olds: [] };
      f.olds.push(c.old);
      f.now = c.new;
      out.set(c.field, f);
    }
    return [...out.values()];
  }

  /** Something Ledger couldn't take: listed in Settings for as long as it's so, and said once per
      session (every time on "Check now"). */
  function warnOnce(where, r) {
    problems.push(r);
    const k = `${where}|${r.text}`;
    if (warned.has(k) && !loud) return null;
    warned.add(k);
    return r;
  }

  /** Field names as the work-order form shows them, for messages. */
  const labels = keys => keys.map(k => (SCHEMA.fields.workOrder.find(f => f.key === k) || { label: k }).label).join(", ");

  const blank = v => v === undefined || v === null || v === "";
  const same = (a, b) => (blank(a) && blank(b)) || String(a) === String(b);

  /** Drops repeated Ledger lines ("FCGA revision …") from a record's Internal Notes,
      keeping the first of each. Your own lines are never touched. null = nothing to do. */
  function tidyNotes(notes) {
    if (!notes) return null;
    const seen = new Set(), out = [];
    for (const line of String(notes).split("\n")) {
      if (/^FCGA revision /.test(line)) { if (seen.has(line)) continue; seen.add(line); }
      out.push(line);
    }
    const tidy = out.join("\n");
    return tidy === notes ? null : tidy;
  }

  function pickPE(wo) {
    if (wo.peNumber) return wo.peNumber;
    const pes = (Store.state.settings.peNumbers || []).filter(p => p.number);
    const byState = pes.find(p => p.state && p.state.toUpperCase() === wo.workState);
    return byState ? byState.number : (pes.length === 1 ? pes[0].number : "");
  }

  /** Attaches the job's work-order PDF to its record. Returns "attached", "moved from P#…"
      when the PDF had been filed under another P# (the old claim-number mix-up), or false. */
  async function attachPdf(dir, job, workOrder) {
    const name = job.source && job.source.pdf;
    if (!name) return false;
    const already = Store.all("receipt").some(r => r.workOrderId === workOrder.id && r.reference === name);
    if (already) return false;
    const pn = pnOf(workOrder.projectNumber);
    // This job's own copy, left behind when its record was deleted: take it back rather than store it twice.
    const left = Store.all("receipt").find(r => r.reference === name && r.workOrderId && !Store.get("workOrder", r.workOrderId) &&
      /\(filed by intake/.test(r.notes || "") && pnOf(r.notes) === pn);
    if (left && Store.canUpdate("receipt", left, { workOrderId: workOrder.id }) && Store.update("receipt", left.id, { workOrderId: workOrder.id })) return "attached";
    // This PDF already filed by Ledger under a different P#? Move that receipt here.
    const misfiled = Store.all("receipt").find(r => r.reference === name && r.workOrderId !== workOrder.id &&
      /\(filed by intake\)/.test(r.notes || "") && (() => {
        const other = Store.get("workOrder", r.workOrderId);
        return other && pnOf(other.projectNumber) !== pn;
      })());
    if (misfiled) {
      const from = Store.get("workOrder", misfiled.workOrderId).woNumber || "another job";
      const moved = Store.update("receipt", misfiled.id, {
        workOrderId: workOrder.id,
        date: workOrder.dateAssigned || misfiled.date,
        notes: `Work order PDF for ${workOrder.woNumber || workOrder.projectNumber || "job"} (filed by intake; moved from ${from}, where it had been filed by mistake).`,
      });
      if (moved) return `moved from ${from}`;
    }
    try {
      const file = await (await dir.getFileHandle(name)).getFile();
      const dataUrl = await Store.Attachments.fileToDataUrl(file);
      const attId = U.uid("att");
      await Store.Attachments.put({ id: attId, name, type: file.type || "application/pdf", dataUrl });
      // (a December job filed after its year was locked: the PDF is dated the day it came in)
      const day = workOrder.dateAssigned || "";
      const rec = Store.add("receipt", {
        date: day && !Store.isYearLocked(U.yearOf(day)) ? day : U.todayISO(),
        vendor: "FCG Associates (FCGA)",
        amount: null, status: "Attached",
        reference: name,
        workOrderId: workOrder.id,
        attachmentId: attId, attachmentName: name,
        notes: `Work order PDF for ${workOrder.woNumber || workOrder.projectNumber || "job"} (filed by intake).`,
      });
      if (!rec) await Store.Attachments.delete(attId).catch(() => {});   // refused: don't keep a file nothing points to
      return rec ? "attached" : false;
    } catch (e) {
      console.warn("Inbox: could not attach", name, e);
      return false;
    }
  }

  /** One job folder → tracker. Returns a result line or null when nothing changed. */
  async function applyJob(dir, path, job) {
    const wo = job.workOrder || {};
    const key = job.source && job.source.pdfSha256;
    if (!key || !wo.projectNumber) return null;
    const existing = findExisting(wo), pn = pnOf(wo.projectNumber);
    const now = U.nowISO();
    const stamp = U.fmtDate ? U.fmtDate(U.todayISO()) : U.todayISO();
    /* Changes to a record made here on Ledger's own account are "background" ones: they count as
       just newer than the copy they were made from, not as made now. An edit typed on the phone and
       not yet here still wins when the two meet, and the next scan applies Ledger's part again. */
    const background = { background: true };

    // Repair: the record is tied to another P#'s job folder. The old claim-number match did
    // that (it filed one job onto another's record and then flipped the record between the two
    // folders on every scan), and so does giving a record Ledger had tied another job's Project #.
    // Point it at its own folder, keep its fields as they are, and don't re-run a revision it
    // already had.
    if (existing && existing.jobFolder && folderPN(existing.jobFolder) && folderPN(existing.jobFolder) !== pnOf(wo.projectNumber)) {
      const wrong = existing.jobFolder;
      const patch = { intakeKey: key, jobFolder: path };
      const notes = tidyNotes(existing.internalNotes);
      if (notes !== null) patch.internalNotes = notes;
      if (!Store.canUpdate("workOrder", existing, patch) || !Store.update("workOrder", existing.id, patch, background))
        return warnOnce(path, { kind: "error", label: existing.woNumber, text: "its tax year is locked, so it could not be re-linked to its own job folder" });
      await markLogged(dir, job, now, existing.woNumber);
      await agentLog(dir, `re-linked ${existing.woNumber} to its own job folder (it had been tied to P#${folderPN(wrong)}'s folder)`);
      return { kind: "fixed", label: existing.woNumber, text: `re-linked to its own job folder (was P#${folderPN(wrong)}'s)` };
    }

    if (existing && existing.intakeKey === key) {
      // Same PDF as last time. Keep the folder link current when Patti has moved the job,
      // and clear repeated Ledger lines out of Internal Notes.
      const patch = {};
      if (existing.jobFolder !== path) patch.jobFolder = path;
      const notes = tidyNotes(existing.internalNotes);
      if (notes !== null) patch.internalNotes = notes;
      if (Object.keys(patch).length && Store.canUpdate("workOrder", existing, patch)) Store.update("workOrder", existing.id, patch, background);
      if (!(job.pipeline && job.pipeline.trackerLogged)) await markLogged(dir, job, now, existing.woNumber);
      else {
        // job.json names another record as this job's: name this one, once, and say so (see strayStamp)
        const stray = strayStamp(job, existing, pn);
        if (stray && await nameRecord(dir, existing, stray.under)) {
          await agentLog(dir, `named ${existing.woNumber} in job.json as this job's Tax App record (it said ${stray.under}${stray.other ? ", a second work order under the same Project #" : ""})`);
          // (with no other record under that name, the folder may never have left this one: a stamp from before you renamed it)
          return { kind: "fixed", label: existing.woNumber, text: stray.other ? `its job folder is filed under it again (job.json said ${stray.under})` : `job.json now names it as this job's record (it said ${stray.under})` };
        }
      }
      return null;
    }

    if (!existing) {
      // It was in the tracker, and was deleted there: leave it out. (It used to be back within
      // minutes, as a new job.) Work FCGA has re-sent since then comes in.
      const gone = deletedJobs().get(pn);
      const resent = gone && (job.revisions || []).some(r => Date.parse(r.at) > Date.parse(gone));
      if (gone && !resent && !wanted.has(pn) && job.pipeline && job.pipeline.trackerLogged) {
        leftOut.push({ pn, label: wo.woNumber || `P#${pn}`, who: wo.insuredName || "", at: gone });
        return null;
      }
      const vals = {};
      for (const f of FIELDS) if (!blank(wo[f])) vals[f] = wo[f];
      const s = Store.state.settings;
      Object.assign(vals, {
        status: "New",
        clientId: ImportWO.fcgaClient().id,
        fieldEngineer: wo.fieldEngineer || s.engineerName || "",
        peNumber: pickPE(wo),
        coaNumber: wo.coaNumber || s.coaNumber || "",
        officeState: s.officeState || "",
        fieldWorkPct: s.defaultFieldWorkPct ?? 50,
        intakeKey: key,
        jobFolder: path,
        internalNotes: `Filed automatically from the FCGA email on ${stamp}. Job folder: Work Orders/${path}`,
      });
      const rec = Store.canAdd("workOrder", vals) && Store.add("workOrder", vals);
      if (!rec) return warnOnce(path, { kind: "error", label: vals.woNumber, text: "its tax year is locked, so it was not added. Unlock the year on the Taxes page, then press Check now" });
      wanted.delete(pn);
      const pdf = await attachPdf(dir, job, rec);
      await markLogged(dir, job, now, rec.woNumber);
      await agentLog(dir, `added ${rec.woNumber} to the Tax App (status New, ${
        pdf && pdf.startsWith("moved") ? `work-order PDF ${pdf}, where it had been filed by mistake` : pdf ? "work-order PDF attached" : "work-order PDF not attached"})`);
      return { kind: "new", label: rec.woNumber, text: `${rec.insuredName || ""} — ${rec.lossLocation || ""}${gone ? " (you had deleted this job)" : ""}` };
    }

    // existing record: apply what FCGA has revised where the record still matches the old value
    const patch = {}, applied = [], kept = [];
    for (const f of revisedFields(job, existing)) {
      const cur = existing[f.field];
      if (same(cur, f.now)) continue;
      if (blank(cur) || f.olds.some(old => same(cur, old))) { patch[f.field] = f.now; applied.push(f.field); }
      else kept.push(`${f.field}: FCGA now says "${f.now}", your record has "${cur}" (left as is)`);
    }
    const lines = [];
    if (applied.length) lines.push(`FCGA revision applied ${stamp}: ${applied.join(", ")}.`);
    if (kept.length) lines.push(`FCGA revision ${stamp} — check: ${kept.join("; ")}.`);
    if (lines.length) patch.internalNotes = [existing.internalNotes, ...lines].filter(Boolean).join("\n");
    Object.assign(patch, { intakeKey: key, jobFolder: path });
    if (!Store.canUpdate("workOrder", existing, patch) || !Store.update("workOrder", existing.id, patch, background)) {
      // Refused: its tax year is locked. Never announced as applied. The job's log gets one line
      // saying so for each re-sent PDF: when it is first seen (job.json has no trackerLogged),
      // and then job.json gets its stamp; or when job.json still names another record of this
      // job and takes the right name (see strayStamp).
      // In the first case the line and the stamp go into two files, and either may refuse the
      // write. The line comes first and the stamp only once the line is in, so a log that cannot
      // be written just now gets its line at a later scan. While job.json has no stamp, it is
      // the list in this browser that keeps the line from going in twice (see wasNoted): a
      // job.json that cannot be written is tried again at every scan, without another line.
      // Once the stamp is in, the stamp does. The stamp goes in only where job.json still reads
      // as this scan read it: writing the log takes a moment and the Crew writes job.json too,
      // so one that has changed by then is left for the next scan. (A change made in the instant
      // between that second look and Ledger's own write is still overwritten, as before.) The
      // notice in the app waits for neither file.
      const what = applied.join(", ") || "the work order";
      const said = `did not apply the FCGA revision to ${existing.woNumber} (${what}): its tax year is locked in the Tax App`;
      const stray = strayStamp(job, existing, pn);
      if (!(job.pipeline && job.pipeline.trackerLogged)) {
        const resend = `${pn}|${key}`;   // this job's P# and this PDF's hash
        if (!wasNoted(resend) && await agentLog(dir, said)) noteIt(resend);
        if (wasNoted(resend) && JSON.stringify(await readJson(dir, "job.json")) === JSON.stringify(job)) await markLogged(dir, job, now, existing.woNumber);
      } else if (stray && await nameRecord(dir, existing, stray.under)) {
        await agentLog(dir, `${said} (job.json said ${stray.under})`);
      }
      return warnOnce(path, { kind: "error", label: existing.woNumber, text: `FCGA changed ${labels(applied) || "the work order"}, but this job's tax year is locked, so your record was not changed. Unlock the year on the Taxes page, then press Check now` });
    }
    const attached = await attachPdf(dir, job, existing);
    await markLogged(dir, job, now, existing.woNumber);
    if (!applied.length && !kept.length && !attached) return null;
    await agentLog(dir, [
      applied.length ? `applied the FCGA revision to ${existing.woNumber}: ${applied.join(", ")}` : "",
      kept.length ? `left ${kept.length} revised field(s) for your review (you had edited them): ${kept.map(k => k.split(":")[0]).join(", ")}` : "",
      attached && !applied.length && !kept.length ? `attached the new work-order PDF to ${existing.woNumber}` : "",
    ].filter(Boolean).join("; "));
    return {
      kind: kept.length ? "check" : "revised",
      label: existing.woNumber,
      text: applied.length || kept.length
        ? [applied.length ? `FCGA changed ${labels(applied)}, and your record is updated` : "",
          kept.length ? `${labels(kept.map(k => k.split(":")[0]))} left as you had it. FCGA's version is in the job's internal notes` : ""].filter(Boolean).join(". ")
        : "new work-order PDF attached",
    };
  }

  /* ---------- expenses the Crew files in CYxx\Receipts ---------- */
  // Work Orders\CYxx\Receipts (this year and last, like the job folders)
  async function* receiptDirs(dir) {
    const yy = new Date().getFullYear() % 100;
    for await (const [name, h] of dir.entries()) {
      const m = /^CY(\d{2})$/i.exec(name);
      if (h.kind !== "directory" || !m || Number(m[1]) < yy - 1) continue;
      for await (const [n2, h2] of h.entries()) {
        if (h2.kind === "directory" && /^receipts$/i.test(n2)) yield { handle: h2, path: `${name}/${n2}` };
      }
    }
  }



  /** Writes "ledger": { loggedAt, expenseId | billId } into the Crew's file, so it is never read again. */
  async function stampFile(dir, name, data, at, ids) {
    try {
      const fh = await dir.getFileHandle(name);
      const w = await fh.createWritable();
      await w.write(JSON.stringify({ ...data, ledger: { loggedAt: at, ...ids } }, null, 2));
      await w.close();
    } catch (e) { console.warn("Ledger: could not stamp", name, e); }
  }
  const stampExpense = (dir, name, data, at, expenseId) => stampFile(dir, name, data, at, { expenseId });

  /** One .expense.json → one expense. Returns a result line or null when nothing changed. */
  async function applyExpense(dir, path, name, data) {
    const where = `${path}/${name}`;
    if (!data || typeof data !== "object" || !String(data.schema || "").startsWith("ledger-expense/")) {
      return warnOnce(where, { kind: "check", label: name, text: "not a Ledger expense file (no \"schema\": \"ledger-expense/1\") — left alone" });
    }
    const exp = data.expense || {};
    const key = String(data.intakeKey || `file:${where}`);
    const now = U.nowISO();

    // Logged before, but the stamp didn't stick: stamp it now and add nothing.
    const existing = Store.all("expense").find(e => e.intakeKey === key);
    if (existing) { await stampExpense(dir, name, data, now, existing.id); return null; }

    // What the expense form would refuse, Ledger refuses too.
    const amount = Number(exp.amount);
    const fix = [];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(exp.date || ""))) fix.push("date (YYYY-MM-DD)");
    if (blank(exp.vendor)) fix.push("vendor");
    if (!(amount > 0)) fix.push("amount");
    if (!SCHEMA.expenseCategoryNames.includes(exp.category)) fix.push(`category "${exp.category || ""}" (use one of the app's categories)`);
    if (!blank(exp.paymentMethod) && !SCHEMA.paymentMethods.includes(exp.paymentMethod)) fix.push(`payment method "${exp.paymentMethod}"`);
    if (!blank(exp.receiptStatus) && !SCHEMA.receiptStatuses.some(s => s.value === exp.receiptStatus)) fix.push(`receipt status "${exp.receiptStatus}"`);
    const pct = Number(exp.businessUsePct);
    if (!blank(exp.businessUsePct) && !(pct >= 0 && pct <= 100)) fix.push(`business-use % "${exp.businessUsePct}" (0–100)`);
    if (fix.length) return warnOnce(where, { kind: "check", label: name, text: `not logged — fix ${fix.join(", ")}` });
    if (!Store.canAdd("expense", { date: exp.date })) return warnOnce(where, { kind: "error", label: name, text: `tax year ${U.yearOf(exp.date)} is locked — not added` });

    // A named receipt must be in the same folder; until it is, the expense waits.
    let file = null;
    if (!blank(data.receipt)) {
      try { file = await (await dir.getFileHandle(String(data.receipt))).getFile(); }
      catch (e) { return warnOnce(where, { kind: "check", label: name, text: `waiting for its receipt, ${data.receipt}, in ${path}` }); }
    }

    // The defaults the expense form fills in (deductible, 100% business use, receipt Missing), then the file's values.
    const vals = {};
    for (const f of SCHEMA.fields.expense) {
      if (f.key.startsWith("_") || f.default === undefined) continue;
      vals[f.key] = typeof f.default === "function" ? f.default() : f.default;
    }
    for (const f of EXPENSE_FIELDS) if (!blank(exp[f])) vals[f] = exp[f];
    vals.amount = U.round2(amount);
    if (!blank(exp.businessUsePct)) vals.businessUsePct = pct;

    let linked = "";
    if (!blank(data.projectNumber)) {
      const pn = pnOf(data.projectNumber);
      const wo = pn ? findExisting({ projectNumber: pn }) : null;
      if (wo) {
        vals.workOrderId = wo.id;
        if (wo.clientId) vals.clientId = wo.clientId;
        linked = ` · linked to ${wo.woNumber || `P#${pn}`}`;
      } else if (pn) {
        linked = ` · P#${pn} isn't in the tracker, so it isn't linked`;
        vals.notes = [vals.notes, `Filed for P#${pn}, which wasn't in the tracker.`].filter(Boolean).join("\n");   // so it isn't lost with the notice
      }
    }

    if (file) {
      const dataUrl = await Store.Attachments.fileToDataUrl(file);
      const attId = U.uid("att");
      await Store.Attachments.put({ id: attId, name: file.name, type: file.type || "application/pdf", dataUrl });
      vals.attachmentId = attId;
      vals.attachmentName = file.name;
      if (!vals.receiptStatus || vals.receiptStatus === "Missing" || vals.receiptStatus === "Referenced") vals.receiptStatus = "Attached";
      if (blank(vals.receiptRef)) vals.receiptRef = `Work Orders/${path}/${file.name}`;
    }
    vals.intakeKey = key;
    vals.intakeFile = `Work Orders/${where}`;

    // Reading the receipt takes a moment: look again right before adding, so an expense another
    // pass logged meanwhile isn't added a second time.
    const already = Store.all("expense").find(e => e.intakeKey === key);
    if (already) {
      if (vals.attachmentId) await Store.Attachments.delete(vals.attachmentId).catch(() => {});
      await stampExpense(dir, name, data, now, already.id);
      return null;
    }
    const rec = Store.add("expense", vals);
    if (!rec) {
      if (vals.attachmentId) await Store.Attachments.delete(vals.attachmentId).catch(() => {});
      return warnOnce(where, { kind: "error", label: name, text: `tax year ${U.yearOf(vals.date)} is locked — not added` });
    }
    await stampExpense(dir, name, data, now, rec.id);
    return {
      kind: "expense",
      label: `${rec.vendor} ${U.money(rec.amount)}`,
      text: `${rec.category}${rec.attachmentId ? " · receipt attached" : " · no receipt yet"}${linked}`,
    };
  }

  /** One .office.json → one bill in the Home Office section's utility-bill log (never an expense).
      Returns a result line or null when nothing changed. */
  async function applyOfficeBill(dir, path, name, data) {
    const where = `${path}/${name}`;
    if (!data || typeof data !== "object" || !String(data.schema || "").startsWith("ledger-office-bill/")) {
      return warnOnce(where, { kind: "check", label: name, text: "not a Ledger utility-bill file (no \"schema\": \"ledger-office-bill/1\") — left alone" });
    }
    const bill = data.bill || {};
    const key = String(data.intakeKey || `file:${where}`);
    const now = U.nowISO();

    // Logged before, but the stamp didn't stick: stamp it now and add nothing.
    const existing = Store.all("officeBill").find(b => b.intakeKey === key);
    if (existing) { await stampFile(dir, name, data, now, { billId: existing.id }); return null; }

    const amount = Number(bill.amount);
    const fix = [];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(bill.date || ""))) fix.push("date (YYYY-MM-DD)");
    if (blank(bill.utility)) fix.push("utility");
    if (!(amount > 0)) fix.push("amount");
    if (!SCHEMA.utilityServices.includes(bill.service)) fix.push(`service "${bill.service || ""}" (one of ${SCHEMA.utilityServices.join(", ")})`);
    if (!blank(bill.billMonth) && !/^\d{4}-\d{2}$/.test(String(bill.billMonth))) fix.push(`bill month "${bill.billMonth}" (YYYY-MM)`);
    if (!blank(bill.dueDate) && !/^\d{4}-\d{2}-\d{2}$/.test(String(bill.dueDate))) fix.push(`due date "${bill.dueDate}" (YYYY-MM-DD)`);
    if (!blank(bill.receiptStatus) && !SCHEMA.receiptStatuses.some(s => s.value === bill.receiptStatus)) fix.push(`receipt status "${bill.receiptStatus}"`);
    if (fix.length) return warnOnce(where, { kind: "check", label: name, text: `not logged — fix ${fix.join(", ")}` });
    if (!Store.canAdd("officeBill", { date: bill.date })) return warnOnce(where, { kind: "error", label: name, text: `tax year ${U.yearOf(bill.date)} is locked — not added` });

    // A named bill copy must be in the same folder; until it is, the bill waits.
    let file = null;
    if (!blank(data.receipt)) {
      try { file = await (await dir.getFileHandle(String(data.receipt))).getFile(); }
      catch (e) { return warnOnce(where, { kind: "check", label: name, text: `waiting for its bill copy, ${data.receipt}, in ${path}` }); }
    }

    const vals = {};
    for (const f of SCHEMA.fields.officeBill) {
      if (f.key.startsWith("_") || f.default === undefined) continue;
      vals[f.key] = typeof f.default === "function" ? f.default() : f.default;
    }
    for (const f of BILL_FIELDS) if (!blank(bill[f])) vals[f] = bill[f];
    vals.amount = U.round2(amount);

    if (file) {
      const dataUrl = await Store.Attachments.fileToDataUrl(file);
      const attId = U.uid("att");
      await Store.Attachments.put({ id: attId, name: file.name, type: file.type || "application/pdf", dataUrl });
      vals.attachmentId = attId;
      vals.attachmentName = file.name;
      if (!vals.receiptStatus || vals.receiptStatus === "Missing" || vals.receiptStatus === "Referenced") vals.receiptStatus = "Attached";
      if (blank(vals.receiptRef)) vals.receiptRef = `Work Orders/${path}/${file.name}`;
    }
    vals.intakeKey = key;
    vals.intakeFile = `Work Orders/${where}`;

    // Reading the bill copy takes a moment: look again right before adding (as for expenses).
    const already = Store.all("officeBill").find(b => b.intakeKey === key);
    if (already) {
      if (vals.attachmentId) await Store.Attachments.delete(vals.attachmentId).catch(() => {});
      await stampFile(dir, name, data, now, { billId: already.id });
      return null;
    }
    const rec = Store.add("officeBill", vals);
    if (!rec) {
      if (vals.attachmentId) await Store.Attachments.delete(vals.attachmentId).catch(() => {});
      return warnOnce(where, { kind: "error", label: name, text: `tax year ${U.yearOf(vals.date)} is locked — not added` });
    }
    await stampFile(dir, name, data, now, { billId: rec.id });
    return {
      kind: "bill",
      label: `${rec.utility} ${U.money(rec.amount)}`,
      text: `Home Office · ${rec.service}${rec.attachmentId ? " · bill attached" : " · no bill copy yet"}`,
    };
  }

  /** Every unstamped .expense.json in the Receipts folders, and every unstamped .office.json in
      their Home Office folders → result lines. */
  async function scanReceipts(rootDir) {
    const out = [];
    for await (const { handle, path } of receiptDirs(rootDir)) {
      for await (const [n2, h2] of handle.entries()) {
        if (h2.kind !== "directory" || !/^home office$/i.test(n2)) continue;
        for await (const [name, fh] of h2.entries()) {
          if (fh.kind !== "file" || !/\.office\.json$/i.test(name)) continue;
          let data;
          try { data = JSON.parse(await (await fh.getFile()).text()); }
          catch (e) {
            const r = warnOnce(`${path}/${n2}/${name}`, { kind: "check", label: name, text: "isn't readable JSON — left alone" });
            if (r) out.push(r);
            continue;
          }
          if (data && data.ledger && data.ledger.loggedAt) continue;   // logged already
          try {
            const r = await applyOfficeBill(h2, `${path}/${n2}`, name, data);
            if (r) out.push(r);
          } catch (e) {
            const r = warnOnce(`${path}/${n2}/${name}`, { kind: "error", label: name, text: e.message || String(e) });
            if (r) out.push(r);
          }
        }
      }
      for await (const [name, fh] of handle.entries()) {
        if (fh.kind !== "file" || !/\.expense\.json$/i.test(name)) continue;
        let data;
        try { data = JSON.parse(await (await fh.getFile()).text()); }
        catch (e) {
          const r = warnOnce(`${path}/${name}`, { kind: "check", label: name, text: "isn't readable JSON — left alone" });
          if (r) out.push(r);
          continue;
        }
        if (data && data.ledger && data.ledger.loggedAt) continue;   // logged already
        try {
          const r = await applyExpense(handle, path, name, data);
          if (r) out.push(r);
        } catch (e) {
          const r = warnOnce(`${path}/${name}`, { kind: "error", label: name, text: e.message || String(e) });
          if (r) out.push(r);
        }
      }
    }
    return out;
  }

  /* ---------- scan ----------
     One scan at a time. The window's focus and visibility events fire together, and the
     startup check can land on top of them: two scans side by side each found the same
     unstamped expense file before either had stamped it, and logged it twice (2026-10-20,
     two Turo expenses). So a scan asked for while one runs gets that one's result (a "Check
     now" runs right after it), and across windows of the app the browser's Web Locks let only
     one window scan the folders at a time — a window that finds the lock taken skips that
     round, and the stamps tell its next scan what's done. */
  function scan(opts = {}) {
    if (!supported()) return Promise.resolve(last);
    if (running) return opts.interactive ? running.catch(() => {}).then(() => scan(opts)) : running;
    lastScanAt = Date.now();
    running = withScanLock(!!opts.interactive, () => scanOnce(opts)).finally(() => { running = null; });
    return running;
  }

  /** Runs fn holding the "Ledger scan" lock shared by every window of the app. A background
      scan skips when another window holds it; "Check now" waits its turn. */
  function withScanLock(wait, fn) {
    if (!(navigator.locks && navigator.locks.request)) return fn();
    return navigator.locks.request("anstett-ledger-scan", wait ? {} : { ifAvailable: true },
      lock => (lock ? fn() : last));
  }

  /** Let a sync that's under way land first: what it brings in may already hold these jobs, or
      newer versions of them. (A scan that got ahead of it added a second copy of a job entered on
      the phone, and wrote over a status set there.) */
  async function afterSync(maxMs) {
    const until = Date.now() + maxMs;
    while (typeof Sync !== "undefined" && Sync.busy && Date.now() < until) await new Promise(r => setTimeout(r, 250));
  }

  async function scanOnce({ interactive = false } = {}) {
    if (!root) root = await loadRoot();
    if (!root) return last;
    let perm = await root.queryPermission({ mode: "readwrite" });
    if (perm !== "granted" && interactive) perm = await root.requestPermission({ mode: "readwrite" });
    if (perm !== "granted") {
      last = { at: U.nowISO(), imported: [], problems: [], leftOut: [], needsPermission: true };
      return last;
    }
    await afterSync(interactive ? 6000 : 15000);
    loud = interactive;
    problems = [];
    leftOut = [];
    const imported = [];
    try {
      const jobs = [], places = new Map();   // P# → the job folders that carry it
      for await (const { handle, path } of jobDirs(root)) {
        const job = await readJson(handle, "job.json");
        if (!job || !String(job.schema || "").startsWith("fcga-job/")) continue;
        jobs.push({ handle, path, job });
        const pn = pnOf((job.workOrder || {}).projectNumber);
        if (pn) places.set(pn, [...(places.get(pn) || []), path]);
      }
      for (const { handle, path, job } of jobs) {
        // A P# in two job folders would pull one record back and forth between them.
        // Leave it alone until there is one folder (Patti does the same), and say so once.
        const pn = pnOf((job.workOrder || {}).projectNumber);
        const where = places.get(pn) || [];
        if (where.length > 1) {
          const r = problems.some(p => p.pn === pn) ? null
            : warnOnce(`P#${pn}`, { kind: "check", pn, label: `P#${pn}`, text: `is in ${where.length} job folders (${where.join("; ")}); left alone until there is one` });
          if (r) imported.push(r);
          continue;
        }
        try {
          const r = await applyJob(handle, path, job);
          if (r) imported.push(r);
        } catch (e) {
          const r = warnOnce(path, { kind: "error", label: path, text: e.message || String(e) });
          if (r) imported.push(r);
        }
      }
      // expenses the Crew filed in CYxx\Receipts — a problem here never holds up the job folders
      try {
        imported.push(...await scanReceipts(root));
      } catch (e) {
        const r = warnOnce("Receipts", { kind: "error", label: "Receipts", text: e.message || String(e) });
        if (r) imported.push(r);
      }
      last = { at: U.nowISO(), imported, problems, leftOut, needsPermission: false };
      if (imported.length) {
        recent.unshift(...imported.filter(r => !problems.includes(r)).map(r => ({ ...r, at: last.at })));
        recent.length = Math.min(recent.length, 12);
        // what needs a look comes first, with the reason: its label alone said nothing
        const isTrouble = r => r.kind === "error" || r.kind === "check";
        const bad = imported.some(isTrouble);
        const head = U.sortBy(imported, r => (isTrouble(r) ? 0 : 1)).slice(0, bad ? 2 : 3)
          .map(r => (isTrouble(r) ? `${r.label}: ${U.truncate(r.text, 110)}` : `${r.label} (${r.kind})`));
        UI.toast(`📥 Ledger: ${head.join(bad ? " · " : ", ")}${imported.length > head.length ? ` +${imported.length - head.length} more` : ""}${problems.length ? " (listed in Settings → Ledger)" : ""}`,
          bad ? "error" : "success", bad ? 9000 : 7000);
        App.rerenderIfIdle();
        // new jobs get the IRS-mileage-or-expenses question at the next idle moment — a Tax App
        // matter only; job.json, the agent log and the P# matching above are untouched by it
        try { WO.noticeArrivals(); } catch (e) { console.warn("Ledger: travel question skipped", e); }
      } else if (interactive) {
        UI.toast("📥 Ledger checked the job and receipt folders — nothing new", "default", 2500);
      }
    } catch (e) {
      console.warn("Inbox scan failed:", e);
      last = { at: U.nowISO(), imported, problems, leftOut, error: e.message || String(e) };
      if (interactive) UI.toast("Inbox check failed: " + last.error, "error", 6000);
    }
    return last;
  }

  async function choose() {
    const h = await window.showDirectoryPicker({ id: "work-orders", mode: "readwrite" });
    if (!/work\s*orders/i.test(h.name)) {
      const ok = await UI.confirm("Is this the right folder?",
        `You picked <strong>${U.escapeHtml(h.name)}</strong>. The inbox expects your <strong>Work Orders</strong> folder (the one that holds CY26, CY25, …).`,
        { confirmLabel: "Use it anyway" });
      if (!ok) return last;
    }
    root = h;
    await saveRoot(h);
    return scan({ interactive: true });
  }

  /** A job that was deleted in the app, wanted back after all: add it again from its folder. */
  function addBack(pn) {
    wanted.add(String(pn));
    return scan({ interactive: true });
  }

  async function disconnect() {
    root = null;
    last = null;
    await clearRoot();
  }

  function init() {
    if (!supported()) return;
    const quiet = () => { if (Date.now() - lastScanAt > 60 * 1000) scan().catch(() => {}); };
    setTimeout(() => scan().then(r => {
      if (r && r.needsPermission) {
        UI.toast("📥 Ledger needs your OK to read the job folders — Settings → Ledger → Check now", "default", 7000);
      }
    }).catch(() => {}), 3500);
    window.addEventListener("focus", quiet);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") quiet(); });
    setInterval(() => { if (document.visibilityState !== "hidden") quiet(); }, 5 * 60 * 1000);
  }

  return {
    init, scan, choose, disconnect, supported, addBack,
    /** The other work orders that carry this one's Project #, as Ledger matches a folder to a record. */
    sameProject(r) {
      const pn = pnOf(r && r.projectNumber);
      return pn ? Store.all("workOrder").filter(w => w.id !== r.id && pnOf(w.projectNumber) === pn) : [];
    },
    /** The watched folder's name, or null when none is set on this computer. */
    async folderName() { if (!root) root = await loadRoot(); return root ? (root.name || "Work Orders") : null; },
    get last() { return last; },
    /** What Ledger brought in since the app was opened, newest first (up to 12). */
    get recent() { return recent; },
  };
})();
