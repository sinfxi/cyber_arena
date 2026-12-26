"""پل بین منطق بازی و تلگرام برای اعمال محدودیت چت و رفع آن.

ربات در زمان اجرا توابع واقعی را ثبت می‌کند. اگر ربات اجرا نشود (مثلاً فقط پنل وب
برای توسعه)، این توابع بی‌صدا نادیده گرفته می‌شوند.
"""
import logging

log = logging.getLogger("cyber_arena.notify")

_restrict = None
_unrestrict = None


def set_mute_handlers(restrict_fn, unrestrict_fn) -> None:
    global _restrict, _unrestrict
    _restrict = restrict_fn
    _unrestrict = unrestrict_fn


async def apply_mutes(mutes: list[tuple[int, int]]) -> None:
    """محدود کردن کاربران به‌مدت ۲۰ دقیقه در گروه مربوطه."""
    if not _restrict or not mutes:
        return
    for chat_id, user_id in mutes:
        try:
            await _restrict(chat_id, user_id)
        except Exception:
            log.exception("restrict failed chat=%s user=%s", chat_id, user_id)


async def lift_mute(chat_id: int, user_id: int) -> bool:
    if not _unrestrict:
        return False
    try:
        await _unrestrict(chat_id, user_id)
        return True
    except Exception:
        log.exception("unrestrict failed chat=%s user=%s", chat_id, user_id)
        return False
