# nav/ai_spec.py
"""共享 AI 契约（nav/static/nav-ai-spec.json）的 Python 读取层。

提示词、任务默认参数、模型路由与受控工具定义都放在同一份 JSON 里：
后端 ai.py / pet_tools.py 与访客端 nav-guest-ai.js（经模板内嵌 #navAiSpec）读同一份，
改提示词不必再到两处手抄，避免主人端/访客端 Prompt 漂移。
"""
import copy
import json
from functools import lru_cache
from pathlib import Path

SPEC_PATH = Path(__file__).resolve().parent / 'static' / 'nav-ai-spec.json'


@lru_cache(maxsize=1)
def load_spec():
    """读取并缓存契约；文件缺失/损坏时返回最小空壳，不让页面 500。"""
    try:
        data = json.loads(SPEC_PATH.read_text(encoding='utf-8'))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def prompt(name, default=''):
    prompts = load_spec().get('prompts') or {}
    value = prompts.get(name)
    return value if isinstance(value, str) and value else default


def tasks():
    raw = load_spec().get('tasks') or {}
    out = {}
    for name, cfg in raw.items():
        if not isinstance(cfg, dict):
            continue
        out[str(name)] = {
            'temperature': cfg.get('temperature', 0.6),
            'timeout': cfg.get('timeout', 30),
            'max_tokens': cfg.get('max_tokens', 1500),
            'route': str(cfg.get('route') or 'main'),
            'structured': bool(cfg.get('structured')),
        }
    return out


def routes():
    raw = load_spec().get('routes') or {}
    return {str(k): str(v) for k, v in raw.items() if isinstance(v, str)}


def response_format_type():
    cfg = load_spec().get('response_format') or {}
    val = str(cfg.get('structured_type') or 'json_object').strip()
    return val if val in ('json_object', 'json_schema') else 'json_object'


def tool_specs():
    """返回 OpenAI 兼容 tools 列表的深拷贝，调用方修改不会污染缓存。"""
    raw = load_spec().get('tools')
    return copy.deepcopy(raw) if isinstance(raw, list) else []


def spec_for_client():
    """给模板 json_script 用的精简副本：只要提示词/任务/路由，不带任何服务端配置。"""
    spec = load_spec()
    return {
        'version': spec.get('version', 1),
        'prompts': copy.deepcopy(spec.get('prompts') or {}),
        'tasks': tasks(),
        'routes': routes(),
    }
