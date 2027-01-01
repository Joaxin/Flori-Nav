# nav/views_nav_tools.py
"""在线工具 CRUD、PWA manifest / Service Worker(2026-11-07 从 nav/views.py 按域拆出)。

公共常量与站点字段工具在 `views_nav_base`;`views.py` 只是回填门面。
"""

from .views_nav_base import (NAV_META_READ_MAX, NAV_URL_MAX, _json_body, _normalize_nav_url,
                             _parse_tool_meta, logger, owner_only)
from django.views.decorators.http import require_POST, require_http_methods

from .models import NavTool
from django.db import IntegrityError
from django.http import HttpResponse, HttpResponseRedirect, JsonResponse
from django.shortcuts import get_object_or_404
from django.urls import reverse
from urllib.parse import urlencode
import json
import re
import uuid


NAV_TOOL_MAX_BYTES = 2 * 1024 * 1024  # 2MB,单文件小工具足够


_HTML_TAG_RE = re.compile(r'<[a-zA-Z]')


def _nav_tool_sanitize_text(raw_bytes):
    """校验上传内容是文本 HTML,返回解码文本;不合法返回 None。"""
    if len(raw_bytes) > NAV_TOOL_MAX_BYTES:
        return None
    for encoding in ('utf-8-sig', 'gbk'):
        try:
            text = raw_bytes.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    else:
        return None
    if not _HTML_TAG_RE.search(text):
        return None
    return text


@require_POST
@owner_only
def nav_tool_upload(request):
    file = request.FILES.get('tool_file')
    if not file:
        return JsonResponse({'status': 'error', 'message': '未找到上传的文件'}, status=400)
    if not file.name.lower().endswith(('.html', '.htm')):
        return JsonResponse({'status': 'error', 'message': '只支持 .html / .htm 单文件工具'}, status=400)
    if file.size > NAV_TOOL_MAX_BYTES:
        return JsonResponse({'status': 'error',
                             'message': f'文件超过 {NAV_TOOL_MAX_BYTES // 1024 // 1024}MB 上限'}, status=400)
    content = file.read()
    text = _nav_tool_sanitize_text(content)
    if text is None:
        return JsonResponse({'status': 'error', 'message': '内容不是有效的文本 HTML'}, status=400)
    # 统一转 UTF-8 落盘:GBK 上传直接存原字节时 nav_tool_open 按 UTF-8 解会乱码
    content = text.encode('utf-8')
    if len(content) > NAV_TOOL_MAX_BYTES:
        return JsonResponse({'status': 'error',
                             'message': f'文件超过 {NAV_TOOL_MAX_BYTES // 1024 // 1024}MB 上限'}, status=400)
    meta = _parse_tool_meta(content[:NAV_META_READ_MAX])
    name = (request.POST.get('name') or '').strip()[:100] or meta['title'] or file.name
    if NavTool.objects.filter(name=name).exists():
        # 与 nav_tool_edit 同一条规则:导入按名称 upsert,本机重名的两个工具换机时会被塌缩成一个
        return JsonResponse({'status': 'error',
                             'message': f'已有同名工具「{name}」,请改个名字再上传'}, status=400)
    category = (request.POST.get('category') or '').strip()[:50] or '我的工具'
    description = (request.POST.get('description') or '').strip()[:200] or meta['description']
    tool = NavTool(name=name, category=category, description=description,
                   favicon=meta['favicon'],
                   original_filename=file.name[:200], size=len(content))
    from django.core.files.base import ContentFile
    try:
        tool.file.save(f'{uuid.uuid4().hex}.html', ContentFile(content), save=True)
    except OSError as exc:
        # 只读文件系统(Serverless)下 FileField 落盘会抛 OSError,明确提示而不是 500。
        logger.warning('工具文件写入失败(部署目录可能只读):%s', exc)
        return JsonResponse({'status': 'error',
                             'message': '当前部署为只读文件系统,无法保存上传的工具文件'},
                            status=503)
    except IntegrityError:
        # exists() 与 INSERT 之间被并发上传同名工具:唯一约束兜底,别 500 也别留孤儿文件
        try:
            tool.file.delete(save=False)
        except Exception:
            pass
        return JsonResponse({'status': 'error',
                             'message': f'已有同名工具「{name}」,请改个名字再上传'}, status=400)
    return JsonResponse({'status': 'ok', 'id': tool.id})


@require_POST
@owner_only
def nav_tool_edit(request):
    """改工具的名称/大类/简介(不碰文件与 pk):托管页 URL 不变,工具自己存在
    localStorage 里的数据不会因为"重命名"而丢。"""
    data, err = _json_body(request)
    if err:
        return err
    try:
        pk = int(data.get('id'))
    except (TypeError, ValueError):
        return JsonResponse({'status': 'error', 'message': '无效 id'}, status=400)
    tool = NavTool.objects.filter(pk=pk).first()
    if not tool:
        return JsonResponse({'status': 'error', 'message': '条目未找到'}, status=404)
    name = (data.get('name') or '').strip()[:100]
    if not name:
        return JsonResponse({'status': 'error', 'message': '名称不能为空'}, status=400)
    if NavTool.objects.filter(name=name).exclude(pk=pk).exists():
        # 导入按名称 upsert,重名会让两份工具在换机时合并
        return JsonResponse({'status': 'error', 'message': '已有同名工具'}, status=400)
    tool.name = name
    tool.category = (data.get('category') or '').strip()[:50] or '我的工具'
    tool.description = (data.get('description') or '').strip()[:200]
    try:
        tool.save(update_fields=['name', 'category', 'description'])
    except IntegrityError:
        return JsonResponse({'status': 'error', 'message': '已有同名工具'}, status=400)
    return JsonResponse({'status': 'ok', 'id': tool.id})


@require_http_methods(["GET"])
@owner_only
def nav_tool_open(request, pk):
    """读取托管的 HTML 文件直接返回。配了写令牌时只有主人能打开托管工具。"""
    tool = get_object_or_404(NavTool, pk=pk)
    try:
        with tool.file.open('rb') as f:
            content = f.read()
    except (FileNotFoundError, OSError, ValueError):
        return HttpResponse('工具文件已丢失,请删除后重新上传。', status=410, content_type='text/plain; charset=utf-8')
    if isinstance(content, str):
        text = content
    else:
        try:
            text = content.decode('utf-8-sig')
        except UnicodeDecodeError:
            text = content.decode('gbk', errors='replace')
    response = HttpResponse(text, content_type='text/html; charset=utf-8')
    response['Cache-Control'] = 'no-store'
    # 托管 HTML 必须 sandbox 成不透明源：脚本可跑但读不到本站 cookie/localStorage、发不出带凭据的同源请求。
    # ⚠️ 不能加 allow-same-origin；也不加 default-src（否则会拦掉工具引用的 CDN 库）。
    response['Content-Security-Policy'] = (
        'sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads'
    )
    return response


@require_POST
@owner_only
def nav_tool_delete(request):
    data, err = _json_body(request)
    if err:
        return err
    try:
        pk = int(data.get('id'))
    except (TypeError, ValueError):
        return JsonResponse({'status': 'error', 'message': '无效 id'}, status=400)
    tool = NavTool.objects.filter(id=pk).first()
    if not tool:
        return JsonResponse({'status': 'error', 'message': '工具未找到'}, status=404)
    try:
        tool.file.delete(save=False)
    except Exception as exc:   # 文件已丢也要能删掉记录,但残留得留痕
        logger.warning('删除工具文件失败(id=%s):%s', pk, exc)
    tool.delete()
    return JsonResponse({'status': 'ok'})


@require_http_methods(["GET"])
def nav_manifest(request):
    """PWA manifest:启动页指向导航页,scope 限导航目录,图标用下面的 SVG 视图。"""
    start = reverse('nav_sites')
    from .brand import BRAND_NAME, BRAND_ZHU

    from django.templatetags.static import static

    # 2026-12-22:PNG 图标换成满幅砖红新版(scripts/build_pwa_icons.py),带 ?v= 让浏览器/CDN 不再吃旧图
    from config.context_processors import static_version
    _v = static_version(request).get('static_version') or ''
    _q = f'?v={_v}' if _v else ''

    def _png(name):
        return f"{static('img/' + name)}{_q}"

    manifest = {
        'name': BRAND_NAME,
        'short_name': BRAND_NAME,
        'start_url': start,
        'scope': start if start.endswith('/') else start.rsplit('/', 1)[0] + '/',
        'display': 'standalone',
        # PWA 分享目标（2026-12-31）：手机系统分享菜单选「寻花集」→ GET /nav/share/ → 预填添加弹窗
        'share_target': {
            'action': reverse('nav_share'),
            'method': 'GET',
            'enctype': 'application/x-www-form-urlencoded',
            'params': {'title': 'title', 'text': 'text', 'url': 'url'},
        },
        # 2026-12-21 启动页状态栏对比度修复：background_color 与 theme_color 同用品牌砖红。
        # 之前 background_color 是近白 #f8f9fa、theme_color 是砖红，安卓启动窗口可能出现
        # 白底 + 白色状态栏图标的组合（时间/信号/电量几乎隐形），两色统一后白图标压在砖红上清晰可见。
        'background_color': BRAND_ZHU,
        'theme_color': BRAND_ZHU,
        'icons': [
            {'src': reverse('nav_pwa_icon'), 'sizes': 'any',
             'type': 'image/svg+xml', 'purpose': 'any'},
            {'src': _png('pwa-192.png'), 'sizes': '192x192',
             'type': 'image/png', 'purpose': 'any'},
            {'src': _png('pwa-512.png'), 'sizes': '512x512',
             'type': 'image/png', 'purpose': 'any'},
            {'src': _png('pwa-maskable-512.png'), 'sizes': '512x512',
             'type': 'image/png', 'purpose': 'maskable'},
        ],
    }
    return HttpResponse(json.dumps(manifest, ensure_ascii=False),
                        content_type='application/manifest+json')


@require_http_methods(["GET"])
def nav_pwa_icon(request):
    """站点 / PWA 图标(2026-11-14):寻花集的朱印。

    与顶栏 mark 共用 nav.brand 里的同一份 SVG —— 之前这里是一枚紫底指南针,
    改名"寻花集"之后标签页图标和字标对不上。
    ?s=1 返回小尺寸版(标签页 16px 用),默认返回 512 版(PWA / manifest 用)。
    """
    from .brand import BRAND_MARK_SMALL_SVG, BRAND_MARK_SVG

    svg = BRAND_MARK_SMALL_SVG if request.GET.get('s') == '1' else BRAND_MARK_SVG
    return HttpResponse(str(svg), content_type='image/svg+xml')


@require_http_methods(["GET"])
def nav_sw(request):
    """极简 service worker:只缓存 /static/ 静态资源,动态页面与接口一律走网络。"""
    js = """
const CACHE = 'pinsflora-nav-v3';
const CACHE_MAX = 300;
self.addEventListener('install', (e) => { self.skipWaiting(); });
self.addEventListener('activate', (e) => {
    e.waitUntil((async () => {
        // 清掉旧版本缓存,避免换 CACHE 名后旧缓存永占空间
        const names = await caches.keys();
        await Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n)));
        await self.clients.claim();
    })());
});
self.addEventListener('fetch', (e) => {
    const req = e.request;
    if (req.method !== 'GET') return;
    const url = new URL(req.url);
    if (url.origin !== location.origin) return;
    // 只缓存静态资源: /nav/ 主人页、/nav/tools/ 工具 HTML 都是带权限/个人内容的动态页面,
    // 缓存后退出主人态或令牌变化可能从旧缓存里读到上一份页面;API 也不缓存。
    if (!url.pathname.startsWith('/static/')) return;
    if (req.headers.get('range')) return;          // 分段请求(音视频)缓存会坏
    e.respondWith(
        fetch(req).then((resp) => {
            if (resp.ok && resp.type === 'basic') {
                const copy = resp.clone();
                caches.open(CACHE).then(async (c) => {
                    await c.put(req, copy);
                    // 缓存上限:超出删最旧的,防止无限增长
                    const keys = await c.keys();
                    for (let i = 0; i < keys.length - CACHE_MAX; i++) await c.delete(keys[i]);
                });
            }
            return resp;
        }).catch(() => caches.match(req))
    );
});
""".strip()
    return HttpResponse(js, content_type='application/javascript')



@require_http_methods(['GET'])
def nav_share(request):
    """PWA share_target 落点（2026-12-31）：把系统分享的标题/链接转成 /nav/?add=1 预填参数。

    只接受 http(s)；分享文本里没有 url 参数时从 text 里提取第一个链接；
    非法 scheme / 没带链接就只回首页，不把任意字符串塞进地址栏。"""
    title = (request.GET.get('title') or '').strip()[:120]
    text = (request.GET.get('text') or '').strip()
    raw_url = (request.GET.get('url') or '').strip()
    if not raw_url and text:
        m = re.search(r'https?://\S+', text)
        if m:
            raw_url = m.group(0)
    url = _normalize_nav_url(raw_url)[:NAV_URL_MAX] if raw_url else ''
    target = reverse('nav_sites')
    if not url:
        return HttpResponseRedirect(target)
    query = {'add': '1', 'url': url}
    if title:
        query['name'] = title
    desc = re.sub(r'https?://\S+', '', text).strip()[:300] if text else ''
    if desc:
        query['desc'] = desc
    return HttpResponseRedirect(target + '?' + urlencode(query))
