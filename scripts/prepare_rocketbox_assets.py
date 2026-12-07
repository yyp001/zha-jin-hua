#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Download the selected MIT Rocketbox rigged avatars and validate their GLB contracts.

No generation service is used. Source geometry/rig/blendshapes are preserved.
"""
import hashlib
import json
import os
import struct
import sys
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORK = os.path.join(ROOT, "work", "rocketbox")
OUT = os.path.join(ROOT, "public", "models")
DATASET = "datasets/codepawl/rocketbox-avatars-glb/resolve/main/"
BASES = [
    "https://huggingface.co/" + DATASET,
    "https://hf-mirror.com/" + DATASET,
]

ROLES = {
    "fan": "business-male-01",
    "yue": "business-male-02",
    "aguo": "male-adult-07",
    "xin": "male-adult-12",
    "yang": "male-adult-10",
    "dan": "female-adult-08",
    "xiong": "male-adult-09",
    "dealer": "business-female-01",
    # ---- 2026-12-05 扩充角色池（8 → 20）----
    # 挑选依据：牌桌题材的「各路人马」——工装、制服、市井三者混编，
    # 男女各 6 个，年龄覆盖老中青，衣色互不撞（避免 20 张角色卡长得一样）。
    # 未选：sports-male-01（赤膊）、sports-female-01（泳装）、
    #       female-adult-10（宗教黑袍）—— 与合家欢牌桌场景不符。
    "qiang": "construction-male-03",   # 强哥 · 蓝色工装 + 安全帽（-01 戴防尘面罩，牌桌形象不合适，故换 -03）
    "you": "delivery-male-01",         # 邮哥 · 快递员，红黑格衫
    "zheng": "police-male-01",         # 正哥 · 警服男
    "hang": "pilot-male-01",           # 航哥 · 飞行员，大檐帽
    "lin": "wood-male-01",             # 林哥 · 伐木工，米色帽
    "sanye": "male-adult-03",          # 三爷 · 老年，灰西装 + 酒红马甲
    "yaomei": "chef-female-01",        # 幺妹 · 厨师，白厨服 + 高帽
    "bai": "medical-female-01",        # 白姐 · 医护，白连体服
    "mei": "business-female-04",       # 梅姐 · 黑西装女
    "xiaofang": "female-adult-01",     # 小芳 · 粉 T + 牛仔
    "cuihua": "female-adult-17",       # 翠花 · 绿 T + 牛仔
    "lajiao": "female-adult-05",       # 辣椒 · 粉色西装外套（-party-01 吊带+内衣肩带偏露，故换 -05）
}


def download(rel, dest):
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    if os.path.exists(dest) and os.path.getsize(dest) > 0:
        return
    last = None
    for base in BASES:
        try:
            req = urllib.request.Request(base + rel, headers={"User-Agent": "WorkBuddy"})
            with urllib.request.urlopen(req, timeout=120) as r, open(dest, "wb") as f:
                f.write(r.read())
            return
        except Exception as e:
            last = e
    raise RuntimeError("download failed: " + rel + ": " + str(last))


def parse_glb(path):
    raw = open(path, "rb").read()
    magic, version, total = struct.unpack_from("<4sII", raw, 0)
    if magic != b"glTF" or version != 2 or total != len(raw):
        raise ValueError("invalid GLB header")
    json_len, chunk_type = struct.unpack_from("<II", raw, 12)
    if chunk_type != 0x4E4F534A:
        raise ValueError("first GLB chunk is not JSON")
    doc = json.loads(raw[20:20 + json_len].decode("utf-8"))
    nodes = doc.get("nodes", [])
    names = [n.get("name", "") for n in nodes]
    joints = sorted({j for s in doc.get("skins", []) for j in s.get("joints", [])})
    joint_names = [names[j] for j in joints]
    finger_names = [n for n in joint_names if "finger" in n.lower()]
    morph_names = []
    morph_max = 0
    triangles = 0
    for mesh in doc.get("meshes", []):
        target_names = ((mesh.get("extras") or {}).get("targetNames") or [])
        morph_names.extend(target_names)
        for prim in mesh.get("primitives", []):
            targets = prim.get("targets", [])
            morph_max = max(morph_max, len(targets))
            if prim.get("indices") is not None:
                triangles += doc["accessors"][prim["indices"]].get("count", 0) // 3
    return {
        "bytes": len(raw),
        "sha256": hashlib.sha256(raw).hexdigest(),
        "nodes": len(nodes),
        "bones": len(joints),
        "bone_names": joint_names,
        "finger_bones": len(finger_names),
        "finger_bone_names": finger_names,
        "morph_targets_max_per_primitive": morph_max,
        "morph_target_names": sorted(set(morph_names)),
        "triangles": triangles,
        "meshes": len(doc.get("meshes", [])),
        "materials": len(doc.get("materials", [])),
        "images": len(doc.get("images", [])),
        "extensions_required": doc.get("extensionsRequired", []),
        "extensions_used": doc.get("extensionsUsed", []),
    }


def main():
    metadata_path = os.path.join(WORK, "rocketbox-metadata.jsonl")
    if not os.path.exists(metadata_path):
        download("metadata.jsonl", metadata_path)
    rows = [json.loads(x) for x in open(metadata_path, encoding="utf-8") if x.strip()]
    by_id = {r["id"]: r for r in rows}
    report = {}
    for role, asset_id in ROLES.items():
        src = by_id[asset_id]
        rel = src["files"]["web"]
        dest = os.path.join(OUT, role + "_rig.glb")
        print("download", role, asset_id, rel, flush=True)
        download(rel, dest)
        info = parse_glb(dest)
        info.update({
            "role": role,
            "asset_id": asset_id,
            "title": src["title"],
            "license": "MIT",
            "authors": src["authors"],
            "source_url": src["source_url"],
            "dataset_file": "https://huggingface.co/" + DATASET + rel,
            "metadata_bones": src["bones"],
            "metadata_blendshapes": src["blendshapes"],
        })
        info["pass"] = (
            info["bones"] >= 70
            and info["finger_bones"] >= 30
            and info["morph_targets_max_per_primitive"] >= 150
            and 1000 <= info["triangles"] <= 12000
            and info["bytes"] == src["web_bytes"]
        )
        report[role] = info
        print(json.dumps({k: info[k] for k in [
            "role", "bones", "finger_bones", "morph_targets_max_per_primitive",
            "triangles", "bytes", "pass"
        ]}, ensure_ascii=False), flush=True)
    os.makedirs(WORK, exist_ok=True)
    out = os.path.join(WORK, "asset-validation.json")
    with open(out, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    with open(os.path.join(OUT, "rocketbox_manifest.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    failed = [r for r, x in report.items() if not x["pass"]]
    print("REPORT", out)
    print("FAILED", failed)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
