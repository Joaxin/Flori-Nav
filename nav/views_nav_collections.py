# nav/views_nav_collections.py
"""智能集合 / 规则视图（2026-12-31，后端）。

规则求值纯函数在 nav/smart_rules.py；本模块只做入库、鉴权与序列化。
全部 @owner_only；写方法由 WriteTokenMiddleware 按既有 /api/nav/ 前缀统一校验。
"""

from django.http import JsonResponse
from django.views.decorators.http import require_http_methods

from .models import NavSite, NavSmartCollection
from . import smart_rules
from .views_nav_base import _json_body, owner_only

COLLECTION_NAME_MAX = 50


def _rule_site_dict(s: NavSite):
    return {
        'id': s.id,
        'name': s.name,
        'url': s.url,
        'category': s.category,
        'subcat': s.subcat,
        'description': s.description,
        'tags': s.tags or [],
        'click_count': s.click_count,
        'check_failed': bool(s.check_failed),
        'archived_at': s.archived_at.isoformat() if s.archived_at else None,
        'created_at': s.created_at.isoformat() if s.created_at else None,
    }


def _collection_payload(col: NavSmartCollection, sites=None):
    if sites is None:
        all_sites = [_rule_site_dict(s) for s in NavSite.objects.all()]
        try:
            sites = smart_rules.filter_sites(all_sites, col.rules or {})
        except ValueError:
            sites = []
    return {
        'id': col.id,
        'name': col.name,
        'icon': col.icon or '',
        'rules': col.rules or {},
        'order': col.order,
        'builtin': bool(col.builtin),
        'match_count': len(sites),
        'sites': sites,
    }


def _validate_collection_payload(data, partial=False):
    name = data.get('name')
    if not partial:
        if not (isinstance(name, str) and name.strip()):
            return None, JsonResponse({'status': 'error', 'message': '集合名称不能为空'}, status=400)
    elif name is not None and not (isinstance(name, str) and name.strip()):
        return None, JsonResponse({'status': 'error', 'message': '集合名称不能为空'}, status=400)

    fields = {}
    if name is not None:
        fields['name'] = name.strip()[:COLLECTION_NAME_MAX]
    if 'icon' in data:
        fields['icon'] = str(data.get('icon') or '').strip()[:50]
    if 'order' in data:
        raw_order = data.get('order')
        if raw_order is None:
            fields['order'] = None
        else:
            try:
                fields['order'] = int(raw_order)
            except (TypeError, ValueError):
                return None, JsonResponse({'status': 'error', 'message': 'order 必须是整数'}, status=400)
    if 'rules' in data:
        rules = data.get('rules')
        if not isinstance(rules, dict):
            return None, JsonResponse({'status': 'error', 'message': 'rules 必须是对象'}, status=400)
        try:
            smart_rules.validate_rules(rules)
        except ValueError as exc:
            return None, JsonResponse({'status': 'error', 'message': str(exc)}, status=400)
        fields['rules'] = rules
    return fields, None


@owner_only
@require_http_methods(['GET', 'POST'])
def api_nav_collection_list(request):
    if request.method == 'POST':
        data, err = _json_body(request)
        if err:
            return err
        fields, err = _validate_collection_payload(data, partial=False)
        if err:
            return err
        col = NavSmartCollection.objects.create(**fields)
        return JsonResponse({'status': 'ok', 'collection': _collection_payload(col)}, status=201)

    cols = NavSmartCollection.objects.all()
    return JsonResponse({'status': 'ok',
                         'collections': [_collection_payload(c) for c in cols]})


@owner_only
@require_http_methods(['GET', 'PATCH', 'PUT', 'DELETE'])
def api_nav_collection_detail(request, pk):
    col = NavSmartCollection.objects.filter(id=pk).first()
    if not col:
        return JsonResponse({'status': 'error', 'message': '集合未找到'}, status=404)

    if request.method == 'GET':
        return JsonResponse({'status': 'ok', 'collection': _collection_payload(col)})

    if request.method == 'DELETE':
        col.delete()
        return JsonResponse({'status': 'ok'})

    data, err = _json_body(request)
    if err:
        return err
    fields, err = _validate_collection_payload(data, partial=request.method == 'PATCH')
    if err:
        return err
    for key, value in fields.items():
        setattr(col, key, value)
    if fields:
        col.save(update_fields=list(fields.keys()))
    return JsonResponse({'status': 'ok', 'collection': _collection_payload(col)})


@owner_only
@require_http_methods(['GET'])
def api_nav_collection_sites(request, pk):
    col = NavSmartCollection.objects.filter(id=pk).first()
    if not col:
        return JsonResponse({'status': 'error', 'message': '集合未找到'}, status=404)
    all_sites = [_rule_site_dict(s) for s in NavSite.objects.all()]
    try:
        sites = smart_rules.filter_sites(all_sites, col.rules or {})
    except ValueError as exc:
        return JsonResponse({'status': 'error', 'message': str(exc)}, status=400)
    return JsonResponse({'status': 'ok', 'total': len(sites), 'sites': sites})


@owner_only
@require_http_methods(['POST'])
def api_nav_collection_preview(request):
    data, err = _json_body(request)
    if err:
        return err
    rules = data.get('rules')
    if not isinstance(rules, dict):
        return JsonResponse({'status': 'error', 'message': 'rules 必须是对象'}, status=400)
    try:
        smart_rules.validate_rules(rules)
    except ValueError as exc:
        return JsonResponse({'status': 'error', 'message': str(exc)}, status=400)
    all_sites = [_rule_site_dict(s) for s in NavSite.objects.all()]
    sites = smart_rules.filter_sites(all_sites, rules)
    return JsonResponse({'status': 'ok', 'total': len(sites), 'sites': sites})
