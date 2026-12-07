// 账户前端逻辑：登录/注册/筹码展示/转账/每日领取
// 与 app.js 解耦：暴露 window.Account，app.js 在 ws.onopen 调 Account.bindWs(ws) 绑定 token。
(function () {
  const $ = (id) => document.getElementById(id);
  const TOKEN_KEY = 'zjh_auth_token';
  const GUEST_KEY = 'zjh_guest_mode';   // 本标签页曾选「游客进入」→ 刷新/回大厅不再拦登录
  let account = null;   // {id, username, chips, nickname, role}
  let daily = null;
  let isAdmin = false;  // 服务端判定：用户名为「岳哥」即为管理员
  let wsRef = null;
  // 救济彩蛋：在「今日已领满」上连点 5 次，积分<50 时弹出暗号弹窗。
  let claimTaps = 0;        // 连点计数
  let claimTapTimer = null; // 1.2 秒内无新点击则清零，避免跨会话误触发

  function token() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } }
  function setToken(t) {
    try {
      if (t) { localStorage.setItem(TOKEN_KEY, t); sessionStorage.removeItem(GUEST_KEY); }
      else localStorage.removeItem(TOKEN_KEY);
    } catch (e) {}
  }
  function guestMode() { try { return sessionStorage.getItem(GUEST_KEY) === '1'; } catch (e) { return false; } }
  function setGuestMode(on) { try { if (on) sessionStorage.setItem(GUEST_KEY, '1'); else sessionStorage.removeItem(GUEST_KEY); } catch (e) {} }

  async function api(path, opts) {
    const t = token();
    const url = path + (path.indexOf('?') >= 0 ? '&token=' : '?token=') + encodeURIComponent(t);
    const r = await fetch(url, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opts || {}));
    let j;
    try { j = await r.json(); } catch (e) { j = { ok: false, error: '返回格式异常' }; }
    // 带上 HTTP 状态码：只有 401 才是「登录真的失效」，网络/云端抖动不能当成掉线
    if (j && typeof j === 'object') j._status = r.status;
    return j;
  }
  function show(id) { const e = $(id); if (e) e.classList.remove('hidden'); }
  function hide(id) { const e = $(id); if (e) e.classList.add('hidden'); }
  function msg(id, text, bad) { const e = $(id); if (e) { e.textContent = text || ''; e.style.color = bad ? '#ff9a8a' : '#8fd6a0'; } }

  // 管理员入口：仅服务端判定为管理员时显示；非管理员一律收起后台浮层
  function applyAdminView() {
    const btn = $('adminBtn');
    if (btn) btn.classList.toggle('hidden', !isAdmin);
    if (!isAdmin) hide('adminMask');
  }

  // 通知大厅：账户资料/积分变化后，重算机器人难度并刷新房间列表
  function notifyLobby() {
    if (window.__onEnterLobby) { try { window.__onEnterLobby(); } catch (e) { /* 忽略 */ } }
  }

  // 登录成功后：显示大厅、隐藏浮层、刷新账户栏、绑定 ws
  // 用户名即牌桌昵称；角色已在注册时绑定账号；登录后隐藏游客表单，展示只读账号资料卡。
  function applyLoginView() {
    hide('authMask');
    show('accountBar');
    // 账户操作区已从大厅搬到「选择玩法」页（领取/赠送/好友/商城/后台/意见箱）
    show('gsActions');
    // 登录用户：隐藏大厅游客专属的年龄勾选/昵称/角色选择
    document.querySelectorAll('.guest-only').forEach((e) => e.classList.add('hidden'));
    const card = $('accountProfileCard');
    if (card) card.classList.remove('hidden');
    const acc = account || {};
    if ($('accountName')) $('accountName').textContent = acc.username;
    if ($('accountChips')) $('accountChips').textContent = acc.chips;
    const role = acc.role || 'fan';
    if ($('profileNickname')) $('profileNickname').textContent = acc.username || '—';
    if ($('profileRoleImg')) $('profileRoleImg').src = `img/role_${role}.webp?v=3`;
    applyAdminView();
    // 同步个人中心资料卡（refresh 后也走这里，保证首屏分数是最新的）
    fillMeCard(false);
    // 登录态变化后同步意见箱权限（发表区/管理员回复框）；模块未加载时静默跳过
    if (window.Suggestion && window.Suggestion.syncPermission) window.Suggestion.syncPermission();
  }

  // 角色显示名（与 app.js 的 ROLE_NAMES 同口径；此处独立一份，避免跨模块耦合）
  const ROLE_LABELS = {
    fan: '樊哥', yue: '岳哥', aguo: '阿果', xin: '鑫哥', yang: '阳哥', dan: '丹哥', xiong: '熊五娃',
    qiang: '强哥', you: '邮哥', zheng: '正哥', hang: '航哥', lin: '林哥', sanye: '三爷',
    yaomei: '幺妹', bai: '白姐', mei: '梅姐', xiaofang: '小芳', cuihua: '翠花', lajiao: '辣椒',
  };

  // 个人中心资料卡：把账号信息填进「选择玩法」首屏
  //   hasAccount=false 且带 token（校验还没回来）时显示「加载中」，避免先闪一下「未登录」；
  //   真正登录成功后 applyLoginView() 会再次调用本函数覆盖为真实资料。
  function fillMeCard(isGuest) {
    const acc = account || {};
    const hasAccount = !!account;
    const guest = !hasAccount && !!isGuest;
    const pending = !hasAccount && !guest && !!token();
    let nick, acctLabel, chipsText, role;
    if (hasAccount) {
      role = acc.role || 'fan';
      nick = acc.nickname || acc.username || '—';
      acctLabel = acc.username || '—';
      chipsText = acc.chips != null ? acc.chips : '—';
    } else if (guest) {
      role = 'fan';
      nick = '游客'; acctLabel = '游客试玩'; chipsText = '—';
    } else {
      role = 'fan';
      nick = pending ? '加载中…' : '未登录';
      acctLabel = pending ? '正在同步账户' : '未登录';
      chipsText = pending ? '…' : '—';
    }
    if ($('gsAvatar')) $('gsAvatar').src = `img/role_${role}.webp?v=3`;
    if ($('gsNick')) $('gsNick').textContent = nick;
    if ($('gsRoleTag')) $('gsRoleTag').textContent = hasAccount ? (ROLE_LABELS[role] || '玩家') : (guest ? '游客' : '—');
    if ($('gsAcct')) $('gsAcct').textContent = acctLabel;
    if ($('gsChips')) $('gsChips').textContent = chipsText;
    // 只有真正登录后才给「领取 / 刷新 / 退出」；游客与加载中一律隐藏
    if ($('gsClaimBtn')) $('gsClaimBtn').classList.toggle('hidden', !hasAccount);
    if ($('gsLogoutBtn')) $('gsLogoutBtn').classList.toggle('hidden', !hasAccount);
    if ($('gsRefreshBtn')) $('gsRefreshBtn').classList.toggle('hidden', !hasAccount);
  }

  // ---- 玩法选择层：登录/游客试玩后先让玩家选 K线训练营 或 炸金花 ----
  function showGameSelect(isGuest, force) {
    const el = $('gameSelect');
    if (!el) return;
    // ★ 对局中刷新页面：sessionStorage 里记着座位，前端正在自动 resume 回牌桌，
    //   不要再拿玩法选择层盖住牌桌（否则玩家以为「刷新一下就被踢回大厅了」）。
    //   force=true（?me=1 从训练营退出）时无视座位记忆，直接显示个人中心。
    if (!force) {
      try { if (sessionStorage.getItem('zjh_seat')) return; } catch (e) { /* 隐私模式忽略 */ }
    }
    el.classList.remove('hidden');
    // 个人中心是独立首屏：同时收起大厅，避免两层叠在一起（DOM 上也只应有一个可见屏）
    hide('lobby');
    fillMeCard(!!isGuest);
    msg('gsHint', isGuest ? '游客试玩：K线训练营 / 虚拟币合约需登录后使用（欢乐分要存入账户）' : '');
  }
  function hideGameSelect() {
    const el = $('gameSelect');
    if (el) el.classList.add('hidden');
  }
  // 回到大厅（炸金花）：收起选择层并刷新房间列表/难度
  function enterZhajinhua() {
    hideGameSelect();
    // ★ 必须显式显示大厅：个人中心显示时会把 lobby 收起（两者是互斥的独立屏），
    //   早先依赖「lobby 初始就是可见的」只在隐藏选择层就够了，加了收起后这里必须补回来，
    //   否则点炸金花会两层都隐藏 → 一片空白。
    show('lobby');
    try { if (window.__onEnterLobby) window.__onEnterLobby(); } catch (e) { /* 忽略 */ }
  }

  function applyLogin(data) {
    account = data.account;
    isAdmin = !!data.isAdmin;
    setToken(data.token);
    if ($('nameInput')) $('nameInput').value = account.username;
    applyLoginView();
    notifyLobby();
    if (wsRef) bindWs(wsRef);
    refresh();
    showGameSelect(false);
  }

  async function refresh() {
    if (!token()) return null;
    const r = await api('/api/me', { method: 'GET' });
    // 只有 401（token 过期/账户不存在）才退回登录页；网络或云端抖动保持登录态，避免误踢下线
    if (!r.ok) { if (r._status === 401) logout(false); return null; }
    account = r.account; daily = r.daily; isAdmin = !!r.isAdmin;
    if ($('accountChips')) $('accountChips').textContent = account.chips;
    if ($('accountName')) $('accountName').textContent = account.username;
    applyLoginView();
    if ($('claimBtn')) {
      const left = (daily && daily.cap - daily.claimed) || 0;
      $('claimBtn').textContent = left > 0 ? `🎁 每日领 ${left}` : '🎁 今日已领满';
      // 领满后保持可点击：点击处理里区分「正常领取」与「救济彩蛋连点」。
      $('claimBtn').disabled = false;
      $('claimBtn').classList.toggle('claimed', left <= 0);
    }
    notifyLobby();
    return r;
  }

  function logout(clear) {
    if (clear !== false) { setToken(''); setGuestMode(false); }
    account = null; daily = null; isAdmin = false;
    hideGameSelect();
    show('authMask'); hide('accountBar'); hide('gsActions');
    // 退出后恢复游客表单，收起账号资料卡与管理后台
    document.querySelectorAll('.guest-only').forEach((e) => e.classList.remove('hidden'));
    const card = $('accountProfileCard'); if (card) card.classList.add('hidden');
    applyAdminView();
    // 退出后收起意见箱的发表区与管理员回复框（游客只读）
    if (window.Suggestion && window.Suggestion.syncPermission) window.Suggestion.syncPermission();
    if ($('authUser')) $('authUser').value = '';
    if ($('authPass')) $('authPass').value = '';
  }

  // ---- 管理后台：查看所有用户 + 修改（欢乐分/角色/重置密码）----
  // 权限由服务端 /api/admin/* 实时校验；此处仅负责展示与提交。
  let adminUsers = [];
  const ADMIN_ROLE_OPTS = [['fan', '樊哥'], ['yue', '岳哥'], ['aguo', '阿果'], ['xin', '鑫哥'],
    ['yang', '阳哥'], ['dan', '丹哥'], ['xiong', '熊五娃']];
  const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC_MAP[c]); }

  async function adminLoad() {
    msg('adminMsg', '加载中…', false);
    try {
      const r = await api('/api/admin/users', { method: 'GET' });
      if (!r.ok) { adminUsers = []; renderAdmin(); msg('adminMsg', r.error || '加载失败', true); return; }
      adminUsers = r.users || [];
      msg('adminMsg', `共 ${adminUsers.length} 个用户`, false);
      renderAdmin();
    } catch (e) { msg('adminMsg', '网络错误，请重试', true); }
  }

  function renderAdmin() {
    const tb = $('adminTbody'); if (!tb) return;
    const kw = (($('adminSearch') && $('adminSearch').value) || '').trim().toLowerCase();
    const rows = adminUsers.filter((u) => !kw || String(u.username).toLowerCase().indexOf(kw) >= 0);
    if (!rows.length) { tb.innerHTML = '<tr><td colspan="8" class="admin-empty">无匹配用户</td></tr>'; return; }
    tb.innerHTML = rows.map((u) => {
      const opts = ADMIN_ROLE_OPTS.map(([v, n]) =>
        `<option value="${v}"${v === u.role ? ' selected' : ''}>${n}</option>`).join('');
      const state = u.inGame
        ? '<span class="admin-tag busy">对局中</span>'
        : '<span class="admin-tag">空闲</span>';
      const chipsAttr = u.inGame ? ' disabled title="对局中不可改"' : '';
      return `<tr data-id="${Number(u.id)}">`
        + `<td>${Number(u.id)}</td>`
        + `<td class="admin-name">${esc(u.username)}</td>`
        + `<td><input class="admin-chips" type="number" min="0" value="${Number(u.chips) || 0}"${chipsAttr} /></td>`
        + `<td><select class="admin-role">${opts}</select></td>`
        + `<td>${Number(u.dailyClaimed) || 0}/${Number(u.dailyCap) || 0}</td>`
        + `<td>${state}</td>`
        + `<td><input class="admin-pwd" type="password" maxlength="64" placeholder="不改留空" autocomplete="new-password" /></td>`
        + `<td><div class="admin-ops">`
        + `<button type="button" class="account-btn admin-save">保存</button>`
        + (u.isAdmin
            ? `<span class="admin-tag">管理员</span>`
            : `<button type="button" class="account-btn admin-del" title="删除后不可恢复">删除</button>`)
        + `</div></td>`
        + `</tr>`;
    }).join('');
    tb.querySelectorAll('.admin-save').forEach((btn) => {
      btn.onclick = async () => {
        const tr = btn.closest('tr'); if (!tr) return;
        const id = Number(tr.getAttribute('data-id'));
        const chipsEl = tr.querySelector('.admin-chips');
        const chipsVal = chipsEl ? chipsEl.value : '';
        const roleVal = (tr.querySelector('.admin-role') || {}).value;
        const pwdEl = tr.querySelector('.admin-pwd');
        const pwdVal = pwdEl ? pwdEl.value : '';
        const patch = { id };
        if (chipsVal !== '' && !chipsEl.disabled) patch.chips = Number(chipsVal);
        if (roleVal) patch.role = roleVal;
        if (pwdVal) patch.newPassword = pwdVal;
        btn.disabled = true;
        try {
          const r = await api('/api/admin/update', { method: 'POST', body: JSON.stringify(patch) });
          if (r.ok) {
            msg('adminMsg', `已保存：${r.user.username}（欢乐分 ${r.user.chips}）`
              + (r.result && r.result.passwordReset ? '，密码已重置' : ''), false);
            const i = adminUsers.findIndex((x) => String(x.id) === String(id));
            if (i >= 0) adminUsers[i] = Object.assign(adminUsers[i], { chips: r.user.chips, role: r.user.role });
            if (pwdEl) pwdEl.value = '';
            renderAdmin();
          } else msg('adminMsg', r.error || '保存失败', true);
        } catch (e) { msg('adminMsg', '网络错误，请重试', true); }
        btn.disabled = false;
      };
    });
    // 删除账户：二次确认，不可逆。管理员账户在服务端也会被拒绝，这里先挡一道。
    tb.querySelectorAll('.admin-del').forEach((btn) => {
      btn.onclick = async () => {
        const tr = btn.closest('tr'); if (!tr) return;
        const id = Number(tr.getAttribute('data-id'));
        const row = adminUsers.find((x) => String(x.id) === String(id));
        const name = row ? row.username : ('#' + id);
        if (!window.confirm(`确定删除账户「${name}」吗？此操作不可恢复。`)) return;
        const inGame = row && row.inGame;
        if (inGame) { msg('adminMsg', '该玩家正在对局中，请等牌局结束后再删除', true); return; }
        btn.disabled = true;
        try {
          const r = await api('/api/admin/delete', { method: 'POST', body: JSON.stringify({ id }) });
          if (r.ok) {
            msg('adminMsg', `已删除账户：${name}`, false);
            adminUsers = adminUsers.filter((x) => String(x.id) !== String(id));
            renderAdmin();
          } else msg('adminMsg', r.error || '删除失败', true);
        } catch (e) { msg('adminMsg', '网络错误，请重试', true); }
        btn.disabled = false;
      };
    });
  }

  function bindWs(ws) {
    wsRef = ws;
    if (!ws || ws.readyState !== 1) return;
    if (token()) ws.send(JSON.stringify({ type: 'auth', token: token() }));
  }

  // 后台校验本地 token（不挡界面）：
  //   成功 → 正常展示账户栏；401 → 才退回登录页；网络/云端抖动 → 退避重试，绝不把玩家踢下线。
  function verifySession(attempt) {
    const retry = () => {
      if (attempt < 3) setTimeout(() => verifySession(attempt + 1), 1200 * (attempt + 1));
    };
    api('/api/me', { method: 'GET' }).then((r) => {
      if (r.ok) {
        account = r.account; isAdmin = !!r.isAdmin;
        if ($('nameInput')) $('nameInput').value = account.username;
        applyLoginView(); notifyLobby(); refresh();
        return;
      }
      if (r._status === 401) { logout(); return; }
      retry();
    }).catch(retry);
  }

  function init() {
    const mask = $('authMask');
    if (!mask) return;
    // ★ 登录闸门只在「确实没有登录态」时拦截：
    //   有 token → 先按已登录显示大厅（登录浮层立刻收起），再在后台验签；
    //   本标签页选过「游客进入」→ 也不再拦，刷新/回大厅一律直接进。
    //   旧实现要等 /api/me 返回才放手，云端慢时每次刷新都能看到登录页闪一下。
    //   进入后先显示「玩法选择」层；带 ?game=zhajinhua 表示从训练营返回，直接进炸金花大厅。
    const params = new URLSearchParams(location.search);
    const preferGame = params.get('game');
    // ?me=1：从 K线训练营 / 虚拟币合约「退出游戏」回来 → 强制进个人中心，
    // 即使 sessionStorage 里还留着炸金花座位，也不要被「续座」拦截挡住。
    const forceMe = params.get('me') === '1';
    if (forceMe) { try { sessionStorage.removeItem('zjh_seat'); } catch (e) { /* 隐私模式忽略 */ } }
    if (token()) {
      hide('authMask');
      verifySession(0);
      if (preferGame === 'zhajinhua') hideGameSelect(); else showGameSelect(false, forceMe);
    } else if (guestMode()) {
      hide('authMask');
      if (preferGame === 'zhajinhua') hideGameSelect(); else showGameSelect(true, forceMe);
    }

    // 玩法选择：K线训练营跳独立页；炸金花收起选择层进大厅
    if ($('pickTactics')) {
      // 福星战棋：单机与联机已合并为同一个游戏，进页面后再选模式；游客也能试玩
      $('pickTactics').onclick = () => { location.href = 'tactics.html'; };
    }
    // 兼容旧缓存页面里残留的「战棋联机」按钮：同样进统一游戏页，不再有第二套大厅
    if ($('pickTacticsMp')) {
      $('pickTacticsMp').onclick = () => { location.href = 'tactics.html'; };
    }
    if ($('pickKline')) {
      $('pickKline').onclick = () => {
        if (!token()) { msg('gsHint', 'K线训练营需要登录：请先注册或登录账号'); return; }
        location.href = 'kline.html';
      };
    }
    if ($('pickZhajinhua')) $('pickZhajinhua').onclick = () => enterZhajinhua();
    if ($('pickCrypto')) {
      $('pickCrypto').onclick = () => {
        if (!token()) { msg('gsHint', '虚拟币合约需要登录：请先注册或登录账号'); return; }
        location.href = 'crypto.html';
      };
    }
    if ($('pickExchange')) {
      $('pickExchange').onclick = () => {
        if (!token()) { msg('gsHint', '钻石交易所需要登录：请先注册或登录账号'); return; }
        location.href = 'exchange.html';
      };
    }
    if ($('switchGameBtn')) $('switchGameBtn').onclick = () => showGameSelect(false);

    // 个人中心快捷操作：复用大厅里已有的「每日领取 / 刷新 / 退出」逻辑，避免两套实现跑偏
    if ($('gsClaimBtn')) {
      $('gsClaimBtn').onclick = () => {
        const btn = $('claimBtn');
        if (!btn || btn.disabled) { msg('gsMeMsg', '今日已领取，或暂不可领', true); return; }
        btn.click();
        // 领取/彩蛋结果由 claimMsg 回填，这里延迟同步一次到个人中心
        // （不再预置「领取中…」：今日已领满时点击走的是救济彩蛋，不该误报领取中）
        setTimeout(() => {
          const t = ($('claimMsg') || {}).textContent || '';
          if (t) msg('gsMeMsg', t, /失败|不可|已领/.test(t));
          fillMeCard(false);
        }, 1200);
      };
    }
    if ($('gsRefreshBtn')) {
      $('gsRefreshBtn').onclick = () => {
        msg('gsMeMsg', '刷新中…');
        refresh();
        setTimeout(() => { msg('gsMeMsg', '已是最新'); fillMeCard(false); }, 900);
      };
    }
    if ($('gsLogoutBtn')) {
      $('gsLogoutBtn').onclick = () => {
        if (!window.confirm('确定退出登录吗？')) return;
        logout();
      };
    }

    const tabLogin = $('authTabLogin'), tabReg = $('authTabReg'), submit = $('authSubmit');
    let mode = 'login';
    function setMode(m) {
      mode = m;
      if (tabLogin) tabLogin.classList.toggle('active', m === 'login');
      if (tabReg) tabReg.classList.toggle('active', m === 'reg');
      if (submit) submit.textContent = m === 'login' ? '登录' : '注册并登录';
      // 注册专属资料（昵称/角色/成年确认）仅注册 tab 显示
      const extras = $('regExtras'); if (extras) extras.classList.toggle('hidden', m !== 'reg');
      msg('authMsg', '');
    }
    setMode('login');
    if (tabLogin) tabLogin.onclick = () => setMode('login');
    if (tabReg) tabReg.onclick = () => setMode('reg');

    // 注册浮层里的角色卡片：点选切换选中态；默认 fan
    let regRole = 'fan';
    const regPicker = $('regRolePicker');
    if (regPicker && regPicker.querySelectorAll) {
      regPicker.querySelectorAll('.role-card').forEach((card) => {
        card.onclick = () => {
          regRole = card.dataset.role || 'fan';
          regPicker.querySelectorAll('.role-card').forEach((c) => {
            const on = c === card;
            c.classList.toggle('is-active', on);
            c.setAttribute('aria-pressed', on ? 'true' : 'false');
          });
        };
      });
    }

    if (submit) submit.onclick = async () => {
      const u = ($('authUser') && $('authUser').value || '').trim();
      const p = ($('authPass') && $('authPass').value) || '';
      msg('authMsg', '处理中…', false);
      try {
        let body = { username: u, password: p };
        if (mode === 'reg') {
          const ageOk = !!( $('regAgeCheck') && $('regAgeCheck').checked );
          if (!ageOk) { msg('authMsg', '请先勾选「已满 18 周岁」', true); return; }
          // 注册前即时校验重名（服务端仍会二次校验兜底）
          try {
            const nr = await api('/api/names', { method: 'GET' });
            if (nr.ok && (nr.names || []).some((n) => String(n).toLowerCase() === u.toLowerCase())) {
              msg('authMsg', '该用户名已被注册，请换一个', true); return;
            }
          } catch (e) { /* 网络异常不阻断，交由服务端校验 */ }
          // 用户名即牌桌昵称，不再单独提交昵称
          body = Object.assign(body, { role: regRole, ageConfirmed: true });
        }
        const r = await api(mode === 'login' ? '/api/login' : '/api/register', {
          method: 'POST', body: JSON.stringify(body),
        });
        if (r.ok) { applyLogin(r); msg('authMsg', ''); }
        else msg('authMsg', r.error || '失败', true);
      } catch (e) { msg('authMsg', '网络错误，请重试', true); }
    };
    // 游客进入：记在 sessionStorage，本标签页内刷新/回大厅都不再拦登录
    if ($('authGuest')) $('authGuest').onclick = () => { setGuestMode(true); hide('authMask'); msg('authMsg', ''); showGameSelect(true); };

    // 每日领取 / 救济彩蛋
    if ($('claimBtn')) $('claimBtn').onclick = async () => {
      if (!token()) { msg('claimMsg', '请先登录', true); return; }
      const left = (daily && daily.cap - daily.claimed) || 0;
      if (left > 0) {
        claimTaps = 0;
        const r = await api('/api/claim', { method: 'POST', body: '{}' });
        if (r.ok) { msg('claimMsg', `已领取 ${r.grant} 分`, false); refresh(); }
        else msg('claimMsg', r.error, true);
        return;
      }
      // 已领满：连点 5 次且「净资产<50」→ 打开救济暗号弹窗。
      // 净资产由服务端统一核算：账户积分 + 虚拟币持仓权益 + 钻石股票持仓市值，前端不自行判断。
      claimTaps += 1;
      clearTimeout(claimTapTimer);
      claimTapTimer = setTimeout(() => { claimTaps = 0; }, 1200);
      if (claimTaps >= 5) {
        claimTaps = 0; clearTimeout(claimTapTimer);
        const worth = await api('/api/networth', { method: 'GET' });
        if (worth.ok && Number(worth.total) < 50) {
          show('rescueMask'); msg('rescueMsg', ''); if ($('rescueCode')) $('rescueCode').value = '';
          const inp = $('rescueCode'); if (inp) setTimeout(() => inp.focus(), 30);
        }
      }
    };
    // 救济弹窗：关闭 / 确认（暗号校验与积分门槛都在服务端）
    if ($('rescueClose')) $('rescueClose').onclick = () => hide('rescueMask');
    if ($('rescueConfirm')) $('rescueConfirm').onclick = async () => {
      const code = ($('rescueCode') && $('rescueCode').value || '').trim();
      if (!code) { msg('rescueMsg', '请输入暗号', true); return; }
      const btn = $('rescueConfirm'); if (btn) btn.disabled = true;
      msg('rescueMsg', '验证中…', false);
      try {
        const r = await api('/api/rescue', { method: 'POST', body: JSON.stringify({ code }) });
        if (r.ok) {
          msg('rescueMsg', '已恢复 2000 欢乐分', false);
          await refresh();
          msg('claimMsg', '救济成功：欢乐分已恢复 2000', false);
          setTimeout(() => hide('rescueMask'), 900);
        } else msg('rescueMsg', r.error || '验证失败', true);
      } catch (e) { msg('rescueMsg', '网络错误，请重试', true); }
      finally { if (btn) btn.disabled = false; }
    };
    // 转账面板展开/确认
    if ($('transferBtn')) $('transferBtn').onclick = () => {
      const p = $('transferPanel'); if (p) p.classList.toggle('hidden');
    };
    if ($('transferConfirm')) $('transferConfirm').onclick = async () => {
      if (!token()) { msg('transferMsg', '请先登录', true); return; }
      const to = ($('transferTo') && $('transferTo').value || '').trim();
      const amount = Number($('transferAmount') && $('transferAmount').value);
      const r = await api('/api/transfer', { method: 'POST', body: JSON.stringify({ toUsername: to, amount }) });
      if (r.ok) { msg('transferMsg', `赠送成功，余额 ${r.fromChips}`, false); refresh(); }
      else msg('transferMsg', r.error, true);
    };
    if ($('logoutBtn')) $('logoutBtn').onclick = () => { logout(); };

    // 刷新积分：拉最新账户信息（含筹码），随后按新积分重算机器人难度并刷新房间列表
    if ($('refreshChipsBtn')) $('refreshChipsBtn').onclick = async () => {
      if (!token()) { msg('claimMsg', '请先登录', true); return; }
      const btn = $('refreshChipsBtn');
      if (btn) btn.disabled = true;
      try {
        const r = await refresh();
        if (r) msg('claimMsg', `积分已刷新：${r.account.chips}`, false);
        else msg('claimMsg', token() ? '刷新失败，请检查网络后重试' : '登录已过期，请重新登录', true);
        // 通知大厅：按新积重算机器人难度 + 刷新房间列表
        notifyLobby();
      } finally { if (btn) btn.disabled = false; }
    };

    // 管理后台（入口仅管理员可见；每次请求服务端都会二次鉴权）
    if ($('adminBtn')) $('adminBtn').onclick = () => { show('adminMask'); adminLoad(); };
    if ($('adminClose')) $('adminClose').onclick = () => hide('adminMask');
    if ($('adminRefresh')) $('adminRefresh').onclick = () => adminLoad();
    if ($('adminSearch')) $('adminSearch').oninput = () => renderAdmin();

    // Enter 提交
    ['authUser', 'authPass'].forEach((id) => {
      const e = $(id); if (e) e.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && submit) submit.click(); });
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.Account = {
    getToken: token, bindWs: bindWs, refresh: refresh,
    getAccount: function () { return account; },
    isLogged: function () { return !!account; },
    isAdmin: function () { return !!isAdmin; },
    getProfile: function () {
      if (!account) return null;
      // 用户名即牌桌昵称
      return { nickname: account.username, role: account.role || 'fan', username: account.username };
    },
  };
})();
