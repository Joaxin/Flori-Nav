# nav/tests_nav_widgets.py
"""P2 R-21 小组件注册表(nav-widgets.js)静态断言测试。

只跑本域::

    .venv/bin/python manage.py test nav.tests_nav_widgets -v 2

断法与既有 ``tests_nav_presets.py`` 一致:Django TestCase + 直接读 JS 源码文本做
稳定断言,不引入新依赖、不模拟浏览器运行。真实 DOM / 双宽度触发取证另见
``借鉴调研/p2/07-注册表A.md``。

契约落点:``借鉴调研/p2/07-注册表A.md`` 第 1 节 schema 全文。

接线口径(集成后,2026-11-22):三份旁路补丁已由单一模板写者过户到
``nav_sites.html``;本域守卫语义从"模板不得改动"转为"模板必须已正确接线"。
"""
import os
import re

from django.test import TestCase
from django.urls import reverse

NAV_DIR = os.path.dirname(os.path.abspath(__file__))
_JS_PATH = os.path.join(NAV_DIR, 'static', 'js', 'nav-widgets.js')
_TEMPLATE_PATH = os.path.join(NAV_DIR, 'templates', 'nav', 'nav_sites.html')

# 集成后模板接线的三个静态引用(路径 → 标签类型)。
_WIRED_REFS = [
    ('js/nav-widgets.js', 'script'),
    ('js/nav-skins.js', 'script'),
    ('css/nav-skins.css', 'link'),
]

# 零网络标记(与 p0 gate NETWORK_MARKERS 同口径)。
_NETWORK_MARKERS = ['fetch(', 'XMLHttpRequest', 'sendBeacon', '$.ajax',
                    'axios', '/api/nav/', 'api/nav']


def _read_js():
    if not os.path.exists(_JS_PATH):
        return ''
    with open(_JS_PATH, encoding='utf-8') as fh:
        return fh.read()


def _read_template():
    if not os.path.exists(_TEMPLATE_PATH):
        return ''
    with open(_TEMPLATE_PATH, encoding='utf-8') as fh:
        return fh.read()


def _strip_django_comments(src):
    """剥掉 Django 模板注释 ``{% comment %}…{% endcomment %}`` 与 ``{# … #}``。

    接线断言必须在"活代码"上判定:被注释掉的引用不算接线。
    """
    src = re.sub(r'\{%\s*comment\s*%\}.*?\{%\s*endcomment\s*%\}', '', src, flags=re.S)
    src = re.sub(r'\{#.*?#\}', '', src, flags=re.S)
    return src


def _strip_comments(src):
    """剥掉块注释与行注释,只留可执行代码,避免注释里的禁词误报。"""
    src = re.sub(r'/\*.*?\*/', '', src, flags=re.S)
    src = re.sub(r'//[^\n]*', '', src)
    return src


def _function_body(src, fn_name):
    """取出 `function <fn_name>(...) { ... }` 函数体文本。"""
    match = re.search(
        r'function ' + re.escape(fn_name) + r'\([^)]*\) \{\n(.*?)\n\}', src, re.S)
    return match.group(1) if match else ''


class NavWidgetsRegistryTests(TestCase):
    """nav-widgets.js 注册表 schema / 队列兜底 / 幂等 / 隔离 静态断言。"""

    def setUp(self):
        self.src = _read_js()
        self.code = _strip_comments(self.src)

    # 1. 模块文件存在且挂 window.NavWidgets。
    def test_file_exists_and_exposes_global(self):
        self.assertTrue(os.path.exists(_JS_PATH), 'nav-widgets.js 未创建')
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
    def test_no_network_calls(self):
        hits = [m for m in _NETWORK_MARKERS if m in self.code]
        self.assertFalse(hits, '注册表出现网络调用标记: %s' % hits)

    # 4. 队列兜底:__navWidgetQueue 键存在,载入后 drain 并清空。
    def test_queue_fallback_exists_and_drains(self):
        self.assertIn('__navWidgetQueue', self.src)
        self.assertIn('QUEUE_KEY', self.src)
        self.assertIn('function _drainQueue', self.src)
        drain_body = _function_body(self.src, '_drainQueue')
        self.assertIn('Array.isArray', drain_body)
        self.assertIn('register(def)', drain_body)
        self.assertIn('queue.length = 0', drain_body)
        # 启动段必须在挂载(DOMContentLoaded 回调 / 直接 autoStart)之前 drain 队列。
        drain_call = self.src.index('_drainQueue();')
        self.assertLess(drain_call, self.src.index("addEventListener('DOMContentLoaded'"))
        self.assertLess(drain_call, self.src.rindex('_autoStart();'))

    # 5. 异常隔离:mount 包在 try/catch 内,错误记进 state.error,不中断后续组件。
    def test_mount_isolated_by_try_catch(self):
        body = _function_body(self.src, '_mountOne')
        self.assertIn('try', body)
        self.assertIn('catch', body)
        self.assertIn('state.error', body)
        self.assertIn('STATUS_ERROR', body)
        # 隔离状态进 list():error 字段对外可见。
        list_body = _function_body(self.src, 'list')
        self.assertIn('error', list_body)

    # 6. priority 升序:排序比较器按 priority 数值差,缺省优先级常量在位。
    def test_priority_ascending_sort(self):
        self.assertIn('DEFAULT_PRIORITY', self.src)
        mount_body = _function_body(self.src, 'mountAll')
        self.assertIn('sort', mount_body)
        self.assertIn('pa - pb', mount_body)
        self.assertIn('Number(def.priority)', self.src)

    # 7. 幂等:已挂载守卫 + 已占用元素表;重复 register 覆盖定义但不重复 mount。
    def test_idempotent_register_guard(self):
        register_body = _function_body(self.src, 'register')
        self.assertIn('state.mounted', register_body)
        mount_body = _function_body(self.src, '_mountOne')
        self.assertIn('state.mounted', mount_body)
        self.assertIn('_mountedEls', self.src)
        self.assertIn('indexOf', mount_body)
        # 重复挂载不产生重复 DOM:已占用元素表去重。
        self.assertIn('_mountedEls.push', mount_body)
        self.assertIn('_mountedEls.indexOf', mount_body)

    # 8. 零存储:不读写 localStorage / sessionStorage / cookie。
    def test_no_storage_access(self):
        for marker in ('localStorage', 'sessionStorage', 'document.cookie'):
            self.assertNotIn(marker, self.code, '注册表不得访问存储: %s' % marker)

    # 9. unmount / remount 协议:unmount 回调卸载;remount 先全卸再重跑。
    def test_unmount_and_remount_protocol(self):
        unmount_body = _function_body(self.src, 'unmount')
        self.assertIn('def.unmount', unmount_body)
        self.assertIn('STATUS_UNMOUNTED', unmount_body)
        remount_body = _function_body(self.src, 'remount')
        self.assertIn('unmount(id)', remount_body)
        self.assertIn('mountAll(null)', remount_body)

    # 10. 选择器无落点记 skipped;缺选择器回落 root/body,不抛错。
    def test_missing_selector_marked_skipped(self):
        resolve_body = _function_body(self.src, '_resolveEl')
        self.assertIn('querySelector', resolve_body)
        mount_body = _function_body(self.src, '_mountOne')
        self.assertIn('STATUS_SKIPPED', mount_body)
        self.assertIn('no-match', mount_body)
        self.assertIn('el-busy', mount_body)


class NavWidgetsWiringTests(TestCase):
    """集成后接线断言:模板必须已正确挂载 widgets / skins 三份静态引用。"""

    def setUp(self):
        self.template = _read_template()
        self.live_template = _strip_django_comments(self.template)
        self.rendered = self.client.get('/nav/').content.decode('utf-8')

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
        # 协议本身靠 __navWidgetQueue 队列兜底,不依赖加载顺序;此处仅记录当前物理顺序。


class NavRelocatedViewControlsTests(TestCase):
    """2026-12-12:左下工具条退役;专注进视图条,目录一键折叠进目录头,回顶保留右下。"""

    def setUp(self):
        self.tpl = _read_template()
        self.rendered = self.client.get('/nav/').content.decode('utf-8')

    def test_focus_button_lives_in_view_bar(self):
        bar = self.tpl[self.tpl.index('id="navViewBar"'):self.tpl.index('id="navLoadRing"')]
        self.assertIn('id="navFocusToggle"', bar)
        self.assertIn('<span>专注</span>', bar)

    def test_sort_toggle_lives_in_view_bar(self):
        """2026-12-13:排序改主页所见即所得,视图条「整理」是唯一开关;访客态不出现。"""
        bar = self.tpl[self.tpl.index('id="navViewBar"'):self.tpl.index('id="navLoadRing"')]
        self.assertIn('id="navSortToggle"', bar)
        self.assertIn('<span>整理</span>', bar)
        self.assertIn('id="navSortToggle"', self.rendered)
        guest = self.client.get('/nav/guest/').content.decode('utf-8')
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
        self.assertIn('position: fixed; right: 24px; bottom: 24px; z-index: 1038;', css)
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


class NavDeleteUndoTests(TestCase):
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


class NavTidyModePolishTests(TestCase):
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
        js = self._js('nav-i18n.js')
        for frag in ("'整理': 'Tidy'", "'完成': 'Done'"):
            self.assertIn(frag, js)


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
        toc = toc[:toc.index('</nav>')]
        self.assertNotIn('href="#"', toc)

    def test_two_level_unclassified_block_has_anchor_too(self):
        from .models import NavSite
        NavSite.objects.all().delete()
        NavSite.objects.create(name='甲', url='https://a.example', category='工具', subcat='')
        NavSite.objects.create(name='乙', url='https://b.example', category='工具', subcat='初询')
        html = self.client.get('/nav/').content.decode('utf-8')
        self.assertIn('id="navSubU1"', html)
