/* =========================================================
   ui.js — shared components: toasts, modals, confirm dialogs,
   schema-driven forms, generic list views (table + mobile cards).
   ========================================================= */
"use strict";

const UI = (() => {

  /* ================= Toasts ================= */
  function toast(msg, kind = "default", ms = 2600) {
    const root = document.getElementById("toast-root");
    const el = document.createElement("div");
    el.className = "toast" + (kind === "error" ? " toast-error" : kind === "success" ? " toast-success" : "");
    el.textContent = msg;
    root.appendChild(el);
    setTimeout(() => { el.style.opacity = "0"; el.style.transition = "opacity .3s"; setTimeout(() => el.remove(), 320); }, ms);
  }

  /* ================= Modals (stackable) ================= */
  function modal({ title, body, footer, size = "", onClose }) {
    const root = document.getElementById("modal-root");
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";
    backdrop.innerHTML = `
      <div class="modal ${size ? "modal-" + size : ""}" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div class="modal-title"></div>
          <button class="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body"></div>
        ${footer !== null ? '<div class="modal-footer"></div>' : ""}
      </div>`;
    backdrop.querySelector(".modal-title").innerHTML = title;
    backdrop.querySelector(".modal-body").innerHTML = body || "";
    if (footer !== null && footer !== undefined) backdrop.querySelector(".modal-footer").innerHTML = footer;
    root.appendChild(backdrop);
    document.body.style.overflow = "hidden";

    let closed = false;
    const api = {
      el: backdrop,
      body: backdrop.querySelector(".modal-body"),
      footerEl: backdrop.querySelector(".modal-footer"),
      close() {
        if (closed) return;
        closed = true;
        backdrop.remove();
        // however it was closed, let go of the Escape listener — it used to stay on the
        // document unless Escape itself did the closing, holding on to every closed
        // dialog (and any receipt image shown in it) for as long as the app stayed open
        document.removeEventListener("keydown", escHandler);
        if (!root.children.length) document.body.style.overflow = "";
        if (onClose) onClose();
      },
    };
    const escHandler = e => { if (e.key === "Escape" && root.lastElementChild === backdrop) api.close(); };
    backdrop.querySelector(".modal-close").addEventListener("click", api.close);
    backdrop.addEventListener("mousedown", e => { if (e.target === backdrop) api.close(); });
    document.addEventListener("keydown", escHandler);
    return api;
  }

  /** Confirm dialog. opts: {danger, confirmLabel, requireText} → Promise<boolean> */
  function confirm(title, message, opts = {}) {
    return new Promise(resolve => {
      const needType = opts.requireText;
      const m = modal({
        title: U.escapeHtml(title),
        size: "sm",
        body: `<p style="margin:0 0 10px;font-size:14px;line-height:1.55">${message}</p>` +
          (needType ? `<div class="field"><label>Type <strong>${U.escapeHtml(needType)}</strong> to confirm</label><input type="text" id="cf-type" autocomplete="off"></div>` : ""),
        footer: `<button class="btn" id="cf-no">Cancel</button>
                 <button class="btn ${opts.danger ? "btn-danger" : "btn-primary"}" id="cf-yes" ${needType ? "disabled" : ""}>${U.escapeHtml(opts.confirmLabel || "Confirm")}</button>`,
        onClose: () => resolve(false),
      });
      if (needType) {
        m.body.querySelector("#cf-type").addEventListener("input", e => {
          m.footerEl.querySelector("#cf-yes").disabled = e.target.value.trim() !== needType;
        });
      }
      m.footerEl.querySelector("#cf-no").addEventListener("click", () => m.close());
      // resolve first: close() also runs onClose → resolve(false), which is then a no-op
      m.footerEl.querySelector("#cf-yes").addEventListener("click", () => { resolve(true); m.close(); });
    });
  }

  /* ================= Badges & small pieces ================= */
  const badge = (text, color = "slate") => `<span class="badge badge-${color}">${U.escapeHtml(text)}</span>`;
  const statusBadge = (list, value) => value ? badge(value, SCHEMA.statusColor(list, value)) : "";

  /** link: the key of a list preset the page registered (see Views.dashboard) — the tile
      then opens its page filtered to exactly the records it counts. */
  function statCard({ label, value, sub, color, onClickRoute, icon, link }) {
    const accent = color ? `<div class="stat-accent" style="background:var(--${color})"></div>` : "";
    return `<div class="stat-card ${onClickRoute ? "clickable" : ""}" ${onClickRoute ? `data-route="${onClickRoute}"${link ? ` data-link="${U.escapeHtml(link)}"` : ""} role="link" tabindex="0"` : ""}>
      ${accent}
      <div class="stat-label">${icon ? icon + " " : ""}${U.escapeHtml(label)}</div>
      <div class="stat-value">${value}</div>
      ${sub ? `<div class="stat-sub">${sub}</div>` : ""}
    </div>`;
  }

  function emptyState({ icon = "📭", title = "Nothing here yet", sub = "", actionLabel, actionId }) {
    return `<div class="empty-state">
      <div class="es-icon">${icon}</div>
      <div class="es-title">${U.escapeHtml(title)}</div>
      <div class="es-sub">${U.escapeHtml(sub)}</div>
      ${actionLabel ? `<button class="btn btn-primary" id="${actionId}">${U.escapeHtml(actionLabel)}</button>` : ""}
    </div>`;
  }

  function pageHeader(title, subtitle = "", actionsHtml = "") {
    return `<div class="page-header">
      <div><h1 class="page-title">${U.escapeHtml(title)}</h1>
      ${subtitle ? `<div class="page-subtitle">${subtitle}</div>` : ""}</div>
      <div class="page-actions">${actionsHtml}</div>
    </div>`;
  }

  /* ================= Detail grid ================= */
  function detailGrid(pairs) {
    return `<div class="detail-grid">${pairs.filter(p => p).map(([label, val]) => `
      <div class="detail-item">
        <div class="detail-label">${U.escapeHtml(label)}</div>
        <div class="detail-value ${val === "" || val == null || val === "—" ? "empty" : ""}">${val === "" || val == null ? "—" : val}</div>
      </div>`).join("")}</div>`;
  }

  /* ================= Schema-driven form builder ================= */
  /**
   * openForm(entityType, record, opts)
   * opts: { title, label, onSave(values, modalApi), presets, deleteFn, deleteNote }
   * Returns modal api. record=null → create mode.
   */
  function openForm(entityType, record, opts = {}) {
    const fields = SCHEMA.fields[entityType];
    const ent = SCHEMA.entities[entityType] || { label: opts.label || entityType };   // (label: what a form for something that isn't a record of its own is called)
    const isNew = !record;
    /* The record can change while its form is open: a sync brings in the phone's edit, Ledger
       applies an FCGA revision. The form starts from the record as it is now (not the copy a
       window was drawn with), and a save sends only what was changed here: everything else
       keeps the newest value (see newestValues). It used to write every box back, touched or
       not, over whatever had arrived meanwhile. */
    const stored = !isNew && SCHEMA.entities[entityType] ? Store.get(entityType, record.id) : null;
    if (stored) record = stored;
    const values = initValues(fields, record, opts.presets);
    const opened = { ...values };
    let pendingFile = null;

    const m = modal({
      title: `${ent.icon || ""} ${isNew ? "New" : "Edit"} ${U.escapeHtml(opts.title || ent.label)}`,
      size: fields.length > 14 ? "lg" : "",
      body: `<form class="form-grid" id="entity-form" novalidate></form>`,
      footer: `
        ${!isNew && opts.deleteFn ? `<button class="btn btn-danger btn-left" id="form-delete">Delete</button>` : ""}
        <button class="btn" id="form-cancel">Cancel</button>
        <button class="btn btn-primary" id="form-save">${isNew ? "Add" : "Save changes"}</button>`,
    });

    const form = m.body.querySelector("#entity-form");
    renderFields();

    function renderFields() {
      form.innerHTML = fields.map(f => fieldHtml(f, values)).join("");
      // wire inputs
      form.querySelectorAll("[data-key]").forEach(input => {
        const key = input.getAttribute("data-key");
        const f = fields.find(x => x.key === key);
        const evt = input.type === "checkbox" || input.tagName === "SELECT" || input.type === "file" ? "change" : "input";
        input.addEventListener(evt, () => {
          if (input.type === "checkbox") values[key] = input.checked;
          else if (input.type === "file") { pendingFile = input.files[0] || null; showFilePreview(input, pendingFile); return; }
          else if (f && f.type === "date") { const d = U.readDate(input); values[key] = d.problem ? "" : d.iso; }   // ("0202" on the way to 2026 is no year to go by)
          else values[key] = input.value;
          if (f && (f.type === "checkbox" || f.type === "select" || f.type === "usState" || f.type === "client" || f.type === "workorder")) {
            // re-render if any field (or action button) visibility depends on values
            if (fields.some(x => x.showIf || (x.actionBtn && x.actionBtn.showIf))) { snapshotAndRerender(); return; }
          }
          refreshDynamicHints();
        });
      });
      // per-field action buttons (e.g. "Calculate miles" on the mileage form)
      form.querySelectorAll("[data-field-action]").forEach(btn => {
        const f = fields.find(x => x.key === btn.getAttribute("data-field-action"));
        if (!f || !f.actionBtn || !f.actionBtn.onClick) return;
        btn.addEventListener("click", e => {
          e.preventDefault();
          snapshot();   // so the handler sees what's typed right now
          f.actionBtn.onClick({
            values, btn,
            setValue: (k, v) => {
              values[k] = v;
              const inp = form.querySelector(`[data-key="${k}"]`);
              if (inp && inp.type !== "checkbox" && inp.type !== "file") inp.value = v;
            },
            hint: text => {
              let h = btn.parentElement.querySelector(".action-hint");
              if (!h) { h = document.createElement("div"); h.className = "hint action-hint"; btn.insertAdjacentElement("afterend", h); }
              h.textContent = text;
            },
            // rebuild the form — needed when the value just set reveals another field
            // (showIf). Discards any inline hint(), so toast instead of hinting.
            rerender: () => snapshotAndRerender(),
          });
        });
      });
      // file pickers: buttons proxy to the hidden inputs (camera vs. file)
      form.querySelectorAll("[data-file-btn]").forEach(btn => {
        btn.addEventListener("click", e => {
          e.preventDefault();
          const input = form.querySelector(`#${CSS.escape(btn.getAttribute("data-file-btn"))}`);
          if (input) input.click();
        });
      });
      // existing attachment (view / replace note) under the file field
      if (record && record.attachmentId) {
        const fileWrap = form.querySelector('[data-field-wrap="_file"]');
        if (fileWrap) {
          fileWrap.insertAdjacentHTML("beforeend", `
            <div class="hint" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px">
              <span>📎 Attached: <strong>${U.escapeHtml(record.attachmentName || "file")}</strong> — choosing a new file replaces it</span>
              <button class="btn btn-sm" type="button" id="fld-view-attachment">👁 View</button>
            </div>`);
          fileWrap.querySelector("#fld-view-attachment").addEventListener("click", e => {
            e.preventDefault();
            viewAttachment(record.attachmentId, record.attachmentName || "Attachment");
          });
        }
      }
      // keep the pending-file preview across re-renders
      if (pendingFile) {
        const fi = form.querySelector('input[type="file"][data-key]');
        if (fi) showFilePreview(fi, pendingFile);
      }
      // quick-add client button
      form.querySelectorAll("[data-quickadd-client]").forEach(btn => {
        btn.addEventListener("click", e => {
          e.preventDefault();
          openForm("client", null, {
            onSave: vals => {
              const rec = Store.add("client", vals);
              if (!rec) return false;
              snapshot();   // first: reading the boxes back would put the old client over the new one
              values.clientId = rec.id;
              renderFields();
              toast("Client added", "success");
            },
          });
        });
      });
    }

    /** Re-evaluate function hints (e.g. the live state-allocation preview) in place,
        so they follow what's typed without rebuilding the form and stealing focus. */
    function refreshDynamicHints() {
      form.querySelectorAll("[data-dynamic-hint]").forEach(h => {
        const f = fields.find(x => x.key === h.getAttribute("data-dynamic-hint"));
        if (f && typeof f.hint === "function") h.textContent = f.hint(values);
      });
    }

    function showFilePreview(input, file) {
      const previewEl = input.closest("[data-field-wrap]")?.querySelector("[data-file-preview]");
      if (!previewEl) return;
      if (!file) { previewEl.hidden = true; previewEl.innerHTML = ""; return; }
      previewEl.hidden = false;
      const meta = `<div class="file-preview-meta"><strong>${U.escapeHtml(file.name)}</strong><span>${(file.size / 1024).toFixed(0)} KB — saved when you hit ${isNew ? "Add" : "Save"}</span></div>`;
      if (/^image\//.test(file.type)) {
        const url = URL.createObjectURL(file);
        previewEl.innerHTML = `<img src="${url}" alt="Receipt preview">` + meta;
        previewEl.querySelector("img").addEventListener("load", () => URL.revokeObjectURL(url));
      } else {
        previewEl.innerHTML = `<span class="file-preview-icon">📄</span>` + meta;
      }
    }

    /** Take what's typed into every box into `values`. */
    function snapshot() {
      form.querySelectorAll("[data-key]").forEach(input => {
        const key = input.getAttribute("data-key");
        if (input.type === "checkbox") values[key] = input.checked;
        else if (input.type !== "file") values[key] = input.value;
      });
    }
    function snapshotAndRerender() { snapshot(); renderFields(); }

    /** Boxes that weren't touched keep what the record says now, if that changed since the form opened. */
    function newestValues(out) {
      const now = stored && Store.get(entityType, record.id);
      if (!now) return;
      const text = v => (v == null || v === false ? "" : String(v));
      for (const k of Object.keys(out)) {
        if (text(values[k]) === text(opened[k]) && text(now[k]) !== text(record[k])) out[k] = now[k];
      }
    }

    m.footerEl.querySelector("#form-cancel").addEventListener("click", () => m.close());
    if (!isNew && opts.deleteFn) {
      m.footerEl.querySelector("#form-delete").addEventListener("click", async () => {
        const note = opts.deleteNote ? opts.deleteNote(record) : "";   // what else the deletion touches
        const ok = await confirm(`Delete ${ent.label.toLowerCase()}?`,
          `This permanently removes the record. The deletion is noted in the audit log.${note ? "<br><br>" + U.escapeHtml(note) : ""}`, { danger: true, confirmLabel: "Delete" });
        if (ok) { opts.deleteFn(record); m.close(); }
      });
    }

    const saveBtn = m.footerEl.querySelector("#form-save");
    // Enter in a one-box form saves it; it must never submit the page
    form.addEventListener("submit", e => { e.preventDefault(); saveBtn.click(); });
    let saving = false;
    saveBtn.addEventListener("click", async () => {
      if (saving) return;   // a second tap while the photo is still being stored used to save the record twice
      // collect + coerce
      snapshot();
      const out = {};
      let firstInvalid = null, firstWhy = "";
      for (const f of fields) {
        if (f.type === "section") continue;
        if (f.showIf && !f.showIf(values)) { out[f.key] = values[f.key]; continue; }
        let v = values[f.key];
        if (["money", "number", "percent"].includes(f.type)) v = v === "" || v == null ? null : Number(v);
        if (f.type === "checkbox") v = !!v;
        // a date or a number that was only half typed reads as empty: say so, or it saves as blank
        const input = form.querySelector(`[data-key="${f.key}"]`);
        let why = "";
        if (input && f.type === "date") {
          const d = U.readDate(input);
          v = values[f.key] = d.iso;
          why = d.problem;
        } else if (input && input.type === "number" && input.validity && input.validity.badInput) why = "This isn't a number";
        out[f.key] = v;
        const wrap = form.querySelector(`[data-field-wrap="${f.key}"]`);
        const missing = f.required && (v === "" || v == null || (typeof v === "number" && isNaN(v)));
        if (missing && !why) why = "Required";
        if (wrap) {
          wrap.classList.toggle("invalid", !!why);
          const msg = wrap.querySelector(".invalid-msg");
          if (msg) msg.remove();
          if (why) wrap.insertAdjacentHTML("beforeend", `<div class="invalid-msg">${U.escapeHtml(why)}</div>`);
        }
        if (why && !firstWhy) { firstInvalid = wrap; firstWhy = why; }
      }
      if (firstWhy) {
        if (firstInvalid) firstInvalid.scrollIntoView({ behavior: "smooth", block: "center" });
        toast(firstWhy === "Required" ? "Please fill the required fields" : `${firstWhy} — see the box marked in red`, "error", 4000);
        return;
      }
      delete out._file;
      const gone = () => {
        if (isNew || !SCHEMA.entities[entityType] || Store.get(entityType, record.id)) return false;
        toast(`This ${ent.label.toLowerCase()} was deleted (possibly on your other device), so there is nothing to save to`, "error", 7000);
        return true;
      };
      if (gone()) return;
      newestValues(out);

      // attach file if present (receipts)
      let replacedAtt = "", storedAtt = "";
      const saveLabel = saveBtn.textContent;
      if (pendingFile) {
        saving = true; saveBtn.disabled = true; saveBtn.textContent = "Saving…";
        try {
          const dataUrl = await Store.Attachments.fileToDataUrl(pendingFile);
          // Always a new id: sync tells attachments apart by id alone, so a replacement stored
          // under the old id never reached the other device or the backup repo.
          const attId = U.uid("att");
          replacedAtt = ((stored && Store.get(entityType, record.id)) || record || {}).attachmentId || "";
          await Store.Attachments.put({ id: attId, name: pendingFile.name, type: pendingFile.type, dataUrl });
          storedAtt = attId;
          // (storing a photo takes a moment, and a sync may have come in meanwhile)
          if (gone()) {
            Store.Attachments.delete(attId).catch(() => {});
            saving = false; saveBtn.disabled = false; saveBtn.textContent = saveLabel;
            return;
          }
          newestValues(out);
          out.attachmentId = attId;
          out.attachmentName = pendingFile.name;
          if (out.status === "Missing" || out.status === "Referenced") out.status = "Attached";
          if (out.receiptStatus === "Missing" || out.receiptStatus === "Referenced") out.receiptStatus = "Attached";
        } catch (e) { toast("Couldn't store the file: " + e.message, "error", 5000); }
      }
      // an onSave that returns false couldn't save (it says why): the form stays open with what was typed
      if (opts.onSave && opts.onSave(out, m) === false) {
        // the photo was stored for a save that didn't happen — the next try stores it again
        if (storedAtt) Store.Attachments.delete(storedAtt).catch(() => {});
        saving = false; saveBtn.disabled = false; saveBtn.textContent = saveLabel;
        return;
      }
      m.close();
      // the file this one replaced is no longer pointed at — dropped only once the save really took
      if (replacedAtt && record && SCHEMA.entities[entityType]) {
        const now = Store.get(entityType, record.id);
        if (now && now.attachmentId === out.attachmentId) Store.Attachments.delete(replacedAtt).catch(() => {});
      }
    });

    return m;
  }

  function initValues(fields, record, presets = {}) {
    const v = {};
    for (const f of fields) {
      if (f.type === "section") continue;
      if (record && record[f.key] !== undefined) { v[f.key] = record[f.key]; continue; }
      if (presets[f.key] !== undefined) { v[f.key] = presets[f.key]; continue; }
      if (f.defaultFromSettings && Store.state.settings[f.defaultFromSettings]) { v[f.key] = Store.state.settings[f.defaultFromSettings]; continue; }
      if (f.default !== undefined) { v[f.key] = typeof f.default === "function" ? f.default() : f.default; continue; }
      v[f.key] = f.type === "checkbox" ? false : "";
    }
    return v;
  }

  function fieldHtml(f, values) {
    if (f.showIf && !f.showIf(values)) return "";
    if (f.type === "section") return `<div class="form-section-title">${U.escapeHtml(f.label)}</div>`;
    const val = values[f.key] ?? "";
    const span = f.span2 || f.type === "textarea" ? "span-2" : "";
    const req = f.required ? '<span class="req"> *</span>' : "";
    // hints may be functions of the current values — those re-evaluate as you type
    const hint = f.hint
      ? `<div class="hint"${typeof f.hint === "function" ? ` data-dynamic-hint="${f.key}"` : ""}>${U.escapeHtml(typeof f.hint === "function" ? f.hint(values) : f.hint)}</div>`
      : "";
    const label = `<label for="fld-${f.key}">${U.escapeHtml(f.label)}${req}</label>`;
    const actionBtn = (f.actionBtn && (!f.actionBtn.showIf || f.actionBtn.showIf(values))) ? `<button type="button" class="btn btn-sm" data-field-action="${f.key}" style="margin-top:6px">${U.escapeHtml(f.actionBtn.label)}</button>` : "";
    const wrap = inner => `<div class="field ${span}" data-field-wrap="${f.key}">${label}${inner}${actionBtn}${hint}</div>`;
    const esc = U.escapeHtml;

    switch (f.type) {
      case "textarea":
        return wrap(`<textarea id="fld-${f.key}" data-key="${f.key}" placeholder="${esc(f.placeholder || "")}">${esc(val)}</textarea>`);
      case "checkbox":
        return `<div class="field ${span}" data-field-wrap="${f.key}"><div class="checkbox-field">
          <input type="checkbox" id="fld-${f.key}" data-key="${f.key}" ${val ? "checked" : ""}>
          <label for="fld-${f.key}">${esc(f.label)}</label></div>${hint}</div>`;
      case "select": {
        const opts = (f.allowEmpty !== false ? [""] : []).concat(f.options || []);
        // keep imported/legacy values visible even if not in the options list
        if (val !== "" && val != null && !opts.some(o => String(o) === String(val))) opts.push(String(val));
        return wrap(`<select id="fld-${f.key}" data-key="${f.key}">
          ${opts.map(o => `<option value="${esc(o)}" ${String(val) === String(o) ? "selected" : ""}>${o === "" ? esc(f.emptyLabel || "—") : esc(o)}</option>`).join("")}</select>`);
      }
      case "peNumber": {
        const pes = (Store.state.settings.peNumbers || []).filter(p => p.number);
        if (!pes.length) {
          return wrap(`<input type="text" id="fld-${f.key}" data-key="${f.key}" value="${esc(val)}" placeholder="e.g. 0402068317">`);
        }
        const opts = pes.map(p => ({ v: p.number, label: (p.state ? p.state + " — " : "") + p.number }));
        if (val && !opts.some(o => o.v === val)) opts.push({ v: val, label: val });
        return wrap(`<select id="fld-${f.key}" data-key="${f.key}">
          <option value="">—</option>
          ${opts.map(o => `<option value="${esc(o.v)}" ${String(val) === String(o.v) ? "selected" : ""}>${esc(o.label)}</option>`).join("")}</select>`);
      }
      case "usState": {
        const cur = String(val || "").toUpperCase();
        const known = SCHEMA.usStates.some(([c]) => c === cur);
        return wrap(`<select id="fld-${f.key}" data-key="${f.key}">
          <option value="">—</option>
          ${!known && cur ? `<option value="${esc(cur)}" selected>${esc(cur)}</option>` : ""}
          ${SCHEMA.usStates.map(([c, n]) => `<option value="${c}" ${cur === c ? "selected" : ""}>${c} — ${esc(n)}</option>`).join("")}
        </select>`);
      }
      case "expenseCategory": {
        return wrap(`<select id="fld-${f.key}" data-key="${f.key}">
          <option value="">— select category —</option>
          ${SCHEMA.expenseCategoryNames.map(o => `<option value="${esc(o)}" ${val === o ? "selected" : ""}>${esc(o)}</option>`).join("")}
        </select>
        <div class="hint">Schedule C organizer line: <strong>${esc(val ? SCHEMA.scheduleCFor(val) : "select a category")}</strong></div>`);
      }
      case "client": {
        const clients = U.sortBy(Store.all("client"), c => (c.name || "").toLowerCase());
        return wrap(`<div style="display:flex;gap:7px">
          <select id="fld-${f.key}" data-key="${f.key}" style="flex:1">
            <option value="">—</option>
            ${clients.map(c => `<option value="${c.id}" ${val === c.id ? "selected" : ""}>${esc(c.name)}</option>`).join("")}
          </select>
          <button type="button" class="btn btn-sm" data-quickadd-client title="Add new client" style="flex:none">+ New</button>
        </div>`);
      }
      case "workorder": {
        const wos = U.sortBy(Store.all("workOrder"), w => w.dateAssigned || "", -1);
        return wrap(`<select id="fld-${f.key}" data-key="${f.key}">
          <option value="">—</option>
          ${wos.map(w => `<option value="${w.id}" ${val === w.id ? "selected" : ""}>${esc((w.woNumber || "WO") + (w.clientId ? " — " + Store.clientName(w.clientId) : ""))}</option>`).join("")}
        </select>`);
      }
      case "invoice": {
        const invs = U.sortBy(Store.all("invoice"), i => i.invoiceDate || "", -1);
        return wrap(`<select id="fld-${f.key}" data-key="${f.key}">
          <option value="">—</option>
          ${invs.map(i => `<option value="${i.id}" ${val === i.id ? "selected" : ""}>${esc((i.invoiceNumber || "INV") + " — " + Store.clientName(i.clientId) + " — " + U.money(Store.invoiceTotal(i)))}</option>`).join("")}
        </select>`);
      }
      case "expense": {
        const exps = U.sortBy(Store.all("expense"), e => e.date || "", -1).slice(0, 100);
        // the one it's linked to stays in the list however old it is — left out, a save dropped the link
        const linked = val && !exps.some(e => e.id === val) && Store.get("expense", val);
        if (linked) exps.push(linked);
        return wrap(`<select id="fld-${f.key}" data-key="${f.key}">
          <option value="">—</option>
          ${exps.map(e => `<option value="${e.id}" ${val === e.id ? "selected" : ""}>${esc(`${U.fmtDate(e.date)} — ${e.vendor || "?"} — ${U.money(e.amount)}`)}</option>`).join("")}
        </select>`);
      }
      case "file":
        return wrap(`
          <input type="file" id="fld-${f.key}" data-key="${f.key}" accept="image/*,.pdf" hidden>
          <input type="file" id="fld-${f.key}-cam" data-key="${f.key}" accept="image/*" capture="environment" hidden>
          <div class="file-attach">
            <button type="button" class="btn" data-file-btn="fld-${f.key}-cam">📷 Take photo</button>
            <button type="button" class="btn" data-file-btn="fld-${f.key}">📁 Choose file</button>
          </div>
          <div class="file-preview" data-file-preview hidden></div>`);
      case "money":
        return wrap(`<input type="number" inputmode="decimal" step="0.01" min="0" id="fld-${f.key}" data-key="${f.key}" value="${esc(val)}" placeholder="${esc(f.placeholder || "0.00")}">`);
      case "percent":
        return wrap(`<input type="number" inputmode="numeric" step="1" min="0" max="100" id="fld-${f.key}" data-key="${f.key}" value="${esc(val)}">`);
      case "number":
        return wrap(`<input type="number" inputmode="decimal" step="${f.step || 1}" id="fld-${f.key}" data-key="${f.key}" value="${esc(val)}">`);
      case "date":
        return wrap(`<input type="date" id="fld-${f.key}" data-key="${f.key}" value="${esc(val)}">`);
      case "email": case "tel":
        return wrap(`<input type="${f.type}" id="fld-${f.key}" data-key="${f.key}" value="${esc(val)}" placeholder="${esc(f.placeholder || "")}">`);
      default:
        return wrap(`<input type="text" id="fld-${f.key}" data-key="${f.key}" value="${esc(val)}" placeholder="${esc(f.placeholder || "")}">`);
    }
  }

  /* ================= Generic list view ================= */
  /* A list's search, filters and sort outlive the list itself. Changing a
     record — a work order's status, say — rebuilds the whole page, and so
     does every background sync; without this, each of those threw away the
     filters you'd just set. Kept in memory per list (keyed by its container
     id), and in sessionStorage so the "Sync & refresh" reload keeps them too. */
  const LV_STATE_KEY = "anstett_list_state";
  const listMemory = {};
  const lvDocClicks = [];   // [{container, fn}] — each drawn list's document-level click listener

  /* A list draws one page of rows at a time, in one layout. It used to build a table row
     AND a phone card for every record on every draw (the stylesheet then hid one) — on
     a few thousand expenses that was tens of thousands of elements for each keystroke
     in the search box and each background sync. The count, search, filters and sort
     still cover every record; "Show more" unfolds the rest (and "Show all" is there for
     Ctrl+F or printing a long list).

     Which layout: the same 900px line styles.css draws between tables and cards. The
     stylesheet always shows a list's only layout whichever side of the line the screen
     is on (see ".hide-mobile-table:has"), so being out of step for a moment — a rotation,
     a print preview — shows the other layout rather than nothing; lists on screen are
     redrawn when the line is crossed. Browsers without :has() get both layouts, as before. */
  const LV_PAGE = 200;
  const LV_MOBILE = window.matchMedia ? matchMedia("(max-width: 900px)") : null;
  const LV_ONE_LAYOUT = !!(LV_MOBILE && window.CSS && CSS.supports && CSS.supports("selector(:has(*))"));
  const wantCards = () => LV_MOBILE.matches;
  const liveLists = new Set();   // {container, redraw} — the lists on screen
  let cardsDrawn = LV_ONE_LAYOUT ? wantCards() : false;
  let lvPrinting = false;   // while printing: both layouts and every row, so the print stylesheet chooses as it always did
  const redrawLive = () => { for (const l of [...liveLists]) { if (l.container.isConnected) l.redraw(); else liveLists.delete(l); } };
  const onLayoutSwap = () => {
    if (wantCards() === cardsDrawn) return;
    cardsDrawn = wantCards();
    redrawLive();
  };
  window.addEventListener("beforeprint", () => { lvPrinting = true; redrawLive(); });
  window.addEventListener("afterprint", () => { lvPrinting = false; redrawLive(); });
  if (LV_ONE_LAYOUT) {
    if (LV_MOBILE.addEventListener) LV_MOBILE.addEventListener("change", onLayoutSwap);
    else if (LV_MOBILE.addListener) LV_MOBILE.addListener(onLayoutSwap);
    // belt and braces: a rotation or resize that happened while the app was in the background
    window.addEventListener("resize", onLayoutSwap);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) onLayoutSwap(); });
  }
  function storedListState(key) {
    try { return (JSON.parse(sessionStorage.getItem(LV_STATE_KEY)) || {})[key] || null; } catch (e) { return null; }
  }
  function storeListState(key, s) {
    try {
      const all = JSON.parse(sessionStorage.getItem(LV_STATE_KEY)) || {};
      all[key] = { q: s.q, filters: s.filters, labels: s.labels, sortCol: s.sortCol, sortDir: s.sortDir };
      sessionStorage.setItem(LV_STATE_KEY, JSON.stringify(all));
    } catch (e) { /* private mode — memory only */ }
  }

  /** Forget every list's search/filters/sort — for when the data underneath is replaced
      wholesale (restore, demo data, erase), and old filters would point at nothing. */
  function clearListState() {
    for (const k of Object.keys(listMemory)) delete listMemory[k];
    try { sessionStorage.removeItem(LV_STATE_KEY); } catch (e) { /* no matter */ }
  }

  /** The year in view changed: a list that was showing the old one shows the new one. (An expense
      list left on "2026" would otherwise sit under 2027's totals.) */
  function moveListYears(from, to) {
    if (from === to) return;
    const move = s => { for (const k of ["yr", "paidyr"]) if (s && s.filters && String(s.filters[k]) === String(from)) s.filters[k] = String(to); };
    Object.values(listMemory).forEach(move);
    try {
      const all = JSON.parse(sessionStorage.getItem(LV_STATE_KEY)) || {};
      Object.values(all).forEach(move);
      sessionStorage.setItem(LV_STATE_KEY, JSON.stringify(all));
    } catch (e) { /* memory only */ }
  }

  /** A new page is being drawn (not a refresh of this one): close any open filter-chip
      panel, which should only survive a background refresh of the page it's on. */
  function closeListPanels() {
    for (const s of Object.values(listMemory)) { s.openMulti = null; s.limit = LV_PAGE; }   // …and it starts at one page of rows
  }

  /* Set while a deep link (a dashboard tile, "go see the new invoice") draws its page:
     whatever filters were left from earlier are dropped, so they can't hide the very
     records the link was meant to show — and the link's own filters (presets, keyed by
     list: {"wo-list": {filters: {flag: "pending"}}}) go on instead, so a tile that counts
     three work orders opens a list of exactly those three. Everyday navigation keeps the
     filters it finds. */
  let listsFresh = false;
  let listPresets = null;
  function withFreshLists(fn, presets) {
    listsFresh = true;
    listPresets = presets || null;
    try { return fn(); } finally { listsFresh = false; listPresets = null; }
  }

  /** Fresh list state, carrying over whatever the last copy of this list had set (or,
      on a deep link, what the link asked for) — checked against the current filters and
      columns, so nothing stale sneaks in. */
  function initListState(key, cfg) {
    const prev = !key ? null
      : listsFresh ? ((listPresets && listPresets[key]) || null)
      : (listMemory[key] || storedListState(key));
    const s = { q: "", filters: {}, labels: {}, openMulti: null, limit: LV_PAGE, sortCol: cfg.defaultSort ? cfg.defaultSort.col : 0, sortDir: cfg.defaultSort ? cfg.defaultSort.dir : -1 };
    if (!prev) return s;
    if (typeof prev.q === "string") s.q = prev.q;
    // rows already unfolded with "Show more" stay unfolded through a redraw of the page
    if (prev.limit > LV_PAGE) s.limit = prev.limit;
    for (const f of cfg.filters || []) {
      const v = prev.filters ? prev.filters[f.id] : undefined;
      if (f.multi && Array.isArray(v)) s.filters[f.id] = v.map(String);
      else if (f.multi && (typeof v === "string" || typeof v === "number") && v !== "") s.filters[f.id] = [String(v)];
      else if (!f.multi && (typeof v === "string" || typeof v === "number")) s.filters[f.id] = String(v);
      const names = prev.labels && prev.labels[f.id];
      if (names && typeof names === "object") s.labels[f.id] = { ...names };
    }
    if (Number.isInteger(prev.sortCol) && cfg.columns[prev.sortCol]) s.sortCol = prev.sortCol;
    if (prev.sortDir === 1 || prev.sortDir === -1) s.sortDir = prev.sortDir;
    // an open filter panel stays open through a background refresh
    if (prev.openMulti && (cfg.filters || []).some(f => f.multi && f.id === prev.openMulti)) s.openMulti = prev.openMulti;
    return s;
  }

  /* ================= Number row for the phone keyboard ================= */
  /* iOS keeps the digits on a second keyboard layer, so searching for a work
     order or claim number ("21688") meant 123 → one digit → back to letters,
     for every digit. This is a fixed row of digit keys that sits just above
     the on-screen keyboard while a list's search box has focus — touch
     screens only, like a navigation app's keypad — so numbers are always one
     tap away. A tap inserts at the caret and never takes focus off the box,
     so the keyboard stays exactly where it is. */
  const NumBar = (() => {
    let el = null, input = null, wired = false;
    const touch = () => !!window.matchMedia && matchMedia("(pointer: coarse)").matches;

    function ensure() {
      if (el) return el;
      el = document.createElement("div");
      el.className = "numbar";
      el.hidden = true;
      el.setAttribute("role", "group");
      el.setAttribute("aria-label", "Number keys");
      el.innerHTML = [..."1234567890"].map(d => `<button type="button" class="numbar-key" data-num="${d}" tabindex="-1">${d}</button>`).join("") +
        `<button type="button" class="numbar-key numbar-del" data-num="del" tabindex="-1" aria-label="Delete">⌫</button>`;
      // Act on the press itself and swallow its default, so the search box keeps
      // focus and the keyboard stays open. preventDefault on touchstart also
      // suppresses the synthesized mouse events, so one tap acts exactly once.
      const press = e => {
        e.preventDefault();
        const key = e.target.closest("[data-num]");
        if (!key || !input || !input.isConnected) return;
        key.classList.add("pressed");
        setTimeout(() => key.classList.remove("pressed"), 130);
        type(key.getAttribute("data-num"));
      };
      el.addEventListener("touchstart", press, { passive: false });
      el.addEventListener("mousedown", press);
      (document.getElementById("app") || document.body).appendChild(el);
      return el;
    }

    /** Insert a digit (or delete backwards) at the caret, as if it were typed. */
    function type(k) {
      const len = input.value.length;
      const s = input.selectionStart ?? len, e = input.selectionEnd ?? s;
      if (k === "del") {
        if (s !== e) input.setRangeText("", s, e, "end");
        else if (s > 0) input.setRangeText("", s - 1, s, "end");
        else return;
      } else {
        input.setRangeText(k, s, e, "end");
      }
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }

    /** Sit on the bottom edge of what's visible — right above the keyboard when it's up. */
    function place() {
      if (!el || el.hidden) return;
      if (input && !input.isConnected) { hide(); return; }
      const vv = window.visualViewport;
      if (vv) {
        el.classList.toggle("kb-up", window.innerHeight - vv.height > 120);
        el.style.top = Math.max(0, Math.round(vv.offsetTop + vv.height - el.offsetHeight)) + "px";
        el.style.bottom = "auto";
      } else {
        el.classList.remove("kb-up");
        el.style.top = "auto";
        el.style.bottom = "0";
      }
    }

    function show(inp) {
      if (!touch()) return;
      input = inp;
      ensure().hidden = false;
      place();
      requestAnimationFrame(place);
      setTimeout(place, 350);   // iOS reports the keyboard's height a beat after focus
    }
    function hide(inp) {
      if (inp && input && inp !== input) return;
      input = null;
      if (el) el.hidden = true;
    }

    /** Give a search box the number row while it has focus. */
    function attach(inp) {
      inp.addEventListener("focus", () => show(inp));
      inp.addEventListener("blur", () => hide(inp));
      if (document.activeElement === inp) show(inp);
      if (wired) return;
      wired = true;
      const vv = window.visualViewport;
      if (vv) { vv.addEventListener("resize", place); vv.addEventListener("scroll", place); }
      window.addEventListener("resize", place);
      window.addEventListener("scroll", place, { passive: true });
      // focus moved somewhere else (a tapped row opened a form, say) — the box is done
      document.addEventListener("focusin", e => { if (input && e.target !== input) hide(); });
    }

    return { attach, hide };
  })();

  /**
   * listView(container, cfg)
   * cfg: {
   *   data: () => rows,
   *   columns: [{label, value(r) → text, html(r) → html, num, sortVal(r)}],
   *   searchText(r) → string,
   *   filters: [{id, label, options: [{value,label}] | () => [...], apply(r, val) → bool, multi: bool}],
   *   defaultSort: {col: index, dir: 1|-1},
   *   onRow(r), rowClass(r),
   *   card(r) → html (mobile),
   *   empty: {…emptyState args, onAction},
   *   toolbarExtra: html,
   *   stateKey: string — remembers search/filters/sort under this key (default: the container's id)
   * }
   */
  function listView(container, cfg) {
    const stateKey = cfg.stateKey || container.id || "";
    const stateLV = initListState(stateKey, cfg);
    if (stateKey) listMemory[stateKey] = stateLV;

    // The toolbar and the results are two separate pieces, so typing in the
    // search box redraws only the results. Rebuilding the box under the
    // user's fingers on every keystroke — and re-focusing the new one — is
    // what made the phone lag and flip its keyboard from numbers back to
    // letters after each digit.
    container.innerHTML = `<div class="toolbar" data-lv-toolbar></div><div data-lv-results></div>`;
    const toolbarEl = container.querySelector("[data-lv-toolbar]");
    const resultsEl = container.querySelector("[data-lv-results]");

    // close any open multi-filter panel when tapping elsewhere; self-detaches once this view is gone
    function onDocClick(e) {
      if (!container.isConnected) { document.removeEventListener("click", onDocClick); return; }
      if (stateLV.openMulti && !e.target.closest(".lv-multifilter")) { stateLV.openMulti = null; if (renderToolbar()) renderResults(); }
    }
    // lists that have left the screen drop theirs now (each used to linger until the next tap
    // anywhere, holding the old page's rows — and whatever its config had captured)
    for (let i = lvDocClicks.length - 1; i >= 0; i--) {
      if (!lvDocClicks[i].container.isConnected) { document.removeEventListener("click", lvDocClicks[i].fn); lvDocClicks.splice(i, 1); }
    }
    document.addEventListener("click", onDocClick);
    lvDocClicks.push({ container, fn: onDocClick });

    function rows() {
      let rs = cfg.data();
      if (stateLV.q) {
        const q = stateLV.q.toLowerCase();
        rs = rs.filter(r => (cfg.searchText ? cfg.searchText(r) : JSON.stringify(r)).toLowerCase().includes(q));
      }
      for (const f of cfg.filters || []) {
        const val = stateLV.filters[f.id];
        if (Array.isArray(val)) { if (val.length) rs = rs.filter(r => val.some(v => f.apply(r, v, stateLV.filters))); }
        else if (val) rs = rs.filter(r => f.apply(r, val, stateLV.filters));
      }
      const col = cfg.columns[stateLV.sortCol];
      if (col) {
        const fn = col.sortVal || col.value || (r => "");
        rs = U.sortBy(rs, r => { const v = fn(r); return typeof v === "string" ? v.toLowerCase() : v; }, stateLV.sortDir);
      }
      return rs;
    }

    const narrowed = () => !!stateLV.q || Object.values(stateLV.filters).some(v => Array.isArray(v) ? v.length : v);

    /* The record count and the Clear button live in the toolbar but depend on the
       rows, so renderResults() works them out and both renderers paint them. */
    let slots = { count: "", clear: false };
    function paintSlots() {
      toolbarEl.querySelector("[data-lv-count]").textContent = slots.count;
      const slot = toolbarEl.querySelector("[data-lv-clear-slot]");
      slot.innerHTML = slots.clear
        ? `<button type="button" class="btn btn-sm btn-ghost" data-lv-clear title="Clear the search and every filter">✕ Clear</button>` : "";
      const btn = slot.querySelector("[data-lv-clear]");
      if (btn) btn.addEventListener("click", clearAll);
    }
    function clearAll() {
      const live = toolbarEl.querySelector("[data-lv-search]");
      if (live) live.value = "";   // the rebuilt box is seeded from this one
      stateLV.q = ""; stateLV.filters = {}; stateLV.openMulti = null;
      stateLV.limit = LV_PAGE;
      render();
    }

    /** The search box, the filters and the Clear/count slots. Redrawn when a filter
        changes or a chip panel opens or closes — never while the user is typing. */
    function renderToolbar() {
      const filterSelects = (cfg.filters || []).map(f => {
        let opts = typeof f.options === "function" ? f.options() : f.options;
        // a kept filter whose option has since gone (e.g. the last job in that state
        // moved to another, or the client was deleted) stays listed — under the name
        // it had when it was picked — so it's visible and can be cleared
        const optVal = o => String(typeof o === "object" ? o.value : o);
        const cur = stateLV.filters[f.id];
        const selected = Array.isArray(cur) ? cur : cur ? [cur] : [];
        const oldNames = stateLV.labels[f.id] || {};
        const names = {};
        for (const v of selected) {
          const o = opts.find(x => optVal(x) === v);
          names[v] = o ? String(typeof o === "object" ? o.label : o) : (oldNames[v] || v);
        }
        stateLV.labels[f.id] = names;
        const kept = selected.filter(v => !opts.some(o => optVal(o) === v));
        if (kept.length) opts = opts.concat(kept.map(v => ({ value: v, label: names[v] })));
        if (f.multi) {
          const sel = stateLV.filters[f.id] || [];
          const optOf = v => opts.find(o => String(typeof o === "object" ? o.value : o) === v);
          const lbOf = v => { const o = optOf(v); return o ? (typeof o === "object" ? o.label : o) : v; };
          const label = sel.length === 0 ? `${f.label}: All` : sel.length === 1 ? `${f.label}: ${lbOf(sel[0])}` : `${f.label}: ${sel.length} selected`;
          return `<div class="lv-multifilter">
            <button type="button" class="lv-mf-btn${sel.length ? " active" : ""}" data-mf-toggle="${f.id}">${U.escapeHtml(label)}<span class="status-caret">▾</span></button>
            ${stateLV.openMulti === f.id ? `<div class="lv-mf-panel">
              <button type="button" class="lv-mf-chip${sel.length === 0 ? " selected" : ""}" data-mf-all="${f.id}" aria-pressed="${sel.length === 0}">All</button>
              ${opts.map(o => {
                const val = String(typeof o === "object" ? o.value : o);
                const lb = typeof o === "object" ? o.label : o;
                const on = sel.includes(val);
                return `<button type="button" class="lv-mf-chip${on ? " selected" : ""}" data-mf-id="${f.id}" data-mf-val="${U.escapeHtml(val)}" aria-pressed="${on}">${U.escapeHtml(lb)}</button>`;
              }).join("")}
            </div>` : ""}
          </div>`;
        }
        return `<select data-filter="${f.id}">
          <option value="">${U.escapeHtml(f.label)}: All</option>
          ${opts.map(o => {
            const val = typeof o === "object" ? o.value : o;
            const lb = typeof o === "object" ? o.label : o;
            return `<option value="${U.escapeHtml(val)}" ${stateLV.filters[f.id] === String(val) ? "selected" : ""}>${U.escapeHtml(lb)}</option>`;
          }).join("")}</select>`;
      }).join("");

      // a keystroke reaches stateLV.q only after the debounce below; a redraw inside that
      // window must carry what's typed, so the box, the rows and the state agree
      const live = toolbarEl.querySelector("[data-lv-search]");
      const pending = !!live && live.value !== stateLV.q;   // typed, debounce not fired yet
      if (pending) stateLV.q = live.value;
      // a redraw under a tap on the search box (it closed a chip panel) must hand focus back
      const hadFocus = document.activeElement && document.activeElement.hasAttribute("data-lv-search") && toolbarEl.contains(document.activeElement);
      toolbarEl.innerHTML = `
          <div class="search-box"><input type="text" placeholder="Search…" value="${U.escapeHtml(stateLV.q)}" data-lv-search
            autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" aria-label="Search this list"></div>
          ${filterSelects}
          ${cfg.toolbarExtra || ""}
          <span data-lv-clear-slot></span>
          <span style="margin-left:auto;font-size:12px;color:var(--text-3);flex:none" data-lv-count></span>`;

      const search = toolbarEl.querySelector("[data-lv-search]");
      search.addEventListener("input", U.debounce(() => {
        if (!search.isConnected) return;   // the toolbar was redrawn meanwhile and took this text with it
        if (search.value === stateLV.q) return;
        stateLV.q = search.value;
        stateLV.limit = LV_PAGE;   // a new search starts from the top
        renderResults();
      }, 120));
      NumBar.attach(search);
      if (hadFocus) { search.focus(); search.setSelectionRange(search.value.length, search.value.length); }

      toolbarEl.querySelectorAll("[data-filter]").forEach(sel => sel.addEventListener("change", e => {
        stateLV.filters[sel.getAttribute("data-filter")] = e.target.value; stateLV.limit = LV_PAGE; render();
      }));
      toolbarEl.querySelectorAll("[data-mf-toggle]").forEach(btn => btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-mf-toggle");
        stateLV.openMulti = stateLV.openMulti === id ? null : id;
        if (renderToolbar()) renderResults();   // the panel changes no rows — unless text was pending
      }));
      toolbarEl.querySelectorAll("[data-mf-id]").forEach(btn => btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-mf-id");
        const val = btn.getAttribute("data-mf-val");
        const cur = new Set(stateLV.filters[id] || []);
        cur.has(val) ? cur.delete(val) : cur.add(val);
        stateLV.filters[id] = [...cur];
        stateLV.limit = LV_PAGE;
        render();
      }));
      toolbarEl.querySelectorAll("[data-mf-all]").forEach(btn => btn.addEventListener("click", () => {
        stateLV.filters[btn.getAttribute("data-mf-all")] = [];
        stateLV.limit = LV_PAGE;
        render();
      }));
      paintSlots();
      return pending;   // the caller must redraw the rows for the text it just absorbed
    }

    /** The rows (table + cards, or the empty state), plus the record count and
        the Clear button in the toolbar — everything that depends on the search. */
    let drawn = [];   // the rows now on screen, in order — what a tapped data-row index refers to
    function renderResults() {
      const rs = rows();
      // filters stick around, so say so when they're what's hiding everything
      const nar = narrowed();
      const total = nar ? cfg.data().length : rs.length;
      const hidden = rs.length ? 0 : total;
      // "3 of 7" while narrowed, so a record just saved that the filters hide isn't a mystery
      slots = {
        count: nar && total !== rs.length ? `${rs.length} of ${total} records` : `${rs.length} record${rs.length === 1 ? "" : "s"}`,
        clear: nar,
      };
      paintSlots();

      // one page of rows (a prefix of rs, so a row's index is the same in both)
      drawn = rs.length > stateLV.limit && !lvPrinting ? rs.slice(0, stateLV.limit) : rs;
      const more = rs.length - drawn.length;
      const cards = LV_ONE_LAYOUT && !lvPrinting ? (cardsDrawn = wantCards()) : null;   // null: draw both, the stylesheet picks

      resultsEl.innerHTML = rs.length === 0 ? (hidden ? `<div class="empty-state">
            <div class="es-icon">🔍</div>
            <div class="es-title">Nothing matches these filters</div>
            <div class="es-sub">${hidden} record${hidden === 1 ? " is" : "s are"} hidden by the search or filters above.</div>
            <button type="button" class="btn" data-lv-clear>✕ Clear filters</button>
          </div>` : emptyState(cfg.empty || {})) : `
        <div class="hide-mobile-table">
          ${cards === true ? "" : `<div class="table-wrap"><table class="data-table">
            <thead><tr>${cfg.columns.map((c, i) => `
              <th data-col="${i}" class="${c.num ? "num" : ""}">${U.escapeHtml(c.label)}
                ${stateLV.sortCol === i ? `<span class="sort-arrow">${stateLV.sortDir > 0 ? "▲" : "▼"}</span>` : ""}</th>`).join("")}
            </tr></thead>
            <tbody>${drawn.map((r, ri) => `
              <tr data-row="${ri}" class="${cfg.rowClass ? cfg.rowClass(r) : ""}">
                ${cfg.columns.map(c => `<td class="${c.num ? "num" : ""}">${c.html ? c.html(r) : U.escapeHtml(String(c.value ? c.value(r) : ""))}</td>`).join("")}
              </tr>`).join("")}</tbody>
          </table></div>`}
          ${cards === false ? "" : `<div class="record-cards">${drawn.map((r, ri) => `<div data-row="${ri}">${cfg.card ? cfg.card(r) : defaultCard(cfg, r)}</div>`).join("")}</div>`}
          ${more > 0 ? `<div class="lv-more no-print">
            <span>Showing the first ${drawn.length} of ${rs.length} — search or filter to narrow them down, or</span>
            <button type="button" class="btn btn-sm" data-lv-more>Show ${Math.min(more, LV_PAGE)} more</button>
            <button type="button" class="btn btn-sm btn-ghost" data-lv-all>Show all ${rs.length}</button>
          </div>` : ""}
        </div>`;

      if (stateKey) storeListState(stateKey, stateLV);   // after the toolbar's labels are current
    }

    // One listener for everything in the results, however many rows there are (they used
    // to get one each, per layout, on every draw).
    resultsEl.addEventListener("click", e => {
      const t = e.target;
      if (t.closest("[data-lv-clear]")) { clearAll(); return; }
      if (t.closest("[data-lv-more]")) { stateLV.limit += LV_PAGE; renderResults(); return; }
      if (t.closest("[data-lv-all]")) { stateLV.limit = Number.MAX_SAFE_INTEGER; renderResults(); return; }
      const th = t.closest("th[data-col]");
      if (th) {
        const i = Number(th.getAttribute("data-col"));
        if (stateLV.sortCol === i) stateLV.sortDir *= -1; else { stateLV.sortCol = i; stateLV.sortDir = -1; }
        stateLV.limit = LV_PAGE;
        renderResults();
        return;
      }
      if (cfg.empty && cfg.empty.actionId && cfg.empty.onAction && t.closest("#" + CSS.escape(cfg.empty.actionId))) { cfg.empty.onAction(e); return; }
      if (!cfg.onRow || t.closest("[data-lv-stop]")) return;   // in-row action controls handle their own clicks
      const row = t.closest("[data-row]");
      if (row && resultsEl.contains(row)) { const r = drawn[Number(row.getAttribute("data-row"))]; if (r) cfg.onRow(r); }
    });

    function render() { renderToolbar(); renderResults(); }

    render();
    {
      for (const l of [...liveLists]) if (!l.container.isConnected) liveLists.delete(l);   // lists that have left the screen
      liveLists.add({ container, redraw: renderResults });
    }
    return { refresh: render };
  }

  function defaultCard(cfg, r) {
    const [c0, c1, ...rest] = cfg.columns;
    return `<div class="record-card">
      <div class="record-card-top">
        <div class="record-card-title">${c0.html ? c0.html(r) : U.escapeHtml(String(c0.value ? c0.value(r) : ""))}</div>
        <div>${c1 ? (c1.html ? c1.html(r) : U.escapeHtml(String(c1.value ? c1.value(r) : ""))) : ""}</div>
      </div>
      <div class="record-card-meta">${rest.slice(0, 4).map(c => {
        const v = c.html ? c.html(r) : U.escapeHtml(String(c.value ? c.value(r) : ""));
        return v && v !== "—" ? `<span style="font-size:12px;color:var(--text-2)">${v}</span>` : "";
      }).filter(Boolean).join('<span style="color:var(--border-strong)">·</span>')}</div>
    </div>`;
  }

  /* ================= Attachment viewer ================= */
  async function viewAttachment(attachmentId, title = "Attachment") {
    const att = await Store.Attachments.get(attachmentId).catch(() => null);
    const m = modal({
      title: `📎 ${U.escapeHtml(title)}`,
      size: "lg",
      body: att
        ? (att.type === "application/pdf"
          ? `<embed src="${att.dataUrl}" type="application/pdf" style="width:100%;height:70vh;border-radius:10px">`
          : `<img src="${att.dataUrl}" style="max-width:100%;border-radius:10px;display:block;margin:0 auto" alt="Attachment">`)
        : `<div class="empty-state"><div class="es-icon">🫥</div><div class="es-title">Attachment not found</div><div class="es-sub">It may have been cleared from this browser. Restore a JSON backup that includes attachments.</div></div>`,
      footer: `${att ? `<a class="btn btn-left" id="att-download" download="${U.escapeHtml(att.name || "attachment")}" href="${att.dataUrl}">⬇️ Download</a>` : ""}
               <button class="btn" id="att-close">Close</button>`,
    });
    m.footerEl.querySelector("#att-close").addEventListener("click", () => m.close());
    return m;
  }

  /* ================= Bottom sheet ================= */
  function sheet({ title, items }) {
    const root = document.getElementById("sheet-root");
    root.innerHTML = `
      <div class="sheet-backdrop"></div>
      <div class="sheet">
        <div class="sheet-handle"></div>
        <div class="sheet-title">${U.escapeHtml(title)}</div>
        <div class="sheet-grid">${items.map((it, i) => `
          <button class="sheet-item" data-sheet-item="${i}">
            <span class="si-icon">${it.icon}</span><span>${U.escapeHtml(it.label)}</span>
          </button>`).join("")}</div>
      </div>`;
    const close = () => { root.innerHTML = ""; };
    root.querySelector(".sheet-backdrop").addEventListener("click", close);
    root.querySelectorAll("[data-sheet-item]").forEach(btn => btn.addEventListener("click", () => {
      close();
      items[Number(btn.getAttribute("data-sheet-item"))].action();
    }));
    return { close };
  }

  /* ================= Print isolation ================= */
  /**
   * Print ONLY the given element: it's cloned into #print-root and the rest
   * of the app is hidden for the duration, so the PDF contains just the
   * document — no page/dashboard front matter.
   */
  function printDoc(el) {
    if (!el) { window.print(); return; }
    const root = document.getElementById("print-root");
    root.innerHTML = "";
    const clone = el.cloneNode(true);
    clone.querySelectorAll(".no-print").forEach(x => x.remove());
    root.appendChild(clone);
    document.body.classList.add("print-mode");
    const cleanup = () => {
      document.body.classList.remove("print-mode");
      root.innerHTML = "";
      window.removeEventListener("afterprint", cleanup);
    };
    window.addEventListener("afterprint", cleanup);
    setTimeout(cleanup, 60000); // safety net if afterprint never fires
    window.print();
  }

  /* ================= Misc ================= */
  const disclaimerHtml = () => `<div class="disclaimer"><strong>Disclaimer:</strong> ${U.escapeHtml(SCHEMA.DISCLAIMER)}</div>`;

  const linkChip = (route, text) => `<a href="#/${route}" style="text-decoration:none">${badge(text, "accent")}</a>`;

  /* ---------- boxes that sit on a page and wait for its own Save button ----------
     (Settings, Home Office: anything inside a [data-own-save] card) */
  /** True when a box no longer holds what the page was drawn with. */
  function touched(box) {
    if (box.type === "checkbox" || box.type === "radio") return box.checked !== box.defaultChecked;
    if (box.tagName === "SELECT") return box.selectedIndex !== Math.max([...box.options].findIndex(o => o.defaultSelected), 0);
    return box.type !== "file" && box.value !== box.defaultValue;
  }
  /** What the box holds is saved: from here on, that is what it was drawn with. */
  function settle(box) {
    if (box.type === "checkbox" || box.type === "radio") box.defaultChecked = box.checked;
    else if (box.tagName === "SELECT") { const at = box.selectedIndex; [...box.options].forEach((o, i) => { o.defaultSelected = i === at; }); box.selectedIndex = at; }
    else if (box.type !== "file") box.defaultValue = box.value;
  }
  /** Something typed on the page is still waiting to be saved. */
  const unsaved = () => [...document.querySelectorAll("#main [data-own-save] input, #main [data-own-save] select, #main [data-own-save] textarea")].some(touched);
  /** Redraw the page (draw) without losing what is typed into its own-save boxes: each gets it
      back, still unsaved, so the page's own Save button still writes it. For a redraw the typing
      has nothing to do with (the year menu, a utility bill saved on the same page). */
  function keepTyped(draw) {
    const typed = [...document.querySelectorAll("#main [data-own-save] input[id], #main [data-own-save] select[id], #main [data-own-save] textarea[id]")]
      .filter(touched).map(b => ({ id: b.id, value: b.value, checked: b.checked }));
    draw();
    for (const t of typed) {
      const b = document.querySelector("#main [data-own-save] #" + CSS.escape(t.id));
      if (!b || b.type === "file") continue;
      if (b.type === "checkbox" || b.type === "radio") b.checked = t.checked; else b.value = t.value;
    }
  }
  /** What's wrong with the first box that was only half filled in (a date without its year, "1e" for
      a number), or "". Such a box reads as empty, and would be saved as blank. */
  function halfTyped(boxes) {
    for (const box of boxes) {
      const why = box.type === "date" ? U.readDate(box).problem : box.validity && box.validity.badInput ? "This isn't a number" : "";
      if (why) { toast(why, "error", 4500); box.focus(); return why; }
    }
    return "";
  }

  return {
    touched, settle, unsaved, keepTyped, halfTyped,
    toast, modal, confirm, badge, statusBadge, statCard, emptyState, pageHeader,
    detailGrid, openForm, listView, clearListState, moveListYears, withFreshLists, closeListPanels, sheet, disclaimerHtml, linkChip, viewAttachment, printDoc,
  };
})();
