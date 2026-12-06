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

  /** Rings in mm (y up) for an icon of `size` mm placed with its anchor at (x, y). */
  function iconRings(type, size, x, y) {
    const ic = ICONS[type] || ICONS.heart;
    return ic.rings.map((r) => r.map(([u, v]) => [x + (u - ic.anchor[0]) * size, y + (v - ic.anchor[1]) * size]));
  }

  /** SVG path data in a 100×100 viewBox (y down), for markers and menus. */
  function iconSVGPath(type) {
    const ic = ICONS[type] || ICONS.heart;
    return ic.rings.map((r) => 'M' + r.map(([u, v]) => `${((u + 0.5) * 100).toFixed(1)} ${((0.5 - v) * 100).toFixed(1)}`).join('L') + 'Z').join('');
  }

  root.LMIcons = { ICONS, iconRings, iconSVGPath };
})(typeof window !== 'undefined' ? window : globalThis);
