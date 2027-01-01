# nav/ai_skin.py
"""一句话生成东方意境皮肤（2026-12-31 审计第七节蓝图 5）。

后端只做三件事：校验/补齐皮肤 JSON、强制 WCAG AA 对比度校正、清洗 CSS；
实际配色由共享契约里的 skin_system 提示词交给 AI 生成，前端复用已有的
localStorage 自定义皮肤导入链路（pinsflora-skin JSON）。
"""

import json
import re

from . import ai as ai_pipeline
from . import ai_spec
from .ai import AiNotConfigured  # noqa: F401  (方便测试/调用方 import)

SKIN_DEFAULTS = {
    'accent': '#B23A2B',
    'bg': '#f4f6fb',
    'card': '#ffffff',
    'text': '#23272f',
    'radius': 14,
}
SKIN_COLORS = ('accent', 'bg', 'card', 'text')
SKIN_CSS_MAX = 2000
SKIN_PROMPT_MAX = 120

_HEX_RE = re.compile(r'^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$')
_IMPORT_RE = re.compile(r'@import\b[\s\S]*?(?:;|$)', re.I)
_URL_RE = re.compile(r'url\s*\(\s*(?:"[^"]*"|\'[^\']*\'|[^)]*)\s*\)', re.I)
_EXPR_RE = re.compile(r'expression\s*\([^)]*\)', re.I)


def parse_hex(value):
    """#rgb / #rrggbb → (r,g,b)；非法返回 None。"""
    s = str(value or '').strip()
    m = _HEX_RE.match(s)
    if not m:
        return None
    h = m.group(1)
    if len(h) == 3:
        h = ''.join(c + c for c in h)
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def to_hex(rgb):
    return '#%02x%02x%02x' % tuple(max(0, min(255, int(round(c)))) for c in rgb)


def _channel(c):
    c = c / 255.0
    return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4


def luminance(color):
    r, g, b = parse_hex(color) if isinstance(color, str) else color
    return 0.2126 * _channel(r) + 0.7152 * _channel(g) + 0.0722 * _channel(b)


def contrast_ratio(a, b):
    la, lb = luminance(a), luminance(b)
    hi, lo = max(la, lb), min(la, lb)
    return (hi + 0.05) / (lo + 0.05)


def _blend(c1, c2, t):
    return tuple(c1[i] + (c2[i] - c1[i]) * t for i in range(3))


def _adjust_for_contrast(color, other, target):
    """把 color 朝黑或白渐变，直到与 other 的对比度达到 target；返回 (hex, changed)。"""
    rgb = parse_hex(color)
    other_rgb = parse_hex(other)
    if not rgb or not other_rgb:
        return color, False
    if contrast_ratio(rgb, other_rgb) >= target:
        return to_hex(rgb), False
    pole = (0, 0, 0) if luminance(other_rgb) > 0.5 else (255, 255, 255)
    best = rgb
    for i in range(1, 51):
        cand = _blend(rgb, pole, i / 50.0)
        best = cand
        if contrast_ratio(cand, other_rgb) >= target:
            break
    return to_hex(best), True


def sanitize_css(raw):
    css = str(raw or '')
    css = _IMPORT_RE.sub('', css)
    css = _URL_RE.sub('none', css)
    css = _EXPR_RE.sub('', css)
    return css[:SKIN_CSS_MAX]


def normalize_skin(raw):
    """把任意 AI 返回对象补齐成 pinsflora-skin；缺省/非法颜色回退默认值。"""
    if not isinstance(raw, dict):
        raise ValueError('不是 JSON 对象')
    out = {'format': 'pinsflora-skin', 'version': 1}
    for key in SKIN_COLORS:
        c = raw.get(key)
        rgb = parse_hex(c) if isinstance(c, str) else None
        out[key] = to_hex(rgb) if rgb else SKIN_DEFAULTS[key]
    try:
        radius = int(float(raw.get('radius', SKIN_DEFAULTS['radius'])))
    except (TypeError, ValueError):
        radius = SKIN_DEFAULTS['radius']
    out['radius'] = max(0, min(30, radius))
    out['css'] = sanitize_css(raw.get('css') or '')
    name = str(raw.get('name') or '').strip()
    if name:
        out['name'] = name[:40]
    return out


def ensure_wcag_aa(raw):
    """校正到 WCAG AA：text/bg ≥4.5、text/card ≥4.5、accent/bg ≥3.0。

    返回 (skin, metrics, adjusted)；自动校正只动文字色/卡片底/主色，不改变背景底色。"""
    skin = normalize_skin(raw)
    bg = skin['bg']
    adjusted = False
    text = skin['text']
    if contrast_ratio(text, bg) < 4.5:
        text, changed = _adjust_for_contrast(text, bg, 4.5)
        adjusted = adjusted or changed
    card = skin['card']
    if contrast_ratio(text, card) < 4.5:
        card, changed = _adjust_for_contrast(card, text, 4.5)
        adjusted = adjusted or changed
    accent = skin['accent']
    if contrast_ratio(accent, bg) < 3.0:
        accent, changed = _adjust_for_contrast(accent, bg, 3.0)
        adjusted = adjusted or changed
    skin['text'], skin['card'], skin['accent'] = text, card, accent
    metrics = {
        'text_bg': round(contrast_ratio(text, bg), 2),
        'text_card': round(contrast_ratio(text, card), 2),
        'accent_bg': round(contrast_ratio(accent, bg), 2),
    }
    return skin, metrics, adjusted


def parse_skin_object(text):
    """从模型回复里提取 JSON 对象；容忍 ```json 围栏和前后说明。"""
    s = str(text or '').strip()
    s = re.sub(r'^```(?:json)?\s*', '', s, flags=re.I)
    s = re.sub(r'\s*```$', '', s)
    data = None
    try:
        data = json.loads(s)
    except (ValueError, TypeError):
        start, end = s.find('{'), s.rfind('}')
        if start >= 0 and end > start:
            try:
                data = json.loads(s[start:end + 1])
            except (ValueError, TypeError):
                data = None
    if not isinstance(data, dict):
        raise ValueError('回复里没有 JSON 对象')
    return data


def generate_skin(prompt):
    """调用 AI 生成东方意境皮肤并做 WCAG AA 校正。返回 dict（含 skin/metrics/model）。"""
    text = ' '.join(str(prompt or '').split())[:SKIN_PROMPT_MAX]
    system = ai_spec.prompt('skin_system', '你是导航站的东方美学皮肤设计师。只输出一个皮肤 JSON 对象。')
    user = (f'主题描述：{text}\n'
            '请输出一个 JSON 对象，字段：name（皮肤名 ≤12 字）、accent、bg、card、text（#rrggbb）、'
            'radius（0-30 整数）、css（可选，简短且不含 @import / url()）。只输出 JSON，不要解释。')
    meta = {}
    raw = ai_pipeline.chat(
        [{'role': 'system', 'content': system}, {'role': 'user', 'content': user}],
        task='skin',
        response_format={'type': ai_spec.response_format_type()},
        meta_out=meta,
    )
    obj = parse_skin_object(raw)
    skin, metrics, adjusted = ensure_wcag_aa(obj)
    if not skin.get('name'):
        skin['name'] = text[:12]
    return {
        'skin': skin,
        'metrics': metrics,
        'adjusted': adjusted,
        'model': meta.get('model', ''),
        'elapsed_ms': meta.get('elapsed_ms'),
    }
