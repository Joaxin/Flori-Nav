# nav/views_nav_sites.py
"""站点增删改、排序、归档、批量、卫生检查、备用地址(2026-11-07 从 nav/views.py 按域拆出)。

公共常量与站点字段工具在 `views_nav_base`;`views.py` 只是回填门面。
"""

from .views_nav_base import NAV_SUBCAT_JOIN, NAV_SITE_ORDER_MAX, NAV_META_READ_MAX, _read_response_capped, owner_only, _NAV_META_UA, _clean_icon_color, _clean_nav_favicon, _clean_nav_children, _clean_nav_note, _clean_nav_tags, _compose_nav_subcat, _decode_nav_html, _ensure_nav_category, _guard_public_url, _json_body, _nav_real_description, _normalize_nav_url, _parse_category_order_items, _parse_site_meta, _prune_orphan_subcategories, _repair_split_builtins, _safe_get, _save_category_order, _seed_nav_sites, _site_defaults, _site_row, logger
from django.views.decorators.csrf import ensure_csrf_cookie
from django.views.decorators.http import require_POST, require_http_methods
from .views_nav_base import NAV_SEARCH_ENGINES
from .views_nav_check import NAV_MOVED_READ_MAX, NAV_SUBCAT_SEPS, _nav_split_subcat, _parse_moved_urls

from . import ai_spec
from .models import NavSite, NavCategory, NavSubcategory, NavTool, NavAiConfig, NavPublicConfig, NavTombstone
from .nav_access import nav_is_owner, nav_render_guest, nav_token_enabled
from .nav_data import DEFAULT_SITES, NAV_BUILTIN_CATEGORY
from django.conf import settings
from django.db import IntegrityError, transaction
from django.db.models import F
from django.http import JsonResponse
from .page_cache import render_nav_page
from django.template.loader import render_to_string
from django.urls import reverse
from django.utils import timezone
from urllib.parse import urlparse
import json


def _collect_site_index(sites, include_links=True):
    """站点列表 → (分类分组, 大类网址, 大类子页网址, 小分类集合, 网址→站点)。

    休眠站(archived_at 非空)不进分类:派生数据(cat_urls/site_map/cat_subs)
    一并拿不到它们,所以测活、批量、拖拽换分类的候选里都没有它们——
    不是"藏起来了还能被操作",是真不参与主列表。

    include_links=False 时只算首页真正会用到的 by_cat / cat_subs,跳过三份
    URL 索引。首页的测活数据已改按需接口(2026-12-11),三份 big map 在主页面
    没有消费者;继续遍历全库拼它们纯属白付 CPU 和内存。
    """
    by_cat, cat_subs = {}, {}
    cat_urls, cat_child_urls, site_map, cat_seen = {}, {}, {}, {}
    for site in sites:
        by_cat.setdefault(site.category, {}).setdefault(site.subcat, []).append(site)
        if site.subcat:
            cat_subs.setdefault(site.category, set()).add(site.subcat)
        if not include_links:
            continue
        # d=1 表示库里已有真简介(不是「书签分类:」兜底):书签导入时据此跳过重复抓取
        entry = {'id': site.pk, 'name': site.name}
        if _nav_real_description(getattr(site, 'description', '')):
            entry['d'] = 1
        site_map[site.url] = entry
        urls = [site.url] + [a['url'] for a in (site.alternates or [])
                             if isinstance(a, dict) and a.get('url')]
        lst = cat_urls.setdefault(site.category, [])
        seen = cat_seen.setdefault(site.category, set())
        for u in urls:
            if u not in seen:
                seen.add(u)
                lst.append(u)
        chl = [c['url'] for c in (site.children or []) if isinstance(c, dict) and c.get('url')]
        if chl:
            cat_child_urls.setdefault(site.category, []).extend(chl)
    return by_cat, cat_urls, cat_child_urls, cat_subs, site_map


def _build_subcat_tree(subs, group_index):
    """三级模式(展示层):该大类下任一小分类名含层级分隔符时,构建 tree 供模板走三级渲染。

    不含分隔符返回 None → 模板走原有两级分支,行为与历史完全一致。
    group_index 是大类在页面上的序号(模板 forloop.counter),用来生成 navSub{组}_{父} 锚点;
    折叠状态键用完整 subcat 串,与站点数据、既有 localStorage 键保持一致。
    """
    if not any(sep in s for s in subs if s for sep in NAV_SUBCAT_SEPS):
        return None
    parents = {}
    for s in sorted(k for k in subs if k):
        parent, leaf = _nav_split_subcat(s)
        node = parents.setdefault(parent, {'count': 0, 'leaves': {}})
        node['count'] += len(subs[s])
        node['leaves'].setdefault(leaf, []).extend(subs[s])
    tree = []
    if subs.get(''):
        # 未分类（subcat 为空）也要有固定锚点，否则整理模式拖拽找不到目标容器。
        tree.append({'parent': '', 'count': len(subs['']),
                     'anchor': 'navSubU%d' % group_index,
                     'leaves': [{'leaf': '', 'sites': subs[''], 'full': '', 'anchor': 'navSubU%d' % group_index}]})
    for parent in sorted(parents):
        node = parents[parent]
        ti = len(tree) + 1     # tree 内位置 = 模板 forloop.counter
        leaves, li = [], 0
        for leaf in sorted(node['leaves'], key=lambda x: (x != '', x)):
            li += 1
            leaves.append({
                'leaf': leaf, 'sites': node['leaves'][leaf],
                'full': (parent + ' / ' + leaf) if leaf else parent,
                'anchor': ('navSub2%d_%d_%d' % (group_index, ti, li)) if leaf else ''})
        tree.append({'parent': parent, 'count': node['count'], 'leaves': leaves,
                     'anchor': 'navSub%d_%d' % (group_index, ti)})
    return tree


def _nav_category_names(by_cat, category_rows=None):
    """按页面显示顺序返回分类名与 NavCategory 行。

    主页面、全量站点树接口共用同一口径：保存过分类顺序的按 order 排，
    其余按内置顺序，再按名称补齐；显式创建过的空分类(NavCategory 行但暂无站点)
    也保留在列表中，由调用方决定是否排除隐藏项。

    category_rows 已查好时直接复用，避免同一次请求对 NavCategory 查两遍。
    """
    if category_rows is None:
        category_rows = list(NavCategory.objects.order_by('order', 'name'))
    rows = {r.name: r for r in category_rows}
    if category_rows:
        # 有 NavCategory 行时以它为主序：空分类也按保存顺序保留；站点里多出的分类
        # (导入/新建站点直接写字符串，还没进排序表)按名称排在后面。
        categories = [r.name for r in category_rows]
        extra = sorted(c for c in by_cat if c not in rows)
        return categories + extra, rows
    builtin_order = list(dict.fromkeys(item['category'] for item in DEFAULT_SITES))
    categories = [c for c in builtin_order if c in by_cat] + \
                 sorted(c for c in by_cat if c not in builtin_order)
    return categories, rows


def _nav_subcat_hints(cat_subs):
    """合并站点派生的子分类与显式创建的空子分类，供站点表单 datalist 使用。"""
    out = {c: set(v) for c, v in cat_subs.items()}
    for row in NavSubcategory.objects.all():
        if row.level not in (2, 3) or not row.name:
            continue
        vals = out.setdefault(row.category, set())
        if row.level == 2:
            vals.add(row.name)
        elif row.parent:
            vals.add(row.parent + NAV_SUBCAT_JOIN + row.name)
    return out


def _nav_category_tree_payload(category_rows=None):
    """分类管理面板数据：一级→二级→三级全量树(含空分类与休眠站点计数)。

    站点归属仍是字符串派生；NavSubcategory 只补「显式创建但暂无站点」的二级/三级节点。
    count 为未休眠站点数(与主页面一致)，total 含休眠站点(删除保护按 total 判定)。
    """
    rows = list(category_rows if category_rows is not None else
                NavCategory.objects.order_by('order', 'name'))
    cats = {}

    def ensure_cat(name, hidden=False, order=0):
        if name not in cats:
            cats[name] = {
                'name': name, 'hidden': bool(hidden), 'order': order,
                'count': 0, 'total': 0, 'builtin': name == NAV_BUILTIN_CATEGORY,
                'subcats': {},
            }
        return cats[name]

    def ensure_sub(cat, parent):
        return cat['subcats'].setdefault(
            parent, {'name': parent, 'count': 0, 'total': 0, 'children': {}})

    for row in rows:
        ensure_cat(row.name, row.hidden, row.order)

    for cat_name, subcat, archived in NavSite.objects.values_list('category', 'subcat', 'archived_at'):
        cat = cats.get(cat_name) or ensure_cat(cat_name, False, len(rows))
        cat['total'] += 1
        if archived is None:
            cat['count'] += 1
        parent, leaf = _nav_split_subcat(subcat)
        if not parent:
            continue
        node = ensure_sub(cat, parent)
        node['total'] += 1
        if archived is None:
            node['count'] += 1
        if leaf:
            child = node['children'].setdefault(leaf, {'name': leaf, 'count': 0, 'total': 0})
            child['total'] += 1
            if archived is None:
                child['count'] += 1

    for reg in NavSubcategory.objects.all():
        cat = cats.get(reg.category)
        if cat is None:
            continue
        if reg.level == 2:
            ensure_sub(cat, reg.name)
        elif reg.level == 3 and reg.parent:
            ensure_sub(cat, reg.parent)['children'].setdefault(
                reg.name, {'name': reg.name, 'count': 0, 'total': 0})

    ordered_names = []
    for row in rows:
        if row.name not in ordered_names:
            ordered_names.append(row.name)
    rest = sorted(name for name in cats if name not in set(ordered_names))
    payload = []
    for name in ordered_names + rest:
        cat = cats[name]
        subs = []
        for pname in sorted(cat['subcats']):
            node = cat['subcats'][pname]
            subs.append({
                'name': pname, 'count': node['count'], 'total': node['total'],
                'children': [
                    {'name': lname, 'count': node['children'][lname]['count'],
                     'total': node['children'][lname]['total']}
                    for lname in sorted(node['children'])
                ],
            })
        payload.append({
            'name': cat['name'], 'order': cat['order'], 'hidden': cat['hidden'],
            'count': cat['count'], 'total': cat['total'], 'builtin': cat['builtin'],
            'subcats': subs,
        })
    return payload


def _nav_make_group(category, subs, no):
    """把一个分类的站点字典整理成模板 group；主页面和懒加载接口共用同一套字段。"""
    items = [('', subs.get('', []))] + \
            [(s, subs[s]) for s in sorted(k for k in subs if k)]
    group = {'category': category, 'count': sum(len(v) for v in subs.values()),
             'items': items,
             # 2026-11-23:内置站点分类标记。模板据此输出 data-builtin,
             # 让「显示内置网站」开关能精确隐藏这一组(含目录项/分类条/tab),改名也不误伤
             'builtin': category == NAV_BUILTIN_CATEGORY,
             # 左侧目录二级条目:idx 与模板 navSub{组号}_{idx} 锚点对应(items 的 forloop.counter)
             'sub_links': [(i, s, len(v)) for i, (s, v) in enumerate(items, 1) if s and v],
             'tree': None, 'no': no}
    tree = _build_subcat_tree(subs, no)   # 序号与模板 forloop.counter 对齐
    if tree is not None:
        group['tree'] = tree
        # TOC 三级模式下只列父级(锚点指向父块):2000 站时 TOC 不因多一层而条目爆炸
        group['sub_links'] = [(ti, node['parent'], node['count'])
                              for ti, node in enumerate(tree, 1)
                              if node['parent'] and node['count']]
        group['items'] = []    # 三级模式不再渲染平铺 items,省一份内存
    return group


def _nav_group_sites(group):
    """按模板实际会渲染的层级，取出一个分组里的全部站点对象。"""
    if group.get('tree'):
        return [site for parent in group['tree'] for leaf in parent['leaves']
                for site in leaf['sites']]
    return [site for _subcat, rows in (group.get('items') or []) for site in rows]


def _nav_rendered_sites(groups):
    """首页首屏真正会落到 HTML 的站点：懒加载组只算 preview，其余组算全量。"""
    for group in groups:
        if group.get('lazy'):
            yield from group.get('preview_sites', ())
        else:
            yield from _nav_group_sites(group)


def _nav_replace_group_sites(group, full_by_id):
    """把轻量查询得到的站点对象换成全字段对象；找不到的保持原对象。"""
    if group.get('tree'):
        for parent in group['tree']:
            for leaf in parent['leaves']:
                leaf['sites'] = [full_by_id.get(site.pk, site) for site in leaf['sites']]
    else:
        group['items'] = [(subcat, [full_by_id.get(site.pk, site) for site in rows])
                          for subcat, rows in (group.get('items') or [])]
    if group.get('preview_sites'):
        group['preview_sites'] = [full_by_id.get(site.pk, site)
                                  for site in group['preview_sites']]


def _nav_preview_sites(group, limit):
    """首组过大时只取前 limit 张卡做首屏预览；完整内容仍由分类接口加载。"""
    if limit <= 0:
        return []
    sites = []
    if group.get('tree'):
        for parent in group['tree']:
            for leaf in parent['leaves']:
                for site in leaf['sites']:
                    sites.append(site)
                    if len(sites) >= limit:
                        return sites
    else:
        for _subcat, rows in group['items']:
            for site in rows:
                sites.append(site)
                if len(sites) >= limit:
                    return sites
    return sites


# 主人页整页缓存指纹覆盖的站点渲染列:点击易变的 click_count / usage_score /
# last_click_at 刻意排除,点击后重复请求仍命中;其余模板会读到的字段全部进摘要。
_OWNER_SITE_FINGERPRINT_COLS = (
    'id', 'name', 'url', 'category', 'subcat', 'description', 'note', 'site_title',
    'favicon', 'icon_text', 'icon_color', 'icon_size', 'children', 'alternates',
    'tags', 'order', 'is_builtin', 'archived_at', 'last_check_at', 'last_check_ok',
    'last_check_note', 'last_check_code', 'last_check_ms',
)


def _owner_page_fingerprint():
    """主人页整页缓存的轻量指纹:只 values_list 渲染输入列,不构 ORM 实例。

    覆盖:站点(增删改/分组/排序/归档/体检结果)、分类显隐与顺序、显式子分类、
    工具、墓碑(内置站复活判定)、游客公开范围与答题配置、AI 配置/探活状态、
    令牌开关。点击统计字段不进指纹。
    """
    sites = list(NavSite.objects.values_list(*_OWNER_SITE_FINGERPRINT_COLS).order_by('id'))
    cats = list(NavCategory.objects.values_list('name', 'order', 'hidden').order_by('order', 'name'))
    subs = list(NavSubcategory.objects.values_list(
        'category', 'parent', 'name', 'level').order_by('category', 'parent', 'name'))
    tools = list(NavTool.objects.values_list(
        'name', 'category', 'description', 'favicon', 'file', 'original_filename', 'size'
    ).order_by('category', 'name'))
    tombs = list(NavTombstone.objects.values_list('url').order_by('url'))
    pub = NavPublicConfig.safe_current()
    ai = NavAiConfig.get_solo()
    ai_configured = bool(ai.base_url and ai.model)
    return (
        'owner', sites, cats, subs, tools, tombs,
        (pub.scope, pub.gate_enabled, pub.quiz_question, pub.quiz_answers, pub.quiz_hint),
        (ai_configured, bool(ai_configured and ai.last_check_ok is False)),
        nav_token_enabled(),
    )


def _owner_click_stats():
    """最新点击统计(命中/未命中各跑一次轻量查询),供整页缓存响应注入。"""
    out = {}
    rows = NavSite.objects.values_list('id', 'click_count', 'usage_score', 'last_click_at')
    for sid, clicks, usage, last in rows:
        out[str(sid)] = {
            'c': int(clicks or 0),
            'u': round(float(usage or 0), 6),
            't': int(last.timestamp()) if last else 0,
        }
    return out


@require_http_methods(["GET"])
@ensure_csrf_cookie
def nav_sites(request):
    """网址导航页:内置 + 自定义站点,按 大类 → 直属站点/小分类 两级分组。
    分类顺序可在页面设置里调整;小分类按名称排序,空小分类的站点直接挂在大类下。
    三级(展示层,2026-10-16):小分类名含「 / 」或「 > 」时该大类额外渲染成 大类→父级→子级
    (见 NAV_SUBCAT_SEPS / _nav_split_subcat),不改模型,存量两级数据零影响。

    2026-11-21 单入口:同一个 `/nav/`,令牌命中渲染本页(主人),否则渲染访客只读页
    (`nav/nav_sites.html` 的访客态,网址不变,只读一条公开快照、不查站点/分类表)。
    判定必须在 `NavSite.objects.exists()` 之前,否则访客请求会先把站点库查一遍。"""
    if not nav_is_owner(request):
        return nav_render_guest(request)

    fingerprint = _owner_page_fingerprint()

    def build_context():
        # 一次 count 兼做「要不要播种」与页面总数,不再 exists + count 各查一遍
        total = NavSite.objects.count()
        if not total:
            _seed_nav_sites()
            total = NavSite.objects.count()
        # 拖拽排序过的(order 非空)排前,未排的按 分类+名称 垫底
        lazy_limit = int(getattr(settings, 'NAV_LAZY_MIN_SITES', 200) or 0)
        active_sites = NavSite.objects.filter(archived_at__isnull=True).order_by(
            F('order').asc(nulls_last=True), 'category', 'name')
        # 大库先查轻量骨架；首屏真正渲染的卡片再按 ID 补全字段。小库保持原路径，
        # 避免多一次查询。骨架字段同时覆盖分组、计数、内置站点自愈所需的最小信息。
        light_fields = ('id', 'name', 'url', 'category', 'subcat', 'is_builtin', 'order')
        use_light_sites = lazy_limit > 0 and total > lazy_limit
        sites = list(active_sites.only(*light_fields) if use_light_sites else active_sites)
        # 内置站点被拆组时自愈;正常库不再为它单独查一遍 is_builtin=True
        if _repair_split_builtins(sites=sites):
            sites = list(active_sites.only(*light_fields) if use_light_sites else active_sites)
        by_cat, _cat_urls, _cat_child_urls, cat_subs, _site_map = _collect_site_index(sites, include_links=False)
        category_rows = list(NavCategory.objects.order_by('order', 'name'))
        categories, rows = _nav_category_names(by_cat, category_rows)
        cat_items = [(c, rows[c].hidden if c in rows else False) for c in categories]
        groups = []
        hidden_cats = []
        hidden_site_count = 0
        for c, hidden in cat_items:
            if hidden:
                # 分类被隐藏时整组不进主列表。若所有有站点的分类都被隐藏,页面会只剩空态,
                # 必须把「站还在、只是分类隐藏了」如实告诉用户,否则会被当成数据丢失。
                count = sum(len(v) for v in by_cat.get(c, {}).values())
                if count:
                    hidden_cats.append({'name': c, 'count': count})
                    hidden_site_count += count
                continue
            subs = by_cat.get(c, {})
            groups.append(_nav_make_group(c, subs, len(groups) + 1))

        # 大页面首屏只渲染前若干分类，其余保留标题/目录/锚点，由 IntersectionObserver 按需拉 body。
        # 阈值与首屏站点预算从 settings 读（默认 200 站以上启用、首屏 32 张卡）。
        lazy_budget = max(0, int(getattr(settings, 'NAV_LAZY_INITIAL_SITES', 32) or 0))
        preview_limit = max(0, int(getattr(settings, 'NAV_LAZY_PREVIEW_SITES', 32) or 0))
        visible_total = sum(g['count'] for g in groups)
        seen = 0
        lazy_on = lazy_limit > 0 and visible_total > lazy_limit
        for gi, g in enumerate(groups, 1):
            g['no'] = gi
            # 首组：站点不多就全量保留；站点很多时先给前 preview_limit 张卡，
            # 避免「2000 站全在一个分类」把首屏 HTML 又撑回 4MB。
            g['preview_sites'] = []
            if lazy_on and gi == 1 and g['count'] > preview_limit:
                g['preview_sites'] = _nav_preview_sites(g, preview_limit)
                g['preview_count'] = len(g['preview_sites'])
                g['preview_remaining'] = max(0, g['count'] - g['preview_count'])
                g['lazy'] = True
            else:
                # 后续分类：累计已超过预算，或这一组自己就超过预算，都直接延后——
                # 否则「首组只有 1 个站、第二组 2000 个」会把 2000 个全塞回首屏。
                g['lazy'] = bool(lazy_on and gi > 1 and (seen >= lazy_budget or g['count'] > lazy_budget))
            seen += g['count']
        # 骨架查询只够分组/计数；首屏真正会渲染的卡片按 ID 补全全字段。
        # 懒加载组只补 preview，未渲染部分仍等 api_nav_category_body 再查。
        if use_light_sites:
            render_ids = {site.pk for site in _nav_rendered_sites(groups)}
            if render_ids:
                full_by_id = NavSite.objects.in_bulk(render_ids)
                for group in groups:
                    _nav_replace_group_sites(group, full_by_id)
        # 游客页公开范围与访客准入（主人可在 维护 → 游客页内容 调整）
        # safe_current:线上少跑一次迁移也照样能开页,准入门回退为关闭
        guest_cfg = NavPublicConfig.safe_current()
        context = {
            'nav_base_template': getattr(settings, 'NAV_BASE_TEMPLATE', 'nav/base.html'),
            'groups': groups,
            'total': total,
            # 休眠清单(抽屉「🩺 保养」页下方渲染,服务端一次查出,页面打开零请求)
            'archived': list(NavSite.objects.filter(archived_at__isnull=False).only(
                'id', 'name', 'url', 'category', 'subcat', 'archived_at', 'click_count').order_by('archived_at')),
            'all_categories': categories,
            'cat_items': cat_items,
            # 设置抽屉的分类排序表:40 个分类若服务端逐行渲染 <li> 约 27 KB,
            # 首屏根本看不到;只给紧凑 JSON,由模板内的小脚本在 DOM 解析时生成同款行。
            'cat_items_json': json.dumps([{'n': c, 'h': bool(h)} for c, h in cat_items],
                                         ensure_ascii=False).replace('</', '<\\/'),
            # 整页空态的一键恢复入口:有站点但分类全被隐藏时才有值
            'hidden_cats': hidden_cats,
            'hidden_site_count': hidden_site_count,
            'hidden_cat_names': [h['name'] for h in hidden_cats],
            'tools': list(NavTool.objects.all()),
            # 链接测活索引改为按需接口 api_nav_link_index，避免首页内嵌大 JSON
            'nav_cat_subs_json': json.dumps({c: sorted(s) for c, s in _nav_subcat_hints(cat_subs).items()},
                                            ensure_ascii=False).replace('</', '<\\/'),
            # 顶部搜索框引擎列表(nav_data.NAV_SEARCH_ENGINES)
            'search_engines': NAV_SEARCH_ENGINES,
            # 配了访问令牌才显示「退出主人态」:没配时这个地址本来就是自用版
            'nav_token_enabled': nav_token_enabled(),
            # 游客页公开范围（主人可在 维护 → 游客页内容 切换）
            'nav_guest_scope': guest_cfg.scope,
            # 访客准入答题（同一段设置里配；游客页不渲染这些字段）
            'nav_quiz_enabled': guest_cfg.gate_enabled,
            'nav_quiz_ready': guest_cfg.gate_ready(),
            'nav_quiz_question': guest_cfg.quiz_question,
            'nav_quiz_answers': guest_cfg.quiz_answers,
            'nav_quiz_hint': guest_cfg.quiz_hint,
        }
        # AI 是否已配置(2026-12-18):独立 AI 入口保留并标注未配置/接口异常,
        # 嵌在日常流程里的增强触点(单站 AI 推荐、搜索 0 结果 AI 找站)未配置时静默隐藏。
        ai_cfg = NavAiConfig.get_solo()
        ai_configured = bool(ai_cfg.base_url and ai_cfg.model)
        ai_check_failed = bool(ai_configured and ai_cfg.last_check_ok is False)
        context['nav_ai_configured'] = ai_configured
        context['nav_ai_check_failed'] = ai_check_failed
        # 共享 AI 契约(提示词/任务超时/路由/工具定义)：模板 json_script 输出给前端
        context['nav_ai_spec'] = ai_spec.spec_for_client()
        # 2026-11-07 脚本外置:模板里的 {% url %} 在这里统一算好,交给 #navSiteUrls 配置块
        context['nav_site_urls'] = {
            'categoryBody': reverse('nav_category_body'),
            'siteTree': reverse('nav_site_tree'),
            'siteOrder': reverse('nav_site_order'),
            'fetchMeta': reverse('nav_fetch_meta'),
            'iconUpload': reverse('api_nav_icon_upload'),
            'add': reverse('nav_add'),
            'edit': reverse('nav_edit'),
            'card': reverse('api_nav_site_card'),
            'delete': reverse('nav_delete'),
            'restore': reverse('nav_restore'),
            'toolEdit': reverse('nav_tool_edit'),
            'toolUpload': reverse('nav_tool_upload'),
            'toolDelete': reverse('nav_tool_delete'),
            'unhide': reverse('api_nav_category_unhide'),
            'categoryTree': reverse('api_nav_category_tree'),
            'categoryCreate': reverse('api_nav_category_create'),
            'categoryDelete': reverse('api_nav_category_delete'),
            # 链接测活弹窗数据(2026-12-11):按需拉,不再内联进首页
            'linkIndex': reverse('api_nav_link_index'),
            # 新建/编辑站点时实时判重(2026-12-18):粘贴网址失焦就提示已在库里的哪条
            'checkUrl': reverse('api_nav_check_url'),
            # 前端增强触点是否启用(与 petAiMarkStatus 同步,配置后无需刷新即可生效):
            # 未配置或最近一次探活失败时都静默隐藏,主入口仍保留并标注状态
            'aiConfigured': bool(ai_configured and not ai_check_failed),
            'aiSearch': reverse('api_nav_ai_search'),
        }
        return context

    return render_nav_page(
        request, 'nav/nav_sites.html',
        fingerprint=fingerprint,
        context_factory=build_context,
        stats_provider=_owner_click_stats,
    )


@require_http_methods(["GET"])
def api_nav_link_index(request):
    """链接测活弹窗按需数据(2026-12-11):大类网址 / 子页网址 / 网址→站点。

    以前跟随首页内联成三份 JSON,2000 站时约 218KB、占整页四分之一;
    只有打开测活弹窗才用得到,改成按需拉取,首页不再为它付传输和 JSON.parse。
    口径与首页完全一致:休眠站不参与,备用网址并入大类网址。
    """
    if not nav_is_owner(request):
        return JsonResponse({'status': 'error', 'message': '仅主人可用'}, status=403)
    sites = NavSite.objects.filter(archived_at__isnull=True).order_by(
        F('order').asc(nulls_last=True), 'category', 'name')
    _, cat_urls, cat_child_urls, _, site_map = _collect_site_index(sites)
    return JsonResponse({'status': 'ok', 'catUrls': cat_urls, 'catChildUrls': cat_child_urls, 'siteMap': site_map},
                        json_dumps_params={'ensure_ascii': False})


@require_http_methods(["GET"])
def api_nav_check_url(request):
    """新建/编辑站点时实时判重(2026-12-18)。

    口径与 nav_add / nav_edit 的保存拦截完全一致:同一个 `_normalize_nav_url` 归一化后
    精确匹配(含休眠站,因为保存时也会把它算重复);编辑时用 exclude 排除自己。
    """
    if not nav_is_owner(request):
        return JsonResponse({'status': 'error', 'message': '仅主人可用'}, status=403)
    url = _normalize_nav_url(request.GET.get('url'))
    if not url:
        return JsonResponse({'status': 'ok', 'exists': False})
    qs = NavSite.objects.filter(url=url)
    try:
        exclude = int(request.GET.get('exclude') or 0)
    except (TypeError, ValueError):
        exclude = 0
    if exclude:
        qs = qs.exclude(id=exclude)
    hit = qs.first()
    if not hit:
        return JsonResponse({'status': 'ok', 'exists': False})
    return JsonResponse({
        'status': 'ok', 'exists': True, 'id': hit.id, 'name': hit.name,
        'category': hit.category, 'subcat': hit.subcat,
        'archived': bool(hit.archived_at),
    })


@require_http_methods(["GET"])
def api_nav_category_body(request):
    """按分类返回卡片 HTML，供大页面首屏懒加载（2026-12-02）。

    主页面仍然输出所有分类标题/目录/锚点，但超过阈值的后续分类只放骨架；
    浏览器滚到附近再请求这里。返回的锚点编号沿用主页面的分类序号，所以
    navSub{cat}_{idx} 与左侧目录保持一致。
    """
    if not nav_is_owner(request):
        return JsonResponse({'status': 'error', 'message': '未授权'}, status=403)
    category = str(request.GET.get('category') or '').strip()
    if not category:
        return JsonResponse({'status': 'error', 'message': '缺少分类名'}, status=400)
    try:
        no = int(request.GET.get('no') or 0)
    except (TypeError, ValueError):
        no = 0
    if no < 1 or no > 9999:
        return JsonResponse({'status': 'error', 'message': '分类序号无效'}, status=400)
    # 隐藏分类不参与主列表，也不允许被单独拉回来
    if NavCategory.objects.filter(name=category, hidden=True).exists():
        return JsonResponse({'status': 'error', 'message': '分类不存在'}, status=404)
    sites = list(NavSite.objects.filter(
        category=category, archived_at__isnull=True).order_by(
        F('order').asc(nulls_last=True), 'category', 'name'))
    if not sites:
        return JsonResponse({'status': 'error', 'message': '分类不存在'}, status=404)
    subs = {}
    for site in sites:
        subs.setdefault(site.subcat, []).append(site)
    group = _nav_make_group(category, subs, no)
    html = render_to_string('nav/components/_nav_category_body.html',
                            {'group': group, 'cat_no': no}, request=request)
    return JsonResponse({'status': 'ok', 'category': category,
                         'count': group['count'], 'html': html})


@require_http_methods(["GET"])
@owner_only
def api_nav_site_tree(request):
    """返回全量分类→分组→站点树，供维护面板集中三级排序（2026-12-04 阶段三）。

    与主页面不同，这里不依赖页面 DOM，也不看分类是否隐藏：维护面板需要整理
    隐藏分类和懒加载分类，所以只要分类下还有未休眠站点就返回。分组字段说明：

    - subcat：提交给 `nav_site_order` 的精确值（大类直属为空字符串）；
    - level2 / level3：级联选择器用的二级父组、三级叶子（两级分类的 level3 为空）；
    - count / sites：该显示分组内的站点数与有序站点。

    分类顺序沿用 `_nav_category_names`，与主页面一致；站点顺序沿用 order 非空在前、
    再按分类+名称的既有口径。
    """
    sites = list(NavSite.objects.filter(archived_at__isnull=True).order_by(
        F('order').asc(nulls_last=True), 'category', 'name'))
    by_cat = {}
    for site in sites:
        by_cat.setdefault(site.category, {}).setdefault(site.subcat, []).append(site)
    categories, rows = _nav_category_names(by_cat)
    payload = []
    for category in categories:
        group = _nav_make_group(category, by_cat[category], 0)
        groups = []
        if group['tree'] is not None:
            # 三级展示树：父级本身可能有直属站点（leaf 为空），也可能是纯父节点。
            for node in group['tree']:
                for leaf in node['leaves']:
                    if not leaf['sites']:
                        continue
                    groups.append({
                        'subcat': leaf['full'],
                        'level2': node['parent'],
                        'level3': leaf['leaf'],
                        'count': len(leaf['sites']),
                        'sites': [{'id': s.pk, 'name': s.name, 'url': s.url}
                                  for s in leaf['sites']],
                    })
        else:
            # 两级展示：subcat 即二级分组，没有三级叶子。
            for subcat, group_sites in group['items']:
                if not group_sites:
                    continue
                groups.append({
                    'subcat': subcat,
                    'level2': subcat,
                    'level3': '',
                    'count': len(group_sites),
                    'sites': [{'id': s.pk, 'name': s.name, 'url': s.url}
                              for s in group_sites],
                })
        if not groups:
            continue
        row = rows.get(category)
        payload.append({
            'name': category,
            'hidden': bool(row.hidden) if row else False,
            'builtin': category == NAV_BUILTIN_CATEGORY,
            'count': group['count'],
            'groups': groups,
        })
    return JsonResponse({'status': 'ok', 'categories': payload, 'total': len(sites)})


@require_POST
def api_nav_guest_scope(request):
    """主人后台切换游客页范围：public（全部未隐藏站点）/ builtin（仅内置站点）。

    保存后立即重生成数据库公开快照（本地静态文件作为可选镜像）。任一范围在库里
    没有可公开站点时直接 400，绝不用旧快照覆盖访客页。
    """
    if not nav_is_owner(request):
        return JsonResponse({'status': 'error', 'message': '未授权'}, status=403)
    data, err = _json_body(request)
    if err:
        return err
    scope = str(data.get('scope') or '').strip()
    valid = {NavPublicConfig.SCOPE_PUBLIC, NavPublicConfig.SCOPE_BUILTIN}
    if scope not in valid:
        return JsonResponse({'status': 'error', 'message': 'scope 须为 public 或 builtin'}, status=400)

    try:
        from .management.commands.export_nav_public import public_payload
        payload = public_payload(scope=scope)
    except Exception as exc:
        logger.warning('切换游客页范围前读取站点失败:%s', exc)
        return JsonResponse({'status': 'error', 'message': f'读取站点失败：{exc}'}, status=500)
    if not payload.get('sites'):
        return JsonResponse({
            'status': 'error',
            'message': '当前范围没有可公开的站点，已保留现有访客快照',
        }, status=400)

    try:
        cfg = NavPublicConfig.current()
        cfg.scope = scope
        cfg.save()
    except Exception as exc:
        logger.warning('保存游客页范围失败:%s', exc)
        return JsonResponse({'status': 'error',
                             'message': '数据库还没迁移:请先执行 python manage.py migrate'},
                            status=500)

    snapshot_stale = False
    try:
        from .signals import refresh_public_snapshot_now
        refresh_public_snapshot_now()
    except Exception as exc:
        logger.warning('切换游客页范围后生成快照失败:%s', exc)
        snapshot_stale = True

    body = {
        'status': 'ok',
        'scope': scope,
        'sites': len(payload.get('sites') or []),
        'categories': len(payload.get('categories') or []),
    }
    if snapshot_stale:
        body['snapshot_stale'] = True
        body['message'] = '已保存，但公开快照刷新失败，请检查数据库连接后重试'
    return JsonResponse(body)


@require_POST
@owner_only
def nav_category_order(request):
    """保存分类顺序与显隐:{order: [分类名 或 {name, hidden}, ...]}(整表替换)。"""
    data, err = _json_body(request)
    if err:
        return err
    items = data.get('order')
    if not isinstance(items, list) or not items or len(items) > 200:
        return JsonResponse({'status': 'error', 'message': 'order 须为非空分类数组(≤200)'}, status=400)
    pairs = _parse_category_order_items(items)
    if not pairs:
        return JsonResponse({'status': 'error', 'message': 'order 里没有有效分类名'}, status=400)
    _save_category_order(pairs)
    return JsonResponse({'status': 'ok', 'saved': len(pairs)})


@require_POST
@owner_only
def api_nav_category_unhide(request):
    """空态一键恢复:{names: [分类名, ...]} —— 只把 hidden 改回 False。

    与 nav_category_order 的「整表替换」刻意分开:那个接口会按提交列表重建
    NavCategory 表,没列出的空分类会被一并删掉;这里只翻一列,不碰顺序、
    不删行,避免从一个空态操作顺手抹掉分类表里的其它记录。
    """
    if not nav_is_owner(request):
        return JsonResponse({'status': 'error', 'message': '未授权'}, status=403)
    data, err = _json_body(request)
    if err:
        return err
    names = data.get('names')
    if not isinstance(names, list) or not names:
        return JsonResponse({'status': 'error', 'message': 'names 须为非空数组'}, status=400)
    clean = []
    for raw in names[:200]:
        name = str(raw or '').strip()[:50]
        if name and name not in clean:
            clean.append(name)
    if not clean:
        return JsonResponse({'status': 'error', 'message': '没有有效分类名'}, status=400)
    updated = NavCategory.objects.filter(name__in=clean, hidden=True).update(hidden=False)
    if updated:
        from .signals import schedule_snapshot_refresh
        schedule_snapshot_refresh()   # .update() 不发信号
    return JsonResponse({'status': 'ok', 'updated': updated})


def _schedule_cat_snapshot():
    from .signals import schedule_snapshot_refresh
    schedule_snapshot_refresh()


def _nav_subcat_nodes(category):
    """某大类下已存在的二级父级集合与 (父级, 三级) 叶子集合(站点派生 + 显式节点)。"""
    parents, leaves = set(), set()
    for subcat in NavSite.objects.filter(category=category).values_list('subcat', flat=True):
        parent, leaf = _nav_split_subcat(subcat)
        if parent:
            parents.add(parent)
        if parent and leaf:
            leaves.add((parent, leaf))
    for row in NavSubcategory.objects.filter(category=category):
        if row.level == 2 and row.name:
            parents.add(row.name)
        elif row.level == 3 and row.parent and row.name:
            parents.add(row.parent)
            leaves.add((row.parent, row.name))
    return parents, leaves


def _category_exists(name):
    return (NavCategory.objects.filter(name=name).exists()
            or NavSite.objects.filter(category=name).exists()
            or NavSubcategory.objects.filter(category=name).exists())


def _clean_subcat_part(raw, label):
    value = str(raw or '').strip()
    if not value:
        return '', f'{label}不能为空'
    if len(value) > 50:
        return '', f'{label}最多 50 字'
    if any(sep in value for sep in NAV_SUBCAT_SEPS):
        return '', f'{label}不能包含分类分隔符（/ 或 >）'
    return value, None


@require_http_methods(["GET"])
@owner_only
def api_nav_category_tree(request):
    """分类管理面板数据：一至三级全量树(含空分类与休眠计数)。"""
    return JsonResponse({'status': 'ok', 'categories': _nav_category_tree_payload()})


@require_POST
@owner_only
def api_nav_category_create(request):
    """分类管理面板新建分类：{level:1|2|3, name, category?, parent?}。"""
    data, err = _json_body(request)
    if err:
        return err
    try:
        level = int(data.get('level') or 0)
    except (TypeError, ValueError):
        level = 0
    if level not in (1, 2, 3):
        return JsonResponse({'status': 'error', 'message': 'level 须为 1、2 或 3'}, status=400)
    if level == 1:
        name = str(data.get('name') or '').strip()
        if not name:
            return JsonResponse({'status': 'error', 'message': '分类名称不能为空'}, status=400)
        if len(name) > 50:
            return JsonResponse({'status': 'error', 'message': '分类名称最多 50 字'}, status=400)
        if _category_exists(name):
            return JsonResponse({'status': 'error', 'message': f'分类「{name}」已存在'}, status=409)
        row = _ensure_nav_category(name)
        _schedule_cat_snapshot()
        return JsonResponse({'status': 'ok', 'level': 1, 'name': row.name})

    category = str(data.get('category') or '').strip()
    if not category or len(category) > 50:
        return JsonResponse({'status': 'error', 'message': '所属大类不能为空且最多 50 字'}, status=400)
    if not _category_exists(category):
        return JsonResponse({'status': 'error', 'message': f'大类「{category}」不存在'}, status=404)
    name, msg = _clean_subcat_part(data.get('name'), '分类名称')
    if msg:
        return JsonResponse({'status': 'error', 'message': msg}, status=400)
    parents, leaves = _nav_subcat_nodes(category)
    try:
        if level == 2:
            if name in parents:
                return JsonResponse({'status': 'error', 'message': f'二级分类「{name}」已存在'}, status=409)
            NavSubcategory.objects.create(category=category, parent='', name=name, level=2)
            _schedule_cat_snapshot()
            return JsonResponse({'status': 'ok', 'level': 2, 'category': category, 'name': name})
        parent, msg = _clean_subcat_part(data.get('parent'), '二级分类')
        if msg:
            return JsonResponse({'status': 'error', 'message': msg}, status=400)
        if parent not in parents:
            return JsonResponse({'status': 'error', 'message': f'二级分类「{parent}」不存在'}, status=404)
        if len(parent) + len(NAV_SUBCAT_JOIN) + len(name) > 50:
            return JsonResponse({'status': 'error', 'message': '二级与三级名称组合后超过 50 字上限'}, status=400)
        if (parent, name) in leaves:
            return JsonResponse({'status': 'error', 'message': f'三级分类「{name}」已存在'}, status=409)
        NavSubcategory.objects.create(category=category, parent=parent, name=name, level=3)
        _schedule_cat_snapshot()
        return JsonResponse({'status': 'ok', 'level': 3, 'category': category,
                             'parent': parent, 'name': name})
    except IntegrityError:
        return JsonResponse({'status': 'error', 'message': '同级分类已存在'}, status=409)


@require_POST
@owner_only
def api_nav_category_delete(request):
    """删除空分类节点：{level, category, parent?, leaf?}；分类下仍有站点时返回 409。"""
    data, err = _json_body(request)
    if err:
        return err
    try:
        level = int(data.get('level') or 0)
    except (TypeError, ValueError):
        level = 0
    if level not in (1, 2, 3):
        return JsonResponse({'status': 'error', 'message': 'level 须为 1、2 或 3'}, status=400)
    category = str(data.get('category') or data.get('name') or '').strip()
    if not category:
        return JsonResponse({'status': 'error', 'message': '缺少分类名称'}, status=400)

    if level == 1:
        total = NavSite.objects.filter(category=category).count()
        if total:
            return JsonResponse({
                'status': 'error',
                'message': f'分类「{category}」下还有 {total} 个站点（含休眠），请先移动站点或改为隐藏',
                'count': total,
            }, status=409)
        with transaction.atomic():
            cat_deleted = NavCategory.objects.filter(name=category).delete()[0]
            sub_deleted = NavSubcategory.objects.filter(category=category).delete()[0]
        if not cat_deleted and not sub_deleted:
            return JsonResponse({'status': 'error', 'message': '分类不存在'}, status=404)
        _schedule_cat_snapshot()
        return JsonResponse({'status': 'ok', 'deleted': cat_deleted + sub_deleted})

    parent = str(data.get('parent') or '').strip()
    if not parent or len(parent) > 50:
        return JsonResponse({'status': 'error', 'message': '缺少二级分类名'}, status=400)
    sites = list(NavSite.objects.filter(category=category).values_list('subcat', flat=True))
    if level == 2:
        total = sum(1 for sub in sites if _nav_split_subcat(sub)[0] == parent)
        if total:
            return JsonResponse({
                'status': 'error',
                'message': f'二级分类「{parent}」下还有 {total} 个站点（含休眠），请先移动站点或删除站点',
                'count': total,
            }, status=409)
        with transaction.atomic():
            deleted = NavSubcategory.objects.filter(
                category=category, level=2, name=parent).delete()[0]
            deleted += NavSubcategory.objects.filter(
                category=category, level=3, parent=parent).delete()[0]
        if not deleted:
            return JsonResponse({'status': 'error', 'message': '二级分类不存在'}, status=404)
        _schedule_cat_snapshot()
        return JsonResponse({'status': 'ok', 'deleted': deleted})

    leaf = str(data.get('leaf') or data.get('name') or '').strip()
    if not leaf or len(leaf) > 50:
        return JsonResponse({'status': 'error', 'message': '缺少三级分类名'}, status=400)
    total = sum(1 for sub in sites if _nav_split_subcat(sub) == (parent, leaf))
    if total:
        return JsonResponse({
            'status': 'error',
            'message': f'三级分类「{leaf}」下还有 {total} 个站点（含休眠），请先移动站点或删除站点',
            'count': total,
        }, status=409)
    deleted = NavSubcategory.objects.filter(
        category=category, level=3, parent=parent, name=leaf).delete()[0]
    if not deleted:
        return JsonResponse({'status': 'error', 'message': '三级分类不存在'}, status=404)
    _schedule_cat_snapshot()
    return JsonResponse({'status': 'ok', 'deleted': deleted})


@require_POST
@owner_only
def nav_subcat_rename(request):
    """二级 / 三级分类改名:{category, level, parent, new, leaf?}。

    站点归属是展示层约定(见 NAV_SUBCAT_SEPS)，另由 NavSubcategory 记住尚未挂站点的
    空二级/三级节点；改名要同时更新站点 subcat 字符串与显式节点，撞名则拒绝。
    """
    data, err = _json_body(request)
    if err:
        return err
    category = str(data.get('category') or '').strip()
    parent = str(data.get('parent') or '').strip()
    new = str(data.get('new') or '').strip()
    leaf = str(data.get('leaf') or '').strip()
    try:
        level = int(data.get('level') or 0)
    except (TypeError, ValueError):
        level = 0
    if level not in (2, 3) or not category or not parent or not new:
        return JsonResponse({'status': 'error', 'message': '分类/父级/新名称都不能为空'}, status=400)
    if len(category) > 50 or len(parent) > 50 or len(leaf) > 50:
        return JsonResponse({'status': 'error', 'message': '名称过长(最多 50 字)'}, status=400)
    if len(new) > 50:
        return JsonResponse({'status': 'error', 'message': '名称过长(最多 50 字)'}, status=400)
    if any(sep in new for sep in NAV_SUBCAT_SEPS):
        return JsonResponse({'status': 'error', 'message': '名称不能包含分类分隔符'}, status=400)
    if level == 3 and not leaf:
        return JsonResponse({'status': 'error', 'message': '三级分类名不能为空'}, status=400)
    if (level == 2 and new == parent) or (level == 3 and new == leaf):
        return JsonResponse({'status': 'ok', 'renamed': 0})

    parents, leaves = _nav_subcat_nodes(category)
    if level == 2:
        if parent not in parents:
            return JsonResponse({'status': 'error', 'message': '没有找到这个分类，可能已被改名'}, status=404)
        if new in (parents - {parent}):
            return JsonResponse({'status': 'error', 'message': f'二级分类「{new}」已存在'}, status=409)
        for p, l in leaves:
            if p == parent and len(new) + len(NAV_SUBCAT_JOIN) + len(l) > 50:
                return JsonResponse({'status': 'error',
                                     'message': f'名称过长：与「{l}」组合后超过 50 字上限'}, status=400)
    else:
        if (parent, leaf) not in leaves:
            return JsonResponse({'status': 'error', 'message': '没有找到这个分类，可能已被改名'}, status=404)
        if (parent, new) in (leaves - {(parent, leaf)}):
            return JsonResponse({'status': 'error', 'message': f'三级分类「{new}」已存在'}, status=409)
        if len(parent) + len(NAV_SUBCAT_JOIN) + len(new) > 50:
            return JsonResponse({'status': 'error', 'message': '名称过长：与父级组合后超过 50 字上限'}, status=400)

    rows = list(NavSite.objects.filter(category=category).values_list('pk', 'subcat'))
    updates = {}
    old_to_new = {}
    untouched = set()
    untouched_pairs = set()
    for pk, subcat in rows:
        old_parent, old_leaf = _nav_split_subcat(subcat)
        if level == 2 and old_parent == parent:
            if old_leaf and len(new) + len(NAV_SUBCAT_JOIN) + len(old_leaf) > 50:
                return JsonResponse({'status': 'error',
                                     'message': f'名称过长：与「{old_leaf}」组合后超过 50 字上限'}, status=400)
            new_sub = _compose_nav_subcat(new, old_leaf) if old_leaf else new
        elif level == 3 and old_parent == parent and old_leaf == leaf:
            if len(parent) + len(NAV_SUBCAT_JOIN) + len(new) > 50:
                return JsonResponse({'status': 'error', 'message': '名称过长：与父级组合后超过 50 字上限'}, status=400)
            new_sub = _compose_nav_subcat(parent, new)
        else:
            untouched.add(subcat or '')
            untouched_pairs.add((old_parent, old_leaf))
            continue
        old_key = subcat or ''
        old_to_new[old_key] = new_sub
        if new_sub != old_key:
            updates[pk] = new_sub

    # 改名后多个旧分类塌缩成同一个名字,或撞上未参与改名的同层分类 → 拒绝,绝不静默合并。
    changed_targets = {v for k, v in old_to_new.items() if v != k}
    if len(changed_targets) < len([1 for k, v in old_to_new.items() if v != k]):
        return JsonResponse({'status': 'error', 'message': '改名后多个子分类会重名，请缩短名称'}, status=409)
    if changed_targets & untouched:
        return JsonResponse({'status': 'error', 'message': '目标分类已存在'}, status=409)
    for op, ol in untouched_pairs:
        if level == 2 and op == new:
            return JsonResponse({'status': 'error', 'message': f'二级分类「{new}」已存在'}, status=409)
        if level == 3 and op == parent and ol == new:
            return JsonResponse({'status': 'error', 'message': f'三级分类「{new}」已存在'}, status=409)

    reg_changed = 0
    with transaction.atomic():
        if updates:
            NavSite.objects.bulk_update(
                [NavSite(pk=pk, subcat=new_sub) for pk, new_sub in updates.items()], ['subcat'])
        if level == 2:
            reg_changed += NavSubcategory.objects.filter(
                category=category, level=2, name=parent).update(name=new)
            reg_changed += NavSubcategory.objects.filter(
                category=category, level=3, parent=parent).update(parent=new)
        else:
            reg_changed += NavSubcategory.objects.filter(
                category=category, level=3, parent=parent, name=leaf).update(name=new)
    if not updates and not reg_changed:
        return JsonResponse({'status': 'error', 'message': '没有找到这个分类，可能已被改名'}, status=404)
    _schedule_cat_snapshot()
    return JsonResponse({'status': 'ok', 'renamed': len(updates), 'renamed_nodes': reg_changed})


@require_POST
@owner_only
def nav_category_rename(request):
    """分类改名:{old, new}。

    分类没有独立主表:站点上存的是 category 字符串,排序/显隐在 NavCategory 里各存一行,
    空子分类节点在 NavSubcategory 里；改名必须三处一起改。
    """
    data, err = _json_body(request)
    if err:
        return err
    old = str(data.get('old') or '').strip()
    new = str(data.get('new') or '').strip()
    if not old or not new:
        return JsonResponse({'status': 'error', 'message': 'old / new 都不能为空'}, status=400)
    if len(old) > 50 or len(new) > 50:
        return JsonResponse({'status': 'error', 'message': '分类名最多 50 字'}, status=400)
    if not _category_exists(old):
        return JsonResponse({'status': 'error', 'message': '分类不存在'}, status=404)
    if old == new:
        return JsonResponse({'status': 'ok', 'renamed': 0, 'name': new})
    if _category_exists(new):
        return JsonResponse({'status': 'error', 'message': f'分类「{new}」已存在'}, status=409)
    try:
        with transaction.atomic():
            renamed = NavSite.objects.filter(category=old).update(category=new)
            NavCategory.objects.filter(name=old).update(name=new)
            NavSubcategory.objects.filter(category=old).update(category=new)
    except IntegrityError:
        return JsonResponse({'status': 'error', 'message': f'分类「{new}」已存在'}, status=409)
    _schedule_cat_snapshot()
    return JsonResponse({'status': 'ok', 'renamed': renamed, 'name': new})


@require_POST
def nav_site_order(request):
    """保存卡片拖拽顺序。

    2026-12-03:大页面分类懒加载后,页面 DOM 只包含已加载分类,不能再按
    「未列入 = 清空」处理——否则在维护面板保存一次,屏幕外分类的排序会被整批抹掉。
    现在支持三种写法,都不碰未提交的站点:

    - {category, subcat, order:[id...]}:只重排该分类的某一个显示分组
      (大类直属用 subcat:""),并校验每个 id 都属于这一组;
    - {category, order:[id...]}:只重排该分类,并校验每个 id 都属于该分类;
    - {order:[id...]}:兼容旧的全页拖拽,只更新列出的 id,未列出的保留原 order。

    2026-12-04 阶段二新增 subcat 作用域:主页面「就地组内排序」只提交当前
    二级/三级分组,后端也在同一组内校验,避免跨组 id 混入。分类内按 order=1..N
    局部编号;跨分类/跨组数值是否重复不影响显示,因为主列表先分组再按 order 排。
    隐藏/休眠站既不参与提交,也不会被清空。
    """
    data, err = _json_body(request)
    if err:
        return err
    items = data.get('order')
    if not isinstance(items, list) or not items or len(items) > NAV_SITE_ORDER_MAX:
        return JsonResponse({'status': 'error',
                             'message': f'order 须为站点 id 数组(≤{NAV_SITE_ORDER_MAX})'}, status=400)
    ids, seen = [], set()
    for pk in items:
        try:
            pk = int(pk)
        except (TypeError, ValueError):
            continue
        if pk > 0 and pk not in seen:
            seen.add(pk)
            ids.append(pk)
    if not ids:
        return JsonResponse({'status': 'error', 'message': 'order 里没有有效 id'}, status=400)
    category = str(data.get('category') or '').strip()
    if len(category) > 50:
        return JsonResponse({'status': 'error', 'message': '分类名过长'}, status=400)
    # 可选组作用域:区分「没有传 subcat」和「传了空字符串」。
    # 空字符串是合法的大类直属组,不能当成"没传"退回分类级。
    group_scope = 'subcat' in data
    subcat = ''
    if group_scope:
        raw_subcat = data.get('subcat')
        if raw_subcat is None:
            raw_subcat = ''
        if not isinstance(raw_subcat, str):
            return JsonResponse({'status': 'error', 'message': 'subcat 须为字符串'}, status=400)
        subcat = raw_subcat.strip()
        if len(subcat) > 50:
            return JsonResponse({'status': 'error', 'message': '子分类名过长'}, status=400)
        if not category:
            return JsonResponse({'status': 'error',
                                 'message': 'subcat 作用域必须同时提供 category'}, status=400)
    if category:
        # 局部排序:先把不属于该分类(及该组)的 id 全部挡掉,再做任何写入。
        scoped = NavSite.objects.filter(
            category=category, archived_at__isnull=True, pk__in=ids)
        if group_scope:
            scoped = scoped.filter(subcat=subcat)
        valid_ids = list(scoped.values_list('pk', flat=True))
        if len(valid_ids) != len(ids):
            where = f'分类「{category}」' + (f' / 「{subcat}」分组' if group_scope else '')
            return JsonResponse({'status': 'error',
                                 'message': f'order 中有不属于{where}或已休眠的站点'},
                                status=400)
    with transaction.atomic():
        qs = NavSite.objects.filter(pk__in=ids, archived_at__isnull=True)
        if category:
            qs = qs.filter(category=category)
            if group_scope:
                qs = qs.filter(subcat=subcat)
        by_id = {row.pk: row for row in qs}
        pending = []
        pos = 0
        for pk in ids:
            row = by_id.get(pk)
            if row is None:
                continue
            pos += 1
            row.order = pos
            pending.append(row)
        if pending:
            NavSite.objects.bulk_update(pending, ['order'])
    from .signals import schedule_snapshot_refresh
    schedule_snapshot_refresh()
    result = {'status': 'ok', 'saved': pos, 'scope': category or 'all'}
    if group_scope:
        result['subcat'] = subcat
    return JsonResponse(result)


@require_POST
def nav_site_order_usage(request):
    """把「按常用度」的当前顺序固化为默认顺序(2026-12-26 升级为衰减分)。

    前端「按常用度」只是本机视图(stars-filter.js 按 data-usage 降序重排 DOM,不写库);
    本端点只由设置里的「写入默认顺序」按钮在用户二次确认后调用,把结果落进 NavSite.order。

    口径与前端视图一致:同一个显示分组(category + subcat,与 `/site-order/` 的组作用域
    同口径)内按 usage_score 降序编号 1..N;老数据 usage_score=0 时回退 click_count,
    并列时沿用原显示顺序(现有 order 升序、空 order 排最后,再按名称、id)兜底。
    只处理未休眠站点;休眠站不参与、也不清空其 order。只写 `order` 一列。
    """
    sites = list(NavSite.objects.filter(archived_at__isnull=True).only(
        'id', 'name', 'category', 'subcat', 'click_count', 'usage_score', 'order'))
    groups = {}
    for site in sites:
        groups.setdefault((site.category or '', site.subcat or ''), []).append(site)
    pending = []
    for rows in groups.values():
        rows.sort(key=lambda s: (
            -(s.usage_score if (s.usage_score or 0) > 0 else (s.click_count or 0)),
            s.order is None,
            s.order if s.order is not None else 0,
            s.name or '',
            s.pk,
        ))
        for pos, site in enumerate(rows, 1):
            if site.order != pos:
                site.order = pos
                pending.append(site)
    if pending:
        with transaction.atomic():
            NavSite.objects.bulk_update(pending, ['order'])
    from .signals import schedule_snapshot_refresh
    schedule_snapshot_refresh()
    return JsonResponse({'status': 'ok', 'saved': len(pending), 'total': len(sites),
                         'groups': len(groups)})


@require_POST
def nav_fetch_meta(request):
    """添加站点时抓取对方首页的 <title>、favicon 和 meta description(用户主动提供网址,本机自用工具)。"""
    data, err = _json_body(request)
    if err:
        return err
    url = _normalize_nav_url(data.get('url'))
    if not url:
        return JsonResponse({'status': 'error', 'message': '请先填写网址'}, status=400)
    try:
        _guard_public_url(url)   # 用户填什么就取什么,先挡内网/非法 scheme(SSRF)
    except ValueError as exc:
        reason = str(exc)
        # 2026-11-25:本机 DNS/代理把域名指到内网段时(如 github.com → 192.168.x.x),
        # 原话"不允许访问内网地址"对用户没有解释力,换成人话;部署环境 DNS 正常不会命中。
        if '内网' in reason:
            reason = ('这个域名在这台机器上被解析到了内网地址(常见于本地代理 / DNS 劫持),'
                      '换网络环境再试,或手动填写')
        return JsonResponse({'status': 'error',
                             'message': f'抓取失败:{reason}(可手动填写名称)'}, status=502)
    try:
        # _safe_get:302 到内网也要在跳到那一层时被拦住(裸 requests.get 会自动跟跳)
        response = _safe_get(url, timeout=8, headers={'User-Agent': _NAV_META_UA}, stream=True)
        response.raise_for_status()
    except Exception as exc:   # 外网失败是常态(墙/证书/超时),提示让用户手填即可
        logger.debug('抓取站点元信息失败 %s:%s', url, exc)
        return JsonResponse({'status': 'error', 'message': '抓取失败:无法访问该网址(可手动填写名称)'}, status=502)
    final_url = response.url or url
    if urlparse(final_url).scheme not in ('http', 'https'):
        try:
            response.close()
        except Exception:
            pass
        return JsonResponse({'status': 'error', 'message': '仅支持 http/https 网址'}, status=502)
    # 只流式读前 400KB(旧代码 response.content 会把几十 MB 直链整包读进内存)
    body = _read_response_capped(response, NAV_META_READ_MAX)
    meta = _parse_site_meta(final_url, body)
    # 同一次抓取顺带检测"内容新地址"(旧站放新域名公告之类),零额外请求
    moved = _parse_moved_urls(final_url, _decode_nav_html(body[:NAV_MOVED_READ_MAX]))
    if moved:
        meta['moved'] = moved
    meta['status'] = 'ok'
    return JsonResponse(meta)


def _compose_subcat_checked(data):
    """站点保存接口用：二级+三级超长时明确报错，不再静默截断。"""
    first = str(data.get('subcat') or '').strip()
    second = str(data.get('subcat2') or '').strip()
    if len(first) > 50 or len(second) > 50:
        return None, JsonResponse({'status': 'error', 'message': '子分类名称最多 50 字'}, status=400)
    if first and second and len(first) + len(NAV_SUBCAT_JOIN) + len(second) > 50:
        return None, JsonResponse(
            {'status': 'error', 'message': '二级与三级分类名称组合后超过 50 字上限'}, status=400)
    return _compose_nav_subcat(first, second), None


@require_POST
def nav_add(request):
    data, err = _json_body(request)
    if err:
        return err
    name = (data.get('name') or '').strip()[:100]
    url = _normalize_nav_url(data.get('url'))
    category = (data.get('category') or '').strip()[:50] or '自定义'
    subcat, sub_err = _compose_subcat_checked(data)
    if sub_err:
        return sub_err
    description = (data.get('description') or '').strip()[:200]
    note = _clean_nav_note(data.get('note'))
    site_title = (data.get('site_title') or '').strip()[:200]
    favicon = _clean_nav_favicon(data.get('favicon'))
    icon_text = (data.get('icon_text') or '').strip()[:8]
    icon_color = _clean_icon_color(data.get('icon_color'))
    try:
        icon_size = max(0, min(64, int(data.get('icon_size') or 0)))
    except (TypeError, ValueError):
        icon_size = 0
    if not name or not url:
        return JsonResponse({'status': 'error', 'message': '名称和网址不能为空'}, status=400)
    if NavSite.objects.filter(url=url).exists():
        return JsonResponse({'status': 'error', 'message': '该网址已在导航中'}, status=400)
    children = _clean_nav_children(data.get('children'))
    alternates = _clean_nav_children(data.get('alternates'))
    tags = _clean_nav_tags(data.get('tags'))
    try:
        obj = NavSite.objects.create(name=name, url=url, category=category, subcat=subcat,
                                     description=description, note=note,
                                     site_title=site_title,
                                     favicon=favicon, icon_text=icon_text, icon_color=icon_color,
                                     icon_size=icon_size, children=children, alternates=alternates,
                                     tags=tags)
    except IntegrityError:
        # exists() 与 create() 之间仍可能被并发请求插入同 URL;唯一约束兜底,别把 500 抛给前端
        return JsonResponse({'status': 'error', 'message': '该网址已在导航中'}, status=400)
    return JsonResponse({'status': 'ok', 'id': obj.id})


@require_POST
def nav_delete(request):
    """删除站点:同时把这一行原样返回,前端 toast 上给"撤销"按钮(见 nav_restore)。"""
    data, err = _json_body(request)
    if err:
        return err
    try:
        pk = int(data.get('id'))
    except (TypeError, ValueError):
        return JsonResponse({'status': 'error', 'message': '无效 id'}, status=400)
    obj = NavSite.objects.filter(id=pk).first()
    if not obj:
        return JsonResponse({'status': 'error', 'message': '条目未找到'}, status=404)
    row = dict(_site_row(obj), is_builtin=obj.is_builtin)
    was_builtin = obj.is_builtin
    url = obj.url
    obj.delete()
    if was_builtin and url in {item['url'] for item in DEFAULT_SITES}:
        NavTombstone.objects.get_or_create(url=url)
    return JsonResponse({'status': 'ok', 'site': row})


@require_POST
def nav_restore(request):
    """撤销删除:把 nav_delete 返回的那一行重新入库(同一套清洗规则)。
    网址已被重新添加时冲突,直接报错而不是覆盖用户新加的那条。"""
    data, err = _json_body(request)
    if err:
        return err
    item = data.get('site')
    if not isinstance(item, dict):
        return JsonResponse({'status': 'error', 'message': '缺少 site 数据'}, status=400)
    name = (item.get('name') or '').strip()[:100]
    url = _normalize_nav_url(item.get('url'))
    if not name or not url:
        return JsonResponse({'status': 'error', 'message': '名称和网址不能为空'}, status=400)
    if NavSite.objects.filter(url=url).exists():
        return JsonResponse({'status': 'error', 'message': '该网址已重新添加,无需恢复'}, status=400)
    try:
        obj = NavSite.objects.create(url=url, is_builtin=bool(item.get('is_builtin')),
                                     **_site_defaults(item))
    except IntegrityError:
        return JsonResponse({'status': 'error', 'message': '该网址已重新添加,无需恢复'}, status=400)
    return JsonResponse({'status': 'ok', 'id': obj.id})


@require_POST
def nav_edit(request):
    """编辑站点:可改名称/网址/大类/小分类/简介/子网页(内置条目也可改,恢复内置会覆盖)。"""
    data, err = _json_body(request)
    if err:
        return err
    try:
        pk = int(data.get('id'))
    except (TypeError, ValueError):
        return JsonResponse({'status': 'error', 'message': '无效 id'}, status=400)
    obj = NavSite.objects.filter(id=pk).first()
    if not obj:
        return JsonResponse({'status': 'error', 'message': '条目未找到'}, status=404)
    name = (data.get('name') or '').strip()[:100]
    url = _normalize_nav_url(data.get('url'))
    if not name or not url:
        return JsonResponse({'status': 'error', 'message': '名称和网址不能为空'}, status=400)
    if NavSite.objects.filter(url=url).exclude(id=pk).exists():
        return JsonResponse({'status': 'error', 'message': '该网址已在导航中'}, status=400)
    subcat, sub_err = _compose_subcat_checked(data)
    if sub_err:
        return sub_err
    obj.name = name
    obj.url = url
    obj.category = (data.get('category') or '').strip()[:50] or '自定义'
    obj.subcat = subcat
    obj.description = (data.get('description') or '').strip()[:200]
    obj.note = _clean_nav_note(data.get('note'))
    obj.site_title = (data.get('site_title') or '').strip()[:200]
    obj.favicon = _clean_nav_favicon(data.get('favicon'))
    obj.icon_text = (data.get('icon_text') or '').strip()[:8]
    obj.icon_color = _clean_icon_color(data.get('icon_color'))
    try:
        obj.icon_size = max(0, min(64, int(data.get('icon_size') or 0)))
    except (TypeError, ValueError):
        obj.icon_size = 0
    obj.children = _clean_nav_children(data.get('children'))
    obj.alternates = _clean_nav_children(data.get('alternates'))
    obj.tags = _clean_nav_tags(data.get('tags'))
    # 显式列字段,别把 click_count 整行写回去:点卡片走的是 update(click_count=F(...)+1),
    # 全行 save 会用编辑前读到的旧计数盖掉并发的那几次点击
    try:
        obj.save(update_fields=['name', 'url', 'category', 'subcat', 'description', 'note',
                                'site_title',
                                'favicon', 'icon_text', 'icon_color', 'icon_size',
                                'children', 'alternates', 'tags'])
    except IntegrityError:
        # 同上:唯一 URL 在并发编辑时由数据库兜底
        return JsonResponse({'status': 'error', 'message': '该网址已在导航中'}, status=400)
    return JsonResponse({'status': 'ok', 'id': obj.id})


@require_POST
def api_nav_site_card(request):
    """保存一条站点后,原地重绘这一张卡片(2026-12-13)。

    旧做法是保存成功就 location.reload():改一个字也要付一次白屏,滚动位置、
    展开的折叠、正开着的弹窗全丢。这里用首屏同一份 `_nav_site_card.html`
    渲染新卡片,前端把旧节点换掉即可,视觉与 SSR 100% 同源,不必另写一套拼装。
    """
    data, err = _json_body(request)
    if err:
        return err
    try:
        pk = int(data.get('id'))
    except (TypeError, ValueError):
        return JsonResponse({'status': 'error', 'message': '无效 id'}, status=400)
    obj = NavSite.objects.filter(id=pk, archived_at__isnull=True).first()
    if not obj:
        return JsonResponse({'status': 'error', 'message': '条目未找到'}, status=404)
    html = render_to_string('nav/components/_nav_site_card.html',
                            {'site': obj}, request=request)
    # 换分类时两边的计数要一起改,否则标题旁的「12」会和实际卡片数对不上。
    # 直接查库计数,不数 DOM:筛选/懒加载时 DOM 里的数量本就不等于总数。
    counts = {}
    for cat in {(data.get('old_category') or '').strip(), obj.category}:
        if not cat:
            continue
        counts[cat] = NavSite.objects.filter(category=cat, archived_at__isnull=True).count()
    return JsonResponse({'status': 'ok', 'id': obj.id, 'html': html, 'counts': counts,
                         'category': obj.category, 'subcat': obj.subcat,
                         'name': obj.name, 'url': obj.url})


@require_POST
def nav_move(request):
    """拖拽卡片到左侧目录换分类:只改大类/小分类两个字段(其余字段不动)。"""
    data, err = _json_body(request)
    if err:
        return err
    try:
        pk = int(data.get('id'))
    except (TypeError, ValueError):
        return JsonResponse({'status': 'error', 'message': '无效 id'}, status=400)
    obj = NavSite.objects.filter(id=pk).first()
    if not obj:
        return JsonResponse({'status': 'error', 'message': '条目未找到'}, status=404)
    category = (data.get('category') or '').strip()[:50]
    if not category:
        return JsonResponse({'status': 'error', 'message': '缺少目标分类'}, status=400)
    obj.category = category
    obj.subcat = _compose_nav_subcat(data.get('subcat'), data.get('subcat2'))
    obj.save(update_fields=['category', 'subcat'])
    return JsonResponse({'status': 'ok', 'id': obj.id,
                         'category': obj.category, 'subcat': obj.subcat})


@require_http_methods(['GET', 'POST'])
@owner_only
def api_nav_alt_swap(request):
    """体检篮"试备用"(2026-10-26 点单):GET ?id= 返回该站备用列表;
    POST {id, new_url} 把备用提升为主站,旧主站转入 alternates(可手动换回)。"""
    if request.method == 'GET':
        try:
            pk = int(request.GET.get('id'))
        except (TypeError, ValueError):
            return JsonResponse({'status': 'error', 'message': '无效 id'}, status=400)
        obj = NavSite.objects.filter(id=pk).first()
        if not obj:
            return JsonResponse({'status': 'error', 'message': '条目未找到'}, status=404)
        return JsonResponse({'status': 'ok', 'alternates': obj.alternates or []})
    data, err = _json_body(request)
    if err:
        return err
    try:
        pk = int(data.get('id'))
    except (TypeError, ValueError):
        return JsonResponse({'status': 'error', 'message': '无效 id'}, status=400)
    obj = NavSite.objects.filter(id=pk).first()
    if not obj:
        return JsonResponse({'status': 'error', 'message': '条目未找到'}, status=404)
    new_url = _normalize_nav_url(data.get('new_url'))
    if not new_url:
        return JsonResponse({'status': 'error', 'message': '网址不能为空'}, status=400)
    if new_url == obj.url:
        return JsonResponse({'status': 'error', 'message': '该网址已是主站'}, status=400)
    alts = [a for a in (obj.alternates or []) if isinstance(a, dict) and a.get('url')]
    hit = next((a for a in alts if _normalize_nav_url(a['url']) == new_url), None)
    if not hit:
        return JsonResponse({'status': 'error', 'message': '该网址不在备用列表里'}, status=400)
    old_url = obj.url
    obj.url = new_url
    obj.alternates = _clean_nav_children(
        [a for a in alts if _normalize_nav_url(a['url']) != new_url]
        + [{'name': obj.name, 'url': old_url}])
    obj.save(update_fields=['url', 'alternates'])
    return JsonResponse({'status': 'ok', 'url': obj.url, 'alternates': obj.alternates})


def _archive_flag(raw):
    """休眠开关取值:on 缺省为真;字符串按 '0'/'false'/'no'/'off'/空串 判假,其余判真。"""
    if raw is None:
        return True
    if isinstance(raw, str):
        return raw.strip().lower() not in ('', '0', 'false', 'no', 'off')
    return bool(raw)


@require_POST
def api_nav_archive(request):
    """休眠 / 唤醒(2026-10-30 点单):{id, on} —— on=true 收起来(记下 archived_at),
    on=false 唤醒(清空)。**只动这一个字段**:名称/分类/子页/备用/标签/星标/点击数/体检记录全不碰。
    休眠站不再出现在分类里(nav_sites 已排除),但仍在库里、仍计入「共 N 个站点」。"""
    data, err = _json_body(request)
    if err:
        return err
    try:
        pk = int(data.get('id'))
    except (TypeError, ValueError):
        return JsonResponse({'status': 'error', 'message': '无效 id'}, status=400)
    obj = NavSite.objects.filter(id=pk).first()
    if not obj:
        return JsonResponse({'status': 'error', 'message': '条目未找到'}, status=404)
    on = _archive_flag(data.get('on', True))
    obj.archived_at = timezone.now() if on else None
    obj.save(update_fields=['archived_at'])
    return JsonResponse({'status': 'ok', 'id': obj.id, 'archived': on})


@require_POST
def api_nav_batch(request):
    """多选批量操作(2026-10-26 点单 1):{action, ids, payload}。
    action: category(批量换分类/清小分类) | tags(并集追加标签) | delete(批量删,返回整行供撤销)
    | archive / unarchive(批量休眠·唤醒,2026-10-30)。"""
    data, err = _json_body(request)
    if err:
        return err
    action = str(data.get('action') or '')
    try:
        ids = [int(i) for i in (data.get('ids') or [])]
    except (TypeError, ValueError):
        return JsonResponse({'status': 'error', 'message': '无效 ids'}, status=400)
    ids = ids[:500]
    if not ids:
        return JsonResponse({'status': 'error', 'message': '没有选中任何站点'}, status=400)
    sites = list(NavSite.objects.filter(id__in=ids))
    if not sites:
        return JsonResponse({'status': 'error', 'message': '条目未找到'}, status=404)
    if action == 'category':
        category = str(data.get('category') or '').strip()[:50]
        subcat = _compose_nav_subcat(data.get('subcat'), data.get('subcat2'))
        if not category:
            return JsonResponse({'status': 'error', 'message': '目标大类不能为空'}, status=400)
        for s in sites:
            s.category = category
            s.subcat = subcat
        with transaction.atomic():
            NavSite.objects.bulk_update(sites, ['category', 'subcat'])
        from .signals import schedule_snapshot_refresh
        schedule_snapshot_refresh()   # bulk_update 不发 post_save
        return JsonResponse({'status': 'ok', 'updated': len(sites)})
    if action == 'tags':
        tags = data.get('tags')
        if not isinstance(tags, list):
            return JsonResponse({'status': 'error', 'message': 'tags 须为数组'}, status=400)
        clean = _clean_nav_tags(tags)
        if not clean:
            return JsonResponse({'status': 'error', 'message': '标签不能为空'}, status=400)
        for s in sites:
            # 与单站编辑同一套限制:单标签 <=10 字、每站 <=8 个;合并后超限截断而不是无限增长
            s.tags = sorted(_clean_nav_tags(list(s.tags or []) + clean))
        with transaction.atomic():
            NavSite.objects.bulk_update(sites, ['tags'])
        from .signals import schedule_snapshot_refresh
        schedule_snapshot_refresh()   # bulk_update 不发 post_save
        return JsonResponse({'status': 'ok', 'updated': len(sites)})
    if action in ('archive', 'unarchive'):
        on = (action == 'archive')
        with transaction.atomic():
            NavSite.objects.filter(id__in=[s.pk for s in sites]).update(
                archived_at=timezone.now() if on else None)
        from .signals import schedule_snapshot_refresh
        schedule_snapshot_refresh()
        return JsonResponse({'status': 'ok', 'updated': len(sites), 'archived': on})
    if action == 'delete':
        rows = []
        with transaction.atomic():
            for s in sites:
                rows.append(dict(_site_row(s), is_builtin=s.is_builtin))
                s.delete()
        return JsonResponse({'status': 'ok', 'deleted': len(rows), 'rows': rows})
    return JsonResponse({'status': 'error', 'message': '未知操作'}, status=400)


_HYGIENE_TRACK_PREFIXES = ('utm_', 'fbclid', 'gclid', 'msclkid', 'igshid', 'mc_eid', '_hsenc', '_hsmi', 'ref_src', 'ref_url')


_HYGIENE_TRACK_KEYS = {'si'}


def _hygiene_url(url):
    """返回清理后的 URL;不适用(非 http(s))或无变化则原样返回。"""
    from urllib.parse import urlsplit, urlunsplit, parse_qsl, urlencode
    raw = str(url or '').strip()
    parts = urlsplit(raw)
    if parts.scheme.lower() not in ('http', 'https') or not parts.netloc:
        return raw
    scheme = parts.scheme.lower()
    host = parts.netloc.lower()
    if host.endswith(':80') and scheme == 'http':
        host = host[:-3]
    if host.endswith(':443') and scheme == 'https':
        host = host[:-4]
    qs = [(k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True)
          if k.lower() not in _HYGIENE_TRACK_KEYS and not k.lower().startswith(_HYGIENE_TRACK_PREFIXES)]
    path = parts.path
    if path.endswith('/') and len(path) > 1:
        path = path.rstrip('/')
    new = urlunsplit((scheme, host, path, urlencode(qs), ''))
    return new if new != raw else raw


@require_http_methods(['GET', 'POST'])
@owner_only
def api_nav_hygiene(request):
    """GET:扫描全库可清理项(跟踪参数/尾斜杠/大写 host);POST {items:[{id, from}]} 应用。
    冲突保护:清理后的 URL 若与其他站点重复,该条跳过(去重合并是另一件事,不混进来)。"""
    if request.method == 'GET':
        rows = list(NavSite.objects.only('id', 'name', 'url').order_by('id'))
        all_urls = {s.url: s.id for s in rows}
        items = []
        for s in rows:
            new = _hygiene_url(s.url)
            if new == s.url:
                continue
            if new in all_urls and all_urls[new] != s.id:
                items.append({'id': s.id, 'name': s.name, 'old': s.url, 'new': new, 'conflict': True})
                continue
            all_urls.pop(s.url, None)
            all_urls[new] = s.id
            items.append({'id': s.id, 'name': s.name, 'old': s.url, 'new': new})
        return JsonResponse({'status': 'ok', 'scanned': len(rows), 'items': items[:500]})
    data, err = _json_body(request)
    if err:
        return err
    items = data.get('items')
    if not isinstance(items, list) or not items:
        return JsonResponse({'status': 'error', 'message': '没有要清理的条目'}, status=400)
    clean_items = items[:500]
    wanted = []
    for it in clean_items:
        if not isinstance(it, dict):
            continue
        try:
            wanted.append(int(it.get('id') or 0))
        except (TypeError, ValueError):
            continue
    by_id = NavSite.objects.in_bulk(wanted)
    existing_urls = set(NavSite.objects.values_list('url', flat=True))
    applied = 0
    pending = []
    with transaction.atomic():
        for it in clean_items:
            if not isinstance(it, dict):
                continue
            try:
                sid = int(it.get('id') or 0)
            except (TypeError, ValueError):
                continue
            s = by_id.get(sid)
            if not s or s.url != it.get('from'):
                continue   # 页面打开期间数据变过,跳过防误改
            cleaned = _hygiene_url(s.url)
            if cleaned == s.url:
                continue
            if cleaned in existing_urls and cleaned != s.url:
                continue   # 清理后会和其他站撞车 → 跳过(去重合并是另一件事)
            existing_urls.discard(s.url)
            existing_urls.add(cleaned)
            s.url = cleaned
            pending.append(s)
            applied += 1
        if pending:
            NavSite.objects.bulk_update(pending, ['url'])
    if pending:
        from .signals import schedule_snapshot_refresh
        schedule_snapshot_refresh()
    return JsonResponse({'status': 'ok', 'applied': applied})


def _nav_dup_key(url):
    """重复判定用的归一化键(2026-12-05):忽略协议、www.、末尾斜杠、#片段和跟踪参数,
    其余查询串保留 —— 同一页面 ?id=1 / ?id=2 是两个内容,不能一概算重复。
    与 `_hygiene_url` 的区别:那个要把 URL 改成一个更好看的版本,这个只用于配对,不改数据。"""
    from urllib.parse import urlsplit, parse_qsl, urlencode
    parts = urlsplit(str(url or '').strip())
    if parts.scheme.lower() not in ('http', 'https') or not parts.netloc:
        return ''
    try:
        host = (parts.hostname or '').lower()
        port = parts.port
    except ValueError:
        return ''
    if host.startswith('www.'):
        host = host[4:]
    if port and not ((port == 80 and parts.scheme.lower() == 'http')
                     or (port == 443 and parts.scheme.lower() == 'https')):
        host = '%s:%d' % (host, port)
    path = parts.path.rstrip('/') or '/'
    qs = [(k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True)
          if k.lower() not in _HYGIENE_TRACK_KEYS and not k.lower().startswith(_HYGIENE_TRACK_PREFIXES)]
    qs.sort()   # 参数顺序不同仍是同一条链接
    return host + path + (('?' + urlencode(qs)) if qs else '')


@require_http_methods(['GET', 'POST'])
@owner_only
def api_nav_duplicates(request):
    """重复站点(2026-12-05):GET 按归一化 URL 找库内重复;POST {keep, drop[]} 保留一条、其余休眠。

    这里只做「同一条网址的不同写法/重复收藏」,不做同域名聚簇 —— 同一站点的不同页面
    是正常收藏,聚簇会天天误报。合并也不删数据:被合并的只是 archived_at 打上时间,
    随时能在「保养 → 休眠中」原样唤醒。"""
    sites = list(NavSite.objects.filter(archived_at__isnull=True).order_by('id'))
    if request.method == 'GET':
        buckets = {}
        for s in sites:
            key = _nav_dup_key(s.url)
            if key:
                buckets.setdefault(key, []).append(s)
        groups = []
        for key, rows in buckets.items():
            if len(rows) < 2:
                continue
            rows.sort(key=lambda s: (-s.click_count, s.id))   # 默认推荐保留点得最多的那条
            groups.append({'key': key, 'sites': [
                {'id': s.id, 'name': s.name, 'url': s.url, 'category': s.category,
                 'subcat': s.subcat, 'clicks': s.click_count} for s in rows]})
        groups.sort(key=lambda g: (-len(g['sites']), g['key']))
        return JsonResponse({'status': 'ok', 'scanned': len(sites), 'groups': groups[:200]})

    data, err = _json_body(request)
    if err:
        return err
    try:
        keep = int(data.get('keep'))
    except (TypeError, ValueError):
        return JsonResponse({'status': 'error', 'message': '无效的保留项'}, status=400)
    raw_drop = data.get('drop')
    if not isinstance(raw_drop, list) or not raw_drop:
        return JsonResponse({'status': 'error', 'message': '没有要合并的条目'}, status=400)
    drop_ids = []
    for x in raw_drop[:200]:
        try:
            i = int(x)
        except (TypeError, ValueError):
            continue
        if i != keep:
            drop_ids.append(i)
    keep_obj = NavSite.objects.filter(id=keep).first()
    if not keep_obj:
        return JsonResponse({'status': 'error', 'message': '保留项不存在'}, status=404)
    key = _nav_dup_key(keep_obj.url)
    if not key:
        return JsonResponse({'status': 'error', 'message': '保留项网址无法归一化'}, status=400)
    now = timezone.now()
    archived = []
    pending = []
    with transaction.atomic():
        for s in NavSite.objects.filter(id__in=drop_ids, archived_at__isnull=True):
            if _nav_dup_key(s.url) != key:
                continue   # 页面打开期间数据变过:只合并同一个键,绝不误休眠别的站
            s.archived_at = now
            pending.append(s)
            archived.append(s.id)
        if pending:
            NavSite.objects.bulk_update(pending, ['archived_at'])
    if pending:
        from .signals import schedule_snapshot_refresh
        schedule_snapshot_refresh()
    return JsonResponse({'status': 'ok', 'kept': keep, 'archived': archived})


NAV_USAGE_HALF_LIFE_DAYS = 14.0   # 最近点击权重:14 天衰减一半


@require_POST
def api_nav_click(request):
    """点击埋点:click_count + 1，同时按 14 天半衰期累积 usage_score（Frecency）。

    usage_score=0 的历史数据先以 click_count 为基数再叠本次点击，避免升级后老站归零。
    """
    data, err = _json_body(request)
    if err:
        return err
    try:
        pk = int(data.get('id'))
    except (TypeError, ValueError):
        return JsonResponse({'status': 'error', 'message': '无效 id'}, status=400)
    now = timezone.now()
    try:
        with transaction.atomic():
            site = NavSite.objects.select_for_update().only(
                'id', 'click_count', 'usage_score', 'last_click_at').get(pk=pk)
            score = site.usage_score if (site.usage_score or 0) > 0 else float(site.click_count or 0)
            if site.last_click_at:
                elapsed_days = max(0.0, (now - site.last_click_at).total_seconds() / 86400.0)
                score *= 0.5 ** (elapsed_days / NAV_USAGE_HALF_LIFE_DAYS)
            score += 1.0
            NavSite.objects.filter(pk=pk).update(
                click_count=F('click_count') + 1, usage_score=score, last_click_at=now)
    except NavSite.DoesNotExist:
        return JsonResponse({'status': 'error', 'message': '条目未找到'}, status=404)
    return JsonResponse({'status': 'ok', 'usage_score': round(score, 6),
                         'last_click_at': int(now.timestamp())})


def _nav_order_scope(site):
    """同一展示分组内的其它站点:大类 +(有二级时)二级,空二级单独一组;休眠站不参与排序。"""
    qs = NavSite.objects.filter(category=site.category, archived_at__isnull=True)
    qs = qs.filter(subcat=site.subcat) if site.subcat else qs.filter(subcat='')
    return qs.exclude(pk=site.pk)


def _nav_order_rows(site):
    """按当前顺序返回整组(id, order):None 排最后,便于找邻居;休眠站不参与排序。"""
    from django.db.models import F
    qs = NavSite.objects.filter(category=site.category, archived_at__isnull=True)
    qs = qs.filter(subcat=site.subcat) if site.subcat else qs.filter(subcat='')
    return list(qs.order_by(F('order').asc(nulls_last=True), 'id').values_list('id', 'order'))


NAV_ORDER_STEP = 1000
NAV_ORDER_LIMIT = 10 ** 6   # 反复置顶/置底会让极值越漂越远,超过这个量级就整组归一化


@require_POST
def nav_site_pin(request):
    """置顶/置底(2026-11-12):只写 1 行,order 用 1000 步长,不做全表重排。"""
    data, err = _json_body(request)
    if err:
        return err
    try:
        site = NavSite.objects.get(pk=int(data.get('id')))
    except (TypeError, ValueError, NavSite.DoesNotExist):
        return JsonResponse({'status': 'error', 'message': '条目未找到'}, status=404)
    where = (data.get('where') or 'top').strip().lower()
    if where not in ('top', 'bottom'):
        return JsonResponse({'status': 'error', 'message': 'where 只能是 top 或 bottom'}, status=400)
    from django.db.models import Max, Min
    agg = _nav_order_scope(site).aggregate(lo=Min('order'), hi=Max('order'))
    if where == 'bottom':
        site.order = (agg['hi'] if agg['hi'] is not None else 0) + 1000
    else:
        site.order = (agg['lo'] - 1000) if agg['lo'] is not None else 1000

    # 反复置顶会把 order 推到很大的负数(置底同理),长期用下来数值区间会失控。
    # 越过阈值就把整组按当前显示顺序重编成 1000 步长 —— 只在这一种情况下才写多行。
    if abs(site.order) > NAV_ORDER_LIMIT:
        rest = [pk for pk, _ in _nav_order_rows(site) if pk != site.pk]
        seq = ([site.pk] + rest) if where == 'top' else (rest + [site.pk])
        with transaction.atomic():
            NavSite.objects.bulk_update(
                [NavSite(pk=pk, order=(i + 1) * NAV_ORDER_STEP) for i, pk in enumerate(seq)],
                ['order'])
        site.order = (1 if where == 'top' else len(seq)) * NAV_ORDER_STEP
        from .signals import schedule_snapshot_refresh
        schedule_snapshot_refresh()   # bulk_update 不发 post_save
        return JsonResponse({'status': 'ok', 'order': site.order, 'renumbered': True})

    site.save(update_fields=['order'])
    return JsonResponse({'status': 'ok', 'order': site.order})


@require_POST
def nav_site_swap(request):
    """与相邻站点交换位置:正常只写 2 行;遇到空/重复 order 才整组重编号一次。"""
    data, err = _json_body(request)
    if err:
        return err
    try:
        site = NavSite.objects.get(pk=int(data.get('id')))
    except (TypeError, ValueError, NavSite.DoesNotExist):
        return JsonResponse({'status': 'error', 'message': '条目未找到'}, status=404)
    direction = (data.get('dir') or 'up').strip().lower()
    if direction not in ('up', 'down'):
        return JsonResponse({'status': 'error', 'message': 'dir 只能是 up 或 down'}, status=400)

    rows = _nav_order_rows(site)
    ids = [r[0] for r in rows]
    if site.pk not in ids:
        return JsonResponse({'status': 'error', 'message': '条目不在当前分组'}, status=400)
    idx = ids.index(site.pk)
    swap_with = idx - 1 if direction == 'up' else idx + 1
    if swap_with < 0 or swap_with >= len(rows):
        return JsonResponse({'status': 'ok', 'moved': False})

    orders = {pk: order for pk, order in rows}
    a, b = site.pk, rows[swap_with][0]
    oa, ob = orders.get(a), orders.get(b)

    with transaction.atomic():
        if oa is None or ob is None or oa == ob:
            # 首次排序:整组按当前顺序编成 1000 的稀疏序列,再交换
            fresh = {}
            for pos, pk in enumerate(ids, start=1):
                fresh[pk] = pos * 1000
            oa, ob = fresh[a], fresh[b]
            fresh[a], fresh[b] = ob, oa
            objs = [NavSite(pk=pk, order=val) for pk, val in fresh.items()]
            NavSite.objects.bulk_update(objs, ['order'])
        else:
            NavSite.objects.filter(pk=a).update(order=ob)
            NavSite.objects.filter(pk=b).update(order=oa)
    from .signals import schedule_snapshot_refresh
    schedule_snapshot_refresh()
    return JsonResponse({'status': 'ok', 'moved': True})
