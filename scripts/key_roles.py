#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""角色立绘抠图：AI 生图的「棋盘格透明背景」→ 真透明 WebP。

背景是灰白棋盘格（两种高亮中性色交替，R≈G≈B 且都 > 195）。
策略：
1. 背景候选 = 高亮低饱和中性色；
2. 从四边边界泛洪（只抠与边界连通的背景，人物内部的白面具/白T恤不碰）；
3. 形态学闭填洞 + 保留最大连通块去孤立噪点；
4. 右下角「AI生成 WORKBUDDY」水印区域直接清透明；
5. 羽化、紧致裁切、定宽 420 WebP。
"""
import os
import glob
import numpy as np
from PIL import Image, ImageFilter
from collections import deque

SRC_DIR = 'work/roles'
OUT_DIR = 'public/img'
WIDTH = 420
PAD = 10

# 生成图文件名 → 角色 id（樊哥 / 岳哥 / 阿果 / 鑫哥，照片从左到右）
FILES = {
    'Cinematic_realistic_photograph_2026-11-07T02-43-20.png': 'fan',   # 脸谱面具 + 米白夹克
    'Cinematic_realistic_photograph_2026-11-07T02-41-31.png': 'yue',   # 酒红开衫 + 眼镜
    'Cinematic_realistic_photograph_2026-11-07T02-43-33.png': 'aguo',  # 墨镜 + 灰夹克
    'Cinematic_realistic_photograph_2026-11-07T02-43-46.png': 'xin',   # 小丑面具 + 棕大衣
}


def bg_candidate(rgb):
    a = rgb.astype(np.float32)
    mx = a.max(axis=2)
    mn = a.min(axis=2)
    # 高亮、低饱和（中性灰白棋盘格），允许轻微偏色
    return (mn > 190) & ((mx - mn) < 30)


def flood_border(cand):
    H, W = cand.shape
    seen = np.zeros((H, W), bool)
    q = deque()
    for x in range(W):
        if cand[0, x]: seen[0, x] = True; q.append((0, x))
        if cand[H - 1, x]: seen[H - 1, x] = True; q.append((H - 1, x))
    for y in range(H):
        if cand[y, 0]: seen[y, 0] = True; q.append((y, 0))
        if cand[y, W - 1]: seen[y, W - 1] = True; q.append((y, W - 1))
    while q:
        y, x = q.popleft()
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            ny, nx = y + dy, x + dx
            if 0 <= ny < H and 0 <= nx < W and not seen[ny, nx] and cand[ny, nx]:
                seen[ny, nx] = True
                q.append((ny, nx))
    return seen


def keep_largest(fg):
    H, W = fg.shape
    lab = np.zeros((H, W), np.int32)
    cur, sizes = 0, {}
    for y in range(H):
        for x in range(W):
            if fg[y, x] and lab[y, x] == 0:
                cur += 1
                q = deque([(y, x)]); lab[y, x] = cur; c = 0
                while q:
                    yy, xx = q.popleft(); c += 1
                    for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                        ny, nx = yy + dy, xx + dx
                        if 0 <= ny < H and 0 <= nx < W and fg[ny, nx] and lab[ny, nx] == 0:
                            lab[ny, nx] = cur; q.append((ny, nx))
                sizes[cur] = c
    if not cur: return fg
    return lab == max(sizes, key=sizes.get)


def process(src, dst):
    im = Image.open(src).convert('RGB')
    rgb = np.asarray(im)
    H, W = rgb.shape[:2]

    bg = flood_border(bg_candidate(rgb))
    fg = (~bg).astype(np.float32)

    # 闭：填人物内部小洞（棋盘格可能透过衣物缝隙连通进来），再开：去毛刺
    img = Image.fromarray((fg * 255).astype('uint8'), 'L')
    img = img.filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.MinFilter(5))
    img = img.filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.MinFilter(3))
    fg = np.array(img).astype(np.float32) / 255.0
    fg = keep_largest(fg > 0.5).astype(np.float32)

    soft = Image.fromarray((fg * 255).astype('uint8'), 'L').filter(ImageFilter.GaussianBlur(1.4))
    alpha = np.array(soft).astype(np.float32) / 255.0

    # 右下角水印「AI生成 WORKBUDDY」：该区域是背景，直接清干净
    alpha[int(H * 0.925):, int(W * 0.80):] = 0.0

    # 边缘轻微去灰（棋盘格反色残留）
    out_rgb = rgb.astype(np.float32).copy()
    edge = (alpha > 0.05) & (alpha < 0.985)
    R, G, B = out_rgb[:, :, 0], out_rgb[:, :, 1], out_rgb[:, :, 2]
    # 只在很亮的边缘像素上略压亮度，避免白边
    out_rgb[:, :, 0] = np.where(edge & (R > 205), R * 0.94, R)
    out_rgb[:, :, 1] = np.where(edge & (G > 205), G * 0.94, G)
    out_rgb[:, :, 2] = np.where(edge & (B > 205), B * 0.94, B)

    rgba = np.dstack([np.clip(out_rgb, 0, 255).astype(np.uint8), (alpha * 255).astype(np.uint8)])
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
    print('saved %-34s %s  alpha=%d%%' % (dst, cut.size, round(alpha.mean() * 100)))


if __name__ == '__main__':
    for fn, role in FILES.items():
        src = os.path.join(SRC_DIR, fn)
        if not os.path.exists(src):
            print('MISS', src); continue
        process(src, os.path.join(OUT_DIR, 'role_%s.webp' % role))
    print('done')
