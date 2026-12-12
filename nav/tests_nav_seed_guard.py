# nav/tests_nav_seed_guard.py
"""内置种子不得覆盖用户自己的同 URL 条目(2026-11-12)。

内置精简到 10 条、统一放「内置网站」分类后,「恢复内置」仍会按 URL upsert。
如果用户早就自己收录了同一个网址(改过名字/分类),种子不能把它抢过去。
"""

from django.test import TestCase, override_settings
from django.apps import apps
from django.urls import reverse
from importlib import import_module

from .models import NavSite
from .nav_data import DEFAULT_SITES
from .views_nav_base import _repair_split_builtins, _seed_nav_sites


class SeedGuardTests(TestCase):
    def test_user_row_with_same_url_is_untouched(self):
        seed = DEFAULT_SITES[0]
        mine = NavSite.objects.create(name='我的 ChatGPT', url=seed['url'],
                                      category='我的工具', subcat='常用',
                                      description='自己写的备注', is_builtin=False)
        _seed_nav_sites()
        mine.refresh_from_db()
        self.assertEqual('我的 ChatGPT', mine.name)
        self.assertEqual('我的工具', mine.category)
        self.assertEqual('常用', mine.subcat)
        self.assertEqual('自己写的备注', mine.description)
        self.assertFalse(mine.is_builtin)
        self.assertEqual(1, NavSite.objects.filter(url=seed['url']).count())

    def test_builtin_row_is_refreshed(self):
        seed = DEFAULT_SITES[0]
        NavSite.objects.create(name='旧名字', url=seed['url'],
                               category='旧分类', is_builtin=True)
        _seed_nav_sites()
        row = NavSite.objects.get(url=seed['url'])
        self.assertEqual(seed['name'], row.name)
        self.assertEqual(seed['category'], row.category)

    def test_all_seeds_share_one_flat_category(self):
        _seed_nav_sites()
        self.assertEqual({'内置网站'}, set(NavSite.objects.values_list('category', flat=True)))
        # 平铺:不再分二级分类,否则目录里又会多一层分组
        self.assertEqual({''}, set(NavSite.objects.values_list('subcat', flat=True)))
        self.assertEqual(len(DEFAULT_SITES), NavSite.objects.count())


class RestoreSplitBuiltinMigrationTests(TestCase):
    """0019:被导入/AI 分类拆走的内置站点要回到「内置网站」并恢复种子字段。"""

    def test_restores_moved_builtin(self):
        seed = next(item for item in DEFAULT_SITES if item['name'] == '豆包')
        NavSite.objects.create(name='ChatGPT', url=DEFAULT_SITES[0]['url'],
                               category='内置网站', is_builtin=True)
        moved = NavSite.objects.create(name='doubao.com', url=seed['url'],
                                       category='AI 与智能体',
                                       subcat='对话与工作台 / 主力通用与研究对话',
                                       is_builtin=True)
        restore = import_module(
            'nav.migrations.0019_restore_split_builtin_sites').restore_split_builtins
        restore(apps, None)
        moved.refresh_from_db()
        self.assertEqual(seed['name'], moved.name)
        self.assertEqual(seed['category'], moved.category)
        self.assertEqual(seed.get('subcat', ''), moved.subcat)
        self.assertTrue(moved.is_builtin)


class RuntimeBuiltinRepairTests(TestCase):
    """即使没跑到 0019 迁移，主人下次打开首页也会把被拆走的内置站点收回。"""

    def test_repair_split_builtin_on_page_load(self):
        seed = next(item for item in DEFAULT_SITES if item['name'] == 'Kimi')
        NavSite.objects.create(name='ChatGPT', url=DEFAULT_SITES[0]['url'],
                               category='内置网站', is_builtin=True)
        moved = NavSite.objects.create(name='kimi.com', url=seed['url'],
                                       category='AI 与智能体',
                                       subcat='对话与工作台 / 主力通用与研究对话',
                                       is_builtin=True)
        self.assertEqual(1, _repair_split_builtins())
        moved.refresh_from_db()
        self.assertEqual(seed['name'], moved.name)
        self.assertEqual(seed['category'], moved.category)
        self.assertEqual('', moved.subcat)

    def test_prefetched_sites_skip_extra_query(self):
        """首页已查出站点时,自愈判断不再为 is_builtin 单独查一遍库。"""
        NavSite.objects.create(name='ChatGPT', url=DEFAULT_SITES[0]['url'],
                               category='内置网站', is_builtin=True)
        sites = list(NavSite.objects.all())
        with self.assertNumQueries(0):
            self.assertEqual(0, _repair_split_builtins(sites=sites))

    @override_settings(NAV_LAZY_MIN_SITES=1)
    def test_page_load_triggers_repair_with_light_query(self):
        """大库首页先查骨架时，自愈发现拆分后仍要补全字段并真的改库。"""
        seed = next(item for item in DEFAULT_SITES if item['name'] == 'Gemini')
        NavSite.objects.create(name='ChatGPT', url=DEFAULT_SITES[0]['url'],
                               category='内置网站', is_builtin=True)
        moved = NavSite.objects.create(name='gemini.google.com', url=seed['url'],
                                       category='AI 与智能体', subcat='对话',
                                       is_builtin=True)
        self.assertEqual(200, self.client.get(reverse('nav_sites')).status_code)
        moved.refresh_from_db()
        self.assertEqual((seed['name'], seed['category'], ''),
                         (moved.name, moved.category, moved.subcat))

    def test_page_load_triggers_repair(self):
        seed = next(item for item in DEFAULT_SITES if item['name'] == 'Gemini')
        NavSite.objects.create(name='ChatGPT', url=DEFAULT_SITES[0]['url'],
                               category='内置网站', is_builtin=True)
        moved = NavSite.objects.create(name='gemini.google.com', url=seed['url'],
                                       category='AI 与智能体', subcat='对话',
                                       is_builtin=True)
        self.assertEqual(200, self.client.get(reverse('nav_sites')).status_code)
        moved.refresh_from_db()
        self.assertEqual((seed['name'], seed['category'], ''),
                         (moved.name, moved.category, moved.subcat))
