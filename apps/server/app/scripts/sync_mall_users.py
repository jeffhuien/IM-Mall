"""用户表同步的手动推送与全量对账：`uv run python -m app.scripts.sync_mall_users`。

默认把所有主站用户推送一遍（幂等，商城里已存在就更新或关联）；`--pending` 只处理待同步记录；
`--check` 在推送后读取商城用户列表，报告只存在于商城的账号（只报告，不修改）和字段漂移；
`--dry-run` 只打印将要发送的载荷，不访问商城。

需要 MALL_SYNC_ENABLED=true、MALL_BASE_URL 与 MALL_SYNC_SECRET。退出码：0 全部成功且无字段漂移；
1 有用户同步失败、有字段漂移或配置未开启。
"""

import argparse
import asyncio
import json
import sys
from collections.abc import Sequence

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.db.session import create_engine, create_session_factory
from app.modules.integrations.mksaas import service
from app.modules.integrations.mksaas.client import MallClient
from app.modules.users.models import User


async def _select_users(db: AsyncSession, usernames: Sequence[str]) -> list[User]:
    # 内置机器人不同步到商城（P3-06 第 2 节）。
    statement = select(User).where(User.is_bot.is_(False)).order_by(User.created_at, User.id)
    if usernames:
        statement = statement.where(User.username.in_(usernames))
    return list(await db.scalars(statement))


async def _run(settings: Settings, args: argparse.Namespace) -> int:
    engine = create_engine(settings)
    client = MallClient(settings)
    try:
        async with create_session_factory(engine)() as db:
            if args.pending:
                result = await service.flush_pending(db, client, settings, max_batches=1000)
                print(
                    f"pending: claimed={result.claimed} "
                    f"synced={result.synced} failed={result.failed}"
                )
                return 0 if result.failed == 0 else 1

            users = await _select_users(db, args.users or [])
            if not users:
                print("没有匹配的用户")
                return 0
            if args.dry_run:
                for user in users:
                    payload = service.build_payload(user, settings)
                    print(
                        json.dumps(
                            payload.model_dump(mode="json", by_alias=True), ensure_ascii=False
                        )
                    )
                print(f"dry-run: users={len(users)}")
                return 0

            result = await service.push_users(db, client, settings, users)
            for username, item in result.outcomes:
                if item is None:
                    print(f"{username}: failed (mall unavailable)")
                elif item.action in service.SUCCESS_ACTIONS:
                    print(f"{username}: {item.action} mall_user_id={item.user_id}")
                else:
                    print(f"{username}: {item.action} error={item.error or '-'}")
            print(f"pushed={result.pushed} synced={result.synced} failed={result.failed}")
            exit_code = 0 if result.failed == 0 else 1

            if args.check:
                remote_users = await client.list_users()
                report = await service.compare_with_mall(db, settings, remote_users)
                if report.orphans:
                    print(f"orphans (mall only, not modified): {len(report.orphans)}")
                    for remote_user in report.orphans:
                        state = "banned" if remote_user.banned else "active"
                        print(f"  {remote_user.id} {remote_user.email} {state}")
                else:
                    print("orphans: none")
                if report.mismatches:
                    print(f"mismatches: {len(report.mismatches)}")
                    for mismatch in report.mismatches:
                        print(
                            f"  {mismatch.username} mall_user_id={mismatch.mall_user_id} "
                            f"fields={','.join(mismatch.fields)}"
                        )
                    exit_code = 1
                else:
                    print("mismatches: none")
            return exit_code
    finally:
        await client.aclose()
        await engine.dispose()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m app.scripts.sync_mall_users",
        description="把主站用户同步到商城，并可选做全量对账",
    )
    parser.add_argument("--pending", action="store_true", help="只推送待同步记录")
    parser.add_argument("--check", action="store_true", help="推送后读取商城用户列表做对账")
    parser.add_argument("--dry-run", action="store_true", help="只打印载荷，不访问商城")
    parser.add_argument(
        "--users",
        type=lambda value: [name.strip() for name in value.split(",")],
        help="只处理这些用户名，逗号分隔",
    )
    args = parser.parse_args(argv)
    settings = get_settings()
    if not settings.mall_sync_enabled:
        print("MALL_SYNC_ENABLED 未开启，无法同步：请在 .env 中配置商城地址与密钥", file=sys.stderr)
        return 1
    return asyncio.run(_run(settings, args))


if __name__ == "__main__":
    sys.exit(main())
