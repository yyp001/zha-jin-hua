/* 福星战棋 · 联机数据层（浏览器端）
 *
 * 作用：给前端提供一个「长得像 TacticsEngine」的对象，但所有变更都发到服务端，
 * 本地只保留从服务端拉下来的快照。这样 tactics.js 的渲染/交互代码几乎不用为联机改写，
 * 同时保证数值只由服务端决定（客户端改不了金币/血量）。
 *
 * 用法：const eng = TacticsNet.create({ room, token, onChange, onBattle });
 *       await eng.refresh();       // 拉一次状态
 *       eng.startPolling();        // 之后每秒自动同步
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TacticsNet = api;
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  const API = '/api/tactics';

  function post(path, body) {
    return fetch(API + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    }).then((r) => r.json()).catch((e) => ({ ok: false, error: '网络错误：' + e.message }));
  }
  function get(path, params) {
    const q = Object.keys(params || {}).map((k) => k + '=' + encodeURIComponent(params[k])).join('&');
    return fetch(API + path + (q ? '?' + q : ''), { cache: 'no-store' })
      .then((r) => r.json()).catch((e) => ({ ok: false, error: '网络错误：' + e.message }));
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function create(opts) {
    const o = opts || {};
    const room = String(o.room || '').toUpperCase();
    const token = o.token || '';
    // 只用本地引擎做「羁绊/属性」这类纯计算（不 start，不参与对局）
    const Engine = root.TacticsEngine || (typeof require === 'function' ? require('./tactics-engine.js') : null);
    const calc = new Engine.TacticsEngine({ seed: 1 });

    const eng = {
      online: true,
      room: room,
      token: token,
      started: false,
      lobby: true,
      host: false,
      seats: [],
      you: null,
      waiting: { ready: 0, total: 0 },
      players: [],
      me: { id: 0, name: '我', gold: 0, hp: 100, level: 1, xp: 0, shop: [], chosen: [], board: [], bench: [], items: [], locked: false, augments: [], lastOpp: null },
      round: 1,
      phase: 'prep',
      pending: null,
      carouselPool: null,
      augOffer: null,
      lastSeq: 0,
      _battle: null,
      _err: null,
    };

    // 只读计算：直接在本地算，避免每次渲染都问服务端
    eng.activeTraits = (b) => calc.activeTraits(b || []);
    eng.countTraits = (b) => calc.countTraits(b || []);
    eng.statsOf = (u, act) => calc.statsOf(u, act);

    function applyState(st) {
      if (!st || !st.ok) { eng._err = (st && st.error) || '状态获取失败'; return false; }
      eng._err = null;
      eng.started = !!st.started;
      eng.lobby = !st.started;
      eng.host = !!st.host;
      eng.seats = st.seats || [];
      eng.you = st.you || null;
      eng.waiting = st.waiting || { ready: 0, total: 0 };
      eng.players = st.players || [];
      eng.me = st.me || eng.me;
      eng.round = st.round || 1;
      eng.phase = st.phase === 'over' ? 'over' : 'prep';
      eng.pending = st.pending || null;
      eng.prep = st.prep || { remain: 0, deadline: 0 };
      eng.carouselPool = st.carousel || null;
      eng.augOffer = st.augOffer || null;
      // 战报只在新的时候下发：记下 seq 避免重复拉同一场
      if (st.battle) {
        eng._battle = st.battle;
        if (st.battle.seq > eng.lastSeq) eng.lastSeq = st.battle.seq;
      }
      return true;
    }

    // 串行化：两个并发 GET 若乱序到达，旧的会把新状态（例如刚弹出的选秀）覆盖回 null。
    // 用一条 Promise 链保证「按发出顺序应用」，这是联机轮询最常见的坑。
    eng._chain = Promise.resolve();
    eng.refresh = function () {
      const p = eng._chain
        .then(() => get('/state', { code: room, token: token, since: eng.lastSeq }))
        .then((st) => { applyState(st); return st; });
      eng._chain = p.catch(() => null);   // 失败不断链
      return p;
    };

    function act(action) {
      return post('/act', { code: room, token: token, action: action }).then((r) => {
        // 动作返回后立刻同步一次，让 UI 反映服务端真实状态（不是本地乐观更新）
        return eng.refresh().then(() => r);
      });
    }
    // 服务端返回结构 → 与单机引擎一致的扁平返回值
    const flat = (r, map) => {
      const out = { ok: !!r.ok, error: r.error };
      const res = r.result || {};
      Object.keys(res).forEach((k) => { out[k] = res[k]; });
      if (map) Object.keys(map).forEach((k) => { out[k] = map[k](r, res); });
      return out;
    };

    eng.buy = (p, idx) => act({ type: 'buy', idx: idx }).then((r) => flat(r));
    eng.rollShop = () => act({ type: 'refresh' }).then((r) => flat(r));
    eng.buyXp = () => act({ type: 'xp' }).then((r) => flat(r));
    eng.sell = (p, area, idx) => act({ type: 'sell', area: area, idx: idx }).then((r) => flat(r));
    eng.deploy = (p, idx, pos) => act({ type: 'deploy', idx: idx, pos: pos || null }).then((r) => flat(r));
    eng.swap = (p, a, b) => act({ type: 'swap', a: a, b: b }).then((r) => flat(r));
    eng.undeploy = (p, idx) => act({ type: 'undeploy', idx: idx }).then((r) => flat(r));
    eng.equip = (p, bagIdx, area, idx) => act({ type: 'equip', bagIdx: bagIdx, area: area, idx: idx }).then((r) => flat(r));
    eng.unequip = (p, area, idx, itemIdx) => act({ type: 'unequip', area: area, idx: idx, itemIdx: itemIdx }).then((r) => flat(r));
    eng.setLock = (v) => act({ type: 'lock', value: !!v }).then((r) => ({ ok: !!r.ok }));

    eng.pickCarousel = (idx) => act({ type: 'carousel', idx: idx }).then((r) => {
      const out = { ok: !!r.ok, error: r.error, unit: r.unit, item: r.item, refund: r.refund, waiting: r.waiting };
      return out;
    });
    eng.pickAugment = (p, idx) => act({ type: 'augment', idx: idx }).then((r) => ({
      ok: !!r.ok, error: r.error, augment: r.augment,
    }));
    eng.rerollAugment = (p) => act({ type: 'rerollAugment' }).then((r) => ({
      ok: !!r.ok, error: r.error, offer: r.offer, gold: r.gold, cost: r.cost, free: r.free,
    }));

    // 开战：先「准备」，等全员就绪后服务端结算；再等自己的战报回来
    eng.nextRound = async function () {
      const r = await post('/ready', { code: room, token: token });
      if (!r.ok) { await eng.refresh(); return { ok: false, error: r.error, results: [], pending: eng.pending }; }
      // 已经全员就绪并由服务端结算过了
      const deadline = Date.now() + 45000;
      const seen = eng.lastSeq;
      while (Date.now() < deadline) {
        await sleep(450);
        const st = await eng.refresh();
        if (!st || !st.ok) continue;
        if (eng._battle && eng._battle.seq > seen) {
          const b = eng._battle;
          eng._battle = null;
          return {
            ok: true,
            results: [{
              a: eng.me.id, b: -1, winner: b.winner ? eng.me.id : -1,
              dmg: b.dmg, survivors: b.survivors, sim: b.sim, foeName: b.foeName,
            }],
            pending: eng.pending,
          };
        }
        if (!eng.you || !eng.you.alive) break;    // 已出局：不再等战报
      }
      return { ok: true, results: [], pending: eng.pending, timeout: true };
    };

    eng.startGame = function () {
      return post('/start', { code: room, token: token }).then((r) => eng.refresh().then(() => r));
    };
    eng.leave = function () {
      if (eng._timer) { clearInterval(eng._timer); eng._timer = null; }
      return post('/leave', { code: room, token: token });
    };

    eng.startPolling = function (onChange) {
      if (eng._timer) clearInterval(eng._timer);
      let last = '';
      eng._timer = setInterval(async () => {
        const st = await eng.refresh();
        if (!st || !st.ok) {
          if (st && /房间不存在/.test(st.error || '')) {
            if (onChange) onChange({ gone: true });
          }
          return;
        }
        // 只在状态真的变了才回调，避免每秒无条件重绘
        const key = [eng.round, eng.pending, eng.me.gold, eng.me.hp, eng.me.level,
          eng.me.board.length, eng.me.bench.length, eng.me.shop.join(','),
          (eng.me.chosen || []).join(','),
          eng.you && eng.you.ready, eng.waiting.ready, eng.started, eng.phase,
          (eng.carouselPool || []).length, eng.seats.length].join('|');
        const changed = key !== last;
        if (changed) last = key;
        // 即使状态没变也要回调：上层靠它兜底检查「待处理的选秀/机遇」，
        // 只按变化触发的话，弹层可能因为一次时机问题永远不出现。
        if (onChange) onChange({ state: st, changed: changed });
      }, 1000);
    };

    return eng;
  }

  return { create, _post: post, _get: get };
});
