# -*- coding: utf-8 -*-
"""第七批 JS 动态文案 key 化回归(2027-01-01)。

收尾归属 16 个 JS 文件中残留的可见中文动态文案:
- navTr 形态: ai-classify / find-ai / health / import-export / linktest /
  link-ai / footprint / nav-backup / nav-fs-backup / nav-owner-ops
- T 形态: card-menu / batch / nav-webdav / nav-search / nav-rag / nav-insights

契约:
- ``navTr(key, zhDefault, vars)``:词典可用且 key 命中走 ``window.NavI18n.t``;
  中文页 / 无词典 / 未命中回退中文默认,占位符 ``{name}`` 本地插值。
- ``T(key, vars, zh)``:词典可用且 key 命中时走 ``NavI18n.tKw``;中文页 / 无词典 /
  未收录时回退本地中文默认,占位符由 ``i18nApply`` 本地插值。
- helper 引用的 key 全部收录在 ``KEYS`` 词条表(唯一词条源)。
- 除允许清单(注释 / AI 提示词模板 / 内部数据常量 / 数据数组里传给 helper 的
  中文默认 / 跨行 T() 第三参中文默认)外,不再残留裸写的用户可见中文 UI 文案。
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

_NAVTR_FILES = (
    'js/ai-classify.js',
    'js/find-ai.js',
    'js/health.js',
    'js/import-export.js',
    'js/linktest.js',
    'js/link-ai.js',
    'js/footprint.js',
    'js/nav-backup.js',
    'js/nav-fs-backup.js',
    'js/nav-owner-ops.js',
)

_T_FILES = (
    'js/card-menu.js',
    'js/batch.js',
    'js/nav-webdav.js',
    'js/nav-search.js',
    'js/nav-rag.js',
    'js/nav-insights.js',
)

_MIGRATED = _NAVTR_FILES + _T_FILES

_KEY_RE = re.compile(r"navTr\(\s*'([a-z0-9._-]+)'")
_T_KEY_RE = re.compile(r"\bT\(\s*'([a-z0-9._-]+)'")
# health.js ERR_LABELS 数据数组:[/regex/, 'key', 'zh 默认'],第二元素也是词典 key
_ERR_LABEL_KEY_RE = re.compile(r"\[/[^]]*/,\s*'([a-z0-9._-]+)'")

# 允许保留、不走 helper 的中文:AI 提示词模板(只作为剪贴板提示词,不进界面)、
# 内部数据前缀常量、错误分类数据数组里传给 navTr 的中文默认、
# 跨行 T() 调用第三参的中文默认。
_ALLOW_EXACT = {
    'js/import-export.js': {'书签分类:'},
    'js/health.js': {'代理连接失败', 'SSL 异常', '连接超时', '域名解析失败',
                     '无法访问', '页面异常'},
    'js/nav-insights.js': {'{total} 个站点 · {cats} 个大类 · {subs} 个子分类 · 休眠 {archived}'},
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


class I18nJs7HelperTests(SimpleTestCase):
    """本地 helper 形态在位:navTr 与 T 两套兜底路径齐备。"""

    def test_navtr_helper_present(self):
        for rel in _NAVTR_FILES:
            src = static_text(rel)
            self.assertIn('function navTr(key, zhDefault, vars)', src,
                          rel + ' 缺少本地 navTr helper')
            self.assertIn('window.NavI18n && window.NavI18n.t', src,
                          rel + ' helper 未判存 NavI18n')
            self.assertIn('zhDefault', src, rel + ' helper 未回退中文默认')
            self.assertIn('replace(/\\{(\\w+)\\}/g', src,
                          rel + ' helper 未做 {name} 占位符插值')

    def test_t_helper_present(self):
        for rel in _T_FILES:
            src = static_text(rel)
            self.assertIn('function T(key, vars, zh)', src,
                          rel + ' 缺少本地 T helper')
            self.assertIn('function i18nApply(tpl, vars)', src,
                          rel + ' 缺少 i18nApply 占位符插值')
            self.assertIn('keyToZh', src, rel + ' helper 未走 key 索引')
            self.assertIn('tKw', src, rel + ' helper 未走 tKw 翻译')

    def test_no_old_inline_helper_left(self):
        for rel in _MIGRATED:
            src = static_text(rel)
            self.assertNotIn('function i18nT(', src, rel + ' 仍为旧双内联 i18nT')
            self.assertNotIn('function T(zh, en)', src, rel + ' 仍为旧双内联 T(zh, en)')


class I18nJs7KeyCoverageTests(SimpleTestCase):
    """已迁移 JS:引用的 key 全部收录进 KEYS,中文/英文默认非空。"""

    def setUp(self):
        self.entries = dict((k, (z, e)) for k, z, e in _key_entries(_I18N_JS))

    def test_every_referenced_key_exists(self):
        missing = []
        for rel in _MIGRATED:
            src = static_text(rel)
            keys = set(_KEY_RE.findall(src)) | set(_T_KEY_RE.findall(src))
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
            keys = set(_KEY_RE.findall(src)) | set(_T_KEY_RE.findall(src))
            for key in keys:
                if key in self.entries:
                    zh, en = self.entries[key]
                    if not zh.strip() or not en.strip():
                        bad.append((rel, key))
        self.assertEqual(bad, [], '词条中文/英文为空: %s' % bad)

    def test_sample_new_keys_present(self):
        for key in ('foot.top-sites', 'foot.cleared-toast',
                    'bk.restore-title', 'bk.downloaded-n',
                    'fs.title', 'fs.summary', 'fs.fallback-download',
                    'own.scope-effective', 'own.quiz-on-toast',
                    'wbd.backup-to', 'wbd.found-n'):
            self.assertIn(key, self.entries, '缺少词条: ' + key)
            zh, en = self.entries[key]
            self.assertTrue(zh.strip() and en.strip(), key + ' 词条为空')


class I18nJs7BareChineseTests(SimpleTestCase):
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
                if 'navTr(' in line or re.search(r'\bT\(', line):
                    continue  # 该行中文属于 helper 的中文默认/占位符
                for lit in _quoted_chinese(line):
                    if lit in allow_exact:
                        continue
                    if any(sub in lit for sub in allow_sub):
                        continue
                    bad.append(lit)
            if bad:
                leftovers[rel] = sorted(set(bad))
        self.assertEqual(leftovers, {}, '存在未 key 化的裸写中文文案: %s' % leftovers)


class I18nJs7RuntimeTests(SimpleTestCase):
    """node 沙箱实跑:中文回退 / en 走词典 / 占位符回退。"""

    def _node(self):
        return shutil.which('node')

    def _sandbox(self, en=False):
        return (
            "var document = { cookie: '%s', addEventListener: function () {}, "
            "readyState: 'complete', documentElement: { getAttribute: function () { return '' } }, "
            "body: null, getElementById: function () { return null } };\n"
            "var window = {};\n"
            "var localStorage = { getItem: function () { return null }, setItem: function () {} };\n"
            "var requestAnimationFrame = function () {};\n"
            "var MutationObserver = function () { this.observe = function () {} };\n"
            % ('nav_lang=en' if en else '')
        )

    def test_runtime_navtr_falls_back_to_zh_without_dict(self):
        node = self._node()
        if not node:
            self.skipTest('node 不可用,跳过运行时校验')
        m = re.search(r'function navTr\(key, zhDefault, vars\)\s*\{.*?\n    \}',
                      static_text('js/footprint.js'), re.S)
        self.assertTrue(m, '未能从 footprint.js 抽取 navTr helper')
        probe = (
            "console.log(JSON.stringify({\n"
            "  plain: navTr('demo.plain', '未收录的默认文案'),\n"
            "  vars: navTr('demo.vars', '<b>{n}</b> 天有记录', { n: 7 }),\n"
            "  nav: typeof NavI18n === 'undefined'\n"
            "}));"
        )
        with tempfile.TemporaryDirectory() as tmp:
            script = tmp + '/js7_zh.js'
            with open(script, 'w', encoding='utf-8') as fh:
                fh.write(self._sandbox() + m.group(0) + '\n' + probe)
            out = subprocess.run([node, script], capture_output=True, text=True, timeout=30)
        self.assertEqual(out.returncode, 0, 'helper 运行时报错: ' + out.stderr)
        info = json.loads(out.stdout.strip().splitlines()[-1])
        self.assertEqual(info['plain'], '未收录的默认文案')
        self.assertEqual(info['vars'], '<b>7</b> 天有记录')
        self.assertTrue(info['nav'], '无词典场景下不应存在 NavI18n')

    def test_runtime_t_helper_en_and_zh_fallback(self):
        node = self._node()
        if not node:
            self.skipTest('node 不可用,跳过运行时校验')
        src = static_text('js/batch.js')
        m1 = re.search(r'function i18nApply\(tpl, vars\)\s*\{.*?\n    \}', src, re.S)
        m2 = re.search(r'function T\(key, vars, zh\)\s*\{.*?\n    \}', src, re.S)
        self.assertTrue(m1 and m2, '未能从 batch.js 抽取 T/i18nApply helper')
        js = _I18N_JS.replace('window.NavI18n =', 'globalThis.NavI18n =')
        probe = (
            "console.log(JSON.stringify({\n"
            "  en: T('tip.more-batch-actions-cop', null, '更多批量操作'),\n"
            "  enVars: T('gm.clicks_n', { n: 3 }, '{n} 次点击'),\n"
            "  miss: T('demo.miss', { n: 1 }, '未收录回退 {n} 项')\n"
            "}));"
        )
        with tempfile.TemporaryDirectory() as tmp:
            script = tmp + '/js7_t_en.js'
            with open(script, 'w', encoding='utf-8') as fh:
                fh.write(self._sandbox(en=True) + js + '\nwindow.NavI18n = NavI18n;\n'
                         + m1.group(0) + '\n' + m2.group(0) + '\n' + probe)
            out = subprocess.run([node, script], capture_output=True, text=True, timeout=30)
        self.assertEqual(out.returncode, 0, 'T helper 运行时报错: ' + out.stderr)
        info = json.loads(out.stdout.strip().splitlines()[-1])
        self.assertNotEqual(info['en'], '更多批量操作')
        self.assertNotIn('{n}', info['enVars'])
        # 未收录 key 回退本地中文默认,占位符本地插值
        self.assertEqual(info['miss'], '未收录回退 1 项')

    def test_runtime_new_keys_resolve_english(self):
        node = self._node()
        if not node:
            self.skipTest('node 不可用,跳过运行时校验')
        js = _I18N_JS.replace('window.NavI18n =', 'globalThis.NavI18n =')
        probe = (
            "console.log(JSON.stringify({\n"
            "  top: NavI18n.tKw('foot.top-sites'),\n"
            "  summary: NavI18n.tKw('fs.summary', { created: '2027-01-01', mode: 'Owner', count: 4, sites: 3 }),\n"
            "  scope: NavI18n.tKw('own.scope-toast'),\n"
            "  wbd: NavI18n.tKw('wbd.backup-to', { name: 'nav_backup_2027-01-01.json' })\n"
            "}));"
        )
        with tempfile.TemporaryDirectory() as tmp:
            script = tmp + '/js7_en.js'
            with open(script, 'w', encoding='utf-8') as fh:
                fh.write(self._sandbox(en=True) + js + '\n' + probe)
            out = subprocess.run([node, script], capture_output=True, text=True, timeout=30)
        self.assertEqual(out.returncode, 0, 'nav-i18n.js 运行时报错: ' + out.stderr)
        info = json.loads(out.stdout.strip().splitlines()[-1])
        self.assertEqual(info['top'], 'Most opened sites')
        self.assertNotIn('{created}', info['summary'])
        self.assertNotIn('{mode}', info['summary'])
        self.assertNotIn('{count}', info['summary'])
        self.assertNotIn('{sites}', info['summary'])
        self.assertEqual(info['scope'], 'Guest page scope updated')
        self.assertNotIn('{name}', info['wbd'])
