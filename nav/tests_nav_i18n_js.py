# -*- coding: utf-8 -*-
"""第三批 JS 动态文案 key 化回归(2027-01-01)。

归属文件:
- ``js/import-export.js`` 书签导入弹窗 / 导入导出状态与错误提示
- ``js/find-ai.js`` AI 找网站生成 / 手动模式 / 导入结果提示
- ``js/ai-classify.js`` AI 分类弹窗标题 / 状态 / 结果 / 应用按钮
- ``js/link-ai.js`` AI 修复链接提示 / 按钮 / 结果
- ``js/linktest.js`` 测活进度 / 结果 / 超时 / 代理提示 / 重试 / 复制
- ``js/health.js`` 体检 / 卫生检查 / 重复项 / 归档 / 热力 / 批量弹窗与 toast

契约:
- 每个文件闭包内定义本地兜底 helper ``navTr(key, zhDefault, vars)``:
  词典可用且 key 命中走 ``window.NavI18n.t``;中文页 / 无词典 / 未命中回退中文默认,
  占位符 ``{name}`` 在本地插值。
- ``navTr(...)`` 引用的 key 全部收录在 ``KEYS`` 词条表(唯一词条源)。
- 除允许清单(注释 / AI 提示词模板 / 内部数据常量 / 数据数组里传给 navTr 的中文默认)外,
  不再残留裸写的用户可见中文 UI 文案。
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

_MIGRATED = (
    'js/import-export.js',
    'js/find-ai.js',
    'js/ai-classify.js',
    'js/link-ai.js',
    'js/linktest.js',
    'js/health.js',
)

_KEY_RE = re.compile(r"navTr\(\s*'([a-z0-9._-]+)'")
# health.js ERR_LABELS 数据数组:[/regex/, 'key', 'zh 默认'],第二元素也是词典 key
_ERR_LABEL_KEY_RE = re.compile(r"\[/[^]]*/,\s*'([a-z0-9._-]+)'")

# 允许保留、不走 navTr 的中文:AI 提示词模板(只作为剪贴板提示词,不进界面)、
# 内部数据前缀常量、错误分类数据数组里传给 navTr 的中文默认。
_ALLOW_EXACT = {
    'js/import-export.js': {'书签分类:'},
    'js/health.js': {'代理连接失败', 'SSL 异常', '连接超时', '域名解析失败',
                     '无法访问', '页面异常'},
}
_ALLOW_SUBSTR = {
    'js/link-ai.js': ('请为下列每个站点', '请检查并规范化下列网址',
                      '请为下列站点补全分类', '下面是我导航里的一批站点',
                      '优先使用给定词表', '可用分类词表', '可用标签词表'),
}

_CJK = re.compile(r'[一-鿿]')


def _strip_comments(src):
    """去掉 ``//`` 行注释与 ``/* */`` 块注释(不切字符串字面量)。"""
    out, i, n = [], 0, len(src)
    while i < n:
        if src[i:i + 2] == '//':
            j = src.find('\n', i)
            i = n if j < 0 else j
        elif src[i:i + 2] == '/*':
            j = src.find('*/', i + 2)
            i = n if j < 0 else j + 2
        else:
            out.append(src[i])
            i += 1
    return ''.join(out)


def _quoted_chinese(src):
    """收集含中文的引号字符串字面量内容。"""
    for m in re.finditer(r"(['\"])(.*?)\1", src, flags=re.S):
        if _CJK.search(m.group(2)):
            yield m.group(2)


class I18nJs3HelperTests(SimpleTestCase):
    """本地 navTr helper 形态在位,兜底形态与词典查找路径齐备。"""

    def test_helper_present_in_each_file(self):
        for rel in _MIGRATED:
            src = static_text(rel)
            self.assertIn('function navTr(key, zhDefault, vars)', src,
                          rel + ' 缺少本地 navTr helper')
            self.assertIn('window.NavI18n && window.NavI18n.t', src,
                          rel + ' helper 未判存 NavI18n')
            self.assertIn('zhDefault', src, rel + ' helper 未回退中文默认')
            self.assertIn('replace(/\\{(\\w+)\\}/g', src,
                          rel + ' helper 未做 {name} 占位符插值')

    def test_no_old_inline_i18n_helper_left(self):
        for rel in _MIGRATED:
            src = static_text(rel)
            self.assertNotIn('function i18nT(', src, rel + ' 仍为旧双内联 i18nT')
            self.assertNotIn('function T(key, vars, zh)', src, rel + ' 仍为旧 T helper')


class I18nJs3KeyCoverageTests(SimpleTestCase):
    """已迁移 JS:引用的 key 全部收录进 KEYS。"""

    def setUp(self):
        self.entries = dict((k, (z, e)) for k, z, e in _key_entries(_I18N_JS))

    def test_every_referenced_key_exists(self):
        missing = []
        for rel in _MIGRATED:
            src = static_text(rel)
            keys = set(_KEY_RE.findall(src))
            if rel == 'js/health.js':
                keys |= set(_ERR_LABEL_KEY_RE.findall(src))
            for key in keys:
                if key not in self.entries:
                    missing.append((rel, key))
        self.assertEqual(missing, [], 'JS 引用了未收录的 i18n key: %s' % missing)

    def test_referenced_keys_have_zh_and_en(self):
        bad = []
        for rel in _MIGRATED:
            src = static_text(rel)
            for key in set(_KEY_RE.findall(src)):
                if key in self.entries:
                    zh, en = self.entries[key]
                    if not zh.strip() or not en.strip():
                        bad.append((rel, key))
        self.assertEqual(bad, [], '词条中文/英文为空: %s' % bad)

    def test_sample_new_keys_present(self):
        for key in ('ie.import-aborted-none', 'fai.reload-now', 'nac.batch-failed',
                    'nail.conflict-skip', 'lt.skipped-reason', 'hs.health-ok'):
            self.assertIn(key, self.entries, '缺少词条: ' + key)


class I18nJs3BareChineseTests(SimpleTestCase):
    """除允许清单外,不再残留裸写的中文 UI 文案。"""

    def test_no_bare_chinese_outside_allowlist(self):
        leftovers = {}
        for rel in _MIGRATED:
            src = _strip_comments(static_text(rel))
            allow_exact = _ALLOW_EXACT.get(rel, set())
            allow_sub = _ALLOW_SUBSTR.get(rel, ())
            bad = []
            for line in src.splitlines():
                if not _CJK.search(line):
                    continue
                if 'navTr(' in line:
                    continue  # 该行中文属于 navTr 的中文默认
                for lit in _quoted_chinese(line):
                    if lit in allow_exact:
                        continue
                    if any(sub in lit for sub in allow_sub):
                        continue
                    bad.append(lit)
            if bad:
                leftovers[rel] = sorted(set(bad))
        self.assertEqual(leftovers, {}, '存在未 key 化的裸写中文文案: %s' % leftovers)


class I18nJs3RuntimeTests(SimpleTestCase):
    """node 沙箱实跑:无词典回退中文默认;en 下走词典返回英文。"""

    def _helper(self):
        return static_text('js/health.js')

    def test_runtime_falls_back_to_zh_default_without_dict(self):
        node = shutil.which('node')
        if not node:
            self.skipTest('node 不可用,跳过运行时校验')
        sandbox = (
            "var document = { cookie: '', addEventListener: function () {}, "
            "readyState: 'complete', documentElement: { getAttribute: function () { return '' } }, "
            "body: null, getElementById: function () { return null } };\n"
            "var window = {};\n"
            "var localStorage = { getItem: function () { return null }, setItem: function () {} };\n"
        )
        m = re.search(r'function navTr\(key, zhDefault, vars\)\s*\{.*?\n    \}', self._helper(), re.S)
        self.assertTrue(m, '未能从 JS 中抽取 navTr helper')
        probe = (
            "console.log(JSON.stringify({\n"
            "  plain: navTr('demo.plain', '未收录的默认文案'),\n"
            "  vars: navTr('demo.vars', '共 {n} 条', { n: 3 }),\n"
            "  nav: typeof NavI18n === 'undefined'\n"
            "}));"
        )
        with tempfile.TemporaryDirectory() as tmp:
            script = tmp + '/js3_zh.js'
            with open(script, 'w', encoding='utf-8') as fh:
                fh.write(sandbox + m.group(0) + '\n' + probe)
            out = subprocess.run([node, script], capture_output=True, text=True, timeout=30)
        self.assertEqual(out.returncode, 0, 'helper 运行时报错: ' + out.stderr)
        info = json.loads(out.stdout.strip().splitlines()[-1])
        self.assertEqual(info['plain'], '未收录的默认文案')
        self.assertEqual(info['vars'], '共 3 条')
        self.assertTrue(info['nav'], '无词典场景下不应存在 NavI18n')

    def test_runtime_resolves_en_via_dict(self):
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
        m = re.search(r'function navTr\(key, zhDefault, vars\)\s*\{.*?\n    \}', self._helper(), re.S)
        expose = 'window.NavI18n = NavI18n;\n'
        probe = (
            "console.log(JSON.stringify({\n"
            "  ok: navTr('hs.health-ok', '正常'),\n"
            "  reload: navTr('fai.reload-now', '立即刷新'),\n"
            "  vars: navTr('hs.badge-ok', '通 {n}', { n: 2 })\n"
            "}));"
        )
        with tempfile.TemporaryDirectory() as tmp:
            script = tmp + '/js3_en.js'
            with open(script, 'w', encoding='utf-8') as fh:
                fh.write(sandbox + js + '\n' + expose + m.group(0) + '\n' + probe)
            out = subprocess.run([node, script], capture_output=True, text=True, timeout=30)
        self.assertEqual(out.returncode, 0, '词典运行时报错: ' + out.stderr)
        info = json.loads(out.stdout.strip().splitlines()[-1])
        self.assertEqual(info['ok'], 'OK')
        self.assertEqual(info['reload'], 'Refresh now')
        self.assertNotIn('{n}', info['vars'])
