// 背景音乐：三态切换（舒缓 / 摇滚 / 关闭）
//   舒缓 = WebAudio 合成的轻柔原创旋律（无音频文件，钢琴式分解和弦 + 长音铺底）
//   摇滚 = 用户提供的摇滚乐队 MP3（public/audio/bgm.dat，<audio> 循环播放）
//   关闭 = 两者都停
// 音乐按钮每点一次按顺序循环：舒缓 → 摇滚 → 关闭 → 舒缓 …
// ★ 默认舒缓（2026-12 用户要求）：进房间默认放的是不吵的铺垫音乐，
//   想听摇滚再点一下按钮切过去。
// 保留 CasinoMusic 原有契约：autoStart / toggle / isPlaying / win；新增 mode()/setMode()/debug() 供三态与验收使用。
// 浏览器策略：无手势自动播放被拦截时，首次点击/按键/触摸补起；用户主动关闭后不再自动开（userOff）。
(function () {
  var CM = {};

  // ---------- 共享状态 ----------
  var MODE = 'calm';          // 默认舒缓
  var ORDER = ['calm', 'rock', 'off'];
  var LABEL = { calm: '🎵 舒缓', rock: '🔊 摇滚', off: '🔇 关闭' };
  var userOff = false;

  // ---------- 引擎 A：舒缓（WebAudio 合成，原版逻辑完整保留）----------
  // ★ 2026-12 从「斗地主式欢快」调成真正的舒缓：
  //   120 BPM → 68 BPM，方波主旋律 → 三角/正弦柔音，去掉响板（clack），
  //   底鼓从每 2 步一次减到每 8 步一次且更轻，低通从 3200Hz 收到 1900Hz 削掉刺耳高频。
  //   旋律改用五声音阶下行分解，尾音留长，听感是「安静的背景铺底」而不是「欢快小曲」。
  var W = { ctx: null, master: null, lp: null, delay: null, playing: false, timer: null, step: 0, nextTime: 0, tempo: 68 };
  var MELODY = [
    76, 0, 0, 0, 74, 0, 0, 0, 72, 0, 0, 0, 69, 0, 0, 0,
    72, 0, 0, 0, 74, 0, 0, 0, 76, 0, 0, 0, 0, 0, 0, 0,
    79, 0, 0, 0, 76, 0, 0, 0, 74, 0, 0, 0, 72, 0, 0, 0,
    69, 0, 0, 0, 72, 0, 0, 0, 76, 0, 0, 0, 0, 0, 0, 0,
  ];
  // 长音铺底：每 8 步一个和弦根音，配合上方稀疏旋律形成「留白」
  var PAD = [48, 45, 53, 50, 48, 45, 55, 50];
  var ARP = [60, 64, 67, 72, 67, 64];   // 分解和弦音型（钢琴式）
  function mtof(m) { return 440 * Math.pow(2, (m - 69) / 12); }

  function wEnsure() {
    if (W.ctx) return;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    var ctx = new AC();
    var master = ctx.createGain(); master.gain.value = 0.0001;
    // ★ 2026-12-05 响度对齐摇滚：实测舒缓合成音 RMS 比摇滚 MP3（volume 0.55）低约 21dB，
    //   即只有摇滚的 1/11——原本 master 目标 0.62 虽大于摇滚 0.55，但合成音各音符 peak
    //   仅 0.026~0.075、稀疏且经 1900Hz 低通衰减，实际响度远低于母带压缩过的 MP3。
    //   这里加固定输出增益把舒缓整体抬到与摇滚一致；放在 master 与 lp 之间，干湿声一并放大、
    //   混响比例不变，master 的 1.8s 淡入动画保持原样。CALM_BOOST 可按听感微调。
    var CALM_BOOST = 11;
    var boost = ctx.createGain(); boost.gain.value = CALM_BOOST;
    // 削峰保护：boost 后瞬时峰值逼近 1（音符叠加），用轻压缩把峰值压到安全区，
    // 阈值 -6dB / 比例 4，只压偶发尖峰，平均响度几乎不变。
    var comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -6; comp.knee.value = 6; comp.ratio.value = 4;
    comp.attack.value = 0.003; comp.release.value = 0.2;
    var lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1900; lp.Q.value = 0.4;
    // 一点点延时混响感，让稀疏的音符不显干
    var delay = ctx.createDelay(); delay.delayTime.value = 0.32;
    var fb = ctx.createGain(); fb.gain.value = 0.22;
    var wet = ctx.createGain(); wet.gain.value = 0.26;
    master.connect(boost); boost.connect(comp); comp.connect(lp); lp.connect(ctx.destination);
    lp.connect(delay); delay.connect(fb); fb.connect(delay); delay.connect(wet); wet.connect(ctx.destination);
    W.ctx = ctx; W.master = master; W.boost = boost; W.lp = lp; W.delay = delay;
  }
  function wNote(freq, t, dur, type, peak, attack) {
    var ctx = W.ctx; if (!ctx) return;
    var o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type || 'triangle'; o.frequency.value = freq;
    // 舒缓音色：起音慢、衰减长（钢琴/电钢的包络感）
    var a = attack || 0.06;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(W.master); o.start(t); o.stop(t + dur + 0.05);
  }
  function wKick(t, peak) {
    // 保留极轻的低频心跳感，不再当节拍器用
    var ctx = W.ctx; if (!ctx) return;
    var o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(86, t);
    o.frequency.exponentialRampToValueAtTime(46, t + 0.16);
    g.gain.setValueAtTime(peak, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.26);
    o.connect(g); g.connect(W.master); o.start(t); o.stop(t + 0.3);
  }
  function wScheduleStep() {
    var ctx = W.ctx; if (!ctx) return;
    var beat = 60 / W.tempo, eighth = beat / 2;
    var t = W.nextTime;
    var mi = W.step % MELODY.length, m = MELODY[mi];
    // 主旋律：三角波柔音 + 低八度弱影，音量压得很低（背景而非主角）
    if (m) {
      wNote(mtof(m), t, eighth * 2.6, 'triangle', 0.075, 0.05);
      wNote(mtof(m - 12), t, eighth * 1.8, 'sine', 0.035, 0.08);
    }
    // 长音铺底：每 8 步换一次和声根音，持续两拍半，形成连绵的底
    if (W.step % 8 === 0) {
      var pi = Math.floor(W.step / 8) % PAD.length;
      wNote(mtof(PAD[pi] - 12), t, beat * 2.6, 'sine', 0.055, 0.35);
      wNote(mtof(PAD[pi]), t, beat * 2.2, 'sine', 0.028, 0.4);
    }
    // 分解和弦：踏着四分音符轻轻跑一个上行音型，制造流动感
    if (W.step % 4 === 0) {
      var ai = Math.floor(W.step / 4) % ARP.length;
      wNote(mtof(ARP[ai]), t + 0.02, eighth * 1.4, 'sine', 0.026, 0.03);
    }
    // 心跳：每 8 步一次，很轻
    if (W.step % 8 === 0) wKick(t, 0.075);
    W.nextTime += eighth; W.step++;
  }
  function wLoop() {
    var ctx = W.ctx; if (!ctx) return;
    while (W.nextTime < ctx.currentTime + 0.25) wScheduleStep();
  }
  function wStart() {
    var ctx = W.ctx; if (!ctx || W.playing) return false;
    W.playing = true; W.nextTime = ctx.currentTime + 0.08;
    W.master.gain.cancelScheduledValues(ctx.currentTime);
    W.master.gain.setValueAtTime(0.0001, ctx.currentTime);
    // 舒缓：淡入更慢（1.8s），从静到有，不突兀
    W.master.gain.linearRampToValueAtTime(0.62, ctx.currentTime + 1.8);
    W.timer = setInterval(wLoop, 25);
    return true;
  }
  function wStop() {
    W.playing = false;
    if (W.timer) { clearInterval(W.timer); W.timer = null; }
    if (W.ctx && W.master) {
      W.master.gain.cancelScheduledValues(W.ctx.currentTime);
      W.master.gain.linearRampToValueAtTime(0.0001, W.ctx.currentTime + 0.3);
    }
  }

  // ---------- 引擎 B：摇滚（用户提供的 MP3）----------
  var SRC = 'audio/bgm.dat';
  try {
    var q = /[?&]sharecode=([^&]+)/.exec(window.location.search);
    if (q) SRC += '?sharecode=' + q[1];
  } catch (e) { /* 非浏览器环境忽略 */ }
  var el = null;
  function rEnsure() {
    if (el) return el;
    if (typeof Audio === 'undefined') return null;
    try {
      el = new Audio(SRC);
      el.loop = true; el.preload = 'auto'; el.volume = 0.55;
      el.addEventListener('error', function () {});  // 静默降级
      return el;
    } catch (e) { return null; }
  }
  function rStart() {
    var a = rEnsure(); if (!a) return false;
    var pr; try { pr = a.play(); } catch (e) { pr = null; }
    if (pr && typeof pr.then === 'function') pr.catch(function () {});
    return true;
  }
  function rStop() { if (el) { try { el.pause(); } catch (e) {} } }

  // ---------- 模式切换 ----------
  function stopAll() { wStop(); rStop(); }
  function playMode(m) {
    stopAll();
    if (m === 'calm') {
      wEnsure();
      if (W.ctx && W.ctx.state === 'suspended' && W.ctx.resume) W.ctx.resume();
      return wStart();
    }
    if (m === 'rock') return rStart();
    return false; // off
  }
  function applyMode(m, fromUser) {
    MODE = m;
    if (fromUser) userOff = (m === 'off');
    var ok = playMode(m);
    return m === 'off' ? false : ok;
  }

  CM.toggle = function () {
    var i = ORDER.indexOf(MODE);
    var next = ORDER[(i + 1) % ORDER.length];
    return applyMode(next, true);
  };
  CM.mode = function () { return MODE; };
  CM.modeLabel = function () { return LABEL[MODE] || ''; };
  CM.setMode = function (m) { if (ORDER.indexOf(m) < 0) return false; return applyMode(m, true); };

  CM.autoStart = function () {
    if (userOff) return false;
    if (MODE === 'off') return false;
    var started = playMode(MODE);
    if (started) return true;
    // 首次手势补起
    function kick() {
      document.removeEventListener('pointerdown', kick);
      document.removeEventListener('keydown', kick);
      document.removeEventListener('touchstart', kick);
      if (!userOff && MODE !== 'off' && !CM.isPlaying()) playMode(MODE);
    }
    document.addEventListener('pointerdown', kick, { once: true });
    document.addEventListener('keydown', kick, { once: true });
    document.addEventListener('touchstart', kick, { once: true });
    return false;
  };

  CM.isPlaying = function () {
    if (MODE === 'calm') return !!W.playing;
    if (MODE === 'rock') return !!(el && !el.paused);
    return false;
  };

  // 胜利音效：独立 WebAudio 短促和弦，与 BGM 模式无关
  CM.win = function () {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!CM._ctx) CM._ctx = new AC();
      var c = CM._ctx;
      if (c.state === 'suspended' && c.resume) c.resume();
      var t = c.currentTime + 0.02;
      [72, 76, 79, 84].forEach(function (m, i) {
        var o = c.createOscillator(), g = c.createGain();
        o.type = 'square'; o.frequency.value = mtof(m);
        g.gain.setValueAtTime(0.0001, t + i * 0.08);
        g.gain.linearRampToValueAtTime(0.10, t + i * 0.08 + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.08 + 0.45);
        o.connect(g); g.connect(c.destination);
        o.start(t + i * 0.08); o.stop(t + i * 0.08 + 0.5);
      });
    } catch (e) { /* 音效失败不影响 BGM */ }
  };

  CM.src = function () { return SRC; };
  CM.debug = function () {
    return {
      mode: MODE, label: LABEL[MODE], playing: CM.isPlaying(), userOff: !!userOff,
      calmPlaying: !!W.playing, calmBoost: W.boost ? W.boost.gain.value : null,
      rock: { readyState: el ? el.readyState : null, error: el && el.error ? el.error.code : null,
              paused: el ? !!el.paused : null, loop: !!(el && el.loop), src: SRC },
    };
  };

  window.CasinoMusic = CM;
})();
