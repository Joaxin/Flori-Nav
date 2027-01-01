"""前端 JS 模块静态契约(合并自原 tests_nav_skins / widgets / presets / cascade / tags / bulk_sync / regressions)。

纯源码断言,不依赖浏览器:皮肤层、小组件注册表、布局预设引擎、级联补全、
标签词表、多选 toolbars 同步,以及 2026-11-14 审查修复的回归门。
"""

import os
import re
import pathlib

from django.test import SimpleTestCase, TestCase
from django.urls import reverse
from django.conf import settings
from unittest.mock import patch, MagicMock
from config.middleware import _token_eq
from nav.views_nav_base import _safe_get

from .tests_nav_common import (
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
    FRONTEND_NETWORK_MARKERS,
)



JS_PATH = os.path.join(NAV_DIR, 'static', 'js', 'nav-skins.js')


SKINS_CSS_PATH = os.path.join(NAV_DIR, 'static', 'css', 'nav-skins.css')


ALLOWED_SKINS = {'none', 'aurora', 'grid'}


ALLOWED_FOLLOW = {'0', '1'}


ALLOWED_LAYOUTS = {'card', 'icon', 'list'}


ALLOWED_STORAGE_KEYS = {'navBgSkin', 'navBgSkinFollow'}


_BODY_BG_BLACKLIST = [
    'body.style.background',
    'document.body.style.background',
]


SKINS_NETWORK_MARKERS = [
    'fetch(', 'XMLHttpRequest', 'sendBeacon', '$.ajax', 'axios', '/api/',
]


class NavSkinsContractTests(SimpleTestCase):
    """nav-skins.js / nav-skins.css 静态契约断言。"""

    def setUp(self):
        self.src = read_text(JS_PATH)
        self.css = read_text(SKINS_CSS_PATH)
        self.code = strip_comments(self.src)

    # 1. 注册契约:注册表 register 路径与 __navWidgetQueue 兜底分支都在位。
    def test_register_protocol_present(self):
        self.assertTrue(os.path.exists(JS_PATH), 'nav-skins.js 未创建')
        self.assertIn('window.NavWidgets.register', self.code)
        self.assertIn('__navWidgetQueue', self.code)
        # 兜底分支:注册表缺失时把描述符推入队列,不自造第二套挂载系统。
        self.assertRegex(self.code, r'__navWidgetQueue\s*=\s*window\.__navWidgetQueue')
        self.assertIn('.push(widget)', self.code)

    # 2. 描述符字段:id === 'nav-skin'、priority === 30、selector 指向快捷设置分组。
    def test_descriptor_id_priority_selector(self):
        self.assertRegex(self.code, r"id:\s*'nav-skin'")
        self.assertRegex(self.code, r'priority:\s*30\b')
        m = re.search(r"selector:\s*'([^']+)'", self.code)
        self.assertIsNotNone(m, '描述符缺 selector 字符串')
        selector = m.group(1)
        self.assertIn('#navQuickSettingsMenu', selector,
                      'selector 未指向快捷设置分组: %s' % selector)
        # 描述符同时带 mount / unmount 回调,符合注册表 schema。
        self.assertIn('mount: mount', self.code)
        self.assertIn('unmount: unmount', self.code)

    # 3. 只读视觉层:独立 #navSkinLayer 元素由脚本创建并挂到 body。
    def test_visual_layer_is_independent_element(self):
        self.assertRegex(self.code, r"document\.createElement\('div'\)")
        self.assertIn("layer.id = 'navSkinLayer'", self.code)
        self.assertRegex(self.code, r'document\.body\.appendChild\(layer\)')
        # 层节点 aria-hidden,不参与可访问树。
        self.assertIn("setAttribute('aria-hidden', 'true')", self.code)

    # 4. 只读视觉层:源码不得回写 body 背景(background / backgroundImage 黑名单)。
    def test_no_body_background_write(self):
        for marker in _BODY_BG_BLACKLIST:
            self.assertNotIn(marker, self.code,
                             '皮肤层不得回写 body 背景: %s' % marker)
        # CSS 规则也不得对 body 做 background 内联压写(配方只写自己这一层)。
        body_bg = re.search(r'body\s*\{[^}]*background[^}]*\}', self.css)
        self.assertIsNone(body_bg, 'CSS 不得给 body 注入 background 规则')

    # 5. CSS 层规则:#navSkinLayer 含 pointer-events:none 与负 z-index(解析实际数值)。
    def test_layer_css_pointer_events_and_negative_z(self):
        rule = re.search(r'#navSkinLayer\s*\{([^}]*)\}', self.css)
        self.assertIsNotNone(rule, 'CSS 缺 #navSkinLayer 规则')
        body = rule.group(1)
        self.assertRegex(body, r'pointer-events:\s*none')
        z_match = re.search(r'z-index:\s*(-?\d+)', body)
        self.assertIsNotNone(z_match, '#navSkinLayer 规则缺 z-index')
        self.assertLess(int(z_match.group(1)), 0,
                        '皮肤层 z-index 必须为负(垫底背景层),实际: %s' % z_match.group(1))

    # 6. 不改布局白名单:JS 与 CSS 均不出现 data-layout 写入/赋值,不注入白名单外布局值。
    def test_no_data_layout_write(self):
        for marker in ('data-layout', 'dataset.layout', "setAttribute('data-layout'"):
            self.assertNotIn(marker, self.code, 'JS 不得写 data-layout: %s' % marker)
            self.assertNotIn(marker, self.css, 'CSS 不得写 data-layout: %s' % marker)
        # 源码出现的布局取值只能是 card/icon/list 三值之一(本皮肤域不应出现布局值)。
        for value in re.findall(r"['\"](card|icon|list)['\"]", self.code):
            self.assertIn(value, ALLOWED_LAYOUTS)

    # 7. 不写库 / 不联网:无 fetch / XHR / sendBeacon / $.ajax / axios / 后端路径 / 表单提交。
    def test_no_network_or_submit(self):
        hits = [m for m in SKINS_NETWORK_MARKERS if m in self.code]
        self.assertFalse(hits, '皮肤模块出现网络调用标记: %s' % hits)
        for marker in ('submit(', 'XMLHttpRequest', 'navigator.sendBeacon'):
            self.assertNotIn(marker, self.code, '不得出现: %s' % marker)

    # 8. 存储键白名单:写操作只允许 navBgSkin / navBgSkinFollow;不写 navTheme / navColorMode / navWall。
    def test_storage_key_whitelist(self):
        # 直接写:setItem 调用与 localStorage.<key> 直赋,均不得命中禁止前缀。
        forbidden_write = ['navTheme', 'navColorMode', 'navWall']
        for key in forbidden_write:
            self.assertNotIn("setItem('%s'" % key, self.code)
            self.assertNotIn('localStorage.%s' % key, self.code)
        # 允许的两个本机键必须在位;源码声明的 KEY 常量集合 == 白名单。
        self.assertIn("var SKIN_KEY = 'navBgSkin'", self.code)
        self.assertIn("var FOLLOW_KEY = 'navBgSkinFollow'", self.code)
        declared_keys = set(re.findall(r"KEY = '([^']+)'", self.code))
        self.assertEqual(declared_keys, ALLOWED_STORAGE_KEYS)
        # 所有写入只经由 writeKey,且实参只能是两个允许键常量(排除函数定义行)。
        for line in self.code.splitlines():
            if 'writeKey(' not in line or 'function writeKey' in line:
                continue
            m = re.search(r'writeKey\((\w+)', line)
            self.assertIsNotNone(m)
            self.assertIn(m.group(1), ('SKIN_KEY', 'FOLLOW_KEY'),
                          '写入未登记的存储键: %s' % m.group(1))
        # 注:'navSkinLayer' / 'navThemeMenu' 是 DOM 节点 id,不是存储键,不在白名单扫描范围。

    # 9. 非法值归一:合法皮肤集合 none/aurora/grid;follow 合法 0/1;默认值 none / 1。
    def test_invalid_value_normalization(self):
        skins_match = re.search(r"SKINS\s*=\s*\[([^\]]*)\]", self.code)
        self.assertIsNotNone(skins_match, '缺合法皮肤集合声明')
        skins = {s.strip().strip("'\"") for s in skins_match.group(1).split(',') if s.strip()}
        self.assertEqual(skins, ALLOWED_SKINS)
        # readSkin 非法回落 none;readFollow 非法回落 1。
        self.assertRegex(self.code, r"indexOf\(v\)\s*>=\s*0\s*\?\s*v\s*:\s*'none'")
        self.assertRegex(self.code, r"=== '0'\s*\?\s*'0'\s*:\s*'1'")
        self.assertTrue({'0', '1'} <= ALLOWED_FOLLOW)

    # 10. 对外调试句柄在位:window.navSkins 暴露 apply/setSkin/setFollow/readSkin。
    def test_public_debug_handle(self):
        self.assertIn('window.navSkins', self.code)
        for fn in ('apply', 'setSkin', 'setFollow', 'readSkin'):
            self.assertIn(fn, self.code)





WIDGETS_JS_PATH = os.path.join(NAV_DIR, 'static', 'js', 'nav-widgets.js')


WIDGETS_TEMPLATE_PATH = os.path.join(NAV_DIR, 'templates', 'nav', 'nav_sites.html')


_WIRED_REFS = [
    ('js/nav-widgets.js', 'script'),
    ('js/nav-skins.js', 'script'),
    ('css/nav-skins.css', 'link'),
]


class NavWidgetsRegistryTests(SimpleTestCase):
    """nav-widgets.js 注册表 schema / 队列兜底 / 幂等 / 隔离 静态断言。"""

    def setUp(self):
        self.src = read_text(WIDGETS_JS_PATH)
        self.code = strip_comments(self.src)

    # 1. 模块文件存在且挂 window.NavWidgets。
    def test_file_exists_and_exposes_global(self):
        self.assertTrue(os.path.exists(WIDGETS_JS_PATH), 'nav-widgets.js 未创建')
        self.assertIn('window.NavWidgets', self.src)
        self.assertIn('window.NavWidgets = {', self.src)

    # 2. 公开 API 面齐全:version/register/mountAll/unmount/get/list/remount。
    def test_public_api_surface_complete(self):
        for name in ('version', 'register', 'mountAll', 'unmount', 'get',
                     'list', 'remount'):
            self.assertIn(name, self.src, 'NavWidgets 缺公开成员: %s' % name)
        for fn in ('register', 'mountAll', 'unmount', 'get', 'list', 'remount'):
            self.assertRegex(self.src, r'function\s+' + fn + r'\s*\(')
        self.assertIn("version: WIDGET_VERSION", self.src)

    # 3. 零网络调用:无 fetch / XHR / sendBeacon / $.ajax / axios / 后端路径。

    # 4. 队列兜底:__navWidgetQueue 键存在,载入后 drain 并清空。
    def test_queue_fallback_exists_and_drains(self):
        self.assertIn('__navWidgetQueue', self.src)
        self.assertIn('QUEUE_KEY', self.src)
        self.assertIn('function _drainQueue', self.src)
        drain_body = function_body(self.src, '_drainQueue')
        self.assertIn('Array.isArray', drain_body)
        self.assertIn('register(def)', drain_body)
        self.assertIn('queue.length = 0', drain_body)
        # 启动段必须在挂载(DOMContentLoaded 回调 / 直接 autoStart)之前 drain 队列。
        drain_call = self.src.index('_drainQueue();')
        self.assertLess(drain_call, self.src.index("addEventListener('DOMContentLoaded'"))
        self.assertLess(drain_call, self.src.rindex('_autoStart();'))

    # 5. 异常隔离:mount 包在 try/catch 内,错误记进 state.error,不中断后续组件。
    def test_mount_isolated_by_try_catch(self):
        body = function_body(self.src, '_mountOne')
        self.assertIn('try', body)
        self.assertIn('catch', body)
        self.assertIn('state.error', body)
        self.assertIn('STATUS_ERROR', body)
        # 隔离状态进 list():error 字段对外可见。
        list_body = function_body(self.src, 'list')
        self.assertIn('error', list_body)

    # 6. priority 升序:排序比较器按 priority 数值差,缺省优先级常量在位。
    def test_priority_ascending_sort(self):
        self.assertIn('DEFAULT_PRIORITY', self.src)
        mount_body = function_body(self.src, 'mountAll')
        self.assertIn('sort', mount_body)
        self.assertIn('pa - pb', mount_body)
        self.assertIn('Number(def.priority)', self.src)

    # 7. 幂等:已挂载守卫 + 已占用元素表;重复 register 覆盖定义但不重复 mount。
    def test_idempotent_register_guard(self):
        register_body = function_body(self.src, 'register')
        self.assertIn('state.mounted', register_body)
        mount_body = function_body(self.src, '_mountOne')
        self.assertIn('state.mounted', mount_body)
        self.assertIn('_mountedEls', self.src)
        self.assertIn('indexOf', mount_body)
        # 重复挂载不产生重复 DOM:已占用元素表去重。
        self.assertIn('_mountedEls.push', mount_body)
        self.assertIn('_mountedEls.indexOf', mount_body)

    # 8. 零存储:不读写 localStorage / sessionStorage / cookie。

    # 9. unmount / remount 协议:unmount 回调卸载;remount 先全卸再重跑。
    def test_unmount_and_remount_protocol(self):
        unmount_body = function_body(self.src, 'unmount')
        self.assertIn('def.unmount', unmount_body)
        self.assertIn('STATUS_UNMOUNTED', unmount_body)
        remount_body = function_body(self.src, 'remount')
        self.assertIn('unmount(id)', remount_body)
        self.assertIn('mountAll(null)', remount_body)

    # 10. 选择器无落点记 skipped;缺选择器回落 root/body,不抛错。
    def test_missing_selector_marked_skipped(self):
        resolve_body = function_body(self.src, '_resolveEl')
        self.assertIn('querySelector', resolve_body)
        mount_body = function_body(self.src, '_mountOne')
        self.assertIn('STATUS_SKIPPED', mount_body)
        self.assertIn('no-match', mount_body)
        self.assertIn('el-busy', mount_body)


class NavWidgetsWiringTests(TestCase):
    """集成后接线断言:模板必须已正确挂载 widgets / skins 三份静态引用。"""

    def setUp(self):
        self.template = read_text(WIDGETS_TEMPLATE_PATH)
        self.live_template = strip_django_comments(self.template)
        self.rendered = cached_owner_page_html()

    def _ref_line(self, path):
        """取模板中含该静态路径的行;不存在返回 None。"""
        for line in self.template.splitlines():
            if path in line:
                return line
        return None

    # W1. 三份静态引用在模板源码与渲染页中都存在。
    def test_wired_references_present(self):
        for path, _tag in _WIRED_REFS:
            self.assertIn(path, self.template, '模板缺引用: %s' % path)
            self.assertIn(path, self.rendered, '渲染页缺引用: %s' % path)

    # W2. 每份引用都带版本参数 ?v={{ static_version }},不允许裸引用。
    def test_wired_references_carry_version_param(self):
        for path, _tag in _WIRED_REFS:
            line = self._ref_line(path)
            self.assertIsNotNone(line, '模板缺引用行: %s' % path)
            self.assertIn('?v={{ static_version }}', line,
                          '引用缺版本参数: %s' % path)
        # 渲染后版本参数以实际 static_version 值以 ?v= 形态出现。
        for path, _tag in _WIRED_REFS:
            self.assertRegex(self.rendered, re.escape(path) + r'\?v=',
                             '渲染引用缺版本查询: %s' % path)

    # W3. 每份静态路径在模板中只出现一次,无重复 <script src> / <link href>。
    def test_wired_references_unique_in_template(self):
        for path, _tag in _WIRED_REFS:
            count = self.template.count(path)
            self.assertEqual(count, 1,
                             '引用重复出现: %s(%d 次)' % (path, count))

    # W4. 两段脚本在主序列(未被模板注释掉);物理顺序 widgets → skins。
    def test_wired_scripts_live_and_ordered(self):
        js_paths = [p for p, tag in _WIRED_REFS if tag == 'script']
        for path in js_paths:
            self.assertIn(path, self.live_template, '脚本被注释或缺失: %s' % path)
        # 物理行序:widgets(head) < skins.js(scripts 块后段)。
        positions = [self.template.index(p) for p in js_paths]
        self.assertEqual(positions, sorted(positions),
                         '脚本物理顺序应为 widgets → skins')
        widgets_pos, skins_pos = positions
        block_scripts = self.template.index('{% block scripts %}')
        self.assertLess(widgets_pos, block_scripts, 'widgets 应在 head 区,先于 scripts 块')
        self.assertGreater(skins_pos, block_scripts)
        # CSS 入 head 样式组,先于 scripts 块。
        css_paths = [p for p, tag in _WIRED_REFS if tag == 'link']
        for path in css_paths:
            self.assertLess(self.template.index(path), block_scripts,
                            'CSS 应在 head 样式组: %s' % path)


class NavRelocatedViewControlsTests(TestCase):
    """2026-12-12:左下工具条退役;专注进视图条,目录一键折叠进目录头,回顶保留右下。"""

    def setUp(self):
        self.tpl = read_text(WIDGETS_TEMPLATE_PATH)
        self.rendered = cached_owner_page_html()

    def test_focus_button_lives_in_view_bar(self):
        bar = self.tpl[self.tpl.index('id="navViewBar"'):self.tpl.index('id="navLoadRing"')]
        self.assertIn('id="navFocusToggle"', bar)
        self.assertIn('data-i18n="quick.mode_focus"', bar)

    def test_sort_toggle_lives_in_view_bar(self):
        """2026-12-13:排序改主页所见即所得,视图条「整理」是唯一开关;访客态不出现。"""
        bar = self.tpl[self.tpl.index('id="navViewBar"'):self.tpl.index('id="navLoadRing"')]
        self.assertIn('id="navSortToggle"', bar)
        self.assertIn('data-i18n="tidy.tidy"', bar)
        self.assertIn('id="navSortToggle"', self.rendered)
        guest = cached_guest_page_html()
        self.assertNotIn('navSortToggle', guest)

    def test_sort_toggle_survives_lazy_script(self):
        """排序脚本是懒加载的;首屏点「整理」要先踢装载,再补执行那一下。"""
        js = open(os.path.join(NAV_DIR, 'static', 'js', 'nav-sites.js'), encoding='utf-8').read()
        for frag in ('navSortToggle', 'window.navSiteSort.beginAll()',
                     'window.navLoadDeferred'):
            self.assertIn(frag, js)
        sort_js = open(os.path.join(NAV_DIR, 'static', 'js', 'nav-site-sort.js'),
                       encoding='utf-8').read()
        self.assertIn('beginAll: beginAll', sort_js)

    def test_sort_drag_onto_toc_moves_category(self):
        """2026-12-13:整理模式下把卡片拖到左侧目录条目 = 换分类(走 nav_move)。"""
        sort_js = open(os.path.join(NAV_DIR, 'static', 'js', 'nav-site-sort.js'),
                       encoding='utf-8').read()
        for frag in ('/api/nav/move/', 'site-sort-toc-hit', 'tocTargetOf',
                     'directRow', 'subcatOfContainer'):
            self.assertIn(frag, sort_js)
        css = open(os.path.join(NAV_DIR, 'static', 'css', 'nav-sites.css'),
                   encoding='utf-8').read()
        self.assertIn('.site-sort-toc-hit', css)
        # 目录条目本身就是落点,不需要给整列目录加可拖属性
        self.assertIn('tocEl.addEventListener(\'drop\'', sort_js)
        self.assertEqual(reverse('api_nav_move'), '/api/nav/move/')

    def test_toc_quick_toggle_lives_in_toc_header(self):
        header = self.tpl[self.tpl.index('<div class="toc-title'):self.tpl.index('<div class="toc-scroll">')]
        self.assertIn('id="tocQuickToggle"', header)
        self.assertIn('toc-quick', header)

    def test_old_fixbar_is_fully_retired(self):
        for gone in ('navFixbar', 'nav-fixbar', '快捷工具条位置', '快捷工具条动作', 'navFixbarActionList'):
            self.assertNotIn(gone, self.tpl)
        self.assertNotIn('navFixbar', self.rendered)

    def test_backtop_keeps_right_bottom_and_scroll_threshold(self):
        css = open(os.path.join(NAV_DIR, 'static', 'css', 'nav-sites.css'), encoding='utf-8').read()
        self.assertIn('#navBackTop {', css)
        self.assertIn('position: fixed; right: 20px; bottom: 20px; z-index: 1038;', css)
        ux = open(os.path.join(NAV_DIR, 'static', 'js', 'nav-ux.js'), encoding='utf-8').read()
        self.assertIn("window.pageYOffset || 0) > 400", ux)
        self.assertIn("btn.classList.toggle('show'", ux)

    def test_relocated_controls_use_shared_state_api(self):
        js = open(os.path.join(NAV_DIR, 'static', 'js', 'nav-sites.js'), encoding='utf-8').read()
        for frag in ('navFocusToggle', 'tocQuickToggle',
                     'navPaintFocusToggle', 'navSyncTocQuick',
                     'window.navCollapse.page', 'window.NavUiMode = {',
                     'toggleFocus: navToggleFocus', 'navUiModeBeforeFocus',
                     "e.key === 'Escape'"):
            self.assertIn(frag, js)
        css = open(os.path.join(NAV_DIR, 'static', 'css', 'nav-sites.css'), encoding='utf-8').read()
        for frag in ('body.nav-focus-mode .nav-topbar',
                     'body.nav-focus-mode #navBackTop',
                     'body.nav-focus-mode .nav-view-bar',
                     'body.nav-focus-mode #navFocusExit',
                     '#navFocusExit {',
                     '.toc-quick {'):
            self.assertIn(frag, css)


class NavDeleteUndoTests(SimpleTestCase):
    """2026-12-13：删站点后的「撤销」必须原地放回，不再整页刷新。

    以前恢复成功直接 location.reload()，为一张卡片付一次白屏，滚动位置、展开的
    折叠、正在用的弹窗全丢。现在删除前记位置、detach 保留节点，撤销时按记录插回。
    """

    def _js(self, name):
        return open(os.path.join(NAV_DIR, 'static', 'js', name), encoding='utf-8').read()

    def test_single_restore_puts_card_back_in_place(self):
        js = self._js('nav-sites.js')
        self.assertIn('window.navCardTake = navCardTake', js)
        self.assertIn('window.navCardPutBack = navCardPutBack', js)
        block = js[js.index("url: NAV_SITE_URLS.restore"):]
        block = block[:block.index('error:')]
        # 只有"放不回去"（整理模式/切视图把节点换掉）才退回整页刷新
        self.assertIn('if (!navCardPutBack(rec, r && r.id)) { location.reload(); return; }',
                      block)

    def test_batch_delete_reuses_in_place_helpers(self):
        js = self._js('batch.js')
        self.assertIn('window.navCardTake', js)
        self.assertIn('window.navCardPutBack', js)
        # 撤销完不再 setTimeout 刷新（那等于把刚放回的卡片再白屏一次）
        self.assertNotIn('setTimeout(() => location.reload(), 900)', js)

    def test_deleted_card_is_detached_after_server_confirms(self):
        js = self._js('nav-sites.js')
        block = js[js.index("$('.nav-hub').on('click', '.site-del'"):]
        block = block[:block.index("$('.nav-hub').on('click', '.tool-edit'")]
        # 取位置/摘卡必须在 success 里：请求失败时卡片要原样留在页面上
        self.assertIn('const rec = navCardTake(cardEl);', block)
        self.assertLess(block.index('success: function(resp)'),
                        block.index('const rec = navCardTake(cardEl);'))


class NavTidyModePolishTests(SimpleTestCase):
    """2026-12-13 整理模式的三个补丁：并发展开、未分类锚点、i18n 词条。"""

    def _js(self, name):
        return open(os.path.join(NAV_DIR, 'static', 'js', name), encoding='utf-8').read()

    def test_lazy_categories_load_in_parallel(self):
        js = self._js('nav-site-sort.js')
        self.assertIn('var LANES = 4;', js)
        self.assertIn('Promise.all(lanes)', js)
        self.assertNotIn('chain = chain.then', js)   # 旧的串行链已拆

    def test_unclassified_block_has_anchor(self):
        from .views_nav_sites import _build_subcat_tree
        tree = _build_subcat_tree({'': [1], '甲 / 乙': [2]}, 4)
        self.assertEqual('navSubU4', tree[0]['anchor'])

    def test_tidy_mode_strings_have_english_entries(self):
        from .tests_nav_i18n_cleanup import _key_entries
        js = self._js('nav-i18n.js')
        pairs = {zh: en for _k, zh, en in _key_entries(js)}
        self.assertEqual(pairs.get('整理'), 'Tidy')
        self.assertEqual(pairs.get('完成'), 'Done')


class NavUnclassifiedAnchorTests(TestCase):
    """三级模式下「未分类」块必须带锚点：目录「未分类」条目和整理模式拖拽都靠它。"""

    def test_rendered_block_has_anchor(self):
        from .models import NavSite
        NavSite.objects.all().delete()
        NavSite.objects.create(name='甲', url='https://a.example', category='工具', subcat='')
        NavSite.objects.create(name='乙', url='https://b.example', category='工具', subcat='父 / 子')
        html = self.client.get('/nav/').content.decode('utf-8')
        self.assertIn('id="navSubU1"', html)
        # 目录里不能再出现 href="#"（点一下跳到页顶、整理模式也找不到落点）
        toc = html[html.index('id="navToc"'):]
        toc = toc[:toc.index('</aside>')]
        self.assertNotIn('href="#"', toc)

    def test_two_level_unclassified_block_has_anchor_too(self):
        from .models import NavSite
        NavSite.objects.all().delete()
        NavSite.objects.create(name='甲', url='https://a.example', category='工具', subcat='')
        NavSite.objects.create(name='乙', url='https://b.example', category='工具', subcat='初询')
        html = self.client.get('/nav/').content.decode('utf-8')
        self.assertIn('id="navSubU1"', html)


PRESETS_JS_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    'static', 'js', 'nav-presets.js',
)


_EXPECTED_KEYS = {
    'navLayout', 'navDensity', 'navTocStyle', 'navShowToc', 'navTocMode',
    'navFontScale', 'navShowClock', 'navShowSearch', 'navShowRecent',
    'navShowTools', 'navShowUrl', 'navShowTags', 'navShowHealth',
    'navShowActions', 'navUrlMode', 'navPageWidth', 'navCardDescLines',
}


_EXPECTED_IDS = ['classic', 'compact', 'portal', 'gallery', 'app-first']


_ALLOWED_LAYOUTS = {'card', 'icon', 'list'}


def _preset_block(src, pid):
    """取出 `    <pid>: { ... }` 预设块文本(4 空格缩进的顶层块,允许引号 id)。"""
    match = re.search(
        r"\n    ['\"]?" + re.escape(pid) + r"['\"]?: \{\n(.*?)\n    \},?",
        src, re.S,
    )
    return match.group(1) if match else ''


class NavPresetsEngineTests(SimpleTestCase):
    """nav-presets.js 注册表 / 合并 / 迁移引擎静态断言。"""

    def setUp(self):
        self.src = read_text(PRESETS_JS_PATH)

    # 1. 模块文件存在且挂 window.NavPresets。
    def test_module_file_exists_and_exposes_global(self):
        self.assertTrue(os.path.exists(PRESETS_JS_PATH), 'nav-presets.js 未创建')
        self.assertIn('window.NavPresets', self.src)
        self.assertIn('window.NavPresets = {', self.src)

    # 2. PRESET_IDS 恰好 5 个,顺序 classic/compact/portal/gallery/app-first。
    def test_preset_ids_exactly_five_in_order(self):
        match = re.search(r"PRESET_IDS\s*=\s*\[\s*'([^']+)'"
                          r"(?:\s*,\s*'([^']+)')*\s*\]", self.src)
        self.assertIsNotNone(match, '未找到 PRESET_IDS 数组定义')
        ids = re.findall(r"'([^']+)'", match.group(0))
        self.assertEqual(ids, _EXPECTED_IDS)

    # 3. 五个 id 各有 keys 块且包含 navLayout。
    def test_each_preset_has_keys_block_with_navlayout(self):
        for pid in _EXPECTED_IDS:
            block = _preset_block(self.src, pid)
            self.assertTrue(block, '预设 %s 块缺失' % pid)
            self.assertIn('keys: {', block, '预设 %s 缺 keys 块' % pid)
            self.assertIn('navLayout:', block, '预设 %s 缺 navLayout 键' % pid)

    # 4. navLayout 值只出现 card/icon/list(扫 navLayout: 行的值)。
    def test_navlayout_values_within_whitelist(self):
        values = re.findall(r"navLayout:\s*'([^']*)'", self.src)
        self.assertEqual(len(values), 5, '应有 5 个包内 navLayout 值')
        for value in values:
            self.assertIn(value, _ALLOWED_LAYOUTS, '越界 layout 值: %s' % value)
        # 模块导出的布局白名单与六档布局一致(老值已回迁)
        match = re.search(r"const ALLOWED_LAYOUTS\s*=\s*\[(.*?)\]", self.src)
        self.assertIsNotNone(match, 'nav-presets.js ALLOWED_LAYOUTS 缺失')
        layouts = re.findall(r"'([^']+)'", match.group(1))
        self.assertEqual(layouts, ['card', 'icon', 'list', 'mag', 'min', 'cols'])

    # 5. 零网络调用:无 fetch / XHR / sendBeacon / /api/nav/ / $.ajax。

    # 6. 存储键契约:KEY_PRESET / KEY_MIGRATED 写死。
    def test_storage_keys_contract(self):
        self.assertIn("KEY_PRESET = 'navLayoutPreset'", self.src)
        self.assertIn("KEY_MIGRATED = 'navPresetMigrated'", self.src)

    # 7. resolveLegacy 三个映射:card→classic、icon→compact、list→compact。
    def test_resolve_legacy_mappings_present(self):
        match = re.search(r'LEGACY_LAYOUT_MAP\s*=\s*\{(.*?)\}', self.src, re.S)
        self.assertIsNotNone(match, '未找到 LEGACY_LAYOUT_MAP 映射表')
        body = match.group(1)
        self.assertIn("card: 'classic'", body)
        self.assertIn("icon: 'compact'", body)
        self.assertIn("list: 'compact'", body)

    # 8. migrate 同时出现 KEY_MIGRATED 与幂等判断(重复调用 changed=false)。
    def test_migrate_uses_migrated_flag_and_is_idempotent(self):
        body = function_body(self.src, 'migrate')
        self.assertIn('KEY_MIGRATED', body)
        self.assertIn('changed: false', body)
        self.assertIn('changed: true', body)
        # 已有 preset 键时直接返回,不覆盖包内键。
        self.assertIn('existing', body)

    # 9. apply 有白名单校验:ALLOWED_LAYOUTS 越界拒绝 + fallback 回落。
    def test_apply_rejects_out_of_whitelist_layout(self):
        body = function_body(self.src, 'apply')
        self.assertIn('ALLOWED_LAYOUTS', body)
        self.assertIn('fallback: true', body)
        self.assertIn('indexOf', body)

    # 10. 派发 nav:presetchange CustomEvent。
    def test_presetchange_custom_event_dispatched(self):
        self.assertIn("new CustomEvent('nav:presetchange'", self.src)
        self.assertIn('document.dispatchEvent', self.src)

    # 11. localStorage 调用全部被 try/catch 包裹;try/catch 数量与存储访问匹配。
    def test_localstorage_access_all_try_caught(self):
        code = strip_comments(self.src)
        storage_refs = code.count('localStorage')
        self.assertGreaterEqual(storage_refs, 1)
        self.assertGreaterEqual(code.count('catch'), storage_refs,
                                '存在未被 catch 包裹的 localStorage 访问')
        # 所有 localStorage 访问必须收口在两个 _storage 助手函数内。
        for line in code.splitlines():
            if 'localStorage' in line:
                self.assertRegex(line, r'window\.localStorage\.(get|set)Item',
                                 'localStorage 未走统一助手: %s' % line.strip())

    # 12. 模块内不依赖 DOM 选择器(无 querySelector / getElementById / jQuery 选择器)。
    def test_no_dom_selector_dependency(self):
        self.assertNotIn('querySelector', self.src)
        self.assertNotIn('getElementById', self.src)
        self.assertNotIn('$(', self.src)

    # 13. 每套预设 keys 恰好等于契约 17 键清单。
    def test_preset_key_sets_match_contract(self):
        for pid in _EXPECTED_IDS:
            block = _preset_block(self.src, pid)
            keys = set(re.findall(r'^\s{12}([A-Za-z]+):', block, re.M))
            self.assertEqual(keys, _EXPECTED_KEYS,
                             '预设 %s 键清单与契约不符' % pid)
        # apply/reset 只能写契约内键与迁移标记,不越权写别的存储键
        allowed = _EXPECTED_KEYS | {'navLayoutPreset', 'navPresetMigrated'}
        written = set(re.findall(r"_storageSet\(\s*['\"]([^'\"]+)['\"]", self.src))
        for keys_block in re.findall(r'keys:\s*\{(.*?)\}', self.src, re.S):
            written.update(re.findall(r"['\"]?(\w+)['\"]?\s*:", keys_block))
        self.assertEqual([], sorted(written - allowed), '预设引擎写了契约外键')

    # 14. 值类型:navCardDescLines 为数字;classic 的 navFontScale 为空串。
    def test_value_types_match_contract(self):
        desc_lines = re.findall(r'navCardDescLines:\s*(\d+)', self.src)
        self.assertEqual(len(desc_lines), 5)
        self.assertEqual(sorted(desc_lines), ['1', '1', '1', '2', '2'])
        classic_block = _preset_block(self.src, 'classic')
        self.assertIn("navFontScale: ''", classic_block)

    # 15. 门户预设:卡片密排、隐藏目录/简介/标签,不新增 navLayout 值。
    def test_portal_preset_is_dense_and_hides_toc(self):
        block = _preset_block(self.src, 'portal')
        self.assertTrue(block, 'portal 预设块缺失')
        for token in ("navLayout: 'card'", "navDensity: 'compact'",
                      "navShowToc: '0'", "navShowTags: '0'",
                      "navPageWidth: '100'"):
            self.assertIn(token, block, 'portal 缺关键键: %s' % token)



CASCADE_JS_PATH = os.path.join(NAV_DIR, 'static', 'js', 'nav-cascade.js')


CASCADE_CSS_PATH = os.path.join(NAV_DIR, 'static', 'css', 'nav-modal-scroll.css')


OWNER_MODAL = 'addSiteModal'


GUEST_MODAL = 'navGuestEditModal'


_TARGET_MODAL_IDS = (OWNER_MODAL, GUEST_MODAL)


class CascadeModuleTests(SimpleTestCase):
    """nav-cascade.js 注册表 / 零网络零存储 / 幂等 / 清下级 静态断言。"""

    def setUp(self):
        self.src = read_text(CASCADE_JS_PATH)
        self.code = strip_comments(self.src)

    # 1. 文件落盘且描述符挂到 window,注册 id 与 priority 符合契约。
    def test_descriptor_registered_with_id_and_priority(self):
        self.assertTrue(os.path.exists(CASCADE_JS_PATH), 'nav-cascade.js 未创建')
        self.assertIn("id: 'nav-cascade'", self.src)
        self.assertIn('priority: 50', self.src)
        self.assertIn('window.__navCascadeDescriptor', self.src)
        self.assertIn('window.NavWidgets.register', self.src)
        # 注册表缺失时走 __navWidgetQueue 兜底队列,不自造第二套注册表。
        self.assertIn('__navWidgetQueue', self.src)

    # 2. 零网络:剥注释后无 fetch / XHR / sendBeacon / $.ajax / axios / 后端路径。

    # 3. 零存储:不读写 localStorage / sessionStorage / cookie。

    # 4. 不涉及 data-layout 三值白名单(本组件只碰分类表单字段)。

    # 5. 幂等注入:datalist 按 id 取 / 建,选项按 value 去重,不重复插入。
    def test_datalist_injection_is_idempotent(self):
        self.assertIn('function ensureDatalist', self.src)
        self.assertIn('function fillOptions', self.src)
        self.assertIn('existing[o.value]', self.src)
        # 访客弹窗绑定有一次性守卫,不重复挂监听。
        self.assertIn("dataset.cascadeBound", self.src)

    # 6. 清下级防循环:WeakMap 记录上级上一次值;值未变直接返回;
    #    清空只写 value,不 dispatch input/change 回流。
    def test_child_clear_guard_no_loop(self):
        self.assertIn('WeakMap', self.src)
        self.assertIn('lastParentValue', self.src)
        self.assertIn('prev === next', self.src)
        # 清空下级时不派发事件。
        self.assertNotIn('dispatchEvent', self.code)
        self.assertNotIn('.dispatch(', self.code)
        # 主人端清二级 / 三级,访客端清小分类。
        self.assertIn("querySelector('.f-subcat')", self.src)
        self.assertIn("querySelector('.f-subcat2')", self.src)
        self.assertIn("querySelector('.nge-sub')", self.src)

    # 7. 数据源全部只读:#navCatSubs JSON、访客本地 subs()、DOM data-cat。
    def test_universe_sources_read_only(self):
        self.assertIn("CAT_SUBS_SCRIPT = 'navCatSubs'", self.src)
        self.assertIn('getElementById(CAT_SUBS_SCRIPT)', self.src)
        self.assertIn('navGuestLocal', self.src)
        self.assertIn("data-site-item][data-cat", self.src)
        # 不调用本地 store 的任何写接口(addSites/patch/remove/saveNow)。
        for write_api in ('addSites', 'patchLocalSite', 'removeLocalSite',
                          'saveNow', 'bulkMove'):
            self.assertNotIn(write_api, self.code)

    # 8. 两个目标弹窗 id 都在组件内被引用;不引用其它编辑弹窗。
    def test_target_modal_ids_referenced(self):
        self.assertIn(OWNER_MODAL, self.src)
        self.assertIn(GUEST_MODAL, self.src)

    # 9. 组件不写库:无后端写接口调用痕迹,无后端 URL 拼接。
    def test_no_backend_write_trace(self):
        self.assertNotIn('POST', self.code)
        self.assertNotIn('csrf', self.code.lower())


class CascadeScrollCssTests(SimpleTestCase):
    """nav-modal-scroll.css 选择器范围 / 70vh 滚动骨架 静态断言。"""

    def setUp(self):
        self.css = read_text(CASCADE_CSS_PATH)
        self.rules = css_rules(strip_comments(self.css))

    # 10. 滚动骨架在位:max-height 70vh、纵向滚动、滚动链截断。
    def test_scroll_skeleton_present(self):
        self.assertTrue(os.path.exists(CASCADE_CSS_PATH), 'nav-modal-scroll.css 未创建')
        bodies = [body for _sel, body in self.rules]
        joined = '\n'.join(bodies)
        self.assertIn('max-height: 70vh', joined)
        self.assertIn('overflow-y: auto', joined)
        self.assertIn('overscroll-behavior: contain', joined)

    # 11. 选择器只命中两个目标弹窗;不存在裸 .modal-body 全局规则。
    def test_selectors_scoped_to_two_target_modals(self):
        self.assertTrue(self.rules, 'CSS 无有效规则')
        parts = []
        for selector, _body in self.rules:
            parts.extend(p.strip() for p in selector.split(',') if p.strip())
        self.assertTrue(parts, 'CSS 无有效选择器')
        for part in parts:
            # 不允许出现脱离弹窗 id 的裸 .modal-body。
            self.assertNotRegex(part, r'^\.modal-body\s*$',
                                '出现裸 .modal-body 全局规则: %s' % part)
            for modal_id in _TARGET_MODAL_IDS:
                if '#' + modal_id in part:
                    break
            else:
                self.fail('选择器未命中目标弹窗: %s' % part)

    # 12. 不写 dialog 几何覆盖,不涉及 data-layout;与几何门共存。
    def test_no_dialog_geometry_override(self):
        joined = self.css
        self.assertNotIn('modal-dialog', joined)
        self.assertNotIn('data-layout', joined)
        self.assertNotIn('width:', joined)
        self.assertNotIn('height:', joined.replace('max-height', ''))



TAGS_JS_PATH = os.path.join(NAV_DIR, 'static', 'js', 'nav-tags.js')


TAGS_CSS_PATH = os.path.join(NAV_DIR, 'static', 'css', 'nav-tags.css')


class NavTagsModuleTests(SimpleTestCase):
    """nav-tags.js 注册协议 / 零网络零存储 / 词表与哈希配色 静态断言。"""

    def setUp(self):
        self.src = read_text(TAGS_JS_PATH)
        self.code = strip_comments(self.src)

    # 1. 模块文件存在;描述符注册 id 为 nav-tags、priority 40。
    def test_module_exists_and_descriptor(self):
        self.assertTrue(os.path.exists(TAGS_JS_PATH), 'nav-tags.js 未创建')
        self.assertIn("id: 'nav-tags'", self.src)
        self.assertIn('priority: 40', self.src)

    # 2. 零网络:无 fetch / XHR / sendBeacon / $.ajax / axios / 后端路径。

    # 3. 零存储:不读写 localStorage / sessionStorage / cookie。

    # 4. 不写 data-layout 三值白名单。

    # 5. 注册机制唯一:只走 NavWidgets.register + 标准 __navWidgetQueue 兜底,
    #    不自造第二套注册表 / 自定义全局注册表。
    def test_single_registration_mechanism(self):
        self.assertIn('window.NavWidgets.register', self.src)
        self.assertIn('__navWidgetQueue', self.src)
        # 不得出现自造的第二套注册表全局表。
        for banned in ('__navTagRegistry', '__navTagRegister', 'window.__registry'):
            self.assertNotIn(banned, self.code)

    # 6. 词表:datalist id 常量在位;词表上限常量在位;收集去重 / 频次排序逻辑存在。
    def test_vocabulary_datalist_wired(self):
        self.assertIn('navTagWordList', self.src)
        self.assertIn('TAG_DATALIST_ID', self.src)
        self.assertIn('MAX_SUGGEST_WORDS', self.src)
        self.assertIn('collectWords', self.src)
        self.assertIn('suggestWords', self.src)
        # 重复注入幂等:datalist 只在不存在时创建。
        self.assertIn('datalistExists', self.src)

    # 7. 稳定配色:哈希函数存在;档位表固定且不少于 3 档;颜色从主题强调色派生;同名同档落点齐全。
    def test_stable_hash_coloring(self):
        self.assertIn('function hashTag', self.src)
        self.assertIn('TAG_VARIANTS', self.src)
        variants = re.search(r'TAG_VARIANTS\s*=\s*\[(.*?)\]\s*;', self.src, re.S)
        self.assertIsNotNone(variants, '档位常量缺失')
        self.assertGreaterEqual(variants.group(1).count('dh:'), 3, '同族档位不足 3 档')
        # 颜色必须跟主题强调色走,不能回到写死的彩色板。
        self.assertIn('--nav-accent', self.src)
        self.assertIn('function accentHsl', self.src)
        self.assertIn('data-nav-tag-color', self.src)
        self.assertIn('--nav-tag-c', self.src)
        # 配色路径不得引入随机数 / 当前时间,保证确定性。
        self.assertNotIn('Math.random', self.code)
        self.assertNotIn('Date.now', self.code)

    # 8. 卸载回调在位:observer 断开、datalist 移除、输入 list 解绑。
    def test_unmount_cleanup(self):
        self.assertIn('function unmount', self.src)
        self.assertIn('stopObserver', self.src)
        self.assertIn('removeChild', self.src)
        self.assertIn('removeAttribute', self.src)

    # 9. 自激回归:body 子树观察器会看见 datalist 的 childList 变化;
    #    refreshDatalist 必须在词表未变时直接返回,不能每帧清空重填。
    def test_datalist_refresh_is_change_guarded(self):
        # 取 refreshDatalist 开头到清空动作之间的守卫段,避免函数体正则
        # 被后续嵌套函数干扰。
        head = self.src.split('function refreshDatalist', 1)
        self.assertEqual(len(head), 2, 'refreshDatalist 函数未找到')
        guard = head[1].split('while (datalist.firstChild)', 1)
        self.assertEqual(len(guard), 2, 'refreshDatalist 缺清空动作')
        segment = guard[0]
        self.assertIn('existing.length === words.length', segment)
        self.assertIn(')) return;', segment)


class NavTagsStyleTests(SimpleTestCase):
    """nav-tags.css 视觉规则静态断言。"""

    def setUp(self):
        raw = read_text(TAGS_CSS_PATH)
        self.css = re.sub(r'/\*.*?\*/', '', raw, flags=re.S)

    # 1. 样式文件存在;命中哈希色相的 chip 选择器在位。
    def test_css_exists_and_chip_rule(self):
        self.assertTrue(os.path.exists(TAGS_CSS_PATH), 'nav-tags.css 未创建')
        self.assertIn('.site-tagchip[data-nav-tag-color]', self.css)
        self.assertIn('--nav-tag-c', self.css)

    # 2. datalist 是浏览器原生控件,本文件不写 datalist 样式。
    def test_css_skips_datalist(self):
        self.assertNotIn('datalist', self.css)

    # 3. 不用 !important 压既有规则。
    def test_css_no_important(self):
        self.assertNotIn('!important', self.css)



from .tests_nav_common import static_text as _static_text_bundle
SITES_JS = _static_text_bundle('js/nav-sites.js')


class StaticModuleHygieneTests(SimpleTestCase):
    """widgets / presets / cascade / tags 四个轻模块共用的源码卫生守卫。

    合并原先 4 份 test_no_network_calls、3 份存储检查与 2 份布局白名单检查;
    各模块自己的业务契约仍留在对应测试类里。
    """

    MODULES = {
        'nav-widgets.js': WIDGETS_JS_PATH,
        'nav-presets.js': PRESETS_JS_PATH,
        'nav-cascade.js': CASCADE_JS_PATH,
        'nav-tags.js': TAGS_JS_PATH,
    }
    STORAGE_MARKERS = ('localStorage', 'sessionStorage', 'document.cookie')

    def test_modules_have_no_network_calls(self):
        for name, path in self.MODULES.items():
            code = strip_comments(read_text(path))
            hits = [m for m in FRONTEND_NETWORK_MARKERS if m in code]
            self.assertFalse(hits, '%s 出现网络调用标记: %s' % (name, hits))

    def test_non_persistent_modules_do_not_touch_storage(self):
        for name in ('nav-widgets.js', 'nav-cascade.js', 'nav-tags.js'):
            code = strip_comments(read_text(self.MODULES[name]))
            hits = [m for m in self.STORAGE_MARKERS if m in code]
            self.assertFalse(hits, '%s 不得访问存储: %s' % (name, hits))

    def test_components_do_not_touch_layout_whitelist(self):
        for name in ('nav-cascade.js', 'nav-tags.js'):
            code = strip_comments(read_text(self.MODULES[name]))
            self.assertNotIn('data-layout', code, '%s 不得写 data-layout' % name)
            self.assertNotIn('NAV_LAYOUT', code, '%s 不得写 NAV_LAYOUT' % name)


class BulkSyncCompareHelpersTests(SimpleTestCase):
    """比对工具本身存在,且带 return-early 分支。"""

    def test_compare_helpers_defined(self):
        for helper in ('setTextIfChanged', 'setAttrIfChanged', 'setPropIfChanged'):
            self.assertIn('function %s(' % helper, SITES_JS)

    def test_helpers_return_early_on_equal_dom_value(self):
        # 文本:读回 textContent 相等即跳过
        self.assertRegex(SITES_JS, r'textContent === text\) return false')
        # 属性:读回 getAttribute 相等即跳过
        self.assertRegex(SITES_JS, r'getAttribute\(name\) === want\) return false')
        # 特性:读回 prop 相等即跳过
        self.assertRegex(SITES_JS, r'\$el\.prop\(name\) === val\) return false')


class BulkSyncBarBodyTests(SimpleTestCase):
    """syncBar 内写入全部经由比对工具,无裸 .text()/.attr()/.prop() 写入。"""

    def setUp(self):
        self.body = function_body(SITES_JS, 'syncBar')

    def test_no_bare_dom_write_in_sync_bar(self):
        # 函数体内不允许出现裸 jQuery 写入调用;文案/属性/特性必须走比对工具。
        bare = re.findall(r'\.(text|attr|prop)\s*\(', self.body)
        self.assertEqual(bare, [], 'syncBar 内存在未走比对工具的裸写入: %s' % bare)

    def test_sync_bar_uses_compare_helpers(self):
        self.assertIn('setTextIfChanged(', self.body)
        self.assertIn('setAttrIfChanged(', self.body)
        self.assertIn('setPropIfChanged(', self.body)

    def test_no_timeout_or_throttle_dedup(self):
        # 修法①禁止用 setTimeout/节流/时间窗去重掩盖自激。
        self.assertNotIn('setTimeout', self.body)
        self.assertNotIn('throttle', self.body)

    def test_reentrancy_guard_kept(self):
        # 既有 syncingBar 守卫保留(防重入),不被改成时间窗去重。
        self.assertIn('syncingBar', self.body)


class BulkSyncObserverTests(SimpleTestCase):
    """barObserver 原样保留:仍观察 #navMsBar 子树 childList。"""

    def test_bar_observer_still_watches_ms_bar(self):
        self.assertIn("const $bar = $('#navMsBar');", SITES_JS)
        self.assertIn('barObserver = new MutationObserver(syncBar)', SITES_JS)
        self.assertIn(
            'barObserver.observe($bar[0], { childList: true, subtree: true })',
            SITES_JS,
        )

    def test_observer_lazy_mount_kept(self):
        # 懒挂载逻辑不变:仅在 observer 缺失时创建,不重复 new。
        self.assertIn('if (window.MutationObserver && !barObserver)', SITES_JS)


class GuestSnapshotBulkContractTests(SimpleTestCase):
    """G3:访客快照多选并入 window.navBulk 统一口径,不再自成一套 API。

    快照侧只暴露 navGuestSnapshotBulk(同形方法),由 nav-guest-batch.js 在 ready
    末尾按「#navGroups 是否有站点卡」路由进 window.navBulk;自有 #ngSnapBulkBar
    UI 保留(共享吸底/禁用/靠右样式),但状态与动作必须走统一入口。
    """

    def setUp(self):
        base = pathlib.Path(settings.BASE_DIR) / 'nav' / 'static' / 'js'
        self.snap_js = (base / 'nav-guest-snapshot.js').read_text(encoding='utf-8')
        self.batch_js = (base / 'nav-guest-batch.js').read_text(encoding='utf-8')

    def test_snapshot_exposes_routeable_bridge(self):
        self.assertIn('window.navGuestSnapshotBulk = {', self.snap_js)
        for method in ('active:', 'enter:', 'exit:', 'count:', 'render:', 'selectAll:'):
            self.assertIn(method, self.snap_js, '快照桥缺方法: %s' % method)

    def test_snapshot_select_all_shared_by_ui_and_api(self):
        # 条上的「全选」按钮与 navBulk.selectAll 必须同源,不许各写一份。
        self.assertIn('selectAll: selectAllVisible', self.snap_js)
        self.assertIn('function selectAllVisible()', self.snap_js)
        self.assertGreaterEqual(self.snap_js.count('selectAllVisible()'), 2)

    def test_nav_bulk_routes_snapshot_first(self):
        # 有快照站点卡时,统一入口必须先路由到快照,否则会落到本机书签导入区。
        self.assertIn('window.navGuestSnapshotBulk', self.batch_js)
        self.assertIn("document.querySelector('#navGroups [data-site-item]')", self.batch_js)
        for method in ('enter:', 'exit:', 'isActive:', 'count:', 'render:', 'selectAll:'):
            self.assertIn(method, self.batch_js, 'navBulk 路由缺方法: %s' % method)

    def test_snapshot_bulk_has_no_native_dialog(self):
        # 与全站口径一致:二次确认走 navConfirm,禁止原生 confirm。
        self.assertNotIn('window.confirm(', self.snap_js)
        self.assertIn('window.navConfirm', self.snap_js)


class ImeCompositionTests(SimpleTestCase):
    """中文输入法:候选窗开着时,↑↓/Enter/Esc 不能被搜索框抢走。"""

    def test_search_box_ignores_composition_keys(self):
        js = static_text('js/nav-search.js')
        self.assertIn('isComposing', js)
        self.assertIn("'compositionstart'", js)
        self.assertIn("'compositionend'", js)
        self.assertIn("if (composing || (e.originalEvent && e.originalEvent.isComposing)) return;", js)

    def test_card_keyboard_nav_ignores_composition(self):
        js = static_text('js/stars-filter.js')
        self.assertIn('if (e.isComposing || e.keyCode === 229) return;', js)


class SearchPanelIndexTests(SimpleTestCase):
    """搜索建议复用 stars-filter 的内存索引,不再每次按键全量扫 DOM。"""

    def test_index_is_exposed(self):
        self.assertIn('window.navFilterIndex = navFilterIndex;', static_text('js/stars-filter.js'))

    def test_panel_uses_index_with_dom_fallback(self):
        js = static_text('js/nav-search.js')
        self.assertIn('window.navFilterIndex', js)
        self.assertIn('function cardPool()', js)
        self.assertIn("$('.nav-hub [data-site-item]').each", js)   # 索引缺失时的兜底仍在

    def test_panel_render_is_coalesced(self):
        js = static_text('js/nav-search.js')
        self.assertIn('requestAnimationFrame', js)
        self.assertIn('flushRender', js)

    def test_empty_result_offers_ai_find_entry(self):
        js = static_text('js/nav-search.js')
        for frag in ('data-ai-find', 'aiFindAvailable()', 'openAiFinder(q)',
                     'navAiScene', 'window.NAV_GUEST_MODE'):
            self.assertIn(frag, js, frag)


class DropdownAutoCloseTests(SimpleTestCase):
    """垫片必须实现 data-bs-auto-close,并按它决定点条目后收不收。"""

    def test_shim_reads_auto_close(self):
        js = static_text('bootstrap-shim.js')
        self.assertIn('data-bs-auto-close', js)
        self.assertIn('_uiAutoClose', js)
        self.assertIn("(m._uiAutoClose || 'true') === 'true'", js)

    def test_closing_menu_fires_events_and_syncs_aria(self):
        js = static_text('bootstrap-shim.js')
        self.assertIn('function closeMenu(menu)', js)
        self.assertIn("uiFire(menu, 'hide.bs.dropdown')", js)
        self.assertIn("uiFire(menu, 'hidden.bs.dropdown')", js)
        self.assertIn("setAttribute('aria-expanded', 'false')", js)

    def test_no_manual_body_click_hack(self):
        js = static_text('js/nav-sites.js')
        self.assertNotIn('document.body.click()', js)


class SsrfRedirectTests(SimpleTestCase):
    """出站请求必须逐跳校验,不能被 302 带去内网。"""

    def _resp(self, status, location=None):
        resp = MagicMock()
        resp.status_code = status
        resp.headers = {'Location': location} if location else {}
        return resp

    def test_redirect_to_private_ip_is_blocked(self):
        # 首跳放行(不想在测试里依赖 DNS),第二跳的 127.0.0.1 必须被拦下
        def fake_guard(url):
            if '127.0.0.1' in url:
                raise ValueError('不允许访问内网地址')
            return url

        with patch('nav.views_nav_base._guard_public_url', side_effect=fake_guard):
            with patch('requests.get', return_value=self._resp(302, 'http://127.0.0.1:8080/')) as get:
                with self.assertRaises(ValueError):
                    _safe_get('http://example.com/', timeout=1)
                self.assertEqual(1, get.call_count)

    @patch('nav.views_nav_base._guard_public_url', side_effect=lambda u: u)
    def test_redirect_is_followed_hop_by_hop(self, _guard):
        seq = [self._resp(302, 'http://example.com/b'), self._resp(200)]
        with patch('requests.get', side_effect=seq) as get:
            resp = _safe_get('http://example.com/a', timeout=1)
            self.assertEqual(200, resp.status_code)
            self.assertEqual(2, get.call_count)
            self.assertEqual('http://example.com/b', get.call_args_list[1][0][0])

    def test_meta_fetch_uses_safe_get(self):
        src = open(os.path.join(settings.BASE_DIR, 'nav', 'views_nav_sites.py'), encoding='utf-8').read()
        self.assertIn('_safe_get(url, timeout=8', src)
        assets = open(os.path.join(settings.BASE_DIR, 'nav', 'views_nav_assets.py'), encoding='utf-8').read()
        self.assertIn('_safe_get(url, timeout=6', assets)
        self.assertIn('_safe_get(meta[\'url\'], timeout=12', assets)


class WriteTokenTests(SimpleTestCase):
    """令牌比较要常量时间,cookie 要 HttpOnly。"""

    def test_token_compare_is_constant_time(self):
        self.assertTrue(_token_eq('abc', 'abc'))
        self.assertFalse(_token_eq('abc', 'abd'))
        self.assertFalse(_token_eq('', 'abc'))

    def test_middleware_uses_httponly_cookie(self):
        src = open(os.path.join(settings.BASE_DIR, 'config', 'middleware.py'), encoding='utf-8').read()
        self.assertIn('httponly=True', src)
        self.assertIn('hmac.compare_digest', src)


class CacheAndSwTests(SimpleTestCase):
    def test_static_version_only_scans_app_static(self):
        src = open(os.path.join(settings.BASE_DIR, 'config', 'context_processors.py'), encoding='utf-8').read()
        self.assertNotIn("'nav' / 'static', settings.BASE_DIR / 'static'", src)
        self.assertIn("> 2", src)

    def test_sw_only_caches_static_and_skips_range(self):
        src = open(os.path.join(settings.BASE_DIR, 'nav', 'views_nav_tools.py'), encoding='utf-8').read()
        self.assertIn("if (!url.pathname.startsWith('/static/')) return;", src)
        self.assertNotIn("url.pathname.startsWith('/api/') || url.pathname.startsWith('/admin/')", src)
        self.assertIn("req.headers.get('range')", src)


class InlineHandlerTests(TestCase):
    """模板里不许再有内联 onclick:统一走 data-on-click 委托。"""

    def test_rendered_page_has_no_inline_onclick(self):
        html = cached_owner_page_html()
        self.assertNotIn('onclick=', html)
        self.assertIn('data-on-click="navAiOpen"', html)
        self.assertIn('data-on-click="toggle"', html)
        self.assertIn('data-on-click="copy-value"', html)

    def test_dispatcher_exists(self):
        js = static_text('js/nav-sites.js')
        self.assertIn("[data-on-click]", js)
        self.assertIn("act === 'toggle'", js)


class HelpBubbleRemovedTests(SimpleTestCase):
    """问号说明已并入统一 tooltip,不该再有第三套气泡。"""

    def test_help_bubble_gone(self):
        self.assertNotIn('nav-help-bubble', static_text('js/nav-sites.js'))
        self.assertNotIn('.nav-help-bubble {', static_text('css/nav-sites.css'))

    def test_help_icons_use_data_tip(self):
        with open(os.path.join(settings.BASE_DIR, 'nav', 'templates', 'nav', 'nav_sites.html'),
                  encoding='utf-8') as fh:
            html = fh.read()
        self.assertNotIn('data-help=', html)


class PresetApplySideEffectsTests(SimpleTestCase):
    """2026-12-16:布局预设刷新密度/字号必须直接 paint，不能伪造 click 把快捷设置下拉顶掉。"""

    def test_apply_preset_repaints_without_synthetic_click(self):
        js = strip_comments(static_text('js/nav-sites.js'))
        body = slice_between(js, 'function applyPresetNow(id) {', "$(document).on('click', '[data-preset]'")
        self.assertNotIn(".trigger('click')", body)
        self.assertIn('if (window.__navPaintDensity) window.__navPaintDensity(dens);', body)
        self.assertIn('if (window.__navPaintFontScale) window.__navPaintFontScale(fs);', body)
        self.assertIn('window.__navPaintFontScale = paint;', js)
        self.assertIn('window.__navPaintDensity = paint;', js)

    def test_font_scale_paint_highlights_auto_on_empty_value(self):
        js = strip_comments(static_text('js/nav-sites.js'))
        font = slice_between(js, 'function initNavFontScale() {', 'function initNavDensity() {')
        self.assertIn("paint(window.navStorageGet(key) || '');", font)
        self.assertIn("$(this).toggleClass('btn-secondary', mine === v)", font)
        preset = slice_between(js, 'function applyPresetNow(id) {', "$(document).on('click', '[data-preset]'")
        self.assertIn("const fs = window.navStorageGet('navFontScale') || '';", preset)
        self.assertIn('window.__navPaintFontScale(fs);', preset)


class NavUiRegressionDec19Tests(SimpleTestCase):
    """2026-12-19 实测问题回归：加载环不再顶页面、目录跳转即时反馈、胶囊不把页面拽回顶部、完成可退出。"""

    def test_load_ring_is_fixed_overlay_and_not_driven_by_group_mutations(self):
        css = static_text('css/nav-sites.css')
        self.assertIn('position: fixed; left: 50%; top: 18%; z-index: 2100;', css)
        js = strip_comments(static_text('js/nav-sites-nav.js'))
        body = slice_between(js, 'function initNavLoadRing() {', 'function navTidyDescriptions')
        self.assertIn('navGroupsMutateSync.forEach', body)
        self.assertNotIn("show();", body)   # 不再在 #navGroups 每次 mutation 时重新显示
        self.assertEqual(1, body.count("$ring.removeClass('d-none')"))   # 仅初始化首绘显示一次

    def test_toc_jump_scrolls_immediately_and_can_pause_lazy_io(self):
        js = strip_comments(static_text('js/nav-sites-nav.js'))
        body = slice_between(js, 'function initTocJump() {', 'initCatStrip();')
        self.assertIn('go(target || cat || host, href);', body)
        self.assertIn('pauseAutoLoad', body)
        self.assertIn('schedulePendingRealign', body)
        self.assertNotIn('preloadThrough', body)
        lazy = strip_comments(static_text('js/nav-lazy.js'))
        self.assertIn('pauseAutoLoad: setAutoLoadPaused', lazy)
        self.assertIn('ioPaused', lazy)

    def test_capsule_matches_hash_href_and_scrolls_only_itself(self):
        js = strip_comments(static_text('js/nav-sites-nav.js'))
        body = slice_between(js, 'function initSubCapsule() {', 'function initSubFilter() {')
        self.assertIn("String(activeHref || '').replace(/^#/, '')", body)
        self.assertIn('box.scrollLeft = left', body)
        self.assertNotIn('scrollIntoView', body)

    def test_sort_exit_resets_state_and_can_cancel_loading(self):
        js = strip_comments(static_text('js/nav-site-sort.js'))
        body = slice_between(js, 'function exit(flush) {', 'function restoreRow(row, snapshot)')
        self.assertIn("document.body.classList.remove('site-sort-crosscat', 'site-sort-focus')", body)
        self.assertIn('state.loading = false;', body)
        self.assertIn('state.loadToken += 1;', body)
        self.assertIn('isOn: function () { return state.entries.length > 0 || state.loading; }', js)

    def test_static_version_prefers_deploy_stamp(self):
        src = open(os.path.join(settings.BASE_DIR, 'config', 'context_processors.py'), encoding='utf-8').read()
        self.assertIn('VERCEL_GIT_COMMIT_SHA', src)
        self.assertIn('VERCEL_DEPLOYMENT_ID', src)


class NavUiAuditDec21Tests(SimpleTestCase):
    """2026-12-21 新版界面审核回归：五布局细节、手机浮层、多选星标、设置滚动与默认值。"""

    def test_card_and_magazine_name_rows_are_nowrap_flex_and_tags_center(self):
        css = strip_css_comments(static_text('css/nav-sites.css'))
        self.assertIn('.nav-hub:not([class*="lyr-"]):not(.nav-preset-portal) .site-card .site-name {', css)
        card = slice_between(css,
                             '.nav-hub:not([class*="lyr-"]):not(.nav-preset-portal) .site-card .site-name {',
                             '.nav-hub:not([class*="lyr-"]):not(.nav-preset-portal) .site-card .site-favwrap {')
        self.assertIn('display: flex; flex-wrap: nowrap; align-items: center;', card)
        mag = slice_between(css,
                            '.nav-hub.lyr-mag .site-card .site-name {',
                            '.nav-hub.lyr-mag .site-card .site-text {')
        self.assertIn('display: flex; flex-wrap: nowrap; align-items: center;', mag)
        self.assertIn('.nav-hub .site-card-box .site-tags { align-items: center; }', css)

    def test_no_result_and_mobile_sheets_are_contained(self):
        css = strip_css_comments(static_text('css/nav-sites.css'))
        self.assertIn('#navNoResult {', css)
        self.assertIn('#navNoResult .nav-empty-recs {', css)
        self.assertIn('overflow-x: auto; overflow-y: hidden;', css)
        self.assertIn('body > .dropdown-menu.nav-mobile-sheet.show {', css)
        self.assertIn('body:has(> .dropdown-menu.nav-mobile-sheet.show)::before {', css)
        html = nav_text('templates/nav/nav_sites.html')
        self.assertEqual(2, html.count('nav-mobile-sheet-menu'))
        shim = static_text('bootstrap-shim.js')
        self.assertIn("menu.classList.contains('nav-mobile-sheet-menu')", shim)
        self.assertIn("menu.classList.add('nav-mobile-sheet');", shim)

    def test_settings_body_scrolls_only_tab_content(self):
        css = strip_css_comments(static_text('css/nav-sites.css'))
        body = slice_between(css,
                             '#navSettingsMenu .offcanvas-body {\n    display: flex; flex-direction: column; overflow: hidden;',
                             '#navSettingsMenu .offcanvas-body > .nav-set-mode-note')
        self.assertIn('display: flex; flex-direction: column; overflow: hidden;', body)
        pane = slice_between(css,
                             '#navSettingsMenu .offcanvas-body > .tab-content {',
                             '#navSettingsMenu.nav-set-center .offcanvas-body { overflow: hidden; }')
        self.assertIn('overflow-y: auto; overflow-x: hidden;', pane)
        self.assertIn('flex: 1 1 auto; min-height: 0;', pane)

    def test_mobile_view_toggle_moves_into_category_title(self):
        js = strip_comments(static_text('js/nav-sites.js'))
        body = slice_between(js, 'function bindMobileViewMore() {', 'const focusExit =')
        self.assertIn('function placeToggle()', body)
        self.assertIn("host.classList.add('nav-has-view-toggle')", body)
        self.assertIn('host.appendChild(toggle)', body)
        stars = strip_comments(static_text('js/stars-filter.js'))
        self.assertIn('#navViewMoreToggle', stars)
        css = strip_css_comments(static_text('css/nav-sites.css'))
        self.assertIn('.nav-cat-title.nav-has-view-toggle {', css)
        self.assertIn('#navViewBar:not(.is-open):not(:has(> #navViewMoreToggle))', css)

    def test_mobile_defaults_and_desktop_only_settings_hidden(self):
        js = strip_comments(static_text('js/nav-sites.js'))
        self.assertIn('function navDefaultLayout() {', js)
        body = slice_between(js, 'function navDefaultLayout() {', 'function applyNavLayout(v) {')
        self.assertIn("matchMedia('(max-width: 767.98px)').matches", body)
        self.assertIn("return 'list';", body)
        html = nav_text('templates/nav/nav_sites.html')
        self.assertIn('<option value="blank" data-i18n="order.open-new-tab">', html)
        self.assertIn('<option value="self" data-i18n="order.open-self">', html)
        self.assertIn('nav-set-mobile-hide', html)
        self.assertIn('nav-weather-switch-row', html)
        quick = nav_text('templates/nav/partials/quick_settings.html')
        self.assertIn('nav-weather-switch-row', quick)
        css = strip_css_comments(static_text('css/nav-sites.css'))
        self.assertIn('.nav-set-mobile-hide { display: none !important; }', css)
        self.assertIn('.nav-weather-switch-row { display: none !important; }', css)

    def test_bulk_star_hidden_and_bars_concede_to_overlays(self):
        css = strip_css_comments(static_text('css/nav-sites.css'))
        self.assertIn('.site-card-box:has(.site-bulk-check, .ng-check) .site-star { display: none !important; }', css)
        self.assertIn('body:has(.dropdown-menu.show) #navMsBar', css)
        self.assertIn('body:has(.offcanvas.show) #navMsBar', css)
        self.assertIn('body:has(#navToc.show) #navMsBar', css)
        snap = strip_comments(static_text('js/nav-guest-snapshot.js'))
        self.assertIn("document.body.classList.toggle('bulk-mode', bulkOn);", snap)
        self.assertIn('bottom: max(14px, env(safe-area-inset-bottom, 0px));', css)

    def test_art_polish_brand_accent_empty_line_icon_and_fav_tray(self):
        """2026-12-21 美术细节：品牌朱砂红色板、搜索空态线性 SVG、favicon 浅灰描边白底托盘。

        空态与答题页的自绘线性 SVG 统一 2px 线宽(2026-12-26 图标语言统一),不再各写各的。
        """
        from nav.brand import BRAND_ZHU

        html = nav_text('templates/nav/nav_sites.html')
        self.assertIn('data-accent="%s"' % BRAND_ZHU, html)
        self.assertIn('data-i18n-attr="title:settings.accent-brand-red"', html)
        self.assertNotIn('fa-face-meh', html)
        self.assertIn('class="nav-empty-ico"', html)
        self.assertIn('stroke-width="2"', html)
        quiz = nav_text('templates/nav/nav_quiz.html')
        self.assertNotIn('stroke-width="2.1"', quiz)
        self.assertNotIn('stroke-width="2.2"', quiz)
        css = strip_css_comments(static_text('css/nav-sites.css'))
        self.assertIn('#navNoResult .nav-empty-ico {', css)
        self.assertIn('.nav-hub .site-card img.site-fav {', css)
        self.assertIn('background: #fff;', css)
        self.assertIn('0 0 0 1px rgba(0, 0, 0, .06)', css)

    def test_quiz_page_accent_matches_brand(self):
        """答题页配色与主站品牌朱砂红同源（浅色 BRAND_ZHU / 暗色 #e0715f）。"""
        from nav.brand import BRAND_ZHU

        quiz = nav_text('templates/nav/nav_quiz.html')
        self.assertIn('--accent: %s;' % BRAND_ZHU, quiz)
        self.assertIn('--accent: #e0715f;', quiz)
        self.assertNotIn('#3b5bfd', quiz)
        self.assertNotIn('#8fa0ff', quiz)
        self.assertNotIn('#8a5cf6', quiz)
        self.assertNotIn('rgba(59, 91, 253', quiz)

    def test_modal_titles_use_subtitle_tag_and_mobile_hides_pet_grip(self):
        """2026-12-21 美术细节：AI 接口标题改双行小标签，手机隐藏桌宠设置拖拽抓手。"""
        html = nav_text('templates/nav/nav_sites.html')
        self.assertIn('<div class="nav-modal-head">', html)
        self.assertIn('<span class="nav-modal-tag" data-i18n="settings.shared-site-finder-cla">', html)
        guest_ai = strip_comments(static_text('js/nav-guest-ai.js'))
        self.assertIn('class="nav-modal-tag"', guest_ai)
        self.assertIn("'ga.local_tag'", guest_ai)
        self.assertIn('仅本机 · Key 不出浏览器', guest_ai)
        self.assertNotIn('<small class="text-muted fw-normal fs-6">仅本机：Key 不出浏览器</small>', guest_ai)
        css = strip_css_comments(static_text('css/nav-sites.css'))
        self.assertIn('.nav-modal-head {', css)
        self.assertIn('.nav-modal-tag {', css)
        self.assertIn('#navPetSettingsModal .nav-pet-resize-grip { display: none !important; }', css)
        # 标签行居中（6 项审核 1）：父容器 + 子项双重兜底，避免被「子页」胶囊拉高
        self.assertIn('.nav-hub .site-card-box .site-tags { align-items: center; }', css)
        self.assertIn('.nav-hub .site-card-box .site-tags > * { align-self: center; }', css)

    def test_final_pixel_polish_punctuation_topbar_icons_footer_nums_weather_night(self):
        """2026-12-21 像素级复核：全角标点、手机顶栏纯图标、宠物设置去图标、footer 右对齐、等宽数字、夜间天气情绪。"""
        import re
        css = strip_css_comments(static_text('css/nav-sites.css'))
        self.assertIn('body, button, input, select, textarea { font-variant-numeric: tabular-nums; }', css)
        self.assertIn('.modal-footer { justify-content: flex-end; }', css)
        self.assertIn('.nav-topbar .nav-chip--icon,', css)
        self.assertIn('body[data-nav-wall="1"] .nav-topbar .nav-chip--icon {', css)
        self.assertIn('border-color: transparent;', css)
        self.assertIn('.nav-wx-sun-fill { fill: url(#navWxNightFade);', css)
        self.assertIn('.nav-wx-daybar-moon {', css)

        wx = static_text('js/pet-weather.js')
        self.assertIn('const isNight = nowM != null && (nowM < rise || nowM > set);', wx)
        self.assertIn('nav-wx-sun--night', wx)
        self.assertIn('nav-wx-sun-fill', wx)
        self.assertIn('id="navWxNightFade"', wx)
        self.assertIn('nav-wx-daybar-moon', wx)

        pet = static_text('js/pet-core.js')
        a = pet.index("const petSetModal = document.createElement('div');")
        b = pet.index('document.body.appendChild(petSetModal);', a)
        block = pet[a:b]
        self.assertNotIn('fas fa-gear me-1"></i>宠物设置', block)
        self.assertEqual(8, block.count('class="nav-pet-set-sub"'))
        for sub in re.findall(r'<div class="nav-pet-set-sub">(.*?)</div>', block, re.S):
            self.assertNotIn('<i', sub, sub)
        # 只剩顶部 3 个 Tab 按钮保留图标
        self.assertEqual(3, len(re.findall(r'data-bs-toggle="tab"[^>]*><i class="', block)))
        for phrase in ('朗读气泡（浏览器语音，免 Key）', '安静（少说话少动）', '不散步（手动点菜单）',
                       '界面开合音效（弹窗 / 抽屉 / 下拉 whoosh）',
                       'weather.cma.cn（免 Key，国内实测 0.2 秒）', '问天气用；数据来自'):
            self.assertIn(phrase, block)
        self.assertNotIn('免 key', block)
        self.assertNotIn('朗读气泡(浏览器语音', block)

        html = nav_text('templates/nav/nav_sites.html')
        self.assertIn('menu.bring-your-own-key-can', html)
        self.assertIn('menu.re-tag-local-bookmarks', html)
        self.assertNotIn('用自带 Key,候选只存本机', html)
        self.assertIn('topbar.random-image-picsum-pu', html)

        guest_ai = strip_comments(static_text('js/nav-guest-ai.js'))
        self.assertIn('填好接口地址 / Key / 模型后直接聊；记录与记忆只存本机。', guest_ai)
        self.assertIn('小分类（可选）', guest_ai)
        self.assertNotIn('(不指定，大类直属)', guest_ai)
        manage = static_text('js/nav-guest-manage.js')
        self.assertIn('高级选项（子网页 / 备用网址）', manage)
        self.assertIn('如：免费，常用，推理', manage)
        self.assertIn('还没有标签，可在编辑书签或 AI 分类时补上', manage)

        from .tests_nav_i18n_cleanup import _key_entries
        i18n = static_text('js/nav-i18n.js')
        zh_pairs = {zh: en for _k, zh, en in _key_entries(i18n)}
        for key in ('用自带 Key，候选只存本机', '三列卡片 + 简介（默认）', '桌宠物（小鲸鱼）',
                    '高级选项（子网页 / 备用网址）', '随机图片（picsum 公开图库，免 Key，每次刷新换一张）'):
            self.assertIn(key, zh_pairs, '词条缺少中文默认: ' + key)
            self.assertTrue(zh_pairs[key].strip(), '词条缺少英文译文: ' + key)

    def test_modal_open_no_mobile_flash(self):
        """2026-12-21:弹窗打开不再闪：遮罩同帧变暗、入场不透明淡入、手机去掉 backdrop blur 合成层。"""
        shim = (NAV_DIR / 'static' / 'bootstrap-shim.js').read_text(encoding='utf-8')
        self.assertIn("backdropEl.className = 'ui-backdrop show';", shim)
        self.assertNotIn("requestAnimationFrame(() => { if (back) back.classList.add('show'); });", shim)
        self.assertIn("b.classList.add('fade');", shim)
        self.assertIn('.modal.show .modal-content { animation: none; }', shim)
        self.assertIn('@keyframes uiModalIn { from { transform: translateY(6px); } to { transform: none; } }', shim)
        self.assertNotIn('@keyframes uiModalFade', shim)
        # 入场 keyframe 不再出现 opacity:0（否则低帧率移动端第一帧透明、下一帧全显 = 闪一下）
        anim = slice_between(shim, '@keyframes uiModalIn', ';')
        self.assertNotIn('opacity', anim)
        css = strip_css_comments(static_text('css/nav-sites.css'))
        self.assertIn('@media (max-width: 1023.98px), (pointer: coarse) {\n    .ui-backdrop {', css)
        self.assertIn('backdrop-filter: none;', css)
        self.assertIn('background: rgba(6, 10, 16, .58);', css)

    def test_modal_open_mobile_hardening_round2(self):
        """2026-12-22:真机(iOS Safari 26)仍闪 → 手机端弹窗完全不做动画/过渡/毛玻璃重合成。

        1) 入场动画只留给桌面鼠标端(悬停精确指针 + ≥768px),手机/触屏 animation:none;
        2) 手机遮罩 transition:none(直接显隐),弹窗内容(含主题皮肤)也不当毛玻璃;
        3) 弹窗打开时停掉背后吸顶顶栏的 backdrop-filter;
        4) 吸底多选条隐藏改用 body.ui-modal-open(Modal.show 同帧加类),不再用 body:has(.modal.show)。
        """
        shim = (NAV_DIR / 'static' / 'bootstrap-shim.js').read_text(encoding='utf-8')
        self.assertIn(
            "'@media (prefers-reduced-motion: no-preference) and (hover: hover) and (pointer: fine) and (min-width: 768px) {'",
            shim)
        self.assertIn(
            "'@media (prefers-reduced-motion: reduce), (hover: none), (pointer: coarse), (max-width: 767.98px) {'",
            shim)
        # 入场动画只在桌面鼠标端的媒体查询后面,别的地方不得再挂无条件的 uiModalIn 动画
        self.assertEqual(1, shim.count('animation: uiModalIn'))
        self.assertIn("document.body.classList.add('ui-modal-open');", shim)
        self.assertIn("document.body.classList.remove('ui-modal-open');", shim)
        css = strip_css_comments(static_text('css/nav-sites.css'))
        mobile = css.split('@media (max-width: 1023.98px), (pointer: coarse) {', 1)[1]
        self.assertIn('transition: none;', mobile)                 # 手机遮罩不做透明度过渡
        self.assertIn('backdrop-filter: none !important;', mobile)  # .modal-content/.modal-dialog 去毛玻璃
        self.assertIn('body.ui-modal-open .nav-topbar.is-stuck {', mobile)
        self.assertIn('body.ui-modal-open #navMsBar', css)
        self.assertNotIn('body:has(.modal.show)', css)


class UsageOrderSolidifyTests(TestCase):
    """2026-12-22:「按常用度 → 写入默认顺序」——写库前必须 navConfirm 二次确认。"""

    def test_template_button_only_on_owner_page(self):
        tpl = nav_text('templates/nav/nav_sites.html')
        self.assertIn("{% if not nav_guest_mode %}\n                    {% comment %} 2026-12-22", tpl)
        self.assertIn('id="navSortSolidifyRow"', tpl)
        self.assertIn('id="navSortSolidify"', tpl)
        self.assertIn('order.write-most-used-order-', tpl)
        self.assertIn('"usageOrder": "{% url \'nav_site_order_usage\' %}"', tpl)
        # 访客端不渲染写库入口;主人页有且只有一份
        self.assertNotIn('id="navSortSolidify"', cached_guest_page_html())
        owner = cached_owner_page_html()
        self.assertEqual(1, owner.count('id="navSortSolidify"'))
        self.assertIn('"usageOrder"', owner)
        # 按钮在「卡片排序」卡片内、紧跟在排序方式 select 之后
        card = tpl.split('quick.card-order', 1)[1].split('settings.show-hide-elements', 1)[0]
        self.assertIn('id="navSortMode"', card)
        self.assertIn('id="navSortSolidify"', card)

    def test_js_confirms_before_writing_and_syncs_visibility(self):
        js = strip_comments(static_text('js/stars-filter.js'))
        start = js.index('NAV_SOLIDIFY_BTN.addEventListener')
        block = js[start:js.index('navSyncSortSolidify();', start)]
        # 顺序锁死:先弹确认框(危险样式),确认后才发 POST
        ask = block.index('window.navConfirm')
        ajax = block.index('SF_URLS.usageOrder, method')
        self.assertLess(ask, ajax)
        self.assertIn('danger: true', block[ask:ajax])
        self.assertIn('if (!window.navConfirm) return;', block)   # 没有确认层绝不写库
        self.assertIn('if (!ok) return;', block)
        self.assertIn("method: 'POST'", block)
        self.assertIn("'X-CSRFToken': csrf()", block)
        # 成功后切回默认顺序并刷新(否则页面还停在旧的默认 DOM 顺序)
        self.assertIn("localStorage.setItem(NAV_SORT_KEY, 'default')", block)
        self.assertIn('window.location.reload()', block)
        # 只有 usage 时露出按钮
        self.assertIn("navSortModeGet() !== 'usage'", js)
        self.assertIn('navSyncSortSolidify();', js)

    def test_i18n_keys_present(self):
        from .tests_nav_i18n_cleanup import _key_entries
        i18n = static_text('js/nav-i18n.js')
        zh_pairs = {zh: en for _k, zh, en in _key_entries(i18n)}
        for key in ('把常用度顺序写入默认顺序', '写入数据库给所有设备共用，会覆盖现有手工顺序',
                    '把常用度顺序写入默认顺序？', '写入并覆盖', '写入失败，请重试'):
            self.assertIn(key, zh_pairs, '词条缺少中文默认: ' + key)
            self.assertTrue(zh_pairs[key].strip(), '词条缺少英文译文: ' + key)
