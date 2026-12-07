// 虚拟币合约训练前端：实时行情轮询 + 折线图 + 杠杆下单 + 持仓管理
// 资金与持仓全部在服务端/云端：关掉页面再回来，未结算持仓仍在。
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const TOKEN_KEY = 'zjh_auth_token';
  const POLL_MS = 2000;

  let token = '';
  let me = null;
  let quotes = [];           // 全部标的行情
  let positions = [];        // 我的持仓（含实时浮盈亏）
  let curSym = 'BTCUSDT';
  let side = 'long';
  let liquidatedSeenAt = 0;
  let settledSeenAt = 0;      // 价格基准切换提示只弹一次
  let pollTimer = null;
  let feed = null;              // 行情源状态：{status, source, lastUpdate, ...}
  let feedFrozenSeen = false;   // 冻结提示只弹一次
  // 高手排行榜
  let boardTab = 'roi';         // 'roi' 收益率榜 | 'profit' 盈利积分榜
  let boardRows = [];
  let boardMe = null;           // 我的名次（不在前 20 也有）
  let boardTotal = 0;
  let boardAt = 0;
  let boardLoading = false;
  let boardErr = '';
  let traderFor = 0;            // 当前打开资料卡的玩家 id（防止快速点击时旧响应覆盖）
  let traderBadges = [];        // 当前资料卡的奖章（含获得时间），供奖章墙弹窗使用
  let traderBadgeDefs = [];     // 全部奖章定义（展示未解锁条件）

  const num = (v, d) => {
    const n = Number(v);
    if (!isFinite(n)) return '—';
    return n.toLocaleString('zh-CN', { minimumFractionDigits: d ?? 2, maximumFractionDigits: d ?? 2 });
  };
  const pct = (v) => (Number(v) >= 0 ? '+' : '') + Number(v).toFixed(2) + '%';
  const cls = (v) => (Number(v) > 0 ? 'cy-up' : Number(v) < 0 ? 'cy-down' : 'cy-flat');
  // 昵称来自用户输入：插入 HTML 前必须转义，避免把标签当结构渲染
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

  const curQuote = () => quotes.find((q) => q.sym === curSym) || null;

  // ---------- 标的切换 ----------
  function renderSymbols() {
    const box = $('symbolTabs');
    if (!box || !quotes.length) return;
    box.innerHTML = quotes.map((q) => {
      const c = cls(q.chgPct);
      return `<button type="button" class="cy-sym-btn${q.sym === curSym ? ' on' : ''}" data-sym="${q.sym}">
        <b>${q.sym.replace('USDT', '')}</b><small class="${c}">${pct(q.chgPct)}</small></button>`;
    }).join('');
    box.querySelectorAll('.cy-sym-btn').forEach((b) => {
      b.onclick = () => {
        curSym = b.dataset.sym;
        bars = []; barsKey = ''; hoverIdx = -1;
        renderSymbols(); renderQuote(); renderSummary(); refreshChart();
      };
    });
  }

  // ---------- 行情头 ----------
  function renderQuote() {
    const q = curQuote();
    if (!q) return;
    $('symName').textContent = q.name;
    const feedLabel = {
      real: ' · 实时行情',
      sim: ' · 模拟行情',
      frozen: ' · 行情中断·价格冻结',
    };
    $('symSub').textContent = q.sym + (feedLabel[(feed && feed.source)] || ' · 实时模拟行情');
    const d = q.decimals;
    $('curPrice').textContent = num(q.price, d);
    $('curPrice').className = 'cy-price ' + cls(q.chgPct);
    $('curChg').textContent = pct(q.chgPct);
    $('curChg').className = 'cy-chg ' + cls(q.chgPct);
    $('rangeInfo').textContent = `高 ${num(q.high, d)} / 低 ${num(q.low, d)}`;
  }

  // ---------- K 线图：多周期 + 指标 ----------
  // 数据来自交易所 /api/v3/klines（服务端转发并缓存 6s），本地只做渲染与指标计算。
  // 中国习惯：涨=红、跌=绿（与 OKX 一致）。
  const TF_ALL = [
    { k: '15m', label: '15分' }, { k: '1h', label: '1时' }, { k: '4h', label: '4时' },
    { k: '1d', label: '1日' }, { k: '1w', label: '周K' }, { k: '1M', label: '月K' },
    { k: '1m', label: '1分' }, { k: '5m', label: '5分' }, { k: '30m', label: '30分' }, { k: '12h', label: '12时' },
  ];
  const TF_MS = {
    '1m': 6e4, '5m': 3e5, '15m': 9e5, '30m': 1.8e6, '1h': 3.6e6, '2h': 7.2e6,
    '4h': 1.44e7, '6h': 2.16e7, '12h': 4.32e7, '1d': 8.64e7, '1w': 6.048e8, '1M': 2.592e9,
  };
  const IND_ORDER = ['VOL', 'MA', 'EMA', 'WMA', 'VWMA', 'BOLL', 'SAR', 'SR', 'ST', 'ENV', 'VWAP', 'DC', 'AVL'];
  const IND_NAME = {
    VOL: 'VOL', MA: 'MA', EMA: 'EMA', WMA: 'WMA', VWMA: 'VWMA', BOLL: 'BOLL', SAR: 'SAR',
    SR: '撑压线', ST: '超级趋势', ENV: '包络线', VWAP: 'VWAP', DC: '唐奇安通道', AVL: 'AVL',
  };
  const IND = {
    VOL: true, MA: true, EMA: false, WMA: false, VWMA: false, BOLL: false,
    SAR: false, SR: false, ST: false, ENV: false, VWAP: false, DC: false, AVL: false,
  };
  const C = {
    up: '#f6465d', dn: '#0ecb81', ma5: '#f0b90b', ma10: '#38bdf8', ma20: '#e879f9',
    grid: 'rgba(255,255,255,0.05)', txt: 'rgba(139,148,158,0.9)', dim: '#6e7681',
    blue: '#38bdf8', gold: '#f0b90b', violet: '#e879f9', grey: '#8b949e', orange: '#ff9f43',
  };

  let tf = 'line';          // 'line' = 分时（原实时走势线），其余为 K 线周期
  let bars = [];            // [{t,o,h,l,c,v,q}] 交易所 K 线
  let barsKey = '';         // 这批 bars 属于「标的|周期」
  let barsAt = 0;           // 上次拉取时间
  let klineError = '';      // K 线取不到时的提示
  let hoverIdx = -1;        // 十字光标所在 K 线 / 分时点下标

  const TF_LINE = 'line';
  const LINE_MAX = 420;     // 与服务端 MAX_POINTS 一致：近 7 分钟逐秒采样
  const isLine = () => tf === TF_LINE;

  // ----- 指标计算 -----
  function sma(a, n) {
    const o = new Array(a.length).fill(null);
    let s = 0;
    for (let i = 0; i < a.length; i++) {
      s += a[i];
      if (i >= n) s -= a[i - n];
      if (i >= n - 1) o[i] = s / n;
    }
    return o;
  }
  function ema(a, n) {
    const k = 2 / (n + 1); const o = []; let p = null;
    for (let i = 0; i < a.length; i++) { p = p == null ? a[i] : a[i] * k + p * (1 - k); o.push(p); }
    return o;
  }
  function wma(a, n) {
    const o = new Array(a.length).fill(null);
    for (let i = n - 1; i < a.length; i++) {
      let s = 0, w = 0;
      for (let j = 0; j < n; j++) { const wt = j + 1; s += a[i - n + 1 + j] * wt; w += wt; }
      o[i] = s / w;
    }
    return o;
  }
  function vwma(close, vol, n) {
    const o = new Array(close.length).fill(null);
    for (let i = n - 1; i < close.length; i++) {
      let pv = 0, vv = 0;
      for (let j = i - n + 1; j <= i; j++) { pv += close[j] * (vol[j] || 0); vv += (vol[j] || 0); }
      o[i] = vv > 0 ? pv / vv : close[i];
    }
    return o;
  }
  function vwap(barsArr) {
    let pv = 0, vv = 0;
    return barsArr.map((b) => {
      const tp = (b.h + b.l + b.c) / 3;
      pv += tp * (b.v || 0); vv += (b.v || 0);
      return vv > 0 ? pv / vv : b.c;
    });
  }
  function boll(c, n, k) {
    const mid = sma(c, n); const up = [], dn = [];
    for (let i = 0; i < c.length; i++) {
      if (mid[i] == null) { up.push(null); dn.push(null); continue; }
      let s = 0;
      for (let j = i - n + 1; j <= i; j++) s += (c[j] - mid[i]) * (c[j] - mid[i]);
      const sd = Math.sqrt(s / n);
      up.push(mid[i] + k * sd); dn.push(mid[i] - k * sd);
    }
    return { mid, up, dn };
  }
  function sar(high, low, step, max) {
    const n = high.length; const out = new Array(n).fill(null);
    if (n < 3) return out;
    let bull = true, af = step, ep = high[0], s = low[0];
    for (let i = 1; i < n; i++) {
      s = s + af * (ep - s);
      if (bull) {
        if (low[i] < s) { bull = false; s = ep; ep = low[i]; af = step; }
        else if (high[i] > ep) { ep = high[i]; af = Math.min(max, af + step); }
      } else if (high[i] > s) { bull = true; s = ep; ep = high[i]; af = step; }
      else if (low[i] < ep) { ep = low[i]; af = Math.min(max, af + step); }
      out[i] = s;
    }
    return out;
  }
  function supertrend(high, low, close, n, mult) {
    const atr = [];
    for (let i = 0; i < close.length; i++) {
      const tr = i === 0 ? high[0] - low[0]
        : Math.max(high[i] - low[i], Math.abs(high[i] - close[i - 1]), Math.abs(low[i] - close[i - 1]));
      atr.push(i < n ? (i === 0 ? tr : (atr[i - 1] * i + tr) / (i + 1)) : (atr[i - 1] * (n - 1) + tr) / n);
    }
    const line = [], dir = [];
    let upPrev = null, loPrev = null, trend = 1;
    for (let i = 0; i < close.length; i++) {
      const hl2 = (high[i] + low[i]) / 2;
      let up = hl2 + mult * atr[i], lo = hl2 - mult * atr[i];
      if (upPrev != null) up = (up < upPrev || close[i - 1] > upPrev) ? up : upPrev;
      if (loPrev != null) lo = (lo > loPrev || close[i - 1] < loPrev) ? lo : loPrev;
      if (trend === 1 && loPrev != null && close[i] < loPrev) trend = -1;
      else if (trend === -1 && upPrev != null && close[i] > upPrev) trend = 1;
      line.push(trend === 1 ? lo : up); dir.push(trend);
      upPrev = up; loPrev = lo;
    }
    return { line, dir };
  }
  function donchian(high, low, n) {
    const up = [], dn = [], mid = [];
    for (let i = 0; i < high.length; i++) {
      if (i < n - 1) { up.push(null); dn.push(null); mid.push(null); continue; }
      let h = -Infinity, l = Infinity;
      for (let j = i - n + 1; j <= i; j++) { if (high[j] > h) h = high[j]; if (low[j] < l) l = low[j]; }
      up.push(h); dn.push(l); mid.push((h + l) / 2);
    }
    return { up, dn, mid };
  }
  function kdj(high, low, close, n) {
    const K = [], D = [], J = [];
    let pk = 50, pd = 50;
    for (let i = 0; i < close.length; i++) {
      const from = Math.max(0, i - n + 1);
      let h = -Infinity, l = Infinity;
      for (let j = from; j <= i; j++) { if (high[j] > h) h = high[j]; if (low[j] < l) l = low[j]; }
      const rsv = h === l ? 50 : (close[i] - l) / (h - l) * 100;
      pk = (2 / 3) * pk + (1 / 3) * rsv;
      pd = (2 / 3) * pd + (1 / 3) * pk;
      K.push(pk); D.push(pd); J.push(3 * pk - 2 * pd);
    }
    return { K, D, J };
  }
  function macdArr(close, f, sl, sig) {
    const ef = ema(close, f), es = ema(close, sl);
    const dif = ef.map((v, i) => v - es[i]);
    const dea = ema(dif, sig);
    return { dif, dea, hist: dif.map((v, i) => 2 * (v - dea[i])) };
  }

  // ----- 实时价并入最后一根 K 线 -----
  function syncLiveBar() {
    const q = curQuote();
    if (!q || !bars.length) return;
    const span = TF_MS[tf] || 9e5;
    const t = Date.now();
    const last = bars[bars.length - 1];
    if (t >= last.t + span) {
      bars.push({ t, o: q.price, h: q.price, l: q.price, c: q.price, v: 0, q: 0 });
      if (bars.length > 320) bars.shift();
      return;
    }
    last.c = q.price;
    if (q.price > last.h) last.h = q.price;
    if (q.price < last.l) last.l = q.price;
  }

  async function loadKlines(force) {
    if (isLine()) { drawChart(); return; }
    const key = curSym + '|' + tf;
    if (!force && barsKey === key && Date.now() - barsAt < 15000) return;
    const r = await api('/api/crypto/klines?symbol=' + encodeURIComponent(curSym) + '&interval=' + tf + '&limit=200');
    if (r && r.ok && Array.isArray(r.bars) && r.bars.length) {
      bars = r.bars; barsKey = key; barsAt = Date.now(); klineError = '';
    } else {
      bars = []; barsKey = key; barsAt = Date.now();
      klineError = (r && r.error) || 'K 线加载失败';
    }
    drawChart();
  }

  function refreshChart() {
    // 分时直接用轮询拿到的逐秒序列重绘，不需要额外请求
    if (isLine()) { drawChart(); return; }
    const key = curSym + '|' + tf;
    if (barsKey !== key || Date.now() - barsAt > 15000) { loadKlines().catch(() => {}); return; }
    syncLiveBar();
    drawChart();
  }

  // ----- 分时走势：近 7 分钟逐秒采样点，还原原「实时走势」折线图 -----
  function lineView() {
    const q = curQuote();
    const s = (q && Array.isArray(q.series)) ? q.series : [];
    return s.map((x) => ({ t: Number(x.t), p: Number(x.p) }))
      .filter((x) => isFinite(x.p) && x.p > 0)
      .slice(-LINE_MAX);
  }

  function drawLineChart(g, W, H, q) {
    const dec = q.decimals;
    const series = lineView();
    const leg = $('maLegend');
    if (series.length < 2) {
      g.fillStyle = C.dim; g.textAlign = 'center';
      g.fillText('正在采集实时走势…', W / 2, H / 2);
      if (leg) leg.textContent = '分时 · 等待行情数据';
      return;
    }
    const PAD_R = 58, PAD_L = 3, PAD_T = 8, PAD_B = 16;
    const plotW = W - PAD_R - PAD_L;
    const plotH = H - PAD_T - PAD_B;
    const n = series.length;
    const pts = series.map((x) => x.p);
    const xOf = (i) => PAD_L + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);

    let hi = Math.max(...pts), lo = Math.min(...pts);
    if (!isFinite(hi) || !isFinite(lo) || hi === lo) { hi = (hi || 1) * 1.001; lo = (lo || 1) * 0.999; }
    const padP = (hi - lo) * 0.10; hi += padP; lo -= padP;
    const yOf = (v) => PAD_T + (hi - v) / (hi - lo) * plotH;

    const up = pts[n - 1] >= pts[0];
    const col = up ? C.up : C.dn;

    // 网格 + 右轴价格
    g.textAlign = 'left'; g.font = '10px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    for (let i = 0; i <= 4; i++) {
      const v = lo + (hi - lo) * (i / 4);
      const yy = yOf(v);
      g.strokeStyle = C.grid;
      g.beginPath(); g.moveTo(PAD_L, yy + .5); g.lineTo(PAD_L + plotW, yy + .5); g.stroke();
      g.fillStyle = C.txt;
      g.fillText(num(v, dec), PAD_L + plotW + 5, Math.max(PAD_T + 7, Math.min(PAD_T + plotH - 7, yy)));
    }

    // 竖向时间网格
    const ticks = plotW >= 420 ? 4 : 3;
    for (let i = 0; i <= ticks; i++) {
      const idx = Math.round((n - 1) * (i / ticks));
      g.strokeStyle = 'rgba(255,255,255,0.035)';
      g.beginPath(); g.moveTo(xOf(idx) + .5, PAD_T); g.lineTo(xOf(idx) + .5, PAD_T + plotH); g.stroke();
    }

    // 面积渐变 + 折线
    const grad = g.createLinearGradient(0, PAD_T, 0, PAD_T + plotH);
    grad.addColorStop(0, up ? 'rgba(246,70,93,0.26)' : 'rgba(14,203,129,0.24)');
    grad.addColorStop(1, up ? 'rgba(246,70,93,0.03)' : 'rgba(14,203,129,0.03)');
    g.beginPath();
    g.moveTo(xOf(0), yOf(pts[0]));
    for (let i = 1; i < n; i++) g.lineTo(xOf(i), yOf(pts[i]));
    g.lineTo(xOf(n - 1), PAD_T + plotH);
    g.lineTo(xOf(0), PAD_T + plotH);
    g.closePath(); g.fillStyle = grad; g.fill();

    g.beginPath();
    g.moveTo(xOf(0), yOf(pts[0]));
    for (let i = 1; i < n; i++) g.lineTo(xOf(i), yOf(pts[i]));
    g.strokeStyle = col; g.lineWidth = 1.6; g.lineJoin = 'round'; g.stroke();

    // 开仓价参考线
    const myPos = positions.filter((p) => p.symbol === curSym);
    g.setLineDash([4, 4]);
    for (const p of myPos) {
      if (p.entryPrice < lo || p.entryPrice > hi) continue;
      const yy = yOf(p.entryPrice);
      g.strokeStyle = p.side === 'long' ? 'rgba(246,70,93,0.7)' : 'rgba(14,203,129,0.7)';
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(PAD_L, yy + .5); g.lineTo(PAD_L + plotW, yy + .5); g.stroke();
      g.fillStyle = p.side === 'long' ? 'rgba(246,70,93,0.95)' : 'rgba(14,203,129,0.95)';
      g.textAlign = 'right';
      g.fillText((p.side === 'long' ? '多 ' : '空 ') + num(p.entryPrice, dec), PAD_L + plotW - 2, yy - 7);
    }
    g.setLineDash([]);

    // 末点光点 + 现价标签（右轴）
    const lx = xOf(n - 1), ly = yOf(pts[n - 1]);
    g.beginPath(); g.arc(lx, ly, 3.2, 0, Math.PI * 2); g.fillStyle = col; g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.6)'; g.lineWidth = 1; g.stroke();
    {
      const tagY = Math.max(PAD_T + 8, Math.min(PAD_T + plotH - 8, ly));
      g.fillStyle = col;
      g.fillRect(PAD_L + plotW + 1, tagY - 8, PAD_R - 3, 16);
      g.fillStyle = '#0d1117'; g.textAlign = 'left';
      g.fillText(num(pts[n - 1], dec), PAD_L + plotW + 5, tagY);
    }

    // 时间刻度
    g.fillStyle = C.txt; g.textAlign = 'center'; g.textBaseline = 'top';
    const fmtHMS = (t) => {
      const d = new Date(t); const p2 = (v) => String(v).padStart(2, '0');
      return `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
    };
    for (let i = 0; i <= ticks; i++) {
      const idx = Math.round((n - 1) * (i / ticks));
      const label = fmtHMS(series[idx].t);
      const tw = g.measureText(label).width;
      const cx = Math.max(PAD_L + tw / 2, Math.min(PAD_L + plotW - tw / 2, xOf(idx)));
      g.fillText(label, cx, PAD_T + plotH + 4);
    }
    g.textBaseline = 'middle';

    // 十字光标
    if (hoverIdx >= 0 && hoverIdx < n) {
      const pt = series[hoverIdx];
      const xx = xOf(hoverIdx), yy = yOf(pt.p);
      g.strokeStyle = 'rgba(230,237,243,.45)'; g.lineWidth = 1; g.setLineDash([3, 3]);
      g.beginPath(); g.moveTo(xx + .5, PAD_T); g.lineTo(xx + .5, PAD_T + plotH); g.stroke();
      g.beginPath(); g.moveTo(PAD_L, yy + .5); g.lineTo(PAD_L + plotW, yy + .5); g.stroke();
      g.setLineDash([]);
      g.fillStyle = '#2f3540';
      g.fillRect(PAD_L + plotW + 1, yy - 7, PAD_R - 2, 14);
      g.fillStyle = '#e6edf3'; g.textAlign = 'left';
      g.fillText(num(pt.p, dec), PAD_L + plotW + 5, yy);
      // 时间标
      const label = fmtHMS(pt.t);
      const tw = g.measureText(label).width + 10;
      g.fillStyle = '#2f3540';
      g.fillRect(Math.max(0, Math.min(W - tw, xx - tw / 2)), PAD_T + plotH + 2, tw, 13);
      g.fillStyle = '#e6edf3'; g.textAlign = 'center';
      g.fillText(label, Math.max(tw / 2, Math.min(W - tw / 2, xx)), PAD_T + plotH + 8);
      // 明细
      const diff = pt.p - pts[0];
      const pctV = pts[0] ? (diff / pts[0]) * 100 : 0;
      g.textAlign = 'left';
      g.fillStyle = 'rgba(13,17,23,.86)';
      g.fillRect(PAD_L + 2, PAD_T + 2, 168, 34);
      g.fillStyle = C.txt;
      g.fillText(fmtHMS(pt.t) + '　价格 ' + num(pt.p, dec), PAD_L + 6, PAD_T + 12);
      g.fillStyle = diff >= 0 ? C.up : C.dn;
      g.fillText('较区间起点 ' + (diff >= 0 ? '+' : '') + num(diff, dec) + '（' + (pctV >= 0 ? '+' : '') + pctV.toFixed(2) + '%）', PAD_L + 6, PAD_T + 24);
    }

    // 图例
    if (leg) {
      const diff = pts[n - 1] - pts[0];
      const pctV = pts[0] ? (diff / pts[0]) * 100 : 0;
      leg.innerHTML = `<b style="color:${up ? C.up : C.dn}">分时 · 近 7 分钟</b>　` +
        `现价 <b style="color:${up ? C.up : C.dn}">${num(pts[n - 1], dec)}</b>　` +
        `区间 <span style="color:${up ? C.up : C.dn}">${diff >= 0 ? '+' : ''}${num(diff, dec)}（${pctV >= 0 ? '+' : ''}${pctV.toFixed(2)}%）</span>`;
    }
  }

  // ----- 绘制 -----
  function drawChart() {
    const cv = $('chart');
    const q = curQuote();
    if (!cv || !q) return;
    const wrap = cv.parentElement;
    const W = Math.max(240, wrap.clientWidth);
    const H = Math.max(200, wrap.clientHeight);
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    g.font = '10px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    g.textBaseline = 'middle';

    if (isLine()) { drawLineChart(g, W, H, q); return; }

    const dec = q.decimals;
    const view = bars.slice(-180);
    if (!view.length) {
      g.fillStyle = C.dim;
      g.textAlign = 'center';
      g.fillText(klineError || 'K 线加载中…', W / 2, H / 2);
      const leg = $('maLegend'); if (leg) leg.textContent = klineError || '—';
      return;
    }

    const PAD_R = 58, PAD_L = 3, PAD_T = 4, PAD_B = 16, GAP = 7;
    const plotW = W - PAD_R - PAD_L;
    const totalH = H - PAD_T - PAD_B;
    const showVol = IND.VOL;
    const wMain = showVol ? 0.54 : 0.56;
    const wVol = 0.13, wKdj = 0.14, wMacd = 0.19;
    const gaps = GAP * ((showVol ? 3 : 2));
    const usable = totalH - gaps;
    const hMain = usable * wMain;
    const hVol = showVol ? usable * wVol : 0;
    const hKdj = usable * wKdj;
    const hMacd = usable * wMacd;

    let y = PAD_T;
    const pMain = { y0: y, y1: y + hMain }; y = pMain.y1 + GAP;
    const pVol = showVol ? { y0: y, y1: y + hVol } : null; if (showVol) y = pVol.y1 + GAP;
    const pKdj = { y0: y, y1: y + hKdj }; y = pKdj.y1 + GAP;
    const pMacd = { y0: y, y1: y + hMacd };

    const n = view.length;
    const slot = plotW / n;
    const xOf = (i) => PAD_L + slot * (i + 0.5);
    const barW = Math.max(1, Math.min(9, slot * 0.66));

    const highs = view.map((b) => b.h), lows = view.map((b) => b.l), closes = view.map((b) => b.c);
    const vols = view.map((b) => b.v || 0);
    let hi = Math.max(...highs), lo = Math.min(...lows);
    if (!isFinite(hi) || !isFinite(lo) || hi === lo) { hi = (hi || 1) * 1.01; lo = (lo || 1) * 0.99; }
    const padP = (hi - lo) * 0.08; hi += padP; lo -= padP;
    const yP = (v) => pMain.y0 + (hi - v) / (hi - lo) * (pMain.y1 - pMain.y0);

    // 主图网格 + 价格刻度
    g.textAlign = 'left';
    for (let i = 0; i <= 4; i++) {
      const v = lo + (hi - lo) * (i / 4);
      const yy = yP(v);
      g.strokeStyle = C.grid;
      g.beginPath(); g.moveTo(PAD_L, yy + .5); g.lineTo(PAD_L + plotW, yy + .5); g.stroke();
      g.fillStyle = C.txt;
      // 夹住上下边界，否则最高/最低那行标签会被画布边缘切掉半个字
      g.fillText(num(v, dec), PAD_L + plotW + 5, Math.max(pMain.y0 + 7, Math.min(pMain.y1 - 7, yy)));
    }
    // 竖向网格（时间）
    const ticks = plotW >= 420 ? 4 : 3;
    for (let i = 0; i <= ticks; i++) {
      const idx = Math.round((n - 1) * (i / ticks));
      const xx = xOf(idx);
      g.strokeStyle = 'rgba(255,255,255,0.035)';
      g.beginPath(); g.moveTo(xx + .5, pMain.y0); g.lineTo(xx + .5, pMacd.y1); g.stroke();
    }

    // K 线实体
    view.forEach((b, i) => {
      const up = b.c >= b.o;
      const col = up ? C.up : C.dn;
      const x = xOf(i);
      g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 1;
      const yh = yP(b.h), yl = yP(b.l);
      g.beginPath(); g.moveTo(x, yh); g.lineTo(x, yl); g.stroke();
      const yo = yP(b.o), yc = yP(b.c);
      const top = Math.min(yo, yc);
      const hh = Math.max(1, Math.abs(yc - yo));
      if (barW <= 1.5) { g.fillRect(x - 0.5, top, 1, hh); }
      else g.fillRect(x - barW / 2, top, barW, hh);
    });

    // 主图叠加指标
    const line = (vals, color, width, dashed) => {
      if (!vals) return;
      g.beginPath(); g.strokeStyle = color; g.lineWidth = width || 1.3;
      if (dashed) g.setLineDash([3, 3]);
      let started = false;
      for (let i = 0; i < vals.length; i++) {
        const v = vals[i];
        if (v == null || !isFinite(v)) { started = false; continue; }
        const px = xOf(i), py = yP(v);
        if (!started) { g.moveTo(px, py); started = true; } else g.lineTo(px, py);
      }
      g.stroke(); g.setLineDash([]);
    };

    let maVals = null;
    if (IND.MA) {
      const m5 = sma(closes, 5), m10 = sma(closes, 10), m20 = sma(closes, 20);
      line(m5, C.ma5, 1.2); line(m10, C.ma10, 1.2); line(m20, C.ma20, 1.2);
      maVals = { m5, m10, m20 };
    }
    if (IND.EMA) { line(ema(closes, 7), C.gold, 1.1); line(ema(closes, 30), C.blue, 1.1); }
    if (IND.WMA) { line(wma(closes, 10), C.gold, 1.1); line(wma(closes, 30), C.violet, 1.1); }
    if (IND.VWMA) { line(vwma(closes, vols, 20), C.orange, 1.2); }
    if (IND.BOLL) {
      const bb = boll(closes, 20, 2);
      line(bb.up, C.gold, 1.15); line(bb.mid, C.blue, 1.15); line(bb.dn, C.gold, 1.15);
    }
    if (IND.SAR) {
      const s = sar(highs, lows, 0.02, 0.2);
      g.fillStyle = C.gold;
      s.forEach((v, i) => {
        if (v == null) return;
        g.beginPath(); g.arc(xOf(i), yP(v), 1.6, 0, Math.PI * 2); g.fill();
      });
    }
    if (IND.DC) {
      const dc = donchian(highs, lows, 20);
      line(dc.up, C.grey, 1.1, true); line(dc.mid, 'rgba(139,148,158,.5)', 1, true); line(dc.dn, C.grey, 1.1, true);
    }
    if (IND.ENV) {
      const mid = sma(closes, 20);
      line(mid.map((v) => (v == null ? null : v * 1.025)), C.gold, 1, true);
      line(mid.map((v) => (v == null ? null : v * 0.975)), C.gold, 1, true);
    }
    if (IND.VWAP) line(vwap(view), C.orange, 1.3);
    if (IND.ST) {
      const st = supertrend(highs, lows, closes, 10, 3);
      for (let i = 1; i < st.line.length; i++) {
        g.beginPath(); g.strokeStyle = st.dir[i] === 1 ? C.dn : C.up; g.lineWidth = 1.6;
        g.moveTo(xOf(i - 1), yP(st.line[i - 1])); g.lineTo(xOf(i), yP(st.line[i])); g.stroke();
      }
    }
    if (IND.SR) {
      // 撑压线：取最近 60 根的分形高低点为枢轴，画最近 2 条压力 + 2 条支撑
      const piv = [];
      const from = Math.max(2, n - 60);
      for (let i = from; i < n - 2; i++) {
        const isH = highs[i] > highs[i - 1] && highs[i] > highs[i - 2] && highs[i] >= highs[i + 1] && highs[i] >= highs[i + 2];
        const isL = lows[i] < lows[i - 1] && lows[i] < lows[i - 2] && lows[i] <= lows[i + 1] && lows[i] <= lows[i + 2];
        if (isH) piv.push({ v: highs[i], type: 'R' });
        if (isL) piv.push({ v: lows[i], type: 'S' });
      }
      const res = piv.filter((p) => p.type === 'R' && p.v > closes[n - 1]).slice(-2);
      const sup = piv.filter((p) => p.type === 'S' && p.v < closes[n - 1]).slice(-2);
      [...res, ...sup].forEach((p) => {
        const yy = yP(p.v);
        g.strokeStyle = p.type === 'R' ? 'rgba(246,70,93,.45)' : 'rgba(14,203,129,.45)';
        g.setLineDash([4, 4]); g.lineWidth = 1;
        g.beginPath(); g.moveTo(PAD_L, yy + .5); g.lineTo(PAD_L + plotW, yy + .5); g.stroke();
        g.setLineDash([]);
        g.fillStyle = p.type === 'R' ? 'rgba(246,70,93,.85)' : 'rgba(14,203,129,.85)';
        g.textAlign = 'left';
        g.fillText(p.type === 'R' ? '压力' : '支撑', PAD_L + 4, yy - 6);
      });
    }

    // 开仓价参考线
    const myPos = positions.filter((p) => p.symbol === curSym);
    g.setLineDash([4, 4]);
    for (const p of myPos) {
      if (p.entryPrice < lo || p.entryPrice > hi) continue;
      const yy = yP(p.entryPrice);
      g.strokeStyle = p.side === 'long' ? 'rgba(246,70,93,0.75)' : 'rgba(14,203,129,0.75)';
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(PAD_L, yy + .5); g.lineTo(PAD_L + plotW, yy + .5); g.stroke();
      g.fillStyle = p.side === 'long' ? 'rgba(246,70,93,0.95)' : 'rgba(14,203,129,0.95)';
      g.textAlign = 'right';
      g.fillText((p.side === 'long' ? '多 ' : '空 ') + num(p.entryPrice, dec), PAD_L + plotW - 2, yy - 6);
    }
    g.setLineDash([]);

    // 现价标签（右轴）：与交易所一致的红涨绿跌
    {
      const lastP = view[n - 1].c;
      const yy = Math.max(pMain.y0 + 7, Math.min(pMain.y1 - 7, yP(lastP)));
      const up = view[n - 1].c >= view[n - 1].o;
      g.fillStyle = up ? C.up : C.dn;
      g.fillRect(PAD_L + plotW + 1, yy - 8, PAD_R - 3, 16);
      g.fillStyle = '#0d1117'; g.textAlign = 'left';
      g.fillText(num(lastP, dec), PAD_L + plotW + 5, yy);
    }

    // VOL 副图
    if (pVol) {
      const maxV = Math.max(...vols) || 1;
      g.strokeStyle = C.grid;
      g.beginPath(); g.moveTo(PAD_L, pVol.y1 + .5); g.lineTo(PAD_L + plotW, pVol.y1 + .5); g.stroke();
      view.forEach((b, i) => {
        const up = b.c >= b.o;
        g.fillStyle = up ? 'rgba(246,70,93,.55)' : 'rgba(14,203,129,.55)';
        const h = (b.v || 0) / maxV * (pVol.y1 - pVol.y0 - 10);
        const x = xOf(i);
        g.fillRect(x - Math.max(0.8, barW / 2), pVol.y1 - h, Math.max(1.4, barW), Math.max(1, h));
      });
      if (IND.AVL) {
        const mv = sma(vols, 5);
        const yV = (v) => pVol.y1 - (v / maxV) * (pVol.y1 - pVol.y0 - 10);
        g.beginPath(); g.strokeStyle = C.gold; g.lineWidth = 1.1;
        let st = false;
        mv.forEach((v, i) => { if (v == null) return; const px = xOf(i), py = yV(v); if (!st) { g.moveTo(px, py); st = true; } else g.lineTo(px, py); });
        g.stroke();
      }
      // 量能刻度
      g.fillStyle = C.txt; g.textAlign = 'left';
      g.fillText('VOL ' + num(vols[n - 1], 2), PAD_L + plotW + 5, pVol.y0 + 8);
      const lastBar = view[n - 1];
      if (lastBar.q) {
        g.fillText('≈' + num(lastBar.q / 1e6, 2) + 'M', PAD_L + plotW + 5, pVol.y0 + 20);
      }
    }

    // KDJ 副图
    {
      const k = kdj(highs, lows, closes, 9);
      const all = [...k.K, ...k.D, ...k.J].filter((v) => isFinite(v));
      let a = Math.min(...all), b = Math.max(...all);
      if (a === b) { a -= 1; b += 1; }
      const pd = (b - a) * 0.1; a -= pd; b += pd;
      const yK = (v) => pKdj.y0 + (b - v) / (b - a) * (pKdj.y1 - pKdj.y0);
      g.strokeStyle = C.grid;
      [20, 50, 80].forEach((lv) => {
        if (lv < a || lv > b) return;
        g.beginPath(); g.moveTo(PAD_L, yK(lv) + .5); g.lineTo(PAD_L + plotW, yK(lv) + .5); g.stroke();
      });
      const pl = (vals, color) => {
        g.beginPath(); g.strokeStyle = color; g.lineWidth = 1.2;
        vals.forEach((v, i) => { const px = xOf(i), py = yK(v); if (i === 0) g.moveTo(px, py); else g.lineTo(px, py); });
        g.stroke();
      };
      pl(k.K, C.gold); pl(k.D, C.blue); pl(k.J, C.violet);
      g.textAlign = 'left'; g.font = '10px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
      let x2 = PAD_L + 4;
      const putK = (t, c) => { g.fillStyle = c; g.fillText(t, x2, pKdj.y0 + 8); x2 += g.measureText(t).width + 8; };
      putK('K: ' + k.K[n - 1].toFixed(1), C.gold);
      putK('D: ' + k.D[n - 1].toFixed(1), C.blue);
      putK('J: ' + k.J[n - 1].toFixed(1), C.violet);
      g.fillStyle = C.txt; g.textAlign = 'left';
      g.fillText(Math.round(b).toString(), PAD_L + plotW + 5, pKdj.y0 + 8);
      g.fillText(Math.round(a).toString(), PAD_L + plotW + 5, pKdj.y1 - 6);
    }

    // MACD 副图
    {
      const m = macdArr(closes, 12, 26, 9);
      const all = [...m.dif, ...m.dea, ...m.hist].filter((v) => isFinite(v));
      const mx = Math.max(...all.map((v) => Math.abs(v))) || 1;
      const yM = (v) => pMacd.y1 - (v / (mx * 1.15)) * (pMacd.y1 - pMacd.y0) / 2 - (pMacd.y1 - pMacd.y0) / 2;
      g.strokeStyle = C.grid;
      g.beginPath(); g.moveTo(PAD_L, yM(0) + .5); g.lineTo(PAD_L + plotW, yM(0) + .5); g.stroke();
      const zero = yM(0);
      view.forEach((b, i) => {
        const v = m.hist[i];
        const yy = yM(v);
        g.fillStyle = v >= 0 ? 'rgba(246,70,93,.85)' : 'rgba(14,203,129,.85)';
        const x = xOf(i);
        g.fillRect(x - Math.max(0.8, barW / 2), Math.min(yy, zero), Math.max(1.2, barW), Math.max(1, Math.abs(yy - zero)));
      });
      const pl = (vals, color) => {
        g.beginPath(); g.strokeStyle = color; g.lineWidth = 1.2;
        vals.forEach((v, i) => { const px = xOf(i), py = yM(v); if (i === 0) g.moveTo(px, py); else g.lineTo(px, py); });
        g.stroke();
      };
      pl(m.dif, C.gold); pl(m.dea, C.blue);
      g.textAlign = 'left'; g.font = '10px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
      let x2 = PAD_L + 4;
      const putM = (t, c) => { g.fillStyle = c; g.fillText(t, x2, pMacd.y0 + 8); x2 += g.measureText(t).width + 8; };
      putM('DIF: ' + m.dif[n - 1].toFixed(2), C.gold);
      putM('DEA: ' + m.dea[n - 1].toFixed(2), C.blue);
      putM('MACD: ' + m.hist[n - 1].toFixed(2), m.hist[n - 1] >= 0 ? C.up : C.dn);
    }

    // 时间刻度
    g.fillStyle = C.txt; g.textAlign = 'center'; g.textBaseline = 'top';
    const fmtT = (t) => {
      const d = new Date(t);
      const p = (v) => String(v).padStart(2, '0');
      if (tf === '1d' || tf === '1w' || tf === '1M') return `${p(d.getMonth() + 1)}/${p(d.getDate())}`;
      return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
    };
    for (let i = 0; i <= ticks; i++) {
      const idx = Math.round((n - 1) * (i / ticks));
      const label = fmtT(view[idx].t);
      const tw = g.measureText(label).width;
      const cx = Math.max(PAD_L + tw / 2, Math.min(PAD_L + plotW - tw / 2, xOf(idx)));
      g.fillText(label, cx, pMacd.y1 + 4);
    }
    g.textBaseline = 'middle';

    // 十字光标
    if (hoverIdx >= 0 && hoverIdx < n) {
      const b = view[hoverIdx];
      const xx = xOf(hoverIdx);
      g.strokeStyle = 'rgba(230,237,243,.45)'; g.lineWidth = 1;
      g.setLineDash([3, 3]);
      g.beginPath(); g.moveTo(xx + .5, pMain.y0); g.lineTo(xx + .5, pMacd.y1); g.stroke();
      const yy = yP(b.c);
      g.beginPath(); g.moveTo(PAD_L, yy + .5); g.lineTo(PAD_L + plotW, yy + .5); g.stroke();
      g.setLineDash([]);
      // 价格标
      g.fillStyle = '#2f3540';
      g.fillRect(PAD_L + plotW + 1, yy - 7, PAD_R - 2, 14);
      g.fillStyle = '#e6edf3'; g.textAlign = 'left';
      g.fillText(num(b.c, dec), PAD_L + plotW + 5, yy);
      // 时间标
      const label = fmtT(b.t);
      g.fillStyle = '#2f3540';
      const tw = g.measureText(label).width + 10;
      g.fillRect(Math.max(0, Math.min(W - tw, xx - tw / 2)), pMacd.y1 + 2, tw, 13);
      g.fillStyle = '#e6edf3'; g.textAlign = 'center';
      g.fillText(label, Math.max(tw / 2, Math.min(W - tw / 2, xx)), pMacd.y1 + 8);
      // 明细
      g.textAlign = 'left';
      g.fillStyle = 'rgba(13,17,23,.86)';
      g.fillRect(PAD_L + 2, pMain.y0 + 2, 158, 46);
      g.fillStyle = C.txt;
      g.fillText(`${fmtT(b.t)}`, PAD_L + 6, pMain.y0 + 12);
      g.fillText(`开 ${num(b.o, dec)}  高 ${num(b.h, dec)}`, PAD_L + 6, pMain.y0 + 24);
      g.fillText(`低 ${num(b.l, dec)}  收 ${num(b.c, dec)}`, PAD_L + 6, pMain.y0 + 36);
    }

    // MA 图例（DOM，跟随最新一根）
    const leg = $('maLegend');
    if (leg) {
      const i = n - 1;
      const f = (v) => (v == null ? '—' : num(v, dec));
      const bits = [];
      if (IND.MA && maVals) {
        bits.push(`<b style="color:${C.ma5}">MA5 ${f(maVals.m5[i])}</b>`);
        bits.push(`<b style="color:${C.ma10}">MA10 ${f(maVals.m10[i])}</b>`);
        bits.push(`<b style="color:${C.ma20}">MA20 ${f(maVals.m20[i])}</b>`);
      }
      if (IND.BOLL) bits.push(`<b style="color:${C.gold}">BOLL(20,2)</b>`);
      if (IND.VWAP) bits.push(`<b style="color:${C.orange}">VWAP</b>`);
      if (IND.ST) bits.push(`<b style="color:${C.grey}">超级趋势(10,3)</b>`);
      if (IND.DC) bits.push(`<b style="color:${C.grey}">唐奇安(20)</b>`);
      if (!bits.length) {
        const b = view[n - 1];
        bits.push(`开 ${num(b.o, dec)}　高 ${num(b.h, dec)}　低 ${num(b.l, dec)}　收 ${num(b.c, dec)}`);
      }
      leg.innerHTML = bits.join('　');
      if (klineError) leg.innerHTML = klineError;
    }
  }

  // 十字光标：按住/拖动查看单根 K 线（分时模式看单个采样点）
  function bindCrosshair() {
    const cv = $('chart');
    if (!cv) return;
    const pick = (ev) => {
      const rect = cv.getBoundingClientRect();
      const cx = (ev.touches ? ev.touches[0].clientX : ev.clientX) - rect.left;
      const n = isLine() ? lineView().length : Math.min(180, bars.length);
      if (n < 2) { hoverIdx = -1; return; }
      const PAD_R = 58, PAD_L = 3;
      const plotW = Math.max(60, rect.width - PAD_R - PAD_L);
      // 分时按点等距（首末点贴边）；K 线按槽居中
      const idx = isLine()
        ? Math.round((cx - PAD_L) / (plotW / (n - 1)))
        : Math.round((cx - PAD_L) / (plotW / n) - 0.5);
      hoverIdx = Math.max(0, Math.min(n - 1, idx));
      drawChart();
    };
    const clear = () => { if (hoverIdx !== -1) { hoverIdx = -1; drawChart(); } };
    cv.addEventListener('pointerdown', (ev) => { cv.setPointerCapture && cv.setPointerCapture(ev.pointerId); pick(ev); });
    cv.addEventListener('pointermove', (ev) => { if (ev.buttons || ev.pointerType === 'mouse') pick(ev); });
    cv.addEventListener('pointerup', clear);
    cv.addEventListener('pointercancel', clear);
    cv.addEventListener('pointerleave', clear);
  }

  // 指标开关条（分时模式不适用技术指标，整条隐藏）
  function renderIndBar() {
    const box = $('indBar');
    if (!box) return;
    if (isLine()) { box.style.display = 'none'; box.innerHTML = ''; return; }
    box.style.display = '';
    box.innerHTML = IND_ORDER.map((k) =>
      `<button type="button" data-ind="${k}" class="${IND[k] ? 'on' : ''}">${IND_NAME[k]}</button>`).join('');
    box.querySelectorAll('button').forEach((b) => {
      b.onclick = () => {
        IND[b.dataset.ind] = !IND[b.dataset.ind];
        renderIndBar(); drawChart();
      };
    });
  }

  // 周期切换
  function renderTf() {
    document.querySelectorAll('#tfRow button').forEach((b) => {
      if (b.dataset.tf === 'more') return;
      b.classList.toggle('on', b.dataset.tf === tf);
    });
    document.querySelectorAll('#tfMore button').forEach((b) => b.classList.toggle('on', b.dataset.tf === tf));
  }

  // 分时用原页面的矮图，K 线用三副图的高图
  function renderChartMode() {
    const wrap = document.querySelector('.cy-chart-wrap');
    if (wrap) wrap.className = 'cy-chart-wrap ' + (isLine() ? 'cy-chart-line' : 'cy-chart-tall');
    const t = $('chartTitle');
    if (t) t.textContent = isLine() ? '分时走势' : 'K 线走势';
  }

  function setTf(next) {
    if (next === tf) return;
    tf = next;
    bars = []; barsKey = ''; hoverIdx = -1;
    renderTf();
    renderChartMode();
    renderIndBar();
    if (isLine()) { drawChart(); return; }
    loadKlines(true).catch(() => {});
  }

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(drawChart, 120);
  });


  // ---------- 下单摘要 ----------
  function orderParams() {
    const lev = Math.max(1, Math.min(100, Math.floor(Number($('levRange').value) || 1)));
    const margin = Math.floor(Number($('marginInput').value) || 0);
    return { lev, margin };
  }
  function renderSummary() {
    const q = curQuote();
    const { lev, margin } = orderParams();
    $('levVal').textContent = lev;
    if (!q) { $('orderSummary').textContent = '行情加载中…'; return; }
    const d = q.decimals;
    const notional = margin * 100 * lev;
    const qty = notional / q.price;
    // 强平价：多单跌 1/lev 爆仓，空单涨 1/lev 爆仓
    const liq = side === 'long' ? q.price * (1 - 1 / lev) : q.price * (1 + 1 / lev);
    const over = me && margin > Number(me.chips);
    $('orderSummary').innerHTML =
      `${side === 'long' ? '做多' : '做空'} <b>${q.sym}</b> · ${lev}× · 保证金 <b>${margin}</b> 分<br>` +
      `仓位名义价值约 <b>${num(notional, 0)}</b> USDT（≈ ${num(qty, 4)} 枚）<br>` +
      `开仓价 <b>${num(q.price, d)}</b> · 预估强平价 <b>${num(liq, d)}</b>` +
      (over ? '<br><span class="cy-warn">欢乐分不足，请减少保证金</span>' : '');
  }

  // ---------- 持仓列表 ----------
  function renderPositions() {
    const box = $('posList');
    if (!box) return;
    if (!positions.length) {
      box.innerHTML = '<div class="cy-empty">暂无持仓</div>';
      $('posSum').textContent = '—';
      return;
    }
    const totalPnlChips = positions.reduce((s, p) => s + Number(p.pnlChips || 0), 0);
    $('posSum').textContent = `浮盈亏合计 ${totalPnlChips >= 0 ? '+' : ''}${totalPnlChips} 分`;
    box.innerHTML = positions.map((p) => {
      const c = cls(p.pnlChips);
      const rate = Math.max(0, Math.min(100, Number(p.marginRate)));
      const low = rate < 40;
      return `<div class="cy-pos" data-id="${p.id}">
        <div class="cy-pos-top">
          <span class="cy-pos-sym">${p.symbol.replace('USDT', '')}</span>
          <span class="cy-pos-side ${p.side}">${p.side === 'long' ? '多' : '空'}</span>
          <span class="cy-pos-lev">${p.leverage}×</span>
          <span class="cy-pos-pnl ${c}">${p.pnlChips >= 0 ? '+' : ''}${p.pnlChips} 分</span>
        </div>
        <div class="cy-pos-grid">
          <span>保证金 <b>${p.marginChips} 分</b></span>
          <span>开仓 <b>${num(p.entryPrice, 4)}</b></span>
          <span>现价 <b>${num(p.price, 4)}</b></span>
          <span>仓位 <b>${num(p.marginUsdt * p.leverage, 0)} U</b></span>
          <span>浮盈亏 <b class="${c}">${p.pnlUsdt >= 0 ? '+' : ''}${num(p.pnlUsdt, 2)} U</b></span>
          <span>保证金率 <b class="${low ? 'cy-up' : ''}">${Number(p.marginRate).toFixed(1)}%</b></span>
        </div>
        <div class="cy-pos-bar">
          <div class="cy-pos-rate"><i class="${low ? 'low' : ''}" style="width:${rate}%"></i></div>
          <button type="button" class="cy-pos-close" data-id="${p.id}">平仓</button>
        </div>
      </div>`;
    }).join('');
    box.querySelectorAll('.cy-pos-close').forEach((b) => {
      b.onclick = () => closePosition(Number(b.dataset.id));
    });
  }

  // ---------- 高手排行榜 ----------
  const fmtSigned = (v, unit) => `${Number(v) >= 0 ? '+' : ''}${num(v, 0)}${unit || ''}`;

  function fmtDate(ts) {
    const n = Number(ts);
    if (!n) return '—';
    const d = new Date(n);
    const p = (x) => String(x).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function renderBoard() {
    const list = $('boardList');
    if (!list) return;
    const meta = $('boardMeta');
    if (meta) meta.textContent = boardErr ? '暂不可用' : (boardTotal > 0 ? `共 ${boardTotal} 位 · ${boardTab === 'profit' ? '按盈利积分' : '按收益率'}` : '暂无数据');

    const meBox = $('boardMe');
    if (meBox) {
      if (boardErr || boardTotal === 0) {
        meBox.hidden = true;
      } else if (boardMe) {
        meBox.hidden = false;
        meBox.innerHTML = `我的排名 <b>第 ${boardMe.rank} 名</b> · 收益率 ${pct(boardMe.roi)} · 盈利 ${fmtSigned(boardMe.pnlChips, ' 分')} · ${boardMe.trades} 笔交割单`;
      } else {
        meBox.hidden = false;
        meBox.innerHTML = '你还没有交割单 · 平掉一笔持仓就能上榜';
      }
    }

    if (boardErr) {
      list.innerHTML = `<div class="cy-empty">${esc(boardErr)}</div>`;
      return;
    }
    if (!boardRows.length) {
      list.innerHTML = '<div class="cy-empty">还没有人产生交割单——平掉第一笔持仓就能上榜</div>';
      return;
    }
    const meId = me && me.id ? Number(me.id) : 0;
    list.innerHTML = boardRows.map((r) => {
      const mine = !!meId && Number(r.accountId) === meId;
      const main = boardTab === 'profit' ? fmtSigned(r.pnlChips, ' 分') : pct(r.roi);
      const sub = boardTab === 'profit' ? `收益率 ${pct(r.roi)}` : `盈利 ${fmtSigned(r.pnlChips, ' 分')}`;
      const color = boardTab === 'profit' ? cls(r.pnlChips) : cls(r.roi);
      return `<button type="button" class="cy-board-row${mine ? ' me' : ''}" data-id="${Number(r.accountId)}">
        <span class="cy-rank${r.rank <= 3 ? ' r' + r.rank : ''}">${r.rank}</span>
        <span class="cy-board-who">
          <b>${esc(r.nickname || '匿名玩家')}${mine ? '<i>你</i>' : ''}</b>
          <small>${r.trades} 笔 · 胜率 ${Number(r.winRate).toFixed(1)}% · 投入 ${num(r.marginChips, 0)} 分</small>
        </span>
        <span class="cy-board-val ${color}"><b>${main}</b><small>${sub}</small></span>
      </button>`;
    }).join('');
    list.querySelectorAll('.cy-board-row').forEach((b) => {
      b.onclick = () => openTrader(Number(b.dataset.id));
    });
  }

  async function loadBoard(force) {
    if (boardLoading) return;
    if (!force && Date.now() - boardAt < 25000) return;
    boardLoading = true;
    const tabAsked = boardTab;   // 请求发出时的口径：回来时若已切榜，这份数据不能按新口径渲染
    try {
      const r = await api('/api/crypto/leaderboard?tab=' + tabAsked);
      if (tabAsked !== boardTab) {
        boardLoading = false;
        loadBoard(true);
        return;
      }
      if (r.ok) {
        boardRows = r.rows || [];
        boardMe = r.me || null;
        boardTotal = Number(r.total) || 0;
        boardAt = Date.now();
        boardErr = '';
      } else {
        boardErr = r.error || '排行榜加载失败';
      }
    } catch (e) { boardErr = '网络错误：排行榜暂时加载不到'; }
    boardLoading = false;
    renderBoard();
  }

  // ---------- 玩家资料卡：当前持仓 + 交割单 ----------
  function closeTrader() {
    traderFor = 0;
    traderBadges = [];
    traderBadgeDefs = [];
    closeBadgeModal();
    const m = $('traderModal');
    if (m) m.hidden = true;
    document.body.classList.remove('cy-modal-open');
  }

  // 奖章墙：从资料卡昵称右侧入口点开，展示已获得奖章（含获得时间）与未解锁条件
  function openBadgeModal() {
    const m = $('badgeModal');
    if (!m) return;
    m.hidden = false;
    const owned = {};
    traderBadges.forEach((b) => { owned[b.key] = b; });
    const defs = traderBadgeDefs.length
      ? traderBadgeDefs
      : (typeof CyBadges !== 'undefined' ? CyBadges.LIST.map((b) => ({
          key: b.key, name: b.name, icon: b.icon, desc: b.desc, condition: b.condition,
        })) : []);
    const cards = defs.map((d) => {
      const got = owned[d.key];
      if (got) {
        return `<div class="cy-badge-card is-owned">
          <span class="cy-badge-icon">${d.icon || '🏅'}</span>
          <div class="cy-badge-info">
            <b>${esc(d.name)}</b>
            <p>${esc(d.desc)}</p>
            <span class="cy-badge-at">获得于 ${fmtDate(got.at)}</span>
          </div>
          <span class="cy-badge-check">✓</span>
        </div>`;
      }
      return `<div class="cy-badge-card is-locked">
        <span class="cy-badge-icon">${d.icon || '🏅'}</span>
        <div class="cy-badge-info">
          <b>${esc(d.name)}</b>
          <p>${esc(d.desc)}</p>
          <span class="cy-badge-cond">解锁条件：${esc(d.condition)}</span>
        </div>
        <span class="cy-badge-lock">🔒</span>
      </div>`;
    }).join('');
    $('badgeSub').textContent = `已获得 ${traderBadges.length} / ${defs.length} 枚 · 平仓结算自动发放 · 永久有效`;
    $('badgeBody').innerHTML = cards || '<div class="cy-empty">暂无奖章定义</div>';
  }
  function closeBadgeModal() {
    const m = $('badgeModal');
    if (m) m.hidden = true;
  }

  async function openTrader(id) {
    if (!id) return;
    traderFor = id;
    const modal = $('traderModal');
    if (!modal) return;
    modal.hidden = false;
    document.body.classList.add('cy-modal-open');
    $('traderName').textContent = '加载中…';
    $('traderSub').textContent = '';
    traderBadges = [];
    traderBadgeDefs = [];
    const entryInit = $('traderBadgeBtn');
    if (entryInit) entryInit.hidden = true;
    $('traderBody').innerHTML = '<div class="cy-empty">正在读取玩家资料…</div>';
    try {
      const r = await api('/api/crypto/trader?id=' + id);
      if (traderFor !== id) return;
      if (!r.ok) {
        $('traderName').textContent = '无法查看';
        $('traderSub').textContent = '';
        const entryFail = $('traderBadgeBtn');
        if (entryFail) entryFail.hidden = true;
        $('traderBody').innerHTML = `<div class="cy-empty">${esc(r.error || '资料加载失败')}</div>`;
        return;
      }
      renderTrader(r);
    } catch (e) {
      if (traderFor !== id) return;
      $('traderBody').innerHTML = '<div class="cy-empty">网络错误，请稍后重试</div>';
    }
  }

  function livePrice(sym) {
    const q = quotes.find((x) => x.sym === sym);
    return q ? Number(q.price) : 0;
  }

  function renderTrader(r) {
    const t = r.trader || {};
    const mine = me && Number(me.id) === Number(t.accountId);
    $('traderName').textContent = (t.nickname || '匿名玩家') + (mine ? '（我）' : '');
    $('traderSub').textContent =
      `收益率 ${pct(t.roi)} · 累计盈利 ${fmtSigned(t.pnlChips, ' 分')} · ${t.trades} 笔交割单 · 胜率 ${Number(t.winRate).toFixed(1)}%`;

    // 昵称右侧奖章入口：显示已获得的图标 + 数量
    traderBadges = Array.isArray(r.badges) ? r.badges : [];
    traderBadgeDefs = Array.isArray(r.badgeDefs) ? r.badgeDefs : [];
    const entry = $('traderBadgeBtn');
    if (entry) {
      entry.hidden = false;
      const icons = $('traderBadgeIcons');
      const num = $('traderBadgeNum');
      if (icons) icons.textContent = traderBadges.length
        ? traderBadges.slice(0, 3).map((b) => b.icon || '🏅').join('') : '🏅';
      if (num) num.textContent = String(traderBadges.length);
      entry.classList.toggle('has-badge', traderBadges.length > 0);
    }

    const stats = `<div class="cy-tstat">
      <div><small>收益率</small><b class="${cls(t.roi)}">${pct(t.roi)}</b></div>
      <div><small>累计盈利</small><b class="${cls(t.pnlChips)}">${fmtSigned(t.pnlChips, ' 分')}</b></div>
      <div><small>交割单</small><b>${t.trades} 笔</b></div>
      <div><small>胜率</small><b>${Number(t.winRate).toFixed(1)}%</b></div>
    </div>`;

    const positions = Array.isArray(r.positions) ? r.positions : [];
    const posHtml = positions.length ? positions.map((p) => {
      const price = livePrice(p.symbol);
      const dir = p.side === 'long' ? 1 : -1;
      const usdt = price ? (price - Number(p.entryPrice)) * Number(p.qty) * dir : 0;
      const chips = price ? Math.round(usdt / 100) : 0;
      const c = cls(chips);
      return `<div class="cy-pos">
        <div class="cy-pos-top">
          <span class="cy-pos-sym">${esc(String(p.symbol).replace('USDT', ''))}</span>
          <span class="cy-pos-side ${p.side === 'long' ? 'long' : 'short'}">${p.side === 'long' ? '多' : '空'}</span>
          <span class="cy-pos-lev">${Number(p.leverage)}×</span>
          <span class="cy-pos-pnl ${c}">${price ? fmtSigned(chips, ' 分') : '—'}</span>
        </div>
        <div class="cy-pos-grid">
          <span>保证金 <b>${num(p.marginChips, 0)} 分</b></span>
          <span>开仓 <b>${num(p.entryPrice, 4)}</b></span>
          <span>现价 <b>${price ? num(price, 4) : '—'}</b></span>
          <span>数量 <b>${num(p.qty, 4)}</b></span>
          <span>名义 <b>${num(Number(p.marginChips) * 100 * Number(p.leverage), 0)} U</b></span>
          <span>浮动 <b class="${c}">${price ? fmtSigned(chips, ' 分') : '—'}</b></span>
        </div>
      </div>`;
    }).join('') : '<div class="cy-empty">当前没有持仓</div>';

    const trades = Array.isArray(r.trades) ? r.trades : [];
    const tradeHtml = trades.length ? trades.map((x) => `<div class="cy-trade">
      <div class="cy-trade-top">
        <b>${esc(String(x.symbol).replace('USDT', ''))}</b>
        <span class="cy-pos-side ${x.side === 'long' ? 'long' : 'short'}">${x.side === 'long' ? '多' : '空'}</span>
        <span class="cy-pos-lev">${Number(x.leverage)}×</span>
        ${x.liquidated ? '<span class="cy-trade-badge">爆仓</span>' : ''}
        <span class="cy-time">${fmtDate(x.closedAt)}</span>
      </div>
      <div class="cy-trade-grid">
        <span>开 <b>${num(x.entryPrice, 4)}</b></span>
        <span>平 <b>${num(x.closePrice, 4)}</b></span>
        <span>保证金 <b>${num(x.marginChips, 0)} 分</b></span>
        <span>盈亏 <b class="${cls(x.pnlChips)}">${fmtSigned(x.pnlChips, ' 分')}</b></span>
      </div>
    </div>`).join('') : '<div class="cy-empty">还没有交割单</div>';

    $('traderBody').innerHTML = stats +
      `<div class="cy-sec-title"><b>当前持仓</b><span>${positions.length} 笔 · 浮动盈亏按当前价估算</span></div>` +
      `<div class="cy-pos-list">${posHtml}</div>` +
      `<div class="cy-sec-title"><b>历史交割单</b><span>最近 ${trades.length} 笔</span></div>` +
      `<div class="cy-trade-list">${tradeHtml}</div>`;
  }

  // ---------- 拉行情 ----------
  async function poll() {
    try {
      const r = await api('/api/crypto/quotes', { method: 'GET' });
      if (r.ok) {
        quotes = r.quotes || [];
        positions = r.positions || [];
        feed = r.feed || null;
        // 行情断流冻结：暂停开仓，提示一次
        const frozen = !!(feed && feed.source === 'frozen');
        const openBtnEl = $('openBtn');
        if (openBtnEl) openBtnEl.disabled = frozen;
        if (frozen && !feedFrozenSeen) {
          feedFrozenSeen = true;
          msg('openMsg', '行情连接中断，正在自动重连；期间暂停开仓，已有持仓可正常平仓');
        } else if (!frozen && feedFrozenSeen) {
          feedFrozenSeen = false;
          msg('openMsg', '行情已恢复', true);
        }
        if (r.liquidated && r.liquidated.at !== liquidatedSeenAt) {
          liquidatedSeenAt = r.liquidated.at;
          msg('openMsg', `⚠️ ${r.liquidated.sym.replace('USDT', '')} 持仓已触发爆仓强平（${r.liquidated.pnlChips} 分）`);
          refreshMe();
        }
        // 价格基准切换：此前按模拟价开的持仓已按开仓价撤回，提示一次
        if (r.settled && r.settled.at !== settledSeenAt) {
          settledSeenAt = r.settled.at;
          const cnt = Number(r.settled.count || 1);
          const refund = Number(r.settled.refundChips || 0);
          msg('openMsg', `ℹ️ 行情已切换为交易所实时价。此前按模拟价开的 ${cnt} 笔${r.settled.sym.replace('USDT', '')} 持仓已按开仓价原额撤回，保证金 ${refund} 分已退回（不计盈亏）`, true);
          refreshMe();
        }
        if (!curQuote() && quotes.length) curSym = quotes[0].sym;
        renderSymbols(); renderQuote(); refreshChart(); renderSummary(); renderPositions();
        loadBoard();
      } else if (r.error && /未登录|过期/.test(r.error)) {
        msg('openMsg', '登录已过期，请返回首页重新登录');
      }
    } catch (e) { /* 网络抖动：下个周期重试 */ }
    pollTimer = setTimeout(poll, POLL_MS);
  }

  async function refreshMe() {
    const r = await api('/api/me', { method: 'GET' });
    if (r.ok && r.account) {
      me = r.account;
      $('myChips').textContent = me.chips;
    }
    return me;
  }

  // ---------- 开仓 ----------
  async function open() {
    const btn = $('openBtn');
    const { lev, margin } = orderParams();
    if (feed && feed.source === 'frozen') return msg('openMsg', '行情中断中，暂暂停开仓，请稍候');
    if (!curQuote()) return msg('openMsg', '行情加载中，请稍候');
    if (margin < 1) return msg('openMsg', '保证金至少 1 欢乐分');
    if (me && margin > Number(me.chips)) return msg('openMsg', `欢乐分不足（当前 ${me.chips}）`);
    btn.disabled = true;
    msg('openMsg', '下单中…', true);
    try {
      const r = await api('/api/crypto/open', {
        method: 'POST',
        body: JSON.stringify({ symbol: curSym, side, leverage: lev, marginChips: margin }),
      });
      if (!r.ok) msg('openMsg', r.error || '开仓失败');
      else {
        msg('openMsg', `已开仓：${side === 'long' ? '做多' : '做空'} ${curSym.replace('USDT', '')} ${lev}× @ ${r.entryPrice}`, true);
        if (me) { me.chips = r.chips; $('myChips').textContent = r.chips; }
        await poll();
      }
    } catch (e) { msg('openMsg', '网络错误，请重试'); }
    btn.disabled = false;
  }

  // ---------- 平仓 ----------
  async function closePosition(id) {
    const p = positions.find((x) => Number(x.id) === Number(id));
    if (!p) return;
    const tip = `平仓 ${p.symbol.replace('USDT', '')} ${p.side === 'long' ? '多' : '空'} ${p.leverage}×？\n` +
      `当前浮盈亏 ${p.pnlChips >= 0 ? '+' : ''}${p.pnlChips} 分（${p.pnlUsdt >= 0 ? '+' : ''}${num(p.pnlUsdt, 2)} U）`;
    if (!window.confirm(tip)) return;
    msg('openMsg', '平仓中…', true);
    try {
      const r = await api('/api/crypto/close', { method: 'POST', body: JSON.stringify({ id }) });
      if (!r.ok) msg('openMsg', r.error || '平仓失败');
      else {
        msg('openMsg', `已平仓 @ ${r.closePrice} · 盈亏 ${r.pnlChips >= 0 ? '+' : ''}${r.pnlChips} 分 · 返还 ${r.refundChips} 分`, r.pnlChips >= 0);
        if (r.chips != null) { if (me) me.chips = r.chips; $('myChips').textContent = r.chips; }
        // 刚产生一笔交割单：名次与榜单数字立刻重算，不等 25s 节流
        boardAt = 0;
        loadBoard(true);
        await poll();
      }
    } catch (e) { msg('openMsg', '网络错误，请重试'); }
  }

  // ---------- 初始化 ----------
  async function init() {
    token = readToken();
    if (!token) {
      msg('openMsg', '未登录：请返回首页登录后再交易');
      $('openBtn').disabled = true;
      $('boardList').innerHTML = '<div class="cy-empty">登录后查看高手排行榜</div>';
      $('boardMeta').textContent = '—';
      return;
    }
    await refreshMe();
    if (!me) {
      msg('openMsg', '登录已过期：请返回首页重新登录');
      $('openBtn').disabled = true;
      $('boardList').innerHTML = '<div class="cy-empty">登录后查看高手排行榜</div>';
      $('boardMeta').textContent = '—';
      return;
    }

    // 方向
    $('sideLong').onclick = () => {
      side = 'long';
      $('sideLong').classList.add('on'); $('sideShort').classList.remove('on');
      renderSummary();
    };
    $('sideShort').onclick = () => {
      side = 'short';
      $('sideShort').classList.add('on'); $('sideLong').classList.remove('on');
      renderSummary();
    };
    // 杠杆
    $('levRange').addEventListener('input', renderSummary);
    document.querySelectorAll('#levQuick button').forEach((b) => {
      b.onclick = () => {
        $('levRange').value = b.dataset.v;
        document.querySelectorAll('#levQuick button').forEach((x) => x.classList.toggle('on', x === b));
        renderSummary();
      };
    });
    // 保证金
    $('marginInput').addEventListener('input', renderSummary);
    document.querySelectorAll('#marginQuick button').forEach((b) => {
      b.onclick = () => {
        $('marginInput').value = b.dataset.v;
        document.querySelectorAll('#marginQuick button').forEach((x) => x.classList.toggle('on', x === b));
        renderSummary();
      };
    });
    $('openBtn').onclick = open;

    // 周期切换：主行 + 「更多」展开
    document.querySelectorAll('#tfRow button').forEach((b) => {
      if (b.dataset.tf === 'more') {
        b.onclick = () => {
          const more = $('tfMore');
          if (more) more.hidden = !more.hidden;
        };
        return;
      }
      b.onclick = () => setTf(b.dataset.tf);
    });
    document.querySelectorAll('#tfMore button').forEach((b) => {
      b.onclick = () => { setTf(b.dataset.tf); const more = $('tfMore'); if (more) more.hidden = true; };
    });
    renderTf();
    renderChartMode();
    renderIndBar();
    bindCrosshair();

    // 排行榜：两个口径切换 + 资料卡关闭
    document.querySelectorAll('#boardTabs button').forEach((b) => {
      b.onclick = () => {
        if (b.dataset.tab === boardTab) return;
        boardTab = b.dataset.tab;
        document.querySelectorAll('#boardTabs button').forEach((x) => x.classList.toggle('on', x === b));
        boardAt = 0;
        $('boardList').innerHTML = '<div class="cy-empty">加载中…</div>';
        const mb = $('boardMe');
        if (mb) mb.hidden = true;
        loadBoard(true);
      };
    });
    const tClose = $('traderClose');
    if (tClose) tClose.onclick = closeTrader;
    const tMask = document.querySelector('#traderModal .cy-modal-mask');
    if (tMask) tMask.onclick = closeTrader;
    // 奖章入口 / 详情弹窗
    const badgeBtn = $('traderBadgeBtn');
    if (badgeBtn) badgeBtn.onclick = openBadgeModal;
    const badgeClose = $('badgeClose');
    if (badgeClose) badgeClose.onclick = closeBadgeModal;
    const badgeMask = document.querySelector('#badgeModal .cy-modal-mask');
    if (badgeMask) badgeMask.onclick = closeBadgeModal;
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!$('badgeModal').hidden) closeBadgeModal();
      else if (traderFor) closeTrader();
    });
    loadBoard(true);

    $('exitBtn').onclick = () => {
      if (positions.length) {
        if (!window.confirm('你有未平仓的持仓。持仓会保存在云端，下次进来仍可平仓结算。确定退出？')) return;
      }
      if (pollTimer) clearTimeout(pollTimer);
      location.href = '/?me=1';
    };

    await poll();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
