// 虚拟币合约训练的实时行情引擎（真实行情优先 + 模拟兜底）
// 数据源优先级：
//   ① live    —— Binance WS @ticker 推送真实价，直接采用（不做限幅/总量夹取）；
//   ② stale   —— 连上后断流，冻结价格并暂停开仓，等恢复；
//   ③ degraded—— 从未连上（沙箱/断网/强制 sim），走本地模拟 tick 引擎兜底。
// 模拟引擎：几何布朗运动 + 缓慢漂移 + 单 tick 限幅。**只用于完全连不上真实源时的兜底**，
// 它不是真实成交价；一旦连上真实源会被真实价整体覆盖。
// 价格与 K 线序列持久化到 data/crypto-market.json，重启后作 fallback，连上真实源即覆盖。
// 环境变量 CRYPTO_MARKET_SOURCE=sim 可强制纯模拟模式（便于无外网环境单测）。
const fs = require('fs');
const path = require('path');
const marketFeed = require('./market-feed');

// ZJH_DATA_DIR 可覆盖数据目录（测试隔离用），默认项目 data/
const DATA_DIR = process.env.ZJH_DATA_DIR ? path.resolve(process.env.ZJH_DATA_DIR) : path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'crypto-market.json');
const TICK_MS = 1000;        // 1 秒一个采样点（前端 2s 轮询一次，保证每次轮询都能拿到新价）
const MAX_POINTS = 420;      // 每个标的保留的采样点（约 7 分钟）

// 标的配置：均为 Binance 真实存在的 USDT 交易对。
// base 仅在「持久化缺失 + 模拟兜底」时作起始价，取值贴近真实市价量级，避免切真实源时出现大跳；
// vol、drift、min、max 只在模拟模式生效，且 min/max 以「本次启动的起始价」为锚（见 loadState）。
// decimals 与交易所报价精度对齐（DOGE 这类 5 位小数不能压成 3 位，否则显示价与真实价对不上）。
const SYMBOLS = [
  { sym: 'BTCUSDT', name: '比特币', base: 43100, vol: 0.0013, drift: 0.000010, min: 0.55, max: 1.8, decimals: 2, tick: 0.01 },
  { sym: 'ETHUSDT', name: '以太坊', base: 1330, vol: 0.0017, drift: 0.000012, min: 0.55, max: 1.8, decimals: 2, tick: 0.01 },
  { sym: 'SOLUSDT', name: '索拉纳', base: 56.7, vol: 0.0024, drift: 0.000016, min: 0.45, max: 2.0, decimals: 2, tick: 0.01 },
  { sym: 'XRPUSDT', name: '瑞波币', base: 0.74, vol: 0.0019, drift: 0.000011, min: 0.55, max: 1.8, decimals: 4, tick: 0.0001 },
  { sym: 'DOGEUSDT', name: '狗狗币', base: 0.0446, vol: 0.0026, drift: 0.000014, min: 0.45, max: 2.0, decimals: 5, tick: 0.00001 },
];

const FORCE_SIM = String(process.env.CRYPTO_MARKET_SOURCE || '').toLowerCase() === 'sim';
const feed = FORCE_SIM ? null : marketFeed.createFeed({
  symbols: SYMBOLS.map((c) => c.sym),
  onStatus: (s) => console.log('[crypto] 行情源状态: ' + s),
});

const state = new Map(); // sym -> { base, price, open, high, low, series:[{t,p}], drift, anchor }
let timer = null;

// 首次连上真实行情的时间点 + 切换前的最后一价。
// 用途：切换瞬间，此前按模拟价开的持仓必须处理掉，否则真实价一进来
//       （模拟价往往偏离真实价几十个百分点）会瞬间爆仓/暴赚。
//       具体处置由上层决定（当前：按开仓价原额撤回），这里只提供时间基准与切换前价格。
let switchInfo = null; // { at: ms, prevPrice: { SYM: price } }

function randn() {
  let u = 0, v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
const r = (x, d) => { const k = Math.pow(10, d); return Math.round(x * k) / k; };

function meta(sym) { return SYMBOLS.find((x) => x.sym === sym) || null; }

// 报价小数位：按标的自身的价格精度固定，不随价格大小浮动
// —— 否则 DOGE 0.0446 会被显示成 0.045，和交易所对不上。
function priceDecimals(sym) {
  const c = meta(sym);
  return c && Number.isFinite(c.decimals) ? c.decimals : 2;
}

function loadState() {
  let saved = null;
  try {
    if (fs.existsSync(STATE_FILE)) saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch (e) { saved = null; }
  const savedSwitch = saved && saved._meta && saved._meta.switchAt ? saved._meta : null;
  if (savedSwitch) {
    switchInfo = { at: Number(savedSwitch.switchAt), prevPrice: Object.assign({}, savedSwitch.prevPrice || {}) };
  }
  for (const c of SYMBOLS) {
    const s = saved && saved[c.sym];
    const price = s && Number(s.price) > 0 ? Number(s.price) : c.base;
    const open = s && Number(s.open) > 0 ? Number(s.open) : price;
    state.set(c.sym, {
      base: c.base, price, open,
      // 模拟兜底的上下界锚定在「本次启动的实际价位」，不从静态 base 拉，避免重启后价格被拽回旧量级
      anchor: price,
      high: s && Number(s.high) > 0 ? Number(s.high) : price,
      low: s && Number(s.low) > 0 ? Number(s.low) : price,
      series: (s && Array.isArray(s.series) ? s.series : []).slice(-MAX_POINTS),
      drift: (Math.random() - 0.45) * c.drift * 6,
    });
  }
}

let saveTimer = null;
function saveStateSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const out = {};
      for (const [sym, s] of state) {
        out[sym] = { price: s.price, open: s.open, high: s.high, low: s.low, series: s.series.slice(-MAX_POINTS) };
      }
      if (switchInfo) out._meta = { switchAt: switchInfo.at, prevPrice: switchInfo.prevPrice };
      const tmp = STATE_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(out));
      fs.renameSync(tmp, STATE_FILE);
    } catch (e) { /* 忽略：行情落盘失败不影响运行 */ }
  }, 5000);
}

// 单个标的推进一帧：按行情源状态分流
function stepSymbol(c, now) {
  const s = state.get(c.sym);
  if (!s) return;
  const fsStatus = feed ? feed.status() : 'degraded';

  if (fsStatus === 'live') {
    // 真实价：直接覆盖，不做限幅、不做总量约束
    const q = feed.get(c.sym);
    if (!q) return;
    // 第一次从模拟切到真实：记下切换时刻与切换前最后一价，清空模拟K线（否则图表会留一段假行情）
    if (!switchInfo) {
      const prev = {};
      for (const cc of SYMBOLS) {
        const ss = state.get(cc.sym);
        if (ss) prev[cc.sym] = ss.price;
      }
      switchInfo = { at: now, prevPrice: prev };
      console.log('[crypto] 已接入真实行情，切换前价格已记录，模拟K线清空');
      for (const [sym, ss] of state) ss.series = [];
    }
    s.price = q.price;
    s.open = q.open;
    s.high = q.high;
    s.low = q.low;
    s.anchor = q.price;
    s.series.push({ t: q.ts || now, p: r(q.price, 6) });
    if (s.series.length > MAX_POINTS) s.series.splice(0, s.series.length - MAX_POINTS);
    return;
  }

  if (fsStatus === 'stale') {
    // 断流冻结：价格与序列都不动，等恢复（上层同时暂停开仓）
    return;
  }

  // degraded：本地模拟引擎兜底（波动率按时长归一，避免改 tick 频率后波动幅度走样）
  const tf = Math.sqrt(TICK_MS / 2000);
  s.drift += (Math.random() - 0.5) * c.drift * 1.6 * tf;
  s.drift = Math.max(-c.drift * 8, Math.min(c.drift * 8, s.drift));
  let chg = s.drift + c.vol * tf * randn();
  chg = Math.max(-0.009, Math.min(0.009, chg));
  let p = s.price * (1 + chg);
  const lo = s.anchor * c.min, hi = s.anchor * c.max;
  if (p < lo) p = lo * (1 + Math.random() * 0.004);
  if (p > hi) p = hi * (1 - Math.random() * 0.004);
  s.price = p;
  if (p > s.high) s.high = p;
  if (p < s.low) s.low = p;
  s.series.push({ t: now, p: r(p, 6) });
  if (s.series.length > MAX_POINTS) s.series.splice(0, s.series.length - MAX_POINTS);
}

function tick() {
  const now = Date.now();
  for (const c of SYMBOLS) stepSymbol(c, now);
  saveStateSoon();
}

function start() {
  loadState();
  if (feed) feed.start();
  if (timer) return;
  timer = setInterval(tick, TICK_MS);
  timer.unref && timer.unref();
}

// 供 API 用的快照：当前价、涨跌幅（相对开盘）、最高最低、最近序列
function quotes() {
  const out = [];
  for (const c of SYMBOLS) {
    const s = state.get(c.sym);
    if (!s) continue;
    const d = priceDecimals(c.sym);
    out.push({
      sym: c.sym, name: c.name,
      price: r(s.price, d),
      open: r(s.open, d),
      high: r(s.high, d),
      low: r(s.low, d),
      chgPct: r((s.price / s.open - 1) * 100, 2),
      series: s.series.map((x) => ({ t: x.t, p: x.p })),
      decimals: d,
    });
  }
  return out;
}

// 行情源状态：status=degraded/live/stale，source=sim/real/frozen
function feedStatus() {
  if (!feed) return { status: 'sim', source: 'sim', lastUpdate: null, connectedOnce: false, forcedSim: true };
  const info = feed.info();
  const source = info.status === 'live' ? 'real' : (info.status === 'stale' ? 'frozen' : 'sim');
  return Object.assign({}, info, { source, forcedSim: false });
}

// 切换前价格基准：{ at, prevPrice: { SYM: price } }
// 上层用它把「按模拟价开的持仓」在切换后按切换前价格结算，避免真实价直接改写浮盈亏。
function switchBenchmark() {
  return switchInfo ? { at: switchInfo.at, prevPrice: Object.assign({}, switchInfo.prevPrice) } : null;
}

function getPrice(sym) {
  const s = state.get(sym);
  return s ? r(s.price, priceDecimals(sym)) : null;
}

// K 线：真实源可用时直接向交易所取；强制模拟/无外网时用本地采样序列合成，
// 保证「没有交易所也有图看」，并在返回里标明来源，前端据此提示。
function klines(sym, interval, limit) {
  if (feed) return feed.klines(sym, interval, limit);
  return synthKlines(sym, interval, limit);
}

// 由 1s 采样点合成 K 线（仅模拟兜底用）。采样点只有价格，量能无法恢复，故 v/q 置 0。
function synthKlines(sym, interval, limit) {
  const s = state.get(sym);
  if (!s) return { ok: false, error: '标的不存在' };
  const spanMs = { '1m': 6e4, '5m': 3e5, '15m': 9e5, '30m': 1.8e6, '1h': 3.6e6, '2h': 7.2e6, '4h': 1.44e7, '6h': 2.16e7, '12h': 4.32e7, '1d': 8.64e7, '1w': 6.048e8, '1M': 2.592e9 };
  const step = spanMs[interval] || 9e5;
  const lim = Math.max(20, Math.min(500, Number(limit) || 200));
  const out = [];
  for (const pt of s.series) {
    const bucket = Math.floor(pt.t / step) * step;
    const last = out[out.length - 1];
    if (last && last.t === bucket) {
      last.c = pt.p;
      if (pt.p > last.h) last.h = pt.p;
      if (pt.p < last.l) last.l = pt.p;
    } else {
      out.push({ t: bucket, o: pt.p, h: pt.p, l: pt.p, c: pt.p, v: 0, q: 0 });
    }
  }
  return { ok: true, symbol: sym, interval: interval || '15m', bars: out.slice(-lim), synthetic: true };
}
function hasSymbol(sym) { return state.has(sym); }
function symbolMeta(sym) {
  const c = meta(sym);
  return c ? { sym: c.sym, name: c.name } : null;
}

module.exports = {
  start, quotes, getPrice, hasSymbol, symbolMeta, feedStatus, switchBenchmark, klines,
  SYMBOLS, TICK_MS,
};
