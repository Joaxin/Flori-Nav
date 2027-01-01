# config/middleware.py
"""可选写接口令牌(2026-11-12)。

`nav` 的写接口本来没有登录体系(本地自用工具)。这里给一个"开关式"的最低成本防线:
配了 `NAV_WRITE_TOKEN` 就要求所有写请求带令牌,不配就完全放行 —— 本地开发、现有
342 项测试、Vercel 预览都不受影响,只有公网部署想收紧时才设环境变量。

设计取舍:
- 只管 `/api/nav/` 前缀 + 写方法;GET/HEAD/OPTIONS 永远放行,浏览页面不受影响。
- 令牌来源二选一:请求头 `X-Nav-Write-Token`(推荐)或 cookie `nav_token`。
  cookie 靠 `?nav_token=xxx` 访问任意路径时写入一次,之后浏览器自动带 —— 但查询串
  会进历史/Referer/日志,所以它只当"首次引导",日常请用请求头。
- cookie 是 HttpOnly + (HTTPS 时) Secure:前端从不读它,只有中间件自己用。
"""

import hmac
import json
import logging
import os
import time
from pathlib import Path
from urllib.parse import quote

from django.conf import settings
from django.http import HttpResponseRedirect, JsonResponse

logger = logging.getLogger('nav')


NAV_WRITE_TOKEN_ENV = 'NAV_WRITE_TOKEN'   # 令牌环境变量名(空/未设 = 不启用)

NAV_WRITE_TOKEN_HEADER = 'X-Nav-Write-Token'

NAV_WRITE_TOKEN_COOKIE = 'nav_token'

NAV_WRITE_TOKEN_QUERY = 'nav_token'

NAV_WRITE_METHODS = ('POST', 'PUT', 'PATCH', 'DELETE')

NAV_WRITE_PATH_PREFIX = '/api/nav/'

# 2026-11-24:只读型抓取豁免 —— 游客端给本机书签点「识别标题/图标」时也要用这个端点。
# 它不写库,且视图自带 @require_POST + _guard_public_url / _safe_get(挡内网与 302 内网),
# 不放开的话游客只能手填标题/图标。
NAV_WRITE_EXEMPT_PATHS = ('/api/nav/fetch-meta/',)

NAV_WRITE_TOKEN_MAX_AGE = 30 * 24 * 3600   # 浏览器里记 30 天,省得每次开机都要重设

WRITE_OPEN_WARNED = [False]   # 只在进程内提醒一次,避免每个请求刷一条日志


def _token_eq(a, b):
    """常量时间比较;encode 成 bytes 是为了兼容含非 ASCII 的令牌。"""
    return hmac.compare_digest(str(a).encode('utf-8'), str(b).encode('utf-8'))


def _nav_write_token():
    """当前配置的写令牌;空串表示未启用(每次请求现读,改环境变量不必重启进程)。"""
    return (os.environ.get(NAV_WRITE_TOKEN_ENV) or '').strip()


def _request_write_token(request):
    """从请求里提取候选令牌：header / cookie / query / Authorization: Bearer。

    Bearer 为 REST 调用方的兼容入口;常量时间比较仍交给 `_token_eq`。
    """
    supplied = (request.headers.get(NAV_WRITE_TOKEN_HEADER)
                or request.COOKIES.get(NAV_WRITE_TOKEN_COOKIE)
                or request.GET.get(NAV_WRITE_TOKEN_QUERY) or '')
    if not supplied:
        auth = request.headers.get('Authorization') or ''
        if auth[:7].lower() == 'bearer ':
            supplied = auth[7:].strip()
    return supplied.strip()


class WriteTokenMiddleware:
    """配置了 NAV_WRITE_TOKEN 时,校验 /api/nav/ 下写请求的令牌。"""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        token = _nav_write_token()
        if not token:                      # 未配置:本地/预览环境完全无感
            if not settings.DEBUG and not WRITE_OPEN_WARNED[0]:
                # 公网 + 未配置令牌 = 任何访客都能改数据。不阻断(会锁死既有部署),
                # 但必须在日志里留一条,免得"忘了配"一直没人发现。
                WRITE_OPEN_WARNED[0] = True
                logger.warning('NAV_WRITE_TOKEN 未配置:所有写接口对公网开放,'
                               '建议在环境变量里设置一个长随机串')
            return self.get_response(request)

        # ?nav_token=xxx:任意路径访问都行,值对就写 cookie 然后照常处理该请求。
        # 放在写校验之前判断,所以"带 ?nav_token= 的写请求"也能一次通过并记住令牌。
        # ⚠️ 令牌会进浏览器历史/Referer/日志,只用于首次引导;日常请走请求头。
        query_token = request.GET.get(NAV_WRITE_TOKEN_QUERY)
        if query_token is not None and _token_eq(query_token, token):
            if request.method in ('GET', 'HEAD'):
                # 写 cookie 后 302 去掉查询串里的令牌,不让它留在历史/Referer/日志里。
                # 其余查询参数原样保留;写请求照旧直接处理(带 ?nav_token= 的写请求也能一次通过)。
                params = request.GET.copy()
                params.pop(NAV_WRITE_TOKEN_QUERY, None)
                clean = request.path
                qs = params.urlencode()
                if qs:
                    clean += '?' + qs
                response = HttpResponseRedirect(clean)
            else:
                response = self.get_response(request)
            response.set_cookie(NAV_WRITE_TOKEN_COOKIE, token,
                                max_age=NAV_WRITE_TOKEN_MAX_AGE,
                                httponly=True,          # 前端从不读它(只给中间件自己用)
                                secure=request.is_secure(),
                                samesite='Lax')
            return response

        if (request.method in NAV_WRITE_METHODS
                and request.path.startswith(NAV_WRITE_PATH_PREFIX)
                and request.path not in NAV_WRITE_EXEMPT_PATHS):
            supplied = _request_write_token(request)
            # 常量时间比较:避免按字节猜令牌
            if not _token_eq(supplied, token):
                return JsonResponse({'status': 'error', 'message': '未授权'}, status=403)
        return self.get_response(request)


# ============================================================
# 访客准入答题(2026-11-25)
# ============================================================
#
# 为什么中间件读快照而不是查库:访客页有"零数据库查询"契约
# (tests_nav_guest.test_guest_page_is_readonly_and_zero_queries),中间件每请求查库会直接破掉它。
# 题目/提示/一个不可逆的 key 由 export_nav_public 写进 nav-public.json;答案只留在库里。
#
# 换题或改答案 → key 变 → 老通行 cookie 立刻失效,不用手动清。
# 未配置(快照里 gate.enabled=false)→ 完全放行,本地开发无感。

NAV_QUIZ_COOKIE = 'nav_gate_pass'
NAV_QUIZ_MAX_AGE = 30 * 24 * 3600
NAV_QUIZ_PATH = '/nav/quiz/'
NAV_GATE_PREFIXES = ('/nav/', '/api/nav/')
# PWA 静态入口必须免检:浏览器装到主屏、拉 manifest / 图标时不会带答题 cookie,
# 被 302 到答题页会导致图标与 manifest 解析失败。
NAV_QUIZ_EXEMPT_PATHS = ('/nav/quiz/', '/nav/login/', '/nav/logout/',
                         '/nav/manifest.webmanifest', '/nav/icon.svg')
NAV_QUIZ_FAIL_WINDOW = 60          # 同一 IP 60 秒最多错 8 次,挡脚本穷举
NAV_QUIZ_FAIL_MAX = 8
NAV_LOGIN_FAIL_WINDOW = 300        # 主人令牌登录:同一 IP 5 分钟最多错 10 次
NAV_LOGIN_FAIL_MAX = 10

NAV_GATE_CACHE_SECONDS = 120       # 进程内缓存:后台改完最多 2 分钟在整个实例组里生效

_GATE_CACHE = {'ts': 0.0, 'gate': {}}
# 限流计数主存储在 NavRateLimit（多实例 Serverless 共用）；下面是有界进程内兜底，
# 仅数据库不可用/未迁移时启用，按 scope:ip 存时间戳并限制键数，避免随机 IP 扫爆内存。
_RATE_MEMORY = {}
_RATE_MEMORY_MAX = 1024
_RATE_LAST_DB_PRUNE = [0.0]


def reset_gate_cache():
    """配置保存后调一次:本实例立刻按新配置判定,不用等缓存过期。"""
    _GATE_CACHE['ts'] = 0.0
    _GATE_CACHE['gate'] = {}


def public_gate():
    """当前访客准入配置(题目/提示/key)。

    读数据库,不读公开快照:Vercel 部署目录只读,后台改完题写不进快照,
    读快照会出现"保存了但不生效"。代价是每个实例首个请求多一条极小的查询,
    之后走进程内缓存;库不可用/未迁移时按"未启用"处理,绝不把整站锁死。
    """
    now = time.monotonic()
    if _GATE_CACHE['ts'] and now - _GATE_CACHE['ts'] < NAV_GATE_CACHE_SECONDS:
        return dict(_GATE_CACHE['gate'])
    gate = {}
    try:
        from nav.management.commands.export_nav_public import gate_payload
        from nav.models import NavPublicConfig
        gate = gate_payload(NavPublicConfig.current())
    except Exception as exc:            # 未迁移/库没连上:当未启用,别锁站
        logger.warning('读取访客准入配置失败,按未启用处理:%s', exc)
        gate = {}
    _GATE_CACHE.update({'ts': now, 'gate': gate})
    return dict(gate)


def quiz_pass_token(key):
    """通行 cookie 的值:拿快照里的 key 再做一次 HMAC,伪造不出。"""
    return hmac.new((settings.SECRET_KEY or '').encode('utf-8'),
                    ('nav-quiz-pass:' + str(key or '')).encode('utf-8'), 'sha256').hexdigest()[:24]


def quiz_pass_valid(request, key):
    value = request.COOKIES.get(NAV_QUIZ_COOKIE, '')
    return bool(value and key) and hmac.compare_digest(value, quiz_pass_token(key))


def _trust_proxy_headers():
    """只有部署在可信反代(Vercel)或显式打开 NAV_TRUST_PROXY 时才采信 XFF。"""
    raw = os.environ.get('NAV_TRUST_PROXY')
    if raw is not None and raw.strip() != '':
        return raw.strip().lower() in ('1', 'true', 'yes', 'on')
    return bool(os.environ.get('VERCEL'))


def _client_ip(request):
    remote = request.META.get('REMOTE_ADDR') or ''
    if not _trust_proxy_headers():
        return remote
    # 平台写入的头优先(Vercel 会写,客户端伪造不了)
    platform = request.headers.get('X-Vercel-Forwarded-For') or ''
    if isinstance(platform, str) and platform.strip():
        return platform.split(',')[0].strip()
    # 取可信反代层数对应的一跳(Trailing 侧,由最近的反代写入),而不是最左端 ——
    # 最左端是客户端可以随便填的,用来绕过限流。默认 1 层(Vercel);多级反代用 NAV_TRUST_PROXY_HOPS 配。
    forwarded = request.headers.get('X-Forwarded-For') or ''
    parts = [p.strip() for p in str(forwarded).split(',') if p.strip()]
    if not parts:
        return remote
    try:
        hops = max(1, int(os.environ.get('NAV_TRUST_PROXY_HOPS') or 1))
    except (TypeError, ValueError):
        hops = 1
    return parts[-hops] if len(parts) >= hops else parts[0]


def _rate_key(scope, ip):
    return (str(scope) + ':' + str(ip or ''))[:120]


def _mem_rate_limited(key, window, max_n):
    now = time.time()
    hist = [t for t in _RATE_MEMORY.get(key, []) if now - t < window]
    if hist:
        _RATE_MEMORY[key] = hist
    else:
        _RATE_MEMORY.pop(key, None)
    if len(_RATE_MEMORY) > _RATE_MEMORY_MAX:
        for k in list(_RATE_MEMORY)[:_RATE_MEMORY_MAX // 4]:
            _RATE_MEMORY.pop(k, None)
    return len(hist) >= max_n


def _mem_record_fail(key, window):
    now = time.time()
    hist = [t for t in _RATE_MEMORY.get(key, []) if now - t < window]
    hist.append(now)
    _RATE_MEMORY[key] = hist
    if len(_RATE_MEMORY) > _RATE_MEMORY_MAX:
        for k in list(_RATE_MEMORY)[:_RATE_MEMORY_MAX // 4]:
            _RATE_MEMORY.pop(k, None)


def _prune_rate_limit_rows():
    """删掉过期限流行；最多每 30 秒清理一次，避免每次失败都扫表。"""
    now = time.time()
    if now - _RATE_LAST_DB_PRUNE[0] < 30:
        return
    _RATE_LAST_DB_PRUNE[0] = now
    try:
        from datetime import timedelta
        from django.utils import timezone
        from nav.models import NavRateLimit
        cutoff = timezone.now() - timedelta(
            seconds=max(NAV_QUIZ_FAIL_WINDOW, NAV_LOGIN_FAIL_WINDOW) * 2)
        NavRateLimit.objects.filter(updated_at__lt=cutoff).delete()
    except Exception:
        pass


def _db_rate_limited(key, window, max_n):
    from nav.models import NavRateLimit
    row = NavRateLimit.objects.filter(key=key).only('key', 'hits').first()
    if not row:
        return False
    now = time.time()
    raw = row.hits if isinstance(row.hits, list) else []
    hist = []
    for x in raw:
        try:
            ts = float(x)
        except (TypeError, ValueError):
            continue
        if now - ts < window:
            hist.append(ts)
    if len(hist) != len(raw):
        if hist:
            NavRateLimit.objects.filter(key=key).update(hits=hist)
        else:
            NavRateLimit.objects.filter(key=key).delete()
    return len(hist) >= max_n


def _rate_limited(scope, ip, window, max_n):
    key = _rate_key(scope, ip)
    try:
        return _db_rate_limited(key, window, max_n)
    except Exception:
        return _mem_rate_limited(key, window, max_n)


def _record_rate_fail(scope, ip, window):
    key = _rate_key(scope, ip)
    now = time.time()
    try:
        from django.db import transaction
        from nav.models import NavRateLimit
        with transaction.atomic():
            # 先 get_or_create 再锁行更新：并发首次失败时不会因唯一键冲突丢失计数
            NavRateLimit.objects.get_or_create(key=key, defaults={'hits': []})
            row = NavRateLimit.objects.select_for_update().get(key=key)
            raw = row.hits if isinstance(row.hits, list) else []
            hist = []
            for x in raw:
                try:
                    ts = float(x)
                except (TypeError, ValueError):
                    continue
                if now - ts < window:
                    hist.append(ts)
            hist.append(now)
            row.hits = hist
            row.save(update_fields=['hits', 'updated_at'])
        _prune_rate_limit_rows()
    except Exception:
        _mem_record_fail(key, window)


def quiz_rate_limited(ip):
    return _rate_limited('quiz', ip, NAV_QUIZ_FAIL_WINDOW, NAV_QUIZ_FAIL_MAX)


def record_quiz_fail(ip):
    _record_rate_fail('quiz', ip, NAV_QUIZ_FAIL_WINDOW)


def reset_quiz_rate_limit():
    """测试/后台用:清空答题限流计数。"""
    for k in [k for k in list(_RATE_MEMORY) if k.startswith('quiz:')]:
        _RATE_MEMORY.pop(k, None)
    try:
        from nav.models import NavRateLimit
        NavRateLimit.objects.filter(key__startswith='quiz:').delete()
    except Exception:
        pass


def login_rate_limited(ip):
    return _rate_limited('login', ip, NAV_LOGIN_FAIL_WINDOW, NAV_LOGIN_FAIL_MAX)


def record_login_fail(ip):
    _record_rate_fail('login', ip, NAV_LOGIN_FAIL_WINDOW)


def clear_login_fails(ip):
    key = _rate_key('login', ip)
    _RATE_MEMORY.pop(key, None)
    try:
        from nav.models import NavRateLimit
        NavRateLimit.objects.filter(key=key).delete()
    except Exception:
        pass


def reset_login_rate_limit():
    """测试/后台用:清空登录失败计数。"""
    for k in [k for k in list(_RATE_MEMORY) if k.startswith('login:')]:
        _RATE_MEMORY.pop(k, None)
    try:
        from nav.models import NavRateLimit
        NavRateLimit.objects.filter(key__startswith='login:').delete()
    except Exception:
        pass


class QuizGateMiddleware:
    """访客准入:没答对题的人进不了 `/nav/` 与 `/api/nav/`。"""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        gate = public_gate()
        if not gate.get('enabled'):            # 没开:本地/预览完全无感
            return self.get_response(request)
        token = _nav_write_token()
        if not token:                          # 没配主人令牌 = 单机自用,根本不存在"访客"
            return self.get_response(request)
        supplied = (request.headers.get(NAV_WRITE_TOKEN_HEADER)
                    or request.COOKIES.get(NAV_WRITE_TOKEN_COOKIE)
                    or request.GET.get(NAV_WRITE_TOKEN_QUERY) or '').strip()
        if _token_eq(supplied, token):         # 主人免检
            return self.get_response(request)
        path = request.path
        if not path.startswith(NAV_GATE_PREFIXES):
            return self.get_response(request)
        if any(path.startswith(p) for p in NAV_QUIZ_EXEMPT_PATHS):
            return self.get_response(request)
        if quiz_pass_valid(request, gate.get('key')):
            return self.get_response(request)
        if path.startswith('/api/nav/'):
            return JsonResponse({'status': 'error', 'message': '先答对访客题:浏览器打开 /nav/ 答一次即可'},
                                status=403)
        return HttpResponseRedirect(NAV_QUIZ_PATH + '?next=' + quote(request.get_full_path()))



class SnapshotErrorMiddleware:
    """游客快照写入失败时,把写接口的 500 转成明确的 503 JSON,避免调用方误以为保存成功。"""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        return self.get_response(request)

    def process_exception(self, request, exception):
        from nav.signals import SnapshotWriteError
        if isinstance(exception, SnapshotWriteError):
            logger.error('写接口快照刷新失败:%s', exception)
            return JsonResponse({
                'status': 'error',
                'message': '改动已写入数据库，但游客公开快照刷新失败（部署目录可能只读）。'
                           '访客页仍是旧快照，请检查部署目录写权限或改用手动导出。',
            }, status=503)
        return None


class SecurityHeadersMiddleware:
    """主站基线响应头（2026-12-31 审计第八节）：所有响应补三条安全头。

    - nosniff：禁止浏览器把 JSON/文本按脚本猜类型执行；
    - Referrer-Policy：跨站只带 origin，站内路径/令牌查询串不外泄；
    - Permissions-Policy：本站不用摄像头/麦克风/定位，显式关闭，防第三方 iframe 借权。
    仅补缺省值：视图自己设置过的头不覆盖。"""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        response = self.get_response(request)
        try:
            response.setdefault('X-Content-Type-Options', 'nosniff')
            response.setdefault('Referrer-Policy', 'strict-origin-when-cross-origin')
            response.setdefault('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
        except Exception:
            pass
        return response
