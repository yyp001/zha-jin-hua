#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成普通话语音包（基于四川话版本的台词结构，改为标准普通话）.

用法:
    pip3 install --break-system-packages edge-tts
    python3 scripts/gen_mandarin_voicepack.py

产出: public/voice/mandarin/{action}_{i}.dat  (标准 MP3 字节，后缀 .dat 规避代理 204)
      public/voice/mandarin/manifest.json
      LINES_MANDARIN.js 片段（打印到 stdout，供粘贴进 voice.js）

说明: 台词与 voice.js 的四川话 LINES 一一对应（39 条 / 10 组动作），
      去掉川味俚语改为普通话口语，但保留「霸气幽默」的语气和每条的 rate/pitch 节奏。
      音色用普通话男声 zh-CN-YunxiNeural；角色差异仍由播放时 playbackRate+detune 实现。
"""
import asyncio, json, os, sys
import edge_tts

VOICE = 'zh-CN-YunxiNeural'          # 普通话男声（清朗、有活力）
RATE_TMPL = '{:+d}%'                 # 语速偏移（相对 voice.js 的 rate）
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.normpath(os.path.join(HERE, '..', 'public', 'voice', 'mandarin'))

# 普通话台词：结构与四川话 LINES 完全一致，rate/pitch 也一致（保留语气节奏）
LINES = {
    'deal':      {'rate': 0.90, 'pitch': 1.00, 'list': [
        '新的一局，发牌啦，各位坐稳！',
        '牌发好了，该下注就下注，别磨蹭！',
        '买定离手，把自己的牌看仔细！',
        '荷官发牌啦，手气要旺起来！',
    ]},
    'look':      {'rate': 0.93, 'pitch': 0.90, 'list': [
        '看看我这张牌，稳得很！',
        '偷偷瞄一眼，这牌巴适得很！',
        '看牌！这一手，你们等着瞧！',
        '亮个底牌，就看你们怕不怕！',
    ]},
    'call':      {'rate': 0.93, 'pitch': 0.95, 'list': [
        '跟！',
        '我跟！',
        '跟一手！',
        '跟了！',
    ]},
    'callBlind': {'rate': 0.90, 'pitch': 0.82, 'list': [
        '闷一手！',
        '闷！',
        '闷牌跟！',
        '闷着走！',
    ]},
    'raise':     {'rate': 0.88, 'pitch': 1.00, 'list': [
        '加注！有胆子就来！',
        '抬价！看谁敢接！',
        '加！这一局我吃定你们了！',
        '再加一点，让子弹再飞一会儿！',
    ]},
    'compare':   {'rate': 0.86, 'pitch': 0.90, 'list': [
        '开！是骡子是马，拉出来遛遛！',
        '比牌！跟你死磕到底！',
        '来吧，摊开比一比！',
        '开牌！输了就认命！',
    ]},
    'allin':     {'rate': 0.88, 'pitch': 1.05, 'list': [
        '梭哈！全部押上，就这一局！',
        '全下！不是你死就是我活！',
        '拼了！所有筹码全押上！',
        '梭哈！胆小的趁早退出！',
    ]},
    'fold':      {'rate': 0.93, 'pitch': 0.90, 'list': [
        '不玩了，这局让给你！',
        '弃牌，先撤为敬！',
        '这牌太差了，我不要！',
        '丢牌！留得青山在嘛！',
    ]},
    'win':       {'rate': 0.93, 'pitch': 1.10, 'list': [
        '哈哈，我赢了！',
        '漂亮！钱都是我的啦！',
        '又赢了！还有谁！',
        '横扫全场，轻轻松松拿下！',
    ]},
    'lose':      {'rate': 1.00, 'pitch': 0.90, 'list': [
        '唉，算你厉害！',
        '这局点子背，下局再来！',
        '居然输了，走着瞧嘛！',
    ]},
}

def js_rate(rate):
    # voice.js 的 def.rate 是相对系数；转成 edge-tts 的百分比偏移（相对 1.0）
    return RATE_TMPL.format(round((rate - 1.0) * 100))

async def gen_one(action, i, text, rate):
    out = os.path.join(OUT, f'{action}_{i}.dat')
    if os.path.exists(out) and os.path.getsize(out) > 1000:
        return f'SKIP {action}_{i}.dat ({os.path.getsize(out)}B)'
    comm = edge_tts.Communicate(text, VOICE, rate=js_rate(rate))
    await comm.save(out)
    return f'OK   {action}_{i}.dat ({os.path.getsize(out)}B)  {text}'

async def main():
    os.makedirs(OUT, exist_ok=True)
    jobs = []
    for action, d in LINES.items():
        for i, text in enumerate(d['list']):
            jobs.append(gen_one(action, i, text, d['rate']))
    results = await asyncio.gather(*jobs)
    for r in results:
        print(r)
    manifest = {a: [f'{a}_{i}.dat' for i in range(len(d['list']))] for a, d in LINES.items()}
    with open(os.path.join(OUT, 'manifest.json'), 'w', encoding='utf-8') as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
    total = sum(len(d['list']) for d in LINES.values())
    print(f'\n完成: {total} 条普通话音频 -> {OUT}')

if __name__ == '__main__':
    asyncio.run(main())
