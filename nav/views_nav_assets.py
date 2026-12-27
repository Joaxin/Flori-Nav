# nav/views_nav_assets.py
"""favicon 本地化、Bing 背景、图标上传(2026-11-07 从 nav/views.py 按域拆出)。

公共常量与站点字段工具在 `views_nav_base`;`views.py` 只是回填门面。
"""

from .views_nav_base import _NAV_META_UA, _guard_public_url, _json_body, _read_response_capped, _safe_get, logger
from django.views.decorators.http import require_POST, require_http_methods

from .models import NavSite
from django.conf import settings
from django.http import HttpResponse, JsonResponse
import re
import requests
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed
from urllib.parse import urlparse


NAV_FAVICON_MAX_BYTES = 512 * 1024   # 图标本地化单张上限,防超大文件写盘
NAV_BING_RAW_MAX = 8 * 1024 * 1024
NAV_ICON_UPLOAD_MAX = 300 * 1024


def _localize_one_favicon(url, proxy, ext_map, dest):
    """下载一张图标并落盘；不碰数据库，供线程池并行调用。返回 (本地路径, 错误)。"""
    try:
        with _safe_get(url, timeout=6, headers={'User-Agent': _NAV_META_UA},
                       stream=True, proxies={'http': proxy, 'https': proxy} if proxy else None) as r:
            if r.status_code != 200:
                return None, 'HTTP %s' % r.status_code
            ctype = (r.headers.get('Content-Type') or '').split(';')[0].strip().lower()
            if not ctype.startswith('image/'):
                return None, '非图片: ' + ctype
            ext = ext_map.get(ctype, '.png')
            buf, too_big = bytearray(), False
            for chunk in r.iter_content(chunk_size=8192):
                buf.extend(chunk)
                if len(buf) > NAV_FAVICON_MAX_BYTES:
                    too_big = True
                    break
        if too_big or not buf:
            return None, '空图或超过 %d 字节' % NAV_FAVICON_MAX_BYTES
    except Exception as exc:
        return None, str(exc)
    name = 'fav_' + uuid.uuid4().hex + ext
    try:
        dest.mkdir(parents=True, exist_ok=True)
        (dest / name).write_bytes(bytes(buf))
    except OSError as exc:
        return None, '落盘失败: ' + str(exc)
    return '/nav-fav/' + name, None


@require_POST
def api_nav_favicon_localize(request):
    """一键图标本地化:把全站热链图标下载到本机(默认不本地化,此按钮手动触发)。
    失败/超时/超大的保持热链;已是本地路径或 data: 的跳过;上限 200 个、单张 ≤512KB、
    相同图标 URL 只下载一次;支持代理(与测活同一出口,被墙站图标才能抓到)。

    2026-12-02:先按图标 URL 去重，再用 8 路线程池并发下载（原来 200 张串行，
    单张 6 秒超时叠起来能拖到几十分钟）。下载线程只读网络/写文件，不碰 ORM；
    回主线程后按本地路径批量更新站点 favicon。
    """
    from pathlib import Path
    data, err = _json_body(request)
    if err:
        return err
    proxy = (data.get('proxy') or '').strip()[:200]
    if proxy and not proxy.startswith(('http://', 'https://', 'socks5://', 'socks5h://')):
        proxy = 'http://' + proxy
    done, failed, skipped = 0, 0, 0
    ext_map = {'image/png': '.png', 'image/jpeg': '.jpg', 'image/x-icon': '.ico',
               'image/vnd.microsoft.icon': '.ico', 'image/svg+xml': '.svg', 'image/webp': '.webp'}
    rows = list(NavSite.objects.exclude(favicon__startswith='/nav-fav/')
                .exclude(favicon__startswith='data:')
                .order_by('id')
                .values('id', 'url', 'favicon')[:200])
    dest = Path(settings.MEDIA_ROOT) / 'nav_favicons'

    # 同一图标 URL 只下载一次；同一 URL 的多个站点共享结果
    url_jobs = {}
    for row in rows:
        raw_fav = (row['favicon'] or '').strip()
        if raw_fav.startswith(('http://', 'https://')):
            url = raw_fav
        elif raw_fav.startswith(('/nav-fav/', 'data:')):
            skipped += 1
            continue
        else:
            host = urlparse(row['url'] or '').hostname
            if not host:
                skipped += 1
                continue
            # 空 favicon 的站点卡片走 favicon.im 兜底,不抓回本机就会每次开页都打外网
            url = 'https://favicon.im/' + host
        try:
            _guard_public_url(url)   # 图标地址来自站点数据,同样可能指向内网(SSRF)
        except ValueError as exc:
            logger.debug('图标本地化跳过(地址被拒) %s:%s', url, exc)
            failed += 1
            continue
        url_jobs.setdefault(url, []).append(row['id'])

    by_path = {}
    if url_jobs:
        with ThreadPoolExecutor(max_workers=min(8, len(url_jobs))) as pool:
            futures = {pool.submit(_localize_one_favicon, url, proxy, ext_map, dest): (url, ids)
                       for url, ids in url_jobs.items()}
            for fut in as_completed(futures):
                url, ids = futures[fut]
                try:
                    local_path, _err = fut.result()
                except Exception as exc:
                    logger.debug('图标本地化异常 %s:%s', url, exc)
                    local_path = None
                if not local_path:
                    failed += len(ids)
                    continue
                done += len(ids)
                by_path.setdefault(local_path, []).extend(ids)
    for path, ids in by_path.items():
        NavSite.objects.filter(id__in=ids).update(favicon=path)
    if by_path:
        from .signals import schedule_snapshot_refresh
        schedule_snapshot_refresh()   # .update() 不发 post_save,但 favicon 在公开快照里
    return JsonResponse({'status': 'ok', 'done': done, 'failed': failed, 'skipped': skipped,
                         'remaining': NavSite.objects.exclude(favicon__startswith='/nav-fav/')
                         .exclude(favicon__startswith='data:').count()})


def _bing_bg_meta():
    """必应每日壁纸元数据(不经过 HttpResponse/JSON 二次解析),供两个端点共用。"""
    from django.core.cache import cache
    key = 'nav_bing_bg_v1'
    payload = cache.get(key)
    if payload:
        return payload
    try:
        r = requests.get('https://cn.bing.com/HPImageArchive.aspx?format=js&idx=0&n=1',
                         timeout=8, headers={'User-Agent': _NAV_META_UA})
        base = r.json()['images'][0]
        url = 'https://cn.bing.com' + base['urlbase'].replace('_UHD', '') + '_1920x1080.jpg'
        payload = {'status': 'ok', 'url': url, 'copyright': base.get('copyright', '')}
        cache.set(key, payload, 60 * 60 * 6)
        return payload
    except Exception as exc:   # 壁纸是锦上添花:接口变动/断网不该在日志里留白
        logger.debug('必应壁纸获取失败:%s', exc)
        return {'status': 'error', 'message': f'必应壁纸获取失败(网络或接口变动):{exc}'}


@require_http_methods(["GET"])
def api_nav_bing_bg(request):
    """必应每日壁纸:服务端取 HPImageArchive(规避浏览器 CORS),返回可直接热链的 1080p 图址。"""
    payload = _bing_bg_meta()
    if payload.get('status') != 'ok':
        return JsonResponse(payload, status=502)
    return JsonResponse(payload)


@require_http_methods(["GET"])
def api_nav_bing_bg_raw(request):
    """必应壁纸原图代理:同源输出图片字节,前端 canvas 取色不被跨域污染。"""
    from django.core.cache import cache
    import hashlib
    meta = _bing_bg_meta()
    if meta.get('status') != 'ok':
        return JsonResponse({'status': 'error',
                             'message': meta.get('message', '获取失败')}, status=502)
    # 缓存键跟当期必应图址走:元数据缓存 6h、原图 1h,跨过边界时老原图会落后于新图址,
    # 前端取到的色板与屏幕上的必应壁纸对不上(2026-12-16)
    key = 'nav_bing_bg_raw_v2_' + hashlib.md5(meta['url'].encode()).hexdigest()
    data = cache.get(key)
    if not data:
        try:
            # 壁纸地址来自外部 JSON:逐跳校验,别让它 302 到内网
            r = _safe_get(meta['url'], timeout=12, headers={'User-Agent': _NAV_META_UA}, stream=True)
            r.raise_for_status()
            # 多读 1 字节用于判断是否超过上限;流式截断,不把几十 MB 原图整包读进内存
            data = _read_response_capped(r, NAV_BING_RAW_MAX + 1)
            if not data or len(data) > NAV_BING_RAW_MAX:
                raise ValueError('图片大小异常')
        except Exception as exc:
            logger.debug('必应壁纸原图获取失败:%s', exc)
            return JsonResponse({'status': 'error',
                                 'message': f'必应壁纸原图获取失败:{exc}'}, status=502)
        cache.set(key, data, 60 * 60)
    return HttpResponse(data, content_type='image/jpeg',
                        headers={'Cache-Control': 'public, max-age=3600'})


@require_POST
def api_nav_icon_upload(request):
    """本地图标上传:存 nav_favicons/(复用 nav_favicon_file 严格校验服务),≤300KB,内容 md5 命名去重。"""
    f = request.FILES.get('file')
    if not f:
        return JsonResponse({'status': 'error', 'message': '没有文件'}, status=400)
    if f.size > NAV_ICON_UPLOAD_MAX:
        return JsonResponse({'status': 'error', 'message': '图片请小于 300KB'}, status=400)
    # Content-Type 可能带参数(如 image/png; charset=binary),先去掉 ; 参数再匹配
    raw_ctype = (f.content_type or '').split(';', 1)[0].strip().lower()
    ext = {'png': 'png', 'jpeg': 'jpg', 'jpg': 'jpg', 'webp': 'webp', 'svg+xml': 'svg',
           'svg': 'svg', 'x-icon': 'ico', 'vnd.microsoft.icon': 'ico'}.get(
              raw_ctype.split('/')[-1], '')
    if not ext:
        return JsonResponse({'status': 'error', 'message': '仅支持 png/jpg/webp/svg/ico'}, status=400)
    import hashlib
    from pathlib import Path
    from django.conf import settings as dj_settings
    data = f.read()
    name = 'fav_' + hashlib.md5(data).hexdigest() + '.' + ext
    d = Path(dj_settings.MEDIA_ROOT) / 'nav_favicons'
    try:
        d.mkdir(parents=True, exist_ok=True)
        (d / name).write_bytes(data)
    except OSError as exc:
        # Serverless 部署目录只读:写不进去就明确报"用外链图标",不要 500。
        logger.warning('本地图标写入失败(部署目录可能只读):%s', exc)
        return JsonResponse({'status': 'error',
                             'message': '当前部署为只读文件系统,无法保存本地图标,请改用外链图标地址'},
                            status=503)
    return JsonResponse({'status': 'ok', 'url': f'/nav-fav/{name}'})


@require_http_methods(["GET"])
def nav_favicon_file(request, name):
    """提供本地化的站点图标(仅允许本工具生成的文件名,防路径穿越)。"""
    from pathlib import Path
    if not re.fullmatch(r'fav_[0-9a-f]{32}\.(?:png|jpg|ico|svg|webp)', name):
        return HttpResponse('无效文件名', status=404, content_type='text/plain')
    fp = Path(settings.MEDIA_ROOT) / 'nav_favicons' / name
    if not fp.exists():
        return HttpResponse('图标文件不存在', status=404, content_type='text/plain')
    ctype = {'png': 'image/png', 'jpg': 'image/jpeg', 'ico': 'image/x-icon',
             'svg': 'image/svg+xml', 'webp': 'image/webp'}[name.rsplit('.', 1)[1]]
    resp = HttpResponse(fp.read_bytes(), content_type=ctype)
    # SVG 可内嵌脚本:加 sandbox 隔离源,防同源执行(本地图标目录可能存外部抓来的 SVG)
    if ctype == 'image/svg+xml':
        resp['Content-Security-Policy'] = "sandbox; default-src 'none'; style-src 'unsafe-inline'"
    resp['Cache-Control'] = 'public, max-age=604800'
    return resp

