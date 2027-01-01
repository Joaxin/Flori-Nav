# nav/tests_nav_batch4.py
"""第四批回归：长 URL 扩容、PWA share_target、目录体检/周报前端入口。"""
import json
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from django.test import TestCase
from django.urls import reverse

from .models import NavSite

NAV_DIR = Path(__file__).resolve().parent


class UrlLimitTests(TestCase):
    def test_normalize_keeps_long_urls_up_to_2048(self):
        from .views_nav_base import NAV_URL_MAX, _normalize_nav_url
        self.assertEqual(NAV_URL_MAX, 2048)
        long_url = 'https://example.com/' + 'a' * 700
        self.assertEqual(long_url, _normalize_nav_url(long_url))
        self.assertEqual(NAV_URL_MAX, len(_normalize_nav_url('https://example.com/' + 'a' * 3000)))
        self.assertEqual('', _normalize_nav_url('ftp://x'))

    def test_add_api_accepts_url_longer_than_300(self):
        long_url = 'https://example.com/search?q=' + 'x' * 700
        resp = self.client.post(reverse('nav_add'), data=json.dumps({
            'name': '长链接测试', 'url': long_url, 'category': '自定义',
        }), content_type='application/json')
        self.assertEqual(resp.status_code, 200, resp.content[:200])
        self.assertEqual(long_url, NavSite.objects.get(name='长链接测试').url)


class ShareTargetTests(TestCase):
    def test_manifest_advertises_share_target(self):
        payload = json.loads(self.client.get(reverse('nav_manifest')).content)
        st = payload.get('share_target') or {}
        self.assertEqual(reverse('nav_share'), st.get('action'))
        self.assertEqual('GET', st.get('method'))
        self.assertEqual({'title', 'text', 'url'}, set((st.get('params') or {}).values()))

    def test_share_redirects_to_add_prefill(self):
        resp = self.client.get(reverse('nav_share'), {
            'title': '示例文章', 'url': 'https://example.com/a?x=1&y=2',
        })
        self.assertEqual(resp.status_code, 302)
        parsed = urlparse(resp['Location'])
        q = parse_qs(parsed.query)
        self.assertEqual('/nav/', parsed.path)
        self.assertEqual(['1'], q['add'])
        self.assertEqual(['https://example.com/a?x=1&y=2'], q['url'])
        self.assertEqual(['示例文章'], q['name'])

    def test_share_extracts_url_from_text(self):
        resp = self.client.get(reverse('nav_share'), {
            'title': '推荐', 'text': '看看这个 https://example.com/b?z=9 很不错',
        })
        self.assertEqual(resp.status_code, 302)
        q = parse_qs(urlparse(resp['Location']).query)
        self.assertEqual(['https://example.com/b?z=9'], q['url'])
        self.assertIn('desc', q)

    def test_share_rejects_non_http_and_missing_url(self):
        r1 = self.client.get(reverse('nav_share'), {'url': 'javascript:alert(1)'})
        self.assertEqual(r1.status_code, 302)
        self.assertEqual(reverse('nav_sites'), r1['Location'])
        r2 = self.client.get(reverse('nav_share'), {'title': '无链接'})
        self.assertEqual(reverse('nav_sites'), r2['Location'])


class InsightsFrontendContractsTests(TestCase):
    def test_owner_page_has_modal_menu_urls_and_script(self):
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        for token in ('id="navInsightsModal"', 'data-on-click="navInsightsOpen"',
                      'id="navInsightsUrls"', 'js/nav-insights.js',
                      reverse('api_nav_directory_audit'),
                      reverse('api_nav_weekly_report'),
                      'niAuditPane', 'niWeeklyPane', 'data-ni-days="30"'):
            self.assertIn(token, html)

    def test_frontend_script_and_css_contract(self):
        js = (NAV_DIR / 'static' / 'js' / 'nav-insights.js').read_text(encoding='utf-8')
        for token in ('navInsightsOpen', 'navInsightsRefresh', 'renderAudit', 'renderWeekly',
                      'fetchJson', 'data-ni-refresh', 'data-ni-tab', 'ni_sev'.replace('_', '-')):
            self.assertIn(token, js)
        css = (NAV_DIR / 'static' / 'css' / 'nav-sites.css').read_text(encoding='utf-8')
        for token in ('#navInsightsModal .ni-tabs', '.ni-issue.ni-sev-high', '.ni-stat', '.ni-cat-bar'):
            self.assertIn(token, css)
        cmd = (NAV_DIR / 'static' / 'js' / 'nav-cmd.js').read_text(encoding='utf-8')
        self.assertIn("id: 'insights'", cmd)
        self.assertIn('window.navInsightsOpen', cmd)

    def test_quill_vendor_removed(self):
        self.assertFalse((NAV_DIR.parent / 'static' / 'vendor' / 'quill').exists())
