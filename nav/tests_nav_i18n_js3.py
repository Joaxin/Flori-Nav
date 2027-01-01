# -*- coding: utf-8 -*-
"""第三批 JS 动态文案 key 化回归(2027-01-01)。

归属文件:``nav/static/js/nav-sites.js``(站点表单 / 分类管理 / 站点排序 / 工具上传删除)。

契约:
- 本地 helper ``T(key, vars, zh)``:词典可用且 key 命中时走 ``NavI18n.tKw``;
  中文页 / 无词典 / key 未收录时回退本地中文默认,占位符 ``{name}`` 在本地插值。
- 脚本内 ``T('...')`` 引用的 key 都必须在 ``KEYS`` 词条表收录;
  第三参中文默认值必须与词条表中文默认一致(无词典回退不漂移)。
- 旧双内联 helper(``sfI18n`` / ``delT``)已移除,不再残留。
"""

import json
import re
import shutil
import subprocess
import tempfile

from django.test import SimpleTestCase

from .tests_nav_common import NAV_DIR, static_text
from .tests_nav_i18n_cleanup import _key_entries


_I18N_JS = static_text('js/nav-i18n.js')
# 归属文件仅 nav-sites.js;``nav-sites-search.js`` / ``nav-sites-nav.js`` 属其它批次,
# 不经 _JS_BUNDLES 拼接,避免把他人片段的词条纳入本批断言。
_SRC = (NAV_DIR / 'static' / 'js' / 'nav-sites.js').read_text(encoding='utf-8')

_KEY_RE = re.compile(r"T\('([a-z0-9._-]+)'")
# T('key', vars, '中文默认') 第三参抽取(第二参可为 null / 占位对象)
_CALL_RE = re.compile(
    r"T\('([a-z0-9._-]+)'\s*,\s*(?:\{[^}]*\}|null)\s*,\s*'((?:\\.|[^'\\])*)'"
)

# 允许残留的内部兜底串:内部错误码 / 拒绝原因,不直接面向用户成句展示。
_ALLOWED_RESIDUAL = {
    '操作失败',
    '未配置 linkIndex',
}


def _strip_comments_and_t_calls(src):
    """剥掉注释与整段 ``T(...)`` 调用,便于扫描剩余裸中文串。"""
    s = re.sub(r'/\*[\s\S]*?\*/', '', src)
    s = re.sub(r'//[^\n]*', '', s)
    out, i, n = [], 0, len(s)
    while i < n:
        if s[i] == 'T' and i + 1 < n and s[i + 1] == '(':
            depth, j = 1, i + 2
            while j < n:
                if s[j] == '(':
                    depth += 1
                elif s[j] == ')':
                    depth -= 1
                    if depth == 0:
                        break
                j += 1
            i = j + 1
            continue
        out.append(s[i])
        i += 1
    return ''.join(out)


class I18nJs3KeyCoverageTests(SimpleTestCase):
    """nav-sites.js:引用 key 全部收录,helper 形态在位,中文默认不漂移。"""

    def setUp(self):
        self.entries = dict((k, (z, e)) for k, z, e in _key_entries(_I18N_JS))

    def test_every_referenced_key_exists(self):
        missing = [k for k in _KEY_RE.findall(_SRC) if k not in self.entries]
        self.assertEqual(missing, [], 'nav-sites.js 引用了未收录的 i18n key: %s' % missing)

    def test_local_helper_present(self):
        self.assertIn('function T(key, vars, zh)', _SRC, '缺少本地 T helper')
        self.assertIn('keyToZh', _SRC, 'helper 未走 key 索引')
        self.assertIn('tKw', _SRC, 'helper 未走 tKw 翻译')

    def test_old_inline_helpers_removed(self):
        self.assertNotIn('function delT', _SRC, '旧双内联 delT 仍残留')
        self.assertNotIn('function sfI18n', _SRC, '旧 sfI18n 仍残留')

    def test_zh_default_matches_dict(self):
        """第三参中文默认必须与词条表一致;无词典回退时不出现两套文案。"""
        mismatches = []
        for key, zh in _CALL_RE.findall(_SRC):
            if key in self.entries and self.entries[key][0] != zh:
                mismatches.append((key, self.entries[key][0], zh))
        self.assertEqual(mismatches, [], '中文默认与词条表不一致: %s' % mismatches)

    def test_no_bare_visible_chinese_literal(self):
        """剥掉注释与 T 调用后,剩余字符串字面量里不允许出现面向用户的裸中文。"""
        leftover = _strip_comments_and_t_calls(_SRC)
        literals = re.findall(
            r"'(?:\\.|[^'\\])*'|\"(?:\\.|[^\"\\])*\"|`(?:\\.|[^`])*`", leftover)
        residual = []
        for lit in literals:
            if re.search(r'[一-龥]', lit):
                text = lit[1:-1]
                if text not in _ALLOWED_RESIDUAL:
                    residual.append(lit)
        self.assertEqual(residual, [], '残留未 key 化的可见中文串: %s' % residual)


class I18nJs3RuntimeTests(SimpleTestCase):
    """node 沙箱实跑:新 key 在 en 下取英文,占位符插值正确。"""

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
            "  forms: NavI18n.tKw('sites.max-forms', { n: 3 }),\n"
            "  dup: NavI18n.tKw('sites.dup-in-nav', { path: '工具', name: 'X' }),\n"
            "  batch: NavI18n.tKw('sites.batch-result', { ok: 2, fail: 1 }),\n"
            "  welcome: NavI18n.tKw('sites.welcome-n', { names: 'A', n: 4 }),\n"
            "  sites: NavI18n.tKw('sites.sites-n', { n: 5 })\n"
            "}));"
        )
        with tempfile.TemporaryDirectory() as tmp:
            script = tmp + '/js3_runtime.js'
            with open(script, 'w', encoding='utf-8') as fh:
                fh.write(sandbox + js + probe)
            out = subprocess.run([node, script], capture_output=True, text=True, timeout=30)
        self.assertEqual(out.returncode, 0, 'nav-i18n.js 运行时报错: ' + out.stderr)
        info = json.loads(out.stdout.strip().splitlines()[-1])
        self.assertEqual(info['forms'], 'At most 3 site forms')
        self.assertEqual(info['dup'], 'Already in navigation "工具": X')
        self.assertEqual(
            info['batch'],
            'Succeeded 2 item(s), failed 1 item(s) (see red text in each form)')
        self.assertEqual(info['welcome'], 'A and 4 more')
        self.assertEqual(info['sites'], '5 sites')
        # 英文译文里不应残留未替换的占位符
        for value in info.values():
            self.assertNotRegex(value, r'\{[a-z]+\}')
