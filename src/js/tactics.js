/* 福星战棋 · 前端交互
 * 纯前端运行（单机 vs 7 AI），结束时可选上报战绩（当前仅本地展示）。
 */
(function () {
  'use strict';
  const E = window.TacticsEngine;
  const $ = (id) => document.getElementById(id);
  const UNITS = E.UNITS, TRAITS = E.TRAITS, ITEMS = E.ITEMS, CRAFT = E.CRAFT, XP_TABLE = E.XP_TABLE;
  const FIVE_BONUS = E.FIVE_BONUS || {};
  // 音效：WebAudio 合成，缺模块时降级为静音（不阻断玩法）
  const SFX = window.TacticsSfx || { play() {}, toggle() { return true; }, isMuted() { return true; } };
  const AUGMENTS = E.AUGMENTS, AUGMENT_ROUNDS = E.AUGMENT_ROUNDS, AUGMENT_REROLL_COST = E.AUGMENT_REROLL_COST;

  // ===== 开源图标（game-icons.net / Lorc, CC BY 3.0，署名见 img/ICONS_LICENSE.json）=====
  // 图片存在时显示 PNG，缺图时回退到引擎里的 emoji，保证任何情况下都不会破图。
  const ICON_FILES = {
    // 基础装备（按 key）
    sword: 'item_sword', bow: 'item_bow', rod: 'item_rod', tear: 'item_tear',
    belt: 'item_belt', cloak: 'item_cloak', glove: 'item_glove', vest: 'item_vest',
    spatula: 'item_spatula',
    // 羁绊（按 trait key）
    sanguo: 'trait_sanguo', xinghong: 'trait_xinghong', yeyou: 'trait_yeyou',
    mingzhou: 'trait_mingzhou', yueshen: 'trait_yueshen', senlin: 'trait_senlin',
    tianshen: 'trait_tianshen', yujianxian: 'trait_yujianxian', fuxing: 'trait_fuxing',
    ninja: 'trait_ninja', bawang: 'trait_bawang', xiaoxiong: 'trait_xiaoxiong',
    tiansha: 'trait_tiansha', cike: 'trait_cike', doushi: 'trait_doushi',
    juedou: 'trait_juedou', lieren: 'trait_lieren', mishu: 'trait_mishu',
    mofashi: 'trait_mofashi', shendun: 'trait_shendun', shenshe: 'trait_shenshe',
    zhongzhuang: 'trait_zhongzhuang', zongshi: 'trait_zongshi', yaoguang: 'trait_yaoguang',
    yeying: 'trait_yeying', langren: 'trait_langren'
  };
  // 装备名 → 基础装 key（成品装用主属性对应的基础图标）
  const ITEM_NAME_KEY = {};
  Object.keys(ITEMS).forEach((k) => { ITEM_NAME_KEY[ITEMS[k].name] = k; });
  function itemIconByName(name, fallback) {
    const k = ITEM_NAME_KEY[name];
    return itemIcon(k, fallback);
  }
  function imgIcon(file, cls) {
    return `<img class="tq-ic-img ${cls || ''}" src="img/icon_${file}.png" alt="" onerror="this.remove()">`;
  }
  // 装备：优先按 key 命中基础装；成品装按 name 映射不到就退回 emoji（成品在合成表另有图标）
  function itemIcon(key, fallback) {
    const f = ICON_FILES[key];
    return f ? imgIcon(f, 'tq-ic-item') : (fallback || '');
  }
  function traitIcon(key, fallback) {
    const f = ICON_FILES[key];
    return f ? imgIcon(f, 'tq-ic-trait') : (fallback || '');
  }
  // 羁绊角标：图标 + 名称（战斗棋子 / 商店卡 / 选秀卡共用同一套呈现）
  function traitBadge(t, short) {
    const d = TRAITS[t];
    const full = d ? d.name : String(t || '');
    const label = short ? full.slice(0, short) : full;
    return `<i class="tq-tb" title="${full}">${traitIcon(t, d ? d.icon : '')}<em>${label}</em></i>`;
  }
  function traitBadges(traits, opts) {
    const o = opts || {};
    return (traits || []).slice(0, o.max || 2)
      .map((t) => traitBadge(t, o.short)).join('');
  }

  // ===== 单机 / 联机是同一个游戏，两条路径共用同一套渲染与交互 =====
  // ?room=CODE     → 直接进联机房间（分享链接 / 刷新页面 / 建房后 replaceState）
  // 不带参数       → 先弹模式选择层，由玩家选单机或建房 / 加入
  // ?code=XXXX     → 从分享链接进来，模式层自动填好房间号
  const QS = new URLSearchParams(location.search);
  const MP_ROOM = (QS.get('room') || '').toUpperCase();
  const SHARE_CODE = (QS.get('code') || '').toUpperCase();
  function tokenKey(room) { return 'tq_room_token_' + room; }
  function saveToken(room, token) {
    if (!room || !token) return;
    try { localStorage.setItem(tokenKey(room), token); } catch (e) { /* 隐私模式忽略 */ }
  }
  function mpReadToken(room, fromUrl) {
    if (fromUrl) { saveToken(room, fromUrl); return fromUrl; }
    try { return localStorage.getItem(tokenKey(room)) || ''; } catch (e) { return ''; }
  }
  function nickname() {
    try { return localStorage.getItem('zjh_nickname') || localStorage.getItem('zjh_username') || ''; }
    catch (e) { return ''; }
  }
  function authToken() {
    try { return localStorage.getItem('zjh_auth_token') || ''; } catch (e) { return ''; }
  }

  // 允许游客试玩；建房/加入时带账户令牌，服务端据此把昵称填进座位名

  let eng = null;
  let busy = false;
  let pendingBench = -1;   // 备战席上被选中、等待落子的棋子下标
  let entryBusy = false;   // 模式层建房/加入的防重复点击

  // ==================== 通用渲染 ====================
  const STAR_TEXT = ['', '★', '★★', '★★★'];
  // 棋子立绘：img 覆盖在首字水印之上；图还没生成/加载失败时自动退回首字徽章
  function artHtml(key, name) {
    const k = String(key || '').replace(/[^a-z0-9_]/gi, '');
    if (!k) return `<b>${(name || '?').slice(0, 1)}</b>`;
    return `<b>${(name || '?').slice(0, 1)}</b>` +
      `<img class="tq-art" src="img/hero_${k}.webp" alt="" loading="lazy" decoding="async"` +
      ` onerror="this.remove()">`;
  }

  function unitCard(key, star, opts) {
    const u = UNITS[key] || (E.MONSTERS && E.MONSTERS[key]);
    if (!u) return '';
    const o = opts || {};
    const cls = ['tq-unit', u.cost ? 'tq-' + u.cost : 'tq-mon'];
    if (o.poor) cls.push('is-poor');
    if (o.hit) cls.push('is-hit');
    if (o.chosen) cls.push('is-chosen');
    const eqs = (o.items || []).map((it) => `<i title="${it.name}">${itemIcon(it.key, it.icon)}</i>`).join('');
    const ch = o.chosen && TRAITS[o.chosen] ? TRAITS[o.chosen] : null;
    const five = u.cost === 5 ? FIVE_BONUS[key] : null;
    const tip = ch ? `天选之人 · ${ch.name}（额外 +1 ${ch.name}羁绊）` : '';
    return `<div class="${cls.join(' ')}" data-key="${key}" ${o.attr || ''}${tip ? ` title="${tip}"` : ''}>
      <span class="tq-cost">${o.price || u.cost || ''}</span>
      <div class="tq-portrait" aria-label="${u.name}">${artHtml(key, u.name)}</div>
      ${eqs ? `<span class="tq-eqs">${eqs}</span>` : ''}
      ${o.showTraits ? `<span class="tq-tr">${u.traits.slice(0, 2).map((t) => `<i class="tq-tb">${traitIcon(t, TRAITS[t] ? TRAITS[t].icon : '')}<em>${TRAITS[t] ? TRAITS[t].name : t}</em></i>`).join('')}</span>` : ''}
      ${ch ? `<span class="tq-chosen">${o.chosenFull ? `天选·${ch.name}` : '天选'}</span>` : ''}
      ${five ? `<span class="tq-five" title="福气临门 · ${five.name}：${five.desc}">福</span>` : ''}
      <span class="tq-sk">${o.showSkill === false ? '' : (u.skill ? u.skill.name : '')}</span>
      <span class="tq-name">${u.name}</span>
      <span class="tq-stars">${STAR_TEXT[star] || '★'}</span>
      ${o.chosen && o.price ? `<span class="tq-price">${o.price}金</span>` : ''}
    </div>`;
  }

  function emptySlot(txt) { return `<div class="tq-slot"><span class="tq-empty">${txt || ''}</span></div>`; }

  // ==================== 顶部/对手 ====================
  function renderTop() {
    const me = eng.me;
    $('tqHp').textContent = me.hp;
    $('tqGold').textContent = me.gold;
    $('tqLevel').textContent = 'Lv' + me.level;
    $('tqRound').textContent = eng.round;
    // 阶段牌：4 回合一小段，显示成金铲铲的「1-1 / 2-3」样式
    if ($('tqStage')) {
      const st = Math.floor((eng.round - 1) / 4) + 1;
      const sub = ((eng.round - 1) % 4) + 1;
      $('tqStage').textContent = st + '-' + sub;
    }
    const rk = $('tqRoundKind');
    if (rk) {
      const mon = typeof eng.isMonsterRound === 'function' && eng.isMonsterRound(eng.round);
      rk.classList.toggle('hidden', !mon);
    }
    // 联机准备倒计时：只有联机且有截止时间才显示，最后 10 秒变红
    const prepEl = $('tqPrep');
    if (prepEl) {
      const prep = eng.online && eng.prep;
      const remain = prep ? (prep.remain || 0) : 0;
      const on = !!prep && remain > 0 && eng.phase !== 'over';
      prepEl.classList.toggle('hidden', !on);
      if (on) {
        prepEl.textContent = '⏱ ' + remain + 's';
        prepEl.classList.toggle('is-urgent', remain <= 10);
      }
    }
    const need = XP_TABLE[me.level] || 0;
    const pct = need ? Math.min(100, Math.round((me.xp / need) * 100)) : 100;
    $('tqXpBar').style.width = pct + '%';
    $('tqBoardCount').textContent = `${me.board.length}/${eng.boardCap ? eng.boardCap(me) : me.level}`;
    // 福星福气层数（单机读 _fortune，联机读服务端下发的 fortune）
    const fuxLv = me._fortune || me.fortune || 0;
    if ($('tqFux')) {
      $('tqFux').classList.toggle('hidden', !fuxLv);
      if ($('tqFuxLv')) $('tqFuxLv').textContent = fuxLv;
    }
    if ($('tqRoomTag')) {
      if (eng.online) {
        $('tqRoomTag').textContent = '房间 ' + eng.room;
        $('tqRoomTag').classList.remove('hidden');
      } else {
        $('tqRoomTag').classList.add('hidden');
      }
      // 顶栏「模式」按钮两种玩法都保留，随时可回模式选择层
    }
  }

  function renderOpps() {
    const box = $('tqOpps');
    box.innerHTML = eng.players.map((p) => {
      const me = p.id === 0;
      const nm = p.name || '?';
      return `<div class="tq-opp ${me ? 'is-me' : ''} ${p.alive ? '' : 'is-dead'}" data-id="${p.id}">
        <em class="tq-opp-av">${nm.slice(0, 1)}</em>
        <b>${p.name}${me ? '（你）' : ''}</b>
        <span class="tq-opp-hp">${p.alive ? p.hp : '出局'}</span>
        <i style="width:${Math.max(0, Math.min(100, p.hp))}%"></i>
      </div>`;
    }).join('');
  }

  // ==================== 棋盘 / 备战席 ====================
  const BC = E.BOARD_COLS || 7, BR = E.BOARD_ROWS || 4;
  const HEX_W = 100 / BC;          // 每格宽（%）
  const HEX_H = 100 / BR;          // 每格高（%）
  const HEX_SHIFT = HEX_W / 2;     // 奇数行右移半格（odd-r）

  // 单位坐标：老数据没有 pos 时按上阵顺序兜底，避免整盘渲染崩掉
  function posOf(u, i) {
    if (u && u.pos && typeof u.pos.c === 'number') return u.pos;
    const n = (typeof i === 'number') ? i : 0;
    return { c: n % BC, r: Math.floor(n / BC) };
  }
  function cellPos(c, r, mirror) {
    const left = c * HEX_W + ((r & 1) ? HEX_SHIFT : 0);
    const top = (mirror ? r : (BR - 1 - r)) * HEX_H;
    return { left: left.toFixed(2) + '%', top: top.toFixed(2) + '%' };
  }
  function cellStyle(c, r, mirror) {
    const p = cellPos(c, r, mirror);
    return `left:${p.left};top:${p.top}`;
  }

  // 战斗层是一张「共用战场」：敌方 4 排在上半、我方 4 排在下半，前排都贴着中线。
  // 尖顶六边形的正确排布是「行距 = 0.75×格高、奇数行右移半格」，
  // 8 行盘按 7.5 格宽算百分比，最右列刚好落在 100%。
  const SH_ROWS = BR * 2;
  const SH_UNIT = 100 / (BC + 0.5);      // 13.333%：格宽
  const SH_ROW = 12;                     // 12%：行距（格高 16% 的 3/4）
  const SH_CELL_H = 16;                  // 16%：格高
  function sharedPos(c, r, side) {
    const dc = side === 'B' ? (BC - 1 - c) : c;            // 敌方左右镜像，像面对面
    const dr = side === 'B' ? r : (BR + (BR - 1 - r));
    const left = (dc + ((dr & 1) ? 0.5 : 0)) * SH_UNIT;
    const top = dr * SH_ROW;
    return { left: left.toFixed(2) + '%', top: top.toFixed(2) + '%' };
  }

  // 备战盘：敌上我下的一张共用 7×8 蜂窝，敌我各占 4 排。
  // 保留 tqBoardGrid / tqFoeGrid 两个容器（各 28 格）不变，只是都改用 sharedPos 坐标系，
  // 让它们在同一张盘里上下拼起来；交互与测试用的 data-cell / data-area 全部照旧。
  function arenaCellStyle(c, r, side) {
    const p = sharedPos(c, r, side);
    return `left:${p.left};top:${p.top};width:${SH_UNIT.toFixed(2)}%;height:${SH_CELL_H}%`;
  }
  function renderBoard() {
    const me = eng.me;
    // 我方：r=3 是第一排，贴在下半场最上沿（靠近中线）
    let html = '';
    for (let r = BR - 1; r >= 0; r--) {
      for (let c = 0; c < BC; c++) {
        const idx = me.board.findIndex((u, i) => { const p = posOf(u, i); return p.c === c && p.r === r; });
        const u = idx >= 0 ? me.board[idx] : null;
        const cls = ['tq-cell'];
        if (u) cls.push('is-occupied');
        if (pendingBench >= 0 && !u) cls.push('is-hot');
        html += `<div class="${cls.join(' ')}" data-cell="${c},${r}" style="${arenaCellStyle(c, r, 'A')}">`
          + (u ? unitCard(u.key, u.star, { items: u.items, chosen: u.chosenTrait, attr: `data-area="board" data-idx="${idx}"` }) : '')
          + '</div>';
      }
    }
    $('tqBoardGrid').innerHTML = html;
    $('tqBoardCount').textContent = `${me.board.length}/${eng.boardCap ? eng.boardCap(me) : me.level}`;

    // 对面上阵（对手最后一次对战的阵容；镜像显示：r=0 在其最上方）
    const foeId = eng.me.lastOpp;
    const foe = foeId != null ? eng.players.find((p) => p.id === foeId) : null;
    const isMon = typeof eng.isMonsterRound === 'function' && eng.isMonsterRound(eng.round);
    $('tqFoeName').textContent = isMon ? '野怪' : (foe ? `${foe.name} · ${foe.hp} 血` : '待匹配');
    if (isMon) {
      // 野怪回合：直接把这一回合的野怪阵容摆到对面，开战前就能看到要打什么
      const mb = typeof eng.monsterBoard === 'function' ? eng.monsterBoard(eng.round) : [];
      let fh = '';
      for (let r = 0; r < BR; r++) {
        for (let c = 0; c < BC; c++) {
          const u = mb.find((x) => x.pos && x.pos.c === c && x.pos.r === r);
          fh += `<div class="tq-cell${u ? ' is-occupied' : ''}" style="${arenaCellStyle(c, r, 'B')}">`
            + (u ? unitCard(u.key, u.star, {}) : '') + '</div>';
        }
      }
      $('tqFoeGrid').innerHTML = fh;
    } else if (foe && foe.board.length) {
      let fh = '';
      for (let r = 0; r < BR; r++) {
        for (let c = 0; c < BC; c++) {
          const u = foe.board.find((x, i) => { const p = posOf(x, i); return p.c === c && p.r === r; });
          fh += `<div class="tq-cell${u ? ' is-occupied' : ''}" style="${arenaCellStyle(c, r, 'B')}">`
            + (u ? unitCard(u.key, u.star, { items: u.items }) : '') + '</div>';
        }
      }
      $('tqFoeGrid').innerHTML = fh;
    } else {
      let fh = '';
      for (let r = 0; r < BR; r++) {
        for (let c = 0; c < BC; c++) fh += `<div class="tq-cell" style="${arenaCellStyle(c, r, 'B')}"></div>`;
      }
      $('tqFoeGrid').innerHTML = fh;
    }
  }

  function renderBench() {
    const me = eng.me;
    let html = '';
    for (let i = 0; i < 9; i++) {
      const u = me.bench[i];
      html += u
        ? `<div class="tq-slot" data-eqslot="bench:${i}">${unitCard(u.key, u.star, { items: u.items, chosen: u.chosenTrait, attr: `data-area="bench" data-idx="${i}"` })}</div>`
        : emptySlot('');
    }
    $('tqBench').innerHTML = html;
  }

  // ==================== 羁绊图鉴（点羁绊看这个体系有哪些棋子） ====================
  function openTraitDetail(k) {
    const t = TRAITS[k];
    if (!t || !$('tqTrait')) return;
    const act = eng.activeTraits(eng.me.board);
    const cnt = (act._count || {})[k] || 0;
    const lv = act[k] || 0;
    const next = t.tiers.find((x) => x > cnt);
    $('tqTraitTitle').innerHTML = `${traitIcon(k, t.icon)} ${t.name}  ${cnt} / ${t.tiers.join('·')}`;
    const extra = next ? `　（再上 ${next - cnt} 个到下一档）` : (lv ? '　（已满档）' : '');
    $('tqTraitDesc').textContent = (t.official || '') + extra + (t.note ? '　▸ ' + t.note : '');
    const onBoard = new Set(eng.me.board.map((u) => u.key));
    const owned = new Set(eng.me.bench.map((u) => u.key));
    const keys = Object.keys(UNITS).filter((u) => UNITS[u].traits.indexOf(k) >= 0)
      .sort((a, b) => (UNITS[a].cost - UNITS[b].cost) || (a < b ? -1 : 1));
    $('tqTraitGrid').innerHTML = keys.map((u) => {
      const st = onBoard.has(u) ? 'is-on' : (owned.has(u) ? 'is-own' : '');
      return `<div class="tq-td-card ${st}" title="${UNITS[u].name} · ${UNITS[u].cost} 费">${unitCard(u, 1, { showSkill: false })}</div>`;
    }).join('');
    $('tqTrait').classList.remove('hidden');
  }

  // ==================== 装备合成表 ====================
  function renderCraftTable() {
    const grid = $('tqCraftGrid');
    if (!grid) return;
    const base = Object.keys(ITEMS);
    grid.innerHTML = base.map((a, i) => {
      const cells = base.map((b, j) => {
        if (j < i) return '<div class="tq-craft-cell is-empty"></div>';
        const key = [a, b].sort().join('+');
        const c = CRAFT[key] || { name: ITEMS[a].name + '+' + ITEMS[b].name, icon: '🎁', stat: {} };
        const tip = c.trait && TRAITS[c.trait] ? `额外 +1 ${TRAITS[c.trait].name}羁绊` : (describeStat(c.stat) || c.name);
        return `<div class="tq-craft-cell${c.trait ? ' is-emblem' : ''}" title="${tip}"><b>${itemIcon(a, c.icon)}</b><span>${c.name}</span></div>`;
      }).join('');
      return `<div class="tq-craft-row"><div class="tq-craft-base" title="${ITEMS[a].name}">${itemIcon(a, ITEMS[a].icon)}</div>${cells}</div>`;
    }).join('');
  }

  // ==================== 福气临门（5 费专属强化） ====================
  function renderFiveList() {
    const box = $('tqFiveList');
    if (!box) return;
    const keys = Object.keys(UNITS).filter((k) => UNITS[k].cost === 5 && FIVE_BONUS[k])
      .sort((a, b) => (UNITS[a].name < UNITS[b].name ? -1 : 1));
    box.innerHTML = keys.map((k) => {
      const u = UNITS[k], b = FIVE_BONUS[k];
      return `<div class="tq-five-row" title="${b.name}：${b.desc}">
        <div class="tq-five-port">${u.name.slice(0, 1)}</div>
        <div class="tq-five-txt">
          <b>${u.name}<i>${u.skill ? u.skill.name : ''}</i></b>
          <span class="tq-five-name">${b.name}</span>
          <em>${b.desc}</em>
        </div>
      </div>`;
    }).join('');
  }

  // ==================== 羁绊 ====================
  function renderTraits() {
    const act = eng.activeTraits(eng.me.board);
    const cnt = act._count || {};
    // 已激活的羁绊排前面、同档按数量降序：右栏可视区域有限，先让玩家看到「生效中的」
    const keys = Object.keys(TRAITS)
      .filter((k) => (cnt[k] || 0) > 0)
      .sort((a, b) => ((act[b] || 0) - (act[a] || 0)) || ((cnt[b] || 0) - (cnt[a] || 0)));
    $('tqTraits').innerHTML = keys.map((k) => {
      const t = TRAITS[k];
      const n = cnt[k] || 0;
      const lv = act[k] || 0;
      if (!n) return '';
      const nextNeed = t.tiers.find((x) => x > n) || null;
      const cls = lv ? 'is-on' : (nextNeed ? 'is-next' : '');
      // 档位用「实心/空心点」表示已达与未达，比 "2(2/4/6)" 一眼能看出还差几档
      const dots = t.tiers.map((x, i) => (i < lv ? '●' : '○')).join('');
      // 天选会额外 +1，玩家看到「1 个棋子却算 2 个」时要能对得上
      const hasChosen = eng.me.board.some((u) => u.chosenTrait === k);
      const tip = `${t.official || ''}｜档位 ${t.tiers.join('/')}（当前 ${n} 个${lv ? '，已激活第 ' + lv + ' 档' : '，还差 ' + (nextNeed - n) + ' 个'}${hasChosen ? '，含天选 +1' : ''}）${t.note ? '｜' + t.note : ''}`;
      return `<span class="tq-trait ${cls}" data-trait="${k}" title="${tip}">
        ${traitIcon(k, t.icon)} ${t.name} <b>${n}</b><em class="tq-dots">${dots}</em>
      </span>`;
    }).join('') || '<span class="tq-trait">上阵棋子后显示羁绊</span>';
    // 已拿到的江湖机遇（永久增益）也贴在羁绊行尾部，方便随时回看
    const augs = eng.me.augments || [];
    if (augs.length) {
      $('tqTraits').innerHTML += augs.map((a) =>
        `<span class="tq-trait is-aug" title="${a.desc}">${a.icon} ${a.name}</span>`).join('');
    }
  }

  // ==================== 商店 ====================
  function renderShop() {
    const me = eng.me;
    $('tqShop').innerHTML = me.shop.map((k, i) => {
      if (!k) return emptySlot('');
      const ch = (me.chosen && me.chosen[i]) || null;
      const price = ch ? UNITS[k].cost * 3 : UNITS[k].cost;
      const poor = me.gold < price;
      return `<div class="tq-slot${ch ? ' is-chosen-slot' : ''}">${unitCard(k, ch ? 2 : 1, {
        poor: poor, chosen: ch, chosenFull: true, price: price, showSkill: false, showTraits: true, attr: `data-shop="${i}"`,
      })}</div>`;
    }).join('');
    $('tqRefresh').disabled = me.gold < 2;
    $('tqXp').disabled = me.gold < 4 || me.level >= 9;
    if ($('tqShopLv')) {
      const needXp = XP_TABLE[me.level] || 0;
      $('tqShopLv').textContent = me.level >= 9
        ? 'Lv9 · 已满级'
        : `Lv${me.level} · ${me.xp}/${needXp} 经验`;
    }
    const lock = $('tqLock');
    const lockTxt = $('tqLockTxt') || lock;
    if (lockTxt !== lock) lockTxt.textContent = me.locked ? '已锁' : '锁';
    else lock.textContent = me.locked ? '已锁' : '锁';
    lock.classList.toggle('tq-btn-on', !!me.locked);
    lock.classList.toggle('is-on', !!me.locked);
    // 开战按钮：联机显示「准备进度」，单机显示回合
    const fight = $('tqFight');
    if (eng.online) {
      const ready = !!(eng.you && eng.you.ready);
      const w = eng.waiting || { ready: 0, total: 1 };
      fight.textContent = ready ? '已准备 · 等待其他人…' : `准备开战（${w.ready}/${w.total}）`;
      fight.classList.toggle('is-wait', ready);
    } else {
      fight.textContent = eng.round === 1 && eng.phase === 'prep' ? '开始战斗' : '开始战斗（第 ' + eng.round + ' 回合）';
      fight.classList.remove('is-wait');
    }
    fight.disabled = !!eng.pending;
  }

  function msg(t, bad) {
    const el = $('tqMsg');
    el.textContent = t || '';
    el.classList.toggle('bad', !!bad);
    if (t) { clearTimeout(msg._t); msg._t = setTimeout(() => { el.textContent = ''; }, 2600); }
  }

  // 备战盘定尺：敌上我下的一张 7×8 共用蜂窝。
  // 8 行按 0.75 行距密铺 → 盘高 = (7×0.75+1)×格高 = 6.25×格高；
  // 格高 = 格宽×2/√3，盘宽 = 7.5×格宽 ⇒ 宽:高 ≈ 1:1.04。
  // 按实测宽高等比缩放，保证六边形始终是正形（CSS 百分比在窄屏会压扁）。
  // 金铲铲高还原：草地战场更宽，铺满中央（交互坐标仍是百分比，不受影响）
  const ARENA_ASPECT = (BC + 0.5) / (6.25 * 2 / Math.sqrt(3)) * 1.34;  // ≈ 1.39
  function fitBoards() {
    const f = document.querySelector('.tq-field');
    if (!f) return;
    if (!window.matchMedia('(orientation: landscape)').matches) {
      f.style.removeProperty('--aw'); f.style.removeProperty('--ah');
      return;
    }
    const wAvail = f.clientWidth - 12;             // 左右各 6px 呼吸
    const hAvail = f.clientHeight - 4;             // 上下各 2px 呼吸（标签已移入棋盘内）
    const ah = Math.max(140, Math.min(hAvail, wAvail / ARENA_ASPECT, 720));
    f.style.setProperty('--ah', ah.toFixed(1) + 'px');
    f.style.setProperty('--aw', (ah * ARENA_ASPECT).toFixed(1) + 'px');
  }
  window.addEventListener('resize', fitBoards);
  window.addEventListener('orientationchange', () => setTimeout(fitBoards, 120));

  function renderAll() {
    renderTop(); renderOpps(); renderBoard(); renderTraits(); renderItems(); renderBench(); renderShop();
    fitBoards();
    // DOM 刚写入时布局还没结算完，下一帧再量一次才能拿到最终宽高
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(fitBoards);
      requestAnimationFrame(() => sync3D());   // 布局稳定后再同步 3D 棋子位置
    } else sync3D();
  }

  // 程序化 3D 棋子：备战席 + 上场的单位用 3D 手办，商店卡片保持 2D。
  // 3D canvas 是透明覆盖层，DOM 交互完全保留，这里只负责把立绘隐去并同步位置。
  function sync3D() {
    const D3 = window.Tactics3D;
    if (!D3 || !D3.isEnabled()) return;
    const specs = [];
    // 备战席 + 我方上场 + 对手上场：都带 data-key
    // 没开 WebGL 时不打 tq-is3d：否则立绘被隐去、又没有 3D 顶上，会变成空白格
    const has3d = !!(D3.isEnabled && D3.isEnabled());
    if (!has3d) return;
    ['tqBench', 'tqBoardGrid', 'tqFoeGrid'].forEach((id) => {
      const box = document.getElementById(id);
      if (!box) return;
      box.querySelectorAll('.tq-unit[data-key]').forEach((el) => {
        el.classList.add('tq-is3d');
        const star = (el.querySelector('.tq-stars') || {}).textContent || '';
        const chosen = el.classList.contains('is-chosen');
        specs.push({ el: el.querySelector('.tq-portrait') || el, key: el.dataset.key,
          star: Math.max(1, (star.match(/★/g) || []).length), chosen: chosen });
      });
    });
    D3.sync(specs);
  }

  // ==================== 交互 ====================
  // 已选中待穿戴的装备在玩家装备栏的下标；点棋子即穿戴
  let pendingItem = -1;

  function renderItems() {
    const box = $('tqItems');
    if (!box) return;
    const list = eng.me.items || [];
    // 固定画 10 格（金铲铲的装备栏就是固定格数），有装备的占前排，其余是空槽
    const total = Math.max(10, list.length);
    let html = list.map((it, i) => {
      const same = list.filter((x) => x.key === it.key).length;
      const isSel = i === pendingItem;
      return `<div class="tq-item ${isSel ? 'is-sel' : ''}" data-item="${i}" title="${it.name} ${describeStat(it.stat, it)}">
        ${itemIcon(it.key, it.icon)}${same > 1 && i === list.findIndex((x) => x.key === it.key) ? `<span class="tq-item-cnt">${same}</span>` : ''}
      </div>`;
    }).join('');
    for (let i = list.length; i < total; i++) html += '<div class="tq-eslot"></div>';
    box.innerHTML = html;
    box.title = list.length ? '' : '暂无装备（每回合有几率掉落；卖掉带装备的棋子会退回）';
  }

  function describeStat(st, item) {
    if (item && item.emblem && item.trait && TRAITS[item.trait]) {
      return `额外 +1 ${TRAITS[item.trait].name}羁绊`;
    }
    const p = [];
    if (st.atk) p.push('攻击+' + st.atk);
    if (st.hp) p.push('生命+' + st.hp);
    if (st.armor) p.push('护甲+' + st.armor);
    if (st.crit) p.push('暴击+' + Math.round(st.crit * 100) + '%');
    if (st.sp) p.push('技能+' + Math.round(st.sp * 100) + '%');
    if (st.mana) p.push('法力+' + st.mana);
    if (st.as) p.push('攻速+' + Math.round(st.as * 100) + '%');
    return p.join(' ') || '';
  }

  // 横屏强制：竖屏时用遮罩挡住，按钮尝试「全屏 + 锁横屏」（不支持就靠用户手动横过来）
  function bindRotate() {
    const btn = $('tqRotateBtn');
    if (!btn) return;
    btn.addEventListener('click', async () => {
      try {
        const el = document.documentElement;
        if (el.requestFullscreen) await el.requestFullscreen();
        if (screen.orientation && screen.orientation.lock) await screen.orientation.lock('landscape');
      } catch (e) { /* 浏览器不支持方向锁定：提示已显示，转手机即可 */ }
    });
  }

  function bindOnce() {
    // 商店购买
    $('tqShop').addEventListener('click', async (ev) => {
      const card = ev.target.closest('[data-shop]');
      if (!card || busy) return;
      const i = Number(card.dataset.shop);
      const r = await eng.buy(eng.me, i);
      if (!r.ok) { msg(r.error, true); return; }
      if (r.refund) { msg('备战席已满，已退还金币'); SFX.play('tap'); }
      else if (r.chosen) { msg('◈ 天选入手：' + (TRAITS[r.chosenTrait] ? TRAITS[r.chosenTrait].name + ' +1' : '额外 +1 羁绊')); SFX.play('star'); }
      else if (r.merged) { msg('✦ 合成升星！'); SFX.play('star'); }
      else { msg('已买入'); SFX.play('buy'); }
      renderAll();
    });
    // 备战席：点一下选中 → 点棋盘格子落子；再点一次取消；双击卖出
    const clickBench = async (ev) => {
      const card = ev.target.closest('[data-area]');
      if (!card || busy) return;
      const idx = Number(card.dataset.idx);
      const me = eng.me;
      const u = me.bench[idx];
      if (!u) return;
      // 有选中的装备 → 优先穿戴
      if (pendingItem >= 0) {
        const r = await eng.equip(me, pendingItem, 'bench', idx);
        if (!r.ok) { msg(r.error, true); return; }
        pendingItem = -1;
        SFX.play(r.crafted ? 'craft' : 'tap');
        msg(r.crafted ? '✦ 装备合成成功！' : '装备已穿戴');
        renderAll();
        return;
      }
      // 双击卖出
      if (card._lastClick && Date.now() - card._lastClick < 380) {
        const r = await eng.sell(me, 'bench', idx);
        if (r.ok) msg(`卖出 ${UNITS[u.key].name}，退回 ${r.refund} 金`);
        card._lastClick = 0;
        pendingBench = -1;
        renderAll();
        return;
      }
      card._lastClick = Date.now();
      if (pendingBench === idx) { pendingBench = -1; msg('已取消选中'); renderAll(); return; }
      pendingBench = idx;
      renderAll();
      msg(`已选中 ${UNITS[u.key].name}，点棋盘上的空格放上去（绿框为可选位置）`);
    };

    // 棋盘：点空格落子；点已有棋子收回（有选中装备则优先穿戴）
    const clickBoard = async (ev) => {
      if (busy) return;
      const me = eng.me;
      const card = ev.target.closest('[data-area]');
      const cell = ev.target.closest('[data-cell]');
      if (!cell) return;
      const parts = cell.dataset.cell.split(',');
      const c = Number(parts[0]), rr = Number(parts[1]);
      if (card) {
        const idx = Number(card.dataset.idx);
        const u = me.board[idx];
        if (!u) return;
        if (pendingItem >= 0) {
          const res = await eng.equip(me, pendingItem, 'board', idx);
          if (!res.ok) { msg(res.error, true); return; }
          pendingItem = -1;
          msg(res.crafted ? '✦ 装备合成成功！' : '装备已穿戴');
          renderAll();
          return;
        }
        if (card._lastClick && Date.now() - card._lastClick < 380) {
          const res = await eng.sell(me, 'board', idx);
          if (res.ok) msg(`卖出 ${UNITS[u.key].name}，退回 ${res.refund} 金`);
          card._lastClick = 0;
          renderAll();
          return;
        }
        card._lastClick = Date.now();
        if (pendingBench >= 0) { msg('这一格已经有棋子了，换个空格', true); return; }
        const res = await eng.undeploy(me, idx);
        if (!res.ok) { msg(res.error, true); return; }
        msg('已收回备战席');
        renderAll();
        return;
      }
      if (pendingBench < 0) { msg('先在备战席点一个棋子，再点格子', true); return; }
      const res = await eng.deploy(me, pendingBench, { c: c, r: rr });
      if (!res.ok) { msg(res.error, true); return; }
      pendingBench = -1;
      renderAll();
    };
    $('tqBoardGrid').addEventListener('click', clickBoard);
    $('tqBench').addEventListener('click', clickBench);

    // 装备栏：点选中，再点棋子穿戴
    if ($('tqItems')) {
      $('tqItems').addEventListener('click', (ev) => {
        const el = ev.target.closest('[data-item]');
        if (!el) return;
        const i = Number(el.dataset.item);
        pendingItem = (pendingItem === i) ? -1 : i;
        renderItems();
        if (pendingItem >= 0) msg('已选中装备，点棋盘/备战席上的棋子穿戴');
      });
    }
    // 选秀：点一格带走（棋子 + 装备）
    $('tqDraftRing').addEventListener('click', async (ev) => {
      const cell = ev.target.closest('[data-draft]');
      if (!cell) return;
      const r = eng.online ? await eng.pickCarousel(Number(cell.dataset.draft))
        : eng.pickCarousel(Number(cell.dataset.draft));
      if (!r.ok) { msg(r.error || '选择失败', true); return; }
      if (r.waiting) {
        // 联机：还有其他真人没挑，弹层留着，自己这一格已锁定
        $('tqDraftRing').innerHTML = '<p class="tq-modal-sub">你已选好，等其他人挑完…</p>';
        renderAll();
        return;
      }
      $('tqDraft').classList.add('hidden');
      renderAll();
      msg(`选秀：拿到 ${r.unit} + ${r.item}${r.refund ? '（备战席满，已折金币）' : ''}`);
    });
    // 江湖机遇：三选一
    $('tqAugList').addEventListener('click', async (ev) => {
      const card = ev.target.closest('[data-aug]');
      if (!card) return;
      const idx = Number(card.dataset.aug);
      const r = eng.online ? await eng.pickAugment(eng.me, idx) : eng.pickAugment(eng.me, idx);
      if (!r.ok) { msg(r.error || '选择失败', true); return; }
      $('tqAugList').innerHTML = `<p class="tq-modal-sub">已选择「${r.augment.name}」，等其他人选完…</p>`;
      renderAll();
      if (!eng.online || !eng.pending) {
        $('tqAug').classList.add('hidden');
        msg(`机遇：${r.augment.name} —— ${r.augment.desc}`);
      }
    });
    // 强化符文：花金币刷新三选一
    $('tqAugReroll').addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      try {
        const r = eng.online ? await eng.rerollAugment(eng.me) : eng.rerollAugment(eng.me);
        if (!r.ok) { msg(r.error || '刷新失败', true); return; }
        SFX.play('refresh');
        $('tqAug').dataset.sig = '';   // 强制重绘新选项
        showAugment();
        renderAll();
        msg(r.free ? '已免费刷新强化符文（本次选择仅一次免费）' : `已刷新强化符文（-${r.cost || AUGMENT_REROLL_COST} 金）`);
      } finally { busy = false; }
    });
    $('tqRefresh').addEventListener('click', async () => {
      if (busy) return;
      const r = await eng.rollShop(eng.me, false);
      if (!r.ok) { msg(r.error, true); return; }
      SFX.play('refresh');
      renderAll();
    });
    $('tqXp').addEventListener('click', async () => {
      if (busy) return;
      const before = eng.me.level;
      const r = await eng.buyXp(eng.me);
      if (!r.ok) { msg(r.error, true); return; }
      const up = eng.me.level > before;
      msg(up ? `▲ 升到 ${eng.me.level} 级，可上阵 ${eng.me.level} 个` : '经验 +4');
      SFX.play(up ? 'level' : 'tap');
      renderAll();
    });
    $('tqLock').addEventListener('click', async () => {
      const v = !eng.me.locked;
      if (eng.online) await eng.setLock(v);
      else eng.me.locked = v;
      renderShop();
    });
    $('tqFight').addEventListener('click', () => startRound());
    // 音效开关：图标随状态切换，静音持久化
    // 首次交互后启动 BGM（浏览器策略：必须有用户手势才允许出声）
    if (!window.__tqBgmStarted) {
      const kick = () => {
        window.__tqBgmStarted = true;
        if (SFX.bgm && !SFX.isMuted()) SFX.bgm(true);
        document.removeEventListener('pointerdown', kick);
      };
      document.addEventListener('pointerdown', kick);
    }
    if ($('tqSfx')) {
      const paintSfx = () => {
        const m = SFX.isMuted();
        $('tqSfx').textContent = m ? '🔇' : '🔊';
        $('tqSfx').classList.toggle('tq-sfx-off', m);
      };
      paintSfx();
      $('tqSfx').addEventListener('click', () => {
        SFX.toggle(); paintSfx();
        if (SFX.isMuted()) { if (SFX.bgm) SFX.bgm(false); }
        else { SFX.play('tap'); if (SFX.bgm) SFX.bgm(true); }
      });
    }
    if ($('tqCraftBtn')) {
      $('tqCraftBtn').addEventListener('click', () => { renderCraftTable(); $('tqCraft').classList.remove('hidden'); });
    }
    if ($('tqCraftClose')) $('tqCraftClose').addEventListener('click', () => $('tqCraft').classList.add('hidden'));
    if ($('tqFiveBtn')) $('tqFiveBtn').addEventListener('click', () => {
      renderFiveList(); $('tqFive').classList.remove('hidden'); SFX.play('tap');
    });
    if ($('tqFiveClose')) $('tqFiveClose').addEventListener('click', () => $('tqFive').classList.add('hidden'));
    // 点羁绊 → 图鉴（该体系全部棋子 + 已上阵/已拥有标记）
    if ($('tqTraits')) {
      $('tqTraits').addEventListener('click', (ev) => {
        const el = ev.target.closest('[data-trait]');
        if (el) openTraitDetail(el.dataset.trait);
      });
    }
    if ($('tqTraitClose')) $('tqTraitClose').addEventListener('click', () => $('tqTrait').classList.add('hidden'));
    // 点金币看下回合收入明细（基础 / 利息 / 连胜 / 商贩 / 机遇）
    if ($('tqGold')) {
      // 绑在父级资源块上，点「💰金币」整块都能触发（数字本身可点区域太小）
      ($('tqGold').parentElement || $('tqGold')).addEventListener('click', () => {
        if (typeof eng.incomePreview !== 'function') return;
        const inc = eng.incomePreview(eng.me);
        const parts = [`基础 ${inc.base}`];
        if (inc.interest) parts.push(`利息 ${inc.interest}（上限 ${inc.interestCap}）`);
        if (inc.streakBonus) parts.push(`${inc.streak > 0 ? '连胜' : '连败'} ${inc.streakBonus}`);
        if (inc.tradeBonus) parts.push(`羁绊 ${inc.tradeBonus}`);
        if (inc.augGold) parts.push(`机遇 ${inc.augGold}`);
        msg(`下回合收入 ${inc.total} 金：${parts.join(' + ')}（利息按当前 ${eng.me.gold} 金算）`);
      });
    }
    if ($('tqSkip')) $('tqSkip').addEventListener('click', () => {
      battleSkip = true;
      // 跳过演出时立刻收起羁绊横幅与技能横幅，别让它们挂在结果画面上
      ['tqTraitBannerA', 'tqTraitBannerB', 'tqSkillFlash'].forEach((id) => {
        const el = $(id); if (el) el.classList.remove('is-on');
      });
    });

    // ===== 开局模式选择：单机 / 建房 / 加入（原独立大厅合并到这里）=====
    if ($('tqSolo')) $('tqSolo').addEventListener('click', () => {
      closeEntry();
      newGame();
    });
    if ($('lbCreate')) $('lbCreate').addEventListener('click', async () => {
      if (entryBusy) return;
      entryBusy = true;
      $('lbCreate').textContent = '正在建房…';
      const r = await entryApi('/create', { name: nickname() || '房主' });
      entryBusy = false;
      $('lbCreate').textContent = '创建房间';
      if (!r.ok) { entryErr(r.error || '建房失败'); return; }
      enterRoom(r.code, r.token);
    });
    if ($('lbJoin')) $('lbJoin').addEventListener('click', async () => {
      if (entryBusy) return;
      const code = ($('lbCode').value || '').trim().toUpperCase();
      if (!code) { entryErr('先填房间号'); return; }
      entryBusy = true;
      const r = await entryApi('/join', { code: code, name: nickname() || '玩家' });
      entryBusy = false;
      if (!r.ok) { entryErr(r.error || '加入失败'); return; }
      enterRoom(r.code, r.token);
    });
    if ($('lbCode')) $('lbCode').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') $('lbJoin').click();
    });
    if ($('tqMode')) $('tqMode').addEventListener('click', () => {
      if (!confirm('返回模式选择？当前对局进度将丢失。')) return;
      leaveToEntry();
    });

    // 联机：房主点开始（空位 AI 补）
    $('tqLobbyStart').addEventListener('click', async () => {
      const r = await eng.startGame();
      if (!r || !r.ok) { msg((r && r.error) || '开始失败', true); return; }
      $('tqLobby').classList.add('hidden');
      renderAll();
      msg(`开局！${r.humans} 个真人 + ${r.ai} 个 AI`);
    });
    $('tqExit').addEventListener('click', () => {
      if (eng && eng.phase !== 'over' && !confirm(eng.online ? '退出本局？座位会交给 AI 托管。' : '退出本局？进度不保存。')) return;
      if (eng && eng.online) eng.leave().then(() => { location.href = '/?me=1'; });
      else location.href = '/?me=1';
    });
    $('tqBack').addEventListener('click', () => {
      if (eng && eng.online) eng.leave().then(() => { location.href = '/?me=1'; });
      else location.href = '/?me=1';
    });
    $('tqAgain').addEventListener('click', async () => {
      $('tqOver').classList.add('hidden');
      if (eng && eng.online) {
        // 联机不重开同一局：退回模式选择层，重新建房 / 加入
        await eng.leave();
        eng = null;
        openEntry();
        return;
      }
      newGame();
    });
  }

  // ==================== 选秀 / 江湖机遇 ====================
  function showDraft() {
    const pool = eng.carouselPool || [];
    if (!pool.length) {
      // 联机时别人先挑完、池子空了也要收层，否则会留一个空壳挡住操作
      if (eng.pending !== 'carousel') $('tqDraft').classList.add('hidden');
      return;
    }
    const sig = pool.map((c) => c.key + c.itemKey).join(',');
    if (!$('tqDraft').classList.contains('hidden') && $('tqDraft').dataset.sig === sig) return;
    $('tqDraft').dataset.sig = sig;
    $('tqDraftRound').textContent = eng.round;
    if (eng.you && eng.you.carouselPicked) {
      $('tqDraftRing').innerHTML = '<p class="tq-modal-sub">你已选好，等其他人挑完…</p>';
      $('tqDraft').classList.remove('hidden');
      return;
    }
    $('tqDraftRing').innerHTML = pool.map((cell, i) => {
      const u = UNITS[cell.key];
      const it = ITEMS[cell.itemKey];
      const dTraits = u.traits || [];
      return `<div class="tq-draft-cell" data-draft="${i}">
        <div class="tq-draft-img tq-portrait">${artHtml(cell.key, u.name)}</div>
        <span class="tq-draft-cost">${u.cost}</span>
        <span class="tq-draft-item" title="${it.name}">${itemIcon(cell.itemKey, it.icon)}</span>
        ${dTraits.length ? `<span class="tq-draft-trs">${traitBadges(dTraits, { max: 2 })}</span>` : ''}
        <span class="tq-draft-name">${u.name}</span>
      </div>`;
    }).join('');
    $('tqDraft').classList.remove('hidden');
  }

  function showAugment() {
    const list = eng.augOffer || [];
    if (!list.length) {
      if (eng.pending !== 'augment') $('tqAug').classList.add('hidden');
      return;
    }
    const sig = list.join(',') + '|' + (eng.you && eng.you.augPicked ? 1 : 0);
    if (!$('tqAug').classList.contains('hidden') && $('tqAug').dataset.sig === sig) return;
    $('tqAug').dataset.sig = sig;
    const left = AUGMENT_ROUNDS.filter((r) => r > eng.round).length;
    $('tqAugCount').textContent = left;
    if (eng.you && eng.you.augPicked) {
      $('tqAugList').innerHTML = '<p class="tq-modal-sub">已选择，等其他人选完…</p>';
      $('tqAug').classList.remove('hidden');
      return;
    }
    $('tqAugList').innerHTML = list.map((k, i) => {
      const a = AUGMENTS[k];
      if (!a) return '';
      const tierName = a.tier === 2 ? '稀有' : (a.tier === 3 ? '传说' : '普通');
      return `<div class="tq-aug-card t${a.tier}" data-aug="${i}">
        <div class="tq-aug-card-glow"></div>
        <div class="tq-aug-crest"><span class="tq-aug-crest-eye">◆</span></div>
        <div class="tq-aug-medal"><span>${a.icon}</span></div>
        <div class="tq-aug-cardname tq-aug-name">${a.name}</div>
        <div class="tq-aug-tier t${a.tier}">${tierName}</div>
        <div class="tq-aug-carddesc tq-aug-desc">${a.desc}</div>
        <div class="tq-aug-cardpick">选择</div>
      </div>`;
    }).join('');
    // 刷新按钮：首次免费，之后 2 金；金币不足时禁用并提示
    const rr = $('tqAugReroll');
    if (rr) {
      const cost = (typeof AUGMENT_REROLL_COST !== 'undefined') ? AUGMENT_REROLL_COST : 2;
      const gold = eng.me ? (eng.me.gold || 0) : 0;
      const free = !!(eng.me && !eng.me._augRerolled);
      rr.disabled = !free && gold < cost;
      rr.title = free ? '本次强化可免费刷新一次' : (gold < cost ? `金币不足（需 ${cost} 金）` : `花 ${cost} 金重随这三个符文`);
      const costEl = $('tqAugRerollCost');
      if (costEl) costEl.textContent = free ? '免费' : (cost + ' 金');
    }
    $('tqAug').classList.remove('hidden');
  }

  function handlePending(pending) {
    if (!pending) {
      // 没有待办了就收层：联机时「别人挑完」是从 pending 变 null 通知的，
      // 只处理非空值会导致自己那个「已选好，等待」的层永远挂在屏幕上。
      const d = $('tqDraft'); const a = $('tqAug');
      const wasOpen = (d && !d.classList.contains('hidden')) || (a && !a.classList.contains('hidden'));
      if (d) d.classList.add('hidden');
      if (a) a.classList.add('hidden');
      // 收层时必须重绘顶栏：开战按钮的 disabled 是跟着 pending 走的，
      // 不重绘就会出现「选完了但按钮还是灰的、点不动」的死锁
      if (wasOpen) renderTop();
      return;
    }
    try {
      if (pending === 'carousel') showDraft();
      else if (pending === 'augment') showAugment();
    } catch (e) {
      window.__tqErr = String(e && e.message || e);
    }
  }

  // ==================== 联机大厅 ====================
  function showLobby() {
    if (!eng.online || eng.started) { $('tqLobby').classList.add('hidden'); return; }
    $('tqLobbyCode').textContent = eng.room;
    const seats = eng.seats || [];
    const myPid = eng.you ? eng.you.pid : -1;
    let html = '';
    for (let i = 0; i < 8; i++) {
      const p = eng.players[i];
      const seat = seats.find((x) => x.pid === i);
      const isYou = seat && seat.pid === myPid;
      if (seat) {
        html += `<div class="tq-lobby-seat is-human ${isYou ? 'is-you' : ''}">
          <b>${p ? p.name : seat.name}${isYou ? '（你）' : ''}</b><i>${seat.host ? '房主' : '真人'}</i></div>`;
      } else {
        html += `<div class="tq-lobby-seat is-ai"><b>${p ? p.name : 'AI'}</b><i>AI 补位</i></div>`;
      }
    }
    $('tqLobbyList').innerHTML = html;
    const isHost = !!eng.host;
    $('tqLobbyStart').classList.toggle('hidden', !isHost);
    $('tqLobbyWait').classList.toggle('hidden', isHost);
    $('tqLobbyHint').textContent = isHost
      ? `目前 ${seats.length} 个真人，开始后剩余 ${8 - seats.length} 个座位由 AI 接管。房间号：${eng.room}`
      : '等房主点开始，剩余座位会自动由 AI 补齐。';
    $('tqLobby').classList.remove('hidden');
  }

  // 联机状态变化回调（每秒轮询，只在状态真的变了才进来）
  function onRemoteChange(info) {
    if (info && info.gone) {
      alert('房间已解散');
      leaveToEntry();
      return;
    }
    if (!eng.started) { showLobby(); renderTop(); return; }
    $('tqLobby').classList.add('hidden');
    // 战斗演出中不重绘整页（会打断动画），但顶栏按钮和选秀/机遇弹层必须照常更新：
    // 只刷商店的话，对方还在演出时我这边就收不到本回合的弹层，会一直卡在「开战灰按钮」。
    if (busy) { renderShop(); renderTop(); handlePending(eng.pending); return; }
    if (!(info && info.changed)) {
      // 状态没变：只兜底检查一次待办（showX 内部有去重，不会重复重绘）
      handlePending(eng.pending);
      return;
    }
    renderAll();
    if (eng.phase === 'over') { showOver(); return; }
    handlePending(eng.pending);
  }

  // ==================== 战斗演出 ====================
  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
  // 跳过标记：点「跳过」后本次演出直接跳到结果定格（不影响结算数据）
  let battleSkip = false;

  // 在棋子卡上飘一段文字（伤害数字 / 技能名 / 治疗量），播完自动移除
  let floatSeq = 0;
  function spawnFloat(el, text, cls) {
    if (!el || !text) return;
    // 同一张卡上最多同时 2 条飘字：多技能连续触发时会叠成一团、完全看不清
    if (el.querySelectorAll('.tq-fx').length >= 2) return;
    const span = document.createElement('span');
    span.className = 'tq-fx ' + (cls || '');
    span.textContent = text;
    // 左右轻微错位，避免两条飘字叠在一起
    floatSeq += 1;
    span.style.marginLeft = ((floatSeq % 3) - 1) * 9 + 'px';
    el.appendChild(span);
    // 暴击数字用更慢的弹出动画，存活时间跟动画对齐
    const life = cls && cls.indexOf('tq-dmg-crit') >= 0 ? 520 : 720;
    setTimeout(() => { if (span.parentNode) span.parentNode.removeChild(span); }, life);
  }

  // 战斗层是否启用 3D 小人：有 WebGL 就用 3D 打架，没有就回退到立绘卡（优雅降级）
  function battle3dOn() {
    const D3 = window.Tactics3D;
    if (!D3 || !D3.THREE) return false;
    try { if (D3.enable && !D3.isEnabled()) D3.enable(); } catch (e) { return false; }
    return !!(D3.isEnabled && D3.isEnabled());
  }

  function battleUnitHtml(u, side, style) {
    // 野怪在战斗层也显示名字：玩家得知道自己在打什么
    const isMon = !UNITS[u.key];
    const def = UNITS[u.key] || (E.MONSTERS && E.MONSTERS[u.key]) || { name: u.name || u.key };
    const star = Math.max(1, Math.min(3, u.star || 1));
    const traits = isMon ? '' : (def.traits || []);
    const badges = traits.length ? traitBadges(traits, { max: 2 }) : '';
    const on3d = battle3dOn();
    // 3D 模式下立绘层透明，但 DOM 仍保留（3D 靠它定位、点击、读血量），
    // 名字与羁绊角标继续显示在血条旁边，不影响辨识。
    // 3D 模式下容器要可溢出：尸体倒地时人物会伸出格子，不能裁掉。
    const wrapStyle = (style || '') + (on3d ? ';overflow:visible' : '');
    return `<div class="tq-bu${isMon ? ' is-monster' : ''}${on3d ? ' is-3d' : ''}" data-bu="${side}-${u.idx}"
      data-key="${u.key}" data-star="${star}"${u.chosen ? ' data-chosen="1"' : ''} style="${wrapStyle}">
      <span class="tq-bu-stars">${'★'.repeat(star)}</span>
      <div class="tq-bu-av">${artHtml(u.key, def.name)}
        <span class="tq-bu-info"><b class="tq-bu-name">${def.name}</b>${badges ? `<span class="tq-bu-trs">${badges}</span>` : ''}</span>
      </div>
      <span class="tq-hpb"><i style="width:100%"></i><em class="tq-hpb-lag" style="width:100%"></em></span>
    </div>`;
  }

  // 把战斗层所有单位同步给 3D 层（进入战斗 / 单位移动 / 死亡后调用）
  function syncBattle3d(sim) {
    const D3 = window.Tactics3D;
    if (!D3 || !battle3dOn()) return false;
    const specs = [];
    ['A', 'B'].forEach((side) => {
      (sim[side] || []).forEach((u) => {
        const el = document.querySelector(`[data-bu="${side}-${u.idx}"]`);
        if (el) specs.push({ el, key: u.key, star: u.star, chosen: !!u.chosen });
      });
    });
    D3.sync(specs, { battle: true });
    return true;
  }

  function sharedStyle(c, r, side) {
    const p = sharedPos(c, r, side);
    return `left:${p.left};top:${p.top}`;
  }

  // 战斗开场的羁绊激活横幅：从 sim 单位的 act 反推双方激活的羁绊。
  // 引擎已把 activeTraits 挂到每个参战单位(u.act)，无需改引擎就能拿到。
  function traitsFromSide(arr) {
    const act = (arr && arr[0] && arr[0].act) || {};
    return Object.keys(act).filter((k) => k !== '_count' && TRAITS[k] && act[k] > 0)
      .sort((a, b) => act[b] - act[a]);
  }
  function showTraitBanner(id, arr, isFoe) {
    const el = $(id);
    if (!el) return;
    const keys = traitsFromSide(arr);
    if (!keys.length) { el.classList.remove('is-on'); el.innerHTML = ''; return; }
    const chips = keys.map((k) => {
      const t = TRAITS[k], lv = arr[0].act[k];
      const hi = (k === 'fuxing' || k === 'tianshen') ? ' is-hi' : '';
      return `<span class="tq-tb-chip${hi}" title="${t.official || t.name}">${traitIcon(k, t.icon)}<b>${t.name}</b><i>${lv}</i></span>`;
    }).join('');
    el.innerHTML = `<span class="tq-tb-title">${isFoe ? '对手羁绊' : '我方羁绊'}</span><div class="tq-tb-chips">${chips}</div>`;
    el.classList.remove('is-on');
    void el.offsetWidth;
    el.classList.add('is-on');
  }

  // 技能横幅：金铲铲施法时屏幕下方会推一条金色技能名
  function flashSkill(who, label, name) {
    const el = $('tqSkillFlash');
    if (!el || !name) return;
    el.innerHTML = `<b>${name}</b><span>${who}${label && label !== '技能' ? ' · ' + label : ''}</span>`;
    el.classList.remove('is-on');
    void el.offsetWidth;
    el.classList.add('is-on');
  }

  // ==================== 战斗打击感 ====================
  // 伤害数字分色：普攻白、暴击金（大字+外发光）、技能紫、真伤红、治疗绿
  const DMG_CLS = { atk: 'tq-dmg-hit', crit: 'tq-dmg-crit', skill: 'tq-dmg-skill', heal: 'tq-dmg-heal' };

  function dmgFloat(el, ev) {
    if (!el) return;
    const n = Math.round(ev.dmg || 0);
    if (!n) return;
    const isHeal = ev.kind === 'heal';
    const cls = isHeal ? DMG_CLS.heal : (ev.crit ? DMG_CLS.crit : (ev.kind === 'skill' || ev.kind === 'stun' ? DMG_CLS.skill : DMG_CLS.atk));
    spawnFloat(el, (isHeal ? '+' : '-') + n, cls);
  }

  // 把一条战斗事件翻译成「动作 + 特效 + 音效」
  function playHitFx(ev) {
    const D3 = window.Tactics3D;
    if (!D3 || !D3.isEnabled || !D3.isEnabled()) return;
    const foeSide = ev.a === 'A' ? 'B' : 'A';
    const attacker = `[data-bu="${ev.a}-${ev.from}"]`;
    const target = `[data-bu="${foeSide}-${ev.to}"]`;
    const keyFrom = `${ev.a}-${ev.from}`;
    const dir = D3.dirBetween(attacker, target);
    if (ev.kind === 'atk') {
      D3.playLunge(keyFrom, dir);
      D3.slashAt(attacker, target, ev.crit ? '#ffd45e' : '#e8f4ff', !!ev.crit);
      D3.sparksAt(target, ev.crit ? '#ffcf4d' : '#dff0ff', ev.crit ? 9 : 4, ev.crit ? 1.4 : 0.9);
      D3.playHit(`${foeSide}-${ev.to}`, -dir);
      if (ev.crit) D3.shake(0.12, 0.22);
    } else if (ev.kind === 'skill' || ev.kind === 'stun') {
      D3.playLunge(keyFrom, dir);
      D3.slashAt(attacker, target, '#c9a3ff', true);
      D3.shockAt(target, '#b98bff', 0.9);
      D3.sparksAt(target, '#d9b8ff', 7, 1.2);
      D3.playHit(`${foeSide}-${ev.to}`, -dir);
      D3.shake(0.07, 0.2);
    } else if (ev.kind === 'heal') {
      D3.healAt(`[data-bu="${ev.a}-${ev.to}"]`, '#7df7a8');
    } else if (ev.kind === 'shield') {
      D3.healAt(`[data-bu="${ev.a}-${ev.to}"]`, '#7fd6ff');
    } else if (ev.kind === 'summon') {
      // 加里奥落地：大范围冲击波 + 强震屏
      D3.shockAt(`[data-bu="${ev.a}-${ev.from}"]`, '#ff8a5c', 2.6);
      D3.shake(0.20, 0.45);
    } else if (ev.kind === 'overtime') {
      D3.shake(0.05, 0.3);
    }
  }

  async function animateBattle(sim, foeName, roundNo) {
    const box = $('tqBattle');
    const showRound = Number(roundNo) || eng.round;
    const stage = Math.floor((showRound - 1) / 4) + 1;
    const sub = ((showRound - 1) % 4) + 1;
    const me = eng.me;
    const foe = (eng.players || []).find((p) => p.name === foeName && p.id !== 0)
      || (eng.players || []).find((p) => p.name === foeName) || {};
    const clampHp = (v) => Math.max(0, Math.min(100, Number(v) || 0));
    if ($('tqBhStage')) $('tqBhStage').textContent = stage + '-' + sub;
    $('tqBattleHead').textContent = `第 ${showRound} 回合 · 对手 ${foeName}`;
    if ($('tqBhMyName')) $('tqBhMyName').textContent = me.name || '你';
    if ($('tqBhFoeName')) $('tqBhFoeName').textContent = foeName;
    if ($('tqBhMyHpNum')) $('tqBhMyHpNum').textContent = me.hp;
    if ($('tqBhFoeHpNum')) $('tqBhFoeHpNum').textContent = foe.hp != null ? foe.hp : 100;
    if ($('tqBhMyHp')) $('tqBhMyHp').style.width = clampHp(me.hp) + '%';
    if ($('tqBhFoeHp')) $('tqBhFoeHp').style.width = clampHp(foe.hp != null ? foe.hp : 100) + '%';
    if ($('tqBhMyAv')) $('tqBhMyAv').textContent = String(me.name || '我').slice(0, 1);
    if ($('tqBhFoeAv')) $('tqBhFoeAv').textContent = String(foeName).slice(0, 1);

    // 共用战场：先铺 7×8=56 个格子做参照，再叠双方单位
    let cells = '';
    for (let r = 0; r < SH_ROWS; r++) {
      for (let c = 0; c < BC; c++) {
        const l = (c + ((r & 1) ? 0.5 : 0)) * SH_UNIT;
        cells += `<div class="tq-cell" style="left:${l.toFixed(2)}%;top:${(r * SH_ROW).toFixed(2)}%;`
          + `width:${SH_UNIT.toFixed(2)}%;height:${SH_CELL_H}%"></div>`;
      }
    }
    $('tqBattleCells').innerHTML = cells;

    const place = (u, side) => {
      const p = u.pos || { c: u.idx % BC, r: Math.floor(u.idx / BC) };
      return battleUnitHtml(u, side, sharedStyle(p.c, p.r, side));
    };
    $('tqRowB').innerHTML = sim.B.map((u) => place(u, 'B')).join('');
    $('tqRowA').innerHTML = sim.A.map((u) => place(u, 'A')).join('');
    $('tqBattleMsg').textContent = '';
    // 3D 上场：DOM 层继续负责定位/血条/点击，立绘隐去，小人由 WebGL 画
    syncBattle3d(sim);
    const D3 = window.Tactics3D;
    if (D3 && D3.showBuddy) D3.showBuddy();
    if ($('tqSkillFlash')) $('tqSkillFlash').classList.remove('is-on');
    // 羁绊激活横幅：双方各亮 1.6s，随后淡出，不挡后续战斗
    showTraitBanner('tqTraitBannerA', sim.A, false);
    showTraitBanner('tqTraitBannerB', sim.B, true);
    battleSkip = false;
    const use3d = battle3dOn();
    box.classList.toggle('is-3d-on', use3d);
    box.classList.remove('hidden');
    box.classList.remove('is-replay');
    void box.offsetWidth;          // 强制重排，让入场动画每次都能重播
    box.classList.add('is-replay');

    const units = {};
    sim.A.forEach((u) => { units['A-' + u.idx] = Object.assign({}, u); });
    sim.B.forEach((u) => { units['B-' + u.idx] = Object.assign({}, u); });

    const byTick = {};
    sim.events.forEach((e) => { (byTick[e.t] = byTick[e.t] || []).push(e); });
    const maxT = Math.min(sim.ticks, 300);
    const step = Math.max(1, Math.ceil(maxT / 26));   // 最多播 26 帧，控制时长 ~2.6s

    let frames = 0;
    for (let t = 1; t <= maxT; t += step) {
      if (battleSkip) break;
      frames += 1;
      const evs = [];
      for (let k = t; k < t + step; k++) if (byTick[k]) evs.push(...byTick[k]);
      // 走位：六边形格子上平滑移动（CSS transition 负责动画）
      let moved = false;
      evs.filter((e) => e.kind === 'move' || e.kind === 'jump').forEach((e) => {
        const el = document.querySelector(`[data-bu="${e.a}-${e.from}"]`);
        if (!el) return;
        const p = sharedPos(e.c, e.r, e.a);
        el.style.left = p.left;
        el.style.top = p.top;
        moved = true;
      });
      // 3D 小人跟着 DOM 走：位置一变就重新绑定一次（成本很低，只在移动帧发生）
      if (moved && window.Tactics3D && window.Tactics3D.isEnabled && window.Tactics3D.isEnabled()) {
        syncBattle3d(sim);
      }
      evs.forEach((e) => {
        if (e.kind === 'move') return;
        const tgt = units[e.a === 'A' ? 'B-' + e.to : 'A-' + e.to];
        if (!tgt) return;
        tgt.hp -= e.dmg * (1);   // 视觉上按事件扣血（真实值已按比例）
      });
      // 用最终血量比例同步（避免视觉与结果不符）
      Object.keys(units).forEach((key) => {
        const u = units[key];
        const side = key[0];
        const orig = (side === 'A' ? sim.A : sim.B).find((x) => x.idx === u.idx);
        if (!orig) return;
        // 按时间线性逼近真实剩余血量
        const ratio = t / maxT;
        const cur = Math.max(0, orig.hp * (1 - ratio) + (orig.hp > 0 ? 0 : 0));
        const el = document.querySelector(`[data-bu="${key}"]`);
        if (!el) return;
        const bar = el.querySelector('.tq-hpb i');
        const lag = el.querySelector('.tq-hpb-lag');
        const fake = Math.max(0, Math.round(100 * (Math.max(0, orig.hp * (1 - ratio)) / orig.maxHp)));
        if (bar) bar.style.width = fake + '%';
        if (lag) lag.style.width = fake + '%';   // CSS transition 让它慢半拍回落
        if (fake <= 0 && !el.classList.contains('is-dead')) {
          el.classList.add('is-dead');
          if (window.Tactics3D && window.Tactics3D.playDeath) window.Tactics3D.playDeath(key);
        }
        void cur;
      });
      // 技能/治疗/护盾类事件在顶部提示（普通攻击靠血条与受击闪白表达）
      const skEv = evs.find((e) => e.kind && e.kind !== 'atk');
      if (skEv) {
        const caster = (skEv.a === 'A' ? '你方' : '敌方');
        const label = skEv.kind === 'heal' ? '治疗' : skEv.kind === 'shield' ? '护盾'
          : skEv.kind === 'buff' ? '增益' : skEv.kind === 'stun' ? '眩晕' : '技能';
        $('tqBattleMsg').textContent = `${caster} ${label}：${skEv.skill || ''}`;
        flashSkill(caster, label, skEv.skill);
      }
      // 攻击类事件（普攻/群伤/单体/眩晕）才作用在「对面」的 e.to 位置；
      // 治疗/护盾/增益的 e.to 是「自己一侧」的下标，按对面处理会把数字飘到敌人卡上。
      const isAttackEvent = (e) => !e.kind || e.kind === 'atk' || e.kind === 'skill' || e.kind === 'stun';
      evs.filter(isAttackEvent).slice(0, 4).forEach((e) => {
        const foeSide = e.a === 'A' ? 'B' : 'A';
        const tgtEl = document.querySelector(`[data-bu="${foeSide}-${e.to}"]`);
        if (!tgtEl) return;
        // 注意：classList.add 不接受空格分隔的多类名，传 'is-hit is-crit' 会抛
        // InvalidCharacterError 并中断整场战斗演出（表现为一进战斗就卡死）。
        // 多个类必须分开传参。
        tgtEl.classList.add('is-hit');
        if (e.crit) tgtEl.classList.add('is-crit');
        setTimeout(() => tgtEl.classList.remove('is-hit', 'is-crit'), e.crit ? 340 : 260);
        dmgFloat(tgtEl, e);
        playHitFx(e);
        // 小小英雄跟着战况反应：我方打出暴击就欢呼，我方挨打就缩一下
        if (D3 && D3.buddyPose) {
          if (e.a === 'A' && e.crit) D3.buddyPose('cheer');
          else if (e.a === 'B') D3.buddyPose('hit');
        }
      });
      // 技能演出：施法者亮一下 + 技能名飘字；治疗/护盾/增益是给自己一侧的
      evs.filter((e) => e.kind && e.kind !== 'atk').slice(0, 2).forEach((e) => {
        const casterEl = document.querySelector(`[data-bu="${e.a}-${e.from}"]`);
        if (!casterEl) return;
        casterEl.classList.add('is-cast');
        setTimeout(() => casterEl.classList.remove('is-cast'), 520);
        // 我放技能时小小英雄挥一下手臂
        if (e.a === 'A' && D3 && D3.buddyPose) D3.buddyPose('cast');
        const isBuff = e.kind === 'heal' || e.kind === 'shield' || e.kind === 'buff';
        // 治疗/护盾/增益：飘在「被作用的那张卡」上（自己或队友），施法者身上只显示技能名
        if (isBuff) {
          const ally = document.querySelector(`[data-bu="${e.a}-${e.to}"]`) || casterEl;
          ally.classList.add('is-buffed');
          setTimeout(() => ally.classList.remove('is-buffed'), 520);
          const txt = e.kind === 'heal' && e.dmg > 0
            ? `${e.skill} +${Math.round(e.dmg)}`
            : e.skill;
          spawnFloat(ally, txt, 'tq-fx-heal');
          spawnFloat(casterEl, e.skill, 'tq-fx-buff');
        } else {
          spawnFloat(casterEl, e.skill, 'tq-fx-skill');
        }
      });
      await sleep(90);
    }
    // 棋子少时战斗只有几帧，补足到至少 10 帧（约 0.9s），避免一闪而过（跳过则不补）
    if (!battleSkip && frames < 10) await sleep((10 - frames) * 90);
    // 收尾：按真实结果定格
    const finalize = (arr, side) => arr.forEach((u) => {
      const el = document.querySelector(`[data-bu="${side}-${u.idx}"]`);
      if (!el) return;
      const pct = u.alive ? Math.max(4, Math.round((u.hp / u.maxHp) * 100)) : 0;
      el.querySelector('.tq-hpb i').style.width = pct + '%';
      if (!u.alive) el.classList.add('is-dead');
    });
    finalize(sim.A, 'A'); finalize(sim.B, 'B');
    const win = sim.winner === 'A';
    // 小小英雄跟着战况变表情：赢就跳、输就蔫（D3 在本函数开头已声明，不再重复声明）
    if (D3 && D3.setBuddy) D3.setBuddy(sim.draw ? 'lose' : (win ? 'win' : 'lose'));
    // 胜利定格：场上剩余的棋子同时亮一圈金环；失败则压暗
    if (!battleSkip) {
      document.querySelectorAll('#tqRowA .tq-bu:not(.is-dead)').forEach((el) => {
        el.classList.add(win ? 'is-victory' : 'is-defeat');
      });
      box.classList.add(win ? 'is-win' : 'is-lose');
    }
    await sleep(battleSkip ? 0 : 220);
    $('tqBattleMsg').textContent = win
      ? `胜利！存活 ${sim.survivors} 个棋子`
      : `失败 · 对方存活 ${sim.survivors} 个`;
    await sleep(battleSkip ? 420 : 900);
    box.classList.remove('is-win', 'is-lose');
    box.classList.add('hidden');
    if (D3 && D3.hideBuddy) D3.hideBuddy();
    if (D3 && D3.clearFx) D3.clearFx();
    if (D3 && D3.resetMotions) D3.resetMotions();
    return win;
  }

  // ==================== 回合 ====================
  async function startRound() {
    if (busy || !eng || eng.phase === 'over') return;
    const me = eng.me;
    if (!me.board.length) { msg('先把棋子放上棋盘再开战', true); return; }
    busy = true;
    $('tqFight').disabled = true;
    SFX.play('fight');
    try {
      // 开战前先让引擎完成配对与结算，拿到「我这一场」的事件流
      // 联机模式下 nextRound 会先「准备」，等全员就绪由服务端结算后再取回自己的战报
      const res = await eng.nextRound();
      if (res && res.ok === false) { msg(res.error || '开战失败', true); return; }
      const myId = (eng.me && eng.me.id != null) ? eng.me.id : 0;
      const mine = ((res && res.results) || []).find((r) => r.a === myId || r.b === myId);
      if (mine && mine.sim) {
        const foeId = mine.a === myId ? mine.b : mine.a;
        const foe = eng.players.find((p) => p.id === foeId);
        const foeName = mine.monster ? '野怪' : (mine.foeName || (foe ? foe.name : (foeId === -1 ? '幽灵' : '对手')));
        // nextRound 返回时回合号已 +1，战斗标题要用「刚打完的那一回合」
        const battleRound = (res && res.round ? res.round - 1 : eng.round);
        // 演出失败不能让玩家卡死：动画层任何异常都要收起战斗层并继续走结算流程，
        // 否则战斗层永远显示、玩家点不到任何按钮（表现为「一进战斗就卡住」）。
        try {
          await animateBattle(mine.sim, foeName, battleRound);
        } catch (e) {
          console.error('[战棋] 战斗演出异常，已跳过演出继续结算：', e);
          const bx = $('tqBattle');
          if (bx) bx.classList.add('hidden');
          try {
            if (window.Tactics3D) {
              if (window.Tactics3D.hideBuddy) window.Tactics3D.hideBuddy();
              if (window.Tactics3D.clearFx) window.Tactics3D.clearFx();
              if (window.Tactics3D.resetMotions) window.Tactics3D.resetMotions();
            }
          } catch (_) { /* 清理失败不影响结算 */ }
        }
        const iWon = mine.winner === myId;
        // 恭喜发财：把本回合拿到的宝库/保底奖励一并报出来，否则玩家只会看到金币莫名变多
        const extra = [];
        if (me._lastLoot) extra.push(`🎁 宝库 +${me._lastLoot.gold} 金 +${me._lastLoot.items} 装`);
        if (me._lastBall) extra.push(`🎊 保底大球 +${me._lastBall.gold} 金 +2 装`);
        const ft = me._lastFortune || me.lastFortune;
        if (ft) extra.push(`🧧 福星开袋 ${ft.lv} 层 +${ft.gold} 金${ft.items ? ' +' + ft.items + ' 装' : ''}`);
        const mon = me._lastMonster;
        if (mon && mon.win) extra.unshift(`🐗 打野 +${mon.gold} 金${mon.items ? ' +' + mon.items + ' 装' : ''}`);
        const head = mine.monster
          ? (iWon ? '打野胜利！' : `打野失败，扣 ${mine.dmg} 血`)
          : (iWon ? '本回合胜利！' : `本回合失败，扣 ${mine.dmg} 血`);
        SFX.play(iWon ? 'win' : 'lose');
        if (me._lastFortune || me.lastFortune) SFX.play('bag');
        msg(head + (extra.length ? ' · ' + extra.join(' · ') : ''), !iWon);
      } else if (res && res.timeout) {
        msg('已准备，等待其他玩家开战…');
      }
      renderAll();
      if (eng.phase === 'over') { showOver(); return; }
      if (!eng.me.alive) { showOver(); return; }
      // 下一回合若安排了选秀 / 机遇，先弹层让玩家处理
      handlePending(res.pending);
      // 联机：本轮返回值可能被并发轮询的旧响应冲掉（pending 变 null），
      // 战斗结束后一律以「当前服务端状态」为准再处理一次，避免白丢一次选秀/机遇。
      if (eng.online && eng.pending) handlePending(eng.pending);
    } finally {
      busy = false;
      if (eng.online) {
        // 联机：结算后强制拉一次最新状态，再处理待办。
        // 不这样做的话，若战斗期间那次轮询被 busy 挡掉，就会漏掉紧接着弹出的选秀/机遇。
        try {
          await eng.refresh();
          renderAll();
          if (eng.phase === 'over') showOver();
          else handlePending(eng.pending);
        } catch (e) { /* 网络抖动：下一轮轮询会补上 */ }
      }
      renderShop();   // 按钮文案/禁用状态按当前 pending 重算（联机时可能已被选秀挂住）
    }
  }

  // ==================== 结算 ====================
  function showOver() {
    const me = eng.me;
    const rank = me.rank || 1;
    $('tqOverRank').textContent = `第 ${rank} 名`;
    $('tqOverTxt').textContent = rank === 1
      ? '福星高照！你是最后一个站着的人。'
      : (me.hp <= 0 ? '血量耗尽，本局结束。' : '对局结束。');
    const list = eng.players.slice().sort((a, b) => (a.rank || 99) - (b.rank || 99));
    $('tqOverList').innerHTML = list.map((p) => `
      <div class="tq-over-row ${p.id === 0 ? 'is-me' : ''}">
        <span>${p.rank}. ${p.name}${p.id === 0 ? '（你）' : ''}</span>
        <span>${p.hp > 0 ? p.hp + ' 血' : '出局'} · Lv${p.level}</span>
      </div>`).join('');
    $('tqOver').classList.remove('hidden');
  }

  // ==================== 模式选择 / 开局 ====================
  // 建房、加入用的轻量 API（原 tactics-lobby.js 的逻辑，搬进同一个游戏页）
  function entryApi(path, body) {
    const t = authToken();
    const url = '/api/tactics' + path + (t ? ('?token=' + encodeURIComponent(t)) : '');
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    }).then((r) => r.json()).catch((e) => ({ ok: false, error: '网络错误：' + e.message }));
  }
  function entryErr(text) {
    const el = $('lbErr');
    if (!el) return;
    el.textContent = text || '';
    if (text) { clearTimeout(entryErr._t); entryErr._t = setTimeout(() => { el.textContent = ''; }, 4000); }
  }
  function openEntry() {
    ['tqBattle', 'tqLobby', 'tqDraft', 'tqAug', 'tqOver'].forEach((id) => {
      const el = $(id);
      if (el) el.classList.add('hidden');
    });
    if ($('tqEntry')) {
      if (SHARE_CODE && $('lbCode')) $('lbCode').value = SHARE_CODE;
      $('tqEntry').classList.remove('hidden');
    }
  }
  function closeEntry() {
    if ($('tqEntry')) $('tqEntry').classList.add('hidden');
  }
  function leaveToEntry() {
    const leaving = (eng && eng.online) ? eng.leave().catch(() => null) : Promise.resolve();
    eng = null;
    if (window.Tactics3D) window.Tactics3D.disable();
    leaving.then(openEntry);
  }
  function enterRoom(code, token) {
    saveToken(code, token);
    // 只改地址栏、不整页跳转：刷新和分享都能回到这个房间，进房过程也不闪一下
    try {
      history.replaceState(null, '', 'tactics.html?room=' + encodeURIComponent(code) + '&token=' + encodeURIComponent(token));
    } catch (e) { /* 个别环境禁用 replaceState，不影响进房 */ }
    closeEntry();
    startOnline(code, token);
  }
  function startOnline(room, token) {
    if (!window.TacticsNet) { alert('联机模块加载失败，请刷新重试'); return; }
    room = String(room || '').toUpperCase();
    token = token || mpReadToken(room, '');
    eng = window.TacticsNet.create({ room: room, token: token });
    window.__tqEng = eng;   // 供自动化测试/排障读取真实状态
    window.__tqRender = renderAll;
    eng.refresh().then(() => {
      if (!eng.you) {
        const err = eng._err || '加入房间失败（房间可能已解散）';
        msg(err, true);
        alert(err);
        eng = null;
        openEntry();
        return;
      }
      if (window.Tactics3D) window.Tactics3D.enable();
      renderAll();
      if (!eng.started) showLobby();
      else if (eng.pending) handlePending(eng.pending);
      eng.startPolling(onRemoteChange);
    });
  }

  function newGame() {
    eng = new E.TacticsEngine({ playerName: '你' });
    window.__tqEng = eng;   // 供自动化测试/排障读取真实状态（与联机一致）
    window.__tqRender = renderAll;
    eng.start();
    // 启用程序化 3D 棋子（备战席 / 上场），商店卡片仍为 2D
    if (window.Tactics3D) window.Tactics3D.enable();
    // 给玩家一点起始资源（与自走棋同构：4 金 + 免费商店）
    renderAll();
    msg('买棋子 → 点备战席上阵 → 凑羁绊 → 开始战斗');
  }

  bindRotate();
  bindOnce();
  if (MP_ROOM) {
    closeEntry();
    startOnline(MP_ROOM, mpReadToken(MP_ROOM, QS.get('token')));
  } else {
    openEntry();   // 不再默认单机开局：先让玩家选单机 / 联机
  }
})();
