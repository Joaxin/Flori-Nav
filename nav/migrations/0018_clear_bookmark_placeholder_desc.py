"""清掉历史导入留下的「书签分类:xxx」占位简介(2026-12-05 用户要求)。

前端导入曾把书签所在的分类路径写进 description 当兜底,卡片上就多出一行
「书签分类:对话与工作台 / 主力通用与研究对话」。现在导入不再生成,旧数据在这里
一次清空;分类信息本来就存在 category/subcat,不会丢。
"""
from django.db import migrations

FALLBACK = '书签分类:'


def clear_placeholder(apps, schema_editor):
    NavSite = apps.get_model('nav', 'NavSite')
    NavSite.objects.filter(description__startswith=FALLBACK).update(description='')


class Migration(migrations.Migration):

    dependencies = [
        ('nav', '0017_navsite_note'),
    ]

    operations = [
        migrations.RunPython(clear_placeholder, migrations.RunPython.noop),
    ]
