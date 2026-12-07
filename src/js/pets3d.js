/**
 * Pets3D —— 牌桌上的宠物（商城购买 → 进牌局召唤 → 玩家可指挥做动作）
 *
 * ★ 2026-12-06 改版：从「每桌固定摆四只装饰动物」改成「只显示玩家自己带的宠物」。
 *   默认牌桌不再有任何动物；玩家在商城花 1000 欢乐分买下专属宠物后，
 *   进牌局即出现在自己手边；点「宠物」面板可以指挥它做动作，全房间同步可见。
 *
 * 为什么动物不能当玩家：Rocketbox 动物的骨架是 Biped 的子集，只有 Finger0
 * （没有 Finger1/2/3），也没有任何面部 morph —— 既捏不了牌也做不了表情，
 * 硬塞进座位只会变成「站在椅面上、牌飘在翅尖旁边」。所以它们只在桌面上活动。
 *
 * 动作系统：全部是程序化骨骼动画（无外部动画文件），幅度刻意做大，
 *   因为机位在 10m 外、桌面占满画面，小幅度动作玩家根本看不见。
 *   每个动作 = 一条时间轴（缓动曲线叠加在 rest 姿态上），
 *   支持位移（跳/跑/转圈）+ 骨骼旋转（甩头/扑翅/啄）+ 落地压缩回弹。
 *
 * 资源：Microsoft Rocketbox Avatar Library（MIT），经 HuggingFace
 *       codepawl/rocketbox-avatars-glb 分发，与人物模型同源同许可。
 */
(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const T = window.THREE;
  if (!T) return;
  const P = (typeof window.Pets !== 'undefined') ? window.Pets : null;
  const CFG = P ? P.PETS : [
    { key: 'dog_beagle', name: '比格犬', height: 0.38, gait: 'dog' },
    { key: 'goose_white', name: '大白鹅', height: 0.40, gait: 'fowl' },
    { key: 'chicken_brown', name: '大公鸡', height: 0.28, gait: 'fowl' },
    { key: 'duck_male', name: '绿头鸭', height: 0.30, gait: 'fowl' },
  ];
  const KEYS = CFG.map((c) => c.key);

  // ---- 座位边上的摆放位（以桌子中心为原点，+Z 是相机这一侧）----
  // 每个座位正前方稍微偏内侧一点，宠物不会挡住玩家的手牌与名牌。
  // 半径比座位略小（座位在 SEAT_RX≈3.0 附近），高度取桌面 0.93。
  const TABLE_Y = 0.930;

  const BASE = 'models/pets/';
  const state = {
    ready: false,
    scene: null,
    camera: null,
    cache: {},        // key -> item 模板（已归一化，未加到场景）
    used: {},         // pid -> item（当前场景中的实例）
    failed: [],
    loading: false,
    lastUpdate: 0,
    updateHz: 60,
    timer: null,      // 逻辑档位自驱句柄
    rafOn: false,
  };

  const _q = new T.Quaternion();
  const _v = new T.Vector3();
  const AXIS = { x: new T.Vector3(1, 0, 0), y: new T.Vector3(0, 1, 0), z: new T.Vector3(0, 0, 1) };

  function normName(n) { return String(n || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }
  function clamp01(x) { return x < 0 ? 0 : (x > 1 ? 1 : x); }
  // 缓入缓出（与 CSS easeInOutCubic 同形）：动作起步与收尾都柔，中段快
  function ease(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function easeOut(t) { return 1 - Math.pow(1 - t, 3); }
  // 关键帧插值：stops = [[0,v0],[0.4,v1],[1,v2]]，返回 t 时刻值
  function keys(t, stops) {
    if (t <= stops[0][0]) return stops[0][1];
    for (let i = 1; i < stops.length; i++) {
      if (t <= stops[i][0]) {
        const a = stops[i - 1], b = stops[i];
        const k = (t - a[0]) / Math.max(1e-6, b[0] - a[0]);
        return a[1] + (b[1] - a[1]) * ease(k);
      }
    }
    return stops[stops.length - 1][1];
  }

  // 骨骼只按「末尾词」匹配：Rocketbox 动物的骨骼名带模型前缀（"chicken Head"）
  function findBySuffix(root, suffix) {
    let found = null;
    const want = normName(suffix);
    root.traverse(function (o) {
      if (found || !o.isBone) return;
      const n = normName(o.name);
      if (n === want || n.endsWith(want)) found = o;
    });
    return found;
  }

  // 模型归一化：脚底落 y=0、xz 居中、缩放到目标体高
  function normalize(root, targetH) {
    root.updateMatrixWorld(true);
    const box = new T.Box3().setFromObject(root);
    const size = box.getSize(new T.Vector3());
    const c = box.getCenter(new T.Vector3());
    const s = size.y > 1e-6 ? targetH / size.y : 1;
    const wrap = new T.Group();
    wrap.add(root);
    root.scale.multiplyScalar(s);
    root.position.set(-c.x * s, -box.min.y * s, -c.z * s);
    wrap.updateMatrixWorld(true);
    return wrap;
  }

  function swing(bone, rest, axis, ang) {
    if (!bone || !rest) return;
    _q.setFromAxisAngle(AXIS[axis], ang);
    bone.quaternion.copy(rest).multiply(_q);
  }

  function loadOne(cfg, loader) {
    return new Promise(function (resolve) {
      loader.load(BASE + cfg.key + '.glb', function (gltf) {
        const root = gltf.scene || gltf;
        root.traverse(function (o) {
          if (o.isMesh || o.isSkinnedMesh) {
            o.castShadow = true;
            o.receiveShadow = false;
            o.frustumCulled = true;
            const m = o.material;
            if (m) {
              ['map', 'normalMap'].forEach(function (k) {
                if (m[k]) { m[k].anisotropy = 4; m[k].needsUpdate = true; }
              });
              m.envMapIntensity = 0.5;
            }
          }
          if (o.isSkinnedMesh && o.skeleton) o.skeleton.pose();
        });
        const wrap = normalize(root, cfg.height);
        const bones = {
          spine: findBySuffix(root, 'Spine'),
          neck: findBySuffix(root, 'Neck'),
          neck1: findBySuffix(root, 'Neck1'),
          head: findBySuffix(root, 'Head'),
          tail: findBySuffix(root, 'Tail'),
          armL: findBySuffix(root, 'L UpperArm'),
          armR: findBySuffix(root, 'R UpperArm'),
          legL: findBySuffix(root, 'L Thigh'),
          legR: findBySuffix(root, 'R Thigh'),
        };
        const restQ = {};
        Object.keys(bones).forEach(function (k) { if (bones[k]) restQ[k] = bones[k].quaternion.clone(); });
        resolve({ cfg: cfg, root: wrap, bones: bones, restQ: restQ });
      }, undefined, function (err) {
        state.failed.push(cfg.key + ': ' + (err && err.message));
        resolve(null);
      });
    });
  }

  // ---- 生成一个宠物实例（克隆骨骼 → 每个实例动作互不干扰）----
  function instantiate(tpl) {
    const root = tpl.root.clone(true);
    const fix = {};
    tpl.root.traverse(function (o) { if (o.isBone) fix[normName(o.name)] = o; });
    const map = {};
    root.traverse(function (o) {
      if (o.isBone) {
        const src = fix[normName(o.name)];
        if (src) map[src.uuid] = o;
      }
    });
    const bones = {};
    let rotQ = {};
    Object.keys(tpl.bones).forEach(function (k) {
      const src = tpl.bones[k];
      bones[k] = src ? map[src.uuid] || null : null;
      if (bones[k]) rotQ[k] = tpl.restQ[k].clone();
    });
    return {
      cfg: tpl.cfg, root: root, bones: bones, restQ: rotQ,
      phase: 0, act: null, actedAt: -9999,
    };
  }

  // ---- 待机：细微呼吸 + 偶发转头，不抢戏（有动作时会淡出）----
  function idle(item, t, weight) {
    if (weight <= 0.001) return;
    const ph = item.phase;
    const breath = Math.sin(t * 1.9 + ph) * 0.03 * weight;
    swing(item.bones.spine, item.restQ.spine, 'x', breath);
    const look = (Math.sin(t * 0.7 + ph) * 0.28 + Math.sin(t * 1.9 + ph * 1.7) * 0.08) * weight;
    swing(item.bones.head, item.restQ.head, 'y', look);
    if (item.bones.tail) {
      swing(item.bones.tail, item.restQ.tail, 'y', Math.sin(t * 3.1 + ph) * 0.22 * weight);
    }
  }

  // ---- 动作库（时间轴都归一到 0..1，按 dur 换算）----
  // 每个动作写「位移 + 骨骼幅度」，幅度按「10m 外能看清」为标准，故意夸张。
  const ACT = {
    // 原地跳：蹲 → 弹起 → 空中收腿 → 落地压缩 → 回弹
    pet_jump: function (it, k) {
      const y = keys(k, [[0, 0], [0.16, -0.012], [0.30, 0.075], [0.52, 0.105], [0.72, 0.02], [0.80, -0.016], [1, 0]]);
      it.root.position.y = it.baseY + y;
      const crouch = keys(k, [[0, 0], [0.16, 1], [0.30, 0], [0.72, 0], [0.80, 1], [1, 0]]);
      const leg = crouch * 0.7;
      swing(it.bones.legL, it.restQ.legL, 'x', leg);
      swing(it.bones.legR, it.restQ.legR, 'x', leg);
      const lean = keys(k, [[0, 0], [0.16, 0.22], [0.32, -0.30], [0.6, -0.18], [0.8, 0.20], [1, 0]]);
      swing(it.bones.spine, it.restQ.spine, 'x', lean);
      swing(it.bones.neck, it.restQ.neck, 'x', -lean * 0.6);
    },
    // 转圈圈：绕自身 Y 轴整圈 + 离心侧倾，头尾跟着甩
    pet_spin: function (it, k) {
      it.root.rotation.y = it.yaw + Math.PI * 2 * ease(k);
      const lean = Math.sin(k * Math.PI) * 0.28;
      swing(it.bones.spine, it.restQ.spine, 'z', lean);
      swing(it.bones.head, it.restQ.head, 'z', -lean * 0.8);
      if (it.bones.tail) swing(it.bones.tail, it.restQ.tail, 'y', Math.sin(k * Math.PI * 6) * 0.5 * Math.sin(k * Math.PI));
      it.root.position.y = it.baseY + Math.sin(k * Math.PI) * 0.012;
    },
    // 桌上游走：沿桌面切向前跑一段再回来（位置用正弦往返，终点回到原位）
    pet_dash: function (it, k) {
      const d = Math.sin(k * Math.PI);           // 0 → 1 → 0
      it.root.position.x = it.homeX + it.fwd.x * 0.62 * d;
      it.root.position.z = it.homeZ + it.fwd.z * 0.62 * d;
      it.root.position.y = it.baseY + Math.abs(Math.sin(k * Math.PI * 4)) * 0.035 * d;
      it.root.rotation.y = it.yaw;
      const gait = Math.sin(k * Math.PI * 12) * 0.55 * d;
      swing(it.bones.legL, it.restQ.legL, 'x', gait);
      swing(it.bones.legR, it.restQ.legR, 'x', -gait);
      swing(it.bones.spine, it.restQ.spine, 'x', 0.16 * d);
      if (it.bones.tail) swing(it.bones.tail, it.restQ.tail, 'x', -0.5 * d);
    },
    // 疯狂扑翅：双翅大幅上下（鹅鸭鸡的秀肌肉时刻）+ 微抬身
    pet_flap: function (it, k) {
      const env = Math.sin(Math.min(1, k * 1.05) * Math.PI);
      const w = Math.sin(k * Math.PI * 9) * 0.95 * env;
      swing(it.bones.armL, it.restQ.armL, 'z', w);
      swing(it.bones.armR, it.restQ.armR, 'z', -w);
      it.root.position.y = it.baseY + Math.abs(w) * 0.045;
      swing(it.bones.spine, it.restQ.spine, 'x', -0.18 * env);
      swing(it.bones.neck, it.restQ.neck, 'z', Math.sin(k * Math.PI * 4.5) * 0.22 * env);
    },
    // 跳起转体：跳 + 半圈转体 + 落地
    pet_spin_jump: function (it, k) {
      const up = keys(k, [[0, 0], [0.14, -0.014], [0.34, 0.13], [0.58, 0.14], [0.78, -0.018], [1, 0]]);
      it.root.position.y = it.baseY + up;
      it.root.rotation.y = it.yaw + Math.PI * 2 * ease(k);   // 空中整圈
      const tuck = keys(k, [[0, 0], [0.3, 1], [0.62, 0.8], [0.8, 0], [1, 0]]);
      swing(it.bones.legL, it.restQ.legL, 'x', 0.9 * tuck);
      swing(it.bones.legR, it.restQ.legR, 'x', 0.9 * tuck);
      swing(it.bones.spine, it.restQ.spine, 'x', -0.25 * tuck);
      if (it.bones.armL) {
        swing(it.bones.armL, it.restQ.armL, 'z', 0.9 * tuck);
        swing(it.bones.armR, it.restQ.armR, 'z', -0.9 * tuck);
      }
    },
    // 连啄：脖子连续下压三次，节奏干脆
    pet_peck: function (it, k) {
      const n = k * 3;
      const f = n - Math.floor(n);
      const hit = Math.sin(Math.min(1, f * 1.35) * Math.PI) * (1 - k * 0.25);
      swing(it.bones.neck, it.restQ.neck, 'x', 0.85 * hit);
      if (it.bones.neck1) swing(it.bones.neck1, it.restQ.neck1, 'x', 0.75 * hit);
      swing(it.bones.head, it.restQ.head, 'x', 0.55 * hit);
      swing(it.bones.spine, it.restQ.spine, 'x', 0.22 * hit);
    },
    // 甩头抖毛：头左右快速甩，全身跟着抖（湿毛狗出浴）
    pet_shake: function (it, k) {
      const env = Math.sin(k * Math.PI);
      const w = Math.sin(k * Math.PI * 14) * env;
      swing(it.bones.head, it.restQ.head, 'z', w * 0.55);
      swing(it.bones.head, it.restQ.head, 'y', w * 0.25);
      swing(it.bones.neck, it.restQ.neck, 'z', w * 0.30);
      swing(it.bones.spine, it.restQ.spine, 'z', w * 0.12);
      if (it.bones.tail) swing(it.bones.tail, it.restQ.tail, 'z', w * 0.4);
    },
    // 鞠躬：整身前倾到底再缓缓抬起
    pet_bow: function (it, k) {
      const a = keys(k, [[0, 0], [0.3, 0.85], [0.62, 0.85], [1, 0]]);
      swing(it.bones.spine, it.restQ.spine, 'x', a * 0.62);
      swing(it.bones.neck, it.restQ.neck, 'x', a * 0.42);
      swing(it.bones.head, it.restQ.head, 'x', a * 0.2);
      it.root.position.y = it.baseY - a * 0.012;
    },
    // 坐下：后半身下沉、前腿撑直，保持到结束再起身
    pet_sit: function (it, k) {
      const a = keys(k, [[0, 0], [0.35, 1], [0.75, 1], [1, 0]]);
      it.root.position.y = it.baseY - a * it.cfg.height * 0.30;
      swing(it.bones.spine, it.restQ.spine, 'x', -a * 0.55);
      swing(it.bones.legL, it.restQ.legL, 'x', -a * 0.9);
      swing(it.bones.legR, it.restQ.legR, 'x', -a * 0.9);
      swing(it.bones.neck, it.restQ.neck, 'x', a * 0.25);
    },
    // 讨赏：抬头望向你（相机方向）+ 尾尖轻摇
    pet_beg: function (it, k) {
      const a = keys(k, [[0, 0], [0.25, 1], [0.8, 1], [1, 0]]);
      swing(it.bones.neck, it.restQ.neck, 'x', -a * 0.55);
      swing(it.bones.head, it.restQ.head, 'x', -a * 0.32);
      swing(it.bones.head, it.restQ.head, 'z', Math.sin(k * Math.PI * 6) * 0.12 * a);
      if (it.bones.tail) swing(it.bones.tail, it.restQ.tail, 'y', Math.sin(k * Math.PI * 10) * 0.35 * a);
      it.root.position.y = it.baseY + Math.sin(k * Math.PI) * 0.015;
    },
  };

  function resetPose(it) {
    const b = it.bones, r = it.restQ;
    Object.keys(b).forEach(function (k) { if (b[k] && r[k]) b[k].quaternion.copy(r[k]); });
    it.root.position.set(it.homeX, it.baseY, it.homeZ);
    it.root.rotation.set(0, it.yaw, 0);
  }

  function animate(it, t) {
    const nowMs = t * 1000;
    const a = it.act;
    if (a && nowMs < a.until) {
      const k = clamp01((nowMs - a.start) / Math.max(1, a.dur));
      state.updates = (state.updates || 0) + 1;
      it.lastK = k;
      resetPose(it);
      const fn = ACT[a.id];
      if (fn) fn(it, k);
      return;
    }
    if (a) { it.act = null; resetPose(it); }     // 动作收尾，回到 rest
    idle(it, t, 1);
    it.root.position.y = it.baseY + Math.sin(t * 1.4 + it.phase) * 0.002;
  }

  // ---- 座位布局：宠物放在玩家自己座位与桌心之间 ----
  // ★ 必须与 scene3d 的 seatAngle / SEAT_RX / SEAT_RZ 完全一致，否则宠物会飘到别人座位上。
  //   scene3d：const FURN_SCALE = 0.67; SEAT_RX = 3.50*FURN_SCALE; SEAT_RZ = 2.32*FURN_SCALE;
  //            座位角度 a = Math.PI * (1 - i/(n-1))
  //   这里取座位半径的 0.66 倍（落在桌面外侧、玩家手牌前方），不挡手也不叠在别人身上。
  const FURN_SCALE = 0.67;
  const SEAT_RX = 3.50 * FURN_SCALE, SEAT_RZ = 2.32 * FURN_SCALE;
  function seatAngle(i, total) {
    const n = Math.max(2, total);
    if (n === 1) return Math.PI / 2;
    return Math.PI * (1 - i / (n - 1));
  }
  function layoutSeats(state3d) {
    const list = (state3d && state3d.players) || [];
    const n = Math.min(9, Math.max(2, list.length));
    return list.map(function (p, i) {
      const a = seatAngle(i, n);
      const r = 0.66;
      const x = Math.cos(a) * SEAT_RX * r;
      const z = Math.sin(a) * SEAT_RZ * r;
      return { pid: p.id, pet: p.pet || null, x: x, z: z, angle: a };
    });
  }

  function syncLayout(state3d) {
    const slots = layoutSeats(state3d);
    const alive = new Set();
    slots.forEach(function (s) {
      alive.add(s.pid);
      const cur = state.used[s.pid];
      if (!s.pet) { if (cur) removeOne(s.pid); return; }
      if (!P || !P.isValidPet(s.pet)) { if (cur) removeOne(s.pid); return; }
      if (cur && cur.cfg.key !== s.pet) { removeOne(s.pid); }
      let it = state.used[s.pid];
      if (!it) {
        const tpl = state.cache[s.pet];
        if (!tpl) return;                 // 还没加载好：加载完下一次 sync 再补
        it = instantiate(tpl);
        it.pid = s.pid;
        it.phase = (String(s.pid).length * 1.37) % (Math.PI * 2);
        it.yaw = -s.angle + Math.PI / 2 + Math.PI;   // 面朝桌心
        it.homeX = s.x; it.homeZ = s.z; it.baseY = TABLE_Y;
        // 朝外稍微侧一点，使「桌面游走」的方向更自然
        it.fwd = { x: Math.sin(s.angle) * 0.7, z: -Math.cos(s.angle) * 0.7 };
        resetPose(it);
        attach(it);
        state.used[s.pid] = it;
      } else {
        it.homeX = s.x; it.homeZ = s.z; it.root.position.x = s.x; it.root.position.z = s.z;
      }
    });
    Object.keys(state.used).forEach(function (pid) {
      if (!alive.has(Number(pid)) && !alive.has(pid)) removeOne(pid);
    });
  }

  function removeOne(pid) {
    const it = state.used[pid];
    if (!it) return;
    if (it.root.parent) it.root.parent.remove(it.root);
    if (!headless()) disposeTree(it.root);   // 逻辑档位的模板是共享的，不能 dispose
    delete state.used[pid];
  }

  function disposeTree(obj) {
    if (!obj) return;
    obj.traverse(function (o) {
      if (o.geometry && !o.geometry.__shared) o.geometry.dispose();
    });
  }

  // 无 WebGL / 无场景时的「逻辑档位」：加载好模型模板、按座位算出摆位，
  // 但不往场景里塞任何对象。用途：无 GPU 的 CI 也能验收「谁带了宠物、在哪个位置、动作在不在跑」。
  function headless() {
    return !state.scene;
  }
  // 懒加载状态（2026-12-06）
  state.loader = state.loader || null;
  state.loadingKeys = state.loadingKeys || {};
  state.failedKeys = state.failedKeys || {};
  function attach(it) {
    if (state.scene) state.scene.add(it.root);
  }

  function init(opts) {
    const o = opts || {};
    state.scene = o.scene || null;
    state.camera = o.camera || null;
    if (!window.GLTFLoader) return false;
    // ★ 不再整批下载 4 只宠物（2026-12-06）：桌上一只宠物都没有时，这 4 个 GLB（约 3.5MB）
    //   纯属白下。改成「只为场上真的带着的宠物按需下载」（见 sync → ensurePet）。
    makeLoader();
    state.ready = false;   // 等这张桌子需要的宠物到位后再置 true（debug().ready 语义不变）
    // 无 WebGL（CI / 无 GPU 手机）时没人驱动 update，动作时间轴会冻住 → 这里直接起 30Hz 定时器。
    // 有 3D 的情况下 tickHeadless 第一帧就会自己停掉（交给 scene3d 渲染循环），不会双驱。
    if (headless()) tickHeadless();
    return true;
  }

  // 懒加载器与单只宠物加载
  function makeLoader() {
    if (!window.GLTFLoader) return null;
    if (!state.loader) {
      state.loader = new window.GLTFLoader();
      if (window.MeshoptDecoder) state.loader.setMeshoptDecoder(window.MeshoptDecoder);
    }
    return state.loader;
  }

  function ensurePet(key) {
    if (!key) return;
    if (state.cache[key] || state.loadingKeys[key] || state.failedKeys[key]) return;
    if (!P || !P.isValidPet(key)) return;
    const loader = makeLoader();
    if (!loader) return;
    const cfg = CFG.filter(function (c) { return c.key === key; })[0];
    if (!cfg) { state.failedKeys[key] = true; return; }
    state.loadingKeys[key] = loadOne(cfg, loader).then(function (item) {
      delete state.loadingKeys[key];
      if (!item) { state.failedKeys[key] = true; return null; }
      item.root.visible = false;
      state.cache[item.cfg.key] = item;
      return item;
    }).catch(function (e) {
      delete state.loadingKeys[key];
      state.failedKeys[key] = true;
      state.failed.push(String(e && e.message));
      return null;
    }).then(function (item) {
      maybeFinish();
      return item;
    });
  }

  // 本桌需要的宠物全部到位（或确认失败）→ 标记 ready 并补一次布局
  function maybeFinish() {
    const need = state.pendingNeed || [];
    const missing = need.filter(function (k) { return !state.cache[k] && !state.failedKeys[k]; });
    if (missing.length) return;
    state.ready = true;
    if (headless()) tickHeadless();
    if (state.lastState) syncLayout(state.lastState);
  }

  // 这张桌子实际需要哪几只宠物（按座位算）
  function neededPets(state3d) {
    try {
      return layoutSeats(state3d).map(function (sl) { return sl.pet; })
        .filter(function (k, i, a) { return k && a.indexOf(k) === i; });
    } catch (e) { return []; }
  }

  // 由 scene3d 每帧调用（limit 60Hz）
  function update(now) {
    const ms = (typeof now === 'number' && isFinite(now)) ? now
      : (typeof performance !== 'undefined' ? performance.now() : Date.now());
    if (state.lastUpdate && ms - state.lastUpdate < 1000 / state.updateHz) return;
    state.lastUpdate = ms;
    const t = ms / 1000;
    Object.keys(state.used).forEach(function (pid) { animate(state.used[pid], t); });
  }

  // ★ 逻辑档位自驱：无 WebGL 时 scene3d.tick 根本不跑，update 永远不会被调用，
  //   动作时间轴就冻在起点（表现为「点了没反应」）。这里自己起一个 30Hz 定时器推进时间轴，
  //   保证「谁在做动作、做到第几帧、转了多少度」都能被验收，渲染有没有电GPU不影响逻辑正确性。
  function tickHeadless() {
    if (state.timer) return;
    const raf = (typeof window.requestAnimationFrame === 'function');
    const step = function () {
      if (!headless()) { stopHeadless(); return; }   // 一旦 3D 就绪，交还给 scene3d 驱动，避免双驱
      update(typeof performance !== 'undefined' ? performance.now() : Date.now());
      if (raf) window.requestAnimationFrame(step);
      else state.timer = setTimeout(step, 33);
    };
    if (raf) { state.rafOn = true; state.timer = window.requestAnimationFrame(step); }
    else state.timer = setTimeout(step, 33);
  }
  function stopHeadless() {
    if (!state.timer) return;
    if (state.rafOn && window.cancelAnimationFrame) window.cancelAnimationFrame(state.timer);
    else clearTimeout(state.timer);
    state.timer = null; state.rafOn = false;
  }

  // ---- 对外接口 ----
  function play(pid, action) {
    const it = state.used[pid];
    if (!it) return false;
    const def = P ? P.getAction(action) : null;
    if (P && !P.isValidAction(action)) return false;
    const dur = def ? def.dur : 1200;
    const nowMs = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    it.act = { id: action, start: nowMs, dur: dur, until: nowMs + dur };
    it.actedAt = nowMs;
    return true;
  }

  function has(pid) { return !!state.used[pid]; }
  function petOf(pid) { const it = state.used[pid]; return it ? it.cfg.key : null; }

  function debug() {
    const arr = Object.keys(state.used).map(function (pid) {
      const it = state.used[pid];
      return {
        pid: pid, key: it.cfg.key, name: it.cfg.name,
        pos: it.root.position.toArray().map(function (v) { return +v.toFixed(3); }),
        rotY: +it.root.rotation.y.toFixed(3),
        acting: it.act ? it.act.id : null,
        lastK: it.lastK == null ? null : +it.lastK.toFixed(3),
        updates: state.updates || 0,
        lastUpdate: state.lastUpdate || 0,
        bones: Object.keys(it.bones).filter(function (k) { return !!it.bones[k]; }),
        tris: (function () { let n = 0; it.root.traverse(function (o) { if (o.isMesh) n += (o.geometry.index ? o.geometry.index.count : 0) / 3; }); return Math.round(n); })(),
      };
    });
    return { ready: state.ready, headless: headless(), loaded: Object.keys(state.cache).length,
      count: arr.length, pets: arr, failed: state.failed.slice() };
  }

  window.Pets3D = {
    init: init, update: update, debug: debug,
    // 牌局状态同步：只显示玩家真的带了的宠物（默认 0 只）
    sync: function (state3d) {
      state.lastState = state3d;
      const need = neededPets(state3d);
      state.pendingNeed = need;
      if (!makeLoader()) { state.ready = true; return 0; }
      need.forEach(ensurePet);
      // 需要的都已在缓存里（或确认加载失败）→ 直接布局
      if (need.every(function (k) { return state.cache[k] || state.failedKeys[k]; })) {
        state.ready = true;
        syncLayout(state3d);
      } else {
        // 还有没到位的：先按已有资源布局（没到的宠物等加载完 maybeFinish 再补），
        // 不清 pendingState，保证加载完成后能立刻回填
        state.pendingState = state3d;
        state.ready = false;
        syncLayout(state3d);
      }
      if (headless()) tickHeadless();
      return Object.keys(state.used).length;
    },
    play: play, has: has, petOf: petOf,
    headless: headless,
    clear: function () { Object.keys(state.used).forEach(removeOne); },
    ACTIONS: P ? P.ACTIONS : [],
  };
})();
