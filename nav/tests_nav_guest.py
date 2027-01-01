"""游客端域测试(合并自原 tests_nav_guest / identity / quiz / webdav / fs_backup / guest_card_menu)。

覆盖:只读游客页与公开快照、主客双端骨架对齐、单入口身份判定、
访客准入答题门、游客端 WebDAV 直连、文件夹备份、访客卡片右键/长按菜单。
"""

import json
import os
import re
import tempfile
import pathlib

from unittest.mock import patch
from pathlib import Path
from unittest import mock
from django.core.management import call_command
from django.test import SimpleTestCase, TestCase
from django.urls import reverse
from django.utils import timezone
from .models import NavCategory, NavPublicConfig, NavSite
from .models import NavSite
from contextlib import ExitStack
from config import middleware
from .management.commands.export_nav_public import quiz_gate_key
from .models import NavPublicConfig
from django.conf import settings

from .tests_nav_common import (
    NAV_DIR,
    nav_text,
    read_text,
    static_text,
    nav_sites_source,
    guest_runtime_source,
    strip_js_comments,
    strip_css_comments,
    strip_html_comments,
    strip_django_comments,
    strip_comments,
    function_body,
    slice_between,
    css_rules,
    assert_guest_local_only,
)


_STATIC_PAGE_CACHE = {}


class _StaticGuestPagesMixin:
    """静态页面断言用:整个测试进程只渲染一次访客页/主人页,不再在每个 setUp 里重复整页 GET。"""

    @classmethod
    def _page_html(cls, url_name):
        if url_name not in _STATIC_PAGE_CACHE:
            from django.test import Client
            _STATIC_PAGE_CACHE[url_name] = Client().get(reverse(url_name)).content.decode('utf-8')
        return _STATIC_PAGE_CACHE[url_name]

    @property
    def guest(self):
        return self._page_html('nav_guest')

    @property
    def owner(self):
        return self._page_html('nav_sites')


class GuestPageTests(TestCase):
    def setUp(self):
        NavSite.objects.all().delete()
        NavCategory.objects.all().delete()

    def test_guest_page_reads_db_snapshot_primary(self):
        # 2026-12-26：数据库快照优先于本地静态文件；只渲染快照，库内站点不泄露
        from .models import NavPublicConfig
        NavSite.objects.create(name='库内私密站', url='https://db-only.example.com/', category='工具')
        cfg = NavPublicConfig.current()
        cfg.snapshot_json = json.dumps({
            'format': 'nav-public', 'version': 1, 'categories': ['工具'],
            'sites': [{'name': '数据库快照站', 'url': 'https://snapshot.example/',
                       'category': '工具', 'subcat': '', 'description': '来自数据库'}],
        }, ensure_ascii=False)
        cfg.save(update_fields=['snapshot_json'])
        with patch('config.middleware.public_gate', return_value={'enabled': False}):
            resp = self.client.get(reverse('nav_guest'))
        html = guest_runtime_source(resp.content.decode('utf-8'))
        self.assertIn('数据库快照站', html)
        self.assertNotIn('库内私密站', html)

    def test_guest_page_is_readonly_and_zero_queries(self):
        # 库里有站,访客页却只能拿公开快照:这条站名/网址绝不能出现在 HTML 里
        NavSite.objects.create(name='库内私密站', url='https://db-only.example.com/',
                               category='工具', description='不该被访客看到')
        # 2026-11-25 访客准入(答题)默认关闭;这里显式钉住「未启用」,
        # 确保这条测试验证的仍是「页面渲染零查询」,不被准入配置的一次读取污染
        with patch('config.middleware.public_gate', return_value={'enabled': False}):
            # 2026-12-26：公开快照主存迁到 NavPublicConfig.snapshot_json，访客页只读这一行快照，不查站点/分类表
            with self.assertNumQueries(1):
                resp = self.client.get(reverse('nav_guest'))
        self.assertEqual(resp.status_code, 200)
        html = guest_runtime_source(resp.content.decode('utf-8'))
        # 复用主人页:同一套模板、设置抽屉与桌宠配置岛都在
        self.assertIn('NAV_GUEST_MODE', html)
        # 2026-11-25 按用户要求:访客顶栏不再放「主人登录」按钮,只剩快捷键入口
        self.assertNotIn('id="navGuestLoginBtn"', html)
        self.assertIn('navSettingsMenu', html)
        self.assertIn('navPetAiUrls', html)
        self.assertIn('setNavFx', html)
        self.assertIn('setTabContent', html)
        # 访客导入书签:只存本机,入口与键名都要在
        self.assertIn('navGuestImportBtn', html)
        self.assertIn('navGuestBookmarksV1', html)
        # 只读:数据库内容不外泄,所有 API 由前端闸门拦掉
        self.assertNotIn('库内私密站', html)
        self.assertNotIn('https://db-only.example.com/', html)
        self.assertIn("url.indexOf('api/nav/')", html)
        self.assertNotIn('window.confirm', html)

    def test_guest_has_no_inline_category_sort_entry(self):
        """就地排序只给主人：访客页同一套模板，但分类菜单里不能出现写库入口。"""
        resp = self.client.get(reverse('nav_guest'))
        html = resp.content.decode('utf-8')
        self.assertNotIn('data-cat-act="sort"', html)
        self.assertNotIn('排序本分类站点', html)

    def test_guest_has_same_three_level_cascade_but_no_owner_hidden_tip(self):
        """阶段三双端同形：访客也用分类→二级→三级级联，数据来自本机快照页面 DOM。"""
        resp = self.client.get(reverse('nav_guest'))
        html = resp.content.decode('utf-8')
        for frag in ('id="siteOrderCatSelect"', 'id="siteOrderGroupSelect"',
                     'id="siteOrderLeafSelect"', 'id="siteOrderScopeHint"'):
            self.assertIn(frag, html, frag)
        # 隐藏分类是主人库概念，访客不显示这条提示
        self.assertNotIn('id="siteOrderHiddenTip"', html)

    def test_guest_local_features_kept_and_ai_gated(self):
        # 本机可持久化的项访客态放开(星标/桌宠外观/商店/签到);只依赖主人 AI 或写库的项收起。
        resp = self.client.get(reverse('nav_guest'))
        html = resp.content.decode('utf-8')
        # 2026-11-20:对话/人设/维护排序都改走本机配置,不再被访客 CSS 收起。
        style = self._guest_style(html)
        self.assertNotIn('#petPaneChat', style)
        self.assertNotIn('#tabBtn-sort', style)
        for sel in ('data-pet-action="aichat"', 'data-pet-action="chatwin"',
                    'data-pet-action="basket"', 'data-pet-action="balance"'):
            self.assertNotIn(sel, style)
        # 只读 GET 代理白名单进访客闸门:必应壁纸 / 天气 / 地理 / 空气预报 / 每日英语
        for token in ('GUEST_PUBLIC_GET', '/api/nav/bing-bg/', '/api/nav/pet-geo/',
                      '/api/nav/pet-ip-geo/', '/api/nav/pet-weather/', '/api/nav/pet-brief/',
                      '/api/nav/pet-daily-en/'):
            self.assertIn(token, html)
        # 天气 / 每日英语 / 必应壁纸不再被访客 CSS 收起
        self.assertNotIn('data-pet-action="weather"', self._guest_style(html))
        self.assertNotIn('data-pet-action="dailyen"', self._guest_style(html))
        self.assertNotIn('#navBgBing', self._guest_style(html))
        # 本地星标不再被隐藏:隐藏选择器清单里不应再出现 .site-star
        self.assertNotIn('.site-star,', html)
        # pet.js 在访客态对 AI 聊天窗 / 碎碎念 / 人设读写都有本地回落守卫
        pet_js = static_text('js/pet.js')
        self.assertEqual(pet_js.count('window.NAV_GUEST_MODE') >= 5, True)
        self.assertIn('petAiChatOpen', pet_js)
        self.assertIn('navGuestAi.savePetConfig', pet_js)
        # 每日英语本机静态语料兜底
        self.assertIn('PET_DAILY_EN_LOCAL', pet_js)

    def test_guest_cards_keep_icon_fallback_chain(self):
        # 快照只带 favicon 原值,而库里 favicon 大多为空:访客行必须在服务端补
        # favicon.im / Google s2 两级兜底,否则卡片有站名没有图标。
        from .nav_access import _guest_site_row
        row = _guest_site_row({'name': '示例', 'url': 'https://example.com/a', 'favicon': ''}, 1)
        self.assertEqual(row['fav_url'], 'https://favicon.im/example.com')
        self.assertIn('s2/favicons', row['fav_url_alt'])
        row2 = _guest_site_row({'name': '自带图标', 'url': 'https://example.com/',
                                'favicon': 'https://example.com/f.ico'}, 2)
        self.assertEqual(row2['fav_url'], 'https://example.com/f.ico')

    def test_guest_card_description_renders(self):
        """访客卡片简介不能空白(2026-12-13)。

        卡片模板读的是 `site.display_description`(模型属性);访客行是普通 dict,
        缺这个键时 Django 静默渲染空串,整段简介消失。这里钉住:dict 行必须自带
        同名键,且新旧快照（已清洗 / 未清洗）都能出正确文案。
        """
        from django.template.loader import render_to_string
        from .nav_access import _guest_site_row
        from .models import NavSite

        row = _guest_site_row({
            'name': 'Anthropic', 'url': 'https://www.anthropic.com/',
            'description': 'Anthropic 对话,当前 Opus 5.5',
        }, 1)
        self.assertEqual(row['display_description'], 'Anthropic 对话 · 当前 Opus 5.5')
        html = render_to_string('nav/components/_nav_site_card.html', {'site': row})
        self.assertIn('Anthropic 对话 · 当前 Opus 5.5', html)
        self.assertNotIn('<div class="site-desc"></div>', html)
        # 千分位不许被当成字段分隔符
        row2 = _guest_site_row({'name': 'M', 'url': 'https://m.example/',
                                'description': '支持 10,000 字符,上下文很长'}, 2)
        self.assertEqual(row2['display_description'], '支持 10,000 字符 · 上下文很长')
        # 与主人端同一文案:模型属性 vs 访客行,两边逐字一致
        site = NavSite.objects.create(name='Anthropic', url='https://www.anthropic.com/',
                                      category='工具', description='Anthropic 对话,当前 Opus 5.5')
        self.assertEqual(site.display_description, row['display_description'])

    def test_guest_page_shows_tidied_description_end_to_end(self):
        """端到端:公开快照 → 访客页 HTML,简介必须在卡片上(2026-12-13)。

        上面那条用例只验行构造;这里真走一遍 /nav/guest/,防止模板某天又读回
        一个 dict 里不存在的键、静默渲染空串。
        """
        snapshot = {
            'format': 'nav-public', 'version': 1,
            'categories': ['工具'],
            'sites': [{'name': 'Anthropic', 'url': 'https://www.anthropic.com/',
                       'category': '工具', 'subcat': '',
                       'description': 'Anthropic 对话,当前 Opus 5.5'}],
        }
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'nav-public.json'
            path.write_text(json.dumps(snapshot, ensure_ascii=False), encoding='utf-8')
            with mock.patch('nav.nav_access._public_snapshot_path', return_value=path):
                html = self.client.get(reverse('nav_guest')).content.decode('utf-8')
        self.assertIn('Anthropic 对话 · 当前 Opus 5.5', html)

    @staticmethod
    def _guest_style(html):
        import re
        m = re.search(r'(?s)<style[^>]*>(.*?)</style>', html)
        return m.group(1) if m else ''

    def test_idb_store_layer_loaded_and_guest_can_use(self):
        # IndexedDB 薄封装:主客同一套模板都加载;访客态同样可写,不经服务端。
        guest = self.client.get(reverse('nav_guest'))
        self.assertContains(guest, 'js/nav-store.js')
        owner = self.client.get(reverse('nav_sites'))
        self.assertContains(owner, 'js/nav-store.js')
        store_js = (Path(__file__).resolve().parent / 'static' / 'js' / 'nav-store.js').read_text(encoding='utf-8')
        self.assertIn('window.navStore', store_js)
        self.assertIn('pinsflora-nav', store_js)
        self.assertIn("'kv'", store_js)
        # 大对象(自定义背景图)改走封装;小偏好仍留 localStorage
        theme_js = (Path(__file__).resolve().parent / 'static' / 'js' / 'theme.js').read_text(encoding='utf-8')
        self.assertIn('navStore.set', theme_js)
        self.assertIn('navStore.get', theme_js)
        self.assertIn('navStore.remove', theme_js)

    def test_owner_page_links_to_guest_page(self):
        # 未配置访问令牌 = 本地自用,`/nav/` 才是主人页(配了令牌后没 cookie 会降级为访客页)
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop('NAV_WRITE_TOKEN', None)
            resp = self.client.get(reverse('nav_sites'))
        self.assertEqual(resp.status_code, 200)
        self.assertContains(resp, reverse('nav_guest'))


class DualEndSkeletonParityTests(_StaticGuestPagesMixin, TestCase):
    """2026-11-25 双端骨架复核(以主人态为基准,游客直接复用主人模板与类)。

    这里只钉"不会随内容变化的结构计数":顶栏 chip 颗数、设置面板 tab 数、
    模板注释不得泄漏成正文。位置/宽高的像素级对齐由 tests_nav_layout
    与浏览器实测负责,不在这层重复。
    """

    def _pages(self):
        return self.owner, self.guest

    def test_topbar_chip_count_and_settings_tabs_same(self):
        owner, guest = self._pages()
        def ctl_slots(html):
            # 只比顶栏控制区(排除分类胶囊 nav-cat-chip:它随数据多少变化)
            btns = [m for m in re.findall(r'<button[^>]*class="nav-chip[^"]*"[^>]*>', html)
                    if 'nav-cat-chip' not in m]
            return [re.search(r'class="([^"]*)"', m).group(1).replace('nav-chip', '').strip()
                    for m in btns]
        owner_slots, guest_slots = ctl_slots(owner), ctl_slots(guest)
        # 顶栏 7 个槽位(手机端只露 目录 / 添加 / 更多 / 齿轮,其余收进手机「更多」):
        # 目录开关 / AI / 添加 / 体检篮 / 站点工具 / 手机更多 / 齿轮
        self.assertEqual(len(owner_slots), 7)
        self.assertEqual(owner_slots, guest_slots)
        for name, html in (('owner', owner), ('guest', guest)):
            self.assertEqual(html.count('id="navBasketBtn"'), 1, name)
            self.assertEqual(html.count('id="navDataMenu"'), 1, name)
            # 设置面板 4 个 tab,两端都渲染(外观 / 布局 / 快捷键 / 维护)
            self.assertEqual(html.count('data-bs-target="#setTab'), 4, name)
            # 模板注释不得渲染成正文(2026-11-25 曾泄漏过一次)
            self.assertNotIn('{#', html, name)
            self.assertNotIn('#}', html, name)

    def test_last_tab_is_maintain_on_both(self):
        """2026-12-12 设置收为 3 个 tab 后,最后一个两端同名「维护」。"""
        owner, guest = self._pages()
        for name, html in (('owner', owner), ('guest', guest)):
            seg = html[html.index('id="tabBtn-sort"'):][:300]
            self.assertIn('settings.maintenance', seg, name)


class GuestParityTests(_StaticGuestPagesMixin, TestCase):
    """2026-11-19 主客对齐:登录入口快捷键化、必应死路收口、导入书签本地分层与层级。"""

    def test_login_shortcut_only_no_button(self):
        html = guest_runtime_source(self.guest)
        # 2026-11-25 改口径:访客顶栏的「主人登录」按钮整颗删掉(用户嫌别扭),
        # 唯一入口是 Ctrl/Cmd+Shift+L;菜单里的 data-guest-login 早前已删,这里一并守住。
        self.assertNotIn('id="navGuestLoginBtn"', html)
        self.assertNotIn('data-guest-login', html)
        self.assertIn('openLogin', html)
        self.assertIn('e.shiftKey', html)
        self.assertIn("e.key === 'l' || e.key === 'L'", html)
        # 快捷键文案留在输入框 placeholder 里,按快捷键唤起后才知道怎么用
        self.assertIn('Ctrl/Cmd+Shift+L', html)
        self.assertNotIn('nav-login-shortcut-hint', html)

    def test_bing_wallpaper_open_to_guest(self):
        # 必应壁纸是只读 GET 代理:访客 CSS 不再收起按钮,theme.js 也不再有访客守卫兜底
        guest = self.guest
        self.assertIn('navBgBing', guest)
        theme_js = (Path(__file__).resolve().parent / 'static' / 'js' / 'theme.js').read_text(encoding='utf-8')
        self.assertNotIn('NAV_GUEST_MODE', theme_js)
        self.assertNotIn('访客态不可用必应壁纸', theme_js)

    def test_import_uses_idb_store_and_keeps_hierarchy_and_star(self):
        html = guest_runtime_source(self.guest)
        # 导入书签走 navStore(IDB 优先,localStorage 兜底),不再硬挤 localStorage 配额
        self.assertIn('navStore.get', html)
        self.assertIn('navStore.set', html)
        self.assertIn('navStore.remove', html)
        # 层级:大类 / 二级 / 三级 渲染节点都在
        self.assertIn('nav-sub2', html)
        self.assertIn('splitSub', html)
        # 导入卡片补星标按钮,复用 .site-star 委托
        self.assertIn("className = 'site-star'", html)

    def test_guest_bookmark_can_export_json_and_html(self):
        # 本机导入的书签可导出 JSON / Netscape 书签 HTML,不落服务器
        html = guest_runtime_source(self.guest)
        self.assertIn('navGuestExportHtml', html)
        self.assertIn('pinsflora-nav-guest', html)
        self.assertIn('NETSCAPE-Bookmark-file-1', html)
        self.assertIn('bookmarkHtml', html)
        self.assertIn('guardExport', html)
        # 旧的整包 JSON 导出按钮 id 已随菜单合并删除,不得复活
        self.assertNotIn('navGuestExportJson', html)

    def test_settings_tab_falls_back_when_hidden(self):
        # 记住的页签在访客态被隐藏时,JS 要回落外观页,而不是所有 pane 全空
        js = static_text('js/nav-sites.js')
        self.assertIn("SET_TABS = ['view', 'content', 'keys', 'sort']", js)
        self.assertIn("getComputedStyle(lastBtn).display === 'none'", js)

    def test_guest_local_bookmark_actions_and_tools(self):
        # A 类本机能力:批量打开/复制、单条删除/编辑/置顶、分组改名/排序、点击常用排序、本机 HTML 工具
        html = guest_runtime_source(self.guest)
        for token in ['ng-check', 'bulkOpen', 'bulkCopy', '多选', 'data-ngb-enter', 'navBulkBar']:
            self.assertIn(token, html)
        for token in ['ng-pin', 'ng-edit', 'ng-del', 'togglePin', 'editSite', 'deleteSite']:
            self.assertIn(token, html)
        for token in ['navGuestAddBtn', 'addSite']:
            self.assertIn(token, html)
        for token in ['card-menu.js', 'navGuestLocalCard', 'hide: function', 'archiveSite', 'restoreSite', 'moveInGroup', 'archived', '已归档']:
            self.assertIn(token, html)
        for token in ['renameCat', 'moveCat', 'navGuestCatOrderV1', 'bumpClick', 'clicks']:
            self.assertIn(token, html)
        for token in ['navGuestToolBtn', 'navGuestToolFile', 'navGuestToolsV1', 'openTool', 'deleteTool', 'ng-tool-card']:
            self.assertIn(token, html)


class GuestLocalToolingTests(_StaticGuestPagesMixin, TestCase):
    """2026-11-20 本机工具四件:命令面板 / 足迹热力图 / 整包备份恢复 / 外观增量。

    共同前提:只读写本机(navStore / localStorage),不新增任何服务端写接口;
    访客态与主人态共用同一套模块。
    """

    def setUp(self):
        base = Path(__file__).resolve().parent / 'static' / 'js'
        self.scripts = {n: (base / n).read_text(encoding='utf-8')
                        for n in ('nav-cmd.js', 'footprint.js', 'nav-backup.js',
                                  'nav-store.js', 'theme.js', 'pet.js')}

    def test_modules_loaded_in_both_modes(self):
        for html in (self.guest, self.owner):
            for name in ('js/nav-cmd.js', 'js/footprint.js', 'js/nav-backup.js'):
                self.assertIn(name, html)
        # 顺序契约:命令面板要拿到搜索索引,必须在 stars-filter 之后
        self.assertLess(self.guest.index('js/stars-filter.js'), self.guest.index('js/nav-cmd.js'))

    def test_command_palette_reuses_search_pipeline(self):
        js = self.scripts['nav-cmd.js']
        self.assertIn('navCmdPal', js)            # 浮层由 JS 建,不占模板
        self.assertIn('navCmdInput', js)
        self.assertIn('#navSearch', js)           # 输入镜像进既有过滤管道
        self.assertIn('navFilterIndex', js)       # 命中来自既有索引
        self.assertIn('pinyinEligible', js)       # 首字母规则同一套
        self.assertIn("e.key === 'k' || e.key === 'K'", js)
        self.assertIn('isComposing', js)          # 输入法组合期不抢键
        self.assertIn('a.site-card', js)          # 打开走真实卡片 click

    def test_footprint_heatmap_is_local_only(self):
        js = self.scripts['footprint.js']
        self.assertIn('navFootprintsV1', js)
        self.assertIn('navStore', js)
        self.assertIn('navFootPanel', js)
        self.assertIn('data-nav-foot', self.guest)
        self.assertIn('data-nav-foot', self.owner)
        # 纯本机:不得出现任何 /api/nav/ 写端点
        self.assertNotIn('/api/nav/', js)

    def test_footprint_heatmap_uses_compact_axis_grid(self):
        """2026-12-12:热力图从 45px 大方块改为 18px 格 + 星期/月份轴,面板按内容收高。"""
        js = self.scripts['footprint.js']
        for frag in ('nav-foot__heatwrap', 'nav-foot__wd', 'nav-foot__heatcol',
                     'navFootMonths', "nav-foot__cell l", 'getMonth() + 1'):
            self.assertIn(frag, js)
        css = (Path(__file__).resolve().parent / 'static' / 'css' / 'nav-sites.css').read_text(encoding='utf-8')
        for frag in ('--nav-foot-cell: 18px',
                     'grid-template-columns: repeat(12, var(--nav-foot-cell))',
                     'width: min(460px, calc(100vw - 28px))',
                     '#navFootPanel .nav-foot__box'):
            self.assertIn(frag, css)

    def test_full_pack_backup_and_restore(self):
        js = self.scripts['nav-backup.js']
        self.assertIn('pinsflora-nav-local', js)
        self.assertIn('data-nav-backup', self.guest)
        self.assertIn('data-nav-restore', self.guest)
        self.assertIn('data-nav-backup', self.owner)
        # 整包产物不再带 sites 精简数组:模板里不得残留兼容旁路
        self.assertNotIn('pack.sites', self.guest)
        self.assertNotIn('exportSites', self.guest)
        self.assertNotIn('navGuestExportJson', self.guest)
        # 恢复必须确认(覆盖式),且大对象走 IDB
        self.assertIn('navConfirm', js)
        self.assertIn("BIG_KEYS = {'navCustomBg': 1}", js)
        # 存储层提供枚举
        self.assertIn('function keys()', self.scripts['nav-store.js'])
        # B3 回归:AI 配置先合并本机 Key,再走统一写记录;不能只合并不落盘。
        self.assertRegex(
            self.scripts['nav-backup.js'],
            r"(?s)if \(k === AI_CFG_KEY\).*?return writeRecord\(k, rec\);",
            "AI 配置分支必须合并 Key 后写回",
        )

    def test_single_backup_entry_per_menu(self):
        # 访客菜单与主人菜单各只有一个「整包备份」入口;旧的两条文案与按钮 id 都已删除。
        for html in (self.guest, self.owner):
            self.assertEqual(html.count('data-i18n="card.full-backup"'), 1)
            self.assertEqual(html.count('data-nav-backup'), 1)
        for gone in ('整包备份(JSON)', '整包备份(本机)', 'navGuestExportJson', '整包备份 JSON'):
            self.assertNotIn(gone, self.guest)
            self.assertNotIn(gone, self.owner)
        # 恢复入口仍各保留一条,位置未动
        self.assertEqual(self.guest.count('data-nav-restore'), 1)
        self.assertEqual(self.owner.count('data-nav-restore'), 1)

    def test_pack_product_strips_plaintext_ai_key(self):
        js = self.scripts['nav-backup.js']
        # 采集端必须走擦除路径:敏感字段名被显式 delete,非敏感配置保留
        self.assertIn('SENSITIVE_FIELDS', js)
        self.assertIn("['apiKey', 'key', 'token']", js)
        self.assertIn('delete parsed[f]', js)
        self.assertIn('delete copy[f]', js)
        # 源码里不得存在把 AI 配置原始 value 直塞 entries 的旁路
        self.assertNotIn('entries[AI_CFG_KEY] = raw', js)
        # 恢复端:入站缺 Key 时保本机当前 Key 的决策必须落码
        self.assertIn('keepLocalAiKey', js)
        self.assertIn('inbound.apiKey = local.apiKey', js)

    def test_local_pack_rejected_by_import_accepted_by_restore(self):
        # 一个备份文件只对应一个结果:整包 format 能过恢复端校验,
        # 同时被导入端以「请用整包恢复」明确拒绝,不能被当站点树静默读走。
        js = self.scripts['nav-backup.js']
        self.assertIn('pack.format !== FORMAT', js)
        self.assertIn('pinsflora-nav-local', js)
        template = nav_sites_source()
        # 拒绝分支在解析层 + 两个调用点(importGuestJson、文件 change)都要落地
        self.assertIn("data.format === LOCAL_PACK_FORMAT", template)
        self.assertIn('这是本机整包，请用整包恢复', template)
        self.assertEqual(template.count('这是本机整包，请用整包恢复'), 2)

    def test_appearance_strength_and_ripple(self):
        html = self.guest
        self.assertIn('navFxStrengthR', html)
        self.assertIn('navFxStrengthV', html)
        self.assertIn('setNavRipple', html)
        theme = self.scripts['theme.js']
        self.assertIn('--nav-fx-strength', theme)
        self.assertIn('navRipple', theme)
        self.assertIn('nav-ripple', self.scripts['theme.js'])
        self.assertIn('window.navAppearance', theme)
        css = (Path(__file__).resolve().parent / 'static' / 'css' / 'nav-sites.css').read_text(encoding='utf-8')
        self.assertIn('.nav-ripple', css)
        self.assertIn('--nav-fx-strength', css)


class GuestLocalAiTests(_StaticGuestPagesMixin, TestCase):
    """2026-11-20 访客本机 AI / 管理套件:
    找站、分类、对话、快捷问答、碎碎念、余额、标签、体检篮、统计全部只走
    访客自带 Key 与本机存储,不调用服务端 AI,也不新增任何服务端写接口。
    """

    def setUp(self):
        base = Path(__file__).resolve().parent / 'static' / 'js'
        self.ai_js = (base / 'nav-guest-ai.js').read_text(encoding='utf-8')
        self.mg_js = (base / 'nav-guest-manage.js').read_text(encoding='utf-8')
        self.template = nav_sites_source()
        self.pet_js = static_text('js/pet.js')
        self.ai_py = (Path(__file__).resolve().parent / 'ai.py').read_text(encoding='utf-8')
        self.css = (Path(__file__).resolve().parent / 'static' / 'css' / 'nav-sites.css').read_text(encoding='utf-8')

    def test_modules_only_in_guest_and_local_api_exposed(self):
        for name in ('js/nav-guest-ai.js', 'js/nav-guest-manage.js'):
            self.assertIn(name, self.guest)
            self.assertNotIn(name, self.owner)   # 主人页仍用服务端 AI 管线
        for token in ('window.navGuestLocal', 'addSites', 'patch:', 'remove:', 'tagVocab',
                      'cleanTags', 'data-tags'):
            self.assertIn(token, self.template)
        for token in ('window.navGuestEdit', 'window.navGuestBasket', 'window.navGuestStatsOpen'):
            self.assertIn(token, self.mg_js)
        # 本机数据模型加标签;卡片可被搜索/筛到
        self.assertIn('data-tags', self.template)
        self.assertIn('cleanTags', self.template)

    def test_ai_suite_is_browser_direct_and_prompt_parity(self):
        for token in ('navGuestAiCfgV1', 'navGuestAiHistoryV1', '/chat/completions',
                      'window.navGuestAi', 'window.openGuestLocalAiPanel', 'navGuestProbeUrl',
                      'Authorization', 'Bearer', 'CORS'):
            self.assertIn(token, self.ai_js)
        # 纯浏览器直连:本模块不得引用本站 AI 接口或写接口
        for bad in ('/api/nav/pet-chat', '/api/nav/pet-quick', '/api/nav/pet-whisper',
                    '/api/nav/ai-generate', '/api/nav/ai-classify', '/api/nav/pet-balance'):
            self.assertNotIn(bad, self.ai_js)
        # 提示词统一来自共享契约 nav-ai-spec.json(2026-12-31):访客端读 #navAiSpec,不再与 ai.py 手抄两份
        import json
        spec = json.loads((Path(__file__).resolve().parent / 'static' / 'nav-ai-spec.json')
                          .read_text(encoding='utf-8'))
        prompts = spec['prompts']
        self.assertIn('只推荐你非常确定真实存在的网站', prompts['site_system'])
        self.assertIn('同类服务必须归到同一个分类', prompts['classify_system'])
        self.assertIn('标签只能从用户给出的标签词表里选', prompts['classify_system'])
        for token in ("specPrompt('site_system'", "specPrompt('classify_system'",
                      "specPrompt('guest_suggest_system'", 'navAiSpec'):
            self.assertIn(token, self.ai_js)
        self.assertNotIn('只推荐你非常确定真实存在的网站', self.ai_py)   # ai.py 侧同样从 spec 读
        # 添加站点 AI 推荐:国内版/国外版两个官方入口的规则双端同文
        for token in ('国内版', '国外版'):
            self.assertIn(token, self.ai_js)
            self.assertIn(token, self.ai_py)
        self.assertIn("item.tag = tag", self.ai_js)
        self.assertIn('"tag":"自定义标签(可空)"', self.ai_js)
        # 手动模式与接口模式共用 parse / 修复重试
        for token in ('parseSiteDrafts', 'parseClassify', 'chatJson', 'extractJsonArray'):
            self.assertIn(token, self.ai_js)
        # 入口挂在访客 AI 下拉,不调服务端 data-on-click
        for act in ('find', 'classify', 'config'):
            self.assertIn('data-guest-ai="%s"' % act, self.guest)

    def test_guest_ai_diagnostics_logs_model_override_and_probe(self):
        # 2026-11-20 D 线:桌宠模型覆盖 / 环形调用日志 / 本机开关复用 / 模型列表直连探测
        ai = self.ai_js
        # 桌宠模型覆盖:cfg 清洗保留 modelPet,旧配置缺失时回落空串;modelFor 桌宠任务优先它
        self.assertIn('modelPet', ai)
        self.assertIn('modelPet: String(raw.modelPet', ai)
        self.assertIn('modelFast: String(raw.modelFast', ai)
        self.assertIn("if (task === 'pet') return c.modelPet || c.model;", ai)
        self.assertIn("if (task === 'whisper' || task === 'suggest' || task === 'search') return c.modelFast || c.model;", ai)
        # 环形调用日志:键名、上限、对外快照与清空 API
        self.assertIn('navGuestAiLogV1', ai)
        self.assertIn('LOG_MAX = 100', ai)
        self.assertIn('logs: readLogs', ai)
        self.assertIn('clearLogs: clearLogsStore', ai)
        for token in ("task: 'chat'", "task: 'whisper'", "task: 'quick'",
                      "task: 'balance'", "task: 'find'", "task: 'classify'", "task: 'repair'"):
            self.assertIn(token, ai)
        for token in ('elapsed_ms', 'ok: !!entry.ok', 'at: Date.now()'):
            self.assertIn(token, ai)
        # 模型列表与最小探测:浏览器直连 OpenAI 兼容 /models 与 /chat/completions
        self.assertIn("baseUrl + '/models'", ai)
        self.assertIn('fetchModels', ai)
        self.assertIn('testModel', ai)
        self.assertIn('testAllModels', ai)
        # 面板开关直接读写既有 localStorage 键,不造第二份同义键
        for token in ('navPetWhisper', 'navPetChatReasoning', 'navPetChatCopy'):
            self.assertIn(token, ai)
        # 跨域限制文案必须如实标注;日志不写 Key 明文
        self.assertIn('CORS', ai)
        self.assertIn('no-cors', ai)
        self.assertNotIn('apiKey = entry', ai)

    def test_local_management_basket_stats_and_tags(self):
        for token in ('navGuestEditModal', 'nge-name', 'nge-tags', 'ngeSave',
                      'ngePanes', 'ngeAddTab', 'nge-ai-links', 'nge-fetch-desc',
                      'navGuestBasketV1', 'ngbScan', 'navGuestStatsModal',
                      'ngs-grid', 'navGuestStatsOpen', 'data-nav-basket', 'data-nav-stats'):
            self.assertIn(token, self.template) if token.startswith('data-nav-') else self.assertIn(token, self.mg_js)
        # 手机端顶栏减法:体检篮收进「更多」菜单；桌面顶栏的 data-nav-basket="nav" 仍保留
        self.assertIn('data-nav-basket="menu"', self.template)
        self.assertIn('data-nav-basket="nav"', self.template)
        self.assertIn('tip.health-basket-local', self.template)
        # 体检篮只做浏览器探测,不请求本站写接口
        self.assertIn('no-cors', self.ai_js)
        self.assertIn('window.navGuestProbeUrl', self.mg_js)
        # 同上:只读抓取 fetch-meta 是唯一例外
        self.assertNotIn('/api/nav/', self.mg_js.replace('/api/nav/fetch-meta/', ''))
        # 标签快筛与编辑:标签进入卡片搜索串
        self.assertIn('applyTagFilter', self.mg_js)
        self.assertIn('nav-guest-tagbar', self.mg_js)
        for token in ('.ngb-row', '.ngs-grid', '.nav-guest-tagbar'):
            self.assertIn(token, self.css)

    def test_pet_guest_branches_use_local_modules(self):
        # 聊天/快捷问答/碎碎念/余额/死链篮/统计都有访客本机分支
        for token in ('window.navGuestAi.quick', 'window.navGuestAi.chat',
                      'window.navGuestAi.whisper', 'window.navGuestAi.balance',
                      'navGuestBasket.open', 'navGuestStatsOpen'):
            self.assertIn(token, self.pet_js)
        # 访客 AI 配置探测改走本机事件,不再打服务端 config
        self.assertIn("addEventListener('nav-guest-ai-config'", self.pet_js)
        # 桌宠快捷气泡 / 聊天窗发送都走本机 AI,不再有"主人专属"拦截
        self.assertNotIn('AI 聊天仅本机主人可用', self.pet_js)
        self.assertIn('quickChatReq', self.pet_js)
        self.assertIn('const chatReq = (window.NAV_GUEST_MODE', self.pet_js)
        # 原生 alert/confirm/prompt 禁用:入口一律 navToast/navConfirm
        for js in (self.ai_js, self.mg_js):
            self.assertNotIn('window.confirm(', js)
            self.assertNotIn('window.alert(', js)
            self.assertNotIn('window.prompt(', js)

    def test_server_ai_endpoints_stay_out_of_guest_whitelist(self):
        # 访客 GET 白名单只放只读代理;AI / 写接口一个都不放
        self.assertIn('GUEST_PUBLIC_GET', self.guest)
        for name in ('pet-chat', 'pet-quick', 'pet-whisper', 'pet-balance',
                     'ai-generate', 'ai-classify'):
            self.assertNotIn("'/api/nav/%s/" % name, self.guest)
        # 服务端原有的 AI 路由仍存在,只是访客闸门不放行
        urls_py = (Path(__file__).resolve().parent / 'urls.py').read_text(encoding='utf-8')
        for name in ('api_nav_pet_chat', 'api_nav_pet_quick', 'api_nav_pet_whisper',
                     'api_nav_ai_generate', 'api_nav_ai_classify_batch', 'api_nav_pet_balance'):
            self.assertIn(name, urls_py)


class GuestSchemaV2Tests(_StaticGuestPagesMixin, TestCase):
    """2026-11-20 基础线:书签/工具 schema v2、分组显隐、专用 JSON 往返、冻结 API 底座。

    这些是后续批量 / 保养 / AI 诊断 / 元数据线只依赖的字段与接口,静态断言锁住不回退。
    """

    def setUp(self):
        self.template = nav_sites_source()
        base = Path(__file__).resolve().parent / 'static' / 'js'
        self.batch_js = (base / 'nav-guest-batch.js').read_text(encoding='utf-8')
        self.care_js = (base / 'nav-guest-care.js').read_text(encoding='utf-8')
        self.css = (Path(__file__).resolve().parent / 'static' / 'css' / 'nav-sites.css').read_text(encoding='utf-8')
        self.mg_js = (base / 'nav-guest-manage.js').read_text(encoding='utf-8')

    def test_schema_v2_fields_normalized_and_snapshotted(self):
        # 书签 v2 全字段都在清洗入口与快照里;工具补图标/更新时间
        for token in ('siteTitle', 'favicon', 'iconText', 'iconColor', 'iconSize',
                      'children', 'alternates', 'createdAt', 'updatedAt', 'archivedAt',
                      'lastCheck', 'cleanChild', 'cleanAlt', 'cleanCheck', 'tag'):
            self.assertIn(token, self.template)
        for token in ('iconText', 'iconColor', 'updatedAt'):
            self.assertIn(token, self.template)
        # lastCheck.code 不可靠:cleanCheck / recordCheck 都不得伪造状态码
        self.assertIn("typeof x.code === 'number'", self.template)
        self.assertIn("typeof res.code === 'number'", self.template)

    def test_sub_link_tags_preserved_in_guest_copy_and_snapshot(self):
        # 子页/备用自定义标签:本机清洗、复制、快照读取与重建、卡片 data-tag 全链路保留
        for token in ("var ctag = String(x.tag || '')", "var atag = String(x.tag || '')",
                      "getAttribute('data-tag')"):
            self.assertIn(token, self.template)
        render = static_text('js/nav-card-render.js')
        self.assertIn("setAttribute('data-tag', item.tag || '')", render)
        self.assertIn('nge-link-row { display: grid; grid-template-columns: 1.05fr 1.35fr 1.05fr .72fr auto;', self.css)
        for token in ('inputs[3]', "item.tag = tag", '标签（可选）'):
            self.assertIn(token, self.mg_js)

    def test_group_order_migrates_legacy_array_and_writes_object(self):
        # 旧字符串数组读取迁移为 {order, hidden};写回新对象
        self.assertIn('normalizeOrder', self.template)
        self.assertIn('Array.isArray(raw)', self.template)
        self.assertIn('{ order: [], hidden: [] }', self.template)
        self.assertIn('catOrder.order', self.template)
        self.assertIn('catOrder.hidden', self.template)

    def test_frozen_local_api_extensions_present(self):
        # 批量 / 分组 / 站点排序 / 体检回写 / 工具元数据接口都挂在 navGuestLocal
        for token in ('patchMany', 'bulkSetPinned', 'bulkArchive', 'bulkMove',
                      'bulkAddTags', 'bulkRemoveTags', 'bulkDelete',
                      'groupOrder', 'setCatHidden', 'moveCatTo', 'resetCatOrder',
                      'moveSiteTo', 'setSiteCategory', 'recordCheck', 'clearCheck',
                      'toolMeta', 'updateToolMeta'):
            self.assertIn(token, self.template)
        # 批量返回形状: {ok, updated, skipped};保存失败回滚内存
        self.assertIn('{ ok: true, updated:', self.template)
        self.assertIn('{ ok: false, updated: 0,', self.template)

    def test_snapshot_order_save_contract(self):
        js = (Path(__file__).resolve().parent / 'static' / 'js' /
              'nav-guest-snapshot.js').read_text(encoding='utf-8')
        self.assertIn("SNAP_ORDER_KEY = 'navGuestSnapshotOrderV1'", js)
        self.assertIn('function saveOrderFromDom()', js)
        self.assertIn('saveOrder: saveOrderFromDom', js)

    def test_dedicated_guest_json_v2_roundtrip_supported(self):
        self.assertIn("GUEST_FORMAT = 'pinsflora-nav-guest'", self.template)
        self.assertIn('GUEST_VERSION = 2', self.template)
        for token in ('parseGuestFile', 'importParsed', 'importGuestJson', 'buildGuestPayload',
                      'applyIncoming', 'settings', 'groups'):
            self.assertIn(token, self.template)
        # 导入三策略:跳过 / 覆盖 / 合并;合并保留本机 clicks/pinned/lastCheck/createdAt
        for token in ("'overwrite'", "'merge'", "'skip'", 'keep.clicks', 'keep.pinned',
                      'keep.lastCheck', 'keep.createdAt'):
            self.assertIn(token, self.template)
        # AI Key 默认不导出明文:排除或脱敏留后 4 位
        self.assertIn('navGuestAiCfgV1', self.template)
        self.assertIn("keyMode === 'mask'", self.template)
        self.assertIn("'••••' + key.slice(-4)", self.template)

    def test_placeholder_modules_loaded_after_manage_and_local_only(self):
        # 顺序:ai → manage → batch → care;占位模块只在访客页加载
        for name in ('js/nav-guest-batch.js', 'js/nav-guest-care.js'):
            self.assertIn(name, self.guest)
            self.assertNotIn(name, self.owner)
        self.assertLess(self.guest.index('js/nav-guest-ai.js'), self.guest.index('js/nav-guest-manage.js'))
        self.assertLess(self.guest.index('js/nav-guest-manage.js'), self.guest.index('js/nav-guest-batch.js'))
        self.assertLess(self.guest.index('js/nav-guest-batch.js'), self.guest.index('js/nav-guest-care.js'))

    def test_batch_module_wires_frozen_apis_and_local_ui(self):
        # 线 B:批量 / 分组显隐排序 / 站点换分类只调冻结 API,控件令牌齐全
        # strict、不弹原生框、不碰主人接口(batch 线无 fetch-meta 例外)
        self.assertIn("'use strict'", self.batch_js)
        assert_guest_local_only(self, self.batch_js, 'nav-guest-batch.js', allow_fetch_meta=False)
        for token in ('bulkSetPinned', 'bulkArchive', 'bulkMove', 'bulkAddTags',
                      'bulkRemoveTags', 'bulkDelete', 'setCatHidden', 'moveCatTo',
                      'resetCatOrder', 'moveSiteTo', 'groupOrder',
                      'categories', 'onRender', 'navGuestBatch'):
            self.assertIn(token, self.batch_js)
        # 弹层与入口令牌
        # 2026-11-27:批量条与主人 #navMsBar 同形态(打开/收藏/删除/更多/退出 + 更多浮层),
        # 移动/加标签改条内联控件,原来只属于访客的 ngbMoveModal / ngbTagModal 已删除;
        # 页脚只剩「隐藏分组」这一件访客独有的数据能力,仍是本机小弹窗。
        for token in ('ngbHiddenModal', 'data-ngb-restore', 'navBulkBar',
                      '隐藏分组', '恢复默认分组顺序', '批量删除本机书签', '本机存储空间不足'):
            self.assertIn(token, self.batch_js)
        # 全选:纳入全部本机书签(含归档),状态随 selected 表回填勾选框
        for token in ('全选', 'allSelected', 'allBookmarkUrls', 'L.list()'):
            self.assertIn(token, self.batch_js)
        # 右键菜单已收口到共享 card-menu.js:动作文案在共享脚本,本机适配口在模板
        card_menu = (Path(__file__).resolve().parent / 'static' / 'js' / 'card-menu.js').read_text(encoding='utf-8')
        for token in ('置顶', '置底', '移动到分类'):
            self.assertIn(token, card_menu)
        for token in ('window.navGuestBatch', 'setSiteCategory', 'window.navGuestLocalCard'):
            self.assertIn(token, self.template)
        # 新样式类落在访客区段 CSS
        css = (Path(__file__).resolve().parent / 'static' / 'css' / 'nav-sites.css').read_text(encoding='utf-8')
        for token in ('.ng-batch-row', '.ng-batch-name', '.ng-batch-count'):
            self.assertIn(token, css)

    def test_minimal_css_helper_added(self):
        css = (Path(__file__).resolve().parent / 'static' / 'css' / 'nav-sites.css').read_text(encoding='utf-8')
        self.assertIn('.ng-cat-hidden', css)


class GuestCareLineTests(_StaticGuestPagesMixin, TestCase):
    """2026-11-20 线 C:保养分组视图 / 体检记录回写 / URL 卫生扫描 / 本机统计增强。

    边界同基础线:只读写本机快照与 navStore,不调服务端写接口;探测 no-cors,
    不伪造 HTTP 状态码;交互一律 navConfirm/navToast,禁用原生弹窗。
    """

    def setUp(self):
        base = Path(__file__).resolve().parent / 'static' / 'js'
        self.care_js = (base / 'nav-guest-care.js').read_text(encoding='utf-8')
        self.mg_js = (base / 'nav-guest-manage.js').read_text(encoding='utf-8')
        self.template = nav_sites_source()
        self.css = (Path(__file__).resolve().parent / 'static' / 'css' / 'nav-sites.css').read_text(encoding='utf-8')

    def test_care_module_loaded_guest_only_and_ordered(self):
        for name in ('js/nav-guest-care.js',):
            self.assertIn(name, self.guest)
            self.assertNotIn(name, self.owner)
        self.assertLess(self.guest.index('js/nav-guest-batch.js'), self.guest.index('js/nav-guest-care.js'))

    def test_care_wires_frozen_local_api(self):
        js = self.care_js
        # 分组 / 动作只走冻结 API 与既有本机弹窗编辑入口
        for token in ('recordCheck', 'clearCheck', 'L.list()', 'L.find(', 'L.patch(',
                      'bulkArchive', 'navGuestEdit', 'window.navGuestCare',
                      'navGuestAi.probe', 'navGuestProbeUrl'):
            self.assertIn(token, js)
        # 回写只传 ok/note/ms,不传 code:no-cors 拿不到可靠状态码,不得伪造
        self.assertNotIn('code:', js)

    def test_care_groups_and_hygiene_tokens_present(self):
        js = self.care_js
        # 保养分组标题
        for token in ('体检失败', '尚未体检', '从未点击', '久未访问', '归档 / 休眠'):
            self.assertIn(token, js)
        # URL 卫生规则与预览 / 冲突口径
        for token in ('utm_source', 'fbclid', 'gclid', 'spm', '跟踪参数', '尾斜杠',
                      '域名大写', '重复斜杠', '建议升级 https', '冲突', '预览'):
            self.assertIn(token, js)

    def test_care_entry_in_template(self):
        self.assertIn('data-nav-care', self.template)
        self.assertIn('data-nav-care', self.guest)

    def test_care_and_manage_are_local_only_no_native_popup(self):
        # 2026-11-24:唯一放行的是只读抓取 /api/nav/fetch-meta/(不写库,后端已挡内网)
        for js, label in ((self.care_js, 'nav-guest-care.js'), (self.mg_js, 'nav-guest-manage.js')):
            assert_guest_local_only(self, js, label, allow_fetch_meta=True)
        # 体检篮扫描 / 重测 / 单条重测都回写 lastCheck;统计弹窗补保养口径指标
        for token in ('writeCheck', 'recordCheck'):
            self.assertIn(token, self.mg_js)
        for token in ('坏链', '未测', '未点击', '久未访问'):
            self.assertIn(token, self.mg_js)

    def test_care_css_classes_appended(self):
        for token in ('.ngc-row', '.ngc-group', '.ngc-group-count', '.ngc-hyg-row',
                      '.ngc-hyg-rule', '.ngc-hyg-conflict'):
            self.assertIn(token, self.css)


class GuestMetadataLineTests(_StaticGuestPagesMixin, TestCase):
    """2026-11-20 线 E:子网页 / 备用网址 / 自定义图标 / 工具元数据与分组展示。

    边界同基础线:只读写本机快照与 navStore;书签编辑走 patch/addSites,
    工具元数据走 updateToolMeta;不调服务端写接口;禁用原生弹窗。
    """

    def setUp(self):
        base = Path(__file__).resolve().parent / 'static' / 'js'
        self.mg_js = (base / 'nav-guest-manage.js').read_text(encoding='utf-8')
        self.template = nav_sites_source()
        self.css = (Path(__file__).resolve().parent / 'static' / 'css' / 'nav-sites.css').read_text(encoding='utf-8')

    def test_edit_modal_carries_child_alt_and_icon_fields(self):
        # 编辑弹窗:子网页 / 备用网址多行增删 + 图标四件套,字段名与 schema v2 一致
        for token in ('nge-children', 'nge-alts', 'nge-add-child', 'nge-add-alt',
                      'nge-favicon', 'nge-icontext', 'nge-iconcolor', 'nge-iconsize',
                      'collectLinks', 'cleanFaviconInput'):
            self.assertIn(token, self.mg_js)
        # 页面标题:输入框回填 + 进保存 payload(编辑 patch / 新增 addSites 共用)
        self.assertIn('nge-title', self.mg_js)
        self.assertIn("src.siteTitle", self.mg_js)
        self.assertIn('siteTitle: siteTitle', self.mg_js)
        # 保存时新字段随 payload 落盘(编辑 patch / 新增 addSites 共用)
        for token in ('children: children', 'alternates: alternates',
                      'favicon: fav.value', 'iconText: iconText',
                      'iconColor: iconColor', 'iconSize: iconSize'):
            self.assertIn(token, self.mg_js)

    def test_card_icon_fallback_and_meta_badges(self):
        # 卡片图标三级回退:favicon 图片(失败回退字母)→ 文字图标 → 默认首字母
        for token in ('letterFav', 'ng-meta-fav-img', 'favicon', 'iconText', 'iconColor', 'iconSize'):
            self.assertIn(token, self.template)
        # 子链接 / 备用入口改走统一渲染器的 .site-tags chip + 兄弟 .site-sub-btn 契约
        render = static_text('js/nav-card-render.js')
        for token in ('site-sub-btn', 'childN', 'altN', 'site-tags'):
            self.assertIn(token, render)
        for token in ('.ng-meta-badge', '.ng-meta-links', '.ng-meta-link-row',
                      '.nge-link-row', '.ng-tool-group'):
            self.assertIn(token, self.css)

    def test_card_menu_opens_child_and_alternate_link_panel(self):
        # 访客本机卡不再自建 ngMetaLinkPanel;按主人 _nav_site_card.html 的 data-has-sub
        # + site-sub/site-alt 契约,复用 stars-filter.js 的同一个 #subModal。
        render = static_text('js/nav-card-render.js')
        for token in ('data-has-sub', 'data-main-url', 'site-subs', 'site-alt', 'subLabel'):
            self.assertIn(token, render + self.template)
        for token in ("setAttribute('data-subpages', '1')",):
            self.assertIn(token, render)
        stars = (Path(__file__).resolve().parent / 'static' / 'js' / 'stars-filter.js').read_text(encoding='utf-8')
        self.assertIn(".site-sub-btn", stars)
        self.assertNotIn('ngMetaLinkPanel', self.template)

    def test_tool_meta_edit_and_grouped_render(self):
        # 工具元数据编辑弹窗经 updateToolMeta 落盘;工具按分类分组渲染,空分类归「我的工具」
        for token in ('navGuestToolEdit', 'tgeName', 'tgeCat', 'tgeDesc',
                      'tgeIconText', 'tgeIconColor', 'updateToolMeta', 'toolMeta'):
            self.assertIn(token, self.mg_js)
        for token in ('ng-tool-group', 'ng-tool-group-title', 'ng-tool-group-count',
                      'byCat', '我的工具'):
            self.assertIn(token, self.template)

class GuestFavLocalizeTests(SimpleTestCase):
    """A 线:图标多源兜底链 + best-effort 本机缓存本地化(纯浏览器直连,不回写书签)。"""

    def setUp(self):
        base = Path(__file__).resolve().parent / 'static' / 'js'
        self.mg_js = (base / 'nav-guest-manage.js').read_text(encoding='utf-8')
        self.template = nav_sites_source()

    @staticmethod
    def _body(src, name):
        start = src.index('function ' + name + '(')
        nxt = src.find('function ', start + 1)
        return src[start:nxt if nxt > 0 else len(src)]

    def test_fav_cache_preloaded_before_render_and_source_chain(self):
    # 缓存键在 loadAll 预载;兜底链四源齐全;渲染循环内不发 Promise
        self.assertIn('navGuestFavCacheV1', self.template)
        self.assertIn('FAV_CACHE_KEY', self.template)
        self.assertIn('storeGet(FAV_CACHE_KEY', self.template)
        for token in ('favicon.im', 's2/favicons', 'sz=32', 'api.xinac.net'):
            self.assertIn(token, self.template)
        render_fav = self._body(self.template, 'renderFav')
        self.assertNotIn('storeGet', render_fav)
        self.assertNotIn('navStore.get', render_fav)

    def test_localize_pipeline_limits_concurrency_and_cors(self):
        for token in ('localizeFavicons', 'clearFavCache', 'favCache',
                      'FAV_CONCURRENCY', 'FAV_MAX_BYTES', 'FAV_CACHE_MAX_BYTES',
                      'FAV_CACHE_MAX_ITEMS', "mode: 'cors'", 'FileReader',
                      'readAsDataURL', '超过 100KB', '5 * 1024 * 1024', '300'):
            self.assertIn(token, self.template)

    def test_localize_never_writes_favicon_and_no_owner_endpoint(self):
        body = self._body(self.template, 'localizeFavicons')
        self.assertNotIn('it.favicon =', body)
        self.assertNotIn('.favicon =', body)
        # 主人侧 faviconLocalize 端点键不得被访客本机段读取
        local_start = self.template.index('window.navGuestLocal = {')
        self.assertNotIn('faviconLocalize', self.template[local_start:])

    def test_localize_entries_in_manage_and_template(self):
        for token in ('localizeAll', 'localizeFavicons'):
            self.assertIn(token, self.mg_js)
        for token in ('card.cache-all-icons', 'tip.localize_all_hint'):
            self.assertIn(token, self.template)


class GuestToolCatOrderTests(SimpleTestCase):
    """B 线:工具分组顺序两级推导 + 独立隐藏,与书签大类显隐完全隔离。"""

    def setUp(self):
        self.template = nav_sites_source()

    @staticmethod
    def _body(src, name):
        start = src.index('function ' + name + '(')
        nxt = src.find('function ', start + 1)
        return src[start:nxt if nxt > 0 else len(src)]

    def test_tool_cat_keys_and_order_resolution(self):
        for token in ('navGuestToolCatOrderV1', 'navGuestToolCatHiddenV1'):
            self.assertIn(token, self.template)
        self.assertIn('toolCatList', self.template)
        self.assertIn('groupOrder()', self.template)
        # 排序推导只读 groupOrder().order,不联动书签大类 hidden
        body = self._body(self.template, 'toolCatList')
        self.assertNotIn('.hidden', body)

    def test_tool_cat_actions_api_and_hidden_panel(self):
        for token in ('moveToolCat', 'setToolCatHidden', 'toolCatOrder',
                      'toolCatHidden', 'resetToolCatOrder'):
            self.assertIn(token, self.template)
        move_body = self._body(self.template, 'moveToolCat')
        for action in ("'top'", "'bottom'", "'up'", "'down'"):
            self.assertIn(action, move_body)
        self.assertIn('已隐藏分组', self.template)
        # 旧键缺失时归一化回退空数组,不抛错
        self.assertIn('{ order: [] }', self.template)
        self.assertIn('{ hidden: [] }', self.template)


class GuestLinkCheckPromptTests(SimpleTestCase):
    """C 线:链接检测 / AI 提示词 / 粘贴导入(保养模块本机闭环)。"""

    def setUp(self):
        base = Path(__file__).resolve().parent / 'static' / 'js'
        self.care_js = (base / 'nav-guest-care.js').read_text(encoding='utf-8')

    def test_link_check_view_and_probe(self):
        js = self.care_js
        for token in ('navGuestLinkModal', '链接检测', "switchView('link')", 'runLinkCheck',
                      'concurrency = 4', 'PROBE_TIMEOUT = 7000', 'linkSelected', 'recordCheck'):
            self.assertIn(token, js)
        for state in ("'all'", "'dead'", "'untested'", "'ok'"):
            self.assertIn(state, js)
        # 探测走 AI probe 包装;care 模块自身不直接 fetch,不伪造状态码
        self.assertIn('navGuestAi.probe', js)
        self.assertNotIn('statusCode', js)
        self.assertNotIn('fetch(', js)

    def test_prompts_vocab_and_editable_inputs(self):
        js = self.care_js
        for token in ('只输出 JSON 数组', '不要编造不存在的网址', '无法确定就留空'):
            self.assertIn(token, js)
        for token in ('new_url', 'fixed_url', 'tags', 'tagVocab()', 'categories()'):
            self.assertIn(token, js)
        for token in ('ngcPromptInput', 'ngcImportInput'):
            self.assertIn(token, js)

    def test_reply_parse_json_and_text_branches(self):
        js = self.care_js
        self.assertIn('parseAiReply', js)
        # 围栏剥离 + JSON [..] 提取 + 纯文本 -> / => 双分支
        self.assertIn('```', js)
        self.assertIn("indexOf('['),", js)
        self.assertIn("lastIndexOf(']')", js)
        self.assertIn('->', js)
        self.assertIn('=>', js)

    def test_apply_conflict_rollback_and_copy_fallback(self):
        js = self.care_js
        for token in ('applyLinkFix', 'L.patch(', 'rollbackSnaps',
                      'ngcFillModeFill', 'ngcFillModeOverwrite', '仅补空字段', '覆盖已有'):
            self.assertIn(token, js)
        self.assertIn('navigator.clipboard', js)
        self.assertIn('execCommand', js)


class SnapshotSignalTests(TestCase):
    """写库后防抖刷新公开快照:信号已挂到 NavSite / NavCategory。"""

    def test_signals_connected_to_site_and_category(self):
        from django.db.models.signals import post_delete, post_save
        from .models import NavCategory, NavPublicConfig, NavSite  # noqa: F401
        import nav.signals as signals

        def uids(signal):
            return {entry[0][0] for entry in signal.receivers if entry[0][0]}

        self.assertIn('nav-site-snapshot-save', uids(post_save))
        self.assertIn('nav-site-snapshot-delete', uids(post_delete))
        self.assertIn('nav-cat-snapshot-save', uids(post_save))
        self.assertIn('nav-cat-snapshot-delete', uids(post_delete))
        # 快照纯函数与命令共用同一份白名单输出
        payload = signals.public_payload()
        self.assertEqual(payload['format'], 'nav-public')


class PublicSnapshotTests(TestCase):
    def setUp(self):
        NavSite.objects.all().delete()
        NavCategory.objects.all().delete()
        NavCategory.objects.create(name='工具', order=1)
        NavCategory.objects.create(name='私密', order=2, hidden=True)
        NavSite.objects.create(
            name='内置站', url='https://builtin.example.com/', category='工具',
            is_builtin=True, description='内置',
        )
        NavSite.objects.create(
            name='自定义站', url='https://custom.example.com/', category='工具',
            description='自定义', tags=['示例'], order=3,
        )
        NavSite.objects.create(
            name='隐藏分类站', url='https://hidden.example.com/', category='私密',
        )
        NavSite.objects.create(
            name='休眠站', url='https://sleep.example.com/', category='工具',
            archived_at=timezone.now(),
        )

    def test_command_writes_public_json_without_private_fields(self):
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / 'guest' / 'nav-public.json'
            call_command('export_nav_public', output=str(output), verbosity=0)
            self.assertTrue(output.exists())
            payload = json.loads(output.read_text(encoding='utf-8'))

        self.assertEqual(payload['format'], 'nav-public')
        self.assertEqual(payload['version'], 1)
        self.assertTrue(payload['brand']['name'])
        self.assertEqual(payload['categories'], ['工具'])
        names = {row['name'] for row in payload['sites']}
        self.assertEqual(names, {'内置站', '自定义站'})
        # 公开快照不携带主人侧使用统计 / 休眠状态
        self.assertNotIn('click_count', payload['sites'][0])
        self.assertNotIn('archived', payload['sites'][0])
        self.assertNotIn('is_builtin', payload['sites'][0])
        self.assertEqual(payload['sites'][1]['tags'], ['示例'])


class GuestSnapshotManageTests(_StaticGuestPagesMixin, TestCase):
    """访客也能用站点编辑/删除、分类菜单、新建站点、多选;但全部只写本机覆盖。"""

    def setUp(self):
        self.html = self.guest
        base = Path(__file__).resolve().parent
        self.tpl = nav_sites_source()
        self.card_tpl = (base / 'templates' / 'nav' / 'components' / '_nav_site_card.html').read_text(encoding='utf-8')
        self.css = (base / 'static' / 'css' / 'nav-sites.css').read_text(encoding='utf-8')
        self.snap_js = (base / 'static' / 'js' / 'nav-guest-snapshot.js').read_text(encoding='utf-8')
        self.mg_js = (base / 'static' / 'js' / 'nav-guest-manage.js').read_text(encoding='utf-8')

    def test_site_and_category_controls_are_unlocked(self):
        # 真正写库的入口仍在;快照站点的编辑/删除/分类/新建/多选已改为本机覆盖,不再置灰
        style = self.html[self.html.find('<style>'):self.html.find('</style>')]
        for sel in ('.site-edit', '.site-del', '.nav-cat-menu', '.nav-cat-add', '#navBulkToggle'):
            self.assertNotIn(sel, style)
        # 工具编辑/删除与主人维护入口仍保留灰化
        self.assertIn('.tool-edit', style)
        self.assertIn('#navResetBtn', style)
        # 2026-12-12:多选钮已上移到主区视图条;id 保留,按钮不带 disabled
        self.assertIn('id="navBulkToggle"', self.html)
        self.assertNotIn('id="navBulkToggle" class="nav-chip nav-chip--icon"', self.html)
        btn_tag = self.html.split('id="navBulkToggle"', 1)[1].split('>', 1)[0]
        self.assertNotIn('disabled', btn_tag)

    def test_snapshot_override_api_and_script_are_exposed(self):
        src = guest_runtime_source(self.html)
        for token in ('navGuestSnapshotOverridesV1', 'snapshotCardData', 'updateSnapshot',
                      'deleteSnapshot', 'snapshotHiddenCount', 'restoreSnapshots',
                      'nav-guest-snapshot.js'):
            self.assertIn(token, src)
        for token in ('toggleBulk', 'editSite', 'hideSite', 'renderHiddenBar',
                      'ngSnapBulkBar', 'navGuestCatLabel', 'snapshotCardData', 'deleteSnapshot'):
            self.assertIn(token, self.snap_js)
        # 真正写本机覆盖的 updateSnapshot 在管理组件里,由快照编辑分支调用
        self.assertIn('updateSnapshot', self.mg_js)

    def test_snapshot_bulk_copy_and_large_select_guard(self):
        # D7 访客快照多选与主人侧同一口径:0 项文案、全选范围、>10 二次确认
        for token in ("'已选 0 项'", '全选当前可见', 'tip.n', '（{n} 项）', 'cards.length > 10',
                      '一次选中', 'confirmLabel'):
            self.assertIn(token, self.snap_js)

    def test_snapshot_cards_carry_stable_url_and_local_override_write(self):
        # 删除按钮带原始 URL:访客不会用 pk 去猜服务端数据
        self.assertIn('class="site-del" data-id="{{ site.pk }}" data-url="{{ site.url }}"', self.card_tpl)
        # 快照编辑走 updateSnapshot(写本机覆盖),不走主人 AJAX
        self.assertIn('updateSnapshot(editOldUrl', self.mg_js)
        self.assertIn('编辑访客视图（只存本机）', self.mg_js)
        # 快照卡片分类标题有独立 span,便于本机重命名而不改服务端
        self.assertIn('class="nav-cat-name"', self.tpl)
        self.assertIn('.nav-cat-name', self.css)


class SplitModuleRegressionTests(SimpleTestCase):
    """2026-12-19 前端拆分回归守卫:抽出的模块别把闭包内 helper / 配置变量落在门外。"""

    def test_guest_local_restores_setFavLetter(self):
        js = static_text('js/nav-guest-local.js')
        self.assertIn('function setFavLetter(', js)
        self.assertIn('setFavLetter(col.querySelector', js)

    def test_guest_snapshot_override_syncs_main_card_metadata(self):
        # 访客改快照站名称/URL 后,子页弹窗读的 data-name / data-main-url 也要跟着新值
        js = static_text('js/nav-guest-local.js')
        self.assertIn("a.setAttribute('data-main-url', p.url)", js)
        self.assertIn("a.setAttribute('data-name', p.name)", js)
        self.assertIn("col.setAttribute('data-name', p.name)", js)

    def test_owner_ops_urls_visible_to_both_blocks(self):
        js = static_text('js/nav-owner-ops.js')
        self.assertEqual(js.count('var NAV_OWNER_URLS = {};'), 1)
        self.assertLess(js.index('var NAV_OWNER_URLS = {};'),
                        js.index("var sel = document.getElementById('navGuestScope')"))
        self.assertIn('NAV_OWNER_URLS.quizConfig', js)


class GuestScopeTests(TestCase):
    """游客页公开范围：public（全部未隐藏站点）/ builtin（仅内置站点）。"""

    def setUp(self):
        NavSite.objects.all().delete()
        NavCategory.objects.all().delete()
        NavPublicConfig.objects.all().delete()
        NavCategory.objects.create(name='内置网站', order=1, hidden=True)
        NavCategory.objects.create(name='工具', order=2)
        NavCategory.objects.create(name='私密', order=3, hidden=True)
        NavSite.objects.create(
            name='内置站', url='https://builtin.example.com/', category='内置网站',
            is_builtin=True,
        )
        NavSite.objects.create(
            name='自定义站', url='https://custom.example.com/', category='工具',
            description='自定义',
        )
        NavSite.objects.create(
            name='隐藏分类站', url='https://hidden.example.com/', category='私密',
        )
        NavSite.objects.create(
            name='休眠内置站', url='https://sleep-builtin.example.com/', category='内置网站',
            is_builtin=True, archived_at=timezone.now(),
        )

    def test_public_scope_excludes_hidden_and_archived(self):
        from .management.commands.export_nav_public import public_payload
        payload = public_payload(scope=NavPublicConfig.SCOPE_PUBLIC)
        self.assertEqual(payload['scope'], 'public')
        names = {row['name'] for row in payload['sites']}
        self.assertEqual(names, {'自定义站'})

    def test_builtin_scope_keeps_builtin_even_if_category_hidden(self):
        from .management.commands.export_nav_public import public_payload
        payload = public_payload(scope=NavPublicConfig.SCOPE_BUILTIN)
        self.assertEqual(payload['scope'], 'builtin')
        names = {row['name'] for row in payload['sites']}
        self.assertEqual(names, {'内置站'})
        self.assertEqual(payload['categories'], ['内置网站'])

    def test_api_switches_scope_and_regenerates_snapshot(self):
        with mock.patch('nav.signals.write_public_snapshot', return_value=True) as write:
            resp = self.client.post(
                reverse('api_nav_guest_scope'),
                data=json.dumps({'scope': 'builtin'}),
                content_type='application/json',
            )
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data['status'], 'ok')
        self.assertEqual(data['scope'], 'builtin')
        self.assertEqual(data['sites'], 1)
        self.assertEqual(NavPublicConfig.current().scope, 'builtin')
        write.assert_called_once()
        self.assertEqual(True, write.call_args.kwargs.get('force'))
        self.assertIn('payload', write.call_args.kwargs)

    def test_api_rejects_invalid_scope(self):
        resp = self.client.post(
            reverse('api_nav_guest_scope'),
            data=json.dumps({'scope': 'nope'}),
            content_type='application/json',
        )
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(NavPublicConfig.current().scope, 'public')


class S1MenuAndLoginContractTests(_StaticGuestPagesMixin, TestCase):
    """S1 菜单结构与登录入口(2026-11-21):C1/C2/C4/C5/C6/C7/B6 静态契约。"""

    def setUp(self):
        self.template = nav_sites_source()

    def test_owner_data_actions_moved_to_maintenance(self):
        # C1(2026-12-12):数据动作从「···」移入维护页,入口 id 与行为不动
        sort_tab = self.owner.split('id="setTabSort"', 1)[1].split('id="navBasketDrawer"', 1)[0]
        for label in ('服务端数据', '本机数据'):
            self.assertRegex(sort_tab, r'class="nav-set-h"[^>]*>' + re.escape(label))
        self.assertIn('id="navDataCard"', sort_tab)
        menu = self.owner.split('nav-more-menu', 1)[1].split('</ul>', 1)[0]
        for bid in ('navExportBtn', 'navImportBtn', 'navExportBookmarkBtn'):
            self.assertEqual(1, self.owner.count('id="%s"' % bid))
            self.assertIn('id="%s"' % bid, sort_tab)
            self.assertNotIn(bid, menu)
        for label in ('服务端数据', '本机数据'):
            self.assertNotIn('nav-menu-label">%s</li>' % label, menu)

    def test_guest_data_actions_moved_to_maintenance(self):
        # 2026-12-12:访客的导入/导出/整包/文件夹/WebDAV 也收进维护页,菜单只留本机工具
        sort_tab = self.guest.split('id="setTabSort"', 1)[1].split('id="navBasketDrawer"', 1)[0]
        for token in ('navGuestImportBtn', 'navGuestExportHtml', 'navGuestExportGuestJson',
                      'data-nav-backup', 'data-nav-fs-save', 'data-nav-fs-open',
                      'data-nav-restore', 'data-nav-webdav'):
            self.assertIn(token, sort_tab)
        self.assertIn('id="navGuestDataCard"', sort_tab)
        self.assertIn('本机数据与备份', sort_tab)
        menu = self.guest.split('nav-more-menu', 1)[1].split('</ul>', 1)[0]
        for token in ('navGuestImportBtn', 'navGuestExportHtml', 'navGuestExportGuestJson',
                      'data-nav-backup', 'data-nav-fs-save', 'data-nav-fs-open',
                      'data-nav-restore', 'data-nav-webdav'):
            self.assertNotIn(token, menu)
        self.assertNotIn('本机数据与备份', menu)

    def test_guest_add_button_copy_says_local(self):
        # C2:访客「添加站点」可见文案收短为「添加本机」——与主人「添加站点」等宽,顶栏 chip 位置两端对齐;id/aria-label/tooltip 保留
        self.assertIn('id="navGuestAddBtn"', self.guest)
        self.assertIn('aria-label="添加本机站点"', self.guest)
        self.assertIn('<span data-i18n="menu.add-local">添加本机</span>', self.guest)
        self.assertNotIn('<span>添加站点</span>', self.guest)

    def test_guest_menu_merged_two_rows(self):
        # C5:统计/足迹 一行,保养/图标 一行;四个属性与 tooltip 全部保留
        for attr in ('data-nav-stats', 'data-nav-foot', 'data-nav-care', 'data-nav-localize-all'):
            self.assertIn(attr, self.guest)
        self.assertEqual(self.guest.count('<li class="d-flex gap-1'), 2)
        first_row = self.guest[self.guest.index('data-nav-stats'):self.guest.index('data-nav-stats') + 420]
        self.assertIn('data-nav-foot', first_row)
        second_row = self.guest[self.guest.index('data-nav-care'):self.guest.index('data-nav-care') + 420]
        self.assertIn('data-nav-localize-all', second_row)

    def test_guest_bookmark_json_label_drops_version(self):
        # C6:版本号字样去掉,格式常量与文件名不受影响
        self.assertIn('data-i18n="menu.guest-bookmarks-json"', self.guest)
        self.assertNotIn('访客书签 JSON(v2)', self.guest)
        self.assertNotIn('打包成 v2 JSON', self.guest)

    def test_upload_icons_and_new_tips(self):
        # C7:两处上传工具图标换 fa-upload;导出书签/统计/足迹补 tooltip,说清数据侧
        # 2026-11-28:工具区空态改为双端共用——访客点同一块 #toolsEmpty
        # 也进本机工具上传;不再为了隐藏入口把整块删掉(那会让访客页面比主人矮 48px)
        self.assertNotIn('id="navGuestToolBtn"', self.guest)
        self.assertIn('id="toolsEmpty"', self.guest)
        self.assertIn('<i class="fas fa-upload"></i><span data-i18n="card.upload-tool">上传工具</span>', self.owner)
        self.assertNotIn('<i class="fas fa-screwdriver-wrench"></i>上传工具', self.guest)
        self.assertNotIn('<i class="fas fa-screwdriver-wrench"></i>上传工具', self.owner)
        self.assertIn('id="navGuestExportHtml" data-tip="浏览器收藏夹格式 HTML', self.guest)
        self.assertIn('data-nav-stats data-tip="本机书签的使用与点击统计', self.guest)
        self.assertIn('data-nav-foot data-tip="本机足迹的点击热力图', self.guest)
        self.assertIn('data-nav-foot data-tip="本机足迹的点击热力图', self.owner)

    def test_cmd_palette_hint_says_local(self):
        # B6:命令面板整包备份/恢复 hint 不再写 JSON,统一为本机口径
        js = (Path(__file__).resolve().parent / 'static' / 'js' / 'nav-cmd.js').read_text(encoding='utf-8')
        self.assertIn("id: 'backup',", js)
        self.assertIn("titleZh: '整包备份'", js)
        self.assertIn("hintKey: 'gm.local', hintZh: '本机'", js)
        self.assertIn("id: 'restore',", js)
        self.assertIn("titleKey: 'menu.full-restore-local', titleZh: '整包恢复(本机)'", js)
        self.assertNotIn("hint: 'JSON'", js)


TOKEN = 'owner-secret'


class NavIdentityTests(TestCase):
    def setUp(self):
        NavSite.objects.all().delete()
        # 放一条站点：既是主人页有内容可渲染，也避免 `_seed_nav_sites()` 拖慢用例
        NavSite.objects.create(name='身份测试站', url='https://id.example.com/',
                               category='工具', description='测试用')
        self._env_patch = mock.patch.dict(os.environ, {}, clear=False)
        self._env_patch.start()
        os.environ.pop('NAV_WRITE_TOKEN', None)
        self.addCleanup(self._env_patch.stop)

    def _enable_token(self, token=TOKEN):
        os.environ['NAV_WRITE_TOKEN'] = token

    def _is_owner_page(self, resp):
        # 访客态与主人页现在是同一套模板,唯一的稳定分界是模板输出的
        # `window.NAV_GUEST_MODE = true`;脚本里的属性名本身在主客两态都会出现。
        return b'window.NAV_GUEST_MODE = true;' not in resp.content

    def test_guest_order_follows_owner_order_field(self):
        """2026-12-13:主人拖拽写的是 order,访客页必须同序,不能退回建档顺序。"""
        from .nav_access import _guest_groups
        snapshot = {
            'categories': ['工具'],
            'sites': [
                {'name': '甲', 'url': 'https://a.example.com/', 'category': '工具',
                 'subcat': '', 'order': 3},
                {'name': '乙', 'url': 'https://b.example.com/', 'category': '工具',
                 'subcat': '', 'order': 1},
                {'name': '丙', 'url': 'https://c.example.com/', 'category': '工具',
                 'subcat': '', 'order': 2},
            ],
        }
        groups, _order = _guest_groups(snapshot)
        names = [row['name'] for row in groups[0]['items'][0][1]]
        self.assertEqual(names, ['乙', '丙', '甲'])

    # --- 未配置令牌:保持历史行为 -------------------------------------------
    def test_without_token_always_owner_page(self):
        resp = self.client.get(reverse('nav_sites'))
        self.assertEqual(200, resp.status_code)
        self.assertTrue(self._is_owner_page(resp))
        self.assertNotIn(b'window.NAV_GUEST_MODE = true;', resp.content)

    # --- 配置令牌后的三种来源 ---------------------------------------------
    def test_same_url_falls_back_to_guest_without_token(self):
        self._enable_token()
        with patch('config.middleware.public_gate', return_value={'enabled': False}):
            with self.assertNumQueries(1):
                resp = self.client.get(reverse('nav_sites'))
        self.assertEqual(200, resp.status_code)
        self.assertFalse(self._is_owner_page(resp))
        self.assertIn(b'NAV_GUEST_MODE', resp.content)
        # 访客分支不查库:测试库里的这条站点不能出现在 HTML 里
        self.assertNotIn('身份测试站', resp.content.decode('utf-8'))

    def test_cookie_token_opens_owner_page(self):
        self._enable_token()
        self.client.cookies['nav_token'] = TOKEN
        resp = self.client.get(reverse('nav_sites'))
        self.assertEqual(200, resp.status_code)
        self.assertTrue(self._is_owner_page(resp))
        self.assertContains(resp, '身份测试站')

    def test_header_token_opens_owner_page(self):
        self._enable_token()
        resp = self.client.get(reverse('nav_sites'), HTTP_X_NAV_WRITE_TOKEN=TOKEN)
        self.assertTrue(self._is_owner_page(resp))

    def test_query_token_opens_owner_page_and_sets_cookie(self):
        self._enable_token()
        resp = self.client.get(reverse('nav_sites'), {'nav_token': TOKEN})
        self.assertTrue(self._is_owner_page(resp))
        self.assertEqual(TOKEN, resp.cookies['nav_token'].value)

    def test_wrong_token_stays_guest(self):
        self._enable_token()
        self.client.cookies['nav_token'] = 'wrong'
        resp = self.client.get(reverse('nav_sites'))
        self.assertFalse(self._is_owner_page(resp))
        self.assertIn(b'NAV_GUEST_MODE', resp.content)

    def test_guest_branch_never_leaks_owner_data(self):
        """访客页不能出现数据库里的站点:它连库都不查,站点来自公开快照。"""
        self._enable_token()
        resp = self.client.get(reverse('nav_sites'))
        html = resp.content.decode('utf-8')
        self.assertNotIn('身份测试站', html)
        self.assertNotIn('https://id.example.com/', html)

    # --- 兼容入口 ----------------------------------------------------------
    def test_guest_route_stays_guest_even_with_owner_cookie(self):
        self._enable_token()
        self.client.cookies['nav_token'] = TOKEN
        with patch('config.middleware.public_gate', return_value={'enabled': False}):
            with self.assertNumQueries(1):
                resp = self.client.get(reverse('nav_guest'))
        self.assertFalse(self._is_owner_page(resp))
        self.assertIn(b'NAV_GUEST_MODE', resp.content)

    # --- 登录 / 退出 -------------------------------------------------------
    def test_login_with_correct_token_sets_cookie(self):
        self._enable_token()
        resp = self.client.post(reverse('nav_login'), data='{"token": "%s"}' % TOKEN,
                                content_type='application/json')
        self.assertEqual(200, resp.status_code)
        self.assertEqual('ok', resp.json()['status'])
        cookie = resp.cookies['nav_token']
        self.assertEqual(TOKEN, cookie.value)
        self.assertTrue(cookie['httponly'])
        self.assertEqual('Lax', cookie['samesite'])
        # 带上这个 cookie,同一个地址就是主人页
        self.client.cookies['nav_token'] = TOKEN
        self.assertTrue(self._is_owner_page(self.client.get(reverse('nav_sites'))))

    def test_login_form_post_also_works(self):
        self._enable_token()
        resp = self.client.post(reverse('nav_login'), {'token': TOKEN})
        self.assertEqual(200, resp.status_code)
        self.assertEqual(TOKEN, resp.cookies['nav_token'].value)

    def test_login_with_wrong_token_is_403(self):
        self._enable_token()
        resp = self.client.post(reverse('nav_login'), data='{"token": "nope"}',
                                content_type='application/json')
        self.assertEqual(403, resp.status_code)
        self.assertNotIn('nav_token', resp.cookies)

    def test_login_without_token_is_400(self):
        self._enable_token()
        resp = self.client.post(reverse('nav_login'), data='{}', content_type='application/json')
        self.assertEqual(400, resp.status_code)

    def test_login_when_token_not_configured(self):
        """没配令牌时不报错,直接告诉前端"不用登录";不写 cookie 也不重要。"""
        resp = self.client.post(reverse('nav_login'), data='{"token": "x"}',
                                content_type='application/json')
        self.assertEqual(200, resp.status_code)
        self.assertFalse(resp.json()['token_required'])

    def test_login_requires_post(self):
        self.assertEqual(405, self.client.get(reverse('nav_login')).status_code)

    def test_logout_clears_cookie(self):
        self._enable_token()
        self.client.cookies['nav_token'] = TOKEN
        resp = self.client.post(reverse('nav_logout'))
        self.assertEqual(200, resp.status_code)
        self.assertEqual('', resp.cookies['nav_token'].value)
        # 清掉之后同一个地址变回访客页
        self.client.cookies.pop('nav_token', None)
        self.assertFalse(self._is_owner_page(self.client.get(reverse('nav_sites'))))


CONFIG = {
    'gate_enabled': True,
    'quiz_question': '本站标题里的第二个字是什么？',
    'quiz_answers': '花\n寻',
    'quiz_hint': '两个字，跟导航有关',
}


GATE = {
    'enabled': True,
    'question': CONFIG['quiz_question'],
    'hint': CONFIG['quiz_hint'],
    'key': quiz_gate_key(CONFIG['quiz_question'], CONFIG['quiz_answers']),
}


class QuizGateTests(TestCase):
    def setUp(self):
        middleware.reset_quiz_rate_limit()
        self.env = patch.dict(os.environ, {'NAV_WRITE_TOKEN': 'owner-secret'}, clear=False)
        self.env.start()
        self.addCleanup(self.env.stop)
        NavPublicConfig.objects.update_or_create(pk=1, defaults=CONFIG)

    def _gate(self, **extra):
        """两处一起 patch:中间件与答题页视图各自 import 了一份 public_gate。"""
        gate = dict(GATE)
        gate.update(extra)
        stack = ExitStack()
        stack.enter_context(patch('config.middleware.public_gate', return_value=gate))
        stack.enter_context(patch('nav.views_nav_quiz.public_gate', return_value=gate))
        return stack

    # ---------- 门本身 ----------

    def _gate_off(self):
        stack = ExitStack()
        off = {'enabled': False}
        stack.enter_context(patch('config.middleware.public_gate', return_value=off))
        stack.enter_context(patch('nav.views_nav_quiz.public_gate', return_value=off))
        return stack

    def test_disabled_lets_everyone_in(self):
        with self._gate_off():
            self.assertEqual(self.client.get(reverse('nav_guest')).status_code, 200)

    def test_no_owner_token_means_no_gate(self):
        """没配 NAV_WRITE_TOKEN = 单机自用,谁都是主人,不能被题挡在外面。"""
        with patch.dict(os.environ, {'NAV_WRITE_TOKEN': ''}, clear=False):
            with self._gate():
                self.assertEqual(self.client.get(reverse('nav_guest')).status_code, 200)

    def test_guest_page_redirects_to_quiz(self):
        with self._gate():
            resp = self.client.get(reverse('nav_guest'))
            self.assertEqual(resp.status_code, 302)
            self.assertIn('/nav/quiz/', resp['Location'])

    def test_guest_api_blocked(self):
        with self._gate():
            resp = self.client.get('/api/nav/bing-bg/')
            self.assertEqual(resp.status_code, 403)
            self.assertIn('答对', resp.json()['message'])

    def test_owner_bypasses_gate(self):
        with self._gate():
            resp = self.client.get(reverse('nav_guest'), HTTP_X_NAV_WRITE_TOKEN='owner-secret')
            self.assertEqual(resp.status_code, 200)

    # ---------- 答题页 ----------

    def test_quiz_page_shows_question(self):
        with self._gate():
            resp = self.client.get('/nav/quiz/')
            self.assertEqual(resp.status_code, 200)
            self.assertContains(resp, '本站标题里的第二个字是什么')
            self.assertContains(resp, '两个字，跟导航有关')

    def test_quiz_page_redirects_when_disabled(self):
        with self._gate_off():
            resp = self.client.get('/nav/quiz/')
            self.assertEqual(resp.status_code, 302)

    def test_correct_answer_gets_pass_cookie(self):
        with self._gate():
            with patch('nav.views_nav_quiz.public_gate', return_value=GATE):
                resp = self.client.post('/nav/quiz/', {'answer': '花', 'next': '/nav/'})
            self.assertEqual(resp.status_code, 302)
            self.assertEqual(resp['Location'], '/nav/')
            cookie = resp.cookies.get(middleware.NAV_QUIZ_COOKIE)
            self.assertIsNotNone(cookie)
            self.assertEqual(cookie.value, middleware.quiz_pass_token(GATE['key']))
            self.assertEqual(self.client.get(reverse('nav_guest')).status_code, 200)

    def test_answer_is_case_insensitive_and_trimmed(self):
        NavPublicConfig.objects.filter(pk=1).update(quiz_answers='Alpha')
        with self._gate():
            with patch('nav.views_nav_quiz.public_gate', return_value=GATE):
                resp = self.client.post('/nav/quiz/', {'answer': '  alpha  '})
            self.assertEqual(resp.status_code, 302)

    def test_wrong_answer_shows_error_without_cookie(self):
        with self._gate():
            with patch('nav.views_nav_quiz.public_gate', return_value=GATE):
                resp = self.client.post('/nav/quiz/', {'answer': '错的'})
            self.assertEqual(resp.status_code, 200)
            self.assertNotIn(middleware.NAV_QUIZ_COOKIE, resp.cookies)
            self.assertContains(resp, '不对')

    def test_rate_limited_after_eight_failures(self):
        with self._gate():
            with patch('nav.views_nav_quiz.public_gate', return_value=GATE):
                for _ in range(middleware.NAV_QUIZ_FAIL_MAX):
                    self.client.post('/nav/quiz/', {'answer': '错的'})
                resp = self.client.post('/nav/quiz/', {'answer': '花'})
            self.assertEqual(resp.status_code, 429)

    def test_changing_question_kicks_old_pass(self):
        """换题/改答案 → key 变 → 老 cookie 立刻失效。"""
        with self._gate():
            with patch('nav.views_nav_quiz.public_gate', return_value=GATE):
                self.client.post('/nav/quiz/', {'answer': '花'})
            self.assertEqual(self.client.get(reverse('nav_guest')).status_code, 200)
        with self._gate(key='k-test-002'):
            self.assertEqual(self.client.get(reverse('nav_guest')).status_code, 302)

    def test_forged_pass_cookie_rejected(self):
        with self._gate():
            self.client.cookies[middleware.NAV_QUIZ_COOKIE] = 'deadbeefdeadbeefdeadbeef'
            self.assertEqual(self.client.get(reverse('nav_guest')).status_code, 302)

    def test_next_is_restricted_to_local_paths(self):
        with self._gate():
            with patch('nav.views_nav_quiz.public_gate', return_value=GATE):
                resp = self.client.post('/nav/quiz/', {'answer': '花', 'next': '//evil.example/'})
            self.assertEqual(resp['Location'], '/nav/')

    # ---------- 后台配置 ----------

    def test_config_api_get_returns_answers_for_owner(self):
        with patch.dict(os.environ, {'NAV_WRITE_TOKEN': ''}, clear=False):
            resp = self.client.get(reverse('api_nav_quiz_config'))
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(resp.json()['config']['answers'], '花\n寻')

    def test_config_api_denies_guest(self):
        resp = self.client.post(reverse('api_nav_quiz_config'),
                                data='{"enabled": false}', content_type='application/json')
        self.assertEqual(resp.status_code, 403)

    def test_config_api_saves_and_refreshes_snapshot(self):
        with patch.dict(os.environ, {'NAV_WRITE_TOKEN': ''}, clear=False):
            with patch('nav.views_nav_quiz.write_public_snapshot') as snap:
                resp = self.client.post(reverse('api_nav_quiz_config'),
                                        data='{"enabled": true, "question": "1+1=?", '
                                             '"answers": "2\\n二", "hint": "很简单"}',
                                        content_type='application/json')
            self.assertEqual(resp.status_code, 200)
            self.assertTrue(resp.json()['enabled'])
            snap.assert_called_once_with(force=True)
            # 保存后必须清掉准入缓存,否则要等 2 分钟才生效
            middleware.reset_gate_cache()
        cfg = NavPublicConfig.current()
        self.assertEqual(cfg.quiz_question, '1+1=?')
        self.assertTrue(cfg.accepts('二'))

    def test_config_api_rejects_enable_without_question(self):
        with patch.dict(os.environ, {'NAV_WRITE_TOKEN': ''}, clear=False):
            resp = self.client.post(reverse('api_nav_quiz_config'),
                                    data='{"enabled": true, "question": "", "answers": ""}',
                                    content_type='application/json')
            self.assertEqual(resp.status_code, 400)
            self.assertIn('题目', resp.json()['message'])

    def test_config_api_disables(self):
        with patch.dict(os.environ, {'NAV_WRITE_TOKEN': ''}, clear=False):
            with patch('nav.views_nav_quiz.write_public_snapshot'):
                resp = self.client.post(reverse('api_nav_quiz_config'),
                                        data='{"enabled": false, "question": "", "answers": ""}',
                                        content_type='application/json')
            self.assertEqual(resp.status_code, 200)
            self.assertFalse(resp.json()['enabled'])

    # ---------- 迁移没跑时的降级 ----------

    def test_owner_page_survives_missing_migration(self):
        """线上少跑一次迁移(缺 gate_enabled 列)时,主人页不能整站 500。

        2026-11-25 用户实测:填主人口令后 500 —— 就是这条。页面走 safe_current 回退。
        """
        from django.db import OperationalError
        err = OperationalError('no such column: navpublicconfig.gate_enabled')
        with patch('nav.models.NavPublicConfig.current', side_effect=err):
            with patch.dict(os.environ, {'NAV_WRITE_TOKEN': ''}, clear=False):
                resp = self.client.get(reverse('nav_sites'))
        self.assertEqual(resp.status_code, 200)
        self.assertIn(b'navQuizSave', resp.content)      # 设置段照常渲染,只是默认关闭

    def test_config_api_explains_missing_migration(self):
        from django.db import OperationalError
        err = OperationalError('no such column: navpublicconfig.gate_enabled')
        with patch('nav.models.NavPublicConfig.current', side_effect=err):
            with patch.dict(os.environ, {'NAV_WRITE_TOKEN': ''}, clear=False):
                resp = self.client.post(reverse('api_nav_quiz_config'),
                                        data='{"enabled": true}', content_type='application/json')
        self.assertEqual(resp.status_code, 500)
        self.assertIn('migrate', resp.json()['message'])


class GuestWebdavContractTests(_StaticGuestPagesMixin, TestCase):
    def setUp(self):
        base = Path(__file__).resolve().parent / 'static' / 'js'
        self.js = (base / 'nav-webdav.js').read_text(encoding='utf-8')
        self.backup = (base / 'nav-backup.js').read_text(encoding='utf-8')

    def test_webdav_available_in_both_modes(self):
        """2026-12-31：主人端也补齐 WebDAV 备份入口，与游客端共用同一套前端直连实现。"""
        for html in (self.guest, self.owner):
            self.assertIn('data-nav-webdav', html)
            self.assertIn('navWebdavModal', html)
            self.assertIn('js/nav-webdav.js', html)

    def test_direct_browser_webdav_no_owner_api(self):
        for token in ('PROPFIND', 'PUT', 'GET', 'Authorization', 'Basic ', 'Depth',
                      'CORS', 'navGuestWebdavV1'):
            self.assertIn(token, self.js)
        # 游客能力不得夹带任何服务端写接口
        self.assertNotIn('/api/nav/', self.js)
        self.assertNotIn('fetch(\'/api/', self.js)
        # 备份 / 恢复走既有整包管道
        self.assertIn('navBackup.collect', self.js)
        self.assertIn('navBackup.restoreObject', self.js)
        self.assertIn("format: FORMAT", self.backup)

    def test_backup_excludes_credentials(self):
        self.assertIn("SKIP_KEYS = {'navGuestWebdavV1': 1}", self.backup)
        self.assertIn('!SKIP_KEYS[k]', self.backup)




class GuestFolderBackupTests(_StaticGuestPagesMixin, TestCase):
    def setUp(self):
        # 本机 .env 可能配了 NAV_WRITE_TOKEN;这组用例要同时拿到访客页与主人页,
        # 显式把令牌清空,避免 /nav/ 被判成访客态。
        self.env_patch = mock.patch.dict(os.environ, {'NAV_WRITE_TOKEN': ''})
        self.env_patch.start()
        self.addCleanup(self.env_patch.stop)
        self.fs = (NAV_DIR / 'static' / 'js' / 'nav-fs-backup.js').read_text(encoding='utf-8')
        self.backup = (NAV_DIR / 'static' / 'js' / 'nav-backup.js').read_text(encoding='utf-8')

    def test_entry_and_module_are_guest_only(self):
        for token in ('data-nav-fs-save', 'data-nav-fs-open', 'js/nav-fs-backup.js'):
            self.assertIn(token, self.guest)
            self.assertNotIn(token, self.owner)
        self.assertIn('if (!window.NAV_GUEST_MODE) return;', self.fs)

    def test_file_system_access_contract(self):
        for token in ('showDirectoryPicker', 'isSecureContext', 'getFileHandle',
                      'createWritable', 'queryPermission', 'requestPermission',
                      'entries', 'getFile', 'navBackup.collect',
                      'navBackup.restoreObject', 'navFsBackupModal',
                      'navFsChoose', 'navFsList'):
            self.assertIn(token, self.fs)

    def test_directory_handle_has_its_own_indexeddb(self):
        # 目录句柄不能进 navStore:整包备份会枚举 navStore 里的全部键并 JSON 序列化。
        self.assertIn("DB_NAME = 'pinsflora-nav-fs'", self.fs)
        self.assertIn("DIR_KEY = 'backupDir'", self.fs)
        self.assertNotIn("navStore.set('backupDir'", self.fs)
        self.assertNotIn("navStore.set(DIR_KEY", self.fs)

    def test_restore_reuses_nav_backup_confirmation(self):
        # 文件夹恢复必须回到 nav-backup 的同一套 format 校验 + 覆盖确认 + 落盘 + 刷新。
        for token in ('restoreObject: restorePackObject', 'parse: parsePack'):
            self.assertIn(token, self.backup)
        self.assertIn("title: navTr('bk.restore-title', '恢复整包备份')", self.backup)
        self.assertIn('danger: true', self.backup)
        self.assertIn('window.navBackup.restoreObject(pack, { source: item.name })', self.fs)

    def test_backup_flushes_in_memory_sites_first(self):
        self.assertIn('saveNow: function ()', guest_runtime_source(self.guest))
        self.assertIn('window.navGuestLocal.saveNow', self.fs)
        self.assertIn('navBackup.collect', self.fs)

    def test_local_only_no_owner_api(self):
        self.assertNotIn('/api/nav/', self.fs)
        self.assertNotIn('XMLHttpRequest', self.fs)




CARD_MENU_JS = (NAV_DIR / 'static' / 'js' / 'card-menu.js').read_text(encoding='utf-8')


CSS = (NAV_DIR / 'static' / 'css' / 'nav-sites.css').read_text(encoding='utf-8')


TPL = nav_sites_source()


class GuestMenuSourceStructureTests(SimpleTestCase):
    """源码静态断言:访客菜单项数 / 动作回调 / 边界。"""

    def setUp(self):
        # 主客共用的动作清单（不再有 GUEST 分支内联串）
        self.actions = slice_between(CARD_MENU_JS, 'function actionItems', 'function build')
        # guestAct 动作回调函数体
        self.guest_act = slice_between(CARD_MENU_JS, 'function guestAct', 'function onAct')

    def test_guest_menu_matches_owner_actions(self):
        # 两端动作清单同源:打开 / 编辑 / 星标 / 复制 / 移动到分类 / 隐藏 / 排序四项 / 删除
        for act in ('open', 'edit', 'star', 'copy', 'move', 'hide',
                    'pin-top', 'pin-bottom', 'up', 'down', 'del'):
            self.assertIn("item('%s'" % act, self.actions)

    def test_guest_ordering_is_local_not_owner_api(self):
        # 访客排序只能落 navGuestSnapshot.reorder(localStorage 顺序表)
        self.assertIn('navGuestSnapshot.reorder', self.guest_act)
        self.assertNotIn('site-order', self.guest_act)

    def test_guest_act_does_not_call_owner_api(self):
        # 访客动作回调里禁止出现服务端写接口 / fetch / csrf 提交
        self.assertNotIn('/api/nav/', self.guest_act)
        self.assertNotIn('fetch(', self.guest_act)
        self.assertNotIn('csrf', self.guest_act.lower())

    def test_guest_act_delegates_to_local_snapshot_api(self):
        # 编辑走快照组件暴露的 editSite;删除走 hideSite;星标点既有 .site-star;复制走本机剪贴板
        self.assertIn('navGuestSnapshot.editSite', self.guest_act)
        self.assertIn('navGuestSnapshot.hideSite', self.guest_act)
        self.assertIn('navGuestLocalCard.hide', self.guest_act)
        self.assertIn(".site-star", self.guest_act)
        self.assertIn('copyText', self.guest_act)

    def test_guest_card_matcher_covers_snapshot_and_local(self):
        # 快照卡与本机导入卡共用同一套菜单;HTML 工具卡不进书签菜单
        self.assertIn("guestCard", CARD_MENU_JS)
        self.assertIn("#navGuestImports", CARD_MENU_JS)
        self.assertIn("#toolsSection", CARD_MENU_JS)
        matcher = slice_between(CARD_MENU_JS, 'function guestCard', 'function toggleStar')
        self.assertNotIn("closest('#navGuestImports')) return null", matcher)
        self.assertIn("closest('#toolsSection')", matcher)
        self.assertIn("function isLocalCard", CARD_MENU_JS)
        self.assertIn("window.navGuestLocalCard", CARD_MENU_JS)

    def test_guest_page_has_only_one_card_menu(self):
        # 模板内联 gMenu / #navGuestCardMenu 已删除,页面只留共享 card-menu.js 这一套
        for dead in ('navGuestCardMenu', 'function gMenuBuild', 'function gOnAct', 'ngMetaLinkPanel'):
            self.assertNotIn(dead, TPL)

    def test_shared_container_and_geometry_reused(self):
        # 主客共用同一个 .card-menu 容器类与既有定位/翻边/滚动规则,CSS 不另写访客菜单几何
        self.assertIn("menu.className = 'card-menu'", CARD_MENU_JS)
        self.assertIn('.card-menu {', CSS)
        self.assertIn('position: fixed; z-index: 1970', CSS)
        self.assertNotRegex(CSS, r'html\.nav-guest-mode\s+\.card-menu[^{]*\{[^}]*width')

    def test_keyboard_and_long_press_behavior_kept(self):
        # 键盘 ↑↓/Esc、长按 550ms、移动 10px 取消、松手 click 吞咽,主客共用一套
        for snippet in ("ArrowDown", "ArrowUp", "Escape", "550", "10px", "swallowClick"):
            self.assertIn(snippet, CARD_MENU_JS)


class OwnerMenuUnchangedTests(SimpleTestCase):
    """主人端菜单动作与服务端排序接口原样保留。"""

    def test_owner_branch_ordering_actions_kept(self):
        actions = slice_between(CARD_MENU_JS, 'function actionItems', 'function build')
        for act in ('pin-top', 'pin-bottom', 'up', 'down', 'move'):
            self.assertIn("item('%s'" % act, actions)

    def test_owner_reorder_api_kept(self):
        # 主人端置顶/移动仍走服务端 order 接口;这段不能被访客分支删掉
        self.assertIn('/api/nav/site-order/pin/', CARD_MENU_JS)
        self.assertIn('/api/nav/site-order/swap/', CARD_MENU_JS)
        self.assertIn('function reorder', CARD_MENU_JS)

    def test_owner_star_and_copy_kept(self):
        self.assertIn('toggleStar', CARD_MENU_JS)
        self.assertIn('legacyCopy', CARD_MENU_JS)


class GuestMenuPageLoadTests(_StaticGuestPagesMixin, TestCase):
    """页面加载:两端都挂 card-menu.js;访客页不泄漏库内站点。"""

    def test_guest_page_loads_shared_menu_script(self):
        html = self.guest
        self.assertIn('NAV_GUEST_MODE', html)
        self.assertIn('js/card-menu.js', html)

    def test_owner_page_menu_script_intact(self):
        html = self.owner
        self.assertIn('js/card-menu.js', html)
        # 主人端排序配置岛仍在(主人菜单排序动作依赖)
        self.assertIn('navStarsUrls', html)
