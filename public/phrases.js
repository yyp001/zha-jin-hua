// 赌桌语音包目录（单一数据源：前端 <script> 加载 + 服务端 require 共用）
//
// ★ 版权说明：
//   本文件 50 条台词均为**原创致敬**，捕捉港式/华语赌片「名场面」的语感与气势，
//   不使用任何电影原声，也不逐字照搬受版权保护的电影台词。
//   音频由 edge-tts（微软 Edge 在线合成）生成，voice 字段记录所用音色。
//
// ★ 音频文件：public/voice/phrase/{id}.dat（内容为 MP3 字节）。
//   后缀用 .dat 而非 .mp3：部分网络环境/代理对音频后缀的 fetch 会返回 204 空响应，
//   项目既有语音包同样采用该做法（见 public/js/voice.js 顶部说明）。
//
// ★ 再生成：python3 scripts/gen_phrasepack.py（台词表 scripts/phrases.txt）
//
// ★ 新增/删除条目的流程：改 scripts/phrases.txt → 跑生成脚本 → 重新生成本文件的 PHRASES。
//   服务端白名单直接读这里的 id，因此前后端永远一致（test/phrase-pack.js 会校验数量与音频齐全）。
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.PhrasePack = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  // 分组：label/emoji 用于面板分区标题；tip 给玩家一句玩法说明
  var GROUPS = [
    { key: 'allin', label: '梭哈全押', emoji: '🔥', tip: '把气势压出去' },
    { key: 'taunt', label: '心理博弈', emoji: '😏', tip: '先动摇对手' },
    { key: 'confident', label: '好牌宣言', emoji: '😎', tip: '亮出底气' },
    { key: 'dejected', label: '认栽退场', emoji: '😮‍💨', tip: '体面收手' },
    { key: 'closing', label: '收场豪言', emoji: '🤝', tip: '留个江湖名号' },
  ];

  var PHRASES = [
    { id: 'p01', group: 'allin', voice: 'yunjian', dur: 3.50, text: '这一把，我全押了，你敢不敢跟' },
    { id: 'p02', group: 'allin', voice: 'yunjian', dur: 3.26, text: '全部推上去，不给自己留退路' },
    { id: 'p03', group: 'allin', voice: 'yunjian', dur: 2.74, text: '梭哈，输赢就在这一手' },
    { id: 'p04', group: 'allin', voice: 'yunjian', dur: 3.19, text: '我押上全部，就看你的胆量' },
    { id: 'p05', group: 'allin', voice: 'yunjian', dur: 2.74, text: '桌上这些，我全要了' },
    { id: 'p06', group: 'allin', voice: 'yunjian', dur: 2.88, text: '别眨眼，这一把见真章' },
    { id: 'p07', group: 'allin', voice: 'yunjian', dur: 2.52, text: '我把身家都摆上桌了' },
    { id: 'p08', group: 'allin', voice: 'yunjian', dur: 3.24, text: '跟，还是不跟，你一句话' },
    { id: 'p09', group: 'allin', voice: 'yunjian', dur: 3.22, text: '这一注下去，没有回头路' },
    { id: 'p10', group: 'allin', voice: 'yunjian', dur: 2.50, text: '全下，痛快一点' },
    { id: 'p11', group: 'taunt', voice: 'xiaoxiao', dur: 2.64, text: '你的手在抖，我看得见' },
    { id: 'p12', group: 'taunt', voice: 'xiaoxiao', dur: 2.83, text: '牌好牌坏，脸上藏不住' },
    { id: 'p13', group: 'taunt', voice: 'xiaoxiao', dur: 1.90, text: '我在等你犯错' },
    { id: 'p14', group: 'taunt', voice: 'xiaoxiao', dur: 2.90, text: '想赢我，你还差几年火候' },
    { id: 'p15', group: 'taunt', voice: 'xiaoxiao', dur: 2.59, text: '你的眼神已经出卖你了' },
    { id: 'p16', group: 'taunt', voice: 'xiaoxiao', dur: 2.50, text: '别装了，你的牌不大' },
    { id: 'p17', group: 'taunt', voice: 'xiaoxiao', dur: 2.76, text: '玩这个，光靠运气不够' },
    { id: 'p18', group: 'taunt', voice: 'xiaoxiao', dur: 1.82, text: '我赌你不敢开' },
    { id: 'p19', group: 'taunt', voice: 'xiaoxiao', dur: 2.90, text: '沉不住气的人，赢不走钱' },
    { id: 'p20', group: 'taunt', voice: 'xiaoxiao', dur: 3.34, text: '桌子就这么大，胆子小的先让开' },
    { id: 'p21', group: 'confident', voice: 'yunxi', dur: 2.62, text: '这一手，我等了很久' },
    { id: 'p22', group: 'confident', voice: 'yunxi', dur: 1.90, text: '天助我也' },
    { id: 'p23', group: 'confident', voice: 'yunxi', dur: 2.04, text: '牌面自己会说话' },
    { id: 'p24', group: 'confident', voice: 'yunxi', dur: 2.16, text: '今天手气在我这边' },
    { id: 'p25', group: 'confident', voice: 'yunxi', dur: 2.59, text: '这把稳了，各位随意' },
    { id: 'p26', group: 'confident', voice: 'yunxi', dur: 2.71, text: '好牌在手，天下我有' },
    { id: 'p27', group: 'confident', voice: 'yunxi', dur: 2.59, text: '让一让，我要收钱了' },
    { id: 'p28', group: 'confident', voice: 'yunxi', dur: 2.57, text: '运气来了，挡都挡不住' },
    { id: 'p29', group: 'confident', voice: 'yunxi', dur: 2.66, text: '这局，我先谢过各位' },
    { id: 'p30', group: 'confident', voice: 'yunxi', dur: 2.64, text: '牌桌之上，没有侥幸' },
    { id: 'p31', group: 'dejected', voice: 'yunyang', dur: 2.71, text: '这牌，是真的没法玩' },
    { id: 'p32', group: 'dejected', voice: 'yunyang', dur: 2.28, text: '我认了，这局你赢' },
    { id: 'p33', group: 'dejected', voice: 'yunyang', dur: 2.02, text: '手气背到家了' },
    { id: 'p34', group: 'dejected', voice: 'yunyang', dur: 2.59, text: '算了，留得青山在' },
    { id: 'p35', group: 'dejected', voice: 'yunyang', dur: 2.62, text: '这一把，就当交学费' },
    { id: 'p36', group: 'dejected', voice: 'yunyang', dur: 2.38, text: '牌不好，心不能乱' },
    { id: 'p37', group: 'dejected', voice: 'yunyang', dur: 2.64, text: '今天先撤，下次再来' },
    { id: 'p38', group: 'dejected', voice: 'yunyang', dur: 2.52, text: '输得起，才玩得起' },
    { id: 'p39', group: 'dejected', voice: 'yunyang', dur: 2.11, text: '我弃了，不勉强' },
    { id: 'p40', group: 'dejected', voice: 'yunyang', dur: 2.26, text: '运气总会转回来的' },
    { id: 'p41', group: 'closing', voice: 'yunjian', dur: 2.28, text: '承让了，各位' },
    { id: 'p42', group: 'closing', voice: 'yunjian', dur: 3.53, text: '钱赚不完，牌也打不完' },
    { id: 'p43', group: 'closing', voice: 'yunjian', dur: 3.67, text: '今天到此为止，见好就收' },
    { id: 'p44', group: 'closing', voice: 'yunjian', dur: 3.79, text: '赢要赢得体面，输要输得干脆' },
    { id: 'p45', group: 'closing', voice: 'yunjian', dur: 3.07, text: '牌桌散了，交情还在' },
    { id: 'p46', group: 'closing', voice: 'yunjian', dur: 3.29, text: '下一局，我还在这儿等你们' },
    { id: 'p47', group: 'closing', voice: 'yunjian', dur: 3.36, text: '风水轮流转，别急着走' },
    { id: 'p48', group: 'closing', voice: 'yunjian', dur: 2.62, text: '这一桌，我记下了' },
    { id: 'p49', group: 'closing', voice: 'yunjian', dur: 2.95, text: '赢家不笑，输家不哭' },
    { id: 'p50', group: 'closing', voice: 'yunjian', dur: 3.19, text: '江湖路远，牌桌再见' },
  ];

  var byId = {};
  for (var i = 0; i < PHRASES.length; i++) byId[PHRASES[i].id] = PHRASES[i];

  function fileOf(id) { return 'voice/phrase/' + id + '.dat'; }

  return {
    GROUPS: GROUPS,
    PHRASES: PHRASES,
    IDS: PHRASES.map(function (p) { return p.id; }),
    get: function (id) { return byId[id] || null; },
    fileOf: fileOf,
  };
});
