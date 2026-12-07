/* 福星战棋 · 程序化 3D 棋子（Three.js）
 *
 * 目标：备战席 / 上场的棋子用 3D 手办呈现，商店卡片仍是 2D。
 * 做法：一个全屏透明 WebGL canvas 覆盖在界面上（pointer-events:none，不挡交互）；
 *       每个棋子按职业生成不同造型的低模 Group，位置由对应 DOM 格子的屏幕坐标决定。
 *       DOM 层保留全部点击 / 拖拽 / 装备交互，只把 2D 立绘隐去。
 * 配色：src/js/hero-palette.js（立绘主色采样 + 羁绊主题色），保证与卡牌形象一致。
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Tactics3D = api;
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  const T = (typeof window !== 'undefined') && window.THREE;
  const PAL = (typeof window !== 'undefined') && window.HeroPalette;

  let renderer = null, scene = null, camera = null;
  let canvas = null, host = null;
  let enabled = false, started = false;
  let dpr = 1, vw = 0, vh = 0;
  const actors = [];              // {group, el, key, star, chosen, cost, role, spin}
  const geo = {};                 // 复用的几何体
  const matCache = {};            // 颜色材质缓存

  const COST_COLOR = { 1: '#9aa6ad', 2: '#4fc46a', 3: '#4a9fe0', 4: '#b06de0', 5: '#f0b429' };
  const ROLE_WEAPON = {
    tank: 'shield', mage: 'staff', assn: 'dagger', ranged: 'bow',
    dps: 'sword', support: 'orb', bruiser: 'axe', monster: 'none',
  };

  function hex(h) {
    try { return new T.Color(h || '#888'); } catch (e) { return new T.Color('#888'); }
  }
  function mat(color, opts) {
    const o = opts || {};
    const key = color + '|' + (o.metal || 0) + '|' + (o.rough || 0.7) + '|' + (o.emissive || '');
    if (matCache[key]) return matCache[key];
    const m = new T.MeshStandardMaterial({
      color: hex(color), metalness: o.metal || 0, roughness: o.rough == null ? 0.72 : o.rough,
      emissive: o.emissive ? hex(o.emissive) : hex('#000'),
      emissiveIntensity: o.emissive ? (o.emissiveI || 0.35) : 0,
    });
    matCache[key] = m;
    return m;
  }
  function mesh(g, m, x, y, z) {
    const s = new T.Mesh(g, m);
    if (x != null) s.position.set(x, y, z);
    s.castShadow = false; s.receiveShadow = false;
    return s;
  }

  function initGeo() {
    geo.base = new T.CylinderGeometry(0.46, 0.5, 0.12, 16);
    geo.baseRing = new T.TorusGeometry(0.44, 0.045, 6, 20);
    geo.body = new T.CapsuleGeometry(0.22, 0.34, 4, 10);
    geo.bodySlim = new T.CapsuleGeometry(0.17, 0.36, 4, 10);
    geo.bodyWide = new T.CapsuleGeometry(0.28, 0.28, 4, 10);
    geo.head = new T.SphereGeometry(0.2, 14, 12);
    geo.hair = new T.SphereGeometry(0.205, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.62);
    geo.helmet = new T.SphereGeometry(0.215, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.5);
    geo.eye = new T.SphereGeometry(0.028, 6, 6);
    geo.arm = new T.CapsuleGeometry(0.065, 0.22, 3, 8);
    geo.shield = new T.CylinderGeometry(0.22, 0.22, 0.05, 6);
    geo.staff = new T.CylinderGeometry(0.022, 0.022, 0.78, 6);
    geo.orb = new T.SphereGeometry(0.1, 10, 8);
    geo.sword = new T.BoxGeometry(0.055, 0.5, 0.02);
    geo.dagger = new T.BoxGeometry(0.04, 0.28, 0.02);
    geo.axe = new T.BoxGeometry(0.16, 0.22, 0.03);
    geo.bow = new T.TorusGeometry(0.24, 0.018, 5, 16, Math.PI);
    geo.star = new T.OctahedronGeometry(0.075, 0);
    geo.cape = new T.ConeGeometry(0.32, 0.5, 8, 1, true);
  }

  // 造一个棋子的 3D Group（原点在脚底中心，高度约 1.0）
  function buildActor(key, star, chosen) {
    const meta = (PAL && PAL[key]) || { name: key, cost: 1, role: 'bruiser', main: '#5a6a7a', accent: '#b8c8d0' };
    const role = meta.role || 'bruiser';
    const main = meta.main || '#5a6a7a', accent = meta.accent || '#b8c8d0';
    const baseC = COST_COLOR[meta.cost] || COST_COLOR[1];
    const g = new T.Group();

    // 底座 + 费用光环
    const base = mesh(geo.base, mat('#2b2f38', { metal: .3, rough: .5 }), 0, 0.06, 0);
    g.add(base);
    const ring = mesh(geo.baseRing, mat(baseC, { metal: .4, rough: .35, emissive: baseC, emissiveI: .5 }), 0, 0.12, 0);
    ring.rotation.x = Math.PI / 2; g.add(ring);

    // 身体造型按职业
    const bodyGeo = role === 'tank' || role === 'bruiser' ? geo.bodyWide
      : role === 'mage' || role === 'support' ? geo.bodySlim : geo.body;
    const body = mesh(bodyGeo, mat(main, { metal: role === 'tank' ? .35 : .12, rough: .68 }), 0, 0.46, 0);
    g.add(body);

    // 披风（法师/辅助/刺客）
    if (role === 'mage' || role === 'support' || role === 'assn') {
      const cape = mesh(geo.cape, mat(accent, { rough: .85 }), 0, 0.42, -0.12);
      cape.rotation.x = -0.16; g.add(cape);
    }

    // 头 + 发/盔 + 眼睛
    const head = mesh(geo.head, mat('#e6bd97', { rough: .85 }), 0, 0.86, 0);
    g.add(head);
    if (role === 'tank' || role === 'bruiser') {
      const helm = mesh(geo.helmet, mat(accent, { metal: .55, rough: .35 }), 0, 0.88, 0);
      g.add(helm);
    } else {
      const hair = mesh(geo.hair, mat(accent, { rough: .7 }), 0, 0.89, 0);
      g.add(hair);
    }
    [-0.072, 0.072].forEach((x) => g.add(mesh(geo.eye, mat('#1a1a1a', { rough: .3 }), x, 0.87, 0.182)));

    // 手臂
    [-0.3, 0.3].forEach((x) => {
      const arm = mesh(geo.arm, mat(main, { rough: .7 }), x, 0.5, 0.02);
      arm.rotation.z = x < 0 ? 0.28 : -0.28; g.add(arm);
    });

    // 武器按职业
    const weapon = ROLE_WEAPON[role] || 'none';
    const wm = mat(accent, { metal: .6, rough: .3 });
    if (weapon === 'shield') {
      const sh = mesh(geo.shield, wm, -0.34, 0.48, 0.16); sh.rotation.y = Math.PI / 2; g.add(sh);
      const sw = mesh(geo.sword, mat('#d8dde2', { metal: .8, rough: .2 }), 0.34, 0.52, 0.1); sw.rotation.z = -0.35; g.add(sw);
    } else if (weapon === 'staff') {
      const st = mesh(geo.staff, mat('#7a5a3a', { rough: .8 }), 0.36, 0.5, 0.05); st.rotation.z = -0.12; g.add(st);
      g.add(mesh(geo.orb, mat(accent, { emissive: accent, emissiveI: .7 }), 0.42, 0.92, 0.05));
    } else if (weapon === 'bow') {
      const bw = mesh(geo.bow, wm, 0.34, 0.5, 0.06); bw.rotation.z = -Math.PI / 2; g.add(bw);
    } else if (weapon === 'dagger') {
      const dg = mesh(geo.dagger, mat('#d8dde2', { metal: .85, rough: .18 }), 0.32, 0.46, 0.1); dg.rotation.z = -0.5; g.add(dg);
    } else if (weapon === 'sword') {
      const sw = mesh(geo.sword, mat('#e0e6ec', { metal: .85, rough: .18 }), 0.34, 0.55, 0.08); sw.rotation.z = -0.42; g.add(sw);
    } else if (weapon === 'axe') {
      const ax = mesh(geo.axe, wm, 0.34, 0.56, 0.08); ax.rotation.z = -0.4; g.add(ax);
    } else if (weapon === 'orb') {
      g.add(mesh(geo.orb, mat(accent, { emissive: accent, emissiveI: .6 }), 0.34, 0.62, 0.08));
    }

    // 星级：脚下悬浮星
    for (let i = 0; i < (star || 1); i++) {
      const s = mesh(geo.star, mat('#ffe14d', { metal: .5, emissive: '#ffcf33', emissiveI: .6 }),
        (i - ((star || 1) - 1) / 2) * 0.18, 1.12, 0);
      g.add(s);
    }
    // 天选：头顶金冠光环
    if (chosen) {
      const c = new T.Mesh(geo.baseRing, mat('#ffd45e', { emissive: '#ffc23a', emissiveI: .9 }));
      c.scale.setScalar(0.32); c.position.y = 1.28; c.rotation.x = Math.PI / 2; g.add(c);
    }
    g.userData = { key, star, chosen, spin: Math.random() * Math.PI * 2, baseY: 0 };
    return g;
  }

  function ensureHost() {
    if (host) return;
    // 无 WebGL 上下文（老设备 / 无 GPU 的测试环境）时优雅降级：不创建 canvas，
    // 让 JS 回退到 2D 立绘，绝不让 3D 初始化异常中断游戏。
    try {
      const probe = document.createElement('canvas');
      if (!(probe.getContext('webgl2') || probe.getContext('webgl'))) { enabled = false; return; }
    } catch (e) { enabled = false; return; }
    host = document.getElementById('tactics') || document.body;
    canvas = document.createElement('canvas');
    canvas.id = 'tq3dCanvas';
    canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:60;';
    document.body.appendChild(canvas);
    try {
      renderer = new T.WebGLRenderer({ canvas, alpha: true, antialias: true });
    } catch (e) {
      // 创建失败：移除 canvas，保持 2D 回退
      if (canvas && canvas.parentNode) canvas.parentNode.removeChild(canvas);
      canvas = null; renderer = null; enabled = false; return;
    }
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = T.SRGBColorSpace;
    renderer.toneMapping = T.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    scene = new T.Scene();
    camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
    camera.position.set(0, 6, 12);
    camera.lookAt(0, 0, 0);
    // 灯光
    scene.add(new T.AmbientLight(0xffffff, 0.9));
    const key = new T.DirectionalLight(0xfff2d8, 1.6); key.position.set(4, 8, 6); scene.add(key);
    const fill = new T.DirectionalLight(0xbcd4ff, 0.7); fill.position.set(-5, 4, 3); scene.add(fill);
    initGeo();
    resize();
    window.addEventListener('resize', resize);
    window.addEventListener('scroll', resize, { passive: true });
  }

  function resize() {
    if (!renderer) return;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    vw = window.innerWidth; vh = window.innerHeight;
    renderer.setPixelRatio(dpr);
    renderer.setSize(vw, vh, false);
    // 正交相机：1 世界单位 = 100 像素（棋子高约 1 → 100px，可按棋子 DOM 尺寸调）
    const u = 100;
    camera.left = -vw / 2 / u; camera.right = vw / 2 / u;
    camera.top = vh / 2 / u; camera.bottom = -vh / 2 / u;
    camera.updateProjectionMatrix();
  }

  // 把世界坐标点投到屏幕，再换算成正交相机下的世界坐标（=像素/u）
  function screenToWorld(el) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return null;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const u = 100;
    // 模型高约 1.3u（≈130px）；缩到略高于格子（约 1.05×格高），不再互相重叠
    const scale = Math.max(0.28, Math.min(0.7, r.height / 125));
    return { x: (cx - vw / 2) / u, y: (vh / 2 - cy) / u, scale: scale, h: r.height };
  }

  // 清空旧棋子
  function clearActors() {
    actors.forEach((a) => scene.remove(a.group));
    actors.length = 0;
  }

  // 添加一个棋子：el 为定位用的 DOM 元素（格子或单位卡）
  function addActor(el, key, star, chosen) {
    if (!el || !key) return;
    const g = buildActor(key, star, chosen);
    scene.add(g);
    actors.push({ group: g, el, key, star, chosen });
  }

  // 同步：从 DOM 读取所有棋子位置。specs = [{el,key,star,chosen}, ...]
  function sync(specs) {
    if (!enabled || !T) return;
    ensureHost();
    clearActors();
    (specs || []).forEach((s) => addActor(s.el, s.key, s.star, s.chosen));
    started = true;
  }

  function frame() {
    if (!started || !renderer) return;
    // 更新位置（DOM 可能因 fitBoards 变化）
    actors.forEach((a) => {
      const p = screenToWorld(a.el);
      if (!p) { a.group.visible = false; return; }
      a.group.visible = true;
      const s = p.scale;
      a.group.scale.setScalar(s);
      // 模型原点在脚底，向上延伸到 y≈1.3；让底座中心落在格子中心偏下，
      // 头顶刚好到格子上沿附近，避免压住名字/跑到格外。
      a.group.position.set(p.x, p.y - 0.30 * s, 0);
      // 轻微待机浮动 + 缓慢自转
      const t = performance.now() / 1000;
      a.group.userData.spin += 0.004;
      a.group.rotation.y = Math.sin(a.group.userData.spin) * 0.26;
      a.group.position.y += Math.sin(t * 2 + a.group.userData.spin) * 0.01;
    });
    renderer.render(scene, camera);
    requestAnimationFrame(frame);
  }

  function enable() {
    if (!T || !PAL) return false;
    enabled = true;
    ensureHost();
    if (!enabled || !renderer) return false;   // 无 WebGL：保持 2D 回退
    if (!started) { started = true; requestAnimationFrame(frame); }
    return true;
  }
  function disable() {
    enabled = false;
    clearActors();
    if (canvas) canvas.style.display = 'none';
  }
  function isEnabled() { return enabled; }

  return { enable, disable, isEnabled, sync, THREE: !!T };
});
