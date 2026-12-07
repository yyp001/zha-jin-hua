// 赌桌语音包播放器（50 条原创致敬台词）
//
// ★ 与 voice.js 的关系：
//   voice.js 负责「玩法播报」（看牌/跟注/比牌/赢输等自动台词），
//   本文件负责「玩家主动点播」的赌片名场面台词，两者共用同一套
//   WebAudio 解码播放 + <audio> 元素兜底 + Web Speech TTS 最后兜底的三级链路。
//
// ★ 版权：台词目录见 public/phrases.js，全部为原创致敬，不含任何电影原声。
//
// ★ 全局播放：点击后由服务端广播给房间所有人，各端同时出声并飘出说话气泡。
(function () {
  'use strict';

  const PACK = (typeof window !== 'undefined') ? window.PhrasePack : null;

  const BASE = 'voice/phrase/';
  const cache = new Map();      // id -> AudioBuffer
  const pending = new Map();    // id -> Promise
  let ctx = null;
  let current = null;           // 当前 source（新语音打断旧的）
  let audioEl = null;           // <audio> 兜底
  let lastPlayed = null;
  let played = 0, failed = 0;
  let unlocked = false;

  function getCtx() {
    if (ctx) return ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try { ctx = new AC(); } catch (e) { return null; }
    return ctx;
  }

  // 浏览器自动播放策略：必须在用户手势里 resume 一次，之后服务端广播触发的播放才不会被拦。
  function unlock() {
    if (unlocked) return;
    const c = getCtx();
    if (!c) return;
    if (c.state === 'suspended' && c.resume) { try { c.resume(); } catch (e) {} }
    unlocked = true;
  }
  ['pointerdown', 'click', 'keydown', 'touchstart'].forEach(function (evt) {
    window.addEventListener(evt, unlock, { capture: true });
  });

  function urlOf(id) { return BASE + id + '.dat'; }

  function load(id) {
    if (cache.has(id)) return Promise.resolve(cache.get(id));
    if (pending.has(id)) return pending.get(id);
    const c = getCtx();
    if (!c || !window.fetch) return Promise.reject(new Error('no WebAudio/fetch'));
    const file = urlOf(id);
    const pr = fetch(file)
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); })
      .then(function (buf) {
        return new Promise(function (resolve, reject) {
          // 回调形式兼容性最好（老版 Safari/Edge）
          try {
            const ret = c.decodeAudioData(buf, resolve, reject);
            if (ret && typeof ret.then === 'function') ret.then(resolve, reject);
          } catch (e) { reject(e); }
        });
      })
      .then(function (decoded) {
        cache.set(id, decoded); pending.delete(id); return decoded;
      })
      .catch(function (e) { pending.delete(id); throw e; });
    pending.set(id, pr);
    return pr;
  }

  // 预热：面板打开时把 50 条都解码好，点击零延迟。
  //   串行太慢、并发 50 条又会挤占带宽，按小并发分批。
  let preloadStarted = false;
  function preload() {
    if (preloadStarted || !PACK) return Promise.resolve();
    preloadStarted = true;
    const ids = PACK.IDS.slice();
    const CONCURRENCY = 4;
    let i = 0;
    function worker() {
      if (i >= ids.length) return Promise.resolve();
      const id = ids[i++];
      return load(id).catch(function () { return null; }).then(worker);
    }
    const workers = [];
    for (let k = 0; k < CONCURRENCY; k++) workers.push(worker());
    return Promise.all(workers);
  }

  // 说话口型联动：把「谁在说、说多久」告诉 voice.js，3D 人物按音节开合嘴。
  function markSpeech(id, pid, durSec) {
    const V = window.Voice;
    if (!V || !V.markSpeech) return;
    const p = PACK && PACK.get ? PACK.get(id) : null;
    try { V.markSpeech('phrase', 'player', durSec, pid, p ? p.text : null); } catch (e) {}
  }

  function stop() {
    if (current) { try { current.stop(); } catch (e) {} current = null; }
    if (audioEl) { try { audioEl.pause(); } catch (e) {} audioEl = null; }
  }

  // 用 <audio> 元素播放（decodeAudioData 被环境拦截时的兜底）
  function playViaElement(id, pid, durSec) {
    if (audioEl) { try { audioEl.pause(); } catch (e) {} }
    audioEl = new Audio(urlOf(id));
    audioEl.preload = 'auto';
    audioEl.volume = 0.95;
    audioEl.onended = function () { if (window.Voice && window.Voice.clearSpeech) window.Voice.clearSpeech(); };
    const pr = audioEl.play();
    const done = function () { markSpeech(id, pid, durSec); played++; return true; };
    if (pr && typeof pr.then === 'function') return pr.then(done).catch(function () { return false; });
    return Promise.resolve(done());
  }

  // TTS 最后兜底：没有音频包时至少把台词念出来
  function speakFallback(id, durSec) {
    const p = PACK && PACK.get ? PACK.get(id) : null;
    const V = window.Voice;
    if (p && V && V.sayText) { V.sayText(p.text, { rate: 0.95, pitch: 1.0 }); return true; }
    return false;
  }

  // 播放一条语音包。
  //   id  : p01..p50
  //   pid : 发起者玩家 id（用于口型定位；本地自己触发时可不传）
  //
  // ★ 遵循顶部「🔊 语音」开关：用户把语音关掉（Voice.isMuted）后，语音包也一并静音。
  //   否则会出现「语音已关闭却还在响」的矛盾体验。静音时仍返回 false，
  //   但调用方照常飘台词气泡 —— 关声音的人还能看到谁说了什么。
  function play(id, pid) {
    if (!PACK || !PACK.get || !PACK.get(id)) return Promise.resolve(false);
    const V = window.Voice;
    if (V && V.isMuted && V.isMuted()) return Promise.resolve(false);
    const item = PACK.get(id);
    const durSec = item.dur || 3;
    lastPlayed = { id: id, at: Date.now(), pid: pid || null };
    stop();
    const c = getCtx();
    if (!c) return Promise.resolve(playViaElement(id, pid, durSec).catch(function () { return speakFallback(id, durSec); }));
    return load(id).then(function (buf) {
      if (c.state === 'suspended' && c.resume) { try { c.resume(); } catch (e) {} }
      const src = c.createBufferSource();
      src.buffer = buf;
      const gain = c.createGain();
      gain.gain.value = 0.95;
      src.connect(gain); gain.connect(c.destination);
      current = src;
      src.onended = function () {
        if (current === src) { current = null; if (window.Voice && window.Voice.clearSpeech) window.Voice.clearSpeech(); }
      };
      src.start();
      markSpeech(id, pid, buf.duration);
      played++;
      return true;
    }).catch(function () {
      failed++;
      return playViaElement(id, pid, durSec).catch(function () { return speakFallback(id, durSec); });
    });
  }

  window.Phrase = {
    play: play,
    preload: preload,
    unlock: unlock,
    stop: stop,
    isPlaying: function () { return !!(current || (audioEl && !audioEl.paused)); },
    catalog: function () { return PACK || null; },
    debug: function () {
      return {
        total: PACK ? PACK.PHRASES.length : 0,
        cached: cache.size,
        played: played,
        failed: failed,
        unlocked: unlocked,
        mode: getCtx() ? 'audio-pack' : 'tts-fallback',
        ctxState: ctx ? ctx.state : 'none',
        lastPlayed: lastPlayed,
        playing: window.Phrase.isPlaying(),
      };
    },
  };

  // 空闲时预热（不阻塞首屏）
  if (typeof document !== 'undefined') {
    const kick = function () { setTimeout(preload, 1200); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', kick);
    else kick();
  }
})();
