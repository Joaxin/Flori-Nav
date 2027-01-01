# nav/insights.py
"""目录架构体检与寻花周报（2026-12-31 审计第七节蓝图 4-5 的确定性底座）。

纯本地统计，不调用任何 AI 接口、不发起网络请求、不写库：
- `build_directory_audit()`：过胖大类 / 单站碎片 / 近义重复分类 / 同域名多条 /
  死链 / 沉睡站点，对应前端「目录架构体检师」；
- `build_weekly_report(days=7)`：近 N 天新增、活跃点击、体检、AI 调用与常用 Top，
  对应前端「寻花周报」。

字段口径与站内现有模型一致：只统计未休眠（archived_at 为空）的站点；
`usage_score <= 0` 的老数据回退用 click_count 判定是否用过。
"""

import re
from collections import Counter, defaultdict
from datetime import timedelta
from urllib.parse import urlparse

from django.utils import timezone

from .models import NavAiCallLog, NavCategory, NavSite, NavSubcategory


AUDIT_FAT_MIN_COUNT = 30          # 大类至少这么多站才考虑「过胖」
AUDIT_FAT_MIN_SHARE = 0.40        # 且占全站 ≥40%
AUDIT_FAT_HARD_COUNT = 60         # 或单类 ≥60 站，不论占比都提示拆分
AUDIT_SINGLE_CAT_MIN_TOTAL = 3    # 全站 ≥3 站时才提示单站分类
AUDIT_SINGLE_SUBCAT_MIN_CAT = 8   # 大类 ≥8 站时才检查单站子分类
AUDIT_DORMANT_DAYS = 30           # 从未点击且创建超过 30 天 = 沉睡
AUDIT_STALE_CLICK_DAYS = 90       # 曾点击但超过 90 天没再点 = 沉睡
WEEKLY_DORMANT_DAYS = 30

_SIMILAR_STRIP_RE = re.compile(r'[\s·•/\\\-_,，、|｜:：()（）\[\]【】]+')


def _norm_label(value):
    return _SIMILAR_STRIP_RE.sub('', str(value or '').strip().lower())


def _host_key(url):
    try:
        host = (urlparse(url or '').hostname or '').lower()
    except ValueError:
        return ''
    return host[4:] if host.startswith('www.') else host


def _site_brief(site):
    """前端卡片只展示必要字段，避免把整个模型（含 note 等）带出去。"""
    return {
        'id': site.id,
        'name': site.name,
        'url': site.url,
        'category': site.category,
        'subcat': site.subcat or '',
        'tags': list(site.tags or [])[:6],
        'click_count': site.click_count or 0,
        'usage_score': round(float(site.usage_score or 0), 3),
        'last_click_at': site.last_click_at.isoformat() if site.last_click_at else None,
        'last_check_ok': site.last_check_ok,
        'last_check_note': site.last_check_note or '',
    }


def _similar_pairs(names, counts):
    """找出近义/包含关系的分类名：去空格标点转小写后相等，或短串(≥2 字)被长串包含。"""
    items = []
    seen = set()
    for name in names:
        label = _norm_label(name)
        if not label or label in seen:
            continue
        seen.add(label)
        items.append((name, label, counts.get(name, 0)))
    pairs = []
    for i in range(len(items)):
        a_name, a_label, a_count = items[i]
        for j in range(i + 1, len(items)):
            b_name, b_label, b_count = items[j]
            shorter, longer = (a_label, b_label) if len(a_label) <= len(b_label) else (b_label, a_label)
            if a_label == b_label or (len(shorter) >= 2 and shorter in longer):
                pairs.append({
                    'a': a_name, 'b': b_name,
                    'count_a': a_count, 'count_b': b_count,
                    'reason': '名称相同' if a_label == b_label else '名称互相包含',
                })
    return pairs


def build_directory_audit():
    """对当前未休眠站点做一次目录架构体检，返回 report dict。"""
    sites = list(NavSite.objects.filter(archived_at__isnull=True))
    total = len(sites)
    archived = NavSite.objects.filter(archived_at__isnull=False).count()
    now = timezone.now()
    dormant_cutoff = now - timedelta(days=AUDIT_DORMANT_DAYS)
    stale_cutoff = now - timedelta(days=AUDIT_STALE_CLICK_DAYS)

    by_cat = defaultdict(list)
    by_sub = Counter()
    by_host = defaultdict(list)
    for site in sites:
        cat = (site.category or '').strip() or '未分类'
        sub = (site.subcat or '').strip()
        by_cat[cat].append(site)
        if sub:
            by_sub[(cat, sub)] += 1
        host = _host_key(site.url)
        if host:
            by_host[host].append(site)

    cat_counts = {c: len(v) for c, v in by_cat.items()}
    issues = []

    # 1) 过胖大类
    fat_cats = []
    for cat, count in sorted(cat_counts.items(), key=lambda kv: (-kv[1], kv[0])):
        share = (count / total) if total else 0
        if (count >= AUDIT_FAT_MIN_COUNT and share >= AUDIT_FAT_MIN_SHARE) or count >= AUDIT_FAT_HARD_COUNT:
            fat_cats.append(cat)
            subs = Counter()
            for s in by_cat[cat]:
                subs[(s.subcat or '').strip() or '未分子类'] += 1
            top_subs = '、'.join(f'{name} {n}' for name, n in subs.most_common(5))
            issues.append({
                'kind': 'fat_category', 'severity': 'medium',
                'title': f'过胖大类：{cat}（{count} 站，占 {round(share * 100)}%）',
                'detail': (f'站数过多时一屏放不下、找站变慢；可拆成 2–4 个子分类。'
                           f'当前子类分布：{top_subs}'),
                'count': count,
                'items': [_site_brief(s) for s in sorted(by_cat[cat], key=lambda x: -(x.usage_score or 0))[:8]],
            })

    # 2) 单站碎片大类
    single_cats = []
    if total >= AUDIT_SINGLE_CAT_MIN_TOTAL:
        for cat, count in sorted(cat_counts.items(), key=lambda kv: (kv[1], kv[0])):
            if count == 1:
                single_cats.append(cat)
                issues.append({
                    'kind': 'single_category', 'severity': 'low',
                    'title': f'单站碎片分类：{cat}（仅 1 站）',
                    'detail': '只有一个站点的大类可以并入相近分类，减少目录层级。',
                    'count': 1,
                    'items': [_site_brief(by_cat[cat][0])],
                })
    elif total and any(c == 1 for c in cat_counts.values()):
        single_cats = [c for c, n in cat_counts.items() if n == 1]

    # 3) 单站子分类（只在大类够大时检查，避免新库到处报警）
    orphan_subs = []
    for cat, cat_sites in sorted(by_cat.items()):
        if len(cat_sites) < AUDIT_SINGLE_SUBCAT_MIN_CAT:
            continue
        for (c, sub), n in sorted(by_sub.items()):
            if c == cat and n == 1:
                target = next(s for s in cat_sites if (s.subcat or '').strip() == sub)
                orphan_subs.append({'cat': cat, 'sub': sub, 'site': target})
    if orphan_subs:
        issues.append({
            'kind': 'single_subcategory', 'severity': 'low',
            'title': f'单站子分类：{len(orphan_subs)} 个',
            'detail': '这些子分类下只有 1 个站，可合并到同类子分类或直接归为未分子类。',
            'count': len(orphan_subs),
            'items': [_site_brief(o['site']) for o in orphan_subs[:12]],
            'groups': [{'category': o['cat'], 'subcat': o['sub']} for o in orphan_subs[:12]],
        })

    # 4) 近义/重复分类名
    similar_cats = _similar_pairs(list(cat_counts.keys()), cat_counts)
    if similar_cats:
        issues.append({
            'kind': 'similar_categories', 'severity': 'medium',
            'title': f'近义重复分类：{len(similar_cats)} 组',
            'detail': '名称互相包含或相同的分类建议合并，避免找站时两边都翻一遍。',
            'count': len(similar_cats),
            'pairs': similar_cats,
            'items': [],
        })
    similar_sub_pairs = []
    for cat, cat_sites in sorted(by_cat.items()):
        subs = Counter()
        for s in cat_sites:
            sub = (s.subcat or '').strip()
            if sub:
                subs[sub] += 1
        if len(subs) >= 2:
            for pair in _similar_pairs(list(subs.keys()), subs):
                pair['category'] = cat
                similar_sub_pairs.append(pair)
    if similar_sub_pairs:
        issues.append({
            'kind': 'similar_subcategories', 'severity': 'medium',
            'title': f'近义重复子分类：{len(similar_sub_pairs)} 组',
            'detail': '同一大类下的近义子分类建议合并为一个，让三级目录更干净。',
            'count': len(similar_sub_pairs),
            'pairs': similar_sub_pairs,
            'items': [],
        })

    # 5) 同域名多条目
    dup_hosts = []
    for host, group in sorted(by_host.items()):
        if len(group) > 1:
            dup_hosts.append({'host': host, 'sites': group})
    if dup_hosts:
        dup_items = []
        for d in dup_hosts[:10]:
            dup_items.extend(_site_brief(s) for s in d['sites'][:4])
        issues.append({
            'kind': 'duplicate_host', 'severity': 'low',
            'title': f'同域名多条目：{len(dup_hosts)} 组',
            'detail': '同一域名下收录了多条；如果是不同子页建议合并进主站「子页」，如果是误加可删重。',
            'count': len(dup_hosts),
            'groups': [{'host': d['host'], 'count': len(d['sites']),
                        'names': [s.name for s in d['sites'][:6]]} for d in dup_hosts[:10]],
            'items': dup_items[:16],
        })

    # 6) 死链
    dead = [s for s in sites if s.last_check_ok is False]
    if dead:
        issues.append({
            'kind': 'dead_links', 'severity': 'high',
            'title': f'打不开的站点：{len(dead)} 个',
            'detail': '上次链接测活判定打不开；可到「体检篮」修 URL、换备用地址或删除。',
            'count': len(dead),
            'items': [_site_brief(s) for s in dead[:15]],
        })

    # 7) 沉睡站点（从未点击且创建超 30 天，或曾点击但 90 天没再点）
    dormant = []
    for s in sites:
        used = (s.click_count or 0) > 0 or (s.usage_score or 0) > 0
        if not used:
            if s.created_at and s.created_at <= dormant_cutoff:
                dormant.append(s)
        elif s.last_click_at and s.last_click_at <= stale_cutoff:
            dormant.append(s)
    if dormant:
        issues.append({
            'kind': 'dormant_sites', 'severity': 'low',
            'title': f'沉睡站点：{len(dormant)} 个',
            'detail': '超过 30 天从未点击，或曾经常用但 90 天没再点；可考虑休眠归档，或补上更好找的标签/简介。',
            'count': len(dormant),
            'items': [_site_brief(s) for s in dormant[:12]],
        })

    # 空分类（显式建过分类但当前没有站点）
    empty_cats = []
    valid_cats = set(by_cat.keys())
    for name in NavCategory.objects.filter(hidden=False).values_list('name', flat=True):
        clean = (name or '').strip()
        if clean and clean not in valid_cats:
            empty_cats.append(clean)
    if empty_cats:
        issues.append({
            'kind': 'empty_categories', 'severity': 'low',
            'title': f'空分类：{len(empty_cats)} 个',
            'detail': '这些分类下没有未休眠站点，可以在分类管理里隐藏或删除。',
            'count': len(empty_cats),
            'names': empty_cats[:12],
            'items': [],
        })

    # 排序：high > medium > low，同级按数量降序
    sev_order = {'high': 0, 'medium': 1, 'low': 2}
    issues.sort(key=lambda x: (sev_order.get(x.get('severity'), 9), -(x.get('count') or 0)))

    never_clicked = sum(1 for s in sites if (s.click_count or 0) == 0 and (s.usage_score or 0) <= 0)
    summary = {
        'total': total,
        'archived': archived,
        'categories': len(by_cat),
        'subcategories': len(by_sub),
        'issues': len(issues),
        'fat_categories': len(fat_cats),
        'single_categories': len(single_cats),
        'single_subcategories': len(orphan_subs),
        'similar_pairs': len(similar_cats) + len(similar_sub_pairs),
        'duplicate_hosts': len(dup_hosts),
        'dead_links': len(dead),
        'dormant': len(dormant),
        'never_clicked': never_clicked,
        'no_description': sum(1 for s in sites if not (s.description or '').strip()),
        'no_tags': sum(1 for s in sites if not (s.tags or [])),
        'empty_categories': len(empty_cats),
    }
    categories = []
    for cat, count in sorted(cat_counts.items(), key=lambda kv: (-kv[1], kv[0])):
        subs = Counter()
        for s in by_cat[cat]:
            subs[(s.subcat or '').strip() or '未分子类'] += 1
        categories.append({
            'name': cat, 'count': count,
            'share': round(count / total, 3) if total else 0,
            'subcats': [{'name': k, 'count': v} for k, v in subs.most_common(8)],
        })
    return {
        'generated_at': now.isoformat(),
        'summary': summary,
        'issues': issues,
        'categories': categories,
    }


def _usage_key(site):
    return (float(site.usage_score or 0), int(site.click_count or 0))


def build_weekly_report(days=7, now=None):
    """近 N 天寻花周报（1–90 天，默认 7 天）。"""
    try:
        days = int(days)
    except (TypeError, ValueError):
        days = 7
    days = max(1, min(90, days))
    now = now or timezone.now()
    cutoff = now - timedelta(days=days)
    dormant_cutoff = now - timedelta(days=WEEKLY_DORMANT_DAYS)

    sites = list(NavSite.objects.filter(archived_at__isnull=True))
    added = [s for s in sites if s.created_at and s.created_at >= cutoff]
    clicked = [s for s in sites if s.last_click_at and s.last_click_at >= cutoff]
    checked = [s for s in sites if s.last_check_at and s.last_check_at >= cutoff]
    failed_recent = [s for s in checked if s.last_check_ok is False]
    dead_total = [s for s in sites if s.last_check_ok is False]

    top_used = sorted(sites, key=_usage_key, reverse=True)[:5]
    clicked_top = sorted(clicked, key=lambda s: (_usage_key(s), s.last_click_at or cutoff), reverse=True)[:8]

    dormant = []
    for s in sites:
        used = (s.click_count or 0) > 0 or (s.usage_score or 0) > 0
        if not used:
            if s.created_at and s.created_at <= dormant_cutoff:
                dormant.append(s)
        elif s.last_click_at and s.last_click_at <= dormant_cutoff:
            dormant.append(s)
    dormant.sort(key=lambda s: (s.last_click_at or s.created_at or cutoff))
    dormant = dormant[:8]

    cat_counts = Counter((s.category or '').strip() or '未分类' for s in sites)
    total = len(sites)
    categories = [
        {'name': name, 'count': count,
         'share': round(count / total, 3) if total else 0}
        for name, count in cat_counts.most_common(6)
    ]

    ai_rows = list(NavAiCallLog.objects.filter(created_at__gte=cutoff)
                   .values_list('task', 'ok', 'elapsed_ms'))
    ai_total = len(ai_rows)
    ai_ok = sum(1 for _, ok, _ in ai_rows if ok)
    ai_tasks = Counter((task or 'chat') for task, _, _ in ai_rows)
    elapsed = [elapsed for _, _, elapsed in ai_rows if elapsed is not None]
    ai = {
        'total': ai_total,
        'ok': ai_ok,
        'failed': ai_total - ai_ok,
        'success_rate': round(ai_ok / ai_total, 3) if ai_total else None,
        'avg_elapsed_ms': round(sum(elapsed) / len(elapsed)) if elapsed else None,
        'by_task': [{'task': k, 'count': v} for k, v in ai_tasks.most_common(6)],
    }

    stats = {
        'total': total,
        'added': len(added),
        'clicked': len(clicked),
        'checked': len(checked),
        'checked_failed': len(failed_recent),
        'dead_total': len(dead_total),
        'dormant': len(dormant),
        'ai_calls': ai_total,
    }
    parts = [f'近 {days} 天新增 {len(added)} 站', f'活跃点击 {len(clicked)} 站']
    if checked:
        parts.append(f'体检 {len(checked)} 站（异常 {len(failed_recent)}）')
    else:
        parts.append('暂未测活')
    if ai_total:
        parts.append(f'AI 调用 {ai_total} 次（成功率 {round(ai_ok / ai_total * 100)}%）')
    if not added and not clicked and not ai_total:
        headline = f'近 {days} 天比较安静：没有新增站点，也没有记录到点击或 AI 调用。'
    else:
        headline = '，'.join(parts) + '。'

    return {
        'days': days,
        'start': timezone.localtime(cutoff).strftime('%Y-%m-%d'),
        'end': timezone.localtime(now).strftime('%Y-%m-%d'),
        'generated_at': now.isoformat(),
        'headline': headline,
        'stats': stats,
        'added': [_site_brief(s) for s in sorted(added, key=lambda x: x.created_at or cutoff, reverse=True)[:10]],
        'clicked_top': [_site_brief(s) for s in clicked_top],
        'top_used': [_site_brief(s) for s in top_used],
        'checked_recent': len(checked),
        'failed_recent': [_site_brief(s) for s in failed_recent[:10]],
        'dead_total': [_site_brief(s) for s in dead_total[:10]],
        'dormant': [_site_brief(s) for s in dormant],
        'categories': categories,
        'ai': ai,
    }
