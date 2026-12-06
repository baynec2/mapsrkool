/* app.js — LaserMaps user interface. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const MM_PER_IN = 25.4;
  const CATS = LMOsm.CATEGORIES;
  const STORE = 'lasermaps.settings.v1';

  // ---------------- state ----------------
  const st = {
    W: 304.8, H: 304.8, units: 'in', shape: 'rect', border: 6, bed: '813x508',
    layers: 3, thickness: 3, widthScale: 1.4, minDetail: 0.6, guides: true, pins: false,
    style: 'lattice', materials: null, minStrip: 1.2, looseMin: 60, label: { on: true, title: '', sub: '', showSub: true, pos: 'bottom', font: 'oswald', size: 8, mode: 'engrave', upper: true },
    cats: {}, icons: [], depth: { method: 'balanced', custom: '' }, view: { lat: 40.7484, lng: -73.9857, z: 15 }, place: '',
  };
  const isDepth = (m) => typeof m === 'string' && m.startsWith('depth:');
  const levelOf = (m) => (typeof m === 'number' ? m : isDepth(m) ? +m.slice(6) : null);
  function resetModes() {
    const m = LMBuild.defaultModes(st.layers, st.style);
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
  const migrateToLattice = saved.cats && !saved.style; // saved before styles existed → start on lattice defaults
  if (migrateToLattice) { st.widthScale = 1.4; if (st.layers < 2) st.layers = 2; }
  if (!Array.isArray(st.icons)) st.icons = [];
  if (!Array.isArray(st.materials)) { // older saves had a single bottom-layer "finish"
    const f = saved.finish;
    const bottom = { natural: 'birch', walnut: 'walnut' }[f] || (LMExport.MATERIALS[f] ? f : 'black');
    st.materials = [bottom, ...Array(Math.max(0, (st.layers || 3) - 1)).fill('birch')];
    if ((st.layers || 3) === 1) st.materials = ['birch'];
  }
  st.label = Object.assign({ on: true, title: '', sub: '', showSub: true, pos: 'bottom', font: 'oswald', size: 8, mode: 'engrave', upper: true }, saved.label || {});
  if (migrateToLattice || !Object.keys(st.cats).length || CATS.some((c) => !st.cats[c.key])) resetModes();
  if (migrateToLattice) for (const ic of st.icons) if (ic.mode !== 'engrave') ic.mode = 'raised';
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify(st)); } catch (e) { /* ignore */ } };

  let raw = null;        // { json, bbox, cats: Set }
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
  function frameBBox() {
    const size = map.getSize();
    if (!$('mapWrap').classList.contains('on') || size.x < 50 || size.y < 50) return lastBBox;
    const r = frameRect();
    const nw = map.containerPointToLatLng([r.x, r.y]);
    const se = map.containerPointToLatLng([r.x + r.w, r.y + r.h]);
    lastBBox = { n: nw.lat, w: nw.lng, s: se.lat, e: se.lng };
    return lastBBox;
  }
  function shapePath(r) {
    if (st.shape === 'circle') {
      const rr = Math.min(r.w, r.h) / 2, cx = r.x + r.w / 2, cy = r.y + r.h / 2;
      return `M${cx - rr},${cy}a${rr},${rr} 0 1,0 ${rr * 2},0a${rr},${rr} 0 1,0 ${-rr * 2},0Z`;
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
      `<path d="M0,0H${size.x}V${size.y}H0Z ${sp}" fill="rgba(30,34,38,.42)" fill-rule="evenodd"/>` +
      (st.shape !== 'rect' ? `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="none" stroke="#fff" stroke-opacity=".5" stroke-dasharray="2 4"/>` : '') +
      `<path d="${sp}" fill="none" stroke="#1e2226" stroke-width="3"/><path d="${sp}" fill="none" stroke="#fff" stroke-width="1.2"/>` + inner;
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
      sub: st.label.sub.trim() || LMText.formatCoords(c[0], c[1]),
    });
  }
  function frameOverlay(r) {
    const s = { W: st.W, H: st.H, shape: st.shape, border: st.border, label: resolvedLabel() };
    const key = JSON.stringify([r, s]);
    if (key === ovKey) return ovSvg;
    const k = r.w / st.W, S = LMGeom.SCALE;
    const d = (paths) => paths.map((p) => 'M' + p.map((q) => `${(r.x + (q.X / S) * k).toFixed(1)},${(r.y + (st.H - q.Y / S) * k).toFixed(1)}`).join('L') + 'Z').join('');
    try {
      const frame = LMBuild.makeFrame(s), inner = LMBuild.innerFrame(s, frame);
      const rim = inner === frame ? [] : LMGeom.difference(frame, inner);
      const text = s.label.on ? LMText.geometry(s).paths : [];
      ovSvg = (rim.length ? `<path d="${d(rim)}" fill="rgba(255,250,240,.55)" fill-rule="evenodd"/><path d="${d(inner)}" fill="none" stroke="#2c57c9" stroke-width="1.2" stroke-dasharray="4 4" opacity=".9"/>` : '') +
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
      (a.km2 > 40 ? `<br><span style="color:#8a5a00">Large area — downloading may be slow and streets will be very fine.</span>` : '');
    markStale();
  }
  map.on('move zoom resize', drawFrame);
  map.on('moveend', () => {
    if (st.label.on && !st.label.sub.trim()) { ovCenter = areaInfo().center; drawFrame(); }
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
    $('border').value = st.border;
    $('bed').value = st.bed;
    checkBed();
  }
  function checkBed() {
    const [bw, bh] = st.bed.split('x').map(Number);
    const fits = (st.W <= bw && st.H <= bh);
    const fitsRot = (st.W <= bh && st.H <= bw);
    const el = $('sizeWarn');
    if (!fits && !fitsRot) { el.hidden = false; el.textContent = `This size is bigger than the selected laser bed (${(bw / 25.4).toFixed(0)}×${(bh / 25.4).toFixed(0)} in). Choose a smaller size or a bigger machine.`; }
    else if (!fits) { el.hidden = false; el.textContent = 'Tip: this fits the bed only when rotated 90° — rotate it in the Epilog software after importing.'; }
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
    st[which === 'w' ? 'W' : 'H'] = fromU(v);
    if (st.shape === 'circle') { st.W = st.H = fromU(v); }
    syncSizeInputs(); changed(true);
  };
  $('w').addEventListener('change', sizeInput('w'));
  $('h').addEventListener('change', sizeInput('h'));
  $('units').addEventListener('change', () => { st.units = $('units').value; syncSizeInputs(); drawFrame(); save(); });
  $('rotate').addEventListener('click', () => { [st.W, st.H] = [st.H, st.W]; syncSizeInputs(); changed(true); });
  document.querySelectorAll('#shape button').forEach((b) => b.addEventListener('click', () => {
    st.shape = b.dataset.v;
    if (st.shape === 'circle') st.H = st.W = Math.min(st.W, st.H);
    syncSizeInputs(); changed(true);
  }));
  $('border').addEventListener('change', () => { st.border = Math.max(0, +$('border').value || 0); changed(); });
  $('bed').addEventListener('change', () => { st.bed = $('bed').value; checkBed(); changed(); });

  // ---------------- layer controls ----------------
  const woodColor = (k, N) => LMExport.layerColor(k, N, st.materials);
  /** Keep one material per layer when the layer count changes. */
  function ensureMaterials() {
    const N = st.layers, m = Array.isArray(st.materials) && st.materials.length ? st.materials : LMExport.schemeMaterials('birch-black', N);
    const top = m[m.length - 1] || 'birch';
    if (N === 1) { st.materials = [top]; return; }
    const out = [m.length > 1 || N === 1 ? m[0] : 'black', ...m.slice(1, N)];
    while (out.length < N) out.push(top);
    st.materials = out;
  }
  function currentScheme() {
    for (const key of Object.keys(LMExport.SCHEMES)) {
      if (LMExport.schemeMaterials(key, st.layers).join() === st.materials.join()) return key;
    }
    return 'custom';
  }
  function renderLayerUI() {
    const N = st.layers;
    const lat = st.style === 'lattice';
    $('lCount').textContent = N;
    $('thick').value = st.thickness;
    document.querySelectorAll('#style button').forEach((b) => b.classList.toggle('on', b.dataset.v === st.style));
    ensureMaterials();
    $('scheme').value = currentScheme();
    $('layerHint').innerHTML = lat
      ? 'The <b>streets are the wood</b>: one connected cut-out sitting on a backer board (layer 1). Raise important roads to higher layers so they stand taller. Water and parks can be outlined or engraved on the backer.'
      : 'For each map feature, choose how deep it is cut. <b>Layer 1</b> is the bottom board. A feature set to “Layer 2” is cut out of every board above layer 2, so it appears recessed down to layer 2.';
    document.querySelectorAll('.lat-only').forEach((el) => (el.hidden = !lat));
    $('featTable').classList.toggle('no-tint', lat);
    // stack diagram
    const sd = $('stackDiagram');
    sd.innerHTML = '';
    for (let k = 1; k <= N; k++) {
      const showing = CATS.filter((c) => st.cats[c.key].on && (lat ? Math.max(N >= 2 ? 2 : 1, Math.min(st.cats[c.key].mode, N)) : st.cats[c.key].mode) === k && typeof st.cats[c.key].mode === 'number').map((c) => c.label.split(' (')[0].toLowerCase());
      const wm = st.cats.water.on && st.cats.water.mode;
      if (lat && k === 1 && N > 1) showing.push('backer board');
      if (!lat && isDepth(wm) && k <= +wm.slice(6)) showing.unshift(k === 1 ? 'deepest water' : k === +wm.slice(6) ? 'shallow water' : 'mid-depth water');
      const row = document.createElement('div');
      row.className = 'stack-row';
      const d = document.createElement('div');
      d.className = 'bar' + (LMExport.isDark(woodColor(k, N)) ? ' dark' : '');
      d.style.background = woodColor(k, N);
      d.textContent = `Layer ${k}${k === 1 ? ' (bottom)' : ''}${k === N && N > 1 ? ' (top)' : ''}${showing.length ? (lat && k > 1 ? ' — ' : ' — shows ') + showing.join(', ') : ''}`;
      d.title = d.textContent;
      const sel = document.createElement('select');
      sel.setAttribute('aria-label', `material for layer ${k}`);
      sel.innerHTML = Object.entries(LMExport.MATERIALS).map(([key, m]) => `<option value="${key}">${m.name}</option>`).join('');
      sel.value = st.materials[k - 1];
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
        for (let k = N >= 2 ? 2 : 1; k <= N; k++) opts.push(`<option value="${k}">${N === 1 ? 'Cut as lattice' : `Raised to layer ${k}${k === N && N > 2 ? ' (top)' : ''}`}</option>`);
        opts.push(`<option value="outline">Outline (score line)</option>`, `<option value="engrave">Engrave</option>`);
      } else {
        opts.push(`<option value="engrave">Engrave on surface</option>`, `<option value="outline">Outline (score line)</option>`);
        if (c.key === 'water') for (let k = 2; k < N; k++) opts.push(`<option value="depth:${k}">Depth bands → layers 1–${k}</option>`);
        for (let k = 1; k < N; k++) opts.push(`<option value="${k}">Cut to layer ${k}</option>`);
      }
      const swc = levelOf(cs.mode) != null ? woodColor(isDepth(cs.mode) ? 1 : Math.min(cs.mode, N), N) : cs.mode === 'outline' ? 'transparent;border:1.5px solid #4f7fa3' : '#3b2412';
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
        cs.mode = /^\d+$/.test(sel.value) ? +sel.value : sel.value;
        renderLayerUI(); changed();
      });
      shadeBox.addEventListener('change', () => { cs.shade = shadeBox.checked; changed(); });
      tb.appendChild(tr);
    }
    renderDepthOpts();
    $('widthScale').value = st.widthScale; $('wsOut').textContent = (+st.widthScale).toFixed(2) + '×';
    $('minDetail').value = st.minDetail; $('mdOut').textContent = (+st.minDetail).toFixed(1);
    $('guides').checked = st.guides; $('pins').checked = st.pins;
    $('minStrip').value = st.minStrip; $('msOut').textContent = (+st.minStrip).toFixed(1);
    $('looseMin').value = st.looseMin;
  }
  function renderDepthOpts() {
    const box = $('depthOpts');
    const wm = st.cats.water.on && st.cats.water.mode;
    box.hidden = !isDepth(wm) || st.style === 'lattice';
    if (box.hidden) return;
    const T = +wm.slice(6);
    $('depthMethod').value = st.depth.method;
    $('depthCustom').hidden = st.depth.method !== 'custom';
    $('depthCustom').value = st.depth.custom;
    $('depthCustom').placeholder = T > 2 ? `${T - 1} depths in m, e.g. ${[5, 15, 40, 100, 250, 500, 1000].slice(0, T - 1).join(', ')}` : 'one depth in m, e.g. 10';
    let info = `${T} bands: deepest water on layer 1, shallowest on layer ${T}.`;
    const di = result && result.depthInfo;
    if (di && di.max > 0) {
      const t = di.thresholds;
      const bands = [];
      for (let i = 0; i <= t.length; i++) bands.push(i === 0 ? `0–${t[0] ?? Math.round(di.max)} m` : i === t.length ? `${t[i - 1]} m+` : `${t[i - 1]}–${t[i]} m`);
      info = `Deepest point ≈ ${Math.round(di.max)} m. Bands: ${bands.map((b, i) => `<b>${b}</b> → layer ${T - i}`).join(', ')}.`;
    } else if (di) info = `No sea-floor depth data for this area (inland lakes and rivers usually have none), so all water is cut to layer ${T}.`;
    $('depthInfo').innerHTML = info;
  }
  $('depthMethod').addEventListener('change', () => { st.depth.method = $('depthMethod').value; renderDepthOpts(); changed(); });
  $('depthCustom').addEventListener('change', () => { st.depth.custom = $('depthCustom').value; changed(); });

  function setLayers(n) {
    n = Math.max(1, Math.min(8, n));
    if (n === st.layers) return;
    st.layers = n; resetModes(); normaliseIconModes(); renderLayerUI(); renderIcons(); changed();
  }
  $('lMinus').addEventListener('click', () => setLayers(st.layers - 1));
  $('lPlus').addEventListener('click', () => setLayers(st.layers + 1));
  $('thick').addEventListener('change', () => { st.thickness = Math.max(0.5, +$('thick').value || 3); changed(); });
  $('widthScale').addEventListener('input', () => { st.widthScale = +$('widthScale').value; $('wsOut').textContent = st.widthScale.toFixed(2) + '×'; changed(); });
  $('minDetail').addEventListener('input', () => { st.minDetail = +$('minDetail').value; $('mdOut').textContent = st.minDetail.toFixed(1); changed(); });
  $('guides').addEventListener('change', () => { st.guides = $('guides').checked; changed(); });
  $('pins').addEventListener('change', () => { st.pins = $('pins').checked; changed(); });
  $('minStrip').addEventListener('input', () => { st.minStrip = +$('minStrip').value; $('msOut').textContent = st.minStrip.toFixed(1); changed(); });
  $('looseMin').addEventListener('change', () => { st.looseMin = Math.max(0, +$('looseMin').value || 0); changed(); });
  $('scheme').addEventListener('change', () => {
    if ($('scheme').value === 'custom') return;
    st.materials = LMExport.schemeMaterials($('scheme').value, st.layers);
    renderLayerUI(); renderIcons(); repaintPreview();
  });
  /** Colours only change the preview + instructions, not the cut geometry: no rebuild needed. */
  function repaintPreview() {
    save();
    if (result && built) { built.materials = st.materials.slice(0, st.layers); renderPreview(); }
  }
  document.querySelectorAll('#style button').forEach((b) => b.addEventListener('click', () => {
    if (st.style === b.dataset.v) return;
    const sch = currentScheme();
    st.style = b.dataset.v;
    st.widthScale = st.style === 'lattice' ? 1.4 : 1;
    if (st.style === 'blocks' && sch !== 'custom') st.materials = LMExport.schemeMaterials('depth', st.layers);
    if (st.style === 'lattice' && sch === 'depth') st.materials = LMExport.schemeMaterials('birch-black', st.layers);
    if (st.style === 'lattice' && st.layers < 2) st.layers = 2;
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
    $('labelShowSub').checked = L.showSub;
    $('labelSub').value = L.sub;
    $('labelSub').disabled = !L.showSub;
    const c = ovCenter || areaInfo().center;
    $('labelSub').placeholder = LMText.formatCoords(c[0], c[1]) + ' (auto)';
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
  $('labelShowSub').addEventListener('change', () => { st.label.showSub = $('labelShowSub').checked; labelChanged(); });
  $('labelSub').addEventListener('input', () => { st.label.sub = $('labelSub').value; changed(); });
  $('labelPos').addEventListener('change', () => { st.label.pos = $('labelPos').value; labelChanged(); });
  $('labelFont').addEventListener('change', () => { st.label.font = $('labelFont').value; labelChanged(); });
  $('labelSize').addEventListener('change', () => { st.label.size = Math.max(2, Math.min(40, +$('labelSize').value || 8)); labelChanged(); });
  $('labelMode').addEventListener('change', () => { st.label.mode = $('labelMode').value; labelChanged(); });
  $('labelUpper').addEventListener('change', () => { st.label.upper = $('labelUpper').checked; labelChanged(); });

  // ---------------- icons ----------------
  const ICONS = LMIcons.ICONS;
  const iconLayer = L.layerGroup().addTo(map);
  let placing = false, selIcon = null;
  const pxPerMm = () => frameRect().w / st.W;
  const iconSvg = (type, fill) => `<svg viewBox="0 0 100 100"><path d="${LMIcons.iconSVGPath(type)}" fill="${fill || '#3b2412'}" fill-rule="evenodd"/></svg>`;
  const iconFill = (ic) => (ic.mode === 'raised' ? '#e7c48f' : ic.mode === 'engrave' ? '#2b1a0c' : woodColor(ic.mode, st.layers));

  function iconModeOptions(ic) {
    const N = st.layers;
    const o = [];
    if (st.style === 'lattice') {
      o.push(['raised', 'Solid, full height']);
      for (let k = 2; k < N; k++) o.push([String(k), `Solid up to layer ${k}`]);
      o.push(['engrave', 'Engrave']);
    } else {
      if (N > 1) o.push(['raised', 'Solid top, outlined']);
      o.push(['engrave', 'Engrave on surface']);
      for (let k = 1; k < N; k++) o.push([String(k), `Cut to layer ${k}`]);
    }
    return o.map(([v, l]) => `<option value="${v}" ${String(ic.mode) === v ? 'selected' : ''}>${l}</option>`).join('');
  }
  function normaliseIconModes() {
    for (const ic of st.icons) {
      if (st.style === 'lattice') { if (typeof ic.mode === 'number' && (ic.mode < 2 || ic.mode >= st.layers)) ic.mode = 'raised'; continue; }
      if (st.layers === 1) ic.mode = 'engrave';
      else if (typeof ic.mode === 'number' && ic.mode > st.layers - 1) ic.mode = st.layers - 1;
    }
  }
  function renderIcons() {
    // markers
    iconLayer.clearLayers();
    const k = pxPerMm();
    st.icons.forEach((ic) => {
      const px = Math.max(14, ic.size * k);
      const a = ICONS[ic.type] ? ICONS[ic.type].anchor : [0, 0];
      const m = L.marker([ic.lat, ic.lng], {
        draggable: true, keyboard: false, title: (ICONS[ic.type] || ICONS.heart).label.slice(2),
        icon: L.divIcon({ className: 'lm-marker' + (selIcon === ic.id ? ' sel' : ''), html: iconSvg(ic.type, iconFill(ic)), iconSize: [px, px], iconAnchor: [(a[0] + 0.5) * px, (0.5 - a[1]) * px] }),
      });
      m.on('dragend', () => { const p = m.getLatLng(); ic.lat = p.lat; ic.lng = p.lng; selIcon = ic.id; renderIcons(); changed(); });
      m.on('click', () => { selIcon = ic.id; renderIcons(); });
      m.addTo(iconLayer);
    });
    // list
    const list = $('iconList');
    list.innerHTML = '';
    st.icons.forEach((ic, i) => {
      const row = document.createElement('div');
      row.className = 'icon-row' + (selIcon === ic.id ? ' sel' : '');
      row.innerHTML =
        iconSvg(ic.type, iconFill(ic)) +
        `<select aria-label="icon shape">${Object.entries(ICONS).map(([k2, v]) => `<option value="${k2}" ${k2 === ic.type ? 'selected' : ''}>${v.label}</option>`).join('')}</select>` +
        `<span class="sz"><input type="number" min="3" max="200" step="1" value="${ic.size}" aria-label="icon size in mm" title="Icon size (mm)"></span>` +
        `<select aria-label="how the icon is made">${iconModeOptions(ic)}</select>` +
        `<button type="button" class="del" title="Remove icon" aria-label="remove icon">✕</button>`;
      const [typeSel, modeSel] = row.querySelectorAll('select');
      const sizeIn = row.querySelector('input');
      typeSel.onchange = () => { ic.type = typeSel.value; renderIcons(); changed(); };
      sizeIn.onchange = () => { ic.size = Math.max(3, Math.min(200, +sizeIn.value || 12)); renderIcons(); changed(); };
      modeSel.onchange = () => { ic.mode = /^\d+$/.test(modeSel.value) ? +modeSel.value : modeSel.value; renderIcons(); changed(); };
      row.querySelector('.del').onclick = () => { st.icons.splice(i, 1); renderIcons(); changed(); };
      list.appendChild(row);
    });
  }
  function setPlacing(on) {
    placing = on;
    $('addIcon').classList.toggle('placing', on);
    $('addIcon').textContent = on ? 'Click the map to place it… (Esc to cancel)' : '＋ Add icon';
    $('mapWrap').classList.toggle('placing', on);
  }
  $('addIcon').addEventListener('click', () => {
    if (placing) return setPlacing(false);
    showTab('map');
    setPlacing(true);
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && placing) setPlacing(false); });
  map.on('click', (e) => {
    if (!placing) return;
    setPlacing(false);
    const last = st.icons[st.icons.length - 1];
    const ic = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      lat: e.latlng.lat, lng: e.latlng.lng,
      type: last ? last.type : 'heart',
      size: last ? last.size : Math.round(Math.max(8, Math.min(st.W, st.H) * 0.05)),
      mode: st.layers > 1 ? 'raised' : 'engrave',
    };
    st.icons.push(ic);
    selIcon = ic.id;
    renderIcons();
    changed();
  });
  map.on('zoomend', renderIcons);

  // ---------------- build pipeline ----------------
  function settingsForBuild() {
    const [bw, bh] = st.bed.split('x').map(Number);
    return {
      W: st.W, H: st.H, shape: st.shape, border: st.border, layers: st.layers, thickness: st.thickness,
      widthScale: st.widthScale, minDetail: st.minDetail, guides: st.guides,
      style: st.style, materials: st.materials.slice(0, st.layers), minStrip: st.minStrip, looseMin: st.looseMin,
      label: resolvedLabel(raw && raw.center),
      pins: { on: st.pins, d: 3 }, bed: { w: Math.max(bw, bh), h: Math.min(bw, bh) },
      cats: JSON.parse(JSON.stringify(st.cats)),
      depth: Object.assign({}, st.depth),
    };
  }
  function bboxSame(a, b) {
    if (!a || !b) return false;
    const tol = Math.max(Math.abs(a.n - a.s), Math.abs(a.e - a.w)) * 0.002;
    return ['n', 's', 'e', 'w'].every((k) => Math.abs(a[k] - b[k]) < tol);
  }
  const needDepth = () => st.style !== 'lattice' && st.cats.water.on && isDepth(st.cats.water.mode) && st.layers >= 3;
  function needsFetch() {
    if (needsOverpass()) return true;
    return needDepth() && !raw.elev;
  }
  function needsOverpass() {
    if (!raw) return true;
    if (Math.abs(raw.W / raw.H - st.W / st.H) > 1e-3) return true;
    if (!bboxSame(raw.bbox, frameBBox())) return true;
    return CATS.some((c) => st.cats[c.key].on && !raw.cats.has(c.key));
  }
  function markStale() {
    const stale = needsFetch();
    $('genBtn').textContent = raw && stale ? 'Download this area & rebuild' : result ? 'Rebuild preview' : 'Build preview';
    $('genBtn').classList.toggle('stale', stale && !!raw);
  }
  let timer = null;
  function changed(refetchHint) {
    save(); drawFrame(); markStale();
    if (typeof refetchHint === 'boolean' && refetchHint) renderIcons();
    if (raw && !needsFetch() && !refetchHint) {
      clearTimeout(timer);
      timer = setTimeout(() => run(false), 350);
    } else if (result) {
      setStatus('Settings changed — press the button to download this area and rebuild.');
    }
  }
  const setStatus = (msg, err) => { const s = $('status'); s.textContent = msg || ''; s.classList.toggle('err', !!err); };
  const nextFrame = () => new Promise((r) => setTimeout(r, 16));

  let busy = false;
  async function run(allowFetch) {
    if (busy) return;
    busy = true;
    $('genBtn').disabled = true;
    try {
      if (needsFetch() && !allowFetch) return;
      if (needsOverpass()) {
        if (!$('mapWrap').classList.contains('on')) { showTab('map'); await nextFrame(); }
        const a = areaInfo();
        if (a.km2 > 120 && !confirm(`That's a big area (${a.km2.toFixed(0)} km²). Downloading may take a long time or fail, and streets will be extremely fine at this size. Continue?`)) return;
        if (st.cats.buildings.on && a.km2 > 8 && !confirm('Buildings are switched on for a large area — this can be a huge download. Continue?')) return;
        const cats = new Set(CATS.filter((c) => st.cats[c.key].on).map((c) => c.key));
        const onCats = {}; cats.forEach((k) => (onCats[k] = true));
        const bbox = a.b;
        const json = await LMOsm.fetchOverpass(LMOsm.buildQuery(bbox, onCats), setStatus);
        raw = { json, bbox, cats, W: st.W, H: st.H, center: a.center, areaText: `${a.wKm} × ${a.hKm} km (scale ≈ 1:${a.scale.toLocaleString()})` };
      }
      if (needDepth() && !raw.elev) {
        try { raw.elev = await LMBathy.fetchElevation(raw.bbox, setStatus); }
        catch (e) { console.warn(e); setStatus('Could not download water-depth data; water will be cut as one level.'); }
      }
      const s = settingsForBuild();
      setStatus('Reading map data…'); await nextFrame();
      const proj = LMOsm.makeProjection(raw.bbox, s.W, s.H);
      const data = LMOsm.parse(raw.json, proj, s.W, s.H);
      if (needDepth() && raw.elev) {
        const key = s.W + 'x' + s.H;
        if (!raw.grid || raw.gridKey !== key) { raw.grid = LMBathy.sampleGrid(raw.elev, raw.bbox, s.W, s.H, Math.max(s.W, s.H) / 450); raw.gridKey = key; }
        data.depthGrid = raw.grid;
      }
      s.icons = st.icons.map((ic) => { const [x, y] = proj(ic.lng, ic.lat); return { type: ic.type, size: ic.size, mode: ic.mode, lat: ic.lat, lng: ic.lng, x, y }; });
      const t0 = performance.now();
      result = LMBuild.buildLayers(data, s, setStatus);
      built = s;
      setStatus(`Preview ready (${((performance.now() - t0) / 1000).toFixed(1)} s).`);
      showStats();
      renderDepthOpts();
      $('dlBtn').disabled = false;
      $('previewTab').disabled = false;
      if (previewMode !== 'stack' && previewMode > result.layers.length) previewMode = 'stack';
      renderPreview();
      showTab('preview');
    } catch (err) {
      console.error(err);
      setStatus(err.message || String(err), true);
    } finally {
      busy = false;
      $('genBtn').disabled = false;
      markStale();
    }
  }
  $('genBtn').addEventListener('click', () => run(true));

  function showStats() {
    const N = result.layers.length;
    const lines = result.layers.map((l) => {
      const ops = [l.engrave.length ? 'engrave' : '', l.score.length ? 'score' : '', 'cut'].filter(Boolean).join(' + ');
      return `Layer ${l.n}: ${l.pieces} piece${l.pieces === 1 ? '' : 's'} · ${ops}`;
    });
    const total = (built.thickness * N).toFixed(1);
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
    result.layers.forEach((l) => mk(`Layer ${l.n} file${l.n === 1 ? ' (bottom)' : l.n === result.layers.length ? ' (top)' : ''}`, l.n));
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
        $('legend').innerHTML = `Drag to orbit, scroll to zoom, right-drag to pan. ${built.W.toFixed(0)} × ${built.H.toFixed(0)} × ${(built.thickness * result.layers.length).toFixed(1)} mm.`;
      } catch (e) {
        console.error(e);
        $('legend').textContent = '3D view is not available in this browser (WebGL is turned off or unsupported).';
      }
      return;
    }
    if (previewMode === 'stack') {
      box.innerHTML = LMExport.previewSVG(result, built);
      $('legend').innerHTML = `What the glued-up map will look like${built.style === 'lattice' ? '' : ' (darker = deeper layer)'}. ${built.W.toFixed(0)} × ${built.H.toFixed(0)} mm.`;
    } else {
      const l = result.layers.find((x) => x.n === previewMode);
      box.innerHTML = LMExport.laserViewSVG(l, built);
      $('legend').innerHTML = `<span><i style="background:#ff0000"></i>Cut through (red)</span>` +
        (l.score.length ? `<span><i style="background:#0000ff"></i>Score guide (blue)</span>` : '') +
        (l.engrave.length ? `<span><i style="background:#111;height:9px"></i>Raster engrave (black)</span>` : '') +
        `<span>${l.pieces} piece${l.pieces === 1 ? '' : 's'}</span>`;
    }
  }

  $('explode').addEventListener('input', () => { $('explodeOut').textContent = $('explode').value + ' mm'; viewer && viewer.setExplode(+$('explode').value); });
  $('view3dReset').addEventListener('click', () => viewer && viewer.resetView());
  $('view3dTop').addEventListener('click', () => viewer && viewer.topView());
  $('view3dShot').addEventListener('click', () => {
    if (!viewer) return;
    const a = document.createElement('a');
    a.href = viewer.screenshot();
    a.download = `lasermap-3d-${(place || 'map').toLowerCase().replace(/[^\w]+/g, '-')}.png`;
    a.click();
  });

  // ---------------- download ----------------
  $('dlBtn').addEventListener('click', async () => {
    if (!result) return;
    $('dlBtn').disabled = true;
    try {
      const nm = (place || `map ${raw.center[0].toFixed(3)} ${raw.center[1].toFixed(3)}`);
      const slug = 'lasermap-' + nm.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').slice(0, 40) + `-${built.layers}L`;
      const meta = {
        place: nm, slug, date: new Date().toISOString().slice(0, 10),
        areaText: raw.areaText, center: `${raw.center[0].toFixed(5)}, ${raw.center[1].toFixed(5)}`,
        bbox: raw.bbox,
      };
      const blob = await LMExport.buildZip(result, built, meta, setStatus);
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

  // ---------------- init ----------------
  syncSizeInputs();
  renderLayerUI();
  ovCenter = areaInfo().center;
  renderLabelUI();
  drawFrame();
  renderIcons();
})();
