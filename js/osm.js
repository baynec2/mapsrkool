/*
 * osm.js — fetch OpenStreetMap data from the Overpass API and turn it into
 * projected features (mm, y-up) grouped by mapsrkool category.
 */
(function (root) {
  'use strict';

  const ENDPOINTS = [
    'https://overpass-api.de/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
  ];

  // Road classes -> category + base width (mm on the finished piece)
  const HIGHWAY = {
    motorway: ['roads_major', 2.2], motorway_link: ['roads_major', 1.4],
    trunk: ['roads_major', 2.0], trunk_link: ['roads_major', 1.3],
    primary: ['roads_major', 1.8], primary_link: ['roads_major', 1.2],
    secondary: ['roads_major', 1.5], secondary_link: ['roads_major', 1.1],
    tertiary: ['roads_minor', 1.2], tertiary_link: ['roads_minor', 1.0],
    residential: ['roads_minor', 0.9], unclassified: ['roads_minor', 0.9],
    living_street: ['roads_minor', 0.8], road: ['roads_minor', 0.8],
    service: ['roads_service', 0.55], pedestrian: ['roads_service', 0.6],
    footway: ['paths', 0.35], path: ['paths', 0.35], cycleway: ['paths', 0.35],
    track: ['paths', 0.4], steps: ['paths', 0.35], bridleway: ['paths', 0.35],
  };
  const RAIL = { rail: 0.6, light_rail: 0.5, tram: 0.4, narrow_gauge: 0.5 };
  const WATERWAY = { river: 1.6, canal: 1.3 };

  const CATEGORIES = [
    { key: 'water', label: 'Water (sea, lakes, rivers)' },
    { key: 'parks', label: 'Parks & green space' },
    { key: 'roads_major', label: 'Major roads (motorway → secondary)' },
    { key: 'roads_minor', label: 'Local streets (tertiary, residential)' },
    { key: 'roads_service', label: 'Service roads & pedestrian streets' },
    { key: 'paths', label: 'Footpaths & cycleways' },
    { key: 'rail', label: 'Railways & tram lines' },
    { key: 'buildings', label: 'Buildings' },
  ];

  function hwRegex(cats) {
    const classes = Object.entries(HIGHWAY).filter(([, [c]]) => cats[c]).map(([k]) => k);
    return classes.length ? '^(' + classes.join('|') + ')$' : null;
  }

  /** Build an Overpass QL query for bbox {s,w,n,e} and the enabled categories. */
  function buildQuery(b, cats) {
    const bb = `(${b.s.toFixed(6)},${b.w.toFixed(6)},${b.n.toFixed(6)},${b.e.toFixed(6)})`;
    const q = [];
    const hw = hwRegex(cats);
    if (hw) q.push(`way["highway"~"${hw}"]${bb};`);
    if (cats.rail) q.push(`way["railway"~"^(rail|light_rail|tram|narrow_gauge)$"]${bb};`);
    if (cats.water) {
      q.push(`way["natural"="water"]${bb};`, `relation["natural"="water"]${bb};`);
      q.push(`way["waterway"~"^(riverbank|dock|river|canal)$"]${bb};`, `relation["waterway"="riverbank"]${bb};`);
      q.push(`way["landuse"~"^(reservoir|basin)$"]${bb};`, `relation["landuse"="reservoir"]${bb};`);
      q.push(`way["natural"="coastline"]${bb};`);
    }
    if (cats.parks) {
      const L = '^(park|garden|golf_course|nature_reserve|common|recreation_ground|dog_park)$';
      const U = '^(forest|grass|meadow|recreation_ground|village_green|cemetery)$';
      q.push(`way["leisure"~"${L}"]${bb};`, `relation["leisure"~"${L}"]${bb};`);
      q.push(`way["landuse"~"${U}"]${bb};`, `relation["landuse"~"${U}"]${bb};`);
      q.push(`way["natural"~"^(wood|scrub|heath|grassland)$"]${bb};`, `relation["natural"~"^(wood|scrub)$"]${bb};`);
    }
    if (cats.buildings) q.push(`way["building"]${bb};`, `relation["building"]${bb};`);
    return `[out:json][timeout:180][maxsize:536870912];\n(\n  ${q.join('\n  ')}\n);\nout geom;`;
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function fetchOverpass(query, onStatus) {
    const errors = [];
    const waits = [0, 4000, 10000];
    for (let round = 0; round < waits.length; round++) {
      if (waits[round]) {
        onStatus && onStatus(`Map servers are busy — retrying in ${waits[round] / 1000}s…`);
        await sleep(waits[round]);
      }
      for (const url of ENDPOINTS) {
        const host = new URL(url).host;
        try {
          onStatus && onStatus(`Downloading map data from ${host}…`);
          const res = await fetch(url, {
            method: 'POST',
            body: 'data=' + encodeURIComponent(query),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          });
          const text = await res.text();
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          let json;
          try { json = JSON.parse(text); } catch (e) {
            const msg = (text.match(/<p><strong[^>]*>Error<\/strong>:([^<]*)/) || [])[1];
            throw new Error(msg ? msg.trim() : 'server busy (non-JSON reply)');
          }
          // some servers answer 200 with an error object (rate limits, blocks): try the next mirror
          if (json.error || !Array.isArray(json.elements)) throw new Error(String(json.error || 'no map data in the reply').slice(0, 120));
          if (json.remark && /timed out|out of memory|runtime error/i.test(json.remark)) {
            throw new Error('area too large for the server: ' + json.remark.slice(0, 120));
          }
          return json;
        } catch (e) {
          errors.push(`${host}: ${e.message}`);
          if (/too large/.test(e.message)) throw new Error('This area has too much map data. Zoom in (a smaller area), or turn off buildings/footpaths. (' + e.message + ')');
        }
      }
    }
    throw new Error('Could not download map data — the public OpenStreetMap servers are busy. Wait a minute and try again.\n' + errors.slice(-3).join('\n'));
  }

  // ---------- projection ----------
  const R = 6378137;
  const mercX = (lon) => (R * lon * Math.PI) / 180;
  const mercY = (lat) => R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));

  /** Projection from lon/lat to finished-piece mm (y up) for bbox -> W x H mm. */
  function makeProjection(b, W, H) {
    const x0 = mercX(b.w), x1 = mercX(b.e), y0 = mercY(b.s), y1 = mercY(b.n);
    const sx = W / (x1 - x0), sy = H / (y1 - y0);
    return (lon, lat) => [(mercX(lon) - x0) * sx, (mercY(lat) - y0) * sy];
  }

  // ---------- ring assembly ----------
  const key = (p) => p.lat.toFixed(7) + ',' + p.lon.toFixed(7);

  /** Join way geometries (arrays of {lat,lon}) into chains; reverse allowed if `directed` is false. */
  function joinWays(ways, directed) {
    const segs = ways.filter((g) => g && g.length >= 2).map((g) => g.slice());
    const chains = [];
    const used = new Array(segs.length).fill(false);
    const byEnd = new Map();
    const add = (k, i) => { if (!byEnd.has(k)) byEnd.set(k, []); byEnd.get(k).push(i); };
    segs.forEach((s, i) => { add(key(s[0]), i); add(key(s[s.length - 1]), i); });
    for (let i = 0; i < segs.length; i++) {
      if (used[i]) continue;
      used[i] = true;
      let chain = segs[i].slice();
      let grew = true;
      while (grew) {
        grew = false;
        if (key(chain[0]) === key(chain[chain.length - 1])) break;
        const endK = key(chain[chain.length - 1]);
        for (const j of byEnd.get(endK) || []) {
          if (used[j]) continue;
          const s = segs[j];
          if (key(s[0]) === endK) { chain = chain.concat(s.slice(1)); }
          else if (!directed && key(s[s.length - 1]) === endK) { chain = chain.concat(s.slice(0, -1).reverse()); }
          else continue;
          used[j] = true; grew = true; break;
        }
        if (grew) continue;
        const startK = key(chain[0]);
        for (const j of byEnd.get(startK) || []) {
          if (used[j]) continue;
          const s = segs[j];
          if (key(s[s.length - 1]) === startK) { chain = s.slice(0, -1).concat(chain); }
          else if (!directed && key(s[0]) === startK) { chain = s.slice(1).reverse().concat(chain); }
          else continue;
          used[j] = true; grew = true; break;
        }
      }
      chains.push(chain);
    }
    return chains;
  }

  // ---------- classification ----------
  function classifyArea(t) {
    if (t.natural === 'water' || t.waterway === 'riverbank' || t.waterway === 'dock' ||
        t.landuse === 'reservoir' || t.landuse === 'basin') return 'water';
    if (t.building && t.building !== 'no') return 'buildings';
    if (/^(park|garden|golf_course|nature_reserve|common|recreation_ground|dog_park)$/.test(t.leisure || '') ||
        /^(forest|grass|meadow|recreation_ground|village_green|cemetery)$/.test(t.landuse || '') ||
        /^(wood|scrub|heath|grassland)$/.test(t.natural || '')) return 'parks';
    return null;
  }
  /** Real-world building height (m) from OSM tags, with sensible guesses when untagged. */
  function buildingHeight(t) {
    const num = (v) => {
      if (!v) return NaN;
      const f = parseFloat(String(v).replace(',', '.'));
      return isNaN(f) ? NaN : /ft|'/.test(v) ? f * 0.3048 : f;
    };
    let h = num(t.height);
    if (!(h > 0) && t['building:levels']) h = num(t['building:levels']) * 3.2 + (num(t['roof:levels']) > 0 ? num(t['roof:levels']) * 2 : 0);
    if (!(h > 0)) h = { house: 7, detached: 7, semidetached_house: 7, terrace: 8, residential: 10, apartments: 15, garage: 3, garages: 3, shed: 3, roof: 4, carport: 3, hut: 3, cabin: 4, commercial: 12, office: 15, retail: 6, industrial: 8, warehouse: 9, church: 15, cathedral: 30, school: 10, hospital: 20 }[t.building] || 8;
    return h;
  }
  const underground = (t) => (t.tunnel && t.tunnel !== 'no') || t.covered === 'yes' ||
    (t.layer && parseInt(t.layer, 10) < 0 && !t.bridge) || t.location === 'underground';

  /**
   * Convert Overpass JSON into categorized features in mm.
   * Returns { lines: {cat: [{pts, width}]}, areas: {cat: [[ring,...] per feature]}, coast: [chains],
   *   waterBodies: [{ name, wikidata, depth, rings }] }
   */
  function parse(json, project, W, H) {
    const lines = {}, areas = {};
    const pushLine = (cat, pts, width) => (lines[cat] = lines[cat] || []).push({ pts, width });
    const heights = []; // metres, one per entry of areas.buildings
    const waterBodies = []; // named lakes etc.: { name, wikidata, depth (m, from OSM tags), rings }
    const pushArea = (cat, rings, t) => {
      (areas[cat] = areas[cat] || []).push(rings);
      if (cat === 'buildings') heights.push(buildingHeight(t || {}));
      if (cat === 'water' && t && (t.name || t.wikidata)) {
        const d = parseFloat(t['depth:max'] || t.depth);
        waterBodies.push({ name: t.name || '', wikidata: /^Q\d+$/.test(t.wikidata || '') ? t.wikidata : null, depth: d > 0 ? d : null, rings });
      }
    };
    const proj = (g) => g.map((p) => project(p.lon, p.lat));
    const coastWays = [];
    const closedWay = (el) => el.nodes && el.nodes.length > 3 && el.nodes[0] === el.nodes[el.nodes.length - 1];

    for (const el of json.elements || []) {
      const t = el.tags || {};
      if (el.type === 'way' && el.geometry) {
        if (t.natural === 'coastline') { coastWays.push(el.geometry); continue; }
        if (t.highway && HIGHWAY[t.highway] && t.area !== 'yes') {
          if (underground(t)) continue;
          const [cat, w] = HIGHWAY[t.highway];
          pushLine(cat, proj(el.geometry), w);
          continue;
        }
        if (t.railway && RAIL[t.railway]) {
          if (underground(t) || t.service === 'yard' || t.service === 'siding') continue;
          pushLine('rail', proj(el.geometry), RAIL[t.railway]);
          continue;
        }
        if (t.waterway && WATERWAY[t.waterway]) {
          if (underground(t)) continue;
          pushLine('water', proj(el.geometry), WATERWAY[t.waterway]);
          continue;
        }
        const cat = classifyArea(t);
        if (cat && closedWay(el)) pushArea(cat, [proj(el.geometry)], t);
      } else if (el.type === 'relation' && el.members) {
        const cat = classifyArea(t);
        if (!cat || (t.type && t.type !== 'multipolygon')) continue;
        const ways = el.members.filter((m) => m.type === 'way' && m.geometry).map((m) => m.geometry);
        const rings = joinWays(ways, false).filter((c) => c.length >= 4).map(proj);
        if (rings.length) pushArea(cat, rings, t);
      }
    }
    const coast = joinWays(coastWays, true).map(proj);
    return { lines, areas, coast, W, H, buildingHeights: heights, waterBodies };
  }

  root.LMOsm = { ENDPOINTS, CATEGORIES, HIGHWAY, buildQuery, fetchOverpass, makeProjection, parse, mercX, mercY };
})(typeof window !== 'undefined' ? window : globalThis);
