"""模板基座 / PWA / 主题 / 设置 / 时钟 / 工具页 / UI 模式 / 布局 / 弹窗 / 维护 / 多语言。
合并自原 tests_nav_shell / i18n。
"""

import pathlib

from django.conf import settings
from pathlib import Path
from django.test import SimpleTestCase, TestCase
from django.urls import reverse

from .tests_nav_common import (
    NAV_DIR,
    nav_text,
    read_text,
    static_text,
    cached_owner_page_html,
    cached_guest_page_html,
    strip_js_comments,
    strip_css_comments,
    strip_html_comments,
    strip_django_comments,
    strip_comments,
    function_body,
    slice_between,
    css_rules,
    NavTool,
    SimpleUploadedFile,
    TestCase,
    _health_js,
    _ie_js,
    _json,
    _lt_js,
    _theme_js,
    json,
    os,
    override_settings,
    patch,
    re,
    reverse,
)


class NavToolTests(TestCase):
    """导航托管的单文件 HTML 工具:上传校验、打开、删除、JSON v2 导入导出。"""

    HTML = b'<!DOCTYPE html><html><head><title>calc</title></head><body><h1>1+1</h1></body></html>'

    def setUp(self):
        import shutil
        import tempfile
        from .models import NavTool
        self.tmp = tempfile.mkdtemp(prefix='nav_tool_')
        self._override = override_settings(MEDIA_ROOT=self.tmp)
        self._override.enable()
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.addCleanup(self._override.disable)
        NavTool.objects.all().delete()

    def _upload(self, fname='calc.html', content=None, **post):
        from django.core.files.uploadedfile import SimpleUploadedFile
        data = {'tool_file': SimpleUploadedFile(fname, self.HTML if content is None else content,
                                                content_type='text/html')}
        data.update(post)
        return self.client.post(reverse('nav_tool_upload'), data)

    def test_upload_success_and_page_shows_tool(self):
        from .models import NavTool
        response = self._upload(fname='quote.html', name='报价器', category='报价计算')
        self.assertEqual(200, response.status_code)
        tool = NavTool.objects.get()
        self.assertEqual('报价器', tool.name)
        self.assertTrue(os.path.exists(tool.file.path))
        page = self.client.get(reverse('nav_sites'))
        self.assertContains(page, '报价器')
        self.assertContains(page, 'nav/tools/')

    def test_upload_rejects_bad_extension_content_and_size(self):
        from .models import NavTool
        self.assertEqual(400, self._upload(fname='notes.txt').status_code)
        self.assertEqual(400, self._upload(fname='fake.html', content=b'plain text without tags').status_code)
        with patch('nav.views_nav_tools.NAV_TOOL_MAX_BYTES', 100):
            self.assertEqual(400, self._upload(fname='big.html', content=b'<html>' + b'x' * 200).status_code)
        self.assertEqual(0, NavTool.objects.count())

    def test_open_returns_html_missing_404_and_deleted_file_410(self):
        from .models import NavTool
        response = self._upload(fname='a.html', name='工具A')
        tool = NavTool.objects.get()
        response = self.client.get(reverse('nav_tool_open', args=[tool.pk]))
        self.assertEqual(200, response.status_code)
        self.assertEqual('text/html; charset=utf-8', response['Content-Type'])
        self.assertIn(b'<h1>1+1</h1>', response.content)
        self.assertEqual(404, self.client.get(reverse('nav_tool_open', args=[999999])).status_code)
        os.remove(tool.file.path)
        response = self.client.get(reverse('nav_tool_open', args=[tool.pk]))
        self.assertEqual(410, response.status_code)
        NavTool.objects.all().delete()

    def test_tool_page_is_sandboxed_but_still_runs_scripts(self):
        """托管 HTML 必须是 sandbox 隔离源:脚本照跑、同源存储与 cookie 读不到。

        2026-11-05:此前只设 Cache-Control:no-store,等于让"网上下载来的 HTML"
        在本站源执行,能读 document.cookie、能带凭据打本机任意端点。
        ⚠️ 这条测试成对锁两端:① sandbox 在位且**不带** allow-same-origin
        (带了等于没隔离);② 仍允许脚本,否则工具全变静态页。
        """
        from .models import NavTool
        self._upload(fname='a.html', name='工具A')
        tool = NavTool.objects.get()
        csp = self.client.get(reverse('nav_tool_open', args=[tool.pk]))['Content-Security-Policy']
        self.assertIn('sandbox', csp)
        self.assertIn('allow-scripts', csp)
        self.assertNotIn('allow-same-origin', csp)
        NavTool.objects.all().delete()

    def test_svg_favicon_keeps_its_own_stricter_csp(self):
        """SVG 图标那处的 CSP 是更严的另一套(default-src 'none'),别被工具那处顺手统一掉。"""
        import uuid
        from pathlib import Path
        from django.conf import settings as dj_settings
        name = f'fav_{uuid.uuid4().hex}.svg'
        d = Path(dj_settings.MEDIA_ROOT) / 'nav_favicons'
        d.mkdir(parents=True, exist_ok=True)
        (d / name).write_text('<svg xmlns="http://www.w3.org/2000/svg"/>', encoding='utf-8')
        try:
            resp = self.client.get(reverse('nav_favicon_file', args=[name]))
            self.assertEqual(200, resp.status_code)
            self.assertEqual("sandbox; default-src 'none'; style-src 'unsafe-inline'",
                             resp['Content-Security-Policy'])
        finally:
            (d / name).unlink(missing_ok=True)

    def test_delete_removes_row_and_file(self):
        from .models import NavTool
        self._upload(fname='b.html', name='工具B')
        tool = NavTool.objects.get()
        path = tool.file.path
        response = self._post_json('nav_tool_delete', {'id': tool.id})
        self.assertEqual(200, response.status_code)
        self.assertFalse(NavTool.objects.filter(id=tool.id).exists())
        self.assertFalse(os.path.exists(path))
        self.assertEqual(404, self._post_json('nav_tool_delete', {'id': tool.id}).status_code)

    def test_upload_auto_extracts_title_desc_and_icon(self):
        from .models import NavTool
        html = ('<!DOCTYPE html><html><head><title>我的计算器</title>'
                '<meta name="description" content="算报价用">'
                '<link rel="icon" href="data:image/png;base64,iVBORw0KGgo=">'
                '</head><body><h1>x</h1></body></html>').encode()
        self.assertEqual(200, self._upload(fname='c.html', content=html).status_code)
        tool = NavTool.objects.get()
        self.assertEqual('我的计算器', tool.name)
        self.assertEqual('算报价用', tool.description)
        self.assertTrue(tool.favicon.startswith('data:image/png'))
        page = self.client.get(reverse('nav_sites'))
        self.assertContains(page, 'src="data:image/png;base64,iVBORw0KGgo="')

    def test_upload_explicit_fields_win_and_relative_icon_dropped(self):
        from .models import NavTool
        html = (b'<!DOCTYPE html><html><head><title>auto</title>'
                b'<meta name="description" content="auto desc">'
                b'<link rel="icon" href="favicon.ico"></head><body>t</body></html>')
        self._upload(fname='d.html', content=html, name='手动名', description='手动简介')
        tool = NavTool.objects.get()
        self.assertEqual('手动名', tool.name)
        self.assertEqual('手动简介', tool.description)
        self.assertEqual('', tool.favicon)  # 相对路径图标对本地单文件无意义,丢弃

    def test_export_v2_contains_tools_and_import_restores(self):
        import base64
        from .models import NavTool
        self._upload(fname='rate.html', name='汇率小工具', category='换算')
        response = self.client.get(reverse('nav_export'))
        payload = json.loads(response.content)
        self.assertEqual(12, payload['version'])
        self.assertEqual(1, len(payload['tools']))
        self.assertEqual('汇率小工具', payload['tools'][0]['name'])
        self.assertEqual(self.HTML, base64.b64decode(payload['tools'][0]['html_b64']))
        # 删除后导入可还原
        tool = NavTool.objects.get()
        self._post_json('nav_tool_delete', {'id': tool.id})
        from django.core.files.uploadedfile import SimpleUploadedFile
        upload = SimpleUploadedFile('nav.json', json.dumps(payload, ensure_ascii=False).encode('utf-8'),
                                    content_type='application/json')
        response = self.client.post(reverse('nav_import'), {'nav_file': upload})
        data = json.loads(response.content)
        self.assertEqual(200, response.status_code, data)
        self.assertGreaterEqual(data['created'], 1)
        restored = NavTool.objects.get(name='汇率小工具')
        opened = self.client.get(reverse('nav_tool_open', args=[restored.pk]))
        self.assertEqual(200, opened.status_code)
        self.assertIn(b'<h1>1+1</h1>', opened.content)
        # 再导一次同名工具:更新而非新增
        upload = SimpleUploadedFile('nav.json', json.dumps(payload, ensure_ascii=False).encode('utf-8'),
                                    content_type='application/json')
        response = self.client.post(reverse('nav_import'), {'nav_file': upload})
        data2 = json.loads(response.content)
        self.assertEqual(0, data2['created'])
        self.assertEqual(1, data2['updated'])
        self.assertEqual(1, NavTool.objects.filter(name='汇率小工具').count())

    def test_import_gbk_tool_transcoded_to_utf8(self):
        # 上传校验接受 GBK,但服务端只按 UTF-8 解:入库时必须统一转码,否则打开必乱码
        import base64
        from .models import NavTool
        gbk_html = ('<!DOCTYPE html><html><head><title>中文工具</title></head>'
                    '<body><h1>中文内容</h1></body></html>').encode('gbk')
        payload = {'format': 'pinsflora-nav', 'version': 2, 'sites': [],
                   'tools': [{'name': '中文工具',
                              'html_b64': base64.b64encode(gbk_html).decode()}]}
        upload = SimpleUploadedFile('nav.json', json.dumps(payload, ensure_ascii=False).encode('utf-8'),
                                    content_type='application/json')
        response = self.client.post(reverse('nav_import'), {'nav_file': upload})
        self.assertEqual(200, response.status_code)
        tool = NavTool.objects.get(name='中文工具')
        opened = self.client.get(reverse('nav_tool_open', args=[tool.pk]))
        self.assertIn('中文内容'.encode('utf-8'), opened.content)

    def test_import_update_replaces_file_without_orphans(self):
        import base64
        import os
        from .models import NavTool
        def _import(body):
            payload = {'format': 'pinsflora-nav', 'version': 2, 'sites': [],
                       'tools': [{'name': '工具X',
                                  'html_b64': base64.b64encode(body).decode()}]}
            upload = SimpleUploadedFile('nav.json', json.dumps(payload).encode('utf-8'),
                                        content_type='application/json')
            return self.client.post(reverse('nav_import'), {'nav_file': upload})

        response = _import(b'<html><body>v1</body></html>')
        self.assertEqual(200, response.status_code)
        tool = NavTool.objects.get(name='工具X')
        first_path = tool.file.path
        with self.captureOnCommitCallbacks(execute=True):
            response = _import(b'<html><body>v2</body></html>')
        self.assertEqual(200, response.status_code)
        tool.refresh_from_db()
        self.assertNotEqual(first_path, tool.file.path)
        self.assertFalse(os.path.exists(first_path))   # 旧文件已删,不再成孤儿
        self.assertTrue(os.path.exists(tool.file.path))

    def test_import_v1_without_tools_still_works(self):
        from django.core.files.uploadedfile import SimpleUploadedFile
        payload = {'format': 'pinsflora-nav', 'version': 1,
                   'sites': [{'name': 'Old', 'url': 'old.example'}]}
        upload = SimpleUploadedFile('nav.json', json.dumps(payload).encode('utf-8'),
                                    content_type='application/json')
        response = self.client.post(reverse('nav_import'), {'nav_file': upload})
        self.assertEqual(200, response.status_code)
        self.assertEqual(1, json.loads(response.content)['created'])


class NavBaseTemplateTests(TestCase):
    """NAV_BASE_TEMPLATE 挂点:独立运行时用自带 nav/base.html(无宿主导航栏)。"""

    @override_settings(NAV_BASE_TEMPLATE='nav/base.html')
    def test_page_renders_with_standalone_base(self):
        response = self.client.get(reverse('nav_sites'))
        self.assertEqual(200, response.status_code)
        # 独立 base 的容器 class 只在 nav/base.html 里出现
        self.assertContains(response, 'nav-container')
        self.assertNotContains(response, '_navbar')
        # PWA 壳只挂在独立 base 上,宿主模式(默认 NAV_BASE_TEMPLATE)不加载
        self.assertContains(response, 'rel="manifest"')
        self.assertContains(response, 'navigator.serviceWorker.register')

    @override_settings(NAV_BASE_TEMPLATE='nav/base.html')
    def test_mobile_platform_baseline_is_present(self):
        """手机平台层不能只靠口头约定:viewport / 安全区 / 触屏输入 / dvh 都要在产物里。"""
        response = self.client.get(reverse('nav_sites'))
        self.assertEqual(200, response.status_code)
        page = response.content.decode('utf-8')
        css = static_text('css/nav-sites.css')
        self.assertIn('viewport-fit=cover', page)
        self.assertIn('interactive-widget=resizes-content', page)
        self.assertIn('apple-mobile-web-app-capable', page)
        self.assertIn('id="navThemeColorMeta"', page)
        self.assertIn('-webkit-tap-highlight-color: transparent', css)
        self.assertIn('env(safe-area-inset-top', css)
        self.assertIn('100dvh', css)
        self.assertIn('minmax(160px, 1fr)', css)


class NavPwaTests(TestCase):
    """PWA 壳:manifest / SVG 图标 / service worker 三个纯只读端点。"""

    def test_manifest_shape(self):
        response = self.client.get(reverse('nav_manifest'))
        self.assertEqual(200, response.status_code)
        self.assertEqual('application/manifest+json', response['Content-Type'])
        payload = json.loads(response.content)
        start = reverse('nav_sites')
        self.assertEqual(start, payload['start_url'])
        self.assertEqual(start if start.endswith('/') else start.rsplit('/', 1)[0] + '/',
                         payload['scope'])
        self.assertEqual('standalone', payload['display'])
        self.assertEqual(reverse('nav_pwa_icon'), payload['icons'][0]['src'])

    def test_manifest_splash_and_theme_colors_unified_with_png_icons(self):
        """启动页背景与主题色必须同一砖红，避免白底 + 白色状态栏图标看不见。"""
        from nav.brand import BRAND_ZHU

        payload = json.loads(self.client.get(reverse('nav_manifest')).content)
        self.assertEqual('#B23A2B', BRAND_ZHU)
        self.assertEqual(BRAND_ZHU, payload['background_color'])
        self.assertEqual(BRAND_ZHU, payload['theme_color'])
        self.assertEqual(payload['background_color'], payload['theme_color'])
        sizes = {icon.get('sizes') for icon in payload['icons']}
        self.assertIn('192x192', sizes)
        self.assertIn('512x512', sizes)
        self.assertIn('maskable', {icon.get('purpose') for icon in payload['icons']})
        for icon in payload['icons']:
            if icon.get('type') == 'image/png':
                # 2026-12-22 起 src 带 ?v= 版本戳(换图标不吃旧缓存),取文件名前先去掉查询串
                fname = icon['src'].split('?', 1)[0].rsplit('/', 1)[-1]
                self.assertTrue((pathlib.Path(NAV_DIR) / 'static' / 'img' / fname).is_file(), fname)
                self.assertIn('?v=', icon['src'])   # 带版本戳,避免手机/CDN 继续用旧图标

    def test_icon_is_svg(self):
        response = self.client.get(reverse('nav_pwa_icon'))
        self.assertEqual(200, response.status_code)
        self.assertEqual('image/svg+xml', response['Content-Type'])
        self.assertIn(b'<svg', response.content)

    def test_png_icons_are_full_bleed_brick_red_without_red_soil_band(self):
        """2026-12-22 回归:三张 PWA PNG 必须是满幅砖红、不透明,且没有纯红 #FF0000 色块。

        2026-12-21 曾导出坏图(pwa-192 只剩左上角,pwa-512 底部 87px 透明,maskable
        底部被填成 #FF0000,手机主屏图标下面像一块「红色土地」)。这里直接解 PNG 像素验证。
        """
        import struct
        import zlib

        def decode(path):
            data = path.read_bytes()
            self.assertEqual(b'\x89PNG\r\n\x1a\n', data[:8])
            pos, idat = 8, b''
            w = h = ctype = None
            while pos < len(data):
                ln = int.from_bytes(data[pos:pos + 4], 'big')
                typ = data[pos + 4:pos + 8]
                chunk = data[pos + 8:pos + 8 + ln]
                pos += 12 + ln
                if typ == b'IHDR':
                    w, h, depth, ctype = struct.unpack('>IIBB', chunk[:10])
                    self.assertEqual(8, depth)
                elif typ == b'IDAT':
                    idat += chunk
                elif typ == b'IEND':
                    break
            self.assertEqual(2, ctype)   # RGB 无 alpha:整张不透明,不留透明缺角
            raw = zlib.decompress(idat)
            stride = w * 3
            rows, prev, p = [], bytearray(stride), 0
            for _ in range(h):
                ft = raw[p]; p += 1
                line = bytearray(raw[p:p + stride]); p += stride
                if ft == 1:
                    for i in range(3, stride):
                        line[i] = (line[i] + line[i - 3]) & 255
                elif ft == 2:
                    for i in range(stride):
                        line[i] = (line[i] + prev[i]) & 255
                elif ft == 3:
                    for i in range(stride):
                        left = line[i - 3] if i >= 3 else 0
                        line[i] = (line[i] + ((left + prev[i]) >> 1)) & 255
                elif ft == 4:
                    for i in range(stride):
                        a = line[i - 3] if i >= 3 else 0
                        b, c = prev[i], (prev[i - 3] if i >= 3 else 0)
                        pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                        pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                        line[i] = (line[i] + pr) & 255
                rows.append(line); prev = line
            return w, h, rows

        brick = bytes((178, 58, 43))
        for name, size in (('pwa-192.png', 192), ('pwa-512.png', 512),
                           ('pwa-maskable-512.png', 512)):
            with self.subTest(name=name):
                w, h, rows = decode(pathlib.Path(NAV_DIR) / 'static' / 'img' / name)
                self.assertEqual((size, size), (w, h))
                # 四角都是砖红:满幅方底,没有透明圆角/缺块
                for row in (rows[0], rows[-1]):
                    self.assertEqual(brick, bytes(row[:3]))
                    self.assertEqual(brick, bytes(row[-3:]))
                white = 0
                for y, row in enumerate(rows):
                    for x in range(0, w * 3, 3):
                        px = bytes(row[x:x + 3])
                        self.assertNotEqual(b'\xff\x00\x00', px, f'{name} 出现纯红「土地」块')
                        if px == b'\xff\xff\xff':
                            white += 1
                            if name == 'pwa-maskable-512.png':
                                # maskable 的图案必须落在中心 80% 安全圆内,避免被系统裁切
                                dx, dy = x // 3 - w / 2, y - h / 2
                                self.assertLessEqual((dx * dx + dy * dy) ** 0.5, size * 0.4 + 1.5)
                self.assertGreater(white, size * size * 0.01)   # 白花图案确实画出来了

    def test_service_worker_js(self):
        response = self.client.get(reverse('nav_sw'))
        self.assertEqual(200, response.status_code)
        self.assertEqual('application/javascript', response['Content-Type'])
        body = response.content.decode()
        self.assertIn("addEventListener('fetch'", body)
        self.assertIn('skipWaiting', body)
        # 只缓存 /static/ 静态资源;主人页/工具页/API 等动态响应一律不缓存
        self.assertIn("if (!url.pathname.startsWith('/static/')) return;", body)
        self.assertIn("const CACHE = 'pinsflora-nav-v3'", body)


class NavBrandTests(TestCase):
    """品牌(2026-11-14 改名「寻花集」):名字与标识只能有一份,标题 / 顶栏 / PWA 三处必须一致。

    之前顶栏是 fa-compass + sfloraNav、PWA 图标是紫底指南针、manifest 叫"网址导航",
    三处三个说法。现在统一取自 nav.brand。
    """

    def test_title_topbar_and_pwa_share_one_brand(self):
        from nav.brand import BRAND_NAME

        page = cached_owner_page_html()
        self.assertIn('<title>%s · ' % BRAND_NAME, page)
        self.assertIn('nav-brand__name">%s<' % BRAND_NAME, page)
        self.assertIn('class="nav-brand__mark"', page)
        # 顶栏标识是内联 SVG(跟着字号缩放),不是 <i class="fas ...">
        self.assertIn('aria-label="%s"' % BRAND_NAME, page)
        self.assertNotIn('fa-compass', page)

        payload = json.loads(self.client.get(reverse('nav_manifest')).content)
        self.assertEqual(BRAND_NAME, payload['name'])
        self.assertEqual(BRAND_NAME, payload['short_name'])

    def test_pwa_icon_is_the_same_mark(self):
        """图标端点必须原样返回 nav.brand 里那份 —— 别两边各画一个。"""
        from nav.brand import BRAND_MARK_SVG

        response = self.client.get(reverse('nav_pwa_icon'))
        self.assertEqual('image/svg+xml', response['Content-Type'])
        self.assertEqual(str(BRAND_MARK_SVG), response.content.decode('utf-8'))
        # 2026-12-21 新版枝梢五瓣花：512 画布、复用 #flower、砖红圆角底
        body = response.content.decode('utf-8')
        self.assertIn('viewBox="0 0 512 512"', body)
        self.assertIn('id="flower"', body)
        self.assertIn('#B23A2B', body)
        self.assertIn('rx="112"', body)


class NavToolEditTests(TestCase):
    """工具编辑:只改名称/大类/简介,文件与 pk 不动(托管地址不变,工具自己的本机数据保留)。"""

    HTML = b'<!DOCTYPE html><html><head><title>calc</title></head><body><h1>1+1</h1></body></html>'

    def setUp(self):
        import shutil
        import tempfile
        from .models import NavTool
        from django.core.files.base import ContentFile
        self.tmp = tempfile.mkdtemp(prefix='nav_tool_edit_')
        self._override = override_settings(MEDIA_ROOT=self.tmp)
        self._override.enable()
        self.addCleanup(self._override.disable)
        self.addCleanup(shutil.rmtree, self.tmp, True)
        NavTool.objects.all().delete()
        self.tool = NavTool.objects.create(name='报价器', category='报价计算', description='旧简介')
        self.tool.file.save('calc.html', ContentFile(self.HTML), save=True)

    def test_edit_keeps_pk_file_and_updates_text_fields(self):
        pk, path = self.tool.pk, self.tool.file.path
        resp = self.client.post(reverse('nav_tool_edit'),
                                json.dumps({'id': pk, 'name': '新报价器', 'category': '工具',
                                            'description': '新简介'}),
                                content_type='application/json')
        self.assertEqual(200, resp.status_code)
        self.tool.refresh_from_db()
        self.assertEqual(pk, self.tool.pk)
        self.assertEqual(('新报价器', '工具', '新简介'),
                         (self.tool.name, self.tool.category, self.tool.description))
        self.assertEqual(path, self.tool.file.path)
        self.assertIn(b'<h1>1+1</h1>',
                      self.client.get(reverse('nav_tool_open', args=[pk])).content)

    def test_edit_rejects_empty_duplicate_and_missing(self):
        from .models import NavTool
        NavTool.objects.create(name='别的工具')
        url = reverse('nav_tool_edit')
        self.assertEqual(400, self.client.post(url, json.dumps({'id': self.tool.pk, 'name': '  '}),
                                               content_type='application/json').status_code)
        self.assertEqual(400, self.client.post(url, json.dumps({'id': self.tool.pk, 'name': '别的工具'}),
                                               content_type='application/json').status_code)
        self.assertEqual(404, self.client.post(url, json.dumps({'id': 999999, 'name': 'X'}),
                                               content_type='application/json').status_code)
        self.assertEqual(400, self.client.post(url, 'null', content_type='application/json').status_code)

    def test_page_has_tool_edit_button_and_endpoint(self):
        """契约:工具卡片真的挂了编辑入口(断言渲染产物,不是只测接口)。"""
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        self.assertIn('/api/nav/tools/edit/', html)
        self.assertIn('toolEditModal', html)
        self.assertIn('class="tool-edit"', html)


class NavUiModeTests(TestCase):
    """设置面板收敛:界面预设只保留浏览/专注;卡片操作按钮合并为一个常显开关。"""

    SWITCHES = ('setShowClock', 'setShowSearch', 'setShowRecent',
                'setShowUrl', 'setCardActions', 'setShowActions')

    def test_mode_row_and_all_switches_rendered(self):
        """契约:模式行 + 各开关各只渲染一份。2026-11-09 起模式行有两个入口
        (齿轮快捷下拉与全部设置抽屉),所以每档按钮恰好 2 次;开关仍只有抽屉里那一份。"""
        html = cached_owner_page_html()
        for mode in ('browse', 'zen'):
            self.assertEqual(2, html.count('data-ui-mode="%s"' % mode), mode)
        # 原「编辑」模式档已撤销,不应再渲染
        self.assertEqual(0, html.count('data-ui-mode="edit"'))
        self.assertEqual(1, html.count('id="setFineTune"'))
        for sid in self.SWITCHES:
            self.assertEqual(1, html.count('id="%s"' % sid), sid)

    def test_card_actions_unified_pref_and_css(self):
        """契约:编辑/删除合并为 navShowActions;默认悬停出,.show-actions 常驻;旧键一次性迁移。

        2026-11-19 追加总开关:navShowCardActions=0 → .hide-actions,悬停/常显/触屏都不出。
        """
        html = cached_owner_page_html()
        js = static_text('js/nav-sites.js')
        css = static_text('css/nav-sites.css')
        self.assertIn('id="setShowActions"', html)
        self.assertIn('navShowActions', js)
        # 总开关(2026-11-19 用户要求「常驻的这两个按钮支持关闭」)
        self.assertIn('id="setCardActions"', html)
        self.assertIn('navShowCardActions', js)
        self.assertIn(".nav-hub.hide-actions .site-card-box .site-edit", css)
        # 迁移:旧 edit/delete 键任一为 1 → 新键 1,旧键清掉
        self.assertIn("window.navStorageGet('navShowEdit')", js)
        self.assertIn("localStorage.removeItem('navShowEdit')", js)
        self.assertIn("localStorage.removeItem('navShowDelete')", js)
        # CSS:悬停露出 + 常显常驻两条规则都在
        self.assertIn('.site-card-box:hover .site-edit', css)
        self.assertIn('.nav-hub.show-actions .site-card-box .site-edit', css)
        # 旧 hub 类不再被样式引用
        self.assertNotIn('show-edit', css)
        self.assertNotIn('show-delete', css)

    def test_quick_menu_sections_and_theme_merged(self):
        """契约:快捷设置按 外观/排列/显隐 分区;皮肤并入外观;顶栏不再有独立调色板入口。"""
        html = cached_owner_page_html()
        css = static_text('css/nav-sites.css')
        theme_js = static_text('js/theme.js')
        # 三个分区标题都在同一个下拉里
        for label in ('外观', '排列', '显隐'):
            self.assertIn(label, html)
        # 皮肤按钮在快捷设置内(不再有独立下拉)
        quick = html.split('id="navQuickSettingsMenu"', 1)[1].split('id="navOpenAllSettings"', 1)[0]
        self.assertIn('id="navThemeMenu"', quick)
        self.assertIn('data-nav-theme="aurora"', quick)
        # 2026-12-18 快捷下拉瘦身:背景特效/分栏细节/布局预设移回完整设置
        self.assertNotIn('id="navFxToggle"', quick)
        self.assertNotIn('id="navQuickColsBlock"', quick)
        self.assertNotIn('id="navPresetQuickGroup"', quick)
        self.assertNotIn('id="navThemeToggle"', html)
        # 皮肤按钮是 .btn 网格,不再是 dropdown-item / .show 规则
        self.assertIn('.nav-quick-theme-grid {', css)
        self.assertIn('grid-template-columns: repeat(3, minmax(0, 1fr))', css)
        self.assertNotIn('#navThemeMenu.show', css)
        # theme.js 按 [data-nav-theme] 选中,不再依赖 .dropdown-item
        self.assertIn("$('#navThemeMenu').on('click', '[data-nav-theme]'", theme_js)
        self.assertIn("$('#navThemeMenu [data-nav-theme]')", theme_js)

    def test_wallpaper_mode_locks_ineffective_appearance_controls(self):
        """契约:图片壁纸盖住主题底色/特效层时,明暗/皮肤/特效要禁用并压灰,清壁纸后解锁。"""
        html = cached_owner_page_html()
        theme_js = static_text('js/theme.js')
        css = static_text('css/nav-sites.css')
        for ident in ('navWallLockHintFull',):
            self.assertIn(f'id="{ident}"', html)
        self.assertNotIn('id="navWallLockHintQuick"', html)
        self.assertIn('function navApplyWallLocks()', theme_js)
        self.assertIn("document.body.dataset.navWall === '1'", theme_js)
        self.assertIn("$('#navColorModeGroup, #navThemeMenu, #navThemeGroup')", theme_js)
        self.assertIn("prop('disabled', locked)", theme_js)
        self.assertIn('navApplyWallLocks();', theme_js)
        self.assertIn('.nav-wall-locked', css)
        # 「清除壁纸」抽成 navClearWallpaper(对外 window.navClearWallpaper),
        # 必须连 Bing/随机图源一起清(removeItem navBgSource),否则壁纸和置灰锁退不出去;
        # 清完走 navApplyTheme 重跑 navApplyWallLocks:解除 body[data-nav-wall] 锁,
        # 明暗/皮肤/特效控件恢复可用(locked=false 分支恢复 disabled/aria-disabled)。
        self.assertIn('function navClearWallpaper()', theme_js)
        clear_fn = theme_js.split('function navClearWallpaper()', 1)[1].split('window.navClearWallpaper', 1)[0]
        self.assertIn("removeItem('navBgSource')", clear_fn)
        self.assertIn('navApplyTheme(', clear_fn)
        self.assertIn('delete document.body.dataset.navWall', theme_js)
        self.assertIn("navApplyWallLocks();", theme_js)
        self.assertIn(".attr('aria-disabled', locked ? 'true' : 'false')", theme_js)

    def test_toc_settings_owns_visibility(self):
        """契约:目录显隐主开关在目录齿轮里,快捷设置留一个同步入口;抽屉里不再重复一份。"""
        html = cached_owner_page_html()
        js = static_text('js/nav-sites.js')
        toc_menu = html.split('id="tocSettingsMenu"', 1)[1].split('id="tocStyleGroup"', 1)[0]
        self.assertIn('id="setShowToc"', toc_menu)
        self.assertIn('id="navQuickShowToc"', html)
        # 抽屉的逐项微调里没有第三个开关
        drawer = html.split('id="setFineTune"', 1)[1].split('id="setShowHealth"', 1)[0]
        self.assertNotIn('id="setShowToc"', drawer)
        # 两个入口同键同步
        self.assertIn("#setShowToc, #navQuickShowToc", js)
        self.assertIn("$('#setShowToc, #navQuickShowToc').prop('checked'", js)

    def test_weather_chip_switches_sync(self):
        """2026-12-18 P21:搜索框右侧天气胶囊在全部设置与快捷设置各有一个同键开关,默认开。"""
        html = cached_owner_page_html()
        js = static_text('js/nav-sites.js')
        self.assertIn('id="setShowWeather"', html)
        self.assertIn('id="navQuickShowWeather"', html)
        self.assertIn("$('#setShowWeather, #navQuickShowWeather').prop('checked'", js)
        self.assertIn("window.navStorageGet('navShowWeather') !== '0'", js)
        self.assertIn("document.body.classList.toggle('nav-hide-wxchip', !showWeatherOn)", js)
        self.assertIn('window.navWxChipApply', js)

    def test_quick_menu_and_drawer_split(self):
        """契约:齿轮只留高频三组(明暗/布局/界面模式)加「全部设置」入口,
        完整面板——主题皮肤/壁纸/分类排序/内置站点维护——收进右侧 offcanvas 抽屉。"""
        html = cached_owner_page_html()
        # 快捷下拉
        self.assertIn('id="navQuickSettingsMenu"', html)
        # 2026-11-24:明暗三档(自动/浅/深)压成一档「跟随系统」——深色需求交给「极光」皮肤
        # (aurora 是唯一常驻深色;ink 是宣纸米白,study 只在 dark 下才转深)。
        # 老值 dark/light 迁移到对应皮肤再记 auto(迁移脚本必须早于首帧 apply)。
        self.assertIn('id="setColorModeAuto"', html)
        self.assertIn('跟随系统明暗', html)
        self.assertNotIn('data-nav-color-mode="light"', html)
        self.assertNotIn('data-nav-color-mode="dark"', html)
        self.assertIn("localStorage.setItem('navTheme', 'aurora')", html)
        self.assertIn("return v === 'manual' ? 'manual' : 'auto'", html)
        self.assertIn('id="navQuickLayoutGroup"', html)
        self.assertIn('id="navQuickUiModeGroup"', html)
        # 全部设置入口 -> 抽屉
        self.assertIn('id="navOpenAllSettings"', html)
        self.assertIn('offcanvas offcanvas-end" tabindex="-1" id="navSettingsMenu"', html)
        # 2026-12-16:抽屉为 4 个 tab(外观 / 布局 / 快捷键 / 维护);效果与桌宠并入外观
        self.assertEqual(4, html.count('data-bs-target="#setTab'))
        self.assertIn('id="setNavFx"', html)
        self.assertIn('id="setTabContent"', html)
        self.assertNotIn('id="setTabBuiltin"', html)
        self.assertIn('id="setTabSort"', html)
        self.assertIn('id="navResetBtn"', html)
        self.assertNotIn('id="setTabWall"', html)  # 壁纸并入「外观」页签(2026-11-18)
        # 2026-11-18 重组契约:壁纸/卡片布局/图标本地化 各归其 tab
        view_seg = html.split('id="setTabView"', 1)[1].split('id="setTabContent"', 1)[0]
        self.assertIn('nav-set-h">壁纸', view_seg)
        self.assertIn('nav-set-h">主题皮肤', view_seg)
        self.assertNotIn('id="navLayoutGroup"', view_seg)          # 卡片布局迁去「布局」
        content_seg = html.split('id="setTabContent"', 1)[1].split('id="setTabSort"', 1)[0]
        self.assertIn('id="navLayoutGroup"', content_seg)
        self.assertNotIn('nav-set-h">壁纸', content_seg)          # 壁纸不再在布局页
        sort_seg = html.split('id="setTabSort"', 1)[1]
        self.assertIn('id="navFavLocalBtn"', sort_seg)             # 图标本地化归「维护」
        self.assertIn('nav-set-h">图标资产', sort_seg)
        self.assertIn('id="navWallMaskR"', html)
        self.assertIn('id="catOrderList"', html)
        # 抽屉靠 .offcanvas-body 自己滚,原来内层的 58vh 双滚动已去掉
        self.assertNotIn('58vh', html)

    def test_wall_tab_is_restored(self):
        """契约:上次所在 tab 的白名单只含真实页签,旧的 fx 值要能安全回落。"""
        js = static_text('js/nav-sites.js')
        self.assertIn("'view', 'content', 'keys', 'sort'", js)
        self.assertNotIn("'view', 'content', 'fx', 'sort'", js)

    def test_shim_fires_shown_bs_tab_the_page_listens_for(self):
        """契约:独立壳的垫片必须发 shown.bs.tab——页面记「上次所在 tab」只听这个事件。

        2026-10-12 实测不合格:Tab 只派发 click、从不发事件,navSetTab 永远 null。
        两边分开断言,任何一侧被改回去都会红。
        """
        here = os.path.dirname(os.path.abspath(__file__))
        shim = open(os.path.join(here, 'static', 'bootstrap-shim.js'), encoding='utf-8').read()
        # 2026-11-07 脚本外置:监听代码在 static/js/nav-sites.js 里
        tpl = open(os.path.join(here, 'static', 'js', 'nav-sites.js'), encoding='utf-8').read()
        self.assertIn("uiFire(toggle, 'shown.bs.tab')", shim)
        self.assertIn("on('shown.bs.tab'", tpl)


class NavHotkeySettingsTests(TestCase):
    """设置 → 快捷键(2026-12-16):页签、注册表、各脚本接入点、游客端不显示主人登录。"""

    def test_keys_tab_present_on_both_ends(self):
        for name, html in (('nav_sites', cached_owner_page_html()),
                           ('nav_guest', cached_guest_page_html())):
            for frag in ('id="tabBtn-keys"', 'data-bs-target="#setTabKeys"', 'id="setTabKeys"',
                         'id="navHotkeysMaster"', 'id="navHotkeyList"', 'id="navHotkeyFixed"',
                         'id="navHotkeysReset"', 'js/nav-hotkeys.js'):
                self.assertIn(frag, html, name + ' ' + frag)

    def test_hotkeys_script_loads_before_consumers(self):
        html = cached_owner_page_html()
        def script_pos(name):
            return re.search(r'<script[^>]+src="[^"]*js/' + re.escape(name) + r'(\?|")', html).start()
        self.assertLess(script_pos('nav-hotkeys.js'), script_pos('nav-sites.js'))
        self.assertLess(script_pos('nav-hotkeys.js'), script_pos('stars-filter.js'))

    def test_guest_has_no_owner_login_row(self):
        # 访客端快捷键列表不出现「唤起主人登录」:注册表与页签里都不含对应文案
        hk = static_text('js/nav-hotkeys.js')
        self.assertNotIn('主人登录', hk)
        self.assertNotIn('ownerLogin', hk)
        self.assertNotIn('navGuestLoginBtn', hk)
        html = cached_guest_page_html()
        pane = html.split('id="setTabKeys"', 1)[1].split('id="setTabSort"', 1)[0]
        self.assertNotIn('主人登录', pane)
        self.assertNotIn('Ctrl/Cmd+Shift+L', pane)

    def test_registry_and_consumers_wired(self):
        hk = static_text('js/nav-hotkeys.js')
        for frag in ('window.navHotkeys', "LS_KEY = 'navHotkeys'", "command: 'mod+k'", "focusSearch: '/'",
                     "searchTriple: 'shift+enter'", "openRecent: 'alt+1-9'", "catJump: '1-9'",
                     "cardPick: 'a-z'", 'REBINDABLE = { command: 1, focusSearch: 1 }',
                     "document.addEventListener('DOMContentLoaded', initUI)"):
            self.assertIn(frag, hk, frag)
        sf = static_text('js/stars-filter.js')
        for frag in ("hk.match('command', e)", "hk.match('focusSearch', e)",
                     "navHotkeys.enabled('openRecent')", "navHotkeys.enabled('catJump')",
                     "navHotkeys.enabled('cardPick')"):
            self.assertIn(frag, sf, frag)
        ns = static_text('js/nav-sites.js')
        for frag in ("window.navHotkeys.match('focusSearch', e)", "window.navHotkeys.match('searchTriple', e)"):
            self.assertIn(frag, ns, frag)
        cmd = static_text('js/nav-cmd.js')
        for frag in ("hk.match('command', e)", 'nav:hotkeys-changed', 'syncKeyHint'):
            self.assertIn(frag, cmd, frag)

    def test_keys_tab_uses_card_grid_and_css(self):
        html = cached_owner_page_html()
        seg = html.split('id="setTabKeys"', 1)[1].split('id="setTabSort"', 1)[0]
        self.assertIn('nav-set-grid', seg)
        self.assertEqual(2, seg.count('nav-set-card"'))
        css = static_text('css/nav-sites.css')
        for frag in ('.nav-hk-row', '.nav-hk-kbd', '.nav-hk-key--btn.is-listening', '.nav-hk-switch'):
            self.assertIn(frag, css, frag)
        # 2026-12-18 设置卡片合并后:16 段 nav-set-h(卡片标题用 nav-set-card-h)
        self.assertEqual(16, html.count('class="nav-set-h"'))

    def test_i18n_entries(self):
        i18n = static_text('js/nav-i18n.js')
        for frag in ("'快捷键': 'Shortcuts'", "'启用键盘快捷键'", "'恢复默认快捷键'", "'已改键：{key}'"):
            self.assertIn(frag, i18n, frag)


class NavLayoutDepSettingsTests(TestCase):
    """只对特定布局生效的设置项,在不适用的布局下直接隐藏(2026-10-25 用户拍板:
    选了没反应像坏了,不如藏掉)——布局细节四下拉仅大图标;详细网址开关极简布局无效。"""

    def test_icon_extras_block_and_sync_function_rendered(self):
        html = cached_owner_page_html()
        js = static_text('js/nav-sites.js')
        self.assertEqual(1, html.count('id="setIconBlock"'))
        self.assertIn('navSyncLayoutDeps', js)
        # 同步逻辑确实挂在布局切换上(applyNavLayout 调用)
        self.assertIn('navSyncLayoutDeps(v);', js)

    def test_url_switch_hidden_in_min_layout_only(self):
        """极简布局 CSS 写死隐藏 site-url,开关无效 → 极简时藏;其他布局仍显示。"""
        self.assertIn("layout === 'min'", static_text('js/nav-sites.js'))


class NavTopbarHelpTests(TestCase):
    """搜索框旁的 `?`:曾并排挂着两个几乎重复的快捷键说明(文字还不同步)。

    2026-11-13 起只剩页面中央一个超级搜索框,那一个 `?` 搬到了框内右侧,
    顶栏不再有第二个搜索框,也就不会再有第二份说明。
    """

    def test_search_box_keeps_symmetric_without_help_icon(self):
        """2026-11-14:胶囊里那个 ? 已删除(左右不对称,且挤压输入宽度)。

        快捷键不再写在页面上,改由占位符 + 键盘实现承担,这里反过来钉住"别再塞回去"。
        """
        html = cached_owner_page_html()
        start = html.index('id="navWebSearch"')
        box = html[start:start + 4000]
        box = box[:box.index('</form>')]
        self.assertEqual(0, box.count('nav-help'), '搜索胶囊里不该再有 ? 图标')
        # 2026-12-21 手机输入法没有 Enter 键，占位符改成中文「回车搜全网」
        self.assertIn('回车搜全网', box)
        # 快捷键仍然可用,只是不写在框里(Ctrl+K 的实现在 stars-filter.js)
        self.assertIn("e.ctrlKey || e.metaKey", static_text('js/stars-filter.js'))
        self.assertIn('ArrowDown', static_text('js/nav-search.js'))

    def test_topbar_has_no_second_search_box(self):
        """顶栏那个过滤框已并入中央搜索框,只留一个 hidden 取值节点。"""
        html = cached_owner_page_html()
        head = html[html.index('class="nav-topbar"'):html.index('id="navQuickRow"')]
        self.assertIn('id="navSearch"', head)     # 过滤管道的取值落点还在
        self.assertIn('type="hidden"', head)
        self.assertNotIn('nav-find', head)        # 但不再是可见输入框
        self.assertNotIn('nav-find', static_text('css/nav-sites.css'))

    def test_topbar_floats_at_top_and_turns_glassy_on_scroll(self):
        """2026-12-18:首屏顶栏去掉通栏底条(左右悬浮胶囊),滚动后才切毛玻璃底栏。"""
        css = static_text('css/nav-sites.css')
        js = static_text('js/nav-sites.js')
        for frag in ('navTopbarStuckWatch', "classList.toggle('is-stuck'"):
            self.assertIn(frag, js, frag)
        for frag in ('.nav-topbar.is-stuck',
                     'body[data-nav-wall="1"] .nav-topbar:not(.is-stuck) .nav-bar-stat',
                     '#navQuickRow.mb-4 { margin-bottom: .75rem !important; }',
                     'main.nav-container { padding-top: .65rem !important; }'):
            self.assertIn(frag, css, frag)

    def test_superseded_second_wording_is_gone(self):
        """被合并掉的那半句措辞(「聚焦全网搜索框」)不该再出现在页面上。"""
        self.assertNotIn('聚焦全网搜索框', cached_owner_page_html())
        self.assertNotIn('聚焦全网搜索框', static_text('js/nav-sites.js'))


class NavClockWidgetTests(TestCase):
    """日历 + 自定义倒计时小组件:挂「显示时钟问候」开关,纯前端,服务端只渲染挂载点与管理入口。"""

    def test_page_renders_clock_extra_and_manager(self):
        html = cached_owner_page_html()
        for frag in ('id="navClockExtra"', 'id="navCalBox"', 'id="navCdBox"',
                     'id="navCdManager"', 'id="navCdList"', 'id="navCdTitle"',
                     'id="navCdDate"', 'id="navCdAdd"'):
            self.assertIn(frag, html)

    def test_clock_switch_controls_extra_row(self):
        """时钟开关显隐必须同时管住附加行(日历/倒计时),否则关了时钟它们还挂在那。

        开关本身在主脚本(UI 模式 apply),逐项开关处理器在 theme.js(2026-10-25 第六刀)——两处都要管。"""
        js = static_text('js/nav-sites.js')
        theme_js = _theme_js()
        self.assertIn("$('#navClockExtra').toggleClass('d-none', !on)", js)
        self.assertIn("$('#navClockExtra').toggleClass('d-none', !this.checked)", theme_js)
        self.assertIn("$('#navClockExtra').toggleClass('d-none', !showClockOn)", theme_js)
        self.assertIn('if (window.navTickClock) navTickClock()', js)   # 主脚本经 window 调 theme.js

    def test_calendar_uses_local_date_not_utc(self):
        """日历必须用本地时间(AGENTS.md UTC 坑):navRenderCal 里不许出现 toISOString。"""
        theme_js = _theme_js()
        cal = theme_js[theme_js.index('function navRenderCal'):]
        cal = cal[:cal.index('const navCdKey')]
        self.assertNotIn('toISOString', cal)
        self.assertIn('getFullYear', cal)
        self.assertIn('今年第', cal)

    def test_countdown_storage_key_and_labels(self):
        theme_js = _theme_js()
        self.assertIn("'navCountdowns'", theme_js)
        self.assertIn('就是今天', theme_js)
        self.assertIn('已到期', theme_js)


class NavModalUxTests(TestCase):
    """弹窗体验轮(2026-10-25,ui-polish):可拖拽/缩放/动画;JSON 导入先预览;
    书签预览可勾选;上传工具回填;测活只看打不开;AI 找网站不再内嵌接口设置。"""

    def test_template_marks(self):
        html = cached_owner_page_html()
        js = static_text('js/nav-sites.js')
        # A/B:JSON 导入预览 + 勾选(JS 在 import-export.js,弹窗壳在页面)
        ie_js = _ie_js()
        self.assertIn('navJsonPreview', ie_js)
        self.assertIn('bmExcluded', ie_js)
        self.assertIn('id="bmModalTitle"', html)
        # C:上传工具回填
        self.assertIn("$('#toolFile').on('change'", js)
        # D:只看打不开(开关在页面,行标记逻辑在 linktest.js)
        self.assertIn('id="ltFailOnly"', html)
        self.assertIn('data-lt-ok', _lt_js())
        # E:AI 找网站内嵌接口设置已删(输入框/保存函数都不该再有)
        self.assertNotIn('id="navAiBase"', html)
        self.assertNotIn('navAiSaveConfig', html)
        # 2026-10-29:接口配置只留顶栏「AI 接口」一处,AI 找网站弹窗里连状态/入口也不再重复
        self.assertIn('data-on-click="petAiOpen"', html)      # 顶栏全局入口仍在(改为委托)
        self.assertNotIn('id="navAiStatus"', html)
        self.assertNotIn('去配置', html)
        island = re.search(r'<script id="navAiUrls" type="application/json">(.*?)</script>',
                           html, re.S)
        self.assertIsNotNone(island)
        # 2026-12-02:分类模型搬到 AI 找网站后,这里要读配置和模型列表;
        # 但接口地址/Key 的输入与保存仍只在顶栏「AI 接口」一处。
        self.assertIn('/api/nav/ai/config/', island.group(1))
        self.assertIn('config', _json.loads(island.group(1)))
        self.assertIn('models', _json.loads(island.group(1)))

    def test_shim_movable_and_animation(self):
        import os as _os
        shim = open(_os.path.join(_os.path.dirname(_os.path.abspath(__file__)),
                                  'static', 'bootstrap-shim.js'), encoding='utf-8').read()
        self.assertIn('uiMakeMovable', shim)      # 拖拽 + 缩放
        self.assertIn('uiModalIn', shim)          # 入场动画
        self.assertIn('prefers-reduced-motion', shim)   # 减少动态退化

    def test_modal_move_handles_dynamic_modals_and_guest_ai_resize(self):
        """2026-12-18:动态弹窗(访客端大量首次打开才创建)也要挂触摸拖拽/缩放角;
        访客 AI 找网站/分类弹窗与主人同名弹窗一样只移动不缩放。"""
        move = static_text('js/nav-modal-move.js')
        self.assertIn("document.addEventListener('shown.bs.modal'", move)
        self.assertIn('function mountModal', move)
        self.assertIn("querySelectorAll('.modal.show')", move)
        css = static_text('css/nav-sites.css')
        for sel in ('#navGuestAiModal .modal-dialog', '#navGuestAiClassifyModal .modal-dialog'):
            self.assertIn(sel, css)
        js = static_text('js/nav-guest-manage.js')
        self.assertNotIn("editModal.setAttribute('data-no-resize'", js)
        self.assertNotIn("toolModal.setAttribute('data-no-resize'", js)

    def test_modal_width_is_not_blown_up(self):
        """2026-10-29 用户实测「AI 接口弹窗铺满整屏」:
        兼容层里 .modal-dialog 是 w-auto,宽度只由 max-width 约束;垫片必须先量出上限
        落成显式宽度、再放开 max-width,否则 width:auto 会铺满。modal-sm 也补回 300px。"""
        import os as _os
        shim = open(_os.path.join(_os.path.dirname(_os.path.abspath(__file__)),
                                  'static', 'bootstrap-shim.js'), encoding='utf-8').read()
        self.assertLess(shim.index('getComputedStyle(dialog).maxWidth'),
                        shim.index("dialog.style.maxWidth = 'none'"))
        self.assertIn('_uiBaseWidth', shim)              # 双击复位要能回到原尺寸
        self.assertIn('calc(100vw - 2rem)', shim)        # 窄屏随视口收窄
        self.assertIn('.modal-dialog.modal-sm', _css('css/tailwind.gen.css'))    # 小弹窗(图标选择等)回到 Bootstrap 口径


class NavMaintenanceTests(TestCase):
    """保养页(2026-10-30 由「健康总览」升级):体检 + 使用两轴,纯前端零后端。
    分档逻辑是 health.js 里的纯函数 navMaintenanceBuckets,已用 Node 探针单独验过
    (坏站只进 broken、不重复出现在使用/体检档,空输入与缺字段不炸);这里锁页面与脚本契约。"""

    def test_page_marks(self):
        html = cached_owner_page_html()
        css = static_text('css/nav-sites.css')
        self.assertIn('id="navHealthTabBtn"', html)
        self.assertIn('<i class="fas fa-stethoscope me-1"></i>保养', html)
        self.assertNotIn('🩺 健康总览', html)
        for frag in ('data-created=', 'data-cat='):
            self.assertIn(frag, html, frag)
        for frag in ('.mp-row', '.mp-name', '.mp-ops'):
            self.assertIn(frag, css, frag)
        # 卡片真的带秒级收录时间(不是空属性)
        self.assertRegex(html, r'data-created="\d+"')
        # 抽屉仍只有三个页签:保养是升级健康总览,不是另开第四页
        self.assertEqual(html.count('id="navBasketTabBtn"') + html.count('id="navHealthTabBtn"') +
                         html.count('id="navHygieneTabBtn"'), 3)

    def test_health_js_maintenance_contract(self):
        js = _health_js()
        for frag in ('navMaintenanceBuckets', 'window.navMaintenanceBuckets',
                     'SLEEP_DAYS = 90', 'NEW_DAYS = 30', 'CHECK_STALE_DAYS',
                     "window.navLsGet ? window.navLsGet('navRecent')",
                     '从没记录到点击', '判断不了', '点「修」',
                     'mpEntries', 'mpSection', 'mpOpen', 'mpStarBtn', 'mpFix',
                     "this.getAttribute('data-created')", "this.getAttribute('data-cat')",
                     "this.getAttribute('data-clicks')", '.site-check-bad',
                     'basketUrls[it.url] = 1', 'window.navTouchRecent(en.url)',
                     "const $cardStar = $(en.el).find('.site-star')",
                     "$cardStar.trigger('click')"):
            self.assertIn(frag, js, frag)
        # 旧的"只按体检分三档、超出 10 条略过"实现已经不在
        self.assertNotIn("section('💤 从未体检'", js)
        self.assertNotIn('…其余 ', js)


class SkinJsonShareTests(TestCase):
    """自定义皮肤 JSON 复制/粘贴导入(2026-12-18):搬浏览器或发给朋友不用手抄 CSS。"""

    def test_template_has_skin_share_controls(self):
        html = cached_owner_page_html()
        for bid in ('navCustomSkinCopy', 'navCustomSkinPaste', 'navCustomSkinPasteBox',
                    'navCustomSkinJsonInput', 'navCustomSkinImportBtn', 'navCustomSkinPasteCancel'):
            self.assertEqual(1, html.count('id="%s"' % bid), bid)
        self.assertIn('复制皮肤 JSON', html)
        self.assertIn('粘贴 JSON 导入', html)

    def test_theme_js_copies_and_sanitizes_imported_skin(self):
        js = _theme_js()
        for tok in ('pinsflora-skin', 'customSkinPayload', 'parseCustomSkin', 'sanitizeSkinCss',
                    'applyCustomSkinText', 'navigator.clipboard.readText',
                    'navigator.clipboard.writeText', "replace(/@import", "replace(/url"):
            self.assertIn(tok, js, tok)
        self.assertIn('20000', js)   # CSS 长度上限,防止把整包备份硬塞进 localStorage
        self.assertIn('#navCustomSkinCopy', js)
        self.assertIn('#navCustomSkinPasteCancel', js)

    def test_skin_share_copy_is_translated(self):
        text = (NAV_DIR / 'static' / 'js' / 'nav-i18n.js').read_text(encoding='utf-8')
        for key in ('复制皮肤 JSON', '粘贴 JSON 导入', '把皮肤 JSON 粘贴到这里',
                    '已复制皮肤 JSON', '皮肤 JSON 解析失败',
                    '已导入皮肤(已去掉 @import / url())', '已导入皮肤'):
            self.assertIn(key, text, 'nav-i18n.js 缺少词条: ' + key)


class ExtensionRegistryTests(SimpleTestCase):
    """懒加载模块的极简注册口:命令面板加命令、卡片菜单加动作,不改内置数组/分支。"""

    def test_command_palette_register_api(self):
        js = static_text('js/nav-cmd.js')
        for tok in ('registerCommand', 'unregisterCommand', 'window.navCmdPal',
                    'registered.push', 'builtinCommands()', 'c.when()'):
            self.assertIn(tok, js, tok)
        self.assertIn('function builtinCommands()', js)

    def test_card_menu_register_api(self):
        js = static_text('js/card-menu.js')
        for tok in ('registerAction', 'unregisterAction', 'window.navCardMenu',
                    'BUILTIN_ACTS', "act.indexOf('ext:') === 0", 'registeredActions.push'):
            self.assertIn(tok, js, tok)


class NavThemePolishTests(TestCase):
    """主题美化轮(2026-10-26):纸质 2.0 / 极光海洋 accent 贯通 / 全局微交互 / 新增书房。"""

    def test_theme_marks(self):
        html = cached_owner_page_html()
        css = static_text('css/nav-sites.css')
        # A:纸质 2.0(印章褐 accent + 纸边硬阴影)。2026-11-10 设计系统轮:纸边硬影保留,
        #   叠加一层极淡环境影把卡片从底色里浮起来,取 0.16 那版
        self.assertIn('--nav-accent: #a06a3c', css)
        self.assertIn('1px 2px 0 rgba(140, 120, 80, .16)', css)
        # B:极光青 accent 贯通(海洋已退役,2026-11-18)
        self.assertIn('--nav-accent: #14b8a6', css)
        self.assertIn('rgba(45, 255, 196, .55)', css)
        # C:全局悬停浮起 + 减少动态豁免 + 标题色条(墨/杂志/书房豁免)
        self.assertIn('body[data-nav-theme] .site-card:hover { transform: translateY(-1px); }', css)
        self.assertIn('body[data-nav-theme] .site-card:hover { transform: none; }', css)
        self.assertIn('body:not([data-nav-theme="ink"]):not([data-nav-theme="study"]) .nav-hub .nav-cat-title', css)
        # D:书房主题 + 两个菜单入口(快捷设置「外观」并入皮肤后是两处按钮)
        self.assertIn('data-nav-theme="study"', html)
        self.assertIn('墨绿书房', html)
        self.assertEqual(2, html.count('data-nav-theme="study" title='))   # 快捷设置 + 设置面板


class NavWallpaperColorTests(SimpleTestCase):
    """Bing 壁纸下的配色(2026-12-16):按图取色 / 自动主题色对比度 / 悬空控件底衬。"""

    def test_bing_palette_key_and_auto_accent_guard(self):
        theme = _theme_js()
        # 必应取色走带图址指纹的同源代理,换图(隔天换壁纸)后色板缓存键跟着换
        self.assertIn('function navBgFingerprint', theme)
        self.assertIn("THEME_URLS.bingRaw + '?v=' + navBgFingerprint(bgSource.url)", theme)
        # 自动跟随不再直接吃出现最多的颜色,先过白字对比度(≥4.5)兜底
        self.assertIn('function navPickAccent', theme)
        self.assertIn('const picked = navPickAccent(hexes);', theme)
        self.assertIn('>= 4.5', theme)

    def test_dark_accent_lift_and_skin_override(self):
        js = static_text('js/nav-sites.js')
        # navIsDark 同时读 html 与 body:极光皮的 data-bs-theme=dark 挂在 body 上
        self.assertIn("const body = document.body && document.body.getAttribute('data-bs-theme');", js)
        # 暗色下任意自定义色按亮度补白,不再固定混 78% 白冲成近白
        self.assertIn('function navLiftForDark', js)
        self.assertIn('return paired || navLiftForDark(v);', js)
        # 主题色同时写到 :root 与 body,压过纸/墨/极光/书房/自定义皮在 body 上的默认 --nav-accent
        self.assertIn('[document.documentElement, document.body].forEach', js)

    def test_wallpaper_readability_backdrops(self):
        css = static_text('css/nav-sites.css')
        self.assertIn('body[data-nav-wall="1"] #navViewBar .nav-view-btn:not(.active):not(.btn-primary)', css)
        self.assertIn('body[data-nav-wall="1"] #toolsSection:has(#toolsEmpty:not(.d-none)) #toolsEmpty', css)
        self.assertNotIn('#navCrumb', css)


class NavStaticVersionTests(SimpleTestCase):
    """静态引用必须带 `?v={{ static_version }}`(2026-11-10 补的守卫)。

    铁律是「改完 JS/CSS 普通刷新即生效」,靠的就是这个后缀;漏掉的文件会一直吃旧缓存,
    表现为「改了没反应」。2026-11-10 体检时 nav 模板里有 9 处漏了 —— 其中 `js/theme.js`
    恰好是当天刚改过的那个,最该刷新的反而没刷新;顺手全项目扫了一遍,宿主 `searchapp`
    的外壳(themes/app-shell/css 与 themes/prompt_handoff/reveal_feedback/ui_feedback)
    和三个线索页共用的 `lead-pages.css` 同样漏了,一并补齐,守卫也一起覆盖这两个目录。

    vendor(字体图标 / jQuery)属「装进来就不改」的第三方件:
    它们不参与版本号,否则改一行自家 CSS 就会让 350KB 的 vendor 文件跟着失效重下。
    (浏览器版 Tailwind 运行时 2026-11-12 已删除,换成预编译的 `css/tailwind.gen.css`,
     它算自家产物、照常带版本号,所以豁免表里不再留它。)
    """

    EXEMPT = ('vendor/',)
    TEMPLATES = os.path.join(os.path.dirname(__file__), 'templates', 'nav')
    # 同一套规矩也适用于宿主的 searchapp 模板(2026-11-10 一起补的;外壳 css/js 也漏过)
    TEMPLATE_DIRS = (TEMPLATES, os.path.join(os.path.dirname(os.path.dirname(__file__)),
                                             'searchapp', 'templates', 'searchapp'))

    def _template_files(self):
        found = []
        for base in self.TEMPLATE_DIRS:
            for root, _dirs, files in os.walk(base):
                for name in files:
                    if name.endswith('.html'):
                        found.append(os.path.join(root, name))
        self.assertTrue(found, '没找到模板,路径常量是不是又漂了')
        return found

    def test_every_editable_static_ref_carries_version(self):
        pattern = re.compile(r"\{%\s*static\s+'([^']+)'\s*%\}(?P<suffix>\?v=\{\{\s*static_version\s*\}\})?")
        missing = []
        for path in self._template_files():
            with open(path, encoding='utf-8') as fh:
                text = fh.read()
            for m in pattern.finditer(text):
                ref = m.group(1)
                if not ref.endswith(('.js', '.css')):
                    continue                       # 图片/字体/地图 JSON 走的是别处的构建产物
                if ref.startswith(self.EXEMPT) or ref in self.EXEMPT:
                    continue
                if not m.group('suffix'):
                    missing.append('%s -> %s' % (os.path.relpath(path, os.path.dirname(os.path.dirname(__file__))), ref))
        self.assertEqual([], missing, '这些静态引用漏了 ?v=,浏览器会一直吃旧缓存:\n' + '\n'.join(missing))

    def test_static_version_is_used_on_the_three_entry_scripts(self):
        """最容易忘的四个入口显式点名:漏了它们,整页交互全用旧代码。"""
        # 注意:断言字符串里有 `{%` / `%}`,不能用 `%` 或 `.format()` 拼接(会把 `%}` 当格式符)
        with open(os.path.join(self.TEMPLATES, 'nav_sites.html'), encoding='utf-8') as fh:
            text = fh.read()
        for ref in ('css/nav-sites.css', 'js/nav-sites.js', 'js/stars-filter.js'):
            self.assertIn("{% static '" + ref + "' %}?v={{ static_version }}", text, ref)
        # pet.js 2026-12-05 起改为按需注入:名字列表顺序即加载顺序,URL 由 base + v 拼,
        # 版本串仍然带着(否则换版后旧桌宠代码会被浏览器缓存住)。
        self.assertIn("['calendar-converter', 'china-cities', 'pet-core', 'pet-wxchip', 'pet']", text)
        self.assertIn("names[i] + '.js' + v", text)
        self.assertIn("?v={{ static_version }}", text)

    def test_vercel_sets_immutable_cache_on_static(self):
        """静态资源靠 `?v=` 换号,所以可以长缓存:复访直接读本地,不再发 61 个请求。
        换了文件名却不换 v 的场景不存在(static_version 取 nav/static 最新 mtime)。"""
        import json
        with open(os.path.join(settings.BASE_DIR, 'vercel.json'), encoding='utf-8') as fh:
            cfg = json.load(fh)
        rules = {h['source']: h['headers'] for h in cfg.get('headers', [])}
        self.assertIn('/static/(.*)', rules)
        cache = [h for h in rules['/static/(.*)'] if h['key'] == 'Cache-Control']
        self.assertTrue(cache, '静态资源缺 Cache-Control')
        self.assertIn('immutable', cache[0]['value'])
        self.assertIn('max-age=31536000', cache[0]['value'])

    def test_vercel_builds_tailwind_before_collectstatic(self):
        """产物是提交进仓库的,但改了模板忘了重编译时,新加的原子类在页面上就没有样式。

        2026-12-05: 把编译放进 Vercel 构建阶段兜住这件事。顺序不能反 ——
        先 build:css 再 collectstatic,collectstatic 才会收进新产物。
        """
        import json
        with open(os.path.join(settings.BASE_DIR, 'vercel.json'), encoding='utf-8') as fh:
            cfg = json.load(fh)
        self.assertEqual('bash scripts/vercel_build.sh', cfg.get('buildCommand'))

        path = os.path.join(settings.BASE_DIR, 'scripts', 'vercel_build.sh')
        self.assertTrue(os.path.exists(path), '构建脚本不存在')
        with open(path, encoding='utf-8') as fh:
            script = fh.read()
        self.assertIn('run build:css', script)
        self.assertIn('install --frozen-lockfile', script)
        self.assertLess(
            script.index('run build:css'),
            script.index('collectstatic'),
            'build:css 必须排在 collectstatic 之前',
        )


class NavSettingsLayoutCssTests(SimpleTestCase):
    """设置面板排版契约(2026-12-05):双栏等高、落单通栏、抽屉少两按钮、重复列表限高。"""

    def test_center_grid_is_equal_height_and_odd_last_spans(self):
        css = _css('css/nav-sites.css')
        seg = css[css.index('#navSettingsMenu.nav-set-center .nav-set-grid'):][:400]
        self.assertIn('align-items: stretch', seg)     # 等高:矮卡下方不再拉出锯齿空白
        self.assertIn(':last-child:nth-child(odd)', css)
        self.assertIn('grid-column: 1 / -1', css)      # 奇数张时最后一张占满两列

    def test_drawer_hides_pin_to_top_bottom(self):
        css = _css('css/nav-sites.css')
        for sel in ('#navSettingsMenu:not(.nav-set-center) .site-order-move-top',
                    '#navSettingsMenu:not(.nav-set-center) .site-order-move-bottom'):
            self.assertIn(sel, css)
        self.assertIn('display: none', css[css.index('.site-order-move-bottom'):][:200])

    def test_order_rows_give_name_column_the_rest(self):
        css = _css('css/nav-sites.css')
        seg = css[css.index('#catOrderList li > span:first-child'):][:200]
        self.assertIn('flex: 1 1 auto', seg)

    def test_dup_list_scrolls_independently(self):
        css = _css('css/nav-sites.css')
        seg = css[css.index('#navDupList'):][:200]
        self.assertIn('max-height: 300px', seg)
        self.assertIn('overflow: auto', seg)
        js = (pathlib.Path(settings.BASE_DIR) / 'nav' / 'static' / 'js' / 'health.js').read_text(encoding='utf-8')
        self.assertIn("'<div id=\"navDupList\">'", js)


def _css(rel):
    """读静态 CSS(预编译后,样式断言不能再从页面 HTML 里找)。"""
    return (pathlib.Path(settings.BASE_DIR) / 'nav' / 'static' / rel).read_text(encoding='utf-8')


class NavPageCacheSafetyTests(SimpleTestCase):
    """整页缓存:并发安全锁 + 只存 HTML、不常驻 ORM context;测试运行器默认关闭。"""

    def test_production_cache_drops_context_and_uses_lock(self):
        from django.http import HttpResponse
        from django.test import RequestFactory, override_settings
        from . import page_cache
        page_cache.clear_page_cache()
        self.addCleanup(page_cache.clear_page_cache)
        self.assertTrue(hasattr(page_cache._CACHE_LOCK, 'acquire'))
        req = RequestFactory().get('/nav/')
        with override_settings(NAV_PAGE_CACHE=True), patch.object(
                page_cache, 'render',
                return_value=HttpResponse('<html>cached</html>')) as m_render:
            r1 = page_cache.render_nav_page(req, 'nav/nav_sites.html', context={'groups': []})
            r2 = page_cache.render_nav_page(req, 'nav/nav_sites.html', context={'groups': []})
            self.assertEqual(1, m_render.call_count)
            self.assertEqual(b'<html>cached</html>', r1.content)
            self.assertEqual(r1.content, r2.content)
            self.assertEqual(1, len(page_cache._CACHE))
            self.assertEqual(b'<html>cached</html>', next(iter(page_cache._CACHE.values())))


class NavI18nTests(TestCase):

    def test_default_language_is_chinese(self):
        html = cached_owner_page_html()
        self.assertIn('<html lang="zh-CN"', html)
        self.assertIn('data-nav-lang="zh"', html)

    def test_cookie_switches_page_language(self):
        self.client.cookies['nav_lang'] = 'en'
        html = self.client.get(reverse('nav_sites')).content.decode('utf-8')
        self.assertIn('<html lang="en"', html)
        self.assertIn('data-nav-lang="en"', html)

    def test_language_switch_ui_present(self):
        html = cached_owner_page_html()
        self.assertIn('id="navLangGroup"', html)
        self.assertIn('data-nav-lang="zh"', html)
        self.assertIn('data-nav-lang="en"', html)
        self.assertIn('class="nav-set-h">语言', html)

    def test_query_param_previews_english(self):
        html = self.client.get(reverse('nav_sites') + '?lang=en').content.decode('utf-8')
        self.assertIn('<html lang="en"', html)
        self.assertIn('data-nav-lang="en"', html)

    def test_i18n_infrastructure_is_wired(self):
        codes = [code for code, _name in settings.LANGUAGES]
        self.assertIn('zh-hans', codes)
        self.assertIn('en', codes)
        self.assertEqual('nav_lang', settings.LANGUAGE_COOKIE_NAME)
        self.assertTrue(settings.LOCALE_PATHS)
        self.assertIn('django.middleware.locale.LocaleMiddleware', settings.MIDDLEWARE)

    def test_dictionary_covers_core_ui(self):
        text = (NAV_DIR / 'static' / 'js' / 'nav-i18n.js').read_text(encoding='utf-8')
        for key in ('全部设置', '卡片布局', '卡片密度', '目录与页面', '设置按钮',
                    '语言', '杂志', '极简', '分栏', '常驻侧栏', '抽屉', '展开全部',
                    '一键收藏', '重复站点', '合并重复站点',
                    # 2026-12-18 设置精简 / 快捷下拉瘦身 / 体检篮折叠 / AI 分场景模型
                    '动效与桌宠', '元素显隐', '顺序整理', '分类顺序', '站点顺序',
                    '更多微调', '宠物设置…', '分场景模型（可选）',
                    '全站共用：找网站 · 分类 · 桌宠', '三列卡片 + 简介（默认）', '只留卡片本身',
                    '体检健康', '无异常', '空'):
            self.assertIn(key, text, 'nav-i18n.js 缺少核心词条: ' + key)

    def test_language_script_is_included(self):
        html = cached_owner_page_html()
        self.assertIn('js/nav-i18n.js', html)

    def test_guest_bulk_dynamic_copy_uses_dictionary(self):
        """访客批量条(本机导入区 + 动态弹层)不许再硬编码中文:词条在表里,按钮走 T()。"""
        dict_text = (NAV_DIR / 'static' / 'js' / 'nav-i18n.js').read_text(encoding='utf-8')
        batch_js = (NAV_DIR / 'static' / 'js' / 'nav-guest-batch.js').read_text(encoding='utf-8')
        for key in ('隐藏分组', '恢复默认分组顺序', '已批量删除', '{n} 个书签',
                    '已复制 {n} 条链接', '已移动到 {cat}', '已选 {n} 项'):
            self.assertIn("'" + key + "'", dict_text, '词条缺失: ' + key)
            self.assertIn(key, batch_js, '访客批量模块未使用该文案: ' + key)
        self.assertIn('window.NavI18n.t', batch_js)
        self.assertIn('data-bulk-act="open"', batch_js, '多选判态必须走结构标记,不能依赖中文文案')

        html = cached_guest_page_html()
        # 2026-11-27:条内文案改由 nav-guest-batch.js 画(与主人 #navMsBar 同形),
        # 模板侧只剩进多选的入口与容器。
        for key in ('退出多选', '打开', '已选 {n} 项'):
            self.assertIn("'" + key + "'", dict_text, '词条缺失: ' + key)
        self.assertIn('多选', html, '访客批量入口缺失: 多选')
        guest_local_js = static_text('js/nav-guest-local.js')
        for token in ('data-ngb-enter', 'navBulkBar'):
            self.assertIn(token, guest_local_js, '访客批量入口缺失: ' + token)


class WallPaletteButtonFeedbackTests(SimpleTestCase):
    """2026-12-16:手动点「从壁纸取色」在无壁纸/取不到颜色时必须有提示，不能静默。"""

    def test_manual_extract_force_feedback(self):
        js = _theme_js()
        body = slice_between(js, 'function navExtractAndStore(force) {', '// 遮罩浓度/模糊度/壁纸预览同步')
        self.assertIn("if (force && typeof window.navToast === 'function') window.navToast('还没有壁纸，先设置壁纸再取色');", body)
        self.assertIn("if (force && typeof window.navToast === 'function') window.navToast('这张壁纸取不到颜色，换一张试试');", body)
        self.assertIn('navRenderWallSwatches([]);', body)


class DeepAuditRegressionTests(SimpleTestCase):
    """2026-12-24 深审修复项的静态回归契约：防止极光残留、弹窗关闭/拖拽、异步超时与竞态回退。"""

    def test_theme_root_sync_and_modal_shell(self):
        base = read_text(NAV_DIR / 'templates' / 'nav' / 'base.html')
        for token in ('function syncRoot(mode, theme)', "t === 'aurora' || t === 'ocean'",
                      'window.navSyncRootTheme', 'window.navFreezeThemeTransitions',
                      'if (!window.__navThemeFreezeTimer)'):
            self.assertIn(token, base)
        theme = static_text('js/theme.js')
        self.assertIn('window.navSyncRootTheme()', theme)
        self.assertIn('navFreezeThemeTransitions();', theme)
        shim = static_text('bootstrap-shim.js')
        for token in ('topOpenModal', 'modalOutsideTarget', "dialog.style.position = '';",
                      'nav-confirm-back', "CSS.supports('scrollbar-gutter', 'stable')"):
            self.assertIn(token, shim)

    def test_modal_move_confirm_and_meta_requests(self):
        move = static_text('js/nav-modal-move.js')
        for token in ("el.style.position = 'fixed'", 'lostpointercapture', "window.addEventListener('blur', stop)"):
            self.assertIn(token, move)
        sites = static_text('js/nav-sites.js')
        for token in ('navConfirmStack', 'navConfirmRestoreFocus', 'timeout: 15000',
                      "if (!force && $form.data('metaPendingUrl') === url) return;", 'oldMetaXhr.abort',
                      '识别超时,可手动填写', 'timeout: 10000', '查重超时，保存时仍会校验'):
            self.assertIn(token, sites)
        self.assertIn('body.nav-confirm-open', static_text('css/nav-sites.css'))

    def test_skeleton_drag_and_guest_bulk_regressions(self):
        lazy = static_text('js/nav-lazy.js')
        for token in ('MAX_SKEL_GHOSTS', 'sampleCardHeight', 'grid.style.minHeight'):
            self.assertIn(token, lazy)
        css = static_text('css/nav-sites.css')
        self.assertIn('.nav-hub.nav-preset-portal:not(.lyr-icon):not(.lyr-list) .nav-lazy-skel-grid', css)
        self.assertIn('align-content: start', css)
        pet = static_text('js/pet-core.js')
        for token in ('petDragHold', 'petAbortDragOnLoss', 'window.addEventListener(\'blur\', petAbortDragOnLoss)'):
            self.assertIn(token, pet)
        pet_ai = static_text('js/pet-ai.js')
        for token in ('petBodyTimeout', 'onChatDragLoss', "window.addEventListener('blur', cleanup)",
                      'if (document.hidden) cleanup()'):
            self.assertIn(token, pet_ai)
        sort_js = static_text('js/nav-site-sort.js')
        for token in ('onPointerDragLoss', 'state.dragged.isConnected'):
            self.assertIn(token, sort_js)
        local_js = static_text('js/nav-guest-local.js')
        for token in ('bulkCopy: bulkCopy', 'bulkOpen: bulkOpen', 'ctrl.abort()'):
            self.assertIn(token, local_js)
        batch_js = static_text('js/nav-guest-batch.js')
        for token in ('L.bulkOpen(urls)', 'L.bulkCopy(urls, text)'):
            self.assertIn(token, batch_js)

    def test_request_timeouts_and_misc_regressions(self):
        guest_ai = static_text('js/nav-guest-ai.js')
        for token in ('timeoutErr', '测试全部模型失败', 'catch (err)'):
            self.assertIn(token, guest_ai)
        ie = static_text('js/import-export.js')
        for token in ('bmMetaRunSeq', 'bmAbortMetaXhrs', 'if (closed || isStale()) return;'):
            self.assertIn(token, ie)
        vp = static_text('js/nav-viewport.js')
        for token in ('isEditableFocus', 'Math.abs(scale - 1)'):
            self.assertIn(token, vp)
        self.assertIn('window.bootstrap.Modal.getOrCreateInstance(m).show()', static_text('js/link-ai.js'))
        i18n = static_text('js/nav-i18n.js')
        for key in ('浏览器拦截了弹窗，请允许本站弹出窗口后重试', '另有 {m} 个被浏览器拦截'):
            self.assertIn(key, i18n)

    def test_followup_audit_20261226_timeouts_and_drag_cleanup(self):
        """2026-12-26 复审修复项:关闭/让位清理拖拽、超时兜底、重试与竞态收尾。"""
        modal_move = static_text('js/nav-modal-move.js')
        for token in ('Math.abs(e.clientX - sx) <= 3', 'trackPinned(el)', 'clampAllPinned',
                      "e.pointerType === 'mouse' && e.button !== 0",
                      'if (m.__navMoveMounted) {', 'var fitsViewport = r.height <= window.innerHeight - 2 * EDGE;'):
            self.assertIn(token, modal_move)
        pet_ai = static_text('js/pet-ai.js')
        for token in ('petChatDragAbort', 'petChatGripAbort', "head.addEventListener('lostpointercapture'",
                      "grip.addEventListener('lostpointercapture', up)", 'if (done || (pid != null',
                      'if (petChatDragAbort) petChatDragAbort();', 'if (petChatGripAbort) petChatGripAbort();'):
            self.assertIn(token, pet_ai)
        pet_core = static_text('js/pet-core.js')
        for token in ("petSetModal.setAttribute('data-no-resize', '1')", "grip.addEventListener('lostpointercapture', up)",
                      "petSetModal.addEventListener('hide.bs.modal'"):
            self.assertIn(token, pet_core)
        self.assertIn("el.addEventListener('lostpointercapture', end)", static_text('js/pet-weather.js'))
        self.assertIn('if (done || (pid != null', pet_core)

        shim = static_text('bootstrap-shim.js')
        for token in ("document.body.classList.contains('nav-cmd-open')",
                      "document.body.classList.contains('nav-foot-open')",
                      "document.querySelectorAll('.modal.show, .modal.closing')"):
            self.assertIn(token, shim)
        cmd = static_text('js/nav-cmd.js')
        for token in ("nav:overlay-open", 'e.stopImmediatePropagation()',
                      "if (($s.val() || '') !== savedSearch)"):
            self.assertIn(token, cmd)
        self.assertIn("nav:overlay-open", static_text('js/footprint.js'))
        self.assertIn("addEventListener('nav:overlay-open'", static_text('js/nav-tip.js'))

        sites = static_text('js/nav-sites.js')
        for token in ('el._uiToggle = btn;', "url: TREE_URL, type: 'GET', dataType: 'json', timeout: 15000",
                      '淡出这 160ms 仍算', 'timeout: 60000', 'timeout: 30000',
                      "document.querySelector('.modal.show, .modal.closing, .nav-confirm-back, .offcanvas.show, .offcanvas.showing')",
                      '目录抽屉不是最上层时别抢 Esc'):
            self.assertIn(token, sites)
        health = static_text('js/health.js')
        for token in ('function hJson(url, opts, ms)', 'hygieneLoaded = false;', 'navHygieneRetry',
                      'x.url === it.url', 'timeout: 45000', 'timeout: 30000'):
            self.assertIn(token, health)
        self.assertIn('function fetchTimeout(url, opts, ms)', static_text('js/nav-webdav.js'))
        self.assertIn('}, 60000)', static_text('js/nav-webdav.js'))
        find_ai = static_text('js/find-ai.js')
        for token in ('ms || 15000', "modal.classList.contains('show')", '200000'):
            self.assertIn(token, find_ai)
        self.assertIn('120000', static_text('js/ai-classify.js'))
        linktest = static_text('js/linktest.js')
        for token in ('ltCurXhr.abort()', '(budgetSec + 20) * 1000'):
            self.assertIn(token, linktest)
        link_ai = static_text('js/link-ai.js')
        for token in ('timeout: 90000', 'timeout: 30000'):
            self.assertIn(token, link_ai)
        ie = static_text('js/import-export.js')
        for token in ('timeout: 120000', 'timeout: 15000', 'timeout: 20000'):
            self.assertIn(token, ie)
        vp = static_text('js/nav-viewport.js')
        for token in ('baseH', 'baseH - vv.height'):
            self.assertIn(token, vp)
        self.assertIn('fetch(THEME_URLS.bing, ctrl ? {signal: ctrl.signal} : undefined)', static_text('js/theme.js'))
        self.assertIn('resp.json().finally(done)', static_text('js/nav-guest-ai.js'))

        stars = static_text('js/stars-filter.js')
        for token in ('!e.shiftKey && navKbIdx', 'function resetNavDrag()', 'timeout: 20000'):
            self.assertIn(token, stars)
        self.assertIn('e.stopImmediatePropagation()', static_text('js/nav-sites-search.js'))
        self.assertIn("e.shiftKey && window.navHotkeys && window.navHotkeys.match('searchTriple', e)",
                      static_text('js/nav-search.js'))
        nav_nav = static_text('js/nav-sites-nav.js')
        for token in ("T('已选 {n} 项').replace('{n}', String(n))", "T('（{n} 项）').replace"):
            self.assertIn(token, nav_nav)
        batch_src = static_text('js/batch.js')
        self.assertIn(".nav-hub [data-site-item][data-id]'", batch_src)
        self.assertIn('上层弹层开着时 Esc 先归最上层收', batch_src)
        self.assertIn('if (window.NAV_GUEST_MODE && typeof MutationObserver', static_text('js/nav-cascade.js'))
        self.assertIn('备份里没有的本机数据保持不动', static_text('js/nav-backup.js'))

        css = static_text('css/nav-sites.css')
        for token in ('.nav-toast { position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%); z-index: 2050;',
                      '.nav-foot { position: fixed; inset: 0; z-index: 1900; display: none; }',
                      'z-index: 1950; display: none;', 'z-index: 1980;', 'z-index: 1960;',
                      'body:has(> .dropdown-menu.nav-mobile-sheet.show) { overflow: hidden; }'):
            self.assertIn(token, css)

    def test_followup_audit_20261226_remaining_request_timeouts(self):
        """2026-12-26 复审收尾:剩余无超时请求统一接入 navFetchTimeout / ajax timeout,removeItem 容错。"""
        shim = static_text('bootstrap-shim.js')
        for token in ('window.navFetchTimeout = function (url, opts, ms)',
                      'r[method] = function ()', "reject(timeoutErr());",
                      "document.querySelectorAll('.dropdown-menu.show')",
                      "openMenus[i]._uiAutoClose || 'true'"):
            self.assertIn(token, shim)

        batch = static_text('js/batch.js')
        for token in ('window.navFetchTimeout(BATCH_URLS.batch, {', '}, 60000).then(r => r.json())',
                      '}, 30000).then(function (resp) { return resp.json(); })'):
            self.assertIn(token, batch)
        card_menu = static_text('js/card-menu.js')
        for token in ('window.navFetchTimeout(path, {', '}, 20000).then(function (r) { return r.json(); })'):
            self.assertIn(token, card_menu)
        guest_login = static_text('js/nav-guest-login.js')
        for token in ('window.navFetchTimeout(NAV_GUEST_URLS.login, {', '登录请求超时，请检查网络后重试'):
            self.assertIn(token, guest_login)
        owner_ops = static_text('js/nav-owner-ops.js')
        for token in ('window.navFetchTimeout(NAV_OWNER_URLS.guestScope, {',
                      'window.navFetchTimeout(NAV_OWNER_URLS.quizConfig, {',
                      '保存失败：请求超时，请检查网络后重试'):
            self.assertIn(token, owner_ops)
        lazy = static_text('js/nav-lazy.js')
        for token in ('var p = window.navFetchTimeout(url, {', '}, 15000).then(function (res) {'):
            self.assertIn(token, lazy)
        self.assertIn("window.navFetchTimeout(PET_AI_URLS.config, {headers: {'Accept': 'application/json'}}, 15000)",
                      static_text('js/pet-core.js'))

        health = static_text('js/health.js')
        for token in ("url: HEALTH_URLS.swap, type: 'POST', contentType: 'application/json', timeout: 20000,",
                      "url: HEALTH_URLS.archive, type: 'POST', contentType: 'application/json', timeout: 20000,"):
            self.assertIn(token, health)
        self.assertIn("url: IE_URLS.import, type: 'POST', data: fd, timeout: 120000,",
                      static_text('js/import-export.js'))
        sort = static_text('js/nav-site-sort.js')
        self.assertGreaterEqual(sort.count('timeout: 20000'), 2)
        self.assertIn('contentType: \'application/json\',\n                timeout: 20000,', sort)
        self.assertIn('contentType: \'application/json\',\n                    timeout: 20000,', sort)

        sites = static_text('js/nav-sites.js')
        self.assertIn('else { try { localStorage.removeItem(navAccentKey); } catch (e) {} }', sites)
        self.assertIn("try { localStorage.removeItem('navShowEdit'); } catch (e) {}", sites)
        self.assertIn("else { try { localStorage.removeItem('navPetCity'); } catch (e) {} }",
                      static_text('js/pet-core.js'))
        self.assertIn("try { sessionStorage.removeItem('navScrollTo'); } catch (e) {}",
                      static_text('js/stars-filter.js'))
        base_tpl = nav_text('templates/nav/base.html')
        self.assertIn("try { if (window.applyNavAccent) window.applyNavAccent(localStorage.getItem('navAccent') || ''); } catch (e) {}", base_tpl)
        sites_tpl = nav_text('templates/nav/nav_sites.html')
        self.assertIn("try { v = localStorage.getItem('navPetOn'); } catch (e) {}", sites_tpl)
        self.assertIn("try { localStorage.setItem('navPetOn', on ? '1' : '0'); } catch (e) {}", sites_tpl)

    def test_followup_audit_20261226_storage_get_helper(self):
        """2026-12-26 收尾:静态 JS 的存储读取统一走 base.html 里带 try 的 window.navStorageGet。"""
        base_tpl = nav_text('templates/nav/base.html')
        for token in ('window.navStorageGet = function (key)',
                      'try { return window.localStorage.getItem(key); } catch (e) { return null; }'):
            self.assertIn(token, base_tpl)
        js_dir = NAV_DIR / 'static' / 'js'
        offenders = []
        for p in sorted(js_dir.glob('*.js')):
            text = p.read_text(encoding='utf-8')
            if 'localStorage.getItem(' in text or 'window.localStorage.getItem(' in text:
                offenders.append(p.name)
        self.assertEqual([], offenders)
        self.assertIn('window.navStorageGet(', static_text('js/nav-sites.js'))
        self.assertIn('window.navStorageGet(', static_text('js/pet-weather.js'))
        self.assertIn('window.navStorageGet(', static_text('js/nav-presets.js'))


class RaceUxAudit20261227Tests(SimpleTestCase):
    """2026-12-27 竞态/UX 审查修复的静态回归契约。"""

    def test_wall_palette_stale_callback_dropped(self):
        js = static_text('js/theme.js')
        body = slice_between(js, 'var wallExtractSeq = 0;', '// 遮罩浓度/模糊度/壁纸预览同步')
        for token in ('const seq = wallExtractSeq += 1;',
                      'if (seq !== wallExtractSeq || navWallSrc() !== src) return;',
                      "const accentBefore = window.navStorageGet(navAccentKey) || '';",
                      "&& (window.navStorageGet(navAccentKey) || '') === accentBefore"):
            self.assertIn(token, body)
        self.assertIn("if (e.key === 'navTheme') navApplyTheme(e.newValue || 'default');", js)
        self.assertIn("else if (e.key === 'navAccent') applyNavAccent(e.newValue || '');", js)

    def test_toast_action_not_overwritten_by_plain_toast(self):
        js = static_text('js/nav-sites.js')
        body = slice_between(js, 'let toastAction = null;', 'window.navToast = showToast;')
        for token in ('const toastQueue = [];', 'function renderToast(msg, action) {',
                      'function nextToast() {',
                      'if (toastAction || toastQueue.some(function(q) { return q.action; })) {',
                      'toastQueue.push({ msg: msg, action: action });'):
            self.assertIn(token, body)
        self.assertIn('nav-toast-act', js)

    def test_ime_composing_not_treated_as_submit_or_triple_open(self):
        sites = static_text('js/nav-sites.js')
        prompt = slice_between(sites, 'function onKey(event) {\n                if (!navConfirmIsTop(back)) return;',
                               "if (event.key === 'Escape') {")
        self.assertIn('if (event.isComposing || event.keyCode === 229) return;', prompt)
        search = static_text('js/nav-sites-search.js')
        self.assertIn('function navIsComposingKey(e) {', search)
        self.assertIn('e.isComposing || e.keyCode === 229 || (e.originalEvent && e.originalEvent.isComposing)', search)
        self.assertIn("if (e.key === 'Enter') e.preventDefault();", search)
        self.assertEqual(2, search.count('if (navIsComposingKey(e))'))

    def test_modal_and_offcanvas_focus_trap(self):
        shim = static_text('bootstrap-shim.js')
        for token in ('const focusTraps = [];', 'function focusablesIn(root) {', 'function pushFocusTrap(el, target) {',
                      'function popFocusTrap(el) {',
                      "if (e.key !== 'Tab' || !focusTraps.length || topOverlayOwnsFocus()) return;",
                      "pushFocusTrap(el, el.querySelector('.modal-content') || el);",
                      'pushFocusTrap(el, el);', 'popFocusTrap(el);'):
            self.assertIn(token, shim)

    def test_category_tree_reload_seq_and_multitab_sync(self):
        sites = static_text('js/nav-sites.js')
        self.assertIn('const seq = reloadSeq += 1;', sites)
        self.assertEqual(2, sites.count('if (seq !== reloadSeq) { resolve(); return; }'))
        stars = static_text('js/stars-filter.js')
        self.assertIn('if (!this.offsetParent) { navKbIdx = -1; $(this).removeClass(\'kb-sel\'); }', stars)
        self.assertIn('if (e.key === \'navStars\') { syncStarButtons(); renderNavStars(); }', stars)
        self.assertIn("else if (e.key === 'navRecent') { renderNavRecent(); }", stars)

    def test_store_update_and_footprint_merge(self):
        store = static_text('js/nav-store.js')
        for token in ('function update(key, fallback, fn) {', 'store.get(key)', 'keys: keys, update: update'):
            self.assertIn(token, store)
        foot = static_text('js/footprint.js')
        for token in ('function addDelta(url, name, day) {', 'function mergeDelta(base, delta) {',
                      'function refresh() {', 'ns.update(KEY, emptyData(), apply)', 'refresh().then(render);'):
            self.assertIn(token, foot)

    def test_touch_hover_reveal_rules_scoped_to_hover_devices(self):
        css = static_text('css/nav-sites.css')
        for token in (
            '@media (hover: hover) {\n        .site-card:hover .site-del, .site-card:hover .tool-del,\n'
            '        .site-card:hover .site-edit, .site-card:hover .tool-edit { display: block; }\n    }',
            '@media (hover: hover) {\n    .site-card-box:hover .site-edit,\n'
            '    .site-card-box:hover .site-del { display: block; }\n}',
            '@media (hover: hover) {\n    .nav-hub .site-card-box:hover .site-edit,\n'
            '    .nav-hub .site-card-box:hover .site-del { opacity: 1; }\n}',
        ):
            self.assertIn(token, css)
