/*
 * pricing.js — what a finished map costs us to make, and what we charge for it.
 *
 * Used in three places, so a price is worked out the same way everywhere:
 *   - the map maker (a live quote as the design changes)
 *   - api/order.js (works the price out again on the server; the browser's number is never trusted)
 *   - admin.html (edit the rates below and preview the effect on a few sample maps)
 *
 * RATES are best guesses (Dec 2026) to refine from real orders. The admin page saves edited
 * values to storage; anything not saved falls back to the default here.
 */
(function (root) {
  'use strict';

  const SQIN_PER_SQFT = 144, MM_PER_IN = 25.4;

  // Every rate: default value, unit, and where the number came from.
  const RATES = [
    { group: 'Wood (1/8 in / 3 mm sheets, per sq ft of board)', items: [
      { key: 'wood_birch', label: 'Baltic birch', unit: '$/sq ft', value: 2.6, note: '12×20 in sheets run about $3–5 each in bulk (Woodpeckers, Woodworker’s Source), ≈ $1.80–3.00/sq ft.' },
      { key: 'wood_maple', label: 'Maple plywood', unit: '$/sq ft', value: 5.5, note: 'Laser maple ply sells at roughly 2× birch (Etsy, Flux).' },
      { key: 'wood_cherry', label: 'Cherry plywood', unit: '$/sq ft', value: 6.5, note: 'xTool and RepRap Warehouse 12×12 packs work out around $5–8/sq ft.' },
      { key: 'wood_walnut', label: 'Walnut plywood', unit: '$/sq ft', value: 7.5, note: 'Walnut laser ply is the priciest common veneer, roughly $6–9/sq ft.' },
      { key: 'paint', label: 'Paint for painted boards (navy, black, white, blue)', unit: '$/sq ft', value: 2.0, note: 'Birch plus a painted finish: paint, primer and time.' },
      { key: 'thick_mult', label: 'Thicker boards (6 mm) cost this many times more', unit: '×', value: 1.8, note: 'A 1/4 in sheet costs a little under twice a 1/8 in sheet.' },
      { key: 'waste', label: 'Waste and offcuts', unit: '×', value: 1.35, note: 'Margins, test cuts and sheets that don’t nest perfectly.' },
      { key: 'margin_in', label: 'Extra board around each layer', unit: 'in', value: 1, note: 'Each layer is cut from a board slightly bigger than the map.' },
    ] },
    { group: 'Laser time', items: [
      { key: 'laser_rate', label: 'Laser machine time', unit: '$/min', value: 0.75, note: 'Shops charge $40–200/hour. $45/hour covers our own machine, power, air and lens wear.' },
      { key: 'min_lattice', label: 'Cutting a street-lattice layer', unit: 'min/sq ft', value: 9, note: 'Dense streets are mostly cut line; a guess until we time real jobs.' },
      { key: 'min_blocks', label: 'Cutting a layered-blocks layer', unit: 'min/sq ft', value: 6, note: 'Fewer, bigger shapes than the lattice.' },
      { key: 'min_topo', label: 'Cutting a topographic layer', unit: 'min/sq ft', value: 5, note: 'Long smooth contour lines cut quickly.' },
      { key: 'min_base', label: 'Bottom (backing) layer', unit: 'min/sq ft', value: 2, note: 'Outline, score marks and light engraving only.' },
      { key: 'min_title', label: 'Engraving or cutting the title', unit: 'min', value: 3, note: 'Per map.' },
      { key: 'min_icon', label: 'Each icon or text label', unit: 'min', value: 0.5, note: 'Small engraved or cut marks.' },
    ] },
    { group: '3D printing', items: [
      { key: 'filament', label: 'Filament (PLA)', unit: '$/kg', value: 25, note: 'Bambu PLA Basic is ≈ $23/kg for one spool, ≈ $15/kg in 10-packs (Fabbaloo, Jan 2026).' },
      { key: 'color_waste', label: 'Colour changes (purge waste)', unit: '×', value: 1.3, note: 'Multi-colour prints flush filament at every colour change.' },
      { key: 'g_per_cm2', label: 'Filament per area of printed base', unit: 'g/cm²', value: 0.2, note: 'A ≈ 3 mm plate at ~15% infill with solid top, bottom and walls.' },
      { key: 'g_per_cm2_full', label: 'Filament per area of a fully printed map', unit: 'g/cm²', value: 0.3, note: 'Base plate plus streets, water and buildings standing on it.' },
      { key: 'buildings_mult', label: 'Buildings standing to real height', unit: '×', value: 1.35, note: 'Extra filament and time for tall buildings.' },
      { key: 'terrain_mult', label: 'Hills and terrain', unit: '×', value: 1.4, note: 'A thicker plate where the ground rises.' },
      { key: 'g_per_hour', label: 'Print speed', unit: 'g/hour', value: 20, note: 'Flat plates print fast; colour changes slow it down. Typical for a Bambu Lab printer.' },
      { key: 'print_rate', label: 'Printer time', unit: '$/hour', value: 1.5, note: 'Machine wear, power and failed-print allowance.' },
    ] },
    { group: 'Labour (hands-on time)', items: [
      { key: 'labour_rate', label: 'Labour rate', unit: '$/hour', value: 35, note: 'Our own time: setup, weeding, sanding, gluing, finishing.' },
      { key: 'lab_setup', label: 'Setting up each order', unit: 'min', value: 10, note: 'Loading files, focusing, test cut.' },
      { key: 'lab_weed', label: 'Weeding and sanding cut layers', unit: 'min/sq ft per layer', value: 4, note: 'Popping out pieces and cleaning char.' },
      { key: 'lab_glue', label: 'Gluing each layer', unit: 'min/layer', value: 6, note: 'Glue, align with the score marks, clamp.' },
      { key: 'lab_finish', label: 'Finishing (oil, hanger, inspection)', unit: 'min', value: 15, note: 'Per map.' },
      { key: 'lab_print', label: 'Print preparation and cleanup', unit: 'min/tile', value: 10, note: 'Slicing, removing supports, joining tiles.' },
    ] },
    { group: 'Supplies, packing and shipping (US)', items: [
      { key: 'supplies', label: 'Glue, finish oil, hanging hardware', unit: '$/map', value: 6, note: 'Per laser-cut map.' },
      { key: 'pack_s', label: 'Packing, up to 12.5 in', unit: '$', value: 6, note: 'Box, corners, wrap.' },
      { key: 'pack_m', label: 'Packing, up to 18 in', unit: '$', value: 9, note: '' },
      { key: 'pack_l', label: 'Packing, up to 24 in', unit: '$', value: 13, note: '' },
      { key: 'pack_xl', label: 'Packing, bigger', unit: '$', value: 20, note: '' },
      { key: 'ship_s', label: 'Shipping, up to 12.5 in', unit: '$', value: 14, note: 'USPS Ground Advantage at about 3 lb is ≈ $13–17 depending on distance (2026 rates).' },
      { key: 'ship_m', label: 'Shipping, up to 18 in', unit: '$', value: 20, note: 'Bigger box, around 5 lb; dimensional weight starts to count.' },
      { key: 'ship_l', label: 'Shipping, up to 24 in', unit: '$', value: 30, note: '' },
      { key: 'ship_xl', label: 'Shipping, bigger', unit: '$', value: 55, note: 'Oversize box; UPS Ground with surcharges.' },
    ] },
    { group: 'Frames (ready-made shadow boxes)', items: [
      { key: 'frame_s', label: 'Frame, up to 10 in', unit: '$', value: 24, note: 'A black or natural wood shadow box with an acrylic front, bought ready-made (e.g. Poster Palooza or CustomPictureFrames.com on Amazon).' },
      { key: 'frame_m', label: 'Frame, up to 14 in', unit: '$', value: 34, note: '11 × 14 and 12 × 12 in run about $25–40.' },
      { key: 'frame_l', label: 'Frame, up to 20 in', unit: '$', value: 55, note: '12 × 16 and 16 × 20 in.' },
      { key: 'frame_xl', label: 'Frame, up to 24 in', unit: '$', value: 80, note: '18 × 24 and 24 × 24 in.' },
      { key: 'frame_depth', label: 'Deepest map a frame holds', unit: 'in', value: 1.5, note: 'Usable depth inside the frame. Check this on each listing: sellers mix up frame depth and usable depth.' },
      { key: 'frame_fit', label: 'Fitting the map in its frame', unit: 'min', value: 10, note: 'Mounting, cleaning the front, closing up.' },
      { key: 'frame_ship', label: 'Extra packing and shipping for a frame', unit: '$', value: 8, note: 'A bigger, heavier box.' },
    ] },
    { group: 'Pricing', items: [
      { key: 'markup', label: 'Markup on what it costs us to make', unit: '×', value: 1.45, note: 'Covers card fees (≈ 3%), remakes and profit. Shipping is charged at cost.' },
      { key: 'minimum', label: 'Smallest order', unit: '$', value: 45, note: 'Before shipping.' },
      { key: 'max_in', label: 'Biggest map we sell online (longest side)', unit: 'in', value: 36, note: 'Bigger maps get a “contact us”.' },
      { key: 'days_min', label: 'Making time, from', unit: 'days', value: 5, note: 'Shown with the quote.' },
      { key: 'days_max', label: 'Making time, to', unit: 'days', value: 10, note: '' },
    ] },
  ];

  const DEFAULTS = {};
  for (const g of RATES) for (const it of g.items) DEFAULTS[it.key] = it.value;

  /** Defaults overlaid with saved values (only known keys, only finite non-negative numbers). */
  function mergeRates(saved) {
    const r = Object.assign({}, DEFAULTS);
    if (saved && typeof saved === 'object') {
      for (const k of Object.keys(DEFAULTS)) {
        const v = Number(saved[k]);
        if (saved[k] !== undefined && saved[k] !== '' && Number.isFinite(v) && v >= 0) r[k] = v;
      }
    }
    return r;
  }

  const WOOD_KEY = { birch: 'wood_birch', maple: 'wood_maple', cherry: 'wood_cherry', walnut: 'wood_walnut' };
  const PAINTED = new Set(['black', 'navy', 'blue', 'white']);
  const num = (v, d) => (Number.isFinite(+v) ? +v : d);
  const money = (v) => Math.round(v * 100) / 100;

  // Inside sizes (in) that ready-made shadow boxes come in; either way round.
  const FRAME_SIZES = [[8, 8], [8, 10], [10, 10], [11, 14], [12, 12], [12, 16], [16, 20], [18, 24], [20, 20], [24, 24]];
  const FRAME_STYLES = { black: 'Black', natural: 'Natural wood' };

  /**
   * Can this design go in a ready-made frame? s as for quote(). Returns
   * { ok: true, w, h, depthIn, needIn, tier } with the frame's inside size in inches, or { ok: false, reason }.
   */
  function frameFit(s, savedRates) {
    const R = mergeRates(savedRates);
    if (!s || s.kind === 'print') return { ok: false, reason: 'Frames are for laser-cut maps for now.' };
    if (s.shape === 'hex' || s.shape === 'custom') return { ok: false, reason: 'Frames are rectangles, so they fit rectangle and circle maps.' };
    const Win = num(s.W, 0) / MM_PER_IN, Hin = num(s.H, 0) / MM_PER_IN;
    const size = FRAME_SIZES.find(([a, b]) => (Math.abs(Win - a) < 0.15 && Math.abs(Hin - b) < 0.15) || (Math.abs(Win - b) < 0.15 && Math.abs(Hin - a) < 0.15));
    if (!size) return { ok: false, reason: `Ready-made frames come in standard sizes: ${FRAME_SIZES.map(([a, b]) => a + ' × ' + b).join(', ')} in. Pick one of those to add a frame.` };
    const N = Math.max(1, Math.round(num(s.layers, 1)));
    const needIn = (N * num(s.thickness, 3) + (s.printBase ? 4 : 0)) / MM_PER_IN;
    if (needIn > R.frame_depth + 1e-6) return { ok: false, reason: `This map is ${needIn.toFixed(2)} in deep; the frames hold up to ${R.frame_depth} in. Use fewer or thinner layers to frame it.` };
    const w = Win > Hin ? Math.max(...size) : Math.min(...size), h = Win > Hin ? Math.min(...size) : Math.max(...size);
    const longest = Math.max(w, h);
    return { ok: true, w, h, needIn, depthIn: R.frame_depth, tier: longest <= 10 ? 's' : longest <= 14 ? 'm' : longest <= 20 ? 'l' : 'xl' };
  }
  /** The frame chosen in s.frame = { style: 'black'|'natural', front: 'glass'|'open' }, if it fits; else null. */
  function chosenFrame(s, savedRates) {
    const f = s && s.frame;
    if (!f || !FRAME_STYLES[f.style]) return null;
    const fit = frameFit(s, savedRates);
    return fit.ok ? Object.assign({ style: f.style, front: f.front === 'open' ? 'open' : 'glass', name: FRAME_STYLES[f.style] }, fit) : null;
  }

  /**
   * Quote a design. s is the map maker's build settings: settingsForBuild() for laser maps,
   * or { kind: 'print', W, H, print: {...} } for fully printed ones. Sizes are in mm.
   * Returns { ok, total, lines: [{ label, amount }], shipping, days, note } — or { ok: false, reason }.
   */
  function quote(s, savedRates) {
    const R = mergeRates(savedRates);
    if (!s || typeof s !== 'object') return { ok: false, reason: 'No design to price.' };
    const Win = num(s.W, 0) / MM_PER_IN, Hin = num(s.H, 0) / MM_PER_IN;
    if (!(Win > 0 && Hin > 0)) return { ok: false, reason: 'No design to price.' };
    const longest = Math.max(Win, Hin);
    if (longest > R.max_in) return { ok: false, reason: `Maps bigger than ${R.max_in} in on a side are made to order. Get in touch and we’ll price it for you.` };

    const mapSqft = (Win * Hin) / SQIN_PER_SQFT;
    const boardSqft = ((Win + R.margin_in) * (Hin + R.margin_in)) / SQIN_PER_SQFT;
    const labour = (min) => (min / 60) * R.labour_rate;
    const icons = (Array.isArray(s.icons) ? s.icons.length : 0) + (s.logo ? 1 : 0); // a logo on the frame engraves like an icon
    const titled = !!(s.label && s.label.on && (s.label.title || s.label.sub));
    const lines = [];
    let cost = 0;
    const add = (label, amount) => { if (amount > 0.004) { lines.push({ label, amount }); cost += amount; } };

    if (s.kind === 'print') {
      const P = s.print || {};
      let grams = mapSqft * 929.03 * R.g_per_cm2_full;
      if (P.terrain) grams *= R.terrain_mult;
      if (num(P.bScale, 1) > 1.2) grams *= R.buildings_mult;
      grams *= R.color_waste;
      const [pw, ph] = String(P.printer || '256x256').split('x').map(Number);
      const tiles = Math.max(1, Math.ceil(num(s.W, 0) / (Math.max(pw, ph) || 256)) * Math.ceil(num(s.H, 0) / (Math.min(pw, ph) || 256)));
      add('Filament', (grams / 1000) * R.filament);
      add(`Printing (about ${Math.max(1, Math.round(grams / R.g_per_hour))} h${tiles > 1 ? `, ${tiles} tiles` : ''})`, (grams / R.g_per_hour) * R.print_rate);
      add('Preparation and finishing', labour(R.lab_setup + R.lab_print * tiles + R.lab_finish));
    } else {
      const N = Math.max(1, Math.round(num(s.layers, 1)));
      const thick = num(s.thickness, 3) > 4.5 ? R.thick_mult : 1;
      const mats = Array.isArray(s.materials) ? s.materials : [];
      const based = s.style === 'lattice' && !!s.printBase; // the printed base replaces the bottom board
      let wood = 0;
      const names = [];
      for (let k = based ? 1 : 0; k < N; k++) {
        const m = mats[k] || 'birch';
        const perSqft = PAINTED.has(m) ? R.wood_birch + R.paint : R[WOOD_KEY[m] || 'wood_birch'];
        wood += perSqft * boardSqft * thick * R.waste;
        names.push(m);
      }
      const kinds = [...new Set(names)].map((m) => (PAINTED.has(m) ? 'painted ' + m : m));
      add(`Wood: ${names.length} board${names.length === 1 ? '' : 's'} (${kinds.join(', ')})`, wood);

      const perLayer = { lattice: R.min_lattice, blocks: R.min_blocks, topo: R.min_topo }[s.style] || R.min_lattice;
      let laserMin = (N - 1) * perLayer * mapSqft + (based ? perLayer * mapSqft : R.min_base * mapSqft);
      laserMin += (titled ? R.min_title : 0) + icons * R.min_icon;
      add(`Laser cutting and engraving (about ${Math.round(laserMin)} min)`, laserMin * R.laser_rate);

      if (based) {
        let grams = mapSqft * 929.03 * R.g_per_cm2;
        if (s.printBase.buildings === 'real') grams *= R.buildings_mult;
        grams *= R.color_waste;
        add('3D-printed colour base', (grams / 1000) * R.filament + (grams / R.g_per_hour) * R.print_rate + labour(R.lab_print));
      }
      add('Assembly and finishing', labour(R.lab_setup + R.lab_weed * mapSqft * N + R.lab_glue * N + R.lab_finish) + R.supplies);
    }

    const frame = chosenFrame(s, savedRates);
    if (frame) add(`${frame.name} frame, ${frame.w} × ${frame.h} in, ${frame.front === 'open' ? 'open front' : 'acrylic front'}`, R['frame_' + frame.tier] + labour(R.frame_fit));

    // charge = cost × markup, spread over the lines so they add up to the total
    let made = 0;
    for (const l of lines) { l.amount = money(l.amount * R.markup); made += l.amount; }
    if (made < R.minimum && lines.length) { lines[lines.length - 1].amount = money(lines[lines.length - 1].amount + R.minimum - made); made = R.minimum; }
    // round the made price to whole dollars, adjusting the biggest line
    const rounded = Math.ceil(made - 0.001);
    if (lines.length) { const big = lines.reduce((a, b) => (b.amount > a.amount ? b : a)); big.amount = money(big.amount + rounded - made); }

    const tier = longest <= 12.5 ? 's' : longest <= 18 ? 'm' : longest <= 24 ? 'l' : 'xl';
    const shipping = money(R['ship_' + tier] + R['pack_' + tier] + (frame ? R.frame_ship : 0));
    return {
      ok: true,
      lines,
      made: rounded,
      shipping,
      total: money(rounded + shipping),
      cost: money(cost),
      days: [R.days_min, R.days_max],
    };
  }

  const fmt = (v) => '$' + (Math.round(v) === v ? v.toFixed(0) : v.toFixed(2));

  root.LMPrice = { RATES, DEFAULTS, mergeRates, quote, fmt, frameFit, chosenFrame, FRAME_SIZES, FRAME_STYLES };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.LMPrice;
})(typeof window !== 'undefined' ? window : globalThis);
