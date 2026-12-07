// 积分写回对账守卫（纯函数，便于单测）
// 背景：登录用户读账户失败时若静默降级成 startChips 入桌，局终会把默认分（200/210）
// 写回覆盖真实高分。此守卫在写回前拦截这类异常写回。
'use strict';

// 判断桌面分是否异常（应跳过写回）。
// entryChips: 入桌时带入的账户分；tableChips: 局终桌面分；startChips: 房间默认起始分。
function isSuspiciousWriteBack(entryChips, tableChips, startChips) {
  const entry = Number(entryChips);
  const table = Number(tableChips);
  const start = Number(startChips) > 0 ? Number(startChips) : 200;
  if (!Number.isFinite(entry) || !Number.isFinite(table) || entry <= 0) return false;
  // 带入分远高于桌面分（>2 倍），且桌面分贴近默认值区间（≤1.5×默认）—— 判为异常。
  // 正常的博弈输赢不会让桌面分恰好掉到默认值附近同时还保留账户高分。
  return entry > table * 2 && table <= start * 1.5;
}

module.exports = { isSuspiciousWriteBack };
