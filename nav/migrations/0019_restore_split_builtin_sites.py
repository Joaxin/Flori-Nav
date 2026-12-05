"""把被导入/AI 分类拆走的内置站点放回「内置网站」(2026-12-05 用户截图)。

浏览器书签导入不带 is_builtin；同 URL 命中内置站点时，旧导入会把它们改名、
改分类、改小分类，于是首页出现「内置网站 5 / AI 与智能体 5」两组。
导入与 AI 分类已在源头加了内置保护；这份迁移修已经写坏的数据。

只在库里仍存在「内置网站」这一组时修复 —— 如果主人把整个内置分类改过名，
就不猜新名字，避免把正常的改名误判成拆分。
"""
from django.db import migrations

from nav.nav_data import DEFAULT_SITES, NAV_BUILTIN_CATEGORY


def restore_split_builtins(apps, schema_editor):
    NavSite = apps.get_model('nav', 'NavSite')
    seeds = {item['url']: item for item in DEFAULT_SITES}
    rows = list(NavSite.objects.filter(is_builtin=True, url__in=list(seeds)))
    if not any(site.category == NAV_BUILTIN_CATEGORY for site in rows):
        return
    for site in rows:
        if site.category == NAV_BUILTIN_CATEGORY and not site.subcat:
            continue
        seed = seeds[site.url]
        site.name = seed['name']
        site.category = seed['category']
        site.subcat = seed.get('subcat', '')
        site.description = seed.get('description', '')
        site.tags = seed.get('tags') or []
        site.children = seed.get('children') or []
        site.alternates = seed.get('alternates') or []
        site.is_builtin = True
        site.save(update_fields=['name', 'category', 'subcat', 'description',
                                 'tags', 'children', 'alternates', 'is_builtin'])


class Migration(migrations.Migration):

    dependencies = [
        ('nav', '0018_clear_bookmark_placeholder_desc'),
    ]

    operations = [
        migrations.RunPython(restore_split_builtins, migrations.RunPython.noop),
    ]
