# nav/ai.py
"""导航「AI 找网站」管线:OpenAI 兼容接口(配置存 NavAiConfig 单例)。

与 content_engine/ai.py 刻意互相独立(移植规则:nav 不得依赖其他 app 的代码)。
只产出"候选草稿",入库由 views 的导入接口完成——那里会做测活、抓标题图标、去重。
"""
import json
import re
import time

import requests
from django.utils import timezone

from . import ai_spec
from .ai_key import decrypt_persisted_key
from .models import NavAiConfig


class AiNotConfigured(Exception):
    """AI 未配置,消息直接面向用户展示。"""


class AiUpstreamError(AiNotConfigured):
    """已配置但上游调用失败（网络/超时/5xx/返回格式异常）。"""

    def __init__(self, message, http_status=None):
        super().__init__(message)
        self.http_status = http_status


class AiRateLimited(AiUpstreamError):
    """上游限流/配额冷却；retry_after 单位秒，未知时为 None。"""

    def __init__(self, message, retry_after=None, http_status=429):
        super().__init__(message, http_status=http_status)
        self.retry_after = retry_after


def get_config():
    cfg = NavAiConfig.get_solo()
    # API Key 可空(2026-11-19):本地 Ollama / 本机网关通常不验 Key。
    # 云端接口没填 Key 会在第一次请求时拿到 401,错误里已写明检查 API Key。
    if not (cfg.base_url and cfg.model):
        raise AiNotConfigured('AI 尚未配置:点顶栏「🤖 AI 接口」按钮填入接口地址 / 模型名'
                              '(API Key 按接口要求填,本地接口可留空);'
                              '不接接口也能用「无 API 手动模式」。')
    return {'base_url': cfg.base_url.rstrip('/'),
            'api_key': decrypt_persisted_key(cfg.api_key),
            'model': cfg.model,
            'model_classify': cfg.model_classify or '', 'model_pet': cfg.model_pet or '',
            'model_fast': cfg.model_fast or '', 'model_embed': cfg.model_embed or '',
            'embed_base_url': (cfg.embed_base_url or '').strip().rstrip('/'),
            'embed_api_key': decrypt_persisted_key(cfg.embed_api_key)}


# 任务级默认参数(2026-11-19):把原来散在各调用点的硬编码收成一张表。
# 结构化任务要稳(低温),陪伴类任务要活(高温),互不干扰。
# 超时必须给 Vercel 函数 60s 硬上限留余量:单次调用 + 可能的修复轮合计要落在 60s 内,
# 否则慢模型会在平台层被强杀成裸 504,用户连友好提示都看不到。
# 任务默认参数来自共享契约 nav/static/nav-ai-spec.json（ai_spec.py 读取）；
# 文件缺失时用内置兜底，保证服务不因静态契约缺失而不可用。
_TASK_FALLBACK = {
    'site':     {'temperature': 0.5, 'timeout': 40, 'max_tokens': 4000, 'route': 'main',
                 'structured': True},
    'classify': {'temperature': 0.2, 'timeout': 35, 'max_tokens': 8000, 'route': 'classify',
                 'structured': True},
    'suggest':  {'temperature': 0.2, 'timeout': 25, 'max_tokens': 1200, 'route': 'fast',
                 'structured': True},
    'search':   {'temperature': 0.0, 'timeout': 20, 'max_tokens': 1200, 'route': 'fast',
                 'structured': True},
    'pet':      {'temperature': 1.0, 'timeout': 25, 'max_tokens': 800, 'route': 'pet',
                 'structured': False},
    'whisper':  {'temperature': 1.0, 'timeout': 20, 'max_tokens': 120, 'route': 'fast',
                 'structured': False},
    'repair':   {'temperature': 0.0, 'timeout': 15, 'max_tokens': 4000, 'route': 'inherit',
                 'structured': False},
    'chat':     {'temperature': 0.6, 'timeout': 30, 'max_tokens': 1500, 'route': 'main',
                 'structured': False},
}
TASK_DEFAULTS = dict(_TASK_FALLBACK)
TASK_DEFAULTS.update(ai_spec.tasks() or {})
NAV_AI_LOG_KEEP = 50        # 保留最近多少条调用记录


def _task_opts(task, temperature=None, timeout=None):
    base = TASK_DEFAULTS.get(task or 'chat', TASK_DEFAULTS['chat'])
    return (base['temperature'] if temperature is None else temperature,
            base['timeout'] if timeout is None else timeout)


def _task_max_tokens(task):
    """按任务给输出上限;修复轮沿用原任务的上限（classify_fix -> classify）。"""
    name = str(task or 'chat')
    if name.endswith('_fix'):
        name = name[:-4]
    return TASK_DEFAULTS.get(name, TASK_DEFAULTS['chat']).get('max_tokens')


# 统一模型路由矩阵（2026-12-31）：任务 → 槽位；槽位 → NavAiConfig 字段。
# 主模型 model / 分类 model_classify / 桌宠 model_pet / 快模型 model_fast / 可选向量 model_embed。
TASK_ROUTES = {
    'site': 'main', 'chat': 'main',
    'classify': 'classify',
    'pet': 'pet',
    'suggest': 'fast', 'search': 'fast', 'whisper': 'fast',
}
ROUTE_FIELDS = {
    'main': 'model',
    'classify': 'model_classify',
    'pet': 'model_pet',
    'fast': 'model_fast',
    'embed': 'model_embed',
}


def model_routes(cfg=None):
    """当前生效的路由矩阵（每槽位已按「专属模型 → 回落主模型」解析）。"""
    cfg = cfg or get_config()
    base = str(cfg.get('model') or '').strip()
    out = {}
    for slot, field in ROUTE_FIELDS.items():
        val = str(cfg.get(field) or '').strip()
        out[slot] = val or (base if slot != 'embed' else '')
    return out


def task_route(task):
    """把任务名归一到槽位；修复轮 *_fix 沿用原任务的槽位（不会偷偷回落主模型）。"""
    name = str(task or 'chat')
    if name.endswith('_fix'):
        name = name[:-4]
    return TASK_ROUTES.get(name, 'main')


def resolve_model(task=None, override=None, cfg=None):
    """按任务选模型:显式 override > 槽位专属模型 > 主模型。纯函数,便于测试。"""
    if override and str(override).strip():
        return str(override).strip()
    cfg = cfg or get_config()
    slot = task_route(task)
    key = ROUTE_FIELDS.get(slot) or 'model'
    if key != 'model':
        val = str(cfg.get(key) or '').strip()
        if val:
            return val
    return str(cfg.get('model') or '').strip()


def log_call(task, model, ok, elapsed_ms=None, http_status=None, message=''):
    """记一条调用摘要(环形保留)。任何异常都吞掉:日志是辅助,不能反过来搞挂请求。"""
    try:
        from .models import NavAiCallLog
        NavAiCallLog.objects.create(
            task=str(task or 'chat')[:24], model=str(model or '')[:100], ok=bool(ok),
            elapsed_ms=(int(elapsed_ms) if isinstance(elapsed_ms, (int, float)) and elapsed_ms >= 0 else None),
            http_status=http_status, message=str(message or '')[:200])
        # 每次写完后把所有超出保留数的旧记录清掉(原来每轮只删 20 条,保留数调小或批量写入后会长期超标)
        stale = list(NavAiCallLog.objects.order_by('-id').values_list('id', flat=True)[NAV_AI_LOG_KEEP:])
        if stale:
            NavAiCallLog.objects.filter(id__in=stale).delete()
    except Exception:   # 含 SimpleTestCase 禁用数据库的情况:静默跳过
        pass


def _normalize_tool_calls(raw):
    """把 OpenAI 兼容接口的 tool_calls 清洗成稳定结构；坏项直接丢掉。"""
    out = []
    for i, tc in enumerate(raw if isinstance(raw, list) else []):
        if not isinstance(tc, dict):
            continue
        fn = tc.get('function') if isinstance(tc.get('function'), dict) else {}
        name = str(fn.get('name') or '').strip()[:64]
        if not name:
            continue
        args = fn.get('arguments')
        if not isinstance(args, str):
            try:
                args = json.dumps(args or {}, ensure_ascii=False)
            except (TypeError, ValueError):
                args = '{}'
        out.append({'id': str(tc.get('id') or ('call_%d' % (i + 1)))[:80],
                    'type': 'function',
                    'function': {'name': name, 'arguments': args[:4000]}})
    return out


def _message_meta(body):
    """从 OpenAI 兼容返回里取正文、推理过程与 tool_calls；推理字段名可能是 reasoning_content/reasoning。"""
    choice = body['choices'][0]
    msg_obj = choice.get('message') if isinstance(choice, dict) else {}
    msg_obj = msg_obj if isinstance(msg_obj, dict) else {}
    content = str(msg_obj.get('content') or '').strip()
    reasoning = str(msg_obj.get('reasoning_content') or msg_obj.get('reasoning') or '').strip()
    tool_calls = _normalize_tool_calls(msg_obj.get('tool_calls'))
    return {'content': content, 'reasoning': reasoning, 'tool_calls': tool_calls}


_RETRY_STATUS = (429, 500, 502, 503, 504)
AI_RETRY_AFTER_MAX = 2.0       # Retry-After 超过这个秒数视为长冷却，直接失败不重试
_HARD_QUOTA_MARKERS = (
    'free usage limit', 'usage limit reached', 'quota exhausted', 'insufficient_quota',
    'exceeded your current quota', 'free model quota', '免费额度', '额度已用', '配额用尽',
)
_UNSUPPORTED_MARKERS = (
    'unsupported', 'not supported', 'unrecognized', 'unknown', 'not allowed', 'does not support',
)


def response_error_text(resp):
    """优先取结构化 error.message（干净可读），没有结构化正文再退回原始 text。"""
    parts = []
    try:
        data = resp.json()
        if isinstance(data, dict):
            err = data.get('error')
            if isinstance(err, dict):
                for k in ('message', 'code', 'param', 'type'):
                    val = err.get(k)
                    if val:
                        parts.append(str(val))
            elif err:
                parts.append(str(err))
            if data.get('message'):
                parts.append(str(data.get('message')))
    except Exception:
        pass
    if parts:
        return ' '.join(parts)
    try:
        text = getattr(resp, 'text', None)
        if isinstance(text, str) and text:
            return text
    except Exception:
        pass
    return ''


def retry_after_seconds(resp):
    """解析 Retry-After（秒数或 HTTP 日期）；不存在/不可解析返回 None。"""
    headers = getattr(resp, 'headers', None)
    raw = None
    if headers is not None and hasattr(headers, 'get'):
        try:
            raw = headers.get('Retry-After') or headers.get('retry-after')
        except Exception:
            raw = None
    if isinstance(raw, (int, float)):
        return max(0.0, float(raw))
    if isinstance(raw, str):
        raw = raw.strip()
        if not raw:
            return None
        try:
            return max(0.0, float(raw))
        except ValueError:
            pass
        try:
            from datetime import datetime, timezone
            from email.utils import parsedate_to_datetime
            dt = parsedate_to_datetime(raw)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return max(0.0, (dt - datetime.now(timezone.utc)).total_seconds())
        except Exception:
            return None
    return None


def response_has_hard_quota(resp):
    """错误正文明确说了免费额度/配额耗尽：再打只会继续踩冷却。"""
    low = response_error_text(resp).lower()
    return any(marker in low for marker in _HARD_QUOTA_MARKERS)


def retry_delay_for_response(resp, default=0.4):
    """瞬时失败返回等待秒数；返回 None 表示不应重试（长冷却/硬配额/非重试状态码）。

    429 只有「没有 Retry-After 的队列忙」或「Retry-After 很短」才允许重试一次；
    Magpie 免费池那种 Retry-After: 4310 的滚动冷却必须立刻停手，否则每打一次都在续期。"""
    status = getattr(resp, 'status_code', None)
    if status == 429:
        if response_has_hard_quota(resp):
            return None
        ra = retry_after_seconds(resp)
        if ra is not None:
            if ra > AI_RETRY_AFTER_MAX:
                return None
            return max(0.0, ra)
        return default
    if status in (500, 502, 503, 504):
        return default
    return None


def adapt_payload_after_400(payload, resp):
    """400 明确说某参数不支持时，就地降级请求体；改过返回 True。

    兼容两类常见差异：推理/新模型拒绝 temperature；新接口把 max_tokens 改名为
    max_completion_tokens（若后者也不支持则直接去掉，避免无限重试）。"""
    if getattr(resp, 'status_code', None) != 400:
        return False
    low = response_error_text(resp).lower()
    if not any(marker in low for marker in _UNSUPPORTED_MARKERS):
        return False
    # 结构化输出 / 工具调用参数是「优先声明、400 自动降级」的可选能力：
    # 供应商不支持时把它们从请求体拿掉再试，不拖垮整次调用。
    for field in ('response_format', 'tools', 'tool_choice'):
        if field not in payload:
            continue
        alias = {'response_format': ('response_format', 'json_object', 'json_schema', 'json'),
                 'tools': ('tools', 'tool', 'function calling', 'functions'),
                 'tool_choice': ('tool_choice', 'tool', 'function calling')}.get(field, (field,))
        if any(a in low for a in alias):
            payload.pop(field, None)
            if field in ('tools', 'tool_choice'):
                payload.pop('tools', None)
                payload.pop('tool_choice', None)
            return True
    for field in ('temperature', 'max_tokens', 'max_completion_tokens'):
        if field not in payload or field not in low:
            continue
        if field == 'max_tokens':
            value = payload.pop('max_tokens')
            payload['max_completion_tokens'] = value
        else:
            payload.pop(field, None)
        return True
    return False


def _request_with_retries(cfg, payload, timeout, task, used_model, started, stream=False):
    """发一次 chat/completions，带 400 参数降级与 429/5xx 单次重试。

    stream=False 时请求体不带 stream 字段（兼容既有网关与测试断言）；
    stream=True 时多传 stream=True，后续由调用方逐行读取 SSE。
    """
    headers = {'Content-Type': 'application/json'}
    if cfg.get('api_key'):   # 本地 Ollama / 本机网关不验 Key,空 Key 别发 'Bearer '(有的网关会拒)
        headers['Authorization'] = f"Bearer {cfg['api_key']}"
    resp = None
    transient_retries = 0
    param_fallbacks = 0
    for _ in range(5):
        try:
            kwargs = {'headers': headers, 'json': dict(payload), 'timeout': timeout}
            if stream:
                kwargs['stream'] = True
            resp = requests.post(f"{cfg['base_url']}/chat/completions", **kwargs)
        except requests.RequestException as exc:
            elapsed = int((time.monotonic() - started) * 1000)
            log_call(task, used_model, False, elapsed, None, f'连接失败:{exc}')
            raise AiUpstreamError(f'AI 接口连接失败（模型 {used_model} · {cfg["base_url"]}）:{exc}') from exc
        if resp.status_code == 200:
            return resp
        if param_fallbacks < 3 and adapt_payload_after_400(payload, resp):
            param_fallbacks += 1
            continue
        if resp.status_code in _RETRY_STATUS and transient_retries == 0:
            delay = retry_delay_for_response(resp, 0.4)
            if delay is not None:
                transient_retries += 1
                if delay:
                    time.sleep(delay)
                continue
        break
    elapsed = int((time.monotonic() - started) * 1000)
    detail = response_error_text(resp) or str(getattr(resp, 'text', '') or '')[:200]
    # 把「实际用的是哪个模型」写进错误里:换模型只填了输入框没保存时,
    # 用户只会看到 429,根本想不到后端还在用旧模型(2026-11-18 反馈)。
    log_call(task, used_model, False, elapsed, resp.status_code, detail[:200])
    message = f'AI 接口返回 {resp.status_code}（当前模型 {used_model}）:{detail[:200]}'
    if resp.status_code == 429:
        raise AiRateLimited(message, retry_after=retry_after_seconds(resp))
    raise AiUpstreamError(message, http_status=resp.status_code)


def _build_payload(messages, used_model, temperature, task, response_format=None,
                   tools=None, tool_choice=None):
    payload = {'model': used_model, 'messages': messages, 'temperature': temperature}
    max_tokens = _task_max_tokens(task)
    if max_tokens:
        payload['max_tokens'] = max_tokens
    if response_format:
        payload['response_format'] = response_format
    if tools:
        payload['tools'] = tools
        if tool_choice:
            payload['tool_choice'] = tool_choice
    return payload


def chat_with_meta(messages, temperature=None, timeout=None, task='chat', model=None,
                   response_format=None, tools=None, tool_choice=None):
    """调一次 chat,返回正文/推理/工具调用/模型名/耗时。

    task 决定默认 temperature / 超时 / 输出上限，并按统一路由矩阵选模型。
    response_format / tools 是「优先声明」能力：400 说不支持时自动降级重试。
    """
    cfg = get_config()
    temperature, timeout = _task_opts(task, temperature, timeout)
    used_model = resolve_model(task=task, override=model, cfg=cfg)
    started = time.monotonic()
    payload = _build_payload(messages, used_model, temperature, task,
                             response_format=response_format, tools=tools, tool_choice=tool_choice)
    resp = _request_with_retries(cfg, payload, timeout, task, used_model, started)
    try:
        meta = _message_meta(resp.json())
    except (KeyError, ValueError) as exc:
        elapsed = int((time.monotonic() - started) * 1000)
        log_call(task, used_model, False, elapsed, resp.status_code, f'返回格式异常:{exc}')
        raise AiUpstreamError(f'AI 接口返回格式异常:{str(exc)}', http_status=resp.status_code) from exc
    if not meta['content'] and not meta['tool_calls']:
        # 只有推理过程没有最终正文:记录 thinking 仍原样回传(meta 里保留 reasoning),
        # 但调用方拿到空正文会生成空推荐/空碎碎念/空记忆,这里必须按上游失败处理。
        elapsed = int((time.monotonic() - started) * 1000)
        log_call(task, used_model, False, elapsed, resp.status_code, '返回内容为空(只有推理过程)')
        raise AiUpstreamError('AI 接口返回内容为空', http_status=resp.status_code)
    meta['model'] = used_model
    meta['elapsed_ms'] = int((time.monotonic() - started) * 1000)
    log_call(task, used_model, True, meta['elapsed_ms'], 200, 'ok')   # 成功不存正文:日志只留摘要
    return meta


def chat(messages, temperature=None, timeout=None, task='chat', model=None, meta_out=None,
         response_format=None, tools=None, tool_choice=None):
    """纯文本返回;meta_out 传入 dict 时把本次模型/耗时/推理回写到里面(给需要展示元信息的调用方)。"""
    meta = chat_with_meta(messages, temperature=temperature, timeout=timeout,
                          task=task, model=model, response_format=response_format,
                          tools=tools, tool_choice=tool_choice)
    if meta_out is not None:
        meta_out.clear()
        meta_out.update(meta)
    return meta['content']


def chat_json(messages, parse, task='chat', temperature=None, timeout=None, model=None,
              meta_out=None, response_format=None):
    """结构化任务:优先声明 response_format，解析失败时回传原回复只修一次格式。

    - response_format 默认由共享契约决定：structured 任务传 {"type":"json_object"}；
      供应商 400 不支持时 _request_with_retries 会自动去掉并重试，不额外耗一次修复轮。
    - 解析仍失败才走格式修复（修复轮不再带 response_format，尽量让它贴 JSON 数组）。
    meta_out:传 dict 时回写本次模型/总耗时/是否触发过修复,供前端标注。
    """
    temperature, timeout = _task_opts(task, temperature, timeout)
    rf = response_format
    if rf is None:
        task_cfg = TASK_DEFAULTS.get(task) or {}
        if task_cfg.get('structured'):
            rf = {'type': ai_spec.response_format_type()}
    raw = chat(messages, temperature=temperature, timeout=timeout, task=task, model=model,
               meta_out=meta_out, response_format=rf)
    try:
        return parse(raw)
    except (ValueError, AiNotConfigured) as exc:
        first_error = exc
    repair_ask = ('上一次回复无法解析：' + str(first_error)[:150] + '。\n'
                  '请只输出一个 JSON 数组，不要任何解释文字，不要 ```json 代码围栏，'
                  '字段与类型必须与上面要求完全一致。')
    repair_messages = list(messages) + [
        {'role': 'assistant', 'content': str(raw)[:12000]},
        {'role': 'user', 'content': repair_ask},
    ]
    repair_temp, repair_timeout = _task_opts('repair')
    repair_meta = {}
    raw2 = chat(repair_messages, temperature=repair_temp, timeout=repair_timeout,
                task=(str(task) + '_fix')[:24], model=model, meta_out=repair_meta)
    if meta_out is not None:   # 修复那一次也花时间,总耗时要算进去;模型名与首次保持一致
        first_ms = meta_out.get('elapsed_ms') or 0
        meta_out['elapsed_ms'] = int(first_ms + (repair_meta.get('elapsed_ms') or 0))
        meta_out['repaired'] = True
    try:
        return parse(raw2)
    except (ValueError, AiNotConfigured):
        raise first_error


def stream_chat(messages, temperature=None, timeout=None, task='pet', model=None,
                tools=None, tool_choice=None, response_format=None):
    """SSE 流式调用（OpenAI 兼容 stream:true），逐段 yield 事件字典：

    - {'type': 'delta', 'text': '...'}       正文增量
    - {'type': 'reasoning', 'text': '...'}   推理增量（reasoning_content/reasoning）
    - {'type': 'done', 'content', 'reasoning', 'tool_calls', 'model', 'elapsed_ms'}

    某些网关忽略 stream:true 仍返回整包 JSON：检测 Content-Type / 首行不是 SSE 时
    自动按普通 chat 响应处理，一次性吐出正文和 done，调用方无需两套逻辑。
    重试与 400 降级复用 _request_with_retries（tools/response_format 不支持会自动去掉）。
    """
    cfg = get_config()
    temperature, timeout = _task_opts(task, temperature, timeout)
    used_model = resolve_model(task=task, override=model, cfg=cfg)
    started = time.monotonic()
    payload = _build_payload(messages, used_model, temperature, task,
                             response_format=response_format, tools=tools, tool_choice=tool_choice)
    payload['stream'] = True
    resp = _request_with_retries(cfg, payload, timeout, task, used_model, started, stream=True)
    try:
        ctype = ''
        try:
            ctype = str(resp.headers.get('Content-Type') or resp.headers.get('content-type') or '')
        except Exception:
            ctype = ''
        is_sse = 'text/event-stream' in ctype.lower()
        if not is_sse:
            # 网关忽略 stream：按普通 JSON 响应兜底（与 chat_with_meta 同口径）
            try:
                meta = _message_meta(resp.json())
            except (KeyError, ValueError) as exc:
                elapsed = int((time.monotonic() - started) * 1000)
                log_call(task, used_model, False, elapsed, 200, f'返回格式异常:{exc}')
                raise AiUpstreamError(f'AI 接口返回格式异常:{exc}', http_status=200) from exc
            if meta.get('reasoning'):
                yield {'type': 'reasoning', 'text': meta['reasoning']}
            if meta.get('content'):
                yield {'type': 'delta', 'text': meta['content']}
            if not meta.get('content') and not meta.get('tool_calls'):
                elapsed = int((time.monotonic() - started) * 1000)
                log_call(task, used_model, False, elapsed, 200, '返回内容为空')
                raise AiUpstreamError('AI 接口返回内容为空', http_status=200)
            elapsed = int((time.monotonic() - started) * 1000)
            log_call(task, used_model, True, elapsed, 200, 'ok')
            yield {'type': 'done', 'content': meta.get('content') or '',
                   'reasoning': meta.get('reasoning') or '',
                   'tool_calls': meta.get('tool_calls') or [],
                   'model': used_model, 'elapsed_ms': elapsed}
            return

        content_parts, reasoning_parts = [], []
        calls = {}          # index -> {'id','type','function':{'name','arguments'}}
        saw_event = False
        for raw_line in resp.iter_lines(decode_unicode=True):
            if not raw_line:
                continue
            line = raw_line.strip() if isinstance(raw_line, str) else str(raw_line or '').strip()
            if not line or line.startswith(':') or not line.startswith('data:'):
                continue
            data = line[5:].strip()
            if data == '[DONE]':
                break
            try:
                chunk = json.loads(data)
            except (TypeError, ValueError):
                continue
            if not isinstance(chunk, dict):
                continue
            choices = chunk.get('choices')
            if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
                continue
            saw_event = True
            delta = choices[0].get('delta')
            if not isinstance(delta, dict):
                delta = choices[0].get('message') if isinstance(choices[0].get('message'), dict) else {}
            if delta.get('content'):
                piece = str(delta.get('content'))
                content_parts.append(piece)
                yield {'type': 'delta', 'text': piece}
            rp = delta.get('reasoning_content') or delta.get('reasoning')
            if rp:
                rp = str(rp)
                reasoning_parts.append(rp)
                yield {'type': 'reasoning', 'text': rp}
            for tc in (delta.get('tool_calls') if isinstance(delta.get('tool_calls'), list) else []):
                if not isinstance(tc, dict):
                    continue
                idx = tc.get('index')
                if not isinstance(idx, int):
                    idx = len(calls)
                slot = calls.setdefault(idx, {'id': '', 'type': 'function',
                                              'function': {'name': '', 'arguments': ''}})
                if tc.get('id'):
                    slot['id'] = str(tc.get('id'))[:80]
                fn = tc.get('function') if isinstance(tc.get('function'), dict) else {}
                if fn.get('name'):
                    slot['function']['name'] += str(fn.get('name'))
                if fn.get('arguments'):
                    slot['function']['arguments'] += str(fn.get('arguments'))
        content = ''.join(content_parts)
        reasoning = ''.join(reasoning_parts)
        tool_calls = _normalize_tool_calls([calls[k] for k in sorted(calls)])
        elapsed = int((time.monotonic() - started) * 1000)
        if not content and not tool_calls:
            log_call(task, used_model, False, elapsed, 200,
                     '流式返回为空' if not saw_event else '返回内容为空(只有推理过程)')
            raise AiUpstreamError('AI 接口返回内容为空', http_status=200)
        log_call(task, used_model, True, elapsed, 200, 'ok')
        yield {'type': 'done', 'content': content, 'reasoning': reasoning,
               'tool_calls': tool_calls, 'model': used_model, 'elapsed_ms': elapsed}
    finally:
        try:
            resp.close()
        except Exception:
            pass


def extract_json_array(text):
    """从回复中解析第一个合法的 JSON 数组（容忍代码围栏/前后解释/多个数组粘连）。"""
    text = re.sub(r'```(?:json)?', '', text or '').strip()
    decoder = json.JSONDecoder()
    pos = 0
    while True:
        start = text.find('[', pos)
        if start == -1:
            raise ValueError('回复中没有 JSON 数组')
        try:
            value, _ = decoder.raw_decode(text, start)
        except json.JSONDecodeError:
            pos = start + 1
            continue
        if isinstance(value, list):
            return value
        pos = start + 1


# 人设说明(2026-11-18):旧版预设了行业身份,容易让候选系统性偏向某一类站点;
# 改为通用选站编辑,领域由用户当次的场景描述(scene)决定,人设里不再预设行业。
# 提示词统一来自共享契约 nav/static/nav-ai-spec.json（访客端读同一份，避免双写漂移）
SYSTEM_PROMPT = ai_spec.prompt('site_system', '你是导航站的选站编辑，只输出 JSON 数组。')


def _prompt_text(value, limit):
    """进提示词的用户文本:控制字符抹成空格、折叠空白并截断,避免隐形字符或超长字段干扰模型。"""
    text = re.sub('[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2060\ufeff]+', ' ', str(value or ''))
    return re.sub(r'\s+', ' ', text).strip()[:limit]


def build_site_prompts(scene, category_name, sub_name='', count=8, existing_sites=None,
                       sub_options=None):
    """构造推荐网站的 (system, user) 提示词。

    API 管线与「无 API 手动模式」(复制提示词到外部 AI)共用同一份构造,
    保证两条路径拿到的提示词完全一致。不调用任何接口。
    sub_options:该分类下已有小分类清单 —— 让模型 subcat 尽量对齐既有命名,别各造一套。"""
    scene = (scene or '').strip()
    if not scene and not sub_name:
        raise AiNotConfigured('请先描述需求(例如:免费的设计素材站、学习文档站)。')
    count = max(1, min(int(count or 8), 15))
    existing = '\n'.join(f"- {s.get('name', '')} | {s.get('url', '')}"
                         for s in (existing_sites or [])[:50]) or '(暂无)'
    sub_line = '、'.join(str(s).strip() for s in (sub_options or []) if str(s).strip()) or '(暂无)'
    user_prompt = (
        f'导航大类:{category_name}\n'
        f'小分类:{sub_name or "(未指定)"}\n'
        f'场景与要求:{scene or "(按分类补齐常用站点)"}\n'
        f'推荐条数:{count}(可以少于这个数:不确定的站不要给,宁缺毋滥)\n'
        f'该分类下已有的站点(不要重复推荐,也不要推荐同一域名的不同页面):\n{existing}\n'
        f'该分类下已有的小分类命名(subcat 尽量对齐):{sub_line}\n\n'
        '输出 JSON 数组,每个元素形如:\n'
        '{"name": "站点通用名", "url": "https://真实首页地址", '
        '"description": "中文一句话简介", "subcat": "适合的小分类名(≤10字,拿不准就留空)"}'
    )
    return SYSTEM_PROMPT, user_prompt


def parse_site_drafts(raw, count=8):
    """解析并清洗 AI 回复(容忍 ```json 围栏和前后废话),返回候选草稿。

    API 返回与手动模式粘贴回来的内容走同一个解析;name/url 缺一不可。"""
    drafts = extract_json_array(raw)
    cleaned = []
    for d in drafts[:count]:
        if not isinstance(d, dict):
            continue
        name = str(d.get('name') or '').strip()[:100]
        url = str(d.get('url') or '').strip()
        if not name or not re.match(r'^https?://', url):
            continue
        cleaned.append({'name': name,
                        'url': url[:300],
                        'description': str(d.get('description') or '').strip()[:200],
                        'subcat': str(d.get('subcat') or '').strip()[:50]})
    if not cleaned:
        raise AiNotConfigured('AI 返回的候选为空或格式不符,请调整描述后重试。')
    return cleaned


def generate_site_drafts(scene, category_name, sub_name='', count=8, existing_sites=None,
                         sub_options=None, meta_out=None):
    """按分类/场景生成网站候选草稿。existing_sites:[{name, url}],用于避免重复推荐。

    meta_out:传 dict 时回写本次模型/耗时(前端在候选列表上标注「本次：模型 · 6.4s」)。
    """
    system_prompt, user_prompt = build_site_prompts(
        scene, category_name, sub_name=sub_name, count=count,
        existing_sites=existing_sites, sub_options=sub_options)
    return chat_json([{'role': 'system', 'content': system_prompt},
                      {'role': 'user', 'content': user_prompt}],
                     lambda raw: parse_site_drafts(raw, count), task='site',
                     meta_out=meta_out)


# ===== AI 分类：只给已有站点重判分类；接口与手动模式共用同一份提示词 =====

# 标签受控词表种子：只收跨分类属性维度（获取成本/可达性）；加词须对应真实筛选场景，宁少勿滥
CLASSIFY_TAG_SEED = ('免费', '开源', '需代理', '免登录', '需订阅')

CLASSIFY_SYSTEM_PROMPT = ai_spec.prompt('classify_system', '你是导航站的分类编辑，只输出 JSON 数组。')


def _classify_tag_vocab(tags=None):
    """封闭标签词表：库里已有标签在前，种子白名单补后（去重、保序）。"""
    vocab, seen = [], set()
    for t in list(tags or []) + list(CLASSIFY_TAG_SEED):
        t = str(t).strip()
        if t and t not in seen:
            seen.add(t)
            vocab.append(t)
    return vocab


def build_classify_prompts(items, categories, subs_map=None, tags=None, max_subs_per_cat=8):
    """构造「给已有站点重判分类 + 打标签」的 (system, user) 提示词(不调用接口)。

    items: [{'name','url','category','tags'}];categories/subs_map/tags: 库里现成的
    分类与标签词表 —— 喂给模型是为了让它复用命名,而不是每批各造一套。
    """
    subs_map = subs_map or {}
    cats = [str(c).strip() for c in (categories or []) if str(c).strip()]
    cat_line = ' / '.join(cats) or '(暂无)'
    sub_lines = []
    for c in cats[:40]:
        subs = [str(s).strip() for s in (subs_map.get(c) or []) if str(s).strip()][:max_subs_per_cat]
        if subs:
            sub_lines.append(f'- {c}:{"、".join(subs)}')
    sub_block = '\n'.join(sub_lines) or '(暂无)'
    # 受控词表(2026-11-18):库里已有标签在前,种子白名单补后 —— 封闭词表,
    # 模型只能从中选;词表薄的书签库(往往一条标签都没有)也有固定维度可选
    vocab = _classify_tag_vocab(tags)
    tag_line = '、'.join(vocab) or '(暂无)'
    rows = []
    for i, it in enumerate(items, 1):
        name = _prompt_text(it.get('name'), 60)
        url = _prompt_text(it.get('url'), 120)
        cur = _prompt_text(it.get('category'), 30) or '(未分类)'
        old_tags = '、'.join(_prompt_text(t, 20) for t in (it.get('tags') or [])
                             if _prompt_text(t, 20)) or '无'
        # 简介是判"这个站干什么用的"最直接的证据(2026-11-19):只给名字和网址时,
        # 模型容易按名字里的字猜分类(比如把「豆包」归到食品);库里已有的简介免费拿来用
        desc = _prompt_text(it.get('description'), 80) or '无'
        rows.append(f'{i} | {name} | {url} | 现分类:{cur} | 现标签:{old_tags} | 简介:{desc}')
    user_prompt = (
        f'可用的大类(优先复用):{cat_line}\n'
        f'各大类下已有小分类(命名尽量对齐):\n{sub_block}\n'
        f'标签词表(封闭,只能从中选,禁止自造词;没有合适的就输出空数组):{tag_line}\n\n'
        f'待分类站点(共 {len(items)} 条,序号 | 名称 | 网址 | 现分类 | 现标签 | 简介):\n'
        + '\n'.join(rows) +
        '\n\n输出 JSON 数组,每条站一个元素:'
        '{"i": 序号(整数), "category": "大类", "subcat": "小分类,可为空字符串", '
        '"tags": ["标签1", "标签2"], "reason": "一句话说明改动原因,分类和标签未变可留空"},'
        'tags 可以为空数组。'
        f'必须覆盖全部 {len(items)} 条,不要遗漏,不要输出解释。'
    )
    return CLASSIFY_SYSTEM_PROMPT, user_prompt


def _clean_classify_tags(raw):
    """标签清洗:字符串数组(容忍 {name});去空白/去重/限长,最多 4 个、单个 10 字。
    (2026-11-18 从 8 收紧到 4:提示词只许 ≤3,解析端留一档余量,超出即模型违规。)"""
    if not isinstance(raw, list):
        return []
    out, seen = [], set()
    for t in raw[:4]:
        if isinstance(t, dict):
            t = t.get('name')
        if not isinstance(t, str):
            continue
        t = t.strip()[:10]
        if t and t not in seen:
            seen.add(t)
            out.append(t)
    return out


def parse_classify_result(raw, count, allowed_tags=None):
    """解析分类回复(容错 ```json 围栏/前后废话),按序号归位;越界和空分类丢弃。

    allowed_tags 传入封闭词表时，返回的 tags 再做一次白名单过滤，
    防止模型无视提示词自造标签。"""
    data = extract_json_array(raw)
    allowed = None
    if allowed_tags is not None:
        allowed = {str(t).strip() for t in allowed_tags if str(t).strip()}
    out = []
    for d in data:
        if not isinstance(d, dict):
            continue
        try:
            i = int(d.get('i'))
        except (TypeError, ValueError):
            continue
        if i < 1 or i > count:
            continue
        cat = str(d.get('category') or '').strip()[:50]
        if not cat:
            continue
        tags = _clean_classify_tags(d.get('tags'))
        if allowed is not None:
            tags = [t for t in tags if t in allowed]
        out.append({'i': i, 'category': cat,
                    'subcat': str(d.get('subcat') or '').strip()[:50],
                    'tags': tags,
                    'reason': str(d.get('reason') or '').strip()[:100]})
    if not out:
        raise ValueError('回复里没有可用的分类结果(需要 {"i":序号,"category":"…"} 的 JSON 数组)')
    return out


def classify_sites(items, categories, subs_map=None, tags=None):
    """一次模型调用给一批站点分类 + 打标签。temperature 低:结果要稳定。"""
    vocab = _classify_tag_vocab(tags)
    system_prompt, user_prompt = build_classify_prompts(items, categories, subs_map, vocab)
    return chat_json([{'role': 'system', 'content': system_prompt},
                      {'role': 'user', 'content': user_prompt}],
                     lambda raw: parse_classify_result(raw, len(items), vocab), task='classify')


# ===== 录入助手(2026-11-25):添加站点时一次给出分类/标签/图标文字,按需附子网页与备用网址 =====
ASSIST_SYSTEM_PROMPT = ai_spec.prompt('assist_system', '你是导航站的录入助手，只输出 JSON 数组。')


def build_site_assist_prompts(site, categories, subs_map=None, tags=None, icon_used=None,
                              want_subs=False, want_alts=False, max_subs_per_cat=8):
    """构造「新站点录入建议」的 (system, user) 提示词(不调用接口)。

    categories/subs_map/tags/icon_used:库里现成的分类、小分类、标签词表与已被占用的
    图标文字 —— 全都喂给模型是为了复用命名、避免撞车,而不是每次各造一套。
    """
    subs_map = subs_map or {}
    cats = [str(c).strip() for c in (categories or []) if str(c).strip()]
    cat_line = ' / '.join(cats) or '(暂无)'
    sub_lines = []
    for c in cats[:40]:
        subs = [str(x).strip() for x in (subs_map.get(c) or []) if str(x).strip()][:max_subs_per_cat]
        if subs:
            sub_lines.append(f'- {c}:{"、".join(subs)}')
    sub_block = '\n'.join(sub_lines) or '(暂无)'
    vocab, seen = [], set()
    for t in list(tags or []) + list(CLASSIFY_TAG_SEED):
        t = str(t).strip()
        if t and t not in seen:
            seen.add(t)
            vocab.append(t)
    tag_line = '、'.join([v for v in vocab if v][:60]) or '(暂无)'
    icons = [str(i).strip() for i in (icon_used or []) if str(i).strip()][:80]
    icon_line = '、'.join(icons) or '(暂无)'
    name = _prompt_text(site.get('name'), 60) or '(未填)'
    url = _prompt_text(site.get('url'), 120) or '(未填)'
    desc = _prompt_text(site.get('description'), 90) or '(未填)'
    asks = ['分类(大类/二级/三级)', '标签', '图标文字', '简介']
    if want_subs:
        asks.append('子网页')
    if want_alts:
        asks.append('备用网址')
    keys = ['"category": "大类"', '"subcat": "二级,可为空字符串"', '"subcat2": "三级,可为空字符串"',
            '"new_category": false', '"reason": "新建或改动的一句话理由,复用现有可留空"',
            '"description": "≤20字精炼中文简介"',
            '"tags": ["标签1", "标签2"]', '"icon_text": "1~2 个字符"']
    if want_subs:
        keys.append('"subs": [{"name": "子页名称", "url": "https://…", "tag": "自定义标签(可空)"}]')
    if want_alts:
        keys.append('"alts": [{"name": "国内版/国外版/备用名称", "url": "https://…", "tag": "国内/国外/自定义标签(可空)"}]')
    user_prompt = (
        f'新增站点 —— 名称:{name} | 网址:{url} | 简介:{desc}\n\n'
        f'现有大类(优先复用):{cat_line}\n'
        f'各大类下已有小分类(命名尽量对齐):\n{sub_block}\n'
        f'标签词表(优先复用):{tag_line}\n'
        f'已占用图标(不要和这些重复):{icon_line}\n'
        f'需要你给:{",".join(asks)}；子网页={"要" if want_subs else "不要"}，'
        f'备用网址={"要" if want_alts else "不要"}。'
        + ('如果该服务有官方国内版/国外版两个入口，alts 优先按「国内版」「国外版」各给一条，'
           '并给对应条目 tag 填「国内」「国外」；没有就只给确定存在的备用网址或不给，不要编造。'
           '子页/备用若有明确分组可填简短自定义 tag(如「文档」「工具」)，拿不准就留空。\n\n' if want_alts else '\n\n')
        + '输出 JSON 数组(只有一个对象):'
        + '{' + ', '.join(keys) + '}'
    )
    return ASSIST_SYSTEM_PROMPT, user_prompt


def _clean_assist_links(raw, limit=5):
    """子网页/备用网址清洗:只收 dict、只要 http(s) 绝对地址,名字截断;去重。"""
    if not isinstance(raw, list):
        return []
    out, seen = [], set()
    for it in raw:
        if isinstance(it, str):
            it = {'url': it}
        if not isinstance(it, dict):
            continue
        url = str(it.get('url') or '').strip()[:300]
        if not url.lower().startswith(('http://', 'https://')):
            continue
        if url in seen:
            continue
        seen.add(url)
        entry = {'name': str(it.get('name') or '').strip()[:60], 'url': url}
        tag = str(it.get('tag') or '').strip()[:20]
        if tag:
            entry['tag'] = tag
        out.append(entry)
        if len(out) >= limit:
            break
    return out


def parse_site_assist(raw):
    """解析录入建议(容错 ```json 围栏/前后废话),只取数组里第一个对象并清洗。"""
    data = extract_json_array(raw)
    if not data or not isinstance(data[0], dict):
        raise ValueError('回复里没有推荐对象(需要 [{...}] 的 JSON 数组)')
    d = data[0]
    cat = str(d.get('category') or '').strip()[:50]
    if not cat:
        raise ValueError('回复里没有分类(category)')
    description = re.sub(r'\s+', ' ', str(d.get('description') or '')).strip()[:80]
    return {
        'category': cat,
        'subcat': str(d.get('subcat') or '').strip()[:50],
        'subcat2': str(d.get('subcat2') or '').strip()[:50],
        'new_category': bool(d.get('new_category')),
        'reason': str(d.get('reason') or '').strip()[:100],
        'description': description,
        'tags': _clean_classify_tags(d.get('tags')),
        'icon_text': str(d.get('icon_text') or '').strip()[:2].upper(),
        'subs': _clean_assist_links(d.get('subs'), 5),
        'alts': _clean_assist_links(d.get('alts'), 3),
    }


def assist_site(site, categories, subs_map=None, tags=None, icon_used=None,
                want_subs=False, want_alts=False):
    """一次模型调用给「正在添加的新站点」出建议。低温:同输入结果要稳定。"""
    system_prompt, user_prompt = build_site_assist_prompts(
        site, categories, subs_map, tags, icon_used, want_subs, want_alts)
    return chat_json([{'role': 'system', 'content': system_prompt},
                      {'role': 'user', 'content': user_prompt}],
                     parse_site_assist, task='suggest')


# ===== 站内语义捞站(2026-12-26):字面搜索 0 命中时,让 AI 从自己库里按意图挑站 =====
SEARCH_SITES_SYSTEM_PROMPT = ai_spec.prompt('search_sites_system', '你是导航站的站内搜索助手，只输出 JSON 数组。')


def build_search_sites_prompts(query, sites):
    q = re.sub(r'\s+', ' ', str(query or '')).strip()[:100]
    lines = []
    for s in (sites or [])[:400]:
        if not isinstance(s, dict):
            continue
        sid = s.get('id')
        if sid is None:
            continue
        name = _prompt_text(s.get('name'), 60)
        url = _prompt_text(s.get('url'), 120)
        cat = _prompt_text(s.get('category'), 40)
        sub = _prompt_text(s.get('subcat'), 40)
        tags = s.get('tags') if isinstance(s.get('tags'), list) else []
        tag_text = '、'.join(_prompt_text(t, 20) for t in tags[:8] if _prompt_text(t, 20))
        desc = _prompt_text(s.get('description'), 100)
        parts = [f'[{sid}] {name} | {url} | {cat}' + (f' / {sub}' if sub else '')]
        if tag_text:
            parts.append('标签:' + tag_text)
        if desc:
            parts.append('简介:' + desc)
        lines.append(' | '.join(parts))
    user_prompt = f'搜索词:{q}\n\n我的站点清单:\n' + ('\n'.join(lines) or '(空)')
    return SEARCH_SITES_SYSTEM_PROMPT, user_prompt


def parse_search_sites(raw, valid_ids=None):
    valid = None
    if valid_ids is not None:
        valid = {int(x) for x in valid_ids if str(x).strip().lstrip('-').isdigit()}
    data = extract_json_array(raw)
    out, seen = [], set()
    for item in data or []:
        if not isinstance(item, dict):
            continue
        try:
            sid = int(item.get('id'))
        except (TypeError, ValueError):
            continue
        # valid_ids 传入空集合时也必须全部过滤掉（不能当成「不限制」）
        if sid in seen or (valid is not None and sid not in valid):
            continue
        seen.add(sid)
        out.append({'id': sid,
                    'reason': re.sub(r'\s+', ' ', str(item.get('reason') or '')).strip()[:80]})
        if len(out) >= 8:
            break
    return out


def search_sites(query, sites):
    valid_ids = {int(s['id']) for s in (sites or [])
                 if isinstance(s, dict) and str(s.get('id', '')).lstrip('-').isdigit()}
    system_prompt, user_prompt = build_search_sites_prompts(query, sites)
    return chat_json([{'role': 'system', 'content': system_prompt},
                      {'role': 'user', 'content': user_prompt}],
                     lambda raw: parse_search_sites(raw, valid_ids), task='search')


# ===== 桌宠 AI(移植 dsh-pet:人设 + 时间上下文 + 记忆轮数 + 表情包配图协议) =====

PET_DEFAULT_PERSONA = ai_spec.prompt('pet_default_persona', '你是主人浏览器里的Q版蓝发小女仆(小鲸鱼)。')


# 与前端 PET_MEMES 同源(nav/static/pet/memes/*.png);给模型看的一句话描述,
# 让它回复结尾可挑一张配图(协议 [图:名称],名称不在池内即丢弃,防幻觉)。
PET_MEME_DESCRIPTIONS = {
    'Ciallo': '打招呼问好', 'token给妈妈保管': '撒娇要零花钱/心疼开销',
    '假如给我三天多模态': '许愿/感慨', '先养着吧': '无奈躺平',
    '厉害了我的鲸': '夸奖佩服', '压力一只大肥鱼': '压力大',
    '可爱': '卖萌', '吃白饭的大肥鱼': '吃白食/摸鱼',
    '吃饱饱摸肚子': '吃饱满足', '哦鲸鲸': '恍然大悟/哦这样',
    '哪来的电脑病毒': '疑惑/警觉', '大师这个区是什么意思': '看不懂请教',
    '大烧货': '激动安利', '大的药来了': '有救了/来了来了',
    '大的要来啦': '期待大事发生', '完蛋了把黄油删了': '完蛋了慌张',
    '就一碗': '知足/就这点', '就骚了怎么滴吧': '得意俏皮',
    '我不更新你们用什么': '傲娇', '死掉了': '累瘫/没电了',
    '深度睡眠': '想睡/困', '电死你': '假装凶', '要不直接骂他': '生气想骂人',
    '誓死践行开源精神': '认真承诺', '除了调情没啥用': '吐槽',
    '鱼片有资源吗': '想要资源', '黎曼猜想没证明喵': '卖萌敷衍',
}


def pet_time_context():
    """时间背景行(dsh-pet time-context 思路):日期/星期/时段,给模型当下感。"""
    # 用项目本地时区(settings.TIME_ZONE)取时间,别用朴素 datetime.now():Vercel 跑在 UTC,
    # 会把北京时间上午 10 点说成凌晨 2 点深夜。
    now = timezone.localtime()
    hour = now.hour
    if 5 <= hour < 9:
        period = '清晨'
    elif 9 <= hour < 12:
        period = '上午'
    elif 12 <= hour < 14:
        period = '中午'
    elif 14 <= hour < 18:
        period = '下午'
    elif 18 <= hour < 23:
        period = '晚上'
    else:
        period = '深夜'
    week = '星期' + '一二三四五六日'[now.weekday()]
    return f'现在是{now.year}年{now.month}月{now.day}日 {week} {period}。'


def build_pet_messages(text, persona='', memory=None, with_tools=False):
    """拼桌宠对话消息。memory: [{'role','content'}...](已截好轮数的历史)。

    with_tools=True 时追加受控工具使用说明（契约里的 pet_tool_appendix）。"""
    cfg = NavAiConfig.get_solo()
    persona_text = (persona or cfg.pet_persona or PET_DEFAULT_PERSONA).strip()
    system = (persona_text + f'\n你的名字是"小鲸鱼"。\n' + pet_time_context())
    if with_tools:
        system += ai_spec.prompt('pet_tool_appendix', '')
    messages = [{'role': 'system', 'content': system}]
    for m in (memory or [])[-40:]:
        if isinstance(m, dict) and m.get('role') in ('user', 'assistant') and m.get('content'):
            messages.append({'role': m['role'], 'content': str(m['content'])[:2000]})
    messages.append({'role': 'user', 'content': text[:4000]})
    return messages


def pet_meme_line():
    """把表情包清单(名称+描述)拼成给模型的配图指令段落。"""
    items = '\n'.join(f'- {k}:{v}' for k, v in PET_MEME_DESCRIPTIONS.items())
    return ('可用的表情包(名称:描述):\n' + items + '\n'
            '回复结尾可选附一张表情包来配合情绪:如果哪张很贴切,就在回复最后'
            '另起一行写 [图:名称](名称必须原样取自上面清单,不贴切就不写)。')


_MEME_TAG_RE = re.compile(r'\[图[:：]\s*([^\]\n]+?)\s*\]\s*$')


def split_pet_meme(reply):
    """拆 [图:名称] 配图标记:命中池内才采纳(防幻觉),否则返回纯文本。"""
    text = (reply or '').strip()
    m = _MEME_TAG_RE.search(text)
    if not m:
        return text, ''
    name = m.group(1).strip()
    if name not in PET_MEME_DESCRIPTIONS:
        return text, ''
    return text[:m.start()].strip(), name


def pet_memory_append(memory, user_text, reply_text, rounds=5):
    """追加一轮对话并按轮数截断([图:] 标记不进历史);rounds<=0 明确表示不保留记忆。"""
    try:
        rounds_n = int(rounds)
    except (TypeError, ValueError):
        rounds_n = 5
    if rounds_n <= 0:
        return []
    keep = rounds_n * 2
    memory = [m for m in (memory or []) if isinstance(m, dict)]
    memory.append({'role': 'user', 'content': user_text[:2000]})
    memory.append({'role': 'assistant', 'content': reply_text[:2000]})
    return memory[-keep:]


def pet_whisper_generate():
    """AI 碎碎念:一句日常碎碎念 + 可选配图(温度 1,短输出)。"""
    cfg = get_config()
    persona = NavAiConfig.get_solo().pet_persona.strip()
    system = (persona or PET_DEFAULT_PERSONA) + '\n你的名字是"小鲸鱼"。\n' + pet_time_context()
    user = '随便说一句日常碎碎念,一句就好,20字以内。\n\n' + pet_meme_line()
    raw = chat([{'role': 'system', 'content': system},
                {'role': 'user', 'content': user}], task='whisper')
    text, meme = split_pet_meme(raw)
    return text[:100], meme


def deepseek_balance():
    """查 DeepSeek 账户余额(GET {base_url}/user/balance)。仅官方接口支持。

    官方 OpenAI 兼容地址常填成 https://api.deepseek.com/v1,但余额接口不带 /v1,
    这里统一剥掉结尾的 /v1,避免标准填法必 404。
    """
    cfg = get_config()
    base = cfg['base_url'].rstrip('/')
    if base.lower().endswith('/v1'):
        base = base[:-3]
    try:
        resp = requests.get(f"{base}/user/balance",
                            headers={'Authorization': f"Bearer {cfg['api_key']}"},
                            timeout=15)
    except requests.RequestException as exc:
        raise AiUpstreamError(f'余额查询失败：{exc}')
    if resp.status_code != 200:
        raise AiUpstreamError(f'余额查询返回 {resp.status_code}:{resp.text[:200]}',
                              http_status=resp.status_code)
    try:
        data = resp.json()
    except ValueError:
        raise AiUpstreamError('余额查询返回的不是 JSON')
    infos = data.get('balance_infos') or []
    total = ''
    picked = None
    for it in infos:
        if it.get('currency') == 'CNY':
            picked = it
            break
    if picked is None and infos:
        picked = infos[0]                 # 非人民币账户(如 USD)回落首项币种,别返回空串
    if picked is not None:
        total = picked.get('total_balance', '')
    return {'is_available': bool(data.get('is_available')),
            'total_balance': total,
            'currency': (picked.get('currency') if picked else 'CNY'),
            'raw': infos}
