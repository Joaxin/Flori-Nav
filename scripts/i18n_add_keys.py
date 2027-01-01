#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""并发安全地往 nav/static/js/nav-i18n.js 的 KEYS 表追加词条。

用法：python scripts/i18n_add_keys.py entries.json
entries.json 为列表：[["key", "中文默认", "English"], ...]

- 文件锁串行化多进程写入；
- 已存在的 key / 中文默认值直接跳过（不重复写）；
- 英文值含全角标点时报错退出；
- 写入前校验 JS 字符串可被单引号字面量安全表达。
"""
import fcntl
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
JS = ROOT / 'nav' / 'static' / 'js' / 'nav-i18n.js'
MARKER = '/* __I18N_EXTEND__ */'
FW_PUNCT = '（），。：；！？“”‘’、「」'


def esc(s):
    s = str(s)
    return (s.replace('\\', '\\\\').replace("'", "\\'")
             .replace('\n', '\\n').replace('\r', '\\r'))


def unesc(s):
    return (s.replace("\\'", "'").replace('\\n', '\n')
             .replace('\\r', '\r').replace('\\\\', '\\'))


def parse_entries(text):
    """松散解析 KEYS 中已有的 key 与中文默认值。"""
    keys, zhs = set(), set()
    for m in re.finditer(r"^\s*'((?:\\.|[^'\\])*)'\s*:\s*\[\s*'((?:\\.|[^'\\])*)'",
                         text, re.M):
        keys.add(unesc(m.group(1)))
        zhs.add(unesc(m.group(2)))
    return keys, zhs


def main():
    if len(sys.argv) != 2:
        print('usage: i18n_add_keys.py entries.json', file=sys.stderr)
        return 2
    items = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
    if not isinstance(items, list):
        print('entries.json must be a list of [key, zh, en]', file=sys.stderr)
        return 2
    with open(JS, 'r+', encoding='utf-8') as fh:
        fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
        try:
            text = fh.read()
            if MARKER not in text:
                print('marker missing in nav-i18n.js', file=sys.stderr)
                return 2
            keys, zhs = parse_entries(text)
            lines, skipped = [], []
            for row in items:
                if not (isinstance(row, (list, tuple)) and len(row) == 3):
                    print('bad row: %r' % (row,), file=sys.stderr)
                    return 2
                key, zh, en = (str(x) for x in row)
                if not key or not zh.strip() or not en.strip():
                    print('empty field in: %r' % (row,), file=sys.stderr)
                    return 2
                if any(ch in FW_PUNCT for ch in en):
                    print('fullwidth punctuation in English value for %s: %s' % (key, en), file=sys.stderr)
                    return 2
                if key in keys or zh in zhs:
                    skipped.append(key)
                    continue
                keys.add(key)
                zhs.add(zh)
                lines.append("        '%s': ['%s', '%s'],\n" % (esc(key), esc(zh), esc(en)))
            if lines:
                text = text.replace('        ' + MARKER + '\n', ''.join(lines) + '        ' + MARKER + '\n', 1)
                fh.seek(0)
                fh.write(text)
                fh.truncate()
            print(json.dumps({'added': len(lines), 'skipped': skipped}, ensure_ascii=False))
            return 0
        finally:
            fcntl.flock(fh.fileno(), fcntl.LOCK_UN)


if __name__ == '__main__':
    raise SystemExit(main())
