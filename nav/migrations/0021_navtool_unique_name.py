"""NavTool.name 加数据库唯一约束,避免并发上传同名工具。"""
from django.db import migrations, models


def dedupe_names(apps, schema_editor):
    NavTool = apps.get_model('nav', 'NavTool')
    seen = set()
    for tool in NavTool.objects.order_by('id').iterator():
        name = tool.name or ''
        if name in seen:
            base = (name or '工具')[:90]
            n = 2
            candidate = f'{base} ({n})'[:100]
            while candidate in seen:
                n += 1
                candidate = f'{base} ({n})'[:100]
            tool.name = candidate
            tool.save(update_fields=['name'])
            name = candidate
        seen.add(name)


class Migration(migrations.Migration):

    dependencies = [
        ('nav', '0020_navsite_session_indexes'),
    ]

    operations = [
        migrations.RunPython(dedupe_names, migrations.RunPython.noop),
        migrations.AlterField(
            model_name='navtool',
            name='name',
            field=models.CharField(max_length=100, unique=True, verbose_name='工具名称'),
        ),
    ]
