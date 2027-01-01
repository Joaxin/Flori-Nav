"""历史 NavAiEndpoint.api_key 明文迁移为 encv1 密文(2026-12-31)。

- 配置了加密密钥(与 nav.ai_key 启用条件一致)时:无 `encv1:` 前缀的非空 Key 加密落库;
- 未配置密钥时 no-op,保持明文(本地 Ollama / 本机网关兼容);
- 已带前缀的行跳过,迁移幂等;
- 用 queryset.update 写库,不触发 auto_now,避免 updated_at 被本次迁移刷新;
- reverse 把 encv1 行解回明文;密钥缺失或解密失败的行保持原样,不破坏数据。
"""
from django.db import migrations

from ..ai_key import PREFIX, _secret, decrypt_persisted_key, encrypt_persisted_key


def _encrypt_endpoints(apps, schema_editor):
    NavAiEndpoint = apps.get_model('nav', 'NavAiEndpoint')
    if not _secret():
        return
    for ep in NavAiEndpoint.objects.all().iterator():
        raw = ep.api_key or ''
        if not raw or raw.startswith(PREFIX):
            continue
        sealed = encrypt_persisted_key(raw)
        if sealed and sealed != raw:
            NavAiEndpoint.objects.filter(pk=ep.pk).update(api_key=sealed)


def _decrypt_endpoints(apps, schema_editor):
    NavAiEndpoint = apps.get_model('nav', 'NavAiEndpoint')
    if not _secret():
        return
    for ep in NavAiEndpoint.objects.all().iterator():
        raw = ep.api_key or ''
        if not raw.startswith(PREFIX):
            continue
        try:
            plain = decrypt_persisted_key(raw)
        except Exception:
            continue
        if plain:
            NavAiEndpoint.objects.filter(pk=ep.pk).update(api_key=plain)


class Migration(migrations.Migration):

    dependencies = [
        ('nav', '0028_nav_sync_collections'),
    ]

    operations = [
        migrations.RunPython(_encrypt_endpoints, _decrypt_endpoints),
    ]
