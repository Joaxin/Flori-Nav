"""nav-i18n.js 清理回归:英文词条标点契约 + 语言包条件加载静态断言。

- 英文译文值里不允许混入全角括号 / 全角标点;中文 key 不动。
- nav-i18n.js 只在 nav_lang == 'en' 时由 base.html 条件加载,中文页面不下发词典。

词条表结构(2027-01-01 key 化改造后):``KEYS = { '语义域.词条': ['中文默认', 'English'] }``,
运行时由 KEYS 派生兼容 DICT(zh → en)。本模块解析 KEYS 数组形态。
"""

import re

from django.test import SimpleTestCase

from .tests_nav_common import NAV_DIR, static_text


_I18N_JS = static_text('js/nav-i18n.js')
_BASE_HTML = (NAV_DIR / 'templates' / 'nav' / 'base.html').read_text(encoding='utf-8')

# 全角 / CJK 标点,英文值里不允许出现(em dash、省略号、箭头、emoji 等属正常排版,不在此列)
_FW_PUNCT = "（），。：；！？“”‘’、「」"


def _key_entries(js):
    """把 KEYS 里的 `'key': ['中文', 'English']` 抽成 [(key, zh, en), ...]。"""
    marker = 'var KEYS = {'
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

    tokens, j, n = [], 0, len(body)
    while j < n:
        c = body[j]
        if c in "'\"":
            q, k, buf = c, j + 1, []
            while k < n:
                if body[k] == '\\':
                    buf.append(body[k:k + 2])
                    k += 2
                    continue
                if body[k] == q:
                    break
                buf.append(body[k])
                k += 1
            tokens.append(('str', ''.join(buf)))
            j = k + 1
        else:
            tokens.append(('raw', c))
            j += 1

    entries, t = [], 0
    while t < len(tokens):
        if tokens[t][0] != 'str':
            t += 1
            continue
        key = tokens[t][1]
        u = t + 1
        while u < len(tokens) and tokens[u][0] == 'raw' and tokens[u][1] not in ':[':
            u += 1
        if u < len(tokens) and tokens[u][1] == ':':
            v = u + 1
            while v < len(tokens) and tokens[v][0] == 'raw' and tokens[v][1] != '[':
                v += 1
            if v < len(tokens) and tokens[v][1] == '[':
                strs, w = [], v + 1
                while w < len(tokens) and len(strs) < 2:
                    if tokens[w][0] == 'str':
                        strs.append(tokens[w][1])
                    w += 1
                if len(strs) == 2:
                    entries.append((key, strs[0], strs[1]))
                    t = w
                    continue
        t = u
    return entries


class I18nCleanupTests(SimpleTestCase):

    def test_dictionary_parsed(self):
        entries = _key_entries(_I18N_JS)
        self.assertGreater(len(entries), 500, '词条表解析数量异常')

    def test_english_values_have_no_fullwidth_punctuation(self):
        offenders = []
        for key, _zh, value in _key_entries(_I18N_JS):
            hits = sorted({ch for ch in value if ch in _FW_PUNCT})
            if hits:
                offenders.append((key, value, ''.join(hits)))
        self.assertEqual(
            offenders, [],
            '英文译文混入全角标点: ' + '; '.join(f'{k} -> {v} [{h}]' for k, v, h in offenders),
        )

    def test_i18n_script_conditionally_loaded(self):
        """base.html 用 {% if nav_lang == 'en' %} 包住 nav-i18n.js,且仅此一处引入。"""
        self.assertEqual(_BASE_HTML.count('js/nav-i18n.js'), 1, '模板里 nav-i18n.js 引用应唯一')
        guarded = re.search(
            r"\{%\s*if\s+nav_lang\s*==\s*'en'\s*%\}<script[^>]*src=\"\{%\s*static\s+'js/nav-i18n\.js'",
            _BASE_HTML,
        )
        self.assertIsNotNone(guarded, 'nav-i18n.js 必须在 {% if nav_lang == \'en\' %} 条件块内加载')
