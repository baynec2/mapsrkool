/*
 * icons.js — simple icon shapes that can be placed on the map.
 * Each icon is a set of rings in unit coordinates (fits a 1×1 box centred on
 * 0,0, y up). Rings are combined even-odd, so an inner ring makes a hole.
 * `anchor` is the point of the icon that sits exactly on the chosen location.
 */
(function (root) {
  'use strict';

  const circ = (cx, cy, r, n) => {
    const pts = [];
    n = n || 64;
    for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
    return pts;
  };

  function heart() {
    const pts = [];
    for (let i = 0; i < 120; i++) {
      const t = (i / 120) * Math.PI * 2;
      pts.push([16 * Math.sin(t) ** 3, 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)]);
    }
    // normalise to 1×1 box
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const s = 1 / Math.max(maxX - minX, maxY - minY);
    return [pts.map(([x, y]) => [(x - (minX + maxX) / 2) * s, (y - (minY + maxY) / 2) * s])];
  }
  function star() {
    const pts = [];
    for (let i = 0; i < 10; i++) {
      const r = i % 2 ? 0.2 : 0.5, a = Math.PI / 2 + (i * Math.PI) / 5;
      pts.push([r * Math.cos(a), r * Math.sin(a) - 0.04]);
    }
    return [pts];
  }
  function pin() {
    const c = [0, 0.18], r = 0.31, tip = [0, -0.5];
    const d = c[1] - tip[1], phi = Math.acos(r / d);
    const a0 = -Math.PI / 2 + phi, a1 = -Math.PI / 2 - phi + Math.PI * 2;
    const pts = [];
    for (let i = 0; i <= 60; i++) { const a = a0 + ((a1 - a0) * i) / 60; pts.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]); }
    pts.push(tip);
    return [pts, circ(c[0], c[1], 0.13, 40)];
  }
  const house = () => [[[-0.38, -0.5], [-0.1, -0.5], [-0.1, -0.16], [0.1, -0.16], [0.1, -0.5], [0.38, -0.5], [0.38, 0.08], [0.5, 0.08], [0, 0.5], [-0.5, 0.08], [-0.38, 0.08]]];
  const dot = () => [circ(0, 0, 0.5, 72)];
  const target = () => [circ(0, 0, 0.5, 72), circ(0, 0, 0.32, 64), circ(0, 0, 0.14, 40)];
  const diamond = () => [[[0, 0.5], [-0.36, 0], [0, -0.5], [0.36, 0]]];
  const tree = () => [[[0, 0.5], [0.3, 0.1], [0.15, 0.1], [0.4, -0.25], [0.08, -0.25], [0.08, -0.5], [-0.08, -0.5], [-0.08, -0.25], [-0.4, -0.25], [-0.15, 0.1], [-0.3, 0.1]]];
  const plus = () => [[[-0.16, 0.5], [0.16, 0.5], [0.16, 0.16], [0.5, 0.16], [0.5, -0.16], [0.16, -0.16], [0.16, -0.5], [-0.16, -0.5], [-0.16, -0.16], [-0.5, -0.16], [-0.5, 0.16], [-0.16, 0.16]]];

  const ICONS = {
    heart: { label: '♥ Heart', rings: heart(), anchor: [0, 0] },
    star: { label: '★ Star', rings: star(), anchor: [0, 0] },
    pin: { label: '📍 Map pin', rings: pin(), anchor: [0, -0.5] },
    house: { label: '⌂ House', rings: house(), anchor: [0, 0] },
    dot: { label: '● Dot', rings: dot(), anchor: [0, 0] },
    target: { label: '◎ Target', rings: target(), anchor: [0, 0] },
    diamond: { label: '◆ Diamond', rings: diamond(), anchor: [0, 0] },
    tree: { label: '🌲 Tree', rings: tree(), anchor: [0, 0] },
    plus: { label: '✚ Plus', rings: plus(), anchor: [0, 0] },
  };

  // ---------- icons from an SVG (searched online, see app.js) ----------
  /** Read an SVG path's d attribute into polylines (curves flattened, `tol` in path units). */
  function flattenPath(d, tol) {
    const out = [];
    let i = 0, cur = null, x = 0, y = 0, sx = 0, sy = 0, cmd = '', lcx = 0, lcy = 0, lqx = 0, lqy = 0, prev = '';
    const ws = () => { while (i < d.length && /[\s,]/.test(d[i])) i++; };
    const num = () => {
      ws();
      const m = /^[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/.exec(d.slice(i));
      if (!m) throw new Error('bad path');
      i += m[0].length;
      return +m[0];
    };
    const flag = () => { ws(); const c = d[i++]; if (c !== '0' && c !== '1') throw new Error('bad arc flag'); return c === '1'; };
    const more = () => { ws(); return i < d.length && /[-+.\d]/.test(d[i]); };
    const lineTo = (nx, ny) => { cur.push([nx, ny]); x = nx; y = ny; };
    const steps = (len) => Math.max(2, Math.min(64, Math.ceil(Math.sqrt(len / tol))));
    const cubic = (x1, y1, x2, y2, x3, y3) => {
      const x0 = x, y0 = y, n = steps(Math.hypot(x1 - x0, y1 - y0) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(x3 - x2, y3 - y2));
      for (let k = 1; k <= n; k++) {
        const t = k / n, u = 1 - t;
        lineTo(u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3, u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3);
      }
    };
    const quad = (x1, y1, x2, y2) => cubic(x + (2 / 3) * (x1 - x), y + (2 / 3) * (y1 - y), x2 + (2 / 3) * (x1 - x2), y2 + (2 / 3) * (y1 - y2), x2, y2);
    const arc = (rx, ry, rot, large, sweep, x2, y2) => {
      const x1 = x, y1 = y;
      rx = Math.abs(rx); ry = Math.abs(ry);
      if (!rx || !ry || (x1 === x2 && y1 === y2)) return lineTo(x2, y2);
      const ph = (rot * Math.PI) / 180, c = Math.cos(ph), sn = Math.sin(ph);
      const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2, xp = c * dx + sn * dy, yp = -sn * dx + c * dy;
      const lam = (xp * xp) / (rx * rx) + (yp * yp) / (ry * ry);
      if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam); }
      const num2 = rx * rx * ry * ry - rx * rx * yp * yp - ry * ry * xp * xp;
      let co = Math.sqrt(Math.max(0, num2 / (rx * rx * yp * yp + ry * ry * xp * xp)));
      if (large === sweep) co = -co;
      const cxp = (co * rx * yp) / ry, cyp = (-co * ry * xp) / rx;
      const cx = c * cxp - sn * cyp + (x1 + x2) / 2, cy = sn * cxp + c * cyp + (y1 + y2) / 2;
      const ang = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
      const t1 = ang(1, 0, (xp - cxp) / rx, (yp - cyp) / ry);
      let dt = ang((xp - cxp) / rx, (yp - cyp) / ry, (-xp - cxp) / rx, (-yp - cyp) / ry);
      if (!sweep && dt > 0) dt -= 2 * Math.PI;
      if (sweep && dt < 0) dt += 2 * Math.PI;
      const n = steps(Math.abs(dt) * Math.max(rx, ry) * 2);
      for (let k = 1; k <= n; k++) {
        const t = t1 + (dt * k) / n;
        lineTo(k === n ? x2 : cx + rx * Math.cos(t) * c - ry * Math.sin(t) * sn, k === n ? y2 : cy + rx * Math.cos(t) * sn + ry * Math.sin(t) * c);
      }
    };
    while (true) {
      ws();
      if (i >= d.length) break;
      if (/[a-zA-Z]/.test(d[i])) cmd = d[i++];
      else if (!cmd) throw new Error('bad path');
      const rel = cmd === cmd.toLowerCase() && cmd !== 'z' ? 1 : 0, C = cmd.toUpperCase();
      const ox = rel ? x : 0, oy = rel ? y : 0;
      if (C === 'Z') {
        if (cur) { x = sx; y = sy; cur = null; }
        prev = 'Z';
        continue;
      }
      if (!cur || C === 'M') {
        if (C === 'M') { x = num() + ox; y = num() + oy; }
        cur = [[x, y]]; out.push(cur); sx = x; sy = y;
        if (C === 'M') { cmd = rel ? 'l' : 'L'; prev = 'M'; continue; }
      }
      if (C === 'L') lineTo(num() + ox, num() + oy);
      else if (C === 'H') lineTo(num() + ox, y);
      else if (C === 'V') lineTo(x, num() + oy);
      else if (C === 'C') { const a = [num() + ox, num() + oy, num() + ox, num() + oy, num() + ox, num() + oy]; lcx = a[2]; lcy = a[3]; cubic(...a); }
      else if (C === 'S') {
        const r1 = /[CS]/.test(prev) ? [2 * x - lcx, 2 * y - lcy] : [x, y];
        const a = [num() + ox, num() + oy, num() + ox, num() + oy]; lcx = a[0]; lcy = a[1]; cubic(r1[0], r1[1], ...a);
      } else if (C === 'Q') { const a = [num() + ox, num() + oy, num() + ox, num() + oy]; lqx = a[0]; lqy = a[1]; quad(...a); }
      else if (C === 'T') {
        const r1 = /[QT]/.test(prev) ? [2 * x - lqx, 2 * y - lqy] : [x, y];
        lqx = r1[0]; lqy = r1[1]; quad(r1[0], r1[1], num() + ox, num() + oy);
      } else if (C === 'A') { const rx = num(), ry = num(), rot = num(), lg = flag(), sw = flag(); arc(rx, ry, rot, lg, sw, num() + ox, num() + oy); }
      else throw new Error('unsupported path command ' + cmd);
      prev = C;
      if (!more() && i < d.length && !/[a-zA-Z]/.test(d[i])) throw new Error('bad path');
    }
    return out.filter((r) => r.length >= 3);
  }

  const attr = (tag, name) => { const m = new RegExp('\\s' + name + '\\s*=\\s*"([^"]*)"').exec(tag) || new RegExp('\\s' + name + "\\s*=\\s*'([^']*)'").exec(tag); return m ? m[1] : null; };

  /**
   * Turn an icon's SVG body (Iconify format: plain shapes, filled) into rings in the
   * unit box, y up, with overlaps and holes already resolved (so they combine
   * even-odd like the built-in icons). Returns null for icons that can't be cut:
   * outlines drawn with strokes, transforms, masks or see-through layers.
   */
  function ringsFromSVG(body, box) {
    if (/transform|<use|<mask|clip-path|opacity|<image|<text|<style/i.test(body)) return null;
    const { left = 0, top = 0, width = 24, height = 24 } = box || {};
    const sz = Math.max(width, height), tol = sz / 2000;
    const G = root.LMGeom, K = 100; // extra precision for the unit box in Clipper's integer grid
    const toUnit = (r) => G.toC(r.map(([px, py]) => [((px - left - width / 2) / sz) * K, (-(py - top - height / 2) / sz) * K]));
    const shapes = [];
    const stack = [{ fill: null, rule: null, stroke: null }];
    const re = /<\/?([a-zA-Z]+)\b[^>]*>/g;
    let m;
    while ((m = re.exec(body))) {
      const tag = m[0], name = m[1].toLowerCase();
      if (tag.startsWith('</')) { if (name === 'g' && stack.length > 1) stack.pop(); continue; }
      const parent = stack[stack.length - 1];
      const ctx = { fill: attr(tag, 'fill') || parent.fill, rule: attr(tag, 'fill-rule') || parent.rule, stroke: attr(tag, 'stroke') || parent.stroke };
      if (name === 'g') { if (!tag.endsWith('/>')) stack.push(ctx); continue; }
      if (name === 'svg' || name === 'title' || name === 'desc') continue;
      if (ctx.stroke && ctx.stroke !== 'none') return null;
      if (ctx.fill === 'none') continue;
      const n = (a) => +(attr(tag, a) || 0);
      let rings;
      if (name === 'path') rings = flattenPath(attr(tag, 'd') || '', tol);
      else if (name === 'circle') rings = [circ(n('cx'), n('cy'), n('r'), 64)];
      else if (name === 'ellipse') rings = [circ(0, 0, 1, 64).map(([u, v]) => [n('cx') + u * n('rx'), n('cy') + v * n('ry')])];
      else if (name === 'rect') {
        const x0 = n('x'), y0 = n('y'), w = n('width'), h = n('height');
        let rx = Math.min(w / 2, n('rx') || n('ry')), ry = Math.min(h / 2, n('ry') || n('rx'));
        if (rx > 0 && ry > 0) {
          const r = [];
          for (const [cx, cy, a0] of [[x0 + w - rx, y0 + ry, -90], [x0 + w - rx, y0 + h - ry, 0], [x0 + rx, y0 + h - ry, 90], [x0 + rx, y0 + ry, 180]])
            for (let k = 0; k <= 8; k++) { const a = ((a0 + (k * 90) / 8) * Math.PI) / 180; r.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]); }
          rings = [r];
        } else rings = [[[x0, y0], [x0 + w, y0], [x0 + w, y0 + h], [x0, y0 + h]]];
      } else if (name === 'polygon') {
        const v = (attr(tag, 'points') || '').trim().split(/[\s,]+/).map(Number);
        const r = [];
        for (let k = 0; k + 1 < v.length; k += 2) r.push([v[k], v[k + 1]]);
        rings = [r];
      } else return null; // something we don't know how to fill
      const cr = rings.filter((r) => r.length >= 3).map(toUnit);
      if (cr.length) shapes.push(ctx.rule === 'evenodd' ? G.unionEvenOdd(cr) : G.union(cr));
    }
    if (!shapes.length) return null;
    const all = G.dropSmall(G.union([].concat(...shapes)), 1e-4 * K * K);
    if (!all.length) return null;
    const q = (v) => Math.round((v / K) * 1e4) / 1e4;
    return all.map((p) => G.fromC(p).map(([u, v]) => [q(u), q(v)]));
  }

  /**
   * Trace a picture (a logo: PNG, JPG or SVG already drawn on a canvas) into rings in the
   * unit box, y up, in the same form as ringsFromSVG. The ink is whatever is opaque on a
   * see-through background, otherwise whatever is darker than the paper; invert swaps
   * them. Returns null when nothing (or everything) counts as ink.
   */
  function ringsFromImage(data, w, h, invert) {
    const G = root.LMGeom, K = 100, px = new Uint8Array(w * h);
    let clear = 0, lo = 255, hi = 0;
    for (let i = 0; i < w * h; i++) {
      if (data[i * 4 + 3] < 128) clear++;
      else { const l = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]; lo = Math.min(lo, l); hi = Math.max(hi, l); }
    }
    const byAlpha = clear > w * h * 0.04, cut = (lo + hi) / 2;
    let n = 0;
    for (let i = 0; i < w * h; i++) {
      const a = data[i * 4 + 3];
      // opaque and darker than the middle of the picture's own range; on a see-through
      // background a one-colour logo (no range to speak of) is all ink
      const dark = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2] < cut;
      let ink = a >= 128 && (hi - lo < 24 ? byAlpha : dark);
      if (invert) ink = !ink;
      px[i] = ink ? 1 : 0; n += px[i];
    }
    if (n < 12 || n > w * h * 0.97) return null;
    // the ink's own box, so the logo is centred on what is drawn, not on the picture's margins
    let x0 = w, x1 = 0, y0 = h, y1 = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (px[y * w + x]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); }
    const sz = Math.max(x1 - x0, y1 - y0), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const U = (x, y) => [((x - cx) / sz) * K, (-(y - cy) / sz) * K];
    // one rectangle per run of ink along each row, merged into outlines
    const rects = [];
    for (let y = y0; y < y1; y++) {
      let x = x0;
      while (x < x1) {
        if (!px[y * w + x]) { x++; continue; }
        const s0 = x; while (x < x1 && px[y * w + x]) x++;
        rects.push(G.toC([U(s0, y), U(x, y), U(x, y + 1), U(s0, y + 1)]));
      }
    }
    let all = G.union(rects);
    const step = K / sz; // one pixel, in the scaled box
    all = G.dropSmall(G.clean(all, step * 0.7), step * step * 3);
    if (!all.length) return null;
    const q = (v) => Math.round((v / K) * 1e4) / 1e4;
    return all.map((p) => G.fromC(p).map(([u, v]) => [q(u), q(v)])).filter((r) => r.length >= 3);
  }

  /** Add an icon found online (rings from ringsFromSVG) under its own id, e.g. 'mdi:flask'. */
  function addCustom(id, label, rings) {
    if (!id || !Array.isArray(rings) || !rings.length) return false;
    ICONS[id] = { label, rings, anchor: [0, 0], custom: true };
    return true;
  }

  /**
   * Rings in mm (y up) for an icon of `size` mm placed with its anchor at (x, y).
   * Text labels (type 'text') take their words, font and angle from `mark`.
   */
  function iconRings(type, size, x, y, mark) {
    if (type === 'text') return root.LMText && mark ? root.LMText.markRings(mark.text, mark.font, size, mark.angle, x, y) : [];
    const ic = ICONS[type] || ICONS.heart;
    return ic.rings.map((r) => r.map(([u, v]) => [x + (u - ic.anchor[0]) * size, y + (v - ic.anchor[1]) * size]));
  }

  /** SVG path data in a 100×100 viewBox (y down), for markers and menus. */
  function iconSVGPath(type) {
    const ic = ICONS[type] || ICONS.heart;
    return ic.rings.map((r) => 'M' + r.map(([u, v]) => `${((u + 0.5) * 100).toFixed(1)} ${((0.5 - v) * 100).toFixed(1)}`).join('L') + 'Z').join('');
  }

  root.LMIcons = { ICONS, iconRings, iconSVGPath, ringsFromSVG, ringsFromImage, addCustom, flattenPath };
})(typeof window !== 'undefined' ? window : globalThis);
