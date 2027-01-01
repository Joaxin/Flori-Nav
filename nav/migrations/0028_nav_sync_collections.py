# Generated for 跨端同步状态 / 智能集合（2026-12-31）

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('nav', '0027_ai_key_encrypted_fields'),
    ]

    operations = [
        migrations.CreateModel(
            name='NavUserState',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('stars', models.JSONField(blank=True, default=list, verbose_name='星标站点')),
                ('recent', models.JSONField(blank=True, default=list, verbose_name='最近使用')),
                ('prefs', models.JSONField(blank=True, default=dict, verbose_name='偏好')),
                ('rev', models.PositiveIntegerField(default=0, verbose_name='版本号')),
                ('updated_at', models.DateTimeField(auto_now=True, verbose_name='更新时间')),
            ],
            options={
                'verbose_name_plural': '导航用户状态',
            },
        ),
        migrations.CreateModel(
            name='NavSmartCollection',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('name', models.CharField(max_length=50, verbose_name='集合名称')),
                ('icon', models.CharField(blank=True, default='', max_length=50, verbose_name='图标')),
                ('rules', models.JSONField(blank=True, default=dict, verbose_name='匹配规则')),
                ('order', models.IntegerField(blank=True, default=None, null=True, verbose_name='排序')),
                ('builtin', models.BooleanField(default=False, verbose_name='内置集合')),
                ('created_at', models.DateTimeField(auto_now_add=True, verbose_name='创建时间')),
            ],
            options={
                'verbose_name_plural': '智能集合',
                'ordering': ['order', 'id'],
            },
        ),
    ]
