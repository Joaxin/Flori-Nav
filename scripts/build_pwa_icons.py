#!/usr/bin/env python3
"""从 nav/brand.py 的 BRAND_MARK_SVG 导出 PWA 图标 PNG(2026-12-22)。

用法: python3 scripts/build_pwa_icons.py
依赖: playwright + Chromium(找不到默认浏览器时回退本机 chromium / chrome)。

背景:2026-12-21 首次导出的三张 PNG 是坏的——pwa-192 只画出左上角一块圆角,
pwa-512 底部 87px 透明,maskable 底部被填成纯红 #FF0000,手机上像一块「红色土地」。
这里统一重导,三张都是满幅品牌砖红 #B23A2B 的不透明方底(圆角交给 iOS / Android
自己的圆角蒙版去切),白色五瓣花图案:
- pwa-192.png / pwa-512.png:purpose any(192 同时作 apple-touch-icon),满幅构图;
- pwa-maskable-512.png:purpose maskable,图案等比缩到中心 80% 安全区内。
输出覆盖 nav/static/img/ 下的同名文件。
"""

import os
import shutil
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from nav.brand import BRAND_MARK_SVG, BRAND_ZHU  # noqa: E402

IMG_DIR = os.path.join(ROOT, 'nav', 'static', 'img')

ROUNDED_BG = '<rect width="512" height="512" rx="112" fill="#B23A2B"/>'
MASKABLE_SCALE = 0.78   # 图案占画布 78%,四周留白落在 Android maskable 80% 安全圆内


def _parts(svg: str):
    """拆出 <defs>(含 #flower)与背景矩形之后的白色枝花图案。"""
    start = svg.index('<defs')
    end = svg.index('</defs>') + len('</defs>')
    art = svg[svg.index(ROUNDED_BG) + len(ROUNDED_BG): svg.rindex('</svg>')].strip()
    return svg[start:end], art


def build_square_svg(svg: str, size: int) -> str:
    """满幅砖红方底 + 原比例枝花(any 图标 / apple-touch-icon 用)。"""
    defs, art = _parts(svg)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="{size}" height="{size}">'
        f'{defs}<rect width="512" height="512" fill="{BRAND_ZHU}"/>{art}</svg>'
    )


def build_maskable_svg(svg: str, size: int, scale: float = MASKABLE_SCALE) -> str:
    """满幅砖红方底 + 居中缩小的枝花(maskable 图标用,图案在 80% 安全区内)。"""
    defs, art = _parts(svg)
    tx = 256 - 256 * scale
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="{size}" height="{size}">'
        f'{defs}<rect width="512" height="512" fill="{BRAND_ZHU}"/>'
        f'<g transform="translate({tx:g} {tx:g}) scale({scale:g})">{art}</g></svg>'
    )


def _launch(pw):
    opts = {'args': ['--no-sandbox']}
    try:
        return pw.chromium.launch(**opts)
    except Exception:
        for name in ('chromium', 'chromium-browser', 'google-chrome', 'chrome'):
            exe = shutil.which(name)
            if exe:
                return pw.chromium.launch(executable_path=exe, **opts)
        raise SystemExit('找不到可用的 Chromium/Chrome,无法把 SVG 渲染成 PNG')


def main() -> int:
    from playwright.sync_api import sync_playwright

    svg = str(BRAND_MARK_SVG)
    jobs = [
        ('pwa-192.png', build_square_svg(svg, 192), 192),
        ('pwa-512.png', build_square_svg(svg, 512), 512),
        ('pwa-maskable-512.png', build_maskable_svg(svg, 512), 512),
    ]
    os.makedirs(IMG_DIR, exist_ok=True)
    with sync_playwright() as pw:
        browser = _launch(pw)
        page = browser.new_page(viewport={'width': 512, 'height': 512}, device_scale_factor=1)
        for name, doc, size in jobs:
            page.set_viewport_size({'width': size, 'height': size})
            page.set_content(
                '<!doctype html><html><head><style>html,body{margin:0;padding:0;background:transparent}'
                'svg{display:block}</style></head><body>' + doc + '</body></html>'
            )
            out = os.path.join(IMG_DIR, name)
            page.screenshot(path=out, omit_background=True)
            print('已生成', os.path.relpath(out, ROOT), f'({size}x{size})')
        browser.close()
    return 0


if __name__ == '__main__':
    raise SystemExit(main())