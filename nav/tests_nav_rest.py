"""站点 REST API 测试（2026-12-31）：列表过滤 / 新建 / 单条读改删 / 权限。"""

import json
import os
from unittest import mock

from django.test import TestCase
from django.urls import reverse
from django.utils import timezone

from .models import NavSite, NavTombstone


class NavRestApiTests(TestCase):
    """GET/POST/PATCH/PUT/DELETE /api/nav/rest/sites/。"""

    def setUp(self):
        self.s1 = NavSite.objects.create(
            name='知乎', url='https://zhihu.example', category='工具',
            subcat='社区', description='问答社区', tags=['问答', '常用'])
        self.s2 = NavSite.objects.create(
            name='GitHub', url='https://github.example', category='开发',
            description='代码托管', tags=['代码'])
        self.s3 = NavSite.objects.create(
            name='休眠站', url='https://sleep.example', category='工具',
            archived_at=timezone.now())

    def _list(self, **params):
        return self.client.get(reverse('api_nav_rest_sites'), params)

    def _create(self, payload):
        return self.client.post(reverse('api_nav_rest_sites'), data=json.dumps(payload),
                                content_type='application/json')

    def test_list_excludes_archived_by_default(self):
        resp = self._list()
        self.assertEqual(200, resp.status_code)
        data = resp.json()
        self.assertEqual('ok', data['status'])
        self.assertEqual(2, data['total'])
        urls = {s['url'] for s in data['sites']}
        self.assertIn('https://zhihu.example', urls)
        self.assertIn('https://github.example', urls)
        self.assertNotIn('https://sleep.example', urls)

    def test_list_archived_filter(self):
        resp = self._list(archived='1')
        self.assertEqual(1, resp.json()['total'])
        self.assertEqual('https://sleep.example', resp.json()['sites'][0]['url'])
        resp = self._list(archived='0')
        self.assertEqual(2, resp.json()['total'])

    def test_list_category_tag_q_filters(self):
        resp = self._list(category='工具')
        self.assertEqual(1, resp.json()['total'])
        resp = self._list(tag='代码')
        self.assertEqual(1, resp.json()['total'])
        self.assertEqual('https://github.example', resp.json()['sites'][0]['url'])
        resp = self._list(q='知乎')
        self.assertEqual(1, resp.json()['total'])
        resp = self._list(q='不存在的关键词')
        self.assertEqual(0, resp.json()['total'])

    def test_list_limit_offset(self):
        resp = self._list(limit='1', offset='0')
        self.assertEqual(1, len(resp.json()['sites']))
        self.assertEqual(2, resp.json()['total'])

    def test_create_site_returns_201(self):
        resp = self._create({'name': '新站', 'url': 'https://new.example',
                             'category': '自定义', 'subcat': '', 'description': '简介',
                             'tags': ['新'], 'children': [], 'alternates': []})
        self.assertEqual(201, resp.status_code)
        site = resp.json()['site']
        self.assertEqual('新站', site['name'])
        self.assertEqual('https://new.example', site['url'])
        self.assertTrue(NavSite.objects.filter(url='https://new.example').exists())

    def test_create_duplicate_url_rejected(self):
        resp = self._create({'name': '重复', 'url': 'https://zhihu.example'})
        self.assertEqual(400, resp.status_code)

    def test_create_invalid_url_rejected(self):
        resp = self._create({'name': '坏链', 'url': 'ftp://files.example'})
        self.assertEqual(400, resp.status_code)

    def test_create_missing_name_url_rejected(self):
        resp = self._create({'name': '只有名字'})
        self.assertEqual(400, resp.status_code)

    def test_get_single_site(self):
        resp = self.client.get(reverse('api_nav_rest_site_detail', args=[self.s1.id]))
        self.assertEqual(200, resp.status_code)
        site = resp.json()['site']
        self.assertEqual('知乎', site['name'])
        self.assertEqual(['问答', '常用'], site['tags'])
        self.assertIsNone(site['archived_at'])

    def test_get_single_not_found(self):
        resp = self.client.get(reverse('api_nav_rest_site_detail', args=[999999]))
        self.assertEqual(404, resp.status_code)

    def test_patch_partial_update(self):
        resp = self.client.patch(reverse('api_nav_rest_site_detail', args=[self.s1.id]),
                                 data=json.dumps({'description': '新简介'}),
                                 content_type='application/json')
        self.assertEqual(200, resp.status_code)
        self.s1.refresh_from_db()
        self.assertEqual('新简介', self.s1.description)
        # 未提供的字段保留
        self.assertEqual('知乎', self.s1.name)
        self.assertEqual('社区', self.s1.subcat)

    def test_put_full_update_resets_missing_optional_fields(self):
        resp = self.client.put(reverse('api_nav_rest_site_detail', args=[self.s1.id]),
                               data=json.dumps({'name': '知乎改', 'url': 'https://zhihu.example'}),
                               content_type='application/json')
        self.assertEqual(200, resp.status_code)
        self.s1.refresh_from_db()
        self.assertEqual('知乎改', self.s1.name)
        self.assertEqual('', self.s1.description)
        self.assertEqual([], self.s1.tags)
        self.assertEqual('', self.s1.subcat)

    def test_patch_empty_payload_keeps_site(self):
        resp = self.client.patch(reverse('api_nav_rest_site_detail', args=[self.s1.id]),
                                 data=json.dumps({}), content_type='application/json')
        self.assertEqual(200, resp.status_code)
        self.s1.refresh_from_db()
        self.assertEqual('知乎', self.s1.name)

    def test_patch_duplicate_url_rejected(self):
        resp = self.client.patch(reverse('api_nav_rest_site_detail', args=[self.s1.id]),
                                 data=json.dumps({'url': 'https://github.example'}),
                                 content_type='application/json')
        self.assertEqual(400, resp.status_code)

    def test_delete_site_keeps_tombstone_for_builtin(self):
        builtin = NavSite.objects.create(
            name='ChatGPT', url='https://chatgpt.com', category='内置', is_builtin=True)
        resp = self.client.delete(reverse('api_nav_rest_site_detail', args=[builtin.id]))
        self.assertEqual(200, resp.status_code)
        self.assertFalse(NavSite.objects.filter(id=builtin.id).exists())
        self.assertTrue(NavTombstone.objects.filter(url='https://chatgpt.com').exists())
        self.assertEqual('https://chatgpt.com', resp.json()['site']['url'])

    def test_delete_regular_site_no_tombstone(self):
        resp = self.client.delete(reverse('api_nav_rest_site_detail', args=[self.s2.id]))
        self.assertEqual(200, resp.status_code)
        self.assertFalse(NavTombstone.objects.filter(url='https://github.example').exists())

    def test_delete_not_found(self):
        resp = self.client.delete(reverse('api_nav_rest_site_detail', args=[999999]))
        self.assertEqual(404, resp.status_code)


class NavRestOwnerOnlyTests(TestCase):
    """配置 NAV_WRITE_TOKEN 后：无令牌 403，Bearer 令牌放行。"""

    TOKEN = 'rest-secret'

    def setUp(self):
        self._env = mock.patch.dict(os.environ, {'NAV_WRITE_TOKEN': self.TOKEN})
        self._env.start()
        self.addCleanup(self._env.stop)

    def test_list_requires_owner(self):
        self.assertEqual(403, self.client.get(reverse('api_nav_rest_sites')).status_code)

    def test_create_requires_token(self):
        resp = self.client.post(reverse('api_nav_rest_sites'), data='{}',
                                content_type='application/json')
        self.assertEqual(403, resp.status_code)

    def test_write_requires_token(self):
        site = NavSite.objects.create(name='站', url='https://own.example', category='工具')
        self.assertEqual(403, self.client.delete(
            reverse('api_nav_rest_site_detail', args=[site.id])).status_code)
        self.assertEqual(403, self.client.patch(
            reverse('api_nav_rest_site_detail', args=[site.id]), data='{}',
            content_type='application/json').status_code)

    def test_bearer_token_allows(self):
        resp = self.client.post(reverse('api_nav_rest_sites'),
                                data=json.dumps({'name': 'Bearer 站', 'url': 'https://bearer.example'}),
                                content_type='application/json',
                                HTTP_AUTHORIZATION=f'Bearer {self.TOKEN}')
        self.assertEqual(201, resp.status_code)
