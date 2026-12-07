#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 index.html 的两处角色选择器（注册页 / 资料页）重写为 20 个角色卡。

角色池 2026-12-05 由 8 扩到 20，手写 40 段 button 容易漏项且与 ROLE_IDS 脱节，
故用脚本按单一角色表生成，保证「HTML 卡片数 == ROLE_IDS 长度」。
"""
import re
import os.path as osp

ROOT = osp.dirname(osp.dirname(osp.abspath(__file__)))
HTML = osp.join(ROOT, "public", "index.html")

# 顺序即展示顺序：先原有 8 人（玩家已熟悉），再新增 12 人（男 6、女 6 交替排列）
ROLES = [
    ("fan", "樊哥"), ("yue", "岳哥"), ("aguo", "阿果"), ("xin", "鑫哥"),
    ("yang", "阳哥"), ("dan", "丹哥"), ("xiong", "熊五娃"),
    ("qiang", "强哥"), ("yaomei", "幺妹"),
    ("you", "邮哥"), ("bai", "白姐"),
    ("zheng", "正哥"), ("mei", "梅姐"),
    ("hang", "航哥"), ("xiaofang", "小芳"),
    ("lin", "林哥"), ("cuihua", "翠花"),
    ("sanye", "三爷"), ("lajiao", "辣椒"),
]
VER = "5"   # 角色卡改为胸像（脸清晰可辨），抬版本号避免浏览器用旧缓存


def card(role, name, active):
    return (
        '        <button type="button" class="role-card%s" data-role="%s" aria-pressed="%s">\n'
        '          <img src="img/role_%s.webp?v=%s" alt="%s" draggable="false" /><span>%s</span>\n'
        '        </button>'
    ) % (" is-active" if active else "", role,
         "true" if active else "false", role, VER, name, name)


def block(indent):
    out = []
    for i, (role, name) in enumerate(ROLES):
        c = card(role, name, i == 0)
        if indent != 8:
            c = "\n".join((" " * (indent - 8)) + ln if ln.strip() else ln for ln in c.split("\n"))
        out.append(c)
    return "\n".join(out)


def main():
    src = open(HTML, encoding="utf-8").read()
    changed = 0
    for pid, ind in (("regRolePicker", 10), ("rolePicker", 8)):
        pat = re.compile(r'(<div id="%s"[^>]*>)(.*?)(\n\s*</div>)' % pid, re.S)
        m = pat.search(src)
        if not m:
            raise SystemExit("未找到 #%s" % pid)
        new = m.group(1) + "\n" + block(ind) + m.group(3)
        src = src[:m.start()] + new + src[m.end():]
        changed += 1
    # 同步更新两处注释里的角色数描述
    src = src.replace("<!-- 角色选择：5 位人物形象（樊哥 / 岳哥 / 阿果 / 鑫哥 / 阳哥） -->",
                      "<!-- 角色选择：20 位人物形象（原有 8 人 + 新增 12 人，与 ROLE_IDS 一一对应） -->")
    open(HTML, "w", encoding="utf-8").write(src)
    print("已重写 %d 处角色选择器，共 %d 个角色卡" % (changed, len(ROLES)))


if __name__ == "__main__":
    main()
