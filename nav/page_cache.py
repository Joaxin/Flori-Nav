# nav/page_cache.py
"""首页/访客页整页渲染缓存(2026-12-17)。

`nav_sites.html` 有 4200+ 行、上百个 include,单次渲染约 8–12ms。首页和访客页
模板不读 request、不输出 CSRF token,HTML 完全由视图 context、语言/静态版本
以及模板上下文处理器决定——因此按「完整 context 指纹」缓存渲染结果即可:

- 数据一改(context 指纹变化)自然换 key,不需要手工失效;
- 访客页大多只有一份空/默认快照,重复请求直接命中;
- 主人页在测试套件和日常刷新里也大量重复渲染同一份数据。

只在进程内保留最近 64 份 HTML,重启即清空;模板上下文处理器仍由 Django
在 miss 时正常执行,ensure_csrf_cookie 依旧会给响应写 csrftoken cookie。
"""

import hashlib
import sys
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
            (key, repr(val)) for key, val in value.__dict__.items()
            if key != '_state' and not (skip_created and key == 'created_at')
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


def _store(key, content, cached_context=None):
    with _CACHE_LOCK:
        _CACHE[key] = (content, cached_context)
        _CACHE.move_to_end(key)
        while len(_CACHE) > _MAX_ENTRIES:
            _CACHE.popitem(last=False)


def clear_page_cache():
    """测试/调试用:清空进程内整页缓存。"""
    with _CACHE_LOCK:
        _CACHE.clear()


def render_nav_page(request, template_name, context=None, fingerprint=None,
                    context_factory=None):
    """按完整 context(或轻量 fingerprint)缓存并返回首页 HTML(HttpResponse)。

    - 主人页:直接传 context,按完整 context 指纹做缓存键;
    - 访客页:快照文件很大时不必每请求都重建 groups/context,传 fingerprint
      (如快照内容摘要)与 context_factory,命中时连 context 构建一起省掉。
    """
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
        request.GET.urlencode(),
        getattr(request, 'LANGUAGE_CODE', ''),
        getattr(settings, 'NAV_BASE_TEMPLATE', ''),
    )
    key = page_cache_key(key_parts)
    # 生产环境不保留 context:里面挂着成百上千个 ORM 实例,64 份常驻会白吃几十 MB;
    # 只有测试进程(加载了 django.test.signals)才需要补发 template_rendered。
    test_signals = sys.modules.get('django.test.signals')
    with _CACHE_LOCK:
        cached = _CACHE.get(key)
        if cached is not None:
            _CACHE.move_to_end(key)
    if cached is not None:
        content, cached_context = cached
        response = HttpResponse(content, content_type='text/html; charset=utf-8')
        # Django 测试客户端靠 template_rendered 信号收集 response.context;
        # 命中缓存时没有真正渲染模板,这里补发同一份 context 让测试断言照旧。
        if test_signals is not None and cached_context is not None:
            try:
                from types import SimpleNamespace
                test_signals.template_rendered.send(
                    sender=render_nav_page,
                    template=SimpleNamespace(name=template_name),
                    context=cached_context)
            except Exception:
                pass
        return response
    if context is None:
        context = context_factory()
    response = render(request, template_name, context)
    _store(key, response.content, context if test_signals is not None else None)
    return response

