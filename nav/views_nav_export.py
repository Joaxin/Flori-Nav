# nav/views_nav_export.py
"""导出 HTML / 书签、导入、重置(2026-11-07 从 nav/views.py 按域拆出)。

公共常量与站点字段工具在 `views_nav_base`;`views.py` 只是回填门面。
"""

from .views_nav_base import owner_only, _json_body, _nav_payload, _nav_real_description, _normalize_nav_url, _parse_category_order_items, _save_category_order, _seed_nav_sites, _site_defaults, logger
from django.views.decorators.http import require_POST, require_http_methods
from .views_nav_tools import _nav_tool_sanitize_text

from .models import NavSite, NavCategory, NavSubcategory, NavTool, NavTombstone
from .nav_data import DEFAULT_SITES, NAV_BUILTIN_CATEGORY
from . import import_clean
from django.db import transaction
from django.http import HttpResponse, JsonResponse
from html import escape as _html_escape
import base64
import json
import re
import uuid


NAV_IMPORT_MAX_BYTES = 32 * 1024 * 1024


class _ImportFileCleanup:
    """导入失败回滚时清掉本次新写入的工具文件(NavTool.file.save(..., save=True) 已落盘)。"""
    def __enter__(self):
        self.files = []
        return self

    def track(self, fieldfile):
        if fieldfile:
            self.files.append(fieldfile)

    def __exit__(self, exc_type, exc, tb):
        if exc_type is not None:
            for f in self.files:
                try:
                    f.delete(save=False)
                except Exception:
                    pass
        return False


@require_http_methods(["GET"])
@owner_only
def nav_export(request):
    # 2026-11-24 复核:全量导出含全部站点/子页/备用地址,配了令牌时不能再让访客直接下走
    response = HttpResponse(content_type='application/json; charset=utf-8')
    response['Content-Disposition'] = 'attachment; filename="nav_sites.json"'
    response.write(json.dumps(_nav_payload(), ensure_ascii=False, indent=2))
    return response


def _bookmark_a_line(s):
    """站点 → Netscape 书签的一行 <DT><A>(名称缺失时退回网址)。"""
    href = _html_escape(s.get('url') or '', quote=True)
    name = _html_escape(s.get('name') or s.get('url') or '')
    desc = (s.get('description') or '').strip()
    line = f'<DT><A HREF="{href}">{name}</A>'
    if desc:
        line += f'\n<DD>{_html_escape(desc)}'
    return line


def _subcat_parts(sub):
    """`视频 / 图生视频` → ['视频', '图生视频'];与页面的 NAV_SUBCAT_SEPS 保持同义。"""
    return [p.strip() for p in re.split(r'\s+[/>]\s+', sub or '') if p.strip()]


def _render_subtree(subs, lines):
    """把小分类按分隔符拆成真正的嵌套文件夹。

    以前三级分类会被写成 `<H3>视频 / 图生视频</H3>` 这样一整个名字,浏览器里看是平的一层;
    现在按层级建树,导出后在 Chrome/Firefox 里也是「视频 → 图生视频」两级目录。
    """
    tree, direct = {}, []
    for sub, items in subs.items():
        if not sub:
            direct = items
            continue
        parts = _subcat_parts(sub)
        if not parts:
            direct = items
            continue
        node = tree
        for part in parts[:-1]:
            node = node.setdefault(part, {'kids': {}, 'sites': []})['kids']
        node.setdefault(parts[-1], {'kids': {}, 'sites': []})['sites'].extend(items)

    def emit(node):
        for name in sorted(node):
            entry = node[name]
            lines.append(f'<DT><H3>{_html_escape(name)}</H3>')
            lines.append('<DL><p>')
            for s in entry['sites']:
                lines.append(_bookmark_a_line(s))
            emit(entry['kids'])
            lines.append('</DL><p>')

    emit(tree)
    for s in direct:
        lines.append(_bookmark_a_line(s))


@require_http_methods(["GET"])
@owner_only
def nav_export_bookmark(request):
    """导出为浏览器书签(Netscape Bookmark 格式):大类 → 文件夹、小分类 → 子文件夹,
    Chrome/Edge/Firefox 的「导入收藏夹」可直接读回。站点范围与 JSON 导出一致
    (自定义 + 改过的内置),只读 _nav_payload,不维护第二套序列化。"""
    payload = _nav_payload()
    by_cat = {}
    for s in payload['sites']:
        by_cat.setdefault(s.get('category') or '自定义', {}).setdefault(
            s.get('subcat') or '', []).append(s)
    lines = ['<!DOCTYPE NETSCAPE-Bookmark-file-1>',
             '<!-- This is an automatically generated file. It will be read by browsers. -->',
             '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
             '<TITLE>Bookmarks</TITLE>',
             '<H1>Bookmarks</H1>',
             '<DL><p>']
    for cat in sorted(by_cat):
        subs = by_cat[cat]
        lines.append(f'<DT><H3>{_html_escape(cat)}</H3>')
        lines.append('<DL><p>')
        # 二级/三级 → 嵌套文件夹；⚠️ 直属站点已由 _render_subtree 按 direct 追加，勿再补 subs[''] 否则重复
        _render_subtree(subs, lines)
        lines.append('</DL><p>')
    lines.append('</DL><p>')
    response = HttpResponse('\n'.join(lines), content_type='text/html; charset=utf-8')
    response['Content-Disposition'] = 'attachment; filename="nav_bookmarks.html"'
    return response


@require_POST
def nav_import(request):
    """导入 JSON:接受导出格式 {sites:[...], tools:[...], category_order:[...]} 或裸数组(sites);
    sites 按 url、tools 按 name upsert,幂等;老文件缺的新字段取默认值,
    v8 才有的图标/点击数在缺键时保持本机原值(导入旧文件不再抹掉它们)。"""
    file = request.FILES.get('nav_file')
    if not file:
        return JsonResponse({'status': 'error', 'message': '未找到上传的文件'}, status=400)
    if not file.name.lower().endswith('.json'):
        return JsonResponse({'status': 'error', 'message': '请上传 .json 文件'}, status=400)
    if getattr(file, 'size', 0) > NAV_IMPORT_MAX_BYTES:
        return JsonResponse({'status': 'error',
                             'message': f'JSON 文件超过 {NAV_IMPORT_MAX_BYTES // 1024 // 1024}MB 上限'},
                            status=400)
    raw = file.read()
    if len(raw) > NAV_IMPORT_MAX_BYTES:
        return JsonResponse({'status': 'error',
                             'message': f'JSON 文件超过 {NAV_IMPORT_MAX_BYTES // 1024 // 1024}MB 上限'},
                            status=400)
    text = None
    for encoding in ('utf-8-sig', 'gbk'):
        try:
            text = raw.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    if text is None:
        return JsonResponse({'status': 'error', 'message': '文件编码错误,请保存为 UTF-8'}, status=400)
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError as exc:
        return JsonResponse({'status': 'error', 'message': f'JSON 格式错误: {exc}'}, status=400)
    if isinstance(parsed, dict):
        sites = parsed.get('sites') or []
        tools = parsed.get('tools') or []
        category_order = parsed.get('category_order') or []
        subcategories = parsed.get('subcategories') or []
        deleted_builtins = parsed.get('deleted_builtins') or []
    else:
        sites, tools, category_order, subcategories, deleted_builtins = parsed, [], [], [], []
    if not isinstance(sites, list) or not isinstance(tools, list):
        return JsonResponse({'status': 'error', 'message': 'JSON 须含 sites / tools 数组'}, status=400)
    if not isinstance(subcategories, list) or not isinstance(deleted_builtins, list):
        return JsonResponse({'status': 'error', 'message': 'JSON 的 subcategories / deleted_builtins 须为数组'}, status=400)
    if not sites and not tools and not category_order and not subcategories and not deleted_builtins:
        # 纯排序文件也合法(导出可只含 category_order,内置站点不计入导出)
        return JsonResponse({'status': 'error', 'message': 'JSON 中没有可导入的站点、工具或排序'}, status=400)
    created_count = 0
    updated_count = 0
    wiped_count = 0
    skipped_builtin = 0
    builtin_urls = {item['url'] for item in DEFAULT_SITES}
    # 覆盖导入(2026-11-24 用户点名):先清空现有站点再导入,和默认的「合并/upsert」二选一。
    # 只删 NavSite,分类显隐/排序(NavCategory)与工具保留 —— 那些是配置不是书签内容。
    wipe = request.POST.get('wipe') == '1'
    # 预先取现有简介:原来在循环里逐条查(每行一次 SELECT),400 条导入就是 400 次往返。
    # 只有"简介为空/是书签兜底文案"的行才用到它,但一次 IN 查询就能全给。
    _need = []
    for item in sites:
        if isinstance(item, dict):
            _u = _normalize_nav_url(item.get('url'))
            if _u:
                _need.append(_u)
    existing_rows = {} if wipe else {
        row.url: row for row in NavSite.objects.filter(url__in=_need)
    }
    old_desc = {u: row.description for u, row in existing_rows.items()}
    existing_builtin_urls = {u for u, row in existing_rows.items() if row.is_builtin}
    cleanup = _ImportFileCleanup()
    with cleanup:
        with transaction.atomic():
            wiped_builtin_urls = []
            if wipe:
                wiped_builtin_urls = [u for u in NavSite.objects.filter(is_builtin=True)
                                      .values_list('url', flat=True) if u in builtin_urls]
                wiped_count = NavSite.objects.count()
                NavSite.objects.all().delete()
                if wiped_builtin_urls:
                    NavTombstone.objects.bulk_create(
                        [NavTombstone(url=u) for u in wiped_builtin_urls],
                        ignore_conflicts=True)
                existing_rows = {}
                old_desc = {}
                existing_builtin_urls = set()
            to_create, to_update, by_url = [], [], {}
            imported_builtin_urls = []
            dirty_fields = set()
            counted_urls = set()
            seen_tool_names = set()
            for item in sites:
                if not isinstance(item, dict):
                    continue
                name = (item.get('name') or '').strip()[:100]
                url = _normalize_nav_url(item.get('url'))
                if not name or not url:
                    continue
                incoming_builtin = bool(item.get('is_builtin')) and url in builtin_urls
                # 同 URL 命中内置站点时，仅自带 is_builtin: true 的本应用备份允许更新，防止内置分组被拆散。
                if url in existing_builtin_urls and not incoming_builtin:
                    skipped_builtin += 1
                    continue
                defaults = _site_defaults(item)
                if incoming_builtin:
                    defaults['is_builtin'] = True
                    imported_builtin_urls.append(url)
                # 空串与「书签分类:xxx」占位文案不能覆盖已有真简介
                desc_in = defaults['description']
                if not desc_in or not _nav_real_description(desc_in):
                    old = old_desc.get(url)
                    if not desc_in and old:
                        defaults.pop('description')          # 空串不覆盖任何非空简介
                    elif old and _nav_real_description(old):
                        defaults.pop('description')          # 兜底文案不覆盖真简介
                target = by_url.get(url)
                if target is None:
                    target = existing_rows.get(url)
                    if target is None:
                        target = NavSite(url=url, **defaults)
                        to_create.append(target)
                        if url not in counted_urls:
                            created_count += 1
                            counted_urls.add(url)
                    else:
                        for key, value in defaults.items():
                            setattr(target, key, value)
                        target.pk = None   # 走 INSERT ... ON CONFLICT(url) DO UPDATE,避开 pk 冲突
                        existing_rows[url] = target
                        to_update.append(target)
                        if url not in counted_urls:
                            updated_count += 1
                            counted_urls.add(url)
                    by_url[url] = target
                else:
                    # 同一批里重复 URL:按出现顺序覆盖前一条;计数只记一行,不重复累加
                    for key, value in defaults.items():
                        setattr(target, key, value)
                dirty_fields.update(defaults.keys())
            if to_create:
                NavSite.objects.bulk_create(to_create, batch_size=200)
            if to_update and dirty_fields:
                NavSite.objects.bulk_create(
                    to_update, batch_size=200, update_conflicts=True, unique_fields=['url'],
                    update_fields=sorted(dirty_fields))
            if imported_builtin_urls:
                # 导入里重新出现的内置站清掉旧墓碑,防止之后又被当成已删除
                NavTombstone.objects.filter(url__in=imported_builtin_urls).delete()
            if created_count or updated_count or wiped_count:
                from .signals import schedule_snapshot_refresh
                schedule_snapshot_refresh()
            for item in tools:
                if not isinstance(item, dict):
                    continue
                name = (item.get('name') or '').strip()[:100]
                if not name:
                    continue
                try:
                    raw = base64.b64decode(item.get('html_b64') or '')
                except Exception as exc:   # 工具HTML不是合法 base64=整条工具被丢掉,影响导入结果
                    logger.warning('工具 HTML 不是合法 base64(name=%s):%s', name, exc)
                    continue
                text = _nav_tool_sanitize_text(raw)
                if text is None:
                    continue
                # 统一转码为 UTF-8 落盘:服务端(nav_tool_open)只按 UTF-8 解,
                # 存原始 GBK 字节会导致中文工具页打开必乱码
                raw = text.encode('utf-8')
                from django.core.files.base import ContentFile
                tool = NavTool.objects.filter(name=name).first()
                created = tool is None
                if created:
                    tool = NavTool(name=name)
                tool.category = (item.get('category') or '').strip()[:50] or '我的工具'
                tool.description = (item.get('description') or '').strip()[:200]
                tool.favicon = (item.get('favicon') or '').strip()[:2000]
                tool.original_filename = (item.get('original_filename') or name)[:200]
                tool.size = len(raw)
                old_file = None
                if tool.file and tool.file.name:
                    old_file = (tool.file.storage, tool.file.name)
                tool.file.save(f'{uuid.uuid4().hex}.html', ContentFile(raw), save=True)
                cleanup.track(tool.file)
                # 旧文件等事务提交后再删:中途回滚不会先把旧工具文件弄丢
                if old_file and old_file[1] != tool.file.name:
                    def _drop_old(storage=old_file[0], name=old_file[1]):
                        try:
                            storage.delete(name)
                        except Exception:
                            pass
                    transaction.on_commit(_drop_old)
                if name not in seen_tool_names:
                    seen_tool_names.add(name)
                    if created:
                        created_count += 1
                    else:
                        updated_count += 1
            if isinstance(category_order, list) and category_order:
                pairs = _parse_category_order_items(category_order[:200])
                if pairs:
                    _save_category_order(pairs)
            for item in subcategories:
                if not isinstance(item, dict):
                    continue
                category = (item.get('category') or '').strip()[:50]
                name = (item.get('name') or '').strip()[:50]
                if not category or not name:
                    continue
                try:
                    level = int(item.get('level') or 2)
                except (TypeError, ValueError):
                    level = 2
                if level not in (2, 3):
                    level = 2
                parent = (item.get('parent') or '').strip()[:50] if level == 3 else ''
                NavCategory.objects.get_or_create(name=category)
                NavSubcategory.objects.get_or_create(
                    category=category, level=level, parent=parent, name=name)
            for raw_url in deleted_builtins:
                url = _normalize_nav_url(raw_url)
                if not url or url not in builtin_urls or url in imported_builtin_urls:
                    continue
                NavSite.objects.filter(url=url, is_builtin=True).delete()
                NavTombstone.objects.get_or_create(url=url)
    return JsonResponse({'status': 'ok', 'created': created_count, 'updated': updated_count, 'wiped': wiped_count, 'skipped_builtin': skipped_builtin})


@require_POST
def nav_reset(request):
    from .signals import schedule_snapshot_refresh
    # 「恢复内置站点」= 清掉全部删除墓碑,重新播种所有内置站；整体事务提交后只刷一次快照
    with transaction.atomic():
        NavTombstone.objects.all().delete()
        count = _seed_nav_sites()
        # 「恢复内置站点」的语义是让它们重新可见:若这个分类之前被设为隐藏,
        # 只补数据会让页面继续空白,用户会以为恢复失败。
        NavCategory.objects.filter(name=NAV_BUILTIN_CATEGORY, hidden=True).update(hidden=False)
        schedule_snapshot_refresh()
    return JsonResponse({'status': 'ok', 'seeded': count, 'total': NavSite.objects.count()})



NAV_IMPORT_CLEAN_MAX = 5000   # 一次清洗最多处理多少条（2154 条 Firefox 收藏夹绰绰有余）


@require_POST
@owner_only
def api_nav_import_clean(request):
    """批量导入自动清洗（2026-12-31）：去噪标题 / 补 ≤20 字简介 / 对齐库内三级分类。

    只做纯数据清洗，不写库；浏览器书签导入预览拿到结果后再走原来的分批 nav_import。"""
    data, err = _json_body(request)
    if err:
        return err
    raw_items = data.get('items')
    if not isinstance(raw_items, list) or not raw_items:
        return JsonResponse({'status': 'error', 'message': 'items 须为非空数组'}, status=400)
    overflow = max(0, len(raw_items) - NAV_IMPORT_CLEAN_MAX)
    cleaned, stats = import_clean.clean_import_items(raw_items, limit=NAV_IMPORT_CLEAN_MAX)
    return JsonResponse({'status': 'ok', 'items': cleaned, 'stats': stats,
                         'truncated': overflow},
                        json_dumps_params={'ensure_ascii': False})
