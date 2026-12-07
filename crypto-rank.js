// 虚拟币合约 · 高手排行榜：纯计算（不碰数据库，方便单测）
//
// 口径（对玩家可解释、且不会被浮动盈亏带偏）：
//   1) 只统计「已平仓」的交割单（status = closed / liquidated），未平仓的浮盈亏不参与排名；
//      理由：浮动盈亏每 2 秒随行情跳动，若计入，榜单会在开仓瞬间大起大落，也容易被
//      「开一笔大仓不动」刷上去。
//   2) 收益率 = 累计已实现盈亏 ÷ 累计投入保证金 × 100%。
//      用「按保证金加权」而不是「每笔收益率取平均」：一笔 1 分 100× 翻倍和一笔 100 分 1× 翻倍，
//      对账户的真实影响差 100 倍，简单平均会把小单的运气放大成榜首。
//   3) 盈利积分 = 累计已实现盈亏（欢乐分，正负都算）。
//   4) 至少 1 笔交割单才上榜；榜单固定取前 20，并列时依次按「盈利更高 → 交易更多 → 编号更小」排，
//      保证同一份数据每次排序结果一致（不会出现两个人来回换位）。

const MIN_TRADES = 1;
const MAX_ROWS = 20;
const TRADER_MAX_HISTORY = 100;

function toInt(v, min) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return min || 0;
  return n < (min || 0) ? (min || 0) : n;
}

// 把云端聚合行规整成前端可直接用的结构（含派生指标）
function normalize(row) {
  const r = row || {};
  const trades = toInt(r.trades, 0);
  const wins = Math.min(trades, toInt(r.wins, 0));
  const pnlChips = Math.round(Number(r.pnlChips) || 0);
  const marginChips = toInt(r.marginChips, 0);
  // 收益率保留两位小数；分母为 0 视为 0（理论上不会出现：保证金至少 1 分）
  const roi = marginChips > 0 ? Math.round((pnlChips / marginChips) * 10000) / 100 : 0;
  return {
    accountId: toInt(r.accountId, 0),
    nickname: String(r.nickname == null ? '' : r.nickname).slice(0, 24),
    trades,
    wins,
    pnlChips,
    marginChips,
    roi,
    winRate: trades > 0 ? Math.round((wins / trades) * 1000) / 10 : 0,
    lastAt: Math.round(Number(r.lastAt) || 0),
  };
}

// 全量排序（含名次）；tab: 'roi' 收益率榜 | 'profit' 盈利积分榜
function rankAll(rows, tab) {
  const byProfit = tab === 'profit';
  const list = (Array.isArray(rows) ? rows : [])
    .map(normalize)
    .filter((x) => x.accountId > 0 && x.trades >= MIN_TRADES);
  list.sort((a, b) => {
    const d = byProfit ? (b.pnlChips - a.pnlChips) : (b.roi - a.roi);
    if (d) return d;
    if (!byProfit && b.pnlChips !== a.pnlChips) return b.pnlChips - a.pnlChips;
    if (b.trades !== a.trades) return b.trades - a.trades;
    return a.accountId - b.accountId;
  });
  return list.map((x, i) => Object.assign({ rank: i + 1 }, x));
}

// 榜单切片 + 我的名次（me 不在前 20 时前端也能显示「我的排名」）
function board(rows, tab, limit, myAccountId) {
  const key = tab === 'profit' ? 'profit' : 'roi';
  const all = rankAll(rows, key);
  // limit：未传/非法 → 20；传了则取 1–20。注意不能拿 20 当「最小值」去夹，否则 limit=5 会被抬成 20。
  const n = Math.floor(Number(limit));
  const cap = Math.min(Number.isFinite(n) && n > 0 ? n : MAX_ROWS, MAX_ROWS);
  const me = myAccountId ? (all.find((x) => x.accountId === Number(myAccountId)) || null) : null;
  return { tab: key, total: all.length, limit: cap, rows: all.slice(0, cap), me };
}

module.exports = { MIN_TRADES, MAX_ROWS, TRADER_MAX_HISTORY, normalize, rankAll, board };
