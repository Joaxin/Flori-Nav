# nav/tests_nav_audit_1223.py
"""2026-12-23 外部审查复核后的回归测试。

覆盖:备份脱敏接口档案、访客工具 sandbox、缺键不覆盖、快照同步/空快照/失败报错、
登录限速与 XFF 信任、DNS 失败拒绝、导出墓碑与空子分类、前端 GBK/大小写归一化/
XSS 转义/iOS 缩放与 visualViewport、Vercel 构建迁移。
"""

import json
import os
import tempfile
from pathlib import Path
from unittest import mock

from django.test import SimpleTestCase, override_settings
from django.urls import reverse

from .models import NavCategory, NavSite, NavSubcategory, NavTombstone
from .tests_nav_common import TestCase, function_body, nav_text
from .views import _seed_nav_sites


class BackupScrubTests(SimpleTestCase):
    def test_endpoints_key_scrubbed_and_restored_by_base(self):
        js = nav_text('static/js/nav-backup.js')
        self.assertIn("AI_EP_KEY = 'navGuestAiEndpointsV1'", js)
        self.assertIn('entries[AI_EP_KEY] = scrubAiCfgEntry(entries[AI_EP_KEY])', js)
        self.assertIn('keepLocalAiEndpointKeys', js)
        self.assertIn('keyByBase[String(ep.baseUrl).trim()] = ep.apiKey', js)
        self.assertIn('if (k === AI_EP_KEY)', js)

    def test_guest_tool_opened_in_sandbox_frame(self):
        js = nav_text('static/js/nav-guest-local.js')
        body = function_body(js, 'openTool')
        self.assertTrue(body)
        self.assertIn('sandbox="allow-scripts allow-forms allow-modals allow-popups allow-downloads"', body)
        self.assertNotIn('allow-same-origin', body)
        self.assertIn('srcdoc', body)
        self.assertIn('w.opener = null', body)
        self.assertNotIn('createObjectURL', body)


class StoreAndFrontendHardeningTests(SimpleTestCase):
    def test_nav_store_returns_false_when_ls_write_fails(self):
        js = nav_text('static/js/nav-store.js')
        self.assertIn('return lsSet(key, value);', js)
        self.assertIn('JSON.parse(v)', js)
        self.assertIn('return true;', js)

    def test_guest_store_and_load_guard(self):
        js = nav_text('static/js/nav-guest-local.js')
        self.assertIn('function done(ok)', js)
        self.assertIn('Array.isArray(parts[0])', js)
        self.assertIn('Array.isArray(parts[1])', js)

    def test_import_preview_escapes_name_and_handles_gbk_and_case(self):
        js = nav_text('static/js/import-export.js')
        self.assertNotIn('title="\' + (r.name', js)
        self.assertIn(".attr('title', r.name || '')", js)
        self.assertIn("new TextDecoder('gbk')", js)
        self.assertIn('readAsArrayBuffer', js)
        self.assertNotIn("String(u || '').trim().toLowerCase()", js)
        self.assertIn('m[1].toLowerCase()', js)

    def test_ios_zoom_and_visual_viewport(self):
        css = nav_text('static/css/nav-sites.css')
        self.assertIn('font-size: 16px !important;', css)
        self.assertIn('html.nav-kb-open', css)
        self.assertIn('var(--nav-vvh', css)
        vp = nav_text('static/js/nav-viewport.js')
        self.assertIn('visualViewport', vp)
        self.assertIn('--nav-vvh', vp)
        self.assertIn('nav-kb-open', vp)
        html = nav_text('templates/nav/nav_sites.html')
        self.assertIn('js/nav-viewport.js', html)

    def test_vercel_build_runs_migrate_and_requires_db_url(self):
        sh = nav_text('../scripts/vercel_build.sh')
        self.assertIn('DATABASE_URL', sh)
        self.assertIn('manage.py migrate --noinput', sh)
        self.assertIn('exit 1', sh)


class ImportKeepsLocalFieldsTests(TestCase):
    def test_reimport_without_fields_keeps_favicon_children_alternates_order(self):
        from django.core.files.uploadedfile import SimpleUploadedFile
        site = NavSite.objects.create(
            name='旧名', url='https://keep.example', category='旧类', subcat='旧子',
            description='真简介', site_title='页面标题', favicon='https://keep.example/f.ico',
            children=[{'name': '子页', 'url': 'https://keep.example/sub'}],
            alternates=[{'name': '备用', 'url': 'https://alt.keep.example'}],
            order=7, is_builtin=False)
        payload = {'format': 'pinsflora-nav', 'version': 10, 'sites': [
            {'name': '新名', 'url': 'https://keep.example', 'category': '新类',
             'subcat': '', 'description': ''},
        ]}
        upload = SimpleUploadedFile('bookmarks.json',
                                    json.dumps(payload, ensure_ascii=False).encode('utf-8'),
                                    content_type='application/json')
        resp = self.client.post(reverse('nav_import'), {'nav_file': upload})
        self.assertEqual(200, resp.status_code, resp.content)
        site.refresh_from_db()
        self.assertEqual('新名', site.name)
        self.assertEqual('https://keep.example/f.ico', site.favicon)
        self.assertEqual('页面标题', site.site_title)
        self.assertEqual('真简介', site.description)
        self.assertEqual([{'name': '子页', 'url': 'https://keep.example/sub'}], site.children)
        self.assertEqual([{'name': '备用', 'url': 'https://alt.keep.example'}], site.alternates)
        self.assertEqual(7, site.order)


class SnapshotHardeningTests(TestCase):
    def test_empty_snapshot_overwrites_old_public_payload(self):
        from .signals import write_public_snapshot
        with tempfile.TemporaryDirectory() as td, override_settings(BASE_DIR=td):
            path = Path(td) / 'nav' / 'static' / 'guest' / 'nav-public.json'
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps({'sites': [{'url': 'https://old.example'}]}), encoding='utf-8')
            self.assertTrue(write_public_snapshot(force=False))
            data = json.loads(path.read_text(encoding='utf-8'))
            self.assertEqual([], data.get('sites') or [])

    def test_snapshot_failure_raises_and_middleware_returns_503(self):
        from .signals import SnapshotWriteError, refresh_public_snapshot_now
        from config.middleware import SnapshotErrorMiddleware
        # 数据库主快照与本地镜像同时失败才抛错（只有本地文件只读不再把写接口变成 503）
        with mock.patch('nav.signals._write_snapshot_db', side_effect=RuntimeError('db down')), \
                mock.patch('nav.signals.write_public_snapshot', return_value=False):
            with self.assertRaises(SnapshotWriteError):
                refresh_public_snapshot_now()
        mw = SnapshotErrorMiddleware(lambda req: None)
        resp = mw.process_exception(mock.Mock(), SnapshotWriteError('写不进去'))
        self.assertEqual(503, resp.status_code)
        self.assertEqual('error', json.loads(resp.content)['status'])
        self.assertIn('游客公开快照', json.loads(resp.content)['message'])

    def test_snapshot_db_written_even_when_local_file_readonly(self):
        # Vercel 只读目录：本地镜像写失败不代表刷新失败，数据库快照仍应成功
        from .models import NavPublicConfig
        from .signals import refresh_public_snapshot_now
        with mock.patch('nav.signals.write_public_snapshot', return_value=False):
            refresh_public_snapshot_now()
        row = NavPublicConfig.current()
        self.assertTrue(row.snapshot_json)
        self.assertIsNotNone(row.snapshot_at)

    def test_snapshot_scheduled_on_commit_not_timer(self):
        from . import signals
        src = nav_text('signals.py')
        self.assertNotIn('threading.Timer', src)
        with mock.patch('nav.signals._is_testing', return_value=False), \
                mock.patch('nav.signals.transaction.on_commit') as on_commit:
            signals.schedule_snapshot_refresh()
        on_commit.assert_called_once_with(signals._run_snapshot_refresh_once)

    def test_schedule_snapshot_refresh_dedupes_in_same_transaction(self):
        from . import signals
        with mock.patch('nav.signals._is_testing', return_value=False):
            with self.captureOnCommitCallbacks(execute=False) as callbacks:
                signals.schedule_snapshot_refresh()
                signals.schedule_snapshot_refresh()
        self.assertEqual(1, len(callbacks))

    def test_batch_update_schedules_snapshot_refresh(self):
        # P1：bulk_update / .update() 不触发 post_save，接口需要自己补调度
        from . import signals
        site = NavSite.objects.create(name='批量站', url='https://batch.example/',
                                      category='工具', tags=[])
        url = reverse('api_nav_batch')
        payload = {'action': 'tags', 'ids': [site.id], 'tags': ['批量']}
        with mock.patch('nav.signals.schedule_snapshot_refresh') as sched:
            resp = self.client.post(url, data=json.dumps(payload), content_type='application/json')
        self.assertEqual(200, resp.status_code)
        sched.assert_called_once()


class LoginRateLimitAndProxyTests(TestCase):
    def tearDown(self):
        from config.middleware import reset_login_rate_limit
        reset_login_rate_limit()
        super().tearDown()

    def test_login_rate_limited_and_xff_not_trusted_without_proxy(self):
        from config.middleware import reset_login_rate_limit
        reset_login_rate_limit()
        with mock.patch.dict(os.environ, {'NAV_WRITE_TOKEN': 'owner-secret'}, clear=False), \
                mock.patch('config.middleware._trust_proxy_headers', return_value=False):
            for i in range(10):
                resp = self.client.post(reverse('nav_login'),
                                        data=json.dumps({'token': 'wrong'}),
                                        content_type='application/json',
                                        REMOTE_ADDR='10.0.0.8',
                                        HTTP_X_FORWARDED_FOR='1.2.3.%d' % i)
                self.assertEqual(403, resp.status_code)
            resp = self.client.post(reverse('nav_login'),
                                    data=json.dumps({'token': 'wrong'}),
                                    content_type='application/json',
                                    REMOTE_ADDR='10.0.0.8',
                                    HTTP_X_FORWARDED_FOR='9.9.9.9')
            self.assertEqual(429, resp.status_code)

    def test_client_ip_only_trusts_xff_behind_proxy(self):
        from config.middleware import _client_ip
        req = mock.Mock(headers={'X-Forwarded-For': '1.2.3.4, 5.6.7.8'},
                        META={'REMOTE_ADDR': '10.0.0.1'})
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop('NAV_TRUST_PROXY', None)
            os.environ.pop('VERCEL', None)
            self.assertEqual('10.0.0.1', _client_ip(req))
        with mock.patch.dict(os.environ, {'VERCEL': '1'}, clear=False):
            # 取最右一跳(最近反代写入,客户端伪造不了),不再取可伪造的最左端
            self.assertEqual('5.6.7.8', _client_ip(req))
        req_platform = mock.Mock(headers={'X-Forwarded-For': '1.2.3.4, 5.6.7.8',
                                          'X-Vercel-Forwarded-For': '9.8.7.6'},
                                 META={'REMOTE_ADDR': '10.0.0.1'})
        with mock.patch.dict(os.environ, {'VERCEL': '1'}, clear=False):
            self.assertEqual('9.8.7.6', _client_ip(req_platform))


class ExportTombstoneAndSubcategoryTests(TestCase):
    def test_deleted_builtin_tombstone_roundtrip_and_reset(self):
        from django.core.files.uploadedfile import SimpleUploadedFile
        _seed_nav_sites()
        builtin = NavSite.objects.filter(is_builtin=True).first()
        url = builtin.url
        resp = self.client.post(reverse('nav_delete'),
                                data=json.dumps({'id': builtin.id}),
                                content_type='application/json')
        self.assertEqual(200, resp.status_code)
        self.assertTrue(NavTombstone.objects.filter(url=url).exists())
        _seed_nav_sites()
        self.assertFalse(NavSite.objects.filter(url=url).exists())
        payload = json.loads(self.client.get(reverse('nav_export')).content)
        self.assertIn(url, payload['deleted_builtins'])
        # 模拟换机:清空站点与墓碑后导入导出包,墓碑继续生效
        NavSite.objects.all().delete()
        NavTombstone.objects.all().delete()
        upload = SimpleUploadedFile('nav.json',
                                    json.dumps(payload, ensure_ascii=False).encode('utf-8'),
                                    content_type='application/json')
        resp = self.client.post(reverse('nav_import'), {'nav_file': upload})
        self.assertEqual(200, resp.status_code, resp.content)
        self.assertTrue(NavTombstone.objects.filter(url=url).exists())
        self.assertFalse(NavSite.objects.filter(url=url).exists())
        _seed_nav_sites()
        self.assertFalse(NavSite.objects.filter(url=url).exists())
        # 恢复内置清墓碑并重新播种
        resp = self.client.post(reverse('nav_reset'))
        self.assertEqual(200, resp.status_code)
        self.assertFalse(NavTombstone.objects.exists())
        self.assertTrue(NavSite.objects.filter(url=url, is_builtin=True).exists())

    def test_empty_subcategory_roundtrip(self):
        from django.core.files.uploadedfile import SimpleUploadedFile
        NavCategory.objects.get_or_create(name='空大类')
        NavSubcategory.objects.create(category='空大类', level=2, parent='', name='空二级')
        payload = json.loads(self.client.get(reverse('nav_export')).content)
        self.assertIn({'category': '空大类', 'parent': '', 'name': '空二级', 'level': 2},
                      payload['subcategories'])
        NavSubcategory.objects.all().delete()
        upload = SimpleUploadedFile('nav.json',
                                    json.dumps(payload, ensure_ascii=False).encode('utf-8'),
                                    content_type='application/json')
        resp = self.client.post(reverse('nav_import'), {'nav_file': upload})
        self.assertEqual(200, resp.status_code, resp.content)
        self.assertTrue(NavSubcategory.objects.filter(
            category='空大类', level=2, parent='', name='空二级').exists())
