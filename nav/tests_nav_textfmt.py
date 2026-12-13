# nav/tests_nav_textfmt.py
"""简介展示层清洗 nav.textfmt（2026-12-13）。

只跑本域：`python manage.py test nav.tests_nav_textfmt`。

契约：
- 紧贴汉字的半角逗号/顿号 → 「 · 」，纯英文原样；
- 数字里的千分位逗号不能被当成字段分隔符（"10,000" 不能被改成 "10 · 000"）；
- 不动数据库原文，只在展示层生效。
"""

from django.test import SimpleTestCase

from .textfmt import tidy_description


class TidyDescriptionTests(SimpleTestCase):
    def test_cjk_comma_becomes_interpunct(self):
        self.assertEqual(tidy_description('Anthropic 对话,当前 Opus 5.5'),
                         'Anthropic 对话 · 当前 Opus 5.5')
        self.assertEqual(tidy_description('中文、英文'), '中文 · 英文')

    def test_english_only_untouched(self):
        self.assertEqual(tidy_description('Inc., Ltd.'), 'Inc., Ltd.')

    def test_thousands_separator_survives(self):
        self.assertEqual(tidy_description('支持 10,000 字符上下文的模型'),
                         '支持 10,000 字符上下文的模型')
        self.assertEqual(tidy_description('模型参数 1,000,000 级别'),
                         '模型参数 1,000,000 级别')

    def test_thousands_mixed_with_real_separator(self):
        self.assertEqual(tidy_description('支持 10,000 字符,上下文很长'),
                         '支持 10,000 字符 · 上下文很长')

    def test_repeated_separators_collapse(self):
        self.assertEqual(tidy_description('甲,,乙 ·, 丙'), '甲 · 乙 · 丙')
        self.assertEqual(tidy_description(',开头和结尾,'), '开头和结尾')

class TidyDescriptionEdgeTests(SimpleTestCase):
    """补两处边界：带空格的千分位、重复清洗必须幂等。"""

    def test_spaced_thousands_normalized(self):
        self.assertEqual(tidy_description('支持 10, 000 字符'), '支持 10,000 字符')

    def test_idempotent(self):
        samples = [
            'Anthropic 对话,当前 Opus 5.5',
            '支持 10,000 字符,上下文很长',
            '甲,,乙 ·, 丙',
            ',开头和结尾,',
            'Inc., Ltd.',
        ]
        from .textfmt import tidy_description as tidy
        for s in samples:
            once = tidy(s)
            self.assertEqual(tidy(once), once, s)
