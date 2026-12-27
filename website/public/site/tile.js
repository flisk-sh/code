// The 3D object of the first screen: a stack of frosted glass slabs with the Flisk Code mark on the front one.
// fliskTile(canvas, reduced) returns { kick, hold, pause }, or null when the browser has no WebGL.
// hold(true) closes the brackets around the slash: the agent is waiting for a yes. kick() opens them again.
window.fliskTile = (canvas, reduced) => {
  const THREE = window.THREE;
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true }); } catch { return null; }
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.outputEncoding = THREE.sRGBEncoding;
  const world = new THREE.Scene(), cam = new THREE.PerspectiveCamera(26, 1, 0.1, 60), root = new THREE.Group();
  cam.position.set(0, 0, 10.4);
  world.add(root);

  // Soft studio light, baked once into the reflections.
  const studio = new THREE.Scene();
  studio.background = new THREE.Color(0xb4b9c6);
  const panel = (w, h, x, y, z, v) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(v, v, v), side: THREE.DoubleSide }));
    m.position.set(x, y, z);
    m.lookAt(0, 0, 0);
    studio.add(m);
  };
  panel(9, 7, -2, 9, 3, 3); panel(4, 9, -9, 1, 5, 2.4); panel(3, 8, 9, 1, 2, 1.3); panel(10, 3, 0, -8, 0, 0.6);
  world.environment = new THREE.PMREMGenerator(renderer).fromScene(studio, 0.05).texture;
  const sun = new THREE.DirectionalLight(0xffffff, 0.55);
  sun.position.set(-4, 6, 7);
  world.add(sun);

  const col = (hex) => new THREE.Color(hex).convertSRGBToLinear();
  const mat = (o) => new THREE.MeshPhysicalMaterial({ roughness: 0.24, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.18, envMapIntensity: 0.68, ...o });
  const box = (w, h, r) => {
    const p = new THREE.Shape(), x = w / 2 - r, y = h / 2 - r;
    p.moveTo(0, -h / 2);
    p.absarc(x, -y, r, -Math.PI / 2, 0); p.absarc(x, y, r, 0, Math.PI / 2);
    p.absarc(-x, y, r, Math.PI / 2, Math.PI); p.absarc(-x, -y, r, Math.PI, Math.PI * 1.5);
    p.lineTo(0, -h / 2);
    return p;
  };
  const solid = (shape, depth, bevel) => {
    const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 5, curveSegments: 24 });
    g.translate(0, 0, -depth / 2);
    return g;
  };

  const thin = solid(box(3.1, 3.1, 0.86), 0.05, 0.05);
  const slabs = [...Array(5)].map((_, i) => {
    const m = new THREE.Mesh(thin, mat({ color: col('#7fa6f2'), transparent: true, opacity: 0.34, depthWrite: false }));
    m.renderOrder = i;
    root.add(m);
    return m;
  });
  const front = new THREE.Mesh(solid(box(3.1, 3.1, 0.86), 0.3, 0.09), mat({ color: col('#dbe6ff'), transparent: true, opacity: 0.92 }));
  front.renderOrder = 9;
  root.add(front);

  // The mark: each bar blends from one colour to the other along its length, as in the icon.
  const bar = (w, h, y, turn, from, to) => {
    const g = solid(box(w, h, h / 2 - 0.001), 0.16, 0.05), p = g.attributes.position, c = [], A = col(from), B = col(to);
    for (let i = 0; i < p.count; i++) { const k = A.clone().lerp(B, p.getX(i) / w + 0.5); c.push(k.r, k.g, k.b); }
    g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
    const m = new THREE.Mesh(g, mat({ color: 0xffffff, vertexColors: true }));
    m.position.y = y;
    m.rotation.z = turn;
    m.renderOrder = 10;
    return m;
  };
  const left = new THREE.Group(), slash = new THREE.Group(), right = new THREE.Group();
  left.add(bar(0.98, 0.2, 0.31, 0.82, '#6a6cff', '#a77bff'), bar(0.98, 0.2, -0.31, -0.82, '#6a6cff', '#4b5dff'));
  right.add(bar(0.98, 0.2, 0.31, -0.82, '#ff6fa5', '#d05bd8'), bar(0.98, 0.2, -0.31, 0.82, '#b04bff', '#d05bd8'));
  slash.add(bar(1.75, 0.15, 0, 1.31, '#4b5dff', '#a77bff'));
  root.add(left, slash, right);

  // A shadow on the floor.
  const paper = document.createElement('canvas');
  paper.width = paper.height = 128;
  const x = paper.getContext('2d'), fade = x.createRadialGradient(64, 64, 4, 64, 64, 62);
  fade.addColorStop(0, 'rgba(20,34,80,.34)'); fade.addColorStop(1, 'rgba(20,34,80,0)');
  x.fillStyle = fade;
  x.fillRect(0, 0, 128, 128);
  const shade = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 0.85), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(paper), transparent: true, depthWrite: false }));
  shade.position.set(0.1, -2.02, -0.6);
  world.add(shade);

  let kick = 0, goal = 0, shut = 0, tx = 0, ty = 0, cx = 0, cy = 0, raf = 0, seen = true, paused = false, t = 0, last = 0;
  const draw = (now) => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    const d = renderer.getPixelRatio();
    if (canvas.width !== Math.floor(w * d) || canvas.height !== Math.floor(h * d)) { renderer.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); }
    const dt = Math.min(0.05, last ? (now - last) / 1000 : 0), ease = (rate) => 1 - Math.exp(-rate * dt);
    last = now;
    if (reduced.matches) { t = 0; kick = 0; shut = 0; } else { t += dt; kick = Math.max(0, kick - dt); shut += (goal - shut) * ease(7); }
    cx += (tx - cx) * ease(4); cy += (ty - cy) * ease(4);
    const open = Math.sin(kick * Math.PI), gap = 0.86 - shut * 0.2 + open * 0.12;
    root.rotation.set(0.08 + cy * 0.2 + Math.sin(t * 0.7) * 0.03, 0.42 + cx * 0.34 + Math.sin(t * 0.5) * 0.08, 0);
    root.position.y = Math.sin(t * 0.9) * 0.05;
    slabs.forEach((m, i) => { m.position.z = -0.95 + i * 0.15 - (open - shut * 0.6) * (5 - i) * 0.07; });
    front.position.z = 0.02 + open * 0.12;
    left.position.set(-gap, 0, 0.36 + open * 0.24); right.position.set(gap, 0, 0.36 + open * 0.24);
    slash.position.z = 0.36 + open * 0.42;
    slash.rotation.y = kick * kick * Math.PI * 2;
    renderer.render(world, cam);
  };
  const loop = (now) => { raf = 0; if (!seen || paused) { last = 0; return; } draw(now); if (!reduced.matches) raf = requestAnimationFrame(loop); };
  const wake = () => { if (!raf && seen && !paused) raf = requestAnimationFrame(loop); };
  new IntersectionObserver(([e]) => { seen = e.isIntersecting; wake(); }).observe(canvas);
  new ResizeObserver(() => { if (paused) draw(performance.now()); else wake(); }).observe(canvas);
  reduced.addEventListener('change', wake);
  addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') { tx = (e.clientX / innerWidth) * 2 - 1; ty = (e.clientY / innerHeight) * 2 - 1; } }, { passive: true });
  draw(performance.now());
  return { kick: () => { kick = 1; wake(); }, hold: (on) => { goal = on ? 1 : 0; wake(); }, pause: (on) => { paused = on; wake(); } };
};
