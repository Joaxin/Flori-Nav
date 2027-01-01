# nav/pet_tools.py
"""桌宠受控 Tool Calling（2026-12-31）：只读工具直接执行，写操作一律先返回确认卡片。

- 工具 Schema 来自共享契约 nav/static/nav-ai-spec.json 的 tools 字段（ai_spec.tool_specs）。
- 模型只能看到这里暴露的参数；未知工具、坏参数、越权值都会被拒绝并回传一句错误，
  让模型自己向用户解释，不会执行任何危险动作。
- create_bookmark / toggle_theme 不会在工具循环里真正生效：只生成 action 卡片，
  前端渲染后由用户点「确认」，create_bookmark 再走 apply_pet_action 入库。
"""
import json
import re
import time
from datetime import timedelta

from django.utils import timezone

from . import ai_spec
from .models import NavSite

THEME_VALUES = ('default', 'aurora', 'paper', 'ink', 'study', 'custom')
MODE_VALUES = ('auto', 'light', 'dark')


def tool_specs():
    return ai_spec.tool_specs()


def parse_tool_args(raw_args):
    """解析模型给的 arguments（可能是 JSON 字符串或已解析 dict）；坏参数按空对象处理。"""
    if isinstance(raw_args, dict):
        return raw_args, ''
    if not raw_args:
        return {}, ''
    try:
        val = json.loads(raw_args)
    except (TypeError, ValueError) as exc:
        return {}, f'工具参数不是合法 JSON：{exc}'
    if not isinstance(val, dict):
        return {}, '工具参数必须是 JSON 对象'
    return val, ''


def _clamp_int(value, default, lo, hi):
    try:
        n = int(value)
    except (TypeError, ValueError):
        n = default
    return max(lo, min(hi, n))


def _tool_search_bookmarks(args, context=None):
    from . import ai_search
    query = str(args.get('query') or '').strip()[:100]
    if not query:
        return {'ok': False, 'error': '缺少搜索关键词 query'}, None
    limit = _clamp_int(args.get('limit'), 5, 1, 8)
    found = ai_search.hybrid_search_local(query, limit=limit, use_embedding=False)
    rows = [{
        'id': r['site']['id'], 'name': r['site']['name'], 'url': r['site']['url'],
        'category': r['site'].get('category') or '', 'subcat': r['site'].get('subcat') or '',
        'description': r['site'].get('description') or '', 'match': r.get('reason') or '',
    } for r in found['results']]
    return {'ok': True, 'query': query, 'count': len(rows), 'results': rows}, None


def _tool_find_unused_sites(args, context=None):
    days = _clamp_int(args.get('days'), 30, 1, 3650)
    limit = _clamp_int(args.get('limit'), 5, 1, 10)
    cutoff = timezone.now() - timedelta(days=days)
    from django.db.models import Q
    qs = (NavSite.objects.filter(archived_at__isnull=True)
          .filter(Q(click_count=0) | Q(last_click_at__isnull=True) | Q(last_click_at__lt=cutoff))
          .order_by('click_count', 'id')[:limit])
    rows = [{'id': s.id, 'name': s.name, 'url': s.url, 'category': s.category,
             'click_count': s.click_count,
             'last_click_at': s.last_click_at.isoformat() if s.last_click_at else ''}
            for s in qs]
    return {'ok': True, 'days': days, 'count': len(rows), 'sites': rows}, None


def _tool_suggest_reorganization(args, context=None):
    sites = list(NavSite.objects.filter(archived_at__isnull=True)
                 .values('category', 'subcat'))
    total = len(sites)
    cat_counts, sub_counts = {}, {}
    for s in sites:
        c = (s.get('category') or '').strip() or '未分类'
        cat_counts[c] = cat_counts.get(c, 0) + 1
        sub = (s.get('subcat') or '').strip()
        if sub:
            key = (c, sub)
            sub_counts[key] = sub_counts.get(key, 0) + 1
    cats = sorted(cat_counts.items(), key=lambda kv: (-kv[1], kv[0]))
    singleton_subcats = [f'{c} / {s}' for (c, s), n in sub_counts.items() if n == 1][:15]
    oversized = [c for c, n in cats if total and (n > 30 or n / total > 0.4)]
    return {'ok': True, 'total': total, 'category_count': len(cat_counts),
            'top_categories': [{'category': c, 'count': n} for c, n in cats[:8]],
            'oversized_categories': oversized[:8],
            'singleton_subcats': singleton_subcats,
            'singleton_subcat_count': sum(1 for n in sub_counts.values() if n == 1)}, None


def _tool_check_dead_links(args, context=None):
    """抽检最多 5 个站点能否打开；短预算 8s，避免在聊天请求里拖过平台超时。"""
    from .views_nav_check import _nav_check_links
    names = args.get('names') if isinstance(args.get('names'), list) else []
    names = [str(n).strip()[:60] for n in names if str(n).strip()][:5]
    q = str(args.get('query') or '').strip()[:60]
    qs = NavSite.objects.filter(archived_at__isnull=True)
    if names:
        picked = []
        for n in names:
            s = qs.filter(name__icontains=n).first()
            if s and s not in picked:
                picked.append(s)
        targets = picked[:5]
    elif q:
        targets = list(qs.filter(name__icontains=q)[:5])
    else:
        targets = list(qs.order_by('last_check_at', 'id')[:3])
    if not targets:
        return {'ok': True, 'checked': 0, 'results': [], 'hint': '没有找到要检查的站点'}, None
    started = time.monotonic()
    url_map = _nav_check_links([s.url for s in targets], '', 8)
    by_url = {s.url: s for s in targets}
    rows = []
    for url, entry in url_map.items():
        entry = entry if isinstance(entry, dict) else {}
        site = by_url.get(url)
        rows.append({'name': site.name if site else url, 'url': url,
                     'ok': bool(entry.get('ok')),
                     'status': entry.get('status') or entry.get('code') or None,
                     'error': str(entry.get('error') or '')[:80]})
    dead = [r['name'] for r in rows if not r['ok']]
    return {'ok': True, 'checked': len(rows), 'dead': dead,
            'results': rows, 'elapsed_ms': int((time.monotonic() - started) * 1000)}, None


def _tool_create_bookmark_draft(args, context=None):
    from .views_nav_base import _normalize_nav_url, _clean_nav_tags
    from .views_nav_check import _nav_is_same_site, _nav_site_key
    from urllib.parse import urlparse
    name = re.sub(r'\s+', ' ', str(args.get('name') or '')).strip()[:100]
    url = _normalize_nav_url(str(args.get('url') or '').strip())
    category = str(args.get('category') or '').strip()[:50]
    subcat = str(args.get('subcat') or '').strip()[:50]
    description = re.sub(r'\s+', ' ', str(args.get('description') or '')).strip()[:200]
    reason = re.sub(r'\s+', ' ', str(args.get('reason') or '')).strip()[:120]
    tags = _clean_nav_tags(args.get('tags'))
    if not name or not url or not category:
        return {'ok': False, 'error': 'name / url / category 必填，且 url 必须是合法的 http(s) 地址'}, None
    dup = NavSite.objects.filter(url=url).first()
    if dup:
        return {'ok': False, 'error': f'已在库中：{dup.name}（{dup.category}）', 'existing_id': dup.id}, None
    host_key = _nav_site_key(urlparse(url).hostname or '')
    if host_key:
        for s in NavSite.objects.filter(archived_at__isnull=True).only('id', 'name', 'url'):
            h = _nav_site_key(urlparse(s.url).hostname or '')
            if h and _nav_is_same_site(host_key, h):
                return {'ok': False, 'error': f'已有同域名站点：{s.name}', 'existing_id': s.id}, None
    draft = {'name': name, 'url': url, 'category': category, 'subcat': subcat,
             'description': description, 'tags': tags, 'reason': reason}
    action = {'type': 'create_bookmark', 'status': 'pending', 'draft': draft,
              'title': '添加书签草稿', 'summary': f'{name} · {category}' + (f' / {subcat}' if subcat else '')}
    return {'ok': True, 'queued': True, 'message': '已生成待确认的添加卡片，需要用户点击确认后才会写入导航库'}, action


def _tool_toggle_theme(args, context=None):
    theme = str(args.get('theme') or '').strip()
    mode = str(args.get('mode') or '').strip()
    if theme and theme not in THEME_VALUES:
        return {'ok': False, 'error': f'不支持的皮肤：{theme}'}, None
    if mode and mode not in MODE_VALUES:
        return {'ok': False, 'error': f'不支持的明暗档：{mode}'}, None
    if not theme and not mode:
        return {'ok': False, 'error': '需要提供 theme（皮肤）或 mode（明暗档）之一'}, None
    action = {'type': 'toggle_theme', 'status': 'pending', 'title': '切换主题',
              'theme': theme, 'mode': mode,
              'summary': ('皮肤：' + theme if theme else '') + ('，' if theme and mode else '')
                         + ('明暗：' + {'auto': '跟随系统', 'light': '浅色', 'dark': '深色'}[mode] if mode else '')}
    return {'ok': True, 'queued': True, 'message': '已生成待确认的主题切换卡片，用户确认后才会生效'}, action


_HANDLERS = {
    'search_bookmarks': _tool_search_bookmarks,
    'find_unused_sites': _tool_find_unused_sites,
    'suggest_reorganization': _tool_suggest_reorganization,
    'check_dead_links': _tool_check_dead_links,
    'create_bookmark_draft': _tool_create_bookmark_draft,
    'toggle_theme': _tool_toggle_theme,
}


def execute_tool(name, raw_args=None, context=None):
    """执行一个受控工具，返回 (result_dict, action_or_None)。

    永不抛异常：未知工具 / 参数坏 / 内部报错都变成 {'ok': False, 'error': ...} 交给模型解释。"""
    name = str(name or '').strip()
    handler = _HANDLERS.get(name)
    if not handler:
        return {'ok': False, 'error': f'未知工具：{name}'}, None
    args, err = parse_tool_args(raw_args)
    if err:
        return {'ok': False, 'error': err}, None
    try:
        return handler(args, context=context)
    except Exception as exc:   # 工具失败不能把整轮聊天打断
        return {'ok': False, 'error': f'{type(exc).__name__}: {str(exc)[:120]}'}, None


def apply_pet_action(data):
    """用户确认卡片后的真正写操作：目前只有 create_bookmark。返回 (payload, status_code)。"""
    data = data if isinstance(data, dict) else {}
    action_type = str(data.get('action') or data.get('type') or '').strip()
    if action_type != 'create_bookmark':
        return {'status': 'error', 'message': '不支持的确认操作'}, 400
    draft = data.get('draft') if isinstance(data.get('draft'), dict) else {}
    from .views_nav_base import _normalize_nav_url, _clean_nav_tags
    name = re.sub(r'\s+', ' ', str(draft.get('name') or '')).strip()[:100]
    url = _normalize_nav_url(str(draft.get('url') or '').strip())
    category = str(draft.get('category') or '').strip()[:50]
    subcat = str(draft.get('subcat') or '').strip()[:50]
    description = re.sub(r'\s+', ' ', str(draft.get('description') or '')).strip()[:200]
    tags = _clean_nav_tags(draft.get('tags'))
    if not name or not url or not category:
        return {'status': 'error', 'message': '草稿缺少名称、合法网址或大类'}, 400
    if NavSite.objects.filter(url=url).exists():
        return {'status': 'error', 'message': '该网址已在导航库中'}, 409
    try:
        site = NavSite.objects.create(name=name, url=url, category=category,
                                      subcat=subcat, description=description, tags=tags)
    except Exception as exc:
        from django.db import IntegrityError
        if isinstance(exc, IntegrityError):
            return {'status': 'error', 'message': '该网址已存在（并发写入）'}, 409
        raise
    return {'status': 'ok', 'site': {'id': site.id, 'name': site.name, 'url': site.url,
                                      'category': site.category, 'subcat': site.subcat}}, 200
