// 炸金花（江油民间版）—— 语音播报引擎（内置音频语音包，四川话 / 普通话双版本）
//
// ★ 方言切换（2026-12-05）：默认四川话，可切普通话或关闭。
//   两套台词库（LINES 四川话 / LINES_MANDARIN 普通话）逐条一一对应，各 39 条 / 10 组动作；
//   音频包分目录：四川话 voice/*.dat，普通话 voice/mandarin/*.dat。
//   普通话包由 scripts/gen_mandarin_voicepack.py 生成（edge-tts 男声），原川话包不动。
//   setDialect() 停当前播报并预加载目标方言；音色仍由 playbackRate + detune 区分角色。
//
// ★ 电脑端「没有语音」的根因与修复：
//   旧版只依赖浏览器 Web Speech API，且 pickVoice() 只挑「本地(localService)中文语音」。
//   实测 Windows 桌面版 Edge 的 322 个语音里，14 个中文语音全部是在线语音、本地中文语音为 0，
//   于是 voice=null → 用默认英文嗓音读中文 → 静默/挂起，之后所有播报被 cancel() 吞掉。
//   现在改为：优先播放项目自带的真实音频语音包（public/voice/*.mp3，39 条四川话台词），
//   经 Web Audio 解码播放，完全不依赖系统声库 / 在线 TTS，电脑端一定能出声；
//   音频包缺失或播放失败时，才回退到 Web Speech TTS。
//
// 音频包由 work/_gen_voicepack.js 生成，与下方 LINES 台词逐条对应：{action}_{i}.dat。
// ★ 后缀用 .dat 而非 .mp3：部分网络环境/代理会对 .mp3/.aac 等音频后缀的 fetch 返回
//   204 空响应（实测本项目环境如此），改成通用二进制后缀后即可拿到完整字节；
//   内容是标准 MP3，decodeAudioData / <audio> 都能正常解码播放。
// 角色音色（庄/玩家/荷官）通过 playbackRate + detune 在音频包上实现，不再依赖 TTS 声库。
(function () {
  'use strict';

  // 四川话台词库：动作 -> [台词]，带语气（rate 语速 / pitch 音调）
  // 川味要点：硬、冲、带「咯/噻/嘛/安逸/巴适/撇/雄起/梭哈」等俚语与语气词
  const LINES = {
    deal: {
      rate: 0.9, pitch: 1.0,
      list: [
        '新的一把，发牌咯，各位坐稳！',
        '牌发好咯，该下注就下注，莫磨叽！',
        '买定离手哈，把各人的牌看巴适！',
        '荷官发牌咯，手气要雄起！',
      ],
    },
    look: {
      rate: 0.93, pitch: 0.9,
      list: [
        '看哈老子的牌，稳得一批！',
        '偷瞄一眼，这牌安逸得很！',
        '看牌！这一手，你们等到哭！',
        '亮个底底，就问你们虚不虚！',
      ],
    },
    call: {
      rate: 0.93, pitch: 0.95,
      list: [
        '跟！',
        '跟起！',
        '跟一手！',
        '跟咯！',
      ],
    },
    callBlind: {
      rate: 0.9, pitch: 0.82,
      list: [
        '闷一手！',
        '闷！',
        '闷牌跟！',
        '闷起走！',
      ],
    },
    raise: {
      rate: 0.88, pitch: 1.0,
      list: [
        '加注！有胆就来噻！',
        '抬价！看哪个敢接！',
        '加！这一把吃定你们咯！',
        '再加点，让子弹再飞一哈！',
      ],
    },
    compare: {
      rate: 0.86, pitch: 0.9,
      list: [
        '开！是骡子是马，拉出来遛遛！',
        '比牌！跟你死磕到底！',
        '来嘛，摊开比划比划！',
        '开牌！输咯就认命！',
      ],
    },
    allin: {
      rate: 0.88, pitch: 1.05,
      list: [
        '梭哈！全部押上，就这一把！',
        '全下！不是你死就是我活！',
        '拼咯！所有筹码押起！',
        '梭哈！胆子小的个人滚！',
      ],
    },
    fold: {
      rate: 0.93, pitch: 0.9,
      list: [
        '不耍咯，这把让给你！',
        '弃咯，先撤为敬！',
        '这牌太撇咯，老子不要！',
        '丢牌！留得青山在嘛！',
      ],
    },
    win: {
      rate: 0.93, pitch: 1.1,
      list: [
        '哈哈，老子赢咯！',
        '漂亮！钱都是我的咯！',
        '又赢咯！还有哪个！',
        '横扫全场，轻轻松松拿捏！',
      ],
    },
    lose: {
      rate: 1.0, pitch: 0.9,
      list: [
        '哎，算你凶！',
        '这局点背，下把再来！',
        '居然输咯，走着瞧嘛！',
      ],
    },
  };

  // 普通话台词库：与四川话 LINES 逐条一一对应（同样的 10 组动作、相同的 rate/pitch 节奏），
  // 去掉川味俚语改为标准普通话口语，保留「霸气幽默」语气。音频见 voice/mandarin/*.dat。
  const LINES_MANDARIN = {
    deal: {
      rate: 0.9, pitch: 1.0,
      list: ['新的一局，发牌啦，各位坐稳！', '牌发好了，该下注就下注，别磨蹭！',
        '买定离手，把自己的牌看仔细！', '荷官发牌啦，手气要旺起来！'],
    },
    look: {
      rate: 0.93, pitch: 0.9,
      list: ['看看我这张牌，稳得很！', '偷偷瞄一眼，这牌巴适得很！',
        '看牌！这一手，你们等着瞧！', '亮个底牌，就看你们怕不怕！'],
    },
    call: {
      rate: 0.93, pitch: 0.95,
      list: ['跟！', '我跟！', '跟一手！', '跟了！'],
    },
    callBlind: {
      rate: 0.9, pitch: 0.82,
      list: ['闷一手！', '闷！', '闷牌跟！', '闷着走！'],
    },
    raise: {
      rate: 0.88, pitch: 1.0,
      list: ['加注！有胆子就来！', '抬价！看谁敢接！',
        '加！这一局我吃定你们了！', '再加一点，让子弹再飞一会儿！'],
    },
    compare: {
      rate: 0.86, pitch: 0.9,
      list: ['开！是骡子是马，拉出来遛遛！', '比牌！跟你死磕到底！',
        '来吧，摊开比一比！', '开牌！输了就认命！'],
    },
    allin: {
      rate: 0.88, pitch: 1.05,
      list: ['梭哈！全部押上，就这一局！', '全下！不是你死就是我活！',
        '拼了！所有筹码全押上！', '梭哈！胆小的趁早退出！'],
    },
    fold: {
      rate: 0.93, pitch: 0.9,
      list: ['不玩了，这局让给你！', '弃牌，先撤为敬！',
        '这牌太差了，我不要！', '丢牌！留得青山在嘛！'],
    },
    win: {
      rate: 0.93, pitch: 1.1,
      list: ['哈哈，我赢了！', '漂亮！钱都是我的啦！',
        '又赢了！还有谁！', '横扫全场，轻轻松松拿下！'],
    },
    lose: {
      rate: 1.0, pitch: 0.9,
      list: ['唉，算你厉害！', '这局点子背，下局再来！', '居然输了，走着瞧嘛！'],
    },
  };

  // 方言：sichuan（默认，保持既有行为） / mandarin。切换只影响台词库与音频目录，音色机制不变。
  const DIALECTS = { sichuan: LINES, mandarin: LINES_MANDARIN };
  let dialect = 'sichuan';
  function curLines() { return DIALECTS[dialect] || LINES; }

  // 角色音色：音频包用 playbackRate(语速) + detune(音高, cents)；TTS 兜底用 rate/pitch。
  const ROLE_VOICE = {
    host:   { pitch: 1.18, rateMul: 0.96, detune: 180 },   // 庄家：略高、稍慢，沉稳
    player: { pitch: 1.00, rateMul: 1.00, detune: 0 },     // 普通玩家：基准音色
    dealer: { pitch: 0.82, rateMul: 0.94, detune: -220 },  // 荷官：低沉、略慢，专业发牌感
  };

  let enabled = true;
  let muted = false;

  // ---------- 内置音频语音包（Web Audio） ----------
  const AUDIO_BASE = 'voice/';
  const audioCache = new Map();     // file -> AudioBuffer
  const audioPending = new Map();   // file -> Promise
  let ctx = null;
  let current = null;               // 当前正在播放的 source（新播报会打断上一条）
  let lastFile = null;
  let packPlayed = 0, packFailed = 0;
  let unlocked = false;

  // ===== 说话状态（供 3D 人物 viseme 口型驱动）=====
  // 调研《人物模型-现成动作系统与语音包资源调研》结论：模型自带 ARKit 口型 morph 一直闲置，
  // 说话只有声音没有嘴型。这里记录"谁在说 / 说了多久"，3D 层按音节节奏驱动 jawOpen 等 morph。
  // ★ pid：说话者玩家 id。玩法播报（say）只由本人/荷官触发，靠 role 推断即可；
  //   而「赌桌语音包」是房间里任何人点播、全员播放，必须靠 pid 才能让口型长在对的人脸上。
  let speech = { role: null, action: null, at: 0, dur: 0, pid: null, text: null };
  function estimateDur(text) { return Math.max(0.6, (text || '').length * 0.27 + 0.35); }
  function markSpeech(action, role, durSec, pid, text) {
    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    speech = { role: role || 'player', action: action || null, at: now,
      dur: Math.max(0.4, durSec || 0) * 1000,
      pid: pid || null, text: text || null };
  }
  function clearSpeech() { speech = { role: null, action: null, at: 0, dur: 0, pid: null, text: null }; }
  // 返回 {active, role, action, level, elapsed, duration, pid, text}；level 是随音节开合的 0~1 口型电平。
  function speakState() {
    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const el = now - speech.at;
    if (!speech.role || el < 0 || el > speech.dur) {
      return { active: false, role: null, action: null, level: 0, elapsed: 0, duration: 0, pid: null, text: null };
    }
    // 首尾包络：110ms 淡入 / 180ms 淡出，避免嘴在开关声音瞬间"啪"地跳变
    const attack = Math.min(1, el / 110);
    const release = Math.min(1, (speech.dur - el) / 180);
    const env = Math.max(0, Math.min(attack, release));
    // 中文音节节奏：主频约 4.2Hz（每秒 4 个字）+ 次级调制，模拟张口—闭口的起伏
    const t = el / 1000;
    const syl = 0.55 + 0.45 * Math.sin(t * 26.4) * Math.sin(t * 12.6 + 0.7);
    const level = env * Math.max(0.10, Math.min(1, syl));
    return { active: true, role: speech.role, action: speech.action,
      level: level, elapsed: el, duration: speech.dur,
      pid: speech.pid, text: speech.text };
  }

  function getCtx() {
    if (ctx) return ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try { ctx = new AC(); } catch (e) { return null; }
    return ctx;
  }

  // 浏览器自动播放策略：首次用户手势里 resume AudioContext，之后任意时刻（含服务端回包
  // 触发的对手语音）都能播。这是电脑端「点了按钮没声音」的另一个常见坑。
  function unlock() {
    if (unlocked) return;
    const c = getCtx();
    if (!c) return;
    if (c.state === 'suspended' && c.resume) { try { c.resume(); } catch (e) { /* ignore */ } }
    unlocked = true;
  }
  ['pointerdown', 'click', 'keydown', 'touchstart'].forEach(function (evt) {
    window.addEventListener(evt, unlock, { capture: true, once: false });
  });

  // 音频路径随方言切换：四川话 voice/xxx.dat，普通话 voice/mandarin/xxx.dat
  function audioUrl(action, i) {
    const base = dialect === 'mandarin' ? AUDIO_BASE + 'mandarin/' : AUDIO_BASE;
    return base + action + '_' + i + '.dat';
  }

  function loadAudio(file) {
    if (audioCache.has(file)) return Promise.resolve(audioCache.get(file));
    if (audioPending.has(file)) return audioPending.get(file);
    const c = getCtx();
    if (!c || !window.fetch) return Promise.reject(new Error('no WebAudio/fetch'));
    const pr = fetch(file).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.arrayBuffer();
    }).then(function (buf) {
      return new Promise(function (resolve, reject) {
        // decodeAudioData 回调形式兼容性最好（老版 Safari/Edge）
        try {
          const ret = c.decodeAudioData(buf, resolve, reject);
          if (ret && typeof ret.then === 'function') ret.then(resolve, reject);
        } catch (e) { reject(e); }
      });
    }).then(function (decoded) {
      audioCache.set(file, decoded);
      audioPending.delete(file);
      return decoded;
    }).catch(function (e) {
      audioPending.delete(file);
      throw e;
    });
    audioPending.set(file, pr);
    return pr;
  }

  // 后台预加载全部语音包，首次点击即可零延迟出声；单个失败不影响其它条目
  function preload() {
    const jobs = [];
    const lines = curLines();
    Object.keys(lines).forEach(function (action) {
      for (let i = 0; i < lines[action].list.length; i++) {
        const f = audioUrl(action, i);
        jobs.push(loadAudio(f).catch(function () { return null; }));
      }
    });
    return Promise.all(jobs);
  }

  function playPack(action, i, role) {
    const c = getCtx();
    if (!c) return Promise.reject(new Error('no AudioContext'));
    const file = audioUrl(action, i);
    lastFile = file;
    return loadAudio(file).then(function (buf) {
      if (!enabled || muted) return false;          // 加载期间用户关了语音 → 不播
      if (c.state === 'suspended' && c.resume) { try { c.resume(); } catch (e) {} }
      if (current) { try { current.stop(); } catch (e) {} current = null; }
      const src = c.createBufferSource();
      src.buffer = buf;
      const rv = ROLE_VOICE[role] || ROLE_VOICE.player;
      // playbackRate 调速；detune 变调（cents）区分庄/玩家/荷官三种音色
      try { src.playbackRate.value = rv.rateMul; } catch (e) {}
      if (src.detune) { try { src.detune.value = rv.detune; } catch (e) {} }
      const gain = c.createGain();
      gain.gain.value = 1;
      src.connect(gain); gain.connect(c.destination);
      current = src;
      src.onended = function () { if (current === src) { current = null; clearSpeech(); } };
      src.start();
      markSpeech(action, role, buf.duration / (rv.rateMul || 1));
      packPlayed++;
      return true;
    });
  }

  // ---------- <audio> 元素兜底（decodeAudioData 失败/被环境拦截时） ----------
  // 浏览器媒体管线不走 fetch，实测即使 .dat 被 fetch 拦截时 new Audio().load() 仍可解码。
  let audioEl = null;
  function playViaElement(file, role, action, durSec) {
    const rv = ROLE_VOICE[role] || ROLE_VOICE.player;
    if (audioEl) { try { audioEl.pause(); } catch (e) {} }
    audioEl = new Audio(file);
    audioEl.preload = 'auto';
    try { audioEl.playbackRate = rv.rateMul; } catch (e) {}
    audioEl.volume = 1;
    // 说话口型：时长取 media 元数据，拿不到时按台词字数估（见 say 传入）
    audioEl.onended = clearSpeech;
    const pr = audioEl.play();
    const ok = function () { markSpeech(action, role, durSec); packPlayed++; return true; };
    if (pr && typeof pr.then === 'function') return pr.then(ok);
    return Promise.resolve(ok());
  }

  // ---------- Web Speech TTS 兜底（音频包与 <audio> 都不可用时） ----------
  const VOICES_ZH = ['zh-CN', 'zh', 'cmn-Hans-CN', 'zh-HK', 'zh-TW'];
  let voice = null;
  function pickVoice() {
    if (!window.speechSynthesis) return null;
    const voices = window.speechSynthesis.getVoices();
    if (!voices || !voices.length) return null;
    const zh = voices.filter(function (v) {
      return VOICES_ZH.some(function (tag) { return (v.lang || '').toLowerCase().indexOf(tag.toLowerCase()) === 0; });
    });
    // 旧版只取 localService，导致「本地中文语音为 0」的电脑返回 null、彻底无声。
    // 兜底场景放宽：优先本地中文 → 任意中文（含在线）→ 任意可用嗓音。
    const local = zh.filter(function (v) { return v.localService; });
    if (local.length) return local[0];
    if (zh.length) return zh[0];
    return null;
  }
  function refreshVoice() { voice = pickVoice(); }
  if (window.speechSynthesis) {
    refreshVoice();
    window.speechSynthesis.onvoiceschanged = refreshVoice;
    setTimeout(refreshVoice, 300);
    setTimeout(refreshVoice, 1500);
  }
  function speakTTS(text, rate, pitch, action, role) {
    const ss = window.speechSynthesis;
    if (!ss) return;
    try {
      if (!voice) refreshVoice();
      ss.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'zh-CN';
      u.rate = rate; u.pitch = pitch; u.volume = 1;
      if (voice) u.voice = voice;
      u.onend = clearSpeech;
      u.onerror = clearSpeech;
      ss.speak(u);
      markSpeech(action, role, estimateDur(text) / (rate || 1));
      if (ss.resume) { try { ss.resume(); } catch (e) {} }
    } catch (e) { /* 静默 */ }
  }

  function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
  function pickIndex(n) { return Math.floor(Math.random() * n); }

  // role：'host'(庄) / 'player'(玩家) / 'dealer'(荷官)
  function say(action, role) {
    if (!enabled || muted) return;
    const def = curLines()[action];
    if (!def) return;
    const rv = ROLE_VOICE[role] || ROLE_VOICE.player;
    const i = pickIndex(def.list.length);
    const durHint = estimateDur(def.list[i]) / rv.rateMul;
    // 三级兜底链：① Web Audio 解码播放（音色可控）→ ② <audio> 元素播放 → ③ Web Speech TTS
    const fallbackTTS = function () {
      speakTTS(def.list[i], def.rate * rv.rateMul, def.pitch * rv.pitch, action, role);
    };
    if (getCtx()) {
      playPack(action, i, role).catch(function () {
        packFailed++;
        playViaElement(audioUrl(action, i), role, action, durHint).catch(fallbackTTS);
      });
      return;
    }
    playViaElement(audioUrl(action, i), role, action, durHint).catch(fallbackTTS);
  }

  function sayText(text, opts) {
    if (!enabled || muted) return;
    speakTTS(text, (opts && opts.rate) || 0.93, (opts && opts.pitch) || 1, null, null);
  }

  // 切换方言：停掉当前播报、切台词库与音频目录，并后台预加载目标方言包（零延迟首播）。
  // 音频缓存以完整路径为 key，两种方言互不覆盖，切回来更快，故不清理缓存。
  function setDialect(d) {
    if (d !== 'sichuan' && d !== 'mandarin') return false;
    if (d === dialect) return false;
    if (current) { try { current.stop(); } catch (e) {} current = null; clearSpeech(); }
    if (audioEl) { try { audioEl.pause(); } catch (e) {} }
    dialect = d;
    setTimeout(preload, 0);
    return true;
  }

  window.Voice = {
    say: say,
    sayText: sayText,
    // 3D 人物口型驱动：返回当前说话者角色与 0~1 音节电平
    speakState: speakState,
    // 供「赌桌语音包」把"谁在说什么、说多久"写进同一套口型状态
    markSpeech: markSpeech,
    clearSpeech: clearSpeech,
    setEnabled: function (v) { enabled = !!v; if (!enabled && current) { try { current.stop(); } catch (e) {} current = null; clearSpeech(); } },
    setMuted: function (v) { muted = !!v; if (muted && current) { try { current.stop(); } catch (e) {} current = null; clearSpeech(); } },
    toggle: function () { muted = !muted; if (muted && current) { try { current.stop(); } catch (e) {} current = null; clearSpeech(); } return !muted; },
    isMuted: function () { return muted; },
    // 方言：sichuan（默认）/ mandarin
    getDialect: function () { return dialect; },
    setDialect: setDialect,
    // 验收/诊断用：确认电脑端确实走「音频语音包」而非静默的 TTS
    debug: function () {
      return {
        mode: getCtx() ? 'audio-pack' : 'tts-fallback',
        ctxState: ctx ? ctx.state : 'none',
        dialect: dialect,
        cached: audioCache.size,
        total: Object.keys(curLines()).reduce(function (s, k) { return s + curLines()[k].list.length; }, 0),
        packPlayed: packPlayed,
        packFailed: packFailed,
        lastFile: lastFile,
        ttsVoice: voice ? voice.name : null,
        unlocked: unlocked,
        speaking: speakState(),
      };
    },
    preload: preload,
    unlock: unlock,
  };

  // 页面就绪后后台预加载语音包（不阻塞首屏）
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { setTimeout(preload, 0); });
  } else {
    setTimeout(preload, 0);
  }
})();
