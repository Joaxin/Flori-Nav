"""AI 域测试(合并自原 tests_nav_ai / ai_classify / ai_suggest)。

覆盖:AI 找站/生成/导入/配置/模型探测/元数据抓取/域名迁移检测、
AI 分类与标签建议、添加站点时的录入建议。
"""

import json
import time

from .ai import (AiNotConfigured, build_classify_prompts, build_site_prompts, parse_classify_result)
from unittest.mock import patch
from django.test import SimpleTestCase, TestCase
from django.urls import reverse
from .ai import _clean_assist_links, build_site_assist_prompts, parse_site_assist
from .models import NavAiConfig, NavCategory, NavSite

from .tests_nav_common import (
    NAV_DIR,
    nav_text,
    read_text,
    static_text,
    cached_owner_page_html,
    cached_guest_page_html,
    strip_js_comments,
    strip_css_comments,
    strip_html_comments,
    strip_django_comments,
    strip_comments,
    function_body,
    slice_between,
    css_rules,
    NavAiConfig,
    NavSite,
    SimpleUploadedFile,
    TestCase,
    _json,
    json,
    mock,
    reverse,
)


class NavFetchMetaTests(TestCase):
    """添加站点时抓取标题/favicon(离线,mock requests)。"""

    def setUp(self):
        from .views import _seed_nav_sites
        _seed_nav_sites()


    def _mock_response(self, html, url='https://example.com/'):
        from unittest import mock

        resp = mock.Mock()
        resp.content = html.encode('utf-8')
        resp.url = url
        # 出站请求统一走 _safe_get(逐跳校验重定向),它要读 status_code/headers
        resp.status_code = 200
        resp.headers = {'Content-Type': 'text/html; charset=utf-8'}
        resp.raise_for_status.return_value = None
        return resp

    def test_parse_site_meta(self):
        from .views import _parse_site_meta
        html = ('<html><head><title>  示例 &amp; 公司\n第二行 </title>'
                '<link rel="shortcut icon" href="/icons/site.png">')
        meta = _parse_site_meta('https://example.com/x', html.encode('utf-8'))
        self.assertEqual('示例 & 公司 第二行', meta['title'])
        self.assertEqual('https://example.com/icons/site.png', meta['favicon'])
        # href 在 rel 前面的写法 + 绝对地址 + data: URI 忽略
        html2 = '<html><head><link href="https://cdn.a.com/fav.ico" rel="icon">'
        self.assertEqual('https://cdn.a.com/fav.ico',
                         _parse_site_meta('https://example.com', html2.encode())['favicon'])
        html3 = '<html><head><link rel="icon" href="data:image/png;base64,AAA">'
        self.assertEqual('', _parse_site_meta('https://example.com', html3.encode())['favicon'])
        self.assertEqual({'title': '', 'favicon': '', 'description': ''},
                         _parse_site_meta('https://example.com', b'<html>no title'))

    def test_parse_site_meta_description(self):
        from .views import _parse_site_meta
        # meta name 在前、content 在后
        html = ('<html><head><meta name="description" content="  出口 &amp; 进口\n商 ">')
        self.assertEqual('出口 & 进口 商', _parse_site_meta('https://example.com', html.encode())['description'])
        # content 在前
        html2 = '<html><head><meta content="反向写法" name="description">'
        self.assertEqual('反向写法', _parse_site_meta('https://example.com', html2.encode())['description'])
        # og:description 兜底 + property 写法
        html3 = '<html><head><meta property="og:description" content="OG 简介">'
        self.assertEqual('OG 简介', _parse_site_meta('https://example.com', html3.encode())['description'])
        # description 优先于 og:description
        html4 = ('<html><head><meta name="description" content="正主">'
                 '<meta property="og:description" content="兜底">')
        self.assertEqual('正主', _parse_site_meta('https://example.com', html4.encode())['description'])
        # 超长截断 200
        html5 = f'<html><head><meta name="description" content="{"x" * 300}">'
        self.assertEqual(200, len(_parse_site_meta('https://example.com', html5.encode())['description']))

    def test_fetch_meta_api(self):
        from unittest import mock
        html = ('<html><head><title>Acme Ltd</title><link rel="icon" href="/fav.ico">'
                '<meta name="description" content="Acme widgets export"></head>')
        with mock.patch('nav.views.requests.get',
                        return_value=self._mock_response(html, url='https://acme.example/')) as get:
            response = self._post_json('nav_fetch_meta', {'url': 'acme.example'})
        data = json.loads(response.content)
        self.assertEqual(200, response.status_code)
        self.assertEqual('Acme Ltd', data['title'])
        self.assertEqual('https://acme.example/fav.ico', data['favicon'])
        self.assertEqual('Acme widgets export', data['description'])
        self.assertIn('User-Agent', get.call_args.kwargs['headers'])
        self.assertEqual(400, self._post_json('nav_fetch_meta', {'url': ''}).status_code)
        with mock.patch('nav.views.requests.get', side_effect=ConnectionError()):
            self.assertEqual(502, self._post_json('nav_fetch_meta', {'url': 'down.example'}).status_code)

    def test_fetch_meta_flags_moved_urls(self):
        # 添加表单的自动识别同带"迁移新地址"提示(零额外请求)
        from unittest import mock
        html = ('<html><head><title>Old</title>'
                '<link rel="canonical" href="https://new.example/"></head>'
                '<body>已迁移到新域名 https://alt.example</body></html>')
        with mock.patch('nav.views.requests.get',
                        return_value=self._mock_response(html, url='https://old.example/')):
            data = json.loads(self._post_json('nav_fetch_meta', {'url': 'old.example'}).content)
        self.assertEqual('Old', data['title'])
        self.assertEqual([('https://new.example/', 'canonical'), ('https://alt.example', 'hint')],
                         [(c['url'], c['reason']) for c in data['moved']])

    def test_fetch_meta_no_moved_key_for_normal_pages(self):
        from unittest import mock
        html = '<html><head><title>Fine</title></head><body><a href="https://twitter.com/x">t</a></body></html>'
        with mock.patch('nav.views.requests.get',
                        return_value=self._mock_response(html, url='https://ok.example/')):
            data = json.loads(self._post_json('nav_fetch_meta', {'url': 'ok.example'}).content)
        self.assertNotIn('moved', data)

    def test_nav_add_stores_meta_and_page_renders(self):
        response = self._post_json('nav_add', {'name': 'Acme', 'url': 'https://acme.example',
                                               'category': '自定义', 'site_title': 'Acme Ltd',
                                               'favicon': 'https://acme.example/fav.ico'})
        self.assertEqual(200, response.status_code)
        site = NavSite.objects.get(url='https://acme.example')
        self.assertEqual('Acme Ltd', site.site_title)
        page = self.client.get(reverse('nav_sites'))
        self.assertContains(page, 'https://acme.example/fav.ico')
        # 无 favicon 的内置站点走 favicon.im 兜底图标,失败再级联 google s2
        self.assertContains(page, 'favicon.im/')
        self.assertContains(page, 'google.com/s2/favicons')

    def test_export_import_roundtrip_keeps_favicon(self):
        from django.core.files.uploadedfile import SimpleUploadedFile
        NavSite.objects.create(name='Fav', url='https://fav.example', category='自定义',
                               site_title='Fav 标题', favicon='https://fav.example/i.png')
        payload = json.loads(self.client.get(reverse('nav_export')).content)
        item = next(s for s in payload['sites'] if s['url'] == 'https://fav.example')
        self.assertEqual('https://fav.example/i.png', item['favicon'])
        NavSite.objects.filter(url='https://fav.example').delete()
        upload = SimpleUploadedFile('nav.json', json.dumps(payload, ensure_ascii=False).encode('utf-8'),
                                    content_type='application/json')
        self.client.post(reverse('nav_import'), {'nav_file': upload})
        site = NavSite.objects.get(url='https://fav.example')
        self.assertEqual('Fav 标题', site.site_title)
        self.assertEqual('https://fav.example/i.png', site.favicon)


class NavMovedDetectTests(TestCase):
    """测活"网站内容存在新网址"检测:纯解析函数 + link-check 集成(离线)。"""

    def _post_json(self, payload):
        return self.client.post(reverse('nav_link_check'), data=json.dumps(payload),
                                content_type='application/json')

    def test_strong_signals_ranked_and_normalized(self):
        from .views import _parse_moved_urls
        html = ('<link rel="canonical" href="https://new.example.com">'
                '<meta property="og:url" content="https://brand.new.example.com">'
                '<meta http-equiv="refresh" content="0; url=https://jump.example/go">')
        got = _parse_moved_urls('https://old.example.com/', html)
        self.assertEqual([('https://new.example.com', 'canonical'),
                          ('https://brand.new.example.com', 'og:url'),
                          ('https://jump.example/go', 'redirect')],
                         [(c['url'], c['reason']) for c in got])
        # href 在 rel 前面的 canonical 写法
        got2 = _parse_moved_urls('https://old.example', '<link href="https://n.example" rel="canonical">')
        self.assertEqual('https://n.example', got2[0]['url'])

    def test_same_site_candidates_dropped(self):
        from .views import _parse_moved_urls
        # www / 子域都算同站;站内路径不算迁移
        self.assertEqual([], _parse_moved_urls('https://old.example.com/',
                                               '<link rel="canonical" href="https://www.old.example.com/">'))
        self.assertEqual([], _parse_moved_urls('https://old.example.com/',
                                               '<link rel="canonical" href="https://cdn.old.example.com/">'))

    def test_move_hint_window_extraction(self):
        from .views import _parse_moved_urls
        html = '<p>我们已迁移,请访问新地址 https://newsite.example, 原网址停止服务。</p>'
        got = _parse_moved_urls('https://old.example', html)
        self.assertEqual([('https://newsite.example', 'hint')], [(c['url'], c['reason']) for c in got])
        # 英文提示 + HTML 实体 &amp;
        got2 = _parse_moved_urls('https://old.example',
                                 '<div>We have moved to https://new.example/path?a=1&amp;b=2</div>')
        self.assertEqual('https://new.example/path?a=1&b=2', got2[0]['url'])

    def test_link_fallback_needs_repeat_domain_and_caps(self):
        from .views import _parse_moved_urls
        html = ('<a href="https://new.example/a">1</a><a href="https://new.example/b">2</a>'
                '<a href="https://twitter.com/x">t</a>')
        got = _parse_moved_urls('https://old.example', html)
        self.assertEqual([('https://new.example/a', 'link')], [(c['url'], c['reason']) for c in got])
        many = ''.join(f'<p>已迁移 https://n{i}.example</p>' for i in range(10))
        self.assertEqual(6, len(_parse_moved_urls('https://old.example', many)))

    def test_link_check_api_returns_moved(self):
        html = ('<html><head><link rel="canonical" href="https://new.example/"></head>'
                '<body>网站已迁移,新域名 https://alt.example</body></html>')
        resp = mock.Mock(status_code=200, url='https://old.example',
                         headers={'Content-Type': 'text/html; charset=utf-8'}, close=mock.Mock())
        resp.iter_content = lambda **kw: iter([html.encode('utf-8')])
        with mock.patch('nav.views.requests.get', return_value=resp):
            data = json.loads(self._post_json({'urls': ['https://old.example']}).content)
        moved = data['results'][0]['moved']
        self.assertEqual([('https://new.example/', 'canonical'), ('https://alt.example', 'hint')],
                         [(c['url'], c['reason']) for c in moved])

    def test_link_check_non_html_has_no_moved(self):
        resp = mock.Mock(status_code=200, url='https://api.example',
                         headers={'Content-Type': 'application/json'}, close=mock.Mock())
        with mock.patch('nav.views.requests.get', return_value=resp):
            data = json.loads(self._post_json({'urls': ['https://api.example']}).content)
        self.assertNotIn('moved', data['results'][0])


class NavAiConfigApiTests(TestCase):
    """导航 AI 配置:GET 脱敏状态;POST 保存(key 留空保持原值)。"""

    def test_get_unconfigured(self):
        resp = self.client.get(reverse('api_nav_ai_config'))
        data = resp.json()
        self.assertFalse(data['configured'])

    def test_post_saves(self):
        resp = self.client.post(reverse('api_nav_ai_config'),
                                data=_json.dumps({'base_url': 'https://api.test/',
                                                  'api_key': 'sk-1', 'model': 'm1'}),
                                content_type='application/json')
        self.assertTrue(resp.json()['configured'])
        cfg = NavAiConfig.get_solo()
        self.assertEqual(cfg.base_url, 'https://api.test')
        # key 留空保持原值
        self.client.post(reverse('api_nav_ai_config'),
                         data=_json.dumps({'base_url': 'https://api.test',
                                           'api_key': '', 'model': 'm2'}),
                         content_type='application/json')
        self.assertEqual(NavAiConfig.get_solo().api_key, 'sk-1')
        self.assertEqual(NavAiConfig.get_solo().model, 'm2')

    def test_post_truncates_overlong_config_fields(self):
        """Postgres 的 varchar 是有长度约束的;超长 base_url/model 不能变成 500。"""
        long_base = 'https://' + ('a' * 400)
        long_model = 'm' * 150
        resp = self.client.post(reverse('api_nav_ai_config'),
                                data=_json.dumps({'base_url': long_base, 'model': long_model}),
                                content_type='application/json')
        self.assertEqual(200, resp.status_code)
        cfg = NavAiConfig.get_solo()
        self.assertEqual(300, len(cfg.base_url))
        self.assertEqual(100, len(cfg.model))


class NavAiEndpointProfileTests(TestCase):
    """接口档案(2026-12-02):成功保存过的接口记下来,下次从下拉直接选。

    两条硬规则:
    1. GET 只回 Key 末四位,不回明文;
    2. 换接口时 Key 留空只沿用「同地址」的存档,绝不借用上一个接口的 Key。
    """

    def _post_cfg(self, payload):
        return self.client.post(reverse('api_nav_ai_config'), data=json.dumps(payload),
                                content_type='application/json')

    def test_successful_save_creates_profile_without_leaking_key(self):
        from .models import NavAiEndpoint
        self._post_cfg({'base_url': 'https://a.example/v1', 'api_key': 'sk-aaaaaaaa',
                        'model': 'model-a'})
        ep = NavAiEndpoint.objects.get(base_url='https://a.example/v1')
        self.assertEqual('sk-aaaaaaaa', ep.api_key)
        self.assertEqual('model-a', ep.model)
        self.assertTrue(ep.last_ok_at)
        data = self.client.get(reverse('api_nav_ai_config')).json()
        self.assertEqual(['https://a.example/v1'], [e['base_url'] for e in data['endpoints']])
        self.assertEqual('••••aaaa', data['endpoints'][0]['api_key_hint'])
        self.assertNotIn('sk-aaaaaaaa', json.dumps(data))   # 明文 Key 不出服务端
        self.assertNotIn('sk-aaaaaaaa', json.dumps(self.client.get(
            reverse('api_nav_ai_config')).json()))

    def test_switch_to_saved_profile_reuses_its_own_key(self):
        from .models import NavAiEndpoint
        NavAiEndpoint.objects.create(base_url='https://a.example/v1', api_key='sk-a', model='ma')
        NavAiEndpoint.objects.create(base_url='https://b.example/v1', api_key='sk-b', model='mb')
        cfg = NavAiConfig.get_solo()
        cfg.base_url, cfg.api_key, cfg.model = 'https://a.example/v1', 'sk-a', 'ma'
        cfg.save()
        self._post_cfg({'base_url': 'https://b.example/v1', 'api_key': '', 'model': 'mb'})
        cfg.refresh_from_db()
        self.assertEqual('sk-b', cfg.api_key)   # 用的是 B 自己的 Key

    def test_new_base_with_blank_key_never_borrows_old_key(self):
        cfg = NavAiConfig.get_solo()
        cfg.base_url, cfg.api_key, cfg.model = 'https://a.example/v1', 'sk-a', 'ma'
        cfg.save()
        self._post_cfg({'base_url': 'https://c.example/v1', 'api_key': '', 'model': 'mc'})
        cfg.refresh_from_db()
        self.assertEqual('', cfg.api_key)   # 新地址没存档,不能沿用 A 的 Key

    def test_models_endpoint_uses_profile_key(self):
        from .models import NavAiEndpoint
        NavAiEndpoint.objects.create(base_url='https://p.example/v1', api_key='sk-profile')
        r = mock.Mock(status_code=200, content=json.dumps({'data': []}).encode('utf-8'))
        r.json.return_value = {'data': []}
        with mock.patch('nav.views_nav_ai.requests.get', return_value=r) as get:
            self.client.post(reverse('api_nav_ai_models'),
                             data=json.dumps({'base_url': 'https://p.example/v1'}),
                             content_type='application/json')
        self.assertEqual('Bearer sk-profile', get.call_args.kwargs['headers']['Authorization'])

    def test_delete_profile(self):
        from .models import NavAiEndpoint
        ep = NavAiEndpoint.objects.create(base_url='https://x.example/v1', api_key='k', model='m')
        resp = self.client.post(reverse('api_nav_ai_endpoint_delete'),
                                data=json.dumps({'id': ep.id}),
                                content_type='application/json')
        self.assertEqual('ok', resp.json()['status'])
        self.assertFalse(NavAiEndpoint.objects.filter(pk=ep.id).exists())
        self.assertEqual([], resp.json()['endpoints'])


class NavAiGenerateTests(TestCase):
    """生成候选:AI 返回的草稿过滤同域名已有站点;未配置/空输入给明确报错。"""

    def setUp(self):
        NavSite.objects.create(name='已有站', url='https://www.existing.com',
                               category='设计资源', subcat='素材库')

    def test_generate_filters_same_domain(self):
        NavAiConfig.objects.create(base_url='https://api.test', api_key='k', model='m')
        fake = _json.dumps([
            {'name': '新站', 'url': 'https://newsite.com', 'description': '新站',
             'subcat': '素材库'},
            {'name': '同域', 'url': 'https://sub.existing.com/page', 'description': '同域',
             'subcat': ''},
        ])
        with mock.patch('nav.ai.chat', return_value=fake):
            resp = self.client.post(reverse('api_nav_ai_generate'),
                                    data=_json.dumps({'category': '设计资源',
                                                      'subcat': '素材库',
                                                      'scene': '设计素材站'}),
                                    content_type='application/json')
        data = resp.json()
        self.assertEqual('ok', data['status'])
        self.assertEqual(['新站'], [d['name'] for d in data['drafts']])
        self.assertEqual(1, len(data['skipped']))
        self.assertIn('同域名', data['skipped'][0]['skipped_reason'])

    def test_generate_returns_model_and_elapsed_meta(self):
        """候选列表要能标注「本次用的哪个模型、花了几秒」(2026-11-19)。"""
        NavAiConfig.objects.create(base_url='https://api.test', api_key='k', model='m')
        fake = _json.dumps([{'name': '新站', 'url': 'https://newsite.com',
                             'description': 'x', 'subcat': ''}])
        meta = {'content': fake, 'reasoning': '', 'model': 'auto/deepseek-v4.1-flash-free',
                'elapsed_ms': 1234}
        with mock.patch('nav.ai.chat_with_meta', return_value=meta):
            data = self.client.post(reverse('api_nav_ai_generate'),
                                    data=_json.dumps({'category': '设计资源', 'count': 1,
                                                      'scene': '设计素材站'}),
                                    content_type='application/json').json()
        self.assertEqual('ok', data['status'])
        self.assertEqual('auto/deepseek-v4.1-flash-free', data['model'])
        self.assertEqual(1234, data['elapsed_ms'])
        self.assertFalse(data['repaired'])

    def test_generate_meta_sums_repair_time(self):
        """触发格式修复时,耗时要把两次调用加起来,并标明修过(不能只报第一次)。"""
        NavAiConfig.objects.create(base_url='https://api.test', api_key='k', model='m')
        good = _json.dumps([{'name': '新站', 'url': 'https://newsite.com',
                             'description': 'x', 'subcat': ''}])
        first = {'content': '这里没有数组', 'reasoning': '', 'model': 'm', 'elapsed_ms': 800}
        second = {'content': good, 'reasoning': '', 'model': 'm', 'elapsed_ms': 400}
        with mock.patch('nav.ai.chat_with_meta', side_effect=[first, second]):
            data = self.client.post(reverse('api_nav_ai_generate'),
                                    data=_json.dumps({'category': '设计资源', 'count': 1,
                                                      'scene': '设计素材站'}),
                                    content_type='application/json').json()
        self.assertEqual(1200, data['elapsed_ms'])
        self.assertTrue(data['repaired'])

    def test_find_ai_preview_shows_call_meta(self):
        from pathlib import Path
        js = (Path(__file__).resolve().parent / 'static' / 'js' / 'find-ai.js').read_text(encoding='utf-8')
        for token in ("window.navAiRenderDrafts = function(drafts, skipped, meta)",
                      "id=\"navAiMeta\"",
                      "{model: d.model, elapsed_ms: d.elapsed_ms, repaired: d.repaired}",
                      "' · '"):
            self.assertIn(token, js)

    def test_generate_requires_category(self):
        resp = self.client.post(reverse('api_nav_ai_generate'),
                                data=_json.dumps({'scene': 'x'}),
                                content_type='application/json')
        self.assertEqual(400, resp.status_code)

    def test_generate_rejects_non_string_scene(self):
        # scene 传数字/数组等曾是 AttributeError 500
        NavAiConfig.objects.create(base_url='https://api.test', api_key='k', model='m')
        resp = self.client.post(reverse('api_nav_ai_generate'),
                                data=_json.dumps({'category': '设计资源', 'scene': 123}),
                                content_type='application/json')
        self.assertEqual(400, resp.status_code)

    def test_generate_rejects_non_int_count(self):
        # count 传非数字曾是 ValueError 500
        NavAiConfig.objects.create(base_url='https://api.test', api_key='k', model='m')
        resp = self.client.post(reverse('api_nav_ai_generate'),
                                data=_json.dumps({'category': '设计资源',
                                                  'scene': 'x', 'count': 'abc'}),
                                content_type='application/json')
        self.assertEqual(400, resp.status_code)


class NavAiManualModeTests(TestCase):
    """「无 API 手动模式」:复制提示词到任意外部 AI → 回复粘贴回来 → 解析进既有预览测活导入。

    硬约束:构造提示词不依赖 NavAiConfig(没 key 也能用);解析与 API 管线共用一套。"""

    def test_prompt_endpoint_works_without_api_config(self):
        NavAiConfig.objects.all().delete()   # 未配置接口也必须能用
        resp = self.client.post(reverse('api_nav_ai_prompt'),
                                data=_json.dumps({'category': '设计资源',
                                                  'scene': '设计素材站', 'count': 5}),
                                content_type='application/json')
        data = resp.json()
        self.assertEqual('ok', data['status'])
        self.assertIn('设计素材站', data['prompt'])
        self.assertIn('设计资源', data['prompt'])
        self.assertIn('JSON 数组', data['prompt'])   # 输出契约合在提示词里

    def test_prompt_endpoint_validates_input(self):
        resp = self.client.post(reverse('api_nav_ai_prompt'),
                                data=_json.dumps({'scene': 123}),
                                content_type='application/json')
        self.assertEqual(400, resp.status_code)
        resp = self.client.post(reverse('api_nav_ai_prompt'),
                                data=_json.dumps({'category': '', 'scene': 'x'}),
                                content_type='application/json')
        self.assertEqual(400, resp.status_code)

    def test_parse_accepts_fenced_json_with_surrounding_text(self):
        pasted = ('好的,以下是推荐网站:\n```json\n'
                  + _json.dumps([{'name': '新站', 'url': 'https://newsite.com',
                                  'description': '简介', 'subcat': '素材库'}])
                  + '\n```\n希望有帮助!')
        resp = self.client.post(reverse('api_nav_ai_parse'),
                                data=_json.dumps({'text': pasted, 'count': 8}),
                                content_type='application/json')
        data = resp.json()
        self.assertEqual('ok', data['status'])
        self.assertEqual('新站', data['drafts'][0]['name'])
        self.assertEqual('https://newsite.com', data['drafts'][0]['url'])

    def test_parse_skips_invalid_entries(self):
        pasted = '```json\n' + _json.dumps([
            {'name': '好站', 'url': 'https://good.com', 'description': '', 'subcat': ''},
            {'name': '没地址', 'url': 'newsite.com'},
            {'url': 'https://noname.com'},
        ]) + '\n```'
        resp = self.client.post(reverse('api_nav_ai_parse'),
                                data=_json.dumps({'text': pasted}),
                                content_type='application/json')
        data = resp.json()
        self.assertEqual('ok', data['status'])
        self.assertEqual(['好站'], [d['name'] for d in data['drafts']])

    def test_parse_rejects_garbage_and_empty(self):
        resp = self.client.post(reverse('api_nav_ai_parse'),
                                data=_json.dumps({'text': '抱歉,我无法提供该内容。'}),
                                content_type='application/json')
        self.assertEqual(400, resp.status_code)
        self.assertIn('JSON 数组', resp.json()['message'])
        resp = self.client.post(reverse('api_nav_ai_parse'),
                                data=_json.dumps({'text': '   '}),
                                content_type='application/json')
        self.assertEqual(400, resp.status_code)

    def test_generate_without_config(self):
        resp = self.client.post(reverse('api_nav_ai_generate'),
                                data=_json.dumps({'category': '设计资源', 'scene': 'x'}),
                                content_type='application/json')
        self.assertEqual(400, resp.status_code)
        self.assertIn('AI 尚未配置', resp.json()['message'])


class NavAiImportTests(TestCase):
    """一键导入:测活通过才入库(自动抓标题/图标);死链与同域重复分桶返回。"""

    def setUp(self):
        NavAiConfig.objects.create(base_url='https://api.test', api_key='k', model='m')
        self.existing = NavSite.objects.create(name='已有站', url='https://www.existing.com',
                                               category='设计资源')

    def _post(self, sites):
        return self.client.post(reverse('api_nav_ai_import'),
                                data=_json.dumps({'category': '设计资源',
                                                  'subcat': '素材库',
                                                  'proxy': '', 'sites': sites}),
                                content_type='application/json')

    def test_import_per_item_subcat_wins_over_global(self):
        # AI 给了每条候选的小分类建议时,按条目入库;全局下拉只作空值兜底
        def fake_check(url, proxy, *args, **kwargs):
            return {'url': url, 'ok': True, 'status': 200, 'error': ''}
        with mock.patch('nav.views_nav_check._nav_check_link', side_effect=fake_check), \
                mock.patch('nav.views_nav_ai._nav_meta_best_effort', return_value={}):
            resp = self._post([
                {'name': '自带建议', 'url': 'https://s1.example', 'subcat': 'AI 建议的小类'},
                {'name': '没有建议', 'url': 'https://s2.example'},
            ])
        data = resp.json()
        self.assertEqual(2, len(data['imported']))
        s1 = NavSite.objects.get(url='https://s1.example')
        s2 = NavSite.objects.get(url='https://s2.example')
        self.assertEqual('AI 建议的小类', s1.subcat)
        self.assertEqual('素材库', s2.subcat)   # 空值兜底用全局下拉
        self.assertEqual('设计资源', s1.category)

    def test_import_truncates_at_20_with_feedback(self):
        # 超出单次 20 条上限:只导入前 20,并明确报告被截断的条数与名单
        def fake_check(url, proxy, *args, **kwargs):
            return {'url': url, 'ok': True, 'status': 200, 'error': ''}
        sites = [{'name': f'S{i}', 'url': f'https://s{i}.example'} for i in range(22)]
        with mock.patch('nav.views_nav_check._nav_check_link', side_effect=fake_check), \
                mock.patch('nav.views_nav_ai._nav_meta_best_effort', return_value={}):
            resp = self._post(sites)
        data = resp.json()
        self.assertEqual(20, len(data['imported']))
        self.assertEqual(2, data['truncated'])
        self.assertIn('S20', data['truncated_names'])
        self.assertIn('S21', data['truncated_names'])

    def test_import_ok_dead_and_duplicates(self):
        def fake_check(url, proxy, *args, **kwargs):
            if 'dead' in url:
                return {'url': url, 'ok': False, 'status': None, 'error': 'NameResolution'}
            return {'url': url, 'ok': True, 'status': 200, 'error': ''}
        # mock 形状必须与 _parse_site_meta 的真实返回一致(键是 title 不是 site_title),
        # 否则测试测的是 mock 自己、掩盖真实键名 bug
        meta = {'title': 'NewSite - Home', 'favicon': 'https://newsite.com/fav.ico',
                'description': 'A useful site'}
        with mock.patch('nav.views_nav_check._nav_check_link', side_effect=fake_check), \
                mock.patch('nav.views_nav_ai._nav_meta_best_effort', return_value=meta):
            resp = self._post([
                {'name': '好站', 'url': 'https://newsite.com', 'description': 'AI 简介'},
                {'name': '死站', 'url': 'https://dead-site.example', 'description': ''},
                {'name': '重复站', 'url': 'https://existing.com/other-page', 'description': ''},
            ])
        data = resp.json()
        self.assertEqual(1, len(data['imported']))
        self.assertEqual('好站', data['imported'][0]['name'])
        self.assertEqual(1, len(data['dead']))
        self.assertEqual('NameResolution', data['dead'][0]['reason'])
        self.assertEqual(1, len(data['duplicates']))
        obj = NavSite.objects.get(url='https://newsite.com')
        self.assertEqual('设计资源', obj.category)
        self.assertEqual('素材库', obj.subcat)
        self.assertEqual('NewSite - Home', obj.site_title)
        self.assertEqual('AI 简介', obj.description)  # AI 简介优先于 meta

    def test_import_batch_internal_dedupe(self):
        def fake_check(url, proxy, *args, **kwargs):
            return {'url': url, 'ok': True, 'status': 200, 'error': ''}
        with mock.patch('nav.views_nav_check._nav_check_link', side_effect=fake_check), \
                mock.patch('nav.views_nav_ai._nav_meta_best_effort', return_value={}):
            resp = self._post([
                {'name': '第一', 'url': 'https://same.com'},
                {'name': '第二', 'url': 'https://same.com/other'},
            ])
        data = resp.json()
        self.assertEqual(1, len(data['imported']))
        self.assertEqual(1, len(data['duplicates']))


class NavAiModelsTests(TestCase):
    """接口地址自动检测模型(2026-11-18):服务端代取 {base_url}/models。

    浏览器直连本机网关会被 CORS / 混合内容拦住,所以这段逻辑必须在后端。
    """

    def setUp(self):
        patcher = mock.patch('nav.views_nav_ai.AI_PROBE_RETRY_DELAY', 0)
        patcher.start()
        self.addCleanup(patcher.stop)

    def _post(self, payload):
        return self.client.post(reverse('api_nav_ai_models'), data=json.dumps(payload),
                                content_type='application/json')

    @staticmethod
    def _resp(status=200, payload=None):
        r = mock.Mock()
        r.status_code = status
        r.content = json.dumps(payload if payload is not None else {}).encode('utf-8')
        r.json.return_value = payload if payload is not None else {}
        return r

    def test_lists_models_and_dedupes(self):
        payload = {'data': [
            {'id': 'auto/deepseek', 'display_name': 'DeepSeek 路由组', 'owned_by': 'magpie'},
            {'id': 'auto/deepseek'},
            'plain-model',
        ]}
        with mock.patch('nav.views_nav_ai.requests.get',
                        return_value=self._resp(200, payload)) as get:
            data = self._post({'base_url': 'http://127.0.0.1:3425/v1/'}).json()
        self.assertEqual('ok', data['status'])
        self.assertEqual(['auto/deepseek', 'plain-model'], [m['id'] for m in data['models']])
        self.assertEqual(2, data['count'])
        self.assertEqual('http://127.0.0.1:3425/v1/models', get.call_args[0][0])   # 末尾斜杠去掉

    def test_requires_http_base(self):
        self.assertEqual(400, self._post({'base_url': '127.0.0.1:3425'}).status_code)
        self.assertEqual(400, self._post({'base_url': 'ftp://example.com'}).status_code)

    def test_auth_failure_reports_key(self):
        with mock.patch('nav.views_nav_ai.requests.get', return_value=self._resp(401)):
            resp = self._post({'base_url': 'https://api.deepseek.com/v1'})
        self.assertEqual(502, resp.status_code)
        self.assertIn('API Key', resp.json()['message'])

    def test_deepseek_style_base_retries_with_v1(self):
        """DeepSeek 官方常写不带 /v1 的地址:404 后补一次 /v1/models。"""
        with mock.patch('nav.views_nav_ai.requests.get',
                        side_effect=[self._resp(404), self._resp(200, {'data': [{'id': 'deepseek-chat'}]})]) as get:
            data = self._post({'base_url': 'https://api.deepseek.com'}).json()
        self.assertEqual('ok', data['status'])
        self.assertEqual(['https://api.deepseek.com/models',
                          'https://api.deepseek.com/v1/models'],
                         [c[0][0] for c in get.call_args_list])

    def test_uses_saved_key_when_blank(self):
        cfg = NavAiConfig.get_solo()
        cfg.base_url, cfg.api_key, cfg.model = 'https://x.example/v1', 'stored-key', 'm'
        cfg.save()
        with mock.patch('nav.views_nav_ai.requests.get',
                        return_value=self._resp(200, {'data': []})) as get:
            self._post({'base_url': 'https://x.example/v1'})
        self.assertEqual('Bearer stored-key', get.call_args.kwargs['headers']['Authorization'])

    def test_modal_resize_grip_is_clickable(self):
        """`.modal-dialog` 在 tailwind 里是 pointer-events:none;缩放统一交给 nav-modal-move 的 .nav-resize-corner,shim 关闭原生 resize:both 免得原生抓手盖住角。"""
        from pathlib import Path
        shim = (Path(__file__).resolve().parent / 'static' / 'bootstrap-shim.js').read_text(encoding='utf-8')
        move = (Path(__file__).resolve().parent / 'static' / 'js' / 'nav-modal-move.js').read_text(encoding='utf-8')
        self.assertIn("dialog.style.resize = 'none'", shim)
        self.assertIn("dialog.style.pointerEvents = 'auto'", shim)
        self.assertIn("c.className = 'nav-resize-corner'", move)
        self.assertIn("var maxW = Math.max(MIN_W, window.innerWidth - 2 * EDGE);", move)

    def _post_test(self, payload):
        return self.client.post(reverse('api_nav_ai_model_test'), data=json.dumps(payload),
                                content_type='application/json')

    def test_model_probe_ok(self):
        with mock.patch('nav.views_nav_ai.requests.post',
                        return_value=self._resp(200, {'choices': [{'message': {'content': 'OK'}}]})) as post:
            data = self._post_test({'base_url': 'http://127.0.0.1:3425/v1',
                                    'model': 'auto/deepseek'}).json()
        self.assertTrue(data['ok'])
        self.assertEqual('auto/deepseek', post.call_args.kwargs['json']['model'])
        self.assertEqual(8, post.call_args.kwargs['json']['max_tokens'])   # 探活只要几个 token

    def test_model_probe_reports_quota_error(self):
        r = self._resp(429, {'error': {'message': 'Free usage limit reached'}})
        with mock.patch('nav.views_nav_ai.requests.post', return_value=r) as post:
            data = self._post_test({'base_url': 'http://x.example/v1',
                                    'model': 'our-free-model/x'}).json()
        self.assertFalse(data['ok'])
        self.assertIn('Free usage limit reached', data['message'])
        self.assertEqual(1, post.call_count)          # 硬配额不重试，打第二次只会继续踩冷却
        self.assertTrue(data['stop_batch'])
        self.assertEqual('rate_limited', data['code'])

    def test_model_probe_long_retry_after_fails_fast_and_stops_batch(self):
        r = self._resp(429, {'error': {'message': 'rate limited'}})
        r.headers = {'Retry-After': '4310'}
        with mock.patch('nav.views_nav_ai.requests.post', return_value=r) as post, \
                mock.patch('nav.views_nav_ai.time.sleep'):
            data = self._post_test({'base_url': 'http://x.example/v1', 'model': 'm'}).json()
        self.assertFalse(data['ok'])
        self.assertEqual(1, post.call_count)          # 长冷却不盲重试
        self.assertEqual(4310, data['retry_after'])
        self.assertTrue(data['stop_batch'])
        self.assertEqual('rate_limited', data['code'])

    def test_model_probe_400_unsupported_temperature_retries_without_it(self):
        bad = self._resp(400, {'error': {'message': "Unsupported parameter: 'temperature'"}})
        good = self._resp(200, {'choices': [{'message': {'content': 'OK'}}]})
        with mock.patch('nav.views_nav_ai.requests.post',
                        side_effect=[bad, good]) as post:
            data = self._post_test({'base_url': 'http://x.example/v1', 'model': 'reasoning'}).json()
        self.assertTrue(data['ok'])
        self.assertEqual(2, post.call_count)
        self.assertNotIn('temperature', post.call_args_list[1].kwargs['json'])
        self.assertIn('max_tokens', post.call_args_list[1].kwargs['json'])

    def test_model_probe_400_unsupported_max_tokens_switches_field(self):
        bad = self._resp(400, {'error': {'message': "Unsupported parameter: 'max_tokens'"}})
        good = self._resp(200, {'choices': [{'message': {'content': 'OK'}}]})
        with mock.patch('nav.views_nav_ai.requests.post',
                        side_effect=[bad, good]) as post:
            data = self._post_test({'base_url': 'http://x.example/v1', 'model': 'new-model'}).json()
        self.assertTrue(data['ok'])
        self.assertEqual(2, post.call_count)
        sent = post.call_args_list[1].kwargs['json']
        self.assertNotIn('max_tokens', sent)
        self.assertEqual(8, sent.get('max_completion_tokens'))

    def test_model_probe_rejects_empty_or_error_body(self):
        """200 也可能是假成功:choices 为空 / 200 里带 error 都不能算可用。"""
        for body, needle in (({'choices': []}, 'choices 为空'),
                             ({'error': {'message': 'quota exhausted'}}, 'quota exhausted'),
                             ({'choices': [{'message': {'content': ''}}]}, '内容为空')):
            with mock.patch('nav.views_nav_ai.requests.post', return_value=self._resp(200, body)):
                data = self._post_test({'base_url': 'http://x.example/v1',
                                        'model': 'm'}).json()
            self.assertFalse(data['ok'])
            self.assertIn(needle, data['message'])

    def test_model_probe_timeout_and_bad_request(self):
        import requests as real_requests
        with mock.patch('nav.views_nav_ai.requests.post', side_effect=real_requests.Timeout):
            data = self._post_test({'base_url': 'http://x.example/v1',
                                    'model': 'slow'}).json()
        self.assertFalse(data['ok'])
        self.assertIn('超时', data['message'])
        self.assertEqual(400, self._post_test({'base_url': 'http://x.example/v1',
                                               'model': ''}).status_code)

    def test_model_probe_retries_once_on_busy_gateway(self):
        """2026-11-19「显示可用却保存失败」:批量测完 31 个模型后网关排队,单次 10s 超时
        会把可用模型判死。第一次 429 要再给一次机会。"""
        busy = self._resp(429, {'error': {'message': 'queue full'}})
        good = self._resp(200, {'choices': [{'message': {'content': 'OK'}}]})
        with mock.patch('nav.views_nav_ai.requests.post', side_effect=[busy, good]) as post:
            data = self._post_test({'base_url': 'http://127.0.0.1:3425/v1',
                                    'model': 'auto/x'}).json()
        self.assertTrue(data['ok'])
        self.assertEqual(2, post.call_count)
        self.assertEqual(10, post.call_args_list[0].kwargs['timeout'])
        self.assertEqual(15, post.call_args_list[1].kwargs['timeout'])

    def test_model_probe_timeout_then_success(self):
        import requests as real_requests
        good = self._resp(200, {'choices': [{'message': {'content': 'OK'}}]})
        with mock.patch('nav.views_nav_ai.requests.post',
                        side_effect=[real_requests.Timeout, good]):
            data = self._post_test({'base_url': 'http://x.example/v1',
                                    'model': 'slow'}).json()
        self.assertTrue(data['ok'])

    def test_pet_ai_time_helper_is_defined(self):
        """2026-11-19:petAiRenderDiag 调了未定义的 petAiFmtAt,保存成功后被 catch 吞成
        「请求失败,未保存」—— 用户看到「显示可用却保存失败」。这个函数必须存在且容错。"""
        from pathlib import Path
        js = static_text('js/pet.js')
        self.assertIn('function petAiFmtAt(', js)
        self.assertIn('isFinite(ts)', js)
        self.assertIn('petAiFmtAt(new Date(d.last_check_at).getTime())', js)

    def test_model_test_cache_is_persisted(self):
        """测试结果要存 localStorage,下次打开不重复测(用户明确要求);
        缓存 1 小时过期、按 Key 指纹隔离,遇到限流冷却中途停止。"""
        from pathlib import Path
        js = static_text('js/pet.js')
        for token in ('PET_AI_TEST_LS', 'navPetAiModelTestV1', 'petAiWriteTestCache',
                      'petAiReadTestCache', '已存本机，无需重测',
                      'petAiTestThenSave', '✗ 当场复测没通过，未保存',
                      '正在批量测试模型，等它跑完再点保存',
                      'PET_AI_TEST_TTL', 'petAiTestKeySig', 'petAiTestKeySigNow',
                      'petAiRememberSavedKeySig', 'keySig',
                      'stop_batch', '已停止后续测试', '测试全部 ',
                      'if (modelMenu) modelMenu.addEventListener'):
            self.assertIn(token, js)
        self.assertIn('PET_AI_TEST_TTL = 60 * 60 * 1000', js)

    def test_guest_ai_respects_retry_after_and_drops_unsupported_params(self):
        js = static_text('js/nav-guest-ai.js')
        for token in ('Retry-After', 'err.retryAfter > 2', 'guestRetryDelay',
                      'payload.max_completion_tokens', 'delete payload.temperature',
                      '长冷却直接失败', 'GUEST_HARD_QUOTA_RE', 'stopBatch',
                      '已停止后续测试', '测试全部 '):
            self.assertIn(token, js)

    def test_model_switch_autofill_and_pass_ttl(self):
        """2026-11-30:换接口后旧模型不在新列表要自动替换；刚测通过 5 分钟内保存不复测。"""
        from pathlib import Path
        js = static_text('js/pet.js')
        for token in (
                'PET_AI_PASS_TTL', 'petAiPassedRecently', 'petAiMarkPassed',
                '5 分钟内已通过测试，跳过复测',
                '保存时跳过复测（5 分钟内已通过）',
                'petAiMarkPassed(base, m.id, key)',
                'petAiMarkPassed(base, model, key)',
                'petAiModelListBase', '接口地址已改变，正在重新检测模型…',
                '接口已切换，旧模型', '不在新列表，已改为',
                'petAiDetectModels(true)'):
            self.assertIn(token, js)
        # 过期的通过记录不能再跳过；Key 必须在签名里参与区分
        self.assertIn('PET_AI_PASS_TTL = 5 * 60 * 1000', js)
        self.assertIn("String(key || '')", js)

    def test_config_modal_exposes_detector(self):
        html = cached_owner_page_html()
        for token in ('id="petAiModelsBtn"', 'id="petAiModelMenu"',
                      'id="petAiTestModelsBtn"', 'id="petAiSaveHint"',
                      'id="petAiModelBtn"', 'api/nav/ai/models/',
                      'api/nav/ai/model-test/'):
            self.assertIn(token, html)

    def test_model_probe_diagnosis_only_updates_active_config(self):
        """探活结果落库,但只认当前已保存的 base_url + model;测候选模型不污染 active 诊断。"""
        cfg = NavAiConfig.get_solo()
        cfg.base_url = 'http://x.example/v1'
        cfg.model = 'auto/deepseek'
        cfg.save()
        ok_body = {'choices': [{'message': {'content': 'OK'}}]}
        with mock.patch('nav.views_nav_ai.requests.post', return_value=self._resp(200, ok_body)):
            r = self._post_test({'base_url': 'http://x.example/v1', 'model': 'auto/deepseek'}).json()
        self.assertTrue(r['ok'])
        cfg.refresh_from_db()
        self.assertTrue(cfg.last_check_ok)
        self.assertEqual('auto/deepseek', cfg.last_check_model)
        self.assertIsNotNone(cfg.last_check_at)
        self.assertGreaterEqual(cfg.last_check_ms, 0)

        # 探一个未保存的候选模型且失败:当次响应提示失败,但不覆盖 active 配置的诊断
        quota = self._resp(429, {'error': {'message': 'Free usage limit reached'}})
        quota.headers = {'Retry-After': '3600'}
        with mock.patch('nav.views_nav_ai.requests.post', return_value=quota):
            r2 = self._post_test({'base_url': 'http://x.example/v1', 'model': 'our-free-model/x'}).json()
        self.assertFalse(r2['ok'])
        cfg.refresh_from_db()
        self.assertTrue(cfg.last_check_ok)
        self.assertEqual('auto/deepseek', cfg.last_check_model)

        # 当前配置的模型自己 429:才落库并影响首页 AI 入口显隐
        cfg.model = 'our-free-model/x'
        cfg.save()
        quota2 = self._resp(429, {'error': {'message': 'Free usage limit reached'}})
        quota2.headers = {'Retry-After': '3600'}
        with mock.patch('nav.views_nav_ai.requests.post', return_value=quota2):
            r3 = self._post_test({'base_url': 'http://x.example/v1', 'model': 'our-free-model/x'}).json()
        self.assertFalse(r3['ok'])
        cfg.refresh_from_db()
        self.assertFalse(cfg.last_check_ok)
        self.assertIn('Free usage limit reached', cfg.last_check_message)
        data = self.client.get(reverse('api_nav_ai_config')).json()
        self.assertFalse(data['last_check_ok'])
        self.assertEqual('our-free-model/x', data['last_check_model'])

    def test_config_modal_exposes_task_models_and_logs(self):
        html = cached_owner_page_html()
        for token in ('id="petAiModelClassify"',
                      'id="petAiClassifyModelBtn"', 'id="petAiClassifyModelMenu"',
                      '默认（跟随主模型）',
                      'id="petAiDiag"', 'id="petAiLogBtn"', 'id="petAiLogList"',
                      'api/nav/ai/logs/'):
            self.assertIn(token, html)
        self.assertNotIn('留空 = 默认模型', html)   # 默认项只在下拉里出现一次
        # 2026-12-18:分类模型从「AI 找网站」移入「AI 接口 → 分场景模型」折叠区
        pet_modal = html.split('id="petAiModal"', 1)[1].split('id="navAiModal"', 1)[0]
        self.assertIn('id="petAiModelClassify"', pet_modal)
        self.assertIn('分场景模型（可选）', pet_modal)
        nav_modal = html.split('id="navAiModal"', 1)[1].split('id="navAiClassifyModal"', 1)[0]
        self.assertNotIn('id="petAiModelClassify"', nav_modal)
        self.assertIn('id="navAiClassifyHint"', pet_modal)
        self.assertIn('fa-wallet', pet_modal)
        self.assertNotIn('💰', pet_modal)
        # 桌宠模型 2026-11-19 搬进宠物设置(JS 构建),AI 弹窗只剩分类模型
        self.assertNotIn('id="petAiModelPet"', html)
        js = static_text('js/pet.js')
        for token in ('petAiRenderDiag', 'petAiLoadLogs', 'petAiTaskLabel',
                      'last_check_ok', 'model_classify', 'model_pet',
                      'petAiBalanceApplicable',
                      # 任务模型改成「输入 + ▾ 下拉」:分类/桌宠各一套菜单,
                      # 列表里的 default/默认 被剔掉,默认项只留一个
                      'petAiRenderTaskModelMenus', 'petAiCleanModelList',
                      'petAiPrefetchModels', 'id="petAiModelPetBtn"',
                      'id="petAiModelPetMenu"', '默认（跟随主模型）'):
            self.assertIn(token, js)


class NavAiLocalKeylessTests(TestCase):
    """API Key 可空(2026-11-19):本地 Ollama / 本机网关不验 Key,不能因为没 Key 就当没配置。"""

    def test_configured_without_api_key(self):
        NavAiConfig.objects.create(base_url='http://127.0.0.1:11434/v1', model='qwen2.5')
        self.assertTrue(NavAiConfig.is_configured())
        data = self.client.get(reverse('api_nav_ai_config')).json()
        self.assertTrue(data['configured'])
        self.assertFalse(data['api_key_set'])

    def test_still_unconfigured_without_model(self):
        NavAiConfig.objects.create(base_url='http://127.0.0.1:11434/v1', model='')
        self.assertFalse(NavAiConfig.is_configured())

    def test_get_config_allows_blank_key(self):
        NavAiConfig.objects.create(base_url='http://127.0.0.1:11434/v1', model='qwen2.5')
        from .ai import get_config
        cfg = get_config()
        self.assertEqual('', cfg['api_key'])
        self.assertEqual('qwen2.5', cfg['model'])


class NavAiTaskModelTests(TestCase):
    """按任务分配模型 + 任务级参数(2026-11-19)。"""

    def test_resolve_model_precedence(self):
        from .ai import resolve_model
        cfg = {'model': 'base', 'model_classify': 'cls', 'model_pet': 'pet'}
        self.assertEqual('base', resolve_model(task='site', cfg=cfg))
        self.assertEqual('cls', resolve_model(task='classify', cfg=cfg))
        self.assertEqual('pet', resolve_model(task='pet', cfg=cfg))
        # 2026-12-31 路由矩阵:碎碎念/单站推荐/站内搜索走 fast 槽位,未配快模型回落主模型
        self.assertEqual('base', resolve_model(task='whisper', cfg=cfg))
        self.assertEqual('base', resolve_model(task='suggest', cfg=cfg))
        self.assertEqual('base', resolve_model(task='search', cfg=cfg))
        self.assertEqual('explicit', resolve_model(task='classify', override='explicit', cfg=cfg))
        fast_cfg = dict(cfg, model_fast='fast')
        self.assertEqual('fast', resolve_model(task='whisper', cfg=fast_cfg))
        self.assertEqual('fast', resolve_model(task='suggest', cfg=fast_cfg))
        self.assertEqual('fast', resolve_model(task='search', cfg=fast_cfg))
        self.assertEqual('pet', resolve_model(task='pet', cfg=fast_cfg))

    def test_resolve_model_falls_back_when_override_blank(self):
        from .ai import resolve_model
        cfg = {'model': 'base', 'model_classify': '', 'model_pet': ''}
        self.assertEqual('base', resolve_model(task='classify', cfg=cfg))
        self.assertEqual('base', resolve_model(task='pet', cfg=cfg))

    def test_task_defaults_are_distinct(self):
        from .ai import TASK_DEFAULTS
        self.assertLess(TASK_DEFAULTS['classify']['temperature'],
                        TASK_DEFAULTS['pet']['temperature'])      # 分类要稳,桌宠要活
        # Vercel 函数 60s 硬上限:单次超时都必须留余量,最坏情况(主调用 + 15s 修复轮)也不撞线
        self.assertTrue(all(v['timeout'] <= 50 for v in TASK_DEFAULTS.values()))
        self.assertLessEqual(TASK_DEFAULTS['classify']['timeout'] + TASK_DEFAULTS['repair']['timeout'], 60)
        self.assertLessEqual(TASK_DEFAULTS['site']['timeout'] + TASK_DEFAULTS['repair']['timeout'], 60)

    def test_config_api_saves_task_models(self):
        self.client.post(reverse('api_nav_ai_config'),
                         data=_json.dumps({'base_url': 'https://api.test', 'api_key': '',
                                           'model': 'base-model',
                                           'model_classify': 'cls-model',
                                           'model_pet': 'pet-model'}),
                         content_type='application/json')
        data = self.client.get(reverse('api_nav_ai_config')).json()
        self.assertEqual('cls-model', data['model_classify'])
        self.assertEqual('pet-model', data['model_pet'])

    def test_config_api_keeps_task_models_when_omitted(self):
        cfg = NavAiConfig.get_solo()
        cfg.model_classify, cfg.model_pet = 'cls', 'pet'
        cfg.save()
        # 老调用不带这两个字段:不能把已存的覆盖模型清空
        self.client.post(reverse('api_nav_ai_config'),
                         data=_json.dumps({'base_url': 'https://api.test', 'model': 'm2'}),
                         content_type='application/json')
        cfg = NavAiConfig.get_solo()
        self.assertEqual('cls', cfg.model_classify)
        self.assertEqual('pet', cfg.model_pet)

    def test_pet_config_api_saves_task_models(self):
        from .models import NavAiConfig as C
        self.client.post(reverse('api_nav_pet_ai_config'),
                         data=_json.dumps({'base_url': 'https://api.test', 'model': 'm',
                                           'model_classify': 'c', 'model_pet': 'p'}),
                         content_type='application/json')
        cfg = C.get_solo()
        self.assertEqual('c', cfg.model_classify)
        self.assertEqual('p', cfg.model_pet)


class NavAiCallLogTests(TestCase):
    """调用日志:成功/失败都记一条摘要,环形保留不无限增长。"""

    def test_log_trims_to_keep_limit(self):
        from .ai import log_call
        from .models import NavAiCallLog
        with mock.patch('nav.ai.NAV_AI_LOG_KEEP', 5):
            for i in range(11):
                log_call('site', 'm%d' % i, True, 10, 200, 'ok')
        self.assertEqual(5, NavAiCallLog.objects.count())
        # 留下的是最新的那批
        self.assertEqual('m10', NavAiCallLog.objects.order_by('-id').first().model)

    def test_response_error_text_prefers_clean_structured_message(self):
        from .ai import response_error_text
        r = mock.Mock(status_code=429, text='{"error":{"message":"Free usage limit reached","code":"quota"}}')
        r.json.return_value = {'error': {'message': 'Free usage limit reached', 'code': 'quota'}}
        txt = response_error_text(r)
        self.assertEqual('Free usage limit reached quota', txt)
        self.assertNotIn('"error"', txt)
        raw = mock.Mock(status_code=502, text='gateway down')
        raw.json.side_effect = ValueError('not json')
        self.assertEqual('gateway down', response_error_text(raw))

    def test_chat_logs_success_with_task_and_model(self):
        from .ai import chat_with_meta
        from .models import NavAiCallLog
        resp = mock.Mock(status_code=200)
        resp.json.return_value = {'choices': [{'message': {'content': '结果'}}]}
        with mock.patch('nav.ai.get_config', return_value={
                'base_url': 'http://x/v1', 'api_key': '', 'model': 'base',
                'model_classify': 'cls', 'model_pet': ''}), \
                mock.patch('nav.ai.requests.post', return_value=resp) as post:
            meta = chat_with_meta([], task='classify')
        # 空 Key 也照样发请求(本地接口不验 Key)
        self.assertNotIn('Authorization', post.call_args.kwargs['headers'])
        self.assertEqual('cls', meta['model'])
        row = NavAiCallLog.objects.latest('id')
        self.assertEqual(('classify', 'cls', True), (row.task, row.model, row.ok))

    def test_chat_retries_once_on_gateway_5xx_then_fails(self):
        from .ai import AiNotConfigured, chat_with_meta
        from .models import NavAiCallLog
        bad = mock.Mock(status_code=503, text='gateway down')
        with mock.patch('nav.ai.get_config', return_value={
                'base_url': 'http://x/v1', 'api_key': 'k', 'model': 'm'}), \
                mock.patch('nav.ai.time.sleep'), \
                mock.patch('nav.ai.requests.post', return_value=bad) as post:
            with self.assertRaises(AiNotConfigured):
                chat_with_meta([])
        self.assertEqual(2, post.call_count)        # 只重试一次
        row = NavAiCallLog.objects.latest('id')
        self.assertFalse(row.ok)
        self.assertEqual(503, row.http_status)

    def test_chat_does_not_retry_on_network_error(self):
        import requests as real_requests
        from .ai import AiNotConfigured, chat_with_meta
        with mock.patch('nav.ai.get_config', return_value={
                'base_url': 'http://x/v1', 'api_key': 'k', 'model': 'm'}), \
                mock.patch('nav.ai.requests.post', side_effect=real_requests.ConnectionError('boom')) as post:
            with self.assertRaises(AiNotConfigured):
                chat_with_meta([])
        self.assertEqual(1, post.call_count)

    def _cfg_patch(self):
        return mock.patch('nav.ai.get_config', return_value={
            'base_url': 'http://x/v1', 'api_key': 'k', 'model': 'm',
            'model_classify': '', 'model_pet': ''})

    def test_chat_long_retry_after_429_fails_fast(self):
        from .ai import AiRateLimited, chat_with_meta
        bad = mock.Mock(status_code=429, text='rate limited')
        bad.headers = {'Retry-After': '4310'}
        bad.json.return_value = {'error': {'message': 'rate limited'}}
        with self._cfg_patch(), \
                mock.patch('nav.ai.requests.post', return_value=bad) as post, \
                mock.patch('nav.ai.time.sleep') as sleep:
            with self.assertRaises(AiRateLimited) as ctx:
                chat_with_meta([])
        self.assertEqual(1, post.call_count)
        self.assertEqual(4310, ctx.exception.retry_after)
        sleep.assert_not_called()

    def test_chat_hard_quota_429_fails_fast(self):
        from .ai import AiRateLimited, chat_with_meta
        bad = mock.Mock(status_code=429, text='Free usage limit reached')
        bad.headers = {}
        bad.json.return_value = {'error': {'message': 'Free usage limit reached'}}
        with self._cfg_patch(), \
                mock.patch('nav.ai.requests.post', return_value=bad) as post, \
                mock.patch('nav.ai.time.sleep') as sleep:
            with self.assertRaises(AiRateLimited):
                chat_with_meta([])
        self.assertEqual(1, post.call_count)
        sleep.assert_not_called()

    def test_chat_short_retry_after_429_waits_and_retries(self):
        from .ai import chat_with_meta
        busy = mock.Mock(status_code=429, text='queue full')
        busy.headers = {'Retry-After': '1'}
        busy.json.return_value = {'error': {'message': 'queue full'}}
        good = mock.Mock(status_code=200)
        good.json.return_value = {'choices': [{'message': {'content': 'ok'}}]}
        with self._cfg_patch(), \
                mock.patch('nav.ai.requests.post', side_effect=[busy, good]) as post, \
                mock.patch('nav.ai.time.sleep') as sleep:
            meta = chat_with_meta([])
        self.assertEqual('ok', meta['content'])
        self.assertEqual(2, post.call_count)
        sleep.assert_called_once_with(1.0)

    def test_chat_400_unsupported_temperature_falls_back(self):
        from .ai import chat_with_meta
        bad = mock.Mock(status_code=400, text="Unsupported parameter: 'temperature' is not supported with this model.")
        bad.headers = {}
        bad.json.return_value = {}
        good = mock.Mock(status_code=200)
        good.json.return_value = {'choices': [{'message': {'content': 'ok'}}]}
        with self._cfg_patch(), \
                mock.patch('nav.ai.requests.post', side_effect=[bad, good]) as post:
            meta = chat_with_meta([], task='classify')
        self.assertEqual('ok', meta['content'])
        self.assertEqual(2, post.call_count)
        first = post.call_args_list[0].kwargs['json']
        second = post.call_args_list[1].kwargs['json']
        self.assertEqual(0.2, first['temperature'])
        self.assertEqual(8000, second['max_tokens'])
        self.assertNotIn('temperature', second)

    def test_chat_400_unsupported_max_tokens_falls_back(self):
        from .ai import chat_with_meta
        bad = mock.Mock(status_code=400, text="Unsupported parameter: 'max_tokens' is not supported with this model.")
        bad.headers = {}
        bad.json.return_value = {}
        good = mock.Mock(status_code=200)
        good.json.return_value = {'choices': [{'message': {'content': 'ok'}}]}
        with self._cfg_patch(), \
                mock.patch('nav.ai.requests.post', side_effect=[bad, good]) as post:
            meta = chat_with_meta([], task='site')
        self.assertEqual('ok', meta['content'])
        second = post.call_args_list[1].kwargs['json']
        self.assertNotIn('max_tokens', second)
        self.assertEqual(4000, second.get('max_completion_tokens'))

    def test_logs_endpoint_lists_recent(self):
        from .models import NavAiCallLog
        NavAiCallLog.objects.create(task='site', model='m1', ok=True, elapsed_ms=12)
        NavAiCallLog.objects.create(task='classify', model='m2', ok=False, message='HTTP 429')
        data = self.client.get(reverse('api_nav_ai_logs')).json()
        self.assertEqual('ok', data['status'])
        self.assertEqual(2, len(data['logs']))
        self.assertEqual('classify', data['logs'][0]['task'])     # 最新在前
        self.assertFalse(data['logs'][0]['ok'])


class NavAiJsonRepairTests(TestCase):
    """结构化任务解析失败:回传原回复只修一次格式,仍失败才报第一次的错误。"""

    def setUp(self):
        NavAiConfig.objects.create(base_url='https://api.test', model='m')

    def test_site_drafts_repair_once_after_bad_json(self):
        from .ai import generate_site_drafts
        good = _json.dumps([{'name': '新站', 'url': 'https://n.example',
                             'description': '简介', 'subcat': ''}])
        with mock.patch('nav.ai.chat', side_effect=['抱歉我先说两句', good]) as chat:
            drafts = generate_site_drafts('场景', '设计资源', count=1)
        self.assertEqual('新站', drafts[0]['name'])
        self.assertEqual(2, chat.call_count)
        repair_messages = chat.call_args_list[1][0][0]
        self.assertIn('无法解析', repair_messages[-1]['content'])

    def test_repair_gives_up_with_first_error(self):
        from .ai import generate_site_drafts
        with mock.patch('nav.ai.chat', return_value='没有 JSON'):
            with self.assertRaises(Exception) as ctx:
                generate_site_drafts('场景', '设计资源', count=1)
        # 报的是第一次的错误(提示词没被改坏),不是第二次的
        self.assertIn('没有 JSON 数组', str(ctx.exception))

    def test_classify_uses_same_repair_path(self):
        from .ai import classify_sites
        good = _json.dumps([{'i': 1, 'category': '设计', 'subcat': '素材', 'tags': []}])
        with mock.patch('nav.ai.chat', side_effect=['废话', good]):
            rows = classify_sites([{'name': 'A', 'url': 'https://a.example'}], ['设计'])
        self.assertEqual('设计', rows[0]['category'])

    def test_extract_json_array_takes_first_valid_array(self):
        from .ai import extract_json_array
        self.assertEqual([{'a': 1}], extract_json_array('前言\n```json\n[{"a":1}]\n```\n尾注 [1]'))
        self.assertEqual([{'b': 2}], extract_json_array('[不是JSON] 后面才是 [{"b":2}]'))

    def test_classify_sites_whitelist_filters_invented_tags(self):
        from .ai import classify_sites
        raw = _json.dumps([{'i': 1, 'category': '设计', 'subcat': '', 'tags': ['免费', '自造词']}])
        with mock.patch('nav.ai.chat', return_value=raw):
            rows = classify_sites([{'name': 'A', 'url': 'https://a.example'}], ['设计'], tags=['免费'])
        self.assertEqual(['免费'], rows[0]['tags'])


class ClassifyPromptTests(SimpleTestCase):
    def test_prompt_carries_categories_tags_and_rows(self):
        items = [{'name': 'Figma', 'url': 'https://figma.com', 'category': '设计',
                  'tags': ['免费']}]
        system, user = build_classify_prompts(
            items, ['设计', 'AI 工具'], {'设计': ['素材', '配色']}, ['免费', '国产'])
        self.assertIn('设计 / AI 工具', user)
        self.assertIn('- 设计:素材、配色', user)
        self.assertIn('免费、国产', user)
        self.assertIn('1 | Figma | https://figma.com | 现分类:设计 | 现标签:免费', user)
        self.assertIn('"tags"', user)
        self.assertIn('"reason"', user)          # 改动原因随分类建议一起返回
        self.assertIn('只输出 JSON 数组', system)

    def test_prompt_carries_description_context(self):
        """简介进提示词(2026-11-19):只给名字,模型容易按字面猜分类;
        带上简介(截断)才能判断它到底干什么。没有简介时明确写「无」而不是留空。"""
        items = [{'name': 'Figma', 'url': 'https://figma.com', 'category': '设计',
                  'tags': [], 'description': '在线协作设计工具'},
                 {'name': '某站', 'url': 'https://b.example', 'category': '未分类',
                  'tags': [], 'description': ''}]
        _, user = build_classify_prompts(items, ['设计'], {}, ['免费'])
        self.assertIn('简介:在线协作设计工具', user)
        self.assertIn('简介:无', user)
        # 简介过长要截断,别把整段塞进提示词里烧 token
        long_item = {'name': '长站', 'url': 'https://c.example', 'category': '未分类',
                     'tags': [], 'description': '很' * 400}
        _, user2 = build_classify_prompts([long_item], ['设计'], {}, ['免费'])
        self.assertNotIn('很' * 200, user2)

    def test_prompt_enforces_closed_tag_vocab(self):
        """标签词表封闭(2026-11-18):只能从词表选、禁止自造词、允许空数组;
        种子白名单并入词表 —— 库里一条标签都没有时模型也有固定维度可选。"""
        system, user = build_classify_prompts(
            [{'name': 'X', 'url': 'https://x.example', 'category': '未分类', 'tags': []}],
            ['设计'], {}, ['免费'])
        self.assertIn('禁止自造词', system)
        self.assertIn('宁缺毋滥', system)
        self.assertIn('空数组', user)
        # 词表 = 已有标签在前 + 种子白名单在后(去重)
        self.assertIn('免费、开源、需代理、免登录、需订阅', user)
        self.assertIn('tags 可以为空数组', user)

    def test_parse_handles_fence_and_cleans_tags(self):
        raw = ('好的,结果如下:\n```json\n[{"i": 1, "category": " AI 工具 ", '
               '"subcat": "对话", "tags": ["国产", "国产", "免费", "需要科学上网的站"], '
               '"reason": "站点能力属于对话助手"},'
               '{"i": 9, "category": "越界"},{"i": 2, "category": ""}]\n```')
        out = parse_classify_result(raw, 2)
        self.assertEqual(1, len(out))
        self.assertEqual('AI 工具', out[0]['category'])
        self.assertEqual('对话', out[0]['subcat'])
        # 去重 + 单个标签截到 10 字
        self.assertEqual(['国产', '免费', '需要科学上网的站'[:10]], out[0]['tags'])
        self.assertEqual('站点能力属于对话助手', out[0]['reason'])

    def test_parse_rejects_garbage(self):
        with self.assertRaises(ValueError):
            parse_classify_result('模型拒绝回答', 3)


class SitePromptTests(SimpleTestCase):
    """「AI 找网站」提示词契约(2026-11-18 改版)。

    人设从旧版行业导航编辑改为通用选站编辑，领域由当次场景决定；
    新增:允许少给(宁缺毋滥写进 user prompt)、sub_options 传入对齐小分类命名。"""

    def test_prompt_has_no_legacy_persona(self):
        system, user = build_site_prompts(
            '免费的设计素材站', '搜索导航', count=5,
            existing_sites=[{'name': '旧站', 'url': 'https://old.example'}],
            sub_options=['素材', '配色'])
        self.assertIn('选站编辑', system)
        self.assertIn('宁缺毋滥', system)
        self.assertIn('可以少于这个数', user)
        self.assertIn('素材、配色', user)          # sub_options 对齐命名
        self.assertIn('旧站', user)                # 去重清单还在


class ClassifyItemsTests(TestCase):
    def setUp(self):
        self.a = NavSite.objects.create(name='A', url='https://a.example', category='设计',
                                        subcat='素材', tags=['免费'])
        self.b = NavSite.objects.create(name='B', url='https://b.example', category='未分类')
        self.c = NavSite.objects.create(name='C', url='https://c.example', category='自定义')
        self.d = NavSite.objects.create(name='D', url='https://d.example', category='AI 工具')

    def _post(self, payload):
        return self.client.post(reverse('api_nav_ai_classify_items'),
                                data=_json.dumps(payload), content_type='application/json')

    def test_scope_all_and_catalog(self):
        data = self._post({'scope': 'all'}).json()
        self.assertEqual(4, data['total'])
        self.assertEqual(4, len(data['items']))
        self.assertIn('设计', data['categories'])
        self.assertIn('免费', data['tags'])          # 标签词表一起下发,前端做 datalist
        self.assertFalse(data['configured'])

    def test_scope_uncategorized_includes_custom(self):
        names = [i['name'] for i in self._post({'scope': 'uncategorized'}).json()['items']]
        self.assertEqual(['B', 'C'], names)

    def test_scope_single_category_and_limit(self):
        data = self._post({'scope': 'category', 'category': '设计', 'limit': 1}).json()
        self.assertEqual(['A'], [i['name'] for i in data['items']])
        self.assertEqual(1, data['limit'])

    def test_items_carry_old_tags_for_diff(self):
        row = [i for i in self._post({'scope': 'all'}).json()['items'] if i['name'] == 'A'][0]
        self.assertEqual(['免费'], row['tags'])
        self.assertEqual('素材', row['subcat'])


class ClassifyBatchTests(TestCase):
    def setUp(self):
        NavAiConfig.objects.create(base_url='https://api.test', api_key='k', model='m')

    def _post(self, payload):
        return self.client.post(reverse('api_nav_ai_classify_batch'),
                                data=_json.dumps(payload), content_type='application/json')

    def test_batch_returns_rows_with_tags_and_old_values(self):
        NavSite.objects.create(name='语料站', url='https://corpus.example',
                               category='AI 工具', tags=['国产'])
        fake = _json.dumps([{'i': 1, 'category': 'AI 工具', 'subcat': '对话',
                             'tags': ['国产', '免费']}])
        items = [{'id': 7, 'name': '豆包', 'url': 'https://doubao.com', 'category': '未分类',
                  'tags': ['旧标签']}]
        with mock.patch('nav.ai.chat', return_value=fake):
            data = self._post({'items': items}).json()
        self.assertEqual('ok', data['status'])
        row = data['rows'][0]
        self.assertEqual(7, row['id'])
        self.assertEqual('未分类', row['old_category'])
        self.assertEqual(['旧标签'], row['old_tags'])     # 前端靠它判断"有没有变"
        self.assertEqual('AI 工具', row['category'])
        self.assertEqual(['国产', '免费'], row['tags'])

    def test_batch_filters_tags_outside_vocabulary(self):
        fake = _json.dumps([{'i': 1, 'category': 'AI 工具', 'subcat': '对话',
                             'tags': ['免费', '模型自造词']}])
        items = [{'id': 7, 'name': '豆包', 'url': 'https://doubao.com', 'category': '未分类'}]
        with mock.patch('nav.ai.chat', return_value=fake):
            data = self._post({'items': items}).json()
        self.assertEqual(['免费'], data['rows'][0]['tags'])

    def test_batch_reports_not_configured_code(self):
        with mock.patch('nav.ai.chat', side_effect=AiNotConfigured('还没配接口')):
            resp = self._post({'items': [{'id': 1, 'name': 'x', 'url': 'https://x.example'}]})
        self.assertEqual(400, resp.status_code)
        self.assertEqual('ai_not_configured', resp.json()['code'])

    def test_batch_reports_rate_limited_and_upstream_separately(self):
        from .ai import AiRateLimited, AiUpstreamError
        items = [{'id': 1, 'name': 'x', 'url': 'https://x.example'}]
        with mock.patch('nav.ai.chat', side_effect=AiRateLimited('冷却中', retry_after=4310)):
            resp = self._post({'items': items})
        self.assertEqual(429, resp.status_code)
        self.assertEqual('ai_rate_limited', resp.json()['code'])
        self.assertEqual(4310, resp.json()['retry_after'])
        with mock.patch('nav.ai.chat', side_effect=AiUpstreamError('网关炸了', http_status=502)):
            resp = self._post({'items': items})
        self.assertEqual(502, resp.status_code)
        self.assertEqual('ai_upstream_error', resp.json()['code'])

    def test_batch_rejects_empty_items(self):
        self.assertEqual(400, self._post({'items': []}).status_code)


class ClassifyPromptModeTests(TestCase):
    """提示词模式:没有 NavAiConfig 也必须能用(用户的核心诉求)。"""

    def test_prompt_works_without_config(self):
        NavSite.objects.create(name='豆包', url='https://doubao.com', category='未分类')
        items = [{'id': 1, 'name': '豆包', 'url': 'https://doubao.com', 'category': '未分类'}]
        resp = self.client.post(reverse('api_nav_ai_classify_prompt'),
                                data=_json.dumps({'items': items}),
                                content_type='application/json')
        data = resp.json()
        self.assertEqual('ok', data['status'])
        self.assertIn('豆包', data['prompt'])
        self.assertIn('"tags"', data['prompt'])
        self.assertEqual(1, data['count'])

    def test_prompt_is_not_capped_to_one_batch(self):
        """提示词是一次性整段交给外部 AI,不该被「喂模型 40 条/批」的上限截断。

        2026-11-12 复核发现:两个接口共用 40 的清洗上限,选 60 条时提示词里只有前 40 条,
        剩下 20 条既不报错也不提示,用户以为全处理了。
        """
        items = [{'id': i, 'name': '站点%d' % i, 'url': 'https://s%d.example' % i,
                  'category': '未分类', 'subcat': '', 'tags': []} for i in range(1, 61)]
        resp = self.client.post(reverse('api_nav_ai_classify_prompt'),
                                 data=_json.dumps({'items': items}),
                                 content_type='application/json')
        data = resp.json()
        self.assertEqual(60, data['count'])
        self.assertIn('站点60', data['prompt'])

    def test_parse_endpoint_maps_pasted_reply(self):
        items = [{'id': 11, 'name': 'Figma', 'url': 'https://figma.com', 'category': '未分类'}]
        reply = ('```json\n[{"i":1,"category":"设计","subcat":"素材","tags":["免费"]}]\n```')
        resp = self.client.post(reverse('api_nav_ai_classify_parse'),
                                data=_json.dumps({'text': reply, 'items': items}),
                                content_type='application/json')
        rows = resp.json()['rows']
        self.assertEqual(11, rows[0]['id'])
        self.assertEqual(['免费'], rows[0]['tags'])
        self.assertEqual('未分类', rows[0]['old_category'])


class ClassifyApplyTests(TestCase):
    def setUp(self):
        self.site = NavSite.objects.create(name='豆包', url='https://doubao.com',
                                           category='未分类', tags=['旧'])

    def _post(self, rows):
        return self.client.post(reverse('api_nav_ai_classify_apply'),
                                data=_json.dumps({'rows': rows}), content_type='application/json')

    def test_apply_updates_category_subcat_and_tags(self):
        data = self._post([{'id': self.site.id, 'category': 'AI 工具', 'subcat': '对话',
                            'tags': ['国产', '免费']}]).json()
        self.assertEqual(1, data['updated'])
        self.site.refresh_from_db()
        self.assertEqual(('AI 工具', '对话'), (self.site.category, self.site.subcat))
        self.assertEqual(['国产', '免费'], self.site.tags)

    def test_apply_without_tags_key_keeps_tags(self):
        """前端没传 tags = 这次不动标签(兼容只改分类的调用)。"""
        self._post([{'id': self.site.id, 'category': 'AI 工具', 'subcat': ''}])
        self.site.refresh_from_db()
        self.assertEqual(['旧'], self.site.tags)

    def test_apply_skips_unchanged_rows(self):
        data = self._post([{'id': self.site.id, 'category': '未分类', 'subcat': '',
                            'tags': ['旧']}]).json()
        self.assertEqual(0, data['updated'])

    def test_apply_rejects_empty_category(self):
        self.assertEqual(400, self._post([{'id': self.site.id, 'category': ''}]).status_code)
        self.site.refresh_from_db()
        self.assertEqual('未分类', self.site.category)


class ClassifyBuiltinGuardTests(TestCase):
    """内置站点固定归「内置网站」,AI 分类既不能选中也不能改动它们。"""

    def setUp(self):
        self.builtin = NavSite.objects.create(
            name='ChatGPT', url='https://chatgpt.com', category='内置网站', is_builtin=True)
        self.custom = NavSite.objects.create(
            name='Figma', url='https://figma.com', category='设计')

    def _items(self):
        return self.client.post(reverse('api_nav_ai_classify_items'),
                                data=_json.dumps({'scope': 'all'}),
                                content_type='application/json').json()

    def test_items_exclude_builtin(self):
        data = self._items()
        self.assertEqual(1, data['total'])
        self.assertEqual([self.custom.id], [row['id'] for row in data['items']])

    def test_apply_skips_builtin(self):
        data = self.client.post(
            reverse('api_nav_ai_classify_apply'),
            data=_json.dumps({'rows': [{'id': self.builtin.id,
                                       'category': 'AI 与智能体',
                                       'subcat': '对话与工作台'}]}),
            content_type='application/json').json()
        self.assertEqual(0, data['updated'])
        self.assertEqual(1, data['skipped_builtin'])
        self.builtin.refresh_from_db()
        self.assertEqual(('内置网站', ''), (self.builtin.category, self.builtin.subcat))


class AssistPromptContractTests(SimpleTestCase):
    def test_prompt_carries_catalog_tags_and_icons(self):
        system, user = build_site_assist_prompts(
            {'name': '豆包', 'url': 'https://www.doubao.com', 'description': '字节的 AI 助手'},
            ['AI 工具', '开发工具'], {'AI 工具': ['对话', '绘图']}, ['免费', '需代理'],
            ['DB', 'GP'], want_subs=True, want_alts=True)
        self.assertIn('AI 工具', user)
        self.assertIn('对话', user)
        self.assertIn('免费', user)
        self.assertIn('DB', user)
        self.assertIn('子网页', user)
        self.assertIn('备用网址', user)
        # 同一服务的官方国内版/国外版两个入口:被要求时优先进入 alts
        self.assertIn('国内版', user)
        self.assertIn('国外版', user)
        self.assertIn('alts', user)
        self.assertIn('"tag"', user)
        self.assertIn('国内版', system)
        self.assertIn('国外版', system)
        # 分类优先复用 + 链接宁缺毋滥,都写在系统提示里
        self.assertIn('原样选一个', system)
        self.assertIn('绝不编造', system)
        self.assertIn('避开', system)

    def test_prompt_drops_links_when_not_asked(self):
        _, user = build_site_assist_prompts({'name': 'x', 'url': 'https://x.example'},
                                            ['A'], want_subs=False, want_alts=False)
        self.assertNotIn('"subs"', user)
        self.assertNotIn('"alts"', user)
        self.assertIn('子网页=不要', user)
        self.assertNotIn('国内版', user)
        self.assertNotIn('国外版', user)


class AssistParseTests(SimpleTestCase):
    def test_parse_keeps_region_entry_names(self):
        raw = ('[{"category":"AI 工具","alts":['
               '{"name":"国内版","url":"https://cn.example.com","tag":"国内"},'
               '{"name":"国外版","url":"https://global.example.com","tag":"国外"}]}]')
        d = parse_site_assist(raw)
        self.assertEqual([('国内版', 'https://cn.example.com', '国内'),
                          ('国外版', 'https://global.example.com', '国外')],
                         [(x['name'], x['url'], x.get('tag')) for x in d['alts']])

    def test_parse_cleans_and_keeps_http_links_only(self):
        raw = ('```json\n[{"category":"AI 工具","subcat":"对话","subcat2":"","new_category":false,'
               '"tags":["免费","AI 工具","免费"],"icon_text":"db",'
               '"subs":[{"name":"文档","url":"https://www.doubao.com/docs"},{"url":"ftp://nope"}],'
               '"alts":[{"name":"镜像","url":"http://mirror.example"}]}]\n```')
        d = parse_site_assist(raw)
        self.assertEqual(d['category'], 'AI 工具')
        self.assertEqual(d['icon_text'], 'DB')
        self.assertEqual(d['tags'], ['免费', 'AI 工具'])
        self.assertEqual([x['url'] for x in d['subs']], ['https://www.doubao.com/docs'])
        self.assertEqual(len(d['alts']), 1)

    def test_parse_requires_category(self):
        with self.assertRaises(ValueError):
            parse_site_assist('[{"tags": [], "icon_text": "A"}]')

    def test_clean_links_caps_and_dedupes(self):
        rows = [{'url': 'https://a.example/%d' % i} for i in range(8)]
        rows.append({'url': 'https://a.example/0'})
        out = _clean_assist_links(rows, 3)
        self.assertEqual(len(out), 3)
        self.assertEqual(out[0]['url'], 'https://a.example/0')


class AssistApiTests(TestCase):
    def setUp(self):
        NavCategory.objects.create(name='AI 工具')
        NavSite.objects.create(name='已有站', url='https://a.example', category='AI 工具',
                               icon_text='AB')

    def _post(self, payload):
        return self.client.post(reverse('api_nav_ai_suggest'),
                                data=json.dumps(payload), content_type='application/json')

    def test_unconfigured_returns_clear_code(self):
        NavAiConfig.objects.all().delete()
        r = self._post({'name': '豆包', 'url': 'https://www.doubao.com'})
        self.assertEqual(r.status_code, 400)
        body = r.json()
        self.assertEqual(body['code'], 'ai_not_configured')
        self.assertIn('AI 接口', body['message'])

    def test_returns_suggestion_from_pipeline(self):
        cfg = NavAiConfig.get_solo()
        cfg.base_url, cfg.model = 'http://127.0.0.1:9999/v1', 'test-model'
        cfg.save()
        fake = {'category': 'AI 工具', 'subcat': '对话', 'subcat2': '', 'new_category': False,
                'reason': '', 'tags': ['免费'], 'icon_text': 'DB',
                'subs': [{'name': '文档', 'url': 'https://www.doubao.com/docs'}], 'alts': []}
        with patch('nav.views_nav_ai.ai_pipeline.assist_site', return_value=fake) as m:
            r = self._post({'name': '豆包', 'url': 'https://www.doubao.com',
                            'want_subs': True, 'want_alts': False})
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertEqual(body['status'], 'ok')
        self.assertEqual(body['suggestion']['icon_text'], 'DB')
        self.assertEqual(body['suggestion']['subs'][0]['url'], 'https://www.doubao.com/docs')
        # 传给 pipeline 的 icon_used 必须带上库里已占用的字母,供模型避让
        self.assertIn('AB', m.call_args[0][4])

    def test_bad_model_answer_returns_human_message(self):
        cfg = NavAiConfig.get_solo()
        cfg.base_url, cfg.model = 'http://127.0.0.1:9999/v1', 'test-model'
        cfg.save()
        with patch('nav.views_nav_ai.ai_pipeline.assist_site', side_effect=RuntimeError('timeout')):
            r = self._post({'name': '豆包', 'url': 'https://www.doubao.com'})
        self.assertEqual(r.status_code, 502)
        self.assertIn('AI 这次没给出可用的推荐', r.json()['message'])

    def test_blank_name_and_url_is_rejected(self):
        cfg = NavAiConfig.get_solo()
        cfg.base_url, cfg.model = 'http://127.0.0.1:9999/v1', 'test-model'
        cfg.save()
        r = self._post({'name': '  ', 'url': ''})
        self.assertEqual(r.status_code, 400)
        self.assertIn('名称或网址', r.json()['message'])


class SiteAssistRegionLinkUiTests(SimpleTestCase):
    """添加站点 UI:AI 入口开关移出折叠区、显式说明国内外入口，并自动给主站去重。"""

    def test_owner_and_guest_forms_expose_region_links(self):
        owner_js = nav_text('static/js/nav-sites.js')
        guest_js = nav_text('static/js/nav-guest-manage.js')
        for js in (owner_js, guest_js):
            self.assertIn('顺带生成子页/备用/国内外入口', js)
            self.assertIn('国内版/国外版', js)
        # 主人端:AI 推荐写备用前先按主站/已有备用去重，不再清空手工条目
        done = slice_between(owner_js, "if (sug.alts && sug.alts.length) {",
                             "var extra = sug.new_category")
        self.assertIn('sfAltHas($form, x.url)', done)
        self.assertNotIn(".f-altrows').empty()", done)
        self.assertIn("notes.push(T('gm.note_alt', { n: addedAlts }, '入口/备用 {n}'))", done)
        # 迁移新地址提示不能依赖 linktest.js 懒加载后才有的全局,否则智能识别时抛 ReferenceError
        self.assertIn("typeof LT_REASON_LABELS !== 'undefined'", owner_js)
        # 访客端:同一套去重规则
        gdone = slice_between(guest_js, 'var addedAlts = 0;', 'st.textContent = notes.length')
        self.assertIn("ngeHasLink(pane, 'alt', a.url)", gdone)
        self.assertNotIn("notes.push('备用 '", gdone)
        self.assertIn("notes.push(T('gm.note_alt', { n: addedAlts }, '入口/备用 {n}'))", gdone)

class AiEntryVisibilityTests(TestCase):
    """未配置 AI:独立入口保留并标「未配置」，弹窗默认摊开无 API 手动模式；配置后徽章消失、手动模式收起。"""

    def test_unconfigured_keeps_entries_with_badge_and_manual_open(self):
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        self.assertIn('data-on-click="navAiOpen"', html)
        self.assertIn('data-on-click="navAiClassifyOpen"', html)
        self.assertIn('data-ai-badge', html)
        self.assertIn('未配置</span>', html)
        self.assertIn('"aiConfigured": false', html)
        self.assertIn('id="navAiManual" class="mt-2"', html)
        self.assertIn('id="nacManual" class="mt-2"', html)

    def test_configured_clears_badge_and_collapses_manual(self):
        NavAiConfig.objects.update_or_create(
            pk=1, defaults={'base_url': 'https://api.example.com/v1', 'model': 'demo'})
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        self.assertNotIn('未配置</span>', html)
        self.assertIn('"aiConfigured": true', html)
        self.assertIn('id="navAiManual" class="d-none mt-2"', html)
        self.assertIn('id="nacManual" class="d-none mt-2"', html)

    def test_inline_enhancements_follow_configured_flag(self):
        search_js = static_text('js/nav-search.js')
        self.assertIn("NAV_SITE_URLS.aiConfigured", search_js)
        sites_js = static_text('js/nav-sites.js')
        self.assertIn("sf-ai-row", sites_js)
        self.assertIn("$pane.find('.sf-ai-row').addClass('d-none')", sites_js)
        pet_js = static_text('js/pet.js')
        self.assertIn("[data-ai-badge]", pet_js)



class AssistDescriptionTests(SimpleTestCase):
    """2026-12-26：录入助手顺带给一句浓缩中文简介。"""

    def test_prompt_asks_for_concise_description(self):
        system, user = build_site_assist_prompts(
            {'name': '豆包', 'url': 'https://www.doubao.com'}, ['AI 工具'])
        self.assertIn('description', user)
        self.assertIn('20 字', system)
        self.assertIn('简介', user)
        self.assertIn('需要你给:分类(大类/二级/三级),标签,图标文字,简介', user)

    def test_parse_description_cleans_and_truncates(self):
        d = parse_site_assist('[{"category":"AI 工具","description":"  字节的 AI 助手\\n 支持写作与对话  "}]')
        self.assertEqual('字节的 AI 助手 支持写作与对话', d['description'])
        long = parse_site_assist('[{"category":"AI 工具","description":"' + '长' * 120 + '"}]')
        self.assertEqual(80, len(long['description']))

    def test_parse_missing_description_defaults_empty(self):
        d = parse_site_assist('[{"category":"AI 工具"}]')
        self.assertEqual('', d['description'])


class SearchSitesPromptParseTests(SimpleTestCase):
    """2026-12-26：站内语义捞站的提示词与解析。"""

    def test_prompt_lists_catalog_and_forbids_fabrication(self):
        from .ai import build_search_sites_prompts
        system, user = build_search_sites_prompts('抠图', [
            {'id': 12, 'name': 'Remove.bg', 'url': 'https://remove.bg', 'category': '设计',
             'subcat': '图片', 'tags': ['抠图'], 'description': '在线去背景'},
        ])
        self.assertIn('抠图', user)
        self.assertIn('[12] Remove.bg', user)
        self.assertIn('在线去背景', user)
        self.assertIn('绝不编造', system)
        self.assertIn('最多选 8 个', system)

    def test_parse_empty_valid_ids_rejects_all(self):
        from .ai import parse_search_sites
        raw = '[{"id": 1, "reason": "ok"}]'
        self.assertEqual([], parse_search_sites(raw, valid_ids=set()))
        self.assertEqual([], parse_search_sites(raw, valid_ids=[]))
        self.assertEqual([{'id': 1, 'reason': 'ok'}], parse_search_sites(raw))

    def test_parse_filters_unknown_dedupes_and_caps(self):
        from .ai import parse_search_sites
        raw = json.dumps(
            [{'id': 2, 'reason': ' 用途匹配 '}, {'id': 99, 'reason': '不在清单'}, {'id': 2, 'reason': '重复'}]
            + [{'id': i, 'reason': 'r%d' % i} for i in range(10, 30)])
        out = parse_search_sites(raw, valid_ids=[2] + list(range(10, 30)))
        self.assertEqual(8, len(out))
        self.assertEqual(2, out[0]['id'])
        self.assertEqual('用途匹配', out[0]['reason'])
        self.assertEqual([2] + list(range(10, 17)), [x['id'] for x in out])

    def test_parse_ignores_garbage_items(self):
        from .ai import parse_search_sites
        out = parse_search_sites('[{"id":"x"}, null, {"id": 3, "reason": "ok"}]', valid_ids=[3])
        self.assertEqual([{'id': 3, 'reason': 'ok'}], out)


class AiSearchApiTests(TestCase):
    """POST /api/nav/ai/search/：字面 0 命中时从自己的库里按意图挑站。"""

    def setUp(self):
        self.site1 = NavSite.objects.create(name='Remove.bg', url='https://remove.bg',
                                            category='设计', subcat='图片',
                                            description='在线抠图去背景', tags=['抠图'])
        self.site2 = NavSite.objects.create(name='相册', url='https://photos.example',
                                            category='生活', description='存照片')
        self.archived = NavSite.objects.create(name='已休眠', url='https://sleep.example',
                                               category='设计', archived_at=__import__('django.utils.timezone', fromlist=['now']).now())

    def _post(self, payload):
        return self.client.post(reverse('api_nav_ai_search'), data=json.dumps(payload),
                                content_type='application/json')

    def test_requires_post(self):
        self.assertEqual(405, self.client.get(reverse('api_nav_ai_search')).status_code)

    def test_unconfigured_returns_code(self):
        NavAiConfig.objects.all().delete()
        r = self._post({'query': '抠图'})
        self.assertEqual(400, r.status_code)
        self.assertEqual('ai_not_configured', r.json()['code'])

    def test_blank_query_rejected(self):
        cfg = NavAiConfig.get_solo()
        cfg.base_url, cfg.model = 'http://127.0.0.1:9999/v1', 'test-model'
        cfg.save()
        self.assertEqual(400, self._post({'query': '  '}).status_code)

    def test_returns_matched_sites_and_drops_archived_or_unknown(self):
        cfg = NavAiConfig.get_solo()
        cfg.base_url, cfg.model = 'http://127.0.0.1:9999/v1', 'test-model'
        cfg.save()
        picks = [{'id': self.site1.id, 'reason': '在线去背景工具'},
                 {'id': self.site2.id, 'reason': '虽然无关也被模型选了'},
                 {'id': self.archived.id, 'reason': '休眠不在候选里'}]
        with patch('nav.views_nav_ai.ai_pipeline.search_sites', return_value=picks) as m:
            r = self._post({'query': '抠图'})
        self.assertEqual(200, r.status_code)
        body = r.json()
        self.assertEqual('ok', body['status'])
        self.assertEqual('抠图', body['query'])
        self.assertEqual([self.site1.id, self.site2.id], [x['id'] for x in body['results']])
        self.assertEqual('在线去背景工具', body['results'][0]['reason'])
        self.assertEqual('https://remove.bg', body['results'][0]['url'])
        self.assertEqual('在线抠图去背景', body['results'][0]['description'])
        # 传给 AI 的候选清单不含休眠站
        passed = m.call_args[0][1]
        passed_ids = {row['id'] for row in passed}
        self.assertIn(self.site1.id, passed_ids)
        self.assertNotIn(self.archived.id, passed_ids)
        self.assertEqual('抠图', m.call_args[0][0])

    def test_upstream_failure_returns_human_502(self):
        cfg = NavAiConfig.get_solo()
        cfg.base_url, cfg.model = 'http://127.0.0.1:9999/v1', 'test-model'
        cfg.save()
        with patch('nav.views_nav_ai.ai_pipeline.search_sites', side_effect=RuntimeError('timeout')):
            r = self._post({'query': '抠图'})
        self.assertEqual(502, r.status_code)
        self.assertIn('AI 这次没能完成站内查找', r.json()['message'])


class AiActionCooldownTests(TestCase):
    """2026-12-28:语义找站/录入推荐/生成候选加服务端短冷却(3 秒),防误连点或脚本空转烧上游配额。"""

    def setUp(self):
        from .models import NavRateLimit
        NavRateLimit.objects.filter(key__startswith='ai:').delete()
        self.cfg = NavAiConfig.get_solo()
        self.cfg.base_url, self.cfg.model, self.cfg.api_key = 'http://127.0.0.1:9999/v1', 'test-model', 'k'
        self.cfg.save()
        self.site = NavSite.objects.create(name='Remove.bg', url='https://remove.bg',
                                           category='设计', description='在线抠图')

    def _post(self, name, payload):
        return self.client.post(reverse(name), data=json.dumps(payload),
                                content_type='application/json')

    def test_search_cooldown_blocks_second_call_then_recovers(self):
        from .models import NavRateLimit
        with patch('nav.views_nav_ai.ai_pipeline.search_sites', return_value=[]) as m:
            first = self._post('api_nav_ai_search', {'query': '抠图'})
            second = self._post('api_nav_ai_search', {'query': '去背景'})
        self.assertEqual(200, first.status_code)
        self.assertEqual(429, second.status_code)
        body = second.json()
        self.assertEqual('ai_cooldown', body['code'])
        self.assertIn('秒后再试', body['message'])
        self.assertGreaterEqual(body['retry_after'], 1)
        self.assertEqual(1, m.call_count)          # 被冷却挡住的那次不能打到上游
        row = NavRateLimit.objects.get(key='ai:search')
        self.assertEqual(1, len(row.hits))
        row.hits = [time.time() - 60]
        row.save(update_fields=['hits'])
        with patch('nav.views_nav_ai.ai_pipeline.search_sites', return_value=[]):
            third = self._post('api_nav_ai_search', {'query': '抠图'})
        self.assertEqual(200, third.status_code)

    def test_invalid_request_does_not_consume_cooldown(self):
        self.assertEqual(400, self._post('api_nav_ai_search', {'query': '  '}).status_code)
        self.assertEqual(400, self._post('api_nav_ai_search', {'query': '  '}).status_code)
        with patch('nav.views_nav_ai.ai_pipeline.search_sites', return_value=[]):
            self.assertEqual(200, self._post('api_nav_ai_search', {'query': '抠图'}).status_code)

    def test_generate_and_suggest_have_independent_cooldowns(self):
        fake = json.dumps([{'name': '新站', 'url': 'https://newsite.com', 'description': 'x', 'subcat': ''}])
        with patch('nav.ai.chat', return_value=fake):
            self.assertEqual(200, self._post('api_nav_ai_generate',
                                             {'category': '设计', 'scene': '设计素材站', 'count': 1}).status_code)
            blocked = self._post('api_nav_ai_generate',
                                 {'category': '设计', 'scene': '设计素材站', 'count': 1})
        self.assertEqual(429, blocked.status_code)
        self.assertEqual('ai_cooldown', blocked.json()['code'])
        suggestion = {'category': '设计', 'subcat': '', 'subcat2': '', 'new_category': False,
                      'reason': '', 'tags': [], 'icon_text': 'R', 'description': '', 'subs': [], 'alts': []}
        with patch('nav.views_nav_ai.ai_pipeline.assist_site', return_value=suggestion) as m:
            first = self._post('api_nav_ai_suggest', {'name': 'Remove.bg', 'url': 'https://remove.bg'})
            second = self._post('api_nav_ai_suggest', {'name': 'Remove.bg', 'url': 'https://remove.bg'})
        self.assertEqual(200, first.status_code)
        self.assertEqual(429, second.status_code)
        self.assertEqual('ai_cooldown', second.json()['code'])
        self.assertEqual(1, m.call_count)


class PromptTextSanitizeTests(SimpleTestCase):
    """进提示词的站点文本要清掉控制/不可见字符并截断,避免隐形字符干扰或超长字段撑爆上下文。"""

    def test_search_prompt_strips_control_and_invisible_chars(self):
        from .ai import build_search_sites_prompts
        _, user_prompt = build_search_sites_prompts('抠图', [{
            'id': 1, 'name': 'A\x00B\u202e', 'url': 'https://a.example',
            'category': '设\x07计', 'subcat': '', 'description': 'x\x00y\n\t z' + '长' * 300,
            'tags': ['标\x01签', ''],
        }])
        self.assertNotIn('\x00', user_prompt)
        self.assertNotIn('\x07', user_prompt)
        self.assertNotIn('\u202e', user_prompt)
        self.assertIn('[1] A B | https://a.example | 设 计', user_prompt)
        self.assertIn('标签:标 签', user_prompt)
        self.assertIn('简介:x y z' + '长' * 95, user_prompt)
        self.assertNotIn('长' * 96, user_prompt)

    def test_classify_and_assist_prompts_clean_description(self):
        from .ai import build_classify_prompts, build_site_assist_prompts
        _, cp = build_classify_prompts([{'name': 'N', 'url': 'https://n.example',
                                         'category': '未分类', 'tags': [],
                                         'description': '好\x00用'}], ['工具'], {}, [])
        self.assertNotIn('\x00', cp)
        self.assertIn('简介:好 用', cp)
        _, ap = build_site_assist_prompts({'name': 'N', 'url': 'https://n.example',
                                           'description': '简\x01介'}, ['工具'], {}, [], [])
        self.assertNotIn('\x01', ap)
        self.assertIn('简介:简 介', ap)


class SmartSearchAndAssistUiContractTests(SimpleTestCase):
    """2026-12-26：站内语义搜索入口、AI 自动推荐、紧凑头部、智能折叠、桌宠 AI 按需加载。"""

    def test_ai_search_frontend_entry(self):
        js = nav_text('static/js/nav-search.js')
        for frag in ('aiLibraryAvailable', 'NAV_SITE_URLS.aiSearch', 'data-ai-library-search',
                     'data-ai-result', 'renderAiLibraryResults', 'X-CSRFToken',
                     '会把站点清单发给 AI 接口', '会把站点的名称、网址、分类、标签和简介发送到'):
            self.assertIn(frag, js, frag)

    def test_ai_assist_description_and_auto_trigger(self):
        js = nav_text('static/js/nav-sites.js')
        for frag in ('function applyAiSuggestion', 'function maybeAutoAiSuggest',
                     'aiAutoUrl', 'metaDesc', 'sug.description', 'AI 自动推荐中'):
            self.assertIn(frag, js, frag)
        # 只有新建（editingId 为空）才自动推荐，编辑已有站点不能自动改分类
        self.assertIn('if (window.NAV_GUEST_MODE || editingId) return;', js)
        # 自动推荐不覆盖用户已填的分类
        self.assertIn("(!auto || !($cat.val() || '').trim())", js)

    def test_guest_ai_assist_description_and_auto_trigger(self):
        # 访客本机 AI 的录入建议与主人端同口径：也推一句浓缩简介，抓取后自动触发一次且不覆盖手填
        gai = nav_text('static/js/nav-guest-ai.js')
        self.assertIn('description(一句 ≤20 字精炼中文简介)', gai)
        self.assertIn('description: String(d.description || \'\')', gai)
        gm = nav_text('static/js/nav-guest-manage.js')
        self.assertIn('data-row', nav_text('static/js/nav-search.js'))
        self.assertIn('navRefreshSiteStats', nav_text('static/js/stars-filter.js'))
        self.assertIn('navRefreshSiteStats(wrap)', nav_text('static/js/stars-filter.js'))
        self.assertNotIn('navRefreshSiteStats(wrap)', nav_text('static/js/find-ai.js'))
        ns = nav_text('static/js/nav-sites.js')
        self.assertIn('hasPrefIcon', ns)
        self.assertIn('if (!auto || !cur.length)', ns)
        gm = nav_text('static/js/nav-guest-manage.js')
        self.assertIn('var hasIcon', gm)
        self.assertIn('if (!auto || !cur.length)', gm)
        for frag in ('function maybeAutoAiSuggest', 'pane.dataset.aiAutoUrl', 'pane.dataset.metaDesc',
                     'sug.description', "(!auto || !(catEl.value || '').trim())",
                     'AI 自动推荐中'):
            self.assertIn(frag, gm, frag)
        self.assertIn('maybeAutoAiSuggest(pane);', gm)

    def test_compact_header_switch_and_css(self):
        html = nav_text('templates/nav/nav_sites.html')
        self.assertIn('id="setCompactHeader"', html)
        self.assertIn('appearance.compact-header', html)
        theme = nav_text('static/js/theme.js')
        self.assertIn('navCompactHeader', theme)
        self.assertIn("classList.toggle('nav-compact-head'", theme)
        css = nav_text('static/css/nav-sites.css')
        for frag in ('body.nav-compact-head .nav-greet', 'body.nav-compact-head .nav-greet__time',
                     'body.nav-compact-head #navQuickRow.mb-4'):
            self.assertIn(frag, css, frag)

    def test_smart_fold_switches_and_js(self):
        gear = nav_text('templates/nav/partials/toc_gear.html')
        self.assertIn('id="tocGearAutoCold"', gear)
        self.assertIn('id="tocGearAccordion"', gear)
        sf = nav_text('static/js/stars-filter.js')
        for frag in ('navAutoCollapseCold', 'navAccordionMode', 'navColdExpanded',
                     'function catIsCold', 'function navApplySearchFold',
                     'search-hit-folded', 'nav-search-fold-tip', 'data-last-click'):
            self.assertIn(frag, sf, frag)
        css = nav_text('static/css/nav-sites.css')
        self.assertIn('.nav-hub.searching .nav-cat.search-hit-folded:not(.search-force-open) > .cat-body', css)
        self.assertIn('.nav-hub.searching .nav-search-fold-tip', css)

    def test_frecency_consumed_by_frontend_sort(self):
        sf = nav_text('static/js/stars-filter.js')
        self.assertIn('Number(this.getAttribute(\'data-usage\'))', sf)
        self.assertIn('b.usage - a.usage', sf)
        self.assertIn('(ib.usage - ia.usage)', sf)
        # 点击埋点前移到首屏 stars-filter.js:本地即时回写 usage / lastClick 的断言落在新宿主
        self.assertIn('wrap.dataset.clicks', sf)
        self.assertIn('wrap.dataset.usage', sf)
        self.assertIn('wrap.dataset.lastClick', sf)
        find_ai = nav_text('static/js/find-ai.js')
        self.assertNotIn('wrap.dataset.clicks', find_ai)
        self.assertNotIn('wrap.dataset.usage', find_ai)
        self.assertNotIn('wrap.dataset.lastClick', find_ai)

    def test_pet_ai_lazy_loaded_not_in_initial_chain(self):
        html = nav_text('templates/nav/nav_sites.html')
        self.assertIn("['pet-core', 'pet-wxchip', 'pet']", html)
        self.assertIn('window.navLoadPetAi', html)
        self.assertIn('window.navPetAiReady', html)
        self.assertIn("base + 'pet-ai.js' + v", html)
        core = nav_text('static/js/pet-core.js')
        for frag in ('window.navPetBootModules', 'function navPetAiOpen', 'petBootedModules',
                     "navLoadPetAi(function() { petPersonaLoad(); })"):
            self.assertIn(frag, core, frag)
        self.assertNotIn("if (window.petAiChatOpen) window.petAiChatOpen();", core)
        ns = nav_text('static/js/nav-sites.js')
        self.assertIn("act === 'petAiOpen'", ns)
        self.assertIn('window.navLoadPetAi(function()', ns)
