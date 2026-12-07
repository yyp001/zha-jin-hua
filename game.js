// 炸金花（江油民间版 V1.0）核心逻辑
// 牌型：豹子 > 顺金(同花顺) > 金花(同花) > 顺子 > 对子 > 散牌
// 特殊：杂色 2/3/5 只对豹子生效（可配置开启），通吃所有豹子，对其余牌型仍是最小散牌
// 盲注/明注：用「单位(units)」模型处理暗明差异，实际扣欢乐分按 cost 倍率

const SUITS = ['spade', 'heart', 'club', 'diamond']; // 黑桃>红桃>梅花>方块（平局比花色用）
const SUIT_VALUE = { spade: 4, heart: 3, club: 2, diamond: 1 };
const SUIT_SYMBOL = { spade: '♠', heart: '♥', club: '♣', diamond: '♦' };
const RANK_CHAR = { 14: 'A', 13: 'K', 12: 'Q', 11: 'J', 10: '10', 2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9' };

// 牌型编号（数值越大越强）
const T = { SANPAI: 1, DUIZI: 2, SHUNZI: 3, JINHUA: 4, TONGHUASHUN: 5, BAOZI: 6 };

function createDeck() {
  const deck = [];
  for (const s of SUITS) for (let r = 2; r <= 14; r++) deck.push({ rank: r, suit: s });
  return deck;
}

function shuffle(deck) {
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

// 评估一手牌，返回 { type, ranks(降序,用于比点), isFlush, isStraight, topStraight,
//                     is235(杂色235), suits(降序对应), cat }
function evaluate(cards) {
  const ranks = cards.map((c) => c.rank).sort((a, b) => b - a); // 降序
  const suits = cards.map((c) => c.suit);
  const isFlush = suits.every((s) => s === suits[0]);

  // 顺子判定（A 可作最小：A-2-3；KA2 不算）
  const uniq = [...new Set(ranks)];
  let isStraight = false;
  let topStraight = 0;
  if (uniq.length === 3) {
    const rs = [...ranks].sort((a, b) => a - b);
    if (rs[2] - rs[0] === 2 && rs[1] - rs[0] === 1) {
      isStraight = true;
      topStraight = rs[2];
    } else if (rs[0] === 2 && rs[1] === 3 && rs[2] === 14) {
      isStraight = true;
      topStraight = 3; // A23 最小顺子，顶张记为 3
    }
  }

  const isBaozi = uniq.length === 1;
  const isDuizi = uniq.length === 2;
  // 杂色 235：点数集合为 {2,3,5} 且三张花色互不相同
  const is235 = new Set(ranks).size === 3 && ranks.includes(2) && ranks.includes(3) && ranks.includes(5) &&
    new Set(suits).size === 3;

  let type;
  if (isBaozi) type = T.BAOZI;
  else if (isStraight && isFlush) type = T.TONGHUASHUN;
  else if (isFlush) type = T.JINHUA;
  else if (isStraight) type = T.SHUNZI;
  else if (isDuizi) type = T.DUIZI;
  else type = T.SANPAI;

  // 对子：把对子点数放前，踢脚放后，便于字典序比较
  let cmpRanks = ranks;
  if (isDuizi) {
    const cnt = {};
    ranks.forEach((r) => (cnt[r] = (cnt[r] || 0) + 1));
    const pairRank = Object.keys(cnt).find((r) => cnt[r] === 2);
    const kicker = Object.keys(cnt).find((r) => cnt[r] === 1);
    cmpRanks = [Number(pairRank), Number(pairRank), Number(kicker)];
  } else if (isStraight) {
    // 顺子比顶张；A23 顶张记为 3，需特殊处理
    if (topStraight === 3) cmpRanks = [3, 3, 2];
    else cmpRanks = ranks;
  }

  return {
    type,
    ranks: cmpRanks,        // 降序比较序列
    suits: suits.slice(),  // 原序，比花色用
    isStraight,
    topStraight,
    isFlush,
    isBaozi,
    is235,
  };
}

  // 比较两手牌：a 胜返回 >0，b 胜返回 <0，平返回 0
  function compareHands(a, b, cfg = {}) {
    const f = cfg && cfg.twoThreeFiveBeatsBaozi;
    // 杂色235 特例：只吃豹子（受配置开关控制）
    if (f && a.is235 && b.type === T.BAOZI) return 1;
    if (f && b.is235 && a.type === T.BAOZI) return -1;

  const ta = a.is235 ? T.SANPAI : a.type;
  const tb = b.is235 ? T.SANPAI : b.type;
  if (ta !== tb) return ta - tb;

  // 同型比点（顺子比顶张已包含在 ranks 中：顺子 ranks 为降序点数，顶张=ranks[0]）
  for (let i = 0; i < a.ranks.length; i++) {
    if (a.ranks[i] !== b.ranks[i]) return a.ranks[i] - b.ranks[i];
  }

  // 点数完全相同
  if (cfg.tieCompareSuit) {
    for (let i = 0; i < a.suits.length; i++) {
      const sa = SUIT_VALUE[a.suits[i]];
      const sb = SUIT_VALUE[b.suits[i]];
      if (sa !== sb) return sa - sb;
    }
  }
  return 0; // 完全平局（含花色也相同）→ 由调用方判发起方负
}

// 家规默认配置（对应文档「开局前必须确认的 8 个变量」，括号内为推荐默认值）
const DEFAULT_CONFIG = {
  ante: 1,                  // 底注（每人先放等量欢乐分入池）
  blindRule: 'B',           // 暗注倍数：'B' 暗=明½(默认，明注下注10分时闷牌跟注只出5分) | 'A' 暗=明2倍
  twoThreeFiveBeatsBaozi: true, // 杂色235吃豹子：开
  flowerOverStraight: true, // 金花 vs 顺子：金花大（默认）
  tieCompareSuit: false,    // 平局花色比较：关（先开者输）
  maxBet: 10,               // 明注单注封顶：10 分
  maxBetBlind: 5,           // 闷牌（暗牌）实际投入上限：5 分（口径B下可跟到 10 分的注，只出 5 分）
  maxHands: 10,             // 手数封顶：每人 10 手（单局内的下注次数）
  maxRounds: 16,            // 房间牌局数：每个房间固定打 16 局，打完即结束
  xiJin: true,              // 喜金（闷牌出豹子/顺金的彩头）：开
  xiJinPer: 1,              // 历史字段：旧版「每位对手付 N 分」的可配置金额，现已改为按牌型固定（见下）
  startChips: 200,          // 起始欢乐分
  direction: 'ccw',         // 行动顺序：逆时针（仅展示用）
};

// ===== 喜金固定彩头（2026-12 规则调整）=====
// 只有「全程闷牌」的赢家才收喜金；金额按牌型固定，不再由家规里的数值决定：
//   豹子   → 每位对手付 10 分
//   顺金   → 每位对手付 5 分（顺金 = 同花顺）
// 说明：cfg.xiJinPer 仍保留字段以兼容旧房间配置与旧测试，但结算不再读它。
const XI_JIN_PER_BAOZI = 10;
const XI_JIN_PER_TONGHUASHUN = 5;

// ===== 暗注倍数（文档第四章「暗注倍数」，开局二选一）=====
//   口径 A（通用版）：暗注 = 明注的 2 倍  → 闷牌实付系数 2
//   口径 B（部分民间局）：暗注 = 明注的一半 → 闷牌实付系数 0.5
//
// ★ 单位约定：界面上的「当前单注 X 分」与「加注 X 分」**统一是明注口径的分值**。
//   明注玩家实付 = X 分；闷牌玩家实付 = X × 系数（A→2 倍 / B→½ 倍）。
//   这样「别人看牌下注 10 分，我闷牌跟注只需 5 分」在口径 B 下天然成立。
function blindFactor(cfg) {
  return cfg.blindRule === 'A' ? 2 : 0.5;
}
// 某玩家当前的实付系数：明注恒为 1，闷牌按暗注倍数
function factorOf(cfg, looked) {
  return looked ? 1 : blindFactor(cfg);
}
// 暗注倍数的口语说法（用于提示文案）
function blindRuleName(cfg) {
  return cfg.blindRule === 'A' ? '暗 = 明 2 倍' : '暗 = 明 ½';
}

class Game {
  constructor(config = {}) {
    this.cfg = { ...DEFAULT_CONFIG, ...config };
    this.players = [];      // {id,name,chips,connected}
    this.phase = 'waiting'; // waiting | playing | showdown
    this.order = [];        // 座位顺序（玩家 id）
    this.dealerId = null;
    this.lastWinnerId = null;
    this.pot = 0;
    this.currentBet = 0;    // 当前单注（单位）
    this.turnId = null;
    this.log = [];
    this.handNumber = 0;
    this.roundNo = 1;        // 当前行动圈数（第 1 圈 = 首轮，之后为后续轮次）
    this.comparePairs = [];  // 发生过比牌的双方（互见手牌），形如 [[idA, idB], ...]
    this.lastCompare = null; // 最近一次比牌结果（供前端渲染左右 VS 画面）
    this.compareSeq = 0;     // 比牌事件序号（客户端据此判断是否为新事件）
    this.showdownInfo = null;// 摊牌结算信息（全员可见）
    this.showdownSeq = 0;    // 摊牌事件序号
    // 单人模式：锁定庄家为 AI（机器人庄家）。设置后忽略「上局赢家坐庄」逻辑，
    // 保证玩家始终是庄家下家（先行动）、AI 始终是庄家。多人模式保持 null 不受影响。
    this.dealerLock = null;
  }

  // 单人模式：锁定庄家（由服务端在创建 solo 房间后调用）
  setDealerLock(id) { this.dealerLock = id || null; if (id) this.dealerId = id; }

  addPlayer({ id, name, role, chips, pet }) {
    if (this.players.find((p) => p.id === id)) return;
    // role：大厅选中的 5 位角色之一；老客户端没传时按座位序自动分配，保证牌桌形象不重复
    const ROLES = ['fan', 'yue', 'aguo', 'xin', 'yang', 'dan', 'xiong'];
    const r = ROLES.indexOf(role) >= 0 ? role : ROLES[this.order.length % ROLES.length];
    // chips：登录用户带入账户筹码；未传（游客/旧测试）沿用房间 startChips 配置
    const start = (chips != null && Number.isFinite(Number(chips)))
      ? Math.max(0, Math.floor(Number(chips))) : this.cfg.startChips;
    // pet：商城里当前「出场」的宠物 key（2026-12-06）。没买/没召唤为 null。
    //   只影响 3D 表现，不参与发牌与结算；服务端只放行 public/pets.js 图鉴内的 key。
    const p = { id, name, role: r, chips: start, connected: true, pet: pet || null };
    // ★ 2026-12-01：房间支持「每局自由进出」。游戏进行中加入的玩家本局只旁观：
    //   _folded=true 让他不进行动序列(_nextActiveAfter)、不参与结算(_inGamePlayers)，
    //   开局循环也会跳过他（不下底注、不发明牌）；下一局 startRound() 统一清零后自动入座。
    //   这样中途进人不会打断当前牌局，也不会凭空多出一个能行动的座位。
    if (this.phase === 'playing') {
      p._folded = true;
      p._spectating = true;
      p._hand = null;
    }
    this.players.push(p);
    this.order.push(id);
    return p;
  }

  removePlayer(id) {
    const p = this.players.find((x) => x.id === id);
    if (p) p.connected = false;
    // 游戏中掉线：保留座位与欢乐分，不立即弃牌
    // （服务端有宽限期，允许玩家重连回来继续；超时才由 forceLeavePlayer 强制离场）
  }

  // 真正离场（掉线超时未重连 / 主动离开）：弃牌并离座
  forceLeavePlayer(id) {
    const p = this.players.find((x) => x.id === id);
    if (!p) return;
    p.connected = false;
    p.left = true; // ★ 永久离场标记：不再出现在房间名单与牌桌上
    if (this.phase === 'playing') {
      if (this.turnId === id) {
        this._fold(id, true);
        this._advance(); // 行动权必须推进，否则整桌会卡在掉线玩家身上
      } else if (!p._folded) {
        this._markFolded(id);
      }
    }
  }

  // 玩家重新连上：恢复 connected，允许继续参与
  reconnectPlayer(id) {
    const p = this.players.find((x) => x.id === id);
    if (!p) return false;
    p.connected = true;
    return true;
  }

  getPlayer(id) { return this.players.find((p) => p.id === id); }

  _log(s) { this.log.push(s); }

  // 打满 16 局后开启新一轮：保留玩家与欢乐分，仅把局号清零、退出结束态。
  // 由「房间内全员准备」流程调用，未打满时拒绝，避免中途重置牌局进度。
  startNewSequence() {
    if (this.phase !== 'showdown' || this.handNumber < (this.cfg.maxRounds || 16)) {
      return { ok: false, error: '本轮牌局尚未结束，不能开启新一轮' };
    }
    this.handNumber = 0;
    this.phase = 'waiting';
    this.pot = 0;
    this.currentBet = 0;
    this.lastWinnerId = null;
    this.lastCompare = null;
    this.turnId = null;
    this._log('全员准备，新一轮牌局开始');
    return { ok: true };
  }

  startRound() {
    // ★ 房间牌局数上限（默认 16 局）：打满后不再开新局，房间进入结束态。
    if (this.handNumber >= (this.cfg.maxRounds || 16)) {
      return { ok: false, error: `本房间 ${this.cfg.maxRounds || 16} 局已打完` };
    }
    const active = this.players.filter((p) => p.connected && !p.left && p.chips > 0);
    if (active.length < 2) return { ok: false, error: '至少需要 2 名有欢乐分的玩家' };

    this.handNumber++;
    this.phase = 'playing';
    this.pot = 0;
    this.currentBet = 0;
    this.lastAggressor = null;
    this.roundNo = 1;       // 首轮
    this.comparePairs = [];
    // ★ 新一局必须清空上一局的比牌结果：否则 getState 会把旧 lastCompare 继续下发，
    //   前端（app.js 的 lastCompareSeq / table3d.js 的 prevCompareSeq，新客户端均为 0）
    //   会把「上一局的比牌」误判成「本局新发生的比牌」，在任意一次广播（例如全下后
    //   下家点跟注）时弹出比牌 VS 画面并播放比牌动作/语音 —— 即「跟注却触发比牌效果」。
    //   compareSeq 保持单调递增（不回退），避免新客户端把旧 seq 当成新事件。
    this.lastCompare = null;
    this.log = [];
    this._log(`第 ${this.handNumber} 局开始，底注 ${this.cfg.ante}`);
    // 庄家：单人模式锁定为 AI；多人模式首局随机、之后上局赢家坐庄
    if (this.dealerLock) {
      this.dealerId = this.dealerLock;
    } else if (!this.dealerId || !this.getPlayer(this.dealerId) || !this.getPlayer(this.dealerId).connected) {
      this.dealerId = active[Math.floor(Math.random() * active.length)].id;
    }
    this._log(`庄家：${this.getPlayer(this.dealerId).name}`);

    // 初始化每位玩家本局状态
    for (const p of this.players) {
      if (!p.connected) { p._folded = true; continue; }
      p._folded = false;
      p._spectating = false;   // 上一局中途加入的旁观者，从本局起正式入座
      p._allIn = false;
      p._looked = false;
      // ★ 喜金资格：只看「首轮是否闷牌」。
      //   玩家在首轮结束前（还没轮到自己看牌就算闷）保持闷牌，即获得本手喜金资格；
      //   从第 2 轮起再去看牌不影响资格（用户裁定：首轮闷牌的人，后面看牌照样有喜金）。
      //   与 _looked 的区别：比牌/摊牌会把 _looked 强制置真（被动亮牌），
      //   所以资格必须用独立字段记录，不能读 _looked。
      p._everLooked = false;
      p._firstRoundBlind = null;   // null=尚未锁定，首轮结束时锁定为 true/false
      p._committedU = 0;     // 已跟到的单注档位（明注口径，全场统一刻度）
      p._committedChips = 0; // 实际已投入欢乐分（含底注）
      p._betPaid = 0;        // 下注部分实际已付（不含底注），用于暗注倍数的累计计费
      p._paidBase = 0;       // 看牌前的计费基线（已付分）
      p._baseLevel = 0;      // 看牌前的计费基线（档位）
      p._betCount = 0;
      p._acted = false;      // 自上次加注以来是否已行动
      p._actedInSweep = false; // 本圈是否已行动过（用于判定行动权是否转满一圈）
      p._hand = null;
      // 底注
      const a = Math.min(this.cfg.ante, p.chips);
      p.chips -= a;
      p._committedChips += a;
      this.pot += a;
      p._acted = true; // 下底注不算作「需响应加注」
    }

    // 发牌
    const deck = shuffle(createDeck());
    let i = 0;
    for (const p of this.players) {
      if (p._folded) continue;
      p._hand = [deck[i++], deck[i++], deck[i++]];
      p._eval = evaluate(p._hand);
    }

    // 行动从庄家下家开始
    this.turnId = this._nextActiveAfter(this.dealerId);
    this._log(`轮到 ${this.getPlayer(this.turnId).name} 行动`);
    return { ok: true };
  }

  // 座位序中的下一位可行动玩家
  // 注意：必须以「完整座位序」为基准向前找，不能先过滤掉已弃牌/全下的人，
  // 否则当前玩家刚弃牌时 indexOf 会返回 -1，导致行动权跳回第一位玩家（顺序错乱）
  // 方向：this.cfg.direction === 'cw' → 顺时针（座位序递增）；否则逆时针（递减，默认）
  _nextActiveAfter(id) {
    const seats = this.order;
    if (!seats.length) return null;
    const i = seats.indexOf(id);
    const step = this.cfg.direction === 'cw' ? 1 : -1;
    for (let k = 1; k <= seats.length; k++) {
      const idx = (i + step * k) % seats.length;
      const pid = seats[idx < 0 ? idx + seats.length : idx];
      const p = this.getPlayer(pid);
      if (p && p.connected && !p._folded && !p._allIn) return pid;
    }
    return null;
  }

  _activePlayers() {
    return this.players.filter((p) => p.connected && !p._folded);
  }

  _inGamePlayers() {
    return this.players.filter((p) => p.connected && !p._folded);
  }

  // 某玩家是否「已跟平」当前单注：
  //   - 明注玩家：committedU 追到 currentBet 即跟平
  //   - 闷牌玩家：受实付上限约束，可能到不了 currentBet（口径 A）；此时「跟到自己的封顶档位」
  //     也视为跟平（已经不能再加了），否则会永远卡在「未跟平 → 点跟注又不扣分」的死循环。
  _isSquare(p) {
    if (p._allIn) return true;
    if (p._committedU === this.currentBet) return true;
    if (!p._looked) {
      const cap = this._betCapFor(p);
      if (p._committedU >= cap) return true; // 闷牌已付满封顶
    }
    return false;
  }

  // 全员跟平（单位相等）；全下玩家豁免
  _allSquare() {
    const act = this._inGamePlayers();
    return act.length > 0 && act.every((p) => this._isSquare(p));
  }

  // 重算「最后加注者/开池者」：取仍在局中、下注单位最高者（平局取座位最前者）
  _recomputeAggressor() {
    const act = this._inGamePlayers();
    if (act.length === 0) { this.lastAggressor = null; return; }
    let best = act[0];
    for (const p of act) if (p._committedU > best._committedU) best = p;
    this.lastAggressor = best.id;
  }

  _advance() {
    // 本次行动权完成 → 标记当前行动者「本圈已行动」
    const cur = this.getPlayer(this.turnId);
    if (cur) cur._actedInSweep = true;

    // 仅剩 1 人 → 直接赢池
    if (this._inGamePlayers().length <= 1) { this._toShowdown(); return; }
    // 全员手数封顶（只能比牌/弃牌）→ 强制开牌。这是唯一的「自动收尾」条件：
    //   每人下注手数都会递增（含已跟平的跟注），转够 maxHands 手自然结算，不会无限转圈。
    const act = this._inGamePlayers();
    if (act.every((p) => p._betCount >= this.cfg.maxHands)) { this._toShowdown(); return; }
    // ★ 取消「直封」（单注封顶 + 全员跟平 → 立即摊牌）：
    //   用户明确裁定「全下 / 加注到封顶后，下家点跟注应继续跟注、不比牌」。
    //   原实现把「下家跟平」当成直封信号，导致跟注瞬间触发全局摊牌（视觉上就是比牌效果）。
    //   现在跟注永远只是跟注，行动权继续转给下家；本局由「主动比牌」或「手数封顶」收尾。
    //   同时 legalActions 放开 atCap 下的「跟注」，封顶已跟平的玩家仍有动作可点（不再只剩弃牌）。
    const nxt = this._nextActiveAfter(this.turnId);
    if (!nxt) { this._toShowdown(); return; } // 其余皆全下，无法继续行动
    // 行动权转满一圈 → 进入下一轮（第 2 轮起为文档所说「后续轮次」，才可主动比牌）
    // 触发条件必须同时满足「本圈行动过」和「已响应最近一次加注」：
    //   只看 _actedInSweep 时，A 跟注 → B 加注 → C 跟注 后行动权回到 A 会立即翻轮，
    //   A 尚未响应 B 的加注就进下一轮，把「补差价」错记成「新一轮全额」。
    const np = this.getPlayer(nxt);
    if (np && np._actedInSweep && np._acted) {
      // ★ 首轮结束、即将翻到第 2 轮：此刻锁定每个人的「首轮闷牌」资格。
      //   首轮期间没主动看牌 = 闷牌 → 拿到喜金资格，之后（第 2 轮起）再看牌也不影响。
      if (this.roundNo === 1) this._lockFirstRoundBlind();
      this.roundNo++;
      // ★ 新一轮必须重新起算「本轮下注进度」：
      //   炸金花的计费口径是「每轮每人各付一次当前单注」，不是德州扑克那种
      //   「累计跟平后无需再付」。此前 _committedU 整局累计、翻轮不重置，
      //   第 2 轮起 _isSquare() 一律为真 → call() 走「已跟平·无需补分」分支，
      //   跟注扣 0 分、底池冻结，只有手数在涨（用户反馈的「后面跟注不扣欢乐分」）。
      for (const p of this.players) {
        p._actedInSweep = false;
        p._acted = false;       // 新一轮重新标记「是否已响应本次加注」
        p._committedU = 0;      // 本轮已跟到的单注档位
        p._betPaid = 0;         // 本轮已付欢乐分（暗注倍数按轮计算）
        p._paidBase = 0;        // 本轮看牌计费基线（已付）
        p._baseLevel = 0;       // 本轮看牌计费基线（档位）
      }
      this._log(`—— 第 ${this.roundNo} 轮 ——`);
    }
    this.turnId = nxt;
    const tp = this.getPlayer(this.turnId);
    if (tp) this._log(`轮到 ${tp.name} 行动`);
  }

  // 喜金资格：首轮闷牌即可（之后看牌不影响）。
  //   首轮还没走完就走到了摊牌（例如首轮就全员全下/手数封顶），
  //   此时 roundNo 仍是 1，直接把「本手至今是否主动看牌」作为首轮结果。
  _xiJinEligible(p) {
    if (!p) return false;
    if (p._firstRoundBlind === null || p._firstRoundBlind === undefined) {
      p._firstRoundBlind = !p._everLooked;
    }
    return p._firstRoundBlind === true;
  }

  // 锁定「首轮是否闷牌」，作为本手喜金资格。
  //   在首轮翻到第 2 轮的那一刻调用（也兼容本局首轮就结束的极端情况）。
  //   _locked=false 且首轮没主动看牌 → true（闷牌，有喜金资格）
  //   首轮期间主动看过牌  → false（不是闷牌，无资格）
  //   注意：已经锁定过的玩家不覆写，避免后续调用（如摊牌兜底）把首轮结果冲掉。
  _lockFirstRoundBlind() {
    for (const p of this.players) {
      if (p._firstRoundBlind !== null) continue;
      p._firstRoundBlind = !p._everLooked;
    }
  }

  // 某玩家实付到某档位时，累计应付出多少欢乐分
  // 规则：
  //   _paidBase / _baseLevel 是「看牌那一刻」的基线（闷牌期间按暗注倍数付费，看牌后转明注按 1 倍续付）
  //   明注玩家每档付 1 分；闷牌玩家每档付 blindFactor 分（A=2 倍 / B=½ 倍）
  _paidTotal(p, level) {
    if (level <= p._baseLevel) return p._paidBase;
    const f = factorOf(this.cfg, p._looked);
    return p._paidBase + Math.ceil((level - p._baseLevel) * f);
  }

  _payUnits(p, targetLevel) {
    // 把 p 跟到目标档位（明注口径分），按其暗注倍数扣对应欢乐分；不够则全下
    const targetPaid = this._paidTotal(p, targetLevel);
    const need = targetPaid - p._betPaid;
    if (need <= 0) return;
    if (need >= p.chips) {
      // 全下：押上全部剩余欢乐分
      p._betPaid += p.chips;
      p._committedChips += p.chips;
      this.pot += p.chips;
      p.chips = 0;
      p._allIn = true;
      p._betCount++;
      p._acted = true;
      p._committedU = targetLevel;
      p._paidBase = p._betPaid;
      p._baseLevel = targetLevel;
      this._log(`${p.name} 全下`);
    } else {
      p.chips -= need;
      p._betPaid += need;
      p._committedU = targetLevel;
      p._committedChips += need;
      this.pot += need;
      p._betCount++;
      p._acted = true;
    }
  }

  // 行动：看牌
  look(id) {
    const p = this.getPlayer(id);
    if (this.phase !== 'playing' || this.turnId !== id || p._looked) return { ok: false, error: '现在不能看牌' };
    p._looked = true;
    // 只记「是否主动看过牌」；喜金资格由 _firstRoundBlind 在首轮结束时锁定，
    // 因此这里不再直接剥夺资格（首轮之后才看牌的人仍然有喜金）。
    p._everLooked = true;
    // 看牌转明注：把已付部分冻结为基线，之后按明注 1 倍续付
    // （口径B：闷牌期间按½倍付费，看牌后翻倍续付，语义与文档「看牌后明注翻倍」一致）
    p._paidBase = p._betPaid;
    p._baseLevel = p._committedU;
    this._log(`${p.name} 看牌（转为明注）`);
    return { ok: true };
  }

  // 行动：跟注 / 开局下注
  call(id) {
    const p = this.getPlayer(id);
    if (this.phase !== 'playing' || this.turnId !== id) return { ok: false, error: '还没轮到你' };
    if (p._allIn) return { ok: false, error: '你已全下' };

    if (this.currentBet === 0) {
      // 开局下注（开池），至少 1 单位
      this.currentBet = 1;
      this.lastAggressor = id;
      this._resetActedExcept(id);
      this._payUnits(p, 1);
      this._log(`${p.name} ${p._looked ? '明注' : '闷注（暗注）'}下注，单注 1 分`);
    } else if (this._isSquare(p)) {
      // 当前单注已跟平（或闷牌已付满封顶）→ 「跟注」：无需再补分，行动权交给下家
      // （文档 V1.0 术语表无「过牌 / check」一词，此处并入「跟注」体系；
      //   后续轮次里这是一个独立动作，不等于「比牌」）
      p._acted = true;
      p._betCount++;   // ★ 已跟平的「跟注」也计入手数，手数封顶能兜底结束（防无限转圈）
      this._log(`${p.name} 跟注（已跟平当前单注），不加注`);
      // 「跟注」永远只是跟注，绝不触发摊牌/比牌；2 人局「比牌（开）」已开放，
      // 玩家主动点「比牌（开）」即可定胜负；手数封顶在 _advance 里强制收尾兜底。
    } else {
      // 跟注：按自身暗注倍数付费，且实付总额不超过闷牌上限（maxBetBlind）
      //   口径B（暗 = 明 ½）：明注下注 10 分 → 闷牌跟注只出 5 分（档位跟到 10）
      //   口径A（暗 = 明 2 倍）：明注下注 10 分 → 闷牌实付上限 5 分 → 只能跟到 2 分档位（实付 4 分）
      const cap = this._betCapFor(p);
      const target = Math.min(this.currentBet, cap);
      this._payUnits(p, target);
      this._log(`${p.name} ${p._looked ? '明注跟注' : '闷注跟注'}，单注 ${this.currentBet} 分（实付 ${p._betPaid} 分）`);
    }
    this._advance();
    return { ok: true };
  }

  // 行动：加注（amount 为增加的「单注分值」）
  raise(id, amount) {
    const p = this.getPlayer(id);
    if (this.phase !== 'playing' || this.turnId !== id) return { ok: false, error: '还没轮到你' };
    if (p._allIn) return { ok: false, error: '你已全下' };
    if (p._betCount >= this.cfg.maxHands) return { ok: false, error: '已达手数封顶，只能比牌/弃牌' };
    amount = Number(amount);
    if (!amount || amount < 1) return { ok: false, error: '加注数量无效' };

    // 单注上限：看牌（明注）按 maxBet；闷牌（暗注）按 maxBetBlind（按明注口径的单注分值算）
    const cap = this._betCapFor(p);
    let target;
    if (this.currentBet === 0) target = amount;            // 开局直接下注 amount 分
    else target = this.currentBet + amount;
    target = Math.min(target, cap);                        // 受单注封顶限制
    if (target <= this.currentBet) {
      return {
        ok: false,
        error: p._looked
          ? `单注封顶为 ${this.cfg.maxBet} 分`
          : `闷牌实付上限 ${this.cfg.maxBetBlind} 分（最多跟到单注 ${cap} 分），看牌后可加到 ${this.cfg.maxBet} 分`,
      };
    }

    this.currentBet = target;
    this.lastAggressor = id;
    this._resetActedExcept(id);
    this._payUnits(p, target);
    this._log(`${p.name} 加注到单注 ${target}（${p._looked ? '明注' : '闷注'}，实付 ${p._betPaid} 分）`);
    this._advance();
    return { ok: true };
  }

  // 该玩家的单注上限（明注口径的单注分值）：
  //   明注 → maxBet（10 分）
  //   闷牌 → maxBetBlind 折算成单注分值：口径B（暗=明½）→ 5分实付对应 10 分单注；口径A（暗=明2倍）→ 5分实付对应 2.5 分单注
  _betCapFor(p) {
    if (p._looked) return this.cfg.maxBet;
    const f = blindFactor(this.cfg);
    // 闷牌实付上限 maxBetBlind 分 → 折算为单注分值：单注 × f ≤ maxBetBlind
    const cap = Math.floor(this.cfg.maxBetBlind / f);
    return Math.max(1, Math.min(cap, this.cfg.maxBet));
  }

  // 比牌费：**不再额外收取「单注 ×2」的费用**。
  // 用户裁定：比牌（开）只付「本轮差额」——把自己本轮该跟的单注补平即可，
  // 发起比牌本身不加价（此前按文档旧口径收 单注×2，和跟注比起来明显偏贵）。
  // 保留该函数返回 0，便于前端/日志沿用同一套「费用 + 补注」结构。
  compareFeeChips() {
    return 0;
  }

  // 本次发起比牌需要付出的欢乐分总额 = 本轮未跟平的差额（费用为 0）
  compareCostChips(p) {
    // 跟注部分同样受该玩家自身封顶约束（闷牌实付上限）
    const target = Math.min(this.currentBet, this._betCapFor(p));
    const need = Math.max(0, this._paidTotal(p, target) - p._betPaid);
    return need + this.compareFeeChips();
  }

  // 比牌是否开放：
  //   ★ 正确规则（用户 2026-11-30 明确）：第一轮（roundNo===1）一律不能比牌，
  //     任何人数都一样——按钮置灰、不可选玩家。第 2 轮起（后续轮次）才开放。
  //   旧实现有一条「局内仅剩 2 人可随时比牌」的例外，导致 2 人局首轮也能点比牌，
  //   与「第一轮不能比牌」冲突；现已移除该例外，首轮严格禁止，不看剩余人数。
  //   2 人局不受影响：转满一圈进入第 2 轮后照常可主动比牌定胜负。
  _compareOpen() {
    return this.roundNo >= 2;
  }

  // 可比牌对象（规则.txt 第 3 条）：
  //   - 看牌（明注）的人：只能跟「已看牌」的对手比牌
  //   - 不看牌（闷牌）的人：可以跟「看牌 / 不看牌」的任何人比牌
  _compareTargets(id) {
    const p = this.getPlayer(id);
    if (!p) return [];
    return this._inGamePlayers().filter((q) => {
      if (q.id === id || q._folded) return false;
      if (p._looked) return q._looked; // 明注：只能比明注对手
      return true;                     // 闷牌：可比任何人（含闷牌对手）
    });
  }

  // 独立扣费（比牌费）：只扣欢乐分并入池，**不改动 _committedU**
  // ——避免把跟注单位抬高，导致 _allSquare() 判定失效、该局无法收尾
  _payFee(p, chips) {
    const amt = Math.min(chips, p.chips);
    p.chips -= amt;
    p._committedChips += amt;
    this.pot += amt;
    if (p.chips <= 0) p._allIn = true;
    return amt;
  }

  // 行动：比牌（targetId 为对手）
  compare(id, targetId) {
    const p = this.getPlayer(id);
    const t = this.getPlayer(targetId);
    if (this.phase !== 'playing' || this.turnId !== id) return { ok: false, error: '还没轮到你' };
    if (!t || t._folded) return { ok: false, error: '对手不存在或已弃牌' };
    if (id === targetId) return { ok: false, error: '不能和自己比牌' };
    if (!this._compareOpen()) return { ok: false, error: '首轮不能比牌，第 2 轮起（后续轮次）才可主动比牌' };
    // 规则.txt 第 3 条：看牌的人只能和看牌的人比牌；不看牌（闷牌）的人可跟任何人比牌
    if (p._looked && !t._looked) return { ok: false, error: '看牌（明注）只能跟已看牌的对手比牌' };
    if (p._allIn) return { ok: false, error: '你已全下' };

    // 余额校验：比牌只付「本轮差额」（把本轮该跟的单注补平），不额外收双倍费用。
    // 不要求玩家先单独点一次跟注；闷牌的人可以直接挑一名已看牌（明注）的对手开牌比牌。
    const fee = this.compareFeeChips(p);
    const cost = this.compareCostChips(p);
    if (p.chips < cost) {
      return { ok: false, error: `欢乐分不足以支付比牌（需补 ${cost} 分）` };
    }

    // 先补齐跟注（尚未跟平时）：使跟注档位与当前单注一致，
    // 保证 _allSquare() 能正常判定、该局可以正常收尾摊牌
    // （闷牌发起方：补齐金额受其自身实付上限约束）
    if (p._committedU < this.currentBet) {
      this._payUnits(p, Math.min(this.currentBet, this._betCapFor(p)));
    }
    // 费用（现为 0，保留调用以兼容旧口径/统计）
    if (fee > 0) this._payFee(p, fee);
    this._log(cost > 0
      ? `${p.name} 向 ${t.name} 发起比牌（补齐本轮差额 ${cost} 分，无额外比牌费）`
      : `${p.name} 向 ${t.name} 发起比牌（本轮已跟平，无需再付）`);

    // 双方亮牌：仅此二人互见，不公开全场（文档第六章）
    this.comparePairs.push([id, targetId]);

    const r = compareHands(p._eval, t._eval, this.cfg);
    let loser;
    let winner;
    if (r > 0) { loser = t; winner = p; }
    else if (r < 0) { loser = p; winner = t; }
    else { loser = p; winner = t; } // 平局：主动发起比牌的一方（开家）负

    // 比牌揭晓：双方亮牌，均转为明注（此后单注封顶按 maxBet 计算）
    p._looked = true;
    t._looked = true;
    p._paidBase = p._betPaid; p._baseLevel = p._committedU;
    t._paidBase = t._betPaid; t._baseLevel = t._committedU;
    this._log('双方亮牌，比牌（开）结算');

    // 先判定落败方弃牌，再统计剩余人数：
    //   若比牌后只剩 1 家，说明这一次比牌直接决定了本局胜负（「最后两家比牌」），
    //   此时本局已经结束，明牌不再有信息优势 → 标记 final，前端可将双方牌面对全场显示。
    loser._folded = true;
    const remainingAfter = this._inGamePlayers().length;
    const isFinalCompare = remainingAfter <= 1;

    // 记录比牌结果 → 前端渲染「左右 VS」放大对决画面
    this.compareSeq++;
    this.lastCompare = {
      seq: this.compareSeq,
      handNumber: this.handNumber,   // ★ 绑定局号：前端据此拒绝渲染上一局的残留比牌结果
      final: isFinalCompare,         // ★ 决胜比牌（最后两家）：牌面对全场公开
      finalRemaining: remainingAfter,
      initiatorId: id, initiatorName: p.name, initiatorLooked: true,
      targetId: targetId, targetName: t.name, targetLooked: true,
      initiatorHand: p._hand.map((c) => ({ rank: c.rank, suit: c.suit, red: c.suit === 'heart' || c.suit === 'diamond' })),
      targetHand: t._hand.map((c) => ({ rank: c.rank, suit: c.suit, red: c.suit === 'heart' || c.suit === 'diamond' })),
      initiatorType: typeName(p._eval),
      targetType: typeName(t._eval),
      winnerId: winner.id, winnerName: winner.name,
      loserId: loser.id, loserName: loser.name,
      tie: r === 0,
      pot: this.pot,
    };

    p._acted = true;
    this._log(`${loser.name} 比牌（开）落败，弃牌（丢）`);
    if (loser.id === this.lastAggressor) this._recomputeAggressor();
    this._advance();
    return { ok: true };
  }

  // 行动：弃牌
  fold(id) {
    const p = this.getPlayer(id);
    if (this.phase !== 'playing' || this.turnId !== id) return { ok: false, error: '还没轮到你' };
    this._fold(id, false);
    if (id === this.lastAggressor) this._recomputeAggressor();
    this._advance();
    return { ok: true };
  }

  // 行动：全下（押上全部剩余欢乐分）
  allin(id) {
    const p = this.getPlayer(id);
    if (this.phase !== 'playing' || this.turnId !== id) return { ok: false, error: '还没轮到你' };
    if (p._allIn) return { ok: false, error: '你已全下' };
    if (p._betCount >= this.cfg.maxHands) return { ok: false, error: '已达手数封顶' };
    const cap = this._betCapFor(p);
    const f = factorOf(this.cfg, p._looked);
    // 全押后能到达的最高「跟注档位」：基线之上每档按实付系数 f 扣欢乐分。
    const affordLevel = p._baseLevel + Math.floor(p.chips / f);
    let raiseTo;
    if (affordLevel <= this.currentBet) {
      // 欠注全下：筹码不足以跟平当前单注 —— 不抬注，currentBet 维持原值，
      // 让下家按原单注继续跟/加（继续扔筹码），避免把 currentBet 虚抬导致后续
      // 被迫「直封」误判提前摊牌（视觉同比牌），也避免下家多扣欢乐分。
      raiseTo = this.currentBet;
    } else {
      // 筹码足以跟平并加注：抬到「实际可覆盖档位」（受 cap 限制），绝不虚抬到 cap 之外。
      raiseTo = Math.min(cap, affordLevel);
    }
    raiseTo = Math.min(raiseTo, cap);
    this.currentBet = raiseTo;
    this.lastAggressor = id;
    this._resetActedExcept(id);
    this._payUnits(p, raiseTo); // 不足部分走全下分支：投入全部剩余筹码
    this._log(`${p.name} 全下（${p._allIn ? '欠注全下，已投入全部剩余欢乐分' : '加注全下'}）`);
    this._advance();
    return { ok: true };
  }

  _fold(id, silent) {
    const p = this.getPlayer(id);
    if (!p) return;
    p._folded = true;
    if (!silent) this._log(`${p.name} 弃牌（丢）`);
  }

  _markFolded(id) {
    const p = this.getPlayer(id);
    if (p && !p._folded) { p._folded = true; this._log(`${p.name} 掉线，视为弃牌（丢）`); }
  }

  _resetActedExcept(id) {
    for (const p of this.players) if (p.connected && !p._folded && p.id !== id) p._acted = false;
  }

  _toShowdown() {
    const act = this._inGamePlayers();
    if (act.length === 0) {
      // 所有人都离开了：底池作废，本局无赢家
      this._log('所有玩家均已离开，本局结束');
      this.pot = 0;
      this._endRound();
      return;
    }
    if (act.length === 1) {
      const w = act[0];
      w.chips += this.pot;
      this._log(`只剩 ${w.name}，赢得底池 ${this.pot}`);
      this.lastWinnerId = w.id;
      this.dealerId = this.dealerLock || w.id; // 单人模式庄家锁定 AI；多人模式赢家坐庄
      this._endRound();
      return;
    }
    // 比较所有未弃牌玩家
    let best = act[0];
    for (const p of act) {
      if (compareHands(p._eval, best._eval, this.cfg) > 0) best = p;
    }
    // runner-up：除赢家外牌型最强的对手（供自动摊牌的 VS 对决画面右侧展示）
    let runnerUp = null;
    for (const p of act) {
      if (p.id === best.id) continue;
      if (!runnerUp || compareHands(p._eval, runnerUp._eval, this.cfg) > 0) runnerUp = p;
    }
    // ★ 记录结算前的底池：_endRound() 会把 this.pot 清零，VS 画面需显示本局最终底池
    const potAtShowdown = this.pot;
    // 喜金（江油方言「喜金」= 豹子/顺金彩头）：
    //   ★ 资格看「首轮是否闷牌」——首轮没主动看牌的玩家即获得资格，
    //     第 2 轮起再去看牌也照样能收（用户裁定）。
    //   ★ 金额按牌型固定，不随家规浮动：豹子每人 10 分，同花顺（顺金）每人 5 分。
    let xiJinTotal = 0;
    let xiJinPer = 0;
    const isBaozi = best._eval.type === T.BAOZI;
    const isTongHuaShun = best._eval.type === T.TONGHUASHUN;
    const blindWin = this._xiJinEligible(best);
    if (this.cfg.xiJin && blindWin && (isBaozi || isTongHuaShun)) {
      xiJinPer = isBaozi ? XI_JIN_PER_BAOZI : XI_JIN_PER_TONGHUASHUN;
      for (const p of act) {
        if (p.id === best.id) continue;
        const give = Math.min(xiJinPer, p.chips);   // 对手欢乐分不足时按实际可付，绝不允许透支为负
        p.chips -= give;
        xiJinTotal += give;
      }
      if (xiJinTotal > 0) {
        this._log(`🎉 ${best.name} 首轮闷牌出${isBaozi ? '豹子' : '顺金'}，喜金（每位对手 ${xiJinPer} 分）额外 +${xiJinTotal}`);
      }
    }

    // ★ 自动摊牌（手数封顶 / 全员全下无法继续）也要触发一次「比牌全局动画」：
    //   此前只有主动 compare() 会写 lastCompare，摊牌走这条路径完全不写，
    //   导致第 10 手封顶自动开牌时前端只播赢家庆祝、没有 VS 对决画面与比牌动作。
    //   这里补一个「摊牌比牌结果」事件，复用既有的 lastCompare 渲染链路。
    if (runnerUp) {
      this.compareSeq++;
      this.lastCompare = {
        seq: this.compareSeq,
        handNumber: this.handNumber,
        final: true,                 // 摊牌本局已结束 → 牌面对全场公开
        finalRemaining: 1,
        auto: true,                  // 标记「自动摊牌」，前端据此显示专用文案（非玩家主动比牌）
        initiatorId: best.id, initiatorName: best.name, initiatorLooked: true,
        targetId: runnerUp.id, targetName: runnerUp.name, targetLooked: true,
        initiatorHand: best._hand.map((c) => ({ rank: c.rank, suit: c.suit, red: c.suit === 'heart' || c.suit === 'diamond' })),
        targetHand: runnerUp._hand.map((c) => ({ rank: c.rank, suit: c.suit, red: c.suit === 'heart' || c.suit === 'diamond' })),
        initiatorType: typeName(best._eval),
        targetType: typeName(runnerUp._eval),
        winnerId: best.id, winnerName: best.name,
        loserId: runnerUp.id, loserName: runnerUp.name,
        tie: false,
        pot: potAtShowdown,
      };
      this._log(`摊牌比牌结果：${best.name} 胜 ${runnerUp.name}（自动开牌）`);
    }

    best.chips += this.pot + xiJinTotal;
    this._log(`摊牌：${best.name} 以${typeName(best._eval)} 赢得底池 ${this.pot}${xiJinTotal ? ' +喜金' + xiJinTotal : ''}`);
    this.lastWinnerId = best.id;
    this.dealerId = this.dealerLock || best.id; // 单人模式庄家锁定 AI；多人模式赢家坐庄
    this._endRound();
  }

  _endRound() {
    this.phase = 'showdown';
    this.pot = 0; // 底池已分发给赢家，归零避免残留显示
    // 标记全部亮牌
    for (const p of this.players) if (p._hand) p._reveal = true;
  }

  // 两人是否发生过比牌（互见手牌）
  _comparedWith(aId, bId) {
    return this.comparePairs.some(([x, y]) => (x === aId && y === bId) || (x === bId && y === aId));
  }

  // 生成给某玩家视角的状态
  getState(viewId) {
    // ★ 永久离场的玩家（主动离开 / 掉线超时）不再出现在牌桌上；
    //   仍在宽限期内等待重连的玩家（connected=false 但未 left）会保留座位。
    const players = this.players.filter((p) => !p.left).map((p) => {
      // 亮牌范围：
      //   - 摊牌阶段（showdown）：全场亮牌
      //   - 与我比过牌的对手：互见手牌（文档第六章：只两人亮牌）
      //   - 自己：只有「已看牌」后才亮出自己的牌面与牌型
      //     （★ 未看牌时连自己也不该知道牌型 —— 暗牌规则；牌面仍发 null 占位，前端按牌背渲染）
      const isSelf = p.id === viewId;
      const reveal = this.phase === 'showdown'
        || this._comparedWith(viewId, p.id)
        || (isSelf && p._looked);
      return {
        id: p.id,
        name: p.name,
        role: p.role || 'fan',
        // 宠物（商城购买后召唤上桌）：全场可见，null 表示没召唤。纯表现，不影响规则。
        pet: p.pet || null,
        chips: p.chips,
        connected: p.connected,
        folded: !!p._folded,
        // 局中加入者本局只旁观，名牌显示「旁观」而不是「弃牌」
        spectating: !!p._spectating && this.phase === 'playing',
        allIn: !!p._allIn,
        looked: !!p._looked,
        committedChips: p._committedChips || 0,
        betCount: p._betCount || 0,
        isDealer: p.id === this.dealerId,
        isTurn: p.id === this.turnId && this.phase === 'playing',
        actions: this.legalActions(p.id),
        hand: reveal && p._hand
          ? p._hand.map((c) => ({ rank: c.rank, suit: c.suit, red: c.suit === 'heart' || c.suit === 'diamond' }))
          : (p._hand ? [null, null, null] : []),
        evalType: reveal ? typeName(p._eval) : null,
      };
    });

    // 比牌结果（左右 VS 画面）：
    //   参与比牌的双方可见双方手牌；其余玩家只见「谁赢谁输」，不看牌面（文档第六章）
    let lastCompare = null;
    if (this.lastCompare) {
      const c = this.lastCompare;
      const involved = viewId === c.initiatorId || viewId === c.targetId;
      // ★ 决胜比牌（最后两家）：本局已结束，明牌不再影响胜负，牌面对全场公开，
      //   让所有人生看到「比牌（开）」结果与双方对应的三张牌。
      const revealToAll = !!c.final;
      lastCompare = {
        seq: c.seq,
        handNumber: c.handNumber,
        final: !!c.final,
        auto: !!c.auto,               // 自动摊牌（手数封顶）：前端显示「自动开牌」专用文案
        finalRemaining: c.finalRemaining,
        initiatorId: c.initiatorId, initiatorName: c.initiatorName,
        targetId: c.targetId, targetName: c.targetName,
        winnerId: c.winnerId, winnerName: c.winnerName,
        loserId: c.loserId, loserName: c.loserName,
        tie: c.tie, pot: c.pot,
        // 常规比牌：只有参与双方能看到牌面与牌型；决胜比牌：全员可见
        initiatorHand: (involved || revealToAll) ? c.initiatorHand : null,
        targetHand: (involved || revealToAll) ? c.targetHand : null,
        initiatorType: (involved || revealToAll) ? c.initiatorType : null,
        targetType: (involved || revealToAll) ? c.targetType : null,
      };
    }

    // ★ 房间结算榜单：打满 16 局后下发全体玩家最终欢乐分（按高低排名）
    let standings = null;
    const maxRounds = this.cfg.maxRounds || 16;
    if (this.handNumber >= maxRounds && this.phase === 'showdown') {
      standings = this.players
        .filter((p) => !p.left)
        .map((p) => ({ id: p.id, name: p.name, chips: p.chips, isDealer: p.id === this.dealerId }))
        .sort((a, b) => b.chips - a.chips)
        .map((p, i) => Object.assign(p, { rank: i + 1 }));
    }

    return {
      phase: this.phase,
      pot: this.pot,
      currentBet: this.currentBet,
      turnId: this.turnId,
      dealerId: this.dealerId,
      handNumber: this.handNumber,
      roundNo: this.roundNo,
      // ★ 房间牌局进度（每个房间固定 16 局）：打满后不再允许开新局
      maxRounds: this.cfg.maxRounds || 16,
      roundsLeft: Math.max(0, (this.cfg.maxRounds || 16) - this.handNumber),
      roomFinished: this.handNumber >= (this.cfg.maxRounds || 16) && this.phase === 'showdown',
      standings: standings,
      config: this.cfg,
      players,
      lastCompare,
      compareSeq: this.compareSeq,
      winnerId: this.phase === 'showdown' ? this.lastWinnerId : null,
      winnerName: this.phase === 'showdown' && this.lastWinnerId
        ? (this.getPlayer(this.lastWinnerId) || {}).name || null
        : null,
      log: this.log.slice(-30),
      yourId: viewId,
    };
  }

  // 当前可行动选项（供前端禁用按钮）
  legalActions(id) {
    const p = this.getPlayer(id);
    if (this.phase !== 'playing' || this.turnId !== id || !p) return {};
    const square = this._isSquare(p);
    const cap = this._betCapFor(p);
    const canRaise = !p._allIn && p._betCount < this.cfg.maxHands &&
      (this.currentBet === 0 ? true : this.currentBet < cap);

    // 比牌（开）：后续轮次才开放；发起方可以是闷牌（无需先看牌，也无需先单独跟注）
    // 规则.txt 第 3 条：看牌的人只能和看牌的人比牌；不看牌（闷牌）的人可跟任何人比牌
    const targets = this._compareTargets(id);
    const fee = this.compareFeeChips();
    const cost = this.compareCostChips(p);
    let compareHint = '';
    if (!this._compareOpen()) compareHint = '首轮不能比牌，第 2 轮起（后续轮次）才可主动比牌';
    else if (!targets.length) compareHint = p._looked
      ? '没有可比牌的对象（看牌后只能跟已看牌的对手比牌）'
      : '没有可比牌的对象';
    else if (p._allIn) compareHint = '你已全下';
    else if (p.chips < cost) compareHint = `欢乐分不足以支付比牌（需 ${cost} 分）`;
    const canCompare = compareHint === '';

    // 跟注实付：闷牌按暗注倍数折算（口径B：明注单注 10 分 → 闷牌跟注只出 5 分）
    // 同时受该玩家自身封顶约束（口径A：闷牌只能跟到 2 分档位）
    const callTarget = Math.min(this.currentBet, cap);
    const callCost = square ? 0 : Math.max(0, this._paidTotal(p, callTarget) - p._betPaid);
    const factor = factorOf(this.cfg, p._looked);
    const atCap = this.currentBet >= this.cfg.maxBet;

    return {
      canLook: !p._looked,
      // canPass：当前单注已跟平、无需再补分，把行动权交给下家（V1.0 归入「跟注」体系）。
      // ★ 封顶时不再禁用：此前 atCap 时把跟注也关掉，叠加上「2 人局看牌方不能与闷牌方比牌」
      //   会让玩家手里只剩「弃牌」（截图那个死局）。现在封顶已跟平仍可点跟注继续行牌，
      //   由「手数封顶」兜底收尾（call 的已跟平分支会 _betCount++，不会无限转圈）。
      canPass: square && this.currentBet > 0,
      canCall: !square,
      canRaise,
      canCompare,
      canFold: true,
      // 跟注实付金额与暗注倍数
      callCost,
      factor,
      factorName: p._looked ? '明注 1 倍' : `闷注 ${blindRuleName(this.cfg)}`,
      // 比牌相关
      compareFee: fee,
      compareCost: cost,
      compareHint,
      compareTargets: targets.map((q) => ({ id: q.id, name: q.name })),
      // 闷牌单注封顶（看牌后为 maxBet）
      betCap: cap,
      blindCap: this.cfg.maxBetBlind || this.cfg.maxBet,
      maxBet: this.cfg.maxBet,
      atCap,   // 前端可用：单注已到封顶，提示「只能比牌/弃牌」
    };
  }
}

function typeName(e) {
  if (!e) return '';
  if (e.is235) return '杂色235(吃豹子)';
  return { 1: '散牌', 2: '对子', 3: '顺子', 4: '金花', 5: '同花顺', 6: '豹子' }[e.type];
}

module.exports = {
  Game,
  evaluate,
  compareHands,
  createDeck,
  shuffle,
  typeName,
  SUIT_SYMBOL,
  RANK_CHAR,
  DEFAULT_CONFIG,
  T,
  XI_JIN_PER_BAOZI,
  XI_JIN_PER_TONGHUASHUN,
};
