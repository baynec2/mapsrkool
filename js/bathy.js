/*
 * bathy.js — water depth (bathymetry) for depth-band layers.
 *
 * Elevation source: the public "Terrarium" terrain tiles on AWS (no key, CORS
 * enabled). Elevation in metres = R*256 + G + B/256 − 32768; negative values
 * below sea level include sea-floor depth (GEBCO/ETOPO worldwide, NOAA survey
 * data along many coasts).
 *
 * Pipeline: fetch tiles → sample a grid over the finished piece (mm, y up) →
 * smooth → marching-squares contours at each depth threshold → polygons.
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
        onStatus && onStatus(`Downloading water-depth data… ${done}/${cols * rows}`);
        if (!t) return;
        const ox = (tx - tx0) * 256, oy = (ty - ty0) * 256;
        for (let r = 0; r < 256; r++) data.set(t.subarray(r * 256, r * 256 + 256), (oy + r) * W + ox);
      })());
    }
    await Promise.all(jobs);
    return { z, px0: tx0 * 256, py0: ty0 * 256, W, H, data };
  }

  // ---------- sampling ----------
  /** Sample elevation on a regular grid over the finished piece (mm, y up). */
  function sampleGrid(elev, b, Wmm, Hmm, cellMm) {
    const mx0 = root.LMOsm.mercX(b.w), mx1 = root.LMOsm.mercX(b.e);
    const my0 = root.LMOsm.mercY(b.s), my1 = root.LMOsm.mercY(b.n);
    const nx = Math.max(2, Math.round(Wmm / cellMm) + 1), ny = Math.max(2, Math.round(Hmm / cellMm) + 1);
    const cx = Wmm / (nx - 1), cy = Hmm / (ny - 1);
    const scale = (256 * (1 << elev.z)) / WORLD;
    const v = new Float32Array(nx * ny);
    for (let j = 0; j < ny; j++) {
      const my = my0 + ((my1 - my0) * j) / (ny - 1);
      const gy = (HALF - my) * scale - elev.py0 - 0.5;
      for (let i = 0; i < nx; i++) {
        const mx = mx0 + ((mx1 - mx0) * i) / (nx - 1);
        const gx = (mx + HALF) * scale - elev.px0 - 0.5;
        v[j * nx + i] = bilinear(elev, gx, gy);
      }
    }
    return { nx, ny, cx, cy, v };
  }
  function bilinear(e, x, y) {
    const x0 = Math.max(0, Math.min(e.W - 1, Math.floor(x))), y0 = Math.max(0, Math.min(e.H - 1, Math.floor(y)));
    const x1 = Math.min(e.W - 1, x0 + 1), y1 = Math.min(e.H - 1, y0 + 1);
    const fx = Math.max(0, Math.min(1, x - x0)), fy = Math.max(0, Math.min(1, y - y0));
    const d = e.data;
    const a = d[y0 * e.W + x0], b2 = d[y0 * e.W + x1], c = d[y1 * e.W + x0], dd = d[y1 * e.W + x1];
    return (a * (1 - fx) + b2 * fx) * (1 - fy) + (c * (1 - fx) + dd * fx) * fy;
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

  function parseThresholds(text) {
    return String(text || '').split(/[,\s;]+/).map(Number).filter((x) => x > 0).sort((a, b) => a - b)
      .filter((x, i, a) => i === 0 || x !== a[i - 1]);
  }

  root.LMBathy = { fetchElevation, sampleGrid, blur, regionBelow, depthStats, autoThresholds, parseThresholds };
})(typeof window !== 'undefined' ? window : globalThis);
