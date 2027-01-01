# nav/tests_nav_batch6.py
"""第六批回归：私有书签库 RAG 问答（私用备注默认不外发，显式授权才附带）。"""
import json
from pathlib import Path
from unittest import mock

from django.test import TestCase
from django.urls import reverse
from django.utils import timezone

from . import ai_rag, ai_replace, ai_spec
from .models import NavAiConfig, NavSite

NAV_DIR = Path(__file__).resolve().parent
NOTE_SECRET = '私用年终奖预算备注XYZ'
NOTE_DESIGN = '只在内网项目使用'


class RagRetrievePrivacyTests(TestCase):
    def setUp(self):
        self.a = NavSite.objects.create(
            name='剪贴板工具', url='https://a.example.com', category='工具', subcat='效率',
            tags=['复制', '文本'], description='文本复制与剪贴板管理', note=NOTE_SECRET)
        self.b = NavSite.objects.create(
            name='设计灵感', url='https://b.example.com', category='设计', subcat='素材',
            tags=['渐变', '海报'], description='渐变色卡和海报灵感', note=NOTE_DESIGN)
        self.arch = NavSite.objects.create(
            name='旧站', url='https://c.example.com', category='归档', description='已归档站点',
            note='归档秘密切勿外发', archived_at=timezone.now())

    def test_default_retrieval_never_reads_notes(self):
        got = ai_rag.rag_retrieve('渐变 海报')
        self.assertTrue(got['results'])
        ids = [r['site']['id'] for r in got['results']]
        self.assertIn(self.b.id, ids)
        for r in got['results']:
            self.assertNotIn('note', r['site'])
        msgs = ai_rag.build_rag_messages('渐变 海报', got['results'], include_notes=False)
        joined = '\n'.join(m['content'] for m in msgs)
        self.assertNotIn(NOTE_DESIGN, joined)
        self.assertNotIn(NOTE_SECRET, joined)

    def test_note_only_match_requires_explicit_authorization(self):
        denied = ai_rag.rag_retrieve('年终奖预算备注XYZ', include_notes=False)
        all_ids = [r['site']['id'] for r in denied['results']]
        self.assertNotIn(self.a.id, all_ids)

        allowed = ai_rag.rag_retrieve('年终奖预算备注XYZ', include_notes=True)
        allowed_ids = [r['site']['id'] for r in allowed['results']]
        self.assertIn(self.a.id, allowed_ids)
        hit = next(r for r in allowed['results'] if r['site']['id'] == self.a.id)
        self.assertEqual('备注匹配', hit['reason'])
        self.assertEqual(NOTE_SECRET, hit['site']['note'])

    def test_archived_site_note_never_retrieved_even_when_authorized(self):
        got = ai_rag.rag_retrieve('归档秘密切勿外发', include_notes=True)
        self.assertNotIn(self.arch.id, [r['site']['id'] for r in got['results']])

    def test_build_messages_redacts_note_when_not_authorized(self):
        results = [{'site': {'id': self.b.id, 'name': '设计灵感', 'url': 'https://b.example.com',
                             'category': '设计', 'subcat': '素材', 'tags': ['渐变'],
                             'description': '渐变色卡', 'note': NOTE_DESIGN},
                    'score': 0.9, 'reason': '名称匹配'}]
        msgs = ai_rag.build_rag_messages('设计灵感', results, include_notes=False)
        self.assertNotIn(NOTE_DESIGN, msgs[1]['content'])
        self.assertNotIn('私用备注', msgs[1]['content'])
        msgs2 = ai_rag.build_rag_messages('设计灵感', results, include_notes=True)
        self.assertIn(NOTE_DESIGN, msgs2[1]['content'])
        self.assertIn('私用备注', msgs2[1]['content'])

    def test_answer_without_results_skips_ai_call(self):
        with mock.patch('nav.ai_rag.ai_pipeline.chat') as mocked:
            result = ai_rag.answer_question('完全不存在的东西zzz', include_notes=False)
        mocked.assert_not_called()
        self.assertTrue(result['empty'])
        self.assertEqual([], result['sources'])
        self.assertIn('没有在书签库里找到', result['answer'])

    def test_answer_default_does_not_send_note_and_omits_in_sources(self):
        captured = {}

        def fake_chat(messages, **kw):
            captured['messages'] = messages
            captured['task'] = kw.get('task')
            kw['meta_out']['model'] = 'mock-fast'
            kw['meta_out']['elapsed_ms'] = 42
            return '推荐看 [1] 设计灵感。'

        with mock.patch('nav.ai_rag.ai_pipeline.chat', side_effect=fake_chat):
            result = ai_rag.answer_question('渐变 海报', include_notes=False)
        self.assertEqual('rag', captured['task'])
        self.assertNotIn(NOTE_DESIGN, captured['messages'][1]['content'])
        self.assertNotIn(NOTE_SECRET, captured['messages'][1]['content'])
        self.assertFalse(result['include_notes'])
        self.assertTrue(result['sources'])
        for s in result['sources']:
            self.assertNotIn('note', s)
        self.assertEqual('mock-fast', result['model'])
        self.assertEqual(42, result['elapsed_ms'])

    def test_answer_with_authorization_sends_note_and_returns_it(self):
        captured = {}

        def fake_chat(messages, **kw):
            captured['messages'] = messages
            return '备注里写了内网项目。'

        with mock.patch('nav.ai_rag.ai_pipeline.chat', side_effect=fake_chat):
            result = ai_rag.answer_question('设计灵感', include_notes=True)
        self.assertIn(NOTE_DESIGN, captured['messages'][1]['content'])
        self.assertTrue(result['include_notes'])
        src = next(s for s in result['sources'] if s['id'] == self.b.id)
        self.assertEqual(NOTE_DESIGN, src['note'])

    def test_spec_has_rag_prompt_and_task(self):
        spec = ai_spec.spec_for_client()
        self.assertIn('rag_system', spec['prompts'])
        self.assertIn('不要编造', spec['prompts']['rag_system'])
        task = ai_spec.tasks()['rag']
        self.assertEqual('fast', task['route'])
        self.assertFalse(task['structured'])


class RagApiTests(TestCase):
    def setUp(self):
        self.url = reverse('api_nav_ai_rag')
        self.site = NavSite.objects.create(
            name='设计灵感', url='https://b.example.com', category='设计', subcat='素材',
            tags=['渐变'], description='渐变色卡和海报灵感', note=NOTE_DESIGN)
        NavAiConfig.objects.update_or_create(
            pk=1, defaults={'base_url': 'https://api.example.com/v1', 'model': 'mock-model'})

    def _post(self, payload):
        return self.client.post(self.url, data=json.dumps(payload), content_type='application/json')

    def test_empty_query_rejected(self):
        resp = self._post({'query': '   '})
        self.assertEqual(400, resp.status_code)
        self.assertIn('问题', resp.json()['message'])

    def test_unconfigured_returns_400(self):
        NavAiConfig.objects.all().delete()
        resp = self._post({'query': '设计灵感'})
        self.assertEqual(400, resp.status_code)
        self.assertEqual('ai_not_configured', resp.json()['code'])

    def test_success_default_excludes_notes(self):
        captured = {}

        def fake_chat(messages, **kw):
            captured['messages'] = messages
            kw['meta_out']['model'] = 'mock-model'
            return '看 [1] 设计灵感。'

        with mock.patch('nav.views_nav_ai._ai_cooldown_response', return_value=None), \
                mock.patch('nav.ai_rag.ai_pipeline.chat', side_effect=fake_chat):
            resp = self._post({'query': '渐变 海报'})
        self.assertEqual(200, resp.status_code, resp.content[:300])
        data = resp.json()
        self.assertEqual('ok', data['status'])
        self.assertEqual('看 [1] 设计灵感。', data['answer'])
        self.assertFalse(data['include_notes'])
        self.assertTrue(data['sources'])
        self.assertNotIn(NOTE_DESIGN, captured['messages'][1]['content'])
        for s in data['sources']:
            self.assertNotIn('note', s)

    def test_success_with_authorized_notes(self):
        captured = {}

        def fake_chat(messages, **kw):
            captured['messages'] = messages
            return '备注说只在内网使用。'

        with mock.patch('nav.views_nav_ai._ai_cooldown_response', return_value=None), \
                mock.patch('nav.ai_rag.ai_pipeline.chat', side_effect=fake_chat):
            resp = self._post({'query': '设计灵感', 'include_notes': True})
        self.assertEqual(200, resp.status_code)
        data = resp.json()
        self.assertTrue(data['include_notes'])
        self.assertIn(NOTE_DESIGN, captured['messages'][1]['content'])
        self.assertEqual(NOTE_DESIGN, data['sources'][0]['note'])

    def test_string_truthy_include_notes_is_not_authorization(self):
        captured = {}

        def fake_chat(messages, **kw):
            captured['messages'] = messages
            return '看 [1]。'

        with mock.patch('nav.views_nav_ai._ai_cooldown_response', return_value=None), \
                mock.patch('nav.ai_rag.ai_pipeline.chat', side_effect=fake_chat):
            for bad in ('true', '1', 1, ['true']):
                resp = self._post({'query': '设计灵感', 'include_notes': bad})
                self.assertEqual(200, resp.status_code)
                self.assertFalse(resp.json()['include_notes'])
        self.assertNotIn(NOTE_DESIGN, captured['messages'][1]['content'])

    def test_upstream_error_returns_502(self):
        with mock.patch('nav.views_nav_ai._ai_cooldown_response', return_value=None), \
                mock.patch('nav.ai_rag.ai_pipeline.chat',
                           side_effect=Exception('upstream boom')):
            resp = self._post({'query': '设计灵感'})
        self.assertEqual(502, resp.status_code)
        self.assertEqual('error', resp.json()['status'])

    def test_method_not_allowed(self):
        self.assertEqual(405, self.client.get(self.url).status_code)


class RagFrontendContractTests(TestCase):
    def test_owner_page_has_rag_ui_guest_does_not(self):
        owner = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        for token in ('navRagModal', 'navRagQuery', 'navRagNotes', 'navRagAsk',
                      'navRagStatus', 'navRagAnswer', 'navRagSources',
                      'navRagUrls', 'js/nav-rag.js', reverse('api_nav_ai_rag')):
            self.assertIn(token, owner)
        self.assertGreaterEqual(owner.count('data-on-click="navRagOpen"'), 2)
        self.assertIn('私用备注不会发给 AI', owner)
        # 访客页不渲染主人问答弹窗、入口与脚本
        with mock.patch('config.middleware.public_gate', return_value={'enabled': False}):
            guest = self.client.get(reverse('nav_guest')).content.decode('utf-8')
        for token in ('id="navRagModal"', 'navRagUrls', 'js/nav-rag.js',
                      'data-on-click="navRagOpen"', reverse('api_nav_ai_rag')):
            self.assertNotIn(token, guest)

    def test_rag_js_privacy_contract(self):
        js = (NAV_DIR / 'static' / 'js' / 'nav-rag.js').read_text(encoding='utf-8')
        for token in ('include_notes', 'X-CSRFToken', 'navRagModal', 'navRagOpen',
                      '__navRagPending', '备注未发送给 AI'):
            self.assertIn(token, js)
        sites_js = (NAV_DIR / 'static' / 'js' / 'nav-sites.js').read_text(encoding='utf-8')
        self.assertIn('__navRagPending', sites_js)
        cmd_js = (NAV_DIR / 'static' / 'js' / 'nav-cmd.js').read_text(encoding='utf-8')
        self.assertIn("id: 'rag'", cmd_js)

    def test_css_uses_radius_tokens(self):
        css = (NAV_DIR / 'static' / 'css' / 'nav-sites.css').read_text(encoding='utf-8')
        chunk = css.split('私有书签库问答')[-1]
        self.assertIn('--nav-r-sm', chunk)
        self.assertNotIn('border-radius: 8px', chunk)


class ReplaceCandidateTests(TestCase):
    def test_parse_filters_scheme_original_duplicates_and_caps_three(self):
        raw = json.dumps({'candidates': [
            {'url': 'https://old.example.com/', 'name': '原站', 'reason': '不该出现'},
            {'url': 'javascript:alert(1)', 'name': '坏'},
            {'url': 'ftp://x.example.com/a', 'name': '坏2'},
            {'url': 'https://new.example.com/path', 'name': '新站', 'reason': ' 新域名 '},
            {'url': 'https://NEW.example.com/path/', 'name': '重复'},
            {'url': 'https://b.example.com', 'name': 'B'},
            {'url': 'https://c.example.com', 'name': 'C'},
            {'url': 'https://d.example.com', 'name': 'D'},
        ]}, ensure_ascii=False)
        out = ai_replace.parse_candidates(raw, 'https://old.example.com')
        self.assertEqual(3, len(out))
        self.assertEqual('https://new.example.com/path', out[0]['url'])
        self.assertEqual('新站', out[0]['name'])
        self.assertEqual('新域名', out[0]['reason'])
        self.assertEqual(['https://new.example.com/path', 'https://b.example.com',
                          'https://c.example.com'], [c['url'] for c in out])

    def test_parse_accepts_list_and_rejects_garbage(self):
        out = ai_replace.parse_candidates('[{"url":"https://ok.example.com"}]')
        self.assertEqual(1, len(out))
        with self.assertRaises(ValueError):
            ai_replace.parse_candidates('完全不是 JSON')

    def test_suggest_prompt_never_contains_note(self):
        captured = {}

        def fake_chat_json(messages, parse, **kw):
            captured['messages'] = messages
            captured['task'] = kw.get('task')
            kw['meta_out']['model'] = 'mock-fast'
            kw['meta_out']['elapsed_ms'] = 66
            return parse(json.dumps({'candidates': [
                {'url': 'https://new.example.com', 'name': '新设计站', 'reason': '改名了'}]}))

        with mock.patch('nav.ai_replace.ai_pipeline.chat_json', side_effect=fake_chat_json):
            result = ai_replace.suggest_replacements({
                'name': '旧设计站', 'url': 'https://old.example.com', 'category': '设计',
                'description': '设计灵感', 'note': '绝密备注不能外发'})
        self.assertEqual('replace', captured['task'])
        joined = '\n'.join(m['content'] for m in captured['messages'])
        self.assertNotIn('绝密备注不能外发', joined)
        self.assertIn('https://old.example.com', joined)
        self.assertEqual(1, len(result['candidates']))
        self.assertEqual('mock-fast', result['model'])
        self.assertEqual(66, result['elapsed_ms'])

    def test_spec_has_replace_prompt_and_task(self):
        spec = ai_spec.spec_for_client()
        self.assertIn('replace_system', spec['prompts'])
        self.assertIn('candidates', spec['prompts']['replace_system'])
        task = ai_spec.tasks()['replace']
        self.assertEqual('fast', task['route'])
        self.assertTrue(task['structured'])


class ReplaceApiTests(TestCase):
    def setUp(self):
        self.url = reverse('api_nav_ai_replace')
        self.site = NavSite.objects.create(
            name='旧设计站', url='https://old.example.com', category='设计', subcat='素材',
            description='设计灵感', note='绝密备注不能外发')
        NavAiConfig.objects.update_or_create(
            pk=1, defaults={'base_url': 'https://api.example.com/v1', 'model': 'mock-model'})

    def _post(self, payload):
        return self.client.post(self.url, data=json.dumps(payload), content_type='application/json')

    def test_missing_url_rejected(self):
        resp = self._post({'name': '旧站', 'url': 'not a url'})
        self.assertEqual(400, resp.status_code)
        self.assertIn('原网址', resp.json()['message'])

    def test_unknown_site_id_404(self):
        resp = self._post({'site_id': 999999, 'url': 'https://old.example.com'})
        self.assertEqual(404, resp.status_code)

    def test_unconfigured_returns_400(self):
        NavAiConfig.objects.all().delete()
        resp = self._post({'site_id': self.site.id})
        self.assertEqual(400, resp.status_code)
        self.assertEqual('ai_not_configured', resp.json()['code'])

    def test_success_by_site_id_never_sends_note(self):
        captured = {}

        def fake_chat_json(messages, parse, **kw):
            captured['messages'] = messages
            kw['meta_out']['model'] = 'mock-model'
            return parse(json.dumps({'candidates': [
                {'url': 'https://new.example.com', 'name': '新设计站', 'reason': '换了域名'}]}))

        with mock.patch('nav.views_nav_ai._ai_cooldown_response', return_value=None), \
                mock.patch('nav.ai_replace.ai_pipeline.chat_json', side_effect=fake_chat_json):
            resp = self._post({'site_id': self.site.id})
        self.assertEqual(200, resp.status_code, resp.content[:300])
        data = resp.json()
        self.assertEqual('ok', data['status'])
        self.assertEqual('https://old.example.com', data['original_url'])
        self.assertEqual('https://new.example.com', data['candidates'][0]['url'])
        joined = '\n'.join(m['content'] for m in captured['messages'])
        self.assertNotIn('绝密备注不能外发', joined)

    def test_success_by_payload_without_site_id(self):
        with mock.patch('nav.views_nav_ai._ai_cooldown_response', return_value=None), \
                mock.patch('nav.ai_replace.suggest_replacements',
                           return_value={'candidates': [{'url': 'https://alt.example.com', 'name': '替代', 'reason': '同名'}],
                                         'model': 'm', 'elapsed_ms': 10}) as mocked:
            resp = self._post({'url': 'old.example.com', 'name': '旧站', 'category': '设计'})
        self.assertEqual(200, resp.status_code, resp.content[:300])
        self.assertEqual('https://old.example.com', resp.json()['original_url'])
        self.assertEqual('https://alt.example.com', resp.json()['candidates'][0]['url'])
        sent_info = mocked.call_args[0][0]
        self.assertNotIn('note', sent_info)
        self.assertNotIn('绝密备注不能外发', json.dumps(sent_info, ensure_ascii=False))

    def test_success_by_payload_and_model_garbage_returns_502(self):
        with mock.patch('nav.views_nav_ai._ai_cooldown_response', return_value=None), \
                mock.patch('nav.ai_replace.ai_pipeline.chat_json',
                           side_effect=ValueError('AI 没有返回可解析的 JSON')):
            resp = self._post({'url': 'https://old.example.com', 'name': '旧站'})
        self.assertEqual(502, resp.status_code)
        self.assertEqual('error', resp.json()['status'])

    def test_method_not_allowed(self):
        self.assertEqual(405, self.client.get(self.url).status_code)


class ReplaceFrontendContractTests(TestCase):
    def test_basket_has_replace_action_and_url(self):
        js = (NAV_DIR / 'static' / 'js' / 'health.js').read_text(encoding='utf-8')
        for token in ('bsk-replace', 'basketFindReplace', 'basketRenderReplaceResult',
                      'HEALTH_URLS.replace', '找替身', '设为主站', 'NAV_GUEST_MODE'):
            self.assertIn(token, js)
        self.assertNotIn('note:', js.split('basketFindReplace')[1].split('function basketRenderReplaceResult')[0])
        tpl = (NAV_DIR / 'templates' / 'nav' / 'nav_sites.html').read_text(encoding='utf-8')
        self.assertIn('"replace": "{% url \'api_nav_ai_replace\' %}"', tpl)
        owner = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        self.assertIn(reverse('api_nav_ai_replace'), owner)
