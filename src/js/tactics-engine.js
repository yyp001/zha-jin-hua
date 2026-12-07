/* 福星战棋 · 自走棋玩法引擎（纯逻辑，浏览器 / Node 通用）
 *
 * 玩法机制对齐主流自走棋：商店抽卡 / 三合一升星 / 羁绊档位 / 经济利息 / 技能释放 /
 * 装备合成 / 棋盘站位 / 自动战斗 / 血量淘汰 / 排名。
 * 天选之人：商店随机出「天选」卡（2 星 / 额外 +1 羁绊 / 3 倍价，同时只能有一个）；
 * 福气临门：8 名原生 5 费各有专属被动（见 FIVE_BONUS）。
 *
 * 数据对齐「金铲铲之战 · 天选福星（S4 命运之轮）」：58 名棋子、13 种族 + 13 职业、
 * 官方费用与羁绊组合、官方野怪顺序（2-7 石甲虫 / 3-7 暗影狼 / 4-7 锋喙鸟 / 5-7 炼狱亚龙 …）。
 * 数值、技能强度与美术为本作自建：不搬运任何官方立绘/模型/界面素材，英雄名与羁绊名属于
 * Riot / 腾讯的既有 IP，仅适合个人练手与非商业用途，商用前必须自行取得授权。
 *
 * 单人对战 7 个 AI（不做 8 真人实时联机）。
 * 用法：浏览器 window.TacticsEngine / Node require()
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TacticsEngine = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ==================== 1. 羁绊（26 系 · 对齐「金铲铲之战 · 天选福星」） ====================
  // 13 种族 + 13 职业，名称、档位与官方一致；数值是本作的落地实现。
  // official = 官方效果原文（用于图鉴展示）；note = 本作的简化说明（有简化才写）。
  const TRAITS = {
    // ---------------- 种族 13 ----------------
    sanguo:      { name: '三国猛将', icon: '🀄', tiers: [3, 6, 9], eff: { hp: [0.12, 0.25, 0.45], sp: [0.12, 0.25, 0.45] },
                   official: '三国猛将拥有额外生命值与法术强度，并且每赢下一场战斗提升 10%，最多叠加 5 次',
                   stack: { per: 0.10, max: 5 },
                   note: '每赢下一场对抗玩家的战斗 +10%（最多 5 层），与档位加成叠乘' },
    xinghong:    { name: '腥红之月', icon: '🌑', tiers: [3, 6, 9], eff: {},
                   official: '队伍损失 50% 生命值后，召唤暴君加里奥砸向敌人最密集处；档位越高加里奥越强',
                   galio: { hp: [1200, 2000, 3200], atk: [90, 130, 190], armor: 60, stun: 12, aoe: 0.15 },
                   note: '队伍血量掉到 50% 时真实召唤加里奥：砸地造成范围伤害并击飞' },
    yeyou:       { name: '灵魂莲华夜幽', icon: '🌙', tiers: [2, 4, 6], eff: { sp: [0.20, 0.40, 0.70] },
                   official: '提升全队法术强度，夜幽英雄自身额外获得更多法强' },
    mingzhou:    { name: '灵魂莲华明昼', icon: '🌸', tiers: [2, 4, 6], eff: { as: [0.15, 0.28, 0.45] },
                   official: '明昼英雄释放技能时，会按消耗法力值为全队提供攻速',
                   note: '明昼英雄每放一次技能，按消耗法力给全队加攻速（每人最多叠 40%）' },
    yueshen:     { name: '月神', icon: '🌕', tiers: [3], eff: { hp: [0.25], crit: [0.10], sp: [0.20] },
                   official: '战斗中，星级最低的月神英雄提升 1 星',
                   note: '星级最低的月神英雄按 +1 星结算' },
    senlin:      { name: '永恒之森', icon: '🌳', tiers: [3, 6, 9], eff: { armor: [0.20, 0.35, 0.55], atk: [0.06, 0.12, 0.20] },
                   official: '每过 2 秒，永恒之森英雄获得护甲、魔抗、攻击力与法强，最多叠加 5 层',
                   stack: { every: 20, max: 5, ratio: 0.20 },
                   note: '每 2 秒叠一层（双抗 / 攻击 / 法强），最多 5 层' },
    tianshen:    { name: '天神', icon: '⚡', tiers: [2, 4, 6, 8], eff: { dr: [0.10, 0.18, 0.26, 0.35], sp: [0.05, 0.10, 0.15, 0.22] },
                   official: '攻击 6 次或生命值低于 50% 后飞升，获得伤害减免并造成额外真实伤害',
                   ascend: { dr: [0.15, 0.20, 0.25, 0.30], tru: [0.15, 0.20, 0.25, 0.30], hits: 6 },
                   note: '攻击满 6 次或血量跌破 50% 即飞升：追加减伤并造成额外真实伤害' },
    yujianxian:  { name: '玉剑仙', icon: '🗡️', tiers: [2, 4, 6], eff: { mana: [15, 30, 50] },
                   official: '玉剑仙获得额外的法力值生成',
                   manaGain: [0.25, 0.45, 0.75],
                   note: '开局携带法力，并且普攻回蓝更快（+25% / +45% / +75%）' },
    fuxing:      { name: '福星', icon: '🧧', tiers: [3, 6], eff: { fortune: [1, 2] },
                   official: '赢下一场对抗玩家的战斗后获得战利品法球；越久没拿到法球，掉落越丰厚（6 福星每次胜利额外掉落稀有法球）' },
    ninja:       { name: '忍者', icon: '🥷', tiers: [1, 4], eff: { atk: [0.25, 0.55], sp: [0.25, 0.55] },
                   official: '忍者获得额外攻击力与法术强度' },
    bawang:      { name: '霸王', icon: '👑', tiers: [1], eff: { hp: [0.20], dr: [0.08] },
                   official: '专属羁绊：瑟提做完俯卧撑后造成真实伤害' },
    xiaoxiong:   { name: '枭雄', icon: '🏜️', tiers: [1], eff: { atk: [0.12], sp: [0.25] },
                   official: '专属羁绊：阿兹尔可提前部署沙兵' },
    tiansha:     { name: '天煞', icon: '😈', tiers: [1], eff: { atk: [0.18], crit: [0.15] },
                   official: '专属羁绊：凯隐可在暗影刺客与暗影杀手形态间切换' },
    // ---------------- 职业 13 ----------------
    cike:        { name: '刺客', icon: '🔪', tiers: [2, 4, 6], eff: { crit: [0.15, 0.30, 0.50], critdmg: [0.20, 0.40, 0.70] },
                   official: '开局跳到敌方后排；刺客的技能可以暴击，并获得额外暴击率与暴击伤害',
                   note: '开局真实跳向敌方后排空格，并保留暴击率 / 暴击伤害' },
    doushi:      { name: '斗士', icon: '💪', tiers: [2, 4, 6, 8], eff: { hp: [0.15, 0.30, 0.50, 0.80] },
                   official: '斗士获得额外生命值（8 斗士 +1800 生命）' },
    juedou:      { name: '决斗大师', icon: '🌀', tiers: [2, 4, 6, 8], eff: { as: [0.15, 0.30, 0.50, 0.80] },
                   official: '决斗大师移动更快，攻击会叠加攻速，最多 8 层',
                   stack: { per: [0.05, 0.08, 0.12, 0.18], max: 8 },
                   note: '每次攻击叠一层攻速，最多 8 层（档位越高每层越多）' },
    lieren:      { name: '猎人', icon: '🏹', tiers: [2, 3, 4, 5], eff: { atk: [0.10, 0.18, 0.28, 0.42] },
                   official: '每隔数秒，所有猎人集火生命值百分比最低的敌人并造成额外伤害',
                   special: 'hunter' },
    mishu:       { name: '秘术师', icon: '🔮', tiers: [2, 3, 4], eff: { dr: [0.08, 0.13, 0.20] },
                   official: '所有友军获得魔抗',
                   note: '本作无魔抗属性，折算为全队减伤' },
    mofashi:     { name: '魔法师', icon: '✨', tiers: [3, 6, 9], eff: { sp: [0.10, 0.20, 0.35] },
                   official: '魔法师可以双重施法，并拥有修正过的法术强度',
                   special: 'doubleCast' },
    shendun:     { name: '神盾使', icon: '🛡️', tiers: [2, 4, 6], eff: { shield: [0.12, 0.20, 0.32] },
                   official: '战斗开始时为自己与周围友军提供护盾，作用于神盾使自身时效果提升 50%',
                   special: 'startShield' },
    shenshe:     { name: '神射手', icon: '🎯', tiers: [2, 4, 6], eff: { atk: [0.10, 0.20, 0.35] },
                   official: '神射手的攻击与技能会弹射到额外目标，弹射伤害降低',
                   special: 'ricochet' },
    zhongzhuang: { name: '重装战士', icon: '🧱', tiers: [2, 4, 6], eff: { armor: [0.25, 0.55, 0.95] },
                   official: '重装战士获得额外护甲' },
    zongshi:     { name: '宗师', icon: '🧘', tiers: [2, 3, 4], eff: { as: [0.10, 0.18, 0.28], enemyAs: [0.15, 0.25, 0.40] },
                   official: '战斗开始时，宗师会降低所有敌人的攻击速度' },
    yaoguang:    { name: '耀光使', icon: '☀️', tiers: [2, 4], eff: { sp: [0.15, 0.30] },
                   official: '耀光使的技能会降低命中敌人的攻击力',
                   atkDown: [0.20, 0.35],
                   note: '技能命中后降低目标攻击力（20% / 35%，持续本场）' },
    yeying:      { name: '夜影', icon: '🌘', tiers: [2, 3, 4], eff: { crit: [0.10, 0.20, 0.35] },
                   official: '每 3 次攻击，夜影会进入潜行并造成额外魔法伤害',
                   shadow: { every: 3, ticks: 12, dmg: [0.20, 0.30, 0.45] },
                   note: '每 3 次攻击潜行 1.2 秒（不可被选中）并追加魔法伤害' },
    langren:     { name: '浪人', icon: '🌊', tiers: [1, 2], eff: { shield: [0.50, 0.90] },
                   official: '战斗开始时，若浪人周围没有友军，则获得相当于最大生命值的护盾（2 浪人额外获得吸血）',
                   special: 'startShield' },
  };

  // 技能工厂：type = aoe 全体 / single 单体 / heal 治疗 / shield 护盾 / buff 增益 / stun 眩晕
  const S = (name, type, power, mana, desc) => ({ name, type, power, mana, desc });

  // ==================== 2. 棋子池（58 名 · 对齐「天选福星」费用与羁绊） ====================
  // 一条数据 = [key, 名字, 费用, 羁绊, 定位, 技能名, 技能类型, 攻击距离]
  // 数值按 费用 × 定位 派生（自走棋的通用做法：同费同定位身板接近，靠技能与羁绊拉开差距）。
  const COST_BASE = [
    null,
    { hp: 640, atk: 52, armor: 24 },
    { hp: 790, atk: 64, armor: 30 },
    { hp: 960, atk: 80, armor: 36 },
    { hp: 1180, atk: 104, armor: 44 },
    { hp: 1450, atk: 132, armor: 52 },
  ];
  const ROLE_BASE = {
    tank:    { hp: 1.32, atk: 0.80, armor: 1.40, crit: 0.05 },
    bruiser: { hp: 1.14, atk: 0.96, armor: 1.10, crit: 0.05 },
    dps:     { hp: 0.90, atk: 1.12, armor: 0.95, crit: 0.10 },
    mage:    { hp: 0.80, atk: 0.92, armor: 0.85, crit: 0.05 },
    assn:    { hp: 0.78, atk: 1.20, armor: 0.85, crit: 0.15 },
    support: { hp: 0.88, atk: 0.86, armor: 0.92, crit: 0.05 },
    ranged:  { hp: 0.82, atk: 1.06, armor: 0.88, crit: 0.10 },
  };
  const SKILL_MANA = { aoe: 75, single: 55, heal: 65, shield: 65, buff: 75, stun: 80 };
  function skillPower(type, cost) {
    if (type === 'single') return +(1.55 + 0.30 * cost).toFixed(2);
    if (type === 'aoe') return +(0.75 + 0.16 * cost).toFixed(2);
    if (type === 'heal') return +(0.18 + 0.055 * cost).toFixed(3);
    if (type === 'shield') return +(0.24 + 0.05 * cost).toFixed(3);
    if (type === 'buff') return +(0.07 + 0.03 * cost).toFixed(3);
    return +(1.4 + 0.30 * cost).toFixed(1);   // stun：秒数
  }
  function skillDesc(type, power) {
    if (type === 'single') return `对目标造成 ${Math.round(power * 100)}% 伤害`;
    if (type === 'aoe') return `横扫全体，造成 ${Math.round(power * 100)}% 伤害`;
    if (type === 'heal') return `治疗生命值最低的友军 ${Math.round(power * 100)}% 最大生命`;
    if (type === 'shield') return `获得 ${Math.round(power * 100)}% 最大生命护盾`;
    if (type === 'buff') return `全队攻击力 +${Math.round(power * 100)}%（本场持续）`;
    return `击晕目标 ${power} 秒并造成伤害`;
  }

  const UNIT_SPEC = [
    // ---- 1 费（13）----
    ['tamu', '塔姆', 1, ['fuxing', 'doushi'], 'tank', '厚实表皮', 'shield', 1],
    ['dianna', '黛安娜', 1, ['yueshen', 'cike'], 'assn', '苍白之瀑', 'shield', 1],
    ['yilisi', '伊莉丝', 1, ['xinghong', 'shendun'], 'bruiser', '蜘蛛形态', 'single', 1],
    ['feiaona', '菲奥娜', 1, ['yujianxian', 'juedou'], 'assn', '劳伦特心眼刀', 'single', 1],
    ['gailun', '盖伦', 1, ['sanguo', 'zhongzhuang'], 'tank', '审判', 'aoe', 1],
    ['lisangzhuo', '丽桑卓', 1, ['yueshen', 'yaoguang'], 'mage', '冰霜之墓', 'aoe', 3],
    ['maokai', '茂凯', 1, ['senlin', 'doushi'], 'tank', '扭曲突刺', 'stun', 1],
    ['namei', '娜美', 1, ['yujianxian', 'mofashi'], 'mage', '碧波之牢', 'stun', 3],
    ['naideli', '奈德丽', 1, ['sanguo', 'shenshe'], 'ranged', '标枪投掷', 'single', 3],
    ['cuisite', '崔斯特', 1, ['xinghong', 'mofashi'], 'mage', '选牌', 'single', 3],
    ['weien', '薇恩', 1, ['yeyou', 'shenshe'], 'ranged', '圣银弩箭', 'single', 3],
    ['sunwukong', '孙悟空', 1, ['tianshen', 'zhongzhuang'], 'bruiser', '粉碎打击', 'stun', 1],
    ['yasuo', '亚索', 1, ['langren', 'juedou'], 'dps', '踏前斩', 'single', 1],
    // ---- 2 费（13）----
    ['anni', '安妮', 2, ['fuxing', 'mofashi'], 'mage', '爆裂护盾', 'aoe', 2],
    ['efeilius', '厄斐琉斯', 2, ['yueshen', 'lieren'], 'ranged', '暗夜武器', 'buff', 3],
    ['hekalimu', '赫卡里姆', 2, ['senlin', 'zhongzhuang'], 'tank', '灵魂震荡', 'aoe', 1],
    ['jiana', '迦娜', 2, ['yujianxian', 'mishu'], 'support', '复苏季风', 'shield', 3],
    ['jiawensishi', '嘉文四世', 2, ['sanguo', 'shendun'], 'bruiser', '巨龙撞击', 'stun', 1],
    ['jiaakesi', '贾克斯', 2, ['tianshen', 'juedou'], 'dps', '反击风暴', 'shield', 1],
    ['lulu', '璐璐', 2, ['senlin', 'mofashi'], 'support', '狂野生长', 'heal', 3],
    ['paike', '派克', 2, ['xinghong', 'cike'], 'assn', '魅影浪洄', 'stun', 1],
    ['sailasi', '塞拉斯', 2, ['yueshen', 'doushi'], 'bruiser', '其人之道', 'single', 1],
    ['timo', '提莫', 2, ['mingzhou', 'shenshe'], 'ranged', '致盲吹箭', 'single', 3],
    ['chuishi', '锤石', 2, ['yeyou', 'zhongzhuang'], 'tank', '魂引之灯', 'shield', 1],
    ['wei', '蔚', 2, ['sanguo', 'doushi'], 'bruiser', '透体之劲', 'single', 1],
    ['jie', '劫', 2, ['ninja', 'yeying'], 'assn', '影奥义·鬼斩', 'single', 1],
    // ---- 3 费（13）----
    ['akali', '阿卡丽', 3, ['ninja', 'cike'], 'assn', '五点射击', 'single', 1],
    ['yifulin', '伊芙琳', 3, ['xinghong', 'yeying'], 'assn', '最后一吻', 'single', 1],
    ['airuiliya', '艾瑞莉娅', 3, ['yujianxian', 'tianshen', 'zongshi'], 'dps', '利刃冲击', 'single', 1],
    ['jinx', '金克丝', 3, ['fuxing', 'shenshe'], 'ranged', '究极爆弹', 'aoe', 3],
    ['kalishita', '卡莉斯塔', 3, ['xinghong', 'juedou'], 'ranged', '撕裂', 'single', 3],
    ['katelinnuo', '卡特琳娜', 3, ['sanguo', 'fuxing', 'cike'], 'assn', '死亡莲华', 'aoe', 1],
    ['kainan', '凯南', 3, ['ninja', 'shendun'], 'mage', '万雷天牢引', 'aoe', 2],
    ['qianjue', '千珏', 3, ['mingzhou', 'lieren'], 'ranged', '狼灵狂热', 'single', 3],
    ['lakesi', '拉克丝', 3, ['tianshen', 'yaoguang'], 'mage', '终极闪光', 'aoe', 3],
    ['nunu', '努努', 3, ['senlin', 'doushi'], 'tank', '吞噬', 'single', 1],
    ['weijia', '维迦', 3, ['senlin', 'mofashi'], 'mage', '能量爆裂', 'single', 3],
    ['zhaoxin', '赵信', 3, ['sanguo', 'juedou'], 'dps', '新月护卫', 'shield', 1],
    ['youmi', '悠米', 3, ['mingzhou', 'mishu'], 'support', '旺盛精力', 'heal', 3],
    // ---- 4 费（11）----
    ['yatuokexi', '亚托克斯', 4, ['xinghong', 'zhongzhuang'], 'tank', '暗裔利刃', 'stun', 1],
    ['ahu', '阿狸', 4, ['mingzhou', 'mofashi'], 'mage', '妖异狐火', 'aoe', 3],
    ['aishi', '艾希', 4, ['senlin', 'lieren'], 'ranged', '魔法水晶箭', 'single', 3],
    ['kaxiao', '卡西奥佩娅', 4, ['yeyou', 'mishu'], 'mage', '石化凝视', 'aoe', 3],
    ['jin', '烬', 4, ['xinghong', 'shenshe'], 'ranged', '完美谢幕', 'single', 3],
    ['moganna', '莫甘娜', 4, ['yujianxian', 'yaoguang'], 'mage', '灵魂镣铐', 'aoe', 3],
    ['ruiwen', '锐雯', 4, ['yeyou', 'shendun'], 'dps', '折翼之舞', 'shield', 1],
    ['sezhuangni', '瑟庄妮', 4, ['fuxing', 'zhongzhuang'], 'tank', '极寒之刃', 'stun', 1],
    ['shen', '慎', 4, ['ninja', 'zongshi', 'mishu'], 'tank', '奥义·影缚', 'shield', 1],
    ['tailong', '泰隆', 4, ['yujianxian', 'cike'], 'assn', '斩草除根', 'single', 1],
    ['wolike', '沃里克', 4, ['tianshen', 'doushi', 'lieren'], 'bruiser', '无尽束缚', 'single', 1],
    // ---- 5 费（8）----
    ['azier', '阿兹尔', 5, ['sanguo', 'shendun', 'xiaoxiong'], 'mage', '沙兵现身', 'aoe', 3],
    ['yizeruier', '伊泽瑞尔', 5, ['senlin', 'yaoguang'], 'ranged', '精准弹幕', 'aoe', 3],
    ['kaiyin', '凯隐', 5, ['tiansha', 'yeying'], 'assn', '暗影侵掠', 'single', 1],
    ['liqing', '李青', 5, ['tianshen', 'juedou'], 'dps', '猛龙摆尾', 'stun', 1],
    ['liliya', '莉莉娅', 5, ['yeyou', 'mofashi'], 'mage', '梦满枝', 'aoe', 3],
    ['seti', '瑟提', 5, ['bawang', 'doushi'], 'tank', '叹为观止', 'aoe', 1],
    ['yongen', '永恩', 5, ['langren', 'zongshi'], 'dps', '封尘绝念斩', 'single', 1],
    ['jilan', '基兰', 5, ['xinghong', 'mishu'], 'support', '时光倒流', 'heal', 3],
  ];

  const UNITS = {};
  UNIT_SPEC.forEach((row) => {
    const key = row[0], name = row[1], cost = row[2], traits = row[3];
    const role = row[4], skName = row[5], skType = row[6], range = row[7] || 1;
    const base = COST_BASE[cost] || COST_BASE[1];
    const rb = ROLE_BASE[role] || ROLE_BASE.bruiser;
    const power = skillPower(skType, cost);
    UNITS[key] = {
      name: name, role: role, cost: cost, traits: traits.slice(), range: range,
      hp: Math.round(base.hp * rb.hp),
      atk: Math.round(base.atk * rb.atk),
      armor: Math.round(base.armor * rb.armor),
      crit: rb.crit,
      skill: S(skName, skType, power, Math.max(40, (SKILL_MANA[skType] || 70) - cost * 2), skillDesc(skType, power)),
    };
  });

  // ==================== 2.5 福气临门（5 费专属强化） ====================
  // 恭喜发财模式里，原生 5 费棋子各自带一个专属被动。名称取本作自己的叫法，
  // 效果按本作的简化战斗模型重新设计（不搬运官方逐条数值）。
  const FIVE_BONUS = {
    azier:     { name: '沙兵列阵', desc: '每次施法后，全队攻速 +8%（每名友军最多叠 4 层）' },
    yizeruier: { name: '弹幕回响', desc: '每次施法后，全队回复 25 法力' },
    kaiyin:    { name: '暗影收割', desc: '每击杀一个敌人，攻击力 +20%（最多 5 层）' },
    liqing:    { name: '神龙之怒', desc: '技能命中时把目标踢回其最后一排，并追加 40% 攻击的真实伤害' },
    liliya:    { name: '沉眠之梦', desc: '技能命中使所有目标沉睡 1.5 秒' },
    seti:      { name: '霸王之躯', desc: '生命首次低于 50% 时，获得 35% 最大生命护盾并 +25% 攻击' },
    yongen:    { name: '绝念追击', desc: '击杀敌人后立刻再施放一次技能（每场最多 2 次）' },
    jilan:     { name: '时间馈赠', desc: '每场第一次有友军阵亡时，以 40% 生命将其复活' },
  };

  // ==================== 3. 装备（8 基础 + 金铲铲，对齐「天选福星」） ====================
  // 基础装属性对齐官方天选福星/S4：暴风大剑 +攻击、反曲之弓 +攻速、无用大棒 +法强、
  // 女神之泪 +法力、巨人腰带 +生命、负极斗篷 +魔抗（本作无魔抗，折算为减伤 dr）、
  // 拳套 +暴击、锁子甲 +护甲、金铲铲（转职用）。
  const ITEMS = {
    sword: { name: '暴风大剑', icon: '🗡', stat: { atk: 15 } },
    bow:   { name: '反曲之弓', icon: '🏹', stat: { as: 0.15 } },
    rod:   { name: '无用大棒', icon: '🪄', stat: { sp: 0.15 } },
    tear:  { name: '女神之泪', icon: '💧', stat: { mana: 15 } },
    belt:  { name: '巨人腰带', icon: '🎽', stat: { hp: 200 } },
    cloak: { name: '负极斗篷', icon: '🧥', stat: { dr: 0.08 } },
    glove: { name: '拳套',     icon: '🧤', stat: { crit: 0.20 } },
    vest:  { name: '锁子甲',   icon: '🛡', stat: { armor: 20 } },
    spatula: { name: '金铲铲', icon: '🥄', stat: {} },
  };
  // 36 件成品装名称与合成公式对齐官方「天选福星」合成表；属性按本作战斗模型近似落地。
  // 本作战斗只有 atk/hp/armor/crit/sp/mana/as/dr 及吸血/技能暴击，官方特效据此折算。
  // key 按字母序：belt < bow < cloak < glove < rod < spatula < sword < tear < vest
  const CRAFT = {
    // ---- 暴风大剑系 ----
    'sword+sword': { name: '锐利之刃',     icon: '⚔️', stat: { atk: 30 } },
    'bow+sword':   { name: '巨人捕手',     icon: '🎯', stat: { atk: 20, as: 0.10 } },
    'rod+sword':   { name: '海克斯科技枪刃', icon: '🔫', stat: { atk: 15, sp: 0.15, drain: 0.25 } },
    'sword+tear':  { name: '朔极之矛',     icon: '🔱', stat: { atk: 15, mana: 20 } },
    'sword+vest':  { name: '夜之锋刃',     icon: '🌙', stat: { atk: 15, armor: 20 } },
    'cloak+sword': { name: '汲取剑',       icon: '🩸', stat: { atk: 15, dr: 0.12, drain: 0.20 } },
    'belt+sword':  { name: '基克的先驱',   icon: '📯', stat: { atk: 15, hp: 200 } },
    'glove+sword': { name: '无尽之刃',     icon: '🗡️', stat: { atk: 15, crit: 0.25, critdmg: 0.40 } },
    // ---- 反曲之弓系 ----
    'bow+bow':     { name: '疾射火炮',     icon: '🏹', stat: { as: 0.30 } },
    'bow+rod':     { name: '鬼索的狂暴之刃', icon: '🌀', stat: { as: 0.15, sp: 0.15 } },
    'bow+tear':    { name: '斯塔缇克电刃', icon: '⚡', stat: { as: 0.15, mana: 15 } },
    'bow+vest':    { name: '泰坦的坚决',   icon: '🛡', stat: { as: 0.15, armor: 20, hp: 100 } },
    'bow+cloak':   { name: '卢安娜的飓风', icon: '🌪', stat: { as: 0.15, dr: 0.08 } },
    'belt+bow':    { name: '兹若特传送门', icon: '🌀', stat: { as: 0.15, hp: 200 } },
    'bow+glove':   { name: '最后的轻语',   icon: '🎯', stat: { as: 0.15, crit: 0.20 } },
    // ---- 无用大棒系 ----
    'rod+rod':     { name: '班克斯的魔法帽', icon: '🎩', stat: { sp: 0.40 } },
    'rod+tear':    { name: '大天使之杖',   icon: '👼', stat: { sp: 0.15, mana: 20 } },
    'rod+vest':    { name: '钢铁烈阳之匣', icon: '☀️', stat: { sp: 0.15, armor: 20 } },
    'cloak+rod':   { name: '离子火花',     icon: '🔥', stat: { sp: 0.15, dr: 0.08 } },
    'belt+rod':    { name: '莫雷洛秘典',   icon: '📕', stat: { sp: 0.15, hp: 200 } },
    'glove+rod':   { name: '珠光护手',     icon: '🌸', stat: { sp: 0.15, crit: 0.20, skillCrit: 1 } },
    // ---- 女神之泪系 ----
    'tear+tear':   { name: '蓝霸符',       icon: '💠', stat: { mana: 30 } },
    'tear+vest':   { name: '圣盾使的誓约', icon: '🔷', stat: { mana: 15, armor: 20 } },
    'cloak+tear':  { name: '能量圣杯',     icon: '🏆', stat: { mana: 15, dr: 0.08 } },
    'belt+tear':   { name: '救赎',         icon: '✚', stat: { mana: 15, hp: 200 } },
    'glove+tear':  { name: '正义之手',     icon: '🤲', stat: { mana: 15, crit: 0.15, drain: 0.15 } },
    // ---- 锁子甲系 ----
    'vest+vest':   { name: '棘刺背心',     icon: '🌵', stat: { armor: 40 } },
    'cloak+vest':  { name: '石像鬼石板甲', icon: '🗿', stat: { armor: 20, dr: 0.10 } },
    'belt+vest':   { name: '日炎斗篷',     icon: '🔥', stat: { armor: 20, hp: 200 } },
    'glove+vest':  { name: '静止法衣',     icon: '📜', stat: { armor: 20, crit: 0.15 } },
    // ---- 负极斗篷系 ----
    'cloak+cloak': { name: '巨龙之爪',     icon: '🐉', stat: { dr: 0.20 } },
    'belt+cloak':  { name: '灵风',         icon: '🌬', stat: { dr: 0.08, hp: 200 } },
    'cloak+glove': { name: '水银',         icon: '💧', stat: { dr: 0.08, crit: 0.15 } },
    // ---- 巨人腰带系 ----
    'belt+belt':   { name: '狂徒铠甲',     icon: '💪', stat: { hp: 400 } },
    'belt+glove':  { name: '破防者',       icon: '✊', stat: { hp: 200, crit: 0.15 } },
    // ---- 拳套系 ----
    'glove+glove': { name: '秘法手套',     icon: '🧤', stat: { crit: 0.30 } },
    // ---- 金铲铲转职纹章：对齐官方天选福星 8 大转职（福星纹章保留为福星模式核心）----
    'spatula+sword':  { name: '天神纹章',       icon: '⚡', trait: 'tianshen', stat: {} },
    'bow+spatula':    { name: '决斗大师纹章',   icon: '🌀', trait: 'juedou',    stat: {} },
    'rod+spatula':    { name: '魔法师纹章',     icon: '✨', trait: 'mofashi',   stat: {} },
    'cloak+spatula':  { name: '永恒之森纹章',   icon: '🌳', trait: 'senlin',    stat: {} },
    'belt+spatula':   { name: '三国猛将纹章',   icon: '🀄', trait: 'sanguo',    stat: {} },
    'glove+spatula':  { name: '刺客纹章',       icon: '🔪', trait: 'cike',      stat: {} },
    'spatula+tear':   { name: '福星纹章',       icon: '🧧', trait: 'fuxing',    stat: {} },
    'spatula+vest':   { name: '重装战士纹章',   icon: '🧱', trait: 'zhongzhuang', stat: {} },
    // 铲子 + 铲子：官方「金铲铲冠冕」，+1 上阵人口
    'spatula+spatula':{ name: '金铲铲冠冕',     icon: '👑', pop: 1, stat: {} },
  };


  // ==================== 4. 强化符文（3 选 1） ====================
  // 名称、分级与效果对齐「金铲铲之战 · 天选福星 / 恭喜发财」的强化符文。
  // tier：1=普通(银) 2=稀有(金) 3=传说(棱彩)，eff 为本项目可消费的属性实现。
  //   eff 字段说明（在 statsOf / 回合结算 / 商店 / 收入中消费）：
  //   atk/hp/armor/sp/as/crit/dr  战斗属性；gold 每回合额外金币；interest 利息上限+
  //   luck 高费概率；items 立即装备数；xp 立即经验；xpRound 每回合经验
  //   xpWin/xpLose 胜/负额外经验；interestNoCap 利息无上限；gold50 50金时每回合+3金
  //   rerollRefund 刷新返金币（棱彩门票）；itemRound 每回合装备（珍藏财宝）
  //   revive 一次复活护盾（最后储备/小巨人思路）；hpIf50 50血回复（金治百病）
  const AUGMENTS = {
    // ---- 普通（银）----
    lianggunli:   { name: '利滚利', icon: '💰', tier: 1, desc: '你可以吃到 7 金币的利息', eff: { interest: 2 } },
    shangyejijin: { name: '商业基金', icon: '🏦', tier: 1, desc: '立刻获得 10 金币', eff: { goldNow: 10 } },
    xinxueren:    { name: '新人入队', icon: '🤝', tier: 1, desc: '立刻获得 2 件随机基础装备', eff: { items: 2 } },
    hongsheng:    { name: '星界赐福', icon: '✨', tier: 1, desc: '全队获得 20% 全能吸血', eff: { drain: 0.20 } },
    yingyongzhanshi:{ name: '英勇战士', icon: '⚔️', tier: 1, desc: '全队攻击力 +18%', eff: { atk: 0.18 } },
    jianrenbufa:  { name: '坚韧不拔', icon: '🛡️', tier: 1, desc: '全队生命 +20%', eff: { hp: 0.20 } },
    kuaishou:     { name: '快手', icon: '⚡', tier: 1, desc: '全队攻速 +18%', eff: { as: 0.18 } },
    // ---- 稀有（金）----
    naixinxx:     { name: '耐心学习', icon: '📚', tier: 2, desc: '与玩家战斗后：胜利 +2 经验，失败 +3 经验', eff: { xpWin: 2, xpLose: 3 } },
    fenluantounao:{ name: '纷乱头脑', icon: '🧠', tier: 2, desc: '每回合开始获得 3 点经验', eff: { xpRound: 3 } },
    zhuguanglianhua:{ name: '珠光莲花', icon: '🌸', tier: 2, desc: '全队获得 25% 暴击几率与技能可暴击', eff: { crit: 0.25, skillCrit: 1 } },
    wanjianqifa:  { name: '万物皆可', icon: '🌈', tier: 2, desc: '全队技能强度 +30%', eff: { sp: 0.30 } },
    jingzhun:     { name: '精准打击', icon: '🎯', tier: 2, desc: '全队暴击率 +20%', eff: { crit: 0.20 } },
    zuizhongchubei:{ name: '最后储备', icon: '🛡️', tier: 2, desc: '全队受到伤害 -12%', eff: { dr: 0.12 } },
    dengding:     { name: '登上顶峰', icon: '🏔️', tier: 2, desc: '立刻获得 16 点经验', eff: { xp: 16 } },
    // ---- 传说（棱彩）----
    duichongjijin:{ name: '对冲基金', icon: '🏛️', tier: 3, desc: '你的利息没有上限，提供 30 金币', eff: { interestNoCap: 1, goldNow: 30 } },
    shengjiluo:   { name: '升级咯!', icon: '⬆️', tier: 3, desc: '立刻获得 20 点经验，每回合额外 +2 经验', eff: { xp: 20, xpRound: 2 } },
    qianjinzhilu: { name: '前进之路', icon: '🛤️', tier: 3, desc: '立刻获得 28 金币', eff: { goldNow: 28 } },
    lingcaimenpiao:{ name: '棱彩门票', icon: '🎟️', tier: 3, desc: '每次刷新商店有 45% 几率返还花费', eff: { rerollRefund: 0.45 } },
    zhencangcaibao:{ name: '珍藏财宝', icon: '💎', tier: 3, desc: '立刻获得 1 件装备，之后每回合再得 1 件', eff: { items: 1, itemRound: 1 } },
    jinbaibai:    { name: '金治百病', icon: '💊', tier: 3, desc: '每回合若你有至少 50 金，回复 3 生命并获得 3 金币', eff: { gold50: 3, hpIf50: 3 } },
    bingjingkongtou:{ name: '二进制空投', icon: '📦', tier: 3, desc: '立刻获得 3 件随机装备', eff: { items: 3 } },
    xiaojuren:    { name: '小巨人', icon: '🧸', tier: 3, desc: '全队生命 +30%，受到的伤害 -8%', eff: { hp: 0.30, dr: 0.08 } },
  };

  // ==================== 恭喜发财层（数据） ====================
  // 对齐「恭喜发财」的核心爽点，名称与美术全部原创（年味神器）：
  //   ① 开局全员送同品阶 4/5 费  ② 四费开局附赠一件神器
  //   ③ 胖胖龙宝库（定期法球：金币 + 装备）  ④ 首次跌破 50 血送保底大球
  const LOOT_ROUNDS = [1, 4, 7, 10, 13, 16, 19, 22, 25, 28];
  const ARTIFACTS = {
    tongqian:  { name: '镇店铜钱', icon: '🪙', stat: { hp: 300, armor: 25 } },
    hongsheng: { name: '开运红绳', icon: '🧧', stat: { sp: 0.50, mana: 20 } },
    baozhu:    { name: '爆竹筒',   icon: '🧨', stat: { atk: 40, crit: 0.15 } },
    denglong:  { name: '走马灯',   icon: '🏮', stat: { hp: 260, sp: 0.35 } },
    nianhua:   { name: '门神年画', icon: '🖼', stat: { armor: 40, hp: 220 } },
    tongluo:   { name: '开道铜锣', icon: '🥁', stat: { as: 0.25, atk: 20 } },
    suanpan:   { name: '老算盘',   icon: '🧮', stat: { sp: 0.30, mana: 30 } },
    huxie:     { name: '虎头鞋',   icon: '👟', stat: { as: 0.20, crit: 0.12 } },
    yasui:     { name: '压岁钱',   icon: '💰', stat: { atk: 30, crit: 0.20 } },
    yuanbao:   { name: '金元宝',   icon: '🥇', stat: { hp: 380, atk: 25 } },
  };
  // 四费开局按定位配神器（近战给身板、法系给强度、刺客给暴击）
  const ARTIFACT_FOR = {
    yatuokexi: 'tongqian', sezhuangni: 'nianhua', shen: 'nianhua', ruiwen: 'huxie',
    ahu: 'hongsheng', kaxiao: 'suanpan', moganna: 'hongsheng', liliya: 'suanpan',
    aishi: 'baozhu', jin: 'baozhu', tailong: 'huxie', wolike: 'tongqian',
  };

  // ==================== 野怪（PvE 回合） ====================
  // 对齐「金铲铲 · 福星」的野怪顺序：
  //   1 阶段 近战小兵 / 远程小兵 / 炮车兵 → 2-7 石甲虫 → 3-7 暗影狼 → 4-7 锋喙鸟
  //   → 5-7 炼狱亚龙 → 6-7 峡谷先锋 → 7-7 远古巨龙
  // 数值按「前期送装备、后期压血线」设计，前 3 回合必须打得过。
  const MONSTERS = {
    m_jinzhan:  { name: '近战小兵', icon: '🗡', role: 'bruiser', range: 1, hp: 430,  atk: 20,  armor: 5,  crit: 0.05, skill: S('挥砍', 'single', 1.3, 90, '冲撞目标') },
    m_yuancheng:{ name: '远程小兵', icon: '🏹', role: 'ranged',  range: 3, hp: 380,  atk: 24,  armor: 4,  crit: 0.05, skill: S('点射', 'single', 1.4, 80, '远距离点射') },
    m_paoche:   { name: '炮车兵',   icon: '💣', role: 'ranged',  range: 3, hp: 560,  atk: 27,  armor: 6,  crit: 0.05, skill: S('攻城炮', 'aoe', 0.8, 85, '横扫全体') },
    m_shijiachong:{ name: '石甲虫', icon: '🪲', role: 'tank',    range: 1, hp: 1100, atk: 46,  armor: 18, crit: 0.05, skill: S('甲壳冲撞', 'single', 1.5, 85, '冲撞目标') },
    m_anyelang: { name: '暗影狼',   icon: '🐺', role: 'assn',    range: 1, hp: 1800, atk: 68,  armor: 24, crit: 0.10, skill: S('撕咬', 'single', 1.7, 80, '撕咬目标') },
    m_fengzuiniao:{ name: '锋喙鸟', icon: '🐦', role: 'ranged',  range: 2, hp: 2400, atk: 86,  armor: 28, crit: 0.08, skill: S('俯冲啄击', 'aoe', 0.95, 80, '横扫全体') },
    m_diyalong: { name: '炼狱亚龙', icon: '🐲', role: 'mage',    range: 2, hp: 3000, atk: 104, armor: 32, crit: 0.08, skill: S('炼狱吐息', 'aoe', 1.05, 80, '横扫全体') },
    m_xianfeng: { name: '峡谷先锋', icon: '🦏', role: 'tank',    range: 1, hp: 3600, atk: 118, armor: 36, crit: 0.08, skill: S('破阵冲锋', 'stun', 1.6, 85, '击晕目标并造成伤害') },
    m_yuangu:   { name: '远古巨龙', icon: '🐉', role: 'bruiser', range: 2, hp: 4400, atk: 132, armor: 40, crit: 0.10, skill: S('远古龙息', 'aoe', 1.2, 80, '横扫全体') },
  };
  // 野怪回合（对齐官方阶段结构）：1-2/1-3/1-4 开局三连小兵 → 之后每阶段末一场
  //   第 7/11/15/19/23/27 回合 = 石甲虫 / 暗影狼 / 锋喙鸟 / 炼狱亚龙 / 峡谷先锋 / 远古巨龙
  const MONSTER_ROUNDS = [2, 3, 4, 7, 11, 15, 19, 23, 27];

  // 回合编排（对齐官方）：1-1 开局选秀、2-1/3-2/4-2 强化符文、每阶段第 4 回合（x-4）选秀
  //   本作每阶段 4 回合：阶段1 = 1~4，阶段2 = 5~8，阶段3 = 9~12 …
  const AUGMENT_ROUNDS = [5, 10, 14];                  // 2-1 / 3-2 / 4-2
  // 强化符文品质随阶段提升（官方：2-1 偏银 / 3-2 偏金 / 4-2 偏棱彩）
  const AUGMENT_TIER_BY_ROUND = { 5: [1, 1, 2], 10: [2, 2, 3], 14: [3, 3, 3] };
  const CAROUSEL_ROUNDS = [1, 8, 12, 16, 20, 24, 28];  // 1-1 + 每阶段 x-4
  const AUGMENT_REROLL_COST = 2;   // 符文刷新：花 2 金重随（对齐金铲铲强化符文刷新）

  // 商店各费概率（对齐金铲铲/云顶 S4 官方「各阶弈子出现几率」）
  //  5级 45/30/20/5/0 · 6级 30/35/25/10/0 · 7级 19/35/30/15/1 · 8级 14/20/35/25/6 · 9级 10/15/30/30/15
  const POOL_COUNT = { 1: 29, 2: 22, 3: 18, 4: 12, 5: 10 };
  const SHOP_ODDS = {
    1: [100, 0, 0, 0, 0], 2: [100, 0, 0, 0, 0], 3: [75, 25, 0, 0, 0],
    4: [55, 30, 15, 0, 0], 5: [45, 30, 20, 5, 0], 6: [30, 35, 25, 10, 0],
    7: [19, 35, 30, 15, 1], 8: [14, 20, 35, 25, 6], 9: [10, 15, 30, 30, 15],
  };

  // 天选之人（对齐官方 S4）：
  //   ① 总出现概率固定 30%（与等级无关）
  //   ② 天选出现时按等级的费用分布抽取是几费（1~3 级只出 1 费；8 级不再出 5 费天选）
  const CHOSEN_CHANCE = 0.30;
  const CHOSEN_COST_ODDS = {
    1: [100, 0, 0, 0, 0], 2: [100, 0, 0, 0, 0], 3: [100, 0, 0, 0, 0],
    4: [40, 60, 0, 0, 0], 5: [20, 50, 30, 0, 0], 6: [10, 45, 45, 0, 0],
    7: [0, 30, 40, 30, 0], 8: [0, 20, 40, 40, 0], 9: [0, 0, 30, 40, 30],
  };
  // 天选之人固定加成（对齐官方 S4 名单）：
  //   全员额外 +200 生命，再按英雄固定获得 4 类之一：
  //   +400 生命（共 600）/ +30% 法术强度 / +30 攻击力 / -25% 法力消耗
  const CHOSEN_HP = ['gailun', 'feiaona', 'airuiliya', 'yatuokexi', 'sunwukong', 'jiaakesi', 'liqing', 'tamu',
    'sezhuangni', 'maokai', 'sailasi', 'shen', 'yongen', 'jiawensishi', 'hekalimu', 'nunu', 'seti', 'wei', 'yilisi'];
  const CHOSEN_SP = ['moganna', 'cuisite', 'jinx', 'anni', 'weijia', 'lisangzhuo', 'dianna', 'kainan', 'kalishita',
    'akali', 'weien', 'ruiwen', 'qianjue', 'ahu', 'naideli', 'kaiyin', 'katelinnuo', 'yifulin'];
  const CHOSEN_ATK = ['tailong', 'efeilius', 'jie', 'aishi', 'wolike', 'zhaoxin', 'yasuo', 'jin'];
  const CHOSEN_MANA = ['namei', 'jiana', 'jilan', 'lakesi', 'chuishi', 'kaxiao', 'liliya', 'timo', 'youmi', 'azier', 'lulu', 'yizeruier', 'paike'];
  const CHOSEN_BONUS = {};
  Object.keys(UNITS).forEach((k) => {
    const cb = { type: 'hp', hp: 200 };           // 官方：天选基础 +200 生命
    if (CHOSEN_HP.indexOf(k) >= 0) cb.hp += 400;   // 生命类：共 +600
    else if (CHOSEN_SP.indexOf(k) >= 0) { cb.type = 'sp'; cb.sp = 0.30; }
    else if (CHOSEN_ATK.indexOf(k) >= 0) { cb.type = 'atk'; cb.atk = 30; }
    else if (CHOSEN_MANA.indexOf(k) >= 0) { cb.type = 'mana'; cb.manaMaxMul = 0.75; }
    CHOSEN_BONUS[k] = cb;
  });

  const MAX_LEVEL = 9;
  const MAX_BENCH = 9;
  const MAX_ITEMS_PER_UNIT = 3;
  const SHOP_SIZE = 5;
  const REFRESH_COST = 2;
  const XP_COST = 4;
  const XP_PER_BUY = 4;
  const XP_TABLE = { 1: 2, 2: 6, 3: 10, 4: 20, 5: 36, 6: 48, 7: 76, 8: 84 };
  const STAR_MUL = { 1: 1, 2: 1.8, 3: 3.24 };
  const BASE_HP = 100;
  const ATTACK_TICKS = 10;
  const MANA_PER_ATTACK = 10;
  const MANA_PER_HIT = 5;

  // ==================== 棋盘（7 列 × 4 行 × 双方，六边形 odd-r） ====================
  // 每方 7×4 = 28 格，两方合成 7×8 的战场：
  //   全局行 0 = 我方最后排，3 = 我方的第一排（贴近中线），4 = 敌方第一排，7 = 敌方最后排。
  // 列用 odd-r 偏移：奇数行整体右移半格，与自走棋的六边形棋盘一致。
  const BOARD_COLS = 7;
  const BOARD_ROWS = 4;
  const BOARD_CELLS = BOARD_COLS * BOARD_ROWS;
  // 攻击距离（格数，六边形距离）。未列出的默认近战 1 格。
  // 远程单位站在后排才能打到人，这就是「站位」的意义所在。
  // 射程由棋子数据自带（range 字段），野怪同理；缺省近战 1 格
  const UNIT_RANGE = {};
  Object.keys(UNITS).forEach((k) => { if (UNITS[k].range > 1) UNIT_RANGE[k] = UNITS[k].range; });
  Object.keys(MONSTERS).forEach((k) => { if (MONSTERS[k].range > 1) UNIT_RANGE[k] = MONSTERS[k].range; });
  const rangeOf = (key) => UNIT_RANGE[key] || 1;

  // odd-r 偏移坐标 → 立方坐标（算距离用）
  function toCube(c, r) {
    const x = c - ((r - (r & 1)) >> 1);
    return { x: x, y: -x - r, z: r };
  }
  function hexDist(a, b) {
    const A = toCube(a.c, a.r), B = toCube(b.c, b.r);
    return Math.max(Math.abs(A.x - B.x), Math.abs(A.y - B.y), Math.abs(A.z - B.z));
  }
  function idxToPos(i) { return { c: i % BOARD_COLS, r: Math.floor(i / BOARD_COLS) }; }
  function posToIdx(p) { return p.r * BOARD_COLS + p.c; }
  function inBoard(p) { return !!p && p.c >= 0 && p.c < BOARD_COLS && p.r >= 0 && p.r < BOARD_ROWS; }
  // 六邻居：odd-r 布局，奇数行与偶数行的偏移方向不同
  const NB_EVEN = [[1, 0], [0, -1], [-1, -1], [-1, 0], [-1, 1], [0, 1]];
  const NB_ODD = [[1, 0], [1, -1], [0, -1], [-1, 0], [0, 1], [1, 1]];
  // wide = true 时行范围放宽到整块战场（0..7）：刺客跳进敌方半场后仍要能走位
  function neighbors(p, wide) {
    const dirs = (p.r & 1) ? NB_ODD : NB_EVEN;
    const maxR = wide ? BOARD_ROWS * 2 : BOARD_ROWS;
    const out = [];
    for (let i = 0; i < dirs.length; i++) {
      const c = p.c + dirs[i][0], r = p.r + dirs[i][1];
      if (c >= 0 && c < BOARD_COLS && r >= 0 && r < maxR) out.push({ c: c, r: r });
    }
    return out;
  }
  // 找一个空格：AI 与「不指定位置」的调用都走这里。
  // 近战从前排往后找（r=3 → 0），远程优先站后排，避免开局就要走三格。
  function firstFreeCell(board, preferBack) {
    const rows = [];
    for (let r = 0; r < BOARD_ROWS; r++) rows.push(r);
    if (!preferBack) rows.reverse();
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      for (let c = 0; c < BOARD_COLS; c++) {
        if (!board.some((u) => u.pos && u.pos.c === c && u.pos.r === r)) return { c: c, r: r };
      }
    }
    return null;
  }

  function makeRng(seed) {
    let s = (seed >>> 0) || 1;
    return function () {
      s ^= s << 13; s >>>= 0;
      s ^= s >>> 17;
      s ^= s << 5; s >>>= 0;
      return s / 4294967296;
    };
  }
  function pickIndex(rng, weights) {
    const sum = weights.reduce((a, b) => a + b, 0);
    let r = rng() * sum;
    for (let i = 0; i < weights.length; i++) { r -= weights[i]; if (r < 0) return i; }
    return weights.length - 1;
  }
  const AI_NAMES = ['阿豹', '老六', '锅盖', '铁蛋', '小翠', '疤瘌', '二娃'];

  // 两件装备合成：查表；未配置的组合按属性相加（保证任意两件都能合）
  function craftItem(a, b) {
    const key = [a, b].sort().join('+');
    if (CRAFT[key]) {
      const c = CRAFT[key];
      return {
        key: key, name: c.name, icon: c.icon,
        stat: Object.assign({}, c.stat || {}),
        emblem: !!c.trait, trait: c.trait || null,
      };
    }
    const ia = ITEMS[a], ib = ITEMS[b];
    if (!ia || !ib) return null;
    const stat = {};
    Object.keys(ia.stat).forEach((k) => { stat[k] = (stat[k] || 0) + ia.stat[k]; });
    Object.keys(ib.stat).forEach((k) => { stat[k] = (stat[k] || 0) + ib.stat[k]; });
    return { key: key, name: ia.name + '+' + ib.name, icon: '🎁', stat: stat };
  }

  function TacticsEngine(opts) {
    const o = opts || {};
    this.seed = o.seed || (Date.now() % 2147483647);
    this.rng = makeRng(this.seed);
    this.playerName = o.playerName || '玩家';
    this.log = [];
    this.round = 1;
    this.phase = 'prep';
    this.pool = {};
    Object.keys(UNITS).forEach((k) => { this.pool[k] = POOL_COUNT[UNITS[k].cost]; });
    this.players = [];
    for (let i = 0; i < 8; i++) {
      this.players.push({
        id: i, name: i === 0 ? this.playerName : AI_NAMES[i - 1], isHuman: i === 0,
        hp: BASE_HP, gold: 4, level: 1, xp: 0,
        board: [], bench: [], shop: [], chosen: [], items: [], locked: false,
        streak: 0, alive: true, rank: 0, lastOpp: null, sanguoStacks: 0,
        // 江湖机遇累加值（0 表示没有）：属性类为百分比，gold/interest/xp/items 为绝对值
        aug: { atk: 0, hp: 0, armor: 0, sp: 0, as: 0, crit: 0, dr: 0, gold: 0, interest: 0, luck: 0 },
        augments: [],
        aiStyle: i === 0 ? null : (i % 3 === 0 ? 'eco' : (i % 3 === 1 ? 'aggro' : 'tank')),
      });
    }
    this.me = this.players[0];
    // 待处理交互（选秀 / 机遇），由前端弹出层消费；null 表示无
    this.pending = null;
    this.augOffer = null;
    this.carouselPool = null;
    this.offeredAugments = [];   // 已在本局出现过的机遇，避免重复
  }

  const baseOf = (key) => UNITS[key] || MONSTERS[key] || null;
  // 棋子自带的羁绊列表（野怪没有羁绊，返回空数组）
  const traitDef0 = (key) => (baseOf(key) && baseOf(key).traits) || [];

  // 玩家对战掉血：对齐官方「基础伤害随阶段递增 + 每个存活棋子伤害」。
  // 本作每 4 回合一阶段（与前端阶段牌一致）；前 2 阶段沿用 2+存活，避免前期过痛。
  // 官方参考：阶段2=2、阶段3=3、阶段4=5、阶段5=8，再按存活单位星级追加。
  // 失败伤害（对齐金铲铲/云顶官方）：阶段基础伤害 + 存活敌方英雄数量（每英雄 1 点，与星级无关）
  // 官方阶段基础值：1 阶段 0 / 2 阶段 2 / 3 阶段 5 / 4 阶段 8 / 5 阶段 10 / 6 阶段 12 / 7+ 阶段 17
  TacticsEngine.prototype.pvpDamage = function (round, survivors) {
    const r = Number(round) || 1;
    const stage = Math.floor((r - 1) / 4) + 1;
    const baseByStage = { 1: 0, 2: 2, 3: 5, 4: 8, 5: 10, 6: 12 };
    const base = baseByStage[stage] !== undefined ? baseByStage[stage] : 17;
    return base + (survivors || 0);
  };

  TacticsEngine.prototype.statsOf = function (unit, activeTraits, augBonus) {
    const base = baseOf(unit.key);
    if (!base) return null;
    const mul = STAR_MUL[unit.star] || 1;
    const t = activeTraits || {};
    let hp = base.hp * mul, atk = base.atk * mul, armor = base.armor * mul;
    let crit = base.crit, critdmg = 1.5, sp = 1, mana = 0, asMul = 1, dr = 0;
    let drain = 0, skillCrit = 0;   // 强化符文：全能吸血 / 技能可暴击
    let manaMaxMul = 1;             // 天选「-25% 法力消耗」
    (unit.items || []).forEach((it) => {
      const s = it.stat || {};
      if (s.atk) atk += s.atk;
      if (s.hp) hp += s.hp;
      if (s.armor) armor += s.armor;
      if (s.crit) crit += s.crit;
      if (s.critdmg) critdmg += s.critdmg;
      if (s.sp) sp += s.sp;
      if (s.mana) mana += s.mana;
      if (s.as) asMul += s.as;
      if (s.dr) dr += s.dr;                 // 负极斗篷/巨龙之爪：魔抗折算减伤
      if (s.drain) drain += s.drain;        // 海克斯枪刃/汲取剑/正义之手：全能吸血
      if (s.skillCrit) skillCrit = 1;       // 珠光护手：技能可暴击
    });
    // 天选之人：除了 2 星，还获得一个「按英雄固定」的加成（对齐官方四类：生命/法强/攻击/-25% 法力消耗）
    if (unit.chosen) {
      const cb = CHOSEN_BONUS[unit.key];
      if (cb) {
        if (cb.hp) hp += cb.hp;
        if (cb.atk) atk += cb.atk;
        if (cb.sp) sp += cb.sp;
        if (cb.manaMaxMul) manaMaxMul *= cb.manaMaxMul;
      }
    }
    // 26 系羁绊统一按 TRAITS[].eff 的数值表生效（eff 里没写的属性就不影响）
    Object.keys(t).forEach((k) => {
      if (k.charAt(0) === '_') return;
      const def = TRAITS[k];
      if (!def || !def.eff) return;
      const i = (t[k] || 0) - 1;
      if (i < 0) return;
      const e = def.eff;
      if (e.hp) hp *= 1 + e.hp[i];
      if (e.atk) atk *= 1 + e.atk[i];
      if (e.armor) armor *= 1 + e.armor[i];
      if (e.crit) crit += e.crit[i];
      if (e.critdmg) critdmg += e.critdmg[i];
      if (e.sp) sp += e.sp[i];
      if (e.as) asMul += e.as[i];
      if (e.dr) dr += e.dr[i];
      if (e.mana) mana += e.mana[i];
    });
    // 江湖机遇：百分比直接叠加（累乘会因多档机遇叠加过度膨胀，这里用加法更可控）
    const ab = augBonus || null;
    if (ab) {
      if (ab.atk) atk *= 1 + ab.atk;
      if (ab.hp) hp *= 1 + ab.hp;
      if (ab.armor) armor *= 1 + ab.armor;
      if (ab.sp) sp += ab.sp;
      if (ab.as) asMul += ab.as;
      if (ab.crit) crit += ab.crit;
      if (ab.dr) dr += ab.dr;
      if (ab.drain) drain += ab.drain;
      if (ab.skillCrit) skillCrit = 1;
    }
    return {
      hp: Math.round(hp), atk: Math.round(atk), armor: Math.round(armor),
      crit: Math.min(0.75, crit), critdmg: critdmg, sp: sp, mana: mana, asMul: asMul, dr: dr,
      drain: drain, skillCrit: skillCrit, manaMaxMul: manaMaxMul,
      name: base.name, role: base.role, skill: base.skill,
    };
  };

  TacticsEngine.prototype.countTraits = function (board) {
    const seen = {}; const cnt = {};
    board.forEach((u) => {
      const def = UNITS[u.key];
      if (def) {
        if (!seen[u.key]) {
          seen[u.key] = 1;
          (def.traits || []).forEach((tr) => { cnt[tr] = (cnt[tr] || 0) + 1; });
        }
      }
      // 天选之人：所选羁绊额外 +1（相当于自带一件对应纹章）
      if (u.chosen && u.chosenTrait) cnt[u.chosenTrait] = (cnt[u.chosenTrait] || 0) + 1;
      // 转职纹章：每件给携带者额外 +1 个羁绊（不参与棋子去重）
      (u.items || []).forEach((it) => {
        if (it && it.emblem && it.trait) cnt[it.trait] = (cnt[it.trait] || 0) + 1;
      });
    });
    return cnt;
  };

  TacticsEngine.prototype.activeTraits = function (board) {
    const cnt = this.countTraits(board);
    const act = {};
    Object.keys(TRAITS).forEach((k) => {
      const tiers = TRAITS[k].tiers;
      let lv = 0;
      for (let i = 0; i < tiers.length; i++) if (cnt[k] >= tiers[i]) lv = i + 1;
      if (lv > 0) act[k] = lv;
    });
    act._count = cnt;
    return act;
  };

  TacticsEngine.prototype.rollShop = function (player, isFree) {
    if (!isFree) {
      if (player.gold < REFRESH_COST) return { ok: false, error: '金币不足' };
      player.gold -= REFRESH_COST;
      // 棱彩门票：每次付费刷新有 45% 几率返还本次花费
      const refund = (player.aug && player.aug.rerollRefund) || 0;
      if (refund && this.rng() < refund) {
        player.gold += REFRESH_COST;
        player._lastRefund = REFRESH_COST;
      }
    }
    let odds = SHOP_ODDS[Math.min(MAX_LEVEL, Math.max(1, player.level))];
    const luck = (player.aug && player.aug.luck) || 0;
    if (luck) {
      // 「熟客打点」：把低费概率按比例搬到 4/5 费上（保留 1、2 费基本盘，否则前期直接崩）
      const shift = Math.min(60, Math.round(luck * 100));
      const o = odds.slice();
      const take = Math.min(o[0], shift);
      o[0] -= take;
      o[3] += Math.round(take * 0.45);
      o[4] += take - Math.round(take * 0.45);
      odds = o;
    }
    const out = [];
    player.chosen = new Array(SHOP_SIZE).fill(null);
    for (let i = 0; i < SHOP_SIZE; i++) {
      let costIdx = pickIndex(this.rng, odds);
      let candidates = Object.keys(UNITS).filter((k) => UNITS[k].cost === costIdx + 1 && this.pool[k] > 0);
      for (let c = 0; c < 5 && !candidates.length; c++) {
        candidates = Object.keys(UNITS).filter((k) => UNITS[k].cost === c + 1 && this.pool[k] > 0);
      }
      if (!candidates.length) { out.push(null); continue; }
      const key = candidates[Math.floor(this.rng() * candidates.length)];
      this.pool[key] -= 1;
      out.push(key);
    }
    // 天选之人（对齐官方 S4）：固定 30% 出现率；先按等级的费用分布抽取「几费天选」，
    // 再在商店中同费用的格子里挑一格变天选（2 星、额外 +1 羁绊、价格 ×3）。牌池不足则本轮不出。
    if (this.rng() < CHOSEN_CHANCE) {
      const lv = Math.min(MAX_LEVEL, Math.max(1, player.level));
      const costDist = CHOSEN_COST_ODDS[lv] || CHOSEN_COST_ODDS[1];
      const wantCost = pickIndex(this.rng, costDist) + 1;
      let slots = [];
      out.forEach((k, i) => {
        if (k && (this.pool[k] || 0) >= 2 && UNITS[k].cost === wantCost && (UNITS[k].traits || []).length) slots.push(i);
      });
      if (!slots.length) {
        // 该费用没有合适棋子时退回任意可天选的格子（避免整轮空过）
        out.forEach((k, i) => {
          if (k && (this.pool[k] || 0) >= 2 && (UNITS[k].traits || []).length) slots.push(i);
        });
      }
      if (slots.length) {
        const si = slots[Math.floor(this.rng() * slots.length)];
        const k = out[si];
        const tr = UNITS[k].traits;
        player.chosen[si] = tr[Math.floor(this.rng() * tr.length)];
        this.pool[k] -= 2;
      }
    }
    player.shop = out;
    return { ok: true, shop: out.slice(), chosen: player.chosen.slice() };
  };

  // 商店标价：天选按 3 倍价（等同官方：2 星 + 额外羁绊，价格 ×3）
  TacticsEngine.prototype.shopCost = function (player, i) {
    const key = (player.shop || [])[i];
    if (!key) return 0;
    const base = UNITS[key].cost;
    return (player.chosen && player.chosen[i]) ? base * 3 : base;
  };

  TacticsEngine.prototype.buy = function (player, shopIdx) {
    const key = player.shop[shopIdx];
    if (!key) return { ok: false, error: '该格为空' };
    const chosenTrait = (player.chosen && player.chosen[shopIdx]) || null;
    const cost = this.shopCost(player, shopIdx);
    if (player.gold < cost) return { ok: false, error: chosenTrait ? `天选要 ${cost} 金` : '金币不足' };
    player.gold -= cost;
    player.shop[shopIdx] = null;
    if (player.chosen) player.chosen[shopIdx] = null;
    const res = chosenTrait
      ? this.addUnit(player, key, [], { star: 2, chosenTrait: chosenTrait, paid: cost })
      : this.addUnit(player, key);
    return Object.assign({ ok: true, chosen: !!chosenTrait, price: cost }, res);
  };

  TacticsEngine.prototype.addUnit = function (player, key, items, opt) {
    const bag = (items || []).slice();
    const o = opt || {};
    const unitName = (UNITS[key] && UNITS[key].name) || key;
    const tryMerge = () => {
      for (let star = 1; star <= 2; star++) {
        const same = player.bench.concat(player.board).filter((u) => u.key === key && u.star === star);
        if (same.length >= 3) {
          let need = 3; let carry = bag.slice();
          for (const u of same) {
            if (need <= 0) break;
            let idx = player.bench.indexOf(u);
            if (idx >= 0) { player.bench.splice(idx, 1); need--; carry = carry.concat(u.items || []); continue; }
            idx = player.board.indexOf(u);
            if (idx >= 0) { player.board.splice(idx, 1); need--; carry = carry.concat(u.items || []); }
          }
          const up = { key: key, star: star + 1, items: carry.slice(0, MAX_ITEMS_PER_UNIT) };
          // 天选标记跟着合成结果走（三合一后仍是天选）
          const ch = same.find((u) => u.chosen) || same.find((u) => u.chosenTrait);
          if (ch) { up.chosen = true; up.chosenTrait = ch.chosenTrait; }
          player.bench.push(up);
          this.log.push(`✦ ${UNITS[key].name} 合成 ${up.star} 星`);
          return tryMerge();
        }
      }
      return false;
    };
    // 天选之人：直接 2 星入场；同一时间只能有一个天选，旧的会退回普通棋子（保留星级）
    if (o.chosenTrait) {
      const all = player.bench.concat(player.board);
      let demoted = 0;
      all.forEach((u) => { if (u.chosen) { u.chosen = false; u.chosenTrait = null; demoted++; } });
      if (demoted) this.log.push(`◈ 已有新天选，${demoted} 个旧天选退回普通棋子`);
      if (player.bench.length >= MAX_BENCH) {
        player.gold += o.paid || UNITS[key].cost * 3;
        return { benched: false, refund: true };
      }
      player.bench.push({ key: key, star: o.star || 2, items: bag.slice(0, MAX_ITEMS_PER_UNIT), chosen: true, chosenTrait: o.chosenTrait });
      this.log.push(`◈ 天选 ${unitName}（${(TRAITS[o.chosenTrait] || {}).name || o.chosenTrait}）加入备战席`);
      tryMerge();
      return { benched: true, chosen: true };
    }
    if (tryMerge()) return { merged: true };
    if (player.bench.length >= MAX_BENCH) {
      player.gold += UNITS[key].cost;
      return { benched: false, refund: true };
    }
    player.bench.push({ key: key, star: 1, items: bag.slice(0, MAX_ITEMS_PER_UNIT) });
    tryMerge();
    return { benched: true };
  };

  TacticsEngine.prototype.sell = function (player, area, idx) {
    const arr = area === 'board' ? player.board : player.bench;
    const u = arr[idx];
    if (!u) return { ok: false, error: '空位' };
    const count = Math.pow(3, u.star - 1);
    // 官方出售返还：1 星原价；2 星 = 3 倍价 - 1；3 星 = 9 倍价 - 1
    // 天选之人按买入价（3 倍）全额返还，不吃亏
    let refund = UNITS[u.key].cost * count - (u.star > 1 ? 1 : 0);
    if (u.chosen) refund = UNITS[u.key].cost * 3;
    player.gold += refund;
    arr.splice(idx, 1);
    this.pool[u.key] = Math.min(POOL_COUNT[UNITS[u.key].cost], (this.pool[u.key] || 0) + count);
    (u.items || []).forEach((it) => player.items.push(it));
    return { ok: true, refund: refund, itemsBack: (u.items || []).length };
  };

  // 上阵：slot 可传 {c,r} 坐标、0..27 一维格号，或不传（自动找空格）。
  // 上阵人口 = 等级 + 金铲铲冠冕（金铲铲 + 金铲铲）等道具给的额外人口
  TacticsEngine.prototype.boardCap = function (player) {
    let cap = player.level;
    (player.board || []).forEach((u) => { (u.items || []).forEach((it) => { if (it && it.pop) cap += it.pop; }); });
    return cap;
  };

  TacticsEngine.prototype.deploy = function (player, benchIdx, slot) {
    const cap = this.boardCap(player);
    if (player.board.length >= cap) return { ok: false, error: `等级 ${player.level} 最多上阵 ${cap} 个` };
    const u = player.bench[benchIdx];
    if (!u) return { ok: false, error: '空位' };
    let pos = null;
    if (slot && typeof slot === 'object' && typeof slot.c === 'number') pos = { c: slot.c | 0, r: slot.r | 0 };
    else if (typeof slot === 'number' && slot >= 0) pos = idxToPos(slot);
    if (pos) {
      if (!inBoard(pos)) return { ok: false, error: '位置越界' };
      if (player.board.some((x) => x.pos && x.pos.c === pos.c && x.pos.r === pos.r)) {
        return { ok: false, error: '该格已有棋子' };
      }
    } else {
      pos = firstFreeCell(player.board, rangeOf(u.key) > 1);
      if (!pos) return { ok: false, error: '棋盘已满' };
    }
    player.bench.splice(benchIdx, 1);
    u.pos = pos;
    u.slot = posToIdx(pos);
    player.board.push(u);
    return { ok: true, pos: { c: pos.c, r: pos.r } };
  };

  // 棋盘内换位（拖动/点选两个棋子交换），两边都必须已上阵
  TacticsEngine.prototype.swap = function (player, aIdx, bIdx) {
    const a = player.board[aIdx], b = player.board[bIdx];
    if (!a || !b) return { ok: false, error: '空位' };
    const p = a.pos, q = b.pos;
    a.pos = q; a.slot = posToIdx(q);
    b.pos = p; b.slot = posToIdx(p);
    return { ok: true };
  };

  TacticsEngine.prototype.undeploy = function (player, boardIdx) {
    const u = player.board[boardIdx];
    if (!u) return { ok: false, error: '空位' };
    if (player.bench.length >= MAX_BENCH) return { ok: false, error: '备战席已满' };
    player.board.splice(boardIdx, 1);
    player.bench.push(u);
    return { ok: true };
  };

  // 统一发经验 + 自动升级（买经验 / 升级咯 / 耐心学习 / 纷乱头脑共用）
  TacticsEngine.prototype.grantXp = function (player, amount) {
    if (!amount) return;
    player.xp += amount;
    while (player.level < MAX_LEVEL && player.xp >= (XP_TABLE[player.level] || 9999)) {
      player.xp -= XP_TABLE[player.level];
      player.level += 1;
      this.log.push(`▲ ${player.name} 升到 ${player.level} 级`);
    }
  };

  TacticsEngine.prototype.buyXp = function (player) {
    if (player.level >= MAX_LEVEL) return { ok: false, error: '已满级' };
    if (player.gold < XP_COST) return { ok: false, error: '金币不足' };
    player.gold -= XP_COST;
    this.grantXp(player, XP_PER_BUY);
    return { ok: true, level: player.level, xp: player.xp };
  };

  // 某个回合掉几件装备（0~2）
  TacticsEngine.prototype.itemDropFor = function (round) {
    const r = Number(round) || 1;
    const chance = r <= 2 ? 0.30 : r <= 5 ? 0.50 : r <= 8 ? 0.62 : 0.75;
    let n = this.rng() < chance ? 1 : 0;
    if (r === 4 || r === 7 || r === 10) n += 1;
    return n;
  };

  TacticsEngine.prototype.grabItem = function (player, itemKey) {
    player.items.push({ key: itemKey, name: ITEMS[itemKey].name, icon: ITEMS[itemKey].icon, stat: Object.assign({}, ITEMS[itemKey].stat) });
    return { ok: true };
  };

  TacticsEngine.prototype.equip = function (player, bagIdx, area, idx) {
    const it = player.items[bagIdx];
    if (!it) return { ok: false, error: '装备不存在' };
    const arr = area === 'board' ? player.board : player.bench;
    const u = arr[idx];
    if (!u) return { ok: false, error: '空位' };
    u.items = u.items || [];
    if (u.items.length >= MAX_ITEMS_PER_UNIT) return { ok: false, error: '该棋子装备已满' };
    // 任意「基础装 + 基础装」都会合成（不同件也合，与原版一致）；
    // 成品装/纹章不再参与合成，避免拼出非法 key
    // 只有「基础装」（在 ITEMS 表里、非神器、非纹章）才参与自动合成；
    // 神器/成品/纹章直接占格，否则会拿神器 key 去查合成表而报「无法合成」
    const isBase = !!ITEMS[it.key] && !it.emblem && !it.artifact;
    const sameIdx = isBase
      ? u.items.findIndex((x) => x && ITEMS[x.key] && !x.emblem && !x.artifact)
      : -1;
    if (sameIdx >= 0) {
      const merged = craftItem(u.items[sameIdx].key, it.key);
      if (!merged) return { ok: false, error: '无法合成' };
      u.items.splice(sameIdx, 1);
      u.items.push(merged);
    } else {
      u.items.push(it);
    }
    player.items.splice(bagIdx, 1);
    return { ok: true, unit: u, crafted: sameIdx >= 0 };
  };

  TacticsEngine.prototype.unequip = function (player, area, idx, itemIdx) {
    const arr = area === 'board' ? player.board : player.bench;
    const u = arr[idx];
    if (!u || !u.items || !u.items[itemIdx]) return { ok: false, error: '空位' };
    player.items.push(u.items[itemIdx]);
    u.items.splice(itemIdx, 1);
    return { ok: true };
  };

  // ==================== 战斗（技能 / 装备 / 站位） ====================
  // ==================== 战斗模拟（位置化） ====================
  // 双方各占 7×4 半场，逐 tick 行动：射程内就打，射程外朝最近敌人走一格。
  // 这样才有「前排挡枪、后排输出、近战要贴脸、远程要留距离」的站位博弈。
  TacticsEngine.prototype.simulate = function (boardA, boardB, augA, augB, ctx) {
    const mkSide = (board, tag, augBonus, owner) => {
      const act = this.activeTraits(board);
      // 月神（官方）：战斗中星级最低的月神英雄提升 1 星——结算时按 +1 星取数值
      let moonIdx = -1;
      if (act.yueshen) {
        let low = 9;
        board.forEach((u, i) => {
          if (traitDef0(u.key).indexOf('yueshen') < 0) return;
          if (u.star < low) { low = u.star; moonIdx = i; }
        });
      }
      // 三国猛将：每赢一场 +10%，最多 5 层（与档位加成叠乘）
      const sg = Math.max(0, Math.min(5, (owner && owner.sanguoStacks) || 0));
      return board.map((u, i) => {
        const s = this.statsOf(u, act, augBonus);
        if (!s) return null;
        // 月神升星：只抬星级最低的那一个
        if (i === moonIdx && u.star < 3) {
          const up = (STAR_MUL[u.star + 1] || 1) / (STAR_MUL[u.star] || 1);
          s.hp = Math.round(s.hp * up);
          s.atk = Math.round(s.atk * up);
          s.armor = Math.round(s.armor * up);
        }
        if (sg && traitDef0(u.key).indexOf('sanguo') >= 0) {
          s.hp = Math.round(s.hp * (1 + 0.10 * sg));
          s.sp += 0.10 * sg;
        }
        const local = (u.pos && typeof u.pos.c === 'number') ? u.pos : idxToPos(u.slot != null ? u.slot : i);
        return {
          tag: tag, idx: i, key: u.key, star: u.star, name: s.name, role: s.role,
          hp: s.hp, maxHp: s.hp, atk: s.atk, armor: s.armor, crit: s.crit, critdmg: s.critdmg,
          sp: s.sp, dr: s.dr, asMul: s.asMul, range: rangeOf(u.key),
          drain: s.drain || 0, skillCrit: s.skillCrit || 0,
          mana: s.mana, manaMax: Math.max(10, Math.round(((s.skill && s.skill.mana) || 100) * (s.manaMaxMul || 1))),
          skill: s.skill, shield: 0, stunT: 0, alive: true, act: act,
          // 福气临门：原生 5 费的专属被动（见 FIVE_BONUS）
          five: FIVE_BONUS[u.key] || null, cost: (UNITS[u.key] || {}).cost || 0,
          // ---- 羁绊运行时状态（飞升 / 叠层 / 潜行）----
          hits: 0, ascended: false, duelStack: 0, forestStack: 0, stealthT: 0, attacks: 0, spGain: 0,
          // 玉剑仙：普攻回蓝倍率
          manaGain: (act.yujianxian && traitDef0(u.key).indexOf('yujianxian') >= 0)
            ? 1 + TRAITS.yujianxian.manaGain[act.yujianxian - 1] : 1,
          // local 坐标：r = 3 第一排（贴近中线）、0 最后排；r = 7 是敌方最后排（刺客落点）
          pos: {
            c: Math.max(0, Math.min(BOARD_COLS - 1, local.c)),
            r: Math.max(0, Math.min(BOARD_ROWS - 1, local.r)),
          },
          atkTimer: 0, atkGap: Math.max(3, Math.round(ATTACK_TICKS / s.asMul)),
        };
      }).filter(Boolean);
    };
    const A = mkSide(boardA, 'A', augA, ctx && ctx.A);
    const B = mkSide(boardB, 'B', augB, ctx && ctx.B);
    const actA = this.activeTraits(boardA);
    const actB = this.activeTraits(boardB);

    // ---- 开战瞬间生效的羁绊（护盾 / 降攻速）----
    const traitDef = (key) => (baseOf(key) && baseOf(key).traits) || [];
    // 神盾使：给自己与相邻友军套盾，自身效果 ×1.5
    const keeperShield = (side, act) => {
      const lv = act.shendun || 0;
      if (!lv) return;
      const pct = TRAITS.shendun.eff.shield[lv - 1];
      side.forEach((u) => {
        if (!u.alive || traitDef(u.key).indexOf('shendun') < 0) return;
        u.shield += Math.round(u.maxHp * pct * 1.5);
        side.forEach((x) => {
          if (x === u || !x.alive) return;
          if (hexDist(x.pos, u.pos) === 1) x.shield += Math.round(u.maxHp * pct);
        });
      });
    };
    // 浪人：周围没有友军才拿到护盾
    const roninShield = (side, act) => {
      const lv = act.langren || 0;
      if (!lv) return;
      const pct = TRAITS.langren.eff.shield[lv - 1];
      side.forEach((u) => {
        if (!u.alive || traitDef(u.key).indexOf('langren') < 0) return;
        const alone = !side.some((x) => x !== u && x.alive && hexDist(x.pos, u.pos) === 1);
        if (alone) u.shield += Math.round(u.maxHp * pct);
      });
    };
    // 宗师：开战降低敌方攻速
    const zongshiSlow = (foeSide, act) => {
      const lv = act.zongshi || 0;
      if (!lv) return;
      const cut = TRAITS.zongshi.eff.enemyAs[lv - 1];
      foeSide.forEach((u) => {
        u.asMul = Math.max(0.3, u.asMul * (1 - cut));
        u.atkGap = Math.max(3, Math.round(ATTACK_TICKS / u.asMul));
      });
    };
    keeperShield(A, actA); keeperShield(B, actB);
    roninShield(A, actA); roninShield(B, actB);
    zongshiSlow(B, actA); zongshiSlow(A, actB);

    // local → 全局行：A 在下半场 0..3，B 镜像到上半场 4..7
    const toG = (tag, p) => ({ c: p.c, r: tag === 'A' ? p.r : (BOARD_ROWS - 1 - p.r) + BOARD_ROWS });
    const kOf = (p) => p.r * BOARD_COLS + p.c;
    const occ = { A: {}, B: {} };
    A.forEach((u) => { occ.A[kOf(toG('A', u.pos))] = u; });
    B.forEach((u) => { occ.B[kOf(toG('B', u.pos))] = u; });

    const events = [];
    const rng = this.rng;
    let t = 0;
    // 常规时限 400 tick（约 40 秒）；打不完就进加时赛，攻击力逐级提升直到分出胜负。
    // 上限 600 tick 兜底，避免「治疗互刷」把单场战斗拖成无限循环。
    const MAX_T = 600;

    // ---- 刺客：开局真实跳到敌方后排 ----
    // 本地坐标里 r = 7 就是敌方最后排（toG 会把 B 的 r 镜像回去），
    // 落点按「敌方最后一排 → 倒数第二排 → 中间排」顺序找空格，跳过去之后照常走位输出。
    const cikeJump = (side, foeSide, act, tag) => {
      const lv = act.cike || 0;
      if (!lv) return;
      const foeCells = {};
      foeSide.forEach((f) => {
        if (f.alive) foeCells[kOf(toG(f.tag, f.pos))] = 1;
      });
      side.forEach((u) => {
        if (!u.alive || traitDef0(u.key).indexOf('cike') < 0) return;
        let spot = null;
        for (let r = 7; r >= 5 && !spot; r--) {
          const free = [];
          const empty = [];
          for (let c = 0; c < BOARD_COLS; c++) {
            const p = { c: c, r: r };
            const g = toG(tag, p);
            if (occ[tag][kOf(g)]) continue;
            free.push(p);
            // 优先落在没人站的格子，实在没有才贴着敌人落
            if (!foeCells[kOf(g)]) empty.push(p);
          }
          const pool = empty.length ? empty : free;
          if (pool.length) spot = pool[Math.floor(rng() * pool.length)];
        }
        if (!spot) return;
        delete occ[tag][kOf(toG(tag, u.pos))];
        u.pos = spot;
        occ[tag][kOf(toG(tag, spot))] = u;
        events.push({ t: 0, a: tag, from: u.idx, kind: 'jump', c: spot.c, r: spot.r });
      });
    };
    cikeJump(A, B, actA, 'A');
    cikeJump(B, A, actB, 'B');

    // ---- 腥红之月：队伍掉到 50% 血时召唤暴君加里奥 ----
    // 真实往场上塞一个单位：砸在敌人最密集的那一列，落地造成范围伤害并击飞。
    let galioSeq = 0;
    const summonGalio = (side, foe, act, tag, tt) => {
      const lv = act.xinghong || 0;
      if (!lv || side._galio) return;
      const totalMax = side.reduce((s, u) => s + u.maxHp, 0);
      const totalHp = side.reduce((s, u) => s + (u.alive ? u.hp : 0), 0);
      if (totalMax <= 0 || totalHp / totalMax > 0.5) return;
      side._galio = true;
      const cfg = TRAITS.xinghong.galio;
      // 敌人最密集的一列
      const cols = {};
      foe.forEach((f) => { if (f.alive) cols[f.pos.c] = (cols[f.pos.c] || 0) + 1; });
      let bestC = 3, bestN = -1;
      Object.keys(cols).forEach((c) => { if (cols[c] > bestN) { bestN = cols[c]; bestC = Number(c); } });
      // 落点：敌我中线附近的空格（本地 r=4 起，越靠近敌人越好）
      let spot = null;
      const ORDER = [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6];
      for (let r = 4; r <= 6 && !spot; r++) {
        for (let i = 0; i < ORDER.length && !spot; i++) {
          const c = bestC + ORDER[i];
          if (c < 0 || c >= BOARD_COLS) continue;
          const p = { c: c, r: r };
          if (occ[tag][kOf(toG(tag, p))]) continue;
          spot = p;
        }
      }
      if (!spot) spot = { c: bestC, r: 4 };
      const gal = {
        tag: tag, idx: 900 + (galioSeq++), key: 'galio', star: lv, name: '加里奥', role: 'tank',
        hp: cfg.hp[lv - 1], maxHp: cfg.hp[lv - 1], atk: cfg.atk[lv - 1], armor: cfg.armor,
        crit: 0.05, critdmg: 1.5, sp: 1, dr: 0.10, asMul: 1, range: 1,
        drain: 0, skillCrit: 0, mana: 0, manaMax: 100, skill: null, shield: 0, stunT: 0, alive: true,
        act: {}, five: null, cost: 0, pos: { c: spot.c, r: spot.r },
        hits: 0, ascended: false, duelStack: 0, forestStack: 0, stealthT: 0, attacks: 0, spGain: 0, manaGain: 1,
        atkTimer: 0, atkGap: Math.max(3, Math.round(ATTACK_TICKS / 1)),
      };
      occ[tag][kOf(toG(tag, spot))] = gal;
      events.push({ t: tt, a: tag, from: gal.idx, to: gal.idx, dmg: 0, kind: 'summon', skill: '加里奥降临', c: spot.c, r: spot.r });
      // 落地范围伤害 + 击飞
      foe.forEach((f) => {
        if (!f.alive) return;
        if (hexDist(toG(tag, spot), toG(f.tag, f.pos)) > 2) return;
        const dmg = Math.max(1, Math.round(f.maxHp * cfg.aoe));
        f.hp -= dmg;
        f.stunT = Math.max(f.stunT, cfg.stun);
        if (f.hp <= 0) { f.hp = 0; f.alive = false; }
        events.push({ t: tt, a: tag, from: gal.idx, to: f.idx, dmg: dmg, kind: 'skill', skill: '加里奥降临', dead: !f.alive });
      });
      side.push(gal);
    };

    const nearest = (foe, from) => {
      let best = null, bd = 999;
      let fallback = null, fd = 999;
      for (let i = 0; i < foe.length; i++) {
        const f = foe[i];
        if (!f.alive) continue;
        const d = hexDist(from, toG(f.tag, f.pos));
        // 夜影潜行期间不可被选中，但全场都潜行时必须兜底，避免双方站着不动
        if (f.stealthT > 0) { if (d < fd) { fd = d; fallback = f; } continue; }
        if (d < bd) { bd = d; best = f; }
      }
      if (best) return { u: best, d: bd };
      return fallback ? { u: fallback, d: fd } : null;
    };

    const dealDamage = (att, tgt, mult, isSkill) => {
      if (!tgt || !tgt.alive) return { dmg: 0, crit: false, dead: false };
      // 珠光莲花：技能可暴击（原本技能不吃暴击）
      const canCrit = !isSkill || !!att.skillCrit;
      const crit = canCrit && rng() < att.crit;
      let dmg = att.atk * mult * (crit ? att.critdmg : 1) * (isSkill ? att.sp : 1);
      dmg = dmg * 100 / (100 + tgt.armor);
      dmg *= (1 - tgt.dr);
      dmg = Math.max(1, Math.round(dmg));
      if (tgt.shield > 0) {
        const absorb = Math.min(tgt.shield, dmg);
        tgt.shield -= absorb;
        dmg -= absorb;
      }
      // 天神飞升：额外真实伤害（不吃护甲与减伤；护盾上面已经扣过，所以也绕盾）
      if (att.ascended && att.ascendTru) {
        dmg += Math.max(1, Math.round(dmg * att.ascendTru));
      }
      tgt.hp -= dmg;
      // 星界赐福：全能吸血，按实际造成的伤害回血
      if (att.drain && dmg > 0 && att.alive) {
        att.hp = Math.min(att.maxHp, att.hp + Math.round(dmg * att.drain));
      }
      if (!isSkill) tgt.mana = Math.min(tgt.manaMax, tgt.mana + MANA_PER_HIT);
      if (tgt.hp <= 0) { tgt.hp = 0; tgt.alive = false; }
      return { dmg: dmg, crit: crit, dead: !tgt.alive };
    };

    // 朝最近敌人走一格：在六邻居里挑「离敌人最近」的空格，走不过去就原地不动
    const stepToward = (u, foe) => {
      const from = toG(u.tag, u.pos);
      const near = nearest(foe, from);
      if (!near) return null;
      let best = null, bd = near.d;
      neighbors(u.pos, true).forEach((p) => {
        const g = toG(u.tag, p);
        const hold = occ[u.tag][kOf(g)];
        // 尸体不挡路：阵亡单位不应把队友永久卡在原地
        if (hold && hold.alive) return;
        let d = 999;
        for (let i = 0; i < foe.length; i++) {
          if (!foe[i].alive) continue;
          const dd = hexDist(g, toG(foe[i].tag, foe[i].pos));
          if (dd < d) d = dd;
        }
        if (d < bd) { bd = d; best = p; }
      });
      if (!best) return null;
      delete occ[u.tag][kOf(from)];
      u.pos = { c: best.c, r: best.r };
      occ[u.tag][kOf(toG(u.tag, best))] = u;
      return best;
    };

    // ---- 击杀触发（福气临门：凯隐叠攻、永恩追击）----
    const onKill = (att, victim) => {
      if (!att || !victim || victim.alive) return;
      if (att.key === 'kaiyin' && (att.stacks || 0) < 5) {
        att.stacks = (att.stacks || 0) + 1;
        att.atk = Math.round(att.atk * 1.2);
      }
      if (att.key === 'yongen' && (att.extraCast || 0) < 2 && att.skill) {
        att.extraCast = (att.extraCast || 0) + 1;
        att.castNow = true;
      }
    };

    // ---- 天神飞升（官方：攻击满 6 次或血量跌破 50%）----
    // 飞升后立刻拿到一档额外减伤，并在之后所有伤害里附加真实伤害（见 dealDamage）。
    const ascend = (u, tt) => {
      if (!u || u.ascended || !u.act || !u.act.tianshen) return;
      const lv = u.act.tianshen;
      const cfg = TRAITS.tianshen.ascend;
      u.ascended = true;
      u.dr = Math.min(0.75, u.dr + cfg.dr[lv - 1]);
      u.ascendTru = cfg.tru[lv - 1];
      events.push({ t: tt, a: u.tag, from: u.idx, to: u.idx, dmg: 0, kind: 'buff', skill: '飞升' });
    };

    // 攻击/技能对敌方施加减益（耀光使）：同目标累计上限 50%，避免连放技能把攻击削成 1
    const yaoguangDown = (u, tgt, tt) => {
      if (!u.act || !u.act.yaoguang || traitDef0(u.key).indexOf('yaoguang') < 0) return;
      if (!tgt || !tgt.alive) return;
      const cut = TRAITS.yaoguang.atkDown[u.act.yaoguang - 1];
      const used = tgt.yaoDown || 0;
      const take = Math.min(cut, Math.max(0, 0.50 - used));
      if (take <= 0) return;
      tgt.yaoDown = used + take;
      tgt.atk = Math.max(1, Math.round(tgt.atk * (1 - take)));
      events.push({ t: tt, a: u.tag, from: u.idx, to: tgt.idx, dmg: 0, kind: 'debuff', skill: '耀光' });
    };

    // 明昼：释放技能时按消耗法力给全队加攻速（每人最多 +40%）
    const mingzhouBuff = (u, side, tt) => {
      if (!u.act || !u.act.mingzhou || traitDef0(u.key).indexOf('mingzhou') < 0) return;
      const manaCost = (u.skill && u.skill.mana) || 100;
      const add = Math.min(0.40, (manaCost / 100) * 0.08);
      let n = 0;
      side.forEach((x) => {
        if (!x.alive || (x.spGain || 0) >= 0.40) return;
        const give = Math.min(add, 0.40 - (x.spGain || 0));
        x.spGain = (x.spGain || 0) + give;
        x.asMul += give;
        x.atkGap = Math.max(3, Math.round(ATTACK_TICKS / x.asMul));
        n++;
      });
      if (n) events.push({ t: tt, a: u.tag, from: u.idx, to: u.idx, dmg: 0, kind: 'buff', skill: '明昼' });
    };

    // ---- 释放技能（普攻后触发；永恩追击复用同一函数）----
    const castSkill = (u, side, foe, tgt, t) => {
      const sk = u.skill;
      if (!sk || !u.alive) return;
      u.mana = 0;
      // 魔法师：本作以「技能效果翻倍」实现双重施法
      const dbl = (u.act && u.act.mofashi && traitDef(u.key).indexOf('mofashi') >= 0) ? 2 : 1;
      if (sk.type === 'aoe') {
        foe.filter((x) => x.alive).forEach((x) => {
          const rr = dealDamage(u, x, 0.35 * sk.power * dbl, true);
          events.push({ t: t, a: u.tag, from: u.idx, to: x.idx, dmg: rr.dmg, kind: 'skill', skill: sk.name, dead: rr.dead });
          if (rr.dead) onKill(u, x);
        });
      } else if (sk.type === 'single') {
        const rr = dealDamage(u, tgt, 0.35 * sk.power * dbl, true);
        events.push({ t: t, a: u.tag, from: u.idx, to: tgt.idx, dmg: rr.dmg, kind: 'skill', skill: sk.name, dead: rr.dead });
        if (rr.dead) onKill(u, tgt);
      } else if (sk.type === 'heal') {
        const allies = side.filter((x) => x.alive).sort((a, b) => (a.hp / a.maxHp) - (b.hp / b.maxHp));
        const t2 = allies[0];
        if (t2) {
          const heal = Math.round(u.maxHp * sk.power * dbl * u.sp);
          t2.hp = Math.min(t2.maxHp, t2.hp + heal);
          events.push({ t: t, a: u.tag, from: u.idx, to: t2.idx, dmg: heal, kind: 'heal', skill: sk.name });
        }
      } else if (sk.type === 'shield') {
        u.shield += Math.round(u.maxHp * sk.power * dbl * u.sp);
        events.push({ t: t, a: u.tag, from: u.idx, to: u.idx, dmg: 0, kind: 'shield', skill: sk.name });
      } else if (sk.type === 'buff') {
        side.filter((x) => x.alive).forEach((x) => { x.atk = Math.round(x.atk * (1 + sk.power * dbl * u.sp)); });
        events.push({ t: t, a: u.tag, from: u.idx, to: u.idx, dmg: 0, kind: 'buff', skill: sk.name });
      } else if (sk.type === 'stun') {
        const rr = dealDamage(u, tgt, 0.35 * 1.2, true);
        tgt.stunT = Math.round(sk.power * dbl * 10);
        events.push({ t: t, a: u.tag, from: u.idx, to: tgt.idx, dmg: rr.dmg, kind: 'stun', skill: sk.name, dead: rr.dead });
        if (rr.dead) onKill(u, tgt);
      }

      // 耀光使：技能命中后降低目标攻击力（AoE 命中几个就削几个）
      if (u.act && u.act.yaoguang && traitDef0(u.key).indexOf('yaoguang') >= 0) {
        if (sk.type === 'aoe') foe.filter((x) => x.alive).forEach((x) => yaoguangDown(u, x, t));
        else if (tgt && tgt.alive) yaoguangDown(u, tgt, t);
      }
      // 明昼：按这次技能消耗的法力给全队加攻速
      mingzhouBuff(u, side, t);

      if (!u.five) return;
      // ---- 福气临门（5 费专属）----
      // 阿兹尔·沙兵列阵：全队攻速 +8%，每人最多叠 4 层
      if (u.key === 'azier') {
        let up = 0;
        side.forEach((x) => {
          if (!x.alive || (x.sandStacks || 0) >= 4) return;
          x.sandStacks = (x.sandStacks || 0) + 1;
          x.asMul += 0.08;
          x.atkGap = Math.max(3, Math.round(ATTACK_TICKS / x.asMul));
          up++;
        });
        if (up) events.push({ t: t, a: u.tag, from: u.idx, to: u.idx, dmg: 0, kind: 'buff', skill: u.five.name });
      }
      // 伊泽瑞尔·弹幕回响：全队回蓝
      if (u.key === 'yizeruier') {
        side.forEach((x) => { if (x.alive) x.mana = Math.min(x.manaMax, x.mana + 25); });
        events.push({ t: t, a: u.tag, from: u.idx, to: u.idx, dmg: 0, kind: 'buff', skill: u.five.name });
      }
      // 莉莉娅·沉眠之梦：命中目标沉睡 1.5 秒
      if (u.key === 'liliya') {
        let slept = 0;
        foe.forEach((x) => { if (x.alive) { x.stunT = Math.max(x.stunT, 15); slept++; } });
        if (slept) events.push({ t: t, a: u.tag, from: u.idx, to: u.idx, kind: 'stun', skill: u.five.name });
      }
      // 李青·神龙之怒：把目标踢回其最后一排，并追加真实伤害（无视护甲）
      if (u.key === 'liqing' && tgt && tgt.alive) {
        const from = toG(tgt.tag, tgt.pos);
        let spot = null;
        for (let c = 0; c < BOARD_COLS && !spot; c++) {
          const p2 = { c: c, r: 0 };
          const held = occ[tgt.tag][kOf(toG(tgt.tag, p2))];
          if (!held || held === tgt) spot = p2;
        }
        if (spot) {
          delete occ[tgt.tag][kOf(from)];
          tgt.pos = spot;
          occ[tgt.tag][kOf(toG(tgt.tag, spot))] = tgt;
        }
        const trueDmg = Math.max(1, Math.round(u.atk * 0.4));
        tgt.hp -= trueDmg;
        if (tgt.hp <= 0) { tgt.hp = 0; tgt.alive = false; }
        events.push({ t: t, a: u.tag, from: u.idx, to: tgt.idx, dmg: trueDmg, kind: 'skill', skill: u.five.name, dead: !tgt.alive });
        if (!tgt.alive) onKill(u, tgt);
      }
    };

    // ---- 每 tick 的被动结算（福气临门）----
    const tickPassive = (tt) => {
      [[A, B], [B, A]].forEach((pair) => {
        const side = pair[0];
        // 瑟提·霸王之躯：首次半血获得护盾与攻击加成（每场一次）
        side.forEach((u) => {
          if (!u.alive || u.key !== 'seti' || u.setiUsed) return;
          if (u.hp <= u.maxHp * 0.5) {
            u.setiUsed = true;
            u.shield += Math.round(u.maxHp * 0.35);
            u.atk = Math.round(u.atk * 1.25);
            events.push({ t: tt, a: u.tag, from: u.idx, to: u.idx, dmg: Math.round(u.maxHp * 0.35), kind: 'shield', skill: '霸王之躯' });
          }
        });
        // 永恒之森：每 2 秒叠一层（双抗 / 攻击 / 法强），最多 5 层
        side.forEach((u) => {
          if (!u.alive || !u.act || !u.act.senlin) return;
          if (traitDef0(u.key).indexOf('senlin') < 0) return;
          const cfg = TRAITS.senlin.stack;
          if (u.forestStack >= cfg.max) return;
          u.forestT = (u.forestT || 0) + 1;
          if (u.forestT < cfg.every) return;
          u.forestT = 0;
          u.forestStack += 1;
          const lv = u.act.senlin - 1;
          u.armor = Math.round(u.armor * (1 + TRAITS.senlin.eff.armor[lv] * cfg.ratio));
          u.atk = Math.round(u.atk * (1 + TRAITS.senlin.eff.atk[lv] * cfg.ratio));
          u.sp += TRAITS.senlin.eff.armor[lv] * cfg.ratio * 0.5;
          events.push({ t: tt, a: u.tag, from: u.idx, to: u.idx, dmg: 0, kind: 'buff', skill: '永恒之森', stack: u.forestStack });
        });
        // 天神：血量跌破 50% 立即飞升（与「攻击满 6 次」两条路径互不冲突）
        side.forEach((u) => {
          if (!u.alive || u.ascended || !u.act || !u.act.tianshen) return;
          if (traitDef0(u.key).indexOf('tianshen') < 0) return;
          if (u.hp <= u.maxHp * 0.5) ascend(u, tt);
        });
        // 夜影潜行倒计时
        side.forEach((u) => { if (u.stealthT > 0) u.stealthT -= 1; });
        // 腥红之月：队伍掉到一半血就召唤加里奥（每场一次）
        summonGalio(side, pair[1], (side[0] && side[0].act) || {}, side[0] ? side[0].tag : 'A', tt);
        // 基兰·时间馈赠：每场第一次有友军阵亡时，以 40% 生命复活
        const zl = side.find((u) => u.alive && u.key === 'jilan' && !u.reviveUsed);
        if (!zl) return;
        const dead = side.find((u) => !u.alive && !u.revived);
        if (!dead) return;
        zl.reviveUsed = true;
        dead.revived = true;
        dead.alive = true;
        dead.hp = Math.max(1, Math.round(dead.maxHp * 0.4));
        dead.shield = 0;
        dead.stunT = 0;
        occ[dead.tag][kOf(toG(dead.tag, dead.pos))] = dead;
        events.push({ t: tt, a: dead.tag, from: dead.idx, to: dead.idx, dmg: dead.hp, kind: 'heal', skill: '时间馈赠' });
      });
    };

    while (t < MAX_T && A.some((u) => u.alive) && B.some((u) => u.alive)) {
      t += 1;
      [[A, B], [B, A]].forEach((pair) => {
        const side = pair[0], foe = pair[1];
        side.forEach((u) => {
          if (!u.alive) return;
          if (u.stunT > 0) { u.stunT -= 1; return; }
          u.atkTimer += 1;
          if (u.atkTimer < u.atkGap) return;
          const near = nearest(foe, toG(u.tag, u.pos));
          if (!near) return;
          // 射程外：先走位（走一格同样消耗一个攻击间隔）
          if (near.d > u.range) {
            u.atkTimer = 0;
            const moved = stepToward(u, foe);
            if (moved) {
              events.push({ t: t, a: u.tag, from: u.idx, kind: 'move', c: moved.c, r: moved.r });
            }
            return;
          }
          u.atkTimer = 0;
          let tgt = near.u;
          // 猎人：射程内优先集火生命百分比最低的敌人
          if (u.act && u.act.lieren && traitDef(u.key).indexOf('lieren') >= 0) {
            let best = null, bp = 1.01;
            foe.forEach((x) => {
              if (!x.alive) return;
              if (hexDist(toG(u.tag, u.pos), toG(x.tag, x.pos)) > u.range) return;
              const p = x.hp / x.maxHp;
              if (p < bp) { bp = p; best = x; }
            });
            if (best) tgt = best;
          }
          const r = dealDamage(u, tgt, 0.35, false);
          u.mana = Math.min(u.manaMax, u.mana + Math.round(MANA_PER_ATTACK * (u.manaGain || 1)));
          u.attacks = (u.attacks || 0) + 1;
          u.hits = (u.hits || 0) + 1;
          if (t === 1 || r.dead || r.crit) {
            events.push({ t: t, a: u.tag, from: u.idx, to: tgt.idx, dmg: r.dmg, crit: r.crit, dead: r.dead, kind: 'atk' });
          }
          if (r.dead) onKill(u, tgt);
          // ---- 普攻触发的羁绊 ----
          // 决斗大师：每次攻击叠一层攻速，最多 8 层
          if (u.act && u.act.juedou && traitDef0(u.key).indexOf('juedou') >= 0) {
            const cfg = TRAITS.juedou.stack;
            if (u.duelStack < cfg.max) {
              u.duelStack += 1;
              u.asMul += cfg.per[u.act.juedou - 1];
              u.atkGap = Math.max(3, Math.round(ATTACK_TICKS / u.asMul));
              events.push({ t: t, a: u.tag, from: u.idx, to: u.idx, dmg: 0, kind: 'buff', skill: '决斗大师', stack: u.duelStack });
            }
          }
          // 天神：累计 6 次攻击飞升（血量条件在 tick 里判）
          if (u.act && u.act.tianshen && traitDef0(u.key).indexOf('tianshen') >= 0 && !u.ascended
            && u.hits >= TRAITS.tianshen.ascend.hits) ascend(u, t);
          // 夜影：每 3 次攻击潜行 1.2 秒并追加魔法伤害
          if (u.act && u.act.yeying && traitDef0(u.key).indexOf('yeying') >= 0) {
            const cfg = TRAITS.yeying.shadow;
            if (u.attacks % cfg.every === 0) {
              u.stealthT = cfg.ticks;
              const extra = Math.max(1, Math.round(u.atk * cfg.dmg[u.act.yeying - 1]));
              tgt.hp -= extra;
              if (tgt.hp <= 0) { tgt.hp = 0; tgt.alive = false; }
              events.push({ t: t, a: u.tag, from: u.idx, to: tgt.idx, dmg: extra, kind: 'skill', skill: '夜影', dead: !tgt.alive });
              if (!tgt.alive) onKill(u, tgt);
            }
          }
          // 神射手：普攻弹射到额外目标（档位 = 弹射人数，伤害 50%）
          const ricN = (u.act && u.act.shenshe && traitDef(u.key).indexOf('shenshe') >= 0)
            ? Math.min(3, u.act.shenshe) : 0;
          if (ricN) {
            let hit = 0;
            foe.forEach((x) => {
              if (hit >= ricN || !x.alive || x === tgt) return;
              if (hexDist(toG(u.tag, u.pos), toG(x.tag, x.pos)) > u.range) return;
              const rr = dealDamage(u, x, 0.35 * 0.5, false);
              events.push({ t: t, a: u.tag, from: u.idx, to: x.idx, dmg: rr.dmg, kind: 'atk', ricochet: true, dead: rr.dead });
              hit++;
            });
          }
          if (u.mana >= u.manaMax && u.skill) castSkill(u, side, foe, tgt, t);
          // 永恩·绝念追击：击杀后立刻再放一次（每场最多 2 次）
          if (u.castNow) { u.castNow = false; castSkill(u, side, foe, tgt, t); }
        });
      });
      tickPassive(t);
      // 加时赛（官方机制）：常规战斗时限到了还没分出胜负，双方全部英雄提升伤害，
      // 叠加到能打死为止——本作把 400 tick 之后的每 50 tick 记为加时阶段，
      // 全体攻击力 +50%/阶段（真实伤害性质，不吃护甲以外的减免膨胀）。
      if (t === 400 && A.some((u) => u.alive) && B.some((u) => u.alive)) {
        events.push({ t: t, kind: 'overtime', overtime: 1 });
      }
      if (t > 400 && t % 50 === 0 && A.some((u) => u.alive) && B.some((u) => u.alive)) {
        const stage = Math.floor((t - 400) / 50) + 1;
        A.concat(B).forEach((u) => { if (u.alive) u.atk = Math.round(u.atk * 1.5); });
        events.push({ t: t, kind: 'overtime', overtime: stage });
      }
    }
    const aliveA = A.filter((u) => u.alive).length;
    const aliveB = B.filter((u) => u.alive).length;
    let winner;
    let draw = false;
    if (aliveA !== aliveB) winner = aliveA > aliveB ? 'A' : 'B';
    else {
      const hpA = A.filter((u) => u.alive).reduce((s, u) => s + u.hp, 0);
      const hpB = B.filter((u) => u.alive).reduce((s, u) => s + u.hp, 0);
      if (hpA === hpB) {
        // 官方：双方完全打平算平局，两个玩家都按失败方吃伤害，连胜一起清零
        draw = true;
        winner = 'A';
      } else {
        winner = hpA >= hpB ? 'A' : 'B';
      }
    }
    const survivors = winner === 'A' ? aliveA : aliveB;
    return { winner: winner, draw: draw, events: events, survivors: survivors, ticks: t, A: A, B: B };
  };

  TacticsEngine.prototype.nextRound = function () {
    // 兜底：上一回合的选秀/机遇如果玩家没点（直接又开战），自动替他选一个，
    // 否则弹层会一直挂着、玩家白丢一次强化。
    if (this.pending === 'augment' && this.augOffer) {
      this.players.forEach((p) => {
        if (p.isHuman && p.alive && !p._augPicked) this.pickAugment(p, Math.floor(this.rng() * this.augOffer.length));
      });
    } else if (this.pending === 'carousel' && this.carouselPool && this.carouselPool.length) {
      // 选秀没点完：按出发顺序把剩余全部分掉（真人自动拿第一个）
      this.forceFinishCarousel();
    }
    // 清掉上一回合的临时提示（宝库/保底），前端据此判断「本回合有没有新奖励」
    this.players.forEach((p) => { p._lastLoot = null; p._lastBall = null; p._lastFortune = null; p._lastMonster = null; });
    const alive = this.players.filter((p) => p.alive);
    if (alive.length <= 1) { this.phase = 'over'; return this.finish(); }
    const pool = alive.slice();
    pool.forEach((p) => { p.lastOpp = null; });
    const pairs = [];
    while (pool.length >= 2) {
      const a = pool.shift();
      let idx = pool.findIndex((p) => p.id !== a.lastOpp);
      if (idx < 0) idx = 0;
      const b = pool.splice(idx, 1)[0];
      a.lastOpp = b.id; b.lastOpp = a.id;
      pairs.push([a, b]);
    }
    const results = [];
    if (this.isMonsterRound(this.round)) {
      // 野怪回合：全员各打同一套野怪，不配对、不更新连胜
      this.resolveMonsters(results);
    } else {
    pairs.forEach((pair) => {
      const a = pair[0], b = pair[1];
      const sim = this.simulate(a.board, b.board, a.aug, b.aug, { A: a, B: b });
      const winner = sim.winner === 'A' ? a : b;
      const loser = sim.winner === 'A' ? b : a;
      // 官方：平局双方都算失败（都掉血、连胜都清零）
      if (sim.draw) {
        [a, b].forEach((p) => {
          const dmg = this.pvpDamage(this.round, sim.survivors);
          p.hp -= dmg;
          p.streak = 0;
          if (p.hp <= 0) { p.hp = 0; p.alive = false; }
          results.push({ a: p.id, b: (p === a ? b : a).id, winner: -1, draw: true, dmg: dmg, survivors: sim.survivors, sim: sim });
        });
        return;
      }
      const dmg = this.pvpDamage(this.round, sim.survivors, sim.winner === 'A' ? sim.A : sim.B);
      loser.hp -= dmg;
      winner.streak = winner.streak >= 0 ? winner.streak + 1 : 1;
      loser.streak = loser.streak <= 0 ? loser.streak - 1 : -1;
      // 三国猛将：赢下一场对抗玩家的战斗后，全队加成 +10%（最多 5 层，输了不清零）
      if ((this.activeTraits(winner.board).sanguo || 0) > 0) {
        winner.sanguoStacks = Math.min(5, (winner.sanguoStacks || 0) + 1);
        if (winner.isHuman) {
          this.log.push(`🀄 三国猛将叠到 ${winner.sanguoStacks} 层（+${winner.sanguoStacks * 10}% 生命与法强）`);
        }
      }
      // 耐心学习：与玩家战斗后胜 +2 经验 / 负 +3 经验
      if (winner.aug && winner.aug.xpWin) this.grantXp(winner, winner.aug.xpWin);
      if (loser.aug && loser.aug.xpLose) this.grantXp(loser, loser.aug.xpLose);
      results.push({ a: a.id, b: b.id, winner: winner.id, dmg: dmg, survivors: sim.survivors, sim: sim });
      // ★ 恭喜发财保底：首次跌破 50 血，胖胖龙送一颗超大法球（金币 + 2 件装备）
      if (!loser._ball50 && loser.hp <= 50 && loser.hp > 0) {
        loser._ball50 = true;
        loser.gold += 18;
        for (let i = 0; i < 2; i++) {
          const keys = Object.keys(ITEMS);
          this.grabItem(loser, keys[Math.floor(this.rng() * keys.length)]);
        }
        loser._lastBall = { gold: 18, items: 2 };
        this.log.push(`🎁 ${loser.name} 首次跌破 50 血，胖胖龙送来保底大法球（+18 金 + 2 装备）`);
      }
      if (loser.hp <= 0) { loser.hp = 0; loser.alive = false; }
      // ★ 福星：败方场上福星羁绊生效 → 积攒福气；胜方有福气 → 立刻开袋（收菜）
      const lFux = this.activeTraits(loser.board).fuxing || 0;
      if (lFux && loser.alive) {
        loser._fortune = (loser._fortune || 0) + lFux;
        // 对齐官方福星「连败收菜」：连败层数越多奖励越厚，5/7/9 连败额外掉金铲铲（福星转职核心）
        loser._fuxingLoseStreak = (loser._fuxingLoseStreak || 0) + 1;
        const stk = loser._fuxingLoseStreak;
        if (stk === 5 || stk === 7 || stk === 9) {
          this.grabItem(loser, 'spatula');
          loser._lastFortuneSpade = stk;
          this.log.push(`🧧 ${loser.name} 福星 ${stk} 连败，收菜奖励掉落金铲铲（福星转职材料）`);
        }
      }
      if (winner._fortune > 0) this.openFortune(winner);
    });
    if (pool.length === 1) {
      const solo = pool[0];
      const ghost = alive.find((p) => p.id !== solo.id) || solo;
      const sim = this.simulate(solo.board, ghost.board.map((u) => Object.assign({}, u, { items: (u.items || []).slice() })), solo.aug, ghost.aug, { A: solo, B: ghost });
      if (sim.winner === 'B') {
        const dmg = this.pvpDamage(this.round, sim.survivors, sim.B); solo.hp -= dmg;
        if (solo.hp <= 0) { solo.hp = 0; solo.alive = false; }
        const sf = this.activeTraits(solo.board).fuxing || 0;
        if (sf && solo.alive) {
          solo._fortune = (solo._fortune || 0) + sf;
          solo._fuxingLoseStreak = (solo._fuxingLoseStreak || 0) + 1;
          const stk = solo._fuxingLoseStreak;
          if (stk === 5 || stk === 7 || stk === 9) {
            this.grabItem(solo, 'spatula');
            solo._lastFortuneSpade = stk;
            this.log.push(`🧧 ${solo.name} 福星 ${stk} 连败，收菜奖励掉落金铲铲`);
          }
        }
      } else if (solo._fortune > 0) {
        this.openFortune(solo);
      }
      results.push({ a: solo.id, b: -1, winner: sim.winner === 'A' ? solo.id : -1, dmg: 0, survivors: sim.survivors, sim: sim });
    }
    }
    this.players.filter((p) => !p.alive || p.hp <= 0).forEach((p) => {
      if (!p.rank) p.rank = this.players.filter((x) => x.alive).length + 1;
    });

    this.players.forEach((p) => {
      if (!p.alive) return;
      const inc = this.incomePreview(p);
      p.gold += inc.total;
      p._lastGain = inc.total;
      // 官方：每个回合自动获得 2 点经验（对阵玩家与野怪回合都算），与购买经验叠加
      this.grantXp(p, 2);
      // 金治百病：持有至少 50 金时回 3 血（回血与金币都对齐官方描述）
      const aug = p.aug || {};
      if (aug.hpIf50 && p.gold >= 50) p.hp = Math.min(BASE_HP, p.hp + aug.hpIf50);
      // 纷乱头脑 / 升级咯：每回合开始获得经验
      if (aug.xpRound) this.grantXp(p, aug.xpRound);
      // 珍藏财宝：每回合开始获得 1 件随机基础装备
      if (aug.itemRound) {
        for (let i = 0; i < aug.itemRound; i++) {
          const keys = Object.keys(ITEMS);
          this.grabItem(p, keys[Math.floor(this.rng() * keys.length)]);
        }
      }
      // ★ 恭喜发财宝库：固定回合掉战利品法球（金币 + 装备，越往后越大）
      if (LOOT_ROUNDS.indexOf(this.round) >= 0) {
        p._lastLoot = this.lootOrb(p, this.round);
      }
      // 装备掉落按阶段推进：前期少、后期多，第 4/7/10 回合保底多给一件
      // （原版是分阶段的战利品球，这里用「概率随回合递增 + 关键回合保底」还原节奏）
      const drops = this.itemDropFor(this.round);
      for (let i = 0; i < drops; i++) {
        const keys = Object.keys(ITEMS);
        const k = keys[Math.floor(this.rng() * keys.length)];
        this.grabItem(p, k);
      }
      if (!p.locked) this.rollShop(p, true);
      if (!p.isHuman) this.aiTurn(p);
    });
    this.round += 1;
    if (this.players.filter((p) => p.alive).length <= 1) { this.phase = 'over'; this.finish(); return { ok: true, results: results, round: this.round, pending: null }; }

    // 回合开始前的固定环节：选秀（共享转盘抢棋子）与江湖机遇（强化 3 选 1）
    // 两者回合错开配置，这里是「下一回合要不要弹层」的唯一入口。
    let pending = null;
    if (CAROUSEL_ROUNDS.indexOf(this.round) >= 0 && this.players.filter((p) => p.alive).length > 1) {
      this.openCarousel();
      pending = 'carousel';
    } else if (AUGMENT_ROUNDS.indexOf(this.round) >= 0) {
      this.offerAugments();
      pending = 'augment';
    }
    return { ok: true, results: results, round: this.round, pending: pending };
  };

  // ==================== 江湖机遇（强化 3 选 1） ====================
  // 刷新符文：花金币重随本次 3 个选项（对齐金铲铲强化符文的刷新按钮）
  TacticsEngine.prototype.rerollAugment = function (playerOrIdx) {
    const player = (typeof playerOrIdx === 'number') ? this.me : playerOrIdx;
    if (this.pending !== 'augment' || !this.augOffer) return { ok: false, error: '当前没有机遇可选' };
    if (!player) return { ok: false, error: '玩家不存在' };
    if (player._augPicked) return { ok: false, error: '你已经选过了' };
    // 官方：每次强化选择都有 1 次免费刷新，用掉之后才花金币
    const free = !player._augRerolled;
    if (!free && player.gold < AUGMENT_REROLL_COST) return { ok: false, error: `金币不足（需 ${AUGMENT_REROLL_COST} 金）` };
    if (!free) player.gold -= AUGMENT_REROLL_COST;
    player._augRerolled = true;
    // 从没出现过的符文里重抽 3 个；不足 3 个则允许复用全部池
    const pool = this.augmentPoolForRound();
    const picked = [];
    const bag = pool.slice();
    while (picked.length < 3 && bag.length) {
      picked.push(bag.splice(Math.floor(this.rng() * bag.length), 1)[0]);
    }
    this.augOffer = picked;
    picked.forEach((k) => { if (this.offeredAugments.indexOf(k) < 0) this.offeredAugments.push(k); });
    // AI 在 offerAugments 时已单独选过并保持其效果；刷新只重随人类面前的选项，
    // 不让 AI 重选，避免属性被重复叠加。
    this.log.push(`🔄 ${player.name} 刷新了强化符文${free ? '（免费）' : `（-${AUGMENT_REROLL_COST} 金）`}`);
    return { ok: true, offer: picked.slice(), gold: player.gold, cost: free ? 0 : AUGMENT_REROLL_COST, free: free };
  };

  // 按当前回合决定强化符文的候选池：2-1 偏银、3-2 偏金、4-2 偏棱彩（对齐官方品质递进）
  TacticsEngine.prototype.augmentPoolForRound = function () {
    const pref = AUGMENT_TIER_BY_ROUND[this.round] || [1, 2, 3];
    let rest = Object.keys(AUGMENTS).filter((k) => this.offeredAugments.indexOf(k) < 0 && pref.indexOf(AUGMENTS[k].tier) >= 0);
    if (rest.length < 3) rest = Object.keys(AUGMENTS).filter((k) => this.offeredAugments.indexOf(k) < 0);
    return rest.length >= 3 ? rest : Object.keys(AUGMENTS);
  };

  TacticsEngine.prototype.offerAugments = function () {
    const pool = this.augmentPoolForRound();
    const picked = [];
    const bag = pool.slice();
    while (picked.length < 3 && bag.length) {
      picked.push(bag.splice(Math.floor(this.rng() * bag.length), 1)[0]);
    }
    this.augOffer = picked;
    picked.forEach((k) => { if (this.offeredAugments.indexOf(k) < 0) this.offeredAugments.push(k); });
    this.pending = 'augment';
    // 联机时可能有多个人类座位：每个真人各选一次，全部选完才收起弹层
    this.players.forEach((p) => { p._augPicked = false; p._augRerolled = false; });
    // AI 立即选（人类等前端点选）
    this.players.forEach((p) => {
      if (!p.alive || p.isHuman) return;
      this.pickAugment(p, this.aiAugmentChoice(p, picked));
    });
    return { ok: true, offer: picked.slice() };
  };

  // AI 选机遇：按风格给权重（激进拿攻击/暴击，eco 拿经济，坦克拿生命/减伤）
  TacticsEngine.prototype.aiAugmentChoice = function (p, offer) {
    const styleBias = {
      aggro: { atk: 3, crit: 3, sp: 3, as: 2, hp: 1, armor: 1, gold: 0.7, interest: 0.7, dr: 0.6 },
      eco:   { gold: 3, interest: 3, xp: 2.5, luck: 2.5, atk: 1, hp: 1, crit: 1, armor: 1, as: 1, sp: 1, dr: 0.8 },
      tank:  { hp: 3, armor: 3, dr: 3, atk: 1.2, crit: 1, sp: 1, as: 1, gold: 1, interest: 1 },
    }[p.aiStyle || 'aggro'];
    let best = 0, bestScore = -1;
    offer.forEach((k, i) => {
      const eff = AUGMENTS[k].eff;
      let sc = 0;
      Object.keys(eff).forEach((key) => { sc += (styleBias[key] || 1) * (eff[key] > 1 ? eff[key] / 10 : eff[key]); });
      sc += this.rng() * 0.05;
      if (sc > bestScore) { bestScore = sc; best = i; }
    });
    return best;
  };

  TacticsEngine.prototype.pickAugment = function (playerOrIdx, maybeIdx) {
    // 兼容两种调用：pickAugment(idx)（单人，默认自己）与 pickAugment(player, idx)（联机指定座位）
    const player = (typeof playerOrIdx === 'number') ? this.me : playerOrIdx;
    const idx = (typeof playerOrIdx === 'number') ? playerOrIdx : maybeIdx;
    if (!this.augOffer) return { ok: false, error: '当前没有机遇可选' };
    if (!player) return { ok: false, error: '玩家不存在' };
    if (player._augPicked) return { ok: false, error: '你已经选过了' };
    const key = this.augOffer[idx];
    if (!key) return { ok: false, error: '该选项不存在' };
    const a = AUGMENTS[key];
    const aug = player.aug || (player.aug = { atk: 0, hp: 0, armor: 0, sp: 0, as: 0, crit: 0, dr: 0, gold: 0, interest: 0, luck: 0 });
    Object.keys(a.eff).forEach((k) => {
      if (k === 'items') {
        for (let i = 0; i < a.eff.items; i++) {
          const keys = Object.keys(ITEMS);
          const ik = keys[Math.floor(this.rng() * keys.length)];
          this.grabItem(player, ik);
        }
      } else if (k === 'xp') {
        this.grantXp(player, a.eff.xp);
      } else if (k === 'goldNow') {
        // 立刻到账的金币（商业基金 / 对冲基金 / 前进之路）
        player.gold += a.eff.goldNow;
      } else {
        aug[k] = (aug[k] || 0) + a.eff[k];
      }
    });
    player.augments = player.augments || [];
    player.augments.push({ key: key, name: a.name, icon: a.icon, desc: a.desc });
    this.log.push(`✦ ${player.name} 选了机遇「${a.name}」`);
    player._augPicked = true;
    // 只有所有存活的人类都选完，才收起机遇弹层（单人时等于选完即关）
    const humans = this.players.filter((p) => p.isHuman && p.alive);
    if (humans.every((p) => p._augPicked)) this.pending = null;
    return { ok: true, augment: a, waiting: this.pending === 'augment' };
  };

  // ==================== 选秀（共享转盘） ====================
  // 官方规则：血量越低越先出发，每人各挑 1 个（棋子 + 1 件装备）。
  // 本作按当前生命升序排定出发顺序，轮到 AI 自动挑，轮到真人时弹层等待点选。
  TacticsEngine.prototype.openCarousel = function () {
    const costPool = [2, 2, 3, 3, 4, 4, 3, 2];
    const itemKeys = Object.keys(ITEMS);
    const pool = [];
    for (let i = 0; i < 8; i++) {
      let cost = costPool[i];
      let cands = Object.keys(UNITS).filter((k) => UNITS[k].cost === cost && this.pool[k] > 0);
      if (!cands.length) cands = Object.keys(UNITS).filter((k) => this.pool[k] > 0);
      if (!cands.length) break;
      const key = cands[Math.floor(this.rng() * cands.length)];
      this.pool[key] -= 1;
      const ik = itemKeys[Math.floor(this.rng() * itemKeys.length)];
      pool.push({ key: key, itemKey: ik });
    }
    this.carouselPool = pool;
    this.pending = 'carousel';
    this.players.forEach((p) => { p._carouselPicked = false; });
    // 官方：血量最低者优先出发（升序）
    this.carouselOrder = this.players.filter((p) => p.alive).slice().sort((a, b) => a.hp - b.hp);
    this.advanceCarousel();
    return { ok: true, pool: pool.slice() };
  };

  // 取走一个池中棋子（内部方法，不校验轮次）
  TacticsEngine.prototype._carouselTake = function (player, idx) {
    const slot = this.carouselPool[idx];
    if (!slot) return null;
    this.carouselPool.splice(idx, 1);
    player._carouselPicked = true;
    const item = { key: slot.itemKey, name: ITEMS[slot.itemKey].name, icon: ITEMS[slot.itemKey].icon, stat: Object.assign({}, ITEMS[slot.itemKey].stat) };
    const got = this.addUnit(player, slot.key, [item]);
    return { unit: UNITS[slot.key].name, item: item.name, got: got };
  };

  // AI 选秀：优先拿高费棋子，金铲铲额外加权
  TacticsEngine.prototype.aiCarouselPick = function () {
    let best = 0, bestScore = -1;
    (this.carouselPool || []).forEach((slot, i) => {
      const sc = UNITS[slot.key].cost * 10 + (slot.itemKey === 'spatula' ? 18 : 0) + this.rng() * 3;
      if (sc > bestScore) { bestScore = sc; best = i; }
    });
    return best;
  };

  // 推进选秀：依次让队首 AI 自动挑选，直到轮到真人或全部选完
  TacticsEngine.prototype.advanceCarousel = function () {
    while (this.carouselPool && this.carouselPool.length && this.carouselOrder && this.carouselOrder.length) {
      const p = this.carouselOrder[0];
      if (!p || !p.alive) { this.carouselOrder.shift(); continue; }
      if (p.isHuman) return;            // 等真人点选
      this.carouselOrder.shift();
      this._carouselTake(p, this.aiCarouselPick());
    }
    if (!this.carouselPool || !this.carouselPool.length || !this.carouselOrder || !this.carouselOrder.length) {
      this.carouselPool = null;
      this.carouselOrder = null;
      this.pending = null;
    }
  };

  // 兜底：回合要往下走了，剩下的按出发顺序全部分掉（真人自动拿第一个）
  TacticsEngine.prototype.forceFinishCarousel = function () {
    while (this.carouselPool && this.carouselPool.length && this.carouselOrder && this.carouselOrder.length) {
      const p = this.carouselOrder.shift();
      if (!p || !p.alive || p._carouselPicked) continue;
      this._carouselTake(p, 0);
    }
    this.carouselPool = null;
    this.carouselOrder = null;
    this.pending = null;
  };

  TacticsEngine.prototype.pickCarousel = function (playerOrIdx, maybeIdx) {
    // 兼容 pickCarousel(idx)（单人）与 pickCarousel(player, idx)（联机）
    const player = (typeof playerOrIdx === 'number') ? this.me : playerOrIdx;
    const idx = (typeof playerOrIdx === 'number') ? playerOrIdx : maybeIdx;
    if (!this.carouselPool || !this.carouselPool.length) return { ok: false, error: '当前没有选秀' };
    if (!player) return { ok: false, error: '玩家不存在' };
    if (player._carouselPicked) return { ok: false, error: '你已经挑过了' };
    const slot = this.carouselPool[idx];
    if (!slot) return { ok: false, error: '该位置已空' };
    const r = this._carouselTake(player, idx);
    // 从出发队列里移除该玩家
    if (this.carouselOrder) {
      const oi = this.carouselOrder.indexOf(player);
      if (oi >= 0) this.carouselOrder.splice(oi, 1);
    }
    // 继续推进（后续 AI 自动挑，直到轮到下一位真人）
    this.advanceCarousel();
    return { ok: true, unit: r.unit, item: r.item, others: [], waiting: this.pending === 'carousel', refund: !!(r.got && r.got.refund) };
  };

  TacticsEngine.prototype.aiTurn = function (p) {
    const cap = this.boardCap(p);
    if (p.level < 7 && p.gold >= XP_COST + 8) this.buyXp(p);
    let guard = 0;
    while (guard++ < 40) {
      const options = p.shop.map((k, i) => ({ k, i, c: this.shopCost(p, i), ch: !!(p.chosen && p.chosen[i]) }))
        .filter((x) => x.k && x.c <= p.gold);
      if (!options.length) break;
      // 天选优先（2 星 + 额外羁绊，等于省了 3 张牌），其余按「已有张数 + 费用」贪心
      options.sort((x, y) => {
        if (x.ch !== y.ch) return x.ch ? -1 : 1;
        const sx = p.bench.concat(p.board).filter((u) => u.key === x.k).length * 10 + UNITS[x.k].cost;
        const sy = p.bench.concat(p.board).filter((u) => u.key === y.k).length * 10 + UNITS[y.k].cost;
        return sy - sx;
      });
      const pick = options[0];
      const cost = pick.c;
      // 经济型 AI 不砸钱买天选（三倍价太伤经济）
      if (pick.ch && p.aiStyle === 'eco' && p.gold < 20) break;
      if (p.aiStyle === 'eco' && p.gold - cost < 10 && p.gold >= 10) break;
      if (p.gold - cost < 2) break;
      this.buy(p, pick.i);
    }
    p.bench.slice().sort((a, b) => (UNITS[b.key].cost * b.star) - (UNITS[a.key].cost * a.star)).forEach((u) => {
      if (p.board.length >= cap) return;
      const idx = p.bench.indexOf(u);
      if (idx >= 0) this.deploy(p, idx);
    });
    if (p.items.length && p.board.length) {
      const target = p.board.slice().sort((a, b) => UNITS[b.key].cost - UNITS[a.key].cost)[0];
      const ti = p.board.indexOf(target);
      let g2 = 0;
      while (p.items.length && g2++ < 3) this.equip(p, 0, 'board', ti);
    }
  };

  TacticsEngine.prototype.finish = function () {
    const rankList = this.players.slice().sort((a, b) => {
      if (a.alive !== b.alive) return a.alive ? -1 : 1;
      return (a.rank || 99) - (b.rank || 99);
    });
    rankList.forEach((p, i) => { p.rank = i + 1; });
    return { ok: true, ranking: rankList.map((p) => ({ id: p.id, name: p.name, hp: p.hp, rank: p.rank, isHuman: p.isHuman })) };
  };

  TacticsEngine.prototype.start = function () {
    // ★ 恭喜发财：开局全员送「同品阶」的 4 费或 5 费棋子（等阶一致，不是各抽各的）
    //   四费开局时，棋子自带一件适配定位的神器；同时把等级提到 2，否则五费上不了场。
    const tier = this.rng() < 0.5 ? 4 : 5;
    this.giftTier = tier;
    const cands = Object.keys(UNITS).filter((k) => UNITS[k].cost === tier);
    this.players.forEach((p) => {
      const key = cands[Math.floor(this.rng() * cands.length)];
      let art = null;
      if (tier === 4) {
        const artKey = ARTIFACT_FOR[key] || Object.keys(ARTIFACTS)[Math.floor(this.rng() * Object.keys(ARTIFACTS).length)];
        const a = ARTIFACTS[artKey];
        art = { key: artKey, name: a.name, icon: a.icon, stat: Object.assign({}, a.stat), artifact: true };
      }
      this.addUnit(p, key, art ? [art] : []);
      if (p.level < 2) { p.level = 2; p.xp = 0; }
      // 开局赠送的棋子直接上场：第 1 回合就是野怪，不能让玩家先手忙脚乱
      if (p.bench.length) this.deploy(p, p.bench.length - 1, null);
      p._gift = { key: key, name: UNITS[key].name, tier: tier, artifact: art ? art.name : null };
      this.rollShop(p, true);
      // 起手给 1 件基础装备
      const keys = Object.keys(ITEMS);
      const k = keys[Math.floor(this.rng() * keys.length)];
      p.items.push({ key: k, name: ITEMS[k].name, icon: ITEMS[k].icon, stat: Object.assign({}, ITEMS[k].stat) });
      if (!p.isHuman) this.aiTurn(p);
    });
    this.log.push(`🎊 恭喜发财：本局开局品阶 ${tier} 费，全员各得一张 ${tier} 费${tier === 4 ? '（自带神器）' : ''}`);
    return { ok: true, round: this.round, giftTier: tier };
  };

  // 胖胖龙宝库：回合越往后法球越大（金币 + 装备）
  TacticsEngine.prototype.lootOrb = function (player, round) {
    const r = Number(round) || 1;
    const tier = r <= 4 ? 1 : r <= 10 ? 2 : 3;
    const gold = [0, 8, 14, 20][tier];
    let n = tier === 1 ? 1 : (tier === 2 ? (this.rng() < 0.5 ? 2 : 1) : 2);
    player.gold += gold;
    for (let i = 0; i < n; i++) {
      const keys = Object.keys(ITEMS);
      this.grabItem(player, keys[Math.floor(this.rng() * keys.length)]);
    }
    return { tier: tier, gold: gold, items: n };
  };

  // 野怪回合结算：赢→金币+装备；输→掉血（不影响连胜/连败）
  TacticsEngine.prototype.resolveMonsters = function (results) {
    const mb = this.monsterBoard(this.round);
    const goldBase = this.round <= 4 ? 2 : (this.round <= 11 ? 3 : 4);
    const itemN = this.round <= 4 ? 2 : 1;
    this.players.filter((p) => p.alive).forEach((p) => {
      const foe = mb.map((u) => Object.assign({}, u, { items: [] }));
      const sim = this.simulate(p.board, foe, p.aug, null, { A: p, B: null });
      const win = sim.winner === 'A';
      let gold = 0, items = 0, dmg = 0;
      if (win) {
        gold = goldBase;
        p.gold += gold;
        items = itemN;
        for (let i = 0; i < items; i++) {
          const keys = Object.keys(ITEMS);
          this.grabItem(p, keys[Math.floor(this.rng() * keys.length)]);
        }
      } else {
        dmg = Math.min(8, 2 + Math.floor(this.round / 6));
        p.hp -= dmg;
        if (p.hp <= 0) { p.hp = 0; p.alive = false; }
      }
      p._lastMonster = { win: win, gold: gold, items: items, dmg: dmg };
      results.push({
        a: p.id, b: -1, winner: win ? p.id : -1, dmg: dmg,
        survivors: sim.survivors, sim: sim, monster: true,
      });
      this.log.push(win
        ? `🐗 ${p.name} 打野胜利：+${gold} 金${items ? ` +${items} 件装备` : ''}`
        : `🐗 ${p.name} 打野失败：-${dmg} 血`);
    });
    return results;
  };

  // 当前回合是不是野怪回合
  TacticsEngine.prototype.isMonsterRound = function (round) {
    const r = Number(round) || this.round;
    return MONSTER_ROUNDS.indexOf(r) >= 0;
  };

  // 该回合的野怪阵容（所有玩家打同一套，位置固定，方便前端预览）
  TacticsEngine.prototype.monsterBoard = function (round) {
    const r = Number(round) || 1;
    let conf;
    if (r <= 4) {
      const idx = Math.max(0, Math.min(2, r - 2));   // 1-2/1-3/1-4 → 近战 / +远程 / +炮车
      conf = [['m_jinzhan'], ['m_jinzhan', 'm_yuancheng'], ['m_jinzhan', 'm_yuancheng', 'm_paoche']][idx];
    } else if (r <= 7) conf = ['m_shijiachong', 'm_shijiachong'];
    else if (r <= 11) conf = ['m_anyelang', 'm_anyelang', 'm_anyelang'];
    else if (r <= 15) conf = ['m_fengzuiniao', 'm_fengzuiniao', 'm_fengzuiniao'];
    else if (r <= 19) conf = ['m_diyalong', 'm_fengzuiniao'];
    else if (r <= 23) conf = ['m_xianfeng', 'm_anyelang'];
    else conf = ['m_yuangu', 'm_diyalong'];
    return conf.map((k, i) => ({ key: k, star: 1, pos: { c: 1 + i * 2, r: 1 }, items: [] }));
  };

  // 下回合收入明细：基础 + 利息 + 连胜/连败 + 商贩羁绊 + 江湖机遇  // 下回合收入明细：基础 + 利息 + 连胜/连败 + 商贩羁绊 + 江湖机遇
  // 结算与「点金币看明细」共用这一处，避免两套公式漂移
  TacticsEngine.prototype.incomePreview = function (player) {
    const act = this.activeTraits(player.board || []);
    const aug = player.aug || {};
    const base = 5;
    // 对冲基金：利息无上限（用极大上限表达，官方是「没有上限」）
    // 官方收入规则：基础 5 金 + 利息（每 10 金 1 利息，上限 5）+ 连胜/连败奖励
    //   连胜/连败：2~3 连 +1 金、4 连 +2 金、5 连及以上 +3 金
    const interestCap = aug.interestNoCap ? 999 : 5 + (aug.interest || 0);
    const interest = Math.min(interestCap, Math.floor(player.gold / 10));
    const st = Math.abs(player.streak || 0);
    const streakBonus = st >= 5 ? 3 : st >= 4 ? 2 : st >= 2 ? 1 : 0;
    // 福星（官方 3/6 档）不再直接产金，改为战败积福、胜利开袋，故此处无羁绊金币项
    const tradeBonus = 0;
    const augGold = aug.gold || 0;
    // 金治百病：回合开始时若持有至少 50 金，额外 +3 金
    const gold50 = (aug.gold50 && player.gold >= 50) ? aug.gold50 : 0;
    return {
      base: base, interest: interest, interestCap: interestCap, streak: st,
      streakBonus: streakBonus, tradeBonus: tradeBonus, augGold: augGold, gold50: gold50,
      total: base + interest + streakBonus + tradeBonus + augGold + gold50,
    };
  };

  // ★ 福星福袋：战败累积「福气」层数，胜利后一次性开袋
  //   层数按福星羁绊档位累加（3 福星 +1 / 6 福星 +2），
  //   开袋奖励随层数线性增长——风险越大、回报越厚，这是福星模式的灵魂。
  TacticsEngine.prototype.openFortune = function (player) {
    const lv = player._fortune || 0;
    if (lv <= 0) return null;
    const gold = 3 + lv * 3;
    const items = Math.min(3, Math.ceil(lv / 3));
    player.gold += gold;
    for (let i = 0; i < items; i++) {
      const keys = Object.keys(ITEMS);
      this.grabItem(player, keys[Math.floor(this.rng() * keys.length)]);
    }
    player._fortune = 0;
    player._lastFortune = { gold: gold, items: items, lv: lv };
    // 收菜后连败清零（对齐官方：胜利开袋即重置福星连败层数）
    player._fuxingLoseStreak = 0;
    this.log.push(`🧧 ${player.name} 福星开袋：${lv} 层福气 → +${gold} 金${items ? ' + ' + items + ' 件装备' : ''}`);
    return player._lastFortune;
  };

  return {
    TacticsEngine, UNITS, TRAITS, ITEMS, CRAFT, SHOP_ODDS, CHOSEN_CHANCE, CHOSEN_COST_ODDS, CHOSEN_BONUS, FIVE_BONUS, XP_TABLE, STAR_MUL,
    POOL_COUNT, BASE_HP, MAX_ITEMS_PER_UNIT,
    AUGMENTS, AUGMENT_ROUNDS, CAROUSEL_ROUNDS, AUGMENT_REROLL_COST,
    ARTIFACTS, ARTIFACT_FOR, LOOT_ROUNDS, MONSTERS, MONSTER_ROUNDS,
    // 棋盘：7 列 × 4 行（每方），六边形 odd-r；前端用它画格子
    BOARD_COLS, BOARD_ROWS, BOARD_CELLS, UNIT_RANGE, rangeOf,
    hexDist, idxToPos, posToIdx, neighbors, firstFreeCell,
  };
});
