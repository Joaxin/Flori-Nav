"""CSS / 布局几何静态契约(合并自原 tests_nav_modal_geometry / backtop_hit / legacy_css / no_native_dialogs / p0_gate)。

弹层几何一致性、回顶按钮 z-index 命中层级、旧版布局规则清理、禁止浏览器原生弹窗。
"""

import pathlib
import re
import os

from django.conf import settings
from django.test import TestCase
from django.test import SimpleTestCase
from django.urls import reverse
from pathlib import Path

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
)




def _all_template():
    root = NAV_DIR / 'templates' / 'nav'
    main = (root / 'nav_sites.html').read_text(encoding='utf-8')
    partials = sorted((root / 'partials').glob('*.html')) if (root / 'partials').is_dir() else []
    return main + '\n' + '\n'.join(p.read_text(encoding='utf-8') for p in partials)


GEOM_TPL = _all_template()


GEOM_CSS = (NAV_DIR / 'static' / 'css' / 'nav-sites.css').read_text(encoding='utf-8')


def _js(rel):
    return (NAV_DIR / 'static' / 'js' / rel).read_text(encoding='utf-8')


GUEST_MANAGE = _js('nav-guest-manage.js')


GUEST_CARE = _js('nav-guest-care.js')


GUEST_AI = _js('nav-guest-ai.js')


FOOTPRINT_JS = _js('footprint.js')


def _owner_dialog_classes(modal_id):
    """从模板里取某主人 modal 根节点之后第一个 dialog/offcanvas 的 class 串。"""
    m = re.search(r'<div class="modal fade" id="' + re.escape(modal_id) + r'"', GEOM_TPL)
    if not m:
        return None
    chunk = GEOM_TPL[m.start():m.start() + 1200]
    d = re.search(r'class="(modal-dialog[^"]*)"', chunk)
    return d.group(1) if d else None


def _owner_root_classes(modal_id):
    m = re.search(r'<div class="([^"]*)" id="' + re.escape(modal_id) + r'"', GEOM_TPL)
    return m.group(1) if m else None


def _guest_dialog_classes(js, modal_id):
    """从访客 JS 里取某动态弹层根节点之后第一个 dialog/offcanvas 的 class 串。"""
    m = re.search(r"id = '" + re.escape(modal_id) + r"'", js)
    if not m:
        return None
    chunk = js[max(0, m.start() - 300):m.start() + 1600]
    d = re.search(r"class=\"(modal-dialog[^\"]*)\"", chunk)
    if d:
        return d.group(1)
    d = re.search(r"className = '([^']*)'", chunk)
    return d.group(1) if d else None


def _tokens(cls):
    return set(cls.split()) if cls else set()


class ModalSkeletonParityTests(SimpleTestCase):
    """六对同用途浮层:访客 dialog/抽屉 class 与主人对齐。"""

    def test_pair_add_site_vs_guest_edit(self):
        owner = _tokens(_owner_dialog_classes('addSiteModal'))
        guest = _tokens(_guest_dialog_classes(GUEST_MANAGE, 'navGuestEditModal'))
        self.assertEqual(owner, {'modal-dialog', 'modal-lg'})
        self.assertEqual(guest, {'modal-dialog', 'modal-lg'})
        # 主人非居中、非 scrollable;访客不得自行加回 centered/scrollable
        self.assertNotIn('modal-dialog-centered', guest)
        self.assertNotIn('modal-dialog-scrollable', guest)

    def test_pair_tool_edit_vs_guest_tool_edit(self):
        owner = _tokens(_owner_dialog_classes('toolEditModal'))
        guest = _tokens(_guest_dialog_classes(GUEST_MANAGE, 'navGuestToolEditModal'))
        self.assertEqual(owner, {'modal-dialog'})
        self.assertEqual(guest, {'modal-dialog'})
        self.assertNotIn('modal-dialog-centered', guest)

    def test_pair_basket_drawer_vs_guest_basket(self):
        owner_root = _tokens(_owner_root_classes('navBasketDrawer'))
        m = re.search(r"id = 'navGuestBasketModal'", GUEST_MANAGE)
        chunk = GUEST_MANAGE[max(0, m.start() - 300):m.start() + 600]
        g = re.search(r"className = '([^']*)'", chunk)
        guest_root = _tokens(g.group(1))
        self.assertIn('offcanvas', owner_root)
        self.assertIn('offcanvas-end', owner_root)
        self.assertIn('nav-drawer', owner_root)
        self.assertEqual(guest_root, owner_root)

    def test_guest_care_lives_in_basket_not_its_own_drawer(self):
        """2026-11-27:访客「保养 / URL 卫生」不再自开抽屉,改挂进体检篮第 2、3 个页签,
        与主人 navBasketDrawer 的「死链篮 / 保养 / URL 卫生」三页签同构。"""
        self.assertNotIn("id = 'navGuestCareModal'", GUEST_CARE)
        self.assertIn('window.navGuestCare = { mount: mount, openLink: openLinkModal }', GUEST_CARE)
        for text in ('死链篮', '保养', 'URL 卫生'):
            self.assertIn(text, GUEST_MANAGE)
        for tab in ('ngbTabBasket', 'ngbTabCare', 'ngbTabHygiene'):
            self.assertIn(tab, GUEST_MANAGE)

    def test_pair_pet_ai_vs_guest_ai_panel(self):
        """AI 接口配置:访客侧 #navGuestAiPanel 与主人 #petAiModal 同一套 modal 外壳与同一组分区。
        (2026-11-27:访客面板原来是一整块「接口+对话+开关+日志」大杂烩,已收成主人同序列:
         接口状态 → 地址/Key 两列 → 模型 + ▾ → 检测/测试 → 高级 → 保存 → 调用日志)"""
        owner = _tokens(_owner_dialog_classes('petAiModal'))
        self.assertEqual(owner, {'modal-dialog'})
        self.assertIn("panel.className = 'modal fade'", GUEST_AI)
        for cls in ('modal-dialog', 'modal-content', 'modal-header', 'modal-body'):
            self.assertIn(cls, GUEST_AI)
        for token in ('nav-ai-config-row', 'nav-ai-field-base', 'nav-ai-field-key', 'nav-ai-adv'):
            self.assertIn(token, GUEST_AI)
        # 接口/Key/模型三件套 id 与主人同位置
        for gid in ('gaiBase', 'gaiKey', 'gaiModel', 'gaiModelMenu', 'gaiSaveBtn', 'gaiLogBox'):
            self.assertIn(gid, GUEST_AI)

    def test_pair_ai_modal_vs_guest_ai(self):
        owner = _tokens(_owner_dialog_classes('navAiModal'))
        guest = _tokens(_guest_dialog_classes(GUEST_AI, 'navGuestAiModal'))
        self.assertEqual(owner, {'modal-dialog', 'modal-lg', 'nav-ai-dialog'})
        self.assertEqual(guest, owner)
        # 主人 AI 内容区/内层骨架类,访客同一套
        self.assertIn('nav-ai-content', GUEST_AI)
        self.assertIn('nav-ai-body', GUEST_AI)

    def test_pair_foot_panel_vs_guest_stats(self):
        # 主人足迹面板(footprint.js 动态创建)与访客统计面板都复用
        # .nav-foot / .nav-foot__box 同一容器骨架
        self.assertIn('nav-foot', FOOTPRINT_JS)
        self.assertIn('nav-foot__box', FOOTPRINT_JS)
        self.assertIn("className = 'nav-foot'", GUEST_MANAGE)
        self.assertIn('nav-foot__box', GUEST_MANAGE)
        # 缺陷回归:openStats 必须真正把面板显示出来(旧版只挂 DOM 不 show)
        open_stats = GUEST_MANAGE[GUEST_MANAGE.index('function openStats'):]
        self.assertIn("classList.add('show')", open_stats)


class SharedGeometryTokensTests(SimpleTestCase):
    """共享 GEOM_CSS 变量与类存在,且访客端不允许单写几何补丁。"""

    def test_shared_variables_defined(self):
        for var in ('--nav-modal-w-sm', '--nav-modal-w-md', '--nav-modal-w-lg',
                    '--nav-modal-w-xl', '--nav-modal-max-h', '--nav-modal-pad',
                    '--nav-modal-radius', '--nav-drawer-w'):
            self.assertIn(var, GEOM_CSS, '缺少共享变量 ' + var)

    def test_shared_drawer_class_consumed(self):
        self.assertIn('.offcanvas-end.nav-drawer', GEOM_CSS)
        self.assertIn('nav-drawer', GEOM_TPL)
        self.assertIn('nav-drawer', GUEST_MANAGE)

    def test_no_guest_side_geometry_patch(self):
        # 不允许按端选择器单写 modal/offcanvas 宽度/高度/圆角补丁
        self.assertNotRegex(GEOM_CSS, r'html\.nav-guest-mode\s+\.modal[^{]*\{[^}]*width')
        self.assertNotRegex(GEOM_CSS, r'html\.nav-guest-mode\s+\.offcanvas[^{]*\{[^}]*width')

    def test_no_undefined_modal_xl_in_guest_js(self):
        for js in (GUEST_MANAGE, GUEST_CARE, GUEST_AI, _js('nav-guest-batch.js')):
            self.assertNotIn('modal-xl', js)

    def test_owner_drawer_width_not_inline(self):
        # 抽屉宽度走共享变量/类,不再保留行内 style 宽度
        m = re.search(r'<div class="offcanvas offcanvas-end nav-drawer" id="navBasketDrawer"[^>]*>', GEOM_TPL)
        self.assertIsNotNone(m)
        self.assertNotIn('style=', m.group(0))




CSS_RAW = static_text('css/nav-sites.css')


OFFCANVAS_CSS = static_text('css/tailwind.gen.css')


def _rules(css):
    """把顶层 BACKTOP_CSS 拆成 ``(selector, body)`` 列表;@media/@supports 内层规则随父块保留。"""
    rules = []
    i, n = 0, len(css)
    while i < n:
        brace = css.find('{', i)
        if brace == -1:
            break
        sel = css[i:brace].strip()
        depth, j = 1, brace + 1
        while j < n and depth:
            if css[j] == '{':
                depth += 1
            elif css[j] == '}':
                depth -= 1
            j += 1
        rules.append((sel, css[brace + 1:j - 1]))
        i = j
    return rules


BACKTOP_CSS = strip_comments(CSS_RAW)


RULES = _rules(BACKTOP_CSS)


def _rule_for(target_id):
    """取选择器列表里命中 ``target_id``(id 边界匹配)的第一条规则。"""
    token = re.compile(r'#' + re.escape(target_id) + r'(?![\w-])')
    for sel, body in RULES:
        for part in sel.split(','):
            if token.search(part):
                return sel, body
    return None, None


def _z_index(body):
    if not body:
        return None
    m = re.search(r'z-index\s*:\s*(-?\d+)', body)
    return int(m.group(1)) if m else None


def _prop(body, prop):
    if not body:
        return None
    m = re.search(re.escape(prop) + r'\s*:\s*([^;]+)', body)
    return m.group(1).strip() if m else None


def _drawer_z_index():
    m = re.search(r'\.offcanvas\s*\{[^}]*z-index\s*:\s*(\d+)', OFFCANVAS_CSS)
    if m:
        return int(m.group(1))
    return 1045


BACKTOP_SEL, BACKTOP_BODY = _rule_for('navBackTop')


PET_SEL, PET_BODY = _rule_for('navPet')


BULK_SEL, BULK_BODY = _rule_for('navMsBar')


BACKTOP_Z = _z_index(BACKTOP_BODY)


PET_Z = _z_index(PET_BODY)


BULK_Z = _z_index(BULK_BODY)


DRAWER_Z = _drawer_z_index()


class BackTopZOrderTests(SimpleTestCase):
    """回顶 / 桌宠 / 多选条 / 抽屉 四者层级关系。"""

    def test_rules_present(self):
        """四条目标规则都能在 BACKTOP_CSS 里解析到,防止选择器改名后断言空转。"""
        self.assertIsNotNone(BACKTOP_SEL, '未解析到 #navBackTop 规则')
        self.assertIsNotNone(PET_SEL, '未解析到 #navPet 规则')
        self.assertIsNotNone(BULK_SEL, '未解析到多选条(#navMsBar)规则')
        self.assertIsNotNone(BACKTOP_Z, '#navBackTop 缺少 z-index')
        self.assertIsNotNone(PET_Z, '#navPet 缺少 z-index')
        self.assertIsNotNone(BULK_Z, '多选条缺少 z-index')

    def test_backtop_above_pet(self):
        """回顶必须高于桌宠:128px 视频覆盖 42px 按钮,层级压过时点不到。"""
        self.assertGreater(BACKTOP_Z, PET_Z,
                            '回顶 z-index(%s)未高于桌宠 %s' % (BACKTOP_Z, PET_Z))

    def test_backtop_below_bulkbar(self):
        """回顶不得压过多选工具条;多选条激活态压住回顶属正确行为。"""
        self.assertLess(BACKTOP_Z, BULK_Z,
                        '回顶 z-index(%s)不应高于多选条 %s' % (BACKTOP_Z, BULK_Z))

    def test_backtop_below_drawer(self):
        """回顶不得压过设置抽屉;抽屉展开态压住回顶属正确行为。"""
        self.assertLess(BACKTOP_Z, DRAWER_Z,
                        '回顶 z-index(%s)不应高于设置抽屉 %s' % (BACKTOP_Z, DRAWER_Z))

    def test_backtop_in_fix_band(self):
        """回顶落在桌宠(1035)与抽屉(1045)之间的修复带,不得越界到多选条一侧。"""
        self.assertGreaterEqual(BACKTOP_Z, 1036)
        self.assertLessEqual(BACKTOP_Z, 1044)

    def test_ladder_values_recorded(self):
        """层级对照值可追溯:桌宠 1035 < 回顶 < 抽屉 1045 < 多选条 1055。"""
        self.assertEqual(PET_Z, 1035)
        self.assertEqual(BULK_Z, 1055)
        self.assertEqual(DRAWER_Z, 1045)


class BackTopGeometryTests(SimpleTestCase):
    """防顺手把回顶钮缩小 / 挪位;可点面积仍是 42×42、右下 20px。"""

    def test_geometry_unchanged(self):
        self.assertEqual(_prop(BACKTOP_BODY, 'right'), '20px')
        self.assertEqual(_prop(BACKTOP_BODY, 'bottom'), '20px')
        self.assertEqual(_prop(BACKTOP_BODY, 'width'), '42px')
        self.assertEqual(_prop(BACKTOP_BODY, 'height'), '42px')

    def test_safe_area_override_keeps_24px_baseline(self):
        """安全区覆盖段只加 env() 偏移,基准边距仍是 20px。"""
        safe = [body for sel, body in RULES
                if '#navBackTop' in sel and 'safe-area-inset' in body]
        self.assertEqual(len(safe), 1, '应仅有一处安全区覆盖段')
        self.assertIn('calc(20px + env(safe-area-inset-right', safe[0])
        self.assertIn('calc(20px + env(safe-area-inset-bottom', safe[0])

    def test_show_toggle_class_still_only_show(self):
        """显隐开关仍只认 .show,未另起一套显隐类。"""
        show_sel = [sel for sel, body in RULES
                    if '#navBackTop' in sel and '.show' in sel]
        self.assertTrue(show_sel, '缺少 #navBackTop.show 显隐规则')


class NoForbiddenBypassTests(SimpleTestCase):
    """禁止用隐藏桌宠 / 关桌宠指针事件 / 关回顶指针事件绕过命中缺陷。"""

    def test_pet_video_keeps_pointer_events(self):
        pet_video = [body for sel, body in RULES
                     if 'nav-pet-video' in sel]
        for body in pet_video:
            self.assertNotRegex(body, r'pointer-events\s*:\s*none',
                                '桌宠视频被关掉 pointer-events,会削弱桌宠交互')

    def test_backtop_pointer_events_not_disabled(self):
        self.assertNotRegex(BACKTOP_BODY, r'pointer-events\s*:\s*none')

    def test_pet_not_hidden_in_css(self):
        for prop in ('display', 'visibility'):
            val = _prop(PET_BODY, prop)
            self.assertNotIn(val, ('none', 'hidden'))


def _rule_blocks(css):
    """按 } 切出规则块,返回选择器串 + 声明体 成对列表(剥离注释)。"""
    blocks = []
    css = re.sub(r'/\*.*?\*/', '', css, flags=re.S)
    for chunk in css.split('}'):
        if '{' not in chunk:
            continue
        sel, body = chunk.split('{', 1)
        blocks.append((sel.strip(), body.strip()))
    return blocks


class LegacyLayoutCleanupTests(TestCase):
    """#9:六档布局规则齐备(2026-11-23 从三档恢复成六档)。"""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.css = static_text('css/nav-sites.css')

    def test_six_layout_rules_present_in_css(self):
        """mag / min / cols 三档选择器与从属变量必须留在 CSS 里。"""
        for token in ('lyr-mag', 'lyr-min', 'lyr-cols', 'cols-even',
                      'data-cards-cols', '--cols-count', 'cols-count'):
            self.assertIn(token, self.css, '六档布局规则缺失: ' + token)

    def test_survivor_layout_rules_kept(self):
        """保留档 card / icon / list 的规则仍在,默认卡片 280px 栅格未被误删。"""
        self.assertIn('.nav-hub.lyr-icon .site-card', self.css)
        self.assertIn('.nav-hub.lyr-list .site-card', self.css)
        self.assertIn('minmax(280px, 1fr)', self.css)
        # 默认卡片栅格的 :not() 守卫必须排除六个布局里的另外五档
        self.assertIn(':not(.lyr-icon):not(.lyr-list)', self.css)

    def test_js_layout_whitelist_is_six(self):
        """JS 白名单六值齐全,旧值归并表已清空(不再静默降级)。"""
        js = static_text('js/nav-sites.js')
        self.assertIn('NAV_LAYOUT_SURVIVORS', js)
        for value in ("'card'", "'icon'", "'list'", "'mag'", "'min'", "'cols'"):
            self.assertIn(value, js)
        self.assertIn('const NAV_LAYOUT_LEGACY = {};', js)

    def test_template_layout_buttons_has_six(self):
        """模板排列按钮输出六个 data-layout,一个不少。"""
        html = cached_owner_page_html()
        for layout in ('card', 'icon', 'list', 'mag', 'min', 'cols'):
            self.assertIn('data-layout="' + layout + '"', html)


class GuestSmallButtonsTests(TestCase):
    """2026-11-25:访客卡面 ✎/× 与主人共用同一套露出规则(两端统一,不再单写访客样式/JS)。"""

    def test_no_guest_scoped_hide_rule(self):
        """访客端不得再有任何只针对 nav-guest-mode 的卡片按钮隐藏块。"""
        css = static_text('css/nav-sites.css')
        for sel, body in _rule_blocks(css):
            if 'nav-guest-mode' in sel and ('.site-edit' in sel or '.site-del' in sel):
                self.fail('访客端不应再单独隐藏卡面按钮: ' + sel)

    def test_shared_reveal_rules_still_cover_cards(self):
        """共用的 hover / 常显 / 总开关三套规则仍在,两端都靠它。"""
        css = static_text('css/nav-sites.css')
        self.assertIn('.site-card:hover .site-edit', css)
        self.assertIn('.nav-hub.show-actions .site-card .site-edit', css)
        self.assertIn('.nav-hub.hide-actions .site-card-box .site-edit', css)

    def test_guest_page_has_no_dedicated_switch(self):
        """访客页不再渲染 #setGuestCardBtns;两端设置项完全一致(显示按钮 + 常显)。"""
        guest = self.client.get(reverse('nav_guest')).content.decode('utf-8')
        self.assertNotIn('setGuestCardBtns', guest)
        self.assertIn('id="setCardActions"', guest)
        self.assertIn('id="setShowActions"', guest)

    def test_guest_mode_root_class_marked_in_template(self):
        """访客页模板内联脚本给 <html> 挂 nav-guest-mode 根类(其他访客样式仍靠它)。"""
        html = self.client.get(reverse('nav_guest')).content.decode('utf-8')
        self.assertIn("classList.add('nav-guest-mode')", html)


class UnifiedBulkbarTests(SimpleTestCase):
    """#11:两端工具条同一套 fixed 吸底几何,退出靠右,禁用 / 0 项 / 多选簇让位在位。"""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.css = static_text('css/nav-sites.css')
        cls.blocks = _rule_blocks(cls.css)

    def test_bars_share_fixed_bottom_geometry(self):
        """主人条 / 访客快照条 / 访客本机书签条 / 新契约条共用 fixed 吸底规则组。"""
        geo_blocks = [
            (sel, body) for sel, body in self.blocks
            if ('#navMsBar' in sel or '#ngSnapBulkBar' in sel or '#navBulkBar' in sel
                or '.ng-bulkbar' in sel) and 'position: fixed' in body
        ]
        self.assertTrue(geo_blocks, '未找到工具条 fixed 吸底规则组')
        for sel, body in geo_blocks:
            self.assertIn('bottom:', body)
            self.assertIn('left: 50%', body)
            self.assertIn('translateX(-50%)', body)
            self.assertIn('max-width: min(94vw, 760px)', body)
        sel_all = ' '.join(sel for sel, _ in geo_blocks)
        for hook in ('#navMsBar', '#ngSnapBulkBar', '#navBulkBar', '.ng-bulkbar'):
            self.assertIn(hook, sel_all)

    def test_guest_bar_no_longer_sticky(self):
        """访客工具条不再保留 sticky 吸顶规则(其余 toc / 表格 / Tab 的 sticky 不在本条目范围)。"""
        sticky_bars = [
            sel for sel, body in self.blocks
            if '.ng-bulkbar' in sel and 'position: sticky' in body
        ]
        self.assertEqual(sticky_bars, [], '访客条仍为 sticky: ' + '; '.join(sticky_bars))

    def test_exit_button_rightmost(self):
        """退出 / 取消钮 margin-left:auto 靠右,覆盖既有钩子与新契约 #navBulkExit。"""
        exit_blocks = [
            (sel, body) for sel, body in self.blocks
            if 'margin-left: auto' in body and (
                '[data-ngs-exit]' in sel or '#navMsCancel' in sel
                or '#navBulkExit' in sel or '[data-bulk-exit]' in sel)
        ]
        self.assertTrue(exit_blocks, '未找到退出钮靠右规则')
        sel_all = ' '.join(sel for sel, _ in exit_blocks)
        self.assertIn('#navBulkExit', sel_all)
        self.assertIn('[data-ngs-exit]', sel_all)
        self.assertIn('#navMsCancel', sel_all)

    def test_disabled_state_shared_across_bars(self):
        """0 项 / 不可用按钮禁用态覆盖两端工具条与新契约条。"""
        dis_blocks = [
            body for sel, body in self.blocks
            if ':disabled' in sel and 'opacity: .5' in body
        ]
        self.assertTrue(dis_blocks, '未找到禁用态规则')
        sel_all = ' '.join(sel for sel, _ in self.blocks if ':disabled' in sel)
        self.assertIn('#navMsBar', sel_all)
        self.assertIn('#ngSnapBulkBar', sel_all)
        self.assertIn('#navBulkBar', sel_all)

    def test_bulk_mode_hides_card_action_cluster(self):
        """多选态隐藏卡片操作簇(星标/编辑/删除)规则保留,两端同一处理。"""
        cluster = [
            (sel, body) for sel, body in self.blocks
            if 'body.bulk-mode' in sel and '.site-edit' in sel and '.site-del' in sel
        ]
        self.assertTrue(cluster, '多选态操作簇让位规则缺失')
        for _, body in cluster:
            self.assertIn('display: none !important', body)


class CollapseVisibilityConflictTests(SimpleTestCase):
    """「高级选项」折叠区靠 Bootstrap 的 .collapse + .show 展开。

    tailwind.gen.css 里有个同名工具类 .collapse{visibility:collapse},对非表格元素
    等于 hidden,且无条件命中 —— 展开后高度 120px 但一片空白。nav-sites.css 必须
    显式把 visibility 拨回 visible;收起仍由 .collapse:not(.show) 的 display:none 负责。
    """

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.css = static_text('css/nav-sites.css')
        cls.tw = static_text('css/tailwind.gen.css')

    def test_tailwind_still_ships_visibility_collapse(self):
        """回归的前提还在:Tailwind 仍在输出这条 visibility 工具类。"""
        self.assertIn('.collapse{visibility:collapse}', self.tw.replace('\n', '').replace(' ', ''))

    def test_nav_css_overrides_collapse_visibility(self):
        """nav-sites.css 必须留一条把 .collapse 拨回 visible 的规则。"""
        rules = dict(_rule_blocks(self.css))
        self.assertIn('.collapse', rules)
        self.assertIn('visibility: visible', rules['.collapse'])

    def test_collapse_not_show_hides(self):
        """兼容层没生成 Bootstrap 的收起规则,必须自己补 .collapse:not(.show){display:none};
        否则折叠区默认摊开、点开也收不回去(「高级选项」实测 h=120 display=block)。"""
        rules = dict(_rule_blocks(self.css))
        self.assertIn('.collapse:not(.show)', rules)
        self.assertIn('display: none', rules['.collapse:not(.show)'])




TEMPLATE_FILES = [NAV_DIR / 'templates' / 'nav' / 'nav_sites.html',
                  NAV_DIR / 'templates' / 'nav' / 'base.html']


JS_FILES = [NAV_DIR / 'static' / 'bootstrap-shim.js'] + sorted((NAV_DIR / 'static' / 'js').glob('*.js'))


NATIVE_DIALOG = re.compile(
    r'(?:(?<![.\w])(?:alert|confirm|prompt)\b|\b(?:window|self|top|parent|globalThis)\s*\.\s*(?:alert|confirm|prompt)\b)\s*\(')


LINE_COMMENT = re.compile(r'(?<!:)//[^\n]*')


HTML_COMMENT = re.compile(r'<!--.*?-->')


def _code_lines(text):
    """[(行号, 摘掉注释后的该行)],给扫描器用——注释不参与判定。"""
    out = []
    for lineno, line in enumerate(text.splitlines(), 1):
        body = HTML_COMMENT.sub('', LINE_COMMENT.sub('', line)).strip()
        if body:
            out.append((lineno, body))
    return out


def _page():
    """nav_sites.html 源文件(不是渲染产物):这道闸查的是"代码里有没有写原生弹窗",
    渲染产物里会混进站点名/简介等用户数据,拿它做正则容易假阳/假阴。"""
    # 2026-11-07 样式外置:检查目标 = 模板源码 + 它引用的 CSS(别让 assertIn 漏掉样式)
    return (read_text(NAV_DIR / 'templates' / 'nav' / 'nav_sites.html')
            + read_text(NAV_DIR / 'static' / 'css' / 'nav-sites.css')
            + read_text(NAV_DIR / 'static' / 'js' / 'nav-sites.js'))


class NavNoNativeDialogsTests(SimpleTestCase):
    def test_no_native_dialog_calls_left(self):
        """全站扫描:模板 + 垫片 + 每一个拆分出去的 js 文件(注释不参与判定)。"""
        offenders = []
        for path in TEMPLATE_FILES + JS_FILES:
            for lineno, body in _code_lines(read_text(path)):
                if NATIVE_DIALOG.search(body):
                    offenders.append('%s:%d %s' % (path.name, lineno, body[:80]))
        self.assertEqual([], offenders, 'nav 里又出现原生弹窗调用:\n' + '\n'.join(offenders))

    def test_detector_itself_works(self):
        """探测器自测:防止以后有人把上面那条正则改钝,让第 1 条测试空转永远绿。"""
        for should_hit in ("alert('x')", "if (!confirm('a')) return;", "window.alert('x')",
                           "window.confirm('a')", "var s = prompt('怎么改?')",
                           "window.prompt('x')"):
            self.assertTrue(NATIVE_DIALOG.search(should_hit), '漏抓原生弹窗:' + should_hit)
        for should_miss in ("$('.alert').alert('close')", "navConfirm({title: 'x'})",
                            "navPrompt({title: 'x'})", "showToast('a')",
                            "className='alert alert-danger'",
                            "// 原生 alert 已全站下线"):
            self.assertFalse(NATIVE_DIALOG.search(should_miss), '误伤:' + should_miss)
        # 注释整行不参与判定:以后谁在注释里写"替代 confirm()"不该把闸跑红
        self.assertEqual([], [x for x in _code_lines('// 替代 confirm() 的写法')
                              if NATIVE_DIALOG.search(x[1])])

    def test_scan_actually_covers_the_split_modules(self):
        """防"文件改名导致扫描空转":被拆出去的 js 必须真在扫描清单里。"""
        names = {p.name for p in JS_FILES}
        for expected in ('find-ai.js', 'theme.js', 'batch.js', 'pet.js', 'bootstrap-shim.js'):
            self.assertIn(expected, names)
        self.assertGreaterEqual(len(JS_FILES), 8)

    def test_nav_confirm_layer_defined_and_public(self):
        """页内确认层:自制 fixed 遮罩(z-index 2300,压过弹窗叠层、toast 2050 与 tooltip 2200)、默认焦点在「取消」、
        Esc 与点遮罩都算取消、文案走 textContent、减少动效下不做动画。"""
        page = _page()
        for marker in ('function navConfirm(',
                       "window.navConfirm = navConfirm;",          # 拆分模块经 window 取用
                       "card.setAttribute('role', 'alertdialog')",
                       'title.textContent = opts.title',
                       'p.textContent = String(opts.body)',
                       'cancel.textContent = opts.cancelLabel',
                       'cancel.focus();',                          # 回车不许顺手确认破坏性动作
                       "if (event.key !== 'Escape') return;",
                       'if (event.target === back) finish(false)',  # 点遮罩 = 取消
                       'previous.focus();',                         # 关闭后焦点还给触发它的按钮
                       'nav-confirm-back',
                       'z-index: 2300',
                       'prefers-reduced-motion'):
            self.assertIn(marker, page, 'navConfirm 层少了这一块:' + marker)
        self.assertNotIn('innerHTML', slice_between(page, 'function navConfirm(', 'window.navConfirm = navConfirm;'))

    def test_site_delete_does_not_ask_but_offers_undo(self):
        """单条删站点:不问,直接删;撤销必须真接上 nav_restore(不是只剩一句提示)。"""
        page = _page()
        block = slice_between(page, "on('click', '.site-del'", "on('click', '.tool-edit'")
        self.assertNotIn('navConfirm(', block, '能撤销的动作不该再问用户')
        # 2026-12-13:文案走 i18n helper T(key, vars, 中文兜底) 包装，撤销链路本身不变
        for marker in ("T('tidy.undo', null, '撤销')", 'ms: 8000',
                       'NAV_SITE_URLS.restore', 'data: JSON.stringify({site: row})'):
            self.assertIn(marker, block, '删站点的撤销链路断了:' + marker)

    def test_tool_delete_asks_through_the_in_page_layer(self):
        """工具删除没有恢复通道(文件一起从库里移除),这道确认必须留着——但走页内层。"""
        page = _page()
        block = slice_between(page, "on('click', '.tool-del'", '// 链接测活数据(2026-12-11)')
        self.assertIn('navConfirm({', block)
        self.assertIn('danger: true', block)
        self.assertIn('不能恢复', block)
        # 确认之后的请求与刷新时机一个字都不许改
        self.assertIn("NAV_SITE_URLS.toolDelete", block)
        self.assertIn('data: JSON.stringify({id: $btn.data(\'id\')})', block)

    def test_batch_delete_asks_nobody_and_keeps_its_undo(self):
        """批量删除同样是可撤销动作:不问,直接跑;撤销逐条 POST /api/nav/restore/ 整行建回。
        (页面刷新时机维持原样,本轮没动。CSRF 头经 window 现取——缺头会 403,撤销就成空话。)"""
        js = read_text(NAV_DIR / 'static' / 'js' / 'batch.js')
        click = slice_between(js, "querySelector('#navMsGoDel')", "querySelector('#navMsCancel')")
        self.assertIn("runBatch({action: 'delete'", click)
        undo = slice_between(js, "label: T('tip.undo-all', null, '全部撤销')", '// 多选模式下点卡片')
        for marker in ("'/restore/'", 'JSON.stringify({site: row})', 'typeof window.navCsrf'):
            self.assertIn(marker, undo, '批量删除的撤销链路断了:' + marker)

    def test_split_modules_reach_the_toast_through_window_with_a_guard(self):
        """拆分模块的边界铁律:主闭包里的 showToast 是加载期快照,判存必须走 window,
        裸引用闭包局部名会恒 false 静默失效(本项目反复踩过)。"""
        for name in ('find-ai.js', 'theme.js'):
            js = read_text(NAV_DIR / 'static' / 'js' / name)
            self.assertIn('if (window.navToast)', js, name + ' 的提示没有走带守卫的 window.navToast')
            self.assertIn("console.warn", js, name + ' 缺兜底落点')


class NavNoNativeDialogsTextTests(SimpleTestCase):
    """提示文案一个字都不许因为换通道而被改写空话。"""

    def test_replaced_messages_kept_their_actionable_wording(self):
        ai = read_text(NAV_DIR / 'static' / 'js' / 'find-ai.js')
        for msg in ('请先粘贴 AI 的回复', '未勾选任何候选', '导入请求失败'):
            self.assertIn(msg, ai)
        theme = read_text(NAV_DIR / 'static' / 'js' / 'theme.js')
        for msg in ('图片请小于 3MB(只存本机浏览器)', '图片太大,本机存不下,请换小图'):
            self.assertIn(msg, theme)


# 2026-11-23:六档布局回迁后,模板 data-layout 白名单同步恢复六值。
ALLOWED_LAYOUTS = ['card', 'icon', 'list', 'mag', 'min', 'cols']
# 2026-12-13:白卡从「目录宽度」搬进「列表样式」,样式档从 6 变 7。
ALLOWED_TOC_STYLES = ['default', 'seeseed', 'timeline', 'pill', 'soft', 'ribbon', 'card']
# 目录 sticky / 卡片悬停 C-07/C-08 常量。
TOC_STICKY_VAR = '--nav-toc-sticky-top'
_TOC_CONTAINER_RE = re.compile(r'\.nav-toc(?![-\w])|#navToc(?![-\w])')
_TOC_SCROLL_RE = re.compile(r'\.nav-toc(?![-\w])[^{}]*\.toc-scroll\b')
_ROOT_SEL_RE = re.compile(r'^(html\s*:root|:root\s+html|:root|html)$')
_ACTION_STATE_RE = re.compile(
    r':hover|:focus-within|:active|\.show-actions|\.hide-actions|bulk-mode')


def _toc_sticky_candidate(rules):
    """找目录容器 sticky 规则块:同块内含 sticky + top 消费变量 + max-height。

    返回 ``(candidate, scroll_rules)``。
    """
    scroll_rules = [(sel, body) for sel, body in rules if _TOC_SCROLL_RE.search(sel)]
    candidate = None
    for sel, body in rules:
        if not _TOC_CONTAINER_RE.search(sel):
            continue
        has_sticky = ('position: sticky' in body or 'position:sticky' in body)
        consumes_var = re.search(
            r'top\s*:\s*var\(\s*%s\b' % re.escape(TOC_STICKY_VAR), body)
        has_maxh = re.search(r'max-height\s*:\s*calc\(\s*100d?vh\s*-', body)
        if has_sticky and consumes_var and has_maxh:
            candidate = (sel, body)
            break
    return candidate, scroll_rules


def _root_var_value(rules, var_name):
    """取 :root/html 层对某变量的定义值;未定义返回 None。"""
    for sel, body in rules:
        if not _ROOT_SEL_RE.match(sel.strip()):
            continue
        m = re.search(r'%s\s*:\s*([^;]+)' % re.escape(var_name), body)
        if m:
            return m.group(1).strip()
    return None


class P0LayoutTocRegressionTests(TestCase):
    """防回归:布局六档 / 目录六档白名单不许被 preset 改造放宽或回退。"""

    def setUp(self):
        self.html = cached_owner_page_html()
        self.html = strip_html_comments(self.html)
        self.sites_js = strip_js_comments(static_text('js/nav-sites.js'))
        self.css = strip_css_comments(static_text('css/nav-sites.css'))

    def test_layout_whitelist_still_six(self):
        """2026-11-23 六档布局:模板 data-layout 取值 ⊆ 六值,六档按钮齐全。"""
        values = set(re.findall(r'data-layout="([^"]+)"', self.html))
        self.assertTrue(values.issubset(set(ALLOWED_LAYOUTS)),
                        'data-layout 越值: %s' % sorted(values - set(ALLOWED_LAYOUTS)))
        for v in ALLOWED_LAYOUTS:
            self.assertIn('data-layout="%s"' % v, self.html)

    def test_toc_style_whitelist_still_seven(self):
        """契约防回归:data-toc-style 七档(default/极简/时间轴/胶囊/柔光/缎带/白卡),
        不得出现新值或旧 'cards' 回潮;白卡是表面样式,宽度档只剩自适应/窄栏。"""
        values = set(re.findall(r'data-toc-style="([^"]+)"', self.html + self.css))
        self.assertEqual(values, set(ALLOWED_TOC_STYLES),
                         '目录样式取值=%s' % sorted(values))
        self.assertNotIn('data-toc-style="cards"', self.html)


class P0WiringCssTests(TestCase):
    """模板 / CSS 接线契约:未接线时 skipTest,集成落盘后自动转为实跑。"""

    def setUp(self):
        self.html = cached_owner_page_html()
        self.css = static_text('css/nav-sites.css')

    def test_preset_script_loaded_in_head_before_body(self):
        """契约 §7.4:nav-presets.js 在 head 内,migrate() 调用早于 body 脚本。"""
        if 'nav-presets.js' not in self.html:
            self.skipTest('等集成后自动生效:模板 head 尚未接线 nav-presets.js')
        preset_ref = self.html.find('nav-presets.js')
        head_close = self.html.find('</head>')
        body_open = self.html.find('<body')
        self.assertGreater(preset_ref, 0)
        self.assertLess(preset_ref, head_close)
        self.assertIn('NavPresets.migrate()', self.html[:head_close])
        self.assertLess(head_close, body_open)

    def test_preset_groups_share_one_sync_writer(self):
        """契约 §7.5:#navPresetGroup 与 #navPresetQuickGroup 同由一个函数写选中态。"""
        if 'id="navPresetGroup"' not in self.html or \
                'id="navPresetQuickGroup"' not in self.html:
            self.skipTest('等集成后自动生效:两组 preset 按钮容器尚未接入模板')
        sites_js = static_text('js/nav-sites.js')
        preset_js = static_text('js/nav-presets.js')
        js = sites_js + '\n' + preset_js
        writers = []
        for m in re.finditer(r'function\s+(\w+)\s*\([^)]*\)\s*\{', js):
            depth, i = 1, m.end()
            while i < len(js) and depth:
                if js[i] == '{':
                    depth += 1
                elif js[i] == '}':
                    depth -= 1
                i += 1
            body = js[m.end():i - 1]
            if 'navPresetGroup' in body and 'navPresetQuickGroup' in body:
                writers.append(m.group(1))
        self.assertEqual(len(writers), 1,
                         '同步函数必须唯一,实际: %s' % writers)

    def test_toc_sticky_and_icon_spec(self):
        """契约 §7.6a:目录 sticky 同块消费变量 + 图标 20×20 / 右间距 12px。

        2026-11-21 收紧口径:
        1. 目录容器 sticky 块同块内含 ``position: sticky`` 与
           ``top: var(--nav-toc-sticky-top)``(允许 var 回退;写死 top: 20px 不算);
        2. 同块带 ``max-height: calc(100vh - ...)``,内层 ``.toc-scroll`` 带
           ``overflow: auto|scroll``;
        3. 变量在 ``:root``/``html`` 层有定义且被 sticky 块消费,只定义不消费失败。
        """
        css = strip_css_comments(self.css)
        rules = css_rules(css)
        candidate, scroll_rules = _toc_sticky_candidate(rules)
        root_value = _root_var_value(rules, TOC_STICKY_VAR)
        icon_blocks = [m.group(1) for m in re.finditer(
            r'\.toc-item[^{]*\.toc-(?:icon|fav)[^{]*\{(.*?)\}', css, re.S)]
        icon_rule = any('20px' in b and '12px' in b for b in icon_blocks)
        if TOC_STICKY_VAR not in css and not icon_rule:
            self.skipTest('等集成后自动生效:目录 sticky 变量/规则尚未收口')
        self.assertIsNotNone(root_value,
                             '%s 未在 :root/html 层定义' % TOC_STICKY_VAR)
        self.assertIsNotNone(
            candidate,
            '目录容器 sticky 块须同块含 position:sticky + top: var(%s) + '
            'max-height: calc(100vh - ...),不接受跨块拼凑' % TOC_STICKY_VAR)
        self.assertIn(TOC_STICKY_VAR, candidate[1],
                      '变量仅定义,未被 sticky 规则块消费')
        overflow_ok = any(
            re.search(r'overflow(?:-y|-x)?\s*:\s*(auto|scroll)\b', body)
            for _, body in scroll_rules)
        self.assertTrue(overflow_ok,
                        '目录内层滚动容器(.toc-scroll)未见 overflow: auto/scroll')
        self.assertTrue(icon_blocks, '目录图标规范选择器缺失')
        self.assertTrue(any('20px' in b and '12px' in b for b in icon_blocks),
                        '图标须同一条规则内同时含 20×20 与右间距 12px')

    def test_portal_mobile_is_compact_and_safe(self):
        """门户手机端:两列、卡片不继承 78px 空高、顶栏单行、隐藏常驻操作钮。"""
        css = strip_css_comments(self.css)
        for token in (
            '--portal-label-w: 64px',
            'grid-template-columns: repeat(2, minmax(0, 1fr))',
            '.nav-hub.nav-preset-portal .site-card-box { min-height: 0 !important; }',
            '.nav-bar-ctrl { flex: 1 1 auto;',
            '.nav-hub.nav-preset-portal .site-card-box .site-edit',
        ):
            self.assertIn(token, css, '门户手机端规则缺失: %s' % token)

    def test_portal_hides_redundant_label_without_subcats(self):
        """门户大类无二级分类时,左侧大类名与顶部 Tabs 重复,应收起并让站点区吃满整行。"""
        css = strip_css_comments(self.css)
        for token in (
            '.nav-hub.nav-preset-portal .nav-cat:not(:has(.nav-sub))',
            'grid-template-columns: minmax(0, 1fr)',
            '.nav-hub.nav-preset-portal .nav-cat:not(:has(.nav-sub)) .nav-cat-title',
            'display: none !important',
        ):
            self.assertIn(token, css, '无子分类收起行标签规则缺失: %s' % token)

    def test_card_hover_title_action_contract(self):
        """契约 §7.6b:精细指针内上浮 3px、标题两行、操作钮 hover/focus-within 显现。

        2026-11-21 收紧口径:
        ``opacity: 0`` 必须落在 `.site-edit`/`.site-del` 默认态规则块内,
        不接受别处(目录箭头/返回顶部/确认弹窗等)的 opacity:0 冒充。
        """
        css = strip_css_comments(self.css)
        rules = css_rules(css)
        blocks = []
        for m in re.finditer(r'@media\s*([^{]+)\{', css):
            depth, i = 1, m.end()
            while i < len(css) and depth:
                if css[i] == '{':
                    depth += 1
                elif css[i] == '}':
                    depth -= 1
                i += 1
            blocks.append((m.group(1), css[m.end():i - 1]))
        fine_text = '\n'.join(b for c, b in blocks
                              if 'hover: hover' in c and 'pointer: fine' in c)
        title_blocks = [m.group(1) for m in re.finditer(r'\.site-title\s*\{(.*?)\}', css, re.S)]
        title_clamp = any('-webkit-line-clamp: 2' in b or 'line-clamp: 2' in b for b in title_blocks)
        btn_focus = re.search(
            r'site-(?:star|edit|del)[^{}]*:focus-within'
            r'|:focus-within[^{}]*site-(?:star|edit|del)', css)
        # 默认态操作钮规则块:命中 .site-edit/.site-del 且不带 hover/focus-within/
        # active/常显开关等非默认态修饰。
        edit_del_re = re.compile(r'\.site-(?:edit|del)\b')
        default_blocks = [(sel, body) for sel, body in rules
                          if edit_del_re.search(sel) and not _ACTION_STATE_RE.search(sel)]
        default_hidden = any(
            re.search(r'opacity\s*:\s*0\b', body) for _, body in default_blocks)
        wired = bool(fine_text) or title_clamp or bool(btn_focus)
        if not wired:
            self.skipTest('等集成后自动生效:卡片 hover/标题/操作钮 CSS 尚未收口')
        self.assertIn('translateY(-3px)', fine_text)
        self.assertTrue(title_clamp, '标题须在同一条 .site-title 规则内 clamp(2)')
        self.assertRegex(css, r'site-(?:star|edit|del)')
        self.assertIsNotNone(btn_focus)
        self.assertTrue(
            default_hidden,
            '默认态 .site-edit/.site-del 规则块内未见 opacity: 0'
            '(不接受别处 opacity:0 冒充)')
