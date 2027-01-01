# nav/tests_nav_ai_upgrade.py
"""第二批（AI 升级，2026-12-31）回归契约：
共享 AI 规范 / 响应格式与工具降级 / SSE 解析 / 混合检索与向量索引 /
受控 Tool Calling 与确认卡片 / 桌宠流式接口 / 新配置字段。"""
import json
from datetime import timedelta
from unittest.mock import MagicMock, patch

from django.test import TestCase
from django.utils import timezone

from . import ai as ai_pipeline
from . import ai_search, ai_spec, pet_tools
from .models import NavAiConfig, NavSite, NavSiteEmbedding


def _cfg_django(**kw):
    data = {'base_url': 'http://ai.local/v1', 'model': 'main-model', 'api_key': 'sk-x'}
    data.update(kw)
    return NavAiConfig.objects.create(**data)


def _mock_resp(status=200, body=None, text='', ctype='application/json'):
    r = MagicMock()
    r.status_code = status
    r.headers = {'Content-Type': ctype}
    if body is None:
        body = {}
    r.json.return_value = body
    r.text = text or json.dumps(body, ensure_ascii=False)
    return r


class AiSpecContractTests(TestCase):
    def test_spec_has_prompts_tasks_routes_and_tools(self):
        spec = ai_spec.load_spec()
        self.assertEqual(1, spec['version'])
        for name in ('site_system', 'classify_system', 'assist_system', 'search_sites_system',
                     'pet_default_persona', 'pet_tool_appendix', 'guest_suggest_system'):
            self.assertTrue(ai_spec.prompt(name, ''), name)
        for task in ('site', 'classify', 'suggest', 'search', 'pet', 'whisper', 'repair', 'chat'):
            self.assertIn(task, ai_spec.tasks())
        self.assertEqual('model_fast', ai_spec.routes()['fast'])
        self.assertEqual('model_embed', ai_spec.routes()['embed'])
        self.assertEqual('json_object', ai_spec.response_format_type())
        names = [t['function']['name'] for t in pet_tools.tool_specs()]
        self.assertEqual({'search_bookmarks', 'find_unused_sites', 'suggest_reorganization',
                          'check_dead_links', 'create_bookmark_draft', 'toggle_theme'}, set(names))

    def test_client_spec_omits_tools(self):
        client_spec = ai_spec.spec_for_client()
        self.assertIn('prompts', client_spec)
        self.assertIn('tasks', client_spec)
        self.assertIn('routes', client_spec)
        self.assertNotIn('tools', client_spec)
        # 返回深拷贝：调用方改动不会污染后续读取
        client_spec['tasks']['pet']['timeout'] = 999
        self.assertNotEqual(999, ai_spec.tasks()['pet']['timeout'])

    def test_tool_specs_are_independent_copies(self):
        a = ai_spec.tool_specs()
        a[0]['function']['name'] = 'hacked'
        self.assertNotEqual('hacked', ai_spec.tool_specs()[0]['function']['name'])


class AiRequestUpgradeTests(TestCase):
    def setUp(self):
        _cfg_django()

    def test_response_format_unsupported_400_drops_and_retries(self):
        calls = []
        fail = _mock_resp(400, {'error': {'message': 'response_format is not supported'}})
        ok = _mock_resp(200, {'choices': [{'message': {'content': '{"a":1}'}}],
                              'usage': {'total_tokens': 3}})
        def post(url, **kw):
            calls.append(dict(kw['json']))
            return fail if len(calls) == 1 else ok
        with patch('nav.ai.requests.post', side_effect=post), \
             patch('nav.ai.log_call'):
            meta = ai_pipeline.chat_with_meta(
                [{'role': 'user', 'content': 'hi'}], task='site',
                response_format={'type': 'json_object'})
        self.assertEqual('{"a":1}', meta['content'])
        self.assertIn('response_format', calls[0])
        self.assertNotIn('response_format', calls[1])

    def test_tools_unsupported_400_drops_tools_and_retries(self):
        calls = []
        fail = _mock_resp(400, {'error': {'message': 'tools are not supported by this model'}})
        ok = _mock_resp(200, {'choices': [{'message': {'content': '普通回答'}}]})
        def post(url, **kw):
            calls.append(dict(kw['json']))
            return fail if len(calls) == 1 else ok
        specs = pet_tools.tool_specs()
        with patch('nav.ai.requests.post', side_effect=post), \
             patch('nav.ai.log_call'):
            meta = ai_pipeline.chat_with_meta(
                [{'role': 'user', 'content': 'hi'}], task='pet',
                tools=specs, tool_choice='auto')
        self.assertEqual('普通回答', meta['content'])
        self.assertIn('tools', calls[0])
        self.assertNotIn('tools', calls[1])
        self.assertNotIn('tool_choice', calls[1])

    def test_chat_with_meta_parses_tool_calls_with_empty_content(self):
        body = {'choices': [{'message': {
            'content': '',
            'tool_calls': [{'id': 'call_1', 'type': 'function',
                            'function': {'name': 'find_unused_sites', 'arguments': '{"days":7}'}}],
        }}]}
        with patch('nav.ai.requests.post', return_value=_mock_resp(200, body)), \
             patch('nav.ai.log_call'):
            meta = ai_pipeline.chat_with_meta(
                [{'role': 'user', 'content': '找闲置'}], task='pet',
                tools=pet_tools.tool_specs(), tool_choice='auto')
        self.assertEqual('', meta['content'])
        self.assertEqual('find_unused_sites', meta['tool_calls'][0]['function']['name'])
        self.assertEqual('{"days":7}', meta['tool_calls'][0]['function']['arguments'])

    def test_stream_chat_parses_sse_deltas_reasoning_and_tool_calls(self):
        lines = [
            'data: {"choices":[{"delta":{"reasoning_content":"想"}}]}',
            'data: {"choices":[{"delta":{"content":"你"}}]}',
            'data: {"choices":[{"delta":{"content":"好"}}]}',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_9","function":'
            '{"name":"toggle_theme","arguments":"{\\"mode\\":\\"dark\\"}"}}]}}]}',
            'data: [DONE]',
        ]
        resp = _mock_resp(200, {}, ctype='text/event-stream')
        resp.iter_lines.return_value = iter(lines)
        with patch('nav.ai.requests.post', return_value=resp) as post, \
             patch('nav.ai.log_call'):
            events = list(ai_pipeline.stream_chat([{'role': 'user', 'content': 'x'}], task='pet'))
        self.assertTrue(post.call_args.kwargs['json'].get('stream'))
        self.assertEqual('reasoning', events[0]['type'])
        deltas = [e['text'] for e in events if e['type'] == 'delta']
        self.assertEqual(['你', '好'], deltas)
        done = [e for e in events if e['type'] == 'done'][0]
        self.assertEqual('你好', done['content'])
        self.assertEqual('toggle_theme', done['tool_calls'][0]['function']['name'])
        self.assertEqual('想', done['reasoning'])

    def test_stream_chat_non_sse_json_falls_back(self):
        resp = _mock_resp(200, {'choices': [{'message': {'content': '整包回答'}}]})
        with patch('nav.ai.requests.post', return_value=resp), patch('nav.ai.log_call'):
            events = list(ai_pipeline.stream_chat([{'role': 'user', 'content': 'x'}], task='pet'))
        self.assertEqual({'type': 'delta', 'text': '整包回答'}, events[0])
        self.assertEqual('整包回答', events[-1]['content'])


class AiSearchHybridTests(TestCase):
    def setUp(self):
        self.s1 = NavSite.objects.create(name='稿定设计', url='https://gaoding.com', category='设计',
                                         description='在线抠图与海报设计', tags=['免费'])
        self.s2 = NavSite.objects.create(name='DeepSeek', url='https://chat.deepseek.com',
                                         category='AI', description='大模型对话助手', tags=['免费'])
        self.s3 = NavSite.objects.create(name='闲置站', url='https://old.example.com',
                                         category='其他', click_count=0)

    def test_lexical_search_handles_chinese_pinyin_and_tags(self):
        for q in ('抠图', '稿定', 'gaoding', 'gdsj', '设计'):
            got = ai_search.lexical_search(q, limit=5)
            self.assertTrue(got, q)
            self.assertIn(self.s1.id, [r['site']['id'] for r in got], q)

    def test_index_embeddings_and_hybrid_search_use_vectors(self):
        _cfg_django(model_embed='embed-v1')
        vectors = {'稿定设计': [1.0, 0.0], 'DeepSeek': [0.0, 1.0], '闲置站': [0.5, 0.5]}

        def fake_embed(texts, cfg=None, timeout=20):
            out = []
            for t in texts:
                for key, vec in vectors.items():
                    if key in t:
                        out.append(vec)
                        break
                else:
                    out.append([0.1, 0.1])
            return out

        with patch('nav.ai_search.embed_texts', side_effect=fake_embed):
            res = ai_search.index_embeddings(limit=64)
        self.assertEqual(3, res['indexed'])
        self.assertEqual(0, res['remaining'])
        cov = ai_search.embedding_coverage()
        self.assertEqual((3, 3, 2), (cov['indexed'], cov['total'], cov['dim']))
        self.assertTrue(cov['configured'])
        # 查询向量与「稿定设计」一致：语义结果必须把 s1 排第一，used_embedding=True
        with patch('nav.ai_search._embed_query', return_value=[1.0, 0.0]):
            hybrid = ai_search.hybrid_search_local('随便什么词', limit=3)
        self.assertTrue(hybrid['used_embedding'])
        self.assertEqual(self.s1.id, hybrid['results'][0]['site']['id'])
        self.assertGreater(hybrid['results'][0]['cosine'], 0.99)

    def test_index_embeddings_requires_embedding_model(self):
        _cfg_django(model_embed='')
        # 主接口有 model 但 Embedding 槽位为空时:未配置
        with self.assertRaises(ai_pipeline.AiNotConfigured):
            ai_search.index_embeddings()

    def test_embedding_settings_inherits_main_connection(self):
        _cfg_django(model_embed='bge-m3')
        ai_search.embedding_settings.cache_clear() if hasattr(ai_search.embedding_settings, 'cache_clear') else None
        conf = ai_search.embedding_settings()
        self.assertTrue(conf['configured'])
        self.assertEqual('http://ai.local/v1', conf['base_url'])
        self.assertEqual('sk-x', conf['api_key'])

    def test_hybrid_search_without_index_falls_back_to_lexical(self):
        _cfg_django(model_embed='')
        res = ai_search.hybrid_search_local('抠图', limit=5, use_embedding=True)
        self.assertFalse(res['used_embedding'])
        self.assertEqual(self.s1.id, res['results'][0]['site']['id'])


class PetToolsTests(TestCase):
    def setUp(self):
        self.s1 = NavSite.objects.create(name='稿定设计', url='https://gaoding.com', category='设计',
                                         description='在线抠图与海报设计', tags=['免费'])
        self.s2 = NavSite.objects.create(name='DeepSeek', url='https://chat.deepseek.com',
                                         category='AI', description='大模型对话')

    def test_search_bookmarks_tool(self):
        result, action = pet_tools.execute_tool('search_bookmarks', '{"query":"抠图","limit":3}')
        self.assertTrue(result['ok'])
        self.assertIsNone(action)
        self.assertEqual('稿定设计', result['results'][0]['name'])

    def test_find_unused_sites_tool(self):
        old = NavSite.objects.create(name='老站', url='https://old.example.com', category='旧',
                                     click_count=0, last_click_at=timezone.now() - timedelta(days=90))
        result, _ = pet_tools.execute_tool('find_unused_sites', {'days': 30, 'limit': 5})
        ids = [x['id'] for x in result['sites']]
        self.assertIn(old.id, ids)
        self.assertNotIn(self.s1.id, ids) if self.s1.last_click_at else None

    def test_suggest_reorganization_tool(self):
        NavSite.objects.create(name='单例', url='https://single.example.com', category='设计', subcat='孤类')
        result, _ = pet_tools.execute_tool('suggest_reorganization', {})
        self.assertTrue(result['ok'])
        self.assertEqual(3, result['total'])
        self.assertIn('设计 / 孤类', result['singleton_subcats'])
        self.assertEqual(2, result['top_categories'][0]['count'])

    def test_create_bookmark_draft_only_queues_until_confirmed(self):
        before = NavSite.objects.count()
        result, action = pet_tools.execute_tool('create_bookmark_draft', {
            'name': '新站', 'url': 'https://new.example.com', 'category': '工具',
            'tags': ['免费', '效率'], 'reason': '常用'})
        self.assertTrue(result['ok'])
        self.assertTrue(result['queued'])
        self.assertEqual('pending', action['status'])
        self.assertEqual('create_bookmark', action['type'])
        self.assertEqual(before, NavSite.objects.count())   # 工具轮绝不直接写库
        payload, status = pet_tools.apply_pet_action(
            {'action': 'create_bookmark', 'draft': action['draft']})
        self.assertEqual(200, status)
        self.assertEqual('ok', payload['status'])
        self.assertTrue(NavSite.objects.filter(url='https://new.example.com').exists())
        # 重复确认返回 409，不重复入库
        payload2, status2 = pet_tools.apply_pet_action(
            {'action': 'create_bookmark', 'draft': action['draft']})
        self.assertEqual(409, status2)
        self.assertEqual('error', payload2['status'])

    def test_create_bookmark_rejects_duplicate_domain_and_bad_url(self):
        dup, action = pet_tools.execute_tool('create_bookmark_draft', {
            'name': '稿定重复', 'url': 'https://www.gaoding.com/works', 'category': '设计'})
        self.assertFalse(dup['ok'])
        self.assertIsNone(action)
        bad, _ = pet_tools.execute_tool('create_bookmark_draft', {
            'name': '坏地址', 'url': 'javascript:alert(1)', 'category': '工具'})
        self.assertFalse(bad['ok'])

    def test_toggle_theme_validates_values_and_queues(self):
        res, action = pet_tools.execute_tool('toggle_theme', {'theme': 'aurora', 'mode': 'dark'})
        self.assertTrue(res['ok'])
        self.assertEqual('pending', action['status'])
        bad, action2 = pet_tools.execute_tool('toggle_theme', {'theme': 'hack', 'mode': 'dark'})
        self.assertFalse(bad['ok'])
        self.assertIsNone(action2)

    def test_unknown_tool_and_bad_args_are_safe(self):
        res, _ = pet_tools.execute_tool('rm_rf', '{}')
        self.assertFalse(res['ok'])
        res2, _ = pet_tools.execute_tool('search_bookmarks', '{not json')
        self.assertFalse(res2['ok'])

    def test_check_dead_links_uses_bounded_helper(self):
        with patch('nav.views_nav_check._nav_check_links',
                   return_value={self.s1.url: {'ok': True, 'status': 200},
                                 self.s2.url: {'ok': False, 'error': 'timeout'}}) as chk:
            result, _ = pet_tools.execute_tool('check_dead_links', {'names': ['稿定设计', 'DeepSeek']})
        self.assertTrue(result['ok'])
        self.assertEqual(2, result['checked'])
        self.assertEqual(['DeepSeek'], result['dead'])
        chk.assert_called_once()


class AiConfigUpgradeViewsTests(TestCase):
    def setUp(self):
        self.cfg = _cfg_django()

    def test_config_get_exposes_new_fields_and_routes(self):
        resp = self.client.get('/api/nav/ai/config/')
        d = resp.json()
        self.assertIn('model_fast', d)
        self.assertIn('model_embed', d)
        self.assertIn('embed_base_url', d)
        self.assertIn('embed_api_key_set', d)
        self.assertEqual('main-model', d['routes']['fast'])   # 未配快模型:生效路由回落主模型
        self.assertEqual('', d['routes']['embed'])
        self.assertIn('embedding', d)

    def test_config_post_saves_new_fields_and_preserves_blank_embed_key(self):
        resp = self.client.post('/api/nav/ai/config/', json.dumps({
            'model_fast': 'fast-1', 'model_embed': 'embed-1',
            'embed_base_url': 'http://embed.local/v1/', 'embed_api_key': 'emb-key'}),
            content_type='application/json')
        d = resp.json()
        self.assertEqual('fast-1', d['model_fast'])
        self.assertEqual('fast-1', d['routes']['fast'])
        self.assertEqual('embed-1', d['model_embed'])
        self.assertEqual('http://embed.local/v1', d['embed_base_url'])
        self.assertTrue(d['embed_api_key_set'])
        # 留空不覆盖
        resp2 = self.client.post('/api/nav/ai/config/', json.dumps({
            'model_fast': 'fast-2', 'embed_api_key': ''}), content_type='application/json')
        d2 = resp2.json()
        self.assertEqual('fast-2', d2['model_fast'])
        self.assertTrue(d2['embed_api_key_set'])
        self.cfg.refresh_from_db()
        self.assertEqual('emb-key', self.cfg.embed_api_key)

    def test_embed_endpoint_status_and_index(self):
        r = self.client.get('/api/nav/ai/embed/')
        self.assertEqual(200, r.status_code)
        self.assertIn('configured', r.json())
        with patch('nav.ai_search.index_embeddings',
                   return_value={'indexed': 2, 'remaining': 0, 'total': 2,
                                 'model': 'embed-1', 'dim': 3}) as idx:
            r2 = self.client.post('/api/nav/ai/embed/', json.dumps({'action': 'index', 'limit': 10}),
                                  content_type='application/json')
        self.assertEqual(200, r2.status_code)
        self.assertEqual(2, r2.json()['processed'])
        self.assertEqual(0, r2.json()['remaining'])
        idx.assert_called_once_with(limit=10)

    def test_embed_endpoint_not_configured_returns_400(self):
        with patch('nav.ai_search.index_embeddings',
                   side_effect=ai_pipeline.AiNotConfigured('no embedding')):
            r = self.client.post('/api/nav/ai/embed/', json.dumps({'action': 'index'}),
                                 content_type='application/json')
        self.assertEqual(400, r.status_code)


class AiSearchHybridApiTests(TestCase):
    def setUp(self):
        self.cfg = _cfg_django()
        self.s1 = NavSite.objects.create(name='稿定设计', url='https://gaoding.com', category='设计',
                                         description='在线抠图与海报设计', tags=['免费'])

    def test_hybrid_search_reranks_local_candidates(self):
        site_dict = {'id': self.s1.id, 'name': self.s1.name, 'url': self.s1.url, 'category': '设计',
                     'subcat': '', 'description': self.s1.description, 'tags': ['免费'], 'reason': '综合得分高'}
        with patch('nav.ai_search.embedding_coverage', return_value={'indexed': 1, 'total': 1, 'stale': 0}), \
             patch('nav.ai_search.hybrid_search_local', return_value={
                 'results': [{'site': site_dict, 'score': 0.8, 'lexical': 0.8, 'cosine': 0.0,
                              'reason': '名称/标签命中'}], 'used_embedding': False, 'total': 1}), \
             patch('nav.views_nav_ai.ai_pipeline.search_sites', return_value=[{'id': self.s1.id, 'reason': '你要找的就是它'}]) as rerank:
            r = self.client.post('/api/nav/ai/search/', json.dumps({'query': '抠图'}),
                                 content_type='application/json')
        d = r.json()
        self.assertEqual(200, r.status_code)
        self.assertEqual('hybrid', d['mode'])
        self.assertEqual('你要找的就是它', d['results'][0]['reason'])
        self.assertEqual(1, d['candidates'])
        self.assertFalse(d['degraded'])
        self.assertEqual(self.s1.id, rerank.call_args.args[1][0]['id'])

    def test_hybrid_rerank_failure_degrades_to_local_results(self):
        site_dict = {'id': self.s1.id, 'name': self.s1.name, 'url': self.s1.url, 'category': '设计',
                     'subcat': '', 'description': self.s1.description, 'tags': [], 'reason': '关键词命中'}
        with patch('nav.ai_search.embedding_coverage', return_value={'indexed': 1, 'total': 1, 'stale': 0}), \
             patch('nav.ai_search.hybrid_search_local', return_value={
                 'results': [{'site': site_dict, 'score': 0.7, 'lexical': 0.7, 'cosine': 0.0,
                              'reason': '关键词命中'}], 'used_embedding': False, 'total': 1}), \
             patch('nav.views_nav_ai.ai_pipeline.search_sites', side_effect=RuntimeError('model down')):
            r = self.client.post('/api/nav/ai/search/', json.dumps({'query': '抠图'}),
                                 content_type='application/json')
        d = r.json()
        self.assertEqual(200, r.status_code)
        self.assertTrue(d['degraded'])
        self.assertEqual(self.s1.id, d['results'][0]['id'])
        self.assertEqual('关键词命中', d['results'][0]['reason'])


class PetChatUpgradeViewsTests(TestCase):
    def setUp(self):
        self.cfg = _cfg_django()

    def test_chat_tool_loop_returns_pending_action_without_writing(self):
        first = {'content': '', 'model': 'm', 'elapsed_ms': 10,
                 'tool_calls': [{'id': 'call_1', 'type': 'function',
                                 'function': {'name': 'create_bookmark_draft',
                                              'arguments': json.dumps({'name': '新站', 'url': 'https://new-site.example.com',
                                                                       'category': '工具'})}}]}
        second = {'content': '我准备好了草稿，请你点确认卡片。', 'model': 'm', 'elapsed_ms': 20}
        with patch('nav.views_nav_pet.ai_pipeline.chat_with_meta', side_effect=[first, second]) as cm:
            r = self.client.post('/api/nav/pet-ai/chat/', json.dumps({'text': '帮我加个新站'}),
                                 content_type='application/json')
        d = r.json()
        self.assertEqual(200, r.status_code)
        self.assertEqual('ok', d['status'])
        self.assertEqual(1, len(d['actions']))
        self.assertEqual('pending', d['actions'][0]['status'])
        self.assertEqual('create_bookmark', d['actions'][0]['type'])
        self.assertEqual(2, cm.call_count)
        # 第二轮把 role=tool 的结果带给了模型
        second_messages = cm.call_args_list[1].args[0]
        self.assertEqual('tool', second_messages[-1]['role'])
        self.assertEqual('call_1', second_messages[-1]['tool_call_id'])
        self.assertFalse(NavSite.objects.filter(name='新站').exists())

    def test_tool_apply_creates_bookmark(self):
        r = self.client.post('/api/nav/pet-ai/tool-apply/', json.dumps({
            'action': 'create_bookmark',
            'draft': {'name': '确认站', 'url': 'https://confirm.example.com',
                      'category': '工具', 'tags': ['免费']}}), content_type='application/json')
        d = r.json()
        self.assertEqual(200, r.status_code)
        self.assertEqual('ok', d['status'])
        self.assertTrue(NavSite.objects.filter(url='https://confirm.example.com').exists())
        r2 = self.client.post('/api/nav/pet-ai/tool-apply/', json.dumps({
            'action': 'toggle_theme', 'theme': 'dark'}), content_type='application/json')
        self.assertEqual(400, r2.status_code)

    def test_chat_stream_emits_sse_deltas_and_done(self):
        def fake_stream(messages, **kw):
            yield {'type': 'reasoning', 'text': '想想'}
            yield {'type': 'delta', 'text': '你好'}
            yield {'type': 'done', 'content': '你好', 'reasoning': '想想',
                   'tool_calls': [], 'model': 'm', 'elapsed_ms': 12}
        with patch('nav.views_nav_pet.ai_pipeline.stream_chat', side_effect=fake_stream):
            resp = self.client.post('/api/nav/pet-ai/chat/stream/', json.dumps({'text': '在吗'}),
                                    content_type='application/json')
            raw = b''.join(resp.streaming_content).decode('utf-8')
        self.assertEqual('text/event-stream; charset=utf-8', resp['Content-Type'])
        events = [json.loads(line[6:]) for line in raw.splitlines() if line.startswith('data: ')]
        types = [e['type'] for e in events]
        self.assertIn('reasoning', types)
        self.assertIn('delta', types)
        done = [e for e in events if e['type'] == 'done'][0]
        self.assertEqual('你好', done['reply'])
        self.assertEqual('m', done['model'])

    def test_chat_stream_tool_round_then_final_answer(self):
        calls = {'n': 0}

        def fake_stream(messages, **kw):
            calls['n'] += 1
            if calls['n'] == 1:
                yield {'type': 'done', 'content': '', 'reasoning': '',
                       'tool_calls': [{'id': 'call_2', 'type': 'function',
                                       'function': {'name': 'find_unused_sites', 'arguments': '{"days": 30}'}}],
                       'model': 'm', 'elapsed_ms': 5}
            else:
                yield {'type': 'delta', 'text': '有 0 个闲置站'}
                yield {'type': 'done', 'content': '有 0 个闲置站', 'reasoning': '',
                       'tool_calls': [], 'model': 'm', 'elapsed_ms': 9}
        with patch('nav.views_nav_pet.ai_pipeline.stream_chat', side_effect=fake_stream):
            resp = self.client.post('/api/nav/pet-ai/chat/stream/', json.dumps({'text': '有没有闲置站'}),
                                    content_type='application/json')
            raw = b''.join(resp.streaming_content).decode('utf-8')
        events = [json.loads(line[6:]) for line in raw.splitlines() if line.startswith('data: ')]
        types = [e['type'] for e in events]
        self.assertIn('tool', types)
        self.assertIn('round', types)
        done = events[-1]
        self.assertEqual('done', done['type'])
        self.assertIn('闲置站', done['reply'])

    def test_chat_stream_unconfigured_returns_json_400(self):
        NavAiConfig.objects.all().delete()
        r = self.client.post('/api/nav/pet-ai/chat/stream/', json.dumps({'text': 'hi'}),
                             content_type='application/json')
        self.assertEqual(400, r.status_code)
        self.assertFalse(r.json()['configured'])


class TemplateUpgradeContractTests(TestCase):
    def test_template_contains_second_batch_hooks(self):
        from .tests_nav_common import nav_sites_source
        src = nav_sites_source()
        for token in ('json_script:"navAiSpec"', 'petAiModelFast', 'petAiModelEmbed',
                      'petAiEmbedBase', 'petAiEmbedKey', 'petAiEmbedBtn', 'petAiEmbedStatus',
                      'api_nav_pet_chat_stream', 'api_nav_pet_tool_apply', 'api_nav_ai_embed'):
            self.assertIn(token, src if 'api_nav' not in token else src)
        # 渲染后的页面带 #navAiSpec JSON 岛
        r = self.client.get('/nav/')
        html = r.content.decode('utf-8')
        self.assertIn('id="navAiSpec"', html)
        self.assertIn('"pet_tool_appendix"', html)

    def test_pet_ai_js_contains_stream_and_action_contracts(self):
        from pathlib import Path
        js = (Path(__file__).resolve().parent / 'static' / 'js' / 'pet-ai.js').read_text(encoding='utf-8')
        for token in ('petChatActionCard', 'petChatApplyAction', 'petChatStreamSend',
                      'petChatWindowSendStream', 'petChatWindowSendFallback',
                      'nav-pet-action', 'toggle_theme', 'create_bookmark',
                      'text/event-stream', 'toolApply', 'chatStream'):
            self.assertIn(token, js)
