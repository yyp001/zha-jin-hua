// 宠物（2026-12-06）：商城购买 → 进牌局召唤 → 面板指挥动作（全场同步）
//
// 为什么单独一个文件：
//   · 商城属于账户资产（走 /api/pets*），牌桌动作属于实时表现（走 WebSocket petAction），
//     两者共用同一份图鉴 window.Pets（public/pets.js，服务端 require 同一份做白名单）。
//   · app.js 已经很长（1500+ 行），宠物逻辑独立成模块，靠 window.Pet 暴露，
//     改动不会牵动牌局状态机。
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const P = window.Pets || { PETS: [], ACTIONS: [], PET_PRICE: 1000, getPet: () => null, getAction: () => null };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const state = {
    shop: [],          // 货架（服务端下发，含价格）
    owned: [],         // 已拥有 key
    equipped: null,    // 当前出场 key
    loading: false,
    lastActionAt: 0,
  };

  function isLogged() { return !!(window.Account && window.Account.isLogged && window.Account.isLogged()); }
  function token() { return (window.Account && window.Account.getToken) ? window.Account.getToken() : ''; }
  function api(path, body) {
    const t = token();
    const url = path + (path.indexOf('?') >= 0 ? '&token=' : '?token=') + encodeURIComponent(t || '');
    const opt = { method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json' } };
    if (body !== undefined) opt.body = JSON.stringify(body);
    return fetch(url, opt).then((r) => r.json().catch(() => ({ ok: false, error: '返回格式异常' })));
  }
  function toast(text) {
    if (window.__toast) { window.__toast(text); return; }
    const t = document.createElement('div');
    t.className = 'toast show';
    t.textContent = text;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 2600);
  }

  // ---------------- 商城 ----------------
  function renderShop() {
    const grid = $('shopGrid');
    if (!grid) return;
    const chips = (window.Account && window.Account.getAccount && window.Account.getAccount()) || {};
    if ($('shopChips')) $('shopChips').textContent = chips.chips != null ? chips.chips : '—';
    if (!isLogged()) {
      grid.innerHTML = '<p class="shop-empty">宠物是账户资产：请先登录后再来挑选（游客无法保存）。</p>';
      return;
    }
    const list = state.shop.length ? state.shop : P.PETS;
    grid.innerHTML = list.map((p) => {
      const owned = state.owned.indexOf(p.key) >= 0;
      const on = state.equipped === p.key;
      const price = p.price || P.PET_PRICE;
      return `<div class="shop-card${owned ? ' owned' : ''}${on ? ' on' : ''}" data-key="${esc(p.key)}">
        <div class="shop-emoji">${esc((p.name || '?').charAt(0))}</div>
        <div class="shop-name">${esc(p.name)}</div>
        <div class="shop-traits">${esc(p.traits || '')}</div>
        <div class="shop-desc">${esc(p.desc || '')}</div>
        <div class="shop-foot">
          ${owned
            ? (on ? '<span class="shop-tag on">已召唤</span>' : `<button type="button" class="primary shop-act" data-act="equip">召唤上桌</button>`)
            : `<button type="button" class="primary shop-act" data-act="buy">${price} 欢乐分购买</button>`}
        </div>
      </div>`;
    }).join('');
    grid.querySelectorAll('.shop-act').forEach((btn) => {
      btn.onclick = () => {
        const card = btn.closest('.shop-card');
        const key = card && card.getAttribute('data-key');
        if (!key) return;
        btn.disabled = true;   // 防连点重复下单（buy/equip 内部失败时会重新启用）
        if (btn.getAttribute('data-act') === 'buy') buy(key, btn);
        else equip(key, btn);
      };
    });
  }

  function msg(text, bad) {
    const el = $('shopMsg');
    if (el) { el.textContent = text || ''; el.style.color = bad ? '#ff9a8a' : '#8fd6a0'; }
  }

  async function load() {
    if (!isLogged()) { state.owned = []; state.equipped = null; renderShop(); return; }
    if (state.loading) return;
    state.loading = true;
    try {
      const r = await api('/api/pets');
      if (r.ok) {
        state.shop = r.shop || [];
        state.owned = r.owned || [];
        state.equipped = r.equipped || null;
        if (r.degraded) msg('云端图鉴暂不可用：购买记录会用本地存档，请稍后再试', true);
      } else if (r.error) msg(r.error, true);
    } catch (e) { msg('网络错误，稍后重试', true); }
    state.loading = false;
    renderShop();
    renderPanel();
  }

  async function buy(key, btn) {
    if (btn) btn.disabled = true;
    msg('购买中…', false);
    try {
      const r = await api('/api/pets/buy', { pet: key });
      if (!r.ok) { msg(r.error || '购买失败', true); if (btn) btn.disabled = false; return; }
      state.owned = r.owned || state.owned.concat([key]);
      state.equipped = r.equipped || key;
      msg(`买到了！已在牌桌上召唤，开局即可看到`, false);
      if (window.Account && window.Account.refresh) window.Account.refresh();
      renderShop();
      renderPanel();
    } catch (e) { msg('网络错误，稍后重试', true); if (btn) btn.disabled = false; }
  }

  async function equip(key, btn) {
    if (btn) btn.disabled = true;
    try {
      const r = await api('/api/pets/equip', { pet: key });
      if (!r.ok) { msg(r.error || '切换失败', true); if (btn) btn.disabled = false; return; }
      state.equipped = r.equipped;
      msg('已召唤，进牌局就能看到', false);
      renderShop();
      renderPanel();
    } catch (e) { msg('网络错误，稍后重试', true); if (btn) btn.disabled = false; }
  }

  function openShop() {
    const mask = $('shopMask'), panel = $('shopPanel');
    if (!mask || !panel) return;
    mask.classList.remove('hidden');
    panel.classList.remove('hidden');
    msg('');
    load();
  }
  function closeShop() {
    const mask = $('shopMask'), panel = $('shopPanel');
    if (mask) mask.classList.add('hidden');
    if (panel) panel.classList.add('hidden');
  }

  // ---------------- 牌桌宠物面板 ----------------
  function myPet() {
    // 优先用服务端随牌局下发的 pet（真正在桌上的那只），退化到商城的 equipped
    if (window.__myPetKey) return window.__myPetKey;
    return state.equipped;
  }

  function renderPanel() {
    const box = $('petActions');
    if (!box) return;
    const key = myPet();
    const pet = P.getPet(key);
    const hint = $('petHint');
    if (!key || !pet) {
      if (hint) hint.textContent = isLogged()
        ? '你还没有召唤宠物。去大厅「🐾 宠物商城」用 1000 欢乐分买一只，进牌局即自动上桌。'
        : '宠物是账户资产：登录后在「🐾 宠物商城」购买，进牌局即可召唤。';
      box.innerHTML = '';
      if ($('petFoot')) $('petFoot').textContent = '';
      return;
    }
    // 提示里只写名字，不带 emoji（缺 emoji 字体时方框会看起来像加载失败）
    if (hint) hint.textContent = `「${pet.name}」已在桌上 · 点下面的按钮指挥它（全场都能看到）`;
    if ($('petFoot')) $('petFoot').textContent = '动作时长 1~2 秒，动作越大越好玩；连点会按动作时长自动节流。';
    // 按钮只用中文名 + 等级配色，不放 emoji：缺 emoji 字体的设备上会变成方框，
    // 反而让人以为加载失败。等级用左侧色条区分（big 金色 / mid 常规 / small 灰绿）。
    box.innerHTML = (P.ACTIONS || []).map((a) =>
      `<button type="button" class="pet-act" data-act="${esc(a.id)}" data-level="${esc(a.level || 'mid')}" title="${esc(a.hint || '')}">
        <span class="pet-act-name">${esc(a.name)}</span>
      </button>`).join('');
    box.querySelectorAll('.pet-act').forEach((b) => {
      b.onclick = () => doAction(b.getAttribute('data-act'), b);
    });
  }

  function doAction(id, btn) {
    if (!myPet()) { toast('先在商城买一只宠物'); return; }
    const now = Date.now();
    const act = P.getAction(id);
    const gap = Math.max(500, (act && act.dur ? act.dur : 1200) - 180);
    if (now - state.lastActionAt < gap) return;   // 本地节流（服务端还有一道）
    state.lastActionAt = now;
    // 本地立刻播（不等网络往返），再广播给其他人
    if (window.Table3D && window.Table3D.playPet) window.Table3D.playPet(window.__myPid || null, id);
    if (window.__sendWs) window.__sendWs({ type: 'petAction', action: id });
    if (btn) {
      btn.classList.add('used');
      setTimeout(() => btn.classList.remove('used'), 320);
    }
  }

  let open = false;
  // 把「底部按钮栏上沿到视口底部」的距离写进 CSS 变量，面板 bottom 就能精确贴在上沿。
  // 为什么不用 .dock 自身高度：dock 里还有手牌/我的信息等行，而视觉锚点是那排工具按钮；
  // 手机端 dock 是 sticky、会随安全区与地址栏变化，写死像素必然错位。
  function measureDock() {
    const tools = document.querySelector('.dock-tools');
    if (!tools) return false;
    const r = tools.getBoundingClientRect();
    if (!r.height) return false;                          // 还在 hidden 状态（量到 0），等下一帧再量
    const gap = Math.round(window.innerHeight - r.top);   // 按钮上沿到底部
    if (gap <= 0) return false;
    document.documentElement.style.setProperty('--dock-h', gap + 'px');
    return true;
  }
  // 打开瞬间 #game 可能刚由 hidden 变可见，这一帧还没完成布局（量到 0）。
  // 所以先同步量一次，量不到就在下一帧补量一次，保证 --dock-h 一定有真实值。
  function syncDockHeight() {
    if (measureDock()) return;
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => { if (!measureDock()) setTimeout(measureDock, 60); });
    } else setTimeout(measureDock, 60);
  }
  function setPanelOpen(on) {
    const mask = $('petMask'), panel = $('petPanel');
    if (!mask || !panel) return;
    open = !!on;
    mask.classList.toggle('hidden', !open);
    panel.classList.toggle('hidden', !open);
    if (open) {
      // 与动作表情/语音包面板互斥（同一块屏幕上只留一个浮层）
      if (window.__closeOtherPanels) window.__closeOtherPanels('pet');
      renderPanel();
      syncDockHeight();
      // 面板打开时把 toast 抬到面板上方，避免提示气泡压住动作按钮
      window.requestAnimationFrame(() => {
        const h = panel.getBoundingClientRect().height;
        if (h > 0) document.documentElement.style.setProperty('--panel-lift', Math.round(h + 16) + 'px');
      });
      load();
    } else {
      document.documentElement.style.removeProperty('--panel-lift');
    }
  }
  function togglePanel() { setPanelOpen(!open); }
  function isOpen() { return open; }
  // 被别的面板挤掉时同步内部状态（否则再点按钮会「以为已开 → 关掉一个已经关掉的面板」）
  function onHide() { open = false; document.documentElement.style.removeProperty('--panel-lift'); }

  // 收到别人的宠物动作：本地播放（发送者已本地播过，app.js 会跳过自己）
  function playRemote(pid, action) {
    if (window.Table3D && window.Table3D.playPet) return window.Table3D.playPet(pid, action);
    return false;
  }

  function init() {
    if ($('shopBtn')) $('shopBtn').onclick = openShop;
    if ($('gsShopBtn')) $('gsShopBtn').onclick = openShop;   // 首屏个人中心的商城入口
    if ($('shopClose')) $('shopClose').onclick = closeShop;
    if ($('shopMask')) $('shopMask').onclick = closeShop;
    if ($('petToggle')) $('petToggle').onclick = togglePanel;
    if ($('petClose')) $('petClose').onclick = () => setPanelOpen(false);
    if ($('petMask')) $('petMask').onclick = () => setPanelOpen(false);
    // 窗口尺寸变化时重算底栏高度（手机横竖屏切换、地址栏收放都会变）
    window.addEventListener('resize', syncDockHeight);
    renderPanel();
  }

  window.Pet = {
    init: init,
    load: load,
    openShop: openShop,
    closeShop: closeShop,
    setPanelOpen: setPanelOpen,
    togglePanel: togglePanel,
    isOpen: isOpen,
    onHide: onHide,
    playRemote: playRemote,
    renderPanel: renderPanel,
    myPet: myPet,
    state: () => ({ owned: state.owned.slice(), equipped: state.equipped, shop: state.shop.length }),
  };
  init();
})();
