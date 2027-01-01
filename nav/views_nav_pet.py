# nav/views_nav_pet.py
"""桌宠:地理定位、AI 对话、余额(2026-11-07 从 nav/views.py 按域拆出)。

公共常量与站点字段工具在 `views_nav_base`;`views.py` 只是回填门面。
"""

from .views_nav_base import owner_only, _NAV_META_UA, _json_body, logger
from django.views.decorators.http import require_POST, require_http_methods

from . import ai as ai_pipeline
from . import pet_sources  # noqa: E402  零密钥兜底语料源(2026-11-10),只依赖 requests
from . import pet_weather  # noqa: E402  天气主源(2026-11-18):中国气象局 + Open-Meteo 兜底
from . import pet_tools  # noqa: E402  受控 Tool Calling(2026-12-31)
from .ai import AiNotConfigured, AiRateLimited, AiUpstreamError  # noqa: E402
from .ai_key import encrypt_persisted_key  # noqa: E402
from .models import NavSite, NavAiConfig
from django.db.models import Case, F, FloatField, Q, When
from django.db.models.functions import Cast
from django.http import JsonResponse, StreamingHttpResponse
import json
import math
import re
import time
import requests


def _pet_rank(qs):
    """和全站常用度同口径:usage_score>0 用衰减分,老数据(0)回退 click_count。"""
    return qs.annotate(
        _usage_rank=Case(
            When(usage_score__gt=0, then=Cast('usage_score', FloatField())),
            default=Cast('click_count', FloatField()))
    ).order_by('-_usage_rank', '-click_count', 'name')


_PET_GEO_TIMEOUT = 8


_PET_GEO_CACHE_TTL = 60 * 60 * 6   # 地名解析结果极少变;6h 缓存也照顾 Nominatim 的 1 req/s 使用政策


def _pet_geo_strip_suffix(name):
    """去行政后缀比较:朝阳区/朝阳市/朝阳县 都视为「朝阳」。"""
    return re.sub(r'(市|县|区|旗|林区|特区|自治州|地区|盟)$', '', (name or '').strip())


def _pet_geo_score(hit, typed):
    """open-meteo 候选打分:名字完全匹配(去后缀)> 前缀匹配;同级比人口(对数)。"""
    score = 0.0
    t = _pet_geo_strip_suffix(typed)
    n = _pet_geo_strip_suffix(hit.get('name'))
    if t and n == t:
        score += 100
    elif t and n.startswith(t):
        score += 20
    score += min(50.0, math.log10((hit.get('population') or 0) + 1) * 10)
    return score


def _pet_geo_pick(results, typed):
    """从 open-meteo 候选里挑最优(纯解析,便于离线测试)。空返回 None。"""
    best, best_score = None, -1.0
    for hit in results or []:
        if not isinstance(hit, dict) or 'latitude' not in hit or 'longitude' not in hit:
            continue
        s = _pet_geo_score(hit, typed)
        if s > best_score:
            best, best_score = hit, s
    return best


@require_http_methods(['GET'])
def api_nav_pet_geo(request):
    """桌宠天气的城市解析代理:GET ?name=城市名。
    两级策略:open-meteo 打分后,完全同名且人口 ≥10 万直接用;
    不自信(重名/乡级地名/人口小)回落 Nominatim,两路都失败才用 open-meteo 最高分兜底。"""
    from django.core.cache import cache
    name = (request.GET.get('name') or '').strip()[:50]
    if not name:
        return JsonResponse({'status': 'error', 'message': '缺少城市名'}, status=400)
    import hashlib
    key = 'nav_pet_geo_v1:' + hashlib.sha1(name.encode('utf-8')).hexdigest()[:24]
    cached = cache.get(key)
    if cached:
        return JsonResponse(cached)
    best = None
    try:
        r = requests.get('https://geocoding-api.open-meteo.com/v1/search',
                         params={'count': 10, 'language': 'zh', 'name': name},
                         timeout=_PET_GEO_TIMEOUT, headers={'User-Agent': _NAV_META_UA})
        best = _pet_geo_pick(r.json().get('results'), name)
    except Exception as exc:   # 第一级地理编码失败还有 Nominatim 兜底
        logger.debug('open-meteo 城市解析失败 %s:%s', name, exc)
        best = None
    confident = bool(best) and _pet_geo_strip_suffix(best.get('name')) == _pet_geo_strip_suffix(name) \
        and (best.get('population') or 0) >= 100000
    place = None
    if not confident:
        # Nominatim 回落:朝阳区→北京、天河→广州天河区、朝阳市→辽宁(实测覆盖远好于 open-meteo 中文)
        try:
            r = requests.get('https://nominatim.openstreetmap.org/search',
                             params={'q': name, 'format': 'jsonv2', 'limit': 5,
                                     'accept-language': 'zh'},
                             headers={'User-Agent': 'FloriNav/1.0 (local pet weather tool)'},
                             timeout=_PET_GEO_TIMEOUT)
            hits = r.json() or []
            prefer = ('administrative', 'city', 'town', 'county', 'state_district')
            hit = next((h for h in hits if h.get('type') in prefer), None)
            if hit is None and hits:
                hit = hits[0]
            if hit:
                parts = [p.strip() for p in (hit.get('display_name') or '').split(',')]
                place = {'name': hit.get('name') or (parts[0] if parts else name),
                         'region': parts[1] if len(parts) > 1 else '',
                         'lat': float(hit['lat']), 'lon': float(hit['lon']),
                         'source': 'nominatim'}
        except Exception as exc:   # 两级都失败才告诉用户没找到,这里仍属可忽略
            logger.debug('Nominatim 城市解析失败 %s:%s', name, exc)
            place = None
    if place is None and best:
        place = {'name': best['name'], 'region': best.get('admin1') or '',
                 'lat': best['latitude'], 'lon': best['longitude'], 'source': 'open-meteo'}
    if place is None:
        # 国内兜底(2026-11-18):open-meteo 与 Nominatim 都在境外,国内常有首包超时。
        # 中国气象局的站点表本身就带经纬度,按名字能命中就直接用,别让整条链路一起死。
        place = pet_weather.cma_place(name)
    if place is None:
        return JsonResponse({'status': 'error',
                             'message': f'没找到「{name}」,去宠物设置里改个城市名吧'}, status=404)
    payload = {'status': 'ok', 'place': place}
    cache.set(key, payload, _PET_GEO_CACHE_TTL)
    return JsonResponse(payload)


def _pet_upstream_error_response(exc):
    """已配置但上游失败:如实报错,不降级去公开兜底源(避免泄露聊天内容/误报未配置)。"""
    retry_after = getattr(exc, 'retry_after', None)
    status = 429 if isinstance(exc, AiRateLimited) else 502
    payload = {'status': 'error', 'configured': True,
               'message': f'AI 接口暂时不可用：{exc}'}
    resp = JsonResponse(payload, status=status)
    if retry_after:
        resp['Retry-After'] = str(int(retry_after))
    return resp


def _pet_ai_status():
    cfg = NavAiConfig.get_solo()
    return {'status': 'ok', 'configured': NavAiConfig.is_configured(),
            'base_url': cfg.base_url, 'model': cfg.model,
            'api_key_set': bool(cfg.api_key),
            'model_classify': cfg.model_classify, 'model_pet': cfg.model_pet,
            'model_fast': cfg.model_fast, 'model_embed': cfg.model_embed,
            'embed_base_url': cfg.embed_base_url,
            'embed_api_key_set': bool(cfg.embed_api_key),
            'last_check_at': cfg.last_check_at.isoformat() if cfg.last_check_at else '',
            'last_check_ok': cfg.last_check_ok, 'last_check_ms': cfg.last_check_ms,
            'last_check_model': cfg.last_check_model,
            'last_check_message': cfg.last_check_message,
            'persona': cfg.pet_persona,
            'memory_rounds': cfg.pet_memory_rounds}


@require_http_methods(['GET', 'POST'])
@owner_only
def api_nav_pet_ai_config(request):
    """桌宠 AI 配置:GET 脱敏状态(persona/记忆轮数原文返回,非敏感);POST 保存。"""
    if request.method == 'GET':
        return JsonResponse(_pet_ai_status())
    data, err = _json_body(request)
    if err:
        return err
    cfg = NavAiConfig.get_solo()
    # 字段缺省不覆盖：聊天设置保存只提交 persona/memory_rounds，不能清空 base_url/model。
    if 'base_url' in data:
        cfg.base_url = str(data.get('base_url') or '').strip().rstrip('/')[:300]
    if str(data.get('api_key') or '').strip():
        cfg.api_key = encrypt_persisted_key(str(data.get('api_key')).strip())
    if 'model' in data:
        cfg.model = str(data.get('model') or '').strip()[:100]
    if 'model_classify' in data:
        cfg.model_classify = str(data.get('model_classify') or '').strip()[:100]
    if 'model_pet' in data:
        cfg.model_pet = str(data.get('model_pet') or '').strip()[:100]
    if 'model_fast' in data:
        cfg.model_fast = str(data.get('model_fast') or '').strip()[:100]
    if 'model_embed' in data:
        cfg.model_embed = str(data.get('model_embed') or '').strip()[:100]
    if 'embed_base_url' in data:
        cfg.embed_base_url = str(data.get('embed_base_url') or '').strip().rstrip('/')[:300]
    if str(data.get('embed_api_key') or '').strip():
        cfg.embed_api_key = encrypt_persisted_key(str(data.get('embed_api_key')).strip())
    if 'persona' in data:
        cfg.pet_persona = str(data.get('persona') or '').strip()[:2000]
    if 'memory_rounds' in data:
        try:
            rounds = int(data.get('memory_rounds') or 5)
        except (TypeError, ValueError):
            rounds = 5
        cfg.pet_memory_rounds = max(0, min(rounds, 20))
    if 'clear_memory' in data and data.get('clear_memory'):
        cfg.pet_memory = []
    cfg.save()
    return JsonResponse(_pet_ai_status())


PET_TOOL_MAX_ROUNDS = 3   # 最多 3 轮工具调用，第 4 轮强制无工具收口，避免死循环


def _pet_chat_with_tools(messages):
    """跑桌宠工具循环，返回 (final_meta, actions)。

    - 只读工具在服务端立即执行，结果以 role=tool 回传模型继续作答；
    - create_bookmark / toggle_theme 只产出 action 卡片（status=pending），
      不在服务端落任何写操作，等用户前端点确认；
    - 兼容旧测试/旧上游返回：meta 没有 tool_calls 时直接当最终回答。"""
    tools = pet_tools.tool_specs()
    actions = []
    meta = {}
    for round_i in range(PET_TOOL_MAX_ROUNDS + 1):
        kwargs = {'task': 'pet'}
        if round_i < PET_TOOL_MAX_ROUNDS:
            kwargs['tools'] = tools
            kwargs['tool_choice'] = 'auto'
        meta = ai_pipeline.chat_with_meta(messages, **kwargs)
        calls = meta.get('tool_calls') or []
        if not calls:
            return meta, actions
        messages.append({'role': 'assistant', 'content': meta.get('content') or '',
                         'tool_calls': calls})
        for call in calls:
            fn = call.get('function') if isinstance(call, dict) else {}
            fn = fn if isinstance(fn, dict) else {}
            name = fn.get('name') or ''
            result, action = pet_tools.execute_tool(name, fn.get('arguments'))
            if action:
                actions.append(action)
            messages.append({'role': 'tool', 'tool_call_id': call.get('id') or '',
                             'name': name,
                             'content': json.dumps(result, ensure_ascii=False)[:6000]})
    return meta, actions


def _pet_chat_finalize(cfg, text, meta, actions):
    """统一整理最终回答：拆表情包、截断、写记忆。返回 response payload。"""
    reply, meme = ai_pipeline.split_pet_meme(meta.get('content') or '')
    reply = reply[:2000]
    reasoning = (meta.get('reasoning') or '')[:2000]
    if reply:
        cfg.pet_memory = ai_pipeline.pet_memory_append(
            cfg.pet_memory, text, reply, rounds=cfg.pet_memory_rounds)
        cfg.save(update_fields=['pet_memory', 'updated_at'])
    return {'status': 'ok', 'reply': reply, 'meme': meme,
            'reasoning': reasoning, 'model': meta.get('model') or '',
            'elapsed_ms': meta.get('elapsed_ms'), 'actions': actions}


@require_POST
@owner_only
def api_nav_pet_chat(request):
    """桌宠对话:人设 + 时间上下文 + 最近 N 轮记忆 → 回复(可带 [图:名称] 配图 + 受控工具)。

    Tool Calling 接入后：只读工具（找站/闲置站/整理建议/测死链）直接跑，
    写操作（加书签/切主题）只回待确认 actions 卡片，前端点确认才生效。"""
    data, err = _json_body(request)
    if err:
        return err
    text = str(data.get('text') or '').strip()
    if not text:
        return JsonResponse({'status': 'error', 'message': '想跟我说点什么?'}, status=400)
    cfg = NavAiConfig.get_solo()
    try:
        messages = ai_pipeline.build_pet_messages(
            text, memory=cfg.pet_memory, with_tools=True)
        meta, actions = _pet_chat_with_tools(messages)
    except AiUpstreamError as exc:
        return _pet_upstream_error_response(exc)
    except AiNotConfigured as exc:
        # 没配 Key 不等于不能聊:先试免密钥兜底源(2026-11-10),都挂了才回配置提示
        reply, source = pet_sources.fallback_chat(text)
        if not reply:
            return JsonResponse({'status': 'error', 'configured': False,
                                 'message': str(exc)}, status=400)
        return JsonResponse({'status': 'ok', 'reply': reply, 'meme': None,
                             'source': source, 'degraded': True})
    payload = _pet_chat_finalize(cfg, text, meta, actions)
    if not payload.get('reply'):
        payload['reply'] = '我刚刚查了一圈，但没能整理出回复，换个说法再问我一次？'
    return JsonResponse(payload)


def _sse_line(payload):
    return 'data: ' + json.dumps(payload, ensure_ascii=False) + '\n\n'


def _pet_stream_events(messages, text, cfg):
    """SSE 事件生成器：逐 token 推 delta/reasoning；工具轮结束后继续下一轮流式回答。

    事件协议（每条都是 `data: {json}\n\n`，前端按 type 分发）：
      reasoning / delta / tool / done / error。"""
    tools = pet_tools.tool_specs()
    actions = []
    started = time.monotonic()
    for round_i in range(PET_TOOL_MAX_ROUNDS + 1):
        if round_i > 0:
            yield _sse_line({'type': 'round', 'index': round_i})
        kwargs = {'task': 'pet'}
        if round_i < PET_TOOL_MAX_ROUNDS:
            kwargs['tools'] = tools
            kwargs['tool_choice'] = 'auto'
        meta = {}
        for ev in ai_pipeline.stream_chat(messages, **kwargs):
            etype = ev.get('type')
            if etype == 'delta':
                yield _sse_line({'type': 'delta', 'text': ev.get('text') or ''})
            elif etype == 'reasoning':
                yield _sse_line({'type': 'reasoning', 'text': ev.get('text') or ''})
            elif etype == 'done':
                meta = ev
        calls = meta.get('tool_calls') or []
        if not calls:
            payload = _pet_chat_finalize(cfg, text, meta, actions)
            if not payload.get('reply'):
                payload['reply'] = '我刚刚查了一圈，但没能整理出回复，换个说法再问我一次？'
            yield _sse_line({'type': 'done', **payload})
            return
        messages.append({'role': 'assistant', 'content': meta.get('content') or '',
                         'tool_calls': calls})
        for call in calls:
            fn = call.get('function') if isinstance(call, dict) else {}
            fn = fn if isinstance(fn, dict) else {}
            name = fn.get('name') or ''
            yield _sse_line({'type': 'tool', 'name': name, 'state': 'running'})
            result, action = pet_tools.execute_tool(name, fn.get('arguments'))
            if action:
                actions.append(action)
            yield _sse_line({'type': 'tool', 'name': name, 'state': 'done',
                             'ok': bool(result.get('ok')),
                             'summary': (result.get('error') or result.get('message') or '')[:120]})
            messages.append({'role': 'tool', 'tool_call_id': call.get('id') or '',
                             'name': name,
                             'content': json.dumps(result, ensure_ascii=False)[:6000]})


@require_POST
@owner_only
def api_nav_pet_chat_stream(request):
    """桌宠流式聊天（SSE）。未配置/接口坏了前端会回退普通 POST /pet-ai/chat/。"""
    data, err = _json_body(request)
    if err:
        return err
    text = str(data.get('text') or '').strip()
    if not text:
        return JsonResponse({'status': 'error', 'message': '想跟我说点什么?'}, status=400)
    if not NavAiConfig.is_configured():
        return JsonResponse({'status': 'error', 'configured': False,
                             'message': '还没配置 AI 接口，先到设置里补上'}, status=400)
    cfg = NavAiConfig.get_solo()
    messages = ai_pipeline.build_pet_messages(text, memory=cfg.pet_memory, with_tools=True)

    def gen():
        try:
            yield from _pet_stream_events(messages, text, cfg)
        except (AiUpstreamError, AiNotConfigured) as exc:
            yield _sse_line({'type': 'error', 'status': 'error',
                             'message': f'AI 接口暂时不可用：{exc}'})
        except Exception as exc:   # 流已开始后任何异常都转成 error 事件，不能让连接裸断
            yield _sse_line({'type': 'error', 'status': 'error',
                             'message': f'流式回答中断：{type(exc).__name__}'})

    resp = StreamingHttpResponse(gen(), content_type='text/event-stream; charset=utf-8')
    resp['Cache-Control'] = 'no-cache'
    resp['X-Accel-Buffering'] = 'no'
    return resp


@require_POST
@owner_only
def api_nav_pet_tool_apply(request):
    """桌宠确认卡片落地：目前只有 create_bookmark（加书签草稿），用户点确认才写库。"""
    data, err = _json_body(request)
    if err:
        return err
    payload, status = pet_tools.apply_pet_action(data)
    return JsonResponse(payload, status=status)


@require_POST
@owner_only
def api_nav_pet_quick(request):
    """桌宠聊天窗口的站点快捷操作(2026-11-18):随机站 / 站点统计 / 站内搜索。

    聊天窗口里的 chip 直接调这里,返回一句自然语言 + 可点击的站点链接;
    不依赖 AI 接口,没配 Key 也能用。
    """
    data, err = _json_body(request)
    if err:
        return err
    action = str(data.get('action') or '').strip()
    sites = NavSite.objects.filter(archived_at__isnull=True)
    if action == 'random':
        count = sites.count()
        if not count:
            return JsonResponse({'status': 'error', 'message': '导航里还没有站点'}, status=404)
        import random
        site = sites.order_by('id')[random.randrange(count)]
        cat = site.category + ((' / ' + site.subcat) if site.subcat else '')
        reply = f'给你翻到一个：{site.name}（{cat}）'
        if site.description:
            reply += '\n' + site.description
        return JsonResponse({'status': 'ok', 'reply': reply,
                             'links': [{'name': site.name, 'url': site.url}]})
    if action == 'stats':
        total = sites.count()
        cats = sites.values('category').distinct().count()
        top = list(_pet_rank(sites)[:3])
        reply = f'导航里目前收了 {total} 个站点，共 {cats} 个大类。'
        if top and top[0].click_count:
            reply += '\n点得最多的是：' + '、'.join(s.name for s in top if s.click_count) + '。'
        return JsonResponse({'status': 'ok', 'reply': reply,
                             'links': [{'name': s.name, 'url': s.url} for s in top]})
    if action == 'search':
        q = str(data.get('query') or '').strip()[:50]
        if not q:
            return JsonResponse({'status': 'error', 'message': '要搜什么？给我个关键词'}, status=400)
        qs = list(_pet_rank(sites.filter(
            Q(name__icontains=q) | Q(url__icontains=q) | Q(description__icontains=q) |
            Q(category__icontains=q) | Q(subcat__icontains=q)
        ))[:6])
        if not qs:
            return JsonResponse({'status': 'ok', 'reply': f'没找到和「{q}」相关的站点，要不要换个词？',
                                 'links': []})
        reply = f'找到 {len(qs)} 个和「{q}」相关的站点：'
        return JsonResponse({'status': 'ok', 'reply': reply,
                             'links': [{'name': s.name, 'url': s.url} for s in qs]})
    return JsonResponse({'status': 'error', 'message': '不认识的快捷操作'}, status=400)


@require_POST
@owner_only
def api_nav_pet_whisper(request):
    """AI 碎碎念:一句日常碎碎念 + 可选配图。失败 400,前端静默回落本地语录。"""
    try:
        text, meme = ai_pipeline.pet_whisper_generate()
    except AiUpstreamError as exc:
        return _pet_upstream_error_response(exc)
    except AiNotConfigured as exc:
        # 碎碎念同样降价兜底:土味情话当语料,失败就维持原来的「静默回落本地语录」
        quip = pet_sources.sweet_nothing()
        if not quip:
            return JsonResponse({'status': 'error', 'configured': False,
                                 'message': str(exc)}, status=400)
        return JsonResponse({'status': 'ok', 'text': quip, 'meme': None,
                             'source': 'quip', 'degraded': True})
    return JsonResponse({'status': 'ok', 'text': text, 'meme': meme})


@require_http_methods(['GET'])
@owner_only
def api_nav_pet_balance(request):
    """DeepSeek 账户余额(仅官方 https://api.deepseek.com 支持)。缓存 5 分钟。

    2026-11-24 复核:这个端点原来连方法限制都没有,任何访客 GET 就能问出余额。"""
    from django.core.cache import cache
    if not NavAiConfig.is_configured():
        return JsonResponse({'status': 'error', 'configured': False,
                             'message': '还没接 AI 接口,查不了余额'}, status=400)
    cached = cache.get('nav_pet_balance')
    if cached is not None:
        return JsonResponse(cached)
    try:
        info = ai_pipeline.deepseek_balance()
    except AiUpstreamError as exc:
        return _pet_upstream_error_response(exc)
    except AiNotConfigured as exc:
        return JsonResponse({'status': 'error', 'message': str(exc)}, status=400)
    payload = {'status': 'ok', **info}
    cache.set('nav_pet_balance', payload, 300)
    return JsonResponse(payload)

@require_http_methods(['GET'])
def api_nav_pet_ip_geo(request):
    """桌宠「我没选过城市」时的 IP 定位兜底(2026-11-20 P0)。

    前端天气链路缺口:没配城市就直接写死广州,外地用户看到的是别人的天气。
    这里按本机出口 IP 反查所在地(中国气象局 → ipwho.is),只返回城市名与经纬度,
    不落库、不记录 IP;结果缓存 30 分钟,避免每次问天气都打一次上游。
    """
    from django.core.cache import cache
    cached = cache.get('nav_pet_ip_geo_v1')
    if cached:
        return JsonResponse(cached)
    place = pet_weather.ip_location()
    if not place:
        # 定位失败不等于天气不可用:前端会退到默认城市并在气泡里说明
        return JsonResponse({'status': 'error',
                             'message': '没能按网络定位,去宠物设置里选个城市吧'}, status=404)
    payload = {'status': 'ok', 'place': place}
    cache.set('nav_pet_ip_geo_v1', payload, 1800)
    return JsonResponse(payload)


@require_http_methods(['GET'])
def api_nav_pet_weather(request):
    """桌宠实况天气代理(2026-11-18):浏览器不再直连 open-meteo。

    国内实测 open-meteo 首包 8s 超时(第二次才回),而中国气象局同一时刻 0.18s;
    这里服务端统一取数:国内优先官方站点,海外/取不到再回落 open-meteo,结果缓存 10 分钟。
    """
    try:
        lat = float(request.GET.get('lat'))
        lon = float(request.GET.get('lon'))
    except (TypeError, ValueError):
        return JsonResponse({'status': 'error', 'message': '缺少经纬度'}, status=400)
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        return JsonResponse({'status': 'error', 'message': '经纬度不合法'}, status=400)
    name = (request.GET.get('name') or '').strip()[:50]
    fresh = request.GET.get('fresh') in ('1', 'true')   # 手动刷新:跳过缓存重取(内部 15 秒冷却锁)
    wx = pet_weather.weather_cached(lat, lon, name, fresh=fresh)
    if not wx:
        return JsonResponse({'status': 'error', 'message': '天气服务暂时取不到'}, status=502)
    return JsonResponse({'status': 'ok', 'weather': wx})


@require_http_methods(['GET'])
def api_nav_pet_brief(request):
    """天气气泡第二行:空气质量 + 明日预报。30 分钟缓存;两边都取不到才报错。"""
    from django.core.cache import cache
    try:
        lat = float(request.GET.get('lat'))
        lon = float(request.GET.get('lon'))
    except (TypeError, ValueError):
        return JsonResponse({'status': 'error', 'message': '缺少经纬度'}, status=400)
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        return JsonResponse({'status': 'error', 'message': '经纬度不合法'}, status=400)
    name = (request.GET.get('name') or '').strip()[:50]
    fresh = request.GET.get('fresh') in ('1', 'true')   # 手动刷新(P8):跳过 30 分钟缓存重取,15 秒冷却锁
    key = 'nav_pet_brief_%.2f_%.2f' % (lat, lon)
    if fresh and not cache.get(key + ':freshlock'):
        cache.set(key + ':freshlock', 1, pet_weather._FRESH_COOLDOWN)
    else:
        cached = cache.get(key)
        if cached is not None:
            return JsonResponse(cached)
    aqi = pet_sources.air_quality(lat, lon)
    # 明日预报优先复用实况缓存（省一次境外请求），未命中回落 open-meteo daily；
    # name 须原样传入（缓存键含显示名）；fresh=True 同步强制重取实况（共用 freshlock）。
    wx = pet_weather.weather_cached(lat, lon, name, fresh=fresh)
    tomorrow = (wx or {}).get('tomorrow') or pet_sources.daily_forecast(lat, lon)
    if not aqi and not tomorrow:
        return JsonResponse({'status': 'error', 'message': '空气和预报都取不到'},
                            status=502)
    # 预警回传给桌宠气泡(2026-12-18 P7):brief 本来就从 wx 复用同一条实况缓存,顺手带上,不增加上游请求
    alarms = (wx or {}).get('alarms') if isinstance(wx, dict) else None
    payload = {'status': 'ok', 'aqi': aqi, 'tomorrow': tomorrow,
               'alarms': alarms[:4] if isinstance(alarms, list) else []}
    # 手动刷新时如果实况还没刷新成功(拿到的是旧快照),只短缓存 60 秒,
    # 避免把旧空气/明日/预警锁进 30 分钟缓存。
    ttl = 60 if (fresh and isinstance(wx, dict) and wx.get('stale')) else 1800
    cache.set(key, payload, ttl)
    return JsonResponse(payload)


@require_http_methods(['GET'])
def api_nav_pet_forecast(request):
    """七日 + 未来 24 小时 + 日出日落(2026-12-18 P2):按需加载,30 分钟缓存。

    只有展开完整天气卡片时才调它;桌宠实况气泡仍只走 pet-weather,不给首屏加请求。
    """
    try:
        lat = float(request.GET.get('lat'))
        lon = float(request.GET.get('lon'))
    except (TypeError, ValueError):
        return JsonResponse({'status': 'error', 'message': '缺少经纬度'}, status=400)
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        return JsonResponse({'status': 'error', 'message': '经纬度不合法'}, status=400)
    # name 透传给 forecast_cached:境外源挂掉时国内降级预报要用它复用实况同源的 CMA days(2026-12-18 P4)
    name = (request.GET.get('name') or '').strip()[:50]
    fresh = request.GET.get('fresh') in ('1', 'true')   # 手动刷新:跳过缓存重取
    fc = pet_weather.forecast_cached(lat, lon, name, fresh=fresh)
    if not fc:
        return JsonResponse({'status': 'error', 'message': '预报暂时取不到'}, status=502)
    return JsonResponse({'status': 'ok', 'forecast': fc})


@require_http_methods(['GET'])
def api_nav_pet_daily_en(request):
    """每日英语:一条英文 + 译文,按小时缓存(接口本身一天一换)。"""
    from django.core.cache import cache
    cached = cache.get('nav_pet_daily_en')
    if cached is not None:
        return JsonResponse(cached)
    data = pet_sources.daily_english()
    if not data:
        return JsonResponse({'status': 'error', 'message': '今天没取到句子'}, status=502)
    payload = {'status': 'ok', **data}
    cache.set('nav_pet_daily_en', payload, 3600)
    return JsonResponse(payload)
