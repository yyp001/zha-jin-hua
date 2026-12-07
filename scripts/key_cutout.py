#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""绿幕抠图流水线 v2：绿通道主导色键 + 边界连通域泛洪。

关键：只抠「与图像边界连通的绿幕区域」，人物内部/手臂之间的绿色不会被误删。
背景渐变（暗绿）也能通过「绿通道主导」判定。
"""
import argparse
import os
import numpy as np
from PIL import Image, ImageFilter
from collections import deque


def key_alpha(rgb, lo=8.0, hi=58.0):
    a = rgb.astype(np.float32)
    R, G, B = a[:, :, 0], a[:, :, 1], a[:, :, 2]
    maxrb = np.maximum(R, B)
    diff = G - maxrb                     # 绿色主导程度
    t = np.clip((diff - lo) / (hi - lo), 0.0, 1.0)
    alpha = 1.0 - t
    greenish = (G > 26) & (G >= R) & (G >= B)
    alpha = np.where(greenish, alpha, 1.0)
    return alpha.astype(np.float32)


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


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('src')
    ap.add_argument('out')
    ap.add_argument('--width', type=int, default=480)
    ap.add_argument('--fade', type=int, default=220)
    ap.add_argument('--lo', type=float, default=8.0)
    ap.add_argument('--hi', type=float, default=58.0)
    ap.add_argument('--pad', type=int, default=14)
    args = ap.parse_args()

    im = Image.open(args.src).convert('RGB')
    W, H = im.size
    rgb = np.asarray(im)
    alpha = key_alpha(rgb, args.lo, args.hi)

    # 背景 = 与边界连通的「绿」区域；其余（人物内部）保留
    green = alpha < 0.55                 # 明显偏绿
    bg = flood_from_border(green)
    alpha = np.where(bg, 0.0, 1.0).astype(np.float32)

    # 形态学：闭（填人物内部小洞）+ 开（去孤立杂点）
    fg = (alpha > 0.5).astype(np.float32)
    img = Image.fromarray((fg * 255).astype('uint8'), 'L')
    img = img.filter(ImageFilter.MaxFilter(3))
    img = img.filter(ImageFilter.MinFilter(3))
    img = img.filter(ImageFilter.MaxFilter(3))
    img = img.filter(ImageFilter.MinFilter(3))
    fg = np.array(img).astype(np.float32) / 255.0
    fg_img = Image.fromarray((fg * 255).astype('uint8'), 'L').filter(ImageFilter.GaussianBlur(1.3))
    alpha = np.array(fg_img).astype(np.float32) / 255.0

    out_rgb = rgb.astype(np.float32).copy()
    edge = (alpha > 0.05) & (alpha < 0.985)
    G = rgb[:, :, 1].astype(np.float32)
    R = rgb[:, :, 0].astype(np.float32)
    B = rgb[:, :, 2].astype(np.float32)
    spill = np.clip(G - np.maximum(R, B), 0, None) * 0.55
    out_rgb[:, :, 1] = np.where(edge, np.clip(G - spill, 0, 255), G)

    if args.fade > 0:
        ys = np.arange(H)[:, None]
        ramp = np.clip((H - ys) / float(args.fade), 0.0, 1.0)
        alpha = alpha * ramp

    rgba = np.dstack([out_rgb.astype(np.uint8), (alpha * 255).astype(np.uint8)])
    mask = alpha > 0.12
    if mask.any():
        ys_, xs_ = np.where(mask)
        y0, y1 = ys_.min() - args.pad, ys_.max() + args.pad
        x0, x1 = xs_.min() - args.pad, xs_.max() + args.pad
        y0, x0 = max(0, y0), max(0, x0)
        y1, x1 = min(H, y1), min(W, x1)
        rgba = rgba[y0:y1, x0:x1]

    cut = Image.fromarray(rgba, 'RGBA')
    cw, ch = cut.size
    nh = max(1, round(ch * args.width / cw))
    cut = cut.resize((args.width, nh), Image.LANCZOS)
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    cut.save(args.out, 'WEBP', quality=84, method=4)
    print('saved %s %s' % (args.out, cut.size))


if __name__ == '__main__':
    main()
