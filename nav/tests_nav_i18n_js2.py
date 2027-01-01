# -*- coding: utf-8 -*-
"""第二批 JS 动态文案 key 化回归(2027-01-01)。

覆盖归属文件:
- ``nav-search.js``（超级搜索 / 站内语义找站 / 隐私提示）
- ``nav-rag.js``（私有书签问答）
- ``nav-insights.js``（目录体检 / 周报 / 洞察结果）
- ``card-menu.js``（卡片右键菜单）
- ``nav-guest-manage.js``（访客本机新增/编辑/体检篮/统计/工具编辑）

契约:
- 本地 helper ``T(key, vars, zh)``:词典可用且 key 命中时走 ``NavI18n.tKw``;
  中文页 / 无词典 / key 未收录时回退本地中文默认,占位符 ``{name}`` 在本地插值。
- 每个 JS 里 ``T('...')`` 引用的 key 都必须在 ``KEYS`` 词条表收录。
"""

import json
import re
import shutil
import subprocess
import tempfile

from django.test import SimpleTestCase

from .tests_nav_common import static_text
from .tests_nav_i18n_cleanup import _key_entries


_I18N_JS = static_text('js/nav-i18n.js')

# 本批已 key 化的归属文件
_MIGRATED = (
    'js/nav-search.js',
    'js/nav-rag.js',
    'js/nav-insights.js',
    'js/card-menu.js',
    'js/nav-guest-manage.js',
    'js/nav-guest-ai.js',
)

_KEY_RE = re.compile(r"T\('([a-z0-9._-]+)'")


class I18nJs2KeyCoverageTests(SimpleTestCase):
    """已迁移 JS:引用的 key 全部收录进 KEYS,本地 helper 形态在位。"""

    def setUp(self):
        self.entries = dict((k, (z, e)) for k, z, e in _key_entries(_I18N_JS))

    def test_every_referenced_key_exists(self):
        missing = []
        for rel in _MIGRATED:
            src = static_text(rel)
            for key in _KEY_RE.findall(src):
                if key not in self.entries:
                    missing.append((rel, key))
        self.assertEqual(missing, [], 'JS 引用了未收录的 i18n key: %s' % missing)

    def test_local_helper_present_in_migrated_files(self):
        for rel in _MIGRATED:
            src = static_text(rel)
            self.assertIn('function T(key, vars, zh)', src, rel + ' 缺少本地 T helper')
            self.assertIn('keyToZh', src, rel + ' helper 未走 key 索引')
            self.assertIn('tKw', src, rel + ' helper 未走 tKw 翻译')

    def test_no_inline_en_fallback_left(self):
        """旧写法 T(zh, en) 已废弃:本批文件不应再出现第二参数内联英文。"""
        for rel in _MIGRATED:
            src = static_text(rel)
            self.assertNotIn('function T(zh, en)', src, rel + ' 仍为旧双内联写法')

    def test_new_keys_have_zh_and_en(self):
        for key in ('search.library_failed', 'rag.failed', 'insights.sev_high',
                    'card.move-to-category', 'tip.hidden-name',
                    'gm.stat_clicks', 'gm.added_n', 'gm.basket_empty',
                    'ga.hello_note', 'ga.available_n', 'ga.written_n'):
            self.assertIn(key, self.entries, '缺少词条: ' + key)
            zh, en = self.entries[key]
            self.assertTrue(zh.strip() and en.strip(), key + ' 词条为空')


class I18nJs2RuntimeTests(SimpleTestCase):
    """node 沙箱实跑:新 key 在 en 下取英文、占位符插值正确。"""

    def test_runtime_resolves_new_keys(self):
        node = shutil.which('node')
        if not node:
            self.skipTest('node 不可用,跳过运行时校验')
        sandbox = (
            "var document = { cookie: 'nav_lang=en', addEventListener: function () {}, "
            "readyState: 'complete', documentElement: { getAttribute: function () { return '' } }, "
            "body: null, getElementById: function () { return null } };\n"
            "var window = {};\n"
            "var localStorage = { getItem: function () { return null }, setItem: function () {} };\n"
            "var requestAnimationFrame = function () {};\n"
            "var MutationObserver = function () { this.observe = function () {} };\n"
        )
        js = _I18N_JS.replace('window.NavI18n =', 'globalThis.NavI18n =')
        probe = (
            "console.log(JSON.stringify({\n"
            "  failed: NavI18n.tKw('search.library_failed'),\n"
            "  rag: NavI18n.tKw('rag.answered_n', { n: 3 }),\n"
            "  moved: NavI18n.tKw('tip.moved-to-cat', { cat: '工具' }),\n"
            "  hidden: NavI18n.tKw('tip.hidden-name', { name: 'X' }),\n"
            "  avail: NavI18n.tKw('ga.available_n', { ok: 2, total: 5 })\n"
            "}));"
        )
        with tempfile.TemporaryDirectory() as tmp:
            script = tmp + '/js2_runtime.js'
            with open(script, 'w', encoding='utf-8') as fh:
                fh.write(sandbox + js + probe)
            out = subprocess.run([node, script], capture_output=True, text=True, timeout=30)
        self.assertEqual(out.returncode, 0, 'nav-i18n.js 运行时报错: ' + out.stderr)
        info = json.loads(out.stdout.strip().splitlines()[-1])
        self.assertEqual(info['failed'], 'AI library search failed; please retry')
        self.assertEqual(info['rag'], 'Answered using 3 bookmark(s)')
        # en 译文保留占位符替换,英文里不应出现未替换的 {n}/{cat}
        self.assertNotIn('{n}', info['rag'])
        self.assertNotIn('{cat}', info['moved'])
        self.assertNotIn('{name}', info['hidden'])
        self.assertEqual(info['avail'], 'Available 2/5')
        self.assertNotIn('{ok}', info['avail'])
        self.assertNotIn('{total}', info['avail'])
