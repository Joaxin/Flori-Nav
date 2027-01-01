# nav/views_nav_rest.py
"""站点 REST 写入 API（2026-12-31）。

全部 @owner_only；写方法由 WriteTokenMiddleware 按既有 /api/nav/ 前缀统一校验。
校验 / 规范化复用 views_nav_base 的既有 helper，删除保持现有 tombstone + 快照刷新语义。
"""

from django.db import IntegrityError
from django.http import JsonResponse
from django.views.decorators.http import require_http_methods

from .models import NavSite, NavTombstone
from .nav_data import DEFAULT_SITES
from .views_nav_base import (
    _clean_nav_children, _clean_nav_note, _clean_nav_tags, _compose_nav_subcat,
    _ensure_nav_category, _json_body, _normalize_nav_url, owner_only, _site_row,
)

REST_DEFAULT_LIMIT = 100
REST_MAX_LIMIT = 500


def _site_dict(s: NavSite):
    return {
        'id': s.id,
        'name': s.name,
        'url': s.url,
        'category': s.category,
        'subcat': s.subcat,
        'description': s.description,
        'note': s.note or '',
        'tags': s.tags or [],
        'children': s.children or [],
        'alternates': s.alternates or [],
        'click_count': s.click_count,
        'usage_score': s.usage_score,
        'order': s.order,
        'archived_at': s.archived_at.isoformat() if s.archived_at else None,
        'created_at': s.created_at.isoformat() if s.created_at else None,
    }


def _parse_int(raw, default=0):
    try:
        return int(raw)
    except (TypeError, ValueError):
        return default


_REST_OPTIONAL_DEFAULTS = {
    'category': '自定义',
    'subcat': '',
    'description': '',
    'note': '',
    'tags': [],
    'children': [],
    'alternates': [],
}


def _clean_payload(data, partial=False):
    """从请求体抽出站点可写字段；返回 (fields, error_response)。

    partial=True（PATCH）只收请求体里出现的键；PUT 全量替换：未提供的可选字段回默认值。
    """
    fields = {}
    if not partial:
        fields.update(_REST_OPTIONAL_DEFAULTS)
    name = data.get('name')
    url = data.get('url')
    if not partial:
        if not (isinstance(name, str) and name.strip()) or not (isinstance(url, str) and url.strip()):
            return None, JsonResponse({'status': 'error', 'message': '名称和网址不能为空'}, status=400)
    else:
        if name is not None and not (isinstance(name, str) and name.strip()):
            return None, JsonResponse({'status': 'error', 'message': '名称不能为空'}, status=400)
        if url is not None and not (isinstance(url, str) and url.strip()):
            return None, JsonResponse({'status': 'error', 'message': '网址不能为空'}, status=400)

    if name is not None:
        fields['name'] = name.strip()[:100]
    if url is not None:
        normalized = _normalize_nav_url(url)
        if not normalized:
            return None, JsonResponse({'status': 'error', 'message': '网址仅支持 http/https'}, status=400)
        fields['url'] = normalized

    if 'category' in data:
        fields['category'] = (str(data.get('category') or '').strip()[:50]) or '自定义'
    if 'subcat' in data:
        fields['subcat'] = _compose_nav_subcat(data.get('subcat'), data.get('subcat2'))
    if 'description' in data:
        fields['description'] = str(data.get('description') or '').strip()[:200]
    note = data.get('note', data.get('notes'))
    if note is not None:
        fields['note'] = _clean_nav_note(note)
    if 'tags' in data:
        fields['tags'] = _clean_nav_tags(data.get('tags'))
    if 'children' in data:
        fields['children'] = _clean_nav_children(data.get('children'))
    if 'alternates' in data:
        fields['alternates'] = _clean_nav_children(data.get('alternates'))
    return fields, None


def _get_site_or_404(pk):
    return NavSite.objects.filter(id=pk).first()


@owner_only
@require_http_methods(['GET', 'POST'])
def api_nav_rest_site_list(request):
    if request.method == 'POST':
        data, err = _json_body(request)
        if err:
            return err
        fields, err = _clean_payload(data, partial=False)
        if err:
            return err
        if NavSite.objects.filter(url=fields['url']).exists():
            return JsonResponse({'status': 'error', 'message': '该网址已在导航中'}, status=400)
        _ensure_nav_category(fields['category'])
        try:
            obj = NavSite.objects.create(**fields)
        except IntegrityError:
            return JsonResponse({'status': 'error', 'message': '该网址已在导航中'}, status=400)
        return JsonResponse({'status': 'ok', 'site': _site_dict(obj)}, status=201)

    qs = NavSite.objects.all()
    archived_raw = request.GET.get('archived')
    if archived_raw == '1':
        qs = qs.filter(archived_at__isnull=False)
    else:
        qs = qs.filter(archived_at__isnull=True)

    category = (request.GET.get('category') or '').strip()
    if category:
        qs = qs.filter(category=category)
    q = (request.GET.get('q') or '').strip()
    if q:
        from django.db.models import Q
        qs = qs.filter(Q(name__icontains=q) | Q(url__icontains=q) | Q(description__icontains=q))

    # JSONField contains 查找在当前后端不支持，标签在 Python 侧过滤（本机小库成本可忽略）。
    tag = (request.GET.get('tag') or '').strip()
    rows_all = list(qs)
    if tag:
        rows_all = [s for s in rows_all if tag in (s.tags or [])]

    total = len(rows_all)
    limit = min(max(_parse_int(request.GET.get('limit'), REST_DEFAULT_LIMIT), 1), REST_MAX_LIMIT)
    offset = max(_parse_int(request.GET.get('offset'), 0), 0)
    rows = [_site_dict(s) for s in rows_all[offset:offset + limit]]
    return JsonResponse({'status': 'ok', 'total': total, 'limit': limit,
                         'offset': offset, 'sites': rows})


@owner_only
@require_http_methods(['GET', 'PATCH', 'PUT', 'DELETE'])
def api_nav_rest_site_detail(request, pk):
    obj = _get_site_or_404(pk)
    if not obj:
        return JsonResponse({'status': 'error', 'message': '条目未找到'}, status=404)

    if request.method == 'GET':
        return JsonResponse({'status': 'ok', 'site': _site_dict(obj)})

    if request.method == 'DELETE':
        row = dict(_site_row(obj), is_builtin=obj.is_builtin)
        was_builtin = obj.is_builtin
        url = obj.url
        obj.delete()
        if was_builtin and url in {item['url'] for item in DEFAULT_SITES}:
            NavTombstone.objects.get_or_create(url=url)
        return JsonResponse({'status': 'ok', 'site': row})

    data, err = _json_body(request)
    if err:
        return err
    partial = request.method == 'PATCH'
    fields, err = _clean_payload(data, partial=partial)
    if err:
        return err

    if 'url' in fields and NavSite.objects.filter(url=fields['url']).exclude(id=obj.id).exists():
        return JsonResponse({'status': 'error', 'message': '该网址已在导航中'}, status=400)

    for key, value in fields.items():
        setattr(obj, key, value)
    if fields:
        try:
            obj.save(update_fields=list(fields.keys()))
        except IntegrityError:
            return JsonResponse({'status': 'error', 'message': '该网址已在导航中'}, status=400)
    return JsonResponse({'status': 'ok', 'site': _site_dict(obj)})
