/* =========================================================
   views/map.js — Income Map: the money you received, or the
   claims you were sent, drawn where each loss was.

   No map library: a small pan-and-zoom map over
   OpenStreetMap's tiles. Each job's loss address is looked up
   once (the lookup the mileage tool uses, one a second). The
   U.S. Census Bureau's public map service then says which
   county that spot is in, and gives the county's outline.
   Spots and outlines are kept on this device only — never
   synced, never written to the job.
   ========================================================= */
"use strict";

window.Views = window.Views || {};

const IncomeMap = (() => {
  const esc = U.escapeHtml;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const jobsWord = n => `${n} job${n === 1 ? "" : "s"}`;

  /* Positions are "world" fractions, 0…1 across the whole earth (the standard web map
     projection); a view is a centre plus a zoom, where zoom z makes the world 256·2^z px wide. */
  const TILE = 256, MIN_Z = 2, MAX_Z = 17;   // (2: Hawaii to Maine fits across a phone; a wider map stops sooner, see minZ)
  const worldX = lon => (lon + 180) / 360;
  const worldY = lat => {
    const s = Math.sin(clamp(lat, -85, 85) * Math.PI / 180);
    return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
  };

  /* ================= Where each address is ================= */
  const PLACES_KEY = "anstett_map_places_v1";
  let places = null;   // address (lower case) → {lat, lon, area, approx, fips} or {miss: true}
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
  const spotOf = address => (address ? known()[address.toLowerCase()] : undefined);
  /** Forget that an address wasn't found, here and in this visit's answers, so it is asked for again. */
  function lookAgain(address) {
    delete known()[address.toLowerCase()];
    for (const q in U._geoCache) if (!U._geoCache[q]) delete U._geoCache[q];
  }

  /** "Fairfax County, VA" — or the city, where a city belongs to no county (Richmond, Baltimore, DC).
      Only until the Census Bureau has named the county: its name is the one that stays. */
  function areaOf(found, address) {
    const a = found || {};
    const state = String(a["ISO3166-2-lvl4"] || "").replace(/^US-/, "") || SCHEMA.stateFromAddress(address);
    const typed = address.split(",").map(s => s.trim()).filter(Boolean);
    const place = a.county || a.city || a.town || a.village || a.municipality || a.hamlet || (typed.length > 1 ? typed[typed.length - 2] : "");
    return [place, state].filter(Boolean).join(", ") || "Area unknown";
  }

  /* ================= County outlines =================
     One per county the jobs are in, from the Census Bureau, simplified to a few hundred points.
     They live in the browser's database, apart from the books: they are bulky, and can always
     be fetched again. */
  const SHAPE_DB = "anstett_map_shapes", SHAPE_STORE = "counties";
  const SIMPLER = 0.002;       // degrees: how far a simplified outline may stray from the real county line
  const shapes = new Map();    // fips → {fips, name, rings: [[x, y, x, y, …] in world fractions], box: [x0, y0, x1, y1]}
  function shapeStore(mode, fn) {
    return new Promise((resolve, reject) => {
      let open;
      try { open = indexedDB.open(SHAPE_DB, 1); } catch (e) { reject(e); return; }
      open.onupgradeneeded = () => open.result.createObjectStore(SHAPE_STORE, { keyPath: "fips" });
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        try {
          const tx = db.transaction(SHAPE_STORE, mode), req = fn(tx.objectStore(SHAPE_STORE));
          tx.oncomplete = () => { db.close(); resolve(req && req.result); };
          tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
        } catch (e) { db.close(); reject(e); }
      };
    });
  }
  /** A saved or just-fetched outline ({fips, name, rings: [[lon, lat, lon, lat, …]]}) → ready to draw. */
  function useShape(rec) {
    const rings = [], box = [1, 1, 0, 0];
    for (const ring of rec.rings || []) {
      if (ring.length < 6) continue;
      const out = new Array(ring.length);
      for (let i = 0; i < ring.length; i += 2) {
        const x = worldX(ring[i]), y = worldY(ring[i + 1]);
        out[i] = x; out[i + 1] = y;
        box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y);
      }
      rings.push(out);
    }
    if (rings.length) shapes.set(rec.fips, { fips: rec.fips, name: rec.name, rings, box });
  }
  let shapesRead = null, shapesIn = false;
  /** The outlines saved on this device, read once. Never fails: the map works without them. */
  function ready() {
    if (!shapesRead) shapesRead = shapeStore("readonly", s => s.getAll()).then(all => { (all || []).forEach(useShape); }).catch(() => {}).then(() => { shapesIn = true; });
    return shapesRead;
  }
  /* A spot can say which county it is in while that county's outline isn't on this device: saving
     the outline failed (a private window, no room, the app closed in between), or the browser
     emptied its database. Such a county was never shaded again. Once the saved outlines have been
     read, a county without one is asked for again: once a visit, in case it has none to give. */
  const asked = new Set();
  const lacksShape = s => shapesIn && !!s.fips && s.fips !== "-" && !shapes.has(s.fips) && !asked.has(s.fips);
  /** Is a spot inside an outline? A city cut out of its county is a hole, and counts as outside. */
  function inShape(s, x, y) {
    if (x < s.box[0] || x > s.box[2] || y < s.box[1] || y > s.box[3]) return false;
    let inside = false;
    for (const r of s.rings) {
      for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
        const xi = r[i], yi = r[i + 1], xj = r[j], yj = r[j + 1];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
      }
    }
    return inside;
  }
  /** How far a spot is from an outline's nearest edge. */
  function edgeGap(s, x, y) {
    let best = Infinity;
    for (const r of s.rings) {
      for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
        const ax = r[j], ay = r[j + 1], dx = r[i] - ax, dy = r[i + 1] - ay, len = dx * dx + dy * dy;
        const t = len ? clamp(((x - ax) * dx + (y - ay) * dy) / len, 0, 1) : 0;
        best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
      }
    }
    return best;
  }

  // the Census Bureau numbers the states
  const STATE_OF = { "01": "AL", "02": "AK", "04": "AZ", "05": "AR", "06": "CA", "08": "CO", "09": "CT", "10": "DE", "11": "DC", "12": "FL",
    "13": "GA", "15": "HI", "16": "ID", "17": "IL", "18": "IN", "19": "IA", "20": "KS", "21": "KY", "22": "LA", "23": "ME", "24": "MD",
    "25": "MA", "26": "MI", "27": "MN", "28": "MS", "29": "MO", "30": "MT", "31": "NE", "32": "NV", "33": "NH", "34": "NJ", "35": "NM",
    "36": "NY", "37": "NC", "38": "ND", "39": "OH", "40": "OK", "41": "OR", "42": "PA", "44": "RI", "45": "SC", "46": "SD", "47": "TN",
    "48": "TX", "49": "UT", "50": "VT", "51": "VA", "53": "WA", "54": "WV", "55": "WI", "56": "WY", "72": "PR" };
  const COUNTY_URL = "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer/1/query";
  /** The county a spot is in, with its outline → {fips, name, rings} or null where there is none
      (open water). Only the spot is sent, never the address. Throws when the service can't be reached. */
  async function countyAt(lat, lon) {
    // (it gives up after 12 seconds: every address still to place waits behind this answer)
    const res = await U._getJson(`${COUNTY_URL}?geometry=${lon.toFixed(5)},${lat.toFixed(5)}&geometryType=esriGeometryPoint&inSR=4326&spatialRel=esriSpatialRelIntersects` +
      `&outFields=NAME,BASENAME,LSADC,STATE,GEOID&returnGeometry=true&maxAllowableOffset=${SIMPLER}&geometryPrecision=4&outSR=4326&f=geojson`);
    if (!res.ok) throw new Error(`County lookup failed (${res.status})`);
    const js = res.json;
    if (!js || js.error || !Array.isArray(js.features)) throw new Error("County lookup failed");
    const f = js.features[0], p = (f && f.properties) || {};
    if (!/^\d{5}$/.test(p.GEOID || "")) return null;
    const g = f.geometry || {}, polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
    // a city that is its own county goes by its plain name ("Virginia Beach"); a county keeps the word
    const name = p.GEOID === "11001" ? "Washington" : p.LSADC === "25" ? p.BASENAME : p.NAME;
    return { fips: p.GEOID, name: [name, STATE_OF[p.STATE]].filter(Boolean).join(", "), rings: polys.flat().map(ring => ring.flatMap(pt => [pt[0], pt[1]])) };
  }
  let countyRestUntil = 0;   // the Census service didn't answer: not asked again for a few minutes
  const COUNTY_REST = 5 * 60e3;
  const countyResting = () => { const left = countyRestUntil - Date.now(); return left > 0 && left <= COUNTY_REST; };   // (a clock set back doesn't make it rest for ever)
  /* Addresses placed while it rests have no county yet. When the rest is over they are queued
     again by themselves: the map used to stay without their counties until the page was reopened. */
  const later = new Set();
  let restTimer = 0;
  function restCounties() {
    countyRestUntil = Date.now() + COUNTY_REST;
    clearTimeout(restTimer);
    restTimer = setTimeout(() => { const list = [...later]; later.clear(); if (list.length) want(list); }, COUNTY_REST + 1000);
  }
  /** The county for a spot: one whose outline is already here when the spot is well inside it
      (a simplified line can't be trusted right at the border), else asked for.
      gen: the round of work this belongs to. Books erased meanwhile keep nothing from it. */
  async function countyFor(spot, gen = work.gen) {
    await ready();
    const x = worldX(spot.lon), y = worldY(spot.lat), margin = 2.5 * SIMPLER / 360 / Math.cos(spot.lat * Math.PI / 180);
    for (const s of shapes.values()) if (inShape(s, x, y) && edgeGap(s, x, y) > margin) return s;
    const c = await countyAt(spot.lat, spot.lon);
    if (gen !== work.gen) return c;
    if (c) asked.add(c.fips);
    if (c && c.rings.length) {
      useShape(c);
      shapeStore("readwrite", s => s.put(c)).catch(() => { /* a private window, or no room: asked for again next visit (lacksShape) */ });
    }
    return c;
  }

  /* ================= Placing jobs, in the background =================
     One list of addresses still to place, worked through one a second whatever page is open:
     start the map, go and do something else, and it is done when you come back. */
  const work = { queue: [], run: null, gen: 0, problem: "", subs: new Set() };
  const needsWork = address => {
    const s = spotOf(address);
    return !s || (!s.miss && (!s.fips || lacksShape(s)) && !countyResting());
  };
  const tell = () => { for (const fn of [...work.subs]) { try { fn(); } catch (e) { console.warn("Income Map:", e); } } };
  /** Place one address. → false when the lookup can't be reached (try again later). */
  async function placeOne(address, gen) {
    let spot = spotOf(address);
    if (!spot) {
      try {
        const hit = await U.geocodeDetail(address, { near: true });
        const [lon, lat] = hit.coord.split(",").map(Number);
        spot = { lat, lon, area: areaOf(hit.address, address), ...(hit.approx ? { approx: true } : {}) };
      } catch (e) {
        if (!e.notFound) return false;
        spot = { miss: true };
      }
      if (gen !== work.gen) return true;
      remember(address, spot);
    }
    if (!spot.miss && (!spot.fips || lacksShape(spot))) {
      if (countyResting()) later.add(address);
      else {
        try {
          const c = await countyFor(spot, gen);
          if (gen !== work.gen) return true;
          remember(address, { ...spot, fips: c ? c.fips : "-", ...(c ? { area: c.name } : {}) });
        } catch (e) { later.add(address); restCounties(); }   // the map works without counties' outlines
      }
    }
    return true;
  }
  function pump() {
    if (!work.run && work.queue.length) {
      const gen = work.gen;
      let did = false, failed = 0, slice = performance.now();
      work.problem = "";
      work.run = (async () => {
        while (work.queue.length && gen === work.gen) {
          // Answers that need no network come back at once, a whole county's jobs in a row: the
          // page gets a turn between them, or it stood still until the last one was in.
          if (performance.now() - slice > 24) { await new Promise(r => setTimeout(r, 0)); slice = performance.now(); if (gen !== work.gen) return; }
          const address = work.queue[0], ok = await placeOne(address, gen);
          if (gen !== work.gen) return;
          // (the list may have been put in a new order meanwhile: this one leaves it by name)
          work.queue = work.queue.filter(a => a !== address);
          if (!ok) {
            // one address the lookup chokes on must not hold up the rest: it waits at the back
            work.queue.push(address);
            if (++failed > 1 || work.queue.length < 2) { work.problem = "offline"; return; }
            continue;
          }
          failed = 0;
          did = true;
          tell();
        }
      })().catch(e => { console.warn("Income Map:", e); if (gen === work.gen) work.problem = "offline"; })
        .then(() => { if (gen === work.gen) { work.run = null; if (did || work.problem) tell(); } });
    }
    return work.run || Promise.resolve();
  }
  /** Place these addresses, before anything already waiting. → a promise, done when the work
      stops (finished, or the lookup can't be reached). */
  function want(addresses) {
    const first = [...new Set(addresses.filter(a => a && needsWork(a)))], ahead = new Set(first);
    work.queue = first.concat(work.queue.filter(a => !ahead.has(a)));
    return pump();
  }
  const resume = () => { if (work.queue.length) pump(); };
  /** Hear about every address placed. → call the result to stop listening. */
  function watch(fn) { work.subs.add(fn); return () => work.subs.delete(fn); }
  const status = () => ({ busy: !!work.run, problem: work.problem, left: work.queue.length });

  /** Drop every saved spot and outline (Settings → Clear ALL data). */
  function forget() {
    places = {};
    try { localStorage.removeItem(PLACES_KEY); } catch (e) { /* no matter */ }
    work.gen++; work.queue = []; work.run = null; work.problem = "";
    later.clear(); clearTimeout(restTimer); asked.clear();
    shapes.clear();
    shapeStore("readwrite", s => s.clear()).catch(() => { /* no matter */ });
  }

  /* ================= What there is to draw ================= */
  /** One row per job. mode "income": jobs with money received in the year (every year when
      `year` is null), whenever the work was done. mode "claims": jobs assigned in the year.
      only(job): keep just these jobs (a job type, a client); income on no job is then left out.
      → {rows: [{w, address, income, value}], total, loose: {count, amount}: income on no job,
      back: jobs more was paid back on than came in (no circle can show that), came: all that
      came in, before anything paid back} */
  function jobRows(mode, year, only = null) {
    const rows = new Map(), loose = { count: 0, amount: 0 };
    const row = w => {
      if (!rows.has(w.id)) rows.set(w.id, { w, address: WO.routeAddress(w), income: 0, value: 0 });
      return rows.get(w.id);
    };
    for (const r of year ? Store.yearData(year).income : Store.all("income").filter(Store.received)) {
      const w = Store.incomeWorkOrder(r), amount = Number(r.amount) || 0;
      if (w) { if (!only || only(w)) row(w).income += amount; }
      else if (!only) { loose.count++; loose.amount += amount; }
    }
    if (mode === "claims") {
      const mine = Store.all("workOrder").filter(w => (!year || U.yearOf(w.dateAssigned) === Number(year)) && (!only || only(w)));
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
      const a = areas.get(name) || areas.set(name, { name, fips: "", rows: [], value: 0, income: 0 }).get(name);
      a.rows.push(r); a.value += r.value; a.income += r.income;
      if (!a.fips && r.spot.fips && r.spot.fips !== "-") a.fips = r.spot.fips;
    }
    return [...areas.values()].sort((a, b) => b.value - a.value || b.income - a.income || a.name.localeCompare(b.name));
  }

  /* ================= Distances ================= */
  const MILE = 1609.344, EARTH = 6371008.8;   // metres
  /** Straight-line miles between two spots ({lat, lon}). */
  function milesBetween(a, b) {
    const rad = Math.PI / 180, dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * EARTH * Math.asin(Math.min(1, Math.sqrt(h))) / MILE;
  }
  /** Every point `miles` from a spot, starting due north, as world fractions [x, y, x, y, …]. */
  function ringAround(c, miles) {
    const rad = Math.PI / 180, d = miles * MILE / EARTH, lat1 = c.lat * rad, lon1 = c.lon * rad, out = [];
    for (let b = 0; b < 360; b += 4) {
      const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b * rad));
      const lon2 = lon1 + Math.atan2(Math.sin(b * rad) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
      out.push(worldX(lon2 / rad), worldY(lat2 / rad));
    }
    return out;
  }
  /** Three round distances that suit how far most of the work is. */
  const ringMiles = far => (far <= 12 ? [2, 5, 10] : far <= 30 ? [5, 10, 25] : far <= 60 ? [10, 25, 50] : far <= 130 ? [25, 50, 100] : far <= 260 ? [50, 100, 200] : [100, 250, 500]);

  const shortMoney = v => (v >= 999500 ? `$${(v / 1e6).toFixed(1)}M` : v >= 9950 ? `$${Math.round(v / 1000)}k` : v >= 1000 ? `$${(v / 1000).toFixed(1).replace(/\.0$/, "")}k` : `$${Math.round(v)}`);

  /** Is a dialog or a sheet open on top of the page? Its keys are its own. */
  const coveredUp = () => ["modal-root", "sheet-root"].some(id => { const n = document.getElementById(id); return !!n && n.children.length > 0; });

  /* ================= The map itself ================= */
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

  const ICON = {
    fit: `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="10" cy="10" r="2.3" fill="currentColor"/></svg>`,
    rings: `<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="3 2.4"/><circle cx="10" cy="10" r="3.6" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="10" cy="10" r="1.1" fill="currentColor"/></svg>`,
    full: `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M11.5 8.5 17 3m0 0h-4.6M17 3v4.6M8.5 11.5 3 17m0 0h4.6M3 17v-4.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    small: `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M17 3l-5.5 5.5m0 0h4.6M11.5 8.5V3.9M3 17l5.5-5.5m0 0H3.9M8.5 11.5v4.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  };

  /** The pan-and-zoom box. onPick(circle, byKeyboard) when a circle is tapped, onArea(area) when a shaded
      county is, onIdle() for a tap on the bare map, onHover(key) as the mouse crosses counties,
      onControl(name) for the buttons the page looks after ("rings", "full"). */
  function createMap(box, { label, tip, name, areaTip, onPick, onArea, onIdle, onHover, onControl }) {
    box.innerHTML = `
      <div class="imap-tiles"></div>
      <canvas class="imap-areas" aria-hidden="true"></canvas>
      <div class="imap-marks"></div>
      <div class="imap-ctl">
        <button type="button" data-ctl="in" aria-label="Zoom in" title="Zoom in">+</button>
        <button type="button" data-ctl="out" aria-label="Zoom out" title="Zoom out">−</button>
        <button type="button" data-ctl="fit" aria-label="Show every job" title="Show every job">${ICON.fit}</button>
        <button type="button" data-ctl="rings" aria-label="Distance rings around your office" title="Distance rings around your office" aria-pressed="false" hidden>${ICON.rings}</button>
      </div>
      <div class="imap-ctl imap-ctl-left">
        <button type="button" data-ctl="full" aria-label="Full screen" title="Full screen" aria-pressed="false">${ICON.full}</button>
      </div>
      <div class="imap-tip" aria-hidden="true" hidden></div>
      <div class="imap-hint" aria-hidden="true">Click the map, then scroll to zoom</div>
      <div class="imap-offline" role="status" hidden>The map picture needs a connection. Your jobs and totals are still right.</div>
      <a class="imap-credit" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>
      <div class="imap-card" hidden></div>`;
    const tileBox = box.querySelector(".imap-tiles"), markBox = box.querySelector(".imap-marks");
    const canvas = box.querySelector(".imap-areas"), ctx = canvas.getContext && canvas.getContext("2d"), tipBox = box.querySelector(".imap-tip");
    const v = { x: worldX(-78.2), y: worldY(38.2), z: 6 };   // the mid-Atlantic, until there is something to show
    let points = [], office = null, touched = false;
    let areas = [], ringList = [], chosen = "", hovered = "";
    // How far out the map goes: never so far that the world is narrower than the map, which would
    // show a second copy of it (and of nothing else) beside the first.
    const minZ = (W = box.clientWidth) => Math.max(MIN_Z, Math.log2(Math.max(W, TILE) / TILE));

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
      const none = now.length > 0 && now.every(t => t.state === "failed");
      box.querySelector(".imap-offline").hidden = !none;
      box.classList.toggle("bare", none);   // no picture underneath: the counties and circles stand on their own
    }
    const retryTiles = () => { for (const [id, t] of tiles) if (t.state === "failed") drop(id, t); draw(); };

    /* ---- shaded counties and distance rings: one picture, redrawn as the map moves ---- */
    let ink = {};
    function colours() {
      const theme = document.documentElement.getAttribute("data-theme");
      if (ink.theme !== theme) {
        const cs = getComputedStyle(box), get = (n, fallback) => cs.getPropertyValue(n).trim() || fallback;
        ink = { theme, area: get("--area", "3,105,161"), ring: get("--ring", "30,41,59"), halo: get("--halo", "255,255,255"), font: cs.fontFamily || "sans-serif" };
      }
      return ink;
    }
    function drawAreas(W, H, left, top, scale) {
      if (!ctx) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 2), w = Math.round(W * ratio), h = Math.round(H * ratio);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const c = colours(), x0 = left / scale, y0 = top / scale, x1 = (left + W) / scale, y1 = (top + H) / scale;
      // close in, the circles tell the story and the streets need to be read: the shading steps back
      const fade = clamp((12 - v.z) / 3, 0.3, 1);
      ctx.lineJoin = "round";
      const outline = a => {
        ctx.beginPath();
        for (const r of a.shape.rings) {
          ctx.moveTo(r[0] * scale - left, r[1] * scale - top);
          for (let i = 2; i < r.length; i += 2) ctx.lineTo(r[i] * scale - left, r[i + 1] * scale - top);
          ctx.closePath();
        }
      };
      const seen = areas.filter(a => a.shape.box[2] >= x0 && a.shape.box[0] <= x1 && a.shape.box[3] >= y0 && a.shape.box[1] <= y1);
      for (const a of seen) {
        outline(a);
        ctx.fillStyle = `rgba(${c.area},${((0.07 + 0.4 * a.level) * fade).toFixed(3)})`;
        ctx.fill("evenodd");
        ctx.lineWidth = 1;
        ctx.strokeStyle = `rgba(${c.area},.5)`;
        ctx.stroke();
      }
      for (const a of seen) {   // the one pointed at or picked, drawn over its neighbours' borders
        if (a.key !== chosen && a.key !== hovered) continue;
        outline(a);
        ctx.fillStyle = `rgba(${c.area},.12)`;
        ctx.fill("evenodd");
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = `rgba(${c.area},.95)`;
        ctx.stroke();
      }
      if (!office || !ringList.length) return;
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = `rgba(${c.ring},.55)`;
      ctx.setLineDash([5, 5]);
      // Only the part on screen is stroked: close in, a ring is hundreds of thousands of pixels
      // round, and dashing all of it for every frame made the map crawl. Each stretch starts its
      // dashes where the whole ring's would fall, so they sit still as the map moves.
      const inView = (ax, ay, bx, by) => {   // the part of a line that is in the picture → [from, to] as fractions of it
        let t0 = 0, t1 = 1;
        const dx = bx - ax, dy = by - ay;
        for (const [p, q] of [[-dx, ax + 4], [dx, W + 4 - ax], [-dy, ay + 4], [dy, H + 4 - ay]]) {
          if (!p) { if (q < 0) return null; continue; }
          const t = q / p;
          if (p < 0) { if (t > t1) return null; if (t > t0) t0 = t; } else { if (t < t0) return null; if (t < t1) t1 = t; }
        }
        return [t0, t1];
      };
      for (const r of ringList) {
        const n = r.path.length;
        let along = 0;
        for (let i = 0; i < n; i += 2) {
          const j = (i + 2) % n;
          const ax = r.path[i] * scale - left, ay = r.path[i + 1] * scale - top, bx = r.path[j] * scale - left, by = r.path[j + 1] * scale - top;
          const len = Math.hypot(bx - ax, by - ay), t = inView(ax, ay, bx, by);
          if (t) {
            ctx.lineDashOffset = (along + t[0] * len) % 10;
            ctx.beginPath();
            ctx.moveTo(ax + (bx - ax) * t[0], ay + (by - ay) * t[0]);
            ctx.lineTo(ax + (bx - ax) * t[1], ay + (by - ay) * t[1]);
            ctx.stroke();
          }
          along += len;
        }
      }
      ctx.setLineDash([]); ctx.lineDashOffset = 0;
      ctx.font = `600 11px ${c.font}`;
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      for (const r of ringList) {
        // named where the ring crosses due north of the office; if that is off the map, south, east, west
        const at = [0, 90, 44, 136].map(i => [r.path[i] * scale - left, r.path[i + 1] * scale - top]).find(([x, y]) => x > 24 && x < W - 24 && y > 10 && y < H - 10);
        if (!at) continue;
        ctx.lineWidth = 3.5; ctx.strokeStyle = `rgba(${c.halo},.92)`; ctx.strokeText(r.text, at[0], at[1]);
        ctx.fillStyle = `rgba(${c.ring},.95)`; ctx.fillText(r.text, at[0], at[1]);
      }
    }
    /** The shaded county under a spot on the map, the smallest when one sits inside another. */
    function areaAt(px, py) {
      const scale = TILE * 2 ** v.z, x = v.x + (px - box.clientWidth / 2) / scale, y = v.y + (py - box.clientHeight / 2) / scale;
      const span = s => (s.box[2] - s.box[0]) * (s.box[3] - s.box[1]);
      let hit = null;
      for (const a of areas) if (inShape(a.shape, x, y) && (!hit || span(a.shape) < span(hit.shape))) hit = a;
      return hit;
    }
    function point(a, p) {
      const key = a ? a.key : "";
      if (key !== hovered) {
        hovered = key;
        tipBox.textContent = a ? areaTip(a) : "";
        tipBox.hidden = !a || key === chosen;   // (the picked county's card already says it)
        if (onHover) onHover(key);
        redraw();
      }
      if (a && p) {
        const W = box.clientWidth, w = tipBox.offsetWidth, h = tipBox.offsetHeight;
        tipBox.style.transform = `translate(${Math.round(clamp(p.x + 14, 4, Math.max(4, W - w - 4)))}px,${Math.round(p.y > h + 24 ? p.y - h - 12 : p.y + 18)}px)`;
      }
    }

    /* ---- circles ---- */
    let shown = [], shownFor = "", picked = null, dataRev = 0;
    // a digit is about 7px wide, the point half that
    const fits = (t, r) => t.length * 7.2 - (t.includes(".") ? 3.8 : 0) <= r * 2 - 6;
    function drawMarks(W, H, left, top, scale) {
      const step = Math.round(v.z * 2) / 2, id = `${step}|${dataRev}|${W < 420}`;
      if (id !== shownFor) {
        shownFor = id;
        // (the circles are made again, once a second while jobs are being placed: the one the keyboard is on keeps the focus)
        const ae = document.activeElement, held = ae && markBox.contains(ae) && shown[ae.dataset.i] ? shown[ae.dataset.i].rows[0].w.id : null;
        shown = circles(points, step, W < 420 ? 30 : 36);
        markBox.innerHTML = (office ? `<div class="imap-office" title="Your office" aria-label="Your office"><span>🏠</span></div>` : "") +
          shown.map((c, i) => {
            const text = label(c).find(t => fits(t, c.r)) || "";   // only what fits inside
            return `<button type="button" class="imap-dot${c.rows.length > 1 ? " many" : ""}" data-i="${i}" data-tip="${esc(tip(c))}" aria-label="${esc(name(c))}" style="width:${(c.r * 2).toFixed(1)}px;height:${(c.r * 2).toFixed(1)}px">${esc(text)}</button>`;
          }).join("");
        if (window.matchMedia("(hover: hover)").matches) Charts.bindTooltips(markBox);
        const again = picked && shown.findIndex(c => c.rows.some(r => r.w.id === picked));
        if (again > -1) mark(again);
        const back = held ? markBox.querySelector(`.imap-dot[data-i="${shown.findIndex(c => c.rows.some(r => r.w.id === held))}"]`) : null;
        if (back) back.focus({ preventScroll: true });
      }
      markBox.querySelectorAll(".imap-dot").forEach(el => {
        const c = shown[el.dataset.i], x = c.x * scale - left, y = c.y * scale - top;
        el.style.transform = `translate(${(x - c.r).toFixed(1)}px,${(y - c.r).toFixed(1)}px)`;
        el.hidden = x < -c.r || y < -c.r || x > W + c.r || y > H + c.r;
      });
      const home = markBox.querySelector(".imap-office");
      if (home) home.style.transform = `translate(${Math.round(office.x * scale - left - 13)}px,${Math.round(office.y * scale - top - 33)}px)`;
    }
    const mark = i => markBox.querySelectorAll(".imap-dot").forEach(el => el.classList.toggle("on", Number(el.dataset.i) === i));
    const unmark = () => { picked = null; mark(-1); };

    /* ---- the view ---- */
    let queued = 0;
    function draw() {
      const W = box.clientWidth, H = box.clientHeight;
      if (!W || !H) return;
      v.z = clamp(v.z, minZ(W), MAX_Z); v.y = clamp(v.y, 0.02, 0.98);
      const scale = TILE * 2 ** v.z, left = v.x * scale - W / 2, top = v.y * scale - H / 2;
      drawTiles(W, H, left, top, scale);
      drawAreas(W, H, left, top, scale);
      drawMarks(W, H, left, top, scale);
    }
    const redraw = () => { if (!queued) queued = requestAnimationFrame(() => { queued = 0; draw(); }); };

    /** Zoom while the spot under (px, py) stays where it is. */
    function zoomAt(z, px, py) {
      const W = box.clientWidth, H = box.clientHeight, was = TILE * 2 ** v.z;
      const ax = v.x + (px - W / 2) / was, ay = v.y + (py - H / 2) / was;
      v.z = clamp(z, minZ(W), MAX_Z);
      const now = TILE * 2 ** v.z;
      v.x = ax - (px - W / 2) / now; v.y = ay - (py - H / 2) / now;
    }
    let anim = 0;
    /** Glide to a view (at once when the device asks for less motion). */
    function glide(to) {
      cancelAnimationFrame(anim);
      point(null);   // the map is about to move out from under the mouse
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
    /** The view that shows all of these at once, keeping `below` px at the bottom or `left` px at
        the left clear (a card sits there). */
    function framing(ps, below = 0, left = 0) {
      const W = Math.max(140, (box.clientWidth || 600) - left), H = Math.max(140, (box.clientHeight || 420) - below), pad = Math.min(56, W * 0.12);
      const xs = ps.map(p => p.x), ys = ps.map(p => p.y);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      const fit = Math.min(Math.log2((W - 2 * pad) / TILE / Math.max(x1 - x0, 1e-9)), Math.log2((H - 2 * pad) / TILE / Math.max(y1 - y0, 1e-9)));
      const z = Math.floor(clamp(fit, MIN_Z, ps.length > 1 ? 13 : 11) * 4) / 4;
      return { x: (x0 + x1) / 2 - left / 2 / (TILE * 2 ** z), y: (y0 + y1) / 2 + below / 2 / (TILE * 2 ** z), z };
    }
    function fit(ps = points, { smooth = true, below = 0, left = 0 } = {}) {
      if (!ps.length) return;
      const to = framing(ps, below, left);
      if (smooth) glide(to); else { cancelAnimationFrame(anim); busy = false; point(null); Object.assign(v, to); draw(); }
    }

    /* ---- mouse, touch, keyboard ---- */
    const at = e => { const b = box.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
    const chrome = e => e.target.closest(".imap-ctl,.imap-card,.imap-credit");
    const fingers = new Map();
    let moved = false, first = null, pinch = null, active = false, lastTap = null, wheelTimer = 0, hintTimer = 0;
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
        box.classList.add("dragging");   // (a pinch with no drag before it: the page isn't redrawn under the fingers)
        // both fingers belong to the map from here on: the circle one of them started on goes
        // when the zoom redraws them, and its lift would never be heard
        for (const id of fingers.keys()) { try { box.setPointerCapture(id); } catch (err) { /* already up */ } }
      }
    });
    box.addEventListener("pointermove", e => {
      if (!fingers.has(e.pointerId)) {
        // a mouse passing over: say which county it is on
        if (e.pointerType === "mouse" && !fingers.size) {
          if (chrome(e) || e.target.closest(".imap-dot")) point(null); else { const p = at(e); point(areaAt(p.x, p.y), p); }
        }
        return;
      }
      const p = at(e), was = fingers.get(e.pointerId);
      if (!moved) {
        if (Math.hypot(p.x - first.x, p.y - first.y) < 6) return;   // a tap wobbles; a drag goes somewhere
        moved = touched = true;
        try { box.setPointerCapture(e.pointerId); } catch (err) { /* the finger is already up */ }
        box.classList.add("dragging");
        point(null);
      }
      fingers.set(e.pointerId, p);
      if (pinch && fingers.size >= 2) {
        const [a, b] = [...fingers.values()];
        v.z = clamp(pinch.z + Math.log2((Math.hypot(a.x - b.x, a.y - b.y) || 1) / pinch.d), minZ(), MAX_Z);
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
        onIdle();   // (its first tap may have opened a county's jobs)
        const to = { ...v };
        zoomAt(Math.round(v.z) + 1, p.x, p.y);
        const target = { ...v }; Object.assign(v, to); glide(target);
      } else {
        lastTap = { ...p, t: now };
        const a = areaAt(p.x, p.y);
        if (a) onArea(a); else onIdle();
      }
    };
    box.addEventListener("pointerup", lift);
    box.addEventListener("pointercancel", lift);
    box.addEventListener("pointerleave", e => { if (e.pointerType === "mouse") { point(null); if (!fingers.size) active = false; } });
    box.addEventListener("click", e => { if (moved) { e.stopPropagation(); e.preventDefault(); } }, true);
    box.addEventListener("wheel", e => {
      if (chrome(e) && e.target.closest(".imap-card")) return;
      if (!e.ctrlKey && !active && !box.closest(".imap-stage.full")) {   // the page keeps scrolling past the map until the map has been clicked
        box.classList.add("hint");
        clearTimeout(hintTimer); hintTimer = setTimeout(() => box.classList.remove("hint"), 1300);   // (its own timer: the zoom's below must still fire)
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
      // (a job opened from the card is a dialog on top: that Esc is the dialog's, and the card stays)
      if (e.key === "Escape") { if (!coveredUp()) onIdle(); return; }
      if (e.target !== box) return;
      const by = 90 / (TILE * 2 ** v.z);
      const move = { ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, -by], ArrowDown: [0, by] }[e.key];
      if (move) { v.x += move[0]; v.y += move[1]; redraw(); }
      else if (e.key === "+" || e.key === "=") glide({ ...v, z: clamp(Math.round(v.z) + 1, minZ(), MAX_Z) });
      else if (e.key === "-") glide({ ...v, z: clamp(Math.round(v.z) - 1, minZ(), MAX_Z) });
      else if (e.key === "0") fit();
      else return;
      touched = true;
      e.preventDefault();
    });
    box.addEventListener("click", e => {
      const b = e.target.closest("[data-ctl]");
      if (!b) return;
      const what = b.dataset.ctl;
      if (what === "fit") { touched = false; onIdle(); fit(); }   // every job again: the card for one place goes
      else if (what === "in" || what === "out") { touched = true; glide({ ...v, z: clamp(Math.round(v.z) + (what === "in" ? 1 : -1), minZ(), MAX_Z) }); }
      else onControl(what);
    });
    markBox.addEventListener("click", e => {
      const b = e.target.closest(".imap-dot");
      if (!b) return;
      const c = shown[b.dataset.i];
      mark(Number(b.dataset.i)); picked = c.rows[0].w.id;
      onPick(c, e.detail === 0);   // (0: pressed with the keyboard, not tapped)
    });
    // (a phone turned sideways, or the map going full screen: every job stays in view, unless you've moved the map yourself)
    if (window.ResizeObserver) new ResizeObserver(() => { if (points.length && !touched) fit(points, { smooth: false }); else redraw(); }).observe(box);

    return {
      /** New data; the view follows it until the user has moved the map. */
      setPoints(ps) { points = ps; dataRev++; if (ps.length && !touched) fit(ps, { smooth: false }); else draw(); },
      setOffice(p) {
        if ((!p && !office) || (p && office && p.x === office.x && p.y === office.y)) return;   // unchanged: nothing to make again
        office = p; dataRev++; if (p && !points.length && !touched) Object.assign(v, { x: p.x, y: p.y, z: 8 }); draw();
      },
      /** Counties to shade: [{key, shape, level: 0…1}] (anything else on them comes back in areaTip / onArea). */
      setAreas(list) { areas = list; if (hovered && !list.some(a => a.key === hovered)) point(null); redraw(); },
      /** Rings round the office: [{text, path}]. */
      setRings(list) { ringList = list; redraw(); },
      /** Outline one county as the one picked ("" for none); hover is the same, for a passing mouse. */
      choose(key) { chosen = key || ""; if (chosen && chosen === hovered) tipBox.hidden = true; redraw(); },
      hover(key) { hovered = key || ""; redraw(); },
      fit(ps, { below = 0, left = 0 } = {}) { touched = true; fit(ps, { below, left }); },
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
      /** Can these jobs still come apart by zooming in? */
      splits: c => c.rows.some(r => r.x !== c.rows[0].x || r.y !== c.rows[0].y) && v.z < MAX_Z - 0.5,
      unmark,
      /** One of the map's own buttons, for the page to press or hide. */
      control: what => box.querySelector(`[data-ctl="${what}"]`),
    };
  }

  return { want, resume, watch, status, ready, spotOf, lookAgain, forget, jobRows, byArea, createMap, circles, areaOf, coveredUp, shapeOf: fips => shapes.get(fips),
    milesBetween, ringAround, ringMiles, worldX, worldY, shortMoney, jobsWord, ICON };
})();

Views.map = (() => {
  const esc = U.escapeHtml, { jobsWord, spotOf } = IncomeMap;
  // what's chosen on the page lasts while the app is open
  let mode = "income", span = "year", only = "", rings = true, full = false, openAreas = false, drawing = 0;
  let current = null;   // {map, key, off} of the page last drawn: key says what it showed
  window.addEventListener("online", () => { if (current) current.map.retryTiles(); IncomeMap.resume(); });
  // full screen ends with the page: every other page needs its own header and buttons back
  window.addEventListener("hashchange", () => {
    if (/^#\/map\b/.test(location.hash)) return;
    full = false;
    document.body.classList.remove("imap-full");
  });
  // Esc in full screen, wherever the focus is: first the open card goes, then full screen (a dialog on top keeps its own Esc).
  // Tab stays on the map too: full screen covers the rest of the app, and the keyboard was walking off into it.
  document.addEventListener("keydown", e => {
    if (!full || !current || IncomeMap.coveredUp()) return;
    if (e.key === "Escape") { e.stopPropagation(); current.esc(); }
    else if (e.key === "Tab") current.tab(e);
  }, true);

  function render(el) {
    const mine = ++drawing;   // a newer drawing of the page retires this one
    if (current && current.off) current.off();
    document.body.classList.toggle("imap-full", full);
    const year = App.viewYear(), period = span === "all" ? null : year;
    const all = IncomeMap.jobRows(mode, period);
    // what the map can be narrowed to: only the job types and clients these jobs really have
    const tally = keyOf => {
      const n = new Map();
      for (const r of all.rows) { const k = keyOf(r.w); if (k) n.set(k, (n.get(k) || 0) + 1); }
      return [...n.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
    };
    const types = tally(w => w.jobType), clients = tally(w => w.clientId);
    if (only && ![...(types.length > 1 ? types.map(([t]) => `type:${t}`) : []), ...(clients.length > 1 ? clients.map(([c]) => `client:${c}`) : [])].includes(only)) only = "";
    const ofType = only.startsWith("type:") ? only.slice(5) : "", ofClient = only.startsWith("client:") ? only.slice(7) : "";
    const { rows, total, came, back, loose } = !only ? all : IncomeMap.jobRows(mode, period, ofType ? w => w.jobType === ofType : w => w.clientId === ofClient);
    // where the map was, so opening a job and coming back (or a sync redrawing the page) doesn't lose the place
    const key = `${mode}|${period}|${only}`, was = current && current.key === key ? current.map.view() : null;
    const money = v => U.money(v, { cents: false });
    const when = period ? `in ${period}` : "in all years";
    // (these two go into the page as HTML: the names in them are escaped here)
    const clientName = ofClient ? esc(Store.clientName(ofClient) || "this client") : "";
    const received = `received ${when}${ofType ? ` on ${esc(ofType)} jobs` : ofClient ? ` from ${clientName}` : ""}`;   // "received in 2026 on Hail jobs"
    const jobsOf = n => (ofType ? `${n} ${esc(ofType)} job${n === 1 ? "" : "s"}` : ofClient ? `${jobsWord(n)} for ${clientName}` : jobsWord(n));
    const what = mode === "income" ? "income" : "claims";
    const show = v => (mode === "income" ? money(v) : jobsWord(v));
    const share = v => (came > 0 ? U.pct(v / came * 100, 0) : "");

    const choice = (value, text) => `<option value="${esc(value)}" ${only === value ? "selected" : ""}>${esc(text)}</option>`;
    el.innerHTML = UI.pageHeader("Income Map",
      "Where your work is, by each job's loss location.", App.yearPickerHtml()) + `
      <div class="imap-stage${full ? " full" : ""}" id="imap-stage">
        <div class="imap-bar">
          <div class="seg" role="group" aria-label="What the circles show">
            <button type="button" data-mode="income" aria-pressed="${mode === "income"}">💵 Income</button>
            <button type="button" data-mode="claims" aria-pressed="${mode === "claims"}">📋 Claims</button>
          </div>
          <div class="seg" role="group" aria-label="Which years">
            <button type="button" data-span="year" aria-pressed="${span === "year"}">${year}</button>
            <button type="button" data-span="all" aria-pressed="${span === "all"}">All years</button>
          </div>
          ${types.length > 1 || clients.length > 1 ? `<select class="btn imap-only" id="imap-only" aria-label="Show only one job type or client">
            ${choice("", "All jobs")}
            ${types.length > 1 ? `<optgroup label="Only this job type">${types.map(([t, n]) => choice(`type:${t}`, `${t} (${n})`)).join("")}</optgroup>` : ""}
            ${clients.length > 1 ? `<optgroup label="Only this client">${clients.map(([c, n]) => choice(`client:${c}`, `${Store.clientName(c) || "Client"} (${n})`)).join("")}</optgroup>` : ""}
          </select>` : ""}
          <button type="button" class="btn btn-sm imap-done" id="imap-done">Done</button>
        </div>
        <p class="imap-lead" id="imap-lead"></p>
        <div class="imap-layout">
          <div class="card imap-panel">
            <div class="imap" id="imap" tabindex="0" role="group" aria-label="Map of your jobs. Arrow keys move it, plus and minus zoom."></div>
            <div class="imap-foot">
              <div id="imap-progress" role="status"></div>
              <div class="imap-legend" id="imap-legend"></div>
              <div class="imap-key">Jobs close together share one circle until you zoom in. Tap a circle or a shaded county to see its jobs.</div>
            </div>
          </div>
          <div class="imap-side">
            <div class="card">
              <div class="card-title">${mode === "income" ? "Income" : "Claims"} by county or city</div>
              <div id="imap-areas"></div>
            </div>
            <div class="card" id="imap-far" hidden></div>
          </div>
        </div>
      </div>
      <div id="imap-missing"></div>
      <p class="imap-privacy">To place a job, only its loss address is sent to a free OpenStreetMap address lookup (OpenStreetMap's own, or komoot's Photon when that one isn't answering), the same ones the mileage tool uses. Your office address is looked up too, for the 🏠. The spot that comes back, never the address, then goes to the U.S. Census Bureau's public map service, which says what county it is in. Each address is looked up once; spots and county outlines stay on this device. The map picture comes from OpenStreetMap, which is asked for the part of the map you are looking at.</p>`;

    el.querySelectorAll("[data-mode]").forEach(b => b.addEventListener("click", () => { mode = b.dataset.mode; App.rerender(); }));
    el.querySelectorAll("[data-span]").forEach(b => b.addEventListener("click", () => { span = b.dataset.span; App.rerender(); }));
    const pick = el.querySelector("#imap-only");
    if (pick) pick.addEventListener("change", () => { only = pick.value; App.rerender(); });

    const box = el.querySelector("#imap"), stage = el.querySelector("#imap-stage"), card = () => box.querySelector(".imap-card");
    // Full screen ends when the page does. A page opened without the address changing (a job from
    // the map, then "Create invoice") was left without its scrolling and its + button.
    if (window.MutationObserver) new MutationObserver((_, o) => {
      if (stage.isConnected) return;
      o.disconnect();
      if (mine === drawing) { full = false; document.body.classList.remove("imap-full"); }
    }).observe(el, { childList: true });
    const sumOf = list => ({ n: list.length, income: U.sum(list, r => r.income) });
    const areaText = list => {
      const a = IncomeMap.byArea(list).map(x => x.name);   // biggest first
      return a.length > 2 ? `${a[0]} and ${a.length - 1} more areas` : a.join(" and ");
    };
    const describe = c => { const s = sumOf(c.rows); return `${areaText(c.rows)}: ${jobsWord(s.n)}, ${money(s.income)} received`; };
    let areas = [], chosen = "";
    const map = IncomeMap.createMap(box, {
      label: c => (mode === "income" ? [IncomeMap.shortMoney(c.value), IncomeMap.shortMoney(c.value).slice(1)] : [String(c.value)]),   // "$1.5k", else "1.5k"
      tip: describe, name: describe,
      areaTip: a => `${a.name}: ${show(a.value)}${share(a.value) ? ` (${share(a.value)})` : ""}, ${mode === "income" ? jobsWord(a.rows.length) : `${money(a.income)} received`}`,
      onPick: (c, byKeyboard) => {
        choose(""); openCard(c.rows, areaText(c.rows), c);
        // opened with the keyboard: the keyboard goes to its jobs (they come last on the page, after every other circle)
        const first = byKeyboard && card().querySelector("[data-job]");
        if (first) first.focus({ preventScroll: true });
      },
      onArea: a => { if (chosen === a.key) closeCard(); else pickArea(a, true); },
      onIdle: closeCard,
      onHover: name => el.querySelectorAll(".imap-area[data-name]").forEach(b => b.classList.toggle("hover", b.dataset.name === name)),
      onControl: name => { if (name === "rings") { rings = !rings; paint(); } else if (name === "full") setFull(!full); },
    });

    /** Outline one county on the map and in the list ("" for none). */
    function choose(name) {
      chosen = name;
      map.choose(name);
      el.querySelectorAll(".imap-area[data-name]").forEach(b => b.classList.toggle("on", b.dataset.name === name));
    }
    function closeCard() {
      const out = card(), within = out.contains(document.activeElement);
      out.hidden = true;
      if (within) (box.querySelector(".imap-dot.on") || box).focus({ preventScroll: true });   // the keyboard goes back to the circle it came from
      map.unmark(); choose("");
    }
    /** The jobs behind a circle (pass it, so the map can move out from under the card) or in a county. */
    function openCard(jobs, title, circle) {
      const s = sumOf(jobs), out = card(), list = U.sortBy(jobs, r => (mode === "income" ? r.income : r.w.dateAssigned || ""), -1);
      const part = share(mode === "income" ? s.income : s.n);
      out.innerHTML = `
        <div class="imap-card-top">
          <div><strong>${esc(title)}</strong><span>${jobsWord(s.n)} · ${money(s.income)} received ${when}${part ? ` · ${part} of ${mode === "income" ? "the income" : "the claims"}` : ""}</span></div>
          <button type="button" class="modal-close" aria-label="Close">×</button>
        </div>
        <div class="imap-card-list">${list.map(r => `
          <button type="button" data-job="${esc(r.w.id)}">
            <span><strong>${esc(r.w.woNumber || r.w.projectNumber || "Job")}</strong> ${esc(r.w.insuredName || Store.clientName(r.w.clientId))}
              <small>${esc(r.address)}${r.spot.approx ? " · placed near, the exact address isn't on the map" : ""}</small></span>
            <span>${r.income > 0.005 ? money(r.income) : UI.statusBadge(SCHEMA.workOrderStatuses, r.w.status)}</span>
          </button>`).join("")}</div>
        ${map.splits({ rows: jobs }) ? `<button type="button" class="btn btn-sm" data-closer>🔍 Zoom in here</button>` : ""}`;
      out.hidden = false;
      if (circle) map.reveal(circle, out);
      out.querySelector(".modal-close").addEventListener("click", closeCard);
      out.querySelectorAll("[data-job]").forEach(b => b.addEventListener("click", () => { const w = Store.get("workOrder", b.dataset.job); if (w) WO.openDetail(w); }));
      const closer = out.querySelector("[data-closer]");
      if (closer) closer.addEventListener("click", () => { closeCard(); map.zoomTo({ rows: jobs }); });
    }
    /** The part of the map the open card leaves free, for map.fit: whichever is bigger, beside the card or above it. */
    function clearOfCard() {
      const out = card();
      if (out.hidden) return {};
      const W = box.clientWidth, H = box.clientHeight, left = out.offsetWidth + 20, below = out.offsetHeight + 34;
      return (W - left) * H > W * (H - below) ? { left } : { below };
    }
    /** Bring the map on screen when a list below or beside it moved it (a phone shows one or the other). */
    const bringMap = () => { if (!full && (box.getBoundingClientRect().top < 0 || window.innerWidth <= 900)) box.scrollIntoView({ block: "center", behavior: "smooth" }); };
    /** A county picked, in the list or on the map: its jobs in the card, its outline drawn strong. */
    function pickArea(a, onMap = false) {
      map.unmark();
      choose(a.name);
      openCard(a.rows, a.name);
      if (onMap) return;
      const s = a.shape ? a.shape.box : null;
      map.fit([...a.rows, ...(s ? [{ x: s[0], y: s[1] }, { x: s[2], y: s[3] }] : [])], clearOfCard());
      bringMap();
    }

    function setFull(on) {
      full = on;
      document.body.classList.toggle("imap-full", on);
      stage.classList.toggle("full", on);
      controls();
      if (on) box.focus({ preventScroll: true });
    }
    /** The map's own buttons, in step with what is on. */
    function controls(haveRings = !map.control("rings").hidden) {
      const r = map.control("rings"), f = map.control("full");
      r.hidden = !haveRings;
      r.setAttribute("aria-pressed", String(rings));
      f.setAttribute("aria-pressed", String(full));
      f.innerHTML = full ? IncomeMap.ICON.small : IncomeMap.ICON.full;
      f.title = full ? "Leave full screen" : "Full screen";
      f.setAttribute("aria-label", f.title);
    }
    el.querySelector("#imap-done").addEventListener("click", () => setFull(false));

    const office = Store.officeAddress();
    /** Everything that depends on which jobs have a spot so far. */
    function paint() {
      const home = (() => { const s = spotOf(office); return s && !s.miss ? s : null; })();
      const officeLost = !!office && !!(spotOf(office) || {}).miss;   // looked for, and not on the map
      const placed = [], noAddress = [], notFound = [], waiting = [];
      for (const r of rows) {
        const spot = spotOf(r.address);
        if (!r.address) noAddress.push(r);
        else if (!spot) waiting.push(r);
        else if (spot.miss) notFound.push(r);
        else placed.push({ ...r, spot, x: IncomeMap.worldX(spot.lon), y: IncomeMap.worldY(spot.lat), miles: home ? IncomeMap.milesBetween(home, spot) : null });
      }
      map.setOffice(home ? { x: IncomeMap.worldX(home.lon), y: IncomeMap.worldY(home.lat) } : null);
      map.setPoints(placed);

      areas = IncomeMap.byArea(placed);
      const top = areas[0];
      for (const a of areas) { a.key = a.name; a.shape = IncomeMap.shapeOf(a.fips); a.level = top.value > 0 ? a.value / top.value : 0; }
      map.setAreas(areas.filter(a => a.shape));
      if (chosen && !areas.some(a => a.name === chosen)) chosen = "";
      map.choose(chosen);

      // the fewest areas that together make more than half of everything
      let sum = 0, n = 0;
      while (n < areas.length && sum <= came / 2) sum += areas[n++].value;
      const half = sum > came / 2 ? areas.slice(0, n) : [];
      const lead = el.querySelector("#imap-lead");
      if (!rows.length) lead.innerHTML = mode === "income" ? `No income tied to a job ${received.replace("received ", "")} yet.` : `No ${jobsOf(2).replace(/^2 /, "")} assigned ${when} yet.`;
      else if (!top) lead.textContent = !waiting.length ? "None of these jobs could be placed on the map."
        : IncomeMap.status().busy ? "Finding your jobs on the map…" : "Your jobs aren't on the map yet: the address lookup isn't answering.";
      else {
        const bold = a => `<strong>${esc(a.name)}</strong>`;
        const names = half.length > 1 ? `${half.slice(0, -1).map(bold).join(", ")} and ${bold(half[half.length - 1])}` : bold(top);
        const together = mode === "income" ? `${money(sum)} of the ${money(came)} ${received}` : `${sum} of the ${jobsOf(total)} assigned ${when}`;
        const topOnly = mode === "income"
          ? `${bold(top)} brought in the most: ${money(top.value)} of the ${money(came)} ${received} (${share(top.value)}), from ${jobsWord(top.rows.length)}.`
          : `${bold(top)} has the most claims: ${top.value} of the ${jobsOf(total)} assigned ${when} (${share(top.value)}).`;
        lead.innerHTML = (half.length === 1 ? (mode === "income"
            ? `Most of your income came from ${names}: ${together} (${share(sum)}), from ${jobsWord(top.rows.length)}.`
            : `Most of your claims were in ${names}: ${together} (${share(sum)}).`)
          : half.length > 1 && half.length <= 4 ? `${mode === "income" ? "Over half of your income came from" : "Over half of your claims were in"} ${half.length} areas: ${names}. Together, ${together} (${share(sum)}).`
          : topOnly + (half.length ? ` Your work is spread out: it takes ${half.length} areas to make half of it.` : "")) +
          (waiting.length ? " <span>(so far)</span>" : "");
      }

      // the ranked list — the same numbers as the map, in words
      const list = el.querySelector("#imap-areas"), few = openAreas ? areas : areas.slice(0, 8);
      const away = a => { const m = a.rows.filter(r => r.miles != null); return m.length ? U.sum(m, r => r.miles) / m.length : null; };
      const milesWord = m => (m < 1 ? "under a mile" : `${U.num(m, 0)} mi`);
      list.innerHTML = few.map((a, i) => `
        <button type="button" class="imap-area${a.name === chosen ? " on" : ""}" data-area="${i}" data-name="${esc(a.name)}">
          <span class="imap-area-top"><span><i>${i + 1}</i>${esc(a.name)}</span><span>${show(a.value)}${share(a.value) ? ` <small>${share(a.value)}</small>` : ""}</span></span>
          <span class="imap-track"><span style="width:${Math.max(1.5, a.value / top.value * 100).toFixed(1)}%"></span></span>
          <span class="imap-area-sub">${mode === "income" ? `${jobsWord(a.rows.length)} · ${money(a.value / a.rows.length)} a job` : `${money(a.income)} received`}${away(a) != null ? ` · ${milesWord(away(a))} away` : ""}</span>
        </button>${half.length > 1 && i === half.length - 1 && i < areas.length - 1 ? `<div class="imap-half"><span>▲ over half of your ${what}</span></div>` : ""}`).join("") +
        (areas.length > few.length ? `<button type="button" class="btn btn-sm btn-ghost" id="imap-more">Show all ${areas.length} areas</button>` : "") ||
        `<div class="empty-state" style="padding:24px"><div class="es-sub">Nothing to list yet.</div></div>`;
      list.querySelectorAll("[data-area]").forEach(b => {
        const a = areas[b.dataset.area];
        b.addEventListener("click", () => { if (chosen === a.name) closeCard(); else pickArea(a); });
        b.addEventListener("mouseenter", () => map.hover(a.name));
        b.addEventListener("mouseleave", () => map.hover(""));
      });
      const more = list.querySelector("#imap-more");
      if (more) more.addEventListener("click", () => { openAreas = true; paint(); });

      // how far the work is: the same bands the rings on the map draw
      const far = el.querySelector("#imap-far"), reach = placed.filter(r => r.miles != null).sort((a, b) => a.miles - b.miles);
      const edges = reach.length ? IncomeMap.ringMiles(reach[Math.floor((reach.length - 1) * 0.9)].miles) : [];
      const ringsOn = rings && reach.length > 0;
      map.setRings(ringsOn ? edges.map(m => ({ text: `${m} mi`, path: IncomeMap.ringAround(home, m) })) : []);
      controls(reach.length > 0);
      far.hidden = !reach.length;
      if (reach.length) {
        const bands = [...edges, Infinity].map((to, i) => {
          const from = i ? edges[i - 1] : 0, jobs = reach.filter(r => r.miles >= from && r.miles < to);
          return { text: !i ? `Within ${to} miles` : to === Infinity ? `Over ${from} miles` : `${from} to ${to} miles`, jobs, value: U.sum(jobs, r => r.value) };
        }).filter(b => b.jobs.length);
        const most = Math.max(...bands.map(b => b.value)), last = reach[reach.length - 1];
        far.innerHTML = `
          <div class="card-title">How far the work is</div>
          ${bands.map((b, i) => `
            <button type="button" class="imap-area" data-band="${i}">
              <span class="imap-area-top"><span>${b.text}</span><span>${show(b.value)}${share(b.value) ? ` <small>${share(b.value)}</small>` : ""}</span></span>
              <span class="imap-track"><span style="width:${Math.max(1.5, b.value / most * 100).toFixed(1)}%"></span></span>
              ${mode === "income" ? `<span class="imap-area-sub">${jobsWord(b.jobs.length)}</span>` : ""}
            </button>`).join("")}
          <p class="imap-far-note">Straight-line miles from your office 🏠, not miles driven.${ringsOn ? ` The dashed rings on the map are ${edges.join(", ").replace(/, (\d+)$/, " and $1")} miles out.` : ""}
            The farthest job is <button type="button" class="imap-link" id="imap-farthest">${milesWord(last.miles)} away, in ${esc(last.spot.area)}</button>.</p>`;
        far.querySelectorAll("[data-band]").forEach(b => b.addEventListener("click", () => { closeCard(); map.fit(bands[b.dataset.band].jobs.concat(home ? [{ x: IncomeMap.worldX(home.lon), y: IncomeMap.worldY(home.lat) }] : [])); bringMap(); }));
        far.querySelector("#imap-farthest").addEventListener("click", () => { closeCard(); openCard([last], last.spot.area); map.fit([last], clearOfCard()); bringMap(); });
      }

      el.querySelector("#imap-legend").innerHTML = !placed.length ? "" :
        `<span><i class="imap-lg-dot"></i>${mode === "income" ? "money received" : "jobs assigned"}: a bigger circle is more</span>` +
        (areas.some(a => a.shape) ? `<span><i class="imap-lg-ramp"></i>county: stronger colour is more</span>` : "") +
        (ringsOn ? `<span><i class="imap-lg-ring"></i>${edges.join(", ")} miles from 🏠</span>` : "");

      // what isn't on the map, so the totals always add up
      const off = [...noAddress.map(r => [r, "no loss address on the job"]), ...notFound.map(r => [r, "this address isn't on the map"]),
        ...back.map(r => [r, "more was paid back than came in"])];
      const offMoney = U.sum(off, ([r]) => r.income) + loose.amount;
      const busy = IncomeMap.status().busy;
      const missing = el.querySelector("#imap-missing");
      const lost = notFound.length + (officeLost ? 1 : 0);
      missing.innerHTML = off.length || loose.count || officeLost ? `
        <div class="card">
          <div class="card-title">Not on the map${mode === "income" && Math.abs(offMoney) > 0.005 ? ` — ${money(offMoney)}` : ""}</div>
          <div class="card-sub">${mode === "income" ? "Counted in your income as usual; there's just no place to put it." : "Counted as usual; there's just no place to put them."}</div>
          ${off.map(([r, why]) => `<button type="button" class="imap-off" data-job="${esc(r.w.id)}"><span><strong>${esc(r.w.woNumber || r.w.projectNumber || "Job")}</strong> ${esc(Store.clientName(r.w.clientId))} <small>${why}${r.address ? `: ${esc(r.address)}` : ""}</small></span><span>${Math.abs(r.income) > 0.005 ? money(r.income) : ""}</span></button>`).join("")}
          ${loose.count ? `<button type="button" class="imap-off" data-income><span><strong>${loose.count} income ${loose.count > 1 ? "entries" : "entry"}</strong> <small>not linked to a job</small></span><span>${money(loose.amount)}</span></button>` : ""}
          ${officeLost ? `<button type="button" class="imap-off" data-office><span><strong>Your office 🏠</strong> <small>this address isn't on the map, so there are no distance rings: ${esc(office)}. Tap to check it in Settings.</small></span><span></span></button>` : ""}
          ${lost ? `<button type="button" class="btn btn-sm" id="imap-again" style="margin-top:10px" ${busy ? "disabled" : ""}>Look for ${lost > 1 ? "them" : "it"} again</button>` : ""}
        </div>` : "";
      missing.querySelectorAll("[data-job]").forEach(b => b.addEventListener("click", () => { const w = Store.get("workOrder", b.dataset.job); if (w) WO.openDetail(w); }));
      const inc = missing.querySelector("[data-income]");
      if (inc) inc.addEventListener("click", () => App.go("income", { freshLists: true }));
      const lostOffice = missing.querySelector("[data-office]");
      if (lostOffice) lostOffice.addEventListener("click", () => App.go("settings"));
      const again = missing.querySelector("#imap-again");
      if (again) again.addEventListener("click", () => place([...notFound.map(r => r.address), ...(officeLost ? [office] : [])]));

      const stopped = waiting.length > 0 && !busy && IncomeMap.status().problem;
      progress(waiting.length, rows.length - noAddress.length, stopped ? `Couldn't reach the address lookup: ${jobsWord(waiting.length)} still to place.` : "");
    }
    function progress(left, of, problem = "") {
      const p = el.querySelector("#imap-progress");
      p.innerHTML = !left ? "" : problem
        ? `<span>${esc(problem)}</span> <button type="button" class="btn btn-sm" id="imap-retry">Try again</button>`
        : `<span>Placing your jobs: ${of - left} of ${of}</span><span class="imap-track"><span style="width:${((of - left) / of * 100).toFixed(1)}%"></span></span>`;
      const retry = p.querySelector("#imap-retry");
      if (retry) retry.addEventListener("click", () => place());
    }

    /** Find the jobs that have no spot yet, the biggest first (again: addresses to look for once more). */
    function place(again = []) {
      again.forEach(IncomeMap.lookAgain);
      const run = IncomeMap.want([...U.sortBy(rows.filter(r => r.address), r => r.value, -1).map(r => r.address), ...(office ? [office] : [])]);
      paint();
      if (again.length) run.then(() => {
        if (mine !== drawing || again.some(a => !spotOf(a))) return;   // (stopped before it got to them: the page says so)
        const found = again.filter(a => !spotOf(a).miss).length;
        UI.toast(found ? `Found ${found} of ${again.length} on the map` : "Still not found. Check the address on the job.", found ? "success" : "default", 4000);
      });
    }

    // Addresses can come in by the hundred with no wait between them (a county's outline is asked
    // for once and then answers for every job in it): one repaint takes all that came in together.
    // (A repaint for each froze the page for seconds.)
    let due = 0;
    const off = IncomeMap.watch(() => {
      if (mine !== drawing || !el.contains(box)) { off(); return; }
      if (!due) due = setTimeout(() => { due = 0; if (mine === drawing && el.contains(box)) paint(); }, 150);
    });
    current = {
      map, key, off,
      esc: () => { if (card().hidden) setFull(false); else closeCard(); },
      tab: e => {
        const stops = [...stage.querySelectorAll('button, select, a[href], [tabindex="0"]')].filter(n => !n.disabled && n.getClientRects().length);
        if (!stops.length) return;
        const i = stops.indexOf(document.activeElement), last = stops.length - 1;
        const to = e.shiftKey ? (i <= 0 ? last : -1) : (i < 0 || i === last ? 0 : -1);   // off either end: round to the other
        if (to > -1) { e.preventDefault(); stops[to].focus(); }
      },
    };
    place();
    if (was && was.touched) map.restore(was);
    // (place, not just paint: with the saved outlines read, a county that has none is asked for again)
    IncomeMap.ready().then(() => { if (mine === drawing && el.contains(box)) place(); });
  }

  return { title: "Income Map", render };
})();
