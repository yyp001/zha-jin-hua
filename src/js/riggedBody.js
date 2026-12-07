// 炸金花 —— RiggedBody v2：姿态感知自动绑骨 + 骨骼热权重蒙皮 + 双四元数蒙皮 + 全身动作引擎
//
// 背景：.rmesh 是「图生 3D」产出的静态单 mesh（0 bone / 0 skin / 0 animation）。
//       旧版按站立比例写死 19 根骨骼、按高度硬阈值分段刷权重，而模型实际是
//       「坐姿烘焙」后的几何（大腿水平前伸、小腿垂直），骨骼与几何对不上，
//       动作稍大就在肩/肘/髋撕裂，只能把动作幅度压到 0.1~0.3 rad，全身几乎不动。
//
// v2 引入的四项技术（全部运行时完成，不换模型、不改贴图、不依赖外部资源）：
//   1) Pose-Aware Auto-Rig：扫顶点云，按高度分层的横截面质心自动定位头/颈/胸/腰/髋，
//      用 z 前向聚类识别坐姿大腿并定位膝/踝；手臂用「身体后半侧」二次统计，避免被腿污染。
//   2) Bone-Heat Skinning：每根骨抽象成线段，顶点按到骨段的距离做 softmax 热权重，
//      叠加左右半身门控、头颈刚性保护、躯干/四肢软过渡，取代硬阈值分段。
//   3) Dual-Quaternion Skinning (DQS)：注入顶点着色器，用对偶四元数混合替代 LBS，
//      关节大角度扭转时保持体积，不再出现「糖果纸」塌陷；主材质/深度材质/距离材质同步注入。
//   4) PoseEngine：动作状态机（临界阻尼插值，动作切换不瞬跳）+ 全身关键帧姿态库
//      + CCD 逆运动学 + 呼吸/重心/视线程序化微动作。
//
// 对外 API 与 v1 完全兼容：B / COUNT / buildSkin / createSkeleton / applyPose / reset
// 新增：installDQS(mesh, material) / status() / solveCCD() / useDQS 开关
(function () {
  'use strict';
  var T = window.THREE;
  if (!T) { window.RiggedBody = null; return; }

  // ---- 骨骼索引（固定顺序，权重与骨架共用）----
  var B = {
    Hips: 0, Spine: 1, Chest: 2, Neck: 3, Head: 4,
    LShoulder: 5, LUpperArm: 6, LLowerArm: 7, LHand: 8,
    RShoulder: 9, RUpperArm: 10, RLowerArm: 11, RHand: 12,
    LUpperLeg: 13, LLowerLeg: 14, LFoot: 15,
    RUpperLeg: 16, RLowerLeg: 17, RFoot: 18,
  };
  var COUNT = 19;
  var NAMES = ['Hips', 'Spine', 'Chest', 'Neck', 'Head',
    'LShoulder', 'LUpperArm', 'LLowerArm', 'LHand',
    'RShoulder', 'RUpperArm', 'RLowerArm', 'RHand',
    'LUpperLeg', 'LLowerLeg', 'LFoot',
    'RUpperLeg', 'RLowerLeg', 'RFoot'];
  var PARENT = [-1, 0, 1, 2, 3, 2, 5, 6, 7, 2, 9, 10, 11, 0, 13, 14, 0, 16, 17];

  var useDQS = !window.__RIG_NO_DQS;   // 全局开关：控制台/诊断可一键退回 LBS
  var stats = { layouts: 0, skins: 0, dqs: 0, dqsFailed: 0, autoRigMs: 0 };
  var allRigs = [];                    // 调试/回归用：所有已创建的骨架实例

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function smooth(a, b, v) { var t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }

  // =====================================================================
  // 1) Pose-Aware Auto-Rig：从顶点几何自适应提取骨架
  // =====================================================================
  // 两遍扫描：第一遍取中轴/脚部（识别坐姿），第二遍只统计「身体后半侧」取手臂，
  // 避免坐姿水平前伸的大腿被误判成手臂。
  function extractLayout(geometry) {
    var t0 = (window.performance && performance.now) ? performance.now() : Date.now();
    geometry.computeBoundingBox();
    var box = geometry.boundingBox;
    var H = Math.max(1e-3, box.max.y - box.min.y);
    var W = Math.max(1e-3, Math.max(Math.abs(box.min.x), Math.abs(box.max.x)));
    var minY = box.min.y;
    var p = geometry.getAttribute('position');
    var n = p.count, NB = 48, i;

    function newBin() {
      return { all: { n: 0, sx: 0, sy: 0, sz: 0 },
        c: { n: 0, sx: 0, sy: 0, sz: 0 },
        l: { n: 0, sx: 0, sy: 0, sz: 0 },
        r: { n: 0, sx: 0, sy: 0, sz: 0 } };
    }
    var bins = new Array(NB);
    for (i = 0; i < NB; i++) bins[i] = newBin();

    function add(b, x, y, z, split) {
      var s = b.all; s.n++; s.sx += x; s.sy += y; s.sz += z;
      if (!split) return;
      var k = x > 0.30 * W ? 'l' : (x < -0.30 * W ? 'r' : 'c');
      var o = b[k]; o.n++; o.sx += x; o.sy += y; o.sz += z;
    }
    for (i = 0; i < n; i++) {
      var x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      var bi = clamp(Math.floor((y - minY) / H * NB), 0, NB - 1);
      add(bins[bi], x, y, z, true);
    }
    function cen(h0, h1, parts) {
      var s = { n: 0, sx: 0, sy: 0, sz: 0 }, q, bi, o;
      for (bi = clamp(Math.floor(h0 * NB), 0, NB - 1);
           bi <= clamp(Math.floor(h1 * NB), 0, NB - 1); bi++) {
        for (q = 0; q < parts.length; q++) {
          o = bins[bi][parts[q]];
          s.n += o.n; s.sx += o.sx; s.sy += o.sy; s.sz += o.sz;
        }
      }
      if (!s.n) return null;
      return [s.sx / s.n, s.sy / s.n, s.sz / s.n];
    }
    var ALL = ['all'], MID = ['c'], ARM_L = ['l'], ARM_R = ['r'];

    var head = cen(0.86, 1.00, ALL) || [0, minY + 0.94 * H, 0];
    var neck = cen(0.755, 0.83, MID) || [0, minY + 0.79 * H, 0];
    var chest = cen(0.60, 0.74, MID) || [0, minY + 0.67 * H, 0];
    var spine = cen(0.46, 0.60, MID) || [0, minY + 0.53 * H, 0];
    var hips = cen(0.32, 0.43, MID) || [0, minY + 0.37 * H, 0];
    var foot = cen(0.00, 0.055, ALL) || [0, minY + 0.02 * H, 0];

    // 坐姿特征：脚落在髋前方（大腿水平前伸 + 小腿垂下）
    var fwd = Math.max(0, (foot[2] - hips[2]) / H);
    var sitting = fwd > 0.025;
    var zMid = hips[2] + (foot[2] - hips[2]) * 0.52;

    // 腿轴横向位置：脚部左右两簇质心
    var fl = cen(0.00, 0.055, ARM_L), fr = cen(0.00, 0.055, ARM_R);
    var xLeg = ((fl ? Math.abs(fl[0]) : 0) + (fr ? Math.abs(fr[0]) : 0)) * 0.5;
    if (!(xLeg > 0.04 * W) || xLeg > 0.55 * W) xLeg = 0.17 * W;

    var kneeY = sitting ? hips[1] - 0.055 * H : minY + 0.275 * H;
    var kneeZ = sitting ? lerp(hips[2], foot[2], 0.86) : foot[2];
    var ankleY = minY + 0.018 * H;

    // 第二遍：只统计 z 在身体后半侧的左右外侧顶点 → 肩/肘/腕
    var ab = new Array(NB);
    for (i = 0; i < NB; i++) ab[i] = newBin();
    for (i = 0; i < n; i++) {
      var ax = p.getX(i), ay = p.getY(i), az = p.getZ(i);
      if (az > zMid + 0.03 * H) continue;          // 排除前伸的大腿
      if (Math.abs(ax) < 0.34 * W) continue;        // 只看外侧
      var bi2 = clamp(Math.floor((ay - minY) / H * NB), 0, NB - 1);
      add(ab[bi2], ax, ay, az, true);
    }
    function acen(h0, h1, parts) {
      var s = { n: 0, sx: 0, sy: 0, sz: 0 }, q, bi, o;
      for (bi = clamp(Math.floor(h0 * NB), 0, NB - 1);
           bi <= clamp(Math.floor(h1 * NB), 0, NB - 1); bi++) {
        for (q = 0; q < parts.length; q++) {
          o = ab[bi][parts[q]]; s.n += o.n; s.sx += o.sx; s.sy += o.sy; s.sz += o.sz;
        }
      }
      if (!s.n) return null;
      return [s.sx / s.n, s.sy / s.n, s.sz / s.n];
    }
    var shLraw = acen(0.63, 0.76, ARM_L), shRraw = acen(0.63, 0.76, ARM_R);
    var elLraw = acen(0.46, 0.62, ARM_L), elRraw = acen(0.46, 0.62, ARM_R);
    var wrLraw = acen(0.30, 0.46, ARM_L), wrRraw = acen(0.30, 0.46, ARM_R);
    function mirrorFallback(a, b, def) {
      if (a) return a;
      if (b) return [-b[0], b[1], b[2]];
      return def;
    }
    var shL = mirrorFallback(shLraw, shRraw, [0.36 * W, minY + 0.70 * H, hips[2]]);
    var shR = mirrorFallback(shRraw, shLraw, [-shL[0], shL[1], shL[2]]);
    var elL = mirrorFallback(elLraw, elRraw, [0.62 * W, minY + 0.54 * H, hips[2] + 0.05 * H]);
    var elR = mirrorFallback(elRraw, elLraw, [-elL[0], elL[1], elL[2]]);
    var wrL = mirrorFallback(wrLraw, wrRraw, [0.78 * W, minY + 0.38 * H, hips[2] + 0.10 * H]);
    var wrR = mirrorFallback(wrRraw, wrLraw, [-wrL[0], wrL[1], wrL[2]]);
    // 手被 clipBodyHands 裁掉了，腕点沿肘→腕方向外推一点作为手骨
    function extend(el, wr) {
      return [wr[0] + (wr[0] - el[0]) * 0.22, wr[1] + (wr[1] - el[1]) * 0.22,
        wr[2] + (wr[2] - el[2]) * 0.22];
    }
    var hdL = extend(elL, wrL), hdR = extend(elR, wrR);

    var joints = [
      hips, spine, chest, neck, head,
      shL, elL, wrL, hdL,
      shR, elR, wrR, hdR,
      [xLeg, hips[1], hips[2]], [xLeg, kneeY, kneeZ], [xLeg, ankleY, foot[2]],
      [-xLeg, hips[1], hips[2]], [-xLeg, kneeY, kneeZ], [-xLeg, ankleY, foot[2]],
    ];
    // 肩骨比上臂起点略靠内，形成肩→肘的真实过渡
    joints[B.LShoulder] = [lerp(chest[0], shL[0], 0.55), shL[1], shL[2]];
    joints[B.RShoulder] = [lerp(chest[0], shR[0], 0.55), shR[1], shR[2]];

    stats.layouts++;
    stats.autoRigMs += ((window.performance && performance.now) ? performance.now() : Date.now()) - t0;
    return { joints: joints, names: NAMES, parent: PARENT, box: box,
      H: H, W: W, minY: minY, sitting: sitting, forward: fwd,
      headH: (head[1] - minY) / H, hipH: (hips[1] - minY) / H,
      kneeZ: kneeZ, footZ: foot[2], hipZ: hips[2], xLeg: xLeg, zMid: zMid,
      version: 2 };
  }

  // =====================================================================
  // 2) Bone-Heat Skinning：骨段距离场 + 软门控 + top4 归一化
  // =====================================================================
  function buildSegments(L) {
    var J = L.joints, H = L.H;
    var sigma = [0.20, 0.18, 0.18, 0.10, 0.14,
      0.10, 0.10, 0.09, 0.08,
      0.10, 0.10, 0.09, 0.08,
      0.13, 0.12, 0.10,
      0.13, 0.12, 0.10];
    var group = ['torso', 'torso', 'torso', 'torso', 'head',
      'armL', 'armL', 'armL', 'armL',
      'armR', 'armR', 'armR', 'armR',
      'legL', 'legL', 'legL',
      'legR', 'legR', 'legR'];
    var segs = [];
    for (var i = 0; i < COUNT; i++) {
      var a = J[i], b = null;
      for (var c = 0; c < COUNT; c++) if (PARENT[c] === i) { b = J[c]; break; }
      if (!b) {
        var pa = J[PARENT[i]] || a;
        b = [a[0] + (a[0] - pa[0]) * 0.8, a[1] + (a[1] - pa[1]) * 0.8,
          a[2] + (a[2] - pa[2]) * 0.8];
      }
      segs.push({ a: a, b: b, sigma: sigma[i] * H, group: group[i] });
    }
    return segs;
  }

  function distToSeg(px, py, pz, s) {
    var ax = s.a[0], ay = s.a[1], az = s.a[2];
    var bx = s.b[0] - ax, by = s.b[1] - ay, bz = s.b[2] - az;
    var lx = px - ax, ly = py - ay, lz = pz - az;
    var denom = bx * bx + by * by + bz * bz;
    var t = denom > 1e-9 ? (lx * bx + ly * by + lz * bz) / denom : 0;
    t = clamp(t, 0, 1);
    var dx = lx - t * bx, dy = ly - t * by, dz = lz - t * bz;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  function buildSkin(geometry) {
    if (geometry.getAttribute('skinIndex') && geometry.userData.rigLayout &&
        geometry.userData.rigLayout.version === 2) return geometry;
    var L = geometry.userData.rigLayout && geometry.userData.rigLayout.version === 2
      ? geometry.userData.rigLayout : extractLayout(geometry);
    geometry.userData.rigLayout = L;
    geometry.userData.skinning = 'bone-heat-v2';

    var p = geometry.getAttribute('position');
    var n = p.count, H = L.H, W = L.W, minY = L.minY;
    var segs = buildSegments(L);
    var si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
    var scores = new Float64Array(COUNT);
    var best = new Int32Array(4), bestVal = new Float64Array(4);
    var headH = L.headH, neckH = (L.joints[B.Neck][1] - minY) / H;

    for (var i = 0; i < n; i++) {
      var px = p.getX(i), py = p.getY(i), pz = p.getZ(i);
      var h = clamp((py - minY) / H, 0, 1);
      var ax = Math.abs(px) / W;
      var sign = px >= 0 ? 1 : -1;

      // ---- 全连续软门控（v2.1）----
      // 关键：不能有任何 if/else 硬阈值分段。旧版在 h=0.30/0.46 处门控跳变，
      // 相邻顶点被分给旋转差异极大的骨骼，大动作时三角形被拉翻 → 腰胯出现破面。
      // 现在四类权重全部由 smoothstep 连续过渡，并用 z 前向度区分「坐姿大腿」与「垂在身侧的手臂」。
      var headGate = smooth(headH - 0.085, headH - 0.015, h);   // 头颈刚性（连续）
      var frontW = smooth(-0.02, 0.09, (pz - L.zMid) / H);       // 处于身体前伸区（大腿/小腿）
      var legW = 1 - smooth(0.30, 0.50, h);
      var armW = smooth(0.30, 0.52, ax) * smooth(0.26, 0.48, h);
      armW *= 1 - 0.88 * frontW;                 // 前伸区几乎不可能是手臂
      legW *= 0.32 + 0.68 * frontW;              // 前伸区优先判给腿
      legW *= 1 - 0.45 * smooth(0.52, 0.85, ax); // 极外侧更像袖口而非腿
      var torsoW = clamp(1 - 0.88 * legW - 0.62 * armW, 0.05, 1);
      var sideL = sign > 0 ? 1 : 0.035, sideR = sign < 0 ? 1 : 0.035;
      var keep = 1 - headGate;                   // 头部区域压掉所有非头骨

      for (var s = 0; s < COUNT; s++) {
        var gr = segs[s].group, gate;
        if (gr === 'head') gate = 0.02 + 7.0 * headGate;
        else if (gr === 'torso') gate = keep * torsoW * (s === B.Hips ? 1.0 : 1.0);
        else if (gr === 'armL') gate = keep * armW * sideL;
        else if (gr === 'armR') gate = keep * armW * sideR;
        else if (gr === 'legL') gate = keep * legW * sideL;
        else gate = keep * legW * sideR;
        if (gate < 0.008) { scores[s] = 0; continue; }
        var d = distToSeg(px, py, pz, segs[s]);
        var q = d / segs[s].sigma;
        scores[s] = gate * Math.exp(-2.1 * q * q);
      }
      // top4 + 归一化
      for (var m = 0; m < 4; m++) { best[m] = 0; bestVal[m] = -1; }
      for (s = 0; s < COUNT; s++) {
        var v = scores[s];
        if (v <= bestVal[3]) continue;
        var pos = 3;
        while (pos > 0 && v > bestVal[pos - 1]) {
          bestVal[pos] = bestVal[pos - 1]; best[pos] = best[pos - 1]; pos--;
        }
        bestVal[pos] = v; best[pos] = s;
      }
      var o2 = i * 4, sum = 0;
      for (m = 0; m < 4; m++) sum += Math.max(0, bestVal[m]);
      if (sum < 1e-9) {
        si[o2] = B.Hips; si[o2 + 1] = 0; si[o2 + 2] = 0; si[o2 + 3] = 0;
        sw[o2] = 1; sw[o2 + 1] = 0; sw[o2 + 2] = 0; sw[o2 + 3] = 0;
      } else {
        for (m = 0; m < 4; m++) { si[o2 + m] = best[m]; sw[o2 + m] = Math.max(0, bestVal[m]) / sum; }
      }
    }
    if (geometry.getAttribute('skinIndex')) geometry.deleteAttribute('skinIndex');
    if (geometry.getAttribute('skinWeight')) geometry.deleteAttribute('skinWeight');
    geometry.setAttribute('skinIndex', new T.Uint16BufferAttribute(si, 4));
    geometry.setAttribute('skinWeight', new T.Float32BufferAttribute(sw, 4));
    stats.skins++;
    return geometry;
  }

  // =====================================================================
  // 3) 骨架构建（每实例独立；几何/材质共享，零额外显存）
  // =====================================================================
  function createSkeleton(geoOrBox) {
    var L = (geoOrBox && geoOrBox.userData && geoOrBox.userData.rigLayout) || null;
    if (!L) {
      // 兼容 v1 调用方式（传 boundingBox）：按坐姿比例构造近似布局
      var box = geoOrBox;
      var H = Math.max(1e-3, box.max.y - box.min.y);
      var W = Math.max(1e-3, Math.max(Math.abs(box.min.x), Math.abs(box.max.x)));
      var y = function (k) { return box.min.y + k * H; };
      L = { joints: [
        [0, y(0.37), 0], [0, y(0.50), 0], [0, y(0.67), 0], [0, y(0.79), 0], [0, y(0.93), 0],
        [0.30 * W, y(0.70), 0], [0.62 * W, y(0.58), 0], [0.76 * W, y(0.44), 0], [0.82 * W, y(0.36), 0],
        [-0.30 * W, y(0.70), 0], [-0.62 * W, y(0.58), 0], [-0.76 * W, y(0.44), 0], [-0.82 * W, y(0.36), 0],
        [0.17 * W, y(0.35), 0], [0.17 * W, y(0.34), 0.20 * H], [0.17 * W, y(0.02), 0.20 * H],
        [-0.17 * W, y(0.35), 0], [-0.17 * W, y(0.34), 0.20 * H], [-0.17 * W, y(0.02), 0.20 * H],
      ], names: NAMES, parent: PARENT, version: 1, rootInitPos: null };
    }
    // ---- 解剖学轴对齐（v2.1）----
    // 旧版所有骨骼 quaternion 都是单位阵，局部 X/Y/Z 与世界轴同向；而骨段本身是斜的，
    // 于是「绕 X 前摆」实际变成把胳膊甩向身后/侧面（bet 截图里伸出的两根管子）。
    // 这里让每根骨的局部 +Y 对齐「自身关节 → 子关节」，局部 +X 落在水平横向：
    //   绕局部 X = 屈/伸（前后），绕局部 Z = 侧摆，绕局部 Y = 沿肢体轴扭转。
    // bind pose 仍是原始几何：Skeleton.calculateInverses() 会把对齐四元数计入 boneInverses，
    // 静止时 boneMat 仍为单位阵，顶点零位移。
    var J = L.joints, FWD = new T.Vector3(0, 0, 1), UP = new T.Vector3(0, 1, 0);
    var desired = [];
    for (var ai = 0; ai < COUNT; ai++) {
      var childIdx = -1;
      for (var ac = 0; ac < COUNT; ac++) if (PARENT[ac] === ai) { childIdx = ac; break; }
      var ja = J[ai], jb = childIdx >= 0 ? J[childIdx] : J[PARENT[ai]] || ja;
      var dir = new T.Vector3(jb[0] - ja[0], jb[1] - ja[1], jb[2] - ja[2]);
      if (childIdx < 0) dir.negate();       // 末端骨沿「父→自身」延伸方向
      if (dir.lengthSq() < 1e-10) dir.set(0, 1, 0);
      dir.normalize();
      var ref = Math.abs(dir.dot(FWD)) > 0.90 ? UP : FWD;
      var xAxis = new T.Vector3().crossVectors(ref, dir);
      if (xAxis.lengthSq() < 1e-8) xAxis.set(1, 0, 0); else xAxis.normalize();
      var zAxis = new T.Vector3().crossVectors(xAxis, dir).normalize();
      desired[ai] = new T.Quaternion().setFromRotationMatrix(
        new T.Matrix4().makeBasis(xAxis, dir, zAxis));
    }
    var bones = NAMES.map(function (name) { var b = new T.Bone(); b.name = name; return b; });
    PARENT.forEach(function (pi, i) {
      var parentQ = pi >= 0 ? desired[pi] : new T.Quaternion();
      var invParent = parentQ.clone().invert();
      bones[i].quaternion.copy(invParent.clone().multiply(desired[i]));
      if (pi >= 0) {
        var a = J[pi], c = J[i];
        var d = new T.Vector3(c[0] - a[0], c[1] - a[1], c[2] - a[2]).applyQuaternion(invParent);
        bones[i].position.copy(d);
        bones[pi].add(bones[i]);
      } else {
        bones[i].position.set(J[i][0], J[i][1], J[i][2]);
      }
    });
    var skeleton = new T.Skeleton(bones);
    var map = {};
    NAMES.forEach(function (nm, i) { map[nm] = bones[i]; });
    var rig = {
      root: bones[B.Hips], bones: bones, skeleton: skeleton, map: map, layout: L,
      initQ: bones.map(function (b) { return b.quaternion.clone(); }),
      init: bones.map(function (b) { return { x: b.rotation.x, y: b.rotation.y, z: b.rotation.z }; }),
      rootInitPos: bones[B.Hips].position.clone(),
      _pose: null,
    };
    allRigs.push(rig);
    return rig;
  }

  // =====================================================================
  // 4) Dual-Quaternion Skinning：注入顶点着色器（主材质 + 阴影深度/距离材质）
  // =====================================================================
  var DQS_FUNCS = [
    'vec4 dqQuat( mat4 m ) {',
    '  float tr = m[0][0] + m[1][1] + m[2][2];',
    '  vec4 q;',
    '  if ( tr > 0.0 ) {',
    '    float S = sqrt( tr + 1.0 ) * 2.0;',
    '    q = vec4( ( m[1][2] - m[2][1] ) / S, ( m[2][0] - m[0][2] ) / S,',
    '              ( m[0][1] - m[1][0] ) / S, 0.25 * S );',
    '  } else if ( m[0][0] > m[1][1] && m[0][0] > m[2][2] ) {',
    '    float S = sqrt( 1.0 + m[0][0] - m[1][1] - m[2][2] ) * 2.0;',
    '    q = vec4( 0.25 * S, ( m[0][1] + m[1][0] ) / S, ( m[0][2] + m[2][0] ) / S,',
    '              ( m[1][2] - m[2][1] ) / S );',
    '  } else if ( m[1][1] > m[2][2] ) {',
    '    float S = sqrt( 1.0 + m[1][1] - m[0][0] - m[2][2] ) * 2.0;',
    '    q = vec4( ( m[0][1] + m[1][0] ) / S, 0.25 * S, ( m[1][2] + m[2][1] ) / S,',
    '              ( m[2][0] - m[0][2] ) / S );',
    '  } else {',
    '    float S = sqrt( 1.0 + m[2][2] - m[0][0] - m[1][1] ) * 2.0;',
    '    q = vec4( ( m[0][2] + m[2][0] ) / S, ( m[1][2] + m[2][1] ) / S, 0.25 * S,',
    '              ( m[0][1] - m[1][0] ) / S );',
    '  }',
    '  return q / max( length( q ), 1e-6 );',
    '}',
    'vec4 dqMul( vec4 a, vec4 b ) {',
    '  return vec4( a.w * b.xyz + b.w * a.xyz + cross( a.xyz, b.xyz ),',
    '              a.w * b.w - dot( a.xyz, b.xyz ) );',
    '}',
    'vec4 dqDual( mat4 m, vec4 q ) {',
    '  return 0.5 * dqMul( vec4( m[3].xyz, 0.0 ), q );',
    '}',
    'vec3 dqRotate( vec4 q, vec3 v ) {',
    '  return v + 2.0 * cross( q.xyz, cross( q.xyz, v ) + q.w * v );',
    '}',
  ].join('\n');

  // 混合在 main 开头（skinbase_vertex 之后）算一次，位置与法线共用
  var DQS_BLEND = [
    '#ifdef USE_SKINNING',
    '  vec4 dqX = dqQuat( boneMatX ), dqY = dqQuat( boneMatY );',
    '  vec4 dqZ = dqQuat( boneMatZ ), dqW = dqQuat( boneMatW );',
    '  float sgnY = dot( dqX, dqY ) < 0.0 ? -1.0 : 1.0;',
    '  float sgnZ = dot( dqX, dqZ ) < 0.0 ? -1.0 : 1.0;',
    '  float sgnW = dot( dqX, dqW ) < 0.0 ? -1.0 : 1.0;',
    '  vec4 dqR = skinWeight.x * dqX + skinWeight.y * dqY * sgnY',
    '           + skinWeight.z * dqZ * sgnZ + skinWeight.w * dqW * sgnW;',
    '  vec4 dqE = skinWeight.x * dqDual( boneMatX, dqX )',
    '           + skinWeight.y * dqDual( boneMatY, dqY ) * sgnY',
    '           + skinWeight.z * dqDual( boneMatZ, dqZ ) * sgnZ',
    '           + skinWeight.w * dqDual( boneMatW, dqW ) * sgnW;',
    '  float dqLen = max( length( dqR ), 1e-6 );',
    '  dqR /= dqLen; dqE /= dqLen;',
    '  dqE -= dqR * dot( dqR, dqE );',
    '#endif',
  ].join('\n');

  var DQS_POS = [
    '#ifdef USE_SKINNING',
    '  vec4 skinVertex = bindMatrix * vec4( transformed, 1.0 );',
    '  vec3 dqSkinned = dqRotate( dqR, skinVertex.xyz )',
    '    + 2.0 * ( dqR.w * dqE.xyz - dqE.w * dqR.xyz + cross( dqR.xyz, dqE.xyz ) );',
    '  transformed = ( bindMatrixInverse * vec4( dqSkinned, 1.0 ) ).xyz;',
    '#endif',
  ].join('\n');

  var DQS_NRM = [
    '#ifdef USE_SKINNING',
    '  vec3 dqNormalBind = mat3( bindMatrix ) * objectNormal;',
    '  objectNormal = mat3( bindMatrixInverse ) * dqRotate( dqR, dqNormalBind );',
    '  #ifdef USE_TANGENT',
    '    vec3 dqTangentBind = mat3( bindMatrix ) * objectTangent;',
    '    objectTangent = mat3( bindMatrixInverse ) * dqRotate( dqR, dqTangentBind );',
    '  #endif',
    '#endif',
  ].join('\n');

  function injectDQS(shader) {
    if (!shader || !shader.vertexShader) return false;
    var v = shader.vertexShader, before = v;
    if (v.indexOf('#include <skinning_pars_vertex>') >= 0) {
      v = v.replace('#include <skinning_pars_vertex>',
        '#include <skinning_pars_vertex>\n' + DQS_FUNCS);
      v = v.replace('#include <skinbase_vertex>',
        '#include <skinbase_vertex>\n' + DQS_BLEND);
      v = v.replace('#include <skinning_vertex>', DQS_POS);
      v = v.replace('#include <skinnormal_vertex>', DQS_NRM);
    }
    shader.vertexShader = v;
    return v !== before;
  }

  function patchMaterial(mat) {
    if (!mat || mat.userData.__dqsPatched) return;
    mat.userData.__dqsPatched = true;
    var prevCompile = mat.onBeforeCompile;
    var prevKey = mat.customProgramCacheKey;
    mat.onBeforeCompile = function (shader, renderer) {
      if (prevCompile) prevCompile.call(this, shader, renderer);  // 保留 Fresnel 边缘光注入
      injectDQS(shader);
    };
    mat.customProgramCacheKey = function () {
      return (prevKey ? prevKey.call(this) : '') + '|dqs2';
    };
    mat.needsUpdate = true;
  }

  function installDQS(mesh, material) {
    if (!useDQS || !mesh || !material) return false;
    try {
      patchMaterial(material);
      var depth = new T.MeshDepthMaterial({ depthPacking: T.RGBADepthPacking });
      patchMaterial(depth);
      mesh.customDepthMaterial = depth;
      var dist = new T.MeshDistanceMaterial();
      patchMaterial(dist);
      mesh.customDistanceMaterial = dist;
      stats.dqs++;
      return true;
    } catch (e) {
      stats.dqsFailed++;
      useDQS = false;      // 任一环节异常则整体退回 LBS，保证不黑屏
      return false;
    }
  }

  // =====================================================================
  // 5) PoseEngine：状态机 + 全身姿态库 + CCD 注视 IK + 程序化微动作
  // =====================================================================
  var state = new WeakMap();

  function poseState(rig) {
    var s = state.get(rig);
    if (!s) { s = { cur: new Float32Array(COUNT * 3), lastT: -1 }; state.set(rig, s); }
    return s;
  }

  function targetPose(kind, w, t, opts, rig) {
    var a = new Float32Array(COUNT * 3);
    var X = 0, Y = 1, Z = 2;
    // ★ 物理级骨骼错峰：w 已是物理包络（scene3d 传入），这里按骨骼分组做时间错峰——
    //   躯干先启动、上臂→前臂→手依次跟随、头略滞后，消除全身同步的提线木偶感。
    //   qm() 用于 idle 微动（不参与错峰，避免呼吸被动作权重缩放）。
    var MPs = (typeof window !== 'undefined') && window.MotionPhysics;
    var prog = opts && opts.prog;
    var hasProg = (prog != null) && !!MPs && !!w;
    var spec = hasProg ? MPs.specOf(kind) : null;
    function boneDelay(name) {
      if (/Hand$/.test(name)) return 0.17;
      if (/LowerArm$|LowerLeg$/.test(name)) return 0.11;
      if (/UpperArm$|UpperLeg$|Head/.test(name)) return 0.06;
      if (/Shoulder$/.test(name) || name === 'Neck' || name === 'Chest') return 0.03;
      return 0;
    }
    function q(name, axis, v) {
      var idx = B[name]; if (idx == null) return;
      var vv = v;
      if (hasProg) {
        var wd = MPs.bone(prog, spec, boneDelay(name));
        vv = v * (wd / w);          // v 已含 w，等比换为该骨骼自己的错峰权重
      }
      a[idx * 3 + axis] += vv;
    }
    function qm(name, axis, v) { var idx = B[name]; if (idx != null) a[idx * 3 + axis] += v; }

    // ---- 程序化微动作：呼吸 / 重心 / 视线 / 头部惯性 / 肩部随动 ----
    // 用 MotionPhysics.breath 的多频互质呼吸替代单一 sin，摆脱"蜡像感"与周期重复。
    var br = MPs ? MPs.breath(t, (opts && opts.seed) || 0) : null;
    var breath = br ? (br.chest / 0.010) : Math.sin(t * 1.05);
    var sway = br ? (br.sway / 0.004) : Math.sin(t * 0.43);
    var gaze = br ? (br.headY / 0.016) : Math.sin(t * 0.31);
    var breath2 = Math.sin(t * 1.05 + 0.6);           // 肩部呼吸相位略滞后，更自然
    qm('Chest', X, breath * 0.020);
    qm('Spine', X, -breath * 0.010);
    qm('Hips', Z, sway * 0.006);
    qm('Head', Y, gaze * 0.026);
    qm('Head', Z, -sway * 0.010);
    qm('Neck', X, breath * 0.006);
    qm('LShoulder', X, breath2 * 0.010); qm('RShoulder', X, breath2 * 0.010);
    qm('LUpperArm', Z, sway * 0.006); qm('RUpperArm', Z, -sway * 0.006);

    if (!kind) return a;
    var K = kind;

    switch (K) {
      // 轴对齐后：绕局部 X「负=前屈 / 正=后仰」，绕局部 Y = 水平转头，绕局部 Z = 侧倾。
      // 手臂只做小幅随动：桌前的手—牌—筹码交互由 RiggedHand + 前臂连杆负责，
      // 若把本体手臂大幅甩出去，会与代理前臂叠成「第三只手」（旧版 bet 截图教训）。
      case 'look': case 'peek':                    // 低头看牌：颈→胸→腰链式前屈
        q('Head', X, -0.30 * w); q('Neck', X, -0.14 * w);
        q('Chest', X, -0.14 * w); q('Spine', X, -0.06 * w); q('Hips', X, -0.02 * w);
        q('LShoulder', X, -0.05 * w); q('RShoulder', X, -0.05 * w);
        q('LUpperArm', X, -0.12 * w); q('RUpperArm', X, -0.12 * w);
        q('LLowerArm', X, -0.10 * w); q('RLowerArm', X, -0.10 * w);
        q('LHand', X, -0.06 * w); q('RHand', X, -0.06 * w);
        break;
      case 'bet': case 'raise': case 'call': case 'allin':  // 前倾推注：全身重心前移
        q('Hips', X, -0.035 * w); q('Spine', X, -0.075 * w);
        q('Chest', X, -0.17 * w); q('Neck', X, 0.04 * w); q('Head', X, 0.09 * w);
        q('LShoulder', X, -0.06 * w); q('RShoulder', X, -0.06 * w);
        q('LUpperArm', X, -0.16 * w); q('RUpperArm', X, -0.16 * w);
        q('LLowerArm', X, -0.12 * w); q('RLowerArm', X, -0.12 * w);
        q('LHand', X, 0.08 * w); q('RHand', X, 0.08 * w);
        q('LUpperLeg', X, 0.04 * w); q('RUpperLeg', X, 0.04 * w);
        break;
      case 'compare':                             // 转头对峙 + 单臂亮牌
        q('Head', Y, 0.38 * w); q('Neck', Y, 0.12 * w);
        q('Chest', Y, 0.10 * w); q('Chest', X, -0.08 * w);
        q('RUpperArm', X, -0.18 * w); q('RLowerArm', X, -0.12 * w);
        q('RHand', Z, 0.12 * w);
        q('LUpperArm', X, -0.06 * w);
        break;
      case 'fold':                                // 后仰摊手 + 头轻摇
        q('Chest', X, 0.14 * w); q('Spine', X, 0.06 * w);
        q('Head', Y, -0.10 * w); q('Head', X, -0.06 * w);
        q('LUpperArm', Z, -0.08 * w); q('RUpperArm', Z, 0.08 * w);
        q('LUpperArm', X, 0.08 * w); q('RUpperArm', X, 0.08 * w);
        q('LLowerArm', X, 0.06 * w); q('RLowerArm', X, 0.06 * w);
        break;
      case 'deal':                                // 发牌：双臂前送
        q('Chest', X, -0.06 * w);
        q('LUpperArm', X, -0.18 * w); q('RUpperArm', X, -0.18 * w);
        q('LLowerArm', X, -0.10 * w); q('RLowerArm', X, -0.10 * w);
        break;
      case 'win': case 'cheer':                   // 庆祝：挺身 + 双臂上举 + 头抬
        q('Spine', X, 0.10 * w); q('Chest', X, 0.12 * w);
        q('Head', X, 0.14 * w);
        q('LUpperArm', Z, -0.55 * w); q('RUpperArm', Z, 0.55 * w);
        q('LLowerArm', Z, -0.22 * w); q('RLowerArm', Z, 0.22 * w);
        q('LHand', Z, -0.14 * w); q('RHand', Z, 0.14 * w);
        q('LUpperLeg', X, 0.06 * w); q('RUpperLeg', X, 0.06 * w);
        break;
      case 'stretch':                             // 伸懒腰：全身舒展（验证全身骨骼）
        q('Hips', X, 0.05 * w); q('Spine', X, 0.18 * w); q('Chest', X, 0.20 * w);
        q('Neck', X, 0.14 * w); q('Head', X, 0.20 * w);
        q('LUpperArm', Z, -0.62 * w); q('RUpperArm', Z, 0.62 * w);
        q('LLowerArm', Z, -0.18 * w); q('RLowerArm', Z, 0.18 * w);
        q('LUpperLeg', X, -0.06 * w); q('RUpperLeg', X, -0.06 * w);
        q('LLowerLeg', X, 0.10 * w); q('RLowerLeg', X, 0.10 * w);
        break;
      case 'dance':
        return dancePose(w, t, opts, a, q, X, Y, Z);
      // 筹码交互演示动作：身体轻微前倾配合手部，幅度按风格分级
      case 'chip_pinch': case 'chip_count': case 'chip_stack':
        q('Chest', X, -0.05 * w); q('Head', X, -0.08 * w);
        q('RUpperArm', X, -0.14 * w); q('RLowerArm', X, -0.10 * w);
        break;
      case 'chip_scoop': case 'chip_collect':
        q('Chest', X, -0.08 * w); q('Head', X, -0.10 * w);
        q('LUpperArm', X, -0.16 * w); q('RUpperArm', X, -0.16 * w);
        q('LLowerArm', X, -0.12 * w); q('RLowerArm', X, -0.12 * w);
        break;
      case 'chip_sweep':
        q('Chest', X, -0.12 * w); q('Spine', X, -0.05 * w); q('Head', X, -0.06 * w);
        q('LUpperArm', Z, -0.34 * w); q('RUpperArm', Z, 0.34 * w);
        q('LUpperArm', X, -0.20 * w); q('RUpperArm', X, -0.20 * w);
        q('LLowerArm', X, -0.14 * w); q('RLowerArm', X, -0.14 * w);
        break;
      default: break;
    }

    // ★ v2.2 手臂「向内弯曲」幅度统一增强（大臂 / 小臂前屈）--------------------
    // 局部 X 轴：负 = 前屈 / 内弯（手朝桌心、朝身体正面收拢），正 = 后仰。
    // 原各动作只给大臂 / 小臂 0.10~0.18 rad 随动量（6~10°），视觉上手臂几乎不动、很僵。
    // 这里统一放大到 0.28~0.45 rad（16~26°），手肘内弯肉眼可见；
    // 远低于约 90° 的破面阈值（见 scene3d.js syncArmsToRig 注释），不引入蒙皮撕裂。
    // 只放大前屈（X<0），后仰（fold 摊手）与 Z 轴侧摆举臂（win/stretch/dance）保持原样。
    // dance 分支已在上方提前 return，其手臂本就是 Z 轴大幅摆动，不在此列。
    // 代理手每帧贴腕骨、前臂连杆从袖口接出（hideLinks 机制），手臂摆动时关节依旧连贯。
    // 想再调幅度只改这一个数即可（1.0 = 回到原始随动量）。
    var ARM_INWARD_GAIN = 2.4;
    var ARM_BEND = [B.LUpperArm, B.RUpperArm, B.LLowerArm, B.RLowerArm];
    for (var abi = 0; abi < ARM_BEND.length; abi++) {
      var abx = ARM_BEND[abi] * 3 + X;
      if (a[abx] < 0) a[abx] *= ARM_INWARD_GAIN;   // 仅前屈（内弯）放大，后仰不动
    }

    // ---- 注视修正：动作时头颈朝桌心/对手方向微调，「眼睛跟着手走」----
    if (K === 'look' || K === 'peek' || K === 'bet' || K === 'raise' ||
        K === 'call' || K === 'allin' || K === 'compare') {
      var lookYaw = (K === 'compare' ? 0.16 : 0.0) * w;
      q('Neck', Y, lookYaw * 0.35); q('Head', Y, lookYaw * 0.65);
    }
    void rig;
    return a;
  }

  // 舞蹈（v2.1）：旧版所有角色共用同一个全局 t、纯同相正弦，看起来像一排机器人。
  // 现在每角色有自己的相位 seed，并按「髋 → 腰 → 胸 → 头」递增延迟形成脊柱波浪；
  // 双臂左右反相且再错开相位，双腿交替踏步，重心起伏由 scene3d 的 actionRoot 叠加。
  function dancePose(w, t, opts, a, q, X, Y, Z) {
    var speed = (opts && opts.speed) || 1;
    var rise = clamp((opts && opts.rise != null) ? opts.rise : 1, 0, 1);
    var seed = (opts && opts.seed) || 0;                    // 每角色错拍，杜绝整齐划一
    var env = (opts && opts.env != null) ? opts.env : w;   // 渐入/渐出包络
    var ph = (t + seed) * 4.2 * speed;
    var E = rise * clamp(env, 0, 1);
    var half = Math.abs(Math.sin(ph * 0.5));

    // 幅度必须克制：几何式热权重在肩/髋交界仍会把少量躯干、腿部顶点算给肢骨，
    // 多节段同时大角度复合旋转会拧出破面（实测 0.19rad 胸 + 0.17rad 髋已会撕裂）。
    // 自然感靠「错拍 + 波浪相位 + 重心弹跳」营造，而不是靠加大关节角度。
    // 脊柱波浪：相邻节段相位差 0.4~0.5 rad，形成从髋部往上传导的摆动
    q('Hips', Z, Math.sin(ph) * 0.075 * E);
    q('Hips', Y, Math.sin(ph * 2 - 0.2) * 0.060 * E);
    q('Spine', Z, Math.sin(ph - 0.45) * 0.060 * E);
    q('Chest', Z, Math.sin(ph - 0.85) * 0.085 * E);
    q('Chest', X, (-0.03 + half * 0.055) * E);
    q('Neck', X, Math.sin(ph - 1.2) * 0.040 * E);
    q('Head', X, Math.sin(ph * 2 - 1.35) * 0.140 * E);   // 头颈刚性保护，可稍大
    q('Head', Z, -Math.sin(ph - 1.5) * 0.140 * E);

    // 双臂：左右反相 + 1.9 rad 相位差，肘腕再叠一层快拍，不再是整齐的「同时举同时放」
    // 手臂骨权重最干净，可比躯干放开一些，让挥舞看得见
    var aL = Math.sin(ph - 0.6), aR = Math.sin(ph - 0.6 + 1.9);
    q('LUpperArm', Z, (-0.58 + aL * 0.36) * E);
    q('RUpperArm', Z, (0.58 + aR * 0.36) * E);
    q('LLowerArm', Z, (-0.22 + Math.sin(ph * 2 - 0.9) * 0.20) * E);
    q('RLowerArm', Z, (0.22 + Math.sin(ph * 2 - 0.9 + 1.9) * 0.20) * E);
    q('LHand', Z, -Math.sin(ph * 2 - 1.1) * 0.20 * E);
    q('RHand', Z, Math.sin(ph * 2 - 1.1 + 1.9) * 0.20 * E);

    // 腿：交替踏步（站起姿态由 rise 控制，与上半身包络分开）
    q('LUpperLeg', X, (-0.42 + Math.sin(ph) * 0.15) * rise);
    q('RUpperLeg', X, (-0.42 + Math.sin(ph + Math.PI) * 0.15) * rise);
    q('LLowerLeg', X, (0.30 + Math.max(0, Math.sin(ph)) * 0.17) * rise);
    q('RLowerLeg', X, (0.30 + Math.max(0, Math.sin(ph + Math.PI)) * 0.17) * rise);
    q('LFoot', X, 0.12 * rise); q('RFoot', X, 0.12 * rise);
    void X; void Y; void Z;
    return a;
  }

  var _euler = new T.Euler(), _deltaQ = new T.Quaternion();

  function reset(rig) {
    if (!rig) return;
    rig.bones.forEach(function (b, i) {
      if (rig.initQ) b.quaternion.copy(rig.initQ[i]);
      else b.rotation.set(rig.init[i].x, rig.init[i].y, rig.init[i].z);
    });
    if (rig.rootInitPos) rig.root.position.copy(rig.rootInitPos);
    var s = poseState(rig); s.cur.fill(0); s.lastT = -1;
  }

  function applyPose(rig, kind, w, t, opts) {
    if (!rig) return;
    var s = poseState(rig);
    var dt = s.lastT < 0 ? 1 / 60 : clamp(t - s.lastT, 0.001, 0.12);
    s.lastT = t;
    var target = targetPose(kind, w, t, opts, rig);
    // 临界阻尼趋近：动作切换不瞬跳；dance 需要跟节拍，收敛更快
    var k = 1 - Math.exp(-(kind === 'dance' ? 26 : 13) * dt);
    var cur = s.cur;
    for (var i = 0; i < cur.length; i++) cur[i] += (target[i] - cur[i]) * k;
    for (var bi = 0; bi < COUNT; bi++) {
      var b = rig.bones[bi];
      if (rig.initQ) {
        _euler.set(cur[bi * 3], cur[bi * 3 + 1], cur[bi * 3 + 2]);
        _deltaQ.setFromEuler(_euler);
        b.quaternion.copy(rig.initQ[bi]).multiply(_deltaQ);   // 局部轴上的增量旋转
      } else {
        var init = rig.init[bi];
        b.rotation.set(init.x + cur[bi * 3], init.y + cur[bi * 3 + 1], init.z + cur[bi * 3 + 2]);
      }
    }
    if (rig.rootInitPos) {
      var wantY = rig.rootInitPos.y + (kind === 'dance' ? 0.16 * clamp(opts && opts.rise != null ? opts.rise : 1, 0, 1) : 0);
      rig.root.position.y += (wantY - rig.root.position.y) * k;
    }
  }

  // ---- CCD 逆运动学（把某条骨链末端解算到目标点）----
  // chain: 骨骼名数组（根→末端），target: 世界坐标下的目标点
  function solveCCD(rig, chain, target, iterations) {
    if (!rig || !chain || chain.length < 2) return false;
    var iters = iterations || 8;
    var m = rig.map;
    rig.root.updateMatrixWorld(true);
    var end = new T.Vector3(), localEnd = new T.Vector3(), localTarget = new T.Vector3();
    var inv = new T.Matrix4(), delta = new T.Quaternion(), wq = new T.Quaternion();
    var goal = new T.Vector3(target[0], target[1], target[2]);
    for (var it = 0; it < iters; it++) {
      for (var ci = chain.length - 2; ci >= 0; ci--) {
        var bone = m[chain[ci]];
        if (!bone) continue;
        var joint = m[chain[ci + 1]];
        joint.getWorldPosition(end);
        inv.copy(bone.matrixWorld).invert();
        localTarget.copy(goal).applyMatrix4(inv);
        localEnd.copy(end).applyMatrix4(inv);
        if (localEnd.lengthSq() < 1e-8 || localTarget.lengthSq() < 1e-8) continue;
        delta.setFromUnitVectors(localEnd.normalize(), localTarget.normalize());
        var ang = 2 * Math.acos(clamp(delta.w, -1, 1));
        if (ang > 0.22) delta.slerp(new T.Quaternion(), 1 - 0.22 / ang);
        // localEnd / localTarget 都已经用 inverse(bone.matrixWorld) 变换过，
        // 即处于 bone 自己的局部坐标系；delta 也就是局部旋转，直接左乘即可。
        // 旧实现又额外乘了 worldQuaternion 及其逆，等于把局部旋转变换两次，
        // IK 会朝错误方向发散 —— 这正是手臂 IK 之前无法稳定收敛的原因。
        bone.quaternion.premultiply(delta);
        bone.quaternion.normalize();
        bone.updateMatrixWorld(true);
        void wq;
      }
    }
    return true;
  }

  function status() {
    return {
      version: 2, boneCount: COUNT, skinning: 'bone-heat-v2',
      dqsEnabled: useDQS, dqsInstalled: stats.dqs, dqsFailed: stats.dqsFailed,
      autoRigs: stats.layouts, skins: stats.skins,
      autoRigMs: Math.round(stats.autoRigMs),
      techniques: ['pose-aware auto-rig', 'bone-heat weights',
        'dual-quaternion skinning', 'pose state machine', 'CCD IK'],
    };
  }

  window.RiggedBody = {
    B: B, COUNT: COUNT, NAMES: NAMES,
    buildSkin: buildSkin,
    createSkeleton: createSkeleton,
    applyPose: applyPose,
    reset: reset,
    installDQS: installDQS,
    extractLayout: extractLayout,
    solveCCD: solveCCD,
    _rigs: allRigs,
    status: status,
    get useDQS() { return useDQS; },
    set useDQS(v) { useDQS = !!v; },
  };
  window.PoseEngine = { targetPose: targetPose, solveCCD: solveCCD };
})();
