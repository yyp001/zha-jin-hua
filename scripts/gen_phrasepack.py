#!/usr/bin/env python3
"""生成赌桌语音包（50 条）——edge-tts 合成，输出到 public/voice/phrase/*.dat

用法：
    python3 scripts/gen_phrasepack.py            # 生成全部（已存在且非空则跳过）
    python3 scripts/gen_phrasepack.py --force    # 强制重生成

输出：
    public/voice/phrase/pNN.dat   （内容为 MP3 字节，后缀用 .dat 绕开部分环境对音频后缀的 204 拦截）
    scripts/phrase_meta.json      （id / 时长 / 字节数，供 phrases.js 引用）

台词来源：scripts/phrases.txt，全部为原创致敬台词，不含任何电影原声。
"""
import json
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'scripts', 'phrases.txt')
OUT_DIR = os.path.join(ROOT, 'public', 'voice', 'phrase')
META = os.path.join(ROOT, 'scripts', 'phrase_meta.json')

VOICE = {
    'yunjian': 'zh-CN-YunjianNeural',    # 男 · 激情霸气
    'xiaoxiao': 'zh-CN-XiaoxiaoNeural',  # 女 · 冷艳
    'yunxi': 'zh-CN-YunxiNeural',        # 男 · 轻挑阳光
    'yunyang': 'zh-CN-YunyangNeural',    # 男 · 沉稳老练
}

# 每条略微调速/调音高，避免 50 条听起来像同一个人在念稿
TUNE = {
    'allin': ('+8%', '+2Hz', '+0%'),
    'taunt': ('+0%', '+0Hz', '-4%'),
    'confident': ('+10%', '+4Hz', '+0%'),
    'dejected': ('-8%', '-6Hz', '-6%'),
    'closing': ('-4%', '-2Hz', '+0%'),
}


def probe_duration(path):
    try:
        out = subprocess.run(
            ['ffprobe', '-v', 'error', '-show_entries', 'format=duration',
             '-of', 'default=nw=1:nk=1', path],
            capture_output=True, text=True, timeout=30)
        return round(float(out.stdout.strip()), 3)
    except Exception:
        return 0.0


def main():
    force = '--force' in sys.argv
    os.makedirs(OUT_DIR, exist_ok=True)
    rows = []
    with open(SRC, encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith('#'):
                continue
            pid, group, voice, text = line.split('|')
            rows.append({'id': pid, 'group': group, 'voice': voice, 'text': text})

    if not rows:
        print('台词表为空', file=sys.stderr)
        return 1

    meta = {}
    if os.path.exists(META) and not force:
        try:
            meta = json.load(open(META, encoding='utf-8'))
        except Exception:
            meta = {}

    ok, skip, fail = 0, 0, []
    for r in rows:
        out = os.path.join(OUT_DIR, r['id'] + '.dat')
        if not force and os.path.exists(out) and os.path.getsize(out) > 2000:
            if r['id'] not in meta:
                meta[r['id']] = {'dur': probe_duration(out), 'bytes': os.path.getsize(out)}
            skip += 1
            continue
        rate, pitch, volume = TUNE[r['group']]
        # ★ 必须用 --opt=value 形式：像 -8% / -6Hz 这种以负号开头的取值，
        #   写成 `--rate -8%` 会被 argparse 当成未知选项而直接 usage 报错。
        cmd = ['edge-tts',
               '--voice=' + VOICE[r['voice']],
               '--rate=' + rate, '--pitch=' + pitch, '--volume=' + volume,
               '--text=' + r['text'],
               '--write-media=' + out,
               '--no-progress']
        try:
            res = subprocess.run(cmd, capture_output=True, text=True, timeout=90)
        except subprocess.TimeoutExpired:
            fail.append((r['id'], 'timeout'))
            continue
        if res.returncode != 0 or not os.path.exists(out) or os.path.getsize(out) < 2000:
            fail.append((r['id'], (res.stderr or '').strip()[:120]))
            continue
        meta[r['id']] = {'dur': probe_duration(out), 'bytes': os.path.getsize(out)}
        ok += 1
        print('  %s  %.2fs  %s' % (r['id'], meta[r['id']]['dur'], r['text']))

    json.dump(meta, open(META, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    print('\n生成 %d 条 / 跳过 %d 条 / 失败 %d 条' % (ok, skip, len(fail)))
    for pid, err in fail:
        print('  FAIL %s: %s' % (pid, err), file=sys.stderr)
    return 1 if fail else 0


if __name__ == '__main__':
    sys.exit(main())
