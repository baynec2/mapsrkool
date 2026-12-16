/*
 * printbase.js — a 3D-printed, multi-colour backer for the street lattice.
 *
 * In lattice style, layer 1 is a plain board that shows through the gaps
 * between the wooden streets. This swaps it for a printed plate:
 *
 *   - Under the wood (layer 2's footprint plus a little clearance) the plate
 *     is a flat "seat" the lattice rests on.
 *   - The open city blocks rise `recess` mm above the seat, into the gaps of
 *     the lattice, so the wood drops into place and can't slide.
 *   - Water can instead sink below the seat: flat, or following the real
 *     sea floor (deeper water lower).
 *   - Buildings can stand up from the blocks to their real height (to the
 *     map's scale, times a multiplier), each one in building colour all the
 *     way down to the skin.
 *   - Each visible area gets its own colour (land, water, parks, buildings,
 *     streets left on the base, the title, icons). Colour is only a skin on
 *     top; everything below it is land colour, so an AMS only swaps filament
 *     in the top few layers.
 *   - If the plate is bigger than the printer's bed it is split into tiles
 *     along seams that run under the wood wherever possible, so the joins
 *     are hidden.
 *
 * A second kind (printBase.kind 'buildings') keeps layer 1 as a wooden board
 * and prints only the buildings (buildInsert):
 *
 *   - Buildings that touch, or stand too close to leave a strong web of wood
 *     between them, merge into one "window"; ones too small to cut cleanly
 *     are left out. Each window is cut through the wooden layer 1, a little
 *     bigger than the buildings it holds.
 *   - A thin printed sheet goes under the wood, and the buildings rise from
 *     it up through their windows to their real height above the wood (to the
 *     map's scale, times a multiplier). The sheet holds every building in
 *     register, so they all drop in at once. Only the buildings show, so it
 *     prints in one filament.
 *   - Big sheets are tiled along seams that steer around the buildings.
 *
 * Units: mm, z up, z = 0 is the print bed.
 */
(function (root) {
  'use strict';
  const G = root.LMGeom;

  const DEFAULTS = {
    on: false,
    kind: 'plate',   // 'plate' (layer 1 printed in colour) | 'buildings' (wooden layer 1, printed buildings through it)
    top: 3.2,        // height of the raised blocks (total plate thickness on land)
    recess: 0.4,     // blocks stand this much above the seat
    clearance: 0.2,  // gap between the wood and the blocks, per side
    skin: 0.6,       // thickness of the coloured top skin
    water: 'bathy',  // 'bathy' (follows sea-floor depth) | 'flat' (sunk) | 'level' (just coloured)
    waterMin: 0.6,   // shallowest water sits this far below the seat
    waterMax: 1.6,   // deepest water sits this far below the seat
    buildings: 'flat', // 'flat' (just coloured) | 'real' (stand up to their real height, scaled)
    bScale: 1,       // building height multiplier (× real height at the map's scale)
    bMin: 0.6,       // shortest building stands this far above the blocks
    printer: '256x256',
    sheet: 1.2,      // buildings kind: the printed sheet under the wood
    web: 1.0,        // buildings kind: least wood left between two windows, or a window and a street
    minHole: 1.4,    // buildings kind: narrowest window worth cutting
    colors: { land: '#e9e4d8', water: '#3f78b0', parks: '#6c9a4b', buildings: '#b9b2a3', streets: '#f4f1ea', title: '#1f2a36', icons: '#d3271f', labels: '#1f2a36' },
  };
  const PARTS = [
    { key: 'land', name: 'Land & plate' },
    { key: 'water', name: 'Water' },
    { key: 'parks', name: 'Parks' },
    { key: 'buildings', name: 'Buildings' },
    { key: 'streets', name: 'Streets on the base' },
    { key: 'title', name: 'Title' },
    { key: 'icons', name: 'Icons' },
    { key: 'labels', name: 'Text labels' },
  ];
  const STREET_CATS = ['roads_major', 'roads_minor', 'roads_service', 'paths', 'rail'];

  // ---------- rasterising (for seam finding) ----------
  /** Mark grid cells whose centres are inside `paths` (even-odd). Cells: x0 + (i+0.5)*cell, y0 + (j+0.5)*cell. */
  function raster(paths, x0, y0, nx, ny, cell) {
    const out = new Uint8Array(nx * ny);
    const rows = Array.from({ length: ny }, () => []);
    const S = G.SCALE;
    for (const p of paths) {
      for (let k = 0; k < p.length; k++) {
        const a = p[k], b = p[(k + 1) % p.length];
        const ay = a.Y / S, by = b.Y / S;
        if (ay === by) continue;
        const lo = Math.min(ay, by), hi = Math.max(ay, by);
        const j0 = Math.max(0, Math.ceil((lo - y0) / cell - 0.5)), j1 = Math.min(ny - 1, Math.floor((hi - y0) / cell - 0.5));
        for (let j = j0; j <= j1; j++) {
          const yc = y0 + (j + 0.5) * cell;
          if (yc < lo || yc >= hi) continue;
          rows[j].push(a.X / S + ((yc - ay) / (by - ay)) * (b.X / S - a.X / S));
        }
      }
    }
    for (let j = 0; j < ny; j++) {
      const xs = rows[j].sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const i0 = Math.max(0, Math.ceil((xs[k] - x0) / cell - 0.5)), i1 = Math.min(nx - 1, Math.floor((xs[k + 1] - x0) / cell - 0.5));
        for (let i = i0; i <= i1; i++) out[j * nx + i] = 1;
      }
    }
    return out;
  }

  /** Cheapest 8-connected path from row 0 to row ny-1 through a cost grid. Returns [[i, j], …]. */
  function cheapestPath(cost, nx, ny) {
    const N = nx * ny, dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1);
    const heap = []; // [d, idx]
    const push = (d, i) => {
      heap.push([d, i]);
      let c = heap.length - 1;
      while (c > 0) { const p = (c - 1) >> 1; if (heap[p][0] <= heap[c][0]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; c = p; }
    };
    const pop = () => {
      const top = heap[0], last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        let c = 0;
        for (;;) {
          const l = 2 * c + 1, r = l + 1;
          let m = c;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === c) break;
          [heap[m], heap[c]] = [heap[c], heap[m]]; c = m;
        }
      }
      return top;
    };
    for (let i = 0; i < nx; i++) { dist[i] = cost[i]; push(cost[i], i); }
    const D2 = Math.SQRT2;
    while (heap.length) {
      const [d, u] = pop();
      if (d > dist[u]) continue;
      const ui = u % nx, uj = (u / nx) | 0;
      if (uj === ny - 1) { // reached the far side
        const path = [];
        for (let v = u; v >= 0; v = prev[v]) path.push([v % nx, (v / nx) | 0]);
        return path.reverse();
      }
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue;
        const vi = ui + di, vj = uj + dj;
        if (vi < 0 || vi >= nx || vj < 0 || vj >= ny) continue;
        const v = vj * nx + vi;
        const nd = d + cost[v] * (di && dj ? D2 : 1);
        if (nd < dist[v]) { dist[v] = nd; prev[v] = u; push(nd, v); }
      }
    }
    return null;
  }

  /**
   * A seam across the plate near `at`, staying within ±half of it, preferring
   * to run under the wood (outside `open`). axis 'x': a roughly vertical seam
   * at x = at; axis 'y': roughly horizontal at y = at.
   * Returns the polyline [[x, y], …] extended well past the plate, ordered
   * bottom→top (axis x) or left→right (axis y).
   */
  function findSeam(open, W, H, axis, at, half) {
    const cell = 0.5, ext = 60;
    const vertical = axis === 'x';
    const across = vertical ? H : W; // length of the seam
    const a0 = at - half, a1 = at + half;
    const na = Math.max(1, Math.round((a1 - a0) / cell)), nl = Math.max(2, Math.round((across + 2) / cell));
    const box = vertical ? G.rect(a0, -1, a1, across + 1) : G.rect(-1, a0, across + 1, a1);
    const inBand = G.intersect(open, box);
    // grid: columns run across the band, rows along the seam
    const ras = (paths) => vertical ? raster(paths, a0, -1, na, nl, cell)
      : raster(paths.map((p) => p.map((q) => ({ X: q.Y, Y: q.X }))), a0, -1, na, nl, cell); // transposed
    const mask = ras(inBand);
    // also keep clear of the blocks' edges: a join right at a corner shows, and meshes badly
    const near = ras(G.offset(inBand, 0.75, 'round'));
    const cost = new Float32Array(na * nl);
    for (let k = 0; k < cost.length; k++) cost[k] = mask[k] ? 40 : near[k] ? 8 : 1;
    // gently prefer the middle of the band so seams don't hug the limits
    for (let j = 0; j < nl; j++) for (let i = 0; i < na; i++) cost[j * na + i] += 0.15 * Math.abs((i + 0.5) / na - 0.5);
    const path = cheapestPath(cost, na, nl) || [[Math.floor(na / 2), 0], [Math.floor(na / 2), nl - 1]];
    let pts = path.map(([i, j]) => [a0 + (i + 0.5) * cell, -1 + (j + 0.5) * cell]); // [across-band, along]
    pts = G.simplify(pts, 0.2);
    pts.unshift([pts[0][0], -ext]);
    pts.push([pts[pts.length - 1][0], across + ext]);
    return vertical ? pts : pts.map(([u, v]) => [v, u]);
  }

  /** How many tiles, and how much room each seam has to wander. */
  function planTiles(W, H, bed) {
    const margin = 6, wander = 8;
    const opts = [];
    for (const [bw, bh] of [[bed[0], bed[1]], [bed[1], bed[0]]]) {
      const U = bw - margin, V = bh - margin;
      const nc = W <= U ? 1 : Math.ceil(W / (U - wander * 2)), nr = H <= V ? 1 : Math.ceil(H / (V - wander * 2));
      opts.push({ nc, nr, hx: Math.min(20, (U - W / nc) / 2), hy: Math.min(20, (V - H / nr) / 2), bw, bh });
    }
    opts.sort((a, b) => a.nc * a.nr - b.nc * b.nr);
    return opts[0];
  }

  /**
   * Split a plate into printable tiles and mesh each one.
   * cells: [{ key (colour part), paths, top(x,y), under?(x,y), flat, solid }]; open: where seams
   * should not run. Returns { tiles, seams, plan, hidden (share of seam length outside open) }.
   */
  function cutTiles({ s, P, plate, open, cells, skin, warnings, maxZ }) {
    const bed = String(P.printer || DEFAULTS.printer).split('x').map(Number);
    const plan = planTiles(s.W, s.H, bed);
    const seamsX = [], seamsY = [];
    for (let c = 1; c < plan.nc; c++) seamsX.push(findSeam(open, s.W, s.H, 'x', (c * s.W) / plan.nc, plan.hx));
    for (let r = 1; r < plan.nr; r++) seamsY.push(findSeam(open, s.W, s.H, 'y', (r * s.H) / plan.nr, plan.hy));
    const big = G.rect(-100, -100, s.W + 100, s.H + 100);
    const leftOf = seamsX.map((pts) => [G.toC(pts.concat([[-100, s.H + 100], [-100, -100]]))]);
    const below = seamsY.map((pts) => [G.toC(pts.concat([[s.W + 100, -100], [-100, -100]]))]);
    const fix = (p) => G.union(p); // normalise orientation
    const cols = [], rows = [];
    for (let c = 0; c < plan.nc; c++) cols.push(G.difference(c < plan.nc - 1 ? fix(leftOf[c]) : big, c > 0 ? fix(leftOf[c - 1]) : []));
    for (let r = 0; r < plan.nr; r++) rows.push(G.difference(r < plan.nr - 1 ? fix(below[r]) : big, r > 0 ? fix(below[r - 1]) : []));
    const gap = plan.nc * plan.nr > 1 ? 0.1 : 0; // printing tolerance between neighbouring tiles
    const tiles = [];
    const M = root.LMPrint;
    for (let r = plan.nr - 1; r >= 0; r--) for (let c = 0; c < plan.nc; c++) {
      let area = G.intersect(cols[c], rows[r]);
      if (gap) area = G.offset(area, -gap, 'miter');
      const footprint = G.intersect(plate, area);
      if (!footprint.length) continue;
      const parts = new Map();
      const meshFor = (key) => { if (!parts.has(key)) parts.set(key, new M.Mesh()); return parts.get(key); };
      for (const cell of cells) {
        const piece = G.intersect(cell.paths, area);
        if (!piece.length) continue;
        // flat areas stay whole (no seams); sloped water is split so its surface can follow the depth
        const dens = cell.flat ? 0 : 1.0, sub = cell.flat ? Infinity : 8;
        for (const chunk of M.subdivide(piece, sub)) {
          if (cell.solid) { M.extrude(meshFor(cell.key), chunk, cell.top, () => 0, dens); continue; }
          const under = cell.under || ((x, y) => cell.top(x, y) - skin);
          M.extrude(meshFor('land'), chunk, under, () => 0, dens);
          M.extrude(meshFor(cell.key), chunk, cell.top, under, dens);
        }
      }
      const b = G.CL.Clipper.GetBounds(footprint), S = G.SCALE;
      const bbox = { x0: b.left / S, y0: b.top / S, x1: b.right / S, y1: b.bottom / S };
      const fits = (bbox.x1 - bbox.x0 <= plan.bw && bbox.y1 - bbox.y0 <= plan.bh) || (bbox.x1 - bbox.x0 <= plan.bh && bbox.y1 - bbox.y0 <= plan.bw);
      if (!fits) warnings.push(`Base tile ${tiles.length + 1} (${(bbox.x1 - bbox.x0).toFixed(0)} × ${(bbox.y1 - bbox.y0).toFixed(0)} mm) is bigger than the printer bed.`);
      const out = [];
      for (const def of PARTS) {
        const m = parts.get(def.key);
        if (!m) continue;
        const d = m.done();
        if (!d.idx.length) continue;
        out.push({ key: def.key, name: def.name, color: P.colors[def.key], mesh: d, tris: d.idx.length / 3, maxZ: maxZ(def.key) });
      }
      tiles.push({ n: tiles.length + 1, col: c + 1, row: plan.nr - r, footprint, bbox, parts: out });
    }
    const seams = seamsX.concat(seamsY);
    // how much of the seams is hidden under the wood
    let hidden = 1;
    if (seams.length) {
      const lines = seams.map((pts) => G.toC(pts));
      const inOpen = G.clipOpen(lines, open);
      const len = (ls) => ls.reduce((t, l) => { let a = 0; for (let i = 1; i < l.length; i++) a += Math.hypot(l[i].X - l[i - 1].X, l[i].Y - l[i - 1].Y); return t + a; }, 0);
      const inside = G.clipOpen(lines, plate);
      hidden = 1 - len(inOpen) / Math.max(1, len(inside));
    }
    return { tiles, seams, plan, hidden };
  }

  // ---------- the plate ----------
  /**
   * o: { s, frame, inner, board2, geom, iconsEngrave, labelsEngrave, textPaths, depthGrid, pins,
   *      buildings3d: [{ g, h (m) }] | null }
   * Returns { tiles, regions, under, open, z, colors, warnings, plan }
   */
  function build(o) {
    const s = o.s, P = Object.assign({}, DEFAULTS, s.printBase || {});
    P.colors = Object.assign({}, DEFAULTS.colors, (s.printBase && s.printBase.colors) || {});
    const warnings = [];
    const T = Math.max(1.2, +P.top || 3.2);
    const recess = Math.max(0, Math.min(T - 1, +P.recess || 0));
    const seat = T - recess;
    const skin = Math.max(0.2, Math.min(seat - 0.4, +P.skin || 0.6));
    const clear = Math.max(0, +P.clearance || 0);

    let plate = o.frame;
    if (o.pins && o.pins.length) plate = G.difference(plate, o.pins);

    // where the wood sits, and the open blocks between it
    const covered = G.intersect(G.offset(o.board2, clear, 'miter'), plate);
    let open = G.difference(plate, covered);
    open = G.dropSmall(G.clean(G.opening(open, 0.3), 0.01), 0.6);
    const under = G.difference(plate, open);

    // colour regions within the open blocks (earlier entries win)
    const g = o.geom || {};
    const cats = s.cats || {};
    const onBase = (k) => g[k] && cats[k] && cats[k].on && typeof cats[k].mode !== 'number';
    const want = {
      icons: o.iconsEngrave || [],
      labels: o.labelsEngrave || [],
      title: o.textPaths || [],
      buildings: onBase('buildings') ? g.buildings : [],
      streets: G.union([].concat(...STREET_CATS.filter(onBase).map((k) => g[k]))),
      parks: onBase('parks') ? G.intersect(g.parks, o.inner) : [],
      water: onBase('water') ? G.intersect(g.water, o.inner) : [],
    };
    const regions = {};
    let taken = [];
    for (const key of ['icons', 'labels', 'title', 'buildings', 'streets', 'parks', 'water']) {
      if (!want[key] || !want[key].length) continue;
      let r = G.intersect(want[key], open);
      if (taken.length) r = G.difference(r, taken);
      r = G.dropSmall(G.clean(r, 0.01), 0.3);
      if (!r.length) continue;
      regions[key] = r;
      taken = taken.length ? G.union(taken.concat(r)) : r;
    }
    regions.land = taken.length ? G.difference(open, taken) : open;

    // water height: sunk below the seat, optionally following the sea floor
    let waterTop = () => T;
    let depthInfo = null;
    if (regions.water && P.water !== 'level') {
      const lo = Math.max(0, +P.waterMin || 0), hiMax = seat - skin - 0.6; // keep ≥ 0.6 mm of plate under the deepest water
      let hi = Math.max(lo, +P.waterMax || lo);
      if (hi > hiMax) { hi = Math.max(lo, hiMax); warnings.push(`The deepest water was limited to ${hi.toFixed(1)} mm below the streets so the plate stays strong. Make the plate thicker for deeper water.`); }
      const flat = () => seat - lo;
      waterTop = flat;
      const grid = o.depthGrid;
      if (P.water === 'bathy' && grid) {
        const sm = root.LMBathy ? root.LMBathy.blur(grid, Math.max(1, Math.round(1.5 / Math.min(grid.cx, grid.cy))), 2) : grid;
        const { nx, ny, cx, cy, v } = sm;
        const depthAt = (x, y) => {
          const gx = Math.max(0, Math.min(nx - 1.000001, x / cx)), gy = Math.max(0, Math.min(ny - 1.000001, y / cy));
          const i = Math.floor(gx), j = Math.floor(gy), fx = gx - i, fy = gy - j;
          const a = v[j * nx + i], b = v[j * nx + i + 1], c = v[(j + 1) * nx + i], d = v[(j + 1) * nx + i + 1];
          return Math.max(0, -((a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy));
        };
        // deepest point inside the water (sampled on the grid)
        let dMax = 0;
        const S = G.SCALE, bb = G.CL.Clipper.GetBounds(regions.water);
        for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
          const x = i * cx, y = j * cy;
          if (x * S < bb.left || x * S > bb.right || y * S < bb.top || y * S > bb.bottom) continue;
          dMax = Math.max(dMax, -v[j * nx + i]);
        }
        if (dMax >= 1) {
          // square root: keeps shallow coastal shelves visible next to deep channels
          waterTop = (x, y) => seat - lo - (hi - lo) * Math.sqrt(Math.min(1, depthAt(x, y) / dMax));
          depthInfo = { max: dMax };
        } else {
          warnings.push('No depth for this water: it isn’t surveyed, and no maximum depth is known (type an assumed depth under the water options, or choose to estimate it). The water is sunk to one level.');
        }
      }
    }

    // buildings standing up: grouped by height (rounded to a 0.2 mm print layer), taller
    // groups claim their footprint first so overlapping buildings never overlap as solids
    const towers = [];
    let tallest = 0;
    if (regions.buildings && o.buildings3d && o.buildings3d.length && s.mmPerM > 0) {
      const step = 0.2, bScale = Math.max(0.05, +P.bScale || 1), bMin = Math.max(0.2, +P.bMin || 0.6);
      const groups = new Map();
      for (const b of o.buildings3d) {
        const hmm = Math.max(bMin, Math.round((b.h * s.mmPerM * bScale) / step) * step);
        if (!groups.has(hmm)) groups.set(hmm, []);
        groups.get(hmm).push(...b.g);
      }
      let left = regions.buildings;
      for (const hmm of [...groups.keys()].sort((a, b) => b - a)) {
        if (!left.length) break;
        let r = G.intersect(G.union(groups.get(hmm)), left);
        r = G.dropSmall(G.clean(r, 0.01), 0.3);
        if (!r.length) continue;
        towers.push({ paths: r, h: hmm });
        left = G.difference(left, r);
        tallest = Math.max(tallest, hmm);
      }
      // what's left (tiny slivers, or footprints the data lost) stays flat
      if (left.length) towers.push({ paths: left, h: 0 });
      const woodTop = seat + (Math.max(2, s.layers | 0) - 1) * (+s.thickness || 3);
      if (T + tallest > woodTop + 40) warnings.push(`The tallest building stands ${(T + tallest).toFixed(0)} mm off the bed, ${(T + tallest - woodTop).toFixed(0)} mm above the wood. Lower the building height scale if that's too tall.`);
    }

    // cells of the plate: [{key (colour), paths, top(x,y), under(x,y), flat, solid}]
    const cells = [{ key: 'land', paths: under, top: () => seat, flat: true, solid: true }];
    for (const key of ['land', 'water', 'parks', 'buildings', 'streets', 'title', 'icons', 'labels']) {
      if (!regions[key] || !regions[key].length) continue;
      if (key === 'water') cells.push({ key, paths: regions[key], top: waterTop, flat: !depthInfo, solid: false });
      else if (key === 'buildings' && towers.length) {
        // the walls above the blocks show, so the colour runs from the skin to the roof
        for (const t of towers) cells.push({ key, paths: t.paths, top: () => T + t.h, under: () => T - skin, flat: true, solid: false });
      } else cells.push({ key, paths: regions[key], top: () => T, flat: true, solid: key === 'land' });
    }

    const { tiles, seams, plan, hidden } = cutTiles({ s, P, plate, open, cells, skin, warnings, maxZ: (key) => (key === 'buildings' ? T + tallest : T) });
    return {
      tiles, regions, under, open, plate, seams, plan, depthInfo, warnings,
      colors: P.colors, settings: P,
      z: { top: T, seat, recess, skin, roof: T + tallest, waterLow: regions.water && P.water !== 'level' ? seat - Math.max(+P.waterMax || 0, +P.waterMin || 0) : null },
      hidden,
    };
  }

  // ---------- printed buildings through a wooden layer 1 ----------
  /**
   * o: { s, frame, inner, board2 (the lattice on top of the wood the buildings pass through),
   *      below (how many wooden layers they pass through: 1, or 2 over a water layer), pins, buildings3d: [{ g, h (m) }] }
   * Returns the same shape as build() (tiles, regions, under, open, plate, seams, plan, z, …) plus
   *   kind: 'buildings', holes (windows to cut through layer 1), count (how many windows),
   *   kept (share of the buildings' area that made it into a window).
   * z: sheet (top of the printed sheet = underside of layer 1), surface (top of layer 1), roof.
   */
  function buildInsert(o) {
    const s = o.s, P = Object.assign({}, DEFAULTS, s.printBase || {});
    P.colors = Object.assign({}, DEFAULTS.colors, (s.printBase && s.printBase.colors) || {});
    const warnings = [];
    const t = +s.thickness || 3;
    const sheet = Math.max(0.6, Math.min(3, +P.sheet || 1.2));
    const below = Math.max(1, o.below | 0 || 1);
    const surface = sheet + t * below;
    const clear = Math.max(0, +P.clearance || 0);
    const web = Math.max(0.6, +P.web || 1);
    const minHole = Math.max(0.8, +P.minHole || 1.4);

    // the sheet stops just short of the edge, so it doesn't show from above
    let plate = G.offset(o.frame, -1, 'miter');
    if (o.pins && o.pins.length) plate = G.difference(plate, G.offset(o.pins, 1));

    const all = (o.buildings3d || []).flatMap((b) => b.g);
    const fp = all.length ? G.union(all) : [];
    // windows stay a web of wood away from the streets, the border and each other
    const allowed = G.intersect(G.difference(G.offset(o.inner, -(clear + web), 'miter'), G.offset(o.board2 || [], clear + web, 'miter')), G.offset(plate, -1, 'miter'));
    const r = web / 2 + clear; // buildings closer than this pair of webs share a window
    const closeUp = (p) => G.offset(G.offset(p, r, 'round'), -r, 'round');
    let isl = fp.length ? G.intersect(closeUp(fp), allowed) : [];
    isl = G.opening(isl, minHole / 2);   // too narrow to cut cleanly
    isl = G.intersect(closeUp(isl), allowed); // pieces the opening split apart shouldn't leave a sliver of wood
    // a courtyard would be a loose piece of wood: fill it
    isl = G.union(G.components(isl).map((c) => c.outer));
    isl = G.dropSmall(G.clean(isl, 0.01), minHole * minHole);
    const count = G.components(isl).length;
    const areaOf = (p) => p.reduce((a, q) => a + G.area(q), 0);
    const fpIn = fp.length ? areaOf(G.intersect(fp, o.inner)) : 0;
    const kept = fpIn > 0 ? Math.min(1, areaOf(G.intersect(fp, isl)) / fpIn) : 0;
    if (!all.length) warnings.push('There are no buildings to print: turn on Buildings under Features (and leave them engraved or outlined, not cut into a layer).');
    else if (!count) warnings.push('None of the buildings is big enough to get its own window at this scale. Zoom in to a smaller area, or lower the narrowest window.');
    else if (kept < 0.5) warnings.push(`Only ${Math.round(kept * 100)}% of the buildings' area fits in windows here: the rest are too small, or too close to the streets. Zoom in, narrow the streets, or lower the narrowest window.`);

    // buildings stand to their real height above the wood: taller groups claim their footprint first
    const step = 0.2, bScale = Math.max(0.05, +P.bScale || 1), bMin = Math.max(0.2, +P.bMin || 0.6);
    const groups = new Map();
    for (const b of o.buildings3d || []) {
      const hmm = s.mmPerM > 0 ? Math.max(bMin, Math.round((b.h * s.mmPerM * bScale) / step) * step) : bMin;
      if (!groups.has(hmm)) groups.set(hmm, []);
      groups.get(hmm).push(...b.g);
    }
    const towers = [];
    let left = isl, tallest = 0;
    for (const hmm of [...groups.keys()].sort((a, b) => b - a)) {
      if (!left.length) break;
      let piece = G.intersect(G.union(groups.get(hmm)), left);
      piece = G.dropSmall(G.clean(piece, 0.01), 0.3);
      if (!piece.length) continue;
      towers.push({ paths: piece, h: hmm });
      left = G.difference(left, piece);
      tallest = Math.max(tallest, hmm);
    }
    // between merged buildings (and slivers the data lost): flush with the wood
    if (left.length) towers.push({ paths: left, h: 0 });
    const woodTop = surface + (Math.max(below + 1, s.layers | 0) - below) * t;
    if (surface + tallest > woodTop + 40) warnings.push(`The tallest building stands ${(surface + tallest - woodTop).toFixed(0)} mm above the top of the wood. Lower the building height scale if that's too tall.`);

    const under = G.difference(plate, isl);
    const cells = [{ key: 'buildings', paths: under, top: () => sheet, flat: true, solid: true }]
      .concat(towers.map((tw) => ({ key: 'buildings', paths: tw.paths, top: () => surface + tw.h, flat: true, solid: true })));
    const avoid = isl.length ? G.offset(isl, 1, 'round') : [];
    const { tiles, seams, plan, hidden } = cutTiles({ s, P, plate, open: avoid, cells, skin: 0, warnings, maxZ: () => surface + tallest });
    for (const tile of tiles) for (const part of tile.parts) part.name = 'Buildings';
    return {
      kind: 'buildings', below, tiles, regions: { buildings: isl }, under, open: avoid, plate, seams, plan, depthInfo: null, warnings,
      colors: P.colors, settings: P, holes: isl.length ? G.offset(isl, clear, 'round') : [], count, kept,
      z: { sheet, surface, roof: surface + tallest, top: surface + tallest },
      hidden,
    };
  }

  // ---------- files ----------
  /** Parts moved so the tile's corner sits at the origin (slicers centre them anyway). */
  function atOrigin(tile) {
    const dx = tile.bbox.x0, dy = tile.bbox.y0;
    return tile.parts.map((p) => {
      const pos = Float32Array.from(p.mesh.pos);
      for (let i = 0; i < pos.length; i += 3) { pos[i] -= dx; pos[i + 1] -= dy; }
      return Object.assign({}, p, { mesh: { pos, idx: p.mesh.idx } });
    });
  }

  const tileName = (base, t) => { const nm = base.kind === 'buildings' ? 'buildings' : 'base'; return base.tiles.length > 1 ? `${nm}-tile-${t.n}-of-${base.tiles.length}` : nm; };

  /**
   * AMS slot per colour part, the same in every tile: parts that share a colour share
   * a slot, numbered in the order of PARTS (land first).
   */
  function slots(base) {
    const used = new Set(base.tiles.flatMap((t) => t.parts.map((p) => p.key)));
    const byColor = new Map(), out = {};
    for (const def of PARTS) {
      if (!used.has(def.key)) continue;
      const c = String(base.colors[def.key]).toUpperCase();
      if (!byColor.has(c)) byColor.set(c, byColor.size + 1);
      out[def.key] = byColor.get(c);
    }
    return out;
  }

  /** Add the print files to a ZIP folder; returns the file names for the instructions. */
  async function addToZip(folder, base, meta, onStatus) {
    const files = [];
    const slot = slots(base);
    for (const t of base.tiles) {
      onStatus && onStatus(`Writing printed ${base.kind === 'buildings' ? 'buildings' : 'base'}${base.tiles.length > 1 ? ` tile ${t.n} of ${base.tiles.length}` : ''}…`);
      const parts = atOrigin(t).map((p) => Object.assign(p, { slot: slot[p.key] }));
      const nm = tileName(base, t);
      folder.file(`print/${nm}.3mf`, await root.LMPrint.threeMF(parts, `${meta.place} - ${nm.replace(/-/g, ' ')}`));
      folder.file(`print/stl/${nm}-single-colour.stl`, root.LMPrint.stl(parts, nm));
      if (parts.length > 1) parts.forEach((p) => folder.file(`print/stl/${nm}-${p.key}.stl`, root.LMPrint.stl([p], `${nm} ${p.name}`)));
      files.push({ tile: t, mf: `print/${nm}.3mf` });
    }
    return files;
  }

  /** Top-down picture of the plate: colours, tile seams and numbers. */
  function previewSVG(base, s, opts) {
    const o = opts || {};
    const { W, H } = s;
    const f = (v) => (Math.round(v * 100) / 100).toString();
    const d = (paths, closed) => paths.map((p) => 'M' + p.map((q) => `${f(q.X / G.SCALE)} ${f(H - q.Y / G.SCALE)}`).join('L') + (closed === false ? '' : 'Z')).join('');
    const sw = Math.max(W, H) / 500;
    const out = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -2 ${f(W + 4)} ${f(H + 4)}" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">`];
    const shade = (hex, k) => { const n = parseInt(hex.slice(1), 16); return `rgb(${[(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(v * k)).join(',')})`; };
    out.push(`<path d="${d(base.under)}" fill="${base.kind === 'buildings' ? '#8f8a80' : shade(base.colors.land, 0.86)}" fill-rule="evenodd"/>`);
    for (const def of PARTS) {
      const r = base.regions[def.key];
      if (r && r.length) out.push(`<path d="${d(r)}" fill="${base.colors[def.key]}" fill-rule="evenodd"/>`);
    }
    if (o.wood && o.board2) out.push(`<path d="${d(o.board2)}" fill="${o.wood}" fill-opacity=".9" fill-rule="evenodd"/>`);
    if (base.seams.length) {
      const lines = G.clipOpen(base.seams.map((p) => G.toC(p)), base.plate);
      out.push(`<path d="${d(lines, false)}" fill="none" stroke="#ff3b6b" stroke-width="${f(sw * 1.6)}" stroke-dasharray="${f(sw * 5)} ${f(sw * 3)}"/>`);
    }
    if (base.tiles.length > 1) {
      for (const t of base.tiles) {
        const cx = (t.bbox.x0 + t.bbox.x1) / 2, cy = H - (t.bbox.y0 + t.bbox.y1) / 2, r = Math.max(W, H) / 40;
        out.push(`<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r)}" fill="#07121d" fill-opacity=".8"/><text x="${f(cx)}" y="${f(cy + r * 0.38)}" font-family="sans-serif" font-weight="700" font-size="${f(r * 1.1)}" text-anchor="middle" fill="#fff">${t.n}</text>`);
      }
    }
    out.push('</svg>');
    return out.join('');
  }

  root.LMPrintBase = { DEFAULTS, PARTS, build, buildInsert, addToZip, previewSVG, tileName, planTiles, findSeam, slots };
})(typeof window !== 'undefined' ? window : globalThis);
