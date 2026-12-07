// K线训练营前端：Canvas 蜡烛图渲染 + 模拟交易交互
// 与炸金花页面解耦（独立页面），只复用 localStorage 里的登录 token。
// 权限与成交价全部由服务端判定，前端只负责展示与发指令。
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const TOKEN_KEY = 'zjh_auth_token';

  let token = '';
  let me = null;          // {id, username, chips, ...}
  let sess = null;        // 服务端会话视图
  let bars = [];          // 已揭示的K线（只有过去，无未来）
  let autoTimer = null;
  let busy = false;

  // ---------- 工具 ----------
  const num = (v, d) => {
    const n = Number(v);
    if (!isFinite(n)) return '—';
    return n.toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });
  };
  const money = (v) => '¥' + num(v, 2);
  const pct = (v) => (Number(v) >= 0 ? '+' : '') + Number(v).toFixed(2) + '%';
  const cls = (v) => (Number(v) > 0 ? 'kn-up' : Number(v) < 0 ? 'kn-down' : 'kn-flat');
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

  // ---------- 阶段切换 ----------
  function showPhase(name) {
    ['phaseSelect', 'phaseTrade', 'phaseResult'].forEach((id) => {
      $(id).classList.toggle('hidden', id !== name);
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ---------- K线图渲染 ----------
  function drawChart() {
    const cv = $('chart');
    if (!cv) return;
    const wrap = cv.parentElement;
    const W = Math.max(200, wrap.clientWidth);
    const H = Math.max(160, wrap.clientHeight);
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
    }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);

    if (!bars.length) return;
    // 可见根数：按宽度自适应，最多 60 根，始终贴住最新
    const maxView = Math.max(24, Math.min(60, Math.floor(W / 10)));
    const viewCount = Math.min(bars.length, maxView);
    const view = bars.slice(bars.length - viewCount);
    const startIdx = bars.length - viewCount;

    const axisW = 46;
    const plotW = W - axisW - 8;
    const mainTop = 8, mainH = H * 0.70;
    const volTop = mainTop + mainH + H * 0.055, volH = H * 0.20;
    const barW = plotW / view.length;
    const cw = Math.max(1, Math.min(barW * 0.68, 14));

    let hi = -Infinity, lo = Infinity, vmax = 0;
    for (const b of view) { hi = Math.max(hi, b.h); lo = Math.min(lo, b.l); vmax = Math.max(vmax, b.v || 0); }
    const span = hi - lo || hi * 0.02 || 1;
    hi += span * 0.08; lo -= span * 0.08;

    const yP = (p) => mainTop + (hi - p) / (hi - lo) * mainH;
    const xC = (i) => 4 + (i + 0.5) * barW;

    // --- 横向网格 + 右侧价格刻度 ---
    g.font = '10px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    g.textBaseline = 'middle';
    const rows = 5;
    for (let i = 0; i <= rows; i++) {
      const v = lo + (hi - lo) * (i / rows);
      const y = yP(v);
      g.strokeStyle = 'rgba(255,255,255,0.05)';
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(0, y + .5); g.lineTo(plotW, y + .5); g.stroke();
      g.fillStyle = 'rgba(143,168,154,0.85)';
      g.textAlign = 'left';
      g.fillText(v.toFixed(2), plotW + 5, y);
    }

    // --- 成交量（先画，衬在下面）---
    for (let i = 0; i < view.length; i++) {
      const b = view[i];
      const up = b.c >= b.o;
      const h = vmax ? (b.v / vmax) * volH : 0;
      g.fillStyle = up ? 'rgba(239,83,80,0.55)' : 'rgba(38,166,154,0.55)';
      g.fillRect(xC(i) - cw / 2, volTop + volH - h, cw, h);
    }
    // 成交量区下边线
    g.strokeStyle = 'rgba(255,255,255,0.07)';
    g.beginPath(); g.moveTo(0, volTop + volH + .5); g.lineTo(plotW, volTop + volH + .5); g.stroke();

    // --- 蜡烛 ---
    for (let i = 0; i < view.length; i++) {
      const b = view[i];
      const up = b.c >= b.o;
      const color = up ? '#ef5350' : '#26a69a';
      const x = xC(i);
      // 影线
      g.strokeStyle = color;
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(x, yP(b.h)); g.lineTo(x, yP(b.l)); g.stroke();
      // 实体（阳线空心可选，这里统一实心更清晰）
      const yO = yP(b.o), yC = yP(b.c);
      const top = Math.min(yO, yC), hgt = Math.max(1, Math.abs(yC - yO));
      g.fillStyle = color;
      g.fillRect(x - cw / 2, top, cw, hgt);
    }

    // --- 均线 MA5 / MA10 ---
    function drawMA(n, color) {
      g.strokeStyle = color;
      g.lineWidth = 1.4;
      g.beginPath();
      let started = false;
      for (let i = 0; i < view.length; i++) {
        const gi = startIdx + i;
        if (gi + 1 < n) continue;
        let sum = 0;
        for (let k = gi - n + 1; k <= gi; k++) sum += bars[k].c;
        const y = yP(sum / n);
        const x = xC(i);
        if (!started) { g.moveTo(x, y); started = true; } else g.lineTo(x, y);
      }
      if (started) g.stroke();
    }
    drawMA(5, 'rgba(255,213,79,0.9)');
    drawMA(10, 'rgba(121,134,203,0.9)');

    // --- 最新价虚线 ---
    const last = view[view.length - 1];
    const yLast = yP(last.c);
    g.setLineDash([4, 4]);
    g.strokeStyle = last.c >= last.o ? 'rgba(239,83,80,0.65)' : 'rgba(38,166,154,0.65)';
    g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, yLast + .5); g.lineTo(plotW, yLast + .5); g.stroke();
    g.setLineDash([]);

    // --- 图例 ---
    g.textAlign = 'left';
    g.font = '10px sans-serif';
    g.fillStyle = 'rgba(255,213,79,0.9)'; g.fillText('MA5', 6, mainTop + 10);
    g.fillStyle = 'rgba(121,134,203,0.9)'; g.fillText('MA10', 34, mainTop + 10);
  }

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(drawChart, 120);
  });

  // ---------- 数据 → 界面 ----------
  function renderSession(s) {
    sess = s;
    const last = bars[bars.length - 1];
    const prev = bars.length > 1 ? bars[bars.length - 2] : null;
    const chg = prev ? ((last.c / prev.c - 1) * 100) : 0;

    $('barDate').textContent = last.t + (s.atEnd ? ' · 已到最后一天' : '');
    $('curPrice').textContent = last.c.toFixed(2);
    $('curPrice').className = 'kn-price ' + cls(chg);
    $('curChg').textContent = pct(chg);
    $('curChg').className = 'kn-chg ' + cls(chg);

    $('assets').textContent = money(s.assets);
    $('cash').textContent = money(s.cash);
    $('holdVal').textContent = money(s.holdValue);
    $('holdInfo').textContent = s.shares > 0 ? `${num(s.shares)} 股 / ${s.avgCost.toFixed(2)}` : '0 / —';

    const pf = Number(s.profit);
    $('profit').textContent = (pf >= 0 ? '+' : '') + num(pf, 2);
    $('profit').className = cls(pf);
    $('retPct').textContent = pct(s.returnPct);
    $('retPct').className = cls(s.returnPct);

    // 按钮可用性：无持仓才禁用卖出；T+1 时保持可点，让玩家能得到「为什么不能卖」的明确提示
    const nextBtn = $('nextBtn');
    nextBtn.disabled = !!s.atEnd;
    nextBtn.textContent = s.atEnd ? '已到最后一天' : '下一根 ▶';
    document.querySelectorAll('[data-act="sell"]').forEach((b) => { b.disabled = Number(s.shares) <= 0; });
    document.querySelectorAll('[data-act="buy"]').forEach((b) => { b.disabled = Number(s.cash) < last.c; });

    drawChart();
  }

  function pushBar(bar) { bars.push(bar); }

  // ---------- 流程：兑换开始 ----------
  async function start() {
    if (busy) return;
    const raw = Number($('chipsInput').value);
    const chips = Math.floor(raw);
    if (!isFinite(chips) || chips < 1) return msg('selectMsg', '请输入 ≥1 的整数欢乐分');
    if (me && chips > Number(me.chips)) return msg('selectMsg', `欢乐分不足（当前 ${me.chips}）`);

    busy = true;
    msg('selectMsg', '正在兑换…', true);
    try {
      const r = await api('/api/kline/start', { method: 'POST', body: JSON.stringify({ chips }) });
      if (!r.ok) return msg('selectMsg', r.error || '开始失败');
      bars = [r.bar];
      if (me && typeof r.chipsAfter === 'number') me.chips = r.chipsAfter;
      $('myChips').textContent = me ? me.chips : '—';
      msg('selectMsg', '');
      showPhase('phaseTrade');
      renderSession(r.session);
      msg('tradeMsg', `已兑换 ${chips} 欢乐分 → 本金 ${money(chips * 100)}，逐根推进开始交易`, true);
    } catch (e) {
      msg('selectMsg', '网络错误，请重试');
    }
    busy = false;
  }

  // ---------- 下一根 ----------
  async function nextBar() {
    if (!sess || busy) return;
    busy = true;
    try {
      const r = await api('/api/kline/next', { method: 'POST', body: JSON.stringify({ sessionId: sess.sessionId }) });
      if (!r.ok) {
        msg('tradeMsg', r.error || '推进失败');
        if (r.session) renderSession(r.session);
        if (r.error && r.error.indexOf('最后一天') >= 0) stopAuto();
      } else {
        pushBar(r.bar);
        renderSession(r.session);
        msg('tradeMsg', '');
      }
    } catch (e) { msg('tradeMsg', '网络错误'); }
    busy = false;
    if (sess && sess.atEnd) stopAuto();
  }

  // ---------- 交易 ----------
  async function trade(action, ratio) {
    if (!sess || busy) return;
    // T+1 与空仓在本地先给即时反馈（服务端仍会二次校验，双保险）
    if (action === 'sell') {
      if (Number(sess.shares) <= 0) return msg('tradeMsg', '当前没有持仓');
      if (!sess.canSell) return msg('tradeMsg', 'T+1 规则：当日买入需下一交易日才能卖出');
    }
    busy = true;
    msg('tradeMsg', '');
    try {
      const r = await api('/api/kline/trade', {
        method: 'POST', body: JSON.stringify({ sessionId: sess.sessionId, action, ratio }),
      });
      if (!r.ok) msg('tradeMsg', r.error || '交易失败');
      else {
        const f = r.filled;
        msg('tradeMsg', `${f.action === 'buy' ? '买入' : '卖出'} ${num(f.qty)} 股 @ ${f.price.toFixed(2)}`, f.action === 'sell');
        renderSession(r.session);
      }
    } catch (e) { msg('tradeMsg', '网络错误'); }
    busy = false;
  }

  // ---------- 自动播放 ----------
  function stopAuto() {
    if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
    const b = $('autoBtn');
    if (b) b.textContent = '自动播放';
  }
  function toggleAuto() {
    if (autoTimer) { stopAuto(); return; }
    const b = $('autoBtn');
    if (b) b.textContent = '暂停 ⏸';
    autoTimer = setInterval(() => {
      if (!sess || sess.atEnd) { stopAuto(); return; }
      nextBar();
    }, 800);
  }

  // ---------- 结算 ----------
  async function finish() {
    if (!sess || busy) return;
    if (!window.confirm('确定结束本局并按当前资产结算吗？')) return;
    stopAuto();
    busy = true;
    msg('tradeMsg', '结算中…', true);
    try {
      const r = await api('/api/kline/finish', { method: 'POST', body: JSON.stringify({ sessionId: sess.sessionId }) });
      if (!r.ok) { msg('tradeMsg', r.error || '结算失败'); busy = false; return; }
      renderResult(r.result);
      showPhase('phaseResult');
      refreshMe();
    } catch (e) { msg('tradeMsg', '网络错误'); }
    busy = false;
  }

  function renderResult(res) {
    const rate = Number(res.returnPct);
    const rateEl = $('resRate');
    rateEl.textContent = pct(rate);
    rateEl.className = 'kn-result-rate ' + cls(rate);
    $('resIn').textContent = `${res.chipsIn} 分`;
    $('resAssets').textContent = money(res.assets);
    $('resProfit').textContent = (Number(res.profit) >= 0 ? '+' : '') + num(res.profit, 2);
    $('resProfit').className = cls(res.profit);
    $('resRefund').textContent = `${res.refund} 分`;
    const diff = Number(res.refund) - Number(res.chipsIn);
    const note = [];
    if (res.reason === 'timeout') note.push('本局超过 30 分钟未结算，系统已按当时资产自动结算。');
    note.push(`返还 <b>${res.refund}</b> 欢乐分，本局净变化 <b>${diff >= 0 ? '+' : ''}${diff}</b> 分。`);
    if (res.chipsAfter != null) note.push(`当前欢乐分：<b>${res.chipsAfter}</b>`);
    $('resNote').innerHTML = note.join('<br>');
  }

  // ---------- 账户 ----------
  async function refreshMe() {
    const r = await api('/api/me', { method: 'GET' });
    if (r.ok && r.account) {
      me = r.account;
      $('myChips').textContent = me.chips;
    }
    return me;
  }

  // ---------- 恢复进行中的局 ----------
  async function tryRestore() {
    try {
      const st = await api('/api/kline/state', { method: 'GET' });
      if (st.ok && st.active) {
        bars = st.bars || [];
        showPhase('phaseTrade');
        renderSession(st.session);
        msg('tradeMsg', '已恢复上一局未结算的训练（30 分钟内有效）', true);
        return true;
      }
    } catch (e) { /* 忽略 */ }
    return false;
  }

  // ---------- 初始化 ----------
  async function init() {
    token = readToken();
    if (!token) {
      showPhase('phaseSelect');
      msg('selectMsg', '未登录：请先返回首页登录后再来训练');
      $('startBtn').disabled = true;
      return;
    }
    await refreshMe();
    if (!me) {
      showPhase('phaseSelect');
      msg('selectMsg', '登录已过期：请返回首页重新登录');
      $('startBtn').disabled = true;
      return;
    }

    // 兑换输入联动
    const input = $('chipsInput');
    const preview = () => {
      const v = Math.max(1, Math.min(200, Math.floor(Number(input.value) || 0)));
      $('capitalPreview').textContent = num(v * 100);
    };
    input.addEventListener('input', preview);
    preview();

    document.querySelectorAll('#quickChips button').forEach((b) => {
      b.onclick = () => {
        input.value = b.dataset.v;
        document.querySelectorAll('#quickChips button').forEach((x) => x.classList.toggle('on', x === b));
        preview();
      };
    });

    $('startBtn').onclick = start;
    $('nextBtn').onclick = nextBar;
    $('autoBtn').onclick = toggleAuto;
    $('finishBtn').onclick = finish;
    $('againBtn').onclick = () => {
      if (autoTimer) stopAuto();
      sess = null; bars = [];
      showPhase('phaseSelect');
      refreshMe();
    };
    // ★ 退出训练营一律回「个人中心（选择玩法）」首屏，而不是直接进炸金花大厅：
    //   玩家从个人中心点进来的，退出就该回到那里重新选玩法。
    $('backLobbyBtn').onclick = () => { location.href = '/?me=1'; };
    $('backBtn').onclick = () => {
      if (sess && !sess.atEnd) {
        if (!window.confirm('本局尚未结算，退出后 30 分钟内可回来继续（超时自动结算）。确定退出？')) return;
      }
      location.href = '/?me=1';
    };
    document.querySelectorAll('[data-act]').forEach((b) => {
      b.onclick = () => trade(b.dataset.act, Number(b.dataset.ratio));
    });

    // 有进行中的局就恢复，否则停在兑换页
    const restored = await tryRestore();
    if (!restored) showPhase('phaseSelect');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
