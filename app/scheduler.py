"""زمان‌بندی کارها: استخراج ساعتی راکتور، حمله NPC و رفع محدودیت ۲۰ دقیقه‌ای."""
import logging

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from sqlalchemy import select

from app import notify
from app.db import SessionLocal
from app.game import engine
from app.models import User, utcnow

log = logging.getLogger("cyber_arena.scheduler")


async def reactor_tick() -> None:
    """هر ساعت: استخراج بایت راکتور + خنک‌سازی خودکار سرور."""
    with SessionLocal() as session:
        users = list(session.scalars(select(User).where(User.team != "none")))
        total = 0
        for user in users:
            total += engine.mine_pending(session, user)
            engine.cool_passive(user)
        session.commit()
    log.info("reactor tick: %s users, %s bytes mined", len(users), total)


async def raid_tick() -> None:
    """هر ساعت: هکرهای رقیب به کاربران سطح‌بالا حمله می‌کنند."""
    with SessionLocal() as session:
        users = list(session.scalars(select(User).where(User.team != "none", User.level >= 2)))
        attacks = 0
        for user in users:
            out = engine.npc_raid(session, user)
            if out:
                attacks += 1
                if out["mutes"]:
                    await notify.apply_mutes(out["mutes"])
    log.info("raid tick: %s raids", attacks)


async def unmute_tick() -> None:
    """هر ۳۰ ثانیه: کاربرانی که محدودیت ۲۰ دقیقه‌ای‌شان تمام شده را آزاد می‌کند."""
    now = utcnow()
    with SessionLocal() as session:
        users = list(session.scalars(
            select(User).where(User.muted_until.is_not(None), User.muted_until <= now)
        ))
        for user in users:
            chat_id, user.muted_until = user.mute_chat_id, None
            user.mute_chat_id = None
            session.commit()
            if chat_id:
                await notify.lift_mute(chat_id, user.id)


def build_scheduler() -> AsyncIOScheduler:
    scheduler = AsyncIOScheduler(timezone="UTC")
    scheduler.add_job(reactor_tick, "cron", minute=0, id="reactor_tick", max_instances=1)
    scheduler.add_job(raid_tick, "cron", minute=5, id="raid_tick", max_instances=1)
    scheduler.add_job(unmute_tick, "interval", seconds=30, id="unmute_tick", max_instances=1)
    return scheduler
