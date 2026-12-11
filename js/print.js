/*
 * print.js — 3D-printable model of the map: terrain base, buildings at their
 * real heights, and raised roads, water, parks, rail, title and icons.
 *
 * Every feature is its own closed mesh ("part") so it can get its own
 * filament. Parts never overlap in plan view (higher-priority features are
 * subtracted from lower ones) and sit exactly on the terrain surface, so
 * slicers don't have to guess which colour wins.
 *
 * Units: mm, z up, z = 0 is the print bed.
 */
(function (root) {
  'use strict';
  const G = root.LMGeom;
  const THREE = () => root.THREE;

  /** Parts in print order (later parts sit on earlier ones). */
  const PARTS = [
    { key: 'base', name: 'Base & terrain' },
    { key: 'parks', name: 'Parks' },
    { key: 'water', name: 'Water' },
    { key: 'rail', name: 'Railways' },
    { key: 'paths', name: 'Footpaths' },
    { key: 'roads', name: 'Roads' },
    { key: 'buildings', name: 'Buildings' },
    { key: 'title', name: 'Title' },
    { key: 'icons', name: 'Icons' },
  ];
  const DEFAULTS = {
    terrain: true, exag: 2, base: 3, bScale: 1.5, widthScale: 1.2, minWidth: 0.8, printer: '256x256',
    colors: { base: '#3b3f45', parks: '#6c9a4b', water: '#3f78b0', rail: '#9a9a9a', paths: '#cfc8b8', roads: '#f4f1ea', buildings: '#bdb6a8', title: '#f4f1ea', icons: '#d3271f' },
    heights: { parks: 0.6, water: 0.4, rail: 0.8, paths: 0.6, roads: 1.0, title: 1.0, icons: 2.0 },
  };
  const PRINTERS = [
    ['340x320', 'Bambu Lab H2S (340 × 320)'],
    ['256x256', 'Bambu Lab X1 / P1 / A1 (256 × 256)'],
    ['180x180', 'Bambu Lab A1 mini (180 × 180)'],
    ['250x210', 'Prusa MK4 / MK3 (250 × 210)'],
    ['250x220', 'Prusa Core One (250 × 220)'],
    ['360x360', 'Prusa XL (360 × 360)'],
    ['220x220', 'Creality Ender-3 (220 × 220)'],
    ['300x300', 'Large format (300 × 300)'],
  ];

  // ---------- mesh builder ----------
  class Mesh {
    constructor() { this.pos = []; this.idx = []; this.map = new Map(); }
    shell() { this.map = new Map(); } // each closed shell welds only within itself
    v(x, y, z) {
      const k = Math.round(x * 2000) + ',' + Math.round(y * 2000) + ',' + Math.round(z * 2000);
      let i = this.map.get(k);
      if (i === undefined) { i = this.pos.length / 3; this.pos.push(x, y, z); this.map.set(k, i); }
      return i;
    }
    t(a, b, c) { if (a !== b && b !== c && a !== c) this.idx.push(a, b, c); }
    done() { return { pos: Float32Array.from(this.pos), idx: Uint32Array.from(this.idx) }; }
  }

  // ---------- terrain surface ----------
  /**
   * z(x, y) of the top of the base. grid: LMBathy.sampleGrid output (metres).
   */
  function makeSurface(grid, s) {
    const P = s.print;
    const base = Math.max(0.6, P.base);
    if (!grid || !P.terrain) return { z: () => base, base, relief: 0, eMin: 0, eMax: 0, flat: true };
    const { nx, ny, cx, cy } = grid;
    const v = new Float32Array(grid.v.length);
    let eMin = Infinity, eMax = -Infinity;
    for (let i = 0; i < v.length; i++) { // the sea is flat: clamp at sea level
      const e = Math.max(0, grid.v[i]);
      v[i] = e; if (e < eMin) eMin = e; if (e > eMax) eMax = e;
    }
    const k = s.mmPerM * P.exag;
    const z = (x, y) => {
      const gx = Math.max(0, Math.min(nx - 1.000001, x / cx)), gy = Math.max(0, Math.min(ny - 1.000001, y / cy));
      const i = Math.floor(gx), j = Math.floor(gy), fx = gx - i, fy = gy - j;
      const a = v[j * nx + i], b = v[j * nx + i + 1], c = v[(j + 1) * nx + i], d = v[(j + 1) * nx + i + 1];
      const e = (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
      return base + (e - eMin) * k;
    };
    return { z, base, relief: (eMax - eMin) * k, eMin, eMax, flat: false };
  }

  /** Clip a convex polygon by a convex CCW polygon (Sutherland–Hodgman). */
  function clipConvex(poly, clip) {
    let out = poly;
    for (let i = 0; i < clip.length && out.length; i++) {
      const a = clip[i], b = clip[(i + 1) % clip.length];
      const side = (p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
      const inp = out; out = [];
      for (let j = 0; j < inp.length; j++) {
        const P = inp[j], Q = inp[(j + 1) % inp.length], sp = side(P), sq = side(Q);
        if (sp >= 0) out.push(P);
        if ((sp >= 0) !== (sq >= 0)) { const t = sp / (sp - sq); out.push([P[0] + (Q[0] - P[0]) * t, P[1] + (Q[1] - P[1]) * t]); }
      }
    }
    return out;
  }

  /** The base: a watertight slab whose top follows the terrain (frame must be convex). */
  function baseMesh(frameRing, surf, cell) {
    const m = new Mesh();
    const ring = G.signedArea(frameRing) < 0 ? frameRing.slice().reverse() : frameRing;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of ring) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    const nx = Math.max(1, Math.ceil((x1 - x0) / cell)), ny = Math.max(1, Math.ceil((y1 - y0) / cell));
    const dx = (x1 - x0) / nx, dy = (y1 - y0) / ny;
    const inside = (x, y) => {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length];
        if ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) < -1e-9) return false;
      }
      return true;
    };
    const edges = new Map(); // undirected edge -> directed [a,b] or null if shared
    const addEdge = (a, b) => { const k = a < b ? a + '_' + b : b + '_' + a; edges.set(k, edges.has(k) ? null : [a, b]); };
    const tri = (a, b, c) => { if (a === b || b === c || a === c) return; m.t(a, b, c); addEdge(a, b); addEdge(b, c); addEdge(c, a); };
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const xa = x0 + i * dx, xb = i === nx - 1 ? x1 : x0 + (i + 1) * dx;
      const ya = y0 + j * dy, yb = j === ny - 1 ? y1 : y0 + (j + 1) * dy;
      let poly = [[xa, ya], [xb, ya], [xb, yb], [xa, yb]];
      if (!(inside(xa, ya) && inside(xb, ya) && inside(xb, yb) && inside(xa, yb))) poly = clipConvex(poly, ring);
      if (poly.length < 3) continue;
      const ids = poly.map(([x, y]) => m.v(x, y, surf.z(x, y)));
      for (let k = 1; k < ids.length - 1; k++) tri(ids[0], ids[k], ids[k + 1]);
    }
    // walls + bottom from the open edges of the top surface
    let cxm = 0, cym = 0;
    for (const [x, y] of ring) { cxm += x; cym += y; }
    cxm /= ring.length; cym /= ring.length;
    const P = m.pos;
    const c0 = m.v(cxm, cym, 0);
    for (const e of edges.values()) {
      if (!e) continue;
      const [a, b] = e;
      const a0 = m.v(P[a * 3], P[a * 3 + 1], 0), b0 = m.v(P[b * 3], P[b * 3 + 1], 0);
      m.t(a0, b0, b); m.t(a0, b, a);
      m.t(c0, b0, a0);
    }
    return m;
  }

  // ---------- draped extrusion ----------
  function densify(ring, d) {
    if (!(d > 0)) return ring;
    const out = [];
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      out.push(a);
      const n = Math.floor(Math.hypot(b[0] - a[0], b[1] - a[1]) / d);
      for (let k = 1; k <= n; k++) { const t = k / (n + 1); out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
    }
    return out;
  }
  /** Cut paths into grid cells (strips first, so huge polygons stay fast). Returns a list of path sets. */
  function subdivide(paths, cell) {
    if (!paths.length) return [];
    const b = G.CL.Clipper.GetBounds(paths);
    const S = G.SCALE, x0 = b.left / S, y0 = b.top / S, x1 = b.right / S, y1 = b.bottom / S;
    if (x1 - x0 <= cell * 1.5 && y1 - y0 <= cell * 1.5) return [paths];
    const out = [];
    for (let y = y0; y < y1; y += cell) {
      const band = G.intersect(paths, G.rect(x0 - 1, y, x1 + 1, Math.min(y1, y + cell)));
      if (!band.length) continue;
      for (let x = x0; x < x1; x += cell) {
        const piece = G.intersect(band, G.rect(x, y, Math.min(x1, x + cell), Math.min(y1, y + cell)));
        if (piece.length) out.push(piece);
      }
    }
    return out;
  }
  /**
   * Inset by 1 µm. The miter limit must stay low: outlines have tiny near-reversing
   * kinks, and with a high limit the inset corner shoots along the bisector (up to
   * limit × 1 µm), so neighbouring parts stop matching and leave wedge-shaped holes
   * through the plate. Limit 2 squares sharp corners off by ~1 µm; the clean()
   * that follows merges the near-duplicate points that leaves.
   */
  function shrink1um(paths) {
    if (!paths.length) return paths;
    const co = new G.CL.ClipperOffset(2, 0.25);
    co.AddPaths(paths, G.CL.JoinType.jtMiter, G.CL.EndType.etClosedPolygon);
    const out = new G.CL.Paths();
    co.Execute(out, -1); // Clipper units: 1 µm
    return out;
  }

  /** Polygons rebuilt so no ring touches itself or another at a point (those weld into non-manifold edges). */
  function strictlySimple(paths) {
    const c = new G.CL.Clipper();
    c.StrictlySimple = true;
    c.AddPaths(paths, G.CL.PolyType.ptSubject, true);
    const out = new G.CL.Paths();
    c.Execute(G.CL.ClipType.ctUnion, out, G.CL.PolyFillType.pftNonZero, G.CL.PolyFillType.pftNonZero);
    return out;
  }

  /**
   * Make a triangulation watertight. tris are CCW index triples into pts. Where a
   * polygon vertex lies on another triangle's edge (a "T-junction", common where
   * streets line up exactly) the two sides don't share an edge, and slicers report
   * open edges. Split those triangles at the vertices so every inner edge is shared.
   */
  function weldTJunctions(pts, tris, ringEdges) {
    const cell = 1;
    const grid = new Map();
    const key = (x, y) => Math.floor(x / cell) + ',' + Math.floor(y / cell);
    pts.forEach(([x, y], i) => { const k = key(x, y); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i); });
    for (let iter = 0; iter < 12; iter++) {
      const E = new Set();
      for (const t of tris) for (let e = 0; e < 3; e++) E.add(t[e] + '_' + t[(e + 1) % 3]);
      let changed = false;
      const next = [];
      for (const t of tris) {
        let split = null;
        for (let e = 0; e < 3 && !split; e++) {
          const a = t[e], b = t[(e + 1) % 3];
          if (E.has(b + '_' + a) || ringEdges.has(a + '_' + b)) continue;
          const [ax, ay] = pts[a], [bx, by] = pts[b];
          const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
          if (L2 < 1e-12) continue;
          const on = [];
          const x0 = Math.floor(Math.min(ax, bx) / cell), x1 = Math.floor(Math.max(ax, bx) / cell);
          const y0 = Math.floor(Math.min(ay, by) / cell), y1 = Math.floor(Math.max(ay, by) / cell);
          for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) {
            for (const v of grid.get(gx + ',' + gy) || []) {
              if (v === a || v === b) continue;
              const [px, py] = pts[v];
              const u = ((px - ax) * dx + (py - ay) * dy) / L2;
              if (u <= 1e-9 || u >= 1 - 1e-9) continue;
              const cr = (px - ax) * dy - (py - ay) * dx;
              if (cr * cr / L2 < 1e-10) on.push([u, v]); // within 0.01 µm of the edge
            }
          }
          if (on.length) split = { e, on: on.sort((p, q) => p[0] - q[0]).map((p) => p[1]) };
        }
        if (!split) { next.push(t); continue; }
        changed = true;
        const a = t[split.e], b = t[(split.e + 1) % 3], c = t[(split.e + 2) % 3];
        const chain = [a, ...split.on, b];
        for (let k = 0; k + 1 < chain.length; k++) next.push([chain[k], chain[k + 1], c]);
      }
      tris = next;
      if (!changed) break;
    }
    return tris;
  }

  /**
   * Triangulate one component (outer ring + holes). Returns { all, holes, outer, tris }
   * with CCW triangles, or null when the triangulation doesn't exactly cover the
   * polygon: earcut gets polygons with many close-together holes wrong (wedges
   * missing, triangles crossing holes), which prints as holes in the part.
   */
  function triangulate(c, dens, force) {
    const T = THREE();
    let outer = densify(G.fromC(c.outer), dens);
    let holes = c.holes.map((h) => densify(G.fromC(h), dens)).filter((h) => h.length >= 3);
    if (G.signedArea(outer) < 0) outer.reverse();
    holes = holes.map((h) => (G.signedArea(h) > 0 ? h.reverse() : h));
    const faces = T.ShapeUtils.triangulateShape(outer.map(([x, y]) => new T.Vector2(x, y)), holes.map((h) => h.map(([x, y]) => new T.Vector2(x, y))));
    const all = outer.concat(...holes);
    const want = G.signedArea(outer) - holes.reduce((t, h) => t - G.signedArea(h), 0);
    // orient every triangle CCW and drop slivers with no area
    const tris = [];
    let pos = 0, neg = 0;
    for (const [a, b, c2] of faces) {
      const A = all[a], B = all[b], C = all[c2];
      const cr = (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]);
      if (cr > 0) pos += cr / 2; else neg -= cr / 2;
      if (Math.abs(cr) < 1e-12) continue;
      tris.push(cr > 0 ? [a, b, c2] : [a, c2, b]);
    }
    // a good triangulation has one winding and exactly the polygon's area
    const tol = 1e-4 + 1e-9 * want;
    if (!force && (Math.min(pos, neg) > tol || Math.abs(pos + neg - want) > tol)) return null;
    return { all, outer, holes, tris };
  }

  /** Halve a component across its longer side (slightly off-centre, so cuts miss grid-aligned vertices). */
  function halve(c) {
    const b = G.CL.Clipper.GetBounds([c.outer]), S = G.SCALE;
    const x0 = b.left / S, y0 = b.top / S, x1 = b.right / S, y1 = b.bottom / S;
    const paths = [c.outer, ...c.holes];
    if (x1 - x0 >= y1 - y0) {
      const xm = x0 + (x1 - x0) * 0.4871;
      return [G.intersect(paths, G.rect(x0 - 1, y0 - 1, xm, y1 + 1)), G.intersect(paths, G.rect(xm, y0 - 1, x1 + 1, y1 + 1))];
    }
    const ym = y0 + (y1 - y0) * 0.4871;
    return [G.intersect(paths, G.rect(x0 - 1, y0 - 1, x1 + 1, ym)), G.intersect(paths, G.rect(x0 - 1, ym, x1 + 1, y1 + 1))];
  }

  /** Extrude each component between bottom(x,y) and top(x,y). */
  function extrude(m, paths, top, bottom, dens) {
    let n = 0;
    // shrink by 1 µm first: outlines that touch themselves along an edge or at a point
    // (zero-width gaps, e.g. a building edge exactly on a road edge) come apart cleanly
    const queue = [[G.clean(shrink1um(paths), 0.004), 0]];
    while (queue.length) {
      const [ps, depth] = queue.pop();
      for (const c of G.components(strictlySimple(ps))) {
        if (c.area < (depth ? 0.0005 : 0.02)) continue;
        let tr = triangulate(c, dens);
        if (!tr && depth < 14) { // earcut failed: split it and try the halves
          for (const h of halve(c)) if (h.length) queue.push([h, depth + 1]);
          continue;
        }
        if (!tr) { console.warn('extrude: triangulation still bad after splitting'); tr = triangulate(c, dens, true); }
        const { all, outer, holes } = tr;
        let { tris } = tr;
        if (!tris.length) continue;
        const ringEdges = new Set();
        let off = 0;
        for (const r of [outer, ...holes]) {
          for (let k = 0; k < r.length; k++) ringEdges.add((off + k) + '_' + (off + ((k + 1) % r.length)));
          off += r.length;
        }
        tris = weldTJunctions(all, tris, ringEdges);
        m.shell();
        const tp = all.map(([x, y]) => m.v(x, y, top(x, y)));
        const bt = all.map(([x, y]) => m.v(x, y, bottom(x, y)));
        for (const [a, b, c2] of tris) { m.t(tp[a], tp[b], tp[c2]); m.t(bt[a], bt[c2], bt[b]); }
        off = 0;
        for (const r of [outer, ...holes]) {
          for (let k = 0; k < r.length; k++) {
            const a = off + k, b = off + ((k + 1) % r.length);
            m.t(bt[a], bt[b], tp[b]); m.t(bt[a], tp[b], tp[a]);
          }
          off += r.length;
        }
        n++;
      }
    }
    return n;
  }

  // ---------- the model ----------
  /**
   * data: LMOsm.parse output; s: settings with s.print, s.mmPerM, s.icons (mm);
   * grid: elevation grid (metres) or null.
   * Returns { parts: [{key, name, color, mesh, maxZ, tris}], maxZ, surf, warnings, stats }
   */
  function buildPrint(data, s, grid, onStatus) {
    const P = s.print;
    const warnings = [];
    const frame = root.LMBuild.makeFrame(s);
    const inner = root.LMBuild.innerFrame(s, frame);
    const surf = makeSurface(grid, s);
    const dens = surf.flat ? 0 : 1.0;          // densify edges so they follow the terrain
    const cell = surf.flat ? 30 : 8;           // split big areas into cells (speed; terrain following)
    const drapeTop = (h) => (x, y) => surf.z(x, y) + h;

    // 2D geometry for each part
    onStatus && onStatus('Shaping streets, water and parks…');
    const lineCats = ['water', 'parks', 'roads_major', 'roads_minor', 'roads_service', 'paths', 'rail'].filter((k) => s.cats[k] && s.cats[k].on);
    const cg = {};
    lineCats.forEach((k) => (cg[k] = { on: true, mode: 1 }));
    const geo = root.LMBuild.categoryGeometry(data, Object.assign({}, s, { cats: cg, style: 'lattice', minStrip: P.minWidth, widthScale: P.widthScale }), inner);
    const two = {
      parks: geo.parks || [], water: geo.water || [], rail: geo.rail || [], paths: geo.paths || [],
      roads: G.union([].concat(geo.roads_major || [], geo.roads_minor || [], geo.roads_service || [])),
      title: [], icons: [],
    };
    if (s.label && s.label.on && root.LMText) {
      const t = root.LMText.geometry(s);
      two.title = G.intersect(t.paths, frame);
      warnings.push(...t.warnings);
    }
    if (s.icons && s.icons.length && root.LMIcons) {
      const rings = [];
      for (const ic of s.icons) if (ic.size > 0) rings.push(...G.unionEvenOdd(root.LMIcons.iconRings(ic.type, ic.size, ic.x, ic.y, ic).map(G.toC)));
      two.icons = G.intersect(G.union(rings), frame);
    }
    // buildings: one footprint each, with its own height
    const bldg = [];
    if (s.cats.buildings && s.cats.buildings.on) {
      const hs = data.buildingHeights || [];
      (data.areas.buildings || []).forEach((rings, i) => {
        const cr = rings.map((r) => G.toC(G.simplify(r, 0.04))).filter((r) => r.length >= 3);
        if (!cr.length) return;
        const g = G.intersect(cr.length === 1 ? [cr[0]] : G.unionEvenOdd(cr), inner);
        if (g.length && g.reduce((t, q) => t + G.area(q), 0) > 0.25) bldg.push({ g, h: hs[i] || 8 });
      });
    }

    // no overlaps in plan view: higher priority wins
    onStatus && onStatus('Separating colours…');
    let taken = [];
    const claim = (paths) => {
      if (!paths.length) return paths;
      const mine = taken.length ? G.difference(paths, taken) : paths;
      const cleaned = G.dropSmall(G.clean(mine, 0.01), 0.05);
      taken = taken.length ? G.union(taken.concat(cleaned)) : cleaned;
      return cleaned;
    };
    two.icons = claim(two.icons);
    two.title = claim(two.title);
    if (bldg.length) {
      const allB = G.union(bldg.flatMap((b) => b.g));
      for (const b of bldg) b.g = taken.length ? G.difference(b.g, taken) : b.g;
      taken = taken.length ? G.union(taken.concat(allB)) : allB;
    }
    for (const k of ['roads', 'paths', 'rail', 'water', 'parks']) two[k] = claim(two[k]);

    // meshes
    const parts = [];
    const add = (key, mesh) => {
      const d = mesh.done();
      if (!d.idx.length) return;
      let maxZ = 0;
      for (let i = 2; i < d.pos.length; i += 3) if (d.pos[i] > maxZ) maxZ = d.pos[i];
      const def = PARTS.find((p) => p.key === key);
      parts.push({ key, name: def.name, color: (P.colors && P.colors[key]) || DEFAULTS.colors[key], mesh: d, maxZ, tris: d.idx.length / 3 });
    };
    onStatus && onStatus('Building the terrain…');
    const frameRing = G.fromC(frame[0]);
    add('base', baseMesh(frameRing, surf, surf.flat ? Math.max(s.W, s.H) : Math.max(0.8, Math.max(s.W, s.H) / 240)));
    for (const key of ['parks', 'water', 'rail', 'paths', 'roads']) {
      if (!two[key].length) continue;
      onStatus && onStatus(`Building ${PARTS.find((p) => p.key === key).name.toLowerCase()}…`);
      const m = new Mesh();
      const h = Math.max(0.2, (P.heights && P.heights[key]) || DEFAULTS.heights[key]);
      for (const piece of subdivide(two[key], cell)) extrude(m, piece, drapeTop(h), surf.z, dens);
      add(key, m);
    }
    if (bldg.length) {
      onStatus && onStatus(`Building ${bldg.length.toLocaleString()} buildings…`);
      const m = new Mesh();
      let tallest = 0;
      for (const b of bldg) {
        if (!b.g.length) continue;
        let top = 0;
        for (const p of b.g) for (const q of p) top = Math.max(top, surf.z(q.X / G.SCALE, q.Y / G.SCALE));
        const hmm = Math.max(0.8, b.h * s.mmPerM * P.bScale);
        tallest = Math.max(tallest, hmm);
        extrude(m, b.g, () => top + hmm, surf.z, dens);
      }
      add('buildings', m);
      if (tallest > 60) warnings.push(`The tallest building is ${tallest.toFixed(0)} mm high. Lower the building height scale if that's too tall to print.`);
    }
    for (const key of ['title', 'icons']) {
      if (!two[key].length) continue;
      const m = new Mesh();
      const h = Math.max(0.2, (P.heights && P.heights[key]) || DEFAULTS.heights[key]);
      for (const piece of subdivide(two[key], cell)) extrude(m, piece, drapeTop(h), surf.z, dens);
      add(key, m);
    }
    const maxZ = Math.max(...parts.map((p) => p.maxZ));
    const [bw, bh] = String(P.printer || DEFAULTS.printer).split('x').map(Number);
    const fits = (s.W <= bw && s.H <= bh) || (s.W <= bh && s.H <= bw);
    if (!fits) warnings.push(`At ${s.W.toFixed(0)} × ${s.H.toFixed(0)} mm the model is bigger than your printer's ${bw} × ${bh} mm bed. Choose a smaller size.`);
    return {
      parts, maxZ, surf, warnings,
      stats: { tris: parts.reduce((a, p) => a + p.tris, 0), buildings: bldg.length, relief: surf.relief, eMin: surf.eMin, eMax: surf.eMax },
    };
  }

  // ---------- files ----------
  /** Binary STL of one or more parts. */
  function stl(parts, name) {
    const tris = parts.reduce((a, p) => a + p.mesh.idx.length / 3, 0);
    const buf = new ArrayBuffer(84 + tris * 50);
    const dv = new DataView(buf);
    const head = ('mapsrkool ' + (name || 'model')).slice(0, 79);
    for (let i = 0; i < head.length; i++) dv.setUint8(i, head.charCodeAt(i) & 127);
    dv.setUint32(80, tris, true);
    let o = 84;
    for (const p of parts) {
      const { pos, idx } = p.mesh;
      for (let t = 0; t < idx.length; t += 3) {
        const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
        const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
        const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const l = Math.hypot(nx, ny, nz) || 1;
        dv.setFloat32(o, nx / l, true); dv.setFloat32(o + 4, ny / l, true); dv.setFloat32(o + 8, nz / l, true);
        o += 12;
        for (const q of [a, b, c]) { dv.setFloat32(o, pos[q], true); dv.setFloat32(o + 4, pos[q + 1], true); dv.setFloat32(o + 8, pos[q + 2], true); o += 12; }
        o += 2;
      }
    }
    return buf;
  }

  /** 3MF with one object made of one part per feature (slicers load it as a multi-part object). */
  async function threeMF(parts, title) {
    const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const f = (v) => (Math.round(v * 1000) / 1000).toString();
    const out = [];
    out.push('<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021">');
    out.push(`<metadata name="Title">${esc(title)}</metadata><metadata name="Application">mapsrkool</metadata><metadata name="BambuStudio:3mfVersion">1</metadata>`);
    out.push('<resources><basematerials id="1">');
    for (const p of parts) out.push(`<base name="${esc(p.name)}" displaycolor="${p.color.toUpperCase()}FF"/>`);
    out.push('</basematerials>');
    parts.forEach((p, i) => {
      out.push(`<object id="${i + 2}" type="model" name="${esc(p.name)}" pid="1" pindex="${i}"><mesh><vertices>`);
      const { pos, idx } = p.mesh;
      const vs = [];
      for (let k = 0; k < pos.length; k += 3) vs.push(`<vertex x="${f(pos[k])}" y="${f(pos[k + 1])}" z="${f(pos[k + 2])}"/>`);
      out.push(vs.join(''));
      out.push('</vertices><triangles>');
      const ts = [];
      for (let k = 0; k < idx.length; k += 3) ts.push(`<triangle v1="${idx[k]}" v2="${idx[k + 1]}" v3="${idx[k + 2]}"/>`);
      out.push(ts.join(''));
      out.push('</triangles></mesh></object>');
    });
    const top = parts.length + 2;
    out.push(`<object id="${top}" type="model" name="${esc(title)}"><components>`);
    parts.forEach((p, i) => out.push(`<component objectid="${i + 2}"/>`));
    out.push(`</components></object></resources><build><item objectid="${top}"/></build></model>`);
    const z = new root.JSZip();
    z.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>');
    z.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>');
    z.file('3D/3dmodel.model', out.join('\n'));
    // Bambu Studio / OrcaSlicer: name each part and give it its own filament slot, so the
    // colours arrive already separated (other slicers ignore this file)
    const slot = new Map();
    for (const p of parts) if (!slot.has(p.color.toUpperCase())) slot.set(p.color.toUpperCase(), slot.size + 1);
    const slotOf = (p) => p.slot || slot.get(p.color.toUpperCase());
    const cfg = ['<?xml version="1.0" encoding="UTF-8"?>', '<config>', `  <object id="${top}">`, `    <metadata key="name" value="${esc(title)}"/>`, '    <metadata key="extruder" value="1"/>'];
    parts.forEach((p, i) => {
      cfg.push(`    <part id="${i + 2}" subtype="normal_part">`, `      <metadata key="name" value="${esc(p.name)}"/>`, `      <metadata key="extruder" value="${slotOf(p)}"/>`, '    </part>');
    });
    cfg.push('  </object>', '</config>');
    z.file('Metadata/model_settings.config', cfg.join('\n'));
    return z.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  }

  /** The instruction sheet for the print ZIP. */
  function readme(res, s, meta, files) {
    const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const P = s.print;
    const f1 = (v) => v.toFixed(1);
    const rows = res.parts.map((p, i) => `<tr><td><span class="sw" style="background:${p.color}"></span>${esc(p.name)}</td><td><code>stl/${files.stl[i]}</code></td><td>${f1(p.maxZ)} mm</td></tr>`).join('');
    const flat = res.surf.flat;
    const swaps = flat ? res.parts.filter((p) => p.key !== 'base').map((p) => ({ p, z: P.base + ((P.heights && P.heights[p.key]) || 0) })) : [];
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>3D print: ${esc(meta.place)}</title>
<style>body{font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;max-width:760px;margin:32px auto;padding:0 20px;color:#1e2226}
h1{font-size:26px;margin:0 0 4px}h2{font-size:18px;margin:28px 0 8px}table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:6px 8px;border-bottom:1px solid #ddd;vertical-align:top}
th{width:34%;color:#555;font-weight:600}.sw{display:inline-block;width:12px;height:12px;border-radius:3px;margin-right:8px;vertical-align:-1px;box-shadow:inset 0 0 0 1px rgba(0,0,0,.2)}code{background:#f0eee9;padding:1px 5px;border-radius:4px}
.note{background:#eef2f8;padding:10px 14px;border-radius:6px}</style></head><body>
<h1>3D print: ${esc(meta.place)}</h1>
<p>${esc(meta.areaText || '')}. Made with mapsrkool on ${esc(meta.date)}.</p>
<h2>At a glance</h2>
<table>
<tr><th>Size</th><td>${f1(s.W)} × ${f1(s.H)} mm, ${f1(res.maxZ)} mm tall</td></tr>
<tr><th>Terrain</th><td>${flat ? 'Flat base' : `${Math.round(res.stats.eMin)}–${Math.round(res.stats.eMax)} m above sea level, shown ${P.exag}× taller than real (${f1(res.stats.relief)} mm of relief)`}</td></tr>
<tr><th>Base thickness</th><td>${f1(P.base)} mm</td></tr>
${res.stats.buildings ? `<tr><th>Buildings</th><td>${res.stats.buildings.toLocaleString()} buildings, ${P.bScale}× real height</td></tr>` : ''}
<tr><th>Triangles</th><td>${res.stats.tris.toLocaleString()}</td></tr>
</table>
<h2>Files</h2>
<ul>
<li><b><code>${esc(files.mf)}</code></b>: the whole model as <b>one object with a part per colour</b>. Use this one.</li>
<li><code>${esc(files.single)}</code>: everything merged into one STL, for a single-colour print.</li>
<li><code>stl/</code>: one STL per part, if your slicer doesn't read 3MF.</li>
</ul>
<table><tr><th>Part</th><th>File</th><th>Top height</th></tr>${rows}</table>
<h2>Multi-colour print (AMS, MMU, multi-tool)</h2>
<ol>
<li>Open <code>${esc(files.mf)}</code> in Bambu Studio, OrcaSlicer or PrusaSlicer. It loads as one object with ${res.parts.length} parts.</li>
<li>In the object list, expand the object and give each part its filament (the colours above are only suggestions).</li>
<li>Leave the parts where they are: they are already aligned. Don't use "Split to objects".</li>
<li>Slice with 0.2 mm layers (0.12–0.16 mm for fine streets), 2–3 walls and 15% infill. No supports are needed.</li>
</ol>
<p class="note">If you import the separate STLs instead, select them all and import them together. When the slicer asks, choose to load them <b>as a single object with multiple parts</b>. In Cura, select all and use <b>Merge models</b> so they stay aligned.</p>
${flat ? `<h2>Single-extruder colour changes</h2>
<p>The base is flat, so you can change colour by height. Print <code>${esc(files.single)}</code> and add a filament change (pause) at each height below, in your slicer's layer slider:</p>
<table><tr><th>At height</th><td>Switch to the colour for</td></tr>
${swaps.map(({ p, z }) => `<tr><th>${f1(z - (P.heights[p.key] || 0))} mm</th><td><span class="sw" style="background:${p.color}"></span>${esc(p.name)} (top at ${f1(p.maxZ)} mm)</td></tr>`).join('')}
</table><p>Features of different colours begin at the same height, so with one extruder pick the colour that matters most at each change (e.g. white roads, then grey buildings).</p>` : ''}
<h2>Tips</h2>
<ul>
<li>Lines narrower than about 2 nozzle widths (0.8 mm for a 0.4 mm nozzle) may not print. Raise <i>Road width</i> in mapsrkool if streets disappear in the slicer preview.</li>
<li>A textured PEI plate gives the base a nice finish; a smooth plate gives a glossy one.</li>
</ul>
<p style="color:#777;font-size:13px">Map data © OpenStreetMap contributors (openstreetmap.org/copyright). Elevation: AWS Terrain Tiles (Mapzen; SRTM, GEBCO, NOAA and others).</p>
</body></html>`;
  }

  /** ZIP with the 3MF, STLs and instructions. */
  async function buildZip(res, s, meta, onStatus) {
    const zip = new root.JSZip();
    const folder = zip.folder(meta.slug);
    const files = { mf: meta.slug + '.3mf', single: meta.slug + '-single-colour.stl', stl: [] };
    onStatus && onStatus('Writing 3MF…');
    folder.file(files.mf, await threeMF(res.parts, meta.place));
    onStatus && onStatus('Writing STL files…');
    folder.file(files.single, stl(res.parts, meta.place));
    res.parts.forEach((p, i) => {
      const fn = `${String(i + 1).padStart(2, '0')}-${p.key}.stl`;
      files.stl.push(fn);
      folder.file('stl/' + fn, stl([p], p.name));
    });
    folder.file('00_START_HERE.html', readme(res, s, meta, files));
    folder.file('settings.json', JSON.stringify({ meta, settings: s }, null, 2));
    onStatus && onStatus('Compressing…');
    return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  }

  root.LMPrint = { PARTS, DEFAULTS, PRINTERS, buildPrint, stl, threeMF, buildZip, makeSurface, Mesh, extrude, subdivide };
})(typeof window !== 'undefined' ? window : globalThis);
