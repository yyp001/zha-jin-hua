'use strict';
/**
 * 钻石交易所 · 服务端撮合引擎
 * ============================================================
 * 设计目标：单只钻石股（DIAMOND），完整参照 A 股交易规则，由全体玩家 +
 * 2000 个 AI 散户机器人的真实挂单共同撮合驱动股价。
 *
 * 规则（用户确认过的口径）：
 *   - 单只股票，价格由订单簿撮合驱动，无外部报价。
 *   - 涨跌停 ±20%：上/下限 = 前收盘价 ×(1±20%)，四舍五入到最小变动单位 0.01。
 *   - T+1：当日买入当日不可卖，次日（下一个交易日开盘）解冻。
 *   - 集合竞价（开盘 / 收盘各 1 分钟）：最大成交量原则，价格优先、时间优先；
 *     并列时先取「买卖未成交量最小」，再取「距前收盘价最近」。
 *     开盘集合竞价未成交申报保留进入连续竞价；收盘集合竞价未成交申报全部撤销。
 *   - 连续竞价（13 分钟）：参照 A 股 9:30~11:30 逐笔连续撮合，价格优先、时间优先，
 *     成交价取先挂单方的申报价格（不是集合竞价）。
 *   - 时间轴：开盘集合竞价 1 分钟 → 连续竞价 13 分钟 → 收盘集合竞价 1 分钟
 *             （合计「一天」15 分钟）→ 休盘 5 分钟 → 次日。完整周期 20 分钟。
 *
 * 工程约束：
 *   - 纯逻辑，不碰 db / 网络；时钟 now() 与随机 rng() 可注入，便于确定性单测。
 *   - 整份 state 可序列化到 data/exchange-state.json（旁挂文件，跨所有 db 后端一致），
 *     2000 个机器人状态随整份状态完整持久化。
 *   - 欢乐分直连（1 分 = 1 元）：账户欢乐分即交易资金，引擎内 cash+reservedCash
 *     对应玩家未投入股票的欢乐分；成交变动由 server 层对账写回 db，引擎只管内部账本。
 */
const fs = require('fs');
const path = require('path');
const strategies = require('./exchange-strategies');

// ---------- 常量 ----------
const SYMBOL = 'DIAMOND';
const NAME = '钻石股';
const TICK = 0.01;                       // 最小变动单位
const INIT_PRICE = 1.00;                 // 初始价（每股 1 元 = 1 欢乐分；机器人 200 分 ≈ 200 股）
const LIMIT_PCT = 0.20;                  // 涨跌停幅度
const BOT_COUNT = 2000;                  // AI 散户数量
const BOT_INIT_CASH = 200;               // 每个机器人 200 积分
const OPEN_CALL_MS = 60 * 1000;          // 开盘集合竞价 1 分钟（最大成交量定价，未成交单保留进连续竞价）
const CONTINUOUS_MS = 13 * 60 * 1000;    // 连续竞价 13 分钟（参照 A 股逐笔撮合，非集合竞价）
const CALL_MS = 60 * 1000;               // 收盘集合竞价 1 分钟（未成交单收盘全撤）
const BREAK_MS = 5 * 60 * 1000;          // 休盘 5 分钟
const DAY_MS = OPEN_CALL_MS + CONTINUOUS_MS + CALL_MS;  // 交易日 15 分钟
const CYCLE_MS = DAY_MS + BREAK_MS;      // 完整周期 20 分钟
const DECISION_MIN_MS = 18000;           // 机器人决策最小间隔
const DECISION_JITTER_MS = 26000;        // 机器人决策随机抖动（18~44 秒）
const MAX_ORDERS_PER_OWNER = 2;          // 每个账户最多活跃挂单
const MAX_BOOK = 20000;                  // 订单簿总量上限
const MAX_SERIES = 300;                  // 分时序列保留点数
const MAX_CANDLES = 120;                 // 日 K 保留根数
const MAX_TRADES = 500;                  // 成交明细保留条数
const PERSIST_MS = 5000;                 // 落盘节流
const WARMUP_POINTS = 80;                // 预热历史点数（让策略一开局就有指标）
const MAX_COMMENTS = 80;                 // 社区评论池上限（机器人追涨杀跌发言）
const COMMENT_INTERVAL_MS = 4000;        // 评论生成间隔（模拟时钟）
const DRAGON_TOP_N = 5;                  // 龙虎榜买入/卖出前 N 席位

const PHASE = { OPEN_CALL: 'open_call', CONTINUOUS: 'continuous', CALL: 'call', BREAK: 'break' };

// 机器人真实感姓名词库：组合生成 2000 个不重复的中文股民昵称（写入 db 账户表用）。
const NAME_A = ['股海', '涨停', '追涨', '抄底', '龙头', '价值', '趋势', '波段', '量化', '操盘',
  '财经', '韭菜', '牛股', '打板', '蛰伏', '顺势', '逆向', '稳健', '激进', '看盘'];
const NAME_B = ['老王', '飞哥', '财神', '小散', '老张', '作手', '游资', '达人', '阿明', '大侠',
  '掌柜', '道人', '小李', '老陈', '阿杰', '大哥', '阿芳', '师傅', '高手', '散户'];
// 追涨杀跌评论文案库：按看多/看空分类，机器人依据策略信号 + 涨跌方向发言。
const BULL_TEXT = [
  '放量突破，果断加仓！', '均线金叉，趋势来了，拿住', '主力资金净流入，坚定持股',
  '回调就是上车机会，满仓干', '突破前高，看到涨停板', '量价齐升，这波稳了',
  'MACD 红柱放大，继续看多', '站上所有均线，趋势多头发散', '龙虎榜资金进场，跟！',
  '缩量不跌，洗盘而已，加一笔',
];
const BEAR_TEXT = [
  '破位了，赶紧跑，别犹豫', '放量下跌，先撤为敬', 'MACD 死叉，清仓观望',
  '跌破支撑，果断止损', '主力出货，千万别接盘', '冲高回落，明显诱多',
  '跌停附近，躺平装死', '换手率飙升，游资在跑', '均线空头排列，反弹就减仓',
  '缩量阴跌，看不到底，空仓',
];

// ---------- 工具 ----------
function mulberry32(a) {
  let t = a >>> 0;
  return function () {
    t = (t + 0x6D2B79F5) >>> 0;
    let x = t;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
function roundPrice(p) {
  const n = Math.round((Number(p) || 0) / TICK) * TICK;
  return Math.round(n * 100) / 100;
}
function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }
function seedFrom(id) {
  let h = 2166136261;
  const s = String(id);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
// 生成第 i 个机器人的真实感昵称（确定性、不重复；i<400 无后缀，之后带序号）。
function botNickname(i) {
  const a = NAME_A[i % NAME_A.length];
  const b = NAME_B[Math.floor(i / NAME_A.length) % NAME_B.length];
  const seq = Math.floor(i / (NAME_A.length * NAME_B.length));
  return a + b + (seq > 0 ? String(seq + 1) : '');
}

// ---------- 账户账本 ----------
function makeAccount(id, type, name, opts) {
  opts = opts || {};
  return {
    id: String(id),
    type,                       // 'player' | 'bot'
    name: String(name || id),
    strategy: opts.strategy || null,
    params: opts.params || null,
    seed: opts.seed != null ? opts.seed : seedFrom(id),
    cash: Math.max(0, Number(opts.cash) || 0),
    reservedCash: 0,            // 买单冻结资金
    position: Math.max(0, Math.floor(Number(opts.position) || 0)),
    reservedQty: 0,             // 卖单冻结股数（仍计入 position）
    todayBought: 0,             // 当日买入（仅作展示/统计；解锁改由 buyLocks 时间戳判定）
    buyLocks: [],               // T+1 买入锁：[{ qty, unlockAt }]，unlockAt=成交时刻+CYCLE_MS
    avgCost: Number(opts.avgCost) || 0,
    realized: 0,
    dayBuy: 0,                  // 当日买入金额（龙虎榜统计）
    daySell: 0,                 // 当日卖出金额（龙虎榜统计）
    botIndex: opts.botIndex != null ? opts.botIndex : null,  // 机器人序号（用于真实昵称/ db 映射）
    dbUsername: opts.dbUsername || null,                     // 对应 db 账户表的真实注册用户名
    dbChips: null,                      // 玩家欢乐分对账基线（整数）；机器人为 null 不参与
    aggr: opts.aggr != null ? opts.aggr : 0.5,  // 机器人挂单激进度 0~1（1=吃单，0=被动挂单）
    nextDecisionAt: opts.nextDecisionAt || 0,
  };
}
// T+1 锁定量：遍历买入锁，统计 unlockAt 尚未到达（>t）的股份。
// 由绝对时间戳判定，不依赖 step 定时器是否推进到日切，服务重启也能按真实时间解锁。
function lockedQty(a, t) {
  if (!a.buyLocks || !a.buyLocks.length) return 0;
  let q = 0;
  for (const l of a.buyLocks) if (l.unlockAt > t) q += l.qty;
  return q;
}
// 可卖股数：持仓 - 未到解锁时刻的买入 - 已冻结挂卖
// 兼容旧账户：无 buyLocks 时回退到 todayBought（迁移逻辑会在 loadState 里补齐 buyLocks）。
function sellable(a, t) {
  if (t == null) t = Date.now();
  const locked = a.buyLocks ? lockedQty(a, t) : (a.todayBought || 0);
  return Math.max(0, a.position - locked - (a.reservedQty || 0));
}
// 总资产：现金 + 冻结资金 + 全部持仓市值（reservedQty 仍在 position 内，不重复计）
function totalAsset(a, last) {
  return a.cash + a.reservedCash + a.position * last;
}

// ---------- 引擎 ----------
function createExchangeEngine(options) {
  options = options || {};
  const DATA_DIR = options.dataDir
    ? path.resolve(options.dataDir)
    : (process.env.ZJH_EXCHANGE_DIR ? path.resolve(process.env.ZJH_EXCHANGE_DIR) : path.join(__dirname, 'data'));
  const STATE_FILE = path.join(DATA_DIR, 'exchange-state.json');
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const rng = typeof options.rng === 'function' ? options.rng : Math.random;
  const AUTO_PERSIST = options.autoPersist !== false;
  // 可用 options 覆盖的市场行为参数（便于调优与确定性测试）
  // 默认值经多种子扫描调优：日内价格温和震荡（振幅约 3%），不单边封板、成交活跃。
  const TARGET_BASE = Number(options.targetBase) || 0.5;          // 目标仓位基准
  const INIT_HOLD_RATIO = options.initHoldRatio != null ? options.initHoldRatio : 0.85; // 初始持筹机器人比例
  const COST_DEV_W = options.costDevWeight != null ? options.costDevWeight : 6;       // 获利了结权重

  let state = null;
  let lastSaveAt = 0;
  // 欢乐分直连：发生成交的玩家账户记为「脏」，由 server 循环把其未投入股票的
  // 欢乐分（可用现金 + 买单冻结）写回 db。非持久化，重启后随新成交重新累积。
  const dirtyPlayerIds = new Set();
  let orderSeq = 1;

  // ---- 初始化 ----
  function warmupSeries(r) {
    const out = [];
    let p = INIT_PRICE;
    const t0 = now() - WARMUP_POINTS * 1000;
    for (let i = 0; i < WARMUP_POINTS; i++) {
      // 围绕中枢均值回归的震荡，不制造单边上涨偏差（否则趋势策略开局全体看多）
      const pull = (INIT_PRICE - p) * 0.15;
      p = roundPrice(clamp(p + pull + p * (r() - 0.5) * 0.016, INIT_PRICE * 0.88, INIT_PRICE * 1.12));
      const h = roundPrice(p * (1 + r() * 0.004));
      const l = roundPrice(p * (1 - r() * 0.004));
      out.push({ t: t0 + i * 1000, p, h, l, v: Math.floor(r() * 400) + 20 });
    }
    return out;
  }

  function freshState() {
    const t0 = now();
    const s = {
      version: 1,
      symbol: SYMBOL, name: NAME, tick: TICK,
      initPrice: INIT_PRICE, limitPct: LIMIT_PCT,
      lastPrice: INIT_PRICE,
      prevClose: INIT_PRICE,
      open: INIT_PRICE, high: INIT_PRICE, low: INIT_PRICE,
      day: 1,
      phase: PHASE.OPEN_CALL,
      phaseEndAt: t0 + OPEN_CALL_MS,
      cycleStartAt: t0,
      dayVolumeStart: 0,
      series: warmupSeries(rng),
      candles: [],
      buys: [], sells: [],
      trades: [],
      accounts: {},
      playerIds: [], botIds: [],
      stats: { totalVolume: 0, totalTurnover: 0, tradeCount: 0 },
      openResult: null,
      callResult: null,
      pendingClose: null,
      comments: [],          // 机器人社区评论池（追涨杀跌）
      nextCommentAt: t0 + COMMENT_INTERVAL_MS,
      dragonTiger: null,     // 每日龙虎榜（收盘生成）
    };

    const keys = strategies.keys();
    const seedBase = seedFrom('exchange-bots');
    for (let i = 0; i < BOT_COUNT; i++) {
      const id = 'bot-' + i;
      const r = mulberry32(seedBase ^ ((i * 2654435761) >>> 0));
      const strategy = keys[Math.floor(r() * keys.length)];
      const params = strategies.defaultParams(strategy, i + 1);
      // 按「资产比例」建仓（与股价解耦），保证开市有均衡的买卖双方。
      // 注意：旧实现用固定 1~14 股，在 10 元价位约占机器人总资产 5%~70%，
      // 但股价改为 1 元后 14 股仅值 14 元（占 200 元资产 7%），导致几乎全员
      // curPos 远低于 targetPos → 只有买单、无卖盘、零成交。改为按资产比例建仓，
      // 初始仓位落在 25%~75%，任何价位下买卖力量都天然均衡。
      const wantPos = r() < INIT_HOLD_RATIO
        ? Math.max(1, Math.floor((0.25 + r() * 0.5) * BOT_INIT_CASH / INIT_PRICE))
        : 0;
      const cost = wantPos * INIT_PRICE;
      // 真实注册账户：机器人拥有真实感昵称，并映射到 db 账户表的唯一用户名（bot_序号）。
      const nickname = botNickname(i);
      const dbUsername = 'bot_' + String(i + 1).padStart(4, '0') + '_' + nickname;
      const a = makeAccount(id, 'bot', nickname, {
        strategy, params, seed: i + 1,
        cash: roundPrice(BOT_INIT_CASH - cost),
        position: wantPos,
        avgCost: wantPos ? INIT_PRICE : 0,
        aggr: r(),                          // 激进/被动风格混合，避免全体净买导致封板锁死
        nextDecisionAt: t0 + Math.floor(r() * DECISION_JITTER_MS),
        botIndex: i, dbUsername,
      });
      s.accounts[id] = a;
      s.botIds.push(id);
    }
    return s;
  }

  function loadState() {
    try {
      if (!fs.existsSync(STATE_FILE)) return null;
      const o = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      if (!o || o.version !== 1 || !o.accounts) return null;
      // 一次性迁移：新版本新增的顶层字段在旧持久化文件里不存在，读取时补默认值，
      // 否则 quote()/step() 直接对 undefined 调 .slice()/.push() 会让服务启动即崩。
      if (!Array.isArray(o.comments)) o.comments = [];
      if (!Number.isFinite(o.nextCommentAt)) o.nextCommentAt = now() + COMMENT_INTERVAL_MS;
      if (o.dragonTiger === undefined) o.dragonTiger = null;
      // 一次性迁移：旧账户只有 todayBought、无 buyLocks。转成从加载时刻起算一个周期的锁，
      // 避免升级后旧账户可用量计算回到退化的日切逻辑；新账户本身带 buyLocks:[]。
      for (const id of Object.keys(o.accounts)) {
        const a = o.accounts[id];
        if (a && !Array.isArray(a.buyLocks)) {
          a.buyLocks = a.todayBought > 0 ? [{ qty: a.todayBought, unlockAt: now() + CYCLE_MS }] : [];
        }
      }
      return o;
    } catch (e) { return null; }
  }

  function save() {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = STATE_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(state));
      fs.renameSync(tmp, STATE_FILE);
      lastSaveAt = now();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  function ensureState() {
    if (!state) state = loadState() || freshState();
    let max = 0;
    for (const o of state.buys.concat(state.sells)) {
      const n = Number(String(o.id).replace(/^o/, ''));
      if (n > max) max = n;
    }
    orderSeq = Math.max(orderSeq, max + 1);
    return state;
  }

  // ---- 行情辅助 ----
  function limits() {
    return {
      up: roundPrice(state.prevClose * (1 + LIMIT_PCT)),
      down: roundPrice(state.prevClose * (1 - LIMIT_PCT)),
    };
  }
  function ctxBase() {
    const ser = state.series;
    const closes = ser.map((p) => p.p);
    const highs = ser.map((p) => (p.h != null ? p.h : p.p));
    const lows = ser.map((p) => (p.l != null ? p.l : p.p));
    const vols = ser.map((p) => p.v || 0);
    const base = strategies.indicators(closes, highs, lows, vols);
    const lim = limits();
    base.limitUp = lim.up;
    base.limitDown = lim.down;
    base.price = state.lastPrice;
    return base;
  }

  // ---- 撮合：连续竞价 / 集合竞价共用 ----
  // 结算一笔成交。buyOrder/sellOrder 为限价单对象，price 为成交价，qty 为成交量。
  function execTrade(buyOrder, sellOrder, price, qty) {
    const b = state.accounts[buyOrder.owner];
    const s = state.accounts[sellOrder.owner];
    if (!b || !s || qty <= 0) return false;
    const frozen = roundPrice(buyOrder.price * qty);   // 该买单本次冻结的资金
    const paid = roundPrice(price * qty);              // 实际成交额
    const refund = roundPrice(Math.max(0, frozen - paid)); // 限价 > 成交价时退还
    if (b.reservedCash + 1e-6 < frozen) return false;
    // 卖单在挂单时已把 qty 计入 reservedQty，撮合时校验「冻结量是否还在」，
    // 不能再用 sellable()（它已扣除冻结，会二次扣减导致永成交不了）。
    if (s.reservedQty + 1e-6 < qty) return false;
    // 买方
    b.reservedCash = roundPrice(Math.max(0, b.reservedCash - frozen));
    b.cash = roundPrice(b.cash + refund);
    const oldPos = b.position;
    b.position = oldPos + qty;
    b.todayBought += qty;
    // T+1 时间锁：本笔买入的股份在成交时刻 + 一个完整周期（20 分钟）后才可卖。
    // 用绝对时钟打戳，与日切/step 定时器解耦；到点即解锁，无需等待 openNewDay。
    if (!b.buyLocks) b.buyLocks = [];
    b.buyLocks = b.buyLocks.filter((l) => l.unlockAt > now()); // 顺手清理已解锁记录，避免长期累积
    b.buyLocks.push({ qty, unlockAt: now() + CYCLE_MS });
    b.avgCost = b.position > 0
      ? roundPrice((b.avgCost * oldPos + paid) / b.position)
      : 0;
    // 卖方
    s.reservedQty -= qty;
    s.position -= qty;
    if (s.buyLocks && s.buyLocks.length) {
      s.buyLocks = s.buyLocks.filter((l) => l.unlockAt > now()); // 卖出后同步清理已解锁记录
    }
    s.cash = roundPrice(s.cash + paid);
    s.realized = roundPrice(s.realized + (price - (s.avgCost || price)) * qty);
    // 龙虎榜：累计当日买入额（买方）与卖出额（卖方）
    b.dayBuy = roundPrice((b.dayBuy || 0) + paid);
    s.daySell = roundPrice((s.daySell || 0) + paid);
    // 行情
    state.lastPrice = roundPrice(price);
    if (price > state.high) state.high = roundPrice(price);
    if (price < state.low) state.low = roundPrice(price);
    state.stats.totalVolume += qty;
    state.stats.totalTurnover = roundPrice(state.stats.totalTurnover + paid);
    state.stats.tradeCount++;
    // 主动方：连续竞价成交价取先挂单方价格，故 price===卖价 记为主动买(B)，否则主动卖(S)。
    // 集合竞价（开盘 / 收盘）统一记为集合竞价(—)，不做主动方区分。
    const isAuction = state.phase === PHASE.CALL || state.phase === PHASE.OPEN_CALL;
    const side = isAuction ? '-'
      : (Math.abs(price - sellOrder.price) < 1e-6) ? 'B' : 'S';
    state.trades.push({
      t: now(), price: roundPrice(price), qty, side,
      buyer: b.id, seller: s.id, phase: state.phase,
    });
    if (state.trades.length > MAX_TRADES) state.trades.splice(0, state.trades.length - MAX_TRADES);
    // 欢乐分直连：成交改变了玩家的可用现金，标记待对账写回 db（机器人不写 db）。
    if (b.type === 'player') dirtyPlayerIds.add(b.id);
    if (s.type === 'player') dirtyPlayerIds.add(s.id);
    return true;
  }

  function releaseOrder(o) {
    const a = state.accounts[o.owner];
    if (!a) return;
    const rem = o.qty - o.filled;
    if (o.side === 'buy') {
      // 撤单/收盘失效：把未成交部分冻结的资金退还到可用现金，否则玩家的钱会凭空消失。
      const refund = roundPrice(o.price * rem);
      a.reservedCash = roundPrice(Math.max(0, a.reservedCash - refund));
      a.cash = roundPrice(a.cash + refund);
    } else {
      a.reservedQty = Math.max(0, a.reservedQty - rem);
    }
    o.filled = o.qty; // 标记结束
  }

  // 时间优先比较器：优先用申报序号 seq，兼容旧状态（无 seq 时退回 ts）
  function timeOrder(a, b) {
    const as = a.seq != null ? a.seq : a.ts;
    const bs = b.seq != null ? b.seq : b.ts;
    return as - bs;
  }
  function matchContinuous() {
    state.buys.sort((a, b) => (b.price - a.price) || timeOrder(a, b));
    state.sells.sort((a, b) => (a.price - b.price) || timeOrder(a, b));
    let guard = 0;
    while (state.buys.length && state.sells.length && guard++ < MAX_BOOK) {
      const b = state.buys[0];
      const s = state.sells[0];
      if (b.price < s.price) break;
      if ((b.qty - b.filled) <= 0) { state.buys.shift(); continue; }
      if ((s.qty - s.filled) <= 0) { state.sells.shift(); continue; }
      // 成交价取先挂单方的申报价格（价格优先、时间优先）
      // 用严格的 seq（申报序号）判先后，避免同一毫秒 ts 相同导致误判。
      const bSeq = b.seq != null ? b.seq : b.ts;
      const sSeq = s.seq != null ? s.seq : s.ts;
      const price = bSeq < sSeq ? b.price : s.price;
      const qty = Math.min(b.qty - b.filled, s.qty - s.filled);
      const ok = execTrade(b, s, price, qty);
      if (!ok) { // 任一方账本不满足，撤掉问题单
        const bb = state.accounts[b.owner];
        const ss = state.accounts[s.owner];
        if (!bb || bb.reservedCash + 1e-6 < b.price * (b.qty - b.filled)) { releaseOrder(b); state.buys.shift(); }
        else if (!ss || ss.reservedQty + 1e-6 < (s.qty - s.filled)) { releaseOrder(s); state.sells.shift(); }
        else { state.buys.shift(); state.sells.shift(); }
        continue;
      }
      b.filled += qty;
      s.filled += qty;
      if (b.filled >= b.qty) state.buys.shift();
      if (s.filled >= s.qty) state.sells.shift();
    }
  }

  /**
   * 集合竞价（开盘 / 收盘共用）：最大成交量原则定价，价格优先、时间优先。
   * @param {boolean} keepRemainder  true=开盘（未成交申报保留进入连续竞价）
   *                                 false=收盘（未成交申报全部撤销并释放冻结）
   */
  function runAuction(keepRemainder) {
    const buys = state.buys.filter((o) => o.qty - o.filled > 0);
    const sells = state.sells.filter((o) => o.qty - o.filled > 0);
    const lim = limits();
    buys.forEach((o) => { o.price = clamp(o.price, lim.down, lim.up); });
    sells.forEach((o) => { o.price = clamp(o.price, lim.down, lim.up); });
    // 候选价格 = 所有有效申报价（去重）
    const candidates = Array.from(new Set(
      buys.concat(sells).map((o) => roundPrice(o.price))
    )).sort((a, b) => a - b);
    let best = null;
    for (const p of candidates) {
      const bv = buys.reduce((sum, o) => sum + (o.price >= p ? (o.qty - o.filled) : 0), 0);
      const sv = sells.reduce((sum, o) => sum + (o.price <= p ? (o.qty - o.filled) : 0), 0);
      const matched = Math.min(bv, sv);
      const unmatched = Math.abs(bv - sv);
      const dist = Math.abs(p - state.prevClose);
      if (!best ||
          matched > best.matched ||
          (matched === best.matched && unmatched < best.unmatched) ||
          (matched === best.matched && unmatched === best.unmatched && dist < best.dist) ||
          (matched === best.matched && unmatched === best.unmatched && dist === best.dist && p < best.price)) {
        best = { price: p, matched, unmatched, dist };
      }
    }
    let auctionPrice = state.lastPrice;
    if (best && best.matched > 0) {
      auctionPrice = roundPrice(best.price);
      // 可参与成交：买单 price>=P，卖单 price<=P；按时间优先逐笔配对
      const bl = buys.filter((o) => o.price >= auctionPrice).sort(timeOrder);
      const sl = sells.filter((o) => o.price <= auctionPrice).sort(timeOrder);
      let i = 0, j = 0;
      while (i < bl.length && j < sl.length) {
        const b = bl[i], s = sl[j];
        const qty = Math.min(b.qty - b.filled, s.qty - s.filled);
        if (qty <= 0) { if (b.qty - b.filled <= 0) i++; else j++; continue; }
        execTrade(b, s, auctionPrice, qty);
        b.filled += qty; s.filled += qty;
        if (b.filled >= b.qty) i++;
        if (s.filled >= s.qty) j++;
      }
    }
    if (keepRemainder) {
      // 开盘集合竞价：成交后保留未成交申报，进入随后的连续竞价继续撮合。
      // 已完全成交的单据清理掉，避免残留影响 orderBook 与时间优先排序。
      state.buys = state.buys.filter((o) => o.qty - o.filled > 0);
      state.sells = state.sells.filter((o) => o.qty - o.filled > 0);
    } else {
      // 收盘集合竞价：价格确定后撤销全部未成交申报并释放冻结
      for (const o of state.buys.concat(state.sells)) if (o.qty - o.filled > 0) releaseOrder(o);
      state.buys = [];
      state.sells = [];
    }
    return { price: roundPrice(auctionPrice), matched: best ? best.matched : 0, candidates: candidates.length, at: now() };
  }
  function runOpenAuction() { return runAuction(true); }
  function runCallAuction() { return runAuction(false); }

  // ---- 阶段推进 ----
  function closeCurrentDay(callResult) {
    // 生成当日日 K
    const close = roundPrice(callResult && callResult.matched > 0 ? callResult.price : state.lastPrice);
    state.candles.push({
      d: state.day,
      o: state.open,
      h: roundPrice(Math.max(state.high, close)),
      l: roundPrice(Math.min(state.low, close)),
      c: close,
      v: state.stats.totalVolume - state.dayVolumeStart,
    });
    if (state.candles.length > MAX_CANDLES) state.candles.splice(0, state.candles.length - MAX_CANDLES);
    state.pendingClose = close;
    // 收盘生成当日龙虎榜：按买入额 / 卖出额分别取前 5 席位（玩家与机器人同池）
    const all = state.playerIds.concat(state.botIds)
      .map((id) => state.accounts[id]).filter(Boolean);
    const toSeat = (a, amount) => ({
      id: a.id, name: a.name, type: a.type, strategy: a.strategy || null,
      amount: roundPrice(amount),
    });
    const buyTop = all.filter((a) => (a.dayBuy || 0) > 0)
      .sort((x, y) => y.dayBuy - x.dayBuy).slice(0, DRAGON_TOP_N)
      .map((a) => toSeat(a, a.dayBuy));
    const sellTop = all.filter((a) => (a.daySell || 0) > 0)
      .sort((x, y) => y.daySell - x.daySell).slice(0, DRAGON_TOP_N)
      .map((a) => toSeat(a, a.daySell));
    state.dragonTiger = { day: state.day, buyTop, sellTop, close, at: now() };
  }

  function openNewDay() {
    state.day += 1;
    const close = state.pendingClose != null ? state.pendingClose : state.lastPrice;
    state.prevClose = roundPrice(close);
    state.lastPrice = state.prevClose;
    state.open = state.prevClose;
    state.high = state.prevClose;
    state.low = state.prevClose;
    state.dayVolumeStart = state.stats.totalVolume;
    // T+1 解冻 + 龙虎榜当日买卖额清零
    for (const id of state.playerIds.concat(state.botIds)) {
      const a = state.accounts[id];
      if (a) { a.todayBought = 0; a.dayBuy = 0; a.daySell = 0; }
    }
    state.pendingClose = null;
  }

  function advancePhase() {
    if (state.phase === PHASE.OPEN_CALL) {
      // 开盘集合竞价结束：最大成交量定价出开盘价，未成交单保留进连续竞价
      const r = runOpenAuction();
      state.openResult = r;
      state.open = r.price;              // 开盘价 = 集合竞价定价
      state.lastPrice = r.price;
      state.phase = PHASE.CONTINUOUS;
      state.phaseEndAt = state.phaseEndAt + CONTINUOUS_MS;
    } else if (state.phase === PHASE.CONTINUOUS) {
      state.phase = PHASE.CALL;
      state.phaseEndAt = state.phaseEndAt + CALL_MS;
    } else if (state.phase === PHASE.CALL) {
      const r = runCallAuction();
      state.callResult = r;
      closeCurrentDay(r);
      state.phase = PHASE.BREAK;
      state.phaseEndAt = state.phaseEndAt + BREAK_MS;
    } else { // BREAK 结束 → 新一天，先做开盘集合竞价
      openNewDay();
      state.phase = PHASE.OPEN_CALL;
      state.phaseEndAt = state.phaseEndAt + OPEN_CALL_MS;
    }
  }

  // ---- 机器人决策 ----
  function placeOrder(owner, side, price, qty, reason) {
    const a = state.accounts[owner];
    if (!a || !Number.isFinite(price) || !Number.isFinite(qty) || qty < 1) return false;
    const lim = limits();
    price = roundPrice(clamp(price, lim.down, lim.up));
    qty = Math.floor(qty);
    const book = side === 'buy' ? state.buys : state.sells;
    // 每账户活跃挂单上限：撤掉最旧的
    const own = book.filter((o) => o.owner === owner && o.qty - o.filled > 0);
    while (own.length >= MAX_ORDERS_PER_OWNER) {
      const old = own.shift();
      releaseOrder(old);
    }
    if (side === 'buy') {
      const need = roundPrice(price * qty);
      if (a.cash + 1e-6 < need) return false;
      a.cash = roundPrice(Math.max(0, a.cash - need));
      a.reservedCash = roundPrice(a.reservedCash + need);
    } else {
      if (sellable(a, now()) < qty) return false;
      a.reservedQty += qty;
    }
    const seq = orderSeq++;
    book.push({
      id: 'o' + seq, seq, owner, side, price, qty, filled: 0,
      ts: now(), reason: reason || 'bot',
    });
    return true;
  }

  function botDecide(t) {
    const base = ctxBase();
    const lim = limits();
    for (const id of state.botIds) {
      const a = state.accounts[id];
      if (!a || a.nextDecisionAt > t) continue;
      a.nextDecisionAt = t + DECISION_MIN_MS + Math.floor(rng() * DECISION_JITTER_MS);
      const r = mulberry32((a.seed || seedFrom(id)) ^ (state.day * 7919) ^ (Math.floor(t / 1000) * 104729));
      // 注入账户专属字段（浅拷贝，避免污染共享 ctx）
      const ctx = Object.assign({}, base, {
        position: a.position, cash: a.cash, day: state.day,
        limitUp: lim.up, limitDown: lim.down, price: state.lastPrice,
      });
      let sig = 0;
      try { sig = strategies.signal(a.strategy, ctx, a.params); } catch (e) { sig = 0; }
      if (!Number.isFinite(sig)) continue;

      // ---- 目标仓位再平衡 ----
      // 机器人按信号设定「目标持仓比例」，仓位到位就停手，不会无条件追买。
      // 这样买卖力量天然均衡，避免 T+1 下全员买入→当日锁定→卖压枯竭→单边封板。
      const myAsset = totalAsset(a, state.lastPrice);
      if (myAsset <= 0) continue;
      const curPos = (a.position * state.lastPrice) / myAsset;
      // 价格高于自己成本 → 获利了结意愿（降低目标仓位）；低于成本 → 补仓意愿
      const costDev = a.avgCost > 0
        ? clamp((state.lastPrice - a.avgCost) / a.avgCost, -0.25, 0.25)
        : 0;
      const targetPos = clamp(TARGET_BASE + sig * 0.45 - costDev * COST_DEV_W, 0.05, 0.95);
      const gap = targetPos - curPos;
      const conf = Math.min(1, Math.abs(sig));
      if (Math.abs(gap) < 0.06) continue;   // 再平衡死区，避免过度交易

      // 激进度 aggr：1=贴近/穿越对手价吃单，0=挂在现价内侧等待被动成交。
      // 混合两种风格，买卖盘都能在现价两侧提供流动性。
      const aggr = a.aggr != null ? a.aggr : 0.5;
      if (gap > 0) {
        // 需要加仓（买入）
        let price;
        if (a.strategy === 'limit_up_chase') price = lim.up;
        else {
          const off = (aggr - 0.35) * 0.012 * Math.max(0.3, conf);
          price = roundPrice(state.lastPrice * (1 + off + (r() - 0.5) * 0.002));
        }
        price = clamp(price, lim.down, lim.up);
        const spend = Math.min(a.cash, myAsset * gap * 0.6);
        const qty = Math.floor(spend / Math.max(price, TICK));
        if (qty >= 1) placeOrder(id, 'buy', price, qty, a.strategy);
      } else {
        // 需要减仓（卖出）
        const off = (0.35 - aggr) * 0.012 * Math.max(0.3, conf);
        let price = roundPrice(state.lastPrice * (1 + off + (r() - 0.5) * 0.002));
        price = clamp(price, lim.down, lim.up);
        const qty = Math.floor(Math.min(sellable(a, t), myAsset * (-gap) * 0.6 / Math.max(price, TICK)));
        if (qty >= 1) placeOrder(id, 'sell', price, qty, a.strategy);
      }
    }
  }

  // 机器人评论：模拟真实股民「追涨杀跌」——依据当前涨跌方向 + 自身策略信号，
  // 随机挑选若干机器人发言，写入评论池供社区 Tab 与弹幕滚动展示。
  function genComments(t) {
    if (!state.botIds.length || t < (state.nextCommentAt || 0)) return;
    state.nextCommentAt = t + COMMENT_INTERVAL_MS;
    const base = ctxBase();
    const lim = limits();
    const ctx = Object.assign({}, base, {
      price: state.lastPrice, limitUp: lim.up, limitDown: lim.down,
    });
    const chg = state.lastPrice - state.prevClose;
    // 每次生成 2~4 条，避免刷屏；用确定性随机便于复现
    const cr = mulberry32(seedFrom('comments') ^ (Math.floor(t / 1000) * 7919) ^ state.day);
    const n = 2 + Math.floor(cr() * 3);
    for (let k = 0; k < n; k++) {
      const id = state.botIds[Math.floor(cr() * state.botIds.length)];
      const a = state.accounts[id];
      if (!a) continue;
      let sig = 0;
      try {
        const botCtx = Object.assign({}, ctx, {
          position: a.position, cash: a.cash, day: state.day,
          limitUp: lim.up, limitDown: lim.down, price: state.lastPrice,
        });
        sig = strategies.signal(a.strategy, botCtx, a.params);
      } catch (e) { sig = 0; }
      // 追涨杀跌倾向：涨跌方向权重 + 策略信号权重，涨时偏多、跌时偏空
      const bias = (chg >= 0 ? 0.5 : -0.5) + (Number.isFinite(sig) ? sig : 0) * 0.5;
      const bull = bias >= 0;
      const pool = bull ? BULL_TEXT : BEAR_TEXT;
      const text = pool[Math.floor(cr() * pool.length)];
      state.comments.push({
        t: now(), botId: id, name: a.name, strategy: a.strategy,
        bull, text, price: state.lastPrice,
      });
    }
    if (state.comments.length > MAX_COMMENTS) {
      state.comments.splice(0, state.comments.length - MAX_COMMENTS);
    }
  }

  function recordSeries(t) {
    const last = state.series[state.series.length - 1];
    if (last && t - last.t < 1000) return;
    const since = last ? last.t : t - 1000;
    let hi = state.lastPrice, lo = state.lastPrice, vol = 0;
    for (let i = state.trades.length - 1; i >= 0; i--) {
      const tr = state.trades[i];
      if (tr.t < since) break;
      if (tr.price > hi) hi = tr.price;
      if (tr.price < lo) lo = tr.price;
      vol += tr.qty;
    }
    state.series.push({ t, p: state.lastPrice, h: hi, l: lo, v: vol });
    if (state.series.length > MAX_SERIES) state.series.splice(0, state.series.length - MAX_SERIES);
  }

  // ---- 主循环 ----
  function step(t) {
    ensureState();
    if (!Number.isFinite(t)) t = now();
    let guard = 0;
    while (t >= state.phaseEndAt && guard++ < 8) advancePhase();
    if (guard >= 8) state.phaseEndAt = t + CONTINUOUS_MS; // 避免长时间挂机后死循环
    if (state.phase === PHASE.OPEN_CALL) {
      botDecide(t);   // 开盘集合竞价：只收集申报，不撮合
    } else if (state.phase === PHASE.CONTINUOUS) {
      botDecide(t);
      matchContinuous();
    } else if (state.phase === PHASE.CALL) {
      botDecide(t);   // 收盘集合竞价：只收集申报，不撮合
    }
    if (state.lastPrice !== state.prevClose || state.phase !== PHASE.BREAK) genComments(t);
    recordSeries(t);
    if (AUTO_PERSIST && t - lastSaveAt >= PERSIST_MS) save();
    return phaseInfo(t);
  }

  function phaseInfo(t) {
    t = t || now();
    return {
      phase: state.phase,
      day: state.day,
      phaseEndAt: state.phaseEndAt,
      remainMs: Math.max(0, state.phaseEndAt - t),
      phaseLabel: state.phase === PHASE.OPEN_CALL ? '开盘集合竞价'
        : state.phase === PHASE.CONTINUOUS ? '连续竞价'
        : state.phase === PHASE.CALL ? '收盘集合竞价' : '休盘',
    };
  }

  // ---- 玩家接口 ----
  function getOrCreatePlayer(accountId, nickname) {
    ensureState();
    const id = String(accountId);
    if (!state.accounts[id]) {
      state.accounts[id] = makeAccount(id, 'player', nickname || id, { cash: 0 });
      state.playerIds.push(id);
    } else if (nickname && state.accounts[id].type === 'player') {
      state.accounts[id].name = String(nickname);
    }
    return state.accounts[id];
  }

  // 欢乐分直连：玩家账户的「可用现金 + 买单冻结」= 未投入股票的欢乐分（整数元）。
  // 成交会改变它 -> 标记脏 -> server 写回 db；外部（炸金花）改 db -> 通过 reconcile 注入引擎。
  function playerLiquid(a) {
    return Math.max(0, Math.round(a.cash + a.reservedCash));
  }

  /**
   * 对账：把 db 的欢乐分与引擎账户对齐。db 传入值是「外部权威快照」。
   * 返回 { needWriteBack, chips, cash }：
   *   - needWriteBack=true  引擎现金更新的（刚成交），server 应把 chips 写回 db；
   *   - needWriteBack=false db 更新的（外部改分/首次），引擎已按 db 对齐。
   * 基线 a.dbChips 记录上次同步时的欢乐分值，用于判定变更来源。
   */
  function reconcile(accountId, dbChips, nickname) {
    const id = String(accountId);
    const dbv = Math.max(0, Math.floor(Number(dbChips) || 0));
    let a = state.accounts[id];
    if (!a || a.type !== 'player') {
      // 首次进入：以 db 欢乐分建仓
      a = getOrCreatePlayer(id, nickname);
      a.cash = dbv;
      a.dbChips = dbv;
      save();
      return { needWriteBack: false, chips: dbv, cash: a.cash };
    }
    const liquid = playerLiquid(a);
    const base = a.dbChips == null ? dbv : a.dbChips;
    const engineChanged = liquid !== base;   // 引擎内成交改变了现金
    const dbChanged = dbv !== base;          // db 被外部改写

    if (engineChanged) {
      // 引擎为准：把成交后的欢乐分写回 db，并推进基线
      a.dbChips = liquid;
      dirtyPlayerIds.delete(id);
      save();
      return { needWriteBack: true, chips: liquid, cash: a.cash };
    }
    if (dbChanged) {
      // db 为准：把外部欢乐分差额补进可用现金（保留冻结资金）
      const delta = dbv - liquid;
      a.cash = roundPrice(Math.max(0, a.cash + delta));
      a.dbChips = dbv;
      save();
      return { needWriteBack: false, chips: dbv, cash: a.cash };
    }
    return { needWriteBack: false, chips: dbv, cash: a.cash };
  }

  // 取出脏玩家快照（仅金额真正变化的），供 server 循环写回 db。
  // 注意：这里不推进基线、不清标记——必须等 server 写回 db 成功后调用
  // confirmWriteBack 才确认。写回失败则保留标记，下一秒重试，确保欢乐分不丢。
  function takeDirtyPlayers() {
    const out = [];
    for (const id of dirtyPlayerIds) {
      const a = state.accounts[id];
      if (!a || a.type !== 'player') { dirtyPlayerIds.delete(id); continue; }
      const liquid = playerLiquid(a);
      if (a.dbChips == null || liquid === a.dbChips) { dirtyPlayerIds.delete(id); continue; }
      out.push({ id, chips: liquid });
    }
    return out;
  }

  // db 写回成功后确认：仅当期间现金未再变化（没有新成交）才推进基线并清标记。
  // 若期间又有成交导致现金变化，则保留脏标记，下一秒用最新金额重试写回。
  function confirmWriteBack(accountId, chips) {
    const id = String(accountId);
    const a = state && state.accounts[id];
    if (!a || a.type !== 'player') return false;
    if (playerLiquid(a) !== chips) return false;
    a.dbChips = chips;
    dirtyPlayerIds.delete(id);
    save();
    return true;
  }

  // 兼容旧调用：deposit/withdraw 保留为引擎内部账本操作（单测使用），不改变对外语义。
  function deposit(accountId, amount, nickname) {
    const a = getOrCreatePlayer(accountId, nickname);
    amount = roundPrice(Math.floor(Number(amount)));
    if (!(amount > 0)) return { ok: false, error: '入金金额必须为正' };
    a.cash = roundPrice(a.cash + amount);
    if (a.dbChips == null) a.dbChips = playerLiquid(a);
    save();
    return { ok: true, cash: a.cash };
  }

  function withdraw(accountId, amount) {
    const a = state && state.accounts[String(accountId)];
    if (!a || a.type !== 'player') return { ok: false, error: '交易账户不存在' };
    amount = Math.floor(Number(amount));
    if (!(amount > 0)) return { ok: false, error: '出金金额必须为正' };
    if (a.cash + 1e-6 < amount) return { ok: false, error: '可用筹码不足' };
    a.cash = roundPrice(a.cash - amount);
    if (a.dbChips == null) a.dbChips = playerLiquid(a);
    save();
    return { ok: true, cash: a.cash, amount };
  }

  function playerOrder(accountId, side, price, qty) {
    ensureState();
    const id = String(accountId);
    if (!state.accounts[id] || state.accounts[id].type !== 'player') {
      return { ok: false, error: '交易账户未就绪，请重新进入交易所' };
    }
    if (state.phase === PHASE.BREAK) return { ok: false, error: '休盘期间不能下单' };
    price = roundPrice(Number(price));
    qty = Math.floor(Number(qty));
    const lim = limits();
    if (!(price >= lim.down && price <= lim.up)) {
      return { ok: false, error: `申报价格须在跌停 ${lim.down} 与涨停 ${lim.up} 之间` };
    }
    if (!(qty >= 1)) return { ok: false, error: '数量至少 1 股' };
    if (side === 'buy' && state.accounts[id].cash + 1e-6 < roundPrice(price * qty)) {
      return { ok: false, error: '可用欢乐分不足' };
    }
    if (side === 'sell' && sellable(state.accounts[id], now()) < qty) {
      return { ok: false, error: '可卖股数不足（T+1 买入满 20 分钟后可卖）' };
    }
    const ok = placeOrder(id, side, price, qty, 'player');
    if (!ok) return { ok: false, error: '下单失败' };
    if (state.phase === PHASE.CONTINUOUS) matchContinuous();
    save();
    return { ok: true, price, qty };
  }

  function cancelOrder(accountId, orderId) {
    ensureState();
    const id = String(accountId);
    const all = state.buys.concat(state.sells);
    const o = all.find((x) => x.id === orderId && x.owner === id && x.qty - x.filled > 0);
    if (!o) return { ok: false, error: '委托不存在或已成交' };
    releaseOrder(o);
    state.buys = state.buys.filter((x) => x !== o);
    state.sells = state.sells.filter((x) => x !== o);
    save();
    return { ok: true };
  }

  // ---- 查询 ----
  function quote() {
    ensureState();
    const lim = limits();
    return {
      symbol: state.symbol, name: state.name,
      price: state.lastPrice,
      prevClose: state.prevClose, open: state.open, high: state.high, low: state.low,
      chgPct: roundPrice((state.lastPrice / state.prevClose - 1) * 100),
      limitUp: lim.up, limitDown: lim.down,
      volume: state.stats.totalVolume,
      turnover: state.stats.totalTurnover,
      ...phaseInfo(),
      series: state.series.slice(-180),
      candles: state.candles.slice(-60),
      // 逐笔成交明细（最新在前），供前端「明细」标签展示；只切片不改持久化结构。
      recentTrades: state.trades.slice(-40).reverse().map((t) => ({
        t: t.t, price: t.price, qty: t.qty, side: t.side || '-', phase: t.phase,
      })),
      openResult: state.openResult || null,
      callResult: state.callResult || null,
      // 社区机器人评论（最新在前，最多 40 条）+ 每日龙虎榜
      comments: state.comments.slice(-40).reverse(),
      dragonTiger: state.dragonTiger || null,
      ts: now(),
    };
  }

  // 盘口按「价格档位」聚合：同一价位的多个挂单合并为一个档位，量=该价位挂单量之和。
  // 修复要点：此前逐笔返回导致买1~买10 全是同一价位（同花顺真实盘口每个档位是一个不同价位）。
  // 支持最多 20 档，供前端五档/十档切换；档位价格与量均来自真实订单簿。
  function orderBook(depth) {
    ensureState();
    depth = Math.max(1, Math.min(20, Number(depth) || 5));
    const buyMap = new Map(), sellMap = new Map();
    for (const o of state.buys) {
      const rem = o.qty - o.filled;
      if (rem <= 0) continue;
      const p = roundPrice(o.price);
      buyMap.set(p, (buyMap.get(p) || 0) + rem);
    }
    for (const o of state.sells) {
      const rem = o.qty - o.filled;
      if (rem <= 0) continue;
      const p = roundPrice(o.price);
      sellMap.set(p, (sellMap.get(p) || 0) + rem);
    }
    const buys = Array.from(buyMap.entries())
      .sort((a, b) => b[0] - a[0]).slice(0, depth)
      .map(([price, qty]) => ({ price, qty }));
    const sells = Array.from(sellMap.entries())
      .sort((a, b) => a[0] - b[0]).slice(0, depth)
      .map(([price, qty]) => ({ price, qty }));
    return { buys, sells };
  }

  function portfolio(accountId) {
    ensureState();
    // 首次查询（尚未入金）自动建一个空交易账户，返回 0 资产结构而非 null，
    // 便于前端区分「已登录未入金」与「未登录」，也避免轮询与入金之间的竞态覆盖。
    const a = getOrCreatePlayer(accountId);
    if (a.type !== 'player') return null;
    const last = state.lastPrice;
    const orders = state.buys.concat(state.sells)
      .filter((o) => o.owner === String(accountId))
      .map((o) => ({ id: o.id, side: o.side, price: o.price, qty: o.qty, filled: o.filled, reason: o.reason, ts: o.ts }));
    const myTrades = state.trades
      .filter((t) => t.buyer === String(accountId) || t.seller === String(accountId))
      .slice(-50).reverse();
    return {
      cash: a.cash,
      reservedCash: a.reservedCash,   // 买单冻结欢乐分（仍属玩家，未离开账户）
      liquid: playerLiquid(a),        // 未投入股票的欢乐分 = cash + reservedCash
      position: a.position,
      sellable: sellable(a, now()),
      todayBought: a.todayBought,
      lockedQty: lockedQty(a, now()), // 尚未解锁（T+1）的股数
      nextUnlockAt: (a.buyLocks || []).reduce((mx, l) => Math.max(mx, l.unlockAt), 0), // 最近一次解锁时间戳
      avgCost: a.avgCost,
      marketValue: roundPrice(a.position * last),
      totalAsset: roundPrice(totalAsset(a, last)),
      pnl: roundPrice(a.realized + (last - a.avgCost) * a.position),
      realized: a.realized,
      orders, trades: myTrades,
    };
  }

  function leaderboard(limit) {
    ensureState();
    limit = Math.max(1, Math.min(50, Number(limit) || 20));
    const last = state.lastPrice;
    const players = state.playerIds.map((id) => {
      const a = state.accounts[id];
      return { id, name: a.name, type: 'player', asset: roundPrice(totalAsset(a, last)), cash: a.cash, position: a.position };
    }).sort((x, y) => y.asset - x.asset).slice(0, limit);
    const bots = state.botIds.map((id) => {
      const a = state.accounts[id];
      return { id, name: a.name, strategy: a.strategy, asset: roundPrice(totalAsset(a, last)) };
    }).sort((x, y) => y.asset - x.asset);
    const buckets = { bankrupt: 0, low: 0, mid: 0, high: 0, top: 0 };
    for (const b of bots) {
      if (b.asset < 20) buckets.bankrupt++;
      else if (b.asset < 150) buckets.low++;
      else if (b.asset < 300) buckets.mid++;
      else if (b.asset < 600) buckets.high++;
      else buckets.top++;
    }
    return { players, botTop: bots.slice(0, 5), botDistribution: buckets, botCount: bots.length };
  }

  function strategyList() {
    return strategies.STRATEGIES.map((s) => ({ key: s.key, name: s.name, cat: s.cat }));
  }

  // 机器人真实账户清单：供 server 层幂等写入 db 账户表。
  // 只导出注册所需的最小字段，不含引擎内部账本。
  function botAccounts() {
    ensureState();
    return state.botIds.map((id, i) => {
      const a = state.accounts[id];
      return {
        botId: id,
        dbUsername: a.dbUsername,
        nickname: a.name,
        strategy: a.strategy,
        botIndex: a.botIndex != null ? a.botIndex : i,
      };
    });
  }

  function describe() {
    return {
      symbol: SYMBOL, name: NAME, tick: TICK, initPrice: INIT_PRICE,
      limitPct: LIMIT_PCT, botCount: BOT_COUNT, botInitCash: BOT_INIT_CASH,
      openCallMin: OPEN_CALL_MS / 60000,
      continuousMin: CONTINUOUS_MS / 60000, callMin: CALL_MS / 60000, breakMin: BREAK_MS / 60000,
      dayMin: DAY_MS / 60000, cycleMin: CYCLE_MS / 60000,
      strategyCount: strategies.STRATEGIES.length,
      rules: '涨跌停±20%（对前收盘四舍五入到0.01）；T+1；开盘1分钟集合竞价定价（未成交单保留进连续竞价）；连续竞价13分钟价格优先时间优先、成交价取先挂单方（参照A股逐笔撮合）；收盘1分钟集合竞价按最大成交量定价并撤销未成交单；1+13+1分钟为一天，休盘5分钟。',
    };
  }

  function reset() {
    state = freshState();
    save();
    return { ok: true };
  }

  return {
    start: function () { ensureState(); return phaseInfo(); },
    step, save, reset,
    deposit, withdraw, playerOrder, cancelOrder, portfolio,
    reconcile, takeDirtyPlayers, confirmWriteBack, playerLiquid,
    quote, orderBook, leaderboard, strategyList, describe, botAccounts,
    getState: function () { ensureState(); return state; },
    hydrate: function (s) { state = s; return state; },
    reload: function () { state = loadState(); return state; },
  };
}

module.exports = {
  createExchangeEngine,
  PHASE, SYMBOL, NAME, TICK, INIT_PRICE, LIMIT_PCT,
  BOT_COUNT, BOT_INIT_CASH, OPEN_CALL_MS, CONTINUOUS_MS, CALL_MS, BREAK_MS, DAY_MS, CYCLE_MS,
  roundPrice, mulberry32, sellable, botNickname,
};
