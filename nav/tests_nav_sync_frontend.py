"""跨端同步前端契约测试（2026-12-31）。

覆盖 ``nav-sync.js``：主人态拉取/推送星标 · 最近使用 · 偏好合并、1.5s 防抖、
冲突时以服务端 canonical 回写、网络/解析失败静默降级；访客态整块零请求。
另核模板配置岛、首屏版本化脚本接入，以及 stars-filter 写库后的回推钩子。

偏好写入路径接线：theme.js / nav-skins.js / nav-sites.js 的主题/皮肤/布局/显隐等
偏好写盘后经 NavSync 回推；nav-sync.js 集中挂钩 localStorage 白名单键，分散 setter
显式调用兜底。纯静态源码断言 + node 沙箱运行时校验。
"""

import json
import shutil
import subprocess
import tempfile

from django.test import SimpleTestCase

from .tests_nav_common import (
    nav_text,
    static_text,
    strip_js_comments,
    strip_django_comments,
)


class NavSyncScriptContractTests(SimpleTestCase):
    """nav-sync.js 自身的分支、防抖、冲突与降级契约。"""

    def setUp(self):
        self.js = strip_js_comments(static_text('js/nav-sync.js'))

    def test_guest_mode_bails_before_any_request(self):
        # 访客闸门与页面既有判断方式一致（window.NAV_GUEST_MODE）
        self.assertIn('IS_GUEST = !!window.NAV_GUEST_MODE', self.js)
        # 推送上报 / 防抖调度 / 启动拉取三处都在访客态直接返回，不进入 fetch 路径
        self.assertIn('if (IS_GUEST) return Promise.resolve();', self.js)
        self.assertIn('if (IS_GUEST) return;', self.js)
        self.assertIn('function boot()', self.js)

    def test_debounce_and_push_payload(self):
        # 连续变更合并成一次 POST；上报带 base_rev 与三类本机数据
        self.assertIn('DEBOUNCE_MS = 1500', self.js)
        self.assertIn('base_rev', self.js)
        self.assertIn('stars: readStars()', self.js)
        self.assertIn('recent: readRecent()', self.js)
        self.assertIn('prefs: readPrefs()', self.js)

    def test_conflict_falls_back_to_server_canonical(self):
        # base_rev 落后回包 conflict:true 时，以服务端 canonical 合并回本机，不拿旧值盖回去
        self.assertIn('data.conflict', self.js)
        self.assertIn('applyCanonical(data)', self.js)
        self.assertIn('function applyCanonical', self.js)

    def test_storage_keys_and_pref_whitelist(self):
        self.assertIn("STARS_KEY = 'navStars'", self.js)
        self.assertIn("RECENT_KEY = 'navRecent'", self.js)
        self.assertIn('PREF_KEYS', self.js)

    def test_failure_degrades_silently(self):
        # pull / push 都 catch 静默降级：本机数据照常可用，不阻断页面
        self.assertIn('.catch(function ()', self.js)

    def test_public_api_surface(self):
        self.assertIn('window.NavSync = {', self.js)
        for member in ('push', 'flush', 'isGuest', 'state'):
            self.assertIn(member, self.js)


class NavSyncTemplateWiringTests(SimpleTestCase):
    """模板配置岛、脚本接入与既有写库钩子。"""

    def setUp(self):
        self.tpl = strip_django_comments(nav_text('templates/nav/nav_sites.html'))

    def test_script_is_first_screen_and_versioned(self):
        # 首屏普通 <script> 引入，遵守 static_version 静态引用断言规则
        self.assertIn("js/nav-sync.js", self.tpl)
        self.assertIn("?v={{ static_version }}", self.tpl)

    def test_config_isolate_points_to_sync_api(self):
        self.assertIn('id="navSyncUrls"', self.tpl)
        self.assertIn("{% url 'api_nav_sync' %}", self.tpl)

    def test_stars_filter_hooks_push_after_local_write(self):
        stars = strip_js_comments(static_text('js/stars-filter.js'))
        # 星标切换 / 最近使用 / 偏好变更写库后回推一次（防抖由 NavSync 内部合并）
        self.assertIn('window.NavSync.push()', stars)


# theme.js / nav-skins.js / nav-sites.js 写入路径覆盖到的偏好键（与 nav-sync.js PREF_KEYS 对齐）。
_SYNCED_PREF_KEYS = [
    # 明暗 / 主题皮肤 / 主色
    'navColorMode', 'navTheme', 'navCustomSkin', 'navAccent', 'navWallAccentAuto',
    # 语言 / 显隐开关
    'navLang', 'navShowRecent', 'navShowClock', 'navShowToc', 'navShowSearch',
    'navShowWeather', 'navShowTags', 'navShowHealth', 'navShowTools', 'navShowUrl',
    'navShowActions', 'navShowCardActions', 'navShowBuiltinCat', 'navShowEdit',
    'navShowDelete',
    # 排序 / 搜索 / 打开方式
    'navSortMode', 'navSortByUsage', 'navPinyinSearch', 'navOpenMode', 'navUrlMode',
    'navSearchEngine',
    # 布局 / 密度 / 字号 / 宽度
    'navDensity', 'navFontScale', 'navPageWidth', 'navLayout', 'navCardDescLines',
    'navColsEven', 'navColsCount', 'navCardsCols',
    'navIconCols', 'navIconSize', 'navIconGap', 'navIconAlign',
    # 目录形态 / 样式 / 子项
    'navTocMode', 'navTocStyle', 'navTocWidth', 'navTocNums', 'navTocSubs', 'navTocSub3',
    # 特效 / 时钟 / 头部 / 背景装饰
    'navFx', 'navFxStrength', 'navRipple', 'navCompactHeader',
    'navBgSource', 'navBgSkin', 'navBgSkinFollow', 'navWallMask', 'navWallBlur',
    # 折叠 / 手风琴 / 桌宠开关 / 预设
    'navAccordionMode', 'navAutoCollapseCold', 'navPetOn', 'navLayoutPreset',
]


class NavSyncPrefWhitelistTests(SimpleTestCase):
    """PREF_KEYS 白名单覆盖主题/皮肤/布局/显隐等持久 UI 偏好。"""

    def setUp(self):
        self.js = strip_js_comments(static_text('js/nav-sync.js'))

    def test_whitelist_covers_main_theme_layout_keys(self):
        for key in _SYNCED_PREF_KEYS:
            self.assertIn("'%s'" % key, self.js, 'PREF_KEYS 缺少偏好键: ' + key)

    def test_storage_hook_and_helpers_exposed(self):
        # 集中挂钩 localStorage 写入；对外暴露写/删/判白名单辅助
        self.assertIn('installPrefStorageHook', self.js)
        self.assertIn('store.setItem = function', self.js)
        self.assertIn('store.removeItem = function', self.js)
        for member in ('prefSet', 'prefRemove', 'isPrefKey'):
            self.assertIn(member, self.js)
        # 服务端 canonical 回补不触发本机变更上报（避免回环）
        self.assertIn('suppressPrefHook', self.js)


class NavSyncPrefWiringSourceTests(SimpleTestCase):
    """三个前端脚本的偏好写盘路径都接到了 NavSync 回推。"""

    def test_theme_js_wired(self):
        theme = strip_js_comments(static_text('js/theme.js'))
        # 本地兜底辅助：写盘后回推，失败不影响本地写入/UI
        self.assertIn('function navSyncPref()', theme)
        self.assertIn('navSyncPref();', theme)
        # 主题/特效/波纹/时钟/紧凑头部/壁纸/自定义皮肤/主色等写入点均在列
        for marker in ("localStorage.setItem('navTheme'", "localStorage.setItem('navFx'",
                       "localStorage.setItem('navFxStrength'", "localStorage.setItem('navRipple'",
                       "localStorage.setItem('navShowClock'", "localStorage.setItem('navCompactHeader'",
                       "localStorage.setItem('navBgSource'", "CUSTOM_SKIN_KEY",
                       "localStorage.setItem(navAccentKey"):
            self.assertIn(marker, theme, 'theme.js 缺少写入点: ' + marker)

    def test_nav_skins_js_wired(self):
        skins = strip_js_comments(static_text('js/nav-skins.js'))
        # 统一 writeKey 出口回推（navBgSkin / navBgSkinFollow）
        self.assertIn('function writeKey', skins)
        self.assertIn('window.NavSync.push()', skins)

    def test_nav_sites_js_wired(self):
        sites = strip_js_comments(static_text('js/nav-sites.js'))
        self.assertIn('function navSyncPref(key)', sites)
        # 统一收口 navSafeSet 写盘后回推，且按白名单过滤
        self.assertIn('navSafeSet', sites)
        self.assertIn('navSyncPref(key)', sites)
        # 布局/目录/显隐/主色/明暗等处理器均调用回推
        for marker in ('navSyncPref(navLayoutKey)', 'navSyncPref(tocModeKey)',
                       'navSyncPref(navAccentKey)', 'navSyncPref(NAV_CM_KEY)',
                       "navSyncPref('navShowSearch')", "navSyncPref('navShowWeather')",
                       "navSyncPref('navOpenMode')", "navSyncPref('navPageWidth')",
                       "navSyncPref('navLayoutPreset')"):
            self.assertIn(marker, sites, 'nav-sites.js 缺少回推: ' + marker)

    def test_non_pref_keys_not_pushed_from_sites(self):
        # 折叠状态/面板页签/迁移标记等瞬时或本机键不进白名单
        sites = strip_js_comments(static_text('js/nav-sites.js'))
        for key in ('navTocCollapsed', 'navSetTab', 'navSetForm', 'navToolsDefaultOffV1'):
            self.assertNotIn("'%s'" % key, static_text('js/nav-sync.js'))


class NavSyncRuntimeHookTests(SimpleTestCase):
    """node 沙箱实跑 nav-sync.js：白名单键写盘触发上报，非偏好键不触发；访客态零请求。"""

    _SANDBOX = (
        "var MODE = process.env.SYNC_MODE || 'owner';\n"
        "var storage = {};\n"
        "var fetchCalls = [];\n"
        "var window = {\n"
        "  NAV_GUEST_MODE: MODE === 'guest',\n"
        "  addEventListener: function () {},\n"
        "  navStorageGet: function (k) { return Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null; }\n"
        "};\n"
        "var document = {\n"
        "  readyState: 'complete', cookie: '',\n"
        "  getElementById: function () { return null; },\n"
        "  querySelector: function () { return null; },\n"
        "  addEventListener: function () {}\n"
        "};\n"
        "var localStorage = {\n"
        "  getItem: function (k) { return Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null; },\n"
        "  setItem: function (k, v) { storage[k] = String(v); },\n"
        "  removeItem: function (k) { delete storage[k]; }\n"
        "};\n"
        "var fetch = function (url, opts) {\n"
        "  fetchCalls.push({ url: url, opts: opts || {} });\n"
        "  return Promise.resolve({ ok: true, json: function () {\n"
        "    return Promise.resolve({ status: 'ok', rev: 7, stars: [], recent: [], prefs: {} });\n"
        "  } });\n"
        "};\n"
    )

    _PROBE = (
        "var out = { fetchCount: 0, postCount: 0, prefs: [], guest: window.NavSync.isGuest() };\n"
        "Promise.resolve().then(function () { return window.NavSync.flush(); }).then(function () {\n"
        "  // 经挂钩入口与直写 localStorage 两条路径各写若干偏好键\n"
        "  window.NavSync.prefSet('navTheme', 'dark');\n"
        "  window.NavSync.prefSet('navFx', '1');\n"
        "  localStorage.setItem('navShowToc', '1');\n"
        "  localStorage.setItem('navCustomSkin', '{\"accent\":\"#111111\"}');\n"
        "  localStorage.setItem('navBgSkin', 'grid');\n"
        "  // 非偏好键：星标（不应进入 prefs 上报）\n"
        "  localStorage.setItem('navStars', '[\"http://example.com\"]');\n"
        "  return window.NavSync.flush();\n"
        "}).then(function () {\n"
        "  var lastPost = null;\n"
        "  fetchCalls.forEach(function (c) {\n"
        "    if (c.opts.method === 'POST') { lastPost = c; out.postCount++; }\n"
        "  });\n"
        "  if (lastPost) { out.prefs = Object.keys(JSON.parse(lastPost.opts.body).prefs || {}); }\n"
        "  out.fetchCount = fetchCalls.length;\n"
        "  console.log(JSON.stringify(out));\n"
        "});\n"
    )

    def _run(self, mode):
        import os
        node = shutil.which('node')
        if not node:
            self.skipTest('node 不可用，跳过运行时挂钩校验')
        js = static_text('js/nav-sync.js')
        with tempfile.TemporaryDirectory() as tmp:
            script = tmp + '/sync_hook_runtime.js'
            with open(script, 'w', encoding='utf-8') as fh:
                fh.write(self._SANDBOX + js + self._PROBE)
            env = dict(os.environ, SYNC_MODE=mode)
            out = subprocess.run([node, script], capture_output=True, text=True,
                                 timeout=30, env=env)
        self.assertEqual(out.returncode, 0, 'nav-sync.js 运行时报错: ' + out.stderr)
        return json.loads(out.stdout.strip().splitlines()[-1])

    def test_owner_pref_writes_push_whitelisted_only(self):
        info = self._run('owner')
        self.assertFalse(info['guest'])
        self.assertGreaterEqual(info['postCount'], 1)
        for key in ('navTheme', 'navFx', 'navShowToc', 'navCustomSkin', 'navBgSkin'):
            self.assertIn(key, info['prefs'], '上报偏好缺少键: ' + key)
        self.assertNotIn('navStars', info['prefs'])

    def test_guest_mode_makes_zero_requests(self):
        info = self._run('guest')
        self.assertTrue(info['guest'])
        self.assertEqual(info['fetchCount'], 0)
        self.assertEqual(info['postCount'], 0)
