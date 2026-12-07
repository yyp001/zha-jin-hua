// 钻石交易所前端 · 同花顺个股风格
// 行情/分时(均价)/量/资金/盘口/明细/周期/资讯/下单/持仓 全套交互。
// 中国习惯：涨=红、跌=绿。资金与持仓一律以服务端为准。
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const TOKEN_KEY = 'zjh_auth_token';
  const POLL_MS = 1500;
  const BOARD_MS = 5000;
  const VOTE_KEY = 'zjh_exchange_vote';
  const DANMU_KEY = 'zjh_exchange_danmu';

  let token = '';
  let quote = null;
  let book = { buys: [], sells: [] };
  let me = null;
  let side = 'buy';
  let posTab = 'hold';
  let tf = 'line';             // line | day | week | month | five
  let bookMode = '5';          // 5 | 10 | detail
  let newsTab = '社区';
  let showAvg = true;          // 分时均价线开关
  let pollTimer = null, boardTimer = null;
  let lastCommentSig = '';     // 评论池签名：变化时才重渲染弹幕，避免闪烁

  // ---------- 工具 ----------
  const num = (v, d) => {
    const n = Number(v);
    if (!isFinite(n)) return '—';
    return n.toLocaleString('zh-CN', { minimumFractionDigits: d == null ? 2 : d, maximumFractionDigits: d == null ? 2 : d });
  };
  const pct = (v) => (Number(v) >= 0 ? '+' : '') + Number(v).toFixed(2) + '%';
  const cls = (v) => (Number(v) > 0 ? 'up' : Number(v) < 0 ? 'down' : 'flat');
  // T+1 解锁倒计时：把毫秒差格式化为「M 分 S 秒」；已到点返回空串。
  const unlockIn = (ts) => {
    const ms = Number(ts || 0) - Date.now();
    if (!(ms > 0)) return '';
    const s = Math.ceil(ms / 1000);
    return Math.floor(s / 60) + ' 分 ' + (s % 60) + ' 秒';
  };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function msg(el, text, good) {
    const e = typeof el === 'string' ? $(el) : el;
    if (!e) return;
    e.textContent = text || '';
    e.classList.toggle('good', !!good);
  }
  function readToken() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } }
  function store(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {} }
  function load(key, def) { try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : def; } catch (e) { return def; } }

  async function api(path, opts) {
    const url = path + (path.indexOf('?') >= 0 ? '&' : '?') + 'token=' + encodeURIComponent(token);
    const r = await fetch(url, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opts || {}));
    let j = null;
    try { j = await r.json(); } catch (e) { j = { ok: false, error: '网络响应异常' }; }
    return j;
  }
  const post = (p, o) => api(p, { method: 'POST', body: JSON.stringify(o || {}) });

  // 展示口径（用户确认）：钻石股总流通股 200 万股，每股面值/初始价 1 元，1 分 = 1 元。
  // 欢乐分账户直接交易；这里的市值/流通/市盈/换手均为按 200 万股口径的展示换算，不改变撮合数据。
  const TOTAL_SHARES = 2000000;  // 总流通股 200 万股
  const FLOAT_RATIO = 1;         // 全流通（总股本即流通股）
  const BASE_EPS = 0.5;          // 基准每股收益（仅用于市盈率展示）
  function fundamentals(q) {
    const p = q.price;
    const mktCap = p * TOTAL_SHARES;                       // 元（= 欢乐分）
    const floatCap = mktCap * FLOAT_RATIO;
    const pe = BASE_EPS > 0 ? p / BASE_EPS : 0;
    const dayVol = q.volume;                               // 累计成交量（股）
    const turnoverRate = (dayVol / (TOTAL_SHARES * FLOAT_RATIO)) * 100;
    const volRatio = q.day > 0 ? dayVol / (q.day * 600) : 0; // 相对基准每分钟 600 股
    return { mktCap, floatCap, pe, turnoverRate, volRatio };
  }
  // 智能金额单位：≥1亿用「亿」，否则用「万」，避免游戏内小额显示成 0.00亿。
  function yi(v) {
    const n = Number(v) || 0;
    if (Math.abs(n) >= 1e8) return num(n / 1e8, 2) + '亿';
    if (Math.abs(n) >= 1e4) return num(n / 1e4, 1) + '万';
    return num(n, 0);
  }

  // ---------- 数据 ----------
  async function refresh() {
    const r = await api('/api/exchange/quote');
    if (!r.ok) return;
    quote = r.quote;
    book = r.book || book;
    // 欢乐分直连：quote 返回的 chips 来自 db 权威值，直接用它（勿被旧值覆盖）。
    if (r.me) me = Object.assign({}, me || {}, r.me, {
      chips: r.chips != null ? r.chips : (me && me.chips != null ? me.chips : undefined),
    });
    renderQuote();
    renderBook();
    renderWallet();
    renderOrderSummary();
    renderPositions();
    renderNews();
    renderDanmuScroll();
    drawAll();
  }
  // 图表区弹幕气泡：滚动展示机器人最新一条追涨杀跌评论
  function renderDanmuScroll() {
    const el = $('chatBubble');
    if (!el) return;
    const comments = (quote && quote.comments) || [];
    if (!comments.length) return;
    const sig = comments[0].botId + '|' + comments[0].t;
    if (sig === lastCommentSig) return;
    lastCommentSig = sig;
    const c = comments[0];
    el.textContent = (c.isPlayer ? '玩家·' : '') + c.name + '：' + c.text;
    el.className = 'ths-chat-bubble ' + (c.isPlayer ? '' : (c.bull ? 'bull' : 'bear'));
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
  }
  async function refreshPortfolio() {
    if (!token) return;
    const r = await api('/api/exchange/portfolio');
    if (r.ok) { me = { portfolio: r.portfolio, chips: r.chips }; renderWallet(); renderPositions(); renderOrderSummary(); renderNews(); }
  }
  async function refreshBoard() {
    const r = await api('/api/exchange/leaderboard');
    if (!r.ok) return;
    renderNews(r);
  }
  let boardCache = null;

  // ---------- 行情头 ----------
  function renderQuote() {
    if (!quote) return;
    const q = quote;
    $('myChips').textContent = me && me.chips != null ? num(me.chips, 0) : '—';
    $('curPrice').textContent = num(q.price);
    $('curPrice').className = 'ths-price ' + cls(q.chgPct);
    $('chgAmt').textContent = (Number(q.chgPct) >= 0 ? '+' : '') + num(q.price - q.prevClose);
    $('chgAmt').className = cls(q.chgPct);
    $('chgPct').textContent = pct(q.chgPct);
    $('chgPct').className = cls(q.chgPct);
    $('shortChg').textContent = pct(q.chgPct);
    $('shortChg').className = cls(q.chgPct);

    // 高低开：与昨收比较着色
    setVal('stHigh', q.high, q.prevClose);
    setVal('stLow', q.low, q.prevClose);
    setVal('stOpen', q.open, q.prevClose);

    const f = fundamentals(q);
    $('stMktCap').textContent = yi(f.mktCap);
    $('stFloat').textContent = yi(f.floatCap);
    $('stPe').textContent = num(f.pe, 2);
    $('stVolRatio').textContent = num(f.volRatio, 2);
    $('stTurnoverRate').textContent = num(f.turnoverRate, 2) + '%';
    $('stTurnover').textContent = yi(q.turnover);

    // 相关板块（游戏化联动：与钻石股小幅反向/同向的展示值）
    $('relIndex').textContent = pct(q.chgPct * 0.6);
    $('relIndex').className = cls(q.chgPct);
    $('relEtf').textContent = pct(q.chgPct * 0.35);
    $('relEtf').className = cls(q.chgPct);
    $('relWeight').textContent = '11.9%';

    // 盘后 / 集合竞价条
    const inCall = q.phase === 'call';
    const inOpenCall = q.phase === 'open_call';
    $('afterLabel').textContent = inOpenCall ? '开盘集合竞价'
      : inCall ? '收盘集合竞价'
      : (q.phase === 'break' ? '盘后固定价格交易' : '盘前集合竞价参考');
    $('afterPrice').textContent = num(q.price);
    $('afterPrice').className = cls(q.chgPct);
    $('afterVol').textContent = num(q.volume, 0);
    $('afterBuy1').textContent = book.buys && book.buys[0] ? num(book.buys[0].price) : '—';
    $('afterSell1').textContent = book.sells && book.sells[0] ? num(book.sells[0].price) : '—';

    // 时钟
    $('exDay').textContent = '第 ' + q.day + ' 天';
    $('exPhase').textContent = q.phaseLabel;
    $('exRemain').textContent = fmtRemain(q.remainMs);

    // 成交量 / 大单 摘要
    const ser = q.series || [];
    const lastPt = ser[ser.length - 1];
    $('volNow').textContent = num(q.volume, 0);
    $('volHand').textContent = lastPt ? num(lastPt.v, 0) : '—';
    $('volAmt').textContent = yi(q.turnover);
    $('bigHand').textContent = lastPt ? num(lastPt.v, 0) : '—';
    $('bigNet').textContent = netFlowText(ser);
    $('bigNet').className = cls(estimateNet(ser));
    $('volTitle').innerHTML = (tf === 'line' ? '分时量' : '成交量') + ' <i>⌄</i>';

    // 图表元信息（仅分时模式由这里设置；K 线元信息由 drawK 设置，避免轮询覆盖）
    if (tf === 'line') {
      const avg = avgPrice(ser);
      $('chartMetaTop').textContent = '均价: ' + (avg ? num(avg) : '—');
    }
    $('chartMetaLast').textContent = '最新: ' + num(q.price) + ' ' + pct(q.chgPct);
    $('chartMetaLast').className = cls(q.chgPct);
  }
  function setVal(id, v, ref) {
    const e = $(id);
    e.textContent = num(v);
    e.className = cls(Number(v) - Number(ref));
  }
  function fmtRemain(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }
  function avgPrice(ser) {
    if (!ser || !ser.length) return 0;
    let amt = 0, vol = 0;
    for (const p of ser) { amt += p.p * (p.v || 0); vol += (p.v || 0); }
    return vol > 0 ? amt / vol : ser[ser.length - 1].p;
  }
  function estimateNet(ser) {
    if (!ser || ser.length < 2) return 0;
    let net = 0;
    for (let i = 1; i < ser.length; i++) net += Math.sign(ser[i].p - ser[i - 1].p) * (ser[i].v || 0);
    return net;
  }
  function netFlowText(ser) {
    const n = estimateNet(ser);
    return (n >= 0 ? '+' : '-') + yi(Math.abs(n) * quote.price);
  }
  // 策略 key → 中文名（龙虎榜/研报展示用；未收录则原样返回）
  const STRAT_NAMES = {
    ma_cross: '双均线', ema_resonance: 'EMA共振', turtle: '海龟通道', boll_break: '布林突破',
    boll_revert: '布林回归', rsi: 'RSI超买超卖', macd: 'MACD', kdj: 'KDJ', keltner: 'Keltner',
    momentum: '动量', roc: 'ROC', grid: '网格', volume_price: '量价齐升', air_fuel: '空中加油',
    limit_up_chase: '打板', dip_buy: '抄底', dca: '定投', contrarian: '逆势反转',
    ma_deviation: '均线回归', sentiment: '情绪交易', breakout: '突破', trend: '趋势跟踪',
    mean_revert: '均值回归', volume_break: '放量突破', pullback: '回调买入',
  };
  function strategyName(key) { return STRAT_NAMES[key] || key || ''; }

  // ---------- 盘口 ----------
  function renderBook() {
    const el = $('bookList');
    if (!el) return;
    if (bookMode === 'detail') { renderDetail(el); return; }
    const depth = Number(bookMode);
    const buys = (book.buys || []).slice(0, depth);
    const sells = (book.sells || []).slice(0, depth);
    let h = '';
    // 卖盘从高到低（档位大→小）
    for (let i = sells.length - 1; i >= 0; i--) {
      h += `<div class="ths-book-row sell"><span class="lb">卖${i + 1}</span><span class="pr">${num(sells[i].price)}</span><span class="qt">${sells[i].qty}</span></div>`;
    }
    h += `<div class="ths-book-row mid"><span class="lb">最新</span><span class="pr ${cls(quote ? quote.chgPct : 0)}">${quote ? num(quote.price) : '—'}</span><span class="qt"></span></div>`;
    for (let i = 0; i < buys.length; i++) {
      h += `<div class="ths-book-row buy"><span class="lb">买${i + 1}</span><span class="pr">${num(buys[i].price)}</span><span class="qt">${buys[i].qty}</span></div>`;
    }
    if (!buys.length && !sells.length) h = '<div class="ths-empty" style="padding:14px 0">暂无挂单</div>';
    el.innerHTML = h;
  }
  function renderDetail(el) {
    const trades = (quote && quote.recentTrades) || [];
    if (!trades.length) { el.innerHTML = '<div class="ths-empty" style="padding:14px 0">暂无成交</div>'; return; }
    el.innerHTML = '<div class="ths-book-detail">' + trades.map((t) => {
      const tm = new Date(t.t);
      const time = String(tm.getHours()).padStart(2, '0') + ':' + String(tm.getMinutes()).padStart(2, '0') + ':' + String(tm.getSeconds()).padStart(2, '0');
      const bs = t.side === 'B' ? '<span class="bs up">B</span>' : t.side === 'S' ? '<span class="bs down">S</span>' : '<span class="bs flat">—</span>';
      const pc = cls(t.price - (quote ? quote.prevClose : 0));
      return `<div class="drow"><span class="t">${time}</span><span class="p ${pc}">${num(t.price)}</span><span class="q">${t.qty}</span>${bs}</div>`;
    }).join('') + '</div>';
  }

  // ---------- 资金账户 ----------
  function renderWallet() {
    const p = me && me.portfolio;
    $('walletChips').textContent = me && me.chips != null ? num(me.chips, 0) : '—';
    $('walletCash').textContent = p ? num(p.cash) : '—';
    $('walletMv').textContent = p ? num(p.marketValue) : '—';
    $('walletTotal').textContent = p ? num(p.totalAsset) : '—';
  }
  function renderOrderSummary() {
    const price = Number($('priceInput').value) || 0;
    const qty = Math.floor(Number($('qtyInput').value)) || 0;
    const cost = price * qty;
    $('orderBtn').textContent = side === 'buy' ? '买入' : '卖出';
    $('orderBtn').className = 'ths-order-btn' + (side === 'sell' ? ' sell' : '');
    const p = me && me.portfolio;
    const avail = side === 'buy' ? (p ? p.cash : 0) : (p ? p.sellable : 0);
    $('orderSummary').innerHTML = side === 'buy'
      ? `预计冻结 <b>${num(cost)}</b> 欢乐分 · 可用 <b>${num(avail)}</b>`
      : `预计卖出 <b>${qty}</b> 股 · 可卖 <b>${avail}</b> 股`;
  }
  function renderOrderBookMini() {
    const el = $('orderBookMini');
    if (!el) return;
    const buys = (book.buys || []).slice(0, 3);
    const sells = (book.sells || []).slice(0, 3);
    let h = '';
    for (let i = sells.length - 1; i >= 0; i--) {
      h += `<div class="ths-ob-row"><div class="ths-ob-cell sell" data-p="${sells[i].price}"><span class="p">卖${i + 1} ${num(sells[i].price)}</span><span class="q">${sells[i].qty}</span></div></div>`;
    }
    for (let i = 0; i < buys.length; i++) {
      h += `<div class="ths-ob-row"><div class="ths-ob-cell buy" data-p="${buys[i].price}"><span class="p">买${i + 1} ${num(buys[i].price)}</span><span class="q">${buys[i].qty}</span></div></div>`;
    }
    el.innerHTML = h || '<div class="ths-empty" style="padding:8px 0">暂无挂单</div>';
    el.querySelectorAll('.ths-ob-cell').forEach((c) => {
      c.onclick = () => { $('priceInput').value = c.getAttribute('data-p'); renderOrderSummary(); };
    });
  }

  // ---------- 持仓/委托/成交 ----------
  function renderPositions() {
    const p = me && me.portfolio;
    const list = $('posList');
    if (!list) return;
    if (!p) { list.innerHTML = '<div class="ths-empty">登录后查看（进入交易所自动同步欢乐分）</div>'; return; }
    if (posTab === 'hold') {
      if (!p.position) { list.innerHTML = '<div class="ths-empty">暂无持仓</div>'; return; }
      const pc = cls(p.pnl);
      list.innerHTML = `<div class="ths-pos-item">
        <div class="l1"><b>钻石股 DIAMOND</b><span class="${pc}">${pctFrom(p.pnl, p.totalAsset)}</span></div>
        <div class="l2"><span>持仓 ${p.position} 股 · 可卖 ${p.sellable}</span><span>成本 ${num(p.avgCost)}</span></div>
        <div class="l2"><span>市值 ${num(p.marketValue)}</span><span class="${pc}">盈亏 ${num(p.pnl)}</span></div>
        ${p.lockedQty > 0
          ? `<div class="l2"><span>锁定 ${p.lockedQty} 股（T+1，${unlockIn(p.nextUnlockAt) ? '约 ' + unlockIn(p.nextUnlockAt) + '后可卖' : '即将解锁'}</span></div>`
          : ''}
      </div>`;
    } else if (posTab === 'order') {
      const orders = p.orders || [];
      if (!orders.length) { list.innerHTML = '<div class="ths-empty">暂无委托</div>'; return; }
      list.innerHTML = orders.map((o) => {
        const left = o.qty - o.filled;
        return `<div class="ths-pos-item">
          <div class="l1"><b class="${o.side === 'buy' ? 'up' : 'down'}">${o.side === 'buy' ? '买入' : '卖出'} ${num(o.price)}</b>
            ${left > 0 ? `<button type="button" class="ths-cancel" data-oid="${esc(o.id)}">撤单</button>` : '<span class="flat">已成</span>'}</div>
          <div class="l2"><span>委托 ${o.qty} · 已成 ${o.filled} · 未成 ${left}</span><span>${o.reason === 'player' ? '本人委托' : ''}</span></div>
        </div>`;
      }).join('');
      list.querySelectorAll('.ths-cancel').forEach((b) => { b.onclick = () => doCancel(b.getAttribute('data-oid')); });
    } else {
      const trades = p.trades || [];
      if (!trades.length) { list.innerHTML = '<div class="ths-empty">暂无成交</div>'; return; }
      list.innerHTML = trades.map((t) => `<div class="ths-pos-item">
        <div class="l1"><b>${num(t.price)} × ${t.qty}</b><span>${new Date(t.t).toLocaleString('zh-CN', { hour12: false })}</span></div>
        <div class="l2"><span>${t.phase === 'call' ? '收盘集合竞价' : t.phase === 'open_call' ? '开盘集合竞价' : '连续竞价'}</span><span>已成交</span></div>
      </div>`).join('');
    }
  }
  function pctFrom(v, base) {
    const b = Number(base) || 0;
    const r = b > 0 ? (Number(v) / b * 100) : 0;
    return (r >= 0 ? '+' : '') + r.toFixed(2) + '%';
  }

  // ---------- 资讯 Tab ----------
  function renderNews(board) {
    const body = $('newsBody');
    if (!body || !quote) return;
    if (board) boardCache = board;
    const d = boardCache;
    let h = '';
    if (newsTab === '财务' || newsTab === '简况' || newsTab === '公告' || newsTab === '研报' || newsTab === '看点' || newsTab === '新闻' || newsTab === '资金' || newsTab === 'Level-2' || newsTab === '盘口') {
      const rows = [
        ['今开', num(quote.open)], ['最高', num(quote.high)], ['最低', num(quote.low)],
        ['昨收', num(quote.prevClose)], ['成交量', num(quote.volume, 0) + ' 股'], ['成交额', yi(quote.turnover)],
        ['涨停', num(quote.limitUp)], ['跌停', num(quote.limitDown)],
      ];
      h += '<div class="ths-nb-card"><div class="t">钻石股 DIAMOND<span class="ths-nb-tag">游戏内模拟</span></div>' +
        rows.map((r) => `<div class="ths-nb-row"><span class="k">${r[0]}</span><span class="v">${r[1]}</span></div>`).join('') + '</div>';
    }
    if (newsTab === '看点' || newsTab === '新闻') {
      h += `<div class="ths-nb-card"><div class="t">第 ${quote.day} 天 · ${quote.phaseLabel}</div><div class="d">价格由全体玩家与 2000 名 AI 散户的真实挂单撮合驱动。当前 ${num(quote.price)}，较昨收 ${pct(quote.chgPct)}。</div></div>`;
      if (quote.openResult) h += `<div class="ths-nb-card"><div class="t">开盘集合竞价结果</div><div class="d">开盘定价 ${num(quote.openResult.price)}，成交 ${quote.openResult.matched || 0} 股。</div></div>`;
      if (quote.callResult) h += `<div class="ths-nb-card"><div class="t">收盘集合竞价结果</div><div class="d">收盘定价 ${num(quote.callResult.price)}，成交 ${quote.callResult.matched || 0} 股。</div></div>`;
    }
    if (newsTab === '资金' || newsTab === 'Level-2') {
      const net = estimateNet(quote.series || []);
      h += `<div class="ths-nb-card"><div class="t">主力资金流向（近似）</div><div class="d">按逐笔方向估算净额 <b class="${cls(net)}">${netFlowText(quote.series || [])}</b>。Level-2 十档盘口见上方盘口区，可切「十档」查看。</div></div>`;
    }
    if (newsTab === '盘口') {
      const b1 = book.buys && book.buys[0], s1 = book.sells && book.sells[0];
      h += `<div class="ths-nb-card"><div class="t">买卖盘口</div><div class="d">买一 <b class="up">${b1 ? num(b1.price) + ' × ' + b1.qty : '—'}</b>　卖一 <b class="down">${s1 ? num(s1.price) + ' × ' + s1.qty : '—'}</b></div></div>`;
    }
    if (newsTab === '公告') {
      h += '<div class="ths-nb-card"><div class="t">交易规则</div><div class="d">涨跌停 ±20%（对前收盘四舍五入到 0.01）；T+1 买入满 20 分钟可卖；开盘集合竞价 1 分钟 + 连续竞价 13 分钟（参照 A 股逐笔撮合）+ 收盘集合竞价 1 分钟为一天，休盘 5 分钟。集合竞价按最大成交量定价，连续竞价价格优先、时间优先。</div></div>';
    }
    if (newsTab === '简况') {
      h += '<div class="ths-nb-card"><div class="t">标的简况</div><div class="d">钻石股为游戏内唯一撮合标的，总流通股 200 万股，每股面值 1 元（1 分 = 1 元），欢乐分直接交易。无外部报价，价格完全由玩家与 AI 散户挂单撮合形成。市值/市盈为展示用换算值。</div></div>';
      // 每日龙虎榜：收盘按当日买入额/卖出额排名前 5 席位
      const dt = quote && quote.dragonTiger;
      if (dt) {
        const seatRows = (arr) => arr.length
          ? arr.map((x, i) => `<div class="ths-nb-row"><span class="k">${i + 1}. ${esc(x.name)}${x.type === 'player' ? ' <em class="me-tag">玩家</em>' : ''}</span><span class="v">${num(x.amount)}${x.strategy ? ' <small>' + esc(strategyName(x.strategy)) + '</small>' : ''}</span></div>`).join('')
          : '<div class="d">当日无成交席位</div>';
        h += `<div class="ths-nb-card"><div class="t">龙虎榜 · 第 ${dt.day} 天<span class="ths-nb-tag">收盘</span></div>` +
          '<div class="ths-lhb-sub">买入金额前 5</div>' + seatRows(dt.buyTop || []) +
          '<div class="ths-lhb-sub">卖出金额前 5</div>' + seatRows(dt.sellTop || []) + '</div>';
      } else {
        h += '<div class="ths-nb-card"><div class="t">龙虎榜</div><div class="d">收盘后生成当日买入/卖出金额前 5 席位。</div></div>';
      }
    }
    if (newsTab === '研报') {
      const top = d && d.botTop ? d.botTop.slice(0, 5) : [];
      if (top.length) {
        h += '<div class="ths-nb-card"><div class="t">AI 散户资产 TOP5<span class="ths-nb-tag">机器人</span></div>' +
          top.map((b, i) => `<div class="ths-nb-row"><span class="k">${i + 1}. ${esc(b.name)}</span><span class="v">${num(b.asset)}</span></div>`).join('') + '</div>';
      }
      if (d && d.players && d.players.length) {
        h += '<div class="ths-nb-card"><div class="t">玩家财富榜</div>' +
          d.players.slice(0, 8).map((p, i) => `<div class="ths-nb-row"><span class="k">${i + 1}. ${esc(p.name)}</span><span class="v">${num(p.asset)}</span></div>`).join('') + '</div>';
      }
    }
    if (newsTab === '社区') {
      const v = load(VOTE_KEY, { up: 50, down: 50, n: 0 });
      const danmu = load(DANMU_KEY, []);
      h += `<div class="ths-nb-card"><div class="t">市场情绪 · ${v.n} 人参与</div><div class="d">看涨 <b class="up">${v.up}%</b>　看跌 <b class="down">${v.down}%</b></div></div>`;
      // 实时讨论：机器人追涨杀跌 + 真实登录用户评论，按时间最新在前
      const comments = (quote && quote.comments) || [];
      if (comments.length) {
        h += '<div class="ths-nb-card"><div class="t">实时讨论<span class="ths-nb-tag">AI 散户 + 真实玩家</span></div><div class="ths-comments">' +
          comments.slice(0, 20).map((c) => {
            const tm = new Date(c.t);
            const time = String(tm.getHours()).padStart(2, '0') + ':' + String(tm.getMinutes()).padStart(2, '0');
            const whoTag = c.isPlayer
              ? '<i class="me">玩家</i>'
              : (c.bull ? '<i class="bull">看多</i>' : '<i class="bear">看空</i>');
            // 龙虎榜席位看法：额外的「龙虎榜」标识（买榜/卖榜）
            const lhbTag = c.dragon
              ? `<i class="lhb">龙虎榜·${c.dragonSide === 'buy' ? '买榜' : '卖榜'}</i>`
              : '';
            // 昵称后附资产数据：积分数 / 持股数 / 累计盈亏比例
            const pnl = Number(c.pnlPct) || 0;
            const pnlCls = pnl > 0 ? 'pnl-up' : pnl < 0 ? 'pnl-down' : '';
            const asset = (c.chips != null && c.position != null && c.pnlPct != null)
              ? `<span class="asset">积分 <b>${num(c.chips, 0)}</b> · 持股 <b>${num(c.position, 0)}</b> · 盈亏 <b class="${pnlCls}">${pnl >= 0 ? '+' : ''}${pnl.toFixed(1)}%</b></span>`
              : '';
            return `<div class="thsc">
              <div class="thsc-head"><span class="who">${whoTag}${lhbTag}${esc(c.name)}</span>${asset}<span class="tm">${time}</span></div>
              <div class="txt">${esc(c.text)}</div>
            </div>`;
          }).join('') + '</div></div>';
      }
      if (danmu.length) h += '<div class="ths-nb-card"><div class="t">我的弹幕</div><div class="d">' + danmu.slice(-6).reverse().map((s) => '· ' + esc(s)).join('<br>') + '</div></div>';
    }
    body.innerHTML = h || '<div class="ths-empty">暂无内容</div>';
  }

  // ---------- 绘图（原生 canvas，浅底、涨红跌绿）----------
  const GREEN = '#12a05c', RED = '#e8362e', GOLD = '#e8a33d', GRID = '#eef0f3', AXIS = '#9aa0a8';
  function setupCanvas(id) {
    const cv = $(id);
    if (!cv) return null;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return null;
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    g.font = '9px sans-serif';
    return { g, w, h };
  }
  function drawAll() {
    drawPrice();
    drawVol();
    drawBig();
  }
  function grid(g, padL, padT, plotW, plotH, vals, fmt) {
    g.strokeStyle = GRID; g.fillStyle = AXIS; g.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const yy = padT + i / 4 * plotH;
      g.beginPath(); g.moveTo(padL, yy); g.lineTo(padL + plotW, yy); g.stroke();
      g.fillText(fmt(vals[i]), padL + plotW + 3, yy + 3);
    }
  }
  function scale(vals, padPct) {
    let min = Infinity, max = -Infinity;
    for (const v of vals) { if (!isFinite(v)) continue; min = Math.min(min, v); max = Math.max(max, v); }
    if (min === max) { min -= 0.05; max += 0.05; }
    const pad = (max - min) * (padPct == null ? 0.08 : padPct);
    return { min: min - pad, max: max + pad };
  }

  function drawPrice() {
    const c = setupCanvas('chart');
    if (!c || !quote) return;
    const { g, w, h } = c;
    const padL = 4, padR = 46, padT = 6, padB = 14;
    const plotW = w - padL - padR, plotH = h - padT - padB;
    if (tf === 'line') drawLine(g, plotW, plotH, padL, padT);
    else drawK(g, plotW, plotH, padL, padT);
  }
  function drawLine(g, plotW, plotH, padL, padT) {
    const ser = quote.series || [];
    if (ser.length < 2) return;
    const prices = ser.map((p) => p.p);
    let { min, max } = scale(prices, 0.06);
    // 让昨收落在可视区内
    min = Math.min(min, quote.prevClose * 0.995); max = Math.max(max, quote.prevClose * 1.005);
    const x = (i) => padL + i / (ser.length - 1) * plotW;
    const y = (v) => padT + (max - v) / (max - min) * plotH;
    grid(g, padL, padT, plotW, plotH,
      [max, max - (max - min) / 4, max - (max - min) / 2, max - 3 * (max - min) / 4, min],
      (v) => num(v));
    // 涨跌停与昨收线
    const baseY = y(quote.prevClose);
    if (baseY >= padT && baseY <= padT + plotH) {
      g.strokeStyle = AXIS; g.setLineDash([3, 3]);
      g.beginPath(); g.moveTo(padL, baseY); g.lineTo(padL + plotW, baseY); g.stroke(); g.setLineDash([]);
    }
    // 均价线（累计额/量）
    if (showAvg) {
      let amt = 0, vol = 0;
      const avgPts = ser.map((p) => { amt += p.p * (p.v || 0); vol += (p.v || 0); return vol > 0 ? amt / vol : p.p; });
      g.beginPath();
      avgPts.forEach((v, i) => { i ? g.lineTo(x(i), y(v)) : g.moveTo(x(i), y(v)); });
      g.strokeStyle = GOLD; g.lineWidth = 1.2; g.stroke();
    }
    // 价格线（深色，同花顺分时白底为深灰）
    const color = quote.price >= quote.prevClose ? RED : GREEN;
    g.beginPath();
    ser.forEach((p, i) => { i ? g.lineTo(x(i), y(p.p)) : g.moveTo(x(i), y(p.p)); });
    g.strokeStyle = '#333'; g.lineWidth = 1.4; g.stroke();
    // 最新点
    const lx = x(ser.length - 1), ly = y(ser[ser.length - 1].p);
    g.fillStyle = color; g.beginPath(); g.arc(lx, ly, 2.2, 0, Math.PI * 2); g.fill();
  }
  function aggregateCandles(src, group) {
    if (!src || !src.length) return [];
    const out = [];
    for (let i = 0; i < src.length; i += group) {
      const part = src.slice(i, i + group);
      out.push({ o: part[0].o, c: part[part.length - 1].c,
        h: Math.max.apply(null, part.map((k) => k.h)), l: Math.min.apply(null, part.map((k) => k.l)),
        v: part.reduce((s, k) => s + (k.v || 0), 0) });
    }
    return out;
  }
  function drawK(g, plotW, plotH, padL, padT) {
    const candles = quote.candles || [];
    let cs;
    if (tf === 'week') cs = aggregateCandles(candles, 5);
    else if (tf === 'month') cs = aggregateCandles(candles, 20);
    else if (tf === 'five') cs = candles.slice(-5);
    else cs = candles;
    if (!cs.length) {
      g.fillStyle = AXIS; g.fillText('暂无 ' + ({ day: '日K', week: '周K', month: '月K', five: '五日' }[tf] || '') + ' 数据', padL + 8, padT + 20);
      $('chartMetaTop').textContent = '暂无数据';
      return;
    }
    const vals = [];
    cs.forEach((k) => { vals.push(k.h, k.l); });
    const { min, max } = scale(vals, 0.08);
    const y = (v) => padT + (max - v) / (max - min) * plotH;
    grid(g, padL, padT, plotW, plotH,
      [max, max - (max - min) / 4, max - (max - min) / 2, max - 3 * (max - min) / 4, min],
      (v) => num(v));
    const step = plotW / cs.length, bw = Math.max(2, Math.min(11, step * 0.62));
    cs.forEach((k, i) => {
      const cx = padL + i * step + step / 2;
      const up = k.c >= k.o, col = up ? RED : GREEN;
      g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 1;
      g.beginPath(); g.moveTo(cx, y(k.h)); g.lineTo(cx, y(k.l)); g.stroke();
      const yo = y(k.o), yc = y(k.c);
      g.fillRect(cx - bw / 2, Math.min(yo, yc), bw, Math.max(1.5, Math.abs(yc - yo)));
    });
    $('chartMetaTop').textContent = ({ day: '日K', week: '周K', month: '月K', five: '五日' }[tf]) + ' ' + cs.length + ' 根';
  }

  function drawVol() {
    const c = setupCanvas('volChart');
    if (!c || !quote) return;
    const { g, w, h } = c;
    const padL = 4, padR = 46, padT = 4, padB = 10;
    const plotW = w - padL - padR, plotH = h - padT - padB;
    const ser = (quote.series || []).slice(-90);
    if (ser.length < 2) return;
    const maxV = Math.max.apply(null, ser.map((p) => p.v || 0)) || 1;
    g.fillStyle = AXIS; g.fillText(num(maxV, 0), padL + plotW + 3, padT + 6);
    const step = plotW / ser.length, bw = Math.max(1, Math.min(6, step * 0.7));
    ser.forEach((p, i) => {
      const up = i === 0 ? p.p >= quote.prevClose : p.p >= ser[i - 1].p;
      const bh = ((p.v || 0) / maxV) * plotH;
      g.fillStyle = up ? RED : GREEN;
      g.fillRect(padL + i * step, padT + plotH - bh, bw, bh);
    });
  }
  function drawBig() {
    const c = setupCanvas('bigChart');
    if (!c || !quote) return;
    const { g, w, h } = c;
    const padL = 4, padR = 46, padT = 4, padB = 8;
    const plotW = w - padL - padR, plotH = h - padT - padB;
    const ser = quote.series || [];
    if (ser.length < 2) return;
    let cum = 0;
    const pts = ser.map((p, i) => { if (i) cum += Math.sign(p.p - ser[i - 1].p) * (p.v || 0); return cum; });
    const vals = pts.concat([0]);
    const { min, max } = scale(vals, 0.1);
    const y = (v) => padT + (max - v) / (max - min) * plotH;
    const x = (i) => padL + i / (pts.length - 1) * plotW;
    const zeroY = y(0);
    g.strokeStyle = GRID;
    g.beginPath(); g.moveTo(padL, zeroY); g.lineTo(padL + plotW, zeroY); g.stroke();
    const last = pts[pts.length - 1];
    const col = last >= 0 ? RED : GREEN;
    g.beginPath();
    pts.forEach((v, i) => { i ? g.lineTo(x(i), y(v)) : g.moveTo(x(i), y(v)); });
    g.lineTo(x(pts.length - 1), zeroY); g.lineTo(x(0), zeroY); g.closePath();
    g.fillStyle = last >= 0 ? 'rgba(232,54,46,.12)' : 'rgba(18,160,92,.12)'; g.fill();
    g.beginPath();
    pts.forEach((v, i) => { i ? g.lineTo(x(i), y(v)) : g.moveTo(x(i), y(v)); });
    g.strokeStyle = col; g.lineWidth = 1.2; g.stroke();
  }

  // ---------- 操作 ----------
  async function doOrder() {
    if (!token) { msg('orderMsg', '请先登录'); return; }
    const price = Number($('priceInput').value);
    const qty = Math.floor(Number($('qtyInput').value));
    if (!(price > 0) || !(qty > 0)) { msg('orderMsg', '请填写正确的价格与数量'); return; }
    const btn = $('orderBtn'); btn.disabled = true;
    const r = await post('/api/exchange/order', { side, price, qty });
    btn.disabled = false;
    if (!r.ok) { msg('orderMsg', r.error || '下单失败'); return; }
    msg('orderMsg', (side === 'buy' ? '买入' : '卖出') + '委托已提交', true);
    await refreshPortfolio(); await refresh(); renderOrderBookMini();
  }
  async function doCancel(orderId) {
    const r = await post('/api/exchange/cancel', { orderId });
    if (!r.ok) { msg('orderMsg', r.error || '撤单失败'); return; }
    msg('orderMsg', '撤单成功', true);
    await refreshPortfolio(); await refresh();
  }

  function openSheet(id) { $(id).classList.add('on'); $(id === 'tradeSheet' ? 'tradeMask' : 'helpMask').classList.add('on'); renderOrderBookMini(); }
  function closeSheet(id) { $(id).classList.remove('on'); $(id === 'tradeSheet' ? 'tradeMask' : 'helpMask').classList.remove('on'); }
  function buildHelp() {
    const el = $('helpBody');
    if (!el) return;
    el.innerHTML = `
      <h4>交易时间</h4>
      <p>每 20 分钟为一个完整周期：开盘集合竞价 1 分钟 → 连续竞价 13 分钟 → 收盘集合竞价 1 分钟（合计「一天」15 分钟）→ 休盘 5 分钟 → 次日。</p>
      <h4>撮合规则（参照 A 股）</h4>
      <ul>
        <li>开盘集合竞价：按最大成交量原则定价出开盘价，未成交申报保留进入连续竞价。</li>
        <li>连续竞价：参照 A 股 9:30~11:30 逐笔撮合，价格优先、时间优先，成交价取先挂单方的申报价格。</li>
        <li>收盘集合竞价：按最大成交量原则定价出收盘价，未成交申报收盘全部撤销。</li>
        <li>涨跌停：前收盘价 ×(1±20%)，四舍五入到 0.01。</li>
        <li>T+1：买入成交后满一个完整周期（20 分钟）即可卖出，无需等到日切或休盘结束；每笔买入按各自的成交时刻独立计时，卖出按先进先出解锁。</li>
      </ul>
      <h4>资金与标的</h4>
      <p>钻石股为唯一标的，价格完全由全体玩家与 2000 名 AI 散户的真实挂单撮合驱动，无外部报价。账户欢乐分直接用于交易（1 分 = 1 元）：买入即持仓、卖出即回分，无需入金/出金。总流通股 200 万股、每股面值 1 元。市值/流通/市盈为展示用换算值，非真实财务数据。</p>
      <h4>说明</h4>
      <p>游戏内模拟，仅供娱乐；所有资金与持仓以服务端账本为准，关闭页面后仍在。</p>`;
  }

  function doVote(kind) {
    const v = load(VOTE_KEY, { up: 50, down: 50, n: 0 });
    // 本地演示投票：本机改票，两档合计 100%，仅用于展示市场情绪。
    v.up = kind === 'up' ? 100 : 0;
    v.down = kind === 'down' ? 100 : 0;
    v.n = (v.n || 0) + 1;
    store(VOTE_KEY, v);
    $('voteUpPct').textContent = v.up + '%';
    $('voteDownPct').textContent = v.down + '%';
    $('voteCount').textContent = v.n + '人参与';
    if (newsTab === '社区') renderNews();
  }
  function doDanmu() {
    const txt = window.prompt('输入弹幕（最多 20 字）', '');
    if (!txt) return;
    const list = load(DANMU_KEY, []);
    list.push(String(txt).slice(0, 20));
    store(DANMU_KEY, list.slice(-30));
    $('danmuText').textContent = String(txt).slice(0, 20);
    if (newsTab === '社区') renderNews();
  }
  // 真实登录用户发表评论：写入服务端评论池并持久化，随后刷新行情带的评论流
  async function doComment() {
    const input = $('commentInput');
    const hint = $('commentHint');
    const btn = $('commentSend');
    const text = (input.value || '').trim();
    if (!text) { msg(hint, '请输入内容', false); return; }
    if (!token) { msg(hint, '请先登录', false); return; }
    btn.disabled = true;
    const r = await post('/api/exchange/comment', { text });
    btn.disabled = false;
    if (r.ok) {
      input.value = '';
      msg(hint, '已发表', true);
      // 立即把新评论并入本地 quote 评论流，避免等轮询
      if (r.comment && quote) {
        quote.comments = [r.comment].concat((quote.comments || []).filter((c) => c !== r.comment)).slice(0, 40);
      }
      renderNews();
      renderDanmuScroll();
    } else {
      msg(hint, r.error || '发表失败', false);
    }
    setTimeout(() => { msg(hint, ''); }, 2500);
  }

  // ---------- 事件绑定 ----------
  function bind() {
    $('exitBtn').onclick = () => { location.href = 'index.html'; };
    $('helpBtn').onclick = () => openSheet('helpSheet');
    $('helpClose').onclick = () => closeSheet('helpSheet');
    $('helpMask').onclick = () => closeSheet('helpSheet');
    $('tradeClose').onclick = () => closeSheet('tradeSheet');
    $('tradeMask').onclick = () => closeSheet('tradeSheet');
    $('orderTabBtn').onclick = () => openSheet('tradeSheet');
    $('diagBtn').onclick = () => { newsTab = '简况'; syncNewsTabs(); renderNews(); $('newsBody').scrollIntoView({ behavior: 'smooth', block: 'center' }); };
    $('favBtn').onclick = () => { const on = localStorage.getItem('zjh_ex_fav') === '1'; localStorage.setItem('zjh_ex_fav', on ? '0' : '1'); $('favBtn').firstElementChild.textContent = on ? '加自选' : '已自选'; };
    $('menuBtn').onclick = () => openSheet('helpSheet');
    $('phaseBtn').onclick = () => { newsTab = '公告'; syncNewsTabs(); renderNews(); };
    // 底部股票报价：回到分时图顶部（同花顺点击股票名定位到主图）
    $('quoteShort').onclick = () => { tf = 'line'; syncPeriodTabs(); renderQuote(); drawAll(); $('chart').scrollIntoView({ behavior: 'smooth', block: 'center' }); };
    // 盘后/集合竞价条折叠箭头：展开时跳转到看点里的集合竞价结果
    $('afterFold').onclick = () => {
      const bar = $('afterFold').parentElement;
      bar.classList.toggle('expanded');
      if (bar.classList.contains('expanded')) { newsTab = '看点'; syncNewsTabs(); renderNews(); $('newsBody').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
    };
    if (localStorage.getItem('zjh_ex_fav') === '1') $('favBtn').firstElementChild.textContent = '已自选';

    $('sideBuy').onclick = () => setSide('buy');
    $('sideSell').onclick = () => setSide('sell');
    $('orderBtn').onclick = doOrder;
    $('priceInput').oninput = renderOrderSummary;
    $('qtyInput').oninput = renderOrderSummary;

    document.querySelectorAll('.ths-step').forEach((b) => {
      b.onclick = () => {
        const which = b.getAttribute('data-step'), d = Number(b.getAttribute('data-d'));
        const el = $(which + 'Input');
        let v = Number(el.value) || 0;
        if (which === 'price') v = Math.max(0.01, Math.round((v + d * 0.01) * 100) / 100);
        else v = Math.max(1, v + d);
        el.value = v; renderOrderSummary();
      };
    });
    $('qtyQuick').onclick = (e) => {
      const f = Number(e.target.getAttribute('data-v'));
      if (!f || !me || !me.portfolio) return;
      const price = Number($('priceInput').value) || (quote ? quote.price : 0);
      const q = side === 'buy' ? Math.floor((me.portfolio.cash * f) / Math.max(price, 0.01)) : Math.floor(me.portfolio.sellable * f);
      $('qtyInput').value = Math.max(0, q); renderOrderSummary();
    };
    $('posTabs').onclick = (e) => {
      const t = e.target.getAttribute('data-tab'); if (!t) return;
      posTab = t;
      $('posTabs').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.target));
      renderPositions();
    };
    $('periodTabs').onclick = (e) => {
      const t = e.target.getAttribute('data-tf'); if (!t) return;
      tf = t;
      syncPeriodTabs();
      renderQuote(); drawAll();   // 先行情头再绘图，让 K 线元信息（X根）不被均价覆盖
    };
    $('morePeriod').onclick = () => { newsTab = '简况'; syncNewsTabs(); renderNews(); };
    $('chartSetting').onclick = () => { showAvg = !showAvg; drawPrice(); };
    $('bookTabs').onclick = (e) => {
      const d = e.target.getAttribute('data-depth'); if (!d) return;
      bookMode = d;
      $('bookTabs').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.target));
      renderBook();
    };
    $('bookMore').onclick = () => { bookMode = '10'; $('bookTabs').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.getAttribute('data-depth') === '10')); renderBook(); };
    $('newsTabs').onclick = (e) => {
      const t = e.target.getAttribute('data-nt'); if (!t) return;
      newsTab = t; syncNewsTabs(); renderNews();
    };
    $('voteUp').onclick = () => doVote('up');
    $('voteDown').onclick = () => doVote('down');
    $('danmuBtn').onclick = doDanmu;
    if ($('commentSend')) $('commentSend').onclick = doComment;
    if ($('commentInput')) $('commentInput').onkeydown = (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); doComment(); }
    };
    window.addEventListener('resize', drawAll);
  }
  function setSide(s) {
    side = s;
    $('sideBuy').classList.toggle('on', s === 'buy');
    $('sideSell').classList.toggle('on', s === 'sell');
    renderOrderSummary();
  }
  function syncNewsTabs() {
    $('newsTabs').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.getAttribute('data-nt') === newsTab));
    // 评论输入条仅在社区 Tab 显示
    const box = $('commentBox');
    if (box) box.style.display = newsTab === '社区' ? '' : 'none';
  }
  function syncPeriodTabs() {
    $('periodTabs').querySelectorAll('button[data-tf]').forEach((b) => b.classList.toggle('on', b.getAttribute('data-tf') === tf));
  }

  async function init() {
    token = readToken();
    buildHelp();
    const v = load(VOTE_KEY, { up: 50, down: 50, n: 0 });
    $('voteUpPct').textContent = v.up + '%';
    $('voteDownPct').textContent = v.down + '%';
    $('voteCount').textContent = (v.n || 0) + '人参与';
    bind();
    syncNewsTabs();
    await refresh();
    if (quote && quote.price) $('priceInput').value = quote.price.toFixed(2);
    await refreshPortfolio();
    await refreshBoard();
    renderOrderBookMini();
    pollTimer = setInterval(refresh, POLL_MS);
    boardTimer = setInterval(refreshBoard, BOARD_MS);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
