// 外部真实行情适配器（服务端专用）
// 主源：Binance WebSocket @ticker 流（每秒推送现价/开盘/最高/最低）；
// 校准：Binance REST /api/v3/ticker/24hr，首次拉取 + 定期校准，防止 WS 长时间漂移；
// 降级：外网不可达时保持 degraded 状态，由上层 crypto-market 走本地模拟引擎兜底。
//
// 状态机（只反映 WebSocket 实时性，REST 校准不改变状态）：
//   degraded —— 从未连上实时行情（沙箱/断网），上层用模拟价
//   live     —— WS 在线，最近 staleMs 内有推送，上层直接用真实价
//   stale    —— 连上过但超过 staleMs 无推送，上层冻结价格并暂停交易
//
// 依赖可注入（WebSocketImpl / fetchImpl / now），便于在无外网环境用 mock 单测。
// 本模块只产出引擎中立的价格快照，不含任何游戏运行时逻辑。
'use strict';

// 端点候选列表（按可用性排序，失败自动轮换）：
//   data-stream / data-api.binance.vision 是币安官方「纯行情」域名，不承载交易接口，
//   在国内网络/云沙箱里通常可达，而 api.binance.com 经常被墙或超时。
//   两者返回格式完全一致（combined stream / 24hr ticker 数组），所以可以无缝互换。
const DEFAULT_WS = 'wss://stream.binance.com:9443/stream?streams=';
const DEFAULT_REST = 'https://api.binance.com/api/v3/ticker/24hr';

const WS_URLS = [
  'wss://data-stream.binance.vision/stream?streams=',
  'wss://stream.binance.com:9443/stream?streams=',
  'wss://stream.binance.com:443/stream?streams=',
];
const REST_URLS = [
  'https://data-api.binance.vision/api/v3/ticker/24hr',
  'https://api.binance.com/api/v3/ticker/24hr',
];

function toStreamName(sym) {
  return String(sym).toLowerCase();
}

function defaultWsImpl() {
  try { return require('ws'); } catch (e) { return null; }
}

function createFeed(options) {
  const opt = options || {};
  const symbols = (opt.symbols || []).map((s) => (typeof s === 'string' ? s : s && s.sym)).filter(Boolean);
  const now = opt.now || (() => Date.now());
  const WsImpl = opt.WebSocketImpl || null;
  const fetchImpl = opt.fetchImpl || ((u, o) => fetch(u, o));
  const staleMs = opt.staleMs || 12000;
  const restSyncMs = opt.restSyncMs || 60000;
  const reconnectBaseMs = opt.reconnectBaseMs || 1000;
  const maxReconnectMs = opt.maxReconnectMs || 30000;
  const wsUrl = opt.wsUrl || null;
  const restUrl = opt.restUrl || null;
  // 显式传了单一端点就只用它（单测用），否则走候选列表
  const wsUrls = opt.wsUrls || (wsUrl ? [wsUrl] : WS_URLS.slice());
  const restUrls = opt.restUrls || (restUrl ? [restUrl] : REST_URLS.slice());
  let wsIdx = 0;
  let restIdx = 0;
  const onStatus = opt.onStatus || null;
  const logger = opt.logger || null;

  // sym -> { price, open, high, low, ts, src }  src: 'ws' | 'rest'
  const quotes = new Map();
  let status = 'degraded';
  let everConnected = false;
  let lastTs = 0;
  let ws = null;
  let reconnectTimer = null;
  let restTimer = null;
  let watchdogTimer = null;
  let reconnectAttempt = 0;
  let stopped = true;

  function log(msg) { if (logger) { try { logger(msg); } catch (e) {} } }

  function setStatus(next) {
    if (status === next) return;
    status = next;
    if (onStatus) { try { onStatus(next); } catch (e) {} }
    log('[feed] 行情状态 -> ' + next);
  }

  // 写入一条真实报价。fromWs=true 时同时刷新实时性时间戳与状态。
  function applyQuote(sym, row, fromWs) {
    const rawPrice = row && (row.c != null ? row.c : row.lastPrice);
    const price = Number(rawPrice);
    if (!Number.isFinite(price) || price <= 0) return false;
    const open = Number(row.o != null ? row.o : row.openPrice) || price;
    const high = Number(row.h != null ? row.h : row.highPrice) || price;
    const low = Number(row.l != null ? row.l : row.lowPrice) || price;
    quotes.set(sym, {
      price, open, high, low,
      ts: now(),
      src: fromWs ? 'ws' : 'rest',
    });
    if (fromWs) {
      lastTs = now();
      if (!everConnected) everConnected = true;
      if (status !== 'live') setStatus('live');
    }
    return true;
  }

  function handleMsg(data) {
    let obj;
    try { obj = JSON.parse(data); } catch (e) { return; }
    // combined stream 格式：{ stream: 'btcusdt@ticker', data: {...} }
    const payload = obj && obj.data ? obj.data : obj;
    if (!payload) return;
    let s = payload.s;
    if (!s && obj.stream) s = String(obj.stream).split('@')[0];
    if (!s) return;
    const sym = String(s).toUpperCase();
    if (symbols.indexOf(sym) < 0) return;
    applyQuote(sym, payload, true);
  }

  function connect() {
    const Impl = WsImpl || defaultWsImpl();
    if (!Impl || !symbols.length || !wsUrls.length) return;
    const path = symbols.map(toStreamName).map((s) => s + '@ticker').join('/');
    const baseUrl = wsUrls[wsIdx % wsUrls.length];
    const url = baseUrl + path;
    let instance;
    let opened = false;
    let settled = false;
    let openTimer = null;
    try { instance = new Impl(url); } catch (e) { rotateEndpoint(); scheduleReconnect(); return; }
    ws = instance;
    try {
      instance.addEventListener('open', () => {
        opened = true;
        reconnectAttempt = 0;
        if (openTimer) { clearTimeout(openTimer); openTimer = null; }
        log('[feed] 已连接 ' + baseUrl);
      });
      instance.addEventListener('message', (ev) => handleMsg(ev && ev.data != null ? ev.data : ev));
      instance.addEventListener('error', () => { /* close 事件统一触发重连/轮换 */ });
      instance.addEventListener('close', () => {
        if (openTimer) { clearTimeout(openTimer); openTimer = null; }
        if (stopped || settled) return;
        settled = true;
        if (!opened) {
          // 一个包都没收到就断了：多半是域名被拦/超时，直接换下一个端点
          rotateEndpoint();
          reconnectAttempt = 0;
        }
        scheduleReconnect();
      });
      // 连接超时保护：8s 还没 open 视为该端点不可用，主动断开触发轮换
      openTimer = setTimeout(() => {
        if (!opened && !stopped) {
          try { if (instance.terminate) instance.terminate(); else instance.close(); } catch (e) {}
        }
      }, 8000);
      if (openTimer.unref) openTimer.unref();
    } catch (e) { rotateEndpoint(); scheduleReconnect(); }
  }

  function rotateEndpoint() {
    if (wsUrls.length > 1) {
      wsIdx = (wsIdx + 1) % wsUrls.length;
      log('[feed] 切换行情端点 -> ' + wsUrls[wsIdx]);
    }
  }

  function scheduleReconnect() {
    if (stopped || reconnectTimer) return;
    const delay = Math.min(maxReconnectMs, reconnectBaseMs * Math.pow(2, reconnectAttempt++));
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!stopped) connect();
    }, delay);
    if (reconnectTimer.unref) reconnectTimer.unref();
  }

  async function syncRest() {
    if (!symbols.length || !restUrls.length) return;
    const q = '?symbols=' + encodeURIComponent(JSON.stringify(symbols));
    // 按候选顺序试，第一个成功的就用它（并把下标固定下来，下次优先同一端点）
    for (let k = 0; k < restUrls.length; k++) {
      const idx = (restIdx + k) % restUrls.length;
      try {
        const r = await fetchImpl(restUrls[idx] + q, { headers: { Accept: 'application/json' } });
        if (!r || !r.ok) continue;
        const arr = await r.json();
        if (!Array.isArray(arr)) continue;
        let n = 0;
        for (const row of arr) {
          const sym = String(row.symbol || row.s || '').toUpperCase();
          if (symbols.indexOf(sym) < 0) continue;
          if (applyQuote(sym, row, false)) n++;
        }
        if (n) {
          restIdx = idx;
          log('[feed] REST 校准 ' + n + ' 个标的现价（' + restUrls[idx] + '）');
        }
        return;
      } catch (e) { /* 该端点不可达：试下一个 */ }
    }
  }

  function checkStale() {
    if (!everConnected || status === 'degraded') return;
    if (status === 'live' && now() - lastTs > staleMs) {
      setStatus('stale');
      log('[feed] 超过 ' + staleMs + 'ms 未收到实时推送，行情冻结');
    }
  }

  function start() {
    if (!stopped) return;
    stopped = false;
    connect();
    syncRest();
    restTimer = setInterval(syncRest, restSyncMs);
    watchdogTimer = setInterval(checkStale, 1000);
    if (restTimer.unref) restTimer.unref();
    if (watchdogTimer.unref) watchdogTimer.unref();
  }

  function stop() {
    stopped = true;
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (restTimer) { clearInterval(restTimer); restTimer = null; }
    if (watchdogTimer) { clearInterval(watchdogTimer); watchdogTimer = null; }
    if (ws) {
      try { if (ws.close) ws.close(); } catch (e) {}
      ws = null;
    }
  }

  function get(sym) {
    return quotes.get(String(sym).toUpperCase()) || null;
  }

  // ---------- K 线：按周期向交易所取历史 OHLCV ----------
  // 与行情端点共用 restUrls（同一域名下 /api/v3/klines），任一可达即可用。
  // 缓存 6s：前端切周期/切标的时不会把同一根 K 线反复拉。
  const KLINE_TTL = 6000;
  const klineCache = new Map(); // key -> { at, data }
  const KLINE_INTERVALS = ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d', '1w', '1M'];

  async function klines(sym, interval, limit) {
    const symbol = String(sym || '').toUpperCase();
    const iv = KLINE_INTERVALS.indexOf(String(interval)) >= 0 ? String(interval) : '15m';
    const lim = Math.max(20, Math.min(500, Number(limit) || 200));
    if (symbols.indexOf(symbol) < 0) return { ok: false, error: '标的不支持' };
    const key = symbol + '|' + iv + '|' + lim;
    const hit = klineCache.get(key);
    if (hit && now() - hit.at < KLINE_TTL) return { ok: true, symbol, interval: iv, bars: hit.data, cached: true };

    const qs = '?symbol=' + symbol + '&interval=' + iv + '&limit=' + lim;
    for (let k = 0; k < restUrls.length; k++) {
      const base = String(restUrls[(restIdx + k) % restUrls.length]).replace('/ticker/24hr', '/klines');
      try {
        const r = await fetchImpl(base + qs, { headers: { Accept: 'application/json' } });
        if (!r || !r.ok) continue;
        const arr = await r.json();
        if (!Array.isArray(arr) || !arr.length) continue;
        const bars = arr.map((row) => ({
          t: Number(row[0]),        // 开盘时间 ms
          o: Number(row[1]), h: Number(row[2]), l: Number(row[3]), c: Number(row[4]),
          v: Number(row[5]),        // 成交量（基础币）
          q: Number(row[7]),        // 成交额（USDT）
        })).filter((b) => b.t > 0 && b.c > 0);
        if (!bars.length) continue;
        klineCache.set(key, { at: now(), data: bars });
        return { ok: true, symbol, interval: iv, bars };
      } catch (e) { /* 该端点不可达：试下一个 */ }
    }
    return { ok: false, error: '拿不到交易所 K 线（网络不可达）' };
  }

  function statusOf() {
    checkStale(); // 惰性检测，便于注入 now 的测试直接驱动
    return status;
  }

  function info() {
    return {
      status: statusOf(),
      lastUpdate: lastTs || null,
      connectedOnce: everConnected,
      staleMs,
      symbols: symbols.slice(),
      wsEndpoint: wsUrls[wsIdx % wsUrls.length] || null,
      restEndpoint: restUrls[restIdx % restUrls.length] || null,
    };
  }

  return {
    start, stop, get, status: statusOf, info, klines,
    // 供测试直接驱动的钩子（下划线前缀表示内部）
    _handleMsg: handleMsg,
    _syncRest: syncRest,
    _checkStale: checkStale,
    _symbols: symbols.slice(),
  };
}

module.exports = { createFeed, DEFAULT_WS, DEFAULT_REST };
