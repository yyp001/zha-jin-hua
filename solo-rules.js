// 单人模式纯规则模块（无副作用、可独立单测）
// 1) 按账户积分自动匹配机器人难度；2) 机器人表情动作的触发频率与表情池。
// server.js require 即启动服务，故把可测规则独立到本文件。

'use strict';

// 积分分段（含边界）：
//   0 ~ 200   → 休闲 easy
//   201 ~ 500 → 进阶 normal
//   >= 501    → 大师 hard
// 账户筹码为整数；非数字 / null（游客未登录）返回 null，表示"无法按积分判定"，
// 由调用方决定兜底（服务端沿用客户端传入的难度）。
function difficultyForChips(chips) {
  if (chips == null) return null;
  const n = Number(chips);
  if (!Number.isFinite(n)) return null;
  const c = Math.floor(n);
  if (c <= 200) return 'easy';
  if (c <= 500) return 'normal';
  return 'hard';
}

// 机器人表情触发间隔（毫秒区间 [min, max]）。null 表示不触发。
//   easy   休闲：安静不发表情（新手练手，避免干扰）
//   normal 进阶：偶尔（约 12~20 秒一次）
//   hard   大师：不断（约 3~5.5 秒一次）
const EMOTE_INTERVAL_MS = {
  easy: null,
  normal: [12000, 20000],
  hard: [3000, 5500],
};

function emoteIntervalFor(difficulty) {
  return EMOTE_INTERVAL_MS[difficulty] || null;
}

// 机器人可用的表情动作池（均须在 server.js 的 EMOTE_KINDS 白名单内；
// 排除 dance/超长动作与 chip_* 演示动作，避免与手牌/下注动画冲突）。
const BOT_EMOTE_POOL = [
  'nod', 'think', 'laugh', 'clap', 'shrug', 'gestic', 'leanback', 'shrugIt',
  'face_smile', 'face_laugh', 'face_cool', 'face_think', 'face_surprised',
  'thumbsup', 'point', 'wave',
];

// 从池中取一个表情；rng 可注入以便测试确定性（默认 Math.random）。
function pickBotEmote(rng) {
  const r = typeof rng === 'function' ? rng : Math.random;
  const i = Math.floor(r() * BOT_EMOTE_POOL.length) % BOT_EMOTE_POOL.length;
  return BOT_EMOTE_POOL[Math.max(0, i)];
}

module.exports = {
  difficultyForChips,
  emoteIntervalFor,
  pickBotEmote,
  EMOTE_INTERVAL_MS,
  BOT_EMOTE_POOL,
};
