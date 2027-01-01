"""站点域测试(合并自原 tests_nav_sites / order / subcat3 / duplicates / seed_guard / site_index / link_fix / textfmt)。

覆盖:站点增删改、层级与三级分类、排序、归档恢复、标签与筛选、重复扫描、
内置种子保护、分类索引/三级树纯逻辑、链接修复端点、简介文本清洗。
"""

import re
import pathlib
import json
import os

from django.test import override_settings
from django.utils import timezone
from django.conf import settings
from django.test import TestCase
from django.urls import reverse
from .models import NavSite
from .views_nav_base import _compose_nav_subcat
from .views_nav_sites import _nav_dup_key
from django.test import TestCase, override_settings
from django.apps import apps
from importlib import import_module
from .nav_data import DEFAULT_SITES
from .views_nav_base import _repair_split_builtins, _seed_nav_sites
from types import SimpleNamespace
from django.test import SimpleTestCase
from .views_nav_sites import _build_subcat_tree, _collect_site_index
from pathlib import Path
from unittest import mock
from .textfmt import tidy_description

from .tests_nav_common import (
    nav_sites_source,
    NAV_DIR,
    nav_text,
    read_text,
    static_text,
    cached_owner_page_html,
    cached_guest_page_html,
    strip_js_comments,
    strip_css_comments,
    strip_html_comments,
    strip_django_comments,
    strip_comments,
    function_body,
    slice_between,
    css_rules,
    NavCategory,
    NavSite,
    SimpleUploadedFile,
    TestCase,
    _batch_js,
    _health_js,
    _json,
    _stars_js,
    json,
    mock,
    os,
    re,
    reverse,
)


class NavSiteTests(TestCase):
    """网址导航(通用模块):种子、增删、JSON 导入导出。"""

    def setUp(self):
        from .views import _seed_nav_sites
        _seed_nav_sites()


    def test_site_card_endpoint_returns_single_card_html(self):
        """保存后原地重绘用的单卡接口(2026-12-13)。

        返回的必须是首屏同款 `_nav_site_card.html` 片段:外层 [data-site-item]、
        清洗过的简介、计数,缺一样前端就得回退整页刷新。
        """
        cat_a = NavCategory.objects.create(name='甲类', order=1)
        cat_b = NavCategory.objects.create(name='乙类', order=2)
        site = NavSite.objects.create(name='示例站', url='https://card.example.com/',
                                      category='甲类', subcat='', description='中文,逗号简介')
        resp = self._post_json('api_nav_site_card', {'id': site.id, 'old_category': '乙类'})
        self.assertEqual(200, resp.status_code)
        data = resp.json()
        self.assertEqual('ok', data['status'])
        self.assertIn('data-site-item', data['html'])
        self.assertIn('中文 · 逗号简介', data['html'])
        self.assertEqual('甲类', data['category'])
        # 源/目标两侧计数一起返回,前端直接改标题旁的数字,不必数 DOM
        self.assertEqual(1, data['counts']['甲类'])
        self.assertEqual(0, data['counts']['乙类'])
        # 休眠站与不存在 id 一律 404,不给前端拿空卡
        site.archived_at = timezone.now()
        site.save(update_fields=['archived_at'])
        self.assertEqual(404, self._post_json('api_nav_site_card', {'id': site.id}).status_code)
        self.assertEqual(404, self._post_json('api_nav_site_card', {'id': 999999}).status_code)
        self.assertEqual(400, self._post_json('api_nav_site_card', {'id': 'x'}).status_code)

    def test_backdrop_click_closes_overlay(self):
        """遮罩必须能点掉浮层:否则抽屉留在页面上、透明遮罩吃掉所有点击。"""
        shim = (__import__('pathlib').Path(__file__).resolve().parent
                / 'static' / 'bootstrap-shim.js').read_text(encoding='utf-8')
        self.assertIn("backdropEl.addEventListener('click'", shim)
        self.assertIn("document.querySelector('.offcanvas.showing", shim)

    def test_columns_layout_controls(self):
        """2026-11-23:六档布局回迁,分栏控件与 mag/min/cols 规则回归;
        card/icon/list 三档规则仍在。"""
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        js = static_text('js/nav-sites.js')
        css = static_text('css/nav-sites.css')
        # 分栏从属控件重新渲染
        for back_id in ('setColsCount', 'setCardsCols', 'setColsBlock'):
            self.assertIn('id="%s"' % back_id, html)
        # 六档选择器 / 数据属性 / 从属变量在模板与 CSS 双侧都在
        for restored in ('lyr-mag', 'lyr-min', 'lyr-cols', 'data-cards-cols',
                         '--cols-count', 'cols-even'):
            self.assertIn(restored, css, 'CSS 缺回迁布局规则: ' + restored)
        for restored in ('mag', 'min', 'cols'):
            self.assertIn(restored, html, '模板缺回迁布局标记: ' + restored)
        self.assertIn('data-cards-cols', js, 'JS 缺每栏条目数据属性')
        # 保留档规则仍在:默认卡片 280px 栅格 + 大图标 + 媒体行
        self.assertIn('minmax(280px, 1fr)', css)
        self.assertIn('.nav-hub.lyr-icon .site-card', css)
        self.assertIn('.nav-hub.lyr-list .site-card', css)
        # 白名单恢复六值
        self.assertIn("['card', 'icon', 'list', 'mag', 'min', 'cols']", js)
        self.assertIn('NAV_LAYOUT_SURVIVORS', js)

    def test_settings_view_tab_is_grouped(self):
        """全部设置按 4 个 tab 分段(2026-12-16 增「快捷键」,卡片标题用 nav-set-card-h 不占 nav-set-h 计数):
        外观=语言/配色/主题皮肤/壁纸/动效与桌宠,布局=卡片布局/卡片密度/卡片排序/元素显隐/目录与页面,
        快捷键=可配置列表/固定按键,维护=服务端数据/本机数据/游客页内容/访客准入/图标资产/内置站点 —— 共 16 段。"""
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        for label in ('语言', '配色', '主题皮肤', '壁纸', '动效与桌宠', '卡片布局', '卡片密度', '卡片排序',
                      '元素显隐', '目录与页面',
                      '服务端数据', '本机数据', '游客页内容', '访客准入', '图标资产', '内置站点'):
            self.assertRegex(html, r'class="nav-set-h"[^>]*>' + re.escape(label))
        self.assertEqual(16, html.count('class="nav-set-h"'))
        # 2026-12-18 精简:空「交互」卡删除;页面效果+桌宠合并;显示内容+首页模块合并
        self.assertNotIn('class="nav-set-h">交互', html)
        self.assertNotIn('class="nav-set-h">页面效果', html)
        self.assertNotIn('class="nav-set-h">显示内容', html)
        self.assertNotIn('class="nav-set-h">首页模块', html)
        # 维护 Tab:分类顺序/站点顺序合并为「顺序整理」分段切换,原有控件 id 全部保留
        sort_seg = html.split('id="setTabSort"', 1)[1].split('id="navBasketDrawer"', 1)[0]
        self.assertIn('id="navOrderTabGroup"', sort_seg)
        self.assertIn('id="navOrderCatPane"', sort_seg)
        self.assertIn('id="navOrderSitePane"', sort_seg)
        for cid in ('catOrderList', 'catOrderSave', 'catOrderReset',
                    'siteOrderCatSelect', 'siteOrderGroupSelect', 'siteOrderLeafSelect',
                    'siteOrderList', 'siteOrderSave', 'siteOrderReset'):
            self.assertIn('id="%s"' % cid, sort_seg)
        # 外观 Tab:合并后的「动效与桌宠」带宠物设置快捷入口
        self.assertIn('id="navOpenPetSettings"', html)
        self.assertIn('宠物设置…', html)

    def test_theme_and_layout_presets_have_wireframe_thumbnails(self):
        """2026-12-12:皮肤 / 布局预设不再只有文字,每个按钮都有 CSS 线框缩略图。"""
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        for theme in ('default', 'aurora', 'paper', 'ink', 'study', 'custom'):
            self.assertIn('nav-skin-thumb--%s' % theme, html)
        for preset in ('classic', 'compact', 'portal', 'gallery', 'app-first'):
            self.assertIn('nav-preset-thumb--%s' % preset, html)
        self.assertEqual(6, html.count('class="nav-skin-thumb '))
        self.assertEqual(5, html.count('class="nav-preset-thumb '))
        self.assertEqual(6, html.count('class="nav-skin-label"'))
        self.assertEqual(5, html.count('class="preset-label"'))
        css = static_text('css/nav-sites.css')
        self.assertIn('.nav-skin-thumb {', css)
        self.assertIn('.nav-preset-thumb {', css)

    def test_settings_tabs_use_card_grid(self):
        """设置收为 3 个页签后,每个页签仍走卡片网格;居中双栏,抽屉单列。"""
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        boundaries = [('setTabView', 'setTabContent'),
                      ('setTabContent', 'setTabKeys'), ('setTabKeys', 'setTabSort'), ('setTabSort', None)]
        for start, end in boundaries:
            segment = html.split('id="%s"' % start, 1)[1]
            if end:
                segment = segment.split('id="%s"' % end, 1)[0]
            self.assertIn('nav-set-grid', segment)
            self.assertGreaterEqual(segment.count('nav-set-card'), 2)
        css = static_text('css/nav-sites.css')
        self.assertIn('#navSettingsMenu.nav-set-center .nav-set-grid', css)
        self.assertIn('grid-template-columns: repeat(2, minmax(0, 1fr))', css)
        self.assertIn('#navSettingsMenu:not(.nav-set-center) .nav-set-grid > .nav-set-card', css)

    def test_pinyin_initial_is_server_rendered_with_toggle(self):
        """首字母/全拼随卡片渲染写 data-initial、data-pinyin;前端可开关,2026-12-31 起 ≥2 个字母即参与。"""
        from .pinyin import name_initial, name_pinyin
        self.assertEqual('db', name_initial('豆包'))
        self.assertEqual('abc123', name_initial('abc123'))
        self.assertEqual('doubao', name_pinyin('豆包'))

        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        stars = _stars_js()
        suggest = static_text('js/nav-search.js')
        self.assertIn('id="setPinyinSearch"', html)
        self.assertIn('data-initial="', html)
        self.assertNotIn('pinyin-init.js', html)
        self.assertIn('navPinyinSearch', stars)
        self.assertIn('PINYIN_MIN_LEN = 2', stars)
        self.assertIn('q.length >= PINYIN_MIN_LEN', stars)
        self.assertIn('data-initial', stars)
        self.assertIn("getAttribute('data-pinyin')", suggest)

    def test_drawer_push_is_recomputed(self):
        """常驻↔抽屉切换必须重算推开量,否则抽屉盖住卡片。"""
        js = static_text('js/nav-sites.js')
        self.assertGreaterEqual(js.count('tocSyncPush()'), 4)
        self.assertIn("main.style.marginLeft = '0px';", js)

    def test_toc_drawer_card_look(self):
        """目录抽屉对齐 Nav Hub:卡片化(14px 圆角/阴影)、行圆角、卡片 12px 圆角。
        2026-11-18:卡片内边距 9/11 → 12/14(呼吸感微调,三刀手术之一)。"""
        css = static_text('css/nav-sites.css')
        self.assertIn('border-radius: var(--nav-r-lg); background: var(--bs-body-bg);', css)
        self.assertIn('width: 208px', css)
        self.assertIn('border-radius: var(--nav-r-md); line-height: 1.35;', css)
        self.assertIn('border-radius: var(--nav-r-md); padding: 12px 14px;', css)

    def test_toc_scrollspy_backtop_and_new_dot(self):
        """参考 Nav Hub 的三处体验:目录跟随高亮、回到顶部、新站红点。"""
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        ux = static_text('js/nav-ux.js')
        css = static_text('css/nav-sites.css')
        self.assertIn('id="navBackTop"', html)
        self.assertIn('js/nav-ux.js', html)
        self.assertNotIn('updateSpy', ux)   # 2026-12-19: 滚动高亮只留 stars-filter 一套，nav-ux 不再写 active
        self.assertIn('site-new-dot', ux)
        self.assertIn('font-size: .6rem', css)
        self.assertIn("dot.textContent = 'NEW'", ux)
        self.assertIn('margin-left: 5px', css)
        self.assertIn('#navBackTop.show', css)
        self.assertIn('.nav-toc .toc-scroll a.active', css)

    def test_local_network_recheck_button(self):
        """服务端测活之外,前端要有「本机复测」:no-cors 探测 + 差异标记。"""
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        js = static_text('js/linktest.js')
        css = static_text('css/nav-sites.css')
        self.assertIn('id="ltLocalRun"', html)
        self.assertIn('本机复测', html)
        self.assertIn("mode: 'no-cors'", js)
        self.assertIn('ltLocalProbe', js)
        self.assertIn('site-local-bad', js)
        self.assertIn('.site-card.site-local-bad', css)

    def test_font_scale_control_and_responsive_modals(self):
        """字号档位按钮 + 宽屏自动放大 + 弹窗按 vw 自适应。"""
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        js = static_text('js/nav-sites.js')
        css = static_text('css/nav-sites.css')
        self.assertIn('id="navFontScaleGroup"', html)
        self.assertIn('data-nav-fs="lg"', html)
        self.assertIn('navFontScale', js)
        self.assertIn('--nav-fs', css)
        self.assertIn('calc(.9rem * var(--nav-fs))', css)
        # 弹窗宽度必须跟视口走,不能退回写死的 max-w-lg
        self.assertRegex(_css('css/tailwind.gen.css'), r'width:\s*min\(92vw,?\s*560px\)')
        self.assertRegex(_css('css/tailwind.gen.css'), r'width:\s*min\(94vw,?\s*980px\)')

    def test_toc_drawer_settings_menu_is_not_clipped(self):
        """抽屉模式:目录容器放开 overflow,设置菜单右对齐,否则菜单被 280px 边框裁掉。"""
        css = static_text('css/nav-sites.css')
        drawer_block = css.split('.nav-hub.toc-drawer .nav-toc {', 1)[1][:1600]
        self.assertIn('overflow: visible', drawer_block)
        self.assertIn('.nav-hub.toc-drawer .nav-toc .dropdown-menu', css)
        self.assertIn('right: 0', css)

    def test_toc_drawer_opaque_and_rail_only_in_drawer(self):
        """抽屉遮挡修复(2026-11-19):抽屉实底不再吃壁纸的半透明规则;常驻模式不出把手;
        推开量按目录真实宽度算(页面宽度档位会 zoom)。"""
        css = static_text('css/nav-sites.css')
        drawer_block = css.split('.nav-hub.toc-drawer .nav-toc {', 1)[1][:1600]
        self.assertIn('var(--bs-offcanvas-bg, var(--bs-body-bg)) !important', drawer_block)
        self.assertIn('backdrop-filter: none', drawer_block)
        # 把手只在抽屉形态露出:常驻侧栏不需要"折叠成抽屉"的小舌头
        self.assertNotRegex(css, r'(?m)^\s*\.nav-toc-rail \{ display: flex; \}$')
        self.assertIn('.nav-hub.toc-drawer .nav-toc-rail { display: flex; }', css)
        self.assertIn('left: var(--toc-w,', css)
        js = static_text('js/nav-sites.js')
        self.assertIn("tocEl.getBoundingClientRect().width", js)
        self.assertIn("setProperty('--toc-w'", js)
    def test_view_and_identity_moved_to_main_toolbar(self):
        """2026-12-18:标签/多选留在主区视图条;身份徽章移回顶栏统计旁,视图条只留卡片动作。"""
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        self.assertIn('id="navViewBar"', html)
        for bid in ('navTagFilterBtn', 'navBulkToggle'):
            self.assertIn('id="%s"' % bid, html)
        self.assertNotIn('id="navBulkToggle" class="nav-chip nav-chip--icon"', html)
        menu = html.split('nav-more-menu', 1)[1].split('</ul>', 1)[0]
        for bid in ('navTagFilterBtn', 'navBulkToggle', 'navIdentityBtn'):
            self.assertNotIn(bid, menu)
        self.assertIn('游客页（只读）', html)
        view_bar = html.split('id="navViewBar"', 1)[1].split('</div>', 1)[0]
        self.assertNotIn('navIdentityBtn', view_bar)
        self.assertNotIn('nav-view-identity', view_bar)
        topbar = html.split('<div class="nav-bar">', 1)[1].split('id="navViewBar"', 1)[0]
        self.assertIn('navIdentityBtn', topbar)
        self.assertIn('nav-identity-chip', topbar)
        self.assertIn('fa-toolbox', topbar)
        # 桌面顶栏不再用「···」藏功能;手机端新增的「更多」按钮例外，只允许出现在 #navMoreWrap 内
        self.assertTrue(topbar.split('id="navMoreWrap"', 1)[0].count('fa-ellipsis') == 0)
        self.assertIn('id="navMoreWrap"', topbar)
        self.assertIn('fa-ellipsis', topbar.split('id="navMoreWrap"', 1)[1].split('</ul>', 1)[0])
        # 顶栏可见统计精简,细节收进 data-tip
        stat = topbar.split('<span class="nav-bar-stat"', 1)[1].split('</span>', 1)[0]
        self.assertEqual(stat.rsplit('>', 1)[1], '共 10 个站点')
        self.assertIn('data-tip="共 10 个站点', stat)
        self.assertIn('休眠的站仍在库里', stat)
        css = static_text('css/nav-sites.css')
        self.assertIn('.nav-bar .nav-identity-chip > span', css)
        self.assertIn('width: 34px; height: 34px;', css)
        self.assertNotIn('minmax(400px, 1fr)', css)
        self.assertNotIn('minmax(320px, 1fr)', css)

    def test_tools_section_has_visibility_toggle(self):
        """设置里能关掉「我的 HTML 工具」:开关 + 首选项键 + 隐藏规则三件套都要在。"""
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        js = static_text('js/nav-sites.js')
        css = static_text('css/nav-sites.css')
        self.assertIn('id="setShowTools"', html)
        self.assertIn('navShowTools', js)
        # 必须有真正的点击绑定(不是只写进 NAV_UI_PREFS 列表),否则开关是摆设
        self.assertIn("bindPrefSwitch('#setShowTools', 'show-tools', 'navShowTools', false)", js)
        self.assertIn('show-tools', js)
        self.assertNotIn('nav-hub show-tools', html)   # 默认关:首帧不显示工具区
        self.assertIn('class="nav-hub"', html)
        self.assertIn('nav-hub:not(.show-tools) #toolsSection', css)
        self.assertIn('nav-hub:not(.show-tools) #navGuestTools', css)
        self.assertIn('migrateToolsDefaultOff', js)

    def test_toc_jump_handler_expands_collapsed_and_waits_lazy_categories(self):
        js = static_text('js/nav-sites-nav.js')
        for frag in ('function initTocJump', 'function revealAncestors',
                     'nav-sub-filter-clear', 'navLazy', 'tocCloseDrawer'):
            self.assertIn(frag, js, frag)
        lazy = static_text('js/nav-lazy.js')
        self.assertIn("a.closest('#navToc')", lazy)
        self.assertIn("rootMargin: '260px 0px'", lazy)
        self.assertIn('nav:category-loaded', static_text('js/stars-filter.js'))
        self.assertNotIn('updateSpy', static_text('js/nav-ux.js'))

    def test_toc_jump_keeps_wide_drawer_and_realigns_after_push_close(self):
        """≥992 推开式不收起抽屉；窄桌面收抽屉后等 margin 过渡结束再校一次落点。"""
        js = static_text('js/nav-sites-nav.js')
        self.assertIn('if (window.innerWidth < 1024 && typeof bridge.tocCloseDrawer', js)
        self.assertIn('closingPush', js)
        self.assertIn("e.propertyName === 'margin-left'", js)
        self.assertIn('setTimeout(realign, 320)', js)

    def test_page_width_change_resyncs_toc_push(self):
        """切页面宽度档会 zoom 目录：重算推开量/把手位置；量前关过渡避免读到过渡起点。"""
        js = static_text('js/nav-sites.js')
        body = function_body(js, 'navApplyPageWidth')
        self.assertIn('tocSyncTop();', body)
        self.assertIn('tocSyncPush();', body)
        push = function_body(js, 'tocSyncPush')
        self.assertIn("main.style.transition = 'none';", push)
        self.assertIn('main.style.transition = prevTrans;', push)

    def test_toc_scroll_uses_dynamic_viewport_height(self):
        """后置的 100vh 规则会盖掉前文 dvh，必须在它之后再按 100dvh 收口。"""
        css = strip_css_comments(static_text('css/nav-sites.css'))
        old = css.index('.nav-toc .toc-scroll { max-height: calc(100vh - 110px); overflow-y: auto; }')
        new = css.rfind('.nav-toc .toc-scroll { max-height: calc(100dvh - 110px); }')
        self.assertGreater(new, old)

    def test_toc_jump_reveal_does_not_persist_collapse_pref(self):
        """目录跳转只临时展开祖先，不写回 navCollapsed；手动点头按 DOM 显隐切换。"""
        nav = static_text('js/nav-sites-nav.js')
        reveal = function_body(nav, 'revealAncestors')
        self.assertNotIn('localStorage', reveal)
        self.assertNotIn('navCollapsed', reveal)
        stars = static_text('js/stars-filter.js')
        self.assertIn('const willExpand = $w.hasClass(\'is-collapsed\');', stars)
        self.assertNotIn('const willExpand = s.has(id) ? true', stars)

    def test_mobile_toc_single_title_and_guest_preview_entry(self):
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        self.assertNotIn('offcanvas-header d-md-none pb-0', html)
        self.assertIn('class="toc-close"', html)
        self.assertIn('id="navQuickGuestPreview"', html)
        self.assertIn('id="navGuestPreviewBtn"', html)
        guest = self.client.get(reverse('nav_guest')).content.decode('utf-8')
        self.assertNotIn('navQuickGuestPreview', guest)
        self.assertNotIn('navGuestPreviewBtn', guest)

    def test_page_seeds_builtin_on_empty_db(self):
        NavSite.objects.all().delete()
        response = self.client.get(reverse('nav_sites'))
        self.assertEqual(200, response.status_code)
        self.assertContains(response, '内置网站')
        self.assertContains(response, 'ChatGPT')

    def test_builtin_category_is_toggleable(self):
        """2026-11-23:内置分类带 data-builtin 标记,设置里有显隐开关,关掉后有空态提示。

        同时锁住分类导航的分工:窄屏用分类条(≤991.98)、桌面用吸顶 tabs(≥992),
        两套不能同时出现(那是「三个内置网站」重复的直接原因)。
        """
        response = self.client.get(reverse('nav_sites'))
        html = response.content.decode('utf-8')
        self.assertIn('data-builtin="1"', html)
        self.assertIn('id="setShowBuiltinCat"', html)
        self.assertIn('id="navBuiltinTip"', html)
        css = static_text('css/nav-sites.css')
        self.assertIn('.nav-hub.hide-builtin [data-builtin="1"]', css)
        js = static_text('js/nav-sites.js')
        self.assertIn("bindShowSwitch('#setShowBuiltinCat', 'hide-builtin', 'navShowBuiltinCat')", js)
        self.assertIn('navCatNavRefreshHooks', js)
        self.assertIn("matchMedia('(max-width: 1023.98px)')", js)
        self.assertIn("matchMedia('(min-width: 1024px)')", js)

    def test_page_renders_toc_and_sort_buttons(self):
        # 内置站点现在平铺(无二级分类),目录里的 toc-sub 需要一个带小分类的站点
        NavSite.objects.create(name='测试', url='https://toc.example', category='测试分类', subcat='子类')
        response = self.client.get(reverse('nav_sites'))
        page = response.content.decode('utf-8')
        # 左侧目录:每个分类一个锚点 + 与分组 id 对应
        self.assertContains(response, 'id="navToc"')
        self.assertContains(response, 'href="#navCat1"')
        self.assertContains(response, 'id="navCat1"')
        self.assertIn('setShowToc', page)
        # 排序行用拖拽手柄 + 显隐/重命名,不再有上下移动箭头
        self.assertContains(response, 'cat-order-handle')
        self.assertContains(response, 'cat-toggle')
        self.assertNotContains(response, 'cat-move-top')
        self.assertNotContains(response, 'cat-move-bottom')
        # 显示 tab:全部展开/折叠、网址与编辑开关;链接测活弹窗 + 卡片编辑按钮
        self.assertIn('navExpandAll', page)
        self.assertIn('navCollapseAll', page)
        self.assertIn('setShowUrl', page)
        self.assertIn('setShowActions', page)
        # 外观:卡片布局切换 + 主题色色板(均存本机)
        self.assertIn('navLayoutGroup', page)
        self.assertContains(response, 'id="navAccentRow"')
        self.assertIn('navAccentCustom', page)
        self.assertIn('linkTestModal', page)
        self.assertContains(response, 'site-edit')
        # 2026-12-11:三份测活数据不再内联,改按需接口
        self.assertNotContains(response, 'id="navCatUrls"')
        self.assertContains(response, '/api/nav/link-index/')
        # 顶部搜索引擎框(引擎列表来自 nav_data.NAV_SEARCH_ENGINES)+ 显隐开关
        self.assertContains(response, 'id="navWebSearch"')
        self.assertContains(response, 'id="navEngineSel"')
        self.assertContains(response, 'id="navEngineQ"')
        self.assertContains(response, 'id="setShowSearch"')
        # 自定义搜索引擎弹窗(本机 localStorage,不进服务端)
        self.assertContains(response, 'id="engineModal"')
        self.assertContains(response, 'id="navEngineAdd"')
        self.assertContains(response, 'id="engAddBtn"')
        # 2026-11-28:内置引擎扩到 12 家(含 Perplexity/搜狗/360/夸克),弹窗可逐项显示/隐藏
        for name in ('Perplexity', '搜狗', '360 搜索', '夸克'):
            self.assertContains(response, name)
        eng_js = static_text('js/nav-sites.js')
        for token in ('navEngineHiddenV1', 'eng-visible', '至少保留一个搜索引擎'):
            self.assertIn(token, eng_js)
        # 配色统一:--nav-accent token、明暗双档色板、badge 跟色 class
        self.assertIn('--nav-accent', _css('css/nav-sites.css'))
        self.assertContains(response, 'data-accent-dark')
        self.assertContains(response, 'site-tag')
        # 星标置顶 + 最近使用 chips(本机 localStorage)+ 卡片星标按钮
        self.assertContains(response, 'id="navStarSec"')
        self.assertContains(response, 'id="navRecentSec"')
        self.assertContains(response, 'site-star')
        self.assertContains(response, 'id="setShowRecent"')
        # 卡片拖拽已退役:设置里不再有开关,改为右键菜单
        self.assertNotContains(response, 'id="setDragSort"')
        self.assertContains(response, 'js/card-menu.js')
        # 浮动保存条是死 UI(只有 addClass('d-none')),2026-11-14 删除;排序改为松手即存
        self.assertNotContains(response, 'id="navSiteOrderBar"')
        self.assertContains(response, 'data-site-item data-id=')
        # 布局美化 A+B+C:目录 scroll-spy 高亮(JS 在 stars-filter.js)/ 首字母图标兜底 / 搜索空状态
        stars_js = _stars_js()
        self.assertIn('navTocSpy', stars_js)
        # 样式已外置到 css/nav-sites.css(2026-11-07):断言目标改为静态文件
        self.assertIn('.nav-toc a.active', _css('css/nav-sites.css'))   # 样式已外置到 static/css
        self.assertIn('navFavFail', stars_js)
        self.assertIn('fav-letter', stars_js)
        self.assertContains(response, 'id="navNoResult"')
        # 顶部两行合并:搜索引擎框与星标/最近 chips 同行 + 折叠箭头悬停弱化
        self.assertContains(response, 'id="navQuickRow"')
        self.assertIn('.cheve, .toc-cheve { opacity: 0;', _css('css/nav-sites.css'))
        # 三种布局的 URL 显隐全部受"显示详细网址"开关控制(紧凑列表曾常显,是回归)
        self.assertIn('.nav-hub.lyr-list .site-card .site-url { display: none; }',
                      _css('css/nav-sites.css'))
        self.assertIn('.nav-hub.lyr-list.show-url .site-card .site-url',
                      _css('css/nav-sites.css'))
        # 添加站点弹窗:多 tab 完整表单 + 小分类按大类联动数据
        self.assertIn('sfAddTab', page)
        self.assertIn('siteFormPanes', page)
        self.assertContains(response, 'id="navCatSubs"')
        # 目录二级分类:toc-sub 链接 + 与页面 navSub 锚点、折叠按钮、目录右上角设置入口
        self.assertContains(response, 'class="toc-sub"')
        self.assertContains(response, 'href="#navSub')
        self.assertContains(response, 'id="navSub')
        self.assertContains(response, 'toc-cheve')
        # #5:目录齿轮从标题旁移除;目录显隐/形态/样式/层级显隐并入主设置抽屉「布局 → 目录」,
        # 控件 id(#tocSettingsMenu 容器及各开关)保留,绑定不受影响。
        self.assertNotContains(response, 'id="tocSettingsBtn"')
        self.assertIn('navTocCollapsed', static_text('js/nav-sites.js'))
        self.assertContains(response, 'id="tocSettingsMenu"')
        self.assertIn('tocExpandSubs', page)
        self.assertIn('tocCollapseSubs', page)
        self.assertIn('tocShowNums', page)
        self.assertIn('tocShowSubs', page)
        self.assertNotContains(response, 'tocOpenSettings')

    def test_toc_sub_links_match_page_anchors(self):
        """目录里的每个 navSub 锚点都必须在页面里有对应的小分类块。"""
        import re
        NavSite.objects.create(name='测试', url='https://toc2.example', category='测试分类', subcat='子类')
        content = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        toc_ids = set(re.findall(r'href="#(navSub[\d_]+)"', content))
        anchors = set(re.findall(r'id="(navSub[\d_]+)"', content))
        self.assertTrue(toc_ids)
        self.assertEqual(set(), toc_ids - anchors)

    def test_add_normalizes_url_and_rejects_duplicate(self):
        response = self._post_json('nav_add', {'name': 'DHL', 'url': 'dhl.com',
                                               'category': '物流', 'description': '国际快递'})
        self.assertEqual(200, response.status_code)
        self.assertTrue(NavSite.objects.filter(url='https://dhl.com').exists())
        response = self._post_json('nav_add', {'name': 'DHL2', 'url': 'https://dhl.com'})
        self.assertEqual(400, response.status_code)
        response = self._post_json('nav_add', {'name': '', 'url': 'x.com'})
        self.assertEqual(400, response.status_code)

    def test_check_url_realtime_duplicate_lookup(self):
        from django.utils import timezone
        site = NavSite.objects.create(name='已有站', url='https://dup.example', category='工具',
                                      subcat='小类', archived_at=timezone.now())
        data = self.client.get(reverse('api_nav_check_url'), {'url': 'dup.example'}).json()
        self.assertTrue(data['exists'])
        self.assertEqual('已有站', data['name'])
        self.assertEqual(('工具', '小类'), (data['category'], data['subcat']))
        self.assertTrue(data['archived'])
        data = self.client.get(reverse('api_nav_check_url'),
                               {'url': 'dup.example', 'exclude': site.id}).json()
        self.assertFalse(data['exists'])
        self.assertFalse(self.client.get(reverse('api_nav_check_url'),
                                         {'url': 'fresh.example'}).json()['exists'])

    def test_add_form_has_realtime_duplicate_check(self):
        js = static_text('js/nav-sites.js')
        for frag in ('checkDuplicate($form)', 'NAV_SITE_URLS.checkUrl', 'f-dup'):
            self.assertIn(frag, js, frag)
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        self.assertIn('api/nav/check-url/', html)

    def test_delete(self):
        site = NavSite.objects.create(name='Tmp', url='https://tmp.example', category='自定义')
        response = self._post_json('nav_delete', {'id': site.id})
        self.assertEqual(200, response.status_code)
        self.assertFalse(NavSite.objects.filter(id=site.id).exists())
        response = self._post_json('nav_delete', {'id': site.id})
        self.assertEqual(404, response.status_code)

    def test_export_format(self):
        NavSite.objects.create(name='My Site', url='https://mysite.example', category='自定义')
        response = self.client.get(reverse('nav_export'))
        self.assertEqual(200, response.status_code)
        payload = json.loads(response.content)
        self.assertEqual('pinsflora-nav', payload['format'])
        urls = {s['url'] for s in payload['sites']}
        self.assertIn('https://mysite.example', urls)
        # 内置站点由 nav_data.py 种子提供,导出不计入
        self.assertNotIn('https://www.importyeti.com', urls)

    def test_import_upsert_is_idempotent(self):
        from django.core.files.uploadedfile import SimpleUploadedFile
        payload = {'format': 'pinsflora-nav', 'version': 1, 'sites': [
            {'name': 'Imported', 'url': 'imported.example', 'category': '自定义', 'description': '测试'},
            {'name': 'Bad'},
        ]}
        upload = SimpleUploadedFile('nav.json', json.dumps(payload, ensure_ascii=False).encode('utf-8'),
                                    content_type='application/json')
        response = self.client.post(reverse('nav_import'), {'nav_file': upload})
        data = json.loads(response.content)
        self.assertEqual(200, response.status_code)
        self.assertEqual(1, data['created'])
        self.assertTrue(NavSite.objects.filter(url='https://imported.example').exists())
        # 再导一次同文件:不新增
        upload = SimpleUploadedFile('nav.json', json.dumps(payload, ensure_ascii=False).encode('utf-8'),
                                    content_type='application/json')
        response = self.client.post(reverse('nav_import'), {'nav_file': upload})
        data = json.loads(response.content)
        self.assertEqual(0, data['created'])
        self.assertEqual(1, data['updated'])

    def test_bookmark_import_does_not_split_builtin_group(self):
        """书签导入命中内置 URL 时不能改名/换分类:否则内置站点会被拆成两组。"""
        builtin = NavSite.objects.get(url='https://chatgpt.com')
        payload = {'format': 'pinsflora-nav', 'version': 1, 'sites': [
            {'name': 'ChatGPT 书签', 'url': 'https://chatgpt.com',
             'category': 'AI 与智能体', 'subcat': '对话与工作台'},
            {'name': 'Imported', 'url': 'imported.example', 'category': '自定义'},
        ]}
        upload = SimpleUploadedFile('bookmarks.json',
                                    json.dumps(payload, ensure_ascii=False).encode('utf-8'),
                                    content_type='application/json')
        data = json.loads(self.client.post(reverse('nav_import'), {'nav_file': upload}).content)
        self.assertEqual(1, data['created'])
        self.assertEqual(0, data['updated'])
        self.assertEqual(1, data['skipped_builtin'])
        builtin.refresh_from_db()
        self.assertEqual(('ChatGPT', '内置网站', ''), (builtin.name, builtin.category, builtin.subcat))

    def test_import_rejects_bad_json(self):
        from django.core.files.uploadedfile import SimpleUploadedFile
        upload = SimpleUploadedFile('nav.json', b'{not json', content_type='application/json')
        response = self.client.post(reverse('nav_import'), {'nav_file': upload})
        self.assertEqual(400, response.status_code)

    def test_reset_restores_deleted_builtin(self):
        NavSite.objects.filter(url='https://chatgpt.com').delete()
        response = self._post_json('nav_reset', {})
        self.assertEqual(200, response.status_code)
        self.assertTrue(NavSite.objects.filter(url='https://chatgpt.com').exists())

    def test_reset_unhides_builtin_category(self):
        """「恢复内置站点」必须让它们重新可见:分类若被隐藏,只补数据等于没恢复。"""
        NavCategory.objects.create(name='内置网站', order=0, hidden=True)
        response = self._post_json('nav_reset', {})
        self.assertEqual(200, response.status_code)
        self.assertFalse(NavCategory.objects.get(name='内置网站').hidden)


class NavCategoryOrderTests(TestCase):
    """分类排序:NavCategory 存档顺序优先,空表回落内置顺序;API + JSON v3 导入导出。"""

    def setUp(self):
        from .views import _seed_nav_sites
        from .models import NavSite
        _seed_nav_sites()
        # 内置现在只占一个分类;排序/隐藏测试再需要一个"自己的"分类才有得挪
        NavSite.objects.create(name='我的收藏', url='https://mine.example', category='我的收藏')


    def _categories(self):
        page = self.client.get(reverse('nav_sites'))
        self.assertEqual(200, page.status_code)
        return [g['category'] for g in page.context['groups']]

    def test_default_builtin_order(self):
        self.assertEqual('内置网站', self._categories()[0])

    def test_order_api_moves_category_to_front(self):
        cats = self._categories()
        moved = [cats[-1]] + cats[:-1]
        self.assertEqual(200, self._post_json('nav_category_order', {'order': moved}).status_code)
        self.assertEqual(moved, self._categories())

    def test_order_dedup_and_invalid_input(self):
        from .models import NavCategory
        self.assertEqual(200, self._post_json('nav_category_order',
                                              {'order': ['我的收藏', '', '我的收藏', 123]}).status_code)
        self.assertEqual(['我的收藏'], list(NavCategory.objects.values_list('name', flat=True)))
        cats = self._categories()
        self.assertEqual('我的收藏', cats[0])
        self.assertEqual(400, self._post_json('nav_category_order', {'order': '我的收藏'}).status_code)

    def test_export_import_roundtrip_category_order(self):
        from django.core.files.uploadedfile import SimpleUploadedFile
        from .models import NavCategory
        self._post_json('nav_category_order', {'order': ['我的收藏', '内置网站']})
        payload = json.loads(self.client.get(reverse('nav_export')).content)
        self.assertEqual(12, payload['version'])
        self.assertEqual([{'name': '我的收藏', 'hidden': False}, {'name': '内置网站', 'hidden': False}],
                         payload['category_order'])
        NavCategory.objects.all().delete()
        upload = SimpleUploadedFile('nav.json', json.dumps(payload, ensure_ascii=False).encode('utf-8'),
                                    content_type='application/json')
        self.client.post(reverse('nav_import'), {'nav_file': upload})
        self.assertEqual(['我的收藏', '内置网站'], self._categories()[:2])

    def test_hidden_category_excluded_from_page(self):
        cats = self._categories()
        order = [{'name': c, 'hidden': c == '内置网站'} for c in cats]
        self.assertEqual(200, self._post_json('nav_category_order', {'order': order}).status_code)
        page = self.client.get(reverse('nav_sites'))
        groups = [g['category'] for g in page.context['groups']]
        self.assertNotIn('内置网站', groups)
        self.assertEqual(cats[1], groups[0])
        # 设置面板里仍可见(带隐藏标记),可以恢复
        self.assertIn(('内置网站', True), page.context['cat_items'])
        # 取消隐藏后恢复显示
        self._post_json('nav_category_order',
                        {'order': [{'name': c, 'hidden': False} for c in cats]})
        self.assertEqual(cats, self._categories())

    def test_all_hidden_empty_state_explains_and_offers_unhide(self):
        """所有有站点的分类都被隐藏时:空态说明"站还在",并给一键恢复,而不是误报"还没有站点"。"""
        cats = self._categories()
        self.assertEqual(200, self._post_json('nav_category_order',
                                              {'order': [{'name': c, 'hidden': True} for c in cats]}).status_code)
        page = self.client.get(reverse('nav_sites'))
        self.assertEqual([], page.context['groups'])
        self.assertEqual(11, page.context['hidden_site_count'])   # 10 内置 + 1 我的收藏
        self.assertContains(page, '个站点还在，但所在的分类被设为隐藏')
        self.assertContains(page, 'navEmptyUnhide')
        self.assertContains(page, 'navHiddenCats')
        # 不再误报"还没有站点"
        self.assertNotContains(page, '还没有站点，点右上角')
        # 一键恢复只翻 hidden 一列
        resp = self._post_json('api_nav_category_unhide', {'names': cats})
        self.assertEqual(200, resp.status_code)
        self.assertEqual(len(cats), resp.json()['updated'])
        self.assertEqual(cats, self._categories())

    def test_unhide_api_rejects_empty_names(self):
        self.assertEqual(400, self._post_json('api_nav_category_unhide', {'names': []}).status_code)
        self.assertEqual(400, self._post_json('api_nav_category_unhide', {}).status_code)
        resp = self._post_json('api_nav_category_unhide', {'names': ['不存在的分类']})
        self.assertEqual(200, resp.status_code)
        self.assertEqual(0, resp.json()['updated'])


class NavSiteOrderTests(TestCase):
    """卡片拖拽排序:nav_site_order API 整表提交 order=1..N,未列入的清空排最后;JSON v6 携带 order。"""

    def setUp(self):
        self.sites = [NavSite.objects.create(name=f'S{i}', url=f'https://s{i}.example', category='自定义')
                      for i in range(1, 4)]


    def _page_order(self):
        page = self.client.get(reverse('nav_sites'))
        self.assertEqual(200, page.status_code)
        group = next(g for g in page.context['groups'] if g['category'] == '自定义')
        return [s.name for _, sites in group['items'] for s in sites]

    def test_order_api_assigns_positions_and_page_follows(self):
        a, b, c = self.sites
        self.assertEqual(200, self._post_json('nav_site_order', {'order': [c.id, a.id, b.id]}).status_code)
        c.refresh_from_db(); a.refresh_from_db(); b.refresh_from_db()
        self.assertEqual([1, 2, 3], [c.order, a.order, b.order])
        self.assertEqual(['S3', 'S1', 'S2'], self._page_order())

    def test_unlisted_sites_keep_their_existing_order(self):
        """2026-12-03:懒加载后页面只含已加载分类，未列入的站点不能清空。"""
        a, b, c = self.sites
        a.order = 99
        a.save(update_fields=['order'])
        self._post_json('nav_site_order', {'order': [b.id, c.id]})  # a 未列入
        a.refresh_from_db(); b.refresh_from_db(); c.refresh_from_db()
        self.assertEqual(99, a.order)
        self.assertEqual([1, 2], [b.order, c.order])
        self.assertEqual(['S2', 'S3', 'S1'], self._page_order())

    def test_category_scope_only_touches_selected_category(self):
        alpha = [NavSite.objects.create(name=f'A{i}', url=f'https://a{i}.example',
                                        category='Alpha', order=i) for i in range(1, 3)]
        beta = [NavSite.objects.create(name=f'B{i}', url=f'https://b{i}.example',
                                       category='Beta', order=i) for i in range(1, 3)]
        self._post_json('nav_site_order', {'category': 'Alpha',
                                           'order': [alpha[1].id, alpha[0].id]})
        alpha[0].refresh_from_db(); alpha[1].refresh_from_db()
        beta[0].refresh_from_db(); beta[1].refresh_from_db()
        self.assertEqual([2, 1], [alpha[0].order, alpha[1].order])
        self.assertEqual([1, 2], [beta[0].order, beta[1].order])
        page = self.client.get(reverse('nav_sites'))
        group = next(g for g in page.context['groups'] if g['category'] == 'Alpha')
        self.assertEqual(['A2', 'A1'], [s.name for _, sites in group['items'] for s in sites])

    @override_settings(NAV_LAZY_MIN_SITES=2, NAV_LAZY_INITIAL_SITES=1)
    def test_lazy_unrendered_category_keeps_order_after_scoped_save(self):
        alpha = [NavSite.objects.create(name=f'A{i}', url=f'https://a{i}.example',
                                        category='Alpha', order=i) for i in range(1, 3)]
        beta = [NavSite.objects.create(name=f'B{i}', url=f'https://b{i}.example',
                                       category='Beta', order=i * 10) for i in range(1, 3)]
        page = self.client.get(reverse('nav_sites'))
        self.assertIn('data-lazy-cat="Beta"', page.content.decode('utf-8'))
        self._post_json('nav_site_order', {'category': 'Alpha',
                                           'order': [alpha[1].id, alpha[0].id]})
        beta[0].refresh_from_db(); beta[1].refresh_from_db()
        self.assertEqual([10, 20], [beta[0].order, beta[1].order])

    def test_category_scope_rejects_foreign_or_archived_ids(self):
        alpha = NavSite.objects.create(name='A', url='https://a.example', category='Alpha')
        beta = NavSite.objects.create(name='B', url='https://b.example', category='Beta')
        archived = NavSite.objects.create(name='C', url='https://c.example',
                                          category='Alpha', archived_at=timezone.now())
        resp = self._post_json('nav_site_order', {'category': 'Alpha',
                                                  'order': [alpha.id, beta.id]})
        self.assertEqual(400, resp.status_code)
        alpha.refresh_from_db(); beta.refresh_from_db()
        self.assertIsNone(alpha.order)
        self.assertIsNone(beta.order)
        self.assertEqual(400, self._post_json('nav_site_order', {
            'category': 'Alpha', 'order': [alpha.id, archived.id]}).status_code)

    def test_invalid_input_400(self):
        for bad in ({'order': 'x'}, {'order': []}, {'order': ['a', None]}, {}):
            self.assertEqual(400, self._post_json('nav_site_order', bad).status_code)

    def test_hidden_category_sites_keep_order(self):
        """隐藏分类的站点不在页面 DOM、天然"未列入",保存排序不能清掉它们的 order
        (2026-10-06 前 exclude(pk__in=DOM) 会把隐藏分类里已保存的顺序清空)。"""
        a, b, c = self.sites
        NavCategory.objects.create(name='隐藏类', order=99, hidden=True)
        hid = NavSite.objects.create(name='H', url='https://h.example', category='隐藏类', order=2)
        self._post_json('nav_site_order', {'order': [c.id, a.id, b.id]})
        hid.refresh_from_db(); a.refresh_from_db()
        self.assertEqual(2, hid.order)
        self.assertEqual(2, a.order)   # order=[c,a,b] → c=1、a=2

    def test_export_import_roundtrip_order(self):
        from django.core.files.uploadedfile import SimpleUploadedFile
        a, b, c = self.sites
        self._post_json('nav_site_order', {'order': [c.id, b.id, a.id]})
        payload = json.loads(self.client.get(reverse('nav_export')).content)
        self.assertEqual(12, payload['version'])
        orders = {s['url']: s.get('order') for s in payload['sites']}
        self.assertEqual([1, 2, 3], [orders['https://s3.example'], orders['https://s2.example'],
                                     orders['https://s1.example']])
        NavSite.objects.update(order=None)
        upload = SimpleUploadedFile('nav.json', json.dumps(payload, ensure_ascii=False).encode('utf-8'),
                                    content_type='application/json')
        self.assertEqual(200, self.client.post(reverse('nav_import'), {'nav_file': upload}).status_code)
        self.assertEqual(['S3', 'S2', 'S1'], self._page_order())


class NavSiteOrderUsageTests(TestCase):
    """2026-12-22:「把常用度顺序写入默认顺序」——按 click_count 固化 NavSite.order。

    口径与前端「按常用度」视图一致:每个显示分组(category + subcat)内按点击次数
    降序编号 1..N;并列时沿用原显示顺序(order 升序、空排最后 → 名称 → id)。
    休眠站不参与也不清空;只写 order,不碰 click_count。
    """

    def _post(self):
        return self.client.post(reverse('nav_site_order_usage'), data='{}',
                                content_type='application/json')

    def _page_order(self, category):
        page = self.client.get(reverse('nav_sites'))
        self.assertEqual(200, page.status_code)
        group = next(g for g in page.context['groups'] if g['category'] == category)
        return [s.name for _, sites in group['items'] for s in sites]

    def test_sorts_each_group_by_clicks_desc_and_writes_order(self):
        alpha = [NavSite.objects.create(name=f'A{i}', url=f'https://a{i}.example',
                                        category='Alpha', click_count=clicks)
                 for i, clicks in ((1, 3), (2, 0), (3, 9))]
        resp = self._post()
        self.assertEqual(200, resp.status_code)
        data = resp.json()
        self.assertEqual('ok', data['status'])
        self.assertEqual(3, data['total'])
        self.assertEqual(3, data['saved'])
        for s in alpha:
            s.refresh_from_db()
        self.assertEqual([2, 3, 1], [alpha[0].order, alpha[1].order, alpha[2].order])
        self.assertEqual(['A3', 'A1', 'A2'], self._page_order('Alpha'))

    def test_groups_scoped_by_category_and_subcat(self):
        a1 = NavSite.objects.create(name='A1', url='https://a1.example', category='Alpha', click_count=1)
        a2 = NavSite.objects.create(name='A2', url='https://a2.example', category='Alpha', click_count=50)
        s1 = NavSite.objects.create(name='S1', url='https://s1.example', category='Alpha',
                                    subcat='Tools', click_count=0)
        s2 = NavSite.objects.create(name='S2', url='https://s2.example', category='Alpha',
                                    subcat='Tools', click_count=7)
        b1 = NavSite.objects.create(name='B1', url='https://b1.example', category='Beta', click_count=0)
        b2 = NavSite.objects.create(name='B2', url='https://b2.example', category='Beta', click_count=99)
        self.assertEqual(200, self._post().status_code)
        for s in (a1, a2, s1, s2, b1, b2):
            s.refresh_from_db()
        self.assertEqual([2, 1], [a1.order, a2.order])   # 大类直属组:A2(50) → A1(1)
        self.assertEqual([2, 1], [s1.order, s2.order])   # 小分类组:S2(7) → S1(0)
        self.assertEqual([2, 1], [b1.order, b2.order])   # 其它分类独立编号 1..N

    def test_ties_keep_existing_display_order_then_name(self):
        a = NavSite.objects.create(name='A', url='https://aa.example', category='Tie',
                                   click_count=5, order=20)
        b = NavSite.objects.create(name='B', url='https://bb.example', category='Tie',
                                   click_count=5, order=10)
        c = NavSite.objects.create(name='C', url='https://cc.example', category='Tie', click_count=5)
        z = NavSite.objects.create(name='Z', url='https://zz.example', category='Tie', click_count=5)
        self.assertEqual(200, self._post().status_code)
        for s in (a, b, c, z):
            s.refresh_from_db()
        # 原显示顺序(b=10 → a=20 → C → Z,空 order 按名称垫后)保留,编号 1..4
        self.assertEqual([2, 1, 3, 4], [a.order, b.order, c.order, z.order])

    def test_archived_sites_untouched_and_not_counted(self):
        keep1 = NavSite.objects.create(name='K1', url='https://k1.example', category='Arc',
                                       click_count=1, order=50)
        keep2 = NavSite.objects.create(name='K2', url='https://k2.example', category='Arc',
                                       click_count=2, order=40)
        arch = NavSite.objects.create(name='Old', url='https://old.example', category='Arc',
                                      click_count=999, order=77, archived_at=timezone.now())
        data = self._post().json()
        self.assertEqual(2, data['total'])
        keep1.refresh_from_db(); keep2.refresh_from_db(); arch.refresh_from_db()
        self.assertEqual([2, 1], [keep1.order, keep2.order])
        self.assertEqual(77, arch.order)   # 休眠站不参与,也不清空

    def test_idempotent_and_second_call_writes_nothing(self):
        a = NavSite.objects.create(name='A', url='https://a.example', category='Re', click_count=2)
        b = NavSite.objects.create(name='B', url='https://b.example', category='Re', click_count=1)
        self.assertEqual(200, self._post().status_code)
        a.refresh_from_db(); b.refresh_from_db()
        self.assertEqual([1, 2], [a.order, b.order])
        data = self._post().json()
        self.assertEqual('ok', data['status'])
        self.assertEqual(0, data['saved'])   # 顺序没变:不重复写库
        b.click_count = 10
        b.save(update_fields=['click_count'])
        self.assertEqual(200, self._post().status_code)
        a.refresh_from_db(); b.refresh_from_db()
        self.assertEqual([2, 1], [a.order, b.order])

    def test_only_order_column_is_touched(self):
        a = NavSite.objects.create(name='A', url='https://a.example', category='Only', click_count=4)
        self.assertEqual(200, self._post().status_code)
        a.refresh_from_db()
        self.assertEqual(4, a.click_count)
        self.assertEqual('Only', a.category)
        self.assertIsNone(a.archived_at)

    def test_post_only(self):
        self.assertEqual(405, self.client.get(reverse('nav_site_order_usage')).status_code)


class NavSiteGroupOrderTests(TestCase):
    """阶段二:就地组内排序按 category + subcat 提交,不能把邻组 id 混进来。

    显示层先按 subcat 分组、组内再按 order,所以组排序只改自己组最安全;
    大类直属组用 subcat:"" 表示,必须和"没传 subcat"区分开。
    """

    def setUp(self):
        self.direct = [
            NavSite.objects.create(name=f'D{i}', url=f'https://d{i}.example',
                                   category='分组排序', subcat='', order=i)
            for i in range(1, 3)
        ]
        self.sub_a = [
            NavSite.objects.create(name=f'A{i}', url=f'https://a{i}.example',
                                   category='分组排序', subcat='子一', order=i + 2)
            for i in range(1, 3)
        ]
        self.sub_b = [
            NavSite.objects.create(name=f'B{i}', url=f'https://b{i}.example',
                                   category='分组排序', subcat='子二', order=i + 4)
            for i in range(1, 3)
        ]

    def _post_json(self, payload):
        return self.client.post(reverse('nav_site_order'), data=json.dumps(payload),
                                content_type='application/json')

    def _orders(self):
        return list(NavSite.objects.filter(category='分组排序')
                    .order_by('subcat', 'order').values_list('name', 'subcat', 'order'))

    def test_subcat_scope_reorders_only_that_group(self):
        before = self._orders()
        resp = self._post_json({'category': '分组排序', 'subcat': '子一',
                                'order': [self.sub_a[1].id, self.sub_a[0].id]})
        self.assertEqual(200, resp.status_code)
        self.assertEqual('子一', resp.json()['subcat'])
        after = self._orders()
        self.assertEqual([1, 2], [o for n, s, o in after if n.startswith('D')])
        self.assertEqual(['A2', 'A1'], [n for n, s, o in after if s == '子一'])
        self.assertEqual([x for x in before if x[1] in ('', '子二')],
                         [x for x in after if x[1] in ('', '子二')])

    def test_empty_subcat_reorders_direct_group_only(self):
        resp = self._post_json({'category': '分组排序', 'subcat': '',
                                'order': [self.direct[1].id, self.direct[0].id]})
        self.assertEqual(200, resp.status_code)
        self.assertEqual('', resp.json()['subcat'])
        self.assertEqual(['D2', 'D1'], [n for n, s, o in self._orders() if s == ''])
        self.assertEqual([3, 4], [o for n, s, o in self._orders() if s == '子一'])

    def test_subcat_scope_rejects_foreign_group_id(self):
        before = self._orders()
        resp = self._post_json({'category': '分组排序', 'subcat': '子一',
                                'order': [self.sub_a[0].id, self.sub_b[0].id]})
        self.assertEqual(400, resp.status_code)
        self.assertEqual(before, self._orders())

    def test_subcat_scope_requires_category(self):
        resp = self._post_json({'subcat': '子一',
                                'order': [self.sub_a[0].id, self.sub_a[1].id]})
        self.assertEqual(400, resp.status_code)

    def test_subcat_scope_rejects_overlong_name(self):
        resp = self._post_json({'category': '分组排序', 'subcat': 'x' * 51,
                                'order': [self.sub_a[0].id]})
        self.assertEqual(400, resp.status_code)


class NavSiteTreeTests(TestCase):
    """阶段三:维护面板全量分类/站点树接口。

    维护面板不再依赖页面 DOM,所以隐藏分类、懒加载分类、两级/三级分组都必须
    一次拿到；接口仅主人可用,访客不能借此读主人库。
    """

    def setUp(self):
        NavCategory.objects.create(name='隐藏树', order=1, hidden=True)
        NavCategory.objects.create(name='树排序', order=2)
        self.direct = [
            NavSite.objects.create(name=f'直{i}', url=f'https://tree-d{i}.example',
                                   category='树排序', subcat='', order=i)
            for i in (1, 2)
        ]
        self.sub = [
            NavSite.objects.create(name=f'甲{i}', url=f'https://tree-a{i}.example',
                                   category='树排序', subcat='甲', order=i + 2)
            for i in (1, 2)
        ]
        self.leaf_a = [
            NavSite.objects.create(name=f'A{i}', url=f'https://tree-leaf-a{i}.example',
                                   category='树排序', subcat='父 / 子A', order=i + 4)
            for i in (1, 2)
        ]
        self.leaf_b = NavSite.objects.create(
            name='B1', url='https://tree-leaf-b1.example',
            category='树排序', subcat='父 / 子B', order=7)
        self.parent_direct = NavSite.objects.create(
            name='父直', url='https://tree-parent.example',
            category='树排序', subcat='父', order=8)
        self.hidden = [
            NavSite.objects.create(name=f'隐{i}', url=f'https://tree-h{i}.example',
                                   category='隐藏树', subcat='', order=i)
            for i in (1, 2)
        ]
        self.archived = NavSite.objects.create(
            name='休眠', url='https://tree-archived.example',
            category='树排序', subcat='', order=9, archived_at=timezone.now())

    def test_tree_includes_hidden_and_groups_three_levels(self):
        resp = self.client.get(reverse('nav_site_tree'))
        self.assertEqual(200, resp.status_code)
        data = resp.json()
        self.assertEqual('ok', data['status'])
        self.assertEqual(['隐藏树', '树排序'], [c['name'] for c in data['categories']])
        self.assertEqual(10, data['total'])
        # 休眠站不进树,隐藏分类标记仍在
        self.assertTrue(data['categories'][0]['hidden'])
        self.assertEqual(2, data['categories'][0]['count'])
        visible = data['categories'][1]
        self.assertFalse(visible['hidden'])
        self.assertEqual(8, visible['count'])
        groups = {g['subcat']: g for g in visible['groups']}
        self.assertEqual({'', '甲', '父', '父 / 子A', '父 / 子B'}, set(groups))
        self.assertEqual((2, '', ''), (groups['']['count'],
                                       groups['']['level2'], groups['']['level3']))
        # 两级子分类在三级模式里是「父级 + 本级直属」,不能丢
        self.assertEqual((2, '甲', ''), (groups['甲']['count'],
                                         groups['甲']['level2'], groups['甲']['level3']))
        self.assertEqual((1, '父', ''), (groups['父']['count'],
                                         groups['父']['level2'], groups['父']['level3']))
        self.assertEqual((2, '父', '子A'), (groups['父 / 子A']['count'],
                                           groups['父 / 子A']['level2'],
                                           groups['父 / 子A']['level3']))
        self.assertEqual([s.name for s in self.leaf_a],
                         [s['name'] for s in groups['父 / 子A']['sites']])
        all_ids = {s['id'] for c in data['categories'] for g in c['groups']
                   for s in g['sites']}
        self.assertNotIn(self.archived.id, all_ids)
        self.assertIn(self.hidden[0].id, all_ids)

    def test_tree_is_owner_only(self):
        with mock.patch.dict(os.environ, {'NAV_WRITE_TOKEN': 'stage3-token'}, clear=False):
            denied = self.client.get(reverse('nav_site_tree'))
            self.assertEqual(403, denied.status_code)
            self.assertEqual('owner_only', denied.json()['code'])
            allowed = self.client.get(reverse('nav_site_tree'),
                                      HTTP_X_NAV_WRITE_TOKEN='stage3-token')
            self.assertEqual(200, allowed.status_code)

    def test_tree_keeps_saved_site_order(self):
        before = list(NavSite.objects.filter(category='树排序', subcat='')
                      .order_by('order').values_list('id', flat=True))
        NavSite.objects.filter(id=self.direct[0].id).update(order=99)
        resp = self.client.get(reverse('nav_site_tree'))
        direct = next(g for c in resp.json()['categories'] if c['name'] == '树排序'
                      for g in c['groups'] if g['subcat'] == '')
        self.assertEqual([self.direct[1].id, self.direct[0].id],
                         [s['id'] for s in direct['sites']])
        self.assertNotEqual(before, [s['id'] for s in direct['sites']])


class NavChildrenTests(TestCase):
    """站点子网页收录:添加时清洗、页面渲染、JSON v3 导入导出。"""

    def setUp(self):
        from .views import _seed_nav_sites
        _seed_nav_sites()


    def test_nav_add_cleans_children(self):
        response = self._post_json('nav_add', {
            'name': 'Acme', 'url': 'acme.example', 'category': '自定义',
            'children': [
                {'name': '联系页', 'url': 'acme.example/contact'},
                {'name': '无网址'},
                {'url': 'https://dup.example'},
                {'url': 'https://dup.example'},
                '不是字典',
            ]})
        self.assertEqual(200, response.status_code)
        site = NavSite.objects.get(url='https://acme.example')
        self.assertEqual([{'name': '联系页', 'url': 'https://acme.example/contact'},
                          {'name': 'dup.example', 'url': 'https://dup.example'}], site.children)

    def test_children_capped_at_max(self):
        response = self._post_json('nav_add', {
            'name': 'Many', 'url': 'many.example', 'category': '自定义',
            'children': [{'name': f'p{i}', 'url': f'many.example/p{i}'} for i in range(40)]})
        self.assertEqual(200, response.status_code)
        site = NavSite.objects.get(url='https://many.example')
        self.assertEqual(30, len(site.children))

    def test_page_renders_subpage_picker(self):
        NavSite.objects.create(name='Acme', url='https://acme.example', category='自定义',
                               children=[{'name': '联系页', 'url': 'https://acme.example/contact'}])
        page = self.client.get(reverse('nav_sites'))
        self.assertContains(page, 'data-has-sub="1"')
        self.assertContains(page, 'https://acme.example/contact')
        self.assertContains(page, '子页 1')
        self.assertContains(page, 'subModal')

    def test_link_check_fill_data_separates_main_and_children(self):
        # 测活默认只填主站,勾"含子网页"才用子页数据
        NavSite.objects.create(name='Acme', url='https://acme.example', category='自定义',
                               children=[{'name': '联系页', 'url': 'https://acme.example/contact'}])
        page = self.client.get(reverse('nav_sites'))
        self.assertContains(page, 'ltIncludeSub')
        idx = self.client.get(reverse('api_nav_link_index')).json()
        self.assertEqual(['https://acme.example'], idx['catUrls']['自定义'])
        self.assertEqual(['https://acme.example/contact'], idx['catChildUrls']['自定义'])

    def test_export_import_roundtrip_children(self):
        from django.core.files.uploadedfile import SimpleUploadedFile
        NavSite.objects.create(name='Sub', url='https://sub.example', category='自定义',
                               children=[{'name': '博客', 'url': 'https://blog.sub.example'}])
        payload = json.loads(self.client.get(reverse('nav_export')).content)
        item = next(s for s in payload['sites'] if s['url'] == 'https://sub.example')
        self.assertEqual([{'name': '博客', 'url': 'https://blog.sub.example'}], item['children'])
        NavSite.objects.filter(url='https://sub.example').delete()
        upload = SimpleUploadedFile('nav.json', json.dumps(payload, ensure_ascii=False).encode('utf-8'),
                                    content_type='application/json')
        self.client.post(reverse('nav_import'), {'nav_file': upload})
        site = NavSite.objects.get(url='https://sub.example')
        self.assertEqual('https://blog.sub.example', site.children[0]['url'])


class NavSubcategoryTests(TestCase):
    """小分类:大类下的二级分组(subcat),空 subcat 站点直属大类展示。"""

    def setUp(self):
        from .views import _seed_nav_sites
        _seed_nav_sites()


    def test_nav_add_stores_subcat(self):
        response = self._post_json('nav_add', {'name': 'Sub', 'url': 'sub.example',
                                               'category': '自定义', 'subcat': ' 欧洲 '})
        self.assertEqual(200, response.status_code)
        self.assertEqual('欧洲', NavSite.objects.get(url='https://sub.example').subcat)

    def test_page_renders_subcat_group(self):
        NavSite.objects.create(name='Plain', url='https://plain.example', category='自定义')
        NavSite.objects.create(name='De', url='https://de.example', category='自定义', subcat='欧洲')
        NavSite.objects.create(name='Fr', url='https://fr.example', category='自定义', subcat='欧洲')
        page = self.client.get(reverse('nav_sites'))
        self.assertContains(page, 'nav-sub-title')
        self.assertContains(page, '自定义/欧洲')
        group = next(g for g in page.context['groups'] if g['category'] == '自定义')
        self.assertEqual([('', 1), ('欧洲', 2)],
                         [(sub, len(sites)) for sub, sites in group['items']])
        self.assertEqual(3, group['count'])

    def test_export_import_roundtrip_subcat(self):
        from django.core.files.uploadedfile import SimpleUploadedFile
        NavSite.objects.create(name='Sub', url='https://sub2.example', category='自定义', subcat='北美')
        payload = json.loads(self.client.get(reverse('nav_export')).content)
        item = next(s for s in payload['sites'] if s['url'] == 'https://sub2.example')
        self.assertEqual('北美', item['subcat'])
        NavSite.objects.filter(url='https://sub2.example').delete()
        upload = SimpleUploadedFile('nav.json', json.dumps(payload, ensure_ascii=False).encode('utf-8'),
                                    content_type='application/json')
        self.client.post(reverse('nav_import'), {'nav_file': upload})
        self.assertEqual('北美', NavSite.objects.get(url='https://sub2.example').subcat)

    def test_seed_applies_subcat_and_children(self):
        from unittest import mock
        from . import views as v
        NavSite.objects.all().delete()
        fake = [{'name': 'S1', 'url': 'https://s1.example', 'category': '测试类',
                 'subcat': '子A', 'description': 'd',
                 'children': [{'name': 'c1', 'url': 's1.example/p1'}]}]
        with mock.patch('nav.views_nav_base.DEFAULT_SITES', fake):
            v._seed_nav_sites()
            v._seed_nav_sites()  # 幂等
        self.assertEqual(1, NavSite.objects.count())
        site = NavSite.objects.get(url='https://s1.example')
        self.assertEqual('子A', site.subcat)
        self.assertEqual([{'name': 'c1', 'url': 'https://s1.example/p1'}], site.children)


class NavThreeLevelGroupTests(TestCase):
    """展示层三级分组:小分类名含「 / 」或「 > 」时渲染成 大类→父级→子级;不改模型、存量零影响。

    约定(2026-10-16,用户确认两种分隔符都支持):
    - 只拆第一层:「A / B / C」→ 父级 A、子级「B / C」
    - 父级或子级为空(如 " / x"、"x / ")时不拆,整串当普通小分类
    - 不含分隔符的大类完全不进三级分支(tree=None),行为与历史一致
    """

    def setUp(self):
        from .views import _seed_nav_sites
        _seed_nav_sites()

    def _group(self, page, name='自定义'):
        return next(g for g in page.context['groups'] if g['category'] == name)

    def test_split_helper(self):
        from .views import _nav_split_subcat
        self.assertEqual(('设计素材', '配色'), _nav_split_subcat('设计素材 / 配色'))
        self.assertEqual(('设计素材', '配色'), _nav_split_subcat('设计素材 > 配色'))
        self.assertEqual(('设计素材', '配色'), _nav_split_subcat(' 设计素材 / 配色 '))
        self.assertEqual(('A', 'B / C'), _nav_split_subcat('A / B / C'))   # 只拆第一层
        self.assertEqual(('设计素材', ''), _nav_split_subcat('设计素材'))
        self.assertEqual(('', ''), _nav_split_subcat(''))
        self.assertEqual(('', ''), _nav_split_subcat(None))
        self.assertEqual(('/ x', ''), _nav_split_subcat(' / x'))          # 父级空 → 不拆(前导空格先 strip)
        self.assertEqual(('x /', ''), _nav_split_subcat('x / '))          # 子级空 → 不拆(尾空格先 strip)

    def test_slash_creates_three_levels(self):
        NavSite.objects.create(name='P', url='https://p.example', category='自定义',
                               subcat='设计素材 / 配色')
        page = self.client.get(reverse('nav_sites'))
        g = self._group(page)
        tree = g['tree']
        self.assertIsNotNone(tree)
        self.assertEqual([], g['items'])                     # 三级模式不再渲染平铺 items
        self.assertEqual('设计素材', tree[0]['parent'])
        self.assertEqual('配色', tree[0]['leaves'][0]['leaf'])
        self.assertRegex(tree[0]['anchor'], r'^navSub\d+_1$')
        self.assertRegex(tree[0]['leaves'][0]['anchor'], r'^navSub2\d+_1_1$')
        # 折叠状态键用完整 subcat 串(与站点数据一致)
        self.assertEqual('设计素材 / 配色', tree[0]['leaves'][0]['full'])
        html = page.content.decode('utf-8')
        # 断言渲染产物(模板里的 nav-sub2 块),别用裸 'nav-sub2'——CSS 定义与 JS 选择器里也有这几个字
        self.assertIn('class="nav-sub2 mb-2"', html)
        self.assertIn(f'id="{tree[0]["anchor"]}"', html)
        self.assertIn(f'id="{tree[0]["leaves"][0]["anchor"]}"', html)
        self.assertIn('data-collapse-id="自定义/设计素材 / 配色"', html)

    def test_gt_creates_three_levels(self):
        NavSite.objects.create(name='P2', url='https://p2.example', category='自定义',
                               subcat='物流 > 海运')
        g = self._group(self.client.get(reverse('nav_sites')))
        self.assertEqual('物流', g['tree'][0]['parent'])
        self.assertEqual('海运', g['tree'][0]['leaves'][0]['leaf'])

    def test_two_level_untouched(self):
        """不含分隔符的大类必须完全不进三级分支(向后兼容)。"""
        NavSite.objects.create(name='A', url='https://a.example', category='自定义', subcat='欧洲')
        NavSite.objects.create(name='B', url='https://b.example', category='自定义')
        g = self._group(self.client.get(reverse('nav_sites')))
        self.assertIsNone(g['tree'])
        self.assertEqual([('', 1), ('欧洲', 1)],
                         [(sub, len(sites)) for sub, sites in g['items']])
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        self.assertNotIn('class="nav-sub2 mb-2"', html)   # 没有 leaf 块(裸 'nav-sub2' 会被 CSS/JS 命中)

    def test_parent_without_leaf_is_direct_group(self):
        """同一大类下「A / B」与无分隔符的「C」混用:C 成为父级,其站直属显示。"""
        NavSite.objects.create(name='S1', url='https://s1.example', category='自定义',
                               subcat='设计素材 / 配色')
        NavSite.objects.create(name='S2', url='https://s2.example', category='自定义', subcat='物流')
        NavSite.objects.create(name='S3', url='https://s3.example', category='自定义', subcat='物流')
        tree = self._group(self.client.get(reverse('nav_sites')))['tree']
        by_parent = {n['parent']: n for n in tree}
        self.assertEqual({'设计素材', '物流'}, set(by_parent))
        self.assertEqual(1, by_parent['设计素材']['count'])
        self.assertEqual(2, by_parent['物流']['count'])
        self.assertEqual('', by_parent['物流']['leaves'][0]['leaf'])      # 直属子级
        self.assertEqual(2, len(by_parent['物流']['leaves'][0]['sites']))

    def test_untagged_sites_stay_direct_in_three_level_category(self):
        """三级大类下的「无小分类」站点仍直属大类(tree 首项 parent 为空)。"""
        NavSite.objects.create(name='D', url='https://d.example', category='自定义')
        NavSite.objects.create(name='S', url='https://s.example', category='自定义',
                               subcat='设计素材 / 配色')
        tree = self._group(self.client.get(reverse('nav_sites')))['tree']
        self.assertEqual('', tree[0]['parent'])
        self.assertEqual(1, tree[0]['count'])
        self.assertEqual('设计素材', tree[1]['parent'])

    def test_only_first_level_split(self):
        NavSite.objects.create(name='D3', url='https://d3.example', category='自定义',
                               subcat='A / B / C')
        tree = self._group(self.client.get(reverse('nav_sites')))['tree']
        self.assertEqual('A', tree[0]['parent'])
        self.assertEqual('B / C', tree[0]['leaves'][0]['leaf'])

    def test_toc_lists_parents_only(self):
        """三级模式下 TOC 只列父级(锚点指向父块),避免条目爆炸。"""
        NavSite.objects.create(name='T1', url='https://t1.example', category='自定义',
                               subcat='设计素材 / 配色')
        NavSite.objects.create(name='T2', url='https://t2.example', category='自定义',
                               subcat='设计素材 / 图标')
        NavSite.objects.create(name='T3', url='https://t3.example', category='自定义',
                               subcat='物流 > 海运')
        g = self._group(self.client.get(reverse('nav_sites')))
        names = [n for _, n, _ in g['sub_links']]
        self.assertEqual(['物流', '设计素材'], names)
        # 父级计数含其下所有子级
        counts = {n: c for _, n, c in g['sub_links']}
        self.assertEqual(2, counts['设计素材'])
        # sub_links 的 idx 必须与 tree 中该父块的锚点尾号一致(模板靠它拼 #navSub{cat}_{idx})
        for i, name, _ in g['sub_links']:
            node = next(n for n in g['tree'] if n['parent'] == name)
            self.assertTrue(node['anchor'].endswith('_%d' % i), node['anchor'])
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        self.assertIn(f'id="{g["tree"][0]["anchor"]}"', html)
        self.assertIn(f'href="#{g["tree"][0]["anchor"]}"', html)

    def test_leaf_blocks_carry_full_subcat_for_collapse_state(self):
        NavSite.objects.create(name='L1', url='https://l1.example', category='自定义',
                               subcat='物流 > 空运')
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        self.assertIn('data-collapse-id="自定义/物流"', html)
        self.assertIn('data-collapse-id="自定义/物流 / 空运"', html)


class NavEditTests(TestCase):
    """编辑站点:可改名称/网址/大类/小分类/简介/子网页。"""


    def test_edit_updates_all_fields(self):
        site = NavSite.objects.create(name='Old', url='https://old.example', category='A')
        response = self._post_json('nav_edit', {
            'id': site.id, 'name': 'New', 'url': 'new.example', 'category': 'B',
            'subcat': '欧洲', 'description': '新简介',
            'children': [{'name': '联系', 'url': 'https://new.example/contact'}]})
        self.assertEqual(200, response.status_code)
        site.refresh_from_db()
        self.assertEqual(('New', 'https://new.example', 'B', '欧洲', '新简介'),
                         (site.name, site.url, site.category, site.subcat, site.description))
        self.assertEqual([{'name': '联系', 'url': 'https://new.example/contact'}], site.children)

    def test_edit_url_conflict_and_keep_self(self):
        a = NavSite.objects.create(name='A', url='https://a.example')
        b = NavSite.objects.create(name='B', url='https://b.example')
        self.assertEqual(400, self._post_json('nav_edit', {'id': a.id, 'name': 'A', 'url': 'https://b.example'}).status_code)
        self.assertEqual(200, self._post_json('nav_edit', {'id': a.id, 'name': 'A2', 'url': 'https://a.example'}).status_code)
        a.refresh_from_db()
        self.assertEqual('A2', a.name)

    def test_edit_validation(self):
        site = NavSite.objects.create(name='V', url='https://v.example')
        self.assertEqual(400, self._post_json('nav_edit', {'id': site.id, 'name': '', 'url': 'https://v.example'}).status_code)
        self.assertEqual(400, self._post_json('nav_edit', {'id': 'x', 'name': 'N', 'url': 'https://v.example'}).status_code)
        self.assertEqual(404, self._post_json('nav_edit', {'id': 999999, 'name': 'N', 'url': 'https://v.example'}).status_code)


class NavNoteTests(TestCase):
    """备注(2026-12-04):主人私用、单行清洗、随导出走、不进游客快照。"""


    def test_edit_and_create_keep_note(self):
        site = NavSite.objects.create(name='AI', url='https://ai.example', category='AI')
        self.assertEqual(200, self._post_json('nav_edit', {
            'id': site.id, 'name': 'AI', 'url': 'https://ai.example',
            'note': '  3 个号\n主号 Plus 到 12/20  '}).status_code)
        site.refresh_from_db()
        self.assertEqual('3 个号 主号 Plus 到 12/20', site.note)   # 换行/多空白压成单行
        self.assertEqual(200, self._post_json('nav_add', {
            'name': 'AI2', 'url': 'https://ai2.example', 'note': '备号A 已欠额度'}).status_code)
        self.assertEqual('备号A 已欠额度', NavSite.objects.get(url='https://ai2.example').note)

    def test_note_exported_but_not_public(self):
        from .views_nav_base import _nav_payload, _site_row
        from .management.commands.export_nav_public import public_payload
        NavSite.objects.create(name='豆包', url='https://doubao.com', category='AI 工具',
                               description='公开简介', note='主号到期 12/20')
        self.assertEqual('主号到期 12/20', _site_row(NavSite.objects.get())['note'])
        exported = [s for s in _nav_payload()['sites'] if s['url'] == 'https://doubao.com']
        self.assertIn('note', exported[0])     # 自己的导出文件要带上,换机不丢
        public = [s for s in public_payload('public')['sites'] if s['url'] == 'https://doubao.com']
        self.assertIn('description', public[0])
        self.assertNotIn('note', public[0])    # 游客快照绝不带备注

    def test_note_only_in_sub_modal_not_on_card(self):
        NavSite.objects.create(name='豆包', url='https://doubao-note.example',
                               category='AI 工具', note='3 个号,主号 Plus 到 12/20',
                               children=[{'name': '工作台', 'url': 'https://doubao-note.example/work'}])
        html = self.client.get(reverse('nav_sites')).content.decode()
        self.assertIn('data-note="3 个号', html)       # 备注挂到卡片容器,供弹窗读取
        self.assertNotIn('备注 · 3 个号', html)        # 卡片正文不再显示一行备注
        # 弹窗底部渲染逻辑在 stars-filter.js 里,卡片数据为空时不渲染
        js = static_text('js/stars-filter.js')
        self.assertIn('sub-note', js)
        self.assertIn("attr('data-note')", js)
        guest = self.client.get(reverse('nav_guest')).content.decode()
        self.assertNotIn('3 个号,主号', guest)        # 访客态同一模板也不该渲染


class NavMoveTests(TestCase):
    """拖拽卡片到目录换分类:独立接口只改大类/小分类,其余字段不动。"""


    def setUp(self):
        NavSite.objects.create(name='站点A', url='https://a.example',
                               category='设计资源', subcat='入门', description='简介A')

    def test_move_to_category_clears_subcat(self):
        resp = self._post_json('api_nav_move', {'id': NavSite.objects.get().id, 'category': '国内大模型'})
        self.assertEqual('ok', resp.json()['status'])
        obj = NavSite.objects.get()
        self.assertEqual('国内大模型', obj.category)
        self.assertEqual('', obj.subcat)

    def test_move_to_subcat_keeps_other_fields(self):
        resp = self.client.post(reverse('api_nav_move'),
                                data=_json.dumps({'id': NavSite.objects.get().id,
                                                   'category': '国内大模型', 'subcat': '配色'}),
                                content_type='application/json')
        self.assertEqual('ok', resp.json()['status'])
        obj = NavSite.objects.get()
        self.assertEqual('国内大模型', obj.category)
        self.assertEqual('配色', obj.subcat)
        self.assertEqual('站点A', obj.name)          # 只动分类两个字段
        self.assertEqual('简介A', obj.description)

    def test_move_validates(self):
        site_id = NavSite.objects.get().id
        self.assertEqual(400, self._post_json('api_nav_move', {'id': site_id}).status_code)
        self.assertEqual(404, self._post_json('api_nav_move', {'id': 99999, 'category': 'x'}).status_code)
        self.assertEqual(400, self._post_json('api_nav_move', {'id': 'x', 'category': 'x'}).status_code)


class NavRestoreTests(TestCase):
    """删除可撤销:nav_delete 把删掉的整行返回,提示条上的"撤销"用它调 nav_restore 原样入库。"""

    def setUp(self):
        NavSite.objects.all().delete()

    def _delete(self, site):
        return self.client.post(reverse('nav_delete'), json.dumps({'id': site.pk}),
                                content_type='application/json').json()['site']

    def test_delete_returns_full_row(self):
        site = NavSite.objects.create(name='待删', url='https://gone.example/', category='AI',
                                      subcat='对话', description='简介', icon_text='GD', icon_size=30,
                                      click_count=5, order=3,
                                      children=[{'name': '子页', 'url': 'https://gone.example/sub'}],
                                      alternates=[{'name': '备用', 'url': 'https://gone.example/alt'}])
        row = self._delete(site)
        self.assertEqual(0, NavSite.objects.count())
        self.assertEqual('待删', row['name'])
        self.assertEqual('对话', row['subcat'])
        self.assertEqual(1, len(row['children']))
        self.assertEqual(1, len(row['alternates']))
        self.assertEqual((30, 5, 3), (row['icon_size'], row['click_count'], row['order']))

    def test_restore_recreates_everything(self):
        site = NavSite.objects.create(name='待删', url='https://gone.example/', category='AI',
                                      subcat='对话', icon_text='GD', icon_color='#123456', icon_size=30,
                                      click_count=5, order=3,
                                      children=[{'name': '子页', 'url': 'https://gone.example/sub'}])
        row = self._delete(site)
        resp = self.client.post(reverse('nav_restore'), json.dumps({'site': row}),
                                content_type='application/json')
        self.assertEqual(200, resp.status_code)
        back = NavSite.objects.get(url='https://gone.example/')
        self.assertEqual(('待删', 'AI', '对话', 'GD', '#123456', 30, 5, 3),
                         (back.name, back.category, back.subcat, back.icon_text,
                          back.icon_color, back.icon_size, back.click_count, back.order))
        self.assertEqual(1, len(back.children))

    def test_restore_keeps_builtin_flag(self):
        site = NavSite.objects.create(name='内置味', url='https://bi.example/',
                                      category='AI', is_builtin=True)
        self.client.post(reverse('nav_restore'), json.dumps({'site': self._delete(site)}),
                         content_type='application/json')
        self.assertTrue(NavSite.objects.get(url='https://bi.example/').is_builtin)

    def test_restore_conflict_and_bad_payload_report_not_500(self):
        site = NavSite.objects.create(name='A', url='https://a.example/')
        row = self._delete(site)
        NavSite.objects.create(name='又加了一遍', url='https://a.example/')
        resp = self.client.post(reverse('nav_restore'), json.dumps({'site': row}),
                                content_type='application/json')
        self.assertEqual(400, resp.status_code)
        self.assertIn('已重新添加', resp.json()['message'])
        self.assertEqual(400, self.client.post(reverse('nav_restore'), json.dumps({}),
                                               content_type='application/json').status_code)
        self.assertEqual(400, self.client.post(reverse('nav_restore'),
                                               json.dumps({'site': {'name': '缺网址'}}),
                                               content_type='application/json').status_code)

    def test_page_wires_undo_action(self):
        """契约:删除回调真的引用撤销端点,提示条带动作按钮(不是只删不给回)。"""
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        self.assertIn('/api/nav/restore/', html)
        self.assertIn('nav-toast-act', static_text('js/nav-sites.js'))


class NavTagsTests(TestCase):
    """标签:v9 新增 NavSite.tags(JSONField 字符串数组);增改接口清洗、导出带走、旧文件缺键不清零。"""

    def setUp(self):
        from .views import _seed_nav_sites
        _seed_nav_sites()


    def test_add_accepts_and_cleans_tags(self):
        resp = self._post_json('nav_add', {'name': 'T', 'url': 'https://t.example',
                                           'tags': ['设计素材', ' 免费 ', '设计素材', 'x' * 20]})
        self.assertEqual(200, resp.status_code)
        site = NavSite.objects.get(url='https://t.example')
        self.assertEqual(['设计素材', '免费', 'x' * 10], site.tags)

    def test_add_truncates_to_max_tags(self):
        self._post_json('nav_add', {'name': 'T2', 'url': 'https://t2.example',
                                    'tags': [f't{i}' for i in range(20)]})
        self.assertEqual(8, len(NavSite.objects.get(url='https://t2.example').tags))

    def test_add_ignores_non_list_tags(self):
        self._post_json('nav_add', {'name': 'T3', 'url': 'https://t3.example', 'tags': 'a,b'})
        self.assertEqual([], NavSite.objects.get(url='https://t3.example').tags)

    def test_edit_replaces_tags_including_clear(self):
        site = NavSite.objects.create(name='E', url='https://e.example', category='自定义',
                                      tags=['旧'])
        self._post_json('nav_edit', {'id': site.id, 'name': 'E', 'url': 'https://e.example',
                                     'tags': ['新', '常用']})
        site.refresh_from_db()
        self.assertEqual(['新', '常用'], site.tags)
        # 显式清空:传空数组要把标签删掉(不是"缺键不清零"那条路)
        self._post_json('nav_edit', {'id': site.id, 'name': 'E', 'url': 'https://e.example',
                                     'tags': []})
        site.refresh_from_db()
        self.assertEqual([], site.tags)

    def test_export_and_import_roundtrip_tags(self):
        NavSite.objects.create(name='R', url='https://r.example', category='自定义',
                               tags=['设计素材', '免费'])
        payload = json.loads(self.client.get(reverse('nav_export')).content)
        item = next(s for s in payload['sites'] if s['url'] == 'https://r.example')
        self.assertEqual(['设计素材', '免费'], item['tags'])
        self.assertEqual(12, payload['version'])
        NavSite.objects.filter(url='https://r.example').delete()
        upload = SimpleUploadedFile('nav.json', json.dumps(payload, ensure_ascii=False).encode('utf-8'),
                                    content_type='application/json')
        self.assertEqual(200, self.client.post(reverse('nav_import'), {'nav_file': upload}).status_code)
        self.assertEqual(['设计素材', '免费'], NavSite.objects.get(url='https://r.example').tags)

    def test_legacy_file_without_tags_keeps_local(self):
        """v8 及更早文件没有 tags 键:导入不许把本机已设的标签抹掉(与 icon_*/click_count 同款承诺)。"""
        site = NavSite.objects.create(name='L', url='https://l.example', category='自定义',
                                      tags=['本机标签'])
        legacy = {'format': 'pinsflora-nav', 'version': 8, 'sites': [
            {'name': 'L改名', 'url': 'https://l.example', 'category': '自定义'}]}
        upload = SimpleUploadedFile('nav.json', json.dumps(legacy, ensure_ascii=False).encode('utf-8'),
                                    content_type='application/json')
        self.assertEqual(200, self.client.post(reverse('nav_import'), {'nav_file': upload}).status_code)
        site.refresh_from_db()
        self.assertEqual('L改名', site.name)
        self.assertEqual(['本机标签'], site.tags)

    def test_card_renders_tags_for_search_and_chips(self):
        NavSite.objects.create(name='C', url='https://c.example', category='自定义',
                               description='desc', tags=['设计素材'])
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        # data-tags 用 JSON 数组(2026-10-16 起):空格分隔无法表示含空格标签("设计 素材"),
        # 单引号包属性 + json_attr 过滤器序列化,前端 JSON.parse
        self.assertIn("""data-tags='["设计素材"]'""", html)
        self.assertIn('#设计素材', html)          # data-search 带 #标签:顶栏搜索框即可按标签过滤
        self.assertIn('site-tagchip', html)
        self.assertIn('data-tag="设计素材"', html)


class NavTagCloudTests(TestCase):
    """标签云面板(2000 站主导航形态):多选 AND 过滤 + 搜索框拆词 AND 组合;data-tags JSON 化。

    行为契约(2026-10-16 标签升主导航改造时锁定,防回归):
    - 卡片 data-tags 是 JSON 数组(空格分隔无法表示含空格标签)
    - 过滤条件 = 搜索词(逐词 AND) + 已选标签(数组成员精确匹配,相互 AND),两者再 AND
    - 标签用独立状态 navSelectedTags,不再"填进搜索框"(旧 navTagFill 通道已废弃)
    - 面板打开时按存活标签自洁,剪掉随卡片删除而绝迹的选中标签
    """

    def setUp(self):
        from .views import _seed_nav_sites
        _seed_nav_sites()

    def _html(self):
        return self.client.get(reverse('nav_sites')).content.decode('utf-8')

    def _js(self):
        return _stars_js()

    def test_card_data_tags_is_json_array(self):
        """含空格标签必须原样保住(旧空格分隔会把它拆成两个标签)。"""
        NavSite.objects.create(name='C', url='https://c.example', category='自定义',
                               tags=['设计 素材', '免费'])
        html = self._html()
        self.assertIn("""data-tags='["设计 素材","免费"]'""", html)

    def test_page_renders_tag_cloud_panel(self):
        html = self._html()
        for frag in ('id="navTagCloudList"', 'id="navTagSelCount"', 'id="navTagClearBtn"',
                     'id="navTagFilterMenu"', 'id="navTagFilterBtn"',
                     'data-bs-auto-close="outside"'):
            self.assertIn(frag, html)
        self.assertIn('多选 = 同时满足', html)

    def test_cloud_functions_and_state_exist(self):
        js = self._js()
        for frag in ('const navSelectedTags = new Set();', 'function navTagToggle(t)',
                     'function navTagClear()', 'function navTagCloudData()',
                     'function navTagCloudRender()', 'function navTagCloudSync()'):
            self.assertIn(frag, js)

    def test_filter_combines_search_words_and_selected_tags(self):
        """组合过滤核心:搜索词 AND 已选标签,任一非空即进入过滤态。"""
        js = self._js()
        self.assertIn('const filtering = words.length > 0 || sel.length > 0;', js)
        self.assertIn("$('.nav-hub').toggleClass('searching', filtering);", js)
        self.assertIn('navFilterHits(idx.items, words[w]', js)
        self.assertIn('if (!hits) hits = new Array(idx.items.length).fill(true);', js)
        self.assertIn('if (hits[i] && idx.items[i].tags.indexOf(tag) < 0) hits[i] = false;', js)
        self.assertIn('const noHit = filtering && visible === 0;', js)
        self.assertIn("$('#navNoResult').toggleClass('d-none', !noHit);", js)

    def test_search_words_are_split_with_and(self):
        js = self._js()
        self.assertIn('const words = q ? q.split(/\\s+/).filter(Boolean) : [];', js)

    def test_index_parses_tags_json(self):
        js = self._js()
        self.assertIn("tags = JSON.parse(this.getAttribute('data-tags') || '[]');", js)

    def test_legacy_fill_channel_removed(self):
        """旧通道(navTagFill 填搜索框 / navRenderTagMenu 下拉)必须彻底移除,别留两套。"""
        js = self._js()
        self.assertNotIn('navTagFill', js)
        self.assertNotIn('navRenderTagMenu', js)

    def test_tag_cloud_self_cleans_stale_selection(self):
        js = self._js()
        self.assertIn('navSelectedTags.forEach(function(t) { if (!alive.has(t)) { navSelectedTags.delete(t); pruned = true; } });', js)
        self.assertIn('if (pruned) navApplyFilter();', js)

    def test_tag_cloud_css_and_toggle_binding(self):
        js = self._js()
        css = static_text('css/nav-sites.css')
        self.assertIn('.tagcloud-item.on { background: var(--nav-accent, #B23A2B);', css)
        self.assertIn("$('#navTagFilterMenu').on('show.bs.dropdown', navTagCloudRender);", js)
        self.assertIn("$('#navTagClearBtn').on('click', function(e) { e.stopPropagation(); navTagClear(); });", js)
        # 顶栏按钮有选中时亮起:关掉面板也看得见过滤生效中
        self.assertIn("$('#navTagFilterBtn').toggleClass('btn-primary', !!n).toggleClass('btn-outline-secondary', !n);", js)

    def test_dropdown_shim_fires_show_event(self):
        """标签云面板靠 'show.bs.dropdown' 懒渲染 → shim 的 dropdown 必须派发该事件。

        2026-10-16 真实浏览器实测踩到:shim 的 toggleDropdown 只切 .show class、不派发任何事件,
        面板永远空白(而所有字符串契约断言照样全绿)。Modal/Offcanvas 本来就派发,dropdown 是漏的。
        """
        import os
        base = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        with open(os.path.join(base, 'nav', 'static', 'bootstrap-shim.js'), encoding='utf-8') as f:
            src = f.read()
        seg = src[src.index('function toggleDropdown'):]
        seg = seg[:seg.index('/* ---------- Offcanvas')]
        self.assertIn("uiFire(menu, 'show.bs.dropdown')", seg)
        self.assertIn("uiFire(menu, 'shown.bs.dropdown')", seg)
        # 必须"打开前"派发(在加 .show 之前),否则懒渲染拿到的还是旧状态
        self.assertLess(seg.index("uiFire(menu, 'show.bs.dropdown')"),
                        seg.index('menu.classList.toggle'))


class NavFilterIndexTests(TestCase):
    """站内过滤索引化(2000 站性能地基):内存索引 + 纯命中函数 + 差异写 DOM。

    行为契约(2026-10-16 索引化改造时锁定,防回归):
    - 过滤前拍内联样式快照,清空原样还原(2026-10-04 清空全白 bug 的防护不许丢)
    - 索引失效 = 数量 + 元素身份双重校验(只比数量会漏"删1增1/编辑换节点")
    - navFilterHits 是纯函数,不碰 DOM
    """

    def _page(self):
        return _stars_js()

    def test_index_functions_exist(self):
        html = self._page()
        for frag in ('function navFilterQuery()', 'function navFilterHits(items, q, opts)',
                     'function navBuildIndex()', 'function navFilterIndex()',
                     'function navApplyFilter()', 'let navIdx = null;'):
            self.assertIn(frag, html)

    def test_search_filter_is_frame_coalesced(self):
        """连续按键按帧合并过滤;正则只编译一次;单卡高亮重置不再扫全页。"""
        html = self._page()
        for frag in ('function navScheduleFilter()', 'function navFlushFilter()',
                     'navFilterRaf', 'requestAnimationFrame',
                     'const pinyinOn = navPinyinEnabled();', 'const wordsRe =',
                     'navHighlightCard(it.el, wordsRe)', 'navScheduleFilter();',
                     "root.matches('[data-site-item]')"):
            self.assertIn(frag, html)

    def test_search_highlight_and_empty_recs_contract(self):
        """搜索命中高亮 + 空态推荐(2026-11-19 复核确认早已实现,补断言锁住,防改样式顺手删掉)。

        高亮在 stars-filter.js(nav-search.js 的 highlight 是下拉选中态,不是关键词标记);
        空态推荐同样在 stars-filter.js,挂到模板 #navNoResultRecs。
        """
        js = self._page()
        for frag in ("mark.className = 'nav-search-mark'",
                     "document.createElement('mark')",
                     'function navHighlightCard(card, re)',
                     "'.site-title', '.site-meta', '.site-desc', '.site-url', '.site-tagchip'",
                     'function navEmptyRecs()', 'function navRenderEmptyRecs(show)',
                     'navRenderEmptyRecs(noHit)'):
            self.assertIn(frag, js)
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        self.assertIn('id="navNoResultRecs"', html)
        css = static_text('css/nav-sites.css')
        for frag in ('.nav-search-mark', '.nav-empty-rec'):
            self.assertIn(frag, css)

    def test_snapshot_restore_contract(self):
        """快照还原契约:Map 按元素记录、清空 forEach 还原后释放,不许改回 :visible 判断。"""
        html = self._page()
        self.assertIn('navApplyFilter.snap = new Map();', html)
        self.assertIn('navApplyFilter.snap.set(this, this.style.display', html)
        self.assertIn('navApplyFilter.snap.forEach(function(val, el) { el.style.display = val; });', html)
        self.assertIn('navApplyFilter.snap = null;', html)
        # 2026-10-04 bug 防护注释必须保留(提醒后来者别用 :visible 做恢复判断)
        self.assertIn('2026-10-04', html)
        self.assertIn('清空恢复不能靠 :visible 判断', html)

    def test_index_invalidation_checks_node_identity(self):
        """失效校验必须身份比对:数量不变但节点被替换(删1增1/编辑换节点)时也要重建。

        2026-11-27 起改为「元素 → 条目 Map + 所在行(parentElement)」双重比对:
        同量同节点只是行内先后变了(排序),不能算失效,否则 originalIndex 会按新顺序重算,
        「恢复默认顺序」就失效了;节点被换掉则 Map 查不到,照样重建。
        """
        html = self._page()
        self.assertIn('const cur = document.querySelectorAll', html)
        self.assertIn('const it = navIdx.elItem.get(cur[i]);', html)
        self.assertIn('if (!it || it.parent !== cur[i].parentElement) same = false;', html)
        self.assertIn('elItem.set(this, item)', html)   # 建索引时存元素身份
        self.assertIn('elItem: elItem}', html)

    def test_site_sort_is_index_backed_not_quadratic(self):
        """排序比较器只许读预建 Map,不许每次比较都全量查索引(2026-11-27 性能改造的守卫)。

        背景:旧实现 navSortCards → navIdxItem → navFilterIndex()(全文档 querySelectorAll +
        逐节点身份比对)+ items.find() 线性查找,1500 站一次整表排序 2.8 秒、2400 站 5.8 秒。
        改造后:索引本身带 元素→条目 Map;顺序没变就零 DOM 操作;真要挪动只一次性 DocumentFragment。
        """
        html = self._page()
        for frag in ('function navSortKeyMap()', 'return navFilterIndex().elItem;',
                     'NAV_SORT_COLLATOR.compare(ia.name, ib.name)',
                     'if (!changed) return;', 'this.appendChild(frag);'):
            self.assertIn(frag, html)
        seg = html[html.index('function navSortCards'):html.index('window.navApplySiteSort')]
        self.assertNotIn('navFilterIndex()', seg)   # 比较器里不许再碰索引

    def test_diff_write_and_group_visibility(self):
        html = self._page()
        self.assertIn('if (it.el.style.display !== want) it.el.style.display = want;', html)
        self.assertIn('function applyGroup(list)', html)
        self.assertIn('applyGroup(idx.subs);', html)
        self.assertIn('applyGroup(idx.cats);', html)

    def test_searching_flag_and_no_result(self):
        html = self._page()
        # 2026-10-16 标签云升级后:过滤态 = 有搜索词 或 有已选标签,不再是 !!q
        self.assertIn("$('.nav-hub').toggleClass('searching', filtering)", html)
        self.assertIn("const noHit = filtering && visible === 0;", html)
        self.assertIn("$('#navNoResult').toggleClass('d-none', !noHit);", html)

    def test_hits_is_pure_function(self):
        """navFilterHits 函数体不许碰 DOM(document/$ 只允许出现在它之外的函数里)。"""
        html = self._page()
        seg = html[html.index('function navFilterHits(items, q, opts)'):]
        seg = seg[:seg.index('function navBuildIndex()')]
        body = seg[seg.index('{'):]
        self.assertNotIn('document.', body)
        self.assertNotIn('$(', body)
        self.assertIn('hay.indexOf(q)', body)


class NavArchiveTests(TestCase):
    """休眠(2026-10-30 点单):"删之前先收起来"。状态只是 NavSite.archived_at 一个字段,
    切它不许动任何其他数据;休眠站退出分类与一切派生数据(测活候选/站点映射),
    但仍在库里、仍计入顶栏「共 N 个站点」,并随导出 JSON v10 一起走(否则换机即复活)。"""

    def setUp(self):
        NavSite.objects.all().delete()
        self.keep = NavSite.objects.create(name='常逛站', url='https://keep.example', category='AI')
        self.slow = NavSite.objects.create(
            name='沉睡站', url='https://sleep.example', category='AI', subcat='工具',
            description='很久没点了', click_count=9, order=3, tags=['素材'],
            children=[{'name': '文档', 'url': 'https://sleep.example/doc'}],
            alternates=[{'name': '备用', 'url': 'https://sleep.example/bak'}])

    def _post(self, payload, name='api_nav_archive'):
        return self.client.post(reverse(name), data=json.dumps(payload),
                                content_type='application/json')

    def _island(self, html, el_id):
        m = re.search(r'<script id="%s" type="application/json">(.*?)</script>' % el_id, html, re.S)
        return json.loads(m.group(1)) if m else {}

    def test_archive_hides_the_card_and_every_derived_list(self):
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        self.assertIn('data-url="https://sleep.example"', html)      # 改前:卡片在分类里
        self.assertEqual(200, self._post({'id': self.slow.id, 'on': True}).status_code)
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        # 归档清单段自身按新面板契约渲染 data-id/data-url/data-name/data-cat;
        # 主列表隐藏断言剔除该段,只查分类主区(派生数据仍由下方两个 island 断言兜底)
        arch_start = html.find('<div id="navArchiveList">')
        html_main = html[:arch_start] if arch_start >= 0 else html
        self.assertNotIn('data-url="https://sleep.example"', html_main)   # 主列表不再渲染这张卡
        # 派生数据一并拿不到它:测活"填入该大类网址"与"加入备用"的候选里都没有
        idx = self.client.get(reverse('api_nav_link_index')).json()
        self.assertNotIn('sleep.example', json.dumps(idx['catUrls'], ensure_ascii=False))
        self.assertNotIn('sleep.example', json.dumps(idx['siteMap'], ensure_ascii=False))
        # 但站还在,顶栏计数仍算它(用户拍板:含休眠,括号里注明)
        self.assertIn('休眠中（1）', html)   # 2026-11-14:emoji 换成线框图标
        self.assertIn('含休眠 1', html)
        self.assertIn('id="navArchiveList"', html)
        self.assertIn('data-arch-search', html)
        self.assertEqual(2, NavSite.objects.count())

    def test_archive_only_touches_the_archive_field(self):
        from django.utils import timezone
        fields = ('name', 'url', 'category', 'subcat', 'description', 'site_title', 'favicon',
                  'icon_text', 'icon_color', 'icon_size', 'children', 'alternates', 'tags',
                  'order', 'is_builtin', 'click_count', 'last_check_at', 'last_check_ok',
                  'last_check_note', 'created_at')
        NavSite.objects.filter(pk=self.slow.pk).update(
            last_check_at=timezone.now(), last_check_ok=False, last_check_note='HTTP 404')
        before = {f: getattr(NavSite.objects.get(pk=self.slow.pk), f) for f in fields}
        self._post({'id': self.slow.id, 'on': True})
        after = {f: getattr(NavSite.objects.get(pk=self.slow.pk), f) for f in fields}
        self.assertEqual(before, after, '休眠只该改 archived_at,别的字段一个不许动')
        self.assertIsNotNone(NavSite.objects.get(pk=self.slow.pk).archived_at)

    def test_wake_puts_it_back_in_the_same_category(self):
        self._post({'id': self.slow.id, 'on': True})
        self._post({'id': self.slow.id, 'on': False})
        obj = NavSite.objects.get(pk=self.slow.pk)
        self.assertIsNone(obj.archived_at)
        self.assertFalse(obj.is_archived)
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        self.assertIn('data-url="https://sleep.example"', html)
        self.assertNotIn('休眠中（1）', html)

    def test_api_guards(self):
        self.assertEqual(400, self._post({'id': 'abc'}).status_code)
        self.assertEqual(404, self._post({'id': 999999}).status_code)
        self.assertEqual(405, self.client.get(reverse('api_nav_archive')).status_code)
        # on 缺省 = 休眠(前端只有唤醒才显式发 on:false)
        self._post({'id': self.slow.id})
        self.assertTrue(NavSite.objects.get(pk=self.slow.pk).is_archived)

    def test_export_carries_archive_state_and_legacy_file_keeps_it(self):
        self._post({'id': self.slow.id, 'on': True})
        payload = json.loads(self.client.get(reverse('nav_export')).content)
        item = next(s for s in payload['sites'] if s['url'] == 'https://sleep.example')
        self.assertTrue(item['archived'], '导出的休眠站必须带上休眠时间')
        # 换机:文件回来时休眠态一起回来
        NavSite.objects.filter(url='https://sleep.example').update(archived_at=None)
        self.client.post(reverse('nav_import'), {'nav_file': SimpleUploadedFile(
            'nav.json', json.dumps(payload, ensure_ascii=False).encode('utf-8'),
            content_type='application/json')})
        self.assertTrue(NavSite.objects.get(url='https://sleep.example').is_archived)
        # v9 及更早的文件没有 archived 键:不许把本机休眠状态洗成"没休眠"
        legacy = {'format': 'pinsflora-nav', 'version': 9, 'sites': [
            {'name': '沉睡站改名', 'url': 'https://sleep.example', 'category': 'AI'}]}
        self.client.post(reverse('nav_import'), {'nav_file': SimpleUploadedFile(
            'old.json', json.dumps(legacy, ensure_ascii=False).encode('utf-8'),
            content_type='application/json')})
        obj = NavSite.objects.get(url='https://sleep.example')
        self.assertEqual('沉睡站改名', obj.name)          # 文件里有的键照常更新
        self.assertTrue(obj.is_archived, '旧文件缺 archived 键不得唤醒本机已休眠的站')

    def test_delete_undo_keeps_archive_state(self):
        self._post({'id': self.slow.id, 'on': True})
        site = json.loads(self._post({'id': self.slow.id}, name='nav_delete').content)['site']
        self.assertTrue(site['archived'])
        self.assertEqual(200, self._post({'site': site}, name='nav_restore').status_code)
        self.assertTrue(NavSite.objects.get(url='https://sleep.example').is_archived)

    def test_saved_site_order_does_not_wipe_archived_order(self):
        """保存排序只提交页面 DOM 里的卡片:休眠站不在 DOM,不许被顺手清掉 order。"""
        self._post({'id': self.slow.id, 'on': True})
        self._post({'order': [self.keep.id]}, name='nav_site_order')
        self.assertEqual(3, NavSite.objects.get(pk=self.slow.pk).order)

    def test_batch_archive_and_unarchive(self):
        r = json.loads(self._post({'action': 'archive', 'ids': [self.slow.id, self.keep.id]},
                                  name='api_nav_batch').content)
        self.assertEqual({'status': 'ok', 'updated': 2, 'archived': True}, r)
        self.assertEqual(2, NavSite.objects.filter(archived_at__isnull=False).count())
        r = json.loads(self._post({'action': 'unarchive', 'ids': [self.keep.id]},
                                  name='api_nav_batch').content)
        self.assertTrue(r['status'] == 'ok' and not NavSite.objects.get(pk=self.keep.pk).is_archived)
        self.assertTrue(NavSite.objects.get(pk=self.slow.pk).is_archived)

    def test_frontend_contract(self):
        # 先休眠一条:休眠行是 {% for %} 渲染的,库里没有休眠站时页面只有 {% empty %} 提示
        self._post({'id': self.slow.id, 'on': True})
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        m = re.search(r'<script id="navHealthUrls" type="application/json">(.*?)</script>', html, re.S)
        self.assertIn('"archive": "%s"' % reverse('api_nav_archive'), m.group(1))
        for frag in ('id="navArchiveWrap"', 'id="navArchiveQ"', 'arch-wake', 'navArchiveTitle',
                     '沉睡站', '唤醒'):
            self.assertIn(frag, html, frag)
        js = _health_js()
        for frag in ('HEALTH_URLS.archive', 'function mpArchive', 'function archiveReq',
                     'function archiveAddRow', 'function archiveRemoveRow',
                     'function archiveCountPaint', 'function archiveFilterApply',
                     'function archiveUiSync', 'window.navArchiveUiSync',
                     'window.navArchiveUiQueue', 'window.navRefreshCard',
                     'data: JSON.stringify({id: id, on: on})',
                     "mp-arch", "label: navTr('tidy.undo', '撤销')", "#navArchiveWrap", '已休眠', '不是删除'):
            self.assertIn(frag, js, frag)
        cb = static_text('js/card-menu.js')
        for frag in ("item('hide'", 'fa-eye-slash', 'function ownerHide',
                     '/api/nav/archive/', 'on: true', 'on: false',
                     'window.navCardTake', 'window.navCardPutBack',
                     'window.navArchiveUiSync', 'window.navBumpCatCount'):
            self.assertIn(frag, cb, frag)
        self.assertIn('window.navBumpCatCount = navBumpCatCount', static_text('js/nav-sites.js'))
        bjs = _batch_js()
        for frag in ("action: 'archive'", 'navMsGoArch', '已休眠 '):
            self.assertIn(frag, bjs, frag)


class NavCategoryRenameTests(TestCase):
    """分类改名(2026-11-10):分类在库里是"站点字符串 + 排序表一行",改名必须两处同步。

    只改 NavSite 会留下指向旧名的空排序记录,只改 NavCategory 会让站点漂成新分类。
    """

    def setUp(self):
        from .views import _seed_nav_sites
        from .models import NavSite
        _seed_nav_sites()
        # 改名/重名判定需要两个分类:内置 + 用户自建
        NavSite.objects.create(name='我的收藏', url='https://mine.example', category='我的收藏')


    def _categories(self):
        page = self.client.get(reverse('nav_sites'))
        self.assertEqual(200, page.status_code)
        return [g['category'] for g in page.context['groups']]

    def test_rename_moves_sites_and_order_row(self):
        from .models import NavCategory, NavSite
        before = NavSite.objects.filter(category='内置网站').count()
        self.assertGreater(before, 0)
        resp = self._post_json('nav_category_rename', {'old': '内置网站', 'new': '内置网站X'})
        self.assertEqual(200, resp.status_code)
        self.assertEqual(before, NavSite.objects.filter(category='内置网站X').count())
        self.assertEqual(0, NavSite.objects.filter(category='内置网站').count())
        self.assertFalse(NavCategory.objects.filter(name='内置网站').exists())
        self.assertIn('内置网站X', self._categories())
        self.assertNotIn('内置网站', self._categories())

    def test_rename_keeps_order_and_hidden(self):
        from .models import NavCategory
        self._post_json('nav_category_order', {'order': [{'name': '内置网站', 'hidden': True},
                                                        {'name': '我的收藏', 'hidden': False}]})
        self._post_json('nav_category_rename', {'old': '内置网站', 'new': '内置网站X'})
        row = NavCategory.objects.get(name='内置网站X')
        self.assertTrue(row.hidden)
        self.assertEqual(0, row.order)

    def test_rename_rejects_duplicate_and_empty(self):
        self.assertEqual(409, self._post_json('nav_category_rename',
                                              {'old': '我的收藏', 'new': '内置网站'}).status_code)
        self.assertEqual(400, self._post_json('nav_category_rename',
                                             {'old': '我的收藏', 'new': '  '}).status_code)
        self.assertEqual(400, self._post_json('nav_category_rename', {'new': '甲'}).status_code)

    def test_rename_to_same_name_is_noop(self):
        from .models import NavSite
        before = NavSite.objects.filter(category='我的收藏').count()
        self.assertEqual(200, self._post_json('nav_category_rename',
                                              {'old': '我的收藏', 'new': '我的收藏'}).status_code)
        self.assertEqual(before, NavSite.objects.filter(category='我的收藏').count())


class NavSubcatRenameTests(TestCase):
    """二级 / 三级分类改名:只改 subcat,不动 category / 排序 / 显隐。"""

    def setUp(self):
        NavSite.objects.create(name='直属', url='https://a.example', category='C', subcat='P')
        NavSite.objects.create(name='子一', url='https://b.example', category='C', subcat='P / L1')
        NavSite.objects.create(name='子二', url='https://c.example', category='C', subcat='P > L2')
        NavSite.objects.create(name='旁支', url='https://d.example', category='C', subcat='Other / L1')
        NavSite.objects.create(name='别类', url='https://e.example', category='D', subcat='P / L1')

    def _post(self, payload):
        return self.client.post(reverse('nav_subcat_rename'), data=json.dumps(payload),
                                content_type='application/json')

    def test_rename_parent_moves_direct_and_children(self):
        resp = self._post({'category': 'C', 'level': 2, 'parent': 'P', 'new': 'Q'})
        self.assertEqual(200, resp.status_code)
        self.assertEqual(
            ['Q', 'Q / L1', 'Q / L2', 'Other / L1'],
            list(NavSite.objects.filter(category='C').order_by('pk').values_list('subcat', flat=True)))
        self.assertEqual('P / L1', NavSite.objects.get(category='D', name='别类').subcat)

    def test_rename_leaf_only_touches_exact_child(self):
        resp = self._post({'category': 'C', 'level': 3, 'parent': 'P', 'leaf': 'L1', 'new': 'M'})
        self.assertEqual(200, resp.status_code)
        self.assertEqual('P', NavSite.objects.get(name='直属').subcat)
        self.assertEqual('P / M', NavSite.objects.get(name='子一').subcat)
        self.assertEqual('P > L2', NavSite.objects.get(name='子二').subcat)
        self.assertEqual('Other / L1', NavSite.objects.get(name='旁支').subcat)

    def test_rename_rejects_duplicate_and_empty(self):
        NavSite.objects.create(name='占位', url='https://f.example', category='C', subcat='Q / X')
        self.assertEqual(409, self._post({'category': 'C', 'level': 2, 'parent': 'P', 'new': 'Q'}).status_code)
        self.assertEqual(409, self._post({'category': 'C', 'level': 3, 'parent': 'P', 'leaf': 'L1',
                                          'new': 'L2'}).status_code)
        self.assertEqual(400, self._post({'category': 'C', 'level': 2, 'parent': 'P', 'new': ' '}).status_code)
        self.assertEqual(404, self._post({'category': 'C', 'level': 2, 'parent': 'Nope', 'new': 'X'}).status_code)

    def test_rename_to_same_is_noop_and_keeps_other_separator(self):
        self.assertEqual(200, self._post({'category': 'C', 'level': 3, 'parent': 'P',
                                          'leaf': 'L2', 'new': 'L2'}).status_code)
        self.assertEqual('P > L2', NavSite.objects.get(name='子二').subcat)


class NavContextMenuContractTests(SimpleTestCase):
    """卡片右键菜单(2026-11-10 起;2026-11-13 收口成唯一一套 card-menu.js)。

    约定:动作复用现有 .site-edit / .site-del 的 click 处理器,不另写一套编辑/删除逻辑;
    不允许用原生 confirm/alert(全站已下线),删除确认仍走既有 navConfirm。
    ⚠️ 不许第二套右键菜单:nav-sites.js 的 .nav-ctx 曾和 card-menu.js 同时绑 contextmenu,
    右键会在同一位置叠两层菜单(2026-11-13 实测),所以这里反过来断言它不存在。
    """

    def test_js_binds_contextmenu_on_cards(self):
        js = static_text('js/card-menu.js')
        self.assertIn("'contextmenu'", js)
        self.assertIn("'[data-site-item]'", js)

    def test_only_one_context_menu_implementation(self):
        js = static_text('js/nav-sites.js')
        self.assertNotIn('navCtxOpen', js)
        self.assertNotIn("$('.nav-hub').on('contextmenu'", js)
        css = static_text('css/nav-sites.css')
        self.assertNotIn('.nav-ctx {', css)

    def test_menu_items_reuse_existing_buttons(self):
        js = static_text('js/card-menu.js')
        self.assertIn(".site-edit", js)
        self.assertIn(".site-del", js)
        self.assertIn('navigator.clipboard', js)
        self.assertIn("item('open'", js)   # 打开链接:旧菜单有,新菜单不能漏

    def test_menu_is_keyboard_operable(self):
        js = static_text('js/card-menu.js')
        self.assertIn("e.key === 'ArrowDown'", js)
        self.assertIn("e.key === 'ArrowUp'", js)
        self.assertIn("e.key === 'Escape'", js)

    def test_touch_long_press_does_not_open_the_card(self):
        """长按弹菜单后松手会补发一次 click,不拦就会顺手打开站点。"""
        js = static_text('js/card-menu.js')
        self.assertIn('swallowClick', js)
        self.assertIn('stopPropagation', js)

    def test_no_native_dialog_in_menu(self):
        js = static_text('js/card-menu.js')
        self.assertNotIn("confirm('", js)
        self.assertNotIn('alert(', js)

    def test_css_defines_menu_layer(self):
        css = static_text('css/nav-sites.css')
        self.assertIn('.card-menu {', css)
        self.assertIn('.card-menu.show', css)
        self.assertIn('max-height: calc(100vh - 16px)', css)


class NavSearchBangContractTests(SimpleTestCase):
    """搜索前缀(2026-11-10):/g 关键词、!bd 关键词直接换引擎,不改用户已选引擎。"""

    def test_js_parses_bang_prefix(self):
        js = static_text('js/nav-sites.js')
        self.assertIn('NAV_BANG_ALIAS', js)
        self.assertIn('navBangParse', js)
        self.assertIn('navBangResolve', js)

    def test_unknown_alias_falls_back_to_plain_query(self):
        js = static_text('js/nav-sites.js')
        self.assertIn('return hit ? { url: hit.url, q: m[2].trim() } : null', js)

    def test_bang_does_not_overwrite_selected_engine(self):
        js = static_text('js/nav-sites.js')
        # 提交时才解析,且 localStorage 存的仍是下拉里的引擎
        self.assertIn("localStorage.setItem('navSearchEngine', $engineSel.val())", js)
        self.assertIn('const bang = navBangParse(typed)', js)

    def test_slash_focus_and_escape_clear(self):
        js = static_text('js/nav-sites.js')
        self.assertIn("e.key !== '/'", js)
        self.assertIn("e.key === 'Escape'", js)


class NavStatusDotTests(TestCase):
    """站点状态点(2026-11-10):只有体检过的站点才出现圆点,没测过不渲染灰点。"""

    def setUp(self):
        from .views import _seed_nav_sites
        _seed_nav_sites()

    def _html(self):
        resp = self.client.get(reverse('nav_sites'))
        self.assertEqual(200, resp.status_code)
        return resp.content.decode('utf-8')

    def test_dot_hidden_when_never_checked(self):
        from .models import NavSite
        NavSite.objects.update(last_check_at=None, last_check_ok=None, last_check_note='',
                               last_check_code=None, last_check_ms=None)
        self.assertNotIn('site-dot', self._html())

    def test_dot_ok_after_check(self):
        from django.utils import timezone
        from .models import NavSite
        site = NavSite.objects.filter(category='搜索引擎').first() or NavSite.objects.first()
        site.last_check_at = timezone.now()
        site.last_check_ok = True
        site.last_check_code = 200
        site.last_check_ms = 320
        site.save(update_fields=['last_check_at', 'last_check_ok', 'last_check_code', 'last_check_ms'])
        html = self._html()
        self.assertIn('site-dot dot-ok', html)
        self.assertIn('HTTP 200', html)

    def test_dot_warn_for_slow_and_fail_for_broken(self):
        from django.utils import timezone
        from .models import NavSite
        slow = NavSite.objects.first()
        slow.last_check_at = timezone.now()
        slow.last_check_ok = True
        slow.last_check_ms = 4200
        slow.save(update_fields=['last_check_at', 'last_check_ok', 'last_check_ms'])
        self.assertIn('site-dot dot-warn', self._html())

        broken = NavSite.objects.exclude(pk=slow.pk).first()
        broken.last_check_at = timezone.now()
        broken.last_check_ok = False
        broken.last_check_note = 'HTTP 502'
        broken.save(update_fields=['last_check_at', 'last_check_ok', 'last_check_note'])
        # 2026-11-14:打不开的卡片不再画状态点 —— 右侧已经有「打不开」胶囊,
        # 红点+黄点同时出现会挤在标题上(用户截图反馈)。
        self.assertNotIn('site-dot dot-fail', self._html())
        self.assertIn('site-check-bad', self._html())


class NavInlineSiteSortContractTests(TestCase):
    """阶段二:分类「···」 -> 就地组内排序，不打开设置抽屉，只提交当前显示组。"""

    def setUp(self):
        from .views import _seed_nav_sites
        _seed_nav_sites()

    def test_category_menu_has_sort_entry_and_script(self):
        html = cached_owner_page_html()
        self.assertIn('data-cat-act="sort"', html)
        self.assertIn('排序本分类站点', html)
        self.assertIn('js/nav-site-sort.js', html)
        # 分类标题旁直接露拖拽按钮(访客态不渲染)
        self.assertIn('nav-cat-sort', html)
        self.assertIn('排序这个分类', html)
        guest = cached_guest_page_html()
        self.assertNotIn('nav-cat-sort', guest)

    def test_js_contract_is_group_scoped_and_lazy_aware(self):
        js = static_text('js/nav-site-sort.js')
        for frag in ('site-sort-on', 'function groupsIn',
                     'function subcatOf', 'window.navLazy.loadCategory',
                     'data: JSON.stringify({ category: cat, subcat: subcat, order: ids })',
                     'ORDER_MAX = 500', 'site-sort-drop-before',
                     'site-sort-focus', 'state.single = entries.length === 1;',
                     'if (!state.dragged || state.single) return;',
                     '只整理当前分类，其他区域已锁定',
                     'function startPointerDrag', "e.pointerType === 'mouse'",
                     'elementFromPoint', 'onPointerCancel', 'clearViewFilters',
                     'window.navClearFilters'):
            self.assertIn(frag, js, frag)
        self.assertIn('window.navClearFilters = navClearFilters;', static_text('js/stars-filter.js'))

    def test_js_is_wired_from_category_menu(self):
        js = static_text('js/nav-sites.js')
        self.assertIn("if (act === 'sort')", js)
        self.assertIn('window.navSiteSort.begin(cat)', js)

    def test_css_has_sortbar_and_drag_affordance(self):
        css = static_text('css/nav-sites.css')
        for frag in ('.nav-site-sortbar', '.nav-cat.site-sort-on',
                     '.site-sort-grip', 'site-sort-drop-before',
                     'body.site-sort-focus .nav-hub #navGroups > .nav-cat:not(.site-sort-on)',
                     'touch-action: none', '(pointer: coarse)'):
            self.assertIn(frag, css, frag)

    def test_exit_clears_body_classes_with_separate_tokens(self):
        """2026-12-19: classList.remove 传了含空格的多类名会抛 DOMException,
        点击「完成」在清空 state/syncToggle 前中断,按钮永远卡在「完成」。"""
        js = static_text('js/nav-site-sort.js')
        self.assertIn("document.body.classList.remove('site-sort-crosscat', 'site-sort-focus');", js)
        self.assertNotIn("classList.remove('site-sort-crosscat site-sort-focus'", js)
        self.assertEqual([], self._space_classlist_tokens(js))
        # 退出流程必须走完全部清理并复位视图条按钮
        exit_block = js.split('function exit(flush) {', 1)[1].split('function restoreRow', 1)[0]
        for frag in ('state.entries = []', 'syncToggle(false)',
                     "hub.removeEventListener('click', clickHandler, true)",
                     "document.body.classList.remove('site-sort-crosscat', 'site-sort-focus')"):
            self.assertIn(frag, exit_block, frag)

    @staticmethod
    def _space_classlist_tokens(js):
        import re
        return re.findall(r'''classList\.(?:add|remove|toggle)\(['"][^'"]*\s[^'"]*['"]''', js)

    def test_desktop_subpage_and_fold_affordances_are_subtle(self):
        css = static_text('css/nav-sites.css')
        # 电脑端子页入口收成灰色小字标签,不再每张卡顶一颗紫色胶囊
        sub_block = css.split('电脑端子页入口收成低对比小字标签', 1)[1][:900]
        for frag in ('.site-sub-btn', 'min-height: 24px', 'background: transparent',
                     'color: var(--bs-secondary-color)', 'opacity: .68'):
            self.assertIn(frag, sub_block, frag)
        # 触屏/手机仍保留 34px 可点高度与品牌色
        touch_block = css.split('手机/触屏:所有子页入口', 1)[1][:900]
        self.assertIn('.site-sub-btn { min-height: 34px;', touch_block)
        # 桌面目录「全部折叠」只在悬停/聚焦目录时淡入
        self.assertIn('.nav-toc .toc-quick { opacity: 0; pointer-events: none;', css)
        self.assertIn('.nav-toc:hover .toc-quick, .nav-toc:focus-within .toc-quick', css)
        # 抽屉把手收窄、去阴影、低不透明
        rail_block = css.split('.nav-toc-rail {', 1)[1][:700]
        for frag in ('width: 16px', 'height: 44px', 'box-shadow: none', 'opacity: .62'):
            self.assertIn(frag, rail_block, frag)
        # 整理模式拖拽手柄改成低对比小圆点,并允许触屏命中
        grip_block = css.split('.site-sort-grip {', 1)[1][:900]
        for frag in ('width: 16px', 'pointer-events: auto', 'box-shadow: none'):
            self.assertIn(frag, grip_block, frag)


class NavMaintenanceSiteTreeContractTests(TestCase):
    """阶段三:维护 Tab 站点排序从页面 DOM 改为全量树 + 三级级联。"""

    def setUp(self):
        from .views import _seed_nav_sites
        _seed_nav_sites()

    def test_owner_has_three_level_cascade_and_tree_config(self):
        html = cached_owner_page_html()
        for frag in ('id="siteOrderCatSelect"', 'id="siteOrderGroupSelect"',
                     'id="siteOrderLeafSelect"', 'id="siteOrderScopeHint"',
                     'id="siteOrderHiddenTip"', '/api/nav/site-tree/',
                     'js/nav-sites.js'):
            self.assertIn(frag, html, frag)
        self.assertIn('siteTree', html)
        self.assertIn('"siteOrder"', html)

    def test_js_reads_tree_and_saves_exact_group_subcat(self):
        js = static_text('js/nav-sites.js')
        for frag in ('initSiteOrderTree', 'NAV_SITE_URLS.siteTree',
                     'NAV_SITE_URLS.siteOrder', 'siteOrderGroupSelect',
                     'siteOrderLeafSelect', 'subcat: group.subcat',
                     'category: cat.name', 'buildGuestTree'):
            self.assertIn(frag, js, frag)
        # 双端同形：主人读全量树，访客用本机页面 DOM 重建同形状的树。
        self.assertIn('const IS_GUEST = !!window.NAV_GUEST_MODE;', js)
        self.assertIn('if (IS_GUEST) {', js)


class NavDragAutoSaveContractTests(SimpleTestCase):
    """拖拽即存(2026-11-10):松手后自动保存,失败按拖前快照回滚。"""

    def test_js_debounces_and_autosaves(self):
        js = static_text('js/stars-filter.js')
        self.assertIn('navOrderTimer', js)
        self.assertIn('navSaveSiteOrder({ snapshot: navOrderSnapshot })', js)

    def test_manual_savebar_is_gone(self):
        """手动保存条已删:拖拽松手即存,页面里不该再有第二套保存入口。"""
        js = static_text('js/stars-filter.js')
        self.assertNotIn("$('#navSiteOrderSave')", js)
        self.assertNotIn('navSiteOrderBar', js)

    def test_js_rolls_back_on_failure(self):
        js = static_text('js/stars-filter.js')
        self.assertIn('navApplyOrderIds(opts.snapshot)', js)
        self.assertIn('顺序已恢复', js)

    def test_site_order_panel_submits_group_scope(self):
        js = static_text('js/nav-sites.js')
        self.assertIn("data: JSON.stringify({ category: cat.name, subcat: group.subcat, order: ids })", js)
        self.assertIn('initSiteOrderTree', js)
        self.assertNotIn('data: JSON.stringify({ order: allIds })', js)


def _css(rel):
    """读静态 CSS(预编译后,样式断言不能再从页面 HTML 里找)。"""
    return (pathlib.Path(settings.BASE_DIR) / 'nav' / 'static' / rel).read_text(encoding='utf-8')


class NavLazyCategoryBodyTests(TestCase):
    """2026-12-02:大页面首屏只渲染前面的分类，其余分类由 /api/nav/category-body/ 按需返回。"""

    def _sites(self, category, count, subcat=''):
        return [NavSite.objects.create(name=f'{category}-{i}', url=f'https://{category.lower()}-{i}.example',
                                       category=category, subcat=subcat) for i in range(1, count + 1)]

    def test_small_library_keeps_full_render(self):
        self._sites('Alpha', 2)
        self._sites('Beta', 1)
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        self.assertEqual(3, html.count('data-site-item'))
        self.assertNotIn('data-lazy-cat=', html)

    @override_settings(NAV_LAZY_MIN_SITES=5, NAV_LAZY_INITIAL_SITES=3)
    def test_large_library_defers_tail_categories(self):
        self._sites('Alpha', 4)
        self._sites('Beta', 4, subcat='子类')
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        # 首组照常渲染；第二组只留标题/骨架，不输出卡片
        self.assertEqual(4, html.count('data-site-item'))
        self.assertIn('data-lazy-cat="Beta"', html)
        self.assertIn('nav-lazy-skeleton', html)
        # 骨架块里不能提前塞卡片；Beta 的站点名不应出现在首屏 HTML
        lazy_tail = html.split('data-lazy-cat="Beta"', 1)[1]
        self.assertNotIn('Beta-1', lazy_tail)
        # 目录锚点仍然存在，只是卡片延后
        self.assertIn('href="#navSub2_2"', html)
        self.assertIn('api/nav/category-body/', html)

    @override_settings(NAV_LAZY_MIN_SITES=5, NAV_LAZY_INITIAL_SITES=10)
    def test_huge_second_category_is_deferred_even_if_first_is_small(self):
        """首组只有 1 个站、第二组 2000 个时，不能因为首组没吃满预算就把第二组全渲染。"""
        self._sites('Alpha', 1)
        self._sites('Beta', 20)
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        self.assertEqual(1, html.count('data-site-item'))
        self.assertIn('data-lazy-cat="Beta"', html)

    @override_settings(NAV_LAZY_MIN_SITES=5, NAV_LAZY_INITIAL_SITES=10,
                       NAV_LAZY_PREVIEW_SITES=3)
    def test_first_huge_category_renders_only_preview_cards(self):
        """全部 2000 站集中在一个分类时，首屏也不能把整组卡片塞进 HTML。"""
        self._sites('Alpha', 20)
        self._sites('Beta', 1)
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        self.assertEqual(3, html.count('data-site-item'))
        self.assertIn('data-lazy-cat="Alpha"', html)
        self.assertIn('先显示前 3 个', html)
        self.assertIn('正在加载剩余 17 个', html)

    @override_settings(NAV_LAZY_MIN_SITES=5, NAV_LAZY_INITIAL_SITES=10,
                       NAV_LAZY_PREVIEW_SITES=3)
    def test_lazy_preview_hydrates_full_card_fields(self):
        """骨架查询只带分组字段；首屏预览卡必须按 ID 补全，不能在模板里触发 N+1。"""
        sites = [NavSite.objects.create(
            name=f'Alpha-{i}', url=f'https://alpha-{i}.example', category='Alpha',
            description=f'真正的简介 {i}',
            children=[{'name': '子页', 'url': f'https://alpha-{i}.example/sub'}],
            alternates=[{'name': '备用', 'url': f'https://alt-{i}.example'}],
            tags=['标签']) for i in range(1, 7)]
        self._sites('Beta', 1)
        page = self.client.get(reverse('nav_sites'))
        group = next(g for g in page.context['groups'] if g['category'] == 'Alpha')
        self.assertTrue(group['lazy'])
        preview = group['preview_sites']
        self.assertEqual(3, len(preview))
        self.assertEqual(set(), preview[0].get_deferred_fields())
        self.assertEqual('真正的简介 1', preview[0].description)
        self.assertTrue(preview[0].children)
        # 未进首屏的同类站点仍是轻量对象，等分类接口再补
        rest = [s for _subcat, rows in group['items'] for s in rows
                if s.pk not in {p.pk for p in preview}]
        self.assertIn('description', rest[0].get_deferred_fields())

    def test_category_body_returns_same_anchor_shape(self):
        self._sites('Alpha', 1)
        self._sites('Beta', 3, subcat='子类')
        res = self.client.get(reverse('nav_category_body'), {'category': 'Beta', 'no': 2})
        self.assertEqual(200, res.status_code)
        data = res.json()
        self.assertEqual('ok', data['status'])
        self.assertEqual('Beta', data['category'])
        self.assertIn('data-site-item', data['html'])
        # items 首位是「大类直属」空 key，子类在 forloop.counter=2，锚点沿用原页码
        self.assertIn('id="navSub2_2"', data['html'])
        self.assertEqual(3, data['html'].count('data-site-item'))
        self.assertIn('data-sub-act="rename"', data['html'])

    def test_category_body_rejects_guest_when_token_set(self):
        self._sites('Alpha', 1)
        with mock.patch.dict(os.environ, {'NAV_WRITE_TOKEN': 'lazy-test-token'}):
            res = self.client.get(reverse('nav_category_body'), {'category': 'Alpha', 'no': 1})
        self.assertEqual(403, res.status_code)

    def test_category_body_rejects_hidden_category(self):
        self._sites('Alpha', 1)
        NavCategory.objects.create(name='Beta', order=2, hidden=True)
        self._sites('Beta', 1)
        res = self.client.get(reverse('nav_category_body'), {'category': 'Beta', 'no': 2})
        self.assertEqual(404, res.status_code)

    @override_settings(NAV_LAZY_MIN_SITES=5, NAV_LAZY_INITIAL_SITES=3)
    def test_lazy_script_contract(self):
        self._sites('Alpha', 4)
        self._sites('Beta', 4)
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        js = static_text('js/nav-lazy.js')
        self.assertIn('js/nav-lazy.js', html)
        self.assertIn('categoryBody', html)
        self.assertIn('IntersectionObserver', js)
        self.assertIn('ensureAll', js)
        self.assertIn('nav:category-loaded', js)
        stars = static_text('js/stars-filter.js')
        self.assertIn('window.navLazy', stars)
        self.assertIn('window.navSyncStarButtons', stars)

    @override_settings(NAV_LAZY_MIN_SITES=5, NAV_LAZY_INITIAL_SITES=3)
    def test_lazy_skeleton_carries_count_for_height(self):
        """骨架必须带 --lazy-n 并按卡片网格铺出占位(2026-12-23):
        以前单条骨架高度 clamp(...,180px) 封顶,加载完整块替换时下方内容被顶走;
        现在按 --lazy-n 生成卡片占位,高度跟真实卡片一致。"""
        self._sites('Alpha', 4)
        self._sites('Beta', 4)
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        self.assertIn('--lazy-n:', html)
        self.assertIn('nav-lazy-skel-grid', html)
        css = static_text('css/nav-sites.css')
        self.assertIn('.nav-lazy-skel-grid', css)
        self.assertIn('.nav-lazy-skel-card', css)
        self.assertIn('var(--skel-h', css)
        self.assertNotIn('clamp(76px, calc(var(--lazy-n, 8) * 25px), 180px)', css)
        self.assertNotIn('clamp(76px, calc(var(--lazy-n, 8) * 136px), 168px)', css)
        js = static_text('js/nav-lazy.js')
        self.assertIn('buildSkeletonGhosts', js)
        self.assertIn('nav-lazy-skel-card', js)


class NavLinkIndexApiTests(TestCase):
    """2026-12-11: 测活索引(大类网址/子页/网址→站点)从首页内联改为按需接口。

    首页三份 JSON 在 2000 站时约 218KB,只有打开测活弹窗才用得到;
    接口必须与旧内联口径完全一致:备用网址并入大类网址、休眠站不参与、真简介带 d 标记。
    """

    def test_owner_gets_same_derived_data(self):
        site = NavSite.objects.create(
            name='Acme', url='https://acme.example', category='自定义', description='真正的 meta 简介',
            alternates=[{'name': '镜像', 'url': 'https://mirror.example'}],
            children=[{'name': '联系页', 'url': 'https://acme.example/contact'}])
        NavSite.objects.create(name='休眠', url='https://sleep.example', category='自定义',
                               archived_at=timezone.now())
        data = self.client.get(reverse('api_nav_link_index')).json()
        self.assertEqual(['https://acme.example', 'https://mirror.example'], data['catUrls']['自定义'])
        self.assertEqual(['https://acme.example/contact'], data['catChildUrls']['自定义'])
        self.assertEqual({'id': site.pk, 'name': 'Acme', 'd': 1},
                         data['siteMap']['https://acme.example'])
        self.assertNotIn('https://sleep.example', data['siteMap'])

    def test_guest_is_rejected(self):
        with mock.patch.dict(os.environ, {'NAV_WRITE_TOKEN': 'secret'}, clear=False):
            resp = self.client.get(reverse('api_nav_link_index'))
        self.assertEqual(403, resp.status_code)


class SparseOrderTests(TestCase):
    def setUp(self):
        self.cat = '排序测试'
        self.sites = []
        for i in range(4):
            self.sites.append(NavSite.objects.create(
                name='S%d' % i, url='https://s%d.example' % i,
                category=self.cat, subcat='', order=(i + 1) * 1000))

    def _post(self, name, payload):
        return self.client.post(reverse(name), data=json.dumps(payload),
                                content_type='application/json')

    def _orders(self):
        return list(NavSite.objects.filter(category=self.cat)
                    .order_by('order').values_list('name', 'order'))

    def test_pin_top_writes_one_row(self):
        before = dict(NavSite.objects.values_list('name', 'order'))
        resp = self._post('nav_site_pin', {'id': self.sites[-1].pk, 'where': 'top'})
        self.assertEqual(200, resp.status_code)
        self.assertEqual('S3', self._orders()[0][0])
        changed = [n for n, o in NavSite.objects.values_list('name', 'order') if before[n] != o]
        self.assertEqual(['S3'], changed)

    def test_pin_bottom_writes_one_row(self):
        self._post('nav_site_pin', {'id': self.sites[0].pk, 'where': 'bottom'})
        self.assertEqual('S0', self._orders()[-1][0])

    def test_swap_up_swaps_two_rows(self):
        before = dict(NavSite.objects.values_list('name', 'order'))
        resp = self._post('nav_site_swap', {'id': self.sites[2].pk, 'dir': 'up'})
        self.assertEqual(200, resp.status_code)
        self.assertEqual(['S0', 'S2', 'S1', 'S3'], [n for n, _ in self._orders()])
        changed = sorted(n for n, o in NavSite.objects.values_list('name', 'order') if before[n] != o)
        self.assertEqual(['S1', 'S2'], changed)

    def test_swap_at_boundary_is_noop(self):
        resp = self._post('nav_site_swap', {'id': self.sites[0].pk, 'dir': 'up'})
        self.assertEqual(200, resp.status_code)
        self.assertFalse(resp.json()['moved'])
        self.assertEqual(['S0', 'S1', 'S2', 'S3'], [n for n, _ in self._orders()])

    def test_swap_renumbers_when_orders_missing(self):
        NavSite.objects.filter(category=self.cat).update(order=None)
        resp = self._post('nav_site_swap', {'id': self.sites[0].pk, 'dir': 'down'})
        self.assertEqual(200, resp.status_code)
        orders = [o for _, o in self._orders()]
        self.assertEqual(orders, sorted(orders))
        self.assertEqual(4, len(set(orders)))
        self.assertEqual('S1', self._orders()[0][0])

    def test_pin_rejects_unknown_site(self):
        resp = self._post('nav_site_pin', {'id': 999999, 'where': 'top'})
        self.assertEqual(404, resp.status_code)

    def test_pin_renumber_does_not_duplicate_self(self):
        """阈值归一化时，seq 里不能再放一次当前站点，否则「置顶」会落到第二位。"""
        NavSite.objects.filter(category=self.cat).exclude(pk=self.sites[-1].pk).update(
            order=-1_000_000)
        resp = self._post('nav_site_pin', {'id': self.sites[-1].pk, 'where': 'top'})
        self.assertEqual(200, resp.status_code)
        self.assertTrue(resp.json()['renumbered'])
        self.assertEqual(['S3', 'S0', 'S1', 'S2'], [n for n, _ in self._orders()])
        self.assertEqual(4, len(set(o for _, o in self._orders())))

    def test_full_reorder_is_capped(self):
        """整表重排接口只服务小库;超过 500 条必须拒绝,逼前端走菜单。"""
        from .views_nav_base import NAV_SITE_ORDER_MAX
        self.assertLessEqual(NAV_SITE_ORDER_MAX, 500)


class ComposeSubcatTests(SimpleTestCase):
    """二级/三级 → 存储串。"""

    def test_parent_and_leaf_joined(self):
        self.assertEqual('视频 / 图生视频', _compose_nav_subcat('视频', '图生视频'))

    def test_leaf_only_falls_back_to_second_level(self):
        self.assertEqual('图生视频', _compose_nav_subcat('', '图生视频'))

    def test_parent_only_unchanged(self):
        self.assertEqual('视频', _compose_nav_subcat('视频', ''))

    def test_blank_both(self):
        self.assertEqual('', _compose_nav_subcat('   ', '  '))

    def test_composite_fits_field_limit(self):
        out = _compose_nav_subcat('二' * 40, '三' * 40)
        self.assertLessEqual(len(out), 50)
        self.assertIn(' / ', out)
        self.assertTrue(out.endswith('三'))     # 截断不能把三级整个吃掉


class Subcat3ApiTests(TestCase):
    """新增/编辑接口接受 subcat2。"""

    def _post(self, name, payload):
        return self.client.post(reverse(name), data=json.dumps(payload),
                                content_type='application/json')

    def test_add_with_third_level(self):
        resp = self._post('nav_add', {'name': '可灵', 'url': 'https://kling.example',
                                      'category': '多模态生成',
                                      'subcat': '视频', 'subcat2': '图生视频'})
        self.assertEqual(200, resp.status_code)
        self.assertEqual('视频 / 图生视频', NavSite.objects.get().subcat)

    def test_edit_with_third_level(self):
        site = NavSite.objects.create(name='S', url='https://s.example',
                                      category='多模态生成', subcat='视频')
        resp = self._post('nav_edit', {'id': site.id, 'name': 'S', 'url': 'https://s.example',
                                       'category': '多模态生成',
                                       'subcat': '视频', 'subcat2': '文生视频'})
        self.assertEqual(200, resp.status_code)
        site.refresh_from_db()
        self.assertEqual('视频 / 文生视频', site.subcat)

    def test_edit_back_to_two_levels_clears_third(self):
        site = NavSite.objects.create(name='S', url='https://s2.example',
                                      category='多模态生成', subcat='视频 / 图生视频')
        self._post('nav_edit', {'id': site.id, 'name': 'S', 'url': 'https://s2.example',
                                'category': '多模态生成', 'subcat': '视频', 'subcat2': ''})
        site.refresh_from_db()
        self.assertEqual('视频', site.subcat)


class Subcat3RenderTests(TestCase):
    """页面按 大类 → 二级 → 三级 渲染,且两级数据仍走老分支。"""

    def setUp(self):
        NavSite.objects.create(name='可灵', url='https://kling.example',
                               category='多模态生成', subcat='视频 / 图生视频')
        NavSite.objects.create(name='即梦', url='https://jimeng.example',
                               category='多模态生成', subcat='视频 / 文生视频')
        NavSite.objects.create(name='Midjourney', url='https://mj.example',
                               category='多模态生成', subcat='图像')

    def test_group_builds_parent_leaf_tree(self):
        page = self.client.get(reverse('nav_sites'))
        self.assertEqual(200, page.status_code)
        group = next(g for g in page.context['groups'] if g['category'] == '多模态生成')
        self.assertIsNotNone(group['tree'])
        parents = {node['parent']: node for node in group['tree']}
        self.assertEqual({'图像', '视频'}, set(parents))
        video = parents['视频']
        self.assertEqual(2, video['count'])
        self.assertEqual(['图生视频', '文生视频'], [lv['leaf'] for lv in video['leaves']])
        self.assertEqual('视频 / 图生视频', video['leaves'][0]['full'])

    def test_html_has_three_level_anchors(self):
        html = self.client.get(reverse('nav_sites')).content.decode()
        self.assertIn('data-collapse-id="多模态生成/视频"', html)
        self.assertIn('data-collapse-id="多模态生成/视频 / 图生视频"', html)
        self.assertIn('navSub2', html)          # 三级锚点前缀
        self.assertIn('图生视频', html)
        self.assertIn('文生视频', html)

    def test_two_level_category_keeps_flat_branch(self):
        NavSite.objects.all().delete()
        NavSite.objects.create(name='X', url='https://x.example',
                               category='工具', subcat='搜索')
        page = self.client.get(reverse('nav_sites'))
        group = next(g for g in page.context['groups'] if g['category'] == '工具')
        self.assertIsNone(group['tree'])
        self.assertEqual('搜索', group['items'][1][0])

    def test_toc_lists_third_level(self):
        """目录里三级分类要有入口,并且能关掉。"""
        html = self.client.get(reverse('nav_sites')).content.decode()
        self.assertIn('toc-sub3', html)
        self.assertIn('图生视频', html)
        self.assertIn('id="tocShowSub3"', html)
        self.assertIn('hide-sub3', static_text('js/nav-sites.js'))

    def test_subcat_datalist_carries_composite(self):
        html = self.client.get(reverse('nav_sites')).content.decode()
        self.assertIn('视频 / 图生视频', html)      # navCatSubs JSON 里带完整串,前端再拆两级


class NavDupKeyTests(SimpleTestCase):
    def test_same_page_different_spelling(self):
        a = _nav_dup_key('https://example.com/a')
        for variant in ('http://example.com/a/', 'https://www.example.com/a/',
                        'https://EXAMPLE.com/a#top', 'https://example.com/a?utm_source=x'):
            self.assertEqual(a, _nav_dup_key(variant), variant)

    def test_query_string_kept(self):
        self.assertNotEqual(_nav_dup_key('https://example.com/p?id=1'),
                            _nav_dup_key('https://example.com/p?id=2'))
        # 但排序不同只是同一条
        self.assertEqual(_nav_dup_key('https://example.com/p?a=1&b=2'),
                         _nav_dup_key('https://example.com/p?b=2&a=1'))

    def test_non_http_ignored(self):
        self.assertEqual('', _nav_dup_key('javascript:alert(1)'))
        self.assertEqual('', _nav_dup_key(''))
        self.assertEqual('', _nav_dup_key('/relative/path'))

    def test_port_only_when_meaningful(self):
        self.assertEqual(_nav_dup_key('https://example.com/x'),
                         _nav_dup_key('https://example.com:443/x'))
        self.assertNotEqual(_nav_dup_key('https://example.com/x'),
                            _nav_dup_key('https://example.com:8443/x'))


class NavDuplicatesApiTests(TestCase):
    def setUp(self):
        NavSite.objects.all().delete()
        self.a = NavSite.objects.create(name='示例 A', url='https://example.com/a',
                                       category='工具', subcat='常用', click_count=7)
        self.b = NavSite.objects.create(name='示例 A(旧)', url='http://www.example.com/a/',
                                        category='工具', subcat='', click_count=1)
        self.c = NavSite.objects.create(name='另一页', url='https://example.com/a?id=2',
                                        category='工具', click_count=3)
        self.solo = NavSite.objects.create(name='独立站', url='https://solo.example',
                                           category='工具')

    def test_scan_groups_and_orders_by_clicks(self):
        r = self.client.get(reverse('api_nav_duplicates'))
        self.assertEqual(200, r.status_code)
        d = r.json()
        self.assertEqual('ok', d['status'])
        self.assertEqual(1, len(d['groups']))          # a 与 b 一组,c 的查询串不同,不进组
        g = d['groups'][0]
        self.assertEqual(['https://example.com/a', 'http://www.example.com/a/'],
                         [s['url'] for s in g['sites']])   # 点得多的排前面
        self.assertEqual(7, g['sites'][0]['clicks'])

    def test_merge_archives_only_same_key(self):
        r = self.client.post(reverse('api_nav_duplicates'),
                             data=json.dumps({'keep': self.a.id,
                                              'drop': [self.b.id, self.c.id, self.solo.id]}),
                             content_type='application/json')
        self.assertEqual(200, r.status_code)
        d = r.json()
        self.assertEqual('ok', d['status'])
        self.assertEqual([self.b.id], d['archived'])   # c 查询串不同、solo 不同域名 → 不动
        self.b.refresh_from_db()
        self.a.refresh_from_db()
        self.c.refresh_from_db()
        self.solo.refresh_from_db()
        self.assertIsNotNone(self.b.archived_at)
        self.assertIsNone(self.a.archived_at)
        self.assertIsNone(self.c.archived_at)
        self.assertIsNone(self.solo.archived_at)

    def test_merge_keeps_data_intact(self):
        self.client.post(reverse('api_nav_duplicates'),
                         data=json.dumps({'keep': self.a.id, 'drop': [self.b.id]}),
                         content_type='application/json')
        self.b.refresh_from_db()
        self.assertEqual('示例 A(旧)', self.b.name)
        self.assertEqual('http://www.example.com/a/', self.b.url)
        self.assertEqual('工具', self.b.category)
        self.assertEqual(1, self.b.click_count)

    def test_merge_rejects_bad_payload(self):
        for payload in ({}, {'keep': self.a.id}, {'keep': self.a.id, 'drop': []}):
            r = self.client.post(reverse('api_nav_duplicates'), data=json.dumps(payload),
                                 content_type='application/json')
            self.assertEqual(400, r.status_code, payload)

    def test_scan_skips_archived(self):
        self.b.archived_at = __import__('django.utils.timezone', fromlist=['now']).now()
        self.b.save(update_fields=['archived_at'])
        d = self.client.get(reverse('api_nav_duplicates')).json()
        self.assertEqual([], d['groups'])              # 已经休眠的不再参与重复

    def test_drawer_has_dup_block_and_url(self):
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        self.assertIn('id="navDupWrap"', html)
        self.assertIn('"duplicates"', html)
        self.assertIn(reverse('api_nav_duplicates'), html)

    def test_health_js_wires_dup_keep(self):
        from .tests_nav_common import static_text
        js = static_text('js/health.js')
        for frag in ('navDupWrap', 'nav-dup-keep', "HEALTH_URLS.duplicates", 'data-drop',
                     "'X-CSRFToken': csrf()"):
            self.assertIn(frag, js, frag)


class SeedGuardTests(TestCase):
    def test_user_row_with_same_url_is_untouched(self):
        seed = DEFAULT_SITES[0]
        mine = NavSite.objects.create(name='我的 ChatGPT', url=seed['url'],
                                      category='我的工具', subcat='常用',
                                      description='自己写的备注', is_builtin=False)
        _seed_nav_sites()
        mine.refresh_from_db()
        self.assertEqual('我的 ChatGPT', mine.name)
        self.assertEqual('我的工具', mine.category)
        self.assertEqual('常用', mine.subcat)
        self.assertEqual('自己写的备注', mine.description)
        self.assertFalse(mine.is_builtin)
        self.assertEqual(1, NavSite.objects.filter(url=seed['url']).count())

    def test_builtin_row_is_refreshed(self):
        seed = DEFAULT_SITES[0]
        NavSite.objects.create(name='旧名字', url=seed['url'],
                               category='旧分类', is_builtin=True)
        _seed_nav_sites()
        row = NavSite.objects.get(url=seed['url'])
        self.assertEqual(seed['name'], row.name)
        self.assertEqual(seed['category'], row.category)

    def test_all_seeds_share_one_flat_category(self):
        _seed_nav_sites()
        self.assertEqual({'内置网站'}, set(NavSite.objects.values_list('category', flat=True)))
        # 平铺:不再分二级分类,否则目录里又会多一层分组
        self.assertEqual({''}, set(NavSite.objects.values_list('subcat', flat=True)))
        self.assertEqual(len(DEFAULT_SITES), NavSite.objects.count())


class RestoreSplitBuiltinMigrationTests(TestCase):
    """0019:被导入/AI 分类拆走的内置站点要回到「内置网站」并恢复种子字段。"""

    def test_restores_moved_builtin(self):
        seed = next(item for item in DEFAULT_SITES if item['name'] == '豆包')
        NavSite.objects.create(name='ChatGPT', url=DEFAULT_SITES[0]['url'],
                               category='内置网站', is_builtin=True)
        moved = NavSite.objects.create(name='doubao.com', url=seed['url'],
                                       category='AI 与智能体',
                                       subcat='对话与工作台 / 主力通用与研究对话',
                                       is_builtin=True)
        restore = import_module(
            'nav.migrations.0019_restore_split_builtin_sites').restore_split_builtins
        restore(apps, None)
        moved.refresh_from_db()
        self.assertEqual(seed['name'], moved.name)
        self.assertEqual(seed['category'], moved.category)
        self.assertEqual(seed.get('subcat', ''), moved.subcat)
        self.assertTrue(moved.is_builtin)


class RuntimeBuiltinRepairTests(TestCase):
    """即使没跑到 0019 迁移，主人下次打开首页也会把被拆走的内置站点收回。"""

    def test_repair_split_builtin_on_page_load(self):
        seed = next(item for item in DEFAULT_SITES if item['name'] == 'Kimi')
        NavSite.objects.create(name='ChatGPT', url=DEFAULT_SITES[0]['url'],
                               category='内置网站', is_builtin=True)
        moved = NavSite.objects.create(name='kimi.com', url=seed['url'],
                                       category='AI 与智能体',
                                       subcat='对话与工作台 / 主力通用与研究对话',
                                       is_builtin=True)
        self.assertEqual(1, _repair_split_builtins())
        moved.refresh_from_db()
        self.assertEqual(seed['name'], moved.name)
        self.assertEqual(seed['category'], moved.category)
        self.assertEqual('', moved.subcat)

    def test_prefetched_sites_skip_extra_query(self):
        """首页已查出站点时,自愈判断不再为 is_builtin 单独查一遍库。"""
        NavSite.objects.create(name='ChatGPT', url=DEFAULT_SITES[0]['url'],
                               category='内置网站', is_builtin=True)
        sites = list(NavSite.objects.all())
        with self.assertNumQueries(0):
            self.assertEqual(0, _repair_split_builtins(sites=sites))

    @override_settings(NAV_LAZY_MIN_SITES=1)
    def test_page_load_triggers_repair_with_light_query(self):
        """大库首页先查骨架时，自愈发现拆分后仍要补全字段并真的改库。"""
        seed = next(item for item in DEFAULT_SITES if item['name'] == 'Gemini')
        NavSite.objects.create(name='ChatGPT', url=DEFAULT_SITES[0]['url'],
                               category='内置网站', is_builtin=True)
        moved = NavSite.objects.create(name='gemini.google.com', url=seed['url'],
                                       category='AI 与智能体', subcat='对话',
                                       is_builtin=True)
        self.assertEqual(200, self.client.get(reverse('nav_sites')).status_code)
        moved.refresh_from_db()
        self.assertEqual((seed['name'], seed['category'], ''),
                         (moved.name, moved.category, moved.subcat))

    def test_page_load_triggers_repair(self):
        seed = next(item for item in DEFAULT_SITES if item['name'] == 'Gemini')
        NavSite.objects.create(name='ChatGPT', url=DEFAULT_SITES[0]['url'],
                               category='内置网站', is_builtin=True)
        moved = NavSite.objects.create(name='gemini.google.com', url=seed['url'],
                                       category='AI 与智能体', subcat='对话',
                                       is_builtin=True)
        self.assertEqual(200, self.client.get(reverse('nav_sites')).status_code)
        moved.refresh_from_db()
        self.assertEqual((seed['name'], seed['category'], ''),
                         (moved.name, moved.category, moved.subcat))


def make_site(url, category='工具', subcat='', alternates=None, children=None,
              pk=1, name=None):
    return SimpleNamespace(url=url, category=category, subcat=subcat,
                           alternates=alternates or [], children=children or [],
                           pk=pk, name=name or url)


class CollectSiteIndexTests(SimpleTestCase):
    def test_groups_by_category_then_subcat(self):
        sites = [make_site('a.com', subcat=''), make_site('b.com', subcat='初询'),
                 make_site('c.com', category='素材', subcat='图')]
        by_cat, _, _, _, _ = _collect_site_index(sites)
        self.assertEqual(['工具', '素材'], list(by_cat))
        self.assertEqual(['', '初询'], list(by_cat['工具']))
        self.assertEqual(['图'], list(by_cat['素材']))

    def test_site_map_maps_url_to_id_and_name(self):
        _, _, _, _, site_map = _collect_site_index(
            [make_site('a.com', pk=7, name='甲站')])
        self.assertEqual({'id': 7, 'name': '甲站'}, site_map['a.com'])

    def test_cat_urls_include_alternates_and_dedupe(self):
        sites = [
            make_site('a.com', alternates=[{'url': 'a.cn'}, {'url': 'a.com'}]),
            make_site('b.com', alternates=[{'url': 'a.cn'}]),
        ]
        _, cat_urls, _, _, _ = _collect_site_index(sites)
        self.assertEqual(['a.com', 'a.cn', 'b.com'], cat_urls['工具'])

    def test_alternates_with_bad_shape_are_ignored(self):
        sites = [make_site('a.com', alternates=['裸字符串', {'no_url': 1}, {'url': ''}])]
        _, cat_urls, _, _, _ = _collect_site_index(sites)
        self.assertEqual(['a.com'], cat_urls['工具'])

    def test_child_urls_go_to_separate_bucket(self):
        sites = [make_site('a.com', children=[{'url': 'a.com/p1'}, {'url': 'a.com/p2'}])]
        _, cat_urls, child_urls, _, _ = _collect_site_index(sites)
        self.assertEqual(['a.com'], cat_urls['工具'])
        self.assertEqual(['a.com/p1', 'a.com/p2'], child_urls['工具'])

    def test_cat_subs_skips_empty_subcat(self):
        sites = [make_site('a.com', subcat=''), make_site('b.com', subcat='初询'),
                 make_site('c.com', subcat='初询')]
        _, _, _, cat_subs, _ = _collect_site_index(sites)
        self.assertEqual({'初询'}, cat_subs['工具'])

    def test_lite_mode_skips_link_maps(self):
        """首页只要分类树:lite 模式不拼三份测活索引,但分类/小分类不能丢。"""
        sites = [make_site('a.com', subcat='初询',
                           alternates=[{'url': 'a.cn'}],
                           children=[{'url': 'a.com/p1'}])]
        by_cat, cat_urls, child_urls, cat_subs, site_map = _collect_site_index(
            sites, include_links=False)
        self.assertEqual(['a.com'], [s.url for s in by_cat['工具']['初询']])
        self.assertEqual({'初询'}, cat_subs['工具'])
        self.assertEqual({}, cat_urls)
        self.assertEqual({}, child_urls)
        self.assertEqual({}, site_map)

    def test_empty_input(self):
        by_cat, cat_urls, child_urls, cat_subs, site_map = _collect_site_index([])
        self.assertEqual({}, by_cat)
        self.assertEqual({}, cat_urls)
        self.assertEqual({}, child_urls)
        self.assertEqual({}, cat_subs)
        self.assertEqual({}, site_map)


class BuildSubcatTreeTests(SimpleTestCase):
    def test_none_when_no_separator(self):
        self.assertIsNone(_build_subcat_tree({'': [], '初询': []}, 1))

    def test_none_when_only_empty_subcat(self):
        self.assertIsNone(_build_subcat_tree({'': []}, 1))

    def test_parent_leaf_split_with_counts(self):
        subs = {'Google / 搜索': [1, 2], 'Google / 地图': [3], 'Bing / 搜索': [4]}
        tree = _build_subcat_tree(subs, 2)
        self.assertEqual(['Bing', 'Google'], [n['parent'] for n in tree])
        self.assertEqual(1, tree[0]['count'])
        self.assertEqual(3, tree[1]['count'])
        self.assertEqual('navSub2_1', tree[0]['anchor'])
        self.assertEqual('navSub2_2', tree[1]['anchor'])

    def test_leaf_anchors_are_numbered_within_parent(self):
        subs = {'A / 子一': [1], 'A / 子二': [2]}
        tree = _build_subcat_tree(subs, 3)
        leaves = tree[0]['leaves']
        self.assertEqual(['子一', '子二'], [leaf['leaf'] for leaf in leaves])
        self.assertEqual('navSub23_1_1', leaves[0]['anchor'])
        self.assertEqual('navSub23_1_2', leaves[1]['anchor'])
        self.assertEqual('A / 子一', leaves[0]['full'])

    def test_direct_sites_become_first_node_with_anchor(self):
        # 2026-12-13：未分类块也要给锚点——左侧目录会为它渲染「未分类」条目，
        # 锚点为空时 href 变成 "#"，整理模式把卡片拖上去找不到落点。
        subs = {'': [9, 10], 'A / 子': [1]}
        tree = _build_subcat_tree(subs, 1)
        self.assertEqual('', tree[0]['parent'])
        self.assertEqual(2, tree[0]['count'])
        self.assertEqual('navSubU1', tree[0]['anchor'])
        self.assertEqual('', tree[0]['leaves'][0]['leaf'])
        self.assertEqual('navSub1_2', tree[1]['anchor'])   # 直属站点占了第 1 位

    def test_parent_without_separator_keeps_empty_leaf(self):
        # 「Google」这类没写子级的名字整名当父级,leaf 为空 → 不生成折叠键与二级锚点
        subs = {'Google': [1, 2], 'Google / 地图': [3]}
        tree = _build_subcat_tree(subs, 1)
        node = tree[0]
        self.assertEqual('Google', node['parent'])
        self.assertEqual(3, node['count'])
        empty_leaves = [leaf for leaf in node['leaves'] if leaf['leaf'] == '']
        self.assertEqual(1, len(empty_leaves))
        self.assertEqual('Google', empty_leaves[0]['full'])
        self.assertEqual('', empty_leaves[0]['anchor'])
        # 空 leaf 排在第一位
        self.assertEqual('', node['leaves'][0]['leaf'])

    def test_gt_separator_also_works(self):
        tree = _build_subcat_tree({'甲 > 乙': [1]}, 1)
        self.assertEqual('甲', tree[0]['parent'])
        self.assertEqual('乙', tree[0]['leaves'][0]['leaf'])


class GuestSubcatTreeParityTests(SimpleTestCase):
    """访客页走 _guest_subcat_tree，锚点必须和主人页同口径（双端一致）。"""

    def test_unclassified_anchor_matches_owner_side(self):
        from .nav_access import _guest_subcat_tree
        subs = {'': [9], 'A / 子': [1]}
        owner = _build_subcat_tree(subs, 2)
        guest = _guest_subcat_tree(subs, 2)
        self.assertEqual([n['anchor'] for n in owner], [n['anchor'] for n in guest])
        self.assertEqual('navSubU2', guest[0]['anchor'])


def _post(client, payload, **extra):
    return client.post(reverse('api_nav_link_fix'), data=json.dumps(payload),
                       content_type='application/json', **extra)


class LinkFixPermissionTests(TestCase):
    """写令牌:开启后缺令牌 403,带头放行;中间件自动覆盖 /api/nav/ 下 POST。"""

    TOKEN = 's3cret-token'

    def setUp(self):
        self._env = mock.patch.dict(os.environ, {'NAV_WRITE_TOKEN': self.TOKEN})
        self._env.start()
        self.addCleanup(self._env.stop)
        NavSite.objects.create(name='权限站', url='https://perm.example', category='测试')

    def test_endpoint_guarded_by_write_token(self):
        resp = _post(self.client, {'items': [{'id': 1, 'url': 'https://perm.example'}]})
        self.assertEqual(403, resp.status_code)
        resp = _post(self.client, {'items': [{'id': 1, 'url': 'https://perm.example',
                                              'name': '权限站改'}]},
                     HTTP_X_NAV_WRITE_TOKEN=self.TOKEN)
        self.assertEqual(200, resp.status_code)
        self.assertEqual('ok', resp.json()['status'])


class LinkFixValidationTests(TestCase):
    """入参校验:空数组 / 超上限 400;单条非法网址只失败该条,不炸整批。"""

    def test_empty_items_rejected(self):
        resp = _post(self.client, {'items': []})
        self.assertEqual(400, resp.status_code)
        self.assertIn('items', resp.json()['message'])

    def test_too_many_items_rejected(self):
        items = [{'id': i, 'url': f'https://s{i}.example'} for i in range(51)]
        resp = _post(self.client, {'items': items})
        self.assertEqual(400, resp.status_code)
        self.assertIn('50', resp.json()['message'])

    def test_invalid_scheme_only_fails_that_item(self):
        NavSite.objects.create(name='甲', url='https://a.example', category='测试')
        NavSite.objects.create(name='乙', url='https://b.example', category='测试')
        resp = _post(self.client, {'items': [
            {'id': 1, 'url': 'https://a.example', 'new_url': 'ftp://x.example'},
            {'id': 2, 'url': 'https://b.example', 'name': '乙改'},
        ]})
        self.assertEqual(200, resp.status_code)
        body = resp.json()
        self.assertEqual(body['updated'], 1)
        self.assertEqual(body['failed'], 1)
        by_id = {r['id']: r for r in body['results']}
        self.assertFalse(by_id[1]['ok'])
        self.assertIn('http/https', by_id[1]['message'])
        self.assertTrue(by_id[2]['ok'])


class LinkFixConflictTests(TestCase):
    """网址冲突:占用其它站点 / 批次内重复目标,都按对应消息判失败。"""

    def setUp(self):
        self.a = NavSite.objects.create(name='甲', url='https://a.example', category='测试')
        self.b = NavSite.objects.create(name='乙', url='https://b.example', category='测试')

    def test_target_occupied_by_other_site(self):
        resp = _post(self.client, {'items': [
            {'id': self.a.id, 'url': 'https://a.example', 'new_url': 'https://b.example'}]})
        self.assertEqual(200, resp.status_code)
        r = resp.json()['results'][0]
        self.assertFalse(r['ok'])
        self.assertEqual('该网址已被其它站点占用', r['message'])
        self.a.refresh_from_db()
        self.assertEqual('https://a.example', self.a.url)

    def test_batch_internal_conflict_first_come_first_served(self):
        resp = _post(self.client, {'items': [
            {'id': self.a.id, 'url': 'https://a.example', 'new_url': 'https://c.example'},
            {'id': self.b.id, 'url': 'https://b.example', 'new_url': 'https://c.example'},
        ]})
        self.assertEqual(200, resp.status_code)
        results = resp.json()['results']
        self.assertTrue(results[0]['ok'])
        self.assertFalse(results[1]['ok'])
        self.assertEqual('与本次批次内其它条目冲突', results[1]['message'])


class LinkFixPreservedFieldsTests(TestCase):
    """成功回填后:点击数 / 归档 / 体检记录 / 创建时间 / 内置标记一律原样保留。"""

    def setUp(self):
        self.site = NavSite.objects.create(
            name='保留站', url='https://keep.example', category='测试',
            click_count=7, archived_at=timezone.now(),
            last_check_at=timezone.now(), last_check_ok=False,
            last_check_note='坏链', last_check_code=500, last_check_ms=1234)

    def test_protected_fields_untouched_after_url_change(self):
        before = {
            'click_count': self.site.click_count,
            'archived_at': self.site.archived_at,
            'last_check_at': self.site.last_check_at,
            'last_check_ok': self.site.last_check_ok,
            'last_check_note': self.site.last_check_note,
            'last_check_code': self.site.last_check_code,
            'last_check_ms': self.site.last_check_ms,
        }
        resp = _post(self.client, {'items': [
            {'id': self.site.id, 'url': 'https://keep.example',
             'new_url': 'https://keep2.example', 'name': '保留站改'}]})
        self.assertEqual(200, resp.status_code)
        self.assertTrue(resp.json()['results'][0]['ok'])
        self.site.refresh_from_db()
        self.assertEqual('https://keep2.example', self.site.url)
        for field, value in before.items():
            self.assertEqual(getattr(self.site, field), value, f'{field} 被误改')


class LinkFixFillOverwriteTests(TestCase):
    """overwrite=False 只补空;overwrite=True 才覆盖已有值。"""

    def test_fill_only_when_empty(self):
        site = NavSite.objects.create(name='', url='https://fill.example',
                                       category='', description='')
        resp = _post(self.client, {'overwrite': False, 'items': [
            {'id': site.id, 'url': 'https://fill.example',
             'name': '新名', 'description': '新简介', 'category': '新分类'}]})
        self.assertEqual(200, resp.status_code)
        site.refresh_from_db()
        self.assertEqual('新名', site.name)
        self.assertEqual('新简介', site.description)
        self.assertEqual('新分类', site.category)

    def test_overwrite_false_keeps_existing_description(self):
        site = NavSite.objects.create(name='旧名', url='https://ow0.example',
                                       category='测试', description='旧简介')
        _post(self.client, {'overwrite': False, 'items': [
            {'id': site.id, 'url': 'https://ow0.example', 'description': '新简介'}]})
        site.refresh_from_db()
        self.assertEqual('旧简介', site.description)

    def test_overwrite_true_replaces_description(self):
        site = NavSite.objects.create(name='旧名', url='https://ow1.example',
                                       category='测试', description='旧简介')
        _post(self.client, {'overwrite': True, 'items': [
            {'id': site.id, 'url': 'https://ow1.example', 'description': '新简介'}]})
        site.refresh_from_db()
        self.assertEqual('新简介', site.description)


class LinkFixSnapshotTests(TestCase):
    """前端快照过期:带来的旧网址与库内当前网址不一致时拒绝该条。"""

    def test_stale_snapshot_rejected(self):
        site = NavSite.objects.create(name='快照站', url='https://stale.example', category='测试')
        resp = _post(self.client, {'items': [
            {'id': site.id, 'url': 'https://stale-old.example', 'name': '改名'}]})
        self.assertEqual(200, resp.status_code)
        r = resp.json()['results'][0]
        self.assertFalse(r['ok'])
        self.assertEqual('网址已变更,请重新预览', r['message'])
        site.refresh_from_db()
        self.assertEqual('快照站', site.name)


class LinkFixGuestGateTests(SimpleTestCase):
    """访客闸门白名单是 GET 只读清单;本端点不得出现在 GUEST_PUBLIC_GET 段内。"""

    def test_not_in_guest_public_get_whitelist(self):
        template = nav_sites_source()
        start = template.index('var GUEST_PUBLIC_GET = [')
        end = template.index('];', start)
        block = template[start:end]
        self.assertNotIn('/api/nav/link-fix/', block)


class TidyDescriptionTests(SimpleTestCase):
    def test_cjk_comma_becomes_interpunct(self):
        self.assertEqual(tidy_description('Anthropic 对话,当前 Opus 5.5'),
                         'Anthropic 对话 · 当前 Opus 5.5')
        self.assertEqual(tidy_description('中文、英文'), '中文 · 英文')

    def test_english_only_untouched(self):
        self.assertEqual(tidy_description('Inc., Ltd.'), 'Inc., Ltd.')

    def test_thousands_separator_survives(self):
        self.assertEqual(tidy_description('支持 10,000 字符上下文的模型'),
                         '支持 10,000 字符上下文的模型')
        self.assertEqual(tidy_description('模型参数 1,000,000 级别'),
                         '模型参数 1,000,000 级别')

    def test_thousands_mixed_with_real_separator(self):
        self.assertEqual(tidy_description('支持 10,000 字符,上下文很长'),
                         '支持 10,000 字符 · 上下文很长')

    def test_repeated_separators_collapse(self):
        self.assertEqual(tidy_description('甲,,乙 ·, 丙'), '甲 · 乙 · 丙')
        self.assertEqual(tidy_description(',开头和结尾,'), '开头和结尾')


class TidyDescriptionEdgeTests(SimpleTestCase):
    """补两处边界：带空格的千分位、重复清洗必须幂等。"""

    def test_spaced_thousands_normalized(self):
        self.assertEqual(tidy_description('支持 10, 000 字符'), '支持 10,000 字符')

    def test_idempotent(self):
        samples = [
            'Anthropic 对话,当前 Opus 5.5',
            '支持 10,000 字符,上下文很长',
            '甲,,乙 ·, 丙',
            ',开头和结尾,',
            'Inc., Ltd.',
        ]
        from .textfmt import tidy_description as tidy
        for s in samples:
            once = tidy(s)
            self.assertEqual(tidy(once), once, s)


class NavSubLinkTagTests(TestCase):
    """子网页/备用网址自定义标签:保存保留、空白忽略、超长截断,卡片渲染 data-tag。"""

    def setUp(self):
        self.client.post(reverse('nav_add'), data=json.dumps({
            'name': 'Acme', 'url': 'acme.example', 'category': '自定义',
            'children': [
                {'name': '国内站', 'url': 'acme.example/cn', 'tag': '  国内  '},
                {'name': '无标签', 'url': 'acme.example/plain', 'tag': '   '},
            ],
            'alternates': [
                {'name': '国外站', 'url': 'acme.example/global', 'tag': '国外' * 20},
            ],
        }), content_type='application/json')
        self.site = NavSite.objects.get(url='https://acme.example')

    def test_tags_cleaned_and_blank_tag_omitted(self):
        self.assertEqual([
            {'name': '国内站', 'url': 'https://acme.example/cn', 'tag': '国内'},
            {'name': '无标签', 'url': 'https://acme.example/plain'},
        ], self.site.children)
        self.assertEqual(20, len(self.site.alternates[0]['tag']))
        self.assertEqual('国外' * 10, self.site.alternates[0]['tag'])

    def test_card_renders_data_tag_and_shared_tabs_container(self):
        page = self.client.get(reverse('nav_sites'))
        self.assertContains(page, 'class="site-sub" href="https://acme.example/cn" data-name="国内站" data-tag="国内"')
        self.assertContains(page, 'id="subModalTabs"')
        self.assertContains(page, 'role="tablist"')

    def test_export_keeps_tag(self):
        payload = json.loads(self.client.get(reverse('nav_export')).content)
        item = next(x for x in payload['sites'] if x['url'] == 'https://acme.example')
        self.assertEqual('国内', item['children'][0]['tag'])
        self.assertEqual('国外' * 10, item['alternates'][0]['tag'])


class NavFrecencyTests(TestCase):
    """2026-12-26：常用度 Frecency（14 天半衰期），老数据回退 click_count。"""

    def _click(self, site):
        return self.client.post(reverse('api_nav_click'), data=json.dumps({'id': site.pk}),
                                content_type='application/json')

    def test_first_click_migrates_legacy_click_count(self):
        site = NavSite.objects.create(name='老站', url='https://legacy.example', category='F',
                                      click_count=5, usage_score=0, last_click_at=None)
        resp = self._click(site)
        self.assertEqual(200, resp.status_code)
        data = resp.json()
        self.assertEqual('ok', data['status'])
        site.refresh_from_db()
        self.assertEqual(6, site.click_count)
        self.assertAlmostEqual(6.0, site.usage_score, places=5)
        self.assertIsNotNone(site.last_click_at)
        self.assertAlmostEqual(site.usage_score, data['usage_score'], places=5)
        self.assertEqual(int(site.last_click_at.timestamp()), data['last_click_at'])

    def test_usage_score_decays_with_half_life(self):
        from datetime import timedelta
        site = NavSite.objects.create(name='衰减', url='https://decay.example', category='F',
                                      click_count=10, usage_score=10.0,
                                      last_click_at=timezone.now() - timedelta(days=14))
        self.assertEqual(200, self._click(site).status_code)
        site.refresh_from_db()
        self.assertAlmostEqual(6.0, site.usage_score, places=3)   # 10 * 0.5 + 1
        self.assertEqual(11, site.click_count)

    def test_usage_sort_prefers_decayed_score_over_raw_clicks(self):
        old = NavSite.objects.create(name='Old', url='https://old.example', category='Frec',
                                     click_count=100, usage_score=1.2,
                                     last_click_at=timezone.now() - timezone.timedelta(days=60))
        hot = NavSite.objects.create(name='Hot', url='https://hot.example', category='Frec',
                                     click_count=2, usage_score=8.5, last_click_at=timezone.now())
        resp = self.client.post(reverse('nav_site_order_usage'), data='{}',
                                content_type='application/json')
        self.assertEqual(200, resp.status_code)
        old.refresh_from_db(); hot.refresh_from_db()
        self.assertEqual([2, 1], [old.order, hot.order])

    def test_missing_site_returns_404(self):
        resp = self.client.post(reverse('api_nav_click'), data=json.dumps({'id': 999999}),
                                content_type='application/json')
        self.assertEqual(404, resp.status_code)

    def test_card_exposes_usage_and_last_click_attrs(self):
        NavSite.objects.create(name='带衰减', url='https://u.example', category='F',
                               click_count=3, usage_score=4.25, last_click_at=timezone.now())
        page = self.client.get(reverse('nav_sites'))
        self.assertContains(page, 'data-usage="4.25"')
        self.assertContains(page, 'data-last-click="')


class SharedRateLimitTests(TestCase):
    """2026-12-26：登录/答题失败计数落库（多实例共享），不再只存进程字典。"""

    def tearDown(self):
        from config.middleware import reset_login_rate_limit, reset_quiz_rate_limit
        reset_login_rate_limit()
        reset_quiz_rate_limit()
        super().tearDown()

    def test_login_fail_persisted_and_shared_through_db(self):
        from config.middleware import record_login_fail, login_rate_limited, _RATE_MEMORY
        from nav.models import NavRateLimit
        _RATE_MEMORY.clear()
        record_login_fail('203.0.113.9')
        row = NavRateLimit.objects.get(key='login:203.0.113.9')
        self.assertEqual(1, len(row.hits))
        # 模拟另一个 Serverless 实例：清空进程内备用字典后仍能从数据库读到限流
        _RATE_MEMORY.clear()
        self.assertFalse(login_rate_limited('203.0.113.9'))
        for _ in range(30):
            record_login_fail('203.0.113.9')
        _RATE_MEMORY.clear()
        self.assertTrue(login_rate_limited('203.0.113.9'))

    def test_reset_clears_db_rows(self):
        from config.middleware import record_quiz_fail, reset_quiz_rate_limit
        from nav.models import NavRateLimit
        record_quiz_fail('198.51.100.7')
        self.assertTrue(NavRateLimit.objects.filter(key='quiz:198.51.100.7').exists())
        reset_quiz_rate_limit()
        self.assertFalse(NavRateLimit.objects.filter(key='quiz:198.51.100.7').exists())
