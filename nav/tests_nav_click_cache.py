# nav/tests_nav_click_cache.py
"""整页缓存指纹口径 + 点击统计注入 + 点击埋点前移(2026-12-31)。

- 指纹不读 click_count / usage_score / last_click_at:点击后重复请求仍命中;
  渲染相关字段(站名/网址/分类/简介/备注/子页/备用/标签/排序/归档/体检结果等)
  改动必须立即换 key。
- 命中路径只跑指纹查询,context 在 miss 才构建;每个响应(命中/未命中)再注入
  最新点击统计(#navClickStats)。
- 点击委托宿主:首屏 stars-filter.js;find-ai.js 只保留 AI 功能与旧全局名转发。
"""

from django.http import HttpResponse
from django.test import RequestFactory, SimpleTestCase, TestCase, override_settings
from django.utils import timezone
from unittest.mock import patch

from . import page_cache
from .models import NavAiConfig, NavCategory, NavPublicConfig, NavSite
from .tests_nav_common import nav_text
from .views_nav_sites import _owner_click_stats, _owner_page_fingerprint


def _fingerprint_key():
    return page_cache.page_cache_key((_owner_page_fingerprint(),))


class OwnerFingerprintTests(TestCase):
    def test_click_mutable_fields_do_not_change_key(self):
        site = NavSite.objects.create(name='指纹站', url='https://fp.example', category='F',
                                      click_count=3, usage_score=4.25,
                                      last_click_at=timezone.now())
        k1 = _fingerprint_key()
        site.click_count = 9
        site.usage_score = 8.75
        site.last_click_at = timezone.now()
        site.save(update_fields=['click_count', 'usage_score', 'last_click_at'])
        k2 = _fingerprint_key()
        self.assertEqual(k1, k2)

    def test_render_field_changes_change_key(self):
        site = NavSite.objects.create(name='渲染站', url='https://rf.example', category='F',
                                      description='简介', note='备注', tags=['t1'])
        cases = [
            ('name', '改名'),
            ('url', 'https://rf2.example'),
            ('description', '新简介'),
            ('note', '新备注'),
            ('tags', ['t2']),
            ('order', 7),
        ]
        for field, value in cases:
            k1 = _fingerprint_key()
            setattr(site, field, value)
            site.save(update_fields=[field])
            self.assertNotEqual(k1, _fingerprint_key(), field)
            site.refresh_from_db()
        # 子网页 / 备用网址
        k1 = _fingerprint_key()
        site.children = [{'name': '子页', 'url': 'https://rf.example/child'}]
        site.alternates = [{'name': '镜像', 'url': 'https://mirror.rf.example'}]
        site.save(update_fields=['children', 'alternates'])
        self.assertNotEqual(k1, _fingerprint_key())
        # 归档状态
        k1 = _fingerprint_key()
        site.archived_at = timezone.now()
        site.save(update_fields=['archived_at'])
        self.assertNotEqual(k1, _fingerprint_key())

    def test_category_public_config_and_ai_config_change_key(self):
        NavSite.objects.create(name='分类站', url='https://cat.example', category='F')
        cat = NavCategory.objects.create(name='F', order=0, hidden=False)
        k1 = _fingerprint_key()
        cat.hidden = True
        cat.save(update_fields=['hidden'])
        self.assertNotEqual(k1, _fingerprint_key())

        pub = NavPublicConfig.current()
        k1 = _fingerprint_key()
        pub.gate_enabled = True
        pub.quiz_question = '问题'
        pub.quiz_answers = '答案'
        pub.save()
        self.assertNotEqual(k1, _fingerprint_key())

        ai = NavAiConfig.get_solo()
        k1 = _fingerprint_key()
        ai.base_url = 'https://ai.example/v1'
        ai.model = 'probe-model'
        ai.save()
        self.assertNotEqual(k1, _fingerprint_key())


class PageCacheHitPathTests(TestCase):
    def setUp(self):
        page_cache.clear_page_cache()
        self.addCleanup(page_cache.clear_page_cache)

    def test_hit_does_not_rebuild_context(self):
        factory_calls = []

        def factory():
            factory_calls.append(1)
            return {'groups': []}

        req = RequestFactory().get('/nav/')
        with override_settings(NAV_PAGE_CACHE=True), \
                patch.object(page_cache, 'render',
                             return_value=HttpResponse('<html></html>')) as m:
            r1 = page_cache.render_nav_page(req, 'nav/nav_sites.html',
                                            fingerprint='fp', context_factory=factory)
            r2 = page_cache.render_nav_page(req, 'nav/nav_sites.html',
                                            fingerprint='fp', context_factory=factory)
        self.assertEqual(1, len(factory_calls))
        self.assertEqual(1, m.call_count)
        self.assertEqual(r1.content, r2.content)

    def test_response_injects_latest_click_stats(self):
        site = NavSite.objects.create(name='统计站', url='https://st.example', category='F',
                                      click_count=2, usage_score=1.5,
                                      last_click_at=timezone.now())
        req = RequestFactory().get('/nav/')
        with override_settings(NAV_PAGE_CACHE=True), \
                patch.object(page_cache, 'render',
                             return_value=HttpResponse('<html><body></body></html>')):
            r1 = page_cache.render_nav_page(
                req, 'nav/nav_sites.html', fingerprint='fp',
                context_factory=lambda: {'groups': []},
                stats_provider=_owner_click_stats)
            body1 = r1.content.decode('utf-8')
            self.assertIn('id="navClickStats"', body1)
            self.assertIn('"c": 2', body1)
            self.assertIn('"u": 1.5', body1)

            site.click_count = 5
            site.usage_score = 6.0
            site.save(update_fields=['click_count', 'usage_score'])
            r2 = page_cache.render_nav_page(
                req, 'nav/nav_sites.html', fingerprint='fp',
                context_factory=lambda: {'groups': []},
                stats_provider=_owner_click_stats)
            body2 = r2.content.decode('utf-8')
            self.assertIn('"c": 5', body2)
            self.assertIn('"u": 6.0', body2)
            # 缓存底座 HTML 不写死统计:每次响应重新注入,底座里不该有 navClickStats
            cached = next(iter(page_cache._CACHE.values())).decode('utf-8')
            self.assertNotIn('navClickStats', cached)

    def test_guest_path_without_provider_leaves_html_untouched(self):
        req = RequestFactory().get('/nav/guest/')
        with override_settings(NAV_PAGE_CACHE=True), \
                patch.object(page_cache, 'render',
                             return_value=HttpResponse('<html><body></body></html>')):
            r = page_cache.render_nav_page(req, 'nav/nav_sites.html',
                                           fingerprint=('guest', 'empty'),
                                           context_factory=lambda: {'groups': []})
        self.assertNotIn('navClickStats', r.content.decode('utf-8'))


class ClickTrackingHostTests(SimpleTestCase):
    def test_delegate_and_stats_writeback_in_stars_filter(self):
        sf = nav_text('static/js/stars-filter.js')
        self.assertIn("document.addEventListener('click'", sf)
        self.assertIn("closest('a.site-card')", sf)
        self.assertIn("closest('[data-site-item]')", sf)
        self.assertIn('navClickStats', sf)
        self.assertIn('data-clicks', sf)
        self.assertIn('data-usage', sf)
        self.assertIn('data-last-click', sf)
        self.assertIn('AI_URLS.click', sf)

    def test_find_ai_no_longer_binds_card_click(self):
        ai = nav_text('static/js/find-ai.js')
        self.assertNotIn("closest('a.site-card')", ai)
        self.assertNotIn('wrap.dataset.clicks', ai)
        self.assertNotIn('wrap.dataset.usage', ai)
        self.assertNotIn('wrap.dataset.lastClick', ai)
