/*
 * geom.js — geometry helpers built on Clipper (polygon booleans + offsetting).
 *
 * Coordinate conventions used throughout LaserMaps:
 *   - "mm" coordinates: millimetres on the finished piece, origin bottom-left,
 *     x to the right, y UP (same orientation as the map, and as PDF).
 *   - Clipper paths: arrays of {X, Y} integers = mm * SCALE.
 */
(function (root) {
  'use strict';
  const CL = root.ClipperLib || (typeof require === 'function' ? require('../vendor/clipper.js') : null);
  const SCALE = 1000; // 1 unit = 1 micrometre
  const NZ = CL.PolyFillType.pftNonZero;
  const EO = CL.PolyFillType.pftEvenOdd;

  // ---------- conversion ----------
  const toC = (pts) => pts.map((p) => ({ X: Math.round(p[0] * SCALE), Y: Math.round(p[1] * SCALE) }));
  const fromC = (path) => path.map((q) => [q.X / SCALE, q.Y / SCALE]);

  // ---------- booleans ----------
  function boolOp(type, subj, clip, fill) {
    const c = new CL.Clipper();
    c.StrictlySimple = false;
    if (subj && subj.length) c.AddPaths(subj, CL.PolyType.ptSubject, true);
    if (clip && clip.length) c.AddPaths(clip, CL.PolyType.ptClip, true);
    const out = new CL.Paths();
    const ft = fill == null ? NZ : fill; // note: pftEvenOdd === 0, so no `||` here
    c.Execute(type, out, ft, ft);
    return out;
  }
  const union = (a, b, fill) => boolOp(CL.ClipType.ctUnion, a, b || [], fill);
  const unionEvenOdd = (a) => boolOp(CL.ClipType.ctUnion, a, [], EO);
  const intersect = (a, b) => (a.length && b.length ? boolOp(CL.ClipType.ctIntersection, a, b) : []);
  const difference = (a, b) => (!a.length ? [] : !b.length ? a : boolOp(CL.ClipType.ctDifference, a, b));

  /** Clip OPEN polylines (Clipper paths) to the inside of closed polygons. */
  function clipOpen(lines, polys) {
    if (!lines.length || !polys.length) return [];
    const c = new CL.Clipper();
    c.AddPaths(lines, CL.PolyType.ptSubject, false);
    c.AddPaths(polys, CL.PolyType.ptClip, true);
    const tree = new CL.PolyTree();
    c.Execute(CL.ClipType.ctIntersection, tree, NZ, NZ);
    return CL.Clipper.OpenPathsFromPolyTree(tree);
  }

  /** Split polygons into connected pieces: [{outer, holes, area(mm², outer only)}]. */
  function components(paths) {
    if (!paths.length) return [];
    const c = new CL.Clipper();
    c.AddPaths(paths, CL.PolyType.ptSubject, true);
    const tree = new CL.PolyTree();
    c.Execute(CL.ClipType.ctUnion, tree, NZ, NZ);
    const out = [];
    const walk = (node) => {
      for (const outer of node.Childs()) {
        const holes = outer.Childs();
        out.push({ outer: outer.Contour(), holes: holes.map((h) => h.Contour()), area: Math.abs(CL.Clipper.Area(outer.Contour())) / (SCALE * SCALE) });
        for (const h of holes) walk(h);
      }
    };
    walk(tree);
    return out;
  }

  // ---------- offsetting ----------
  const JOIN = { round: CL.JoinType.jtRound, miter: CL.JoinType.jtMiter, square: CL.JoinType.jtSquare };

  function offset(paths, deltaMm, join) {
    if (!paths.length) return [];
    const co = new CL.ClipperOffset(2, 0.02 * SCALE);
    co.AddPaths(paths, JOIN[join || 'round'], CL.EndType.etClosedPolygon);
    const out = new CL.Paths();
    co.Execute(out, deltaMm * SCALE);
    return out;
  }

  /** Thicken open polylines into polygons of the given total width (mm). */
  function strokeLines(lines, widthMm) {
    if (!lines.length || widthMm <= 0) return [];
    const co = new CL.ClipperOffset(2, 0.02 * SCALE);
    co.AddPaths(lines, CL.JoinType.jtRound, CL.EndType.etOpenRound);
    const out = new CL.Paths();
    co.Execute(out, (widthMm / 2) * SCALE);
    return out;
  }

  /** Morphological opening: removes slivers/necks thinner than 2*r (mm). */
  function opening(paths, rMm) {
    if (rMm <= 0 || !paths.length) return paths;
    return offset(offset(paths, -rMm, 'miter'), rMm, 'miter');
  }

  /** Drop rings (outer pieces or holes) whose area is below minAreaMm2. */
  function dropSmall(paths, minAreaMm2) {
    const lim = minAreaMm2 * SCALE * SCALE;
    return paths.filter((p) => Math.abs(CL.Clipper.Area(p)) >= lim);
  }

  function clean(paths, tolMm) {
    return CL.Clipper.CleanPolygons(paths, (tolMm || 0.02) * SCALE);
  }

  const area = (p) => CL.Clipper.Area(p) / (SCALE * SCALE);

  // ---------- shapes ----------
  const rect = (x0, y0, x1, y1) => [toC([[x0, y0], [x1, y0], [x1, y1], [x0, y1]])];
  function circle(cx, cy, r, segs) {
    const n = segs || Math.max(64, Math.min(720, Math.round(r * 4)));
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
    return [toC(pts)];
  }
  function hexagon(cx, cy, w, h) {
    // flat-top hexagon fitted to w x h
    const pts = [
      [cx - w / 2, cy], [cx - w / 4, cy - h / 2], [cx + w / 4, cy - h / 2],
      [cx + w / 2, cy], [cx + w / 4, cy + h / 2], [cx - w / 4, cy + h / 2],
    ];
    return [toC(pts)];
  }

  // ---------- polyline utilities (float mm) ----------
  /** Douglas–Peucker simplification. */
  function simplify(pts, tol) {
    if (pts.length < 3) return pts;
    const t2 = tol * tol;
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      const [ax, ay] = pts[a], [bx, by] = pts[b];
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy;
      let maxD = -1, idx = -1;
      for (let i = a + 1; i < b; i++) {
        const [px, py] = pts[i];
        let d;
        if (len2 === 0) d = (px - ax) ** 2 + (py - ay) ** 2;
        else {
          let t = ((px - ax) * dx + (py - ay) * dy) / len2;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          d = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2;
        }
        if (d > maxD) { maxD = d; idx = i; }
      }
      if (maxD > t2) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
    }
    return pts.filter((_, i) => keep[i]);
  }

  /** Liang–Barsky: parametric range [t0,t1] of segment p→q inside box, or null. */
  function lbClip(p, q, box) {
    let t0 = 0, t1 = 1;
    const dx = q[0] - p[0], dy = q[1] - p[1];
    const P = [-dx, dx, -dy, dy];
    const Q = [p[0] - box[0], box[2] - p[0], p[1] - box[1], box[3] - p[1]];
    for (let i = 0; i < 4; i++) {
      if (P[i] === 0) { if (Q[i] < 0) return null; }
      else {
        const r = Q[i] / P[i];
        if (P[i] < 0) { if (r > t1) return null; if (r > t0) t0 = r; }
        else { if (r < t0) return null; if (r < t1) t1 = r; }
      }
    }
    return [t0, t1];
  }
  const lerp = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];

  /** Clip a polyline to box [xmin,ymin,xmax,ymax]; returns array of pieces. Direction preserved. */
  function clipPolyline(pts, box) {
    const pieces = [];
    let cur = null;
    for (let i = 0; i < pts.length - 1; i++) {
      const p = pts[i], q = pts[i + 1];
      const r = lbClip(p, q, box);
      if (!r || r[1] - r[0] < 1e-12) {
        if (r && cur && r[0] === 0) continue; // degenerate touch, keep going
        if (cur) { pieces.push(cur); cur = null; }
        continue;
      }
      if (cur && r[0] > 0) { pieces.push(cur); cur = null; }
      if (!cur) cur = [lerp(p, q, r[0])];
      cur.push(lerp(p, q, r[1]));
      if (r[1] < 1) { pieces.push(cur); cur = null; }
    }
    if (cur) pieces.push(cur);
    return pieces.filter((pc) => pc.length >= 2);
  }

  function signedArea(pts) {
    let a = 0;
    for (let i = 0, n = pts.length; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n];
      a += p[0] * q[1] - q[0] * p[1];
    }
    return a / 2;
  }

  /**
   * Build the SEA polygon (Clipper paths) inside box [0,0,W,H] from OSM
   * coastline chains (float mm, y-up). OSM convention: land is on the LEFT.
   */
  function seaFromCoastline(chains, W, H) {
    const box = [0, 0, W, H];
    const P = 2 * (W + H);
    const eps = Math.max(W, H) * 1e-7 + 1e-9;
    const perim = (p) => {
      const d = [Math.abs(p[1]), Math.abs(p[0] - W), Math.abs(p[1] - H), Math.abs(p[0])];
      const e = d.indexOf(Math.min(...d));
      if (e === 0) return p[0];
      if (e === 1) return W + p[1];
      if (e === 2) return W + H + (W - p[0]);
      return 2 * W + H + (H - p[1]);
    };
    const onEdge = (p) => Math.min(Math.abs(p[1]), Math.abs(p[0] - W), Math.abs(p[1] - H), Math.abs(p[0])) < eps * 10;
    const inside = (p) => p[0] > 0 && p[0] < W && p[1] > 0 && p[1] < H;
    const corners = [[0, [0, 0]], [W, [W, 0]], [W + H, [W, H]], [2 * W + H, [0, H]]];

    const pieces = [], islands = [], lakes = [];
    for (const chain of chains) {
      if (chain.length < 2) continue;
      const first = chain[0], last = chain[chain.length - 1];
      const closed = Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-9;
      let pts = chain;
      if (closed) {
        const ring = chain.slice(0, -1);
        const outIdx = ring.findIndex((p) => !inside(p));
        if (outIdx < 0) {
          (signedArea(ring) > 0 ? islands : lakes).push(ring);
          continue;
        }
        pts = ring.slice(outIdx).concat(ring.slice(0, outIdx));
        pts.push(pts[0]);
      }
      for (const pc of clipPolyline(pts, box)) {
        if (onEdge(pc[0]) && onEdge(pc[pc.length - 1])) pieces.push(pc);
      }
    }

    const boxC = rect(0, 0, W, H);
    if (!pieces.length) {
      if (!islands.length && !lakes.length) return { sea: [], hasCoast: false };
      let sea = islands.length ? difference(boxC, islands.map(toC)) : [];
      if (lakes.length) sea = union(sea, lakes.map(toC));
      return { sea, hasCoast: true };
    }

    const tin = pieces.map((pc) => perim(pc[0]));
    const tout = pieces.map((pc) => perim(pc[pc.length - 1]));
    const used = new Array(pieces.length).fill(false);
    const lands = [];
    for (let s = 0; s < pieces.length; s++) {
      if (used[s]) continue;
      const ring = [];
      let i = s, guard = 0;
      while (guard++ < pieces.length + 2) {
        used[i] = true;
        ring.push(...pieces[i]);
        const te = tout[i];
        let best = -1, bd = Infinity;
        for (let j = 0; j < pieces.length; j++) {
          if (used[j] && j !== s) continue;
          const d = (((tin[j] - te) % P) + P) % P;
          if (d < bd) { bd = d; best = j; }
        }
        const cs = corners
          .map(([t, pt]) => [(((t - te) % P) + P) % P, pt])
          .filter(([d]) => d > 1e-9 && d < bd)
          .sort((a, b) => a[0] - b[0]);
        for (const [, pt] of cs) ring.push(pt);
        if (best === s || best < 0) break;
        i = best;
      }
      if (ring.length >= 3) lands.push(ring);
    }
    const land = union(lands.map(toC).concat(islands.map(toC)));
    let sea = difference(boxC, land);
    if (lakes.length) sea = union(sea, lakes.map(toC));
    return { sea, hasCoast: true };
  }

  root.LMGeom = {
    CL, SCALE, toC, fromC, components, union, unionEvenOdd, intersect, difference, clipOpen,
    offset, strokeLines, opening, dropSmall, clean, area, rect, circle, hexagon,
    simplify, clipPolyline, signedArea, seaFromCoastline,
  };
})(typeof window !== 'undefined' ? window : globalThis);
