# nav/textfmt.py
"""展示层文案清洗（2026-12-13）。

背景：内置站点的简介是一路手写/抓取攒下来的，很多是「Anthropic 对话,当前 Opus 5.5」
这种紧贴汉字的半角逗号，看着像原始 CSV 字段拼接。这里只在**展示**时把逗号换成
间隔号「 · 」，不动数据库里的原文——导出、编辑弹窗、搜索仍然拿到原始字符串。
"""

import re

_CJK = re.compile(r'[\u3400-\u4dbf\u4e00-\u9fff]')
_COMMA = re.compile(r'\s*[,、]\s*')
_DOT = re.compile(r'(?:\s*·\s*)+')
# 千分位逗号（1,000 / 10,000,000）不是字段分隔符，先摘出来，处理完再放回去。
# 判定标准：逗号左边是数字、右边正好是三位数字且后面不再接数字。
# 顺手容错手写时带空格的 "10, 000"（还原成标准写法 10,000）。
_THOUSANDS = re.compile(r'(?<=\d)[ \t]*,[ \t]*(?=\d{3}(?!\d))')
_THOUSANDS_PH = '\x00'


def tidy_description(text):
    """半角逗号/顿号 → 间隔号「 · 」，只处理含中文的文案。

    - 纯英文简介原样返回，避免把 "Inc., Ltd." 这类正常写法改坏；
    - 数字里的千分位逗号保持原样："支持 10,000 字符" 不会变成 "10 · 000"；
    - 连续分隔符压成一个，首尾的间隔号去掉。
    """
    s = str(text or '').strip()
    if not s or not _CJK.search(s):
        return s
    s = _THOUSANDS.sub(_THOUSANDS_PH, s)
    s = _COMMA.sub(' · ', s)
    s = _DOT.sub(' · ', s)
    return s.replace(_THOUSANDS_PH, ',').strip(' ·')
