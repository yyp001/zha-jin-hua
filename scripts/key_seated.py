#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""坐姿立绘抠图 v5：绿键 + 边界泛洪 + 去孤立斑 + 大羽化。

针对「纹理渐变绿幕」：背景不是纯色，泛洪会残留孤立绿斑。
补一步：前景掩膜做连通域标记，只保留最大的主体连通块，其余（孤立绿斑）清除。
"""
import os
import numpy as np
from PIL import Image, ImageFilter
from collections import deque

RAW = 'work/raw'
OUT = 'public/img'
WIDTH = 420
FADE = 0     # 坐姿图底部是真实的手/衣物，不做底部渐隐
WATERMARK_BOTTOM = 60  # 裁掉底部水印带（AI生成 WORKBUDDY）


def key_greenish(rgb, lo=8.0, hi=58.0):
    a = rgb.astype(np.float32)
    R, G, B = a[:, :, 0], a[:, :, 1], a[:, :, 2]
    maxrb = np.maximum(R, B)
    diff = G - maxrb
    t = np.clip((diff - lo) / (hi - lo), 0.0, 1.0)
    green = (G > 26) & (G >= R) & (G >= B) & (t > 0.35)
    return green


def flood_from_border(cand):
    H, W = cand.shape
    visited = np.zeros((H, W), bool)
    q = deque()
    for y in range(H):
        for x in range(W):
            if (y == 0 or y == H - 1 or x == 0 or x == W - 1) and cand[y, x]:
                visited[y, x] = True
                q.append((y, x))
    while q:
        y, x = q.popleft()
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            ny, nx = y + dy, x + dx
            if 0 <= ny < H and 0 <= nx < W and not visited[ny, nx] and cand[ny, nx]:
                visited[ny, nx] = True
                q.append((ny, nx))
    return visited


def keep_largest(fg):
    """只保留最大连通块，其余清 0。"""
    H, W = fg.shape
    labels = np.zeros((H, W), np.int32)
    cur = 0
    sizes = {}
    for y in range(H):
        for x in range(W):
            if fg[y, x] and labels[y, x] == 0:
                cur += 1
                q = deque([(y, x)])
                labels[y, x] = cur
                cnt = 0
                while q:
                    yy, xx = q.popleft()
                    cnt += 1
                    for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                        ny, nx = yy + dy, xx + dx
                        if 0 <= ny < H and 0 <= nx < W and fg[ny, nx] and labels[ny, nx] == 0:
                            labels[ny, nx] = cur
                            q.append((ny, nx))
                sizes[cur] = cnt
    if cur == 0:
        return fg
    largest = max(sizes, key=sizes.get)
    return labels == largest


def process(src, dst):
    im = Image.open(src).convert('RGB')
    W, H = im.size
    if WATERMARK_BOTTOM:
        im = im.crop((0, 0, W, H - WATERMARK_BOTTOM))
        W, H = im.size
    rgb = np.asarray(im)

    green = key_greenish(rgb)
    bg = flood_from_border(green)
    alpha = np.where(bg, 0.0, 1.0).astype(np.float32)

    # 形态学闭合填小洞
    fg = (alpha > 0.5).astype(np.float32)
    img = Image.fromarray((fg * 255).astype('uint8'), 'L')
    img = img.filter(ImageFilter.MaxFilter(5))
    img = img.filter(ImageFilter.MinFilter(5))
    fg = np.array(img).astype(np.float32) / 255.0
    # 去孤立斑：只保留最大连通块（主体）
    fg = keep_largest(fg > 0.5).astype(np.float32)
    # 大羽化
    soft = Image.fromarray((fg * 255).astype('uint8'), 'L').filter(ImageFilter.GaussianBlur(2.2))
    alpha = np.array(soft).astype(np.float32) / 255.0

    out_rgb = rgb.astype(np.float32).copy()
    edge = (alpha > 0.05) & (alpha < 0.985)
    G = rgb[:, :, 1].astype(np.float32)
    R = rgb[:, :, 0].astype(np.float32)
    B = rgb[:, :, 2].astype(np.float32)
    spill = np.clip(G - np.maximum(R, B), 0, None) * 0.55
    out_rgb[:, :, 1] = np.where(edge, np.clip(G - spill, 0, 255), G)

    if FADE > 0:
        ys = np.arange(H)[:, None]
        ramp = np.clip((H - ys) / float(FADE), 0.0, 1.0)
        alpha = alpha * ramp

    rgba = np.dstack([out_rgb.astype(np.uint8), (alpha * 255).astype(np.uint8)])
    mask = alpha > 0.12
    if mask.any():
        ys_, xs_ = np.where(mask)
        y0, y1 = ys_.min() - 12, ys_.max() + 12
        x0, x1 = xs_.min() - 12, xs_.max() + 12
        y0, x0 = max(0, y0), max(0, x0)
        y1, x1 = min(H, y1), min(W, x1)
        rgba = rgba[y0:y1, x0:x1]

    cut = Image.fromarray(rgba, 'RGBA')
    cw, ch = cut.size
    nh = max(1, round(ch * WIDTH / cw))
    cut = cut.resize((WIDTH, nh), Image.LANCZOS)
    cut.save(dst, 'WEBP', quality=84, method=4)
    print('saved %s %s' % (dst, cut.size))


if __name__ == '__main__':
    mapping = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']
    for i, name in enumerate(mapping, 1):
        src = os.path.join(RAW, 's%d.png' % i)
        dst = os.path.join(OUT, name + '.webp')
        if os.path.exists(src):
            process(src, dst)
    print('done')
