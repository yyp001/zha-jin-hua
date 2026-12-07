#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把图生 3D 产出的 GLB（单 mesh + 3 张 4K PBR 贴图，约 37MB）压成
自定义 .rmesh（写实角色网格）格式，供浏览器轻量加载器直接构建 BufferGeometry。

压缩手段：
  1) 4K PNG 贴图 -> 1024 WebP（baseColor / normal / metalRough），体积降约 95%
  2) 顶点 position / normal / uv 由 float32 量化为 int16（分通道 scale）
  3) 索引保持 uint32；几何与贴图按 section 拼进一个二进制文件

用法：python3 scripts/pack_glb.py <输入.glb> <输出.rmesh> [贴图边长]
"""
import io
import json
import os
import struct
import sys

import numpy as np
from PIL import Image

CT = {5120: np.int8, 5121: np.uint8, 5122: np.int16,
      5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NC = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}


def parse_glb(path):
    d = open(path, 'rb').read()
    magic, ver, length = struct.unpack_from('<4sII', d, 0)
    assert magic == b'glTF', 'not a glb'
    off, chunks = 12, []
    while off < length:
        clen, ctype = struct.unpack_from('<II', d, off)
        off += 8
        chunks.append((ctype, clen, off))
        off += clen
    js = json.loads(d[chunks[0][2]:chunks[0][2] + chunks[0][1]].decode('utf-8').rstrip('\0 '))
    binoff = chunks[1][2]
    return js, d, binoff


def accessor(js, blob, binoff, idx):
    a = js['accessors'][idx]
    bv = js['bufferViews'][a['bufferView']]
    dtype = CT[a['componentType']]
    n = NC[a['type']]
    start = binoff + bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    stride = bv.get('byteStride') or (np.dtype(dtype).itemsize * n)
    arr = np.ndarray((a['count'], n), dtype=dtype, buffer=blob,
                     offset=start, strides=(stride, np.dtype(dtype).itemsize))
    return np.array(arr, dtype=np.float32 if dtype == np.float32 else None)


def tex_bytes(js, blob, binoff, tex_index, size, quality, lossless=False):
    im = js['images'][js['textures'][tex_index]['source']]
    bv = js['bufferViews'][im['bufferView']]
    raw = blob[binoff + bv.get('byteOffset', 0): binoff + bv.get('byteOffset', 0) + bv['byteLength']]
    pic = Image.open(io.BytesIO(raw)).convert('RGB')
    if pic.size != (size, size):
        pic = pic.resize((size, size), Image.LANCZOS)
    buf = io.BytesIO()
    pic.save(buf, 'WEBP', quality=quality, lossless=lossless, method=5)
    return buf.getvalue()


def quantize(arr, scale):
    return np.clip(np.round(arr * 32767.0 / scale), -32768, 32767).astype('<i2')


def main():
    src, dst = sys.argv[1], sys.argv[2]
    size = int(sys.argv[3]) if len(sys.argv) > 3 else 1024
    js, blob, binoff = parse_glb(src)
    prim = js['meshes'][0]['primitives'][0]
    attrs = prim['attributes']

    pos = accessor(js, blob, binoff, attrs['POSITION'])
    nrm = accessor(js, blob, binoff, attrs['NORMAL'])
    uv = accessor(js, blob, binoff, attrs['TEXCOORD_0'])
    idx = accessor(js, blob, binoff, prim['indices']).reshape(-1).astype('<u4')

    # 图生 3D 输出统一是「人物沿 -Z 躺平」的坐标系，绕 X 轴 +90° 烘焙成正立坐姿：
    #   y' = -z（身体长度方向变成高度），z' = y（厚度变成前后）
    # 烘焙后：脚在 y≈0、头在 y≈1，人物正面朝 +Z，可直接套用场景既有的 ry=π 朝向逻辑。
    rot_pos = np.stack([pos[:, 0], -pos[:, 2], pos[:, 1]], axis=1)
    rot_nrm = np.stack([nrm[:, 0], -nrm[:, 2], nrm[:, 1]], axis=1)
    pos, nrm = rot_pos, rot_nrm

    # 量化 scale：位置取包围盒绝对最大值（含余量），法线/UV 固定 ±1
    pscale = float(np.max(np.abs(pos))) * 1.02 or 1.0
    qpos = quantize(pos, pscale)
    qnrm = quantize(np.clip(nrm, -1, 1), 1.0)
    quv = (np.clip(uv, 0, 1) * 32767.0).astype('<i2')

    mat = js['materials'][0]
    pbr = mat.get('pbrMetallicRoughness', {})
    color = tex_bytes(js, blob, binoff, pbr['baseColorTexture']['index'], size, 88)
    normal = tex_bytes(js, blob, binoff, mat['normalTexture']['index'], size, 92)
    mr = tex_bytes(js, blob, binoff, pbr['metallicRoughnessTexture']['index'], size, 90)

    sections, body = [], bytearray()

    def put(name, data):
        nonlocal body
        data = bytes(data)
        sections.append([name, len(body), len(data)])
        body += data

    put('pos', qpos.tobytes())
    put('nrm', qnrm.tobytes())
    put('uv', quv.tobytes())
    put('idx', idx.tobytes())
    put('color', color)
    put('normal', normal)
    put('mr', mr)

    header = {
        'magic': 'RMSH', 'version': 1,
        'vertexCount': int(pos.shape[0]), 'indexCount': int(idx.size),
        'posScale': pscale, 'normalScale': 1.0,
        'bounds': {'min': pos.min(axis=0).tolist(), 'max': pos.max(axis=0).tolist()},
        'sections': sections,
        'textures': {'color': 'image/webp', 'normal': 'image/webp', 'mr': 'image/webp'},
        'material': {
            'doubleSided': bool(mat.get('doubleSided', False)),
            'roughness': float(pbr.get('roughnessFactor', 1.0)),
            'metallic': float(pbr.get('metallicFactor', 1.0)),
        },
    }
    hj = json.dumps(header, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    out = bytearray(b'RMSH')
    out += struct.pack('<I', len(hj))
    out += hj
    out += body
    open(dst, 'wb').write(out)
    print('%s -> %s  %.2f MB -> %.2f MB  verts=%d tris=%d tex=%d' % (
        os.path.basename(src), os.path.basename(dst),
        os.path.getsize(src) / 1048576, len(out) / 1048576,
        pos.shape[0], idx.size // 3, size))


if __name__ == '__main__':
    main()
