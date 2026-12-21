"""分类管理测试：空分类节点、增删改、长度上限、删除保护与主人权限。"""

import json
import os
from unittest import mock

from django.test import TestCase
from django.urls import reverse

from .models import NavCategory, NavSite, NavSubcategory


class NavCategoryManageTests(TestCase):
    def setUp(self):
        NavCategory.objects.all().delete()
        NavSubcategory.objects.all().delete()
        NavSite.objects.all().delete()

    def _post(self, name, payload, **extra):
        return self.client.post(reverse(name), data=json.dumps(payload),
                                content_type='application/json', **extra)

    def _tree(self, **extra):
        resp = self.client.get(reverse('api_nav_category_tree'), **extra)
        self.assertEqual(200, resp.status_code)
        return resp.json()['categories']

    def test_create_empty_level1_shows_on_page_and_tree(self):
        resp = self._post('api_nav_category_create', {'level': 1, 'name': '空分类'})
        self.assertEqual(200, resp.status_code)
        self.assertTrue(NavCategory.objects.filter(name='空分类', hidden=False).exists())

        page = self.client.get(reverse('nav_sites'))
        self.assertEqual(200, page.status_code)
        group = next(g for g in page.context['groups'] if g['category'] == '空分类')
        self.assertEqual(0, group['count'])
        self.assertContains(page, '这个分类还没有站点')

        tree = self._tree()
        row = next(c for c in tree if c['name'] == '空分类')
        self.assertEqual(0, row['count'])
        self.assertEqual([], row['subcats'])

    def test_create_empty_level2_and_level3_merge_into_tree_and_hints(self):
        self._post('api_nav_category_create', {'level': 1, 'name': '大类'})
        self.assertEqual(200, self._post('api_nav_category_create',
                                         {'level': 2, 'category': '大类', 'name': '二级'}).status_code)
        self.assertEqual(200, self._post('api_nav_category_create',
                                         {'level': 3, 'category': '大类', 'parent': '二级',
                                          'name': '三级'}).status_code)
        self.assertEqual(2, NavSubcategory.objects.filter(category='大类').count())

        tree = self._tree()
        row = next(c for c in tree if c['name'] == '大类')
        self.assertEqual(['二级'], [s['name'] for s in row['subcats']])
        self.assertEqual(['三级'], [k['name'] for k in row['subcats'][0]['children']])

        page = self.client.get(reverse('nav_sites'))
        subs = json.loads(page.context['nav_cat_subs_json'])
        self.assertEqual(['二级', '二级 / 三级'], subs['大类'])

    def test_create_rejects_duplicates_bad_names_and_missing_parent(self):
        self._post('api_nav_category_create', {'level': 1, 'name': '大类'})
        self.assertEqual(409, self._post('api_nav_category_create',
                                         {'level': 1, 'name': '大类'}).status_code)
        self.assertEqual(400, self._post('api_nav_category_create',
                                         {'level': 1, 'name': '   '}).status_code)
        self.assertEqual(400, self._post('api_nav_category_create',
                                         {'level': 1, 'name': '长' * 51}).status_code)
        self.assertEqual(404, self._post('api_nav_category_create',
                                         {'level': 2, 'category': '不存在', 'name': '二级'}).status_code)
        self.assertEqual(200, self._post('api_nav_category_create',
                                         {'level': 2, 'category': '大类', 'name': '二级'}).status_code)
        self.assertEqual(409, self._post('api_nav_category_create',
                                         {'level': 2, 'category': '大类', 'name': '二级'}).status_code)
        self.assertEqual(400, self._post('api_nav_category_create',
                                         {'level': 2, 'category': '大类', 'name': 'A / B'}).status_code)
        self.assertEqual(404, self._post('api_nav_category_create',
                                         {'level': 3, 'category': '大类', 'parent': '不存在',
                                          'name': '三级'}).status_code)
        self.assertEqual(200, self._post('api_nav_category_create',
                                         {'level': 3, 'category': '大类', 'parent': '二级',
                                          'name': '三级'}).status_code)
        self.assertEqual(409, self._post('api_nav_category_create',
                                         {'level': 3, 'category': '大类', 'parent': '二级',
                                          'name': '三级'}).status_code)
        self.assertEqual(400, self._post('api_nav_category_create',
                                         {'level': 3, 'category': '大类', 'parent': '二级',
                                          'name': '超' * 60}).status_code)

    def test_rename_and_delete_empty_nodes_and_category_rename_moves_registry(self):
        self._post('api_nav_category_create', {'level': 1, 'name': '大类'})
        self._post('api_nav_category_create', {'level': 2, 'category': '大类', 'name': '二级'})
        self._post('api_nav_category_create', {'level': 3, 'category': '大类', 'parent': '二级',
                                               'name': '三级'})
        resp = self._post('nav_subcat_rename', {'category': '大类', 'level': 2,
                                                'parent': '二级', 'new': '新二级'})
        self.assertEqual(200, resp.status_code)
        self.assertEqual(1, NavSubcategory.objects.filter(level=2, name='新二级').count())
        self.assertEqual(1, NavSubcategory.objects.filter(level=3, parent='新二级', name='三级').count())
        resp = self._post('nav_subcat_rename', {'category': '大类', 'level': 3,
                                                'parent': '新二级', 'leaf': '三级', 'new': '新三级'})
        self.assertEqual(200, resp.status_code)
        self.assertTrue(NavSubcategory.objects.filter(level=3, parent='新二级', name='新三级').exists())

        resp = self._post('nav_category_rename', {'old': '大类', 'new': '改名大类'})
        self.assertEqual(200, resp.status_code)
        self.assertEqual(0, NavSubcategory.objects.filter(category='大类').count())
        self.assertEqual(2, NavSubcategory.objects.filter(category='改名大类').count())

        resp = self._post('api_nav_category_delete', {'level': 3, 'category': '改名大类',
                                                      'parent': '新二级', 'leaf': '新三级'})
        self.assertEqual(200, resp.status_code)
        resp = self._post('api_nav_category_delete', {'level': 2, 'category': '改名大类',
                                                      'parent': '新二级'})
        self.assertEqual(200, resp.status_code)
        resp = self._post('api_nav_category_delete', {'level': 1, 'category': '改名大类'})
        self.assertEqual(200, resp.status_code)
        self.assertFalse(NavCategory.objects.filter(name='改名大类').exists())

    def test_delete_empty_parent_cascades_empty_children(self):
        self._post('api_nav_category_create', {'level': 1, 'name': '大类'})
        self._post('api_nav_category_create', {'level': 2, 'category': '大类', 'name': '二级'})
        self._post('api_nav_category_create', {'level': 3, 'category': '大类', 'parent': '二级',
                                               'name': '三级'})
        resp = self._post('api_nav_category_delete', {'level': 2, 'category': '大类', 'parent': '二级'})
        self.assertEqual(200, resp.status_code)
        self.assertEqual(0, NavSubcategory.objects.filter(category='大类').count())

    def test_delete_rejects_categories_with_sites_including_archived(self):
        NavSite.objects.create(name='站', url='https://a.example', category='大类', subcat='二级 / 三级')
        NavSite.objects.create(name='休眠', url='https://b.example', category='大类', subcat='二级',
                               archived_at='2026-01-01T00:00:00Z')
        resp = self._post('api_nav_category_delete', {'level': 1, 'category': '大类'})
        self.assertEqual(409, resp.status_code)
        self.assertIn('2', resp.json()['message'])
        resp = self._post('api_nav_category_delete', {'level': 2, 'category': '大类', 'parent': '二级'})
        self.assertEqual(409, resp.status_code)
        self.assertIn('2', resp.json()['message'])
        resp = self._post('api_nav_category_delete', {'level': 3, 'category': '大类',
                                                      'parent': '二级', 'leaf': '三级'})
        self.assertEqual(409, resp.status_code)
        self.assertIn('1', resp.json()['message'])

    def test_rename_level2_rejects_collision_with_empty_registry_node(self):
        self._post('api_nav_category_create', {'level': 1, 'name': '大类'})
        self._post('api_nav_category_create', {'level': 2, 'category': '大类', 'name': '甲'})
        self._post('api_nav_category_create', {'level': 2, 'category': '大类', 'name': '乙'})
        resp = self._post('nav_subcat_rename', {'category': '大类', 'level': 2,
                                                'parent': '甲', 'new': '乙'})
        self.assertEqual(409, resp.status_code)
        self.assertTrue(NavSubcategory.objects.filter(name='甲').exists())

    def test_add_and_edit_reject_combined_subcat_over_50_instead_of_truncating(self):
        payload = {'name': '站', 'url': 'https://long.example', 'category': '大类',
                   'subcat': '二' * 25, 'subcat2': '三' * 25}
        resp = self._post('nav_add', payload)
        self.assertEqual(400, resp.status_code)
        self.assertIn('50', resp.json()['message'])

        site = NavSite.objects.create(name='站', url='https://ok.example', category='大类')
        payload.update({'id': site.pk, 'url': site.url})
        resp = self._post('nav_edit', payload)
        self.assertEqual(400, resp.status_code)
        self.assertEqual('', NavSite.objects.get(pk=site.pk).subcat)

    def test_category_management_endpoints_are_owner_only(self):
        token = 'cat-manager-token'
        with mock.patch.dict(os.environ, {'NAV_WRITE_TOKEN': token}, clear=False):
            denied = self.client.get(reverse('api_nav_category_tree'))
            self.assertEqual(403, denied.status_code)
            self.assertEqual('owner_only', denied.json()['code'])
            ok = self.client.get(reverse('api_nav_category_tree'), HTTP_X_NAV_WRITE_TOKEN=token)
            self.assertEqual(200, ok.status_code)
            no_token = self._post('api_nav_category_create', {'level': 1, 'name': '大类'})
            self.assertEqual(403, no_token.status_code)
            created = self._post('api_nav_category_create', {'level': 1, 'name': '大类'},
                                 HTTP_X_NAV_WRITE_TOKEN=token)
            self.assertEqual(200, created.status_code)
            renamed = self._post('nav_category_rename', {'old': '大类', 'new': '新大类'},
                                 HTTP_X_NAV_WRITE_TOKEN=token)
            self.assertEqual(200, renamed.status_code)
            deleted = self._post('api_nav_category_delete', {'level': 1, 'category': '新大类'},
                                 HTTP_X_NAV_WRITE_TOKEN=token)
            self.assertEqual(200, deleted.status_code)