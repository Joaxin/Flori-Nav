# -*- coding: utf-8 -*-
"""服务端 i18n 词条过滤器 / 标签(2027-01-01)。

词条唯一来源是 ``nav/static/js/nav-i18n.js`` 里的 ``KEYS`` 表
(``key: [中文默认, English]``)。Python 端解析同一份文件,不维护第二份译文,
避免 JS 与模板双份漂移。

- 中文页面:模板直接渲染 KEYS 里的中文默认值(不依赖 JS,零额外下载);
- 英文页面:按上下文 ``nav_lang`` 取英文;
- 解析失败 / key 不存在时原样输出入参,不抛异常打断渲染。

用法::

    {% load nav_i18n %}
    <div data-i18n="quick.appearance">{% tr 'quick.appearance' %}</div>
    <span>{{ 'quick.auto'|tr:nav_lang }}</span>
"""

import re
from functools import lru_cache
from pathlib import Path

from django import template
from django.conf import settings
from django.utils.html import escape
from django.utils.safestring import mark_safe

register = template.Library()

_STR_RE = re.compile(r"'(?:\\.|[^'\\])*'|\"(?:\\.|[^\"\\])*\"")


def _unescape(s):
    """还原 JS 字符串字面量里的转义序列(\\' \\n \\\\ 等),不动 UTF-8 原文。"""
    return (s.replace("\\'", "'")
             .replace('\\n', '\n')
             .replace('\\t', '\t')
             .replace('\\\\', '\\'))


@lru_cache(maxsize=1)
def _js_path():
    return Path(settings.BASE_DIR) / 'nav' / 'static' / 'js' / 'nav-i18n.js'


@lru_cache(maxsize=1)
def load_key_entries():
    """解析 ``KEYS = { 'key': ['中文', 'English'], ... }`` → ``{key: (zh, en)}``。

    解析失败返回空表:此时过滤器/标签全部回退原样输出,不影响页面渲染。
    """
    try:
        js = _js_path().read_text(encoding='utf-8')
    except OSError:
        return {}
    marker = 'var KEYS = {'
    if marker not in js:
        return {}
    start = js.index(marker)
    brace = js.index('{', start)
    depth, i, n = 0, brace, len(js)
    while i < n:
        c = js[i]
        if c == '{':
            depth += 1
        elif c == '}':
            depth -= 1
            if depth == 0:
                break
        i += 1
    body = js[brace + 1:i]

    entries = {}
    # 逐个字符串字面量扫:key, 然后 '[' 后的 zh, en
    pos = 0
    strs = [(m.start(), _unescape(m.group(0)[1:-1])) for m in _STR_RE.finditer(body)]
    idx = 0
    while idx + 2 < len(strs) + 1:
        if idx >= len(strs):
            break
        key = strs[idx][1]
        # 找 key 之后的 '[' 位置,再取其后前两个字符串
        after_key = strs[idx][0]
        bracket = body.find('[', after_key)
        next_strs = [s for s in strs[idx + 1:] if s[0] > bracket]
        if len(next_strs) >= 2:
            entries[key] = (next_strs[0][1], next_strs[1][1])
            idx += 3
        else:
            idx += 1
    return entries


@lru_cache(maxsize=1)
def _zh_index():
    return {zh: key for key, (zh, _en) in load_key_entries().items()}


def resolve(key_or_zh, lang):
    """按 key 或旧中文整句解析;lang 为 'en' 取英文,其余取中文默认。"""
    entries = load_key_entries()
    if key_or_zh in entries:
        zh, en = entries[key_or_zh]
        return en if lang == 'en' else zh
    key = _zh_index().get(key_or_zh)
    if key:
        zh, en = entries[key]
        return en if lang == 'en' else zh
    return key_or_zh


@register.filter
def tr(key_or_zh, lang=None):
    """``{{ 'key'|tr:nav_lang }}``;lang 缺省按中文。"""
    return mark_safe(escape(resolve(key_or_zh, lang or 'zh')))


@register.simple_tag(takes_context=True, name='tr')
def _tr_tag(context, key_or_zh):
    """``{% tr 'key' %}``,语言取自上下文 ``nav_lang``。"""
    lang = context.get('nav_lang', 'zh')
    return mark_safe(escape(resolve(key_or_zh, lang)))
