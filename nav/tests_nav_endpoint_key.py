# nav/tests_nav_endpoint_key.py
"""NavAiEndpoint.api_key 落库加密 / 解密读取 / 历史明文迁移测试。

覆盖:
- 保存后库内为 encv1: 密文,上游请求拿到的是明文;
- key_hint / 接口摘要基于明文末四位,绝不回密文;
- 历史明文行可读;密文损坏视为无 Key;
- 0029 迁移:配置密钥时加密历史行、未配置时不动、可逆且幂等;
- GET 响应不泄露明文或密文。
"""
import importlib
import os
from unittest import mock

from django.apps import apps as django_apps
from django.test import TestCase
from django.urls import reverse

from . import ai_key
from .models import NavAiEndpoint
from .views_nav_ai import _nav_ai_endpoint_brief, _nav_ai_key_for

MIGRATION = importlib.import_module('nav.migrations.0029_encrypt_endpoint_keys')

SECRET = 'unit-test-secret-endpoint-0123456789'


class EndpointKeyCryptoTests(TestCase):

    def setUp(self):
        os.environ.pop('NAV_AI_KEY_SECRET', None)

    def tearDown(self):
        os.environ.pop('NAV_AI_KEY_SECRET', None)

    def _post_cfg(self, payload):
        return self.client.post(reverse('api_nav_ai_config'), data=payload,
                                content_type='application/json')

    def test_config_post_persists_encrypted_endpoint_key(self):
        plain = 'sk-endpoint-visible-987654'
        with mock.patch.dict(os.environ, {'NAV_AI_KEY_SECRET': SECRET}):
            resp = self._post_cfg({'base_url': 'https://a.example/v1',
                                   'api_key': plain, 'model': 'model-a'})
            self.assertEqual('ok', resp.json()['status'])
            ep = NavAiEndpoint.objects.get(base_url='https://a.example/v1')
            self.assertTrue(ep.api_key.startswith(ai_key.PREFIX))
            self.assertNotEqual(plain, ep.api_key)
            self.assertEqual(plain, ai_key.decrypt_persisted_key(ep.api_key))
            # 上游读取路径解回明文
            self.assertEqual(plain, _nav_ai_key_for('https://a.example/v1', ''))

    def test_endpoint_brief_hint_based_on_plaintext(self):
        plain = 'sk-aaaaaaaa'
        with mock.patch.dict(os.environ, {'NAV_AI_KEY_SECRET': SECRET}):
            sealed = ai_key.encrypt_persisted_key(plain)
            ep = NavAiEndpoint.objects.create(base_url='https://h.example/v1',
                                             api_key=sealed, model='m')
            brief = _nav_ai_endpoint_brief(ep)
            self.assertTrue(brief['api_key_set'])
            self.assertEqual('••••aaaa', brief['api_key_hint'])
            # 摘要里既不能有明文,也不能有密文
            self.assertNotIn(plain, str(brief))
            self.assertNotIn(sealed, str(brief))

    def test_key_hint_plaintext_row(self):
        ep = NavAiEndpoint.objects.create(base_url='https://h1.example/v1',
                                         api_key='sk-abcd1234567890', model='m')
        self.assertEqual('••••7890', ep.key_hint())

    def test_key_hint_encrypted_row_based_on_plaintext(self):
        with mock.patch.dict(os.environ, {'NAV_AI_KEY_SECRET': SECRET}):
            sealed = ai_key.encrypt_persisted_key('sk-hint-xyz12345')
            ep = NavAiEndpoint.objects.create(base_url='https://h2.example/v1',
                                              api_key=sealed, model='m')
            self.assertEqual('••••2345', ep.key_hint())
            # hint 里绝不出现密文片段
            self.assertNotIn(sealed, ep.key_hint())

    def test_key_hint_corrupt_ciphertext_is_blank(self):
        with mock.patch.dict(os.environ, {'NAV_AI_KEY_SECRET': SECRET}):
            sealed = ai_key.encrypt_persisted_key('sk-tampered-hint')
            body = sealed[len(ai_key.PREFIX):]
            flipped = body[:5] + ('A' if body[5] != 'A' else 'B') + body[6:]
            ep = NavAiEndpoint.objects.create(base_url='https://h3.example/v1',
                                              api_key=ai_key.PREFIX + flipped)
            self.assertEqual('', ep.key_hint())

    def test_key_hint_empty(self):
        ep = NavAiEndpoint.objects.create(base_url='https://h4.example/v1', api_key='')
        self.assertEqual('', ep.key_hint())

    def test_key_hint_matches_endpoint_brief(self):
        with mock.patch.dict(os.environ, {'NAV_AI_KEY_SECRET': SECRET}):
            sealed = ai_key.encrypt_persisted_key('sk-brief-9999')
            ep = NavAiEndpoint.objects.create(base_url='https://h5.example/v1', api_key=sealed)
            self.assertEqual(ep.key_hint(), _nav_ai_endpoint_brief(ep)['api_key_hint'])

    def test_non_ascii_overlong_key_persists_within_column(self):
        from .models import NavAiConfig
        plain = '🔑' * 100 + 'sk-end'
        with mock.patch.dict(os.environ, {'NAV_AI_KEY_SECRET': SECRET}):
            resp = self._post_cfg({'base_url': 'https://nl.example/v1',
                                   'api_key': plain, 'model': 'm'})
            self.assertEqual('ok', resp.json()['status'])
            ep = NavAiEndpoint.objects.get(base_url='https://nl.example/v1')
            self.assertLessEqual(len(ep.api_key), 512)
            self.assertEqual(ai_key.truncate_plaintext_key(plain),
                             ai_key.decrypt_persisted_key(ep.api_key))
            # 配置主 Key 同样在列宽内、可解回截断明文
            cfg = NavAiConfig.get_solo()
            self.assertLessEqual(len(cfg.api_key), 512)
            self.assertEqual(ai_key.truncate_plaintext_key(plain),
                             ai_key.decrypt_persisted_key(cfg.api_key))

    def test_legacy_plaintext_endpoint_still_reads(self):
        ep = NavAiEndpoint.objects.create(base_url='https://l.example/v1',
                                         api_key='sk-legacy-endpoint', model='m')
        # 无密钥环境:明文直通
        self.assertEqual('sk-legacy-endpoint',
                         _nav_ai_key_for('https://l.example/v1', ''))
        brief = _nav_ai_endpoint_brief(ep)
        self.assertTrue(brief['api_key_set'])
        self.assertEqual('••••oint', brief['api_key_hint'])

    def test_tampered_ciphertext_treated_as_no_key(self):
        with mock.patch.dict(os.environ, {'NAV_AI_KEY_SECRET': SECRET}):
            sealed = ai_key.encrypt_persisted_key('sk-tampered-value')
            body = sealed[len(ai_key.PREFIX):]
            flipped = body[:5] + ('A' if body[5] != 'A' else 'B') + body[6:]
            tampered = ai_key.PREFIX + flipped
            ep = NavAiEndpoint.objects.create(base_url='https://t.example/v1',
                                              api_key=tampered, model='m')
            # 损坏密文不静默发给上游:视为无 Key
            self.assertEqual('', _nav_ai_key_for('https://t.example/v1', ''))
            brief = _nav_ai_endpoint_brief(ep)
            self.assertFalse(brief['api_key_set'])
            self.assertEqual('', brief['api_key_hint'])

    def test_models_probe_sends_decrypted_plaintext(self):
        plain = 'sk-profile-plain'
        with mock.patch.dict(os.environ, {'NAV_AI_KEY_SECRET': SECRET}):
            sealed = ai_key.encrypt_persisted_key(plain)
            NavAiEndpoint.objects.create(base_url='https://p.example/v1',
                                        api_key=sealed)
            r = mock.Mock(status_code=200, content=b'{"data": []}')
            r.json.return_value = {'data': []}
            with mock.patch('nav.views_nav_ai.requests.get', return_value=r) as get:
                self.client.post(reverse('api_nav_ai_models'),
                                 data={'base_url': 'https://p.example/v1'},
                                 content_type='application/json')
        self.assertEqual('Bearer ' + plain, get.call_args.kwargs['headers']['Authorization'])

    def test_get_response_never_leaks_plaintext_or_ciphertext(self):
        plain = 'sk-resp-leak-55555'
        with mock.patch.dict(os.environ, {'NAV_AI_KEY_SECRET': SECRET}):
            self._post_cfg({'base_url': 'https://r.example/v1',
                            'api_key': plain, 'model': 'm'})
            ep = NavAiEndpoint.objects.get(base_url='https://r.example/v1')
            sealed = ep.api_key
            payload = self.client.get(reverse('api_nav_ai_config')).json()
        self.assertNotIn(plain, str(payload))
        self.assertNotIn(sealed, str(payload))

    def test_300_char_ascii_key_fits_column(self):
        with mock.patch.dict(os.environ, {'NAV_AI_KEY_SECRET': SECRET}):
            sealed = ai_key.encrypt_persisted_key('k' * 300)
            self.assertLessEqual(len(sealed), 512)
            ep = NavAiEndpoint.objects.create(base_url='https://len.example/v1',
                                              api_key=sealed, model='m')
            self.assertEqual('k' * 300, ai_key.decrypt_persisted_key(ep.api_key))


class EndpointKeyMigrationTests(TestCase):

    def setUp(self):
        os.environ.pop('NAV_AI_KEY_SECRET', None)

    def tearDown(self):
        os.environ.pop('NAV_AI_KEY_SECRET', None)

    def test_forward_encrypts_plaintext_history_with_secret(self):
        with mock.patch.dict(os.environ, {'NAV_AI_KEY_SECRET': SECRET}):
            NavAiEndpoint.objects.create(base_url='https://m1.example/v1',
                                        api_key='sk-history-one', model='m')
            NavAiEndpoint.objects.create(base_url='https://m2.example/v1',
                                        api_key='sk-history-two', model='m')
            MIGRATION._encrypt_endpoints(django_apps, None)
            rows = {e.base_url: e.api_key for e in NavAiEndpoint.objects.all()}
            for sealed in rows.values():
                self.assertTrue(sealed.startswith(ai_key.PREFIX))
            # 幂等:再跑一次不会叠前缀或损坏
            MIGRATION._encrypt_endpoints(django_apps, None)
            rows = {e.base_url: e.api_key for e in NavAiEndpoint.objects.all()}
            for sealed in rows.values():
                self.assertTrue(sealed.startswith(ai_key.PREFIX))
                self.assertEqual(1, sealed.count(ai_key.PREFIX))
            self.assertEqual('sk-history-one',
                             ai_key.decrypt_persisted_key(rows['https://m1.example/v1']))

    def test_forward_leaves_plaintext_without_secret(self):
        NavAiEndpoint.objects.create(base_url='https://n1.example/v1',
                                     api_key='sk-no-secret', model='m')
        MIGRATION._encrypt_endpoints(django_apps, None)
        ep = NavAiEndpoint.objects.get(base_url='https://n1.example/v1')
        self.assertEqual('sk-no-secret', ep.api_key)

    def test_reverse_decrypts_back_to_plaintext(self):
        with mock.patch.dict(os.environ, {'NAV_AI_KEY_SECRET': SECRET}):
            NavAiEndpoint.objects.create(base_url='https://rv.example/v1',
                                         api_key='sk-revert-me', model='m')
            MIGRATION._encrypt_endpoints(django_apps, None)
            ep = NavAiEndpoint.objects.get(base_url='https://rv.example/v1')
            self.assertTrue(ep.api_key.startswith(ai_key.PREFIX))
            MIGRATION._decrypt_endpoints(django_apps, None)
            ep.refresh_from_db()
            self.assertEqual('sk-revert-me', ep.api_key)

    def test_migration_does_not_bump_updated_at(self):
        from django.utils import timezone
        with mock.patch.dict(os.environ, {'NAV_AI_KEY_SECRET': SECRET}):
            ep = NavAiEndpoint.objects.create(base_url='https://ts.example/v1',
                                             api_key='sk-ts', model='m')
            old = ep.updated_at
            MIGRATION._encrypt_endpoints(django_apps, None)
            ep.refresh_from_db()
            self.assertEqual(old, ep.updated_at)
