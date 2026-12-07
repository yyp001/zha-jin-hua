#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从 gen3d.py 的日志里解析 GLB / 预览图 URL 并下载。
用法：python3 work/roles/fetch3d.py <name>   （读取 work/roles/model3d/<name>.log）
"""
import json
import os
import re
import sys

import requests

name = sys.argv[1]
log = os.path.join('work', 'roles', 'model3d', name + '.log')
out = os.path.join('work', 'roles', 'model3d')
text = open(log, 'r', encoding='utf-8', errors='ignore').read()

glb = re.findall(r'https://[^\s"\'<>]+?\.glb\?[^\s"\'<>]+', text)
prev = re.findall(r'https://[^\s"\'<>]+?preview_[^\s"\'<>]+?\.png\?[^\s"\'<>]+', text)
if not glb:
    raise SystemExit('no GLB url in ' + log)

targets = [(glb[0], name + '.glb')]
if prev:
    targets.append((prev[0], name + '_preview.png'))

for url, fn in targets:
    r = requests.get(url, timeout=180)
    r.raise_for_status()
    p = os.path.join(out, fn)
    open(p, 'wb').write(r.content)
    print(fn, r.status_code, len(r.content), 'bytes')
