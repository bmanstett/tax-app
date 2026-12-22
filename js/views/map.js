/* =========================================================
   views/map.js — Income Map: the money you received, or the
   claims you were sent, drawn where each loss was.

   No map library: a small pan-and-zoom map over
   OpenStreetMap's tiles. Each job's loss address is looked up
   once on the free OpenStreetMap service the mileage tool
   already uses, one a second, and its spot is kept on this
   device only — never synced, never written to the job.
   ========================================================= */
"use strict";

window.Views = window.Views || {};

const IncomeMap = (() => {
  const esc = U.escapeHtml;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const jobsWord = n => `${n} job${n === 1 ? "" : "s"}`;

  /* ================= Where each address is ================= */
  const PLACES_KEY = "anstett_map_places_v1";
  let places = null;   // address (lower case) → {lat, lon, area, approx} or {miss: true}
  function known() {
    if (!places) {
      try { places = JSON.parse(localStorage.getItem(PLACES_KEY)) || {}; } catch (e) { places = {}; }
    }
    return places;
  }
  function remember(address, spot) {
    known()[address.toLowerCase()] = spot;
    try { localStorage.setItem(PLACES_KEY, JSON.stringify(places)); } catch (e) { /* storage full: kept for this visit */ }
  }
  /** Drop every saved spot (Settings → Clear ALL data). */
  function forget() {
    places = {};
    try { localStorage.removeItem(PLACES_KEY); } catch (e) { /* no matter */ }
  }
  const spotOf = address => (address ? known()[address.toLowerCase()] : undefined);
  /** Forget that an address wasn't found, here and in this visit's answers, so it is asked for again. */
  function lookAgain(address) {
    delete known()[address.toLowerCase()];
    for (const q in U._geoCache) if (!U._geoCache[q]) delete U._geoCache[q];
  }

  /** "Fairfax County, VA" — or the city, where a city belongs to no county (Richmond, Baltimore, DC). */
  function areaOf(found, address) {
    const a = found || {};
    const state = String(a["ISO3166-2-lvl4"] || "").replace(/^US-/, "") || SCHEMA.stateFromAddress(address);
    const typed = address.split(",").map(s => s.trim()).filter(Boolean);
    const place = a.county || a.city || a.town || a.village || a.municipality || a.hamlet || (typed.length > 1 ? typed[typed.length - 2] : "");
    return [place, state].filter(Boolean).join(", ") || "Area unknown";
  }

  /** Look up every address that has no spot yet, one a second. Stops when `alive()` says the
      page is gone, or the service can't be reached. → "done" | "stopped" | "offline" */
  async function placeAll(addresses, alive, onStep) {
    for (const address of addresses) {
      if (!alive()) return "stopped";
      if (spotOf(address)) continue;
      try {
        const hit = await U.geocodeDetail(address, { near: true });
        const [lon, lat] = hit.coord.split(",").map(Number);
        remember(address, { lat, lon, area: areaOf(hit.address, address), ...(hit.approx ? { approx: true } : {}) });
      } catch (e) {
        if (!e.notFound) return "offline";
        remember(address, { miss: true });
      }
      if (alive()) onStep();
    }
    return "done";
  }

  /* ================= What there is to draw ================= */
  /** One row per job. mode "income": jobs with money received in the year (every year when
      `year` is null), whenever the work was done. mode "claims": jobs assigned in the year.
      → {rows: [{w, address, income, value}], total, loose: {count, amount}: income on no job,
      back: jobs more was paid back on than came in (no circle can show that), came: all that
      came in, before anything paid back} */
  function jobRows(mode, year) {
    const rows = new Map(), loose = { count: 0, amount: 0 };
    const row = w => {
      if (!rows.has(w.id)) rows.set(w.id, { w, address: WO.routeAddress(w), income: 0, value: 0 });
      return rows.get(w.id);
    };
    for (const r of year ? Store.yearData(year).income : Store.all("income").filter(Store.received)) {
      const w = Store.incomeWorkOrder(r), amount = Number(r.amount) || 0;
      if (w) row(w).income += amount;
      else { loose.count++; loose.amount += amount; }
    }
    if (mode === "claims") {
      const mine = Store.all("workOrder").filter(w => !year || U.yearOf(w.dateAssigned) === Number(year));
      const out = mine.map(w => ({ ...row(w), value: 1 }));
      return { rows: out, total: out.length, came: out.length, back: [], loose: { count: 0, amount: 0 } };
    }
    const all = [...rows.values()];
    const out = all.filter(r => r.income > 0.005).map(r => ({ ...r, value: U.round2(r.income) }));
    return { rows: out, total: U.round2(U.sum(all, r => r.income) + loose.amount), loose,
      back: all.filter(r => r.income < -0.005), came: U.round2(U.sum(out, r => r.value) + Math.max(loose.amount, 0)) };
  }

  /** The same rows added up by county or city, biggest first. */
  function byArea(rows) {
    const areas = new Map();
    for (const r of rows) {
      const name = r.spot.area;
      const a = areas.get(name) || areas.set(name, { name, rows: [], value: 0, income: 0 }).get(name);
      a.rows.push(r); a.value += r.value; a.income += r.income;
    }
    return [...areas.values()].sort((a, b) => b.value - a.value || b.income - a.income || a.name.localeCompare(b.name));
  }

  /* ================= The map itself =================
     Positions are "world" fractions, 0…1 across the whole earth (the standard web map
     projection); the view is a centre plus a zoom, where zoom z makes the world 256·2^z px wide. */
  const TILE = 256, MIN_Z = 3, MAX_Z = 17;
  const worldX = lon => (lon + 180) / 360;
  const worldY = lat => {
    const s = Math.sin(clamp(lat, -85, 85) * Math.PI / 180);
    return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
  };
  const shortMoney = v => (v >= 999500 ? `$${(v / 1e6).toFixed(1)}M` : v >= 9950 ? `$${Math.round(v / 1000)}k` : v >= 1000 ? `$${(v / 1000).toFixed(1).replace(/\.0$/, "")}k` : `$${Math.round(v)}`);

  /** Circles for a zoom: one per job, joined wherever two would sit on top of each other.
      A circle's area, not its width, follows its value. The largest gets the `biggest` radius,
      but a typical single job never more than 17px: ten scattered jobs aren't ten giant discs. */
  function circles(points, z, biggest) {
    const scale = TILE * 2 ** z, sorted = points.map(p => p.value).sort((a, b) => a - b);
    const typical = Math.max(sorted[Math.floor(sorted.length / 2)] || 0, 0.01);
    let cs = points.map(p => ({ x: p.x * scale, y: p.y * scale, value: p.value, rows: [p] })), widest = 0;
    const size = () => {
      const max = cs.reduce((m, c) => Math.max(m, c.value), 0.01);
      const k = Math.min(biggest / Math.sqrt(max), 17 / Math.sqrt(typical));
      widest = 0;
      for (const c of cs) { c.r = Math.max(7, k * Math.sqrt(c.value)); widest = Math.max(widest, c.r); }
    };
    const join = list => {
      const value = U.sum(list, c => c.value), middle = k => U.sum(list, c => c[k] * c.value) / value;
      return { x: middle("x"), y: middle("y"), value, rows: list.flatMap(c => c.rows) };
    };
    size();
    // Pass by pass, the worst overlaps first: each circle takes in everything that sits well
    // inside it at once. (Joining one pair at a time took seconds for a few years of jobs.)
    for (;;) {
      cs.sort((a, b) => a.x - b.x);
      const worst = new Map();   // circle → the pair it overlaps most in
      for (let i = 0; i < cs.length; i++) {
        const a = cs[i];
        for (let j = i + 1; j < cs.length; j++) {
          const b = cs[j];
          if (b.x - a.x > (a.r + widest) * 0.8) break;
          const gap = Math.hypot(a.x - b.x, a.y - b.y) - (a.r + b.r) * 0.8;
          if (gap >= 0) continue;
          const forA = !worst.has(a) || gap < worst.get(a).gap, forB = !worst.has(b) || gap < worst.get(b).gap;
          if (!forA && !forB) continue;
          const pair = { a, b, gap };
          if (forA) worst.set(a, pair);
          if (forB) worst.set(b, pair);
        }
      }
      if (!worst.size) break;
      const pairs = [...new Set(worst.values())].sort((p, q) => p.gap - q.gap), limit = pairs[0].gap * 0.75;
      const groups = new Map(), taken = new Set();   // circle → itself and what it takes in · the ones taken
      for (const { a, b, gap } of pairs) {
        if (gap > limit) break;
        if (taken.has(a) || taken.has(b)) continue;
        const hub = groups.has(a) ? a : groups.has(b) ? b : a.value >= b.value ? a : b, other = hub === a ? b : a;
        if (groups.has(other)) continue;
        if (!groups.has(hub)) groups.set(hub, [hub]);
        groups.get(hub).push(other);
        taken.add(other);
      }
      cs = cs.filter(c => !taken.has(c) && !groups.has(c)).concat([...groups.values()].map(join));
      size();
    }
    // back to world fractions, so panning never has to join them again; small ones on top
    return cs.map(c => ({ x: c.x / scale, y: c.y / scale, r: c.r, value: c.value, rows: c.rows })).sort((a, b) => b.r - a.r);
  }

  /** The pan-and-zoom box. onPick(circle) when a circle is tapped, onIdle() for a tap on the map. */
  function createMap(box, { label, tip, name, onPick, onIdle }) {
    box.innerHTML = `
      <div class="imap-tiles"></div>
      <div class="imap-marks"></div>
      <div class="imap-ctl">
        <button type="button" data-zoom="in" aria-label="Zoom in" title="Zoom in">+</button>
        <button type="button" data-zoom="out" aria-label="Zoom out" title="Zoom out">−</button>
        <button type="button" data-zoom="fit" aria-label="Show every job" title="Show every job">⤢</button>
      </div>
      <div class="imap-hint" aria-hidden="true">Click the map, then scroll to zoom</div>
      <div class="imap-offline" role="status" hidden>The map picture needs a connection. Your jobs and totals are still right.</div>
      <a class="imap-credit" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>
      <div class="imap-card" hidden></div>`;
    const tileBox = box.querySelector(".imap-tiles"), markBox = box.querySelector(".imap-marks");
    const v = { x: worldX(-78.2), y: worldY(38.2), z: 6 };   // the mid-Atlantic, until there is something to show
    let points = [], office = null, touched = false;

    /* ---- tiles ---- */
    const tiles = new Map();   // "z/x/y" → {img, z, x, y, state}
    let busy = false;          // mid-gesture: move the tiles that are there, fetch none
    function drawTiles(W, H, left, top, scale) {
      const z = clamp(Math.round(v.z + (window.devicePixelRatio > 1 ? 0.3 : 0)), MIN_Z, 19), n = 2 ** z, size = scale / n;
      const want = new Set();
      if (!busy) {
        for (let y = Math.max(0, Math.floor(top / size)); y <= Math.min(n - 1, Math.floor((top + H) / size)); y++) {
          for (let x = Math.floor(left / size); x <= Math.floor((left + W) / size); x++) {
            const id = `${z}/${x}/${y}`;
            want.add(id);
            if (tiles.has(id)) continue;
            const img = new Image();
            const t = { img, z, x, y, state: "loading" };
            img.alt = ""; img.decoding = "async"; img.draggable = false;
            img.onload = () => { t.state = "ok"; img.classList.add("on"); settle(); };
            img.onerror = () => { t.state = "failed"; settle(); };
            img.src = `https://tile.openstreetmap.org/${z}/${((x % n) + n) % n}/${y}.png`;
            tiles.set(id, t);
            tileBox.appendChild(img);
          }
        }
        wanted = want;
      }
      for (const [id, t] of tiles) {
        if (!busy && !want.has(id) && t.z === z) { drop(id, t); continue; }
        // rounded edges, so neighbours always meet: no hairlines between tiles
        const s = scale / 2 ** t.z, L = Math.round(t.x * s - left), T = Math.round(t.y * s - top);
        t.img.style.transform = `translate(${L}px,${T}px)`;
        t.img.style.width = Math.round((t.x + 1) * s - left) - L + "px";
        t.img.style.height = Math.round((t.y + 1) * s - top) - T + "px";
        t.img.style.zIndex = t.z === z ? 1 : 0;
      }
      if (!busy) settle();
    }
    let wanted = new Set();
    const drop = (id, t) => { t.img.onload = t.img.onerror = null; t.img.remove(); tiles.delete(id); };
    /** Once the current tiles are in, the ones from the last zoom underneath can go. */
    function settle() {
      const now = [...wanted].map(id => tiles.get(id)).filter(Boolean);
      if (now.some(t => t.state === "loading")) return;
      for (const [id, t] of tiles) if (!wanted.has(id)) drop(id, t);
      box.querySelector(".imap-offline").hidden = !(now.length && now.every(t => t.state === "failed"));
    }
    const retryTiles = () => { for (const [id, t] of tiles) if (t.state === "failed") drop(id, t); draw(); };

    /* ---- circles ---- */
    let shown = [], shownFor = "", picked = null, dataRev = 0;
    // a digit is about 7px wide, the point half that
    const fits = (t, r) => t.length * 7.2 - (t.includes(".") ? 3.8 : 0) <= r * 2 - 6;
    function drawMarks(W, H, left, top, scale) {
      const step = Math.round(v.z * 2) / 2, id = `${step}|${dataRev}|${W < 560}`;
      if (id !== shownFor) {
        shownFor = id;
        shown = circles(points, step, W < 560 ? 30 : 36);
        markBox.innerHTML = (office ? `<div class="imap-office" title="Your office" aria-label="Your office"><span>🏠</span></div>` : "") +
          shown.map((c, i) => {
            const text = label(c).find(t => fits(t, c.r)) || "";   // only what fits inside
            return `<button type="button" class="imap-dot" data-i="${i}" data-tip="${esc(tip(c))}" aria-label="${esc(name(c))}" style="width:${(c.r * 2).toFixed(1)}px;height:${(c.r * 2).toFixed(1)}px">${esc(text)}</button>`;
          }).join("");
        if (window.matchMedia("(hover: hover)").matches) Charts.bindTooltips(markBox);
        const again = picked && shown.findIndex(c => c.rows.some(r => r.w.id === picked));
        if (again > -1) mark(again);
      }
      markBox.querySelectorAll(".imap-dot").forEach(el => {
        const c = shown[el.dataset.i], x = c.x * scale - left, y = c.y * scale - top;
        el.style.transform = `translate(${(x - c.r).toFixed(1)}px,${(y - c.r).toFixed(1)}px)`;
        el.hidden = x < -c.r || y < -c.r || x > W + c.r || y > H + c.r;
      });
      const home = markBox.querySelector(".imap-office");
      if (home) home.style.transform = `translate(${Math.round(office.x * scale - left - 13)}px,${Math.round(office.y * scale - top - 13)}px)`;
    }
    const mark = i => markBox.querySelectorAll(".imap-dot").forEach(el => el.classList.toggle("on", Number(el.dataset.i) === i));
    const unmark = () => { picked = null; mark(-1); };

    /* ---- the view ---- */
    let queued = 0;
    function draw() {
      const W = box.clientWidth, H = box.clientHeight;
      if (!W || !H) return;
      v.z = clamp(v.z, MIN_Z, MAX_Z); v.y = clamp(v.y, 0.02, 0.98);
      const scale = TILE * 2 ** v.z, left = v.x * scale - W / 2, top = v.y * scale - H / 2;
      drawTiles(W, H, left, top, scale);
      drawMarks(W, H, left, top, scale);
    }
    const redraw = () => { if (!queued) queued = requestAnimationFrame(() => { queued = 0; draw(); }); };

    /** Zoom while the spot under (px, py) stays where it is. */
    function zoomAt(z, px, py) {
      const W = box.clientWidth, H = box.clientHeight, was = TILE * 2 ** v.z;
      const ax = v.x + (px - W / 2) / was, ay = v.y + (py - H / 2) / was;
      v.z = clamp(z, MIN_Z, MAX_Z);
      const now = TILE * 2 ** v.z;
      v.x = ax - (px - W / 2) / now; v.y = ay - (py - H / 2) / now;
    }
    let anim = 0;
    /** Glide to a view (at once when the device asks for less motion). */
    function glide(to) {
      cancelAnimationFrame(anim);
      const from = { ...v }, start = performance.now();
      const ms = window.matchMedia("(prefers-reduced-motion: reduce)").matches || document.hidden ? 0 : 260;
      const step = t => {
        const k = ms ? clamp((t - start) / ms, 0, 1) : 1, e = 1 - (1 - k) ** 3;
        // the centre follows the zoom, so the target grows from where it is instead of sliding past
        const span = 2 ** -from.z - 2 ** -to.z, z = from.z + (to.z - from.z) * e;
        const f = Math.abs(span) > 1e-12 ? (2 ** -from.z - 2 ** -z) / span : e;
        v.z = z; v.x = from.x + (to.x - from.x) * f; v.y = from.y + (to.y - from.y) * f;
        busy = k < 1;
        draw();
        if (k < 1) anim = requestAnimationFrame(step);
      };
      if (ms) anim = requestAnimationFrame(step); else step(start);
    }
    /** The view that shows all of these at once. */
    function framing(ps) {
      const W = box.clientWidth || 600, H = box.clientHeight || 420, pad = Math.min(56, W * 0.12);
      const xs = ps.map(p => p.x), ys = ps.map(p => p.y);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      const z = Math.min(Math.log2((W - 2 * pad) / TILE / Math.max(x1 - x0, 1e-9)), Math.log2((H - 2 * pad) / TILE / Math.max(y1 - y0, 1e-9)));
      return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, z: Math.floor(clamp(z, MIN_Z, ps.length > 1 ? 13 : 11) * 4) / 4 };
    }
    function fit(ps = points, { smooth = true } = {}) {
      if (!ps.length) return;
      const to = framing(ps);
      if (smooth) glide(to); else { cancelAnimationFrame(anim); busy = false; Object.assign(v, to); draw(); }
    }

    /* ---- mouse, touch, keyboard ---- */
    const at = e => { const b = box.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
    const chrome = e => e.target.closest(".imap-ctl,.imap-card,.imap-credit");
    const fingers = new Map();
    let moved = false, first = null, pinch = null, active = false, lastTap = null, wheelTimer = 0;
    box.addEventListener("pointerdown", e => {
      if (chrome(e) || (e.pointerType === "mouse" && e.button !== 0)) return;
      cancelAnimationFrame(anim); busy = false;
      active = true;
      if (e.isPrimary) { fingers.clear(); pinch = null; }   // the first finger down: any other is long gone
      fingers.set(e.pointerId, at(e));
      if (fingers.size === 1) { moved = false; first = at(e); }
      if (fingers.size === 2) {
        const [a, b] = [...fingers.values()], scale = TILE * 2 ** v.z, mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, z: v.z, x: v.x + (mx - box.clientWidth / 2) / scale, y: v.y + (my - box.clientHeight / 2) / scale };
        moved = touched = true;
        // both fingers belong to the map from here on: the circle one of them started on goes
        // when the zoom redraws them, and its lift would never be heard
        for (const id of fingers.keys()) { try { box.setPointerCapture(id); } catch (err) { /* already up */ } }
      }
    });
    box.addEventListener("pointermove", e => {
      if (!fingers.has(e.pointerId)) return;
      const p = at(e), was = fingers.get(e.pointerId);
      if (!moved) {
        if (Math.hypot(p.x - first.x, p.y - first.y) < 6) return;   // a tap wobbles; a drag goes somewhere
        moved = touched = true;
        try { box.setPointerCapture(e.pointerId); } catch (err) { /* the finger is already up */ }
        box.classList.add("dragging");
      }
      fingers.set(e.pointerId, p);
      if (pinch && fingers.size >= 2) {
        const [a, b] = [...fingers.values()];
        v.z = clamp(pinch.z + Math.log2((Math.hypot(a.x - b.x, a.y - b.y) || 1) / pinch.d), MIN_Z, MAX_Z);
        const scale = TILE * 2 ** v.z;
        v.x = pinch.x - ((a.x + b.x) / 2 - box.clientWidth / 2) / scale;
        v.y = pinch.y - ((a.y + b.y) / 2 - box.clientHeight / 2) / scale;
        busy = true;
      } else {
        const scale = TILE * 2 ** v.z;
        v.x -= (p.x - was.x) / scale; v.y -= (p.y - was.y) / scale;
      }
      redraw();
    });
    const lift = e => {
      if (!fingers.delete(e.pointerId)) return;
      if (fingers.size < 2 && pinch) { pinch = null; busy = false; redraw(); }
      if (fingers.size) return;
      box.classList.remove("dragging");
      if (moved) { setTimeout(() => { moved = false; }, 60); return; }   // outlasts the click that ends a drag
      if (e.type !== "pointerup" || e.target.closest(".imap-dot")) return;
      const p = at(e), now = performance.now();
      if (lastTap && now - lastTap.t < 320 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 30) {   // double tap: closer
        lastTap = null; touched = true;
        const to = { ...v };
        zoomAt(Math.round(v.z) + 1, p.x, p.y);
        const target = { ...v }; Object.assign(v, to); glide(target);
      } else { lastTap = { ...p, t: now }; onIdle(); }
    };
    box.addEventListener("pointerup", lift);
    box.addEventListener("pointercancel", lift);
    box.addEventListener("pointerleave", e => { if (e.pointerType === "mouse" && !fingers.size) active = false; });
    box.addEventListener("click", e => { if (moved) { e.stopPropagation(); e.preventDefault(); } }, true);
    box.addEventListener("wheel", e => {
      if (chrome(e) && e.target.closest(".imap-card")) return;
      if (!e.ctrlKey && !active) {   // the page keeps scrolling past the map until the map has been clicked
        box.classList.add("hint");
        clearTimeout(wheelTimer); wheelTimer = setTimeout(() => box.classList.remove("hint"), 1300);
        return;
      }
      e.preventDefault();
      box.classList.remove("hint");
      cancelAnimationFrame(anim);
      const p = at(e), lines = e.deltaMode === 1 ? 24 : 1;   // Firefox counts lines
      touched = true; busy = true;
      zoomAt(v.z - clamp(e.deltaY * lines, -120, 120) * (e.ctrlKey ? 0.012 : 0.004), p.x, p.y);
      redraw();
      clearTimeout(wheelTimer); wheelTimer = setTimeout(() => { busy = false; redraw(); }, 160);
    }, { passive: false });
    box.addEventListener("keydown", e => {
      if (e.key === "Escape") { onIdle(); return; }
      if (e.target !== box) return;
      const by = 90 / (TILE * 2 ** v.z);
      const move = { ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, -by], ArrowDown: [0, by] }[e.key];
      if (move) { v.x += move[0]; v.y += move[1]; redraw(); }
      else if (e.key === "+" || e.key === "=") glide({ ...v, z: clamp(Math.round(v.z) + 1, MIN_Z, MAX_Z) });
      else if (e.key === "-") glide({ ...v, z: clamp(Math.round(v.z) - 1, MIN_Z, MAX_Z) });
      else if (e.key === "0") fit();
      else return;
      touched = true;
      e.preventDefault();
    });
    box.querySelector(".imap-ctl").addEventListener("click", e => {
      const b = e.target.closest("[data-zoom]");
      if (!b) return;
      if (b.dataset.zoom === "fit") { touched = false; fit(); return; }
      touched = true;
      glide({ ...v, z: clamp(Math.round(v.z) + (b.dataset.zoom === "in" ? 1 : -1), MIN_Z, MAX_Z) });
    });
    markBox.addEventListener("click", e => {
      const b = e.target.closest(".imap-dot");
      if (!b) return;
      const c = shown[b.dataset.i];
      mark(Number(b.dataset.i)); picked = c.rows[0].w.id;
      onPick(c);
    });
    // (a phone turned sideways: every job stays in view, unless you've moved the map yourself)
    if (window.ResizeObserver) new ResizeObserver(() => { if (points.length && !touched) fit(points, { smooth: false }); else redraw(); }).observe(box);

    return {
      /** New data; the view follows it until the user has moved the map. */
      setPoints(ps) { points = ps; dataRev++; if (ps.length && !touched) fit(ps, { smooth: false }); else draw(); },
      setOffice(p) { office = p; dataRev++; if (!points.length && !touched) Object.assign(v, { x: p.x, y: p.y, z: 8 }); draw(); },
      fit(ps) { touched = true; fit(ps); },
      /** Slide the map so the card that just opened doesn't cover the circle it is about. */
      reveal(c, panel) {
        const W = box.clientWidth, H = box.clientHeight, scale = TILE * 2 ** v.z;
        const x = (c.x - v.x) * scale + W / 2, y = (c.y - v.y) * scale + H / 2, top = panel.offsetTop;
        if (y + c.r < top - 4 || x - c.r > panel.offsetLeft + panel.offsetWidth + 4) return;
        const free = Math.max(top / 2, c.r + 6);
        touched = true;
        glide({ x: v.x, y: v.y + (y - free) / scale, z: v.z });
      },
      zoomTo(c) { touched = true; const to = framing(c.rows); glide({ ...to, z: Math.max(to.z, Math.min(v.z + 1, MAX_Z)) }); },
      view: () => ({ ...v, touched }),
      restore(saved) { Object.assign(v, { x: saved.x, y: saved.y, z: saved.z }); touched = true; draw(); },
      retryTiles,
      /** Can this circle still come apart by zooming in? */
      splits: c => c.rows.some(r => r.x !== c.rows[0].x || r.y !== c.rows[0].y) && v.z < MAX_Z - 0.5,
      unmark,
    };
  }

  return { placeAll, spotOf, lookAgain, forget, jobRows, byArea, createMap, circles, areaOf, worldX, worldY, shortMoney, jobsWord };
})();

Views.map = (() => {
  const esc = U.escapeHtml, { jobsWord, spotOf } = IncomeMap;
  // what's chosen on the page lasts while the app is open
  let mode = "income", span = "year", openAreas = false, drawing = 0;
  let current = null;   // {map, key, lookUp} of the page last drawn: key says what it showed
  window.addEventListener("online", () => { if (current) { current.map.retryTiles(); current.lookUp(); } });

  function render(el) {
    const mine = ++drawing;   // a newer drawing of the page retires this one's lookups
    const year = App.viewYear(), period = span === "all" ? null : year;
    // where the map was, so opening a job and coming back (or a sync redrawing the page) doesn't lose the place
    const key = `${mode}|${period}`, was = current && current.key === key ? current.map.view() : null;
    const { rows, total, came, back, loose } = IncomeMap.jobRows(mode, period);
    const money = v => U.money(v, { cents: false });
    const when = period ? `in ${period}` : "in all years";
    const show = v => (mode === "income" ? money(v) : jobsWord(v));
    const share = v => (came > 0 ? U.pct(v / came * 100, 0) : "");

    el.innerHTML = UI.pageHeader("Income Map",
      "Where your work is, by each job's loss location.", App.yearPickerHtml()) + `
      <div class="imap-bar">
        <div class="seg" role="group" aria-label="What the circles show">
          <button type="button" data-mode="income" aria-pressed="${mode === "income"}">💵 Income</button>
          <button type="button" data-mode="claims" aria-pressed="${mode === "claims"}">📋 Claims</button>
        </div>
        <div class="seg" role="group" aria-label="Which years">
          <button type="button" data-span="year" aria-pressed="${span === "year"}">${year}</button>
          <button type="button" data-span="all" aria-pressed="${span === "all"}">All years</button>
        </div>
      </div>
      <p class="imap-lead" id="imap-lead"></p>
      <div class="imap-layout">
        <div class="card imap-panel">
          <div class="imap" id="imap" tabindex="0" role="group" aria-label="Map of your jobs. Arrow keys move it, plus and minus zoom."></div>
          <div class="imap-foot">
            <div id="imap-progress" role="status"></div>
            <div class="imap-key">${mode === "income" ? "Each circle is money received: the bigger the circle, the more came in." : "Each circle is jobs you were assigned: the bigger the circle, the more there were."} Jobs close together share one until you zoom in. Tap a circle to see its jobs.</div>
          </div>
        </div>
        <div class="card">
          <div class="card-title">${mode === "income" ? "Income" : "Claims"} by county or city</div>
          <div id="imap-areas"></div>
        </div>
      </div>
      <div id="imap-missing"></div>
      <p class="imap-privacy">To place a job, only its loss address is sent to OpenStreetMap's free address lookup, the one the mileage tool uses (your office address too, for the 🏠). Each address is looked up once and its spot stays on this device.</p>`;

    el.querySelectorAll("[data-mode]").forEach(b => b.addEventListener("click", () => { mode = b.dataset.mode; App.rerender(); }));
    el.querySelectorAll("[data-span]").forEach(b => b.addEventListener("click", () => { span = b.dataset.span; App.rerender(); }));

    const box = el.querySelector("#imap"), card = () => box.querySelector(".imap-card");
    const sumOf = c => ({ n: c.rows.length, income: U.sum(c.rows, r => r.income) });
    const areaText = c => {
      const a = IncomeMap.byArea(c.rows).map(x => x.name);   // biggest first
      return a.length > 2 ? `${a[0]} and ${a.length - 1} more areas` : a.join(" and ");
    };
    const describe = c => { const s = sumOf(c); return `${areaText(c)}: ${jobsWord(s.n)}, ${money(s.income)} received`; };
    const map = IncomeMap.createMap(box, {
      label: c => (mode === "income" ? [IncomeMap.shortMoney(c.value), IncomeMap.shortMoney(c.value).slice(1)] : [String(c.value)]),   // "$1.5k", else "1.5k"
      tip: describe, name: describe,
      onPick: openCard, onIdle: closeCard,
    });

    function closeCard() { card().hidden = true; map.unmark(); }
    /** The jobs behind a circle. */
    function openCard(c) {
      const s = sumOf(c), out = card(), list = U.sortBy(c.rows, r => (mode === "income" ? r.income : r.w.dateAssigned || ""), -1);
      out.innerHTML = `
        <div class="imap-card-top">
          <div><strong>${esc(areaText(c))}</strong><span>${jobsWord(s.n)} · ${money(s.income)} received ${when}</span></div>
          <button type="button" class="modal-close" aria-label="Close">×</button>
        </div>
        <div class="imap-card-list">${list.map(r => `
          <button type="button" data-job="${esc(r.w.id)}">
            <span><strong>${esc(r.w.woNumber || r.w.projectNumber || "Job")}</strong> ${esc(r.w.insuredName || Store.clientName(r.w.clientId))}
              <small>${esc(r.address)}${r.spot.approx ? " · placed near, the exact address isn't on the map" : ""}</small></span>
            <span>${r.income > 0.005 ? money(r.income) : UI.statusBadge(SCHEMA.workOrderStatuses, r.w.status)}</span>
          </button>`).join("")}</div>
        ${map.splits(c) ? `<button type="button" class="btn btn-sm" data-closer>🔍 Zoom in here</button>` : ""}`;
      out.hidden = false;
      map.reveal(c, out);
      out.querySelector(".modal-close").addEventListener("click", closeCard);
      out.querySelectorAll("[data-job]").forEach(b => b.addEventListener("click", () => { const w = Store.get("workOrder", b.dataset.job); if (w) WO.openDetail(w); }));
      const closer = out.querySelector("[data-closer]");
      if (closer) closer.addEventListener("click", () => { closeCard(); map.zoomTo(c); });
    }

    /** Everything that depends on which jobs have a spot so far. */
    let running = false;
    function paint() {
      const placed = [], noAddress = [], notFound = [], waiting = [];
      for (const r of rows) {
        const spot = spotOf(r.address);
        if (!r.address) noAddress.push(r);
        else if (!spot) waiting.push(r);
        else if (spot.miss) notFound.push(r);
        else placed.push({ ...r, spot, x: IncomeMap.worldX(spot.lon), y: IncomeMap.worldY(spot.lat) });
      }
      map.setPoints(placed);

      const areas = IncomeMap.byArea(placed), top = areas[0];
      const lead = el.querySelector("#imap-lead");
      if (!rows.length) lead.textContent = mode === "income" ? `No income tied to a job ${when} yet.` : `No jobs assigned ${when} yet.`;
      else if (!top) lead.textContent = waiting.length ? "Finding your jobs on the map…" : "None of these jobs could be placed on the map.";
      else lead.innerHTML = (mode === "income"
        ? `<strong>${esc(top.name)}</strong> brought in the most: ${money(top.value)} of the ${money(came)} received ${when} (${share(top.value)}), from ${jobsWord(top.rows.length)}.`
        : `<strong>${esc(top.name)}</strong> has the most claims: ${top.value} of ${jobsWord(total)} assigned ${when} (${share(top.value)}).`) + (waiting.length ? " <span>(so far)</span>" : "");

      // the ranked list — the same numbers as the circles, in words
      const box2 = el.querySelector("#imap-areas"), few = openAreas ? areas : areas.slice(0, 8);
      box2.innerHTML = few.map((a, i) => `
        <button type="button" class="imap-area" data-area="${i}">
          <span class="imap-area-top"><span>${esc(a.name)}</span><span>${show(a.value)} <small>${mode === "income" ? jobsWord(a.rows.length) : money(a.income)}</small></span></span>
          <span class="imap-track"><span style="width:${Math.max(1.5, a.value / top.value * 100).toFixed(1)}%"></span></span>
        </button>`).join("") +
        (areas.length > few.length ? `<button type="button" class="btn btn-sm btn-ghost" id="imap-more">Show all ${areas.length} areas</button>` : "") ||
        `<div class="empty-state" style="padding:24px"><div class="es-sub">Nothing to list yet.</div></div>`;
      box2.querySelectorAll("[data-area]").forEach(b => b.addEventListener("click", () => {
        closeCard();
        map.fit(areas[b.dataset.area].rows);
        if (box.getBoundingClientRect().top < 0 || window.innerWidth <= 900) box.scrollIntoView({ block: "center", behavior: "smooth" });
      }));
      const more = box2.querySelector("#imap-more");
      if (more) more.addEventListener("click", () => { openAreas = true; paint(); });

      // what isn't on the map, so the totals always add up
      const off = [...noAddress.map(r => [r, "no loss address on the job"]), ...notFound.map(r => [r, "OpenStreetMap doesn't know this address"]),
        ...back.map(r => [r, "more was paid back than came in"])];
      const offMoney = U.sum(off, ([r]) => r.income) + loose.amount;
      const missing = el.querySelector("#imap-missing");
      missing.innerHTML = off.length || loose.count ? `
        <div class="card">
          <div class="card-title">Not on the map${mode === "income" && Math.abs(offMoney) > 0.005 ? ` — ${money(offMoney)}` : ""}</div>
          <div class="card-sub">${mode === "income" ? "Counted in your income as usual; there's just no place to put it." : "Counted as usual; there's just no place to put them."}</div>
          ${off.map(([r, why]) => `<button type="button" class="imap-off" data-job="${esc(r.w.id)}"><span><strong>${esc(r.w.woNumber || r.w.projectNumber || "Job")}</strong> ${esc(Store.clientName(r.w.clientId))} <small>${why}${r.address ? `: ${esc(r.address)}` : ""}</small></span><span>${Math.abs(r.income) > 0.005 ? money(r.income) : ""}</span></button>`).join("")}
          ${loose.count ? `<button type="button" class="imap-off" data-income><span><strong>${loose.count} income ${loose.count > 1 ? "entries" : "entry"}</strong> <small>not linked to a job</small></span><span>${money(loose.amount)}</span></button>` : ""}
          ${notFound.length ? `<button type="button" class="btn btn-sm" id="imap-again" style="margin-top:10px" ${running ? "disabled" : ""}>Look for ${notFound.length > 1 ? "them" : "it"} again</button>` : ""}
        </div>` : "";
      missing.querySelectorAll("[data-job]").forEach(b => b.addEventListener("click", () => { const w = Store.get("workOrder", b.dataset.job); if (w) WO.openDetail(w); }));
      const inc = missing.querySelector("[data-income]");
      if (inc) inc.addEventListener("click", () => App.go("income", { freshLists: true }));
      const again = missing.querySelector("#imap-again");
      if (again) again.addEventListener("click", () => lookUp(notFound.map(r => r.address)));

      progress(waiting.length, rows.length - noAddress.length);
      return waiting;
    }
    function progress(left, of, problem = "") {
      const p = el.querySelector("#imap-progress");
      p.innerHTML = !left ? "" : problem
        ? `<span>${esc(problem)}</span> <button type="button" class="btn btn-sm" id="imap-retry">Try again</button>`
        : `<span>Placing your jobs: ${of - left} of ${of}</span><span class="imap-track"><span style="width:${((of - left) / of * 100).toFixed(1)}%"></span></span>`;
      const retry = p.querySelector("#imap-retry");
      if (retry) retry.addEventListener("click", () => lookUp());
    }

    /** Find the jobs that have no spot yet (again: addresses to look for once more). */
    async function lookUp(again = []) {
      if (running) return;
      running = true;
      const alive = () => mine === drawing && el.contains(box);
      try {
        again.forEach(IncomeMap.lookAgain);
        const todo = [...new Set(rows.map(r => r.address).filter(a => a && !spotOf(a)))];
        if (office && !spotOf(office)) todo.push(office);   // last: the jobs matter more
        const result = await IncomeMap.placeAll(todo, alive, () => { paint(); showOffice(); });
        running = false;
        if (!alive()) return;
        const left = paint();
        if (result === "offline" && left.length) progress(left.length, rows.length, `Couldn't reach OpenStreetMap: ${jobsWord(left.length)} still to place.`);
        if (result === "done" && again.length) {
          const found = again.filter(a => !(spotOf(a) || {}).miss).length;
          UI.toast(found ? `Found ${found} of ${again.length} on the map` : "Still not found. Check the address on the job.", found ? "success" : "default", 4000);
        }
      } finally { running = false; }
    }

    const office = Store.officeAddress();
    const showOffice = () => { const s = spotOf(office); if (s && !s.miss) map.setOffice({ x: IncomeMap.worldX(s.lon), y: IncomeMap.worldY(s.lat) }); };
    current = { map, key, lookUp: () => lookUp() };
    showOffice();
    paint();
    if (was && was.touched) map.restore(was);
    lookUp();
  }

  return { title: "Income Map", render };
})();
