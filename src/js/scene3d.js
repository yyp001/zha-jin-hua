// 炸金花（江油民间版）—— 写实 3D 牌桌场景（Three.js / WebGL）
//
// 本次返工（对照「指令2」）：
//  ✓ 删除上一版全部灰模 / stylized 人形，5 个角色换成图生 3D 的写实 PBR 数字人
//    （完整坐姿人体、12 万三角面、BaseColor/Normal/MetalRough 贴图；非 Billboard / 非简化几何体）
//  ✓ 椭圆绿呢桌 / 椅子 / 3D 扑克牌 / 拖拽旋转相机 + 滚轮缩放 全部保持不动
//  ✓ 桌面呢绒、木纹桌沿、皮革座椅 PBR 材质；接触阴影贴片、PMREM 环境反射、ACES、软阴影
//  ✓ 保留玩法、数值、局内文案、顶部合规横幅（Screen Space 浮层）
//  ✗ 图生 3D 产出静态单 mesh（无 Humanoid Rig / BlendShape）；动作由整体姿态变换驱动，
//    正式带骨骼模型经 CharacterProvider 一键替换后由 Animator 骨骼接管。
(function () {
  'use strict';
  const T = (typeof window !== 'undefined') ? window.THREE : null;
  const CP = (typeof window !== 'undefined') ? window.CharacterProvider : null;

  // 道具/家具相对人物比例优化（2026-11-22）：
  //   只缩「水平尺度 + 道具本体」，高度基准（桌面 0.91 / 椅面 0.54 / 人物坐姿 1.52）完全不动，
  //   保证坐姿落椅、手能够到牌、不破坏已验收的几何关系。人物尺寸一律不碰。
  // 桌面面积再收一档（2026-11-23 用户要求「缩小桌子面积」）：
  //   0.78→0.67 意味着桌面椭圆面积再降约 26%，座位环同比内收，
  //   椅前沿与桌沿的相对间隙保持等比不变（椅桌不会互相穿插），
  //   而人物/椅面/桌面高度基准一律不动 —— 视觉结果是「桌子更小、人物更饱满」。
  const FURN_SCALE = 0.67;   // 桌面长短轴、座位环半径、桌腿、桌心/底池平面坐标
  const CHAIR_SCALE = 0.82;  // 椅子宽/深/腿距（高度不动，仍要坐人）
  const CARD_SCALE = 0.18;   // 扑克牌本体宽高与牌间距（2026-11-22 再缩一半：0.36→0.18）
  const CHIP_SCALE = 0.18;   // 杯托等家具的比例基准（保持不动）；筹码尺寸改用下方独立常量
  const CARD_THICK = 0.014 * (CARD_SCALE / 0.36);
  // ★ 筹码放大 + 接入现成 CC0 3D 模型（2026-11-28 用户反馈「始终没有筹码效果」）：
  //   旧实现半径仅 0.0207（比扑克牌 0.054 还窄）、厚度按旧 SCALE 缩到 0.014，
  //   第一人称斜俯视下就是几个米粒大的白点 —— 这才是「看不到筹码」的真正根因。
  //   现将半径放大到 0.046（直径 0.092，约为牌宽的 1.7 倍，接近真实赌桌筹码观感），
  //   厚度取薄筹码比例 0.010；并改用现成 CC0 模型 models/poker_chip.glb 的圆盘几何
  //   （Polygonal Mind，CC0；80 面低模圆盘，直径/厚≈12:1，正是赌场筹码比例；原 logo 贴图弃用）。
  //   CHIP_SCALE 仍保持 0.18，仅供 makeMetalCup 的杯托比例使用，避免杯托跟着失真。
  const CHIP_H = 0.010;          // 筹码币身厚度（厚径比≈0.11）
  const CHIP_BAND_R = 0.0030;    // 侧环带半径
  const CHIP_INNER_R = 0.0021;   // 内圈细白环半径
  const CHIP_CAP_H = 0.0022;     // 顶面白色圆心厚度
  const FLY_CHIP_R = 0.046;      // 飞行筹码半径（与桌面筹码同尺寸，看得见飞行轨迹）
  const FLY_CHIP_H = 0.010;      // 飞行筹码厚度
  // 人物相对桌椅偏小：统一放大人物（2026-11-25 用户反馈）。
  //   只放大人物、不碰桌椅/牌/筹码的既有比例；桌椅尺寸与落座基准（臀底对齐椅面）完全不动。
  //   两分支（正式 Rig / 程序化角色）共用同一增益，保证换模型时观感一致。
  //   1.18 → 坐姿头顶约 1.65→1.91，第一人称眼高约 1.66（仍 < clamp 上限 1.80，不会回退 1.42）。
  //   ★ 2026-11-28：1.18 → 1.24（再大 5%），配合椅子降低后「人块头更大但坐得更沉」的观感。
  //   眼高随之约 1.74，仍远低于 clamp 上限（1.80×1.24≈2.23），不会回退到 1.42。
  //   要再大/再小只改这一个数；上限受眼高 clamp 约束，超过约 1.34 需同步放宽该 clamp。
  const PERSON_SIZE_GAIN = 1.24;

  // 角色池：与服务端 ROLE_IDS / db.VALID_ROLES 一致（2026-12-05 扩充 7 → 19）
  const ROLE_IDS = [
    'fan', 'yue', 'aguo', 'xin', 'yang', 'dan', 'xiong',
    'qiang', 'you', 'zheng', 'hang', 'lin', 'sanye',
    'yaomei', 'bai', 'mei', 'xiaofang', 'cuihua', 'lajiao',
  ];
  // 椅背金属饰条：低饱和暖金属色系（禁止高饱和卡通配色），仍保留座位号区分度
  const SEAT_RING = [0xb99a5b, 0x8e9a8c, 0xa9806f, 0x8c9b86, 0x9a8ca4, 0xc0a670];

  let has3D = false;
  let canvas = null, scene = null, camera = null, renderer = null;
  // ★ 手机端稳定性（2026-12-05）：WebGL 上下文丢失 + 页面切后台的状态。
  //   contextLost=true 时暂停渲染，等浏览器恢复上下文（Three.js 会自行重建 GPU 资源）后继续；
  //   pageHidden=true 时暂停 rAF，避免后台持续吃 GPU 被安卓 WebView 杀进程（「卡退出去」）。
  let contextLost = false, pageHidden = false;
  let _ctxListenersBound = false;
  // 第一人称：fpCamera 位于「我」座位眼睛处朝桌心；pipCamera 位于「我」前方看脸，用于左下角画中画。
  let fpCamera = null, pipCamera = null;
  // 默认第一视角：玩家坐在自己座位上、以自己双眼看牌桌（左下角画中画看自己的脸）。
  //   仍可通过「👁 视角」按钮切回第三人称全景轨道。
  let firstPerson = true;
  // 第一人称俯角（2026-11-23 重新标定，逐档截图 + fpHandScreen 双验证）。
  //   ★ 关键认知：相机固定在眼位，**低头 = 把视线从手上移开**，所以「越低头手越进画面」是错的。
  //   实测（眼高 1.42 / 视点前移 0.12 / 坐姿缩放 1.30）：
  //     俯角 -0.10 → 双手 NDC y≈1.25（出画上沿）
  //     俯角 -0.12 → 0.73（落在画面下部，双手搭在桌沿与牌位之间，牌在正中）← 选定
  //     俯角 -0.20 → 1.83（已出画）
  //   取 -0.12（≈6.9°）：牌桌主体、自己双手、桌心牌全在一个画面里，最接近真人坐姿平视略低头。
  // 第一人称默认俯角（弧度）。★ 2026-11-23 第十版：-0.12 → -0.30（≈17°）。
  //   落座基准修好、手臂真正落到桌面之后，镜头必须适度低头才能把「自己的双手」收进画面下部；
  //   -0.12 时双手 NDC y≈-1.0（刚好压着下沿出画），-0.30 → NDC y≈-0.59，稳稳落在画面里。
  //   再往下压（-0.36 以下）会看不到对家，牌桌的社交感就没了，所以取 -0.30 这个平衡点。
  // ★ 2026-11-29：用户要求「手机端和电脑端第一人称镜头往下一点」，-0.30 → -0.42（≈24°）。
  //   逐档实测（xvfb + SwiftShader，fpHandScreen 双验证）：-0.30 双手 NDC y≈-1.07（在画面外），
  //   -0.38 手机端 y≈-0.89 刚好入画，-0.45 桌面端 y≈-0.89 稳定入画。取 -0.42 兼顾两端，
  //   双手稳定落在画面下部、牌桌与对家仍在画内。俯角只影响取景，不碰相机位置/人物/手模型。
  let FP_PITCH_DEFAULT = -0.42;
  // 视点前移量：坐姿脸在座位后缘，不前移镜头会卡在自己胸口/双臂之间，前臂横穿画面。
  //   实测前移量与手部 NDC y：0.06 → 1.88；0.12 → 1.90（再往后单调出画）。
  const FP_FWD = 0.12;
  // ★ 第一人称镜头的有效前后位移（2026-11-23 第十版标定）：
  //   前九版一直在往前推（+0.12 视点前移 + FP_EYE_FWD），目的是「越过自己的手看牌桌」。
  //   但落座修好之后肩点降到 1.33m、手臂真的落到桌面上，前推反而把镜头怼到手腕前 0.10m 处 ——
  //   横向 0.24m 的偏移在 66° 视锥里被放大成 NDC 2.3，双手永远在画外（实测 ±1.5~±5.4）。
  //   现在改为「略退到座位中线后侧」：镜头在胸口正上方，双手从画面下方自然伸入桌面，
  //   这才是第一人称牌桌该有的构图。
  //   ★ 2026-11-25 微调：-0.10 → -0.06（往前 4cm）。用户反馈「手臂有空的部分、镜头往前一点」。
  //     逐档实拍标定（fwd × near × clipRadius）：
  //       -0.10 手在 NDC y≈-0.74，袖子完整但手偏下偏远、双手之间空桌面偏大；
  //       -0.06 手抬到 y≈-0.66，更贴近牌位、空桌面收窄，袖子仍完整（实测无破洞）；
  //       -0.04 及更前 → 近裁剪面(near 0.44)会把袖口内侧切出肉色破洞，手臂出现"空的一块"；
  //       near 降到 0.40 以下 → 未看牌时胸口/领带漏进画面（球形裁剪来不及切）。
  //     故取 -0.06 为「前移可见、且两种持牌状态都无破洞/不漏躯干」的安全上限。near 保持 0.44 不动。
  const FP_EYE_FWD_LANDSCAPE = -0.06;
  // 标定用覆盖值（null = 用默认常量）。见 Scene3D.fpSetCam。
  let fpCamFwdOverride = null, fpCamEyeOverride = null;
  // 网格分组方案版本号（网格名单随坐姿缩放重算，缓存失效用）
  const FP_PLAN_VER = 3;
  // 第一人称视场：2026-11-23 由 66° 收到 52°。
  //   Why：手在眼前只有 0.35~0.45m，66° 广角下双手正好卡在画面上沿之外（NDC y≈1.4~1.8）；
  //   收窄到 52°（相当于 40mm 等效焦段）后，同样的手位落到 NDC y≈0.6~0.9，即画面下部，
  //   同时桌心牌、对面三位玩家仍然完整在画内 —— 这是真人坐姿的取景范围。
  const FP_FOV = 66;
  // 第一人称近裁剪面（米）：裁掉贴在自己身上的躯干/衣领，保留双手与桌面。
  const FP_NEAR = 0.44;
  const FP_PITCH_BASE = -0.085;                   // 只用于调试/复位，实际俯角见 FP_PITCH_DEFAULT
  // 第一人称眼高在「头部网格包围盒」里的高度比例（实测 0.31 落在鼻根/眼球）
  const FP_EYE_IN_HEAD = 0.31;
  // 视点相对「自己头部网格前沿」的最小净空（米）。低于它相机就钻进了自己的头壳里 → 整屏黑。
  const FP_HEAD_CLEAR = 0.05;
  // 眼位额外前推：手在眼前 0.3~0.45m，眼位不动的话双手会顶在画面上沿（NDC y>1），
  //   推到 0.25~0.31m 后双手落回画面下部。
  const FP_EYE_FWD = 0.13;
  // 视线注视点额外压低：俯角是「相对于眼位的水平线」往下看多少，与眼位前推量正交，
  //   单独扫俯角会出现「前推后手全跑到画面上沿之上」的失效区间，只能配合俯角抬正才能收回来。
  const FP_LOOK_EXTRA = 0.10;
  // 手里有牌时额外低头量（弧度）。0.26 ≈ 15°：牌从画面下沿升到画面下部 1/3。
  const FP_HOLD_LOOK = 0.26;
  let fpYaw = 0, fpPitch = FP_PITCH_DEFAULT;
  const PIP = { w: 300, h: 196, margin: 16, top: null };  // 画中画像素尺寸与边距（CSS 像素）；top 非 null = 左上角锚定
  // ★ 2026-11-29：本人视角镜头（画中画）改为「仅动作/表情面板打开时随动带出」。
  //   三端默认常驻会遮挡牌桌主体（用户反馈），改为按需显示：面板开→显示，面板关→隐藏。
  //   这里只控制 WebGL scissor 渲染 + CSS 金框显隐，不动相机、不动第一人称、不动人物。
  let pipReveal = false;
  const seats = new Map();
  let labelsRoot = null, tableGroup = null, potGroup = null, dealerSeat = null, dealerEffW = 0;
  let casinoGroup = null, metalCupMat = null, floorGlowTex = null;
  let centerGroup = null;                 // 桌心：金线圆角下注框 + 3 张牌展示位
  let dealCards = [], pendingDeal = false, dealFrozen = null; // 发牌动画中的飞行牌（视觉层，不改玩法数据）
  // 站起来跳舞：按 pid 记录的持续状态（不是一次性动作），start 用于节拍与站起渐变
  const dancing = new Map();
  // 视觉验收：把某个动作冻结在指定包络 w（0~1），正常玩法恒为 null
  let frozenAction = null;
  let stateCache = null, myIdCache = null;
  let raf = 0, seq = 0;

  // 指令5复优化 · §7 构图：沿用 FOV 37° / 俯角≈26°，相机后撤到能完整容纳「3 人 + 荷官」，
  // 让左右玩家的头颈肩臂手全部入画（不再被画面左右边缘裁掉），桌+人占画面 75–85%。
  let azimuth = 0.0, elevation = 0.46, distance = 9.7;
  // ---------- 画面缩放 ----------
  // 统一用一个归一化倍率 zoomLevel：1 = 默认构图，>1 画面更大（拉近），<1 更小（拉远）。
  //   · 第一人称：相机固定在眼位，只能改 FOV（视角变窄 = 放大，且不会穿模）；
  //   · 第三人称：改轨道距离（相机靠近 = 放大）。
  // 两种模式共用同一倍率区间，所以 ＋/－ 按钮和双指捏合的手感一致；
  // 都走真实相机参数，不是把位图拉伸，放大不会变糊。
  const CAM_DIST_MIN = 5.2, CAM_DIST_MAX = 16, CAM_DIST_DEFAULT = 9.7;
  const ZOOM_MIN = 0.62, ZOOM_MAX = 1.45;
  let zoomLevel = 1;
  function clampDistance(d) { return Math.max(CAM_DIST_MIN, Math.min(CAM_DIST_MAX, d)); }
  function clampZoom(z) { return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z)); }
  // 把当前 zoomLevel 落到实际相机上
  function applyZoomLevel() {
    if (firstPerson) {
      if (fpCamera) {
        // 66° 基准：×1.45 → ≈45°（明显推近）；×0.62 → ≈88°（广角拉远）。夹紧防鱼眼畸变。
        fpCamera.fov = Math.max(34, Math.min(88, FP_FOV / zoomLevel));
        fpCamera.updateProjectionMatrix();
      }
    } else {
      distance = clampDistance(CAM_DIST_DEFAULT / zoomLevel);
      updateCamera();
    }
  }
  function setZoomLevel(z) {
    zoomLevel = clampZoom(+z || 1);
    applyZoomLevel(); notifyZoom();
    return zoomLevel;
  }
  // 滚轮/捏合直接改了轨道距离时，把倍率反算回来，保证两种输入不会各说各话
  function syncZoomFromDistance() { zoomLevel = clampZoom(CAM_DIST_DEFAULT / distance); }
  const CAM_TARGET = { x: 0, y: 0.80, z: 0 };

  function canWebGL() {
    try {
      const c = document.createElement('canvas');
      return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
    } catch (e) { return false; }
  }

  // ---------- 写实材质：Canvas 生成纹理（绒面 / 木纹 / 皮革 / 接触阴影 / 环境） ----------
  function canvasTex(w, h, draw, repeatX, repeatY, isColor) {
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    draw(cv.getContext('2d'), w, h);
    const t = new T.CanvasTexture(cv);
    t.wrapS = t.wrapT = T.RepeatWrapping;
    t.repeat.set(repeatX || 1, repeatY || 1);
    t.anisotropy = 8;
    // 颜色贴图必须标为 sRGB，否则被当 linear 解读会整体发白（呢绒/木纹变浅）
    if (isColor) t.colorSpace = T.SRGBColorSpace;
    return t;
  }
  function feltTextures() {
    const color = canvasTex(512, 512, function (x, w, h) {
      x.fillStyle = '#124a34'; x.fillRect(0, 0, w, h);
      // 短绒：随机细密短纤维
      for (let i = 0; i < 24000; i++) {
        const px = Math.random() * w, py = Math.random() * h;
        const l = 1 + Math.random() * 3;
        x.strokeStyle = Math.random() > 0.5
          ? 'rgba(180,225,190,' + (0.02 + Math.random() * 0.06) + ')'
          : 'rgba(3,26,16,' + (0.03 + Math.random() * 0.09) + ')';
        x.lineWidth = 0.7;
        x.beginPath(); x.moveTo(px, py); x.lineTo(px + (Math.random() - 0.5) * 3, py + l); x.stroke();
      }
      // 轻微使用磨损：几处浅色磨亮区
      for (let i = 0; i < 14; i++) {
        const g = x.createRadialGradient(Math.random() * w, Math.random() * h, 2,
                                         Math.random() * w, Math.random() * h, 40 + Math.random() * 60);
        g.addColorStop(0, 'rgba(190,225,195,0.05)'); g.addColorStop(1, 'rgba(0,0,0,0)');
        x.fillStyle = g; x.fillRect(0, 0, w, h);
      }
    }, 3, 2, true);      // 颜色贴图 → sRGB
    const bump = canvasTex(256, 256, function (x, w, h) {
      x.fillStyle = '#808080'; x.fillRect(0, 0, w, h);
      for (let i = 0; i < 16000; i++) {
        x.fillStyle = Math.random() > 0.5 ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.14)';
        x.fillRect(Math.random() * w, Math.random() * h, 1.2, 2.2);
      }
    }, 8, 6);
    return { color: color, bump: bump };
  }
  function woodTexture() {
    return canvasTex(512, 256, function (x, w, h) {
      x.fillStyle = '#5a3418'; x.fillRect(0, 0, w, h);
      for (let i = 0; i < 210; i++) {
        const y = Math.random() * h;
        x.strokeStyle = 'rgba(' + (40 + Math.random() * 60 | 0) + ',' + (20 + Math.random() * 30 | 0) + ',8,'
          + (0.06 + Math.random() * 0.22) + ')';
        x.lineWidth = 0.5 + Math.random() * 2.4;
        x.beginPath(); x.moveTo(0, y);
        x.bezierCurveTo(w * 0.3, y + (Math.random() - 0.5) * 12,
                        w * 0.7, y + (Math.random() - 0.5) * 12, w, y + (Math.random() - 0.5) * 8);
        x.stroke();
      }
      // 清漆高光带
      const g = x.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, 'rgba(255,225,175,0.10)');
      g.addColorStop(0.45, 'rgba(255,255,255,0.02)');
      g.addColorStop(1, 'rgba(0,0,0,0.18)');
      x.fillStyle = g; x.fillRect(0, 0, w, h);
    }, 3, 1, true);      // 木纹颜色贴图 → sRGB
  }
  function leatherTexture() {
    return canvasTex(256, 256, function (x, w, h) {
      x.fillStyle = '#4a3324'; x.fillRect(0, 0, w, h);   // 中明度棕皮：暗绿光下皮纹/软包仍可读
      for (let i = 0; i < 9000; i++) {
        x.fillStyle = Math.random() > 0.5 ? 'rgba(255,225,190,0.035)' : 'rgba(0,0,0,0.10)';
        x.beginPath(); x.arc(Math.random() * w, Math.random() * h, 0.6 + Math.random() * 1.6, 0, 6.28); x.fill();
      }
      // 边缘磨损
      x.strokeStyle = 'rgba(190,150,110,0.14)'; x.lineWidth = 3;
      x.strokeRect(6, 6, w - 12, h - 12);
    }, 2, 2, true);      // 皮革颜色贴图 → sRGB
  }
  function contactShadowTexture() {
    return canvasTex(128, 128, function (x, w, h) {
      const g = x.createRadialGradient(w / 2, h / 2, 4, w / 2, h / 2, w / 2);
      g.addColorStop(0, 'rgba(0,0,0,0.55)');
      g.addColorStop(0.55, 'rgba(0,0,0,0.22)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      x.fillStyle = g; x.fillRect(0, 0, w, h);
    }, 1, 1);
  }
  function buildEnvironment() {
    // PMREM 环境：暖色吊灯 + 蓝紫/洋红赌场辉光，给 PBR 材质真实反射（替代均匀平光）
    // 反射里带赌场冷色 → 木沿/筹码/金属杯/光泽地面都染上厅内冷调，与角色共用同一套光照。
    const equi = canvasTex(512, 256, function (x, w, h) {
      const g = x.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, '#4a4238'); g.addColorStop(0.32, '#231f25');
      g.addColorStop(0.62, '#10131f'); g.addColorStop(1, '#05070f');
      x.fillStyle = g; x.fillRect(0, 0, w, h);
      // 两盏暖色吊灯亮斑（桌心主光来源）
      [0.28, 0.72].forEach(function (u) {
        const rg = x.createRadialGradient(u * w, h * 0.22, 3, u * w, h * 0.22, 70);
        rg.addColorStop(0, 'rgba(255,236,196,0.98)');
        rg.addColorStop(0.3, 'rgba(255,210,150,0.38)');
        rg.addColorStop(1, 'rgba(255,200,140,0)');
        x.fillStyle = rg; x.fillRect(0, 0, w, h);
      });
      // 蓝紫/洋红赌场辉光（让 PBR 反射带冷调）
      const glow = function (u, v, r, col, a) {
        const rg = x.createRadialGradient(u * w, v * h, 2, u * w, v * h, r);
        rg.addColorStop(0, col.replace('A', String(a))); rg.addColorStop(1, col.replace('A', '0'));
        x.fillStyle = rg; x.fillRect(0, 0, w, h);
      };
      glow(0.10, 0.55, 80, 'rgba(70,110,255,A)', 0.30);   // 蓝
      glow(0.50, 0.60, 90, 'rgba(150,70,255,A)', 0.28);   // 紫
      glow(0.90, 0.58, 80, 'rgba(255,70,180,A)', 0.26);   // 洋红
      glow(0.34, 0.50, 60, 'rgba(60,210,255,A)', 0.18);   // 青
      // 底部明亮带（光泽地面反射用）
      const fb = x.createLinearGradient(0, h * 0.7, 0, h);
      fb.addColorStop(0, 'rgba(40,60,90,0)'); fb.addColorStop(1, 'rgba(70,90,140,0.5)');
      x.fillStyle = fb; x.fillRect(0, h * 0.7, w, h * 0.3);
    }, 1, 1, true);      // 环境 equirect → sRGB
    equi.mapping = T.EquirectangularReflectionMapping;
    const pmrem = new T.PMREMGenerator(renderer);
    const env = pmrem.fromEquirectangular(equi).texture;
    scene.environment = env;
    scene.environmentIntensity = 0.45;   // 环境反射不过曝
    pmrem.dispose(); equi.dispose();
  }

  // ---------- 指令6 · §3 赌场室内环境（真实 3D 几何 + 景深虚化，禁止贴附图） ----------
  // 全部为场景几何（scene 级），不触碰任何角色 Prefab / 网格 / 骨骼。
  // 纵深由「距离 + Fog(near 14, far 42)」实现：桌+人在 ~8 内清晰，远景老虎机/霓虹在 14~42 内
  // 被雾渐隐成虚化光斑，背景比桌面暗、不抢主体。真·BokehPass 因离线 r150 UMD 无 postprocessing
  // 插件未引入，以雾+低细节远景层近似（见交付文档「景深」说明，并提供一键换 HDR 环境接口）。
  function emissiveMat(hex, intensity, rough) {
    return new T.MeshStandardMaterial({
      color: 0x050608, roughness: rough == null ? 1.0 : rough, metalness: 0.0,
      emissive: new T.Color(hex), emissiveIntensity: intensity == null ? 2.4 : intensity
    });
  }
  function floorGlowTexture() {
    return canvasTex(256, 256, function (x, w, h) {
      const g = x.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2);
      g.addColorStop(0, 'rgba(255,255,255,0.9)');
      g.addColorStop(0.4, 'rgba(255,255,255,0.25)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = g; x.fillRect(0, 0, w, h);
    }, 1, 1);
  }
  function buildCasino() {
    if (!scene) return;
    casinoGroup = new T.Group(); scene.add(casinoGroup);
    floorGlowTex = floorGlowTexture();

    // 1) 环形大厅墙（蓝紫，内表面朝中心）+ 暗色天花板（带暗梁）。墙拉近到半径 13，让「厅」可读。
    const wallMat = new T.MeshStandardMaterial({ color: 0x141d36, roughness: 0.92, metalness: 0.05, side: T.BackSide });
    const wall = new T.Mesh(new T.CylinderGeometry(13, 13, 12, 64, 1, true), wallMat);
    wall.position.y = 6.0; wall.castShadow = false; wall.receiveShadow = false; casinoGroup.add(wall);
    const ceil = new T.Mesh(new T.CircleGeometry(13, 64), new T.MeshStandardMaterial({ color: 0x070a14, roughness: 1, metalness: 0, side: T.BackSide }));
    ceil.rotation.x = Math.PI / 2; ceil.position.y = 12.0; ceil.castShadow = false; casinoGroup.add(ceil);
    // 暗梁（放射状暗条，给天花板体积感，不抢戏）
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const beam = new T.Mesh(new T.BoxGeometry(0.22, 0.22, 26), new T.MeshStandardMaterial({ color: 0x05070e, roughness: 1 }));
      beam.position.set(Math.cos(a) * 13, 11.9, Math.sin(a) * 13); beam.rotation.y = -a; beam.castShadow = false; casinoGroup.add(beam);
    }
    // 墙面竖向霓虹灯条（蓝/紫/洋红），让「墙」明显是霓虹赌场厅而非黑块
    const vCols = [0x3a5cff, 0x8a3cff, 0xff3ca6, 0x36d0ff];
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      const strip = new T.Mesh(new T.BoxGeometry(0.10, 9.5, 0.10), emissiveMat(vCols[i % vCols.length], 2.8, 1));
      strip.position.set(Math.cos(a) * 12.85, 5.4, Math.sin(a) * 12.85); casinoGroup.add(strip);
    }

    // 2) 环形霓虹灯带（蓝 / 紫 / 洋红），水平环绕大厅不同高度（亮度调高，穿透雾）
    const ringCols = [0x3a5cff, 0x8a3cff, 0xff3ca6];
    [3.2, 6.0, 8.6].forEach(function (y, i) {
      const ring = new T.Mesh(new T.TorusGeometry(12.7, 0.09, 10, 96), emissiveMat(ringCols[i], 3.6, 1));
      ring.rotation.x = Math.PI / 2; ring.position.y = y; ring.castShadow = false; casinoGroup.add(ring);
    });

    // 3) 老虎机阵列（真实几何箱体 + emissive 荧屏），沿圆周分布；拉近到半径 11.5，被雾柔化成纵深光斑
    const screenCols = [0x3a5cff, 0x8a3cff, 0xff3ca6, 0x36d0ff, 0xffc24a, 0x52ff9c];
    const N = 16;
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2;
      const r = 11.5;
      const g = new T.Group();
      g.position.set(Math.cos(a) * r, 0, Math.sin(a) * r);
      g.rotation.y = -a + Math.PI / 2;          // 荧屏朝向大厅中心
      const cab = new T.Mesh(new T.BoxGeometry(1.5, 2.7, 0.95), new T.MeshStandardMaterial({ color: 0x161d33, roughness: 0.78, metalness: 0.25 }));
      cab.position.y = 1.35; cab.castShadow = false; g.add(cab);
      const col = screenCols[i % screenCols.length];
      const scr = new T.Mesh(new T.PlaneGeometry(1.15, 1.7), emissiveMat(col, 3.2, 1));   // 荧屏（emissive 彩色）
      scr.position.set(0, 1.75, 0.49); g.add(scr);
      const top = new T.Mesh(new T.BoxGeometry(1.5, 0.12, 1.0), emissiveMat(col, 2.6, 1)); // 顶部灯条
      top.position.y = 2.75; g.add(top);
      const base = new T.Mesh(new T.BoxGeometry(1.62, 0.14, 1.05), emissiveMat(0x223055, 1.2, 1));
      base.position.y = 0.07; g.add(base);
      casinoGroup.add(g);
    }

    // 4) 吧台（一侧长柜 + 发光台面 + 高脚凳轮廓），半径 9 处、不挡主视角
    const bar = new T.Group();
    bar.position.set(-9, 0, 9); bar.rotation.y = -0.8;
    const counter = new T.Mesh(new T.BoxGeometry(7, 1.15, 1.15), new T.MeshStandardMaterial({ color: 0x141d33, roughness: 0.6, metalness: 0.35 }));
    counter.position.y = 1.08; counter.castShadow = false; bar.add(counter);
    const barTop = new T.Mesh(new T.BoxGeometry(7.1, 0.06, 1.25), emissiveMat(0x2a6cff, 2.2, 1));
    barTop.position.y = 1.68; bar.add(barTop);
    for (let i = 0; i < 5; i++) {
      const st = new T.Mesh(new T.CylinderGeometry(0.22, 0.22, 0.95, 12), new T.MeshStandardMaterial({ color: 0x0c1120, roughness: 0.7, metalness: 0.3 }));
      st.position.set(-2.6 + i * 1.3, 0.47, 1.5); st.castShadow = false; bar.add(st);
    }
    casinoGroup.add(bar);

    // 5) 墙面大型霓虹招牌（emissive 几何环，非文字贴图）
    [[-12.6, 6.5, 0, 0xff3ca6, 2.4], [9.5, 6.2, -8.5, 0x36d0ff, 1.9], [0, 9.2, -12.6, 0x8a3cff, 2.2]].forEach(function (s) {
      const sign = new T.Mesh(new T.TorusGeometry(2.0, 0.14, 10, 40), emissiveMat(s[3], 3.2, 1));
      sign.position.set(s[0], s[1], s[2]); sign.castShadow = false; casinoGroup.add(sign);
    });

    // 6) 地面霓虹光斑（平铺 RadialGradient 贴片，伪造光泽地面上的霓虹反射辉光，克制不抢戏）
    const glowCols = [0x3a5cff, 0x8a3cff, 0xff3ca6, 0x36d0ff];
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + 0.3;
      const r = 7.5 + (i % 3) * 2.2;
      const pl = new T.Mesh(new T.PlaneGeometry(2.4, 2.4),
        new T.MeshBasicMaterial({ map: floorGlowTex, transparent: true, depthWrite: false,
          opacity: 0.3, color: glowCols[i % glowCols.length], blending: T.AdditiveBlending }));
      pl.rotation.x = -Math.PI / 2; pl.position.set(Math.cos(a) * r, 0.012, Math.sin(a) * r);
      pl.renderOrder = 1; casinoGroup.add(pl);
    }
    // ★ 静态合批：房间（环形墙 / 天花板 / 12 根暗梁 / 灯带 / 吊环 / 吧台 / 招牌 / 12 块地面光斑）
    //   共 127 个 mesh，全是建好就永不动的布景 —— 按材质签名合并后只剩十来个。
    //   casinoGroup 本身只被 replaceCasinoEnv / restoreCasinoEnv 整体切 visible，内部无逐帧动画。
    mergeStaticMeshes(casinoGroup);
  }

  function std(color, rough, metal) {
    return new T.MeshStandardMaterial({ color: color, roughness: rough == null ? 0.78 : rough,
      metalness: metal == null ? 0.04 : metal });
  }
  // 赌场风格贴图：加载 AI 图片贴图，镜像平铺（MirroredRepeatWrapping）消除边缘接缝。
  // 传入 target 材质与属性名；程序化贴图先占位，图片加载完成后热替换 map，不出现空白材质。
  function applyImageMap(url, repeatX, repeatY, isColor, mat, prop) {
    new T.TextureLoader().load(url, function (t) {
      t.wrapS = t.wrapT = T.MirroredRepeatWrapping;
      t.repeat.set(repeatX, repeatY);
      if (isColor && 'colorSpace' in t) t.colorSpace = T.SRGBColorSpace;
      if (renderer && renderer.capabilities) t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
      // 打标记：这张材质后续会被热替换贴图，静态合批必须跳过它（否则替换只落到合并后的那一个实例上）
    if (mat) { mat.userData.texSwap = true; mat[prop || 'map'] = t; mat.needsUpdate = true; }
    }, undefined, function () { /* 加载失败保留原程序化贴图 */ });
  }
  function mesh(geo, mat, parent, x, y, z) {
    const m = new T.Mesh(geo, mat);
    m.position.set(x || 0, y || 0, z || 0);
    m.castShadow = true; m.receiveShadow = true;
    if (parent) parent.add(m);
    return m;
  }
  // ---------- 指令5复优化 · 图二/视频：细金线圆角矩形「牌位 / 下注区」框 ----------
  function roundedRectPoints(w, h, r) {
    const pts = [], cx = w / 2 - r, cy = h / 2 - r, seg = 6;
    const arcs = [
      { x: cx, y: cy, a0: 0, a1: Math.PI / 2 },
      { x: -cx, y: cy, a0: Math.PI / 2, a1: Math.PI },
      { x: -cx, y: -cy, a0: Math.PI, a1: Math.PI * 1.5 },
      { x: cx, y: -cy, a0: Math.PI * 1.5, a1: Math.PI * 2 },
    ];
    arcs.forEach(function (A) {
      for (let i = 0; i <= seg; i++) {
        const a = A.a0 + (A.a1 - A.a0) * i / seg;
        pts.push(new T.Vector3(A.x + r * Math.cos(a), 0, A.y + r * Math.sin(a)));
      }
    });
    return pts;
  }
  function goldFrame(parent, x, y, z, w, h, r, hex) {
    const pts = roundedRectPoints(w, h, r);
    const geo = new T.TubeGeometry(new T.CatmullRomCurve3(pts, true), pts.length, 0.006, 5, true);
    const m = new T.Mesh(geo, std(hex || 0xc9a45a, 0.34, 0.78));
    m.position.set(x, y, z); m.castShadow = false;
    parent.add(m); return m;
  }

  // ---------- 场景：绿呢椭圆桌 / 木桌沿 / 地面 / 灯光（几何保持不变） ----------
  let feltMats = null, feltMat = null, woodMat = null, leatherMat = null, contactTex = null;
  function buildTable() {
    tableGroup = new T.Group(); scene.add(tableGroup);
    feltMats = feltTextures();
    woodMat = new T.MeshPhysicalMaterial({ map: woodTexture(), roughness: 0.34, metalness: 0.0,
      clearcoat: 0.65, clearcoatRoughness: 0.22 });
    leatherMat = new T.MeshStandardMaterial({ map: leatherTexture(), roughness: 0.72, metalness: 0.02 });
    metalCupMat = new T.MeshStandardMaterial({ color: 0xd2d7dd, roughness: 0.28, metalness: 0.88,
      envMapIntensity: 1.25, side: T.DoubleSide });  // 拉丝不锈钢杯托/托盘（DoubleSide 让空杯内壁可见）
    contactTex = contactShadowTexture();

    // 地面：深酒红提花地毯，与赌场全景墙壁（金色大理石 + 酒红地毯）同风格。
    // 底色贴图占位为纯色，加载完成后由 applyImageMap 热替换；地毯为高粗糙度织物，
    // 只保留极弱环境反射，避免镜面反光把暗部染成蓝紫、与暖金墙壁冲突。
    const floorMat = new T.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, metalness: 0.0, envMapIntensity: 0.18 });
    const floor = mesh(new T.PlaneGeometry(40, 40), floorMat, tableGroup, 0, -0.01, 0);
    floor.name = 'floor'; floor.rotation.x = -Math.PI / 2; floor.castShadow = false; floor.receiveShadow = true;

    // 呢绒桌面：颜色贴图 + 绒面法线（bump），高粗糙度，不是纯色平板
    // 程序化贴图先占位；赌场风格图片贴图加载完成后热替换（见 buildTable 末尾的 applyImageMap）
    feltMat = new T.MeshStandardMaterial({
      map: feltMats.color, bumpMap: feltMats.bump, bumpScale: 0.006,
      color: 0xffffff, roughness: 0.96, metalness: 0.0,
    });
    const felt = mesh(new T.CylinderGeometry(1, 1, 0.10, 72), feltMat, tableGroup, 0, 0.86, 0);
    felt.scale.set(3.05 * FURN_SCALE, 1, 1.95 * FURN_SCALE);
    // 实木桌沿：木纹 + 清漆 + 倒角厚度
    const rail = mesh(new T.CylinderGeometry(1, 1, 0.16, 72), woodMat, tableGroup, 0, 0.79, 0);
    rail.scale.set(3.19 * FURN_SCALE, 1, 2.09 * FURN_SCALE);
    const trim = mesh(new T.TorusGeometry(1, 0.035, 10, 80), std(0xc79a55, 0.3, 0.6), tableGroup, 0, 0.90, 0);
    trim.rotation.x = Math.PI / 2; trim.scale.set(3.12 * FURN_SCALE, 2.02 * FURN_SCALE, 1);
    [[-2.35, -1.35], [2.35, -1.35], [-2.35, 1.35], [2.35, 1.35]].forEach(function (p) {
      mesh(new T.CylinderGeometry(0.09, 0.13, 0.78, 12), woodMat, tableGroup, p[0] * FURN_SCALE, 0.39, p[1] * FURN_SCALE);
    });
    // 指令5复优化 · 桌心「3 张牌展示位 + 金线圆角下注框」（替换原来的 3 个彩色圆片）
    // 牌位一律用牌背：不携带任何点数/花色，彻底杜绝「从参考图 OCR 抄数值」。
    centerGroup = new T.Group(); centerGroup.position.set(0, 0, 0); tableGroup.add(centerGroup);
    goldFrame(centerGroup, 0, 0.912, -0.12 * FURN_SCALE, 1.30 * FURN_SCALE, 0.72 * FURN_SCALE, 0.11, 0xd0aa62);
    const centerCards = new T.Group(); centerCards.position.set(0, 0.928, -0.12 * FURN_SCALE); centerCards.rotation.x = -0.10;
    centerCards.name = 'centerCards'; centerGroup.add(centerCards);
    for (let k = 0; k < 3; k++) {
      const c = makeCard(null, false);
      c.position.set((k - 1) * 0.34 * CARD_SCALE, k * 0.006, 0);
      c.rotation.y = (k - 1) * 0.05;
      centerCards.add(c);
    }
    contactPatch(centerGroup, 0, -0.12 * FURN_SCALE, 1.35 * FURN_SCALE, 0.78 * FURN_SCALE);
    // 底池筹码改到框的近端外侧，避免压住桌心牌位
    potGroup = new T.Group(); potGroup.position.set(0, 0.918, 0.62 * FURN_SCALE); tableGroup.add(potGroup);

    // 赌场风格材质：程序化贴图已占位，图片加载完成后热替换。镜像平铺消除接缝。
    // repeat 沿用原程序化贴图密度；凹凸贴图为非颜色数据，不设 sRGB。
    applyImageMap('/img/炸金花-材质-桌呢-酒红.png', 3, 2, true, feltMat, 'map');
    applyImageMap('/img/炸金花-材质-桌呢-凹凸.png', 8, 6, false, feltMat, 'bumpMap');
    applyImageMap('/img/炸金花-材质-胡桃木.png', 3, 1, true, woodMat, 'map');
    applyImageMap('/img/炸金花-材质-皮革-酒红.png', 2, 2, true, leatherMat, 'map');
    // 地面酒红提花地毯：镜像平铺 10×10 消除接缝，与赌场全景墙壁风格一致。
    applyImageMap('/img/炸金花-材质-地毯-酒红.png', 10, 10, true, floorMat, 'map');
  }

  function buildLights() {
    // 指令6 · §4 冷暖对比写实牌室：顶部暖色主光 + 蓝紫冷调补光/轮廓光形成冷暖对比；
    // 维持上一轮已压好的面部亮度（约比桌面低 10~20%、五官可读），不因换场景回退过曝/阴阳脸。
    scene.add(new T.AmbientLight(0xf2e4d0, 0.36));
    // 半球光：天空暖（桌心受光）、地面暖棕（暖调反弹到椅腿/下身），与赌场全景暖金一致
    scene.add(new T.HemisphereLight(0xfff0d0, 0x3a2a1a, 0.50));
    const key = new T.DirectionalLight(0xffe9c2, 1.12);   // 顶部暖色柔光主光，照亮桌心
    key.position.set(4.2, 8.0, 4.8);
    key.castShadow = true;
    // ★ 阴影贴图按设备分级：3072²=9.4M 像素深度缓冲，手机上是固定重负（与画面分辨率无关）。
    //   _mobileDevice 在 init() 里先于 buildLights() 设好，这里可直接用。
    //   手机降到 1024²（1M 像素，-89%），阴影略软但牌桌尺寸下肉眼几乎无差。
    key.shadow.mapSize.set(_mobileDevice ? 1024 : 3072, _mobileDevice ? 1024 : 3072);
    key.shadow.camera.left = -7.6; key.shadow.camera.right = 7.6;
    key.shadow.camera.top = 7.6; key.shadow.camera.bottom = -7.6;
    key.shadow.camera.near = 0.5; key.shadow.camera.far = 26;
    key.shadow.bias = -0.0006; key.shadow.normalBias = 0.02;
    key.shadow.radius = 3;   // 柔和软阴影
    scene.add(key);
    const p1 = new T.PointLight(0xffbf78, 6.5, 11, 2); p1.position.set(-2.8, 2.5, -1.2); scene.add(p1);
    const p2 = new T.PointLight(0xffbf78, 6.5, 11, 2); p2.position.set(2.8, 2.5, 1.2); scene.add(p2);
    const spot = new T.SpotLight(0xfff3d8, 5, 12, 0.62, 0.6, 1.4);
    spot.position.set(0, 5.2, -1.0); spot.target.position.set(0, 0.9, -0.4);
    scene.add(spot); scene.add(spot.target);
    // 正面柔和补光：让远侧人物的脸/手在暗背景里仍可辨（不投影，避免平光）
    const fill = new T.DirectionalLight(0xf2e8dc, 0.58);
    fill.position.set(0, 3.2, 7.5);
    scene.add(fill);
    // 2026-11-21 赌场风格：暖金轮廓光（从背后上方打），与全景赌场水晶吊灯暖金一致，勾出暖边
    const rim = new T.DirectionalLight(0xffc478, 0.55);
    rim.position.set(0, 6.0, -9.5);
    scene.add(rim);
    // 远端暖色点缀：琥珀 PointLight（距离衰减大，给环厅补暖色反弹，不直照脸）
    const accM = new T.PointLight(0xff9a4a, 2.2, 22, 2); accM.position.set(0, 2.4, -11); scene.add(accM);
    const accB = new T.PointLight(0xffb060, 2.0, 22, 2); accB.position.set(-9, 3.0, -6); scene.add(accB);
    const accB2 = new T.PointLight(0xffb060, 1.8, 22, 2); accB2.position.set(9, 3.0, 6); scene.add(accB2);
  }

  // ---------- 椅子：胡桃木框架 + 皮革软包（写实化，替换原木板条方块腿） ----------
  // SEAT_Y：坐垫中心高度（0.64）。坐垫/椅背略缩体量（指令4-3），让坐进去的人物更饱满、构图更紧凑。
  // 椅面高度：按「桌面 0.9 : 椅面 0.54 ≈ 真实 0.75 : 0.45」的坐具比例取值。
  // 原 0.64（椅面顶 0.69）相对坐姿人体过高，导致人物臀部悬空、双腿垂在椅外（用户反馈穿模）。
  // ★ 2026-11-28：整体再降 0.04（0.70→0.66，座面顶 0.75→0.71），人坐得更低、桌上视平线更平，
  //   配合人物放大后「块头大但坐得沉」的观感。座面/椅背/椅腿全部由 seatY 派生，自动跟随。
  // ★ 2026-11-29：用户要求「椅子高度低一点」，再降 0.03 → 0.63（座面顶 0.68）。
  //   座面/椅背/椅腿/靠背全部由 seatY 派生，整体同步；落座基准 seatTop = CHAIR_SEAT_Y + 0.05
  //   也跟着降，人物臀底仍坐在坐垫上，不回退人物模型、不额外加手。
  const CHAIR_SEAT_Y = 0.63;
  // 站起后脚掌相对「坐姿最低点」还需往下探的距离：坐姿时大腿是水平前伸的，
  // 腿一旦伸直，脚底从「膝盖下方」落到「髋部正下方」，垂直距离约一个膝到脚踝的长度。
  // 这个值随模型比例略变，取实测均值 0.70；数值验收脚本 verify-sit-stand.js 会守住它。
  const STAND_FOOT_DROP = 0.70;
  const CHAIR_SEAT_W = 0.86;   // 坐垫宽（指令4-3：收窄，让坐进去的人物更饱满）
  const CHAIR_BACK_W = 0.92;   // 椅背宽（略宽于坐垫，容纳放大后的人物肩宽）
  const CHAIR_DEPTH = 0.84;
  function buildChair(ringColor) {
    const g = new T.Group();
    const seatY = CHAIR_SEAT_Y;
    // ★ 座面上调后（0.49→0.70）的几何补偿：
    //   sitDrop —— 坐垫/椅背等「上面这些东西」整体下沉的量，让坐垫顶面刚好等于旧方案的
    //              「座面 + 0.05」语义位置，保证人物落座计算（seatTop = CHAIR_SEAT_Y + 0.05）不用改；
    //   cushion —— 坐垫加厚 0.04 且本体再下沉 0.02（顶面不动、底面更低），
    //              把座面「藏」在人物大腿底之下，看过去是坐在软垫上而不是被垫子卡住。
    const sitDrop = 0.05;
    const cushion = seatY - 0.02;
    const seatTop = cushion + 0.07;    // 坐垫顶面（本体厚 0.14，中心下沉 0.02 → 顶面 = cushion + 0.07）
    const metalMat = std(0x9a8f76, 0.32, 0.85);     // 金属连接件 / 垫脚 / 扣钉
    // 皮革软包坐垫（受压轻微形变：软包主体 + 深色包边 + 缝线）
    mesh(new T.BoxGeometry(CHAIR_SEAT_W, 0.14, CHAIR_DEPTH), leatherMat, g, 0, cushion, 0);
    mesh(new T.BoxGeometry(CHAIR_SEAT_W + 0.05, 0.08, CHAIR_DEPTH + 0.05), std(0x3a2a1e, 0.7, 0.02), g, 0, cushion - 0.07, 0);
    [-0.20, 0.20].forEach(function (sx) {
      mesh(new T.BoxGeometry(0.012, 0.012, CHAIR_DEPTH - 0.14), std(0x140d08, 0.9, 0.0), g, sx, seatTop + 0.001, 0);  // 缝线
    });
    // 坐垫四角圆角（软包圆润感，去除方块棱角）
    [[-0.43, -0.42], [0.43, -0.42], [-0.43, 0.42], [0.43, 0.42]].forEach(function (p) {
      mesh(new T.SphereGeometry(0.09, 12, 12), leatherMat, g, p[0], cushion + 0.03, p[1]);
    });
    // 靠背圆角（顶边 + 两侧 + 中段，软包弧形过渡、去除直棱）
    [[-0.45, 0.51], [0.45, 0.51], [-0.22, 0.50], [0.22, 0.50]].forEach(function (p) {
      mesh(new T.SphereGeometry(0.085, 12, 12), leatherMat, g, p[0], seatY + 0.60 - sitDrop, p[1]);
    });
    [[-0.45, 0.47], [0.45, 0.47], [-0.22, 0.46], [0.22, 0.46]].forEach(function (p) {
      mesh(new T.SphereGeometry(0.085, 12, 12), leatherMat, g, p[0], seatY + 0.34 - sitDrop, p[1]);
    });
    // 皮革软包靠背（略鼓、轻微后倾）+ 包边 + 缝线 + 金属扣钉
    const back = mesh(new T.BoxGeometry(CHAIR_BACK_W, 0.62, 0.10), leatherMat, g, 0, seatY + 0.34 - sitDrop + 0.03, 0.46);
    back.rotation.x = -0.10;
    mesh(new T.BoxGeometry(CHAIR_BACK_W + 0.05, 0.56, 0.06), std(0x3a2a1e, 0.7, 0.02), g, 0, seatY + 0.34 - sitDrop + 0.03, 0.52);
    [-0.17, 0.17].forEach(function (sx) {
      mesh(new T.BoxGeometry(0.012, 0.48, 0.012), std(0x140d08, 0.9, 0.0), g, sx, seatY + 0.34 - sitDrop + 0.03, 0.48);  // 靠背缝线
    });
    for (let i = 0; i < 5; i++) {
      mesh(new T.SphereGeometry(0.018, 8, 8), metalMat, g, (i / 4 - 0.5) * (CHAIR_BACK_W - 0.14), seatY + 0.12 - sitDrop, 0.53);  // 扣钉
    }
    // 胡桃木框架：四根圆腿（清漆木纹）从地面支撑到坐垫底 + 前后横档 + 金属垫脚
    const legH = cushion - 0.07;
    [[-0.40, -0.32], [0.40, -0.32], [-0.40, 0.32], [0.40, 0.32]].forEach(function (p) {
      mesh(new T.CylinderGeometry(0.038, 0.046, legH, 12), woodMat, g, p[0], legH / 2, p[1]);
      mesh(new T.SphereGeometry(0.03, 8, 8), metalMat, g, p[0], 0.02, p[1]);   // 垫脚
    });
    [0.32, -0.32].forEach(function (z) {
      mesh(new T.CylinderGeometry(0.03, 0.03, 0.80, 10), woodMat, g, 0, legH * 0.5, z);   // 横档
    });
    // ★ 指令5 · §3 扶手处理：选择「去掉扶手改为无扶手软包椅」方案。
    //   原因：原木扶手端头圆球（±0.47）虽在体侧外，但手臂/小臂扫掠范围随动作变化，
    //   存在「手臂穿扶手圆球」的隐患；去掉扶手后从根上消除该穿插风险，同时保留
    //   深色实木框架 + 皮革软包（坐垫/椅背/包边/缝线/扣钉/木腿横档）不变。
    // 座位号低饱和金属饰条（区分重复角色），随椅背后倾
    const ring = mesh(new T.BoxGeometry(CHAIR_BACK_W + 0.04, 0.05, 0.10), std(ringColor, 0.4, 0.45), g, 0, seatY + 0.62 - sitDrop, 0.50);
    ring.rotation.x = -0.10;
    // 水平收缩椅子体量（高度不动）：人物相对椅子更饱满，椅面/椅腿高度与落座几何完全不变。
    g.scale.set(CHAIR_SCALE, 1, CHAIR_SCALE);
    // ★ 静态合批：椅子内部 14 个 mesh（4 条腿 + 4 个垫脚 + 2 根横档 + 坐垫/靠背/包边/缝线/
    //   扣钉/饰条）全部建好就再也不动 —— 合成按材质分组的少数几个 mesh。
    //   椅子组本身仍会被 updateStand() 整体推拉（position.z），合并只发生在组内部，语义不变。
    mergeStaticMeshes(g);
    return g;
  }

  // 接触阴影贴片（手 / 牌 / 筹码与桌面之间不「浮」）
  function contactPatch(parent, x, z, sx, sz, localY) {
    const m = new T.Mesh(new T.PlaneGeometry(sx || 0.9, sz || 0.6),
      new T.MeshBasicMaterial({ map: contactTex, transparent: true, depthWrite: false, opacity: 0.85 }));
    m.rotation.x = -Math.PI / 2;
    // localY 可选：当 parent 自身已抬到桌面高度（如 potGroup）时传小偏移，避免贴片飘到半空
    m.position.set(x, localY == null ? 0.918 : localY, z);
    m.renderOrder = 2;
    parent.add(m);
    return m;
  }

  // ---------- 3D 纸牌 / 筹码 ----------
  const cardFaceCache = {};
  // ★ 2026-12-05 牌面高清化重做：
  //   ① 源画布 384×552 → 768×1104（再 2×）。看牌时牌贴近镜头，屏幕上可达 300px 以上，
  //      384 源图被拉伸后数字/花色边缘必然发虚——这是清晰度的真正天花板，抗锯齿救不回来。
  //   ② 花色不再用 Unicode 字符（♠♥♣♦ 依赖系统字体：有没有这些字形、字形长什么样随平台而变，
  //      Linux 上常回退成细线符号）。改为贝塞尔矢量路径自绘，跨平台完全一致、边缘锐利。
  //   ③ 数字牌按真实扑克牌的「点数排列」摆花色（2~10 各有固定 pip 布局），下半部分花色倒转 180°；
  //      A 用超大花色；J/Q/K 做装饰框 + 中央字母（抽象几何纹，不画任何具体宫廷人物形象）。
  //   ④ 牌背由「同心矩形」改为深蓝底 + 金色菱形网格 + 中央八角星徽记 + 一圈白边。
  //   全部绘制坐标仍乘同一 S，构图基准保持 160×230 设计坐标。
  const CARD_TEX_W = 768, CARD_TEX_H = 1104, CARD_TEX_S = CARD_TEX_W / 160;
  const CARD_PAPER = '#f8f5ec', CARD_RED = '#b5232a', CARD_BLACK = '#1b1b1b';
  // 圆角矩形路径（画布 2D），供牌背外框与 J/Q/K 装饰框复用
  function rr(x, px, py, w, h, r) {
    x.beginPath();
    x.moveTo(px + r, py);
    x.arcTo(px + w, py, px + w, py + h, r);
    x.arcTo(px + w, py + h, px, py + h, r);
    x.arcTo(px, py + h, px, py, r);
    x.arcTo(px, py, px + w, py, r);
    x.closePath();
  }
  // 花色矢量路径：以 (0,0) 为中心、s 为半高。多子路径（桃形/三叶的柄）保持同绕向，
  // nonzero 填充即为并集，不会互相抵消。
  function suitPath(x, suit, s) {
    x.beginPath();
    if (suit === 'heart') {
      x.moveTo(0, s * 0.92);
      x.bezierCurveTo(-s * 1.05, s * 0.10, -s * 0.95, -s * 0.78, -s * 0.42, -s * 0.78);
      x.bezierCurveTo(-s * 0.12, -s * 0.78, 0, -s * 0.52, 0, -s * 0.30);
      x.bezierCurveTo(0, -s * 0.52, s * 0.12, -s * 0.78, s * 0.42, -s * 0.78);
      x.bezierCurveTo(s * 0.95, -s * 0.78, s * 1.05, s * 0.10, 0, s * 0.92);
      x.closePath();
    } else if (suit === 'diamond') {
      x.moveTo(0, -s);
      x.quadraticCurveTo(s * 0.20, -s * 0.52, s * 0.64, 0);
      x.quadraticCurveTo(s * 0.20, s * 0.52, 0, s);
      x.quadraticCurveTo(-s * 0.20, s * 0.52, -s * 0.64, 0);
      x.quadraticCurveTo(-s * 0.20, -s * 0.52, 0, -s);
      x.closePath();
    } else if (suit === 'spade') {
      x.moveTo(0, -s * 0.92);
      x.bezierCurveTo(s * 1.05, -s * 0.10, s * 0.95, s * 0.66, s * 0.42, s * 0.66);
      x.bezierCurveTo(s * 0.16, s * 0.66, 0, s * 0.48, 0, s * 0.26);
      x.bezierCurveTo(0, s * 0.48, -s * 0.16, s * 0.66, -s * 0.42, s * 0.66);
      x.bezierCurveTo(-s * 0.95, s * 0.66, -s * 1.05, -s * 0.10, 0, -s * 0.92);
      x.closePath();
      x.moveTo(0, s * 0.20);
      x.quadraticCurveTo(s * 0.07, s * 0.60, s * 0.32, s * 0.95);
      x.lineTo(-s * 0.32, s * 0.95);
      x.quadraticCurveTo(-s * 0.07, s * 0.60, 0, s * 0.20);
      x.closePath();
    } else {
      const r = s * 0.43;
      x.arc(0, -s * 0.46, r, 0, Math.PI * 2);
      x.moveTo(-s * 0.46 + r, s * 0.14); x.arc(-s * 0.46, s * 0.14, r, 0, Math.PI * 2);
      x.moveTo(s * 0.46 + r, s * 0.14); x.arc(s * 0.46, s * 0.14, r, 0, Math.PI * 2);
      x.moveTo(r * 0.9, s * 0.02); x.arc(0, s * 0.02, r * 0.9, 0, Math.PI * 2);
      x.moveTo(0, s * 0.10);
      x.quadraticCurveTo(s * 0.07, s * 0.60, s * 0.32, s * 0.95);
      x.lineTo(-s * 0.32, s * 0.95);
      x.quadraticCurveTo(-s * 0.07, s * 0.60, 0, s * 0.10);
      x.closePath();
    }
  }
  function drawSuit(x, suit, cx, cy, s, col, flip) {
    x.save();
    x.translate(cx, cy);
    if (flip) x.rotate(Math.PI);
    x.fillStyle = col;
    suitPath(x, suit, s);
    x.fill();
    x.restore();
  }
  // 标准扑克牌 pip 布局（设计坐标 160×230）。第三项 = 该花色是否倒转 180°（真实牌下半部分倒转）。
  const PIP_L = 50, PIP_C = 80, PIP_R = 110;   // 左右各留 3px（设计坐标）不与角标相切
  const PIPS = {
    2: [[PIP_C, 60, 0], [PIP_C, 170, 1]],
    3: [[PIP_C, 60, 0], [PIP_C, 115, 0], [PIP_C, 170, 1]],
    4: [[PIP_L, 60, 0], [PIP_R, 60, 0], [PIP_L, 170, 1], [PIP_R, 170, 1]],
    5: [[PIP_L, 60, 0], [PIP_R, 60, 0], [PIP_C, 115, 0], [PIP_L, 170, 1], [PIP_R, 170, 1]],
    6: [[PIP_L, 60, 0], [PIP_R, 60, 0], [PIP_L, 115, 0], [PIP_R, 115, 0], [PIP_L, 170, 1], [PIP_R, 170, 1]],
    7: [[PIP_L, 60, 0], [PIP_R, 60, 0], [PIP_C, 88, 0], [PIP_L, 115, 0], [PIP_R, 115, 0], [PIP_L, 170, 1], [PIP_R, 170, 1]],
    8: [[PIP_L, 60, 0], [PIP_R, 60, 0], [PIP_C, 88, 0], [PIP_L, 115, 0], [PIP_R, 115, 0], [PIP_C, 142, 1], [PIP_L, 170, 1], [PIP_R, 170, 1]],
    9: [[PIP_L, 54, 0], [PIP_R, 54, 0], [PIP_L, 92, 0], [PIP_R, 92, 0], [PIP_C, 115, 0], [PIP_L, 138, 1], [PIP_R, 138, 1], [PIP_L, 176, 1], [PIP_R, 176, 1]],
    10: [[PIP_L, 54, 0], [PIP_R, 54, 0], [PIP_C, 74, 0], [PIP_L, 92, 0], [PIP_R, 92, 0], [PIP_L, 138, 1], [PIP_R, 138, 1], [PIP_C, 156, 1], [PIP_L, 176, 1], [PIP_R, 176, 1]],
  };
  function cardTexture(c) {
    const key = c ? (c.rank + '_' + c.suit) : 'back';
    if (cardFaceCache[key]) return cardFaceCache[key];
    const S = CARD_TEX_S;
    const W = CARD_TEX_W, H = CARD_TEX_H;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const x = cv.getContext('2d');
    const P = (v) => v * S;                       // 设计坐标 → 高清坐标
    if (!c) {
      // ---- 牌背：纸白边 + 深蓝底 + 金色菱形网格 + 中央八角星徽记 ----
      const NAVY = '#173761', GOLD = '#e3c98a';
      x.fillStyle = CARD_PAPER; x.fillRect(0, 0, W, H);
      x.fillStyle = NAVY; rr(x, P(7), P(7), P(146), P(216), P(8)); x.fill();
      x.save();
      rr(x, P(9), P(9), P(142), P(212), P(7)); x.clip();
      x.strokeStyle = GOLD; x.globalAlpha = 0.30; x.lineWidth = P(0.8);
      for (let i = -24; i < 40; i++) {
        x.beginPath(); x.moveTo(P(i * 11), 0); x.lineTo(P(i * 11 + 230), P(230)); x.stroke();
        x.beginPath(); x.moveTo(P(i * 11 + 230), 0); x.lineTo(P(i * 11), P(230)); x.stroke();
      }
      x.restore();
      x.strokeStyle = GOLD; x.lineWidth = P(2.2); rr(x, P(9), P(9), P(142), P(212), P(7)); x.stroke();
      x.lineWidth = P(0.9); rr(x, P(13), P(13), P(134), P(204), P(5)); x.stroke();
      x.save(); x.translate(P(80), P(115));
      x.fillStyle = GOLD; x.beginPath();
      for (let i = 0; i < 16; i++) {
        const a = i * Math.PI / 8 - Math.PI / 2;
        const rad = (i % 2 === 0) ? P(26) : P(11);
        const px = Math.cos(a) * rad, py = Math.sin(a) * rad;
        if (i === 0) x.moveTo(px, py); else x.lineTo(px, py);
      }
      x.closePath(); x.fill();
      x.fillStyle = NAVY; x.beginPath(); x.arc(0, 0, P(9), 0, Math.PI * 2); x.fill();
      x.fillStyle = GOLD; x.beginPath(); x.arc(0, 0, P(4.5), 0, Math.PI * 2); x.fill();
      x.restore();
    } else {
      // ---- 牌面：纸色径向渐变（中心略亮，模拟纸面受光）+ 细圆角内框 ----
      const g = x.createRadialGradient(W / 2, H * 0.45, P(10), W / 2, H / 2, P(150));
      g.addColorStop(0, '#fcfaf4'); g.addColorStop(1, '#f0ebdd');
      x.fillStyle = g; x.fillRect(0, 0, W, H);
      x.strokeStyle = '#d5ccb6'; x.lineWidth = P(1.1); rr(x, P(6), P(6), P(148), P(218), P(7)); x.stroke();

      const rank = ({ 14: 'A', 13: 'K', 12: 'Q', 11: 'J' })[c.rank] || String(c.rank);
      const col = (c.suit === 'heart' || c.suit === 'diamond') ? CARD_RED : CARD_BLACK;
      x.lineJoin = 'round';

      // 角标（左上 + 右下绕牌心转 180°）：点数 + 小花色
      const corner = function () {
        x.font = 'bold ' + P(34) + 'px Georgia, "Times New Roman", serif';
        x.textAlign = 'center'; x.textBaseline = 'alphabetic';
        x.fillStyle = col; x.strokeStyle = col; x.lineWidth = P(1.2);
        x.strokeText(rank, P(22), P(46)); x.fillText(rank, P(22), P(46));
        drawSuit(x, c.suit, P(22), P(64), P(10), col, false);
      };
      corner();
      x.save();
      x.translate(W / 2, H / 2); x.rotate(Math.PI); x.translate(-W / 2, -H / 2);
      corner();
      x.restore();

      if (c.rank === 14) {
        // A：中央超大花色
        drawSuit(x, c.suit, P(80), P(115), P(46), col, false);
      } else if (PIPS[c.rank]) {
        // 2~10：按真实点数排列
        PIPS[c.rank].forEach(function (p) { drawSuit(x, c.suit, P(p[0]), P(p[1]), P(15), col, !!p[2]); });
      } else {
        // J/Q/K：装饰框 + 菱形底纹 + 中央大字母 + 上下小花色
        rr(x, P(34), P(40), P(92), P(150), P(8));
        x.fillStyle = col; x.globalAlpha = 0.05; x.fill(); x.globalAlpha = 1;
        x.strokeStyle = col; x.lineWidth = P(1.6); x.stroke();
        x.save();
        rr(x, P(38), P(44), P(84), P(142), P(6)); x.clip();
        x.strokeStyle = col; x.globalAlpha = 0.14; x.lineWidth = P(0.7);
        for (let i = -12; i < 24; i++) {
          x.beginPath(); x.moveTo(P(38 + i * 9), P(44)); x.lineTo(P(38 + i * 9 + 150), P(194)); x.stroke();
          x.beginPath(); x.moveTo(P(38 + i * 9 + 150), P(44)); x.lineTo(P(38 + i * 9), P(194)); x.stroke();
        }
        x.restore();
        rr(x, P(38), P(44), P(84), P(142), P(6)); x.lineWidth = P(0.8); x.stroke();
        x.font = 'bold ' + P(78) + 'px Georgia, "Times New Roman", serif';
        x.textAlign = 'center'; x.textBaseline = 'middle';
        x.fillStyle = col; x.strokeStyle = col; x.lineWidth = P(2);
        x.strokeText(rank, P(80), P(118)); x.fillText(rank, P(80), P(118));
        drawSuit(x, c.suit, P(80), P(66), P(11), col, false);
        drawSuit(x, c.suit, P(80), P(164), P(11), col, true);
      }
    }
    const tex = new T.CanvasTexture(cv);
    tex.colorSpace = T.SRGBColorSpace;
    tex.anisotropy = (renderer && renderer.capabilities)
      ? Math.min(16, renderer.capabilities.getMaxAnisotropy()) : 8;
    tex.minFilter = T.LinearMipmapLinearFilter;
    tex.magFilter = T.LinearFilter;
    cardFaceCache[key] = tex; return tex;
  }
  // 牌面材质按牌面缓存（原来每张牌都 new 两个材质，30 张牌就是 60 个材质对象）
  const cardMatCache = {};
  function cardMaterial(c) {
    const key = c ? (c.rank + '_' + c.suit) : 'back';
    if (cardMatCache[key]) return cardMatCache[key];
    const m = new T.MeshStandardMaterial({ map: cardTexture(c), roughness: 0.62, metalness: 0.0 });
    cardMatCache[key] = m; return m;
  }
  // ★ 圆角牌几何：正面 / 背面 / 侧面三个材质组。
  //   原来用 BoxGeometry(6 个材质组) —— 每张牌 6 次 drawCall，30 张牌 180 次；
  //   改成自定义几何后 3 组，drawCall 直接减半，且牌有真实圆角（不再是被裁掉四角的直角矩形）。
  //   面法线沿 ±Y、x 为宽、z 为长，与原 BoxGeometry 的约定一致，牌位/持牌逻辑不受影响。
  let cardGeo = null, cardSideMat = null;
  function cardGeometry() {
    if (cardGeo) return cardGeo;
    const w = 0.30 * CARD_SCALE, d = 0.43 * CARD_SCALE, t = CARD_THICK;
    const r = Math.min(w, d) * 0.085;        // 真实牌圆角 ≈ 3.5mm / 63mm 宽
    const seg = 5;
    const hw = w / 2, hd = d / 2;
    const C = [[hw - r, hd - r, 0], [-(hw - r), hd - r, Math.PI / 2],
               [-(hw - r), -(hd - r), Math.PI], [hw - r, -(hd - r), Math.PI * 1.5]];
    const ring = [];
    C.forEach(function (c) {
      for (let i = 0; i <= seg; i++) {
        const a = c[2] + (i / seg) * Math.PI / 2;
        ring.push([c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r]);
      }
    });
    const n = ring.length;
    const pos = [], nor = [], uv = [], idx = [];
    // 绕向自检：(b-a)×(c-a) 的 y 分量 < 0 说明三角形朝 -Y，需翻转索引才能朝 +Y。
    const crossY = (ax, az, bx, bz, cx, cz) => (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const flip = crossY(0, 0, ring[0][0], ring[0][1], ring[1][0], ring[1][1]) < 0;
    // 正面（+Y）
    pos.push(0, t / 2, 0); nor.push(0, 1, 0); uv.push(0.5, 0.5);
    for (let i = 0; i < n; i++) {
      pos.push(ring[i][0], t / 2, ring[i][1]); nor.push(0, 1, 0);
      uv.push(0.5 + ring[i][0] / w, 0.5 - ring[i][1] / d);
    }
    for (let i = 0; i < n; i++) {
      const a = 1 + i, b = 1 + ((i + 1) % n);
      if (flip) idx.push(0, b, a); else idx.push(0, a, b);
    }
    const fCount = idx.length;
    // 背面（-Y），u 镜像
    const bBase = pos.length / 3;
    pos.push(0, -t / 2, 0); nor.push(0, -1, 0); uv.push(0.5, 0.5);
    for (let i = 0; i < n; i++) {
      pos.push(ring[i][0], -t / 2, ring[i][1]); nor.push(0, -1, 0);
      uv.push(0.5 - ring[i][0] / w, 0.5 + ring[i][1] / d);
    }
    for (let i = 0; i < n; i++) {
      const a = bBase + 1 + i, b = bBase + 1 + ((i + 1) % n);
      if (flip) idx.push(bBase, a, b); else idx.push(bBase, b, a);
    }
    const bCount = idx.length - fCount;
    // 侧面：外法线由边方向求得（材质用 DoubleSide，绕向不必再校验）
    const sBase = pos.length / 3;
    for (let i = 0; i < n; i++) {
      const p = ring[i], q = ring[(i + 1) % n];
      const ex = q[0] - p[0], ez = q[1] - p[1];
      const el = Math.hypot(ex, ez) || 1;
      let nx = ez / el, nz = -ex / el;
      if (nx * (p[0] + q[0]) + nz * (p[1] + q[1]) < 0) { nx = -nx; nz = -nz; }
      pos.push(p[0], t / 2, p[1], q[0], t / 2, q[1], q[0], -t / 2, q[1], p[0], -t / 2, p[1]);
      nor.push(nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz);
      uv.push(0, 1, 1, 1, 1, 0, 0, 0);
      const o = sBase + i * 4;
      idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
    }
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new T.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.addGroup(0, fCount, 0);
    g.addGroup(fCount, bCount, 1);
    g.addGroup(fCount + bCount, idx.length - fCount - bCount, 2);
    g.computeBoundingSphere();
    cardGeo = g; return g;
  }
  function makeCard(c, faceUp) {
    if (!cardSideMat) {
      cardSideMat = new T.MeshStandardMaterial({ color: 0xece7da, roughness: 0.8, metalness: 0.0, side: T.DoubleSide });
    }
    const m = mesh(cardGeometry(), [cardMaterial(faceUp ? c : null), cardMaterial(null), cardSideMat], null, 0, 0, 0);
    return m;
  }
  // ---------- 玩家筹码（桌前等同欢乐分数量） ----------
  function chipColorForChips(chips) {
    if (chips >= 500) return 0x2f6b9c;   // 蓝（高额）
    if (chips >= 200) return 0xc4473f;   // 红
    if (chips >= 80)  return 0x2faf5a;   // 绿
    return 0xe0b54a;                     // 金（小额）
  }
  // 每枚筹码代表 10 欢乐分；筹码超过 200 时按「最多 20 枚」自动调高单枚面值，保证可渲染
  function chipsToShow(chips) {
    if (chips <= 0) return { n: 0, unit: 10 };   // 全下后剩余 0：空堆
    const unit = chips > 200 ? Math.max(10, Math.ceil(chips / 20 / 10) * 10) : 10;
    const n = Math.max(1, Math.min(20, Math.ceil(chips / unit)));
    return { n: n, unit: unit };
  }

  // ---------- 指令5复优化 · 视频筹码样式 ----------
  // 目标：每座位「多色矮堆成簇散落」+「单色高柱」+「独立拉丝不锈钢杯托」，
  // 取代原来的「一根单色细长柱」。低饱和写实赌场色，塑料/黏土质感 + 边缘白色条纹 + 厚度。
  const CHIP_PALETTE = [0xc4473f, 0x2f6b9c, 0x2f9d58, 0x2b3550, 0xe6e0d2, 0xd9a94e, 0x7b3f6b];
  const CHIP_R = 0.046, CHIP_STEP = 0.011;   // 放大后的筹码半径/堆叠步长（CHIP_H 已在顶部定义）
  let chipMatCache = null, chipBandMat_ = null;
  // ---- 现成 CC0 筹码 3D 模型（models/poker_chip.glb）----
  // 几何：低模圆盘（80 面），直径≈53.7 / 厚≈4.4，比例 12:1，Y 为厚度轴、XZ 为圆面（躺平）。
  // 贴图是原作者的游戏 logo（不适用），故只取几何 + 赌场配色材质；加载失败自动回退程序化圆柱。
  let chipTemplateGeo = null, chipTemplateTried = false;
  function ensureChipModel() {
    if (chipTemplateTried || !window.GLTFLoader) return;
    chipTemplateTried = true;
    try {
      new window.GLTFLoader().load('models/poker_chip.glb', function (gltf) {
        let geo = null;
        gltf.scene.traverse(function (o) { if (o.isMesh && o.geometry && !geo) geo = o.geometry; });
        if (!geo) return;
        const g = geo.clone();
        g.computeBoundingBox();
        const bb = g.boundingBox;
        const cx = (bb.min.x + bb.max.x) / 2, cy = (bb.min.y + bb.max.y) / 2, cz = (bb.min.z + bb.max.z) / 2;
        g.translate(-cx, -cy, -cz);                       // 居中
        const rx = (bb.max.x - bb.min.x) / 2 || 1;
        g.scale(CHIP_R / rx, CHIP_H / (bb.max.y - bb.min.y || 1), CHIP_R / rx); // 归一化到目标半径/厚度
        g.computeVertexNormals();
        chipTemplateGeo = g;
        // 模型就绪后重建已渲染的筹码堆（dirty 置 -1），无需重建人物/牌/桌椅
        seats.forEach(function (s) { s.chipsShown = -1; s.chipsUnit = -1; });
        if (stateCache) layoutSeats(stateCache);
      }, undefined, function () { chipTemplateGeo = null; });
    } catch (e) { chipTemplateGeo = null; }
  }
  function chipBodyMat(hex) {
    if (!chipMatCache) chipMatCache = new Map();
    let m = chipMatCache.get(hex);
    if (!m) { m = new T.MeshStandardMaterial({ color: hex, roughness: 0.44, metalness: 0.16 }); chipMatCache.set(hex, m); }
    return m;
  }
  function chipBandMat() {
    if (!chipBandMat_) chipBandMat_ = std(0xf2f2ee, 0.52, 0.05);
    return chipBandMat_;
  }
  function rnd(seed) { const v = Math.sin(seed * 12.9898) * 43758.5453; return v - Math.floor(v); }
  // 单枚筹码：现成 CC0 3D 圆盘模型（币身）+ 白色侧环带 + 顶沿白圈/白心（赌场辨识特征）。
  // 模型未加载完时回退程序化圆柱，加载完成后自动重建，视觉零空窗。
  // ================= 筹码几何合并（2026-12-05 帧率优化）=================
  // 旧实现每枚筹码 4 个 mesh：币身 + 侧面白环 + 顶面白心 + 内圈白环。
  // 一摞 8 枚 = 32 个 mesh，一桌 8 个座位 × 2 摞 = 512 个 mesh —— 全场景约 985 个 mesh 里
  // 筹码独占一半以上，这也是 drawCall 高达 848 的直接原因（每个 mesh 主视图一次 + 阴影一次）。
  // 现改为：把整摞筹码按材质合并成 2 个几何（彩色币身 / 白色装饰），
  // 一摞只剩 2 次 drawCall，几何还能在座位之间共享。
  function mergeParts(parts) {
    const pos = [], nrm = [], uvs = [], idx = [];
    let base = 0;
    const v = new T.Vector3(), nv = new T.Vector3();
    parts.forEach(function (p) {
      const g = p.geo;
      if (!g) return;
      const m = p.m || _identityM;
      const nm = new T.Matrix3().getNormalMatrix(m);
      const pa = g.getAttribute('position');
      const na = g.getAttribute('normal');
      const ua = g.getAttribute('uv');
      if (!pa) return;
      for (let i = 0; i < pa.count; i++) {
        v.fromBufferAttribute(pa, i).applyMatrix4(m);
        pos.push(v.x, v.y, v.z);
        if (na) { nv.fromBufferAttribute(na, i).applyMatrix3(nm).normalize(); nrm.push(nv.x, nv.y, nv.z); }
        else nrm.push(0, 1, 0);
        uvs.push(ua ? ua.getX(i) : 0, ua ? ua.getY(i) : 0);
      }
      const ix = g.getIndex();
      if (ix) { for (let i = 0; i < ix.count; i++) idx.push(base + ix.getX(i)); }
      else { for (let i = 0; i < pa.count; i++) idx.push(base + i); }
      base += pa.count;
    });
    const out = new T.BufferGeometry();
    out.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    out.setAttribute('normal', new T.Float32BufferAttribute(nrm, 3));
    out.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
    out.setIndex(idx);
    out.computeBoundingSphere();
    return out;
  }
  const _identityM = new T.Matrix4();

  // 按「每枚筹码的位置」生成两个合并几何：彩色币身、白色装饰（侧环+白心+内环）
  function buildChipBatch(list) {
    const bodyGeo = chipTemplateGeo;
    const cyl = bodyGeo ? null : new T.CylinderGeometry(CHIP_R, CHIP_R, CHIP_H, 20);
    const bandGeo = new T.TorusGeometry(CHIP_R, CHIP_BAND_R, 6, 20);
    const capGeo = new T.CylinderGeometry(CHIP_R * 0.34, CHIP_R * 0.34, CHIP_CAP_H, 18);
    const ringGeo = new T.TorusGeometry(CHIP_R * 0.70, CHIP_INNER_R, 6, 20);
    const rotX = new T.Matrix4().makeRotationX(Math.PI / 2);
    const bodies = [], trims = [];
    list.forEach(function (c) {
      const mB = new T.Matrix4().makeTranslation(c.x, c.y, c.z);
      bodies.push({ geo: bodyGeo || cyl, m: mB });
      trims.push({ geo: bandGeo, m: mB.clone().multiply(rotX) });
      trims.push({ geo: capGeo, m: new T.Matrix4().makeTranslation(c.x, c.y + CHIP_H / 2 + 0.001, c.z) });
      trims.push({ geo: ringGeo, m: new T.Matrix4().makeTranslation(c.x, c.y + CHIP_H / 2 + 0.002, c.z).multiply(rotX) });
    });
    const gb = mergeParts(bodies), gt = mergeParts(trims);
    [cyl, bandGeo, capGeo, ringGeo].forEach(function (g) { if (g) g.dispose(); });
    return { body: gb, trim: gt };
  }

  // 把一批筹码位置渲染成两个 mesh 加进 parent
  function addChipBatch(parent, list, hex) {
    if (!list.length) return null;
    const { body, trim } = buildChipBatch(list);
    const b = new T.Mesh(body, chipBodyMat(hex));
    b.castShadow = true; b.receiveShadow = true; parent.add(b);
    const t = new T.Mesh(trim, chipBandMat());
    t.receiveShadow = true; parent.add(t);
    return b;
  }

  function oneChip(parent, x, y, z, hex) {
    if (chipTemplateGeo) {
      const body = new T.Mesh(chipTemplateGeo, chipBodyMat(hex));
      body.position.set(x, y, z); body.castShadow = true; body.receiveShadow = true;
      parent.add(body);
    } else {
      mesh(new T.CylinderGeometry(CHIP_R, CHIP_R, CHIP_H, 20), chipBodyMat(hex), parent, x, y, z);
    }
    const band = mesh(new T.TorusGeometry(CHIP_R, CHIP_BAND_R, 6, 20), chipBandMat(), parent, x, y, z);
    band.rotation.x = Math.PI / 2;
    // 顶面只留小白色圆心（视频筹码是「彩色币身 + 白色边缘条纹」，不是一整块白饼）
    mesh(new T.CylinderGeometry(CHIP_R * 0.34, CHIP_R * 0.34, CHIP_CAP_H, 18), chipBandMat(),
      parent, x, y + CHIP_H / 2 + 0.001, z);
    // 内圈细白环，强化赌场筹码的边缘条纹层次
    const ring = mesh(new T.TorusGeometry(CHIP_R * 0.70, CHIP_INNER_R, 6, 20), chipBandMat(),
      parent, x, y + CHIP_H / 2 + 0.002, z);
    ring.rotation.x = Math.PI / 2;
  }
  // ★ 桌前筹码摆放重做（2026-11-23）：旧实现是「6 个均匀散点、每点叠几层、颜色全混」，
  //   视觉上就是撒了一桌硬币——既不像赌桌，也不在手的能及范围（旧 x=±0.54~0.76，
  //   而正式骨架手腕峰值只在 x=±0.15~0.20 / y≈1.13，横向差 35~60cm，永远碰不到）。
  //   真人赌桌是「一摞同色整齐矮堆 + 旁边几枚散落」。改为左右两摞整齐堆，主堆收到
  //   x=±0.34、z=-0.56（腕骨往外探 20cm 即可及），每摞上限 8 枚（≈4cm 高，不成细塔），
  //   超出部分在堆旁小范围散落，不再满桌撒。
  const PILE_STACKS = [
    { x: -0.34, z: -0.56 },
    { x:  0.34, z: -0.56 },
  ];
  const PILE_STACK_CAP = 8;
  function makeChipClusterField(parent, n, seed) {
    if (n <= 0) return;
    const paletteIdx = (seed | 0) % CHIP_PALETTE.length;
    let left = n;
    PILE_STACKS.forEach(function (s, si) {
      const want = Math.ceil(left / (2 - si));     // 左堆拿约一半，右堆拿剩余
      left -= want;
      const stacked = Math.min(PILE_STACK_CAP, want);
      const hex = CHIP_PALETTE[(paletteIdx + si * 3) % CHIP_PALETTE.length]; // 每摞同色
      // 一摞 = 一次合并：先把这一摞所有筹码的位置算完，再合成 2 个 mesh
      const list = [];
      for (let i = 0; i < stacked; i++) {
        list.push({
          x: s.x + (rnd(seed + si * 5 + i) - 0.5) * 0.004,
          y: CHIP_H / 2 + i * CHIP_STEP,
          z: s.z,
        });
      }
      // 超出堆叠上限的枚数，在堆旁小范围散落（紧挨主堆，不是满桌撒）
      const loose = want - stacked;
      for (let j = 0; j < loose; j++) {
        list.push({
          x: s.x + (si ? 1 : -1) * (0.06 + rnd(seed + j * 9) * 0.05),
          y: CHIP_H / 2,
          z: s.z + 0.05 + (rnd(seed + j * 13) - 0.5) * 0.06,
        });
      }
      addChipBatch(parent, list, hex);
    });
  }
  // 整齐单色高柱（视频里桌沿内侧那一摞）
  function makeChipTower(parent, x, z, n, hex) {
    const list = [];
    for (let i = 0; i < n; i++) {
      list.push({ x: x + (rnd(i * 2.3) - 0.5) * 0.006, y: CHIP_H / 2 + i * CHIP_STEP, z: z });
    }
    addChipBatch(parent, list, hex);
  }
  // 拉丝不锈钢空杯托（独立道具，视频里每人一只）
  function makeMetalCup(parent, x, z) {
    // 杯托随筹码等比缩小（旧按 0.36 基准写死），避免筹码减半后杯托显得过大。
    const k = CHIP_SCALE / 0.36;
    const cr = 0.105 * k, wr = 0.100 * k, wallH = 0.20 * k;
    const g = new T.Group(); g.position.set(x, 0, z); parent.add(g);
    mesh(new T.CylinderGeometry(cr, cr, 0.014 * k, 28), metalCupMat, g, 0, 0.007 * k, 0);
    const wall = new T.Mesh(new T.CylinderGeometry(wr, wr, wallH, 28, 1, true), metalCupMat);
    wall.position.y = wallH / 2 + 0.007 * k; wall.castShadow = true; g.add(wall);
    const rim = mesh(new T.TorusGeometry(wr, 0.009 * k, 8, 28), metalCupMat, g, 0, wallH + 0.007 * k, 0);
    rim.rotation.x = Math.PI / 2;
    return g;
  }
  function makeChipStack(parent, n, colorHex) { makeChipTower(parent, 0, 0, n, colorHex); }
  // ---------- 程序化「代理手」(IndependentHands / HandProxy) 删除记录 ----------
  // ★ 指令5 · Bug B 硬错误修复：旧的 makeHand(isLeft) 刚体手代理已【整体删除】。
  //   全场手部网格 = 每个角色自己的一双 RiggedHand（17 骨骼 SkinnedMesh，见 makeHands()）。
  //   本体网格死手已在加载时裁剪（yang 程序化重建无手；图生 3D 经 modelLoader 裁剪手/小臂末端）。
  //   硬指标：3 人局手部网格总数 = 角色数 × 2 = 6 只，超过即不通过（已验证）。
  // 双手静止位：落在绿呢桌面上（不是桌沿外），y 取「桌面高度 + 手掌厚度的一半」
  const HAND_REST_X = 0.33, HAND_REST_Y = 0.947;
  // 静止时手腕绕前臂轴的内扣角（≈53°）：掌面由「朝上」转为「朝内下」，从第一视角看是
  //   「前臂搭在桌沿、手背朝上」的自然坐姿，而不是两只翻着掌心的手摊在桌上。
  const HAND_REST_ROLL = 0.92;
  function makeHands(role) {
    const grp = new T.Group();
    // ★ 指令5 · Bug B：全场只允许「每个角色自己的一双 RiggedHand」（17 骨骼 SkinnedMesh）。
    //   不再保留任何独立于本体网格的「代理手 / 第二双手」——旧 makeHand() 刚体手代理已删除。
    //   本体网格的死手已在加载时剔除（阳哥程序化重建无手；图生 3D 经 modelLoader 裁剪手/小臂末端）。
    const RH = (typeof window !== 'undefined') ? window.RiggedHand : null;
    const left = RH.create(true, role);
    const right = RH.create(false, role);
    const lGroup = left.group;
    const rGroup = right.group;
    // 静止位由 createSeat 按「本座位到桌沿的距离」实测后写入（见 hands.restZ）
    lGroup.position.set(-HAND_REST_X, HAND_REST_Y, -0.20);
    rGroup.position.set(HAND_REST_X, HAND_REST_Y, -0.20);
    lGroup.rotation.y = -0.18; rGroup.rotation.y = 0.18;
    // 荷官是女性，手型更纤细（其余角色保持原尺寸）
    const handScale = role === 'dealer' ? 0.88 : 1;
    lGroup.scale.setScalar(handScale); rGroup.scale.setScalar(handScale);
    grp.add(lGroup); grp.add(rGroup);
    // ★ 动态前臂连杆：从本体肩部（座位局部）连到手腕，每帧跟随手位。
    //   取代原来那根僵直的 0.40m 袖筒，静止/操作/跳舞时都是「一条连贯的手臂」，
    //   彻底消除「本体深色袖子 + 另一截浅色筒 + 第三只手」的割裂观感。
    // 连杆与本体袖子同色系但压暗一档：斜跨桌面时不吃高光，不会看成一根亮管
    const armMat = (RH && RH.sleeveFor ? RH.sleeveFor(role) : std(0x33302c, 0.92, 0)).clone();
    armMat.color.multiplyScalar(0.82);
    // 袖管半径：肩端 0.062 / 腕端 0.045（真实上臂直径约 11~12cm，旧值 0.115 接近两倍，
    // 在浅色卫衣角色上会看成两根充气管），再按各角色体型系数 armK 缩放
    // 段数 10 → 20：本人视角下前臂占屏幕 1/4，10 段的多边形棱线肉眼可见。
    // 腕端半径 0.045 → 0.0435（乘 thick=0.80 后实径 0.0348）：
    //   riggedHand 的白衬衫袖口内径取 0.036，连杆末端必须**略细于**内径，
    //   才能被白圈"套住"。旧值 0.045×0.80=0.036 与内径等值，浮点误差下
    //   两者互相穿插，白圈边缘被连杆横切出一个 V 形缺口。
    const geo = new T.CylinderGeometry(0.0435, 0.062, 1, 20, 1, false);
    const jointGeo = new T.SphereGeometry(0.055, 16, 12);
    const mk = function (g) { const m = new T.Mesh(g, armMat); m.castShadow = true; grp.add(m); return m; };
    return { group: grp, left: lGroup, right: rGroup,
      // 两段式手臂：上臂(肩→肘) + 前臂(肘→腕) + 肘关节球，有弯曲才像真人
      armL: mk(geo), armLF: mk(geo), armLE: mk(jointGeo),
      armR: mk(geo), armRF: mk(geo), armRE: mk(jointGeo),
      rig: RH ? { left: left, right: right } : null, isRigged: !!RH };
  }
  // 把两段连杆摆到「肩 → 肘 → 手腕」之间（座位局部坐标系）
  const ARM_ANCHOR = { L: [-0.34, 1.14, 0.36], R: [0.34, 1.14, 0.36] };
  const _up = new T.Vector3(0, 1, 0), _a = new T.Vector3(), _b = new T.Vector3(),
        _e = new T.Vector3(), _d = new T.Vector3(), _m = new T.Vector3();
  function placeSeg(mesh, A, B, thick) {
    _d.subVectors(B, A);
    const len = Math.max(0.05, _d.length());
    _m.addVectors(A, B).multiplyScalar(0.5);
    mesh.position.copy(_m);
    mesh.quaternion.setFromUnitVectors(_up, _d.clone().normalize());
    mesh.scale.set(thick, len, thick);
    // 袖口在腰部、手在桌面，这段前臂本来就有 0.8~1.1m；旧上限 0.95 会把它整根藏掉
    mesh.visible = len < 1.25;
  }
  // ★ 手臂改为「前臂平放桌面」：
  //   旧实现从肩部往下画两段管子，肩锚点又在身体后方（z=+0.30），
  //   侧视时整条上臂像一根黑管从后背绕到胸前；而人手真正可见的部分其实只有
  //   桌面上的前臂和手——上臂被桌沿挡掉。所以现在：
  //   上臂不画（由模型自己的手臂承担，桌沿以下自然被桌面遮住），
  //   只画「桌沿 → 手腕」这一段前臂，平贴绿呢桌面，末端接 RiggedHand 的手。
  function updateArmLinks(h) {
    if (!h || !h.armL) return;
    // v2.1：本体手臂已由骨架驱动、模型自带完整前臂与袖口，
    // 再画一根「桌沿 → 手」的连杆就是第二条胳膊，且永远接不上肩膀。
    // 有本体骨架时隐藏连杆，手直接贴腕骨（见 syncArmsToRig）。
    if (h.hideLinks) {
      [h.armL, h.armLF, h.armLE, h.armR, h.armRF, h.armRE].forEach(function (o) { o.visible = false; });
      return;
    }
    const armK = h.armK || 1;
    const restZ = (h.restZ != null) ? h.restZ : -0.54;
    const elbowZRest = (h.elbowZ != null) ? h.elbowZ : (restZ + 0.34);
    [['L', h.armL, h.armLF, h.armLE, h.left], ['R', h.armR, h.armRF, h.armRE, h.right]].forEach(function (e) {
      const side = e[0] === 'L' ? -1 : 1;
      // 上臂：不再绘制（模型自身手臂可见，重复绘制会出现「两条胳膊」）
      e[1].visible = false; e[1].scale.set(0.001, 0.001, 0.001);
      // 腕点：手组中心略往后（+Z）即为前臂与手掌的交界
      _b.set(e[4].position.x, e[4].position.y + 0.004, e[4].position.z + 0.085);
      // 肘点跟随手腕：下注/比牌时手伸向桌心，若肘点仍钉在桌沿，前臂会被拉成
      // 横穿整张桌面的长管子。这里把「肘→腕」距离上限锁在 0.40，
      // 身体前伸由 RiggedBody v2 的躯干骨骼负责，前臂只做短连杆。
      const elbowZ = Math.min(elbowZRest, e[4].position.z + 0.40);
      const cuff = h._cuffLocal && h._cuffLocal[e[0]];
      // 有本体骨架时，前臂从「真实袖口」起画；没有骨架（加载中/回退）才用桌沿兜底
      if (cuff) _e.copy(cuff);
      else _e.set(e[4].position.x * 1.14 + side * 0.015, e[4].position.y - 0.018, elbowZ);
      placeSeg(e[2], _e, _b, 0.80 * armK);
      e[3].position.copy(_e); e[3].scale.setScalar(0.86 * armK);
      e[3].visible = e[2].visible;
    });
  }

  // ---- 手—臂对应（v2.1）----
  // 试过用 CCD 把本体手臂 IK 到桌面：虽然能收敛，但手臂要抬约 90°，
  // 几何式热权重在肩/臂与躯干交界处仍会把一部分躯干、腿部顶点算给手臂骨，
  // 大角度旋转会拉出大面积破面。因此采用零 IK 的稳妥方案：
  //   ① 每帧读取本体腕骨（袖口）的世界位置，作为前臂连杆的真实起点；
  //   ② 正常玩法里手仍在桌面，连杆从袖口连过去 —— 手有来处，不再浮空；
  //   ③ 跳舞/庆祝等大幅动作里手直接贴到腕骨、连杆隐藏，手随骨骼一起挥舞。
  // 完全不改骨骼姿态，因此不会引入任何蒙皮撕裂。
  const _cuffW = new T.Vector3();
  function syncArmsToRig(seat, bigArm) {
    const h = seat.hands, p = seat.person;
    if (!h || !p || !p.bodyRig) return;
    const m = p.bodyRig.map;
    if (!m.LHand || !m.RHand) return;
    seat.group.updateMatrixWorld(true);
    p.bodyRig.root.updateMatrixWorld(true);
    h._cuffLocal = h._cuffLocal || {};
    h.hideLinks = !!bigArm;
    [['L', h.left, 'LHand'], ['R', h.right, 'RHand']].forEach(function (e) {
      m[e[2]].getWorldPosition(_cuffW);
      seat.group.worldToLocal(_cuffW);
      h._cuffLocal[e[0]] = _cuffW.clone();
      if (bigArm) e[1].position.copy(_cuffW);
    });
    updateArmLinks(h);
  }
  // 每个角色一个固定相位种子：全场不再共用同一个节拍，避免「一排机器人齐步舞」
  function seatSeed(pid) {
    const s = String(pid); let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return ((h >>> 0) % 1000) / 1000 * 1.5;
  }
  const BIG_ARM_KINDS = { dance: 1, dance1: 1, dance2: 1, dance3: 1, dance4: 1, win: 1, cheer: 1, stretch: 1, deal: 1 };
  // 座位到「绿呢桌面」边缘的距离（座位局部 -Z 方向）：让手落在桌面上而不是悬在桌沿外
  const FELT_A = 3.05 * FURN_SCALE, FELT_B = 1.95 * FURN_SCALE;     // 与 buildTable 的 felt.scale 一致
  function feltDistance(a) {
    const px = Math.cos(a) * SEAT_RX, pz = Math.sin(a) * SEAT_RZ;
    const k = Math.hypot(px / FELT_A, pz / FELT_B);
    const s = 1 / Math.max(0.0001, k);
    return (1 - s) * Math.hypot(px, pz);
  }
  // 座位局部 (x,z) → 世界坐标（座位 group 的旋转：rotation.y=-a+π/2）
  function seatLocalToWorld(a, x, z) {
    const px = Math.cos(a) * SEAT_RX, pz = Math.sin(a) * SEAT_RZ;
    const rot = -a + Math.PI / 2;
    const c = Math.cos(rot), s = Math.sin(rot);
    return { x: px + x * c + z * s, z: pz - x * s + z * c };
  }
  // ★ 把桌面道具的座位局部坐标钳制到椭圆毛毡内（留 margin 安全边）。
  //   桌面是椭圆（长半轴 FELT_A≈2.04 / 短半轴 FELT_B≈1.31），座位环更靠外，
  //   固定写死的局部偏移（旧装饰高柱/杯托 x=±0.86,z=-0.34）在多数座位角度会落到
  //   椭圆之外 → 筹码悬空在桌外。这里按角度等比回收局部坐标，保证任意人数/角度
  //   都贴着桌布；已在内则原样返回。返回 {x,z}。
  function clampToFelt(a, x, z, margin) {
    const m = margin == null ? 0.05 : margin;
    const ax = Math.max(0.2, FELT_A - m), az = Math.max(0.2, FELT_B - m);
    const inside = function (lx, lz) {
      const w = seatLocalToWorld(a, lx, lz);
      return w.x * w.x / (ax * ax) + w.z * w.z / (az * az) <= 1;
    };
    if (inside(x, z)) return { x: x, z: z };
    // 二分最大安全缩放系数（相对座位中心的局部偏移）
    let lo = 0, hi = 1;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (inside(x * mid, z * mid)) lo = mid; else hi = mid;
    }
    return { x: x * lo, z: z * lo };
  }
  // 手随动作伸向牌位：与 applyCardInteraction 共用同一个 w，保证「手推着牌走」而不是牌自己飘
  function applyHandInteraction(seat, w, kindOverride, phase, handsOverride, progress) {
    // handsOverride：可选的替代手对象（保留扩展位；当前所有人手均为角色自身 RiggedHand，无代理手）。
    const h = handsOverride || seat.hands;
    if (!h) return;
    // progress：动作线性进度 0→1（看牌「先探到牌角再收起」需要区分前后半程，w 的 sin 包络做不到）
    const prog = (progress != null) ? progress : w;
    const k = kindOverride || seat.actionKind;
    // ★ 指令5 · §1.2 硬指标：静止双手平放桌面（x±0.30, y0.92, z-0.20）。
    //   w=0 时所有动作分支都必须精确回到这个 rest，动作「从桌面起始 → 伸出 → 回落」，
    //   修掉旧实现里 bet/look/fold 在 w=0 仍把手停在 z=-0.72 的首帧瞬移缺陷。
    // ★ 静止位：双手平放在自己的绿呢桌面上（前臂贴桌、完整可见），
    //   位置由本座位的桌面边缘距离实测得出（h.restZ），不是写死的 z。
    const rest = { lx: -HAND_REST_X, rx: HAND_REST_X, y: HAND_REST_Y,
                   z: (h.restZ != null ? h.restZ : -0.54) };
    let L = { x: rest.lx, y: rest.y, z: rest.z };
    let R = { x: rest.rx, y: rest.y, z: rest.z };
    let tilt = 0;
    // 统一插值：从 rest 按包络 w 移向各动作目标位，保证起止连续、不跳变
    const to = function (P, tx, ty, tz, t) {
      return { x: P.x + (tx - P.x) * t, y: P.y + (ty - P.y) * t, z: P.z + (tz - P.z) * t };
    };
    switch (k) {
      // 2026-11-22 · 手部动作按按钮差异化：跟注/下注/加注/全下/比牌的轨迹、幅度、阶段各不相同，
      //   与 spawnChipThrow 的筹码数量/弧度/散开同步，画面上一眼能分辨做了什么操作。
      case 'call': {                              // 跟注：右手单手轻推一小把，幅度最小
        const grab = Math.min(1, w / 0.45), toss = Math.max(0, (w - 0.45) / 0.55);
        R = to(R, 0.58, 0.945, -0.60, grab);       // 右手探向筹码簇
        R = to(R, 0.16, 1.01, -1.06, toss);        // 轻推到桌心
        L = to(L, -0.34, 0.93, -0.54, grab * 0.25);// 左手基本不动
        tilt = 0.08 * grab - 0.12 * toss; break;
      }
      case 'bet': {                               // 下注：双手中幅，基准动作
        const grab = Math.min(1, w / 0.50), toss = Math.max(0, (w - 0.50) / 0.50);
        L = to(L, -0.64, 0.945, -0.66, grab);
        R = to(R, 0.64, 0.945, -0.66, grab);
        L = to(L, -0.20, 1.055, -1.24, toss);
        R = to(R, 0.20, 1.055, -1.24, toss);
        tilt = 0.16 * grab - 0.22 * toss; break;
      }
      case 'raise': {                             // 加注：抓起 → 往前推出并轻抬亮相 → 送到桌心
        // ★ 2026-11-23 第一人称验收重标定：原「捧到胸前 y=1.20」在本次尺度（手落到桌沿内侧、
        //   眼位 1.42、视场 66°）下会把双腕顶到 NDC≈1.05，整个亮相段都在画外。
        //   真人「加注」其实是把筹码往前推到桌心并抬一下手掌示意，不是举到胸口 —— 改成前推。
        const grab = Math.min(1, w / 0.40);
        const show = Math.max(0, Math.min(1, (w - 0.22) / 0.34));
        const toss = Math.max(0, (w - 0.66) / 0.34);
        L = to(L, -0.62, 0.95, -0.64, grab);
        R = to(R, 0.62, 0.95, -0.64, grab);
        L = to(L, -0.28, 0.99, -0.86, show);       // 抬起手掌推进到筹码簇上方
        R = to(R, 0.28, 0.99, -0.86, show);
        L = to(L, -0.22, 1.02, -1.28, toss);
        R = to(R, 0.22, 1.02, -1.28, toss);
        tilt = 0.14 * grab - 0.20 * toss; break;
      }
      case 'allin': {                             // 全下：双臂大张横扫、抛得最高最远
        const grab = Math.min(1, w / 0.38), toss = Math.max(0, (w - 0.38) / 0.62);
        L = to(L, -0.74, 0.99, -0.72, grab);
        R = to(R, 0.74, 0.99, -0.72, grab);
        L = to(L, -0.46, 1.16, -1.38, toss);
        R = to(R, 0.46, 1.16, -1.38, toss);
        tilt = 0.22 * grab - 0.32 * toss; break;
      }
      case 'compare': {                           // 比牌：双手前推筹码，牌由 applyCardInteraction 举高亮出
        const grab = Math.min(1, w / 0.50), toss = Math.max(0, (w - 0.50) / 0.50);
        L = to(L, -0.60, 0.95, -0.66, grab);
        R = to(R, 0.60, 0.95, -0.66, grab);
        L = to(L, -0.24, 1.06, -1.18, toss);
        R = to(R, 0.24, 1.06, -1.18, toss);
        tilt = 0.14 * grab - 0.18 * toss; break;
      }
      case 'fold':                              // 双手把牌往外推离并翻背
        L = to(L, -0.32, 0.94, -0.82, w);
        R = to(R, 0.32, 0.94, -0.82, w);
        tilt = -0.08 * w; break;
      case 'look': {                           // 双手抬起牌到眼前看牌（与牌 y 同步抬起）
        // 拟真顺序：手先探到桌面牌角捏住（prog 0→0.42），再随牌收回到胸前持牌位（0.38→0.88）。
        // 用线性 progress 而非 sin(w) 包络区分前后半程，避免「手还没碰到牌，牌就先飘起来」。
        const reach = Math.sin(Math.min(1, prog / 0.30) * Math.PI * 0.5);
        const pull = Math.max(0, Math.min(1, (prog - 0.48) / 0.42));
        L = to(L, -0.31, 1.03, -0.94, reach);
        R = to(R, 0.31, 1.03, -0.94, reach);
        L = to(L, -0.29, 1.10, -0.66, pull);
        R = to(R, 0.29, 1.10, -0.66, pull);
        tilt = -0.30 * w; break;
      }
      // ---- 筹码交互演示动作（四类风格，emote 面板点选）----
      case 'chip_pinch': {                      // 拈单枚：右手拇指食指捏起一枚，轻抬对准后弹出
        const reach = Math.min(1, w / 0.42), flick = Math.max(0, (w - 0.55) / 0.45);
        R = to(R, 0.56, 0.95, -0.62, reach);     // 探向筹码簇
        R = to(R, 0.48, 1.02, -0.78, reach * 0.7); // 捏住轻抬
        R = to(R, 0.26, 1.02, -1.06, flick);     // 弹出到桌心
        L = to(L, -0.32, 0.93, -0.52, reach * 0.2);
        tilt = 0.10 * reach - 0.16 * flick; break;
      }
      case 'chip_scoop': {                      // 双手捧托筹码堆：掌心向上从两侧兜起，齐推向前
        const scoop = Math.min(1, w / 0.46), push = Math.max(0, (w - 0.50) / 0.50);
        L = to(L, -0.58, 0.92, -0.68, scoop);
        R = to(R, 0.58, 0.92, -0.68, scoop);
        L = to(L, -0.38, 1.06, -0.88, scoop * 0.8); // 兜起抬高
        R = to(R, 0.38, 1.06, -0.88, scoop * 0.8);
        L = to(L, -0.24, 1.08, -1.16, push);
        R = to(R, 0.24, 1.08, -1.16, push);
        tilt = 0.20 * scoop - 0.14 * push; break;  // 掌面朝上承托
      }
      case 'chip_sweep': {                      // 抛洒/横扫全推：双臂自外侧大张横扫，高高抛出
        const sweep = Math.min(1, w / 0.40), fling = Math.max(0, (w - 0.42) / 0.58);
        L = to(L, -0.80, 1.00, -0.66, sweep);
        R = to(R, 0.80, 1.00, -0.66, sweep);
        L = to(L, -0.52, 1.20, -1.40, fling);     // 斜上横扫抛远
        R = to(R, 0.52, 1.20, -1.40, fling);
        tilt = 0.26 * sweep - 0.36 * fling; break;
      }
      case 'chip_count': {                      // 数筹码：右手逐枚翻起查验，指尖跟随当前翻起那枚的真实位置
        const pr = (progress != null) ? progress : w;
        const hold = Math.min(1, w / 0.35);
        // ★ 手—筹码对位：读 seat._deskFx 中「当前正在翻的那一枚」（与手同一 g 局部坐标系），
        //   按逐枚窗口把指尖送到它正上方；窗口之间抬起待命，形成清晰的「一枚一枚点过去」。
        const dfx = seat._deskFx;
        const step = dfx && dfx.chips && dfx.chips.length ? dfx.chips : null;
        let tx = 0.34, ty = 0.97, tz = -0.54;
        if (step && step.length) {
          const fi = deskCurIndex(pr, step.length);
          const cur = step[fi] && step[fi].position ? step[fi].position : null;
          if (cur) {
            // 该枚翻起（pulse=1）时手贴到 0.035，翻完/待命时抬到 0.035+0.045=0.08
            const lift = 0.035 + (1 - deskPulse(pr, step.length)) * 0.045;
            tx = cur.x; ty = cur.y + lift; tz = cur.z + 0.015;
          }
        }
        R = to(R, tx, ty, tz, hold);             // 右手贴住当前翻起的筹码
        L = to(L, -0.34, 0.945, -0.56, hold * 0.85); // 左手在左堆扶稳
        tilt = -0.12 * hold; break;
      }
      case 'chip_stack': {                      // 叠筹码：右手逐枚拾起码到堆顶，指尖跟随当前被码的那枚
        const pr = (progress != null) ? progress : w;
        const gather = Math.min(1, w / 0.40);
        const dfx = seat._deskFx;
        const step = dfx && dfx.chips && dfx.chips.length ? dfx.chips : null;
        let tx = 0.34, ty = 0.98, tz = -0.60;
        if (step && step.length) {
          const fi = deskCurIndex(pr, step.length);
          const cur = step[fi] && step[fi].position ? step[fi].position : null;
          if (cur) {
            // 拾起时要高一些（把筹码提起来），码下时贴到堆顶
            const lift = 0.045 + (1 - deskPulse(pr, step.length)) * 0.05;
            tx = cur.x; ty = cur.y + lift; tz = cur.z + 0.015;
          }
        }
        R = to(R, tx, ty, tz, gather);           // 右手跟住正被码放的筹码
        L = to(L, 0.20, 0.955, -0.58, gather * 0.7); // 左手护住已码好的堆
        tilt = 0.08 * gather; break;
      }
      case 'chip_collect': {                    // 收筹码：双手自桌心向自己身前拢回
        const reach = Math.min(1, w / 0.42), pull = Math.max(0, (w - 0.45) / 0.55);
        L = to(L, -0.30, 1.02, -1.02, reach);
        R = to(R, 0.30, 1.02, -1.02, reach);
        L = to(L, -0.52, 0.98, -0.54, pull);      // 拢回自己筹码区
        R = to(R, 0.52, 0.98, -0.54, pull);
        tilt = -0.16 * pull; break;
      }
      case 'dance': {                          // 站起来跳舞：双臂随节拍交替挥舞
        const beat = Math.sin((phase || 0) * Math.PI * 2.2);
        L = to(L, -0.52, 1.30 + beat * 0.12, -0.40, w);
        R = to(R, 0.52, 1.30 - beat * 0.12, -0.40, w);
        tilt = -0.35 * w; break;
      }
      case 'deal':                              // 双手发牌（荷官/玩家共用）
        L = to(L, -0.28, 1.00, -0.76, w);
        R = to(R, 0.28, 1.00, -0.76, w);
        tilt = 0.10 * w; break;
      default: break;
    }
    h.left.position.set(L.x, L.y, L.z);
    h.right.position.set(R.x, R.y, R.z);
    updateArmLinks(h);
    h.left.rotation.x = tilt; h.right.rotation.x = tilt;
    h.left.rotation.y = -0.18; h.right.rotation.y = 0.18;
    // ★ 静止手姿优化（第一视角最刺眼的问题）：原来静止时掌面朝上、五指齐张，从自己眼睛里看
    //   就是两只「讨要式僵尸手」。真人把手搁在牌桌上时，掌面是斜向内下方的，手背朝外。
    //   这里给一个绕前臂轴的内扣角，并按 (1-w) 反向淡出：一旦开始动作（摸牌/捧牌/推筹码）
    //   就回到掌心朝上——持牌与托筹码确实需要掌面承托，不跟既有手势打架。
    const restIn = 1 - Math.max(0, Math.min(1, w * 1.6));
    h.left.rotation.z = -HAND_REST_ROLL * restIn;
    h.right.rotation.z = HAND_REST_ROLL * restIn;
    // ★ 指令5 · §1.2：双手默认平放在桌面自己手牌区前（静止 Idle 也可见、不悬空、不藏桌下）。
    //   手部网格恒为「每个角色自己的一双 RiggedHand」（已剔除身体死手，杜绝第二双手）。
    h.group.visible = true;
    // ★ 骨骼级捏牌：Rig 模型直接用同一 w 驱动五指骨骼弯曲（蒙皮顶点随之变形），
    //   与整体位移/牌位移同步；刚体代理无骨骼时此步跳过。
    if (h.rig && h.rig.left && h.rig.right) {
      // holdT：看牌后手里一直有牌 → 手指维持捏持姿态（否则手是放松摊开的、牌悬在两手之间）
      h.rig.left.update(k, w, prog, seat.holdT || 0);
      h.rig.right.update(k, w, prog, seat.holdT || 0);
    }
  }

  // ---------- 筹码飞行（下注 → 底池 / 底池 → 赢家），由本体手「推 / 收」带动 ----------
  // ★ 指令5 · §1.3：玩家下注时，自己双手从自己筹码区拿筹码推到桌子中心（本局留底池）；
  //   牌局结束后，由胜利的玩家把底池筹码收回自己的筹码区。此处用一段抛物线飞行做视觉呈现。
  let flyers = [];
  // ★ 本局驻留筹码（2026-11-28）：下注/跟注的筹码飞到桌心、完成物理落定后不再销毁，
  //   转入 settledChips 静止留在桌面上，直到本局结束（新局 deal / reset）才清空。
  //   这样玩家能看到「自己扔出的筹码真实堆在底池里」，而不是飞完凭空消失。
  let settledChips = [];
  function makeFlyChip(colorHex) {
    const g = new T.Group();
    // 飞行筹码与桌面筹码同款：现成 CC0 圆盘模型（用飞行尺寸归一化），未加载则回退圆柱
    if (chipTemplateGeo) {
      const geo = chipTemplateGeo.clone();
      geo.scale(FLY_CHIP_R / CHIP_R, FLY_CHIP_H / CHIP_H, FLY_CHIP_R / CHIP_R);
      const body = new T.Mesh(geo, chipBodyMat(colorHex));
      g.add(body);
    } else {
      new T.Mesh(new T.CylinderGeometry(FLY_CHIP_R, FLY_CHIP_R, FLY_CHIP_H, 18),
        chipBodyMat(colorHex), g, 0, 0, 0);
    }
    // 白色侧环带 + 顶面白心/白环（赌场筹码标志），与桌面筹码外观统一；飞行翻滚时顶面白心让旋转更明显
    const bandMat = chipBandMat();
    const band = new T.Mesh(new T.TorusGeometry(FLY_CHIP_R, FLY_CHIP_H * 0.30, 6, 20), bandMat);
    band.rotation.x = Math.PI / 2; g.add(band);
    const cap = new T.Mesh(new T.CylinderGeometry(FLY_CHIP_R * 0.34, FLY_CHIP_R * 0.34, FLY_CHIP_H * 0.22, 16), bandMat);
    cap.position.y = FLY_CHIP_H / 2 + 0.0006; g.add(cap);
    const ring = new T.Mesh(new T.TorusGeometry(FLY_CHIP_R * 0.70, FLY_CHIP_H * 0.16, 6, 20), bandMat);
    ring.rotation.x = Math.PI / 2; ring.position.y = FLY_CHIP_H / 2 + 0.0008; g.add(ring);
    g.traverse(function (o) { if (o.isMesh) { o.castShadow = true; } });
    return g;
  }
  function spawnChipFly(fromGroup, toGroup, count, colorHex, dur) {
    if (!fromGroup || !toGroup || !scene) return;
    const from = new T.Vector3(); fromGroup.getWorldPosition(from);
    const to = new T.Vector3(); toGroup.getWorldPosition(to);
    for (let i = 0; i < count; i++) {
      const c = makeFlyChip(colorHex);
      c.position.copy(from); c.rotation.y = Math.random() * Math.PI;
      c.userData.t0 = performance.now() + i * 70;
      c.userData.dur = dur || 900;
      c.userData.arc = 0.22 + Math.random() * 0.16;
      c.userData.from = from.clone(); c.userData.to = to.clone();
      scene.add(c); flyers.push(c);
    }
  }
  // 本轮 · 跟注/比牌「双手往桌心丢筹码」：飞行筹码从【两只手的当前世界位置】出发，
  // 沿抛物线落向桌心底池，与手部动作同一个 w 包络同步（手推出 → 筹码离手 → 手回落）。
  function spawnChipThrow(seat, count, colorHex, dur, spec, settle) {
    if (!seat || !potGroup || !scene) return;
    const to = new T.Vector3(); potGroup.getWorldPosition(to);
    // 起点源：代理手(RiggedHand)优先；正式绑定角色(Rocketbox)无 seat.hands，
    //   改用其左右手腕骨骼的世界坐标。旧 guard `!seat.hands` 会让全部正式角色
    //   下注时不抛任何筹码——这是换正式模型后遗留的真实缺陷，此处修复。
    const hands = [];
    if (seat.hands && seat.hands.left && seat.hands.right) {
      hands.push(seat.hands.left, seat.hands.right);
    } else {
      const b = seat.person && seat.person.bones;
      // ★ 起点用【食指指尖】而非腕骨（2026-11-23 筹码交互重做）：指尖才是真正捏住筹码的部位，
      //   筹码从指尖脱手飞出，与手指「抓→推」握姿一致；腕骨起点会让筹码从手腕凭空冒出。
      //   缺指骨时依次退回 Index2 / 腕骨，保证回退模型仍可飞筹码。
      const li = b && (b.LeftIndex3 || b.LeftIndex2 || b.LeftHand);
      const ri = b && (b.RightIndex3 || b.RightIndex2 || b.RightHand);
      if (li) hands.push(li);
      if (ri) hands.push(ri);
    }
    if (!hands.length) return;
    const n = count || 6;
    const sp = spec || {};
    const baseArc = sp.arc != null ? sp.arc : 0.34;
    const spread = sp.spread != null ? sp.spread : 0.36;
    const gap = sp.gap != null ? sp.gap : 60;
    const stagger = sp.stagger != null ? sp.stagger : 58;
    for (let i = 0; i < n; i++) {
      const src = hands[i % hands.length];
      if (src.updateWorldMatrix) src.updateWorldMatrix(true, false);
      const from = new T.Vector3(); src.getWorldPosition(from);
      const c = makeFlyChip(colorHex);
      c.position.copy(from); c.rotation.y = Math.random() * Math.PI;
      c.userData.t0 = performance.now() + 40 + i * stagger;   // 短延迟后开始「抓在手上」
      c.userData.dur = dur || 780;
      c.userData.arc = baseArc + Math.random() * (baseArc * 0.42);   // 抛物线高度按动作差异化
      c.userData.from = from.clone();
      // 落点散开度随动作变化：全下散一大片，跟注精准落中心
      const ring = Math.sqrt(Math.random()) * spread;
      const ang = Math.random() * Math.PI * 2;
      c.userData.to = to.clone().add(new T.Vector3(
        Math.cos(ang) * ring, 0, Math.sin(ang) * ring * 0.7));
      // 飞行中自转速度也按弧线走，梭哈的筹码翻滚更明显
      c.userData.spin = 0.18 + baseArc * 0.5;
      // ★ 拟真物理：抓取阶段贴着骨骼移动 → 脱手 → 抛物线翻滚 → 落桌回弹滑动躺平
      c.userData.src = src;                                   // 抓取阶段跟随的手/腕骨骼
      c.userData.release = 0.10 + Math.random() * 0.06;      // 脱手进度（前 10~16% 贴手）
      c.userData.roll = 0.38 + Math.random() * 0.10;         // 落桌后减速躺平时长（相对 dur）
      c.userData.spinX = 0.16 + Math.random() * 0.22;        // 绕 X/Z 翻滚角速度（每帧弧度增量）
      c.userData.spinZ = 0.10 + Math.random() * 0.16;
      const hdx = to.x - from.x, hdz = to.z - from.z, hlen = Math.hypot(hdx, hdz) || 1;
      c.userData.slideDx = hdx / hlen; c.userData.slideDz = hdz / hlen;  // 落点惯性滑动方向
      c.userData.slide = 0.03 + Math.random() * 0.06;        // 落点滑动距离
      c.userData.settle = !!settle;                          // 玩法下注：落定后驻留桌面到本局结束
      scene.add(c); flyers.push(c);
    }
  }
  let flyerFrozen = null;   // 视觉验收：冻结飞行筹码在指定进度
  const _flySrc = new T.Vector3();
  function updateFlyers(now) {
    for (let i = flyers.length - 1; i >= 0; i--) {
      const c = flyers[i], u = c.userData;
      let p = flyerFrozen != null ? flyerFrozen : (now - u.t0) / u.dur;
      if (flyerFrozen == null) {
        if (p < 0) { c.visible = false; continue; }
        if (p >= 1 + (u.roll || 0.4)) {
          // 玩法下注(u.settle=true)：物理落定后驻留桌面直到本局结束；演示 emote 飞行仍完成后销毁。
          if (u.settle && scene) {
            c.position.y = u.to.y + 0.012;              // 稳稳躺在桌面高度
            c.rotation.x = u.landRot ? u.landRot.x * 0.06 : 0;
            c.rotation.z = u.landRot ? u.landRot.z * 0.06 : 0;
            settledChips.push(c);
          } else if (c.parent) c.parent.remove(c);
          flyers.splice(i, 1); continue;
        }
      }
      c.visible = true;
      const release = u.release != null ? u.release : 0.12, roll = u.roll || 0.4;
      if (p < release) {
        // ① 抓取阶段：筹码贴着腕骨移动（离手前不飘、不穿手模）
        const src = u.src;
        if (src && src.getWorldPosition) {
          src.getWorldPosition(_flySrc); _flySrc.y += 0.02;
          c.position.lerp(_flySrc, 0.55);
        } else c.position.copy(u.from);
        c.rotation.set(0, c.rotation.y, 0);
      } else if (p < 1) {
        // ② 飞行阶段：抛物线 + 三轴翻滚，接近落点时一次小幅触桌回弹
        const fp = (p - release) / (1 - release);
        c.position.lerpVectors(u.from, u.to, fp);
        c.position.y += Math.sin(fp * Math.PI) * u.arc;
        if (fp > 0.82) c.position.y += Math.sin((fp - 0.82) / 0.18 * Math.PI) * 0.028;
        c.rotation.x += (u.spinX != null ? u.spinX : 0.20);
        c.rotation.z += (u.spinZ != null ? u.spinZ : 0.12);
        c.rotation.y += (u.spin || 0.25);
      } else {
        // ③ 落桌阶段：惯性滑动 + 翻滚衰减躺平（进度驱动，不依赖帧率）
        if (!u.landRot) u.landRot = { x: c.rotation.x, y: c.rotation.y, z: c.rotation.z };
        const rt = Math.min(1, (p - 1) / roll);
        const ease = rt * rt;                          // 滑动减速
        const settle = 1 - Math.pow(1 - rt, 3);        // 翻滚停止 easeOutCubic
        c.position.set(u.to.x + (u.slideDx || 0) * (u.slide || 0) * ease,
          u.to.y + 0.012,
          u.to.z + (u.slideDz || 0) * (u.slide || 0) * ease);
        c.rotation.x = u.landRot.x * (1 - settle);
        c.rotation.z = u.landRot.z * (1 - settle);
        c.rotation.y = u.landRot.y + (u.spin || 0.25) * 0.6 * rt;
      }
    }
  }
  function clearFlyers() { flyers.forEach(function (c) { if (c.parent) c.parent.remove(c); }); flyers = []; flyerFrozen = null; }
  function clearSettled() { settledChips.forEach(function (c) { if (c.parent) c.parent.remove(c); }); settledChips = []; }

  // ---------- 指令5复优化 · 视频发牌动作 ----------
  // 新一局由荷官从发牌托盘把牌逐张滑向「各座位 3 张 + 桌心 3 张」；飞行牌一律用牌背，
  // 不携带任何点数/花色，落位即移除；真实手牌仍由运行时 state 渲染（玩法/数值零改动）。
  // 与 app.js 的 Voice.say('deal','dealer') 同帧触发（table3d.js 在 handNumber 变化时调用 deal）。
  function spawnDealCards(state) {
    clearDealCards();
    if (!scene || !dealerSeat) return;
    const from = new T.Vector3(); dealerSeat.group.localToWorld(from.set(0, 0.97, 0.86));
    const targets = [];
    seats.forEach(function (s) {
      if (!s.cards || !s.group.visible) return;
      for (let k = 0; k < 3; k++) {
        const v = s.cards.localToWorld(new T.Vector3((k - 1) * 0.34 * CARD_SCALE, 0.01 + k * 0.014, 0));
        targets.push(v);
      }
    });
    if (centerGroup) {
      const cc = centerGroup.getObjectByName('centerCards');
      if (cc) for (let k = 0; k < 3; k++) targets.push(cc.localToWorld(new T.Vector3((k - 1) * 0.34 * CARD_SCALE, 0.02, 0)));
    }
    if (!targets.length) return;
    const t0 = performance.now();
    targets.forEach(function (to, i) {
      const c = makeCard(null, false);          // 牌背：杜绝从参考图带入牌面数值
      c.position.copy(from);
      c.rotation.x = -0.10;
      c.userData.t0 = t0 + i * 105;             // 逐张错开，形成「一张张发」的节奏
      c.userData.dur = 620;
      c.userData.from = from.clone(); c.userData.to = to.clone();
      c.userData.arc = 0.16 + (i % 3) * 0.035;
      c.traverse(function (o) { if (o.isMesh) o.castShadow = true; });
      scene.add(c); dealCards.push(c);
    });
  }
  function updateDealCards() {
    // 与 t0 同用 performance.now()，避免 rAF 时间戳在无头/节流环境下与 t0 不同源导致整批瞬移消失
    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0;
    for (let i = dealCards.length - 1; i >= 0; i--) {
      const c = dealCards[i], u = c.userData;
      // dealFrozen 仅供视觉验收：冻结在指定进度 0~1，正常玩法恒为 null
      let p = (dealFrozen != null) ? dealFrozen : (now - u.t0) / u.dur;
      if (dealFrozen == null) {
        if (p < 0) { c.visible = false; continue; }
        if (p >= 1) { scene.remove(c); dealCards.splice(i, 1); continue; }
      }
      c.visible = true;
      const e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;   // easeInOutQuad：滑牌不突跳
      c.position.lerpVectors(u.from, u.to, e);
      c.position.y += Math.sin(p * Math.PI) * u.arc;                        // 轻微抛物线，牌不穿桌
      c.rotation.y = Math.sin(p * Math.PI) * 0.22;                           // 滑行中轻微摆正
      c.rotation.x = -0.10 - 0.12 * Math.sin(p * Math.PI);
    }
  }
  function clearDealCards() {
    dealCards.forEach(function (c) { if (c.parent) c.parent.remove(c); });
    dealCards = [];
  }

  function updatePot(pot) {
    if (!potGroup) return;
    while (potGroup.children.length) potGroup.remove(potGroup.children[0]);
    // ★ 底池筹码重做（2026-11-23）：由「5 点散撒」改成「3 摞整齐同色矮堆」——
    //   底池是所有人推入筹码的汇聚点，真人桌上是一小摞一小摞码好的，不是撒开的硬币。
    //   枚数仍由运行时 pot 决定（不改数值）；每摞上限 5 枚，同色。
    const n = Math.max(1, Math.min(15, Math.ceil((pot || 0) / 8)));
    const POT_STACKS = [
      { x: -0.20, z: 0.02 }, { x: 0.00, z: -0.05 }, { x: 0.20, z: 0.02 },
    ];
    const cap = 5;
    let left = n;
    POT_STACKS.forEach(function (s, si) {
      const want = Math.ceil(left / (POT_STACKS.length - si));
      left -= want;
      const stacked = Math.min(cap, want);
      const hex = CHIP_PALETTE[(si * 2 + 1) % CHIP_PALETTE.length];
      for (let i = 0; i < stacked; i++) {
        oneChip(potGroup, s.x, CHIP_H / 2 + i * CHIP_STEP, s.z, hex);
      }
      for (let j = 0; j < want - stacked; j++) {
        oneChip(potGroup, s.x + (rnd(si * 17 + j * 5) - 0.5) * 0.12, CHIP_H / 2,
          s.z + 0.10 + rnd(si * 7 + j) * 0.05, hex);
      }
    });
    contactPatch(potGroup, 0, 0, 0.95, 0.45, 0.004);
  }

  // ---------- 座位布局（几何不变） ----------
  // 指令5复优化 · §7：荷官独占远端 -Z（a=3π/2），玩家全部落在「近端半圆」a∈[0,π]，
  // 即 右(0) → 近端(π/2) → 左(π) 对称排布。修掉旧公式在 3 人局把 p2 放到 a=3π/2
  // 与荷官 z=-2.62 重叠（名牌叠在发牌托盘上）的缺陷；同时左右玩家不再被画面裁切。
  const SEAT_RX = 3.50 * FURN_SCALE, SEAT_RZ = 2.32 * FURN_SCALE;   // 与桌面同比缩放，人物相对桌子更饱满
  function seatAngle(i, total) {
    const n = Math.max(2, total);
    if (n === 1) return Math.PI / 2;
    return Math.PI * (1 - i / (n - 1));
  }
  function makePerson(role) {
    // 写实 PBR 数字人（正式 Humanoid 模型注册后由 Provider 自动优先）
    return CP ? CP.instantiate(role) : null;
  }

  // ---------- 正式 Rocketbox / Humanoid 骨架：rest-relative 驱动 ----------
  function isOfficialRig(p) {
    return !!(p && p.group && p.group.userData && p.group.userData.isRigged &&
      p.bones && p.skeleton && p.bindQ);
  }
  // 把骨骼的实际骨段方向对准目标方向，完全不假定局部 X/Y/Z 的解剖含义。
  function aimBone(person, boneName, childName, target) {
    const bone = person.bones[boneName], child = person.bones[childName];
    if (!bone || !child || !bone.parent) return;
    person.group.updateMatrixWorld(true);
    const a = bone.getWorldPosition(new T.Vector3());
    const b = child.getWorldPosition(new T.Vector3());
    const from = b.sub(a).normalize();
    const to = target.clone().normalize();
    const delta = new T.Quaternion().setFromUnitVectors(from, to);
    const worldQ = bone.getWorldQuaternion(new T.Quaternion());
    const parentQ = bone.parent.getWorldQuaternion(new T.Quaternion());
    bone.quaternion.copy(parentQ.invert().multiply(delta).multiply(worldQ));
    person.group.updateMatrixWorld(true);
  }
  // SkinnedMesh 的几何 boundingBox 仍是站立 bind pose；必须逐顶点取蒙皮后位置测量真实坐姿。
  function measurePersonBox(person) {
    person.group.updateMatrixWorld(true);
    const box = new T.Box3();
    const v = new T.Vector3();
    person.group.traverse(function (o) {
      if (!o.isMesh || !o.geometry || !o.geometry.getAttribute('position')) return;
      const pos = o.geometry.getAttribute('position');
      for (let i = 0; i < pos.count; i++) {
        o.getVertexPosition(i, v);
        o.localToWorld(v);
        box.expandByPoint(v);
      }
    });
    return box;
  }
  // ★ 坐姿「臀底」高度（2026-11-23，第一人称看不到手的根因修复）：
  //   measurePersonBox 返回的最低点包含【脚底】—— 坐姿时双腿是向前伸出的，
  //   脚底往往比大腿底更低。用它去对齐椅面顶面，等于「让脚踩在椅面上」，
  //   整个人被抬高约 0.45m（实测：髋点在座面之上 0.48m，真人才 0.12m），
  //   于是肩点落在 1.70m、比桌面高 0.79m —— 手臂全长只有 0.494m，手永远够不到桌面，
  //   第一人称也就永远看不到自己的手。
  //   正确做法：只统计【髋骨下方一截躯干/骨盆】的顶点，取它的最低点作为「臀底」，
  //   让臀底坐在椅面上。腿和脚自然垂到椅面以下。
  //   实现：按顶点到 Hips 骨点的距离做筛选（骨盆半径约 0.20m，取 1.6 倍容差），
  //   并且必须落在髋点下方（v.y < hipsY），避免把腰部以上的顶点算进来。
  function measureSeatBottom(person) {
    const hips = person.bones && person.bones.Hips;
    if (!hips) return null;
    person.group.updateMatrixWorld(true);
    const hipsW = hips.getWorldPosition(new T.Vector3());
    const v = new T.Vector3();
    let low = Infinity, n = 0;
    // ★ 臀底 = 「髋点正下方一小段范围内最低的顶点」（2026-11-23 定标）：
    //   R 太大会把大腿内侧也算进来 → 臀底被量到大腿下沿，人物陷进椅子 0.12~0.27m（实测）；
    //   R 太小则可能落到髋骨和坐垫之间，量不到真正的臀面。0.16m 是实测最稳的一档
    //   （骨盆半宽约 0.15~0.18m，正是臀部的实际宽度）。
    const R = 0.16;
    person.group.traverse(function (o) {
      if (!o.isMesh || !o.geometry || !o.geometry.getAttribute('position')) return;
      const pos = o.geometry.getAttribute('position');
      for (let i = 0; i < pos.count; i++) {
        o.getVertexPosition(i, v);
        o.localToWorld(v);
        if (v.y > hipsW.y) continue;             // 只要髋点以下的顶点
        const dx = v.x - hipsW.x, dz = v.z - hipsW.z;
        if (dx * dx + dz * dz > R * R) continue; // 只看臀部正下方，排除大腿/膝/脚
        if (v.y < low) { low = v.y; n++; }
      }
    });
    if (!Number.isFinite(low) || !n) return null;
    // ★ 同时给出「人物 group 局部」的 y —— seatTransform 需要的是局部量（再 ×s + posY），
    //   用 worldToLocal 精确换算，不要用「(world - g.position.y) / scale」反算：
    //   g 上还带着 rotation.y，反算会引入误差，人物会陷进椅子里（实测偏 0.12~0.27m）。
    const lowLocal = person.group.worldToLocal(new T.Vector3(0, low, 0)).y;
    return { worldY: low, localY: lowLocal, hipsWorldY: hipsW.y, samples: n };
  }
  // 坐姿手臂目标在「人物局部」空间定义（局部 +Z = 人物正前方 = 朝桌心），
  // 再按人物当前世界朝向转成世界向量传给 aimBone。这样环形座位上每个人都朝自己的桌心摆臂，
  // 而不是全部朝同一个世界方向（旧实现的隐患）。
  const SIT_ARM = {
    // ★ 2026-11-23 第十版：手臂必须「向下伸到桌面」，不能水平前伸。
    //   落座基准修好之后肩点降到 y≈1.33（比桌面 0.91 只高 0.42m），手臂全长 0.494m，
    //   理论上够得到桌面了。但如果仍按旧值水平前伸，腕会停在 y≈1.23 —— 只比肩低 10cm，
    //   离相机只有 0.26m，在 66° 视锥里横向偏移 0.24m 就已经被推到画面外（实测 NDC ±1.5）。
    //   改成「上臂向下前伸、前臂继续下压」后腕落到 y≈1.02（手背贴桌面），
    //   整条手臂从画面下沿伸向桌心，第一人称才看得到自己的手。
    upper: [0.20, -0.62, 0.76],   // 肩→肘：略外、明显下垂、前伸
    fore:  [0.02, -0.18, 0.98],   // 肘→腕：继续往前下方压到桌面
    hand:  [0.02, 0.00, 1.00],    // 腕→食指：平伸
  };
  // 静止手掌绕「腕→食指」轴的内旋角（1.25 rad ≈ 72°）。0 = 原来的掌心朝上摊平。
  const SIT_HAND_ROLL = 1.25;
  // 绕「腕→食指」轴滚动手掌：纯朝向调整，不改变骨骼长度与手的位置，因此不会产生穿插。
  function rollSitHand(person, side, angle) {
    if (!angle) return;
    const hb = person.bones[side + 'Hand'], ib = person.bones[side + 'Index1'];
    if (!hb || !ib) return;
    person.group.updateMatrixWorld(true);
    const axis = ib.getWorldPosition(new T.Vector3())
      .sub(hb.getWorldPosition(new T.Vector3()));
    if (axis.lengthSq() < 1e-8) return;
    // 世界轴 → 该骨骼局部轴（quaternion.multiply 是局部后乘，必须换到局部再转）
    const inv = hb.getWorldQuaternion(new T.Quaternion()).invert();
    const local = axis.normalize().applyQuaternion(inv).normalize();
    hb.quaternion.multiply(new T.Quaternion().setFromAxisAngle(local, angle));
    person.group.updateMatrixWorld(true);
  }
  function aimLocal(person, bone, child, x, y, z) {
    const q = person.group.getWorldQuaternion(new T.Quaternion());
    aimBone(person, bone, child, new T.Vector3(x, y, z).applyQuaternion(q));
  }
  // 坐姿 rest → 站立 rest 的腿部混合：w1 控制大腿、w0 控制小腿（0~1）。
  // 两处共用同一算法 —— prepareOfficialSit 里用它量「站起要抬高多少」，
  // applyOfficialDance / applyOfficialPose 里用它实际摆腿。算法一致才能保证量的和画的一致。
  function standLegsMix(person, w1, w0) {
    const mix = function (name, w) {
      const b = person.bones[name];
      if (!b || !person.sitQ || !person.sitQ[name] || !person.bindQ[name]) return;
      b.quaternion.copy(person.sitQ[name]).slerp(person.bindQ[name], Math.max(0, Math.min(1, w)));
      // 同步写入本帧基准，后续 rotOfficial 叠加摆腿时不会被 _frameQ 的旧坐姿覆盖回去
      if (person._frameQ && person._frameQ[name]) person._frameQ[name].copy(b.quaternion);
    };
    mix('LeftUpperLeg', w1); mix('RightUpperLeg', w1);
    mix('LeftLowerLeg', w0); mix('RightLowerLeg', w0);
  }
  function prepareOfficialSit(person) {
    if (!isOfficialRig(person) || person._sitReady) return;
    const g = person.group;
    if (person.actionRoot) { person.actionRoot.position.set(0, 0, 0); person.actionRoot.rotation.set(0, 0, 0); }
    Object.keys(person.bindQ).forEach(function (n) { person.bones[n].quaternion.copy(person.bindQ[n]); });
    g.updateMatrixWorld(true);
    person._standMinY = measurePersonBox(person).min.y;
    ['Left', 'Right'].forEach(function (side) {
      const sign = side === 'Left' ? 1 : -1;
      // 站立 A-pose → 坐姿：大腿向前、膝下小腿向下；双脚保留模型原始落地姿态。
      aimBone(person, side + 'UpperLeg', side + 'LowerLeg', new T.Vector3(0, -0.10, 1));
      aimBone(person, side + 'LowerLeg', side + 'Foot', new T.Vector3(0, -1, 0.10));
      // 手臂自然搭在桌面：上臂下垂减半+前伸，前臂水平前伸，手腕贴桌。左右镜像。
      aimLocal(person, side + 'UpperArm', side + 'LowerArm', sign * SIT_ARM.upper[0], SIT_ARM.upper[1], SIT_ARM.upper[2]);
      aimLocal(person, side + 'LowerArm', side + 'Hand', sign * SIT_ARM.fore[0], SIT_ARM.fore[1], SIT_ARM.fore[2]);
      aimLocal(person, side + 'Hand', side + 'Index1', sign * SIT_ARM.hand[0], SIT_ARM.hand[1], SIT_ARM.hand[2]);
      // ★ 静止手掌内旋：aimLocal 只保证「手指指向」，掌面朝向由最短弧决定 —— 结果是掌心朝上、
      //   五指摊平，从第一视角看就是两只讨要式的手。这里再绕「腕→食指」这根轴滚一下，
      //   只改朝向、不动任何骨骼位置，掌面转为朝内下方（前臂内侧贴桌、手背朝外）。
      rollSitHand(person, side, (side === 'Left' ? -1 : 1) * SIT_HAND_ROLL);
    });
    g.updateMatrixWorld(true);
    // 先把坐姿 rest 存下来（下面测站起高度时要把骨骼临时摆直再复位）
    person.sitQ = {}; person.sitWorldQ = {};
    Object.keys(person.bones).forEach(function (n) {
      const b = person.bones[n]; if (!b) return;
      person.sitQ[n] = b.quaternion.clone();
      person.sitWorldQ[n] = b.getWorldQuaternion(new T.Quaternion());
    });
    // ★ 实测「腿伸直后，人物最低点相对坐姿最低点抬高多少」（2026-11-23）：
    //   坐姿是大腿水平前伸、小腿收回；腿一旦直立，脚底就从「膝下方」落到「髋部正下方」。
    //   这个高度差完全由模型比例决定（各角色不同），所以当场把双腿摆直量一次，
    //   结果写进 _standFootRise —— 站起动画用它把人物整体顶到「脚踩地」，不再用经验常数。
    (function measureStandRise() {
      // ★ 闭环实测（2026-11-23）：不推算腿长，直接把骨骼摆成「站直」姿态，量一次实际最低点
      //   （含鞋底），坐姿最低点与它之差就是站起时必须往上顶的量。这样无论 bind pose
      //   是 A-pose 还是 T-pose、鞋底多厚，结果都严格对得上渲染出来的画面。
      const sitLow = measurePersonBox(person).min.y;
      // 双腿摆成「站直」（与播放时同一套算法，见 standLegsMix）
      standLegsMix(person, 1, 1);
      g.updateMatrixWorld(true);
      const standLow = measurePersonBox(person).min.y;
      person._sitLowMeasured = sitLow;
      person._standLowMeasured = standLow;
      person._standFootRise = Math.max(0, sitLow - standLow);
      // 复位到坐姿 rest
      Object.keys(person.sitQ).forEach(function (n) {
        if (person.bones[n]) person.bones[n].quaternion.copy(person.sitQ[n]);
      });
      g.updateMatrixWorld(true);
    })();
    person._sitReady = true;
  }
  function resetOfficialBones(person, stand) {
    const rise = stand || 0;
    person._frameQ = {};
    Object.keys(person.bindQ).forEach(function (n) {
      const b = person.bones[n];
      b.quaternion.copy(person.sitQ[n]);
      if (rise > 0) b.quaternion.slerp(person.bindQ[n], rise);
      person._frameQ[n] = b.quaternion.clone();
    });
  }
  // 在坐姿/站姿 rest 上叠加世界轴增量；转换到骨骼局部空间，避免不同骨架轴向造成反折。
  function rotOfficial(person, name, x, y, z, stand) {
    const b = person.bones[name];
    if (!b || !person._frameQ[name]) return;
    // ★ 记录当前帧骨骼基准：站起动画里腿已经由 standLegsMix 写成「坐/站插值」的姿态，
    //   如果 rotOfficial 每次都 copy(_frameQ) 会把那次插值抹掉（实测站起后腿仍是坐姿）。
    //   调用方若先写 _frameQ[name]（见 standLegsMix），这里就自然以最新姿态为基准。
    if (person._frameDirty && person._frameDirty[name]) person._frameQ[name].copy(b.quaternion);
    const restWorld = (stand ? person.bindWorldQ[name] : person.sitWorldQ[name]) || person.bindWorldQ[name];
    b.quaternion.copy(person._frameQ[name]);
    const inv = restWorld.clone().invert();
    const vals = [[1, 0, 0, x], [0, 1, 0, y], [0, 0, 1, z]];
    vals.forEach(function (v) {
      if (!v[3]) return;
      const axis = new T.Vector3(v[0], v[1], v[2]).applyQuaternion(inv).normalize();
      b.quaternion.multiply(new T.Quaternion().setFromAxisAngle(axis, v[3]));
    });
  }
  const FACE_MAP = {
    smile: ['AK_44_MouthSmileLeft', 'AK_45_MouthSmileRight'],
    frown: ['AK_30_MouthFrownLeft', 'AK_31_MouthFrownRight'],
    jawOpen: ['AK_25_JawOpen'],
    blinkLeft: ['AK_09_EyeBlinkLeft'], blinkRight: ['AK_10_EyeBlinkRight'],
    browUp: ['AK_03_BrowInnerUp'],
    browDown: ['AK_01_BrowDownLeft', 'AK_02_BrowDownRight'],
    squintLeft: ['AK_19_EyeSquintLeft'], squintRight: ['AK_20_EyeSquintRight'],
    // ★ 表情加强（2026-11-23）：只补 ARKit(AK_) 目标，不混用 FACS/Vive，避免多套在线性叠加时过度变形。
    //   目的：把「微笑/生气/惊讶」从几乎看不出的 1~2 个目标，扩成嘴角+颧+眉+眼的多目标组合，
    //   让 3D 牌桌这种远距离视角也能一眼看出表情变化。
    browOuterUp: ['AK_04_BrowOuterUpLeft', 'AK_05_BrowOuterUpRight'],
    cheekSquint: ['AK_07_CheekSquintLeft', 'AK_08_CheekSquintRight'],
    dimple: ['AK_28_MouthDimpleLeft', 'AK_29_MouthDimpleRight'],
    mouthUpperUp: ['AK_48_MouthUpperUpLeft', 'AK_49_MouthUpperUpRight'],
    mouthPress: ['AK_36_MouthPressLeft', 'AK_37_MouthPressRight'],
    mouthPucker: ['AK_38_MouthPucker'],
    noseSneer: ['AK_50_NoseSneerLeft', 'AK_51_NoseSneerRight'],
  };
  function setFace(person, key, value) {
    (FACE_MAP[key] || []).forEach(function (name) {
      person.morphMeshes.forEach(function (m) {
        const i = m.morphTargetDictionary[name];
        if (i != null) m.morphTargetInfluences[i] = value;
      });
    });
  }
  // ===== 说话口型（viseme）驱动 =====
  // 调研《人物模型-现成动作系统与语音包资源调研》落地：Rocketbox 175 个 ARKit morph 里的
  // 口型通道一直闲置，语音播报只有声音没有嘴型。这里把 voice.js 的音节电平映射成真实口型：
  //   A 音（张大）→ JawOpen；O/U 圆唇 → MouthPucker；闭唇辅音 → MouthPress；说话带一点上唇抬。
  // 电平 level∈[0,1] 由 voice.js 按 4.2Hz 音节节奏生成，与音频播放严格同步（同一时钟）。
  const VISEME_MAP = {
    jawA: ['AK_25_JawOpen'],
    lipRound: ['AK_38_MouthPucker'],
    lipClose: ['AK_36_MouthPressLeft', 'AK_37_MouthPressRight'],
    lipWide: ['AK_44_MouthSmileLeft', 'AK_45_MouthSmileRight'],
    upperUp: ['AK_48_MouthUpperUpLeft', 'AK_49_MouthUpperUpRight'],
  };
  function setViseme(person, key, value) {
    (VISEME_MAP[key] || []).forEach(function (name) {
      person.morphMeshes.forEach(function (m) {
        const i = m.morphTargetDictionary[name];
        // 取最大值而非覆盖：说话口型与情绪表情可叠加（笑着说话时嘴角保持上扬）
        if (i != null) m.morphTargetInfluences[i] = Math.max(m.morphTargetInfluences[i] || 0, value);
      });
    });
  }
  // level：0~1 音节电平；t：秒，用于口型在元音/辅音间轮换，避免一直张着一个口型。
  function applySpeechViseme(person, level, t) {
    if (!person.morphMeshes || !person.morphMeshes.length || !(level > 0)) return;
    const v = Math.max(0, Math.min(1, level));
    // 音节相位：约每 0.24s 换一次口型（对应汉语一个音节），在「张口/圆唇/展唇/闭唇」间轮换
    const phase = ((t || 0) * 4.2) % 1;
    const jaw = (0.42 + 0.26 * Math.sin(phase * Math.PI)) * v;   // 主开合：张到 ~0.68
    setViseme(person, 'jawA', jaw);
    setViseme(person, 'upperUp', jaw * 0.30);
    if (phase < 0.33) setViseme(person, 'lipRound', v * 0.28 * Math.sin(phase / 0.33 * Math.PI));
    else if (phase < 0.66) setViseme(person, 'lipWide', v * 0.20 * Math.sin((phase - 0.33) / 0.33 * Math.PI));
    else setViseme(person, 'lipClose', v * 0.34 * Math.sin((phase - 0.66) / 0.34 * Math.PI));
  }

  // ===== 表情预设（ARKit 组合）与社交动作表（数据驱动，供联网按钮触发） =====
  // 表情预设：数值为 0~1 强度，叠加在周期眨眼之上。
  // ★ 2026-11-23 加强：原预设大多只驱动 1 个 morph（smile:0.85），牌桌这种 3~4 米远的
  //   视角几乎看不出变化 —— 用户反馈「有的人物表情点了没反应」。现在每个预设都按真实
  //   面部肌群组合（嘴角上提 + 颧部挤压 + 眉/眼配合），保证远处也能一眼辨识情绪。
  const FACE_PRESETS = {
    smile:    { smile: 0.95, cheekSquint: 0.32, dimple: 0.26, mouthUpperUp: 0.18 },
    laugh:    { smile: 1.00, jawOpen: 0.58, cheekSquint: 0.48, squintLeft: 0.38, squintRight: 0.38, browUp: 0.20 },
    cheerful: { smile: 0.85, browUp: 0.34, jawOpen: 0.20, cheekSquint: 0.28 },
    angry:    { frown: 0.90, browDown: 0.85, squintLeft: 0.34, squintRight: 0.34, noseSneer: 0.42, mouthPress: 0.34 },
    surprised:{ jawOpen: 0.70, browUp: 0.88, browOuterUp: 0.50, eyeWideLeft: 0.80, eyeWideRight: 0.80 },
    sad:      { frown: 0.78, mouthFrown: 1.00, browUp: 0.52, mouthPress: 0.22, squintLeft: 0.12, squintRight: 0.12 },
    think:    { squintLeft: 0.45, squintRight: 0.45, browDown: 0.30, mouthPress: 0.22, mouthPucker: 0.18 },
    wink:     { smile: 0.62, blinkRight: 1.00, cheekSquint: 0.34, dimple: 0.22 },
    cool:     { smile: 0.52, squintLeft: 0.55, squintRight: 0.55, browUp: 0.24, mouthPress: 0.16 },
  };
  // 情绪对应的头部/颈部微动（世界轴弧度）：只有脸动时远处几乎看不出，真实人类做表情
  // 一定带动头颈 —— 大笑仰头、生气前倾、难过低头、思考侧头、眨眼歪头。
  const FACE_HEAD = {
    smile:     [-0.045, 0.02, 0.015],
    laugh:     [-0.150, 0.00, 0.020],
    cheerful:  [-0.070, 0.02, 0.010],
    angry:     [0.120, 0.00, 0.030],
    surprised: [-0.110, 0.03, 0.000],
    sad:       [0.165, 0.00, 0.020],
    think:     [0.060, 0.13, 0.045],
    wink:      [0.020, -0.05, 0.100],
    cool:      [0.000, 0.07, 0.060],
  };
  // 需要的额外 ARKit 目标补进 FACE_MAP（eyeWide）。
  FACE_MAP.eyeWideLeft = ['AK_21_EyeWideLeft'];
  FACE_MAP.eyeWideRight = ['AK_22_EyeWideRight'];

  // 社交动作：pose = 施加在骨骼上的世界轴旋转增量 [x,y,z]（按 w 缩放）；
  //          face = 表情预设名；osc = 是否随节拍摆动（用于 wave/clap/headshake 等循环动作）。
  // 所有动作都基于「坐姿 rest」叠加，不破坏落座与手牌几何。
  const SOCIAL_ACTIONS = {
    wave:      { label: '挥手',   face: 'smile',     pose: [['RightUpperArm', -0.9, 0, -0.55], ['RightLowerArm', -0.25, 0, 0]], osc: ['RightLowerArm', 0.28] },
    thumbsup:  { label: '点赞',   face: 'smile',     pose: [['RightLowerArm', -0.75, 0, 0]], hold: 1 },
    nod:       { label: '点头',   face: 'smile',     pose: [['Head', 0.18, 0, 0]], osc: ['Head', 0.18] },
    headshake: { label: '摇头',   face: 'frown',     pose: [['Head', 0, 0.30, 0]], osc: ['HeadY', 0.25] },
    clap:      { label: '鼓掌',   face: 'cheerful',  pose: [['LeftLowerArm', -0.55, 0, 0.25], ['RightLowerArm', -0.55, 0, -0.25]], osc: ['ArmsClap', 0.22] },
    point:     { label: '指手',   face: 'think',     pose: [['RightUpperArm', -0.55, 0, -0.15], ['RightLowerArm', -0.55, 0, 0]] },
    shrug:     { label: '耸肩',   face: 'sad',       pose: [['LeftUpperArm', 0, 0, 0.45], ['RightUpperArm', 0, 0, -0.45], ['Head', -0.12, 0, 0]] },
    facepalm:  { label: '捂脸',   face: 'angry',     pose: [['RightUpperArm', -1.0, 0, -0.35], ['RightLowerArm', -0.9, 0, 0], ['Head', 0.15, 0, 0]], hold: 1 },
    bow:       { label: '鞠躬',   face: 'smile',     pose: [['Head', 0.35, 0, 0], ['Neck', 0.18, 0, 0], ['Chest', 0.16, 0, 0]] },
    laugh:     { label: '大笑',   face: 'laugh',     pose: [['Chest', -0.12, 0, 0], ['Head', -0.16, 0, 0]], osc: ['Head', 0.10] },
    angry:     { label: '生气',   face: 'angry',     pose: [['Chest', 0.10, 0, 0], ['LeftLowerArm', -0.3, 0, 0], ['RightLowerArm', -0.3, 0, 0]], hold: 1 },
    think:     { label: '思考',   face: 'think',     pose: [['Head', 0.10, 0.16, 0], ['RightLowerArm', -0.6, 0, 0]], hold: 1 },
    // ★ 调研落地（rocketbox-motions-glb 的 gestic / sit_table 分组，内化为程序化姿态）：
    //   坐姿即可完成，不进 STAND_KINDS，不破坏持牌与落座几何。
    gestic:    { label: '交谈手势', face: 'smile',   pose: [['RightUpperArm', -0.55, 0, -0.30], ['RightLowerArm', -0.45, 0, 0], ['LeftLowerArm', -0.20, 0, 0]], osc: ['RightLowerArm', 0.30] },
    leanback:  { label: '后仰靠椅', face: 'cool',    pose: [['Chest', -0.22, 0, 0], ['Head', -0.12, 0, 0], ['LeftUpperArm', -0.30, 0, 0.22], ['RightUpperArm', -0.30, 0, -0.22]], hold: 1 },
    shrugIt:   { label: '摊手无奈', face: 'sad',     pose: [['LeftLowerArm', -0.45, 0, 0.35], ['RightLowerArm', -0.45, 0, -0.35], ['Head', 0.08, 0.10, 0]], hold: 1 },
  };
  // =====================================================================
  // 筹码交互动作目录（四类风格：拈单枚 / 捧堆 / 抛洒横扫 / 花式数叠收）
  // ---------------------------------------------------------------------
  // 这些是「演示型」emote：走 playEmote → playAction 通道，不占玩法动作语义。
  // 每个动作在四层联动：手部轨迹(applyHandInteraction) + 手指骨骼
  //   (applyOfficialFingers / applyFingerBones / riggedHand) + 筹码飞行(playAction)
  //   + 物理包络(motionPhysics.SPECS)。
  //   chips：抛筹码参数(null=不抛)；flow:'in' 表示从桌心收回自己(desposit fly)。
  // =====================================================================
  const CHIP_ACTIONS = {
    // style=place：指尖单枚/双手小簇，近身低弧定点轻放（不是抛物线扔一堆）
    chip_pinch:   { label: '🤏 拈单枚',   emoji: '🤏', face: 'think',    style: 'place',  chips: { n: 1, arc: 0.06, spread: 0.05, gap: 120, stagger: 0 } },
    chip_scoop:   { label: '👐 捧筹码',   emoji: '👐', face: 'smile',    style: 'place',  chips: { n: 5, arc: 0.16, spread: 0.18, gap: 70, stagger: 80 } },
    // 横扫：大量扇形高弧大散开，保留大场面
    chip_sweep:   { label: '💥 横扫全推', emoji: '💫', face: 'cheerful', style: 'sweep',  chips: { n: 14, arc: 0.50, spread: 0.60, gap: 36, stagger: 38 } },
    // count/stack：无飞行，桌面逐枚清点 / 码齐（见 spawnDeskChipFx）
    chip_count:   { label: '🔢 数筹码',   emoji: '🔢', face: 'think',    style: 'count',  chips: null },
    chip_stack:   { label: '📚 叠筹码',   emoji: '📚', face: 'think',    style: 'stack',  chips: null },
    chip_collect: { label: '💰 收筹码',   emoji: '💰', face: 'smile',    style: 'in',     chips: { n: 8, arc: 0.40, spread: 0.30, gap: 50, stagger: 56 }, flow: 'in' },
  };
  // 表情按钮（纯表情，身体保持 sit rest）：与社交动作分开，便于纯表情也能发。
  const FACE_ACTIONS = ['smile', 'laugh', 'angry', 'surprised', 'sad', 'wink', 'cool', 'think'];
  const ALL_EMOTE_KINDS = Object.keys(SOCIAL_ACTIONS).concat(Object.keys(CHIP_ACTIONS))
    .concat(FACE_ACTIONS.map(function (f) { return 'face_' + f; }));

  function applyFacePreset(person, presetName, w) {
    const preset = FACE_PRESETS[presetName];
    if (!preset) return false;
    Object.keys(preset).forEach(function (k) { setFace(person, k, preset[k] * w); });
    return true;
  }
  function applyOfficialFace(person, kind, w, t, faceOverride) {
    if (!person.morphMeshes || !person.morphMeshes.length) return;
    Object.keys(FACE_MAP).forEach(function (key) { setFace(person, key, 0); });
    // 周期性眨眼；表情只使用 ARKit 目标，避免同时叠加 FACS/Vive 造成过度变形。
    const phase = (t + (person.faceSeed || 0)) % 4.6;
    const blink = phase < 0.16 ? Math.sin(phase / 0.16 * Math.PI) : 0;
    setFace(person, 'blinkLeft', blink); setFace(person, 'blinkRight', blink);
    if (kind === 'win' || kind === 'cheer' || kind === 'dance') {
      setFace(person, 'smile', 0.72 * Math.max(w, 0.35));
      setFace(person, 'jawOpen', 0.22 * w); setFace(person, 'browUp', 0.25 * w);
    } else if (kind === 'fold') {
      setFace(person, 'frown', 0.42 * w); setFace(person, 'browDown', 0.30 * w);
    } else if (kind === 'look' || kind === 'peek') {
      setFace(person, 'squintLeft', 0.20 * w); setFace(person, 'squintRight', 0.20 * w);
      setFace(person, 'smile', 0.12 * w);
    } else if (kind === 'compare') {               // 比牌：眯眼审视 + 压眉，锐利感
      setFace(person, 'squintLeft', 0.26 * w); setFace(person, 'squintRight', 0.26 * w);
      setFace(person, 'browDown', 0.18 * w);
    } else if (kind === 'call') {                   // 跟注：轻松微笑
      setFace(person, 'smile', 0.24 * w); setFace(person, 'browUp', 0.10 * w);
    } else if (kind === 'bet') {                    // 下注：平静专注
      setFace(person, 'browDown', 0.16 * w);
    } else if (kind === 'raise') {                  // 加注：自信微笑 + 挑眉
      setFace(person, 'smile', 0.34 * w); setFace(person, 'browUp', 0.16 * w);
    } else if (kind === 'allin') {                  // 全下：压眉 + 微张嘴 + 眯眼（兴奋）
      setFace(person, 'browDown', 0.32 * w); setFace(person, 'jawOpen', 0.16 * w);
      setFace(person, 'squintLeft', 0.18 * w); setFace(person, 'squintRight', 0.18 * w);
    } else {
      setFace(person, 'smile', 0.06);
    }
    // 独立表情通道优先覆盖（允许「挥手+大笑」等身体动作与表情自由组合）
    if (faceOverride && faceOverride.name) {
      const fw = (faceOverride.w == null ? 1 : faceOverride.w);
      applyFacePreset(person, faceOverride.name, fw);
      // ★ 表情带动头颈：只动脸在远处看不出来，真实表情一定带头部朝向变化。
      //   与表情同一条包络（fw），淡入淡出同步，不会出现「脸笑了头已经转回去」。
      const fh = FACE_HEAD[faceOverride.name];
      if (fh) {
        rotOfficial(person, 'Head', fh[0] * fw, fh[1] * fw, fh[2] * fw, false);
        rotOfficial(person, 'Neck', fh[0] * 0.42 * fw, fh[1] * 0.35 * fw, fh[2] * 0.30 * fw, false);
      }
    }
    // ★ 说话口型（调研落地）：与语音播报严格同步的 viseme 开合，最后叠加（Math.max），
    //   不会抹掉上面的情绪表情；person._speakLevel 由 applyAction 每帧从 voice.js 写入。
    applySpeechViseme(person, person._speakLevel || 0, t);
  }
  // 【临时·调参】手指「局部轴」增量：bone.rotation 上直接叠加（弯曲轴跟随当前手掌朝向，
  //   而 rotOfficial 用的是坐姿世界轴 —— 手掌一旦 roll，手指就会绕错轴）。
  function rotFingerLocal(person, name, ax, val) {
    const b = person.bones[name];
    if (!b || !b.rotation || !val) return;
    if (b.userData.__bindRot == null) {
      b.userData.__bindRot = { x: b.rotation.x, y: b.rotation.y, z: b.rotation.z };
    }
    b.rotation[ax] = (b.rotation[ax] || 0) + val;
  }
  function resetFingerLocal(person) {
    ['Left', 'Right'].forEach(function (s) {
      ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'].forEach(function (f) {
        for (let i = 1; i <= 3; i++) {
          const b = person.bones[s + f + i];
          if (!b || !b.rotation) continue;
          if (b.userData.__bindRot == null) {
            b.userData.__bindRot = { x: b.rotation.x, y: b.rotation.y, z: b.rotation.z };
          }
          const q = b.userData.__bindRot;
          b.rotation.set(q.x, q.y, q.z);
        }
      });
    });
  }
  // ---------- 持牌姿态（手臂 + 手指），k = 0~1 ----------
  // ★ 2026-12-05 实测重做（第一人称 3 倍超采样逐组试参，数值见各行注释）。
  //   旧实现有四处硬伤：
  //   ① 手指用 rotOfficial（绕「坐姿世界 X 轴」），而手指朝前伸 —— 那是自转轴不是弯曲轴，
  //      骨骼转了 21.7°/16.8°/7.9° 却几乎看不出弯曲（实测 ±0.6rad 指尖只动 2cm）。
  //      真正的弯曲轴是手指骨骼的【局部 Z 轴】（实测绕 z 转 0.8rad，指尖到腕距离 0.164→0.125）。
  //   ② 手腕不旋前 → 手背朝上、掌心朝下，牌是「被手背挡着」而不是被捏住。
  //   ③ 两腕间距 14.7cm、牌宽仅 5.4cm —— 手根本没夹住牌（指尖在牌两侧外各 4.6cm）。
  //   ④ 手腕 roll 必须【左右同号】才镜像（实测反号时左手指尖朝下、右手指尖朝上）。
  //   参数来源：roll -1.4（掌心相对、拇指朝上）、上臂内收 ∓0.36（指尖间距收到牌宽附近）、
  //   四指弯曲 1.0/1.1/0.6rad（握持），牌相对指尖中点再上移 0.02（避免牌面被手掌遮住）。
  const HOLD_ARM = { upX: -0.17, inY: 0.36, foreX: -0.17, handRoll: -1.4 };
  const HOLD_FINGERS = {
    Thumb: [0.30, 0.40, 0.30], Index: [1.00, 1.10, 0.60], Middle: [1.00, 1.10, 0.60],
    Ring: [0.95, 1.00, 0.55], Pinky: [0.90, 0.95, 0.50]
  };
  function applyHoldPose(person, k) {
    if (!(k > 0)) return;
    rotOfficial(person, 'LeftUpperArm', HOLD_ARM.upX * k, -HOLD_ARM.inY * k, 0, false);
    rotOfficial(person, 'RightUpperArm', HOLD_ARM.upX * k, HOLD_ARM.inY * k, 0, false);
    // ★ 前臂不参与 roll 分摊：实测把 -1.4 拆成「前臂 -0.7 + 手腕 -0.7」后，
    //   rotOfficial 对 LowerArm 的 x 分量其实是「抬起前臂」而不是绕长轴自转 ——
    //   手会被顶到画面上沿出画，且前臂蒙皮在大角度下破面更严重。保持手腕独自承担。
    rotOfficial(person, 'LeftLowerArm', HOLD_ARM.foreX * k, 0, 0, false);
    rotOfficial(person, 'RightLowerArm', HOLD_ARM.foreX * k, 0, 0, false);
    rotOfficial(person, 'LeftHand', HOLD_ARM.handRoll * k, 0, 0, false);
    rotOfficial(person, 'RightHand', HOLD_ARM.handRoll * k, 0, 0, false);
    resetFingerLocal(person);
    ['Left', 'Right'].forEach(function (side) {
      Object.keys(HOLD_FINGERS).forEach(function (fn) {
        const a = HOLD_FINGERS[fn];
        for (let i = 0; i < 3; i++) rotFingerLocal(person, side + fn + (i + 1), 'z', a[i] * k);
      });
    });
  }
  function applyOfficialFingers(person, kind, w, prog, holdT) {
    // ★ 持牌手指已由 applyHoldPose（局部 Z 轴弯曲）统一驱动，调用方在 holdNow 时不会进到这里。
    //   这里只负责「没牌 / 正在做其它动作」的手指姿态。
    // ★ 静止放松弧：没动作、手里也没牌时，手指不再保持 bind pose 的「伸直张开」
    //   ——第一视角从自己眼睛里看，那就是两只僵直的机械手。改为自然垂曲的放松手：
    //   掌指关节先屈、中节再收、末节微屈，左右手幅度略有差异，去掉完全镜像的呆板感。
    // ★ 静止放松弧：没动作、手里也没牌时，手指不再保持 bind pose 的「伸直张开」
    //   ——第一视角从自己眼睛里看，那就是两只僵直的机械手。改为自然垂曲的放松手。
    //   2026-11-28 加深弯曲（用户反馈「默认手要自然弯曲平放在桌面」）；
    //   2026-12-05 改用手指骨骼的【局部 Z 轴】（真正的弯曲轴）—— 旧实现用 rotOfficial 绕
    //   「坐姿世界 X 轴」，而手指朝前伸，那是自转轴：骨骼读数有 20° 但画面上手指纹丝不动
    //   （实测 ±0.6rad 指尖只动 2cm）。
    //   ★ 动作分支也以它为基线叠加：动作起止（w→0）手指连续回到放松弧，不会从 bind 突然弹起。
    const RELAX = {
      Thumb: [0.14, 0.22, 0], Index: [0.32, 0.40, 0.22], Middle: [0.36, 0.44, 0.24],
      Ring: [0.38, 0.46, 0.24], Pinky: [0.40, 0.48, 0.26]
    };
    const relaxFingers = function () {
      resetFingerLocal(person);
      ['Left', 'Right'].forEach(function (side) {
        const bias = side === 'Left' ? 1.0 : 1.14;
        Object.keys(RELAX).forEach(function (f) {
          for (let i = 0; i < 3; i++) {
            if (RELAX[f][i]) rotFingerLocal(person, side + f + (i + 1), 'z', RELAX[f][i] * bias);
          }
        });
      });
    };
    relaxFingers();
    if (!kind || !w) return;
    // ★ 动作分支同样用【局部 Z 轴】而不是 rotOfficial 的坐姿世界 X 轴：
    //   世界 X 轴对手指是自转轴，动作里的「捏牌 / 张开」以前全是假弯曲。
    //   局部 Z 轴正号 = 弯曲、负号 = 伸直，语义与数值都直接可用。
    // ★ 手指抓握物理错峰：真实抓握不是五指同时弯曲，而是有先后传导。
    //   手本体已在 delay=0.17 到位，指尖作为更远端在此之后依次合拢（delay 更大）。
    //   捏牌/发牌：拇指→食指先合，中指→无名指→小指跟上；
    //   推筹码：力量由尺侧(小指/无名指)向桡侧(食指/拇指)聚拢，delay 反向。
    //   prog 缺省（冻结验收）时退化为统一 w，保证验收帧可复现。
    const MPf = window.MotionPhysics;
    const hasProgF = (prog != null) && !!MPf;
    const specF = hasProgF ? MPf.specOf(kind) : null;
    const pinch = (kind === 'look' || kind === 'compare' || kind === 'peek' || kind === 'deal');
    const base = 0.17;                       // 与手本体错峰对齐
    const fd = pinch
      ? { Thumb: base + 0.02, Index: base + 0.04, Middle: base + 0.07, Ring: base + 0.09, Pinky: base + 0.11 }
      : { Thumb: base + 0.10, Index: base + 0.08, Middle: base + 0.06, Ring: base + 0.04, Pinky: base + 0.02 };
    // ★ 筹码交互两段式（2026-11-23）：真人下注是「先伸手抓筹码（手指收拢捏住）→ 再推出去（手指张开把筹码送走）」。
    //   旧实现只有单峰 curl（抓、推一个握姿），配合手几乎停在牌位，看着像在空中比划而非真的在拿筹码。
    //   chipGrab 在发力峰值≈1 时收拢，chipPush 在后半段渐强把手指张开——两者错开形成因果链。
    //   冻结验收 prog=0.5 时 grab≈1/push=0，正好定格「捏住筹码」的峰值帧。
    const isChip = (kind === 'call' || kind === 'bet' || kind === 'raise' || kind === 'allin');
    const chipGrab = (isChip && prog != null && MPf) ? MPf.smoothstep(0.12, 0.40, prog) : (isChip ? 1 : 0);
    const chipPush = (isChip && prog != null && MPf) ? MPf.smoothstep(0.52, 0.80, prog) : 0;
    ['Left', 'Right'].forEach(function (side) {
      // angle 沿用旧语义（正值 = 弯曲），落到局部 Z 轴上（正号 = 弯曲），符号一致无需取反。
      const curl = function (finger, seg, angle) {
        const wf = hasProgF ? MPf.bone(prog, specF, fd[finger] + (seg - 1) * 0.015) : w;
        rotFingerLocal(person, side + finger + seg, 'z', angle * wf);
      };
      if (kind === 'look' || kind === 'compare' || kind === 'peek' || kind === 'deal') {
        // 捏牌：拇指指腹压牌上缘、食指指腹托牌下缘；两指中度弯曲贴住牌面，
        //   不再把食指勾成 0.62/0.58rad 的「OK」圈（那样指尖卷进掌心、牌浮在外面）。
        curl('Thumb', 1, 0.28); curl('Thumb', 2, 0.38); curl('Thumb', 3, 0.22);
        curl('Index', 1, 0.44); curl('Index', 2, 0.34); curl('Index', 3, 0.16);
        curl('Middle', 1, 0.26); curl('Ring', 1, 0.20); curl('Pinky', 1, 0.16);
      } else if (kind === 'fold') {
        ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'].forEach(function (f) { curl(f, 1, -0.20); });
      } else if (isChip) {
        // ★ 筹码抓→推两段（2026-11-23 重做）：curl 已按 MPf 错峰包络，这里用 chipGrab/chipPush 塑形。
        //   抓段：拇指+食指+中指第2节合拢捏住一枚筹码（第1节轻屈、第3节收尾），无名指小指半握托底；
        //   推段：chipGrab 退场、chipPush 让掌指关节反向张开（负角），把筹码从掌心送出去。
        //   各动作幅度分级：call 轻捏 < bet 常规 < raise 捧起 < allin 满把横扫。
        const g = chipGrab, push = chipPush;
        const amp = { call: 0.62, bet: 0.82, raise: 1.05, allin: 1.18 }[kind] || 0.8;
        // —— 抓握段（第1节掌指关节 + 第2节指间关节为主，指腹才是捏筹码的接触面）——
        curl('Thumb', 1, 0.26 * g * amp); curl('Thumb', 2, 0.34 * g * amp);
        curl('Index', 1, 0.30 * g * amp); curl('Index', 2, 0.40 * g * amp); curl('Index', 3, 0.20 * g * amp);
        curl('Middle', 1, 0.28 * g * amp); curl('Middle', 2, 0.36 * g * amp);
        curl('Ring', 1, 0.24 * g * amp); curl('Ring', 2, 0.28 * g * amp);
        curl('Pinky', 1, 0.20 * g * amp); curl('Pinky', 2, 0.24 * g * amp);
        // —— 推出段：掌指关节反向张开，指尖顺势弹开，筹码脱手飞出 ——
        if (push > 0) {
          ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'].forEach(function (f) {
            curl(f, 1, -0.26 * push * amp); curl(f, 2, -0.16 * push * amp);
          });
        }
      } else if (CHIP_ACTIONS[kind]) {
        // ★ 2026-11-28 手指拟真重做：旧实现只弯第 2/3 节（掌指关节第 1 节全为 0），
        //   峰值食指第 2 节才 0.41rad≈24°，第一人称看就是「手掌平摊、五指微勾」，
        //   完全不像在拿筹码。真人捏筹码第 2 节约 60°(≈1.0rad)、握捧时掌指关节第 1 节
        //   就有 40~50°(≈0.8rad)。这里按「第 1 节也弯 + 幅度翻倍」重做，
        //   并与 look/持牌捏牌姿态（Index1=0.44）保持同一量级或更强。
        //   语义：pinch=拇指食指对捏单枚；scoop=五指半握掌心托举；sweep=满把紧握后甩；
        //         count=右手逐张捏翻；stack=双手捏放下压；collect=双手半握拢取。
        // ★ 2026-11-28：手指节拍改为与筹码逐枚窗口同步（原来用绝对时间 sin(ft*13.6)，
        //   与筹码完全无关 → 「手在捏但筹码在另个节奏翻」，而且冻结验收时读数是随机值不可复现）。
        //   下限 0.40 保证任何时刻手指都还捏着筹码，不会突然伸直成平摊手。
        const flip = (kind === 'chip_count') ? Math.max(0.40, deskPulse(prog, 6))
          : (kind === 'chip_stack') ? Math.max(0.40, deskPulse(prog, 7)) : 1;
        if (kind === 'chip_pinch') {
          // 对捏：拇指指腹与食指指腹相向合拢，第 1/2 节都明显弯，其余三指自然半收
          curl('Thumb', 1, 0.52); curl('Thumb', 2, 0.74); curl('Thumb', 3, 0.34);
          curl('Index', 1, 0.62); curl('Index', 2, 0.92); curl('Index', 3, 0.40);
          curl('Middle', 1, 0.30); curl('Middle', 2, 0.42);
          curl('Ring', 1, 0.28); curl('Ring', 2, 0.38);
          curl('Pinky', 1, 0.26); curl('Pinky', 2, 0.34);
        } else if (kind === 'chip_scoop') {
          // 捧托：五指半握成碗状，掌指关节起就弯，指腹朝上承托
          ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'].forEach(function (f) {
            curl(f, 1, 0.62); curl(f, 2, 0.70); curl(f, 3, 0.30);
          });
        } else if (kind === 'chip_sweep') {
          // 横扫：满把攥紧，弯曲最大（峰值近 1.1rad≈63°），甩开时由手臂带动
          ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'].forEach(function (f) {
            curl(f, 1, 0.78); curl(f, 2, 0.88); curl(f, 3, 0.46);
          });
        } else if (kind === 'chip_count') {
          // 数筹码：拇指+食指捏住一张翻转（食指第 2 节随节拍起落），其余托底
          curl('Thumb', 1, 0.48); curl('Thumb', 2, 0.64);
          curl('Index', 1, 0.56); curl('Index', 2, 0.86 * flip);
          curl('Middle', 1, 0.40); curl('Middle', 2, 0.48);
          curl('Ring', 1, 0.34); curl('Pinky', 1, 0.30);
        } else if (kind === 'chip_stack') {
          // 叠筹码：双手捏住一枚下压叠齐，中指随节拍点压
          curl('Thumb', 1, 0.50); curl('Thumb', 2, 0.66);
          curl('Index', 1, 0.58); curl('Index', 2, 0.80);
          curl('Middle', 1, 0.52); curl('Middle', 2, 0.78 * flip);
          curl('Ring', 1, 0.36); curl('Pinky', 1, 0.32);
        } else if (kind === 'chip_collect') {
          // 收筹码：双手半握拢取，五指弯成勺状把筹码往回兜
          ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'].forEach(function (f) {
            curl(f, 1, 0.56); curl(f, 2, 0.64); curl(f, 3, 0.26);
          });
        }
      }
    });
  }
  function applyOfficialPose(person, kind, w, t, faceOverride, prog, holdT, riseIn, isSelf) {
    prepareOfficialSit(person);
    // ★ rise：站起量 0~1。0 = 坐姿；1 = 完全站起（腿伸直、身体整体抬到脚踩地）。
    //   由 updateStand() 状态机驱动，保证「椅子先挪开 → 人再起来」，避免站起时腿穿椅面。
    const rise = Math.max(0, Math.min(1, riseIn || 0));
    resetOfficialBones(person, 0);
    // ★ 坐 ↔ 站的两段式腿部过渡（与舞蹈共用同一套语义）：
    //   旧实现 resetOfficialBones(person, rise) 在 rise 一离开 0 就把整副骨架 slerp 到
    //   站立 bind pose —— 大腿瞬间从「水平前伸」被拽成竖直、小腿同步弹开，人像被橡皮筋
    //   弹起来，膝盖还会扫过椅面。现在保留坐姿 rest，只对腿分两段过渡：
    //     c0（先）小腿收回 → c1（略滞后）大腿下放，形成自然的「撑膝起身」。
    if (rise > 0) {
      const c1 = easeStep(rise);
      const c0 = easeStep(Math.min(1, rise * 1.6));
      rotOfficial(person, 'LeftUpperLeg', -Math.PI * 0.5 * c1, 0, 0, false);
      rotOfficial(person, 'RightUpperLeg', -Math.PI * 0.5 * c1, 0, 0, false);
      rotOfficial(person, 'LeftLowerLeg', Math.PI * 0.5 * c0, 0, 0, false);
      rotOfficial(person, 'RightLowerLeg', Math.PI * 0.5 * c0, 0, 0, false);
    }
    const standFlag = rise > 0.5;
    // ★ 物理级连锁动作：躯干先启动 → 上臂 → 前臂 → 手，头/视线略滞后跟随。
    //   MP.bone 按 delay 对同一条物理包络错峰，制造「近端带动远端」的重叠动作（overlap），
    //   消除整个人像提线木偶一样同步摆动的机械感。prog 缺省时退化为统一 w（冻结验收兼容）。
    const MP = window.MotionPhysics;
    const hasProg = (prog != null) && !!MP;
    const spec = hasProg ? MP.specOf(kind) : null;
    const ww = function (delay) { return hasProg ? MP.bone(prog, spec, delay) : w; };
    const wCore = ww(0), wArmU = ww(0.05), wArmF = ww(0.11),
          wHand = ww(0.17), wHead = ww(0.09), wLeg = ww(0.02);
    // ★ 第一人称的手臂前伸补偿（2026-11-23）：玩家自己座位上，双肩到相机的距离只有 ~0.4m，
    //   任何「抬臂」动作都会让手腕往画面上沿跑（实测加注抬臂段 NDC 1.05~1.10 出画）。
    //   这里给「我」的上臂额外叠一点前伸负值，把抬起的手臂往镜头前方压回去 ——
    //   纯姿态微调（不超过 6°），不改变动作语义，也不会碰到其他玩家的表现。
    const fpSelf = isSelf ? 1 : 0;
    // 重心转移：发力时身体轻微下沉 + 前移（重量感），归位时回弹；idle 呼吸叠加其上。
    const br = MP ? MP.breath(t, person.faceSeed || 0) : { chest: 0, spine: 0, headY: 0, headX: 0, sway: 0 };
    if (person.actionRoot) {
      const settle = Math.max(0, wCore);
      const liftY = (person._standLift || 0) * rise;      // 站起时整体抬到脚落地
      person.actionRoot.position.set(br.sway * 0.3, liftY - settle * 0.012 + br.chest * 0.35,
        settle * 0.010 + (kind === 'allin' ? settle * 0.04 : 0));
      person.actionRoot.rotation.set(0, br.headY * 0.2, br.sway);
    }
    rotOfficial(person, 'Chest', br.chest + (hasProg ? 0 : Math.sin(t * 1.15) * 0.006), 0, 0, false);
    rotOfficial(person, 'Spine', br.spine, 0, 0, false);
    rotOfficial(person, 'Head', br.headX, br.headY, 0, false);
    if (kind) {
      switch (kind) {
        case 'look': {
          // 看牌：头先低（视线带动）→ 上臂抬 → 前臂送到持牌位；头略滞后于躯干启动。
          // ★ 真人参考：看牌是「逐张捻开牌角、眯眼瞅」，视线跟着手一张张扫过。
          //   给头叠加三段轻微逐张点头/偏移，幅度克制不穿帮；prog 缺省（冻结）时为 0。
          let gazeNod = 0, gazeYaw = 0;
          if (hasProg) {
            const seg = MP.clamp(prog / 0.72, 0, 1) * 3;      // 三张牌依次瞅
            const phase = (seg % 1) * Math.PI;                // 每张一个小起伏
            const env = MP.smoothstep(0.15, 0.40, prog) * (1 - MP.smoothstep(0.82, 1, prog));
            gazeNod = Math.sin(phase) * 0.035 * env;
            gazeYaw = (0.5 - (seg % 3) / 2) * 0.05 * env;     // 视线在左右手牌间微移
          }
          rotOfficial(person, 'Head', (0.24 + gazeNod) * wHead, (0.04 + gazeYaw) * wHead, 0, false);
          rotOfficial(person, 'Neck', (0.08 + gazeNod * 0.4) * wHead, 0, 0, false);
          // ★ 手臂与手指不再在这里单独摆：看牌动作的「伸手 → 捏住 → 举到眼前」全程由末尾的
          //   applyHoldPose(holdK) 驱动（holdK = max(holdT, lookBind)）。
          //   旧实现这一段用自己的上臂/前臂参数（抬臂 0.02、绕世界 Z 内收 ∓0.35），与
          //   「持牌静止」分支完全是两套姿态 —— 动作一结束就瞬移；而且绕世界 Z 的内收实测
          //   只是「手臂自转」，横向几乎不收拢（±0.26 → ±0.18），牌自然也捏不住。
          break;
        }
        case 'peek':                              // 偷看：低头侧偏、微侧身护牌，幅度比看牌更收敛
          rotOfficial(person, 'Head', 0.34 * wHead, -0.18 * wHead, 0, false);
          rotOfficial(person, 'Neck', 0.12 * wHead, 0, 0, false);
          rotOfficial(person, 'Chest', 0.08 * wCore, -0.06 * wCore, 0, false);
          // 手臂同上：交给 applyHoldPose
          break;
        case 'call':                              // 跟注：躯干微前倾 → 单手推送，最轻松
          rotOfficial(person, 'Chest', 0.06 * wCore, 0, 0, false);
          rotOfficial(person, 'Head', 0.06 * wHead, 0, 0, false);
          // ★ 双手略上抬并向中线收：静止手在 (±0.26, 0.91) 正好卡在 66° 广角的两侧边缘，
          //   下注这类「往前推」的动作还会把手往外带、并压低到金色桌沿以下，
          //   第一人称下就只剩一只手露在画面里。抬臂 + 内收让两只手都留在桌沿之上。
          // 前臂抬起量收回一档（-0.06/-0.14 → -0.04/-0.08）：第一人称验收里右手一度到 1.02 出画。
          rotOfficial(person, 'LeftUpperArm', -0.10 * wArmU, -0.16 * wArmU, 0, false);
          rotOfficial(person, 'RightUpperArm', -0.10 * wArmU, 0.16 * wArmU, 0, false);
          rotOfficial(person, 'LeftLowerArm', -0.04 * wArmF, 0, 0, false);
          rotOfficial(person, 'RightLowerArm', -0.08 * wArmF, 0, 0, false);
          break;
        case 'bet':                               // 下注：中等前倾 → 双手推出（基准）
          rotOfficial(person, 'Chest', 0.10 * wCore, 0, 0, false);
          // ★ 双手对称抬起并往中线收：原来右前臂 -0.16、左前臂 -0.08 不对称，
          //   右手抬得高、左手低到桌沿以下 —— 第一人称下左半边被金色桌沿整个挡住，
          //   画面里只剩一只手在推。改成一对称的抬臂，两手都停在桌沿之上。
          rotOfficial(person, 'LeftUpperArm', -0.12 * wArmU, -0.18 * wArmU, 0, false);
          rotOfficial(person, 'RightUpperArm', -0.12 * wArmU, 0.18 * wArmU, 0, false);
          rotOfficial(person, 'LeftLowerArm', -0.14 * wArmF, 0, 0, false);
          rotOfficial(person, 'RightLowerArm', -0.14 * wArmF, 0, 0, false);
          break;
        case 'raise':                             // 加注：挺胸抬下巴 → 双臂抬起捧筹码亮相（自信）
          rotOfficial(person, 'Chest', -0.04 * wCore, 0, 0, false);
          rotOfficial(person, 'Head', -0.06 * wHead, 0, 0, false);
          // ★ 抬臂量与前臂抬起量（2026-11-23 第一人称验收重标定）：
          //   原 上臂 +0.12 / 前臂 -0.30 会把双腕顶到 NDC≈1.05，整个亮相段都在画外。
          //   真人「加注」是往前把筹码推出去、手掌抬一下示意，而不是举到胸口。
          //   fpSelf（玩家自己座位在第一人称下）再额外叠一点前伸/回压，把手稳在画面下部：
          //   实测「过度前伸」反而把手顶到 NDC 1.27~1.43（离镜头更近 → 放大出画），
          //   所以这里的方向是「略微收回 + 前臂回正」，最终 8/8 帧稳定在 0.80~0.90。
          rotOfficial(person, 'LeftUpperArm', (-0.06 + 0.04 * fpSelf) * wArmU, -0.20 * wArmU, 0.10 * wArmU, false);
          rotOfficial(person, 'RightUpperArm', (-0.06 + 0.04 * fpSelf) * wArmU, 0.20 * wArmU, -0.10 * wArmU, false);
          rotOfficial(person, 'LeftLowerArm', (-0.06 + 0.06 * fpSelf) * wArmF, 0, 0, false);
          rotOfficial(person, 'RightLowerArm', (-0.06 + 0.06 * fpSelf) * wArmF, 0, 0, false);
          break;
        case 'allin':                             // 全下：躯干大幅前倾 → 双臂前推横扫，重心前探
          rotOfficial(person, 'Chest', 0.20 * wCore, 0, 0, false);
          rotOfficial(person, 'Head', 0.10 * wHead, 0, 0, false);
          // ★ 全下是「把面前一大摞筹码双手推出去」，不是「手往下按」。
          //   旧参数上臂 x=+0.24（下压）会把手腕压到 y≈0.77 —— 正好在桌面高度以下，
          //   第一人称看就是「全下时手不见了」（被桌沿挡住）。改成轻微上臂前摆 +
          //   前臂伸展，手停在桌面之上、向前送出去。
          rotOfficial(person, 'LeftUpperArm', -0.22 * wArmU, -0.20 * wArmU, 0.24 * wArmU, false);
          rotOfficial(person, 'RightUpperArm', -0.22 * wArmU, 0.20 * wArmU, -0.24 * wArmU, false);
          rotOfficial(person, 'LeftLowerArm', -0.12 * wArmF, 0, 0, false);
          rotOfficial(person, 'RightLowerArm', -0.12 * wArmF, 0, 0, false);
          if (person.actionRoot) person.actionRoot.position.z -= 0.04 * Math.max(0, wCore);
          break;
        case 'fold':                              // 弃牌：微微后靠 + 摇头 + 双手一摊（遗憾）
          rotOfficial(person, 'Chest', -0.10 * wCore, 0, 0, false);
          rotOfficial(person, 'Head', -0.05 * wHead, 0, 0.08 * wHead, false);
          rotOfficial(person, 'LeftUpperArm', 0, -0.14 * wArmU, 0, false);
          rotOfficial(person, 'RightUpperArm', 0, 0.14 * wArmU, 0, false);
          break;
        case 'compare':                           // 比牌：转头看对手 + 侧身 + 右手举牌亮出
          rotOfficial(person, 'Head', -0.04 * wHead, 0.30 * wHead, 0, false);
          rotOfficial(person, 'Chest', 0, 0.10 * wCore, 0, false);
          rotOfficial(person, 'Neck', 0, 0.08 * wHead, 0, false);
          rotOfficial(person, 'RightLowerArm', -0.28 * wArmF, 0, 0, false);
          break;
        case 'deal':
          rotOfficial(person, 'LeftLowerArm', -0.20 * wArmF, 0, 0, false);
          rotOfficial(person, 'RightLowerArm', -0.28 * wArmF, 0, 0, false);
          break;
        case 'win': case 'cheer':
          rotOfficial(person, 'LeftUpperArm', 0, 0, 0.85 * wArmU, false);
          rotOfficial(person, 'RightUpperArm', 0, 0, -0.85 * wArmU, false);
          rotOfficial(person, 'LeftLowerArm', -0.35 * wArmF, 0, 0, false);
          rotOfficial(person, 'RightLowerArm', -0.35 * wArmF, 0, 0, false);
          break;
        case 'stretch':
          rotOfficial(person, 'LeftUpperArm', 0, 0, 1.10 * wArmU, false);
          rotOfficial(person, 'RightUpperArm', 0, 0, -1.10 * wArmU, false);
          rotOfficial(person, 'Spine', -0.10 * wCore, 0, 0, false);
          break;
        // ---- 筹码交互演示动作（emote 面板）· 正式 Rig 手臂姿态 ----
        // ★ 2026-11-28 根因修复：此前 chip_* 在这里没有 case，落进 default→applySocialPose，
        //   而 chip_* 不在 SOCIAL_ACTIONS 表里 → 手臂零动作，手一直停在桌沿静止位，
        //   只有手指孤立弯曲、筹码从指尖凭空飞出（实测手 NDC 与静止位几乎一致）。
        //   现在补齐手臂姿态：手真正离位去「拿 / 捧 / 扫 / 数 / 叠 / 收」筹码，
        //   幅度分级、复用 bet/call/allin 已标定的安全角度区间，第一人称不出画。
        //   绕世界 Y 内收：左负右正（与 look/持牌同约定）；X 负=前摆/抬起；Z 负=左臂内旋。
        case 'chip_pinch': {                  // 拈单枚：右手单手探出捏起一枚，左手基本不动
          rotOfficial(person, 'Chest', 0.05 * wCore, 0, 0, false);
          rotOfficial(person, 'Head', 0.10 * wHead, 0, 0, false);
          rotOfficial(person, 'RightUpperArm', (-0.14 + 0.03 * fpSelf) * wArmU, 0.18 * wArmU, -0.06 * wArmU, false);
          rotOfficial(person, 'RightLowerArm', -0.18 * wArmF, 0, 0, false);
          rotOfficial(person, 'LeftUpperArm', -0.05 * wArmU, -0.08 * wArmU, 0, false);
          rotOfficial(person, 'LeftLowerArm', -0.06 * wArmF, 0, 0, false);
          break;
        }
        case 'chip_scoop': {                  // 双手捧托：掌心向上从两侧兜起筹码堆
          rotOfficial(person, 'Chest', 0.08 * wCore, 0, 0, false);
          rotOfficial(person, 'Head', 0.10 * wHead, 0, 0, false);
          rotOfficial(person, 'LeftUpperArm', (-0.16 + 0.03 * fpSelf) * wArmU, -0.20 * wArmU, -0.08 * wArmU, false);
          rotOfficial(person, 'RightUpperArm', (-0.16 + 0.03 * fpSelf) * wArmU, 0.20 * wArmU, 0.08 * wArmU, false);
          rotOfficial(person, 'LeftLowerArm', -0.22 * wArmF, 0, 0, false);
          rotOfficial(person, 'RightLowerArm', -0.22 * wArmF, 0, 0, false);
          break;
        }
        case 'chip_sweep': {                  // 横扫全推：双臂自外侧大张横扫（幅度最大，接近 allin）
          rotOfficial(person, 'Chest', 0.16 * wCore, 0, 0, false);
          rotOfficial(person, 'Head', 0.08 * wHead, 0, 0, false);
          rotOfficial(person, 'LeftUpperArm', -0.24 * wArmU, -0.24 * wArmU, -0.30 * wArmU, false);
          rotOfficial(person, 'RightUpperArm', -0.24 * wArmU, 0.24 * wArmU, 0.30 * wArmU, false);
          rotOfficial(person, 'LeftLowerArm', -0.18 * wArmF, 0, 0, false);
          rotOfficial(person, 'RightLowerArm', -0.18 * wArmF, 0, 0, false);
          if (person.actionRoot) person.actionRoot.position.z -= 0.04 * Math.max(0, wCore);
          break;
        }
        case 'chip_count': {                  // 数筹码：低头看自己右堆，右手贴桌逐枚翻起查验
          rotOfficial(person, 'Head', 0.32 * wHead, 0, -0.08 * wHead, false); // 低头+微偏向右堆
          rotOfficial(person, 'Neck', 0.10 * wHead, 0, 0, false);
          rotOfficial(person, 'Chest', 0.06 * wCore, 0, 0, false);           // 上身微前倾靠近筹码区
          // ★ 手臂贴桌（不上抬）：真人数筹码是手搁在桌面逐枚翻，靠低头去看。
          //   上臂 x 保持接近 0（正值会压到桌下、负值会抬离桌面）；用世界 Z 轴把右手送到右堆 x≈+0.34。
          rotOfficial(person, 'LeftUpperArm', 0.20 * wArmU, -0.14 * wArmU, -0.12 * wArmU, false);
          rotOfficial(person, 'RightUpperArm', 0.22 * wArmU, 0.14 * wArmU, -0.55 * wArmU, false);
          // 逐枚翻起：脉冲与 spawnDeskChipFx 的 6 枚窗口严格对齐（哪枚在翻，手就压哪枚）
          const tap = deskPulse(prog, 6) * 0.16;
          rotOfficial(person, 'RightLowerArm', (-0.08 + tap) * wArmF, 0, 0, false);
          rotOfficial(person, 'LeftLowerArm', -0.08 * wArmF, 0, 0, false);
          break;
        }
        case 'chip_stack': {                  // 叠筹码：低头看右堆，双手贴桌逐枚拾起码齐
          rotOfficial(person, 'Head', 0.30 * wHead, 0, -0.06 * wHead, false);
          rotOfficial(person, 'Neck', 0.08 * wHead, 0, 0, false);
          rotOfficial(person, 'Chest', 0.06 * wCore, 0, 0, false);
          // 双手贴桌：Z 轴把两腕引向中线偏右的右堆区域，不上抬
          rotOfficial(person, 'LeftUpperArm', 0.12 * wArmU, -0.06 * wArmU, 0.06 * wArmU, false);
          rotOfficial(person, 'RightUpperArm', 0.22 * wArmU, 0.14 * wArmU, -0.55 * wArmU, false);
          // 逐枚下压码齐：与 7 枚窗口严格对齐，右手主压、左手轻扶
          const pat = deskPulse(prog, 7) * 0.15;
          rotOfficial(person, 'RightLowerArm', (-0.08 + pat) * wArmF, 0, 0, false);
          rotOfficial(person, 'LeftLowerArm', -0.30 * wArmF, 0, 0, false);
          break;
        }
        case 'chip_collect': {                // 收筹码：双手自桌心向自己身前拢回
          rotOfficial(person, 'Chest', -0.04 * wCore, 0, 0, false);
          rotOfficial(person, 'LeftUpperArm', -0.10 * wArmU, -0.22 * wArmU, 0.06 * wArmU, false);
          rotOfficial(person, 'RightUpperArm', -0.10 * wArmU, 0.22 * wArmU, -0.06 * wArmU, false);
          rotOfficial(person, 'LeftLowerArm', -0.20 * wArmF, 0, 0, false);
          rotOfficial(person, 'RightLowerArm', -0.20 * wArmF, 0, 0, false);
          break;
        }
        default:
          // 社交动作（挥手/点赞/点头/…）：数据驱动施加骨骼增量 + 可选周期摆动。
          applySocialPose(person, kind, w, t, prog);
          break;
      }
    }
    // ★ 持续持牌姿态：看牌后（holdT>0）或看牌动作进行中（lookBind>0）时，双臂与手指
    //   统一由 applyHoldPose 驱动 —— 动作终点与「持牌静止」完全一致，结束零跳变。
    //   强度随 holdK 渐入，避免瞬移。参数与实测依据见 applyHoldPose 上方注释。
    const holdK = Math.max(0, Math.min(1, holdT || 0));
    const holdNow = holdK > 0 && (!kind || kind === 'look' || kind === 'peek');
    if (holdNow) {
      applyHoldPose(person, holdK);
      // 头部略低，视线落在手里那副牌上（look/peek 分支已各自设过头部，这里不覆盖）。
      if (!kind) rotOfficial(person, 'Head', 0.30 * holdK, 0, 0, false);
    } else if (!kind) {
      // ★ 静止默认手（2026-11-28 用户反馈）：没动作、也没看牌时，双手应「自然弯曲平放在桌面」。
      //   旧实现这一路完全不加姿态，手臂保持坐姿 bind pose —— 第一人称看就是两只手悬在桌面上方、
      //   五指伸直摊开，像趴在空气上。真人坐在牌桌前是把前臂搁在桌沿、手掌自然搭在桌面上。
      //   参数与 chip_count 同源（那里实测指尖能落到 y≈0.96、桌面 0.918），左右镜像对称：
      //   上臂小幅下压贴桌 + 绕世界 Z 轴外展，把两腕送到身前 ±0.30 的桌面高度，前臂略屈。
      rotOfficial(person, 'LeftUpperArm', 0.26, -0.14, 0.21, false);
      rotOfficial(person, 'RightUpperArm', 0.30, 0.14, -0.55, false);
      rotOfficial(person, 'LeftLowerArm', 0.08, 0, 0, false);
      rotOfficial(person, 'RightLowerArm', 0.20, 0, 0, false);
    }
    // 手指最后动（delay 最大）——先伸手到位、指尖再捏合/张开；prog 驱动物理错峰。
    // 持牌（holdNow）时手指已由 applyHoldPose 用局部 Z 轴处理，这里跳过，避免两套姿态打架。
    if (!holdNow) applyOfficialFingers(person, kind, wHand, prog, 0);

    applyOfficialFace(person, kind, wHead, t, faceOverride);
  }
  // 社交动作骨骼驱动：pose 静态姿态 + osc 周期摆动（[token, amp]，token 可为骨骼名或 'HeadY'/'ArmsClap'）。
  // 全部叠加在坐姿 rest 上，不破坏落座与手牌几何。
  function applySocialPose(person, kind, w, t, prog) {
    const def = SOCIAL_ACTIONS[kind];
    if (!def) return;
    const osc = def.osc, token = osc && osc[0];
    // ★ 物理起势/收势：恒定 sin(t·7.5) 会在动作起停瞬间突然出现/消失，像拨开关。
    //   用物理包络的**正值段**调制振荡幅度——预备段夹 0（蓄力时不摆），
    //   发力段渐强到峰值，归位段渐弱收势，末尾余振自然消散。
    const MPs = window.MotionPhysics;
    const amp = ((prog != null) && MPs) ? Math.max(0, MPs.envelope(prog, MPs.specOf(kind))) : 1;
    const beat = Math.sin(t * 7.5) * amp;
    // 静态 pose（被 osc 接管的骨骼跳过，避免重复施加）
    def.pose.forEach(function (row) {
      const name = row[0];
      if (token === 'HeadY' && name === 'Head') return;
      if (token === 'ArmsClap' && (name === 'LeftLowerArm' || name === 'RightLowerArm')) return;
      let x = (row[1] || 0) * w, y = (row[2] || 0) * w, z = (row[3] || 0) * w;
      if (name === token) x += osc[1] * beat * w;   // 同名骨骼：叠加 X 轴摆动
      rotOfficial(person, name, x, y, z, false);
    });
    // 特殊摆动通道
    if (token === 'HeadY') {
      const row = def.pose.find(function (r) { return r[0] === 'Head'; }) || ['Head', 0, 0, 0];
      rotOfficial(person, 'Head', (row[1] || 0) * w, ((row[2] || 0) + osc[1] * beat) * w, (row[3] || 0) * w, false);
    } else if (token === 'ArmsClap') {
      const L = def.pose.find(function (r) { return r[0] === 'LeftLowerArm'; }) || ['LeftLowerArm', 0, 0, 0];
      const R = def.pose.find(function (r) { return r[0] === 'RightLowerArm'; }) || ['RightLowerArm', 0, 0, 0];
      rotOfficial(person, 'LeftLowerArm', (L[1] || 0) * w, (L[2] || 0) * w, ((L[3] || 0) + osc[1] * beat) * w, false);
      rotOfficial(person, 'RightLowerArm', (R[1] || 0) * w, (R[2] || 0) * w, ((R[3] || 0) - osc[1] * beat) * w, false);
    }
  }
  // ===== 舞蹈动作库：4 套风格完全不同的复杂舞 =====
  // 每次点「跳舞」随机抽一支（且避免与上一次重复），只让自己这个角色站起来跳，
  // 通过 emote 广播给房间其他人，所有玩家都能看到。
  const DANCE_ROUTINES = [
    { id: 'dance1', label: '迪斯科', emoji: '🕺', speed: 3.9 },
    { id: 'dance2', label: '机械舞', emoji: '🤖', speed: 6.2 },
    { id: 'dance3', label: '拉丁',   emoji: '💃', speed: 3.1 },
    { id: 'dance4', label: '蹦迪',   emoji: '🎉', speed: 5.3 },
  ];
  const DANCE_BY_ID = {};
  DANCE_ROUTINES.forEach(function (r) { DANCE_BY_ID[r.id] = r; });
  const DANCE_MS = 9000;          // 单次跳舞时长：点一次跳一支，到点自动坐下收椅子
  const DANCE_DELAY_MS = 720;     // 椅子后撤 + 起身完成后再起拍（与状态机节奏对齐）

  function applyOfficialDance(person, rise, t, seed, routine) {
    prepareOfficialSit(person);
    // ★ 坐↔站之间必须**逐段**混合，不能整体 slerp 到 bind pose：
    //   直接 resetOfficialBones(person, rise) 会在 rise 一离开 0 的瞬间把双腿从坐姿
    //   （大腿前伸、小腿收回）线性拉直到 A-pose，人像被「拽直」地弹起来。
    //   这里保留坐姿 rest 作底，再对腿做两段式过渡：
    //     c0 = 小腿收回（把向前伸的小腿收到膝盖下方）
    //     c1 = 大腿下放（把水平的大腿放成竖直）—— c1 略滞后，形成自然的「撑地起身」。
    resetOfficialBones(person, 0);
    const id = DANCE_BY_ID[routine] ? routine : 'dance1';
    const sp = (DANCE_BY_ID[id] || DANCE_ROUTINES[0]).speed;
    const ph = (t + seed) * sp;
    if (person.actionRoot) {
      const lift = rise * (0.94 + 0.06 * Math.sin(ph * 0.5));
      const shift = Math.sin(ph * 0.5) * 0.035 * rise;
      // ★ 抬升量用「实测腿长」而不是 bind pose 推算（2026-11-23）：
      //   坐姿时脚底高度 footY、直立后脚底会落到髋部正下方；抬高量 = 髋部高度 - 腿长 - 坐姿脚底。
      //   这里直接把 _standLift 定义为「让站直后脚底回到地面 y=0」所需的量，
      //   由 prepareOfficialSit 阶段实测写死，动画里只按 rise 插值。
      person.actionRoot.position.set(shift, (person._standLift || 0) * lift, -0.02 * rise);
    }
    // ★ 腿从「坐姿」到「站姿」必须插值两套 rest 的四元数，不能靠给坐姿基准加角度：
    //   坐姿的大腿已经朝前、小腿已经折回，再叠加 −90° 只会把腿转到别的奇怪方向（实测站起
    //   后脚骨高度和髋骨一样，等于腿没伸直）。这里直接对 bind pose（站立）做 slerp，
    //   再用 c0/c1 错峰，得到「小腿先收、大腿随后放下」的自然起身。
    standLegsMix(person,
      easeStep(rise),                        // 大腿：0=水平前伸 → 1=竖直
      easeStep(Math.min(1, rise * 1.6)));    // 小腿：略微提前伸直（先收脚再起身）
    // 舞步的腿部小摆动：在当前（坐/站插值后）姿态上叠加一个世界轴小角度，幅度克制，
    // 不会破坏「站直」这件事本身。
    const bendLeg = function (side, upX, loX) {
      if (upX) rotOfficial(person, side + 'UpperLeg', upX, 0, 0, false);
      if (loX) rotOfficial(person, side + 'LowerLeg', loX, 0, 0, false);
    };
    if (id === 'dance2') {
      // —— 机械舞：高 bpm + 量化角度（step 化的顿挫感）+ 双肩交替耸动、头部定格转头 ——
      const q = function (v) { return Math.round(v * 5) / 5; };
      const beat = q(Math.sin(ph)) * rise;
      const tick = q(Math.sin(ph * 0.5)) * rise;
      rotOfficial(person, 'Chest', 0, 0.06 * tick, 0.05 * beat, false);
      rotOfficial(person, 'Spine', 0, 0.04 * tick, 0, false);
      rotOfficial(person, 'Head', 0, 0.22 * tick, 0.03 * beat, false);
      rotOfficial(person, 'LeftShoulder', 0.10 * beat, 0, 0, false);
      rotOfficial(person, 'RightShoulder', -0.10 * beat, 0, 0, false);
      rotOfficial(person, 'LeftUpperArm', 0, 0, 0.55 * rise + 0.35 * beat, false);
      rotOfficial(person, 'RightUpperArm', 0, 0, -0.55 * rise - 0.35 * beat, false);
      rotOfficial(person, 'LeftLowerArm', -0.85 * rise + 0.20 * tick, 0, 0, false);
      rotOfficial(person, 'RightLowerArm', -0.85 * rise - 0.20 * tick, 0, 0, false);
      bendLeg('Left', 0.06 * beat, 0);
      bendLeg('Right', -0.06 * beat, 0);
    } else if (id === 'dance3') {
      // —— 拉丁：胯部大幅画圆（Y/Z 相位差 90°）+ 手臂头顶波浪 + 胸腔侧倾 ——
      const hipY = Math.sin(ph) * rise, hipZ = Math.cos(ph) * rise;
      const wave = Math.sin(ph - 0.7) * rise, wave2 = Math.sin(ph - 1.25) * rise;
      rotOfficial(person, 'Hips', 0.05 * hipZ, 0.16 * hipY, 0.09 * hipZ, false);
      rotOfficial(person, 'Spine', 0.03 * hipZ, -0.06 * hipY, -0.06 * hipZ, false);
      rotOfficial(person, 'Chest', 0, 0.10 * wave, 0.08 * hipZ, false);
      rotOfficial(person, 'Head', -0.05 * wave, -0.12 * wave, 0.05 * wave2, false);
      rotOfficial(person, 'LeftUpperArm', -0.30 * wave, 0, 1.15 * rise, false);
      rotOfficial(person, 'RightUpperArm', -0.30 * wave2, 0, -1.15 * rise, false);
      rotOfficial(person, 'LeftLowerArm', -0.45 * rise, 0, 0.30 * wave2, false);
      rotOfficial(person, 'RightLowerArm', -0.45 * rise, 0, -0.30 * wave, false);
      bendLeg('Left', 0.10 * hipZ, 0);
      bendLeg('Right', -0.10 * hipZ, 0);
    } else if (id === 'dance4') {
      // —— 蹦迪：双膝弹动（屈膝→蹬直）+ 双臂上下大幅甩 + 点头打拍子 ——
      const hop = Math.max(0, Math.sin(ph)) * rise;
      const pump = Math.sin(ph * 2) * rise;
      bendLeg('Left', -0.22 * hop, 0.34 * hop);
      bendLeg('Right', -0.22 * hop, 0.34 * hop);
      rotOfficial(person, 'Spine', 0.05 * pump, 0, 0, false);
      rotOfficial(person, 'Chest', -0.06 * pump, 0.04 * pump, 0, false);
      rotOfficial(person, 'Head', 0.14 * pump, 0, 0, false);
      rotOfficial(person, 'LeftUpperArm', -0.55 * pump, 0, 0.45 * rise + 0.55 * pump, false);
      rotOfficial(person, 'RightUpperArm', 0.55 * pump, 0, -0.45 * rise - 0.55 * pump, false);
      rotOfficial(person, 'LeftLowerArm', -0.60 * rise - 0.25 * pump, 0, 0, false);
      rotOfficial(person, 'RightLowerArm', -0.60 * rise + 0.25 * pump, 0, 0, false);
    } else {
      // —— 迪斯科：经典「交替指天」——一只手臂斜上举指天、另一只叉腰，每两拍换边，
      //    髋部反向摆，头随手指方向看。用 max(0,sin) 做连续换边，避免瞬间切换的跳变。
      const rightUp = Math.max(0, Math.sin(ph)) * rise;
      const leftUp = Math.max(0, Math.sin(ph + Math.PI)) * rise;
      const sway = Math.sin(ph * 0.5) * rise;
      rotOfficial(person, 'Hips', 0, 0, 0.07 * sway, false);
      rotOfficial(person, 'Spine', 0, 0.05 * sway, 0.05 * sway, false);
      rotOfficial(person, 'Chest', 0, -0.08 * sway, 0.06 * sway, false);
      rotOfficial(person, 'Head', -0.08 * (rightUp - leftUp), 0.18 * sway, 0, false);
      // 注意 rotOfficial 是「重置到该帧 rest 再叠加」，同一根骨骼多次调用会互相覆盖，
      // 所以「举手指天」与「另一只手叉腰」必须在同一次调用里按权重混合出最终角度。
      const rHip = (1 - rightUp) * rise, lHip = (1 - leftUp) * rise;
      rotOfficial(person, 'RightUpperArm', -0.55 * rightUp, 0, -1.45 * rightUp - 0.55 * rHip, false);
      rotOfficial(person, 'RightLowerArm', -0.35 * rightUp - 1.10 * rHip, 0, -0.20 * rightUp, false);
      rotOfficial(person, 'LeftUpperArm', -0.55 * leftUp, 0, 1.45 * leftUp + 0.55 * lHip, false);
      rotOfficial(person, 'LeftLowerArm', -0.35 * leftUp - 1.10 * lHip, 0, 0.20 * leftUp, false);
      bendLeg('Left', 0.08 * sway, 0);
      bendLeg('Right', -0.08 * sway, 0);
    }
    applyOfficialFace(person, 'dance', Math.max(rise, 0.35), t);
  }
  function seatTransform(person) {
    // 指令4（可量化）：肩宽 ≈ 椅面宽的 78%（不许空一大圈、也不许肩穿出椅背）；
    // 模型脚底落到坐垫顶面略下方，臀部「坐实」椅面，既不陷进也不悬空。
    const g = person && person.group;
    if (!g) return;
    // 模型尚未异步回填：先用中性姿态，等 onModelsReady 重算（避免基于空 group 误算）
    if (countMeshes(g) === 0) { g.scale.setScalar(1); g.position.set(0, 0.42, -0.06); return; }
    // ★ 先清空上一轮的变换再量（2026-11-23 修）：refresh() 会带着上一次的 scale/position
    //   重新进入本函数（模型二次回填时还会再来一次），若不清零，坐姿包围盒是在「已经缩放并
    //   落座后的坐标系」里量的，_sitBottom 会被多除一次 s，人就整体浮高。
    const seatYawKeep = g.rotation.y;
    g.rotation.set(0, 0, 0); g.scale.set(1, 1, 1); g.position.set(0, 0, 0);
    g.updateMatrixWorld(true);
    if (isOfficialRig(person)) {
      prepareOfficialSit(person);
      const seatYaw = seatYawKeep;
      g.rotation.set(0, 0, 0); g.scale.set(1, 1, 1); g.position.set(0, 0, 0);
      if (person.actionRoot) { person.actionRoot.position.set(0, 0, 0); person.actionRoot.rotation.set(0, 0, 0); }
      g.updateMatrixWorld(true);
      // ★ 先量「没有施加任何偏移」时的坐姿包围盒：最低点就是臀/大腿底（腿是向前伸的，
      //   脚落在更前面而不是更低处），这个到底面的距离就是必须垫到椅面上的高度。
      //   注意 seatTransform 会被 refresh() 重入（模型二次回填 / 每次 render 重排），
      //   而上面 prepareOfficialSit 只在首次建好坐姿 rest，骨骼此时可能还停在上一轮的动作
      //   姿态上 —— 所以这里先把骨骼复位到 bind pose 再量，保证每次量到的都是同一条坐姿。
      if (person._sitReady && person.sitQ) {
        Object.keys(person.sitQ).forEach(function (n) {
          if (person.bones[n]) person.bones[n].quaternion.copy(person.sitQ[n]);
        });
      } else {
        Object.keys(person.bindQ).forEach(function (n) {
          if (person.bones[n]) person.bones[n].quaternion.copy(person.bindQ[n]);
        });
        g.updateMatrixWorld(true);
        prepareOfficialSit(person);
      }
      g.updateMatrixWorld(true);
      const sitBox0 = measurePersonBox(person);
      // ★ _sitBottom = 坐姿【臀底】而不是包围盒最低点（2026-11-23 根因修复）：
      //   包围盒最低点含脚底。坐姿双腿向前伸出时脚底比臀底更低，用它对齐椅面顶面
      //   等于「让脚踩在椅面上」，整个人被抬高约 0.45m（实测髋点在座面之上 0.48m，
      //   真人才 0.12m）→ 肩点被顶到 1.70m、比桌面高 0.79m，而手臂全长只有 0.494m，
      //   手永远够不到桌面，第一人称也就永远看不到自己的手。
      //   现在改用 measureSeatBottom 量出的骨盆区最低点；量不到时回退旧行为。
      const seatBot = measureSeatBottom(person);
      // measureSeatBottom 返回世界 y（此时 g 还没位移，但已带 scale/rotation），
      // 这里需要「人物局部」的 y，所以按当前 g.position.y 反算。
      if (seatBot) {
        person._sitBottom = seatBot.localY;
        person._sitBottomSrc = 'pelvis';
      } else {
        person._sitBottom = sitBox0.min.y;
        person._sitBottomSrc = 'box';
      }
      const H = Math.max(0.001, sitBox0.max.y - sitBox0.min.y);
      // 落座后的世界高度基准（第一人称算眼高要用，见 updateFirstPersonCameras）
      person._seatedMinY = sitBox0.min.y;
      person._seatedTopY = sitBox0.max.y;
      const W = Math.max(0.001, sitBox0.max.x - sitBox0.min.x);
      // ★ 坐姿缩放必须跟实景尺度对齐（2026-11-23 二次收敛）：
      //   旧值 1.52 是「旧 0.49m 矮椅时代」的坐姿头顶高度。椅面加高到 0.70 之后落座基准也变了，
      //   人物再按 1.52 标定就会被整体放到 2.0m+，比桌面/椅子都大一圈，
      //   第一人称相机只有 1.3m 高、离脸 0.19m —— 双手直接投到画面外（NDC y≈5，实测 0/8 帧可见）。
      //   改用实测：坐姿总高 H 里「臀底到头顶」这一段（含大腿厚度）落到 1.32m，
      //   配合椅面 0.70 → 坐姿头顶 ≈2.27 →1.75m，是 1.75m 身高成年人坐下后的真实量级。
      // ★ 实测标定（2026-11-23，xvfb + SwiftShader 逐档量 fpHandScreen）：
      //   1.52（旧值）→ 双手 NDC y≈5.1，整个人比桌子大一圈，第一人称根本看不到手；
      //   1.32 → 1.66（刚好在画面上沿外）；1.26 → 1.42。
      //   手要「稳稳收在画面下部」，NDC y 要压到 0.6 左右。最终值 1.30 是与第一人称俯角
      //   （FP_PITCH_DEFAULT）联合标定出来的：1.30 → 双手 NDC y≈0.64、坐姿头顶 2.05m，
      //   视觉上「人比桌子大一圈」的观感也一并消掉。
      const SEATED_TOP_Y = 1.30 * PERSON_SIZE_GAIN;
      let s = SEATED_TOP_Y / H;
      if (W * s > 2.2) s = 2.2 / W;
      g.scale.setScalar(s);
      const seatTop = CHAIR_SEAT_Y + 0.05;
      // ★ 落座基准 = 坐姿「臀底」（2026-11-23 二次修正）：
      //   第一版用 Hips 骨点 → 人悬空；第二版用包围盒最低点（含脚底）→ 人像蹲在椅面上，
      //   被抬高 0.45m、手够不到桌面、第一人称看不到手。当前版用 measureSeatBottom 的
      //   骨盆区最低点，臀部真正坐在椅面上，双腿自然垂到椅面以下。
      g.position.set(0, seatTop - person._sitBottom * s, -0.06);
      // 落座后的世界包围盒（眼高换算用）：本地坐姿包围盒 × 缩放 + 位移
      person._seatedMinY = sitBox0.min.y * s + g.position.y;
      person._seatedTopY = sitBox0.max.y * s + g.position.y;
      person._rawBox = sitBox0; person._rawH = H; person._rawW = W; person._rawMinY = sitBox0.min.y;
      person._scale = s;
      // 从坐姿位置切到站姿时，用实测站立最低点（bind pose 包围盒 min.y）算整体抬升量，保证脚落地。
      //   注意两套量纲必须分开：_standMinY 是「未缩放模型坐标系」，_sitBottom 是
      //   「prepareOfficialSit 之后的场景坐标系」（两者之间夹着 bind pose 的髋部高度差），
      //   一律乘以 s 换算到世界尺度再相减，不能混用。
      // ★ 用「坐姿包围盒最低点」算抬升，而不是 bind pose 的 _standMinY：
      //   站起后的腿部姿态是「坐姿 rest + 两段式过渡」（见 applyOfficialDance / applyOfficialPose），
      //   它等价于把整条腿拉直、脚底相对人物根节点上升约腿长。坐姿最低点（= 落座基准）到
      //   脚掌站直后的高度差，就是需要往上顶的量。旧实现混用了 bind pose 的坐标，两套基准
      //   一错开，站起来就浮在地面上方 0.14m。
      // 站起抬升量 = (坐姿最低点 - 站立最低点) × 缩放：
      //   prepareOfficialSit 里已量出「坐姿包围盒最低点 sitLow」与「站直后包围盒最低点 standLow」，
      //   两者之差就是人物必须往上顶的量（坐姿最低点已被落座对齐到椅面，顶这么多脚就落回地面）。
      //   用 sitLow - standLow 而不是 standLow - sitLow —— 站直姿态的最低点本来就比坐姿低，
      //   之前写成反的，结果站起后整个人浮在空中 1 米多。
      // 目标：站直后人物最低点回到地面 y=0。
      //   坐姿最低点（_sitLowMeasured）在落座后被对齐到椅面，之后人物被整体平移了 posY；
      //   所以「站直姿态的最低点」在世界里是 posY + standLowMeasured * s，
      //   要让它等于 0，需要再向上顶 -(posY + standLowMeasured * s)。
      const posY = g.position.y;
      const standLowWorld = posY + (person._standLowMeasured != null ? person._standLowMeasured * s : 0);
      person._standLift = -standLowWorld;
      g.rotation.y = seatYaw;
      g.updateMatrixWorld(true);
      return;
    }
    if (!person._rawBox) {
      // 复位 group 的缩放/旋转/位移后取原始包围盒，避免被已施加变换或 fit 层干扰
      const gr = g.rotation.y, gx = g.scale.x, gy = g.scale.y, gz = g.scale.z;
      const px = g.position.x, py = g.position.y, pz = g.position.z;
      g.rotation.y = 0; g.scale.set(1, 1, 1); g.position.set(0, 0, 0); g.updateMatrixWorld(true);
      const box = new T.Box3().setFromObject(g);
      g.rotation.y = gr; g.scale.set(gx, gy, gz); g.position.set(px, py, pz); g.updateMatrixWorld(true);
      person._rawBox = box;
      person._rawW = Math.max(0.001, box.max.x - box.min.x);   // 含双臂的横向宽度（已含 fit 层）
      person._rawH = Math.max(0.001, box.max.y - box.min.y);   // 总高（坐姿）
      person._rawMinY = box.min.y;                              // 最低点（坐姿模型的脚底）
    }
    // 玩家与荷官「同等大小」：优先使用荷官实测渲染体宽归一化（onModelsReady 已量出 dealerEffW）；
    // 荷官未就绪时回退到「约椅面宽 90%」。上限夹紧在椅背宽 97% 内，避免肩宽顶出椅背。
    // ★ 按「坐高」归一化，而不是按宽度：
    //   4 个角色模型的坐高差异很大（H=0.857~0.997），按宽度归一化会让高矮相差 35%，
    //   矮的像小孩、高的顶出椅背，坐姿自然穿模。统一坐高后所有角色头/肩/髋高度一致。
    const TARGET_SEATED_H = 1.52 * PERSON_SIZE_GAIN;   // 坐姿头顶离地高度（按人物增益放大）
    const H = person._rawH || 0.9;
    let s = TARGET_SEATED_H / H;
    // 宽度保护：这些「坐姿身体」模型的包围盒包含前伸/外展的双臂，宽高比可达 1.0+，
    // 属于牌桌坐姿的正常形态；阈值过紧会按宽度把人物压矮、破坏坐高一致。
    // 因此这里只做「防离谱」兜底（2.2m），正常模型不会触发。
    const maxW = 2.2;
    if (person._rawW * s > maxW) s = maxW / person._rawW;
    g.scale.setScalar(s);
    const seatTop = CHAIR_SEAT_Y + 0.05;
    // ★ 坐姿落座：把**髋部**（约总高 33%）落到椅面，而不是把「脚底」对齐椅面 ——
    //   后者会把整个人抬到桌沿高度、臀部悬空、双腿垂在椅子外（用户反馈的穿模/悬空）。
    const hipFrac = 0.33;
    const hipLocalY = person._rawMinY + hipFrac * H;
    g.position.set(0, seatTop - hipLocalY * s - 0.012, -0.06);   // 略下沉 1.2cm 让臀坐实坐垫
    person._scale = s;
    // ★ 代理手臂的「肩部锚点」按本角色实测体型自适应：
    //   旧实现用固定 (±0.34, 1.14) 当肩点，对肩窄的角色（如丹哥）上臂会从肩外侧凭空生出来。
    person._shoulderY = g.position.y + (person._rawMinY + 0.79 * H) * s;
    person._shoulderX = Math.min(0.34, Math.max(0.14, person._rawW * s * 0.24));
  }
  function countMeshes(g) { let n = 0; g.traverse(function (o) { if (o.isMesh) n++; }); return n; }

  function buildDealer() {
    const g = new T.Group();
    g.position.set(0, 0, -2.62);
    // 指令4-5：荷官位共用 Seat Prefab，椅背必须固定在「远离桌子」一侧（外侧）。
    // 椅子默认椅背在 +Z（朝桌心），这里旋转 180° 把椅背转到外侧；
    // 荷官人物本身正面 +Z 即朝向桌心（z=0 在 +Z 方向），背贴椅背、面朝桌心。
    const dch = buildChair(0xe8c15a); dch.rotation.y = Math.PI; g.add(dch);
    const person = makePerson('dealer');
    if (person) person.faceSeed = 1.3;
    if (person) {
      if (isOfficialRig(person)) {
        // 正式全身荷官与玩家共用真实 Hips 落座和尺寸归一化。
        seatTransform(person);
        person.group.position.z = -0.22;
      } else {
        person.group.scale.setScalar(1.38 * PERSON_SIZE_GAIN);
        person.group.position.set(0, 0.30, -0.22);
      }
      g.add(person.group);
    }
    // 指令5复优化 · 视频荷官位：深色发牌托盘 + 托盘内整齐多色筹码列 + 两侧绿色矮柱与金属杯托。
    // 纯视觉道具，不碰荷官角色资产；荷官面朝 +Z（桌心），托盘置于其前方桌面。
    const tray = new T.Group(); tray.position.set(0, 0.918, 0.86); g.add(tray);
    const trayDark = std(0x2a221c, 0.62, 0.22);
    const trayBox = mesh(new T.BoxGeometry(1.02, 0.035, 0.50), trayDark, tray, 0, 0.008, 0); trayBox.castShadow = true;
    goldFrame(tray, 0, 0.030, 0, 1.02, 0.50, 0.06, 0xb99a5b);
    // 托盘内 6 列整齐筹码（多色、每列 4 枚），对应视频里荷官面前成排的筹码
    const TRAY_COLS = [-0.38, -0.23, -0.08, 0.08, 0.23, 0.38];
    TRAY_COLS.forEach(function (cx, k) {
      makeChipTower(tray, cx, 0, 4, CHIP_PALETTE[k % CHIP_PALETTE.length]);
    });
    // 托盘两侧：绿色矮柱 + 拉丝不锈钢杯托（同一高度基准，避免逐 mesh 改坐标）
    const flank = new T.Group(); flank.position.set(0, 0.918, 0.86); g.add(flank);
    makeChipTower(flank, -0.78, 0, 6, 0x2f9d58);
    makeMetalCup(flank, 0.78, 0);
    contactPatch(g, 0, 0.86, 1.9, 0.75);
    scene.add(g);
    let label = null;
    if (labelsRoot) {
      label = document.createElement('div');
      label.className = 'seat3d-label is-dealer';
      label.textContent = '荷官 · DEALER';
      labelsRoot.appendChild(label);
    }
    // ★ 荷官手模型：旧版 buildDealer 根本没创建 hands，而本体手已被 clipBodyHands 裁掉，
    //   袖口下方是空的（正面能看到「没有手」）。补一双 RiggedHand（17 骨骼、五指可动、
    //   黑马甲袖色），放在发牌托盘靠身体一侧；syncArmsToRig 会把它贴到本体腕骨上。
    const hands = isOfficialRig(person) ? null : makeHands('dealer');
    if (hands) {
      hands.restZ = 0.50;
      hands.elbowZ = 0.16;
      hands.armK = 0.92;
      hands.left.position.set(-0.30, 0.947, hands.restZ);
      hands.right.position.set(0.30, 0.947, hands.restZ);
      hands.left.rotation.y = -0.14; hands.right.rotation.y = 0.14;
      g.add(hands.group);
    }

    dealerSeat = { pid: '__dealer__', group: g, person: person, label: label, hands: hands,
      folded: false, action: false, actionAt: 0, actionDur: 1500, actionKind: '' };
  }

  function createSeat(pid, role, index, total) {
    const a = seatAngle(index, total);
    const g = new T.Group();
    g.position.set(Math.cos(a) * SEAT_RX, 0, Math.sin(a) * SEAT_RZ);
    g.rotation.y = -a + Math.PI / 2;
    scene.add(g);
    const chair = buildChair(SEAT_RING[index % SEAT_RING.length]);
    g.add(chair);
    // ★ 用户要求：取消玩家人物脸部的面部打光（不再为每个座位单独加照脸点光源）。
    //   现在人物面部只由全局环境光 / 半球光 / 主光 / 正面柔和补光自然照亮，
    //   不再有任何专门针对脸部的额外光源，避免面部被单独提亮、与其它部位亮度割裂。
    const person = makePerson(role);
    if (person) person.faceSeed = seatSeed(pid) % 4.6;
    if (person) {
      if (countMeshes(person.group) > 0) {
        seatTransform(person);               // 先按原始姿态测尺寸并缩放（rotation 尚未施加）
      } else {
        // ★ 模型异步加载尚未完成：先占位，等 refresh() 回填网格后**再**测量与落座。
        //   旧实现此时 person.group 还是空壳，measurePersonBox 得到的是「空盒」，被兜底成
        //   0.42 的高度 —— 于是胸/头上半段落在桌面高度，人整体浮在椅子上方半米处
        //   （本轮截图实测：人物最低点 0.90m，而椅面只有 0.49m）。空盒一律不做落座计算。
        person.group.position.set(0, 0.42, -0.06);
      }
      person.group.rotation.y = Math.PI;     // 人物正面 +Z → 转向桌心（局部 -Z）
      g.add(person.group);
    }

    const cards = new T.Group();
    cards.position.set(0, 0.95, -0.95); cards.rotation.x = -0.10;
    for (let k = 0; k < 3; k++) {
      const c = makeCard(null, false);
      c.position.set((k - 1) * 0.34 * CARD_SCALE, k * 0.014, 0);
      cards.add(c);
    }
    g.add(cards);
    contactPatch(g, 0, -0.95, 1.25 * CARD_SCALE, 0.55 * CARD_SCALE);   // 手牌与桌面接触阴影
    // 图二/视频：手牌区细金线圆角框（牌位 / 下注区），只做视觉描边
    goldFrame(g, 0, 0.912, -0.95, 1.30 * CARD_SCALE, 0.66 * CARD_SCALE, 0.10);

    // 指令5复优化 · 视频筹码样式：桌前筹码拆成「左右两簇多色矮堆」，随运行时欢乐分数量增减；
    // 刻意避开中央 x∈[-0.35,0.35] 的双手通道（静止 x±0.30,z=-0.20 / 动作伸到 z≈-0.94）。
    const chipsGroup = new T.Group();
    chipsGroup.position.set(0, 0.918, 0);
    g.add(chipsGroup);
    const chipShadeL = clampToFelt(a, -0.60, -0.62);
    const chipShadeR = clampToFelt(a, 0.60, -0.62);
    contactPatch(g, chipShadeL.x, chipShadeL.z, 0.62, 0.62);
    contactPatch(g, chipShadeR.x, chipShadeR.z, 0.62, 0.62);

    // 固定视觉道具（不随分数变化，纯密度）：单色高柱 + 独立拉丝不锈钢空杯托，分列桌沿两侧
    // ★ 桌外浮空修复：旧坐标 (±0.86,-0.34) 固定在多数座位角度会落到椭圆桌面之外，
    //   筹码高柱/杯托悬在桌沿外。改为期望位置 (±0.56,-0.66) 再按本座位角度钳制进桌面，
    //   保证任意人数/角度都贴着桌布；阴影贴片同步跟随。
    const TOWER_COL = [0xc4473f, 0x2f9d58, 0x2f6b9c, 0xd9a94e, 0x7b3f6b, 0xe6e0d2];
    const props = new T.Group(); props.position.set(0, 0.918, 0); g.add(props);
    const towerPos = clampToFelt(a, -0.56, -0.66);
    const cupPos = clampToFelt(a, 0.56, -0.66);
    makeChipTower(props, towerPos.x, towerPos.z, 12, TOWER_COL[index % TOWER_COL.length]);
    makeMetalCup(props, cupPos.x, cupPos.z);
    // ★ 静态合批：筹码塔 12 枚 × 3 mesh = 36 个 + 杯托 3 个，全是建好就不动的道具，
    //   每个座位省掉近 40 次 drawCall（阴影 pass 再省一遍）。
    mergeStaticMeshes(props);
    contactPatch(g, towerPos.x, towerPos.z, 0.40, 0.40);
    contactPatch(g, cupPos.x, cupPos.z, 0.40, 0.40);

    // 每个角色自己的一双手（17 骨骼 RiggedHand），袖管按角色服装配色
    const hands = isOfficialRig(person) ? null : makeHands(role);
    if (hands) {
      // ★ 手落在「本座位自己的绿呢桌面」上：按座位角度实测桌面边缘距离，
      //   手腕放在边缘内侧 0.34m（一段前臂的长度），肘部正好压在桌面边缘。
      const rimD = feltDistance(a);
      hands.restZ = -(rimD + 0.14);
      hands.elbowZ = -(rimD - 0.04);
      hands.left.position.set(-HAND_REST_X, HAND_REST_Y, hands.restZ);
      hands.right.position.set(HAND_REST_X, HAND_REST_Y, hands.restZ);
      if (person && person._shoulderY != null) {
        hands.anchor = { L: [-person._shoulderX, person._shoulderY, 0.04],
                         R: [person._shoulderX, person._shoulderY, 0.04] };
        hands.armK = Math.max(0.78, Math.min(1.06, person._shoulderX / 0.24));
        updateArmLinks(hands);
      }
      g.add(hands.group);
    }

    return { pid: pid, role: role, index: index, angle: a, group: g,
      // 桌前装饰道具的钳制后局部坐标（验收：确认贴着桌面而非浮空在桌外）
      propPos: { tower: towerPos, cup: cupPos },
      person: person, cards: cards, chipsGroup: chipsGroup, chipsShown: -1, chipsUnit: -1,
      chair: chair, hands: hands, meshCount: countMeshes(g),
      triangleCount: (person && person.triangleCount) || 0,
      isOfficialModel: !!(person && person.isOfficialModel),
      isTempPreview: false,
      label: null, name: '', isTurn: false, folded: false, looked: false,
      action: null, actionAt: 0, actionDur: 0, actionKind: '' };
  }

  function disposeSeat(seat) {
    if (seat.label && seat.label.parentNode) seat.label.parentNode.removeChild(seat.label);
    scene.remove(seat.group);
  }

  function layoutSeats(state) {
    const list = state.players || [];
    const total = Math.min(9, Math.max(2, list.length));
    const alive = new Set();
    list.forEach(function (p, i) {
      alive.add(p.id);
      const role = (ROLE_IDS.indexOf(p.role) >= 0 || (CP && CP.has(p.role))) ? p.role : ROLE_IDS[i % ROLE_IDS.length];
      let seat = seats.get(p.id);
      if (!seat || seat.role !== role || seat.index !== i) {
        if (seat) disposeSeat(seat);
        seat = createSeat(p.id, role, i, total);
        seats.set(p.id, seat);
      }
      const a = seatAngle(i, total);
      seat.group.position.set(Math.cos(a) * SEAT_RX, 0, Math.sin(a) * SEAT_RZ);
      seat.group.rotation.y = -a + Math.PI / 2;
      seat.angle = a;
      seat.name = p.name; seat.isTurn = !!p.isTurn; seat.folded = !!p.folded; seat.looked = !!p.looked;
      // ★ 看牌持牌：看过牌且未弃牌、非摊牌阶段 → 三张牌拿在手上；弃牌/比牌输(folded)/本局结束自动放下。
      seat.hold = !!p.looked && !p.folded && state.phase !== 'showdown';
      // ★ 渲染状态一到就立刻同步牌组可见性（不依赖动画帧）：
      //   某些情况下渲染循环会被浏览器节流，若只靠逐帧逻辑，弃牌后牌会一直留在桌上。
      if (seat.cards) {
        if (p.folded) { seat.cards.visible = false; seat.cards.scale.setScalar(0.001); }
        else { seat.cards.visible = true; seat.cards.scale.setScalar(1); }
      }
      seat.group.visible = !p.left;
      // ★ 看牌可见性（严格）：牌面是否翻正，唯一依据是「本视角是否拿到了真实牌数据」，
      //   绝不用 p.looked 标志。服务端 getState 只对 自己看牌 / 已比牌对手 / 摊牌 下发牌面，
      //   其余一律 [null,null,null] → 渲染牌背。这样即使对手 looked=true，他人在本视角看到的仍是牌背，
      //   真正做到「看牌后只有自己能看到自己的牌」，比牌互见/摊牌仍按规则正常亮牌。
      const hasFace = !!(p.hand && p.hand.length && p.hand[0] && p.hand[0].rank != null);
      const show = hasFace;
      // ★ 先用快照固定 3 张卡牌引用：下面 remove/add 会改变 children 下标，
      //   若直接用 children[k] 取旧卡，会取到被移位后的错误卡片 → 牌被丢弃/错位
      //   （此前导致 3D 桌面牌面与 UI 手牌不一致：少牌、留牌背、顺序乱）。
      const kids = seat.cards.children.slice();
      for (let k = 0; k < 3; k++) {
        const c = (p.hand && p.hand[k]) || null;
        const old = kids[k];
        const key = (show && c) ? (c.rank + '_' + c.suit) : 'back';
        if (old.userData.key !== key) {
          const nc = makeCard(c, show); nc.position.copy(old.position); nc.userData.key = key;
          seat.cards.remove(old); seat.cards.add(nc);
        }
      }
      if (!seat.label && labelsRoot) {
        const el = document.createElement('div');
        el.className = 'seat3d-label'; labelsRoot.appendChild(el); seat.label = el;
        // 动作气泡（emoji）：远处看不清面部表情时的即时反馈，与名牌同一套投影定位
        const bub = document.createElement('div');
        bub.className = 'seat3d-emote'; bub.style.display = 'none';
        labelsRoot.appendChild(bub); seat.bubble = bub;
      }
      if (seat.label) {
        // 名牌信息：名字(·庄) / 注态 / 剩余分。手机端这是「其他玩家」的唯一信息来源，
        // 所以补上明注·闷牌、弃牌、全下，但保持单行紧凑，不侵占桌面中央。
        // ★ 局中自由加入者本局只旁观：优先显示「旁观」，不误报成「弃牌」。
        const lookTag = p.spectating ? '旁观' : (p.folded ? '弃牌' : (p.allIn ? '全下' : (p.looked ? '明注' : '闷牌')));
        seat.label.textContent = p.name + (p.isDealer ? '·庄' : '')
          + ' · ' + lookTag + ' · 余' + (p.chips != null ? p.chips : 0);
        seat.label.classList.toggle('is-turn', !!p.isTurn);
        seat.label.classList.toggle('is-folded', !!p.folded && !p.spectating);
        // 缓存名牌尺寸：updateLabels 每帧都要用它做边界夹紧，
        // 若每帧读 offsetWidth 会对每个名牌强制 reflow（60fps × N 个座位）。
        // 只在文本变化时（本函数由 state 更新触发）读一次。
        seat.labelW = seat.label.offsetWidth || 96;
        seat.labelH = seat.label.offsetHeight || 20;
      }
      // 桌前筹码：枚数仍由运行时欢乐分决定（数值不改），视觉改为视频式「多色矮堆成簇散落」；
      // dirty 跟踪避免每帧重建。seed 用座位序号保证稳定、不闪烁。
      const cs = chipsToShow(p.chips != null ? p.chips : 0);
      if (cs.n !== seat.chipsShown || cs.unit !== seat.chipsUnit) {
        // 合并后的筹码几何是每次布局重建时新建的，移除 mesh 时必须一并 dispose，
        // 否则每次筹码变化都会留下一批 GPU 缓冲（8 座位 × 每次 2 个几何）。
        while (seat.chipsGroup.children.length) {
          const old = seat.chipsGroup.children[0];
          seat.chipsGroup.remove(old);
          if (old.geometry) old.geometry.dispose();
        }
        if (cs.n > 0) makeChipClusterField(seat.chipsGroup, cs.n, 3 + i * 11);
        seat.chipsShown = cs.n; seat.chipsUnit = cs.unit; seat.chipCount = cs.n;
      }
      seat._chipsVal = p.chips != null ? p.chips : 0;   // 供下注时筹码飞行取色/数量
      // ★ 真实已投入分数（含底注），供下注动作按「本次实付」生成对应数量筹码。
      //   _committedConsumed 是上一次下注动画已消费的分数，差值即本次实付。
      seat._committed = p.committedChips != null ? p.committedChips : 0;
      if (seat._committedConsumed == null) seat._committedConsumed = seat._committed;
    });
    seats.forEach(function (seat, pid) { if (!alive.has(pid)) { disposeSeat(seat); seats.delete(pid); } });
    updatePot(state.pot);
  }

  // ---------- 动作 ----------
  // 本轮：静态单 mesh 已由 RiggedBody 升级为 SkinnedMesh + 19 根 Humanoid 骨骼，
  // 因此可以「全身关节联动」；整体刚体层仍保留做重心/呼吸，二者叠加不冲突。
  function applyRigidAction(seat, now) {
    const p = seat.person;
    const root = p && p.actionRoot;
    if (!root) return;
    const t = now * 0.001;
    root.position.set(0, 0, 0);
    root.rotation.set(-0.025, 0, 0);   // 基础轻微后仰，整体更「端坐挺拔」（指令2 端正姿态）
    // Idle：细微呼吸 + 重心摆动
    root.position.y = Math.sin(t * 1.15) * 0.004;
    root.rotation.z = Math.sin(t * 0.7) * 0.003;
    root.rotation.y = Math.sin(t * 0.45) * 0.008;

    // ★ 物理级包络：预备反向蓄力 → 发力过冲 → 跟随 → 归位余振。rigid 人物与骨骼共用同一条曲线，
    //   保证「手推着牌、身体跟着动」，且起势有重量、收势有余振，不再是单一 sin。
    const MP = window.MotionPhysics;
    const pr = seat.actionKind ? Math.min(1, (now - seat.actionAt) / (seat.actionDur || 1200)) : 1;
    const w = seat.actionKind ? (MP ? MP.envelope(pr, MP.specOf(seat.actionKind)) : Math.sin(pr * Math.PI)) : 0;
    const RB = window.RiggedBody;
    if (RB && seat.person && seat.person.bodyRig) {
      RB.applyPose(seat.person.bodyRig, seat.actionKind, w, t, { speed: 1, rise: 1, prog: seat.actionKind ? pr : null });
    }
    if (!seat.actionKind) return;
    // 整体刚体姿态驱动（静态 mesh 无骨骼，幅度克制但明显可见）；局部空间前倾 = 朝桌心方向。
    switch (seat.actionKind) {
      case 'look':                     // 低头看牌 + 微转头
        root.rotation.x += 0.11 * w; root.rotation.y += 0.07 * w;
        root.position.z -= 0.045 * w; break;
      case 'peek':                     // 抬手遮牌（整体前倾侧身）
        root.rotation.x += 0.10 * w; root.rotation.z -= 0.06 * w; break;
      case 'bet': case 'raise': case 'allin': case 'call':   // 明显前倾推筹码
        root.rotation.x -= 0.13 * w; root.position.z -= 0.085 * w; break;
      case 'fold':                     // 推牌弃牌 + 后仰
        root.rotation.x -= 0.085 * w; root.position.z += 0.05 * w; break;
      case 'compare':                  // 亮牌 / 转头对峙
        root.rotation.x += 0.07 * w; root.rotation.y += 0.15 * w; break;
      case 'deal':                     // 发牌位发牌
        root.rotation.x -= 0.11 * w; root.position.z -= 0.07 * w; break;
      case 'win':                      // 克制幅度的欢呼
        root.position.y += 0.07 * w; root.rotation.z += 0.04 * w; break;
      default: break;
    }
  }
  function basePose(seat) {
    const b = seat.person && seat.person.bones;
    if (!b) return;
    b.Head.rotation.set(0, 0, 0);
    b.Neck.rotation.set(0, 0, 0);
    b.Chest.rotation.set(-0.06, 0, 0);
    b.Spine.rotation.set(0, 0, 0);
    ['Left', 'Right'].forEach(function (L) {
      b[L + 'UpperArm'].rotation.set(1.15, 0, 0);
      b[L + 'LowerArm'].rotation.set(-0.85, 0, 0);
      b[L + 'Hand'].rotation.set(-0.12, 0, 0);
      b[L + 'UpperLeg'].rotation.set(Math.PI / 2, 0, 0);
      b[L + 'LowerLeg'].rotation.set(-Math.PI / 2, 0, 0);
    });
  }
  // 五指分节骨骼动画：正式带 Rig 模型（bones.LeftIndex1..3 等）接入后由骨骼驱动，
  // 与 RiggedHand 的捏牌语义一致；静态单 mesh 模型 bones 为 null，此函数直接跳过。
  function applyFingerBones(b, k, w) {
    if (!b) return;
    const sides = ['Left', 'Right'];
    const fingers = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'];
    // ★ 修复：basePose 每帧只重置头/颈/胸/手臂，不含手指骨；而下方 rot() 用 += 累加，
    //   若不先复位，正式 GLB 接入后手指会逐帧累加到疯转。这里首次缓存 bind pose 旋转，
    //   每帧先把手指骨恢复到初始姿态，再叠加本次动作的增量（与 RiggedHand.update 的
    //   resetFingers 语义一致）。数字人当前走 bodyRig 不经过此函数，但此路径必须正确。
    const fingerBones = [];
    sides.forEach(function (s) { fingers.forEach(function (f) {
      for (let i = 1; i <= 3; i++) {
        const bone = b[s + f + i];
        if (!bone || !bone.rotation || typeof bone.rotation.set !== 'function') continue;
        if (bone.userData.__pinchInit == null) {
          bone.userData.__pinchInit = { x: bone.rotation.x, y: bone.rotation.y, z: bone.rotation.z };
        }
        fingerBones.push(bone);
      }
    }); });
    fingerBones.forEach(function (bone) {
      const q = bone.userData.__pinchInit;
      bone.rotation.set(q.x, q.y, q.z);
    });
    if (!w) return;
    function rot(side, f, seg, ax, val) {
      const bone = b[side + f + seg];
      if (!bone || !bone.rotation) return;
      bone.rotation[ax] = (bone.rotation[ax] || 0) + val;
    }
    switch (k) {
      case 'look': case 'compare':       // 拇指+食指捏住牌角、翻腕亮牌
        sides.forEach(function (s) {
          rot(s, 'Thumb', 2, 'x', -0.55 * w); rot(s, 'Thumb', 3, 'x', -0.40 * w);
          rot(s, 'Index', 1, 'x', -0.70 * w); rot(s, 'Index', 2, 'x', -0.65 * w);
          rot(s, 'Index', 3, 'x', -0.35 * w);
          rot(s, 'Middle', 1, 'x', -0.32 * w);
          rot(s, 'Ring', 1, 'x', -0.25 * w); rot(s, 'Pinky', 1, 'x', -0.20 * w);
          if (b[s + 'Hand'] && b[s + 'Hand'].rotation) b[s + 'Hand'].rotation.x -= 0.35 * w;
        });
        break;
      case 'bet': case 'raise': case 'allin':   // 张开指节推筹码
        sides.forEach(function (s) {
          rot(s, 'Index', 2, 'x', -0.28 * w); rot(s, 'Middle', 2, 'x', -0.24 * w);
          rot(s, 'Ring', 2, 'x', -0.20 * w); rot(s, 'Thumb', 2, 'x', -0.18 * w);
        });
        break;
      case 'fold':                             // 五指张开松牌
        sides.forEach(function (s) { fingers.forEach(function (f) { rot(s, f, 1, 'x', 0.22 * w); }); });
        break;
      case 'deal':                             // 捏牌抛出
        sides.forEach(function (s) {
          rot(s, 'Thumb', 2, 'x', -0.45 * w); rot(s, 'Index', 2, 'x', -0.55 * w);
        });
        break;
      default:
        // 筹码演示动作（回退 Rig 路径，语义与 applyOfficialFingers 一致）
        if (CHIP_ACTIONS[k]) {
          const set = function (f, seg, ang) { sides.forEach(function (s) { rot(s, f, seg, 'x', ang * w); }); };
          if (k === 'chip_pinch') { set('Thumb', 2, -0.42); set('Index', 2, -0.46); }
          else if (k === 'chip_scoop') fingers.forEach(function (f) { set(f, 2, -0.30); });
          else if (k === 'chip_sweep') fingers.forEach(function (f) { set(f, 1, -0.48); set(f, 2, -0.40); });
          else if (k === 'chip_count') { set('Thumb', 2, -0.30); set('Index', 2, -0.38); }
          else if (k === 'chip_stack') { set('Thumb', 2, -0.32); set('Index', 2, -0.36); }
          else if (k === 'chip_collect') fingers.forEach(function (f) { set(f, 2, -0.28); });
        }
        break;
    }
  }
  // 动作气泡 emoji：动作/表情在远处只有几像素的变化时，玩家会以为「点了没反应」。
  // 牌桌上通用的做法是同时在头顶弹一个 emoji 气泡 —— 既是即时反馈，也不影响 3D 人物本体。
  const EMOTE_EMOJI = {
    wave: '👋', thumbsup: '👍', nod: '🙂', headshake: '🙅', clap: '👏', point: '👉',
    shrug: '🤷', facepalm: '🤦', bow: '🙇', laugh: '😂', angry: '😠', think: '🤔',
    gestic: '🗣️', leanback: '🛋️', shrugIt: '🤷',
    smile: '😊', sad: '😢', surprised: '😮', wink: '😉', cool: '😎',
    dance1: '🕺', dance2: '🤖', dance3: '💃', dance4: '🎉',
    win: '🏆', cheer: '🙌', stretch: '🙆', deal: '🃏',
  };
  function showBubble(seat, emoji, ms) {
    if (!seat || !seat.bubble || !emoji) return;
    seat.bubble.classList.remove('say');   // 与「语音包台词气泡」互斥，避免长文本样式串到 emoji 上
    seat.bubble.textContent = emoji;
    seat.bubble.style.display = 'block';
    // 重启 CSS 动画：移除类 → 强制 reflow → 重新加上
    seat.bubble.classList.remove('pop');
    void seat.bubble.offsetWidth;
    seat.bubble.classList.add('pop');
    const dur = ms || 1600;
    seat.bubbleUntil = (typeof performance !== 'undefined' ? performance.now() : Date.now()) + dur + 400;
  }
  // 语音包台词气泡：在说话者头顶飘出他点播的那句台词。
  //   emoji 气泡是方块大字，台词是整句话，所以换 .say 样式（圆角胶囊 + 限制宽度换行）。
  function sayPhrase(pid, text, ms) {
    const seat = pid === '__dealer__' ? dealerSeat : seats.get(pid);
    if (!seat || !seat.bubble || !text) return false;
    seat.bubble.textContent = text;
    seat.bubble.classList.add('say');
    seat.bubble.style.display = 'block';
    seat.bubble.classList.remove('pop');
    void seat.bubble.offsetWidth;
    seat.bubble.classList.add('pop');
    // 台词的文字长度差别很大（2 字到 15 字），气泡停留时间跟着音长走
    const dur = ms || Math.max(1800, Math.min(6000, String(text).length * 320));
    seat.bubbleUntil = (typeof performance !== 'undefined' ? performance.now() : Date.now()) + dur + 400;
    return true;
  }
  // 表情/社交动作入口（本地或联网调用均可）：
  //   kind 形如 'wave' / 'thumbsup' / 'face_laugh' / 'face_smile' / 'dance1' …
  //   社交动作同时驱动骨骼与表情；face_xxx 只驱动表情，身体保持坐姿；danceX 只让自己站起来跳。
  // 让指定座位跳一支舞（routine 缺省＝随机，且避开该座位上一支，避免连点重复）。
  function startDance(pid, routine, durMs) {
    const seat = pid === '__dealer__' ? dealerSeat : seats.get(pid);
    if (!seat) return 0;
    let id = DANCE_BY_ID[routine] ? routine : null;
    if (!id) {
      const pool = DANCE_ROUTINES.filter(function (r) { return r.id !== seat._lastDance; });
      id = (pool.length ? pool[Math.floor(Math.random() * pool.length)] : DANCE_ROUTINES[0]).id;
    }
    seat._lastDance = id;
    const now = performance.now();
    dancing.set(seat.pid, { start: now, until: now + (durMs || DANCE_MS + DANCE_DELAY_MS),
      routine: id, speed: (DANCE_BY_ID[id] || DANCE_ROUTINES[0]).speed });
    seat.danceUntil = now + (durMs || DANCE_MS + DANCE_DELAY_MS);
    return 1;
  }
  function playEmote(pid, kind, ms) {
    const seat = pid === '__dealer__' ? dealerSeat : seats.get(pid);
    if (!seat) return false;
    const dur = ms || 2000;
    if (kind && kind.indexOf('face_') === 0) {
      seat.face = { preset: kind.slice(5), at: performance.now(), dur: dur, hold: true };
      showBubble(seat, EMOTE_EMOJI[kind.slice(5)] || '😊', dur);
    } else if (kind === 'dance' || DANCE_BY_ID[kind]) {
      // ★ 跳舞：只有被点到的这个角色站起来跳，随机抽一支舞；其他人收到 emote 广播后同样播放。
      startDance(seat.pid, kind, ms || DANCE_MS + DANCE_DELAY_MS);
      showBubble(seat, (DANCE_BY_ID[kind] && DANCE_BY_ID[kind].emoji) || '🕺', 1500);
    } else if (SOCIAL_ACTIONS[kind]) {
      const def = SOCIAL_ACTIONS[kind];
      seat.face = { preset: def.face, at: performance.now(), dur: dur, hold: !!def.hold };
      playAction(pid, kind, dur);
      showBubble(seat, EMOTE_EMOJI[kind] || '🙂', dur);
    } else if (CHIP_ACTIONS[kind]) {
      // 筹码交互演示：驱动手+筹码+手指四层联动 + 配套表情与气泡
      const def = CHIP_ACTIONS[kind];
      seat.face = { preset: def.face, at: performance.now(), dur: dur, hold: false };
      playAction(pid, kind, dur);
      showBubble(seat, def.emoji, dur);
    } else return false;
    // 立即应用一次，避免无头/后台标签 rAF 节流导致验收读不到首帧
    applyAction(seat, performance.now());
    return true;
  }
  // ---- 下注数量：以服务端「本次实付欢乐分」为准（commit 差值），不再无脑固定数量 ----
  const BET_KINDS = { bet: 1, raise: 1, allin: 1, call: 1, compare: 1 };
  const CHIP_UNIT = 10;    // 每枚筹码代表的欢乐分（与 chipsToShow 口径一致）
  const CHIP_MAX = 24;     // 单次飞行枚数上限（防止极端分数导致成百上千枚拖垮性能）
  function paidForBet(seat, paidOverride) {
    // 本地按钮即时播放：按钮处已按服务端同口径算出本次实付分数，直接用，避免回退到最小一注。
    //   同时把消费基准前推，防止服务端回包后的差分再把同一笔投入重复播放一次。
    if (paidOverride != null && paidOverride > 0) {
      seat._committedConsumed = (seat._committed || 0) + paidOverride;
      return paidOverride;
    }
    const committed = seat._committed || 0;
    const consumed = seat._committedConsumed || 0;
    let paid = committed - consumed;
    // 实付分未随本帧到达（本地即时播放早于差分且按钮未给 override）：回退到最小一注，保证仍有筹码飞出
    if (paid <= 0) paid = CHIP_UNIT;
    seat._committedConsumed = committed;   // 消费掉，避免同一笔投入被重复播放
    return paid;
  }
  function betSpec(kind, paid) {
    // 枚数 = 实付分数 / 每枚面值，向上取整并夹紧到 [1, CHIP_MAX]。
    const n = Math.max(1, Math.min(CHIP_MAX, Math.ceil(paid / CHIP_UNIT)));
    // 弧度/散开/节奏仍按动作语义区分，让跟注/加注/全下/比牌一眼可辨。
    const SPEC = {
      call:    { arc: 0.18, spread: 0.24, gap: 56, stagger: 84 },
      bet:     { arc: 0.26, spread: 0.32, gap: 60, stagger: 72 },
      raise:   { arc: 0.34, spread: 0.42, gap: 52, stagger: 56 },
      allin:   { arc: 0.52, spread: 0.62, gap: 38, stagger: 38 },
      compare: { arc: 0.30, spread: 0.26, gap: 60, stagger: 72 },
    };
    const s = SPEC[kind] || SPEC.bet;
    return { n: n, arc: s.arc, spread: s.spread, gap: s.gap, stagger: s.stagger };
  }
  // 桌面筹码特效（数筹码 / 叠筹码）：无抛物线飞行，改为在自己筹码区桌面上逐枚清点/码齐。
  let deskFx = [];
  function clearDeskFx() {
    deskFx.forEach(function (c) { if (c.parent) c.parent.remove(c); }); deskFx = [];
    seats.forEach(function (s) { s._deskFx = null; });   // 清掉手部跟随用的筹码引用
  }
  // ★ 逐枚窗口（2026-11-28）：数/叠筹码必须「一枚一枚」做，而不是 6~7 枚一起缓慢浮动。
  //   动作总时长 2000ms，归一化后：lead 0.09（先伸手到筹码区），每枚窗口 0.12（240ms）。
  //   count 6 枚 → 0.09~0.81；stack 7 枚 → 0.09~0.93，尾部留出收手时间。
  //   筹码特效（spawnDeskChipFx）与手臂节拍（applyOfficialPose / applyHandInteraction）
  //   共用这组常量 + deskPulse()，保证「哪一枚在翻，手就压在哪一枚上」严格同步。
  const DESK_LEAD = 0.09;
  const DESK_PER = 0.12;
  // 当前枚的下压脉冲：0→1→0，窗口外为 0（手回到筹码区上方待命）
  function deskPulse(prog, n) {
    if (prog == null) return 0;
    const idx = Math.floor((prog - DESK_LEAD) / DESK_PER);
    if (idx < 0 || idx >= n) return 0;
    const local = (prog - DESK_LEAD - idx * DESK_PER) / DESK_PER;
    return Math.sin(Math.max(0, Math.min(1, local)) * Math.PI);
  }
  // 当前正在操作第几枚（窗口外按边界钳住，供手跟随定位）
  function deskCurIndex(prog, n) {
    if (prog == null) return 0;
    return Math.max(0, Math.min(n - 1, Math.floor((prog - DESK_LEAD) / DESK_PER)));
  }
  function spawnDeskChipFx(seat, style, ms) {
    if (!seat || !seat.group || !scene) return;
    // 同一座位重复触发时先清掉上一轮的筹码，避免 6/7 枚累积成一大片
    clearSeatDeskFx(seat);
    const col = chipColorForChips(seat._chipsVal || 0) || 0xe0b54a;
    const n = style === 'count' ? 6 : 7;
    const now = performance.now();
    // 单枚活跃窗口 ≈ 240ms（与 DESK_PER 对应），不再让每枚翻 1.9 秒导致全体重叠
    const dur = DESK_PER * (ms || 2000) * 0.98;
    const chips = [];
    // ★ 交互对位修复（2026-11-28）：筹码特效必须落在「自己的筹码堆」上，且与手共用同一坐标系。
    //   真实筹码堆 PILE_STACKS 在 chipsGroup 局部 (±0.34, ·, -0.56)，chipsGroup 挂在座位 g 的 y=0.918。
    //   旧实现把特效筹码 add 到 scene（世界坐标）并偏移到桌心，而手用 g 局部坐标写死 z=-0.80/-0.86：
    //   两者坐标系不同、位置也不对 → 手在空中比划、筹码在桌心，玩家看不到「手碰自己的筹码」。
    //   现在特效筹码挂到 seat.group（与 hands 同一坐标系），围绕【右堆 (0.34,-0.56)】生成，
    //   并把每枚的实时位置暴露到 seat._deskFx，供 applyHandInteraction 让指尖逐枚跟随。
    const pileX = 0.34, pileZ = -0.56;
    const baseY = 0.918 + CHIP_H / 2 + 0.002;
    // 与动作进度（0→1）严格对齐的毫秒时间轴：lead + i*per，逐枚连续不重叠
    const total = (ms || 2000);
    const t0Of = function (i) { return now + (DESK_LEAD + i * DESK_PER) * total; };
    for (let i = 0; i < n; i++) {
      const c = makeFlyChip(col);
      if (style === 'count') {
        // 数筹码：6 枚在右堆上沿 x 一字排开（指尖逐个点过翻看），y 贴桌面
        const px = pileX + (i - (n - 1) / 2) * CHIP_R * 1.25;
        const pz = pileZ + 0.02 + (i % 2) * 0.01;
        c.position.set(px, baseY, pz);
        c.userData.fx = { type: 'count', baseY: baseY, t0: t0Of(i), dur: dur, phase: i };
      } else {
        // 叠筹码：从右堆周围散落位逐枚抬起、码到右堆顶
        const sx = pileX + ((i % 3) - 1) * CHIP_R * 2.2;
        const sz = pileZ + 0.04 + (i % 2) * 0.03;
        c.position.set(sx, baseY, sz);
        c.userData.fx = { type: 'stack', from: c.position.clone(),
          to: new T.Vector3(pileX, baseY + i * CHIP_STEP, pileZ),
          t0: t0Of(i), dur: dur, phase: i };
      }
      // 未到自己的窗口前先不显示，保证「一枚一枚冒出来」而不是 6~7 枚同时出现
      c.visible = false;
      seat.group.add(c); deskFx.push(c); chips.push(c);
    }
    // 供 applyHandInteraction 读取：手跟随正在翻/码的那一枚（同一 g 局部坐标系，可直接对位）
    seat._deskFx = { style: style, chips: chips, startAt: now, dur: total, lead: DESK_LEAD, per: DESK_PER };
  }
  function updateDeskFx(now) {
    for (let i = deskFx.length - 1; i >= 0; i--) {
      const c = deskFx[i], f = c.userData.fx;
      if (!f) { deskFx.splice(i, 1); continue; }
      const p = (now - f.t0) / f.dur;
      // 还没轮到自己这一枚：隐藏，等前一枚做完再出现（逐枚冒出）
      if (p < 0) { c.visible = false; continue; }
      c.visible = true;
      // ★ 做完就「定格留在桌面」，不再像旧实现那样销毁——数完的筹码摊在桌上、
      //   码好的筹码叠成一摞，玩家能看到动作的成果；直到新局 deal / 下次触发才清空。
      if (p >= 1) {
        if (f.type === 'count') { c.rotation.x = 0; c.position.y = f.baseY; }
        else { c.position.copy(f.to); c.rotation.y = Math.PI; }
        if (!c.userData.fxDone) c.userData.fxDone = true;
        continue;
      }
      const tt = p;
      if (f.type === 'count') {
        // 翻起→落回：单个三角波，翻面角度到 0.92rad
        const flip = Math.sin(tt * Math.PI);
        c.rotation.x = flip * 0.92;
        c.position.y = f.baseY + flip * 0.045;
      } else {
        // 抬起→平移→落下码齐
        const e = tt * tt * (3 - 2 * tt);
        c.position.lerpVectors(f.from, f.to, e);
        c.position.y += Math.sin(tt * Math.PI) * 0.05;
        c.rotation.y = e * Math.PI;
      }
    }
  }
  // 只清某个座位自己的桌面特效筹码，避免多座位同屏时互相误删
  function clearSeatDeskFx(seat) {
    if (!seat || !seat._deskFx) return;
    const own = seat._deskFx.chips || [];
    for (let i = 0; i < own.length; i++) {
      const c = own[i];
      if (c.parent) c.parent.remove(c);
      const k = deskFx.indexOf(c);
      if (k >= 0) deskFx.splice(k, 1);
    }
    seat._deskFx = null;
  }
  function playAction(pid, kind, ms, paidOverride) {
    const seat = seats.get(pid);
    if (!seat) return;
    seat.actionKind = kind || 'bet';
    // ★ 站起类动作（庆祝 / 欢呼 / 伸懒腰）：动作起点延后，先把椅子后撤 + 起身做完再开始发力，
    //   符合「先挪椅子 → 再播动作 → 完了坐回去」的顺序；包里 w 在起点前恒为 0，不会抢跑。
    const standDelay = isStandKind(seat.actionKind) ? STAND_LEAD_MS : 0;
    seat.actionAt = performance.now() + standDelay;
    seat.actionDur = (ms || 1200) + standDelay;
    seat.action = true;
    // 立即推进一次状态机：无头/后台标签 rAF 会被节流，靠下一帧才驱动会读到旧状态，
    // 也会让「椅子后撤」看起来延迟触发。
    applyAction(seat, performance.now());
    // ★ 下注类：跟注 / 下注 / 加注 / 全下 / 比牌——双手从自己筹码区抓【本次实付分数】对应的
    //   枚数，抛向桌心底池；筹码物理落定后驻留桌面，直到本局结束才清空（非无脑固定数量）。
    if (BET_KINDS[kind]) {
      const col = chipColorForChips(seat._chipsVal || 0) || 0xe0b54a;
      const paid = paidForBet(seat, paidOverride);   // 本次实付欢乐分（按钮 override / committed 差值）
      const spec = betSpec(kind, paid);              // 数量随实付，弧度/散开随动作语义
      spawnChipThrow(seat, spec.n, col, (ms || 1200) * 0.62, spec, true); // settle=true 落桌驻留
    }
    // ★ 筹码交互演示动作（emote 面板）：按动作语义走差异化特效，不是无脑扔筹码。
    //   pinch=指尖单枚轻放 / scoop=双手小簇倾倒 / sweep=扇形散开 /
    //   count=桌面逐枚清点(无飞行) / stack=桌面码齐(无飞行) / collect=从池反向收回自己。
    const ca = CHIP_ACTIONS[kind];
    if (ca && ca.chips) {
      const col = chipColorForChips(seat._chipsVal || 0) || 0xe0b54a;
      if (ca.flow === 'in') {
        if (seat.chipsGroup) spawnChipFly(potGroup, seat.chipsGroup, ca.chips.n, col, (ms || 2000) * 0.72);
      } else if (ca.style === 'place') {
        // 拈单枚 / 捧筹码：近身低弧、定点轻放（演示特效，不驻留、落定即销毁）
        spawnChipThrow(seat, ca.chips.n, col, (ms || 2000) * 0.62, ca.chips, false);
      } else {
        // 横扫：扇形高弧大散开
        spawnChipThrow(seat, ca.chips.n, col, (ms || 2000) * 0.62, ca.chips, false);
      }
    } else if (ca && (ca.style === 'count' || ca.style === 'stack')) {
      // 数筹码 / 叠筹码：无飞行动画，改成桌面上的筹码清点/码放特效（见 spawnDeskChipFx）
      spawnDeskChipFx(seat, ca.style, (ms || 2000));
    }
  }
  // kindOverride：冻结验收时 seat.actionKind 可能为空，需显式传入动作类型，
  // 否则 fold/look 的牌位推离/抬起读不到分支（正常玩法由 seat.actionKind 驱动，无需传）。
  // 持牌位：看牌后三张牌离开桌前牌位，聚拢到双手之间「拿在手上」。
  //   与 look 手位（±0.30, 1.085, -0.88）对齐：牌居中 y≈1.05 / z≈-0.86，牌面略立起朝自己。
  // 持牌位对齐 look 时实测的双手位置（腕 (±0.26,1.155,-0.50)）：牌居中略置于掌前，夹在两手之间。
  // ★ 看牌隐私：HOLD_RX 必须为正（牌面 +Y 转向自己/座位后方，牌背朝桌心对手）。
  //   旧值 -0.50 会让第三人称/画中画镜头下牌面朝向对手方向，等于「别人能看到我的牌」。
  //   第一人称分支的 0.62 同向，两者统一为「牌面只朝持牌人自己」。
  const HOLD_Y = 1.14, HOLD_Z = -0.62, HOLD_RX = 0.62, HOLD_GAP = 0.20 * CARD_SCALE;
  // 2026-11-22 · 逐张错峰：三张牌按 k 依次起势，形成「一张一张看 / 一张一张扣」的节奏。
  function cardStep(prog, k, delay, span) {
    const v = (prog - k * delay) / span;
    return v < 0 ? 0 : (v > 1 ? 1 : v);
  }
  function applyCardInteraction(seat, w, kindOverride, prog) {
    const cards = seat.cards;
    if (!cards) return;
    const p = (prog == null) ? 1 : prog;   // 线性动作进度 0→1；缺省视为动作已完成
    const kk = kindOverride || seat.actionKind;
    const cz = -0.95, cy = 0.95, baseRx = -0.10;
    let z = cz, y = cy, rx = baseRx, x = 0;
    switch (kk) {
      case 'bet': case 'raise': case 'allin':       // 前推筹码/牌，朝桌心
        z = cz - 0.07 * w; y = cy - 0.03 * w; break;
      case 'call':                                 // 跟注：牌几乎不动，轻推
        z = cz - 0.03 * w; break;
      case 'fold':                                 // 弃牌：牌往外推（翻面交给逐张 rxCard）
        z = cz + 0.13 * w; y = cy - 0.05 * w; break;
      case 'compare':                              // 比牌：整组举高亮出（幅度加大，压过手臂动作带来的腕位下沉）
        y = cy + 0.34 * w; z = cz - 0.06 * w; break;
      case 'look': case 'peek':                    // 看牌：整组略抬（逐张掀起交给单张 rzCard）
        // ★ 抬升量从 0.20 收到 0.05：牌已经被「腕位绑定」牵着走（见下方 bound 分支），
        //   再叠 0.20 的绝对抬升会让牌浮在手上面 7cm —— 第一人称看就是「牌悬在两手之间，
        //   谁都没捏住」。留 0.05 只是让牌离开桌面一点点，避免和桌面共面闪烁。
        y = cy + 0.05 * w; z = cz - 0.04 * w; break;
      default: break;
    }
    // ★ 看牌持牌：looked 后牌平滑移到手上并聚拢，直到弃牌/比牌输/本局结束（reset/showdown）才回桌。
    //   holdT 逐帧缓动，避免瞬移；弃牌(kk=fold)时目标强制 0，让牌从手上落回桌面再逐张扣下。
    //   ★ 桌面筹码操作（数/叠/拈/捧）时也要临时放回桌面：否则牌一直举在双手之间，
    //     和「手在筹码区逐枚翻点」重叠，第一人称看着像在拿牌而不是数筹码。动作结束后
    //     holdTarget 恢复 1，牌再平滑回到手上继续持牌。
    const DESK_CHIP_KINDS = (typeof CHIP_ACTIONS !== 'undefined')
      && (kk === 'chip_count' || kk === 'chip_stack' || kk === 'chip_pinch' || kk === 'chip_scoop');
    const holdTarget = (seat.hold && !seat.folded && kk !== 'fold' && !DESK_CHIP_KINDS) ? 1 : 0;
    seat.holdT = (seat.holdT == null ? 0 : seat.holdT) + (holdTarget - (seat.holdT || 0)) * 0.14;
    if (Math.abs(seat.holdT - holdTarget) < 0.005) seat.holdT = holdTarget;
    // ★ 看牌时也要绑手：牌桌位在身前 0.95m，而手臂自然伸出只到 0.52m ——
    //   不绑手的话，「看牌」动作里手在桌沿、牌还留在 43cm 外的老位置，
    //   第一人称看就是「手伸出去什么也没摸到，牌自己飞起来了」。
    //   所以 look/peek 期间直接用动作权重当绑定强度，牌从桌位滑到双手之间。
    const lookBind = (kk === 'look' || kk === 'peek') ? Math.max(0, Math.min(1, w)) : 0;
    const ht = Math.max(seat.holdT, lookBind);
    if (ht > 0) {
      // ★ 手臂驱动手、牌捏在手里：正式模型持牌时实时读取左右手腕骨骼的世界坐标，
      //   转成座位局部取中点，牌组跟随双手移动（手臂动画一动，手带着牌走）。
      //   无骨骼的回退模型仍用固定 HOLD 位。
      const actDy = y - cy, actDz = z - cz;   // 本帧动作相对桌位基准的增量（推/抬/弃）
      let bound = false;
      if (isOfficialRig(seat.person) && seat.person.bones) {
        const bh = seat.person.bones, hl = bh.LeftHand, hr = bh.RightHand;
        if (hl && hr) {
          seat.group.updateMatrixWorld(true);
          // ★ 牌位改用【食指指尖】而非腕骨（2026-11-23 捏牌重做）：
          //   腕骨在 z≈-0.49，食指指尖已前伸到 z≈-0.60（比腕靠桌心 11cm），
          //   旧版牌绑在腕中点 -0.03 → 牌浮在指尖【后方】,第一人称看就是「牌飘在手上、
          //   手指戳着牌上缘」。取左右 Index3 指尖中点,牌正落在两指腹之间被夹住。
          //   缺指尖骨骼（回退模型）时退回腕骨 +0.10 估算，保证兼容。
          const li3 = bh.LeftIndex3, ri3 = bh.RightIndex3;
          const lp = seat.group.worldToLocal((li3 || hl).getWorldPosition(new T.Vector3()));
          const rp = seat.group.worldToLocal((ri3 || hr).getWorldPosition(new T.Vector3()));
          const wx = (lp.x + rp.x) / 2, wy = (lp.y + rp.y) / 2, wz = (lp.z + rp.z) / 2;
          // 腕位为基准，叠加动作增量：牌跟着手走，同时看/推/弃动作仍驱动牌相对手动一下。
          x = wx * ht;
          // 牌面中心略低于指尖（指尖捏在牌的上侧缘），牌身自然垂在指腹间。
          y = wy - 0.015 * ht + actDy * ht;
          // 比牌：整组举到胸前绝对高度（不受前序动作腕位残留影响），一眼可见"举牌亮出"。
          if (kk === 'compare' && w > 0) y = wy + (1.70 - wy) * w * ht;   // 目标高度齐肩亮牌
          z = wz + (li3 && ri3 ? 0.012 : 0.10) * ht + actDz * ht;
          // ★ 2026-12-05：牌心再上移 0.02（原 -0.015 → +0.005）。
          //   实测（第一人称 3 倍特写）：-0.015 时 A♠ 左半被左手掌根挡住、K♥ 的角标被食指盖住，
          //   玩家看不到自己的牌面；上移 2cm 后三张牌的角标与点数全部露出。
          y += 0.02 * ht;
          bound = true;
        }
      }
      if (!bound) { y += (HOLD_Y - y) * ht; z += (HOLD_Z - z) * ht; }
      // ★ 看牌隐私：zx 正角让牌面(+Y)转向持牌人自己、牌背(-Y)朝桌心对手。
      //   第一人称把牌立得更高（0.85）像真人举牌在眼前细看；第三人称用 HOLD_RX(0.62)，
      //   两种视角牌面都只朝持牌人，桌心方向/对手/画中画正面镜头看到的始终是牌背。
      const isMyFirst = firstPerson && seat.pid === myIdCache;
      const holdRx = isMyFirst ? 0.85 : HOLD_RX;
      rx += (holdRx - rx) * ht;
    }
    cards.position.set(x, y, z);
    cards.rotation.x = rx;
    // 持牌时三张牌在手上收拢成小扇形；回桌时恢复桌位间距（逐张 position.x）。
    for (let k = 0; k < cards.children.length; k++) {
      const card = cards.children[k];
      const deskX = (k - 1) * 0.34 * CARD_SCALE;
      // 手持扇形：三张牌收拢、部分重叠，像一手真牌捏在指间（旧版间距偏大像平铺桌面）。
      const handX = (k - 1) * HOLD_GAP * 0.82;
      let px = deskX + (handX - deskX) * ht;
      let py = k * 0.005;                              // 牌叠轻微高差，避免 z-fighting
      const deskRy = (k - 1) * 0.05;
      const holdRy = -0.16 + k * 0.16;                 // 持牌扇形：左牌左倾、右牌右倾，中间平
      let ry = deskRy + (holdRy - deskRy) * ht;
      let rxCard = 0, rzCard = 0;
      const lookKind = (kk === 'look' || kk === 'peek');
      // 看牌错峰略提前于手探到牌角（手 0.30 到位，牌 0.20 起依次掀起），弃牌维持原节奏
      const step = cardStep(p, k, lookKind ? 0.20 : 0.16, lookKind ? 0.40 : 0.46);
      if (lookKind) {
        // 逐张掀起一角检视（真人「捻开牌角眯眼瞅」）：指尖挑起牌角并朝自己眼睛微倾。
        const lift = Math.sin(step * Math.PI);
        const amp = (kk === 'peek') ? 0.34 : 0.58;   // 捻角幅度略增，看得更清楚
        rzCard = lift * amp;
        rxCard = -lift * 0.18;                        // 牌角朝持牌人(+Y上方)挑起
        py += lift * 0.052;
        ry += lift * 0.14;
        px += lift * 0.014 * (k - 1);
      } else if (kk === 'fold') {
        // 逐张翻面扣下：绕长边翻 180°，翻过后牌角下沉、微微滑出（手指松开落回桌面）
        rxCard = step * Math.PI;
        const release = Math.max(0, (step - 0.55) / 0.45);
        py -= release * 0.012; px += release * 0.010;
      } else if (kk === 'compare') {
        // 比牌亮牌：牌被指尖托起、朝对手倾斜并展开
        const tip = Math.sin(Math.min(1, p / 0.45) * Math.PI * 0.5);
        rzCard = -0.24 * w;
        ry += (k - 1) * 0.10 * w;
        py += k * 0.012 * w + tip * 0.020 * w;
      }
      card.position.set(px, py, 0);
      card.rotation.set(rxCard, ry, rzCard);
    }

    // ★ 弃牌后隐藏该玩家桌前的三张牌（纯状态驱动）：
    //   fold 动画进行中(p<1)强制显示，让「逐张翻面扣下」看得见；动画结束才隐藏。
    if (seat.folded && !(kk === 'fold' && p < 1)) {
      cards.visible = false;
      cards.scale.setScalar(0.001);
    } else {
      cards.visible = true;
      cards.scale.setScalar(1);
    }
  }
  // 独立表情通道：返回当前应覆盖的表情 {name, w}，过期或不存在返回 null。
  // 与身体动作 kind 解耦，允许「挥手 + 大笑」「点头 + 微笑」等组合。
  function faceOverrideOf(seat, tnow) {
    const f = seat.face;
    if (!f || !f.preset) return null;
    const el = tnow - f.at;
    if (f.dur > 0 && el > f.dur) { seat.face = null; return null; }
    // ★ 表情包络：120ms 淡入（肌肉收缩需要时间）→ 保持 → 320ms 淡出。
    //   旧实现 hold:true 是「瞬间 1 → 瞬间 0」，看起来像闪一下；非 hold 是 sin 包络，
    //   峰值只在正中一瞬、其余时间都很弱 —— 这两者都会让人觉得「点了没反应」。
    const attack = 120, release = 320;
    const a = Math.min(1, Math.max(0, el / attack));
    const r = Math.min(1, Math.max(0, (f.dur - el) / release));
    return { name: f.preset, w: Math.max(0, Math.min(a, r)) };
  }
  // ===== 站起编排：椅子先后撤 → 起身 → 播放动作 → 坐下 → 椅子归位 =====
  // 用户要求：所有「站起来」的动作，角色都必须先把椅子往后挪，再播动作，结束后把椅子
  // 挪回来并重新坐好。旧实现是「人在原地直接站起」，小腿/膝盖会穿过椅面与椅背。
  // 这里用一只纯数值的状态机驱动两件事：椅子后撤量 chair(0~1) 与起身量 rise(0~1)。
  // 只动 chair.position.z 与骨骼权重，不碰模型、骨架与尺寸。
  const CHAIR_BACK_D = 0.52;          // 椅子后撤距离（座位局部 +Z＝椅背侧＝远离桌面）
  const STAND_KINDS = {
    win: 1, cheer: 1, stretch: 1, dance: 1,
    dance1: 1, dance2: 1, dance3: 1, dance4: 1,
  };
  function isStandKind(k) { return !!STAND_KINDS[k]; }
  const STAND_OUT_MS = 420;      // 椅子后撤
  const STAND_UP_MS = 460;       // 起身
  const STAND_DOWN_MS = 460;     // 坐下
  const STAND_IN_MS = 420;       // 椅子归位
  const STAND_LEAD_MS = STAND_OUT_MS + STAND_UP_MS;   // 椅子+起身完成，动作才开始发力
  function easeStep(x) { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); }
  // ★ 用「时间戳 + 缓动」而不是逐帧累加：低帧率（无头 SwiftShader 只有 1~2fps）时
  //   逐帧积分会让整段动画被拉长十几倍、看起来像卡住不动。时间戳法在任何帧率下时长一致。
  function updateStand(seat, tnow, want) {
    const s = seat.standS || (seat.standS = { phase: 'idle', t0: tnow, rise: 0, chair: 0 });
    if (want) {
      if (s.phase === 'idle' || s.phase === 'down' || s.phase === 'in') {
        // 二次点击（还没坐回去就又要站）：按当前椅子位置接着做，避免瞬移
        s.phase = (s.chair > 0.5) ? 'up' : 'out';
        s.t0 = tnow - (s.phase === 'up' ? (s.rise * STAND_UP_MS) : (s.chair * STAND_OUT_MS));
      }
      const el = tnow - s.t0;
      if (s.phase === 'out') {
        s.chair = easeStep(el / STAND_OUT_MS); s.rise = 0;
        if (el >= STAND_OUT_MS) { s.chair = 1; s.phase = 'up'; s.t0 = tnow; }
      } else if (s.phase === 'up') {
        s.chair = 1; s.rise = easeStep((tnow - s.t0) / STAND_UP_MS);
        if (tnow - s.t0 >= STAND_UP_MS) { s.rise = 1; s.phase = 'hold'; }
      }
    } else {
      if (s.phase === 'out' || s.phase === 'up' || s.phase === 'hold') { s.phase = 'down'; s.t0 = tnow; }
      const el = tnow - s.t0;
      if (s.phase === 'down') {
        s.chair = 1; s.rise = 1 - easeStep(el / STAND_DOWN_MS);
        if (el >= STAND_DOWN_MS) { s.rise = 0; s.phase = 'in'; s.t0 = tnow; }
      } else if (s.phase === 'in') {
        s.rise = 0; s.chair = 1 - easeStep(el / STAND_IN_MS);
        if (el >= STAND_IN_MS) { s.chair = 0; s.phase = 'idle'; }
      } else if (s.phase === 'idle') {
        // ★ 兜底复位（2026-11-23）：任何原因让 phase 回到 idle 却残留了 rise/chair
        //   （比如动作被中途打断、页面节流导致阶段跳跃），这里一律拉回「坐稳 + 椅子归位」，
        //   避免出现「人坐着但椅子还退在后面」或「椅子归位了人还悬着」的僵死状态。
        s.rise = 0; s.chair = 0;
      }
    }
    if (seat.chair) seat.chair.position.z = s.chair * CHAIR_BACK_D;
    return s;
  }
  // 该座位此刻是否正在说话 → 返回 0~1 音节电平。
  // voice.js 的 role：'dealer' 是荷官发牌播报，'host'/'player' 都代表本地玩家本人。
  // ★ 语音包（phrase）由房间里任何人点播、全员播放，必须用 st.pid 定位说话者，
  //   否则口型会错误地长在本地玩家脸上。
  function speakLevelOf(seat) {
    const V = window.Voice;
    if (!V || !V.speakState) return 0;
    const st = V.speakState();
    if (!st.active || !(st.level > 0)) return 0;
    const speakerPid = st.pid || ((st.role === 'dealer') ? '__dealer__' : myIdCache);
    if (!speakerPid || seat.pid !== speakerPid) return 0;
    return st.level;
  }
  function applyAction(seat, now) {
    // 用 performance.now() 计算包络，避免无头/部分环境下 rAF 时间戳与 playAction 写入的
    // actionAt(performance.now()) 时钟原点不一致导致动作不收敛、不复位。
    const tnow = (typeof performance !== 'undefined' && performance.now) ? performance.now() : now;
    // ★ 说话口型电平每帧写入 person，applyOfficialFace 末尾据此驱动 viseme（调研落地）
    if (seat.person) seat.person._speakLevel = speakLevelOf(seat);
    // ★ 站起来跳舞（持续状态，循环播放，不占用玩法动作通道）
    if (frozenAction && frozenAction.pid === seat.pid) {
      const t = tnow * 0.001, fw = frozenAction.w, fk = frozenAction.kind;
      // p 可显式指定动作进度（逐张翻牌/掀起需观察中间态）；缺省用 w 作近似峰值。
      const fp = (frozenAction.p == null) ? fw : frozenAction.p;
      // 冻结验收：持牌混合瞬时到位（真实游戏靠 rAF 缓动），保证验收可重复、不被帧数影响。
      //   ★ 桌面筹码操作时牌落回桌面（与 applyCardInteraction 的 DESK_CHIP_KINDS 一致），避免冻结帧里
      //     牌举在双手之间挡住「手在筹码区逐枚翻点」的动作。
      const freezeDeskChip = (fk === 'chip_count' || fk === 'chip_stack' || fk === 'chip_pinch' || fk === 'chip_scoop');
      seat.holdT = (seat.hold && !seat.folded && fk !== 'fold' && !freezeDeskChip) ? 1 : 0;
      applyCardInteraction(seat, fw, fk, fp);
      applyHandInteraction(seat, fw, fk, t, null, fp);
      const RBf = window.RiggedBody;
      if (isOfficialRig(seat.person)) {
        // ★ 冻结验收要看到的是「玩家真实看到的画面」，所以 holdT 必须跟实盘一致。
        //   原先这里硬传 0 是为了早期单纯测骨骼错峰，副作用是「持牌姿态」在验收截图里从不出现——
        //   截图看着像手没拿牌，实际是这条分支把姿态跳过了。改为传 seat.holdT（上一行已按
        //   hold/folded/fk 归一化到 0 或 1），得到与实盘等价的定格帧。
        // holdK = max(持牌强度, 看牌动作绑定强度)：看牌动作期间手臂也走持牌姿态，与动作结束后的
        //   「持牌静止」完全一致，结束零跳变。
        const fLookBind = (fk === 'look' || fk === 'peek') ? Math.max(0, Math.min(1, fw)) : 0;
        applyOfficialPose(seat.person, fk, fw, t, faceOverrideOf(seat, tnow), fp,
          Math.max(seat.holdT || 0, fLookBind));
      } else if (seat.person && seat.person.bodyRig && RBf) {
        RBf.applyPose(seat.person.bodyRig, fk, fw, t, { speed: 1, rise: 1, seed: seatSeed(seat.pid) });
      }
      if (seat.hands && seat.hands.rig) {
        seat.hands.rig.left.update(fk, fw, null, seat.holdT || 0);
        seat.hands.rig.right.update(fk, fw, null, seat.holdT || 0);
      }
      return;
    }
    // 单次跳舞到点自动收（避免一直站着循环到天荒地老）
    if (seat.danceUntil && tnow > seat.danceUntil) {
      dancing.delete(seat.pid); seat.danceUntil = 0; updateDanceButton();
    }
    const d = dancing.get(seat.pid);
    // ★ 站起编排：只有「站起类」动作（跳舞 / 庆祝 / 欢呼 / 伸懒腰）才拉椅子起身
    const wantStand = !!d || !!(seat.action && isStandKind(seat.actionKind));
    const st = updateStand(seat, tnow, wantStand);
    if (d) {
      const t = tnow * 0.001;
      const rise = st.rise;                                  // 由状态机驱动：椅子先出去，人再站起
      applyCardInteraction(seat, 0, null);
      const RB = window.RiggedBody;
      const seed = seatSeed(seat.pid);
      if (isOfficialRig(seat.person)) {
        applyOfficialDance(seat.person, rise, t, seed, d.routine);
      } else if (seat.person && seat.person.bodyRig && RB) {
        RB.applyPose(seat.person.bodyRig, 'dance', 1, t, { speed: 1, rise: rise, seed: seed });
      }
      // 手不再单独飞到半空：syncArmsToRig 会把它贴到腕骨，随骨骼一起挥舞
      applyHandInteraction(seat, 1, 'dance', t - d.start / 1000);
      // 数字人回退的整体站起；正式模型已由 applyOfficialDance 按实测脚底高度处理。
      if (!isOfficialRig(seat.person) && seat.person && seat.person.actionRoot) {
        const r = seat.person.actionRoot;
        const ph = (t + seed) * (d.speed || 4.2);
        const bounce = Math.abs(Math.sin(ph)) * 0.068 * rise;
        r.position.set(0, 0.30 * rise + bounce, -0.06 * rise);
        r.rotation.set(-0.025 - 0.05 * rise, Math.sin(ph * 0.5) * 0.10 * rise,
          Math.sin(ph) * 0.06 * rise);
      }
      if (seat.hands && seat.hands.rig) {
        seat.hands.rig.left.update('dance', 1);
        seat.hands.rig.right.update('dance', 1);
      }
      return;
    }
    const p = seat.action ? Math.min(1, (tnow - seat.actionAt) / seat.actionDur) : 1;
    // ★ 站起类动作结束后要先「坐下 + 椅子归位」再清标志（2026-11-23）：
    //   如果在这里立刻把 actionKind 清空，wantStand 会同一帧变 false，updateStand 直接从
    //   hold 跳到 down —— 看起来像人站着瞬间被抽回椅子。改成等状态机回到 idle 再清。
    //   判断改成「动作时长 + 起身预备 + 坐下收椅子」全走完才清，用时间算而不是看 phase，
    //   否则低帧率下 phase 还没离开 out 就永远清不掉，人会一直站在原地。
    //   注意 actionAt 已经被 playAction 推后了 STAND_LEAD_MS（那是动作真正发力的起点），
    //   所以「动作整体结束」要按「发力时长 + 起身预备 + 坐下收椅子」从 playAction 调用那一刻
    //   起算，而不是从 actionAt 起算 —— 否则 elapsed 一开始就是负数，永远清不掉。
    const standTailMs = isStandKind(seat.actionKind) ? (STAND_LEAD_MS + STAND_DOWN_MS + STAND_IN_MS) : 0;
    const elapsed = tnow - (seat.actionAt - (isStandKind(seat.actionKind) ? STAND_LEAD_MS : 0));
    if (seat.action && elapsed >= (seat.actionDur || 0) + standTailMs) {
      seat.action = false; seat.actionKind = '';
    }
    const person = seat.person;
    const k = seat.actionKind;
    // ★ 物理级动作包络（motionPhysics）：替换原单一 sin(p·π)。
    //   wBody 含「预备反向蓄力 → 发力过冲 → 跟随 → 归位余振」，专给人物骨骼，
    //   让发力有重量感、有惯性、有回弹，不再是提线木偶式对称摆动。
    //   wInteract 把预备段夹到 0（牌/筹码不该倒退），只保留过冲，给手—牌—筹码交互，
    //   做到「人先蓄力，牌随后被推出」。
    const MP = window.MotionPhysics;
    const spec = MP ? MP.specOf(k) : null;
    const wBody = k ? (MP ? MP.envelope(p, spec) : Math.sin(p * Math.PI)) : 0;
    const wInteract = k ? Math.max(0, wBody) : 0;
    applyCardInteraction(seat, wInteract, k, p);
    applyHandInteraction(seat, wInteract, k, now * 0.001, null, p);
    if (!person) return;
    if (isOfficialRig(person)) {
      const nLookBind = (k === 'look' || k === 'peek') ? Math.max(0, Math.min(1, wInteract)) : 0;
      applyOfficialPose(person, k, wBody, tnow * 0.001, faceOverrideOf(seat, tnow), p,
        Math.max(seat.holdT || 0, nLookBind), st.rise, !!(firstPerson && myIdCache && seat.pid === myIdCache));
      return;
    }
    // ★ 回退数字人分支同样复用物理包络 wBody（预备/过冲/归位），不再用单一 sin。
    //   仅绑定数值权重，绝不改变模型选择、骨架加载或网格结构。
    const w = wBody;
    if (person.rigid || !person.bones) { applyRigidAction(seat, tnow); return; }
    const b = person.bones;
    basePose(seat);
    // ★ 正式 Humanoid Rig 模型接入后：五指分节骨骼级捏牌（与手部 Rig 同一套语义）
    applyFingerBones(b, k, w);
    // Idle：细微呼吸与重心变化（写实幅度）
    const t = now * 0.001;
    b.Chest.rotation.x += Math.sin(t * 1.15) * 0.007;
    b.Spine.rotation.z += Math.sin(t * 0.7) * 0.004;
    b.Head.rotation.y += Math.sin(t * 0.45) * 0.012;
    if (!k) return;
    // w 已在上方与手—牌交互共用同一个 sin 包络，此处直接复用（避免重复声明）
    switch (k) {
      case 'look':   // 转头看牌 + 视线联动
        b.Head.rotation.x += 0.24 * w;
        b.Neck.rotation.x += 0.08 * w;
        b.LeftLowerArm.rotation.x += 0.22 * w;
        b.RightLowerArm.rotation.x += 0.22 * w;
        break;
      case 'peek':   // 抬手遮牌
        b.LeftUpperArm.rotation.x -= 0.34 * w;
        b.LeftLowerArm.rotation.x += 0.30 * w;
        b.Head.rotation.x += 0.14 * w;
        break;
      case 'bet': case 'raise': case 'allin': case 'call':   // 推送筹码（手指级由正式模型接管）
        b.Chest.rotation.x -= 0.07 * w;
        b.RightUpperArm.rotation.x -= 0.20 * w;
        b.RightLowerArm.rotation.x += 0.16 * w;
        b.RightHand.rotation.x += 0.12 * w;
        break;
      case 'fold':   // 推牌弃牌 + 后仰
        b.Chest.rotation.x += 0.10 * w;
        b.LeftUpperArm.rotation.x += 0.14 * w;
        b.RightUpperArm.rotation.x += 0.14 * w;
        b.Head.rotation.x -= 0.06 * w;
        break;
      case 'compare':  // 亮牌 / 转头对峙
        b.Chest.rotation.x -= 0.09 * w;
        b.Head.rotation.y += 0.28 * w;
        b.RightLowerArm.rotation.x += 0.14 * w;
        break;
      case 'deal':   // 发牌位发牌
        b.LeftUpperArm.rotation.x -= 0.30 * w;
        b.RightUpperArm.rotation.x -= 0.30 * w;
        b.LeftLowerArm.rotation.x += 0.18 * w;
        b.RightLowerArm.rotation.x += 0.18 * w;
        break;
      case 'win':    // 克制幅度的举双手
        b.LeftUpperArm.rotation.z -= 0.35 * w;
        b.RightUpperArm.rotation.z += 0.35 * w;
        b.Chest.rotation.x -= 0.05 * w;
        break;
      default: break;
    }
  }

  // ---------- 相机 / 标签 / 渲染循环 ----------
  function updateCamera() {
    if (!camera) return;
    const ce = Math.cos(elevation), se = Math.sin(elevation);
    camera.position.set(CAM_TARGET.x + Math.sin(azimuth) * ce * distance,
      CAM_TARGET.y + se * distance, CAM_TARGET.z + Math.cos(azimuth) * ce * distance);
    camera.lookAt(CAM_TARGET.x, CAM_TARGET.y, CAM_TARGET.z);
  }
  // ---------- 第一人称 / 画中画相机 ----------
  // 「我」的座位：优先用 render(state, yourId) 传入的 myIdCache；缺省取第 0 个座位。
  function mySeat() {
    if (myIdCache && seats.has(myIdCache)) return seats.get(myIdCache);
    return seats.values().next().value || null;
  }
  // 座位正面朝向单位向量（指向桌心）——与 viewSeat 的 front 同款算法。
  // 抽出来供验收用数值版视角复用：现成 CDP 截图的 viewport 只有 1439x760（虚拟屏裁切），
  // 远距离 setView 会从画布边缘开始截断，看不到全桌；数值版直接给相机坐标与对准点。
  function seatFrontUnit(seat) {
    if (!seat || !seat.group) return new T.Vector3(0, 0, 1);
    const wp = seat.group.getWorldPosition(new T.Vector3());
    const dir = new T.Vector3(-wp.x, 0, -wp.z);
    if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
    return dir.normalize();
  }
  function seatFacing(seat, out) {
    seat.group.getWorldPosition(out);
    const dir = new T.Vector3(-out.x, 0, -out.z);
    if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
    return dir.normalize();
  }
  // 第一人称「身体代入」提示：我自己做动作时，给相机一点极小的联动（低头看牌 / 全下前压）。
  //   幅度刻意压得很小（≤0.04rad ≈2.3°、位移 ≤2cm），只提供「我也在动」的体感，
  //   不抢占鼠标转头的控制权，也不会让玩家觉得镜头在跟自己抢。
  function fpActionCue() {
    const me = mySeat();
    if (!me || !me.actionKind || !(me.actionDur > 0)) return { pitch: 0, fwd: 0 };
    const t = (performance.now() - me.actionAt) / me.actionDur;
    if (t <= 0 || t >= 1) return { pitch: 0, fwd: 0 };
    const w = Math.sin(t * Math.PI);
    switch (me.actionKind) {
      case 'look': case 'peek': return { pitch: -0.038 * w, fwd: 0.012 * w }; // 低头凑近看牌
      case 'allin':             return { pitch: -0.022 * w, fwd: 0.020 * w }; // 身体前压推筹码
      case 'raise':             return { pitch: -0.014 * w, fwd: 0.010 * w };
      case 'fold':              return { pitch:  0.016 * w, fwd: -0.014 * w }; // 弃牌后靠回椅背
      default:                  return { pitch: 0, fwd: 0 };
    }
  }
  const _fpTmpV = new T.Vector3();      // 第一视角每帧复用的临时向量（避免 GC 抖动）
  function updateFirstPersonCameras() {
    const seat = mySeat();
    if (!seat || !seat.group || !fpCamera || !pipCamera) return;
    const wp = new T.Vector3();
    const facing = seatFacing(seat, wp);           // wp = 座位世界坐标，facing = 朝桌心
    // ★ 呼吸与微动：完全的静止镜头在第一人称里非常"死"（像暂停画面）。
    //   这里叠两个不可通约的低频（≈6.6s 摇摆 + ≈4.1s 呼吸），避免出现能被察觉的规律循环。
    //   幅度按真实生理量级取：胸廓起伏带动视点竖直位移约 4~5mm、头部侧倾不到 0.3°。
    const tsec = ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) / 1000;
    const breath = Math.sin(tsec * 0.95) * 0.62 + Math.sin(tsec * 1.55 + 1.3) * 0.38;
    const cue = fpActionCue();
    // ★ 眼高定为「头部网格世界包围盒的 31% 高度处」（2026-11-23 第三次标定）。
    //   演进过程（都是实测踩出来的，别回退）：
    //     ① 写死 1.42 —— 换模型/加高椅子后与真实眼位脱节；
    //     ② Head 骨点 +0.045 —— 该资产坐姿 Head 骨点 1.855，+0.045 = 1.90，已高过真实眼位，
    //        相机悬在额头上方往下看，第一人称直接「越过自己的双手」看牌桌；
    //     ③ 坐姿全高 × 0.86 —— 全高 1.30 里含大腿厚度与发型，误差仍可达 10cm；
    //     ④ 头部网格包围盒 1.80~2.05，眼在 31% 处 ≈1.88。与头骨骨点(1.855，眉骨/耳廓一线)
    //        互相印证，且不依赖「坐姿缩放 / 椅面高度」这类会随场景变化的量。
    //   保留 Head 骨点 +0.045 作兜底：模型尚未回填、拿不到头部网格时用它，再夹紧到安全区间。
    let eyeY = 1.42, eyePush = 0;
    const hb = seat.person && seat.person.bones && seat.person.bones.Head;
    if (hb) {
      hb.getWorldPosition(_fpTmpV);
      // ★ 眼高 = 头部网格世界包围盒的 31% 高度处（实测 m005_head 1.80~2.05，眼在 ≈1.88；
      //   头骨骨点 1.855 落在眉骨/耳廓一线，二者互相印证）。
      //   不用 Head 骨点 + 固定 4.5cm：那会得到 1.90，比真实眼位高 5cm 以上，第一人称会
      //   越过自己的双手看牌桌（「看不到自己的手」的根因之一）。
      //   也不用「坐姿全高 × 比例」：全高 1.30 里含大腿厚度与发型，误差可达 10cm。
      //   蒙皮网格的世界坐标必须逐顶点算（geometry.boundingBox 是 bind pose，不可用），
      //   且算之前要刷新整条祖先链（坐姿缩放/落座位移是这一帧刚写进去的）。
      const hm = fpHeadMeshes(seat);
      const hbox = new T.Box3();
      if (hm && hm.length) {
        seat.person.group.updateMatrixWorld(true);
        const hv = new T.Vector3();
        for (let mi = 0; mi < hm.length; mi++) {
          const o = hm[mi];
          const hp = o.geometry && o.geometry.getAttribute('position');
          if (!hp) continue;
          for (let i = 0; i < hp.count; i += 3) { o.getVertexPosition(i, hv); o.localToWorld(hv); hbox.expandByPoint(hv); }
        }
      }
      let hy = _fpTmpV.y + 0.045;
      const hh = hbox.max.y - hbox.min.y;
      if (hh > 0.08) hy = hbox.min.y + hh * FP_EYE_IN_HEAD;
      const topY = (seat.person && seat.person._seatedTopY) || 0;
      if (topY > 0.9 && hy > topY - 0.02) hy = topY - 0.02;
      // 眼高上限随人物增益同步放宽：放大后正常眼位升高，若仍卡死 1.80 会被判为异常、
      //   回退到写死的 1.42 → 第一人称视线掉到胸口。下限 1.05 是「模型未回填」兜底，不动。
      if (hy > 1.05 && hy < 1.80 * PERSON_SIZE_GAIN) eyeY = hy;
      if (fpCamEyeOverride != null) eyeY = fpCamEyeOverride;
      // ★ 视点前移量必须把自己整个头甩在身后（2026-11-23 修「第一人称整屏黑」的最后一环）：
      //   眼位 ≈1.88、视点前移 0.12 时 x≈-2.225，而头部网格 x 范围是 -2.36~-2.14 ——
      //   相机正好落在**自己脑袋内部**，两层头壳法线朝内 → 整屏只剩一块暗棕色贴图
      //   （截图看是「全黑 + 中间一根亮线」，其实就是自己的后脑内壁）。
      //   这里沿朝向算相机相对头部网格前沿的净空，不足 FP_HEAD_CLEAR 就补足。
      // ★ 第十版：头部网格已经被 fpHideHead 隐藏，不再需要「把镜头推出头壳」的净空补偿 ——
      //   那段补偿会把相机死死顶在头部前沿 5cm 处，导致腕部深度只剩 0.10m，
      //   横向 0.24m 的偏移被透视放大成 NDC 2.3，手永远进不了画面（实测）。
      //   只在「头部可见」（第三人称/画中画/未藏头）时才做净空补偿。
      if (!hbox.isEmpty() && !firstPerson) {
        const ax = Math.abs(facing.x) >= Math.abs(facing.z) ? 'x' : 'z';
        const sgn = ax === 'x' ? Math.sign(facing.x) : Math.sign(facing.z);
        const edge = sgn >= 0 ? hbox.max[ax] : hbox.min[ax];      // 头部朝向桌心的前沿
        const fwdEff0 = (fpCamFwdOverride != null) ? fpCamFwdOverride : FP_EYE_FWD_LANDSCAPE;
        const camAt = (ax === 'x' ? wp.x : wp.z) + (fwdEff0 + cue.fwd) * (ax === 'x' ? facing.x : facing.z);
        const ahead = (camAt - edge) * sgn;                        // >0 = 相机在脸前面
        if (ahead < FP_HEAD_CLEAR) eyePush = FP_HEAD_CLEAR - ahead;
      }
    }
    const eye = new T.Vector3(wp.x, eyeY + breath * 0.0045, wp.z)
      // ★ 视点沿「朝桌心」方向的位移（2026-11-23 第十版重新标定，负值 = 后退）：
      //   前九版都把镜头往前推（+0.12 / +0.25），目的是「越过自己的手看牌桌」。
      //   但落座基准修好、手臂真正落到桌面之后，这个前推方向就反了 ——
      //   肩点离镜头只剩 0.16m，手臂在 66° 视锥里横向偏移 0.24m 就被推出画面
      //   （实测腕 NDC ±1.5 ~ ±2.1，永远 on:false）。
      //   正确方向是后退到座椅靠背附近，让「肩 → 肘 → 腕 → 桌面」整链都落在视野内，
      //   这才是 FPS 里「看见自己的手臂伸向桌面」的标准构图。
      .add(facing.clone().multiplyScalar(
        ((fpCamFwdOverride != null) ? fpCamFwdOverride : FP_EYE_FWD_LANDSCAPE) + cue.fwd + eyePush));
    fpCamera.position.copy(eye);
    // 朝向 = 朝桌心的 yaw + 用户偏移的 fpYaw/fpPitch；用球坐标构造视线方向。
    const baseYaw = Math.atan2(facing.x, facing.z);
    const yaw = baseYaw + fpYaw;
    // ★ 持牌低头：手里有牌时，视线自然下移到牌上（真人看牌是低头看手里，不是平视前方）。
    //   holdT 平滑渐入，避免拿牌瞬间镜头猛跳。0.30rad ≈ 17°，正好把牌推到画面下→中。
    const holdLook = (seat.holdT || 0) * 0.30;
    // ★ 持牌时的「低头看牌」必须保留：真人拿到牌一定低头看手里那几张，
    //   否则第一人称会显得「牌浮在桌上没人拿」。holdLook 随 holdT 平滑∈[0,0.30]。
    const lookBase = FP_LOOK_EXTRA + seat.holdT * FP_HOLD_LOOK;
    const pitch = Math.max(-0.92, Math.min(0.62, fpPitch + lookBase + cue.pitch + breath * 0.004));
    const cp = Math.cos(pitch);
    const dir = new T.Vector3(Math.sin(yaw) * cp, Math.sin(pitch), Math.cos(yaw) * cp);
    fpCamera.lookAt(eye.clone().add(dir));
    // 头部微侧倾：lookAt 只决定朝向，绕视线轴的极小 roll 才是"活人"的关键笔触。
    fpCamera.rotateZ(breath * 0.005 + Math.sin(tsec * 0.37) * 0.0015);
    // 画中画相机：座位正前方、与头部齐平，看向「我」的头肩正面特写。
    //   桌面拉近到 1.5m + 抬高注视点到 1.40（头颈），让头肩填满画框、避免天花板/空桌抢画面。
    //   ★ 2026-11-28：手机端画中画缩到约 74×57（用户的「再小 2/3」）后，同样的 1.5m
    //     会让脸只剩十几像素。小尺寸（PIP.w<=100）时推近到 1.22m：垂直视场由 0.92m
    //     收到 0.75m，头肩仍完整入镜、占比提高约 23%。只改取景距离，不动 FOV、不动人物。
    const d = (PIP.w <= 100) ? 1.22 : 1.5;
    pipCamera.position.set(wp.x + facing.x * d, eyeY + 0.02, wp.z + facing.z * d);
    pipCamera.lookAt(wp.x, eyeY - 0.02, wp.z);
  }
  // 第一人称主视图「藏我」：只藏自己的本体（头 / 躯干 / 腿 / 轮廓壳），
  //   保留「手臂 + 手」—— 全场仍然只有每个角色自带的一双手，绝不新增代理手。
  //   ★ 为什么不能只藏头（2026-11-23 多轮实测结论）：
  //     ① 相机必须前移到脸前，否则会钻进自己的头壳里 → 整屏只剩一块暗棕色贴图（「全屏黑」）；
  //     ② 一旦前移，后背/肩膀/头发就顶在画面上半部，「自己的后脑勺糊满画面」；
  //     ③ 只藏「头部网格」也不够：身体网格顶到下巴/领口，仍然入镜。
  //   所以这里与所有第一人称 FPS 一致：本体整体隐藏，只留手臂和手。
  //   Rocketbox 人体的「手臂+手」与躯干是同一个蒙皮网格，无法整网格区分，因此使用
  //   three.js 的材质裁剪面（clippingPlanes）在渲染层把「脖子以下、肩膀以内」切掉，
  //   保留区 = 双肩连线的外侧（两只手臂）+ 画面前方的桌面方向。纯渲染裁剪，不改网格/骨骼。
  // 第一人称藏躯干时，「肩线」相对 UpperArm 骨点下压的量（米）
  const FP_HIDE_SHOULDER_DROP = 0.15;
  // 裁剪半径（米）：只保留「相机周边这个球内」的手臂/手，球外的躯干、后脑、大腿全部裁掉。
  // ★ 2026-11-28 修正（用户反馈「手臂有空缺」）：旧值 0.55（有效半径 ×1.32 = 0.726）大于手腕到相机的
  //   实际距离（双手静止 0.618~0.697，看牌时最近 0.523）—— 手被切进球里，腕部出现缺口、能看到桌面。
  //   7 个角色逐个实测最小腕距：dan(体型最大, scale 1.19) 看牌 0.523 最紧，其余 0.571~0.585。
  //   取 0.37（R=0.488）：小于最紧手腕 0.523（余量 0.035，手完整），大于头中心 0.345~0.368（余量 0.12+，头仍被裁）。
  let fpClipRadius = 0.37;
  const FP_CLIP = {
    head: 0.86,     // 头/发/轮廓壳：世界 y 高于「坐姿全高 × 该比例」直接裁掉
    shoulder: 0.80, // 躯干：肩线以下保留 —— 该比例以上的躯干（胸腔）裁掉
    inner: 0.15,    // 双肩间距的 15% 作为「中线保留带」半宽（防止腋下/胸口漏出一小片）
  };
  // 第一人称「本体分层」：把「我」的三个网格（body/head/opacity）放到 PIP 图层，
  //   fpCamera 只渲染游戏图层（0），pipCamera 同时渲染 0 与 PIP 图层 ——
  //   于是主视图里「我」完全不出现（不切网格、不改材质，手臂和手仍是人物自己的，
  //   没有第二双手），而左下角画中画里本体完整可见。
  const FP_PIP_LAYER = 3;
  function fpSetBodyLayer(seat, toPip) {
    const list = fpBodyMeshes(seat);
    for (let i = 0; i < list.length; i++) {
      if (toPip) { if (list[i]._fpLayer === undefined) list[i]._fpLayer = list[i].layers.mask; list[i].layers.set(FP_PIP_LAYER); }
      else if (list[i]._fpLayer !== undefined) { list[i].layers.mask = list[i]._fpLayer; list[i]._fpLayer = undefined; }
    }
    return list.length;
  }
  // ★ 第一人称「只藏头」（2026-11-23 第十版，最终方案，别再回退到「整组藏我」）：
  //   把「我」的【头部 + 轮廓壳】网格临时设为不可见，躯干、手臂、手全部保留可见。
  //   为什么这是唯一可行的方案 —— 前九版都失败过，原因各不相同，写在这里防止再踩：
  //   ① 整组隐藏 group.visible=false → 手臂和手一起消失；
  //   ② 材质裁剪面按肩线切 → 手臂三角肌处被切断，只剩一截手掌悬空；
  //   ③ 球体裁剪（以相机为心）→ 人坐得离相机只有 0.5m，胸口/头发都在球内，画面糊成一片；
  //   ④ 把 body/head/opacity 三块网格整体放到 PIP 图层（整组藏我）→ 主视图里「我」彻底没了，
  //      相机前方 3cm 就是空场景，看上去是一堆别人的手和桌角怼在镜头前（实测射线命中
  //      m008_body@0.03m，画面全被占满）；
  //   ⑤ 只保留完整本体 → 画面上半部是自己的后脑勺。
  //   正解就是 FPS 游戏的常规做法：藏头，留身体。头部三块网格（head/opacity 及 body 里
  //   属于头的那块）在相机背后或紧贴镜头，藏掉后视野干净；而躯干 + 手臂 + 手全在画面里。
  function fpHeadMeshes(seat) {
    const p = seat && seat.person;
    if (!p || !p.group) return [];
    if (p._fpHeads !== undefined) return p._fpHeads;
    let nMesh = 0;
    p.group.traverse(function (o) { if (o.isMesh && o.geometry) nMesh++; });
    if (nMesh < 2) return [];                 // 模型尚未回填，下次再算
    const out = [];
    p.group.traverse(function (o) {
      if (!o.isMesh || !o.material) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (let i = 0; i < mats.length; i++) {
        const n = (mats[i] && mats[i].name) || '';
        if (/_head$|_opacity$/i.test(n)) { out.push(o); break; }
      }
    });
    p._fpHeads = out;
    return out;
  }
  // on=true：藏头（第一人称主视图）；on=false：恢复（画中画 / 第三人称都要完整本体）
  function fpHideHeadOn(seat) {
    const list = fpHeadMeshes(seat);
    for (let i = 0; i < list.length; i++) if (list[i]._fpHideOrig !== undefined) return true;
    return false;
  }
  function fpHideHead(seat, on) {
    const list = fpHeadMeshes(seat);
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (on) {
        if (o._fpHideOrig === undefined) o._fpHideOrig = o.visible;
        o.visible = false;
      } else if (o._fpHideOrig !== undefined) {
        o.visible = o._fpHideOrig;
        o._fpHideOrig = undefined;
      }
    }
    return list.length;
  }
  function fpBodyMeshes(seat) {
    const p = seat && seat.person;
    if (!p || !p.group) return [];
    if (p._fpBodies && p._fpBodies.length) return p._fpBodies;
    let nMesh = 0;
    p.group.traverse(function (o) { if (o.isMesh && o.geometry) nMesh++; });
    if (nMesh < 2) return [];                 // 模型尚未回填
    const out = [];
    p.group.traverse(function (o) {
      if (!o.isMesh || !o.material) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (let i = 0; i < mats.length; i++) {
        const n = (mats[i] && mats[i].name) || '';
        if (/_body$|_head$|_opacity$/i.test(n)) { out.push(o); break; }
      }
    });
    if (out.length) p._fpBodies = out;
    return out;
  }
  // 裁剪面：以第一人称相机为球心、fpClipRadius 为半径，做一个内接 20 面体 ——
  //   ★ 实际行为（2026-11-28 实测校正，原注释写反了）：three.js 的 clippingPlanes 保留
  //     「法线正侧」即 n·(x-c) > R，也就是【裁掉相机周围球内、保留球外】。
  //     所以球内 = 头/胸这些贴着镜头的部位被藏掉，球外 = 手臂/手被保留。
  //     半径必须落在「大于头中心距离、小于手腕距离」之间，否则要么露头、要么把手切掉。
  //   比「按骨骼位置切平面」稳得多：不需要知道骨骼解剖位置，缩放/落座/动作怎么变都成立。
  const FP_CLIP_PLANE_N = 20;
  const FP_CLIP_NORMALS = (function () {
    const out = [];
    const t = (1 + Math.sqrt(5)) / 2;
    const base = [[0, 1, t], [0, -1, t], [0, 1, -t], [0, -1, -t], [1, t, 0], [-1, t, 0], [1, -t, 0], [-1, -t, 0],
      [t, 0, 1], [-t, 0, 1], [t, 0, -1], [-t, 0, -1]];
    // 正二十面体的 20 个面法线 = 12 个顶点里「相邻三点」的组合；直接用顶点方向近似即可
    //   （保留区略小于球，半径留 1.08 余量，见 fpClipRadius）。
    base.forEach(function (v) {
      const n = new T.Vector3(v[0], v[1], v[2]).normalize();
      out.push(n);
    });
    // 补齐 20 个方向：再加 8 个 ±坐标轴对角线方向，覆盖更均匀
    [[1, 1, 1], [1, 1, -1], [1, -1, 1], [1, -1, -1], [-1, 1, 1], [-1, 1, -1], [-1, -1, 1], [-1, -1, -1]]
      .forEach(function (v) { out.push(new T.Vector3(v[0], v[1], v[2]).normalize()); });
    return out.slice(0, FP_CLIP_PLANE_N);
  })();
  function fpClipPlanes(seat) {
    if (!fpCamera || !(fpClipRadius > 0)) return null;
    if (!seat || !seat.person || !fpBodyMeshes(seat).length) return null;
    const c = fpCamera.position;
    // 半径留 1.32 倍余量：内接 20 面体在「面心方向」的等效半径比标称球小约 24%（cos 角），
    //   不留余量会让实际裁掉的球明显偏小、头顶/后脑漏出来。
    const R = fpClipRadius * 1.32;
    const planes = FP_CLIP_NORMALS.map(function (n) {
      const p = new T.Plane(n.clone(), 0);
      p.constant = -n.dot(c) - R;   // 保留 n·(x-c) > R（球外），裁掉相机周围球内（头/胸）
      return p;
    });
    return { planes: planes, center: [c.x, c.y, c.z], R: R };
  }
  // 打开/关闭「我」的裁剪：三块网格（body / head / opacity 轮廓壳）一律用球体裁剪。
  function fxApplyClip(seat, on) {
    const list = fpBodyMeshes(seat);
    if (!list.length) return 0;
    const cp = on ? fpClipPlanes(seat) : null;
    if (on && !cp) return 0;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (let k = 0; k < mats.length; k++) {
        const m = mats[k];
        if (!m) continue;
        if (!on) {
          if (m._fpClipOn) {
            m.clippingPlanes = m._fpClipOld || null;
            m.clipShadows = m._fpClipShadowOld;
            m._fpClipOn = false;
            m.needsUpdate = true;
          }
          continue;
        }
        if (!m._fpClipOn) { m._fpClipOld = m.clippingPlanes; m._fpClipShadowOld = m.clipShadows; }
        m.clippingPlanes = cp.planes;
        m.clipShadows = true;
        m._fpClipOn = true;
        m.needsUpdate = true;
      }
    }
    return list.length;
  }
  function resizePip() {
    if (!fpCamera || !pipCamera || !renderer) return;
    const size = renderer.getSize(new T.Vector2());
    const canvasEl = renderer.domElement;
    const cv = (typeof document !== 'undefined' && canvasEl && canvasEl.getBoundingClientRect)
      ? canvasEl.getBoundingClientRect() : null;
    // 画中画尺寸与锚点随画布自适应：
    //   手机(<560)：用户要求「再小 2/3、放到左上角房间信息下面」。
    //     上一版是屏宽 56%（390 下 218×141），仍压掉小半个牌桌；现在收到屏宽 19%
    //     （390 下 74×57，正好是原来的 1/3），变成房间号下方的角落回显。
    //     比例同时从 1.55 收到 1.30：框更方一点，人像不至于被挤成一条缝。
    //   桌面(≥560)：保持原 300:196 比例、左下角，完全不动。
    if (size.x < 560) {
      PIP.w = Math.round(Math.max(64, Math.min(86, size.x * 0.19)));
      PIP.h = Math.round(PIP.w / 1.30);
      PIP.margin = 8;
    } else {
      PIP.w = Math.round(Math.max(168, Math.min(300, size.x * 0.30)));
      PIP.h = Math.round(PIP.w * 196 / 300);
      PIP.margin = 16;
    }
    // ★ 手机端改左上角锚点：贴住「房间 XXXX」信息条(.room-tag)底边，间距 6px。
    //   不写死像素 —— 手机断点下 room-tag 的 top/padding 会变（4px / 3px 8px），
    //   写死值在不同机型、有/无安全区时会飘。top 非 null 即代表「用左上角定位」。
    PIP.top = null;
    if (size.x < 560 && cv) {
      const tag = (typeof document !== 'undefined' && document.querySelector)
        ? document.querySelector('.room-tag') : null;
      let top = PIP.margin + 26;                       // 兜底：拿不到 room-tag 时落在 8+26=34
      if (tag && tag.getBoundingClientRect) {
        const rel = tag.getBoundingClientRect().bottom - cv.top;
        if (rel > 0 && rel < cv.height * 0.5) top = Math.round(rel + 6);
      }
      PIP.top = top;
    }
    // ★ 画中画底边动态让位（仅左下角定位时生效）：
    //   ① 让开画面最下方的「本玩家信息条」(.my-area)，不与其重叠（平板 1024/900 下
    //      300×196 的画中画同样会压到信息条）；
    //   ② 表情面板展开时，画中画整体上移到面板顶部之上。
    //   两者都按 canvas 内的相对坐标计算，保证 WebGL scissor 与 CSS 金框始终对齐。
    //   手机端画中画已在左上角，与底部信息条/表情抽屉天然不相交，跳过这段。
    PIP.bottom = PIP.margin;
    if (PIP.top == null && cv) {
      const need = (topDocY) => {
        if (topDocY == null) return 0;
        const rel = topDocY - cv.top;                     // 目标顶边在 canvas 内的 y
        if (!(rel > 0) || rel >= cv.height) return 0;     // 目标在画布外（如桌面端内嵌面板）则忽略
        return Math.round(cv.height - rel + 6);           // 画中画底边要抬到该顶边之上
      };
      let bottomPx = PIP.bottom;
      const myArea = document.getElementById('myArea');
      if (myArea && myArea.offsetHeight > 0) {
        const ar = myArea.getBoundingClientRect();
        // 只在画中画与信息条水平方向确有交叠时才上移，避免无谓挪动。
        // 画中画左边界在 viewport 中的位置 = canvas 左边 + margin（与 CSS 的 left 一致）。
        const pipLv = cv.left + PIP.margin;
        const pipRv = pipLv + PIP.w;
        if (pipRv > ar.left && pipLv < ar.right) bottomPx = Math.max(bottomPx, need(ar.top));
      }
      const panel = document.getElementById('emotePanel');
      if (panel && !panel.classList.contains('hidden') && panel.offsetHeight > 0) {
        bottomPx = Math.max(bottomPx, need(panel.getBoundingClientRect().top));
      }
      // 抬得太高会顶出牌桌：留出 8px 余量后若仍超出，压缩画中画高度
      const maxBottom = Math.max(PIP.margin, cv.height - PIP.h - 8);
      if (bottomPx > maxBottom) {
        PIP.h = Math.max(90, cv.height - bottomPx - 8);
        bottomPx = Math.max(PIP.margin, cv.height - PIP.h - 8);
      }
      PIP.bottom = bottomPx;
    }
    fpCamera.aspect = size.x / Math.max(1, size.y);
    fpCamera.updateProjectionMatrix();
    pipCamera.aspect = PIP.w / PIP.h;
    pipCamera.updateProjectionMatrix();
    // 同步 CSS 边框，保证装饰框与 WebGL scissor 矩形精确对齐
    const frame = (typeof document !== 'undefined') ? document.getElementById('pipFrame') : null;
    if (frame) {
      frame.style.width = PIP.w + 'px';
      frame.style.height = PIP.h + 'px';
      frame.style.left = PIP.margin + 'px';
      if (PIP.top != null) {
        frame.style.top = PIP.top + 'px';
        frame.style.bottom = '';
      } else {
        frame.style.top = '';
        frame.style.bottom = (PIP.bottom != null ? PIP.bottom : PIP.margin) + 'px';
      }
    }
  }
  // ★ 本人视角镜头显隐：随动作/表情面板开关。面板打开→带出镜头；关闭→镜头与金框一起消失。
  //   金框用 hidden class（与 app.js 视角切换同一套机制），WebGL scissor 由 pipReveal 控制。
  function setPipReveal(on) {
    pipReveal = !!on;
    if (pipReveal) resizePip();   // 带出前先按当前面板占有情况重排位置（让位逻辑）
    const frame = (typeof document !== 'undefined') ? document.getElementById('pipFrame') : null;
    if (frame) frame.classList.toggle('hidden', !pipReveal || !firstPerson);
    return pipReveal;
  }
  function updateLabels() {
    if (!camera || !renderer) return;
    const w = renderer.domElement.clientWidth, h = renderer.domElement.clientHeight;
    // ★ 名牌绑定人物 + 跟随当前视角：用当前主视图相机投影（第一人称=fpCamera），
    //   锚点取人物头部骨骼真实世界位置的上方，坐/站/跳舞都贴在对应人物头顶。
    const projCam = (firstPerson && fpCamera) ? fpCamera : camera;
    const me = mySeat();
    function place(seat) {
      if (!seat || !seat.label) return;
      // 第一人称下隐藏「我」自己的名牌（身体已隐藏，避免名字悬在视线前挡牌）
      if (firstPerson && seat === me) { seat.label.style.display = 'none'; return; }
      const v = new T.Vector3();
      const head = (seat.person && seat.person.bones && seat.person.bones.Head);
      if (head && seat.person.group) {
        head.getWorldPosition(v);                   // 已是世界坐标
        v.y += 0.20 * (seat.person._scale || 1);    // 头顶上方一点
      } else {
        v.set(0, 1.72, 0.62); seat.group.localToWorld(v);   // 回退：固定锚点
      }
      v.project(projCam);
      const off = (v.z > 1 || !seat.group.visible);
      seat.label.style.display = off ? 'none' : 'block';
      // ★ 夹紧到画布内：投影坐标在相机视野边缘外会超出画布（手机 390px 宽时实测
      //   樊哥 x=702、荷官 x=-359，名牌直接飞出屏幕完全看不见）。
      //   这里把锚点限制在「画布内 + 半个名牌宽度」的范围，名牌始终贴着人物一侧可见。
      let nx = (v.x * 0.5 + 0.5) * w;
      let ny = (-v.y * 0.5 + 0.5) * h;
      const lw = seat.labelW || 96;    // 尺寸由 render() 缓存，避免每帧 reflow
      const lh = seat.labelH || 20;
      const padX = Math.min(lw * 0.5 + 4, w * 0.5);   // 极窄屏时收紧，避免两侧互相顶住
      nx = Math.max(padX, Math.min(w - padX, nx));
      ny = Math.max(lh * 0.5 + 2, Math.min(h - lh * 0.5 - 2, ny));
      seat.label.style.left = nx + 'px';
      seat.label.style.top = ny + 'px';
      if (seat.bubble) {
        const tn = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        const on = !!seat.bubbleUntil && tn < seat.bubbleUntil && !off;
        seat.bubble.style.display = on ? 'block' : 'none';
        if (on) {
          seat.bubble.style.left = nx + 'px';
          seat.bubble.style.top = Math.max(16, ny - 30) + 'px';
        }
      }
    }
    seats.forEach(place); place(dealerSeat);
  }
  // ---- 性能探针（2026-12-05）----
  // 目的：把「高清」「高帧数」变成可测量数字，而不是靠肉眼说"感觉顺畅了"。
  // 记录最近 N 帧的帧间隔与每帧 JS 耗时（不含 GPU 等待），供 Scene3D.perf() 输出。
  const PERF_N = 120;
  const _frameDt = new Float32Array(PERF_N);
  const _frameJs = new Float32Array(PERF_N);
  let _perfIdx = 0, _perfCount = 0, _lastFrameT = 0;
  let _adaptPR = null;          // 自适应分辨率当前倍率（null = 未启用/未初始化）
  let _adaptCool = 0;           // 降级冷却帧计数，避免抖动
  function _perfPush(dt, jsMs) {
    _frameDt[_perfIdx] = dt; _frameJs[_perfIdx] = jsMs;
    _perfIdx = (_perfIdx + 1) % PERF_N;
    if (_perfCount < PERF_N) _perfCount++;
  }
  function _percentile(arr, n, p) {
    if (!n) return 0;
    const tmp = [];
    for (let i = 0; i < n; i++) tmp.push(arr[i]);
    tmp.sort(function (a, b) { return a - b; });
    return tmp[Math.min(n - 1, Math.max(0, Math.round((n - 1) * p)))];
  }
  // ---- 帧率优化：静态网格合批（2026-12-05）----
  // 实测构成：826 个 mesh / 791 个独立几何体 / drawCall 575。每个座位 57~68 个 mesh，其中
  // 筹码塔 12 枚 × 3 mesh = 36、椅子 14 个 —— 这类「建好就再也不动」的小物件各自占一次
  // drawCall（阴影 pass 再来一次），是这类场景最典型的性能浪费。
  // 这里提供通用合批：把某个 root 下所有静态 Mesh 按「材质 + 投影/受影标志」分组，
  // 烘焙各自的 matrixWorld 后合并成一个几何体，原 mesh 从场景里摘掉。
  //   · 跳过的：SkinnedMesh / InstancedMesh / 数组材质 / visible=false /
  //     userData.noMerge（含祖先链）—— 这些要么不能烘焙，要么后续还要单独操作。
  //   · 语义保持：castShadow / receiveShadow / renderOrder / 材质引用都不变。
  //   · 只在「构建完成后不再逐帧操作」的组上调用（筹码塔、椅子内部、房间与桌子）。
  function mergeStaticMeshes(root) {
    if (!root || !root.children) return 0;
    root.updateMatrixWorld(true);
    const inv = new T.Matrix4().copy(root.matrixWorld).invert();
    const groups = new Map();
    const drop = [];
    const bad = function (o) {
      for (let n = o; n && n !== root.parent; n = n.parent) if (n.userData && n.userData.noMerge) return true;
      return false;
    };
    root.traverse(function (o) {
      if (!o.isMesh || o.isSkinnedMesh || o.isInstancedMesh) return;
      if (!o.visible || bad(o)) return;
      if (Array.isArray(o.material) || !o.material) return;
      const g = o.geometry;
      if (!g || !g.attributes || !g.attributes.position) return;
      // ★ 按「材质签名」而不是 uuid 分组：std() 每调用一次就新建一个材质实例，
      //   椅子里 4 条同色缝线、5 颗同色扣钉各自一个材质 —— 只按 uuid 分组一个都合并不了。
      //   签名覆盖所有会影响着色结果的属性；带 userData.texSwap（后续会被 applyImageMap
      //   热替换贴图）的材质不参与合并，避免替换只落到其中一个实例上。
      const mt = o.material;
      if (mt.userData && mt.userData.texSwap) return;
      const key = [mt.type, mt.color ? mt.color.getHexString() : '', mt.roughness, mt.metalness,
        mt.map ? mt.map.uuid : '', mt.transparent ? 1 : 0, mt.opacity, mt.side,
        mt.emissive ? mt.emissive.getHexString() : '', mt.emissiveIntensity,
        mt.depthWrite ? 1 : 0, mt.alphaTest, mt.vertexColors ? 1 : 0,
        mt.roughnessMap ? mt.roughnessMap.uuid : '', mt.normalMap ? mt.normalMap.uuid : '',
        mt.metalnessMap ? mt.metalnessMap.uuid : '', mt.aoMap ? mt.aoMap.uuid : '',
        mt.envMapIntensity, mt.flatShading ? 1 : 0, mt.blending, mt.alphaMap ? mt.alphaMap.uuid : ''].join(',') +
        '|' + (o.castShadow ? 1 : 0) + (o.receiveShadow ? 1 : 0) + '|' + (o.renderOrder || 0);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(o);
    });
    const m = new T.Matrix4();
    groups.forEach(function (list) {
      if (list.length < 2) return;
      let vCount = 0, iCount = 0;
      list.forEach(function (o) {
        const g = o.geometry;
        vCount += g.attributes.position.count;
        iCount += g.index ? g.index.count : g.attributes.position.count;
      });
      const pos = new Float32Array(vCount * 3), nor = new Float32Array(vCount * 3), uv = new Float32Array(vCount * 2);
      const idx = vCount > 65535 ? new Uint32Array(iCount) : new Uint16Array(iCount);
      let vo = 0, io = 0;
      list.forEach(function (o) {
        const g = o.geometry, pa = g.attributes.position;
        m.multiplyMatrices(inv, o.matrixWorld);
        const na = g.attributes.normal, ua = g.attributes.uv;
        const e = m.elements;
        const sx = Math.hypot(e[0], e[1], e[2]), sy = Math.hypot(e[4], e[5], e[6]), sz = Math.hypot(e[8], e[9], e[10]);
        for (let i = 0; i < pa.count; i++) {
          const x = pa.getX(i), y = pa.getY(i), z = pa.getZ(i);
          const o3 = (vo + i) * 3;
          pos[o3] = e[0] * x + e[4] * y + e[8] * z + e[12];
          pos[o3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
          pos[o3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
          if (na) {
            const nx = na.getX(i), ny = na.getY(i), nz = na.getZ(i);
            let rx = (e[0] * nx + e[4] * ny + e[8] * nz) / sx,
                ry = (e[1] * nx + e[5] * ny + e[9] * nz) / sy,
                rz = (e[2] * nx + e[6] * ny + e[10] * nz) / sz;
            const l = Math.hypot(rx, ry, rz) || 1;
            nor[o3] = rx / l; nor[o3 + 1] = ry / l; nor[o3 + 2] = rz / l;
          } else { nor[o3 + 1] = 1; }
          if (ua) { uv[(vo + i) * 2] = ua.getX(i); uv[(vo + i) * 2 + 1] = ua.getY(i); }
        }
        if (g.index) {
          const ia = g.index;
          for (let i = 0; i < ia.count; i++) idx[io + i] = ia.getX(i) + vo;
          io += ia.count;
        } else {
          for (let i = 0; i < pa.count; i++) idx[io + i] = vo + i;
          io += pa.count;
        }
        vo += pa.count;
        drop.push(o);
      });
      const ng = new T.BufferGeometry();
      ng.setAttribute('position', new T.BufferAttribute(pos, 3));
      ng.setAttribute('normal', new T.BufferAttribute(nor, 3));
      ng.setAttribute('uv', new T.BufferAttribute(uv, 2));
      ng.setIndex(new T.BufferAttribute(idx, 1));
      ng.computeBoundingSphere(); ng.computeBoundingBox();
      const first = list[0];
      const merged = new T.Mesh(ng, first.material);
      merged.castShadow = first.castShadow; merged.receiveShadow = first.receiveShadow;
      merged.renderOrder = first.renderOrder || 0;
      merged.name = 'merged:' + (first.name || first.material.name || 'mesh');
      merged.userData.mergedFrom = list.length;
      root.add(merged);
    });
    drop.forEach(function (o) { if (o.parent) o.parent.remove(o); });
    return drop.length;
  }

  // ---- 帧率优化：削减阴影 pass（2026-12-05）----
  // 实测场景 985 个 mesh 里有 830 个 castShadow=true，而 drawCall 约一半来自阴影 pass：
  // 主视图画一遍 + 阴影贴图画一遍。其中绝大多数是筹码、卡牌、杯托、墙面装饰这类小物件，
  // 它们在灯光方向上的投影要么完全被桌面挡住、要么只有 1~2 像素，对画面几乎没有贡献。
  // 按「包围球半径 × 缩放」判定：小物件不再投影，角色（SkinnedMesh）与桌椅始终保留。
  const SHADOW_MIN_RADIUS = 0.20;      // 半径小于 20cm 的物体不投影（约等于一副筹码大小）
  function trimShadowCasters() {
    if (!scene) return 0;
    let off = 0;
    scene.traverse(function (o) {
      if (!o.isMesh || !o.castShadow) return;
      if (o.isSkinnedMesh) return;                       // 人物一定投影（他们的影子最有说服力）
      const g = o.geometry;
      if (!g) return;
      if (!g.boundingSphere) { try { g.computeBoundingSphere(); } catch (e) { return; } }
      const r = g.boundingSphere ? g.boundingSphere.radius : 0;
      const s = Math.max(Math.abs(o.scale.x), Math.abs(o.scale.y), Math.abs(o.scale.z)) || 1;
      if (r * s < SHADOW_MIN_RADIUS) { o.castShadow = false; off++; }
    });
    return off;
  }

  // 阴影贴图隔帧更新：830 个投影体的 shadow pass 是纯浪费，但角色的影子会随动作变化，
  // 完全不更新会看到"影子不动"。折中为每 2 帧刷新一次 —— 30Hz 的阴影更新肉眼无感，
  // 阴影 pass 开销直接砍半。人物动作的主要轮廓仍由主视图保证。
  let _shadowFrame = 0;
  const SHADOW_UPDATE_EVERY = 2;
  function updateShadowSchedule() {
    if (!renderer || !renderer.shadowMap) return;
    const on = (++_shadowFrame % SHADOW_UPDATE_EVERY) === 0;
    renderer.shadowMap.needsUpdate = on;
  }


  // drawCall 是这类场景最主要的性能瓶颈（每个 mesh × 每个材质 = 一次 drawCall，
  // 阴影 pass 还会再来一遍）。所以优化帧率必须先把「谁占了多少个 mesh」量出来。
  function sceneStats() {
    if (!scene) return null;
    let meshes = 0, casters = 0, instanced = 0, skinned = 0, shadowReceivers = 0;
    const geoUse = new Map();
    const matSet = new Set();
    const cat = {};
    scene.traverse(function (o) {
      if (!(o.isMesh || o.isPoints || o.isLine)) return;
      meshes++;
      if (o.castShadow) casters++;
      if (o.receiveShadow) shadowReceivers++;
      if (o.isInstancedMesh) instanced++;
      if (o.isSkinnedMesh) skinned++;
      if (o.geometry) geoUse.set(o.geometry.uuid, (geoUse.get(o.geometry.uuid) || 0) + 1);
      if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(function (m) { matSet.add(m.uuid); });
      // 粗略归类：按名字前缀 / 父级名字判断这批 mesh 属于谁
      let key = o.name || (o.parent && o.parent.name) || '(anonymous)';
      key = key.replace(/_\d+$/, '').replace(/#\d+/, '');
      cat[key] = (cat[key] || 0) + 1;
    });
    const topCats = Object.keys(cat).map(function (k) { return { name: k, n: cat[k] }; })
      .sort(function (a, b) { return b.n - a.n; }).slice(0, 14);
    const geoCounts = Array.from(geoUse.values()).sort(function (a, b) { return b - a; });
    return {
      meshes, casters, shadowReceivers, instanced, skinned,
      uniqueGeometries: geoUse.size,
      uniqueMaterials: matSet.size,
      // 复用次数最高的几个几何体：数值大说明同一几何被复制成很多独立 mesh（可合并/实例化）
      topGeoReuse: geoCounts.slice(0, 8),
      topCategories: topCats,
    };
  }

  function perf() {    const n = _perfCount;
    let sumDt = 0, sumJs = 0;
    for (let i = 0; i < n; i++) { sumDt += _frameDt[i]; sumJs += _frameJs[i]; }
    const avgDt = n ? sumDt / n : 0;
    const info = renderer && renderer.info;
    return {
      fps: avgDt > 0 ? +(1000 / avgDt).toFixed(1) : 0,
      // 1% low 更能反映卡顿感：取最慢的 1% 帧换算
      fpsLow1: n > 8 ? +(1000 / _percentile(_frameDt, n, 0.99)).toFixed(1) : 0,
      frameMsAvg: +avgDt.toFixed(2),
      frameMsP95: +_percentile(_frameDt, n, 0.95).toFixed(2),
      jsMsAvg: n ? +(sumJs / n).toFixed(2) : 0,
      samples: n,
      pixelRatio: renderer && renderer.getPixelRatio ? +renderer.getPixelRatio().toFixed(2) : 0,
      canvasPx: canvas ? (canvas.width + 'x' + canvas.height) : '',
      drawCalls: info ? info.render.calls : 0,
      triangles: info ? info.render.triangles : 0,
      lines: info ? info.render.lines : 0,
      programs: info ? info.programs.length : 0,
      geometries: info ? info.memory.geometries : 0,
      textures: info ? info.memory.textures : 0,
    };
  }
  function tick(now) {
    raf = requestAnimationFrame(tick);
    // ★ 上下文丢失 / 页面切后台：跳过这一帧的全部逻辑与渲染。
    //   保持 rAF 空转（不 cancel），恢复时无需重新拉起循环；空转开销可忽略。
    if (contextLost || pageHidden) { _lastFrameT = now; return; }
    const _tJs = (typeof performance !== 'undefined' && performance.now) ? performance.now() : now;
    const _dt = _lastFrameT ? (now - _lastFrameT) : 0;
    _lastFrameT = now;
    updateShadowSchedule();
    seats.forEach(function (s) { applyAction(s, now); });
    if (dealerSeat) applyAction(dealerSeat, now);
    // 大幅挥臂动作：手直接贴腕骨、连杆隐藏，跟着骨骼一起挥舞，不再飞在半空
    seats.forEach(function (s) {
      const bigArm = dancing.has(s.pid) || !!BIG_ARM_KINDS[s.actionKind] ||
        (frozenAction && frozenAction.pid === s.pid && !!BIG_ARM_KINDS[frozenAction.kind]);
      syncArmsToRig(s, bigArm);
    });
    if (dealerSeat) {
      syncArmsToRig(dealerSeat, dancing.has('__dealer__') || !!BIG_ARM_KINDS[dealerSeat.actionKind]);
    }
    updateFlyers(now);
    updateDeskFx(now);
    updateDealCards(now);
    // 玩家宠物（商城购买后召唤上桌）：内部自带限频，这里每帧调用即可
    if (window.Pets3D) window.Pets3D.update(now);
    updateLabels();
    if (renderer && scene && camera) {
      if (firstPerson && fpCamera && pipCamera) {
        updateFirstPersonCameras();
        // ★ 第一人称「只藏头」（2026-11-23 第十版，最终方案）：
        //   FPS 的常规做法 —— 藏掉自己的头（head + 轮廓壳两块网格），躯干、手臂、手全部保留。
        //   前九版失败方案已在 fpHideHead 的注释里逐条记明，这里不再重复，改动前必看。
        //   必须在 updateFirstPersonCameras() 之后：相机位姿定了才知道头会不会挡镜头。
        const me = mySeat();
        fpHideHead(me, true);
        renderer.localClippingEnabled = false;
        renderer.setScissorTest(false);
        const size = renderer.getSize(new T.Vector2());
        renderer.setViewport(0, 0, size.x, size.y);
        // ★ 自动清屏会抹掉画中画（见上），主视图必须显式清一次颜色+深度。
        renderer.autoClear = false;
        renderer.setClearColor(0x0b0e1c, 1);
        renderer.clear(true, true, true);
        renderer.render(scene, fpCamera);
        // ★ 本人视角镜头：仅在表情面板打开（pipReveal=true）时随动带出。
        //   关闭时主视图已渲染完整、这里直接跳过 scissor，镜头区域由主视图的牌桌画面自然填满，
        //   不留黑洞。金框显隐由 applyPipReveal() 同步。
        if (pipReveal) {
          // 把头恢复，pipCamera 才拍得到本人完整头肩特写。
          fpHideHead(me, false);
          const px = PIP.margin;
          // WebGL 视口原点在左下角：左上角锚点的 top 需换算成 bottom。
          // 手机端画中画在左上（PIP.top 非 null），桌面端仍在左下（PIP.bottom）。
          const py = (PIP.top != null)
            ? Math.round(size.y - PIP.top - PIP.h)
            : (PIP.bottom != null ? PIP.bottom : PIP.margin);
          renderer.setScissor(px, py, PIP.w, PIP.h);
          renderer.setViewport(px, py, PIP.w, PIP.h);
          renderer.setScissorTest(true);
          renderer.clearDepth();
          renderer.render(scene, pipCamera);
          fpHideHead(me, true);
        }
        renderer.setScissorTest(false);
        renderer.setViewport(0, 0, size.x, size.y);
        renderer.autoClear = true;
      } else {
        // 第三人称：把头恢复，全景里「我」才是完整的。
        fpHideHead(mySeat(), false);
        renderer.render(scene, camera);
      }
    }
    // 记录本帧耗时（JS 侧，不含 GPU 等待）并驱动自适应分辨率
    const _tEnd = (typeof performance !== 'undefined' && performance.now) ? performance.now() : now;
    _perfPush(_dt, _tEnd - _tJs);
    adaptResolution(_dt);
    // 周期性统一纹理质量：角色贴图是异步加载的，晚于 init 到位，
    // 每 90 帧扫一次即可覆盖到（WeakSet 保证已处理的纹理不会重复赋值）。
    if ((++_texScanTick % 90) === 1) { upgradeTextureQuality(); trimShadowCasters(); }
  }

  // ★ 2026-11-29 手机端清晰度：设备类型只判定一次并锁定，避免旋转屏幕/开合键盘时
  //   宽度变化导致清晰度档位来回跳变。触屏设备或窄屏即视为移动端。
  let _mobileDevice = false;
  function detectMobile() {
    if (typeof window === 'undefined') return false;
    let touch = false;
    try { touch = (navigator.maxTouchPoints || 0) > 0 ||
      (window.matchMedia && window.matchMedia('(pointer: coarse)').matches); } catch (e) {}
    const narrow = (window.innerWidth || 9999) < 560;
    return !!(touch || narrow);
  }
  // 像素比策略（2026-12-05 重做：手机端帧数低 + 卡退）：
  //   ★ 根因：上一版手机竖屏走满设备 DPR 2~3x —— 1080×2400 的手机渲染缓冲达
  //     3240×7200 ≈ 23M 像素，再叠 MSAA 4x（显存 ×4），中低端 GPU 直接被打爆：
  //     掉帧 + 显存不足触发系统回收 WebGL 上下文 → 页面黑屏卡退。
  //   ★ 现在：手机端封顶 2x（宁可略糊也要保住帧率和稳定，糊的问题用「纹理各向异性 +
  //     牌面独立高清贴图」解决，不再靠堆渲染缓冲）。真机实测 2x 已足够清晰，
  //     因为手机屏幕物理像素密度本就高，1 CSS px = 2~3 物理 px，2x 缓冲放大后肉眼几乎无差。
  //   桌面 / 平板 / 手机横屏：1.5~2.5 倍超采样（详见函数内注释）。
  function computePixelRatio() {
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    // 判定按【屏幕方向】而不是 _mobileDevice（触屏/窄屏）：平板与手机横屏都算桌面档，
    // 只有真正竖着的手机才吃移动端档 —— 横屏手机屏幕宽 >760px，本就该走桌面档。
    // ★ 双信号判定：innerWidth（有 viewport meta 时准）+ screen.width（物理屏宽，
    //   页面被缩放 / 缺 viewport meta 时 innerWidth 会虚高到 980，但 screen.width 仍是 390）。
    //   任一为窄屏竖屏即按手机档处理，避免误判成桌面档而吃满 DPR 导致卡退。
    const mw = (typeof window !== 'undefined') ? window.innerWidth : 9999;
    const mh = (typeof window !== 'undefined') ? window.innerHeight : 9999;
    const sw = (typeof window !== 'undefined' && window.screen) ? window.screen.width : 9999;
    const sh = (typeof window !== 'undefined' && window.screen) ? window.screen.height : 9999;
    const mobilePortrait = (mw <= 760 && mh > mw) || (sw <= 760 && sh > sw);
    if (mobilePortrait) {
      // ★ 手机竖屏封顶 2x（原来 min(3, max(2, dpr))）：DPR3 手机上缓冲从 13M 降到 5.9M 像素
      //   （-55%），显存与填充压力大幅下降，直接改善帧率与「卡退」。
      return Math.min(2, Math.max(1.25, dpr));
    }
    // 桌面 / 平板 / 手机横屏：1.5 倍超采样起步，上限 2.5 倍。
    // 超采样的代价由 adaptResolution 兜底——掉帧会自动往回收。
    return Math.min(2.5, Math.max(1.5, dpr * 1.5));
  }

  // ---- 纹理质量统一（2026-12-05）----
  // 场景里的纹理是分批创建的（桌布、牌面、环境全景、8 个角色的贴图各自有各的过滤设置），
  // 之前的各向异性上限散落在 4 / 8 / 16 三种值上，斜视桌布和牌背时会糊成一片。
  // 这里统一拉到设备上限：各向异性过滤的代价几乎为零，但斜视角清晰度提升非常明显。
  // 用 WeakSet 记住已处理过的纹理，避免重复 traverse 时反复赋值触发上传。
  const _texDone = (typeof WeakSet !== 'undefined') ? new WeakSet() : null;
  let _texScanTick = 0;
  function upgradeTextureQuality() {
    if (!scene || !T) return;
    const maxAniso = (renderer && renderer.capabilities && renderer.capabilities.getMaxAnisotropy)
      ? Math.min(16, renderer.capabilities.getMaxAnisotropy()) : 8;
    const KEYS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap', 'bumpMap'];
    scene.traverse(function (o) {
      const mat = o.material;
      if (!mat) return;
      const mats = Array.isArray(mat) ? mat : [mat];
      for (let i = 0; i < mats.length; i++) {
        const m = mats[i];
        if (!m) continue;
        for (let k = 0; k < KEYS.length; k++) {
          const t = m[KEYS[k]];
          if (!t || !t.isTexture) continue;
          if (_texDone && _texDone.has(t)) continue;
          if (_texDone) _texDone.add(t);
          if (t.anisotropy !== maxAniso) t.anisotropy = maxAniso;
          // 有 mipmap 才走三线性，远处的牌面/桌布才不会闪成噪点
          if (t.generateMipmaps !== false && t.minFilter !== T.LinearMipmapLinearFilter) {
            t.minFilter = T.LinearMipmapLinearFilter;
            t.needsUpdate = true;
          }
        }
      }
    });
  }

  // ---- 自适应分辨率（2026-12-05）----
  // 「高清」和「高帧数」在低端机上是矛盾的：固定拉高 pixelRatio 会让集显/移动端掉到 30fps。
  // 做法：以 computePixelRatio() 为基准，按实测帧间隔在 [0.65×, 1.0×] 之间浮动——
  //   · 连续 45 帧平均帧间隔 > 22ms（<45fps）→ 降一档（×0.9），改善卡顿
  //   · 连续 180 帧平均帧间隔 < 15ms（>66fps）→ 升一档（×1.05），把余量还给清晰度
  //   · 降级后 90 帧冷却，避免在临界点来回抖（画面忽清忽糊比一直略糊更难受）
  // 上下限不对称（降得快、升得慢）是刻意为之：卡顿的体感损失远大于画质。
  let _adaptBase = 0;
  let _adaptEnabled = true;
  let _adaptSlowRun = 0, _adaptFastRun = 0;
  // ★ 手机端自适应更激进（2026-12-05）：手机 GPU 余量小，掉帧后必须快速降到安全档，
  //   否则持续高负载 → 发热降频 → 更卡 → 系统杀进程（「卡退出去」）。
  //   手机：连续 12 帧慢就降档（约 0.4s @30fps），一次降 20%，下限 0.5×；冷却 30 帧。
  //   桌面：维持原来的 45 帧 / 10% / 0.65× / 90 帧冷却（画质优先，不易卡顿）。
  function adaptResolution(dt) {
    if (!_adaptEnabled || !renderer || !dt || dt > 200) return;   // 切后台/断点回跳不计入
    if (!_adaptBase) _adaptBase = computePixelRatio();
    if (_adaptPR == null) _adaptPR = 1;
    if (_adaptCool > 0) { _adaptCool--; return; }
    const mobile = !!_mobileDevice;
    const slowLimit = mobile ? 12 : 45;
    const fastLimit = mobile ? 120 : 180;
    const floor = mobile ? 0.5 : 0.65;
    const stepDown = mobile ? 0.8 : 0.9;
    const coolDown = mobile ? 30 : 90;
    if (dt > 22) { _adaptSlowRun++; _adaptFastRun = 0; }
    else if (dt < 15) { _adaptFastRun++; _adaptSlowRun = 0; }
    else { _adaptSlowRun = 0; _adaptFastRun = 0; }
    if (_adaptSlowRun >= slowLimit && _adaptPR > floor) {
      _adaptPR = Math.max(floor, _adaptPR * stepDown);
      _adaptSlowRun = 0; _adaptCool = coolDown;
      applyAdaptivePixelRatio();
    } else if (_adaptFastRun >= fastLimit && _adaptPR < 1) {
      _adaptPR = Math.min(1, _adaptPR * 1.05);
      _adaptFastRun = 0; _adaptCool = mobile ? 60 : 120;
      applyAdaptivePixelRatio();
    }
  }
  function applyAdaptivePixelRatio() {
    if (!renderer) return;
    const base = _adaptBase || computePixelRatio();
    const floor = _mobileDevice ? 0.5 : 0.65;
    const pr = Math.max(floor, base * (_adaptPR == null ? 1 : _adaptPR));
    if (Math.abs(renderer.getPixelRatio() - pr) > 0.01) {
      renderer.setPixelRatio(pr);
      const w = canvas.clientWidth || window.innerWidth, h = canvas.clientHeight || window.innerHeight;
      renderer.setSize(w, h, false);
    }
  }

  function init() {
    canvas = document.getElementById('scene3d');
    labelsRoot = document.getElementById('seatLabels');
    // ★ 前置条件不满足时不再静默 return false（2026-12-07）：调用方会把「被跳过」当成
    //   「初始化完成」，结果是牌桌永远空白且毫无线索。这里明确打出缺的是哪一项。
    if (!T || !CP || !canvas || !canWebGL()) {
      const miss = [];
      if (!T) miss.push('THREE');
      if (!CP) miss.push('CharacterProvider');
      if (!canvas) miss.push('#scene3d');
      if (!canWebGL()) miss.push('WebGL');
      console.error('[3D] 初始化前置条件缺失: ' + miss.join(', '));
      return false;
    }
    try {
      _mobileDevice = detectMobile();
      // ★ 手机端关 MSAA（antialias）：MSAA 4x 会让渲染缓冲的显存 ×4，是手机 OOM
      //   → WebGL 上下文被回收 → 卡退的主要推手。手机 DPR 已经 ≥2，本身就有超采样
      //   抗锯齿效果，再叠 MSAA 收益极小；桌面保留 antialias 保证画质。
      //   powerPreference:high-performance 让双显卡设备优先独显，避免集显掉帧。
      const iw = (typeof window !== 'undefined') ? window.innerWidth : 9999;
      const ih = (typeof window !== 'undefined') ? window.innerHeight : 9999;
      const scw = (typeof window !== 'undefined' && window.screen) ? window.screen.width : 9999;
      const sch = (typeof window !== 'undefined' && window.screen) ? window.screen.height : 9999;
      const isMobilePortrait = (iw <= 760 && ih > iw) || (scw <= 760 && sch > scw);
      renderer = new T.WebGLRenderer({
        canvas: canvas, antialias: !isMobilePortrait, alpha: false,
        powerPreference: 'high-performance',
      });
      renderer.setPixelRatio(computePixelRatio());
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = T.PCFSoftShadowMap;
      // 阴影改为手动调度（见 updateShadowSchedule）：autoUpdate 每帧重算 800+ 个投影体太浪费
      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate = true;
      renderer.outputColorSpace = T.SRGBColorSpace;      // Linear 工作流 + sRGB 输出
      renderer.toneMapping = T.ACESFilmicToneMapping;    // ACES 色调映射
      renderer.toneMappingExposure = 0.98;               // 指令4-2：整体降一档，面部亮度不高于桌面、融入暗绿牌室
      scene = new T.Scene();
      scene.background = new T.Color(0x0b0e1c);          // 指令6 · §3/§4：背景比桌面暗、偏冷蓝紫，不抢主体
      scene.fog = new T.Fog(0x0b0e1c, 13, 30);          // 指令6 · §3：景深——桌+人(~8)清晰，环厅霓虹/老虎机在 13~30 渐隐虚化、暗部不死黑
      camera = new T.PerspectiveCamera(37, 1, 0.1, 100);  // 指令4-3：垂直 FOV 收到 37°（约 40–50mm 等效焦段，构图紧凑）
      // 穿帮由第一人称「藏我」（见 fxApplyClip）解决，near 保持 0.05 不裁前臂近端。
      // ★ near 第一人称专用值 = 0.44（2026-11-23 第十版）：镜头在胸口正上方，
      //   自己的躯干/衣领/领带离镜头只有 0.15~0.35m，全部落在 near 之内被裁掉，
      //   而「双手（0.6~0.9m）」和整张牌桌完整保留 —— 不需要任何额外裁剪面就能干净分离。
      fpCamera = new T.PerspectiveCamera(FP_FOV, 1, FP_NEAR, 100);  // 第一人称：广角 66° 更像人眼余光
      pipCamera = new T.PerspectiveCamera(34, PIP.w / PIP.h, 0.1, 100); // 画中画：中长焦正面特写
      updateCamera();
      buildLights(); buildTable(); buildEnvironment(); buildCasino(); buildDealer();
      // 现成 CC0 筹码 3D 模型（异步加载，完成后自动重建筹码堆；失败回退程序化圆柱）
      ensureChipModel();
      // 赌场氛围全景：等距柱状环境图作背景 + IBL 反射，隐藏原占位霓虹厅。
      // ★ 手机端加载 2048×1024 版本：4096×2048 解码后占 32MB 显存（8.4M 像素 ×RGBA4），
      //   再加 PMREM cubemap 是手机上很大的一笔固定开销 —— 显存不足正是 WebGL 上下文
      //   被系统回收、「玩着玩着卡退」的主要诱因。手机版解码仅 8MB（-75%），背景是
      //   大面积模糊环境，2K 与 4K 肉眼几乎无差；桌面继续使用 4K 保证反射细节。
      if (window.Scene3D && window.Scene3D.replaceCasinoEnv) {
        const envUrl = _mobileDevice
          ? '/img/炸金花-赌场全景环境-2048x1024.jpg'
          : '/img/炸金花-赌场全景环境-4096x2048.jpg';
        window.Scene3D.replaceCasinoEnv(envUrl, { background: true, keepPlaceholder: false });
      }
      resize(); window.addEventListener('resize', resize); bindOrbit();
      // ★ 不再整批预加载角色模型（2026-12-06）：
      //   旧实现 CP.preload() 固定下载 8 个基础角色（约 15MB GLB）。实测 2 人桌只用 2 个，
      //   剩下 6 个纯属白下——弱内存手机进桌就被这 15MB 顶到 OOM、被系统回收后重载。
      //   现在改为「按座位按需加载」：CharacterProvider.instantiate(role) 内部会 ensureRole(role)，
      //   加载完成自动 Scene3D.reset() 把占位空壳换成正式骨架，其他角色永不下载。
      // 玩家宠物（2026-12-06）：不再是每桌默认摆四只装饰动物，
      // 只显示玩家在商城买下、并召唤上场的那一只；加载后由 Table3D.render 逐帧同步。
      // ★ 有 3D 时在这里初始化；无 3D 时由 Pets3D 自己在首次 sync 时以「逻辑档位」初始化。
      if (window.Pets3D && !window.Pets3D.__inited) {
        window.Pets3D.__inited = window.Pets3D.init({ scene: scene, camera: camera });
      }
      // 首帧前先把已建好的场景纹理过滤统一一遍；后续异步加载的由 tick 周期扫描补上
      upgradeTextureQuality();
      trimShadowCasters();
      has3D = true;
      // ★ 注册上下文丢失 / 前后台切换监听（只绑一次，reset 后不重复绑定）
      if (!_ctxListenersBound && canvas) {
        _ctxListenersBound = true;
        canvas.addEventListener('webglcontextlost', function (e) {
          // 必须 preventDefault，否则浏览器不会尝试恢复上下文（直接永久黑屏）
          if (e && e.preventDefault) e.preventDefault();
          contextLost = true;
          if (typeof window !== 'undefined') window.__contextLost = true;
        }, false);
        canvas.addEventListener('webglcontextrestored', function () {
          contextLost = false;
          if (typeof window !== 'undefined') window.__contextLost = false;
          // 恢复后主动降一档像素比：上下文丢失几乎都是显存不足导致，恢复后按原档位
          // 回去大概率再次丢失。降到 0.85× 稳住，自适应会按实测帧率再慢慢升回来。
          if (renderer) {
            _adaptPR = Math.min(_adaptPR == null ? 1 : _adaptPR, 0.85);
            _adaptBase = computePixelRatio();
            const pr = Math.max(0.6, _adaptBase * _adaptPR);
            renderer.setPixelRatio(pr);
            const w = canvas.clientWidth || window.innerWidth, h = canvas.clientHeight || window.innerHeight;
            renderer.setSize(w, h, false);
          }
          // 恢复后强制刷新一次阴影贴图（丢失期间跳过了调度，GPU 侧 depth buffer 是空的）
          if (renderer && renderer.shadowMap) renderer.shadowMap.needsUpdate = true;
          _lastFrameT = 0;   // 重置帧间隔，避免恢复瞬间的巨大 dt 触发误判
          _adaptSlowRun = 0; _adaptFastRun = 0; _adaptCool = 30;   // 给 30 帧稳定期
        }, false);
        if (typeof document !== 'undefined') {
          document.addEventListener('visibilitychange', function () {
            pageHidden = !!document.hidden;
            if (!pageHidden) _lastFrameT = 0;   // 回前台重置，避免一次巨大 dt
          }, false);
        }
      }
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(tick);
      return true;
    } catch (e) { has3D = false; if (typeof window !== 'undefined') window.__initErr = (e && e.stack) || String(e); return false; }
  }
  function resize() {
    if (!renderer || !canvas) return;
    // 横竖屏切换时 DPR 可能变化，重算像素比（手机端封顶 2x），再按 CSS 尺寸重设缓冲。
    // 自适应倍率要一起带上，否则一次 resize 就把降级结果清回基准值。
    _adaptBase = computePixelRatio();
    const floor = _mobileDevice ? 0.5 : 0.65;
    const pr = Math.max(floor, _adaptBase * (_adaptPR == null ? 1 : _adaptPR));
    if (renderer.getPixelRatio && Math.abs(renderer.getPixelRatio() - pr) > 0.001) renderer.setPixelRatio(pr);
    const w = canvas.clientWidth || window.innerWidth, h = canvas.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
    resizePip();
  }
  // 跳舞按钮已并入「动作 / 表情」面板（用户要求），不再单独浮一个按钮在屏幕上。
  // 这里保留 updateDanceButton 作为空实现，兼容既有调用点与验收脚本。
  function updateDanceButton() {}
  // 缩放变化通知：前端用它更新 ＋/－ 按钮的可用态与缩放提示
  const zoomHooks = [];
  function notifyZoom() { zoomHooks.forEach(function (fn) { try { fn(zoomLevel); } catch (e) { /* 忽略 */ } }); }

  function bindOrbit() {
    let dragging = false, lx = 0, ly = 0;
    // 双指捏合缩放：指针表按 pointerId 记录位置；两指同时按下时按「指距变化比例」
    // 反比缩放相机距离，与桌面滚轮共用同一区间，手感一致。
    const pointers = new Map();
    let pinchGap = 0, pinchDist = distance, pinchZoom = zoomLevel;
    function gap() {
      const it = pointers.values();
      const a = it.next().value, b = it.next().value;
      return Math.hypot(a.x - b.x, a.y - b.y) || 1;
    }
    canvas.addEventListener('pointerdown', function (e) {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      canvas.setPointerCapture && canvas.setPointerCapture(e.pointerId);
      if (pointers.size >= 2) {           // 进入捏合：暂停旋转，记录基准
        dragging = false;
        pinchGap = gap(); pinchDist = distance; pinchZoom = zoomLevel;
        return;
      }
      dragging = true; lx = e.clientX; ly = e.clientY;
    });
    canvas.addEventListener('pointermove', function (e) {
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size >= 2) {
        const r = pinchGap / gap();       // 两指张开 → r<1 → 画面变大
        if (firstPerson) { setZoomLevel(pinchZoom / r); return; }  // 第一人称改 FOV，不动机位
        distance = clampDistance(pinchDist * r);
        syncZoomFromDistance(); updateCamera(); notifyZoom();
        return;
      }
      if (!dragging) return;
      if (firstPerson) {
        // 第一人称：拖动 = 转动头部（限制俯仰范围，避免翻转）
        fpYaw -= (e.clientX - lx) * 0.0035;
        fpPitch = Math.max(-0.85, Math.min(0.55, fpPitch - (e.clientY - ly) * 0.003));
      } else {
        azimuth -= (e.clientX - lx) * 0.006;
        elevation = Math.max(0.18, Math.min(1.30, elevation + (e.clientY - ly) * 0.004));
        updateCamera();
      }
      lx = e.clientX; ly = e.clientY;
    });
    const end = function (e) {
      if (e && e.pointerId != null) pointers.delete(e.pointerId); else pointers.clear();
      if (pointers.size >= 2) { pinchGap = gap(); pinchDist = distance; dragging = false; return; }
      if (pointers.size === 1) {          // 捏合后剩一指：接着可以单指旋转，不跳位
        const p = pointers.values().next().value;
        lx = p.x; ly = p.y; dragging = true; return;
      }
      dragging = false;
    };
    canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('wheel', function (e) {
      e.preventDefault();
      if (firstPerson) return;   // 第一人称不缩放轨道距离（桌面滚轮行为保持原样）
      // 桌面滚轮沿用原区间 6.5~16，不改动电脑端手感
      distance = Math.max(6.5, Math.min(16, distance + e.deltaY * 0.008));
      syncZoomFromDistance(); updateCamera(); notifyZoom();
    }, { passive: false });
  }

  function render(state, yourId) {
    stateCache = state; myIdCache = yourId;
    seq = (state.players || []).length;
    // ★ 玩家宠物必须放在「有 3D / 无 3D」判断之前：宠物是独立于座位的表现层，
    //   无 WebGL 时 Pets3D 会走逻辑档位（不渲染但保留摆位与动作状态），
    //   这样无 GPU 的 CI 也能验收「谁带了宠物、动作有没有在跑」。
    if (window.Pets3D && window.Pets3D.sync) window.Pets3D.sync(state);
    if (!has3D) {
      (state.players || []).forEach(function (p, i) {
        const role = ROLE_IDS.indexOf(p.role) >= 0 ? p.role : ROLE_IDS[i % ROLE_IDS.length];
        let s = seats.get(p.id);
        if (!s) { s = { pid: p.id, meshCount: 1, triangleCount: 120000,
          isTempPreview: false, isOfficialModel: true }; seats.set(p.id, s); }
        s.role = role; s.name = p.name; s.index = i;
        s.isTurn = !!p.isTurn; s.folded = !!p.folded; s.looked = !!p.looked;
      });
      const alive = new Set((state.players || []).map(function (p) { return p.id; }));
      seats.forEach(function (s, pid) { if (!alive.has(pid)) seats.delete(pid); });
      return;
    }
    layoutSeats(state);
    if (pendingDeal) { pendingDeal = false; spawnDealCards(state); }
  }

  function debug() {
    const arr = [];
    seats.forEach(function (s) {
      const cards = (s.cards && s.cards.children) ? s.cards.children.map(function (c) { return c.userData.key || 'back'; }) : [];
      const cardPos = (s.cards) ? { x: +s.cards.position.x.toFixed(3), y: +s.cards.position.y.toFixed(3), z: +s.cards.position.z.toFixed(3) } : null;
      const cardRotX = (s.cards) ? +s.cards.rotation.x.toFixed(3) : null;
      arr.push({ pid: s.pid, role: s.role, name: s.name, index: s.index,
        meshCount: s.meshCount || 0, triangleCount: s.triangleCount || 0,
        isTempPreview: !!s.isTempPreview, isTurn: !!s.isTurn, folded: !!s.folded,
        actionKind: s.actionKind || '', cards: cards, cardPos: cardPos, cardRotX: cardRotX, holdT: +(s.holdT || 0).toFixed(3),
        // 站起编排状态（椅子后撤量 / 起身量 / 阶段 / 椅子当前局部位移）——跳舞与庆祝验收用
        stand: s.standS ? { phase: s.standS.phase, rise: +s.standS.rise.toFixed(3), chair: +s.standS.chair.toFixed(3) } : null,
        chairZ: s.chair ? +s.chair.position.z.toFixed(3) : null,
        dance: (function () { const d = dancing.get(s.pid); return d ? { routine: d.routine, speed: d.speed } : null; })(),
        cardsVisible: !!(s.cards && s.cards.visible),
        cardsScale: s.cards ? +s.cards.scale.x.toFixed(3) : null,
        // 合并筹码后一个筹码堆只有 2 个 mesh，旧的 children.length/3 推断会低估，改用计数缓存
        chips: (s.chipCount != null ? s.chipCount : (s.chipsGroup ? (s._chipsN || 0) : 0)),
        chipMeshes: s.chipsGroup ? s.chipsGroup.children.length : 0,
        chipsShown: s.chipsShown, chipsUnit: s.chipsUnit,
        // 装饰筹码柱/杯托是否贴在桌面椭圆内（★ 修复「筹码浮空在桌外」的验收字段）
        propsOnFelt: (function () {
          if (!s.propPos) return null;
          const chk = function (p) {
            if (!p) return null;
            const w = seatLocalToWorld(s.angle, p.x, p.z);
            return +(w.x * w.x / (FELT_A * FELT_A) + w.z * w.z / (FELT_B * FELT_B)).toFixed(3);
          };
          return { tower: chk(s.propPos.tower), cup: chk(s.propPos.cup) }; // ≤1 表示在桌面内
        })(),
        handsVisible: !!(s.hands && s.hands.group.visible),
        isRigged: isOfficialRig(s.person) || !!(s.hands && s.hands.isRigged),
        officialRigged: isOfficialRig(s.person),
        officialBoneCount: s.person && s.person.boneCount || 0,
        morphCount: s.person && s.person.morphCount || 0,
        proxyHands: !!s.hands,
        rigBoneCount: (s.hands && s.hands.rig) ? s.hands.rig.left.boneCount : 0,
        // 坐姿几何：人物/椅子的世界包围盒（用于回归「臀部坐实椅面、脚不穿地、不悬空」）
        personScale: s.person && s.person._scale ? +s.person._scale.toFixed(3) : null,
        rawH: s.person && s.person._rawH ? +s.person._rawH.toFixed(3) : null,
        rawW: s.person && s.person._rawW ? +s.person._rawW.toFixed(3) : null,
        personBox: (function () {
          if (!s.person || !s.person.group) return null;
          const b = isOfficialRig(s.person) ? measurePersonBox(s.person) : new T.Box3().setFromObject(s.person.group);
          return { minY: +b.min.y.toFixed(3), maxY: +b.max.y.toFixed(3), minZ: +b.min.z.toFixed(3), maxZ: +b.max.z.toFixed(3) };
        })(),
        chairBox: (function () {
          if (!s.chair) return null;
          const b = new T.Box3().setFromObject(s.chair);
          return { minY: +b.min.y.toFixed(3), maxY: +b.max.y.toFixed(3) };
        })(),
        handPos: s.hands ? {
          lx: +s.hands.left.position.x.toFixed(3), ly: +s.hands.left.position.y.toFixed(3), lz: +s.hands.left.position.z.toFixed(3),
          rx: +s.hands.right.position.x.toFixed(3), ry: +s.hands.right.position.y.toFixed(3), rz: +s.hands.right.position.z.toFixed(3),
        } : null });
    });
    return { mode: has3D ? 'webgl3d' : 'headless', has3D: has3D,
      seatCount: arr.length, seats: arr, dealer: !!dealerSeat,
      // 手—臂对应验收：荷官必须补齐手模型，且每个座位的前臂都要锚定本体袖口
      dealerHands: !!(dealerSeat && dealerSeat.hands),
      armAnchored: (function () { let n = 0; seats.forEach(function (s) {
        if (s.hands && s.hands._cuffLocal && s.hands._cuffLocal.L) n++;
      }); return n; })(),
      dealCardsInFlight: dealCards.length, centerCards: centerGroup ? 3 : 0,
      dancing: Array.from(dancing.keys()),
      frozenAction: frozenAction ? Object.assign({}, frozenAction) : null,
      bodyRigCount: (function () { let n = 0; seats.forEach(function (s) {
        if (s.person && s.person.bodyRig) n++; }); return n; })(),
      totalCharacters: arr.length + (dealerSeat ? 1 : 0),
      camera: { azimuth: azimuth, elevation: elevation, distance: distance, zoom: zoomLevel, fov: (firstPerson && fpCamera) ? +fpCamera.fov.toFixed(2) : null },
      meshCount: scene ? countMeshes(scene) : 0,
      provider: CP ? CP.status() : null };
  }

  let lastReadyRoles = [];
  function onModelsReady(loaded) {
    // 先量荷官实际渲染体宽（含其 1.12 总缩放）：把玩家按同一体宽归一化，做到「玩家与荷官同等大小」。
    // 荷官模型是异步回填的，故在模型就绪时测量最准确；测量后还原其缩放（荷官自身不变）。
    if (dealerSeat && dealerSeat.person && dealerSeat.person.group) {
      const dg = dealerSeat.person.group;
      const sx = dg.scale.x, sy = dg.scale.y, sz = dg.scale.z;
      dg.scale.set(1, 1, 1); dg.updateMatrixWorld(true);
      const bw = new T.Box3().setFromObject(dg);
      const w = Math.max(0.001, bw.max.x - bw.min.x);
      dg.scale.set(sx, sy, sz); dg.updateMatrixWorld(true);
      if (w > 0.02) dealerEffW = w * Math.abs(sx || 1);
    }
    // 网格已回填到各座位容器：刷新网格/面数统计，并重新计算各玩家缩放/落地（模型尺寸此时才真实）
    function refresh(seat) {
      if (!seat || !seat.person) return;
      // ★ 必须先确认网格真的进来了再测量：模型是异步预加载、Provider 回填的，
      //   早到的 refresh 仍可能看到空 group，此时测量会得到空盒 → 落座高度被兜底成 0.42，
      //   人就会浮在椅子上方半米。网格数为 0 时直接跳过，等下一轮回填。
      if (countMeshes(seat.person.group) === 0) return;
      if (seat !== dealerSeat || isOfficialRig(seat.person)) {
        seat.person._rawBox = null; seatTransform(seat.person);
        if (seat === dealerSeat && isOfficialRig(seat.person)) seat.person.group.position.z = -0.22;
      }
      seat.meshCount = countMeshes(seat.person.group);
      seat.triangleCount = seat.person.triangleCount || 0;
      seat.isOfficialModel = !!seat.person.isOfficialModel;
      seat.isTempPreview = false;
      // 肩宽/肩高回填给代理手臂（角色体型差异大，固定锚点会让窄肩角色「腋下穿出」）
      if (seat.hands && seat.person && seat.person._shoulderY != null) {
        const sy = seat.person._shoulderY, sx = seat.person._shoulderX;
        seat.hands.anchor = { L: [-sx, sy, 0.04], R: [sx, sy, 0.04] };
        seat.hands.armK = Math.max(0.78, Math.min(1.06, sx / 0.24));
        if (seat.hands.armL) updateArmLinks(seat.hands);
      }
    }
    seats.forEach(refresh); refresh(dealerSeat);
    if (stateCache) layoutSeats(stateCache);
    lastReadyRoles = loaded || [];
  }

  window.Scene3D = {
    init: init,
    render: render,
    // 渲染性能快照：fps / 1% low / 帧耗时 / drawCalls / 三角形 / 纹理 / 像素比
    perf: perf,
    // 场景规模统计：mesh 数 / 投影体数 / 几何复用分布（定位 drawCall 构成）
    sceneStats: sceneStats,
    // 自适应分辨率开关（验收脚本需要固定分辨率截图时关掉）
    setAdaptive: function (on) { _adaptEnabled = !!on; if (!on) { _adaptPR = 1; applyAdaptivePixelRatio(); } return _adaptEnabled; },
    // 供 UI 层在「表情面板开合」等改变底部占位的时机主动重排画中画
    resizePip: resizePip,
    // 本人视角镜头随表情面板开合：open→带出，close→隐藏（三端统一）
    setPipReveal: setPipReveal,
    isPipReveal: function () { return pipReveal; },
    playAction: playAction,
    playEmote: playEmote,
    // 语音包台词气泡：在说话者头顶飘出他点播的那句台词（谁说的让所有人一眼看见）
    sayPhrase: sayPhrase,
    // 动作/表情目录（供前端渲染按钮）；每项 {kind,label,group}
    emoteCatalog: function () {
      const out = [];
      Object.keys(SOCIAL_ACTIONS).forEach(function (k) {
        out.push({ kind: k, label: SOCIAL_ACTIONS[k].label, group: 'action' });
      });
      // 筹码交互动作（四类风格）：单列一组，与社交动作区分
      Object.keys(CHIP_ACTIONS).forEach(function (k) {
        out.push({ kind: k, label: CHIP_ACTIONS[k].label, group: 'chip' });
      });
      // 跳舞：面板上只放一个「跳舞」按钮，点一次随机抽一支舞（4 套）——
      // 具体跳哪支由点击方决定后广播（'dance1'…'dance4'），保证房间内所有人看到的
      // 是同一支舞，而不是各端各自随机。
      out.push({ kind: 'dance', label: '🕺 跳舞', group: 'dance' });
      FACE_ACTIONS.forEach(function (f) {
        const labels = { smile: '微笑', laugh: '大笑', angry: '生气', surprised: '惊讶', sad: '难过', wink: '眨眼', cool: '酷', think: '思考' };
        out.push({ kind: 'face_' + f, label: labels[f] || f, group: 'face' });
      });
      return out;
    },
    compareFx: function (a, b) {
      playAction(a, 'compare', 1440);
      if (b) setTimeout(function () { playAction(b, 'compare', 1440); }, 150);
    },
    celebrate: function (state) {
      const w = state && state.winnerId;
      if (w) {
        playAction(w, 'win', 1800);
        // ★ 指令5 · §1.3：牌局结束，赢家把底池筹码收回自己的筹码区
        const seat = seats.get(w);
        if (seat && potGroup) spawnChipFly(potGroup, seat.chipsGroup, 8, 0xd9a94e, 1500);
      }
    },
    deal: function (state) {
      // ★ 新局开始：清空上一局驻留在桌面的下注筹码（table3d 在 handNumber 变化时调用本函数）。
      clearSettled(); clearDeskFx();
      // 新局 committed 重置为底注，消费基准也要重置，避免上一局残留导致首注算不出实付
      seats.forEach(function (s) { s._committedConsumed = (state && state.players || []).reduce(function (acc, p) {
        return p.id === s.pid ? (p.committedChips || 0) : acc; }, 0); });
      // 荷官本体双手做「发牌位发牌」（沿用指令5 的 deal 动作分支，不改角色资产）
      if (dealerSeat) { dealerSeat.actionKind = 'deal'; dealerSeat.actionAt = performance.now();
        dealerSeat.actionDur = 1500; dealerSeat.action = true; }
      // table3d.js 在 render() 之前调用 deal()：此处只置标志，等 layoutSeats 落位后再发牌，
      // 保证飞行牌目标坐标是本局最新座位，而不是上一局残留位置。
      pendingDeal = true;
    },
    setView: function (az, el, dist) {
      if (az != null) azimuth = az; if (el != null) elevation = el; if (dist != null) distance = clampDistance(dist);
      updateCamera();
      // 直接改了轨道距离时把缩放倍率反算回来，避免下次点 ＋/－ 从旧倍率跳变
      if (dist != null) { syncZoomFromDistance(); notifyZoom(); }
    },
    // ---- 画面缩放（手机 ＋/－ 按钮与双指捏合都走这里；返回归一化倍率 0.62~1.45）----
    // factor > 1 → 画面放大，factor < 1 → 画面缩小
    zoomBy: function (factor) {
      if (!isFinite(factor) || factor <= 0) return zoomLevel;
      return setZoomLevel(zoomLevel * factor);
    },
    setZoom: function (z) {
      if (!isFinite(z)) return zoomLevel;
      return setZoomLevel(z);
    },
    getZoom: function () { return zoomLevel; },
    resetZoom: function () { return setZoomLevel(1); },
    zoomRange: function () { return { min: ZOOM_MIN, max: ZOOM_MAX, def: 1 }; },
    // 订阅缩放变化（回调入参为当前相机距离），返回已注册数量
    onZoom: function (fn) {
      if (typeof fn !== 'function') return zoomHooks.length;
      zoomHooks.push(fn); try { fn(zoomLevel); } catch (e) { /* 忽略 */ }
      return zoomHooks.length;
    },
    // 第一人称 / 第三人称切换。开启后相机移到「我」座位眼睛处，左下角显示本人第三人称正面画中画。
    setFirstPerson: function (on) {
      firstPerson = !!on;
      // 视线下压到默认俯角：让桌面上的双手/前臂稳定出现在画面下部（第一人称「手常在」）
      fpYaw = 0; fpPitch = FP_PITCH_DEFAULT;
      if (!firstPerson && camera) updateCamera();
      applyZoomLevel();   // 换视角后把当前缩放倍率落到对应相机（FOV ↔ 轨道距离）
      resizePip();
      return firstPerson;
    },
    isFirstPerson: function () { return firstPerson; },
    // 诊断：第一人称下左右手腕是否投影在屏幕内（NDC -1..1）。用于验收「手一直在画面里」。
    fpHandScreen: function () {
      const seat = mySeat();
      if (!seat || !fpCamera || !seat.person || !seat.person.bones) return null;
      seat.group.updateMatrixWorld(true); seat.person.group.updateMatrixWorld(true);
      const b = seat.person.bones;
      const pr = function (n) {
        const bone = b[n]; if (!bone) return null;
        const v = bone.getWorldPosition(new T.Vector3()).project(fpCamera);
        return { x: +v.x.toFixed(2), y: +v.y.toFixed(2),
          on: v.x >= -1 && v.x <= 1 && v.y >= -1 && v.y <= 1 && v.z < 1 };
      };
      // 顺带把相机位姿带出来：手部 NDC 异常时用于区分「相机动了」还是「手动了」。
      const camDbg = { x: +fpCamera.position.x.toFixed(3), y: +fpCamera.position.y.toFixed(3), z: +fpCamera.position.z.toFixed(3),
        pitch: +fpPitch.toFixed(3), fwd: FP_FWD };
      return { L: pr('LeftHand'), R: pr('RightHand'), cam: camDbg };
    },
    // 诊断：把牌背 + 52 张牌面贴图拼成一张对照图（验证花色矢量路径 / pip 布局 / 牌背 / 圆角内框）。
    // 返回 PNG dataURL，验收脚本落盘后即可一次看全，不用在场景里凑 53 张牌。
    __cardSheet: function (cols, cw) {
      const suits = ['spade', 'heart', 'club', 'diamond'];
      const ranks = [14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2];
      const W = cw || 192, H = Math.round(W * CARD_TEX_H / CARD_TEX_W), gap = 8;
      const C = cols || 14;
      const cv = document.createElement('canvas');
      cv.width = C * (W + gap) + gap;
      cv.height = Math.ceil(53 / C) * (H + gap) + gap;
      const x = cv.getContext('2d');
      x.fillStyle = '#203a2c'; x.fillRect(0, 0, cv.width, cv.height);
      let i = 0;
      const put = function (tex) {
        const col = i % C, row = Math.floor(i / C);
        x.drawImage(tex.image, gap + col * (W + gap), gap + row * (H + gap), W, H);
        i++;
      };
      put(cardTexture(null));
      suits.forEach(function (s) { ranks.forEach(function (r) { put(cardTexture({ rank: r, suit: s })); }); });
      return cv.toDataURL('image/png');
    },
    // 诊断：画面上该 NDC 位置命中的物体（第一人称「看不见自己的手」排查用）
    fpPick: function (nx, ny) {
      if (!fpCamera || !scene) return null;
      const rc = new T.Raycaster();
      rc.setFromCamera(new T.Vector2(nx, ny), fpCamera);
      const hits = rc.intersectObjects(scene.children, true).filter(function (h) { return h.object.visible; }).slice(0, 3);
      return hits.map(function (h) {
        const o = h.object;
        const m = Array.isArray(o.material) ? o.material[0] : o.material;
        return { d: +h.distance.toFixed(2), mat: (m && m.name) || o.name || o.type,
          layer: o.layers.mask, vis: o.visible, camLayer: fpCamera.layers.mask };
      });
    },
    // 诊断：手动设置「我」的网格图层（用于确认图层分层是否生效）
    fpLayer: function (toPip) { return fpSetBodyLayer(mySeat(), !!toPip); },
    // 诊断：第一人称「藏我」的裁剪半径（0 = 关闭，取大值可临时关掉裁剪看全貌）
    fpClipRadius: function (v) { if (v != null) fpClipRadius = v; return fpClipRadius; },
    // 诊断：第一人称「藏我」的裁剪状态（网格名单 + 裁剪面参数）
    fpHeadState: function () {
      const me = mySeat();
      if (!me || !me.person) return null;
      const list = fpBodyMeshes(me);
      const cp = fpClipPlanes(me);
      return { fp: firstPerson, meshCount: list.length,
        meshes: list.map(function (o) {
          const m = Array.isArray(o.material) ? o.material[0] : o.material;
          return { mat: (m && m.name) || o.name, clip: !!(m && m._fpClipOn), planes: m && m.clippingPlanes ? m.clippingPlanes.length : 0 };
        }),
        clip: cp ? { shoulderY: +cp.shoulderY.toFixed(3), headClipY: +cp.headClipY.toFixed(3), half: +cp.half.toFixed(3), span: +cp.span.toFixed(3) } : null };
    },
    // 诊断：第一人称相机相对「我」的头/嘴/手腕的几何关系（调眼高与藏头时用）
    fpEyeInfo: function () {
      const me = mySeat();
      if (!me || !me.person || !fpCamera) return null;
      me.person.group.updateMatrixWorld(true);
      const p = me.person, out = { eyeY: +fpCamera.position.y.toFixed(3),
        seatedMinY: p._seatedMinY != null ? +p._seatedMinY.toFixed(3) : null,
        seatedTopY: p._seatedTopY != null ? +p._seatedTopY.toFixed(3) : null,
        ratio: FP_EYE_IN_HEAD, pitch: +fpPitch.toFixed(3), meshes: [] };
      const v = new T.Vector3();
      p.group.traverse(function (o) {
        if (!o.isMesh || !o.geometry) return;
        const box = new T.Box3();
        if (o.isSkinnedMesh) {
          const pos = o.geometry.getAttribute('position');
          for (let i = 0; i < pos.count; i += 5) { o.getVertexPosition(i, v); o.localToWorld(v); box.expandByPoint(v); }
        } else box.setFromObject(o);
        out.meshes.push({ mat: (o.material && o.material.name) || o.name, vis: o.visible,
          min: [+box.min.x.toFixed(2), +box.min.y.toFixed(2), +box.min.z.toFixed(2)],
          max: [+box.max.x.toFixed(2), +box.max.y.toFixed(2), +box.max.z.toFixed(2)] });
      });
      return out;
    },
    // 诊断：「我」人物各网格蒙皮后的世界包围盒（判断哪个网格是头，决定能否整网格隐藏藏头）
    fpInspect: function () {
      const me = mySeat();
      if (!me || !me.person) return null;
      me.person.group.updateMatrixWorld(true);
      const meshes = [], v = new T.Vector3();
      me.person.group.traverse(function (o) {
        if (!o.isMesh || !o.geometry) return;
        const pos = o.geometry.getAttribute('position');
        if (!pos) return;
        const box = new T.Box3();
        if (o.isSkinnedMesh) {
          for (let i = 0; i < pos.count; i++) { o.getVertexPosition(i, v); o.localToWorld(v); box.expandByPoint(v); }
        } else new T.Box3().setFromObject(o);
        const mats = (Array.isArray(o.material) ? o.material : [o.material]).map(function (m) { return m && m.uuid; });
        meshes.push({ name: o.name, verts: pos.count,
          minY: +box.min.y.toFixed(3), maxY: +box.max.y.toFixed(3),
          mz: +((box.min.z + box.max.z) / 2).toFixed(3), mats: mats });
      });
      return { skinnedMeshCount: me.person.skinnedMeshCount, official: isOfficialRig(me.person), meshes: meshes };
    },
    // 诊断/验收：临时隐藏或恢复「我」这个人的全部网格，用于判断第一人称黑屏的遮挡源
    //   （是没藏住头，还是相机场内部件/贴图）。只影响渲染，不碰骨骼与玩法数据。
    fpHideMe: function (hide) {
      const me = mySeat();
      if (!me || !me.person || !me.person.group) return null;
      const out = [];
      me.person.group.traverse(function (o) {
        if (!o.isMesh) return;
        if (hide) { if (o._fpPrevVisible === undefined) o._fpPrevVisible = o.visible; o.visible = false; }
        else if (o._fpPrevVisible !== undefined) { o.visible = o._fpPrevVisible; o._fpPrevVisible = undefined; }
        out.push(o.name);
      });
      return out;
    },
    // 诊断/验收：从相机沿视线打射线，返回命中物体的名字/世界坐标/包围盒尺寸，
    //   用于定位「第一人称被什么东西糊住」这类渲染问题（不参与玩法）。
    fpRay: function (maxDist) {
      if (!fpCamera || !scene) return null;
      const dir = new T.Vector3(0, 0, -1).applyQuaternion(fpCamera.quaternion);
      const rc = new T.Raycaster(fpCamera.position.clone(), dir, 0.01, maxDist || 30);
      const hits = rc.intersectObjects(scene.children, true).slice(0, 8);
      return hits.map(function (h) {
        const o = h.object;
        let chain = [], q = o;
        while (q && chain.length < 5) { chain.push(q.name || q.type); q = q.parent; }
        const box = new T.Box3().setFromObject(o);
        const sz = box.getSize(new T.Vector3());
        return { d: +h.distance.toFixed(3), chain: chain.join('<'),
          size: [+sz.x.toFixed(2), +sz.y.toFixed(2), +sz.z.toFixed(2)],
          verts: o.geometry && o.geometry.getAttribute('position') ? o.geometry.getAttribute('position').count : 0,
          map: !!(o.material && o.material.map), visible: o.visible };
      });
    },
    // 诊断/验收：按名字前缀隐藏/显示网格（黑屏遮挡源排查用）
    fpHideByName: function (names, hide) {
      const list = Array.isArray(names) ? names : [names];
      const hit = [];
      if (!scene) return hit;
      scene.traverse(function (o) {
        if (!o.isMesh) return;
        const nm = (o.name || '') + '|' + ((o.parent && o.parent.name) || '');
        for (let i = 0; i < list.length; i++) {
          if (nm.indexOf(list[i]) >= 0) { o.visible = !hide; hit.push(o.name + '@' + ((o.parent && o.parent.name) || '')); break; }
        }
      });
      return hit;
    },
    // 诊断/验收：临时把「我」的人物整体隐藏（含空壳/子网格），用于判断黑屏遮挡源
    fpToggleMe: function (hide) {
      const me = mySeat();
      if (!me || !me.person || !me.person.group) return null;
      me.person.group.visible = !hide;
      return me.person.group.visible;
    },
    // 诊断/验收：临时把「我」以外的所有座位隐藏，只剩自己
    fpOnlyMe: function () {
      const me = mySeat();
      seats.forEach(function (s) { if (s.person && s.person.group) s.person.group.visible = (s === me); });
      return true;
    },
    // 诊断/验收：把整个场景丢进控制台，便于逐物体定位「挡在镜头前的是什么」（验收后删除）
    fpSceneDump: function () {
      if (!scene) return null;
      window.__fpScene = scene;
      window.__fpCam = fpCamera;
      window.__fpT = window.THREE;
      let n = 0; scene.traverse(function () { n++; });
      return { objects: n, root: scene.children.map(function (c) { return c.name || c.type; }) };
    },
    // 诊断/验收：把我自己网格的可见性恢复到「藏头逻辑认为该有的状态」
    // 诊断：临时设定第一人称俯角（校准用，刷新即恢复默认）
    fpSetPitch: function (p) { if (p != null) { FP_PITCH_DEFAULT = p; fpPitch = p; } return fpPitch; },
    // 诊断：临时覆盖第一人称镜头的前后/眼高/俯角（标定用，刷新即恢复默认）。
    //   fwd 为负 = 镜头后退到座位后方（看清自己的手臂伸向桌面的必要方向）。
    fpSetCam: function (o) {
      o = o || {};
      if (o.fwd != null) fpCamFwdOverride = o.fwd;
      if (o.eye != null) fpCamEyeOverride = o.eye;
      if (o.pitch != null) { FP_PITCH_DEFAULT = o.pitch; fpPitch = o.pitch; }
      if (o.fov != null && fpCamera) { fpCamera.fov = o.fov; fpCamera.updateProjectionMatrix(); }
      if (o.near != null && fpCamera) { fpCamera.near = o.near; fpCamera.updateProjectionMatrix(); }
      return { fwd: fpCamFwdOverride, eye: fpCamEyeOverride, pitch: fpPitch, near: fpCamera ? fpCamera.near : null };
    },
    fpApplyHide: function () {
      const me = mySeat();
      return me ? fxApplyClip(me, true) : 0;
    },
    // 诊断：临时把「身体网格」也藏掉（只用于定位「贴脸糊屏」，正常玩法绝不调用）
    fpHideBody: function (v) { const me = mySeat(); return fxApplyClip(me, !!v); },
    // 第一人称诊断：读取「我」的头 / 左右手腕骨骼与相机的世界坐标及距离，便于精确调参。
    // 验收工具：把本地座位直接置为「已看牌并持牌」终态（holdT=1），
    // 免去无头环境 rAF 被节流导致 holdT 缓动到不了 1 的问题。
    // 被 test/shot-firstperson-stages.js 使用，正常玩法不会调用。
    __holdNow: function () {
      const seat = mySeat();
      if (!seat) return null;
      seat.hold = true; seat.holdT = 1;
      applyAction(seat, performance.now());
      return { holdT: seat.holdT };
    },
    fpProbe: function () {
      const seat = mySeat();
      if (!seat || !fpCamera) return null;
      seat.group.updateMatrixWorld(true);
      if (seat.person && seat.person.group) seat.person.group.updateMatrixWorld(true);
      const cam = fpCamera.position.clone();
      const v = new T.Vector3();
      const pt = function (boneName) {
        const b = seat.person && seat.person.bones && seat.person.bones[boneName];
        if (!b) return null;
        b.getWorldPosition(v);
        return { x: +v.x.toFixed(3), y: +v.y.toFixed(3), z: +v.z.toFixed(3),
          dist: +v.distanceTo(cam).toFixed(3) };
      };
      // 手指弯曲量：rotOfficial 先 copy(_frameQ[name]) 再乘增量，所以「本帧真正施加的
      // 关节弯曲」= _frameQ^-1 · 当前四元数 的夹角（度）。直接读 rotation.x 是 Euler 分解值、
      // 拿 sitWorldQ 比又会带上整条父链的旋转，两者都不等于传入的弯曲角。
      const fingers = {};
      const qi = new T.Quaternion();
      ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'].forEach(function (f) {
        [1, 2, 3].forEach(function (i) {
          const nm = 'Left' + f + i;
          const b = seat.person && seat.person.bones && seat.person.bones[nm];
          const base = seat.person && seat.person._frameQ && seat.person._frameQ[nm];
          if (!b) return;
          fingers['L' + f + i] = base
            ? +(qi.copy(base).invert().multiply(b.quaternion).angleTo(new T.Quaternion()) * 180 / Math.PI).toFixed(1)
            : null;
        });
      });
      let cards = null;
      if (seat.cards) {
        seat.cards.updateMatrixWorld(true);
        const cp = seat.cards.getWorldPosition(new T.Vector3());
        cards = { x: +cp.x.toFixed(3), y: +cp.y.toFixed(3), z: +cp.z.toFixed(3),
          rx: +seat.cards.rotation.x.toFixed(3), holdT: +(seat.holdT || 0).toFixed(3) };
      }
      return { fp: firstPerson, pitch: +fpPitch.toFixed(3),
        cam: { x: +cam.x.toFixed(3), y: +cam.y.toFixed(3), z: +cam.z.toFixed(3) },
        head: pt('Head'), LWrist: pt('LeftHand'), RWrist: pt('RightHand'),
        LIndex3: pt('LeftIndex3'), RIndex3: pt('RightIndex3'),
        LThumb3: pt('LeftThumb3'), RThumb3: pt('RightThumb3'),
        fingers: fingers, cards: cards,
        handsRig: !!(seat.hands && seat.hands.rig),
        handsVisible: !!(seat.hands && seat.hands.left && seat.hands.left.visible),
        official: isOfficialRig(seat.person) };
    },
    // 指令5 · Bug A 验收：针对单个座位的「正面 / 侧面 / 背面」三视角特写，
    // 用于确认人物坐进椅子后臀/腿/背与椅面/椅背零穿插。mode: 'front'(看脸) / 'side' / 'back'(看椅背)。
    // 数值版视角（验收用）：直接给相机位置 + 对准点，绕过 setView 的画布裁切差异。
    // 参数 diag=1 时用「斜 45° 俯视侧后」的通用构图；dist 控制相机与座位水平距离。
    viewSeatNumeric: function (seatId, mode, dist, height) {
      if (!camera) return null;
      let seat = (seatId === 'dealer') ? dealerSeat : null;
      if (!seat) seats.forEach(function (s) { if (s.pid === seatId) seat = s; });
      if (!seat || !seat.group) return null;
      const wp = seat.group.getWorldPosition(new T.Vector3());
      const dir = seatFrontUnit(seat);
      const d = dist || 3.0;
      const h = (height == null) ? d * 0.5 : height;
      let off;
      if (mode === 'diag') {          // 侧后方 45°：同时看到人、椅子、桌沿
        off = new T.Vector3(dir.z, 0, -dir.x).multiplyScalar(d * 0.72)
          .add(dir.clone().multiplyScalar(-d * 0.68));
      } else if (mode === 'back') off = dir.clone().multiplyScalar(-d);
      else if (mode === 'side') off = new T.Vector3(dir.z, 0, -dir.x).multiplyScalar(d);
      else off = dir.clone().multiplyScalar(d);
      camera.position.set(wp.x + off.x, h, wp.z + off.z);
      const look = new T.Vector3(wp.x, 0.95, wp.z).add(dir.clone().multiplyScalar(mode === 'diag' ? 0.3 : 0));
      camera.lookAt(look.x, look.y, look.z);
      return { pos: [+camera.position.x.toFixed(2), +camera.position.y.toFixed(2), +camera.position.z.toFixed(2)],
               at: [+look.x.toFixed(2), +look.y.toFixed(2), +look.z.toFixed(2)] };
    },
    // 验收：人物与椅子的实际空间关系（数值，不依赖截图裁切）
    sitCheck: function (pid) {
      const s = pid === 'dealer' ? dealerSeat : seats.get(pid);
      if (!s || !s.person || !s.person.group) return null;
      const p = s.person;
      p.group.updateMatrixWorld(true);
      const box = measurePersonBox(p);
      const chair = s.chair;
      const seatTopWorld = chair ? (function () {
        chair.updateMatrixWorld(true);
        return new T.Vector3().copy(chair.position).add(s.group.position).y + CHAIR_SEAT_Y;
      })() : null;
      // ★ 臀底世界高度（2026-11-23 落座基准修正后的正确验收量）：
      //   坐姿双腿是向前伸出的，包围盒最低点（lowestY）是【脚底】，天然落在椅面以下，
      //   不能再用它判断「有没有坐实」。真正要守的是「臀底 ≈ 椅面顶面」。
      const sb = measureSeatBottom(p);
      return {
        lowestY: +box.min.y.toFixed(3),          // 人物最低点世界高度（≈0 = 脚/腿贴地）
        seatBottomY: sb ? +sb.worldY.toFixed(3) : null,   // 臀底世界高度（应≈seatTopY）
        hipsY: sb ? +sb.hipsWorldY.toFixed(3) : null,
        topY: +box.max.y.toFixed(3),
        seatTopY: seatTopWorld == null ? null : +seatTopWorld.toFixed(3),
        chairZ: chair ? +chair.position.z.toFixed(3) : null,
        stand: s.standS ? { phase: s.standS.phase, rise: +s.standS.rise.toFixed(3), chair: +s.standS.chair.toFixed(3) } : null,
      };
    },
    viewSeat: function (seatId, mode, dist) {
      if (!camera) return;
      let seat = (seatId === 'dealer') ? dealerSeat : null;
      if (!seat) seats.forEach(function (s) { if (s.pid === seatId) seat = s; });
      if (!seat || !seat.group) return;
      const wp = new T.Vector3(); seat.group.getWorldPosition(wp);
      const d = dist || 3.0;
      const Tt = { x: wp.x, y: 0.95, z: wp.z };
      let dir = new T.Vector3(-wp.x, 0, -wp.z);   // 指向桌心 = 人物正面朝向
      if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
      dir.normalize();
      let off;
      if (mode === 'back') off = dir.clone().multiplyScalar(-d);                 // 椅背后侧（人物背面 + 椅背）
      else if (mode === 'side') off = new T.Vector3(dir.z, 0, -dir.x).multiplyScalar(d); // 侧面（肩/臀/腿侧面）
      else off = dir.clone().multiplyScalar(d);                                  // front：人物正面 / 脸
      camera.position.set(Tt.x + off.x, Tt.y + d * 0.26, Tt.z + off.z);
      camera.lookAt(Tt.x, Tt.y, Tt.z);
    },
    // 指令6 · §10 一键替换接口：用正式 HDR / 等距全景环境贴图替换「占位赌场环境」。
    // 传入 equirectangular 图片 URL（建议 2K+ HDR 或全景图）→ 作为 IBL 环境反射 + 可选背景；
    // 同时隐藏占位 casinoGroup（避免与真实环境重影）。不触碰任何角色资产。
    replaceCasinoEnv: function (url, opts) {
      if (!scene || !renderer || !url) return false;
      opts = opts || {};
      new T.TextureLoader().load(url, function (tex) {
        tex.mapping = T.EquirectangularReflectionMapping;
        if ('colorSpace' in tex) tex.colorSpace = T.SRGBColorSpace;
        const pmrem = new T.PMREMGenerator(renderer);
        const env = pmrem.fromEquirectangular(tex).texture;
        scene.environment = env;
        if (opts.background) scene.background = tex;
        pmrem.dispose();
        if (casinoGroup && !opts.keepPlaceholder) casinoGroup.visible = false;
      }, undefined, function () { /* 加载失败则保留占位环境 */ });
      return true;
    },
    // 恢复占位赌场环境（隐藏真实 HDR 时调用）
    restoreCasinoEnv: function () {
      if (casinoGroup) casinoGroup.visible = true;
      buildEnvironment();
    },
    // 确定性验收：无头/后台标签 rAF 被节流时，手动推进一帧人物动作（不触碰玩法状态）。
    step: function () {
      const now = performance.now();
      seats.forEach(function (s) { applyAction(s, now); });
      if (dealerSeat) applyAction(dealerSeat, now);
    },
    reset: function () {
      clearFlyers(); clearSettled(); clearDealCards(); pendingDeal = false;
      seats.forEach(disposeSeat); seats.clear();
      if (dealerSeat && dealerSeat.label && dealerSeat.label.parentNode) dealerSeat.label.parentNode.removeChild(dealerSeat.label);
      dealerSeat = null;
      if (has3D) buildDealer();
      if (stateCache) layoutSeats(stateCache);
    },
    onModelsReady: onModelsReady,
    rerender: function () { if (stateCache) layoutSeats(stateCache); },
    // 最近一次渲染的状态（验收脚本用：可改字段后 rerender 观察 3D 反应）
    lastState: function () { return stateCache; },
    // 视觉验收辅助：把发牌动画冻结在指定进度（0~1），传 null 恢复。正常玩法不受影响。
    freezeDeal: function (p) { dealFrozen = (p == null) ? null : Math.max(0, Math.min(1, p)); },
    // ---- 站起来跳舞（本轮新增）：全身关节循环动画 + 离椅站起 ----
    // pid 省略 = 全体玩家；传 pid 只跳该角色（也可传 '__dealer__' 让荷官跳）。
    dance: function (pid) {
      // pid 缺省 = 全场每人各跳一支（演示/验收用）；传 pid = 只让该角色跳（游戏内行为）
      if (pid) return startDance(pid);
      let n = 0;
      seats.forEach(function (s) { n += startDance(s.pid); });
      return n;
    },
    stopDance: function () {
      dancing.clear();
      const tnow = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      seats.forEach(function (s) {
        s.danceUntil = 0;
        // 立即推进一次：让站起状态机从 hold 进入 down → in，人物坐回、椅子归位。
        // 不能只清标记等下一帧，低帧率/后台标签会把「坐回去」拖很久。
        try { applyAction(s, tnow); } catch (e) {}
      });
      updateDanceButton();
      return 0;
    },
    toggleDance: function () { return dancing.size ? (this.stopDance(), false) : (this.dance(), true); },
    isDancing: function () { return dancing.size > 0; },
    // 视觉验收辅助：冻结动作在指定包络 w（传 null 恢复）。正常玩法不受影响。
    // 视觉验收辅助：冻结飞行筹码在指定进度（0~1），传 null 恢复
    freezeFlyers: function (p) { flyerFrozen = (p == null) ? null : Math.max(0, Math.min(1, p)); },
    flyerCount: function () { return flyers.length; },
    settledCount: function () { return settledChips.length; },
    deskFxCount: function () { return deskFx.length; },
    // 渲染/镜头诊断：手机端清晰度与本人视角镜头显隐
    renderInfo: function () {
      return {
        mobile: _mobileDevice,
        dpr: (typeof window !== 'undefined' && window.devicePixelRatio) || 1,
        pixelRatio: renderer ? renderer.getPixelRatio() : null,
        drawBuffer: renderer ? [renderer.domElement.width, renderer.domElement.height] : null,
        cssSize: renderer ? [renderer.domElement.clientWidth, renderer.domElement.clientHeight] : null,
        pipReveal: pipReveal,
        pipVisible: !!(typeof document !== 'undefined' && document.getElementById('pipFrame') &&
          !document.getElementById('pipFrame').classList.contains('hidden')),
      };
    },
    // 手—筹码对位探针：返回右手/左手局部坐标 + 当前清点/码放筹码的局部坐标，供验证指尖是否落在筹码上
    chipHandProbe: function (pid) {
      const s = pid ? seats.get(pid) : null;
      if (!s) return null;
      const dfx = s._deskFx;
      const chips = dfx && dfx.chips ? dfx.chips.map(function (c) {
        return { x: +c.position.x.toFixed(3), y: +c.position.y.toFixed(3), z: +c.position.z.toFixed(3),
                 visible: !!c.visible };
      }) : [];
      let hands = null;
      if (s.hands && s.hands.left && s.hands.right) {
        hands = {
          r: { x: +s.hands.right.position.x.toFixed(3), y: +s.hands.right.position.y.toFixed(3), z: +s.hands.right.position.z.toFixed(3) },
          l: { x: +s.hands.left.position.x.toFixed(3), y: +s.hands.left.position.y.toFixed(3), z: +s.hands.left.position.z.toFixed(3) }
        };
      }
      // 正式 Rig 无代理手坐标，改用骨骼姿态验证：头俯角 + 双手骨/食指尖的世界坐标，
      // 以及右前臂/上臂角度（逐枚点触节拍随进度 w 变化）。
      let rig = null;
      if (s.person && isOfficialRig(s.person)) {
        const p = s.person;
        // 正式 Rig 旋转写在 quaternion 上（rotOfficial），不能用 rotation.x；用与坐姿基准的夹角度量
        const ang = function (n) {
          const b = p.bones && p.bones[n], ref = p.sitQ && p.sitQ[n];
          return (b && ref && b.quaternion) ? +b.quaternion.angleTo(ref).toFixed(3) : null;
        };
        const worldOf = function (n) {
          const b = p.bones && p.bones[n];
          if (!b) return null;
          p.group.updateMatrixWorld(true);
          const v = b.getWorldPosition(new T.Vector3());
          return { x: +v.x.toFixed(3), y: +v.y.toFixed(3), z: +v.z.toFixed(3) };
        };
        // 座位 group 局部坐标：筹码特效就在这一坐标系，可直接与手指尖比对距离
        const localOf = function (n) {
          const b = p.bones && p.bones[n];
          if (!b || !s.group) return null;
          s.group.updateMatrixWorld(true);
          const w = b.getWorldPosition(new T.Vector3());
          const v = s.group.worldToLocal(w);
          return { x: +v.x.toFixed(3), y: +v.y.toFixed(3), z: +v.z.toFixed(3) };
        };
        // ★ 带符号角（2026-11-28）：angleTo 是无符号夹角，对称摆动在基准值附近绝对值相同，
        //   测不出「下压/抬起」的方向差异。这里用 sitQ 的逆乘当前四元数再取 euler.x，
        //   得到相对坐姿基准的带符号旋转量（正负可辨），用于验证逐枚脉冲确实在动。
        const signedX = function (n) {
          const b = p.bones && p.bones[n], ref = p.sitQ && p.sitQ[n];
          if (!b || !ref || !b.quaternion) return null;
          const q = ref.clone().invert().multiply(b.quaternion);
          const e = new T.Euler().setFromQuaternion(q, 'XYZ');
          return +e.x.toFixed(4);
        };
        rig = {
          headX: ang('Head'),
          rUpperX: ang('RightUpperArm'), rLowerX: ang('RightLowerArm'),
          lUpperX: ang('LeftUpperArm'), lLowerX: ang('LeftLowerArm'),
          rLowerSigned: signedX('RightLowerArm'),
          lLowerSigned: signedX('LeftLowerArm'),
          rightHandW: worldOf('RightHand'), leftHandW: worldOf('LeftHand'),
          rightIndexW: worldOf('RightIndex3') || worldOf('RightIndex2'),
          rightIndexL: localOf('RightIndex3') || localOf('RightIndex2'),
          leftIndexL: localOf('LeftIndex3') || localOf('LeftIndex2'),
        };
      }
      return { style: dfx ? dfx.style : null, chips: chips, hands: hands, rig: rig,
        holdT: +(s.holdT || 0).toFixed(3),
        cardPos: s.cards ? { x: +s.cards.position.x.toFixed(3), y: +s.cards.position.y.toFixed(3), z: +s.cards.position.z.toFixed(3) } : null };
    },
    clearFlyers: function () { clearFlyers(); },
    // 验收用：按「动作起点 + tMs」确定性推进桌面筹码特效。
    //   SwiftShader 下 rAF 只有 1~2fps，靠真实等待采样会因帧数不足误判「没逐枚出来」；
    //   这里直接喂时间戳跑一遍 updateDeskFx，结果与帧率无关，可精确验证逐枚窗口。
    deskFxAt: function (pid, tMs) {
      const s = seats.get(pid);
      if (!s || !s._deskFx) return null;
      updateDeskFx(s._deskFx.startAt + (tMs || 0));
      const chips = (s._deskFx.chips || []).map(function (c) {
        return { x: +c.position.x.toFixed(3), y: +c.position.y.toFixed(3), z: +c.position.z.toFixed(3),
                 visible: !!c.visible };
      });
      return { chips: chips, visible: chips.filter(function (c) { return c.visible; }).length };
    },
    freezeAction: function (pid, kind, w, p) {
      // 清除时必须沿用上一次冻结的座位；否则 pid=null 会先清 frozenAction，
      // 再取 seat 就永远拿不到，造成手指/表情停留在上一个冻结峰值。
      const targetPid = (pid == null) ? (frozenAction && frozenAction.pid) : pid;
      const seat = targetPid ? seats.get(targetPid) : null;
      frozenAction = (pid == null) ? null : {
        pid: pid, kind: kind, w: Math.max(0, Math.min(1, w == null ? 1 : w)),
        p: (p == null) ? null : Math.max(0, Math.min(1, p))
      };
      // ★ 清除冻结时把「动作通道」一并复位。
      //   冻结分支从不写 seat.action/actionAt，所以普通分支里的
      //   `if (p >= 1 && seat.action) { seat.actionKind = '' }` 永远不会执行——
      //   actionKind 会一直停在最后一次冻结的 'look'，导致随后的「静止持牌」等
      //   `!kind` 分支全部被跳过（表现为：手抬不起来、牌捏不住，且数据看着都正常）。
      if (pid == null && seat) {
        seat.action = false; seat.actionKind = ''; seat.actionAt = 0; seat.actionDur = 0;
      }
      // 立即应用一次，避免无头/后台标签 rAF 被节流时 debug 读到上一帧
      if (seat) applyAction(seat, performance.now());
    },
    // 只读/验收：正式 GLB 手指骨骼驱动函数（供验证无累加漂移）。normal 玩法由 applyAction 内部调用。
    applyFingerBones: applyFingerBones,
    // 正式 GLB 实测采样：骨骼/表情/坐高/髋部/脚底/站起抬升，供自动化验收使用。
    rigInfo: function (pid) {
      const s = pid === 'dealer' ? dealerSeat : seats.get(pid);
      if (!s || !s.person) return null;
      const p = s.person;
      p.group.updateMatrixWorld(true);
      function localBone(name) {
        const b = p.bones && p.bones[name]; if (!b) return null;
        const v = b.getWorldPosition(new T.Vector3());
        if (s.group) s.group.worldToLocal(v);
        return { x: +v.x.toFixed(3), y: +v.y.toFixed(3), z: +v.z.toFixed(3) };
      }
      const morph = {};
      if (p.morphMeshes && p.morphMeshes[0]) {
        const m = p.morphMeshes[0];
        ['AK_25_JawOpen', 'AK_44_MouthSmileLeft', 'AK_45_MouthSmileRight', 'AK_09_EyeBlinkLeft',
         'AK_10_EyeBlinkRight', 'AK_01_BrowDownLeft', 'AK_03_BrowInnerUp', 'AK_30_MouthFrownLeft',
         'AK_21_EyeWideLeft', 'AK_38_MouthPucker', 'AK_36_MouthPressLeft',
         'AK_48_MouthUpperUpLeft'].forEach(function (n) {
          const i = m.morphTargetDictionary[n]; if (i != null) morph[n] = +m.morphTargetInfluences[i].toFixed(3);
        });
      }
      // 说话口型电平（调研落地验收用）：0 表示没说话，>0 表示正在按音节开合嘴
      morph._speakLevel = +(p._speakLevel || 0).toFixed(3);
      // 手臂/头部相对坐姿 rest 的旋转角（弧度）——用于社交动作验收
      const armAngle = function (name) {
        const b = p.bones && p.bones[name];
        if (!b || !p.sitQ || !p.sitQ[name]) return null;
        return +b.quaternion.angleTo(p.sitQ[name]).toFixed(3);
      };
      const arm = { head: armAngle('Head'), chest: armAngle('Chest'),
        lUpper: armAngle('LeftUpperArm'), lLower: armAngle('LeftLowerArm'),
        rUpper: armAngle('RightUpperArm'), rLower: armAngle('RightLowerArm') };
      return { official: isOfficialRig(p), bones: p.boneCount || 0, morphCount: p.morphCount || 0,
        proxyHands: !!s.hands, hips: localBone('Hips'), head: localBone('Head'),
        leftFoot: localBone('LeftFoot'), rightFoot: localBone('RightFoot'),
        leftHand: localBone('LeftHand'), rightHand: localBone('RightHand'),
        arm: arm, scale: p._scale || null, standLift: p._standLift || 0,
        actionRootY: p.actionRoot ? +p.actionRoot.position.y.toFixed(3) : null,
        morph: morph };
    },
    // 只读：动作/捏牌验收采样——读取左右 RiggedHand 五指骨骼的实时弯曲角（弧度）。
    // 骨骼名来自 RiggedHand.create 的 map（Index1..3 / Thumb1..3 等），值为相对 bind pose 的旋转增量。
    // 验收辅助：直接写某个 morph 目标（排查「表情在远处看不出」是权重问题还是模型问题）
    setFaceRaw: function (pid, name, v) {
      const s = pid === 'dealer' ? dealerSeat : seats.get(pid);
      if (!s || !s.person || !s.person.morphMeshes) return -1;
      let hit = 0;
      s.person.morphMeshes.forEach(function (m) {
        const i = m.morphTargetDictionary[name];
        if (i != null) { m.morphTargetInfluences[i] = v; hit++; }
      });
      return hit;
    },
    // 验收辅助：列出该角色所有 morph 目标名（用于确认模型到底有哪些面部通道）
    faceTargets: function (pid) {
      const s = pid === 'dealer' ? dealerSeat : seats.get(pid);
      if (!s || !s.person || !s.person.morphMeshes) return [];
      return s.person.morphMeshes.map(function (m) {
        return { name: m.name, count: m.morphTargetInfluences ? m.morphTargetInfluences.length : 0,
          keys: m.morphTargetDictionary ? Object.keys(m.morphTargetDictionary).slice(0, 3) : [] };
      });
    },
    fingers: function (pid) {
      const s = seats.get(pid);
      const FS = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'];
      if (s && isOfficialRig(s.person)) {
        const p = s.person;
        function snapOfficial(side) {
          const o = {};
          FS.forEach(function (f) {
            o[f] = [1, 2, 3].map(function (i) {
              const b = p.bones[side + f + i];
              return b && p.sitQ ? +b.quaternion.angleTo(p.sitQ[side + f + i]).toFixed(3) : null;
            });
          });
          return o;
        }
        return { left: snapOfficial('Left'), right: snapOfficial('Right'), official: true };
      }
      if (!s || !s.hands || !s.hands.rig) return null;
      function snap(hand) {
        const bones = hand && hand.bones;
        if (!bones) return null;
        const o = {};
        FS.forEach(function (f) {
          o[f] = [1, 2, 3].map(function (i) {
            const b = bones[f + i];
            return b ? +b.rotation.x.toFixed(3) : null;
          });
        });
        o.Wrist = +bones.Wrist.rotation.x.toFixed(3);
        return o;
      }
      return { left: snap(s.hands.rig.left), right: snap(s.hands.rig.right) };
    },
    debug: function () {
      const d = debug();
      // 按需加载的角色（ensureRole）不经过 onModelsReady，lastReadyRoles 只含基础 8 人，
      // 会让验收脚本误判「新角色没加载」；这里以 Provider 实际注册表为准。
      d.readyRoles = (CP && CP.status && CP.status().registered) || lastReadyRoles;
      d.digitalHumanCount = CP && CP.status ? CP.status().digitalCount : 0;
      return d;
    },
  };
})();
