# nav/tests_nav_audit_fixes.py
"""2026-12-20 代码审核复核后的回归测试。

覆盖安全入口收口、输入清洗、隐性 Bug(探活隔离/GBK/内置导出/休眠排序/
分类表保护/Meta 解析/时区/记忆轮数)与性能修复的关键不变量。
"""
import json
import os
from datetime import datetime, timedelta
from unittest import mock

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from django.urls import reverse

from .models import NavCategory, NavSite, NavTool
from .tests_nav_common import TestCase, nav_text
from .views_nav_base import (
    _builtin_customized, _clean_nav_favicon, _normalize_nav_url,
    _save_category_order, _parse_site_meta,
)


class AuditOwnerOnlyTests(TestCase):
    TOKEN = 'audit-s3cret'

    def setUp(self):
        self._env = mock.patch.dict(os.environ, {'NAV_WRITE_TOKEN': self.TOKEN})
        self._env.start()
        self.addCleanup(self._env.stop)

    def test_private_get_endpoints_require_owner(self):
        site = NavSite.objects.create(name='私有', url='https://private.example',
                                      category='隐藏', alternates=[{'name': '镜像', 'url': 'https://mirror.example'}])
        tool = NavTool.objects.create(name='私有工具', category='我的工具', original_filename='t.html')
        for name, url in (
            ('api_nav_duplicates', reverse('api_nav_duplicates')),
            ('api_nav_alt_swap', reverse('api_nav_alt_swap') + '?id=%d' % site.pk),
            ('nav_tool_open', reverse('nav_tool_open', args=[tool.pk])),
        ):
            with self.subTest(name=name):
                resp = self.client.get(url)
                self.assertEqual(403, resp.status_code)
                self.assertEqual('owner_only', resp.json()['code'])
                ok = self.client.get(url, HTTP_X_NAV_WRITE_TOKEN=self.TOKEN)
                self.assertNotEqual(403, ok.status_code)


class AuditFaviconUrlTests(TestCase):
    def test_clean_nav_favicon_whitelist(self):
        for ok in ('', 'https://cdn.example/a.png', 'http://a.example/f.ico',
                   '/nav-fav/fav_abc.png', 'data:image/png;base64,AAAA'):
            self.assertEqual(ok, _clean_nav_favicon(ok))
        for bad in ('javascript:alert(1)', 'data:text/html,<b>x</b>', 'data:image/png,plain',
                    'ftp://a.example/x', '//evil.example/x'):
            self.assertEqual('', _clean_nav_favicon(bad), bad)

    def test_add_and_edit_strip_unsafe_favicon(self):
        r = self.client.post(reverse('nav_add'), data=json.dumps({
            'name': '站', 'url': 'https://fav.example', 'category': '测试',
            'favicon': 'javascript:alert(1)'}), content_type='application/json')
        sid = r.json()['id']
        self.assertEqual('', NavSite.objects.get(pk=sid).favicon)
        self.client.post(reverse('nav_edit'), data=json.dumps({
            'id': sid, 'name': '站', 'url': 'https://fav.example', 'category': '测试',
            'favicon': 'data:image/png;base64,AAAA'}), content_type='application/json')
        self.assertEqual('data:image/png;base64,AAAA', NavSite.objects.get(pk=sid).favicon)

    def test_uppercase_url_scheme_not_double_prefixed(self):
        self.assertEqual('HTTP://Example.com', _normalize_nav_url('HTTP://Example.com'))
        self.assertEqual('HTTPS://Example.com', _normalize_nav_url('HTTPS://Example.com'))


class AuditInputBoundsTests(TestCase):
    def test_import_rejects_oversize_file(self):
        upload = SimpleUploadedFile('nav.json', b'{}', content_type='application/json')
        with mock.patch('nav.views_nav_export.NAV_IMPORT_MAX_BYTES', 1):
            resp = self.client.post(reverse('nav_import'), {'nav_file': upload})
        self.assertEqual(400, resp.status_code)
        self.assertIn('上限', resp.json()['message'])

    def test_tool_upload_gbk_is_transcoded_and_opens(self):
        html = '<html><head><title>中文工具</title></head><body><h1>中文内容</h1></body></html>'
        up = SimpleUploadedFile('gbk.html', html.encode('gbk'), content_type='text/html')
        with override_settings(MEDIA_ROOT='/tmp/nav-audit-media'):
            r = self.client.post(reverse('nav_tool_upload'), {'tool_file': up, 'name': 'GBK 工具'})
            self.assertEqual(200, r.status_code, r.content)
            tool = NavTool.objects.get(pk=r.json()['id'])
            opened = self.client.get(reverse('nav_tool_open', args=[tool.pk]))
            self.assertEqual(200, opened.status_code)
            self.assertIn('中文内容', opened.content.decode('utf-8'))

    def test_batch_tags_enforce_same_limits_as_single_edit(self):
        s = NavSite.objects.create(name='标签', url='https://tag.example', category='测试',
                                   tags=['旧一', '旧二', '旧三', '旧四', '旧五', '旧六', '旧七'])
        many = ['标签' + str(i) + '非常长' for i in range(10)]
        r = self.client.post(reverse('api_nav_batch'), data=json.dumps({
            'action': 'tags', 'ids': [s.pk], 'tags': many}), content_type='application/json')
        self.assertEqual(200, r.status_code)
        tags = NavSite.objects.get(pk=s.pk).tags
        self.assertLessEqual(len(tags), 8)
        self.assertTrue(all(len(t) <= 10 for t in tags))


class AuditMetaTests(TestCase):
    def test_title_unescaped_and_apostrophe_kept(self):
        html = ('<html><head><title>示例 &amp; 公司</title>'
                '<meta name="description" content="It\'s an AI tool">')
        meta = _parse_site_meta('https://example.com', html.encode('utf-8'))
        self.assertEqual('示例 & 公司', meta['title'])
        self.assertEqual("It's an AI tool", meta['description'])

    def test_single_quoted_attributes(self):
        html = ("<html><head><link rel='icon' href='/fav.ico'>"
                "<meta name='description' content='单引号说明'></head></html>")
        meta = _parse_site_meta('https://example.com', html.encode('utf-8'))
        self.assertEqual('https://example.com/fav.ico', meta['favicon'])
        self.assertEqual('单引号说明', meta['description'])

    def test_reverse_attr_apostrophe(self):
        html = '<html><head><meta content="Don\'t stop" property="og:description"></head></html>'
        self.assertEqual("Don't stop", _parse_site_meta('https://example.com', html.encode())['description'])


class AuditDataConsistencyTests(TestCase):
    def test_builtin_customized_detects_tags_order_archived(self):
        from .nav_data import DEFAULT_SITES
        seed = DEFAULT_SITES[0]
        from .views_nav_base import _clean_nav_children, _clean_nav_tags
        base = dict(name=seed['name'], category=seed['category'],
                    subcat=seed.get('subcat', ''), description=seed.get('description', ''),
                    children=_clean_nav_children(seed.get('children')),
                    alternates=_clean_nav_children(seed.get('alternates')),
                    tags=_clean_nav_tags(seed.get('tags')), order=None, archived_at=None,
                    note='', favicon='', site_title='', icon_text='', icon_color='', icon_size=0)
        site = NavSite(**base)
        self.assertFalse(_builtin_customized(site, seed))
        site.tags = ['新标签']
        self.assertTrue(_builtin_customized(site, seed))
        site = NavSite(**base); site.order = 3
        self.assertTrue(_builtin_customized(site, seed))
        site = NavSite(**base); site.archived_at = datetime.now()
        self.assertTrue(_builtin_customized(site, seed))

    def test_swap_and_pin_ignore_archived_sites(self):
        from django.utils import timezone
        a = NavSite.objects.create(name='A', url='https://a.example', category='组', order=2)
        b = NavSite.objects.create(name='B', url='https://b.example', category='组', order=5)
        arch = NavSite.objects.create(name='睡', url='https://sleep.example', category='组',
                                      order=999999, archived_at=timezone.now())
        r = self.client.post(reverse('nav_site_swap'), data=json.dumps(
            {'id': b.pk, 'dir': 'up'}), content_type='application/json')
        self.assertEqual(200, r.status_code)
        a.refresh_from_db(); b.refresh_from_db(); arch.refresh_from_db()
        self.assertEqual(5, a.order)
        self.assertEqual(2, b.order)
        self.assertEqual(999999, arch.order)
        self.client.post(reverse('nav_site_pin'), data=json.dumps(
            {'id': a.pk, 'where': 'bottom'}), content_type='application/json')
        a.refresh_from_db()
        self.assertEqual(1002, a.order)   # 只基于可见组最大值 2，不被休眠站的 999999 影响

    def test_empty_category_order_does_not_wipe_table(self):
        NavCategory.objects.create(name='保留分类', order=0, hidden=False)
        _save_category_order([])
        self.assertTrue(NavCategory.objects.filter(name='保留分类').exists())
        r = self.client.post(reverse('nav_category_order'), data=json.dumps({'order': []}),
                             content_type='application/json')
        self.assertEqual(400, r.status_code)
        self.assertTrue(NavCategory.objects.filter(name='保留分类').exists())

    def test_link_fix_never_clears_name_or_category(self):
        s = NavSite.objects.create(name='原名', url='https://keep.example', category='原分类')
        r = self.client.post(reverse('api_nav_link_fix'), data=json.dumps({
            'overwrite': True, 'items': [{'id': s.pk, 'url': s.url, 'name': '', 'category': ''}],
        }), content_type='application/json')
        self.assertEqual(200, r.status_code)
        s.refresh_from_db()
        self.assertEqual('原名', s.name)
        self.assertEqual('原分类', s.category)

    def test_hygiene_scanned_empty_still_counts_rows(self):
        NavSite.objects.create(name='干净', url='https://clean-audit.example', category='测试')
        data = self.client.get(reverse('api_nav_hygiene')).json()
        self.assertEqual(1, data['scanned'])
        self.assertEqual([], data['items'])

    def test_icon_upload_content_type_with_charset(self):
        up = SimpleUploadedFile('i.png', b'\x89PNG\r\n\x1a\n' + b'0' * 64,
                                content_type='image/png; charset=binary')
        with override_settings(MEDIA_ROOT='/tmp/nav-audit-media'):
            r = self.client.post(reverse('api_nav_icon_upload'), {'file': up})
        self.assertEqual(200, r.status_code)
        self.assertEqual('ok', r.json()['status'])

    def test_favicon_localize_has_stable_order(self):
        src = nav_text('views_nav_assets.py')
        self.assertIn(".order_by('id')", src)


class AuditAiAndPetTests(TestCase):
    def test_pet_memory_append_zero_rounds_keeps_no_history(self):
        from .ai import pet_memory_append
        self.assertEqual([], pet_memory_append([{'role': 'user', 'content': 'old'}], 'hi', 'yo', rounds=0))

    def test_log_call_trims_all_overflow_rows(self):
        from .ai import log_call
        from .models import NavAiCallLog
        with mock.patch('nav.ai.NAV_AI_LOG_KEEP', 5):
            for i in range(45):
                log_call('site', 'm%d' % i, True, 10, 200, 'ok')
        self.assertEqual(5, NavAiCallLog.objects.count())
        self.assertEqual('m44', NavAiCallLog.objects.order_by('-id').first().model)

    def test_chat_rejects_reasoning_only_without_content(self):
        from .ai import AiUpstreamError, chat_with_meta
        resp = mock.Mock(status_code=200)
        resp.json.return_value = {'choices': [{'message': {
            'content': '', 'reasoning_content': 'only thinking'}}]}
        with mock.patch('nav.ai.get_config', return_value={
                'base_url': 'http://x/v1', 'api_key': 'k', 'model': 'm'}):
            pass
        cfg = {'base_url': 'http://x/v1', 'api_key': 'k', 'model': 'm',
               'model_classify': '', 'model_pet': ''}
        with mock.patch('nav.ai.get_config', return_value=cfg), \
                mock.patch('nav.ai.requests.post', return_value=resp):
            with self.assertRaises(AiUpstreamError):
                chat_with_meta([])

    def test_cma_now_ok_uses_beijing_time(self):
        from . import pet_weather as wx
        now_bj = datetime.utcnow() + timedelta(hours=8)
        stale = (now_bj - timedelta(hours=76)).strftime('%Y/%m/%d %H:%M')
        fresh = (now_bj - timedelta(hours=60)).strftime('%Y/%m/%d %H:%M')
        self.assertFalse(wx._now_ok({'now': {'temperature': 12.0}, 'lastUpdate': stale}))
        self.assertTrue(wx._now_ok({'now': {'temperature': 12.0}, 'lastUpdate': fresh}))

    def test_guest_row_host_matches_owner_and_bad_url_safe(self):
        from .nav_access import _guest_site_row
        row = _guest_site_row({'url': 'https://www.Example.com:8443/x', 'favicon': None}, 1)
        self.assertEqual('example.com', row['host'])
        bad = _guest_site_row({'url': 'http://[bad/', 'favicon': 123}, 1)
        self.assertEqual('', bad['host'])
        self.assertEqual('', bad['fav_url'])

    def test_quick_random_does_not_use_order_by_question(self):
        src = nav_text('views_nav_pet.py')
        self.assertNotIn("order_by('?')", src)
        self.assertIn('randrange', src)


class AuditFollowupAiTests(TestCase):
    """第二轮审核:异常分级后的桌宠兜底边界、DeepSeek 余额地址、JSON 提取。"""

    def _configure(self, base='https://api.deepseek.com/v1', model='deepseek-chat'):
        from .models import NavAiConfig
        cfg = NavAiConfig.get_solo()
        cfg.base_url = base
        cfg.api_key = 'test-key'
        cfg.model = model
        cfg.save()
        return cfg

    def test_pet_chat_upstream_error_does_not_use_public_fallback(self):
        from .ai import AiRateLimited, AiUpstreamError
        self._configure()
        with mock.patch('nav.views_nav_pet.ai_pipeline.chat_with_meta',
                        side_effect=AiUpstreamError('上游 502')), \
                mock.patch('nav.views_nav_pet.pet_sources.fallback_chat') as fallback:
            resp = self._post_json('api_nav_pet_chat', {'text': '你好'})
        self.assertEqual(502, resp.status_code)
        self.assertTrue(resp.json()['configured'])
        self.assertEqual('error', resp.json()['status'])
        self.assertIn('上游 502', resp.json()['message'])
        fallback.assert_not_called()
        with mock.patch('nav.views_nav_pet.ai_pipeline.chat_with_meta',
                        side_effect=AiRateLimited('冷却中', retry_after=37)), \
                mock.patch('nav.views_nav_pet.pet_sources.fallback_chat') as fallback:
            resp = self._post_json('api_nav_pet_chat', {'text': '你好'})
        self.assertEqual(429, resp.status_code)
        self.assertEqual('37', resp['Retry-After'])
        fallback.assert_not_called()

    def test_pet_whisper_upstream_error_does_not_use_quip_fallback(self):
        from .ai import AiUpstreamError
        self._configure()
        with mock.patch('nav.views_nav_pet.ai_pipeline.pet_whisper_generate',
                        side_effect=AiUpstreamError('超时')), \
                mock.patch('nav.views_nav_pet.pet_sources.sweet_nothing') as fallback:
            resp = self._post_json('api_nav_pet_whisper', {})
        self.assertEqual(502, resp.status_code)
        self.assertTrue(resp.json()['configured'])
        fallback.assert_not_called()

    def test_pet_balance_strips_v1_and_reports_upstream_error(self):
        from django.core.cache import cache
        cache.clear()
        self._configure(base='https://api.deepseek.com/v1/')
        resp_mock = mock.Mock(status_code=200)
        resp_mock.json.return_value = {'is_available': True,
                                       'balance_infos': [{'currency': 'CNY', 'total_balance': '12.30'}]}
        with mock.patch('nav.ai.requests.get', return_value=resp_mock) as get:
            resp = self.client.get(reverse('api_nav_pet_balance'))
        self.assertEqual(200, resp.status_code)
        self.assertEqual('https://api.deepseek.com/user/balance', get.call_args[0][0])
        self.assertEqual('12.30', resp.json()['total_balance'])
        cache.clear()
        from .ai import AiUpstreamError
        with mock.patch('nav.ai.deepseek_balance', side_effect=AiUpstreamError('余额查询返回 401', http_status=401)):
            resp = self.client.get(reverse('api_nav_pet_balance'))
        self.assertEqual(502, resp.status_code)
        self.assertTrue(resp.json()['configured'])


class AuditFollowupDataTests(TestCase):
    def test_extract_json_array_skips_bracket_noise(self):
        from .ai import extract_json_array
        text = '[推荐列表]:\n[{"name": "A", "url": "https://a.example"}]\n备注[1]'
        self.assertEqual([{'name': 'A', 'url': 'https://a.example'}], extract_json_array(text))

    def test_normalize_url_rejects_non_http_scheme(self):
        for bad in ('ftp://a.com', 'mailto:a@b.com', 'javascript:alert(1)',
                    'data:text/html,x', '//evil.example/x'):
            self.assertEqual('', _normalize_nav_url(bad), bad)
        self.assertEqual('https://example.com:8080/x', _normalize_nav_url('example.com:8080/x'))
        resp = self._post_json('nav_add', {'name': '坏', 'url': 'ftp://a.com', 'category': '测试'})
        self.assertEqual(400, resp.status_code)

    def test_subcat_rename_rejects_long_name_and_collision(self):
        NavSite.objects.create(name='A', url='https://sub-a.example', category='C', subcat='P / 视频剪辑工具')
        NavSite.objects.create(name='B', url='https://sub-b.example', category='C', subcat='P / 视频压缩工具')
        long_parent = '长' * 48
        resp = self.client.post(reverse('nav_subcat_rename'), data=json.dumps({
            'category': 'C', 'level': 2, 'parent': 'P', 'new': long_parent}),
            content_type='application/json')
        self.assertEqual(400, resp.status_code)
        self.assertEqual(['P / 视频剪辑工具', 'P / 视频压缩工具'],
                         list(NavSite.objects.filter(category='C').order_by('name').values_list('subcat', flat=True)))
        resp = self.client.post(reverse('nav_subcat_rename'), data=json.dumps({
            'category': 'C', 'level': 3, 'parent': 'P', 'leaf': '视频剪辑工具', 'new': '视频压缩工具'}),
            content_type='application/json')
        self.assertEqual(409, resp.status_code)

    def test_import_counts_duplicate_url_once(self):
        payload = {'format': 'pinsflora-nav', 'version': 11, 'sites': [
            {'name': '重复', 'url': 'https://dup-audit.example', 'category': '测试'},
            {'name': '重复2', 'url': 'https://dup-audit.example', 'category': '测试'},
            {'name': '重复3', 'url': 'https://dup-audit.example', 'category': '测试'},
        ]}
        up = SimpleUploadedFile('dup.json', json.dumps(payload).encode('utf-8'),
                                content_type='application/json')
        r = self.client.post(reverse('nav_import'), {'nav_file': up})
        self.assertEqual(200, r.status_code)
        self.assertEqual(1, r.json()['created'])
        self.assertEqual(0, r.json()['updated'])
        up2 = SimpleUploadedFile('dup.json', json.dumps(payload).encode('utf-8'),
                                 content_type='application/json')
        r2 = self.client.post(reverse('nav_import'), {'nav_file': up2})
        self.assertEqual(1, r2.json()['updated'])
        self.assertEqual(0, r2.json()['created'])

    def test_import_tool_rollback_removes_new_file_and_keeps_old(self):
        import base64 as b64
        import shutil
        import tempfile
        tmp = tempfile.mkdtemp(prefix='nav-audit-import-')
        self.addCleanup(shutil.rmtree, tmp, ignore_errors=True)
        with override_settings(MEDIA_ROOT=tmp):
            def _post(body, patch_save=False):
                payload = {'format': 'pinsflora-nav', 'version': 11, 'sites': [],
                           'tools': [{'name': '回滚工具', 'html_b64': b64.b64encode(body).decode()}]}
                if patch_save:
                    payload['category_order'] = [{'name': 'C', 'hidden': False}]
                up = SimpleUploadedFile('t.json', json.dumps(payload).encode('utf-8'),
                                        content_type='application/json')
                if patch_save:
                    with mock.patch('nav.views_nav_export._save_category_order',
                                    side_effect=RuntimeError('boom')):
                        return self.client.post(reverse('nav_import'), {'nav_file': up})
                return self.client.post(reverse('nav_import'), {'nav_file': up})
            payload0 = {'format': 'pinsflora-nav', 'version': 11, 'sites': [],
                        'tools': [{'name': '回滚工具', 'html_b64': b64.b64encode(b'<html><body>v1</body></html>').decode()}],
                        'category_order': [{'name': 'C', 'hidden': False}]}
            # 首次导入成功
            up0 = SimpleUploadedFile('t.json', json.dumps(payload0).encode('utf-8'),
                                     content_type='application/json')
            self.assertEqual(200, self.client.post(reverse('nav_import'), {'nav_file': up0}).status_code)
            tool = NavTool.objects.get(name='回滚工具')
            old_path = tool.file.path
            self.assertTrue(os.path.exists(old_path))
            # 第二次写入新文件后让后续步骤异常,事务回滚:新文件清理、旧文件还在
            with self.assertRaises(RuntimeError):
                _post(b'<html><body>v2</body></html>', patch_save=True)
            tool.refresh_from_db()
            self.assertEqual(old_path, tool.file.path)
            self.assertTrue(os.path.exists(old_path))
            # 回滚写入的新文件也应被清理,只剩原文件
            self.assertEqual(1, len(os.listdir(os.path.join(tmp, 'nav_tools'))))

    def test_read_response_capped_streams_limits_and_closes(self):
        from .views_nav_base import _read_response_capped
        class FakeResp:
            def __init__(self):
                self.closed = False
            @property
            def content(self):
                raise AssertionError('should not read full content')
            def iter_content(self, chunk_size=8192):
                yield b'a' * 90000
                yield b'b' * 90000
            def close(self):
                self.closed = True
        resp = FakeResp()
        raw = _read_response_capped(resp, 150000)
        self.assertEqual(150000, len(raw))
        self.assertTrue(resp.closed)


class AuditFollowupPetWeatherTests(TestCase):
    def setUp(self):
        from django.core.cache import cache
        cache.clear()
        self.addCleanup(cache.clear)

    def test_concurrent_fresh_waits_for_refreshing_cache_not_old(self):
        from django.core.cache import cache
        from . import pet_weather as wx
        lat, lon, name = 30.75, 120.75, '嘉兴'
        key = wx._wx_key(lat, lon, name)
        old = {'temp': 1, 'fetched_at': 1000, 'stale': False}
        new = {'temp': 22, 'fetched_at': int(__import__('time').time())}
        cache.set(key, old, 600)
        cache.set(key + ':stale', old, 3600)
        cache.set(key + ':freshlock', 1, 15)
        cache.set(key + ':refreshing', 1, 15)
        calls = []
        def fake_sleep(sec):
            calls.append(sec)
            cache.set(key, new, 600)
            cache.delete(key + ':refreshing')
        with mock.patch('nav.pet_weather.time.sleep', side_effect=fake_sleep):
            got = wx.weather_cached(lat, lon, name, fresh=True)
        self.assertEqual(new, got)
        self.assertTrue(calls)

    def test_forecast_cached_passes_fresh_to_forecast(self):
        from . import pet_weather as wx
        with mock.patch('nav.pet_weather.forecast', return_value={'days': []}) as fc:
            wx.forecast_cached(30.75, 120.75, '嘉兴', fresh=True)
        self.assertTrue(fc.call_args.kwargs.get('fresh'))

    def test_pet_geo_post_not_allowed(self):
        resp = self.client.post(reverse('api_nav_pet_geo'), {'name': '广州'})
        self.assertEqual(405, resp.status_code)


class AuditToolUniqueAndHostCacheTests(TestCase):
    def test_navtool_name_is_unique_in_database(self):
        from django.db import IntegrityError, transaction
        NavTool.objects.create(name='唯一工具', category='我的工具', original_filename='a.html')
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                NavTool.objects.create(name='唯一工具', category='我的工具', original_filename='b.html')

    def test_navsite_host_parse_cached_and_invalid_url_safe(self):
        s = NavSite(name='A', url='https://www.Example.com/path')
        self.assertEqual('example.com', s.host)
        self.assertEqual('https://favicon.im/www.example.com', s.fav_url)
        # url 变化后缓存要失效
        s.url = 'https://other.example/x'
        self.assertEqual('other.example', s.host)
        # 畸形 IPv6 不能把首页渲染打 500
        bad = NavSite(name='坏', url='http://[bad/')
        self.assertEqual('', bad.host)
        self.assertEqual('', bad.fav_url)
        self.assertEqual('', bad.fav_url_alt)


class AuditContractAndCacheTests(TestCase):
    def test_all_api_success_status_use_ok(self):
        from pathlib import Path
        nav_dir = Path(__file__).resolve().parent
        for path in sorted(nav_dir.glob('*.py')):
            if path.name.startswith('tests_'):
                continue
            src = path.read_text(encoding='utf-8')
            self.assertNotIn("'status': 'success'", src, f'{path.name} 仍有 status=success')
            self.assertNotIn("meta['status'] = 'success'", src, f'{path.name} 仍有 meta status=success')
        for path in sorted((nav_dir / 'static' / 'js').glob('*.js')):
            src = path.read_text(encoding='utf-8')
            self.assertNotIn("status === 'success'", src, f'{path.name} 仍按 success 判成功')
            self.assertNotIn("status !== 'success'", src, f'{path.name} 仍按 success 判成功')

    def test_link_index_response_has_unified_ok_status(self):
        resp = self.client.get(reverse('api_nav_link_index'))
        self.assertEqual(200, resp.status_code)
        self.assertEqual('ok', resp.json()['status'])

    def test_guest_scope_empty_payload_is_rejected_without_touching_config(self):
        from .models import NavPublicConfig
        before = NavPublicConfig.current().scope
        with mock.patch('nav.management.commands.export_nav_public.public_payload',
                        return_value={'scope': 'public', 'sites': [], 'categories': []}):
            resp = self._post_json('api_nav_guest_scope', {'scope': 'builtin'})
        self.assertEqual(400, resp.status_code)
        self.assertEqual('error', resp.json()['status'])
        self.assertEqual(before, NavPublicConfig.current().scope)

    def test_page_cache_key_ignores_runtime_model_cache_attrs(self):
        from .page_cache import page_cache_key
        site = NavSite(name='缓存站', url='https://cache.example/', category='工具')
        before = page_cache_key([site])
        _ = site.host, site.fav_url, site.fav_url_alt
        self.assertEqual(before, page_cache_key([site]))


class AuditRedirectHelperTests(TestCase):
    def test_safe_get_stops_at_max_hops_and_closes_responses(self):
        from .views_nav_base import _safe_get
        resp = mock.Mock(status_code=302, headers={'Location': 'https://loop.example/'}, url='https://loop.example/')
        with mock.patch('nav.views_nav_base._guard_public_url'), \
                mock.patch('requests.get', return_value=resp) as get:
            with self.assertRaisesRegex(ValueError, '重定向层数过多'):
                _safe_get('https://loop.example/', max_hops=2)
        self.assertEqual(3, get.call_count)
        self.assertEqual(3, resp.close.call_count)

    def test_link_check_reports_redirect_limit(self):
        from .views_nav_check import _nav_check_link
        resp = mock.Mock(status_code=302, url='https://loop.example/',
                         headers={'Location': 'https://loop.example/'})
        with mock.patch('nav.views_nav_base._guard_public_url'), \
                mock.patch('nav.views_nav_check.requests.get', return_value=resp) as get:
            entry = _nav_check_link('https://loop.example/', '')
        self.assertEqual(4, get.call_count)
        self.assertFalse(entry['ok'])
        self.assertIn('重定向层数超限', entry['error'])
        self.assertTrue(resp.close.called)


class AuditConnectedPeerTests(TestCase):
    def _response_with_peer(self, peer):
        resp = mock.Mock(status_code=200, headers={}, url='https://ok.example/')
        sock = mock.Mock()
        sock.getpeername.return_value = peer
        resp.raw = mock.Mock(connection=mock.Mock(sock=sock))
        return resp

    def test_safe_get_rejects_dns_rebind_to_private_peer(self):
        from .views_nav_base import _safe_get
        resp = self._response_with_peer(('127.0.0.1', 443))
        with mock.patch('nav.views_nav_base._guard_public_url'), \
                mock.patch('requests.get', return_value=resp):
            with self.assertRaisesRegex(ValueError, '内网'):
                _safe_get('https://ok.example/', timeout=1)
        self.assertTrue(resp.close.called)

    def test_safe_get_accepts_public_peer_and_mock_without_sock(self):
        from .views_nav_base import _safe_get
        resp = self._response_with_peer(('93.184.216.34', 443))
        with mock.patch('nav.views_nav_base._guard_public_url'), \
                mock.patch('requests.get', return_value=resp):
            self.assertIs(resp, _safe_get('https://ok.example/', timeout=1))
        self.assertFalse(resp.close.called)

    def test_link_check_marks_private_peer_blocked(self):
        from .views_nav_check import _nav_check_link
        resp = self._response_with_peer(('10.0.0.8', 443))
        with mock.patch('nav.views_nav_base._guard_public_url'), \
                mock.patch('nav.views_nav_check.requests.get', return_value=resp):
            entry = _nav_check_link('https://ok.example/', '')
        self.assertTrue(entry.get('blocked'))
        self.assertFalse(entry['ok'])
