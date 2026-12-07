#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""并行下载 Rocketbox 角色模型到 public/models/<role>_rig.glb。

prepare_rocketbox_assets.py 是串行下载（单文件 2MB × 20 个要十几分钟），
这里按 6 并发预取，下载完再跑 prepare 做校验（它会命中已存在文件直接跳过）。

用法：python3 scripts/fetch_rigs_parallel.py [role...]
"""
import json
import os
import os.path as osp
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor

ROOT = osp.dirname(osp.dirname(osp.abspath(__file__)))
OUT = osp.join(ROOT, "public", "models")
DATASET = "datasets/codepawl/rocketbox-avatars-glb/resolve/main/"
BASES = ["https://hf-mirror.com/" + DATASET, "https://huggingface.co/" + DATASET]

sys.path.insert(0, osp.join(ROOT, "scripts"))
from prepare_rocketbox_assets import ROLES  # noqa: E402


def fetch(item):
    role, asset_id = item
    dest = osp.join(OUT, role + "_rig.glb")
    if osp.exists(dest) and osp.getsize(dest) > 10000:
        return role, osp.getsize(dest), "cached"
    rel = "objects/%s/%s.glb" % (asset_id, asset_id)
    last = None
    for base in BASES:
        try:
            req = urllib.request.Request(base + rel, headers={"User-Agent": "WorkBuddy"})
            with urllib.request.urlopen(req, timeout=180) as r:
                data = r.read()
            with open(dest, "wb") as f:
                f.write(data)
            return role, len(data), "ok"
        except Exception as e:
            last = e
    return role, 0, "FAIL " + str(last)


def main():
    want = sys.argv[1:]
    items = [(r, a) for r, a in ROLES.items() if not want or r in want]
    with ThreadPoolExecutor(max_workers=6) as ex:
        for role, size, st in ex.map(fetch, items):
            print("%-10s %9d  %s" % (role, size, st), flush=True)
    total = sum(osp.getsize(osp.join(OUT, r + "_rig.glb")) for r, _ in items
                if osp.exists(osp.join(OUT, r + "_rig.glb")))
    print("%d 个 / 合计 %.1f MB" % (len(items), total / 1048576))


if __name__ == "__main__":
    main()
