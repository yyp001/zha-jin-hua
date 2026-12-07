// 福星战棋 · 联机房间服务
//
// 设计要点（为什么这么做）：
// 1) 服务端权威：所有棋子/金币/血量的变更只在服务端发生，客户端只发「请求 + 座位令牌」，
//    防止前端改数值（这是联机模式和单机模式最大的区别）。
// 2) 8 个座位，真人坐进来的算真人；没坐满的座位本身就是 AI（引擎构造时就是 AI 角色），
//    所以「不够 8 人自动用 AI 补齐」是天然行为，不需要额外生成机器人。
// 3) 回合推进用「全员准备」触发：真人点开战 → 标记 ready；所有存活真人都 ready 时，
//    服务端调用一次 engine.nextRound() 完成 8 人对局的全部配对与结算，再把「你自己那场」
//    的战斗回放发给对应真人。这样 8 人共用同一个回合，而不是各打各的。
// 4) HTTP 轮询（1s 左右）而不是 WebSocket：战棋是回合制，轮询足够，且不需要改动现有
//    炸金花的 WS 逻辑，减少回归面。
const crypto = require('crypto');
const { TacticsEngine, UNITS, ITEMS } = require('./src/js/tactics-engine.js');

const MAX_SEATS = 8;
const ROOM_TTL = 30 * 60 * 1000;      // 30 分钟无活动回收
const PENDING_TIMEOUT = 25 * 1000;    // 选秀/机遇挂着没人选，25 秒后自动补选，避免卡死
const MAX_ROOMS = 200;

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXY3456789'; // 去掉容易混淆的 I/O/Z/0/1/2
const rooms = new Map();

function newCode() {
  for (let t = 0; t < 50; t++) {
    let s = '';
    const buf = crypto.randomBytes(4);
    for (let i = 0; i < 4; i++) s += CODE_ALPHABET[buf[i] % CODE_ALPHABET.length];
    if (!rooms.has(s)) return s;
  }
  return 'R' + (Date.now() % 100000);
}
function newToken() { return crypto.randomBytes(12).toString('hex'); }
// 每回合准备时间：全员点「开战」会立刻结算，这里只是兜底——有人挂机也照常推进
const PREP_MS = 45 * 1000;
function cleanName(n, fallback) {
  const s = String(n == null ? '' : n).replace(/[\r\n\t]/g, ' ').trim().slice(0, 12);
  return s || fallback;
}

class Room {
  constructor(code, hostName) {
    this.code = code;
    this.createdAt = Date.now();
    this.lastActive = Date.now();
    this.started = false;
    this.phase = 'lobby';           // lobby | prep | over
    this.engine = new TacticsEngine({ seed: Date.now() % 2147483647, playerName: cleanName(hostName, '房主') });
    // 单机引擎默认把 players[0] 建成真人；房间模式下「谁是真人」由座位决定，
    // 所以先全部重置成 AI，再由 join() 把真人标记上去。否则 0 号会占着一个假真人座位，
    // 导致 freeSeat 从 1 开始分配、且「全员选完才收起弹层」的判断永远等这个假人。
    this.engine.players.forEach((p) => { p.isHuman = false; p.aiStyle = 'aggro'; });
    this.seats = [];                // [{ pid, token, name }] 仅真人
    this.ready = new Set();
    this.battleSeq = 0;
    this.battles = {};              // pid -> { seq, foeName, winner, dmg, survivors, sim }
    this.pendingAt = 0;             // 选秀/机遇开始等待的时间
    this.prepDeadline = 0;          // 本回合准备截止（毫秒时间戳，0 = 不计时）
    this.hostToken = null;
  }

  // ---- 座位 ----
  freeSeat() {
    for (let i = 0; i < MAX_SEATS; i++) {
      const p = this.engine.players[i];
      if (!p.isHuman) return i;
    }
    return -1;
  }
  seatOfToken(token) {
    return this.seats.find((s) => s.token === token) || null;
  }
  playerOfToken(token) {
    const seat = this.seatOfToken(token);
    return seat ? this.engine.players[seat.pid] : null;
  }

  join(name, token) {
    if (this.started) return { ok: false, error: '这局已经开始，等下一局吧' };
    if (this.seats.length >= MAX_SEATS) return { ok: false, error: '房间已满（8 人）' };
    const pid = this.freeSeat();
    if (pid < 0) return { ok: false, error: '没有空位了' };
    const p = this.engine.players[pid];
    p.isHuman = true;
    p.aiStyle = null;
    p.name = cleanName(name, '玩家' + (this.seats.length + 1));
    const tk = token || newToken();
    this.seats.push({ pid: pid, token: tk, name: p.name });
    if (!this.hostToken) this.hostToken = tk;
    this.lastActive = Date.now();
    return { ok: true, token: tk, pid: pid, code: this.code, host: this.hostToken === tk };
  }

  leave(token) {
    const seat = this.seatOfToken(token);
    if (!seat) return { ok: false, error: '不在该房间' };
    this.seats = this.seats.filter((s) => s.token !== token);
    const p = this.engine.players[seat.pid];
    if (this.started && this.engine.phase !== 'over' && p.alive) {
      // 中途退出：座位交给 AI 接管（否则这一轮会一直等他，把另外几个人卡死）
      p.isHuman = false;
      p.aiStyle = 'aggro';
      p._augPicked = true;
      p._carouselPicked = true;
      p.name = (p.name || '玩家') + '(托管)';
    } else if (!this.started) {
      p.isHuman = false;
      p.aiStyle = 'aggro';
    }
    if (this.hostToken === token) this.hostToken = this.seats.length ? this.seats[0].token : null;
    this.lastActive = Date.now();
    // 真人走光了就散房
    if (!this.seats.length) rooms.delete(this.code);
    return { ok: true };
  }

  start(token) {
    if (token !== this.hostToken) return { ok: false, error: '只有房主能开始' };
    if (this.started) return { ok: false, error: '已经开始了' };
    this.engine.start();
    this.started = true;
    this.phase = 'prep';
    this.prepDeadline = Date.now() + PREP_MS;
    this.lastActive = Date.now();
    return { ok: true, humans: this.seats.length, ai: MAX_SEATS - this.seats.length };
  }

  // 存活真人
  humansAlive() { return this.seats.map((s) => this.engine.players[s.pid]).filter((p) => p && p.alive); }

  markReady(token) {
    const seat = this.seatOfToken(token);
    if (!seat) return { ok: false, error: '不在该房间' };
    if (!this.started) return { ok: false, error: '还没开始' };
    if (this.engine.phase === 'over') return { ok: false, error: '对局已结束' };
    if (this.engine.pending) return { ok: false, error: '先把选秀/机遇选完' };
    const p = this.engine.players[seat.pid];
    if (!p.alive) return { ok: false, error: '你已出局，只能观战' };
    if (!p.board.length) return { ok: false, error: '先把棋子放上棋盘再开战' };
    this.ready.add(seat.pid);
    this.lastActive = Date.now();
    const humans = this.humansAlive();
    const allReady = humans.every((h) => this.ready.has(h.id));
    return { ok: true, waiting: !allReady, ready: this.ready.size, total: humans.length, resolved: allReady };
  }

  // 全员就绪 → 结算一整轮，并把各自的战斗回放分发给真人
  resolveRound() {
    this.ready.clear();
    const res = this.engine.nextRound();
    const me = this.engine;
    this.seats.forEach((s) => {
      const pid = s.pid;
      const r = (res.results || []).find((x) => x.a === pid || x.b === pid);
      if (!r) return;
      const foeId = r.a === pid ? r.b : r.a;
      const foe = foeId >= 0 ? me.players[foeId] : null;
      this.battles[pid] = {
        seq: ++this.battleSeq,
        foeName: foe ? foe.name : '幽灵',
        winner: r.winner === pid,
        dmg: r.dmg,
        survivors: r.survivors,
        sim: r.sim,
      };
    });
    this.pendingAt = this.engine.pending ? Date.now() : 0;
    if (me.phase === 'over') this.phase = 'over';
    // 下一回合的准备倒计时（对局结束就不再计时）
    this.prepDeadline = me.phase === 'over' ? 0 : Date.now() + PREP_MS;
    this.lastActive = Date.now();
    return res;
  }

  // 准备阶段剩余秒数（给前端倒计时用）
  prepRemain(now) {
    if (!this.prepDeadline) return 0;
    return Math.max(0, Math.ceil((this.prepDeadline - (now || Date.now())) / 1000));
  }

  // 选秀/机遇挂太久没人选 → 自动补选，避免一个人不来把整局卡死
  autoSettlePending(now) {
    if (!this.engine.pending || !this.pendingAt) return false;
    if (now - this.pendingAt < PENDING_TIMEOUT) return false;
    const e = this.engine;
    if (e.pending === 'augment' && e.augOffer) {
      this.seats.forEach((s) => {
        const p = e.players[s.pid];
        if (p.alive && !p._augPicked) e.pickAugment(p, 0);
      });
    } else if (e.pending === 'carousel' && e.carouselPool) {
      this.seats.forEach((s) => {
        const p = e.players[s.pid];
        if (p.alive && !p._carouselPicked && e.carouselPool.length) e.pickCarousel(p, 0);
      });
    }
    this.lastActive = now;
    return true;
  }

  // ---- 状态快照（只发这个人有权看到的东西）----
  stateFor(token, sinceSeq) {
    const seat = this.seatOfToken(token);
    if (!seat) return { ok: false, error: '不在该房间' };
    const e = this.engine;
    const p = e.players[seat.pid];
    const humans = this.humansAlive();
    const battle = this.battles[seat.pid];
    const payload = {
      ok: true,
      code: this.code,
      started: this.started,
      phase: this.phase,
      round: e.round,
      pending: e.pending || null,
      host: this.hostToken === token,
      you: {
        pid: seat.pid,
        name: p.name,
        host: this.hostToken === token,
        ready: this.ready.has(seat.pid),
        alive: p.alive,
        augPicked: !!p._augPicked,
        carouselPicked: !!p._carouselPicked,
      },
      seats: this.seats.map((s) => ({ pid: s.pid, name: e.players[s.pid].name, host: s.token === this.hostToken })),
      players: e.players.map((x) => ({
        id: x.id, name: x.name, hp: x.hp, level: x.level, alive: x.alive,
        rank: x.rank || 0, isHuman: !!x.isHuman, ready: this.ready.has(x.id),
      })),
      me: {
        id: p.id, name: p.name, gold: p.gold, hp: p.hp, level: p.level, xp: p.xp,
        // alive / rank 必须下发：前端用 me.alive 判断「是否已出局」，
        // 缺字段会被当成 false → 每回合都误弹结算层（联机首测就踩了这个）
        alive: !!p.alive, rank: p.rank || 0,
        shop: p.shop, chosen: p.chosen || [], board: p.board, bench: p.bench, items: p.items,
        locked: !!p.locked, augments: p.augments || [], lastOpp: p.lastOpp,
        fortune: p._fortune || 0, lastFortune: p._lastFortune || null,
      },
      carousel: e.carouselPool ? e.carouselPool.map((c) => ({ key: c.key, itemKey: c.itemKey })) : null,
      augOffer: e.augOffer && e.pending === 'augment' ? e.augOffer.slice() : null,
      waiting: { ready: this.ready.size, total: humans.length },
      prep: { remain: this.prepRemain(), deadline: this.prepDeadline || 0 },
    };
    // 战斗回放只在「还没看过」时下发一次，避免每次轮询都重复传大 JSON
    if (battle && (!sinceSeq || battle.seq > Number(sinceSeq))) payload.battle = battle;
    else payload.battle = null;
    return payload;
  }
}

// ==================== 对外操作 ====================
function createRoom(hostName) {
  if (rooms.size >= MAX_ROOMS) return { ok: false, error: '房间太多了，稍后再试' };
  const code = newCode();
  const room = new Room(code, hostName);
  rooms.set(code, room);
  const r = room.join(hostName, null);
  if (!r.ok) { rooms.delete(code); return r; }
  return { ok: true, code: code, token: r.token, pid: r.pid, host: true, seats: MAX_SEATS };
}

function joinRoom(code, name) {
  const room = rooms.get(String(code || '').toUpperCase().trim());
  if (!room) return { ok: false, error: '房间不存在或已解散' };
  return room.join(name, null);
}

function leaveRoom(code, token) {
  const room = rooms.get(String(code || '').toUpperCase().trim());
  if (!room) return { ok: true };
  return room.leave(token);
}

function startRoom(code, token) {
  const room = rooms.get(String(code || '').toUpperCase().trim());
  if (!room) return { ok: false, error: '房间不存在或已解散' };
  return room.start(token);
}

function roomState(code, token, sinceSeq) {
  const room = rooms.get(String(code || '').toUpperCase().trim());
  if (!room) return { ok: false, error: '房间不存在或已解散' };
  room.autoSettlePending(Date.now());
  room.lastActive = Date.now();
  return room.stateFor(token, sinceSeq);
}

// 动作分发：只接受「这个令牌对应的座位」能做的操作
function roomAction(code, token, action) {
  const room = rooms.get(String(code || '').toUpperCase().trim());
  if (!room) return { ok: false, error: '房间不存在或已解散' };
  const seat = room.seatOfToken(token);
  if (!seat) return { ok: false, error: '不在该房间' };
  if (room.engine.phase === 'over') return { ok: false, error: '对局已结束' };
  const e = room.engine;
  const p = e.players[seat.pid];
  const a = action || {};
  if (!p) return { ok: false, error: '座位不存在' };
  room.lastActive = Date.now();

  if (a.type === 'ready') return room.markReady(token);
  if (!room.started) return { ok: false, error: '还没开始' };
  const augOp = a.type === 'augment' || a.type === 'rerollAugment';
  if (e.pending && a.type !== 'carousel' && !augOp) {
    return { ok: false, error: '先把选秀/机遇选完' };
  }
  if (!p.alive && a.type !== 'carousel' && !augOp) return { ok: false, error: '你已出局，只能观战' };

  switch (a.type) {
    case 'buy': {
      const idx = Number(a.idx);
      const before = p.gold;
      const r = e.buy(p, idx);
      if (r.ok) room.lastActive = Date.now();
      return { ok: r.ok, error: r.error, result: r, gold: p.gold, spent: before - p.gold };
    }
    case 'refresh': {
      const r = e.rollShop(p, false);
      return { ok: r.ok, error: r.error };
    }
    case 'xp': {
      const r = e.buyXp(p);
      return { ok: r.ok, error: r.error, level: p.level };
    }
    case 'lock': {
      p.locked = !!a.value;
      return { ok: true, locked: p.locked };
    }
    case 'sell': return Object.assign({ ok: true }, { result: e.sell(p, a.area === 'board' ? 'board' : 'bench', Number(a.idx)) });
    case 'deploy': return Object.assign({ ok: true }, { result: e.deploy(p, Number(a.idx), a.pos || null) });
    case 'swap': return Object.assign({ ok: true }, { result: e.swap(p, Number(a.a), Number(a.b)) });
    case 'undeploy': return Object.assign({ ok: true }, { result: e.undeploy(p, Number(a.idx)) });
    case 'equip': return Object.assign({ ok: true }, { result: e.equip(p, Number(a.bagIdx), a.area === 'board' ? 'board' : 'bench', Number(a.idx)) });
    case 'unequip': return Object.assign({ ok: true }, { result: e.unequip(p, a.area === 'board' ? 'board' : 'bench', Number(a.idx), Number(a.itemIdx)) });
    case 'carousel': {
      if (e.pending !== 'carousel') return { ok: false, error: '当前没有选秀' };
      const r = e.pickCarousel(p, Number(a.idx));
      if (r.ok && !e.pending) room.pendingAt = 0;
      return Object.assign({ ok: r.ok, error: r.error }, r);
    }
    case 'augment': {
      if (e.pending !== 'augment') return { ok: false, error: '当前没有机遇' };
      const r = e.pickAugment(p, Number(a.idx));
      if (!e.pending) room.pendingAt = 0;
      return Object.assign({ ok: r.ok, error: r.error }, { augment: r.augment });
    }
    case 'rerollAugment': {
      if (e.pending !== 'augment') return { ok: false, error: '当前没有机遇' };
      const r = e.rerollAugment(p);
      return Object.assign({ ok: r.ok, error: r.error }, { offer: r.offer, gold: r.gold, cost: r.cost, free: r.free });
    }
    default:
      return { ok: false, error: '未知操作' };
  }
}

// 每次开战请求后统一检查：全员就绪就结算
function tryResolve(code) {
  const room = rooms.get(String(code || '').toUpperCase().trim());
  if (!room) return null;
  const humans = room.humansAlive();
  if (!humans.length) return null;
  if (!humans.every((h) => room.ready.has(h.id))) return null;
  return room.resolveRound();
}

// 准备倒计时到点：把没点「开战」的真人按当前阵容一并结算（挂机也照常推进）
function tickRooms(now) {
  const t = now || Date.now();
  rooms.forEach((room) => {
    if (!room.started || room.engine.phase === 'over') { room.prepDeadline = 0; return; }
    // 选秀/机遇期间不计时：先让人选完，超时由 autoSettlePending 自动补选
    if (room.engine.pending) {
      room.prepDeadline = 0;
      room.autoSettlePending(t);
      return;
    }
    if (!room.prepDeadline) { room.prepDeadline = t + PREP_MS; return; }
    if (t < room.prepDeadline) return;
    const humans = room.humansAlive();
    if (!humans.length) return;
    humans.forEach((h) => room.ready.add(h.id));
    room.resolveRound();
  });
}
const prepTimer = setInterval(() => tickRooms(), 1000);
if (prepTimer.unref) prepTimer.unref();

// 回收：真人全走 / 长时间无活动
function sweep(now) {
  const t = now || Date.now();
  rooms.forEach((room, code) => {
    if (!room.seats.length) { rooms.delete(code); return; }
    if (t - room.lastActive > ROOM_TTL) rooms.delete(code);
  });
}
const sweepTimer = setInterval(() => sweep(), 60 * 1000);
if (sweepTimer.unref) sweepTimer.unref();

module.exports = {
  createRoom, joinRoom, leaveRoom, startRoom, roomState, roomAction, tryResolve, sweep, tickRooms, PREP_MS,
  rooms, MAX_SEATS,
  // 供测试直接构造
  _Room: Room,
};
