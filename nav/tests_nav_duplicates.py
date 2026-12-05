# nav/tests_nav_duplicates.py
"""重复站点扫描(2026-12-05)。

边界写死在测试里:
- 只认归一化后完全相同的网址(协议/www./尾斜杠/跟踪参数 视为同一);
- 查询串保留 —— ?id=1 与 ?id=2 是两个页面,不能算重复;
- 「合并」只休眠,不删数据;跨归一化键的 id 即使传进来也不许归档。
"""
from .tests_nav_common import (
    NavSite,
    TestCase,
    _json,
    json,
    reverse,
)
from .views_nav_sites import _nav_dup_key


class NavDupKeyTests(TestCase):
    def test_same_page_different_spelling(self):
        a = _nav_dup_key('https://example.com/a')
        for variant in ('http://example.com/a/', 'https://www.example.com/a/',
                        'https://EXAMPLE.com/a#top', 'https://example.com/a?utm_source=x'):
            self.assertEqual(a, _nav_dup_key(variant), variant)

    def test_query_string_kept(self):
        self.assertNotEqual(_nav_dup_key('https://example.com/p?id=1'),
                            _nav_dup_key('https://example.com/p?id=2'))
        # 但排序不同只是同一条
        self.assertEqual(_nav_dup_key('https://example.com/p?a=1&b=2'),
                         _nav_dup_key('https://example.com/p?b=2&a=1'))

    def test_non_http_ignored(self):
        self.assertEqual('', _nav_dup_key('javascript:alert(1)'))
        self.assertEqual('', _nav_dup_key(''))
        self.assertEqual('', _nav_dup_key('/relative/path'))

    def test_port_only_when_meaningful(self):
        self.assertEqual(_nav_dup_key('https://example.com/x'),
                         _nav_dup_key('https://example.com:443/x'))
        self.assertNotEqual(_nav_dup_key('https://example.com/x'),
                            _nav_dup_key('https://example.com:8443/x'))


class NavDuplicatesApiTests(TestCase):
    def setUp(self):
        NavSite.objects.all().delete()
        self.a = NavSite.objects.create(name='示例 A', url='https://example.com/a',
                                       category='工具', subcat='常用', click_count=7)
        self.b = NavSite.objects.create(name='示例 A(旧)', url='http://www.example.com/a/',
                                        category='工具', subcat='', click_count=1)
        self.c = NavSite.objects.create(name='另一页', url='https://example.com/a?id=2',
                                        category='工具', click_count=3)
        self.solo = NavSite.objects.create(name='独立站', url='https://solo.example',
                                           category='工具')

    def test_scan_groups_and_orders_by_clicks(self):
        r = self.client.get(reverse('api_nav_duplicates'))
        self.assertEqual(200, r.status_code)
        d = r.json()
        self.assertEqual('ok', d['status'])
        self.assertEqual(1, len(d['groups']))          # a 与 b 一组,c 的查询串不同,不进组
        g = d['groups'][0]
        self.assertEqual(['https://example.com/a', 'http://www.example.com/a/'],
                         [s['url'] for s in g['sites']])   # 点得多的排前面
        self.assertEqual(7, g['sites'][0]['clicks'])

    def test_merge_archives_only_same_key(self):
        r = self.client.post(reverse('api_nav_duplicates'),
                             data=json.dumps({'keep': self.a.id,
                                              'drop': [self.b.id, self.c.id, self.solo.id]}),
                             content_type='application/json')
        self.assertEqual(200, r.status_code)
        d = r.json()
        self.assertEqual('ok', d['status'])
        self.assertEqual([self.b.id], d['archived'])   # c 查询串不同、solo 不同域名 → 不动
        self.b.refresh_from_db()
        self.a.refresh_from_db()
        self.c.refresh_from_db()
        self.solo.refresh_from_db()
        self.assertIsNotNone(self.b.archived_at)
        self.assertIsNone(self.a.archived_at)
        self.assertIsNone(self.c.archived_at)
        self.assertIsNone(self.solo.archived_at)

    def test_merge_keeps_data_intact(self):
        self.client.post(reverse('api_nav_duplicates'),
                         data=json.dumps({'keep': self.a.id, 'drop': [self.b.id]}),
                         content_type='application/json')
        self.b.refresh_from_db()
        self.assertEqual('示例 A(旧)', self.b.name)
        self.assertEqual('http://www.example.com/a/', self.b.url)
        self.assertEqual('工具', self.b.category)
        self.assertEqual(1, self.b.click_count)

    def test_merge_rejects_bad_payload(self):
        for payload in ({}, {'keep': self.a.id}, {'keep': self.a.id, 'drop': []}):
            r = self.client.post(reverse('api_nav_duplicates'), data=json.dumps(payload),
                                 content_type='application/json')
            self.assertEqual(400, r.status_code, payload)

    def test_scan_skips_archived(self):
        self.b.archived_at = __import__('django.utils.timezone', fromlist=['now']).now()
        self.b.save(update_fields=['archived_at'])
        d = self.client.get(reverse('api_nav_duplicates')).json()
        self.assertEqual([], d['groups'])              # 已经休眠的不再参与重复

    def test_drawer_has_dup_block_and_url(self):
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        self.assertIn('id="navDupWrap"', html)
        self.assertIn('"duplicates"', html)
        self.assertIn(reverse('api_nav_duplicates'), html)

    def test_health_js_wires_dup_keep(self):
        from .tests_nav_common import static_text
        js = static_text('js/health.js')
        for frag in ('navDupWrap', 'nav-dup-keep', "HEALTH_URLS.duplicates", 'data-drop',
                     "'X-CSRFToken': csrf()"):
            self.assertIn(frag, js, frag)
