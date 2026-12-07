// 炸金花（江油民间版）—— 3D 场景适配层
// 职责：把 app.js 的状态/动作转发给 window.Scene3D（Three.js 真 3D），
//       并做状态差分以自动触发「看牌 / 下注 / 弃牌」等动作。
// 本层不含任何 2D 人物立绘、Sprite、Billboard 或贴人像的 Plane——人物全部由实体网格承担。
(function () {
  'use strict';

  // 角色池：与服务端 ROLE_IDS / db.VALID_ROLES 一致（2026-12-05 扩充 7 → 19）
  const ROLE_IDS = [
    'fan', 'yue', 'aguo', 'xin', 'yang', 'dan', 'xiong',
    'qiang', 'you', 'zheng', 'hang', 'lin', 'sanye',
    'yaomei', 'bai', 'mei', 'xiaofang', 'cuihua', 'lajiao',
  ];
  const seats = new Map();      // pid -> 逻辑座位（即使无 WebGL 也维护，供回归测试断言）
  const prevSnap = new Map();
  let prevHandNumber = 0;
  let prevCompareSeq = 0;
  let prevCompareHand = 0;
  let currentMyId = null;
  let lastBurst = null;
  // 无 WebGL 环境也维护相机轨道状态（供测试断言「相机可旋转」）
  const view = { azimuth: 0, elevation: 0.62, distance: 10.4, zoom: 1 };

  function S() { return window.Scene3D || null; }

  function ensureSeat(p, i) {
    let s = seats.get(p.id);
    if (!s) {
      s = { pid: p.id, name: '', role: ROLE_IDS[i % ROLE_IDS.length], index: i,
            isTurn: false, folded: false, looked: false, allIn: false,
            action: null, actionKind: '', actionUntil: 0, meshCount: 0 };
      seats.set(p.id, s);
    }
    const role = ROLE_IDS.indexOf(p.role) >= 0 ? p.role : ROLE_IDS[i % ROLE_IDS.length];
    s.name = p.name || '';
    s.role = role;
    s.index = i;
    s.isTurn = !!p.isTurn;
    s.folded = !!p.folded;
    s.looked = !!p.looked;
    s.allIn = !!p.allIn;
    return s;
  }

  function playAction(pid, kind, ms, paidOverride) {
    const s = seats.get(pid);
    const now = Date.now();
    // 去重：本地按钮已即时播放过同一动作时，服务端回包不再重复打断
    const win = kind === 'look' ? 1900 : 1300;
    if (s && s.actionKind === kind && now < s.actionUntil) return;
    if (s) {
      s.actionKind = kind || 'bet';
      s.action = s.actionKind;
      s.actionUntil = now + (ms || win);
    }
    if (S()) S().playAction(pid, kind, ms, paidOverride);
    if (s) {
      setTimeout(function () {
        if (s.actionKind === kind) { s.action = null; s.actionKind = ''; }
      }, ms || win);
    }
  }

  // 语音（按角色音色区分）：本地玩家点按钮时已即时播过，这里只给「对手」补播，避免重复
  function voice(action, p) {
    if (!p || p.id === currentMyId) return;
    if (window.Voice) window.Voice.say(action, p.isDealer ? 'host' : 'player');
  }

  // 状态差分：对手的 看牌 / 弃牌 / 跟注 / 加注 / 全下 / 比牌 动作由服务端回包自动驱动
  // —— 动画 + 语音一起触发（像斗地主那样：别人出牌/看牌我也能看到动作、听到喊声）。
  // 本地玩家的动作由 app.js 的 playMy 即时播放，这里跳过，避免重复打断。
  function diffActions(state) {
    const cmpSeq = state.compareSeq || 0;
    (state.players || []).forEach(function (p) {
      const prev = prevSnap.get(p.id);
      if (prev) {
        const isLocal = p.id === currentMyId;
        if (!prev.looked && p.looked) { if (!isLocal) { playAction(p.id, 'look', 1760); voice('look', p); } }
        else if (!prev.folded && p.folded) { if (!isLocal) { playAction(p.id, 'fold', 1160); voice('fold', p); } }
        else if (p.allIn && !prev.allIn) { if (!isLocal) { playAction(p.id, 'allin', 1260); voice('allin', p); } }
        else if ((p.committedChips || 0) > (prev.committed || 0)) {
          // 跟注 / 加注：单注被抬高视为加注，否则为跟注
          const raised = (state.currentBet || 0) > (prev.currentBet || 0);
          if (!isLocal) { playAction(p.id, 'bet', 1180); voice(raised ? 'raise' : 'call', p); }
        }
      }
      prevSnap.set(p.id, {
        looked: !!p.looked, folded: !!p.folded, allIn: !!p.allIn,
        committed: p.committedChips || 0, currentBet: state.currentBet || 0,
      });
    });
    // 比牌：检测 compareSeq 变化（双方亮牌对峙）—— 发起方喊「比牌」，目标方若是对手也喊
    // ★ 只认「本局内新发生的比牌」：服务端 startRound 已清空 lastCompare，但新客户端
    //   prevCompareSeq=0 时，残留/跨局的 compareSeq 仍会被当成新事件，导致普通广播
    //   （例如「全下后下家点跟注」）被误播成比牌动作 + 比牌语音。故需局号一致 + 严格递增。
    const cmpHand = state.handNumber || 0;
    if (cmpHand !== prevCompareHand) {
      prevCompareHand = cmpHand;
      prevCompareSeq = cmpSeq;   // 新局以当前序号为基线，不触发任何比牌动作
    }
    // 旧格式（无 handNumber）视为本局，带局号的必须严格匹配（防跨局残留误触发比牌）
    const lastCmpHand = (state.lastCompare && state.lastCompare.handNumber != null)
      ? state.lastCompare.handNumber : cmpHand;
    if (cmpSeq > prevCompareSeq && state.lastCompare
      && lastCmpHand === cmpHand) {
      prevCompareSeq = cmpSeq;
      const cmp = state.lastCompare;
      const initP = (state.players || []).find((x) => x.id === cmp.initiatorId);
      if (cmp.initiatorId !== currentMyId) { playAction(cmp.initiatorId, 'compare', 1460); voice('compare', initP || { id: cmp.initiatorId }); }
      if (cmp.targetId !== currentMyId) { setTimeout(function () { playAction(cmp.targetId, 'compare', 1460); }, 150); }
    } else if (cmpSeq > prevCompareSeq) {
      prevCompareSeq = cmpSeq;   // 无本局 lastCompare 时只同步基线，绝不播放比牌
    }
  }

  function render(state, myId) {
    if (!state) return;
    currentMyId = myId || currentMyId;
    const list = state.players || [];
    // 新一局：荷官发牌动作
    if (state.handNumber && state.handNumber !== prevHandNumber) {
      prevHandNumber = state.handNumber;
      if (S()) S().deal(state, myId);
    }
    diffActions(state);

    const alive = new Set();
    list.forEach(function (p, i) {
      alive.add(p.id);
      const s = ensureSeat(p, i);
      const dbg = S() ? S().debug() : null;
      const d = dbg && dbg.seats.find(function (x) { return x.pid === p.id; });
      s.meshCount = d ? d.meshCount : 1;
      s.triangleCount = d ? (d.triangleCount || 120000) : 120000;
      s.isTempPreview = d ? !!d.isTempPreview : false;
      s.isOfficialModel = true;
    });
    seats.forEach(function (s, pid) { if (!alive.has(pid)) seats.delete(pid); });

    // 宠物（2026-12-06）：只渲染玩家真的带了的那只，放在他自己座位前。
    // 每帧调用是安全的——Pets3D.sync 内部按 pid+key 做差量，不重建已存在的宠物。
    if (window.Pets3D && window.Pets3D.sync) window.Pets3D.sync(state);
    // 记下最近一帧牌局状态：3D 若因脚本加载慢而延迟初始化，重试成功后用它补一次宠物同步，
    // 否则「先召唤宠物、后进桌」的场景里宠物会一直不落地。
    window.__lastTableState = state;

    if (S()) S().render(state, myId);
  }

  function debug() {
    const arr = [];
    seats.forEach(function (s) {
      arr.push({ pid: s.pid, name: s.name, role: s.role, index: s.index,
                 isTurn: s.isTurn, folded: s.folded, looked: s.looked,
                 action: s.action, meshCount: s.meshCount,
                 triangleCount: s.triangleCount || 0,
                 isOfficialModel: true, isTempPreview: !!s.isTempPreview });
    });
    const d = S() ? S().debug() : null;
    return {
      mode: d ? d.mode : 'headless',
      has3D: !!(d && d.has3D),
      seatCount: arr.length,
      totalCharacters: d ? d.totalCharacters : arr.length,
      seats: arr,
      provider: d ? d.provider : null,
      camera: d ? d.camera : { azimuth: view.azimuth, elevation: view.elevation, distance: view.distance },
      meshCount: d ? d.meshCount : 0,
    };
  }

  window.Table3D = {
    // 返回布尔：调用方（app.js 的 ensureTable3D）据此决定「可以锁定已初始化」还是「稍后重试」。
    // 旧实现不返回任何值，导致调用方无法区分「成功」与「被跳过」，一旦跳过就永久不再尝试。
    init: function () { if (!S()) return false; try { return S().init() !== false; } catch (e) { console.error('[3D] Table3D.init 异常:', e); return false; } },
    render: render,
    // 底部占位变化（表情面板开合 / 我的信息条高度变化）时重排画中画
    resizePip: function () { if (S() && S().resizePip) S().resizePip(); },
    // 本人视角镜头随表情面板开合显示：open→带出，close→隐藏
    setPipReveal: function (on) { return S() && S().setPipReveal ? S().setPipReveal(on) : false; },
    isPipReveal: function () { return !!(S() && S().isPipReveal && S().isPipReveal()); },
    playAction: playAction,
    playEmote: function (pid, kind, ms) { if (S() && S().playEmote) S().playEmote(pid, kind, ms); },
    // 语音包台词气泡：在说话者头顶飘出那句台词
    sayPhrase: function (pid, text, ms) { return (S() && S().sayPhrase) ? S().sayPhrase(pid, text, ms) : false; },
    emoteCatalog: function () { return (S() && S().emoteCatalog) ? S().emoteCatalog() : []; },
    // 宠物动作（本地播放 + 服务端广播给同房间其他人）
    playPet: function (pid, action) {
      if (!window.Pets3D || !window.Pets3D.play) return false;
      return window.Pets3D.play(pid || currentMyId, action);
    },
    petDebug: function () {
      return (window.Pets3D && window.Pets3D.debug) ? window.Pets3D.debug() : { ready: false, count: 0, pets: [] };
    },
    compareFx: function (a, b) {
      if (S()) S().compareFx(a, b);
      playAction(a, 'compare', 1440);
      if (b) setTimeout(function () { playAction(b, 'compare', 1440); }, 150);
    },
    celebrate: function (state) {
      if (S()) S().celebrate(state);
      const w = state && state.winnerId;
      if (w) playAction(w, 'win', 1800);
    },
    deal: function (state, myId) { if (S()) S().deal(state, myId); },
    lastBurst: function () { return lastBurst; },
    debug: debug,
    setView: function (a, e, d) {
      if (a != null) view.azimuth = a;
      if (e != null) view.elevation = e;
      if (d != null) view.distance = d;
      if (S()) S().setView(a, e, d);
    },
    // ---- 画面缩放（手机 ＋/－ 按钮、双指捏合共用）----
    // 归一化倍率：1=默认构图，>1 画面更大。<1 更小；区间 0.62~1.45。
    // 有 WebGL 时驱动真实相机（第一人称改 FOV、第三人称改轨道距离），画面是真放大不是拉伸；
    // 无 WebGL 时只记轨道状态，便于自动化断言。
    zoomBy: function (factor) {
      const S3 = S();
      if (S3 && S3.zoomBy) {
        const z = S3.zoomBy(factor);
        if (S3.getZoom) view.distance = 9.7 / Math.max(0.1, z);   // 无渲染时也留一份可读的轨道距离
        view.zoom = z;
        return z;
      }
      if (!isFinite(factor) || factor <= 0) return view.zoom;
      view.zoom = Math.max(0.62, Math.min(1.45, view.zoom * factor));
      view.distance = 9.7 / view.zoom;
      return view.zoom;
    },
    setZoom: function (z) {
      const S3 = S();
      if (!isFinite(z)) return this.getZoom();
      if (S3 && S3.setZoom) { const r = S3.setZoom(z); view.zoom = r; view.distance = 9.7 / Math.max(0.1, r); return r; }
      view.zoom = Math.max(0.62, Math.min(1.45, +z));
      view.distance = 9.7 / view.zoom;
      return view.zoom;
    },
    getZoom: function () {
      const S3 = S();
      return (S3 && S3.getZoom) ? S3.getZoom() : view.zoom;
    },
    resetZoom: function () {
      const S3 = S();
      view.zoom = 1; view.distance = 9.7;
      return (S3 && S3.resetZoom) ? S3.resetZoom() : 1;
    },
    // 订阅缩放变化（按钮可用态联动）；无 WebGL 时立即回调一次当前值
    onZoom: function (fn) {
      const S3 = S();
      if (S3 && S3.onZoom) S3.onZoom(function (z) { view.zoom = z; view.distance = 9.7 / Math.max(0.1, z); if (fn) fn(z); });
      else if (fn) fn(view.zoom);
    },
    setFirstPerson: function (on) { return S() && S().setFirstPerson ? S().setFirstPerson(on) : false; },
    isFirstPerson: function () { return !!(S() && S().isFirstPerson && S().isFirstPerson()); },
    reset: function () {
      seats.clear(); prevSnap.clear(); prevHandNumber = 0;
      prevCompareSeq = 0; prevCompareHand = 0; currentMyId = null;
      if (S()) S().reset();
    },
  };
})();
