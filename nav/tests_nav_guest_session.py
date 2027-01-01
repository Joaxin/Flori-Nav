# nav/tests_nav_guest_session.py
"""访客自带 Key 仅本次会话内存保存：静态断言（不落 localStorage / navStore）。"""
from pathlib import Path

from django.test import SimpleTestCase

_JS = Path(__file__).resolve().parent / 'static' / 'js' / 'nav-guest-ai.js'


class GuestAiSessionMemoryTests(SimpleTestCase):

    def setUp(self):
        self.js = _JS.read_text(encoding='utf-8')

    def test_config_and_endpoint_not_persisted(self):
        # 配置与接口档案不得再走 storeSet/storeGet 落盘
        for token in ('storeSet(CFG_KEY', 'storeSet(EP_KEY)',
                      'storeGet(CFG_KEY', 'storeGet(EP_KEY)'):
            self.assertNotIn(token, self.js)

    def test_config_key_not_passed_to_persist_layer(self):
        # 通用 storeSet 兜底可写 localStorage，但配置/Key 不得传到这一层
        self.assertNotIn('storeSet(CFG_KEY', self.js)
        self.assertNotIn('storeSet(EP_KEY', self.js)

    def test_memory_only_hint_present(self):
        self.assertIn('仅本次会话内存', self.js)
        self.assertIn('刷新页面或打开新标签后需重新填写', self.js)

    def test_history_and_log_storage_untouched(self):
        # 对话历史 / 调用日志属非敏感项，仍走既有持久化链路
        self.assertIn('HIST_KEY', self.js)
        self.assertIn('LOG_KEY', self.js)
        self.assertIn('storeGet(HIST_KEY', self.js)
        self.assertIn('storeSet(LOG_KEY', self.js)
