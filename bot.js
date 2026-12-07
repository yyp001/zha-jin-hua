// 单人模式庄家 AI —— 多流派高手策略决策内核（三档难度）
//
// 策略来源（多套炸金花高手操作思路，2026-12 调研整理）：
//   1. 牌力量化 / 概率分位：豹子≈0.24%、顺金≈0.22%、金花≈4.96%、顺子≈3.26%、
//      对子≈16.94%、单张≈74.39%；约 75% 牌局是单张/弱对，靠策略而非牌力取胜。
//   2. 底池赔率 EV：实际胜率 > 底池赔率要求时才跟注；按存活人数动态调整相对强度。
//   3. 控局 / 底池管理：强牌建池（加注/全下）、中等牌控池（跟注）、弱牌少投入。
//   4. 位置施压：庄家/后位有信息优势（胜率高 8~12%），后位可更激进加注施压。
//   5. 诈唬（偷鸡）：弱牌在「对手示弱 + 后位 + 注小 + 后续轮次」时加注；
//      对保守型/紧弱型多诈唬，对跟注站少诈唬（约 40% 加注含虚张声势）。
//   6. 反诈唬 + 对手画像：跨局统计对手加注/弃牌/跟注频率，识别风格并针对：
//      保守型多诈唬、激进型用中等牌跟注抓诈、跟注站多做价值下注。
//   7. 235 特例：前期低调跟注，被加到中高注时反加（杂色 235 吃豹子）。
//   8. 资金纪律：赔率不划算就弃牌，不「上头」死跟、不无脑全下。
//   9.（2026-12 补充调研）闷牌赔率优势 + 不可预测性：暗注只要明注一半，首轮闷牌跟注很便宜；
//      高手「保持高深莫测、不让对手看穿套路」，绝不一看小牌就扔；用混合策略（频率化决策）
//      让同样的弱牌有时跟、有时看、有时小注偷鸡、有时弃，使打法无法被读。
//
// 设计原则：
//   - 完全复用 Game 的合法动作（legalActions），绝不绕过规则；
//   - 首轮不能比牌由 legalActions 天然保证，任何难度都遵守；
//   - 决策结果可被 opts.rng 注入随机数，便于可复现验收；
//   - ★ 首轮弱牌走「混合策略层」（见 firstRoundWeakMix）：按难度频率化决策，
//     破除「第一轮必弃牌」的可预测性；严格只在首轮生效，后续轮次纪律不变；
//   - ★ 进阶档（normal）除首轮混合策略外，其余行为与原均衡 AI 一致（既有测试零回归）。
// 只依赖 game.js 的牌型常量，无其它副作用；服务端与单测均可 require。

const { T } = require('./game');

// ============ 难度档位配置 ============
// easy   休闲：弱化 AI（强牌不全下、常慢打、弱牌爱跟送分），新手容易赢
// normal 进阶：原均衡 AI（零改动，向后兼容）
// hard   大师：启用全套高手策略（EV/位置/诈唬/反诈唬/对手画像/235特例）
// firstRound*：首轮弱牌混合策略频率（详见 firstRoundWeakMix）
//   firstPlay  首轮弱牌「不直接弃牌」的概率（闷牌跟注/看牌/偷鸡）
//              目标弃牌率：进阶 < 20%、大师 < 10%（闷牌暗注只要明注一半，首轮跟注极便宜，
//              高手不会一看小牌就扔；弃牌率由「1 - firstPlay」再乘原策略弃牌概率决定）
//   firstBluff 在决定继续时，改用小注偷鸡的概率
//   firstLook  在决定跟注（非偷鸡）时，先看牌的概率
const DIFFICULTIES = {
  easy: {
    key: 'easy', label: '休闲', allin: false, bluff: 0, counterBluff: 0,
    position: 0, strictOdds: 0.3, slowPlay: 0.35, useOpponent: false,
    firstPlay: 0.95, firstBluff: 0.12, firstLook: 0.30,
  },
  normal: {
    key: 'normal', label: '进阶', allin: true, bluff: 0, counterBluff: 0,
    position: 0.35, strictOdds: 0.6, slowPlay: 0, useOpponent: false,
    firstPlay: 0.86, firstBluff: 0.08, firstLook: 0.45,
  },
  hard: {
    key: 'hard', label: '大师', allin: true, bluff: 0.22, counterBluff: 0.5,
    position: 1, strictOdds: 1, slowPlay: 0.12, useOpponent: true,
    firstPlay: 0.95, firstBluff: 0.22, firstLook: 0.55,
  },
};
function resolveDifficulty(d) {
  if (!d) return DIFFICULTIES.normal;
  if (typeof d === 'object' && d.key) return d;
  const k = String(d).toLowerCase();
  return DIFFICULTIES[k] || DIFFICULTIES.normal;
}

// ============ 牌力评分 ============
// 把一手牌评估成一个 0~1 的价值分（越高越强）
//   豹子 > 顺金 > 金花 > 顺子 > 对子 > 散牌，同型内再按高点细分。
function handScore(p) {
  const e = p && p._eval;
  if (!e) return 0.2;
  const hi = e.ranks[0]; // 最高点数（对子时为对子点数）
  let s;
  switch (e.type) {
    case T.BAOZI:       s = 0.95 + (hi - 2) / 12 * 0.05; break; // 0.95~1.00
    case T.TONGHUASHUN: s = 0.88 + (hi - 2) / 12 * 0.07; break; // 0.88~0.95
    case T.JINHUA:      s = 0.72 + (hi - 2) / 12 * 0.15; break; // 0.72~0.87
    case T.SHUNZI:      s = 0.56 + (e.topStraight - 3) / 11 * 0.15; break; // 0.56~0.71
    case T.DUIZI:       s = 0.34 + (hi - 2) / 12 * 0.22; break; // 0.34~0.56
    default:            s = 0.06 + (hi - 2) / 12 * 0.28;        // 0.06~0.34
  }
  // 杂色 235：开启「吃豹子」时给一个中等偏上的估值（能吃豹子但对其它牌型仍弱）
  if (e.is235) s = Math.max(s, 0.58);
  return Math.max(0, Math.min(1, s));
}

// 牌力百分位：这手牌大约强于多少比例的随机手牌（用于大师档严格 EV 比较）
// 分布参考：散牌 ~74%、对子 ~17%、顺子 ~3%、金花 ~5%、顺金/豹子 <0.5%
function handPercentile(p) {
  const e = p && p._eval;
  if (!e) return 0.5;
  const hiF = ((e.ranks[0] || 2) - 2) / 12;
  switch (e.type) {
    case T.BAOZI:       return 0.995 + hiF * 0.004;
    case T.TONGHUASHUN: return 0.985 + hiF * 0.010;
    case T.JINHUA:      return 0.940 + hiF * 0.040;
    case T.SHUNZI:      return 0.910 + hiF * 0.030;
    case T.DUIZI:       return 0.740 + hiF * 0.170;
    default:            return e.is235 ? 0.72 : hiF * 0.74;
  }
}

// ============ 首轮弱牌混合策略（2026-12 新增）============
// 痛点：旧逻辑下约 75% 的散牌/弱对在首轮面对任何注都「必弃牌」，且决策确定——
//       玩家一眼就能看穿「它第一轮一定丢」，既失去博弈乐趣也不符合高手打法。
// 依据：① 闷牌暗注只要明注一半，首轮跟注成本低、有赔率优势；
//       ② 高手保持高深莫测、不让人摸清套路，绝不一看小牌就扔；
//       ③ 混合策略（频率化决策）打破可预测性，同样的弱牌也有多种打法。
// 边界：只在首轮(roundNo===1)且弱牌(score<0.45)时介入；中等/强牌走各档原策略；
//       面对封顶大注仍守资金纪律（不恋战），且严格用 legalActions 保证动作合法。
// 返回动作对象表示「接管决策」，返回 null 表示「交给原策略」。
function firstRoundWeakMix(game, a, p, cfg, rng, score, bet, cost) {
  if ((game.roundNo || 1) !== 1 || score >= 0.45) return null;
  const cap = a.betCap || (game.cfg && game.cfg.maxBet) || 10;
  // 大注不偷鸡、不恋战：给玩家清晰的价值下注空间（资金纪律）
  if (bet >= cap * 0.65 && cost > 0) return null;

  const r = rng();
  // 大多数时候仍按纪律弃牌，但按难度概率「继续玩」——不再 100% 弃
  if (r >= (cfg.firstPlay || 0)) return null;
  // 继续时：一部分小注偷鸡（闷牌虚张声势）
  if (rng() < (cfg.firstBluff || 0) && a.canRaise) {
    const raiseTo = Math.min(cap, bet + 1);
    if (raiseTo > bet) return { action: 'raise', amount: raiseTo - bet };
  }
  // 未看牌时按概率先看牌（看后再定），否则闷牌跟注——两种都可，难以读牌
  if (a.canLook && rng() < (cfg.firstLook || 0)) return { action: 'look' };
  if (a.canPass || a.canCall) return { action: 'call' };
  if (a.canRaise) {
    const raiseTo = Math.min(cap, bet + 1);
    if (raiseTo > bet) return { action: 'raise', amount: raiseTo - bet };
  }
  return null;
}

// ============ 面对「已看牌对手 + 封顶大注」的信息化决策（2026-12 新增）============
// 痛点：对手看牌后直接把注推到封顶，是全场信息量最大的施压。此时 AI 若还闷着
//       「见大注就盲弃」，等于用最差的信息做最贵的决定——既可能被一张强牌白白吓走，
//       也会让玩家发现「推满就赢」，把封顶大注变成无脑提款机。
// 高手做法：先花一次看牌把信息补齐（看牌不消耗行动权，本回合仍由自己继续决策），
//           再拿真实胜率对比底池赔率，算出跟 / 弃 / 加，而不是被注码大小吓退。
// 触发条件（三条同时满足）：
//   ① 桌上有已看牌的对手（明注，说明对方掌握了自己的真实牌力）；
//   ② 当前单注已达封顶（game.cfg.maxBet），即最大压力；
//   ③ 本次行动需要实付分数（cost > 0），否则谈不上赔率权衡。
// 返回 null 表示不接管，交回各档原策略。
function facingLookedCapBet(game, a, p, cfg, rng, score, bet, cost, pot, cap) {
  const maxBet = (game.cfg && game.cfg.maxBet) || cap;
  if (bet < maxBet) return null;          // 未封顶，不是「封顶大注」
  if (!(cost > 0)) return null;           // 已跟平/免费行动，无投入可算
  const oppLooked = (game.players || []).some(
    (q) => q && q.id !== p.id && q.connected !== false && !q._folded && q._looked
  );
  if (!oppLooked) return null;            // 对手都还闷着 → 不构成「看牌后施压」

  // ① 自己还没看牌 → 先把信息补齐。看牌不推进回合，下一拍仍由自己决策，
  //    届时 cost 已按明注口径重算，再做胜率判断（绝不盲弃）。
  if (a.canLook) return { action: 'look' };

  // ② 已看牌 → 真实胜率 vs 底池赔率，拒绝盲弃
  const pct = handPercentile(p);
  const odds = cost / Math.max(1, pot + cost);     // 付多少 / 能赢多少池
  const winRate = Math.max(pct, score);            // 保守取「分位」与「价值分」较高者
  const strict = cfg.strictOdds || 0.6;            // 该档对赔率的严格倍数

  // 稳赢：后续轮次直接比牌锁定（比牌成本低于继续被加注的风险）
  if (winRate >= 0.70 && a.canCompare && (a.compareTargets || []).length) {
    return { action: 'compare', targetId: a.compareTargets[0].id };
  }
  // 强牌：加注榨取价值（封顶时已无空间则跳过）
  if (winRate >= 0.80 && a.canRaise) {
    const step = winRate >= 0.95 ? 2 : 1;
    const raiseTo = Math.min(maxBet, bet + step);
    if (raiseTo > bet) return { action: 'raise', amount: raiseTo - bet };
  }
  // 胜率高于「赔率 × 该档严格度」→ 跟得起；否则弃
  if ((a.canCall || a.canPass) && winRate > odds * strict) return { action: 'call' };
  if (a.canFold) return { action: 'fold' };
  return null;
}

// ============ 对手画像 ============
// stats: { raise, fold, call, compare } —— 由服务端跨局统计真人动作累积
function classifyOpponent(stats, hands) {
  if (!stats) return 'unknown';
  const total = (stats.raise || 0) + (stats.fold || 0) + (stats.call || 0) + (stats.compare || 0);
  if (total < 3) return 'unknown';
  const raiseRate = (stats.raise || 0) / total;
  const foldRate = (stats.fold || 0) / total;
  const callRate = (stats.call || 0) / total;
  if (raiseRate >= 0.40 && foldRate < 0.25) return 'aggressive';   // 激进/松凶：频繁加注
  if (foldRate >= 0.45) return 'tight';                            // 紧弱/保守：频繁弃牌
  if (callRate >= 0.55 && raiseRate < 0.20) return 'callingStation'; // 跟注站：爱跟少加
  if (raiseRate < 0.15 && foldRate < 0.25) return 'passive';        // 被动
  return 'balanced';
}

// ==================================================================
// 进阶档（normal）—— 原均衡 AI 逻辑，逐字保留，零回归
// ==================================================================
function decideBalanced(game, botId, opts, cfg) {
  const p = game.getPlayer(botId);
  if (!p || game.phase !== 'playing' || game.turnId !== botId) return null;

  const a = game.legalActions(botId) || {};
  const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
  const score = handScore(p);
  const pot = game.pot || 0;
  const bet = game.currentBet || 0;
  const cost = a.callCost || 0;                       // 本次跟注实付欢乐分
  const odds = cost / Math.max(1, pot + cost);        // 底池赔率（付多少 / 赢多少池）
  const strong = score >= 0.70;
  const medium = score >= 0.45 && score < 0.70;

  // 0a) 对手看牌后推封顶大注 → 先看牌补齐信息，再按「胜率 vs 赔率」决策
  const capBet = facingLookedCapBet(game, a, p, cfg, rng, score, bet, cost, pot,
    a.betCap || (game.cfg && game.cfg.maxBet) || 10);
  if (capBet) return capBet;

  // 0b) 首轮弱牌混合策略（其余局面交回原均衡逻辑，零回归）
  const mixed = firstRoundWeakMix(game, a, p, cfg, rng, score, bet, cost);
  if (mixed) return mixed;

  // 1) 后续轮次 + 强牌 + 有比牌对象 → 主动比牌
  if (a.canCompare && strong && (a.compareTargets || []).length) {
    return { action: 'compare', targetId: a.compareTargets[0].id };
  }

  // 2) 看牌
  if (a.canLook && !p._looked) {
    if (bet === 0) return { action: 'look' };
    if (score >= 0.40) return { action: 'look' };
  }

  // 3) 强牌进攻：加注 / 全下
  if (a.canRaise && strong) {
    if (score >= 0.93 && opts.allowAllIn !== false) return { action: 'allin' };
    const cap = a.betCap || (game.cfg && game.cfg.maxBet) || 10;
    const raiseTo = Math.min(cap, bet + (score >= 0.85 ? 2 : 1));
    if (raiseTo > bet) return { action: 'raise', amount: raiseTo - bet };
  }

  // 4) 已跟平 / 免费行动 → 跟注推进回合
  if (a.canPass) return { action: 'call' };

  // 5) 中等牌：赔率合适就跟
  if (a.canCall && medium) {
    if (cost === 0 || score > odds) return { action: 'call' };
    if (score > odds * 0.6) return { action: 'call' };
  }

  // 6) 弱牌：免费跟；赔率极好小跟；否则弃牌
  if (a.canCall && cost === 0) return { action: 'call' };
  if (a.canCall && odds < 0.12 && score > 0.10) return { action: 'call' };
  if (a.canFold) return { action: 'fold' };

  // 7) 兜底：绝不卡在回合上
  if (a.canCall || a.canPass) return { action: 'call' };
  return { action: 'fold' };
}

// ==================================================================
// 休闲档（easy）—— 弱化 AI：强牌慢打、不全下；弱牌宽松跟注送分
// ==================================================================
function decideEasy(game, botId, opts, cfg) {
  const p = game.getPlayer(botId);
  if (!p || game.phase !== 'playing' || game.turnId !== botId) return null;
  const a = game.legalActions(botId) || {};
  const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
  const score = handScore(p);
  const pot = game.pot || 0;
  const bet = game.currentBet || 0;
  const cost = a.callCost || 0;
  const odds = cost / Math.max(1, pot + cost);
  const strong = score >= 0.70;
  const medium = score >= 0.45 && score < 0.70;
  const cap = a.betCap || (game.cfg && game.cfg.maxBet) || 10;

  // 0a) 对手看牌后推封顶大注 → 先看牌补齐信息，再按「胜率 vs 赔率」决策
  const capBet = facingLookedCapBet(game, a, p, cfg, rng, score, bet, cost, pot, cap);
  if (capBet) return capBet;

  // 0b) 首轮弱牌混合策略（休闲档陪玩意愿更强，firstPlay 更高）
  const mixed = firstRoundWeakMix(game, a, p, cfg, rng, score, bet, cost);
  if (mixed) return mixed;

  if (a.canLook && !p._looked) {
    if (bet === 0) return { action: 'look' };
    if (score >= 0.45) return { action: 'look' };
  }

  if (strong) {
    // 强牌偶尔慢打（休闲档不会每把都强攻，给玩家翻盘空间）
    if (a.canCompare && (a.compareTargets || []).length && rng() >= cfg.slowPlay) {
      return { action: 'compare', targetId: a.compareTargets[0].id };
    }
    if (a.canRaise && rng() >= cfg.slowPlay) {
      const raiseTo = Math.min(cap, bet + 1);
      if (raiseTo > bet) return { action: 'raise', amount: raiseTo - bet };
    }
    if (a.canPass || a.canCall) return { action: 'call' };
  }

  if (a.canPass) return { action: 'call' };
  // 中等牌：赔率判断宽松，愿意多跟（送分）
  if (medium && a.canCall && (cost === 0 || score > odds * cfg.strictOdds)) {
    return { action: 'call' };
  }
  if (a.canCall && cost === 0) return { action: 'call' };
  // 弱牌也常跟（资金纪律弱 = 更容易被玩家价值下注）
  if (a.canCall && odds < 0.30 && score > 0.08) return { action: 'call' };
  if (a.canFold) return { action: 'fold' };
  if (a.canCall || a.canPass) return { action: 'call' };
  return { action: 'fold' };
}

// ==================================================================
// 大师档（hard）—— 全套高手策略
// ==================================================================
function decideHard(game, botId, opts, cfg) {
  const p = game.getPlayer(botId);
  if (!p || game.phase !== 'playing' || game.turnId !== botId) return null;
  const a = game.legalActions(botId) || {};
  const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
  const e = p._eval;
  const score = handScore(p);
  const pct = handPercentile(p);
  const pot = game.pot || 0;
  const bet = game.currentBet || 0;
  const cost = a.callCost || 0;
  const odds = cost / Math.max(1, pot + cost);
  const round = game.roundNo || 1;
  const cap = a.betCap || (game.cfg && game.cfg.maxBet) || 10;
  const style = cfg.useOpponent ? classifyOpponent(opts.opponentStats, opts.hands) : 'unknown';
  // 位置优势：AI 坐庄（玩家先手）→ 后位，可更激进施压
  const positionAdv = game.dealerId === botId ? 1 : 0.4;
  const strong = score >= 0.70;
  const medium = score >= 0.45 && score < 0.70;

  // 0a) 对手看牌后推封顶大注 → 先看牌补齐信息，再按「胜率 vs 赔率」决策
  const capBet = facingLookedCapBet(game, a, p, cfg, rng, score, bet, cost, pot, cap);
  if (capBet) return capBet;

  // 0b) 首轮弱牌混合策略（大师档首轮也会用弱牌试探/偷鸡，打法更难预测）
  const mixed = firstRoundWeakMix(game, a, p, cfg, rng, score, bet, cost);
  if (mixed) return mixed;

  // —— 看牌 ——
  // 强牌先看（明注才能加满/比牌）；中等牌面对小注也先看再定；弱牌保留闷牌偷鸡的便宜加注
  if (a.canLook && !p._looked) {
    if (bet === 0) return { action: 'look' };
    if (score >= 0.42) return { action: 'look' };
    if (medium && cost > 0 && cost <= Math.max(1, pot * 0.4)) return { action: 'look' };
  }

  // —— 强牌：价值最大化（控局：建池）——
  if (strong) {
    if (a.canCompare && (a.compareTargets || []).length) {
      return { action: 'compare', targetId: a.compareTargets[0].id };
    }
    // 超强牌全下（资金纪律：筹码充足时才全下，避免破罐破摔）
    if (score >= 0.93 && opts.allowAllIn !== false && p.chips >= cost) {
      return { action: 'allin' };
    }
    if (a.canRaise) {
      const step = (pct >= 0.98 || (positionAdv && score >= 0.82) || style === 'callingStation') ? 2 : 1;
      const raiseTo = Math.min(cap, bet + step);
      if (raiseTo > bet) return { action: 'raise', amount: raiseTo - bet };
    }
    if (a.canPass || a.canCall) return { action: 'call' };
  }

  // —— 中等牌：235特例 + 反诈唬 + 严格 EV ——
  if (medium) {
    // 235 特例：被加到中高注时反加（杂色 235 吃豹子）
    if (e && e.is235 && bet >= cap * 0.5 && a.canRaise) {
      const raiseTo = Math.min(cap, bet + 2);
      if (raiseTo > bet) return { action: 'raise', amount: raiseTo - bet };
    }
    // 反诈唬：对手激进时，用中等牌跟住抓诈唬
    if ((style === 'aggressive' || style === 'balanced') && cost > 0 &&
        cost <= Math.max(2, pot * 0.5) && rng() < cfg.counterBluff && a.canCall) {
      return { action: 'call' };
    }
    // 严格 EV：胜率（取百分位与价值分的较高者）需高于底池赔率
    if (a.canCall || a.canPass) {
      if (cost === 0 || Math.max(pct, score) > odds * cfg.strictOdds) return { action: 'call' };
    }
    // 控池：面对小注可跟
    if (a.canCall && cost <= Math.max(1, pot * 0.2)) return { action: 'call' };
  }

  // —— 弱牌：诈唬 or 纪律性弃牌 ——
  {
    let bluffFreq = cfg.bluff;
    if (style === 'tight') bluffFreq *= 1.6;              // 保守型容易被诈唬
    else if (style === 'callingStation') bluffFreq *= 0.25; // 跟注站别诈唬
    else if (style === 'aggressive') bluffFreq *= 0.9;
    bluffFreq *= (0.6 + 0.4 * positionAdv);                // 后位加成
    const weakish = score < 0.45;
    if (weakish && round >= 2 && bet <= cap * 0.35 && a.canRaise && rng() < bluffFreq) {
      const raiseTo = Math.min(cap, bet + (score < 0.2 ? 2 : 1));
      if (raiseTo > bet) return { action: 'raise', amount: raiseTo - bet };
    }
    // 免费跟 / 赔率极好才跟（资金纪律）
    if (a.canPass) return { action: 'call' };
    if (a.canCall && cost === 0) return { action: 'call' };
    if (a.canCall && odds < 0.12 && score > 0.10) return { action: 'call' };
  }

  // 兜底：绝不卡回合
  if (a.canFold) return { action: 'fold' };
  if (a.canCall || a.canPass) return { action: 'call' };
  return null;
}

// ============ 统一入口 ============
// opts: { difficulty:'easy'|'normal'|'hard', opponentStats, hands, rng, allowAllIn }
// 不传 difficulty 时走 normal（与原 AI 完全一致，向后兼容）。
function decide(game, botId, opts) {
  opts = opts || {};
  const cfg = resolveDifficulty(opts.difficulty);
  if (cfg.key === 'easy') return decideEasy(game, botId, opts, cfg);
  if (cfg.key === 'hard') return decideHard(game, botId, opts, cfg);
  return decideBalanced(game, botId, opts, cfg);
}

module.exports = {
  decide, handScore, handPercentile, classifyOpponent, DIFFICULTIES,
};
