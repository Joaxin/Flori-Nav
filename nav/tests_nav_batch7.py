# nav/tests_nav_batch7.py
"""第七批回归：批量导入自动清洗（标题去噪 / 补≤20字简介 / 三级分类对齐 / 同源主+子页合并）。"""
import json
from pathlib import Path
from unittest import mock

from django.test import SimpleTestCase, TestCase
from django.urls import reverse

from . import import_clean
from .models import NavCategory, NavSite, NavSubcategory

NAV_DIR = Path(__file__).resolve().parent


class ImportCleanPureTests(SimpleTestCase):
    def test_clean_title_strips_known_noise_only(self):
        self.assertEqual('知乎', import_clean.clean_title('知乎 - 百度搜索'))
        self.assertEqual('GitHub', import_clean.clean_title('GitHub - 官网'))
        self.assertEqual('GitHub', import_clean.clean_title('GitHub官网'))
        self.assertEqual('Google', import_clean.clean_title('  Google  |  '))
        self.assertEqual('维基百科', import_clean.clean_title('维基百科 - 首页'))
        self.assertEqual('登录', import_clean.clean_title('登录'))
        # 带语境的真标题不能误删
        self.assertEqual('Vue.js - 渐进式 JavaScript 框架',
                         import_clean.clean_title('Vue.js - 渐进式 JavaScript 框架'))

    def test_fallback_description_is_at_most_20_chars(self):
        d = import_clean.fallback_description('Flaticon', '设计', '素材')
        self.assertEqual('设计·素材｜Flaticon', d)
        self.assertLessEqual(len(d), 20)
        long_name = '一个非常非常非常非常非常长的站点名称'
        d2 = import_clean.fallback_description(long_name, '工具', '效率')
        self.assertLessEqual(len(d2), 20)
        self.assertTrue(d2.endswith('…'))
        d3 = import_clean.fallback_description(long_name)
        self.assertLessEqual(len(d3), 20)
        self.assertEqual('', import_clean.fallback_description(''))
        self.assertNotIn('书签分类:', d2)

    def test_host_key_handles_multi_part_suffix(self):
        self.assertEqual('example.com', import_clean.host_key('https://www.example.com/a'))
        self.assertEqual('bbc.co.uk', import_clean.host_key('https://news.bbc.co.uk/x'))
        self.assertEqual('gov.cn', import_clean.host_key('https://www.gov.cn/'))
        self.assertEqual('', import_clean.host_key('not a url'))

    def test_merge_same_origin_prefers_homepage_and_merges_children(self):
        items = [
            {'name': '文档', 'url': 'https://docs.example.com/guide/intro'},
            {'name': '首页', 'url': 'https://www.example.com/'},
            {'name': '价格', 'url': 'https://example.com/pricing'},
            {'name': '价格2', 'url': 'https://example.com/pricing'},
            {'name': '另一站', 'url': 'https://other.com/x'},
        ]
        out = import_clean.merge_same_origin(items)
        self.assertEqual(2, len(out))
        main = next(x for x in out if x['url'] == 'https://www.example.com/')
        self.assertEqual(['https://docs.example.com/guide/intro', 'https://example.com/pricing'],
                         [c['url'] for c in main['children']])
        self.assertEqual('另一站', next(x for x in out if x['url'] == 'https://other.com/x')['name'])
        # 不修改入参
        self.assertNotIn('children', items[1])

    def test_merge_same_origin_prefers_shorter_path_when_no_homepage(self):
        items = [
            {'name': '深层', 'url': 'https://a.example.com/docs/guide/install'},
            {'name': '浅层', 'url': 'https://a.example.com/docs'},
        ]
        out = import_clean.merge_same_origin(items)
        self.assertEqual(1, len(out))
        self.assertEqual('https://a.example.com/docs', out[0]['url'])
        self.assertEqual(['https://a.example.com/docs/guide/install'],
                         [c['url'] for c in out[0]['children']])


class ImportCleanDatabaseTests(TestCase):
    def setUp(self):
        NavCategory.objects.create(name='设计', order=0)
        NavCategory.objects.create(name='工具', order=1)
        NavSite.objects.create(name='素材站', url='https://a.example.com', category='设计', subcat='素材')
        NavSite.objects.create(name='视频站', url='https://b.example.com', category='设计',
                               subcat='视频 / 图生视频')
        NavSite.objects.create(name='效率站', url='https://c.example.com', category='工具', subcat='效率')
        NavSubcategory.objects.create(category='工具', level=2, parent='', name='空二级')
        NavSubcategory.objects.create(category='工具', level=3, parent='空二级', name='空三级')
        self.catalog = import_clean.build_catalog()

    def test_catalog_includes_categories_subcats_and_empty_nodes(self):
        self.assertIn('设计', self.catalog['categories'])
        self.assertIn('工具', self.catalog['categories'])
        self.assertEqual(['素材', '视频 / 图生视频'], self.catalog['subcats']['设计'])
        self.assertIn('空二级 / 空三级', self.catalog['subcats']['工具'])

    def test_align_category_variants(self):
        c = self.catalog
        self.assertEqual(('设计', '视频 / 图生视频', False, True),
                         import_clean.align_category('设计', '视频/图生视频', c))
        self.assertEqual(('设计', '视频 / 图生视频', False, True),
                         import_clean.align_category('设计', '图生视频', c))
        self.assertEqual(('设计', '素材', True, True),
                         import_clean.align_category('设计 / 素材', '', c))
        self.assertEqual(('设计', '素材', True, False),
                         import_clean.align_category('设计素材', '素材', c))
        self.assertEqual(('工具', '空二级 / 空三级', False, True),
                         import_clean.align_category('工具', '空三级', c))
        self.assertEqual(('新分类', '随便', False, False),
                         import_clean.align_category('新分类', '随便', c))

    def test_clean_import_item_keeps_real_description_and_fills_missing(self):
        item = {'name': ' GitHub官网 ', 'url': 'https://github.com', 'description': '',
                'category': '工具', 'subcat': '效率'}
        cleaned, flags = import_clean.clean_import_item(item, self.catalog)
        self.assertEqual('GitHub', cleaned['name'])
        self.assertEqual('工具·效率｜GitHub', cleaned['description'])
        self.assertTrue(flags['title'])
        self.assertTrue(flags['desc_filled'])
        self.assertTrue(cleaned['desc_auto'])
        self.assertFalse(flags['category'])
        # 旧占位简介被视为没有真简介，必须补新的短简介
        item2 = {'name': '设计灵感', 'url': 'https://dribbble.com', 'description': '书签分类:设计',
                 'category': '设计素材', 'subcat': '图生视频'}
        cleaned2, flags2 = import_clean.clean_import_item(item2, self.catalog)
        self.assertEqual('设计', cleaned2['category'])
        self.assertEqual('视频 / 图生视频', cleaned2['subcat'])
        self.assertTrue(cleaned2['description'])
        self.assertNotIn('书签分类:', cleaned2['description'])
        self.assertLessEqual(len(cleaned2['description']), 20)
        # 真实简介原样保留
        item3 = {'name': '真实简介站', 'url': 'https://x.example.com', 'description': '这是一段真实简介',
                 'category': '未知', 'subcat': '未知子'}
        cleaned3, flags3 = import_clean.clean_import_item(item3, self.catalog)
        self.assertEqual('这是一段真实简介', cleaned3['description'])
        self.assertFalse(flags3['desc_filled'])
        self.assertFalse(cleaned3['desc_auto'])
        self.assertEqual('未知', cleaned3['category'])

    def test_clean_import_items_stats_and_empty_name_fallback(self):
        raw = [
            {'name': ' GitHub网址 - 官网 ', 'url': 'https://github.com', 'description': '',
             'category': '工具', 'subcat': '效率'},
            {'name': '设计灵感', 'url': 'https://dribbble.com', 'description': '书签分类:设计',
             'category': '设计素材', 'subcat': '图生视频'},
            {'name': '真实简介站', 'url': 'https://x.example.com', 'description': '真实简介',
             'category': '新分类', 'subcat': '随便'},
            {'name': '', 'url': 'https://www.emptyname.example.com/path', 'description': '',
             'category': '', 'subcat': ''},
            'not-a-dict',
        ]
        out, stats = import_clean.clean_import_items(raw, self.catalog)
        self.assertEqual(4, len(out))
        self.assertEqual(4, stats['total'])
        self.assertGreaterEqual(stats['titles'], 2)   # 第1条去噪 + 第4条空名回退域名
        self.assertEqual(3, stats['descriptions'])    # 第1/2/4条补简介
        self.assertEqual(1, stats['categories'])
        self.assertEqual(1, stats['subcats'])
        self.assertEqual('emptyname.example.com', out[3]['name'])


class ImportCleanApiTests(TestCase):
    def setUp(self):
        self.url = reverse('api_nav_import_clean')
        NavCategory.objects.create(name='工具', order=0)
        NavSite.objects.create(name='效率站', url='https://c.example.com', category='工具', subcat='效率')

    def _post(self, payload):
        return self.client.post(self.url, data=json.dumps(payload), content_type='application/json')

    def test_empty_or_invalid_items_rejected(self):
        for payload in ({}, {'items': []}, {'items': 'x'}):
            resp = self._post(payload)
            self.assertEqual(400, resp.status_code, payload)
        resp = self.client.post(self.url, data='not-json', content_type='application/json')
        self.assertEqual(400, resp.status_code)

    def test_clean_success_does_not_write_database(self):
        before = NavSite.objects.count()
        raw = [{'name': 'GitHub - 官网', 'url': 'https://github.com', 'description': '',
                'category': '工具', 'subcat': '效率'},
               {'name': '我收藏的视频', 'url': 'https://v.example.com', 'description': '',
                'category': '设计', 'subcat': ''}]
        resp = self._post({'items': raw})
        self.assertEqual(200, resp.status_code, resp.content[:300])
        data = resp.json()
        self.assertEqual('ok', data['status'])
        self.assertEqual(2, len(data['items']))
        self.assertEqual('GitHub', data['items'][0]['name'])
        self.assertEqual('工具·效率｜GitHub', data['items'][0]['description'])
        self.assertLessEqual(len(data['items'][1]['description']), 20)
        self.assertEqual(1, data['stats']['titles'])
        self.assertEqual(2, data['stats']['descriptions'])
        self.assertEqual(0, data['truncated'])
        self.assertEqual(before, NavSite.objects.count())

    def test_overflow_is_reported_not_silent(self):
        raw = [{'name': '站%d' % i, 'url': 'https://s%d.example.com' % i,
                'description': '', 'category': '工具', 'subcat': ''} for i in range(3)]
        with mock.patch('nav.views_nav_export.NAV_IMPORT_CLEAN_MAX', 2):
            resp = self._post({'items': raw})
        self.assertEqual(200, resp.status_code)
        data = resp.json()
        self.assertEqual(2, len(data['items']))
        self.assertEqual(1, data['truncated'])

    def test_method_not_allowed(self):
        self.assertEqual(405, self.client.get(self.url).status_code)


class ImportCleanFrontendContractTests(TestCase):
    def test_ie_urls_exposes_clean_endpoint(self):
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        self.assertIn(reverse('api_nav_import_clean'), html)
        self.assertIn('"clean":', html)

    def test_import_js_calls_clean_and_prefers_root_main(self):
        js = (NAV_DIR / 'static' / 'js' / 'import-export.js').read_text(encoding='utf-8')
        for token in ('IE_URLS.clean', 'function bmCleanItems', 'bmCleanSeq', 'bmCleanStats',
                      'bmCleaning', 'function bmUrlScore', 'mainOf[', 'e.rec.children = kids',
                      '自动清洗:标题', '正在自动清洗', '_autoDesc', 'desc_auto'):
            self.assertIn(token, js)
        self.assertIn('description: it.description || \'\'', js)   # 旧契约保留
        self.assertIn('navBmNormalize', js)
        self.assertIn('bmHostKey', js)
        self.assertIn('status !== \'ok\'', js)
        self.assertIn('d.items.length !== subset.length', js)

    def test_merge_copy_and_i18n_updated(self):
        partial = (NAV_DIR / 'templates' / 'nav' / 'partials' / 'modal_bookmark.html').read_text(encoding='utf-8')
        # 合并说明已 key 化:模板挂 bm.merge_note,中文默认值在 KEYS 表里
        self.assertIn('bm.merge_note', partial)
        i18n = (NAV_DIR / 'static' / 'js' / 'nav-i18n.js').read_text(encoding='utf-8')
        self.assertIn('首页或最短路径', i18n)
        self.assertNotIn('分类以第一次出现的那条为准', i18n)
