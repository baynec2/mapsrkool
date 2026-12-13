// Films for the landing page, made by the real map maker.
//
//   node tools/films/film.mjs <name> <wide|tall> [frames|still] [only=0,120,239]
//
// Needs the site running locally (vercel dev on :3000) and Chrome started with
// --remote-debugging-port=9333 (run.sh does both checks). Each film in films.json is
// a design (map maker settings + map position) and a camera path. The design is built
// in the map maker exactly as a customer would build it; then its 3D view is taken
// over: a table, studio light and a moving camera, rendered frame by frame to JPEGs
// in tools/films/out/<name>-<wide|tall>/.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const [name, shape = 'wide', what = 'frames', onlyArg] = process.argv.slice(2);
const FILMS = JSON.parse(fs.readFileSync(path.join(HERE, 'films.json'), 'utf8'));
const film = FILMS.films[name];
if (!film) { console.error('No film called', name, '— have:', Object.keys(FILMS.films).join(', ')); process.exit(1); }
const size = shape === 'tall' ? [720, 1280] : shape === 'top' ? [1200, 1200] : [1920, 1080];
const cam = film.camera[shape] || film.camera.wide;
const out = path.join(HERE, 'out', `${name}-${shape}`);
fs.mkdirSync(out, { recursive: true });

const list = await (await fetch('http://127.0.0.1:9333/json')).json();
const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
let id = 0; const pend = {}; const errs = [];
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; }
  if (d.method === 'Page.javascriptDialogOpening') { console.log('  dialog:', d.params.message.slice(0, 200)); ws.send(JSON.stringify({ id: 999999, method: 'Page.handleJavaScriptDialog', params: { accept: true } })); }
  if (d.method === 'Runtime.exceptionThrown') errs.push((d.params.exceptionDetails.exception || {}).description || d.params.exceptionDetails.text);
};
await new Promise((r) => (ws.onopen = r));
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 600));
  return r.result.result.value;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
await send('Runtime.enable'); await send('Page.enable');

// The map maker's area depends on the window size, so it's the same for every film.
await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1280, deviceScaleFactor: 1, mobile: false });
const settings = Object.assign({}, FILMS.base, film.settings, { view: film.view });
// "on": the map features shown; "modes": any treatment that differs from the map maker's default
if (film.on) {
  const { createRequire } = await import('module');
  const require = createRequire(import.meta.url);
  globalThis.window = globalThis;
  for (const f of ['vendor/clipper.js', 'js/geom.js', 'js/build.js']) require(path.join(HERE, '..', '..', f));
  const D = globalThis.LMBuild.defaultModes(settings.layers, settings.style);
  settings.cats = Object.fromEntries(Object.keys(globalThis.LMBuild.DEFAULT_CATS).map((k) => [k, { on: film.on.includes(k), mode: (film.modes || {})[k] ?? D[k], shade: false }]));
}
await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { if (location.port === '3000') localStorage.setItem('lasermaps.settings.v1', ${JSON.stringify(JSON.stringify(settings))}); } catch (e) {}` });
await send('Page.navigate', { url: 'http://localhost:3000/app' });
for (let i = 0; i < 60; i++) { await wait(500); if (await ev(`!!document.getElementById('genBtn') && typeof THREE !== 'undefined'`)) break; }
await wait(1500);

// Catch the 3D view's renderer, scene, camera and controls as the map maker makes them.
await ev(`(() => {
  const wrap = (n, k) => { const C = THREE[n]; THREE[n] = class extends C { constructor(...a) { super(...a); window[k] = this; } }; };
  wrap('PerspectiveCamera', '__cam'); wrap('OrbitControls', '__ctl'); wrap('Scene', '__scene'); wrap('WebGLRenderer', '__rend');
  return true; })()`);

// Keep the settings the map maker builds with: they hold each icon's place on the piece in mm.
await ev(`(() => { const b = LMBuild.buildLayers; LMBuild.buildLayers = (d, s, cb) => { window.__built = s; return (window.__result = b(d, s, cb)); }; return true; })()`);

const t0 = Date.now();
await ev(`document.getElementById('genBtn').click()`);
let ok = false;
for (let i = 0; i < 600; i++) {
  await wait(1000);
  const s = await ev(`(() => { const c = document.querySelectorAll('#layerChips button, #layerChips .part-chip').length; const busy = [...document.querySelectorAll('.busy')].some((b) => !b.hidden && b.offsetParent); return c > 0 && !busy; })()`);
  if (s) { ok = true; break; }
  if (i % 10 === 9) console.log('  …', await ev(`(document.getElementById('status') || {}).textContent || ''`));
}
const area = await ev(`document.getElementById('areaReadout').innerText.replace(/\\n/g, ' ')`);
const status = await ev(`(document.getElementById('status') || {}).textContent || ''`);
console.log(name, 'built in', ((Date.now() - t0) / 1000).toFixed(1) + 's |', area, '|', status);
if (!ok) { console.error('build did not finish', errs); process.exit(1); }
const notes = await ev(`['depthOpts', 'topoOpts'].map((k) => { const e = document.getElementById(k); return e && e.innerText ? k + ': ' + e.innerText.replace(/\\s+/g, ' ').slice(0, 300) : ''; }).filter(Boolean).join(' | ')`);
if (notes) console.log('  ', notes);

// open the 3D view (a 3D print shows it by itself)
await ev(`(() => { const b = [...document.querySelectorAll('#layerChips button')].find((x) => x.textContent === '3D view'); if (b) b.click(); return true; })()`);
for (let i = 0; i < 120; i++) { await wait(500); if (await ev(`typeof __rend !== 'undefined' && /Drag to orbit/.test(document.getElementById('legend').textContent)`)) break; }
await wait(800);

const look = Object.assign({}, FILMS.look, film.look || {});
const ready = await ev(`(async () => {
  const [w, h] = ${JSON.stringify(size)}, L = ${JSON.stringify(look)};
  const box = document.getElementById('view3dCanvas');
  Object.assign(box.style, { position: 'fixed', left: '0', top: '0', width: w + 'px', height: h + 'px', zIndex: 9999 });
  await new Promise((r) => setTimeout(r, 300));
  __ctl.enabled = false; __ctl.enableDamping = false; __ctl.update = () => false;
  __rend.setPixelRatio(1); __rend.setSize(w, h, false); __cam.aspect = w / h;
  __rend.toneMapping = THREE.ACESFilmicToneMapping; __rend.toneMappingExposure = L.exposure;
  __rend.shadowMap.type = THREE.PCFSoftShadowMap;

  // size of the piece
  const bb = new THREE.Box3();
  __scene.traverse((o) => { if (o.isMesh && !(o.material && o.material.isShadowMaterial) && o.geometry && o.geometry.type !== 'PlaneGeometry') bb.expandByObject(o); });
  const R = Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z);
  window.__R = R; window.__top = bb.max.y;

  // the table: a soft linen in deep navy, lit in a pool under the piece and falling off to the room
  const c = document.createElement('canvas'); c.width = c.height = 4096; const g = c.getContext('2d');
  g.fillStyle = L.table; g.fillRect(0, 0, 4096, 4096);
  const img = g.getImageData(0, 0, 4096, 4096), d = img.data;
  for (let y = 0; y < 4096; y++) for (let x = 0; x < 4096; x++) {
    const i = (y * 4096 + x) * 4;
    const weave = ((x >> 1) + (y >> 1)) % 2 ? 1 : -1; // fine weave
    const n = (Math.random() - 0.5) * L.grain + weave * L.weave;
    d[i] += n; d[i + 1] += n; d[i + 2] += n * 1.1;
  }
  g.putImageData(img, 0, 0);
  const pool = g.createRadialGradient(2048, 2048, 0, 2048, 2048, 2048);
  const k = 7 / L.tableSize; // the pool keeps the same size whatever the table's size
  pool.addColorStop(0, 'rgba(255,232,200,' + L.pool + ')'); pool.addColorStop(0.2 * k, 'rgba(255,232,200,' + (L.pool * 0.45) + ')');
  pool.addColorStop(0.38 * k, 'rgba(4,10,18,0)'); pool.addColorStop(0.75 * k, 'rgba(4,10,18,0.88)'); pool.addColorStop(1, 'rgba(4,10,18,1)');
  g.fillStyle = pool; g.fillRect(0, 0, 4096, 4096);
  const tex = new THREE.CanvasTexture(c); tex.encoding = THREE.sRGBEncoding; tex.anisotropy = __rend.capabilities.getMaxAnisotropy();
  const table = new THREE.Mesh(new THREE.PlaneGeometry(R * L.tableSize, R * L.tableSize), new THREE.MeshStandardMaterial({ map: tex, color: new THREE.Color(L.tableTint), roughness: 0.96, metalness: 0 }));
  table.rotation.x = -Math.PI / 2; table.position.y = -0.05; table.receiveShadow = true;
  __scene.add(table);
  __scene.traverse((o) => { if (o.isMesh && o.material && o.material.isShadowMaterial) o.material.opacity = L.shadow; });
  __scene.background = new THREE.Color(L.room);

  // light: a warm low key from the window side, a cool fill from the room
  __scene.traverse((x) => {
    if (x.isHemisphereLight) { x.color.set('#fff1de'); x.groundColor.set('#1d2a3a'); x.intensity = L.hemi; }
    if (x.isDirectionalLight) {
      const el = L.sunEl * Math.PI / 180, az = L.sunAz * Math.PI / 180, D = R * 3;
      x.position.set(Math.cos(el) * Math.sin(az) * D, Math.sin(el) * D, Math.cos(el) * Math.cos(az) * D);
      x.target.position.set(0, 0, 0); x.target.updateMatrixWorld();
      x.color.set('#ffe4c2'); x.intensity = L.sun;
      x.shadow.mapSize.set(8192, 8192); if (x.shadow.map) { x.shadow.map.dispose(); x.shadow.map = null; }
      const sc = x.shadow.camera; sc.left = sc.bottom = -R * 1.2; sc.right = sc.top = R * 1.2; sc.near = R * 0.5; sc.far = R * 6; sc.updateProjectionMatrix();
      x.shadow.bias = -0.0002; x.shadow.normalBias = R / 1500; x.shadow.radius = 3;
    }
  });
  const rim = new THREE.DirectionalLight('#bcd2ff', L.rim); rim.position.set(R * 1.5, R * 0.8, -R * 2); __scene.add(rim);

  // Icons with a "color" are shown as a painted piece so they stand out from the wood: on a
  // lattice the raised icon is part of the top layer, so it is painted in place; elsewhere a
  // separately cut piece is glued onto whatever surface is under it. The first icon's place
  // is kept (window.__icon) for the camera to start on.
  __scene.updateMatrixWorld(true);
  const G = LMGeom, S = G.SCALE, ICONS = ${JSON.stringify(film.settings.icons || [])};
  const layers = []; __scene.traverse((o) => { if (o.isMesh && /^Layer \\d+$/.test(o.name)) layers.push(o); });
  layers.sort((a, b) => +a.name.slice(6) - +b.name.slice(6));
  const B = window.__built || {}; // not set for a 3D print, which has its own builder
  const t = (B.thickness || 3);
  (B.icons || []).forEach((ic, i) => {
    const want = ICONS[i] || {};
    // the highest layer under the icon's middle
    const top = layers[layers.length - 1];
    const p = top.parent.localToWorld(new THREE.Vector3(ic.x, ic.y, 0));
    const ray = new THREE.Raycaster(new THREE.Vector3(p.x, 1e5, p.z), new THREE.Vector3(0, -1, 0));
    const hit = ray.intersectObjects(layers, false)[0];
    const host = hit ? hit.object : layers[0];
    const lattice = B.style === 'lattice' && want.mode === 'raised';
    const piece = lattice ? top : host;
    const surf = piece.parent.localToWorld(new THREE.Vector3(ic.x, ic.y, t));
    if (i === 0) window.__icon = [surf.x, surf.y, surf.z];
    if (!want.color) return;
    const rings = LMIcons.iconRings(ic.type, ic.size, ic.x, ic.y, ic).map(G.toC);
    const geom = G.offset(G.unionEvenOdd(rings), lattice ? 0.08 : 0, 'round');
    const v = (q) => new THREE.Vector2(q.X / S, q.Y / S);
    const shapes = G.components(G.clean(geom, 0.03)).map((c) => { const sh = new THREE.Shape(c.outer.map(v)); for (const h of c.holes) sh.holes.push(new THREE.Path(h.map(v))); return sh; });
    const below = lattice ? (layers.length - 2) * t : 0; // on a lattice the icon is solid down to the base board
    const depth = lattice ? below + t + 0.25 : 2;
    const geo = new THREE.ExtrudeGeometry(shapes, { depth, bevelEnabled: false, curveSegments: 6 });
    const col = new THREE.Color(want.color);
    const m = new THREE.Mesh(geo, [new THREE.MeshStandardMaterial({ color: col, roughness: 0.6, metalness: 0 }), new THREE.MeshStandardMaterial({ color: col.clone().multiplyScalar(0.8), roughness: 0.7, metalness: 0 })]);
    m.position.z = lattice ? -below - 0.1 : t; m.castShadow = m.receiveShadow = true; m.name = 'Painted icon';
    piece.parent.add(m);
  });

  // "paint": map features painted a colour on the base board, e.g. { "water": "#1e2b45" }
  const PAINT = ${JSON.stringify(film.paint || {})};
  for (const [cat, color] of Object.entries(PAINT)) {
    const g0 = ((window.__result || {}).geom || {})[cat];
    if (!g0 || !g0.length) continue;
    // painted on each layer where that layer is the one you see from above
    const v = (q) => new THREE.Vector2(q.X / S, q.Y / S);
    window.__result.layers.forEach((l, i) => {
      if (!layers[i] || !l.visible || !l.visible.length) return;
      const g1 = G.intersect(G.intersect(g0, l.visible), window.__result.inner || window.__result.frame);
      if (!g1.length) return;
      const shapes = G.components(G.clean(g1, 0.03)).map((c) => { const sh = new THREE.Shape(c.outer.map(v)); for (const h of c.holes) sh.holes.push(new THREE.Path(h.map(v))); return sh; });
      const m = new THREE.Mesh(new THREE.ShapeGeometry(shapes, 4), new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
      m.position.z = t + 0.04; m.receiveShadow = true; m.name = 'Painted ' + cat;
      layers[i].parent.add(m);
    });
  }
  // each layer's board group and its resting height, for "explode"
  window.__stack = layers.map((m) => ({ g: m.parent, z: m.parent.position.z }));
  return R;
})()`);
console.log('piece size', ready.toFixed(0), 'mm');
console.log('  icons:', JSON.stringify(await ev(`((window.__built || {}).icons || []).map((i) => [i.type, +i.x.toFixed(1), +i.y.toFixed(1), i.size, i.mode])`)), 'camera starts at', JSON.stringify(await ev(`(window.__icon || []).map((v) => +v.toFixed(1))`)));

// Camera: spherical coordinates around a target, all in units of the piece's size,
// eased in and out along the path (keyframes at even times).
await ev(`window.frame = (k, path) => {
  const R = window.__R;
  const n = path.length - 1, seg = Math.min(n - 1, Math.floor(k * n)), u = k * n - seg;
  const ease = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  const t = n === 1 ? ease(k) : (seg === 0 ? ease(Math.min(1, u)) : ease(Math.min(1, u)));
  const a = path[seg], b = path[seg + 1];
  const L = (x, y) => x + (y - x) * t;
  const dist = Math.exp(L(Math.log(a.dist), Math.log(b.dist))) * R;
  const el = L(a.el, b.el) * Math.PI / 180, az = L(a.az, b.az) * Math.PI / 180;
  // a target is [x, y, z] in units of the piece's size from its middle, or "icon": the first icon
  const at = (q) => q === 'icon' && window.__icon ? window.__icon : [q[0] * R, q[1] * R + (window.__top || 0) * 0.5, q[2] * R];
  const ta = at(a.t), tb = at(b.t), tg = [L(ta[0], tb[0]), L(ta[1], tb[1]), L(ta[2], tb[2])];
  // "explode": [mm between layers at the start, share of the film it takes to settle]
  const X = ${JSON.stringify(film.explode || null)};
  if (X && window.__stack) {
    const gap = X[0] * (1 - ease(Math.min(1, k / X[1])));
    window.__stack.forEach((L, i) => { L.g.position.z = L.z + i * gap; });
  }
  __cam.position.set(tg[0] + dist * Math.cos(el) * Math.sin(az), tg[1] + dist * Math.sin(el), tg[2] + dist * Math.cos(el) * Math.cos(az));
  __cam.fov = L(a.fov, b.fov); __cam.near = Math.max(0.5, dist / 60); __cam.far = R * 40; __cam.updateProjectionMatrix();
  __cam.lookAt(tg[0], tg[1], tg[2]);
  __rend.render(__scene, __cam);
  return __rend.domElement.toDataURL('image/jpeg', 0.94);
}; true`);

const N = what === 'still' ? 1 : (film.frames || FILMS.frames);
const idx = what === 'still' ? [cam.length > 1 ? 1 : 0].map(() => 1) : onlyArg ? onlyArg.split(',').map(Number) : [...Array(N).keys()];
const t1 = Date.now();
for (const i of idx) {
  const k = what === 'still' ? 1 : i / (N - 1);
  const url = await ev(`frame(${k}, ${JSON.stringify(cam)})`);
  fs.writeFileSync(path.join(out, `f${String(what === 'still' ? 9999 : i).padStart(4, '0')}.jpg`), Buffer.from(url.split(',')[1], 'base64'));
}
console.log(name, shape, idx.length, 'frames in', ((Date.now() - t1) / 1000).toFixed(1) + 's', errs.length ? errs : '');
process.exit(0);
