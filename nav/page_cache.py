# nav/page_cache.py
"""首页/访客页整页渲染缓存(2026-12-17)。

`nav_sites.html` 约 1900 行 / 175KB,单次渲染约 8–12ms。首页和访客页
模板不读 request、不输出 CSRF token,HTML 完全由视图 context、语言/静态版本
以及模板上下文处理器决定——因此按「完整 context 指纹」缓存渲染结果即可:

- 数据一改(context 指纹变化)自然换 key,不需要手工失效;
- 访客页大多只有一份空/默认快照,重复请求直接命中;
- 主人页在日常刷新里也大量重复渲染同一份数据；测试运行器通过 NAV_PAGE_CACHE=False 关闭缓存，保证每个用例独立渲染并拿到 response.context。

只在进程内保留最近 64 份 HTML,重启即清空;模板上下文处理器仍由 Django
在 miss 时正常执行,ensure_csrf_cookie 依旧会给响应写 csrftoken cookie。

2026-12-31 缓存口径调整:
- 指纹不再读点击易变字段(click_count / usage_score / last_click_at),点击后
  重复请求仍命中;渲染相关字段(名称/网址/分类/简介/子页/备用/标签/排序/归档/
  体检结果等)仍全部进指纹,改动立即换 key。
- 主人页 context 构建延后到 miss;命中路径只跑轻量指纹查询。
- 缓存里只存剔除点击统计后的基础 HTML;每个响应(命中/未命中)再用一次轻量
  查询把最新点击统计注入 `<script id="navClickStats">`,避免卡片上的热力/常用度
  读到渲染那一刻的旧值。
"""

import hashlib
import json
import threading
from collections import OrderedDict
from datetime import date, datetime

from django.conf import settings
from django.db import models
from django.http import HttpResponse
from django.shortcuts import render


_MAX_ENTRIES = 64
_CACHE = OrderedDict()
# 多线程 WSGI 下 get/move_to_end/popitem 不是原子的,读写缓存必须串行化;
# 命中路径只做一次字典查找和移动,锁粒度很小。
_CACHE_LOCK = threading.RLock()


def _normalize(value):
    """把 context 里的模型/容器转成可稳定 repr 的结构,避免依赖对象默认位置。"""
    if isinstance(value, models.Model):
        # 模型字段大多是不可变标量/JSON 列表,直接 repr 交给 C 层,
        # 不再逐字段递归 _normalize(首页 context 里有上百个站点对象)。
        skip_created = value._meta.label_lower == 'nav.navsite'
        fields = tuple(
            # 跳过 _state 以及模型按需挂上的运行时缓存(如 NavSite._nav_url_host_cache)：
            # 它们不是渲染输入，混进指纹会让同一份数据因访问过 host 与否而缓存未命中。
            (key, repr(val)) for key, val in value.__dict__.items()
            if not key.startswith('_') and not (skip_created and key == 'created_at')
        )
        return ('model', value._meta.label_lower, fields)
    if isinstance(value, dict):
        return ('dict', tuple((str(k), _normalize(v)) for k, v in value.items()))
    if isinstance(value, (list, tuple)):
        return ('seq', tuple(_normalize(v) for v in value))
    if isinstance(value, (set, frozenset)):
        return ('set', tuple(sorted(repr(_normalize(v)) for v in value)))
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, bytes):
        return ('bytes', value.decode('utf-8', 'replace'))
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return ('repr', repr(value))


def page_cache_key(parts):
    data = repr(_normalize(parts)).encode('utf-8', 'replace')
    return hashlib.blake2b(data, digest_size=20).hexdigest()


def _store(key, content):
    with _CACHE_LOCK:
        _CACHE[key] = content
        _CACHE.move_to_end(key)
        while len(_CACHE) > _MAX_ENTRIES:
            _CACHE.popitem(last=False)


def clear_page_cache():
    """测试/调试用:清空进程内整页缓存。"""
    with _CACHE_LOCK:
        _CACHE.clear()


def _inject_click_stats(response, stats_provider):
    """把最新点击统计注入响应 HTML(命中/未命中各跑一次轻量查询)。

    stats_provider 返回 {站点 id: {c: 点击数, u: 常用度分, t: 最近点击 unix 秒}};
    读取失败/空结果时保持原 HTML 不动,不让统计查询拖垮页面响应。
    """
    if stats_provider is None:
        return
    try:
        stats = stats_provider()
    except Exception:
        return
    if not stats:
        return
    payload = json.dumps(stats, ensure_ascii=False).replace('</', '<\\/')
    snippet = ('<script id="navClickStats" type="application/json">'
               + payload + '</script>')
    content = response.content.decode('utf-8')
    idx = content.rfind('</body>')
    if idx >= 0:
        content = content[:idx] + snippet + content[idx:]
    else:
        content = content + snippet
    response.content = content


def render_nav_page(request, template_name, context=None, fingerprint=None,
                    context_factory=None, stats_provider=None):
    """按完整 context(或轻量 fingerprint)缓存并返回首页 HTML(HttpResponse)。

    - 主人页:传 fingerprint(渲染输入摘要)+ context_factory,命中时只做指纹查询,
      context 在 miss 才构建;
    - 访客页:快照文件很大时不必每请求都重建 groups/context,传 fingerprint
      (如快照内容摘要)与 context_factory,命中时连 context 构建一起省掉。
    - stats_provider:可选,每个响应(命中/未命中)调用一次,把最新点击统计注入 HTML。
    """
    # 测试套件按配置关闭整页缓存：每个用例的 DB 状态/rollback 与断言 response.context
    # 都独立，不依赖缓存跨用例命中，生产代码里也不检测测试运行器。
    if not getattr(settings, 'NAV_PAGE_CACHE', True):
        if context is None:
            context = context_factory()
        response = render(request, template_name, context)
        _inject_click_stats(response, stats_provider)
        return response

    from config import context_processors as cp

    processor_values = {}
    processor_values.update(cp.nav_brand(request))
    processor_values.update(cp.nav_lang(request))
    processor_values.update(cp.static_version(request))
    key_parts = (
        template_name,
        context if fingerprint is None else fingerprint,
        processor_values,
        request.path,
        getattr(request, 'LANGUAGE_CODE', ''),
        getattr(settings, 'NAV_BASE_TEMPLATE', ''),
    )
    key = page_cache_key(key_parts)
    # 只存渲染后的 HTML，不保留 context：里面挂着成百上千个 ORM 实例，
    # 64 份常驻会白吃几十 MB。缓存命中不需要补发模板信号（测试套件已关闭此缓存）。
    with _CACHE_LOCK:
        cached = _CACHE.get(key)
        if cached is not None:
            _CACHE.move_to_end(key)
    if cached is not None:
        response = HttpResponse(cached, content_type='text/html; charset=utf-8')
        _inject_click_stats(response, stats_provider)
        return response
    if context is None:
        context = context_factory()
    response = render(request, template_name, context)
    _store(key, response.content)
    _inject_click_stats(response, stats_provider)
    return response
