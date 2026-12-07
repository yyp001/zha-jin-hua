// 钻石交易所前端：行情轮询 + 分时/日K绘制 + 资金出入 + 限价下单 + 盘口 + 持仓/委托/成交 + 排行榜
// 涨=红、跌=绿（中国习惯）。所有资金/持仓以服务端为准，关掉页面再回来仍在。
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const TOKEN_KEY = 'zjh_auth_token';
  const POLL_MS = 1500;
  const BOARD_MS = 5000;

  let token = '';
  let quote = null;
  let book = { buys: [], sells: [] };
  let me = null;              // { portfolio, chips }
  let side = 'buy';
  let posTab = 'hold';
  let tf = 'line';            // line | day
  let pollTimer = null, boardTimer = null;
  let hoverIdx = -1;

  const num = (v, d) => {
    const n = Number(v);
    if (!isFinite(n)) return '—';
    return n.toLocaleString('zh-CN', { minimumFractionDigits: d == null ? 2 : d, maximumFractionDigits: d == null ? 2 : d });
  };
  const pct = (v) => (Number(v) >= 0 ? '+' : '') + Number(v).toFixed(2) + '%';
  const cls = (v) => (Number(v) > 0 ? 'ex-up' : Number(v) < 0 ? 'ex-down' : 'ex-flat');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function msg(el, text, good) {
    const e = typeof el === 'string' ? $(el) : el;
    if (!e) return;
    e.textContent = text || '';
    e.classList.toggle('good', !!good);
  }
  function readToken() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } }

  async function api(path, opts) {
    const url = path + (path.indexOf('?') >= 0 ? '&' : '?') + 'token=' + encodeURIComponent(token);
    const r = await fetch(url, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opts || {}));
    let j = null;
    try { j = await r.json(); } catch (e) { j = { ok: false, error: '网络响应异常' }; }
    return j;
  }
  const post = (p, o) => api(p, { method: 'POST', body: JSON.stringify(o || {}) });

  // ---------- 数据 ----------
  async function refresh() {
    const r = await api('/api/exchange/quote');
    if (!r.ok) return;
    quote = r.quote;
    book = r.book || book;
    // quote 的 me 只含交易账户字段（cash/position...），没有 chips（欢乐分，来自 portfolio 接口）。
    // 合并时保留 chips，避免轮询把 refreshPortfolio 设置的完整 me 覆盖成 undefined。
    if (r.me) me = Object.assign({}, me || {}, r.me, {
      chips: (me && me.chips != null) ? me.chips : (me ? me.chips : undefined),
    });
    renderAll();
  }
  async function refreshPortfolio() {
    if (!token) return;
    const r = await api('/api/exchange/portfolio');
    if (r.ok) { me = { portfolio: r.portfolio, chips: r.chips }; renderAll(); }
  }
  async function refreshBoard() {
    const r = await api('/api/exchange/leaderboard');
    if (!r.ok) return;
    renderBoard(r);
  }

  // ---------- 渲染 ----------
  function renderAll() {
    if (!quote) return;
    $('myChips').textContent = me && me.chips != null ? num(me.chips, 0) : '—';
    // 时钟
    $('exDay').textContent = '第 ' + quote.day + ' 天';
    $('exPhase').textContent = quote.phaseLabel;
    $('exRemain').textContent = fmtRemain(quote.remainMs);
    $('exRemainLabel').textContent = quote.phase === 'break' ? '休盘剩余' : '阶段剩余';
    const span = quote.phase === 'continuous' ? 14 * 60 * 1000 : quote.phase === 'call' ? 60 * 1000 : 5 * 60 * 1000;
    const done = Math.max(0, Math.min(1, 1 - quote.remainMs / span));
    $('exProgress').style.width = (done * 100).toFixed(1) + '%';
    // 行情
    $('curPrice').textContent = num(quote.price);
    const cq = $('curChg');
    cq.textContent = pct(quote.chgPct) + '（' + (Number(quote.chgPct) >= 0 ? '+' : '') + num(quote.price - quote.prevClose) + '）';
    cq.className = 'ex-chg ' + cls(quote.chgPct);
    $('curPrice').className = 'ex-price ' + cls(quote.chgPct);
    $('stOpen').textContent = num(quote.open);
    $('stHigh').textContent = num(quote.high);
    $('stLow').textContent = num(quote.low);
    $('stPrev').textContent = num(quote.prevClose);
    $('stUp').textContent = num(quote.limitUp);
    $('stDown').textContent = num(quote.limitDown);
    $('stVol').textContent = num(quote.volume, 0);
    $('stTurnover').textContent = num(quote.turnover, 0);
    // 盘口
    renderBook();
    // 资金
    renderWallet();
    // 下单摘要
    renderOrderSummary();
    // 持仓
    renderPositions();
    // 图表
    drawChart();
  }

  function fmtRemain(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(s / 60), ss = s % 60;
    return m + ':' + String(ss).padStart(2, '0');
  }

  function renderBook() {
    const buys = (book.buys || []).slice(0, 5);
    const sells = (book.sells || []).slice(0, 5);
    let bh = '<div class="ex-book-col"><div class="ex-book-title">买盘（买方申报）</div>';
    if (!buys.length) bh += '<div class="ex-empty" style="padding:8px 0">暂无买单</div>';
    for (const o of buys) bh += `<div class="ex-book-row ex-book-buy"><span class="p">${num(o.price)}</span><span class="q">${o.qty}</span></div>`;
    bh += '</div>';
    let sh = '<div class="ex-book-col"><div class="ex-book-title">卖盘（卖方申报）</div>';
    if (!sells.length) sh += '<div class="ex-empty" style="padding:8px 0">暂无卖单</div>';
    for (const o of sells) sh += `<div class="ex-book-row ex-book-sell"><span class="p">${num(o.price)}</span><span class="q">${o.qty}</span></div>`;
    sh += '</div>';
    $('bookList').innerHTML = bh + sh;
  }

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
    $('orderBtn').className = 'ex-btn ' + (side === 'buy' ? 'ex-primary' : 'ex-ghost');
    const p = me && me.portfolio;
    const avail = side === 'buy' ? (p ? p.cash : 0) : (p ? p.sellable : 0);
    $('orderSummary').innerHTML = side === 'buy'
      ? `预计冻结 <b>${num(cost)}</b> 筹码 · 可用 <b>${num(avail)}</b> 筹码`
      : `预计卖出 <b>${qty}</b> 股 · 可卖 <b>${avail}</b> 股`;
  }

  function renderPositions() {
    const p = me && me.portfolio;
    const list = $('posList');
    if (!p) { list.innerHTML = '<div class="ex-empty">登录后查看</div>'; return; }
    $('posSum').textContent = '总资产 ' + num(p.totalAsset) + ' · 浮盈亏 ' + pctFrom(p.pnl, p.totalAsset);
    if (posTab === 'hold') {
      if (!p.position) { list.innerHTML = '<div class="ex-empty">暂无持仓</div>'; return; }
      const pnlCls = p.pnl > 0 ? 'ex-up' : p.pnl < 0 ? 'ex-down' : 'ex-flat';
      list.innerHTML = `<div class="ex-row-item">
        <div class="l1"><b>钻石股 DIAMOND</b><span class="${pnlCls}">${pctFrom(p.pnl, p.totalAsset)}</span></div>
        <div class="l2"><span>持仓 ${p.position} 股 · 可卖 ${p.sellable}</span><span>成本 ${num(p.avgCost)}</span></div>
        <div class="l2"><span>市值 ${num(p.marketValue)}</span><span class="${pnlCls}">盈亏 ${num(p.pnl)}</span></div>
        ${p.todayBought ? `<div class="l2"><span>今日买入 ${p.todayBought} 股（T+1 次日可卖）</span></div>` : ''}
      </div>`;
    } else if (posTab === 'order') {
      if (!p.orders || !p.orders.length) { list.innerHTML = '<div class="ex-empty">暂无委托</div>'; return; }
      list.innerHTML = p.orders.map((o) => {
        const left = o.qty - o.filled;
        return `<div class="ex-row-item">
          <div class="l1"><b>${o.side === 'buy' ? '买入' : '卖出'} ${num(o.price)}</b>
            <button type="button" class="ex-cancel" data-oid="${esc(o.id)}">撤单</button></div>
          <div class="l2"><span>委托 ${o.qty} · 已成 ${o.filled} · 未成 ${left}</span><span>${o.reason === 'player' ? '本人委托' : esc(o.reason || '')}</span></div>
        </div>`;
      }).join('');
      list.querySelectorAll('.ex-cancel').forEach((btn) => {
        btn.onclick = () => doCancel(btn.getAttribute('data-oid'));
      });
    } else {
      if (!p.trades || !p.trades.length) { list.innerHTML = '<div class="ex-empty">暂无成交</div>'; return; }
      list.innerHTML = p.trades.map((t) => `<div class="ex-row-item">
        <div class="l1"><b>${num(t.price)} × ${t.qty}</b><span>${new Date(t.t).toLocaleString('zh-CN', { hour12: false })}</span></div>
        <div class="l2"><span>${t.phase === 'call' ? '集合竞价' : '连续竞价'}</span><span>已成交</span></div>
      </div>`).join('');
    }
  }

  function pctFrom(v, base) {
    const b = Number(base) || 0;
    const r = b > 0 ? (Number(v) / b * 100) : 0;
    return (r >= 0 ? '+' : '') + r.toFixed(2) + '%';
  }

  function renderBoard(d) {
    const meta = $('boardMeta');
    const dist = d.botDistribution || {};
    meta.textContent = `${d.botCount || 0} 个 AI 散户同池交易`;
    const list = $('boardList');
    if (!d.players || !d.players.length) {
      list.innerHTML = '<div class="ex-empty">暂无玩家排行（入金后参与排名）</div>';
    } else {
      list.innerHTML = d.players.slice(0, 15).map((p, i) => `<div class="ex-board-row ${p.type === 'player' ? '' : ''}">
        <span class="ex-rank ${i < 3 ? 'top' : ''}">${i + 1}</span>
        <span class="ex-bname">${esc(p.name)}${p.type === 'player' ? '' : ' 🤖'}</span>
        <span class="ex-basset">${num(p.asset)}</span>
      </div>`).join('');
    }
    $('botDist').innerHTML = [
      ['破产(<20)', dist.bankrupt], ['低位(20-150)', dist.low], ['中位(150-300)', dist.mid],
      ['高位(300-600)', dist.high], ['头部(>600)', dist.top],
    ].map((x) => `<span>${x[0]}：${x[1] || 0}</span>`).join('');
  }

  // ---------- 图表（原生 canvas，分时折线 / 日K蜡烛）----------
  function drawChart() {
    const cv = $('chart');
    if (!cv || !quote) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return;
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    if (tf === 'line') drawLine(g, w, h);
    else drawCandles(g, w, h);
  }

  function drawLine(g, w, h) {
    const ser = quote.series || [];
    if (ser.length < 2) return;
    const padL = 8, padR = 54, padT = 12, padB = 20;
    const plotW = w - padL - padR, plotH = h - padT - padB;
    let min = Infinity, max = -Infinity;
    for (const p of ser) { min = Math.min(min, p.p); max = Math.max(max, p.p); }
    if (min === max) { min -= 0.05; max += 0.05; }
    const pad = (max - min) * 0.1; min -= pad; max += pad;
    const x = (i) => padL + i / (ser.length - 1) * plotW;
    const y = (v) => padT + (max - v) / (max - min) * plotH;
    // 网格 + 右轴价格
    g.strokeStyle = 'rgba(255,255,255,.07)'; g.fillStyle = '#8b949e'; g.font = '10px sans-serif';
    for (let i = 0; i <= 4; i++) {
      const yy = padT + i / 4 * plotH;
      g.beginPath(); g.moveTo(padL, yy); g.lineTo(padL + plotW, yy); g.stroke();
      g.fillText(num(max - i / 4 * (max - min)), padL + plotW + 6, yy + 3);
    }
    // 昨收基线
    if (quote.prevClose >= min && quote.prevClose <= max) {
      g.strokeStyle = 'rgba(255,255,255,.22)'; g.setLineDash([4, 4]);
      g.beginPath(); g.moveTo(padL, y(quote.prevClose)); g.lineTo(padL + plotW, y(quote.prevClose)); g.stroke();
      g.setLineDash([]);
    }
    // 面积 + 线
    const up = quote.price >= quote.prevClose;
    const color = up ? '#f6465d' : '#0ecb81';
    g.beginPath();
    ser.forEach((p, i) => { const xx = x(i), yy = y(p.p); i ? g.lineTo(xx, yy) : g.moveTo(xx, yy); });
    g.lineTo(x(ser.length - 1), padT + plotH); g.lineTo(x(0), padT + plotH); g.closePath();
    const grad = g.createLinearGradient(0, padT, 0, padT + plotH);
    grad.addColorStop(0, up ? 'rgba(246,70,93,.25)' : 'rgba(14,203,129,.25)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad; g.fill();
    g.beginPath();
    ser.forEach((p, i) => { const xx = x(i), yy = y(p.p); i ? g.lineTo(xx, yy) : g.moveTo(xx, yy); });
    g.strokeStyle = color; g.lineWidth = 1.6; g.stroke();
    $('rangeInfo').textContent = '区间 ' + num(min) + ' ~ ' + num(max);
  }

  function drawCandles(g, w, h) {
    const cs = quote.candles || [];
    if (!cs.length) { $('rangeInfo').textContent = '暂无日K'; return; }
    const padL = 8, padR = 54, padT = 12, padB = 20;
    const plotW = w - padL - padR, plotH = h - padT - padB;
    let min = Infinity, max = -Infinity;
    for (const c of cs) { min = Math.min(min, c.l); max = Math.max(max, c.h); }
    if (min === max) { min -= 0.05; max += 0.05; }
    const pad = (max - min) * 0.08; min -= pad; max += pad;
    const y = (v) => padT + (max - v) / (max - min) * plotH;
    const n = cs.length, step = plotW / n, bw = Math.max(2, Math.min(12, step * 0.62));
    g.fillStyle = '#8b949e'; g.font = '10px sans-serif'; g.strokeStyle = 'rgba(255,255,255,.07)';
    for (let i = 0; i <= 4; i++) {
      const yy = padT + i / 4 * plotH;
      g.beginPath(); g.moveTo(padL, yy); g.lineTo(padL + plotW, yy); g.stroke();
      g.fillText(num(max - i / 4 * (max - min)), padL + plotW + 6, yy + 3);
    }
    cs.forEach((c, i) => {
      const cx = padL + i * step + step / 2;
      const up = c.c >= c.o;
      g.strokeStyle = up ? '#f6465d' : '#0ecb81';
      g.fillStyle = up ? '#f6465d' : '#0ecb81';
      g.beginPath(); g.moveTo(cx, y(c.h)); g.lineTo(cx, y(c.l)); g.stroke();
      const yo = y(c.o), yc = y(c.c);
      g.fillRect(cx - bw / 2, Math.min(yo, yc), bw, Math.max(1.5, Math.abs(yc - yo)));
    });
    $('rangeInfo').textContent = '日K ' + n + ' 根';
  }

  // ---------- 操作 ----------
  async function doWallet(kind) {
    if (!token) { msg('walletMsg', '请先登录账号'); return; }
    const amount = Math.floor(Number($(kind + 'Input').value));
    if (!(amount > 0)) { msg('walletMsg', '金额必须为正整数'); return; }
    const btn = $(kind + 'Btn');
    btn.disabled = true;
    const r = await post('/api/exchange/' + kind, { amount });
    btn.disabled = false;
    if (!r.ok) { msg('walletMsg', r.error || '操作失败'); return; }
    msg('walletMsg', kind === 'deposit' ? '入金成功' : '出金成功', true);
    await refreshPortfolio();
    await refresh();
  }

  async function doOrder() {
    if (!token) { msg('orderMsg', '请先登录账号'); return; }
    const price = Number($('priceInput').value);
    const qty = Math.floor(Number($('qtyInput').value));
    if (!(price > 0) || !(qty > 0)) { msg('orderMsg', '请填写正确的价格与数量'); return; }
    const btn = $('orderBtn');
    btn.disabled = true;
    const r = await post('/api/exchange/order', { side, price, qty });
    btn.disabled = false;
    if (!r.ok) { msg('orderMsg', r.error || '下单失败'); return; }
    msg('orderMsg', (side === 'buy' ? '买入' : '卖出') + '委托已提交', true);
    await refreshPortfolio();
    await refresh();
  }

  async function doCancel(orderId) {
    const r = await post('/api/exchange/cancel', { orderId });
    if (!r.ok) { msg('orderMsg', r.error || '撤单失败'); return; }
    msg('orderMsg', '撤单成功', true);
    await refreshPortfolio();
    await refresh();
  }

  // ---------- 事件 ----------
  function bind() {
    $('exitBtn').onclick = () => { location.href = 'index.html'; };
    $('sideBuy').onclick = () => { side = 'buy'; $('sideBuy').classList.add('on'); $('sideSell').classList.remove('on'); renderOrderSummary(); };
    $('sideSell').onclick = () => { side = 'sell'; $('sideSell').classList.add('on'); $('sideBuy').classList.remove('on'); renderOrderSummary(); };
    $('depositBtn').onclick = () => doWallet('deposit');
    $('withdrawBtn').onclick = () => doWallet('withdraw');
    $('orderBtn').onclick = doOrder;
    $('priceInput').oninput = renderOrderSummary;
    $('qtyInput').oninput = renderOrderSummary;

    $('priceQuick').onclick = (e) => {
      const k = e.target.getAttribute('data-k');
      if (!k || !quote) return;
      let p;
      if (k === 'down') p = quote.limitDown;
      else if (k === 'up') p = quote.limitUp;
      else p = quote.price * (1 + Number(k) / 100);
      $('priceInput').value = Math.max(quote.limitDown, Math.min(quote.limitUp, p)).toFixed(2);
      renderOrderSummary();
    };
    $('qtyQuick').onclick = (e) => {
      const v = e.target.getAttribute('data-v');
      if (!v) return;
      if (v === 'max') {
        const p = me && me.portfolio;
        if (!p) return;
        const price = Number($('priceInput').value) || quote.price;
        const q = side === 'buy' ? Math.floor(p.cash / Math.max(price, 0.01)) : p.sellable;
        $('qtyInput').value = Math.max(0, q);
      } else $('qtyInput').value = v;
      renderOrderSummary();
    };
    $('posTabs').onclick = (e) => {
      const t = e.target.getAttribute('data-tab');
      if (!t) return;
      posTab = t;
      $('posTabs').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.target));
      renderPositions();
    };
    $('tfRow').onclick = (e) => {
      const t = e.target.getAttribute('data-tf');
      if (!t) return;
      tf = t;
      $('tfRow').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.target));
      $('chartTitle').textContent = t === 'line' ? '钻石股 · 分时走势' : '钻石股 · 日K';
      drawChart();
    };
    window.addEventListener('resize', drawChart);
  }

  async function init() {
    token = readToken();
    bind();
    // 默认价格设为现价
    await refresh();
    if (quote && quote.price) $('priceInput').value = quote.price.toFixed(2);
    await refreshPortfolio();
    await refreshBoard();
    pollTimer = setInterval(refresh, POLL_MS);
    boardTimer = setInterval(refreshBoard, BOARD_MS);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
