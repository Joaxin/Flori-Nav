# nav/ai_key.py
"""NavAiConfig 中 API Key 的落库加密（仅 stdlib，不引入 cryptography）。

策略：
- 未配置加密密钥时：明文存储、明文读取（历史数据与本地 Ollama/网关兼容）；
- 配置密钥后：写入 `encv1:<base64(nonce + 密文 + 截断MAC)>`；读取先校验 MAC，
  失败抛明确错误，不静默拿错密钥去用；
- 无前缀的值一律按明文读取（老数据平滑兼容）。

列宽与截断（NavAiConfig.api_key / embed_api_key / NavAiEndpoint.api_key 共用,max_length=512）：
- 写入统一先按 `MAX_PLAIN_BYTES` 字节截断（UTF-8 字符边界安全，不切半字符）再加密；
- 只截明文，绝不在密文上截断（破坏 MAC 会导致解密失败）；
- 密文长度由 `max_plaintext_bytes` 按列宽反推保证 ≤512，加密后自检超长即抛错。

加密构造：
- 密钥派生：SHA-256(secret || 'enc' / 'mac') 得到加密密钥与 MAC 密钥；
- 流加密：HMAC-SHA256(enc_key, nonce || 计数器) 逐块生成密钥流，与明文异或；
- 完整性：HMAC-SHA256(mac_key, nonce || 密文) 截断 16 字节随密文存放。

密钥来源（按优先级）：
1. 环境变量 / settings.NAV_AI_KEY_SECRET；
2. 显式开启 NAV_AI_KEY_ENCRYPT_FALLBACK=1 且 SECRET_KEY 可用时，由 SECRET_KEY 派生。
"""
import base64
import hashlib
import hmac
import os

PREFIX = 'encv1:'
_NONCE_LEN = 12
_MAC_LEN = 16
# 三个 Key 字段(NavAiConfig.api_key / embed_api_key / NavAiEndpoint.api_key)
# 列宽均为 max_length=512,加解密与截断共用同一上限。
COLUMN_MAX_LENGTH = 512


def max_plaintext_bytes(column_width=COLUMN_MAX_LENGTH):
    """按列宽反推可容纳的最大明文字节数(UTF-8 多字节 Key 也不会把密文撑出列宽)。

    密文 = `encv1:` 前缀 + base64(nonce12 + 密文B + MAC16);base64 每 3 字节
    编码 4 字符。反推时逐字节回退,保证任意 UTF-8 明文截断后密文 ≤ 列宽。
    """
    def sealed_len(size):
        payload_len = _NONCE_LEN + size + _MAC_LEN
        return len(PREFIX) + 4 * ((payload_len + 2) // 3)
    size = column_width
    while size > 0 and sealed_len(size) > column_width:
        size -= 1
    return size


# 明文落库(未配置密钥直通)时,字符数 ≤ 字节数 ≤ 该上限,同样落在 512 列宽内。
MAX_PLAIN_BYTES = max_plaintext_bytes()


def truncate_plaintext_key(plain, max_bytes=MAX_PLAIN_BYTES):
    """按字节边界截断 Key:不切断 UTF-8 字符,尾部残缺多字节整体丢弃。

    超长 Key 在加密前统一走这里,避免先按字符截断导致多字节 UTF-8 密文超列宽;
    只截明文,绝不在密文上截断(那会破坏 MAC 导致解密失败)。
    """
    raw = str(plain or '').encode('utf-8')[:max_bytes]
    return raw.decode('utf-8', errors='ignore')


def _secret():
    try:
        from django.conf import settings
    except Exception:  # pragma: no cover
        settings = None
    secret = os.environ.get('NAV_AI_KEY_SECRET') or ''
    if not secret and settings is not None:
        secret = getattr(settings, 'NAV_AI_KEY_SECRET', '') or ''
    if secret:
        return secret.encode('utf-8')
    fallback = os.environ.get('NAV_AI_KEY_ENCRYPT_FALLBACK')
    if fallback is None and settings is not None:
        fallback = getattr(settings, 'NAV_AI_KEY_ENCRYPT_FALLBACK', False)
    if str(fallback).lower() in ('1', 'true', 'yes', 'on'):
        sk = getattr(settings, 'SECRET_KEY', '') if settings is not None else ''
        if sk:
            return sk.encode('utf-8')
    return None


def _derive_keys(secret):
    enc_key = hashlib.sha256(secret + b'enc').digest()
    mac_key = hashlib.sha256(secret + b'mac').digest()
    return enc_key, mac_key


def _keystream(enc_key, nonce, length):
    out = bytearray()
    counter = 0
    while len(out) < length:
        block = hmac.new(enc_key, nonce + counter.to_bytes(4, 'big'),
                         hashlib.sha256).digest()
        out.extend(block)
        counter += 1
    return bytes(out[:length])


def encrypt_persisted_key(plain):
    """明文 Key → 落库字符串；空 Key 保持空串；未配置密钥时原样返回。

    写入路径统一先按字节截断再加密;密文上不做任何截断(截断会破坏 MAC)。
    自检输出长度 ≤ 列宽,超长直接抛明确错误,不把半截密文写进库。
    """
    plain = truncate_plaintext_key(plain)
    if not plain:
        return ''
    secret = _secret()
    if not secret:
        return plain
    enc_key, mac_key = _derive_keys(secret)
    nonce = os.urandom(_NONCE_LEN)
    raw = plain.encode('utf-8')
    ct = bytes(a ^ b for a, b in zip(raw, _keystream(enc_key, nonce, len(raw))))
    mac = hmac.new(mac_key, nonce + ct, hashlib.sha256).digest()[:_MAC_LEN]
    payload = base64.b64encode(nonce + ct + mac).decode('ascii')
    sealed = PREFIX + payload
    if len(sealed) > COLUMN_MAX_LENGTH:
        raise ValueError(f'加密 Key 长度 {len(sealed)} 超过列宽 {COLUMN_MAX_LENGTH}')
    return sealed


def decrypt_persisted_key(value):
    """落库字符串 → 明文；无前缀按明文兼容读取。校验失败抛 ValueError。"""
    value = value or ''
    if not value.startswith(PREFIX):
        return value
    secret = _secret()
    if not secret:
        raise ValueError('已加密的 Key 缺少解密密钥：请配置 NAV_AI_KEY_SECRET')
    enc_key, mac_key = _derive_keys(secret)
    try:
        payload = base64.b64decode(value[len(PREFIX):], validate=True)
    except ValueError as exc:
        raise ValueError('加密 Key 格式损坏') from exc
    if len(payload) < _NONCE_LEN + _MAC_LEN + 1:
        raise ValueError('加密 Key 长度不足，数据损坏')
    nonce = payload[:_NONCE_LEN]
    mac = payload[-_MAC_LEN:]
    ct = payload[_NONCE_LEN:-_MAC_LEN]
    expected = hmac.new(mac_key, nonce + ct, hashlib.sha256).digest()[:_MAC_LEN]
    if not hmac.compare_digest(mac, expected):
        raise ValueError('加密 Key 校验失败：密钥已变更或数据损坏')
    raw = bytes(a ^ b for a, b in zip(ct, _keystream(enc_key, nonce, len(ct))))
    return raw.decode('utf-8')


def decrypt_or_blank(value):
    """读取兜底：解密失败返回空串（配置/接口响应不回传错误明文）。"""
    try:
        return decrypt_persisted_key(value)
    except Exception:
        return ''
