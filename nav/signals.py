# nav/signals.py
"""写库后刷新游客公开快照（2026-11-19；2026-12-26 改为数据库主存储）。

公开快照优先写入 `NavPublicConfig.snapshot_json`：Vercel 等 Serverless 部署目录
是只读文件系统，之前同步写 `nav/static/guest/nav-public.json` 会把已经落库的写操作
变成 503。现在数据库快照是主来源，本地静态 JSON 只是可选镜像（写失败仅记日志）。

NavSite / NavCategory 的 post_save / post_delete 仍挂刷新，并用 `transaction.on_commit`
保证提交后才刷新；同一事务内多次写只合并成一次全量刷新，避免批量分类/排序触发 N 次。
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
from django.utils import timezone

from .management.commands.export_nav_public import public_payload
from .models import NavCategory, NavPublicConfig, NavSite, NavTombstone

logger = logging.getLogger(__name__)


class SnapshotWriteError(RuntimeError):
    """公开快照刷新失败（数据库与本地镜像均不可用）:写接口必须报错,不能静默当成功。"""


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


def _snapshot_text(payload=None) -> str:
    payload = public_payload() if payload is None else payload
    return json.dumps(payload, ensure_ascii=False, indent=1) + '\n'


def _write_snapshot_db(text: str) -> None:
    """把快照正文写进 NavPublicConfig；数据库不可用时抛错由调用方决定回退。"""
    NavPublicConfig.objects.update_or_create(
        pk=1, defaults={'snapshot_json': text, 'snapshot_at': timezone.now()})


def read_public_snapshot_text() -> str:
    """读取公开快照正文:优先数据库,未生成或读取失败时回退本地静态文件。

    返回字符串;两处都没有时返回空字符串,由调用方渲染空访客页。
    """
    try:
        row = NavPublicConfig.objects.filter(pk=1).values_list('snapshot_json', flat=True).first()
        if row:
            return row
    except Exception as exc:
        logger.debug('读取数据库公开快照失败,回退本地文件:%s', exc)
    try:
        return _snapshot_path().read_text(encoding='utf-8')
    except (OSError, ValueError):
        return ''


def write_public_snapshot(force=False, payload=None, text=None) -> bool:
    """把当前公开快照写到本地静态文件,空结果也覆盖。

    返回 True 表示落盘成功;失败返回 False 并记录日志。数据库主快照由
    refresh_public_snapshot_now 负责写入，本函数只作为本地镜像/旧调用兜底。
    """
    try:
        body = text if text is not None else _snapshot_text(payload)
    except Exception as exc:
        logger.warning('生成游客快照正文失败:%s', exc)
        return False
    path = _snapshot_path()
    tmp = path.with_name(path.name + '.tmp')
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp.write_text(body, encoding='utf-8')
        os.replace(tmp, path)  # 同目录原子替换,避免访客读到写了一半的 JSON
    except OSError as exc:
        logger.warning('游客快照本地镜像写入失败(只读部署可忽略,数据库快照已生效):%s', exc)
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        return False
    return True


def refresh_public_snapshot_now() -> None:
    """事务提交后的同步刷新入口。

    数据库快照为主来源，成功即视为刷新成功；本地静态镜像写失败（如 Vercel 只读目录）
    不再抛错。数据库与本地镜像同时失败才抛 SnapshotWriteError。
    """
    try:
        payload = public_payload()
        text = _snapshot_text(payload)
    except Exception as exc:
        logger.warning('生成游客公开快照失败:%s', exc)
        raise SnapshotWriteError(f'游客公开快照刷新失败:{exc}') from exc
    db_ok = False
    db_error = None
    try:
        _write_snapshot_db(text)
        db_ok = True
    except Exception as exc:
        db_error = exc
        logger.warning('数据库公开快照写入失败(将尝试本地静态文件兜底):%s', exc)
    file_ok = write_public_snapshot(force=True, payload=payload, text=text)
    if not db_ok and not file_ok:
        raise SnapshotWriteError(
            f'游客公开快照刷新失败:数据库写入失败({db_error}),本地文件也不可写')


def _run_snapshot_refresh_once() -> None:
    refresh_public_snapshot_now()


def schedule_snapshot_refresh(**_kwargs) -> None:
    if _is_testing():
        return
    # 事务回滚时不该把一个基于未提交数据的快照刷出去;提交成功后立即写入,
    # 不依赖后台线程(Vercel 可能在响应返回后回收执行环境)。
    # 同一事务内多次 post_save/手动 schedule 只登记一次回调,避免 N 次全量刷新。
    try:
        conn = transaction.get_connection()
        entries = getattr(conn, 'run_on_commit', ()) or ()
        for entry in entries:
            cb = entry[1] if isinstance(entry, tuple) and len(entry) > 1 else entry
            if cb is _run_snapshot_refresh_once:
                return
    except Exception:
        pass
    transaction.on_commit(_run_snapshot_refresh_once)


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
