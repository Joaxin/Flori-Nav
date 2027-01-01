# nav/ai_replace.py
"""死链替身搜索（2026-12-31 审计第七节蓝图 5）。

体检打不开的站，让模型根据站名 / 旧网址 / 分类 / 简介猜可能的新地址或同名替代站；
只返回候选，不自动改库；前端逐条测活后才允许「设为主站」。
隐私：这里只发送公开的站点元数据，绝不读取或发送 `NavSite.note` 私用备注。
"""
import json
import time
from urllib.parse import urlparse

from . import ai as ai_pipeline
from . import ai_spec

REPLACE_LIMIT = 3
REPLACE_REASON_MAX = 100
REPLACE_NAME_MAX = 80
REPLACE_URL_MAX = 2048


def _clean_url(raw):
    url = str(raw or '').strip()
    if not url or len(url) > REPLACE_URL_MAX:
        return ''
    if any(ch in url for ch in ('\n', '\r', '\t', ' ')):
        return ''
    try:
        parsed = urlparse(url)
    except Exception:
        return ''
    if parsed.scheme.lower() not in ('http', 'https') or not parsed.netloc:
        return ''
    if parsed.username or parsed.password:
        return ''
    return url


def _url_key(url):
    try:
        p = urlparse(str(url or '').strip())
        host = (p.hostname or '').lower()
        path = p.path or '/'
        return f'{p.scheme.lower()}://{host}{path.rstrip("/") or "/"}'
    except Exception:
        return str(url or '').strip().lower()


def _extract_json(raw):
    if isinstance(raw, (dict, list)):
        return raw
    text = str(raw or '').strip()
    dec = json.JSONDecoder()
    for i, ch in enumerate(text):
        if ch not in '[{':
            continue
        try:
            obj, _ = dec.raw_decode(text[i:])
            return obj
        except ValueError:
            continue
    raise ValueError('AI 没有返回可解析的 JSON')


def parse_candidates(raw, original_url=''):
    """解析并清洗模型返回的候选替身：最多 3 条、http(s)、去重、排除原网址。"""
    obj = _extract_json(raw)
    items = obj.get('candidates') if isinstance(obj, dict) else obj
    if not isinstance(items, list):
        raise ValueError('缺少 candidates 数组')
    original_key = _url_key(original_url)
    out, seen = [], set()
    for item in items:
        if not isinstance(item, dict):
            continue
        url = _clean_url(item.get('url'))
        if not url:
            continue
        key = _url_key(url)
        if not key or key in seen or (original_key and key == original_key):
            continue
        seen.add(key)
        out.append({
            'url': url,
            'name': str(item.get('name') or '').strip()[:REPLACE_NAME_MAX],
            'reason': str(item.get('reason') or '').strip()[:REPLACE_REASON_MAX],
        })
        if len(out) >= REPLACE_LIMIT:
            break
    return out


def _safe_payload(site=None, data=None):
    """只取公开元数据；显式白名单字段，永不读取 note。"""
    site = site or {}
    data = data or {}

    def pick(key, limit):
        val = site.get(key)
        if val in (None, ''):
            val = data.get(key)
        return str(val or '').strip()[:limit]

    url = pick('url', REPLACE_URL_MAX)
    return {
        'name': pick('name', 120),
        'url': url,
        'category': pick('category', 80),
        'subcat': pick('subcat', 80),
        'description': pick('description', 240),
    }


def build_replace_messages(info):
    """构造替身搜索消息（info 必须是 _safe_payload 白名单字段）。"""
    system = ai_spec.prompt(
        'replace_system',
        '你是失链替身搜索助手。只返回 JSON 对象 {"candidates":[{"url":"https://...","name":"候选名称","reason":"理由"}]}。')
    lines = [
        f"站点名称：{info.get('name') or '（未知）'}",
        f"原网址：{info.get('url') or ''}",
    ]
    cat = '/'.join([p for p in (info.get('category') or '', info.get('subcat') or '') if p])
    if cat:
        lines.append(f'分类：{cat}')
    if info.get('description'):
        lines.append(f'简介：{info.get("description")}')
    user = ('下面这个书签打不开了，请猜它可能的新地址或同名替代站：\n' + '\n'.join(lines)
            + '\n\n要求：最多 3 个候选；必须是完整的 http/https 网址；不能返回原网址；'
              '不确定就返回空数组，不要编造。')
    return [{'role': 'system', 'content': system}, {'role': 'user', 'content': user}]


def suggest_replacements(info, original_url=''):
    """调用模型生成替身候选；返回 {candidates, model, elapsed_ms}。"""
    info = _safe_payload(data=info or {})
    original = info.get('url') or original_url
    messages = build_replace_messages(info)
    meta = {}
    candidates = ai_pipeline.chat_json(
        messages, lambda raw: parse_candidates(raw, original),
        task='replace', meta_out=meta)
    return {
        'candidates': candidates,
        'model': meta.get('model', ''),
        'elapsed_ms': meta.get('elapsed_ms'),
    }
