# nav/import_clean.py
"""批量导入自动清洗（2026-12-31 审计第七节蓝图 4 剩余项）。

纯函数流水线，浏览器书签导入预览调用 `/api/nav/import/clean/`：
- 去噪标题：去掉「- 百度搜索」、`_百度搜索`、尾部「官网 / 首页 / 登录」等噪声；
- 补 ≤20 字简介：原简介为空或只有旧版「书签分类:」占位时，用分类 + 站名生成短简介；
- 对齐三级分类：把导入文件夹名对齐到库里已有大类 / 二三级小分类的规范写法；
- 同源主/子页合并由前端预览负责（优先首页/最短路径为主站，其余作为子页），这里提供纯函数供复用/测试。
"""
import re
import unicodedata
from collections import defaultdict
from urllib.parse import urlparse

from .models import NavCategory, NavSite, NavSubcategory

TITLE_MAX = 100
DESC_FALLBACK_MAX = 20
DESC_REAL_MAX = 200
CAT_MAX = 50

# 搜索页/浏览器标签页常见的尾巴；只清理明确的噪声，不碰「Vue - 渐进式框架」这类真标题
_SEARCH_NOISE_SUFFIXES = (
    ' - 百度搜索', '_百度搜索', ' | 百度搜索', '_百度一下', ' - 谷歌搜索',
    ' | 谷歌搜索', ' - google 搜索', ' | google 搜索', ' - bing 搜索',
)
_TRAILING_NOISE_WORDS = '官方网站|官网首页|官方首页|官网|登录页|登录|首页|主页'
_GLUED_NOISE_WORDS = '官方网站|官网首页|官方首页|官网'

_MULTI_SUFFIX = (
    'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'co.uk', 'org.uk',
    'ac.uk', 'co.jp', 'ne.jp', 'co.kr', 'com.hk', 'com.tw', 'com.au',
    'com.br', 'com.mx', 'com.sg', 'com.tr', 'com.ru',
)


def _collapse(s):
    return re.sub(r'\s+', ' ', str(s or '')).strip()


def clean_title(raw, url=''):
    """去噪标题：保留主体名称，清掉搜索尾巴、官网/首页/登录等噪声与首尾分隔符。"""
    original = _collapse(raw)
    if not original:
        return ''
    s = original
    low = s.lower()
    for suffix in _SEARCH_NOISE_SUFFIXES:
        if low.endswith(suffix) and len(s) > len(suffix):
            s = s[:-len(suffix)].rstrip(' \t-–—|｜_·•/')
            low = s.lower()
    s = re.sub(r'\s*[-–—|｜_·•/]\s*(?:' + _TRAILING_NOISE_WORDS + r')\s*$', '', s)
    m = re.match(r'^(.{2,}?)(' + _GLUED_NOISE_WORDS + r')$', s)
    if m and m.group(1).strip():
        s = m.group(1).rstrip(' \t-–—|｜_·•/')
    s = re.sub(r'^[\s\-–—|｜_·•/]+', '', s)
    s = re.sub(r'[\s\-–—|｜_·•/]+$', '', s)
    s = _collapse(s)
    if not s:
        try:
            host = (urlparse(str(url or '')).hostname or '').lower()
        except Exception:
            host = ''
        s = (host[4:] if host.startswith('www.') else host) or original
    return s[:TITLE_MAX]


def _clip20(s):
    s = _collapse(s)
    if len(s) <= DESC_FALLBACK_MAX:
        return s
    return s[:DESC_FALLBACK_MAX - 1] + '…'


def fallback_description(name, category='', subcat=''):
    """原简介缺失时补一条 ≤20 字简介：`大类·末级小类｜站名`（超长截断加省略号）。"""
    name = _collapse(name)
    cat = _collapse(category)
    sub = _collapse(subcat)
    if sub:
        leaf = re.split(r'\s*(?:/|>|＞)\s*', sub)[-1].strip() or sub
    else:
        leaf = ''
    cat_part = '·'.join([p for p in (cat, leaf) if p])
    if cat_part and name:
        return _clip20(cat_part + '｜' + name)
    return _clip20(cat_part or name)


def is_real_description(desc):
    d = _collapse(desc)
    return bool(d) and not d.startswith('书签分类:')


def _norm_label(s):
    s = unicodedata.normalize('NFKC', str(s or '')).lower()
    s = re.sub(r'[\s|｜/\-–—_·•,，.。:：;；!?！？()（）\[\]【】<>《》\'"“”‘’]+', '', s)
    return s


def build_catalog():
    """读取库里现有分类命名：大类、每个大类下的小分类路径（含显式空分类节点）。"""
    cat_names = []
    cat_seen = set()
    subs_by_cat = defaultdict(set)

    def add_cat(name):
        name = _collapse(name)[:CAT_MAX]
        if name and name not in cat_seen:
            cat_seen.add(name)
            cat_names.append(name)

    for name in NavCategory.objects.order_by('order', 'id').values_list('name', flat=True):
        add_cat(name)
    for cat, sub in NavSite.objects.filter(archived_at__isnull=True).values_list('category', 'subcat'):
        add_cat(cat)
        sub = _collapse(sub)[:CAT_MAX]
        if sub:
            subs_by_cat[_collapse(cat)[:CAT_MAX]].add(sub)
    for row in NavSubcategory.objects.all().order_by('category', 'level', 'parent', 'name'):
        cat = _collapse(row.category)[:CAT_MAX]
        if not cat:
            continue
        add_cat(cat)
        if row.level == 3 and _collapse(row.parent):
            path = f'{_collapse(row.parent)} / {_collapse(row.name)}'
        else:
            path = _collapse(row.name)
        if path:
            subs_by_cat[cat].add(path[:CAT_MAX])

    categories = sorted(set(cat_names) | set(subs_by_cat.keys()), key=lambda x: (-len(x), x))
    category_map = {}
    for c in categories:
        n = _norm_label(c)
        if n and n not in category_map:
            category_map[n] = c
    subcats = {c: sorted(subs_by_cat.get(c, set())) for c in categories}
    subcat_map = {}
    segment_map = {}
    leaf_map = {}
    for c, paths in subcats.items():
        pm = {}
        sm = {}
        lm = defaultdict(set)
        for path in paths:
            n = _norm_label(path)
            if n and n not in pm:
                pm[n] = path
            parts = [p.strip() for p in re.split(r'\s*(?:/|>|＞)\s*', path) if p.strip()]
            for part in parts:
                pn = _norm_label(part)
                if pn and pn not in sm:
                    sm[pn] = part
            if parts:
                ln = _norm_label(parts[-1])
                if ln:
                    lm[ln].add(path)
        subcat_map[c] = pm
        segment_map[c] = sm
        leaf_map[c] = {k: next(iter(v)) for k, v in lm.items() if len(v) == 1}
    return {
        'categories': categories,
        'category_map': category_map,
        'subcats': subcats,
        'subcat_map': subcat_map,
        'segment_map': segment_map,
        'leaf_map': leaf_map,
    }


def _match_category(raw_cat, catalog):
    n = _norm_label(raw_cat)
    if not n:
        return raw_cat, False
    cmap = catalog.get('category_map') or {}
    if n in cmap:
        return cmap[n], cmap[n] != raw_cat
    # 宽松匹配：导入文件夹常带「素材」「资源」等后缀，或目录写成「设计 / 素材」
    best = ''
    for c in catalog.get('categories') or []:
        nc = _norm_label(c)
        if len(nc) < 2:
            continue
        if nc.startswith(n) or n.startswith(nc):
            if len(nc) > len(best):
                best = c
    if best:
        return best, best != raw_cat
    return raw_cat, False


def _align_subcat(category, raw_subcat, catalog):
    raw = _collapse(raw_subcat)[:CAT_MAX]
    if not raw:
        return '', False
    pm = (catalog.get('subcat_map') or {}).get(category) or {}
    sm = (catalog.get('segment_map') or {}).get(category) or {}
    lm = (catalog.get('leaf_map') or {}).get(category) or {}
    if not pm and not sm:
        return raw, False
    n = _norm_label(raw)
    if n in pm:
        out = pm[n]
        return out, out != raw
    if n in lm:   # 只写了三级叶子：唯一对应某条「二级 / 三级」时补全
        out = lm[n]
        return out, out != raw
    parts = [p.strip() for p in re.split(r'\s*(?:/|>|＞)\s*', raw) if p.strip()]
    if len(parts) > 1:
        mapped = [sm.get(_norm_label(p), p) for p in parts]
        joined = ' / '.join(mapped)
        jn = _norm_label(joined)
        out = pm.get(jn, joined)
        return out, out != raw
    pn = _norm_label(raw)
    if pn in sm:
        out = sm[pn]
        return out, out != raw
    return raw, False


def align_category(raw_cat, raw_subcat, catalog):
    """对齐分类写法；返回 (category, subcat, category_changed, subcat_changed)。

    - 大类去空白/标点/大小写归一后与现有大类精确匹配，再做包含匹配（取最长的唯一候选）；
    - 若大类字段里塞了「设计 / 素材」两级而 subcat 为空，则拆成大类 + 小分类；
    - 小分类依次尝试：完整路径精确匹配 → 三级叶子唯一补全 → 分段规范名匹配。
    """
    orig_cat = _collapse(raw_cat)[:CAT_MAX]
    orig_sub = _collapse(raw_subcat)[:CAT_MAX]
    raw_cat, raw_sub = orig_cat, orig_sub
    cat = raw_cat
    sub = raw_sub
    if raw_cat and not raw_sub and re.search(r'\s*(?:/|>|＞)\s*', raw_cat):
        parts = [p.strip() for p in re.split(r'\s*(?:/|>|＞)\s*', raw_cat) if p.strip()]
        if len(parts) >= 2:
            raw_cat = parts[0][:CAT_MAX]
            sub = ' / '.join(parts[1:])[:CAT_MAX]
            cat = raw_cat
    aligned_cat, _ = _match_category(cat, catalog)
    if aligned_cat != cat:
        cat = aligned_cat
    out_sub, _ = _align_subcat(cat, sub, catalog)
    return cat, out_sub, cat != orig_cat, out_sub != orig_sub


def clean_import_item(item, catalog):
    """清洗单条导入书签；返回 (cleaned_dict, flags)。"""
    raw_name = str(item.get('name') or '')
    url = _collapse(item.get('url'))[:2048]
    raw_desc = str(item.get('description') or '')
    raw_cat = str(item.get('category') or '')
    raw_sub = str(item.get('subcat') or '')
    name = clean_title(raw_name, url)
    if not name:
        try:
            host = (urlparse(url).hostname or '').lower()
            name = host[4:] if host.startswith('www.') else host
        except Exception:
            name = ''
    desc_in = _collapse(raw_desc)
    if is_real_description(desc_in):
        desc = desc_in[:DESC_REAL_MAX]
        desc_filled = False
    else:
        desc = fallback_description(name, raw_cat, raw_sub)
        desc_filled = bool(desc)
    cat, sub, cat_changed, sub_changed = align_category(raw_cat, raw_sub, catalog)
    cleaned = {
        'name': name, 'url': url, 'description': desc,
        'category': cat, 'subcat': sub, 'desc_auto': desc_filled,
    }
    flags = {
        'title': name != _collapse(raw_name),
        'desc_filled': desc_filled,
        'category': cat_changed,
        'subcat': sub_changed,
    }
    return cleaned, flags


def clean_import_items(items, catalog=None, limit=5000):
    """批量清洗（保持输入顺序与条数）；返回 (cleaned_list, stats)。"""
    catalog = catalog or build_catalog()
    out = []
    stats = {'total': 0, 'titles': 0, 'descriptions': 0, 'categories': 0, 'subcats': 0}
    for item in list(items or [])[:max(1, int(limit or 5000))]:
        if not isinstance(item, dict):
            continue
        cleaned, flags = clean_import_item(item, catalog)
        out.append(cleaned)
        stats['total'] += 1
        if flags['title']:
            stats['titles'] += 1
        if flags['desc_filled']:
            stats['descriptions'] += 1
        if flags['category']:
            stats['categories'] += 1
        if flags['subcat']:
            stats['subcats'] += 1
    return out, stats


# ===== 同源主/子页合并（纯函数；前端预览与后端测试同口径） =====

def host_key(url):
    """去掉 www. 后的可注册域；常见双段后缀（com.cn / co.uk 等）单独处理。"""
    try:
        host = (urlparse(str(url or '')).hostname or '').lower()
    except Exception:
        return ''
    host = host[4:] if host.startswith('www.') else host
    parts = host.split('.')
    if len(parts) <= 2:
        return host
    tail2 = '.'.join(parts[-2:])
    return '.'.join(parts[-3:]) if tail2 in _MULTI_SUFFIX else tail2


def url_main_score(url):
    """同源合并时选主站的分数：越小越优；首页/空路径 0，路径越短越小，查询/锚点稍后。"""
    try:
        p = urlparse(str(url or ''))
    except Exception:
        return 10 ** 6
    path = (p.path or '/').rstrip('/')
    score = len(path) * 10
    if p.query:
        score += 2
    if p.fragment:
        score += 1
    return score


def merge_same_origin(items):
    """把同源条目合并为一个主站 + children 子页，返回新列表（不修改入参）。

    主站优先选首页/最短路径；同分按出现顺序；每个主站最多带 30 个子页。
    输入项可已有 children，会按 URL 去重合并。
    """
    entries = []
    groups = {}
    for idx, it in enumerate(items or []):
        if not isinstance(it, dict):
            continue
        url = str(it.get('url') or '').strip()
        key = host_key(url) if url else ''
        rec = dict(it)
        entries.append((rec, key, idx))
        if key:
            groups.setdefault(key, []).append((rec, idx))
    best = {}
    for key, group in groups.items():
        if len(group) < 2:
            continue
        best[key] = min(group, key=lambda pair: (url_main_score(pair[0].get('url')), pair[1]))[0]
    used = set()
    out = []
    for rec, key, idx in entries:
        if key and key in best and rec is not best[key]:
            continue
        if key and key in best and rec is best[key]:
            if id(rec) in used:
                continue
            used.add(id(rec))
            kids, seen = [], set()
            for k in list(rec.get('children') or []):
                if isinstance(k, dict) and k.get('url') and k['url'] not in seen:
                    seen.add(k['url'])
                    kids.append({'name': k.get('name') or k['url'], 'url': k['url']})
            for other, _ in groups[key]:
                if other is rec or not other.get('url'):
                    continue
                if other['url'] in seen:
                    continue
                seen.add(other['url'])
                kids.append({'name': other.get('name') or other['url'], 'url': other['url']})
            if kids:
                rec['children'] = kids[:30]
            out.append(rec)
            continue
        out.append(rec)
    return out
