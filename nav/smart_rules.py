# nav/smart_rules.py
"""智能集合规则的纯函数求值（2026-12-31）。

规则结构::

    {
        'match': 'all' | 'any',
        'conditions': [
            {'field': <白名单字段>, 'op': <操作符>, 'value': ...},
        ],
    }

字段白名单：name / url / category / subcat / description / tag / clicks /
check_failed / archived / created_days。操作符白名单：eq / ne / contains /
not_contains / in / gte / lte / exists。

纯函数、不查库、不 eval / 不任意代码执行：非法规则直接抛 ValueError，
视图层转 400。
"""

from datetime import datetime

from django.utils import timezone

RULE_FIELDS = {
    'name', 'url', 'category', 'subcat', 'description', 'tag',
    'clicks', 'check_failed', 'archived', 'created_days',
}

RULE_OPS = {
    'eq', 'ne', 'contains', 'not_contains', 'in', 'gte', 'lte', 'exists',
}

_MATCH_MODES = ('all', 'any')


def _as_number(value):
    """尽量转数字；认不出按 0 处理，避免脏数据把比较炸成 500。"""
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, (int, float)):
        return value
    try:
        return float(str(value).strip())
    except (TypeError, ValueError):
        return 0.0


def _parse_created_at(raw):
    """created_at 可能是 datetime 或 ISO 字符串；认不出返回 None。"""
    if isinstance(raw, datetime):
        return raw
    if not raw:
        return None
    if isinstance(raw, str):
        try:
            return datetime.fromisoformat(raw.replace('Z', '+00:00'))
        except ValueError:
            return None
    return None


def _site_value(site, field):
    """规则字段 → 站点字典取值（tag 单独处理）。"""
    if field == 'clicks':
        return site.get('click_count', 0) or 0
    if field == 'check_failed':
        return bool(site.get('check_failed'))
    if field == 'archived':
        return bool(site.get('archived_at'))
    if field == 'created_days':
        created = _parse_created_at(site.get('created_at'))
        if created is None:
            return None
        now = timezone.now()
        if created.tzinfo is None:
            created = timezone.make_aware(created)
        return max(0, (now - created).days)
    return site.get(field, '')


def _eval_tag(site, cond):
    """tag 字段：value 为标签名，判是否在站点标签列表里。"""
    wanted = str(cond.get('value') or '').strip()
    tags = [str(t) for t in (site.get('tags') or [])]
    present = wanted in tags
    op = cond['op']
    if op == 'eq':
        return present
    if op == 'ne':
        return not present
    if op == 'exists':
        if cond.get('value'):
            return present
        return bool(tags)
    return False


def _eval_condition(site, cond):
    field = cond['field']
    op = cond['op']
    if field == 'tag':
        return _eval_tag(site, cond)
    value = cond.get('value')
    val = _site_value(site, field)

    if op == 'exists':
        has = val not in (None, '', [], {})
        return has if value else not has
    if val is None:
        return False
    if op == 'eq':
        return str(val) == str(value)
    if op == 'ne':
        return str(val) != str(value)
    if op == 'contains':
        return str(value).lower() in str(val).lower()
    if op == 'not_contains':
        return str(value).lower() not in str(val).lower()
    if op == 'in':
        return str(val) in [str(v) for v in (value or [])]
    if op == 'gte':
        return _as_number(val) >= _as_number(value)
    if op == 'lte':
        return _as_number(val) <= _as_number(value)
    return False


def validate_rules(rules):
    """校验规则结构；非法抛 ValueError（中文消息，视图转 400）。"""
    if not isinstance(rules, dict):
        raise ValueError('rules 必须是对象')
    match = rules.get('match', 'all')
    if match not in _MATCH_MODES:
        raise ValueError('match 必须是 all 或 any')
    conditions = rules.get('conditions')
    if not isinstance(conditions, list):
        raise ValueError('conditions 必须是数组')
    for idx, cond in enumerate(conditions):
        if not isinstance(cond, dict):
            raise ValueError(f'条件 #{idx} 必须是对象')
        field = cond.get('field')
        op = cond.get('op')
        if field not in RULE_FIELDS:
            raise ValueError(f'条件 #{idx} 字段非法: {field!r}')
        if op not in RULE_OPS:
            raise ValueError(f'条件 #{idx} 操作符非法: {op!r}')
        if op in ('gte', 'lte') and not isinstance(cond.get('value'), (int, float)):
            raise ValueError(f'条件 #{idx} gte/lte 的 value 必须是数字')
        if op == 'in' and not isinstance(cond.get('value'), list):
            raise ValueError(f'条件 #{idx} in 的 value 必须是数组')
    return True


def evaluate_rule(site_dict, rules):
    """单个站点是否命中规则；rules 非法抛 ValueError。"""
    validate_rules(rules)
    conditions = rules.get('conditions') or []
    if not conditions:
        return True
    matched = [_eval_condition(site_dict, c) for c in conditions]
    if rules.get('match', 'all') == 'any':
        return any(matched)
    return all(matched)


def filter_sites(sites, rules):
    """返回命中规则的站点列表；rules 非法抛 ValueError。"""
    validate_rules(rules)
    return [s for s in sites if evaluate_rule(s, rules)]
