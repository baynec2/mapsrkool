/*
 * render3d.js — interactive 3D preview of the finished piece (three.js r147),
 * plus a GLB export of the same model for the ZIP.
 *
 * Every layer's board is extruded to the board thickness and stacked in its
 * chosen material. Laser-cut edges are drawn slightly charred, engraving is a
 * dark inlay on the surface, and outlines are thin lines on the backer.
 */
(function (root) {
  'use strict';
  const G = root.LMGeom;
  const T = () => root.THREE;
  // light levels, calibrated so a face lit from above renders at its swatch colour
  const HEMI = 0.58, SUN = 0.9;

  // ---------- materials ----------
  const texCache = new Map();
  function woodTexture(hex) {
    if (texCache.has(hex)) return texCache.get(hex);
    const THREE = T();
    const c = document.createElement('canvas');
    c.width = c.height = 512;
    const g = c.getContext('2d');
    g.fillStyle = hex;
    g.fillRect(0, 0, 512, 512);
    // grain: long wavy streaks of darker/lighter wood
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 260; i++) {
      const y0 = rnd() * 512, amp = 2 + rnd() * 6, freq = 0.004 + rnd() * 0.01, ph = rnd() * 6.28;
      const dark = rnd() < 0.65;
      g.strokeStyle = dark ? `rgba(60,30,10,${0.04 + rnd() * 0.09})` : `rgba(255,240,215,${0.03 + rnd() * 0.06})`;
      g.lineWidth = 0.6 + rnd() * 2.2;
      g.beginPath();
      for (let x = -10; x <= 522; x += 8) {
        const y = y0 + Math.sin(x * freq + ph) * amp + Math.sin(x * freq * 3.1 + ph) * amp * 0.3;
        x < 0 ? g.moveTo(x, y) : g.lineTo(x, y);
      }
      g.stroke();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(1 / 140, 1 / 140); // UVs are in mm → one tile per 140 mm
    tex.encoding = THREE.sRGBEncoding;
    texCache.set(hex, tex);
    return tex;
  }
  function shade(hex, f) {
    const n = parseInt(hex.slice(1), 16);
    const ch = (v) => Math.max(0, Math.min(255, Math.round(v * f)));
    return '#' + [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => ch(v).toString(16).padStart(2, '0')).join('');
  }
  function layerMaterials(matKey) {
    const THREE = T();
    const m = root.LMExport.MATERIALS[matKey] || root.LMExport.MATERIALS.birch;
    const face = new THREE.MeshStandardMaterial({
      color: m.wood ? '#ffffff' : m.color, map: m.wood ? woodTexture(m.color) : null,
      roughness: m.wood ? 0.75 : 0.97, metalness: 0,
    });
    // laser-cut edges come out charred on wood; painted sides stay painted
    const side = new THREE.MeshStandardMaterial({ color: m.wood ? shade(m.color, 0.42) : m.color, roughness: 0.9, metalness: 0 });
    return { face, side, info: m };
  }

  // ---------- geometry ----------
  function shapesFrom(paths) {
    const THREE = T(), S = G.SCALE;
    const v = (p) => new THREE.Vector2(p.X / S, p.Y / S);
    return G.components(G.clean(paths, 0.03)).map((c) => {
      const sh = new THREE.Shape(c.outer.map(v));
      for (const h of c.holes) sh.holes.push(new THREE.Path(h.map(v)));
      return sh;
    });
  }

  /** The whole stack as a THREE.Group in mm (x right, y up, z = height). */
  function buildStack(result, s) {
    const THREE = T();
    const t = s.thickness || 3;
    const group = new THREE.Group();
    group.userData.layers = [];
    const base = result.base;
    const insert = base && base.kind === 'buildings';
    // with a printed base, the wood sits on its seat rather than on a full board;
    // printed buildings put the whole wooden stack on their sheet
    const z0 = (k) => (insert ? base.z.sheet + (k - 1) * t : base ? (k === 1 ? 0 : base.z.seat + (k - 2) * t) : (k - 1) * t);
    group.userData.top = insert ? base.z.sheet + result.layers.length * t : base ? base.z.seat + (result.layers.length - 1) * t : result.layers.length * t;
    const printedMeshes = (lg, label) => {
      for (const tile of base.tiles) for (const p of tile.parts) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(p.mesh.pos, 3));
        g.setIndex(new THREE.BufferAttribute(p.mesh.idx, 1));
        g.computeVertexNormals();
        const me = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: p.color, roughness: 0.85, metalness: 0, flatShading: true }));
        me.castShadow = me.receiveShadow = true;
        me.name = `${label} ${tile.n} ${p.name}`;
        lg.add(me);
      }
    };
    if (insert) {
      const lg = new THREE.Group();
      printedMeshes(lg, 'Printed buildings');
      group.add(lg);
      // explodes with layer 1: it sits just under it
      group.userData.layers.push({ k: 0.5, z0: 0, group: lg, mesh: null, mats: null });
    }
    for (const l of result.layers) {
      const k = l.n;
      const lg = new THREE.Group();
      lg.position.z = z0(k);
      if (l.printed && base) {
        printedMeshes(lg, 'Printed base');
        group.add(lg);
        group.userData.layers.push({ k, z0: z0(k), group: lg, mesh: null, mats: null });
        continue;
      }
      const mats = layerMaterials((s.materials || [])[k - 1]);
      const geo = new THREE.ExtrudeGeometry(shapesFrom(l.board), { depth: t, bevelEnabled: false, curveSegments: 4 });
      const mesh = new THREE.Mesh(geo, [mats.face, mats.side]);
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.name = `Layer ${k}`;
      lg.add(mesh);
      if (l.engrave.length) {
        const eg = new THREE.ShapeGeometry(shapesFrom(l.engrave), 4);
        const em = new THREE.MeshStandardMaterial({
          color: shade(mats.info.color, mats.info.wood ? 0.5 : 0.7), roughness: 1, metalness: 0,
          polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
        });
        const e = new THREE.Mesh(eg, em);
        e.position.z = t + 0.02;
        e.receiveShadow = true;
        e.name = `Layer ${k} engraving`;
        lg.add(e);
      }
      if (l.outline && l.outline.length) {
        const pos = [];
        for (const line of l.outline) for (let i = 0; i < line.length - 1; i++) {
          pos.push(line[i].X / G.SCALE, line[i].Y / G.SCALE, 0, line[i + 1].X / G.SCALE, line[i + 1].Y / G.SCALE, 0);
        }
        const lgeo = new THREE.BufferGeometry();
        lgeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        const dark = root.LMExport.isDark(mats.info.color);
        const ln = new THREE.LineSegments(lgeo, new THREE.LineBasicMaterial({ color: dark ? '#9a9a9a' : shade(mats.info.color, 0.45) }));
        ln.position.z = t + 0.03;
        ln.name = `Layer ${k} outlines`;
        lg.add(ln);
      }
      group.add(lg);
      group.userData.layers.push({ k, z0: z0(k), group: lg, mesh, mats });
    }
    return group;
  }

  // ---------- viewer ----------
  /** Treat hex colours as sRGB (r147 defaults to "legacy" linear, which washes colours out). */
  function colorSetup() {
    const THREE = T();
    if (THREE && THREE.ColorManagement) THREE.ColorManagement.legacyMode = false;
  }

  function create(container) {
    const THREE = T();
    if (!THREE) throw new Error('3D library failed to load.');
    colorSetup();
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.toneMapping = THREE.NoToneMapping; // keep material colours true to the swatches
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = null; // transparent: the honeycomb laser bed shows through
    const camera = new THREE.PerspectiveCamera(32, 1, 1, 20000);
    const controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxPolarAngle = Math.PI / 2 - 0.04;

    // neutral white light so painted colours stay true (warm light turned black into brown)
    scene.add(new THREE.HemisphereLight('#ffffff', '#808080', HEMI));
    const sun = new THREE.DirectionalLight('#ffffff', SUN);
    sun.castShadow = true;
    sun.shadow.mapSize.set(4096, 4096);
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.4;
    scene.add(sun, sun.target);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.5 }));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);

    const holder = new THREE.Group(); // rotates the mm model (z up) into three's y-up world
    holder.rotation.x = -Math.PI / 2;
    scene.add(holder);

    let model = null, dims = { W: 300, H: 300, t: 3, N: 1 }, explode = 0, running = false, modelKey = null;

    function size() {
      const w = container.clientWidth || 1, h = container.clientHeight || 1;
      renderer.setSize(w, h, false);
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
    new ResizeObserver(size).observe(container);

    function applyExplode() {
      if (!model) return;
      for (const L of model.userData.layers) L.group.position.z = (L.z0 != null ? L.z0 : (L.k - 1) * dims.t) + (L.k - 1) * explode;
      const top = (model.userData.top || dims.N * dims.t) + (dims.N - 1) * explode;
      controls.target.set(0, top / 2, 0);
    }
    function frameLight() {
      const R = Math.max(dims.W, dims.H);
      sun.position.set(-0.55 * R, 1.3 * R, 0.75 * R);
      const sc = sun.shadow.camera;
      sc.left = sc.bottom = -R * 0.8; sc.right = sc.top = R * 0.8;
      sc.near = 1; sc.far = R * 4;
      sc.updateProjectionMatrix();
      ground.scale.set(R * 6, R * 6, 1);
    }
    function resetView() {
      const R = Math.max(dims.W, dims.H);
      const top = dims.N * dims.t;
      controls.target.set(0, top / 2, 0);
      camera.position.set(R * 0.35, R * 1.25, R * 1.2);
      camera.near = R / 200; camera.far = R * 20;
      camera.updateProjectionMatrix();
      controls.update();
    }
    function topView() {
      const R = Math.max(dims.W, dims.H);
      camera.position.set(0, R * 2.1, 0.001);
      controls.target.set(0, 0, 0);
      controls.update();
    }
    function setModel(result, s) {
      const key = result;
      if (model && modelKey === key) { setMaterials(s.materials); return; }
      if (model) { holder.remove(model); disposeGroup(model); }
      model = buildStack(result, s);
      modelKey = key;
      dims = { W: s.W, H: s.H, t: s.thickness || 3, N: result.layers.length };
      model.position.set(-s.W / 2, -s.H / 2, 0);
      holder.add(model);
      frameLight();
      applyExplode();
      if (!camera.userData.placed) { resetView(); camera.userData.placed = true; }
    }
    /** Show a 3D-print model: { parts: [{name, color, mesh: {pos, idx}}], maxZ }. */
    function setParts(pr, s) {
      if (model && modelKey === pr) return;
      if (model) { holder.remove(model); disposeGroup(model); }
      model = new THREE.Group();
      model.userData.layers = [];
      for (const p of pr.parts) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(p.mesh.pos, 3));
        g.setIndex(new THREE.BufferAttribute(p.mesh.idx, 1));
        const mat = new THREE.MeshStandardMaterial({ color: p.color, roughness: 0.82, metalness: 0, flatShading: true });
        const me = new THREE.Mesh(g, mat);
        me.castShadow = me.receiveShadow = true;
        me.name = p.name;
        me.userData.key = p.key;
        model.add(me);
      }
      modelKey = pr;
      dims = { W: s.W, H: s.H, t: pr.maxZ, N: 1 };
      model.position.set(-s.W / 2, -s.H / 2, 0);
      holder.add(model);
      frameLight();
      applyExplode();
      if (!camera.userData.placed) { resetView(); camera.userData.placed = true; }
    }
    function setPartColor(key, color) {
      if (!model) return;
      for (const me of model.children) if (me.userData.key === key) me.material.color.set(color);
    }
    function setMaterials(materials) {
      if (!model) return;
      for (const L of model.userData.layers) {
        if (!L.mesh) continue; // printed base keeps its own colours
        const mats = layerMaterials((materials || [])[L.k - 1]);
        L.mesh.material = [mats.face, mats.side];
        L.mats = mats;
        for (const ch of L.group.children) {
          if (ch.name.endsWith('engraving')) ch.material.color.set(shade(mats.info.color, mats.info.wood ? 0.5 : 0.7));
          if (ch.name.endsWith('outlines')) ch.material.color.set(root.LMExport.isDark(mats.info.color) ? '#9a9a9a' : shade(mats.info.color, 0.45));
        }
      }
    }
    function loop() {
      if (!running) return;
      controls.update();
      renderer.render(scene, camera);
      requestAnimationFrame(loop);
    }
    return {
      setModel,
      invalidate() { modelKey = null; },
      setParts,
      setPartColor,
      setMaterials,
      setExplode(mm) { explode = mm; applyExplode(); },
      resetView, topView,
      setVisible(v) { if (v && !running) { running = true; size(); loop(); } else if (!v) running = false; },
      screenshot() { renderer.render(scene, camera); return renderer.domElement.toDataURL('image/png'); },
    };
  }

  function disposeGroup(g) {
    g.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
  }

  /** Binary glTF (.glb) of the stack, at real size (metres), y up. */
  function exportGLB(result, s) {
    const THREE = T();
    colorSetup();
    return new Promise((resolve, reject) => {
      if (!THREE || !THREE.GLTFExporter) return reject(new Error('GLTF exporter not available'));
      const wrap = new THREE.Group();
      const stack = buildStack(result, s);
      stack.position.set(-s.W / 2, -s.H / 2, 0);
      const holder = new THREE.Group();
      holder.rotation.x = -Math.PI / 2;
      holder.scale.setScalar(0.001); // mm → m
      holder.add(stack);
      wrap.add(holder);
      wrap.name = 'mapsrkool';
      new THREE.GLTFExporter().parse(wrap, (glb) => { disposeGroup(wrap); resolve(glb); }, (err) => reject(err), { binary: true });
    });
  }

  root.LMRender3D = { create, exportGLB, buildStack };
})(typeof window !== 'undefined' ? window : globalThis);
