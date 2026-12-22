/* =========================================================
   utils.js — shared helpers (no dependencies)
   ========================================================= */
"use strict";

const U = {
  /** Unique id: timestamp + random suffix */
  uid(prefix = "id") {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  },

  todayISO() { return U.localDateOf(new Date()); },

  /** Calendar date (YYYY-MM-DD) of a timestamp in *local* time — an ISO
      timestamp sliced to 10 chars is UTC, which lands on the wrong day
      for anything logged in the evening. */
  localDateOf(ts) {
    const d = ts ? new Date(ts) : new Date();
    if (isNaN(d.getTime())) return "";
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  },

  nowISO() { return new Date().toISOString(); },

  addDaysISO(iso, n) {
    const d = U.parseDate(iso);
    if (!d) return "";
    d.setDate(d.getDate() + n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  },

  /** Parse "YYYY-MM-DD" safely as a local date (avoids UTC off-by-one). */
  parseDate(iso) {
    if (!iso) return null;
    const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
    if (!y || !m || !d) return null;
    return new Date(y, m - 1, d);
  },

  /* Number and date formatters are slow to build and quick to reuse. toLocaleString()
     builds a fresh one on every call — which, for a list of a few thousand rows with
     a date and an amount in each, was most of the time spent drawing it. Each kind is
     built once here and kept; the text they produce is exactly what it was. */
  _fmt: {}, _fmtTz: NaN,
  _f(key, make) {
    // A date formatter keeps the time zone it was built in (toLocaleString() re-read it on
    // every call). This app stays open for days while the phone crosses time zones, so the
    // kept ones are rebuilt whenever the device's UTC offset moves.
    const tz = new Date().getTimezoneOffset();
    if (tz !== U._fmtTz) { U._fmtTz = tz; U._fmt = {}; }
    return U._fmt[key] || (U._fmt[key] = make());
  },
  /** A calendar date ("2026-03-05") as a UTC instant — calendar dates are formatted zone-free. */
  _utcDay(iso) {
    const [y, m, d] = String(iso || "").slice(0, 10).split("-").map(Number);
    return y && m && d ? Date.UTC(y, m - 1, d) : NaN;
  },

  /** "Mar 5, 2026". The same few hundred dates come round again and again in a list,
      so each distinct day is formatted once and remembered. */
  _dates: new Map(),
  fmtDate(iso) {
    if (!iso) return "—";
    const key = String(iso).slice(0, 10);
    let out = U._dates.get(key);
    if (out === undefined) {
      const t = U._utcDay(key);
      out = isNaN(t) ? "—" : U._f("dateUTC", () => new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })).format(t);
      if (U._dates.size > 4000) U._dates.clear();
      U._dates.set(key, out);
    }
    return out;
  },

  fmtDateShort(iso) {
    const t = U._utcDay(iso);
    if (isNaN(t)) return "—";
    return U._f("dateShortUTC", () => new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" })).format(t);
  },

  fmtDateTime(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "—";
    return U._f("date", () => new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" })).format(d) +
      " " + U._f("time", () => new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" })).format(d);
  },

  money(n, opts = {}) {
    const v = Number(n) || 0;
    const digits = opts.cents === false ? 0 : 2;
    return U._f("money" + digits, () => new Intl.NumberFormat("en-US", {
      style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits,
    })).format(v);
  },

  num(n, dec = 0) {
    return U._f("num" + dec, () => new Intl.NumberFormat("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec }))
      .format(Number(n) || 0);
  },

  pct(n, dec = 0) { return `${U.num(n, dec)}%`; },

  round2(n) { return Math.round((Number(n) || 0) * 100) / 100; },

  yearOf(iso) {
    const d = U.parseDate(iso);
    return d ? d.getFullYear() : null;
  },

  monthKey(iso) { return iso ? String(iso).slice(0, 7) : null; },

  monthLabel(key) { // "2026-03" -> "Mar"
    if (!key) return "";
    const [y, m] = key.split("-").map(Number);
    if (!y || !m) return "";
    return U._f("monthUTC", () => new Intl.DateTimeFormat(undefined, { month: "short", timeZone: "UTC" })).format(Date.UTC(y, m - 1, 1));
  },

  /** What was typed into a date box → {iso, problem}. problem: why it can't be used ("" when it
      can, or when the box is empty). Half typed, the box reads as empty, and "12/30/26" comes
      back from the browser as the year 26 — that one means 2026. */
  readDate(input) {
    if (input.validity && input.validity.badInput) return { iso: "", problem: "Finish this date: month, day and year" };
    const [y, ...rest] = String(input.value || "").split("-");
    if (!rest.length) return { iso: "", problem: "" };
    const year = Number(y) < 100 ? 2000 + Number(y) : Number(y);
    return { iso: [year, ...rest].join("-"), problem: year < 1950 || year > 2100 ? `Check the year (${year})` : "" };
  },

  daysBetween(isoA, isoB) {
    const a = U.parseDate(isoA), b = U.parseDate(isoB);
    if (!a || !b) return null;
    return Math.round((b - a) / 86400000);
  },

  daysFromToday(iso) { return U.daysBetween(U.todayISO(), iso); },

  escapeHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g, c => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
  },

  /** html`` tag: auto-escapes ${} values; use ${U.raw(x)} for trusted markup. */
  raw(s) { return { __raw: String(s ?? "") }; },
  html(strings, ...values) {
    return strings.reduce((out, str, i) => {
      let v = values[i - 1];
      if (v && v.__raw !== undefined) v = v.__raw;
      else if (Array.isArray(v)) v = v.map(x => x && x.__raw !== undefined ? x.__raw : U.escapeHtml(x)).join("");
      else v = U.escapeHtml(v);
      return out + v + str;
    });
  },

  debounce(fn, ms = 250) {
    let t;
    return function (...args) { clearTimeout(t); t = setTimeout(() => fn.apply(this, args), ms); };
  },

  /** Download text content as a file */
  download(filename, content, mime = "application/json") {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 300);
  },

  /** CSV export: rows = array of objects, cols = [{key,label}] */
  toCSV(rows, cols) {
    const esc = v => {
      // numbers: drop binary float noise (360.14000000000004 → 360.14); real values have at most 3 decimals
      const s = typeof v === "number" ? String(Math.round(v * 1e6) / 1e6) : String(v ?? "");
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const head = cols.map(c => esc(c.label)).join(",");
    const body = rows.map(r => cols.map(c => esc(typeof c.value === "function" ? c.value(r) : r[c.key])).join(",")).join("\n");
    // a byte-order mark first: without it Excel on Windows reads the file as ANSI and every
    // dash and accent comes out garbled
    return "\uFEFF" + head + "\n" + body;
  },

  sum(arr, fn = x => x) { return arr.reduce((t, x) => t + (Number(fn(x)) || 0), 0); },

  groupBy(arr, keyFn) {
    const m = {};
    for (const x of arr) { const k = keyFn(x) ?? "—"; (m[k] = m[k] || []).push(x); }
    return m;
  },

  sortBy(arr, fn, dir = 1) {
    return [...arr].sort((a, b) => {
      const av = fn(a), bv = fn(b);
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (av < bv) return -dir;
      if (av > bv) return dir;
      return 0;
    });
  },

  titleCase(s) { return String(s || "").replace(/\b\w/g, c => c.toUpperCase()); },

  truncate(s, n = 60) {
    s = String(s || "");
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
  },

  /** Deep clone via JSON (fine for our plain-data records) */
  clone(o) { return JSON.parse(JSON.stringify(o)); },

  /** Squash a multi-line address into one line ("12 Oak St\nRoanoke, VA" → "12 Oak St, Roanoke, VA"). */
  addressLine(s) {
    return String(s || "").split("\n").map(x => x.trim()).filter(Boolean).join(", ");
  },

  /** An address the way a map service can look it up: without the unit or suite number (they don't
      know those, and one is enough for the whole address not to be found), and without anything
      after the ZIP, such as a gate code — that is nobody else's business. */
  placeText(s) {
    const line = U.addressLine(s);
    const zip = [...line.matchAll(/\b([A-Z]{2}),?\s+\d{5}(?:-\d{4})?\b/gi)].find(m => SCHEMA._stateCodes.has(m[1].toUpperCase()));
    const bare = (zip ? line.slice(0, zip.index + zip[0].length) : line)
      .replace(/(^|[\s,])(?:\d+(?:st|nd|rd|th)\s+floor\b|(?:(?:unit|apt|apartment|suite|ste|bldg|building|lot|room|rm|floor)\b\.?\s*#?\s*|#\s*)(?:[a-z]?-?\d[\w-]*|[a-z])(?=[\s,]|$))/gi, "$1")
      .split(",").map(p => p.replace(/\s+/g, " ").trim()).filter(Boolean).join(", ");
    return bare || line;
  },

  /** Google Maps driving directions to an address. On a phone with the Maps app
      installed this universal link opens the app straight into navigation. */
  mapsDirectionsUrl(address) {
    return `https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${encodeURIComponent(U.addressLine(address))}`;
  },

  /** Copy text to the clipboard → Promise<boolean>. Falls back to the old
      execCommand trick where the async Clipboard API isn't allowed. */
  async copyText(text) {
    const s = String(text ?? "");
    try {
      if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(s); return true; }
    } catch (e) { /* fall through to the legacy path */ }
    try {
      const ta = document.createElement("textarea");
      ta.value = s;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0";
      document.body.appendChild(ta);
      ta.select(); ta.setSelectionRange(0, s.length);
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch (e) { return false; }
  },

  /* Address lookup: cache, fair-use gate, and a second service.
     OpenStreetMap's own lookup (Nominatim) is asked first. It allows one request a second, so
     every lookup goes through here: repeats (your office address on a whole batch of jobs)
     are answered from memory and never hit the network. Nominatim also turns whole networks
     away at times, without saying why. Then Photon answers instead (komoot's free search over
     the same OpenStreetMap data), and Nominatim is left alone for a few hours. */
  _geoCache: {},
  _geoAt: 0,
  _geoRestKey: "anstett_geo_rest",   // when OpenStreetMap's own lookup last turned us away (ms)

  /** Wait for the next free slot: lookups started together (several jobs answered at once)
      queue up a second apart instead of all firing at once. */
  async _geoTurn() {
    if (U._geoAt - Date.now() > 120e3) U._geoAt = 0;   // the device's clock was set back: no waiting for a time that isn't coming
    const at = Math.max(Date.now(), U._geoAt + 1100);
    U._geoAt = at;
    if (at > Date.now()) await new Promise(r => setTimeout(r, at - Date.now()));
  },
  _geoResting() {
    try { const ago = Date.now() - Number(localStorage.getItem(U._geoRestKey) || 0); return ago >= 0 && ago < 6 * 3600e3; } catch (e) { return false; }
  },

  /** Fetch JSON, giving up after `ms`: a service that takes the connection and never answers
      must not hold up everything queued behind it (the lookups take turns, and the map waits for
      each county). → {ok, status, json}. Giving up reads as the network failing (a TypeError),
      which callers already treat as "try again later", never as a bad address. */
  async _getJson(url, ms = 12000) {
    const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), ms) : 0;
    try {
      const res = await fetch(url, ctl ? { signal: ctl.signal } : undefined);
      return { ok: res.ok, status: res.status, json: res.ok ? await res.json() : null };
    } catch (e) {
      if (ctl && ctl.signal.aborted) throw new TypeError("The service took too long to answer");
      throw e;
    } finally { clearTimeout(timer); }
  },

  /** One lookup → {lon, lat, display_name, place_rank, address} or null. Rate-gated + cached.
      kind says what the text is — "address", "street", "zip" or "town": Photon has to be told. */
  async _geoLookup(q, kind = "address") {
    const key = `${kind}|${q.toLowerCase()}`;
    if (key in U._geoCache) return U._geoCache[key];
    await U._geoTurn();
    if (key in U._geoCache) return U._geoCache[key];   // answered while we waited
    const order = U._geoResting() ? ["photon", "nominatim"] : ["nominatim", "photon"];
    let hit, failed = null;
    for (let i = 0; i < order.length; i++) {
      try {
        hit = await (order[i] === "photon" ? U._geoPhoton(q, kind) : U._geoNominatim(q));
        // the second one answered where the first didn't: it goes first from now on
        if (i) { try { order[i] === "photon" ? localStorage.setItem(U._geoRestKey, String(Date.now())) : localStorage.removeItem(U._geoRestKey); } catch (e) { /* no matter */ } }
        break;
      } catch (e) {
        failed = failed || e;
        // neither answered: no connection, or both services are turning us away. Either way it
        // says nothing about the address, and callers must not give up on the address for it
        if (i === order.length - 1) throw Object.assign(failed, { lookupDown: true });
      }
    }
    U._geoCache[key] = hit;
    return hit;
  },

  async _geoNominatim(q) {
    const res = await U._getJson(`https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=us&addressdetails=1&q=${encodeURIComponent(q)}`);
    if (!res.ok) throw new Error(`Address lookup failed (${res.status}) — try again in a moment`);
    return Array.isArray(res.json) && res.json.length ? res.json[0] : null;
  },

  /** Photon guesses: asked for a house it doesn't know, it offers another one, on a different
      street. So an answer counts only when it is the thing that was asked for — that house
      number on that street, that street, that ZIP code, that town — and sits in the ZIP code or
      town that was typed. Anything else is "not found", and the caller falls back to the
      street and then the town, flagged as approximate, exactly as it does with Nominatim. */
  async _geoPhoton(q, kind) {
    const want = U._geoWanted(q, kind);
    const res = await U._getJson(`https://photon.komoot.io/api/?limit=10&lang=en&q=${encodeURIComponent(want.ask)}`);
    if (!res.ok) throw new Error(`Address lookup failed (${res.status}) — try again in a moment`);
    const hits = ((res.json || {}).features || []).map(f => U._geoPhotonHit(f, want)).filter(Boolean);
    if (kind !== "town" || hits.length < 2) return hits[0] || null;
    // Several towns of one name in one state (Pennsylvania has a Washington Township in 22
    // counties): the one in the ZIP code that was typed, never just the first on the list — a trip
    // logged to the wrong one is miles that were never driven. Answers a few miles apart are one
    // town listed twice.
    const miles = (a, b) => Math.hypot((a.lat - b.lat) * 69, (a.lon - b.lon) * 69 * Math.cos(a.lat * Math.PI / 180));
    const inZip = hits.find(h => h.zip && h.zip === want.zip);
    if (inZip) return inZip;
    if (!hits.some(h => miles(hits[0], h) > 15)) return hits[0];
    // which of them: the one beside the middle of that ZIP code (no ZIP code typed: none of them)
    const z = want.zip ? await U._geoLookup(`${want.st} ${want.zip}`.trim(), "zip") : null;
    if (!z) return null;
    const [gap, nearest] = hits.map(h => [miles(z, h), h]).sort((a, b) => a[0] - b[0])[0];
    return gap <= 15 ? nearest : null;
  },

  /** What a lookup text asks for: "218 Orchard Ln, Greensburg, PA 15601" →
      {number: "218", street: "Orchard Ln", town: "Greensburg", zip: "15601", st: "PA"}.
      loose: typed without commas, so the town's name trails the street's ("Orchard Ln Greensburg"). */
  _geoWanted(q, kind) {
    const zip = (/\b(\d{5})(?:-\d{4})?\s*$/.exec(q) || [])[1] || "";
    const st = SCHEMA.stateAtEnd(q), stName = (SCHEMA.usStates.find(([c]) => c === st) || [])[1] || "";
    if (kind === "zip") return { kind, zip, st, ask: q };
    // the state and the ZIP code say where, not what: off they come
    let rest = q.replace(/[\s,]*\d{5}(?:-\d{4})?\s*$/, "");
    if (st) rest = rest.replace(new RegExp(`[\\s,]+(?:${st}|${stName.replace(/[.*+?^$()|[\]\\]/g, "\\$&")})\\.?\\s*$`, "i"), "");
    const parts = rest.split(",").map(s => s.trim()).filter(Boolean);
    const town = kind === "town" ? parts[parts.length - 1] || "" : parts.length > 1 ? parts[parts.length - 1] : "";
    if (kind === "town") return { kind, zip, st, town, ask: [town, stName || st].filter(Boolean).join(", ") };
    const m = kind === "address" ? /^(\d[\d-]*[A-Za-z]?)\s+(.+)$/.exec(parts[0] || "") : null;
    return { kind, zip, st, town, loose: parts.length === 1, number: m ? m[1] : "", street: m ? m[2] : parts[0] || "", ask: q };
  },

  /** "St. Mary's Road" and "Saint Marys Rd" → the same words. */
  _geoShort: { street: "st", saint: "st", avenue: "ave", av: "ave", road: "rd", drive: "dr", lane: "ln", court: "ct", boulevard: "blvd",
    place: "pl", parkway: "pkwy", pky: "pkwy", highway: "hwy", circle: "cir", terrace: "ter", terr: "ter", trail: "trl", turnpike: "tpke",
    square: "sq", extension: "ext", extended: "ext", crossing: "xing", cove: "cv", point: "pt", center: "ctr", centre: "ctr", heights: "hts",
    junction: "jct", plaza: "plz", ridge: "rdg", station: "sta", valley: "vly", alley: "aly", bend: "bnd", creek: "crk", crescent: "cres",
    grove: "grv", landing: "lndg", loop: "lp", manor: "mnr", mount: "mt", mountain: "mtn", fort: "ft", route: "rt", rte: "rt",
    expressway: "expy", freeway: "fwy", junior: "jr", first: "1st", second: "2nd", third: "3rd", fourth: "4th", fifth: "5th", sixth: "6th",
    seventh: "7th", eighth: "8th", ninth: "9th", tenth: "10th",
    hollow: "holw", view: "vw", estates: "ests", gardens: "gdns", meadows: "mdws", harbor: "hbr", harbour: "hbr", springs: "spgs",
    summit: "smt", trace: "trce", village: "vlg", woods: "wds", glen: "gln", green: "grn", hill: "hl", hills: "hls", forest: "frst",
    falls: "fls", ferry: "fry", field: "fld", fields: "flds", commons: "cmns", corner: "cor", corners: "cors", crest: "crst",
    knoll: "knl", mill: "ml", mills: "mls", overlook: "ovlk", shore: "shr", shores: "shrs", vista: "vis", bridge: "brg", brook: "brk",
    north: "n", south: "s", east: "e", west: "w", northeast: "ne", northwest: "nw", southeast: "se", southwest: "sw" },
  _geoWords: s => String(s || "").toLowerCase().replace(/[.'’]/g, "").replace(/[^a-z0-9]+/g, " ").trim(),
  /** Numbered roads are written every which way: "County Road 5", "Co Rd 5" and "CR 5" are one road. */
  _geoRoad: s => U._geoWords(s)
    .replace(/\b(?:county (?:road|rd|route|rt|rte|highway|hwy)|co (?:road|rd|hwy)) (?=\d)/g, "cr ")
    .replace(/\b(?:state (?:route|rt|rte|road|rd|highway|hwy)) (?=\d)/g, "sr ")
    .replace(/\bus (?:highway|hwy|route|rt|rte) (?=\d)/g, "us "),
  /** A town without what kind of town it is: "Cranberry Twp" and "Cranberry" are one place, and so
      are "Saint Marys" and "St. Marys", "Mount Pleasant" and "Mt Pleasant". */
  _geoTown: s => U._geoWords(s).replace(/^(?:city|town|township|borough|village) of /, "").replace(/ (?:twp|township|boro|borough|city|town|village)$/, "")
    .split(" ").map(w => U._geoShort[w] || w).join(" "),
  /** The same street? Compass points may be left off one of them, but must not disagree. */
  _geoSameStreet(a, b) {
    const split = s => {
      const all = U._geoRoad(s).split(" ").filter(Boolean).map(w => U._geoShort[w] || w), compass = /^(?:n|s|e|w|ne|nw|se|sw)$/;
      // (a street called just "North St" keeps its name)
      const names = all.filter(w => !compass.test(w));
      return names.length > 1 || (names.length && all.length > names.length) ? { names, points: all.filter(w => compass.test(w)) } : { names: all, points: [] };
    };
    const x = split(a), y = split(b);
    return x.names.length > 0 && x.names.join(" ") === y.names.join(" ") &&
      (!x.points.length || !y.points.length || x.points.join(" ") === y.points.join(" "));
  },

  /** Typed without commas, the town trails the street: is `typed` this street, then one of these towns? */
  _geoStreetThenTown(typed, street, towns) {
    const raw = U._geoRoad(typed).split(" ").filter(Boolean), short = ws => ws.map(w => U._geoShort[w] || w);
    const t = short(raw), s = short(U._geoRoad(street).split(" ").filter(Boolean));
    if (!s.length || t.length <= s.length || s.some((w, i) => t[i] !== w)) return false;
    const rest = U._geoTown(raw.slice(s.length).join(" "));
    return towns.some(n => !!n && U._geoTown(n) === rest);
  },

  /** One Photon answer → the same shape Nominatim gives, or null when it isn't what was asked for. */
  _geoPhotonHit(f, want) {
    const p = f.properties || {}, c = (f.geometry || {}).coordinates || [];
    if (p.countrycode !== "US" || c.length < 2) return null;
    // (checked here, answer by answer: the Springfield in the state that was typed may be second on the list)
    const code = (SCHEMA.usStates.find(([, n]) => n.toLowerCase() === String(p.state || "").toLowerCase()) || [])[0] || "";
    if (want.st && code && code !== want.st) return null;
    const same = (a, b) => !!a && !!b && U._geoWords(a) === U._geoWords(b);
    const sameTown = n => !!n && !!want.town && U._geoTown(n) === U._geoTown(want.town);
    const towns = [p.city, p.locality, p.district];
    const inZip = !!want.zip && String(p.postcode || "").slice(0, 5) === want.zip;
    const there = inZip || towns.some(sameTown) || (!want.zip && !want.town);
    const street = s => (U._geoSameStreet(s, want.street) ? there : !!want.loose && U._geoStreetThenTown(want.street, s, towns));
    let rank = 0;
    if (want.kind === "zip") rank = p.osm_value === "postcode" && p.name === want.zip ? 21 : 0;
    else if (want.kind === "town") rank = p.osm_key === "place" && p.osm_value !== "postcode" && !["house", "street", "county", "state", "country"].includes(p.type) && sameTown(p.name) ? 16 : 0;
    else if (want.number) rank = p.type === "house" && same(p.housenumber, want.number) && street(p.street) ? 30 : 0;
    else if ((p.type === "street" || p.osm_key === "highway") && street(p.name)) rank = 26;
    else if (want.kind === "address" && p.type === "house" && same(p.name, want.street) && there) rank = 30;   // a named place: "Staples, Cranberry Twp"
    if (!rank) return null;
    // Photon drops the word: "Fairfax" is Fairfax County (a city of that name has no county at all)
    const county = p.county && code !== "AK" && !/\b(?:county|parish|borough|municipality)$/i.test(p.county) ? `${p.county} ${code === "LA" ? "Parish" : "County"}` : p.county;
    const line = [p.housenumber, p.street].filter(Boolean).join(" ");
    return {
      lon: String(c[0]), lat: String(c[1]), place_rank: rank, zip: String(p.postcode || "").slice(0, 5),
      display_name: [p.name && p.name !== p.street ? p.name : "", line, p.city, [code, p.postcode].filter(Boolean).join(" ")].filter(Boolean).join(", "),
      address: { county, city: p.city || (want.kind === "town" ? p.name : undefined), state: p.state, ...(code ? { "ISO3166-2-lvl4": `US-${code}` } : {}) },
    };
  },

  /** Address → {coord: "lon,lat", approx, matched, address}: address is OpenStreetMap's own
      breakdown (county, city, state). Throws when nothing matches (err.notFound) or the
      service can't be reached.
      Plenty of rural and new-build house numbers simply aren't in OpenStreetMap.
      Rather than give up on the whole address, fall back to the street and then
      the town — a few hundred feet of error on a 60-mile drive, flagged as
      approximate so the trip can say so.
      near: when the street isn't known, the middle of its ZIP code will do (a dot on the map,
      never a drive to log). It comes before the town: "Alexandria, VA 22310" is in Fairfax
      County, and the town's name alone finds the City of Alexandria. */
  async geocodeDetail(q, { near = false } = {}) {
    const full = U.placeText(q);
    if (!full) throw new Error("No address to look up");
    const parts = full.split(",").map(s => s.trim()).filter(Boolean);
    const tries = [[full, "address"]];
    // same address minus the house number, then minus the street entirely
    // (typed without commas, a street alone could be anywhere: then only with its ZIP code)
    const noNumber = parts.length > 1 || /\d{5}(?:-\d{4})?$/.test(full) ? [parts[0].replace(/^\d[\d-]*[A-Za-z]?\s+/, ""), ...parts.slice(1)].join(", ") : "";
    if (noNumber && noNumber !== full) tries.push([noNumber, "street"]);
    const zip = near && /\b([A-Z]{2}),?\s+(\d{5})(?:-\d{4})?$/i.exec(full);
    if (zip) tries.push([`${zip[1]} ${zip[2]}`, "zip"]);
    // no house number and no street: the text is a town itself ("Greensburg, PA 15601": one name is
    // all that's left once the state and ZIP code are off). Anything else: the town is what follows the street.
    const alone = U._geoWanted(full, "street");
    if (alone.loose && !/\d/.test(alone.street)) tries.push([full, "town"]);
    else if (parts.length > 1) tries.push([parts.slice(1).join(", "), "town"]);
    const state = SCHEMA.stateAtEnd(full);
    for (let i = 0; i < tries.length; i++) {
      const hit = await U._geoLookup(tries[i][0], tries[i][1]);
      if (!hit) continue;
      // a street of the same name in another state is the wrong one, and the middle of a whole
      // state is no place at all
      const found = String((hit.address || {})["ISO3166-2-lvl4"] || "").replace(/^US-/, "");
      if ((state && found && found !== state) || Number(hit.place_rank) < 10) continue;
      return { coord: `${hit.lon},${hit.lat}`, approx: i > 0, matched: hit.display_name || tries[i][0], address: hit.address || {} };
    }
    throw Object.assign(new Error(`Couldn't find "${U.truncate(full, 38)}" — use a fuller street address`), { notFound: true });
  },

  /** Address → "lon,lat". */
  async geocode(q) { return (await U.geocodeDetail(q)).coord; },

  /** Driving route between two addresses (one way).
      → {miles, approx, matchedFrom, matchedTo}. Free OpenStreetMap services
      (the address lookup above + OSRM routing) — no API key. */
  async drivingRoute(from, to) {
    const a = await U.geocodeDetail(from);
    const b = await U.geocodeDetail(to);
    const res = await U._getJson(`https://router.project-osrm.org/route/v1/driving/${a.coord};${b.coord}?overview=false`, 20000);
    if (!res.ok) throw new Error(`Routing failed (${res.status}) — try again in a moment`);
    const js = res.json || {};
    if (js.code !== "Ok" || !js.routes || !js.routes.length) throw new Error("No driving route found between those addresses");
    return { miles: js.routes[0].distance / 1609.344, approx: a.approx || b.approx, matchedFrom: a.matched, matchedTo: b.matched };
  },

  /** One-way driving distance in miles between two addresses. */
  async drivingMiles(from, to) { return (await U.drivingRoute(from, to)).miles; },

  /** Shallow diff for the audit log: returns [{field, from, to}] */
  diff(before, after, skip = ["updatedAt", "editHistory"]) {
    const out = [];
    const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
    for (const k of keys) {
      if (skip.includes(k)) continue;
      const a = before ? before[k] : undefined;
      const b = after ? after[k] : undefined;
      if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ field: k, from: a ?? "", to: b ?? "" });
    }
    return out;
  },
};

// Convenience: tagged template alias
const html = U.html;
