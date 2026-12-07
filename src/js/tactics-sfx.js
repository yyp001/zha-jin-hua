/* 福星战棋 · 音效（WebAudio 现场合成，不依赖任何音频文件）
 *
 * 为什么不放 mp3：
 *   战棋是一个独立页面，多一个音频文件就多一次请求、多一份版权排查；
 *   这里的音效全部由振荡器 + 包络合成，体积为 0，也不存在素材授权问题。
 *
 * 浏览器策略：AudioContext 必须在用户交互后才能出声，所以第一次 play() 时才创建，
 * 并在 suspended 状态下主动 resume()（iOS Safari 常见）。
 * 静音状态存 localStorage，刷新后仍生效。
 */
(function (root) {
  'use strict';
  let ctx = null;
  let master = null;
  let muted = false;
  try { muted = localStorage.getItem('zjh_sfx_mute') === '1'; } catch (e) { /* 隐私模式：忽略 */ }

  function ensure() {
    if (ctx) return ctx;
    const AC = root.AudioContext || root.webkitAudioContext;
    if (!AC) return null;
    try {
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.16;   // 全局音量压得比较低：这是背景提示，不该盖住语音/视频
      master.connect(ctx.destination);
    } catch (e) {
      ctx = null;
    }
    return ctx;
  }

  function tone(freq, dur, type, delay, vol) {
    const c = ensure();
    if (!c || muted) return;
    if (c.state === 'suspended') { try { c.resume(); } catch (e) { /* ignore */ } }
    const t0 = c.currentTime + (delay || 0);
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol == null ? 1 : vol, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g); g.connect(master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  const SFX = {
    tap:     () => tone(620, 0.06, 'triangle', 0, 0.5),
    buy:     () => { tone(520, 0.08, 'triangle'); tone(780, 0.10, 'triangle', 0.07); },
    refresh: () => { tone(420, 0.05, 'square', 0, 0.32); tone(320, 0.06, 'square', 0.05, 0.28); },
    craft:   () => { tone(600, 0.10, 'sine'); tone(760, 0.10, 'sine', 0.08); tone(980, 0.14, 'sine', 0.16); },
    star:    () => { tone(660, 0.09, 'triangle'); tone(880, 0.09, 'triangle', 0.07); tone(1100, 0.14, 'triangle', 0.14); },
    fight:   () => { tone(160, 0.16, 'sawtooth', 0, 0.55); tone(110, 0.20, 'sawtooth', 0.10, 0.45); },
    win:     () => { tone(523, 0.12, 'triangle'); tone(659, 0.12, 'triangle', 0.10); tone(784, 0.20, 'triangle', 0.20); },
    lose:    () => { tone(392, 0.16, 'sine'); tone(311, 0.22, 'sine', 0.13); },
    bag:     () => { tone(784, 0.08, 'sine'); tone(988, 0.08, 'sine', 0.06); tone(1175, 0.14, 'sine', 0.12); },
    level:   () => { tone(440, 0.08, 'triangle'); tone(587, 0.08, 'triangle', 0.06); tone(740, 0.12, 'triangle', 0.12); },
  };

  // ==================== BGM：程序化循环（同样不落地任何音频文件） ====================
  // 五声音阶（C 宫）的 32 步循环：旋律 + 低音 + 鼓点，8 分音符一步，96 BPM。
  // 用「提前 0.4 秒排程」的方式驱动，避免 setInterval 抖动带来的节奏不稳。
  const BGM_GAIN = 0.055;      // 比音效更低，属于背景
  const BPM = 96;
  const STEP = 60 / BPM / 2;
  const N = { C3: 130.81, D3: 146.83, E3: 164.81, G3: 196.0, A3: 220.0,
              C4: 261.63, D4: 293.66, E4: 329.63, G4: 392.0, A4: 440.0,
              C5: 523.25, D5: 587.33, E5: 659.25, G5: 783.99, A5: 880.0 };
  // 0 = 休止；数字 = 音高
  const MELODY = [
    N.E4, 0, N.G4, N.A4, N.C5, 0, N.A4, N.G4,
    N.E4, 0, N.D4, N.E4, N.G4, 0, N.E4, 0,
    N.G4, 0, N.A4, N.C5, N.D5, 0, N.C5, N.A4,
    N.G4, 0, N.E4, N.D4, N.C4, 0, N.D4, 0,
  ];
  const BASS = [N.C3, 0, 0, 0, N.G3, 0, 0, 0, N.A3, 0, 0, 0, N.G3, 0, 0, 0,
                N.C3, 0, 0, 0, N.D3, 0, 0, 0, N.E3, 0, 0, 0, N.G3, 0, 0, 0];
  let bgmGain = null;
  let bgmTimer = null;
  let bgmStep = 0;
  let bgmNext = 0;
  let bgmOn = false;

  function bgmNote(freq, when, dur, type, vol) {
    const c = ctx;
    if (!c || !bgmGain) return;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, when);
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(vol, when + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, when + dur);
    osc.connect(g); g.connect(bgmGain);
    osc.start(when);
    osc.stop(when + dur + 0.02);
  }

  function bgmSchedule() {
    const c = ensure();
    if (!c || !bgmOn) return;
    if (c.state === 'suspended') { try { c.resume(); } catch (e) { /* ignore */ } }
    if (!bgmGain) {
      bgmGain = c.createGain();
      bgmGain.gain.value = BGM_GAIN;
      bgmGain.connect(master);
    }
    while (bgmNext < c.currentTime + 0.4) {
      const i = bgmStep % MELODY.length;
      if (!muted) {
        if (MELODY[i]) bgmNote(MELODY[i], bgmNext, STEP * 1.6, 'triangle', 0.5);
        if (BASS[i]) bgmNote(BASS[i], bgmNext, STEP * 1.8, 'sine', 0.55);
        // 每两拍一下鼓，给一点年味节奏
        if (i % 4 === 0) bgmNote(96, bgmNext, 0.10, 'square', 0.28);
      }
      bgmNext += STEP;
      bgmStep += 1;
    }
  }

  const api = {
    bgm(on) {
      if (on) {
        const c = ensure();
        if (!c) return;
        if (bgmOn) return;
        bgmOn = true;
        bgmNext = c.currentTime + 0.1;
        bgmStep = 0;
        bgmSchedule();
        if (!bgmTimer) bgmTimer = setInterval(bgmSchedule, 250);
      } else {
        bgmOn = false;
        if (bgmTimer) { clearInterval(bgmTimer); bgmTimer = null; }
      }
    },
    bgmOn() { return bgmOn; },
    play(name) {
      const f = SFX[name];
      if (!f) return;
      try { f(); } catch (e) { /* 音频不可用时静默，不影响玩法 */ }
    },
    toggle() {
      muted = !muted;
      try { localStorage.setItem('zjh_sfx_mute', muted ? '1' : '0'); } catch (e) { /* ignore */ }
      return muted;
    },
    isMuted() { return muted; },
  };

  root.TacticsSfx = api;
})(typeof self !== 'undefined' ? self : this);
