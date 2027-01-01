# -*- coding: utf-8 -*-
"""第四批 JS 动态文案 key 化回归(2027-01-01)。

归属文件:
- ``js/stars-filter.js`` 星标 / 标签筛选 / 智能集合 / 快捷键提示
- ``js/theme.js`` 皮肤 / 壁纸 / 时钟问候 / 倒计时 / 收藏本地化
- ``js/nav-sites-nav.js`` 多选批量视图提示
- ``js/nav-sites-search.js`` 搜索引擎管理与提交提示
- ``js/nav-skins.js`` 背景装饰控件
- ``js/nav-smart.js`` 智能集合规则字段 / 操作符 / 弹窗文案
- ``js/nav-lazy.js`` 分类懒加载失败 / 进度提示
- ``js/nav-hotkeys.js`` 快捷键设置项名称与说明
- ``js/nav-cmd.js`` 命令面板内置命令 / 空态 / 输入框
- ``js/nav-site-sort.js`` 整理模式 / 拖拽排序 / 换分类提示
- ``js/nav-sync.js`` 无用户可见动态文案,本批未改
- ``js/nav-presets.js`` 预设注册表元数据(name/desc/mobile)由模板 ``{% tr %}`` 消费,
  本文件保留为数据,不接入 helper

契约:
- 接入文件闭包内定义本地兜底 helper ``T(key, vars, zh)``:词典可用且 key 命中走
  ``window.NavI18n.tKw``;中文页 / 无词典 / 未命中回退第三参中文默认,``{name}`` 本地插值。
- ``T(...)`` 及数据数组里引用的 key 全部收录在 ``KEYS`` 词条表(唯一词条源)。
- 除允许清单(注释 / console 日志 / 内部错误码 / 品牌与引擎数据 / 注册表元数据 /
  传给 helper 的中文兜底第三参)外,不再残留裸写的用户可见中文 UI 文案。
"""

import json
import re
import shutil
import subprocess
import tempfile

from django.test import SimpleTestCase

from .tests_nav_common import static_text, strip_js_comments, function_body
from .tests_nav_i18n_cleanup import _key_entries


_I18N_JS = static_text('js/nav-i18n.js')

# 接入 helper 的文件(nav-sync 无可视文案、nav-presets 为注册表数据,不在其中)
_HELPER_FILES = (
    'js/stars-filter.js',
    'js/theme.js',
    'js/nav-sites-nav.js',
    'js/nav-sites-search.js',
    'js/nav-skins.js',
    'js/nav-smart.js',
    'js/nav-lazy.js',
    'js/nav-hotkeys.js',
    'js/nav-cmd.js',
    'js/nav-site-sort.js',
)

# 全部归属文件(含未接 helper 的两个,仅做 key 覆盖与残留口径区分)
_ALL_FILES = _HELPER_FILES + (
    'js/nav-sync.js',
    'js/nav-presets.js',
)

# 形如 ``domain.word`` 的词典 key;排除 CSS 选择器 / Bootstrap 事件名等非词典串
_KEY_RE = re.compile(r"'([a-z][a-z0-9]*(?:\.[a-z0-9-]+)+)'")
_SELECTOR_RE = re.compile(
    r'^(a|b|img|div|span|button|small|label|nav-|\.|\#)|'
    r'\.bs\.|^(show|hidden|click|mouse|keydown|keyup|change|load)\.'
)

_CJK = re.compile(r'[一-鿿]')
_STR_RE = re.compile(r"'((?:\\.|[^'\\])*)'|\"((?:\\.|[^\"\\])*)\"")

# 注册表元数据:整文件保留为数据,不做裸写中文扫描
_REGISTRY_FILES = {'js/nav-presets.js'}

# 允许保留、不走 helper 的中文(品牌 / 引擎数据、内部标签键、日志、内部错误、注册表元数据)
_ALLOW_EXACT = {
    'js/stars-filter.js': {
        '主站', '子页', '备用',
        '每个分组内会按点击次数从高到低重新编号并写入数据库，之后所有设备和访客页都默认按这个顺序显示。\\n现有手工顺序会被覆盖，无法撤销；写入后自动切回「默认顺序」。',
    },
    'js/nav-sites-search.js': {
        '百度', '搜狗', '360 搜索', '夸克', '百', '搜', '夸', '360',
    },
    'js/nav-skins.js': {'背景装饰'},
    'js/nav-lazy.js': {
        '分类内容格式不对',
        '[nav-lazy] 星标状态补同步失败',
        '[nav-lazy] 懒加载后补过滤失败',
    },
    'js/theme.js': {
        '日一二三四五六',
        '下午好', '中午好', '夜深了', '早上好', '晚上好',
        '{m}月{d}日 周{week} · 今年第{day}天',
        '✓ 已本地化 {done} 个{failed}{remaining}',
        '淡一点', '减少动态',  # // 注释里被引号包住的残句
    },
    'js/nav-smart.js': {
        # FIELD_OPTIONS / OP_OPTIONS 数据数组第三元素:随 key 成对的中文兜底
        '名称', '网址', '分类', '小分类', '描述', '标签', '点击次数',
        '打不开', '休眠', '创建天数', '等于', '不等于', '包含', '不包含',
        '属于', '存在',
    },
}

# 数据数组 / 配置对象里与 key 成对存放的中文兜底(字段名第三参 / nameZh / descZh / titleZh / hintZh)
_ALLOW_FIELD_SUFFIX = ('Zh',)


def _literals(line):
    for m in _STR_RE.finditer(line):
        s = m.group(1) if m.group(1) is not None else m.group(2)
        if s and _CJK.search(s):
            yield s


class I18nJs4HelperTests(SimpleTestCase):
    """本地 T helper 形态在位,兜底形态与词典查找路径齐备。"""

    def test_helper_present_in_each_file(self):
        for rel in _HELPER_FILES:
            src = static_text(rel)
            self.assertIn('function T(key, vars, zh)', src, rel + ' 缺少本地 T helper')
            self.assertIn('window.NavI18n.keyToZh', src, rel + ' helper 未判存 keyToZh')
            self.assertIn('tKw', src, rel + ' helper 未走词典 tKw')
            self.assertIn('getLang', src, rel + ' helper 未判断语言')
            self.assertIn('function i18nApply', src, rel + ' 缺少占位符插值函数')
            self.assertIn('replace(/\\{(\\w+)\\}/g', src,
                          rel + ' helper 未做 {name} 占位符插值')

    def test_no_old_two_arg_bilingual_helper_left(self):
        for rel in _HELPER_FILES:
            src = static_text(rel)
            self.assertNotIn('function i18nT(', src, rel + ' 残留旧双内联 i18nT')
            self.assertNotIn('skinT(', src, rel + ' 残留旧 skinT')


class I18nJs4KeyCoverageTests(SimpleTestCase):
    """已迁移 JS:引用的词典 key 全部收录进 KEYS,且中英非空。"""

    def setUp(self):
        self.entries = dict((k, (z, e)) for k, z, e in _key_entries(_I18N_JS))

    def _keys(self, src):
        out = set()
        for k in _KEY_RE.findall(src):
            if _SELECTOR_RE.search(k):
                continue
            out.add(k)
        return out

    def test_every_referenced_key_exists(self):
        missing = []
        for rel in _ALL_FILES:
            for key in self._keys(static_text(rel)):
                if key not in self.entries:
                    missing.append((rel, key))
        self.assertEqual(missing, [], 'JS 引用了未收录的 i18n key: %s' % missing)

    def test_referenced_keys_have_zh_and_en(self):
        bad = []
        for rel in _ALL_FILES:
            for key in self._keys(static_text(rel)):
                if key in self.entries:
                    zh, en = self.entries[key]
                    if not zh.strip() or not en.strip():
                        bad.append((rel, key))
        self.assertEqual(bad, [], '词条中文/英文为空: %s' % bad)

    def test_sample_new_keys_present(self):
        for key in ('sf.untagged', 'theme.greet-morning', 'eng.added',
                    'smart.op-eq', 'lazy.loading-all', 'cmd.no-match',
                    'tidy.mode-cats'):
            self.assertIn(key, self.entries, '缺少词条: ' + key)


class I18nJs4BareChineseTests(SimpleTestCase):
    """除允许清单外,不再残留裸写的中文 UI 文案。"""

    def test_no_bare_chinese_outside_allowlist(self):
        leftovers = {}
        for rel in _ALL_FILES:
            if rel in _REGISTRY_FILES:
                continue
            src = strip_js_comments(static_text(rel))
            allow_exact = _ALLOW_EXACT.get(rel, set())
            bad = []
            for line in src.splitlines():
                if not _CJK.search(line):
                    continue
                if 'T(' in line:
                    continue  # 该行中文属于 T 的中文兜底第三参
                # 配置对象里成对的中文兜底字段(nameZh/descZh/titleZh/hintZh)
                if re.search(r'(nameZh|descZh|titleZh|hintZh)\s*:', line):
                    continue
                for lit in _literals(line):
                    if lit in allow_exact:
                        continue
                    bad.append(lit)
            if bad:
                leftovers[rel] = sorted(set(bad))
        self.assertEqual(leftovers, {}, '存在未 key 化的裸写中文文案: %s' % leftovers)


class I18nJs4RuntimeTests(SimpleTestCase):
    """node 沙箱实跑:无词典回退中文默认并插值;en 下走词典返回英文。"""

    def _helper_body(self):
        src = static_text('js/nav-cmd.js')
        ia = function_body(src, 'i18nApply')
        t = function_body(src, 'T')
        self.assertTrue(ia and t, '未能从 JS 中抽取 helper 函数体')
        return ('function i18nApply(tpl, vars) ' + ia + '\n'
                'function T(key, vars, zh) ' + t)

    def test_runtime_falls_back_to_zh_default_without_dict(self):
        node = shutil.which('node')
        if not node:
            self.skipTest('node 不可用,跳过运行时校验')
        sandbox = (
            "var document = { cookie: '', addEventListener: function () {}, "
            "readyState: 'complete', documentElement: { getAttribute: function () { return '' } }, "
            "body: null, getElementById: function () { return null } };\n"
            "var window = {};\n"
        )
        body = self._helper_body()
        self.assertTrue(body, '未能从 JS 中抽取 T helper')
        probe = (
            "console.log(JSON.stringify({\n"
            "  plain: T('demo.plain', null, '未收录的默认文案'),\n"
            "  vars: T('demo.vars', { n: 3 }, '共 {n} 条'),\n"
            "  nav: typeof NavI18n === 'undefined'\n"
            "}));"
        )
        with tempfile.TemporaryDirectory() as tmp:
            script = tmp + '/js4_zh.js'
            with open(script, 'w', encoding='utf-8') as fh:
                fh.write(sandbox + body + '\n' + probe)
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
        )
        js = _I18N_JS.replace('window.NavI18n =', 'globalThis.NavI18n =')
        body = self._helper_body()
        expose = 'window.NavI18n = NavI18n;\n'
        probe = (
            "console.log(JSON.stringify({\n"
            "  ok: T('cmd.no-match', null, '没有匹配的命令或站点'),\n"
            "  sel: T('sf.selected-n', { n: 2 }, '已选 {n} 个'),\n"
            "  fallback: T('demo.miss', null, '中文兜底')\n"
            "}));"
        )
        with tempfile.TemporaryDirectory() as tmp:
            script = tmp + '/js4_en.js'
            with open(script, 'w', encoding='utf-8') as fh:
                fh.write(sandbox + js + '\n' + expose + body + '\n' + probe)
            out = subprocess.run([node, script], capture_output=True, text=True, timeout=30)
        self.assertEqual(out.returncode, 0, '词典运行时报错: ' + out.stderr)
        info = json.loads(out.stdout.strip().splitlines()[-1])
        self.assertEqual(info['ok'], 'No matching commands or sites')
        self.assertNotIn('{n}', info['sel'])
        self.assertEqual(info['fallback'], '中文兜底')
