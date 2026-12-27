# nav/tests_nav_common.py
"""nav 测试的公共底座(2026-11-07 从 tests.py 拆出,2026-12-16 收口通用工具)。

各域测试模块(`tests_nav_*.py`)只 import 本文件暴露的公共符号,不再各自复制一份
`_read` / `_strip_comments` / `_function_body` / `static_text`。这里分三类:

1. 公共导入:`TestCase` / `reverse` / `json` / `mock` / 模型等(各域按需显式 import);
2. 读源码:`nav_text(rel)`(相对 `nav/`)、`static_text(rel)`(经 staticfiles finders),
   以及按拆出文件取 JS 的 `_pet_js()` / `_theme_js()` 等快捷函数;
3. 源码断言工具:`strip_js_comments` / `strip_css_comments` / `strip_django_comments`
   / `strip_comments`、`function_body`、`slice_between`、`css_rules`。

约定:新增用例放进对应域模块;跨域夹具/辅助才放这里。
"""

import json
import os
import re
from functools import lru_cache
from pathlib import Path
from unittest import mock
from unittest.mock import patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase as _DjangoTestCase, override_settings
from django.urls import reverse

from .models import NavAiConfig, NavCategory, NavSite, NavTool

_json = json  # 部分老测试沿用旧别名

NAV_DIR = Path(__file__).resolve().parent

# 测试里仍有大量直接 `.read_text(encoding='utf-8')` 读取大模板/大 JS。
# 在测试进程内给 Path.read_text 加 mtime+size 缓存,同一份源码只真正读一次;
# 临时文件被改写后 mtime/size 变化会自动重新读。
_ORIG_PATH_READ_TEXT = Path.read_text


@lru_cache(maxsize=512)
def _path_read_text_cached(path_str, mtime_ns, size, encoding, errors):
    return _ORIG_PATH_READ_TEXT(Path(path_str), encoding=encoding, errors=errors)


def _cached_path_read_text(self, encoding=None, errors=None):
    try:
        st = self.stat()
    except OSError:
        return _ORIG_PATH_READ_TEXT(self, encoding=encoding, errors=errors)
    return _path_read_text_cached(
        str(self), st.st_mtime_ns, st.st_size, encoding or 'utf-8', errors or 'strict'
    )


Path.read_text = _cached_path_read_text


class TestCase(_DjangoTestCase):
    """公共 TestCase:统一 JSON POST 写法,避免各测试类重复定义 _post_json。"""

    def _post_json(self, url_name, payload):
        return self.client.post(reverse(url_name), data=json.dumps(payload),
                                content_type='application/json')


@lru_cache(maxsize=128)
def _read_file_cached(path_str, mtime_ns, size):
    # 走原始 read_text,避免再进 _cached_path_read_text 重复 stat + 二级 lru。
    return _ORIG_PATH_READ_TEXT(Path(path_str), encoding='utf-8')


def nav_text(rel):
    """读 `nav/` 目录下的文本文件(rel 相对 nav/,如 'templates/nav/nav_sites.html')。

    文件不存在返回空串,让断言按原样失败而不是抛 FileNotFoundError。
    按 mtime+size 缓存:测试里几十个用例反复读同一份大模板/大 JS,
    文件真被改写时 mtime 变,缓存自动失效。
    """
    return read_text(NAV_DIR / rel)


def read_text(path):
    """读任意路径的文本(Path/str 均可),不存在返回空串。"""
    path = Path(path)
    try:
        st = path.stat()
    except OSError:
        return ''
    return _read_file_cached(str(path), st.st_mtime_ns, st.st_size)


_PAGE_HTML_CACHE = {}


def cached_page_html(url_name):
    """静态页面断言共用:每个测试进程只渲染一次指定页面,避免在 setUp/用例里重复整页 GET。

    仅用于不依赖数据库内容差异的静态结构断言;会改配置/站点数据后需要看新渲染结果的测试不要用。
    """
    if url_name not in _PAGE_HTML_CACHE:
        from django.test import Client
        _PAGE_HTML_CACHE[url_name] = Client().get(reverse(url_name)).content.decode('utf-8')
    return _PAGE_HTML_CACHE[url_name]


def cached_owner_page_html():
    return cached_page_html('nav_sites')


def cached_guest_page_html():
    return cached_page_html('nav_guest')


@lru_cache(maxsize=256)
def _find_static_file(rel_path):
    from django.contrib.staticfiles import finders
    return finders.find(rel_path) or ''


# 2026-12-19 前端拆分：入口 JS 实际按序加载多个片段，测试读入口时应看到完整内容。
_JS_BUNDLES = {
    'js/pet.js': ('js/pet-core.js', 'js/pet-wxchip.js', 'js/pet-weather.js', 'js/pet-ai.js', 'js/pet.js'),
    'js/nav-sites.js': ('js/nav-sites.js', 'js/nav-sites-search.js', 'js/nav-sites-nav.js'),
}


def _static_single(rel_path):
    found = _find_static_file(rel_path)
    if not found:
        return ''
    return read_text(found)


def static_text(rel_path):
    """读取 static 目录里的文件(2026-11-07 CSS 外置后用)。

    断言"页面上有这条样式"时,目标应该是"浏览器实际加载的全部内容":
    模板 HTML + 它引用的 CSS/JS。找不到文件返回空串,让断言按原样失败。
    finders.find 会遍历 app/static 目录,首次解析后缓存路径;文件内容复用
    read_text 的 mtime+size 缓存。
    2026-12-19 起 pet.js / nav-sites.js 拆分为多个片段,读入口名时返回拼接后的完整文本。
    """
    if rel_path in _JS_BUNDLES:
        return '\n'.join(_static_single(part) for part in _JS_BUNDLES[rel_path])
    return _static_single(rel_path)


def _pet_js():
    """桌宠 JS(pet-core + pet-wxchip + pet-weather + pet-ai + pet 入口)完整内容。"""
    return static_text('js/pet.js')


def _card_render_js():
    """客户端站点卡片统一渲染（static/js/nav-card-render.js）。"""
    return static_text('js/nav-card-render.js')


def _guest_local_js():
    """访客本机区脚本（static/js/nav-guest-local.js）。"""
    return static_text('js/nav-guest-local.js')


def nav_sites_source():
    """nav_sites.html 及其拆出的页面级内联脚本合并文本（访客/主人维护脚本）。"""
    parts = [
        nav_text('templates/nav/nav_sites.html'),
        _card_render_js(),
        _guest_local_js(),
        static_text('js/nav-guest-login.js'),
        static_text('js/nav-guest-settings.js'),
        static_text('js/nav-owner-ops.js'),
    ]
    return '\n'.join(parts)



def guest_runtime_source(html=''):
    """访客页 HTML + 页面级/访客专用脚本合并文本（拆分后静态断言用）。"""
    parts = [html, nav_sites_source()]
    for name in ('nav-guest-ai.js', 'nav-guest-manage.js', 'nav-guest-snapshot.js',
                 'nav-guest-batch.js', 'nav-guest-care.js', 'nav-fs-backup.js'):
        parts.append(static_text('js/' + name))
    return '\n'.join(parts)


def _find_ai_js():
    """AI 找网站 JS(static/js/find-ai.js)。"""
    return nav_text('static/js/find-ai.js')


def _stars_js():
    """星标/过滤/拖拽 JS(static/js/stars-filter.js)。"""
    return nav_text('static/js/stars-filter.js')


def _lt_js():
    """链接测活 JS(static/js/linktest.js)。"""
    return nav_text('static/js/linktest.js')


def _ie_js():
    """导入导出/书签 JS(static/js/import-export.js)。"""
    return nav_text('static/js/import-export.js')


def _theme_js():
    """主题皮肤/壁纸/时钟 JS(static/js/theme.js)。"""
    return nav_text('static/js/theme.js')


def _health_js():
    """体检篮/健康总览/点击热力 JS(static/js/health.js)。"""
    return nav_text('static/js/health.js')


def _batch_js():
    """多选批量操作 JS(static/js/batch.js)。"""
    return nav_text('static/js/batch.js')


# ===== 源码断言工具(各域共用,别再复制) =====

_JS_COMMENT_RE = re.compile(
    r"""('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)|//[^\n]*|/\*.*?\*/""",
    re.S,
)


@lru_cache(maxsize=128)
def strip_js_comments(src):
    """剥 JS ``//`` 行注释与 ``/* */`` 块注释(保留字符串字面量),再扫标记。

    注释里的禁词/旧写法不算数;字符串里的 `http://` 也不会被误当注释截断。
    用一条正则一次扫描:C 层识别字符串/注释,比逐字符 Python 循环快一个数量级。
    """
    if '//' not in src and '/*' not in src:
        return src
    return _JS_COMMENT_RE.sub(lambda m: m.group(1) or '', src)


@lru_cache(maxsize=128)
def strip_css_comments(src):
    return re.sub(r'/\*.*?\*/', '', src, flags=re.S)


@lru_cache(maxsize=128)
def strip_html_comments(src):
    return re.sub(r'<!--.*?-->', '', src, flags=re.S)


@lru_cache(maxsize=128)
def strip_django_comments(src):
    """剥掉 Django 模板注释,被注释掉的引用不算接线。"""
    src = re.sub(r'\{%\s*comment\s*%\}.*?\{%\s*endcomment\s*%\}', '', src, flags=re.S)
    src = re.sub(r'\{#.*?#\}', '', src, flags=re.S)
    return src


# 通用别名:JS 源码断言最常用(strip_js_comments 的旧调用名)。
strip_comments = strip_js_comments


def function_body(src, name):
    """按花括号配对截取 `function <name>(...) { ... }` 的函数体全文(含大括号)。

    找不到返回空串。比按行正则稳:函数体里有单行/多行嵌套都能配对到。
    """
    marker = 'function %s(' % name
    start = src.find(marker)
    if start < 0:
        return ''
    brace = src.find('{', start)
    if brace < 0:
        return ''
    depth = 0
    for i in range(brace, len(src)):
        if src[i] == '{':
            depth += 1
        elif src[i] == '}':
            depth -= 1
            if depth == 0:
                return src[brace:i + 1]
    return ''


def slice_between(text, start_marker, end_marker):
    """按锚点取一段源码(定位靠字符串锚点,别信行号)。"""
    i = text.index(start_marker)
    j = text.index(end_marker, i)
    return text[i:j]


def css_rules(css):
    """抽出所有普通 CSS 规则块(递归进 @media),返回 [(selector, body)]。

    声明必须落在同一规则块体内,不接受跨块拼凑。
    """
    rules = []

    def walk(text):
        i, n = 0, len(text)
        while i < n:
            if text[i] == '{':
                depth, j = 1, i + 1
                while j < n and depth:
                    if text[j] == '{':
                        depth += 1
                    elif text[j] == '}':
                        depth -= 1
                    j += 1
                body = text[i + 1:j - 1]
                k = i - 1
                while k >= 0 and text[k] not in '{};':
                    k -= 1
                selector = text[k + 1:i].strip()
                if selector and not selector.startswith('@'):
                    rules.append((selector, body))
                walk(body)
                i = j
            else:
                i += 1

    walk(css)
    return rules


FRONTEND_NETWORK_MARKERS = ('fetch(', 'XMLHttpRequest', 'sendBeacon', '$.ajax',
                            'axios', '/api/nav/', 'api/nav')


def assert_guest_local_only(tc, src, label='', allow_fetch_meta=True):
    """游客端本机模块红线:不调用主人接口(只读 fetch-meta 可放行)。原生弹窗由全局扫描守卫。"""
    checked = src.replace('/api/nav/fetch-meta/', '') if allow_fetch_meta else src
    tc.assertNotIn('/api/nav/', checked, '%s 不应调用主人接口' % (label or '游客脚本'))
