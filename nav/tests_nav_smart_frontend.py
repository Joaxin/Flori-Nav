"""智能集合 / 规则视图前端契约测试（2026-12-31）。

覆盖 ``nav-smart.js``：主人态 chip 列表、点击按集合过滤主列表、新建/编辑/删除弹窗、
规则条件行与命中预览；访客态隐藏入口且不发请求。另核模板结构与路由常量、
卡片 ``<a class="site-card">`` 内无嵌套交互元素，以及 ``.nav-search__help`` 死规则清理。

纯静态源码断言：后端接口落地前不依赖数据库与真实请求。
"""

import shutil
import subprocess

from django.test import SimpleTestCase

from .tests_nav_common import (
    function_body,
    nav_text,
    static_text,
    strip_js_comments,
    strip_css_comments,
    strip_django_comments,
)

# 规则字段 / 操作符白名单，与后端 nav/smart_rules.py 对齐
RULE_FIELDS = ('name', 'url', 'category', 'subcat', 'description', 'tag',
               'clicks', 'check_failed', 'archived', 'created_days')
RULE_OPS = ('eq', 'ne', 'contains', 'not_contains', 'in', 'gte', 'lte', 'exists')

# 模板中主人态专属的智能集合 DOM 节点
SMART_OWNER_IDS = (
    'navSmartBar', 'navSmartChips', 'navSmartNewBtn', 'navSmartFilterBar',
    'navSmartClearBtn', 'navSmartModal', 'smModalTitle', 'smName', 'smIcon',
    'smMatch', 'smConditions', 'smAddCond', 'smPreviewCount', 'smError',
    'smDeleteBtn', 'smSaveBtn',
)


def _nearest_gate(text, marker):
    """返回 marker 之前最近的 Django 分支标记（``{% if not nav_guest_mode %}`` 或 ``{% endif %}``）。"""
    at = text.find(marker)
    if at < 0:
        return None
    if_pos = text.rfind('{% if not nav_guest_mode %}', 0, at)
    end_pos = text.rfind('{% endif %}', 0, at)
    return 'if' if if_pos > end_pos else 'endif'


class NavSmartScriptContractTests(SimpleTestCase):
    """nav-smart.js 自身的访客分支、路由、规则白名单与对外接口。"""

    def setUp(self):
        self.js = strip_js_comments(static_text('js/nav-smart.js'))

    def test_guest_hidden_and_makes_no_request(self):
        self.assertIn('IS_GUEST = !!window.NAV_GUEST_MODE', self.js)
        # init：访客态把入口条隐藏并直接返回，不绑定事件、不拉集合列表
        self.assertIn("$bar.classList.add('d-none')", self.js)
        # refresh / 预览两处写读接口都在访客态早退
        self.assertIn('if (IS_GUEST) return Promise.resolve();', self.js)
        self.assertIn('if (IS_GUEST) return;', self.js)

    def test_route_constants_and_methods(self):
        self.assertIn('/api/nav/smart-collections/', self.js)
        self.assertIn('/api/nav/smart-collections/preview/', self.js)
        self.assertIn("'sites/'", self.js)
        self.assertIn("api('GET', sitesUrl(coll.id))", self.js)
        self.assertIn("api('POST', baseUrl, payload)", self.js)
        self.assertIn("api('PATCH', detailUrl(savedId), payload)", self.js)
        self.assertIn("api('DELETE', detailUrl(delId))", self.js)

    def test_rule_whitelist_matches_backend(self):
        for field in RULE_FIELDS:
            self.assertIn("'" + field + "'", self.js)
        for op in RULE_OPS:
            self.assertIn("'" + op + "'", self.js)

    def test_public_api_surface(self):
        self.assertIn('window.NavSmart = {', self.js)
        self.assertIn('activeKeys: function', self.js)
        self.assertIn('clearFilter: clearFilter', self.js)
        self.assertIn('refresh: refresh', self.js)

    def test_active_keys_match_by_id_or_url(self):
        # 交集匹配同时认 data-id 与 data-url，与过滤管道对接
        self.assertIn('keys.has(k.url)', self.js)
        self.assertIn('keys.has(k.id)', self.js)


class NavSmartSaveRefreshContractTests(SimpleTestCase):
    """编辑保存 / 删除激活集合后的过滤态自刷新契约（2027-01-01 收口）。

    - 保存成功：当前激活的正是被编辑集合时，重新 GET 该集合 sites/ 重建 activeKeys，
      提示条名称 / 数量与 chip 计数同步，无需再次点击；其它集合 chip 数量随列表刷新。
    - 删除成功：删除的是当前激活集合时先清除过滤态恢复全部站点，再刷新 chip 列表。
    """

    def setUp(self):
        self.js = strip_js_comments(static_text('js/nav-smart.js'))
        self.save_body = function_body(self.js, 'saveCollection')
        self.del_body = function_body(self.js, 'deleteCollection')

    def test_save_reloads_active_collection_sites(self):
        # 保留被编辑集合 id；命中激活集合时重拉 sites/ 重建 keys，不再复用旧匹配结果
        self.assertIn('var savedId = editingId', self.save_body)
        self.assertIn('String(active.id) !== String(savedId)', self.save_body)
        self.assertIn('sitesUrl(savedId)', self.save_body)
        self.assertIn('applyActiveFromData', self.save_body)

    def test_save_refreshes_list_for_other_chips(self):
        # 保存后先重新 GET 集合列表，其它集合 chip 数量一并更新
        self.assertIn('refresh()', self.save_body)
        self.assertIn("api('GET', baseUrl)", self.js)

    def test_crumb_name_and_count_sync_with_active(self):
        # 提示条名称取 active.name、数量取 keys.size；chip 数量取列表 match_count
        self.assertIn('active.name', self.js)
        self.assertIn('active.keys.size', self.js)
        self.assertIn('match_count', self.js)

    def test_delete_active_collection_clears_filter(self):
        self.assertIn('var delId = editingId', self.del_body)
        self.assertIn('String(active.id) === String(delId)', self.del_body)
        self.assertIn('clearFilter()', self.del_body)
        self.assertIn('refresh()', self.del_body)

    def test_apply_active_re_runs_pipeline_and_toggles_chip(self):
        body = function_body(self.js, 'applyActiveFromData')
        self.assertIn('applyVisibility()', body)
        self.assertIn('navApplyFilter', body)
        self.assertIn("classList.toggle('on'", body)

    def test_js_passes_node_syntax_check(self):
        node = shutil.which('node')
        if not node:
            self.skipTest('node 不可用，跳过语法检查')
        from django.contrib.staticfiles import finders
        path = finders.find('js/nav-smart.js')
        self.assertTrue(path, '未找到 js/nav-smart.js')
        out = subprocess.run([node, '--check', path], capture_output=True,
                             text=True, timeout=30)
        self.assertEqual(out.returncode, 0, 'nav-smart.js 语法错误: ' + out.stderr)


class NavSmartTemplateStructureTests(SimpleTestCase):
    """模板里智能集合入口、弹窗、配置岛与版本化脚本接入。"""

    def setUp(self):
        self.tpl = strip_django_comments(nav_text('templates/nav/nav_sites.html'))

    def test_owner_dom_nodes_present(self):
        for node_id in SMART_OWNER_IDS:
            self.assertIn('id="' + node_id + '"', self.tpl)

    def test_owner_nodes_gated_behind_guest_flag(self):
        for node_id in ('navSmartBar', 'navSmartFilterBar', 'navSmartModal'):
            self.assertEqual(_nearest_gate(self.tpl, 'id="' + node_id + '"'), 'if',
                             node_id + ' 应包在 {% if not nav_guest_mode %} 内')

    def test_config_isolate_and_versioned_script(self):
        self.assertIn('id="navSmartUrls"', self.tpl)
        self.assertIn("{% url 'api_nav_collections' %}", self.tpl)
        self.assertIn("{% url 'api_nav_collection_preview' %}", self.tpl)
        self.assertIn('js/nav-smart.js', self.tpl)
        self.assertIn('?v={{ static_version }}', self.tpl)


class NavCardNoNestedInteractiveTests(SimpleTestCase):
    """收尾：``<a class="site-card">`` 内不再嵌 button / role=button / tabindex 元素。"""

    def test_link_inner_has_no_button_or_role_button(self):
        tpl = nav_text('templates/nav/components/_nav_site_card.html')
        open_at = tpl.find('<a class="site-card"')
        self.assertGreater(open_at, -1)
        close_at = tpl.find('</a>', open_at)
        self.assertGreater(close_at, open_at)
        inner = tpl[open_at:close_at]
        for bad in ('<button', 'role="button"', "role='button'", 'tabindex'):
            self.assertNotIn(bad, inner)

    def test_card_render_keeps_tags_row_as_sibling(self):
        js = strip_js_comments(static_text('js/nav-card-render.js'))
        # 标签行重建后插在 <a> 之后（兄弟节点），不注入 <a> 内部
        self.assertIn('link.nextSibling', js)
        self.assertIn("box.insertBefore(row, link.nextSibling)", js)


class NavSearchHelpDeadRuleCleanupTests(SimpleTestCase):
    """收尾：``.nav-search__help`` 已无发射点，CSS 死规则与引用一并清理。"""

    def test_css_has_no_help_rule(self):
        css = strip_css_comments(static_text('css/nav-sites.css'))
        self.assertNotIn('nav-search__help', css)

    def test_no_template_or_js_reference(self):
        tpl = strip_django_comments(nav_text('templates/nav/nav_sites.html'))
        self.assertNotIn('nav-search__help', tpl)
        for js_name in ('js/nav-search.js', 'js/stars-filter.js', 'js/nav-card-render.js'):
            self.assertNotIn('nav-search__help', static_text(js_name))
