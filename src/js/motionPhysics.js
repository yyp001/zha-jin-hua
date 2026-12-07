/* motionPhysics.js — 物理级动作曲线内核（引擎中立，纯数值，无 THREE 依赖）
 *
 * 目的：把「单一正弦 w = sin(p·π)」替换成带预备 / 发力 / 过冲 / 跟随 / 归位的物理包络，
 *       并提供骨骼错峰、阻尼弹簧次级运动、拟真 idle。所有人物动作系统共用这一套。
 *
 * 关键概念：
 *   - envelope(p, spec)：一次「发力动作」的权重曲线。p∈[0,1] 线性进度，返回值约 [-0.35, 1.18]。
 *       ① 预备 anticipation：发力前反向蓄力（负值），幅度由 spec.ant 决定；
 *       ② 发力 action：快速冲到峰值并轻微过冲（>1），由 spec.overshoot 决定；
 *       ③ 跟随 follow-through：过冲后阻尼回落；
 *       ④ 归位 settle：小幅余振衰减到 0。
 *   - bone(p, spec, delay)：在 envelope 基础上按 delay∈[0,1] 做时间错峰，近端骨骼 delay 小先动、远端大后动。
 *   - spring：二阶临界阻尼弹簧，用于头部/身体的次级跟随（目标突变时自然过冲回弹）。
 *   - breath(t, seed)：多频率 + 慢漂移的呼吸，比单一正弦更有生命感。
 *
 * 全部函数无副作用（除 spring 需传入可变 state），便于在主循环反复调用。
 */
(function (root) {
  'use strict';

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function smoothstep(e0, e1, x) {
    const t = clamp((x - e0) / (e1 - e0 || 1e-6), 0, 1);
    return t * t * (3 - 2 * t);
  }
  // easeOutCubic：快起慢收，用于发力段（有「甩出去」的重量感）
  function easeOutCubic(t) { return 1 - Math.pow(1 - clamp(t, 0, 1), 3); }
  // easeInOutCubic：两端慢中间快，用于预备段
  function easeInOutCubic(t) {
    t = clamp(t, 0, 1);
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  // 默认动作规格：重量 mass∈[0.6,1.6] 决定发力速度与过冲；ant 预备幅度；over 过冲幅度。
  const DEFAULT_SPEC = { mass: 1, ant: 0.22, over: 0.14 };

  /**
   * 发力动作的物理包络。
   * @param {number} p 归一化进度 0→1
   * @param {object} spec {mass, ant, over}
   * @returns {number} 权重，约 [-0.35, 1.18]
   */
  function envelope(p, spec) {
    const s = spec || DEFAULT_SPEC;
    p = clamp(p, 0, 1);
    const mass = clamp(s.mass == null ? 1 : s.mass, 0.5, 2);
    const ant = s.ant == null ? 0.22 : s.ant;
    const over = s.over == null ? 0.14 : s.over;

    // 时间节点随重量变化：越重，预备越长、发力越猛、跟随越久
    const tAnt = 0.16 + (mass - 1) * 0.05;         // 预备结束点
    const tAct = tAnt + (0.34 - (mass - 1) * 0.04); // 发力到峰值
    const tFol = tAct + 0.18 + (mass - 1) * 0.03;   // 过冲回落结束

    let w;
    if (p < tAnt) {
      // ① 预备：从 0 反向蓄力到 -ant，用 easeInOut 让蓄力有「憋劲」过程
      w = -ant * easeInOutCubic(p / tAnt);
    } else if (p < tAct) {
      // ② 发力：从 -ant 冲到 1+over，easeOut 有加速度衰减（甩出感）
      const u = (p - tAnt) / (tAct - tAnt);
      w = -ant + (1 + over + ant) * easeOutCubic(u);
    } else if (p < tFol) {
      // ③ 跟随：从峰值 1+over 阻尼回落到 1 附近（不过头）
      const u = (p - tAct) / (tFol - tAct);
      w = (1 + over) - over * smoothstep(0, 1, u);
    } else {
      // ④ 归位：从 ~1 平滑回 0，末尾极轻余振
      const u = (p - tFol) / (1 - tFol || 1e-6);
      const base = 1 - smoothstep(0, 1, u);
      const ring = Math.sin(u * Math.PI * 2.2) * 0.045 * (1 - u) * (1 - u);
      w = base + ring;
    }
    return w;
  }

  /**
   * 带骨骼错峰的物理权重。delay>0 表示该骨骼「晚到」，制造近端先动、远端跟随的重叠动作。
   * @param {number} p 进度
   * @param {object} spec 动作规格
   * @param {number} delay 时间错峰 0~0.35
   */
  function bone(p, spec, delay) {
    if (!delay) return envelope(p, spec);
    // 错峰：骨骼自己的进度被延后；超出部分用归位段的余振，避免到 1 后突然截断
    const pp = p - delay;
    if (pp <= 0) {
      // 还没轮到这块骨骼：给它一点预备的反相张力（被上游带动前的拉扯）
      return -0.06 * smoothstep(0, 1, 1 + pp / delay);
    }
    return envelope(pp / (1 - delay), spec);
  }

  /**
   * 二阶临界阻尼弹簧。用于次级运动：目标突变时自然过冲→回弹→稳定。
   * state = {v: 当前值, vel: 速度}（原地修改）
   * @returns {number} 更新后的值
   */
  function spring(state, target, dt, stiffness, damping) {
    const k = stiffness == null ? 180 : stiffness;
    const c = damping == null ? 22 : damping;
    dt = clamp(dt, 0.001, 0.05);
    const accel = k * (target - state.v) - c * state.vel;
    state.vel += accel * dt;
    state.v += state.vel * dt;
    return state.v;
  }

  // 预置弹簧状态工厂
  function springState(v) { return { v: v || 0, vel: 0 }; }

  /**
   * 拟真 idle 呼吸 / 微动：三个互质频率 + 缓慢相位漂移，避免机械正弦的重复感。
   * @returns {{chest:number, spine:number, headY:number, headX:number, sway:number}}
   */
  function breath(t, seed) {
    const s = seed || 0;
    // 呼吸主频 ~0.28Hz（约 3.6 秒一次），副频互质
    const br = Math.sin(t * 1.75 + s) * 0.62 + Math.sin(t * 1.13 + s * 0.7) * 0.38;
    const drift = Math.sin(t * 0.37 + s * 1.3);       // 慢漂移：重心轻微晃动
    return {
      chest: br * 0.010,
      spine: Math.sin(t * 0.83 + s * 0.4) * 0.005 + drift * 0.003,
      headY: Math.sin(t * 0.44 + s * 0.9) * 0.016 + drift * 0.006,
      headX: Math.sin(t * 0.61 + s * 1.1) * 0.008,
      sway: drift * 0.004,
    };
  }

  // 常用动作的重量规格（mass 越大越「重」、预备与过冲越明显）
  const SPECS = {
    call:    { mass: 0.7, ant: 0.14, over: 0.08 },   // 跟注：轻，几乎无预备
    look:    { mass: 0.8, ant: 0.18, over: 0.10 },
    compare: { mass: 1.0, ant: 0.24, over: 0.14 },
    bet:     { mass: 1.0, ant: 0.22, over: 0.14 },
    fold:    { mass: 0.9, ant: 0.20, over: 0.10 },
    raise:   { mass: 1.25, ant: 0.28, over: 0.18 },
    deal:    { mass: 0.8, ant: 0.16, over: 0.08 },
    allin:   { mass: 1.6, ant: 0.34, over: 0.24 },   // 全下：最重，蓄力足、过冲大
    win:     { mass: 1.1, ant: 0.26, over: 0.20 },
    cheer:   { mass: 1.1, ant: 0.26, over: 0.20 },
    stretch: { mass: 0.7, ant: 0.12, over: 0.16 },
    // 筹码交互演示动作：按风格分级的质量/预备/过冲
    chip_pinch:   { mass: 0.6, ant: 0.12, over: 0.08 },   // 拈单枚：轻、精准
    chip_scoop:   { mass: 1.05, ant: 0.24, over: 0.16 },   // 捧堆：双手托举，略沉于默认
    chip_sweep:   { mass: 1.6, ant: 0.34, over: 0.24 },   // 横扫全推：最重、蓄力足
    chip_count:   { mass: 0.7, ant: 0.14, over: 0.06 },   // 数筹码：轻、平稳
    chip_stack:   { mass: 0.8, ant: 0.16, over: 0.08 },   // 叠筹码：轻、克制
    chip_collect: { mass: 1.0, ant: 0.20, over: 0.12 },   // 收筹码：中量回收
    // 调研落地动作：交谈手势轻快、后仰靠椅沉稳、摊手无奈带轻微过冲
    gestic:  { mass: 0.8, ant: 0.18, over: 0.12 },
    leanback:{ mass: 1.2, ant: 0.20, over: 0.10 },
    shrugIt: { mass: 0.9, ant: 0.22, over: 0.16 },
  };
  function specOf(kind) { return SPECS[kind] || DEFAULT_SPEC; }

  const API = {
    envelope: envelope,
    bone: bone,
    spring: spring,
    springState: springState,
    breath: breath,
    specOf: specOf,
    clamp: clamp,
    smoothstep: smoothstep,
    SPECS: SPECS,
  };
  root.MotionPhysics = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : globalThis);
