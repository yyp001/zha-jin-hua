// 宠物 / 商城单一数据源（前后端共用，UMD）
// ---------------------------------------------------------------------------
// 为什么要单独一个文件：
//   宠物能否召唤、商城卖什么价、动作 id 是否合法，必须前后端同一份定义。
//   以前「语音包」就是这么做的（public/phrases.js），服务端 require 同一份白名单，
//   前端改了台词不会出现「服务端不认、玩家点了没反应」。宠物同样：
//     · 前端：<script src="pets.js"> 直接用
//     · 服务端：const PETS = require('./public/pets.js')
// 约定：
//   · PETS 里每个 pet 的 key 必须与 public/models/pets/<key>.glb 一致
//   · ACTIONS 的 id 就是网络协议里的 action 字段，服务端只放行这里的 id
//   · 价格只改这里，商城 UI、服务端扣费、测试断言都读同一份
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Pets = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---- 宠物图鉴 ----
  // height：归一化后体高（米），按牌桌比例定，太大像真牲口趴在桌上
  // price：购买所需的欢乐分（用户约定 1000 分 / 只）
  // 资源：Microsoft Rocketbox（MIT），与人物模型同源同许可
  const PET_PRICE = 1000;
  const PETS = [
    {
      key: 'dog_beagle', name: '比格犬', emoji: '🐶', price: PET_PRICE,
      traits: '大动作 · 甩尾 · 全场最活泼',
      desc: '耳朵一甩半张桌，赢牌时最能起哄的一只。',
      height: 0.38, gait: 'dog',
    },
    {
      key: 'goose_white', name: '大白鹅', emoji: '🦢', price: PET_PRICE,
      traits: '猛拍翅膀 · 伸长脖子 · 走路外八',
      desc: '牌品最差的一只：赢它要挨啄，输给它要被扇。',
      height: 0.40, gait: 'fowl',
    },
    {
      key: 'chicken_brown', name: '大公鸡', emoji: '🐔', price: PET_PRICE,
      traits: '扑腾 · 连啄 · 原地打转',
      desc: '一早上桌不打牌，专门在桌上刨食，催你快点下注。',
      height: 0.28, gait: 'fowl',
    },
    {
      key: 'duck_male', name: '绿头鸭', emoji: '🦆', price: PET_PRICE,
      traits: '摇头摆尾 · 拍翅 · 歪头看你',
      desc: '牌桌上的气氛组，顺子一到手就叫得比谁都欢。',
      height: 0.30, gait: 'fowl',
    },
  ];

  // ---- 动作库 ----
  // 全部是「骨骼程序动画」（无外部动画文件）：幅度刻意做大，让 10m 外的机位也能看清。
  // dur：动作时长（毫秒），服务端用它做防连点限流；客户端用它调度缓动曲线。
  // level：动作强度，big=true 的动作会额外触发镜头轻微震动与桌面道具抖动。
  const ACTIONS = [
    { id: 'pet_jump',     name: '原地跳',   emoji: '⬆️', dur: 1100, level: 'big',   hint: '蹦一下，落地带顿' },
    { id: 'pet_spin',     name: '转圈圈',   emoji: '🔄', dur: 1500, level: 'big',   hint: '绕自己转一圈' },
    { id: 'pet_dash',     name: '桌上游走', emoji: '🏃', dur: 2200, level: 'big',   hint: '绕桌面跑一段再回来' },
    { id: 'pet_flap',     name: '疯狂扑翅', emoji: '🪽', dur: 1400, level: 'big',   hint: '翅膀/前爪大幅扇动' },
    { id: 'pet_spin_jump',name: '跳起转体', emoji: '🤸', dur: 1600, level: 'big',   hint: '边跳边转，最花哨' },
    { id: 'pet_peck',     name: '连啄',     emoji: '🐾', dur: 1200, level: 'mid',   hint: '低头猛啄桌面' },
    { id: 'pet_shake',    name: '甩头抖毛', emoji: '💨', dur: 900,  level: 'mid',   hint: '头一甩，全身抖一抖' },
    { id: 'pet_bow',      name: '鞠躬',     emoji: '🙇', dur: 1400, level: 'mid',   hint: '低头致意 / 认输' },
    { id: 'pet_sit',      name: '坐下',     emoji: '🪑', dur: 900,  level: 'small', hint: '蹲坐，安静一会儿' },
    { id: 'pet_beg',      name: '讨赏',     emoji: '🥺', dur: 1400, level: 'small', hint: '抬眼望着你' },
  ];

  const ACTION_IDS = ACTIONS.map(function (a) { return a.id; });
  const PET_KEYS = PETS.map(function (p) { return p.key; });

  function getPet(key) { return PETS.find(function (p) { return p.key === key; }) || null; }
  function getAction(id) { return ACTIONS.find(function (a) { return a.id === id; }) || null; }
  function isValidPet(key) { return PET_KEYS.indexOf(String(key || '')) >= 0; }
  function isValidAction(id) { return ACTION_IDS.indexOf(String(id || '')) >= 0; }

  return {
    PET_PRICE: PET_PRICE,
    PETS: PETS,
    ACTIONS: ACTIONS,
    PET_KEYS: PET_KEYS,
    ACTION_IDS: ACTION_IDS,
    getPet: getPet,
    getAction: getAction,
    isValidPet: isValidPet,
    isValidAction: isValidAction,
  };
});
