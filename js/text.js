/*
 * text.js — the engraved title on the border (place name + coordinates).
 *
 * Letters are converted to vector outlines with opentype.js from fonts bundled
 * in vendor/fonts/fonts.js, so the laser files need no fonts installed.
 * Rectangle: straight text in a wider band at the top/bottom edge.
 * Hexagon:   straight text on the flat bottom/top edge.
 * Circle:    text curved along the rim.
 *
 * s.label = { on, title, sub, showSub, pos: 'bottom'|'top'|'split', font,
 *             size (cap height, mm), mode: 'engrave'|'cut', upper }
 */
(function (root) {
  'use strict';
  const G = root.LMGeom;
  const FONTS = {
    oswald: 'Oswald', montserrat: 'Montserrat', playfair: 'Playfair Display',
    bebas: 'Bebas Neue',
    cinzel: 'Cinzel',
    baskerville: 'Libre Baskerville',
    alfaslab: 'Alfa Slab One',
    pacifico: 'Pacifico',
    spacemono: 'Space Mono',
    bigshoulders: 'Big Shoulders Stencil',
    saira: 'Saira Stencil One',
  };
  const cache = {};

  function getFont(key) {
    if (cache[key]) return cache[key];
    const ot = root.opentype, data = root.LMFontData && root.LMFontData[key];
    if (!ot || !data) return null;
    const bin = typeof atob === 'function' ? atob(data) : Buffer.from(data, 'base64').toString('binary');
    const buf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    cache[key] = ot.parse(buf.buffer);
    return cache[key];
  }

  const SUB_RATIO = 0.5;  // coordinates line size relative to the title
  const GAP_RATIO = 0.45; // gap between lines, relative to the title

  function lines(L) {
    const title = (L.title || '').trim(), sub = L.showSub ? (L.sub || '').trim() : '';
    return { title: L.upper ? title.toUpperCase() : title, sub: L.upper ? sub.toUpperCase() : sub };
  }
  const pad = (T) => Math.max(1.5, 0.45 * T);
  function blockHeight(T, hasTitle, hasSub) {
    if (hasTitle && hasSub) return T * (1 + GAP_RATIO + SUB_RATIO);
    if (hasTitle) return T;
    if (hasSub) return T * SUB_RATIO;
    return 0;
  }

  /** Border thickness needed at each edge: {top, bottom} for rectangles, {uniform} otherwise. */
  function bands(s) {
    const b = Math.max(0, s.border || 0);
    const L = s.label;
    if (!L || !L.on) return { top: b, bottom: b, uniform: b };
    const { title, sub } = lines(L);
    const T = L.size;
    let topH = 0, botH = 0;
    if (L.pos === 'split') { topH = blockHeight(T, !!title, false); botH = blockHeight(T, false, !!sub) * (title ? 1.2 : 1); }
    else if (L.pos === 'top') topH = blockHeight(T, !!title, !!sub);
    else botH = blockHeight(T, !!title, !!sub);
    const need = (h) => (h > 0 ? h + 2 * pad(T) : 0);
    const top = Math.max(b, need(topH)), bottom = Math.max(b, need(botH));
    return { top, bottom, uniform: Math.max(b, need(Math.max(topH, botH))) };
  }

  // ---------- glyph outlines ----------
  function flatten(cmds) {
    const rings = [];
    let cur = null, x = 0, y = 0;
    const N = 8;
    for (const c of cmds) {
      if (c.type === 'M') { if (cur && cur.length > 2) rings.push(cur); cur = [[c.x, c.y]]; x = c.x; y = c.y; }
      else if (c.type === 'L') { cur.push([c.x, c.y]); x = c.x; y = c.y; }
      else if (c.type === 'Q') {
        for (let i = 1; i <= N; i++) { const t = i / N, m = 1 - t; cur.push([m * m * x + 2 * m * t * c.x1 + t * t * c.x, m * m * y + 2 * m * t * c.y1 + t * t * c.y]); }
        x = c.x; y = c.y;
      } else if (c.type === 'C') {
        for (let i = 1; i <= N; i++) {
          const t = i / N, m = 1 - t;
          cur.push([m * m * m * x + 3 * m * m * t * c.x1 + 3 * m * t * t * c.x2 + t * t * t * c.x, m * m * m * y + 3 * m * m * t * c.y1 + 3 * m * t * t * c.y2 + t * t * t * c.y]);
        }
        x = c.x; y = c.y;
      } else if (c.type === 'Z') { if (cur && cur.length > 2) rings.push(cur); cur = null; }
    }
    if (cur && cur.length > 2) rings.push(cur);
    return rings;
  }

  /** One line of text as rings in local coords (u along the baseline from its centre, v up). */
  function shapeLine(text, font, capH, trackingEm) {
    const capRatio = (font.tables.os2 && font.tables.os2.sCapHeight ? font.tables.os2.sCapHeight : font.unitsPerEm * 0.7) / font.unitsPerEm;
    const size = capH / capRatio;
    const k = size / font.unitsPerEm;
    const track = trackingEm * size;
    const glyphs = font.stringToGlyphs(text);
    let x = 0, prev = null;
    const rings = [];
    glyphs.forEach((g, i) => {
      if (prev) x += font.getKerningValue(prev, g) * k;
      const p = g.getPath(x, 0, size);
      for (const r of flatten(p.commands)) rings.push(r.map(([px, py]) => [px, -py]));
      x += g.advanceWidth * k + (i < glyphs.length - 1 ? track : 0);
      prev = g;
    });
    const width = x;
    return { rings: rings.map((r) => r.map(([u, v]) => [u - width / 2, v])), width };
  }

  // ---------- placement ----------
  function placeStraight(line, cx, baseY) {
    return line.rings.map((r) => r.map(([u, v]) => [cx + u, baseY + v]));
  }
  function placeArc(line, c, rBase, bottom) {
    return line.rings.map((r) => r.map(([u, v]) => {
      const a = bottom ? -Math.PI / 2 + u / rBase : Math.PI / 2 - u / rBase;
      const rad = bottom ? rBase - v : rBase + v;
      return [c[0] + rad * Math.cos(a), c[1] + rad * Math.sin(a)];
    }));
  }

  /**
   * Text geometry for the label: { paths (Clipper, unioned), warnings }.
   * Fonts are scaled down automatically if a line is too long for its edge.
   */
  // custom outlines: where each layout put the title's solid plate (Clipper paths), per settings object
  const plates = new WeakMap();
  /** The solid plate the title sits on inside a custom outline ([] if there is no title). */
  function plate(s) {
    if (!plates.has(s)) geometry(s);
    return plates.get(s) || [];
  }

  function geometry(s) {
    const L = s.label;
    const warnings = [];
    if (s.shape === 'custom') plates.set(s, []);
    if (!L || !L.on) return { paths: [], warnings };
    const font = getFont(L.font) || getFont('oswald');
    if (!font) return { paths: [], warnings: ['Title text could not be drawn (font failed to load).'] };
    const { title, sub } = lines(L);
    if (!title && !sub) return { paths: [], warnings };
    const T0 = L.size, { W, H } = s;
    const bd = bands(s);
    const rings = [];
    const margin = Math.max(4, (s.border || 0) + 2);

    // Lay out one block (title and/or sub) on an edge.
    const block = (t, sb, edge) => {
      let T = T0;
      const subH = (title && sb && L.pos === 'split') ? T0 * SUB_RATIO * 1.2 : T0 * SUB_RATIO;
      const make = (scale) => ({
        t: t ? shapeLine(t, font, T * scale, 0.12) : null,
        s: sb ? shapeLine(sb, font, (t ? T * SUB_RATIO : subH) * scale, 0.22) : null,
      });
      let scale = 1, m = make(1);
      const widest = () => Math.max(m.t ? m.t.width : 0, m.s ? m.s.width : 0);

      if (s.shape === 'circle') {
        const R = Math.min(W, H) / 2, c = [W / 2, H / 2];
        const maxArc = (rr) => rr * (140 * Math.PI / 180);
        const b = bd.uniform;
        const hT = m.t ? T : 0, hS = m.s ? (t ? T * SUB_RATIO : subH) : 0;
        const gap = m.t && m.s ? T * GAP_RATIO : 0;
        const h = hT + gap + hS;
        const rMid = R - b / 2;
        if (widest() > maxArc(rMid)) { scale = maxArc(rMid) / widest(); m = make(scale); }
        const hh = h * scale;
        if (edge === 'bottom') {
          let r = R - (b - hh) / 2; // outer edge of the block
          if (m.s) { rings.push(...placeArc(m.s, c, r, true)); r -= hS * scale + gap * scale; }
          if (m.t) rings.push(...placeArc(m.t, c, r, true));
        } else {
          let r = R - b + (b - hh) / 2; // inner edge of the block
          if (m.s) { rings.push(...placeArc(m.s, c, r, false)); r += hS * scale + gap * scale; }
          if (m.t) rings.push(...placeArc(m.t, c, r, false));
        }
        return;
      }

      if (s.shape === 'custom') { // find the spot nearest this edge, inside the border, that is wide enough
        const G = root.LMGeom, frame = root.LMBuild.makeFrame(s);
        const room = s.border > 0 ? G.offset(frame, -s.border) : frame;
        const pd = pad(T0);
        const hT = m.t ? T : 0, hS = m.s ? (t ? T * SUB_RATIO : subH) : 0;
        const gap = m.t && m.s ? T * GAP_RATIO : 0;
        let spot = null;
        for (let tries = 0; tries < 9 && !spot; tries++) {
          const w = widest() + 2 * pd, h = (hT + gap + hS) * scale + 2 * pd;
          const step = Math.max(0.5, H / 140), ys = [];
          for (let y = 0; y <= H - h; y += step) ys.push(y);
          if (edge === 'top') ys.reverse();
          for (const y of ys.slice(0, Math.ceil(ys.length * 0.55))) {
            const strip = G.intersect(room, G.rect(0, y, W, y + h));
            if (!strip.length) continue;
            let x0 = Infinity, x1 = -Infinity;
            for (const path of strip) for (const q of path) { x0 = Math.min(x0, q.X / G.SCALE); x1 = Math.max(x1, q.X / G.SCALE); }
            if (x1 - x0 < w) continue;
            const cx = (x0 + x1) / 2, box = G.rect(cx - w / 2, y, cx + w / 2, y + h);
            const outside = G.difference(box, room).reduce((a, path) => a + Math.abs(G.area(path)), 0);
            if (outside < w * h * 0.002) { spot = { cx, y, w, h }; break; }
          }
          if (!spot) { scale *= 0.85; m = make(scale); }
        }
        if (!spot) { warnings.push('The title doesn’t fit inside this outline. Try a smaller title, or a bigger map.'); return; }
        plates.set(s, G.union((plates.get(s) || []).concat(G.rect(spot.cx - spot.w / 2, spot.y, spot.cx + spot.w / 2, spot.y + spot.h))));
        let y = spot.y + pd;
        if (m.s) { rings.push(...placeStraight(m.s, spot.cx, y)); y += hS * scale + gap * scale; }
        if (m.t) rings.push(...placeStraight(m.t, spot.cx, y));
        if (scale < 0.999) warnings.push(`The title was shrunk to ${Math.round(scale * 100)}% to fit inside the outline.`);
        return;
      }
      const band = edge === 'bottom' ? bd.bottom : bd.top;
      const hT = m.t ? T : 0, hS = m.s ? (t ? T * SUB_RATIO : subH) : 0;
      const gap = m.t && m.s ? T * GAP_RATIO : 0;
      let avail = W - 2 * margin;
      if (s.shape === 'hex') {
        const yIn = band / 2; // hex width grows away from the flat edge
        avail = 2 * (W / 4 + (W / 4) * (yIn / (H / 2))) - 2 * margin - band;
      }
      if (widest() > avail) { scale = avail / widest(); m = make(scale); }
      const hh = (hT + gap + hS) * scale;
      const y0 = edge === 'bottom' ? (band - hh) / 2 : H - band + (band - hh) / 2; // bottom of block
      let y = y0;
      if (m.s) { rings.push(...placeStraight(m.s, W / 2, y)); y += hS * scale + gap * scale; }
      if (m.t) rings.push(...placeStraight(m.t, W / 2, y));
      if (scale < 0.999) warnings.push(`The title was shrunk to ${Math.round(scale * 100)}% to fit the border.`);
    };

    if (L.pos === 'split') { if (title) block(title, '', 'top'); if (sub) block('', sub, 'bottom'); }
    else block(title, sub, L.pos === 'top' ? 'top' : 'bottom');

    const paths = rings.filter((r) => r.length >= 3).map((r) => G.toC(r));
    return { paths: paths.length ? G.union(paths) : [], warnings };
  }

  /**
   * A text label placed on the map: rings in mm (y up), centred on (x, y) (the middle of
   * the capitals), turned `angle` degrees anticlockwise, with overlapping strokes merged
   * so the rings combine even-odd like the icons.
   */
  function markRings(text, fontKey, capH, angle, x, y) {
    const t = String(text || '').trim();
    const font = getFont(fontKey) || getFont('oswald');
    if (!t || !font || !(capH > 0)) return [];
    const line = shapeLine(t, font, capH, 0.04);
    const a = ((+angle || 0) * Math.PI) / 180, c = Math.cos(a), sn = Math.sin(a);
    const paths = line.rings.filter((r) => r.length >= 3).map((r) => G.toC(r.map(([u, v]) => {
      const vv = v - capH / 2;
      return [x + u * c - vv * sn, y + u * sn + vv * c];
    })));
    return paths.length ? G.union(paths).map(G.fromC) : [];
  }

  /** "37.7935° N · 122.4125° W" */
  function formatCoords(lat, lng) {
    return `${Math.abs(lat).toFixed(4)}° ${lat >= 0 ? 'N' : 'S'} · ${Math.abs(lng).toFixed(4)}° ${lng >= 0 ? 'E' : 'W'}`;
  }

  root.LMText = { FONTS, bands, geometry, plate, formatCoords, getFont, markRings };
})(typeof window !== 'undefined' ? window : globalThis);
