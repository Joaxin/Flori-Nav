# -*- coding: utf-8 -*-
"""静态版本 / 构建管线行为契约测试(2027-01-01)。

从旧的「源码字符串 / 脚本文本顺序」脆弱断言迁移为行为/契约校验:
- ``static_version`` 上下文处理器实际返回版本串,部署号环境变量优先;
- package.json 构建命令按 argv 语义校验(不实际跑 esbuild / pnpm install);
- vercel.json 解析为结构契约(buildCommand、静态缓存 Cache-Control 语义);
- vercel_build.sh 按阶段顺序校验:编译 / 压缩 / 图标子集先于 collectstatic;
- 渲染后的关键入口静态资源实际带非空版本参数。
"""

import json
import os
import re
import shlex
from pathlib import Path
from unittest import mock

from django.conf import settings
from django.test import SimpleTestCase, TestCase
from django.urls import reverse

from .tests_nav_common import NAV_DIR, nav_text


BASE_DIR = Path(settings.BASE_DIR)


def _load_json(rel):
    return json.loads((BASE_DIR / rel).read_text(encoding='utf-8'))


class StaticVersionContextProcessorTests(SimpleTestCase):
    """static_version 上下文处理器行为。"""

    def _call(self):
        from config.context_processors import static_version
        request = mock.Mock(COOKIES={}, GET={})
        return static_version(request)

    def test_returns_nonempty_version_string(self):
        result = self._call()
        self.assertIn('static_version', result)
        self.assertTrue(str(result['static_version']).strip())

    def test_deploy_stamp_env_overrides_mtime(self):
        # 部署平台提供提交号 / 部署 ID 时优先取用,且只取前 12 位
        with mock.patch.dict(os.environ, {'VERCEL_GIT_COMMIT_SHA': 'abcdef1234567890'}, clear=False):
            result = self._call()
        self.assertEqual(result['static_version'], 'abcdef123456')

    def test_deployment_id_fallback(self):
        saved = {k: os.environ[k] for k in ('VERCEL_GIT_COMMIT_SHA', 'VERCEL_DEPLOYMENT_ID') if k in os.environ}
        os.environ.pop('VERCEL_GIT_COMMIT_SHA', None)
        os.environ['VERCEL_DEPLOYMENT_ID'] = 'abcdefghijklmnop'
        try:
            result = self._call()
        finally:
            os.environ.pop('VERCEL_DEPLOYMENT_ID', None)
            os.environ.update(saved)
        self.assertEqual(result['static_version'], 'abcdefghijkl')

    def test_shadow_dir_constant_registered(self):
        # 压缩产物目录常量指向 nav/static_min;默认未开启、不进 STATICFILES_DIRS
        self.assertEqual(settings.NAV_MINIFIED_STATIC_DIR,
                         BASE_DIR / 'nav' / 'static_min')
        self.assertFalse(settings.NAV_MINIFIED_JS)
        self.assertNotIn(settings.NAV_MINIFIED_STATIC_DIR, settings.STATICFILES_DIRS)


class BuildScriptContractTests(SimpleTestCase):
    """package.json 构建命令语义(解析 argv,不实际执行打包)。"""

    def setUp(self):
        self.pkg = _load_json('package.json')
        self.scripts = self.pkg['scripts']

    def test_required_scripts_declared(self):
        for name in ('build:css', 'build:js', 'build:css:min'):
            self.assertIn(name, self.scripts, '缺少构建脚本: ' + name)

    def test_build_js_command_semantics(self):
        argv = shlex.split(self.scripts['build:js'])
        self.assertIn('esbuild', argv)
        self.assertIn('--minify', argv)
        self.assertIn('--charset=utf8', argv)            # 否则中文被转 \uXXXX
        self.assertIn('--outdir=nav/static_min/js', argv)
        self.assertIn('--outbase=nav/static/js', argv)

    def test_build_css_min_command_semantics(self):
        argv = shlex.split(self.scripts['build:css:min'])
        self.assertIn('esbuild', argv)
        self.assertIn('--charset=utf8', argv)
        self.assertIn('--outdir=nav/static_min/css', argv)
        self.assertIn('--outbase=nav/static/css', argv)

    def test_tailwind_build_command_semantics(self):
        argv = shlex.split(self.scripts['build:css'])
        self.assertIn('tailwindcss', argv)
        self.assertIn('assets/tailwind.css', argv)
        self.assertIn('nav/static/css/tailwind.gen.css', argv)
        self.assertIn('--minify', argv)

    def test_esbuild_toolchain_declared_locally(self):
        deps = self.pkg.get('devDependencies', {})
        self.assertIn('esbuild', deps)
        self.assertIn('tailwindcss', deps)
        self.assertTrue((BASE_DIR / 'node_modules' / '.bin' / 'esbuild').exists(),
                        '本地 esbuild 二进制缺失')


class VercelConfigContractTests(SimpleTestCase):
    """vercel.json 结构与缓存语义。"""

    def setUp(self):
        self.cfg = _load_json('vercel.json')

    def test_build_command_points_to_build_script(self):
        self.assertEqual(self.cfg.get('buildCommand'), 'bash scripts/vercel_build.sh')
        self.assertTrue((BASE_DIR / 'scripts' / 'vercel_build.sh').exists())

    def test_static_cache_is_immutable_long_lived(self):
        headers = {h['source']: h['headers'] for h in self.cfg.get('headers', [])}
        self.assertIn('/static/(.*)', headers)
        cc = [h['value'] for h in headers['/static/(.*)'] if h['key'] == 'Cache-Control']
        self.assertTrue(cc, '静态资源缺 Cache-Control')
        self.assertIn('immutable', cc[0])
        self.assertIn('max-age=31536000', cc[0])

    def test_shadow_dir_gitignored(self):
        ignore = (BASE_DIR / '.gitignore').read_text(encoding='utf-8')
        self.assertIn('nav/static_min/', ignore)


class VercelBuildScriptPhasesTests(SimpleTestCase):
    """vercel_build.sh 阶段顺序:编译/压缩/子集必须先于 collectstatic。"""

    def setUp(self):
        self.lines = (BASE_DIR / 'scripts' / 'vercel_build.sh').read_text(encoding='utf-8').splitlines()

    def _position(self, marker):
        for idx, line in enumerate(self.lines):
            stripped = line.strip()
            if not stripped or stripped.startswith('#'):
                continue
            if marker in line:
                return idx
        return -1

    def test_build_phases_precede_collectstatic(self):
        collect = self._position('collectstatic')
        self.assertGreater(collect, 0, '脚本缺少 collectstatic 阶段')
        for marker in ('build:css', 'build:js', 'build:css:min', 'build_fa_subset.py'):
            pos = self._position(marker)
            self.assertGreater(pos, 0, '脚本缺少阶段: ' + marker)
            self.assertLess(pos, collect, marker + ' 必须排在 collectstatic 之前')

    def test_install_uses_frozen_lockfile(self):
        joined = '\n'.join(self.lines)
        self.assertIn('install --frozen-lockfile', joined)

    def test_minified_flag_exported_in_compress_phase(self):
        joined = '\n'.join(self.lines)
        self.assertIn('export NAV_MINIFIED_JS=1', joined)

    def test_fa_subset_script_and_requirement(self):
        self.assertTrue((BASE_DIR / 'scripts' / 'build_fa_subset.py').exists())
        reqs = (BASE_DIR / 'requirements.txt').read_text(encoding='utf-8').lower()
        self.assertIn('fonttools', reqs)


class TemplateStaticVersionBehaviorTests(TestCase):
    """渲染后的关键入口静态资源实际带版本参数(行为而非模板源码串匹配)。"""

    def test_entry_scripts_and_styles_carry_version(self):
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        for ref in ('css/nav-sites.css', 'js/nav-sites.js', 'js/stars-filter.js'):
            self.assertRegex(html, re.escape(ref) + r'\?v=\d+', '缺少版本参数: ' + ref)

    def test_lazy_pet_loader_keeps_version_concat(self):
        # 桌宠 / 按需加载片段:名字列表与版本串拼接接线保留(URL 由 base + v 拼)
        src = nav_text('templates/nav/nav_sites.html')
        self.assertIn("['pet-core', 'pet-wxchip', 'pet']", src)
        self.assertIn("names[i] + '.js' + v", src)
