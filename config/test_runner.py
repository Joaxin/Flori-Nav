# config/test_runner.py
"""全量 nav 测试的轻量运行器(2026-12-17)。

做两件不改变断言语义的事:
1. 只跑 nav 域测试时跳过 `manage.py check`:测试库是内存 SQLite,系统检查
   只校验配置/URL 静态一致性,单独跑 `manage.py check` 一次即可,测试过程中
   每次重复跑会白等半秒;
2. 多核机器上对整包 `manage.py test nav` 默认起 2 个 worker(可用
   NAV_TEST_PARALLEL=1 关闭,或 --parallel=N 显式指定)。单条/单个类测试
   仍串行,避免 worker 启停反而更慢。
"""

import os
import sys

from django.test.runner import DiscoverRunner


class FastTestRunner(DiscoverRunner):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._fast_skip_checks = False
        # 测试用例的 DB 状态随 rollback 独立，整页缓存跨用例复用会耦合固定 pk /
        # response.context 补发逻辑；在测试运行器统一切断，生产仍默认开启。
        from django.conf import settings
        settings.NAV_PAGE_CACHE = False

    def run_tests(self, test_labels, extra_tests=None, **kwargs):
        labels = list(test_labels or [])
        if labels and all(label == 'nav' or label.startswith('nav.') for label in labels):
            self._fast_skip_checks = True
        explicit_parallel = any(
            arg == '--parallel' or arg.startswith('--parallel=')
            for arg in sys.argv[1:]
        )
        env_parallel = os.environ.get('NAV_TEST_PARALLEL', '').strip()
        if (
            self.parallel <= 1
            and not explicit_parallel
            and env_parallel != '1'
            and (os.cpu_count() or 1) >= 2
            and (not labels or (len(labels) == 1 and labels[0] == 'nav'))
        ):
            self.parallel = 2
        return super().run_tests(test_labels, extra_tests=extra_tests, **kwargs)

    def run_checks(self, databases):
        if self._fast_skip_checks:
            return
        return super().run_checks(databases)
