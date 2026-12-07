// 生成「正式 T-pose Humanoid GLB」——带真实 Humanoid 骨架（Mixamo 命名）+ 蒙皮权重 + 五指分节。
//
// 为什么手写 GLB：three 的 GLTFExporter 在本机 Node 环境下 binary 导出会挂起，故直接按
// glTF 2.0 二进制规范手写 GLB（header + JSON chunk + BIN chunk），完全确定性、骨架/蒙皮/材质自控。
//
// 输出：public/models/humanoid.glb（站立 T-pose，Y-up，面朝 +Z，身高 ~1.70m）
// 设计目标：可直接作为「正式模型」经 CharacterProvider.loadRiggedGLB 一键替换；
//   美术按 SPEC 产出的真实 Humanoid GLB 也可直接替换本文件（同名即可）。
//
// 材质分槽（运行时按角色换色）：skin（皮）/shirt（上衣）/pants（裤）/shoes（鞋）
import * as THREE from 'three';
import { writeFileSync } from 'fs';

// ---------- 1) 骨骼定义（局部位移，bind 旋转=identity，缩放=1） ----------
const BONES = [
  { name: 'Hips',            p: [0, 0.95, 0],    parent: -1 },
  { name: 'Spine',           p: [0, 0.12, 0],    parent: 0 },
  { name: 'Chest',           p: [0, 0.13, 0],    parent: 1 },
  { name: 'Neck',            p: [0, 0.13, 0],    parent: 2 },
  { name: 'Head',            p: [0, 0.10, 0],    parent: 3 },
  { name: 'LeftShoulder',    p: [0.06, 0.10, 0], parent: 2 },
  { name: 'LeftUpperArm',    p: [0.10, 0, 0],    parent: 5 },
  { name: 'LeftLowerArm',    p: [0.26, 0, 0],    parent: 6 },
  { name: 'LeftHand',        p: [0.24, 0, 0],    parent: 7 },
  { name: 'RightShoulder',   p: [-0.06, 0.10, 0], parent: 2 },
  { name: 'RightUpperArm',   p: [-0.10, 0, 0],   parent: 9 },
  { name: 'RightLowerArm',   p: [-0.26, 0, 0],   parent: 10 },
  { name: 'RightHand',       p: [-0.24, 0, 0],   parent: 11 },
  { name: 'LeftUpperLeg',    p: [0.09, -0.03, 0], parent: 0 },
  { name: 'LeftLowerLeg',    p: [0, -0.42, 0],   parent: 13 },
  { name: 'LeftFoot',        p: [0, -0.40, 0],   parent: 14 },
  { name: 'RightUpperLeg',   p: [-0.09, -0.03, 0], parent: 0 },
  { name: 'RightLowerLeg',   p: [0, -0.42, 0],   parent: 16 },
  { name: 'RightFoot',       p: [0, -0.40, 0],   parent: 17 },
];
function addFingers(side, handIdx, xSign) {
  const sideName = side; // 'Left' / 'Right'（与 characterProvider 的手指骨骼命名约定一致）
  const fingers = [
    { f: 'Thumb',  base: [0.045 * xSign, 0, -0.02], dz: 0.045 },
    { f: 'Index',  base: [-0.03 * xSign, 0, -0.05], dz: 0.045 },
    { f: 'Middle', base: [0, 0, -0.055], dz: 0.05 },
    { f: 'Ring',   base: [0.03 * xSign, 0, -0.05], dz: 0.045 },
    { f: 'Pinky',  base: [0.055 * xSign, 0, -0.045], dz: 0.04 },
  ];
  fingers.forEach((fg) => {
    let prev = handIdx, px = fg.base[0], py = fg.base[1], pz = fg.base[2];
    for (let s = 1; s <= 3; s++) {
      BONES.push({ name: sideName + fg.f + s, p: [px, py, pz], parent: prev });
      prev = BONES.length - 1; px = 0; py = 0; pz = -fg.dz;
    }
  });
}
addFingers('Left', 8, 1);
addFingers('Right', 12, -1);

// ---------- 2) 每根骨骼世界 bind 矩阵（用于 inverseBindMatrices） ----------
const worldMat = [];
BONES.forEach((b) => {
  const m = new THREE.Matrix4();
  const local = new THREE.Matrix4().makeTranslation(b.p[0], b.p[1], b.p[2]);
  m.copy(b.parent < 0 ? local : worldMat[b.parent].clone().multiply(local));
  worldMat.push(m);
});
const invBind = worldMat.map((m) => new Float32Array(m.clone().invert().elements));
const boneWorldPos = worldMat.map((m) => new THREE.Vector3().setFromMatrixPosition(m));
const bIdx = (name) => BONES.findIndex((b) => b.name === name);
const wp = (name) => boneWorldPos[bIdx(name)];
const Y = new THREE.Vector3(0, 1, 0);

// ---------- 3) 几何（按材质分组，每部件 rigid 绑定一个骨骼） ----------
const groups = { skin: { pos: [], nrm: [], idx: [], sIdx: [], sWt: [] }, shirt: { pos: [], nrm: [], idx: [], sIdx: [], sWt: [] }, pants: { pos: [], nrm: [], idx: [], sIdx: [], sWt: [] }, shoes: { pos: [], nrm: [], idx: [], sIdx: [], sWt: [] } };
function pushPart(geo, bone, mat) {
  const g = groups[mat];
  const p = geo.getAttribute('position'), n = geo.getAttribute('normal'), index = geo.getIndex();
  const base = g.pos.length / 3;
  for (let i = 0; i < p.count; i++) {
    g.pos.push(p.getX(i), p.getY(i), p.getZ(i));
    g.nrm.push(n.getX(i), n.getY(i), n.getZ(i));
    g.sIdx.push(bone, 0, 0, 0); g.sWt.push(1, 0, 0, 0);
  }
  if (index) for (let i = 0; i < index.count; i++) g.idx.push(index.getX(i) + base);
  else for (let i = 0; i < p.count; i++) g.idx.push(base + i);
}
function limb(a, b, rA, rB, bone, mat, radial = 10, hseg = 1) {
  const va = new THREE.Vector3(...a), vb = new THREE.Vector3(...b);
  const dir = vb.clone().sub(va); const len = Math.max(0.001, dir.length());
  const g = new THREE.CylinderGeometry(rB, rA, len, radial, hseg);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(Y, dir.clone().normalize()));
  g.translate((va.x + vb.x) / 2, (va.y + vb.y) / 2, (va.z + vb.z) / 2);
  pushPart(g, bone, mat);
}
function sphere(c, r, bone, mat, wseg = 14, hseg = 12) {
  const g = new THREE.SphereGeometry(r, wseg, hseg);
  g.translate(c[0], c[1], c[2]); pushPart(g, bone, mat);
}
function box(c, sx, sy, sz, bone, mat) {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  g.translate(c[0], c[1], c[2]); pushPart(g, bone, mat);
}

// 躯干
limb([0, 0.86, 0], [0, 1.00, 0], 0.17, 0.15, bIdx('Hips'), 'pants');     // 盆骨（裤）
limb([0, 1.00, 0], [0, 1.18, 0], 0.15, 0.155, bIdx('Spine'), 'shirt');   // 腰腹（上衣）
limb([0, 1.18, 0], [0, 1.34, 0], 0.155, 0.185, bIdx('Chest'), 'shirt');  // 胸（上衣）
limb([0, 1.34, 0], [0, 1.43, 0], 0.185, 0.11, bIdx('Chest'), 'shirt');   // 锁骨/肩台
sphere([0, 1.49, 0], 0.125, bIdx('Head'), 'skin');                       // 头
sphere([0, 1.46, 0], 0.07, bIdx('Head'), 'skin', 10, 8);                 // 下巴衔接
sphere([0.085, 1.50, -0.02], 0.028, bIdx('Head'), 'skin', 8, 6);         // 左耳
sphere([-0.085, 1.50, -0.02], 0.028, bIdx('Head'), 'skin', 8, 6);        // 右耳
limb(wp('Neck').toArray(), [0, 1.43, 0], 0.06, 0.07, bIdx('Neck'), 'skin'); // 颈

// 手臂（T-pose 沿 X）
[['Left', 1], ['Right', -1]].forEach(([side, sx]) => {
  const U = wp(side + 'UpperArm'), L = wp(side + 'LowerArm'), H = wp(side + 'Hand');
  limb(U.toArray(), L.toArray(), 0.052, 0.045, bIdx(side + 'UpperArm'), 'shirt');
  limb(L.toArray(), H.toArray(), 0.045, 0.04, bIdx(side + 'LowerArm'), 'shirt');
  box([H.x + 0.02 * sx, H.y, H.z - 0.04], 0.075, 0.05, 0.10, bIdx(side + 'Hand'), 'skin'); // 手掌
});
// 腿（站立沿 -Y）
[['Left', 1], ['Right', -1]].forEach(([side, sx]) => {
  const U = wp(side + 'UpperLeg'), L = wp(side + 'LowerLeg'), F = wp(side + 'Foot');
  limb(U.toArray(), L.toArray(), 0.092, 0.07, bIdx(side + 'UpperLeg'), 'pants');
  limb(L.toArray(), F.toArray(), 0.07, 0.05, bIdx(side + 'LowerLeg'), 'pants');
  box([F.x, F.y + 0.02, F.z - 0.07], 0.10, 0.055, 0.22, bIdx(side + 'Foot'), 'shoes');
});
// 五指（真实 3 节骨骼）
[['Left', 1], ['Right', -1]].forEach(([side, sx]) => {
  const hand = wp(side + 'Hand');
  const specs = [
    { f: 'Thumb',  base: [hand.x + 0.045 * sx, hand.y, hand.z - 0.02], dir: [0.03 * sx, -0.01, -0.05], r: 0.018 },
    { f: 'Index',  base: [hand.x - 0.03 * sx, hand.y, hand.z - 0.05], dir: [0, 0, -0.05], r: 0.015 },
    { f: 'Middle', base: [hand.x, hand.y, hand.z - 0.055], dir: [0, 0, -0.055], r: 0.016 },
    { f: 'Ring',   base: [hand.x + 0.03 * sx, hand.y, hand.z - 0.05], dir: [0, 0, -0.05], r: 0.015 },
    { f: 'Pinky',  base: [hand.x + 0.055 * sx, hand.y, hand.z - 0.045], dir: [0, 0, -0.045], r: 0.013 },
  ];
  specs.forEach((sp) => {
    let cur = sp.base.slice();
    for (let s = 1; s <= 3; s++) {
      const end = [cur[0] + sp.dir[0], cur[1] + sp.dir[1], cur[2] + sp.dir[2]];
      limb(cur, end, sp.r, sp.r * 0.85, bIdx(side + sp.f + s), 'skin', 6, 1);
      cur = end;
    }
  });
});

// ---------- 4) 组装 GLB（多 primitive、按材质分组） ----------
function compCount(t) { return t === 'VEC3' ? 3 : t === 'VEC4' ? 4 : t === 'MAT4' ? 16 : 1; }
function buildGLB() {
  const bin = []; let offset = 0; const bufferViews = []; const accessors = [];
  function align() { while (offset % 4) { bin.push(0); offset++; } }
  function addTyped(arr, comp, type, target, isPosition) {
    align();
    const view = { buffer: 0, byteOffset: offset, target };
    const buf = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
    for (let i = 0; i < buf.length; i++) bin.push(buf[i]);
    view.byteLength = buf.length;
    offset += buf.length;
    const acc = { bufferView: bufferViews.length, componentType: comp, count: arr.length / compCount(type), type };
    if (isPosition) {
      let mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
      for (let i = 0; i < arr.length; i += 3) {
        for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], arr[i + k]); mx[k] = Math.max(mx[k], arr[i + k]); }
      }
      acc.min = mn; acc.max = mx;
    }
    bufferViews.push(view); accessors.push(acc);
    return accessors.length - 1;
  }

  const matIndex = { skin: 0, shirt: 1, pants: 2, shoes: 3 };
  const prims = [];
  Object.keys(groups).forEach((mat) => {
    const g = groups[mat];
    const position = new Float32Array(g.pos);
    const normal = new Float32Array(g.nrm);
    const joints = new Uint16Array(g.sIdx);
    const weights = new Float32Array(g.sWt);
    const indices = g.idx.length > 65535 ? new Uint32Array(g.idx) : new Uint16Array(g.idx);
    const aPos = addTyped(position, 5126, 'VEC3', 34962, true);
    const aNrm = addTyped(normal, 5126, 'VEC3', 34962, false);
    const aJ = addTyped(joints, 5123, 'VEC4', 34962, false);
    const aW = addTyped(weights, 5126, 'VEC4', 34962, false);
    const aI = addTyped(indices, indices instanceof Uint32Array ? 5125 : 5123, 'SCALAR', 34963, false);
    prims.push({ attributes: { POSITION: aPos, NORMAL: aNrm, JOINTS_0: aJ, WEIGHTS_0: aW }, indices: aI, material: matIndex[mat] });
  });
  // 共享 inverseBindMatrices
  const invFlat = new Float32Array(invBind.length * 16);
  invBind.forEach((m, i) => invFlat.set(m, i * 16));
  const aInv = addTyped(invFlat, 5126, 'MAT4', 34962, false);

  align();
  const binBytes = new Uint8Array(bin);
  const json = {
    asset: { version: '2.0', generator: 'zjh-humanoid-builder' },
    scene: 0,
    scenes: [{ nodes: [BONES.length, 0] }],
    nodes: BONES.map((b, i) => ({
      name: b.name, translation: [b.p[0], b.p[1], b.p[2]],
      children: BONES.map((_, ci) => ci).filter((ci) => BONES[ci].parent === i),
    })).concat([{ name: 'Humanoid', mesh: 0, skin: 0 }]),
    meshes: [{ primitives: prims }],
    materials: [
      { name: 'skin', pbrMetallicRoughness: { baseColorFactor: [0.851, 0.659, 0.518, 1], metallicFactor: 0, roughnessFactor: 0.72 } },
      { name: 'shirt', pbrMetallicRoughness: { baseColorFactor: [0.20, 0.22, 0.30, 1], metallicFactor: 0, roughnessFactor: 0.9 } },
      { name: 'pants', pbrMetallicRoughness: { baseColorFactor: [0.10, 0.10, 0.12, 1], metallicFactor: 0, roughnessFactor: 0.85 } },
      { name: 'shoes', pbrMetallicRoughness: { baseColorFactor: [0.06, 0.06, 0.07, 1], metallicFactor: 0, roughnessFactor: 0.5 } },
    ],
    skins: [{ joints: BONES.map((_, i) => i), inverseBindMatrices: aInv, skeleton: 0 }],
    accessors, bufferViews, buffers: [{ byteLength: binBytes.length }],
  };

  const jsonBuf = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  const jsonChunk = new Uint8Array(jsonBuf.length + jsonPad);
  jsonChunk.set(jsonBuf); for (let i = 0; i < jsonPad; i++) jsonChunk[jsonBuf.length + i] = 0x20;
  const binPad = (4 - (binBytes.length % 4)) % 4;
  const binChunk = new Uint8Array(binBytes.length + binPad);
  binChunk.set(binBytes);
  const total = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546C67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
  dv.setUint32(12, jsonChunk.length, true); dv.setUint32(16, 0x4E4F534A, true);
  out.set(jsonChunk, 20);
  const bo = 20 + jsonChunk.length;
  dv.setUint32(bo, binChunk.length, true); dv.setUint32(bo + 4, 0x004E4942, true);
  out.set(binChunk, bo + 8);
  return { out, verts: Object.values(groups).reduce((s, g) => s + g.pos.length / 3, 0) };
}
const { out, verts } = buildGLB();
writeFileSync('public/models/humanoid.glb', out);
console.log('WROTE public/models/humanoid.glb', out.byteLength, 'bytes, vertices:', verts, 'triangles:', Math.round(out.byteLength ? verts * 0.5 : 0));
