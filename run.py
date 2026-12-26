"""اجرای کامل پروژه: ربات تلگرام + پنل وب + زمان‌بند در یک حلقه asyncio.

    python run.py

اگر BOT_TOKEN تنظیم نشده باشد، فقط پنل وب اجرا می‌شود (حالت توسعه).
"""
import asyncio
import logging

import uvicorn
from aiogram.types import BotCommand

from app import notify
from app.bot import bot as bot_layer
from app.config import BOT_TOKEN, WEB_HOST, WEB_PORT
from app.db import init_db
from app.scheduler import build_scheduler
from app.web.server import app as web_app

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("cyber_arena")

COMMANDS = [
    ("menu", "پنل فرمان"),
    ("profile", "پروفایل من"),
    ("hack", "حمله به هدف"),
    ("scan", "اسکن هدف"),
    ("block", "مسدودسازی هکر (پلیس)"),
    ("pay", "انتقال بایت"),
    ("panel", "پنل وب شخصی"),
    ("help", "راهنما"),
]


async def main() -> None:
    init_db()
    scheduler = build_scheduler()
    scheduler.start()
    loop = asyncio.get_running_loop()

    server = uvicorn.Server(uvicorn.Config(web_app, host=WEB_HOST, port=WEB_PORT, log_level="info"))
    web_task = loop.create_task(server.serve(), name="web")

    if not BOT_TOKEN:
        log.warning("BOT_TOKEN نیست: فقط پنل وب روی http://%s:%s اجرا می‌شود.", WEB_HOST, WEB_PORT)
        try:
            await web_task
        finally:
            scheduler.shutdown(wait=False)
        return

    bot = bot_layer.build_bot()
    dp = bot_layer.build_dispatcher()

    async def restrict(chat_id: int, user_id: int) -> None:
        await bot_layer.restrict_member(bot, chat_id, user_id)

    async def unrestrict(chat_id: int, user_id: int) -> None:
        await bot_layer.unrestrict_member(bot, chat_id, user_id)

    notify.set_mute_handlers(restrict, unrestrict)

    try:
        await bot.set_my_commands([BotCommand(command=c, description=d) for c, d in COMMANDS])
        log.info("Bot polling started; panel on http://%s:%s", WEB_HOST, WEB_PORT)
        await dp.start_polling(bot)
    finally:
        scheduler.shutdown(wait=False)
        server.should_exit = True
        await bot.session.close()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except (KeyboardInterrupt, SystemExit):
        pass
