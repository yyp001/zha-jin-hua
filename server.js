// 炸金花（江油民间版 V1.0）多人联网服务器
// 依赖：ws（WebSocket）
// 启动：node server.js  然后浏览器打开 http://localhost:3000

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { Game, DEFAULT_CONFIG } = require('./game');
const Bot = require('./bot');
const SoloRules = require('./solo-rules');
const crypto = require('crypto');
const db = require('./db');
// 宠物图鉴/动作白名单（与前端 public/pets.js 同一份文件，避免前后端不一致）
const PETS = require('./public/pets.js');
const cryptoMarket = require('./crypto-market');
const cryptoRank = require('./crypto-rank');
const tacticsRoom = require('./tactics-room');
const { isSuspiciousWriteBack } = require('./chip-guard');
const exchangeEngine = require('./exchange-engine');

// 钻石交易所：单只钻石股 + 2000 AI 散户，状态持久化在 data/exchange-state.json
const exchange = exchangeEngine.createExchangeEngine({});
// 玩家发言限流：accountId -> 上次发言时间戳（3 秒冷却，防刷屏；仅内存，重启即重置）
const playerCommentAt = new Map();

// 欢乐分直连：账户欢乐分就是交易资金（1 分 = 1 元），不再有入金/出金两步。
// 每次玩家进入交易所 API 前调用：读 db 权威欢乐分 → 与引擎交易账本对账。
//   - 首次进入：以 db 欢乐分建仓；
//   - 引擎刚成交：以引擎为准，把结果写回 db；
//   - 外部（炸金花等）改了欢乐分：以 db 为准，把差额补进引擎可用资金。
async function syncExchangeChips(accountId, nickname) {
  const me = await db.getAccountById(String(accountId));
  if (!me) return null;
  const r = exchange.reconcile(accountId, me.chips, nickname || me.nickname || String(accountId));
  if (r.needWriteBack && r.chips !== Number(me.chips)) {
    const wr = await db.setChips(accountId, r.chips);
    if (!wr || wr.ok === false) console.error(`[exchange] 欢乐分写回失败: ${accountId} -> ${r.chips}`);
  }
  return { ...r, dbChips: Number(me.chips) };
}

// 玩家「净资产」（欢乐分口径）= 账户积分 + 虚拟币持仓权益 + 钻石股票持仓市值。
// 口径要点（避免重复计算）：
//   · db.chips 已含交易所「未投入股票的现金」（欢乐分直连会写回）→ 只再加股票持仓市值 marketValue；
//   · 虚拟币开仓时保证金已从 db.chips 扣除 → 加回「保证金 + 按当前价浮盈」，亏损 clamp 到 0（爆仓最多亏完保证金）。
// 供救济彩蛋判定用：三项总和 < 50 才算「真没钱」。任何一项查询失败按 0 计，不影响其余项。
async function computeNetWorth(accountId, dbChips) {
  const chips = Math.max(0, Math.floor(Number(dbChips) || 0));
  // 钻石股票持仓市值
  let stockValue = 0;
  try {
    const pf = exchange.portfolio(accountId);
    if (pf && Number.isFinite(pf.marketValue)) stockValue = Math.max(0, Math.round(pf.marketValue));
  } catch (e) {}
  // 虚拟币持仓权益 = Σ(保证金 + 浮盈)，按当前行情价
  let cryptoValue = 0;
  try {
    const positions = await db.cryptoPositions(accountId);
    if (Array.isArray(positions) && positions.length) {
      const quotes = cryptoMarket.quotes();
      const px = {};
      for (const q of quotes) px[q.sym] = q.price;
      for (const p of positions) {
        const margin = Math.max(0, Number(p.marginChips) || 0);
        const price = px[p.symbol];
        let pnl = 0;
        if (price && Number(p.entryPrice) > 0 && Number(p.qty) > 0) {
          const dir = p.side === 'long' ? 1 : -1;
          const pnlUsdt = (Number(price) - Number(p.entryPrice)) * Number(p.qty) * dir;
          pnl = Math.round(pnlUsdt / 100); // 1 欢乐分 = 100 USDT（与 /api/crypto/quotes 同口径）
        }
        cryptoValue += Math.max(0, margin + pnl); // 爆仓最多亏完保证金，权益不为负
      }
    }
  } catch (e) {}
  const total = chips + stockValue + cryptoValue;
  return { chips, stockValue, cryptoValue, total };
}

// 后台撮合循环：把成交导致的欢乐分变动写回 db。
// 写回失败不推进引擎基线（由 confirmWriteBack 控制），下一秒自动重试，避免欢乐分丢失。
async function flushExchangeChips() {
  let dirty;
  try { dirty = exchange.takeDirtyPlayers(); } catch (e) { console.error('[exchange] 读取脏账户失败:', e.message); return; }
  for (const d of dirty) {
    try {
      const wr = await db.setChips(d.id, d.chips);
      if (!wr || wr.ok === false) {
        console.error(`[exchange] 成交写回失败，将重试: ${d.id} -> ${d.chips}`);
        continue;
      }
      exchange.confirmWriteBack(d.id, d.chips);
    } catch (e) {
      console.error(`[exchange] 成交写回异常，将重试: ${d.id}`, e.message);
    }
  }
}

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_PLAYERS = 10; // 文档：2–10 人

// ---- 账户会话：无状态签名 token ----
// 旧实现用进程内 Map 存 token，服务重启（每次发布）即失效，玩家被迫重新登录。
// 改为把账户信息签进 token 本身：服务端不存状态，重启后用同一密钥验签即可继续登录。
const SESSION_TTL = 30 * 24 * 60 * 60 * 1000; // 30 天
const TOKEN_SECRET = process.env.ZJH_TOKEN_SECRET || 'zjh-token-v1-2026-jiangyou-fan';
function b64url(buf) { return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function unb64url(s) { return Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'); }
function signToken(payload) {
  return b64url(JSON.stringify(payload)) + '.' + crypto.createHmac('sha256', TOKEN_SECRET).update(b64url(JSON.stringify(payload))).digest('base64url').slice(0, 32);
}
function newToken(accountId, username, nickname, role) {
  return signToken({ id: accountId, username, nickname, role, exp: Date.now() + SESSION_TTL });
}
function tokenAccount(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const body = parts[0], sig = parts[1];
  const expect = crypto.createHmac('sha256', TOKEN_SECRET).update(body).digest('base64url').slice(0, 32);
  // 定长比较防时序攻击
  if (sig.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  let p;
  try { p = JSON.parse(unb64url(body)); } catch (e) { return null; }
  if (!p || !p.id || !p.exp || Number(p.exp) < Date.now()) return null;
  return { accountId: p.id, username: p.username, nickname: p.nickname, role: p.role, expiresAt: Number(p.exp) };
}
// 账户到在线连接的映射：同一账户同一时间只能占一个游戏座位（防多开复制筹码）
const accountSeat = new Map(); // accountId -> { roomCode, pid }

// ---- 管理员 ----
// 管理员权限「只允许首个注册」：由 db 层在注册时一次性授予并持久化（is_admin 标记），
// 之后同名注册不再授予。服务端每次请求都实时查库判定，不信任前端传参。
const ADMIN_USERNAME = db.ADMIN_USERNAME || '岳哥';
function isAdminAccount(acc) { return db.isAdminAccount(acc); }
// 按用户名判定管理员：意见箱等接口只拿到用户名，这里实时查库取账户再判定，
// 保证「权限随首个注册账户走」的语义（不改回按用户名匹配，否则后来者注册「岳哥」又能提权）。
async function isAdminUsername(username) {
  const name = String(username || '').trim();
  if (!name) return false;
  const acc = await db.getAccountByUsername(name);
  return !!acc && isAdminAccount(acc);
}

// 赌桌语音包白名单（与 public/phrases.js 共用同一份数据源，避免前后端漂移）
const PHRASE_IDS = new Set(require('./public/phrases.js').IDS);

// 动作/表情广播白名单（须与 public/js/scene3d.js 的 SOCIAL_ACTIONS + FACE_ACTIONS 一致）
const EMOTE_KINDS = new Set([
  'wave', 'thumbsup', 'nod', 'headshake', 'clap', 'point', 'shrug', 'facepalm', 'bow', 'laugh', 'angry', 'think',
  // 调研落地社交动作（交谈手势/后仰靠椅/摊手无奈）——须与 SOCIAL_ACTIONS 同步，否则房间其他人看不到
  'gestic', 'leanback', 'shrugIt',
  'face_smile', 'face_laugh', 'face_angry', 'face_surprised', 'face_sad', 'face_wink', 'face_cool', 'face_think',
  // 跳舞：客户端先随机定好具体舞种再广播，保证房间内所有人看到同一支舞
  'dance', 'dance1', 'dance2', 'dance3', 'dance4',
  // 筹码交互演示动作（拈/捧/扫/数/叠/收）
  'chip_pinch', 'chip_scoop', 'chip_sweep', 'chip_count', 'chip_stack', 'chip_collect',
]);

// ---- 掉线容忍参数 ----
// 心跳间隔：服务端定期 ping，客户端未在两个周期内回 pong 视为断线
const HEARTBEAT_MS = 20000;
// 掉线宽限期：期间保留座位与欢乐分，允许重连回来
const RECONNECT_GRACE_MS = 5 * 60 * 1000;
// 行动权超时：轮到掉线玩家时，超过此时长未回来则自动弃牌并推进行动权
const TURN_TIMEOUT_MS = 45000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  // 语音包：内容是标准 MP3，用通用二进制后缀避免部分代理对音频后缀返回 204 空响应。
  // 标为 audio/mpeg 便于 <audio> / decodeAudioData 直接识别（两者也都按内容解码）。
  '.dat': 'audio/mpeg',
  '.mp3': 'audio/mpeg',
};

// ---- HTTP API：账户注册/登录/查询/转账/每日领取 ----
function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
async function readBody(req) {
  let buf = '';
  for await (const chunk of req) { buf += chunk; if (buf.length > 8192) break; }
  try { return JSON.parse(buf || '{}'); } catch (e) { return {}; }
}
function accountFromReq(req) {
  const m = /token=([^&]+)/.exec(req.url.split('?')[1] || '');
  const token = m ? decodeURIComponent(m[1]) : (req.headers['x-auth-token'] || '');
  return tokenAccount(token);
}
// 账户是否正在对局中（游戏中冻结转账/领取，避免桌面筹码与账户双份）
function accountInGame(accountId) {
  const seat = accountSeat.get(String(accountId));
  if (!seat) return false;
  const r = rooms.get(seat.roomCode);
  return !!(r && r.game.phase === 'playing');
}

// ---- 好友在线状态（2026-12-06）----
// 遍历当前所有 WS 连接，按 username 找到该账户的连接。
// 一个账户可能有多个连接（大厅 + 牌桌），任一个在线就算在线。
function findOnlineSockets(username) {
  const out = [];
  for (const ws of wss.clients) {
    if (ws.readyState === ws.OPEN && ws._account && ws._account.username === username) out.push(ws);
  }
  return out;
}
// 汇总某账户的在线/游戏状态，供好友列表展示。纯读内存，不查库。
function onlineStatusOf(username) {
  const socks = findOnlineSockets(username);
  const online = socks.length > 0;
  const game = { inGame: false, phase: null, roomCode: null };
  if (online) {
    // 用该账户任一连接里的 accountId 反查座位（accountSeat 是 accountId→座位）
    const aid = socks[0]._account.accountId;
    const seat = accountSeat.get(String(aid));
    if (seat) {
      const r = rooms.get(seat.roomCode);
      if (r) {
        game.inGame = r.game.phase === 'playing';
        game.phase = r.game.phase;
        game.roomCode = seat.roomCode;
      }
    }
  }
  return { online, game };
}

// 进房时：登录用户用账户筹码入桌，并登记座位占用；返回 {chips, accountId}
// 一个账户同时只能坐一个座位，已在别处落座则拒绝（防多开复制筹码）。
async function seatFromAccount(ws) {
  // 游客：没有账户身份，沿用房间 startChips（不写回账户）。
  if (!ws._account) return { chips: null, accountId: null, pet: null };
  const aid = String(ws._account.accountId);
  const acc = await db.getAccountById(aid);
  // ★ 修复「进房后被刷成起始分」：登录用户读账户失败时绝不能静默降级成游客分，
  //   否则会带账户身份用 startChips(200) 入桌，局终把 200+喜金 写回覆盖真实高分。
  //   云端抖动时宁可拒绝进房让玩家重试，也绝不污染账户余额。
  if (!acc) return { error: '账户信息暂时读取失败，请稍后重试进房' };
  const existing = accountSeat.get(aid);
  if (existing) {
    const r0 = rooms.get(existing.roomCode);
    if (r0 && r0.players.has(existing.pid)) {
      return { error: '该账户已在其他房间就坐，请先离开后再加入' };
    }
    accountSeat.delete(aid);   // 房间已散 / 座位已失效：清掉脏登记，别一直挡着进新房
  }
  const chips = Math.max(0, Math.floor(Number(acc.chips)));
  if (chips <= 0) return { error: '账户筹码不足，请明日领取后再进场' };
  // 出场的宠物（商城买的才带）：读失败不影响进房，只是这一局没有宠物
  let pet = null;
  try {
    const ps = await db.getPetState(aid);
    if (ps && ps.ok && ps.equipped && PETS.isValidPet(ps.equipped) && ps.owned.indexOf(ps.equipped) >= 0) pet = ps.equipped;
  } catch (e) { pet = null; }
  return { chips, accountId: aid, pet };
}
// seat 来自 seatFromAccount：只有 chips 非空（成功带入账户分）才登记账户身份。
// 这样任何路径都不会出现「有 accountId、桌面却是 startChips 默认值」的错配，
// 从源头杜绝局终把默认分写回覆盖真实余额。
function registerSeat(ws, room, pid, seat) {
  if (!seat || seat.chips == null || !seat.accountId) return;
  accountSeat.set(String(seat.accountId), { roomCode: room.code, pid });
  const player = room.players.get(pid);
  if (player) {
    player.accountId = String(seat.accountId);
    // 记录入桌分值：写回前对账用，防止桌面分被异常重置后写回。
    player.entryChips = seat.chips;
  }
}
// 局终/离房：把桌面筹码写回账户（仅登录用户）
async function persistChips(pid, room) {
  const player = room.players.get(pid);
  if (!player || !player.accountId) return;
  const gp = room.game.getPlayer(pid);
  if (!gp) return;
  // ★ 对账保护：桌面分异常贴近默认值时跳过写回，避免把高分账户刷成 200/210。
  const entry = Number(player.entryChips);
  const table = Number(gp.chips);
  const start = (room.config && Number(room.config.startChips)) || 200;
  if (isSuspiciousWriteBack(entry, table, start)) {
    console.warn(`[db] 跳过可疑写回: 账户带分 ${entry} / 桌面 ${table} / 默认 ${start}（房间 ${room.code}）`);
    return;
  }
  await db.setChips(player.accountId, table);
}
// 玩家彻底离场时解除座位占用并写回
async function releaseSeat(pid, room) {
  await persistChips(pid, room);
  const player = room.players.get(pid);
  if (player && player.accountId) accountSeat.delete(String(player.accountId));
}

// ★ 统一离场：把某连接当前占用的座位彻底移除（写回积分→标记离场→清计时器→弃牌→移交房主→按需删房/广播）。
//   供主动 leave 与「进新房前自动退旧房」共用，保证一个连接/账户同时只占一个座位（修复重复占座）。
//   opts.notify：是否向旧房广播 system 消息（主动离开=true；换房静默退旧房=false）。
async function leaveRoomNow(ws, opts) {
  opts = opts || {};
  const room = ws._room;
  if (!room) { ws._room = null; ws._pid = null; return false; }
  const pid = ws._pid;
  const player = room.players.get(pid);
  const notify = opts.notify !== false;
  if (player) {
    player.left = true; // 先标记，broadcastRoom 会据此把该玩家从名单剔除
    if (player.graceTimer) { clearTimeout(player.graceTimer); player.graceTimer = null; }
    if (player.turnTimer) { clearTimeout(player.turnTimer); player.turnTimer = null; }
    const name = player.name;
    // 登录用户：离场时把桌面筹码按当前值写回账户并解除座位占用（须在 delete 前）
    await releaseSeat(pid, room);
    room.players.delete(pid);
    if (room.readySet) room.readySet.delete(pid);
    room.game.forceLeavePlayer(pid);
    if (room.hostId === pid) {
      const next = room.players.keys().next();
      room.hostId = next.done ? null : next.value;
    }
    // 单人模式：真人一走整个房间即作废（bot 席位无真实连接，留着无意义）
    if (room.isSolo) {
      stopBot(room);
      rooms.delete(room.code);
    } else if (room.players.size === 0) {
      rooms.delete(room.code);
    } else {
      broadcastRoom(room);
      if (notify) broadcast(room, { type: 'system', message: `${name} 离开了房间` });
      broadcastGame(room);
      // 结算阶段有人离开后，若剩下的玩家恰好全员已准备，直接开新一轮，避免卡在「都准备好了却不开局」
      maybeStartAfterReady(room);
    }
  }
  ws._room = null;
  ws._pid = null;
  return true;
}

async function handleApi(req, res, urlPath) {
  // POST /api/register {username,password,role,ageConfirmed}
  // 用户名即牌桌昵称（无需再填昵称）；角色/成年确认在注册时一次性绑定账号，登录后无需再选。
  if (urlPath === '/api/register' && req.method === 'POST') {
    const b = await readBody(req);
    const r = await db.createAccount(b.username, b.password, { role: b.role, ageConfirmed: b.ageConfirmed });
    if (!r.ok) return json(res, 400, { ok: false, error: r.error });
    const profile = db.publicProfile(r.account);
    const token = newToken(r.account.id, r.account.username, profile.nickname, profile.role);
    return json(res, 200, { ok: true, token, account: profile, isAdmin: profile.isAdmin });
  }
  // POST /api/login {username,password}
  if (urlPath === '/api/login' && req.method === 'POST') {
    const b = await readBody(req);
    const r = await db.authenticate(b.username, b.password);
    if (!r.ok) return json(res, 401, { ok: false, error: r.error });
    const profile = db.publicProfile(r.account);
    const token = newToken(r.account.id, r.account.username, profile.nickname, profile.role);
    return json(res, 200, { ok: true, token, account: profile, isAdmin: profile.isAdmin });
  }
  // GET /api/me?token=  当前账户信息 + 今日领取状态
  if (urlPath === '/api/me' && req.method === 'GET') {
    const s = accountFromReq(req);
    if (!s) return json(res, 401, { ok: false, error: '未登录' });
    const acc = await db.getAccountById(s.accountId);
    if (!acc) return json(res, 401, { ok: false, error: '账户不存在' });
    const daily = await db.dailyStatus(s.accountId);
    return json(res, 200, { ok: true, account: db.publicProfile(acc), daily, backend: db.getBackend(),
      isAdmin: isAdminAccount(acc) });
  }
  // GET /api/names  所有账户名（转账选人用）
  if (urlPath === '/api/names' && req.method === 'GET') {
    const names = await db.listUsernames();
    return json(res, 200, { ok: true, names });
  }

  // ---------------- 好友系统（2026-12-06）----------------
  // GET  /api/friends            我的好友列表（含昵称/角色/积分/在线与游戏状态）
  // POST /api/friends/add        {name} 加好友
  // POST /api/friends/remove     {name} 删好友
  // POST /api/friends/search     {q}    按用户名前缀搜索（加好友用，最多 20 条）
  if (urlPath === '/api/friends' && req.method === 'GET') {
    const s = accountFromReq(req);
    if (!s) return json(res, 401, { ok: false, error: '未登录' });
    const r = await db.getFriendNames(s.accountId);
    if (!r.ok) return json(res, 400, { ok: false, error: r.error });
    const friends = [];
    for (const name of r.friends) {
      const acc = await db.getAccountByUsername(name);
      if (!acc) continue;   // 好友账户已被删：列表里先隐藏，不展示幽灵项
      const pf = db.publicProfile(acc);
      const st = onlineStatusOf(name);
      friends.push({
        username: pf.username, nickname: pf.nickname, role: pf.role, chips: pf.chips,
        online: st.online, inGame: st.game.inGame, phase: st.game.phase, roomCode: st.game.roomCode,
      });
    }
    return json(res, 200, { ok: true, friends });
  }
  if (urlPath === '/api/friends/add' && req.method === 'POST') {
    const s = accountFromReq(req);
    if (!s) return json(res, 401, { ok: false, error: '未登录' });
    const b = await readBody(req);
    const r = await db.addFriend(s.accountId, b.name);
    if (!r.ok) return json(res, 400, { ok: false, error: r.error });
    return json(res, 200, { ok: true, friends: r.friends });
  }
  if (urlPath === '/api/friends/remove' && req.method === 'POST') {
    const s = accountFromReq(req);
    if (!s) return json(res, 401, { ok: false, error: '未登录' });
    const b = await readBody(req);
    const r = await db.removeFriend(s.accountId, b.name);
    if (!r.ok) return json(res, 400, { ok: false, error: r.error });
    return json(res, 200, { ok: true, friends: r.friends });
  }
  if (urlPath === '/api/friends/search' && req.method === 'POST') {
    const s = accountFromReq(req);
    if (!s) return json(res, 401, { ok: false, error: '未登录' });
    const b = await readBody(req);
    const q = String(b.q || '').trim().slice(0, 24);
    if (!q) return json(res, 200, { ok: true, users: [] });
    const myFriends = (await db.getFriendNames(s.accountId)).friends || [];
    const names = await db.listUsernames();
    const users = [];
    for (const name of names) {
      if (name.indexOf('bot_') === 0) continue;           // 交易所 AI 机器人账户不出现在好友搜索
      if (name.toLowerCase().indexOf(q.toLowerCase()) < 0) continue;
      if (name === s.username) continue;                 // 不列自己
      if (myFriends.indexOf(name) >= 0) continue;        // 已是好友不重复列
      const acc = await db.getAccountByUsername(name);
      if (!acc) continue;
      const pf = db.publicProfile(acc);
      const st = onlineStatusOf(name);
      users.push({ username: pf.username, nickname: pf.nickname, role: pf.role, online: st.online });
      if (users.length >= 20) break;
    }
    return json(res, 200, { ok: true, users });
  }

  // ---------------- 宠物商城（2026-12-06）----------------
  // GET  /api/pets?token=          我的图鉴 + 当前出场宠物 + 商店货架
  // POST /api/pets/buy?token=      {pet}   1000 欢乐分买一只（扣分与记账在同一事务里）
  // POST /api/pets/equip?token=    {pet|null}  切换出场宠物（null = 收起）
  if (urlPath === '/api/pets' && req.method === 'GET') {
    const s = accountFromReq(req);
    if (!s) return json(res, 401, { ok: false, error: '未登录' });
    const st = await db.getPetState(s.accountId);
    return json(res, 200, {
      ok: true,
      price: PETS.PET_PRICE,
      shop: PETS.PETS.map((p) => ({ key: p.key, name: p.name, emoji: p.emoji, price: p.price, traits: p.traits, desc: p.desc })),
      owned: st.owned || [],
      equipped: st.equipped || null,
      storage: st.storage || db.petsBackendName(),
      degraded: !!st.degraded,
    });
  }
  if (urlPath === '/api/pets/buy' && req.method === 'POST') {
    const s = accountFromReq(req);
    if (!s) return json(res, 401, { ok: false, error: '未登录' });
    if (accountInGame(s.accountId)) return json(res, 409, { ok: false, error: '对局进行中，暂不能购买宠物，请退房后再买' });
    const b = await readBody(req);
    const r = await db.buyPet(s.accountId, b.pet);
    if (!r.ok) return json(res, 400, { ok: false, error: r.error });
    syncGameChipsForAccount(s.username, r.chips);
    return json(res, 200, { ok: true, chips: r.chips, owned: r.owned, equipped: r.equipped, price: r.price });
  }
  if (urlPath === '/api/pets/equip' && req.method === 'POST') {
    const s = accountFromReq(req);
    if (!s) return json(res, 401, { ok: false, error: '未登录' });
    if (accountInGame(s.accountId)) return json(res, 409, { ok: false, error: '对局进行中，暂不能更换宠物，请退房后再换' });
    const b = await readBody(req);
    const r = await db.equipPet(s.accountId, b.pet == null ? null : b.pet);
    if (!r.ok) return json(res, 400, { ok: false, error: r.error });
    return json(res, 200, { ok: true, owned: r.owned, equipped: r.equipped });
  }
  // ==================== 福星战棋 · 联机 ====================
  // 房间制 8 人局：真人坐座位，空座位由 AI 自动补（引擎里那些座位本来就是 AI）。
  // 服务端权威：客户端只发动作，数值全部在服务端算，防改数值。
  if (urlPath === '/api/tactics/create' && req.method === 'POST') {
    const b = await readBody(req);
    const acc = accountFromReq(req);
    const name = acc ? (acc.nickname || acc.username) : b.name;
    const r = tacticsRoom.createRoom(name);
    return json(res, r.ok ? 200 : 400, r);
  }
  if (urlPath === '/api/tactics/join' && req.method === 'POST') {
    const b = await readBody(req);
    const acc = accountFromReq(req);
    const name = acc ? (acc.nickname || acc.username) : b.name;
    const r = tacticsRoom.joinRoom(b.code, name);
    return json(res, r.ok ? 200 : 400, r);
  }
  if (urlPath === '/api/tactics/start' && req.method === 'POST') {
    const b = await readBody(req);
    const r = tacticsRoom.startRoom(b.code, b.token);
    return json(res, r.ok ? 200 : 400, r);
  }
  if (urlPath === '/api/tactics/leave' && req.method === 'POST') {
    const b = await readBody(req);
    const r = tacticsRoom.leaveRoom(b.code, b.token);
    return json(res, 200, r);
  }
  if (urlPath === '/api/tactics/state' && req.method === 'GET') {
    const q = new URL(req.url, 'http://localhost').searchParams;
    const r = tacticsRoom.roomState(q.get('code'), q.get('token'), q.get('since'));
    return json(res, r.ok ? 200 : 400, r);
  }
  if (urlPath === '/api/tactics/act' && req.method === 'POST') {
    const b = await readBody(req);
    const r = tacticsRoom.roomAction(b.code, b.token, b.action);
    return json(res, r.ok ? 200 : 400, r);
  }
  if (urlPath === '/api/tactics/ready' && req.method === 'POST') {
    const b = await readBody(req);
    let r = tacticsRoom.roomAction(b.code, b.token, { type: 'ready' });
    // 全员就绪 → 立刻结算这一轮（8 人共用同一个回合）
    if (r.ok && r.resolved) {
      const resolved = tacticsRoom.tryResolve(b.code);
      r = Object.assign({}, r, { resolved: !!resolved, round: resolved && resolved.round, pending: resolved && resolved.pending });
    }
    return json(res, r.ok ? 200 : 400, r);
  }

  // POST /api/transfer?token=  {toUsername,amount}
  if (urlPath === '/api/transfer' && req.method === 'POST') {
    const s = accountFromReq(req);
    if (!s) return json(res, 401, { ok: false, error: '未登录' });
    if (accountInGame(s.accountId)) return json(res, 409, { ok: false, error: '对局进行中，暂不能转账，请在牌局结束后操作' });
    const b = await readBody(req);
    const r = await db.transfer(s.accountId, b.toUsername, b.amount);
    if (!r.ok) return json(res, 400, { ok: false, error: r.error });
    // 若收款方此刻在房间等待/摊牌，同步其桌面筹码
    syncGameChipsForAccount(r.toUsername, r.toChips);
    return json(res, 200, { ok: true, ...r });
  }
  // POST /api/claim?token=  每日领取
  if (urlPath === '/api/claim' && req.method === 'POST') {
    const s = accountFromReq(req);
    if (!s) return json(res, 401, { ok: false, error: '未登录' });
    if (accountInGame(s.accountId)) return json(res, 409, { ok: false, error: '对局进行中，暂不能领取，请在牌局结束后操作' });
    const r = await db.claimDaily(s.accountId);
    if (!r.ok) return json(res, 400, { ok: false, error: r.error });
    syncGameChipsForAccount(s.username, r.chips);
    return json(res, 200, { ok: true, ...r, daily: await db.dailyStatus(s.accountId) });
  }
  // GET /api/networth?token=  玩家净资产（账户积分 + 虚拟币持仓 + 钻石股票持仓），供救济彩蛋判定
  if (urlPath === '/api/networth' && req.method === 'GET') {
    const s = accountFromReq(req);
    if (!s) return json(res, 401, { ok: false, error: '未登录' });
    const acc = await db.getAccountById(s.accountId);
    if (!acc) return json(res, 401, { ok: false, error: '账户不存在' });
    return json(res, 200, { ok: true, ...await computeNetWorth(s.accountId, acc.chips), threshold: 50 });
  }
  // POST /api/rescue?token=  救济彩蛋：连点「今日已领满」5 次后输入暗号，净资产<50 时恢复到 2000
  // 校验全部在服务端：暗号精确匹配 + 净资产门槛 + 非对局中，前端只负责交互与展示。
  const RESCUE_CODE = '钻石哥再疼我一次';
  if (urlPath === '/api/rescue' && req.method === 'POST') {
    const s = accountFromReq(req);
    if (!s) return json(res, 401, { ok: false, error: '未登录' });
    if (accountInGame(s.accountId)) return json(res, 409, { ok: false, error: '对局进行中，暂不能操作，请在牌局结束后重试' });
    const b = await readBody(req);
    if (String(b.code || '') !== RESCUE_CODE) return json(res, 400, { ok: false, error: '暗号不正确' });
    const acc = await db.getAccountById(s.accountId);
    if (!acc) return json(res, 401, { ok: false, error: '账户不存在' });
    const worth = await computeNetWorth(s.accountId, acc.chips);
    if (worth.total >= 50) return json(res, 400, {
      ok: false, error: `总资产未低于 50（积分 ${worth.chips} + 虚拟币 ${worth.cryptoValue} + 股票 ${worth.stockValue} = ${worth.total}）`,
    });
    const r = await db.setChips(s.accountId, 2000);
    if (!r.ok) return json(res, 400, { ok: false, error: r.error || '救济失败，请稍后重试' });
    syncGameChipsForAccount(s.username, r.chips);
    return json(res, 200, { ok: true, chips: r.chips, worth, daily: await db.dailyStatus(s.accountId) });
  }
  // GET /api/admin/users?token=  管理员：查看所有用户信息
  if (urlPath === '/api/admin/users' && req.method === 'GET') {
    const adm = await requireAdmin(req);
    if (!adm.ok) return json(res, adm.code, { ok: false, error: adm.error });
    const all = await db.listAllAccounts();
    const users = [];
    for (const acc of all) {
      const daily = await db.dailyStatus(acc.id);
      users.push({
        id: acc.id, username: acc.username, chips: Number(acc.chips),
        role: db.publicProfile(acc).role, ageConfirmed: !!(acc.age_confirmed),
        createdAt: Number(acc.created_at || 0),
        dailyClaimed: daily.claimed, dailyCap: daily.cap,
        inGame: accountInGame(acc.id),
        isAdmin: db.isAdminAccount(acc),
        isBot: db.isBotAccount(acc),
      });
    }
    return json(res, 200, { ok: true, users, backend: db.getBackend() });
  }
  // POST /api/admin/update?token=  管理员：修改用户 {id, chips, role, newPassword}
  if (urlPath === '/api/admin/update' && req.method === 'POST') {
    const adm = await requireAdmin(req);
    if (!adm.ok) return json(res, adm.code, { ok: false, error: adm.error });
    const b = await readBody(req);
    const target = await db.getAccountById(b.id);
    if (!target) return json(res, 404, { ok: false, error: '账户不存在' });
    const wantsChips = b.chips !== undefined && b.chips !== null && b.chips !== '';
    // 对局中禁止改筹码：局终会用桌面积分覆盖账户，改了会被冲掉
    if (wantsChips && accountInGame(target.id)) {
      return json(res, 409, { ok: false, error: '该玩家正在对局中，请等牌局结束后再改筹码' });
    }
    const r = await db.adminUpdateAccount(target.id, { chips: b.chips, role: b.role, newPassword: b.newPassword });
    if (!r.ok) return json(res, 400, { ok: false, error: r.error });
    // 若改的是筹码且该账户正在房间等待/摊牌，同步其桌面筹码
    if (r.chips !== undefined) syncGameChipsForAccount(target.username, r.chips);
    const fresh = await db.getAccountById(target.id);
    return json(res, 200, { ok: true, result: r, user: db.publicProfile(fresh) });
  }

  // POST /api/admin/delete?token=  管理员：删除用户 {id}（不可逆）
  if (urlPath === '/api/admin/delete' && req.method === 'POST') {
    const adm = await requireAdmin(req);
    if (!adm.ok) return json(res, adm.code, { ok: false, error: adm.error });
    const b = await readBody(req);
    const id = Math.floor(Number(b.id));
    if (!Number.isFinite(id) || id <= 0) return json(res, 400, { ok: false, error: '账户编号无效' });
    // 不允许删除自己
    if (String(id) === String(adm.me.id)) return json(res, 400, { ok: false, error: '不能删除自己的账户' });
    const target = await db.getAccountById(id);
    if (!target) return json(res, 404, { ok: false, error: '账户不存在' });
    // 对局中禁止删号：局终写回会把已删账户又带回来，且桌面状态指代混乱
    if (accountInGame(target.id)) {
      return json(res, 409, { ok: false, error: '该玩家正在对局中，请等牌局结束后再删除' });
    }
    const r = await db.adminDeleteAccount(id);
    if (!r.ok) return json(res, 400, { ok: false, error: r.error });
    return json(res, 200, { ok: true, deleted: r });
  }

  // ==================== 意见箱 ====================
  // GET /api/suggestions  公开可读：任何人（含未登录游客）都能看到全部已发表意见与回复
  // 返回每条的 canReply 标记，仅用于前端决定是否显示回复框；真正的权限由服务端回复接口实时校验。
  if (urlPath === '/api/suggestions' && req.method === 'GET') {
    const list = await db.listSuggestions(200);
    const s = accountFromReq(req);
    const canReply = !!s && (await isAdminUsername(s.username));
    return json(res, 200, {
      ok: true, items: list, canReply,
      maxLen: db.SUGGESTION_MAX, replyMaxLen: db.SUGGESTION_REPLY_MAX,
      storage: db.getSuggestionsBackend(),
    });
  }

  // POST /api/suggestions?token=  {content}
  // 仅登录账户可提交；作者名取登录账户名，前端无法伪造身份。
  if (urlPath === '/api/suggestions' && req.method === 'POST') {
    const s = accountFromReq(req);
    if (!s) return json(res, 401, { ok: false, error: '请先登录后再发表意见' });
    const me = await db.getAccountById(s.accountId);
    if (!me) return json(res, 401, { ok: false, error: '账户不存在，请重新登录' });
    const b = await readBody(req);
    const text = sanitizeSuggestionText(b.content, db.SUGGESTION_MAX);
    if (!text) return json(res, 400, { ok: false, error: '意见内容不能为空' });
    if (text.length < 2) return json(res, 400, { ok: false, error: '意见至少写 2 个字' });
    const blocked = findBlockedWord(text);
    if (blocked) return json(res, 400, { ok: false, error: '内容包含不适宜发布的词汇，请修改后再提交' });
    // 限流：防刷屏把别人的意见挤下去（管理员不受限，便于连续处理）
    if (!(await isAdminUsername(me.username))) {
      const last = suggestionLastAt.get(String(me.id)) || 0;
      const wait = SUGGESTION_RATE_MS - (Date.now() - last);
      if (wait > 0) return json(res, 429, { ok: false, error: `发言太快了，请 ${Math.ceil(wait / 1000)} 秒后再提交` });
    }
    const r = await db.addSuggestion({ id: me.id, name: db.publicProfile(me).nickname }, text);
    if (!r.ok) return json(res, 400, { ok: false, error: r.error });
    suggestionLastAt.set(String(me.id), Date.now());
    return json(res, 200, { ok: true, item: r.item });
  }

  // POST /api/suggestions/reply?token=  {id, reply}  仅管理员：回复某条意见
  if (urlPath === '/api/suggestions/reply' && req.method === 'POST') {
    const adm = await requireAdmin(req);
    if (!adm.ok) return json(res, adm.code, { ok: false, error: adm.error });
    const b = await readBody(req);
    const text = sanitizeSuggestionText(b.reply, db.SUGGESTION_REPLY_MAX);
    if (!text) return json(res, 400, { ok: false, error: '回复内容不能为空' });
    const blocked = findBlockedWord(text);
    if (blocked) return json(res, 400, { ok: false, error: '回复包含不适宜的词汇，请修改后再提交' });
    const r = await db.replySuggestion(b.id, text);
    if (!r.ok) return json(res, 400, { ok: false, error: r.error });
    return json(res, 200, { ok: true, item: r.item });
  }

  // POST /api/suggestions/delete?token=  {id}  仅管理员：删除某条意见（不可逆）
  if (urlPath === '/api/suggestions/delete' && req.method === 'POST') {
    const adm = await requireAdmin(req);
    if (!adm.ok) return json(res, adm.code, { ok: false, error: adm.error });
    const b = await readBody(req);
    const r = await db.deleteSuggestion(b.id);
    if (!r.ok) return json(res, 400, { ok: false, error: r.error });
    return json(res, 200, { ok: true, id: r.id });
  }

  // ==================== K线训练营（模拟交易，纯娱乐）====================
  // 规则：
  //   ① 开始前用欢乐分兑换本金：1 欢乐分 = 100 本金（KLINE_CHIPS_UNIT）；
  //   ② 服务端生成K线并**逐根下发**，前端看不到未来数据（防看穿作弊）；
  //   ③ T+1：当日买入的持仓，需推进到下一根后才能卖出（与 A 股一致）；
  //   ④ 结束时按「现金 + 持仓市值」折算返还 floor(总资产/100)；
  //   ⑤ 会话超 30 分钟服务端自动按当时市值结算，避免「亏损就弃局」刷分。
  if (urlPath === '/api/kline/start' && req.method === 'POST') {
    const s = accountFromReq(req);
    if (!s) return json(res, 401, { ok: false, error: '请先登录后再开始训练' });
    const me = await db.getAccountById(s.accountId);
    if (!me) return json(res, 401, { ok: false, error: '账户不存在，请重新登录' });
    const b = await readBody(req);
    const chips = Math.floor(Number(b.chips));
    if (!Number.isFinite(chips) || chips < 1) return json(res, 400, { ok: false, error: '兑换欢乐分需为 ≥1 的整数' });
    if (chips > KLINE_MAX_CHIPS) return json(res, 400, { ok: false, error: `单局最多兑换 ${KLINE_MAX_CHIPS} 欢乐分` });
    const balance = Number(me.chips);
    if (balance < chips) return json(res, 400, { ok: false, error: `欢乐分不足（当前 ${balance}）` });
    // 同一账户只保留一局：旧局先按当前市值结算，避免多局并行
    for (const sess of [...klineSessions.values()]) {
      if (sess.accountId === Number(me.id)) await settleKline(sess, 'auto');
    }
    const pay = await db.setChips(me.id, balance - chips);
    if (!pay.ok) return json(res, 400, { ok: false, error: pay.error || '扣除欢乐分失败' });
    const seed = (Math.floor(Math.random() * 0xffffffff) ^ (Date.now() & 0xffff)) >>> 0;
    const id = 'k' + (klineSeq++) + '-' + seed.toString(36);
    const bars = genKline(seed);
    const sess = {
      id, accountId: Number(me.id), username: s.username, chipsIn: chips,
      capital: chips * KLINE_CHIPS_UNIT, cash: chips * KLINE_CHIPS_UNIT, shares: 0,
      avgCost: 0, buyIdx: -1, bars, idx: 0, total: bars.length,
      createdAt: Date.now(), lastAt: Date.now(), settled: false, seed,
    };
    klineSessions.set(id, sess);
    return json(res, 200, { ok: true, session: klinePublic(sess), bar: bars[0], chipsAfter: balance - chips });
  }
  // 推进一根K线
  if (urlPath === '/api/kline/next' && req.method === 'POST') {
    const sess = await klineSessionOf(req);
    if (!sess.ok) return json(res, sess.code, { ok: false, error: sess.error });
    const k = sess.sess;
    if (k.idx >= k.total - 1) return json(res, 409, { ok: false, error: '已到最后一天，请结算', session: klinePublic(k) });
    k.idx++; k.lastAt = Date.now();
    return json(res, 200, { ok: true, bar: k.bars[k.idx], session: klinePublic(k) });
  }
  // 买入 / 卖出
  if (urlPath === '/api/kline/trade' && req.method === 'POST') {
    const sess = await klineSessionOf(req);
    if (!sess.ok) return json(res, sess.code, { ok: false, error: sess.error });
    const k = sess.sess;
    const b = sess.body || {};
    const action = b.action === 'sell' ? 'sell' : 'buy';
    let ratio = Number(b.ratio);
    if (!Number.isFinite(ratio) || ratio <= 0) ratio = 1;
    ratio = Math.min(1, ratio);
    const price = k.bars[k.idx].c;

    if (action === 'buy') {
      const spend = Math.floor(k.cash * ratio);
      if (spend < price) return json(res, 400, { ok: false, error: '现金不足，买不了 1 股' });
      let qty = Math.floor(spend / price);
      if (qty < 1) return json(res, 400, { ok: false, error: '现金不足，买不了 1 股' });
      const cost = qty * price;
      const newShares = k.shares + qty;
      k.avgCost = (k.avgCost * k.shares + cost) / newShares;
      k.shares = newShares;
      k.cash = Math.round((k.cash - cost) * 100) / 100;
      k.buyIdx = k.idx;   // T+1：本根买入，需下一根起可卖
      k.lastAt = Date.now();
      return json(res, 200, { ok: true, filled: { action, qty, price }, session: klinePublic(k) });
    }
    // sell
    if (k.shares <= 0) return json(res, 400, { ok: false, error: '当前没有持仓' });
    if (k.idx <= k.buyIdx) return json(res, 400, { ok: false, error: 'T+1 规则：当日买入需下一交易日才能卖出' });
    let qty = Math.floor(k.shares * ratio);
    if (ratio >= 1) qty = k.shares;
    if (qty < 1) qty = 1;
    if (qty > k.shares) qty = k.shares;
    const gain = qty * price;
    k.shares -= qty;
    k.cash = Math.round((k.cash + gain) * 100) / 100;
    if (k.shares === 0) k.avgCost = 0;
    k.lastAt = Date.now();
    return json(res, 200, { ok: true, filled: { action, qty, price }, session: klinePublic(k) });
  }
  // 结算
  if (urlPath === '/api/kline/finish' && req.method === 'POST') {
    const sess = await klineSessionOf(req);
    if (!sess.ok) return json(res, sess.code, { ok: false, error: sess.error });
    const result = await settleKline(sess.sess, 'user');
    return json(res, 200, { ok: true, result });
  }
  // 我的训练营状态（刷新页面后恢复进行中的局）
  if (urlPath === '/api/kline/state' && req.method === 'GET') {
    const s = accountFromReq(req);
    if (!s) return json(res, 401, { ok: false, error: '未登录' });
    const mine = [...klineSessions.values()].find((k) => k.accountId === Number(s.accountId));
    if (!mine) return json(res, 200, { ok: true, active: false });
    return json(res, 200, { ok: true, active: true, session: klinePublic(mine), bars: mine.bars.slice(0, mine.idx + 1) });
  }

  // 平仓结算后判定奖章：从云端资料卡聚合拿累计盈利/保证金，幂等发章。
  // 失败只记日志、不影响平仓主流程（奖章是荣誉展示，不能因它让平仓报错）。
  async function settleBadges(accountId) {
    try {
      const detail = await db.cryptoTradeDetail(accountId);
      if (!detail || detail.ok !== true || !detail.trader) return [];
      const t = detail.trader;
      return await db.checkCryptoBadges(accountId, { pnlChips: t.pnlChips, marginChips: t.marginChips });
    } catch (e) {
      console.error('[badges] 结算判定失败', accountId, e.message);
      return [];
    }
  }

  // ==================== 虚拟币合约训练（实时行情 + 杠杆 + 保证金）====================
  // 设计：
  //   ① 行情由服务端 tick 引擎生成（每 2 秒），前端轮询获取；
  //   ② 保证金用欢乐分，1 欢乐分 = 100 USDT；杠杆 1–100 倍 → 仓位 = 保证金×100×杠杆；
  //   ③ 持仓与资金变动全在云端函数内原子完成 → **退出页面后下次进来仍可结算**（不依赖内存）；
  //   ④ 亏损上限 = 保证金（爆仓），由云端函数 clamp 保证；
  //   ⑤ 每次拉行情时顺带检查爆仓，触发即自动按当前价强平。
  if (urlPath === '/api/crypto/quotes' && req.method === 'GET') {
    const q = cryptoMarket.quotes();
    const feed = cryptoMarket.feedStatus();
    const s = accountFromReq(req);
    let pos = [];
    if (s) {
      const raw = await db.cryptoPositions(s.accountId).catch(() => []);
      const meta = {};
      for (const it of q) meta[it.sym] = it;
      const bench = cryptoMarket.switchBenchmark(); // 真实行情切换时刻 + 切换前价格
      for (const p of raw) {
        const m = meta[p.symbol];
        if (!m) continue;
        // 价格基准切换保护：这笔持仓是在「按模拟价」时开出的。
        // 真实价一接入就和模拟价相差几十个百分点，直接按真实价算浮盈亏会导致瞬间爆仓或暴赚。
        // 处理：按**开仓价**原样撤回（盈亏 = 0，保证金原额退回）。
        // 为什么不按「切换前最后一价」结算：模拟价是随机游走出来的假行情，
        // 按它结算等于把噪声变成欢乐分，会凭空造出一笔大额收益污染牌局经济。
        if (bench && Number(p.openedAt) < bench.at) {
          const entryPrice = Number(p.entryPrice);
          if (entryPrice > 0) {
            const rr = await db.cryptoClose(p.id, s.accountId, entryPrice, false).catch(() => null);
            if (rr && rr.ok) {
              db.invalidateCryptoBoard();
              const key = String(s.accountId);
              const prevNotice = settledNotices.get(key);
              settledNotices.set(key, {
                sym: p.symbol,
                at: Date.now(),
                count: (prevNotice ? prevNotice.count : 0) + 1,
                pnlChips: (prevNotice ? prevNotice.pnlChips : 0) + Number(rr.pnlChips || 0),
                refundChips: (prevNotice ? prevNotice.refundChips : 0) + Number(rr.refundChips || 0),
              });
              continue;
            }
          }
        }
        const entry = Number(p.entryPrice), qty = Number(p.qty);
        const dir = p.side === 'long' ? 1 : -1;
        const pnlUsdt = (m.price - entry) * qty * dir;
        const marginUsdt = Number(p.marginChips) * 100;
        const pnlChips = Math.round(pnlUsdt / 100);
        const marginRate = marginUsdt > 0 ? (marginUsdt + pnlUsdt) / marginUsdt : 1;
        const willLiquidate = pnlUsdt <= -marginUsdt;
        // 行情断流冻结期间，冻结价不代表真实市价，跳过强平判定避免误伤持仓
        if (willLiquidate && feed.source !== 'frozen') {
          // 触发强平：按当前价结算（云端 clamp 保证最多亏掉保证金）
          const r = await db.cryptoClose(p.id, s.accountId, m.price, true).catch(() => null);
          if (r && r.ok) {
            db.invalidateCryptoBoard();
            // 强平同为平仓结算，判定发章（买入即跌破阈值也不会发，口径与手动平仓一致）
            const granted = await settleBadges(s.accountId);
            liquidatedNotices.set(String(s.accountId), {
              sym: p.symbol, at: Date.now(), pnlChips: r.pnlChips, badges: granted,
            });
            continue;
          }
        }
        pos.push({
          id: p.id, symbol: p.symbol, name: m.name, side: p.side, leverage: Number(p.leverage),
          marginChips: Number(p.marginChips), marginUsdt: Math.round(marginUsdt),
          entryPrice: entry, qty, price: m.price,
          pnlUsdt: Math.round(pnlUsdt * 100) / 100, pnlChips, marginRate: Math.round(marginRate * 10000) / 100,
          openedAt: Number(p.openedAt),
        });
      }
    }
    return json(res, 200, {
      ok: true, quotes: q, positions: pos,
      unit: 100, maxLeverage: 100,
      feed,
      liquidated: s ? (liquidatedNotices.get(String(s.accountId)) || null) : null,
      settled: s ? (settledNotices.get(String(s.accountId)) || null) : null,
    });
  }
  // K 线：{symbol, interval, limit} → 交易所历史 OHLCV（多周期图用）
  if (urlPath === '/api/crypto/klines' && req.method === 'GET') {
    const q = new URL(req.url, 'http://localhost').searchParams;
    const symbol = String(q.get('symbol') || '').toUpperCase();
    const interval = String(q.get('interval') || '15m');
    const limit = Math.floor(Number(q.get('limit')) || 200);
    if (!cryptoMarket.hasSymbol(symbol)) return json(res, 400, { ok: false, error: '标的不存在' });
    const r = await cryptoMarket.klines(symbol, interval, limit);
    return json(res, r.ok ? 200 : 502, r);
  }
  // 开仓：{symbol, side:'long'|'short', leverage, marginChips}
  if (urlPath === '/api/crypto/open' && req.method === 'POST') {
    const s = accountFromReq(req);
    if (!s) return json(res, 401, { ok: false, error: '请先登录后再交易' });
    const me = await db.getAccountById(s.accountId);
    if (!me) return json(res, 401, { ok: false, error: '账户不存在，请重新登录' });
    const b = await readBody(req);
    const symbol = String(b.symbol || '');
    const side = b.side === 'short' ? 'short' : 'long';
    const leverage = Math.floor(Number(b.leverage));
    const marginChips = Math.floor(Number(b.marginChips));
    if (!cryptoMarket.hasSymbol(symbol)) return json(res, 400, { ok: false, error: '标的不存在' });
    // 行情断流冻结期间暂停开仓：冻结价不是真实市价，此时开仓对玩家不利
    const feedNow = cryptoMarket.feedStatus();
    if (feedNow.source === 'frozen') return json(res, 503, { ok: false, error: '行情连接中断，正在重连，暂暂停开仓；已有持仓可正常平仓' });
    if (!Number.isFinite(leverage) || leverage < 1 || leverage > 100) return json(res, 400, { ok: false, error: '杠杆需在 1–100 倍之间' });
    if (!Number.isFinite(marginChips) || marginChips < 1) return json(res, 400, { ok: false, error: '保证金至少 1 欢乐分' });
    if (marginChips > 2000) return json(res, 400, { ok: false, error: '单笔保证金上限 2000 欢乐分' });
    if (Number(me.chips) < marginChips) return json(res, 400, { ok: false, error: `欢乐分不足（当前 ${me.chips}）` });
    const price = cryptoMarket.getPrice(symbol);
    if (!price) return json(res, 400, { ok: false, error: '行情未就绪，请稍后重试' });
    // 仓位名义价值（USDT）= 保证金(分)×100×杠杆；数量 = 名义价值 / 开仓价
    const notional = marginChips * 100 * leverage;
    const qty = Math.round((notional / price) * 1e6) / 1e6;
    const r = await db.cryptoOpen(s.accountId, symbol, side, leverage, marginChips, price, qty);
    if (!r.ok) return json(res, 400, { ok: false, error: r.error || '开仓失败' });
    liquidatedNotices.delete(String(s.accountId));
    settledNotices.delete(String(s.accountId));
    return json(res, 200, { ok: true, id: r.id, chips: r.chips, entryPrice: price, qty, notional: Math.round(notional) });
  }
  // 平仓：{id}
  if (urlPath === '/api/crypto/close' && req.method === 'POST') {
    const s = accountFromReq(req);
    if (!s) return json(res, 401, { ok: false, error: '请先登录' });
    const b = await readBody(req);
    const id = Math.floor(Number(b.id));
    if (!Number.isFinite(id) || id <= 0) return json(res, 400, { ok: false, error: '持仓编号无效' });
    // 先确认这笔持仓属于本人且拿到标的（价格一律取服务端行情，不信任前端）
    const mine = await db.cryptoPositions(s.accountId).catch(() => []);
    const target = mine.find((p) => Number(p.id) === id);
    if (!target) return json(res, 404, { ok: false, error: '持仓不存在或已结算' });
    const price = cryptoMarket.getPrice(target.symbol);
    if (!price) return json(res, 400, { ok: false, error: '行情未就绪' });
    const r = await db.cryptoClose(id, s.accountId, price, false);
    if (!r.ok) return json(res, 400, { ok: false, error: r.error || '平仓失败' });
    db.invalidateCryptoBoard();
    // 平仓结算后判定奖章（累计盈利积分 / 累计收益率），永久有效、幂等
    const granted = await settleBadges(s.accountId);
    return json(res, 200, {
      ok: true, closePrice: price, pnlChips: r.pnlChips, refundChips: r.refundChips,
      chips: r.chips, symbol: target.symbol, side: target.side, badges: granted,
    });
  }

  // 高手排行榜：已平仓交割单聚合（收益率榜 / 盈利积分榜），前 20 + 我的名次
  if (urlPath === '/api/crypto/leaderboard' && req.method === 'GET') {
    const s = accountFromReq(req);
    if (!s) return json(res, 401, { ok: false, error: '请先登录后再看排行榜' });
    const q = new URL(req.url, 'http://localhost').searchParams;
    const tab = q.get('tab') === 'profit' ? 'profit' : 'roi';
    const limit = Math.floor(Number(q.get('limit'))) || cryptoRank.MAX_ROWS;
    const st = await db.cryptoBoardStats();
    if (!st.ok) return json(res, 503, { ok: false, error: '排行榜暂不可用：' + st.error });
    const b = cryptoRank.board(st.rows, tab, limit, s.accountId);
    return json(res, 200, {
      ok: true, tab: b.tab, total: b.total, limit: b.limit,
      rows: b.rows, me: b.me, local: !!st.local, updatedAt: Date.now(),
    });
  }
  // 玩家资料卡：点排行榜任意一行 → 当前持仓 + 最近 100 笔交割单
  if (urlPath === '/api/crypto/trader' && req.method === 'GET') {
    const s = accountFromReq(req);
    if (!s) return json(res, 401, { ok: false, error: '请先登录' });
    const id = Math.floor(Number(new URL(req.url, 'http://localhost').searchParams.get('id')));
    if (!Number.isFinite(id) || id <= 0) return json(res, 400, { ok: false, error: '玩家编号无效' });
    const r = await db.cryptoTradeDetail(id);
    if (!r || r.ok !== true) {
      const error = (r && r.error) || '查询失败';
      return json(res, /用户不存在/.test(error) ? 404 : 503, { ok: false, error });
    }
    const t = r.trader || {};
    const stat = cryptoRank.normalize(Object.assign({}, t, { accountId: id }));
    const positions = Array.isArray(r.positions) ? r.positions : [];
    const trades = Array.isArray(r.trades) ? r.trades.slice(0, cryptoRank.TRADER_MAX_HISTORY) : [];
    // 补发：功能上线前的历史交割单已达标、但从未触发过平仓判定，
    // 查看资料卡时按当前累计值补发一次（幂等；获得时间记为补发时刻）。
    await db.checkCryptoBadges(id, { pnlChips: stat.pnlChips, marginChips: stat.marginChips });
    return json(res, 200, {
      ok: true,
      trader: {
        accountId: id, nickname: stat.nickname, trades: stat.trades, wins: stat.wins,
        pnlChips: stat.pnlChips, marginChips: stat.marginChips, roi: stat.roi,
        winRate: stat.winRate, lastAt: stat.lastAt, openCount: positions.length,
      },
      // 奖章：已获得（含获得时间）+ 全部定义（前端展示未解锁的达成条件）
      badges: await db.getCryptoBadges(id),
      badgeDefs: require('./public/badges.js').LIST.map((b) => ({
        key: b.key, name: b.name, icon: b.icon, desc: b.desc, condition: b.condition,
      })),
      positions, trades,
    });
  }

  // ==================== 钻石交易所 ====================
  // 行情 + 时钟 + 盘口 + 日K（免登录可读）
  if (urlPath === '/api/exchange/quote' && req.method === 'GET') {
    const viewer = accountFromReq(req);
    if (viewer) await syncExchangeChips(viewer.accountId, viewer.nickname);
    return json(res, 200, {
      ok: true,
      quote: exchange.quote(),
      book: exchange.orderBook(20),
      me: viewer ? exchange.portfolio(viewer.accountId) : null,
      chips: viewer ? (await db.getAccountById(viewer.accountId) || {}).chips : null,
    });
  }
  // 规则说明 + 策略清单（免登录可读）
  if (urlPath === '/api/exchange/meta' && req.method === 'GET') {
    return json(res, 200, { ok: true, ...exchange.describe(), strategies: exchange.strategyList() });
  }
  // 排行榜（免登录可读）
  if (urlPath === '/api/exchange/leaderboard' && req.method === 'GET') {
    return json(res, 200, { ok: true, ...exchange.leaderboard(20) });
  }
  // 我的交易账户（需登录）——欢乐分直连，先对账再返回
  if (urlPath === '/api/exchange/portfolio' && req.method === 'GET') {
    const s = accountFromReq(req);
    if (!s) return json(res, 401, { ok: false, error: '请先登录' });
    await syncExchangeChips(s.accountId, s.nickname);
    return json(res, 200, { ok: true, portfolio: exchange.portfolio(s.accountId), chips: (await db.getAccountById(s.accountId) || {}).chips });
  }
  // 下单（需登录）——先对账，确保用最新欢乐分校验可用资金
  if (urlPath === '/api/exchange/order' && req.method === 'POST') {
    const s = accountFromReq(req);
    if (!s) return json(res, 401, { ok: false, error: '请先登录' });
    await syncExchangeChips(s.accountId, s.nickname);
    const b = await readBody(req);
    const side = b.side === 'sell' ? 'sell' : 'buy';
    const r = exchange.playerOrder(s.accountId, side, b.price, b.qty);
    if (!r.ok) return json(res, 400, { ok: false, error: r.error });
    return json(res, 200, { ok: true, ...r, portfolio: exchange.portfolio(s.accountId), chips: (await db.getAccountById(s.accountId) || {}).chips });
  }
  // 撤单（需登录）
  if (urlPath === '/api/exchange/cancel' && req.method === 'POST') {
    const s = accountFromReq(req);
    if (!s) return json(res, 401, { ok: false, error: '请先登录' });
    await syncExchangeChips(s.accountId, s.nickname);
    const b = await readBody(req);
    const r = exchange.cancelOrder(s.accountId, String(b.orderId || ''));
    if (!r.ok) return json(res, 400, { ok: false, error: r.error });
    return json(res, 200, { ok: true, portfolio: exchange.portfolio(s.accountId), chips: (await db.getAccountById(s.accountId) || {}).chips });
  }
  // 发表评论（需登录）——写入社区评论池并持久化；昵称取账户资料，发言频率限流防刷屏
  if (urlPath === '/api/exchange/comment' && req.method === 'POST') {
    const s = accountFromReq(req);
    if (!s) return json(res, 401, { ok: false, error: '请先登录' });
    const b = await readBody(req);
    const text = String(b.text == null ? '' : b.text).trim();
    if (!text) return json(res, 400, { ok: false, error: '评论内容不能为空' });
    if (text.length > 60) return json(res, 400, { ok: false, error: '评论最多 60 字' });
    const acc = await db.getAccountById(s.accountId);
    const nick = (acc && acc.nickname) || s.nickname || String(s.accountId);
    await syncExchangeChips(s.accountId, nick);
    const lastAt = playerCommentAt.get(s.accountId) || 0;
    if (Date.now() - lastAt < 3000) return json(res, 429, { ok: false, error: '发言太快，请稍后再试' });
    const r = exchange.addPlayerComment(s.accountId, text);
    if (!r.ok) return json(res, 400, { ok: false, error: r.error });
    playerCommentAt.set(s.accountId, Date.now());
    return json(res, 200, { ok: true, comment: r.comment });
  }

  return null; // 非 API
}

// ==================== K线训练营：数据生成 / 会话 / 结算 ====================
const KLINE_CHIPS_UNIT = 100;      // 1 欢乐分 = 100 本金
const KLINE_MAX_CHIPS = 200;       // 单局兑换上限（本金 2 万）
const KLINE_MAX_BARS = 160;        // 每局回放根数
const KLINE_TTL_MS = 30 * 60 * 1000; // 会话超时：自动结算
// 虚拟币合约：爆仓通知（按账户记一条，前端取一次即消费）
const liquidatedNotices = new Map();
// 价格基准切换通知：按模拟价开的持仓已在切换真实行情时按切换前价结算，前端提示一次
const settledNotices = new Map();
const klineSessions = new Map();   // id -> session
let klineSeq = 1;

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const r2 = (x) => Math.round(x * 100) / 100;
// 跳过周六日，模拟 A 股交易日
function nextTradingDay(d) {
  const n = new Date(d.getTime());
  do { n.setUTCDate(n.getUTCDate() + 1); } while (n.getUTCDay() === 0 || n.getUTCDay() === 6);
  return n;
}
// 生成 A 股风格日K：涨跌停 ±10%、跳空、趋势惯性段、波动放大成交量。同一 seed 结果确定可复现。
function genKline(seed) {
  const rnd = mulberry32(seed);
  let price = 8 + rnd() * 40;
  let trend = 0;
  let d = new Date(Date.UTC(2024, 0, 2));
  const bars = [];
  for (let i = 0; i < KLINE_MAX_BARS; i++) {
    // 每 20~35 根换一次趋势方向与强度
    if (i % 20 === 0) trend = (rnd() - 0.46) * 0.007;
    const gap = (rnd() - 0.5) * 0.012;
    const open = Math.max(1, price * (1 + gap));
    let chg = trend + (rnd() - 0.5) * 0.055;
    chg = Math.max(-0.095, Math.min(0.095, chg));
    const close = Math.max(1, open * (1 + chg));
    const hi = Math.max(open, close) * (1 + rnd() * 0.012);
    const lo = Math.min(open, close) * (1 - rnd() * 0.012);
    const vol = Math.round((0.6 + rnd()) * 1e6 * (1 + Math.abs(chg) * 12));
    d = nextTradingDay(d);
    bars.push({ t: d.toISOString().slice(0, 10), o: r2(open), h: r2(hi), l: r2(lo), c: r2(close), v: vol });
    price = close;
  }
  return bars;
}
// 资产计算（按当前已揭示的最后一根收盘价估值；一律精确到分，避免浮点误差影响结算）
function klineAssets(k) {
  const price = k.bars[k.idx].c;
  const holdValue = Math.round(k.shares * price * 100) / 100;
  const total = Math.round((k.cash + holdValue) * 100) / 100;
  return { price, holdValue, total, profit: Math.round((total - k.capital) * 100) / 100, returnPct: (total / k.capital - 1) * 100 };
}
// 给前端的会话视图（不含未来K线）
function klinePublic(k) {
  const a = klineAssets(k);
  return {
    sessionId: k.id, capital: k.capital, chipsIn: k.chipsIn, cash: r2(k.cash),
    shares: k.shares, avgCost: r2(k.avgCost), idx: k.idx, total: k.total,
    price: a.price, holdValue: r2(a.holdValue), assets: r2(a.total),
    profit: r2(a.profit), returnPct: r2(a.returnPct),
    canSell: k.shares > 0 && k.idx > k.buyIdx,
    atEnd: k.idx >= k.total - 1,
  };
}
// 从请求里取进行中的会话（校验归属）
async function klineSessionOf(req) {
  const s = accountFromReq(req);
  if (!s) return { ok: false, code: 401, error: '请先登录' };
  const b = await readBody(req).catch(() => ({}));
  const id = String(b.sessionId || '');
  const k = klineSessions.get(id);
  if (!k) return { ok: false, code: 404, error: '训练局已结束或不存在，请重新开始' };
  if (k.accountId !== Number(s.accountId)) return { ok: false, code: 403, error: '无权操作该训练局' };
  if (k.settled) return { ok: false, code: 409, error: '该局已结算' };
  k.lastAt = Date.now();
  return { ok: true, sess: k, body: b };
}
// 结算：返还 floor(总资产/100) 欢乐分；用户主动/超时走同一路径，幂等
async function settleKline(k, reason) {
  if (k.settled) return k.result || null;
  k.settled = true;
  const a = klineAssets(k);
  // ★ 先精确到「分」再整除，避免 499.9999 被 floor 成 4 分（玩家不亏不赚却丢分）
  const assetsCents = Math.round(a.total * 100);
  const refund = Math.max(0, Math.floor(assetsCents / (KLINE_CHIPS_UNIT * 100)));
  const acc = await db.getAccountById(k.accountId).catch(() => null);
  let chipsAfter = null;
  if (acc) {
    const cur = Number(acc.chips);
    // 开始时已扣掉 chipsIn，这里只把折算后的返还加回
    const w = await db.setChips(k.accountId, cur + refund).catch(() => null);
    if (w && w.ok) chipsAfter = cur + refund;
  }
  k.result = {
    reason, refund, chipsIn: k.chipsIn, chipsAfter,
    assets: r2(a.total), profit: r2(a.profit), returnPct: r2(a.returnPct),
    cash: r2(k.cash), shares: k.shares, lastPrice: a.price,
  };
  klineSessions.delete(k.id);
  return k.result;
}
// 超时自动结算（每 60s 扫一次），防止「亏了就弃局」反复刷分
setInterval(() => {
  const now = Date.now();
  for (const k of [...klineSessions.values()]) {
    if (now - k.lastAt > KLINE_TTL_MS) settleKline(k, 'timeout').catch(() => {});
  }
}, 60 * 1000).unref();

// 管理员鉴权：每次请求都按登录账户名实时查库判定，不信任前端传参
async function requireAdmin(req) {
  const s = accountFromReq(req);
  if (!s) return { ok: false, code: 401, error: '未登录' };
  const me = await db.getAccountById(s.accountId);
  if (!me || !isAdminAccount(me)) return { ok: false, code: 403, error: '无管理员权限' };
  return { ok: true, me };
}

// ==================== 意见箱：输入校验与限流 ====================
// 说明：意见箱是「所有人可见」的公开留言板，因此在落库前做三道处理：
//   1) 去控制字符 + 收紧连续空行，防止用不可见字符刷屏或伪装内容；
//   2) 基础敏感词拦截（违法/色情/赌博拉人/联系方式引流）——这是粗筛，不代替人工审核；
//   3) 同一账户短时间重复提交限流，防止刷屏把别人的意见挤下去。
const SUGGESTION_BLOCK_WORDS = [
  '赌博平台', '博彩', '六合彩', '时时彩', '代充', '洗钱', '套现', '色情', '裸聊',
  '加微信', '加qq', '加vx', '微信支付', '支付宝转账', '刷单', '返利', '私聊下单',
];
const SUGGESTION_RATE_MS = 15 * 1000;      // 同一账户两次提交最小间隔
const suggestionLastAt = new Map();        // accountId -> 上次提交时间戳

// 清洗正文：去控制字符（保留换行）、统一换行、压缩连续空行、去首尾空白
function sanitizeSuggestionText(raw, maxLen) {
  let s = String(raw == null ? '' : raw);
  // eslint-disable-next-line no-control-regex
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  s = s.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n');
  s = s.trim();
  if (s.length > maxLen) s = s.slice(0, maxLen);
  return s;
}
// 敏感词命中检查（大小写不敏感；返回命中的词，未命中返回空串）
function findBlockedWord(text) {
  const low = String(text || '').toLowerCase();
  for (const w of SUGGESTION_BLOCK_WORDS) {
    if (low.indexOf(w) >= 0) return w;
  }
  return '';
}

// 管理员鉴权：每次请求都按登录账户名实时查库判定，不信任前端传参

// 账户筹码变动后，若该账户正坐在某房间（非对局中），同步桌面 chips
function syncGameChipsForAccount(username, chips) {
  for (const [accountId, seat] of accountSeat) {
    const r = rooms.get(seat.roomCode);
    if (!r) continue;
    const player = r.players.get(seat.pid);
    if (!player || player.accountId !== accountId) continue;
    if (r.game.phase === 'playing') continue;
    const gp = r.game.getPlayer(seat.pid);
    if (gp) { gp.chips = Math.max(0, Math.floor(Number(chips))); broadcastRoom(r); }
  }
}

// ---- 静态文件服务 ----
const server = http.createServer(async (req, res) => {
  let urlPath = decodeURIComponent(req.url.split('?')[0]);
  if (urlPath.startsWith('/api/')) {
    try {
      const handled = await handleApi(req, res, urlPath);
      if (handled !== null) return;
    } catch (e) {
      console.error('[api] 异常栈:', e.stack);
      return json(res, 500, { ok: false, error: '服务器内部错误: ' + e.message });
    }
  }
  if (urlPath === '/') urlPath = '/index.html';
  const filePath = path.join(PUBLIC_DIR, path.normalize(urlPath));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    // 静态资源用「协商缓存」而不是全禁缓存（2026-12-07 修「进牌桌没有画面」）：
    //   旧实现 no-store 让浏览器每次刷新/进桌都重下全部 JS(约1MB)+模型(数MB)，
    //   弱网或服务器波动时 scene3d.js/table3d.js 迟迟不到位 → 进桌时 Table3D 还是 undefined
    //   → 3D 初始化被跳过 → 整块牌桌空白。
    //   现在改为 ETag + Last-Modified 协商：未变更返回 304（几十字节、秒开），
    //   文件一旦重新发布（mtime/size 变化）ETag 立刻失效，仍然「发布即生效」。
    const stat = fs.statSync(filePath, { throwIfNoEntry: false });
    const etag = stat ? `W/"${stat.size.toString(16)}-${Math.round(stat.mtimeMs).toString(16)}"` : null;
    const lastMod = stat ? stat.mtime.toUTCString() : null;
    const inm = req.headers['if-none-match'];
    const ims = req.headers['if-modified-since'];
    const notModified = (etag && inm && inm === etag) ||
      (!inm && ims && lastMod && ims === lastMod);
    // HTML 仍然全禁缓存：保证玩家刷新即拿到最新页面（页面体积小，代价可忽略）
    if (ext === '.html') {
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0',
      });
      res.end(data);
      return;
    }
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      // max-age=0 + must-revalidate：每次都用缓存副本做校验，未变更只回 304
      'Cache-Control': 'public, max-age=0, must-revalidate',
    };
    if (etag) headers['ETag'] = etag;
    if (lastMod) headers['Last-Modified'] = lastMod;
    if (notModified) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    res.writeHead(200, headers);
    res.end(data);
  });
});

// ---- WebSocket 服务 ----
const wss = new WebSocketServer({ server });

const rooms = new Map(); // code -> { game, players: Map(playerId -> {ws,name}), hostId, config }
let idCounter = 1;

// 心跳：给每个连接打标记，未回 pong 的连接会被 terminate
function heartbeat() {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      // 心跳超时：主动断开，触发 close 处理（走宽限期逻辑）
      try { ws.terminate(); } catch (e) { /* 已断开 */ }
      continue;
    }
    ws.isAlive = false;
    try { ws.ping(); } catch (e) { /* 忽略 */ }
  }
}
setInterval(heartbeat, HEARTBEAT_MS);

function genCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = '';
    for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
  } while (rooms.has(code));
  return code;
}

function genId() { return 'p' + idCounter++; }

function send(ws, obj) {
  if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
}

function sanitizeConfig(data) {
  const c = {};
  const num = (v, d, min, max) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return d;
    return Math.max(min, Math.min(max, Math.round(n)));
  };
  c.ante = num(data.ante, DEFAULT_CONFIG.ante, 0, 100);
  c.blindRule = data.blindRule === 'B' ? 'B' : 'A';
  c.twoThreeFiveBeatsBaozi = data.twoThreeFiveBeatsBaozi !== false;
  c.flowerOverStraight = data.flowerOverStraight !== false;
  c.tieCompareSuit = !!data.tieCompareSuit;
  c.maxBet = num(data.maxBet, DEFAULT_CONFIG.maxBet, 1, 1000);
  c.maxBetBlind = num(data.maxBetBlind, DEFAULT_CONFIG.maxBetBlind, 1, 1000);
  c.maxHands = num(data.maxHands, DEFAULT_CONFIG.maxHands, 1, 100);
  c.maxRounds = num(data.maxRounds, DEFAULT_CONFIG.maxRounds || 16, 1, 100);
  c.xiJin = data.xiJin !== false;
  // 喜金金额自 2026-12 规则调整起改为按牌型固定（豹子 10 / 顺金 5），不再可配。
  // xiJinPer 仅作历史字段回传，旧客户端读得到但不影响结算。
  c.xiJinPer = data.xiJinPer != null ? num(data.xiJinPer, DEFAULT_CONFIG.xiJinPer, 0, 1000) : DEFAULT_CONFIG.xiJinPer;
  c.startChips = num(data.startChips, DEFAULT_CONFIG.startChips, 10, 100000);
  c.direction = data.direction === 'cw' ? 'cw' : 'ccw';
  return c;
}

// 角色白名单：大厅只能从这些形象里选，非法值回退到「樊哥」
// 2026-12-05 扩充 7 → 19，务必与 db.js 的 VALID_ROLES、前端 ROLE_IDS 逐项一致
const ROLE_IDS = [
  'fan', 'yue', 'aguo', 'xin', 'yang', 'dan', 'xiong',
  'qiang', 'you', 'zheng', 'hang', 'lin', 'sanye',
  'yaomei', 'bai', 'mei', 'xiaofang', 'cuihua', 'lajiao',
];
function sanitizeRole(v) {
  return ROLE_IDS.indexOf(v) >= 0 ? v : ROLE_IDS[0];
}

// ===== 16 局结束后的全员准备 → 新一轮 =====
// 房间层维护 readySet（真人玩家 pid）；机器人不参与准备。
function isAwaitingReady(room) {
  const g = room.game;
  const maxRounds = (room.config && room.config.maxRounds) || 16;
  return g.phase === 'showdown' && g.handNumber >= maxRounds;
}
function humanPlayerIds(room) {
  return [...room.players.keys()].filter((id) => {
    const p = room.players.get(id);
    return p && !p.left && id !== room.botId;
  });
}
// 全员准备后：重置局号并直接开新一轮；返回是否已成功开局
function maybeStartAfterReady(room) {
  if (!isAwaitingReady(room)) return false;
  if (!room.readySet) room.readySet = new Set();
  const ids = humanPlayerIds(room);
  const minPlayers = room.isSolo ? 1 : 2;
  if (ids.length < minPlayers || !ids.every((id) => room.readySet.has(id))) return false;
  const reset = room.game.startNewSequence();
  if (!reset.ok) return false;
  room.readySet.clear();
  const res = room.game.startRound();
  if (!res.ok) {
    broadcastRoom(room);
    broadcastGame(room);
    return false;
  }
  if (room.isSolo && room.botMemory) room.botMemory.hands++;
  room._persistedHand = null;
  broadcastRoom(room);
  broadcastGame(room);
  broadcast(room, { type: 'system', message: '全员准备完毕，新一轮牌局开始' });
  return true;
}

// ===== 「准备开局」自动开局房：坐满 2 人即由服务端开第一局 =====
// 只用于大厅「开始游戏 / 准备开局」按钮快速新建的房间（room.autoStart）。
// 「创建房间」（发房间号给好友）与「快速开始」建房一律不自动开，必须由房主点「开始游戏」。
const AUTO_START_DELAY_MS = 900;   // 给刚坐下的人一点时间看到牌桌，避免「一进来已经开打」
function scheduleAutoStart(room) {
  if (!room || room.isSolo || !room.autoStart) return;
  if (room._autoStartTimer) return;
  room._autoStartTimer = setTimeout(() => {
    room._autoStartTimer = null;
    if (!rooms.has(room.code)) return;
    if (room.game.phase !== 'waiting') return;
    const active = room.game.players.filter((p) => p.connected && !p.left && p.chips > 0);
    if (active.length < 2) return;
    const res = room.game.startRound();
    if (!res.ok) return;
    room._autoStarted = true;   // 本房首局由服务端自动开出（房主再点「开始」按幂等忽略）
    broadcastRoom(room);
    broadcastGame(room);
    broadcast(room, { type: 'system', message: '已凑齐 2 人，本局开始' });
  }, AUTO_START_DELAY_MS);
}

// ---- 座位接管：刷新页面 / 换标签页 / 换设备后回到原来的座位 ----
// 把已有座位绑到新连接上：换掉旧 ws、清掉重连宽限与行动超时计时器、恢复手牌、回推状态。
// resume 分支与「进房前认领旧座位」共用，避免两套重连逻辑各写一遍跑偏。
function bindSeatToWs(ws, room, pid) {
  const player = room.players.get(pid);
  if (!player) return false;
  const oldWs = player.ws;
  player.ws = ws;
  ws._room = room;
  ws._pid = pid;
  if (player.graceTimer) { clearTimeout(player.graceTimer); player.graceTimer = null; }
  if (player.turnTimer) { clearTimeout(player.turnTimer); player.turnTimer = null; }
  if (oldWs && oldWs !== ws) { try { oldWs.close(); } catch (e) { /* 忽略 */ } }
  room.game.reconnectPlayer(pid);
  send(ws, { type: 'created', code: room.code, you: pid, resumed: true, phase: room.game.phase });
  broadcastRoom(room);
  broadcastGame(room);
  broadcast(room, { type: 'system', message: `${player.name} 已重新连接` });
  return true;
}

// 进房前认领自己断线前占着的座位。
// 对局中刷新页面时浏览器会直接断掉旧连接（不发 leave），座位要在断线宽限里占 5 分钟；
// 这期间玩家点任何「进房」都会被 seatFromAccount 判成「已在其他房间就坐」，
// 表现出来就是「刷新一下，几分钟内哪个房都进不去」。
// 返回 'claimed'（已接管，调用方直接返回）/ 'blocked'（账号确实在别处在线，防多开）/ false（无需处理）。
function claimOwnSeat(ws) {
  if (!ws._account) return false;
  const aid = String(ws._account.accountId);
  const seat = accountSeat.get(aid);
  if (!seat) return false;
  const room = rooms.get(seat.roomCode);
  const player = room && room.players.get(seat.pid);
  if (!player) { accountSeat.delete(aid); return false; }   // 房间已散：清掉脏登记后再按新玩家处理
  if (ws._room === room && ws._pid === seat.pid) return false;   // 当前连接本来就在这张桌上
  // 旧连接还活着 → 账号真的在另一处玩，不能抢座位（防多开复制筹码）
  if (player.ws && player.ws !== ws && player.ws.readyState === 1) return 'blocked';
  return bindSeatToWs(ws, room, seat.pid) ? 'claimed' : false;
}

function broadcastRoom(room) {
  const state = {
    type: 'room',
    code: room.code,
    hostId: room.hostId,
    config: room.config,
    // 是否「快速开局房」：前端据此说明「凑满 2 人自动开始」还是「等房主点开始」，
    // 避免玩家以为卡住（有玩家反馈「快速开始建的房第二个人进来就自动开」其实是点了「开始游戏」）。
    autoStart: !!room.autoStart,
    needReady: isAwaitingReady(room),
    readyTotal: humanPlayerIds(room).length,
    readyPlayers: [...(room.readySet || new Set())],
    players: room.game.players.filter((p) => !p.left).map((p) => ({
      id: p.id,
      name: p.name,
      chips: p.chips,
      isHost: p.id === room.hostId,
      connected: p.connected,
    })),
    phase: room.game.phase,
  };
  room.players.forEach(({ ws }, pid) => {
    send(ws, { ...state, you: pid });
  });
}

function broadcastGame(room) {
  // ★ 局终写回账户：摊牌(showdown)时把每位登录玩家的桌面筹码持久化一次/每局。
  //   room._persistedHand 记录已写回的局号，避免同一局多次 broadcast 重复写。
  if (room.game.phase === 'showdown' && room._persistedHand !== room.game.handNumber) {
    room._persistedHand = room.game.handNumber;
    room.players.forEach(({ ws }, pid) => { persistChips(pid, room).catch((e) => console.error('[db] 写回失败:', e.message)); });
  }
  room.players.forEach(({ ws }, pid) => {
    const state = room.game.getState(pid);
    state.needReady = isAwaitingReady(room);
    state.readyTotal = humanPlayerIds(room).length;
    state.readyPlayers = [...(room.readySet || new Set())];
    send(ws, { type: 'game', state });
  });
  // 单人模式：每次状态广播后检查是否轮到机器人庄家，是则排期其自动行动。
  // 放在这里可覆盖所有动作路径（look/call/raise/compare/fold/allin/start/resume）。
  maybeScheduleBot(room);
}

function broadcast(room, obj) {
  room.players.forEach(({ ws }) => send(ws, obj));
}

// ===== 单人模式：机器人庄家自动行动 =====
// 设计要点：
//   - AI 决策完全走 Game 的合法动作接口（Bot.decide 只返回合法动作），不绕过规则；
//   - 用 _botTimer 防重复调度；用局面指纹 token 防止「延迟期间玩家已行动、局面改变」后 AI 仍按旧局面出手；
//   - 每次任何玩家行动 broadcast 后都调用 maybeScheduleBot，形成「玩家→AI→玩家」的自动轮转；
//   - 思考延迟 600~1100ms，让对手动作像真人一样有一拍节奏（table3d 差分会自动播放动画/语音）。
const BOT_THINK_MIN_MS = 600;
const BOT_THINK_JITTER_MS = 500;

// 单人模式 AI 难度白名单（与 bot.js DIFFICULTIES 同步）：easy 休闲 / normal 进阶 / hard 大师
const BOT_DIFFICULTIES = new Set(['easy', 'normal', 'hard']);
function sanitizeDifficulty(d) {
  const k = String(d || '').toLowerCase();
  return BOT_DIFFICULTIES.has(k) ? k : 'normal';
}
// 对手画像：跨局累计真人玩家的动作频率，供大师档 AI 做对手分类（稳健默认：全 0 → unknown）
function newBotMemory() {
  return { hands: 0, opp: { raise: 0, fold: 0, call: 0, compare: 0 } };
}
// 真人每做一个动作就记一笔（仅单人房）。局数 hands 在开局时 +1。
function noteOpponentAction(room, kind) {
  if (!room || !room.isSolo || !room.botMemory) return;
  const o = room.botMemory.opp;
  if (Object.prototype.hasOwnProperty.call(o, kind)) o[kind]++;
}

function botTurnToken(room) {
  const g = room.game;
  return [g.handNumber, g.roundNo, g.turnId, g.currentBet, g.pot].join('|');
}

function maybeScheduleBot(room) {
  if (!room || !room.isSolo || !room.botId) return;
  const g = room.game;
  if (g.phase !== 'playing' || g.turnId !== room.botId) return;
  // 已排期且局面未变 → 不重复排期
  const token = botTurnToken(room);
  if (room._botTimer && room._botToken === token) return;
  if (room._botTimer) { clearTimeout(room._botTimer); room._botTimer = null; }
  room._botToken = token;
  const delay = BOT_THINK_MIN_MS + Math.floor(Math.random() * BOT_THINK_JITTER_MS);
  room._botTimer = setTimeout(() => {
    room._botTimer = null;
    runBotTurn(room, token);
  }, delay);
}

function runBotTurn(room, token) {
  if (!room || !room.isSolo || !room.botId || !rooms.has(room.code)) return;
  const g = room.game;
  // 局面已变（玩家在延迟期间做了别的动作）→ 放弃这次出手，交给下一次调度重新决策
  if (g.phase !== 'playing' || g.turnId !== room.botId || botTurnToken(room) !== token) {
    maybeScheduleBot(room);
    return;
  }
  const decision = Bot.decide(g, room.botId, {
    difficulty: room.botDifficulty || 'normal',
    opponentStats: room.botMemory && room.botMemory.opp,
    hands: room.botMemory && room.botMemory.hands,
  });
  if (!decision) { broadcastGame(room); return; }
  let res = null;
  switch (decision.action) {
    case 'look':    res = g.look(room.botId); break;
    case 'call':    res = g.call(room.botId); break;
    case 'raise':   res = g.raise(room.botId, decision.amount); break;
    case 'allin':   res = g.allin(room.botId); break;
    case 'compare': res = g.compare(room.botId, decision.targetId); break;
    case 'fold':    res = g.fold(room.botId); break;
    default:        break;
  }
  // AI 决策理论上都合法；万一失败，兜底跟注/弃牌，绝不让单人局卡在 AI 回合
  if (!res || !res.ok) {
    const fb = g.call(room.botId);
    if (!fb.ok) g.fold(room.botId);
  }
  broadcastGame(room); // 内部会触发 maybeScheduleBot，行动后又轮到 AI 时自动续排
  broadcastRoom(room);
}

// ===== 单人模式：机器人表情动作自动触发 =====
// 难度来自账户积分自动匹配：休闲(easy)不发表情；进阶(normal)偶尔；大师(hard)不断。
// 表情走与真人相同的 emote 广播链路（pid=botId），房间内所有人可见，前端 Table3D.playEmote 播放。
// 只在牌局进行中(phase=playing)触发，结算/等待阶段保持安静。
function scheduleBotEmote(room) {
  if (!room || !room.isSolo || !room.botId) return;
  const span = SoloRules.emoteIntervalFor(room.botDifficulty);
  if (!span) return; // 休闲档不发表情
  if (room._emoteTimer) return; // 已在排队
  const delay = span[0] + Math.floor(Math.random() * (span[1] - span[0]));
  room._emoteTimer = setTimeout(() => {
    room._emoteTimer = null;
    if (!rooms.has(room.code) || room.game.phase !== 'playing') return;
    const kind = SoloRules.pickBotEmote();
    broadcast(room, { type: 'emote', pid: room.botId, kind: kind });
    scheduleBotEmote(room); // 继续下一拍
  }, delay);
}

// 房间销毁时清掉机器人出牌与表情排期，避免定时器空转/对已删房间出手
function stopBot(room) {
  if (room && room._botTimer) { clearTimeout(room._botTimer); room._botTimer = null; }
  if (room && room._emoteTimer) { clearTimeout(room._emoteTimer); room._emoteTimer = null; }
  if (room && room._autoStartTimer) { clearTimeout(room._autoStartTimer); room._autoStartTimer = null; }
}

// ===== 免房间号匹配（quickJoin「快速开始」/ quickPlay「开始游戏」共用）=====
// 两者只差一个 wantHost：为 true 时「自己新建的房」是自动开局房（坐满 2 人开第一局）。
// 坐进别人的等待房一律要房主点「开始游戏」。
async function handleQuickJoin(ws, data) {
  // ★ 进房前先退旧房：一个连接同时只占一个座位，换房时把旧房桌面积分按当前值写回/带走，
  //   再以最新账户积分进新房（否则会幽灵占座、且旧座位无法行动导致牌桌卡死）。
  await leaveRoomNow(ws, { notify: false });
  const seat = await seatFromAccount(ws);
  if (seat.error) { send(ws, { type: 'error', message: seat.error }); return; }
  // ★ 免房间号「快速开始」：自动匹配一个「等待中、未满」的公开房间直接进，
  //   没有可加入的房间时自动建房。玩家全程不需要输入房间号。
  //   匹配规则（2026-12-05 修正）：只匹配「还在等待开局（phase=waiting）」且未满员的房。
  //   为什么不匹配局中房：快速开始的语义是「马上开打」，而局中房进去只能旁观到本局结束，
  //   玩家会一直停在牌桌上看别人打，体感就是「快速开始进去后一直没开局」。
  //   所以：有等待中的房就坐进去（等房主点开始），没有就新建一间等待房等别人。
  //   多个候选时优先「人数最多」的等待房（更快凑齐），人数相同取最早创建的。
  //   wantHost：玩家在大厅主动点了「开始游戏」（见「准备开局」按钮）时为 true，
  //   表示他会立刻主动开局，因此自己新建的房间直接标记为「自动开局房」：坐满 2 人即开。
  // 登录用户：昵称/角色来自账号资料（注册时绑定）；游客：沿用客户端大厅选择
  const name = ((ws._account && ws._account.nickname) || (ws._account && ws._account.username) || data.name || '玩家').slice(0, 12);
  const role = (ws._account && ws._account.role) ? sanitizeRole(ws._account.role) : sanitizeRole(data.role);
  let target = null;
  let targetAlive = -1;
  for (const r of rooms.values()) {
    if (r.isSolo) continue;   // 单人房不对外开放（真人离开即作废）
    if (r.players.size >= MAX_PLAYERS) continue;
    if (r.game.phase !== 'waiting') continue;   // 只进「还没开局」的房，局中房进去只能一直旁观
    if (r.game.handNumber >= (r.game.cfg.maxRounds || 16)) continue;
    // ★ 只匹配「同类型」的房：点「开始游戏」的人进自动开局房（凑满 2 人即开），
    //   点「快速开始」的人进普通等待房（等房主点开始）。
    //   不隔离的话会出现两种困惑：① 快速开始建的房，别人点「开始游戏」进来后被自动开局；
    //   ② 点「开始游戏」的人坐进别人的普通等待房，结果一直不开局，看起来像卡死。
    if (!!r.autoStart !== !!data.wantHost) continue;
    const alive = r.game.players.filter((p) => !p.left).length;
    if (alive > targetAlive || (alive === targetAlive && target && r.createdAt < target.createdAt)) {
      target = r;
      targetAlive = alive;
    }
  }
  if (target) {
    // 坐进等待中的房间：等房主点「开始游戏」（或该房是自动开局房时坐满即开）
    const pid = genId();
    target.players.set(pid, { ws, name, role, graceTimer: null, turnTimer: null, left: false });
    ws._room = target;
    ws._pid = pid;
    target.game.addPlayer({ id: pid, name, role, chips: seat.chips, pet: seat.pet });
    registerSeat(ws, target, pid, seat);
    send(ws, { type: 'created', code: target.code, you: pid, phase: target.game.phase });
    broadcastRoom(target);
    broadcastGame(target);
    broadcast(target, { type: 'system', message: `${name} 加入了房间` });
    // ★ 自动开局房（由「准备开局」快速匹配创建）坐满 2 人即开：只由服务端定时器触发，
    //   房主再点一次「开始」会被 start 分支按自动开局房规则静默忽略，不会重复开局。
    if (target.autoStart) scheduleAutoStart(target);
  } else {
    // 没有可加入的房 → 自动建房（与 create 一致）
    const code = genCode();
    const config = sanitizeConfig(data.config || {});
    const game = new Game(config);
    const pid = genId();
    const player = { ws, name, role, graceTimer: null, turnTimer: null, left: false };
    const r = { code, game, players: new Map([[pid, player]]), hostId: pid, config,
      createdAt: Date.now(), autoStart: !!data.wantHost };
    rooms.set(code, r);
    ws._room = r;
    ws._pid = pid;
    game.addPlayer({ id: pid, name, role, chips: seat.chips, pet: seat.pet });
    registerSeat(ws, r, pid, seat);
    send(ws, { type: 'created', code, you: pid, phase: game.phase, autoStart: !!r.autoStart });
    broadcastRoom(r);
  }
}

async function handleMessage(ws, msg) {
  const room = ws._room;
  try {
    const data = JSON.parse(msg);
    // ★ 进房类消息前先认领自己的旧座位：对局中刷新页面（旧连接已被浏览器关掉、座位还在
    //   5 分钟宽限里）时，直接回到原牌桌，而不是被「该账户已在其他房间就坐」顶回来。
    if (data.type === 'create' || data.type === 'join'
        || data.type === 'quickJoin' || data.type === 'quickPlay') {
      const claim = claimOwnSeat(ws);
      if (claim === 'blocked') {
        send(ws, { type: 'error', message: '该账号正在进行另一局游戏，请先在那边离开房间' });
        return;
      }
      if (claim === 'claimed') return;
    }
    switch (data.type) {
      case 'auth': {
        // 前端登录后用 token 绑定账户；重连也会重新发。未登录则保持游客身份（兼容旧逻辑/测试）。
        const s = tokenAccount(data.token);
        if (!s) { send(ws, { type: 'authResult', ok: false, error: '登录已过期，请重新登录' }); break; }
        // 用库中最新资料刷新 session（昵称/角色可能已被更新），供进房时套用
        const acc = await db.getAccountById(s.accountId);
        if (acc) {
          const pf = db.publicProfile(acc);
          s.nickname = pf.nickname; s.role = pf.role;
        }
        ws._account = s;
        send(ws, { type: 'authResult', ok: true, username: s.username, accountId: s.accountId,
          nickname: s.nickname, role: s.role });
        break;
      }
      case 'create': {
        // ★ 进房前先退旧房：一个连接同时只占一个座位，换房时把旧房桌面积分按当前值写回/带走，
        //   再以最新账户积分进新房（否则会幽灵占座、且旧座位无法行动导致牌桌卡死）。
        await leaveRoomNow(ws, { notify: false });
        const seat = await seatFromAccount(ws);
        if (seat.error) { send(ws, { type: 'error', message: seat.error }); break; }
        const code = genCode();
        const config = sanitizeConfig(data.config || {});
        const game = new Game(config);
        const pid = genId();
        // 登录用户：昵称/角色来自账号资料（注册时绑定）；游客：沿用客户端大厅选择
        const name = ((ws._account && ws._account.nickname) || (ws._account && ws._account.username) || data.name || '玩家').slice(0, 12);
        const role = (ws._account && ws._account.role) ? sanitizeRole(ws._account.role) : sanitizeRole(data.role);
        const player = { ws, name, role, graceTimer: null, turnTimer: null, left: false };
        const r = { code, game, players: new Map([[pid, player]]), hostId: pid, config,
          createdAt: Date.now() };
        rooms.set(code, r);
        ws._room = r;
        ws._pid = pid;
        game.addPlayer({ id: pid, name, role, chips: seat.chips, pet: seat.pet });
        registerSeat(ws, r, pid, seat);
        send(ws, { type: 'created', code, you: pid, phase: game.phase });
        broadcastRoom(r);
        break;
      }
      case 'solo': {
        // ★ 单人模式：一人对战机器人庄家。玩家为房主，AI 为庄家（dealerLock），
        //   房间只有 2 席，无需等待他人，建房后立即开局并驱动 AI。
        //   沿用完全相同的 Game 规则与 3D 牌桌，仅把「庄家」换成本地算法机器人。
        //   登录用户同样使用账户昵称/角色/积分，局终写回账户（与多人房一致）。
        // ★ 进房前先退旧房：一个连接同时只占一个座位，换房时把旧房桌面积分按当前值写回/带走，
        //   再以最新账户积分进新房（否则会幽灵占座、且旧座位无法行动导致牌桌卡死）。
        await leaveRoomNow(ws, { notify: false });
        const seat = await seatFromAccount(ws);
        if (seat.error) { send(ws, { type: 'error', message: seat.error }); break; }
        const code = genCode();
        const config = sanitizeConfig(data.config || {});
        const game = new Game(config);
        const pid = genId();
        const name = ((ws._account && ws._account.nickname) || (ws._account && ws._account.username) || data.name || '玩家').slice(0, 12);
        const role = (ws._account && ws._account.role) ? sanitizeRole(ws._account.role) : sanitizeRole(data.role);
        const human = { ws, name, role, graceTimer: null, turnTimer: null, left: false };
        const botId = 'bot_' + genId();
        const botName = '机器人庄家';
        const botRole = (data.botRole === 'xiong' ? 'xiong' : 'dan');
        // AI 席位：ws=null 表示无真实连接；isBot 标记供前端展示「机器人」标识
        const botPlayer = { ws: null, name: botName, role: botRole, isBot: true,
          graceTimer: null, turnTimer: null, left: false };
        // ★ 难度按玩家账户积分自动匹配：0-200休闲 / 201-500进阶 / 501+大师。
        //   seat.chips 为登录用户的账户积分（进入房间前从库里读取）；游客无积分(null)，
        //   沿用客户端传入的难度作为兜底。积分匹配优先，客户端选择仅作游客时兜底。
        const autoDifficulty = SoloRules.difficultyForChips(seat.chips);
        const difficulty = autoDifficulty || sanitizeDifficulty(data.difficulty);
        const r = { code, game, players: new Map([[pid, human], [botId, botPlayer]]),
          hostId: pid, config, createdAt: Date.now(), isSolo: true, botId,
          botDifficulty: difficulty, botDifficultyByChips: !!autoDifficulty, botMemory: newBotMemory() };
        rooms.set(code, r);
        ws._room = r;
        ws._pid = pid;
        game.addPlayer({ id: pid, name, role, chips: seat.chips, pet: seat.pet });
        game.addPlayer({ id: botId, name: botName, role: botRole });
        registerSeat(ws, r, pid, seat);
        game.setDealerLock(botId); // 锁定 AI 为庄家，玩家为庄家下家（先行动）
        r.botMemory.hands++; // 首局计入画像样本
        send(ws, { type: 'created', code, you: pid, solo: true, difficulty,
          difficultyByChips: !!autoDifficulty });
        // 立即开局（无需房主再点「开始游戏」）
        const res = game.startRound();
        if (!res.ok) {
          send(ws, { type: 'error', message: res.error });
          break;
        }
        broadcastRoom(r);
        broadcastGame(r);
        // 若首回合就是 AI（庄家下家先行动通常是玩家，这里兜底）
        maybeScheduleBot(r);
        // 启动机器人表情流（按难度：休闲静默/进阶偶尔/大师不断）
        scheduleBotEmote(r);
        break;
      }
      case 'join': {
        // ★ 进房前先退旧房：一个连接同时只占一个座位，换房时把旧房桌面积分按当前值写回/带走，
        //   再以最新账户积分进新房（否则会幽灵占座、且旧座位无法行动导致牌桌卡死）。
        await leaveRoomNow(ws, { notify: false });
        const seat = await seatFromAccount(ws);
        if (seat.error) { send(ws, { type: 'error', message: seat.error }); break; }
        const r = rooms.get((data.code || '').toUpperCase());
        if (!r) {
          send(ws, { type: 'error', message: '房间不存在' });
          return;
        }
        // 单人房是「真人 + 机器人庄家」的专属对局：真人一离开整房即作废，
        // 因此不对外开放加入，否则外人会被这个规则连带踢出。
        if (r.isSolo) {
          send(ws, { type: 'error', message: '单人模式房间不支持加入，请进入多人房间' });
          return;
        }
        // ★ 2026-12-01「每局自由进出」：游戏中/局间都允许进人。
        //   局中加入者本局只旁观（见 Game.addPlayer 的 _spectating），下一局自动入座，
        //   不会打断当前牌局。只有打满 16 局的房间不再收人。
        const finished = r.game.handNumber >= (r.game.cfg.maxRounds || 16)
          && r.game.phase === 'showdown';
        if (finished) {
          send(ws, { type: 'error', message: '本房间 16 局已打完，请进入其他房间' });
          return;
        }
        if (r.players.size >= MAX_PLAYERS) {
          send(ws, { type: 'error', message: `房间已满（最多 ${MAX_PLAYERS} 人）` });
          return;
        }
        const pid = genId();
        // 登录用户：昵称/角色来自账号资料（注册时绑定）；游客：沿用客户端大厅选择
        const name = ((ws._account && ws._account.nickname) || (ws._account && ws._account.username) || data.name || '玩家').slice(0, 12);
        const role = (ws._account && ws._account.role) ? sanitizeRole(ws._account.role) : sanitizeRole(data.role);
        r.players.set(pid, { ws, name, role, graceTimer: null, turnTimer: null, left: false });
        ws._room = r;
        ws._pid = pid;
        r.game.addPlayer({ id: pid, name, role, chips: seat.chips, pet: seat.pet });
        registerSeat(ws, r, pid, seat);
        send(ws, { type: 'created', code: r.code, you: pid, phase: r.game.phase });
        broadcastRoom(r);
        broadcastGame(r);   // 新玩家立刻收到当前局面（局中=旁观、局间=结算画面）
        broadcast(r, { type: 'system', message: r.game.phase === 'playing'
          ? `${name} 加入了房间（本局旁观，下一局入座）` : `${name} 加入了房间` });
        break;
      }
      case 'quickPlay': {
        // ★ 大厅「开始游戏（快速匹配）」：与 quickJoin 完全同一套匹配，
        //   唯一区别是「自己新建的房」标记为自动开局房（坐满 2 人就开第一局），
        //   而「进别人的等待房」仍然必须由房主点开始 —— 不会有人一进来就自动开。
        //   复用 quickJoin 分支（房间号/座位/退旧房/满员规则完全一致），避免两套逻辑跑偏。
        data.wantHost = true;
        return handleQuickJoin(ws, data);
      }
      case 'quickJoin': {
        return handleQuickJoin(ws, data);
      }
      case 'rooms': {
        // ★ 大厅「进行中的对局」列表：返回所有公开房间（排除单人房），
        //   标注是否在对局中，供玩家直接挑选加入（局中加入＝本局旁观、下一局入座）。
        const list = [];
        for (const r of rooms.values()) {
          if (r.isSolo) continue;
          const alive = r.game.players.filter((p) => !p.left);
          const total = r.game.cfg.maxRounds || 16;
          const hand = r.game.handNumber || 0;
          list.push({
            code: r.code,
            players: alive.length,
            max: MAX_PLAYERS,
            phase: r.game.phase,                       // waiting / playing / showdown
            playing: r.game.phase === 'playing',
            hand, total,
            finished: hand >= total && r.game.phase === 'showdown',
            ante: r.config && r.config.ante,
            createdAt: r.createdAt,
            hostName: (r.players.get(r.hostId) || {}).name || '',
          });
        }
        // 排序：进行中优先 → 人多优先 → 新建优先
        list.sort((a, b) => (b.playing - a.playing) || (b.players - a.players) || (b.createdAt - a.createdAt));
        send(ws, { type: 'roomList', rooms: list, ts: Date.now() });
        break;
      }
      case 'resume': {
        // ★ 断线重连：用原 playerId 重新绑定到同一座位，保留欢乐分与手牌
        const r = rooms.get((data.code || '').toUpperCase());
        if (!r) {
          send(ws, { type: 'error', message: '房间已不存在，请重新创建或加入' });
          return;
        }
        if (!bindSeatToWs(ws, r, data.playerId)) {
          send(ws, { type: 'error', message: '重连失败：座位已失效，请重新加入' });
        }
        break;
      }
      case 'leave': {
        // 主动离开：立即移除，不走宽限期（与「进房前退旧房」共用同一套离场逻辑）
        await leaveRoomNow(ws);
        break;
      }
      case 'start': {
        if (!room) return;
        // ★ 自动开局房（大厅「开始游戏」快速匹配出来的房）：开局由服务端在坐满 2 人时完成。
        //   房主再点一次「开始游戏」（按钮双击/隔一拍再点）按幂等处理直接忽略，
        //   既不重复开局，也不弹「本局尚未结束」这种莫名报错。位置必须在房主校验之前：
        //   这类房间谁点都只影响自己，不存在越权开局的后果。
        if ((room.autoStart || room._autoStarted) && room.game.phase === 'playing') return;
        if (ws._pid !== room.hostId) {
          send(ws, { type: 'error', message: '只有房主能开始游戏' });
          return;
        }
        if (room.game.phase === 'playing') {
          send(ws, { type: 'error', message: '本局尚未结束' });
          return;
        }
        // 建房后 1.2s 内、且房间还不足 2 人时，直接提示「刚创建」而不是「至少需要 2 人」：
        // 这是「创建房间」的连点/触摸幽灵点击落到「开始游戏」上的典型时机（房里只有房主自己）。
        // 已经有 2 人时不拦截，避免影响正常快速开局。
        if (room.createdAt && Date.now() - room.createdAt < 1200
            && room.game.players.filter((p) => p.connected && !p.left).length < 2) {
          send(ws, { type: 'error', message: '房间刚创建，请等其他人加入后再开始' });
          return;
        }
        const res = room.game.startRound();
        if (!res.ok) {
          send(ws, { type: 'error', message: res.error });
          return;
        }
        if (room.isSolo && room.botMemory) room.botMemory.hands++; // 单人模式再来一局，画像样本 +1
        room.autoStart = false;   // 房主已手动开局：该房不再自动开局
        broadcastRoom(room);
        broadcastGame(room);
        break;
      }
      case 'ready': {
        // 打满 16 局后的「全员准备开新一轮」：真人逐个准备，全部到齐后自动重置局号并开局。
        if (!room) return;
        if (!isAwaitingReady(room)) {
          send(ws, { type: 'error', message: '当前不在准备阶段' });
          return;
        }
        const pid = ws._pid;
        if (pid === room.botId) return;
        if (!room.readySet) room.readySet = new Set();
        if (!room.readySet.has(pid)) {
          room.readySet.add(pid);
          const p = room.players.get(pid);
          broadcast(room, { type: 'system', message: `${p ? p.name : '玩家'} 已准备` });
        }
        // 全员到齐则自动开新一轮；否则仅广播准备进度
        if (!maybeStartAfterReady(room)) {
          broadcastRoom(room);
          broadcastGame(room);
        }
        break;
      }
      case 'look': {
        if (!room) return;
        const res = room.game.look(ws._pid);
        if (!res.ok) return send(ws, { type: 'error', message: res.error });
        noteOpponentAction(room, 'call'); // 看牌近似记为中性行动，计入画像样本
        broadcastGame(room);
        break;
      }
      case 'fold': {
        if (!room) return;
        const res = room.game.fold(ws._pid);
        if (!res.ok) return send(ws, { type: 'error', message: res.error });
        noteOpponentAction(room, 'fold');
        broadcastGame(room);
        broadcastRoom(room);
        break;
      }
      case 'call': {
        if (!room) return;
        const res = room.game.call(ws._pid);
        if (!res.ok) return send(ws, { type: 'error', message: res.error });
        noteOpponentAction(room, 'call');
        broadcastGame(room);
        broadcastRoom(room);
        break;
      }
      case 'raise': {
        if (!room) return;
        const res = room.game.raise(ws._pid, Number(data.amount) || 1);
        if (!res.ok) return send(ws, { type: 'error', message: res.error });
        noteOpponentAction(room, 'raise');
        broadcastGame(room);
        broadcastRoom(room);
        break;
      }
      case 'allin': {
        if (!room) return;
        const res = room.game.allin(ws._pid);
        if (!res.ok) return send(ws, { type: 'error', message: res.error });
        noteOpponentAction(room, 'raise'); // 全下视为激进加注
        broadcastGame(room);
        broadcastRoom(room);
        break;
      }
      case 'compare': {
        if (!room) return;
        const res = room.game.compare(ws._pid, data.targetId);
        if (!res.ok) return send(ws, { type: 'error', message: res.error });
        noteOpponentAction(room, 'compare');
        broadcastGame(room);
        broadcastRoom(room);
        break;
      }
      case 'chat': {
        if (!room) return;
        const text = String(data.text || '').slice(0, 200);
        if (!text.trim()) return;
        const name = room.players.get(ws._pid)?.name || '玩家';
        broadcast(room, { type: 'chat', name, text });
        break;
      }
      case 'whisper': {
        // 好友私聊（2026-12-06）：只发给目标好友的所有在线连接 + 回显给自己的连接。
        // 三重校验：必须登录 / 目标是好友 / 目标在线；再做 400ms 限流防刷屏。
        if (!ws._account) { send(ws, { type: 'whisperDenied', reason: 'no_login' }); break; }
        const to = String(data.to || '').trim().slice(0, 24);
        const text = String(data.text || '').slice(0, 200);
        if (!to || !text.trim()) break;
        // 好友私聊按「双向」判定：A 加了 B 或 B 加了 A，任一方都算好友、可互发。
        // 否则 A 加 B 后，B 回复 A 会因「B 没加 A」被拒，不符合「加好友就能聊」的直觉。
        let okFriend = await db.isFriend(ws._account.accountId, to);
        if (!okFriend) {
          const toAcc = await db.getAccountByUsername(to);
          if (toAcc) okFriend = await db.isFriend(toAcc.id, ws._account.username);
        }
        if (!okFriend) { send(ws, { type: 'whisperDenied', reason: 'not_friend' }); break; }
        const targets = findOnlineSockets(to);
        if (!targets.length) { send(ws, { type: 'whisperDenied', reason: 'offline' }); break; }
        const now = Date.now();
        if (ws._whisperAt && now - ws._whisperAt < 400) break;   // 限流：最多 2.5 条/秒
        ws._whisperAt = now;
        const msg = { type: 'whisper', from: ws._account.username,
          nickname: ws._account.nickname || ws._account.username, text, at: now };
        targets.forEach((t) => send(t, msg));                    // 对方（可能多端）
        send(ws, { ...msg, self: true });                        // 自己（回显，便于多端同步）
        break;
      }
      case 'emote': {
        // 动作/表情广播：让房间其他人看到我做动作。kind 白名单校验，防止注入。
        if (!room || !ws._pid) return;
        const kind = String(data.kind || '').slice(0, 32);
        if (!EMOTE_KINDS.has(kind)) return;
        // 广播给房间所有人（含发送者：发送者本地已播放，收到后重播一次无害且保证一致性）。
        broadcast(room, { type: 'emote', pid: ws._pid, kind: kind });
        break;
      }
      case 'petAction': {
        // 宠物动作广播：让房间里所有人看到我这只宠物做动作（2026-12-06）。
        // 只放行图鉴里的动作 id；玩家必须真的带了一只宠物上场，否则忽略。
        if (!room || !ws._pid) return;
        const g = room.game;
        const meP = g && g.players ? g.players.find((p) => p.id === ws._pid) : null;
        if (!meP || !meP.pet || !PETS.isValidPet(meP.pet)) {
          send(ws, { type: 'petDenied', reason: 'no_pet' });
          return;
        }
        const action = String(data.action || '').slice(0, 24);
        if (!PETS.isValidAction(action)) return;
        // 限流：按动作时长 + 120ms 缓冲，防止连点把全场动作刷成抽搐
        const def = PETS.getAction(action);
        const now = Date.now();
        const gap = Math.max(600, Number(def && def.dur || 1000)) + 120;
        if (ws._petAt && now - ws._petAt < gap) return;
        ws._petAt = now;
        broadcast(room, { type: 'petAction', pid: ws._pid, action: action, pet: meP.pet });
        break;
      }
      case 'phrase': {
        // 赌桌语音包广播：房间内全员同时听到，并在发送者头顶飘出台词。
        // id 走白名单（来自 public/phrases.js 的 50 条），不做任意字符串转发。
        if (!room || !ws._pid) return;
        const id = String(data.id || '').slice(0, 8);
        if (!PHRASE_IDS.has(id)) return;
        // 限流：语音包 2.5 秒内只能点一次，避免有人连环点把全场刷屏
        const now = Date.now();
        if (ws._phraseAt && now - ws._phraseAt < 2500) return;
        ws._phraseAt = now;
        broadcast(room, { type: 'phrase', pid: ws._pid, id: id });
        break;
      }
      case 'ping': {
        // 应用层心跳：回 pong，供客户端检测半开连接
        send(ws, { type: 'pong' });
        break;
      }
      default:
        break;
    }
  } catch (e) {
    send(ws, { type: 'error', message: '消息解析失败' });
  }
}

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (msg) => { handleMessage(ws, msg).catch((e) => { console.error('[ws] 消息处理异常:', e.message); try { send(ws, { type: 'error', message: '服务器处理失败' }); } catch (_) {} }); });
  ws.on('close', () => {
    const room = ws._room;
    if (!room) return;
    const pid = ws._pid;
    const player = room.players.get(pid);
    // ★ 玩家已主动离场 / 房间已清理 → 直接返回。
    //   这里必须是第一道闸：否则下面 player.graceTimer = ... 会抛 TypeError，
    //   直接把整个服务器进程带崩（这正是「玩着玩着就掉线」的元凶之一）。
    if (!player) return;
    // 主动离开，已在 leave 中处理
    if (player.left) return;
    // ★ 旧连接被关闭（重连时服务端会主动关闭旧 ws）：
    //   此时生效的连接已经是 player.ws，不能把刚重连上的玩家又标记成掉线
    if (player.ws !== ws) return;

    const name = player.name;

    // 单人模式：真人掉线即作废整个房间（没有其他人，bot 无人对战），停掉 AI 排期
    if (room.isSolo) {
      stopBot(room);
      rooms.delete(room.code);
      return;
    }

    // ★ 掉线不等于离场：保留座位与欢乐分，给玩家 RECONNECT_GRACE_MS 的重连窗口
    // 只有「主动离开」或「宽限期超时」才真正移除玩家
    room.game.removePlayer(pid); // 仅置 connected=false，保留座位

    // 若轮到该玩家行动，启动行动权超时计时器（到期自动弃牌，避免整桌卡死）
    if (room.game.phase === 'playing' && room.game.turnId === pid) {
      player.turnTimer = setTimeout(() => {
        if (!room.game.getPlayer(pid) || room.game.getPlayer(pid).connected) return;
        room.game.forceLeavePlayer(pid);
        broadcast(room, { type: 'system', message: `${name} 掉线超时，自动弃牌（丢）` });
        broadcastGame(room);
        broadcastRoom(room);
      }, TURN_TIMEOUT_MS);
    }

    // 宽限期结束仍未重连 → 真正离场
    player.graceTimer = setTimeout(async () => {
      const p = room.players.get(pid);
      if (!p || p.ws) return; // 已重连
      // 掉线超时真正离场：写回账户筹码并解除座位占用
      await releaseSeat(pid, room);
      room.players.delete(pid);
      if (room.readySet) room.readySet.delete(pid);
      room.game.forceLeavePlayer(pid);
      // 若房主离开，转移房主
      if (room.hostId === pid) {
        const next = room.players.keys().next();
        room.hostId = next.done ? null : next.value;
      }
      if (room.players.size === 0) {
        rooms.delete(room.code);
      } else {
        broadcast(room, { type: 'system', message: `${name} 掉线超时，已离开房间` });
        broadcastRoom(room);
        broadcastGame(room);
        maybeStartAfterReady(room);
      }
    }, RECONNECT_GRACE_MS);

    broadcastRoom(room);
    broadcast(room, { type: 'system', message: `${name} 掉线，${Math.round(RECONNECT_GRACE_MS / 60000)} 分钟内可自动重连` });
    broadcastGame(room);
  });
});

// 启动前初始化数据层（云端优先，未配置则本地 SQLite/JSON）
db.init().then((r) => {
  console.log(`[db] 存储后端: ${r.backend}`);
  cryptoMarket.start();
  // 钻石交易所：启动并每秒推进撮合时钟（连续竞价撮合 / 集合竞价 / 休盘日切）
  exchange.start();
  const exInfo = exchange.quote();
  console.log(`[exchange] 钻石交易所已启动（${exchangeEngine.BOT_COUNT} AI 散户，初始价 ${exInfo.prevClose}，第 ${exInfo.day} 天 ${exInfo.phaseLabel}）`);
  // 机器人以真实注册账户写入 db（role='bot' 隔离，不可登录、不进好友搜索）。
  // 后台延迟执行，先让 server.listen 完成、健康检查能响应；再分批写入避免阻塞事件循环。
  setTimeout(async () => {
    try {
      const bots = exchange.botAccounts().map((b) => ({ ...b, chips: exchangeEngine.BOT_INIT_CASH }));
      const r = await db.seedBotAccounts(bots);
      console.log(`[exchange] 机器人真实账户已同步到 db（新建 ${r.created}，已存在 ${r.skipped}）`);
    } catch (e) { console.error('[exchange] 机器人账户同步失败:', e.message); }
  }, 1500);
  const exTimer = setInterval(() => {
    try { exchange.step(Date.now()); } catch (e) { console.error('[exchange] 撮合异常:', e.message); }
    // 欢乐分直连：把成交导致的玩家欢乐分变动写回 db（失败会自动重试）
    flushExchangeChips();
  }, 1000);
  exTimer.unref && exTimer.unref();
  const fs0 = cryptoMarket.feedStatus();
  console.log(`[crypto] 行情引擎已启动（${cryptoMarket.SYMBOLS.length} 个标的，${cryptoMarket.TICK_MS / 1000}s/tick，行情源=${fs0.source}${fs0.forcedSim ? ' 强制模拟' : ''}）`);
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`炸金花服务器已启动: http://localhost:${PORT}`);
    console.log('局域网内其他玩家可通过 http://<你的IP>:${PORT} 加入');
  });
}).catch((e) => {
  console.error('[db] 初始化失败，服务未启动:', e.message);
  process.exit(1);
});
