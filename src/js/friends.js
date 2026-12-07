// 好友系统（2026-12-06）：大厅加好友 / 好友列表（在线·游戏·积分）/ 私聊
//
// 为什么单独一个文件：
//   · 好友关系与私聊属于「社交层」，走 /api/friends* + WebSocket whisper，
//     与牌局状态机无关；独立成模块靠 window.Friends 暴露，不动 app.js 主流程。
//   · app.js 的 handleMessage 收到 whisper / whisperDenied 时转交给本模块的 receive()。
//
// 状态说明：
//   · 好友关系存在服务端 data/friends.json（四后端通用，不碰云端账户表）。
//   · 在线/游戏状态由服务端遍历 WS 连接 + accountSeat + rooms 实时算出，
//     前端只负责展示；打开面板时拉一次，之后可点「刷新」。
//   · 私聊用 WebSocket whisper：服务端只转给在线好友 + 回显给自己，
//     非好友 / 离线 / 未登录都会被拒（whisperDenied）。
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const state = {
    open: false,
    friends: [],
    chatWith: null,     // 当前私聊对象 username
    chats: {},          // username -> [{from, nickname, text, at, mine}]
    lastRefresh: 0,
  };

  function isLogged() { return !!(window.Account && window.Account.isLogged && window.Account.isLogged()); }
  function token() { return (window.Account && window.Account.getToken) ? window.Account.getToken() : ''; }
  function myName() {
    const a = (window.Account && window.Account.getAccount && window.Account.getAccount()) || {};
    return a.username || '';
  }
  function toast(t) { if (window.__toast) window.__toast(t); }
  function send(obj) { if (window.__sendWs) window.__sendWs(obj); }
  function api(path, body) {
    const url = path + (path.indexOf('?') >= 0 ? '&token=' : '?token=') + encodeURIComponent(token() || '');
    const opt = { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json' } };
    if (body !== undefined) opt.body = JSON.stringify(body);
    return fetch(url, opt).then((r) => r.json().catch(() => ({ ok: false, error: '返回格式异常' })));
  }

  // ---------------- 面板开合 ----------------
  function setOpen(on) {
    const mask = $('friendMask'), panel = $('friendPanel');
    if (!mask || !panel) return;
    state.open = !!on;
    mask.classList.toggle('hidden', !state.open);
    panel.classList.toggle('hidden', !state.open);
    if (state.open) {
      if (!isLogged()) {
        if ($('friendList')) $('friendList').innerHTML =
          '<p class="friend-empty">好友是账户功能：请先在大厅登录后再使用。</p>';
        return;
      }
      loadFriends();
    }
  }
  function toggle() { setOpen(!state.open); }

  // ---------------- 好友列表 ----------------
  function statusLabel(f) {
    if (!f.online) return { cls: 'off', text: '离线' };
    if (f.inGame) return { cls: 'play', text: '游戏中' };
    return { cls: 'on', text: '在线' };
  }
  function loadFriends() {
    api('/api/friends').then((r) => {
      if (!r.ok) { if ($('friendMsg')) $('friendMsg').textContent = r.error || '加载失败'; return; }
      state.friends = r.friends || [];
      state.lastRefresh = Date.now();
      renderList();
    }).catch(() => { if ($('friendMsg')) $('friendMsg').textContent = '网络错误，稍后重试'; });
  }
  function renderList() {
    const box = $('friendList');
    if (!box) return;
    if (!state.friends.length) {
      box.innerHTML = '<p class="friend-empty">还没有好友。用上面的搜索框找人添加吧。</p>';
      return;
    }
    box.innerHTML = state.friends.map((f) => {
      const st = statusLabel(f);
      const active = state.chatWith === f.username ? ' active' : '';
      const statusDetail = f.inGame ? '游戏中 · ' + (f.phase === 'playing' ? '牌局中' : (f.phase || '房间'))
        : (f.online ? '在线' : '离线');
      return `<div class="friend-row${active}" data-user="${esc(f.username)}">
        <div class="friend-ava">${esc((f.nickname || f.username || '?').charAt(0))}</div>
        <div class="friend-meta">
          <div class="friend-name">${esc(f.nickname || f.username)} <span class="friend-role">${esc(f.role || '')}</span></div>
          <div class="friend-sub"><span class="friend-dot ${st.cls}"></span>${esc(statusDetail)} · 欢乐分 <b>${f.chips != null ? f.chips : '—'}</b></div>
        </div>
        <div class="friend-ops">
          <button type="button" class="friend-chat-btn" data-act="chat" data-user="${esc(f.username)}">私聊</button>
          <button type="button" class="friend-del-btn" data-act="del" data-user="${esc(f.username)}" title="删除好友">✕</button>
        </div>
      </div>`;
    }).join('');
    box.querySelectorAll('button[data-act]').forEach((b) => {
      b.onclick = () => {
        const u = b.getAttribute('data-user');
        if (b.getAttribute('data-act') === 'chat') openChat(u);
        else removeFriend(u);
      };
    });
  }

  // ---------------- 加好友 / 删好友 ----------------
  function search(q) {
    const hint = $('friendSearchHint');
    if (hint) hint.textContent = '搜索中…';
    api('/api/friends/search', { q: q }).then((r) => {
      if (hint) hint.textContent = '';
      if (!r.ok) { toast(r.error || '搜索失败'); return; }
      renderSearch(r.users || []);
    }).catch(() => { if (hint) hint.textContent = '网络错误'; });
  }
  function renderSearch(users) {
    const box = $('friendSearchResult');
    if (!box) return;
    if (!users.length) { box.innerHTML = '<p class="friend-empty">没有匹配的用户（或都已是好友）</p>'; return; }
    box.innerHTML = users.map((u) => `<div class="friend-row">
      <div class="friend-ava">${esc((u.nickname || u.username || '?').charAt(0))}</div>
      <div class="friend-meta">
        <div class="friend-name">${esc(u.nickname || u.username)}</div>
        <div class="friend-sub"><span class="friend-dot ${u.online ? 'on' : 'off'}"></span>${u.online ? '在线' : '离线'}</div>
      </div>
      <div class="friend-ops"><button type="button" class="friend-add-btn" data-user="${esc(u.username)}">＋ 添加</button></div>
    </div>`).join('');
    box.querySelectorAll('.friend-add-btn').forEach((b) => {
      b.onclick = () => addFriend(b.getAttribute('data-user'));
    });
  }
  function addFriend(name) {
    api('/api/friends/add', { name: name }).then((r) => {
      toast(r.ok ? '已添加好友' : (r.error || '添加失败'));
      if (r.ok) {
        const inp = $('friendSearchInput'); if (inp) inp.value = '';
        const res = $('friendSearchResult'); if (res) res.innerHTML = '';
        loadFriends();
      }
    }).catch(() => toast('网络错误'));
  }
  function removeFriend(name) {
    if (!window.confirm('确定删除这位好友？')) return;
    api('/api/friends/remove', { name: name }).then((r) => {
      toast(r.ok ? '已删除好友' : (r.error || '删除失败'));
      if (r.ok) {
        if (state.chatWith === name) closeChat();
        loadFriends();
      }
    }).catch(() => toast('网络错误'));
  }

  // ---------------- 私聊 ----------------
  function openChat(name) {
    state.chatWith = name;
    if (!state.chats[name]) state.chats[name] = [];
    const p = $('friendChat');
    if (p) p.classList.remove('hidden');
    const title = $('friendChatTitle');
    if (title) title.textContent = '与 ' + name + ' 私聊';
    renderChat();
    renderList();
    const inp = $('friendChatInput'); if (inp) inp.focus();
  }
  function closeChat() {
    state.chatWith = null;
    const p = $('friendChat'); if (p) p.classList.add('hidden');
    renderList();
  }
  function renderChat() {
    const box = $('friendChatLog');
    if (!box || !state.chatWith) return;
    const list = state.chats[state.chatWith] || [];
    if (!list.length) {
      box.innerHTML = '<p class="friend-empty">还没有聊天记录。说点什么吧（只有你们俩能看到）。</p>';
    } else {
      box.innerHTML = list.map((m) => `<div class="bubble ${m.mine ? 'mine' : ''}">
        <div class="bubble-name">${esc(m.nickname || m.from)}</div>
        <div class="bubble-text">${esc(m.text)}</div>
      </div>`).join('');
    }
    box.scrollTop = box.scrollHeight;
  }
  function doSend() {
    const inp = $('friendChatInput');
    const text = inp ? inp.value.trim() : '';
    if (!text) return;
    if (!state.chatWith) { toast('请先选择一位好友'); return; }
    send({ type: 'whisper', to: state.chatWith, text: text });
    if (inp) inp.value = '';
  }
  // 收到私聊（含自己的回显）：from 是对方用户名；self=true 表示这是自己发的回显
  function receive(msg) {
    const mine = !!msg.self;
    // self 消息优先归档到当前打开的好友窗口；没开窗口时按 from（自己）归档，不丢消息
    const other = (mine && state.chatWith) ? state.chatWith : msg.from;
    if (!other) return;
    if (!state.chats[other]) state.chats[other] = [];
    state.chats[other].push({ from: msg.from, nickname: msg.nickname, text: msg.text, at: msg.at, mine: mine });
    if (state.chats[other].length > 200) state.chats[other].shift();
    // 若当前正开着和这个人的窗口，即时刷新；否则给个轻提示
    if (state.open && state.chatWith === other) renderChat();
    else if (!mine) toast('收到 ' + (msg.nickname || msg.from) + ' 的私聊');
  }
  function denied(msg) {
    const map = { no_login: '请先登录再私聊', not_friend: '对方不是你的好友', offline: '对方当前不在线' };
    toast(map[msg.reason] || '私聊发送失败');
  }

  // ---------------- 初始化 ----------------
  function init() {
    if ($('friendBtn')) $('friendBtn').onclick = toggle;
    if ($('gsFriendBtn')) $('gsFriendBtn').onclick = toggle;   // 首屏个人中心入口
    if ($('friendClose')) $('friendClose').onclick = () => setOpen(false);
    // ★ 只在点到遮罩本身时关闭：面板是遮罩的子元素，若直接绑 onclick，
    //   点面板内任何按钮（私聊/添加/删除）都会冒泡上来把面板关掉，
    //   表现为「点私聊后窗口一闪就没了、消息也收不到」。
    if ($('friendMask')) $('friendMask').onclick = (e) => { if (e.target === $('friendMask')) setOpen(false); };
    if ($('friendRefresh')) $('friendRefresh').onclick = loadFriends;
    if ($('friendSearchBtn')) $('friendSearchBtn').onclick = () => {
      const inp = $('friendSearchInput');
      search(inp ? inp.value.trim() : '');
    };
    if ($('friendSearchInput')) $('friendSearchInput').onkeydown = (e) => {
      if (e.key === 'Enter') { const inp = $('friendSearchInput'); search(inp.value.trim()); }
    };
    if ($('friendChatSend')) $('friendChatSend').onclick = doSend;
    if ($('friendChatInput')) $('friendChatInput').onkeydown = (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); doSend(); }
    };
    if ($('friendChatBack')) $('friendChatBack').onclick = closeChat;
  }

  window.Friends = {
    init: init,
    setOpen: setOpen, toggle: toggle, isOpen: () => state.open,
    load: loadFriends, receive: receive, denied: denied,
    state: () => ({ open: state.open, count: state.friends.length, chatWith: state.chatWith }),
  };
  init();
})();
