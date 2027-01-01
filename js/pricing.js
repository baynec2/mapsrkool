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
      { key: 'g_per_cm2_bldg', label: 'Filament per area of printed buildings', unit: 'g/cm²', value: 0.2, note: 'A ≈ 1.2 mm sheet under the wood, with the buildings standing on it. One colour, so no purge waste.' },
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
      const insert = s.style === 'lattice' && !!s.printBase && s.printBase.kind === 'buildings'; // printed buildings under a wooden layer 1
      const based = s.style === 'lattice' && !!s.printBase && !insert; // the printed base replaces the bottom board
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
      // layer 1 is a plain backer, unless the printed base replaces it or it has windows cut for printed buildings
      let laserMin = (N - 1) * perLayer * mapSqft + (based || insert ? perLayer * mapSqft : R.min_base * mapSqft);
      laserMin += (titled ? R.min_title : 0) + icons * R.min_icon;
      add(`Laser cutting and engraving (about ${Math.round(laserMin)} min)`, laserMin * R.laser_rate);

      if (based) {
        let grams = mapSqft * 929.03 * R.g_per_cm2;
        if (s.printBase.buildings === 'real') grams *= R.buildings_mult;
        grams *= R.color_waste;
        add('3D-printed colour base', (grams / 1000) * R.filament + (grams / R.g_per_hour) * R.print_rate + labour(R.lab_print));
      }
      if (insert) {
        let grams = mapSqft * 929.03 * R.g_per_cm2_bldg;
        if (num(s.printBase.bScale, 1) > 1.2) grams *= R.buildings_mult;
        add('3D-printed buildings', (grams / 1000) * R.filament + (grams / R.g_per_hour) * R.print_rate + labour(R.lab_print));
      }
      add('Assembly and finishing', labour(R.lab_setup + R.lab_weed * mapSqft * N + R.lab_glue * N + R.lab_finish) + R.supplies);
    }

    // charge = cost × markup, spread over the lines so they add up to the total
    let made = 0;
    for (const l of lines) { l.amount = money(l.amount * R.markup); made += l.amount; }
    if (made < R.minimum && lines.length) { lines[lines.length - 1].amount = money(lines[lines.length - 1].amount + R.minimum - made); made = R.minimum; }
    // round the made price to whole dollars, adjusting the biggest line
    const rounded = Math.ceil(made - 0.001);
    if (lines.length) { const big = lines.reduce((a, b) => (b.amount > a.amount ? b : a)); big.amount = money(big.amount + rounded - made); }

    const tier = longest <= 12.5 ? 's' : longest <= 18 ? 'm' : longest <= 24 ? 'l' : 'xl';
    const shipping = money(R['ship_' + tier] + R['pack_' + tier]);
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

  // The kinds of map a coupon code can be limited to.
  const MAP_TYPES = { lattice: 'Street lattice', blocks: 'Layered blocks', topo: 'Topographic', print: '3D printed' };
  const mapType = (s) => (!s ? null : s.kind === 'print' ? 'print' : MAP_TYPES[s.style] && s.style !== 'print' ? s.style : 'lattice');

  const MAP_WOODS = { birch: 'Birch', maple: 'Maple', cherry: 'Cherry', walnut: 'Walnut', black: 'Painted black', navy: 'Painted navy', blue: 'Painted blue', white: 'Painted white' };
  const lower = (t) => t.replace(/^[A-Z]/, (x) => x.toLowerCase());
  const orList = (a) => (a.length > 1 ? `${a.slice(0, -1).join(', ')} or ${a[a.length - 1]}` : a[0] || '');

  /** The wood and paint a customer pays for (a printed base replaces the bottom board). */
  function woodsUsed(s) {
    if (s.kind === 'print') return [];
    const based = s.style === 'lattice' && !!s.printBase && s.printBase.kind !== 'buildings';
    const N = Math.max(1, Math.round(num(s.layers, 1))), mats = Array.isArray(s.materials) ? s.materials : [], out = new Set();
    for (let k = based ? 1 : 0; k < N; k++) out.add(mats[k] || 'birch');
    return [...out];
  }

  /**
   * A coupon's limits: types and woods (lists of keys; empty means any), maxIn (longest side) and
   * maxLayers (0 means any), noPrinted (no 3D-printed base or buildings in a wooden map). Layers and woods don't apply to fully 3D-printed maps, which have neither.
   */
  const typeNames = (c) => orList((c.types || []).map((t) => lower(MAP_TYPES[t])));
  const woodNames = (c) => orList((c.woods || []).map((w) => lower(MAP_WOODS[w])));
  /** The limits beyond map type, in words: ["up to 12 in", "up to 3 layers", "in birch or walnut"] */
  function couponLimits(c) {
    return [c.maxIn ? `up to ${c.maxIn} in` : '', c.maxLayers ? `up to ${c.maxLayers} layer${c.maxLayers === 1 ? '' : 's'}` : '', c.woods && c.woods.length ? `in ${woodNames(c)}` : '',
      c.noPrinted ? 'without 3D-printed parts in wooden maps' : ''].filter(Boolean);
  }
  /** Why a coupon doesn't cover this design, as a sentence for the customer ('' if it does). */
  function couponProblem(c, s) {
    const why = [], print = s.kind === 'print';
    if (c.types && c.types.length && !c.types.includes(mapType(s))) why.push(`only works on ${typeNames(c)} maps`);
    if (c.maxIn && Math.max(num(s.W, 0), num(s.H, 0)) / MM_PER_IN > c.maxIn + 0.1) why.push(`only covers maps up to ${c.maxIn} in on the longest side`); // a little slack for sizes picked in mm
    if (c.maxLayers && !print && Math.round(num(s.layers, 1)) > c.maxLayers) why.push(`only covers up to ${c.maxLayers} layer${c.maxLayers === 1 ? '' : 's'}`);
    const extra = c.woods && c.woods.length ? woodsUsed(s).filter((w) => !c.woods.includes(w)) : [];
    if (extra.length) why.push(`doesn’t cover ${orList(extra.map((w) => lower(MAP_WOODS[w] || w)))}, only ${woodNames(c)}`);
    if (c.noPrinted && !print && s.style === 'lattice' && s.printBase) why.push(`doesn’t cover ${s.printBase.kind === 'buildings' ? '3D-printed buildings' : 'the 3D-printed base'}`);
    return why.length ? `That coupon code ${why.join('; it also ')}.` : '';
  }

  /**
   * Take a coupon's percentage off the map. Shipping is still charged at cost, unless the coupon is for
   * a map handed over in person (noShip). free: nothing left to pay, so there's no card payment at all.
   */
  function applyCoupon(q, coupon) {
    if (!q.ok || !coupon) return q;
    const discount = money(q.made * coupon.percent / 100);
    const noShip = !!coupon.noShip, shipping = noShip ? 0 : q.shipping, total = money(q.made - discount + shipping);
    return Object.assign({}, q, { discount, coupon: { code: coupon.code, percent: coupon.percent }, noShip, shipping, total, free: total === 0 });
  }

  const fmt = (v) => '$' + (Math.round(v) === v ? v.toFixed(0) : v.toFixed(2));

  root.LMPrice = { RATES, DEFAULTS, mergeRates, quote, applyCoupon, MAP_TYPES, MAP_WOODS, mapType, typeNames, couponLimits, couponProblem, fmt };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.LMPrice;
})(typeof window !== 'undefined' ? window : globalThis);
