# nav/views_nav_sync.py
"""跨端同步：星标 / 最近使用 / 偏好（2026-12-31）。

GET  返回服务端 canonical 状态；POST 按幂等合并后写回：
- stars 取并集（URL 字符串列表）；
- recent 按 url 去重，客户端最新在前，截断到上限；
- prefs 按键浅合并，客户端提供值优先；
- 每次成功写入 rev +1；带 base_rev 且落后于服务端时仍合并，但回包带 conflict:true。
"""

import json

from django.db.models import F
from django.http import JsonResponse
from django.views.decorators.http import require_http_methods

from .models import NavUserState
from .views_nav_base import owner_only

SYNC_RECENT_MAX = 100
SYNC_STARS_MAX = 500
SYNC_PREFS_MAX_KEYS = 100
SYNC_PAYLOAD_MAX_BYTES = 64 * 1024


def _clean_star_url(item):
    """星标条目 → URL 字符串；认不出返回 ''。"""
    if isinstance(item, str):
        return item.strip()[:2048]
    if isinstance(item, dict):
        url = item.get('url')
        if isinstance(url, str):
            return url.strip()[:2048]
    return ''


def _clean_recent_item(item):
    """最近条目 → {url, name?, at?}；认不出返回 None。"""
    if isinstance(item, str):
        url = item.strip()[:2048]
        return {'url': url} if url else None
    if isinstance(item, dict):
        url = item.get('url')
        if not isinstance(url, str):
            return None
        url = url.strip()[:2048]
        if not url:
            return None
        entry = {'url': url}
        name = item.get('name')
        if isinstance(name, str):
            entry['name'] = name.strip()[:100]
        at = item.get('at')
        if at is not None:
            entry['at'] = at
        return entry
    return None


def _merge_stars(client_stars, server_stars):
    merged, seen = [], set()
    for item in list(client_stars) + list(server_stars or []):
        url = _clean_star_url(item)
        if not url or url in seen:
            continue
        seen.add(url)
        merged.append(url)
        if len(merged) >= SYNC_STARS_MAX:
            break
    return merged


def _merge_recent(client_recent, server_recent):
    merged, seen = [], set()
    for item in list(client_recent) + list(server_recent or []):
        entry = _clean_recent_item(item)
        if not entry or entry['url'] in seen:
            continue
        seen.add(entry['url'])
        merged.append(entry)
        if len(merged) >= SYNC_RECENT_MAX:
            break
    return merged


def _merge_prefs(client_prefs, server_prefs):
    merged = dict(server_prefs or {})
    for key, value in list(client_prefs.items())[:SYNC_PREFS_MAX_KEYS]:
        if not isinstance(key, str):
            continue
        merged[key] = value
    return merged


def _state_payload(state, conflict=False):
    return {
        'status': 'ok',
        'rev': state.rev,
        'stars': state.stars or [],
        'recent': state.recent or [],
        'prefs': state.prefs or {},
        'updated_at': state.updated_at.isoformat() if state.updated_at else None,
        'conflict': bool(conflict),
    }


@owner_only
@require_http_methods(['GET', 'POST'])
def api_nav_sync(request):
    state = NavUserState.current()

    if request.method == 'GET':
        return JsonResponse(_state_payload(state))

    if len(request.body) > SYNC_PAYLOAD_MAX_BYTES:
        return JsonResponse({'status': 'error', 'message': '请求体过大'}, status=400)
    try:
        data = json.loads(request.body or b'{}')
    except (json.JSONDecodeError, UnicodeDecodeError, ValueError):
        return JsonResponse({'status': 'error', 'message': '无效的请求数据'}, status=400)
    if not isinstance(data, dict):
        return JsonResponse({'status': 'error', 'message': '请求体必须是 JSON 对象'}, status=400)

    client_stars = data.get('stars')
    client_recent = data.get('recent')
    client_prefs = data.get('prefs')
    if client_stars is not None and not isinstance(client_stars, list):
        return JsonResponse({'status': 'error', 'message': 'stars 必须是数组'}, status=400)
    if client_recent is not None and not isinstance(client_recent, list):
        return JsonResponse({'status': 'error', 'message': 'recent 必须是数组'}, status=400)
    if client_prefs is not None and not isinstance(client_prefs, dict):
        return JsonResponse({'status': 'error', 'message': 'prefs 必须是对象'}, status=400)

    base_rev = data.get('base_rev')
    conflict = False
    if isinstance(base_rev, int) and not isinstance(base_rev, bool) and base_rev < state.rev:
        conflict = True

    stars = _merge_stars(client_stars or [], state.stars)
    recent = _merge_recent(client_recent or [], state.recent)
    prefs = _merge_prefs(client_prefs or {}, state.prefs)

    NavUserState.objects.filter(pk=state.pk).update(
        stars=stars, recent=recent, prefs=prefs, rev=F('rev') + 1)
    state.refresh_from_db()
    return JsonResponse(_state_payload(state, conflict=conflict))
