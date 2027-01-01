# nav/tests_nav_ai_cache.py
"""进程内 AI 结果缓存 / 导入幂等复用测试。"""
import json
import time
from unittest import mock

from django.test import SimpleTestCase, TestCase, override_settings
from django.urls import reverse

from . import ai_cache
from .models import NavAiConfig, NavSite


@override_settings(NAV_AI_CACHE=True)
class AiCacheTests(SimpleTestCase):

    def setUp(self):
        ai_cache.clear()

    def tearDown(self):
        ai_cache.clear()

    def test_hit_reuses_result_without_calling_producer_again(self):
        calls = []

        def producer():
            calls.append(1)
            return {'answer': 'draft-1'}

        key = ai_cache.make_key('generate', 'm', {'scene': 'x'}, 'fp')
        first, cached1 = ai_cache.result_get_or_set(key, producer)
        second, cached2 = ai_cache.result_get_or_set(key, producer)

        self.assertEqual(1, len(calls))
        self.assertFalse(cached1)
        self.assertTrue(cached2)
        self.assertEqual(first, second)
        self.assertEqual({'answer': 'draft-1'}, second)

    def test_different_inputs_do_not_collide(self):
        calls = []

        def producer():
            calls.append(1)
            return {'n': len(calls)}

        k1 = ai_cache.make_key('search', 'm', {'query': '抠图'}, 'fp')
        k2 = ai_cache.make_key('search', 'm', {'query': '去背景'}, 'fp')
        ai_cache.result_get_or_set(k1, producer)
        ai_cache.result_get_or_set(k2, producer)
        self.assertEqual(2, len(calls))

    def test_fingerprint_change_invalidates_cache(self):
        calls = []

        def producer():
            calls.append(1)
            return {'ok': True}

        payload = {'scene': 'x'}
        k1 = ai_cache.make_key('suggest', 'm', payload, 'fp-a')
        k2 = ai_cache.make_key('suggest', 'm', payload, 'fp-b')
        ai_cache.result_get_or_set(k1, producer)
        ai_cache.result_get_or_set(k2, producer)
        self.assertEqual(2, len(calls))

    def test_clear_empties_cache(self):
        def producer():
            return {'v': 1}

        key = ai_cache.make_key('rag', 'm', {'query': 'q'}, 'fp')
        ai_cache.result_get_or_set(key, producer)
        ai_cache.clear()
        # 清空后未命中, producer 会再次执行
        value, cached = ai_cache.result_get_or_set(key, producer)
        self.assertFalse(cached)
        self.assertEqual({'v': 1}, value)

    def test_ttl_expiry_evicts_entry(self):
        def producer():
            return {'v': 'ttl'}

        key = ai_cache.make_key('generate', 'm', {'scene': 'x'}, 'fp')
        ai_cache.result_get_or_set(key, producer, ttl=0.05)
        time.sleep(0.1)
        _, cached = ai_cache.result_get_or_set(key, producer)
        self.assertFalse(cached)

    @override_settings(NAV_AI_CACHE=False)
    def test_settings_disable_bypasses_cache(self):
        calls = []

        def producer():
            calls.append(1)
            return {'v': 2}

        key = ai_cache.make_key('generate', 'm', {'scene': 'x'}, 'fp')
        ai_cache.result_get_or_set(key, producer)
        ai_cache.result_get_or_set(key, producer)
        self.assertEqual(2, len(calls))

    def test_idempotency_put_and_replay(self):
        payload = {'imported': [{'id': 1, 'name': 'A', 'url': 'https://a.example/'}],
                   'dead': [], 'duplicates': [], 'truncated': 0, 'truncated_names': []}
        self.assertIsNone(ai_cache.idemp_get('import-1'))
        ai_cache.idemp_put('import-1', payload)
        self.assertEqual(payload, ai_cache.idemp_get('import-1'))

    def test_idempotency_miss_returns_none(self):
        self.assertIsNone(ai_cache.idemp_get('not-present'))

    def test_cached_value_is_isolated_from_later_mutation(self):
        def producer():
            return {'items': [1, 2]}

        key = ai_cache.make_key('search', 'm', {'q': 'x'}, 'fp')
        value, _ = ai_cache.result_get_or_set(key, producer)
        value['items'].append(3)
        again, _ = ai_cache.result_get_or_set(key, producer)
        self.assertEqual([1, 2], again['items'])


class AiImportIdempotencyEndpointTests(TestCase):
    """导入端点：同一 request_id 重试短期回放上次成功结果，不重复入库/测活。"""

    def setUp(self):
        ai_cache.clear()
        NavAiConfig.objects.create(base_url='https://api.test', api_key='k', model='m')

    def tearDown(self):
        ai_cache.clear()

    def test_replay_reuses_payload_without_reentering_pipeline(self):
        calls = {'check': 0}

        def fake_check_links(urls, proxy, budget=None):
            calls['check'] += 1
            return {u: {'url': u, 'ok': True, 'status': 200, 'error': ''} for u in urls}

        payload = {'category': '设计资源', 'subcat': '素材库', 'proxy': '',
                   'request_id': 'idem-replay-1',
                   'sites': [{'name': '可导入', 'url': 'https://s1.example'}]}
        with mock.patch('nav.views_nav_ai._nav_check_links', side_effect=fake_check_links), \
                mock.patch('nav.views_nav_ai._nav_meta_best_effort', return_value={}):
            r1 = self.client.post(reverse('api_nav_ai_import'),
                                  data=json.dumps(payload),
                                  content_type='application/json')
            r2 = self.client.post(reverse('api_nav_ai_import'),
                                  data=json.dumps(payload),
                                  content_type='application/json')
        d1, d2 = r1.json(), r2.json()
        self.assertEqual('ok', d1['status'])
        self.assertEqual(d1['imported'], d2['imported'])
        self.assertEqual(1, NavSite.objects.filter(url='https://s1.example').count())
        # 第二次回放没有再走测活/抓 meta 管线
        self.assertEqual(1, calls['check'])

    def test_different_request_id_reenters_pipeline(self):
        calls = {'check': 0}

        def fake_check_links(urls, proxy, budget=None):
            calls['check'] += 1
            return {u: {'url': u, 'ok': True, 'status': 200, 'error': ''} for u in urls}

        base = {'category': '设计资源', 'subcat': '素材库', 'proxy': ''}
        with mock.patch('nav.views_nav_ai._nav_check_links', side_effect=fake_check_links), \
                mock.patch('nav.views_nav_ai._nav_meta_best_effort', return_value={}):
            self.client.post(reverse('api_nav_ai_import'),
                             data=json.dumps(dict(base, request_id='idem-a',
                                                  sites=[{'name': '另一站', 'url': 'https://s2.example'}])),
                             content_type='application/json')
            self.client.post(reverse('api_nav_ai_import'),
                             data=json.dumps(dict(base, request_id='idem-b',
                                                  sites=[{'name': '第三站', 'url': 'https://s3.example'}])),
                             content_type='application/json')
        # 不同幂等 key：两次都进入管线测活
        self.assertEqual(2, calls['check'])


@override_settings(NAV_AI_CACHE=True)
class AiGenerateCacheEndpointTests(TestCase):
    """只读生成端点：同入参第二次命中缓存，不再重复调上游。"""

    def setUp(self):
        ai_cache.clear()
        NavAiConfig.objects.create(base_url='https://api.test', api_key='k', model='m')

    def tearDown(self):
        ai_cache.clear()

    def test_repeated_request_hits_cache_once_upstream(self):
        fake_content = json.dumps([{'name': '新站', 'url': 'https://newsite.com',
                                   'description': 'x', 'subcat': ''}])
        meta = {'content': fake_content, 'reasoning': '', 'model': 'm', 'elapsed_ms': 10}
        calls = []

        def fake_meta(*a, **k):
            calls.append(1)
            return meta

        with mock.patch('nav.ai.chat_with_meta', side_effect=fake_meta), \
                mock.patch('nav.views_nav_ai._ai_cooldown_response', return_value=None):
            r1 = self.client.post(reverse('api_nav_ai_generate'),
                                  data=json.dumps({'category': '设计资源', 'count': 1,
                                                   'scene': '设计素材站'}),
                                  content_type='application/json')
            r2 = self.client.post(reverse('api_nav_ai_generate'),
                                  data=json.dumps({'category': '设计资源', 'count': 1,
                                                   'scene': '设计素材站'}),
                                  content_type='application/json')
        d1, d2 = r1.json(), r2.json()
        self.assertEqual('ok', d1['status'])
        self.assertEqual('ok', d2['status'])
        self.assertEqual(1, len(calls))           # 第二次命中缓存，未再调上游
        self.assertTrue(d2['cached'])
        self.assertEqual(d1['drafts'], d2['drafts'])

    def test_changed_input_misses_cache(self):
        fake_content = json.dumps([{'name': '新站', 'url': 'https://newsite.com',
                                   'description': 'x', 'subcat': ''}])
        meta = {'content': fake_content, 'reasoning': '', 'model': 'm', 'elapsed_ms': 10}
        calls = []

        def fake_meta(*a, **k):
            calls.append(1)
            return meta

        with mock.patch('nav.ai.chat_with_meta', side_effect=fake_meta), \
                mock.patch('nav.views_nav_ai._ai_cooldown_response', return_value=None):
            self.client.post(reverse('api_nav_ai_generate'),
                             data=json.dumps({'category': '设计资源', 'count': 1,
                                              'scene': '设计素材站 A'}),
                             content_type='application/json')
            self.client.post(reverse('api_nav_ai_generate'),
                             data=json.dumps({'category': '设计资源', 'count': 1,
                                              'scene': '设计素材站 B'}),
                             content_type='application/json')
        self.assertEqual(2, len(calls))
