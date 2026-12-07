// 炸金花（江油民间版）前端客户端
// 术语严格对齐《炸金花（江油民间版）规则文档 V1.0》第四章「下注术语」
(function () {
  const $ = (id) => document.getElementById(id);
  let ws = null;
  let myId = null;
  let roomCode = null;
  let lastState = null;       // 最近一次 game 状态
  let lastRoom = null;        // 最近一次 room 状态
  let myName = '樊哥';        // 默认昵称（选角后会被角色名覆盖，也可在输入框自定义）
  let screen = 'lobby';       // 当前界面：lobby | wait | game
  let lastPhase = null;       // 用于检测「摊牌」这一瞬，触发欢呼动画
  let lastHandNumber = 0;
  let prevPlayers = null;     // 上一帧各玩家快照，用于检测「谁刚行动」并播报语音
  let myRole = 'fan';         // 大厅选中的角色（fan / yue / aguo / xin）

  // ---------- 座位记忆（刷新页面后自动回到原牌桌） ----------
  // 旧实现 roomCode / myId 只在内存里，一刷新就丢 → 不会发 resume，
  // 而服务端还占着座位（断线宽限 5 分钟），玩家再点进房就被「该账户已在其他房间就坐」挡住。
  // 用 sessionStorage：刷新/前进后退能续上，关掉标签页自动失效（不会记一辈子）。
  const SEAT_KEY = 'zjh_seat';
  function saveSeat() {
    try {
      if (roomCode && myId) sessionStorage.setItem(SEAT_KEY, JSON.stringify({ code: roomCode, pid: myId }));
      else sessionStorage.removeItem(SEAT_KEY);
    } catch (e) { /* 隐私模式 / 存储被禁用：忽略，退化为不记忆座位 */ }
  }
  function loadSeat() {
    try {
      const raw = sessionStorage.getItem(SEAT_KEY);
      if (!raw) return;
      const o = JSON.parse(raw);
      if (o && o.code && o.pid) { roomCode = o.code; myId = o.pid; }
    } catch (e) { /* 数据损坏：忽略 */ }
  }

  let soloDifficulty = 'normal'; // 单人模式机器人难度：easy 休闲 / normal 进阶 / hard 大师
  const SOLO_DIFF_HINTS = {
    easy: '休闲：机器人常慢打、弱牌爱跟，适合练手',
    normal: '进阶：均衡打法，按牌力与赔率决策',
    hard: '大师：会诈唬、反诈唬、读你的出牌习惯并针对',
  };
  // 2026-12-05 扩充 7 → 19；必须与服务端 ROLE_IDS / db.VALID_ROLES 完全一致
  const ROLE_IDS = [
    'fan', 'yue', 'aguo', 'xin', 'yang', 'dan', 'xiong',
    'qiang', 'you', 'zheng', 'hang', 'lin', 'sanye',
    'yaomei', 'bai', 'mei', 'xiaofang', 'cuihua', 'lajiao',
  ];
  // 选角 → 玩家昵称（写入 PlayerProfile.Nickname，统一覆盖名牌 / 牌局记录 / 聊天 / 手牌栏前缀）
  const ROLE_NAMES = {
    fan: '樊哥', yue: '岳哥', aguo: '阿果', xin: '鑫哥', yang: '阳哥', dan: '丹哥', xiong: '熊五娃',
    // ── 新增 12 个：绰号沿用「姓/特征 + 哥/姐/妹」的江油江湖口径 ──
    qiang: '强哥',      // 工装男，工具腰带
    you: '邮哥',        // 快递员
    zheng: '正哥',      // 警服男
    hang: '航哥',       // 飞行员
    lin: '林哥',        // 伐木工
    sanye: '三爷',      // 老年，灰西装 + 酒红马甲
    yaomei: '幺妹',     // 女厨师
    bai: '白姐',        // 女医护
    mei: '梅姐',        // 黑西装女
    xiaofang: '小芳',   // 粉 T + 牛仔
    cuihua: '翠花',     // 绿 T + 牛仔
    lajiao: '辣椒',     // 派对风
  };

  const RANK_CHAR = { 14: 'A', 13: 'K', 12: 'Q', 11: 'J' };
  const rankChar = (r) => RANK_CHAR[r] || String(r);
  const SUIT_SYMBOL = { spade: '♠', heart: '♥', club: '♣', diamond: '♦' };

  // ★ 3D 牌桌懒初始化（2026-12-06 修「有的手机无限重载」）
  //   旧实现在脚本加载完就 Table3D.init()：于是**登录页**就要构建整个赌场
  //   （地毯/木纹贴图约 10MB + 5 个写实模型约 15MB），首屏一次性拉 31MB、堆内存 120MB+。
  //   弱内存手机（尤其微信内置浏览器）会在首屏就被系统回收 → 微信自动重载 → 又一次 31MB，
  //   表现就是「一直重复加载」，连登录都进不去。
  //   现在改成「第一次真正进牌桌时才建场景」，登录页只剩 JS/CSS/小图（约 5MB）。
  let t3dInited = false;
  let t3dTries = 0;
  // ★ 重试而不是「一次失败永久放弃」（2026-12-07 修「进牌桌没有画面」）：
  //   旧实现在调用前就把 t3dInited 置 true，而静态资源慢/脚本未就绪时
  //   window.Table3D 可能还是 undefined → init 被静默跳过 → 之后永不重试 → 整块牌桌空白，
  //   玩家只看到背景色，且控制台没有任何报错。现在改为：只有真正初始化成功才锁定，
  //   未就绪就按递增间隔重试（最多 20 次 ≈ 6 秒），失败时打印明确原因。
  function ensureTable3D() {
    if (t3dInited) return;
    if (!window.Table3D || !window.Table3D.init) {
      if (t3dTries < 20) {
        t3dTries++;
        setTimeout(ensureTable3D, t3dTries <= 5 ? 150 : 400);
      } else {
        console.error('[3D] 多次重试后 table3d.js 仍未就绪：牌桌将退化为纯 UI 展示。请检查静态资源加载。');
      }
      return;
    }
    let ok = false;
    try {
      ok = window.Table3D.init() !== false;
    } catch (e) {
      console.error('[3D] 初始化抛异常:', e);
      ok = false;
    }
    if (ok) {
      t3dInited = true;
      t3dTries = 0;
      // 3D 就绪后让宠物按当前牌局状态重新对一次，避免「先召唤、后进桌」时宠物不落地
      try {
        if (window.Pets3D && window.Pets3D.sync && window.__lastTableState) {
          window.Pets3D.sync(window.__lastTableState);
        }
      } catch (e) { /* 宠物同步失败不影响牌桌 */ }
      return;
    }
    // 失败：不锁定，稍后再试（WebGL 上下文/脚本可能尚未就绪）
    if (t3dTries < 20) {
      t3dTries++;
      setTimeout(ensureTable3D, 400);
    } else {
      console.error('[3D] 初始化持续失败，已停止重试。原因见上一条日志（window.__initErr 有堆栈）。');
    }
  }

  // 统一切换整屏界面，避免局部 show/hide 互相打架
  function showScreen(s) {
    const prev = screen;
    screen = s;
    ['lobby', 'wait', 'game'].forEach((id) => $(id).classList.toggle('hidden', id !== s));
    // 第一人称 / 语音播报只在「炸金花对局（牌桌）」里出现：
    // 这两项是牌桌上的观察与听感开关，放在登录页/个人中心/大厅只会碍事。
    document.body.classList.toggle('in-game', s === 'game');
    if (s === 'game') ensureTable3D();   // 第一次进牌桌才构建 3D 场景（登录页不再背 26MB）
    // 切屏时主动失焦：避免上一个界面的按钮仍持有焦点，被 Enter/空格「隔空触发」
    // （房主在「创建房间」上按回车后立刻进等待页，回车可能再次落到「开始游戏」上）
    try { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); } catch (e) { /* 忽略 */ }
    // ★ 每次进入大厅：按最新积重重算机器人难度 + 拉取最新房间列表
    if (s === 'lobby' && prev !== 'lobby') {
      if (window.__onEnterLobby) { try { window.__onEnterLobby(); } catch (e) { /* 忽略 */ } }
    }
  }

  // ---------- 连接与自动重连 ----------
  let reconnectTimer = null;
  let reconnectAttempts = 0;
  let manualLeave = false;   // 主动离开房间后不再自动重连
  let ignoreRoomMsgsUntil = 0;  // 退房瞬间的在途广播防护窗口（见 resetToLobby）
  let pingTimer = null;
  let lastPongAt = 0;

  function connect() {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    try {
      ws = new WebSocket(`${proto}://${location.host}`);
    } catch (e) {
      scheduleReconnect();
      return;
    }
    ws.onopen = () => {
      reconnectAttempts = 0;
      lastPongAt = Date.now();
      hide('reconnectMask');
      // ★ 账户登录态绑定：登录后用 token 把 ws 绑定到账户（进房用账户筹码）。
      //   需在 resume 之前发，保证服务端拿到账户身份。游客无 token 则跳过，兼容旧逻辑。
      if (window.Account && window.Account.bindWs) window.Account.bindWs(ws);
      // 若之前进过房间（且不是主动离开），尝试用原座位重连
      if (roomCode && myId && !manualLeave) {
        send({ type: 'resume', code: roomCode, playerId: myId });
      } else if (screen === 'lobby') {
        // 在大厅且已连上：刷新房间列表与难度（账户资料可能刚由 Account 拉取完成）
        if (window.__onEnterLobby) { try { window.__onEnterLobby(); } catch (e) { /* 忽略 */ } }
      }
      startPing();
    };
    ws.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch (err) { return; }
      if (msg.type === 'pong') { lastPongAt = Date.now(); return; }
      handleMessage(msg);
    };
    ws.onclose = () => {
      stopPing();
      if (manualLeave) return;
      // 断线：若在房间内则显示遮罩并自动重连
      if (roomCode && myId) {
        show('reconnectMask');
        $('reconnectTip').textContent = '连接已断开，正在自动重连…（座位已保留 5 分钟）';
        scheduleReconnect();
      } else {
        $('lobbyMsg').textContent = '与服务器断开，正在重连…';
        scheduleReconnect();
      }
    };
    ws.onerror = () => { /* onclose 会随后触发，统一在那里处理 */ };
  }

  // 指数退避重连：1s → 2s → 4s → 8s → 最大 10s
  function scheduleReconnect() {
    if (reconnectTimer) return;
    reconnectAttempts++;
    const delay = Math.min(1000 * Math.pow(2, Math.min(reconnectAttempts - 1, 3)), 10000);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delay);
  }

  // 应用层心跳：每 15s 发一次，超过 40s 没收到 pong 就主动重连
  function startPing() {
    stopPing();
    lastPongAt = Date.now();
    pingTimer = setInterval(() => {
      if (!ws || ws.readyState !== 1) return;
      if (Date.now() - lastPongAt > 40000) {
        // 心跳失联：主动断开并重连
        try { ws.close(); } catch (e) { /* 忽略 */ }
        return;
      }
      send({ type: 'ping' });
    }, 15000);
  }
  function stopPing() {
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
  }

  function send(o) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); }
  // 宠物模块（pet.js）用：发宠物动作 + 复用同一个全局 toast（toast 是函数声明，提升可用）
  window.__sendWs = send;
  window.__toast = function (t) { toast(t); };

  // 退出当前房间：等待页 / 牌桌内 / 结算页共用同一条流程。
  // 服务端 leaveRoomNow 会写回欢乐分、清计时器、局中弃牌、移交房主、单人房作废。
  //
  // ★ 2026-12-05 起改为「本地回大厅」，不再整页 reload：
  //   旧实现 reload 会重跑一遍启动流程，登录态要等云端 /api/me 回来才恢复，
  //   这期间登录浮层（#authMask）是默认可见的 → 玩家每次退房都以为被踢下线。
  //   现在只清掉客户端的房间状态，WebSocket 连接与登录态原样保留。
  function leaveCurrentRoom() {
    if (!roomCode && screen !== 'game' && screen !== 'wait') return;  // 防连点
    send({ type: 'leave' });
    resetToLobby();
  }

  // 返回个人信息页：先按正常流程离房（服务端写回积分），再显示个人中心。
  // 与「退出房间」的区别只是终点不同：前者停在个人信息页，后者停在大厅。
  function leaveToProfile() {
    if (!roomCode && screen !== 'game' && screen !== 'wait') {
      // 已不在房间：直接显示个人信息页
      showProfile();
      return;
    }
    send({ type: 'leave' });
    resetToLobby();
    showProfile();
  }
  function showProfile() {
    // 先拉最新余额（离房写回是异步的），再用 account.js 的正规入口展示个人中心，
    // 保证头像/昵称/积分和按钮显隐都按登录态正确刷新。
    if (window.Account && window.Account.refresh) {
      try {
        const p = window.Account.refresh();
        if (p && typeof p.then === 'function') {
          p.then(function () {
            if (window.Account.showProfile) window.Account.showProfile();
            else { const gs = document.getElementById('gameSelect'); if (gs) gs.classList.remove('hidden'); }
          }).catch(function () {
            if (window.Account.showProfile) window.Account.showProfile();
            else { const gs = document.getElementById('gameSelect'); if (gs) gs.classList.remove('hidden'); }
          });
          return;
        }
      } catch (e) {}
    }
    if (window.Account && window.Account.showProfile) window.Account.showProfile();
    else { const gs = document.getElementById('gameSelect'); if (gs) gs.classList.remove('hidden'); }
  }

  // 把客户端从房间状态整体退回大厅：清房间/牌局缓存、收掉牌桌浮层、退出第一人称。
  // 不碰 3D 场景：下一局 Table3D.render 会按新玩家 id 重建座位并 dispose 旧座位。
  const TABLE_OVERLAYS = ['emotePanel', 'emoteMask', 'phrasePanel', 'phraseMask',
    'compareBox', 'raiseBox', 'vsOverlay', 'finalOverlay', 'reconnectMask'];
  function resetToLobby() {
    roomCode = null;
    myId = null;
    saveSeat();            // 主动离场：座位记忆一并清掉，刷新后不再往旧房重连
    lastState = null;
    lastRoom = null;
    lastPhase = null;
    lastHandNumber = 0;
    prevPlayers = null;
    lastCompareSeq = 0;
    lastCompareHand = 0;
    manualLeave = false;   // 仍保持连接：大厅断线要能自动重连
    // 退房瞬间服务端可能还有「本房」广播在路上（room/game）。丢掉 3 秒，
    // 否则 renderGame / renderRoom 会把玩家又弹回牌桌或等待页。
    ignoreRoomMsgsUntil = Date.now() + 3000;
    TABLE_OVERLAYS.forEach((id) => { const el = $(id); if (el) el.classList.add('hidden'); });
    if (window.Table3D && window.Table3D.isFirstPerson && window.Table3D.isFirstPerson()) {
      window.Table3D.setFirstPerson(false);
    }
    showScreen('lobby');   // 切大厅会自动刷新房间列表与机器人难度（见 __onEnterLobby）
    toast('已离开房间');
    // 服务端离场时把桌面筹码写回账户（异步），稍等一下再刷积分，避免大厅显示旧余额
    if (window.Account && window.Account.refresh) {
      setTimeout(() => { try { window.Account.refresh(); } catch (e) { /* 忽略 */ } }, 800);
    }
  }

  function show(id) { $(id).classList.remove('hidden'); }
  function hide(id) { $(id).classList.add('hidden'); }

  function handleMessage(msg) {
    switch (msg.type) {
      case 'created':
        myId = msg.you;
        roomCode = msg.code;
        saveSeat();                // 记住座位：刷新页面后自动 resume 回这张桌
        manualLeave = false;
        ignoreRoomMsgsUntil = 0;   // 已进新房：恢复正常收包
        hide('reconnectMask');
        // 重连成功：局中/摊牌直接回牌桌，还没开局就回等待页（服务端会紧接着推送状态）
        if (msg.resumed) {
          if (msg.phase === 'playing' || msg.phase === 'showdown') {
            showScreen('game');
            toast('已重新连接');
          } else {
            showScreen('wait');
            toast('已回到房间');
          }
        } else if (msg.solo) {
          // 单人模式：服务端已立即开局并会推送 game 状态，直接进牌桌，不显示等待页
          showScreen('game');
          const dl = { easy: '休闲', normal: '进阶', hard: '大师' }[msg.difficulty] || '进阶';
          if (msg.difficultyByChips) {
            toast(`单人模式已开局 · 已按账户积分自动匹配「${dl}」难度`);
          } else {
            toast(`单人模式已开局 · 机器人难度：${dl}`);
          }
        } else if (msg.phase === 'playing' || msg.phase === 'showdown') {
          // ★ 2026-12-01 每局自由进出：局中/局间加入者直接进牌桌看当前局面，
          //   不再被塞进等待页。服务端随后推送的 game 状态里，局中加入者标记为旁观。
          showScreen('game');
          toast(msg.phase === 'playing' ? '已加入房间，本局旁观，下一局入座' : '已加入房间');
        } else {
          showScreen('wait');
        }
        break;
      case 'room':
        if (Date.now() < ignoreRoomMsgsUntil) return;   // 已退房：丢掉在途的旧房消息
        lastRoom = msg;
        renderRoom(msg);
        break;
      case 'roomList':
        renderRoomList(msg.rooms);
        break;
      case 'game':
        if (Date.now() < ignoreRoomMsgsUntil) return;   // 已退房：丢掉在途的旧房状态
        renderGame(msg.state);
        if (window.__fillEmotePanel) window.__fillEmotePanel();
        break;
      case 'system':
        appendLog('· ' + msg.message);
        break;
      case 'chat':
        appendChat(msg.name, msg.text);
        break;
      case 'whisper':
        // 好友私聊：交给 friends.js 归档到对应会话（含自己发的回显）
        if (window.Friends && window.Friends.receive) window.Friends.receive(msg);
        break;
      case 'whisperDenied':
        if (window.Friends && window.Friends.denied) window.Friends.denied(msg);
        break;
      case 'emote':
        // 其他玩家的动作/表情 → 在他身上播放（发送者本地已播，这里再播一次保持一致）
        if (window.Table3D && window.Table3D.playEmote && msg.pid) {
          const k = String(msg.kind || '');
          window.Table3D.playEmote(msg.pid, k, k.indexOf('dance') === 0 ? 9800 : 2000);
        }
        break;
      case 'petAction':
        // 宠物动作广播：房间里其他人也能看到我的宠物做动作（发送者本地已播，跳过自己）
        if (msg.action && msg.pid !== myId && window.Pet && window.Pet.playRemote) {
          window.Pet.playRemote(msg.pid, msg.action);
        }
        break;
      case 'petDenied':
        if (msg.reason === 'no_pet') toast('你还没有带上宠物：去大厅「🐾 宠物商城」买一只');
        break;
      case 'phrase':
        // 语音包广播：全场一起听到，气泡长在发送者头顶。
        // ★ 发送者本地已经播过（点击时立即播放，避免网络往返延迟），这里跳过自己，
        //   否则同一条会从头再播一次，听感上像卡了一下。
        if (msg.id && msg.pid !== myId && window.__playPhrase) {
          window.__playPhrase(msg.id, msg.pid);
        }
        break;
      case 'error':
        toast(msg.message);
        if (screen === 'wait') $('waitMsg').textContent = msg.message;
        else if (screen === 'lobby') $('lobbyMsg').textContent = msg.message;
        // 重连失败（座位失效 / 房间已散）：放弃重连，回到大厅
        if (/重连失败|房间已不存在/.test(msg.message || '')) {
          manualLeave = true;
          roomCode = null;
          myId = null;
          saveSeat();
          showScreen('lobby');
        }
        break;
    }
  }

  // ---------- 大厅 ----------

  // 喜金开关与「固定彩头」说明联动：关掉时把金额说明变暗，避免误以为仍在生效
  (function bindXiJinHint() {
    const sw = $('cfg_xiJin');
    const val = $('cfg_xiJinVal');
    if (!sw || !val) return;
    const sync = () => {
      const on = sw.checked;
      val.style.opacity = on ? '1' : '.38';
      val.style.textDecoration = on ? 'none' : 'line-through';
    };
    sw.addEventListener('change', sync);
    sync();
  })();
  function collectConfig() {
    return {
      ante: Number($('cfg_ante').value) || 1,
      blindRule: $('cfg_blindRule').value,
      maxBetBlind: Number($('cfg_maxBetBlind').value) || 5,
      maxBet: Number($('cfg_maxBet').value) || 10,
      twoThreeFiveBeatsBaozi: $('cfg_235').checked,
      flowerOverStraight: $('cfg_flower').checked,
      tieCompareSuit: $('cfg_tieSuit').checked,
      maxHands: Number($('cfg_maxHands').value) || 10,
      xiJin: $('cfg_xiJin').checked,
      startChips: Number($('cfg_startChips').value) || 200,
    };
  }

  // 登录用户：从账号资料同步昵称/角色（注册时已绑定，登录后无需再选）
  // 未登录（游客）保持大厅选择，账号资料不可用则安全降级。
  function syncFromAccount() {
    if (!window.Account || !window.Account.isLogged || !window.Account.isLogged()) return false;
    const pf = window.Account.getProfile && window.Account.getProfile();
    if (!pf) return false;
    if (pf.nickname) myName = String(pf.nickname).slice(0, 12);
    if (pf.role && ROLE_IDS.indexOf(pf.role) >= 0) myRole = pf.role;
    return true;
  }

  // 未成年人拦截：登录用户在注册时已确认，直接放行；游客需勾选「已满 18 岁」
  function requireAdult() {
    if (window.Account && window.Account.isLogged && window.Account.isLogged()) return true;
    if ($('ageCheck').checked) return true;
    const box = $('ageCheck').closest('.age-check');
    if (box) {
      box.classList.remove('shake');
      void box.offsetWidth; // 触发重绘，让动画可重复播放
      box.classList.add('shake');
    }
    toast('请先勾选「我已满 18 周岁」再进入');
    return false;
  }

  // 单人模式：难度选择（休闲/进阶/大师）
  // 登录用户由服务端按账户积分自动匹配（0-200休闲/201-500进阶/501+大师），
  // 这里只做视觉高亮与说明；游客无积分，仍可手动选。
  // ★ 每次进入大厅 / 每次刷新积分都会调用 syncSoloDifficulty() 重新计算高亮。
  function syncSoloDifficulty() {
    const diffWrap = $('soloDifficulty');
    if (!diffWrap) return;
    const highlight = (d) => {
      soloDifficulty = d;
      diffWrap.querySelectorAll('button[data-diff]').forEach((x) =>
        x.classList.toggle('active', x.getAttribute('data-diff') === d));
      const hint = $('soloDiffHint');
      if (hint) hint.textContent = SOLO_DIFF_HINTS[d] || SOLO_DIFF_HINTS.normal;
    };
    const logged = window.Account && window.Account.isLogged && window.Account.isLogged();
    if (logged) {
      const acc = window.Account.getAccount && window.Account.getAccount();
      const chips = acc && Number(acc.chips);
      if (Number.isFinite(chips)) {
        // 与服务端 solo-rules.difficultyForChips 同一分段：≤200 easy / ≤500 normal / >500 hard
        const auto = chips <= 200 ? 'easy' : (chips <= 500 ? 'normal' : 'hard');
        highlight(auto);
        const hint = $('soloDiffHint');
        if (hint) hint.textContent = `已登录 · 当前积分 ${chips}，将自动匹配「${{ easy: '休闲', normal: '进阶', hard: '大师' }[auto]}」难度`;
      }
    } else {
      // 游客：保留手动选择（默认进阶），提示可自行选择
      highlight(soloDifficulty || 'normal');
    }
  }

  // ---- 大厅房间列表（进行中的对局）----
  let lastRoomList = [];
  function requestRooms() { send({ type: 'rooms' }); }

  function renderRoomList(list) {
    const box = $('roomList');
    if (!box) return;
    lastRoomList = Array.isArray(list) ? list : [];
    if (!lastRoomList.length) {
      box.innerHTML = '<p class="room-empty">暂无房间，点「开始游戏」帮你立刻凑一桌</p>';
      return;
    }
    box.innerHTML = lastRoomList.map((r) => {
      const full = r.players >= r.max;
      const disabled = full || r.finished;
      const state = r.playing
        ? '<span class="room-state playing">🔴 对局中</span>'
        : '<span class="room-state waiting">⏳ 等待中</span>';
      const handTxt = r.hand ? `第 ${r.hand}/${r.total} 局` : `共 ${r.total} 局`;
      const label = full ? '已满员' : (r.finished ? '已结束' : (r.playing ? '旁观加入' : '加入'));
      return `<div class="room-item${disabled ? ' disabled' : ''}" data-code="${r.code}">`
        + `<div class="room-line1"><span class="room-code">${r.code}</span>${state}</div>`
        + `<div class="room-line2">`
        + `<span class="room-meta">${r.players}/${r.max} 人 · ${handTxt}${r.ante != null ? ' · 底注' + r.ante : ''}</span>`
        + `<button type="button" class="room-join"${disabled ? ' disabled' : ''}>${label}</button>`
        + `</div></div>`;
    }).join('');
    box.querySelectorAll('.room-item').forEach((el) => {
      const btn = el.querySelector('.room-join');
      if (!btn || btn.disabled) return;
      btn.onclick = () => {
        const code = el.getAttribute('data-code');
        if (!code) return;
        if (!requireAdult()) return;
        if (!syncFromAccount()) myName = ($('nameInput').value || '玩家').slice(0, 12);
        send({ type: 'join', code, name: myName, role: myRole, config: collectConfig() });
      };
    });
  }

  function bindLobby() {
    // 角色选择：点卡片切换，选中态 + aria-pressed
    const picker = $('rolePicker');
    if (picker) {
      picker.querySelectorAll('.role-card').forEach((card) => {
      card.onclick = () => {
        myRole = card.dataset.role || 'fan';
        // 指令4-8：选角即把角色名写入昵称数据源（不是只改显示）
        myName = ROLE_NAMES[myRole] || myName;
        const ni = $('nameInput'); if (ni) ni.value = myName;
        picker.querySelectorAll('.role-card').forEach((c) => {
          const on = c === card;
          c.classList.toggle('is-active', on);
          c.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
      };
      });
    }
    // 单人模式：难度按账户积分自动匹配（每次进大厅/刷新积分都会重算）
    const diffWrap = $('soloDifficulty');
    if (diffWrap) {
      diffWrap.querySelectorAll('button[data-diff]').forEach((b) => {
        b.onclick = () => {
          if (window.Account && window.Account.isLogged && window.Account.isLogged()) {
            toast('已登录：难度将按你的账户积分自动匹配，无需手动选择');
            return;
          }
          soloDifficulty = b.getAttribute('data-diff') || 'normal';
          diffWrap.querySelectorAll('button[data-diff]').forEach((x) =>
            x.classList.toggle('active', x === b));
          const hint = $('soloDiffHint');
          if (hint) hint.textContent = SOLO_DIFF_HINTS[soloDifficulty] || SOLO_DIFF_HINTS.normal;
        };
      });
      syncSoloDifficulty();
    }
    // 房间列表：刷新按钮
    if ($('refreshRoomsBtn')) $('refreshRoomsBtn').onclick = () => requestRooms();
    requestRooms();
    // 单人模式：一人对战机器人庄家，立即开局，沿用当前家规与 3D 牌桌
    if ($('soloBtn')) $('soloBtn').onclick = () => {
      if (!requireAdult()) return;
      // 登录用户用账号资料；游客沿用大厅昵称输入
      if (!syncFromAccount()) myName = ($('nameInput').value || '玩家').slice(0, 12);
      send({ type: 'solo', name: myName, role: myRole, botRole: 'xiong',
        difficulty: soloDifficulty, config: collectConfig() });
    };
    $('quickBtn').onclick = () => {
      if (!requireAdult()) return;
      // 登录用户用账号资料；游客沿用大厅昵称输入
      if (!syncFromAccount()) myName = ($('nameInput').value || '玩家').slice(0, 12);
      // 「开始游戏」：优先坐进还没开局的房；没有就新建一间「自动开局房」，
      // 服务端坐满 2 人即开第一局（wantHost=true），不会像以前那样进去后一直等着。
      send({ type: 'quickPlay', name: myName, role: myRole, config: collectConfig() });
    };
    // 「快速开始」：只负责找位置，不开局——进了等待房要点「开始游戏」，
    // 进了局中房则本局旁观、下一局入座。留给「想先坐下等人」的玩家用。
    if ($('quickJoinBtn')) $('quickJoinBtn').onclick = () => {
      if (!requireAdult()) return;
      if (!syncFromAccount()) myName = ($('nameInput').value || '玩家').slice(0, 12);
      send({ type: 'quickJoin', name: myName, role: myRole, config: collectConfig() });
    };
    $('createBtn').onclick = () => {
      if (!requireAdult()) return;
      // 登录用户用账号资料；游客沿用大厅昵称输入
      if (!syncFromAccount()) myName = ($('nameInput').value || '玩家').slice(0, 12);
      send({ type: 'create', name: myName, role: myRole, config: collectConfig() });
    };
    $('joinBtn').onclick = () => {
      if (!requireAdult()) return;
      const code = ($('codeInput').value || '').trim().toUpperCase();
      // 登录用户用账号资料；游客沿用大厅昵称输入
      if (!syncFromAccount()) myName = ($('nameInput').value || '玩家').slice(0, 12);
      if (code.length !== 4) { toast('请输入 4 位房间号'); return; }
      send({ type: 'join', name: myName, role: myRole, code });
    };
    toggleMusic();
  }

  function toggleMusic() {
    // 音乐按钮三态循环：舒缓 → 摇滚 → 关闭 → 舒缓…
    const CM = window.CasinoMusic;
    const LABEL = { calm: '🎵 舒缓', rock: '🔊 摇滚', off: '🔇 关闭' };
    const label = (mode) => LABEL[mode] || '🔊 音乐';
    const refresh = () => {
      if (!$('musicBtn')) return;
      if (CM && typeof CM.mode === 'function') $('musicBtn').textContent = label(CM.mode());
      else $('musicBtn').textContent = '🔊 音乐';
    };
    refresh();
    if (CM && CM.autoStart) CM.autoStart();
    $('musicBtn').onclick = () => {
      if (!CM) return;
      CM.toggle();
      refresh();
    };
  }

  // 开始按钮：只有房主 + 满 2 人时才出现；出现后 700ms 内不接受点击。
  // 目的：挡住「创建房间」的双击/触摸幽灵点击正好落在刚出现的「开始游戏」上，
  // 造成「建房后有时会自动开局」的错觉（服务端也已加创建后冷却）。
  let startBtnArmed = false;
  let startBtnReadyAt = 0;
  let againBtnArmed = false;
  let againBtnReadyAt = 0;
  function updateStartBtn(isHost, count) {
    const btn = $('startBtn');
    if (!isHost || count < 2) {
      hide('startBtn');
      startBtnArmed = false;
      return;
    }
    if (!startBtnArmed) {
      startBtnArmed = true;
      startBtnReadyAt = Date.now() + 700;
      btn.disabled = true;
      setTimeout(() => { btn.disabled = false; }, 700);
    }
    btn.title = `房间内 ${count} 人，点击开始本局`;
    show('startBtn');
  }

  // ---------- 等待房间 ----------
  function renderRoom(msg) {
    lastRoom = msg;
    // 关键：服务端在每次操作后都会补发 room 消息（用于刷新玩家列表）。
    // 若此时正在牌桌内，绝不能切回等待界面，否则玩家会被「弹出去」。
    if (screen !== 'game') showScreen('wait');

    $('roomCode').textContent = msg.code;
    const isHost = msg.you === msg.hostId;
    // 明确告知开局方式：快速开局房 = 凑满 2 人自动开；普通房 = 等房主点「开始游戏」。
    // （有玩家以为「第二个人进来就自动开始」是 bug，其实是用了「开始游戏（快速匹配）」）
    const hintEl = $('waitHint');
    if (hintEl) {
      hintEl.textContent = msg.autoStart
        ? '快速开局房 · 凑满 2 人自动开始'
        : (isHost ? '把房间号发给好友 · 你是房主，点「开始游戏」开局' : '把房间号发给好友 · 等房主点「开始游戏」');
    }
    const roomPlayers = (msg.players || []).filter((p) => !p.left);
    updateStartBtn(isHost, roomPlayers.length);
    // 配置摘要
    const c = msg.config || {};
    const ruleA = c.blindRule === 'B' ? '暗=明½' : '暗=明2倍';
    $('roomCfg').innerHTML =
      `<div class="cfg-summary">底注 ${c.ante} · 暗注${ruleA} · 闷牌封顶 ${c.maxBetBlind || 5} 分 · 明注封顶 ${c.maxBet} 分` +
      ` · 手数封顶 ${c.maxHands}` +
      ` · 235吃豹子${c.twoThreeFiveBeatsBaozi ? '开' : '关'} · 金花>顺子${c.flowerOverStraight ? '开' : '关'}` +
      ` · 平局比花色${c.tieCompareSuit ? '开' : '关'} · 喜金${c.xiJin ? '开（首轮闷牌 · 豹子10/顺金5 每人）' : '关'} · 起始 ${c.startChips}</div>`;
    // 玩家列表
    const list = $('playerList');
    list.innerHTML = '';
    msg.players.forEach((p) => {
      const div = document.createElement('div');
      div.className = 'pl' + (p.id === msg.you ? ' me' : '') + (p.id === msg.hostId ? ' host' : '');
      div.textContent = `${p.name}${p.id === msg.hostId ? '（房主）' : ''} · ${p.chips} 欢乐分`;
      list.appendChild(div);
    });
    $('startBtn').onclick = () => {
      if (Date.now() < startBtnReadyAt) return;   // 冷却期内忽略（防幽灵点击）
      send({ type: 'start' });
    };
    // 离开房间：通知服务端立即移除（不再走掉线宽限期）
    $('leaveBtn').onclick = leaveCurrentRoom;
    if ($('waitBackProfileBtn')) $('waitBackProfileBtn').onclick = leaveToProfile;
  }

  // ---------- 比牌结果：左右 VS 放大对决画面 ----------
  // ★ 必须同时校验「局号一致」：仅凭 seq 变化判定会把服务端残留的上一局比牌结果
  //   （或新客户端 lastCompareSeq=0 收到任意广播）误判为本局发生了比牌，
  //   在「全下后下家点跟注」这种普通广播时弹出比牌 VS 画面（用户报的「跟注触发比牌效果」）。
  let lastCompareSeq = 0;
  let lastCompareHand = 0;

  function renderCompareOverlay(cmp) {
    if (!cmp) return;
    const L = $('vsLeft');
    const R = $('vsRight');

    // 名称与标签
    $('vsLeftName').textContent = cmp.initiatorName;
    $('vsRightName').textContent = cmp.targetName;
    $('vsPot').textContent = cmp.pot ? `底池 ${cmp.pot} 分` : '';

    const leftWon = cmp.winnerId === cmp.initiatorId;
    const rightWon = cmp.winnerId === cmp.targetId;
    $('vsLeftTag').textContent = leftWon ? '胜' : '负';
    $('vsLeftTag').className = 'vs-tag ' + (leftWon ? 't-win' : 't-lose');
    $('vsRightTag').textContent = rightWon ? '胜' : '负';
    $('vsRightTag').className = 'vs-tag ' + (rightWon ? 't-win' : 't-lose');

    L.classList.toggle('is-winner', leftWon);
    L.classList.toggle('is-loser', !leftWon);
    R.classList.toggle('is-winner', rightWon);
    R.classList.toggle('is-loser', !rightWon);

    // 牌面：只有参与比牌的双方能看到（文档第六章：只两人亮牌）
    const showHands = !!(cmp.initiatorHand && cmp.targetHand);
    $('vsLeftCards').innerHTML = showHands
      ? cmp.initiatorHand.map((c) => cardHTML(c, true)).join('')
      : '<div class="card back"></div><div class="card back"></div><div class="card back"></div>';
    $('vsRightCards').innerHTML = showHands
      ? cmp.targetHand.map((c) => cardHTML(c, true)).join('')
      : '<div class="card back"></div><div class="card back"></div><div class="card back"></div>';

    $('vsLeftType').textContent = cmp.initiatorType || '';
    $('vsRightType').textContent = cmp.targetType || '';

    // ★ 决胜比牌 / 自动摊牌：本局已结束，牌面对全场公开，标题与说明都明确标注
    const isFinal = !!cmp.final;
    const isAuto = !!cmp.auto;
    if ($('vsTitle')) {
      $('vsTitle').textContent = isAuto
        ? '自动开牌 · 比牌结果'
        : (isFinal ? '比牌（开）结果 · 本局决胜' : '比牌（开）结果');
    }

    // 结果文案（获胜提示语：居中，左右两侧紧贴双方牌）
    const tieNote = cmp.tie ? '<span class="note">牌型点数完全相同 —— 主动发起方判负</span>' : '';
    // 自动摊牌可能是多家（手数封顶），不能写成「最后两家」；说明全场亮牌与本局结束即可。
    const finalNote = isAuto
      ? '<span class="note">手数封顶自动开牌 · 全场亮牌（本局结束）</span>'
      : (isFinal ? '<span class="note">最后两家比牌 · 双方亮牌（全场可见）</span>' : '');
    $('vsResult').innerHTML =
      `<b>${cmp.winnerName}</b> 胜${tieNote}` +
      finalNote +
      (showHands && !isFinal ? '' : (isFinal ? '' : '<span class="note">（比牌只两人亮牌，其他玩家看不到牌面）</span>'));

    // 牌桌上同步演一遍：荷官抬手示意 + 比牌双方对峙
    if (window.Table3D && window.Table3D.compareFx) {
      window.Table3D.compareFx(cmp.initiatorId, cmp.targetId);
    }

    show('vsOverlay');
  }

  // ---------- 房间结算画面（打满 16 局后弹出全体欢乐分排名） ----------
  let lastFinalHand = 0;
  function renderFinalBoard(state) {
    if (!state || !Array.isArray(state.standings) || !state.standings.length) return;
    const startChips = (state.config && state.config.startChips) || 200;
    const total = state.maxRounds || 16;
    const board = $('finalBoard');
    if (!board) return;
    board.innerHTML = '';
    state.standings.forEach(function (p, i) {
      const delta = p.chips - startChips;
      const row = document.createElement('div');
      row.className = 'final-row'
        + (p.id === state.yourId ? ' is-me' : '')
        + (i === 0 ? ' is-champion' : '');

      const rank = document.createElement('div');
      rank.className = 'final-rank';
      rank.textContent = i === 0 ? '冠' : String(p.rank || i + 1);

      const name = document.createElement('div');
      name.className = 'final-name';
      name.appendChild(document.createTextNode(p.name));
      if (i === 0) {
        const t = document.createElement('span'); t.className = 'tag'; t.textContent = '冠军';
        name.appendChild(t);
      }
      if (p.id === state.yourId) {
        const t = document.createElement('span'); t.className = 'tag'; t.textContent = '我';
        name.appendChild(t);
      }

      const chips = document.createElement('div');
      chips.className = 'final-chips';
      chips.textContent = p.chips + ' 分';

      const dl = document.createElement('div');
      dl.className = 'final-delta ' + (delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat');
      dl.textContent = (delta > 0 ? '+' : '') + delta;

      row.appendChild(rank); row.appendChild(name); row.appendChild(chips); row.appendChild(dl);
      board.appendChild(row);
    });

    if ($('finalRounds')) $('finalRounds').textContent = '共 ' + total + ' 局 · 起始 ' + startChips + ' 分';
    const me = state.standings.find(function (p) { return p.id === state.yourId; });
    if ($('finalMe')) {
      $('finalMe').innerHTML = me
        ? '你在本房间排名第 <b>' + me.rank + '</b>，最终 <b>' + me.chips + '</b> 欢乐分（'
          + (me.chips - startChips >= 0 ? '+' : '') + (me.chips - startChips) + '）。'
        : '';
    }
    show('finalOverlay');
  }

  // 16 局结束后「全员准备开新一轮」：结算浮层与操作台两处按钮同步状态。
  // 服务端每次广播 game 都会带 needReady / readyPlayers，这里逐帧刷新进度。
  function renderReadyUI(state) {
    const needReady = !!state.needReady;
    const readyList = Array.isArray(state.readyPlayers) ? state.readyPlayers : [];
    const total = (state.readyTotal != null ? state.readyTotal
      : (state.players || []).filter((p) => !p.left).length);
    const meReady = readyList.indexOf(state.yourId) >= 0;
    const progress = $('readyProgress');
    if (progress) {
      if (needReady) {
        progress.innerHTML = '已准备 <b>' + readyList.length + '/' + total + '</b> 人'
          + (meReady ? ' · 你已准备，等待其他玩家' : ' · 点击「准备开始」加入新一轮');
        show('readyProgress');
      } else hide('readyProgress');
    }
    ['readyBtn', 'dockReadyBtn'].forEach(function (id) {
      const b = $(id);
      if (!b) return;
      if (!needReady) { hide(id); return; }
      b.disabled = meReady;
      b.textContent = meReady ? '已准备，等待中…' : '准备开始';
      show(id);
    });
  }

  // ---------- 游戏 ----------
  function cardHTML(card, faceUp) {
    // 暗牌（未看牌）时服务端下发 null，必须显示牌背
    if (!card || !faceUp) return '<div class="card back"></div>';
    const red = card.red ? ' red' : '';
    const sym = SUIT_SYMBOL[card.suit];
    return `<div class="card${red} faceup">
      <span class="corner">${rankChar(card.rank)}${sym}</span>
      <span class="suit-big">${sym}</span>
    </div>`;
  }

  // ---------- 手机端（≤760px）画面外信息条 ----------
  // 底池 / 单注 / 轮次 / 牌局 / 手数 → 画面外正上方（#mHudTop）
  // 本人昵称 / 明注状态 / 已投 / 余额 / 牌型 → 画面外正下方（#mHudBottom）
  // 桌面端这两个容器是 display:none，画面内的 .center-info / .my-area 仍按原样渲染，
  // 所以这里写值对电脑端零影响；同一份 state 两处同步，不存在数据漂移。
  function syncMobileHud(state, me, myEvalType) {
    const setT = (id, v) => { const el = $(id); if (el) el.textContent = v; };
    setT('mPot', state.pot);
    setT('mCurBet', state.currentBet);
    setT('mCurRound', String(state.roundNo || 1));
    setT('mCurHandNo', String(state.handNumber || 1));
    setT('mMaxRounds', String(state.maxRounds || (state.config && state.config.maxRounds) || 16));
    setT('mCurHands', me ? me.betCount : 0);
    setT('mMaxHands', (state.config && state.config.maxHands) || 10);
    setT('mMyName', myName);
    setT('mMyCommitted', me ? me.committedChips : 0);
    setT('mMyChips', me ? me.chips : 0);

    const badge = $('mMyBadge');
    if (badge) {
      const kind = !me ? 'none' : me.folded ? 'folded' : me.allIn ? 'allin' : me.looked ? 'looked' : 'dark';
      badge.textContent = !me ? '观战' : me.folded ? '弃牌' : me.allIn ? '全下' : me.looked ? '明注' : '闷牌';
      badge.className = 'm-me-badge'
        + (kind === 'looked' ? ' is-looked' : kind === 'allin' ? ' is-allin' : kind === 'folded' ? ' is-folded' : '');
    }
    const type = $('mMyType');
    if (type) type.textContent = myEvalType || '';

    // 手机端手牌条：与 3D 捏牌同源数据；未看牌时显示牌背（暗牌规则，不泄露牌面）
    const mHand = $('mMyHand');
    if (mHand) {
      const faceUp = !!me && (me.looked || state.phase === 'showdown');
      const cards = (me && me.hand) || [];
      mHand.innerHTML = cards.map((c) => cardHTML(c, faceUp)).join('');
      mHand.classList.toggle('is-empty', cards.length === 0);
    }

    const top = $('mHudTop');
    if (top) top.classList.toggle('is-turn', !!(me && me.isTurn && !me.folded && state.phase !== 'showdown'));
  }
  // 验收钩子：便于自动化脚本直接喂一份 state 验证两条信息条是否按预期落值
  window.__syncMobileHud = syncMobileHud;

  // 手机端画面缩放：＋ / － / ⟲ 三个按钮，与场景内的双指捏合同步
  // （缩放走相机轨道距离，画面是真实放大而不是拉伸位图，不会变糊）
  function bindMobileZoom() {
    const T3 = window.Table3D;
    if (!T3) return;
    const zin = $('zoomIn'), zout = $('zoomOut'), zreset = $('zoomReset');
    const sync = (z) => {
      if (zin) zin.disabled = z >= 1.44;      // 已到最大（再点无效）
      if (zout) zout.disabled = z <= 0.63;    // 已到最小
    };
    if (zin) zin.onclick = () => { if (T3.zoomBy) T3.zoomBy(1.16); };   // 倍率↑ = 画面放大
    if (zout) zout.onclick = () => { if (T3.zoomBy) T3.zoomBy(0.86); }; // 倍率↓ = 画面缩小
    if (zreset) zreset.onclick = () => { if (T3.resetZoom) T3.resetZoom(); };
    if (T3.onZoom) T3.onZoom(sync);
  }

  function renderGame(state) {
    const prev = prevPlayers;                 // 上一帧玩家快照
    const players = state.players || [];
    // 记录当前帧快照（供下一帧差分）
    prevPlayers = players.map((p) => ({ id: p.id, looked: !!p.looked, folded: !!p.folded, allIn: !!p.allIn, committed: p.committedChips || 0 }));
    lastState = state;
    // ★ 还没开局（waiting）时不切牌桌：服务端在「有人加入/离开」时也会广播一份 waiting 的
    //   game 状态，旧逻辑无条件 showScreen('game')，表现就是「创建房间后有人进来就自动开局了」
    //   （其实牌局没开，只是界面跳到了牌桌，房主连「开始游戏」都点不到）。
    if (state.phase !== 'waiting') showScreen('game');
    // 宠物（2026-12-06）：宠物面板与 3D 层需要知道「我是谁、我带了哪只」。
    // state.players 里带 pet 字段（服务端按账户出场的宠物下发），没有就是没召唤。
    window.__myPid = state.yourId || null;
    const myPetKey = ((state.players || []).find((p) => p.id === state.yourId) || {}).pet || null;
    if (window.__myPetKey !== myPetKey) {
      window.__myPetKey = myPetKey;
      if (window.Pet && window.Pet.renderPanel) window.Pet.renderPanel();
    }
    $('gcCode').textContent = roomCode;
    $('pot').textContent = state.pot;
    $('curBet').textContent = state.currentBet;
    $('curRound').textContent = String(state.roundNo || 1);
    $('maxHands').textContent = (state.config && state.config.maxHands) || 10;
    // 房间牌局进度：第 X / 16 局
    const maxRounds = state.maxRounds || (state.config && state.config.maxRounds) || 16;
    if ($('curHandNo')) $('curHandNo').textContent = String(state.handNumber || 1);
    if ($('maxRounds')) $('maxRounds').textContent = String(maxRounds);
    const me = state.players.find((p) => p.id === state.yourId);
    $('curHands').textContent = me ? me.betCount : 0;
    $('turnTag').textContent = state.phase === 'showdown' ? '本局结束' : '';

    // 3D 牌桌渲染（座位、发牌/撒币动画由 table3d.js 负责）
    if (window.Table3D) {
      window.Table3D.render(state, state.yourId);
    }


    // 我的手牌（看牌后翻面）
    const myHand = $('myHand');
    const myFaceUp = !!me && (me.looked || state.phase === 'showdown');
    const prevFaceUp = myHand.dataset.faceUp === '1';
    myHand.innerHTML = (me ? me.hand : []).map((c) => cardHTML(c, myFaceUp)).join('');
    if (myFaceUp && !prevFaceUp) {
      Array.prototype.forEach.call(myHand.querySelectorAll('.card'), (el, i) => {
        setTimeout(() => el.classList.add('flip'), i * 90);
      });
    }
    myHand.dataset.faceUp = myFaceUp ? '1' : '0';

    const myStatus = me ? (me.folded ? '弃牌（丢）' : (me.allIn ? '全下' : (me.looked ? '明注' : '闷牌'))) : '';
    // 牌型只在「已看牌 / 摊牌」后显示；闷牌（未看牌）时不泄露牌型（暗牌规则）
    const myEvalType = me && (me.looked || state.phase === 'showdown') ? me.evalType : null;
    $('myInfo').innerHTML = me
      ? `${myName} · ${myStatus} · 已投 ${me.committedChips} 分 · 余 ${me.chips} 欢乐分${myEvalType ? ' · ' + myEvalType : ''}`
      : '';
    // 手机端：把同一份数据写进「画面外」的两条信息条（容器在桌面端 display:none，无副作用）
    syncMobileHud(state, me, myEvalType);
    // 信息条文案长度会变（单行/两行），高度随之变化；画中画要让开它，所以每次渲染后重排一次。
    if (window.Table3D && window.Table3D.resizePip) window.Table3D.resizePip();

    // 操作按钮
    renderActions(state, me);

    // 比牌（开）结果 → 左右 VS 放大对决画面（每次比牌只弹一次）
    // 三重防御：① 新一局重置基线 ② 局号必须与当前局一致 ③ 序号必须是本局内递增的新事件。
    const handNo = state.handNumber || 0;
    // 旧格式（无 handNumber 字段）视为本局数据，保证向后兼容；带局号的则必须严格匹配。
    const cmpHand = (state.lastCompare && state.lastCompare.handNumber != null)
      ? state.lastCompare.handNumber : handNo;
    if (handNo !== lastCompareHand) {
      lastCompareHand = handNo;
      lastCompareSeq = 0;   // 新局基线归零；残留的跨局比牌由下方 cmpHand 校验拦截
    }
    if (state.lastCompare
      && cmpHand === handNo
      && state.lastCompare.seq > lastCompareSeq) {
      lastCompareSeq = state.lastCompare.seq;
      renderCompareOverlay(state.lastCompare);
    }

    // 记录
    if (state.log) {
      const log = $('log');
      log.innerHTML = '';
      state.log.forEach((l) => { const d = document.createElement('div'); d.textContent = l; log.appendChild(d); });
      log.scrollTop = log.scrollHeight;
    }

    // 结束 / 再来一局
    if (state.phase === 'showdown') {
      // 用服务端下发的正式赢家字段（多人摊牌时不能靠"唯一没弃牌的人"推断）
      const winnerId = state.winnerId || null;
      const winner = state.players.find((p) => p.id === winnerId);
      const iWon = !!winnerId && winnerId === state.yourId;
      $('gameOver').classList.remove('hidden');
      if (iWon) {
        $('winnerText').innerHTML = '🎉 你赢了这一局！<br><span class="sub">振臂欢呼 🎉</span>';
      } else if (winner) {
        $('winnerText').innerHTML = `🏆 ${winner.name} 赢得本局${winner.evalType ? '（' + winner.evalType + '）' : ''}`;
      } else {
        $('winnerText').textContent = '本局结束，查看各家牌型';
      }
      const host = lastRoom && lastRoom.you === lastRoom.hostId;
      // 房间打满 16 局 → 结算 + 全员准备开新一轮，不再提供房主单人「再来一局」
      const roomFinished = !!state.roomFinished;
      if (roomFinished) {
        hide('againBtn');
        $('winnerText').innerHTML += '<br><span class="sub">本房间 ' + maxRounds + ' 局已打完，等待全员准备开启新一轮</span>';
        // 弹出全体玩家欢乐分结算画面（每轮只弹一次）
        if (state.handNumber !== lastFinalHand) {
          lastFinalHand = state.handNumber;
          renderFinalBoard(state);
        }
      } else if (host) {
        // 「再来一局」同样做出现后 700ms 冷却：防止结算弹窗关闭时的那一次点击
        // 恰好落在刚出现的按钮上，导致下一局被「自动开」。
        if (!againBtnArmed) {
          againBtnArmed = true;
          againBtnReadyAt = Date.now() + 700;
          $('againBtn').disabled = true;
          setTimeout(() => { $('againBtn').disabled = false; }, 700);
        }
        show('againBtn');
      } else { againBtnArmed = false; hide('againBtn'); }

      // 首次进入摊牌 → 播放胜利欢呼动画
      if (lastPhase !== 'showdown') {
        if (window.CasinoMusic) window.CasinoMusic.win();
        if (window.Table3D) window.Table3D.celebrate(state);
        // 语音播报胜负（仅自己视角：赢了播「赢」，输了播「输」）
        if (window.Voice) {
          if (iWon) window.Voice.say('win', myDealerRole());
          else if (winner && winner.id !== state.yourId) window.Voice.say('lose', 'player');
        }
      }
    } else {
      hide('gameOver');
    }
    // 全员准备阶段：逐帧刷新准备进度与按钮（含结算浮层关闭后的操作台常驻按钮）
    renderReadyUI(state);
    lastPhase = state.phase;
    if (state.handNumber !== lastHandNumber) {
      const first = lastHandNumber === 0;
      lastHandNumber = state.handNumber;
      if (!first && state.phase === 'playing') {
        // ★ 新一局开始：收起上一局遗留的「决胜 VS 对决画面」与「房间结算板」。
        //   决胜比牌的 VS 画面默认要玩家手动点「知道了」关闭；若房主直接开下一局，
        //   这些浮层会残留并盖住新牌桌，故换局时强制清理，保证每局从干净画面开始。
        hide('vsOverlay');
        if ($('finalOverlay')) hide('finalOverlay');
        // 荷官发牌语音（首帧进入牌桌时不喊）
        if (window.Voice) window.Voice.say('deal', 'dealer');
      }
    }
    // 注：对手的 看牌/弃牌/跟注/加注/全下/比牌 的「动作动画 + 语音」统一由 table3d.diffActions
    //     依据服务端回包自动驱动（见 table3d.js），本地玩家的动作由下方按钮即时播放，避免重复。
  }

  // 按钮文案严格使用 V1.0 文档术语：
  //   看牌 / 闷（暗注） / 明注跟注 / 闷注跟注 / 跟注 / 加注 / 比牌（开） / 弃牌（丢）
  function renderActions(state, me) {
    const bar = $('actionBar');
    if (!me || state.phase !== 'playing' || !me.isTurn) {
      bar.querySelectorAll('button').forEach((b) => (b.disabled = true));
      hide('raiseBox'); hide('compareBox');
      $('raiseHint').textContent = '';
      return;
    }
    const a = me.actions || {};
    bar.querySelectorAll('button').forEach((b) => (b.disabled = false));

    $('lookBtn').disabled = !a.canLook;

    // 跟注 / 闷注 / 明注跟注 —— 按当前状态切换文案
    let callLabel;
    let callDisabled;
    if (state.currentBet === 0) {
      // 开池第一手：暗牌叫「闷（暗注）」，看牌后叫「明注」
      callLabel = me.looked ? '明注' : '闷（暗注）';
      callDisabled = false;
    } else if (a.canPass) {
      // 当前单注已跟平、无需再补分：按 V1.0 术语归入「跟注」体系
      // （次轮里这是一个独立动作，不等于「比牌」）
      // ★ 已跟平时也要区分闷牌/明牌，避免闷牌玩家看到笼统的「跟注」而误以为要开牌
      callLabel = me.looked ? '明注跟注' : '闷注跟注';
      callDisabled = false;
    } else if (a.atCap && !a.canCall) {
      // ★ 单注已到封顶 + 已跟平：仍允许「跟注」把行动权交给下家（服务端已放开 canPass）。
      //   此前这里把按钮禁用并写成「只能比牌」，叠加上「2 人局看牌方不能与闷牌方比牌」
      //   会让玩家只剩弃牌可点（用户截图反馈的死局）。现在跟注始终是可点的独立动作。
      callLabel = me.looked ? '明注跟注' : '闷注跟注';
      callDisabled = false;
    } else {
      callLabel = me.looked ? '明注跟注' : '闷注跟注';
      callDisabled = !a.canCall;
      // 闷牌跟注按暗注倍数折算：按钮上直接写明实付分，避免误解
      if (!me.looked && a.callCost != null) callLabel = `闷注跟注（${a.callCost} 分）`;
      else if (me.looked && a.callCost != null) callLabel = `明注跟注（${a.callCost} 分）`;
    }
    $('callBtn').textContent = callLabel;
    $('callBtn').disabled = callDisabled;
    $('callBtn').title = a.atCap && !a.canCall
      ? '单注已到封顶，请「比牌（开）」或「弃牌」'
      : (a.canPass
        ? '你已跟平当前单注，无需再补分；点此即「跟注」，把行动权交给下家'
        : (a.callCost != null ? `本次跟注实际付出 ${a.callCost} 欢乐分` : ''));

    $('raiseBtn').disabled = !a.canRaise;
    $('compareBtn').disabled = !a.canCompare;
    $('allinBtn').disabled = me.allIn || !a.canRaise;
    $('foldBtn').disabled = !a.canFold;
    $('compareBtn').title = a.compareHint || '';

    // 闷牌单注封顶提示 + 当前轮次 + 比牌可用性说明
    const cap = a.betCap || (state.config && state.config.maxBet) || 10;
    const blindCap = a.blindCap || (state.config && state.config.maxBetBlind) || 5;
    const maxBet = a.maxBet || (state.config && state.config.maxBet) || 10;
    const roundNo = state.roundNo || 1;
    const lines = [];
    if (!me.looked) {
      // 闷牌：按暗注倍数付费（口径B：明注下注 10 分 → 闷牌跟注只出 5 分）
      const factor = a.factor != null ? a.factor : 0.5;
      lines.push(`你当前是<b>闷牌（暗注）</b>：按<b>${a.factorName || '闷注 ½ 倍'}</b>付费，单注最多 <b>${cap} 分</b>（实付 <b>${blindCap} 分</b>）；「看牌」后转明注，可加到 <b>${maxBet} 分</b>。`);
      if (state.currentBet > 0 && a.callCost != null) {
        lines.push(`当前单注 <b>${state.currentBet} 分</b>，你跟注只需出 <b>${a.callCost} 分</b>（明注等效 ${state.currentBet} 分，${factor === 0.5 ? '闷牌只出一半' : '闷牌出双倍'}）。`);
      }
    } else {
      lines.push(`你已<b>看牌（明注）</b>：单注最多 <b>${maxBet} 分</b>；当前单注 <b>${state.currentBet} 分</b>。`);
    }
    lines.push(`当前为<b>第 ${roundNo} 轮</b>${roundNo >= 2 ? '（后续轮次，可主动比牌）' : '（首轮，只能看牌 / 跟 · 加 / 弃牌）'}。`);
    if (a.compareHint) lines.push(`<b>比牌（开）</b>暂不可用：${a.compareHint}`);
    else if (a.canCompare) {
      const cost = a.compareCost != null ? a.compareCost : 0;
      const blindTip = me.looked
        ? '你已<b>看牌（明注）</b>：只能指定一名<b>已看牌（明注）</b>的对手 PK'
        : '你是<b>闷牌</b>：<b>无需先看牌</b>，可跟<b>看牌 / 不看牌</b>的任何对手 PK，比牌时双方一起亮牌';
      lines.push(`<b>比牌（开）</b>已开放：${blindTip}，`
        + (cost > 0
          ? `本次只需补<b>本轮差额 ${cost} 分</b>（比牌不再额外收双倍费用），输家出局。`
          : `本轮已跟平，<b>无需再付</b>（比牌不再额外收双倍费用），输家出局。`));
    }
    $('raiseHint').innerHTML = lines.join('<br>');
    $('raiseAmount').max = Math.max(1, cap - state.currentBet);
  }

  // 当前本人是否为庄家 → 决定语音音色（host / player）
  function myDealerRole() {
    const s = lastState;
    if (!s) return 'player';
    const me = s.players.find((p) => p.id === s.yourId);
    return me && me.isDealer ? 'host' : 'player';
  }

  // 点按钮 → 本人立绘立即做动作（不等服务端回包；回包时 table3d 会去重）
  function playMy(kind, ms, paidOverride) {
    const st = lastState;
    if (!st || !window.Table3D || !window.Table3D.playAction) return;
    window.Table3D.playAction(st.yourId, kind, ms, paidOverride);
    // 指令4-6：动作播放期间锁定操作按钮，防止重复触发；结束后若仍是本局则恢复按钮状态
    const bar = $('actionBar');
    const me = st.players.find((p) => p.id === st.yourId);
    if (bar) bar.querySelectorAll('button').forEach((b) => (b.disabled = true));
    setTimeout(function () { if (st === lastState) renderActions(st, me); }, ms || 1200);
  }

  function bindGame() {
    // ---- 动作 / 表情面板（点击后房间其他人可见）----
    // 按钮惰性填充：Scene3D 模型加载后 emoteCatalog 才可用，收到首个 game 状态时再建。
    window.__fillEmotePanel = function () {
      if (window.__emotePanelFilled) return;
      const panel = $('emotePanel');
      if (!panel) return;
      const list = (window.Table3D && window.Table3D.emoteCatalog) ? window.Table3D.emoteCatalog() : [];
      if (!list.length) return;
      window.__emotePanelFilled = true;
      const actions = list.filter((e) => e.group === 'action');
      const chips = list.filter((e) => e.group === 'chip');
      const dances = list.filter((e) => e.group === 'dance');
      const faces = list.filter((e) => e.group === 'face');
      function fill(row, items) {
        if (!row) return;
        row.innerHTML = '';
        items.forEach((e) => {
          const b = document.createElement('button');
          b.type = 'button'; b.textContent = e.label; b.dataset.kind = e.kind;
          b.onclick = () => {
            if (!myId) { toast('请先进入房间'); return; }
            // ★ 跳舞：面板上只有一个按钮，点一次随机抽一支舞；具体跳哪支在本地先定死，
            //   再把「danceN」这个具体 kind 广播出去 —— 保证房间里所有人看到的是同一支舞，
            //   而不是各端各自随机。跳舞只作用于自己这个角色。
            let kind = e.kind;
            if (kind === 'dance') kind = 'dance' + (1 + Math.floor(Math.random() * 4));
            if (window.Table3D && window.Table3D.playEmote) {
              const ms = (kind.indexOf('dance') === 0) ? 9800 : 2000;
              window.Table3D.playEmote(myId, kind, ms);
            }
            send({ type: 'emote', kind: kind });
          };
          row.appendChild(b);
        });
      }
      fill($('emoteActions'), actions);
      fill($('emoteChips'), chips);
      fill($('emoteDances'), dances);
      fill($('emoteFaces'), faces);
    };
    const toggle = $('emoteToggle');
    // 手机端面板是底部抽屉浮层：打开时同步显示遮罩，点遮罩/✕/再点按钮都收起。
    // ★ 2026-11-29：本人视角镜头（画中画）不再常驻，改为随面板开合「带出来」——
    //   打开面板→带出镜头（并按需重排让位）；关闭面板→镜头与金框一起消失。三端统一。
    const setEmoteOpen = (open) => {
      const panel = $('emotePanel'), mask = $('emoteMask');
      if (!panel) return;
      if (open) {
        window.__fillEmotePanel();
        // 三块面板位置相同，互斥：开动作表情就收起语音包与宠物面板
        const pp = $('phrasePanel'), pm = $('phraseMask');
        if (pp && !pp.classList.contains('hidden')) { pp.classList.add('hidden'); if (pm) pm.classList.add('hidden'); }
        if ($('petPanel') && !$('petPanel').classList.contains('hidden')) {
          $('petPanel').classList.add('hidden');
          if ($('petMask')) $('petMask').classList.add('hidden');
          if (window.Pet && window.Pet.onHide) window.Pet.onHide();
        }
      }
      panel.classList.toggle('hidden', !open);
      if (mask) mask.classList.toggle('hidden', !open);
      // 镜头随面板带出/收起：setPipReveal 内部会 resizePip 让位 + 同步金框显隐
      if (window.Table3D && window.Table3D.setPipReveal) window.Table3D.setPipReveal(open);
    };
    if (toggle) toggle.onclick = () => setEmoteOpen($('emotePanel').classList.contains('hidden'));
    if ($('emoteClose')) $('emoteClose').onclick = () => setEmoteOpen(false);
    if ($('emoteMask')) $('emoteMask').onclick = () => setEmoteOpen(false);

    // ---- 赌桌语音包（动作表情旁）：50 条原创致敬台词，点击后全场广播 ----
    // 与动作表情面板互斥，避免两块面板叠在同一个位置。
    const PACK = window.PhrasePack;
    let phraseGroup = (PACK && PACK.GROUPS.length) ? PACK.GROUPS[0].key : 'allin';
    let phrasePlayingId = null;

    // 在说话者头顶飘出台词，并高亮列表中正在播的那条
    function playPhraseLocal(id, pid) {
      const p = PACK && PACK.get ? PACK.get(id) : null;
      if (!p) return;
      if (window.Phrase) window.Phrase.play(id, pid || myId);
      if (window.Table3D && window.Table3D.sayPhrase) {
        window.Table3D.sayPhrase(pid || myId, p.text, Math.max(1800, (p.dur || 3) * 1000));
      }
      phrasePlayingId = id;
      const list = $('phraseList');
      if (list) {
        list.querySelectorAll('.phrase-item').forEach((b) => b.classList.toggle('playing', b.dataset.id === id));
      }
      setTimeout(() => {
        if (phrasePlayingId !== id) return;
        phrasePlayingId = null;
        if (list) list.querySelectorAll('.phrase-item').forEach((b) => b.classList.remove('playing'));
      }, Math.max(1800, (p.dur || 3) * 1000));
    }
    // 供 WebSocket 收到广播时调用
    window.__playPhrase = playPhraseLocal;

    window.__fillPhrasePanel = function () {
      if (!PACK) return;
      const tabs = $('phraseTabs'), list = $('phraseList');
      if (!tabs || !list) return;
      if (!tabs.dataset.built) {
        tabs.dataset.built = '1';
        tabs.innerHTML = '';
        PACK.GROUPS.forEach((g) => {
          const b = document.createElement('button');
          b.type = 'button'; b.dataset.group = g.key;
          b.textContent = g.emoji + ' ' + g.label;
          b.onclick = () => { phraseGroup = g.key; renderPhraseList(); };
          tabs.appendChild(b);
        });
      }
      tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.group === phraseGroup));
      renderPhraseList();
    };

    function renderPhraseList() {
      const list = $('phraseList');
      if (!list || !PACK) return;
      list.innerHTML = '';
      const items = PACK.PHRASES.filter((p) => p.group === phraseGroup);
      items.forEach((p) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'phrase-item'; b.dataset.id = p.id;
        const ico = document.createElement('span'); ico.className = 'ph-ico'; ico.textContent = '▶';
        const txt = document.createElement('span'); txt.className = 'ph-txt'; txt.textContent = p.text;
        const dur = document.createElement('span'); dur.className = 'ph-dur'; dur.textContent = (p.dur || 0).toFixed(1) + 's';
        b.appendChild(ico); b.appendChild(txt); b.appendChild(dur);
        b.onclick = () => {
          if (!myId) { toast('请先进入房间'); return; }
          // 本地先播（零延迟），再广播；服务端会把这条转发给房间其他人
          playPhraseLocal(p.id, myId);
          send({ type: 'phrase', id: p.id });
        };
        list.appendChild(b);
      });
      const g = PACK.GROUPS.find((x) => x.key === phraseGroup);
      const foot = $('phraseFoot');
      if (foot) foot.textContent = g ? (g.label + ' · ' + items.length + ' 条 · ' + g.tip) : '';
      if (phrasePlayingId) {
        list.querySelectorAll('.phrase-item').forEach((b) => b.classList.toggle('playing', b.dataset.id === phrasePlayingId));
      }
    }

    const setPhraseOpen = (open) => {
      const panel = $('phrasePanel'), mask = $('phraseMask');
      if (!panel) return;
      if (open) {
        if ($('emotePanel') && !$('emotePanel').classList.contains('hidden')) setEmoteOpen(false);
        if ($('petPanel') && !$('petPanel').classList.contains('hidden')) {
          $('petPanel').classList.add('hidden');
          if ($('petMask')) $('petMask').classList.add('hidden');
          if (window.Pet && window.Pet.onHide) window.Pet.onHide();
        }
        window.__fillPhrasePanel();
        if (window.Phrase && window.Phrase.preload) window.Phrase.preload();
      }
      panel.classList.toggle('hidden', !open);
      if (mask) mask.classList.toggle('hidden', !open);
      if (window.Table3D && window.Table3D.setPipReveal) window.Table3D.setPipReveal(open);
    };
    const phraseToggle = $('phraseToggle');
    if (phraseToggle) phraseToggle.onclick = () => setPhraseOpen($('phrasePanel').classList.contains('hidden'));
    if ($('phraseClose')) $('phraseClose').onclick = () => setPhraseOpen(false);
    if ($('phraseMask')) $('phraseMask').onclick = () => setPhraseOpen(false);
    // 宠物面板由 pet.js 自己管开合；这里提供「开宠物时收起另外两块」的钩子
    window.__closeOtherPanels = (who) => {
      if (who !== 'pet') return;
      setEmoteOpen(false);
      if ($('phrasePanel') && !$('phrasePanel').classList.contains('hidden')) setPhraseOpen(false);
    };

    $('lookBtn').onclick = () => { playMy('look', 1760); send({ type: 'look' }); if (window.Voice) window.Voice.say('look', myDealerRole()); };
    $('callBtn').onclick = () => {
      // 本次跟注真实实付（服务端已按闷/明注倍数算好 callCost），传给筹码飞行按分数定量
      const me = lastState && lastState.players.find((p) => p.id === lastState.yourId);
      const paid = (me && me.actions && me.actions.callCost) || 0;
      playMy('call', 1180, paid);
      send({ type: 'call' });
      if (window.Voice) {
        // 闷牌（未看牌）跟注用「闷跟」台词，看牌后用「跟注」台词
        window.Voice.say(me && !me.looked ? 'callBlind' : 'call', myDealerRole());
      }
    };
    $('foldBtn').onclick = () => { playMy('fold', 1160); send({ type: 'fold' }); if (window.Voice) window.Voice.say('fold', myDealerRole()); };
    $('allinBtn').onclick = () => {
      // 全下：把本人剩余筹码全部投入，实付即当前筹码数
      const me = lastState && lastState.players.find((p) => p.id === lastState.yourId);
      playMy('allin', 1260, me ? me.chips : 0);
      send({ type: 'allin' });
      if (window.Voice) window.Voice.say('allin', myDealerRole());
    };

    $('raiseBtn').onclick = () => {
      const box = $('raiseBox');
      box.classList.toggle('hidden');
      if (!box.classList.contains('hidden')) updateRaiseCost();
      hide('compareBox');
    };
    $('raiseConfirm').onclick = () => {
      const amt = Math.max(1, Number($('raiseAmount').value) || 1);
      // 加注实付 = 加注额 × 闷/明注倍数（与 updateRaiseCost 显示口径一致）
      const me = lastState && lastState.players.find((p) => p.id === lastState.yourId);
      const cfg = (lastState && lastState.config) || {};
      const factor = me && !me.looked ? ((cfg.blindRule === 'A') ? 2 : 1)
        : ((cfg.blindRule === 'A') ? 1 : 2);
      playMy('raise', 1180, amt * factor);
      send({ type: 'raise', amount: amt });
      hide('raiseBox');
      if (window.Voice) window.Voice.say('raise', myDealerRole());
    };
    $('raiseCancel').onclick = () => hide('raiseBox');
    $('raiseAmount').oninput = updateRaiseCost;
    // 「加到封顶」快捷键
    $('raiseMaxBtn').onclick = () => {
      const me = lastState && lastState.players.find((p) => p.id === lastState.yourId);
      const a = (me && me.actions) || {};
      const cap = a.betCap || 10;
      const add = Math.max(1, cap - (lastState ? lastState.currentBet : 0));
      $('raiseAmount').value = add;
      updateRaiseCost();
    };

    $('compareBtn').onclick = () => {
      const box = $('compareBox');
      const sel = $('compareTarget');
      sel.innerHTML = '';
      const me = lastState && lastState.players.find((p) => p.id === lastState.yourId);
      const a = (me && me.actions) || {};
      // 目标由服务端下发：仅限已看牌（明注）的对手
      const targets = a.compareTargets || [];
      targets.forEach((p) => {
        const o = document.createElement('option');
        o.value = p.id; o.textContent = p.name;
        sel.appendChild(o);
      });
      if (!sel.options.length) {
        toast(a.compareHint || '当前没有可比牌（已看牌）的对手');
        return;
      }
      // 本次比牌花费 = 本轮差额（服务端计算；比牌本身不再额外收费）
      const cost = a.compareCost != null ? a.compareCost : 0;
      $('compareFee').textContent = cost > 0
        ? `本次需补本轮差额 ${cost} 分`
        : '本轮已跟平，比牌无需再付';
      box.classList.toggle('hidden');
      hide('raiseBox');
    };
    $('compareConfirm').onclick = () => {
      const t = $('compareTarget').value;
      // 比牌实付 = 本轮差额（服务端 compareCost；已跟平则为 0，走最小一注象征性抛出）
      const me = lastState && lastState.players.find((p) => p.id === lastState.yourId);
      const paid = (me && me.actions && me.actions.compareCost) || 0;
      playMy('compare', 1460, paid);
      if (t) send({ type: 'compare', targetId: t });
      hide('compareBox');
      if (window.Voice) window.Voice.say('compare', myDealerRole());
    };
    $('compareCancel').onclick = () => hide('compareBox');

    $('againBtn').onclick = () => {
      if (Date.now() < againBtnReadyAt) return;   // 冷却期内忽略（防结算弹窗关闭时的连点）
      send({ type: 'start' });
    };

    // 牌桌内 / 本局结算浮层「退出房间」：与等待页共用同一条 leave 流程，
    // 局中退出会弃牌、写回欢乐分并让房间继续，不卡住其他玩家。
    if ($('gameLeaveBtn')) $('gameLeaveBtn').onclick = leaveCurrentRoom;
    if ($('gameOverLeaveBtn')) $('gameOverLeaveBtn').onclick = leaveCurrentRoom;
    // 返回个人信息页：离房写回积分后停在个人中心
    if ($('gameBackProfileBtn')) $('gameBackProfileBtn').onclick = leaveToProfile;
    if ($('gameOverBackProfileBtn')) $('gameOverBackProfileBtn').onclick = leaveToProfile;

    // 16 局结算后「准备开始」：结算浮层与操作台两处共用同一条 ready 流程。
    const doReady = () => {
      if (!myId) { toast('请先进入房间'); return; }
      send({ type: 'ready' });
      // 本地即时反馈，服务端广播回来后由 renderReadyUI 校准
      ['readyBtn', 'dockReadyBtn'].forEach(function (id) {
        const b = $(id);
        if (b) { b.disabled = true; b.textContent = '已准备，等待中…'; }
      });
    };
    if ($('readyBtn')) $('readyBtn').onclick = doReady;
    if ($('dockReadyBtn')) $('dockReadyBtn').onclick = doReady;
    if ($('finalLeaveBtn')) $('finalLeaveBtn').onclick = leaveCurrentRoom;
    if ($('finalBackProfileBtn')) $('finalBackProfileBtn').onclick = leaveToProfile;

    // 比牌 VS 画面关闭
    $('vsClose').onclick = () => hide('vsOverlay');
    $('vsOverlay').onclick = (e) => { if (e.target === $('vsOverlay')) hide('vsOverlay'); };

    // 手机端：牌局记录/聊天侧栏折叠切换（桌面端按钮 CSS 隐藏，不生效）
    if ($('sideToggle')) {
      $('sideToggle').onclick = () => {
        const side = $('sideToggle').closest('.side');
        if (side) side.classList.toggle('open');
      };
    }

    // 房间结算画面关闭
    if ($('finalClose')) $('finalClose').onclick = () => hide('finalOverlay');
    if ($('finalOverlay')) $('finalOverlay').onclick = (e) => { if (e.target === $('finalOverlay')) hide('finalOverlay'); };

    // 聊天
    $('chatSend').onclick = sendChat;
    $('chatInput').onkeydown = (e) => { if (e.key === 'Enter') sendChat(); };

    // 语音播报三态循环（默认四川话）：四川话 → 普通话 → 关闭 → 四川话…
    // 与音乐按钮三态保持一致写法；方言/静音状态由 Voice 模块持有，这里只同步 UI。
    if ($('voiceBtn')) {
      const VOICE_LABEL = {
        sichuan:  { text: '🔊 四川话', title: '当前：四川话语音（点击切换）' },
        mandarin: { text: '🔊 普通话', title: '当前：普通话语音（点击切换）' },
        off:      { text: '🔇 关闭',   title: '当前：语音关闭（点击开启四川话）' },
      };
      const voiceMode = () => {
        if (!window.Voice) return 'sichuan';  // Voice 未加载时按默认四川话显示
        if (window.Voice.isMuted()) return 'off';
        return window.Voice.getDialect() === 'mandarin' ? 'mandarin' : 'sichuan';
      };
      const syncVoiceUI = () => {
        const m = voiceMode();
        const L = VOICE_LABEL[m];
        $('voiceBtn').textContent = L.text;
        $('voiceBtn').title = L.title;
        $('voiceBtn').classList.toggle('muted', m === 'off');
      };
      if (window.Voice) { window.Voice.setDialect('sichuan'); window.Voice.setMuted(false); }
      syncVoiceUI();
      $('voiceBtn').onclick = () => {
        if (!window.Voice) return;
        const m = voiceMode();
        if (m === 'sichuan') window.Voice.setDialect('mandarin');
        else if (m === 'mandarin') window.Voice.setMuted(true);
        else { window.Voice.setDialect('sichuan'); window.Voice.setMuted(false); }
        syncVoiceUI();
      };
    }

    // 视角切换：第三人称（全景轨道）↔ 第一人称（本人眼睛 + 左下角本人正面画中画）
    if ($('viewBtn')) {
      const syncViewUI = (fp) => {
        $('viewBtn').textContent = fp ? '👁 第一人称' : '👁 第三人称';
        $('viewBtn').classList.toggle('active', fp);
        // ★ 本人视角镜头不再随视角常驻：仅表情面板打开时才带出。
        //   金框显隐交给 Scene3D.setPipReveal 统一控制（面板开合时调用），这里只做
        //   第三人称时强制收起（第三人称本不显示画中画），避免切视角残留。
        const frame = $('pipFrame');
        const revealed = !!(window.Table3D && window.Table3D.isPipReveal && window.Table3D.isPipReveal());
        if (frame) frame.classList.toggle('hidden', !fp || !revealed);
        // 手机端：第一人称画中画在左下角，我的信息条同步上移避让（CSS 按 fp-active 调整）
        if ($('myArea')) $('myArea').classList.toggle('fp-active', fp);
        const hint = $('cameraHint');
        if (hint) hint.textContent = fp ? '第一人称 · 拖动转头 · 点「动作表情」看本人镜头' : '写实 3D 数字人 · 拖动旋转 · 滚轮缩放';
      };
      // ★ 默认第一视角：开局就坐在自己座位上以本人眼睛看牌桌（左下角画中画同步显示本人）。
      //   显式 set 一次，保证「按钮文字 / 画中画框显隐 / 相机模式」三者与真实状态一致，
      //   避免 scene3d 尚未初始化时只改了 UI 文字、相机却还是第三人称。
      if (window.Table3D && window.Table3D.setFirstPerson) window.Table3D.setFirstPerson(true);
      syncViewUI(true);
      $('viewBtn').onclick = () => {
        if (!window.Table3D || !window.Table3D.setFirstPerson) return;
        const fp = window.Table3D.setFirstPerson(!window.Table3D.isFirstPerson());
        syncViewUI(fp);
      };
    }
  }

  function updateRaiseCost() {
    if (!lastState || !lastState.config) return;
    const amt = Math.max(1, Number($('raiseAmount').value) || 1);
    const me = lastState.players.find((p) => p.id === lastState.yourId);
    if (!me) return;
    // 暗注倍数：A 暗=明 2 倍；B 暗=明 ½
    const cost = me.looked ? (lastState.config.blindRule === 'A' ? 1 : 2) : (lastState.config.blindRule === 'A' ? 2 : 1);
    const kind = me.looked ? '明注' : '闷注（暗注）';
    $('raiseCost').textContent = `${kind}：约 ${amt * cost} 欢乐分`;
  }

  function sendChat() {
    const t = $('chatInput').value.trim();
    if (!t) return;
    send({ type: 'chat', text: t });
    $('chatInput').value = '';
  }

  function appendLog(text) {
    const log = $('log');
    const d = document.createElement('div');
    d.textContent = text;
    log.appendChild(d);
    log.scrollTop = log.scrollHeight;
  }
  function appendChat(name, text) {
    const c = $('chat');
    const d = document.createElement('div');
    d.innerHTML = `<b>${name}:</b> `;
    d.appendChild(document.createTextNode(text));
    c.appendChild(d);
    c.scrollTop = c.scrollHeight;
  }
  function flash(text) {
    const m = $('lobbyMsg');
    if (m && screen === 'lobby') m.textContent = text;
  }

  // 全局浮层提示：任何界面下都能看到（不再被隐藏的界面吞掉）
  function toast(text) {
    let t = $('toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'toast';
      t.className = 'toast';
      document.body.appendChild(t);
    }
    t.textContent = text;
    t.classList.add('show');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.remove('show'), 2600);
  }

  // 启动
  // 进入大厅时（含首次加载、离开房间返回、断线回到大厅）：
  // 按最新账户积分重算机器人难度，并拉取最新房间列表。
  window.__onEnterLobby = function () {
    syncSoloDifficulty();
    requestRooms();
  };
  loadSeat();    // 刷新页面：先恢复上次的座位，connect() 里会自动发 resume 回到原牌桌
  bindLobby();
  bindGame();
  // 注意：这里**不再** Table3D.init()。3D 场景由 showScreen('game') 首次进桌时创建，
  // 避免登录页就加载 26MB 的模型与贴图（弱机会被系统回收导致反复重载）。
  bindMobileZoom();
  connect();
})();
