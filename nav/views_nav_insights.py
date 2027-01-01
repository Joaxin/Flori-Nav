# nav/views_nav_insights.py
"""目录架构体检与寻花周报只读 API（2026-12-31）。"""

from django.http import JsonResponse
from django.views.decorators.http import require_http_methods

from .insights import build_directory_audit, build_weekly_report
from .views_nav_base import owner_only


@require_http_methods(['GET'])
@owner_only
def api_nav_directory_audit(request):
    return JsonResponse({'status': 'ok', 'report': build_directory_audit()})


@require_http_methods(['GET'])
@owner_only
def api_nav_weekly_report(request):
    days = request.GET.get('days') or 7
    return JsonResponse({'status': 'ok', 'report': build_weekly_report(days=days)})
