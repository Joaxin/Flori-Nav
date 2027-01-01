# -*- coding: utf-8 -*-
"""i18n key 化改造回归(2027-01-01)。

契约:
- ``nav-i18n.js`` 里 ``KEYS = { '语义域.词条': ['中文默认', 'English'] }`` 是唯一词条来源,
  运行时派生兼容 ``DICT``(zh → en) 与 key 索引;新代码用 key,旧中文整句回退仍可用。
- 服务端 ``nav_i18n`` 过滤器/标签解析同一份 JS 词典,zh/en 输出正确;
  中文页面不加载 nav-i18n.js,英文页面条件加载。
"""

import re
import shutil
import subprocess
import tempfile

from django.test import SimpleTestCase, TestCase
from django.urls import reverse

from .tests_nav_common import NAV_DIR, static_text
from .tests_nav_i18n_cleanup import _key_entries
from nav.templatetags.nav_i18n import load_key_entries, resolve, tr as tr_filter


_I18N_JS = static_text('js/nav-i18n.js')
_PARTIALS = NAV_DIR / 'templates' / 'nav' / 'partials'


class I18nKeyContractTests(SimpleTestCase):
    """词条表结构与服务端解析契约。"""

    def setUp(self):
        self.entries = _key_entries(_I18N_JS)

    def test_entries_present_and_nonempty(self):
        self.assertGreater(len(self.entries), 500, '词条表数量异常')
        for key, zh, en in self.entries:
            self.assertTrue(zh.strip(), '中文默认为空: ' + key)
            self.assertTrue(en.strip(), '英文译文为空: ' + key)

    def test_keys_and_zh_unique(self):
        keys = [k for k, _, _ in self.entries]
        zhs = [z for _, z, _ in self.entries]
        self.assertEqual(len(keys), len(set(keys)), '存在重复 i18n key')
        self.assertEqual(len(zhs), len(set(zhs)), '存在重复中文词条')

    def test_server_table_matches_js_parser(self):
        entries = load_key_entries()
        self.assertEqual(len(entries), len(self.entries), 'Python 解析词条数与 JS 不一致')

    def test_server_resolve_by_key_and_by_zh(self):
        # key 两路:en 取英文,zh 取中文默认
        self.assertEqual(resolve('quick.appearance', 'en'), 'Appearance')
        self.assertEqual(resolve('quick.appearance', 'zh'), '外观')
        # 旧中文整句回退:不认识 key 时按中文查
        self.assertEqual(resolve('外观', 'en'), 'Appearance')
        self.assertEqual(resolve('外观', 'zh'), '外观')
        # 未收录词条原样返回,不抛异常
        self.assertEqual(resolve('不存在词条', 'en'), '不存在词条')
        self.assertEqual(resolve('不存在词条', 'zh'), '不存在词条')

    def test_filter_outputs_by_lang(self):
        self.assertEqual(tr_filter('quick.auto', 'en'), 'Auto')
        self.assertEqual(tr_filter('quick.auto', 'zh'), '自动')
        self.assertEqual(tr_filter('保存', 'en'), 'Save')

    def test_data_i18n_paths_exist_in_js(self):
        # data-i18n / data-i18n-attr 按 key 查找的运行路径必须存在
        for marker in ('lookupKey', 'data-i18n', 'data-i18n-attr',
                       'translateKeyed', 'KEY_TO_EN', 'KEY_TO_ZH'):
            self.assertIn(marker, _I18N_JS, 'JS 缺少 key 查找路径: ' + marker)

    def test_runtime_dict_covers_all_keys(self):
        """node 沙箱里实跑 JS:KEYS 与派生 DICT 条目数一致,t(key)/t(中文)/tKw 都能翻。"""
        node = shutil.which('node')
        if not node:
            self.skipTest('node 不可用,跳过运行时一致性校验')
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
            "  keys: Object.keys(NavI18n.keys).length,\n"
            "  dict: Object.keys(NavI18n.dict).length,\n"
            "  tKey: NavI18n.t('quick.appearance'),\n"
            "  tZh: NavI18n.t('保存'),\n"
            "  tKw: NavI18n.tKw('quick.auto')\n"
            "}));"
        )
        with tempfile.TemporaryDirectory() as tmp:
            script = tmp + '/i18n_runtime.js'
            with open(script, 'w', encoding='utf-8') as fh:
                fh.write(sandbox + js + probe)
            out = subprocess.run([node, script], capture_output=True, text=True, timeout=30)
        self.assertEqual(out.returncode, 0, 'nav-i18n.js 运行时报错: ' + out.stderr)
        import json
        info = json.loads(out.stdout.strip().splitlines()[-1])
        self.assertEqual(info['keys'], info['dict'], 'KEYS 与派生 DICT 条目数不一致')
        self.assertEqual(info['tKey'], 'Appearance')
        self.assertEqual(info['tZh'], 'Save')
        self.assertEqual(info['tKw'], 'Auto')


class I18nPageLoadTests(TestCase):
    """页面加载契约:中文不下发词典,英文条件加载;中文默认体验不变。"""

    def _page(self, lang=None):
        url = reverse('nav_sites')
        if lang:
            url += '?lang=' + lang
        return self.client.get(url).content.decode('utf-8')

    def test_zh_page_skips_i18n_script(self):
        self.assertNotIn('nav-i18n.js', self._page('zh'))

    def test_en_page_loads_i18n_script(self):
        self.assertIn('nav-i18n.js', self._page('en'))

    def test_en_page_server_renders_migrated_keys(self):
        html = self._page('en')
        self.assertIn('Appearance', html)
        self.assertIn('Back to top', html)
        self.assertIn('Choose a bookmark file (.html)', html)

    def test_zh_page_keeps_chinese_defaults(self):
        html = self._page('zh')
        self.assertIn('外观', html)
        self.assertIn('回到顶部', html)
        self.assertIn('选择书签文件（.html）', html)
        self.assertIn('搜索框右侧天气', html)
        self.assertIn('导入浏览器书签', html)


class I18nMigratedTemplateWiringTests(SimpleTestCase):
    """已迁移模板:元素带 key 挂载点(data-i18n / data-i18n-attr / tr 标签)。

    中文默认值来自 KEYS 表,服务端 zh 渲染结果由 I18nPageLoadTests 校验;
    本类只盯模板接线是否落到对应 key 上。
    """

    def test_base_back_top_migrated(self):
        base = (NAV_DIR / 'templates' / 'nav' / 'base.html').read_text(encoding='utf-8')
        self.assertIn('common.back_to_top', base)
        self.assertIn("{% load nav_i18n %}", base)

    def test_quick_settings_migrated(self):
        qs = (_PARTIALS / 'quick_settings.html').read_text(encoding='utf-8')
        for key in ('quick.appearance', 'quick.theme_mode', 'quick.auto', 'quick.light',
                    'quick.dark', 'quick.skin', 'quick.layout', 'quick.layout_card',
                    'quick.visibility', 'quick.mode_browse', 'quick.show_toc',
                    'quick.all_settings', 'tip.all_settings_hint', 'tip.show_toc_hint'):
            self.assertIn(key, qs, 'quick_settings 缺少 key: ' + key)
        self.assertIn('data-i18n', qs)
        self.assertIn('data-i18n-attr', qs)

    def test_modal_bookmark_migrated(self):
        bm = (_PARTIALS / 'modal_bookmark.html').read_text(encoding='utf-8')
        for key in ('bm.pick_file', 'bm.folder_note', 'bm.mode', 'bm.merge', 'bm.replace',
                    'bm.merge_one', 'bm.separate', 'bm.merge_note', 'bm.fetch_meta',
                    'common.cancel', 'bm.import', 'bm.title_note',
                    'menu.import-browser-bookmar', 'card.close', 'bm.replace_warn'):
            self.assertIn(key, bm, 'modal_bookmark 缺少 key: ' + key)

    def test_toc_gear_migrated(self):
        tg = (_PARTIALS / 'toc_gear.html').read_text(encoding='utf-8')
        for key in ('toc.mode', 'toc.docked-sidebar', 'toc.drawer', 'toc.expand-all',
                    'toc.collapse-all', 'toc.show-subcategories', 'toc.show-third-level',
                    'toc.auto_cold', 'toc.accordion', 'toc.more-sidebar-settings',
                    'tip.toc_dock_hint', 'tip.toc_drawer_hint', 'menu.expand-all',
                    'menu.collapse-all'):
            self.assertIn(key, tg, 'toc_gear 缺少 key: ' + key)
        self.assertIn('data-i18n', tg)
        self.assertIn('data-i18n-attr', tg)

    def test_modal_link_check_migrated(self):
        lc = (_PARTIALS / 'modal_link_check.html').read_text(encoding='utf-8')
        for key in ('menu.link-check', 'menu.ai-prompt', 'menu.check-all', 'menu.recheck-selected',
                    'menu.include-dormant', 'menu.select-all-shown', 'menu.parse-preview',
                    'menu.apply-selected-items', 'card.close', 'menu.category_filter'):
            self.assertIn(key, lc, 'modal_link_check 缺少 key: ' + key)
        self.assertIn('data-i18n', lc)
        self.assertIn('data-i18n-attr', lc)

    def test_base_brand_title_wired(self):
        base = (NAV_DIR / 'templates' / 'nav' / 'base.html').read_text(encoding='utf-8')
        self.assertIn('返回{{ nav_brand_name }}首页', base)
        self.assertIn("nav_lang == 'en'", base)


class I18nTemplateKeyCoverageTests(SimpleTestCase):
    """本轮收尾:三个归属模板引用的每个 key 都必须在 KEYS 词典里收录。"""

    _FILES = ('nav_sites.html', 'partials/quick_settings.html', 'partials/modal_bookmark.html',
              'partials/toc_gear.html', 'partials/modal_link_check.html', 'base.html')

    def _referenced_keys(self):
        base = NAV_DIR / 'templates' / 'nav'
        keys = set()
        for name in self._FILES:
            text = (base / name).read_text(encoding='utf-8')
            for m in re.finditer(r"tr '([^']+)'", text):
                keys.add(m.group(1))
            for m in re.finditer(r'data-i18n="([^"]+)"', text):
                keys.add(m.group(1))
            for m in re.finditer(r'data-i18n-attr="([^"]+)"', text):
                for part in m.group(1).split(','):
                    seg = part.split(':')
                    if len(seg) == 2:
                        keys.add(seg[1].strip())
        return keys

    def test_every_template_key_exists_in_keys(self):
        entries = load_key_entries()
        missing = sorted(k for k in self._referenced_keys() if k not in entries)
        self.assertEqual(missing, [], '模板引用了未收录的 i18n key: %s' % missing)

    def test_quick_settings_new_keys_wired(self):
        qs = (_PARTIALS / 'quick_settings.html').read_text(encoding='utf-8')
        for key in ('quick.show_weather', 'tip.show_weather_hint',
                    'quick.group_color_mode', 'settings.theme-skins'):
            self.assertIn(key, qs, 'quick_settings 缺少 key: ' + key)

    def test_nav_sites_migrated_keys_wired(self):
        tpl = (NAV_DIR / 'templates' / 'nav' / 'nav_sites.html').read_text(encoding='utf-8')
        for key in ('nav.view_more', 'nav.filter_sort', 'menu.tag-filter', 'menu.select',
                    'tidy.tidy', 'quick.mode_focus', 'nav.toc_dir', 'menu.insights',
                    'card.upload-tool', 'card.check-links', 'nav.cat_manager',
                    'form.choose-icon', 'menu.results', 'menu.broken-only',
                    # WebDAV 备份弹窗
                    'card.webdav-backup', 'card.folder-url', 'card.username', 'card.password',
                    'card.test-connection', 'card.back-up-now', 'card.remote-backups',
                    'card.restore-selected',
                    # 图标选择色块
                    'tip.red', 'tip.orange', 'tip.yellow', 'tip.green', 'tip.cyan',
                    'tip.blue', 'tip.purple', 'tip.pink', 'tip.custom-color',
                    # 目录体检 / 周报弹窗
                    'insights.title', 'insights.subtitle', 'insights.tabs_label',
                    'insights.tab_audit', 'insights.tab_weekly', 'insights.audit_idle',
                    'insights.refresh', 'insights.period_label', 'insights.days_7',
                    'insights.days_30',
                    # 书签问答弹窗
                    'tool.rag-based-on-bookmarks', 'tool.rag_question', 'tool.rag_question_ph',
                    'tool.rag_notes_auth', 'tool.rag_ask',
                    # AI 接口弹窗
                    'menu.ai-api', 'tool.endpoint-base-url', 'ga.api-key-label',
                    'settings.embed-model-label', 'settings.build-embed-index',
                    'tool.recent-ai-calls-debugg', 'ga.scene_ph', 'ga.prompt_ph', 'ga.paste_ph',
                    # 链接测活表单
                    'lt.fill-all-title', 'lt.urls-ph', 'lt.proxy-ph', 'lt.local-recheck-title',
                    # 分类管理说明 / 图标在线 URL
                    'cat.manage-note', 'icon.online-url-ph', 'quick.all_settings'):
            self.assertIn(key, tpl, 'nav_sites 缺少 key: ' + key)
