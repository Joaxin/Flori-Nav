# nav/views_nav_base.py
"""公共常量、正则与站点字段工具(2026-11-07 从 nav/views.py 按域拆出)。

公共常量与站点字段工具在 `views_nav_base`;`views.py` 只是回填门面。
"""

# 站点 URL / favicon 上限（2026-12-31 审计第八节：长查询串书签不再被 300 字截断）
NAV_URL_MAX = 2048
NAV_FAVICON_MAX = 2048



from .models import NavSite, NavCategory, NavSubcategory, NavTool, NavTombstone
from .nav_data import DEFAULT_SITES, NAV_BUILTIN_CATEGORY
from django.db import transaction
from django.db.models import Max
from django.http import JsonResponse
from django.utils import timezone
from functools import wraps
from html.parser import HTMLParser
from urllib.parse import urlparse, urljoin
import base64
import ipaddress
import json
import logging
import os
import re
import socket


logger = logging.getLogger(__name__)

try:
    from .nav_data import NAV_SEARCH_ENGINES
except ImportError:  # nav_data 是移植时可整包替换的文件,少了定义也不该炸
    NAV_SEARCH_ENGINES = [{'name': 'Google', 'url': 'https://www.google.com/search?q={query}'}]


NAV_AI_IMPORT_MAX = 20   # AI 候选单次导入上限(测活逐条最久 8s 超时)


NAV_CHILDREN_MAX = 30
NAV_CHILD_TAG_MAX = 20


NAV_SITE_ORDER_MAX = 500   # 卡片拖拽只在少量站点时可用;大库走右键菜单的单条排序


NAV_TAG_MAX = 8           # 单站点标签个数上限


NAV_TAG_NAME_MAX = 10     # 单个标签名长度上限(与卡片徽章宽度相称)


NAV_ALLOW_PRIVATE_NET_ENV = 'NAV_ALLOW_PRIVATE_NET'   # 本机自测开关:置 1 时跳过 IP 段检查


def _nav_allow_private_net():
    """本机自测开关是否打开(每次调用现读,改环境变量不用重启测试进程)。"""
    raw = (os.environ.get(NAV_ALLOW_PRIVATE_NET_ENV) or '').strip().lower()
    return raw in ('1', 'true', 'yes', 'on')


def _nav_ip_is_public(raw_ip, allow_fake_ip=False):
    """单个 IP 是否公网可直连:私有/环回/链路本地/保留/组播/未指定 一律不算。

    IPv6 走同一套判定(ipaddress 的 IPv6Address 同样带这些属性);
    `::ffff:127.0.0.1` 这类 IPv4 映射地址取内层 IPv4 再判一次,
    否则内核会把它当成本机地址而这里看着是"公网"。
    """
    try:
        addr = ipaddress.ip_address(str(raw_ip).split('%', 1)[0])   # 去掉 IPv6 zone id(fe80::1%eth0)
    except ValueError:
        return False          # 认不出来的地址按内网处理(宁可拒绝,不放行)
    candidates = [addr]
    mapped = getattr(addr, 'ipv4_mapped', None)
    if mapped is not None:
        candidates.append(mapped)
    for ip in candidates:
        # Clash/Surge TUN Fake-IP 常用 198.18.0.0/15(RFC 2544 基准网段,非内网业务段);
        # 只有显式走代理出口时才放行,直连场景仍按非公网拒绝。
        if allow_fake_ip and ip.version == 4 and ip in _NAV_FAKE_IP_NET:
            continue
        if (ip.is_private or ip.is_loopback or ip.is_link_local
                or ip.is_reserved or ip.is_multicast or ip.is_unspecified
                or not ip.is_global):
            return False
    return True


_NAV_FAKE_IP_NET = ipaddress.ip_network('198.18.0.0/15')


def _guard_public_url(url, allow_private=False, allow_fake_ip=False):
    """出站请求的 SSRF 防护:只放行 http/https,且域名解析出的每个 IP 都必须是公网地址。

    测活/图标本地化/元信息抓取都是"用户给个网址,服务器去取",不设防就成了内网探针
    (云环境的 169.254.169.254 元数据、127.0.0.1 上的管理端口)。做法是最小可用版:
    scheme 白名单 + getaddrinfo 拿全部 IP 后逐个判段,任一命中内网段就整体拒绝。

    返回原 url(便于链式写),不合规抛 ValueError(中文消息,由调用方转成错误响应);
    NAV_ALLOW_PRIVATE_NET=1 时跳过 IP 检查(本机自测内网站点用)。
    域名解析失败直接拒绝:无法确认目标是公网地址时放行,等于给内网探测留了口子。
    """
    parsed = urlparse((url or '').strip())
    if parsed.scheme not in ('http', 'https'):
        raise ValueError('仅支持 http/https 地址')
    host = parsed.hostname or ''
    if not host:
        raise ValueError('地址缺少主机名')
    if allow_private or _nav_allow_private_net():
        return url
    try:
        port = parsed.port
    except ValueError:
        raise ValueError('地址端口不合法')
    try:
        infos = socket.getaddrinfo(host, port or (443 if parsed.scheme == 'https' else 80),
                                   proto=socket.IPPROTO_TCP)
    except (socket.gaierror, OSError):
        raise ValueError('域名解析失败，无法确认公网地址')
    for info in infos:
        if not _nav_ip_is_public(info[4][0], allow_fake_ip=allow_fake_ip):
            raise ValueError('不允许访问内网地址')
    return url


NAV_SAFE_REDIRECT_MAX = 3


def _redirect_target(current, response):
    """返回 3xx 响应 Location 解析后的绝对 URL；没有字符串 Location 时返回 None。"""
    location = response.headers.get('Location') if hasattr(response.headers, 'get') else ''
    if not isinstance(location, str) or not location.strip():
        return None
    return urljoin(current, location.strip())


def _verify_connected_peer(response):
    """连接建立后再核对实际对端 IP，缓解 DNS 重绑定（校验时公网、请求时变内网）。

    只检查已建立连接的真实 socket 对端：走代理/本地自测(allow_fake_ip 或
    NAV_ALLOW_PRIVATE_NET=1)时由调用方跳过。轻量 Mock 响应拿不到真实 peer 时放行。
    """
    raw = getattr(response, 'raw', None)
    conn = getattr(raw, 'connection', None)
    sock = getattr(conn, 'sock', None)
    if sock is None:
        return
    try:
        peer = sock.getpeername()
    except Exception:
        return
    if not isinstance(peer, tuple) or not peer or not isinstance(peer[0], str):
        return
    if not _nav_ip_is_public(peer[0]):
        try:
            response.close()
        finally:
            raise ValueError('不允许访问内网地址')


def _follow_public_redirects(url, fetch, max_hops, allow_fake_ip=False):
    """手动逐跳跟随重定向，每跳请求前重新做 SSRF 校验。

    `fetch(url)` 发单跳请求（必须 allow_redirects=False），返回
    `(final_response, final_url, hops, exhausted)`；exhausted=True 表示最后一跳
    仍是带 Location 的 3xx 且已达到 max_hops，调用方决定报错或按 3xx 处理。
    中间跳的响应在此关闭，最终响应由调用方读取并关闭。
    """
    current = url
    hops = 0
    check_peer = not allow_fake_ip and not _nav_allow_private_net()
    while True:
        if allow_fake_ip:
            _guard_public_url(current, allow_fake_ip=True)   # 走代理时放行 Clash Fake-IP 网段
        else:
            _guard_public_url(current)                        # 每一跳之前都判:首跳 + 每次 Location
        response = fetch(current)
        if check_peer:
            _verify_connected_peer(response)                  # 防校验后 DNS 重绑到内网
        target = _redirect_target(current, response)
        if target is None:
            return response, current, hops, False
        if hops >= max_hops:
            return response, current, hops, True
        response.close()
        current = target
        hops += 1


def _safe_get(url, max_hops=None, **kwargs):
    """带 SSRF 校验的 GET:每一跳重定向都要重新过 `_guard_public_url`。

    为什么不能直接用 requests.get:`requests` 默认自动跟随 302,而它不判 IP 段 ——
    一个公网地址把 Location 指到 169.254.169.254 / 127.0.0.1 就能绕过一开始的校验
    (2026-11-14 审查发现:测活已经在手动跟跳,meta 抓取 / 图标本地化 / 壁纸原图没跟上)。

    参数与 requests.get 一致(proxies / headers / timeout / stream 都能传),
    返回最后一跳的响应;不合规的跳转抛 ValueError(中文消息,调用方转成 502)。
    """
    import requests

    hops = NAV_SAFE_REDIRECT_MAX if max_hops is None else max_hops
    options = dict(kwargs)
    options['allow_redirects'] = False      # 自己跟,才能逐跳校验
    # 走代理时放行 Clash Fake-IP 网段;其它场景直连按严格公网判定。
    response, _current, _hops, exhausted = _follow_public_redirects(
        url, lambda current: requests.get(current, **options), hops,
        allow_fake_ip=bool(options.get('proxies')))
    if exhausted:
        response.close()
        raise ValueError('重定向层数过多')
    return response


def owner_only(view):
    """只读端点里的「主人数据」守卫(2026-11-24)。

    未配 NAV_WRITE_TOKEN 时 nav_is_owner 恒为真(本地自用,不给自己找麻烦);
    配了令牌就要求 header/cookie/query 命中,否则 403 —— 全量导出、AI 调用日志、
    账户余额这类 GET 不该对访客开放。
    """
    @wraps(view)
    def _inner(request, *args, **kwargs):
        from .nav_access import nav_is_owner   # 延迟导入:nav_access 也依赖本模块的常量
        if not nav_is_owner(request):
            return JsonResponse({'status': 'error', 'code': 'owner_only',
                                 'message': '仅主人可用'}, status=403)
        return view(request, *args, **kwargs)
    return _inner


def _json_body(request):
    try:
        data = json.loads(request.body)
    except (json.JSONDecodeError, UnicodeDecodeError, ValueError):
        # 非法 UTF-8 字节抛的是 UnicodeDecodeError,不是 JSONDecodeError;
        # 只捕后者会让一个随便构造的 body 变成 500(2026-11-24 复核)。
        return None, JsonResponse({'status': 'error', 'message': '无效的请求数据'}, status=400)
    if not isinstance(data, dict):
        # 合法 JSON 但非对象(如 "null"/"[]")会让下游 data.get 直接 500
        return None, JsonResponse({'status': 'error', 'message': '请求体必须是 JSON 对象'}, status=400)
    return data, None


def _seed_nav_sites():
    """幂等种子:内置站点按 url upsert,重复调用安全。返回内置条数。

    只覆盖 is_builtin=True 的行:用户自己收录/导入过的同 URL 站点(哪怕名称、分类
    都被改过)不会被「恢复内置」抢走 —— 内置只有 17 条,冲突概率不高,但一旦被覆盖
    就是静默改名换分类,比不做更糟。

    2026-12-17:整批查一次 + bulk_create/bulk_update,避免每次播种 10 次 SELECT +
    10 次写库(测试 setUp 高频调用,占全量测试约 3 秒)。
    """
    urls = [item['url'] for item in DEFAULT_SITES]
    try:
        tombstoned = set(NavTombstone.objects.values_list('url', flat=True))
    except Exception:
        tombstoned = set()   # 迁移还没跑时页面照常打开,别因新表缺失锁死整站
    existing = {site.url: site for site in NavSite.objects.filter(url__in=urls)}
    creates, updates = [], []
    fields = ['name', 'category', 'subcat', 'description', 'tags', 'children',
              'alternates', 'is_builtin']
    for item in DEFAULT_SITES:
        if item['url'] in tombstoned:
            continue   # 被主人删除过的内置站不自动复活
        row = existing.get(item['url'])
        if row is not None and not row.is_builtin:
            continue
        vals = {'name': item['name'], 'category': item['category'],
                'subcat': item.get('subcat', ''),
                'description': item.get('description', ''),
                'tags': _clean_nav_tags(item.get('tags')),
                'children': _clean_nav_children(item.get('children')),
                'alternates': _clean_nav_children(item.get('alternates')),
                'is_builtin': True}
        if row is None:
            creates.append(NavSite(url=item['url'], **vals))
        else:
            for key, value in vals.items():
                setattr(row, key, value)
            updates.append(row)
    if creates:
        # 空库并发首次访问可能同时播种:唯一 url 冲突的行忽略,避免第二个请求 500
        NavSite.objects.bulk_create(creates, ignore_conflicts=True)
    if updates:
        NavSite.objects.bulk_update(updates, fields)
    if creates or updates:
        try:
            from .signals import schedule_snapshot_refresh
            schedule_snapshot_refresh()
        except Exception:
            pass
    return len(DEFAULT_SITES)


def _repair_split_builtins(sites=None):
    """把被导入/AI 分类拆到别的大类的内置站点收回「内置网站」。

    只在「内置网站」这一组仍存在、而部分内置站点跑到别的分类时动手；
    整个内置分类被主人改过名时不动，避免把正常改名误判成拆分。

    sites 传入首页已经查出的站点列表时不再额外查库(首页热路径 2026-12-11)。
    """
    if sites is None:
        builtin_rows = list(NavSite.objects.filter(is_builtin=True))
    else:
        builtin_rows = [site for site in sites if site.is_builtin]
    categories = {site.category for site in builtin_rows}
    if len(categories) < 2 or NAV_BUILTIN_CATEGORY not in categories:
        return 0
    # 首页大库传进来的是轻量骨架对象；只有真的发现拆分才补全内置站字段，
    # 避免为正常库把 description/children/alternates 这些重字段全查一遍。
    if any('children' in site.get_deferred_fields() for site in builtin_rows):
        builtin_rows = list(NavSite.objects.filter(pk__in=[site.pk for site in builtin_rows]))
    seeds = {item['url']: item for item in DEFAULT_SITES}
    repaired = 0
    for site in builtin_rows:
        if site.category == NAV_BUILTIN_CATEGORY:
            continue
        seed = seeds.get(site.url)
        if not seed:
            continue
        site.name = seed['name']
        site.category = seed['category']
        site.subcat = seed.get('subcat', '')
        site.description = seed.get('description', '')
        site.tags = seed.get('tags') or []
        site.children = seed.get('children') or []
        site.alternates = seed.get('alternates') or []
        site.save(update_fields=['name', 'category', 'subcat', 'description',
                                 'tags', 'children', 'alternates'])
        repaired += 1
    return repaired


NAV_META_READ_MAX = 400 * 1024   # 抓取 HTML 元信息最多读这么多字节,防止大文件直链打爆内存


def _read_response_capped(response, limit=NAV_META_READ_MAX):
    """流式读取响应体,最多读 limit 字节并关闭响应;不做无上限的 response.content。"""
    chunks, total = [], 0
    try:
        iterator = response.iter_content(chunk_size=8192)
        for chunk in iterator:
            if not chunk:
                continue
            chunks.append(chunk)
            total += len(chunk)
            if total >= limit:
                break
    except (AttributeError, TypeError):
        pass
    finally:
        try:
            response.close()
        except Exception:
            pass
    raw = b''.join(chunks)[:limit] if chunks else b''
    if not raw:
        # 兼容离线测试里只配置了 .content 的轻量 mock(真实流式响应走到这里时不会重复下载)
        try:
            content = getattr(response, 'content', b'')
        except Exception:
            content = b''
        if isinstance(content, (bytes, bytearray)):
            raw = bytes(content)[:limit]
    return raw


def _normalize_nav_url(url):
    """站点 URL 归一化:仅接受 http/https;其它 scheme 返回 '' 由调用方报错。

    历史行为是把 ftp:// / mailto: 等直接拼上 https:// 存成 `https://ftp://...`;
    手填、导入、子页、恢复删除都走这里,入口统一拦截。
    省略 scheme 的 `example.com` / `example.com:8080/x` 仍自动补 https://。
    """
    url = (url or '').strip()
    if not url:
        return ''
    low = url.lower()
    if low.startswith(('http://', 'https://')):
        return url[:NAV_URL_MAX]
    if '://' in url or url.startswith('//'):
        return ''
    m = re.match(r'^[a-zA-Z][a-zA-Z0-9+.-]*:(.*)$', url)
    if m and not re.match(r'^\d+(?:[/?#]|$)', m.group(1)):
        return ''       # mailto:/javascript:/data:/ftp: 等无 // 的 scheme
    return ('https://' + url)[:NAV_URL_MAX]


def _clean_nav_favicon(raw, limit=NAV_FAVICON_MAX):
    """站点图标地址清洗:只允许 http(s)、本地 /nav-fav/、data:image/;其余(含 javascript:)清空。"""
    v = str(raw or '').strip()[:limit]
    low = v.lower()
    if not v:
        return ''
    if low.startswith(('http://', 'https://')) or v.startswith('/nav-fav/'):
        return v
    if low.startswith('data:image/') and ';base64,' in low:
        return v
    return ''


def _clean_nav_children(raw):
    """规范化 [{name, url, tag?}] 列表(children/alternates 共用):仅保留 url 合法的条目,去重限长。

    tag 为可选自定义标签(子页弹窗按相同标签分 Tab);空标签不写入,保持旧数据形状不变。
    """
    if not isinstance(raw, list):
        return []
    cleaned, seen = [], set()
    for item in raw:
        if not isinstance(item, dict):
            continue
        url = _normalize_nav_url(item.get('url'))
        if not url or url in seen:
            continue
        name = (item.get('name') or '').strip()[:100] or (urlparse(url).hostname or url)
        entry = {'name': name, 'url': url}
        raw_tag = item.get('tag')
        if isinstance(raw_tag, str):
            tag = re.sub(r'\s+', ' ', raw_tag).strip()[:NAV_CHILD_TAG_MAX]
            if tag:
                entry['tag'] = tag
        cleaned.append(entry)
        seen.add(url)
        if len(cleaned) >= NAV_CHILDREN_MAX:
            break
    return cleaned


def _clean_nav_note(raw):
    """备注清洗:压成单行、去首尾空白、限 200 字(CharField 上限)。

    换行会让卡片上的单行省略显示变糊,顺手把连续空白压成一个空格。
    """
    text = re.sub(r'\s+', ' ', str(raw or ''))
    return text.strip()[:200]


def _save_category_order(pairs):
    """整体替换分类排序表。pairs 为 [(分类名, 是否隐藏), ...];空列表直接忽略,绝不整表清空。"""
    if not pairs:
        return
    with transaction.atomic():   # delete 与 bulk_create 之间崩溃会清空排序表
        NavCategory.objects.all().delete()
        NavCategory.objects.bulk_create(
            [NavCategory(name=n[:50], order=i, hidden=bool(h)) for i, (n, h) in enumerate(pairs)])
        _prune_orphan_subcategories()
        # bulk_create 不发 post_save；放在事务内登记，与 delete 触发的信号合并成一次提交后刷新
        from .signals import schedule_snapshot_refresh
        schedule_snapshot_refresh()


def _prune_orphan_subcategories():
    """清掉既没有父分类行、也没有任何站点引用的空子分类节点。"""
    valid = set(NavCategory.objects.values_list('name', flat=True))
    valid.update(NavSite.objects.values_list('category', flat=True).distinct())
    NavSubcategory.objects.exclude(category__in=valid).delete()


def _ensure_nav_category(name):
    """取或建一级分类行；新分类追加到排序表末尾，不改变已有顺序。"""
    name = (name or '').strip()[:50]
    if not name:
        return None
    row = NavCategory.objects.filter(name=name).first()
    if row is not None:
        return row
    top = NavCategory.objects.aggregate(top=Max('order'))['top']
    return NavCategory.objects.create(name=name, order=(top + 1) if top is not None else 0)


def _parse_category_order_items(items):
    """兼容 ["分类名"] 与 [{"name","hidden"}] 两种写法,去重清洗为 [(name, hidden)]。"""
    parsed, seen = [], set()
    for it in items:
        if isinstance(it, str):
            name, hidden = it.strip()[:50], False
        elif isinstance(it, dict):
            name, hidden = (it.get('name') or '').strip()[:50], bool(it.get('hidden'))
        else:
            continue
        if not name or name in seen:
            continue
        seen.add(name)
        parsed.append((name, hidden))
    return parsed


def _builtin_customized(site, seed):
    """内置站点是否被用户改过(与种子比对):改过的要进导出,否则换机会丢这些修改。"""
    if (site.name != seed['name'] or site.category != seed['category']
            or site.subcat != seed.get('subcat', '')
            or site.description != seed.get('description', '')):
        return True
    if (site.children != _clean_nav_children(seed.get('children'))
            or site.alternates != _clean_nav_children(seed.get('alternates'))):
        return True
    if list(site.tags or []) != _clean_nav_tags(seed.get('tags')):
        return True
    if site.order is not None or site.archived_at is not None:
        return True
    if site.note:
        # 备注只可能是主人手写的,内置站点有了备注也算「改过」,否则换机时随内置一起被跳过
        return True
    # 种子不含这些字段,凡非空必是用户设置(抓取的标题/图标、自定义字母图标)
    return bool(site.favicon or site.site_title or site.icon_text
                or site.icon_color or site.icon_size)


def _clean_nav_tags(raw):
    """标签清洗:接受字符串数组(或 {name} 对象),去空白/去重/限长,最多 NAV_TAG_MAX 个。
    非列表输入按空处理,与 children 的宽容策略一致(导入脏数据不该整条失败)。"""
    if not isinstance(raw, list):
        return []
    out, seen = [], set()
    for t in raw[:NAV_TAG_MAX]:
        if isinstance(t, dict):
            t = t.get('name')
        if not isinstance(t, str):
            continue
        t = t.strip()[:NAV_TAG_NAME_MAX]
        if t and t not in seen:
            seen.add(t)
            out.append(t)
    return out


NAV_SUBCAT_JOIN = ' / '


def _compose_nav_subcat(subcat, subcat2=''):
    """二级 + 三级 → 存储用的 `二级 / 三级`(2026-11-12 三级分类)。

    存储层不新增字段:沿用「小分类名含分隔符即视为有子级」的既有约定
    (见 views_nav_check.NAV_SUBCAT_SEPS),所以存量数据、导入导出 v10、
    折叠状态键都不用迁移。只填三级时按二级存;总长压在字段上限 50 内。
    """
    first = (subcat or '').strip()
    second = (subcat2 or '').strip()
    if not second:
        return first[:50]
    if not first:
        return second[:50]
    room = 50 - len(NAV_SUBCAT_JOIN) - len(first)
    if room < 1:                      # 二级太长,保证三级至少留 1 个字
        first = first[:max(1, 50 - len(NAV_SUBCAT_JOIN) - 1)]
        room = 50 - len(NAV_SUBCAT_JOIN) - len(first)
    return first + NAV_SUBCAT_JOIN + second[:room]


def _site_row(s):
    """站点 → JSON 行(导出与"删除后可恢复"共用一套键,别漂成两个形状)。"""
    return {'name': s.name, 'url': s.url, 'category': s.category,
            'subcat': s.subcat, 'description': s.description,
            'note': s.note or '',
            'site_title': s.site_title, 'favicon': s.favicon,
            'icon_text': s.icon_text, 'icon_color': s.icon_color,
            'icon_size': s.icon_size,
            'children': s.children or [], 'alternates': s.alternates or [],
            'tags': s.tags or [],
            'is_builtin': bool(s.is_builtin),
            'order': s.order, 'click_count': s.click_count,
            # 休眠状态必须跟着走(v10 新增键):否则换机后收起来的站全部自己复活
            'archived': s.archived_at.isoformat() if s.archived_at else ''}


# 浏览器书签没有 <DD> 时,前端会拿「书签分类:xxx」兜底填 description。
# 这类文案只算占位,不是站点真简介 —— 导入时不能拿它盖掉已抓到的 meta 简介。
NAV_FALLBACK_DESC_PREFIX = '书签分类:'


def _nav_real_description(desc):
    """只有非空且不是书签兜底文案的简介,才算"已有真简介"。"""
    d = (desc or '').strip()
    return bool(d) and not d.startswith(NAV_FALLBACK_DESC_PREFIX)


def _site_defaults(item):
    """JSON 行 → NavSite 字段字典(导入/恢复共用,逐字段清洗)。
    缺键一律不写进 defaults,免得旧文件/书签重导把本机已有备用地址、图标、子网页、排序清零。"""
    defaults = {'name': (item.get('name') or '').strip()[:100],
                'category': (item.get('category') or '').strip()[:50] or '自定义',
                'description': (item.get('description') or '').strip()[:200]}
    if 'subcat' in item:
        defaults['subcat'] = (item.get('subcat') or '').strip()[:50]
    if 'site_title' in item:
        defaults['site_title'] = (item.get('site_title') or '').strip()[:200]
    if 'favicon' in item:
        defaults['favicon'] = _clean_nav_favicon(item.get('favicon'))
    if 'children' in item:
        defaults['children'] = _clean_nav_children(item.get('children'))
    if 'alternates' in item:
        defaults['alternates'] = _clean_nav_children(item.get('alternates'))
    if 'icon_text' in item or 'icon_color' in item or 'icon_size' in item:
        defaults['icon_text'] = (item.get('icon_text') or '').strip()[:8]
        defaults['icon_color'] = _clean_icon_color(item.get('icon_color'))
        try:
            defaults['icon_size'] = max(0, min(64, int(item.get('icon_size') or 0)))
        except (TypeError, ValueError):
            defaults['icon_size'] = 0
    if 'tags' in item:   # v9 新增键:缺键时不写进 defaults,免得旧文件把本机标签抹掉
        defaults['tags'] = _clean_nav_tags(item.get('tags'))
    if 'note' in item:   # v11 新增键:缺键时不写进 defaults,免得旧文件把本机备注抹掉
        defaults['note'] = _clean_nav_note(item.get('note'))
    if 'archived' in item:   # v10 新增键:缺键(v9 及更早)时保持本机休眠状态不变
        raw = item.get('archived')
        if raw in (None, '', False):
            defaults['archived_at'] = None          # 文件明确写了"没休眠"
        elif isinstance(raw, bool):
            defaults['archived_at'] = timezone.now()  # 只写了 true:按现在休眠
        else:
            from django.utils.dateparse import parse_datetime
            parsed = parse_datetime(str(raw).strip())
            if parsed:
                defaults['archived_at'] = parsed
            # 认不出的值什么都不写——宁可保留本机原样,也不猜一个把人的休眠状态洗掉
    if isinstance(item.get('click_count'), int):
        defaults['click_count'] = max(0, item['click_count'])
    ord_val = item.get('order')
    if isinstance(ord_val, int) and ord_val > 0:
        defaults['order'] = ord_val
    return defaults


def _nav_payload():
    # 导出自定义站点;内置站点只在与种子 nav_data.py 有差异时导出
    # (nav_edit 允许改内置条目,v6 一律不导导致这些修改换机即丢)
    seed_by_url = {item['url']: item for item in DEFAULT_SITES}
    sites = []
    for s in NavSite.objects.all():
        if s.is_builtin:
            seed = seed_by_url.get(s.url)
            if seed and not _builtin_customized(s, seed):
                continue
        sites.append(_site_row(s))
    tools = []
    for t in NavTool.objects.all():
        try:
            with t.file.open('rb') as f:
                raw = f.read()
        except (FileNotFoundError, OSError) as exc:
            # 静默跳过会让"换机后少几个工具"无从下手,至少留一行日志
            logger.warning('导出跳过工具(name=%s):文件读不到(%s)', t.name, exc)
            continue
        if isinstance(raw, str):
            raw = raw.encode('utf-8')
        tools.append({'name': t.name, 'category': t.category, 'description': t.description,
                      'favicon': t.favicon,
                      'original_filename': t.original_filename,
                      'html_b64': base64.b64encode(raw).decode('ascii')})
    subcategories = [{'category': r.category, 'parent': r.parent,
                      'name': r.name, 'level': r.level}
                     for r in NavSubcategory.objects.all()]
    deleted_builtins = [r.url for r in NavTombstone.objects.order_by('id')]
    return {'format': 'pinsflora-nav', 'version': 12,
            'exportedAt': timezone.now().isoformat(),
            'category_order': [{'name': r.name, 'hidden': r.hidden}
                               for r in NavCategory.objects.order_by('order', 'name')],
            'subcategories': subcategories,
            'deleted_builtins': deleted_builtins,
            'sites': sites, 'tools': tools}


class _HeadMetaParser(HTMLParser):
    """轻量 <head> 解析器:属性顺序/引号混用/HTML 实体交给标准库 HTMLParser。

    只提取 title、首个 icon link 的 href、description、og:description;
    遇到 </head> 或 <body> 提前结束,不解析整页正文。
    """
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.title_parts = []
        self.title_present = False
        self.in_title = False
        self.icon_href = ''
        self.description = ''
        self.og_description = ''
        self.done = False

    def handle_starttag(self, tag, attrs):
        if self.done:
            return
        tag = tag.lower()
        if tag == 'body':
            self.done = True
            return
        if tag == 'title' and not self.title_present:
            self.in_title = True
            self.title_present = True
            return
        attrs = {str(k).lower(): (v or '') for k, v in attrs}
        if tag == 'link' and not self.icon_href:
            rel = attrs.get('rel', '').lower()
            href = attrs.get('href', '').strip()
            if href and 'icon' in rel:
                self.icon_href = href
        elif tag == 'meta':
            name = (attrs.get('name') or attrs.get('property') or '').strip().lower()
            content = attrs.get('content', '')
            if name == 'description' and content and not self.description:
                self.description = content
            elif name == 'og:description' and content and not self.og_description:
                self.og_description = content

    def handle_endtag(self, tag):
        if self.done:
            return
        tag = tag.lower()
        if tag == 'title':
            self.in_title = False
        elif tag in ('head', 'body'):
            self.done = True

    def handle_data(self, data):
        if self.in_title and not self.done:
            self.title_parts.append(data)


_NAV_META_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'


def _decode_nav_html(raw_bytes):
    for encoding in ('utf-8', 'gbk'):
        try:
            return raw_bytes.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw_bytes.decode('utf-8', errors='replace')


def _parse_site_meta(final_url, raw_bytes):
    """从首页 HTML 提取标题/favicon 绝对地址/简介(纯解析,便于离线测试)。"""
    parser = _HeadMetaParser()
    try:
        parser.feed(_decode_nav_html(raw_bytes))
        parser.close()
    except Exception:
        pass
    title = re.sub(r'\s+', ' ', ''.join(parser.title_parts)).strip()[:200]
    href = parser.icon_href.strip()
    if href.lower().startswith('data:'):
        href = ''
    favicon = urljoin(final_url, href)[:NAV_FAVICON_MAX] if href else ''
    desc = parser.description or parser.og_description
    description = re.sub(r'\s+', ' ', desc).strip()[:200]
    return {'title': title, 'favicon': favicon, 'description': description}


def _parse_tool_meta(raw_bytes):
    """从上传的单文件工具 HTML 提取标题/简介/图标;图标只认 data:image 或绝对 http(s) 地址(相对路径对本地文件无意义)。"""
    meta = _parse_site_meta('https://nav-tool.local/', raw_bytes)
    parser = _HeadMetaParser()
    try:
        parser.feed(_decode_nav_html(raw_bytes))
        parser.close()
    except Exception:
        pass
    favicon = ''
    href = parser.icon_href.strip()
    if href.lower().startswith('data:image/') and len(href) <= 2000:
        favicon = href
    elif href.startswith(('http://', 'https://')):
        favicon = href[:2000]
    meta['favicon'] = favicon
    return meta


def _clean_icon_color(v):
    """自定义图标底色:只接受 #RGB/#RRGGBB/#RRGGBBAA,非法给空。"""
    v = (v or '').strip()
    return v if re.fullmatch(r'#[0-9a-fA-F]{3,8}', v) else ''

