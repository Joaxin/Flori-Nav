# nav/views_nav_ai.py
"""AI 找站:配置、生成、解析、导入、元数据抓取(2026-11-07 从 nav/views.py 按域拆出)。

公共常量与站点字段工具在 `views_nav_base`;`views.py` 只是回填门面。
"""

from .views_nav_base import (NAV_AI_IMPORT_MAX, NAV_META_READ_MAX, NAV_URL_MAX, owner_only, _NAV_META_UA,
                             _clean_nav_tags, _json_body, _normalize_nav_url, _parse_site_meta,
                             _read_response_capped, _safe_get, logger)
from django.views.decorators.http import require_POST, require_http_methods
from .views_nav_check import NAV_LINK_TOTAL_TIMEOUT, _nav_check_links, _nav_is_same_site, _nav_site_key

from . import ai as ai_pipeline
from . import ai_cache
from . import ai_search
from . import ai_skin
from . import ai_rag
from . import ai_replace
from .ai_key import decrypt_or_blank, encrypt_persisted_key
from .ai import (  # noqa: E402  置于模块底部导入区之后,保持依赖方向干净
    AI_RETRY_AFTER_MAX, AiNotConfigured, AiRateLimited, AiUpstreamError,
    adapt_payload_after_400, response_error_text, response_has_hard_quota,
    retry_after_seconds, retry_delay_for_response,
)
from .models import NavSite, NavCategory, NavAiConfig, NavAiCallLog, NavAiEndpoint, NavRateLimit
from concurrent.futures import ThreadPoolExecutor, as_completed
from django.db import IntegrityError, transaction
from django.http import JsonResponse
from django.utils import timezone
from urllib.parse import urlparse
import json
import requests
import time
import math

# 探测模型遇到队列忙 429/5xx 时的单次退避秒数;测试里会 patch 成 0 以免空等。
AI_PROBE_RETRY_DELAY = 0.4

# 同一种 AI 动作的最小间隔(秒):语义找站/录入推荐/生成候选都是点一次就打一次上游,防误连点和脚本空转烧配额。
# 批量分类会由前端自动逐批连发,不在此列。计数落 NavRateLimit 多实例共用。
NAV_AI_COOLDOWN_SECONDS = 3
_AI_COOLDOWN_MEM = {}


def _ai_cooldown_hit(action, seconds=None):
    """同一 AI 动作在冷却窗口内返回还需等待的秒数(拒绝本次);放行返回 0 并记下时间。
    NavRateLimit 行锁保证多实例并发双击只放行一次;库不可用时退回进程内计时,不把功能挡死。"""
    seconds = NAV_AI_COOLDOWN_SECONDS if seconds is None else seconds
    key = 'ai:' + str(action)
    now = time.time()
    try:
        with transaction.atomic():
            NavRateLimit.objects.get_or_create(key=key, defaults={'hits': []})
            row = NavRateLimit.objects.select_for_update().get(key=key)
            raw = row.hits if isinstance(row.hits, list) else []
            last = 0.0
            for x in raw:
                try:
                    last = max(last, float(x))
                except (TypeError, ValueError):
                    continue
            wait = seconds - (now - last)
            if last and wait > 0:
                return max(1, int(math.ceil(wait)))
            row.hits = [now]
            row.save(update_fields=['hits', 'updated_at'])
            return 0
    except Exception:
        last = _AI_COOLDOWN_MEM.get(key, 0.0)
        wait = seconds - (now - last)
        if last and wait > 0:
            return max(1, int(math.ceil(wait)))
        _AI_COOLDOWN_MEM[key] = now
        return 0


def _ai_cooldown_response(action):
    wait = _ai_cooldown_hit(action)
    if not wait:
        return None
    return JsonResponse({'status': 'error', 'code': 'ai_cooldown',
                         'message': '操作太频繁,请 %d 秒后再试' % wait,
                         'retry_after': wait}, status=429)


def _nav_ai_error_response(exc):
    """AI 异常细分:未配置 / 限流冷却 / 其他上游失败,别让前端把 429 当成没配置。"""
    if isinstance(exc, AiRateLimited):
        payload = {'status': 'error', 'code': 'ai_rate_limited', 'message': str(exc)}
        if exc.retry_after is not None:
            payload['retry_after'] = exc.retry_after
        return JsonResponse(payload, status=429)
    if isinstance(exc, AiUpstreamError):
        return JsonResponse({'status': 'error', 'code': 'ai_upstream_error',
                             'message': str(exc)}, status=502)
    return JsonResponse({'status': 'error', 'code': 'ai_not_configured',
                         'message': str(exc)}, status=400)


def _nav_ai_last_check(cfg):
    """最近一次模型探活的诊断摘要(时间用本地时区字符串,前端直接显示)。"""
    return {'last_check_at': cfg.last_check_at.isoformat() if cfg.last_check_at else '',
            'last_check_ok': cfg.last_check_ok,
            'last_check_ms': cfg.last_check_ms,
            'last_check_model': cfg.last_check_model,
            'last_check_message': cfg.last_check_message}


def _ai_config_snapshot():
    """当前接口/模型配置快照（供结果缓存指纹用：配置变了不返回旧结果）。"""
    c = NavAiConfig.get_solo()
    return {'base_url': c.base_url, 'model': c.model,
            'model_classify': c.model_classify, 'model_pet': c.model_pet,
            'model_fast': c.model_fast, 'model_embed': c.model_embed,
            'embed_base_url': c.embed_base_url}


def _nav_ai_key_hint(key):
    """Key 末四位:前端用它告诉用户「这条档案里存的是哪把 Key」。"""
    key = str(key or '').strip()
    if not key:
        return ''
    return ('••••' + key[-4:]) if len(key) >= 8 else '•' * len(key)


def _nav_ai_endpoint_brief(ep):
    # 先解密再出脱敏标记/末四位;密文损坏视为无 Key,绝不把密文回给浏览器。
    plain = decrypt_or_blank(ep.api_key)
    return {'id': ep.id, 'base_url': ep.base_url, 'model': ep.model,
            'api_key_set': bool(plain), 'api_key_hint': _nav_ai_key_hint(plain),
            'last_ok_at': ep.last_ok_at.isoformat() if ep.last_ok_at else ''}


def _nav_ai_endpoint_list():
    """已保存的接口档案,最近成功过的排前面;最多回 30 条够下拉用。"""
    return [_nav_ai_endpoint_brief(ep) for ep in NavAiEndpoint.objects.all()[:30]]


def _nav_ai_key_for(base, api_key='', endpoint_id=None):
    """前端没带 Key 时,按接口地址从档案里取。

    2026-12-02:以前只要 Key 留空就无条件沿用单例里的旧 Key。换到另一个接口
    时那把 Key 是别人的,必然 401。现在只认「同一地址」的存档;地址没变才
    回落到当前配置,彻底避免跨接口借 Key。"""
    key = str(api_key or '').strip()
    if key:
        return key
    base = str(base or '').strip().rstrip('/')
    if not base:
        return ''
    qs = NavAiEndpoint.objects.filter(base_url=base)
    if endpoint_id:
        ep = qs.filter(pk=endpoint_id).first()
        if ep:
            return decrypt_or_blank(ep.api_key)
    ep = qs.first()
    if ep:
        return decrypt_or_blank(ep.api_key)
    cfg = NavAiConfig.get_solo()
    if str(cfg.base_url or '').strip().rstrip('/') == base:
        # 与端点档案路径一致:损坏/解密失败视为无 Key,不把错误抛给上游请求。
        return decrypt_or_blank(cfg.api_key)
    return ''


def _nav_ai_remember_endpoint(base_url, model='', api_key=''):
    """保存成功的接口记一份档案。Key 留空时保留原档案里的 Key。"""
    base = str(base_url or '').strip().rstrip('/')
    if not base:
        return None
    ep = NavAiEndpoint.objects.filter(base_url=base).first() or NavAiEndpoint(base_url=base)
    key = str(api_key or '').strip()
    if key:
        # 截断/列宽自检统一在 ai_key 内按字节完成;密文上不做截断(破坏 MAC)。
        ep.api_key = encrypt_persisted_key(key)
    if model:
        ep.model = str(model)[:100]
    ep.last_ok_at = timezone.now()
    ep.save()
    return ep


def _nav_ai_config_payload(cfg):
    cfg_dict = {'model': cfg.model, 'model_classify': cfg.model_classify,
                'model_pet': cfg.model_pet, 'model_fast': cfg.model_fast,
                'model_embed': cfg.model_embed}
    return {'status': 'ok',
            'configured': NavAiConfig.is_configured(),
            'base_url': cfg.base_url, 'model': cfg.model,
            'api_key_set': bool(cfg.api_key),
            'api_key_hint': _nav_ai_key_hint(decrypt_or_blank(cfg.api_key)),
            'model_classify': cfg.model_classify, 'model_pet': cfg.model_pet,
            'model_fast': cfg.model_fast, 'model_embed': cfg.model_embed,
            'embed_base_url': cfg.embed_base_url,
            'embed_api_key_set': bool(cfg.embed_api_key),
            'embed_api_key_hint': _nav_ai_key_hint(decrypt_or_blank(cfg.embed_api_key)),
            'routes': ai_pipeline.model_routes(cfg_dict),
            'embedding': ai_search.embedding_coverage(),
            'endpoints': _nav_ai_endpoint_list(),
            **_nav_ai_last_check(cfg)}


@require_http_methods(['GET', 'POST'])
@owner_only
def api_nav_ai_config(request):
    """导航 AI 配置:GET 返回脱敏状态,POST 保存(只覆盖真的带了的字段)。"""
    if request.method == 'GET':
        return JsonResponse(_nav_ai_config_payload(NavAiConfig.get_solo()))
    data, err = _json_body(request)
    if err:
        return err
    cfg = NavAiConfig.get_solo()
    if 'base_url' in data:
        cfg.base_url = str(data.get('base_url') or '').strip().rstrip('/')[:300]
    if 'api_key' in data:
        # 留空 = 沿用同地址档案里的 Key;换地址时不再借用旧接口的 Key。
        # 字节截断与列宽自检在加密函数内统一完成。
        plain_key = _nav_ai_key_for(cfg.base_url, data.get('api_key'),
                                    data.get('endpoint_id'))
        cfg.api_key = encrypt_persisted_key(plain_key)
    if 'model' in data:
        cfg.model = str(data.get('model') or '').strip()[:100]
    # 只有前端真的带了这些字段才覆盖:局部保存(例如只改分类模型)不该清空别的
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
    if 'embed_api_key' in data:
        # 留空 = 保持原有 Embedding Key（不因局部保存清空）
        new_ek = str(data.get('embed_api_key') or '').strip()
        if new_ek:
            cfg.embed_api_key = encrypt_persisted_key(new_ek)
    cfg.save()
    # 保存接口(而不是只改分类模型)就把这份接口记成档案,下拉里下次能直接选
    if ('base_url' in data or 'model' in data or 'api_key' in data) and cfg.base_url and cfg.model:
        _nav_ai_remember_endpoint(cfg.base_url, cfg.model, decrypt_or_blank(cfg.api_key))
    return JsonResponse(_nav_ai_config_payload(cfg))


@require_http_methods(['GET', 'POST'])
@owner_only
def api_nav_ai_embed(request):
    """可选 Embedding 向量索引：GET 查状态；POST {action:'index', limit:64} 增量构建。

    前端/运维分批调用直到 remaining=0；未配置 Embedding 模型时返回明确提示，
    站内检索自动沿用无向量的关键词/拼音/Old-LLM 路径。"""
    if request.method == 'GET':
        state = ai_search.embedding_coverage()
        return JsonResponse({'status': 'ok', **state})
    data, err = _json_body(request)
    if err:
        return err
    action = str(data.get('action') or 'index').strip()
    if action != 'index':
        state = ai_search.embedding_coverage()
        return JsonResponse({'status': 'ok', **state})
    try:
        limit = int(data.get('limit') or ai_search.EMBED_BATCH_MAX)
    except (TypeError, ValueError):
        limit = ai_search.EMBED_BATCH_MAX
    try:
        result = ai_search.index_embeddings(limit=limit)
    except AiNotConfigured as exc:
        return _nav_ai_error_response(exc)
    except Exception as exc:
        logger.warning('nav_ai_embed failed: %s', exc)
        return JsonResponse({'status': 'error',
                             'message': 'Embedding 索引构建失败（%s）' % str(exc)[:140]}, status=502)
    state = ai_search.embedding_coverage()
    # indexed/remaining 在 coverage 里已有同名字段：coverage 的 indexed 是总覆盖数，
    # processed 才是本次批量真正向量化的条数，二者不能互相覆盖。
    payload = {'status': 'ok'}
    payload.update(state)
    payload.update({'processed': result['indexed'], 'remaining': result['remaining'],
                    'batch_model': result.get('model') or ''})
    return JsonResponse(payload)


@require_POST
@owner_only
def api_nav_ai_endpoint_delete(request):
    """删掉一条接口档案(不影响当前生效配置,只影响下拉里的存档)。"""
    data, err = _json_body(request)
    if err:
        return err
    try:
        eid = int(data.get('id') or 0)
    except (TypeError, ValueError):
        eid = 0
    if not eid:
        return JsonResponse({'status': 'error', 'message': '缺少接口档案 id'}, status=400)
    NavAiEndpoint.objects.filter(pk=eid).delete()
    return JsonResponse({'status': 'ok', 'endpoints': _nav_ai_endpoint_list()})


@require_http_methods(['GET'])
@owner_only
def api_nav_ai_logs(request):
    """最近 AI 调用记录(只读):排查「刚才那一下为什么失败」用。

    只存摘要不存正文:站点清单体积大,而且没必要长期留在库里。"""
    rows = list(NavAiCallLog.objects.values(
        'id', 'task', 'model', 'ok', 'elapsed_ms', 'http_status', 'message', 'created_at')[:20])
    return JsonResponse({'status': 'ok', 'logs': [
        {'task': r['task'], 'model': r['model'], 'ok': r['ok'],
         'elapsed_ms': r['elapsed_ms'], 'http_status': r['http_status'],
         'message': r['message'],
         'at': r['created_at'].isoformat() if r['created_at'] else ''} for r in rows]})


@require_POST
@owner_only
def api_nav_ai_models(request):
    """探测 OpenAI 兼容接口的模型列表(GET {base_url}/models)。

    前端「检测模型」按钮 / 接口地址失焦时调用。浏览器直连本机网关(Magpie
    127.0.0.1:3425)会被 CORS 和混合内容拦住,所以统一由服务端代取。
    """
    data, err = _json_body(request)
    if err:
        return err
    base = str(data.get('base_url') or '').strip().rstrip('/')
    if not base:
        return JsonResponse({'status': 'error', 'message': '先填接口地址'}, status=400)
    parsed = urlparse(base)
    if parsed.scheme not in ('http', 'https') or not parsed.netloc:
        return JsonResponse({'status': 'error',
                             'message': '接口地址要以 http:// 或 https:// 开头'}, status=400)
    key = _nav_ai_key_for(base, data.get('api_key'), data.get('endpoint_id'))
    headers = {'User-Agent': _NAV_META_UA}
    if key:
        headers['Authorization'] = f'Bearer {key}'
    urls = [base + '/models']
    if '/v1' not in base:
        urls.append(base + '/v1/models')      # DeepSeek 官方常用不带 /v1 的写法,补一次再试
    resp = None
    for url in urls:
        try:
            # 流式读取 + 封顶,别把超大模型列表整包缓冲进内存;禁用跳转,防被引到内网/超长重定向链
            resp = requests.get(url, headers=headers, timeout=6, stream=True, allow_redirects=False)
        except requests.RequestException as exc:
            return JsonResponse({'status': 'error', 'message': f'连不上接口:{exc}'}, status=502)
        if resp.status_code == 200:
            break
        if resp.status_code in (401, 403):
            _read_response_capped(resp, 4096)
            return JsonResponse({'status': 'error', 'message': '鉴权失败,检查 API Key'}, status=502)
        if 300 <= resp.status_code < 400:
            _read_response_capped(resp, 4096)
            return JsonResponse({'status': 'error',
                                 'message': '接口地址发生跳转,请直接填写跳转后的地址'}, status=502)
        _read_response_capped(resp, 4096)
        resp = None
    if resp is None:
        return JsonResponse({'status': 'error',
                             'message': '这个接口没有 /models,不支持自动检测(手动填模型名即可)'},
                            status=502)
    raw = _read_response_capped(resp, 2_000_000 + 1)
    if len(raw) > 2_000_000:
        return JsonResponse({'status': 'error', 'message': '模型列表过大,拒绝解析'}, status=502)
    try:
        body = json.loads(raw.decode('utf-8'))
    except (ValueError, UnicodeDecodeError):
        return JsonResponse({'status': 'error', 'message': '接口返回的不是 JSON'}, status=502)
    items = body.get('data') if isinstance(body, dict) else None
    if not isinstance(items, list):
        return JsonResponse({'status': 'error', 'message': '返回里没有 data 模型列表'}, status=502)
    models, seen = [], set()
    for it in items:
        if isinstance(it, dict):
            mid = str(it.get('id') or '').strip()
            if not mid or mid in seen:
                continue
            seen.add(mid)
            models.append({'id': mid,
                           'name': str(it.get('display_name') or it.get('name') or mid),
                           'owned_by': str(it.get('owned_by') or '')})
        elif isinstance(it, str) and it.strip() and it not in seen:
            seen.add(it)
            models.append({'id': it, 'name': it, 'owned_by': ''})
    return JsonResponse({'status': 'ok', 'count': len(models), 'models': models})


def _nav_ai_save_check(base_url, model, ok, latency_ms, message='', http_status=None):
    """把探活结果写进单例诊断(仅当测的正是当前已保存的 base_url + model)。

    测试下拉里的其它候选模型时不能污染当前配置的健康状态:否则失败一次其它模型,
    首页就会把已配置好的 AI 入口误标成「接口异常」并藏掉增强触点。"""
    cfg = NavAiConfig.get_solo()
    base = str(base_url or '').strip().rstrip('/')
    model = str(model or '').strip()
    if (str(cfg.base_url or '').strip().rstrip('/') != base
            or str(cfg.model or '').strip() != model):
        return False
    cfg.last_check_at = timezone.now()
    cfg.last_check_ok = bool(ok)
    cfg.last_check_ms = max(0, int(latency_ms or 0))
    cfg.last_check_model = model[:100]
    cfg.last_check_message = str(message or '')[:200]
    cfg.save(update_fields=['last_check_at', 'last_check_ok', 'last_check_ms',
                            'last_check_model', 'last_check_message', 'updated_at'])
    return True


@require_POST
@owner_only
def api_nav_ai_model_test(request):
    """单模型探活:真发一次极小 chat 请求,判断这个模型到底能不能用。

    「检测模型」只能证明接口列出了它;限流/欠费/模型下线只有真调一次才知道
    (Magpie 的 our-free-model 就是列表里有、一用就 429)。前端对下拉里的模型
    逐个调用本接口,把 ✅/❌ 标在列表上。
    """
    data, err = _json_body(request)
    if err:
        return err
    base = str(data.get('base_url') or '').strip().rstrip('/')
    model = str(data.get('model') or '').strip()
    if not base or not model:
        return JsonResponse({'status': 'error', 'message': '缺少接口地址或模型名'}, status=400)
    if urlparse(base).scheme not in ('http', 'https'):
        return JsonResponse({'status': 'error', 'message': '接口地址要以 http:// 或 https:// 开头'},
                            status=400)
    key = _nav_ai_key_for(base, data.get('api_key'), data.get('endpoint_id'))
    headers = {'Content-Type': 'application/json'}
    if key:
        headers['Authorization'] = f'Bearer {key}'
    started = time.time()

    def probe_fail(message, http_status=None, code=None, retry_after=None, stop_batch=False):
        latency = round((time.time() - started) * 1000)
        _nav_ai_save_check(base, model, False, latency, message, http_status)
        payload = {'status': 'ok', 'ok': False, 'http': http_status,
                   'message': message[:160], 'latency_ms': latency}
        if code:
            payload['code'] = code
        if retry_after is not None:
            payload['retry_after'] = retry_after
        if stop_batch:
            payload['stop_batch'] = True
        return JsonResponse(payload)

    payload = {'model': model,
               'messages': [{'role': 'user', 'content': '只回复 OK'}],
               'max_tokens': 8, 'temperature': 0}
    # 探活失败（超时/连不上/队列忙 429/5xx）重试一次：首次 10s，重试 15s，避免网关排队误判不可用。
    # 但长冷却 429（如 Retry-After: 4310 的免费池）与硬配额不重试：每打一次都在续冷却。
    # 400 明确说某参数不支持（推理模型拒绝 temperature / max_tokens）时就地降级请求体再试。
    resp = None
    last_err = ''
    attempt = 0
    param_fallbacks = 0
    while True:
        timeout_s = 10 if attempt == 0 else 15
        try:
            resp = requests.post(base + '/chat/completions', headers=headers,
                                 json=dict(payload), timeout=timeout_s)
        except requests.Timeout:
            resp = None
            last_err = '超时(10s 没响应)' if attempt == 0 else '超时(重试 15s 仍没响应)'
            if attempt == 0:
                attempt = 1
                continue
            break
        except requests.RequestException as exc:
            resp = None
            last_err = f'连不上:{exc}'
            if attempt == 0:
                attempt = 1
                continue
            break
        if (resp.status_code == 400 and param_fallbacks < 2
                and adapt_payload_after_400(payload, resp)):
            param_fallbacks += 1
            continue
        if attempt == 0 and resp.status_code in (429, 500, 502, 503, 504):
            delay = retry_delay_for_response(resp, AI_PROBE_RETRY_DELAY)
            if delay is not None:
                last_err = f'HTTP {resp.status_code}'
                if delay:
                    time.sleep(delay)
                attempt = 1
                resp = None
                continue
        break
    if resp is None:
        return probe_fail(last_err or '测试失败')
    latency = round((time.time() - started) * 1000)
    if resp.status_code != 200:
        message = f'HTTP {resp.status_code}'
        detail = response_error_text(resp)
        if detail:
            message = detail
        if resp.status_code == 429:
            ra = retry_after_seconds(resp)
            stop = (response_has_hard_quota(resp) or ra is None or ra > AI_RETRY_AFTER_MAX)
            return probe_fail(message, resp.status_code, code='rate_limited',
                              retry_after=ra, stop_batch=stop)
        return probe_fail(message, resp.status_code)
    try:
        body = resp.json()
    except ValueError:
        return probe_fail('返回不是 JSON')
    if not isinstance(body, dict):
        return probe_fail('返回格式异常')
    if body.get('error'):   # 有的网关 200 里塞 error,不能只看状态码
        err = body.get('error')
        msg = err.get('message') if isinstance(err, dict) else str(err)
        return probe_fail(str(msg or '接口返回 error'))
    choices = body.get('choices')
    if not isinstance(choices, list) or not choices:
        return probe_fail('返回 choices 为空')
    msg_obj = choices[0].get('message') if isinstance(choices[0], dict) else None
    if not isinstance(msg_obj, dict):
        return probe_fail('返回里没有 message')
    # 推理模型可能把 8 个 token 全用在 reasoning 上,content 为空但 reasoning 有内容也算可用
    content = str(msg_obj.get('content') or '').strip()
    reasoning = str(msg_obj.get('reasoning_content') or '').strip()
    tool_calls = msg_obj.get('tool_calls') if isinstance(msg_obj.get('tool_calls'), list) else []
    if not (content or reasoning or tool_calls):
        return probe_fail('返回内容为空')
    _nav_ai_save_check(base, model, True, latency, '可用', 200)
    return JsonResponse({'status': 'ok', 'ok': True, 'http': 200, 'message': '可用',
                         'latency_ms': latency})


@require_POST
@owner_only
def api_nav_ai_generate(request):
    """按大类/小类/场景生成网站候选(草稿,不入库)。同域名已有的候选直接剔除。"""
    data, err = _json_body(request)
    if err:
        return err
    category = str(data.get('category') or '').strip()[:50]
    subcat = str(data.get('subcat') or '').strip()[:50]
    if not category:
        return JsonResponse({'status': 'error', 'message': '请先选择大类'}, status=400)
    scene = data.get('scene')
    if scene is not None and not isinstance(scene, str):
        return JsonResponse({'status': 'error', 'message': 'scene 必须是字符串'}, status=400)
    try:
        count = int(data.get('count') or 8)
    except (TypeError, ValueError):
        return JsonResponse({'status': 'error', 'message': 'count 必须是整数'}, status=400)
    existing = list(NavSite.objects.filter(category=category)
                    .values('name', 'url'))[:50]
    sub_options = list(NavSite.objects.filter(category=category).exclude(subcat='')
                       .values_list('subcat', flat=True).distinct().order_by('subcat'))[:30]
    cool = _ai_cooldown_response('generate')
    if cool:
        return cool

    def _produce_drafts():
        meta = {}
        drafts = ai_pipeline.generate_site_drafts(
            scene=scene, category_name=category,
            sub_name=subcat, count=count,
            existing_sites=existing, sub_options=sub_options, meta_out=meta)
        return {'drafts': drafts, 'meta': meta}

    fingerprint = ai_cache.corpus_fingerprint() + '|' + ai_cache.config_fingerprint(
        _ai_config_snapshot())
    cache_key = ai_cache.make_key('generate', '', {
        'category': category, 'subcat': subcat, 'scene': scene, 'count': count,
        'existing': [(s['name'], s['url']) for s in existing],
        'sub_options': list(sub_options)}, fingerprint)
    try:
        cached, was_cached = ai_cache.result_get_or_set(cache_key, _produce_drafts)
        drafts = cached['drafts']
        meta = cached['meta']
    except AiNotConfigured as exc:
        return _nav_ai_error_response(exc)
    # 同域名过滤:库里已有该域(含子域)的候选剔除
    all_hosts = [_nav_site_key(urlparse(u).hostname)
                 for u in NavSite.objects.values_list('url', flat=True)]
    all_hosts = [h for h in all_hosts if h]
    kept, skipped = [], []
    for d in drafts:
        host = urlparse(_normalize_nav_url(d['url']) or d['url']).hostname
        if host and any(_nav_is_same_site(host, h) for h in all_hosts):
            d['skipped_reason'] = '导航中已有同域名站点'
            skipped.append(d)
        else:
            kept.append(d)
    return JsonResponse({'status': 'ok', 'drafts': kept, 'skipped': skipped,
                         # 本次调用的元信息(2026-11-19):前端在候选上方标注,
                         # 换模型后一眼能看出这次到底用的哪个、花了多久
                         'model': meta.get('model', ''),
                         'elapsed_ms': meta.get('elapsed_ms'),
                         'repaired': bool(meta.get('repaired')),
                         'cached': bool(was_cached)})


@require_POST
@owner_only
def api_nav_ai_prompt(request):
    """「无 API 手动模式」第一步:构造与 API 管线完全一致的提示词,供复制到任意外部 AI。

    不调用任何接口、不要求 NavAiConfig 已配置——没有 key 也能用。"""
    data, err = _json_body(request)
    if err:
        return err
    category = str(data.get('category') or '').strip()[:50]
    subcat = str(data.get('subcat') or '').strip()[:50]
    if not category:
        return JsonResponse({'status': 'error', 'message': '请先选择大类'}, status=400)
    scene = data.get('scene')
    if scene is not None and not isinstance(scene, str):
        return JsonResponse({'status': 'error', 'message': 'scene 必须是字符串'}, status=400)
    try:
        count = int(data.get('count') or 8)
    except (TypeError, ValueError):
        return JsonResponse({'status': 'error', 'message': 'count 必须是整数'}, status=400)
    existing = list(NavSite.objects.filter(category=category).values('name', 'url'))[:50]
    sub_options = list(NavSite.objects.filter(category=category).exclude(subcat='')
                       .values_list('subcat', flat=True).distinct().order_by('subcat'))[:30]
    try:
        system_prompt, user_prompt = ai_pipeline.build_site_prompts(
            scene=scene, category_name=category, sub_name=subcat,
            count=count, existing_sites=existing, sub_options=sub_options)
    except AiNotConfigured as exc:
        return JsonResponse({'status': 'error', 'message': str(exc)}, status=400)
    # 合成单段文本:网页版 AI 只有一个输入框,系统约束 + 场景要求一起给
    prompt = f'{system_prompt}\n\n---\n\n{user_prompt}'
    return JsonResponse({'status': 'ok', 'prompt': prompt})


@require_POST
@owner_only
def api_nav_ai_parse(request):
    """「无 API 手动模式」第二步:解析从外部 AI 复制回来的候选,返回草稿走既有预览测活导入。

    容忍 ```json 围栏和前后废话;解析不出 JSON 数组时给可操作的提示而非 500。"""
    data, err = _json_body(request)
    if err:
        return err
    try:
        count = int(data.get('count') or 8)
    except (TypeError, ValueError):
        count = 8
    text = data.get('text')
    if not isinstance(text, str) or not text.strip():
        return JsonResponse({'status': 'error', 'message': '请先粘贴 AI 的回复'}, status=400)
    try:
        drafts = ai_pipeline.parse_site_drafts(text, count)
    except AiNotConfigured as exc:
        return JsonResponse({'status': 'error', 'message': str(exc)}, status=400)
    except ValueError as exc:
        return JsonResponse({'status': 'error',
                             'message': f'没能从粘贴内容里解析出 JSON 数组({exc})。'
                                        '请完整复制 AI 的回复(通常含 ```json 围栏)后重试'},
                            status=400)
    return JsonResponse({'status': 'ok', 'drafts': drafts})


def _nav_meta_best_effort(url, proxy=''):
    """尽力抓取站点标题/favicon/简介;失败返回空 dict(不影响导入)。

    proxy 与测活保持一致:被墙站测活走代理通过、抓 meta 直连必失败,标题图标会全空。"""
    try:
        kwargs = {'timeout': 8, 'headers': {'User-Agent': _NAV_META_UA}}
        if proxy:
            kwargs['proxies'] = {'http': proxy, 'https': proxy}
        kwargs['stream'] = True
        response = _safe_get(url, **kwargs)   # 逐跳校验,防 302 → 内网
        response.raise_for_status()
        final_url = response.url if isinstance(getattr(response, 'url', None), str) else url
        if urlparse(final_url).scheme not in ('http', 'https'):
            try:
                response.close()
            except Exception:
                pass
            return {}
        body = _read_response_capped(response, NAV_META_READ_MAX)
        meta = _parse_site_meta(final_url, body)
        return meta if isinstance(meta, dict) else {}
    except Exception as exc:
        logger.debug('抓取站点 meta 失败 %s:%s', url, exc)
        return {}


def _nav_fetch_meta_map(urls, proxy, budget=NAV_LINK_TOTAL_TIMEOUT):
    """并发抓一批站点的 meta,返回 {url: meta};预算内没跑完的按空 dict 处理。

    抓不到标题/图标只影响入库条目的名字,不该拖慢整单 AI 导入,所以沿用同一套总时长预算。"""
    metas = {}
    if not urls or budget <= 0:
        return metas
    pool = ThreadPoolExecutor(max_workers=6)
    try:
        futures = {pool.submit(_nav_meta_best_effort, u, proxy): u for u in urls}
        try:
            for fut in as_completed(futures, timeout=budget):
                u = futures[fut]
                try:
                    metas[u] = fut.result() or {}
                except Exception as exc:   # 单条抓挂了当作没抓到标题
                    logger.debug('并发抓 meta 异常 %s:%s', u, exc)
        except TimeoutError:
            logger.warning('抓 meta 超出总时长预算 %ss,%s 条按无标题入库',
                           budget, len(urls) - len(metas))
    finally:
        pool.shutdown(wait=False, cancel_futures=True)
    return metas


@require_POST
@owner_only
def api_nav_ai_import(request):
    """AI 候选一键导入:逐条 去重 → 测活 → 抓标题/图标 → 入库。
    测活失败/重复的条目不入库,分桶返回让用户一眼看到结果。"""
    data, err = _json_body(request)
    if err:
        return err
    category = str(data.get('category') or '').strip()[:50]
    if not category:
        return JsonResponse({'status': 'error', 'message': '请先选择大类'}, status=400)
    default_sub = str(data.get('subcat') or '').strip()[:50]
    proxy = str(data.get('proxy') or '').strip()[:200]
    if proxy and not proxy.startswith(('http://', 'https://', 'socks5://', 'socks5h://')):
        proxy = 'http://' + proxy
    raw_sites = data.get('sites')
    if not isinstance(raw_sites, list) or not raw_sites:
        return JsonResponse({'status': 'error', 'message': 'sites 须为非空数组'}, status=400)

    # 幂等复用：客户端重试可带 request_id/idempotency_key；短期缓存内直接回放上次结果，
    # 避免重试重复入库/重复测活。不传 key 时行为与原来完全一致。
    request_id = str(data.get('request_id') or data.get('idempotency_key')
                     or data.get('requestId') or '').strip()
    idem_key = ''
    if request_id:
        idem_key = ai_cache.make_key('import', '', {'request_id': request_id}, '')
        prior = ai_cache.idemp_get(idem_key)
        if prior is not None:
            return JsonResponse({'status': 'ok', **prior})

    # 1) 归一化 + 去重(库内同域 + 批内同域)
    db_urls = set(NavSite.objects.values_list('url', flat=True))
    db_hosts = [_nav_site_key(urlparse(u).hostname) for u in db_urls]
    db_hosts = [h for h in db_hosts if h]
    candidates, seen_hosts = [], set()
    duplicates = []
    # 超出单次上限的候选:明确报告,不静默丢弃
    overflow = [str(s.get('name') or '').strip()[:50] or str(s.get('url') or '').strip()[:50]
                for s in raw_sites[NAV_AI_IMPORT_MAX:] if isinstance(s, dict)]
    for s in raw_sites[:NAV_AI_IMPORT_MAX]:
        if not isinstance(s, dict):
            continue
        name = str(s.get('name') or '').strip()[:100]
        url = _normalize_nav_url(s.get('url'))
        if not name or not url:
            continue
        host = urlparse(url).hostname or ''
        host_key = _nav_site_key(host)
        dup_reason = ''
        if url in db_urls:
            dup_reason = '网址已存在'
        elif host_key and any(_nav_is_same_site(host_key, h) for h in db_hosts):
            dup_reason = '已有同域名站点'
        elif host_key in seen_hosts:
            dup_reason = '本批内重复'
        if dup_reason:
            duplicates.append({'name': name, 'url': url, 'reason': dup_reason})
            continue
        seen_hosts.add(host_key)
        candidates.append({'name': name, 'url': url,
                           'description': str(s.get('description') or '').strip()[:200],
                           'subcat': (str(s.get('subcat') or '').strip()[:50]) or default_sub})
    if not candidates:
        return JsonResponse({'status': 'error', 'message': '没有可导入的候选(全部重复或无效)'}, status=400)

    # 2) 并发测活(复用链接测活的底层函数),同一套总时长预算覆盖这一整单。
    # Serverless 函数 60s 硬上限:导入整单上限收到 40s,给 Vercel 与返回留余量。
    started = time.monotonic()
    import_budget = min(NAV_LINK_TOTAL_TIMEOUT, 40)
    check_map = _nav_check_links([c['url'] for c in candidates], proxy, import_budget)
    # 3) 通过测活的:并发抓 meta(尽力而为)→ 入库;预算是整单共用的,测活用掉多少就少多少
    imported, dead, alive = [], [], []
    for c in candidates:
        check = check_map.get(c['url'], {})
        if not check.get('ok'):
            # 预算耗尽没跑到(skipped)与"真打不开"分开报,免得用户以为这些候选都是死链
            reason = check.get('error') or '测活失败'
            if check.get('skipped'):
                reason = '未检测(总时长预算不足,可再点一次)'
            dead.append({'name': c['name'], 'url': c['url'], 'reason': reason})
            continue
        alive.append(c)
    meta_budget = import_budget - (time.monotonic() - started)
    meta_map = _nav_fetch_meta_map([c['url'] for c in alive], proxy, meta_budget)
    for c in alive:
        meta = meta_map.get(c['url'], {})
        try:
            # 逐条独立事务:测活窗口长达数秒,并发插入同 URL 或中途异常都不该半提交/整单 500
            with transaction.atomic():
                obj = NavSite.objects.create(
                    name=c['name'],
                    url=c['url'],
                    category=category,
                    subcat=c['subcat'],
                    description=c['description'] or str(meta.get('description') or '')[:200],
                    # _parse_site_meta 返回的键是 title(不是 site_title),键名错了会让 AI 导入的标题永远为空
                    site_title=str(meta.get('title') or '')[:200],
                    favicon=str(meta.get('favicon') or '')[:NAV_URL_MAX])
        except IntegrityError:
            duplicates.append({'name': c['name'], 'url': c['url'],
                               'reason': '导入期间已被创建(并发)'})
            continue
        imported.append({'id': obj.id, 'name': obj.name, 'url': obj.url,
                         'subcat': obj.subcat})
    import_payload = {'imported': imported, 'dead': dead,
                      'duplicates': duplicates, 'truncated': len(overflow),
                      'truncated_names': overflow[:10]}
    if request_id:
        ai_cache.idemp_put(idem_key, import_payload)
    return JsonResponse({'status': 'ok', **import_payload})


# ===== AI 分类：只给已有站点重判分类；前端只展示建议移动的条目，逐条采纳 =====
NAV_AI_CLASSIFY_BATCH = 40        # 一次喂模型多少条:再多容易漏条、序号串位
NAV_AI_CLASSIFY_LIMIT_MAX = 200   # 单次最多处理多少条
NAV_AI_CLASSIFY_UNSET = ('', '未分类', '自定义')   # 视作"还没分类"


def _nav_classify_catalog():
    """库里现成的大类 → 小分类。喂给模型是为了让它复用命名,而不是每批各造一套。"""
    subs = {}
    for cat, sub in NavSite.objects.filter(archived_at__isnull=True).values_list('category', 'subcat'):
        c = (cat or '').strip()
        if not c:
            continue
        subs.setdefault(c, set())
        s = (sub or '').strip()
        if s:
            subs[c].add(s)
    for name in NavCategory.objects.values_list('name', flat=True):
        n = (name or '').strip()
        if n:
            subs.setdefault(n, set())
    return {c: sorted(v) for c, v in subs.items()}


def _nav_classify_tag_vocab():
    """库里现有的标签词表(去重、按出现次数降序):让模型复用词,别每批各造一套。"""
    counts = {}
    for tags in NavSite.objects.filter(archived_at__isnull=True).values_list('tags', flat=True):
        for t in _clean_nav_tags(tags):
            counts[t] = counts.get(t, 0) + 1
    return [t for t, _ in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))]


def _nav_classify_items(data, limit=NAV_AI_CLASSIFY_BATCH):
    """校验并清洗前端传来的待分类站点。返回 (items, error_response)。

    注意 limit 必须按调用方给:
      - 走模型的批量接口,一次只能喂 40 条(再多模型会漏条、序号串位);
      - 提示词/解析接口是「整段文本交给外部 AI」,可以一次到 200 条 ——
        原来两者共用 40,导致手动模式选了 60 条却只把前 40 条写进提示词,
        而且没有任何提示(2026-11-12 复核发现)。
    """
    raw = data.get('items')
    if not isinstance(raw, list) or not raw:
        return None, JsonResponse({'status': 'error', 'message': 'items 须为非空数组'}, status=400)
    items = []
    for s in raw[:limit]:
        if not isinstance(s, dict):
            continue
        name = str(s.get('name') or '').strip()[:100]
        url = str(s.get('url') or '').strip()[:NAV_URL_MAX]
        if not name and not url:
            continue
        items.append({'id': s.get('id'), 'name': name, 'url': url,
                      'category': str(s.get('category') or '').strip()[:50],
                      'subcat': str(s.get('subcat') or '').strip()[:50],
                      'tags': _clean_nav_tags(s.get('tags')),
                      'description': str(s.get('description') or '').strip()[:200]})
    if not items:
        return None, JsonResponse({'status': 'error', 'message': '没有可分类的站点'}, status=400)
    return items, None


def _nav_classify_rows(parsed, items):
    """模型结果(按序号)→ 前端行(带 id、原分类),序号对回原条目。"""
    rows = []
    for r in parsed:
        it = items[r['i'] - 1]
        rows.append({'id': it.get('id'),
                     'name': it.get('name') or it.get('url') or '',
                     'url': it.get('url') or '',
                     'old_category': it.get('category') or '',
                     'old_subcat': it.get('subcat') or '',
                     'category': r['category'],
                     'subcat': r['subcat'],
                     'tags': r.get('tags') or [],
                     'old_tags': it.get('tags') or [],
                     'reason': r.get('reason') or ''})
    return rows


@require_POST
@owner_only
def api_nav_ai_classify_items(request):
    """取一批待分类站点(全部 / 未分类 / 指定大类),连同库里现有分类清单一并返回。"""
    data, err = _json_body(request)
    if err:
        return err
    scope = str(data.get('scope') or 'all').strip()
    category = str(data.get('category') or '').strip()[:50]
    try:
        limit = int(data.get('limit') or 60)
    except (TypeError, ValueError):
        limit = 60
    limit = max(1, min(limit, NAV_AI_CLASSIFY_LIMIT_MAX))
    qs = NavSite.objects.filter(archived_at__isnull=True).exclude(is_builtin=True)
    if scope == 'uncategorized':
        qs = qs.filter(category__in=list(NAV_AI_CLASSIFY_UNSET))
    elif scope == 'category' and category:
        qs = qs.filter(category=category)
    total = qs.count()
    rows = list(qs.order_by('category', 'subcat', 'name')
                .values('id', 'name', 'url', 'category', 'subcat', 'tags', 'description')[:limit])
    catalog = _nav_classify_catalog()
    return JsonResponse({'status': 'ok', 'items': rows, 'total': total, 'limit': limit,
                         'categories': list(catalog), 'subs': catalog,
                         'tags': _nav_classify_tag_vocab(),
                         'configured': NavAiConfig.is_configured()})


@require_POST
@owner_only
def api_nav_ai_suggest(request):
    """添加站点时的 AI 推荐(2026-11-25):分类/标签/图标文字,按需附带子网页与备用网址。

    分类优先复用库里的目录(交给模型的是 _nav_classify_catalog 的现成清单),
    图标会带上库里已占用的 icon_text,避免多个站挤在同一个字母。
    """
    if not NavAiConfig.is_configured():
        return JsonResponse({'status': 'error', 'code': 'ai_not_configured',
                             'message': '还没配置 AI 接口:先到 设置 → AI 工具 里填上接口地址与密钥'}, status=400)
    data, err = _json_body(request)
    if err:
        return err
    name = str(data.get('name') or '').strip()[:100]
    url = str(data.get('url') or '').strip()[:NAV_URL_MAX]
    desc = str(data.get('description') or data.get('desc') or '').strip()[:200]
    if not name and not url:
        return JsonResponse({'status': 'error', 'message': '先填名称或网址'}, status=400)
    want_subs = bool(data.get('want_subs'))
    want_alts = bool(data.get('want_alts'))
    catalog = _nav_classify_catalog()
    tags = _nav_classify_tag_vocab()[:60]
    icon_used = list(NavSite.objects.filter(archived_at__isnull=True).exclude(icon_text='')
                     .values_list('icon_text', flat=True)[:80])
    cool = _ai_cooldown_response('suggest')
    if cool:
        return cool
    fp = ai_cache.corpus_fingerprint() + '|' + ai_cache.config_fingerprint(
        _ai_config_snapshot())
    suggest_key = ai_cache.make_key('suggest', '', {
        'name': name, 'url': url, 'description': desc,
        'want_subs': want_subs, 'want_alts': want_alts}, fp)

    def _produce_suggest():
        return ai_pipeline.assist_site({'name': name, 'url': url, 'description': desc},
                                        list(catalog), catalog, tags, icon_used,
                                        want_subs=want_subs, want_alts=want_alts)

    try:
        cached, was_cached = ai_cache.result_get_or_set(suggest_key, _produce_suggest)
        suggestion = cached
    except AiNotConfigured as exc:
        return _nav_ai_error_response(exc)
    except Exception as exc:   # 网络/超时/模型乱答:给人话,不抛 500
        logger.warning('nav_ai_suggest failed: %s', exc)
        return JsonResponse({'status': 'error',
                             'message': 'AI 这次没给出可用的推荐(%s),过一会儿再试或手动填'
                                        % str(exc)[:120]}, status=502)
    return JsonResponse({'status': 'ok', 'suggestion': suggestion,
                         'categories': list(catalog), 'subs': catalog, 'tags': tags,
                         'cached': bool(was_cached)})


@require_POST
@owner_only
def api_nav_ai_search(request):
    """站内找站（2026-12-26 语义捞站；2026-12-31 升级为混合检索）。

    - 已建 Embedding 索引：本地对全库做关键词+拼音+向量余弦融合，取 Top-40 候选，
      再让模型只对候选做轻量 Rerank/解释（不再把 400 条硬截塞进 Prompt）。
      向量接口挂了也能退回字面候选，模型重排失败时直接返回本地混合 Top-8（degraded）。
    - 未建索引：保持原来的「全库最多 400 条交给模型挑」兼容路径，老库零配置可用。"""
    if not NavAiConfig.is_configured():
        return JsonResponse({'status': 'error', 'code': 'ai_not_configured',
                             'message': '还没配置 AI 接口:先到 设置 → AI 工具 里填上接口地址与密钥'}, status=400)
    data, err = _json_body(request)
    if err:
        return err
    query = str(data.get('query') or data.get('q') or '').strip()[:100]
    if not query:
        return JsonResponse({'status': 'error', 'message': '先输入搜索词'}, status=400)
    coverage = ai_search.embedding_coverage()
    if coverage['indexed'] > 0:
        cool = _ai_cooldown_response('search')
        if cool:
            return cool
        local = ai_search.hybrid_search_local(query, limit=40)
        if not local['results']:
            return JsonResponse({'status': 'ok', 'query': query, 'results': [],
                                 'mode': 'hybrid', 'usedEmbedding': bool(local['used_embedding'])})
        candidates = []
        for r in local['results']:
            site = dict(r['site'])
            site['reason_hint'] = r.get('reason') or ''
            candidates.append(site)
        by_id = {c['id']: c for c in candidates}
        model = ''
        fp = ai_cache.corpus_fingerprint() + '|' + ai_cache.config_fingerprint(
            _ai_config_snapshot())
        search_key = ai_cache.make_key('search', '', {'query': query, 'mode': 'hybrid',
                                                      'candidates': [c['id'] for c in candidates]}, fp)
        was_cached = False
        try:
            cached, was_cached = ai_cache.result_get_or_set(
                search_key, lambda: ai_pipeline.search_sites(query, candidates))
            picks = cached
            degraded = False
        except Exception as exc:   # 模型限流/超时/乱答:本地混合结果仍可用,如实标 degraded
            logger.warning('nav_ai_search rerank failed, fallback local: %s', exc)
            picks = [{'id': r['site']['id'], 'reason': r.get('reason') or ''}
                     for r in local['results'][:8]]
            degraded = True
        results = []
        for pick in picks or []:
            site = by_id.get(pick.get('id'))
            if not site:
                continue
            results.append({
                'id': site['id'], 'name': site['name'], 'url': site['url'],
                'category': site['category'], 'subcat': site['subcat'],
                'description': site['description'], 'tags': site['tags'] or [],
                'reason': pick.get('reason') or site.get('reason_hint') or '',
                'match': site.get('reason_hint') or '',
            })
        return JsonResponse({'status': 'ok', 'query': query, 'results': results,
                             'mode': 'hybrid', 'usedEmbedding': bool(local['used_embedding']),
                             'candidates': len(candidates), 'degraded': degraded,
                             'model': model, 'cached': bool(was_cached)})
    sites = list(NavSite.objects.filter(archived_at__isnull=True)
                 .order_by('-usage_score', '-click_count', 'id')
                 .values('id', 'name', 'url', 'category', 'subcat', 'description', 'tags')[:400])
    if not sites:
        return JsonResponse({'status': 'ok', 'query': query, 'results': [], 'mode': 'llm-catalog'})
    cool = _ai_cooldown_response('search')
    if cool:
        return cool
    fp = ai_cache.corpus_fingerprint() + '|' + ai_cache.config_fingerprint(
        _ai_config_snapshot())
    search_key = ai_cache.make_key('search', '', {'query': query, 'mode': 'catalog',
                                                  'sites': [s['id'] for s in sites]}, fp)
    was_cached = False
    try:
        cached, was_cached = ai_cache.result_get_or_set(
            search_key, lambda: ai_pipeline.search_sites(query, sites))
        picks = cached
    except AiNotConfigured as exc:
        return _nav_ai_error_response(exc)
    except Exception as exc:
        logger.warning('nav_ai_search failed: %s', exc)
        return JsonResponse({'status': 'error',
                             'message': 'AI 这次没能完成站内查找（%s），过一会儿再试'
                                        % str(exc)[:120]}, status=502)
    by_id = {s['id']: s for s in sites}
    results = []
    for pick in picks or []:
        site = by_id.get(pick.get('id'))
        if not site:
            continue
        results.append({
            'id': site['id'], 'name': site['name'], 'url': site['url'],
            'category': site['category'], 'subcat': site['subcat'],
            'description': site['description'], 'tags': site['tags'] or [],
            'reason': pick.get('reason') or '',
        })
    return JsonResponse({'status': 'ok', 'query': query, 'results': results,
                         'mode': 'llm-catalog', 'cached': bool(was_cached)})


@require_POST
@owner_only
def api_nav_ai_classify_batch(request):
    """接口模式:给一批站点分类。未配置 AI 时返回 code,前端据此切到手动模式。"""
    data, err = _json_body(request)
    if err:
        return err
    items, bad = _nav_classify_items(data)
    if bad:
        return bad
    catalog = _nav_classify_catalog()
    fp = ai_cache.corpus_fingerprint() + '|' + ai_cache.config_fingerprint(
        _ai_config_snapshot())
    batch_key = ai_cache.make_key('classify_batch', '',
                                  {'items': items, 'catalog': list(catalog),
                                   'vocab': _nav_classify_tag_vocab()}, fp)

    def _produce_batch():
        return ai_pipeline.classify_sites(items, list(catalog), catalog,
                                          _nav_classify_tag_vocab())

    try:
        parsed, was_cached = ai_cache.result_get_or_set(batch_key, _produce_batch)
    except AiNotConfigured as exc:
        return _nav_ai_error_response(exc)
    except ValueError as exc:
        return JsonResponse({'status': 'error', 'message': f'AI 回复无法解析:{exc}',
                             'code': 'parse_failed'}, status=502)
    return JsonResponse({'status': 'ok', 'rows': _nav_classify_rows(parsed, items),
                         'requested': len(items), 'got': len(parsed),
                         'cached': bool(was_cached)})


@require_POST
@owner_only
def api_nav_ai_classify_prompt(request):
    """无 AI 配置时:只生成提示词(不调接口、不要求已配置),供复制到任意外部 AI。"""
    data, err = _json_body(request)
    if err:
        return err
    # 提示词模式是一次性整段交给外部 AI,不受「喂模型 40 条」的限制
    items, bad = _nav_classify_items(data, NAV_AI_CLASSIFY_LIMIT_MAX)
    if bad:
        return bad
    catalog = _nav_classify_catalog()
    system_prompt, user_prompt = ai_pipeline.build_classify_prompts(
        items, list(catalog), catalog, _nav_classify_tag_vocab())
    # 网页版 AI 只有一个输入框:系统约束 + 站点清单合成一段
    return JsonResponse({'status': 'ok', 'count': len(items),
                         'prompt': f'{system_prompt}\n\n---\n\n{user_prompt}'})


@require_POST
@owner_only
def api_nav_ai_classify_parse(request):
    """把外部 AI 的回复解析成同样的建议行(容错围栏和前后废话)。"""
    data, err = _json_body(request)
    if err:
        return err
    # 解析要跟提示词用同一份清单,序号才对得上 —— 上限也必须是同一个
    items, bad = _nav_classify_items(data, NAV_AI_CLASSIFY_LIMIT_MAX)
    if bad:
        return bad
    text = data.get('text')
    if not isinstance(text, str) or not text.strip():
        return JsonResponse({'status': 'error', 'message': '请先粘贴 AI 的回复'}, status=400)
    try:
        # 手动粘贴模式同样套封闭标签词表(库内已有 + 种子白名单,与接口模式同源),
        # 否则外部 AI 自造的标签会直接污染全站词表
        vocab = ai_pipeline._classify_tag_vocab(_nav_classify_tag_vocab())
        parsed = ai_pipeline.parse_classify_result(text, len(items), vocab)
    except ValueError as exc:
        return JsonResponse({'status': 'error',
                             'message': f'没能解析出分类结果:{exc}'}, status=400)
    return JsonResponse({'status': 'ok', 'rows': _nav_classify_rows(parsed, items)})


@require_POST
@owner_only
def api_nav_ai_classify_apply(request):
    """应用被采纳的分类变更:逐条校验,分类与小分类都没变的跳过(不写库)。"""
    data, err = _json_body(request)
    if err:
        return err
    raw = data.get('rows')
    if not isinstance(raw, list) or not raw:
        return JsonResponse({'status': 'error', 'message': 'rows 须为非空数组'}, status=400)
    plan = {}
    for r in raw[:NAV_AI_CLASSIFY_LIMIT_MAX]:
        if not isinstance(r, dict):
            continue
        try:
            sid = int(r.get('id'))
        except (TypeError, ValueError):
            continue
        cat = str(r.get('category') or '').strip()[:50]
        if not cat:
            continue                        # 空大类等于把站点丢进「未分类」,不接受
        plan[sid] = {'category': cat,
                     'subcat': str(r.get('subcat') or '').strip()[:50],
                     # 前端没给 tags 字段 = 这次不动标签;给了(哪怕是空数组)= 按给的覆盖
                     'tags': _clean_nav_tags(r.get('tags')) if 'tags' in r else None}
    if not plan:
        return JsonResponse({'status': 'error', 'message': '没有可应用的变更'}, status=400)
    updated = 0
    skipped_builtin = 0
    with transaction.atomic():
        for site in NavSite.objects.filter(id__in=list(plan)):
            if site.is_builtin:
                # 内置站点固定归「内置网站」，AI 分类不能把它们拆到别的大类
                skipped_builtin += 1
                continue
            target = plan[site.id]
            fields = []
            if site.category != target['category']:
                site.category = target['category']
                fields.append('category')
            if site.subcat != target['subcat']:
                site.subcat = target['subcat']
                fields.append('subcat')
            if target['tags'] is not None and list(site.tags or []) != target['tags']:
                site.tags = target['tags']
                fields.append('tags')
            if not fields:
                continue
            site.save(update_fields=fields)
            updated += 1
    return JsonResponse({'status': 'ok', 'updated': updated, 'requested': len(plan),
                         'skipped_builtin': skipped_builtin})



@require_POST
@owner_only
def api_nav_ai_skin(request):
    """一句话生成东方意境皮肤（2026-12-31）：AI 配色 + 后端强制 WCAG AA 校正。"""
    data, err = _json_body(request)
    if err:
        return err
    prompt = ' '.join(str(data.get('prompt') or '').split())[:120]
    if not prompt:
        return JsonResponse({'status': 'error', 'message': '先写一句皮肤描述，例如：烟雨青瓷、朱砂宣纸、松烟墨'}, status=400)
    if not NavAiConfig.is_configured():
        return JsonResponse({'status': 'error', 'code': 'ai_not_configured',
                             'message': '还没配置 AI 接口:先到 设置 → AI 工具 里填上接口地址与密钥'}, status=400)
    cool = _ai_cooldown_response('skin')
    if cool:
        return cool
    fp = ai_cache.corpus_fingerprint() + '|' + ai_cache.config_fingerprint(
        _ai_config_snapshot())
    skin_key = ai_cache.make_key('skin', '', {'prompt': prompt}, fp)

    def _produce_skin():
        return ai_skin.generate_skin(prompt)

    try:
        result, was_cached = ai_cache.result_get_or_set(skin_key, _produce_skin)
    except AiNotConfigured as exc:
        return _nav_ai_error_response(exc)
    except (AiRateLimited, AiUpstreamError) as exc:
        return _nav_ai_error_response(exc)
    except ValueError as exc:
        return JsonResponse({'status': 'error',
                             'message': 'AI 返回的皮肤格式不对（%s），换个描述再试一次' % str(exc)[:100]},
                            status=502)
    except Exception as exc:
        logger.warning('nav_ai_skin failed: %s', exc)
        return JsonResponse({'status': 'error',
                             'message': 'AI 生成皮肤失败（%s），过一会儿再试' % str(exc)[:120]}, status=502)
    return JsonResponse({'status': 'ok', 'cached': bool(was_cached), **result})


@require_POST
@owner_only
def api_nav_ai_rag(request):
    """私有书签库问答（2026-12-31）：默认不把私用备注发给 AI，每次提问需显式勾选授权。"""
    data, err = _json_body(request)
    if err:
        return err
    query = ' '.join(str(data.get('query') or data.get('q') or '').split())[:200]
    if not query:
        return JsonResponse({'status': 'error', 'message': '先输入想问的问题'}, status=400)
    # 只认 JSON 布尔 true；字符串 "true"/"1" 一律视为未授权，避免隐私开关被误触发
    include_notes = data.get('include_notes') is True
    if not NavAiConfig.is_configured():
        return JsonResponse({'status': 'error', 'code': 'ai_not_configured',
                             'message': '还没配置 AI 接口:先到 设置 → AI 工具 里填上接口地址与密钥'}, status=400)
    cool = _ai_cooldown_response('rag')
    if cool:
        return cool
    fp = ai_cache.corpus_fingerprint() + '|' + ai_cache.config_fingerprint(
        _ai_config_snapshot())
    rag_key = ai_cache.make_key('rag', '', {'query': query, 'include_notes': include_notes}, fp)

    def _produce_rag():
        return ai_rag.answer_question(query, include_notes=include_notes)

    try:
        cached, was_cached = ai_cache.result_get_or_set(rag_key, _produce_rag)
        result = cached
    except AiNotConfigured as exc:
        return _nav_ai_error_response(exc)
    except (AiRateLimited, AiUpstreamError) as exc:
        return _nav_ai_error_response(exc)
    except Exception as exc:
        logger.warning('nav_ai_rag failed: %s', exc)
        return JsonResponse({'status': 'error',
                             'message': '书签问答失败（%s），过一会儿再试' % str(exc)[:120]}, status=502)
    return JsonResponse({'status': 'ok', 'query': query, 'cached': bool(was_cached), **result})


@require_POST
@owner_only
def api_nav_ai_replace(request):
    """死链替身搜索（2026-12-31）：只发站名/原网址/分类/简介，永不读取或发送私用备注。"""
    data, err = _json_body(request)
    if err:
        return err
    site = None
    try:
        site_id = int(data.get('site_id') or 0)
    except (TypeError, ValueError):
        site_id = 0
    if site_id:
        site = NavSite.objects.filter(pk=site_id).values(
            'id', 'name', 'url', 'category', 'subcat', 'description').first()
        if not site:
            return JsonResponse({'status': 'error', 'message': '站点不存在'}, status=404)
    info = ai_replace._safe_payload(site=site, data=data)
    original = ai_replace._clean_url(_normalize_nav_url(info.get('url') or ''))
    if not original:
        return JsonResponse({'status': 'error', 'message': '缺少有效的原网址'}, status=400)
    info['url'] = original
    if not NavAiConfig.is_configured():
        return JsonResponse({'status': 'error', 'code': 'ai_not_configured',
                             'message': '还没配置 AI 接口:先到 设置 → AI 工具 里填上接口地址与密钥'}, status=400)
    cool = _ai_cooldown_response('replace')
    if cool:
        return cool
    fp = ai_cache.corpus_fingerprint() + '|' + ai_cache.config_fingerprint(
        _ai_config_snapshot())
    replace_key = ai_cache.make_key('replace', '', {'site_id': site_id, 'info': info}, fp)

    def _produce_replace():
        return ai_replace.suggest_replacements(info, original_url=original)

    try:
        result, was_cached = ai_cache.result_get_or_set(replace_key, _produce_replace)
    except AiNotConfigured as exc:
        return _nav_ai_error_response(exc)
    except (AiRateLimited, AiUpstreamError) as exc:
        return _nav_ai_error_response(exc)
    except Exception as exc:
        logger.warning('nav_ai_replace failed: %s', exc)
        return JsonResponse({'status': 'error',
                             'message': '替身搜索失败（%s），过一会儿再试' % str(exc)[:120]}, status=502)
    return JsonResponse({'status': 'ok', 'original_url': original,
                         'cached': bool(was_cached), **result})
