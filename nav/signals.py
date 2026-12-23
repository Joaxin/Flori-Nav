# nav/signals.py
"""写库后刷新游客公开快照(2026-11-19,2026-12-23 改为请求内同步写)。

快照是静态 JSON,原本只能手动 `manage.py export_nav_public`;主人增删改站点 / 分类后,
访客页要看到新内容。这里在 NavSite / NavCategory 的 post_save / post_delete 上挂刷新,
并用 `transaction.on_commit` 保证只在事务提交后写,避免回滚数据进入快照。

Vercel 等 Serverless 环境响应后进程可能立刻被回收,后台 daemon 计时器并不可靠,
所以提交后同步写入:写失败会抛 SnapshotWriteError,由中间件转成 503 明确告诉调用方,
而不是假装成功让访客长期看旧快照。空快照也照常覆盖(删光站点后访客端同步清空)。

测试环境(sys.argv 含 `test`)不刷新,避免每个用例 setUp/tearDown 都重写静态快照文件。
"""

import json
import logging
import os
import sys
from pathlib import Path

from django.conf import settings
from django.db import transaction
from django.db.models.signals import post_delete, post_save
from django.dispatch import receiver

from .management.commands.export_nav_public import public_payload
from .models import NavCategory, NavSite, NavTombstone

logger = logging.getLogger(__name__)


class SnapshotWriteError(RuntimeError):
    """公开快照写入失败:写接口必须报错,不能静默当成功。"""


def _snapshot_path() -> Path:
    return Path(settings.BASE_DIR) / 'nav' / 'static' / 'guest' / 'nav-public.json'


def _is_testing() -> bool:
    """测试进程不写真实静态快照。

    只判断 sys.argv 不够稳:Django 测试运行器可能改写 argv;测试库名与
    默认库不同这一点更可靠。两者任一命中都视为测试。
    """
    if 'test' in sys.argv:
        return True
    try:
        from django.db import connection
        current = str(connection.settings_dict.get('NAME') or '')
        default = str(settings.DATABASES.get('default', {}).get('NAME') or '')
        return bool(current and default and current != default)
    except Exception:
        return False


def write_public_snapshot(force=False) -> bool:
    """把当前公开快照写到静态文件,空结果也覆盖(避免已删站点继续公开)。

    返回 True 表示落盘成功;失败返回 False 并记录日志,调用方据此决定是否报错。
    force 参数保留兼容旧调用点,当前自动与显式刷新行为一致。
    """
    payload = public_payload()
    path = _snapshot_path()
    text = json.dumps(payload, ensure_ascii=False, indent=1) + '\n'
    tmp = path.with_name(path.name + '.tmp')
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp.write_text(text, encoding='utf-8')
        os.replace(tmp, path)  # 同目录原子替换,避免访客读到写了一半的 JSON
    except OSError as exc:
        logger.warning('游客快照写入失败(部署目录可能只读):%s', exc)
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        return False
    return True


def refresh_public_snapshot_now() -> None:
    """事务提交后的同步刷新入口;写入失败抛 SnapshotWriteError 让写接口明确报错。"""
    try:
        ok = write_public_snapshot(force=False)
    except Exception as exc:
        logger.warning('刷新游客快照失败:%s', exc)
        raise SnapshotWriteError(f'游客公开快照刷新失败:{exc}') from exc
    if not ok:
        raise SnapshotWriteError('游客公开快照刷新失败:部署目录可能只读,请检查写入权限')


def schedule_snapshot_refresh(**_kwargs) -> None:
    if _is_testing():
        return
    # 事务回滚时不该把一个基于未提交数据的快照刷出去;提交成功后立即写入,
    # 不依赖后台线程(Vercel 可能在响应返回后回收执行环境)。
    transaction.on_commit(refresh_public_snapshot_now)


@receiver(post_save, sender=NavSite, dispatch_uid='nav-site-snapshot-save')
@receiver(post_delete, sender=NavSite, dispatch_uid='nav-site-snapshot-delete')
@receiver(post_save, sender=NavCategory, dispatch_uid='nav-cat-snapshot-save')
@receiver(post_delete, sender=NavCategory, dispatch_uid='nav-cat-snapshot-delete')
def _on_nav_changed(**kwargs) -> None:
    schedule_snapshot_refresh()


@receiver(post_save, sender=NavSite, dispatch_uid='nav-site-tombstone-clear')
def _clear_tombstone_on_save(sender, instance, **kwargs) -> None:
    # 站点重新存在(重新添加 / 撤销删除 / 恢复内置)时清掉删除墓碑
    try:
        NavTombstone.objects.filter(url=instance.url).delete()
    except Exception:
        pass   # 迁移未执行时新表还不存在,不影响站点本身保存


def connect_signals() -> None:
    # receiver 装饰器已完成 connect;这里留口子便于以后显式重连 / 测试隔离。
    pass
