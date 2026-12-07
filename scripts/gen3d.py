#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""调用官方图生 3D 脚本：通过 sys.argv 注入大 base64，绕开 Windows 命令行长度限制。"""
import base64
import importlib.util
import os
import sys

SKILL = (r"G:\岳雍鹏\workbuddy软件\resources\app.asar.unpacked\resources\plugins"
         r"\workbuddy-builtin\skills\buddy-multimodal-generation\scripts"
         r"\buddy-multimodal-generation.py")

img = sys.argv[1]
face_count = sys.argv[2] if len(sys.argv) > 2 else "120000"

spec = importlib.util.spec_from_file_location("mgen", SKILL)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

b64 = base64.b64encode(open(img, 'rb').read()).decode('ascii')
sys.argv = [
    'mgen', '3d',
    '--image-base64', b64,
    '--enable-pbr',
    '--face-count', face_count,
    '--result-format', 'FBX',
    '--token', os.environ['MGEN_TOKEN'],
    '--max-poll-time', '600',
]
m.main()
