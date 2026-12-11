#!/usr/bin/env python3
"""按源码实际用到的图标裁剪 Font Awesome CSS 与字体，输出到 static_min 影子目录。

用法: python3 scripts/build_fa_subset.py [--check]
步骤:
1. 从模板/JS/Python 提取实际出现的 fa-* 图标名;
2. 只保留这些图标的 CSS 规则;
3. 用 fontTools 把 solid/regular/brands 三套字体裁到对应码点,输出 woff;
4. 改写 @font-face 指向裁剪后的字体。

字体或 CSS 任一步失败都以非零码退出,由构建脚本回退完整 FA 资源。
"""
import glob
import os
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CSS_SRC = os.path.join(ROOT, 'static/vendor/css/all.min.css')
FONT_SRC_DIR = os.path.join(ROOT, 'static/vendor/webfonts')
OUT_CSS = os.path.join(ROOT, 'nav/static_min/vendor/css/all.min.css')
OUT_FONT_DIR = os.path.join(ROOT, 'nav/static_min/vendor/webfonts')
SCAN_GLOBS = [
    'nav/templates/**/*.html',
    'nav/static/js/*.js',
    'nav/**/*.py',
]
ICON_SEL = re.compile(r'^\.fa-([a-z0-9-]+)(?::before)?$')
ICON_RULE = re.compile(r'((?:\.fa-[a-z0-9-]+(?::before)?,?)+)\{content:"\\([0-9a-f]+)"\}')
FONT_BASES = ('fa-solid-900', 'fa-regular-400', 'fa-brands-400')
SUBSET_URL = {base: f'../webfonts/{base}.subset.woff' for base in FONT_BASES}


def collect_used():
    used = set()
    for pattern in SCAN_GLOBS:
        for path in glob.glob(os.path.join(ROOT, pattern), recursive=True):
            try:
                text = open(path, encoding='utf-8', errors='ignore').read()
            except OSError:
                continue
            used.update(re.findall(r'(?<![\w-])fa-([a-z0-9-]+)', text))
    return used


def icon_codepoints(css, used):
    """返回 {图标名: 码点},兼容 FA6 把别名合并在同一条规则里的写法。"""
    mapping = {}
    for sels, cp in ICON_RULE.findall(css):
        for name in re.findall(r'\.fa-([a-z0-9-]+)', sels):
            mapping[name] = cp
    return {name: mapping[name] for name in used if name in mapping}


def split_blocks(css):
    """按顶层 {} 切块,返回 [(prelude, block)],跳过注释。"""
    blocks, depth, start, open_at, prelude, i = [], 0, 0, 0, '', 0
    while i < len(css):
        ch = css[i]
        if ch == '{':
            if depth == 0:
                prelude = css[start:i].strip()
                open_at = i
            depth += 1
        elif ch == '}':
            depth -= 1
            if depth == 0:
                blocks.append((prelude, css[open_at:i + 1]))
                start = i + 1
        elif ch == '"' and depth > 0:
            i += 1
            while i < len(css) and css[i] != '"':
                if css[i] == '\\':
                    i += 1
                i += 1
        i += 1
    return blocks


def rewrite_font_urls(css):
    for base in FONT_BASES:
        css = css.replace(
            f'url(../webfonts/{base}.woff2) format("woff2")',
            f'url({SUBSET_URL[base]}) format("woff")',
        )
        css = css.replace(f',url(../webfonts/{base}.ttf) format("truetype")', '')
    return css


def build_fonts(codepoints, tmpdir):
    unicodes = ','.join('U+' + cp.upper() for cp in sorted(set(codepoints)))
    outputs = []
    for base in FONT_BASES:
        src = os.path.join(FONT_SRC_DIR, base + '.ttf')
        dst = os.path.join(tmpdir, base + '.subset.woff')
        cmd = [
            sys.executable, '-m', 'fontTools.subset', src,
            f'--unicodes={unicodes}',
            f'--output-file={dst}',
            '--flavor=woff',
            '--layout-features=',
            '--no-hinting',
            '--desubroutinize',
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True)
        if proc.returncode != 0:
            raise RuntimeError(f'{base} 字体裁剪失败: {proc.stderr.strip()[-300:]}')
        outputs.append(dst)
    return outputs


def css_with_subset(css, used):
    kept, dropped = [], 0
    for prelude, block in split_blocks(css):
        if prelude.startswith('@'):
            kept.append(prelude + block)
            continue
        sels = [s.strip() for s in prelude.split(',')]
        icons = [ICON_SEL.match(s) for s in sels]
        if icons and all(icons):
            keep = [s for s, m in zip(sels, icons) if m.group(1) in used]
            dropped += len(sels) - len(keep)
            if keep:
                kept.append(','.join(keep) + block[block.index('{'):])
        else:
            kept.append(prelude + block)
    return ''.join(kept), dropped


def main():
    check = '--check' in sys.argv
    raw = open(CSS_SRC, encoding='utf-8').read()
    header = ''
    m = re.match(r'\s*/\*!.*?\*/', raw, re.S)
    if m:
        header, css = m.group(0) + '\n', raw[m.end():]
    else:
        css = raw
    used = collect_used()
    mapping = icon_codepoints(css, used)
    body, dropped = css_with_subset(css, used)
    out_css = header + rewrite_font_urls(body)
    if check:
        print(f'used={len(used)} codepoints={len(set(mapping.values()))} '
              f'dropped_rules={dropped} out={len(out_css)}B')
        return 0 if body.strip() else 1

    tmpdir = tempfile.mkdtemp(prefix='fa-subset-')
    try:
        fonts = build_fonts(mapping.values(), tmpdir)
        os.makedirs(os.path.dirname(OUT_CSS), exist_ok=True)
        os.makedirs(OUT_FONT_DIR, exist_ok=True)
        for base, src in zip(FONT_BASES, fonts):
            shutil.copyfile(src, os.path.join(OUT_FONT_DIR, base + '.subset.woff'))
        with open(OUT_CSS, 'w', encoding='utf-8') as fh:
            fh.write(out_css)
    except Exception as exc:  # noqa: BLE001 - 构建期统一回退完整资源
        for base in FONT_BASES:
            for suffix in ('.subset.woff',):
                stale = os.path.join(OUT_FONT_DIR, base + suffix)
                if os.path.exists(stale):
                    os.remove(stale)
        print(f'FA subset 失败: {exc}', file=sys.stderr)
        return 1
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)

    sizes = ' / '.join(
        f'{base.split("-")[1]} {os.path.getsize(os.path.join(OUT_FONT_DIR, base + ".subset.woff")) / 1024:.1f}KB'
        for base in FONT_BASES
    )
    print(f'FA subset: CSS {len(css) / 1024:.1f}→{len(out_css) / 1024:.1f}KB, '
          f'{len(mapping)} 图标; 字体 {sizes}')
    return 0



if __name__ == '__main__':
    sys.exit(main())
