// 炸金花 —— 带 Humanoid Rig 的手部正式模型（SkinnedMesh + Skeleton）
//
// 为什么需要它：
//   项目内 5 个写实角色是「图生 3D」产出的静态单 mesh（.rmesh，75149 顶点，
//   0 skin / 0 bone / 0 animation），代码无法驱动其手指做「捏牌」。
//   本模块用 THREE.Bone 构建一套真正的手部骨架（腕 → 掌 → 五指各 3 节 = 16 根骨骼），
//   生成带 skinIndex / skinWeight 的 SkinnedMesh 并 bind(Skeleton)，
//   动作时直接旋转手指骨骼 → 蒙皮顶点随骨骼弯曲，实现**骨骼级捏牌**（不是刚体位移）。
//
// 这是一套「正式 Rig 模型」：拥有真实骨架、蒙皮权重与骨骼驱动能力。
//   若后续拿到真人全身 Humanoid GLB/FBX（Mixamo / Reallusion / MetaHuman），
//   可通过 CharacterProvider.register/loadGLB/replaceAll 一键替换整个人物，
//   scene3d.applyAction 的 bones 分支会自动接管五指骨骼（见 characterProvider.SPEC）。
(function () {
  'use strict';
  const T = window.THREE;
  if (!T) { window.RiggedHand = null; return; }

  const FINGERS = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'];

  // ================= 皮肤外观（2026-12-05 重做）=================
  // 旧版是一只均匀 0xd9a884 的 MeshStandardMaterial：全场同一个色号、无纹理、无明暗差，
  // 在暖光下就是"蜡黄色分叉管"。真人手的观感来自三件事，这里逐个补：
  //   ① 色差不均 —— 指关节、指腹、指尖偏红（毛细血管密），掌心偏浅，手背/指背偏冷；
  //      → 用顶点色做，不需要 UV 一致（本手是逐段拼出的几何，UV 尺度不统一，贴图必接缝）。
  //   ② 质地颗粒 —— 毛孔与细纹，高频噪点；这类细节用贴图重复平铺不会露馅（本身无结构）。
  //   ③ 边缘透光 —— 皮肤是半透材质，逆光时轮廓泛红（次表面散射的廉价近似）。
  //      → MeshPhysicalMaterial 的 sheen + 暖色 sheenColor，代价远低于 transmission。
  const SKIN_BASE = 0xd2a184;        // 比旧值降一点饱和、降一点亮度，去掉"塑料黄"
  const SKIN_TEX_SIZE = 256;   // 第一人称手离镜头 0.6m，128 的颗粒会被放大成一格格马赛克

  // 程序化皮肤细节贴图：一张 128×128 的灰度颗粒，同时用作 map（叠在顶点色上）与 roughnessMap。
  // 用 canvas 生成而不是外挂图片 —— 零请求、零加载失败风险，且移动端省一张纹理上传。
  let _skinTex = null;
  function skinDetailTexture() {
    if (_skinTex) return _skinTex;
    try {
      const cv = (typeof document !== 'undefined') ? document.createElement('canvas') : null;
      if (!cv) return null;
      cv.width = SKIN_TEX_SIZE; cv.height = SKIN_TEX_SIZE;
      const ctx = cv.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#b9b9b9'; ctx.fillRect(0, 0, SKIN_TEX_SIZE, SKIN_TEX_SIZE);
      // 两层噪点：粗颗粒（肤色斑驳）+ 细颗粒（毛孔），叠加出自然的皮肤不匀
      const img = ctx.getImageData(0, 0, SKIN_TEX_SIZE, SKIN_TEX_SIZE);
      const px = img.data;
      for (let i = 0; i < px.length; i += 4) {
        const coarse = (Math.random() - 0.5) * 26;
        const fine = (Math.random() - 0.5) * 20;
        const v = Math.max(120, Math.min(255, 185 + coarse + fine));
        px[i] = v; px[i + 1] = v * 0.985; px[i + 2] = v * 0.97;   // 略暖，避免灰调冲淡肤色
      }
      ctx.putImageData(img, 0, 0);
      // 稀疏的深色"毛孔点"，让近景（第一人称手离镜头 0.6m）有可辨颗粒
      ctx.fillStyle = 'rgba(120,92,76,0.30)';
      for (let i = 0; i < 260; i++) {
        const x = Math.random() * SKIN_TEX_SIZE, y = Math.random() * SKIN_TEX_SIZE;
        ctx.beginPath(); ctx.arc(x, y, 0.6 + Math.random() * 0.9, 0, Math.PI * 2); ctx.fill();
      }
      _skinTex = new T.CanvasTexture(cv);
      _skinTex.wrapS = _skinTex.wrapT = T.RepeatWrapping;
      _skinTex.repeat.set(4, 4);
      if (T.SRGBColorSpace) _skinTex.colorSpace = T.SRGBColorSpace;
      _skinTex.anisotropy = 8;   // 手背斜视时减少纹理糊化
    } catch (e) { _skinTex = null; }
    return _skinTex;
  }

  // 每只手的材质单独建：手掌/手指共用，但顶点色把"指节红、掌心浅"编码进几何，
  // 所以同一材质在不同部位会呈现不同色调，不需要拆多个材质（拆了会多出 drawCall）。
  function makeSkinMaterial() {
    const tex = skinDetailTexture();
    const M = T.MeshPhysicalMaterial || T.MeshStandardMaterial;
    const opts = {
      color: 0xffffff,                 // 让顶点色成为主色
      vertexColors: true,
      roughness: 0.72,
      metalness: 0.0,
      envMapIntensity: 0.55,           // 环境反射弱一点，皮肤不是金属
    };
    if (tex) {
      opts.map = tex;
      opts.roughnessMap = tex;         // 同一张图兼作粗糙度：颗粒处略粗糙，高光更碎
      opts.roughness = 0.85;           // 有 roughnessMap 时基值抬高，靠贴图往下带
    }
    const mat = new M(opts);
    // sheen 近似次表面散射：边缘掠射角泛暖红，这是"皮肤"与"塑料"最关键的差别
    if (mat.isMeshPhysicalMaterial) {
      mat.sheen = 0.55;
      mat.sheenRoughness = 0.75;
      mat.sheenColor = new T.Color(0xff9f7a);
      mat.clearcoat = 0.06;            // 极薄的油脂层，指背有一点湿润的反光
      mat.clearcoatRoughness = 0.6;
    }
    mat.needsUpdate = true;
    return mat;
  }

  // 顶点肤色：按「离骨骼根部的距离 + 部位」给色，编码指节/指腹/掌心的血色差异。
  // 输入是模型空间坐标（手指沿 -Z 伸出），部位由 seg 的 boneName 决定。
  const _cSkin = new T.Color(SKIN_BASE);
  function skinTintAt(x, y, z, part, along) {
    const c = _cSkin.clone();
    if (part === 'palm') {
      // 掌心比手背浅、略偏黄（角质层厚），手背偏冷
      c.lerp(new T.Color(0xe0b696), 0.35);
    } else if (part === 'finger') {
      // 指节（along≈0）偏红；指尖（along≈1）最红（毛细血管最密）
      const t = Math.max(0, Math.min(1, along == null ? 0.5 : along));
      c.lerp(new T.Color(0xc4705a), 0.10 + 0.20 * t);
      // 指腹一侧（-Y）比指背（+Y）更红润
      if (y < 0) c.lerp(new T.Color(0xc9745e), 0.12);
    } else {
      c.lerp(new T.Color(0xc08a72), 0.18);   // 腕/袖口附近略暗
    }
    // 轻微随机明暗，破除同一色号刷满的"同一块塑料"感
    const n = (Math.sin(x * 41.7 + y * 27.3 + z * 19.1) * 0.5 + 0.5);
    c.multiplyScalar(0.94 + n * 0.10);
    return c;
  }

  // 本轮修复「两截袖子 / 双手不一致」：袖管颜色按角色服装取色，
  // 让 RiggedHand 的袖口从本体袖子自然接出去，而不是一段突兀的通用深灰。
  const ROLE_SLEEVE = {
    fan: 0x9e927c,      // 米白夹克（压暗，避免高光下发白像塑料管）
    yue: 0x6d2f38,      // 酒红开衫
    aguo: 0x3f403c,     // 灰中式夹克
    xin: 0x4e3d2f,      // 棕长大衣
    yang: 0x18181c,     // 黑色亮面羽绒服（图生3D新版阳哥；旧程序版的浅色条纹衫已废弃）
    dan: 0xa3a19b,      // 浅灰连帽卫衣（丹哥；取卫衣受光中间调，避免与前臂连杆形成亮管）
    xiong: 0x2c3d57,    // 藏青敞怀衬衫（熊五娃；压暗蓝，避免细连杆在暖光下发亮）
    dealer: 0xcfcdc6,   // 白衬衫袖口（荷官本体是白衬衫 + 黑马甲，旧值深黑与袖子不搭）
    // ── 2026-12-05 扩充角色池（8 → 20）──
    // 取各角色上身主色并压暗一档：袖色只用于「模型加载失败退化为代理手」的兜底路径，
    // 正常情况这些角色本体已带袖子（isOfficialRig 时不建 RiggedHand）。
    // 压暗是为了斜跨桌面时不吃高光、不看成一根亮管。
    qiang: 0x53637a,    // 强哥 · 蓝灰格衬衫
    you: 0x6b2f2c,      // 邮哥 · 红黑格衬衫
    zheng: 0x2f4a6b,    // 正哥 · 藏蓝警服
    hang: 0x1e2a3d,     // 航哥 · 深蓝飞行制服
    lin: 0x87939f,      // 林哥 · 浅蓝格衬衫
    sanye: 0x55504b,    // 三爷 · 灰西装（内衬酒红马甲，取外套色避免袖口突兀）
    yaomei: 0xd6d3cd,   // 幺妹 · 白厨服
    bai: 0xd0d3d2,      // 白姐 · 白连体医护服
    mei: 0x22242a,      // 梅姐 · 黑西装
    xiaofang: 0xa56472, // 小芳 · 粉 T
    cuihua: 0x47765a,   // 翠花 · 绿 T
    lajiao: 0x85858b,   // 辣椒 · 灰背心
  };
  const sleeveCache = Object.create(null);
  function sleeveFor(role) {
    const c = ROLE_SLEEVE[role] != null ? ROLE_SLEEVE[role] : 0x33302c;
    if (!sleeveCache[c]) sleeveCache[c] = new T.MeshStandardMaterial({ color: c, roughness: 0.98, metalness: 0.0, envMapIntensity: 0.22 });
    return sleeveCache[c];
  }
  // 袖口用袖色的略亮版本，不再用突兀的纯白圈
  function cuffFor(role) {
    const c = ROLE_SLEEVE[role] != null ? ROLE_SLEEVE[role] : 0x33302c;
    const key = c + '_cuff';
    if (!sleeveCache[key]) {
      const col = new T.Color(c).lerp(new T.Color(0xffffff), 0.22);
      sleeveCache[key] = new T.MeshStandardMaterial({ color: col, roughness: 0.94, metalness: 0.0 });
    }
    return sleeveCache[key];
  }

  // ---- 连续指管：一根手指 = 一条沿长连续收细的管，而不是三根圆柱拼接 ----
  // 这是本次手部重做最关键的一步。旧做法是「每节骨骼一段独立圆柱」，
  // 弯起来必然是三根直管折成折线，接缝处直径突变 —— 观感就是"一截截香肠"。
  // 改成沿整根手指连续采样后：
  //   · 半径沿长平滑收细（指根→指尖收 35%），关节处做 +8.5% 的骨性微鼓；
  //   · 关节两侧的顶点按最多 50% 权重交叉混合，弯到 90° 也是圆滑的弧，不会硬折；
  //   · 指尖走半球收口，末节不再是"被斜切的圆管"；
  //   · 指节之间的软组织做 -4.5% 微收，正面看有一节一节的起伏。
  // 尺寸按真人手：指根直径 19~20mm、指尖 12~13mm、指节长度比 1 : 0.61 : 0.48。
  const TUBE_STEPS_PER_SEG = 12;     // 每节纵向采样段数（7 太稀：关节起伏跨不到 2 个采样点，会折成硬棱）
  const TUBE_RING = 18;              // 每圈径向顶点数

  // 新建一个统一的累加器（几何缓冲的中间态）
  function newAcc() {
    return { pos: [], nrm: [], uvs: [], idx: [], sIdx: [], sWt: [], col: [], vBase: 0 };
  }

  function pushFingerTube(acc, segLens, boneIdx, rBase, matrix) {
    const Tlen = segLens[0] + segLens[1] + segLens[2];
    const cum = [0, segLens[0], segLens[0] + segLens[1], Tlen];
    const N = TUBE_STEPS_PER_SEG * 3;
    const base = acc.vBase;
    const _tv = new T.Vector3(), _tn = new T.Vector3();
    const _tnm = new T.Matrix3().getNormalMatrix(matrix);

    function radiusAt(t) {
      let r = rBase * (1 - 0.35 * t);
      for (let j = 1; j <= 2; j++) {                    // 两个指间关节的骨性微鼓
        const d = (t - cum[j] / Tlen) / 0.105;
        r *= 1 + 0.058 * Math.exp(-d * d);
      }
      for (let j = 0; j < 3; j++) {                     // 节间软组织内收
        const d = (t - ((cum[j] + cum[j + 1]) / 2 / Tlen)) / 0.15;
        r *= 1 - 0.026 * Math.exp(-d * d);
      }
      if (t > 0.82) {                                   // 指尖半球收口（越靠末段越圆）
        const u = (t - 0.82) / 0.18;
        r *= Math.sqrt(Math.max(0, 1 - u * u * 0.97));
      }
      return r;
    }

    for (let i = 0; i <= N; i++) {
      const t = i / N, dist = t * Tlen;
      let s = 0;
      while (s < 2 && dist > cum[s + 1]) s++;
      const local = (dist - cum[s]) / Math.max(1e-6, segLens[s]);
      const bA = boneIdx[s];
      let wA = 1, bB = bA, wB = 0;
      if (local > 0.80 && s < 2) {                       // 段尾：交给下一节
        bB = boneIdx[s + 1]; wB = ((local - 0.80) / 0.20) * 0.5; wA = 1 - wB;
      } else if (local < 0.20 && s > 0) {                // 段首：从上一节接回
        bB = boneIdx[s - 1]; wB = ((0.20 - local) / 0.20) * 0.5; wA = 1 - wB;
      }
      const r = radiusAt(t);
      const arch = 0.0035 * Math.sin(Math.PI * t);       // 纵向自然微拱
      const zc = -dist;
      for (let k = 0; k < TUBE_RING; k++) {
        const a = (k / TUBE_RING) * Math.PI * 2;
        const cx = Math.cos(a) * r;
        const cy = Math.sin(a) * r * (0.84 + 0.14 * t) + arch;   // 截面椭圆：宽>厚，指尖渐圆
        // 指管在"手指第 1 节骨骼的局部空间"生成，再整体变换到 mesh 空间：
        // 这样拇指外展（b1.rotation.y）与扇形展开会被自动带上，不需要另算方向。
        _tv.set(cx, cy, zc).applyMatrix4(matrix);
        acc.pos.push(_tv.x, _tv.y, _tv.z);
        // ★ 法线必须带上半径沿长的斜率 dr/dz，否则关节的鼓/收处会出现一圈圈横向硬棱
        //   （法线全朝径向，光照在半径突变处直接跳变，看起来像被切了一刀）。
        //   指尖截面同时由扁转圆：thick 随 t 从 0.84 收敛到 0.98。
        const thick = 0.84 + 0.14 * t;
        const dt = 0.008;
        const dr = (radiusAt(Math.min(1, t + dt)) - radiusAt(Math.max(0, t - dt))) / (2 * dt * Tlen);
        const nx0 = Math.cos(a), ny0 = Math.sin(a) / thick;
        const ln = Math.hypot(nx0, ny0) || 1;
        // 法线 z 分量 = -dr（dr<0 表示越往指尖越细，法线朝指尖方向翘）
        _tn.set(nx0 / ln, ny0 / ln, -dr).normalize().applyMatrix3(_tnm).normalize();
        acc.nrm.push(_tn.x, _tn.y, _tn.z);
        acc.uvs.push(k / TUBE_RING, t * 3);
        acc.sIdx.push(bA, bB, 0, 0);
        acc.sWt.push(wA, wB, 0, 0);
        const c = skinTintAt(cx, cy, zc, 'finger', t);
        acc.col.push(c.r, c.g, c.b);
      }
    }
    for (let i = 0; i < N; i++) {
      for (let k = 0; k < TUBE_RING; k++) {
        const k2 = (k + 1) % TUBE_RING;
        const a = base + i * TUBE_RING + k;
        const b = base + i * TUBE_RING + k2;
        const c = base + (i + 1) * TUBE_RING + k;
        const d = base + (i + 1) * TUBE_RING + k2;
        acc.idx.push(a, c, b, b, c, d);
      }
    }
    acc.vBase += (N + 1) * TUBE_RING;
  }

  // 指甲：贴在本节指尖背侧的一块扁圆片，绑定末节骨骼（跟着 DIP 关节一起弯）。
  // 用粉白色，是近景读出手指朝向最有效的细节。
  function pushNail(acc, segLen, rBase, boneIdx, matrix) {
    const geo = new T.SphereGeometry(1, 12, 8);
    geo.scale(rBase * 0.95, rBase * 0.30, rBase * 1.25);
    const tr = new T.Matrix4().makeTranslation(0, rBase * 0.46, -segLen * 0.80);
    const m = tr;
    const p = geo.getAttribute('position'), n = geo.getAttribute('normal');
    const nm = new T.Matrix3().getNormalMatrix(m);
    const v = new T.Vector3(), nv = new T.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(m).applyMatrix4(matrix);
      nv.fromBufferAttribute(n, i).applyMatrix3(nm).applyMatrix3(new T.Matrix3().getNormalMatrix(matrix)).normalize();
      acc.pos.push(v.x, v.y, v.z); acc.nrm.push(nv.x, nv.y, nv.z);
      acc.uvs.push(0.5, 0.5);
      acc.sIdx.push(boneIdx, boneIdx, 0, 0); acc.sWt.push(1, 0, 0, 0);
      // 靠指尖一侧更粉、靠甲根一侧更白，模拟甲床透出的血色
      const k = Math.max(0, Math.min(1, (-v.z / Math.max(1e-6, segLen))));
      const c = new T.Color(NAIL_TIP).lerp(new T.Color(NAIL_COLOR), 0.25 + 0.45 * k);
      acc.col.push(c.r, c.g, c.b);
    }
    const index = geo.getIndex();
    if (index) for (let i = 0; i < index.count; i++) acc.idx.push(acc.vBase + index.getX(i));
    acc.vBase += p.count;
    geo.dispose();
  }

  // 每根骨骼对应一段几何（手掌=扁椭球，手指=连续锥管），在 bind pose 下把顶点变换到
  // 模型空间，再把该段顶点绑定到这根骨骼（skinIndex=i, skinWeight=1）。
  // 关节处做 parent/child 双骨骼权重混合，弯曲时不会硬折。
  //
  // 2026-12-05 重做要点：
  //   · 顶点色（color attribute）编码肤色差异 —— 指节红、指腹红、掌心浅。
  //     用顶点色而不是贴图，是因为这手的 UV 由多段原始几何拼成、尺度不统一，贴图必接缝。
  //   · 手指截面椭圆化：真人手指宽 > 厚（约 1 : 0.84），旧版正圆截面俯视像一根根签子。
  //   · 改连续指管（见 pushFingerTube）：消除三节圆柱拼接的"香肠感"。
  function buildGeometry(skeletonSpec) {
    const acc = newAcc();
    const pos = acc.pos, nrm = acc.nrm, uvs = acc.uvs, idx = acc.idx,
          sIdx = acc.sIdx, sWt = acc.sWt, col = acc.col;
    const tmp = new T.Matrix4();

    function pushGeometry(geo, matrix, boneA, boneB, blend, shade) {
      const p = geo.getAttribute('position'), n = geo.getAttribute('normal'), uv = geo.getAttribute('uv');
      const nm = new T.Matrix3().getNormalMatrix(matrix);
      const v = new T.Vector3(), nv = new T.Vector3();
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i).applyMatrix4(matrix);
        nv.fromBufferAttribute(n, i).applyMatrix3(nm).normalize();
        pos.push(v.x, v.y, v.z); nrm.push(nv.x, nv.y, nv.z);
        uvs.push(uv ? uv.getX(i) : 0, uv ? uv.getY(i) : 0);
        const a = blend ? 1 - blend : 1, b = blend || 0;
        sIdx.push(boneA, boneB || 0, 0, 0);
        sWt.push(a, b, 0, 0);
        // 顶点色：shade 回调决定该点的肤色（含部位/指节位置）
        const c = shade ? shade(v) : _cSkin;
        col.push(c.r, c.g, c.b);
      }
      const index = geo.getIndex();
      if (index) for (let i = 0; i < index.count; i++) idx.push(acc.vBase + index.getX(i));
      acc.vBase += p.count;
    }

    skeletonSpec.forEach(function (seg) {
      // 连续指管：整根手指一次生成
      if (seg.tube) {
        pushFingerTube(acc, seg.tube.segLens, seg.tube.boneIdx, seg.tube.rBase, seg.tube.matrix);
        return;
      }
      // 指甲片：贴末节背侧
      if (seg.nail) {
        pushNail(acc, seg.nail.segLen, seg.nail.rBase, seg.bone, seg.nail.matrix);
        return;
      }
      let geo;
      if (seg.ellipsoid) {
        // 手掌用扁椭球：旧版是硬边 BoxGeometry，俯视像一块方木头（荷官尤其明显）
        geo = new T.SphereGeometry(1, 22, 16);       // 22×16：近景手掌轮廓不再有棱
        geo.scale(seg.ellipsoid[0] / 2, seg.ellipsoid[1] / 2, seg.ellipsoid[2] / 2);
        // 掌心内凹：把 -Y 侧（掌心朝下）靠近中心的一圈顶点往里推，
        // 手掌就不再是"扁馒头"，握牌时有一条自然的掌沟。
        if (seg.palmDish) {
          const pa = geo.getAttribute('position');
          for (let i = 0; i < pa.count; i++) {
            const px = pa.getX(i), py = pa.getY(i), pz = pa.getZ(i);
            if (py > 0) continue;                      // 只处理掌心侧
            const k = 1 - Math.min(1, Math.hypot(px / (seg.ellipsoid[0] / 2), pz / (seg.ellipsoid[2] / 2)));
            if (k <= 0) continue;
            pa.setY(i, py + (seg.palmDish * k * k));   // 向掌心内收，形成凹面
          }
          pa.needsUpdate = true;
        }
        // 手背隆起：+Y 侧沿掌骨方向做 4 条轻微凸起，俯视时手背不再是光滑的蛋面。
        // 真人手背的掌骨是可见的骨性棱线，这一步专门对付"扁平肉片"的观感。
        if (seg.metacarpal) {
          const pa = geo.getAttribute('position');
          const hw = seg.ellipsoid[0] / 2, hl = seg.ellipsoid[2] / 2;
          for (let i = 0; i < pa.count; i++) {
            const px = pa.getX(i), py = pa.getY(i), pz = pa.getZ(i);
            if (py <= 0) continue;
            const u = Math.max(0, Math.min(1, (-pz + hl) / (2 * hl)));   // 0=腕侧 1=指根侧
            const ridge = Math.cos((px / hw) * Math.PI * 2.0);           // 横向 4 条骨棱
            pa.setY(i, py + seg.metacarpal * Math.pow(u, 1.4) * (0.45 + 0.55 * ridge));
          }
          pa.needsUpdate = true;
        }
        geo.computeVertexNormals();
      } else if (seg.box) {
        geo = new T.BoxGeometry(seg.box[0], seg.box[1], seg.box[2], 2, 1, 2);
      } else {
        geo = new T.CylinderGeometry(seg.r0, seg.r1, seg.len, 16, 3);
        // 截面椭圆化：x 宽、z 厚（圆柱默认沿 Y，转到 -Z 后 x/y 对应手指宽厚）
        if (seg.oval) geo.scale(1, 1, seg.thick || 0.86);
      }
      // 圆柱默认沿 +Y，旋转到沿 -Z（手指朝牌）；椭球尺寸已按 x/y/z 给好，不旋转
      const rot = seg.ellipsoid ? new T.Matrix4() : new T.Matrix4().makeRotationX(Math.PI / 2);
      const tr = new T.Matrix4().makeTranslation(seg.x, seg.y, seg.z);
      tmp.multiplyMatrices(tr, rot);
      // 肤色回调：part 决定底色，along 决定"从指根到指尖"的血色渐变
      const shade = (function (s) {
        if (s.forceColor != null) {
          const fc = new T.Color(s.forceColor);
          return function () { return fc; };
        }
        return function (v) { return skinTintAt(v.x, v.y, v.z, s.part || 'other', s.along); };
      })(seg);
      pushGeometry(geo, tmp, seg.bone, seg.parentBone, seg.blend, shade);
      geo.dispose();
    });

    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new T.Float32BufferAttribute(nrm, 3));
    g.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
    g.setAttribute('color', new T.Float32BufferAttribute(col, 3));
    g.setAttribute('skinIndex', new T.Uint16BufferAttribute(sIdx, 4));
    g.setAttribute('skinWeight', new T.Float32BufferAttribute(sWt, 4));
    g.setIndex(idx);
    g.computeBoundingSphere();
    return g;
  }

  // 全部手共用一份皮肤材质：顶点色负责部位差异，材质只管质感。
  // 共享是刻意的——每只手单独建材质会让 16 只手产生 16 次材质切换，白白增加 drawCall。
  let _skinMat = null;
  function sharedSkinMaterial() {
    if (!_skinMat) _skinMat = makeSkinMaterial();
    return _skinMat;
  }

  const NAIL_COLOR = 0xe8c3b4;       // 指甲：粉白、比皮肤亮一档，是"这是手"最强的辨识信号
  const NAIL_TIP = 0xf2d8cd;

  /**
   * 创建一只带 Rig 的手。
   * @param {boolean} isLeft 左手/右手（拇指方向相反）
   * @returns {{group:THREE.Group, mesh:THREE.SkinnedMesh, bones:Object, skeleton:THREE.Skeleton,
   *            update:function(string,number):void, boneCount:number}}
   */
  // ---- 手部比例表（2026-12-05 重做，全部按成年男性真人尺寸，单位米）----
  // 旧值是"三节等长 + 四指等距 + 手掌 150mm 宽"，三点都错，这是手看起来像"木梳"的根本原因：
  //   · 指节等长：真实近节最长、末节最短（约 1 : 0.61 : 0.48），等长会让手指像一根折尺；
  //   · 四指等距 33mm：真实指根中心距 17~19mm，33mm 等于把手掌摊成扇形木条；
  //   · 手掌 150×50mm：真实约 88×26mm，旧值宽了近一倍，俯视像一把蒲扇。
  // ★ 关键约束：指根间距必须 > 相邻手指直径，否则五根管会互相吃掉、糊成"连指手套"。
  //   真人数据：食指/中指/无名指指根直径 17~18mm、小指 15mm，指根中心距 19~20mm，
  //   故静止时缝隙 1.5~3mm。上一版半径 9.8mm×2 = 19.6mm 直径 vs 18.5mm 间距 → 每对相邻手指
  //   重叠 1.1mm，再叠上关节处 +8.5% 微鼓，视觉上就完全粘在一起了。
  const FINGER_PROFILE = {
    //           指根X（负=桡侧/拇指侧） 指根Z      指根半径   三节长度（近/中/末）
    Thumb:  { x: 0.0505, z: -0.014, r: 0.0104, segs: [0.034, 0.026, 0.020] },
    Index:  { x: -0.0300, z: -0.098, r: 0.0085, segs: [0.042, 0.026, 0.020] },
    Middle: { x: -0.0102, z: -0.104, r: 0.0089, segs: [0.046, 0.029, 0.021] },
    Ring:   { x: 0.0092, z: -0.100, r: 0.0083, segs: [0.043, 0.027, 0.020] },
    Pinky:  { x: 0.0282, z: -0.092, r: 0.0073, segs: [0.034, 0.022, 0.018] },
  };
  const PALM_SIZE = [0.094, 0.036, 0.100];   // 宽 / 厚 / 长（厚度从 28mm 加到 36mm：28mm 在俯视下像一张纸）

  function create(isLeft, role) {
    const group = new T.Group();
    const SLEEVE = sleeveFor(role);

    // ---- 1. 骨架（bind pose）：手指沿 -Z 伸向桌面牌 ----
    const wrist = new T.Bone(); wrist.name = 'Wrist'; wrist.position.set(0, 0, 0);
    const palm = new T.Bone(); palm.name = 'Palm'; palm.position.set(0, 0, -0.038);
    wrist.add(palm);
    const bones = [wrist, palm];
    const map = { Wrist: wrist, Palm: palm };

    FINGERS.forEach(function (name) {
      const P = FINGER_PROFILE[name];
      const baseX = name === 'Thumb' ? (isLeft ? -P.x : P.x) : (isLeft ? -P.x : P.x);
      const baseZ = P.z;
      let parent = palm;
      for (let s = 1; s <= 3; s++) {
        const b = new T.Bone();
        b.name = name + s;
        if (s === 1) b.position.set(baseX, 0, baseZ);
        // 每节沿上一节走完自己的长度：真实指节不是等长的
        else b.position.set(0, 0, -P.segs[s - 2]);
        // 拇指整体外展
        if (name === 'Thumb' && s === 1) b.rotation.y = isLeft ? -0.65 : 0.65;
        parent.add(b);
        bones.push(b); map[b.name] = b;
        parent = b;
      }
    });
    // 自然扇形：静止时五指向外微张（真人手搭在桌上不是五根平行棍）。
    // 绕 Y 轴按"离中指的距离"给角度，越靠外侧张开越多；拇指另受上面的 0.65rad 外展控制。
    FINGERS.forEach(function (name) {
      if (name === 'Thumb') return;
      const b1 = map[name + '1'];
      const idx = { Index: -1.5, Middle: -0.5, Ring: 0.5, Pinky: 1.5 }[name];
      b1.rotation.y += (isLeft ? -1 : 1) * idx * 0.038;
    });
    group.add(wrist);
    group.updateMatrixWorld(true);

    // ---- 2. 蒙皮几何：每根骨骼一段，顶点绑到对应骨骼 ----
    const spec = [];
    // 袖口（前臂由 scene3d 的动态连杆绘制，这里只做手腕处的收口）
    // 半径按 88mm 手宽同步收窄：旧值 r=0.078 是 156mm 直径，比手掌还粗，整只手像插在管子里。
    spec.push({ bone: 0, parentBone: 0, x: 0, y: 0, z: 0.05, r0: 0.040, r1: 0.045, len: 0.10, part: 'wrist', oval: false });
    spec.push({ bone: 0, parentBone: 0, x: 0, y: 0, z: 0.015, r0: 0.043, r1: 0.043, len: 0.05, part: 'wrist', oval: false });
    // 手掌（绑到掌骨）：圆润扁椭球 + 掌心内凹
    spec.push({ bone: 1, parentBone: 0, blend: 0.15, x: 0, y: 0, z: -0.058,
      ellipsoid: PALM_SIZE, palmDish: 0.009, metacarpal: 0.0055, part: 'palm' });
    // 五指：每根手指一整条连续指管（不是三节圆柱拼接），末节再加一片指甲。
    FINGERS.forEach(function (name) {
      const P = FINGER_PROFILE[name];
      const b1 = bones.findIndex(function (b) { return b.name === name + '1'; });
      const b2 = bones.findIndex(function (b) { return b.name === name + '2'; });
      const b3 = bones.findIndex(function (b) { return b.name === name + '3'; });
      // 指管在 b1 的局部空间生成再变换到 mesh 空间；b2/b3 是 b1 的纯平移子节点，
      // 所以同一矩阵对整根手指都成立（拇指外展与扇形展开都已在 b1 的矩阵里）。
      const mtx = map[name + '1'].matrixWorld.clone();
      spec.push({ tube: { segLens: P.segs, boneIdx: [b1, b2, b3], rBase: P.r, matrix: mtx } });
      // 拇指指甲略小、略黄，其余粉白
      spec.push({ nail: { segLen: P.segs[2], rBase: P.r * (name === 'Thumb' ? 0.92 : 0.86),
        matrix: map[name + '3'].matrixWorld.clone() }, bone: b3 });
    });

    const geo = buildGeometry(spec);
    const mesh = new T.SkinnedMesh(geo, sharedSkinMaterial());
    mesh.name = 'RiggedHand_' + (isLeft ? 'L' : 'R');
    mesh.castShadow = true; mesh.receiveShadow = true;
    const skeleton = new T.Skeleton(bones);
    mesh.add(wrist);           // 骨架根挂到 mesh 下
    mesh.bind(skeleton);
    group.add(mesh);

    // 袖口（短）作为静态装饰；前臂主体由 scene3d 的动态连杆绘制。
    // 2026-12-05：手宽从 150mm 收到 88mm 后，袖口必须同比收窄，
    // 否则手腕处会留一圈"袖筒比手还粗"的空隙（旧值 r=0.049~0.056 → 直径 10cm+）。
    // 真实前臂近腕处直径约 60~70mm，这里取 0.036~0.042。
    //
    // 2026-12-05 二次修正（袖口锯齿）：
    //   ① 段数 14 → 40。前臂连杆是 10 段、手是 18~40 段的连续曲面，
    //      袖口只有 14 段时近景多边形折角直接可见，看起来像"啃掉一块的缺口"。
    //      袖口是全场每个角色都要画的东西，但每只只多 26×2 个三角形，
    //      8 人桌合计约 +3.3k 三角形 —— 相对 15.8 万三角形可忽略。
    //   ② 白袖圈半径 0.0385 → 与腕部等值 0.0435 并倒角收边。
    //      旧值比腕部（0.043）细 4.5mm，白圈比手还细 → 视觉上"袖口切进手里"，
    //      交接处必然露出手腕，形成一圈硬边豁口。
    //   ③ 白袖圈改成两端带倒角的"袖口翻边"（CylinderGeometry(0.0435,0.0415,...)），
    //      靠手一侧略收，避免成一个突兀的正圆柱环。
    // 2026-12-05 三次修正（袖口 V 形缺口，最终定案）：
    //   前两次都盯着「白圈 vs 腕管」，方向错了。真正与白圈相接的是
    //   scene3d 的动态前臂连杆：placeSeg 用 CylinderGeometry(0.045,0.062) 再乘
    //   thick=0.80 缩放，腕端实际半径 ≈ 0.045×0.80 = 0.036。
    //   白圈取 0.0455 时比连杆粗 26%，连杆圆柱横向切进白圈，边缘必然露出
    //   一个 V 形缺口（截图里就是它）。所以白圈必须与连杆同径：
    //     白圈 0.0372/0.0360 —— 比连杆 0.036 略粗 1~2mm，正好"套住"而不"凸出"。
    //   同时把白圈做薄（厚度 0.030），并让它整体后移，只露出连杆与手掌之间那一小段，
    //   观感是「衬衫袖口从外套袖筒里翻出来一线」，不是一圈厚白环。
    //
    //   2026-12-05 定版数字（与 scene3d 的连杆严格对齐，改动任一处必须同步另一处）：
    //     scene3d 连杆：CylinderGeometry(0.0435, 0.062) × thick 0.80
    //                   → 腕端实径 0.0435 × 0.80 = 0.0348
    //     白圈内径 0.0365 > 0.0348  ⇒ 连杆末端插进白圈里，不会被切
    //     白圈外径 0.0385           ⇒ 比连杆外露 3.7mm，形成可见的一线翻边
    //   2026-12-05 收尾：白圈沿 z 前移 5mm（0.008 → 0.013）、加厚到 0.036，
    //   让它同时咬住连杆末端与掌根，中间不再露出一条深色缝。
    //   段数 40 → 56：这只手在本人视角下占屏幕约 1/6 宽度，40 段的轮廓折角
    //   在近景仍可数出来（截图左侧那两三道直线边）。56 段后折角 < 6.4°，
    //   低于人眼对圆柱轮廓的分辨阈值。
    const sleeve = new T.Mesh(new T.CylinderGeometry(0.036, 0.042, 0.09, 40), SLEEVE);
    sleeve.rotation.x = Math.PI / 2; sleeve.position.set(0, 0, 0.048);
    sleeve.castShadow = true; group.add(sleeve);
    const cuff = new T.Mesh(new T.CylinderGeometry(0.0385, 0.0365, 0.036, 56), cuffFor(role));
    cuff.rotation.x = Math.PI / 2; cuff.position.set(0, 0, 0.013);
    group.add(cuff);   // 白衬衫袖口不投影：它贴在皮肤与外套之间，投影只会加深那道缺口

    // ---- 3. 骨骼级动作：直接旋转手指骨骼（真正的捏牌，而非整体位移） ----
    // 每个骨骼记录 bind 时的初始旋转，动作时叠加增量。
    const initRot = {};
    FINGERS.forEach(function (name) {
      for (let s = 1; s <= 3; s++) {
        const b = map[name + s];
        initRot[b.name] = { x: b.rotation.x, y: b.rotation.y, z: b.rotation.z };
      }
    });
    const wristInit = { x: wrist.rotation.x, y: wrist.rotation.y, z: wrist.rotation.z };

    var gestureCtx = null;
    // 注意：setFinger 只做「在 bind 旋转上累加某一轴」，不再顺带重置其它轴。
    // 旧实现每次调用都 set(init.x, init.y, init.z)，导致同一手指先设 x 再设 y 时 x 被抹掉——
    // 手指的扇形展开(y)与弯曲(x)因此永远无法同时生效。轴重置统一由 resetFingers 负责。
    function setFinger(name, s, ax, val) {
      const b = map[name + s]; if (!b) return;
      var v = val;
      // ★ 手指抓握物理错峰：捏牌拇指/食指先合、推筹码由尺侧向桡侧聚拢；指尖比指根更晚。
      //   val 已乘腕部错峰权重 w，这里等比换成「该手指自己」的错峰权重，不改任何骨骼与网格。
      if (gestureCtx && gestureCtx.w && val) {
        var fd = gestureCtx.pinch
          ? ({ Thumb: 0.19, Index: 0.21, Middle: 0.24, Ring: 0.26, Pinky: 0.28 })[name]
          : ({ Thumb: 0.27, Index: 0.25, Middle: 0.23, Ring: 0.21, Pinky: 0.19 })[name];
        var wf = gestureCtx.MP.bone(gestureCtx.prog, gestureCtx.spec, (fd || 0.20) + (s - 1) * 0.015);
        v = val * (wf / gestureCtx.w);
      }
      b.rotation[ax] += v;
    }
    function resetFingers() {
      // 三轴全复位：调用方随后可以自由地分别累加 x（屈曲）/ y（展收）/ z（旋转）
      FINGERS.forEach(function (name) {
        for (let s = 1; s <= 3; s++) {
          const b = map[name + s]; if (!b) continue;
          const i = initRot[b.name];
          b.rotation.set(i.x, i.y, i.z);
        }
      });
      wrist.rotation.set(wristInit.x, wristInit.y, wristInit.z);
    }

    function update(kind, w, prog, holdT) {
      resetFingers();
      gestureCtx = null;
      // 2026-11-21 idle 手指微动：静止时手指有极轻的呼吸式收展，避免"蜡像手"。
      // 各指相位错开，有具体动作时由手势覆盖对应指节，互不影响。
      var now = (window.performance && performance.now) ? performance.now() / 1000 : Date.now() / 1000;
      // ★ 2026-11-22 静止放松弧：真人把手搁在牌桌上时指节本来就带弧（掌指关节先屈、中节再收、
      //   末节微屈），而原来只有 ±0.035rad 的呼吸抖动 —— 五指基本伸直张开，第一视角看像机械手。
      //   relax 按 (1-w) 淡出，有动作时整段让位给「捏牌/推筹码」的显式手势，两者不叠加。
      var relax = 1 - Math.max(0, Math.min(1, w * 1.6));
      // ★ 2026-12-05 持牌捏持（此前 update 没有 holdT 参数）：
      //   看牌后手里一直有牌（holdT>0），而本体模型的手网格在加载时已被裁掉、可见的手是这只
      //   RiggedHand；牌又跟着「不可见的正式模型食指指尖」走。update 缺 holdT → 持牌时手一直走
      //   放松弧（手掌摊开），结果第一人称看到的是「两只摊开的手 + 牌悬在中间」，谁也没捏住牌。
      //   现在补上与正式模型 applyOfficialFingers 的 holdT 分支同角度的捏持（取负号：本骨架轴向相反），
      //   并同样乘 relax —— 有动作时让位给「看牌/下注」等显式手势，不叠加成双倍弯曲。
      var hold = Math.max(0, Math.min(1, holdT || 0));
      var hp = 0.86 * hold * relax;
      var idle = relax * (1 - hold);            // 放松弧在持牌时让位给捏持
      // 左右手不再完全镜像：右手（惯用手）收得更紧一点，配合手组的内扣角去掉对称的呆板感。
      var sideBias = isLeft ? 1.0 : 1.15;
      // ---- 静止姿态按真实关节角度重写（2026-12-05）----
      // 真人手放松搁在桌面时：掌指关节(MCP) 屈 10~15°、近端指间(PIP) 屈 15~20°、远端(DIP) 屈 8~12°。
      // 旧值 0.24/0.19/0.11 是"指根最弯、越往指尖越直"，正好反了 —— 那种弧度会让指尖向上翘成鸡爪。
      // 真实是「指根略屈、中节最屈、末节再收」，中节是整根手指弯得最多的一节。
      var MCP = -0.175, PIP = -0.235, DIP = -0.115;
      FINGERS.forEach(function (n, fi) {
        var k = (n === 'Thumb') ? 0.40 : 1.0;          // 拇指只做轻微内收，避免压到掌心
        // 多频微颤：单一正弦会看出"机械节拍"，叠两个非整数倍频 + 各指相位错开才像活人的肌肉张力
        var ph = fi * 1.13 + (isLeft ? 0 : 0.7);
        var br = Math.sin(now * 1.07 + ph) * 0.020 + Math.sin(now * 2.63 + ph * 1.7) * 0.009
               + Math.sin(now * 0.53 + ph * 0.6) * 0.007;
        // 手里有牌时肌肉是绷着的，呼吸幅度减半
        var bk = 1 - 0.5 * hold;
        setFinger(n, 1, 'x', MCP * sideBias * k * idle + br * bk);
        setFinger(n, 2, 'x', PIP * sideBias * k * idle + br * 0.8 * bk);
        setFinger(n, 3, 'x', DIP * sideBias * k * idle + br * 0.5 * bk);
        // 手指沿掌骨方向自然微展：小指外张最多、食指次之、中指几乎不张（真人手的静息扇形）
        if (n !== 'Thumb') {
          var splay = { Index: -0.030, Middle: -0.004, Ring: 0.020, Pinky: 0.040 }[n] || 0;
          setFinger(n, 1, 'y', (isLeft ? -1 : 1) * splay * idle);
        }
      });
      // 持牌捏持：拇指压牌面上缘、食指中节托牌背下缘，中指无名指小指半握托底；
      // 食指中指同时向拇指侧内收（真捏牌时手指是聚拢的，不是张开的）。
      if (hp > 0) {
        setFinger('Thumb', 1, 'x', -0.30 * hp);
        setFinger('Thumb', 2, 'x', -0.38 * hp);
        setFinger('Thumb', 3, 'x', -0.22 * hp);
        setFinger('Index', 1, 'x', -0.44 * hp);
        setFinger('Index', 2, 'x', -0.34 * hp);
        setFinger('Index', 3, 'x', -0.16 * hp);
        setFinger('Index', 1, 'y', (isLeft ? 1 : -1) * 0.16 * hp);
        setFinger('Middle', 1, 'x', -0.34 * hp);
        setFinger('Middle', 2, 'x', -0.24 * hp);
        setFinger('Middle', 1, 'y', (isLeft ? 1 : -1) * 0.09 * hp);
        setFinger('Ring', 1, 'x', -0.26 * hp);
        setFinger('Pinky', 1, 'x', -0.22 * hp);
      }
      if (!kind || w <= 0) return;
      // ★ 物理错峰：手本体在 delay=0.17 到位，手指作为远端依次跟随。
      //   w 重绑定为手本体权重，switch 内腕部与手指动作统一随之错峰；骨骼/网格不变。
      var MPH = (typeof window !== 'undefined') && window.MotionPhysics;
      var hasProgH = (prog != null) && !!MPH;
      if (hasProgH) {
        var specH = MPH.specOf(kind);
        w = MPH.bone(prog, specH, 0.17);
        gestureCtx = {
          MP: MPH, prog: prog, spec: specH, w: w,
          pinch: (kind === 'look' || kind === 'compare' || kind === 'peek' || kind === 'deal'),
        };
      }
      switch (kind) {
        case 'look': case 'compare':
          // ★ 捏牌（2026-12-05 按真实夹持角度重算）
          //   拿一张牌时真人手的角度关系是：拇指内收压住牌沿，食指 MCP≈40°、PIP≈45°、DIP≈25°,
          //   也就是「指根弯得比末节多、中节最弯、指尖只是轻压」——三者构成一个包住牌的弧，
          //   而不是三节均匀地一同弯曲。
          //   旧值 Index 0.44/0.34/0.16 是"指根最弯、越往指尖越直"，指尖会翘起来离开牌面。
          //   另补 y 轴：食指与中指内收到拇指方向，真捏牌时手指是聚拢的、不是张开的。
          setFinger('Thumb', 1, 'x', -0.30 * w);
          setFinger('Thumb', 2, 'x', -0.42 * w);
          setFinger('Thumb', 3, 'x', -0.26 * w);
          setFinger('Index', 1, 'x', -0.52 * w);   // MCP 40°
          setFinger('Index', 2, 'x', -0.62 * w);   // PIP 45°（整根手指弯得最多的一节）
          setFinger('Index', 3, 'x', -0.30 * w);   // DIP 25°
          setFinger('Index', 1, 'y', (isLeft ? 1 : -1) * 0.16 * w);   // 向拇指侧内收
          setFinger('Middle', 1, 'x', -0.34 * w);
          setFinger('Middle', 2, 'x', -0.30 * w);
          setFinger('Middle', 1, 'y', (isLeft ? 1 : -1) * 0.09 * w);
          setFinger('Ring', 1, 'x', -0.24 * w);
          setFinger('Pinky', 1, 'x', -0.18 * w);
          wrist.rotation.x = wristInit.x - 0.32 * w;   // 翻腕亮牌
          // 腕部尺偏：真人翻腕看牌时手腕会同时向小指侧偏一点点，纯绕 x 轴转会显得僵
          wrist.rotation.z = wristInit.z + (isLeft ? 1 : -1) * 0.09 * w;
          break;
        case 'bet': case 'raise': case 'allin': case 'call':
          // ★ 筹码抓→推两段（与 scene3d.js 同步）：抓握时拇指+食指+中指第2节合拢捏筹码，
          //   推出时掌指关节反向张开把筹码送走。幅度分级 call<bet<raise<allin。
          (function () {
            var amp = { call: 0.62, bet: 0.82, raise: 1.05, allin: 1.18 }[kind] || 0.8;
            var push = 0;
            if (gestureCtx && gestureCtx.prog != null && gestureCtx.MP) {
              push = gestureCtx.MP.smoothstep(0.52, 0.80, gestureCtx.prog);
            }
            var grab = 1 - push;
            setFinger('Thumb', 1, 'x', -0.26 * grab * amp * w);
            setFinger('Thumb', 2, 'x', -0.34 * grab * amp * w);
            setFinger('Index', 1, 'x', -0.30 * grab * amp * w);
            setFinger('Index', 2, 'x', -0.40 * grab * amp * w);
            setFinger('Middle', 2, 'x', -0.36 * grab * amp * w);
            setFinger('Ring', 2, 'x', -0.28 * grab * amp * w);
            if (push > 0) {
              FINGERS.forEach(function (n) { setFinger(n, 1, 'x', 0.26 * push * amp * w); });
            }
          })();
          wrist.rotation.x = wristInit.x + 0.18 * w;
          break;
        case 'fold':
          // 五指张开松开牌、向外推离
          FINGERS.forEach(function (n) { setFinger(n, 1, 'x', 0.22 * w); });
          wrist.rotation.x = wristInit.x + 0.12 * w;
          break;
        case 'deal':
          // 捏牌后抛出：拇指食指夹住 + 腕部前送
          setFinger('Thumb', 2, 'x', -0.45 * w);
          setFinger('Index', 2, 'x', -0.55 * w);
          wrist.rotation.x = wristInit.x - 0.15 * w;
          break;
        case 'dance':
          // 张开五指随节拍摇摆
          FINGERS.forEach(function (n) { setFinger(n, 1, 'x', 0.30 * w); });
          wrist.rotation.z = wristInit.z + 0.25 * w;
          break;
        case 'win': case 'cheer':
          // 2026-11-21 庆祝：五指张开上举、拇指外展，与身体 win/cheer 挺身协调
          FINGERS.forEach(function (n) { setFinger(n, 1, 'x', 0.18 * w); setFinger(n, 2, 'x', 0.10 * w); });
          setFinger('Thumb', 1, 'z', 0.30 * w);
          wrist.rotation.x = wristInit.x - 0.20 * w;
          break;
        case 'stretch':
          // 2026-11-21 伸懒腰：五指充分张开伸展，与全身舒展协调
          FINGERS.forEach(function (n) { setFinger(n, 1, 'x', 0.26 * w); setFinger(n, 2, 'x', 0.12 * w); });
          setFinger('Thumb', 1, 'z', 0.35 * w);
          break;
        // ---- 筹码交互演示动作（代理手指语义与 scene3d 正式模型一一对应）----
        // 注意：本回退手骨架轴向与正式模型相反，故取负号。
        case 'chip_pinch':
          setFinger('Thumb', 2, 'x', -0.40 * w); setFinger('Thumb', 3, 'x', -0.24 * w);
          setFinger('Index', 2, 'x', -0.44 * w); setFinger('Index', 3, 'x', -0.20 * w);
          break;
        case 'chip_scoop':
          FINGERS.forEach(function (n) { setFinger(n, 1, 'x', -0.30 * w); setFinger(n, 2, 'x', -0.34 * w); });
          wrist.rotation.x = wristInit.x - 0.16 * w;   // 掌心微仰承托
          break;
        case 'chip_sweep':
          FINGERS.forEach(function (n) { setFinger(n, 1, 'x', -0.46 * w); setFinger(n, 2, 'x', -0.40 * w); setFinger(n, 3, 'x', -0.22 * w); });
          break;
        case 'chip_count':
          setFinger('Thumb', 2, 'x', -0.30 * w); setFinger('Index', 2, 'x', -0.38 * w); setFinger('Middle', 2, 'x', -0.22 * w);
          break;
        case 'chip_stack':
          setFinger('Thumb', 2, 'x', -0.32 * w); setFinger('Index', 2, 'x', -0.36 * w); setFinger('Middle', 2, 'x', -0.30 * w);
          break;
        case 'chip_collect':
          FINGERS.forEach(function (n) { setFinger(n, 1, 'x', -0.26 * w); setFinger(n, 2, 'x', -0.28 * w); });
          wrist.rotation.x = wristInit.x + 0.14 * w;
          break;
        default: break;
      }
    }

    return { group: group, mesh: mesh, bones: map, skeleton: skeleton,
      update: update, boneCount: bones.length };
  }

  window.RiggedHand = { create: create, FINGERS: FINGERS, sleeveFor: sleeveFor };
})();
