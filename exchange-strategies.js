'use strict';
/**
 * 钻石交易所 · AI 散户策略库
 *
 * 目标：让 2000 个机器人「充分参照网上经典交易策略」进行决策。
 * 这里实现 25 种策略，覆盖趋势跟踪 / 均值回归 / 动量 / 通道 / 网格 / 量价 / 反转 / 情绪 八大类，
 * 每个机器人启动/每日随机分配一种，并带轻微参数扰动，形成行为各异的散户群体。
 *
 * 设计原则：
 *  - 纯函数：signal(ctx) → [-1,1] 的买卖倾向（-1 全力卖，+1 全力买，0 观望）。
 *  - ctx 提供统一指标（由 indicators() 预计算），策略只读不写，便于单测与批量高性能运行。
 *  - 所有策略在「无信号」时返回 0，由引擎决定是否挂单，避免机器人无脑满仓。
 *
 * 参考的经典策略（公开资料，非任何在世个人风格）：
 *   双均线金叉死叉、EMA 多周期共振、海龟唐奇安通道、布林带突破/回归、RSI 超买超卖、
 *   MACD 金叉与背离、KDJ、Keltner 通道、动量/ROC、网格、量价齐升、空中加油、
 *   打板（追涨停）、抄底（跌停/超跌）、定投、逆势反转、均线偏离回归、随机情绪交易等。
 */

// ---------- 指标计算 ----------
function sma(arr, n) {
  if (!arr.length) return null;
  const s = arr.slice(-n);
  return s.reduce((a, b) => a + b, 0) / s.length;
}
function ema(arr, n) {
  if (!arr.length) return null;
  const k = 2 / (n + 1);
  let e = arr[0];
  for (let i = 1; i < arr.length; i++) e = arr[i] * k + e * (1 - k);
  return e;
}
function stdev(arr, n) {
  const s = arr.slice(-n);
  if (s.length < 2) return 0;
  const m = s.reduce((a, b) => a + b, 0) / s.length;
  return Math.sqrt(s.reduce((a, b) => a + (b - m) * (b - m), 0) / s.length);
}
function rsi(arr, n) {
  if (arr.length < n + 1) return 50;
  let up = 0, dn = 0;
  for (let i = arr.length - n; i < arr.length; i++) {
    const d = arr[i] - arr[i - 1];
    if (d >= 0) up += d; else dn -= d;
  }
  if (dn === 0) return 100;
  const rs = (up / n) / (dn / n);
  return 100 - 100 / (1 + rs);
}
function macd(arr) {
  if (arr.length < 26) return { dif: 0, dea: 0, hist: 0 };
  const ema12 = ema(arr, 12), ema26 = ema(arr, 26);
  const dif = ema12 - ema26;
  const short = arr.slice(0, -1).concat(dif); // 用 dif 序列近似 dea
  const dea = ema(short, 9);
  return { dif, dea, hist: dif - dea };
}
function kdj(highs, lows, closes, n) {
  if (closes.length < n) return { k: 50, d: 50, j: 50 };
  const hh = Math.max.apply(null, highs.slice(-n));
  const ll = Math.min.apply(null, lows.slice(-n));
  const c = closes[closes.length - 1];
  const rsv = hh === ll ? 50 : (c - ll) / (hh - ll) * 100;
  const k = 2 / 3 * 50 + 1 / 3 * rsv; // 简化：以前值50为基准
  const d = 2 / 3 * 50 + 1 / 3 * k;
  return { k, d, j: 3 * k - 2 * d };
}
function atr(highs, lows, closes, n) {
  if (closes.length < 2) return 0;
  let sum = 0, cnt = 0;
  for (let i = Math.max(1, closes.length - n); i < closes.length; i++) {
    const tr = Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1]));
    sum += tr; cnt++;
  }
  return cnt ? sum / cnt : 0;
}

/**
 * 预计算统一指标上下文。
 * @param {number[]} closes 收盘价序列（旧→新，至少约 60 个点）
 * @param {number[]} highs 最高价序列
 * @param {number[]} lows 最低价序列
 * @param {number[]} vols 成交量序列
 */
function indicators(closes, highs, lows, vols) {
  const c = closes.length ? closes : [100];
  const h = highs && highs.length ? highs : c.slice();
  const l = lows && lows.length ? lows : c.slice();
  const v = vols && vols.length ? vols : c.map(() => 1);
  const price = c[c.length - 1];
  const ret1 = c.length > 1 ? (price - c[c.length - 2]) / c[c.length - 2] : 0;
  const ma5 = sma(c, 5), ma10 = sma(c, 10), ma20 = sma(c, 20), ma60 = sma(c, 60);
  const ema5 = ema(c, 5), ema10 = ema(c, 10), ema20 = ema(c, 20), ema60 = ema(c, 60);
  const rsi6 = rsi(c, 6), rsi14 = rsi(c, 14);
  const m = macd(c);
  const sd20 = stdev(c, 20);
  const boll = { mid: ma20, upper: (ma20 || price) + 2 * sd20, lower: (ma20 || price) - 2 * sd20 };
  const kdj14 = kdj(h, l, c, 9);
  const atr14 = atr(h, l, c, 14);
  const donchian20 = { hi: Math.max.apply(null, h.slice(-20)), lo: Math.min.apply(null, l.slice(-20)) };
  const keltner = { upper: (ema20 || price) + 2 * atr14, lower: (ema20 || price) - 2 * atr14, mid: ema20 };
  const volMa5 = sma(v, 5), volMa20 = sma(v, 20);
  const mom10 = c.length > 10 ? (price - c[c.length - 11]) / c[c.length - 11] : 0;
  const roc5 = c.length > 5 ? (price - c[c.length - 6]) / c[c.length - 6] : 0;
  // 简单 Z-score（价格相对 20 期均值）
  const z20 = sd20 > 0 && ma20 ? (price - ma20) / sd20 : 0;
  return {
    closes: c, highs: h, lows: l, vols: v, price, ret1,
    ma5, ma10, ma20, ma60, ema5, ema10, ema20, ema60,
    rsi6, rsi14, macd: m, sd20, boll, kdj: kdj14, atr14,
    donchian20, keltner, volMa5, volMa20, mom10, roc5, z20,
    limitUp: 0, limitDown: 0, // 由引擎注入
    day: 0, position: 0, cash: 0, // 由引擎注入
  };
}

// ---------- 工具 ----------
const clamp = (x) => Math.max(-1, Math.min(1, x));
const sig = (x) => (x > 0 ? 1 : x < 0 ? -1 : 0);

// ---------- 24 种策略 ----------
// 每种策略：{ key, name, cat, signal(ctx, p) }，p 为机器人专属参数（可含 period/k 等）

// 每个机器人的策略参数个体化：用确定性随机为「每一个机器人」生成独立阈值/周期，
// 使同类策略的不同机器人也表现出明显差异（钝化/敏感、快/慢、激进/保守）。
// 数值范围参考经典策略的常见参数区间，不代表任何个人风格。
function jitterRand(seed, lo, hi, salt) {
  // 由种子 + 盐生成 [lo,hi) 内确定性随机，保证可复现
  const x = Math.sin((seed + 1) * 12.9898 + (salt || 0) * 78.233) * 43758.5453;
  const f = x - Math.floor(x); // 0..1
  return lo + f * (hi - lo);
}

const STRATEGIES = [
  // === 趋势跟踪 ===
  { key: 'ma_cross', name: '双均线金叉死叉', cat: '趋势', signal(c, p) {
      const f = p.fast || 5, s = p.slow || 20;
      const maF = sma(c.closes, f), maS = sma(c.closes, s);
      const pf = sma(c.closes.slice(0, -1), f), ps = sma(c.closes.slice(0, -1), s);
      if (!maF || !maS || !pf || !ps) return 0;
      if (pf <= ps && maF > maS) return 1;    // 金叉
      if (pf >= ps && maF < maS) return -1;   // 死叉
      return 0;
    }},
  { key: 'ema_resonance', name: 'EMA 多周期共振', cat: '趋势', signal(c) {
      if (![c.ema5, c.ema10, c.ema20, c.ema60].every(Boolean)) return 0;
      if (c.ema5 > c.ema10 && c.ema10 > c.ema20 && c.ema20 > c.ema60) return 1;
      if (c.ema5 < c.ema10 && c.ema10 < c.ema20 && c.ema20 < c.ema60) return -1;
      return 0;
    }},
  { key: 'turtle', name: '海龟唐奇安通道突破', cat: '趋势', signal(c, p) {
      const n = p.n || 20;
      const hi = Math.max.apply(null, c.highs.slice(-n));
      const lo = Math.min.apply(null, c.lows.slice(-n));
      const band = (p.band || 0) * (c.atr14 || 0); // 部分机器人留缓冲，不易触发
      if (c.price >= hi - band) return 1;
      if (c.price <= lo + band) return -1;
      return 0;
    }},
  { key: 'macd_cross', name: 'MACD 金叉死叉', cat: '趋势', signal(c, p) {
      const th = p.th || 0; // 需 hist 超过该阈值才动作（越敏感越小）
      if (c.macd.hist > th && c.macd.dif > c.macd.dea) return 0.7;
      if (c.macd.hist < -th && c.macd.dif < c.macd.dea) return -0.7;
      return 0;
    }},
  { key: 'ma_deviation', name: '均线偏离回归', cat: '趋势', signal(c, p) {
      if (!c.ma20) return 0;
      const k = p.k || 8;                  // 敏感系数
      const dev = (c.price - c.ma20) / c.ma20;
      return clamp(-dev * k);              // 偏离越大越反向
    }},
  { key: 'trend_follow', name: '趋势跟随（价在均线上持有）', cat: '趋势', signal(c, p) {
      if (!c.ma20) return 0;
      const strength = p.strength || 0.5;
      return c.price > c.ma20 ? strength : -strength;
    }},

  // === 均值回归 ===
  { key: 'boll_revert', name: '布林带均值回归', cat: '回归', signal(c, p) {
      if (!c.sd20) return 0;
      const m = p.mult || 2;               // 布林倍数 1.5~2.5
      const upper = c.boll.mid + m * c.sd20, lower = c.boll.mid - m * c.sd20;
      if (c.price <= lower) return 1;
      if (c.price >= upper) return -1;
      if (c.ma20 && Math.abs(c.price - c.ma20) < c.sd20 * 0.2) return 0;
      return clamp(-c.z20 * (p.k || 0.4));
    }},
  { key: 'rsi_revert', name: 'RSI 超买超卖', cat: '回归', signal(c, p) {
      const lo = p.lo || 30, hi = p.hi || 70;
      if (c.rsi14 < lo) return p.str == null ? 0.8 : p.str;
      if (c.rsi14 > hi) return p.str == null ? -0.8 : -p.str;
      return 0;
    }},
  { key: 'keltner_revert', name: 'Keltner 通道回归', cat: '回归', signal(c, p) {
      const m = p.mult || 2;
      const upper = (c.ema20 || c.price) + m * c.atr14, lower = (c.ema20 || c.price) - m * c.atr14;
      if (c.price < lower) return 0.7;
      if (c.price > upper) return -0.7;
      return 0;
    }},
  { key: 'zscore', name: 'Z-Score 统计回归', cat: '回归', signal(c, p) {
      const th = p.th || 2;                // 触发阈值 1.5~2.5
      if (c.z20 > th) return -1;
      if (c.z20 < -th) return 1;
      return clamp(-c.z20 * 0.3);
    }},
  { key: 'grid', name: '网格交易', cat: '回归', signal(c, p) {
      // 以初始价为锚，每跌 step% 买一格、涨 step% 卖一格
      const anchor = p.anchor || c.closes[0];
      const step = p.step || 0.02;
      const dev = (c.price - anchor) / anchor;
      const level = Math.round(dev / step);
      return clamp(-level * (p.k || 0.25));
    }},
  { key: 'rsi6_revert', name: 'RSI6 短线反转', cat: '回归', signal(c, p) {
      const lo = p.lo || 15, hi = p.hi || 85;
      if (c.rsi6 < lo) return 0.9;
      if (c.rsi6 > hi) return -0.9;
      return 0;
    }},

  // === 动量 / 突破 ===
  { key: 'momentum', name: '动量策略（强者恒强）', cat: '动量', signal(c, p) {
      return clamp(c.mom10 * (p.k || 12));
    }},
  { key: 'roc', name: 'ROC 变化率', cat: '动量', signal(c, p) {
      return clamp(c.roc5 * (p.k || 18));
    }},
  { key: 'boll_breakout', name: '布林带 squeeze 突破', cat: '动量', signal(c, p) {
      const squeeze = c.sd20 / c.price < (p.sq || 0.012);
      if (!squeeze) return 0;
      return sig(c.ret1) * 0.8;
    }},
  { key: 'volume_breakout', name: '放量突破', cat: '量价', signal(c, p) {
      if (!c.volMa20) return 0;
      const th = p.th || 1.5;              // 放量倍数 1.2~2.0
      const volRatio = c.vols[c.vols.length - 1] / c.volMa20;
      if (volRatio > th && c.ret1 > 0) return 0.9;
      if (volRatio > th && c.ret1 < 0) return -0.9;
      return 0;
    }},
  { key: 'price_volume', name: '量价齐升', cat: '量价', signal(c) {
      if (!c.volMa5) return 0;
      const lastVol = c.vols[c.vols.length - 1];
      if (lastVol > c.volMa5 && c.price > (c.ma5 || c.price)) return 0.7;
      if (lastVol > c.volMa5 && c.price < (c.ma5 || c.price)) return -0.7;
      return 0;
    }},
  { key: 'new_high', name: '突破前高追涨', cat: '动量', signal(c, p) {
      const n = p.n || 20;                 // 回看周期 10~30
      if (c.closes.length < n) return 0;
      const prevHigh = Math.max.apply(null, c.closes.slice(-n, -1));
      return c.price > prevHigh ? 0.8 : 0;
    }},

  // === 反转 / 形态 ===
  { key: 'kdj', name: 'KDJ 随机指标', cat: '反转', signal(c, p) {
      const lo = p.lo || 20, hi = p.hi || 80;
      if (c.kdj.j < lo) return 0.7;
      if (c.kdj.j > hi) return -0.7;
      return 0;
    }},
  { key: 'macd_diverge', name: 'MACD 背离反转', cat: '反转', signal(c, p) {
      const n = p.n || 30;                 // 背离回看 20~40
      if (c.closes.length < n + 1) return 0;
      const prevLow = Math.min.apply(null, c.closes.slice(-n, -1));
      // 价格创新低但 MACD _hist 未新低 → 底背离买入
      if (c.price <= prevLow && c.macd.hist > -0.5) return 0.8;
      const prevHigh = Math.max.apply(null, c.closes.slice(-n, -1));
      if (c.price >= prevHigh && c.macd.hist < 0.5) return -0.8;
      return 0;
    }},
  { key: 'reverse', name: '逆势反转（连续同向后反向）', cat: '反转', signal(c, p) {
      const n = p.n || 4;
      if (c.closes.length < n + 1) return 0;
      let up = 0;
      for (let i = c.closes.length - n; i < c.closes.length; i++) if (c.closes[i] > c.closes[i - 1]) up++;
      if (up === n) return -0.7;   // 连续涨 → 反手卖
      if (up === 0) return 0.7;    // 连续跌 → 反手买
      return 0;
    }},

  // === 情绪 / 特殊 ===
  { key: 'limit_up_chase', name: '打板（追涨停）', cat: '情绪', signal(c, p) {
      const gap = (p.gap || 0.01);         // 距涨停多少才追
      if (c.limitUp && c.price >= c.limitUp - gap) return 1; // 封涨停追买
      return 0;
    }},
  { key: 'limit_down_buy', name: '跌停抄底', cat: '情绪', signal(c, p) {
      const gap = (p.gap || 0.01);
      if (c.limitDown && c.price <= c.limitDown + gap) return 0.9;
      return 0;
    }},
  { key: 'dca', name: '定投（每 N 期定额买入）', cat: '情绪', signal(c, p) {
      const period = p.period || 10;
      return (c.day % period === 0) ? 0.5 : 0;
    }},
  { key: 'noise', name: '随机情绪交易', cat: '情绪', signal(c, p) {
      // 用价格与机器人种子生成伪随机倾向，模拟无规律的散户
      const seed = (p.seed || 1) + c.day * 7 + Math.floor(c.price * 100);
      const r = (Math.sin(seed) + 1) / 2; // 0..1
      if (r > 0.72) return 0.6;
      if (r < 0.28) return -0.6;
      return 0;
    }},
];

// 每个机器人独立参数：同一策略的不同机器人阈值/周期各不相同，形成真正的差异化群体。
// seed 为机器人唯一序号；返回对象按策略 key 生成专属随机参数。
function defaultParams(key, seed) {
  const s = seed || 1;
  const p = { seed: s };
  switch (key) {
    case 'ma_cross': {
      const f = Math.round(jitterRand(s, 3, 9, 1));
      let sl = Math.round(jitterRand(s, 15, 41, 2));
      if (sl <= f) sl = f + 10;
      p.fast = f; p.slow = sl; break;
    }
    case 'macd_cross': p.th = jitterRand(s, 0, 0.03, 3); break;
    case 'ma_deviation': p.k = jitterRand(s, 4, 14, 4); break;
    case 'trend_follow': p.strength = jitterRand(s, 0.3, 0.7, 5); break;
    case 'boll_revert': p.mult = jitterRand(s, 1.6, 2.4, 6); p.k = jitterRand(s, 0.25, 0.55, 7); break;
    case 'rsi_revert': {
      const lo = jitterRand(s, 20, 34, 8);
      p.lo = Math.round(lo); p.hi = 100 - p.lo; p.str = jitterRand(s, 0.6, 0.95, 9); break;
    }
    case 'keltner_revert': p.mult = jitterRand(s, 1.6, 2.6, 10); break;
    case 'zscore': p.th = jitterRand(s, 1.5, 2.5, 11); break;
    case 'grid': p.step = jitterRand(s, 0.012, 0.03, 12); p.k = jitterRand(s, 0.18, 0.35, 13); break;
    case 'rsi6_revert': {
      const lo = jitterRand(s, 8, 22, 14);
      p.lo = Math.round(lo); p.hi = 100 - p.lo; break;
    }
    case 'momentum': p.k = jitterRand(s, 8, 18, 15); break;
    case 'roc': p.k = jitterRand(s, 12, 26, 16); break;
    case 'boll_breakout': p.sq = jitterRand(s, 0.008, 0.016, 17); break;
    case 'volume_breakout': p.th = jitterRand(s, 1.2, 2.0, 18); break;
    case 'new_high': p.n = Math.round(jitterRand(s, 10, 30, 19)); break;
    case 'kdj': {
      const lo = jitterRand(s, 12, 26, 20);
      p.lo = Math.round(lo); p.hi = 100 - p.lo; break;
    }
    case 'macd_diverge': p.n = Math.round(jitterRand(s, 20, 40, 21)); break;
    case 'reverse': p.n = Math.round(jitterRand(s, 3, 6, 22)); break;
    case 'limit_up_chase': p.gap = jitterRand(s, 0.005, 0.02, 23); break;
    case 'limit_down_buy': p.gap = jitterRand(s, 0.005, 0.02, 24); break;
    case 'dca': p.period = Math.round(jitterRand(s, 4, 12, 25)); break;
    case 'turtle': p.band = jitterRand(s, 0, 0.3, 26); break;
    default: break;
  }
  return p;
}

function getStrategy(key) { return STRATEGIES.find((s) => s.key === key); }
function keys() { return STRATEGIES.map((s) => s.key); }

/** 对某策略求信号，返回 [-1,1] */
function signal(strategyKey, ctx, params) {
  const s = getStrategy(strategyKey);
  if (!s) return 0;
  try { return clamp(s.signal(ctx, params || {})); } catch (e) { return 0; }
}

module.exports = {
  STRATEGIES, indicators, signal, keys, getStrategy, defaultParams,
};
