"""تنظیمات مرکزی پروژه. همه مقادیر از متغیرهای محیطی خوانده می‌شوند."""
import os
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")

DATA_DIR = BASE_DIR / "data"
DATA_DIR.mkdir(exist_ok=True)

BOT_TOKEN = os.getenv("BOT_TOKEN", "").strip()
DATABASE_URL = os.getenv("DATABASE_URL", "").strip() or (
    f"sqlite:///{(DATA_DIR / 'game.db').as_posix()}"
)

PANEL_BASE_URL = os.getenv("PANEL_BASE_URL", "http://127.0.0.1:8000").rstrip("/")
WEB_HOST = os.getenv("WEB_HOST", "127.0.0.1")
WEB_PORT = int(os.getenv("WEB_PORT", "8000"))
SESSION_SECRET = os.getenv("SESSION_SECRET", "dev-insecure-secret-change-me")
SESSION_COOKIE = "cyber_arena_session"

ONLINE_WINDOW_SECONDS = 300  # کاربر تا ۵ دقیقه بعد از آخرین پیام آنلاین حساب می‌شود
