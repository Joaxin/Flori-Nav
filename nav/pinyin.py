"""中文名称拼音辅助：渲染卡片时写入 data-initial（首字母）与 data-pinyin（全拼）。
CJK 基本区查预生成文本表（避免 pypinyin import 拖慢首屏），表缺失或生僻字回退 pypinyin。
"""

from functools import lru_cache
from pathlib import Path

_CJK_START = 0x4E00
_CJK_END = 0x9FFF
_TABLE = None
_FULL_TABLE = None


def _load_full_table():
    global _FULL_TABLE
    if _FULL_TABLE is None:
        try:
            text = Path(__file__).with_name('pinyin_full.txt').read_text(encoding='utf-8').strip()
            tokens = text.split(' ')
        except OSError:
            tokens = []
        _FULL_TABLE = tokens if len(tokens) == (_CJK_END - _CJK_START + 1) else []
    return _FULL_TABLE


def _load_table():
    global _TABLE
    if _TABLE is None:
        try:
            text = Path(__file__).with_name('pinyin_initials.txt').read_text(encoding='utf-8').strip()
        except OSError:
            text = ''
        _TABLE = text if len(text) == (_CJK_END - _CJK_START + 1) else ''
    return _TABLE


_LAZY = None
_LAZY_LOADED = False


def _lazy_pinyin():
    global _LAZY, _LAZY_LOADED
    if not _LAZY_LOADED:
        _LAZY_LOADED = True
        try:
            from pypinyin import lazy_pinyin
            _LAZY = lazy_pinyin
        except Exception:
            _LAZY = None
    return _LAZY


@lru_cache(maxsize=4096)
def _initial_for_char(ch: str) -> str:
    """返回单个汉字的小写首字母;无法解析时返回空串。"""
    code = ord(ch)
    if _CJK_START <= code <= _CJK_END:
        table = _load_table()
        if table:
            letter = table[code - _CJK_START]
            return '' if letter == '.' else letter
    lazy = _lazy_pinyin()
    if lazy is None:
        return ''
    try:
        pinyin = lazy(ch, errors='ignore')
    except Exception:
        return ''
    if not pinyin or not pinyin[0]:
        return ''
    letter = str(pinyin[0])[:1].lower()
    return letter if letter.isascii() and letter.isalpha() else ''


@lru_cache(maxsize=10000)
def name_initial(name: str) -> str:
    """把站点名称转成可检索的首字母串:拉丁/数字保留,汉字取首字母。"""
    out = []
    for ch in str(name or '').lower():
        if ch.isascii() and ch.isalnum():
            out.append(ch)
        elif '\u4e00' <= ch <= '\u9fff':
            out.append(_initial_for_char(ch))
    return ''.join(out)


@lru_cache(maxsize=4096)
def _full_for_char(ch: str) -> str:
    """返回单个汉字的小写全拼（无声调）;无法解析时返回空串。"""
    code = ord(ch)
    if _CJK_START <= code <= _CJK_END:
        table = _load_full_table()
        if table:
            token = table[code - _CJK_START]
            return '' if token == '.' else token
    lazy = _lazy_pinyin()
    if lazy is None:
        return ''
    try:
        from pypinyin import Style
        py = lazy(ch, style=Style.NORMAL, errors='ignore')
    except Exception:
        return ''
    if not py or not py[0]:
        return ''
    token = str(py[0]).lower()
    return ''.join(c for c in token if c.isascii() and c.isalnum())


@lru_cache(maxsize=10000)
def name_pinyin(name: str) -> str:
    """把站点名称转成可检索的全拼串:拉丁/数字保留,汉字取全拼,其余符号忽略。"""
    out = []
    for ch in str(name or '').lower():
        if ch.isascii() and ch.isalnum():
            out.append(ch)
        elif '\u4e00' <= ch <= '\u9fff':
            out.append(_full_for_char(ch))
    return ''.join(out)
