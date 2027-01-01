# nav/tests_nav_search_upgrade.py
"""第三批回归:搜索相关性排序 / 全拼与模糊容错 / 命令面板扩展 / 安全响应头。"""
from pathlib import Path

from django.test import TestCase
from django.urls import reverse

from .models import NavSite

STATIC = Path(__file__).resolve().parent / 'static'


def _js(name):
    return (STATIC / 'js' / name).read_text(encoding='utf-8')


class PinyinFullTests(TestCase):
    def test_full_pinyin_table_and_names(self):
        from .pinyin import name_pinyin
        table_path = Path(__file__).resolve().parent / 'pinyin_full.txt'
        tokens = table_path.read_text(encoding='utf-8').strip().split(' ')
        self.assertEqual(len(tokens), 0x9FFF - 0x4E00 + 1)
        self.assertEqual(name_pinyin('知乎'), 'zhihu')
        self.assertEqual(name_pinyin('微信'), 'weixin')
        self.assertEqual(name_pinyin('豆包'), 'doubao')
        self.assertEqual(name_pinyin('寻花集'), 'xunhuaji')
        self.assertEqual(name_pinyin('GitHub 站点'), 'githubzhandian')
        self.assertEqual(name_pinyin(''), '')

    def test_site_card_renders_full_pinyin_and_escaped_tags(self):
        NavSite.objects.create(
            name='知乎', url='https://www.zhihu.com', category='问答',
            tags=['a"b', 'c\\d', '设计 素材'],
        )
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        self.assertIn('data-pinyin="zhihu"', html)
        self.assertIn('data-initial="zh"', html)
        # 标签里的引号/反斜杠经 json_attr 序列化成合法 JSON 数组,不能截断 data-tags 属性
        self.assertIn('data-tags=\'["a\\"b","c\\\\d","设计 素材"]\'', html)
        self.assertNotIn('"a"b"', html)

    def test_guest_row_fills_pinyin_fields(self):
        from .nav_access import _guest_site_row
        row = _guest_site_row({'name': '知乎', 'url': 'https://www.zhihu.com', 'tags': []}, 1)
        self.assertEqual(row['pinyin_initial'], 'zh')
        self.assertEqual(row['pinyin_full'], 'zhihu')

    def test_site_card_i18n_subpages_title_uses_halfwidth_parens(self):
        tpl = (Path(__file__).resolve().parent / 'templates' / 'nav' / 'components'
               / '_nav_site_card.html').read_text(encoding='utf-8')
        self.assertIn('mirrors (does not open the main site)', tpl)
        self.assertNotIn('mirrors（does not open the main site）', tpl)


class SearchUpgradeStaticTests(TestCase):
    def test_scoring_engine_exported_and_two_letter_pinyin(self):
        stars = _js('stars-filter.js')
        for token in ('PINYIN_MIN_LEN = 2', 'function navFuzzyHit', 'function navScoreItem',
                      'function navScoreItemWord', 'window.navScoreItem = navScoreItem',
                      'window.navFuzzyHit = navFuzzyHit', "getAttribute('data-pinyin')",
                      'pinyin: String(this.getAttribute', 'host: host',
                      "navFuzzyHit(q, hay)", 'it.pinyin.indexOf(q)'):
            self.assertIn(token, stars)

    def test_search_panel_uses_weighted_scoring_not_early_stop(self):
        js = _js('nav-search.js')
        self.assertIn('window.navScoreItem', js)
        self.assertIn('scored.slice(0, MAX_ROWS)', js)
        self.assertNotIn('out.length < MAX_ROWS', js)
        self.assertIn("getAttribute('data-pinyin')", js)
        for token in ('name === w', 'name.indexOf(w) === 0', 'host.indexOf(w)', 'tags.indexOf(w)'):
            self.assertIn(token, _js('stars-filter.js'))

    def test_command_palette_expanded_and_uses_scoring(self):
        js = _js('nav-cmd.js')
        for token in ("id: 'add-site'", "id: 'link-test'", "id: 'ai-find'",
                      "id: 'ai-classify'", "id: 'basket'", "id: 'theme-next'",
                      "id: 'mode-next'", "id: 'layout-next'", "id: 'random-roam'",
                      'function nextTheme', 'function nextColorMode',
                      'function nextLayout', 'function randomRoam',
                      'window.navScoreItem', 'scored.slice(0, MAX_SITES)'):
            self.assertIn(token, js)


class SecurityHeadersTests(TestCase):
    def test_baseline_security_headers_on_page_and_api(self):
        resp = self.client.get(reverse('nav_sites'))
        self.assertEqual(resp['X-Content-Type-Options'], 'nosniff')
        self.assertEqual(resp['Referrer-Policy'], 'strict-origin-when-cross-origin')
        self.assertEqual(resp['Permissions-Policy'], 'camera=(), microphone=(), geolocation=()')
        api = self.client.get('/api/nav/ai/embed/')
        self.assertEqual(api['X-Content-Type-Options'], 'nosniff')

    def test_middleware_wired_before_response(self):
        from config import settings
        self.assertIn('config.middleware.SecurityHeadersMiddleware', settings.MIDDLEWARE)
