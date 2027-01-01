/* app.js — mapsrkool user interface. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const MM_PER_IN = 25.4;
  const CATS = LMOsm.CATEGORIES;
  const STORE = 'lasermaps.settings.v1';

  // ---------------- state ----------------
  const st = {
    W: 304.8, H: 304.8, units: 'in', shape: 'rect', border: 6, bed: '813x508',
    layers: 3, thickness: 3, widthScale: 1.4, minDetail: 0.6, guides: true, placeMarks: true, pins: false,
    style: 'lattice', materials: null, minStrip: 1.2, looseMin: 60, label: { on: true, title: '', sub: '', subMode: 'auto', showSub: true, pos: 'bottom', font: 'oswald', size: 8, mode: 'engrave', upper: true },
    mode: 'laser', print: null,
    cats: {}, icons: [], customIcons: {}, depth: { method: 'balanced', custom: '', unknown: 'estimate', assumed: '' },
    topo: { method: 'balanced', custom: '', smooth: 1.5, minor: 0 }, view: { lat: 40.7484, lng: -73.9857, z: 15 }, place: '',
  };
  const isDepth = (m) => typeof m === 'string' && m.startsWith('depth:');
  const levelOf = (m) => (typeof m === 'number' ? m : isDepth(m) ? +m.slice(6) : null);
  /** Water on its own bottom layer (lattice style): layer 1 is water, layer 2 the land, streets from layer 3. */
  const waterLayer = () => st.style === 'lattice' && st.layers >= 3 && !!(st.cats.water && st.cats.water.on && st.cats.water.mode === 'base');
  const latLo = () => (waterLayer() ? 3 : st.layers >= 2 ? 2 : 1); // first street-lattice layer
  function resetModes() {
    const keepWater = st.style === 'lattice' && st.layers >= 3 && st.cats.water && st.cats.water.mode === 'base';
    const m = LMBuild.defaultModes(st.layers, st.style, { waterBase: keepWater });
    for (const c of CATS) {
      const prev = st.cats[c.key] || {};
      let mode = m[c.key];
      // keep water depth bands when the layer count changes (if there's still room)
      if (c.key === 'water' && isDepth(prev.mode) && st.style !== 'lattice') mode = st.layers >= 3 ? 'depth:' + Math.min(+prev.mode.slice(6), st.layers - 1) : mode;
      st.cats[c.key] = { on: prev.on != null ? prev.on : LMBuild.DEFAULT_CATS[c.key].on, mode, shade: false };
    }
  }
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORE) || '{}'); Object.assign(st, saved); } catch (e) { /* ignore */ }
  if (st.who !== 'order' && st.who !== 'make') st.who = Object.keys(saved).length ? 'make' : 'order';
  const ordering = () => st.who === 'order';
  const migrateToLattice = saved.cats && !saved.style; // saved before styles existed → start on lattice defaults
  if (migrateToLattice) { st.widthScale = 1.4; if (st.layers < 2) st.layers = 2; }
  if (!Array.isArray(st.icons)) st.icons = [];
  if (!st.customIcons || typeof st.customIcons !== 'object') st.customIcons = {};
  if (!st.outline || !Array.isArray(st.outline.rings)) st.outline = null; // the custom map outline, from the icon library
  for (const [id, c] of Object.entries(st.customIcons)) LMIcons.addCustom(id, c.label, c.rings);
  st.depth = Object.assign({ method: 'balanced', custom: '', unknown: 'estimate', assumed: '' }, saved.depth || {});
  // a logo engraved on the frame: rings traced from the picture, and a small copy of the picture (src) to trace again
  st.logo = Object.assign({ rings: null, src: '', name: '', size: 12, pos: 'bottom-right', invert: false }, saved.logo || {});
  st.topo = Object.assign({ method: 'balanced', custom: '', smooth: 1.5, minor: 0 }, saved.topo || {});
  // what the coupon being used covers ({ types, woods, maxIn, maxLayers, noPrinted }), or null: the rest is greyed out (see applyLimits)
  let limits = null;
  const limit = (k) => (limits && ordering() && (Array.isArray(limits[k]) ? limits[k].length : limits[k]) ? limits[k] : null);
  const typeOk = (t) => !limit('types') || limit('types').includes(t);
  const woodOk = (w) => !limit('woods') || limit('woods').includes(w);
  const printedOk = () => !limit('noPrinted'); // 3D-printed base or buildings in a wooden map
  const sizeOk = (mm) => !limit('maxIn') || mm <= (limit('maxIn') + 0.1) * MM_PER_IN;
  const NOT_COVERED = 'Your coupon doesn’t cover this';
  const off = (el, no) => { el.disabled = no; if (no) el.title = NOT_COVERED; else if (el.title === NOT_COVERED) el.title = ''; };
  const maxLayers = () => Math.min(st.style === 'topo' ? 12 : 8, limit('maxLayers') || 99);
  if (st.layers > maxLayers()) st.layers = maxLayers();
  if (!Array.isArray(st.materials)) { // older saves had a single bottom-layer "finish"
    const f = saved.finish;
    const bottom = { natural: 'birch', walnut: 'walnut' }[f] || (LMExport.MATERIALS[f] ? f : 'black');
    st.materials = [bottom, ...Array(Math.max(0, (st.layers || 3) - 1)).fill('birch')];
    if ((st.layers || 3) === 1) st.materials = ['birch'];
  }
  st.label = Object.assign({ on: true, title: '', sub: '', showSub: true, pos: 'bottom', font: 'oswald', size: 8, mode: 'engrave', upper: true }, saved.label || {});
  // Second line: 'auto' (coordinates), 'custom' (your text) or 'none'. Older saves only had showSub + sub.
  if (!['auto', 'custom', 'none'].includes(st.label.subMode)) st.label.subMode = st.label.showSub === false ? 'none' : (st.label.sub || '').trim() ? 'custom' : 'auto';
  if (migrateToLattice || !Object.keys(st.cats).length || CATS.some((c) => !st.cats[c.key])) resetModes();
  if (migrateToLattice) for (const ic of st.icons) if (ic.mode !== 'engrave') ic.mode = 'raised';
  // 3D-print settings (merged over the defaults so new options appear for old saves)
  const PRINT_ON = { water: true, parks: true, roads: true, paths: false, rail: true, buildings: true, title: true, icons: true };
  {
    const D = JSON.parse(JSON.stringify(LMPrint.DEFAULTS)), sp = saved.print || {};
    st.print = Object.assign(D, sp, {
      colors: Object.assign(D.colors, sp.colors || {}),
      heights: Object.assign(D.heights, sp.heights || {}),
      on: Object.assign({}, PRINT_ON, sp.on || {}),
    });
  }
  // 3D-printed backer for the street lattice
  {
    const D = JSON.parse(JSON.stringify(LMPrintBase.DEFAULTS)), sp = saved.printBase || {};
    st.printBase = Object.assign(D, sp, { colors: Object.assign(D.colors, sp.colors || {}) });
  }
  const printedBase = () => st.style === 'lattice' && st.layers >= 2 && st.printBase.on;
  // two kinds: layer 1 printed in colour (the plate), or wood with printed buildings standing through it
  const plateBase = () => printedBase() && st.printBase.kind !== 'buildings';
  const bldgBase = () => printedBase() && st.printBase.kind === 'buildings';
  /**
   * The printed buildings' colour: the one picked, or else one that stands out from the wood they
   * stand in (off-white on dark woods, charcoal on light ones).
   */
  function bldgColor() {
    if (st.printBase.insertColor) return st.printBase.insertColor;
    const m = LMExport.MATERIALS[st.materials[waterLayer() ? 1 : 0]];
    return m && !LMExport.isDark(m.color) ? '#3a3a3a' : '#eeebe4';
  }
  const PRINT_CAT = { roads_major: 'roads', roads_minor: 'roads', roads_service: 'roads' };
  /** Is this OSM category used by the current mode? */
  const catOn = (k) => (st.mode === 'print' ? !!st.print.on[PRINT_CAT[k] || k] : st.cats[k].on);
  let save = () => {
    try { localStorage.setItem(STORE, JSON.stringify(st)); } catch (e) {
      // full storage: a logo's picture copy is the only big thing; keep its outline and drop the picture
      if (st.logo && st.logo.src) { st.logo.src = ''; try { localStorage.setItem(STORE, JSON.stringify(st)); } catch (e2) { /* ignore */ } }
    }
    scheduleQuote();
  };

  let raw = null;        // downloaded data: { id, json, bbox (covers the frame + margin), cats: Set, elev }
  const bedFailed = new Set(); // areas NOAA couldn't serve this session: use the terrain tiles instead
  let cur = null;        // the frame used for the last build: { bbox, center, areaText }
  let result = null;     // build output
  let built = null;      // settings snapshot used for result
  // UI headings use the same Oswald the titles are engraved in (bundled, no network)
  try {
    if (window.FontFace && window.LMFontData && LMFontData.oswald) {
      const bin = atob(LMFontData.oswald), buf = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
      new FontFace('LM Oswald', buf.buffer, { weight: '400 700' }).load().then((f) => document.fonts.add(f)).catch(() => {});
    }
  } catch (e) { /* fall back to system fonts */ }
  let previewMode = 'stack';
  let viewer = null; // 3D viewer, created on first use
  let place = st.place || '';

  // ---------------- saved map data (IndexedDB) ----------------
  /** Downloaded areas are kept on this computer so reloads and revisits don't download again. */
  const AreaCache = (() => {
    const KEEP = 6;
    let meta = []; // [{ id, bbox, cats, hasElev, hasBed, ts }]
    let dbp = null;
    const db = () => dbp || (dbp = new Promise((res, rej) => {
      const r = indexedDB.open('lasermaps', 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('meta', { keyPath: 'id' }); r.result.createObjectStore('data', { keyPath: 'id' }); };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
    const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    async function init() {
      try { meta = await req((await db()).transaction('meta').objectStore('meta').getAll()); } catch (e) { meta = []; }
    }
    function lookup(b, cats) {
      const ok = meta.filter((m) => covers(m.bbox, b) && cats.every((k) => m.cats.includes(k)));
      return ok.sort((a, c) => c.ts - a.ts)[0] || null;
    }
    async function load(id) {
      const d = await req((await db()).transaction('data').objectStore('data').get(id));
      const m = meta.find((x) => x.id === id);
      m.ts = Date.now();
      return { id, json: d.json, elev: d.elev || null, bed: d.bed || null, wd: d.wd || null, bbox: m.bbox, cats: new Set(m.cats) };
    }
    async function store(r) {
      try {
        const m = { id: r.id, bbox: r.bbox, cats: [...r.cats], hasElev: !!r.elev, hasBed: !!r.bed, ts: Date.now() };
        meta = meta.filter((x) => x.id !== r.id).concat(m);
        const old = meta.sort((a, c) => c.ts - a.ts).slice(KEEP);
        meta = meta.slice(0, KEEP);
        const tx = (await db()).transaction(['meta', 'data'], 'readwrite');
        tx.objectStore('meta').put(m);
        tx.objectStore('data').put({ id: r.id, json: r.json, elev: r.elev || null, bed: r.bed || null, wd: r.wd || null });
        for (const o of old) { tx.objectStore('meta').delete(o.id); tx.objectStore('data').delete(o.id); }
      } catch (e) { console.warn('could not save map data', e); }
    }
    async function clear() {
      meta = [];
      try { const tx = (await db()).transaction(['meta', 'data'], 'readwrite'); tx.objectStore('meta').clear(); tx.objectStore('data').clear(); } catch (e) { /* ignore */ }
    }
    return { init, lookup, load, store, clear, count: () => meta.length };
  })();

  // ---------------- map ----------------
  const map = L.map('map', { zoomSnap: 0.1, zoomDelta: 0.5, wheelPxPerZoomLevel: 90 }).setView([st.view.lat, st.view.lng], st.view.z);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);

  function frameRect() {
    const size = map.getSize();
    const pad = 46;
    const aw = size.x - pad * 2, ah = size.y - pad * 2;
    const ar = st.W / st.H;
    let w = aw, h = aw / ar;
    if (h > ah) { h = ah; w = ah * ar; }
    return { x: (size.x - w) / 2, y: (size.y - h) / 2, w, h };
  }
  let lastBBox = null;
  // Wood that was already cut, read back from an earlier ZIP: { name, bbox, W, H, N, layers: {k: {board, cut, score, engrave}} }.
  // While it's set the frame is locked to that ZIP's area and the wooden layers come from its files.
  let wood = null;
  function frameBBox() {
    if (wood) return wood.bbox;
    const size = map.getSize();
    if (!$('mapWrap').classList.contains('on') || size.x < 50 || size.y < 50) return lastBBox;
    const r = frameRect();
    const nw = map.containerPointToLatLng([r.x, r.y]);
    const se = map.containerPointToLatLng([r.x + r.w, r.y + r.h]);
    lastBBox = { n: nw.lat, w: nw.lng, s: se.lat, e: se.lng, wh: st.W / st.H };
    return lastBBox;
  }
  function shapePath(r) {
    if (st.shape === 'circle') {
      const rr = Math.min(r.w, r.h) / 2, cx = r.x + r.w / 2, cy = r.y + r.h / 2;
      return `M${cx - rr},${cy}a${rr},${rr} 0 1,0 ${rr * 2},0a${rr},${rr} 0 1,0 ${-rr * 2},0Z`;
    }
    if (st.shape === 'custom' && st.outline) {
      const k = r.w / st.W, rings = LMBuild.outlineRings({ W: st.W, H: st.H, outline: st.outline });
      return rings.map((q) => 'M' + q.map(([x, y]) => `${(r.x + x * k).toFixed(1)},${(r.y + (st.H - y) * k).toFixed(1)}`).join('L') + 'Z').join('');
    }
    if (st.shape === 'hex') {
      const { x, y, w, h } = r;
      return `M${x},${y + h / 2}L${x + w / 4},${y}L${x + 3 * w / 4},${y}L${x + w},${y + h / 2}L${x + 3 * w / 4},${y + h}L${x + w / 4},${y + h}Z`;
    }
    return `M${r.x},${r.y}h${r.w}v${r.h}h${-r.w}Z`;
  }
  function drawFrame() {
    const size = map.getSize();
    if (!$('mapWrap').classList.contains('on') || size.x < 50) { markStale(); return; }
    const r = frameRect();
    const svg = $('frameMask');
    svg.setAttribute('viewBox', `0 0 ${size.x} ${size.y}`);
    const sp = shapePath(r);
    const inner = frameOverlay(r);
    svg.innerHTML =
      `<path d="M0,0H${size.x}V${size.y}H0Z ${sp}" fill="rgba(7,18,29,.5)" fill-rule="evenodd"/>` +
      (st.shape !== 'rect' ? `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="none" stroke="#fff" stroke-opacity=".5" stroke-dasharray="2 4"/>` : '') +
      `<path d="${sp}" fill="none" stroke="#07121d" stroke-width="3"/><path d="${sp}" fill="none" stroke="#fff" stroke-width="1.2"/>` + inner;
    const lab = $('frameLabel');
    lab.style.left = r.x + r.w / 2 + 'px';
    lab.style.top = r.y + 'px';
    const a = areaInfo();
    lab.textContent = `${sizeText()}  ·  ${a.wKm} × ${a.hKm} km`;
    updateReadout(a);
  }
  // Border rim + title preview inside the frame (cached: text shaping isn't free).
  let ovKey = '', ovSvg = '', ovCenter = null;
  function resolvedLabel(center) {
    const c = center || ovCenter || [st.view.lat, st.view.lng];
    return Object.assign({}, st.label, {
      title: st.label.title.trim() || place || '',
      showSub: st.label.subMode !== 'none',
      sub: st.label.subMode === 'custom' ? st.label.sub.trim() : st.label.subMode === 'auto' ? LMText.formatCoords(c[0], c[1]) : '',
    });
  }
  function frameOverlay(r) {
    const s = { W: st.W, H: st.H, shape: st.shape, border: st.border, label: resolvedLabel(), outline: st.shape === 'custom' ? st.outline : null };
    const key = JSON.stringify([r, s.W, s.H, s.shape, s.border, s.label, s.outline && s.outline.id]);
    if (key === ovKey) return ovSvg;
    const k = r.w / st.W, S = LMGeom.SCALE;
    const d = (paths) => paths.map((p) => 'M' + p.map((q) => `${(r.x + (q.X / S) * k).toFixed(1)},${(r.y + (st.H - q.Y / S) * k).toFixed(1)}`).join('L') + 'Z').join('');
    try {
      const frame = LMBuild.makeFrame(s), inner = LMBuild.innerFrame(s, frame);
      const rim = inner === frame ? [] : LMGeom.difference(frame, inner);
      const text = s.label.on ? LMText.geometry(s).paths : [];
      ovSvg = (rim.length ? `<path d="${d(rim)}" fill="rgba(255,250,240,.55)" fill-rule="evenodd"/><path d="${d(inner)}" fill="none" stroke="#e2c48f" stroke-width="1.2" stroke-dasharray="4 4" opacity=".9"/>` : '') +
        (text.length ? `<path d="${d(text)}" fill="#3b2412" fill-rule="nonzero"/>` : '');
    } catch (e) { console.warn(e); ovSvg = ''; }
    ovKey = key;
    return ovSvg;
  }
  function areaInfo() {
    const b = frameBBox();
    const midLat = (b.n + b.s) / 2, midLng = (b.e + b.w) / 2;
    const wm = map.distance([midLat, b.w], [midLat, b.e]);
    const hm = map.distance([b.n, midLng], [b.s, midLng]);
    const fmt = (m) => (m >= 10000 ? (m / 1000).toFixed(1) : m >= 1000 ? (m / 1000).toFixed(2) : (m / 1000).toFixed(3));
    return { b, wm, hm, wKm: fmt(wm), hKm: fmt(hm), km2: (wm * hm) / 1e6, scale: Math.round(wm / (st.W / 1000)), center: [midLat, midLng] };
  }
  function updateReadout(a) {
    a = a || areaInfo();
    $('areaReadout').innerHTML =
      `Area: <b>${a.wKm} × ${a.hKm} km</b> (${a.km2.toFixed(1)} km²)<br>` +
      `Scale ≈ 1 : ${a.scale.toLocaleString()} · centre ${a.center[0].toFixed(4)}, ${a.center[1].toFixed(4)}` +
      (a.km2 > 40 ? `<br><span style="color:var(--score)">Large area — downloading may be slow and streets will be very fine.</span>` : '');
    markStale();
  }
  map.on('move zoom resize', drawFrame);
  // moving the map by hand leaves the locked area of an earlier ZIP's wood
  let fittingWood = false;
  map.on('dragstart', () => wood && clearWood('You moved the map, so it no longer matches the wood from the ZIP.'));
  map.on('zoomstart', () => wood && !fittingWood && clearWood('You zoomed the map, so it no longer matches the wood from the ZIP.'));
  map.on('moveend', () => {
    if (st.label.on && st.label.subMode === 'auto') { ovCenter = areaInfo().center; drawFrame(); renderLabelUI(); }
    const c = map.getCenter();
    st.view = { lat: c.lat, lng: c.lng, z: map.getZoom() };
    save();
  });
  new ResizeObserver(() => { map.invalidateSize(); drawFrame(); }).observe($('mapWrap'));

  // ---------------- search ----------------
  $('searchForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = $('search').value.trim();
    if (!q) return;
    const ll = q.match(/^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/);
    const box = $('searchResults');
    if (ll) { map.setView([+ll[1], +ll[2]], 15); place = `${(+ll[1]).toFixed(4)}, ${(+ll[2]).toFixed(4)}`; box.innerHTML = ''; return; }
    box.innerHTML = '<span class="hint">Searching…</span>';
    try {
      const res = await fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&q=' + encodeURIComponent(q), { headers: { Accept: 'application/json' } });
      const list = await res.json();
      if (!list.length) { box.innerHTML = '<span class="hint">No places found. Try adding the country, or type “lat, lon”.</span>'; return; }
      box.innerHTML = '';
      list.forEach((p, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = p.display_name;
        b.onclick = () => go(p);
        box.appendChild(b);
        if (i === 0) go(p, true);
      });
    } catch (err) {
      box.innerHTML = '<span class="hint">Search is unavailable right now — just pan the map, or type “lat, lon”.</span>';
    }
    function go(p, keepList) {
      if (p.boundingbox) {
        const [s, n, w, e] = p.boundingbox.map(Number);
        const latSpan = n - s;
        if (latSpan < 0.06) map.setView([+p.lat, +p.lon], 15.5);
        else map.fitBounds([[s, w], [n, e]], { padding: [60, 60], maxZoom: 15.5 });
      } else map.setView([+p.lat, +p.lon], 15);
      place = p.name || p.display_name.split(',')[0];
      st.place = place; save(); renderLabelUI(); drawFrame(); changed();
      if (!keepList) box.innerHTML = '';
    }
  });

  // ---------------- size controls ----------------
  const toU = (mm) => (st.units === 'in' ? +(mm / MM_PER_IN).toFixed(2) : +mm.toFixed(1));
  const fromU = (v) => (st.units === 'in' ? v * MM_PER_IN : v);
  function sizeText() {
    return st.units === 'in'
      ? `${toU(st.W)} × ${toU(st.H)} in`
      : `${toU(st.W)} × ${toU(st.H)} mm`;
  }
  function syncSizeInputs() {
    $('w').value = toU(st.W); $('h').value = toU(st.H); $('units').value = st.units;
    const key = `${+st.W.toFixed(1)}x${+st.H.toFixed(1)}`;
    const opt = [...$('preset').options].find((o) => o.value === key);
    $('preset').value = opt ? key : 'custom';
    document.querySelectorAll('#shape button').forEach((b) => b.classList.toggle('on', b.dataset.v === st.shape));
    $('outlineBox').hidden = st.shape !== 'custom';
    $('outlineNow').textContent = st.shape !== 'custom' ? '' : st.outline
      ? `Outline: ${st.outline.label.replace(/^• /, '')}. Search to change it.`
      : 'Search for a shape to use as the outline of your map.';
    $('border').value = st.border;
    $('bed').value = st.bed;
    checkBed();
  }
  function checkBed() {
    if (st.mode === 'print') {
      const [pw, ph] = st.print.printer.split('x').map(Number);
      const ok = (st.W <= pw && st.H <= ph) || (st.W <= ph && st.H <= pw);
      $('sizeWarn').hidden = ok;
      $('sizeWarn').textContent = ok ? '' : `This size is bigger than the selected printer's ${pw} × ${ph} mm bed. Choose a smaller size.`;
      return;
    }
    const [bw, bh] = st.bed.split('x').map(Number);
    const fits = (st.W <= bw && st.H <= bh);
    const fitsRot = (st.W <= bh && st.H <= bw);
    const el = $('sizeWarn');
    const opt = $('bed').selectedOptions[0];
    const bedName = opt ? `${opt.parentElement.label ? opt.parentElement.label.replace(/ \(.*\)$/, '') + ' ' : ''}${opt.text}` : `${bw}×${bh} mm`;
    if (!fits && !fitsRot) { el.hidden = false; el.textContent = `This size is bigger than the selected laser's bed: ${bedName}. Choose a smaller size or a bigger machine.`; }
    else if (!fits) { el.hidden = false; el.textContent = 'Tip: this fits the bed only when rotated 90°. Rotate it in your laser software after importing.'; }
    else el.hidden = true;
  }
  $('preset').addEventListener('change', () => {
    const v = $('preset').value;
    if (v === 'custom') return;
    const [w, h] = v.split('x').map(Number);
    st.W = w; st.H = h;
    if (st.shape === 'circle') st.H = st.W;
    st.units = / in$/.test($('preset').selectedOptions[0].text) ? 'in' : 'mm';
    syncSizeInputs(); changed(true);
  });
  const sizeInput = (which) => () => {
    const v = parseFloat($(which).value);
    if (!(v > 0)) return;
    const mm = sizeOk(fromU(v)) ? fromU(v) : limit('maxIn') * MM_PER_IN;
    st[which === 'w' ? 'W' : 'H'] = mm;
    if (st.shape === 'circle') { st.W = st.H = mm; }
    syncSizeInputs(); changed(true);
  };
  $('w').addEventListener('change', sizeInput('w'));
  $('h').addEventListener('change', sizeInput('h'));
  $('units').addEventListener('change', () => { st.units = $('units').value; syncSizeInputs(); drawFrame(); save(); });
  $('rotate').addEventListener('click', () => { [st.W, st.H] = [st.H, st.W]; syncSizeInputs(); changed(true); });
  document.querySelectorAll('#shape button').forEach((b) => b.addEventListener('click', () => {
    st.shape = b.dataset.v;
    if (st.shape === 'circle') st.H = st.W = Math.min(st.W, st.H);
    if (st.shape === 'custom' && st.outline) fitToOutline();
    syncSizeInputs(); changed(true);
    if (st.shape === 'custom' && !st.outline) $('outlineQuery').focus();
  }));
  // custom outline: any solid shape from the icon library becomes the edge of the map
  let outlineTimer = null;
  /** Match the height to the outline's proportions, so the frame has no wasted space. */
  function fitToOutline() {
    const [w, h] = LMBuild.outlineAspect(st.outline);
    if (w > 0 && h > 0) st.H = Math.round(st.W * (h / w) * 10) / 10;
    if (!sizeOk(st.H)) { const k = limit('maxIn') * MM_PER_IN / st.H; st.W = Math.round(st.W * k * 10) / 10; st.H = Math.round(st.H * k * 10) / 10; }
  }
  const searchOutlines = (q) => iconSearch(q, $('outlineResults'), $('outlineNote'), (f, b) => {
    st.outline = { id: f.id, label: f.label, rings: f.rings };
    $('outlineResults').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    fitToOutline(); syncSizeInputs(); changed(true);
  }, 'Click one to make it the outline. The map fits inside it, with the solid border around the edge.');
  $('outlineQuery').addEventListener('input', () => {
    clearTimeout(outlineTimer);
    outlineTimer = setTimeout(() => searchOutlines($('outlineQuery').value.trim()), 350);
  });
  $('outlineQuery').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(outlineTimer); searchOutlines($('outlineQuery').value.trim()); } });
  $('border').addEventListener('change', () => { st.border = Math.max(0, +$('border').value || 0); changed(); });
  $('bed').addEventListener('change', () => { st.bed = $('bed').value; checkBed(); changed(); });

  // ---------------- layer controls ----------------
  const woodColor = (k, N) => LMExport.layerColor(k, N, st.materials);
  /** A bottom board the coupon covers: black if it can be, else something that stands out from the board above. */
  const baseWood = (above) => (woodOk('black') ? 'black' : limit('woods').find((w) => w !== above) || above);
  /** Keep one material per layer when the layer count changes. */
  function ensureMaterials() {
    const N = st.layers, m = Array.isArray(st.materials) && st.materials.length ? st.materials : LMExport.schemeMaterials('birch-black', N);
    const top = m[m.length - 1] || 'birch';
    if (N === 1) { st.materials = [top]; return; }
    const out = [m.length > 1 || N === 1 ? m[0] : baseWood(top), ...m.slice(1, N)];
    while (out.length < N) out.push(top);
    st.materials = out;
  }
  /** A colour scheme's woods for this stack; with a water layer the scheme starts on the land above it. */
  function schemeFor(key) {
    return waterLayer() ? [st.materials[0] || 'blue', ...LMExport.schemeMaterials(key, st.layers - 1)] : LMExport.schemeMaterials(key, st.layers);
  }
  function currentScheme() {
    for (const key of Object.keys(LMExport.SCHEMES)) {
      if (schemeFor(key).join() === st.materials.join()) return key;
    }
    return 'custom';
  }
  /** Does the coupon cover a scheme's woods? (A printed base replaces the bottom board.) */
  const schemeOk = (key) => key === 'custom' || schemeFor(key).slice(plateBase() ? 1 : 0).every(woodOk);
  /** After the app itself picks woods: swap to ones the coupon covers. */
  function fitWoods() {
    if (st.materials.slice(plateBase() ? 1 : 0).every(woodOk)) return;
    const key = Object.keys(LMExport.SCHEMES).find(schemeOk);
    st.materials = key ? schemeFor(key) : st.materials.map((m) => (woodOk(m) ? m : limit('woods')[0]));
  }
  function renderSwatches() {
    const cur = currentScheme(), n = Math.min(st.layers, 4);
    const keys = Object.keys(LMExport.SCHEMES).concat(cur === 'custom' ? ['custom'] : []);
    $('schemeSw').innerHTML = keys.map((key) => {
      const mats = key === 'custom' ? st.materials.slice(-4) : LMExport.schemeMaterials(key, Math.max(2, n));
      const name = key === 'custom' ? 'Your mix' : LMExport.SCHEMES[key].name.replace(/\s*\(.*\)/, '');
      const chip = mats.map((m) => `<i style="background:${(LMExport.MATERIALS[m] || {}).color || '#888'}"></i>`).join('');
      return `<button type="button" role="radio" aria-checked="${key === cur}" class="${key === cur ? 'on' : ''}" data-k="${key}"${schemeOk(key) ? '' : ` disabled title="${NOT_COVERED}"`}><span class="chip">${chip}</span>${esc(name)}</button>`;
    }).join('');
    $('schemeSw').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.k === 'custom' || b.dataset.k === currentScheme()) return;
      $('scheme').value = b.dataset.k; $('scheme').dispatchEvent(new Event('change'));
    }));
  }
  function renderLayerUI() {
    const N = st.layers;
    const lat = st.style === 'lattice', topo = st.style === 'topo';
    $('lCount').textContent = N;
    off($('lPlus'), N >= maxLayers() && !!limit('maxLayers')); $('lPlus').disabled = N >= maxLayers(); $('lMinus').disabled = N <= 1;
    $('thick').value = st.thickness;
    document.querySelectorAll('#style button').forEach((b) => { b.classList.toggle('on', b.dataset.v === st.style); off(b, !typeOk(b.dataset.v)); });
    ensureMaterials();
    $('scheme').value = currentScheme();
    renderSwatches();
    $('layerHint').innerHTML = topo
      ? 'The <b>land is the wood</b>: each layer is the ground above a height, so hills rise board by board. Water sits below the lowest land, flat or in depth bands, and streets are engraved on whichever layer they cross.'
      : lat
      ? 'The <b>streets are the wood</b>: one connected cut-out sitting on a backer board (layer 1). Raise important roads to higher layers so they stand taller. Water and parks can be outlined or engraved on the backer.'
      : 'For each map feature, choose how deep it is cut. <b>Layer 1</b> is the bottom board. A feature set to “Layer 2” is cut out of every board above layer 2, so it appears recessed down to layer 2.';
    document.querySelectorAll('.lat-only').forEach((el) => (el.hidden = !lat));
    document.querySelectorAll('.topo-only').forEach((el) => (el.hidden = !topo));
    $('featTable').classList.toggle('no-tint', lat);
    // stack diagram
    const sd = $('stackDiagram');
    sd.innerHTML = '';
    for (let k = 1; k <= N; k++) {
      const showing = CATS.filter((c) => st.cats[c.key].on && (lat ? Math.max(latLo(), Math.min(st.cats[c.key].mode, N)) : st.cats[c.key].mode) === k && typeof st.cats[c.key].mode === 'number').map((c) => c.label.split(' (')[0].toLowerCase());
      const wm = st.cats.water.on && st.cats.water.mode;
      if (lat && waterLayer() && k <= 2) showing.push(k === 1 ? 'water' : 'land, with the water cut out');
      else if (lat && k === 1 && N > 1) showing.push('backer board');
      if (!lat && isDepth(wm) && k <= +wm.slice(6)) showing.unshift(k === 1 ? 'deepest water' : k === +wm.slice(6) ? 'shallow water' : 'mid-depth water');
      if (topo) {
        const L0 = (wm && levelOf(wm)) || 0;
        if (k > L0) showing.unshift(topoBandText(k, L0, N));
      }
      const row = document.createElement('div');
      row.className = 'stack-row';
      const d = document.createElement('div');
      d.className = 'bar' + (LMExport.isDark(woodColor(k, N)) ? ' dark' : '');
      d.style.background = woodColor(k, N);
      d.textContent = `Layer ${k}${k === 1 ? ' (bottom)' : ''}${k === N && N > 1 ? ' (top)' : ''}${showing.length ? (lat && k > 1 ? ' — ' : ' — shows ') + showing.join(', ') : ''}`;
      d.title = d.textContent;
      const sel = document.createElement('select');
      sel.setAttribute('aria-label', `material for layer ${k}`);
      sel.innerHTML = Object.entries(LMExport.MATERIALS).map(([key, m]) => `<option value="${key}"${woodOk(key) ? '' : ' disabled'}>${m.name}</option>`).join('');
      sel.value = st.materials[k - 1];
      if (k === 1 && bldgBase()) d.textContent += ' — windows for the 3D-printed buildings';
      if (k === 1 && plateBase()) {
        d.style.background = `linear-gradient(90deg, ${st.printBase.colors.water}, ${st.printBase.colors.land} 45%, ${st.printBase.colors.parks})`;
        d.classList.remove('dark');
        d.textContent = 'Layer 1 (bottom) — 3D-printed in colour';
        d.title = d.textContent;
        sel.innerHTML = '<option>3D-printed</option>'; sel.disabled = true;
      }
      sel.addEventListener('change', () => { st.materials[k - 1] = sel.value; renderLayerUI(); renderIcons(); repaintPreview(); });
      row.append(d, sel);
      sd.prepend(row); // top layer first
    }
    // feature table
    const tb = $('featTable').querySelector('tbody');
    tb.innerHTML = '';
    for (const c of CATS) {
      const cs = st.cats[c.key];
      const tr = document.createElement('tr');
      if (!cs.on) tr.className = 'off';
      const opts = [];
      if (lat) {
        const lo = latLo();
        for (let k = lo; k <= N; k++) {
          const txt = N === 1 ? 'Cut as lattice' : N - lo === 0 ? 'Raised' : k === N ? 'Raised, tallest' : ordering() ? `Raised, ${k === lo ? 'lowest' : `level ${k - lo + 1}`}` : `Raised to layer ${k}`;
          opts.push(`<option value="${k}">${txt}${!ordering() && N > 2 && k === N ? ` (layer ${k})` : ''}</option>`);
        }
        if (plateBase()) opts.push(`<option value="${typeof cs.mode === 'number' ? 'outline' : cs.mode}">Coloured on the base</option>`);
        else if (bldgBase() && c.key === 'buildings') opts.push(`<option value="engrave">3D-printed (small ones engraved)</option>`, `<option value="outline">3D-printed (small ones drawn as a line)</option>`);
        else opts.push(`<option value="outline">Drawn as a line</option>`, `<option value="engrave">Engraved (darker)</option>`);
        // water on its own layer: adds a layer at the bottom (not with the colour printed base, which colours the water itself)
        if (c.key === 'water' && !plateBase() && (cs.mode === 'base' || (N + 1 <= maxLayers() && woodOk('blue')))) opts.push(`<option value="base">Its own layer at the bottom</option>`);
      } else {
        opts.push(`<option value="engrave">Engraved on top</option>`, `<option value="outline">Drawn as a line</option>`);
        if (c.key === 'water') for (let k = 2; k < N; k++) opts.push(`<option value="depth:${k}">${ordering() ? 'Shows its real depth' + (N > 3 ? ` (${k} steps)` : '') : `Depth bands → layers 1–${k}`}</option>`);
        for (let k = 1; k < N; k++) opts.push(`<option value="${k}">${ordering() ? (k === 1 ? 'Sunk, deepest' : `Sunk ${N - k} level${N - k === 1 ? '' : 's'}`) : `Cut to layer ${k}`}</option>`);
      }
      const swc = bldgBase() && c.key === 'buildings' && typeof cs.mode !== 'number' ? bldgColor()
        : plateBase() && typeof cs.mode !== 'number' ? (st.printBase.colors[PB_COLOR[c.key]] || st.printBase.colors.land)
        : levelOf(cs.mode) != null ? woodColor(isDepth(cs.mode) ? 1 : Math.min(cs.mode, N), N) : cs.mode === 'outline' ? 'transparent;border:1.5px solid #4f7fa3' : '#3b2412';
      tr.innerHTML =
        `<td><input type="checkbox" ${cs.on ? 'checked' : ''} aria-label="include ${c.label}"></td>` +
        `<td><span class="sw" style="background:${swc}"></span>${c.label}</td>` +
        `<td><select>${opts.join('')}</select></td>` +
        `<td><input type="checkbox" ${cs.shade ? 'checked' : ''} ${levelOf(cs.mode) != null ? '' : 'disabled'} title="Engrave the recessed area so it looks darker (slower)"></td>`;
      const [onBox, sel, shadeBox] = [tr.querySelector('td:first-child input'), tr.querySelector('select'), tr.querySelector('td:last-child input')];
      sel.value = String(cs.mode);
      if (sel.value !== String(cs.mode)) { cs.mode = LMBuild.defaultModes(N, st.style)[c.key]; sel.value = String(cs.mode); }
      onBox.addEventListener('change', () => { cs.on = onBox.checked; renderLayerUI(); changed(cs.on && !(raw && raw.cats.has(c.key))); });
      sel.addEventListener('change', () => {
        const next = /^\d+$/.test(sel.value) ? +sel.value : sel.value;
        if (c.key === 'water' && lat && (next === 'base') !== (cs.mode === 'base')) { setWaterLayer(next === 'base', next); return; }
        cs.mode = next;
        renderLayerUI(); changed();
      });
      shadeBox.addEventListener('change', () => { cs.shade = shadeBox.checked; changed(); });
      tb.appendChild(tr);
    }
    renderDepthOpts();
    renderTopoOpts();
    renderPrintBaseUI();
    $('widthScale').value = st.widthScale; $('wsOut').textContent = (+st.widthScale).toFixed(2) + '×';
    $('minDetail').value = st.minDetail; $('mdOut').textContent = (+st.minDetail).toFixed(1);
    $('guides').checked = st.guides; $('placeMarks').checked = st.placeMarks !== false; $('pins').checked = st.pins; $('aisles').checked = !!st.aisles;
    $('minStrip').value = st.minStrip; $('msOut').textContent = (+st.minStrip).toFixed(1);
    $('looseMin').value = st.looseMin;
  }
  /** Height of the glued-up wood: a printed plate replaces most of layer 1; printed buildings add their sheet. */
  function stackThickness() {
    const N = result.layers.length, b = result.base;
    return b && b.kind === 'buildings' ? built.thickness * N + b.z.sheet : built.thickness * N - (b ? built.thickness - b.z.seat : 0);
  }
  const PB_COLOR = { water: 'water', parks: 'parks', buildings: 'buildings', roads_major: 'streets', roads_minor: 'streets', roads_service: 'streets', paths: 'streets', rail: 'streets' };
  // ---------------- printed backer ----------------
  const PB_ROWS = [
    { key: 'land', label: 'Land & plate' },
    { key: 'water', label: 'Water' },
    { key: 'parks', label: 'Parks & green space' },
    { key: 'buildings', label: 'Buildings' },
    { key: 'streets', label: 'Streets left on the base' },
    { key: 'title', label: 'Title (cut-out letters)' },
    { key: 'icons', label: 'Engraved icons' },
    { key: 'labels', label: 'Text labels' },
  ];
  function renderPrintBaseUI() {
    const P = st.printBase, bldg = P.kind === 'buildings';
    $('pbaseBox').classList.toggle('off', st.layers < 2);
    const kind = !P.on ? 'none' : bldg ? 'buildings' : 'plate';
    for (const r of document.querySelectorAll('input[name="pbKind"]')) {
      r.checked = r.value === kind;
      // the colour plate colours the water itself, so it can't go under a water layer
      const no = r.value !== 'none' && !printedOk();
      r.disabled = no || (st.layers < 2 && r.value !== 'none') || (r.value === 'plate' && waterLayer());
      r.closest('label').classList.toggle('no', no);
      r.closest('label').title = no ? NOT_COVERED : r.value === 'plate' && waterLayer() ? 'Not with water on its own layer: the printed base colours the water itself.' : '';
    }
    $('pbFields').hidden = !printedBase();
    $('pbFields').classList.toggle('k-bldg', bldg); $('pbFields').classList.toggle('k-plate', !bldg);
    $('pbSheet').value = P.sheet; $('pbMinHole').value = P.minHole; $('pbWeb').value = P.web;
    $('pbPrinter').value = P.printer;
    $('pbWater').value = P.water;
    $('pbTop').value = P.top; $('pbRecess').value = P.recess; $('pbClear').value = P.clearance;
    $('pbWMin').value = P.waterMin; $('pbWMax').value = P.waterMax;
    $('pbBldg').value = P.buildings; $('pbBScale').value = P.bScale; $('pbBMin').value = P.bMin;
    $('pbBScaleRow').hidden = P.buildings !== 'real' && !bldg;
    $('pbWaterRow').hidden = P.water === 'level';
    $('pbWMax').disabled = P.water !== 'bathy';
    const tb = $('pbTable').querySelector('tbody');
    tb.innerHTML = '';
    for (const r of PB_ROWS) {
      if (bldg && r.key !== 'buildings') continue; // only the buildings show
      const tr = document.createElement('tr');
      const auto = bldg && !P.insertColor;
      tr.innerHTML = `<td>${r.label}${bldg ? (auto ? ' <small class="opt">(picked to stand out from the wood)</small>' : ' <button type="button" class="link small">match the wood</button>') : ''}</td><td><input type="color" value="${bldg ? bldgColor() : P.colors[r.key]}" aria-label="${r.label} colour"></td>`;
      const col = tr.querySelector('input');
      const back = tr.querySelector('button');
      if (back) back.onclick = () => { P.insertColor = null; recolourBase(); renderPrintBaseUI(); renderLayerUI(); };
      col.oninput = () => { if (bldg) P.insertColor = col.value; else P.colors[r.key] = col.value; recolourBase(); };
      col.onchange = () => renderLayerUI();
      tb.appendChild(tr);
    }
  }
  /** Colours don't change the geometry: repaint without rebuilding. */
  function recolourBase() {
    save();
    if (!result || !result.base || !built) return;
    built.printBase.colors = Object.assign({}, st.printBase.colors, bldgBase() ? { buildings: bldgColor() } : {});
    result.base.colors = built.printBase.colors;
    for (const t of result.base.tiles) for (const p of t.parts) p.color = result.base.colors[p.key];
    if (viewer) { viewer.invalidate(); viewer.modelFor = null; }
    renderPreview();
  }
  $('pbPrinter').innerHTML = LMPrint.PRINTERS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  for (const r of document.querySelectorAll('input[name="pbKind"]')) r.addEventListener('change', () => {
    if (!r.checked) return;
    st.printBase.on = r.value !== 'none';
    if (r.value !== 'none') st.printBase.kind = r.value;
    if (!plateBase() && !woodOk(st.materials[0])) st.materials[0] = baseWood(st.materials[1]); // the wooden board is back
    // printed buildings need the buildings, and not raised in wood
    const b = st.cats.buildings;
    if (r.value === 'buildings' && (!b.on || typeof b.mode === 'number')) { b.on = true; b.mode = 'engrave'; }
    renderPrintBaseUI(); renderLayerUI(); changed(r.value === 'buildings' && !(raw && raw.cats.has('buildings')));
  });
  $('pbPrinter').addEventListener('change', () => { st.printBase.printer = $('pbPrinter').value; changed(); });
  $('pbWater').addEventListener('change', () => { st.printBase.water = $('pbWater').value; renderPrintBaseUI(); changed(); });
  $('pbBldg').addEventListener('change', () => { st.printBase.buildings = $('pbBldg').value; renderPrintBaseUI(); changed(); });
  const pbNum = (id, key, lo, hi) => $(id).addEventListener('change', () => {
    const v = +$(id).value;
    st.printBase[key] = Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : LMPrintBase.DEFAULTS[key]));
    renderPrintBaseUI(); changed();
  });
  pbNum('pbTop', 'top', 1.6, 10); pbNum('pbRecess', 'recess', 0, 2); pbNum('pbClear', 'clearance', 0, 1);
  pbNum('pbWMin', 'waterMin', 0, 5); pbNum('pbWMax', 'waterMax', 0, 8);
  pbNum('pbBScale', 'bScale', 0.25, 20); pbNum('pbBMin', 'bMin', 0.2, 5);
  pbNum('pbSheet', 'sheet', 0.6, 3); pbNum('pbMinHole', 'minHole', 0.8, 6); pbNum('pbWeb', 'web', 0.6, 4);

  function renderDepthOpts() {
    const box = $('depthOpts');
    const wm = st.cats.water.on && st.cats.water.mode;
    box.hidden = !isDepth(wm) || st.style === 'lattice';
    if (box.hidden) return;
    const T = +wm.slice(6);
    $('depthMethod').value = st.depth.method;
    $('depthCustom').hidden = st.depth.method !== 'custom';
    $('depthCustom').value = st.depth.custom;
    $('depthUnknown').value = st.depth.unknown;
    $('depthAssumed').value = st.depth.assumed;
    $('depthAssumedRow').hidden = st.depth.unknown === 'flat';
    $('depthCustom').placeholder = T > 2 ? `${T - 1} depths in m, e.g. ${[5, 15, 40, 100, 250, 500, 1000].slice(0, T - 1).join(', ')}` : 'one depth in m, e.g. 10';
    let info = `${T} bands: deepest water on layer 1, shallowest on layer ${T}.`;
    const di = result && result.depthInfo;
    if (di && di.max > 0) {
      const t = di.thresholds;
      const bands = [];
      for (let i = 0; i <= t.length; i++) bands.push(i === 0 ? `0–${t[0] ?? Math.round(di.max)} m` : i === t.length ? `${t[i - 1]} m+` : `${t[i - 1]}–${t[i]} m`);
      info = `Deepest point ≈ ${Math.round(di.max)} m. Bands: ${bands.map((b, i) => `<b>${b}</b> → layer ${T - i}`).join(', ')}.`;
    } else if (di) info = `No depth for this water, so all of it is cut to layer ${T}.`;
    if (di && di.lakes && di.lakes.length) info += '<ul class="lake-list">' + di.lakes.map(lakeText).join('') + '</ul>';
    $('depthInfo').innerHTML = info;
  }
  $('depthMethod').addEventListener('change', () => { st.depth.method = $('depthMethod').value; renderDepthOpts(); changed(); });
  $('depthCustom').addEventListener('change', () => { st.depth.custom = $('depthCustom').value; changed(); });
  $('depthUnknown').addEventListener('change', () => { st.depth.unknown = $('depthUnknown').value; renderDepthOpts(); changed(); });
  $('depthAssumed').addEventListener('change', () => { const v = +$('depthAssumed').value; st.depth.assumed = v > 0 ? v : ''; changed(); });
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  /** One line per lake / sea in the depth summary. */
  function lakeText(L) {
    const name = esc(L.name || (L.sea ? 'Sea' : 'Unnamed water'));
    const m = Math.round(L.max);
    if (L.how === 'surveyed') return `<li><b>${name}</b>: surveyed (${L.src === 'noaa' ? 'NOAA' : 'terrain tiles'}), ≈ ${m} m deep</li>`;
    if (L.how === 'estimated') return `<li><b>${name}</b>: shape estimated from the shoreline, ${m} m deep ${L.src === 'wikidata' ? '(maximum depth from Wikidata)' : '(your assumed depth)'}</li>`;
    return `<li><b>${name}</b>: no depth known, cut as one level</li>`;
  }

  // ---------------- topographic style ----------------
  /** What layer k shows in the topographic style (water uses layers 1…L0). */
  function topoBandText(k, L0, N) {
    const ti = result && built && built.style === 'topo' && result.topoInfo;
    if (ti && ti.L0 === L0 && ti.thresholds.length && N === built.layers) {
      const e = [ti.min, ...ti.thresholds], b = k - L0 - 1;
      if (b >= e.length) return `land above ${Math.round(e[e.length - 1])} m`;
      return b === e.length - 1 ? `land above ${Math.round(e[b])} m` : b === 0 ? `land below ${Math.round(e[1])} m` : `land ${Math.round(e[b])}–${Math.round(e[b + 1])} m`;
    }
    return k === L0 + 1 ? 'lowest land' : k === N ? 'highest ground' : 'higher ground';
  }
  function renderTopoOpts() {
    const T = st.topo;
    $('topoMethod').value = T.method;
    $('topoCustom').hidden = T.method !== 'custom';
    $('topoCustom').value = T.custom;
    $('topoCustom').placeholder = 'heights in m, e.g. 100, 200, 300';
    $('topoSmooth').value = T.smooth; $('topoSmoothOut').textContent = (+T.smooth).toFixed(2).replace(/0$/, '') + ' mm';
    $('topoMinor').value = String(T.minor);
    const ti = result && built && built.style === 'topo' && result.topoInfo;
    let info = 'Build the preview to see the heights in this area.';
    if (ti && ti.max > ti.min) {
      info = `Land here runs from about ${Math.round(ti.min)} m to ${Math.round(ti.max)} m.`;
      if (ti.thresholds.length) info += ` Cut at ${ti.thresholds.map((t) => `<b>${Math.round(t)} m</b>`).join(', ')}.`;
    }
    $('topoInfo').innerHTML = info;
  }
  $('topoMethod').addEventListener('change', () => { st.topo.method = $('topoMethod').value; renderTopoOpts(); changed(); });
  $('topoCustom').addEventListener('change', () => { st.topo.custom = $('topoCustom').value; changed(); });
  $('topoSmooth').addEventListener('input', () => { st.topo.smooth = +$('topoSmooth').value; renderTopoOpts(); changed(); });
  $('topoMinor').addEventListener('change', () => { st.topo.minor = +$('topoMinor').value; changed(); });

  /**
   * Put the water on its own bottom layer, or take it off again: adds (or removes) layer 1, moves the
   * raised streets and icons up (or down) one layer so the lattice keeps its order, and makes layer 1 blue.
   */
  function setWaterLayer(on, otherMode) {
    if (st.style !== 'lattice') return;
    const d = on ? 1 : -1;
    if (on && st.layers + 1 > maxLayers()) return;
    st.layers += d;
    for (const c of CATS) { const cs = st.cats[c.key]; if (typeof cs.mode === 'number') cs.mode = Math.max(2, cs.mode + d); }
    for (const ic of st.icons) if (typeof ic.mode === 'number') ic.mode += d;
    if (on) st.materials = ['blue', ...st.materials];
    else st.materials = st.materials.slice(1);
    st.cats.water.on = true;
    st.cats.water.mode = on ? 'base' : (otherMode || 'outline');
    ensureMaterials(); normaliseIconModes(); renderLayerUI(); renderIcons(); changed();
  }
  /** A printed base chosen earlier but not in use (too few layers, another style) mustn't come back if the coupon doesn't cover it. */
  function dropPrinted() { if (!printedOk() && !printedBase()) st.printBase.on = false; }
  function setLayers(n) {
    n = Math.max(1, Math.min(maxLayers(), n));
    if (n === st.layers) return;
    dropPrinted();
    st.layers = n; resetModes(); normaliseIconModes(); renderLayerUI(); renderIcons(); changed();
  }
  $('lMinus').addEventListener('click', () => setLayers(st.layers - 1));
  $('lPlus').addEventListener('click', () => setLayers(st.layers + 1));
  $('thick').addEventListener('change', () => { st.thickness = Math.max(0.5, +$('thick').value || 3); changed(); });
  $('widthScale').addEventListener('input', () => { st.widthScale = +$('widthScale').value; $('wsOut').textContent = st.widthScale.toFixed(2) + '×'; changed(); });
  $('minDetail').addEventListener('input', () => { st.minDetail = +$('minDetail').value; $('mdOut').textContent = st.minDetail.toFixed(1); changed(); });
  $('guides').addEventListener('change', () => { st.guides = $('guides').checked; changed(); });
  $('placeMarks').addEventListener('change', () => { st.placeMarks = $('placeMarks').checked; changed(); });
  $('aisles').addEventListener('change', () => { st.aisles = $('aisles').checked; changed(); });
  $('pins').addEventListener('change', () => { st.pins = $('pins').checked; changed(); });
  $('minStrip').addEventListener('input', () => { st.minStrip = +$('minStrip').value; $('msOut').textContent = st.minStrip.toFixed(1); changed(); });
  $('looseMin').addEventListener('change', () => { st.looseMin = Math.max(0, +$('looseMin').value || 0); changed(); });
  $('scheme').addEventListener('change', () => {
    if ($('scheme').value === 'custom') return;
    st.materials = schemeFor($('scheme').value);
    renderLayerUI(); renderIcons(); repaintPreview();
  });
  /** Colours only change the preview + instructions, not the cut geometry: no rebuild needed. */
  function repaintPreview() {
    if (bldgBase() && !st.printBase.insertColor && result && result.base) recolourBase(); // its colour follows the wood
    save();
    if (result && built) { built.materials = st.materials.slice(0, st.layers); renderPreview(); }
  }
  document.querySelectorAll('#style button').forEach((b) => b.addEventListener('click', () => {
    if (st.style === b.dataset.v) return;
    const sch = currentScheme();
    dropPrinted();
    st.style = b.dataset.v;
    st.widthScale = st.style === 'lattice' ? 1.4 : 1;
    if (st.style === 'lattice' && st.layers < 2) st.layers = 2;
    if (st.style === 'topo' && st.layers < 6) st.layers = 8; // contours need layers
    if (st.layers > maxLayers()) st.layers = maxLayers();
    if (st.style !== 'lattice' && sch !== 'custom') st.materials = LMExport.schemeMaterials('depth', st.layers);
    if (st.style === 'lattice' && sch === 'depth') st.materials = LMExport.schemeMaterials('birch-black', st.layers);
    ensureMaterials(); fitWoods();
    resetModes();
    for (const ic of st.icons) if (ic.mode !== 'engrave') ic.mode = 'raised';
    normaliseIconModes(); renderLayerUI(); renderIcons(); changed();
  }));


  // ---------------- title on the border ----------------
  function renderLabelUI() {
    const L = st.label;
    $('labelOn').checked = L.on;
    $('labelFields').hidden = !L.on;
    $('labelTitle').value = L.title;
    $('labelTitle').placeholder = place ? `${place} (from your search)` : 'Place name';
    $('labelSubMode').value = L.subMode;
    $('labelSub').value = L.sub;
    $('labelSub').hidden = L.subMode !== 'custom';
    const c = ovCenter || areaInfo().center;
    $('labelSub').placeholder = 'e.g. ' + LMText.formatCoords(c[0], c[1]);
    $('labelSubAuto').textContent = 'Shows ' + LMText.formatCoords(c[0], c[1]) + ' — updates as you move the map.';
    $('labelSubAuto').hidden = L.subMode !== 'auto';
    $('labelPos').value = L.pos;
    $('labelFont').value = L.font;
    $('labelSize').value = L.size;
    $('labelMode').value = L.mode;
    $('labelMode').querySelector('[value=cut]').disabled = st.layers < 2;
    $('labelUpper').checked = L.upper;
  }
  const labelChanged = () => { renderLabelUI(); changed(); };
  $('labelOn').addEventListener('change', () => { st.label.on = $('labelOn').checked; labelChanged(); });
  $('labelTitle').addEventListener('input', () => { st.label.title = $('labelTitle').value; changed(); });
  $('labelSubMode').addEventListener('change', () => {
    st.label.subMode = $('labelSubMode').value;
    st.label.showSub = st.label.subMode !== 'none';
    labelChanged();
    if (st.label.subMode === 'custom') $('labelSub').focus();
  });
  $('labelSub').addEventListener('input', () => { st.label.sub = $('labelSub').value; changed(); });
  $('labelPos').addEventListener('change', () => { st.label.pos = $('labelPos').value; labelChanged(); });
  $('labelFont').addEventListener('change', () => { st.label.font = $('labelFont').value; labelChanged(); });
  $('labelSize').addEventListener('change', () => { st.label.size = Math.max(2, Math.min(40, +$('labelSize').value || 8)); labelChanged(); });
  $('labelMode').addEventListener('change', () => { st.label.mode = $('labelMode').value; labelChanged(); });
  $('labelUpper').addEventListener('change', () => { st.label.upper = $('labelUpper').checked; labelChanged(); });

  // ---------------- logo on the frame ----------------
  function logoPath(rings) {
    return rings.map((r) => 'M' + r.map(([u, v]) => `${(u * 100 + 50).toFixed(1)} ${(50 - v * 100).toFixed(1)}`).join('L') + 'Z').join('');
  }
  function renderLogoUI(msg) {
    const L = st.logo, has = !!(L.rings && L.rings.length);
    $('logoNone').hidden = has; $('logoSet').hidden = !has;
    if (has) {
      $('logoPreview').innerHTML = `<svg viewBox="0 0 100 100"><path fill="#5b3b25" fill-rule="evenodd" d="${logoPath(L.rings)}"/></svg>`;
      $('logoName').textContent = L.name || 'Your logo';
      $('logoPos').value = L.pos; $('logoSize').value = L.size;
      $('logoInvert').checked = !!L.invert; $('logoInvert').disabled = !L.src;
    }
    $('logoMsg').hidden = !msg; $('logoMsg').textContent = msg || '';
  }
  /** Draw a picture file on a small canvas: { canvas, w, h }. */
  async function logoCanvas(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      let w = img.naturalWidth || 400, h = img.naturalHeight || 400;
      const k = 384 / Math.max(w, h); w = Math.max(1, Math.round(w * k)); h = Math.max(1, Math.round(h * k));
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      return c;
    } finally { URL.revokeObjectURL(url); }
  }
  async function traceLogo(c, invert) {
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    return LMIcons.ringsFromImage(d, c.width, c.height, invert);
  }
  $('logoAdd').addEventListener('click', () => $('logoFile').click());
  $('logoFile').addEventListener('change', async () => {
    const f = $('logoFile').files[0]; $('logoFile').value = '';
    if (!f) return;
    if (f.size > 8e6) { renderLogoUI('That picture is too big. Use one under 8 MB.'); return; }
    try {
      const c = await logoCanvas(f);
      const rings = await traceLogo(c, false);
      if (!rings) { renderLogoUI('Nothing in that picture could be engraved. Try a logo with dark shapes on a plain or see-through background.'); return; }
      Object.assign(st.logo, { rings, src: c.toDataURL('image/png'), name: f.name.slice(0, 60), invert: false });
      renderLogoUI(); changed();
    } catch (e) {
      console.warn(e);
      renderLogoUI('That file could not be read as a picture. Use a PNG, JPG or SVG.');
    }
  });
  $('logoRemove').addEventListener('click', () => { Object.assign(st.logo, { rings: null, src: '', name: '', invert: false }); renderLogoUI(); changed(); });
  $('logoPos').addEventListener('change', () => { st.logo.pos = $('logoPos').value; changed(); });
  $('logoSize').addEventListener('change', () => { st.logo.size = Math.max(4, Math.min(60, +$('logoSize').value || 12)); renderLogoUI(); changed(); });
  $('logoInvert').addEventListener('change', async () => {
    if (!st.logo.src) return;
    const img = new Image(); img.src = st.logo.src; await img.decode();
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    const rings = await traceLogo(c, $('logoInvert').checked);
    if (!rings) { $('logoInvert').checked = st.logo.invert; renderLogoUI('Swapping light and dark leaves nothing to engrave.'); return; }
    Object.assign(st.logo, { rings, invert: $('logoInvert').checked });
    renderLogoUI(); changed();
  });

  // ---------------- icons ----------------
  const ICONS = LMIcons.ICONS;
  const iconLayer = L.layerGroup().addTo(map);
  let placing = false, selIcon = null, nextType = null;
  const pxPerMm = () => frameRect().w / st.W;
  const iconSvg = (type, fill) => `<svg viewBox="0 0 100 100"><path d="${LMIcons.iconSVGPath(type)}" fill="${fill || '#3b2412'}" fill-rule="evenodd"/></svg>`;
  const iconFill = (ic) => (ic.mode === 'raised' ? '#e7c48f' : ic.mode === 'engrave' ? '#2b1a0c' : woodColor(ic.mode, st.layers));

  function iconModeOptions(ic) {
    const N = st.layers;
    const o = [];
    if (st.mode === 'print') return '<option selected>Raised</option>';
    if (st.style === 'lattice') {
      o.push(['raised', 'Solid, full height']);
      for (let k = 2; k < N; k++) o.push([String(k), `Solid up to layer ${k}`]);
      o.push(['engrave', plateBase() ? 'Printed in colour on the base' : 'Engrave']);
    } else {
      if (N > 1) o.push(['raised', 'Solid top, outlined']);
      o.push(['engrave', 'Engrave on surface']);
      for (let k = 1; k < N; k++) o.push([String(k), `Cut to layer ${k}`]);
    }
    return o.map(([v, l]) => `<option value="${v}" ${String(ic.mode) === v ? 'selected' : ''}>${l}</option>`).join('');
  }
  /** Lattice icon options: a gap to the streets, and a solid outline (needs a lattice layer below its top). */
  function outlineToggle(ic) {
    if (st.mode === 'print' || st.style !== 'lattice' || ic.mode === 'engrave') return '';
    const top = ic.mode === 'raised' ? st.layers : +ic.mode;
    if (!(top > latLo())) return `<div class="ic-opts"><label class="ic-gap" title="Cut the streets back around it, so it stands on its own instead of merging into the roads."><input type="checkbox" ${ic.gap !== false ? 'checked' : ''}> Clear the streets around it</label></div>`;
    return `<div class="ic-opts"><label class="ic-gap" title="Cut the streets back around it, so it stands on its own instead of merging into the roads."><input type="checkbox" ${ic.gap !== false ? 'checked' : ''}> Clear the streets around it</label><label class="ic-outline" title="The layers under the top are cut as one solid shape, a little wider than the ${ic.type === 'text' ? 'text' : 'icon'}, so it holds together. Loose bits on top glue onto it, with engraved marks to place them."><input type="checkbox" ${ic.outline ? 'checked' : ''}> On a solid outline (holds together as one piece)</label></div>`;
  }
  function wireOutline(row, ic) {
    const cb = row.querySelector('.ic-outline input'), gp = row.querySelector('.ic-gap input');
    if (cb) cb.onchange = () => { ic.outline = cb.checked; changed(); };
    if (gp) gp.onchange = () => { ic.gap = gp.checked; changed(); };
  }
  function normaliseIconModes() {
    for (const ic of st.icons) {
      if (st.style === 'lattice') { if (typeof ic.mode === 'number' && (ic.mode < 2 || ic.mode >= st.layers)) ic.mode = 'raised'; continue; }
      if (st.layers === 1) ic.mode = 'engrave';
      else if (typeof ic.mode === 'number' && ic.mode > st.layers - 1) ic.mode = st.layers - 1;
    }
  }
  /**
   * Leaflet icon for an icon or text label at k px/mm, and where its top-right corner
   * is relative to the point it's placed at (px, y down) — that's where the resize handle goes.
   */
  function markerIcon(ic, k) {
    const sel = selIcon === ic.id ? ' sel' : '';
    if (ic.type === 'text') {
      const t = textMarker(ic, k);
      return { icon: L.divIcon({ className: 'lm-marker lm-text' + sel, html: t.html, iconSize: t.size, iconAnchor: t.anchor }), corner: [t.size[0] - t.anchor[0], -t.anchor[1]] };
    }
    const px = Math.max(14, ic.size * k);
    const a = ICONS[ic.type] ? ICONS[ic.type].anchor : [0, 0];
    return {
      icon: L.divIcon({ className: 'lm-marker' + sel, html: iconSvg(ic.type, iconFill(ic)), iconSize: [px, px], iconAnchor: [(a[0] + 0.5) * px, (0.5 - a[1]) * px] }),
      corner: [(0.5 - a[0]) * px, -(0.5 - a[1]) * px],
    };
  }
  const SIZE_LIMITS = { text: [2, 80, 0.5], icon: [3, 200, 1] }; // min, max, step (mm)
  const clampSize = (ic, v) => {
    const [lo, hi, step] = SIZE_LIMITS[ic.type === 'text' ? 'text' : 'icon'];
    return Math.max(lo, Math.min(hi, Math.round(v / step) * step));
  };
  /** Redraw just the map markers (typing in a text box keeps its focus). */
  function renderMarkers() {
    iconLayer.clearLayers();
    const k = pxPerMm();
    const markers = new Map();
    st.icons.forEach((ic) => {
      const m = L.marker([ic.lat, ic.lng], {
        draggable: true, keyboard: false, title: ic.type === 'text' ? ic.text : (ICONS[ic.type] || ICONS.heart).label.slice(2), icon: markerIcon(ic, k).icon,
      });
      m.on('dragend', () => { const p = m.getLatLng(); ic.lat = p.lat; ic.lng = p.lng; selIcon = ic.id; renderIcons(); changed(); });
      m.on('click', () => { selIcon = ic.id; renderIcons(); });
      m.addTo(iconLayer);
      markers.set(ic.id, m);
    });
    // resize handle on the selected icon's corner: drag away from the icon to grow it
    const ic = st.icons.find((x) => x.id === selIcon);
    if (!ic) return;
    const at = () => { const A = map.latLngToContainerPoint([ic.lat, ic.lng]), c = markerIcon(ic, k).corner; return map.containerPointToLatLng([A.x + c[0], A.y + c[1]]); };
    const h = L.marker(at(), {
      draggable: true, keyboard: false, zIndexOffset: 1000, title: 'Drag to resize',
      icon: L.divIcon({ className: 'lm-handle', iconSize: [14, 14], iconAnchor: [7, 7] }),
    });
    let A, d0, s0;
    h.on('dragstart', () => {
      A = map.latLngToContainerPoint([ic.lat, ic.lng]);
      const P = map.latLngToContainerPoint(h.getLatLng());
      d0 = Math.max(4, Math.hypot(P.x - A.x, P.y - A.y)); s0 = ic.size;
    });
    h.on('drag', () => {
      const P = map.latLngToContainerPoint(h.getLatLng());
      const v = clampSize(ic, (s0 * Math.hypot(P.x - A.x, P.y - A.y)) / d0);
      if (v === ic.size) return;
      ic.size = v;
      markers.get(ic.id).setIcon(markerIcon(ic, k).icon);
      const inp = $('iconList').querySelector('.icon-row.sel .sz input');
      if (inp) inp.value = v;
    });
    h.on('dragend', () => { renderIcons(); changed(); });
    h.addTo(iconLayer);
  }
  function renderIcons() {
    renderMarkers();
    const list = $('iconList');
    list.innerHTML = '';
    st.icons.forEach((ic, i) => {
      if (ic.type === 'text') { list.appendChild(textRow(ic, i)); return; }
      const row = document.createElement('div');
      row.className = 'icon-row' + (selIcon === ic.id ? ' sel' : '');
      row.innerHTML =
        iconSvg(ic.type, iconFill(ic)) +
        `<select aria-label="icon shape">${Object.entries(ICONS).map(([k2, v]) => `<option value="${k2}" ${k2 === ic.type ? 'selected' : ''}>${v.label}</option>`).join('')}</select>` +
        `<span class="sz"><input type="number" min="3" max="200" step="1" value="${ic.size}" aria-label="icon size in mm" title="Icon size (mm)"></span>` +
        `<select aria-label="how the icon is made">${iconModeOptions(ic)}</select>` +
        `<button type="button" class="del" title="Remove icon" aria-label="remove icon">✕</button>` + outlineToggle(ic);
      wireOutline(row, ic);
      const [typeSel, modeSel] = row.querySelectorAll('select');
      const sizeIn = row.querySelector('input');
      typeSel.onchange = () => { ic.type = typeSel.value; renderIcons(); changed(); };
      sizeIn.onchange = () => { ic.size = Math.max(3, Math.min(200, +sizeIn.value || 12)); renderIcons(); changed(); };
      modeSel.onchange = () => { ic.mode = /^\d+$/.test(modeSel.value) ? +modeSel.value : modeSel.value; renderIcons(); changed(); };
      row.querySelector('.del').onclick = () => { st.icons.splice(i, 1); renderIcons(); changed(); };
      list.appendChild(row);
    });
  }
  /** Map marker for a text label: its real letter shapes, at the map's scale. */
  function textMarker(ic, k) {
    const rings = LMIcons.iconRings('text', ic.size, 0, 0, ic);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const r of rings) for (const [x, y] of r) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    if (!rings.length) { x0 = y0 = -ic.size / 2; x1 = y1 = ic.size / 2; }
    const pad = 1, w = (x1 - x0 + 2 * pad) * k, h = (y1 - y0 + 2 * pad) * k;
    const d = rings.map((r) => 'M' + r.map(([x, y]) => `${((x - x0 + pad) * k).toFixed(1)} ${((y1 - y + pad) * k).toFixed(1)}`).join('L') + 'Z').join('');
    return {
      html: `<svg viewBox="0 0 ${w.toFixed(1)} ${h.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}"><path d="${d}" fill="${iconFill(ic)}" fill-rule="evenodd"/></svg>`,
      size: [w, h], anchor: [(-x0 + pad) * k, (y1 + pad) * k],
    };
  }
  const escAttr = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function textRow(ic, i) {
    const row = document.createElement('div');
    row.className = 'icon-row text-row' + (selIcon === ic.id ? ' sel' : '');
    row.innerHTML =
      `<span class="tglyph" aria-hidden="true">T</span>` +
      `<input type="text" class="ttext" value="${escAttr(ic.text)}" aria-label="label text" placeholder="Text">` +
      `<span class="sz"><input type="number" class="tsize" min="2" max="80" step="0.5" value="${ic.size}" aria-label="letter height in mm" title="Letter height (mm)"></span>` +
      `<select class="tmode" aria-label="how the text is made">${iconModeOptions(ic)}</select>` +
      `<button type="button" class="del" title="Remove text" aria-label="remove text">✕</button>` +
      `<span></span><select class="tfont" aria-label="font">${Object.entries(LMText.FONTS).map(([k2, v]) => `<option value="${k2}" ${k2 === ic.font ? 'selected' : ''}>${v}</option>`).join('')}</select>` +
      `<span class="sz deg"><input type="number" class="tangle" min="-180" max="180" step="5" value="${ic.angle || 0}" aria-label="angle in degrees" title="Angle (degrees, anticlockwise)"></span>` + outlineToggle(ic);
    wireOutline(row, ic);
    const q = (c) => row.querySelector(c);
    q('.ttext').oninput = () => { ic.text = q('.ttext').value; renderMarkers(); };
    q('.ttext').onchange = () => { ic.text = q('.ttext').value; changed(); };
    q('.tsize').onchange = () => { ic.size = Math.max(2, Math.min(80, +q('.tsize').value || 6)); renderIcons(); changed(); };
    q('.tmode').onchange = () => { const v = q('.tmode').value; ic.mode = /^\d+$/.test(v) ? +v : v; renderIcons(); changed(); };
    q('.tfont').onchange = () => { ic.font = q('.tfont').value; renderIcons(); changed(); };
    q('.tangle').onchange = () => { ic.angle = Math.max(-180, Math.min(180, +q('.tangle').value || 0)); renderIcons(); changed(); };
    q('.del').onclick = () => { st.icons.splice(i, 1); renderIcons(); changed(); };
    row.addEventListener('focusin', () => { if (selIcon !== ic.id) { selIcon = ic.id; renderMarkers(); list().querySelectorAll('.icon-row').forEach((r) => r.classList.toggle('sel', r === row)); } });
    return row;
  }
  const list = () => $('iconList');
  function setPlacing(on, what) {
    placing = on;
    for (const id of ['addIcon', 'addText']) $(id).classList.remove('placing');
    $('addIcon').textContent = '＋ Add icon';
    $('addText').textContent = '＋ Add text';
    if (on) {
      const b = $(what === 'text' ? 'addText' : 'addIcon');
      b.classList.add('placing');
      b.textContent = 'Click the map… (Esc cancels)';
    }
    $('mapWrap').classList.toggle('placing', on);
  }
  $('addIcon').addEventListener('click', () => {
    if (placing) { nextType = null; return setPlacing(false); }
    showTab('map');
    setPlacing(true);
  });
  $('addText').addEventListener('click', () => {
    if (placing) { nextType = null; return setPlacing(false); }
    nextType = 'text';
    showTab('map');
    setPlacing(true, 'text');
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && placing) { nextType = null; setPlacing(false); } });
  /** What the build needs to know about an icon or text label at (x, y) mm. */
  const markOut = (ic, x, y) => Object.assign({ type: ic.type, size: ic.size, mode: ic.mode, outline: !!ic.outline, gap: ic.gap !== false, lat: ic.lat, lng: ic.lng, x, y },
    ic.type === 'text' ? { text: ic.text, font: ic.font, angle: ic.angle || 0 } : {});

  // search thousands of solid icons online (Iconify); the picked shape is kept in st.customIcons
  const ICON_API = 'https://api.iconify.design';
  const ICON_SETS = ['mdi', 'material-symbols', 'ph']; // Material Design Icons (Apache 2.0), Material Symbols (Apache 2.0), Phosphor (MIT)
  const skipVariant = (prefix, name) => (prefix === 'material-symbols' && /-(sharp|rounded)$/.test(name)) || (prefix === 'ph' && /-(thin|light|duotone)$/.test(name))
    || /-(off|plus|minus|remove|check|alert|cancel|edit|lock|sync|add|search|settings|star|question|refresh|empty)(-outline)?$/.test(name); // app-button variants, not places
  // the library matches icon names, so a few everyday words also look for what they usually mean
  const ICON_ALSO = {
    lab: ['science', 'flask', 'microscope', 'test-tube', 'biotech'], laboratory: ['science', 'flask', 'microscope', 'test-tube'],
    science: ['flask', 'microscope', 'atom'], research: ['science', 'microscope'], hospital: ['medical', 'hospital-building', 'ambulance'],
    doctor: ['stethoscope', 'medical'], church: ['church', 'cross'], gym: ['dumbbell', 'weight-lifter'], bar: ['glass-cocktail', 'beer', 'wine'],
    pub: ['beer', 'glass-mug'], cafe: ['coffee'], restaurant: ['silverware', 'food'], wedding: ['ring', 'heart'], love: ['heart'],
    beach: ['beach', 'umbrella-beach', 'waves'], office: ['briefcase', 'office-building'], work: ['briefcase', 'office-building'],
    university: ['school', 'graduation-cap'], college: ['school', 'graduation-cap'], park: ['tree', 'pine-tree', 'bench'],
    airport: ['airplane'], station: ['train', 'subway'], shop: ['store', 'shopping'], dog: ['dog', 'paw'], cat: ['cat', 'paw'],
  };
  let iconSearchTimer = null;
  const prettyIconName = (prefix, name) => {
    const set = { mdi: 'Material Design', 'material-symbols': 'Material Symbols', ph: 'Phosphor' }[prefix] || prefix;
    const n = name.replace(/-/g, ' ');
    return `${n.charAt(0).toUpperCase()}${n.slice(1)} (${set})`;
  };
  /** Search the icon library and show the solid shapes in box; onPick gets {id, label, rings}. */
  async function iconSearch(q, box, note, onPick, pickNote) {
    const seq = String(+(box.dataset.seq || 0) + 1);
    box.dataset.seq = seq;
    if (q.length < 2) { box.innerHTML = ''; note.textContent = ''; return; }
    note.textContent = 'Searching…';
    try {
      const word = q.toLowerCase();
      const queries = [word].concat(ICON_ALSO[word] || []);
      const lists = await Promise.all(queries.map(async (w) =>
        (await (await fetch(`${ICON_API}/search?query=${encodeURIComponent(w)}&limit=${w === word ? 120 : 32}&prefixes=${ICON_SETS.join(',')}`)).json()).icons || []));
      // whole-word matches first ("lab" before "label"), then the related words, then the rest
      const rank = (id, k) => {
        const parts = id.split(':')[1].split('-');
        if (k === 0) return parts.includes(word) ? 0 : 2;
        return 1;
      };
      const seen = new Set(), scored = [];
      lists.forEach((ids2, k) => {
        let n = 0;
        for (const [i, id] of ids2.entries()) {
          const [p, nm] = id.split(':');
          if (seen.has(id) || !ICON_SETS.includes(p) || !nm || skipVariant(p, nm)) continue;
          if (k > 0 && ++n > 8) break; // a few of each related word, so they all get a turn
          seen.add(id); scored.push({ id, r: rank(id, k), k, i });
        }
      });
      scored.sort((a, b) => a.r - b.r || a.k - b.k || a.i - b.i);
      const ids = scored.map((x) => x.id.split(':')).slice(0, 48);
      const byPrefix = {};
      for (const [p, n] of ids) (byPrefix[p] = byPrefix[p] || []).push(n);
      const sets = {};
      await Promise.all(Object.entries(byPrefix).map(async ([p, names]) => {
        sets[p] = await (await fetch(`${ICON_API}/${p}.json?icons=${names.map(encodeURIComponent).join(',')}`)).json();
      }));
      if (seq !== box.dataset.seq) return;
      const found = [];
      for (const [p, n] of ids) {
        const set = sets[p], ic = set && set.icons && set.icons[n];
        if (!ic) continue;
        let rings = null;
        try {
          rings = LMIcons.ringsFromSVG(ic.body, { left: ic.left ?? set.left ?? 0, top: ic.top ?? set.top ?? 0, width: ic.width || set.width || 16, height: ic.height || set.height || 16 });
        } catch (e) { rings = null; }
        if (rings) found.push({ id: `${p}:${n}`, label: '• ' + prettyIconName(p, n), rings });
      }
      box.innerHTML = '';
      for (const f of found) {
        const b = document.createElement('button');
        b.type = 'button';
        b.title = f.label.slice(2);
        b.setAttribute('aria-label', f.label.slice(2));
        const d = f.rings.map((r) => 'M' + r.map(([u, v]) => `${((u + 0.5) * 100).toFixed(1)} ${((0.5 - v) * 100).toFixed(1)}`).join('L') + 'Z').join('');
        b.innerHTML = `<svg viewBox="0 0 100 100"><path d="${d}" fill-rule="evenodd"/></svg>`;
        b.onclick = () => onPick(f, b);
        box.appendChild(b);
      }
      note.textContent = found.length ? pickNote : `No icons found for “${q}”. Try a simpler word.`;
    } catch (e) {
      if (seq !== box.dataset.seq) return;
      console.warn('icon search failed', e);
      box.innerHTML = '';
      note.textContent = 'Couldn’t reach the icon library. Icon search needs an internet connection.';
    }
  }
  const searchIcons = (q) => iconSearch(q, $('iconResults'), $('iconSearchNote'), pickSearchedIcon,
    'Click one, then click the map to place it. Icons you pick also appear in each icon’s shape menu.');
  function pickSearchedIcon(f) {
    LMIcons.addCustom(f.id, f.label, f.rings);
    st.customIcons[f.id] = { label: f.label, rings: f.rings };
    // forget searched shapes nobody uses, keeping the most recent few to choose from
    const used = new Set(st.icons.map((ic) => ic.type).concat(f.id));
    const spare = Object.keys(st.customIcons).filter((id) => !used.has(id));
    for (const id of spare.slice(0, Math.max(0, spare.length - 12))) delete st.customIcons[id];
    nextType = f.id;
    renderIcons(); // adds it to the shape menus
    save();
    showTab('map');
    setPlacing(true);
  }
  $('iconQuery').addEventListener('input', () => {
    clearTimeout(iconSearchTimer);
    iconSearchTimer = setTimeout(() => searchIcons($('iconQuery').value.trim()), 350);
  });
  $('iconQuery').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(iconSearchTimer); searchIcons($('iconQuery').value.trim()); } });
  map.on('click', (e) => {
    if (!placing) return;
    setPlacing(false);
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    let ic;
    if (nextType === 'text') {
      const lastT = [...st.icons].reverse().find((x) => x.type === 'text');
      ic = {
        id, lat: e.latlng.lat, lng: e.latlng.lng, type: 'text', text: 'Your text',
        font: lastT ? lastT.font : st.label.font || 'oswald', size: lastT ? lastT.size : 6, angle: 0,
        mode: lastT ? lastT.mode : 'engrave', outline: lastT ? !!lastT.outline : true,
      };
    } else {
      const last = [...st.icons].reverse().find((x) => x.type !== 'text');
      ic = {
        id, lat: e.latlng.lat, lng: e.latlng.lng,
        type: nextType || (last ? last.type : 'heart'),
        size: last ? last.size : Math.round(Math.max(8, Math.min(st.W, st.H) * 0.05)),
        mode: st.layers > 1 ? 'raised' : 'engrave', outline: true,
      };
    }
    nextType = null;
    st.icons.push(ic);
    selIcon = ic.id;
    renderIcons();
    changed();
    if (ic.type === 'text') { const t = list().querySelector('.icon-row.sel .ttext'); if (t) { t.focus(); t.select(); } }
  });
  map.on('zoomend', renderIcons);

  // ---------------- base for wood that's already cut ----------------
  function renderWoodNote() {
    const n = $('woodNote');
    n.hidden = !wood;
    if (!wood) return;
    n.innerHTML = `Using the wood from <b>${wood.name.replace(/[<>&]/g, '')}</b>: the map area, size and street layers are locked to what you cut. Base colours, water and fit still apply. <button type="button" class="link" id="woodStop">Stop</button>`;
    $('woodStop').onclick = () => clearWood('Back to designing a new map.');
  }
  function clearWood(msg) {
    if (!wood) return;
    wood = null;
    lastBBox = null;
    renderWoodNote();
    if (msg) setStatus(msg);
    drawFrame(); markStale();
  }
  async function loadWoodZip(file) {
    try {
      setStatus('Reading ' + file.name + '…');
      const zip = await JSZip.loadAsync(file);
      const names = Object.keys(zip.files);
      const sj = names.find((f) => /(^|\/)settings\.json$/.test(f));
      if (!sj) throw new Error('That ZIP has no settings.json. Pick a ZIP downloaded from mapsrkool.');
      const { meta, settings: s } = JSON.parse(await zip.file(sj).async('string'));
      if (!meta || !meta.bbox || !s || s.kind === 'print') throw new Error('That ZIP is not a laser-cut map from mapsrkool.');
      if (s.style !== 'lattice' || !(s.layers >= 2)) throw new Error('A printed base only works with the street lattice style and at least 2 layers, and that ZIP is a different design.');
      const layers = {};
      for (const f of names) {
        const m = f.match(/(^|\/)svg\/Layer-(\d+)-of-(\d+)_[a-z]+\.svg$/);
        if (!m || +m[2] < 2 || +m[3] !== s.layers) continue;
        layers[+m[2]] = LMExport.parseLayerSVG(await zip.file(f).async('string'), s.H);
      }
      if (!layers[2] || !layers[2].board.length) throw new Error('That ZIP has no layer 2 file to fit the base to.');
      // the design that was cut
      for (const k of ['W', 'H', 'shape', 'border', 'layers', 'thickness', 'widthScale', 'minDetail', 'guides', 'placeMarks', 'style', 'minStrip', 'looseMin']) if (s[k] != null) st[k] = s[k];
      if (s.outline && Array.isArray(s.outline.rings)) st.outline = s.outline;
      if (Array.isArray(s.materials)) st.materials = s.materials.slice();
      st.pins = !!(s.pins && s.pins.on);
      if (s.cats) st.cats = JSON.parse(JSON.stringify(s.cats));
      if (s.depth) st.depth = Object.assign({}, s.depth);
      if (s.label) st.label = Object.assign({}, st.label, s.label);
      if (s.logo && Array.isArray(s.logo.rings)) st.logo = Object.assign(st.logo, { rings: s.logo.rings, size: s.logo.size, pos: s.logo.pos, src: '', name: 'Logo from the ZIP' });
      for (const [id, c] of Object.entries(s.customIcons || {})) if (LMIcons.addCustom(id, c.label, c.rings)) st.customIcons[id] = c;
      st.icons = (s.icons || []).map((ic, i) => Object.assign({ id: 'z' + i + Date.now().toString(36), lat: ic.lat, lng: ic.lng, type: ic.type, size: ic.size, mode: ic.mode },
        ic.type === 'text' ? { text: ic.text || '', font: ic.font || 'oswald', angle: ic.angle || 0 } : {}));
      // the base: keep the fit it was made with, if it had one
      if (s.printBase) st.printBase = Object.assign(st.printBase, JSON.parse(JSON.stringify(s.printBase)), { colors: Object.assign({}, st.printBase.colors, s.printBase.colors || {}) });
      st.printBase.on = true; st.printBase.kind = 'plate';
      st.units = 'mm';
      if (meta.place) place = meta.place;
      wood = { name: file.name, bbox: Object.assign({}, meta.bbox, { wh: s.W / s.H }), W: s.W, H: s.H, N: s.layers, shape: s.shape, layers };
      result = null; built = null;
      if (st.mode !== 'laser') setMode('laser');
      // show the area
      fittingWood = true;
      showTab('map');
      map.fitBounds([[meta.bbox.s, meta.bbox.w], [meta.bbox.n, meta.bbox.e]], { padding: [46, 46], animate: false });
      fittingWood = false;
      save(); syncSizeInputs(); renderLayerUI(); renderLabelUI(); renderLogoUI(); renderIcons(); renderPrintUI(); renderWoodNote(); drawFrame();
      setStatus(`Loaded the wood from ${file.name}. Building the base…`);
      await run(true);
    } catch (err) {
      console.error(err);
      setStatus(err.message || String(err), true);
    }
  }
  $('woodBtn').addEventListener('click', () => $('woodFile').click());
  $('woodFile').addEventListener('change', () => { const f = $('woodFile').files[0]; $('woodFile').value = ''; if (f) loadWoodZip(f); });

  // ---------------- build pipeline ----------------
  // ---------------- lake depths (Wikidata) ----------------
  /** Maximum depth (m) of each Wikidata item, from "vertical depth" (P4511); null when unknown. */
  async function fetchLakeDepths(ids) {
    const out = {};
    for (let i = 0; i < ids.length; i += 50) {
      const url = 'https://www.wikidata.org/w/api.php?action=wbgetentities&props=claims&format=json&origin=*&ids=' + ids.slice(i, i + 50).join('|');
      const res = await fetch(url);
      if (!res.ok) throw new Error('Wikidata HTTP ' + res.status);
      const j = await res.json();
      for (const [id, e] of Object.entries(j.entities || {})) {
        const vals = ((e.claims || {}).P4511 || []).map((c) => {
          const v = c.mainsnak && c.mainsnak.datavalue && c.mainsnak.datavalue.value;
          if (!v) return NaN;
          const unit = String(v.unit || '').split('/').pop(), a = parseFloat(v.amount);
          return unit === 'Q11573' || unit === '1' ? a : unit === 'Q3710' ? a * 0.3048 : NaN; // metres or feet
        }).filter((x) => x > 0);
        out[id] = vals.length ? Math.max(...vals) : null;
      }
    }
    return out;
  }
  /** Give each named lake its maximum depth: OSM's depth tag, else Wikidata (looked up once per area). */
  async function lakeDepths(data, allowFetch) {
    raw.wd = raw.wd || {};
    if (st.depth.unknown !== 'flat') {
      const ids = [...new Set((data.waterBodies || []).filter((b) => b.wikidata && !b.depth && !(b.wikidata in raw.wd)).map((b) => b.wikidata))].slice(0, 200);
      if (ids.length && allowFetch) {
        setStatus('Looking up lake depths (Wikidata)…');
        try { Object.assign(raw.wd, await fetchLakeDepths(ids)); AreaCache.store(raw); }
        catch (e) { console.warn('could not look up lake depths', e); }
      }
    }
    for (const b of data.waterBodies || []) b.maxDepth = b.depth || raw.wd[b.wikidata] || null;
  }

  function settingsForBuild() {
    const [bw, bh] = st.bed.split('x').map(Number);
    return {
      W: st.W, H: st.H, shape: st.shape, border: st.border, layers: st.layers, thickness: st.thickness,
      outline: st.shape === 'custom' ? st.outline : null,
      widthScale: st.widthScale, minDetail: st.minDetail, aisles: !!st.aisles, guides: st.guides, placeMarks: st.placeMarks !== false,
      style: st.style, materials: st.materials.slice(0, st.layers), minStrip: st.minStrip, looseMin: st.looseMin,
      label: resolvedLabel(cur && cur.center),
      pins: { on: st.pins, d: 3 }, bed: { w: Math.max(bw, bh), h: Math.min(bw, bh) },
      cats: JSON.parse(JSON.stringify(st.cats)),
      depth: Object.assign({}, st.depth),
      topo: st.style === 'topo' ? Object.assign({}, st.topo) : null,
      printBase: printedBase() ? Object.assign(JSON.parse(JSON.stringify(st.printBase)), bldgBase() ? { colors: Object.assign({}, st.printBase.colors, { buildings: bldgColor() }) } : {}) : null,
      mmPerM: cur && cur.bbox ? st.W / widthMetres(cur.bbox) : null,
      customIcons: Object.fromEntries(st.icons.filter((ic) => st.customIcons[ic.type]).map((ic) => [ic.type, st.customIcons[ic.type]])),
      logo: st.logo.rings ? { rings: st.logo.rings, size: st.logo.size, pos: st.logo.pos } : null,
    };
  }
  /** settingsForBuild plus the already-cut wood, kept out of settings.json (non-enumerable). */
  function buildSettings() {
    const s = settingsForBuild();
    if (wood) Object.defineProperty(s, 'wood', { value: wood, enumerable: false });
    return s;
  }
  const needDepth = () => (st.style !== 'lattice' && st.cats.water.on && isDepth(st.cats.water.mode) && st.layers >= 3)
    || (plateBase() && st.printBase.water === 'bathy' && st.cats.water.on && typeof st.cats.water.mode !== 'number');
  const needTopo = () => st.mode !== 'print' && st.style === 'topo';
  /** Land elevation (AWS terrain tiles): print terrain and topographic layers. */
  const needElev = () => (st.mode === 'print' ? st.print.terrain : needTopo());
  /** Bed elevation for water depth (NOAA, falling back to the terrain tiles). */
  const needBed = () => st.mode !== 'print' && needDepth();
  /** True if pressing the button has to download something. */
  function needsFetch() {
    if (missingCats().length) return true;
    if (raw && covers(raw.bbox, frameBBox())) return (needElev() && !raw.elev) || (needBed() && !raw.bed && !bedFailed.has(raw.id));
    const hit = AreaCache.lookup(frameBBox(), wantedCats());
    return !hit || (needElev() && !hit.hasElev) || (needBed() && !hit.hasBed && !bedFailed.has(hit.id));
  }
  // Downloaded data covers the frame plus a margin, so small pans and zooms reuse it.
  const PAD = 0.1;
  const padBBox = (b) => { const dy = (b.n - b.s) * PAD, dx = (b.e - b.w) * PAD; return { n: b.n + dy, s: b.s - dy, e: b.e + dx, w: b.w - dx }; };
  const covers = (o, b) => !!(o && b) && b.n <= o.n + 1e-9 && b.s >= o.s - 1e-9 && b.e <= o.e + 1e-9 && b.w >= o.w - 1e-9;
  const wantedCats = () => CATS.filter((c) => catOn(c.key)).map((c) => c.key);
  /** Categories still to download for the current frame ([] = nothing to download). */
  function missingCats() {
    const fb = frameBBox();
    if (!raw || !covers(raw.bbox, fb)) {
      const hit = AreaCache.lookup(fb, wantedCats());
      return hit ? [] : wantedCats();
    }
    return wantedCats().filter((k) => !raw.cats.has(k));
  }
  function needsOverpass() { return missingCats().length > 0 || !raw || !covers(raw.bbox, frameBBox()); }
  function markStale() {
    const stale = needsFetch();
    const miss = missingCats();
    const partial = raw && covers(raw.bbox, frameBBox()) && miss.length;
    const names = miss.map((k) => CATS.find((c) => c.key === k).label.split(' (')[0].toLowerCase());
    $('genBtn').textContent = ordering() ? (result ? 'Update the preview' : 'See a preview') : !stale ? (result ? 'Rebuild preview' : 'Build preview')
      : partial ? `Download ${names.length > 2 ? names.length + ' more features' : names.join(' & ')} & rebuild`
      : raw || result ? 'Download this area & rebuild' : 'Build preview';
    $('genBtn').classList.toggle('stale', stale && !!raw);
  }
  let timer = null;
  var dirty = true; // the settings changed since the last preview was built
  function changed(refetchHint) {
    if (wood && (Math.abs(st.W - wood.W) > 1e-6 || Math.abs(st.H - wood.H) > 1e-6 || st.layers !== wood.N || st.style !== 'lattice' || st.shape !== wood.shape)) {
      clearWood('The size, shape or layers changed, so the design no longer matches the wood from the ZIP.');
    }
    dirty = true;
    save(); drawFrame(); markStale();
    if (typeof refetchHint === 'boolean' && refetchHint) renderIcons();
    if (raw && !needsFetch()) {
      clearTimeout(timer);
      timer = setTimeout(() => run(false), 350);
    } else if (result) {
      setStatus('Settings changed. Press the button to download what is missing and rebuild.');
    }
  }
  const setStatus = (msg, err) => { const s = $('status'); s.textContent = msg || ''; s.classList.toggle('err', !!err); if (busy && msg && !err) progress(msg); };
  const nextFrame = () => new Promise((r) => setTimeout(r, 16));
  // wait until the browser has actually painted, so a step shows before a long piece of work starts
  const painted = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

  // ---- progress while building: a card over the map and a bar under the button ----
  // each step moves the bar to (at least) its share of the way; "3/12" or "layer 2 of 4" fills within a step
  const STEPS = [
    [/^Loading saved/, 10, 20], [/retrying/, 8, 8], [/^Downloading map data|^Downloading .* for this area/, 8, 30],
    [/NOAA|sea-floor/, 32, 38], [/^Downloading elevation/, 38, 55], [/lake depths/, 55, 58],
    [/^Reading map data/, 60, 62], [/^Shaping|^Working out|^Contouring/, 64, 72],
    [/^Cutting layers/, 72, 76], [/^Preparing layer/, 76, 92], [/printed base|^Building the print/, 88, 92],
    [/^Drawing the preview/, 94, 98],
  ];
  let pct = 0, cap = 5, busyT0 = 0, creep = null;
  const paintBar = () => { $('busyFill').style.width = $('genBar').firstElementChild.style.width = pct + '%'; };
  function progress(msg, force) {
    let to = force;
    if (to == null) {
      const step = STEPS.find(([re]) => re.test(msg));
      if (!step) return;
      cap = step[2];
      const m = /(\d+)\s*(?:\/|of)\s*(\d+)/.exec(msg);
      to = step[1] + (m ? (step[2] - step[1]) * Math.min(1, +m[1] / +m[2]) : 0);
    }
    pct = Math.max(pct, to);
    $('busyStep').textContent = msg.replace(/\s*\(.*\)\s*/, '').replace(/ from \S+?…$/, '…');
    paintBar();
  }
  // during a long step (a slow download) the bar keeps edging towards the end of that step, and the time shows
  function tick() {
    if (pct < cap - 0.5) { pct += (cap - pct) * 0.04; paintBar(); }
    const secs = Math.round((performance.now() - busyT0) / 1000);
    if (secs >= 8) $('busyHint').textContent = `${secs} s so far. The free map servers are sometimes slow; it will get there.`;
  }
  function busyUI(on, full) {
    clearInterval(creep);
    $('busy').classList.toggle('quiet', on && !full);
    if (on) {
      pct = 0; cap = 8; busyT0 = performance.now();
      progress('Getting started…', 3); $('busyHint').textContent = 'Big areas can take a minute.';
      creep = setInterval(tick, 500);
    }
    $('busy').hidden = $('genBar').hidden = !on;
    $('genBtn').textContent = on ? 'Building…' : 'Build preview';
    $('genBtn').setAttribute('aria-busy', on ? 'true' : 'false');
  }

  var busy = false; // var: setStatus reads it and may run first
  async function run(allowFetch) {
    if (busy) return;
    busy = true;
    $('genBtn').disabled = true;
    try {
      if (needsFetch() && !allowFetch) return;
      busyUI(true, allowFetch);
      // the frame is measured on the map; re-measure if the proportions changed while it was hidden
      if (!lastBBox || Math.abs(lastBBox.wh - st.W / st.H) > 1e-6 || (needsFetch() && !raw)) {
        if (!$('mapWrap').classList.contains('on')) { showTab('map'); await nextFrame(); }
      }
      const fb = frameBBox();
      if (!raw || !covers(raw.bbox, fb)) { // try data saved on this computer first
        const hit = AreaCache.lookup(fb, wantedCats());
        if (hit) { setStatus('Loading saved map data…'); await nextFrame(); raw = await AreaCache.load(hit.id); }
      }
      if (needsOverpass()) {
        const a = areaInfo();
        const reuse = raw && covers(raw.bbox, fb);
        const want = reuse ? missingCats() : wantedCats();
        const heavy = want.some((k) => k !== 'water'); // water alone stays light over big areas
        if (!reuse && heavy && a.km2 > 120 && !confirm(`That's a big area (${a.km2.toFixed(0)} km²). Downloading may take a long time or fail, and streets will be extremely fine at this size. Continue?`)) return;
        if (want.includes('buildings') && a.km2 > 8 && !confirm('Buildings are switched on for a large area — this can be a huge download. Continue?')) return;
        const bbox = reuse ? raw.bbox : padBBox(fb);
        const onCats = {}; want.forEach((k) => (onCats[k] = true));
        if (reuse) setStatus(`Downloading ${want.join(', ').replace(/_/g, ' ')} for this area…`);
        // very zoomed-in maps (under ~1.2 m of ground per mm) use Overpass, whose shapes are exact; water depth needs lake details
        const fine = widthMetres(fb) / st.W < 1.2;
        const json = want.length ? await LMOsm.fetchMapData(bbox, onCats, setStatus, { fine, waterTags: needDepth() }) : { elements: [] };
        if (reuse) { // merge the new features in
          const seen = new Set(raw.json.elements.map((e) => e.type + e.id));
          for (const e of json.elements || []) if (!seen.has(e.type + e.id)) raw.json.elements.push(e);
          want.forEach((k) => raw.cats.add(k));
        } else {
          raw = { id: Date.now().toString(36), json, bbox, cats: new Set(want) };
        }
        AreaCache.store(raw).then(renderCacheNote);
      }
      if (needBed() && !raw.bed && !bedFailed.has(raw.id)) {
        try { raw.bed = await LMBathy.fetchBed(raw.bbox, setStatus); AreaCache.store(raw).then(renderCacheNote); }
        catch (e) { console.warn('NOAA depth data unavailable; using terrain tiles', e); bedFailed.add(raw.id); }
      }
      if ((needElev() || (needBed() && !raw.bed)) && !raw.elev) {
        try { raw.elev = await LMBathy.fetchElevation(raw.bbox, setStatus); AreaCache.store(raw).then(renderCacheNote); }
        catch (e) {
          console.warn(e);
          setStatus(st.mode === 'print' ? 'Could not download elevation data; the base will be flat.'
            : needTopo() ? 'Could not download elevation data, so the land has no contours. Try again later.'
            : 'Could not download water-depth data; water will be cut as one level.');
        }
      }
      { // what the current frame shows (the data may cover more)
        const a = areaInfo();
        cur = { bbox: fb, center: a.center, areaText: `${a.wKm} × ${a.hKm} km (scale ≈ 1:${a.scale.toLocaleString()})` };
      }
      if (st.mode === 'print') { await runPrint(); return; }
      const s = buildSettings();
      setStatus('Reading map data…'); await nextFrame();
      const proj = LMOsm.makeProjection(cur.bbox, s.W, s.H);
      const data = LMOsm.parse(raw.json, proj, s.W, s.H);
      const gkey = s.W + 'x' + s.H + JSON.stringify(cur.bbox);
      const gcell = Math.max(s.W, s.H) / 450;
      if (needTopo() && raw.elev) {
        if (!raw.egrid || raw.egridKey !== gkey) { raw.egrid = LMBathy.sampleGrid(raw.elev, cur.bbox, s.W, s.H, gcell); raw.egridKey = gkey; }
        data.elevGrid = raw.egrid;
      }
      if (needDepth() && (raw.bed || raw.elev)) {
        const bkey = gkey + (raw.bed ? 'noaa' : 'tiles');
        if (!raw.bgrid || raw.bgridKey !== bkey) { raw.bgrid = LMBathy.sampleGrid(raw.bed || raw.elev, cur.bbox, s.W, s.H, gcell, raw.bed && raw.elev); raw.bgridKey = bkey; }
        data.bedGrid = raw.bgrid;
        await lakeDepths(data, allowFetch);
      }
      s.icons = st.icons.map((ic) => { const [x, y] = proj(ic.lng, ic.lat); return markOut(ic, x, y); });
      setStatus('Cutting layers…'); $('busyHint').textContent = 'The screen may pause while the layers are cut.'; await painted();
      const t0 = performance.now();
      result = LMBuild.buildLayers(data, s, setStatus);
      built = s;
      setStatus('Drawing the preview…'); await painted();
      showStats();
      renderDepthOpts();
      renderTopoOpts();
      renderLayerUI();
      $('dlBtn').disabled = false; dirty = false;
      $('previewTab').disabled = false;
      if (previewMode !== 'stack' && previewMode > result.layers.length) previewMode = 'stack';
      renderPreview();
      showTab('preview');
      setStatus(`Preview ready (${((performance.now() - t0) / 1000).toFixed(1)} s).`);
    } catch (err) {
      console.error(err);
      setStatus(err.message || String(err), true);
    } finally {
      busy = false;
      busyUI(false);
      $('genBtn').disabled = false;
      markStale();
    }
  }
  $('genBtn').addEventListener('click', () => run(true));

  // ---------------- 3D print ----------------
  /** Real-world width (m) of the map area, at its middle latitude. */
  function widthMetres(b) {
    return (LMOsm.mercX(b.e) - LMOsm.mercX(b.w)) * Math.cos(((b.s + b.n) / 2) * Math.PI / 180);
  }
  function printSettings() {
    const widthM = widthMetres(cur.bbox);
    const label = resolvedLabel(cur.center);
    label.on = label.on && st.print.on.title;
    const cats = {};
    for (const c of CATS) cats[c.key] = { on: catOn(c.key), mode: 1 };
    return { kind: 'print', W: st.W, H: st.H, shape: st.shape, outline: st.shape === 'custom' ? st.outline : null, border: st.border, label, cats, mmPerM: st.W / widthM, print: JSON.parse(JSON.stringify(st.print)) };
  }
  async function runPrint() {
    const s = printSettings();
    setStatus('Reading map data…'); await nextFrame();
    const proj = LMOsm.makeProjection(cur.bbox, s.W, s.H);
    const data = LMOsm.parse(raw.json, proj, s.W, s.H);
    let grid = null;
    if (s.print.terrain && raw.elev) {
      const key = 'p' + s.W + 'x' + s.H + JSON.stringify(cur.bbox);
      if (!raw.pgrid || raw.pgridKey !== key) { raw.pgrid = LMBathy.blur(LMBathy.sampleGrid(raw.elev, cur.bbox, s.W, s.H, Math.max(s.W, s.H) / 240), 1, 2); raw.pgridKey = key; }
      grid = raw.pgrid;
    }
    s.icons = st.print.on.icons ? st.icons.map((ic) => { const [x, y] = proj(ic.lng, ic.lat); return markOut(ic, x, y); }) : [];
    setStatus('Building the print…'); $('busyHint').textContent = 'The screen may pause while the model is built.'; await painted();
    const t0 = performance.now();
    result = LMPrint.buildPrint(data, s, grid, setStatus);
    result.kind = 'print';
    built = s;
    setStatus('Drawing the preview…'); await painted();
    showStats();
    $('dlBtn').disabled = false; dirty = false;
    $('previewTab').disabled = false;
    renderPreview();
    showTab('preview');
    setStatus(`Preview ready (${((performance.now() - t0) / 1000).toFixed(1)} s).`);
  }
  const PRINT_ROWS = [
    { key: 'base', label: 'Base & terrain' },
    { key: 'water', label: 'Water' },
    { key: 'parks', label: 'Parks & green space' },
    { key: 'roads', label: 'Roads' },
    { key: 'paths', label: 'Footpaths & cycleways' },
    { key: 'rail', label: 'Railways & tram lines' },
    { key: 'buildings', label: 'Buildings' },
    { key: 'title', label: 'Title (on the border)' },
    { key: 'icons', label: 'Icons' },
  ];
  function renderPrintUI() {
    const P = st.print;
    $('pTerrain').checked = P.terrain;
    $('pExag').value = P.exag; $('pExagOut').textContent = P.exag + '×';
    $('pExagRow').classList.toggle('off', !P.terrain); $('pExag').disabled = !P.terrain;
    $('pBase').value = P.base;
    $('pWidth').value = P.widthScale; $('pWsOut').textContent = P.widthScale.toFixed(1) + '×';
    $('pBScale').value = P.bScale; $('pBOut').textContent = P.bScale + '×';
    $('printer').value = P.printer;
    const tb = $('printTable').querySelector('tbody');
    tb.innerHTML = '';
    for (const r of PRINT_ROWS) {
      const tr = document.createElement('tr');
      const fixed = r.key === 'base';
      const on = fixed || P.on[r.key];
      tr.className = on ? '' : 'off';
      const h = r.key === 'base' ? `<span class="na">${P.base} mm</span>` : r.key === 'buildings' ? '<span class="na">real</span>'
        : `<input type="number" min="0.2" max="10" step="0.2" value="${P.heights[r.key]}" aria-label="${r.label} height above the surface (mm)" title="Height above the surface (mm)">`;
      tr.innerHTML = `<td>${fixed ? '' : `<input type="checkbox" ${on ? 'checked' : ''} aria-label="include ${r.label}">`}</td><td>${r.label}</td>` +
        `<td><input type="color" value="${P.colors[r.key]}" aria-label="${r.label} colour"></td><td>${h}</td>`;
      const cb = tr.querySelector('input[type=checkbox]');
      if (cb) cb.onchange = () => { P.on[r.key] = cb.checked; renderPrintUI(); changed(); };
      const col = tr.querySelector('input[type=color]');
      col.oninput = () => {
        P.colors[r.key] = col.value; save();
        if (result && result.kind === 'print') { for (const p of result.parts) if (p.key === r.key) p.color = col.value; built.print.colors[r.key] = col.value; viewer && viewer.setPartColor(r.key, col.value); }
      };
      const hin = tr.querySelector('input[type=number]');
      if (hin) hin.onchange = () => { P.heights[r.key] = Math.max(0.2, Math.min(10, +hin.value || 1)); changed(); };
      tb.appendChild(tr);
    }
  }
  $('printer').innerHTML = LMPrint.PRINTERS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  $('printer').addEventListener('change', () => { st.print.printer = $('printer').value; checkBed(); changed(); });
  $('pTerrain').addEventListener('change', () => { st.print.terrain = $('pTerrain').checked; renderPrintUI(); changed(); });
  $('pExag').addEventListener('input', () => { st.print.exag = +$('pExag').value; $('pExagOut').textContent = st.print.exag + '×'; });
  $('pExag').addEventListener('change', () => changed());
  $('pBase').addEventListener('change', () => { st.print.base = Math.max(1, Math.min(20, +$('pBase').value || 3)); renderPrintUI(); changed(); });
  $('pWidth').addEventListener('input', () => { st.print.widthScale = +$('pWidth').value; $('pWsOut').textContent = st.print.widthScale.toFixed(1) + '×'; });
  $('pWidth').addEventListener('change', () => changed());
  $('pBScale').addEventListener('input', () => { st.print.bScale = +$('pBScale').value; $('pBOut').textContent = st.print.bScale + '×'; });
  $('pBScale').addEventListener('change', () => changed());

  /** Shrink the piece to fit the printer, keeping its proportions. */
  function fitToPrinter() {
    const [bw, bh] = st.print.printer.split('x').map(Number);
    if ((st.W <= bw && st.H <= bh) || (st.W <= bh && st.H <= bw)) return false;
    const k = Math.max(Math.min((bw - 10) / st.W, (bh - 10) / st.H), Math.min((bh - 10) / st.W, (bw - 10) / st.H));
    st.W = Math.floor(st.W * k); st.H = Math.floor(st.H * k);
    if (st.shape === 'circle') st.W = st.H = Math.min(st.W, st.H);
    st.units = 'mm';
    return true;
  }
  // Buyers get shop settings for everything that only matters on a machine; makers get theirs back.
  const SHOP = { thickness: 3, border: 6 };
  function setWho(w, user) {
    if (user && w === st.who) return;
    if (user && w === 'order') { st.makerKeep = { thickness: st.thickness, border: st.border }; }
    if (user && w === 'make' && st.makerKeep) {
      const k = st.makerKeep; st.thickness = k.thickness; st.border = k.border; st.makerKeep = null;
    }
    st.who = w;
    if (w === 'order') Object.assign(st, SHOP);
    document.body.classList.toggle('who-order', w === 'order');
    document.querySelectorAll('#who button').forEach((b) => { b.classList.toggle('on', b.dataset.v === w); b.setAttribute('aria-checked', b.dataset.v === w); });
    const [l, p] = document.querySelectorAll('#mode button');
    l.textContent = w === 'order' ? 'Laser-cut wood' : 'Laser cut'; p.textContent = w === 'order' ? '3D printed' : '3D print';
    setMode(st.mode);
    applyLimits(); // coupons are for ordering; making it yourself has no limits
    if (user) {
      syncSizeInputs(); renderLayerUI(); renderPrintBaseUI(); renderLabelUI(); renderIcons(); changed();
      summarise();
    }
  }
  document.querySelectorAll('#who button').forEach((b) => b.addEventListener('click', () => setWho(b.dataset.v, true)));
  /** Grey out what the coupon doesn't cover (nothing, without a coupon). Whatever is chosen now stays chosen. */
  function applyLimits() {
    document.querySelectorAll('#mode button').forEach((b) => off(b, b.dataset.v === 'print' ? !typeOk('print') : !['lattice', 'blocks', 'topo'].some(typeOk)));
    for (const o of $('preset').options) o.disabled = o.value !== 'custom' && !o.value.split('x').every((mm) => sizeOk(+mm));
    renderLayerUI();
  }
  /** Change the design to one the coupon covers, touching only what doesn't fit. True if anything changed. */
  function fitToCoupon() {
    const now = () => JSON.stringify([st.mode, st.style, st.W, st.H, st.layers, st.materials, printedBase()]), before = now();
    const wooden = ['lattice', 'blocks', 'topo'].filter(typeOk);
    if (st.mode === 'print' ? !typeOk('print') : !wooden.length) document.querySelector(`#mode [data-v=${st.mode === 'print' ? 'laser' : 'print'}]`).click();
    if (st.mode !== 'print' && wooden.length && !typeOk(st.style)) document.querySelector(`#style [data-v=${wooden[0]}]`).click();
    if (!sizeOk(st.W) || !sizeOk(st.H)) { // same proportions, as big as the coupon allows
      const k = limit('maxIn') * MM_PER_IN / Math.max(st.W, st.H);
      st.W = Math.round(st.W * k * 10) / 10; st.H = Math.round(st.H * k * 10) / 10;
      syncSizeInputs(); changed(true);
    }
    if (st.mode !== 'print') {
      if (st.layers > maxLayers()) setLayers(maxLayers());
      if (!printedOk() && printedBase()) { st.printBase.on = false; changed(); }
      ensureMaterials(); fitWoods(); renderLayerUI(); renderIcons(); repaintPreview();
    }
    return now() !== before;
  }
  function setMode(m) {
    st.mode = m;
    document.body.classList.toggle('mode-print', m === 'print');
    document.querySelectorAll('#mode button').forEach((b) => b.classList.toggle('on', b.dataset.v === m));
    $('tagline').textContent = ordering() ? 'Layered maps of anywhere, made for you' : m === 'print' ? 'Multi-colour 3D-printable city maps' : 'Layered street maps for laser cutting';
    $('dlBtn').textContent = m === 'print' ? '⬇ Download 3D print files (.zip), free' : '⬇ Download laser files (.zip), free';
    document.title = m === 'print' ? 'mapsrkool: 3D-printable city maps' : 'mapsrkool — layered wooden street maps for laser cutting';
  }
  document.querySelectorAll('#mode button').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.v === st.mode) return;
    setMode(b.dataset.v);
    const resized = st.mode === 'print' && !ordering() && fitToPrinter(); // orders print in tiles, so any size works
    result = null; built = null;
    $('dlBtn').disabled = true; $('stats').hidden = true; $('previewTab').disabled = true;
    showTab('map');
    syncSizeInputs(); renderIcons(); renderPrintUI();
    setStatus(resized ? `Resized to ${st.W} × ${st.H} mm to fit your printer.` : '');
    changed(true);
  }));

  function showStats() {
    if (result.kind === 'print') {
      const r = result, f1 = (v) => v.toFixed(1);
      $('stats').hidden = false;
      $('stats').innerHTML = `Size: ${f1(built.W)} × ${f1(built.H)} × ${f1(r.maxZ)} mm<br>` +
        `${r.parts.length} parts, ${r.stats.tris.toLocaleString()} triangles<br>` +
        (r.surf.flat ? 'Flat base' : `Terrain: ${Math.round(r.stats.eMin)}–${Math.round(r.stats.eMax)} m, ${f1(r.stats.relief)} mm of relief`) +
        (r.stats.buildings ? `<br>Buildings: ${r.stats.buildings.toLocaleString()}` : '') +
        r.warnings.map((w) => `<div class="w">⚠ ${w}</div>`).join('');
      return;
    }
    const N = result.layers.length;
    const lines = result.layers.map((l) => {
      if (l.printed && result.base) {
        const b = result.base, nT = b.tiles.length;
        const cols = new Set(b.tiles.flatMap((t) => t.parts.map((p) => p.key)));
        return `Layer 1: 3D-printed, ${nT === 1 ? 'one piece' : `${nT} tiles (${b.plan.nc} × ${b.plan.nr})`} · ${cols.size} colour${cols.size === 1 ? '' : 's'}` +
          (nT > 1 ? ` · ${Math.round(b.hidden * 100)}% of the joins under the wood` : '');
      }
      if (l.n === 1 && result.base && result.base.kind === 'buildings') {
        const b = result.base, nT = b.tiles.length;
        return `Layer ${l.n}: ${l.pieces} piece${l.pieces === 1 ? '' : 's'} · ${b.count} window${b.count === 1 ? '' : 's'} for the buildings` +
          `<br>Printed buildings: ${nT === 1 ? 'one piece' : `${nT} pieces (${b.plan.nc} × ${b.plan.nr})`} · ${Math.round(b.kept * 100)}% of the buildings' area · up to ${(b.z.roof - b.z.surface).toFixed(1)} mm above the wood`;
      }
      if (l.fromZip) return `Layer ${l.n}: from the ZIP (already cut) · ${l.pieces} piece${l.pieces === 1 ? '' : 's'}`;
      const ops = [l.engrave.length ? 'engrave' : '', l.score.length ? 'score' : '', 'cut'].filter(Boolean).join(' + ');
      return `Layer ${l.n}: ${l.pieces} piece${l.pieces === 1 ? '' : 's'} · ${ops}`;
    });
    const total = stackThickness().toFixed(1);
    $('stats').hidden = false;
    $('stats').innerHTML = lines.join('<br>') + `<br>Total thickness ≈ ${total} mm` +
      result.warnings.map((w) => `<div class="w">⚠ ${w}</div>`).join('');
  }

  // ---------------- preview ----------------
  function showTab(t) {
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
    $('mapWrap').classList.toggle('on', t === 'map');
    $('previewWrap').classList.toggle('on', t === 'preview');
    if (t === 'map') { map.invalidateSize(); drawFrame(); }
  }
  document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => !b.disabled && showTab(b.dataset.tab)));

  function renderPreview() {
    if (!result) return;
    const chips = $('layerChips');
    chips.innerHTML = '';
    const isPrint = result.kind === 'print';
    document.querySelector('.view3d-tools label').hidden = isPrint;
    if (isPrint) {
      $('view3d').hidden = false; $('previewBox').hidden = true;
      chips.innerHTML = result.parts.map((p) => `<span class="part-chip"><i style="background:${p.color}"></i>${p.name}</span>`).join('');
      try {
        if (!viewer) viewer = LMRender3D.create($('view3dCanvas'));
        viewer.setParts(result, built);
        viewer.setVisible(true);
        $('legend').innerHTML = `Drag to orbit, scroll to zoom, right-drag to pan. ${built.W.toFixed(0)} × ${built.H.toFixed(0)} × ${result.maxZ.toFixed(1)} mm.`;
      } catch (e) {
        console.error(e);
        $('legend').textContent = '3D view is not available in this browser (WebGL is turned off or unsupported).';
      }
      return;
    }
    const mk = (label, mode) => {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = label;
      b.classList.toggle('on', previewMode === mode);
      b.onclick = () => { previewMode = mode; renderPreview(); };
      chips.appendChild(b);
    };
    mk('Assembled stack', 'stack');
    mk('3D view', '3d');
    const sep = document.createElement('span'); sep.className = 'sep'; chips.appendChild(sep);
    result.layers.forEach((l) => mk(l.printed ? 'Printed base (layer 1)' : `Layer ${l.n} file${l.n === 1 ? ' (bottom)' : l.n === result.layers.length ? ' (top)' : ''}`, l.n));
    if (result.base && result.base.kind === 'buildings') mk('Printed buildings', 'bldg');
    else if (previewMode === 'bldg') previewMode = 'stack';
    const box = $('previewSvg');
    const is3d = previewMode === '3d';
    $('view3d').hidden = !is3d;
    $('previewBox').hidden = is3d;
    if (viewer) viewer.setVisible(is3d);
    if (is3d) {
      try {
        if (!viewer) viewer = LMRender3D.create($('view3dCanvas'));
        if (viewer.modelFor !== result) {
          $('legend').textContent = 'Building 3D model…';
          const forResult = result;
          setTimeout(() => {
            if (previewMode !== '3d' || result !== forResult) return;
            viewer.setModel(result, built); viewer.modelFor = result; viewer.setVisible(true); renderPreview();
          }, 30);
          return;
        }
        viewer.setModel(result, built);
        viewer.setVisible(true);
        $('legend').innerHTML = `Drag to orbit, scroll to zoom, right-drag to pan. ${built.W.toFixed(0)} × ${built.H.toFixed(0)} × ${stackThickness().toFixed(1)} mm.`;
      } catch (e) {
        console.error(e);
        $('legend').textContent = '3D view is not available in this browser (WebGL is turned off or unsupported).';
      }
      return;
    }
    if (previewMode === 'stack') {
      box.innerHTML = LMExport.previewSVG(result, built);
      $('legend').innerHTML = `What the glued-up map will look like${built.style === 'lattice' ? '' : ' (darker = deeper layer)'}. ${built.W.toFixed(0)} × ${built.H.toFixed(0)} mm.`;
      if (addPreviewHandles()) $('legend').innerHTML += ' <span>Drag an icon or text to move it; click it, then drag its corner to resize.</span>';
    } else {
      if (previewMode === 'bldg') {
        const b = result.base;
        box.innerHTML = LMPrintBase.previewSVG(b, built);
        $('legend').innerHTML = `<span><i style="background:${b.colors.buildings}"></i>Buildings (${b.count} window${b.count === 1 ? '' : 's'})</span><span><i style="background:#8f8a80"></i>Sheet under the wood</span>` +
          (b.tiles.length > 1 ? `<span><i style="background:#ff3b6b;height:3px"></i>Joins (${b.tiles.length} pieces)</span>` : '');
        return;
      }
      const l = result.layers.find((x) => x.n === previewMode);
      if (l.printed && result.base) {
        const b = result.base;
        box.innerHTML = LMPrintBase.previewSVG(b, built);
        $('legend').innerHTML = PB_ROWS.filter((r) => b.regions[r.key] && b.regions[r.key].length).map((r) => `<span><i style="background:${b.colors[r.key]}"></i>${r.label}</span>`).join('') +
          `<span><i style="background:${b.colors.land};filter:brightness(.86)"></i>Under the wood</span>` +
          (b.tiles.length > 1 ? `<span><i style="background:#ff3b6b;height:3px"></i>Tile joins (${b.tiles.length} tiles)</span>` : '');
        if (addPreviewHandles()) $('legend').innerHTML += '<span>Drag an icon or text to move it; click it, then drag its corner to resize.</span>';
        return;
      }
      box.innerHTML = LMExport.laserViewSVG(l, built);
      $('legend').innerHTML = `<span><i style="background:#ff0000"></i>Cut through (red)</span>` +
        (l.score.length ? `<span><i style="background:#0000ff"></i>Score guide (blue)</span>` : '') +
        (l.engrave.length ? `<span><i style="background:#111;height:9px"></i>Raster engrave (black)</span>` : '') +
        `<span>${l.pieces} piece${l.pieces === 1 ? '' : 's'}</span>`;
      if (addPreviewHandles()) $('legend').innerHTML += '<span>Drag an icon or text to move it; click it, then drag its corner to resize.</span>';
    }
  }

  // ---------------- resizing icons in the Preview tab ----------------
  /** Outline box (mm, y up) of an icon or text label as built. */
  function markBox(m) {
    const rings = LMIcons.iconRings(m.type, m.size, m.x, m.y, m);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const r of rings) for (const [x, y] of r) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    return rings.length ? { rings, x0, y0, x1, y1 } : null;
  }
  /** A point on the built map (mm from the bottom left) back to latitude and longitude. */
  function mmToLatLng(x, y) {
    if (!cur || !built) return null;
    const proj = LMOsm.makeProjection(cur.bbox, built.W, built.H);
    const b = cur.bbox;
    // the projection is linear in longitude and in Mercator latitude, so a few Newton steps are plenty
    let lng = b.w + (b.e - b.w) * (x / built.W), lat = b.s + (b.n - b.s) * (y / built.H);
    for (let i = 0; i < 6; i++) {
      const [px, py] = proj(lng, lat), e = 1e-6;
      const [ax] = proj(lng + e, lat), [, by] = proj(lng, lat + e);
      lng += (x - px) / ((ax - px) / e); lat += (y - py) / ((by - py) / e);
    }
    return [lat, lng];
  }
  /** Clickable boxes over the icons in the preview: drag one to move it; the selected one gets a corner handle to resize. */
  function addPreviewHandles() {
    const svg = $('previewSvg').querySelector('svg');
    if (!svg || !built || !built.icons || !built.icons.length) return false;
    const marks = built.icons;
    if (marks.length !== st.icons.length || marks.some((m, i) => m.type !== st.icons[i].type)) return false; // preview is out of date
    const NS = 'http://www.w3.org/2000/svg', H = built.H;
    const ctm = svg.getScreenCTM();
    const u = ctm && ctm.a ? 1 / ctm.a : Math.max(built.W, built.H) / 500; // mm per screen pixel
    const old = svg.querySelector('.pv-handles');
    if (old) old.remove();
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('class', 'pv-handles');
    svg.appendChild(g);
    const el = (tag, attrs, parent) => { const e = document.createElementNS(NS, tag); for (const [k2, v] of Object.entries(attrs)) e.setAttribute(k2, v); (parent || g).appendChild(e); return e; };
    const toSvg = (ev) => { const p = svg.createSVGPoint(); p.x = ev.clientX; p.y = ev.clientY; return p.matrixTransform(svg.getScreenCTM().inverse()); };
    marks.forEach((m, i) => {
      const ic = st.icons[i], b = markBox(m);
      if (!b) return;
      const pad = 3 * u, sel = ic.id === selIcon;
      const box = { x: b.x0 - pad, y: H - b.y1 - pad, width: b.x1 - b.x0 + 2 * pad, height: b.y1 - b.y0 + 2 * pad };
      const hit = el('rect', Object.assign({ class: 'pv-hit' + (sel ? ' sel' : ''), 'stroke-width': 1.5 * u, 'stroke-dasharray': `${4 * u} ${3 * u}` }, box));
      // drag an icon to move it (a click just selects it)
      let start = null, moved = false, mghost = null, dx = 0, dy = 0;
      hit.addEventListener('pointerdown', (ev) => {
        ev.preventDefault();
        hit.setPointerCapture(ev.pointerId);
        start = toSvg(ev); moved = false; dx = dy = 0;
      });
      hit.addEventListener('pointermove', (ev) => {
        if (!start) return;
        const p = toSvg(ev);
        dx = Math.max(-m.x, Math.min(built.W - m.x, p.x - start.x)); // keep the point it's placed at on the map
        dy = Math.max(-(H - m.y), Math.min(m.y, p.y - start.y));
        if (!moved && Math.hypot(dx, dy) < 4 * u) return;
        if (!moved) {
          moved = true;
          mghost = el('path', { class: 'pv-ghost', d: b.rings.map((r) => 'M' + r.map(([x, y]) => `${x.toFixed(2)} ${(H - y).toFixed(2)}`).join('L') + 'Z').join(''), 'fill-rule': 'evenodd' });
          hit.classList.add('sel', 'moving');
          g.querySelectorAll('.pv-knob, .pv-size').forEach((e) => e.setAttribute('visibility', 'hidden'));
        }
        mghost.setAttribute('transform', `translate(${dx} ${dy})`);
        hit.setAttribute('transform', `translate(${dx} ${dy})`);
      });
      const drop = () => {
        if (!start) return;
        start = null;
        selIcon = ic.id;
        if (!moved) { renderIcons(); addPreviewHandles(); return; }
        const ll = mmToLatLng(m.x + dx, m.y - dy); // svg y runs down, map mm run up
        if (ll) { ic.lat = ll[0]; ic.lng = ll[1]; }
        renderIcons(); changed(); setStatus('Moved — rebuilding the preview…');
      };
      hit.addEventListener('pointerup', drop);
      hit.addEventListener('pointercancel', drop);
      if (!sel) return;
      // ghost of the new size while dragging, scaled about the point the icon is placed at
      const ax = m.x, ay = H - m.y;
      const ghost = el('g', { class: 'pv-ghost', visibility: 'hidden' });
      el('path', { d: b.rings.map((r) => 'M' + r.map(([x, y]) => `${x.toFixed(2)} ${(H - y).toFixed(2)}`).join('L') + 'Z').join(''), 'fill-rule': 'evenodd' }, ghost);
      const label = el('text', { class: 'pv-size', 'font-size': 12 * u, x: box.x + box.width + 9 * u, y: box.y - 6 * u });
      label.textContent = `${ic.size} mm`;
      const knob = el('circle', { class: 'pv-knob', cx: box.x + box.width, cy: box.y, r: 6 * u, 'stroke-width': 2 * u });
      let d0 = 0, f = 1, v = ic.size;
      knob.addEventListener('pointerdown', (ev) => {
        ev.preventDefault(); ev.stopPropagation();
        knob.setPointerCapture(ev.pointerId);
        const p = toSvg(ev);
        d0 = Math.max(1e-3, Math.hypot(p.x - ax, p.y - ay));
        ghost.setAttribute('visibility', 'visible');
      });
      knob.addEventListener('pointermove', (ev) => {
        if (!d0) return;
        const p = toSvg(ev);
        v = clampSize(ic, (m.size * Math.hypot(p.x - ax, p.y - ay)) / d0);
        f = v / m.size;
        const t = `translate(${ax} ${ay}) scale(${f}) translate(${-ax} ${-ay})`;
        ghost.setAttribute('transform', t);
        knob.setAttribute('cx', ax + (box.x + box.width - ax) * f); knob.setAttribute('cy', ay + (box.y - ay) * f);
        label.setAttribute('x', ax + (box.x + box.width - ax) * f + 9 * u); label.setAttribute('y', ay + (box.y - ay) * f - 6 * u);
        label.textContent = `${v} mm`;
      });
      const end = () => {
        if (!d0) return;
        d0 = 0;
        if (v !== ic.size) { ic.size = v; renderIcons(); changed(); setStatus('Resized — rebuilding the preview…'); }
        else ghost.setAttribute('visibility', 'hidden');
      };
      knob.addEventListener('pointerup', end);
      knob.addEventListener('pointercancel', end);
    });
    return true;
  }

  $('explode').addEventListener('input', () => { $('explodeOut').textContent = $('explode').value + ' mm'; viewer && viewer.setExplode(+$('explode').value); });
  $('view3dReset').addEventListener('click', () => viewer && viewer.resetView());
  $('view3dTop').addEventListener('click', () => viewer && viewer.topView());
  $('view3dShot').addEventListener('click', () => {
    if (!viewer) return;
    const a = document.createElement('a');
    a.href = viewer.screenshot();
    a.download = `mapsrkool-3d-${(place || 'map').toLowerCase().replace(/[^\w]+/g, '-')}.png`;
    a.click();
  });

  // ---------------- download ----------------
  /** The design's files as a ZIP, with its name and details. */
  async function makeDesignZip() {
    const nm = (place || `map ${cur.center[0].toFixed(3)} ${cur.center[1].toFixed(3)}`);
    const slug = 'mapsrkool-' + nm.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').slice(0, 40) + (result.kind === 'print' ? '-3d-print' : `-${built.layers}L`);
    const meta = {
      place: nm, slug, date: new Date().toISOString().slice(0, 10),
      areaText: cur.areaText, center: `${cur.center[0].toFixed(5)}, ${cur.center[1].toFixed(5)}`,
      bbox: cur.bbox,
    };
    const blob = result.kind === 'print' ? await LMPrint.buildZip(result, built, meta, setStatus) : await LMExport.buildZip(result, built, meta, setStatus);
    return { blob, slug, meta };
  }
  $('dlBtn').addEventListener('click', async () => {
    if (!result) return;
    $('dlBtn').disabled = true;
    try {
      const { blob, slug } = await makeDesignZip();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = slug + '.zip';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      setStatus(`Saved ${slug}.zip — open 00_START_HERE.html inside it.`);
    } catch (err) {
      console.error(err);
      setStatus('Could not create the ZIP: ' + err.message, true);
    } finally {
      $('dlBtn').disabled = false;
    }
  });

  // ---------------- order this map ----------------
  const shapeName = (k, o) => (k === 'custom' ? `custom outline (${o ? o.label.replace(/^• /, '') : 'none chosen'})` : ({ rect: 'rectangle', circle: 'circle', hex: 'hexagon' }[k] || k));
  /** A few lines describing the design, for the order email. */
  function designSummary(meta) {
    const s = built, mm = (v) => `${v.toFixed(0)} mm (${(v / 25.4).toFixed(1)} in)`;
    const out = [`Place: ${meta.place}`, `Area: ${meta.areaText || ''} — centre ${meta.center}`];
    if (result.kind === 'print') {
      out.push(`Made by: 3D print`, `Size: ${mm(s.W)} × ${mm(s.H)}, ${shapeName(s.shape, s.outline)}`);
    } else {
      const style = { lattice: 'Street lattice', blocks: 'Layered blocks', topo: 'Topographic' }[s.style] || s.style;
      out.push(`Made by: laser cut — ${style}, ${s.layers} layers of ${s.thickness} mm`, `Size: ${mm(s.W)} × ${mm(s.H)}, ${shapeName(s.shape, s.outline)}, border ${s.border} mm`);
      if (s.materials && s.materials.length) out.push(`Boards (bottom → top): ${s.materials.join(', ')}`);
      if (result.base) out.push(result.base.kind === 'buildings'
        ? `Printed buildings: yes, through ${result.base.count} windows in layer 1 (${result.base.tiles.length} piece${result.base.tiles.length === 1 ? '' : 's'})`
        : `Printed base: yes (${result.base.tiles.length} tile${result.base.tiles.length === 1 ? '' : 's'})`);
    }
    const nI = (s.icons || []).filter((i) => i.type !== 'text').length, texts = (s.icons || []).filter((i) => i.type === 'text');
    if (nI) out.push(`Icons: ${nI}`);
    if (texts.length) out.push(`Text: ${texts.map((t) => `“${t.text}”`).join(', ')}`);
    if (s.logo && s.logo.rings) out.push(`Logo: engraved on the frame, ${s.logo.pos.replace('-', ' ')}, ${s.logo.size} mm tall`);
    if (s.label && s.label.on && s.label.title) out.push(`Title: “${s.label.title}”${s.label.showSub && s.label.sub ? ` / “${s.label.sub}”` : ''}`);
    return out.join('\n');
  }
  /** A PNG of the assembled map (laser) or the 3D view (print), as a data URL. */
  async function previewPNG() {
    try {
      if (result.kind === 'print') return viewer && viewer.modelFor === result ? viewer.screenshot() : null;
      const w = 1200, h = Math.round((w * (built.H + 8)) / (built.W + 8));
      const svg = LMExport.previewSVG(result, built).replace('width="100%" height="100%"', `width="${w}" height="${h}"`);
      const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      const img = new Image();
      await new Promise((ok, bad) => { img.onload = ok; img.onerror = bad; img.src = url; });
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const g = c.getContext('2d');
      g.fillStyle = '#1b2430'; g.fillRect(0, 0, w, h);
      g.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      return c.toDataURL('image/png');
    } catch (e) { console.warn('no preview picture', e); return null; }
  }
  // ---------------- live quote ----------------
  // The price comes from the server (/api/quote, current rates); offline it falls back to the
  // default rates in pricing.js and is marked as an estimate. The server prices orders again.
  var quoteTimer = null, quoteSeq = 0, lastQuote = null;
  let couponFitted = false; // the design was changed to fit that coupon
  let couponLink = false; // came from a coupon card's QR code (?coupon=…), and hasn't been told how it went yet
  let coupon = ''; // the coupon code being used; the server checks it with every quote
  function scheduleQuote() { clearTimeout(quoteTimer); quoteTimer = setTimeout(refreshQuote, 250); }
  function quoteSettings() {
    if (st.mode === 'print') return { kind: 'print', W: st.W, H: st.H, print: st.print, label: resolvedLabel(cur && cur.center), icons: st.print.on.icons ? st.icons : [] };
    return Object.assign(settingsForBuild(), { icons: st.icons, logo: st.logo.rings ? { pos: st.logo.pos } : null });
  }
  async function refreshQuote() {
    const seq = ++quoteSeq;
    let q;
    try {
      const s = quoteSettings();
      try {
        const r = await fetch('/api/quote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ settings: s, coupon: coupon || undefined }) });
        if (!r.ok) throw new Error(String(r.status));
        q = await r.json();
      } catch (e) { q = Object.assign(LMPrice.quote(s), { payments: false, offline: true }); }
    } catch (e) { console.warn('quote failed', e); return; }
    if (seq !== quoteSeq) return;
    lastQuote = q;
    // keep the limits through a dropped connection; forget them when the code goes or turns out to be no good
    const was = JSON.stringify(limits);
    if (q.couponLimits) limits = q.couponLimits;
    else if (!coupon || (q.couponError && q.payments)) limits = null;
    if (JSON.stringify(limits) !== was) applyLimits();
    // from a coupon card, start with a design it covers (once), then price that; a code typed in later leaves the design alone
    if (couponLink && q.couponWrongMap && !couponFitted) {
      couponFitted = fitToCoupon();
      if (couponFitted) { clearTimeout(quoteTimer); return refreshQuote(); }
    }
    renderQuote();
  }
  /** "It covers topographic maps, up to 12 in, up to 3 layers." — woods are easier seen than read. */
  function coversText() {
    if (!limits || !(limits.types.length || limits.woods.length || limits.maxIn || limits.maxLayers || limits.noPrinted)) return '';
    const what = LMPrice.couponLimits(Object.assign({}, limits, { woods: [] }));
    const words = [limits.types.length ? `${LMPrice.typeNames(limits)} maps` : what.length ? 'maps' : '', ...what].filter(Boolean).join(', ').replace(/^maps, /, 'maps ');
    return `${words ? ` It covers ${words}.` : ''} Anything it doesn’t cover is greyed out.`;
  }
  function removeCoupon() { $('couponIn').value = ''; $('notice').hidden = true; useCoupon(''); }
  const fmt = (v) => LMPrice.fmt(v);
  function quoteTable(q) {
    return `<table class="q-table">${q.lines.map((l) => `<tr><td>${esc(l.label)}</td><td>${fmt(l.amount)}</td></tr>`).join('')}
${q.coupon ? `<tr class="off"><td>Coupon ${esc(q.coupon.code)} (${q.coupon.percent}% off)</td><td>−${fmt(q.discount)}</td></tr>` : ''}<tr><td>${q.noShip ? 'No shipping: handed to you in person' : 'Packing and shipping (US)'}</td><td>${fmt(q.shipping)}</td></tr><tr class="total"><td>Total</td><td>${fmt(q.total)}</td></tr></table>`;
  }
  /** "$120 − $24 + $29 US shipping" */
  const priceParts = (q) => `${fmt(q.made)}${q.coupon ? ` − ${fmt(q.discount)}` : ''}${q.noShip ? ', no shipping' : ` + ${fmt(q.shipping)} US shipping`}`;
  // the price bar stays pinned to the bottom of the options panel, so every change shows its price
  var shownTotal = null, flashTimer = null, quoteInView = false;
  function renderPriceBar(q) {
    const bar = $('priceBar');
    if (!q) { bar.hidden = true; return; }
    const closed = !q.ok || q.accepting === false;
    bar.classList.toggle('closed', closed);
    $('pbTotal').textContent = !q.ok ? 'Get in touch' : q.accepting === false ? 'Not taking orders' : fmt(q.total);
    $('pbSub').textContent = !q.ok ? 'too big to order online' : q.accepting === false ? 'right now' : `${priceParts(q)}${q.offline ? ' · estimate' : ''}`;
    const d = $('pbDelta');
    if (q.ok && shownTotal != null && q.total !== shownTotal) {
      const diff = q.total - shownTotal;
      d.textContent = `${diff > 0 ? '+' : '−'}${fmt(Math.abs(diff))}`;
      d.className = 'pb-delta ' + (diff > 0 ? 'up' : 'down');
      bar.classList.add('flash');
      clearTimeout(flashTimer);
      flashTimer = setTimeout(() => { d.className = 'pb-delta'; bar.classList.remove('flash'); }, 2600);
    }
    if (q.ok) shownTotal = q.total;
    bar.hidden = quoteInView;
  }
  $('priceBar').addEventListener('click', () => {
    const el = $('quote'), det = el.querySelector('details');
    if (det) det.open = true;
    el.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
  });
  // hide the bar while the full quote box itself is on screen
  new IntersectionObserver((es) => { quoteInView = es[0].isIntersecting && !$('quote').hidden; if (lastQuote) $('priceBar').hidden = quoteInView; }, { threshold: 0.6 }).observe($('quote'));

  // The shop owner's free orders (for friends and family): the "Shop owner" box in the order dialog
  // shows on a device that has made one before, or with ?maker in the address. The admin password
  // is checked on the server; the browser's password manager can remember it.
  const MAKER_KEY = 'mapsrkool.maker';
  let maker = false;
  try {
    maker = new URLSearchParams(location.search).has('maker') || localStorage.getItem(MAKER_KEY) === '1';
    if (maker) localStorage.setItem(MAKER_KEY, '1'); // remembered on this browser after one visit with ?maker
  } catch (e) { /* storage blocked */ }
  document.body.classList.toggle('owner', maker);
  function showNotice(text, withCoupon) {
    const n = $('notice');
    n.textContent = text;
    n.insertAdjacentHTML('beforeend', ' <button type="button" class="link">Dismiss</button>');
    n.querySelector('button').onclick = () => { n.hidden = true; };
    if (withCoupon) {
      n.insertAdjacentHTML('beforeend', '<button type="button" class="link">Don’t use the coupon</button>');
      n.lastElementChild.onclick = removeCoupon;
    }
    n.hidden = false;
  }
  function renderQuote() {
    const q = lastQuote, el = $('quote');
    if (couponLink && q) {
      couponLink = false;
      showNotice(q.coupon ? `Your coupon is ready: ${q.coupon.percent}% off.${couponFitted ? ' We’ve set up a design it covers.' : ''}${coversText()} Design your map, then choose “Order this map” and the discount is taken off.`
        : couponText(q) + (q.couponWrongMap ? ' Change your map to fit and the discount is taken off. Anything it doesn’t cover is greyed out.' : ''), !!q.couponLimits);
    }
    renderPriceBar(q);
    if (!q) { el.hidden = true; return; }
    el.hidden = false;
    if (!q.ok) { el.innerHTML = `<p class="q-note">${esc(q.reason)}</p>`; $('orderBtn').textContent = 'Order this map'; $('orderBtn').disabled = !maker; return; }
    const closed = q.accepting === false;
    const open = el.querySelector('details') && el.querySelector('details').open;
    el.innerHTML = `<div class="q-head"><span>We make it and ${q.noShip ? 'hand it' : 'ship it'} to you</span><b>${fmt(q.total)}</b></div>
<p class="q-sub">${priceParts(q)} · made in ${q.days[0]}–${q.days[1]} days${q.offline ? ' · estimate' : ''}</p>${coupon ? `<p class="q-sub q-coupon${q.coupon ? '' : ' err'}">${esc(couponText(q))} <button type="button" class="link" id="qCouponOff">Remove</button></p>` : ''}
<details${open ? ' open' : ''}><summary>What’s in the price</summary>${quoteTable(q)}</details>${closed ? `<p class="q-note q-closed">${esc(q.reason)}</p>` : ''}`;
    if ($('qCouponOff')) $('qCouponOff').onclick = removeCoupon;
    $('orderBtn').textContent = closed && !maker ? 'Not taking orders right now' : `Order this map · ${fmt(q.total)}`;
    $('orderBtn').disabled = closed && !maker;
  }

  const couponText = (q) => (!coupon ? '' : q && q.coupon ? `Coupon ${q.coupon.code}: ${q.coupon.percent}% off your map.` : (q && q.couponError) || 'We couldn’t check that coupon code right now. Please try again.');
  const typedCoupon = () => $('couponIn').value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const couponOn = () => !!(lastQuote && lastQuote.coupon);
  function renderCoupon() {
    $('couponMsg').textContent = couponText(lastQuote);
    $('couponMsg').classList.toggle('err', !couponOn());
    $('couponBtn').textContent = couponOn() && typedCoupon() === coupon ? 'Remove' : 'Apply';
  }
  /** Use what's typed in the coupon box (nothing typed: no coupon). True if the price is now right. */
  async function useCoupon(code) {
    coupon = code;
    $('couponBtn').disabled = true;
    $('orderStatus').textContent = ''; // it may be about the last code
    clearTimeout(quoteTimer);
    await refreshQuote();
    $('couponBtn').disabled = false;
    renderOrderQuote(); orderMode();
    return !coupon || couponOn();
  }
  $('couponBtn').addEventListener('click', () => {
    if (couponOn() && typedCoupon() === coupon) $('couponIn').value = '';
    useCoupon(typedCoupon());
  });
  $('couponIn').addEventListener('input', renderCoupon);
  $('couponIn').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); useCoupon(typedCoupon()); } }); // not "send the order"

  const ORDER_LIMIT = 4.2e6; // Vercel functions take at most 4.5 MB per request
  const paying = () => !!(lastQuote && lastQuote.payments);
  const giftOn = () => maker && $('orderGiftOn').checked;
  function orderMode() {
    const gift = giftOn(), q = lastQuote, closed = !!(q && q.accepting === false), pay = paying() && !gift;
    $('orderDlg').classList.toggle('gift', gift);
    $('orderGift').hidden = !maker;
    $('orderPwRow').hidden = !gift;
    $('orderNameLbl').textContent = gift ? 'Who it’s for' : 'Your name';
    $('orderEmailLbl').innerHTML = gift ? 'Their email <small class="opt">(optional)</small>' : 'Email';
    $('orderAddrLbl').innerHTML = gift ? 'Their address <small class="opt">(optional)</small>' : 'Shipping address';
    $('orderAddr').hidden = pay;
    $('orderCoupon').hidden = !pay || !(q && q.ok);
    renderCoupon();
    $('orderIntro').textContent = gift ? 'A free order: nothing is charged and nobody is emailed. The full print files are saved, and the order shows in /admin until you mark it given.'
      : closed ? q.reason : pay && q.free ? 'Your coupon covers everything, so there’s nothing to pay. We make the map you’ve designed and it’s handed to you in person.' : pay
      ? `We make the map you’ve designed and ${q.noShip ? 'hand it' : 'ship it'} to you. On the next page Stripe holds the amount on your card; you’re only charged once we accept your order, within ${(q && q.confirmDays) || 2} days.`
      : 'We’ll make the map you’ve designed and email you how to pay. Your design is sent with your order.';
    $('orderSend').textContent = gift ? 'Save free order' : pay && q && q.free ? 'Place free order' : pay && q && q.ok ? `Continue to payment · ${fmt(q.total)}` : 'Send order';
    $('orderSend').disabled = !gift && !!(q && (!q.ok || closed));
  }
  $('orderGiftOn').addEventListener('change', () => { orderMode(); if (giftOn()) $('orderForm').elements.makerpw.focus(); });
  /** PUT the design ZIP to the upload link the order came back with, showing progress. */
  function uploadZip(up, blob, say) {
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('PUT', up.url);
      for (const [k, val] of Object.entries(up.headers || {})) x.setRequestHeader(k, val);
      x.upload.onprogress = (e) => { if (e.lengthComputable) say(`Uploading your design… ${Math.round((e.loaded / e.total) * 100)}%`); };
      x.onload = () => (x.status >= 200 && x.status < 300 ? resolve() : reject(new Error(`upload failed (${x.status})`)));
      x.onerror = () => reject(new Error('upload failed (network)'));
      x.send(blob);
    });
  }
  async function ensureBuilt() {
    while (busy) await new Promise((r) => setTimeout(r, 150)); // an automatic rebuild is under way
    if (!result || dirty || needsFetch()) await run(true);
    return !!result && !dirty;
  }
  function renderOrderQuote() {
    const q = lastQuote;
    $('orderQuote').innerHTML = q && q.ok ? quoteTable(q) : q ? `<p class="q-note">${esc(q.reason)}</p>` : '';
  }
  $('orderBtn').addEventListener('click', async () => {
    if (!(await ensureBuilt())) return;
    await refreshQuote();
    $('orderSum').textContent = designSummary({ place: place || 'Your map', areaText: cur.areaText, center: `${cur.center[0].toFixed(5)}, ${cur.center[1].toFixed(5)}` });
    renderOrderQuote();
    $('orderStatus').textContent = ''; $('orderStatus').classList.remove('err');
    orderMode();
    $('orderDlg').showModal();
  });
  $('orderCancel').addEventListener('click', () => $('orderDlg').close());
  $('orderForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = $('orderForm'), say = (msg, err) => { $('orderStatus').textContent = msg; $('orderStatus').classList.toggle('err', !!err); };
    const v = (n) => f.elements[n].value.trim();
    const gift = giftOn();
    if (!v('name')) return say(gift ? 'Who is it for?' : 'Please give your name.', true);
    if ((!gift || v('email')) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v('email'))) return say('Please give a valid email address.', true);
    if (!gift && !paying() && !v('address')) return say('Please give a shipping address.', true);
    if (gift && !f.elements.makerpw.value) return say('Enter the admin password to make a free order.', true);
    // a code that's typed but not applied (or that doesn't work here) is settled before any money is
    if (!gift && paying() && (typedCoupon() !== coupon || (coupon && !couponOn())) && !(await useCoupon(typedCoupon()))) return say(`${couponText(lastQuote)} To order at the full price, clear the code.`, true);
    $('orderSend').disabled = true;
    try {
      say('Packing up your design…');
      const { blob, slug, meta } = await makeDesignZip();
      // With storage connected the full ZIP is uploaded straight to it after the order is placed.
      // Without, a slimmed copy rides along in the order itself: the SVG/3MF files carry the design;
      // the PDFs, STLs and per-operation copies are duplicates.
      let zip = null;
      if (!(lastQuote && lastQuote.storage) && !gift) {
        const full = await JSZip.loadAsync(blob), slim = new JSZip();
        for (const [p, file] of Object.entries(full.files)) {
          if (file.dir || /\.(pdf|stl)$/i.test(p) || /\/by-operation\//.test(p)) continue;
          slim.file(p, await file.async('uint8array'));
        }
        zip = await slim.generateAsync({ type: 'base64', compression: 'DEFLATE' });
      }
      const body = {
        name: v('name'), email: v('email'), address: v('address'), notes: v('notes'), website: v('website'), gift, coupon: !gift && couponOn() ? coupon : undefined,
        design: { place: meta.place, summary: designSummary(meta), settings: { meta, settings: built } },
        preview: await previewPNG(), zip, zipName: slug + '.zip',
      };
      let json = JSON.stringify(body);
      if (json.length > ORDER_LIMIT) { body.zip = null; json = JSON.stringify(body); }
      if (json.length > ORDER_LIMIT) { body.preview = null; json = JSON.stringify(body); }
      say('Sending…');
      const headers = { 'Content-Type': 'application/json' };
      if (gift) headers.Authorization = `Bearer ${f.elements.makerpw.value}`;
      const r = await fetch('/api/order', { method: 'POST', headers, body: json });
      let out = {};
      try { out = await r.json(); } catch (err) { /* not JSON */ }
      if (out.couponError) await useCoupon(coupon); // e.g. someone used it a minute ago: show the price without it
      if (!r.ok) throw new Error(out.error || (r.status === 404 || r.status === 501 ? 'Ordering only works on the live site.' : `The order couldn’t be sent (${r.status}).`));
      let uploaded = !out.upload;
      if (out.upload) {
        for (let tries = 0; tries < 2 && !uploaded; tries++) {
          try { await uploadZip(out.upload, blob, say); uploaded = true; } catch (err) { console.error(err); }
        }
      }
      if (gift) {
        try { localStorage.setItem(MAKER_KEY, '1'); } catch (err) { /* storage blocked */ }
        if (!uploaded) throw new Error(`Free order ${out.ref} is saved, but the print files didn’t upload. Download the ZIP from this page and keep it, or make the order again.`);
        say(`Saved free order ${out.ref}. It’s in /admin with the print files.`);
        $('orderSend').textContent = 'Saved';
        setTimeout(() => { $('orderDlg').close(); f.reset(); orderMode(); }, 3500);
        return;
      }
      if (out.free) {
        $('orderDlg').close(); f.reset(); coupon = ''; scheduleQuote();
        showThanks({ ref: out.ref, noShip: true, free: true });
        return;
      }
      // a paid order goes ahead even if the upload failed: the settings and preview reached the shop
      if (out.url) { say('Taking you to payment…'); window.location.href = out.url; return; }
      say(`Thanks, ${v('name').split(' ')[0]}! Your order ${out.ref || ''} is on its way. We'll email you at ${v('email')} with how to pay.`);
      $('orderSend').textContent = 'Sent';
      setTimeout(() => { $('orderDlg').close(); f.reset(); orderMode(); }, 4000);
    } catch (err) {
      console.error(err);
      say(err.message || String(err), true);
      $('orderSend').disabled = false;
    }
  });

  function showThanks({ ref, days, noShip, free }) {
    $('thanksRef').textContent = ref;
    if (days) $('thanksDays').textContent = `${days} day${days === 1 ? '' : 's'}`;
    if (free) {
      $('thanksLook').innerHTML = '<b>We look over your design</b> and email you if we have a question.';
      $('thanksPay').innerHTML = '<b>There’s nothing to pay.</b> Your coupon covers it.';
    }
    if (noShip) $('thanksShip').innerHTML = '<b>We make your map</b> and it’s handed to you in person.';
    $('thanksDlg').showModal();
  }
  // back from Stripe Checkout
  {
    const qs = new URLSearchParams(location.search);
    const paid = qs.get('paid'), cancelled = qs.get('order') === 'cancelled';
    if (paid) {
      const days = Math.max(1, Math.min(6, parseInt(qs.get('days'), 10) || 2));
      showThanks({ ref: paid.replace(/[^\w-]/g, ''), days, noShip: qs.get('noship') === '1' });
      history.replaceState(null, '', location.pathname);
    } else if (cancelled) {
      showNotice('Payment cancelled, so nothing was charged. Your design is still here whenever you’re ready.');
      history.replaceState(null, '', location.pathname);
    }
  }
  scheduleQuote();

  // ---------------- folding sections ----------------
  const units = (mm) => (st.units === 'in' ? +(mm / MM_PER_IN).toFixed(1) + ' in' : Math.round(mm) + ' mm');
  const SHAPES = { rect: 'rectangle', circle: 'circle', hex: 'hexagon', custom: 'custom shape' };
  const STYLES = { lattice: 'street lattice', blocks: 'layered blocks', topo: 'topographic' };
  const cap1 = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  function summaryFor(sec) {
    switch (sec.dataset.fold) {
      case 'place': return place ? place.split(',').slice(0, 2).join(',') : 'Move the map to choose the area';
      case 'size': { const w = units(st.W), h = units(st.H).replace(/ (in|mm)$/, ''); return `${w.replace(/ (in|mm)$/, '')} × ${h} ${st.units} · ${SHAPES[st.shape] || st.shape}`; }
      case 'layers': { const sc = currentScheme(); return `${cap1(STYLES[st.style])} · ${st.layers} layer${st.layers === 1 ? '' : 's'} · ${plateBase() ? 'colour printed base' : bldgBase() ? '3D-printed buildings' : sc === 'custom' ? 'your own woods' : LMExport.SCHEMES[sc].name.replace(/\s*\(.*\)/, '').toLowerCase()}`; }
      case 'print': return `${st.print.terrain ? 'With hills' : 'Flat'} · buildings ×${st.print.bScale}`;
      case 'title': { const lg = st.mode !== 'print' && st.logo.rings ? ', with a logo' : '';
        if (!st.label.on) return lg ? 'A logo, no title' : 'No title';
        const t = resolvedLabel(cur && cur.center).title || (place || '').split(',')[0];
        return `${t ? `“${t}”` : 'The place name'} on the ${st.label.pos === 'top' ? 'top' : 'bottom'} edge${lg}`; }
      case 'icons': return st.icons.length ? `${st.icons.length} marked place${st.icons.length === 1 ? '' : 's'}` : 'None yet';
    }
    return '';
  }
  const folds = [...document.querySelectorAll('.panel > section:not(.go)')];
  const FOLD_KEYS = ['place', 'size', 'print', 'layers', 'title', 'icons'];
  folds.forEach((sec, i) => {
    sec.dataset.fold = FOLD_KEYS[i];
    sec.classList.add('fold');
    const h = sec.querySelector('h2');
    h.tabIndex = 0; h.setAttribute('role', 'button');
    h.insertAdjacentHTML('afterend', '<p class="sum"></p>');
    const toggle = () => openFold(sec.classList.contains('open') ? null : sec);
    h.addEventListener('click', toggle);
    h.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
    const nb = document.createElement('button');
    nb.type = 'button'; nb.className = 'next-btn';
    nb.addEventListener('click', () => {
      const vis = folds.filter((f) => f.offsetParent || f === sec);
      const nxt = vis[vis.indexOf(sec) + 1];
      if (nxt) openFold(nxt, true); else { openFold(null); document.querySelector('.panel .go').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    });
    sec.append(nb);
  });
  function openFold(sec, scroll) {
    folds.forEach((f) => { f.classList.toggle('open', f === sec); f.querySelector('h2').setAttribute('aria-expanded', f === sec); });
    summarise();
    if (sec && scroll) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function foldTitle(sec) {
    const h = sec.querySelector('h2').cloneNode(true);
    h.querySelectorAll('.num, .opt').forEach((e) => e.remove());
    return h.textContent.trim().toLowerCase();
  }
  function summarise() {
    const vis = folds.filter((f) => getComputedStyle(f).display !== 'none');
    vis.forEach((sec, i) => {
      sec.querySelector('.sum').textContent = summaryFor(sec);
      const nxt = vis[i + 1];
      sec.querySelector('.next-btn').textContent = nxt ? `Next: ${foldTitle(nxt)}` : (ordering() ? 'Next: preview and order' : 'Next: make the files');
    });
  }
  { const _save = save; save = () => { _save(); summarise(); }; }

  // ---------------- init ----------------
  AreaCache.init().then(() => { markStale(); renderCacheNote(); });
  function renderCacheNote() {
    const n = AreaCache.count();
    $('cacheNote').hidden = !n;
    $('cacheNote').innerHTML = `${n} map area${n === 1 ? '' : 's'} saved on this computer for quick rebuilds. <button type="button" class="link" id="cacheClear">Clear</button>`;
    $('cacheClear').onclick = async () => { await AreaCache.clear(); raw = null; renderCacheNote(); markStale(); };
  }
  setWho(st.who);
  renderPrintUI();
  syncSizeInputs();
  renderLayerUI();
  ovCenter = areaInfo().center;
  renderLabelUI();
  renderLogoUI();
  drawFrame();
  renderIcons();
  // The homepage's buttons open the maker as a buyer (?mode=order) or a maker (?mode=diy);
  // plain /app keeps whichever the visitor chose last. The design itself is kept either way.
  {
    const want = { order: 'order', diy: 'make', make: 'make' }[new URLSearchParams(location.search).get('mode')];
    if (want) {
      setWho(want, true);
      const u = new URL(location.href); u.searchParams.delete('mode');
      history.replaceState(null, '', u.pathname + u.search + u.hash);
    }
  }
  // a coupon card's QR code opens /app?mode=order&coupon=CODE
  {
    const u = new URL(location.href), code = u.searchParams.get('coupon');
    if (code) {
      $('couponIn').value = code.slice(0, 40);
      couponLink = true;
      useCoupon(typedCoupon());
      u.searchParams.delete('coupon');
      history.replaceState(null, '', u.pathname + u.search + u.hash);
    }
  }
  openFold(folds[0]);
})();
