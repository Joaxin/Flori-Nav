# nav/tests_nav_pet.py
"""桌宠 / 宠物 AI 与地理 / 进化商店 / 键盘氛围(2026-11-07 从 nav/tests.py 按域拆出)。

只跑本域:`python manage.py test nav.tests_nav_pet`;公共底座见 `tests_nav_common.py`。
"""
from django.test import SimpleTestCase

import time
from datetime import datetime

from .models import NavSite
from .tests_nav_common import (
    TestCase,
    _pet_js,
    _stars_js,
    json,
    nav_text,
    mock,
    os,
    reverse,
    slice_between,
    static_text,
    cached_owner_page_html,
    cached_guest_page_html,
)


def _today_stamp(hm):
    """生成「今天 HH:MM」的气象更新时间,避免固定日期变成时间炸弹。"""
    return datetime.now().strftime('%Y/%m/%d ') + hm


class NavPetQuickTests(TestCase):
    """聊天窗口的站点快捷操作(随机 / 统计 / 搜索),不依赖 AI 接口。"""

    def _post(self, payload):
        return self.client.post(reverse('api_nav_pet_quick'), data=json.dumps(payload),
                                content_type='application/json')

    def test_random_stats_and_search(self):
        NavSite.objects.create(name='QuickTestSite', url='https://quicktest.example/',
                               category='测试类', subcat='子类', description='专门给桌宠搜索用')
        for action in ('random', 'stats'):
            resp = self._post({'action': action})
            self.assertEqual(200, resp.status_code)
            self.assertEqual('ok', resp.json()['status'])
        data = self._post({'action': 'search', 'query': 'QuickTest'}).json()
        self.assertEqual('ok', data['status'])
        self.assertIn('QuickTestSite', [x['name'] for x in data['links']])

    def test_bad_action_and_empty_query(self):
        self.assertEqual(400, self._post({'action': 'nope'}).status_code)
        self.assertEqual(400, self._post({'action': 'search', 'query': '  '}).status_code)


class NavPetTests(TestCase):
    """桌宠右键菜单与台词边界:台词只聊导航功能。"""

    def test_pet_menu_and_nav_quotes_rendered(self):
        pet_js = _pet_js()
        # 菜单由 pet.js 构建(拆分前在页面内联);构建代码(菜单容器/各动作/点播属性/公共 API)必须在其源码里
        for marker in ('navPetMenu', "petMenuItem('actions'", "petMenuItem('walk'",
                       "petMenuItem('sleep'", "petMenuItem('meme'", "petMenuItem('suggest'",
                       "petMenuItem('weather'", "petMenuItem('settings'", "petMenuItem('off'",
                       'data-pet-play', 'navPetActionsModal', 'navPetSettingsModal',
                       'navPetSizeR', 'navPetOpacityR', 'navPetWhisperSel',
                       'navPetSoundCk', 'navPetVolR', 'navPetGreetCk', 'navPetBubbleR',
                       'navPetCityIn', 'max="448"', 'nav-pet-bubble-card', 'petBeep',
                       'navPetChatWin', 'navPetChatQuick', 'navPetChatSetPop',
                       'petChatWindowOpen', 'petAiQuickOpen', 'nav-pet-resize-grip',
                       'PET_MEMES', 'navPetMeme', 'navPetState', 'navPetSay',
                       'navTouchRecent', 'open-meteo', '原地小憩沉眠', '工作状态-垂头叹气冒汗',
                       "petMenuItem('feed'", "petMenuItem('status'", 'navPetVitals',
                       'PET_FESTIVALS', 'navPetSpeedR', 'navPetToneSel', 'navPetCalmCk', 'navPetUiScaleSel',
                       'navPetWalkSel', 'navPetIdleSel', 'navPetIpIdle'):
            self.assertIn(marker, pet_js)
        # 台词是导航专属语录
        self.assertIn('链接测活帮你扫死链', pet_js)


class NavPetGeoTests(TestCase):
    """桌宠天气城市解析:open-meteo 中文搜索很弱(实测「朝阳」首位是重庆一个 1.3 万人的乡,
    辽宁朝阳市不在结果里),服务器端打分消歧 + Nominatim 回落;结果缓存 6h。"""

    def setUp(self):
        from django.core.cache import cache
        cache.clear()   # 测试进程共享 locmem 缓存

    def test_score_prefers_exact_and_populous(self):
        from . import views as v
        hits = [
            {'name': '朝阳', 'population': 13524, 'latitude': 29.5, 'longitude': 106.5},   # 重庆乡级
            {'name': '朝阳', 'population': 410005, 'latitude': 41.5, 'longitude': 120.4},  # 辽宁市
        ]
        self.assertEqual(120.4, v._pet_geo_pick(hits, '朝阳')['longitude'])
        # 去行政后缀匹配:输入「朝阳市」也能命中「朝阳」
        self.assertEqual(120.4, v._pet_geo_pick(hits, '朝阳市')['longitude'])
        # 名字不匹配时人口大的胜出
        other = [{'name': '甲', 'population': 100, 'latitude': 1, 'longitude': 1},
                 {'name': '乙', 'population': 999999, 'latitude': 2, 'longitude': 2}]
        self.assertEqual(2, v._pet_geo_pick(other, '朝阳')['longitude'])
        self.assertIsNone(v._pet_geo_pick([], '朝阳'))
        self.assertIsNone(v._pet_geo_pick([{'name': 'x'}], '朝阳'))   # 缺经纬度的坏条目

    def _om_resp(self, results):
        m = mock.Mock()
        m.json.return_value = {'results': results}
        return m

    def test_confident_openmeteo_hit_skips_nominatim(self):
        from django.core.cache import cache
        om = self._om_resp([{'name': '广州', 'population': 16096724,
                             'latitude': 23.12, 'longitude': 113.25, 'admin1': '广东'}])
        with mock.patch('nav.views.requests.get', return_value=om) as get:
            resp = self.client.get(reverse('api_nav_pet_geo'), {'name': '广州'})
        data = resp.json()
        self.assertEqual('ok', data['status'])
        self.assertEqual('open-meteo', data['place']['source'])
        self.assertEqual('广东', data['place']['region'])
        self.assertEqual(1, get.call_count)   # 自信命中:不触发 Nominatim
        # 缓存生效:第二次不再打上游
        with mock.patch('nav.views.requests.get', return_value=om) as get2:
            resp2 = self.client.get(reverse('api_nav_pet_geo'), {'name': '广州'})
        self.assertEqual('ok', resp2.json()['status'])
        self.assertEqual(0, get2.call_count)
        cache.clear()

    def test_weak_hit_falls_back_to_nominatim(self):
        om = self._om_resp([{'name': '朝阳', 'population': 13524,
                             'latitude': 106.5, 'longitude': 29.5, 'admin1': '重庆市'}])
        nom = mock.Mock()
        nom.json.return_value = [
            {'name': '朝阳区', 'type': 'administrative', 'lat': '39.92', 'lon': '116.44',
             'display_name': '朝阳区, 北京市, 中国'},
            {'name': '随机镇', 'type': 'village', 'lat': '1', 'lon': '2', 'display_name': 'x'},
        ]
        with mock.patch('nav.views.requests.get', side_effect=[om, nom]) as get:
            data = self.client.get(reverse('api_nav_pet_geo'), {'name': '朝阳'}).json()
        self.assertEqual('ok', data['status'])
        self.assertEqual('nominatim', data['place']['source'])
        self.assertEqual('朝阳区', data['place']['name'])
        self.assertEqual('北京市', data['place']['region'])
        self.assertEqual(2, get.call_count)

    def test_both_fail_uses_openmeteo_best_then_404(self):
        om = self._om_resp([{'name': '朝阳', 'population': 13524,
                             'latitude': 106.5, 'longitude': 29.5, 'admin1': '重庆市'}])
        nom = mock.Mock()
        nom.json.return_value = []   # Nominatim 无结果
        with mock.patch('nav.views.requests.get', side_effect=[om, nom]):
            data = self.client.get(reverse('api_nav_pet_geo'), {'name': '朝阳'}).json()
        self.assertEqual('open-meteo', data['place']['source'])   # 两路都拿不到才用 om 最高分兜底
        with mock.patch('nav.views.requests.get', side_effect=Exception('网络断开')):
            resp = self.client.get(reverse('api_nav_pet_geo'), {'name': '某某'})
        self.assertEqual(404, resp.status_code)

    def test_missing_name_400(self):
        self.assertEqual(400, self.client.get(reverse('api_nav_pet_geo')).status_code)

    def test_page_uses_geo_endpoint_and_land_cell(self):
        """契约:前端天气全部走本服务端(2026-11-18 换源后不再直连 open-meteo)。

        换源前这条断言盯的是 pet.js 里的 `cell_selection=land`;实况改由
        nav/pet_weather.py 在服务端取数后,规则跟着挪到那边,前端只剩一个代理 URL。
        """
        from .views import _seed_nav_sites
        _seed_nav_sites()
        html = cached_owner_page_html()
        pet_js = _pet_js()
        self.assertIn('pet-geo', html)                    # URL 在模板渲染的配置岛里
        self.assertIn('pet-weather', html)                # 实况也走本服务端(2026-11-18)
        self.assertNotIn('https://api.open-meteo.com/v1/forecast', pet_js)   # 浏览器不许再直连境外源
        self.assertIn('petWindBeaufort', pet_js)
        self.assertNotIn('count=1&language=zh', html)   # 旧的单结果直连不许回来
        wx_py = open(os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                  'pet_weather.py'), encoding='utf-8').read()
        self.assertIn("'cell_selection': 'land'", wx_py)  # 沿海取陆地格点搬到服务端
        self.assertIn('weather.cma.cn', wx_py)           # 主源是中国气象局


class NavPetIpGeoTests(SimpleTestCase):
    """出口 IP 定位兜底(2026-11-20 P0):没选过城市时,天气不该默认写成广州。

    服务端主路是中国气象局 /api/now 的 data.location(按出口 IP 返回当地站点),
    次路 ipwho.is(HTTPS);两路都失败返回 404,前端再退默认城市。这里全 mock 上游,不打网络。
    """

    def setUp(self):
        from django.core.cache import cache
        cache.clear()

    def test_endpoint_ok_and_cached(self):
        from django.core.cache import cache
        place = {'name': '嘉兴', 'region': '浙江', 'lat': 30.73, 'lon': 120.76, 'source': 'cma-ip'}
        with mock.patch('nav.pet_weather.ip_location', return_value=place) as ip:
            data = self.client.get(reverse('api_nav_pet_ip_geo')).json()
        self.assertEqual('ok', data['status'])
        self.assertEqual('嘉兴', data['place']['name'])
        self.assertEqual('浙江', data['place']['region'])
        self.assertEqual(1, ip.call_count)
        with mock.patch('nav.pet_weather.ip_location', return_value=place) as ip2:
            data2 = self.client.get(reverse('api_nav_pet_ip_geo')).json()
        self.assertEqual('ok', data2['status'])
        self.assertEqual(1, ip.call_count)   # 缓存命中:第二次不再打上游
        self.assertEqual(0, ip2.call_count)
        cache.clear()

    def test_endpoint_failure_is_404_not_500(self):
        with mock.patch('nav.pet_weather.ip_location', return_value=None):
            resp = self.client.get(reverse('api_nav_pet_ip_geo'))
        self.assertEqual(404, resp.status_code)
        self.assertEqual('error', resp.json()['status'])

    def test_ip_location_parses_cma_location(self):
        from . import pet_weather
        payload = {'location': {'id': '58452', 'name': '嘉兴', 'path': '中国, 浙江, 嘉兴',
                                'latitude': 30.73, 'longitude': 120.76}}
        with mock.patch.object(pet_weather, '_cma_data', return_value=payload):
            place = pet_weather.ip_location()
        self.assertEqual('嘉兴', place['name'])
        self.assertEqual('浙江', place['region'])
        self.assertAlmostEqual(30.73, place['lat'])
        self.assertEqual('cma-ip', place['source'])

    def test_ip_location_rejects_zero_and_falls_back(self):
        from . import pet_weather
        # (0,0) 是大西洋:绝不能被当成"定位成功"
        with mock.patch.object(pet_weather, '_cma_data',
                               return_value={'location': {'name': 'Null Island',
                                                          'latitude': 0, 'longitude': 0}}), \
                mock.patch.object(pet_weather, '_ipwho_location',
                                  return_value={'name': '上海', 'region': '上海', 'lat': 31.23, 'lon': 121.47,
                                                'source': 'ipwho'}):
            place = pet_weather.ip_location()
        self.assertEqual('上海', place['name'])
        self.assertEqual('ipwho', place['source'])
        # 两路都死 → None(由视图转 404,前端退默认城市)
        with mock.patch.object(pet_weather, '_cma_data', return_value=None), \
                mock.patch.object(pet_weather, '_ipwho_location', return_value=None):
            self.assertIsNone(pet_weather.ip_location())

    def test_ipwho_location_parses_https_payload(self):
        from . import pet_weather
        payload = {'success': True, 'country': '中国', 'region': '浙江省',
                   'city': '嘉兴', 'latitude': 30.75, 'longitude': 120.75}
        with mock.patch('nav.pet_weather.requests.get') as g:
            g.return_value.json.return_value = payload
            place = pet_weather._ipwho_location()
        self.assertTrue(g.call_args[0][0].startswith('https://'))
        self.assertEqual('嘉兴', place['name'])
        self.assertEqual('浙江省', place['region'])
        self.assertEqual('ipwho', place['source'])
        with mock.patch('nav.pet_weather.requests.get') as g:
            g.return_value.json.return_value = {'success': True, 'city': 'Null', 'latitude': 0, 'longitude': 0}
            self.assertIsNone(pet_weather._ipwho_location())
        with mock.patch('nav.pet_weather.requests.get') as g:
            g.return_value.json.return_value = {'success': False, 'city': '北京', 'latitude': 39.9, 'longitude': 116.4}
            self.assertIsNone(pet_weather._ipwho_location())

    def test_front_end_has_validation_and_ip_fallback(self):
        pet_js = _pet_js()
        self.assertIn('petGeoValid', pet_js)
        self.assertIn('petGeoNum', pet_js)
        self.assertIn('petLocateByIp', pet_js)
        self.assertIn('ipGeo', pet_js)
        self.assertIn('navPetCitySrc', pet_js)
        html = self.client.get(reverse('nav_guest')).content.decode('utf-8')
        self.assertIn('/api/nav/pet-ip-geo/', html)   # 访客闸门白名单
        self.assertIn('pet-ip-geo', html)              # 配置岛里的 URL


class NavPetAiTests(TestCase):
    """桌宠 AI(移植 dsh-pet):配置端点 / 对话(记忆+表情包协议) / AI 碎碎念 / 余额。
    未配置接口时聊天/碎碎念一律 400 带 configured=False,前端静默回落本地语录。"""

    def setUp(self):
        from .models import NavAiConfig as C
        C.objects.all().delete()

    def _cfg(self):
        from .models import NavAiConfig as C
        return C.objects.create(base_url='https://api.test', api_key='k', model='m')

    def test_config_get_and_post(self):
        r = self.client.get(reverse('api_nav_pet_ai_config')).json()
        self.assertFalse(r['configured'])
        resp = self.client.post(reverse('api_nav_pet_ai_config'),
                                data=json.dumps({'base_url': 'https://api.deepseek.com',
                                                 'api_key': 'sk-9', 'model': 'deepseek-chat',
                                                 'persona': '毒舌鲸鱼', 'memory_rounds': 8}),
                                content_type='application/json')
        data = resp.json()
        self.assertTrue(data['configured'])
        self.assertEqual(data['persona'], '毒舌鲸鱼')
        self.assertEqual(data['memory_rounds'], 8)

    def test_config_post_keeps_key_when_blank(self):
        self._cfg()
        self.client.post(reverse('api_nav_pet_ai_config'),
                         data=json.dumps({'base_url': 'https://api.test', 'api_key': '',
                                          'model': 'm2'}), content_type='application/json')
        from .models import NavAiConfig as C
        self.assertEqual(C.get_solo().api_key, 'k')
        self.assertEqual(C.get_solo().model, 'm2')

    def test_config_post_truncates_overlong_fields(self):
        resp = self.client.post(reverse('api_nav_pet_ai_config'),
                                data=json.dumps({'base_url': 'https://' + ('a' * 400),
                                                 'api_key': 'k' * 400,
                                                 'model': 'm' * 150}),
                                content_type='application/json')
        self.assertEqual(200, resp.status_code)
        from .models import NavAiConfig as C
        cfg = C.get_solo()
        self.assertEqual(300, len(cfg.base_url))
        # Key 按字节上限截断(ASCII 即 350 字符),落在 512 列宽内
        self.assertEqual(350, len(cfg.api_key))
        self.assertEqual(100, len(cfg.model))

    def test_config_post_persona_only_keeps_interface(self):
        """2026-11-19:人设搬到宠物设置后,保存只提交 persona/memory_rounds。

        老写法无条件写 base_url/model —— 只发人设就会把接口地址和模型清空。
        这里锁住「字段缺省不覆盖」。
        """
        self._cfg()
        resp = self.client.post(reverse('api_nav_pet_ai_config'),
                                data=json.dumps({'persona': '毒舌鲸鱼', 'memory_rounds': 10,
                                                 'model_pet': 'pet-model-x'}),
                                content_type='application/json')
        self.assertEqual(resp.status_code, 200)
        from .models import NavAiConfig as C
        cfg = C.get_solo()
        self.assertEqual('https://api.test', cfg.base_url)
        self.assertEqual('m', cfg.model)
        self.assertEqual('k', cfg.api_key)
        self.assertEqual('毒舌鲸鱼', cfg.pet_persona)
        self.assertEqual(10, cfg.pet_memory_rounds)
        self.assertEqual('pet-model-x', cfg.model_pet)
        # 只发接口字段时,人设也不该被顺手清掉
        self.client.post(reverse('api_nav_pet_ai_config'),
                         data=json.dumps({'base_url': 'https://api.test', 'model': 'm3'}),
                         content_type='application/json')
        self.assertEqual('毒舌鲸鱼', C.get_solo().pet_persona)

    def test_chat_unconfigured_and_sources_dead_returns_400_with_flag(self):
        # 2026-11-10 起:没配 Key 会先试免密钥兜底源;只有兜底也全挂才回 400
        with mock.patch('nav.pet_sources.fallback_chat', return_value=(None, None)):
            resp = self.client.post(reverse('api_nav_pet_chat'),
                                    data=json.dumps({'text': '在吗'}),
                                    content_type='application/json')
        self.assertEqual(400, resp.status_code)
        self.assertFalse(resp.json()['configured'])

    def test_chat_unconfigured_degrades_to_free_source(self):
        with mock.patch('nav.pet_sources.fallback_chat',
                        return_value=('在的在的,你说', 'ownthink')):
            resp = self.client.post(reverse('api_nav_pet_chat'),
                                    data=json.dumps({'text': '在吗'}),
                                    content_type='application/json')
        self.assertEqual(200, resp.status_code)
        data = resp.json()
        self.assertEqual('ok', data['status'])
        self.assertEqual('在的在的,你说', data['reply'])
        self.assertEqual('ownthink', data['source'])
        self.assertTrue(data['degraded'])

    def test_chat_empty_text_rejected(self):
        self._cfg()
        resp = self.client.post(reverse('api_nav_pet_chat'),
                                data=json.dumps({'text': '  '}),
                                content_type='application/json')
        self.assertEqual(400, resp.status_code)

    def test_chat_appends_memory_and_strips_meme(self):
        cfg = self._cfg()
        with mock.patch('nav.ai.chat_with_meta', return_value={
                'content': '你好呀主人\n[图:可爱]', 'reasoning': '我先梳理了人设。',
                'model': 'm-test', 'elapsed_ms': 123}):
            resp = self.client.post(reverse('api_nav_pet_chat'),
                                    data=json.dumps({'text': '打个招呼'}),
                                    content_type='application/json').json()
        self.assertEqual('你好呀主人', resp['reply'])
        self.assertEqual('可爱', resp['meme'])
        self.assertEqual('我先梳理了人设。', resp['reasoning'])
        self.assertEqual('m-test', resp['model'])
        self.assertEqual(123, resp['elapsed_ms'])
        mem = cfg.__class__.get_solo().pet_memory
        self.assertEqual(['user', 'assistant'], [m['role'] for m in mem])
        self.assertNotIn('[图:', mem[-1]['content'])

    def test_chat_meme_name_not_in_pool_is_dropped(self):
        self._cfg()
        with mock.patch('nav.ai.chat_with_meta', return_value={
                'content': '嗯嗯\n[图:不存在的图]', 'reasoning': ''}):
            resp = self.client.post(reverse('api_nav_pet_chat'),
                                    data=json.dumps({'text': 'x'}),
                                    content_type='application/json').json()
        self.assertEqual('嗯嗯\n[图:不存在的图]', resp['reply'])
        self.assertEqual('', resp['meme'])
        self.assertEqual('', resp['reasoning'])

    def test_chat_memory_rounds_truncate(self):
        cfg = self._cfg()
        cfg.pet_memory_rounds = 2
        cfg.save(update_fields=['pet_memory_rounds'])
        history = []
        for i in range(4):
            history.append({'role': 'user', 'content': 'u%d' % i})
            history.append({'role': 'assistant', 'content': 'a%d' % i})
        cfg.pet_memory = history
        cfg.save(update_fields=['pet_memory'])
        with mock.patch('nav.ai.chat_with_meta', return_value={'content': '好', 'reasoning': ''}):
            self.client.post(reverse('api_nav_pet_chat'),
                             data=json.dumps({'text': '最新一句'}),
                             content_type='application/json').json()
        mem = cfg.__class__.get_solo().pet_memory
        self.assertEqual(4, len(mem))   # 2 轮 = 4 条(含本轮)
        self.assertEqual('u3', mem[0]['content'])
        self.assertEqual('最新一句', mem[2]['content'])

    def test_whisper_unconfigured_and_no_quip_returns_400(self):
        with mock.patch('nav.pet_sources.sweet_nothing', return_value=None):
            resp = self.client.post(reverse('api_nav_pet_whisper'), data='{}',
                                    content_type='application/json')
        self.assertEqual(400, resp.status_code)
        self.assertFalse(resp.json()['configured'])

    def test_whisper_unconfigured_uses_quip_source(self):
        with mock.patch('nav.pet_sources.sweet_nothing', return_value='你今天有点怪,怪好看的'):
            data = self.client.post(reverse('api_nav_pet_whisper'), data='{}',
                                    content_type='application/json').json()
        self.assertEqual('ok', data['status'])
        self.assertEqual('你今天有点怪,怪好看的', data['text'])
        self.assertEqual('quip', data['source'])
        self.assertTrue(data['degraded'])

    def test_whisper_returns_text_and_meme(self):
        self._cfg()
        with mock.patch('nav.ai.chat', return_value='今天也要加油哦\n[图:厉害了我的鲸]'):
            resp = self.client.post(reverse('api_nav_pet_whisper'), data='{}',
                                    content_type='application/json').json()
        self.assertEqual('ok', resp['status'])
        self.assertEqual('今天也要加油哦', resp['text'])
        self.assertEqual('厉害了我的鲸', resp['meme'])

    def test_balance_unconfigured_returns_400(self):
        resp = self.client.get(reverse('api_nav_pet_balance'))
        self.assertEqual(400, resp.status_code)
        self.assertFalse(resp.json()['configured'])

    def test_balance_queries_deepseek_and_caches(self):
        self._cfg()
        from django.core.cache import cache
        cache.delete('nav_pet_balance')
        fake = mock.Mock(status_code=200)
        fake.json.return_value = {'is_available': True,
                                  'balance_infos': [{'currency': 'CNY', 'total_balance': '42.50'}]}
        with mock.patch('nav.ai.requests.get', return_value=fake) as mocked:
            data = self.client.get(reverse('api_nav_pet_balance')).json()
            self.assertEqual('ok', data['status'])
            self.assertEqual('42.50', data['total_balance'])
            # 第二次命中缓存,不再打外部接口
            self.client.get(reverse('api_nav_pet_balance'))
            self.assertEqual(1, mocked.call_count)
        cache.delete('nav_pet_balance')

    def test_template_renders_pet_ai_ui(self):
        self._cfg()
        html = cached_owner_page_html()
        pet_js = _pet_js()
        self.assertIn('id="petAiModal"', html)            # 弹窗壳仍在模板
        self.assertIn('data-on-click="petAiOpen"', html)   # 顶栏入口:data-on-click 委托
        self.assertIn('navPetAiUrls', html)               # URL 配置岛在模板
        self.assertIn('petAiChatOpen', pet_js)
        self.assertIn('navPetAiWhisper', pet_js)
        self.assertIn('查看余额（AI）', pet_js)
        self.assertIn('快捷问答…', pet_js)
        self.assertIn('聊天窗口…', pet_js)


class NavPetAiUnitTests(TestCase):
    """ai.py 桌宠函数的纯单元行为:人设拼装 / 记忆截断 / 时间上下文。"""

    def test_pet_memory_append_keeps_n_rounds(self):
        from .ai import pet_memory_append
        mem = pet_memory_append([], 'hi', 'yo', rounds=1)
        self.assertEqual(2, len(mem))
        mem = pet_memory_append(mem, 'hi2', 'yo2', rounds=1)
        self.assertEqual(2, len(mem))
        self.assertEqual('hi2', mem[-2]['content'])

    def test_build_pet_messages_defaults_and_history(self):
        from .ai import build_pet_messages, PET_DEFAULT_PERSONA
        msgs = build_pet_messages('在吗', memory=[{'role': 'user', 'content': '早'}])
        self.assertEqual('system', msgs[0]['role'])
        self.assertIn(PET_DEFAULT_PERSONA[:6], msgs[0]['content'])
        self.assertEqual([('user', '早'), ('user', '在吗')],
                         [(m['role'], m['content']) for m in msgs[1:]])

    def test_pet_time_context_has_date_and_weekday(self):
        from .ai import pet_time_context
        ctx = pet_time_context()
        self.assertIn('星期', ctx)
        self.assertIn('年', ctx)


class PetChatThinkTests(SimpleTestCase):
    """AI 思考过程:后端透传 reasoning,前端默认折叠、点击后独立展开。"""

    def test_chat_meta_extracts_content_and_reasoning(self):
        from . import ai as nav_ai
        resp = mock.Mock(status_code=200)
        resp.json.return_value = {'choices': [{'message': {
            'content': '回答正文', 'reasoning_content': '先判断用户意图，再组织答复。'}}]}
        with mock.patch('nav.ai.get_config', return_value={
                'base_url': 'http://x/v1', 'api_key': 'k', 'model': 'm'}), \
                mock.patch('nav.ai.requests.post', return_value=resp):
            meta = nav_ai.chat_with_meta([])
        self.assertEqual('回答正文', meta['content'])
        self.assertEqual('先判断用户意图，再组织答复。', meta['reasoning'])
        self.assertEqual('m', meta['model'])
        self.assertIsInstance(meta['elapsed_ms'], int)
        self.assertGreaterEqual(meta['elapsed_ms'], 0)

    def test_chat_compat_returns_content_only(self):
        from . import ai as nav_ai
        resp = mock.Mock(status_code=200)
        resp.json.return_value = {'choices': [{'message': {
            'content': '正文', 'reasoning': '内部推理'}}]}
        with mock.patch('nav.ai.get_config', return_value={
                'base_url': 'http://x/v1', 'api_key': 'k', 'model': 'm'}), \
                mock.patch('nav.ai.requests.post', return_value=resp):
            self.assertEqual('正文', nav_ai.chat([]))

    def test_pet_js_collapse_contract(self):
        js = _pet_js()
        css = static_text('css/nav-sites.css')
        for frag in ('function petChatThinkBlock', 'nav-pet-think-toggle',
                      'reasoning', 'detail.hidden'):
            self.assertIn(frag, js)
        self.assertIn('.nav-pet-think-detail', css)

    def test_chat_render_switches_and_modal_return(self):
        """2026-11-19 用户三条:思考详情可在设置里隐藏、复制按钮默认不显示、
        点其他设置返回后聊天窗不能被永久关掉(只让位、关完还原)。"""
        js = _pet_js()
        for frag in (
                '#petPaneChat', '💬 聊天',
                'id="navPetChatReasoningCk"', 'id="navPetChatCopyCk"',
                "window.navStorageGet('navPetChatReasoning') !== '0'",
                "window.navStorageGet('navPetChatCopy') === '1'",
                'const showReasoning', 'const showCopy',
                "localStorage.setItem('navPetChatReasoning'",
                "localStorage.setItem('navPetChatCopy'",
                'if (m.role === \'pet\' && showCopy)',
                'if (m.reasoning && showReasoning)',
                'petChatSuspendForModal()', 'let petChatSuspended',
                "addEventListener('hidden.bs.modal'",
                'if (!petChatSuspended) return;',
                'petChatWindowOpen(true)'):
            self.assertIn(frag, js)
        # 2026-11-19 第二轮:宠物设置也不再豁免(两窗叠着会互相压住),统一让位返场
        self.assertNotIn("id === 'navPetSettingsModal') return", js)
        self.assertIn("document.getElementById('navPetChatSetPop').classList.remove('show');", js)
        self.assertIn("dialog.style.overflow = 'hidden'", js)   # 弹窗自身不再多出一条系统白滚动条
        css = static_text('css/nav-sites.css')
        self.assertIn('#navPetSettingsModal .modal-body::-webkit-scrollbar', css)
        self.assertIn('scrollbar-width: thin', css)
        self.assertIn('flex-wrap: wrap', css)
        # 旧写法(任何弹窗都永久 close)不能回潮
        self.assertNotIn("if (ev.target && ev.target.id === 'navPetSettingsModal') return;\n        petChatWindowClose();", js)

    def test_suggest_names_never_render_undefined(self):
        """2026-12-05 用户反馈:气泡念成「你常打开:undefined」。
        最近/星标只存 url,卡片可能已被懒加载藏起或删除,navCardInfo 返回 null 时
        必须用域名兜底,不能直接把 undefined 拼进文案。"""
        js = _pet_js()
        self.assertIn('function petUrlName(url)', js)
        self.assertIn("navCardInfo(freq.url) || { name: petUrlName(freq.url), url: freq.url }", js)
        self.assertIn("freqInfo.name || petUrlName(freqInfo.url)", js)
        self.assertIn("fresh.name || petUrlName(fresh.url)", js)
        self.assertNotIn("(navCardInfo(freq.url) || freq)", js)

    def test_settings_tabs_merged_to_three_groups(self):
        """阶段四 4.2:6 个页签合成 3 组;原 6 个 pane ID 保留为组内容器,控件契约不变。"""
        js = _pet_js()
        for target in ('#petPaneStyle', '#petPaneChatAll', '#petPaneInfo'):
            self.assertIn('data-bs-target="%s"' % target, js)
        self.assertEqual(3, js.count('data-bs-target="#petPane'))
        for pane in ('petPaneLook', 'petPaneAct', 'petPaneChat', 'petPaneSnd', 'petPaneRem', 'petPaneWx'):
            self.assertIn('id="%s"' % pane, js)
            self.assertNotIn('id="%s" role="tabpanel"' % pane, js)
        self.assertEqual(8, js.count('class="nav-pet-set-sub"'))
        css = static_text('css/nav-sites.css')
        self.assertIn('#navPetSettingsModal .nav-pet-set-sub', css)

    def test_persona_memory_moved_into_pet_settings(self):
        """2026-11-19 用户要求:桌宠人设/记忆轮数/碎碎念走 AI 从 AI 接口弹窗搬到宠物设置。

        三项都跟桌宠自己有关,和「接口地址 / 模型」不是一回事;搬家后 AI 弹窗只能剩接口设置。
        """
        js = _pet_js()
        for frag in ('id="petAiPersona"', 'id="petAiRounds"', 'id="petAiModelPet"',
                     'id="petAiModelPetBtn"', 'id="petAiModelPetMenu"',
                     'id="petAiWhisperOn"',
                     'id="navPetPersonaSave"', 'id="navPetPersonaHint"',
                     'function petPersonaSave', 'function petPersonaLoad',
                     'petAiPost(PET_AI_URLS.config, {', 'model_pet: mp ?', 'petPersonaLoad()',
                     'petAiPrefetchModels', 'petAiRenderTaskModelMenus'):
            self.assertIn(frag, js)
        tpl = open(os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                'templates', 'nav', 'nav_sites.html'), encoding='utf-8').read()
        self.assertNotIn('id="petAiPersona"', tpl)
        self.assertNotIn('id="petAiRounds"', tpl)
        self.assertNotIn('id="petAiModelPet"', tpl)   # 桌宠模型也在宠物设置里改
        self.assertNotIn('id="petAiWhisperOn"', tpl)
        # 2026-12-02:分类模型也从 AI 接口弹窗搬走(去 AI 找网站),这里不再提示去哪改
        self.assertNotIn('高级：按任务分配模型', tpl)

    def test_clear_chat_history_in_pet_settings(self):
        """2026-11-19 用户要求:宠物设置里也要能清空聊天记录。

        记录只在本机 localStorage(`navPetChatHistoryV1`),删了没有服务端副本,
        所以先弹 navConfirm 再清;聊天窗开着时顺手重绘成空态。
        """
        js = _pet_js()
        for frag in ('id="navPetChatClearInSet"', 'id="navPetChatClearHint"',
                     'function petChatClearAll', 'petChatHistory = []',
                     'petChatSaveHistory();', "T('petcore.clear_title', {}, '清空聊天记录？')",
                     'window.navConfirm({'):
            self.assertIn(frag, js)


class NavPetEvolutionShopFishTests(TestCase):
    """形态进化 / 积分商店 / 钓鱼(2026-10-25 brainstorm 落地):纯本机零 AI,契约读 pet.js。"""

    def test_pet_js_contract(self):
        js = _pet_js()
        for frag in ('PET_TIERS', 'function petTierIdx()', 'function petIdleUnlocked()',
                     'PET_QUOTES_TEEN', 'PET_QUOTES_MATURE', 'PET_QUOTES_LEGEND',
                     '进化!我现在是', 'petTier().size',
                     'PET_SHOP_ITEMS', 'function petShopBuy', 'function petShopEquip',
                     'petApplyShopLook', 'navPetShop', "navPetHat",
                     'PET_RARE', "petModalGroup(T('petcore.rare_group', {}, '✨ 稀有(已解锁)'), PET_RARE)",
                     'function petFish', 'deadFound' if False else '钓到一条肥鱼'):
            self.assertIn(frag, js, frag)
        # 台词分档真的接进了 petSay
        self.assertIn('const quotes = petTier().quotes || PET_QUOTES;', js)
        # 闲置轮换按解锁过滤(点播不受限)
        self.assertIn("keys.filter(function(k) { return unlocked.indexOf(k) !== -1; })", js)
        # 恢复默认还原商店外观
        self.assertIn("'navPetChime', 'navPetNotify', 'navPetSpeak', 'navPetHat', 'navPetShop'", js)
        # 页面带帽子样式
        self.assertIn('.nav-pet-hat', static_text('css/nav-sites.css'))


class NavPetAmbienceKbdTests(TestCase):
    """氛围三件套(白噪音/开合音效/气泡脸色)+ 节日全家桶 + 键盘流(2026-10-25,全零 AI)。"""

    def test_pet_ambience_contract(self):
        js = _pet_js()
        for frag in ('function petNoiseStart', 'function petNoiseStop', "PET_FESTIVALS_LUNAR",
                     'function petLanternApply', 'lantern', 'function petMoodColor',
                     'window.petUiSound', "navPetUiSound", "程序员节(1024)", '吃腊八粥',
                     'navPetUiSoundCk', "navPetChime', 'navPetNotify', 'navPetSpeak', 'navPetHat', 'navPetShop', 'navPetUiSound'"):
            self.assertIn(frag, js, frag)
        # 农历节日是实时换算(calendar 库),不再按年硬编码
        self.assertIn('function petLunarFest', js)
        self.assertIn('calendar.solar2lunar', js)
        self.assertIn("'1-1':", js)
        self.assertNotIn('2026-03-03', js)   # 旧的按年硬编码表不许回来
        html = cached_owner_page_html()
        # 2026-12-05 起三件套按需注入:页面里留下的是名字列表(顺序=加载顺序),硬标签不再有
        # 2026-12-31:calendar-converter / china-cities 拆出主链,用到时再按需加载
        self.assertIn("['pet-core', 'pet-wxchip', 'pet']", html)
        self.assertIn('window.navLoadPet', html)
        self.assertIn('window.navLoadPetCalendar', html)
        self.assertIn('navLoadPetCalendar', js)
        self.assertIn('calendar-converter.js', html)
        self.assertIn('window.navLoadPetCities', html)
        self.assertIn('navLoadPetCities', js)
        self.assertIn('china-cities.js', html)

    def test_shim_ui_sound_hooks(self):
        shim = open(os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                 'static', 'bootstrap-shim.js'), encoding='utf-8').read()
        for frag in ("uiSound('open')", "uiSound('close')", 'show.bs.modal', 'show.bs.offcanvas',
                     'show.bs.dropdown'):
            self.assertIn(frag, shim, frag)

    def test_kbd_flow_contract(self):
        sf = _stars_js()
        for frag in ('kbdCatIdx', 'kbdClearCand', '数字切大类', "querySelectorAll('#navToc .toc-item')"):
            self.assertIn(frag, sf, frag)


class NavPetCityListTests(TestCase):
    """桌宠天气中国城市列表(2026-10-26 点单):省市两连选,选中直连经纬度。"""

    def test_marks(self):
        html = cached_owner_page_html()
        # 2026-12-05 起三件套按需注入,页面留名字列表;2026-12-31 起城市列表也拆出主链
        self.assertIn("['pet-core', 'pet-wxchip', 'pet']", html)
        self.assertIn('navLoadPetCities', html)
        # 省市两个下拉在 pet.js 动态搭的设置弹窗里(服务端 HTML 里没有),
        # id 契约由下面的 test_pet_js_and_data_contract 盯
        self.assertIn('navLoadPet', html)

    def test_pet_js_and_data_contract(self):
        import os as _os
        js = _pet_js()
        for frag in ('navPetProvSel', 'navPetCitySel', 'navPetCityLat', 'navPetCityLon',
                     'window.PET_CN_CITIES', 'petCitySelSync', 'petCityEnsureLoaded', 'navLoadPetCities'):
            self.assertIn(frag, js, frag)
        # 数据:覆盖 34 省级区划,坐标合理范围
        data = open(_os.path.join(_os.path.dirname(_os.path.abspath(__file__)),
                                  'static', 'js', 'china-cities.js'), encoding='utf-8').read()
        for frag in ('广州', '乌鲁木齐', '拉萨', '台北', '哈尔滨'):
            self.assertIn(frag, data, frag)
        self.assertEqual(31 + 1, data.count("': [["), '省级键数量(30 省/区 + 港澳台合并 + 直辖市)')


class PetMenuConsolidationTests(SimpleTestCase):
    """桌宠右键菜单 2026-11-07 收口:24 项平铺(高度 800px+,超一屏)→ 4 高频 + 4 分组。

    断言的是**结构**,不是像素:顶层直挂 4 项、4 个分组子菜单、24 个动作一个不少、
    子菜单样式在位。像素高度由真浏览器验收(1440×900)。
    """

    def _js(self):
        return static_text('js/pet.js')

    def _css(self):
        return static_text('css/nav-sites.css')

    def test_four_frequent_actions_sit_on_top(self):
        body = self._js().split('petMenu.innerHTML =', 1)[1].split("document.body.appendChild(petMenu)", 1)[0]
        # 顶层 = 不缩进在 petSub(...) 参数里的那些:行首 8 空格 + petMenuItem(
        # 2026-11-24:用户要求「设置」不再走二级 —— 顶层多了 设置 / 再见(=4 常用 + 2)
        direct = [ln for ln in body.splitlines() if ln.startswith('        petMenuItem(')]
        self.assertEqual(6, len(direct), direct)
        self.assertIn("petMenuItem('settings'", body)
        self.assertIn("petMenuItem('off'", body)

    def test_four_submenus_with_expected_labels(self):
        js = self._js()
        # 2026-11-24:「设置」提成一级直达,子菜单剩三组
        self.assertEqual(3, js.count("petSub(T("))
        for label in ('演出与声音', '互动与聊天', '导航帮手'):
            self.assertIn(label, js)

    def test_no_action_was_lost(self):
        js = self._js()
        actions = ('random', 'actions', 'meme', 'noise-wave', 'noise-rain', 'walk', 'sleep',
                   'say', 'aichat', 'feed', 'fish', 'status', 'suggest', 'openstar', 'blindbox',
                   'basket', 'shop', 'weather', 'balance', 'stats', 'home', 'settings',
                   'whisper', 'off')
        for action in actions:
            with self.subTest(action=action):
                self.assertIn("petMenuItem('%s'" % action, js)

    def test_submenu_styles_and_hover_hook_exist(self):
        css = self._css()
        for rule in ('#navPetMenu .pet-sub-list', '#navPetMenu .pet-sub.open > .pet-sub-list',
                     '#navPetMenu .pet-sub.flip > .pet-sub-list'):
            self.assertIn(rule, css)
        js = self._js()
        # 悬停展开 + 越界向左翻,两个都在;悬停必须只认真鼠标 pointerover
        self.assertIn("petMenu.addEventListener('pointerover'", js)
        self.assertIn("if (e.pointerType !== 'mouse'", js)
        self.assertNotIn("petMenu.addEventListener('mouseover'", js)
        self.assertIn("classList.add('flip')", js)

    def test_touch_submenu_tap_not_hijacked(self):
        """2026-12-21:修复移动端点子菜单直接误触列表项(点「导航帮手」直接开天气)。
        触屏不触发悬停展开;子菜单在菜单内联展开(position:static),菜单自己限高滚动,
        不再用负 margin 把列表拉到父项上方盖住手指的点击点。"""
        js = self._js()
        self.assertIn("if (getComputedStyle(list).position === 'static') {", js)
        self.assertIn("petMenu.style.top = Math.max(48, window.innerHeight - 8 - mr.height) + 'px';", js)
        self.assertIn("petMenu.scrollTop += lr.bottom - mr2.bottom + 8;", js)
        self.assertIn('petMenu.scrollTop = 0;', js)
        css = self._css()
        mobile = css.split('@media (max-width: 575.98px), (hover: none)', 1)[1].split('/* 表情包浮层', 1)[0]
        self.assertIn('overflow-y: auto;', mobile)
        self.assertIn('overscroll-behavior: contain;', mobile)
        self.assertIn('max-height: calc(100dvh - 56px);', mobile)
        self.assertIn('position: static;', mobile)
        self.assertIn('#navPetMenu .pet-sub-list .dropdown-item { padding-left: 1.5rem; }', mobile)
        # 静态内联分支必须在桌面负 margin 上移代码之前 return,避免手机也走位移逻辑
        static_branch = js.split("if (getComputedStyle(list).position === 'static') {", 1)[1].split('// 横向:右侧空间不够就向左翻', 1)[0]
        self.assertIn('return;', static_branch)
        self.assertNotIn('marginTop = -shift', static_branch)


class NavPetFallbackSourceTests(SimpleTestCase):
    """零密钥兜底源解析(2026-11-10):三个公共接口的坑都在这里钉死。

    原则:解析失败一律返回 None,由调用方静默回落 —— 第三方返回什么脏数据都不该冒到气泡上。
    测试全程 mock 掉网络,不打真实请求。
    """

    def _src(self):
        from . import pet_sources
        return pet_sources

    def test_clean_strips_placeholders_and_caps(self):
        src = self._src()
        self.assertEqual('你好 呀', src._clean('你好{br}呀{face:9}'))
        self.assertEqual(300, len(src._clean('鲸' * 900)))

    def test_ownthink_never_sends_blank_appid(self):
        """空 appid 会被判 appid为空,所以「有值才加参数」。"""
        src = self._src()
        payload = {'data': {'type': 'text', 'info': {'text': '在的'}}}
        with mock.patch('nav.pet_sources._get_json', return_value=payload) as g:
            self.assertEqual('在的', src.ownthink_chat('在吗'))
        self.assertNotIn('appid', g.call_args[0][1])
        with mock.patch('nav.pet_sources._get_json', return_value=payload) as g2:
            src.ownthink_chat('在吗', appid='abc')
        self.assertEqual('abc', g2.call_args[0][1]['appid'])

    def test_ownthink_accepts_legacy_numeric_type(self):
        """老版 data.type 是数字 5000,新版是字符串 'text',两个都要认。"""
        src = self._src()
        for t in ('text', 5000):
            with self.subTest(type=t):
                payload = {'data': {'type': t, 'info': {'text': '都算文本'}}}
                with mock.patch('nav.pet_sources._get_json', return_value=payload):
                    self.assertEqual('都算文本', src.ownthink_chat('在吗'))

    def test_ownthink_ad_reply_is_dropped(self):
        """免费语料夹推广句时桌宠嘴里不能出现店铺/加群,命中就当没拿到。"""
        src = self._src()
        for bad in ('去奥龙霸斯淘宝店睇睇啦～', '加群 123456 私聊', 'www.abc.com 有优惠'):
            with self.subTest(bad=bad):
                payload = {'data': {'type': 'text', 'info': {'text': bad}}}
                with mock.patch('nav.pet_sources._get_json', return_value=payload):
                    self.assertIsNone(src.ownthink_chat('在吗'))

    def test_ownthink_non_text_type_is_none(self):
        src = self._src()
        payload = {'data': {'type': 'image', 'info': {'text': '图'}}}
        with mock.patch('nav.pet_sources._get_json', return_value=payload):
            self.assertIsNone(src.ownthink_chat('在吗'))

    def test_fallback_chat_uses_ownthink_or_local(self):
        src = self._src()
        with mock.patch('nav.pet_sources.ownthink_chat', return_value='思知在'):
            self.assertEqual(('思知在', 'ownthink'), src.fallback_chat('在吗'))
        with mock.patch('nav.pet_sources.ownthink_chat', return_value=None):
            reply, source = src.fallback_chat('在吗')
        self.assertEqual('local', source)
        self.assertTrue(reply and reply in src._LOCAL_REPLIES)
        self.assertFalse(hasattr(src, 'qingyunke_chat'))
        self.assertFalse(hasattr(src, '_QINGYUNKE_URL'))

    def test_all_upstream_urls_are_https(self):
        from . import pet_sources, pet_weather
        for url in (pet_sources._OWNTHINK_URL, pet_sources._SWEET_URL, pet_sources._ICIBA_URL,
                    pet_weather._CMA_BASE, pet_weather._CMA_STATION_URL, pet_weather._IPWHO_URL):
            self.assertTrue(url.startswith('https://'), url)

    def test_sweet_nothing_takes_first_non_empty_line(self):
        src = self._src()
        with mock.patch('nav.pet_sources._get_text', return_value='\n\n  你是我的小确幸  \n第二行'):
            self.assertEqual('你是我的小确幸', src.sweet_nothing())
        with mock.patch('nav.pet_sources._get_text', return_value=''):
            self.assertIsNone(src.sweet_nothing())

    def test_timeout_is_short_and_cleaning_caps_length(self):
        """兜底源永远不该让人等:超时上限钉在 5 秒内,回复限长 300。"""
        src = self._src()
        self.assertLessEqual(src._PET_SRC_TIMEOUT, 5)
        self.assertGreater(src._PET_WX_TIMEOUT, src._PET_SRC_TIMEOUT)   # 天气富数据放宽,聊天源不放宽
        self.assertEqual(300, len(src._clean('鲸' * 900)))


class NavPetBriefTests(TestCase):
    """天气第二行(空气 + 明日)与每日英语(2026-11-10 P1/P2)。

    两条硬要求:解析错就返回 None(不猜、不显示脏数据);视图两边都空才报错,
    单边可用时仍要给出半份信息 —— 附加信息不该拖累天气主气泡。
    """

    def _src(self):
        from . import pet_sources
        return pet_sources

    def test_aqi_label_maps_cn_standard_bands(self):
        src = self._src()
        for value, label in ((0, '优'), (50, '优'), (51, '良'), (120, '轻度'),
                             (180, '中度'), (260, '重度'), (400, '严重')):
            with self.subTest(value=value):
                self.assertEqual(label, src.aqi_label(value))
        self.assertEqual('', src.aqi_label(None))

    def test_air_quality_parses_current_values(self):
        src = self._src()
        payload = {'current': {'european_aqi': 42.4, 'pm2_5': 12.34}}
        with mock.patch('nav.pet_sources._get_json', return_value=payload) as g:
            got = src.air_quality(23.1, 113.3)
        self.assertEqual({'value': 42, 'label': '优', 'pm25': 12.3}, got)
        params = g.call_args[0][1]
        self.assertEqual(23.1, params['latitude'])
        self.assertIn('european_aqi', params['current'])

    def test_air_quality_none_when_missing(self):
        src = self._src()
        with mock.patch('nav.pet_sources._get_json', return_value={'current': {}}):
            self.assertIsNone(src.air_quality(1, 2))
        with mock.patch('nav.pet_sources._get_json', return_value=None):
            self.assertIsNone(src.air_quality(1, 2))

    def test_daily_forecast_uses_tomorrow_index(self):
        src = self._src()
        payload = {'daily': {'time': ['2026-11-10', '2026-11-11'],
                             'weather_code': [0, 3],
                             'temperature_2m_max': [12.9, 11.1],
                             'temperature_2m_min': [0.2, 0.5],
                             'precipitation_probability_max': [0, 20],
                             'uv_index_max': [3.2, 3.0]}}
        with mock.patch('nav.pet_sources._get_json', return_value=payload):
            got = src.daily_forecast(39.9, 116.4)
        self.assertEqual('2026-11-11', got['date'])
        self.assertEqual((11, 1, 20), (got['tmax'], got['tmin'], got['rain']))
        self.assertEqual(3.0, got['uv'])  # round(3.15,1) 会被浮点表示坑,测试用整值

    def test_daily_forecast_truncated_payload_is_none(self):
        src = self._src()
        with mock.patch('nav.pet_sources._get_json', return_value={'daily': {'time': ['x']}}):
            self.assertIsNone(src.daily_forecast(1, 2))

    def test_daily_english_parses_and_requires_english(self):
        src = self._src()
        payload = {'content': 'Frost paints the land.', 'note': '霜给大地刷上银色。'}
        with mock.patch('nav.pet_sources._get_json', return_value=payload):
            self.assertEqual({'en': 'Frost paints the land.', 'zh': '霜给大地刷上银色。'},
                             src.daily_english())
        with mock.patch('nav.pet_sources._get_json', return_value={'note': '只有译文'}):
            self.assertIsNone(src.daily_english())

    def test_brief_reuses_weather_cache_with_city_name(self):
        """2026-12-18:brief 调 weather_cached 必须带城市名 —— 缓存键含显示名,不带就命中不了实况那次。"""
        from django.core.cache import cache
        cache.clear()
        calls = []

        def fake_weather(lat, lon, name=''):
            calls.append(name)
            return {'temp': 13, 'text': '晴', 'source': 'cma',
                    'tomorrow': {'date': '2026-12-19', 'text': '多云', 'tmax': 11, 'tmin': 5}}

        with mock.patch('nav.pet_weather.weather', side_effect=fake_weather), \
                mock.patch('nav.pet_sources.air_quality', return_value={'value': 30, 'label': '优'}):
            live = self.client.get(reverse('api_nav_pet_weather'),
                                   {'lat': 30.75, 'lon': 120.75, 'name': '嘉兴'}).json()
            brief = self.client.get(reverse('api_nav_pet_brief'),
                                    {'lat': 30.75, 'lon': 120.75, 'name': '嘉兴'}).json()
        self.assertEqual('ok', live['status'])
        self.assertEqual('ok', brief['status'])
        self.assertEqual(['嘉兴'], calls)          # brief 命中实况那次缓存,上游只打了一次
        self.assertEqual('多云', brief['tomorrow']['text'])
        # 不带 name 的老调用方式仍能工作(各走各的键),不能 500
        cache.clear()
        calls.clear()
        with mock.patch('nav.pet_weather.weather', side_effect=fake_weather), \
                mock.patch('nav.pet_sources.air_quality', return_value=None):
            brief2 = self.client.get(reverse('api_nav_pet_brief'),
                                     {'lat': 30.75, 'lon': 120.75}).json()
        self.assertEqual('ok', brief2['status'])
        self.assertEqual([''], calls)

    def test_js_passes_city_name_and_marks_server_stale(self):
        js = _pet_js()
        brief = slice_between(js, 'function petWeatherBrief(', 'function petWeather()')
        self.assertIn("const nm = String((p && p.name) || (saved && saved.name) || '').trim();", brief)
        self.assertIn("(nm ? '&name=' + encodeURIComponent(nm) : '')", brief)
        fetch = slice_between(js, 'function petWeatherFromServer(', 'function petFetchJson(')
        self.assertIn('const stale = !!wx.stale;', fetch)
        self.assertIn('if (!stale) {', fetch)      # 服务端 stale 快照不写回本地新鲜缓存
        self.assertIn('}, stale);', fetch)         # 气泡上仍要标「非实时(缓存)」

    def test_brief_view_returns_partial_payload(self):
        from django.core.cache import cache
        cache.clear()
        with mock.patch('nav.pet_sources.air_quality', return_value={'value': 58, 'label': '良'}), \
                mock.patch('nav.pet_weather.weather_cached', return_value=None), \
                mock.patch('nav.pet_sources.daily_forecast', return_value=None):
            data = self.client.get(reverse('api_nav_pet_brief'), {'lat': 23.1, 'lon': 113.3}).json()
        self.assertEqual('ok', data['status'])
        self.assertEqual('良', data['aqi']['label'])
        self.assertIsNone(data['tomorrow'])

    def test_brief_carries_alarms_from_weather_cache(self):
        """2026-12-18 P7:brief 顺手把实况缓存里的预警带给桌宠气泡(最多 4 条),不额外打上游。"""
        from django.core.cache import cache
        cache.clear()
        many = [{'id': str(i), 'title': 't%d' % i, 'type': '大风', 'level': '黄色',
                 'severity': 'yellow', 'effective': '2026/12/18 16:00'} for i in range(6)]
        with mock.patch('nav.pet_sources.air_quality', return_value={'value': 30, 'label': '优'}), \
                mock.patch('nav.pet_weather.weather_cached', return_value={'temp': 7, 'alarms': many}) as wc, \
                mock.patch('nav.pet_sources.daily_forecast', return_value=None):
            data = self.client.get(reverse('api_nav_pet_brief'),
                                   {'lat': 43.83, 'lon': 87.62, 'name': '乌鲁木齐'}).json()
        self.assertEqual('ok', data['status'])
        self.assertEqual(4, len(data['alarms']))
        self.assertEqual('大风', data['alarms'][0]['type'])
        self.assertEqual('乌鲁木齐', wc.call_args[0][2])
        cache.clear()
        with mock.patch('nav.pet_sources.air_quality', return_value={'value': 30, 'label': '优'}), \
                mock.patch('nav.pet_weather.weather_cached', return_value={'temp': 7}), \
                mock.patch('nav.pet_sources.daily_forecast', return_value=None):
            data2 = self.client.get(reverse('api_nav_pet_brief'), {'lat': 30.75, 'lon': 120.75}).json()
        self.assertEqual([], data2['alarms'])          # 无预警/老数据:统一空列表

    def test_brief_fresh_bypasses_cache_with_cooldown(self):
        """2026-12-18 P8:brief 也认 fresh=1(跳过 30 分钟缓存 + 15 秒冷却锁),并把 fresh 传给实况缓存。"""
        from django.core.cache import cache
        cache.clear()
        calls = []

        def fake_aqi(lat, lon):
            calls.append(1)
            return {'value': 30 + len(calls), 'label': '优'}

        with mock.patch('nav.pet_sources.air_quality', side_effect=fake_aqi), \
                mock.patch('nav.pet_weather.weather_cached', return_value={'temp': 7}) as wc, \
                mock.patch('nav.pet_sources.daily_forecast', return_value=None):
            a = self.client.get(reverse('api_nav_pet_brief'),
                                {'lat': 30.75, 'lon': 120.75, 'name': '嘉兴'}).json()
            b = self.client.get(reverse('api_nav_pet_brief'),
                                {'lat': 30.75, 'lon': 120.75, 'name': '嘉兴'}).json()
            c = self.client.get(reverse('api_nav_pet_brief'),
                                {'lat': 30.75, 'lon': 120.75, 'name': '嘉兴', 'fresh': '1'}).json()
            d = self.client.get(reverse('api_nav_pet_brief'),
                                {'lat': 30.75, 'lon': 120.75, 'name': '嘉兴', 'fresh': '1'}).json()
        self.assertEqual(2, len(calls))            # 首次 + 手动刷新;冷却锁内第三次不再取
        self.assertEqual(31, a['aqi']['value'])
        self.assertEqual(31, b['aqi']['value'])    # 普通第二次命中缓存
        self.assertEqual(32, c['aqi']['value'])    # fresh 拿到新值
        self.assertEqual(32, d['aqi']['value'])    # 冷却期内读缓存
        self.assertEqual(2, wc.call_count)         # 冷缓存那次 + 手动刷新那次;命中 brief 缓存的请求不再打实况
        self.assertFalse(wc.call_args_list[0][1].get('fresh'))
        self.assertTrue(wc.call_args_list[1][1].get('fresh'))
        self.assertTrue(cache.get('nav_pet_brief_30.75_120.75:freshlock'))

    def test_brief_view_rejects_bad_coords_and_all_dead(self):
        from django.core.cache import cache
        cache.clear()
        self.assertEqual(400, self.client.get(reverse('api_nav_pet_brief')).status_code)
        self.assertEqual(400, self.client.get(reverse('api_nav_pet_brief'),
                                              {'lat': 999, 'lon': 0}).status_code)
        with mock.patch('nav.pet_sources.air_quality', return_value=None), \
                mock.patch('nav.pet_weather.weather_cached', return_value=None), \
                mock.patch('nav.pet_sources.daily_forecast', return_value=None):
            self.assertEqual(502, self.client.get(reverse('api_nav_pet_brief'),
                                                  {'lat': 23.1, 'lon': 113.3}).status_code)

    def test_daily_en_view_ok_and_dead(self):
        from django.core.cache import cache
        cache.clear()
        with mock.patch('nav.pet_sources.daily_english',
                        return_value={'en': 'Hello there.', 'zh': '你好。'}):
            data = self.client.get(reverse('api_nav_pet_daily_en')).json()
        self.assertEqual('ok', data['status'])
        self.assertEqual('Hello there.', data['en'])
        cache.clear()
        with mock.patch('nav.pet_sources.daily_english', return_value=None):
            self.assertEqual(502, self.client.get(reverse('api_nav_pet_daily_en')).status_code)

    def test_menu_and_js_hooks_present(self):
        js = _pet_js()
        for marker in ("petMenuItem('dailyen'", "action === 'dailyen'",
                       'function petWeatherBrief(', 'function petDailyEn(',
                       'PET_AI_URLS.brief', 'PET_AI_URLS.dailyEn'):
            self.assertIn(marker, js)


class NavPetWeatherSourceTests(SimpleTestCase):
    """天气换源(2026-11-18):中国气象局优先,Open-Meteo 兜底 —— 只测纯逻辑,不联网。

    换源依据见 nav/pet_weather.py 文件头:国内 open-meteo 首包 8.38s 超时,气象局
    /api/now 0.18s;而气象局的 ?name=/?lat=&lon= 参数不生效(恒按出口 IP 回当地站点),
    所以选站必须本地做,这里把选站规则钉死,免得以后有人「顺手」改成传参。
    """

    def _wx(self):
        from . import pet_weather
        return pet_weather

    def test_station_pick_by_distance_and_name(self):
        wx = self._wx()
        rows = [
            {'id': '58452', 'name': '嘉兴', 'lat': 30.73, 'lon': 120.76,
             'level': 2, 'location': '浙江,嘉兴'},
            {'id': '54511', 'name': '北京', 'lat': 39.81, 'lon': 116.47,
             'level': 0, 'location': '北京,北京'},
            {'id': '54324', 'name': '朝阳', 'lat': 41.55, 'lon': 120.43,
             'level': 2, 'location': '辽宁,朝阳'},
            {'id': '54433', 'name': '朝阳', 'lat': 39.95, 'lon': 116.50,
             'level': 3, 'location': '北京,朝阳'},
            # 上海没有同名站,市气象站叫「徐家汇」—— 城市表里一大票这种
            {'id': '58362', 'name': '徐家汇', 'lat': 31.20, 'lon': 121.44,
             'level': 1, 'location': '上海,上海'},
        ]
        self.assertEqual('54511', wx.pick_station(39.80, 116.45, '', rows)['id'])
        self.assertEqual('58452', wx.pick_station(30.7, 120.8, '嘉兴', rows)['id'])
        # 同名:有坐标按距离(北京朝阳区),没坐标按 level(辽宁朝阳市,地级市优先)
        self.assertEqual('54433', wx.pick_station(39.9, 116.4, '朝阳', rows)['id'])
        self.assertEqual('54324', wx.pick_station(None, None, '朝阳', rows)['id'])
        self.assertIsNone(wx.pick_station(None, None, '', rows))    # 无坐标又没名字:不乱猜
        self.assertIsNone(wx.pick_station(30, 120, '查无此地', rows))   # 100km,超出兜底半径
        # 没有同名站时,60km 内退到最近站(上海→徐家汇);再远就不硬套
        self.assertEqual('58362', wx.pick_station(31.23, 121.47, '上海', rows)['id'])
        self.assertIsNone(wx.pick_station(50, 90, '查无此地', rows))

    def test_in_china_bbox(self):
        wx = self._wx()
        for lat, lon in ((30.75, 120.75), (22.3, 114.17), (43.8, 87.6)):
            self.assertTrue(wx.in_china(lat, lon))
        for lat, lon in ((51.5, -0.12), (1.35, 103.8), (None, None)):
            self.assertFalse(wx.in_china(lat, lon))

    def test_weather_prefers_cma_and_falls_back(self):
        wx = self._wx()
        with mock.patch.object(wx, 'cma_weather', return_value={'source': 'cma'}), \
                mock.patch.object(wx, 'open_meteo_weather') as om:
            self.assertEqual('cma', wx.weather(30.75, 120.75)['source'])
            om.assert_not_called()
        with mock.patch.object(wx, 'cma_weather', return_value=None), \
                mock.patch.object(wx, 'open_meteo_weather', return_value={'source': 'open-meteo'}):
            self.assertEqual('open-meteo', wx.weather(30.75, 120.75)['source'])
        # 海外直接走 Open-Meteo:别拿国内最近站点硬套伦敦
        with mock.patch.object(wx, 'cma_weather', side_effect=AssertionError('海外不该查国内站点')), \
                mock.patch.object(wx, 'open_meteo_weather', return_value={'source': 'open-meteo'}):
            self.assertEqual('open-meteo', wx.weather(51.5, -0.12)['source'])

    def test_cma_weather_parses_now_and_tomorrow(self):
        wx = self._wx()
        station = {'id': '58452', 'name': '嘉兴', 'lat': 30.73, 'lon': 120.76,
                   'level': 2, 'location': '浙江,嘉兴'}
        now = {'location': {'name': '嘉兴'},
               'now': {'temperature': 13.2, 'feelst': 11.0, 'humidity': 62,
                       'windSpeed': 3.5, 'windScale': '3级'}}
        view = {'lastUpdate': _today_stamp('15:45'), 'daily': [
            {'date': '2026/11/18', 'high': 15, 'low': 6, 'dayText': '晴', 'nightText': '晴'},
            {'date': '2026/11/19', 'high': 11, 'low': 5, 'dayText': '多云'}]}
        with mock.patch.object(wx, 'pick_station', return_value=station), \
                mock.patch.object(wx, '_cma_data', side_effect=[now, view]):
            out = wx.cma_weather(30.75, 120.75)
        self.assertEqual(13, out['temp'])        # 13.2 → 13:四舍五入,不用银行家舍入
        self.assertEqual(11, out['feels'])
        self.assertEqual('晴', out['text'])
        self.assertEqual('15:45', out['obs'])
        self.assertEqual(13, out['windKmh'])     # 3.5 m/s → 12.6 → 13 km/h
        self.assertEqual(11, out['tomorrow']['tmax'])
        self.assertEqual('多云', out['tomorrow']['text'])

    def test_cma_weather_maps_whole_week_without_extra_request(self):
        """view 整包本来就带 7 天,以前只取 daily[0]/daily[1];扩 days 不该多发一个请求。"""
        wx = self._wx()
        station = {'id': '58452', 'name': '嘉兴', 'lat': 30.73, 'lon': 120.76,
                   'level': 2, 'location': '浙江,嘉兴'}
        now = {'now': {'temperature': 13.2, 'feelst': 11.0, 'humidity': 62,
                       'windSpeed': 3.5, 'windScale': '3级'}}
        daily = [
            {'date': '2026/12/18', 'high': 8.4, 'low': 4.2, 'dayText': '中雨', 'nightText': '小雨',
             'dayCode': 8, 'nightCode': 7},
            {'date': '2026/12/19', 'high': 6.6, 'low': 0.5, 'dayText': '多云', 'nightText': '晴',
             'dayCode': 1, 'nightCode': 0},
        ] + [{'date': '2026/12/%d' % d, 'high': 10 + i, 'low': 2 + i, 'dayText': '晴',
              'nightText': '多云', 'dayCode': 0, 'nightCode': 1}
             for i, d in enumerate((20, 21, 22, 23, 24))]
        alarm = [{'id': '33000041600000_20261218160000', 'title': '嘉兴市气象台发布大风黄色预警[III级/较重]',
                  'signaltype': '大风', 'signallevel': '黄色', 'effective': '2026/12/18 16:00',
                  'eventType': '11B06', 'severity': 'YELLOW', 'type': 'p0007003'}]
        view = {'lastUpdate': _today_stamp('15:45'), 'daily': daily, 'alarm': alarm}
        with mock.patch.object(wx, 'pick_station', return_value=station), \
                mock.patch.object(wx, '_cma_data', side_effect=[now, view]) as cma:
            out = wx.cma_weather(30.75, 120.75, '嘉兴')
        self.assertEqual(2, cma.call_count)        # 实况 + view 两次,没有第三个请求
        self.assertEqual(1, len(out['alarms']))
        self.assertEqual('yellow', out['alarms'][0]['severity'])
        self.assertEqual('大风', out['alarms'][0]['type'])
        self.assertEqual('2026/12/18 16:00', out['alarms'][0]['effective'])
        self.assertIn('大风黄色预警', out['alarms'][0]['title'])
        self.assertEqual(7, len(out['days']))
        self.assertEqual('2026-12-18', out['days'][0]['date'])   # 斜杠统一成短横
        self.assertEqual('2026-12-24', out['days'][6]['date'])
        self.assertEqual(8, out['days'][0]['tmax'])               # 8.4 → 8,四舍五入不用银行家舍入
        self.assertEqual(4, out['days'][0]['tmin'])
        self.assertEqual('中雨', out['days'][0]['text'])
        self.assertEqual('小雨', out['days'][0]['nightText'])
        self.assertEqual(8, out['days'][0]['code'])
        self.assertEqual(7, out['days'][0]['nightCode'])
        self.assertIsNone(out['days'][0]['rain'])                 # 官方源没有降水概率,不编
        # tomorrow 与 days[1] 同源,老字段保持兼容
        self.assertEqual('2026-12-19', out['tomorrow']['date'])
        self.assertEqual('多云', out['tomorrow']['text'])
        self.assertEqual(7, out['tomorrow']['tmax'])              # 6.6 → 7
        self.assertEqual(1, out['tomorrow']['tmin'])              # 0.5 → 1

    def test_cma_alarms_normalized_sorted_and_garbage_skipped(self):
        """2026-12-18 P3:view.alarm 实测结构 → 统一 alarms;按红>橙>黄>蓝排;缺 severity 从中文级别认;坏条目跳过。"""
        wx = self._wx()
        raw = [
            {'id': 'a', 'title': '某某县气象台发布暴雨蓝色预警', 'signaltype': '暴雨',
             'signallevel': '蓝色', 'effective': '2026/12/18 06:00', 'severity': 'BLUE'},
            {'id': 'b', 'title': '省气象台发布高温红色预警', 'signaltype': '高温',
             'signallevel': '红色', 'effective': '2026/12/18 10:00'},          # 缺 severity
            {'id': 'c', 'title': '市气象台发布大风黄色预警', 'signaltype': '大风',
             'signallevel': '黄色', 'effective': '2026/12/18 16:42', 'severity': 'YELLOW'},
            {'id': 'd', 'title': '  '},                                        # 空标题:跳过
            'not-a-dict', None,
            {'id': 'e', 'title': '市气象台发布暴雨橙色预警', 'signaltype': '暴雨',
             'signallevel': '橙色', 'effective': '2026/12/18 09:00', 'severity': 'ORANGE'},
        ]
        out = wx._cma_alarms(raw)
        self.assertEqual(['red', 'orange', 'yellow', 'blue'], [x['severity'] for x in out])
        self.assertEqual(['b', 'e', 'c', 'a'], [x['id'] for x in out])
        self.assertEqual('大风', out[2]['type'])
        self.assertEqual('2026/12/18 16:42', out[2]['effective'])
        self.assertEqual([], wx._cma_alarms(None))
        self.assertEqual([], wx._cma_alarms([]))
        self.assertEqual([], wx._cma_alarms('oops'))            # 非列表:当没有
        # 未知级别不硬认成红/橙;最多 6 条
        many = [{'title': 't%d' % i, 'severity': 'PURPLE'} for i in range(9)]
        got = wx._cma_alarms(many)
        self.assertEqual(6, len(got))
        self.assertEqual('', got[0]['severity'])

    def test_open_meteo_asks_seven_days_and_maps_days(self):
        wx = self._wx()
        payload = {
            'current': {'temperature_2m': 5.4, 'apparent_temperature': 3.1, 'relative_humidity_2m': 70,
                        'weather_code': 3, 'wind_speed_10m': 9.0, 'time': '2026-12-18T14:00'},
            'daily': {
                'time': ['2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21',
                         '2026-12-22', '2026-12-23', '2026-12-24'],
                'weather_code': [3, 61, 0, 1, 2, 3, 95],
                'temperature_2m_max': [6.2, 8.0, 9.0, 10.0, 11.0, 12.0, 13.0],
                'temperature_2m_min': [1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0],
                'precipitation_probability_max': [20, 80, 0, 0, 10, 30, 90],
                'uv_index_max': [2.0, 1.5, 3.0, 3.0, 2.0, 2.0, 1.0],
            }}
        with mock.patch.object(wx, '_om_json', return_value=payload) as om:
            out = wx.open_meteo_weather(51.5, -0.12)
        self.assertEqual(7, om.call_args[0][0]['forecast_days'])   # 2 → 7:同一个请求带回整周
        self.assertEqual(7, len(out['days']))
        self.assertEqual([], out['alarms'])                        # 境外源没有预警字段,统一空列表
        self.assertEqual('小雨', out['days'][1]['text'])           # 61 → 小雨
        self.assertEqual(80, out['days'][1]['rain'])
        self.assertEqual(1.5, out['tomorrow']['uv'])
        self.assertEqual('2026-12-19', out['tomorrow']['date'])

    def test_weather_sets_fetched_at(self):
        wx = self._wx()
        before = int(time.time())
        with mock.patch.object(wx, 'cma_weather', return_value={'source': 'cma', 'temp': 10}):
            out = wx.weather(30.75, 120.75, '嘉兴')
        self.assertEqual('cma', out['source'])
        self.assertGreaterEqual(out['fetched_at'], before)
        self.assertLessEqual(out['fetched_at'], int(time.time()))

    def test_weather_cached_returns_stale_snapshot_when_upstream_down(self):
        """2026-12-18 stale-if-error:上游挂了先顶 12 小时内的旧快照并标 stale,没有才 None。"""
        wx = self._wx()
        from django.core.cache import cache
        cache.clear()
        fresh = {'temp': 13, 'text': '晴', 'source': 'cma', 'fetched_at': 1700000000}
        with mock.patch.object(wx, 'weather', return_value=dict(fresh)):
            got = wx.weather_cached(30.75, 120.75, '嘉兴')
        self.assertEqual(13, got['temp'])
        self.assertFalse(got.get('stale'))
        key = wx._wx_key(30.75, 120.75, '嘉兴')
        # 新鲜缓存命中:再调不打上游
        with mock.patch.object(wx, 'weather', side_effect=AssertionError('缓存命中不该打上游')):
            self.assertEqual(13, wx.weather_cached(30.75, 120.75, '嘉兴')['temp'])
        # 新鲜缓存已过期(模拟被清):上游又挂了 → 12 小时内的旧快照顶上,标 stale
        cache.delete(key)
        with mock.patch.object(wx, 'weather', return_value=None):
            stale = wx.weather_cached(30.75, 120.75, '嘉兴')
        self.assertEqual(13, stale['temp'])
        self.assertTrue(stale['stale'])
        self.assertIsNone(cache.get(key))                 # stale 不写回新鲜缓存,下次仍会重试
        # 旧快照也没了(12 小时外) → 才返回 None
        cache.delete(key + ':stale')
        with mock.patch.object(wx, 'weather', return_value=None):
            self.assertIsNone(wx.weather_cached(30.75, 120.75, '嘉兴'))

    def test_forecast_om_parses_days_hourly_and_sun_times(self):
        wx = self._wx()
        payload = {
            'timezone': 'Asia/Shanghai', 'utc_offset_seconds': 28800,
            'current': {'time': '2026-12-18T15:00', 'temperature_2m': 7.7, 'weather_code': 51, 'is_day': 1},
            'daily': {
                'time': ['2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21',
                         '2026-12-22', '2026-12-23', '2026-12-24'],
                'weather_code': [51, 61, 0, 1, 2, 3, 95],
                'temperature_2m_max': [8.0, 9.0, 10.0, 11.0, 12.0, 13.0, 14.0],
                'temperature_2m_min': [4.0, 3.0, 2.0, 1.0, 0.0, 1.0, 2.0],
                'precipitation_probability_max': [95, 80, 10, 0, 0, 20, 60],
                'sunrise': ['2026-12-18T06:48', '2026-12-19T06:49', '2026-12-20T06:49',
                            '2026-12-21T06:50', '2026-12-22T06:50', '2026-12-23T06:51', '2026-12-24T06:51'],
                'sunset': ['2026-12-18T16:58', '2026-12-19T16:58', '2026-12-20T16:59',
                           '2026-12-21T16:59', '2026-12-22T17:00', '2026-12-23T17:00', '2026-12-24T17:01'],
            },
            'hourly': {
                'time': ['2026-12-18T15:00', '2026-12-18T16:00', '2026-12-18T17:00'],
                'temperature_2m': [7.7, 7.3, 6.8],
                'weather_code': [51, 61, 3],
                'precipitation_probability': [95, 80, 30],
                'is_day': [1, 1, 0],
                'wind_speed_10m': [14.1, 12.0, 9.6],
            },
        }
        with mock.patch.object(wx, '_om_json', return_value=payload) as om:
            fc = wx.forecast_om(30.75, 120.75)
        params = om.call_args[0][0]
        self.assertEqual(24, params['forecast_hours'])     # 限定当前起 24 小时,不要整周 168 小时
        self.assertEqual(7, params['forecast_days'])
        self.assertEqual('auto', params['timezone'])
        self.assertEqual(7, len(fc['days']))
        self.assertEqual('06:48', fc['sunrise'])
        self.assertEqual('16:58', fc['sunset'])
        self.assertEqual('06:49', fc['nextSunrise'])        # 明天日出:日落后倒计时用
        self.assertEqual(28800, fc['tzOffset'])             # 当地时区偏移,日出日落页按此刻算太阳位置(P18)
        self.assertEqual(3, len(fc['hourly']))
        self.assertEqual('15:00', fc['hourly'][0]['time'])
        self.assertEqual(8, fc['hourly'][0]['temp'])        # 7.7 → 8
        self.assertEqual('毛毛雨', fc['hourly'][0]['text'])  # 51 → 毛毛雨
        self.assertEqual(95, fc['hourly'][0]['rain'])
        self.assertTrue(fc['hourly'][0]['isDay'])
        self.assertFalse(fc['hourly'][2]['isDay'])
        self.assertEqual('15:00', fc['now']['time'])
        self.assertEqual(8, fc['now']['temp'])

    def test_forecast_cached_stale_if_error(self):
        wx = self._wx()
        from django.core.cache import cache
        cache.clear()
        fresh = {'source': 'open-meteo', 'days': [{'date': '2026-12-18'}], 'hourly': [],
                 'sunrise': '06:48', 'sunset': '16:58', 'fetched_at': 1700000000}
        with mock.patch.object(wx, 'forecast_om', return_value=dict(fresh)) as f, \
                mock.patch.object(wx, '_with_cma_days', side_effect=lambda fc, *a, **k: fc):
            got = wx.forecast_cached(30.75, 120.75)
        self.assertEqual(1, f.call_count)
        self.assertEqual('06:48', got['sunrise'])
        key = wx._fc_key(30.75, 120.75)
        cache.delete(key)
        # 上游全挂(OM 无 + 不在国内,不走 CMA 降级)→ 12 小时旧快照顶上并标 stale
        with mock.patch.object(wx, 'forecast_om', return_value=None), \
                mock.patch.object(wx, 'in_china', return_value=False):
            stale = wx.forecast_cached(30.75, 120.75)
        self.assertTrue(stale['stale'])
        self.assertIsNone(cache.get(key))          # stale 不写回新鲜缓存
        cache.delete(key + ':stale')
        with mock.patch.object(wx, 'forecast_om', return_value=None), \
                mock.patch.object(wx, 'in_china', return_value=False):
            self.assertIsNone(wx.forecast_cached(30.75, 120.75))

    def test_sun_times_matches_open_meteo_and_handles_polar(self):
        """2026-12-18 P4:本地日照公式与 Open-Meteo 同日实测(06:48/16:58)差 ≤2 分钟;极夜返回空。"""
        from datetime import date
        wx = self._wx()
        rise, setm = wx.sun_times(date(2026, 12, 18), 30.75, 120.75)
        self.assertRegex(rise, r'^\d{2}:\d{2}$')
        self.assertRegex(setm, r'^\d{2}:\d{2}$')

        def mins(hm):
            h, m = hm.split(':')
            return int(h) * 60 + int(m)

        self.assertLessEqual(abs(mins(rise) - mins('06:48')), 2)
        self.assertLessEqual(abs(mins(setm) - mins('16:58')), 2)
        self.assertEqual(('', ''), wx.sun_times(date(2026, 12, 18), 80.0, 20.0))   # 北极圈内 12 月极夜
        self.assertEqual(('', ''), wx.sun_times(date(2026, 12, 18), 'bad', 120.75))
        self.assertEqual(('', ''), wx.sun_times(date(2026, 12, 18), 30.75, 999.0))

    def test_forecast_falls_back_to_cma_days_and_local_sun_when_om_down(self):
        """境外预报源挂了:国内用 CMA days + 本地推算日出日落兜底,逐小时留空;境外直接 None。"""
        from datetime import date
        wx = self._wx()
        cma_days = [{'date': '2026-12-18', 'text': '中雨', 'tmax': 8, 'tmin': 4, 'rain': None},
                    {'date': '2026-12-19', 'text': '多云', 'tmax': 7, 'tmin': 1, 'rain': None}]
        with mock.patch.object(wx, 'forecast_om', return_value=None), \
                mock.patch.object(wx, 'weather_cached', return_value={'days': cma_days}) as wc, \
                mock.patch.object(wx, '_china_today', return_value=date(2026, 12, 18)):
            fc = wx.forecast(30.75, 120.75, '嘉兴')
        self.assertEqual('cma-fallback', fc['source'])
        self.assertEqual(cma_days, fc['days'])
        self.assertEqual([], fc['hourly'])
        self.assertRegex(fc['sunrise'], r'^\d{2}:\d{2}$')
        self.assertRegex(fc['sunset'], r'^\d{2}:\d{2}$')
        self.assertRegex(fc['nextSunrise'], r'^\d{2}:\d{2}$')
        self.assertEqual(wx.sun_times(date(2026, 12, 19), 30.75, 120.75)[0], fc['nextSunrise'])   # 明天日出
        self.assertEqual(8 * 3600, fc['tzOffset'])         # 降级预报固定东八区,日出日落页照样按此刻算(P18)
        self.assertIsInstance(fc['fetched_at'], int)
        self.assertEqual('嘉兴', wc.call_args[0][2])           # name 透传到实况缓存,命中同一条 CMA 记录
        # 境外:不走国内兜底
        with mock.patch.object(wx, 'forecast_om', return_value=None):
            self.assertIsNone(wx.forecast(51.5, -0.12, 'London'))
        # 国内但 CMA 也没数据:只有日出日落仍可给(至少日照页能看);全无才 None
        with mock.patch.object(wx, 'forecast_om', return_value=None), \
                mock.patch.object(wx, 'weather_cached', return_value=None), \
                mock.patch.object(wx, '_china_today', return_value=date(2026, 12, 18)):
            only_sun = wx.forecast(30.75, 120.75, '')
        self.assertEqual('cma-fallback', only_sun['source'])
        self.assertRegex(only_sun['sunrise'], r'^\d{2}:\d{2}$')

    def test_forecast_merges_cma_days_with_om_rain_for_china(self):
        """2026-12-18 P12:国内 OM 预报回来后,days 换成气象局官方(带 nightText)+ 借 OM 降水概率。"""
        wx = self._wx()
        om = {'source': 'open-meteo',
              'days': [{'date': '2026-12-18', 'text': '小雨', 'nightText': '', 'code': 61,
                        'nightCode': None, 'tmax': 9, 'tmin': 3, 'rain': 95},
                       {'date': '2026-12-19', 'text': '多云', 'nightText': '', 'code': 2,
                        'nightCode': None, 'tmax': 10, 'tmin': 4, 'rain': 10}],
              'hourly': [{'time': '15:00', 'temp': 8}],
              'sunrise': '06:48', 'sunset': '16:58', 'nextSunrise': '06:49', 'fetched_at': 1}
        cma = [{'date': '2026-12-18', 'text': '中雨', 'nightText': '小雨', 'code': 8, 'nightCode': 7,
                'tmax': 8, 'tmin': 4, 'rain': None},
               {'date': '2026-12-19', 'text': '多云', 'nightText': '晴', 'code': 1, 'nightCode': 0,
                'tmax': 7, 'tmin': 1, 'rain': None},
               {'date': '2026-12-24', 'text': '晴', 'nightText': '多云', 'code': 0, 'nightCode': 1,
                'tmax': 14, 'tmin': 2, 'rain': None}]
        with mock.patch.object(wx, 'forecast_om', return_value=dict(om)), \
                mock.patch.object(wx, 'weather_cached', return_value={'days': cma}) as wc:
            fc = wx.forecast(30.75, 120.75, '嘉兴')
        self.assertEqual('cma', fc['daysSource'])
        self.assertEqual('嘉兴', wc.call_args[0][2])            # name 透传,才能命中实况那条 CMA 缓存
        self.assertEqual(3, len(fc['days']))
        d0 = fc['days'][0]
        self.assertEqual('中雨', d0['text'])                     # 文字取气象局官方
        self.assertEqual('小雨', d0['nightText'])                # OM 没有的夜间文字补上了
        self.assertEqual((8, 4), (d0['tmax'], d0['tmin']))       # 高低温与实况同源
        self.assertEqual(95, d0['rain'])                         # 降水概率借 OM 的(按日期对齐)
        self.assertEqual(10, fc['days'][1]['rain'])
        self.assertEqual('晴', fc['days'][2]['text'])
        self.assertIsNone(fc['days'][2]['rain'])                 # OM 没给这天:不编
        self.assertEqual([{'time': '15:00', 'temp': 8}], fc['hourly'])   # 逐小时/日出日落原样保留
        self.assertEqual('06:48', fc['sunrise'])
        self.assertEqual(1, om['fetched_at'])
        self.assertNotIn('daysSource', om)                        # 不改入参原字典

    def test_forecast_keeps_om_days_without_cma_or_abroad(self):
        wx = self._wx()
        om = {'source': 'open-meteo', 'days': [{'date': '2026-12-18', 'text': '小雨', 'tmax': 9, 'tmin': 3, 'rain': 95}],
              'hourly': [], 'sunrise': '06:48', 'sunset': '16:58'}
        with mock.patch.object(wx, 'forecast_om', return_value=dict(om)), \
                mock.patch.object(wx, 'weather_cached', return_value=None):
            fc = wx.forecast(30.75, 120.75, '嘉兴')
        self.assertEqual('open-meteo', fc['source'])
        self.assertNotIn('daysSource', fc)
        self.assertEqual('小雨', fc['days'][0]['text'])
        self.assertEqual(1, len(fc['days']))
        with mock.patch.object(wx, 'forecast_om', return_value=dict(om)), \
                mock.patch.object(wx, 'weather_cached') as wc:
            out2 = wx.forecast(51.5, -0.12, 'London')
        wc.assert_not_called()                                  # 境外不碰 CMA
        self.assertEqual('小雨', out2['days'][0]['text'])
        # 合并函数本身的边角:空/坏数据
        self.assertEqual([], wx._merge_days([], []))
        self.assertEqual([], wx._merge_days(None, None))
        self.assertEqual('x', wx._merge_days(['bad'], [{'date': '2026-12-18', 'text': 'x', 'rain': 5}])[0]['text'])

    def test_forecast_cached_caches_degraded_forecast_briefly(self):
        """降级预报只缓存 300 秒(境外源恢复后尽快换回带逐小时的完整预报);完整预报 1800 秒。"""
        from django.core.cache import cache
        wx = self._wx()
        cache.clear()
        fb = {'source': 'cma-fallback', 'days': [], 'hourly': [], 'sunrise': '06:49', 'sunset': '16:58'}
        with mock.patch.object(wx, 'forecast', return_value=dict(fb)), \
                mock.patch.object(wx.cache, 'set') as st:
            wx.forecast_cached(30.75, 120.75, '嘉兴')
        self.assertEqual(300, st.call_args_list[0][0][2])
        cache.clear()
        full = {'source': 'open-meteo', 'days': [], 'hourly': [], 'sunrise': '06:48', 'sunset': '16:58'}
        with mock.patch.object(wx, 'forecast', return_value=dict(full)), \
                mock.patch.object(wx.cache, 'set') as st:
            wx.forecast_cached(30.75, 120.75, '嘉兴')
        self.assertEqual(1800, st.call_args_list[0][0][2])

    def test_manual_fresh_bypasses_cache_with_15s_cooldown(self):
        """2026-12-18 P6:fresh=True 跳过缓存重打上游;15 秒冷却期内再 fresh 只读缓存,不能当放大器。"""
        from django.core.cache import cache
        wx = self._wx()
        cache.clear()
        calls = []

        def fake_weather(lat, lon, name=''):
            calls.append(1)
            return {'temp': 10 + len(calls), 'text': '晴', 'source': 'cma'}

        with mock.patch.object(wx, 'weather', side_effect=fake_weather):
            first = wx.weather_cached(30.75, 120.75, '嘉兴')
            normal = wx.weather_cached(30.75, 120.75, '嘉兴')
            fresh = wx.weather_cached(30.75, 120.75, '嘉兴', fresh=True)
            again = wx.weather_cached(30.75, 120.75, '嘉兴', fresh=True)   # 冷却锁内:按缓存读
        self.assertEqual(1, len(calls)) if False else None
        self.assertEqual(2, len(calls))            # 首次 + 手动刷新各打一次
        self.assertEqual(10 + 1, first['temp'])
        self.assertEqual(10 + 1, normal['temp'])   # 普通读命中缓存
        self.assertEqual(10 + 2, fresh['temp'])    # 刷新拿到新值并写回缓存
        self.assertEqual(10 + 2, again['temp'])    # 冷却期内不再打上游
        self.assertTrue(cache.get(wx._wx_key(30.75, 120.75, '嘉兴') + ':freshlock'))
        # 冷却锁过期后又能刷
        cache.delete(wx._wx_key(30.75, 120.75, '嘉兴') + ':freshlock')
        with mock.patch.object(wx, 'weather', side_effect=fake_weather):
            third = wx.weather_cached(30.75, 120.75, '嘉兴', fresh=True)
        self.assertEqual(3, len(calls))
        self.assertEqual(10 + 3, third['temp'])

        # 预报同样语义(用自己的冷却锁,不和实况抢)
        cache.clear()
        f_calls = []

        def fake_forecast(lat, lon, name='', **kwargs):
            f_calls.append(1)
            return {'source': 'open-meteo', 'days': [], 'hourly': [len(f_calls)], 'sunrise': '06:48', 'sunset': '16:58'}

        with mock.patch.object(wx, 'forecast', side_effect=fake_forecast):
            a = wx.forecast_cached(30.75, 120.75, '嘉兴')
            b = wx.forecast_cached(30.75, 120.75, '嘉兴', fresh=True)
            c = wx.forecast_cached(30.75, 120.75, '嘉兴', fresh=True)
        self.assertEqual(2, len(f_calls))
        self.assertEqual([1], a['hourly'])
        self.assertEqual([2], b['hourly'])
        self.assertEqual([2], c['hourly'])

    def test_fresh_flag_wired_in_views(self):
        from django.core.cache import cache
        cache.clear()
        with mock.patch('nav.pet_weather.weather_cached',
                        return_value={'temp': 10, 'text': '晴'}) as wc:
            self.client.get(reverse('api_nav_pet_weather'),
                            {'lat': 30.75, 'lon': 120.75, 'name': '嘉兴', 'fresh': '1'})
        self.assertTrue(wc.call_args[1].get('fresh'))
        with mock.patch('nav.pet_weather.weather_cached',
                        return_value={'temp': 10, 'text': '晴'}) as wc:
            self.client.get(reverse('api_nav_pet_weather'), {'lat': 30.75, 'lon': 120.75})
        self.assertFalse(wc.call_args[1].get('fresh'))
        with mock.patch('nav.pet_weather.forecast_cached',
                        return_value={'source': 'open-meteo', 'days': [], 'hourly': [],
                                      'sunrise': '06:48', 'sunset': '16:58'}) as fc:
            self.client.get(reverse('api_nav_pet_forecast'),
                            {'lat': 30.75, 'lon': 120.75, 'name': '嘉兴', 'fresh': '1'})
        self.assertTrue(fc.call_args[1].get('fresh'))
        self.assertEqual('嘉兴', fc.call_args[0][2])

    def test_forecast_view_ok_bad_coords_and_down(self):
        from django.core.cache import cache
        cache.clear()
        with mock.patch('nav.pet_weather.forecast_cached',
                        return_value={'source': 'open-meteo', 'days': [{'date': '2026-12-18'}],
                                      'hourly': [], 'sunrise': '06:48', 'sunset': '16:58'}) as fc_mock:
            data = self.client.get(reverse('api_nav_pet_forecast'),
                                   {'lat': 30.75, 'lon': 120.75, 'name': ' 嘉兴 '}).json()
        self.assertEqual('ok', data['status'])
        self.assertEqual('06:48', data['forecast']['sunrise'])
        self.assertEqual((30.75, 120.75, '嘉兴'), fc_mock.call_args[0])   # name 透传给降级预报复用实况缓存
        self.assertEqual(400, self.client.get(reverse('api_nav_pet_forecast')).status_code)
        self.assertEqual(400, self.client.get(reverse('api_nav_pet_forecast'),
                                              {'lat': 'x', 'lon': 0}).status_code)
        with mock.patch('nav.pet_weather.forecast_cached', return_value=None):
            self.assertEqual(502, self.client.get(reverse('api_nav_pet_forecast'),
                                                  {'lat': 30.75, 'lon': 120.75}).status_code)
        # 模板:URL 配置岛 + 访客只读白名单都要有 forecast(否则访客态被前端闸门拦掉)
        html = nav_text('templates/nav/nav_sites.html')
        self.assertIn('"forecast": "{% url \'api_nav_pet_forecast\' %}"', html)
        self.assertIn("'/api/nav/pet-forecast/',", html)

    def test_js_weather_cache_layer_is_localstorage_multi_city(self):
        """2026-12-18 前端状态层:localStorage 多城市快照、单在途、切城丢弃旧响应、两档降级。"""
        js = _pet_js()
        block = slice_between(js, '// 天气前端状态层(2026-12-18', 'function petWeatherFromServer(')
        for frag in ("const PET_WX_LS = 'navPetWxCacheV2';",
                     'const PET_WX_FRESH_MS = 30 * 60000;',
                     'const PET_WX_STALE_MS = 12 * 3600000;',
                     'const PET_WX_CACHE_MAX = 6;',
                     'let petWxInflight = {};',
                     'window.navStorageGet(PET_WX_LS)',
                     'localStorage.setItem(PET_WX_LS, JSON.stringify(m))',
                     'for (let i = PET_WX_CACHE_MAX; i < keys.length; i++) delete m[keys[i]];'):
            self.assertIn(frag, block)
        self.assertNotIn('sessionStorage', block)      # 关标签页不丢
        fetch = slice_between(js, 'function petWeatherFromServer(', 'function petFetchJson(')
        for frag in ('if (!fresh && petWxInflight[key]) return petWxInflight[key];',
                     'if (key !== petWxKey(petGeoSaved() || {})) return;',
                     'petWeatherCacheWrite(key, snap);',
                     'snap.days = wx.days;'):
            self.assertIn(frag, fetch)
        by_city = slice_between(js, 'function petWeatherByCity(', 'function petWeather() {')
        # 手输城市也按坐标缓存(petWxKey(geo));以前传城市名当键,下次按坐标读永远读不到
        self.assertIn('petWxKey({ lat: p.lat, lon: p.lon })', by_city)
        w = slice_between(js, 'function petWeather() {', '// ===== 页面状态联动')
        for frag in ('if (cache && now - cache.t < PET_WX_FRESH_MS) {',
                     'if (petWxInflight[ckey]) return;',
                     'if (cache && now - cache.t < PET_WX_STALE_MS) {',
                     'showedOld = true;',
                     'if (showedOld) return;'):
            self.assertIn(frag, w)

    def test_cma_weather_keeps_user_city_name(self):
        """选了「上海」就该显示上海,不能因为气象站叫徐家汇就把气泡改叫徐家汇。"""
        wx = self._wx()
        station = {'id': '58362', 'name': '徐家汇', 'lat': 31.20, 'lon': 121.44,
                   'level': 1, 'location': '上海,上海'}
        now = {'now': {'temperature': 18, 'feelst': 18, 'humidity': 60,
                       'windSpeed': 2.0, 'windScale': '2级'}}
        view = {'lastUpdate': _today_stamp('15:45'),
                'daily': [{'date': '2026/11/18', 'high': 20, 'low': 12, 'dayText': '多云'}]}
        with mock.patch.object(wx, 'pick_station', return_value=station), \
                mock.patch.object(wx, '_cma_data', side_effect=[now, view]):
            out = wx.cma_weather(31.23, 121.47, '上海')
        self.assertEqual('上海', out['place'])
        self.assertEqual('上海', out['region'])

    def test_in_china_covers_sansha(self):
        wx = self._wx()
        self.assertTrue(wx.in_china(16.83, 112.33))     # 三沙:原先 17.5 的下界把它挡在外面
        self.assertFalse(wx.in_china(10.0, 110.0))

    def test_now_ok_rejects_missing_and_stale(self):
        wx = self._wx()
        self.assertTrue(wx._now_ok({'now': {'temperature': 12.6}, 'lastUpdate': _today_stamp('16:05')}))
        self.assertFalse(wx._now_ok({'now': {'temperature': 9999.0}}))          # 缺测
        self.assertFalse(wx._now_ok({'now': {'temperature': 12.0},
                                     'lastUpdate': '2025/04/23 21:17'}))  # 停更
        self.assertFalse(wx._now_ok(None))

    def test_cma_weather_skips_dead_station(self):
        """湖州只有 K5454,常年在 9999/停更:必须顺延到长兴,不能把 9999 传给前端。"""
        wx = self._wx()
        dead = {'id': 'K5454', 'name': '湖州', 'lat': 30.86, 'lon': 120.05,
                'level': 3, 'location': '浙江,湖州'}
        live = {'id': '58443', 'name': '长兴', 'lat': 30.91, 'lon': 119.91,
                'level': 3, 'location': '浙江,长兴'}
        bad = {'now': {'temperature': 9999.0}, 'lastUpdate': '2025/04/23 21:17'}
        good = {'now': {'temperature': 12.6, 'feelst': 12.0, 'humidity': 55,
                        'windSpeed': 2.5, 'windScale': '2级'},
                'lastUpdate': _today_stamp('16:05')}
        view = {'lastUpdate': _today_stamp('16:05'),
                'daily': [{'date': '2026/11/18', 'high': 15, 'low': 6, 'dayText': '晴'}]}
        with mock.patch.object(wx, 'pick_station', return_value=dead), \
                mock.patch.object(wx, 'station_alternatives', return_value=[live]), \
                mock.patch.object(wx, '_cma_data', side_effect=[bad, good, view]):
            out = wx.cma_weather(30.87, 120.10, '湖州')
        self.assertEqual('58443', out['station'])
        self.assertEqual('湖州', out['place'])
        self.assertEqual(13, out['temp'])

    def test_cma_weather_returns_none_on_dead_source(self):
        wx = self._wx()
        with mock.patch.object(wx, 'pick_station', return_value=None):
            self.assertIsNone(wx.cma_weather(30.75, 120.75))
        with mock.patch.object(wx, 'pick_station', return_value={'id': 'x'}), \
                mock.patch.object(wx, '_cma_data', return_value=None):
            self.assertIsNone(wx.cma_weather(30.75, 120.75))

    def test_weather_view_ok_bad_coords_and_down(self):
        from django.core.cache import cache
        cache.clear()
        with mock.patch('nav.pet_weather.weather_cached',
                        return_value={'temp': 13, 'text': '晴', 'source': 'cma'}):
            data = self.client.get(reverse('api_nav_pet_weather'),
                                   {'lat': 30.75, 'lon': 120.75, 'name': '嘉兴'}).json()
        self.assertEqual('ok', data['status'])
        self.assertEqual(13, data['weather']['temp'])
        self.assertEqual(400, self.client.get(reverse('api_nav_pet_weather')).status_code)
        self.assertEqual(400, self.client.get(reverse('api_nav_pet_weather'),
                                              {'lat': 'x', 'lon': 0}).status_code)
        with mock.patch('nav.pet_weather.weather_cached', return_value=None):
            self.assertEqual(502, self.client.get(reverse('api_nav_pet_weather'),
                                                  {'lat': 30.75, 'lon': 120.75}).status_code)


class PetSettingsGeometryTests(SimpleTestCase):
    """2026-11-28:宠物设置窗被拖到满屏后右侧越界、底部空白、滑杆只剩圆点。"""

    def setUp(self):
        self.js = _pet_js()
        self.css = static_text('css/nav-sites.css')

    def test_modal_is_bounded_and_kept_in_viewport(self):
        self.assertIn("petSetModal.setAttribute('data-keep-max-width', '1')", self.js)
        self.assertIn("petSetModal.setAttribute('data-keep-in-viewport', '1')", self.js)
        self.assertIn('--pet-set-max-h', self.css)
        self.assertIn('max-width: min(94vw, calc(720px * var(--pet-ui-scale)))', self.css)
        self.assertIn('height: auto', self.css)
        self.assertIn('#navPetSettingsModal.modal.show', self.css)
        self.assertIn('display: flex !important', self.css)
        # 不能再把 max-width 置 none,否则拖拽/缩放会重新铺满。
        self.assertNotIn("dialog.style.maxWidth = 'none'", self.js)

    def test_resize_is_none_and_clamped(self):
        # 2026-12-03 远程改动：桌宠设置窗取消横向手拉缩放，保留标题栏拖动与 clamp。
        for frag in ('function dialogCap()', 'function clampDialog()',
                     "dialog.style.resize = 'none'",
                     'petSetModal.addEventListener(\'shown.bs.modal\', clampDialog)',
                     'window.addEventListener(\'resize\', clampDialog'):
            self.assertIn(frag, self.js)
        self.assertNotIn('dialog.style.height = Math.min', self.js)
        shim = static_text('bootstrap-shim.js')
        self.assertIn('dialog.style.height = \'\'', shim)

    def test_slider_tracks_are_visible_and_filled(self):
        for frag in ('--pet-range-track', '--pet-range-pct',
                     '::-webkit-slider-runnable-track', '::-moz-range-progress',
                     'linear-gradient(to right'):
            self.assertIn(frag, self.css)
        for frag in ('function petRangeFill(el)', 'function petRangeFills()',
                     "el.style.setProperty('--pet-range-pct'", 'petRangeFills();'):
            self.assertIn(frag, self.js)


class PetHiddenBugRegressionTests(SimpleTestCase):
    """2026-12-16:桌宠隐形交互 bug 回归(静态契约,保住已修行为不回退)。"""

    def setUp(self):
        self.js = _pet_js()

    def _slice(self, start, end):
        return slice_between(self.js, start, end)

    def test_fish_does_not_open_basket_and_empty_blindbox_is_guarded(self):
        fish = self._slice("} else if (action === 'fish') {", "} else if (action === 'weather')")
        self.assertIn('petFish();', fish)
        self.assertNotIn('navBasketOpen', fish)
        blind = self._slice("} else if (action === 'blindbox') {", "} else if (action === 'basket')")
        self.assertIn('if (!cards.length)', blind)
        self.assertLess(blind.index('if (!cards.length)'), blind.index("getAttribute('data-name')"))

    def test_ui_scale_change_uses_defined_pet_and_settings_syncs_it(self):
        handler = self._slice("petUiScaleSel.addEventListener('change'", '    const petCityIn =')
        self.assertIn("const petNow = document.getElementById('navPet');", handler)
        self.assertNotIn('if (pet && pet._petApplyLook) pet._petApplyLook();', handler)
        self.assertIn('petApplyUiScale();', handler)
        sync = self._slice('function petSettingsSync() {', "petSizeR.addEventListener('input'")
        self.assertIn('petUiScaleSync();', sync)
        reset = self._slice("petSetModal.querySelector('#navPetLookReset').addEventListener", '// 悬停展开只认真鼠标指针')
        for k in ('navPetUiScale', 'navPetWhisper', 'navPetWhisperMin', 'navPetIdleSleepMs',
                  'navPetHaptic', 'navPetTilt', 'navPetAiWhisper', 'navPetCitySrc', 'navPetGeoAt'):
            self.assertIn("'%s'" % k, reset)
        self.assertIn('Math.min(40, size / 2)', self.js)

    def test_bubble_cards_cancel_typewriter_and_dismiss_resets_priority(self):
        bubble = self._slice("bubble.addEventListener('click', function(ev) {", '// 默认右下角')
        for frag in ('clearInterval(petTypeT)', 'petBubblePrio = 0', 'petBubbleUntil = 0',
                     "classList.remove('nav-pet-bubble-card')"):
            self.assertIn(frag, bubble)
        say = self._slice('function petSay(text, ms, prio) {', 'function petStats() {')
        self.assertIn('petBubbleT = setTimeout(function() { b.classList.add(\'d-none\'); petBubblePrio = 0; petBubbleUntil = 0; }, (ms || 2600) + 200);', say)
        for a, b in (('function petSuggest(greetPrefix) {', 'function petWeatherShow(place'),
                     ('function petStatus() {', '// 节日祝福')):
            block = self._slice(a, b)
            if 'petSuggest' in a:
                self.assertIn('B.clearTypeTimer()', block)
                self.assertIn('B.bubbleReset()', block)
            else:
                self.assertIn('clearInterval(petTypeT)', block)
                self.assertIn('petBubblePrio = 0; petBubbleUntil = 0;', block)

    def test_heartbeat_auto_sleep_returns_and_manual_city_wins_over_ip(self):
        self.assertIn('petSleep(true);   // 自动打盹也走三段(睡下 → 循环),不动手动标记,一动就醒\n            return;', self.js)
        w = self._slice('function petWeather() {', '// ===== 页面状态联动')
        self.assertIn("const namedCity = (window.navStorageGet('navPetCity') || '').trim();", w)
        self.assertLess(w.index('petWeatherByCity(namedCity)'), w.index('petLocateByIp()'))

    def test_chat_inputs_ignore_ime_and_quick_search_state_resets(self):
        self.assertIn('if (ev.isComposing || ev.keyCode === 229) return;   // 输入法选字回车别抢发送', self.js)
        self.assertIn('if (ev.isComposing || ev.keyCode === 229) return;   // 中文输入法选字回车不要提前发送', self.js)
        quick = self._slice("quick.addEventListener('click', function(ev) {", "const send = document.getElementById('navPetChatWinSend');")
        self.assertIn("petChatPendingAction = '';", quick)
        self.assertIn("chatInp.placeholder = T('petai.input_ph2', {}, '跟小鲸鱼聊聊，或点上面的快捷操作…');", quick)
        qs = self._slice('function petChatQuickSend(action, query) {', 'function petChatWindowSend() {')
        self.assertIn('if (petChatWinBusy) return;', qs)
        close_block = self._slice('function petChatWindowClose() {', '// 弹窗让位')
        self.assertIn("petChatPendingAction = '';", close_block)

    def test_guest_ready_baifan_noise_flight_and_state_cleanup(self):
        guest = self._slice('if (window.NAV_GUEST_MODE) {\n        // 本机 AI 模块', 'let petAiBusy = false;')
        self.assertIn('petAiReady = !!(window.navGuestAi && window.navGuestAi.configured());', guest)
        click_block = self._slice('// 单击桌宠 = 进入 AI 对话', 'const f = petFortuneOfDay();')
        self.assertIn('window.NAV_GUEST_MODE && !(window.navGuestAi && window.navGuestAi.configured())', click_block)
        self.assertIn('if (n.lfo) n.lfo.stop()', self.js)
        self.assertIn('else if (petNoiseStart(kind))', self.js)
        self.assertIn('8bit 音效已关', self.js)
        self.assertIn('let bfGen = 0;', self.js)
        self.assertIn('if (!bfRun || bfGen !== gen) return;', self.js)
        eat = self._slice('async function bfEat(item, gen) {', 'async function bfChase(deadline, gen) {')
        self.assertIn('if (isBowl) {\n            const empty', eat)
        self.assertIn('if (flightTk !== petFlightToken) return;', self.js)
        self.assertIn('pet._petCleanup = function() {', self.js)
        self.assertIn("window.removeEventListener('resize', onPetResize);", self.js)
        self.assertIn('delete pet.dataset.sleepPhase;    // 残留的「睡下/起身」阶段', self.js)
        self.assertIn('if (el && el._petApplyLook) el._petApplyLook();', self.js)
        self.assertIn("if (to && to.closest && to.closest('#navPet')) return;", self.js)


class PetDragInvisibilityRegressionTests(SimpleTestCase):
    """2026-12-16:拖拽换动画时先 opacity=0 再切 src,冷加载 webm 会整只透明「消失」。"""

    def setUp(self):
        self.js = _pet_js()
        self.css = static_text('css/nav-sites.css')

    def _slice(self, start, end, text=None):
        return slice_between(self.js if text is None else text, start, end)

    def test_new_video_keeps_previous_frame_ghost_until_playing(self):
        make = self._slice('function petMakeVideo() {', 'video = petMakeVideo();')
        for frag in ("v.style.opacity = '0'", "v.addEventListener('playing'", "v.style.opacity = ''",
                     "body.style.display = 'none'", "if (v !== video) return;"):
            self.assertIn(frag, make)
        canplay = self._slice("v.addEventListener('canplay', function() {", "v.addEventListener('playing'")
        self.assertNotIn("body.style.display = 'none'", canplay, 'canplay 就藏兜底会在 playing 前空窗')
        play = self._slice('pet._petPlayName = function(name) {', "pet._petPlay('idle');")
        for frag in ('const prev = video;', "document.createElement('canvas')",
                     "cv.className = 'nav-pet-ghost'", 'getContext(\'2d\').drawImage(prev',
                     'pet.appendChild(cv); petGhost = cv;', 'const next = petMakeVideo();',
                     'pet.appendChild(next);', 'video = next;',
                     'if (prev) { prev.pause(); prev.remove(); }',
                     'if (next === video && next.paused && !next.ended) tryPlay();'):
            self.assertIn(frag, play)
        self.assertNotIn("video.style.opacity = '0';", play,
                         '不能再把当前可见视频直接设透明')

    def test_ghost_layer_and_edge_bubble_styles(self):
        for frag in ('#navPet .nav-pet-ghost', '#navPet.nav-pet-edge-l .nav-pet-bubble',
                     '#navPet.nav-pet-edge-r .nav-pet-bubble', 'aspect-ratio: 16 / 9'):
            self.assertIn(frag, self.css)
        ghost_rule = self._slice('#navPet .nav-pet-ghost', '}', self.css)
        self.assertIn('pointer-events: none', ghost_rule)
        self.assertIn('z-index: 0', ghost_rule)
        video_rule = self._slice('#navPet .nav-pet-video {', '}', self.css)
        self.assertIn('z-index: 1', video_rule)

    def test_edge_bubble_visible_and_click_popout_persists(self):
        self.assertIn("pet.classList.toggle('nav-pet-edge-l', x < 0);", self.js)
        self.assertIn("pet.classList.toggle('nav-pet-edge-r', x + vw > window.innerWidth + 1);", self.js)
        pop = self._slice("if (curL < 0 || curL + vwNow > window.innerWidth || curT <= 56) {", '// 睡着时点一下')
        for frag in ("localStorage.setItem('navPetX', outX);",
                     "localStorage.setItem('navPetY', outY);", 'petSyncEdgeClass();'):
            self.assertIn(frag, pop)
        cleanup = self._slice('pet._petCleanup = function() {', "pet.addEventListener('mousedown'")
        self.assertIn('petDropGhost();', cleanup)

    def test_baifan_listens_on_new_video(self):
        bf = self._slice('function bfAnimOnce(name, timeoutMs) {', '// 掉一份饭')
        self.assertLess(bf.index('petPlayByName(name);'),
                        bf.index("v = pet.querySelector('.nav-pet-video');"))
        baifan = self._slice('async function petBaifanStart() {', 'window.petBaifanStart = petBaifanStart;')
        first = baifan.index("pet._petPlayName('开心小跑');")
        self.assertLess(first, baifan.index("let v = pet.querySelector('.nav-pet-video');", first))
        second = baifan.index("pet._petPlayName('开心小跑');", first + 1)
        self.assertLess(second, baifan.index("v = pet.querySelector('.nav-pet-video');", second))


class NavPetToggleLazyLoadTests(SimpleTestCase):
    """2026-12-16:pet.js 延迟加载期间，桌宠开关要同步真实状态，取消勾选也必须生效。"""

    def setUp(self):
        self.html = nav_text('templates/nav/nav_sites.html')
        self.pet = _pet_js()

    def test_inline_syncs_checkbox_before_pet_script_loads(self):
        self.assertIn('function syncPetToggle()', self.html)
        self.assertIn('cb.checked = window.navPetWanted();', self.html)
        self.assertIn("window.navPetWanted = function ()", self.html)
        self.assertIn("document.addEventListener('DOMContentLoaded', syncPetToggle)", self.html)
        self.assertIn('else syncPetToggle();', self.html)

    def test_boot_and_change_respect_off_state(self):
        boot = slice_between(self.html, 'function bootPet() {', 'function syncPetToggle() {')
        self.assertEqual(2, boot.count("if (window.navPetWanted()) window.navLoadPet();"))
        change = slice_between(self.html, "document.addEventListener('change', function (e) {", "window.addEventListener('storage'")
        self.assertIn("localStorage.setItem('navPetOn', on ? '1' : '0');", change)
        self.assertIn('if (on) window.navLoadPet();', change)
        # 模板不能在 pet.js 之前抢着卸载：否则 pet.js 的 change 处理器看不到旧节点，跳过吃白饭收场。
        self.assertNotIn('_petCleanup', change)
        self.assertNotIn('.remove()', change)

    def test_pet_mount_checks_off_state_after_async_load(self):
        mount = slice_between(self.pet, 'function navPetMount() {', 'if (old) return;')
        self.assertIn("const on = petWanted();", mount)
        self.assertIn('if (!on) {', mount)


class NavPetWeatherCardTests(SimpleTestCase):
    """2026-12-18 P2 天气卡片 UI(静态契约):七日高低温带 / 未来 24 小时 / 日出日落弧线。"""

    def setUp(self):
        self.js = _pet_js()
        self.css = static_text('css/nav-sites.css')
        self.block = slice_between(self.js, '// ===== 天气卡片(2026-12-18 P2', '// ===== 页面状态联动')

    def test_card_is_dynamically_built_modal_with_three_tabs(self):
        b = self.block
        self.assertIn("petWxCardModal.id = 'navPetWeatherModal';", b)
        self.assertIn("bootstrap.Modal.getOrCreateInstance(petWxCardModal).show()", b)
        for view in ('daily', 'hourly', 'sun'):
            self.assertIn('data-wx-view="%s"' % view, b)
        for dom_id in ('navWxPlace', 'navWxStamp', 'navWxHero', 'navWxTabs', 'navWxBody'):
            self.assertIn(dom_id, b)
        # 七日:统一刻度高低温带;逐小时:横向滚动;日出日落:二次贝塞尔弧线
        self.assertIn('class="nav-wx-band"', b)
        self.assertIn('nav-wx-hours', b)
        self.assertIn('M10 80 Q100 -56 190 80', b)
        self.assertIn('nav-wx-daybar-day', b)
        # 图标是内联 SVG,不是 emoji 也不是贴图(petWxIcon 在 pet-wxchip.js 底座里)
        self.assertIn("viewBox=\"0 0 24 24\"", self.js)
        for kind in ('sun', 'moon', 'cloud', 'rain', 'snow', 'thunder', 'fog'):
            self.assertIn("%s: '" % kind, self.js)

    def test_rain_probability_below_20_is_hidden(self):
        self.assertIn('d.rain >= 20', self.block)
        self.assertIn('h.rain >= 20', self.block)
        # 没有“>0 就显示”的旧写法
        self.assertNotIn('d.rain > 0', self.block)
        self.assertNotIn('h.rain > 0', self.block)

    def test_upstream_text_is_escaped(self):
        self.assertIn('function petWxEsc(s)', self.js)
        self.assertIn('petWxEsc(snap.text || \'\')', self.block)
        self.assertIn('petWxEsc(d.text || \'\')', self.block)
        self.assertIn('petWxEsc(h.time || \'\')', self.block)

    def test_forecast_cache_is_localstorage_with_ttl_and_cap(self):
        b = self.block
        self.assertIn("const PET_WX_FC_LS = 'navPetWxFcCacheV1';", b)
        self.assertIn('const PET_WX_FC_TTL = 30 * 60000;', b)
        self.assertIn('Date.now() - c.t < PET_WX_FC_TTL', b)
        self.assertIn('PET_WX_CACHE_MAX', b)
        self.assertNotIn('sessionStorage', b)
        # 期间切城/换城市:旧响应丢掉
        self.assertIn('if (ctx.key !== petWxCardFcKey) return;', b)

    def test_weather_action_opens_card_and_snapshot_keeps_humidity(self):
        self.assertIn("} else if (action === 'weather') {", self.js)
        branch = slice_between(self.js, "} else if (action === 'weather') {", "} else if (action === 'dailyen')")
        self.assertIn('petWeather();', branch)
        self.assertIn('petWeatherCardOpen();', branch)
        srv = slice_between(self.js, 'function petWeatherFromServer(', 'function petFetchJson(')
        self.assertIn('const humidity = (typeof wx.humidity === \'number\') ? Math.round(wx.humidity) : null;', srv)
        self.assertIn('humidity: humidity,', srv)
        # 实况刷新回来时,若卡片开着就顺手重画并补拉预报(P10 起统一走 petWxCardSync)
        self.assertIn("petWxCardModal.classList.contains('show')) petWxCardSync();", srv)
        # 卡片里确实用了湿度
        self.assertIn("petWxMetric(T('petwx.metric_humidity', {}, '湿度')", self.block)

    def test_card_css_rules_exist_and_use_svg_vars(self):
        css = self.css
        for sel in ('#navPetWeatherModal', '.nav-wx-band', '.nav-wx-track', '.nav-wx-hours',
                    '.nav-wx-hr', '.nav-wx-sun-dot', '.nav-wx-sun-arc', '.nav-wx-daybar-day',
                    '.nav-wx-tab.is-on', '.nav-wx-metrics', '.nav-wx-ico--rain'):
            self.assertIn(sel, css)
        for var in ('--nav-wx-sun', '--nav-wx-rain', '--nav-wx-lo', '--nav-wx-hi', '--nav-wx-bg'):
            self.assertIn(var, css)
        # 不能用 invert 滤镜硬掰图标颜色(浅色/纸质皮肤会糊)
        self.assertNotIn('invert(1)', css[css.index('#navPetWeatherModal'):])

    def test_alarm_strip_renders_by_severity_and_rides_in_snapshot(self):
        b = self.block
        self.assertIn('id="navWxAlarms"', b)
        self.assertIn('alarmsEl.innerHTML = petWxAlarmStrip(alarmsShow);', b)
        self.assertIn('const bfAlarm = (petWxBrief && petWxBrief.key === ctx.key) ? petWxBrief : null;', b)
        self.assertIn('(bfAlarm.t || 0) >= (snap.t || 0)', b)
        self.assertIn('function petWxAlarmStrip(alarms)', b)
        # severity 走白名单,脏数据不能拼进 class
        self.assertIn("['red', 'orange', 'yellow', 'blue'].indexOf(a.severity) >= 0 ? a.severity : 'blue'", b)
        self.assertIn('nav-wx-alarm--', b)
        # 标题/时间都要转义
        self.assertIn('petWxEsc(a.title || T(\'petwx.alarm_title\', {}, \'气象预警\'))', b)
        self.assertIn('petWxEsc(a.effective)', b)
        # 实况快照存预警(新快照总覆盖,旧预警不残留)
        srv = slice_between(self.js, 'function petWeatherFromServer(', 'function petFetchJson(')
        self.assertIn('snap.alarms = Array.isArray(wx.alarms) ? wx.alarms.slice(0, 6) : [];', srv)

    def test_forecast_fetch_passes_name_and_explains_degraded_hourly(self):
        b = self.block
        self.assertIn("'&name=' + encodeURIComponent(nm)", b)
        self.assertIn("fc && fc.source === 'cma-fallback'", b)
        self.assertIn('七日高低温带和日出日落已用本地推算顶上', b)

    def test_card_motion_and_interactions(self):
        """2026-12-18 P5:切页入场动画重播、小时条鼠标拖拽横滚、页签 ←/→ 键盘切换。"""
        b = self.block
        self.assertIn("bodyEl.classList.remove('is-enter');", b)
        self.assertIn('void bodyEl.offsetWidth;', b)
        self.assertIn("bodyEl.classList.add('is-enter');", b)
        self.assertIn("petWxScrollDrag(bodyEl.querySelector('.nav-wx-hours'))", b)
        self.assertIn('function petWxScrollDrag(el)', b)
        self.assertIn("e.pointerType === 'touch'", b)       # 触屏不抢原生滚动
        self.assertIn("e.key !== 'ArrowLeft' && e.key !== 'ArrowRight'", b)
        self.assertIn("const order = ['daily', 'hourly', 'sun']", b)
        css = self.css
        for frag in ('@keyframes navWxBodyIn', '@keyframes navWxHalo', '.nav-wx-body.is-enter',
                     '.nav-wx-tab:active', '.nav-wx-hours.is-drag', 'prefers-reduced-motion: reduce'):
            self.assertIn(frag, css)

    def test_manual_refresh_button_and_fresh_flags(self):
        """2026-12-18 P6:卡片标题栏刷新按钮;点一下实况与预报都带 fresh=1,失败不清屏。"""
        b = self.block
        self.assertIn('id="navWxRefresh"', b)
        self.assertIn("addEventListener('click', petWxCardRefresh)", b)
        self.assertIn('function petWxCardRefresh()', b)
        self.assertIn("(fresh ? '&fresh=1' : '')", b)
        # P17:刷新不再先清内存/本机缓存 —— 失败时旧预报(逐小时/日出日落)照常留在屏上
        rf = slice_between(b, 'function petWxCardRefresh()', 'function petWxCardRender()')
        self.assertNotIn('petWxCardFc = null', rf)
        self.assertNotIn('petWxFcForget', b)
        self.assertIn('petWxCardFetch(ctx, true);', rf)
        self.assertIn('petWeatherBrief(ctx.saved, \'\', true, true);', rf)
        self.assertIn('function petWxCardSetLoading(on)', b)
        self.assertIn("classList.toggle('is-spin', !!on)", b)
        # petWeatherFromServer 也接 fresh 参数并绕过在途合并
        srv = slice_between(self.js, 'function petWeatherFromServer(', 'function petFetchJson(')
        self.assertIn('function petWeatherFromServer(city, lat, lon, placeLabel, geo, cacheKey, fresh)', srv)
        self.assertIn('if (!fresh && petWxInflight[key]) return petWxInflight[key];', srv)
        self.assertIn("+ (fresh ? '&fresh=1' : '');", srv)
        self.assertIn('ctx.key, true)', b)
        css = self.css
        for frag in ('.nav-wx-refresh', '.nav-wx-refresh.is-spin svg', '@keyframes navWxSpin',
                     '#navPetWeatherModal .modal-header .btn-close'):
            self.assertIn(frag, css)

    def test_bubble_carries_alarm_and_hero_uses_air_quality(self):
        """2026-12-18 P7:气泡加「⚠ 大风黄色预警」;brief 顺手缓存给卡片;卡片第 4 格有空气就显示空气。"""
        js = self.js
        brief = slice_between(js, 'function petWeatherBrief(', 'function petDailyEn(')
        self.assertIn("parts.push(T('petwx.alarm_alert', { tag: tag }, '⚠ {tag}预警'));", brief)
        self.assertIn("const tag = String((a.type || '') + (a.level || '')) || T('petwx.alarm_default', {}, '气象');", brief)
        self.assertIn("petWxBrief = { key: petWxKey(p), t: Date.now(), aqi: b.aqi || null, alarms: Array.isArray(b.alarms) ? b.alarms : [] };", brief)
        self.assertIn("if (petWxCardModal && petWxCardModal.classList.contains('show')) petWxCardRender();", brief)
        b = self.block
        self.assertIn('let petWxBrief = null;', b)
        self.assertIn('const brief = (petWxBrief && petWxBrief.key === ctx.key) ? petWxBrief : null;', b)
        self.assertIn("petWxMetric(T('petwx.metric_air', {}, '空气'), aqiLabel + ' ' + aqi.value, aqiTip, aqiCls)", b)
        self.assertIn("petWxMetric(T('petwx.metric_obs', {}, '观测'), snap.obs || '—')", b)   # 没空气数据时退回观测
        # 悬浮提示:七日行有昼夜转场,逐小时列有风级
        self.assertIn("T('petwx.night_text', { text: d.nightText }, '转{text}')", b)
        self.assertIn("T('petwx.wind_level_pre', { n: petWindBeaufort(h.windKmh) }, ' {n} 级风')", b)
        self.assertGreaterEqual(b.count('title="\' + petWxEsc(tip) + \'"'), 2)   # 七日行、逐小时列各一处(P9 指标又加一处)
        css = self.css
        self.assertIn('.nav-wx-day:hover', css)
        self.assertIn('.nav-wx-hr:hover', css)

    def test_remembers_last_tab_and_refresh_brief(self):
        """2026-12-18 P8:记住上次页签(localStorage 白名单);手动刷新连 brief(空气/预警)一起静默刷。"""
        b = self.block
        self.assertIn("const PET_WX_VIEW_LS = 'navPetWxViewV1';", b)
        self.assertIn('function petWxCardSetView(v)', b)
        self.assertIn("if (['daily', 'hourly', 'sun'].indexOf(v) < 0) v = 'daily';", b)
        self.assertIn('localStorage.setItem(PET_WX_VIEW_LS, v);', b)
        self.assertIn("const lastView = window.navStorageGet(PET_WX_VIEW_LS);", b)
        self.assertIn("petWxCardSetView(b.getAttribute('data-wx-view'))", b)
        self.assertIn('petWxCardSetView(order[i]);', b)
        self.assertNotIn('petWxCardView = b.getAttribute', b)
        # 刷新:静默重拉 brief
        self.assertIn("petWeatherBrief(ctx.saved, '', true, true);", b)
        js = self.js
        brief = slice_between(js, 'function petWeatherBrief(', 'function petDailyEn(')
        self.assertIn('function petWeatherBrief(geo, baseLine, fresh, silent)', brief)
        self.assertIn("(fresh ? '&fresh=1' : '')", brief)
        self.assertIn('if (parts.length && !silent) {', brief)

    def test_cmd_palette_command_and_aqi_tinting(self):
        """2026-12-18 P9:Ctrl+K 注册「查看天气」命令(懒加载重试 + 桌宠关时隐藏);空气指标分档上色 + PM2.5 提示。"""
        js = self.js
        cmd = js[js.index('// ===== 命令面板注册(2026-12-18 P9)'):]
        self.assertIn("id: 'pet-weather'", cmd)
        self.assertIn("icon: 'fa-cloud-sun'", cmd)
        self.assertIn("title: T('petwx.cmd_title', {}, '查看天气')", cmd)
        self.assertIn("when: function () { return window.navPetWanted ? window.navPetWanted() : window.navStorageGet('navPetOn') !== '0'; }", cmd)
        self.assertIn('window.NavPetWeather.petWeather(); window.NavPetWeather.petWeatherCardOpen();', cmd)
        self.assertIn('window.navLoadPetWeather(function() {', cmd)   # 命令常驻底座,点了才拉天气模块
        self.assertIn('if (petCmdTries++ < 12) setTimeout(petRegisterCommands, 400);', cmd)
        self.assertIn('petRegisterCommands();', cmd)
        b = self.block
        self.assertIn("aqiLabel.indexOf('优') >= 0 ? 'nav-wx-mval--good'", b)
        self.assertIn("aqiLabel.indexOf('良') >= 0 ? 'nav-wx-mval--ok'", b)
        self.assertIn("(aqiLabel.indexOf('轻度') >= 0 || aqiLabel.indexOf('中度') >= 0) ? 'nav-wx-mval--bad' : 'nav-wx-mval--very'", b)
        self.assertIn("T('petwx.aqi_tip_pm', { v: aqi.pm25 }, 'PM2.5 {v} µg/m³')", b)
        self.assertIn('function petWxMetric(label, val, tip, cls)', b)
        self.assertIn("tip ? ' title=\"" , b)
        self.assertIn("+ petWxEsc(tip) + '\"'" , b)
        css = self.css
        for frag in ('.nav-wx-mval--good', '.nav-wx-mval--ok', '.nav-wx-mval--bad', '.nav-wx-mval--very'):
            self.assertIn(frag, css)

    def test_stale_forecast_marked_and_sync_fetches_missing_forecast(self):
        """2026-12-18 P10:stale 旧预报照常展示但标「预报为缓存」且不落本机缓存;实况落盘后补拉缺失预报。"""
        b = self.block
        self.assertIn('if (!res.forecast.stale) petWxFcWrite(ctx.key, res.forecast);', b)
        self.assertIn("if (fc && fc.stale) stamps.push(T('petwx.forecast_cached', {}, '预报为缓存'));", b)
        self.assertIn('function petWxCardSync()', b)
        sync = slice_between(b, 'function petWxCardSync()', 'function petWxCardSetLoading(on)')
        self.assertIn("if (ctx.key !== petWxCardFcKey) { petWxCardFcKey = ctx.key; petWxCardFc = petWxFcRead(ctx.key); }", sync)
        self.assertIn('petWxCardRender();', sync)
        self.assertIn('if (!petWxCardFc) petWxCardFetch(ctx);', sync)
        srv = slice_between(self.js, 'function petWeatherFromServer(', 'function petFetchJson(')
        self.assertIn('petWxCardSync();', srv)
        self.assertNotIn('petWxCardRender();', srv)   # 走 sync 一次搞定,不再重画两遍

    def test_aria_wiring_and_empty_state_error(self):
        """2026-12-18 P11:页签 aria-controls + 漫游 tabindex + tabpanel live 区;空快照且预报失败时给可重试提示。"""
        b = self.block
        self.assertEqual(3, b.count('aria-controls="navWxBody"'))
        self.assertIn('<div id="navWxBody" class="nav-wx-body" role="tabpanel" aria-live="polite"></div>', b)
        self.assertIn('b.tabIndex = on ? 0 : -1;', b)
        self.assertIn("let petWxCardErr = '';", b)
        self.assertIn("petWxCardErr = T('petwx.fetch_failed', {}, '天气暂时取不到，检查网络后点右上角 ↻ 再试一次。');", b)
        self.assertIn('petWxCardErr || (ctx.saved || window.navStorageGet(\'navPetCity\')', b)
        # 声明 + 打开卡片 + 每次发起拉取:三处把旧错误清掉
        self.assertEqual(3, b.count("petWxCardErr = '';"))
        # 模块说明跟上现状(不再写“只暴露四个函数”,列出 forecast_cached / sun_times)
        from nav import pet_weather as pw_mod
        doc = pw_mod.__doc__ or ''
        self.assertNotIn('对外只暴露四个函数', doc)
        self.assertIn('forecast_cached()', doc)
        self.assertIn('sun_times()', doc)

    def test_mobile_bottom_sheet_css(self):
        css = self.css
        m = css.index('/* 天气卡片·手机底部抽屉')
        block = css[m:]
        for frag in ('@media (max-width: 575.98px)', 'bottom: 0', 'max-height: 82dvh',
                     'env(safe-area-inset-bottom)', '#navPetWeatherModal.show .modal-dialog { transform: none; }',
                     '@media (max-width: 575.98px) and (prefers-reduced-motion: reduce)'):
            self.assertIn(frag, block)

    def test_shim_does_not_lock_width_and_loading_state_is_distinct(self):
        """2026-12-18 P13:防 bootstrap-shim 量错宽度锁死卡片;预报在途显示「正在获取」而非「取不到」。"""
        b = self.block
        # bootstrap-shim uiMakeMovable 在 hidden 状态读 computed maxWidth,对 min() 量出 100px 并内联写死;
        # 带 data-keep-max-width 它才不覆盖 width/max-width(否则桌面 100px 宽、手机抽屉 358px 宽)
        self.assertIn("petWxCardModal.setAttribute('data-keep-max-width', '1');", b)
        self.assertIn('function petWxCardPending()', b)
        self.assertIn("T('petwx.forecast_loading', {}, '正在获取预报…')", b)
        self.assertIn('const fcWait = !fc && petWxCardFcLoading;', b)
        self.assertIn('petWxCardHourly(fc, fcWait)', b)
        self.assertIn('petWxCardSun(fc, fcWait)', b)
        self.assertIn('petWxCardDaily(days, fcWait)', b)
        self.assertIn('if (!fc && loading) return petWxCardPending();', b)
        self.assertIn('if (loading) return petWxCardPending();', b)
        # finally 里失败后补一次重画,把「正在获取」换成「暂时取不到」
        fin = slice_between(b, '.finally(function() {', '});')
        self.assertIn('petWxCardFcLoading = false;', fin)
        self.assertIn("if (!petWxCardFc && petWxCardModal && petWxCardModal.classList.contains('show')) petWxCardRender();", fin)
        css = self.css
        self.assertIn('@keyframes navWxPulse', css)
        self.assertIn('.nav-wx-loading { animation: navWxPulse', css)
        self.assertIn('.nav-wx-loading { animation: none; }', css)
        mob = css[css.index('/* 天气卡片·手机底部抽屉'):]
        self.assertIn('resize: none !important; overflow: visible !important;', mob)

    def test_proactive_alarm_watch_dedupes_and_hooks_heartbeat(self):
        """2026-12-18 P14:心跳/切回标签页静默巡检 brief,新预警才冒泡、同一条只提醒一次。"""
        js = self.js
        self.assertIn("const PET_WX_ALARM_LS = 'navPetWxAlarmSeenV1';", js)
        self.assertIn('const PET_WX_ALARM_GAP = 20 * 60000;', js)
        w = slice_between(js, '// ===== 气象预警主动播报(2026-12-18 P14)=====', '// 每日英语:服务端接口')
        for frag in ('function petWxAlarmMapRead()', 'function petWxAlarmRead(key)', 'function petWxAlarmWrite(key, ids)',
                     'function petWxAlarmId(a)', 'function petWxAlarmTag(a)', 'function petWxAlarmSay(fresh)',
                     "if (petWxAlarmBusy || (window.navPetWanted ? !window.navPetWanted() : window.navStorageGet('navPetOn') === '0') || !PET_AI_URLS.brief) return;",
                     "if (petEl && petEl.dataset.sleeping === '1') return;",
                     'if (now - petWxAlarmAt < PET_WX_ALARM_GAP) return;',
                     'if (!p || !petGeoValid(p)) return;',
                     'if (old.t && now - old.t < PET_WX_ALARM_GAP) { petWxAlarmAt = now; return; }',
                     'const fresh = list.filter(function(a) {',
                     'return id && old.ids.indexOf(id) < 0;',
                     'if (fresh.length) petWxAlarmSay(fresh);',
                     'petWxAlarmWrite(key, list.map(petWxAlarmId).filter(Boolean));',
                     '!Array.isArray(m.ids)',
                     'm[key] = { ids: ids.slice(0, 20), t: Date.now() };',
                     'for (let i = PET_WX_CACHE_MAX; i < keys.length; i++) delete m[keys[i]];',
                     'localStorage.setItem(PET_WX_ALARM_LS, JSON.stringify(m));',
                     "petSay(T('petwx.alarm_active', { tag: petWxAlarmTag(a), more: more }, '⚠ {tag}预警{more}生效中,右键桌宠 → 导航帮手 → 问问天气看详情'), 8000, PET_BUBBLE_PRIO.todo);",
                     "return tag || T('petwx.alarm_default', {}, '气象');",
                     "if (petWxCardModal && petWxCardModal.classList.contains('show')) petWxCardRender();"):
            self.assertIn(frag, w)
        # 主动问过天气(brief 回来)就把当前预警记成已播报,巡检不重复冒泡
        brief = slice_between(js, 'function petWeatherBrief(', '// ===== 气象预警主动播报')
        self.assertIn('petWxAlarmWrite(petWxKey(p), petWxBrief.alarms.map(petWxAlarmId).filter(Boolean));', brief)
        self.assertIn('petWxBrief = { key: key, t: Date.now(), aqi: b.aqi || null, alarms: list };', js)
        self.assertIn('petWxAlarmAt = Date.now();', brief)
        # 两个触发点:60 秒心跳 + 切回标签页
        self.assertIn('petWxAlarmWatch();   // 气象预警主动巡检', js)
        vis = slice_between(js, "document.addEventListener('visibilitychange', function() {", "if (away > 60000")
        self.assertIn('petWxAlarmWatch();   // 切回标签页顺手看一眼有没有新预警', vis)

    def test_sun_tab_uses_current_clock_with_tz_offset(self):
        """2026-12-18 P18:日出日落用服务端时区偏移 + 本机当前时间算太阳位置,不用过期的 fc.now.time。"""
        b = self.block
        self.assertIn('function petWxNowMins(fc)', b)
        self.assertIn("if (fc && typeof fc.tzOffset === 'number' && isFinite(fc.tzOffset)) {", b)
        self.assertIn('const d = new Date(Date.now() + fc.tzOffset * 1000);', b)
        self.assertIn('return d.getUTCHours() * 60 + d.getUTCMinutes();', b)
        self.assertIn("return petWxToMin((fc && fc.now && fc.now.time) || '');", b)
        sun = b[b.index('function petWxCardSun(fc, loading)'):]
        self.assertIn('const nowM = petWxNowMins(fc);', sun)
        self.assertNotIn('fc.now.time', sun)

    def test_dialog_semantics_and_forecast_timeout_budget(self):
        """2026-12-18 P19:弹窗带 dialog 语义并被标题命名;预报请求 16s 预算兜住后端「OM 两次超时 + CMA 降级」。"""
        b = self.block
        self.assertIn("petWxCardModal.setAttribute('role', 'dialog');", b)
        self.assertIn("petWxCardModal.setAttribute('aria-modal', 'true');", b)
        self.assertIn("petWxCardModal.setAttribute('aria-labelledby', 'navWxTitle');", b)
        self.assertIn('<h6 class="modal-title" id="navWxTitle">', b)
        self.assertIn("(fresh ? '&fresh=1' : ''), 16000)", b)
        self.assertNotIn("(fresh ? '&fresh=1' : ''), 12000)", b)

    def test_hourly_now_column_follows_local_clock(self):
        """2026-12-18 P20:逐小时页「现在」按 tzOffset + 当前时钟匹配列,不写死第一列。"""
        b = self.block
        self.assertIn('function petWxNowHour(fc)', b)
        self.assertIn("return ('0' + d.getUTCHours()).slice(-2) + ':00';", b)
        hourly = slice_between(b, 'function petWxCardHourly(fc, loading)', 'function petWxToMin(hm)')
        self.assertIn('const curH = petWxNowHour(fc);', hourly)
        self.assertIn('let nowIdx = 0;', hourly)
        self.assertIn("if (String(hs[k].time || '').slice(0, 5) === curH) { nowIdx = k; break; }", hourly)
        self.assertIn('const isNow = i === nowIdx;', hourly)
        self.assertIn("(isNow ? T('petwx.now', {}, '现在') : petWxEsc(h.time || ''))", hourly)
        self.assertNotIn("i === 0 ? '现在'", hourly)
        self.assertNotIn('i === 0', hourly)
        self.assertIn('.nav-wx-hr.is-now { background:', self.css)
        self.assertIn('.nav-wx-hr.is-now .nav-wx-hr-t { color:', self.css)

    def test_searchbox_weather_chip_reuses_cache_and_toggle(self):
        """2026-12-18 P21:搜索框右侧天气胶囊复用实况快照与卡片,开关独立,静默刷新不弹气泡。"""
        js = self.js
        chip = slice_between(js, '// ===== 搜索框右侧天气胶囊(2026-12-18 P21)', '// ===== 命令面板注册')
        self.assertIn('petWxChipInit();', js)
        self.assertIn("btn.id = 'navWxChip';", chip)
        self.assertIn('form.appendChild(btn);', chip)
        self.assertIn('petWeatherCardOpen();', chip)
        # 复用同一份实况快照/坐标键,不另起数据管道
        self.assertIn('const key = petWxKey(saved || {});', chip)
        self.assertIn('const snap = petWeatherCacheRead(key);', chip)
        self.assertNotIn('fetch(', chip)
        self.assertNotIn('PET_AI_URLS.weather', chip)
        # 开关:navShowWeather=0 或搜索框隐藏时不显示;空间不足 is-tight 收起
        self.assertIn("window.navStorageGet('navShowWeather') !== '0'", chip)
        self.assertIn("window.navStorageGet('navShowSearch') !== '0'", chip)
        self.assertIn("btn.classList.add('is-tight');", chip)
        self.assertIn('petWxChipFit();', chip)
        # 静默刷新:geo.quiet 让 petWeatherFromServer 跳过气泡;成功落盘后重画胶囊
        self.assertIn('const silent = !!(geo && geo.quiet);', js)
        self.assertIn('if (!silent) petWeatherShow(place, temp, feels, text, windKmh, obs,', js)
        self.assertIn("{ lat: saved.lat, lon: saved.lon, quiet: true }, key)", chip)
        srv = slice_between(js, 'function petWeatherFromServer(', 'function petFetchJson(')
        self.assertIn('petWxChipRender();   // 搜索框右侧胶囊同步(P21)', srv)
        # 预警列表取较新来源(与卡片同规则),有预警才出 ⚠
        self.assertIn("if (bf && Array.isArray(bf.alarms) && (bf.t || 0) >= ((snap && snap.t) || 0)) return bf.alarms;", chip)
        self.assertIn('nav-wx-chip__alarm', chip)
        # CSS:胶囊定位在搜索框右侧、隐藏规则与圆角令牌
        css = self.css
        for frag in ('#navWxChip', 'left: calc(100% + 12px)', 'border-radius: var(--nav-r-pill)',
                     '.nav-wx-chip__ico', '.nav-wx-chip__temp', '.nav-wx-chip__place',
                     '.nav-wx-chip__alarm', '#navWxChip.is-tight',
                     'body.nav-hide-wxchip #navWxChip', 'body.nav-focus-mode #navWxChip',
                     '@media (max-width: 1023.98px)'):
            self.assertIn(frag, css)

    def test_alarm_css_rules_exist(self):
        css = self.css
        for sel in ('.nav-wx-alarms:not(:empty)', '.nav-wx-alarm', '.nav-wx-alarm--red',
                    '.nav-wx-alarm--orange', '.nav-wx-alarm--yellow', '.nav-wx-alarm--blue',
                    '.nav-wx-alarm-ico', '.nav-wx-alarm-title', '.nav-wx-alarm-time'):
            self.assertIn(sel, css)


class NavPetWeatherLazyLoadTests(TestCase):
    """2026-12-26:pet-weather.js 改为按需加载——常驻链只带 pet-wxchip.js 底座,点天气/推荐/每日英语才拉完整模块。"""

    def test_chain_ships_wxchip_not_weather(self):
        html = cached_owner_page_html()
        # 2026-12-31:主链只剩 core/wxchip/pet;calendar-converter 与 china-cities 也拆出按需加载
        self.assertIn("['pet-core', 'pet-wxchip', 'pet']", html)
        self.assertNotIn("'calendar-converter', 'china-cities', 'pet-core'", html)
        self.assertIn('window.navLoadPetWeather', html)
        self.assertIn('window.navPetWeatherReady', html)
        self.assertIn("base + 'pet-weather.js' + v", html)

    def test_wxchip_is_standalone_base(self):
        wx = static_text('js/pet-wxchip.js')
        for frag in ('window.NavPetWx = {', 'function petWeatherFromServer(', 'function petWxChipInit() {',
                     'function petRegisterCommands() {', 'petWxChipInit();', 'petRegisterCommands();',
                     'window.navLoadPetWeather(function() {',
                     'window.NavPetWxShow', 'window.NavPetWxCardSync'):
            self.assertIn(frag, wx, frag)
        # resize 防抖定时器和 60s 轮询一样,pagehide 时要一起清掉(2026-12-28)
        self.assertIn('let petWxChipFitT = 0;', wx)
        self.assertIn('clearTimeout(petWxChipFitT); petWxChipFitT = 0;', wx)
        # 底座不依赖 NavPetModules / B 桥:桌宠核心还没启动也能画胶囊、静默刷实况
        self.assertNotIn('NavPetModules', wx)

    def test_weather_module_wires_hooks_and_reuses_base(self):
        w = static_text('js/pet-weather.js')
        for frag in ('const WX = window.NavPetWx || {};', 'const petWeatherFromServer = WX.fromServer;',
                     'window.NavPetWxShow = petWeatherShow;', 'window.NavPetWxCardSync = function() {',
                     'WX.setBrief(petWxBrief);', 'init: petWxInit'):
            self.assertIn(frag, w, frag)
        # 实况请求只在底座里留一份,不再各写一份
        self.assertNotIn('function petWeatherFromServer(', w)

    def test_core_loads_weather_on_demand_only(self):
        core = static_text('js/pet-core.js')
        for frag in ('function petExtOpen(name, args) {', 'window.navLoadPetWeather(run)',
                     "petExtOpen('petWeather', [])", "petExtOpen('petWeatherCardOpen', [])",
                     "petExtOpen('petDailyEn', [])", "petExtOpen('petSuggest',"):
            self.assertIn(frag, core, frag)
        # 预警巡检挂在心跳/切回标签页上:模块没加载就跳过,不为它单独拉脚本
        self.assertIn("const petWxAlarmWatch = function () { return petExtCall('petWxAlarmWatch'); };", core)
        self.assertNotIn("petExtOpen('petWxAlarmWatch'", core)
