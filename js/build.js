/*
 * build.js — turn categorized map features into a stack of laser-cut layers.
 *
 * Layer model (layers numbered 1 = bottom … N = top):
 *   Every category is given a "depth" d (1…N-1). Its shapes are cut out of
 *   every layer ABOVE d, so you look down through the stack and see layer d.
 *     board[1] = the full shape (solid backer)
 *     board[k] = shape − (all features with depth < k)
 *   Because the holes only grow as k increases, each layer's pieces always sit
 *   fully on top of the layer below.
 *   Categories set to "engrave" are raster-engraved onto whichever layer's
 *   surface is visible where they are; "outline" scores just their edge.
 *
 * Lattice style (s.style === 'lattice') flips this: the STREETS are the wood.
 *   board[1] = solid backer (when N ≥ 2)
 *   board[k] = border rim ∪ (all features raised to layer ≥ k)
 *   Major roads can be raised higher than local streets for a hierarchy.
 *   Water can have its own layer (water mode 'base', N ≥ 3): board[1] is then the
 *   water, board[2] the land (the backer with the water cut out, keeping wood under
 *   bridges), and the lattice starts on layer 3.
 *
 * Topographic style (s.style === 'topo') uses the blocks model, with the land
 * itself as the feature that gets cut away: board[k] loses every area lower
 * than its contour level, so higher ground stands on more boards. Water sits
 * below the lowest land (flat, or in depth bands), and streets are engraved.
 */
(function (root) {
  'use strict';
  const G = root.LMGeom;

  const DEFAULT_CATS = {
    water: { on: true }, parks: { on: true }, roads_major: { on: true }, roads_minor: { on: true },
    roads_service: { on: true }, paths: { on: false }, rail: { on: true }, buildings: { on: false },
  };

  /** Is water its own bottom layer here (lattice style, water mode 'base')? */
  const waterBase = (s) => s.style === 'lattice' && s.layers >= 3 && !!(s.cats && s.cats.water && s.cats.water.on && s.cats.water.mode === 'base');

  /**
   * Sensible default treatment for each category given the number of layers and style.
   * opts.waterBase: the lattice keeps water on its own bottom layer, so the streets start on layer 3.
   */
  function defaultModes(n, style, opts) {
    if (style === 'lattice') {
      const top = n;
      const wb = !!(opts && opts.waterBase) && n >= 3;
      const lo = wb ? 3 : n >= 2 ? 2 : 1;
      return {
        water: wb ? 'base' : 'outline', parks: 'outline', buildings: 'engrave',
        roads_major: top, roads_minor: Math.max(lo, n - 1), roads_service: Math.max(lo, n - 1),
        paths: lo, rail: Math.max(lo, n - 1),
      };
    }
    if (style === 'topo') {
      const e = 'engrave';
      return { water: n >= 3 ? 1 : 'outline', parks: 'outline', roads_major: e, roads_minor: e, roads_service: e, paths: e, rail: e, buildings: e };
    }
    if (n <= 1) return { water: 'engrave', parks: 'engrave', roads_major: 'engrave', roads_minor: 'engrave', roads_service: 'engrave', paths: 'engrave', rail: 'engrave', buildings: 'engrave' };
    if (n === 2) return { water: 1, parks: 'engrave', roads_major: 1, roads_minor: 1, roads_service: 1, paths: 1, rail: 1, buildings: 'engrave' };
    if (n === 3) return { water: 1, parks: 2, roads_major: 2, roads_minor: 2, roads_service: 2, paths: 2, rail: 2, buildings: 'engrave' };
    if (n === 4) return { water: 1, parks: 3, roads_major: 2, roads_minor: 2, roads_service: 2, paths: 3, rail: 2, buildings: 'engrave' };
    // 5+
    return { water: 1, parks: n - 1, roads_major: 2, roads_minor: 3, roads_service: 3, paths: n - 1, rail: 2, buildings: 'engrave' };
  }

  /** Width and height of a custom outline's shape (any units), from its rings. */
  function outlineAspect(o) {
    if (!o || !o.rings || !o.rings.length) return [1, 1];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const r of o.rings) for (const [x, y] of r) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    return [x1 - x0, y1 - y0, x0, y0];
  }
  /**
   * A custom outline (rings from the icon library, y up) fitted inside W × H and centred.
   * The map has to be one piece, so only the largest part is kept, without its holes.
   */
  function customFrame(s) {
    const { W, H } = s;
    const [bw, bh, x0, y0] = outlineAspect(s.outline);
    if (!(bw > 0 && bh > 0) || !s.outline || !s.outline.rings || !s.outline.rings.length) return G.rect(0, 0, W, H);
    const k = Math.min(W / bw, H / bh), ox = (W - bw * k) / 2, oy = (H - bh * k) / 2;
    const paths = s.outline.rings.map((r) => G.toC(r.map(([x, y]) => [ox + (x - x0) * k, oy + (y - y0) * k])));
    const parts = G.components(G.unionEvenOdd(paths)).sort((a, b) => b.area - a.area);
    return parts.length ? G.union([parts[0].outer]) : G.rect(0, 0, W, H);
  }
  /** The custom outline as plain rings in mm (y up), for drawing it on the map. */
  const outlineRings = (s) => customFrame(s).map(G.fromC);

  function makeFrame(s) {
    const { W, H } = s;
    if (s.shape === 'custom') return customFrame(s);
    if (s.shape === 'circle') return G.circle(W / 2, H / 2, Math.min(W, H) / 2);
    if (s.shape === 'hex') return G.hexagon(W / 2, H / 2, W, H);
    return G.rect(0, 0, W, H);
  }

  /** Geometry (Clipper paths, clipped to frame) for every category. */
  function categoryGeometry(data, s, frame, onStatus) {
    const { W, H } = s;
    const margin = 6;
    const box = [-margin, -margin, W + margin, H + margin];
    const tol = 0.04; // mm simplification tolerance
    const out = {};
    const cats = Object.keys(s.cats).filter((k) => s.cats[k].on && s.cats[k].mode !== 'off');

    for (const cat of cats) {
      onStatus && onStatus(`Shaping ${cat.replace('_', ' ')}…`);
      let polys = [];
      // line features -> stroked polygons, grouped by width
      const byWidth = new Map();
      for (const f of (data.lines[cat] || [])) {
        if (f.aisle && !s.aisles) continue; // parking aisles and driveways, unless asked for
        let w = f.width * s.widthScale;
        if (s.style === 'lattice') w = Math.max(s.minStrip || 1.2, w); // wood strips must be strong enough
        w = Math.round(w * 100) / 100;
        for (const piece of G.clipPolyline(f.pts, box)) {
          const simp = G.simplify(piece, tol);
          if (!byWidth.has(w)) byWidth.set(w, []);
          byWidth.get(w).push(G.toC(simp));
        }
      }
      for (const [w, lines] of byWidth) polys = polys.concat(G.strokeLines(lines, w));
      // area features (each feature = rings, even-odd for multipolygon holes)
      const areaPolys = [];
      for (const rings of (data.areas[cat] || [])) {
        const cr = rings.map((r) => G.toC(G.simplify(r, tol))).filter((r) => r.length >= 3);
        if (!cr.length) continue;
        if (cr.length === 1) areaPolys.push(cr[0]);
        else areaPolys.push(...G.unionEvenOdd(cr));
      }
      polys = polys.concat(areaPolys);
      if (cat === 'water' && data.coast && data.coast.length) {
        const { sea } = G.seaFromCoastline(data.coast, W, H);
        polys = polys.concat(sea);
      }
      let geom = G.intersect(G.union(polys), frame);
      geom = G.dropSmall(G.clean(geom, 0.01), 0.05);
      out[cat] = geom;
    }
    return out;
  }

  /** The area the map fills: the shape minus its border (wider where the title goes). */
  function innerFrame(s, frame) {
    const bd = root.LMText ? root.LMText.bands(s) : { top: s.border, bottom: s.border, uniform: s.border };
    if (s.shape === 'rect') {
      const b = Math.max(0, s.border || 0);
      if (b <= 0 && bd.top <= 0 && bd.bottom <= 0) return frame;
      return G.rect(b, bd.bottom, s.W - b, s.H - bd.top);
    }
    if (s.shape === 'hex') { // widen only the flat edge that carries the text
      const b = Math.max(0, s.border || 0);
      const base = b > 0 ? G.offset(frame, -b, 'miter') : frame;
      if (bd.top <= b && bd.bottom <= b) return base;
      return G.intersect(base, G.rect(0, bd.bottom, s.W, s.H - bd.top));
    }
    if (s.shape === 'custom') { // even border inside the outline; the title sits on its own solid plate
      const b = Math.max(0, s.border || 0);
      const plate = root.LMText && root.LMText.plate ? root.LMText.plate(s, frame) : [];
      if (b <= 0 && !plate.length) return frame;
      const base = b > 0 ? G.offset(frame, -b) : frame;
      return plate.length ? G.difference(base, plate) : base;
    }
    return bd.uniform > 0 ? G.offset(frame, -bd.uniform, 'miter') : frame;
  }

  function pinHoles(s) {
    if (!s.pins || !s.pins.on || s.shape !== 'rect') return [];
    const r = s.pins.d / 2, c = s.border / 2;
    if (s.border < s.pins.d + 2) return [];
    return [[c, c], [s.W - c, c], [s.W - c, s.H - c], [c, s.H - c]]
      .map(([x, y]) => G.circle(x, y, r, 48)[0]);
  }

  /**
   * Build the layer stack.
   * Returns { frame, layers: [{n, board, cut, score, engrave, pieces}], warnings }
   */
  function buildLayers(data, s, onStatus) {
    const N = Math.max(1, s.layers | 0);
    const frame = makeFrame(s);
    const inner = innerFrame(s, frame);
    const hasRim = inner !== frame;
    const geom = categoryGeometry(data, s, frame, onStatus);
    const warnings = [];
    const pins = pinHoles(s);
    const minArea = Math.max(3, (s.minDetail * 3) ** 2); // mm² — smaller pieces would just fall through the honeycomb

    const depthOf = (cat) => {
      const m = s.cats[cat] && s.cats[cat].mode;
      if (typeof m === 'string' && m.startsWith('depth:')) return Math.min(+m.slice(6), N - 1);
      return typeof m === 'number' ? Math.min(m, N - 1) : null;
    };
    const isDepthMode = (cat) => typeof (s.cats[cat] && s.cats[cat].mode) === 'string' && s.cats[cat].mode.startsWith('depth:');

    // water depth, measured down from each water body's own surface
    const B = root.LMBathy;
    let depthGrid = null, lakes = [];
    if (data.bedGrid && geom.water && geom.water.length) {
      onStatus && onStatus('Working out water depth…');
      const sea = data.coast && data.coast.length ? G.intersect(G.seaFromCoastline(data.coast, s.W, s.H).sea, frame) : [];
      const bodies = (data.waterBodies || []).filter((b) => b.name || b.maxDepth).map((b) => ({
        name: b.name, maxDepth: b.maxDepth || null,
        paths: G.unionEvenOdd(b.rings.map((r) => G.toC(r)).filter((r) => r.length >= 3)),
      }));
      const d = s.depth || {};
      const df = B.depthField(data.bedGrid, geom.water, { sea, bodies, estimate: d.unknown !== 'flat', assumed: +d.assumed || 0 });
      depthGrid = df.grid; lakes = df.lakes;
    }

    // water depth bands: deeper water is cut down to lower layers
    const extraCuts = [];
    let depthInfo = null;
    if (isDepthMode('water') && geom.water && N > 1) {
      const T = depthOf('water');
      depthInfo = { T, thresholds: [], max: 0, lakes };
      if (!depthGrid) {
        warnings.push('Water-depth data is not loaded yet — press the build button to download it.');
      } else {
        onStatus && onStatus('Contouring water depth…');
        const grid = B.blur(depthGrid, Math.round(1.2 / Math.min(depthGrid.cx, depthGrid.cy)), 3);
        const stats = B.depthStats(grid);
        const d = s.depth || {};
        const th = d.method === 'custom'
          ? B.parseThresholds(d.custom).slice(0, T - 1)
          : B.autoThresholds(stats, T, d.method === 'even' ? 'even' : 'balanced');
        depthInfo.max = stats.max;
        depthInfo.thresholds = th;
        depthInfo.grid = grid;
        th.forEach((t, i) => {
          const reg = G.intersect(B.regionBelow(grid, -t), geom.water);
          if (reg.length) extraCuts.push({ depth: T - 1 - i, geom: reg });
        });
        if (stats.count < 20 || stats.max < 1) {
          warnings.push(d.unknown === 'flat'
            ? 'No surveyed depth for this water, so it is cut as one level. Choose “Estimate from the shoreline” to give it depth bands.'
            : 'No depth for this water: it isn’t surveyed, and no maximum depth is known. Type an assumed maximum depth to estimate it from the shoreline.');
        } else if (th.length < T - 1) warnings.push(`Only ${th.length + 1} distinct depth band${th.length ? 's' : ''} could be made here (max depth ≈ ${stats.max.toFixed(0)} m).`);
      }
    }

    // topographic relief: land below each contour level is cut out of the boards above it
    const topo = s.style === 'topo';
    const topoCuts = [];      // { k: first board it is cut from, geom }
    const minorLines = {};    // layer → extra contour lines to score
    let topoInfo = null;
    if (topo) {
      const T = s.topo || {};
      const L0 = (s.cats.water && s.cats.water.on && geom.water && geom.water.length && depthOf('water')) || 0; // layers taken by water
      const bands = N - L0; // land bands on layers L0+1 … N
      topoInfo = { L0, bands, thresholds: [], min: 0, max: 0 };
      if (!data.elevGrid) warnings.push('Elevation data is not loaded yet — press the build button to download it.');
      else if (bands < 2) warnings.push(`Add more layers: the water uses ${L0 > 1 ? `layers 1–${L0}` : 'layer 1'}, which leaves ${bands < 1 ? 'nothing' : 'one layer'} for the land, so it can't show any hills.`);
      else {
        onStatus && onStatus('Contouring the land…');
        const g0 = data.elevGrid;
        const r = Math.round((T.smooth == null ? 1.5 : +T.smooth) / Math.min(g0.cx, g0.cy));
        const grid = r >= 1 ? B.blur(g0, r, 3) : g0;
        // elevation statistics over the land inside the map
        const inMap = B.maskOf(inner, grid);
        const wet = geom.water && geom.water.length ? B.maskOf(geom.water, grid) : null;
        const vals = [];
        for (let k = 0; k < grid.v.length; k++) if (inMap[k] && !(wet && wet[k])) vals.push(grid.v[k]);
        vals.sort((a, b) => a - b);
        if (vals.length) { topoInfo.min = vals[0]; topoInfo.max = vals[vals.length - 1]; }
        const th = T.method === 'custom'
          ? B.parseLevels(T.custom).filter((t) => t > topoInfo.min && t < topoInfo.max).slice(0, bands - 1)
          : B.levelThresholds(vals, bands, T.method === 'even' ? 'even' : 'balanced');
        topoInfo.thresholds = th;
        th.forEach((t, i) => {
          const reg = G.intersect(B.regionBelow(grid, t), inner);
          if (reg.length) topoCuts.push({ k: L0 + 2 + i, geom: reg });
        });
        // finer contour lines, scored between the cut levels
        const minor = Math.max(0, Math.min(6, T.minor | 0));
        if (minor && th.length) {
          const edges = [topoInfo.min, ...th, topoInfo.max];
          for (let b = 0; b + 1 < edges.length; b++) {
            const layer = L0 + 1 + b, lines = [];
            for (let m = 1; m <= minor; m++) lines.push(...B.contourLines(grid, edges[b] + ((edges[b + 1] - edges[b]) * m) / (minor + 1)));
            minorLines[layer] = (minorLines[layer] || []).concat(lines);
          }
        }
        if (vals.length && topoInfo.max - topoInfo.min < 2) warnings.push('This area is almost flat, so the contour layers have little to show. Try a hillier area, or a larger one.');
        else if (th.length < bands - 1) warnings.push(`Only ${th.length + 1} distinct height band${th.length ? 's' : ''} could be made here (${Math.round(topoInfo.min)}–${Math.round(topoInfo.max)} m), so the top layer${bands - th.length - 1 > 1 ? 's are' : ' is'} the same as the one below.`);
      }
      // the same finer lines through the depth bands
      const minor = Math.max(0, Math.min(6, (s.topo || {}).minor | 0));
      if (minor && depthInfo && depthInfo.grid && depthInfo.thresholds.length) {
        const edges = [0, ...depthInfo.thresholds, depthInfo.max];
        for (let b = 0; b + 1 < edges.length; b++) {
          const layer = depthInfo.T - b, lines = [];
          for (let m = 1; m <= minor; m++) lines.push(...B.contourLines(depthInfo.grid, -(edges[b] + ((edges[b + 1] - edges[b]) * m) / (minor + 1))));
          minorLines[layer] = (minorLines[layer] || []).concat(lines);
        }
      }
    }
    if (depthInfo) delete depthInfo.grid;

    // placed icons
    const lattice = s.style === 'lattice';
    const wb = lattice && waterBase(s);
    const landK = wb ? 2 : 1; // the layer the land shows on, under the lattice
    if (wb && !(geom.water && geom.water.length)) warnings.push('Water is set to its own layer, but there is no water here, so that layer is a plain board.');
    const icons = iconGeometry(s, frame, N);

    // boards
    onStatus && onStatus('Cutting layers…');
    const boards = lattice ? latticeBoards(geom, icons, s, N, frame, inner, minArea, warnings) : [null, frame];
    for (let k = 2; k <= N && !lattice; k++) {
      let holes = [];
      for (const cat of Object.keys(geom)) {
        const d = depthOf(cat);
        if (d !== null && d < k) holes = holes.concat(geom[cat]);
      }
      for (const ic of icons.cut) if (ic.depth < k) holes = holes.concat(ic.geom);
      for (const ec of extraCuts) if (ec.depth < k) holes = holes.concat(ec.geom);
      for (const tc of topoCuts) if (tc.k <= k) holes = holes.concat(tc.geom);
      holes = G.intersect(G.union(holes), inner);
      let board = G.difference(frame, holes);
      board = G.opening(board, s.minDetail / 2);
      if (hasRim) board = G.union(board, G.difference(frame, inner)); // keep the rim crisp
      if (icons.raised.length) board = G.union(board, icons.raised); // raised icons stay solid all the way up
      if (k === N && icons.halo.length) board = G.difference(board, icons.halo); // gap around raised icons on top
      board = G.intersect(board, boards[k - 1]);
      board = G.dropSmall(G.clean(board, 0.01), minArea);
      boards.push(board);
    }
    boards.push([]); // board[N+1] = nothing

    // title text on the border
    const text = root.LMText ? root.LMText.geometry(s) : { paths: [], warnings: [] };
    warnings.push(...text.warnings);
    const textCut = text.paths.length && s.label.mode === 'cut' && N >= 2;
    const logo = logoGeometry(s, text.paths, warnings);
    if (textCut) for (let k = 2; k <= N; k++) boards[k] = G.difference(boards[k], text.paths);
    // wood that was already cut (read back from an earlier ZIP): use it exactly as cut
    const wood = lattice && s.wood ? s.wood : null;
    if (wood) for (let k = 2; k <= N; k++) if (wood.layers[k]) boards[k] = wood.layers[k].board;

    // printed buildings through a wooden layer 1: cut a window for each group of buildings
    const P = s.printBase;
    let insert = null;
    if (lattice && N >= 2 && P && P.on && P.kind === 'buildings' && root.LMPrintBase && root.LMPrint) {
      onStatus && onStatus('Fitting the printed buildings…');
      insert = root.LMPrintBase.buildInsert({ s, frame, inner, board2: boards[landK + 1], below: landK, pins, buildings3d: buildingFootprints(data, s, inner) });
      warnings.push(...insert.warnings);
      if (insert.holes.length) for (let k = 1; k <= landK; k++) boards[k] = G.difference(boards[k], insert.holes);
    }

    // where the loose pieces of each board go: engraved on the board below, just inside
    // their outline so the mark is hidden once they're glued down
    const marksFor = (k) => {
      if (s.placeMarks === false || k >= N) return { paths: [], n: 0 };
      const comps = G.components(boards[k + 1]);
      if (comps.length <= 1) return { paths: [], n: 0 };
      let main = comps[0];
      for (const c of comps) if (c.area > main.area) main = c;
      // a piece stacked on one of the same shape (a building two layers tall) needs no mark
      const below = G.components(boards[k]).sort((a, b) => a.area - b.area);
      const sameBelow = (c) => {
        let lo = 0, hi = below.length;
        while (lo < hi) { const m = (lo + hi) >> 1; if (below[m].area < c.area) lo = m + 1; else hi = m; }
        for (let i = lo; i < below.length && below[i].area <= c.area / 0.85; i++) if (G.CL.Clipper.PointInPolygon(c.outer[0], below[i].outer)) return true;
        return false;
      };
      const loose = comps.filter((c) => c !== main && !sameBelow(c));
      if (!loose.length) return { paths: [], n: 0 };
      // a 1.5 mm band inside the outline: small pieces get a solid patch, big ones just a border
      const shape = loose.flatMap((c) => [c.outer, ...c.holes]);
      const band = G.difference(G.offset(shape, -0.5, 'miter'), G.offset(shape, -2, 'miter'));
      return { paths: G.dropSmall(G.intersect(band, boards[k]), 0.3), n: loose.length };
    };

    const layers = [];
    for (let k = 1; k <= N; k++) {
      onStatus && onStatus(`Preparing layer ${k} of ${N}…`);
      const visible = G.difference(boards[k], boards[k + 1]);
      // engraving
      // map features and icons stay inside the map; only the title belongs on the rim
      const mapVisible = hasRim ? G.intersect(visible, inner) : visible;
      let eng = [];
      for (const cat of Object.keys(geom)) {
        const c = s.cats[cat];
        const d = depthOf(cat);
        if (c.mode === 'engrave' || (!lattice && c.shade && (d === k || (isDepthMode(cat) && k <= d)))) eng = eng.concat(G.intersect(geom[cat], mapVisible));
      }
      if (icons.engrave.length) eng = eng.concat(G.intersect(icons.engrave, mapVisible));
      if (text.paths.length && !textCut) eng = eng.concat(G.intersect(text.paths, visible));
      if (logo.length) eng = eng.concat(G.intersect(logo, visible));
      const marks = marksFor(k);
      if (marks.paths.length) eng = eng.concat(marks.paths);
      eng = eng.length ? G.dropSmall(G.clean(G.union(eng), 0.01), 0.1) : [];
      // keep engraving clear of the windows for printed buildings: a sliver of a building's edge beside one looks like a smudge
      if (k <= landK && insert && insert.holes.length && eng.length) eng = G.dropSmall(G.difference(eng, G.offset(insert.holes, 0.6, 'round')), 0.1);
      // alignment guides: outline of the next layer's holes, scored lightly
      let score = [];
      if (s.guides && k < N) {
        const nextHoles = G.difference(boards[k], boards[k + 1]);
        const lines = nextHoles.map((p) => p.concat([p[0]]));
        const safe = G.offset(boards[k], -0.25, 'miter');
        score = G.clipOpen(lines, safe).filter((l) => l.length >= 2);
      }
      // "outline" features: score their edges where they're visible
      const outlined = Object.keys(geom).filter((cat) => s.cats[cat].mode === 'outline' || (lattice && isDepthMode(cat)));
      let outline = [];
      // in lattice style outlined features live on the backer (the land, over a water layer); never score across the rim
      if (outlined.length && (!lattice || k === landK)) {
        const safeV = G.offset(G.intersect(visible, inner), -0.2, 'miter');
        for (const cat of outlined) {
          const lines = G.dropSmall(geom[cat], 80).map((p) => p.concat([p[0]])); // skip tiny patches — they just add clutter
          outline = outline.concat(G.clipOpen(lines, safeV).filter((l) => l.length >= 2));
        }
        score = score.concat(outline);
      }
      // topographic style: finer contour lines scored across this layer's visible band
      if (minorLines[k] && minorLines[k].length) {
        let area = G.offset(G.intersect(visible, inner), -0.3, 'miter');
        if (topoInfo && !topoInfo.L0 && geom.water) area = G.difference(area, geom.water); // water isn't cut: land lines stop at its edge
        score = score.concat(G.clipOpen(minorLines[k], area).filter((l) => l.length >= 2));
      }
      const cut = boards[k].concat(pins);
      const w = wood && wood.layers[k];
      layers.push(w
        ? { n: k, board: boards[k], visible, cut: w.cut, score: w.score, outline: [], engrave: w.engrave, pieces: countPieces(boards[k]), fromZip: true }
        : { n: k, board: boards[k], visible, cut, score, outline, engrave: eng, pieces: countPieces(boards[k]), marks: marks.paths.length ? marks.n : 0 });
    }
    // 3D-printed backer: layer 1 becomes a coloured plate instead of a board
    let base = insert;
    if (!insert && lattice && !wb && N >= 2 && P && P.on && P.kind !== 'buildings' && root.LMPrintBase && root.LMPrint) {
      onStatus && onStatus('Shaping the printed base…');
      base = root.LMPrintBase.build({
        s, frame, inner, board2: boards[2], geom, iconsEngrave: icons.engraveText.length ? G.difference(icons.engrave, icons.engraveText) : icons.engrave,
        labelsEngrave: icons.engraveText,
        textPaths: text.paths, depthGrid, pins, buildings3d: buildingFootprints(data, s, inner),
      });
      warnings.push(...base.warnings);
      Object.assign(layers[0], { printed: true, engrave: [], score: [], outline: [], cut: [] });
    }
    const empty = lattice ? [] : layers.filter((l) => l.n > 1 && l.board.length <= 1 && s.border <= 0);
    if (!lattice && N > 1 && !topoCuts.length && !Object.keys(geom).some((c) => depthOf(c) !== null) && !(s.icons || []).some((i) => i.mode !== 'engrave')) {
      warnings.push('No feature is set to cut through any layer, so the upper layers are plain blanks. Assign at least one feature to a layer depth.');
    }
    if (empty.length) warnings.push('Some layers ended up with almost nothing cut out.');
    return { frame, inner, layers, warnings, geom, depthInfo, topoInfo, lakes, base };
  }

  /**
   * Footprints with real heights for a printed base that stands buildings up (or prints only
   * the buildings): [{ g: Clipper paths, h: metres }], or null when it shows them flat.
   */
  function buildingFootprints(data, s, inner) {
    const P = s.printBase, c = s.cats.buildings;
    if (!P || (P.buildings !== 'real' && P.kind !== 'buildings') || !c || !c.on || typeof c.mode === 'number') return null;
    if (P.kind !== 'buildings' && !(s.mmPerM > 0)) return null;
    const hs = data.buildingHeights || [];
    const out = [];
    (data.areas.buildings || []).forEach((rings, i) => {
      const cr = rings.map((r) => G.toC(G.simplify(r, 0.04))).filter((r) => r.length >= 3);
      if (!cr.length) return;
      const g = G.intersect(cr.length === 1 ? [cr[0]] : G.unionEvenOdd(cr), inner);
      if (g.length) out.push({ g, h: hs[i] || 8 });
    });
    return out;
  }

  /**
   * A logo engraved on the frame: s.logo = { rings (unit box, y up), size (mm tall), pos }.
   * pos is 'bottom-right', 'bottom-left', 'top-right' or 'top-left': the logo sits in that
   * edge's border, lined up with the map's side edge, and shrinks to fit the border.
   */
  function logoGeometry(s, textPaths, warnings) {
    const L = s.logo;
    if (!L || !Array.isArray(L.rings) || !L.rings.length) return [];
    if (s.shape !== 'rect') { warnings.push('A logo on the frame needs a rectangular map.'); return []; }
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const r of L.rings) for (const [u, v] of r) { u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    const bd = root.LMText ? root.LMText.bands(s) : { top: s.border, bottom: s.border };
    const top = /^top/.test(L.pos), right = !/left$/.test(L.pos);
    const band = top ? bd.top : bd.bottom;
    const pad = Math.max(1, band * 0.14);
    const want = Math.max(2, +L.size || 12), room = band - 2 * pad;
    if (room < 3) { warnings.push('There is no room on the frame for the logo. Widen the border, or put the title on that edge.'); return []; }
    const h = Math.min(want, room), k = h / (v1 - v0), w = (u1 - u0) * k;
    if (h < want - 0.05) warnings.push(`The logo was made ${h.toFixed(1)} mm tall to fit the border.`);
    const side = Math.max(4, s.border || 0);
    const x0 = right ? s.W - side - w : side, y0 = top ? s.H - band + (band - h) / 2 : (band - h) / 2;
    const rings = L.rings.map((r) => G.toC(r.map(([u, v]) => [x0 + (u - u0) * k, y0 + (v - v0) * k])));
    const geom = G.intersect(G.union(rings), G.rect(0, 0, s.W, s.H));
    if (textPaths && textPaths.length && G.intersect(G.rect(x0 - 2, y0 - 1, x0 + w + 2, y0 + h + 1), textPaths).length) {
      warnings.push('The logo runs into the title. Make the title smaller or move the logo to the other corner.');
    }
    return geom;
  }

  /**
   * Icons placed by the user: s.icons = [{type, size, mode, x, y}] (x,y in mm).
   * mode 'raised'  -> solid on every layer, separated from its surroundings on
   *                   the top layer by a small gap so it stands out
   * mode number d  -> cut out down to layer d (like a map feature)
   * mode 'engrave' -> raster-engraved on the visible surface
   */
  /**
   * A solid outline for an icon: the icon widened by `border` mm with its gaps and holes filled,
   * closed further (up to half the icon's size) until its parts join into one piece.
   */
  function silhouette(geom, size, border) {
    const fill = (p) => G.union(G.components(p).map((c) => c.outer));
    let sil = fill(G.offset(geom, border, 'round'));
    for (let r = border; G.components(sil).length > 1 && r <= size / 2; r += border) {
      sil = fill(G.offset(G.offset(fill(G.offset(geom, border, 'round')), r, 'round'), -r, 'round'));
    }
    return sil;
  }

  function iconGeometry(s, frame, N) {
    const out = { raised: [], halo: [], cut: [], engrave: [], solid: [], engraveText: [] };
    const gap = Math.max(0.8, s.minDetail * 1.5);
    for (const ic of s.icons || []) {
      if (!root.LMIcons || !(ic.size > 0)) continue;
      const rings = root.LMIcons.iconRings(ic.type, ic.size, ic.x, ic.y, ic).map(G.toC);
      const geom = G.intersect(G.unionEvenOdd(rings), frame);
      if (!geom.length) continue;
      let mode = ic.mode;
      if (s.style === 'lattice') {
        // lattice: icons are solid wood pieces joined into the street network
        if (mode === 'engrave') { out.engrave = out.engrave.concat(geom); if (ic.type === 'text') out.engraveText = out.engraveText.concat(geom); }
        else out.solid.push({ level: mode === 'raised' ? N : Math.max(N >= 2 ? 2 : 1, Math.min(+mode, N)), geom,
          base: ic.outline ? silhouette(geom, ic.size, Math.max(1.5, s.minStrip || 1.2)) : null, gap: ic.gap !== false });
        continue;
      }
      if (N === 1 && mode !== 'engrave') mode = 'engrave';
      if (mode === 'raised') {
        const filled = G.union(geom.filter((p) => G.CL.Clipper.Area(p) > 0));
        out.raised = out.raised.concat(geom);
        out.halo = out.halo.concat(G.difference(G.offset(filled, gap, 'round'), geom));
      } else if (typeof mode === 'number') {
        out.cut.push({ depth: Math.min(mode, N - 1), geom });
      } else {
        out.engrave = out.engrave.concat(geom);
        if (ic.type === 'text') out.engraveText = out.engraveText.concat(geom);
      }
    }
    if (out.raised.length) out.raised = G.union(out.raised);
    if (out.halo.length) out.halo = G.difference(G.intersect(G.union(out.halo), frame), out.raised);
    return out;
  }

  /** Boards for the lattice style (index 1…N, plus an empty N+1). */
  function latticeBoards(geom, icons, s, N, frame, inner, minArea, warnings) {
    const wb = waterBase(s);
    const lo = wb ? 3 : N >= 2 ? 2 : 1;
    const levelOf = (cat) => {
      const m = s.cats[cat] && s.cats[cat].mode;
      return typeof m === 'number' ? Math.max(lo, Math.min(m, N)) : null;
    };
    const rim = inner !== frame ? G.difference(frame, inner) : [];
    const boards = [null];
    /** The land layer: the backer with the water cut out, keeping a strip under `sits` where it crosses the water. */
    const water = wb && geom.water && geom.water.length ? G.intersect(geom.water, inner) : [];
    function landBoard(sits) {
      let w = water;
      const under = sits.length && w.length ? G.offset(sits, 0.3, 'miter') : [];
      if (under.length) w = G.difference(w, under);
      let land = G.clean(G.opening(G.difference(frame, w), s.minDetail / 2), 0.01);
      if (rim.length) land = G.union(land, rim);
      // small bits of land go, unless something stands on them (a small icon's head out on the water)
      const big = G.dropSmall(land, minArea);
      return under.length ? G.union(big, G.dropSmall(G.intersect(land, under), 0.5)) : big;
    }
    // icons with a gap: the streets (and buildings) are cut back around them, up to the icon's top layer,
    // so the darker wood below shows in a ring and the icon reads on its own
    const gapW = Math.max(1.5, s.minStrip || 1.2);
    const clears = icons.solid.filter((ic) => ic.gap).map((ic) => ({ level: ic.level, geom: G.offset(ic.base || ic.geom, gapW, 'round') }));
    if (!Object.keys(geom).some((c) => levelOf(c) !== null) && !icons.solid.length) {
      warnings.push('No streets are set to be raised, so there is no lattice. Give the road rows a layer.');
    }
    for (let k = 1; k <= N; k++) {
      if (k === 1 && N >= 2) { boards.push(frame); continue; } // solid backer (or the water)
      if (k === 2 && wb) {
        // the land, for now keeping wood under everything that might stand on it over the water;
        // it is trimmed to what layer 3 really holds once that is cut (below)
        const streets = [];
        for (const cat of Object.keys(geom)) if (cat !== 'water' && levelOf(cat) !== null) streets.push(...geom[cat]);
        for (const ic of icons.solid) streets.push(...(ic.base || ic.geom));
        boards.push(landBoard(streets.length ? G.union(streets) : []));
        continue;
      }
      let mat = [], own = [], bld = []; // buildings and icons stand on their own, so the loose-bits rule doesn't apply to them
      for (const cat of Object.keys(geom)) {
        const L = levelOf(cat);
        if (L !== null && L >= k) (cat === 'buildings' ? bld : mat).push(...geom[cat]);
      }
      const clear = clears.filter((c) => c.level >= k).flatMap((c) => c.geom);
      const cu = clear.length ? G.union(clear) : null;
      if (cu && bld.length) bld = G.difference(G.union(bld), cu);
      own.push(...bld);
      // an icon on a solid outline: the outline on the layers below its top, the icon itself on top
      for (const ic of icons.solid) if (ic.level >= k) own.push(...(ic.base && k < ic.level ? ic.base : ic.geom));
      const r = Math.min(s.minDetail / 2, (s.minStrip || 1.2) * 0.35);
      mat = G.opening(G.intersect(G.union(mat), inner), r);
      let board = rim.length ? G.union(mat, rim) : mat;
      if (k > 1) board = G.intersect(board, boards[k - 1]);
      board = keepConnected(G.clean(board, 0.01), s.looseMin == null ? 60 : s.looseMin);
      // the gaps around icons come after the loose-bits rule: a street they cut off becomes its own piece, glued down
      if (cu) board = G.difference(board, rim.length ? G.difference(cu, rim) : cu);
      board = G.dropSmall(board, minArea);
      if (own.length) {
        // icons were placed on purpose: keep their small parts (a head, a dot) down to about 1 mm across,
        // still cuttable, rather than the smallest-detail size that streets use
        let b = G.opening(G.intersect(G.union(own), inner), Math.min(r, 0.3));
        if (k > 1) b = G.intersect(b, boards[k - 1]);
        b = G.dropSmall(G.clean(b, 0.01), Math.min(minArea, 0.8));
        if (b.length) board = G.union(board, b);
      }
      boards.push(board);
    }
    // over a water layer, the land keeps wood in the water only under what layer 3 really holds
    // (bridges, piers, icons); not under pieces that were too small or loose to cut
    if (wb && N >= 3) boards[2] = landBoard(boards[3]);
    boards.push([]);
    boards.pop(); // caller adds the empty N+1 board
    return boards;
  }

  /**
   * Remove loose bits: keep the largest connected piece plus any other piece
   * whose area is at least `minArea` mm² (holes travel with their piece).
   */
  function keepConnected(paths, minArea) {
    const comps = G.components(paths);
    if (comps.length <= 1) return paths;
    let main = comps[0];
    for (const c of comps) if (c.area > main.area) main = c;
    const out = [];
    for (const c of comps) if (c === main || c.area >= minArea) out.push(c.outer, ...c.holes);
    return out;
  }

  function countPieces(board) {
    return board.filter((p) => G.CL.Clipper.Area(p) > 0).length;
  }

  root.LMBuild = { buildLayers, defaultModes, waterBase, DEFAULT_CATS, makeFrame, innerFrame, categoryGeometry, outlineAspect, outlineRings };
})(typeof window !== 'undefined' ? window : globalThis);
