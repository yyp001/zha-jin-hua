// 炸金花 —— CharacterProvider：写实数字人资产 + 正式 Humanoid 模型一键替换接口
//
// 当前牌桌上的 7 个角色是「图生 3D 产出的写实 PBR 数字人」（.rmesh）：
//   · 单 mesh / 12 万三角面 / 4K→1K PBR 贴图（BaseColor + Normal + MetalRough）
//   · 完整坐姿人体（头→躯干→双臂双手→大腿小腿→鞋），正立、面朝 +Z
//   · 图三质感的皮肤血色、衬衫褶皱、马甲布料、发丝高光
//   · 不是灰模、不是胶囊体、不是 Billboard；转相机能看到侧面背面与真实投影
// 局限：图生 3D 产出的是静态单一网格，无 Humanoid Rig / BlendShape；
//       关节级动画（转头、捏牌、推注）由下方 SPEC 的正式模型接入后驱动。
//
// 一键替换（运行时，无需重绑动画）：
//   const loader = new THREE.GLTFLoader();
//   await Promise.all([
//     CharacterProvider.loadGLB('fan',  'models/fan_rig.glb',  loader),
//     ... 5 个角色 ...
//   ]);
//   CharacterProvider.replaceAll();   // Scene3D 重建座位，自动优先取正式模型
// 或同步注册已载入对象：CharacterProvider.register('fan', gltf.scene, boneMap);
(function () {
  'use strict';

  const T = (typeof window !== 'undefined') ? window.THREE : null;

  // ---- 正式模型精确资源规格（交付给美术 / 资产采购；指令 §5 / §7）----
  const SPEC = {
    hierarchy: 'Table / Seats / Player_01~06 / Dealer / Cards / UI / Lighting / Cameras',
    orientation: '模型局部正面 +Z、Y 向上、米制；游戏内转为坐姿工作 rest；椅面 y≈0.54，桌面 y≈0.90',
    format: ['GLB (glTF 2.0, 推荐)', 'FBX 2018+ (Unity / Reallusion 互导)'],
    rig: 'Humanoid Rig（Mixamo / Reallusion / MetaHuman 骨架），T-pose 或 A-pose 绑定；坐姿约束',
    boneNames: [
      'Hips', 'Spine', 'Chest', 'Neck', 'Head',
      'LeftShoulder', 'LeftUpperArm', 'LeftLowerArm', 'LeftHand',
      'RightShoulder', 'RightUpperArm', 'RightLowerArm', 'RightHand',
      'LeftUpperLeg', 'LeftLowerLeg', 'LeftFoot',
      'RightUpperLeg', 'RightLowerLeg', 'RightFoot',
      'LeftIndex1/2/3 … RightPinky1/2/3（五指分节）',
    ],
    mesh: {
      renderer: 'SkinnedMeshRenderer（Unity）/ THREE.SkinnedMesh（three.js glTF）',
      bodyTriangles: '>= 30,000', totalTriangles: '40,000 ~ 120,000 / 角色',
      topology: '连续四边形为主的流形拓扑、平滑法线；7.5–8 头身；真实头骨/眉骨/眼窝/鼻梁/颧骨/下颌线/唇形/耳廓',
    },
    textures: {
      resolution: '4096×4096（身体/脸），2048×2048（头发/配件）',
      channels: ['BaseColor (sRGB)', 'Normal (linear)', 'Roughness', 'Metallic', 'AO',
        'Subsurface/SSS thickness', 'Specular', 'Skin micro-normal (2K)'],
      hair: 'hair cards / groom 发丝：2K flow map + normal + alpha；盘发/束发需体积与碎发',
    },
    materialSlots: [
      'Skin_SSS', 'Skin_MicroNormal', 'Hair_Cards', 'EyeWet', 'Teeth',
      'Cloth_Coat', 'Cloth_Shirt', 'Cloth_Pants', 'Shoes',
      'Mask_Opera / Mask_Clown', 'Eyewear', 'Shawl_Purple', 'Prop_FuEnvelope',
    ],
    skin: 'PBR + SSS + 微法线 + 分区粗糙度（T-zone / 脸颊 / 手部），禁止均匀磨皮塑料脸',
    cloth: '织纹 normal + 褶皱 + 分区 roughness，非纯色平涂；坐姿挤压褶皱',
    blendShapes: 'browUp / eyeSquint / smile / jawOpen / blink_L / blink_R',
    animator: 'Idle / Look / Peek / Bet / Fold / Compare / Deal / Win，写实幅度、坐姿约束、不弹跳',
    variants: '靠脸型骨相、眉眼间距、肤色、年龄感、盘发松紧与碎发、体型微差、胸牌与座位号区分，禁止克隆同一张脸',
    features: ['樊哥：脸谱面具+黑头巾+米白夹克', '岳哥：细框眼镜+酒红开衫+白T',
      '阿果：黑墨镜+灰中式夹克', '鑫哥：小丑面具+棕长大衣+福字红包',
      '阳哥：黑色亮面绗缝羽绒服+金棕毛领+浅蓝牛仔裤',
      '丹哥：黑色空顶遮阳帽+短波波头+米色罗纹背心+浅灰连帽卫衣+浅蓝直筒牛仔裤',
      '熊五娃：白纱布缠额+敞怀藏青衬衫+浅蓝罗纹背心+棕色腰包+深灰长裤',
      '荷官：白衬衫+黑马甲+黑领结+盘发淡妆（坐姿版）'],
    assets: {
      fan: 'models/fan.rmesh?v=2', yue: 'models/yue.rmesh?v=2', aguo: 'models/aguo.rmesh?v=2',
      xin: 'models/xin.rmesh?v=2', yang: 'models/yang.rmesh?v=2', dan: 'models/dan.rmesh?v=2',
      xiong: 'models/xiong.rmesh?v=2',
      dealer: 'models/dealer.rmesh?v=2',
    },
  };

  const ASSETS = SPEC.assets;  const registry = new Map();     // role -> { object3D, boneMap, animations, options }（正式 Humanoid 模型）
  // Microsoft Rocketbox MIT 正式绑定人体：完整 Bip01 骨架 + 五指分节 + 175 面部 morph。
  // .rmesh 仅作为单个 GLB 加载失败时的回退，不再承担正式角色。
  const RIGGED_ASSETS = {
    fan: 'models/fan_rig.glb', yue: 'models/yue_rig.glb', aguo: 'models/aguo_rig.glb',
    xin: 'models/xin_rig.glb', yang: 'models/yang_rig.glb', dan: 'models/dan_rig.glb',
    xiong: 'models/xiong_rig.glb', dealer: 'models/dealer_rig.glb',
    // 2026-12-05 扩充角色池（8 → 20）：同一 Rocketbox MIT 数据集，
    // 全部 80 骨 / 30 手指骨 / 175 面部 morph，与原始 8 个规格完全一致。
    qiang: 'models/qiang_rig.glb', you: 'models/you_rig.glb', zheng: 'models/zheng_rig.glb',
    hang: 'models/hang_rig.glb', lin: 'models/lin_rig.glb', sanye: 'models/sanye_rig.glb',
    yaomei: 'models/yaomei_rig.glb', bai: 'models/bai_rig.glb', mei: 'models/mei_rig.glb',
    xiaofang: 'models/xiaofang_rig.glb', cuihua: 'models/cuihua_rig.glb',
    lajiao: 'models/lajiao_rig.glb',
  };
  const digital = new Map();      // role -> RealisticModel entry（写实 PBR 数字人）
  const pending = new Set();      // 已创建但模型尚未加载完的 person，加载后回填
  let preloadPromise = null;

  function normName(n) { return String(n || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }
  function findBone(root, name) {
    let found = null;
    const nn = normName(name);
    root.traverse(function (o) {
      if (!found && (o.name === name || normName(o.name) === nn)) found = o;
    });
    return found;
  }

  // ---- 正式 Humanoid 模型：Skeleton 安全克隆 + 骨骼名映射 ----
  // 支持 Mixamo / Reallusion / MetaHuman / ReadyPlayerMe / Rocketbox Bip01。
  const BONE_ALIASES = {
    Hips: ['Hips', 'mixamorigHips', 'pelvis', 'Root', 'Bip01 Pelvis'],
    Spine: ['Spine', 'mixamorigSpine', 'spine01', 'Bip01 Spine'],
    Chest: ['Chest', 'mixamorigSpine2', 'spine02', 'Bip01 Spine2'],
    Neck: ['Neck', 'mixamorigNeck', 'neck_01', 'Bip01 Neck'],
    Head: ['Head', 'mixamorigHead', 'head', 'Bip01 Head'],
    LeftShoulder: ['LeftShoulder', 'mixamorigLeftShoulder', 'clavicle_l', 'Bip01 L Clavicle'],
    LeftUpperArm: ['LeftUpperArm', 'mixamorigLeftArm', 'upperarm_l', 'Bip01 L UpperArm'],
    LeftLowerArm: ['LeftLowerArm', 'mixamorigLeftForeArm', 'lowerarm_l', 'Bip01 L Forearm'],
    LeftHand: ['LeftHand', 'mixamorigLeftHand', 'hand_l', 'Bip01 L Hand'],
    RightShoulder: ['RightShoulder', 'mixamorigRightShoulder', 'clavicle_r', 'Bip01 R Clavicle'],
    RightUpperArm: ['RightUpperArm', 'mixamorigRightArm', 'upperarm_r', 'Bip01 R UpperArm'],
    RightLowerArm: ['RightLowerArm', 'mixamorigRightForeArm', 'lowerarm_r', 'Bip01 R Forearm'],
    RightHand: ['RightHand', 'mixamorigRightHand', 'hand_r', 'Bip01 R Hand'],
    LeftUpperLeg: ['LeftUpperLeg', 'mixamorigLeftUpLeg', 'thigh_l', 'Bip01 L Thigh'],
    LeftLowerLeg: ['LeftLowerLeg', 'mixamorigLeftLeg', 'calf_l', 'Bip01 L Calf'],
    LeftFoot: ['LeftFoot', 'mixamorigLeftFoot', 'foot_l', 'Bip01 L Foot'],
    LeftToe: ['LeftToe', 'mixamorigLeftToeBase', 'toe0_l', 'Bip01 L Toe0'],
    RightUpperLeg: ['RightUpperLeg', 'mixamorigRightUpLeg', 'thigh_r', 'Bip01 R Thigh'],
    RightLowerLeg: ['RightLowerLeg', 'mixamorigRightLeg', 'calf_r', 'Bip01 R Calf'],
    RightFoot: ['RightFoot', 'mixamorigRightFoot', 'foot_r', 'Bip01 R Foot'],
    RightToe: ['RightToe', 'mixamorigRightToeBase', 'toe0_r', 'Bip01 R Toe0'],
  };
  const FINGER_IDS = { Thumb: 0, Index: 1, Middle: 2, Ring: 3, Pinky: 4 };
  function resolveBone(group, stdName, explicit) {
    if (explicit) { const b = findBone(group, explicit); if (b) return b; }
    const direct = findBone(group, stdName);
    if (direct) return direct;
    const aliases = BONE_ALIASES[stdName] || [];
    for (let i = 0; i < aliases.length; i++) {
      const b = findBone(group, aliases[i]);
      if (b) return b;
    }
    const m = stdName.match(/^(Left|Right)(Thumb|Index|Middle|Ring|Pinky)([123])$/);
    if (m) {
      const side = m[1] === 'Left' ? 'L' : 'R';
      const finger = FINGER_IDS[m[2]];
      const seg = Number(m[3]) - 1;
      const cands = [stdName, 'mixamorig' + stdName,
        'Bip01 ' + side + ' Finger' + finger + (seg ? String(seg) : ''),
        m[1].toLowerCase() + '_' + m[2].toLowerCase() + '_0' + m[3]];
      for (let i = 0; i < cands.length; i++) { const b = findBone(group, cands[i]); if (b) return b; }
    }
    return null;
  }

  // 普通 Object3D.clone() 会让 SkinnedMesh 继续引用源骨架；必须按 SkeletonUtils.clone 重建引用。
  function cloneRigged(source) {
    const cloned = source.clone(true);
    const sourceLookup = new Map();
    const cloneLookup = new Map();
    function walk(a, b) {
      sourceLookup.set(b, a); cloneLookup.set(a, b);
      for (let i = 0; i < a.children.length; i++) walk(a.children[i], b.children[i]);
    }
    walk(source, cloned);
    cloned.traverse(function (node) {
      if (!node.isSkinnedMesh) return;
      const sourceMesh = sourceLookup.get(node);
      const sourceBones = sourceMesh.skeleton.bones;
      node.skeleton = sourceMesh.skeleton.clone();
      node.bindMatrix.copy(sourceMesh.bindMatrix);
      node.skeleton.bones = sourceBones.map(function (bone) { return cloneLookup.get(bone); });
      node.bind(node.skeleton, node.bindMatrix);
      // morph 权重数组也按实例分离，避免一个座位的表情带动所有同角色座位。
      if (sourceMesh.morphTargetInfluences) node.morphTargetInfluences = sourceMesh.morphTargetInfluences.slice();
      if (sourceMesh.morphTargetDictionary) node.morphTargetDictionary = Object.assign({}, sourceMesh.morphTargetDictionary);
    });
    return cloned;
  }

  function adapt(object3D, boneMap, options) {
    const map = boneMap || {};
    const opts = options || {};
    const model = cloneRigged(object3D);
    // 与数字人一致的外层结构：group 负责座位朝向/缩放，actionRoot 负责坐站与重心增量。
    const group = new T.Group();
    const actionRoot = new T.Group();
    group.add(actionRoot); actionRoot.add(model);
    const bones = {};
    const STD = Object.keys(BONE_ALIASES).concat(
      ['Left', 'Right'].reduce(function (acc, side) {
        ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'].forEach(function (f) {
          for (let s = 1; s <= 3; s++) acc.push(side + f + s);
        });
        return acc;
      }, []));
    Object.keys(map).forEach(function (std) { bones[std] = findBone(group, map[std]); });
    STD.forEach(function (n) { if (!bones[n]) bones[n] = resolveBone(group, n, null); });

    // ★ 先摘掉 Rocketbox GLB 自带的 `Bip01` 空壳节点（2026-11-23）：
    //   GLB 根下有一个与人体骨架同名的 `Bip01` 空 Object3D，里面挂着一对 17 骨骼的 RiggedHand
    //   （人体自带的旧手，整体 scale≈0.01，位置在座位正前方的桌面处）。
    //   它会被 findBone('Bip01') 命中、被骨骼遍历算进去，也会被当作「旧手」留在场景里 ——
    //   表现在第一人称是：镜头前 9cm 横着一块肉色网格，把整个牌桌糊成一团黑。
    //   这里直接移除该空壳（正式人体的蒙皮网格不受影响，它们挂在 Bip01_Pelvis 之下）。
    (function stripBip01Shell() {
      const junk = [];
      // 注意：人体蒙皮网格本身就是挂在 `<素材名>`（如 m005_hipoly_81_bones_opacity）节点下的，
      //   而该节点又挂在根 `Bip01` 之下 —— 所以只能摘「不含正式蒙皮、只挂着人体自带旧手」的
      //   那个空壳 Bip01，绝不能按名字把带蒙皮的父节点连带删掉（会把整个人删没）。
      model.traverse(function (o) {
        if (o.name !== 'Bip01') return;
        let hasMainMesh = false;
        o.traverse(function (c) {
          if (!c.isSkinnedMesh) return;
          const nb = (c.skeleton && c.skeleton.bones) ? c.skeleton.bones.length : 0;
          if (nb > 40) hasMainMesh = true;
        });
        if (!hasMainMesh) junk.push(o);
      });
      junk.forEach(function (o) { if (o.parent) o.parent.remove(o); });
    })();
    // ★ 只统计「正式人体」的蒙皮数量，用于判定 是否走正式骨架（isRigged）。
    //   不能把 scene 里所有 SkinnedMesh 都算进来：Rocketbox GLB 自带 `Bip01` 空壳节点，
    //   里面挂着一对 17 骨骼的 RiggedHand（人体自身的旧手，缩放 0.01）；
    //   一旦把它算进 nSkinned，已经切换到正式骨架的座位会被误判成「仍在用旧手」，
    //   于是又多生成一对代理手 → 第一人称眼前出现第三只手（2026-11-23 排查）。
    let tri = 0, nMesh = 0, nSkinned = 0, nBonesFound = 0, morphCount = 0;
    let skeleton = null;
    const morphMeshes = [];
    group.traverse(function (o) {
      if (!o.isMesh) return;
      nMesh++;
      if (o.geometry) tri += o.geometry.index ? o.geometry.index.count / 3 :
        (o.geometry.getAttribute('position') ? o.geometry.getAttribute('position').count / 3 : 0);
      o.castShadow = true; o.receiveShadow = true;
      o.frustumCulled = false;   // 坐/站/跳舞超出静态包围球时也不能被误剔除
      if (o.isSkinnedMesh) {
        // 只排除「Rocketbox GLB 空壳 Bip01 下的旧手」：17 骨骼、无骨骼名映射。
        //   正式人体的蒙皮网格本身也挂在同名 `Bip01` 节点下，不能一看到 Bip01 就跳过，
        //   否则正式模型会被判成「没有蒙皮」→ 整条正式通道全部被拒（2026-11-23 排查）。
        let shellHand = false;
        for (let q = o; q && q !== group; q = q.parent) {
          if (q.name !== 'Bip01') continue;
          const nb = (o.skeleton && o.skeleton.bones) ? o.skeleton.bones.length : 0;
          if (nb > 0 && nb < 40) shellHand = true;
          break;
        }
        if (!shellHand) { nSkinned++; if (!skeleton && o.skeleton) skeleton = o.skeleton; }
      }
      if (o.morphTargetInfluences && o.morphTargetDictionary) {
        morphMeshes.push(o);
        morphCount = Math.max(morphCount, o.morphTargetInfluences.length);
      }
    });
    Object.keys(bones).forEach(function (k) { if (bones[k]) nBonesFound++; });
    const missingBones = STD.filter(function (n) { return !bones[n]; });
    group.updateMatrixWorld(true);
    const bindQ = {}, bindWorldQ = {};
    Object.keys(bones).forEach(function (k) {
      if (!bones[k]) return;
      bindQ[k] = bones[k].quaternion.clone();
      bindWorldQ[k] = bones[k].getWorldQuaternion(new T.Quaternion());
    });
    // ★ 判定「是否已是正式人体」改用几何特征，而不是 SkinnedMesh 计数（2026-11-23）：
    //   Rocketbox GLB 的 scene 根下有个叫 `Bip01` 的空壳节点，里面挂着一对 17 骨骼的 RiggedHand
    //   （人体自带的旧手，scale≈0.01）。只要模型里还有这两个对象，按「nSkinned>0」判就会把
    //   正式人体误判成「只有旧手」→ 座位又生成一对代理手 → 第一人称眼前出现第三只手。
    //   正式人体的特征是完整手指骨骼（LeftIndex1…）与 175 个面部 morph，这两项才是契约本身。
    //   nSkinned 已在上面排除了「挂在 Bip01 空壳下的旧手」，所以这里只判主干是否齐备。
    //   手指是否分节交给 loadRigged 单独把关（它才是对外承诺「可骨骼级捏牌」的入口）。
    group.userData.isOfficialModel = true;
    group.userData.isRigged = nSkinned > 0 && !!skeleton && missingBones.length === 0;
    return { group: group, bones: bones, rigid: false, isOfficialModel: true,
      skeleton: skeleton, skinnedMeshCount: nSkinned, boneCount: nBonesFound,
      triangleCount: Math.round(tri), meshCount: nMesh,
      morphMeshes: morphMeshes, morphCount: morphCount, missingBones: missingBones,
      bindQ: bindQ, bindWorldQ: bindWorldQ, animations: opts.animations || [],
      assetId: opts.assetId || null, actionRoot: actionRoot, model: model };
  }

  // ---- 写实 PBR 数字人（单 mesh）：group → actionRoot → fit → mesh ----
  function makeDigitalPerson(role, entry) {
    const group = new T.Group();
    const actionRoot = new T.Group();   // 动作增量层（applyAction 只改这里）
    const fit = new T.Group();          // 尺度/落地校正层
    group.add(actionRoot); actionRoot.add(fit);
    group.userData.isOfficialModel = true;
    group.userData.isDigitalHuman = true;

    const person = {
      group: group, actionRoot: actionRoot, fit: fit,
      bones: null, rigid: true, isOfficialModel: true,
      role: role, triangleCount: 0, meshCount: 0,
      _filled: false,
      fill: function (e) {
        if (!e || person._filled) return person;
        // 本轮：把静态单 mesh 升级为 SkinnedMesh + 独立 Humanoid 骨架，
        // bind pose 就是模型原始坐姿 → 静止外观与原来完全一致，但全身关节可被驱动。
        const RB = window.RiggedBody;
        const geo = e.geometry, mat = e.material;
        let m, rig = null;
        // 图生 3D 模型烘焙后脚在 y=0、头顶 y≈1.0；
        // 放大到坐姿真实尺寸（臀部落椅面 y≈0.5、上半身露在桌沿之上）
        fit.scale.setScalar(1.52);
        if (RB && geo.getAttribute('skinIndex')) {
          geo.computeBoundingBox();
          // v2：骨架从 geometry.userData.rigLayout（姿态感知自动提取）构建，
          // 骨骼位置与「坐姿烘焙后」的真实几何一致，不再用写死的站立比例。
          rig = RB.createSkeleton(geo);
          m = new T.SkinnedMesh(geo, mat);
          m.name = 'DigitalHumanRig_' + role;
          m.add(rig.root);                 // 骨架根挂到 mesh 下，随人物整体变换
          fit.add(m);
          // 必须在完整层级下刷新世界矩阵后 bind()：bind() 不带 bindMatrix 时会
          // 自动 calculateInverses()（boneInverses），保证 bind pose 顶点零位移。
          group.updateMatrixWorld(true);
          m.bind(rig.skeleton);
          // v2：双四元数蒙皮（主材质 + 阴影深度/距离材质同步注入），
          // 关节大角度扭转保持体积；与 Fresnel 边缘光注入链式叠加，互不覆盖。
          if (RB.installDQS) RB.installDQS(m, mat);
          rig.role = role;              // 调试/回归：按角色定位骨架实例
          person.rig = rig;
          person.bodyRig = rig;
        } else {
          m = new T.Mesh(geo, mat);
          m.name = 'DigitalHuman_' + role;
          fit.add(m);
        }
        m.castShadow = true; m.receiveShadow = true;
        person.triangleCount = e.triangleCount;
        person.meshCount = 1;
        person._filled = true;
        return person;
      },
    };
    if (entry) person.fill(entry); else pending.add(person);
    return person;
  }

  function hydrateAll() {
    pending.forEach(function (p) {
      const e = digital.get(p.role);
      if (e) { p.fill(e); pending.delete(p); }
    });
  }

  function makeGLTFLoader() {
    if (!window.GLTFLoader) throw new Error('未加载 GLTFLoader');
    const loader = new window.GLTFLoader();
    if (window.MeshoptDecoder) loader.setMeshoptDecoder(window.MeshoptDecoder);
    return loader;
  }
  function loadOfficial(role, url) {
    return new Promise(function (resolve, reject) {
      makeGLTFLoader().load(url, function (gltf) {
        // 先注册源模型；每个座位 instantiate() 时再做独立 Skeleton 克隆。
        registry.set(role, { object3D: gltf.scene || gltf, boneMap: null,
          animations: gltf.animations || [], options: { assetId: 'rocketbox:' + role } });
        // 资产契约：不只是「有骨架」，必须完整覆盖主干与五指分节。
        const probe = adapt(gltf.scene || gltf, null, { animations: gltf.animations || [] });
        // 契约与 loadRigged 保持一致：主干齐备 + 分节手指骨骼 ≥20 + 面部 morph ≥150。
        const FKEYS = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'].reduce(function (acc, f) {
          [1, 2, 3].forEach(function (seg) { ['Left', 'Right'].forEach(function (side) { acc.push(side + f + seg); }); });
          return acc;
        }, []);
        const probeFingers = FKEYS.filter(function (n) { return !!probe.bones[n]; }).length;
        if (!probe.group.userData.isRigged || probe.morphCount < 150 || probeFingers < 20) {
          registry.delete(role);
          reject(new Error(role + ' 正式模型契约不达标（finger=' + probeFingers + '/30 morph=' + probe.morphCount +
            ' rigged=' + probe.group.userData.isRigged + ' 缺失=' + (probe.missingBones || []).slice(0, 8).join(',') + '）'));
          return;
        }
        registry.get(role).morphCount = probe.morphCount;
        registry.get(role).boneCount = probe.boneCount;
        resolve(role);
      }, undefined, reject);
    });
  }
  function preload() {
    if (preloadPromise) return preloadPromise;
    if (!T) return Promise.resolve({ loaded: [] });
    // 只预加载「基础 8 角色」（ASSETS 的键）。角色池扩到 20 后若全量预加载，
    // 首屏要下载 40MB GLB，进游戏要等十几秒。新增角色改走 ensureRole() 按需加载：
    // 座位首次用到谁就加载谁，加载完 Scene3D.reset() 重建座位。
    const roles = Object.keys(ASSETS);
    // 先并行加载正式 GLB；只有失败的角色才下载旧 .rmesh 回退，避免重复构建程序骨架。
    preloadPromise = Promise.all(roles.map(function (role) {
      return loadOfficial(role, RIGGED_ASSETS[role]).then(function () {
        return { role: role, official: true };
      }).catch(function () { return { role: role, official: false }; });
    })).then(function (results) {
      const RM = window.RealisticModel;
      const fallback = results.filter(function (r) { return !r.official; });
      if (!RM) return results;
      return Promise.all(fallback.map(function (r) {
        return RM.load(ASSETS[r.role], { role: r.role }).then(function (e) {
          digital.set(r.role, e); RM.register(r.role, e); return r;
        }).catch(function () { return r; });
      })).then(function () { return results; });
    }).then(function (results) {
      hydrateAll();
      const loaded = results.filter(function (r) { return r.official || digital.has(r.role); })
        .map(function (r) { return r.role; });
      // 正式模型在座位创建后才异步就绪：统一重建一次，确保座位切换到正式骨架实例。
      if (window.Scene3D && window.Scene3D.reset) window.Scene3D.reset();
      if (window.Scene3D && window.Scene3D.onModelsReady) window.Scene3D.onModelsReady(loaded);
      return { loaded: loaded, official: results.filter(function (r) { return r.official; }).map(function (r) { return r.role; }) };
    });
    return preloadPromise;
  }

  // ---- 按需加载（角色池扩充到 20 之后，除基础 8 人外都走这里）----
  // 为什么不做全量预加载：20 个 GLB 合计 40MB，全量预加载会让「进游戏」卡十几秒，
  // 而一局最多 9 个座位、实际只会用到其中不到一半。改成「座位首次用到谁就加载谁」。
  // 防重入：同一 role 并发请求只发一次（createSeat 每帧都可能调 instantiate）。
  const roleLoading = new Map();    // role -> Promise<boolean>
  function ensureRole(role) {
    if (!role) return Promise.resolve(false);
    if (registry.has(role)) return Promise.resolve(true);
    if (!RIGGED_ASSETS[role]) return Promise.resolve(false);   // 不认识的 role，交给上层兜底
    if (roleLoading.has(role)) return roleLoading.get(role);
    const p = loadOfficial(role, RIGGED_ASSETS[role]).then(function () {
      // 加载完成 → 通知场景重建座位，把「占位空壳」换成正式骨架实例
      if (window.Scene3D && window.Scene3D.reset) window.Scene3D.reset();
      return true;
    }).catch(function (e) {
      if (typeof console !== 'undefined') console.warn('[CharacterProvider] 按需加载失败', role, e && e.message);
      roleLoading.delete(role);   // 失败允许重试（下次建座再试一次）
      return false;
    });
    roleLoading.set(role, p);
    return p;
  }
  function ensureRoles(list) {
    const uniq = (list || []).filter(function (r, i, a) { return a.indexOf(r) === i; });
    return Promise.all(uniq.map(ensureRole));
  }

  window.CharacterProvider = {
    SPEC: SPEC,
    ASSETS: ASSETS,
    preload: preload,
    hydrateAll: hydrateAll,
    /** 同步创建角色实例；正式 Humanoid 优先，否则写实数字人（未加载时留空，加载后自动回填）。 */
    instantiate: function (role) {
      if (registry.has(role)) {
        const r = registry.get(role);
        return adapt(r.object3D, r.boneMap, Object.assign({}, r.options || {}, { animations: r.animations || [] }));
      }
      // 角色池 20 个不全量预加载：这里顺手发起「按需加载」，加载完自动重建座位。
      // 返回的空壳 person 由 createSeat 先占位（0.42m 高），不会出现浮空半米的人。
      ensureRole(role);
      return makeDigitalPerson(role, digital.get(role) || null);
    },
    /** 按需确保若干角色已加载（进房间前可先 await，避免首帧空位）。 */
    ensureRole: ensureRole,
    ensureRoles: ensureRoles,
    /** 该 role 是否已就绪（回归测试与 UI 用于判断是否需要等待）。 */
    isReady: function (role) { return registry.has(role) || digital.has(role); },
    /** 注册正式 Humanoid 模型（已载入的 Object3D）。 */
    register: function (role, object3D, boneMap, options) {
      registry.set(role, { object3D: object3D, boneMap: boneMap || null,
        animations: (options && options.animations) || [], options: options || {} });
      return true;
    },
    /** 便捷加载：任意带 load(url, onLoad) 的加载器（GLTFLoader / FBXLoader）。 */
    loadGLB: function (role, url, loader, boneMap) {
      return new Promise(function (resolve, reject) {
        loader.load(url, function (gltf) {
          window.CharacterProvider.register(role, gltf.scene || gltf, boneMap);
          resolve(window.CharacterProvider.status());
        }, undefined, reject);
      });
    },
    /**
     * 一键接入「带 Rig 的正式模型」：传入已载入的 glTF/FBX Object3D（含 SkinnedMesh + Skeleton）。
     * 会自动识别骨架、映射标准骨骼名（含五指分节），注册后重建座位即可骨骼级捏牌。
     * 用法：CharacterProvider.loadRigged('fan', gltf.scene);  // 之后 replaceAll()
     * @returns {{ok:boolean, rigged:boolean, skinnedMeshCount:number, boneCount:number}}
     */
    /**
     * 从 URL 直接加载「带 Rig 的正式 GLB 模型」并接入（需页面引入 vendor/GLTFLoader.umd.js）。
     * 用法：await CharacterProvider.loadRiggedGLB('fan', 'models/fan_rig.glb');
     * 资产规格见 SPEC（Humanoid Rig + 五指分节 + SkinnedMesh）。
     */
    loadRiggedGLB: function (role, url, options) {
      const opts = options || {};
      return new Promise(function (resolve, reject) {
        if (!window.GLTFLoader) return reject(new Error('未加载 vendor/GLTFLoader.umd.js'));
        makeGLTFLoader().load(url, function (gltf) {
          const res = window.CharacterProvider.loadRigged(role, gltf.scene || gltf, opts.boneMap,
            Object.assign({}, opts, { animations: gltf.animations || [] }));
          resolve(res);
        }, undefined, function (e) { reject(e); });
      });
    },
    loadRigged: function (role, object3D, boneMap, options) {
      if (!object3D) return { ok: false, reason: 'object3D 为空' };
      const a = adapt(object3D, boneMap || {}, options || {});
      // 契约：真正「可骨骼级捏牌」的模型必须有分节手指骨骼（拇指/食指/中指/无名/小指 × 3 节 × 双手 = 30）。
      //   旧 .rmesh 回退模型也有完整骨架，但没有分节手指，不能当正式人体注册
      //   （否则座位不会生成代理手，又没有真手可动 → 第一人称看不见手）。
      const fingerKeys = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'].reduce(function (acc, f) {
        [1, 2, 3].forEach(function (seg) { ['Left', 'Right'].forEach(function (side) { acc.push(side + f + seg); }); });
        return acc;
      }, []);
      const fingerBones = fingerKeys.filter(function (n) { return !!a.bones[n]; }).length;
      if (fingerBones < 20) {
        return { ok: false, rigged: false, reason: '分节手指骨骼不足（' + fingerBones + '/30）', fingerBones: fingerBones };
      }
      if (!a.group.userData.isRigged) return { ok: false, rigged: false,
        reason: '缺少完整骨架或必需骨骼', missingBones: a.missingBones };
      window.CharacterProvider.register(role, object3D, boneMap || null, options || {});
      registry.get(role).morphCount = a.morphCount || 0;
      registry.get(role).boneCount = a.boneCount || 0;
      const out = { ok: true, rigged: true,
        skinnedMeshCount: a.skinnedMeshCount || 0, boneCount: a.boneCount || 0,
        morphCount: a.morphCount || 0, missingBones: a.missingBones };
      if (window.Scene3D && window.Scene3D.reset) window.Scene3D.reset();
      if (window.Scene3D && window.Scene3D.rerender) window.Scene3D.rerender();
      return out;
    },
    has: function (role) { return registry.has(role) || digital.has(role); },
    unregister: function (role) { registry.delete(role); digital.delete(role); },
    /** 一键替换全部角色为正式模型：重建座位即可生效，无需重绑动画。 */
    replaceAll: function (entries) {
      if (entries) Object.keys(entries).forEach(function (role) {
        window.CharacterProvider.register(role, entries[role].object3D, entries[role].boneMap);
      });
      if (window.Scene3D && window.Scene3D.reset) window.Scene3D.reset();
      if (window.Scene3D && window.Scene3D.rerender) window.Scene3D.rerender();
      return window.CharacterProvider.status();
    },
    status: function () {
      return {
        registered: Array.from(registry.keys()),
        officialCount: registry.size,
        digitalRoles: Array.from(digital.keys()),
        digitalCount: digital.size,
        usingTempPreview: false,       // 已不再是灰模
        usingDigitalHuman: digital.size > 0,
        // 带 Rig 的正式模型通道状态
        riggedHandAvailable: !!(window.RiggedHand && window.RiggedHand.create),
        riggedHandBoneCount: 17,       // 腕 + 掌 + 五指×3 节（仅 .rmesh 回退使用）
        officialRiggedCount: registry.size,
        officialMorphCounts: (function () { const o = {}; registry.forEach(function (r, role) {
          o[role] = r.morphCount || 0;
        }); return o; })(),
        spec: SPEC,
      };
    },
  };
})();
