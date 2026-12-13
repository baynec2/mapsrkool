/*
 * tiles.js — read OpenStreetMap data from OpenFreeMap's vector tiles (OpenMapTiles schema) and return
 * it in the same shape as an Overpass reply ({ elements: [...] }), so the rest of the app is unchanged.
 *
 * Tiles come from a CDN, so a typical area loads in about a second, where the public Overpass servers
 * can take a minute or refuse. Tile geometry is stored on a 4096 grid per zoom-14 tile (about 0.4 m),
 * far finer than anything a laser or printer can show at these map scales.
 */
(function (root) {
  'use strict';

  const TILEJSON = 'https://tiles.openfreemap.org/planet';
  const Z = 14; // the tiles' most detailed zoom: every street, path and building
  let template = null;

  // ---------- a small Mapbox Vector Tile (protobuf) reader ----------
  function reader(buf) {
    let pos = 0;
    const end = buf.length;
    const varint = () => {
      let v = 0, s = 0, b;
      do { b = buf[pos++]; v += (b & 0x7f) * 2 ** s; s += 7; } while (b & 0x80);
      return v;
    };
    const skip = (wire) => {
      if (wire === 0) varint();
      else if (wire === 1) pos += 8;
      else if (wire === 2) pos += varint();
      else if (wire === 5) pos += 4;
      else throw new Error('bad tile data');
    };
    return { varint, skip, get pos() { return pos; }, set pos(p) { pos = p; }, end, buf };
  }
  const zz = (n) => (n % 2 ? -(n + 1) / 2 : n / 2); // zigzag
  const utf8 = typeof TextDecoder !== 'undefined' ? new TextDecoder() : null;
  const str = (buf, a, b) => (utf8 ? utf8.decode(buf.subarray(a, b)) : Buffer.from(buf.subarray(a, b)).toString('utf8'));

  function readValue(r, stop) {
    let v = null;
    while (r.pos < stop) {
      const tag = r.varint(), f = tag >> 3, w = tag & 7;
      if (f === 1 && w === 2) { const n = r.varint(); v = str(r.buf, r.pos, r.pos + n); r.pos += n; }
      else if (f === 2 && w === 5) { v = new DataView(r.buf.buffer, r.buf.byteOffset + r.pos, 4).getFloat32(0, true); r.pos += 4; }
      else if (f === 3 && w === 1) { v = new DataView(r.buf.buffer, r.buf.byteOffset + r.pos, 8).getFloat64(0, true); r.pos += 8; }
      else if ((f === 4 || f === 5) && w === 0) v = r.varint();
      else if (f === 6 && w === 0) v = zz(r.varint());
      else if (f === 7 && w === 0) v = !!r.varint();
      else r.skip(w);
    }
    return v;
  }
  const packed = (r) => { const n = r.varint(), stop = r.pos + n, out = []; while (r.pos < stop) out.push(r.varint()); return out; };

  /** Decode the layers we use: { name: { extent, features: [{ type, props, geom }] } } */
  function decode(buf, wanted) {
    const r = reader(buf), layers = {};
    while (r.pos < r.end) {
      const tag = r.varint(), f = tag >> 3, w = tag & 7;
      if (f !== 3 || w !== 2) { r.skip(w); continue; }
      const len = r.varint(), stop = r.pos + len;
      // first pass over the layer: name, keys, values, extent; remember where the features are
      let name = '', extent = 4096;
      const keys = [], values = [], feats = [];
      while (r.pos < stop) {
        const t2 = r.varint(), f2 = t2 >> 3, w2 = t2 & 7;
        if (f2 === 1 && w2 === 2) { const n = r.varint(); name = str(r.buf, r.pos, r.pos + n); r.pos += n; }
        else if (f2 === 2 && w2 === 2) { const n = r.varint(); feats.push([r.pos, r.pos + n]); r.pos += n; }
        else if (f2 === 3 && w2 === 2) { const n = r.varint(); keys.push(str(r.buf, r.pos, r.pos + n)); r.pos += n; }
        else if (f2 === 4 && w2 === 2) { const n = r.varint(); values.push(readValue(r, r.pos + n)); }
        else if (f2 === 5 && w2 === 0) extent = r.varint();
        else r.skip(w2);
      }
      if (!wanted.has(name)) continue;
      const features = [];
      for (const [a, b] of feats) {
        r.pos = a;
        let type = 0, tags = [], geom = [];
        while (r.pos < b) {
          const t3 = r.varint(), f3 = t3 >> 3, w3 = t3 & 7;
          if (f3 === 2 && w3 === 2) tags = packed(r);
          else if (f3 === 3 && w3 === 0) type = r.varint();
          else if (f3 === 4 && w3 === 2) geom = packed(r);
          else r.skip(w3);
        }
        const props = {};
        for (let i = 0; i + 1 < tags.length; i += 2) props[keys[tags[i]]] = values[tags[i + 1]];
        features.push({ type, props, geom });
      }
      r.pos = stop;
      layers[name] = { extent, features };
    }
    return layers;
  }

  /** Geometry commands → rings or lines, in tile units. */
  function geometry(cmds) {
    const out = [];
    let x = 0, y = 0, cur = null, i = 0;
    while (i < cmds.length) {
      const c = cmds[i++], id = c & 7, count = c >> 3;
      if (id === 1 || id === 2) {
        for (let k = 0; k < count; k++) {
          x += zz(cmds[i++]); y += zz(cmds[i++]);
          if (id === 1) { cur = [[x, y]]; out.push(cur); } else cur.push([x, y]);
        }
      } else if (id === 7 && cur) cur.push(cur[0].slice());
    }
    return out;
  }
  const ringArea = (r) => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]); return a / 2; };

  // ---------- clipping to a box [x0, y0, x1, y1] in tile units: the tile's own square (tiles overlap a
  // little at their edges) cut down to the area asked for ----------
  function clipRing(ring, [X0, Y0, X1, Y1]) {
    let pts = ring;
    const edges = [[(p) => p[0] >= X0, (a, b) => [X0, a[1] + (b[1] - a[1]) * (X0 - a[0]) / (b[0] - a[0])]],
      [(p) => p[0] <= X1, (a, b) => [X1, a[1] + (b[1] - a[1]) * (X1 - a[0]) / (b[0] - a[0])]],
      [(p) => p[1] >= Y0, (a, b) => [a[0] + (b[0] - a[0]) * (Y0 - a[1]) / (b[1] - a[1]), Y0]],
      [(p) => p[1] <= Y1, (a, b) => [a[0] + (b[0] - a[0]) * (Y1 - a[1]) / (b[1] - a[1]), Y1]]];
    for (const [inside, cross] of edges) {
      if (pts.length < 3) return [];
      const res = [];
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        const ia = inside(a), ib = inside(b);
        if (ia) res.push(a);
        if (ia !== ib) res.push(cross(a, b));
      }
      pts = res;
    }
    if (pts.length < 3) return [];
    pts.push(pts[0].slice());
    return pts;
  }
  function clipLine(line, [X0, Y0, X1, Y1]) {
    const out = [];
    let cur = null;
    for (let i = 0; i + 1 < line.length; i++) {
      let [x0, y0] = line[i], [x1, y1] = line[i + 1];
      // Liang–Barsky
      let t0 = 0, t1 = 1;
      const dx = x1 - x0, dy = y1 - y0;
      const ok = [[-dx, x0 - X0], [dx, X1 - x0], [-dy, y0 - Y0], [dy, Y1 - y0]].every(([p, q]) => {
        if (p === 0) return q >= 0;
        const t = q / p;
        if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
        return true;
      });
      if (!ok) { cur = null; continue; }
      const a = [x0 + t0 * dx, y0 + t0 * dy], b = [x0 + t1 * dx, y0 + t1 * dy];
      if (!cur || t0 > 0) { cur = [a]; out.push(cur); }
      cur.push(b);
      if (t1 < 1) cur = null;
    }
    return out.filter((l) => l.length >= 2 && !(l.length === 2 && l[0][0] === l[1][0] && l[0][1] === l[1][1]));
  }

  // ---------- OpenMapTiles → OSM tags the parser understands ----------
  const ROAD = { motorway: 1, trunk: 1, primary: 1, secondary: 1, tertiary: 1 };
  const LANDCOVER = {
    park: ['leisure', 'park'], garden: ['leisure', 'garden'], golf_course: ['leisure', 'golf_course'],
    recreation_ground: ['leisure', 'recreation_ground'], dog_park: ['leisure', 'dog_park'],
    village_green: ['landuse', 'village_green'], meadow: ['landuse', 'meadow'], grass: ['landuse', 'grass'],
    forest: ['landuse', 'forest'], wood: ['natural', 'wood'], scrub: ['natural', 'scrub'],
    heath: ['natural', 'heath'], grassland: ['natural', 'grassland'],
  };
  /** The OSM-style tags for a tile feature, or null to leave it out. `cat` filters by category. */
  function tagsFor(layer, type, p, cats) {
    if (layer === 'transportation') {
      if (type !== 2 || p.indoor) return null;
      const t = {};
      if (p.brunnel === 'tunnel') t.tunnel = 'yes';
      if (p.layer != null) t.layer = String(p.layer);
      const c = p.class;
      if (ROAD[c]) t.highway = c + (p.ramp ? '_link' : '');
      else if (c === 'minor') t.highway = 'residential';
      else if (c === 'service') { t.highway = 'service'; if (p.service) t.service = p.service; }
      else if (c === 'track') t.highway = 'track';
      else if (c === 'path') t.highway = { pedestrian: 'pedestrian', footway: 'footway', cycleway: 'cycleway', steps: 'steps', bridleway: 'bridleway' }[p.subclass] || 'path';
      else if (c === 'rail' || c === 'transit') { t.railway = p.subclass || (c === 'rail' ? 'rail' : 'light_rail'); if (p.service) t.service = p.service; }
      else return null;
      return t;
    }
    if (layer === 'water') {
      if (type !== 3 || p.brunnel === 'tunnel' || p.class === 'swimming_pool') return null;
      return { natural: 'water', water: p.class };
    }
    if (layer === 'waterway') {
      if (type !== 2 || (p.class !== 'river' && p.class !== 'canal')) return null;
      return Object.assign({ waterway: p.class }, p.brunnel === 'tunnel' ? { tunnel: 'yes' } : {});
    }
    if (layer === 'landcover') {
      if (type !== 3) return null;
      const m = LANDCOVER[p.subclass] || (p.class === 'wood' ? ['natural', 'wood'] : null);
      return m ? { [m[0]]: m[1] } : null;
    }
    if (layer === 'landuse') return type === 3 && p.class === 'cemetery' ? { landuse: 'cemetery' } : null;
    if (layer === 'park') return type === 3 && p.class === 'nature_reserve' ? { leisure: 'nature_reserve' } : null;
    if (layer === 'building') {
      if (type !== 3 || p.hide_3d) return null; // outlines whose parts are drawn separately
      const t = { building: 'yes' };
      if (p.render_height > 0) t.height = String(p.render_height - (p.render_min_height > 0 ? p.render_min_height : 0) || p.render_height);
      return t;
    }
    return null;
  }
  const LAYERS = new Set(['transportation', 'water', 'waterway', 'landcover', 'landuse', 'park', 'building']);
  /** Which mapsrkool category a converted feature belongs to (to honour the categories asked for). */
  function categoryOf(t, HIGHWAY) {
    if (t.highway) return (HIGHWAY[t.highway] || [])[0];
    if (t.railway) return 'rail';
    if (t.natural === 'water' || t.waterway) return 'water';
    if (t.building) return 'buildings';
    return 'parks';
  }

  // ---------- fetching ----------
  const lon2x = (lon, n) => ((lon + 180) / 360) * n;
  const lat2y = (lat, n) => ((1 - Math.log(Math.tan((lat * Math.PI) / 180) + 1 / Math.cos((lat * Math.PI) / 180)) / Math.PI) / 2) * n;
  const x2lon = (x, n) => (x / n) * 360 - 180;
  const y2lat = (y, n) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;

  function tilesFor(b) {
    const n = 2 ** Z, out = [];
    const x0 = Math.floor(lon2x(b.w, n)), x1 = Math.floor(lon2x(b.e, n));
    const y0 = Math.floor(lat2y(b.n, n)), y1 = Math.floor(lat2y(b.s, n));
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push([x, y]);
    return out;
  }
  async function tileUrl() {
    if (template) return template;
    const r = await fetch(TILEJSON);
    if (!r.ok) throw new Error(`map tiles unavailable (${r.status})`);
    const j = await r.json();
    if (!j.tiles || !j.tiles[0]) throw new Error('map tiles unavailable');
    template = j.tiles[0];
    return template;
  }
  async function getTile(url) {
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await fetch(url);
        if (r.status === 404 || r.status === 204) return new Uint8Array(0); // nothing there (open sea)
        if (!r.ok) throw new Error(`tile ${r.status}`);
        let buf = new Uint8Array(await r.arrayBuffer());
        if (buf[0] === 0x1f && buf[1] === 0x8b && typeof DecompressionStream !== 'undefined') { // served still gzipped
          buf = new Uint8Array(await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
        }
        return buf;
      } catch (e) {
        if (attempt >= 2) throw e;
        await new Promise((res) => setTimeout(res, 400 * (attempt + 1)));
      }
    }
  }

  /**
   * Map data for bbox {s,w,n,e} and categories {water, parks, roads_major, …}, as Overpass-style JSON.
   * `HIGHWAY` is LMOsm.HIGHWAY (road class → category).
   */
  async function fetchTiles(b, cats, HIGHWAY, onStatus) {
    const list = tilesFor(b);
    if (list.length > 900) throw new Error('area too big for map tiles');
    const url = await tileUrl();
    const n = 2 ** Z, elements = [];
    let done = 0, nextId = 1;
    const say = () => onStatus && onStatus(`Downloading map data… ${done}/${list.length}`);
    say();
    const queue = list.slice();
    const worker = async () => {
      while (queue.length) {
        const [tx, ty] = queue.shift();
        const buf = await getTile(url.replace('{z}', Z).replace('{x}', tx).replace('{y}', ty));
        if (buf.length) {
          const layers = decode(buf, LAYERS);
          for (const [lname, layer] of Object.entries(layers)) {
            const e = layer.extent, toLL = ([x, y]) => ({ lat: y2lat(ty + y / e, n), lon: x2lon(tx + x / e, n) });
            // this tile's share of the area asked for, in tile units
            const box = [Math.max(0, (lon2x(b.w, n) - tx) * e), Math.max(0, (lat2y(b.n, n) - ty) * e),
              Math.min(e, (lon2x(b.e, n) - tx) * e), Math.min(e, (lat2y(b.s, n) - ty) * e)];
            for (const f of layer.features) {
              const t = tagsFor(lname, f.type, f.props, cats);
              if (!t) continue;
              const cat = categoryOf(t, HIGHWAY);
              if (!cat || !cats[cat]) continue;
              const parts = geometry(f.geom);
              if (f.type === 2) {
                for (const line of parts) for (const piece of clipLine(line, box)) {
                  elements.push({ type: 'way', id: nextId++, tags: t, geometry: piece.map(toLL) });
                }
              } else {
                // polygons: a positive-area ring starts a new polygon, negative ones are its holes
                const polys = [];
                for (const ring of parts) {
                  const a = ringArea(ring);
                  if (!a) continue;
                  if (a > 0 || !polys.length) polys.push([ring]); else polys[polys.length - 1].push(ring);
                }
                for (const poly of polys) {
                  const rings = poly.map((r) => clipRing(r.slice(0, -1), box)).filter((r) => r.length >= 4);
                  if (!rings.length || ringArea(rings[0]) === 0) continue;
                  const geo = rings.map((r) => r.map(toLL));
                  if (geo.length === 1) {
                    const nodes = geo[0].map((_, i) => i + 1); nodes[nodes.length - 1] = 1;
                    elements.push({ type: 'way', id: nextId++, tags: t, nodes, geometry: geo[0] });
                  } else {
                    elements.push({ type: 'relation', id: nextId++, tags: Object.assign({ type: 'multipolygon' }, t),
                      members: geo.map((g, i) => ({ type: 'way', role: i ? 'inner' : 'outer', geometry: g })) });
                  }
                }
              }
            }
          }
        }
        done++; say();
      }
    };
    await Promise.all(Array.from({ length: Math.min(12, list.length) }, worker));
    return { elements, source: 'tiles' };
  }

  root.LMTiles = { fetchTiles, decode, tilesFor };
})(typeof window !== 'undefined' ? window : globalThis);
