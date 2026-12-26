"""نمایش زمان به وقت تهران (UTC+03:30) بدون وابستگی به tzdata سیستم."""
from datetime import datetime, timedelta, timezone

TEHRAN = timezone(timedelta(hours=3, minutes=30))


def local(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(TEHRAN)


def fmt(dt: datetime | None, pattern: str = "%Y-%m-%d %H:%M") -> str:
    if dt is None:
        return "—"
    return local(dt).strftime(pattern)
