# nav/tests_nav_ai_key.py
"""NavAiConfig API Key 落库加密 / 解密读取 / 明文兼容测试。"""
import os
from unittest import mock

from django.test import TestCase, override_settings

from . import ai_key
from .models import NavAiConfig


class AiKeyCryptoTests(TestCase):

    def setUp(self):
        self.secret = 'unit-test-secret-0123456789'
        os.environ.pop('NAV_AI_KEY_SECRET', None)

    def tearDown(self):
        os.environ.pop('NAV_AI_KEY_SECRET', None)

    def test_encrypt_decrypt_roundtrip(self):
        with mock.patch.dict(os.environ, {'NAV_AI_KEY_SECRET': self.secret}):
            plain = 'sk-abcDEF123456-中文Key'
            sealed = ai_key.encrypt_persisted_key(plain)
            self.assertTrue(sealed.startswith(ai_key.PREFIX))
            self.assertNotEqual(plain, sealed)
            self.assertEqual(plain, ai_key.decrypt_persisted_key(sealed))

    def test_legacy_plaintext_read_compat(self):
        # 无前缀一律按明文读取（老数据平滑兼容）
        self.assertEqual('sk-legacy-plain', ai_key.decrypt_persisted_key('sk-legacy-plain'))
        self.assertEqual('', ai_key.decrypt_persisted_key(''))

    def test_empty_key_stays_empty(self):
        with mock.patch.dict(os.environ, {'NAV_AI_KEY_SECRET': self.secret}):
            self.assertEqual('', ai_key.encrypt_persisted_key(''))

    def test_no_secret_passthrough_plaintext(self):
        # 未配置密钥：明文存储、明文读取，不引入前缀
        plain = 'sk-plain-no-secret'
        self.assertEqual(plain, ai_key.encrypt_persisted_key(plain))
        self.assertEqual(plain, ai_key.decrypt_persisted_key(plain))

    def test_tampered_ciphertext_raises(self):
        with mock.patch.dict(os.environ, {'NAV_AI_KEY_SECRET': self.secret}):
            sealed = ai_key.encrypt_persisted_key('sk-secret-value')
            body = sealed[len(ai_key.PREFIX):]
            flipped = body[:5] + ('A' if body[5] != 'A' else 'B') + body[6:]
            tampered = ai_key.PREFIX + flipped
            with self.assertRaises(ValueError):
                ai_key.decrypt_persisted_key(tampered)

    def test_rotated_secret_rejects_old_data(self):
        with mock.patch.dict(os.environ, {'NAV_AI_KEY_SECRET': 'secret-A'}):
            sealed = ai_key.encrypt_persisted_key('sk-old-data')
        with mock.patch.dict(os.environ, {'NAV_AI_KEY_SECRET': 'secret-B'}):
            with self.assertRaises(ValueError):
                ai_key.decrypt_persisted_key(sealed)

    def test_config_save_encrypts_and_response_never_leaks_plaintext(self):
        from django.urls import reverse
        from django.test import Client
        plain = 'sk-visible-plain-987654'
        with mock.patch.dict(os.environ, {'NAV_AI_KEY_SECRET': self.secret}):
            client = Client()
            resp = client.post(reverse('api_nav_ai_config'),
                               data={'base_url': 'https://api.example/v1',
                                     'api_key': plain, 'model': 'm1'},
                               content_type='application/json')
            self.assertEqual('ok', resp.json()['status'])
            cfg = NavAiConfig.get_solo()
            self.assertTrue(cfg.api_key.startswith(ai_key.PREFIX))
            # 服务端读取路径能解回明文
            self.assertEqual(plain, ai_key.decrypt_persisted_key(cfg.api_key))
            # GET 响应只回脱敏标记，绝不回明文
            payload = client.get(reverse('api_nav_ai_config')).json()
            self.assertNotIn(plain, str(payload))
            self.assertTrue(payload['api_key_set'])

    def test_truncate_key_utf8_boundary_safe(self):
        # 按字节截断不切断多字节字符;尾部残缺字符整体丢弃
        self.assertEqual('中' * 116, ai_key.truncate_plaintext_key('中' * 200, 350))
        # emoji 4 字节:350 字节放不下完整 emoji 时整字符丢弃,不出现半个字符
        out = ai_key.truncate_plaintext_key('😀' * 100, 350)
        self.assertEqual(out, '😀' * 87)
        # ASCII 按字符截
        self.assertEqual('a' * 300, ai_key.truncate_plaintext_key('a' * 400, 300))

    def test_non_ascii_key_roundtrip_within_column(self):
        with mock.patch.dict(os.environ, {'NAV_AI_KEY_SECRET': self.secret}):
            for plain in ['sk-中文Key-密钥', 'emoji-🔑🔒🔐', '日' * 300, '中' * 300]:
                sealed = ai_key.encrypt_persisted_key(plain)
                self.assertLessEqual(len(sealed), ai_key.COLUMN_MAX_LENGTH)
                expected = ai_key.truncate_plaintext_key(plain)
                self.assertEqual(expected, ai_key.decrypt_persisted_key(sealed))

    def test_overlong_multibyte_key_ciphertext_fits_column(self):
        with mock.patch.dict(os.environ, {'NAV_AI_KEY_SECRET': self.secret}):
            # 超长 4 字节 emoji Key:密文仍 ≤ 512,且可解回截断后的明文
            plain = '🔑' * 200
            sealed = ai_key.encrypt_persisted_key(plain)
            self.assertLessEqual(len(sealed), ai_key.COLUMN_MAX_LENGTH)
            expected = ai_key.truncate_plaintext_key(plain)
            self.assertEqual(expected, ai_key.decrypt_persisted_key(sealed))
            self.assertNotEqual(plain, expected)

    def test_plaintext_passthrough_truncated_fits_column(self):
        # 未配置密钥:明文直通,超长 Key 同样按字节截断落库
        plain = '中' * 400
        stored = ai_key.encrypt_persisted_key(plain)
        self.assertLessEqual(len(stored), ai_key.COLUMN_MAX_LENGTH)
        self.assertEqual(ai_key.truncate_plaintext_key(plain), stored)

    def test_plaintext_legacy_row_still_reads(self):
        # 历史明文行：不加密读取，接口可用
        cfg = NavAiConfig.get_solo()
        cfg.api_key = 'sk-legacy-row'
        cfg.base_url = 'https://api.example/v1'
        cfg.model = 'm1'
        cfg.save()
        from .ai import get_config
        self.assertEqual('sk-legacy-row', get_config()['api_key'])
