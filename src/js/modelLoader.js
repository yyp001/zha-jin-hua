// 炸金花 —— 写实数字人模型轻量加载器（.rmesh）
//
// 图生 3D 产出的原始 GLB 约 35MB（单 mesh + 3 张 4K PBR 贴图），
// scripts/pack_glb.py 会把它压成 .rmesh（约 2.7MB：1024 WebP 贴图 + int16 量化顶点）。
// 本加载器不依赖 GLTFLoader（ESM），可在 UMD three.min.js 环境下直接构建
// THREE.BufferGeometry + MeshStandardMaterial，完整还原 BaseColor / Normal / MetalRough。
//
// 用法：
//   RealisticModel.load('models/dealer.rmesh').then(m => scene.add(m.mesh));
//   RealisticModel.register('fan', entry);   // 供 CharacterProvider 接管
(function () {
  'use strict';

  var T = (typeof THREE !== 'undefined') ? THREE : null;
  var cache = Object.create(null);      // url -> Promise<entry>
  var roles = Object.create(null);      // role -> entry（正式模型注册槽）
  var meta = Object.create(null);

  // ---- 精致化：角色专属材质调性 ----
  // 每个角色是「单 mesh 单材质」，无法按皮肤/布料分区着色；因此按整身调性微调：
  //   env 环境反射强度（羽绒漆面 > 衬衫 > 针织）；nrm 法线强度（织纹/肌理可读性）；
  //   rim 冷色边缘光强度（把人物从暗绿牌室里勾出来，只勾轮廓、不打亮正脸）。
  var LOOK = {
    fan: { env: 0.52, nrm: 0.92, rim: 0.15 },   // 米白夹克：哑光棉布
    // 岳哥 2026-11-09 精致化：2048 PBR 贴图（其余角色 1024）带来更细的织纹与面部细节，
    // 法线强度上调让酒红呢料的纹理可读；env 略提让细框眼镜/皮肤有真实高光，
    // rim 略提把深色酒红从暗绿牌室里勾出轮廓（不打亮正脸）。
    yue: { env: 0.53, nrm: 0.96, rim: 0.17 },   // 酒红开衫 + 细框眼镜：精致化仿真
    aguo: { env: 0.48, nrm: 0.90, rim: 0.14 },  // 灰中式夹克：粗布
    xin: { env: 0.50, nrm: 0.90, rim: 0.15 },   // 棕长大衣：毛呢
    yang: { env: 0.60, nrm: 0.92, rim: 0.19 },  // 黑色亮面羽绒：需要高光与轮廓
    dan: { env: 0.54, nrm: 0.94, rim: 0.14 },   // 针织背心 + 牛仔：织纹细节最丰富
    dealer: { env: 0.56, nrm: 0.90, rim: 0.17 },// 白衬衫 + 黑马甲：对比强
  };
  var LOOK_DEFAULT = { env: 0.50, nrm: 0.90, rim: 0.15 };
  function lookFor(role) { return LOOK[role] || LOOK_DEFAULT; }

  // 暖金边缘光：注入 MeshStandardMaterial 的片元着色器，在色调映射前叠加
  //   fresnel = (1 - N·V)^3  → 只在掠射角（轮廓）出现，正脸几乎不受影响
  //   2026-11-21 赌场风格：由冷蓝改为暖金，与全景赌场背景（暖金水晶吊灯）色调统一，
  //   避免人物冷光轮廓与暖金环境割裂；同时带一点皮肤透光暖感。
  function addRim(mat, strength) {
    if (!strength) return mat;
    var rimColor = new T.Color(0xffd2a0);
    mat.onBeforeCompile = function (shader) {
      shader.uniforms.uRimColor = { value: rimColor };
      shader.uniforms.uRimStrength = { value: strength };
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec3 uRimColor;\nuniform float uRimStrength;')
        .replace('#include <opaque_fragment>', [
          '{',
          '  float rimF = 1.0 - clamp( dot( normalize( normal ), normalize( vViewPosition ) ), 0.0, 1.0 );',
          '  outgoingLight += uRimColor * pow( rimF, 3.0 ) * uRimStrength;',
          '}',
          '#include <opaque_fragment>',
        ].join('\n'));
    };
    mat.customProgramCacheKey = function () { return 'rim:' + strength; };
    return mat;
  }

  function u8(buf, start, len) {
    return new Uint8Array(buf, start, len);
  }

  function parse(buf) {
    var dv = new DataView(buf);
    var magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
    if (magic !== 'RMSH') throw new Error('bad rmesh magic: ' + magic);
    var hlen = dv.getUint32(4, true);
    var header = JSON.parse(new TextDecoder().decode(u8(buf, 8, hlen)));
    var base = 8 + hlen;
    var sec = Object.create(null);
    (header.sections || []).forEach(function (s) {
      sec[s[0]] = u8(buf, base + s[1], s[2]);
    });

    function i16(name) {
      var b = sec[name];
      return new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    }
    function u32(name) {
      var b = sec[name];
      return new Uint32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    }

    var qp = i16('pos'), qn = i16('nrm'), qu = i16('uv');
    var n = header.vertexCount;
    var pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3), uv = new Float32Array(n * 2);
    var ps = header.posScale || 1;
    for (var i = 0; i < n; i++) {
      pos[i * 3] = qp[i * 3] / 32767 * ps;
      pos[i * 3 + 1] = qp[i * 3 + 1] / 32767 * ps;
      pos[i * 3 + 2] = qp[i * 3 + 2] / 32767 * ps;
      nrm[i * 3] = qn[i * 3] / 32767;
      nrm[i * 3 + 1] = qn[i * 3 + 1] / 32767;
      nrm[i * 3 + 2] = qn[i * 3 + 2] / 32767;
      uv[i * 2] = qu[i * 2] / 32767;
      uv[i * 2 + 1] = qu[i * 2 + 1] / 32767;        // glTF UV 原样；由 texture.flipY=false 处理原点
    }
    return { header: header, pos: pos, nrm: nrm, uv: uv, idx: u32('idx'),
             blobs: { color: sec.color, normal: sec.normal, mr: sec.mr } };
  }

  function texture(bytes, colorSpace) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(new Blob([bytes], { type: 'image/webp' }));
      var img = new Image();
      img.onload = function () {
        var t = new T.Texture(img);
        t.needsUpdate = true;
        t.flipY = false;                 // glTF UV 约定
        t.colorSpace = colorSpace;
        // 精致化：各向异性拉满（斜视角下牌桌对面的人物五官/织纹不再糊成一片）
        t.anisotropy = 16;
        t.generateMipmaps = true;
        t.minFilter = T.LinearMipmapLinearFilter;
        t.magFilter = T.LinearFilter;
        t.wrapS = T.ClampToEdgeWrapping;
        t.wrapT = T.ClampToEdgeWrapping;
        resolve(t);
      };
      img.onerror = function (e) { reject(e); };
      img.src = url;
    });
  }

  // ★ 本轮修复「双手不一致」根因：
  //   旧阈值 cy<0.50 裁掉的是【腿/脚】（坐姿模型 y 0..0.34 是前伸的腿），
  //   而烘焙在网格里的【手 + 小臂末端】实际位于 y≈0.50~0.68、|x|>0.13、z>0.06，
  //   所以旧代码完全没裁到手 → 画面里同时出现「本体深色袖手」+「RiggedHand 浅色手」两只手。
  //   现在按实测顶点分布定位：躯干中段以上、体侧外展、明显前伸 = 手/小臂；
  //   y<0.46 一律保留（腿/鞋），头部 y>0.72 一律保留（脸/发型），避免误伤。
  function clipBodyHands(pos, idx, header) {
    var n = header.vertexCount;
    var ys = [], xs = [];
    for (var i = 0; i < n; i++) { ys.push(pos[i * 3 + 1]); xs.push(Math.abs(pos[i * 3])); }
    ys.sort(function (a, b) { return a - b; }); xs.sort(function (a, b) { return a - b; });
    var minY = ys[0], maxY = ys[n - 1], H = Math.max(0.001, maxY - minY);
    var W = Math.max(0.001, xs[n - 1]);

    // 第一遍：收集「手/前臂候选」三角形重心的 (h, xn, zn)，用于自适应求手掌前缘分位
    var cand = [];
    var triC = [];
    for (var t = 0; t < idx.length; t += 3) {
      var a = idx[t], b = idx[t + 1], c = idx[t + 2];
      var cx = (pos[a * 3] + pos[b * 3] + pos[c * 3]) / 3;
      var cy = (pos[a * 3 + 1] + pos[b * 3 + 1] + pos[c * 3 + 1]) / 3;
      var cz = (pos[a * 3 + 2] + pos[b * 3 + 2] + pos[c * 3 + 2]) / 3;
      var h = (cy - minY) / H, xn = Math.abs(cx) / W, zn = cz / H;
      triC.push([h, xn, zn, a, b, c]);
      // 手臂高度区间（坐姿胸腰以下、腿以上）+ 体侧外展 + 前伸
      if (h > 0.33 && h < 0.66 && xn > 0.48 && zn > 0.03) cand.push(zn);
    }
    cand.sort(function (a, b) { return a - b; });
    // 只裁「手掌/指尖」：前伸程度处于候选簇前 55% 的三角形；前臂与袖口保留，
    // 让 RiggedHand 的袖管能从本体袖口自然接出去（不再出现两截袖子/两只手）。
    var cutZ = cand.length ? cand[Math.floor(cand.length * 0.45)] : 1e9;
    var keep = [];
    for (var k = 0; k < triC.length; k++) {
      var q = triC[k];
      var isHand = (q[0] > 0.33 && q[0] < 0.66 && q[1] > 0.48 && q[2] > cutZ);
      if (!isHand) keep.push(q[3], q[4], q[5]);
    }
    return new Uint32Array(keep);
  }

  // ★ 坐姿烘焙（站姿模型 → 坐姿）
  //   图生 3D 用「正面站立全身」参考图重建的角色（阿果 / 鑫哥 / 熊五娃）双腿是直立站姿，
  //   直接摆到椅子上就成了「站在椅子前」：腿一直垂到地面，怎么调缩放都不像坐着。
  //   这里在加载时把下半身折成坐姿：
  //     ① 髋部前折 85°（大腿放平，脚尖朝向桌心）
  //     ② 膝部回折 85°（小腿垂下、脚掌回到水平）
  //   过渡带做 smoothstep 混合，避免折出硬边/撕裂；只作用于「腿轴附近」的顶点，
  //   垂在身侧的手臂（手已在 clipBodyHands 裁掉，袖口仍在）不会被带着往前甩。
  //   站姿判定：脚底 4% 高度的平均 z / H  <0.05（站立时双脚在身体正下方；
  //   坐姿模型的脚是前伸的，实测 fan .08 / yue .10 / yang .17 / dan .22）。
  function feetForwardness(pos, n, minY, H) {
    var band = minY + 0.04 * H, sz = 0, c = 0;
    for (var i = 0; i < n; i++) if (pos[i * 3 + 1] <= band) { sz += pos[i * 3 + 2]; c++; }
    return c ? (sz / c) / H : 0;
  }

  function bakeSitPose(pos, nrm, n, minY, H) {
    var hipY = minY + 0.505 * H;                 // 站立人体髋关节约在半身高
    var kneeY = minY + 0.275 * H;
    var footBand = minY + 0.05 * H;

    // 腿部轴线：脚底这一段左右两簇的 |x| 均值（站立时两脚基本并拢在腿轴正下方）
    var sxL = 0, cL = 0, sxR = 0, cR = 0, i, y, x;
    for (i = 0; i < n; i++) {
      y = pos[i * 3 + 1]; if (y > footBand) continue;
      x = pos[i * 3];
      if (x < 0) { sxL -= x; cL++; } else { sxR += x; cR++; }
    }
    var legX = ((cL ? sxL / cL : 0) + (cR ? sxR / cR : 0)) * 0.5;
    if (!(legX > 0.015 * H)) legX = 0.06 * H;

    // 髋部前后中心
    var sz = 0, cz = 0;
    for (i = 0; i < n; i++) {
      y = pos[i * 3 + 1];
      if (Math.abs(y - hipY) < 0.03 * H) { sz += pos[i * 3 + 2]; cz++; }
    }
    var hipZ = cz ? sz / cz : 0;

    var TH1 = -1.484, TH2 = 1.484;               // ±85°
    var c1 = Math.cos(TH1), s1 = Math.sin(TH1);
    var c2 = Math.cos(TH2), s2 = Math.sin(TH2);
    var band1 = 0.05 * H, band2 = 0.026 * H;
    var legR = 0.068 * H, legFade = 0.022 * H;   // 只折「腿轴 ±(legR+legFade)」内的顶点

    // 膝点在髋旋转后的位置（膝随大腿一起转）
    var kdy = kneeY - hipY, kdz = -hipZ;
    var kY = hipY + kdy * c1 - kdz * s1;
    var kZ = hipZ + kdy * s1 + kdz * c1;

    for (i = 0; i < n; i++) {
      var y0 = pos[i * 3 + 1];
      var w1 = (hipY + band1 - y0) / (2 * band1);
      if (w1 <= 0) continue;
      if (w1 > 1) w1 = 1;
      var lx = Math.abs(Math.abs(pos[i * 3]) - legX);
      var f = (legR + legFade - lx) / legFade;
      if (f <= 0) continue;
      if (f > 1) f = 1;
      w1 = w1 * w1 * (3 - 2 * w1) * f;           // smoothstep × 腿部遮罩

      var z0 = pos[i * 3 + 2], x0 = pos[i * 3];
      var a1 = TH1 * w1;
      var ca = Math.cos(a1), sa = Math.sin(a1);
      var dy = y0 - hipY, dz = z0 - hipZ;
      var y1 = hipY + dy * ca - dz * sa;
      var z1 = hipZ + dy * sa + dz * ca;

      // 膝部回折（权重按原始高度取，避免受髋部过渡带影响）
      var w2 = (kneeY + band2 - y0) / (2 * band2);
      if (w2 > 0) {
        if (w2 > 1) w2 = 1;
        w2 = w2 * w2 * (3 - 2 * w2) * f;
        var a2 = TH2 * w2;
        var cb = Math.cos(a2), sb = Math.sin(a2);
        var dy2 = y1 - kY, dz2 = z1 - kZ;
        y1 = kY + dy2 * cb - dz2 * sb;
        z1 = kZ + dy2 * sb + dz2 * cb;
      }
      pos[i * 3 + 1] = y1;
      pos[i * 3 + 2] = z1;

      // 法线同步旋转（两段旋转角都按顶点权重混合）
      var nx = nrm[i * 3], ny = nrm[i * 3 + 1], nz = nrm[i * 3 + 2];
      var ny1 = ny * ca - nz * sa, nz1 = ny * sa + nz * ca;
      if (w2 > 0) {
        var a2n = TH2 * w2, cb2 = Math.cos(a2n), sb2 = Math.sin(a2n);
        var ny2 = ny1 * cb2 - nz1 * sb2, nz2 = ny1 * sb2 + nz1 * cb2;
        ny1 = ny2; nz1 = nz2;
      }
      nrm[i * 3] = nx; nrm[i * 3 + 1] = ny1; nrm[i * 3 + 2] = nz1;
    }
    return { baked: true, legX: legX, hipY: hipY };
  }

  function build(p, opts) {
    if (!T) throw new Error('THREE not available');
    var look = lookFor(opts && opts.role);
    var idxClipped = clipBodyHands(p.pos, p.idx, p.header);
    // 站姿 → 坐姿烘焙（必须先裁手：裁手用的是「站立姿态」下的高度比例）
    var sit = null;
    (function () {
      var n = p.header.vertexCount, minY = 1e9, maxY = -1e9, i, y;
      for (i = 0; i < n; i++) { y = p.pos[i * 3 + 1]; if (y < minY) minY = y; if (y > maxY) maxY = y; }
      var H = Math.max(0.001, maxY - minY);
      if (feetForwardness(p.pos, n, minY, H) < 0.05) sit = bakeSitPose(p.pos, p.nrm, n, minY, H);
    })();
    var g = new T.BufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(p.pos, 3));
    g.setAttribute('normal', new T.BufferAttribute(p.nrm, 3));
    g.setAttribute('uv', new T.BufferAttribute(p.uv, 2));
    g.setIndex(new T.BufferAttribute(idxClipped, 1));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    // 本轮：程序化 Humanoid 蒙皮权重（几何式自动蒙皮）。skinIndex/skinWeight 与几何绑定，
    // 可被多个角色实例共享；骨架则由 CharacterProvider 为每实例独立创建。
    if (window.RiggedBody) window.RiggedBody.buildSkin(g);

    var srgb = T.SRGBColorSpace || 'srgb';
    var linear = T.LinearSRGBColorSpace || T.NoColorSpace || '';
    return Promise.all([
      texture(p.blobs.color, srgb),
      texture(p.blobs.normal, linear),
      texture(p.blobs.mr, linear),
    ]).then(function (tex) {
      var m = new T.MeshStandardMaterial({
        map: tex[0],
        normalMap: tex[1],
        // 精致化：法线强度按角色调性（针织/牛仔织纹更锐，毛呢略收）
        normalScale: new T.Vector2(look.nrm, look.nrm),
        metalnessMap: tex[2],
        roughnessMap: tex[2],
        metalness: p.header.material.metallic,
        roughness: p.header.material.roughness,
        side: p.header.material.doubleSided ? T.DoubleSide : T.FrontSide,
        // 精致化：环境反射按角色调性，避免 1K 贴图被环境光洗白、丢失明暗层次
        envMapIntensity: look.env,
        dithering: true,          // 暗部渐变加抖动，消除色带（大屏暗场景可见）
      });
      // 冷色边缘光：只勾轮廓，不改变正脸受光
      addRim(m, look.rim);
      var mesh = new T.Mesh(g, m);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.name = 'RealisticDigitalHuman';
      return {
        mesh: mesh, geometry: g, material: m,
        header: p.header,
        sitBaked: !!sit,                 // true = 由「站姿模型」在加载时折成坐姿
        triangleCount: p.idx.length / 3,
        isOfficialModel: true,
        triangleCount: idxClipped.length / 3,
        dispose: function () { g.dispose(); m.dispose(); tex.forEach(function (t) { t.dispose(); }); },
      };
    });
  }

  function load(url, opts) {
    if (cache[url]) return cache[url];
    cache[url] = fetch(url).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url);
      return r.arrayBuffer();
    }).then(function (buf) {
      var p = parse(buf);
      meta[url] = p.header;
      return build(p, opts);
    }).catch(function (e) {
      delete cache[url];
      console.warn('[RealisticModel] load failed', url, e);
      throw e;
    });
    return cache[url];
  }

  function register(role, entry) {
    roles[role] = entry;
    return entry;
  }

  function get(role) { return roles[role] || null; }

  function status() {
    var out = { officialRoles: Object.keys(roles), loadedUrls: Object.keys(cache), models: {} };
    Object.keys(roles).forEach(function (r) {
      out.models[r] = { triangleCount: roles[r].triangleCount, isOfficialModel: true };
    });
    return out;
  }

  window.RealisticModel = {
    load: load,
    register: register,
    get: get,
    status: status,
    // 供测试/调试：同步解析一个 ArrayBuffer
    _parse: parse,
  };
})();
