# nav/ai_cache.py
"""只读 AI 生成类端点的进程内 TTL + LRU 结果缓存。

- 线程安全：所有读写走同一把 RLock；
- 容量与 TTL 有上限，超容量淘汰最久未用项；
- 开关：settings.NAV_AI_CACHE（或环境变量 NAV_AI_CACHE），默认开启；
- 缓存 key 必须纳入：任务名、解析后模型、规范化请求参数/输入文本、
  模型/配置指纹、以及依赖库内站点的端点所使用的站点集合指纹；
- 写库类端点（导入/分类应用等）不走这里；客户端重试幂等保护另见 views。
"""
import copy
import hashlib
import json
import os
import threading
import time
from collections import OrderedDict

try:
    from django.conf import settings
except Exception:  # pragma: no cover - settings 不可用时按默认开启
    settings = None

RESULT_CAPACITY = 64          # 结果缓存条数上限
RESULT_TTL_SECONDS = 120.0    # 结果缓存存活时间
IDEMP_CAPACITY = 32           # 导入幂等记录条数上限
IDEMP_TTL_SECONDS = 300.0     # 幂等记录存活时间

_LOCK = threading.RLock()
_RESULT_STORE = OrderedDict()
_IDEMP_STORE = OrderedDict()


def cache_enabled():
    """是否启用结果缓存；settings/环境变量显式置 0/false/off 才关闭。

    每次调用都读 settings，便于测试里 override_settings 切换开关。
    """
    val = None
    if settings is not None:
        val = getattr(settings, 'NAV_AI_CACHE', None)
    if val is None:
        val = os.environ.get('NAV_AI_CACHE')
    return val is None or str(val).lower() not in ('0', 'false', 'no', 'off')


def _sweep(store, now):
    """清掉过期项；返回是否有改动。"""
    expired = [k for k, (expires, _) in store.items() if expires <= now]
    for k in expired:
        store.pop(k, None)
    return bool(expired)


def _get(store, key, capacity):
    now = time.monotonic()
    with _LOCK:
        entry = store.get(key)
        if entry is None:
            return None, False
        expires, value = entry
        if expires <= now:
            store.pop(key, None)
            return None, False
        store.move_to_end(key)
        return copy.deepcopy(value), True


def _put(store, key, value, ttl, capacity):
    now = time.monotonic()
    with _LOCK:
        _sweep(store, now)
        store[key] = (now + ttl, copy.deepcopy(value))
        while len(store) > capacity:
            store.popitem(last=False)


def result_get_or_set(key, producer, ttl=RESULT_TTL_SECONDS):
    """命中返回 (value, True)；未命中执行 producer 并缓存，返回 (value, False)。"""
    if not cache_enabled():
        return producer(), False
    hit, cached = _get(_RESULT_STORE, key, RESULT_CAPACITY)
    if cached:
        return hit, True
    value = producer()
    _put(_RESULT_STORE, key, value, ttl, RESULT_CAPACITY)
    return value, False


def idemp_get(key):
    hit, cached = _get(_IDEMP_STORE, key, IDEMP_CAPACITY)
    return hit if cached else None


def idemp_put(key, payload, ttl=IDEMP_TTL_SECONDS):
    _put(_IDEMP_STORE, key, payload, ttl, IDEMP_CAPACITY)


def clear():
    """清空全部进程内缓存（测试 setUp / 配置变更后调用）。"""
    with _LOCK:
        _RESULT_STORE.clear()
        _IDEMP_STORE.clear()


def make_key(scope, model, payload, fingerprint=''):
    """构造稳定缓存 key：任务 + 模型 + 规范化参数 + 上下文指纹。"""
    h = hashlib.sha256()
    h.update(str(scope or '').encode('utf-8'))
    h.update(b'|')
    h.update(str(model or '').encode('utf-8'))
    h.update(b'|')
    h.update(str(fingerprint or '').encode('utf-8'))
    h.update(b'|')
    try:
        body = json.dumps(payload or {}, ensure_ascii=False, sort_keys=True, default=str)
    except (TypeError, ValueError):
        body = repr(payload)
    h.update(body.encode('utf-8'))
    return h.hexdigest()


def config_fingerprint(cfg):
    """模型/接口配置指纹：地址、各槽位模型任一变化都不返回旧结果。"""
    fields = ('base_url', 'model', 'model_classify', 'model_pet', 'model_fast',
              'model_embed', 'embed_base_url')
    return '|'.join(str(cfg.get(f) or '') for f in fields)


def corpus_fingerprint():
    """站点集合签名：search/rag 等依赖库内站点的端点必须纳入 key。

    库不可用（测试禁用数据库等）时返回固定串，不抛异常打断请求。
    """
    try:
        from .models import NavSite
        rows = NavSite.objects.values_list('id', 'url', 'archived_at').order_by('id')
        h = hashlib.sha256()
        for sid, url, archived in rows:
            h.update(f'{sid}|{url}|{bool(archived)}'.encode('utf-8'))
        return h.hexdigest()
    except Exception:
        return 'db-unavailable'
