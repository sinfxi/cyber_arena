"""منطق اصلی بازی. ربات تلگرام و پنل وب هر دو فقط این توابع را صدا می‌زنند.

هر تابع یک Session می‌گیرد، قوانین را اعتبارسنجی می‌کند، تغییرات را commit می‌کند
و یک دیکشنری نتیجه برمی‌گرداند. خطای قوانین با GameError برگردانده می‌شود.
"""
from __future__ import annotations

import random
import secrets
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import ONLINE_WINDOW_SECONDS
from app.game import rules as R
from app.models import HackLog, Inventory, LoginToken, User, Workshop, utcnow


class GameError(Exception):
    """خطای قابل نمایش به کاربر (قوانین بازی)."""


# --------------------------------------------------------------------------
# کاربر و ابزارهای پایه
# --------------------------------------------------------------------------
def touch_user(
    session: Session,
    user_id: int,
    username: str | None = None,
    first_name: str | None = None,
    chat_id: int | None = None,
    chat_type: str = "private",
    chat_title: str = "",
) -> User:
    """ثبت یا به‌روزرسانی کاربر از روی پیام تلگرام (آخرین بازدید، نام، گروه)."""
    user = session.get(User, user_id)
    if user is None:
        user = User(id=user_id, bytes=R.START_BYTES, workshop=Workshop())
        session.add(user)
    if username is not None:
        user.username = username
    if first_name is not None:
        user.first_name = first_name
    user.last_seen = utcnow()
    if chat_type in ("group", "supergroup") and chat_id:
        user.group_chat_id = chat_id
        if chat_title:
            user.group_title = chat_title
    session.commit()
    return user


def get_user(session: Session, user_id: int) -> User | None:
    return session.get(User, user_id)


def ensure_workshop(user: User) -> Workshop:
    if user.workshop is None:
        user.workshop = Workshop()
    return user.workshop


def is_online(user: User) -> bool:
    return (utcnow() - user.last_seen).total_seconds() <= ONLINE_WINDOW_SECONDS


def xp_to_next(user: User) -> int:
    return R.XP_PER_LEVEL * user.level if user.level < R.MAX_LEVEL else 0


def add_xp(user: User, amount: int) -> int:
    """XP اضافه می‌کند و تعداد سطح‌های گرفته‌شده را برمی‌گرداند."""
    user.xp += max(0, amount)
    gained = 0
    while user.level < R.MAX_LEVEL and user.xp >= R.XP_PER_LEVEL * user.level:
        user.xp -= R.XP_PER_LEVEL * user.level
        user.level += 1
        gained += 1
    return gained


def wealth(user: User) -> int:
    """ثروت = بایت + ارزش دارایی‌ها (سپر، سطح راکتور، قطعات کارگاه)."""
    ws = user.workshop
    asset = sum(R.SHIELD_COST[t] for t in range(1, user.shield_tier + 1))
    asset += (user.reactor_level - 1) * R.REACTOR_BOOST_BASE_COST
    if ws:
        for part, cfg in R.WORKSHOP_PARTS.items():
            lvl = getattr(ws, part)
            asset += cfg["base_cost"] * lvl * (lvl + 1) // 2
    return user.bytes + asset


# --------------------------------------------------------------------------
# تیم و انتخاب هدف
# --------------------------------------------------------------------------
def choose_team(session: Session, user: User, team: str) -> None:
    if team not in ("hacker", "police"):
        raise GameError("تیم نامعتبر است.")
    if user.team != "none":
        raise GameError(f"تیم شما از قبل مشخص است: {R.TEAM_FA[user.team]}")
    user.team = team
    session.commit()


def list_targets(session: Session, user: User, chat_id: int | None = None, limit: int = 10) -> list[User]:
    """اهداف قابل حمله: اعضای همین گروه (یا همه کاربران در چت خصوصی)."""
    stmt = select(User).where(User.id != user.id, User.team != "none")
    if chat_id is not None and chat_id < 0:
        stmt = stmt.where(User.group_chat_id == chat_id)
    stmt = stmt.order_by(User.level.desc(), User.last_seen.desc()).limit(limit)
    return list(session.scalars(stmt))


def scan_user(session: Session, target: User) -> dict:
    """نتیجه اسکن هدف: تیم، سطح، سپر و دیوار آتش."""
    ws = ensure_workshop(target)
    return {
        "id": target.id,
        "display": target.display,
        "team": target.team,
        "team_fa": R.TEAM_FA[target.team],
        "level": target.level,
        "shield_tier": target.shield_tier,
        "shield_pct": R.SHIELD_LABEL[target.shield_tier],
        "has_shield": target.shield_tier > 0,
        "firewall": ws.firewall,
        "tracker": ws.tracker,
        "online": is_online(target),
        "heat": target.heat,
        "blocked": bool(target.hack_blocked_until and target.hack_blocked_until > utcnow()),
    }


# --------------------------------------------------------------------------
# باخت پیاپی و محدودیت ۲۰ دقیقه‌ای
# --------------------------------------------------------------------------
def _register_loss(user: User, chat_id: int | None = None) -> tuple[int, int] | None:
    """یک باخت پیاپی ثبت می‌کند. اگر به ۲۰ رسید، محدودیت را برمی‌گرداند."""
    user.consecutive_losses += 1
    if user.consecutive_losses >= R.LOSS_STREAK_LIMIT:
        user.consecutive_losses = 0
        chat = chat_id or user.group_chat_id
        user.muted_until = utcnow() + timedelta(minutes=R.MUTE_MINUTES)
        user.mute_chat_id = chat
        if chat:
            return (chat, user.id)
    return None


# --------------------------------------------------------------------------
# دفاع
# --------------------------------------------------------------------------
def defense_chance(target: User) -> float:
    """احتمال جلوگیری از هک: سپر + دیوار آتش + مزیت تیم پلیس."""
    ws = ensure_workshop(target)
    d = R.SHIELD_PREVENT[target.shield_tier] + 0.03 * ws.firewall
    if target.team == "police":
        d += R.POLICE_DEFENSE_BONUS
    return min(d, 0.95)


def estimate_chance(attacker: User, target: User, action: str) -> int:
    """تخمین درصد موفقیت حمله برای نمایش در پنل (بدون بدافزار)."""
    cfg = R.ATTACKS.get(action)
    if cfg is None:
        return 0
    ws = ensure_workshop(attacker)
    base = cfg["success"] + 0.06 * ws.cpu
    if attacker.heat >= R.HEAT_HOT:
        base *= 0.5
    chance = max(0.02, min(base, 1.0) * (1.0 - defense_chance(target)))
    return round(chance * 100)


def _log(session: Session, attacker_id: int, target_id: int, action: str, success: bool,
         xp_gain: int = 0, bytes_gain: int = 0, chat_id: int | None = None) -> None:
    session.add(HackLog(
        attacker_id=attacker_id, target_id=target_id, action=action, success=success,
        xp_gain=xp_gain, bytes_gain=bytes_gain, chat_id=chat_id, created_at=utcnow(),
    ))


# --------------------------------------------------------------------------
# انبار
# --------------------------------------------------------------------------
def item_qty(user: User, item: str) -> int:
    return sum(inv.qty for inv in user.inventory if inv.item == item)


def _change_item(user: User, item: str, delta: int) -> None:
    for inv in user.inventory:
        if inv.item == item:
            inv.qty += delta
            return
    if delta > 0:
        user.inventory.append(Inventory(item=item, qty=delta))


def inventory_map(user: User) -> dict[str, int]:
    return {item: item_qty(user, item) for item in R.SHOP if not R.SHOP[item].get("instant")}


# --------------------------------------------------------------------------
# حمله هکر
# --------------------------------------------------------------------------
def attack(session: Session, attacker: User, target: User, action: str, malware: str | None = None) -> dict:
    cfg = R.ATTACKS.get(action)
    if cfg is None:
        raise GameError("نوع حمله نامعتبر است.")
    if attacker.team != "hacker":
        raise GameError("فقط تیم هکر می‌تواند حمله کند.")
    if attacker.id == target.id:
        raise GameError("روی خودت که حمله نمی‌کنی!")
    if target.team == "none":
        raise GameError("این کاربر هنوز تیمی انتخاب نکرده است.")
    if attacker.level < cfg["min_level"]:
        raise GameError(f"این حمله از سطح {cfg['min_level']} باز می‌شود.")
    now = utcnow()
    if attacker.hack_blocked_until and attacker.hack_blocked_until > now:
        left = int((attacker.hack_blocked_until - now).total_seconds() // 60) + 1
        raise GameError(f"سیستم شما توسط پلیس قفل است. {left} دقیقه صبر کن.")
    if attacker.bytes < cfg["cost"]:
        raise GameError(f"بایت کافی نیست. هزینه: {cfg['cost']}")
    if attacker.heat >= R.HEAT_MAX:
        raise GameError("سرور داغ است (100). خنک‌کننده بخر.")

    # بدافزار (اختیاری، از فروشگاه)
    bonus, loot_mult, guaranteed = 0.0, 1.0, False
    if malware:
        mcfg = R.SHOP.get(malware)
        if not mcfg or mcfg.get("instant"):
            raise GameError("بدافزار نامعتبر است.")
        if item_qty(attacker, malware) <= 0:
            raise GameError("این بدافزار را نداری.")
        _change_item(attacker, malware, -1)
        bonus = mcfg["bonus"]
        loot_mult = mcfg["loot_mult"]
        guaranteed = bool(mcfg.get("guaranteed"))

    a_ws = ensure_workshop(attacker)
    t_ws = ensure_workshop(target)
    attacker.bytes -= cfg["cost"]
    chat_id = attacker.group_chat_id or target.group_chat_id

    # محاسبه شانس موفقیت
    hot = attacker.heat >= R.HEAT_HOT
    if guaranteed:
        base = 1.0
    else:
        base = cfg["success"] + bonus + 0.06 * a_ws.cpu
    if hot and not guaranteed:
        base *= 0.5
    prevent = defense_chance(target)
    chance = max(0.02, min(base, 1.0) * (1.0 - prevent))
    success = random.random() < chance
    mutes: list[tuple[int, int]] = []
    result = {
        "action": action, "attack_fa": cfg["fa"], "target": target.display, "target_id": target.id,
        "success": success, "chance": round(chance * 100), "malware": malware, "mutes": mutes,
        "xp": 0, "levels": 0, "loot": 0, "heat": 0, "losses": 0, "muted_self": False,
    }

    if success:
        lo, hi = cfg["loot"]
        loot = random.randint(lo, hi) * (1.0 + 0.10 * a_ws.network) * loot_mult
        if hot:
            loot *= 0.5
        loot = max(0, min(int(loot), target.bytes))
        target.bytes -= loot
        attacker.bytes += loot
        attacker.points += cfg["xp"] // 2
        target.points = max(0, target.points - 5)
        levels = add_xp(attacker, cfg["xp"])
        attacker.hacks_ok += 1
        attacker.wins += 1
        attacker.consecutive_losses = 0
        attacker.heat = min(R.HEAT_MAX, attacker.heat + cfg["heat"])
        _log(session, attacker.id, target.id, action, True, cfg["xp"], loot, chat_id)

        # هدف هک شده = باخت پیاپی برای هدف
        muted = _register_loss(target, chat_id)
        if muted:
            mutes.append(muted)
        result.update(xp=cfg["xp"], levels=levels, loot=loot, heat=attacker.heat, success=True)
    else:
        attacker.consecutive_losses += 1
        attacker.points = max(0, attacker.points - 1)
        attacker.hacks_fail += 1
        attacker.heat = min(R.HEAT_MAX, attacker.heat + cfg["heat"] // 2)
        target.consecutive_losses = 0  # دفاع موفق، باخت پیاپی هدف را صفر می‌کند
        _log(session, attacker.id, target.id, action, False, 0, 0, chat_id)
        muted = None
        if attacker.consecutive_losses >= R.LOSS_STREAK_LIMIT:
            muted = _register_loss(attacker, chat_id)
            result["muted_self"] = muted is not None
            if muted:
                mutes.append(muted)
        result.update(heat=attacker.heat, losses=attacker.consecutive_losses, success=False)

    session.commit()
    return result


# --------------------------------------------------------------------------
# مسدودسازی پلیس
# --------------------------------------------------------------------------
def block(session: Session, officer: User, target: User) -> dict:
    if officer.team != "police":
        raise GameError("فقط تیم پلیس می‌تواند مسدودسازی کند.")
    if officer.id == target.id:
        raise GameError("خودت را که مسدود نمی‌کنی!")
    if target.team != "hacker":
        raise GameError("این کاربر هکر نیست.")
    if officer.bytes < R.BLOCK_COST:
        raise GameError(f"بایت کافی نیست. هزینه: {R.BLOCK_COST}")
    now = utcnow()
    if target.hack_blocked_until and target.hack_blocked_until > now:
        raise GameError("هدف از قبل مسدود است.")

    o_ws = ensure_workshop(officer)
    chance = min(R.BLOCK_MAX_CHANCE, R.BLOCK_BASE_CHANCE + R.BLOCK_TRACKER_BONUS * o_ws.tracker)
    officer.bytes -= R.BLOCK_COST
    chat_id = officer.group_chat_id or target.group_chat_id
    success = random.random() < chance
    mutes: list[tuple[int, int]] = []
    result = {"target": target.display, "target_id": target.id, "success": success,
              "chance": round(chance * 100), "mutes": mutes, "xp": 0, "levels": 0}

    if success:
        target.hack_blocked_until = now + timedelta(minutes=R.BLOCK_DURATION_MINUTES)
        target.points = max(0, target.points - R.POLICE_BLOCK_FINE)
        officer.points += R.POLICE_BLOCK_POINTS
        officer.hacks_ok += 1
        officer.wins += 1
        officer.consecutive_losses = 0
        levels = add_xp(officer, R.POLICE_BLOCK_XP)
        _log(session, officer.id, target.id, "block", True, R.POLICE_BLOCK_XP, 0, chat_id)
        result.update(xp=R.POLICE_BLOCK_XP, levels=levels)
    else:
        officer.hacks_fail += 1
        muted = _register_loss(officer, chat_id)
        if muted:
            mutes.append(muted)
        _log(session, officer.id, target.id, "block", False, 0, 0, chat_id)
        result["losses"] = officer.consecutive_losses
        result["muted_self"] = muted is not None
    session.commit()
    return result


# --------------------------------------------------------------------------
# انتقال بایت
# --------------------------------------------------------------------------
def transfer(session: Session, sender: User, target: User, amount: int) -> dict:
    if sender.id == target.id:
        raise GameError("به خودت که انتقال نمی‌دهی!")
    if amount <= 0:
        raise GameError("مبلغ باید بزرگ‌تر از صفر باشد.")
    if sender.bytes < amount:
        raise GameError("بایت کافی نداری.")
    sender.bytes -= amount
    target.bytes += amount
    _log(session, sender.id, target.id, "transfer", True, 0, amount, sender.group_chat_id)
    session.commit()
    return {"to": target.display, "amount": amount, "balance": sender.bytes}


# --------------------------------------------------------------------------
# فروشگاه، سپر، کارگاه، دیتاسنتر
# --------------------------------------------------------------------------
def shop_buy(session: Session, user: User, item: str) -> dict:
    cfg = R.SHOP.get(item)
    if cfg is None:
        raise GameError("کالای نامعتبر است.")
    if user.bytes < cfg["cost"]:
        raise GameError(f"بایت کافی نیست. قیمت: {cfg['cost']}")
    user.bytes -= cfg["cost"]
    if cfg.get("instant"):  # خنک‌کننده
        before = user.heat
        user.heat = max(0, user.heat - R.COOLER_HEAT_DROP)
        msg = f"دما: {before} → {user.heat}"
    else:
        _change_item(user, item, 1)
        msg = f"{cfg['fa']} در انبار: {item_qty(user, item)}"
    session.commit()
    return {"item": cfg["fa"], "msg": msg, "balance": user.bytes}


def buy_shield(session: Session, user: User) -> dict:
    """ارتقای سپر به سطح بعدی: 10٪ → 50٪ → 80٪."""
    next_tier = user.shield_tier + 1
    if next_tier not in R.SHIELD_COST:
        raise GameError("سپر شما در بالاترین سطح است (80٪).")
    cost = R.SHIELD_COST[next_tier]
    if user.bytes < cost:
        raise GameError(f"بایت کافی نیست. قیمت سپر {R.SHIELD_LABEL[next_tier]}: {cost}")
    user.bytes -= cost
    user.shield_tier = next_tier
    session.commit()
    return {"tier": next_tier, "label": R.SHIELD_LABEL[next_tier], "balance": user.bytes}


def upgrade_cost(part: str, current_level: int) -> int:
    return R.WORKSHOP_PARTS[part]["base_cost"] * (current_level + 1)


def workshop_upgrade(session: Session, user: User, part: str) -> dict:
    cfg = R.WORKSHOP_PARTS.get(part)
    if cfg is None:
        raise GameError("قطعه نامعتبر است.")
    ws = ensure_workshop(user)
    level = getattr(ws, part)
    if level >= R.WORKSHOP_MAX:
        raise GameError("این قطعه در بالاترین سطح است.")
    cost = upgrade_cost(part, level)
    need_ops = (level + 1) * R.WORKSHOP_OPS_PER_LEVEL
    if user.bytes < cost:
        raise GameError(f"بایت کافی نیست. هزینه: {cost}")
    if user.hacks_ok < need_ops:
        raise GameError(f"عملیات موفق کافی نیست. لازم: {need_ops} | تو: {user.hacks_ok}")
    user.bytes -= cost
    setattr(ws, part, level + 1)
    session.commit()
    return {"part": part, "fa": cfg["fa"], "level": level + 1, "balance": user.bytes}


def reactor_rate(user: User) -> int:
    """تولید بایت در ساعت: پایه 200 + مخزن + ضریب سطح راکتور."""
    ws = ensure_workshop(user)
    base = R.REACTOR_BASE + 10 * ws.storage
    return int(base * (1 + 0.25 * (user.reactor_level - 1)))


def reactor_boost_cost(reactor_level: int) -> int:
    return R.REACTOR_BOOST_BASE_COST * reactor_level


def reactor_boost(session: Session, user: User) -> dict:
    if user.reactor_level >= R.REACTOR_MAX_LEVEL:
        raise GameError("راکتور در بالاترین سطح است.")
    cost = reactor_boost_cost(user.reactor_level)
    need_ops = user.reactor_level * R.REACTOR_BOOST_OPS_PER_LEVEL
    if user.bytes < cost:
        raise GameError(f"بایت کافی نیست. هزینه: {cost}")
    if user.hacks_ok < need_ops:
        raise GameError(f"عملیات موفق کافی نیست. لازم: {need_ops} | تو: {user.hacks_ok}")
    user.bytes -= cost
    user.reactor_level += 1
    session.commit()
    return {"level": user.reactor_level, "rate": reactor_rate(user), "balance": user.bytes}


def mine_pending(session: Session, user: User) -> int:
    """استخراج بایت برای ساعت‌های کامل گذشته (حداکثر ۲۴ ساعت)."""
    elapsed = int((utcnow() - user.last_mined_at).total_seconds() // 3600)
    if elapsed <= 0:
        return 0
    elapsed = min(elapsed, R.REACTOR_MINE_CAP_HOURS)
    gain = elapsed * reactor_rate(user)
    user.bytes += gain
    user.last_mined_at += timedelta(hours=elapsed)
    return gain


def cool_passive(user: User) -> int:
    """خنک‌سازی خودکار ساعتی با خنک‌کننده کارگاه."""
    ws = ensure_workshop(user)
    before = user.heat
    user.heat = max(0, user.heat - 5 * ws.cooler)
    return before - user.heat


# --------------------------------------------------------------------------
# حمله هکرهای رقیب (NPC) بر اساس سطح
# --------------------------------------------------------------------------
def raid_chance(user: User) -> float:
    if user.team == "none" or user.level < R.RAID_MIN_LEVEL:
        return 0.0
    return min(R.RAID_MAX_CHANCE, R.RAID_CHANCE_PER_LEVEL * user.level)


def npc_raid(session: Session, user: User) -> dict | None:
    """یک هکر رقیب به کاربر حمله می‌کند. اگر کاربر برای حمله انتخاب نشود None."""
    if random.random() >= raid_chance(user):
        return None
    power = R.RAID_BASE_POWER + R.RAID_POWER_PER_LEVEL * user.level
    chance = max(0.05, min(0.90, power - defense_chance(user)))
    hacked = random.random() < chance
    mutes: list[tuple[int, int]] = []
    out = {"user": user, "hacked": hacked, "bytes": 0, "xp": 0, "mutes": mutes, "chance": round(chance * 100)}
    if hacked:
        loss = min(user.bytes, max(5, int(user.bytes * 0.10) + user.level * 3))
        user.bytes -= loss
        user.points = max(0, user.points - 5)
        _log(session, 0, user.id, "npc_raid", True, 0, -loss, user.group_chat_id)
        muted = _register_loss(user)
        if muted:
            mutes.append(muted)
        out["bytes"] = loss
    else:
        user.points += 3
        user.consecutive_losses = 0
        add_xp(user, 5)
        _log(session, 0, user.id, "npc_raid", False, 5, 0, user.group_chat_id)
        out["xp"] = 5
    session.commit()
    return out


# --------------------------------------------------------------------------
# توکن ورود به پنل
# --------------------------------------------------------------------------
def create_login_token(session: Session, user_id: int) -> str:
    token = secrets.token_urlsafe(24)
    session.add(LoginToken(token=token, user_id=user_id, expires_at=utcnow() + timedelta(minutes=10)))
    session.commit()
    return token


def redeem_login_token(session: Session, token: str) -> int | None:
    row = session.get(LoginToken, token)
    if row is None or row.used or row.expires_at < utcnow():
        return None
    row.used = True
    session.commit()
    return row.user_id
