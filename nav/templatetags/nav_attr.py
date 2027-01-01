"""HTML 属性内联序列化过滤器(2026-12-31)。

卡片上的 ``data-tags`` 这类属性需要放一段合法 JSON。旧模板在标签里手写
``["{{ t|escapejs }}"]`` 循环拼接,引号/反斜杠/换行/空列表都要逐个兜;这里统一走
``json.dumps`` 序列化,再按单引号 HTML 属性的上下文做最小转义,前端 ``JSON.parse``
可直接还原。
"""

import json

from django import template
from django.utils.safestring import mark_safe

register = template.Library()


@register.filter
def json_attr(value):
    """序列化成可放进单引号 HTML 属性的 JSON 数组字符串。

    - ``ensure_ascii=False``:中文/空格原样输出,保持可读的既有断言格式;
    - ``separators`` 紧凑:不额外插空格,对齐旧的 ``["设计 素材","免费"]`` 形态;
    - 只转义属性上下文必须处理的 ``& < > '``;双引号在单引号属性里原样保留,
      免得被二次转义破坏 JSON 串;``mark_safe`` 防止模板层把 ``&amp;``/引号再转义一轮。
    """
    payload = json.dumps(value or [], ensure_ascii=False, separators=(',', ':'))
    payload = (payload.replace('&', '&amp;')
                      .replace('<', '&lt;')
                      .replace('>', '&gt;')
                      .replace("'", '&#39;'))
    return mark_safe(payload)
