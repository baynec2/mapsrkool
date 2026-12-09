/*
 * bathy.js — water depth (bathymetry) for depth-band layers.
 *
 * Elevation source: the public "Terrarium" terrain tiles on AWS (no key, CORS
 * enabled). Elevation in metres = R*256 + G + B/256 − 32768; negative values
 * below sea level include sea-floor depth (GEBCO/ETOPO worldwide, NOAA survey
 * data along many coasts).
 *
 * Lake beds and high-resolution coasts: NOAA NCEI's DEM Global Mosaic (ArcGIS
 * ImageServer, no key, CORS enabled). It merges the Great Lakes bathymetry, the
 * 1/9 arc-second CUDEM coastal models (which include many US lakes) and global
 * ocean grids. It is fetched as one raw float32 image in Web Mercator.
 *
 * Pipeline: fetch → sample a grid over the finished piece (mm, y up) → depth
 * below each water body's own surface → smooth → marching-squares contours at
 * each threshold → polygons. The same contouring turns land elevation into the
 * layers of the topographic style.
 */
(function (root) {
  'use strict';
  const G = root.LMGeom;
  const TILE_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
  const WORLD = 40075016.68557849; // Web-Mercator world width (m)
  const HALF = WORLD / 2;

  // ---------- tile fetching (browser) ----------
  async function loadTile(z, x, y) {
    const n = 1 << z;
    const xx = ((x % n) + n) % n;
    if (y < 0 || y >= n) return null;
    const res = await fetch(TILE_URL.replace('{z}', z).replace('{x}', xx).replace('{y}', y));
    if (!res.ok) throw new Error('elevation tile HTTP ' + res.status);
    const bmp = await createImageBitmap(await res.blob());
    const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(256, 256) : Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0);
    const px = ctx.getImageData(0, 0, 256, 256).data;
    const out = new Float32Array(256 * 256);
    for (let i = 0; i < out.length; i++) out[i] = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768;
    return out;
  }

  /** Download elevation covering bbox {s,w,n,e}. Returns a mosaic in global pixel space. */
  async function fetchElevation(b, onStatus) {
    const mx0 = root.LMOsm.mercX(b.w), mx1 = root.LMOsm.mercX(b.e);
    const wM = Math.abs(mx1 - mx0);
    // aim for ≥ ~600 source pixels across the map; the data's real resolution is often coarser
    let z = Math.ceil(Math.log2((600 * WORLD) / (256 * wM)));
    z = Math.max(1, Math.min(15, z));
    const tileOf = (lon, lat) => {
      const n = 1 << z;
      const x = ((lon + 180) / 360) * n;
      const lr = (lat * Math.PI) / 180;
      const y = ((1 - Math.log(Math.tan(lr) + 1 / Math.cos(lr)) / Math.PI) / 2) * n;
      return [x, y];
    };
    let [tx0, ty0] = tileOf(b.w, b.n), [tx1, ty1] = tileOf(b.e, b.s);
    tx0 = Math.floor(tx0) - 0; ty0 = Math.floor(ty0); tx1 = Math.floor(tx1); ty1 = Math.floor(ty1);
    while ((tx1 - tx0 + 1) * (ty1 - ty0 + 1) > 36 && z > 1) { // keep the download small
      z--; tx0 = tx0 >> 1; ty0 = ty0 >> 1; tx1 = tx1 >> 1; ty1 = ty1 >> 1;
    }
    const cols = tx1 - tx0 + 1, rows = ty1 - ty0 + 1;
    const W = cols * 256, H = rows * 256;
    const data = new Float32Array(W * H);
    let done = 0;
    const jobs = [];
    for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
      jobs.push((async () => {
        const t = await loadTile(z, tx, ty);
        done++;
        onStatus && onStatus(`Downloading elevation data… ${done}/${cols * rows}`);
        if (!t) return;
        const ox = (tx - tx0) * 256, oy = (ty - ty0) * 256;
        for (let r = 0; r < 256; r++) data.set(t.subarray(r * 256, r * 256 + 256), (oy + r) * W + ox);
      })());
    }
    await Promise.all(jobs);
    return { z, px0: tx0 * 256, py0: ty0 * 256, W, H, data };
  }

  // ---------- NOAA NCEI bed elevation ----------
  const NOAA_URL = 'https://gis.ngdc.noaa.gov/arcgis/rest/services/DEM_mosaics/DEM_global_mosaic/ImageServer/exportImage';
  /** Bed/ground elevation (m) over bbox {s,w,n,e} from NOAA, as one Web-Mercator raster. */
  async function fetchBed(b, onStatus) {
    const O = root.LMOsm;
    const mx0 = O.mercX(b.w), mx1 = O.mercX(b.e), my0 = O.mercY(b.s), my1 = O.mercY(b.n);
    const L = 900, asp = (mx1 - mx0) / (my1 - my0);
    const W = Math.max(16, Math.round(asp >= 1 ? L : L * asp)), H = Math.max(16, Math.round(asp >= 1 ? L / asp : L));
    const q = new URLSearchParams({
      f: 'image', bbox: [mx0, my0, mx1, my1].map((v) => v.toFixed(2)).join(','), bboxSR: '3857', imageSR: '3857',
      size: W + ',' + H, format: 'bsq', pixelType: 'F32', interpolation: 'RSP_BilinearInterpolation',
    });
    onStatus && onStatus('Downloading lake and sea-floor depth (NOAA)…');
    const res = await fetch(NOAA_URL + '?' + q);
    if (!res.ok) throw new Error('NOAA depth data HTTP ' + res.status);
    const buf = await res.arrayBuffer();
    // raw little-endian float32 rows (top row first), then a 1-bit validity mask
    if (buf.byteLength < W * H * 4) throw new Error('NOAA depth data: unexpected reply');
    const dv = new DataView(buf), data = new Float32Array(W * H);
    for (let i = 0; i < data.length; i++) {
      const x = dv.getFloat32(i * 4, true);
      data[i] = Number.isFinite(x) && Math.abs(x) < 12000 ? x : NaN;
    }
    return { kind: 'merc', mx0, mx1, my0, my1, W, H, data, src: 'noaa' };
  }

  // ---------- sampling ----------
  function sampleAt(e, mx, my) {
    if (e.kind === 'merc') {
      return bilinear(e, ((mx - e.mx0) / (e.mx1 - e.mx0)) * e.W - 0.5, ((e.my1 - my) / (e.my1 - e.my0)) * e.H - 0.5);
    }
    const scale = (256 * (1 << e.z)) / WORLD; // Terrarium tile mosaic
    return bilinear(e, (mx + HALF) * scale - e.px0 - 0.5, (HALF - my) * scale - e.py0 - 0.5);
  }
  /**
   * Sample elevation on a regular grid over the finished piece (mm, y up).
   * `fallback` (optional) fills points the first source has no value for.
   */
  function sampleGrid(elev, b, Wmm, Hmm, cellMm, fallback) {
    const mx0 = root.LMOsm.mercX(b.w), mx1 = root.LMOsm.mercX(b.e);
    const my0 = root.LMOsm.mercY(b.s), my1 = root.LMOsm.mercY(b.n);
    const nx = Math.max(2, Math.round(Wmm / cellMm) + 1), ny = Math.max(2, Math.round(Hmm / cellMm) + 1);
    const cx = Wmm / (nx - 1), cy = Hmm / (ny - 1);
    const v = new Float32Array(nx * ny);
    let missing = 0;
    for (let j = 0; j < ny; j++) {
      const my = my0 + ((my1 - my0) * j) / (ny - 1);
      for (let i = 0; i < nx; i++) {
        const mx = mx0 + ((mx1 - mx0) * i) / (nx - 1);
        let z = sampleAt(elev, mx, my);
        if (!Number.isFinite(z) && fallback) z = sampleAt(fallback, mx, my);
        if (!Number.isFinite(z)) { z = 0; missing++; }
        v[j * nx + i] = z;
      }
    }
    return { nx, ny, cx, cy, v, src: elev.src || 'terrarium', missing };
  }
  /** Bilinear interpolation that ignores missing (NaN) neighbours. */
  function bilinear(e, x, y) {
    const x0 = Math.max(0, Math.min(e.W - 1, Math.floor(x))), y0 = Math.max(0, Math.min(e.H - 1, Math.floor(y)));
    const x1 = Math.min(e.W - 1, x0 + 1), y1 = Math.min(e.H - 1, y0 + 1);
    const fx = Math.max(0, Math.min(1, x - x0)), fy = Math.max(0, Math.min(1, y - y0));
    const d = e.data;
    const vals = [d[y0 * e.W + x0], d[y0 * e.W + x1], d[y1 * e.W + x0], d[y1 * e.W + x1]];
    const wts = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
    let s = 0, w = 0;
    for (let k = 0; k < 4; k++) if (Number.isFinite(vals[k])) { s += vals[k] * wts[k]; w += wts[k]; }
    return w > 1e-9 ? s / w : NaN;
  }

  /** Separable box blur, `passes` times (≈ Gaussian). */
  function blur(grid, r, passes) {
    if (r < 1) return grid;
    const { nx, ny } = grid;
    let a = Float32Array.from(grid.v), t = new Float32Array(a.length);
    for (let p = 0; p < (passes || 3); p++) {
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        let s = 0, n = 0;
        for (let k = -r; k <= r; k++) { const ii = i + k; if (ii >= 0 && ii < nx) { s += a[j * nx + ii]; n++; } }
        t[j * nx + i] = s / n;
      }
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        let s = 0, n = 0;
        for (let k = -r; k <= r; k++) { const jj = j + k; if (jj >= 0 && jj < ny) { s += t[jj * nx + i]; n++; } }
        a[j * nx + i] = s / n;
      }
    }
    return Object.assign({}, grid, { v: a });
  }

  // ---------- contouring ----------
  /**
   * Polygons (Clipper paths) of the area where grid value < level.
   * Marching squares on a grid padded with "outside" so every contour closes.
   */
  function regionBelow(grid, level) {
    const { nx, ny, cx, cy, v } = grid;
    const PX = nx + 2, PY = ny + 2;
    const val = (i, j) => (i <= 0 || j <= 0 || i >= PX - 1 || j >= PY - 1 ? Infinity : v[(j - 1) * nx + (i - 1)]);
    const inside = (i, j) => val(i, j) < level;
    const pos = (i, j) => [Math.min(Math.max((i - 1) * cx, -cx), (nx) * cx), Math.min(Math.max((j - 1) * cy, -cy), (ny) * cy)];
    // edge ids: horizontal (i,j)-(i+1,j) => j*PX+i ; vertical (i,j)-(i,j+1) => PX*PY + j*PX+i
    const HV = PX * PY;
    const edgePt = (id) => {
      let i, j, i2, j2;
      if (id < HV) { j = Math.floor(id / PX); i = id - j * PX; i2 = i + 1; j2 = j; }
      else { const k = id - HV; j = Math.floor(k / PX); i = k - j * PX; i2 = i; j2 = j + 1; }
      const a = val(i, j), b = val(i2, j2);
      let t;
      if (!isFinite(a)) t = 0; else if (!isFinite(b)) t = 1; else t = (level - a) / (b - a);
      if (!isFinite(t) || t < 0) t = 0.5; if (t > 1) t = 1;
      const p = pos(i, j), q = pos(i2, j2);
      return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
    };
    const adj = new Map();
    const link = (e1, e2) => {
      if (!adj.has(e1)) adj.set(e1, []);
      if (!adj.has(e2)) adj.set(e2, []);
      adj.get(e1).push(e2); adj.get(e2).push(e1);
    };
    for (let j = 0; j < PY - 1; j++) {
      for (let i = 0; i < PX - 1; i++) {
        const a = inside(i, j), b = inside(i + 1, j), c = inside(i + 1, j + 1), d = inside(i, j + 1);
        const idx = (a ? 1 : 0) | (b ? 2 : 0) | (c ? 4 : 0) | (d ? 8 : 0);
        if (idx === 0 || idx === 15) continue;
        const e0 = j * PX + i, e2 = (j + 1) * PX + i, e3 = HV + j * PX + i, e1 = HV + j * PX + i + 1;
        if (idx === 5 || idx === 10) {
          const ctr = (val(i, j) + val(i + 1, j) + val(i + 1, j + 1) + val(i, j + 1)) / 4 < level;
          if ((idx === 5) === ctr) { link(e0, e1); link(e2, e3); } else { link(e0, e3); link(e1, e2); }
          continue;
        }
        const es = [];
        if (a !== b) es.push(e0);
        if (b !== c) es.push(e1);
        if (d !== c) es.push(e2);
        if (a !== d) es.push(e3);
        if (es.length === 2) link(es[0], es[1]);
      }
    }
    const rings = [];
    const seen = new Set();
    for (const start of adj.keys()) {
      if (seen.has(start)) continue;
      const ring = [];
      let prev = -1, cur = start;
      while (cur !== undefined && !seen.has(cur)) {
        seen.add(cur);
        ring.push(edgePt(cur));
        const nb = adj.get(cur);
        const next = nb[0] !== prev ? nb[0] : nb[1];
        prev = cur; cur = next;
      }
      if (ring.length >= 3) rings.push(ring);
    }
    const tol = Math.min(cx, cy) * 0.25;
    const paths = rings.map((r) => G.toC(G.simplify(r.concat([r[0]]), tol).slice(0, -1))).filter((p) => p.length >= 3);
    return paths.length ? G.unionEvenOdd(paths) : [];
  }

  // ---------- grid masks and distances ----------
  /** 1 for every grid node inside `paths` (Clipper paths, even-odd). Nodes sit at (i·cx, j·cy). */
  function maskOf(paths, grid) {
    const { nx, ny, cx, cy } = grid;
    const out = new Uint8Array(nx * ny);
    const rows = Array.from({ length: ny }, () => []);
    const S = G.SCALE;
    for (const p of paths) {
      for (let k = 0; k < p.length; k++) {
        const a = p[k], b = p[(k + 1) % p.length];
        const ay = a.Y / S, by = b.Y / S;
        if (ay === by) continue;
        const lo = Math.min(ay, by), hi = Math.max(ay, by);
        const j0 = Math.max(0, Math.ceil(lo / cy)), j1 = Math.min(ny - 1, Math.floor(hi / cy));
        for (let j = j0; j <= j1; j++) {
          const y = j * cy;
          if (y < lo || y >= hi) continue;
          rows[j].push(a.X / S + ((y - ay) / (by - ay)) * (b.X / S - a.X / S));
        }
      }
    }
    for (let j = 0; j < ny; j++) {
      const xs = rows[j].sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const i0 = Math.max(0, Math.ceil(xs[k] / cx)), i1 = Math.min(nx - 1, Math.floor(xs[k + 1] / cx));
        for (let i = i0; i <= i1; i++) out[j * nx + i] = 1;
      }
    }
    return out;
  }

  /**
   * Two-pass chamfer distance (mm) from every node inside `mask` to the nearest
   * node outside it (the shore). The edge of the grid is not a shore: water
   * running off the map keeps getting deeper. With `carry`, also returns the
   * value carried from the nearest seed (`seed` nodes start at distance 0).
   */
  function chamfer(grid, mask, seed, carry) {
    const { nx, ny, cx, cy } = grid;
    const dg = Math.hypot(cx, cy), INF = 1e12;
    const d = new Float64Array(nx * ny), c = carry ? new Float32Array(nx * ny).fill(NaN) : null;
    for (let k = 0; k < d.length; k++) {
      const s = seed ? seed[k] : !mask[k];
      d[k] = s ? 0 : INF;
      if (c && s) c[k] = carry[k];
    }
    const relax = (k, k2, w) => { if (d[k2] + w < d[k]) { d[k] = d[k2] + w; if (c) c[k] = c[k2]; } };
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      if (!mask[k] || d[k] === 0) continue;
      if (i > 0) relax(k, k - 1, cx);
      if (j > 0) { relax(k, k - nx, cy); if (i > 0) relax(k, k - nx - 1, dg); if (i < nx - 1) relax(k, k - nx + 1, dg); }
    }
    for (let j = ny - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) {
      const k = j * nx + i;
      if (!mask[k] || d[k] === 0) continue;
      if (i < nx - 1) relax(k, k + 1, cx);
      if (j < ny - 1) { relax(k, k + nx, cy); if (i < nx - 1) relax(k, k + nx + 1, dg); if (i > 0) relax(k, k + nx - 1, dg); }
    }
    return { d, c };
  }

  /** Connected pieces (4-neighbour) of a mask: label per node (−1 outside) and node lists. */
  function pieces(grid, mask) {
    const { nx, ny } = grid;
    const lab = new Int32Array(nx * ny).fill(-1);
    const list = [];
    const stack = [];
    for (let k0 = 0; k0 < lab.length; k0++) {
      if (!mask[k0] || lab[k0] >= 0) continue;
      const id = list.length, cells = [];
      lab[k0] = id; stack.push(k0);
      while (stack.length) {
        const k = stack.pop(); cells.push(k);
        const i = k % nx;
        if (i > 0 && mask[k - 1] && lab[k - 1] < 0) { lab[k - 1] = id; stack.push(k - 1); }
        if (i < nx - 1 && mask[k + 1] && lab[k + 1] < 0) { lab[k + 1] = id; stack.push(k + 1); }
        if (k >= nx && mask[k - nx] && lab[k - nx] < 0) { lab[k - nx] = id; stack.push(k - nx); }
        if (k + nx < lab.length && mask[k + nx] && lab[k + nx] < 0) { lab[k + nx] = id; stack.push(k + nx); }
      }
      list.push(cells);
    }
    return { lab, list };
  }

  /**
   * Water depth (m, measured down from each water body's own surface) on the grid.
   *
   * bed: sampled bed/ground elevation. Where a source has surveyed the bottom,
   * the bed drops below the surface; where it hasn't, lakes read as a flat surface.
   * The surface is 0 m for the sea, and for lakes and rivers it is the bed level
   * just inside the shore, carried in from the nearest shore (so a river that
   * falls downstream doesn't read as getting deeper).
   *
   * o.sea:     Clipper paths of the open sea (surface 0 m)
   * o.bodies:  [{ name, maxDepth, paths }] named lakes (maxDepth from Wikidata/OSM, may be null)
   * o.estimate: estimate the bottom of unsurveyed water from its shoreline
   * o.assumed: maximum depth (m) to assume for the largest unsurveyed water with no known depth
   *
   * Returns { grid (v = −depth in water, +1 on land: the shape regionBelow and the printed base expect), lakes: [...] }.
   */
  function depthField(bed, water, o) {
    o = o || {};
    const { nx, ny, cx, cy } = bed;
    const n = nx * ny, c = Math.min(cx, cy);
    const mask = maskOf(water, bed);
    const sea = o.sea && o.sea.length ? maskOf(o.sea, bed) : null;
    const { d: dist } = chamfer(bed, mask);
    // reference surface: bed level a couple of cells in from the shore, clear of land blurring into the samples
    const ring = new Uint8Array(n);
    for (let k = 0; k < n; k++) if (mask[k] && dist[k] >= 1.5 * c && dist[k] < 2.6 * c) ring[k] = 1;
    const { c: ref } = chamfer(bed, mask, ring, bed.v);
    const { lab, list } = pieces(bed, mask);
    const depth = new Float32Array(n);
    const named = (o.bodies || []).map((b) => ({ b, m: maskOf(b.paths, bed) }));
    const lakes = list.map((cells, id) => {
      // the interior, clear of the shore (where land blurs into the samples)
      let inner = cells.filter((k) => dist[k] >= 2.6 * c);
      if (inner.length < 8) inner = cells;
      const vals = inner.map((k) => bed.v[k]).sort((a, b) => a - b);
      // a lake nobody has surveyed is one flat surface: most of its interior shares one level
      const bins = new Map();
      for (const x of vals) { const b = Math.round(x * 2); bins.set(b, (bins.get(b) || 0) + 1); }
      let modeBin = 0, best = -1;
      for (const [b, cnt] of bins) if (cnt > best) { best = cnt; modeBin = b; }
      const mode = modeBin / 2;
      const nearMode = vals.filter((x) => Math.abs(x - mode) <= 1).length / vals.length;
      // the surface can't be above the highest interior level (it would be land bleeding in)
      const cap = vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.98))];
      let isSea = 0;
      for (const k of cells) if (sea && sea[k]) isSea++;
      const seaPiece = isSea > cells.length / 2;
      const flat = !seaPiece && nearMode >= 0.5;
      let maxD = 0, deep = 0, surveyed = 0, distMax = 0;
      for (const k of cells) {
        const r = sea && sea[k] ? 0 : flat ? mode : Math.min(Number.isFinite(ref[k]) ? ref[k] : cap, cap);
        depth[k] = Math.max(0, r - bed.v[k]);
        maxD = Math.max(maxD, depth[k]);
        distMax = Math.max(distMax, dist[k] > 1e11 ? Infinity : dist[k]);
        if (dist[k] >= 2.6 * c) { deep++; if (depth[k] >= 1) surveyed++; }
      }
      // the named lake covering most of this piece
      let body = null, hits = 0;
      for (const { b, m } of named) {
        let hit = 0;
        for (const k of cells) hit += m[k];
        if (hit > hits) { hits = hit; body = b; }
      }
      if (hits < cells.length * 0.2) body = null;
      // narrow water (streams, rivers a cell or two wide) has no interior to judge by: a river
      // running downhill would read as ever deeper water, so it never counts as surveyed
      const measured = !flat && deep >= 8 && deep >= cells.length * 0.1 && maxD >= 2 && surveyed / deep >= 0.25;
      return { id, cells, maxD, distMax, measured, sea: seaPiece, body, area: cells.length * cx * cy };
    });
    // estimate unsurveyed water (GLOBathy-style: deeper with distance from the shore)
    const est = lakes.filter((L) => !L.measured && Number.isFinite(L.distMax) && L.distMax >= 2 * c);
    const refDist = Math.max(0, ...est.filter((L) => !(L.body && L.body.maxDepth)).map((L) => L.distMax));
    for (const L of lakes) {
      L.how = L.measured ? 'surveyed' : 'none';
      if (L.measured || !o.estimate || !est.includes(L)) { if (!L.measured) for (const k of L.cells) depth[k] = 0; continue; }
      let D = L.body && L.body.maxDepth, src = 'wikidata';
      if (!D) { D = (o.assumed > 0 ? o.assumed : 0) * Math.min(1, L.distMax / (refDist || L.distMax)); src = 'assumed'; }
      if (!(D > 0)) { for (const k of L.cells) depth[k] = 0; continue; }
      for (const k of L.cells) {
        const r = Math.min(1, dist[k] / L.distMax);
        depth[k] = D * (1 - Math.pow(1 - r, 1.6)); // steep near the shore, flattening towards the middle
      }
      L.maxD = D; L.how = 'estimated'; L.src = src;
    }
    const v = new Float32Array(n);
    for (let k = 0; k < n; k++) v[k] = mask[k] ? -depth[k] : 1;
    const grid = { nx, ny, cx, cy, v };
    // a short summary of the water big enough to matter
    const total = n * cx * cy;
    const summary = lakes.filter((L) => (L.body || L.sea || L.how !== 'none') && (L.area > total * 0.004 || (L.body && L.area > total * 0.001)))
      .sort((a, b) => b.area - a.area).slice(0, 8)
      .map((L) => ({ name: L.body ? L.body.name : L.sea ? 'Sea' : '', how: L.how, src: L.src || (L.measured ? bed.src : null), max: L.maxD, sea: L.sea }));
    return { grid, lakes: summary };
  }

  // ---------- thresholds ----------
  const nice = (d) => {
    if (d <= 0) return 0;
    const steps = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 7.5, 8, 10];
    const p = Math.pow(10, Math.floor(Math.log10(d)));
    let best = p;
    for (const s of steps) if (Math.abs(s * p - d) < Math.abs(best - d)) best = s * p;
    return best;
  };

  /** Depth statistics (metres, positive = deeper) over grid cells below sea level. */
  function depthStats(grid) {
    const ds = [];
    for (const e of grid.v) if (e < -0.5) ds.push(-e);
    ds.sort((a, b) => a - b);
    return { count: ds.length, max: ds.length ? ds[ds.length - 1] : 0, sorted: ds, frac: ds.length / grid.v.length };
  }

  /** n−1 depth thresholds splitting the water into n bands. method: 'balanced' | 'even'. */
  function autoThresholds(stats, n, method) {
    if (n < 2 || stats.count < 20 || stats.max < 1) return [];
    const out = [];
    for (let i = 1; i < n; i++) {
      let d = method === 'even' ? (stats.max * i) / n : stats.sorted[Math.floor((stats.count * i) / n)];
      d = nice(d);
      if (d > 0 && d < stats.max && (!out.length || d > out[out.length - 1])) out.push(d);
    }
    return out;
  }

  /**
   * n−1 elevation levels splitting land into n bands. vals: sorted elevations (m).
   * method: 'balanced' (equal areas) | 'even' (equal height steps). Levels are rounded to a tidy step.
   */
  function levelThresholds(vals, n, method) {
    if (n < 2 || vals.length < 20) return [];
    const lo = vals[0], hi = vals[vals.length - 1];
    if (hi - lo < 1) return [];
    const g = nice((hi - lo) / n / 4) || 1;
    const out = [];
    for (let i = 1; i < n; i++) {
      let t = method === 'even' ? lo + ((hi - lo) * i) / n : vals[Math.floor((vals.length * i) / n)];
      t = Math.round(t / g) * g;
      if (t > lo && t < hi && (!out.length || t > out[out.length - 1])) out.push(t);
    }
    return out;
  }
  /** Elevations typed by the user (may be negative). */
  function parseLevels(text) {
    return String(text || '').split(/[,;\s]+/).filter((x) => x !== '').map(Number).filter(Number.isFinite)
      .sort((a, b) => a - b).filter((x, i, a) => i === 0 || x !== a[i - 1]);
  }
  /** Contour lines (open polylines, mm) where the grid crosses `level`. */
  function contourLines(grid, level) {
    return regionBelow(grid, level).map((p) => p.concat([p[0]]));
  }

  function parseThresholds(text) {
    return String(text || '').split(/[,\s;]+/).map(Number).filter((x) => x > 0).sort((a, b) => a - b)
      .filter((x, i, a) => i === 0 || x !== a[i - 1]);
  }

  root.LMBathy = {
    fetchElevation, fetchBed, sampleGrid, blur, regionBelow, contourLines, maskOf, depthField,
    depthStats, autoThresholds, parseThresholds, levelThresholds, parseLevels,
  };
})(typeof window !== 'undefined' ? window : globalThis);
