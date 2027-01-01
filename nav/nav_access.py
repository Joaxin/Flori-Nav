# nav/nav_access.py
"""同一地址的角色判定:主人 / 访客(2026-11-21)。

背景:之前 `/nav/` 是主人库页、`/nav/guest/` 是另一套只读快照页,两条路由两套模板。
现在 `/nav/` 一个地址就够:

- 带令牌 → 主人全量页(分类维护、导入导出、工具、桌宠、AI 配置都在);
- 没带 / 带错 → 访客只读页(默认站点来自公开快照,自己的导入只进 localStorage);
- 网址全程不变。

令牌完全复用写接口那套 `NAV_WRITE_TOKEN`,来源与 `config.middleware.WriteTokenMiddleware`
一致:请求头 `X-Nav-Write-Token`、cookie `nav_token`、查询串 `?nav_token=`。
未配置令牌(本地开发 / Vercel 预览)→ 一律视为主人,历史行为不变。

⚠️ 访客分支不查询站点/分类等业务表:只读 `NavPublicConfig.snapshot_json`
(单行极小查询，2026-12-26 起公开快照主存储移到数据库，适配 Vercel 只读文件系统)，
读取失败时回退本地静态 `nav-public.json`；不会把库内站点暴露给访客。
"""

import hashlib
import json
from pathlib import Path
from urllib.parse import urlparse

from django.conf import settings
from django.http import JsonResponse
from .page_cache import render_nav_page
from django.views.decorators.http import require_POST

from nav.textfmt import tidy_description
from . import ai_spec

from config.middleware import (
    NAV_WRITE_TOKEN_COOKIE, NAV_WRITE_TOKEN_MAX_AGE,
    _client_ip, _nav_write_token, _request_write_token,
    _token_eq, clear_login_fails, login_rate_limited, record_login_fail,
)
from .views_nav_base import NAV_SEARCH_ENGINES

# 小分类层级分隔符,与 nav.views_nav_check.NAV_SUBCAT_SEPS 保持一致;
# 这里不 import 那个模块,避免视图层互相引用。
GUEST_SUBCAT_SEPS = (' / ', ' > ')


def nav_is_owner(request):
    """这个请求是不是主人本人。

    没配令牌 → True(本地自用,不给自己找麻烦)。
    配了令牌 → 三个来源任一命中才算;空值/错值都落到访客。
    """
    token = _nav_write_token()
    if not token:
        return True
    supplied = _request_write_token(request)
    return bool(supplied) and _token_eq(supplied, token)


def nav_token_enabled():
    """是否配置了访问令牌(决定页面要不要显示「退出主人态」)。"""
    return bool(_nav_write_token())


def _public_snapshot_path():
    return Path(settings.BASE_DIR) / 'nav' / 'static' / 'guest' / 'nav-public.json'


def _guest_site_row(site, index):
    """快照字段 → 自用版卡片模板需要的字段。

    卡片模板(`_nav_site_card.html`)读的是模型对象:pk / click_count / fav_url /
    host / last_check_* / created_at。公开快照只有白名单字段,这里补默认值,
    让同一张卡片模板能原样渲染,同时不带任何主人侧数据。
    """
    row = dict(site)
    row['pk'] = index
    row['click_count'] = 0
    row['usage_score'] = 0
    row['last_click_at'] = None
    try:
        from .pinyin import name_initial, name_pinyin
        row['pinyin_initial'] = name_initial(row.get('name') or '')
        row['pinyin_full'] = name_pinyin(row.get('name') or '')
    except Exception:
        row['pinyin_initial'] = ''
        row['pinyin_full'] = ''
    row['last_check_at'] = None
    row['last_check_ms'] = None
    row['last_check_code'] = None
    row['check_failed'] = False
    row['check_tip'] = ''
    row['created_at'] = None
    try:
        parsed_url = urlparse(row.get('url') or '')
        hostname = parsed_url.hostname or ''
    except ValueError:
        hostname = ''
    # 与 NavSite.host 同口径:hostname(不含端口)且去掉 www.
    row['host'] = hostname[4:] if hostname.startswith('www.') else hostname
    raw_fav = row.get('favicon')
    favicon = raw_fav.strip() if isinstance(raw_fav, str) else ''
    # 与 NavSite.fav_url 同一套两级来源:快照里的 favicon 大多为空(主人页靠
    # favicon.im 现取),访客行必须自己补上，否则卡片只剩站名没有图标。
    row['fav_url'] = favicon or (
        f'https://favicon.im/{hostname}' if hostname else ''
    )
    row['fav_url_alt'] = (
        f'https://www.google.com/s2/favicons?domain={hostname}&sz=32'
        if hostname else ''
    )
    # 快照补 display_description（卡片模板读此键）；description 已清洗，tidy 幂等。
    row['display_description'] = tidy_description(row.get('description') or '')
    return row


def _split_guest_subcat(name):
    for sep in GUEST_SUBCAT_SEPS:
        if sep in name:
            parent, leaf = name.split(sep, 1)
            parent, leaf = parent.strip(), leaf.strip()
            if parent and leaf:
                return parent, leaf
    return name, ''


def _guest_subcat_tree(subs, group_index):
    """与 nav.views_nav_sites._build_subcat_tree 同一套两级/三级的展示结构。"""
    if not any(_split_guest_subcat(s)[1] for s in subs if s):
        return None
    parents = {}
    for s in sorted(k for k in subs if k):
        parent, leaf = _split_guest_subcat(s)
        node = parents.setdefault(parent, {'count': 0, 'leaves': {}})
        node['count'] += len(subs[s])
        node['leaves'].setdefault(leaf, []).extend(subs[s])
    tree = []
    if subs.get(''):
        # 与主人页同口径：未分类也要有锚点，否则整理模式拖到目录「未分类」没有落点
        tree.append({'parent': '', 'count': len(subs['']),
                     'anchor': 'navSubU%d' % group_index,
                     'leaves': [{'leaf': '', 'sites': subs[''], 'full': '',
                                 'anchor': 'navSubU%d' % group_index}]})
    for parent in sorted(parents):
        node = parents[parent]
        ti = len(tree) + 1
        leaves, li = [], 0
        for leaf in sorted(node['leaves'], key=lambda x: (x != '', x)):
            li += 1
            leaves.append({
                'leaf': leaf, 'sites': node['leaves'][leaf],
                'full': (parent + ' / ' + leaf) if leaf else parent,
                'anchor': ('navSub2%d_%d_%d' % (group_index, ti, li)) if leaf else '',
            })
        tree.append({'parent': parent, 'count': node['count'], 'leaves': leaves,
                     'anchor': 'navSub%d_%d' % (group_index, ti)})
    return tree


def _guest_groups(snapshot):
    """快照 → 模板 groups(大类 / 直属站点 / 小分类 / 三级树)。

    结构与 `views_nav_sites.nav_sites` 传给模板的 groups 完全一致,所以访客页
    用的就是自用版同一套模板和卡片,只是数据来自静态快照。
    """
    sites = snapshot.get('sites') or []
    cats = snapshot.get('categories') or []
    rows = [_guest_site_row(s, i) for i, s in enumerate(sites, 1) if isinstance(s, dict)]
    # 与主人页同口径按 order 排序（nulls last），未排过的退回快照位置。
    rows.sort(key=lambda r: (r.get('order') is None,
                             r.get('order') if isinstance(r.get('order'), int) else 0,
                             r['pk']))
    by_cat = {}
    for r in rows:
        by_cat.setdefault(r.get('category') or '未分类', {}) \
              .setdefault(r.get('subcat') or '', []).append(r)
    order = [c for c in cats if c in by_cat] + [c for c in by_cat if c not in cats]
    groups = []
    for ci, c in enumerate(order, 1):
        subs = by_cat[c]
        items = [('', subs.get('', []))] + [(s, subs[s]) for s in sorted(k for k in subs if k)]
        group = {
            'category': c,
            'count': sum(len(v) for v in subs.values()),
            'items': items,
            'sub_links': [(i, s, len(v)) for i, (s, v) in enumerate(items, 1) if s and v],
            'tree': None,
        }
        tree = _guest_subcat_tree(subs, ci)
        if tree is not None:
            group['tree'] = tree
            group['sub_links'] = [(ti, node['parent'], node['count'])
                                  for ti, node in enumerate(tree, 1)
                                  if node['parent'] and node['count']]
            group['items'] = []
        groups.append(group)
    return groups, order


def _raw_public_snapshot():
    """读快照原始字节;优先数据库快照,缺失/不可读时回退本地静态文件。

    返回空字节表示两处都没有；调用方按空访客页处理。
    """
    try:
        from .models import NavPublicConfig
        row = NavPublicConfig.objects.filter(pk=1).values_list('snapshot_json', flat=True).first()
        if row:
            return row.encode('utf-8')
    except Exception:
        pass
    try:
        return _public_snapshot_path().read_bytes()
    except (OSError, ValueError):
        return b''


def nav_render_guest(request):
    """访客态:与主人页同一套模板(nav_sites.html),同一套卡片和桌宠。

    区别只在数据与权限:
    - 站点来自公开快照(优先 NavPublicConfig.snapshot_json,回退本地静态文件),
      不查站点/分类表、不带工具/归档/AI 配置;
    - 模板输出 nav_guest_mode,前端据此隐藏所有写入口并拦截 /api/nav/ 请求,
      并显示「主人登录」入口。网址仍然是 /nav/。
    """
    raw = _raw_public_snapshot()
    digest = hashlib.blake2b(raw, digest_size=16).hexdigest() if raw else 'empty'

    def build_context():
        try:
            snapshot = json.loads(raw.decode('utf-8')) if raw else {}
            if not isinstance(snapshot, dict):
                snapshot = {}
        except (UnicodeDecodeError, ValueError):
            snapshot = {}
        groups, order = _guest_groups(snapshot)
        return {
            'nav_base_template': getattr(settings, 'NAV_BASE_TEMPLATE', 'nav/base.html'),
            'nav_guest_mode': True,
            'groups': groups,
            'total': len(snapshot.get('sites') or []),
            'archived': [],
            'all_categories': order,
            'cat_items': [(c, False) for c in order],
            'hidden_cats': [],
            'hidden_site_count': 0,
            'hidden_cat_names': [],
            'tools': [],
            'nav_cat_subs_json': '{}',
            'search_engines': NAV_SEARCH_ENGINES,
            'nav_token_enabled': False,
            'nav_ai_configured': False,
            'nav_ai_check_failed': False,
            'nav_site_urls': {},
            'nav_ai_spec': ai_spec.spec_for_client(),
        }

    return render_nav_page(
        request, 'nav/nav_sites.html',
        fingerprint=('guest', digest),
        context_factory=build_context,
    )


@require_POST
def nav_login(request):
    """访客页的「主人登录」:校验密码 → 写 cookie → 同一个地址变成自用版。

    只接受 POST,避免密码进浏览器历史/Referer。支持 JSON 与普通表单两种提交。
    注意它不在 `/api/nav/` 前缀下,所以走 CSRF 校验、不走写令牌中间件。
    """
    token = _nav_write_token()
    if not token:
        # 没配令牌 = 本来就不分角色,告诉前端"重新打开就是自用版",别让人以为密码错了
        return JsonResponse({'status': 'ok', 'owner': True, 'token_required': False})

    client_ip = _client_ip(request)
    if login_rate_limited(client_ip):
        return JsonResponse({'status': 'error', 'message': '密码尝试次数过多，请稍后再试'}, status=429)

    supplied = ''
    if 'application/json' in (request.content_type or ''):
        try:
            payload = json.loads(request.body or b'{}')
        except (TypeError, ValueError):
            payload = {}
        if isinstance(payload, dict):
            supplied = str(payload.get('token') or '').strip()
    else:
        supplied = (request.POST.get('token') or '').strip()

    if not supplied:
        return JsonResponse({'status': 'error', 'message': '请输入访问密码'}, status=400)
    if not _token_eq(supplied, token):
        record_login_fail(client_ip)
        return JsonResponse({'status': 'error', 'message': '密码不对'}, status=403)
    clear_login_fails(client_ip)

    response = JsonResponse({'status': 'ok', 'owner': True})
    response.set_cookie(NAV_WRITE_TOKEN_COOKIE, token,
                        max_age=NAV_WRITE_TOKEN_MAX_AGE,
                        httponly=True,              # 前端不读它,只给服务端认人
                        secure=request.is_secure(),
                        samesite='Lax')
    return response


@require_POST
def nav_logout(request):
    """退出主人态:清 cookie,回到访客视图(网址仍然不变)。"""
    response = JsonResponse({'status': 'ok', 'owner': False})
    response.delete_cookie(NAV_WRITE_TOKEN_COOKIE)
    return response
