"""跨端同步 API 测试（2026-12-31）：星标 / 最近使用 / 偏好合并语义与权限。"""

import json
import os
from unittest import mock

from django.test import TestCase
from django.urls import reverse

from .models import NavUserState


class NavSyncApiTests(TestCase):
    """GET/POST /api/nav/sync/：合并语义、版本号、冲突标记与类型校验。"""

    def _post(self, payload, **extra):
        return self.client.post(reverse('api_nav_sync'), data=json.dumps(payload),
                                content_type='application/json', **extra)

    def test_get_default_state(self):
        resp = self.client.get(reverse('api_nav_sync'))
        self.assertEqual(200, resp.status_code)
        data = resp.json()
        self.assertEqual('ok', data['status'])
        self.assertEqual(0, data['rev'])
        self.assertEqual([], data['stars'])
        self.assertEqual([], data['recent'])
        self.assertEqual({}, data['prefs'])
        self.assertFalse(data['conflict'])

    def test_post_merges_stars_recent_prefs_and_bumps_rev(self):
        self._post({'stars': ['https://a.example', 'https://b.example'],
                    'recent': [{'url': 'https://a.example', 'name': 'A'}],
                    'prefs': {'theme': 'dark', 'sort': 'usage'}})
        resp = self._post({'stars': ['https://b.example', 'https://c.example'],
                           'recent': [{'url': 'https://c.example'}],
                           'prefs': {'sort': 'alpha'}})
        self.assertEqual(200, resp.status_code)
        data = resp.json()
        # stars 并集：客户端优先，去重保序
        self.assertEqual(['https://b.example', 'https://c.example', 'https://a.example'],
                         data['stars'])
        # recent 按 url 去重，客户端新条目在前
        self.assertEqual(['https://c.example', 'https://a.example'],
                         [r['url'] for r in data['recent']])
        # prefs 浅合并：客户端值覆盖，未提供的键保留
        self.assertEqual({'theme': 'dark', 'sort': 'alpha'}, data['prefs'])
        self.assertEqual(2, data['rev'])

    def test_recent_dedup_and_truncate(self):
        client = [{'url': f'https://r{i}.example'} for i in range(120)]
        resp = self._post({'recent': client})
        self.assertEqual(200, resp.status_code)
        self.assertEqual(100, len(resp.json()['recent']))

    def test_conflict_flag_when_base_rev_behind(self):
        self._post({'prefs': {'a': 1}})
        self._post({'prefs': {'b': 2}})
        resp = self._post({'base_rev': 0, 'prefs': {'c': 3}})
        self.assertEqual(200, resp.status_code)
        data = resp.json()
        self.assertTrue(data['conflict'])
        self.assertEqual(3, data['rev'])
        self.assertEqual({'a': 1, 'b': 2, 'c': 3}, data['prefs'])

    def test_conflict_false_when_base_rev_matches(self):
        self._post({'prefs': {'a': 1}})
        resp = self._post({'base_rev': 1, 'prefs': {'b': 2}})
        self.assertFalse(resp.json()['conflict'])

    def test_type_validation_returns_400(self):
        bad_payloads = [
            {'stars': 'not-a-list'},
            {'recent': 'not-a-list'},
            {'prefs': ['not', 'a-dict']},
        ]
        for payload in bad_payloads:
            with self.subTest(payload=payload):
                resp = self._post(payload)
                self.assertEqual(400, resp.status_code)
                self.assertEqual('error', resp.json()['status'])

    def test_invalid_json_returns_400(self):
        resp = self.client.post(reverse('api_nav_sync'), data='{bad',
                                content_type='application/json')
        self.assertEqual(400, resp.status_code)


class NavSyncOwnerOnlyTests(TestCase):
    """配置 NAV_WRITE_TOKEN 后：无令牌 403，Bearer 令牌放行。"""

    TOKEN = 'sync-secret'

    def setUp(self):
        self._env = mock.patch.dict(os.environ, {'NAV_WRITE_TOKEN': self.TOKEN})
        self._env.start()
        self.addCleanup(self._env.stop)

    def test_get_requires_owner(self):
        resp = self.client.get(reverse('api_nav_sync'))
        self.assertEqual(403, resp.status_code)

    def test_post_requires_token(self):
        resp = self.client.post(reverse('api_nav_sync'), data='{}',
                                content_type='application/json')
        self.assertEqual(403, resp.status_code)

    def test_bearer_token_allows(self):
        resp = self.client.post(reverse('api_nav_sync'), data=json.dumps({'prefs': {'k': 'v'}}),
                                content_type='application/json',
                                HTTP_AUTHORIZATION=f'Bearer {self.TOKEN}')
        self.assertEqual(200, resp.status_code)
        self.assertEqual('ok', resp.json()['status'])

    def test_wrong_token_rejected(self):
        resp = self.client.get(reverse('api_nav_sync'),
                               HTTP_AUTHORIZATION='Bearer wrong')
        self.assertEqual(403, resp.status_code)
