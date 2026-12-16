/*
 * export.js — write the layer stack as laser-ready PDF + SVG files, a stacked
 * preview, and a plain-language instruction sheet, all bundled into a ZIP.
 *
 * Colour convention (what Epilog's "split by colour" sees):
 *   RED   #FF0000 hairline stroke  -> Vector CUT (through the material)
 *   BLUE  #0000FF hairline stroke  -> Vector SCORE (light alignment guide)
 *   BLACK #000000 solid fill       -> Raster ENGRAVE
 */
(function (root) {
  'use strict';
  const G = root.LMGeom;
  const HAIR_MM = 0.0254; // 0.001 in — Epilog's vector-line threshold
  const COLORS = { cut: '#FF0000', score: '#0000FF', engrave: '#000000' };
  // Inkscape draws a 0.0254 mm line at ~1/10 of a screen pixel, so cut and score lines look
  // blank on its canvas and in the Epilog preview. Its hairline mode draws them 1 px wide on
  // screen and prints them as a true device hairline (PDF "0 w"), which the driver reads as a
  // vector. Other programs ignore the property and use the 0.001\" stroke-width.
  const HAIRLINE = ' style="-inkscape-stroke:hairline"';
  // Blank margin around the artwork on every page. Print drivers (Inkscape → Epilog) drop
  // lines that sit exactly on the page edge, so the outer cut must not touch it.
  const MARGIN = 5;

  const f3 = (v) => (Math.round(v * 1000) / 1000).toString();

  // ---------- naming ----------
  function layerName(n, N) {
    const tag = N === 1 ? 'single' : n === 1 ? 'bottom' : n === N ? 'top' : 'middle';
    return `Layer-${n}-of-${N}_${tag}`;
  }
  function layerRole(n, N, style, wb) {
    if (style === 'lattice') {
      if (N === 1) return 'The street lattice — one connected cut-out of the streets.';
      if (wb && n === 1) return 'The water: a solid board, showing wherever the land layer is cut away. Paint or stain it before gluing.';
      if (wb && n === 2) return 'The land: the backer with the water cut out, so the water sits a layer below the shore. Strips under bridges are kept so they cross the water.';
      if (n === 1) return 'Backer board. Paint or stain it before gluing (the streets sit on top of it).';
      if (n === N) return 'Top of the street lattice — the most important roads, standing tallest.';
      return 'Street lattice layer.';
    }
    if (style === 'topo') {
      if (N === 1) return 'The whole map on one board.';
      if (n === 1) return 'Bottom board: the lowest ground (or the deepest water). Solid; everything else is glued onto it.';
      if (n === N) return 'Top layer: the highest ground.';
      return 'Contour layer: the ground above this layer\'s height.';
    }
    if (N === 1) return 'The whole map on one board.';
    if (n === 1) return 'Bottom / backer board. Solid; everything else is glued onto it.';
    if (n === N) return 'Top layer — the city blocks you see on the surface.';
    return 'Middle layer.';
  }

  /** Instruction-sheet row: which heights each contour layer shows. */
  function topoRow(result, s, N) {
    const ti = s.style === 'topo' && result.topoInfo;
    if (!ti || !ti.thresholds.length) return '';
    const e = [ti.min, ...ti.thresholds, ti.max].map((v) => Math.round(v));
    const rows = [];
    for (let b = 0; b + 1 < e.length; b++) rows.push(`layer ${ti.L0 + 1 + b}: ${b === 0 ? `up to ${e[1]} m` : b === e.length - 2 ? `above ${e[b]} m` : `${e[b]}–${e[b + 1]} m`}`);
    return `<tr><th>Heights</th><td>${rows.join(' · ')}<br><small>Land elevation: AWS Terrain Tiles (SRTM, USGS 3DEP and others).</small></td></tr>`;
  }

  // ---------- SVG ----------
  function svgPathData(paths, H, closed) {
    let d = '';
    for (const p of paths) {
      if (p.length < 2) continue;
      d += 'M' + f3(p[0].X / G.SCALE) + ' ' + f3(H - p[0].Y / G.SCALE);
      for (let i = 1; i < p.length; i++) d += 'L' + f3(p[i].X / G.SCALE) + ' ' + f3(H - p[i].Y / G.SCALE);
      if (closed) d += 'Z';
    }
    return d;
  }

  /** opts.only: 'engrave' | 'score' | 'cut' to write just one operation (same page, so the files line up). */
  function layerSVG(layer, s, opts) {
    const { W, H } = s;
    const o = opts || {};
    const want = (op) => !o.only || o.only === op;
    const M = MARGIN;
    const parts = [];
    parts.push(`<?xml version="1.0" encoding="UTF-8"?>`);
    parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${f3(W + 2 * M)}mm" height="${f3(H + 2 * M)}mm" viewBox="${-M} ${-M} ${f3(W + 2 * M)} ${f3(H + 2 * M)}">`);
    parts.push(`<title>${o.title || 'mapsrkool layer'}</title>`);
    if (want('engrave') && layer.engrave.length)
      parts.push(`<g id="ENGRAVE_raster_black"><path fill="${COLORS.engrave}" fill-rule="evenodd" stroke="none" d="${svgPathData(layer.engrave, H, true)}"/></g>`);
    if (want('score') && layer.score.length)
      parts.push(`<g id="SCORE_vector_blue"><path fill="none" stroke="${COLORS.score}" stroke-width="${HAIR_MM}"${HAIRLINE} d="${svgPathData(layer.score, H, false)}"/></g>`);
    if (want('cut')) parts.push(`<g id="CUT_vector_red"><path fill="none" stroke="${COLORS.cut}" stroke-width="${HAIR_MM}"${HAIRLINE} d="${svgPathData(layer.cut, H, true)}"/></g>`);
    parts.push('</svg>');
    return parts.join('\n');
  }

  /** On-screen / in-zip "what it will look like" render of the assembled stack. */
  function previewSVG(result, s, opts) {
    const o = opts || {};
    const { W, H } = s;
    const N = result.layers.length;
    const col = (k) => layerColor(k, N, s.materials);
    const show = o.only ? result.layers.filter((l) => l.n === o.only) : result.layers.filter((l) => !o.upTo || l.n <= o.upTo);
    const sh = Math.max(W, H) / 600;
    const out = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-sh * 3} ${-sh * 3} ${f3(W + sh * 8)} ${f3(H + sh * 8)}" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">`];
    out.push(`<defs><filter id="lm-sh" x="-5%" y="-5%" width="110%" height="110%"><feDropShadow dx="${f3(sh * 0.8)}" dy="${f3(sh * 1.2)}" stdDeviation="${f3(sh * 0.9)}" flood-color="#000" flood-opacity="0.55"/></filter>` +
      `<filter id="lm-grain" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="0.012 0.32" numOctaves="2" seed="7" result="n"/>` +
      `<feColorMatrix in="n" type="matrix" values="0 0 0 0 0.30  0 0 0 0 0.17  0 0 0 0 0.05  0.9 0 0 0 -0.32" result="t"/>` +
      `<feComposite in="t" in2="SourceAlpha" operator="in" result="g"/><feMerge><feMergeNode in="SourceGraphic"/><feMergeNode in="g"/></feMerge></filter></defs>`);
    const mat = (k) => MATERIALS[(s.materials || [])[k - 1]] || MATERIALS.birch;
    for (const l of show) {
      if (l.printed && result.base) { // coloured printed plate
        const b = result.base;
        out.push(`<path d="${svgPathData(b.under, H, true)}" fill="${b.colors.land}" fill-rule="evenodd"/>`);
        for (const key of ['land', 'water', 'parks', 'buildings', 'streets', 'title', 'icons', 'labels']) {
          const r = b.regions[key];
          if (r && r.length) out.push(`<path d="${svgPathData(r, H, true)}" fill="${b.colors[key]}" fill-rule="evenodd"/>`);
        }
        continue;
      }
      if (l.n === 1 && !o.only && result.base && result.base.kind === 'buildings' && result.base.regions.buildings.length) {
        out.push(`<path d="${svgPathData(result.base.regions.buildings, H, true)}" fill="${result.base.colors.buildings}" fill-rule="evenodd"/>`);
      }
      const d = svgPathData(l.board, H, true);
      const grain = o.grain !== false && mat(l.n).wood ? ' filter="url(#lm-grain)"' : '';
      out.push(`<g${l.n > 1 && !o.only ? ' filter="url(#lm-sh)"' : ''}><path d="${d}" fill="${col(l.n)}" fill-rule="evenodd"${grain}/></g>`);
      if (l.engrave.length) out.push(`<path d="${svgPathData(l.engrave, H, true)}" fill="${isDark(col(l.n)) ? 'rgba(0,0,0,0.4)' : 'rgba(45,22,6,0.55)'}" fill-rule="evenodd"/>`);
      if (!o.only && l.outline && l.outline.length) out.push(`<path d="${svgPathData(l.outline, H, false)}" fill="none" stroke="${isDark(col(l.n)) ? 'rgba(255,255,255,.45)' : 'rgba(45,22,6,.6)'}" stroke-width="${f3(sh * 0.7)}"/>`);
      if (o.only && l.score.length) out.push(`<path d="${svgPathData(l.score, H, false)}" fill="none" stroke="#2050ff" stroke-width="${f3(sh * 0.6)}"/>`);
    }
    out.push('</svg>');
    return out.join('');
  }

  /** Sheet materials a layer can be made from (colours are for the preview). */
  const MATERIALS = {
    birch: { name: 'Baltic birch', color: '#e8cfa0', wood: true, buy: 'Baltic birch plywood' },
    maple: { name: 'Maple', color: '#efdfbf', wood: true, buy: 'maple plywood' },
    cherry: { name: 'Cherry', color: '#b06a3f', wood: true, buy: 'cherry plywood' },
    walnut: { name: 'Walnut', color: '#5b3b25', wood: true, buy: 'walnut plywood' },
    black: { name: 'Painted black', color: '#1c1c1e', paint: 'matte black', buy: 'MDF or birch, painted matte black' },
    navy: { name: 'Painted navy', color: '#1e2b45', paint: 'navy blue', buy: 'MDF or birch, painted navy blue' },
    blue: { name: 'Painted blue', color: '#3e6e98', paint: 'blue', buy: 'MDF or birch, painted blue' },
    white: { name: 'Painted white', color: '#f1eee7', paint: 'white', buy: 'MDF or birch, painted white' },
  };
  /** Quick colour schemes: [bottom layer, every layer above]. */
  const SCHEMES = {
    'birch-black': { name: 'Birch on black', bottom: 'black', top: 'birch' },
    'birch-walnut': { name: 'Birch on walnut', bottom: 'walnut', top: 'birch' },
    'walnut-birch': { name: 'Walnut on birch', bottom: 'birch', top: 'walnut' },
    'walnut-white': { name: 'Walnut on white', bottom: 'white', top: 'walnut' },
    'birch-navy': { name: 'Birch on navy', bottom: 'navy', top: 'birch' },
    'maple-navy': { name: 'Maple on navy', bottom: 'navy', top: 'maple' },
    'depth': { name: 'Depth shading (dark → light)', depth: true },
  };
  function schemeMaterials(key, N) {
    const sc = SCHEMES[key] || SCHEMES['birch-black'];
    if (sc.depth) {
      if (N === 1) return ['birch'];
      const mids = [];
      for (let i = 0; i < N - 2; i++) mids.push(i < (N - 2) / 2 ? 'cherry' : 'maple');
      return ['walnut', ...mids, 'birch'];
    }
    return Array.from({ length: N }, (_, i) => (i === 0 && N > 1 ? sc.bottom : sc.top));
  }
  function isDark(color) {
    let r, g, b;
    if (color[0] === '#') { r = parseInt(color.slice(1, 3), 16); g = parseInt(color.slice(3, 5), 16); b = parseInt(color.slice(5, 7), 16); }
    else [r, g, b] = (color.match(/\d+/g) || [200, 200, 200]).map(Number);
    return r * 0.3 + g * 0.59 + b * 0.11 < 110;
  }
  /** Colour of layer k (1 = bottom) in the stacked preview. */
  function layerColor(k, N, materials) {
    const m = MATERIALS[(materials || [])[k - 1]];
    return m ? m.color : MATERIALS.birch.color;
  }

  /** Laser-file look (red/blue/black on white) for on-screen layer inspection. */
  function laserViewSVG(layer, s) {
    const { W, H } = s;
    const sw = Math.max(W, H) / 900;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -2 ${f3(W + 4)} ${f3(H + 4)}" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">` +
      `<rect x="-2" y="-2" width="${f3(W + 4)}" height="${f3(H + 4)}" fill="#fff"/>` +
      (layer.engrave.length ? `<path d="${svgPathData(layer.engrave, H, true)}" fill="#111" fill-rule="evenodd"/>` : '') +
      (layer.score.length ? `<path d="${svgPathData(layer.score, H, false)}" fill="none" stroke="#0000ff" stroke-width="${f3(sw)}"/>` : '') +
      `<path d="${svgPathData(layer.cut, H, true)}" fill="none" stroke="#ff0000" stroke-width="${f3(sw)}"/></svg>`;
  }

  // ---------- PDF ----------
  const enc = new TextEncoder();
  async function deflate(bytes) {
    if (typeof CompressionStream === 'undefined') return null;
    const cs = new CompressionStream('deflate');
    const stream = new Blob([bytes]).stream().pipeThrough(cs);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  function pdfContent(layer) {
    const k = 72 / 25.4;
    const c = [];
    const n = (v) => (Math.round((v / G.SCALE) * 1000) / 1000).toString();
    const pathOps = (paths, closed) => {
      for (const p of paths) {
        if (p.length < 2) continue;
        c.push(n(p[0].X) + ' ' + n(p[0].Y) + ' m');
        for (let i = 1; i < p.length; i++) c.push(n(p[i].X) + ' ' + n(p[i].Y) + ' l');
        if (closed) c.push('h');
      }
    };
    c.push('q', `${k.toFixed(6)} 0 0 ${k.toFixed(6)} ${(MARGIN * k).toFixed(4)} ${(MARGIN * k).toFixed(4)} cm`, '1 J 1 j');
    if (layer.engrave.length) { c.push('0 0 0 rg'); pathOps(layer.engrave, true); c.push('f*'); }
    if (layer.score.length) { c.push('0 0 1 RG', `${HAIR_MM} w`); pathOps(layer.score, false); c.push('S'); }
    c.push('1 0 0 RG', `${HAIR_MM} w`); pathOps(layer.cut, true); c.push('S');
    c.push('Q');
    return c.join('\n');
  }

  async function layerPDF(layer, s, title) {
    const wPt = ((s.W + 2 * MARGIN) * 72) / 25.4, hPt = ((s.H + 2 * MARGIN) * 72) / 25.4;
    const raw = enc.encode(pdfContent(layer));
    const z = await deflate(raw);
    const chunks = [];
    let len = 0;
    const offsets = [];
    const push = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; chunks.push(b); len += b.length; };
    const obj = (i, body) => { offsets[i] = len; push(`${i} 0 obj\n`); body(); push('\nendobj\n'); };
    push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
    obj(2, () => push('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'));
    obj(3, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wPt.toFixed(3)} ${hPt.toFixed(3)}] /Contents 4 0 R /Resources << >> >>`));
    obj(4, () => {
      const data = z || raw;
      push(`<< /Length ${data.length}${z ? ' /Filter /FlateDecode' : ''} >>\nstream\n`);
      push(data);
      push('\nendstream');
    });
    const safeTitle = (title || 'mapsrkool').replace(/[()\\]/g, '');
    obj(5, () => push(`<< /Title (${safeTitle}) /Producer (mapsrkool) >>`));
    const xref = len;
    let x = `xref\n0 6\n0000000000 65535 f \n`;
    for (let i = 1; i <= 5; i++) x += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
    push(x);
    push(`trailer\n<< /Size 6 /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    const out = new Uint8Array(len);
    let o = 0;
    for (const ch of chunks) { out.set(ch, o); o += ch.length; }
    return out;
  }

  // ---------- one-sheet nesting ----------
  /** If all layers fit on the bed side by side, lay them out on one sheet. */
  function sheetLayout(s, N, bed, gap) {
    const g = gap == null ? 6 : gap;
    for (let cols = N; cols >= 1; cols--) {
      const rows = Math.ceil(N / cols);
      const w = cols * s.W + (cols - 1) * g, h = rows * s.H + (rows - 1) * g;
      if (w <= bed.w && h <= bed.h) return { cols, rows, w, h, gap: g };
    }
    return null;
  }

  function sheetLayers(result, s, lay) {
    const shift = (paths, dx, dy) => paths.map((p) => p.map((q) => ({ X: q.X + dx, Y: q.Y + dy })));
    const L = { cut: [], score: [], engrave: [] };
    result.layers.forEach((l, i) => {
      const c = i % lay.cols, r = Math.floor(i / lay.cols);
      const dx = Math.round(c * (s.W + lay.gap) * G.SCALE);
      const dy = Math.round((lay.h - s.H - r * (s.H + lay.gap)) * G.SCALE);
      L.cut.push(...shift(l.cut, dx, dy));
      L.score.push(...shift(l.score, dx, dy));
      L.engrave.push(...shift(l.engrave, dx, dy));
    });
    return L;
  }

  // ---------- instructions ----------
  const matOf = (s, k) => MATERIALS[(s.materials || [])[k - 1]] || MATERIALS.birch;
  /** Is layer 1 3D-printed (the colour plate), rather than wood? Printed buildings keep it wood. */
  const plateBase = (s) => !!s.printBase && s.printBase.kind !== 'buildings';
  /** "At a glance" rows: material per layer + a shopping list. */
  function materialRows(s, N) {
    const per = [];
    const printed = plateBase(s);
    for (let k = N; k >= 1; k--) per.push(`Layer ${k}: <b>${k === 1 && printed ? '3D-printed in colour' : matOf(s, k).name}</b>`);
    const counts = new Map();
    for (let k = printed ? 2 : 1; k <= N; k++) { const b = matOf(s, k).buy; counts.set(b, (counts.get(b) || 0) + 1); }
    const shop = [...counts].map(([b, n]) => `${n} × ${b}`).join(', ');
    const minIn = `${(s.W / 25.4).toFixed(2)}″ × ${(s.H / 25.4).toFixed(2)}″`;
    return `<tr><th>Materials</th><td>${per.join('<br>')}</td></tr>` +
      `<tr><th>Shopping list</th><td>${shop} — ${s.thickness} mm thick, each at least ${f3(s.W)} × ${f3(s.H)} mm (${minIn}). Note: “12×12” craft sheets usually measure about 11.75″.</td></tr>`;
  }
  function paintSteps(s, N) {
    const painted = [];
    for (let k = plateBase(s) ? 2 : 1; k <= N; k++) if (matOf(s, k).paint) painted.push(`layer ${k} (${matOf(s, k).paint})`);
    if (!painted.length) return '';
    return `<li>Paint ${painted.join(', ')} after cutting and before gluing. Spray paint gives the smoothest finish; let it dry fully.</li>`;
  }
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const inch = (mm) => (mm / 25.4).toFixed(2) + '"';

  /** Instructions for the 3D-printed base. */
  function printSection(base, s, files) {
    const nT = base.tiles.length, z = base.z, P = base.settings;
    const names = { land: 'Land & plate', water: 'Water', parks: 'Parks', buildings: 'Buildings', streets: 'Streets on the base', title: 'Title', icons: 'Icons', labels: 'Text labels' };
    const used = [...new Set(base.tiles.flatMap((t) => t.parts.map((p) => p.key)))];
    const slot = root.LMPrintBase.slots(base);
    const colourRows = used.slice().sort((a, b) => slot[a] - slot[b]).map((k) => `<tr><td><b>${slot[k]}</b></td><td><span class="sw" style="background:${base.colors[k]}"></span>${names[k]}</td><td>${k === 'land' ? 'Most of the plate, and everything below the coloured top' : 'Top ' + f3(z.skin) + ' mm'}</td></tr>`).join('');
    const nSlots = Math.max(...Object.values(slot));
    const tileRows = (files.base || []).map(({ tile, mf }) => `<tr><td><b>${tile.n}</b></td><td><code>${mf}</code></td><td>${f3(tile.bbox.x1 - tile.bbox.x0)} × ${f3(tile.bbox.y1 - tile.bbox.y0)} mm${nT > 1 ? `, column ${tile.col}, row ${tile.row} (from the bottom left)` : ''}</td></tr>`).join('');
    return `<h2>Printing the base</h2>
<p>Layer 1 is 3D-printed in colour instead of cut. The colours show through the gaps between the wooden streets. The city blocks stand ${f3(z.recess)} mm above the flat seat the wood rests on, so the lattice drops into place${base.regions.water && P.water !== 'level' ? `, and the water sits lower than the streets${base.depthInfo ? `, deeper where the real sea floor is deeper (down to ${Math.round(base.depthInfo.max)} m)` : ''}` : ''}.</p>
<table><tr><th>Tile</th><th>File</th><th>Size</th></tr>${tileRows}</table>
${nT > 1 ? `<p>The plate is bigger than your printer, so it is split into ${nT} tiles. The joins follow the streets: ${Math.round(base.hidden * 100)}% of their length is hidden under the wood. <code>print/base-layout.svg</code> shows where each tile goes.</p><div class="preview"><img src="print/base-layout.svg" style="width:100%" alt="layout of the base tiles"></div>` : ''}
<table><tr><th>Filament</th><th>Colour</th><th>Where</th></tr>${colourRows}</table>
<ol>
<li>Load ${nSlots === 1 ? 'the filament' : `the ${nSlots} filaments`} into your AMS in the order above (filament 1 in slot 1, and so on), and sync the AMS in Bambu Studio so its filament list matches.</li>
<li>Open ${nT > 1 ? 'each tile’s' : 'the'} <code>.3mf</code> in Bambu Studio or OrcaSlicer. It loads as one object with a named part per colour, already set to filaments 1–${nSlots}${nT > 1 ? ', the same in every tile' : ''}. Expand the object in the object list to check. Leave the parts where they are, and don't use “Split to objects”. (PrusaSlicer loads the parts too, but you assign the filaments yourself.)</li>
<li>Print with <b>0.2 mm layers</b>: every height in the model is a multiple of 0.2 mm, so the colours change cleanly. Use 2–3 walls and 15% infill; no supports are needed.</li>
<li>Filament only changes in the top ${f3(z.top - Math.min(z.seat, z.waterLow == null ? z.seat : z.waterLow) + z.skin)} mm, so purge waste stays low. Matte filament looks best next to wood.</li>
</ol>
<p class="note">Plate: ${f3(z.top)} mm thick at the blocks, ${f3(z.seat)} mm under the wood. Clearance around the wood: ${f3(P.clearance)} mm per side. If the lattice is too tight, raise the clearance in mapsrkool and print again.</p>`;
  }

  /** Instructions for the printed buildings that stand through layer 1. */
  function insertSection(base, s, files) {
    const nT = base.tiles.length, z = base.z, P = base.settings;
    const tileRows = (files.base || []).map(({ tile, mf }) => `<tr><td><b>${tile.n}</b></td><td><code>${mf}</code></td><td>${f3(tile.bbox.x1 - tile.bbox.x0)} × ${f3(tile.bbox.y1 - tile.bbox.y0)} mm${nT > 1 ? `, column ${tile.col}, row ${tile.row} (from the bottom left)` : ''}</td></tr>`).join('');
    return `<h2>Printing the buildings</h2>
<p>${base.below > 1 ? `Layers 1–${base.below} are wood, with ${base.count} window${base.count === 1 ? '' : 's'} cut through them` : `Layer 1 is wood, with ${base.count} window${base.count === 1 ? '' : 's'} cut through it`} where the buildings are. The buildings are printed standing on a thin sheet that goes under layer 1: they come up through the windows and stand at their real height above the wood${P.bScale && +P.bScale !== 1 ? ` (× ${+P.bScale})` : ''}. Buildings that touch, or stand too close to leave a strong strip of wood between them, share a window; ones too small to cut cleanly are left out${base.kept < 1 ? ` (${Math.round(base.kept * 100)}% of the buildings' area made it in)` : ''}.</p>
<table><tr><th>Piece</th><th>File</th><th>Size</th></tr>${tileRows}</table>
${nT > 1 ? `<p>The sheet is bigger than your printer, so it is split into ${nT} pieces along seams that steer around the buildings. <code>print/buildings-layout.svg</code> shows where each goes.</p><div class="preview"><img src="print/buildings-layout.svg" style="width:100%" alt="layout of the building pieces"></div>` : ''}
<ol>
<li>Print in <b>one filament</b>: only the buildings show, so pick one colour for all of them. Matte white, warm grey or a stone colour reads like an architect's model next to wood.</li>
<li>Use <b>0.2 mm layers</b>, 2–3 walls and 15% infill. No supports are needed. A smooth build plate gives the sheet a flat underside.</li>
<li>The single-colour STL and the 3MF are the same model; use whichever your slicer likes.</li>
</ol>
<p class="note">Sheet: ${f3(z.sheet)} mm. The wood sits on it, so the buildings rise ${f3(z.surface)} mm before they reach the top of layer 1, and up to ${f3(z.roof - z.surface)} mm above it. Each window is ${f3(P.clearance)} mm bigger than its buildings on every side; if they bind, raise the clearance in mapsrkool and cut layer 1 again.</p>`;
  }

  function readme(result, s, meta, files) {
    const N = result.layers.length;
    const base = result.base;
    const insert = !!base && base.kind === 'buildings';
    const plate = !!base && !insert;
    const wbase = !!(root.LMBuild && root.LMBuild.waterBase(s));
    const first = plate ? 2 : 1; // first laser-cut layer
    const rows = result.layers.map((l) => {
      if (l.printed && base) return `<tr><td><b>1</b></td><td><code>print/</code></td><td>3D-printed base in colour${base.tiles.length > 1 ? `, in ${base.tiles.length} tiles` : ''}. See <i>Printing the base</i> below.</td><td>3D print</td></tr>`;
      const name = layerName(l.n, N);
      const ops = [];
      if (l.engrave.length) ops.push('<span class="k">Engrave</span>');
      if (l.score.length) ops.push('<span class="s">Score</span>');
      ops.push('<span class="c">Cut</span>');
      return `<tr><td><b>${l.n}</b></td><td><code>${name}.pdf</code><br><code>${name}.svg</code></td><td>${esc(layerRole(l.n, N, s.style, root.LMBuild && root.LMBuild.waterBase(s)))}${l.pieces > 1 ? ` <br><small>${l.pieces} separate pieces — keep them in place on the bed, then glue.</small>` : ''}${l.marks ? ` <br><small>The dark engraved patches show where the ${l.marks} loose piece${l.marks === 1 ? '' : 's'} of layer ${l.n + 1} go.</small>` : ''}</td><td>${ops.join(' → ')}</td></tr>`;
    }).join('');
    const catRows = Object.entries(s.cats).filter(([, c]) => c.on && c.mode !== 'off').map(([k, c]) => {
      const lab = (root.LMOsm.CATEGORIES.find((x) => x.key === k) || { label: k }).label;
      let how;
      const lo = s.style === 'lattice' && root.LMBuild && root.LMBuild.waterBase(s) ? 3 : N >= 2 ? 2 : 1; // first lattice layer
      if (c.mode === 'base') how = 'Its own layer at the bottom (layer 1), showing through the land on layer 2';
      else if (c.mode === 'engrave') how = 'Engraved on the surface';
      else if (typeof c.mode === 'string' && c.mode.startsWith('depth:')) {
        const T = Math.min(+c.mode.slice(6), N - 1), di = result.depthInfo || { thresholds: [] };
        const t = di.thresholds;
        how = t.length
          ? `Depth bands: shallow water (0–${t[0]} m) cut to layer ${T}` + t.map((d, i) => `, deeper than ${d} m cut to layer ${T - 1 - i}`).join('') + (di.max ? ` (deepest ≈ ${Math.round(di.max)} m)` : '')
          : `Cut away down to layer ${T} (no depth data was available here)`;
        if (t.length && di.lakes && di.lakes.length) {
          how += '<br><small>' + di.lakes.map((L) => `${esc(L.name || (L.sea ? 'Sea' : 'Unnamed water'))}: ${L.how === 'surveyed' ? `surveyed depth (${L.src === 'noaa' ? 'NOAA NCEI' : 'AWS Terrain Tiles'})` : L.how === 'estimated' ? `estimated from the shoreline, ${Math.round(L.max)} m deep${L.src === 'wikidata' ? ' (Wikidata)' : ' (assumed)'}` : 'no depth known'}`).join(' · ') + '</small>';
        }
      } else if (c.mode === 'outline') how = 'Outline lightly scored (blue) where it is visible';
      else if (s.style === 'lattice') { const top = Math.min(Math.max(c.mode, lo), N); how = `Raised: wood piece on layer${top > lo ? `s ${lo}–${top}` : ` ${top}`}`; }
      else how = `Cut away down to layer ${Math.min(c.mode, N - 1)}${c.shade ? ' (and engraved there for shading)' : ''}`;
      return `<tr><td>${esc(lab)}</td><td>${how}</td></tr>`;
    }).join('');
    const iconRows = (s.icons || []).map((ic) => {
      const lab = ic.type === 'text' ? `Text “${esc(ic.text || '')}”` : `Icon ${esc(root.LMIcons && root.LMIcons.ICONS[ic.type] ? root.LMIcons.ICONS[ic.type].label : ic.type)}`;
      const mode = N === 1 && ic.mode !== 'engrave' ? 'engrave' : ic.mode;
      let how;
      if (mode === 'engrave') how = plate ? 'Printed in colour on the base where it shows between the wood, engraved where it crosses the wood' : 'Engraved on the surface';
      else if (s.style === 'lattice') how = mode === 'raised' ? `Solid wood, layers 2–${N}` : `Solid wood, layers 2–${Math.min(mode, N)}`;
      else how = mode === 'raised' ? 'Solid top: full height, with a cut gap around it on the top layer so it stands out (sits above any water or streets beneath it)' : `Cut away down to layer ${Math.min(mode, N - 1)}`;
      return `<tr><td>${lab} (${ic.size} mm) at ${(+ic.lat).toFixed(5)}, ${(+ic.lng).toFixed(5)}</td><td>${how}</td></tr>`;
    }).join('');
    const totalT = (insert ? s.thickness * N + base.z.sheet : s.thickness * N - (base ? s.thickness - base.z.seat : 0)).toFixed(1);
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>mapsrkool — ${esc(meta.place || 'map')} — start here</title>
<style>
body{font:15px/1.55 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;max-width:860px;margin:32px auto;padding:0 20px;color:#222}
h1{font-size:26px;margin-bottom:0}h2{margin-top:34px;border-bottom:2px solid #e3d3b8;padding-bottom:4px}
.sub{color:#777;margin-top:4px}table{border-collapse:collapse;width:100%;margin:10px 0}td,th{border:1px solid #ddd;padding:7px 9px;text-align:left;vertical-align:top}
th{background:#f6efe3}code{background:#f3f3f3;padding:1px 4px;border-radius:3px;font-size:13px}
.c{color:#e00;font-weight:600}.s{color:#00f;font-weight:600}.k{color:#000;font-weight:600}
.sw{display:inline-block;width:14px;height:14px;vertical-align:-2px;margin-right:6px;border:1px solid #999}
ol li{margin:6px 0}.note{background:#fff8e6;border-left:4px solid #f0b400;padding:10px 14px;margin:14px 0}
.preview{border:1px solid #ddd;border-radius:6px;padding:10px;background:#faf7f2;max-width:520px}
</style></head><body>
<h1>Your laser-cut map: ${esc(meta.place || 'Custom location')}</h1>
<div class="sub">Made with mapsrkool on ${esc(meta.date)} · map data © OpenStreetMap contributors (ODbL)</div>

<h2>At a glance</h2>
<table>
<tr><th>Finished size</th><td>${f3(s.W)} × ${f3(s.H)} mm (${inch(s.W)} × ${inch(s.H)}), ${s.shape === 'circle' ? 'round' : s.shape === 'hex' ? 'hexagon' : s.shape === 'custom' ? `custom outline${s.outline ? ` (${String(s.outline.label || '').replace(/^• /, '')})` : ''}` : 'rectangle'}</td></tr>
<tr><th>Style</th><td>${s.style === 'lattice' ? 'Street lattice — the streets are the wood, on a backer board' : s.style === 'topo' ? 'Topographic — each layer is the land above one height' : 'Layered city blocks — streets and water are cut away'}</td></tr>
${topoRow(result, s, N)}
<tr><th>Layers</th><td>${insert ? `${N} board${N > 1 ? 's' : ''} of ${s.thickness} mm material on a ${f3(base.z.sheet)} mm printed sheet of buildings` : base ? `A 3D-printed base plus ${N - 1} board${N > 2 ? 's' : ''} of ${s.thickness} mm material` : `${N} board${N > 1 ? 's' : ''} of ${s.thickness} mm material`} → about ${totalT} mm thick when glued${insert ? ', with the buildings standing above that' : ''}</td></tr>
${materialRows(s, N)}
<tr><th>Area shown</th><td>${esc(meta.areaText || '')}<br><small>Centre ${esc(meta.center || '')}</small></td></tr>
${s.label && s.label.on && (s.label.title || (s.label.showSub && s.label.sub)) ? `<tr><th>Title</th><td>“${esc(s.label.title)}”${s.label.showSub && s.label.sub ? ` / “${esc(s.label.sub)}”` : ''} — ${s.label.mode === 'cut' && N >= 2 ? 'cut out of the upper layers so the bottom layer shows through the letters (keep the loose centres of letters like O and A and glue them back in place)' : 'engraved on the top layer'}</td></tr>` : ''}
${s.wood ? `<tr><th>Wood</th><td>Already cut, from <code>${esc(s.wood.name)}</code>. The wooden layer files here are copies of that ZIP's; only the printed base is new.</td></tr>` : ''}
${s.border > 0 ? `<tr><th>Border</th><td>${s.border} mm solid rim on every layer (keeps the pieces lined up)</td></tr>` : ''}
</table>
<div class="preview"><img src="preview.svg" style="width:100%" alt="preview of the finished map"></div>

<h2>The files</h2>
<p>Each board is one file. <b>Use the PDF files</b> (folder <code>pdf/</code>) — they import cleanly into the Epilog Software Suite. The <code>svg/</code> folder has identical copies if you prefer SVG (or want to edit in Inkscape/Illustrator). Every file is already at its real, final size: <b>do not scale it when importing.</b> Each page is ${f3(s.W + 2 * MARGIN)} × ${f3(s.H + 2 * MARGIN)} mm: the ${f3(s.W)} × ${f3(s.H)} mm map plus a ${MARGIN} mm blank margin, so no line touches the page edge.</p>
<p>The <code>by-operation/</code> folder has each layer split into separate files: <code>_1-engrave</code>, <code>_2-score</code> and <code>_3-cut</code> (only the ones that layer needs). Every one uses the same page, so they line up exactly. Use them with Inkscape and the Epilog print driver (see below).</p>
<table><tr><th>#</th><th>File</th><th>What it is</th><th>Laser operations (in order)</th></tr>${rows}</table>
${files.sheet ? `<p><b>Bonus:</b> <code>${files.sheet}</code> puts all ${files.sheetN || N} ${result.base ? 'wooden ' : ''}layers side by side on one ${f3(files.sheetW)} × ${f3(files.sheetH)} mm sheet, if you'd rather cut everything from one board in a single job.</p>` : ''}

${files.glb ? `<p><b>3D model:</b> <code>model.glb</code> is a real-size 3D model of the finished piece, in your chosen woods and colours. Open it in any 3D viewer: drag it onto <a href="https://3dviewer.net">3dviewer.net</a>, use Windows 3D Viewer, or import it into Blender. It's handy for showing someone the design before you cut.</p>` : ''}

<h2>Colour key</h2>
<table>
<tr><th>In the file</th><th>Epilog process</th><th>What it does</th></tr>
<tr><td><span class="sw" style="background:#000"></span>Black solid fill</td><td><b>Engrave</b> (raster)</td><td>Darkens the surface — shading, engraved streets/buildings</td></tr>
<tr><td><span class="sw" style="background:#00f"></span>Blue hairline</td><td><b>Vector</b> — low power</td><td>Light score lines showing where the next layer's pieces go. Should barely mark the wood.</td></tr>
<tr><td><span class="sw" style="background:#f00"></span>Red hairline</td><td><b>Vector</b> — full cut</td><td>Cuts all the way through</td></tr>
</table>

<h2>On a Bambu Lab, xTool or Glowforge laser</h2>
<p>Import the files from <code>svg/</code> into Bambu Studio, xTool Creative Space or the Glowforge app, at 100% (don't let it resize the file). Give each colour its own operation, as in the colour key: red lines <b>cut</b>, blue lines <b>score</b> (low power) and black fill <b>engrave</b>. Run them in that order: engrave, then score, then cut. Then put it together as described under <b>Assembly</b> below.</p>

<h2>Cutting it on an Epilog Fusion Pro (Epilog Software Suite)</h2>
<ol>
<li>Put the board for <b>layer ${first}</b> on the bed (${s.thickness} mm material). Home/auto-focus as usual.</li>
<li>In the <b>Epilog Software Suite</b>, choose <b>Import</b> (or drag the file onto the workspace) and pick <code>pdf/${layerName(first, N)}.pdf</code>. Keep it at 100% — the artwork is already ${f3(s.W)} × ${f3(s.H)} mm.</li>
<li>Set <b>Split by: Color</b>. You will get up to three processes:
  <ul>
  <li><b>Black → Engrave</b> (raster). Use your usual engrave preset for this wood.</li>
  <li><b>Blue → Vector</b> with low power (just enough to mark — e.g. a third of your cut power, higher speed).</li>
  <li><b>Red → Vector</b> cut preset for ${s.thickness} mm material.</li>
  </ul></li>
<li>Order the processes <b>Engrave → Blue score → Red cut</b> (cutting last stops loose pieces from moving before they're engraved). If available, enable inside-out vector sorting.</li>
<li>Position the job on the bed, print, and wait for it to finish <b>before moving anything</b>. Lift the pieces out together so they stay in their arrangement.</li>
<li>Repeat for each remaining layer file, in order.</li>
</ol>
<h2>Cutting it from Inkscape with the Epilog print driver</h2>
<p>In a raster (engrave) job the driver engraves <i>everything</i> on the page, cut lines included. So send each operation as its own job, using the files in <code>by-operation/</code>, without moving the board in between:</p>
<ol>
<li>Open <code>by-operation/…_1-engrave.svg</code> in Inkscape. Check <b>Document Properties</b> shows ${f3(s.W + 2 * MARGIN)} × ${f3(s.H + 2 * MARGIN)} mm and don't move or resize anything. Print → Epilog Engraver, job type <b>Raster</b> (Engrave), with your engrave settings.</li>
<li>Without moving the board, open <code>…_2-score.svg</code> (if that layer has one) and print it as a <b>Vector</b> job with low power, just enough to mark.</li>
<li>Open <code>…_3-cut.svg</code> and print it as a <b>Vector</b> job with your cut settings for ${s.thickness} mm material.</li>
</ol>
<p>Because every file has the same page size and the same blank margin, the jobs land in the same place on the bed. Use the same print position (e.g. top-left) for all three. If your driver does offer <b>Combined</b> mode with <b>Color Mapping</b> (red = cut, blue = light vector, black = engrave), you can print the single file from <code>svg/</code> instead.</p>
<div class="note"><b>Speeds/power:</b> start from Epilog's recommended settings for your wattage and wood, and do a small test cut first. Thin pieces (narrow city blocks) can char easily — a little extra speed with air assist on helps.</div>

${insert ? insertSection(base, s, files) : base ? printSection(base, s, files) : ''}
<h2>Assembly</h2>
<ol>
${paintSteps(s, N)}${insert ? `<li>Lay the printed sheet flat, buildings up${base.tiles.length > 1 ? `, with its pieces side by side in the numbered order shown in <code>print/buildings-layout.svg</code>` : ''}.</li>
<li>Lower layer 1 onto it so every building comes up through its window, and glue it to the sheet with a few dots of CA glue or a thin layer of wood glue.${base.tiles.length > 1 ? ' The wood bridges the joins and holds the pieces together.' : ''}${base.below > 1 ? ' Then glue layer 2 (the land) onto layer 1 the same way, over the buildings.' : ''}</li>` : ''}<li>${insert ? (N > base.below ? `Glue layer ${base.below + 1} (the street lattice) onto layer ${base.below}, lining up the outer edges` + (s.border > 0 ? ' and the border rim' : '') + '. The buildings stand in the gaps between the streets.' : 'Done: press it flat while the glue dries.') : base ? `Lay the printed base flat${base.tiles.length > 1 ? ', with its tiles side by side in the numbered order shown in <code>print/base-layout.svg</code>' : ''}. The raised blocks show exactly where the lattice goes.` : wbase ? `Lay the water board (layer 1) flat, and glue the land (layer 2) onto it, lining up the outer edges${s.border > 0 ? ' and the border rim' : ''}. Loose islands go on their engraved marks.` : s.style === 'lattice' && N > 1 ? `Lay the backer (layer 1) flat. The blue score lines on it show where the street lattice goes — they'll be hidden under the streets.` : `Lay layer 1 flat. ${N > 1 ? 'The blue score lines show exactly where each piece of layer 2 goes.' : ''}`}</li>
${N > 1 && !insert ? `<li>${base ? `Drop layer 2 onto the base so the raised blocks poke up through its gaps. Glue it down with a few dots of CA glue or a thin layer of wood glue on the base.${base.tiles.length > 1 ? ' The wood bridges the tile joins and holds the tiles together.' : ''}` : wbase ? `Glue layer 3 (the street lattice) onto the land, lining up the outer edges${s.border > 0 ? ' and the border rim' : ''}.` : `Glue layer 2 on top, lining up the outer edges${s.border > 0 ? ' and the border rim' : ''}.`} ${base ? '' : s.style === 'lattice' ? 'Line the lattice up on the score lines; glue only where it touches.' : 'Small pieces (city blocks) go onto their score-line outlines.'} Wood glue spread thin, or spray adhesive, works well; a few drops of CA glue help with the tiny pieces.</li>
<li>Continue up to layer ${N}. Press under a flat weight while it dries.</li>` : ''}
${N > 2 && insert ? `<li>Continue up to layer ${N}. Press under a flat weight while it dries, resting the weight on the border rather than on the buildings.</li>` : ''}
${s.pins && s.pins.on && s.shape === 'rect' && s.border >= s.pins.d + 2 ? `<li>The four ${s.pins.d} mm holes in the corners line up through every layer — push dowels or toothpicks through them while gluing to keep everything registered.</li>` : ''}
<li>Optional: stain or paint individual layers <i>before</i> gluing (e.g. blue water on layer 1).</li>
</ol>

<h2>What went where</h2>
<table><tr><th>Map feature</th><th>Treatment</th></tr>${catRows}${iconRows}</table>
<p><small>Layer 1 is the bottom. A feature "cut away down to layer 2" is a hole in layers 3 and up, so you see layer 2 at that spot. Settings used are saved in <code>settings.json</code>.</small></p>
</body></html>`;
  }

  // ---------- zip ----------
  async function buildZip(result, s, meta, onStatus) {
    const zip = new root.JSZip();
    const N = result.layers.length;
    const folder = zip.folder(meta.slug || 'mapsrkool');
    const files = {};
    for (const l of result.layers) {
      if (l.printed) continue;
      onStatus && onStatus(`Writing layer ${l.n} files…`);
      const name = layerName(l.n, N);
      const title = `${meta.place || 'mapsrkool'} - layer ${l.n} of ${N}`;
      folder.file(`pdf/${name}.pdf`, await layerPDF(l, s, title));
      folder.file(`svg/${name}.svg`, layerSVG(l, s, { title: esc(title) }));
      // one file per operation, for print drivers that can't split by colour
      const ops = [[1, 'engrave', l.engrave.length], [2, 'score', l.score.length], [3, 'cut', true]].filter(([, , has]) => has);
      for (const [i, op] of ops) folder.file(`by-operation/${name}_${i}-${op}.svg`, layerSVG(l, s, { title: esc(`${title} - ${op}`), only: op }));
    }
    const cutLayers = result.layers.filter((l) => !l.printed);
    const NC = cutLayers.length;
    if (NC > 1 && s.bed) {
      const lay = sheetLayout(s, NC, { w: s.bed.w - 2 * MARGIN, h: s.bed.h - 2 * MARGIN });
      if (lay) {
        const sheet = sheetLayers({ layers: cutLayers }, s, lay);
        const ss = Object.assign({}, s, { W: lay.w, H: lay.h });
        files.sheet = `pdf/All-${NC}-layers_one-sheet.pdf`;
        files.sheetW = lay.w; files.sheetH = lay.h; files.sheetN = NC;
        folder.file(files.sheet, await layerPDF(sheet, ss, `${meta.place || 'mapsrkool'} - all layers`));
        folder.file(`svg/All-${NC}-layers_one-sheet.svg`, layerSVG(sheet, ss, { title: 'all layers' }));
      }
    }
    if (result.base && root.LMPrintBase) {
      files.base = await root.LMPrintBase.addToZip(folder, result.base, meta, onStatus);
      folder.file(`print/${result.base.kind === 'buildings' ? 'buildings' : 'base'}-layout.svg`, root.LMPrintBase.previewSVG(result.base, s).replace('<svg ', '<svg width="' + f3(s.W) + 'mm" height="' + f3(s.H) + 'mm" ').replace(/ width="100%" height="100%"/, ''));
    }
    if (root.LMRender3D && root.THREE && root.THREE.GLTFExporter) {
      try {
        onStatus && onStatus('Building 3D model…');
        folder.file('model.glb', await root.LMRender3D.exportGLB(result, s));
        files.glb = true;
      } catch (e) { console.warn('3D model export failed', e); }
    }
    folder.file('preview.svg', previewSVG(result, s).replace('<svg ', '<svg width="' + f3(s.W) + 'mm" height="' + f3(s.H) + 'mm" ').replace(/ width="100%" height="100%"/, ''));
    folder.file('00_START_HERE.html', readme(result, s, meta, files));
    folder.file('settings.json', JSON.stringify({ meta, settings: s }, null, 2));
    onStatus && onStatus('Compressing ZIP…');
    return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  }

  /**
   * Read a layer file this app wrote back into paths (mm, y up): { cut, score, engrave, board }.
   * H is the map height; the coordinates are map coordinates whatever margin the page has.
   */
  function parseLayerSVG(text, H) {
    const group = (id) => { const m = text.match(new RegExp(`id="${id}"><path[^>]* d="([^"]*)"`)); return m ? m[1] : ''; };
    const paths = (d) => d.split('M').filter((t) => t.trim()).map((sp) => G.toC(sp.replace(/Z/g, '').split('L').map((p) => {
      const [x, y] = p.trim().split(/\s+/).map(Number);
      return [x, H - y];
    }))).filter((p) => p.length >= 2);
    const cut = paths(group('CUT_vector_red')), score = paths(group('SCORE_vector_blue')), engrave = paths(group('ENGRAVE_raster_black'));
    const closed = cut.filter((p) => p.length >= 3);
    return { cut, score, engrave, board: G.union(closed, [], G.CL.PolyFillType.pftEvenOdd) };
  }

  root.LMExport = { parseLayerSVG, MATERIALS, SCHEMES, schemeMaterials, isDark, layerColor, layerSVG, previewSVG, laserViewSVG, layerPDF, buildZip, layerName, sheetLayout, readme };
})(typeof window !== 'undefined' ? window : globalThis);
