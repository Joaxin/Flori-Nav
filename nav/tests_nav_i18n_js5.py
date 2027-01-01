# -*- coding: utf-8 -*-
"""第五批 JS 动态文案 key 化回归(2027-01-01)。

访客端与相关小脚本,归属 13 个 JS:
- ``nav-guest-local.js``(本机书签/工具:导入导出/新增编辑/批量/快照/登录/设置)
- ``nav-guest-care.js``(保养/体检篮/URL 卫生/链接检测)
- ``nav-guest-batch.js``(多选批量操作)
- ``nav-guest-login.js``(写令牌登录)
- ``nav-guest-settings.js``(本机排序/分组偏好)
- ``nav-guest-snapshot.js``(快照站点本机覆盖/分组改名/隐藏)
- ``nav-guest-ai.js``(AI 找站/分类/聊天/余额;主体已 key 化)
- ``nav-guest-manage.js``(本机新增/编辑/统计/工具编辑;主体已 key 化)
- ``nav-card-render.js``(卡片标题/子页备用/标签筛选/操作按钮)
- ``nav-cascade.js`` / ``nav-tags.js`` / ``nav-tip.js`` / ``nav-ux.js``(级联/标签/提示/顶部)

契约:
- 本地 helper ``T(key, vars, zh)``:词典可用且 key 命中时走 ``NavI18n.tKw``;
  中文页 / 无词典 / key 未收录时回退本地中文默认,占位符 ``{name}`` 本地插值。
- ``T('...')`` 与 ``titleKey/hintKey`` 引用的 key 都必须收录进 ``KEYS`` 词条表。
- 除允许清单(注释 / AI 提示词模板 / TAG_SEED·MEME_NAMES / 内部 reason 码 /
  兜底数据契约名 / 体检记录 note / 数据数组里传给 helper 的中文默认)外,
  不再残留裸写的用户可见中文 UI 文案。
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

_MIGRATED = (
    'js/nav-guest-local.js',
    'js/nav-guest-care.js',
    'js/nav-guest-batch.js',
    'js/nav-guest-login.js',
    'js/nav-guest-settings.js',
    'js/nav-guest-snapshot.js',
    'js/nav-guest-ai.js',
    'js/nav-guest-manage.js',
    'js/nav-card-render.js',
    'js/nav-cascade.js',
    'js/nav-tags.js',
    'js/nav-tip.js',
    'js/nav-ux.js',
)

# 内含本地 T helper 的文件;``nav-cascade.js`` / ``nav-tip.js`` 无可见文案,不含 helper。
_FILES_WITH_HELPER = tuple(
    rel for rel in _MIGRATED
    if rel not in ('js/nav-cascade.js', 'js/nav-tip.js')
)

_T_KEY_RE = re.compile(r"\bT\(\s*'([a-z0-9._-]+)'")
_META_KEY_RE = re.compile(r"(?:titleKey|hintKey)\s*:\s*'([a-z0-9._-]+)'")

_CJK = re.compile(r'[一-鿿]')

# 允许保留、不走 helper 的中文(逐条对应排除项,详见模块 docstring)。
_ALLOW_EXACT = {
    'js/nav-guest-local.js': {
        '我的导入', '我的工具', '未命名工具', '书签栏', '覆盖', '合并',
        '已存在,跳过', '本机存储空间不足', '网址无效', '网址已存在',
        '站点不在本机书签里', '超时', '非图片', '超过 100KB', '读取失败',
        'CORS 受限', '网络错误:', 'data 链接跳过', '已缓存', '已达上限,剩余未处理',
        '失败', '非 http/https', '已达上限,剩余 ', ' 条未处理',
    },
    'js/nav-guest-care.js': {
        '可连', '连不上', '未写入', '保存失败',
    },
    'js/nav-guest-batch.js': {
        '已批量删除', '已批量取消星标', '已批量唤醒', '已批量归档', '已批量星标',
    },
    'js/nav-guest-manage.js': {
        'CORS 受限', 'data 链接跳过', '可连', '已缓存', '连不上', '非 http/https',
    },
    'js/nav-guest-settings.js': {'未分类'},
    'js/nav-cascade.js': {'R-23 分类级联补全与清下级'},
    'js/nav-tags.js': {'R-23 标签词表与稳定配色'},
}

# AI 提示词 / 种子名 / 拼给模型的清单文本:按子串放行,不进界面。
_ALLOW_SUBSTR = {
    'js/nav-guest-ai.js': (
        '免费', '开源', '需代理', '免登录', '需订阅', 'token给妈妈保管',
        '假如给我三天多模态', '先养着吧', '厉害了我的鲸', '压力一只大肥鱼',
        '可爱', '吃白饭的大肥鱼', '吃饱饱摸肚子', '哦鲸鲸', '哪来的电脑病毒',
        '大师这个区是什么意思', '大烧货', '大的药来了', '大的要来啦',
        '完蛋了把黄油删了', '就一碗', '就骚了怎么滴吧', '我不更新你们用什么',
        '死掉了', '深度睡眠', '电死你', '要不直接骂他', '誓死践行开源精神',
        '除了调情没啥用', '鱼片有资源吗', '黎曼猜想没证明喵',
        '你是主人浏览器里的Q版蓝发小女仆', '说话要自然随意', '不要解释你自己',
        '你是导航站的选站编辑', '你是导航站的分类编辑', '你是网址导航站的书签归类助手',
        '上一次回复无法解析', '现有大类:', '现有标签词表', '约束:', '站点: 名称',
        'children/alternates', '站点通用名', '可用的大类', '各大类下已有小分类',
        '标签词表', '待分类站点', 'tags 可以为空数组', '必须覆盖全部',
        '本机已有同域名站点', '我的导入', '子页面', '不要解释',
        '现有大类', '补充要求',
        '现分类', '现标签', '简介', '序号', '标签1', '标签2', '推荐条数',
        '场景与要求', '导航大类', '小分类', '输出 JSON', 'alternates',
        '小鲸鱼', '碎碎念', '国内', '国外', '中文一句话简介', '改动原因',
        '按分类补齐常用站点', '可以少于这个数', '未分类', '未指定', '暂无',
        '不要输出 children', '主站网址', '优先在 alternates', '确定存在',
        '子页/备用', '字段与类型', '并给对应条目', '该分类下已有的',
        '适合的小分类名', '请只输出一个 JSON', '名字是', '自定义', '不要遗漏',
    ),
    'js/nav-guest-care.js': (
        '请为下列每个站点', '请检查并规范化下列网址', '请为下列站点补全分类',
        '下面是我本机收藏', '可用标签词表', '可用分类词表', '未勾选站点',
        '选中站点清单', '输出结构',
    ),
}

# 纯时段 / 单字兜底,只出现在拼给模型的上下文里。
_AI_EXACT = {
    '上午', '下午', '中午', '晚上', '深夜', '清晨', '星期', '年', '月',
    '日 ', '日一二三四五六', '无', '名称', '大类', '小分类:', '现在是', '」 网址 ',
}


def _strip_comments(src):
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


def _quoted_chinese(line):
    for m in re.finditer(r"(['\"])(.*?)\1", line, flags=re.S):
        if _CJK.search(m.group(2)):
            yield m.group(2)


class I18nJs5HelperTests(SimpleTestCase):
    """本地 T helper 形态在位;无文案文件不含 helper。"""

    def test_t_helper_present(self):
        for rel in _FILES_WITH_HELPER:
            src = static_text(rel)
            self.assertIn('function T(key, vars, zh)', src, rel + ' 缺少本地 T helper')
            self.assertIn('function i18nApply(tpl, vars)', src, rel + ' 缺少 i18nApply 插值')
            self.assertIn('keyToZh', src, rel + ' helper 未走 key 索引')
            self.assertIn('tKw', src, rel + ' helper 未走 tKw 翻译')

    def test_no_old_inline_helper_left(self):
        for rel in _MIGRATED:
            src = static_text(rel)
            self.assertNotIn('function T(zh, en)', src, rel + ' 仍为旧双内联 T(zh, en)')
            self.assertNotIn('function t(zh, en)', src, rel + ' 仍为旧双内联 t(zh, en)')


class I18nJs5KeyCoverageTests(SimpleTestCase):
    """引用的 key 全部收录进 KEYS,中文/英文默认非空。"""

    def setUp(self):
        self.entries = dict((k, (z, e)) for k, z, e in _key_entries(_I18N_JS))

    def _keys(self, src):
        return set(_T_KEY_RE.findall(src)) | set(_META_KEY_RE.findall(src))

    def test_every_referenced_key_exists(self):
        missing = []
        for rel in _MIGRATED:
            src = static_text(rel)
            for key in self._keys(src):
                if key not in self.entries:
                    missing.append((rel, key))
        self.assertEqual(missing, [], 'JS 引用了未收录的 i18n key: %s' % missing)

    def test_referenced_keys_have_zh_and_en(self):
        bad = []
        for rel in _MIGRATED:
            src = static_text(rel)
            for key in self._keys(src):
                if key in self.entries:
                    zh, en = self.entries[key]
                    if not zh.strip() or not en.strip():
                        bad.append((rel, key))
        self.assertEqual(bad, [], '词条中文/英文为空: %s' % bad)

    def test_sample_new_keys_present(self):
        for key in (
            'gl.imported_n', 'gl.export_json', 'gl.empty_import',
            'gc.hygine_body', 'gc.g_dead', 'gss.cover_total', 'gss.hide_title',
            'gl.clear_import',
            'gst.empty', 'gt.tags-datalist-aria', 'cr.unpin',
        ):
            self.assertIn(key, self.entries, '缺少词条: ' + key)
            zh, en = self.entries[key]
            self.assertTrue(zh.strip() and en.strip(), key + ' 词条为空')


class I18nJs5BareChineseTests(SimpleTestCase):
    """除允许清单外,不再残留裸写的中文 UI 文案。"""

    def test_no_bare_chinese_outside_allowlist(self):
        leftovers = {}
        for rel in _MIGRATED:
            src = _strip_comments(static_text(rel))
            allow_exact = set(_ALLOW_EXACT.get(rel, set()))
            if rel == 'js/nav-guest-ai.js':
                allow_exact |= _AI_EXACT
                allow_exact.add('⏹ 检测到限流/冷却，已停止后续测试：{msg}（已测 {tested}/{total}，可用 {ok}）')
            allow_sub = _ALLOW_SUBSTR.get(rel, ())
            bad = []
            for line in src.splitlines():
                if not _CJK.search(line):
                    continue
                # 整行属于 helper 调用:第三参中文默认 / GROUP_META 回退字段
                if 'T(' in line or 'titleZh' in line or 'hintZh' in line:
                    continue
                for lit in _quoted_chinese(line):
                    if lit in allow_exact:
                        continue
                    if any(sub in lit for sub in allow_sub):
                        continue
                    bad.append(lit)
            if bad:
                leftovers[rel] = sorted(set(bad))
        self.assertEqual(leftovers, {}, '存在未 key 化的裸写中文文案: %s' % leftovers)


class I18nJs5RuntimeTests(SimpleTestCase):
    """node 沙箱:en 走词典 / 占位符插值 / 未收录 key 中文回退。"""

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

    def test_runtime_new_keys_resolve_english(self):
        node = self._node()
        if not node:
            self.skipTest('node 不可用,跳过运行时校验')
        js = _I18N_JS.replace('window.NavI18n =', 'globalThis.NavI18n =')
        probe = (
            "console.log(JSON.stringify({\n"
            "  imported: NavI18n.tKw('gl.imported_n', { n: 12 }),\n"
            "  export: NavI18n.tKw('gl.export_json', { sites: 9, tools: 3 }),\n"
            "  hygiene: NavI18n.tKw('gc.hygine_body', { n: 5 }),\n"
            "  cover: NavI18n.tKw('gss.cover_total', { total: 4 }),\n"
            "  tag: NavI18n.tKw('gt.tags-datalist-aria'),\n"
            "  hide: NavI18n.tKw('gss.hide_title')\n"
            "}));"
        )
        with tempfile.TemporaryDirectory() as tmp:
            script = tmp + '/js5_en.js'
            with open(script, 'w', encoding='utf-8') as fh:
                fh.write(self._sandbox(en=True) + js + '\n' + probe)
            out = subprocess.run([node, script], capture_output=True, text=True, timeout=30)
        self.assertEqual(out.returncode, 0, 'nav-i18n.js 运行时报错: ' + out.stderr)
        info = json.loads(out.stdout.strip().splitlines()[-1])
        self.assertNotIn('{n}', info['imported'])
        self.assertNotIn('{sites}', info['export'])
        self.assertNotIn('{tools}', info['export'])
        self.assertNotIn('{n}', info['hygiene'])
        self.assertNotIn('{total}', info['cover'])
        self.assertTrue(info['tag'].strip())
        self.assertTrue(info['hide'].strip())

    def test_runtime_t_helper_falls_back_to_zh_without_dict(self):
        node = self._node()
        if not node:
            self.skipTest('node 不可用,跳过运行时校验')
        src = static_text('js/nav-guest-local.js')
        m1 = re.search(r'function i18nApply\(tpl, vars\)\s*\{.*?\n    \}', src, re.S)
        m2 = re.search(r'function T\(key, vars, zh\)\s*\{.*?\n    \}', src, re.S)
        self.assertTrue(m1 and m2, '未能从 local.js 抽取 T/i18nApply helper')
        probe = (
            "console.log(JSON.stringify({\n"
            "  miss: T('demo.miss', { n: 1 }, '未收录回退 {n} 项'),\n"
            "  nav: typeof NavI18n === 'undefined'\n"
            "}));"
        )
        with tempfile.TemporaryDirectory() as tmp:
            script = tmp + '/js5_zh.js'
            with open(script, 'w', encoding='utf-8') as fh:
                fh.write(self._sandbox() + m1.group(0) + '\n' + m2.group(0) + '\n' + probe)
            out = subprocess.run([node, script], capture_output=True, text=True, timeout=30)
        self.assertEqual(out.returncode, 0, 'helper 运行时报错: ' + out.stderr)
        info = json.loads(out.stdout.strip().splitlines()[-1])
        self.assertEqual(info['miss'], '未收录回退 1 项')
        self.assertTrue(info['nav'], '无词典场景下不应存在 NavI18n')
