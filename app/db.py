"""موتور و نشست دیتابیس."""
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.config import DATABASE_URL

connect_args = {"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {}
engine = create_engine(DATABASE_URL, connect_args=connect_args, pool_pre_ping=True, future=True)
SessionLocal = sessionmaker(bind=engine, expire_on_commit=False, autoflush=False)


def init_db() -> None:
    """ساخت جدول‌ها در اولین اجرا."""
    from app import models  # noqa: F401  (ثبت مدل‌ها در متادیتا)
    from app.models import Base

    Base.metadata.create_all(bind=engine)
