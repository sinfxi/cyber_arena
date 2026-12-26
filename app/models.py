"""مدل داده بازی (SQLAlchemy 2.0)."""
from datetime import datetime, timezone

from sqlalchemy import BigInteger, Boolean, DateTime, ForeignKey, Integer, String, UniqueConstraint
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


def utcnow() -> datetime:
    """زمان فعلی UTC به صورت naive تا در SQLite و PostgreSQL یکسان باشد."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)  # Telegram ID
    username: Mapped[str] = mapped_column(String(64), default="")
    first_name: Mapped[str] = mapped_column(String(128), default="")
    team: Mapped[str] = mapped_column(String(16), default="none")  # none | hacker | police

    level: Mapped[int] = mapped_column(Integer, default=1)
    xp: Mapped[int] = mapped_column(Integer, default=0)
    bytes: Mapped[int] = mapped_column(Integer, default=100)
    points: Mapped[int] = mapped_column(Integer, default=0)

    heat: Mapped[int] = mapped_column(Integer, default=0)  # 0..100
    shield_tier: Mapped[int] = mapped_column(Integer, default=0)  # 0..3

    consecutive_losses: Mapped[int] = mapped_column(Integer, default=0)
    muted_until: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    mute_chat_id: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    hack_blocked_until: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)

    reactor_level: Mapped[int] = mapped_column(Integer, default=1)
    last_mined_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

    group_chat_id: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    group_title: Mapped[str] = mapped_column(String(128), default="")
    last_seen: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

    wins: Mapped[int] = mapped_column(Integer, default=0)
    hacks_ok: Mapped[int] = mapped_column(Integer, default=0)  # عملیات موفق (هک یا مسدودسازی)
    hacks_fail: Mapped[int] = mapped_column(Integer, default=0)

    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

    workshop: Mapped["Workshop"] = relationship(back_populates="user", uselist=False, lazy="selectin")
    inventory: Mapped[list["Inventory"]] = relationship(back_populates="user", lazy="selectin")

    @property
    def display(self) -> str:
        return f"@{self.username}" if self.username else (self.first_name or str(self.id))


class Workshop(Base):
    """کارگاه سرورسازی: هر قطعه سطح ۰ تا ۱۰ دارد."""
    __tablename__ = "workshops"

    user_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("users.id"), primary_key=True)
    cpu: Mapped[int] = mapped_column(Integer, default=0)
    cooler: Mapped[int] = mapped_column(Integer, default=0)
    network: Mapped[int] = mapped_column(Integer, default=0)
    storage: Mapped[int] = mapped_column(Integer, default=0)
    firewall: Mapped[int] = mapped_column(Integer, default=0)
    tracker: Mapped[int] = mapped_column(Integer, default=0)

    user: Mapped[User] = relationship(back_populates="workshop")


class Inventory(Base):
    __tablename__ = "inventories"
    __table_args__ = (UniqueConstraint("user_id", "item", name="uq_inventory_user_item"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("users.id"), index=True)
    item: Mapped[str] = mapped_column(String(32))
    qty: Mapped[int] = mapped_column(Integer, default=0)

    user: Mapped[User] = relationship(back_populates="inventory")


class HackLog(Base):
    """تاریخچه همه عملیات: حمله هکر، دفاع، مسدودسازی پلیس و حمله NPC."""
    __tablename__ = "hack_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    attacker_id: Mapped[int] = mapped_column(BigInteger, index=True)
    target_id: Mapped[int] = mapped_column(BigInteger, index=True)
    action: Mapped[str] = mapped_column(String(24))
    success: Mapped[bool] = mapped_column(Boolean, default=False)
    xp_gain: Mapped[int] = mapped_column(Integer, default=0)
    bytes_gain: Mapped[int] = mapped_column(Integer, default=0)
    chat_id: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)


class LoginToken(Base):
    """توکن یک‌بارمصرف ورود به پنل که ربات در چت خصوصی می‌فرستد."""
    __tablename__ = "login_tokens"

    token: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(BigInteger, index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime)
    used: Mapped[bool] = mapped_column(Boolean, default=False)
