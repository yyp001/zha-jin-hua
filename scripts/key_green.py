#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""绿幕立绘抠图：ImageGen 生成的纯绿背景 -> 真透明 WebP。
策略：绿色优势判定背景 + 边界泛洪 + 羽化 + 紧致裁切 + 定宽 420。
"""
import os
import numpy as np
from PIL import Image, ImageFilter
from collections import deque

FILES = {
    'Cinematic_realistic_photograph_2026-11-19T14-01-48.png': 'yang',
    'Cinematic_realistic_photograph_2026-11-19T14-02-44.png': 'dan',
    'Cinematic_realistic_photograph_2026-11-19T14-03-12.png': 'fan',
    'Cinematic_realistic_photograph_2026-11-19T14-03-42.png': 'yue',
    'Cinematic_realistic_photograph_2026-11-19T14-04-05.png': 'aguo',
    'Cinematic_realistic_photograph_2026-11-19T14-04-30.png': 'xin',
}
SRC = 'work/roles'
OUT = 'work/roles/cutouts'
WIDTH = 420
PAD = 10


def process(src, dst):
    im = Image.open(src).convert('RGB')
    W, H = im.size
    rgb = np.array(im).astype(np.float32)
    R, G, B = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    # 绿幕判定：G 明显大于 R 和 B，且整体不太亮（避免误伤白色衣物）
    greenish = (G > R * 1.18) & (G > B * 1.25) & (G < 175)
    # 从四边泛洪，只连 backgrounds
    visited = np.zeros((H, W), dtype=bool)
    q = deque()
    for x in range(W):
        q.append((0, x)); q.append((H - 1, x))
    for y in range(H):
        q.append((y, 0)); q.append((y, W - 1))
    while q:
        y, x = q.popleft()
        if y < 0 or y >= H or x < 0 or x >= W: continue
        if visited[y, x] or not greenish[y, x]: continue
        visited[y, x] = True
        q.extend([(y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)])
    # alpha: 泛洪背景=0，其余=1
    alpha = np.where(visited, 0.0, 1.0).astype(np.float32)
    # 羽化边缘
    soft = Image.fromarray((alpha * 255).astype('uint8'), 'L').filter(ImageFilter.GaussianBlur(1.2))
    alpha = np.array(soft).astype(np.float32) / 255.0
    # 去绿边：边缘像素压低绿色通道
    edge = (alpha > 0.05) & (alpha < 0.985)
    rgb[:, :, 1] = np.where(edge, rgb[:, :, 1] * 0.88, rgb[:, :, 1])
    rgba = np.dstack([np.clip(rgb, 0, 255).astype(np.uint8), (alpha * 255).astype(np.uint8)])
    mask = alpha > 0.12
    ys, xs = np.where(mask)
    if len(ys):
        y0, y1 = max(0, ys.min() - PAD), min(H, ys.max() + PAD)
        x0, x1 = max(0, xs.min() - PAD), min(W, xs.max() + PAD)
        rgba = rgba[y0:y1, x0:x1]
    cut = Image.fromarray(rgba, 'RGBA')
    cw, ch = cut.size
    nh = max(1, round(ch * WIDTH / cw))
    cut = cut.resize((WIDTH, nh), Image.LANCZOS)
    os.makedirs(os.path.dirname(os.path.abspath(dst)), exist_ok=True)
    cut.save(dst, 'WEBP', quality=86, method=4)
    print('saved %-30s %s alpha=%d%%' % (os.path.basename(dst), cut.size, round(alpha.mean() * 100)))


if __name__ == '__main__':
    for fn, role in FILES.items():
        process(os.path.join(SRC, fn), os.path.join(OUT, 'role_%s.webp' % role))
    print('done')
