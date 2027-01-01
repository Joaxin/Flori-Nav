# nav/tests_nav_batch5.py
"""第五批回归：一句话生成东方皮肤（WCAG AA 校正）+ 主人端 WebDAV 入口。"""
import json
from pathlib import Path
from unittest import mock

from django.test import TestCase
from django.urls import reverse

from . import ai_skin, ai_spec
from .models import NavAiConfig

NAV_DIR = Path(__file__).resolve().parent


def _good_skin(**over):
    data = {
        'name': '烟雨青瓷', 'accent': '#8a3b2e', 'bg': '#f4f1ea',
        'card': '#fffdf8', 'text': '#2a2825', 'radius': 16,
        'css': '.site-card { border-radius: 16px }',
    }
    data.update(over)
    return data


class SkinColorTests(TestCase):
    def test_contrast_ratio_reference_values(self):
        self.assertAlmostEqual(21.0, ai_skin.contrast_ratio('#000000', '#ffffff'), places=1)
        self.assertAlmostEqual(1.0, ai_skin.contrast_ratio('#123456', '#123456'), places=2)
        self.assertEqual('#aabbcc', ai_skin.normalize_skin({'accent': '#ABC'})['accent'])

    def test_normalize_and_sanitize_css(self):
        skin = ai_skin.normalize_skin({
            'accent': 'not-a-color', 'bg': '#fff', 'card': '#ffffff', 'text': '#111',
            'radius': 99, 'css': '@import url(x.css); .a{background:url(y.png)} .b{color:expression(1)}',
            'name': '  ' + '东方' * 30,
        })
        self.assertEqual(ai_skin.SKIN_DEFAULTS['accent'], skin['accent'])
        self.assertEqual('#ffffff', skin['bg'])
        self.assertEqual(30, skin['radius'])
        self.assertNotIn('@import', skin['css'])
        self.assertNotIn('url(', skin['css'])
        self.assertNotIn('expression', skin['css'])
        self.assertEqual(len(skin['name']), 40)
        self.assertEqual('pinsflora-skin', skin['format'])

    def test_ensure_wcag_aa_auto_corrects_low_contrast(self):
        skin, metrics, adjusted = ai_skin.ensure_wcag_aa({
            'name': '浅到看不清', 'accent': '#dddddd', 'bg': '#eeeeee',
            'card': '#f0f0f0', 'text': '#999999', 'radius': 12,
        })
        self.assertTrue(adjusted)
        self.assertGreaterEqual(metrics['text_bg'], 4.5)
        self.assertGreaterEqual(metrics['text_card'], 4.5)
        self.assertGreaterEqual(metrics['accent_bg'], 3.0)
        self.assertGreaterEqual(ai_skin.contrast_ratio(skin['text'], skin['bg']), 4.5)
        self.assertGreaterEqual(ai_skin.contrast_ratio(skin['text'], skin['card']), 4.5)
        self.assertGreaterEqual(ai_skin.contrast_ratio(skin['accent'], skin['bg']), 3.0)

    def test_good_skin_is_not_adjusted(self):
        skin, metrics, adjusted = ai_skin.ensure_wcag_aa(_good_skin())
        self.assertFalse(adjusted)
        self.assertEqual('#8a3b2e', skin['accent'])
        self.assertGreaterEqual(metrics['text_bg'], 4.5)
        self.assertGreaterEqual(metrics['text_card'], 4.5)
        self.assertGreaterEqual(metrics['accent_bg'], 3.0)

    def test_parse_skin_object_handles_fence_and_chatter(self):
        obj = ai_skin.parse_skin_object('好的，这是皮肤：\n```json\n{"name":"朱砂宣纸","bg":"#f7f1e6"}\n```')
        self.assertEqual('朱砂宣纸', obj['name'])
        with self.assertRaises(ValueError):
            ai_skin.parse_skin_object('没有 JSON')

    def test_generate_skin_calls_ai_task_and_corrects(self):
        calls = []

        def fake_chat(messages, **kw):
            calls.append(kw)
            kw['meta_out']['model'] = 'mock-fast'
            kw['meta_out']['elapsed_ms'] = 321
            return '```json\n' + json.dumps({
                'name': '粉雾樱花', 'accent': '#f2c4c4', 'bg': '#fff5f5',
                'card': '#fff0f0', 'text': '#cccccc', 'radius': 18,
                'css': 'body{background:url(x)}',
            }) + '\n```'

        with mock.patch('nav.ai_skin.ai_pipeline.chat', side_effect=fake_chat):
            result = ai_skin.generate_skin('粉雾樱花')
        self.assertEqual('skin', calls[0]['task'])
        self.assertEqual({'type': ai_spec.response_format_type()}, calls[0]['response_format'])
        self.assertEqual('mock-fast', result['model'])
        self.assertEqual(321, result['elapsed_ms'])
        self.assertTrue(result['adjusted'])
        self.assertGreaterEqual(result['metrics']['text_bg'], 4.5)
        self.assertGreaterEqual(result['metrics']['text_card'], 4.5)
        self.assertGreaterEqual(result['metrics']['accent_bg'], 3.0)
        self.assertNotIn('url(', result['skin']['css'])
        self.assertEqual('pinsflora-skin', result['skin']['format'])


class AiSkinApiTests(TestCase):
    def setUp(self):
        self.url = reverse('api_nav_ai_skin')

    def test_empty_prompt_rejected(self):
        resp = self.client.post(self.url, data=json.dumps({'prompt': '   '}),
                                content_type='application/json')
        self.assertEqual(400, resp.status_code)
        self.assertIn('皮肤描述', resp.json()['message'])

    def test_unconfigured_returns_400(self):
        NavAiConfig.objects.all().delete()
        resp = self.client.post(self.url, data=json.dumps({'prompt': '松烟墨'}),
                                content_type='application/json')
        self.assertEqual(400, resp.status_code)
        self.assertEqual('ai_not_configured', resp.json()['code'])

    def test_success_returns_wcag_skin_and_metadata(self):
        NavAiConfig.objects.update_or_create(
            pk=1, defaults={'base_url': 'https://api.example.com/v1', 'model': 'mock-model'})

        def fake_chat(messages, **kw):
            kw['meta_out']['model'] = 'mock-model'
            kw['meta_out']['elapsed_ms'] = 88
            return json.dumps(_good_skin())

        with mock.patch('nav.views_nav_ai._ai_cooldown_response', return_value=None), \
                mock.patch('nav.ai_skin.ai_pipeline.chat', side_effect=fake_chat):
            resp = self.client.post(self.url, data=json.dumps({'prompt': '烟雨青瓷'}),
                                    content_type='application/json')
        self.assertEqual(200, resp.status_code, resp.content[:300])
        data = resp.json()
        self.assertEqual('ok', data['status'])
        self.assertEqual('烟雨青瓷', data['skin']['name'])
        self.assertEqual('pinsflora-skin', data['skin']['format'])
        self.assertIn('text_bg', data['metrics'])
        self.assertEqual('mock-model', data['model'])

    def test_bad_ai_json_returns_502(self):
        NavAiConfig.objects.update_or_create(
            pk=1, defaults={'base_url': 'https://api.example.com/v1', 'model': 'mock-model'})
        with mock.patch('nav.views_nav_ai._ai_cooldown_response', return_value=None), \
                mock.patch('nav.ai_skin.ai_pipeline.chat', return_value='不是 JSON'):
            resp = self.client.post(self.url, data=json.dumps({'prompt': '松烟墨'}),
                                    content_type='application/json')
        self.assertEqual(502, resp.status_code)
        self.assertIn('格式不对', resp.json()['message'])

    def test_method_not_allowed(self):
        self.assertEqual(405, self.client.get(self.url).status_code)


class SkinAndWebdavContractTests(TestCase):
    def test_spec_has_skin_prompt_and_task(self):
        prompts = ai_spec.spec_for_client()['prompts']
        self.assertIn('skin_system', prompts)
        self.assertIn('WCAG AA', prompts['skin_system'])
        task = ai_spec.tasks()['skin']
        self.assertTrue(task['structured'])
        self.assertEqual('fast', task['route'])

    def test_owner_page_has_ai_skin_controls_guest_does_not(self):
        base = NAV_DIR
        tpl = (base / 'templates' / 'nav' / 'nav_sites.html').read_text(encoding='utf-8')
        self.assertIn('id="navCustomSkinAi"', tpl)
        self.assertIn("'api_nav_ai_skin'", tpl)
        theme = (base / 'static' / 'js' / 'theme.js').read_text(encoding='utf-8')
        for token in ('#navCustomSkinAi', 'urls.skin', 'applyCustomSkinText',
                      'X-CSRFToken', 'metrics', 'WCAG AA'):
            self.assertIn(token, theme)
        html_owner = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        self.assertIn('id="navCustomSkinAi"', html_owner)
        self.assertIn(reverse('api_nav_ai_skin'), html_owner)
        self.assertIn('navWebdavModal', html_owner)
        self.assertIn('data-nav-webdav', html_owner)
        self.assertIn('js/nav-webdav.js', html_owner)
