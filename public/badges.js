// 虚拟币合约 · 奖章图鉴（前后端同一份定义，UMD）
// ---------------------------------------------------------------------------
// 前端：<script src="badges.js"> → window.CyBadges
// 后端：const CyBadges = require('./public/badges.js')
//
// 发放口径（每次平仓结算后由服务端判定，永久有效、不重复发放）：
//   · profit10k：累计盈利积分（已平仓盈亏之和）达到 10000 分
//   · roi100   ：累计收益率突破 100%（累计盈亏 ÷ 累计保证金 > 1）
// 门槛与文案只在这里维护，前端展示和服务端判定都读它，不会出现两边不一致。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CyBadges = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var LIST = [
    {
      key: 'profit10k',
      name: '盈利过万勇士奖章',
      icon: '🏅',
      desc: '累计盈利积分达到 10000 分。真刀真枪拼出来的过万战绩，永久铭记。',
      condition: '累计盈利积分 ≥ 10000 分',
      // stats: { pnlChips, marginChips } —— 由云端聚合，与排行榜同口径
      reached: function (stats) { return Number(stats && stats.pnlChips) >= 10000; },
    },
    {
      key: 'roi100',
      name: '投资翻倍稳健奖章',
      icon: '📈',
      desc: '累计收益率突破 100%，让投入的欢乐分翻了一倍还多。稳健与胆识并存。',
      condition: '累计收益率 > 100%（累计盈利 ÷ 累计保证金）',
      reached: function (stats) {
        var margin = Number(stats && stats.marginChips) || 0;
        var pnl = Number(stats && stats.pnlChips) || 0;
        return margin > 0 && pnl / margin > 1;
      },
    },
  ];

  return {
    LIST: LIST,
    BY_KEY: LIST.reduce(function (m, b) { m[b.key] = b; return m; }, {}),
  };
});
