"""ربات تلگرام (aiogram 3): رابط گروهی کوتاه و فشرده برای بازی."""
from __future__ import annotations

import html
import logging
from datetime import datetime, timedelta, timezone

from aiogram import Bot, Dispatcher, F, Router
from aiogram.client.default import DefaultBotProperties
from aiogram.dispatcher.middlewares.base import BaseMiddleware
from aiogram.enums import ParseMode
from aiogram.exceptions import TelegramBadRequest
from aiogram.filters import Command, CommandObject, CommandStart
from aiogram.types import CallbackQuery, ChatPermissions, ErrorEvent, InlineKeyboardButton, InlineKeyboardMarkup, Message
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import notify
from app.config import BOT_TOKEN, PANEL_BASE_URL
from app.db import SessionLocal
from app.game import engine
from app.game import rules as R
from app.models import User, utcnow
from app.timeutil import fmt

log = logging.getLogger("cyber_arena.bot")

esc = html.escape


# --------------------------------------------------------------------------
# میان‌افزار: نشست دیتابیس + ثبت آخرین بازدید و گروه کاربر
# --------------------------------------------------------------------------
class GameMiddleware(BaseMiddleware):
    async def __call__(self, handler, event, data):
        session = SessionLocal()
        data["session"] = session
        try:
            frm = getattr(event, "from_user", None)
            if frm is not None and not frm.is_bot:
                chat = event.chat if isinstance(event, Message) else getattr(event.message, "chat", None)
                user = engine.touch_user(
                    session, frm.id, frm.username, frm.first_name,
                    chat_id=chat.id if chat else None,
                    chat_type=chat.type if chat else "private",
                    chat_title=(chat.title or "") if chat else "",
                )
                data["user"] = user
            return await handler(event, data)
        finally:
            session.close()


# --------------------------------------------------------------------------
# کیبوردها
# --------------------------------------------------------------------------
def btn(text: str, data: str) -> InlineKeyboardButton:
    return InlineKeyboardButton(text=text, callback_data=data)


def kb_team() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(inline_keyboard=[[
        btn("👨‍💻 هکر", "team:hacker"), btn("👮 پلیس", "team:police"),
    ]])


def kb_menu() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(inline_keyboard=[
        [btn("👤 پروفایل", "me"), btn("⚔️ حمله", "attack")],
        [btn("🛒 فروشگاه", "shop"), btn("🛠 کارگاه", "ws")],
        [btn("📡 دیتاسنتر", "dc"), btn("🛡 سپر", "shield")],
        [btn("🖥 پنل", "panel"), btn("❓ راهنما", "help")],
    ])


def kb_back(target: str = "menu") -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(inline_keyboard=[[btn("🔙 بازگشت", target)]])


def kb_attacks(user: User) -> InlineKeyboardMarkup:
    rows, row = [], []
    for key, cfg in R.ATTACKS.items():
        lock = user.level < cfg["min_level"]
        label = f"{'🔒' if lock else '💣'} {cfg['fa']} | {cfg['cost']}B"
        row.append(btn(label, f"atk:{key}"))
        if len(row) == 2:
            rows.append(row)
            row = []
    if row:
        rows.append(row)
    rows.append([btn("🔙 بازگشت", "menu")])
    return InlineKeyboardMarkup(inline_keyboard=rows)


def kb_targets(targets: list[User], action: str) -> InlineKeyboardMarkup:
    rows = [[btn(f"L{t.level} | {t.display[:24]}", f"hit:{action}:{t.id}")] for t in targets]
    rows.append([btn("🔙 بازگشت", "attack")])
    return InlineKeyboardMarkup(inline_keyboard=rows)


def kb_shop() -> InlineKeyboardMarkup:
    rows = [[btn(f"{cfg['fa']} | {cfg['cost']}B", f"buy:{item}")] for item, cfg in R.SHOP.items()]
    rows.append([btn("🔙 بازگشت", "menu")])
    return InlineKeyboardMarkup(inline_keyboard=rows)


def kb_workshop(user: User) -> InlineKeyboardMarkup:
    ws = engine.ensure_workshop(user)
    rows, row = [], []
    for part, cfg in R.WORKSHOP_PARTS.items():
        lvl = getattr(ws, part)
        price = R.WORKSHOP_PARTS[part]["base_cost"] * (lvl + 1)
        label = f"{cfg['fa']} L{lvl}" + (f" | {price}B" if lvl < R.WORKSHOP_MAX else " | MAX")
        row.append(btn(label, f"up:{part}"))
        if len(row) == 2:
            rows.append(row)
            row = []
    if row:
        rows.append(row)
    rows.append([btn("🔙 بازگشت", "menu")])
    return InlineKeyboardMarkup(inline_keyboard=rows)


def kb_datacenter(user: User) -> InlineKeyboardMarkup:
    cost = engine.reactor_boost_cost(user.reactor_level)
    boost = f"⚡ تقویت راکتور | {cost}B" if user.reactor_level < R.REACTOR_MAX_LEVEL else "⚡ MAX"
    return InlineKeyboardMarkup(inline_keyboard=[[btn(boost, "boost")], [btn("🔙 بازگشت", "menu")]])


def kb_shield(user: User) -> InlineKeyboardMarkup:
    nxt = user.shield_tier + 1
    rows = []
    if nxt in R.SHIELD_COST:
        rows.append([btn(f"🛡 سپر {R.SHIELD_LABEL[nxt]} | {R.SHIELD_COST[nxt]}B", "sh:next")])
    rows.append([btn("🔙 بازگشت", "menu")])
    return InlineKeyboardMarkup(inline_keyboard=rows)


# --------------------------------------------------------------------------
# متن‌ها
# --------------------------------------------------------------------------
def menu_text(user: User) -> str:
    nxt = engine.xp_to_next(user)
    xp = f"{user.xp}/{nxt}" if nxt else "MAX"
    return (
        f"🖥 <b>پنل فرمان</b> | {R.TEAM_FA[user.team]}\n"
        f"L{user.level} | XP {xp} | {user.bytes}B | {user.points} امتیاز\n"
        f"Heat {user.heat}/100 | Shield {R.SHIELD_LABEL[user.shield_tier]}"
    )


def profile_text(user: User) -> str:
    ws = engine.ensure_workshop(user)
    nxt = engine.xp_to_next(user)
    xp = f"{user.xp}/{nxt}" if nxt else "MAX"
    shield = R.SHIELD_LABEL[user.shield_tier]
    blocked = ""
    if user.hack_blocked_until and user.hack_blocked_until > utcnow():
        blocked = f"\n🚔 قفل پلیس تا {fmt(user.hack_blocked_until, '%H:%M')}"
    return (
        f"👤 <b>{esc(user.display)}</b> | {R.TEAM_FA[user.team]}\n"
        f"Level {user.level} | XP {xp}\n"
        f"Bytes {user.bytes} | Points {user.points} | Wins {user.wins}\n"
        f"Heat {user.heat}/100 | Shield {shield} | Firewall L{ws.firewall}\n"
        f"Loss streak {user.consecutive_losses}/{R.LOSS_STREAK_LIMIT} | Ops {user.hacks_ok}{blocked}"
    )


def shop_text(user: User) -> str:
    lines = [f"🛒 <b>فروشگاه بدافزار</b> | موجودی: {user.bytes}B"]
    for item, cfg in R.SHOP.items():
        have = "" if cfg.get("instant") else f" (داری: {engine.item_qty(user, item)})"
        lines.append(f"• {cfg['fa']} — {cfg['cost']}B{have}\n  {cfg['desc']}")
    return "\n".join(lines)


def workshop_text(user: User) -> str:
    ws = engine.ensure_workshop(user)
    lines = [f"🛠 <b>کارگاه سرور</b> | {user.bytes}B | Ops {user.hacks_ok}"]
    for part, cfg in R.WORKSHOP_PARTS.items():
        lvl = getattr(ws, part)
        lines.append(f"• {cfg['fa']} L{lvl} — {cfg['effect']}")
    lines.append(f"هر سطح نیاز دارد: بایت + {R.WORKSHOP_OPS_PER_LEVEL}×سطح عملیات موفق")
    return "\n".join(lines)


def datacenter_text(user: User) -> str:
    now = utcnow()
    next_tick = user.last_mined_at + timedelta(hours=1)
    mins = max(0, int((next_tick - now).total_seconds() // 60))
    ws = engine.ensure_workshop(user)
    return (
        f"📡 <b>دیتاسنتر</b> | راکتور L{user.reactor_level}\n"
        f"⚡ تولید زنده: +{engine.reactor_rate(user)}B/ساعت\n"
        f"موجودی: {user.bytes}B | آخرین استخراج: {fmt(user.last_mined_at, '%H:%M')}\n"
        f"استخراج بعدی: {mins} دقیقه | مخزن L{ws.storage}\n"
        f"Heat {user.heat}/100 | خنک‌کننده L{ws.cooler} (-{5 * ws.cooler}/ساعت)\n"
        f"تقویت بعدی: {engine.reactor_boost_cost(user.reactor_level)}B + {user.reactor_level * R.REACTOR_BOOST_OPS_PER_LEVEL} عملیات موفق"
    )


def shield_text(user: User) -> str:
    nxt = user.shield_tier + 1
    lines = [f"🛡 <b>سپر سرور</b> | فعلی: {R.SHIELD_LABEL[user.shield_tier]} | {user.bytes}B"]
    if nxt in R.SHIELD_COST:
        lines.append(f"ارتقا به {R.SHIELD_LABEL[nxt]} با جلوگیری {int(R.SHIELD_PREVENT[nxt] * 100)}٪: {R.SHIELD_COST[nxt]}B")
    else:
        lines.append("سپر در بالاترین سطح است.")
    lines.append("دیوار آتش کارگاه هر سطح +3٪ دفاع می‌دهد.")
    return "\n".join(lines)


def scan_text(info: dict) -> str:
    shield = f"{info['shield_pct']} (دارد)" if info["has_shield"] else "ندارد"
    return (
        f"🔎 <b>SCAN</b> | {esc(info['display'])}\n"
        f"Team: {info['team_fa']} | Level: {info['level']}\n"
        f"Shield: {shield} | Firewall: L{info['firewall']}\n"
        f"وضعیت: {'آنلاین' if info['online'] else 'آفلاین'}"
        + (" | 🚔 قفل پلیس" if info["blocked"] else "")
    )


def help_text() -> str:
    return (
        "❓ <b>دستورها</b>\n"
        "/menu پنل فرمان | /profile پروفایل\n"
        "/hack حمله به هدف | /scan اسکن هدف\n"
        "/block مسدودسازی هکر (پلیس)\n"
        "/pay 50 @user انتقال بایت\n"
        "/panel پنل وب (چت خصوصی)\n"
        "هدف را ریپلای کن یا @username بنویس."
    )


def attack_text(res: dict) -> str:
    if res["success"]:
        lvl = f" | Level Up → {res['level_after']}" if res.get("level_after") else ""
        heat = " 🔥" if res["heat"] >= R.HEAT_HOT else ""
        return (
            f"💥 <b>{res['attack_fa']} موفق</b> | {esc(res['target'])}\n"
            f"Loot +{res['loot']}B | XP +{res['xp']}{lvl}\n"
            f"Heat {res['heat']}/100{heat}"
        )
    lines = [
        f"🛡 <b>{res['attack_fa']} دفع شد</b> | {esc(res['target'])}",
        f"Firewall/Shield مهار کرد | Heat {res['heat']}/100",
    ]
    if res.get("muted_self"):
        lines.append("⛔ ۲۰ باخت پیاپی: ۲۰ دقیقه سکوت در گروه")
    else:
        lines.append(f"باخت پیاپی: {res.get('losses', 0)}/{R.LOSS_STREAK_LIMIT}")
    return "\n".join(lines)


# --------------------------------------------------------------------------
# کمکی‌ها
# --------------------------------------------------------------------------
async def safe_edit(message: Message, text: str, kb: InlineKeyboardMarkup | None = None) -> None:
    try:
        await message.edit_text(text, reply_markup=kb)
    except TelegramBadRequest as exc:
        # اگر متن و دکمه‌ها تغییری نکرده‌اند، پیام تکراری نفرست
        if "message is not modified" in (exc.message or "").lower():
            return
        await message.answer(text, reply_markup=kb)


async def answer_menu(message: Message, user: User) -> None:
    await message.answer(menu_text(user), reply_markup=kb_menu())


def resolve_target(session: Session, message: Message, arg: str | None) -> User:
    """هدف را از ریپلای، @username یا ID عددی پیدا می‌کند."""
    replied = message.reply_to_message
    if replied is not None and replied.from_user is not None:
        target = session.get(User, replied.from_user.id)
        if target is None:
            raise engine.GameError("این کاربر هنوز در بازی ثبت نشده است.")
        return target
    token = (arg or "").strip().split(" ")[0] if (arg or "").strip() else ""
    if not token:
        raise engine.GameError("روی پیام هدف ریپلای کن یا @username را بنویس.")
    target = None
    if token.startswith("@"):
        target = session.scalar(select(User).where(func.lower(User.username) == token[1:].lower()))
    elif token.isdigit():
        target = session.get(User, int(token))
    if target is None:
        raise engine.GameError("کاربر پیدا نشد.")
    return target


def target_chat_id(message: Message) -> int | None:
    return message.chat.id if message.chat.type in ("group", "supergroup") else None


def login_link(session: Session, user: User) -> str:
    token = engine.create_login_token(session, user.id)
    return f"{PANEL_BASE_URL}/login?token={token}"


# --------------------------------------------------------------------------
# روتر
# --------------------------------------------------------------------------
def build_router() -> Router:
    router = Router(name="game")
    mw = GameMiddleware()
    router.message.middleware(mw)
    router.callback_query.middleware(mw)

    # ---------- /start ----------
    @router.message(CommandStart())
    async def cmd_start(message: Message, user: User, session: Session) -> None:
        if user.team == "none":
            await message.answer(
                "🖥 <b>CYBER ARENA</b>\nتیمت را انتخاب کن:\n"
                "👨‍💻 هکر: حمله، نفوذ، غنیمت بایت\n"
                "👮 پلیس: مسدودسازی هکرها",
                reply_markup=kb_team(),
            )
        else:
            await answer_menu(message, user)

    # ---------- /menu /profile /help ----------
    @router.message(Command("menu"))
    async def cmd_menu(message: Message, user: User, session: Session) -> None:
        mine = engine.mine_pending(session, user)
        session.commit()
        text = menu_text(user)
        if mine:
            text += f"\n⚡ راکتور: +{mine}B استخراج شد"
        await message.answer(text, reply_markup=kb_menu())

    @router.message(Command("profile", "me"))
    async def cmd_profile(message: Message, user: User, session: Session) -> None:
        gain = engine.mine_pending(session, user)
        session.commit()
        text = profile_text(user)
        if gain:
            text += f"\n⚡ راکتور: +{gain}B"
        await message.answer(text)

    @router.message(Command("help"))
    async def cmd_help(message: Message) -> None:
        await message.answer(help_text())

    # ---------- /hack ----------
    @router.message(Command("hack"))
    async def cmd_hack(message: Message, user: User) -> None:
        if user.team != "hacker":
            raise engine.GameError("فقط تیم هکر حمله دارد. /start برای انتخاب تیم.")
        await message.answer("💣 <b>حمله</b> | نوع حمله را انتخاب کن:", reply_markup=kb_attacks(user))

    # ---------- /scan ----------
    @router.message(Command("scan"))
    async def cmd_scan(message: Message, user: User, session: Session, command: CommandObject) -> None:
        target = resolve_target(session, message, command.args)
        await message.answer(scan_text(engine.scan_user(session, target)))

    # ---------- /block (پلیس) ----------
    @router.message(Command("block"))
    async def cmd_block(message: Message, user: User, session: Session, command: CommandObject) -> None:
        target = resolve_target(session, message, command.args)
        res = engine.block(session, user, target)
        await notify.apply_mutes(res["mutes"])
        if res["success"]:
            text = (
                f"🚔 <b>مسدودسازی موفق</b> | {esc(res['target'])}\n"
                f"Hack قفل شد ({R.BLOCK_DURATION_MINUTES} دقیقه) | XP +{res['xp']}"
            )
        else:
            text = f"🚔 مسدودسازی ناموفق | {esc(res['target'])}\n"
            if res.get("muted_self"):
                text += "⛔ ۲۰ باخت پیاپی: ۲۰ دقیقه سکوت در گروه"
            else:
                text += f"باخت پیاپی: {res['losses']}/{R.LOSS_STREAK_LIMIT}"
        await message.answer(text)

    # ---------- /pay ----------
    @router.message(Command("pay"))
    async def cmd_pay(message: Message, user: User, session: Session, command: CommandObject) -> None:
        tokens = (command.args or "").split()
        amount, target = None, None
        for tok in tokens:
            if tok.startswith("@"):
                target = session.scalar(select(User).where(func.lower(User.username) == tok[1:].lower()))
            elif tok.isdigit():
                amount = int(tok)
        if target is None and message.reply_to_message and message.reply_to_message.from_user:
            target = session.get(User, message.reply_to_message.from_user.id)
        if target is None:
            raise engine.GameError("شکل درست: ریپلای روی هدف + /pay 50 یا /pay 50 @user")
        if amount is None:
            raise engine.GameError("مبلغ بایت را بنویس. مثال: /pay 50 @user")
        res = engine.transfer(session, user, target, amount)
        await message.answer(f"💸 {res['amount']}B به {esc(res['to'])} منتقل شد | موجودی: {res['balance']}B")

    # ---------- /panel ----------
    @router.message(Command("panel"))
    async def cmd_panel(message: Message, user: User, session: Session) -> None:
        if message.chat.type != "private":
            await message.answer("🖥 برای پنل، ربات را خصوصی باز کن و /panel بزن.")
            return
        await message.answer(
            f"🖥 <b>پنل شخصی</b> (۱۰ دقیقه اعتبار):\n{login_link(session, user)}"
        )

    # ---------- callback: انتخاب تیم ----------
    @router.callback_query(F.data.startswith("team:"))
    async def cb_team(cb: CallbackQuery, user: User, session: Session) -> None:
        team = cb.data.split(":", 1)[1]
        engine.choose_team(session, user, team)
        await cb.answer(f"تیم: {R.TEAM_FA[team]}")
        await safe_edit(cb.message, menu_text(user), kb_menu())

    # ---------- callback: منو ----------
    @router.callback_query(F.data == "menu")
    async def cb_menu(cb: CallbackQuery, user: User, session: Session) -> None:
        await cb.answer()
        await safe_edit(cb.message, menu_text(user), kb_menu())

    @router.callback_query(F.data == "me")
    async def cb_me(cb: CallbackQuery, user: User, session: Session) -> None:
        await cb.answer()
        await safe_edit(cb.message, profile_text(user), kb_back())

    @router.callback_query(F.data == "help")
    async def cb_help(cb: CallbackQuery) -> None:
        await cb.answer()
        await safe_edit(cb.message, help_text(), kb_back())

    # ---------- callback: حمله ----------
    @router.callback_query(F.data == "attack")
    async def cb_attack(cb: CallbackQuery, user: User) -> None:
        if user.team != "hacker":
            await cb.answer("فقط تیم هکر حمله دارد.", show_alert=True)
            return
        await cb.answer()
        await safe_edit(cb.message, "💣 <b>حمله</b> | نوع حمله را انتخاب کن:", kb_attacks(user))

    @router.callback_query(F.data.startswith("atk:"))
    async def cb_pick_target(cb: CallbackQuery, user: User, session: Session) -> None:
        action = cb.data.split(":", 1)[1]
        cfg = R.ATTACKS.get(action)
        if cfg is None:
            await cb.answer("حمله نامعتبر.", show_alert=True)
            return
        if user.team != "hacker":
            await cb.answer("فقط تیم هکر حمله دارد.", show_alert=True)
            return
        if user.level < cfg["min_level"]:
            await cb.answer(f"این حمله از سطح {cfg['min_level']} باز می‌شود.", show_alert=True)
            return
        chat_id = target_chat_id(cb.message)
        targets = engine.list_targets(session, user, chat_id)
        if not targets:
            await cb.answer("هیچ هدفی در این گروه ثبت نشده. اعضا اول /start بزنند.", show_alert=True)
            return
        await cb.answer()
        await safe_edit(
            cb.message,
            f"🎯 <b>{cfg['fa']}</b> | هزینه {cfg['cost']}B | موفقیت پایه {int(cfg['success'] * 100)}٪\nهدف را انتخاب کن:",
            kb_targets(targets, action),
        )

    @router.callback_query(F.data.startswith("hit:"))
    async def cb_hit(cb: CallbackQuery, user: User, session: Session) -> None:
        _, action, tid = cb.data.split(":")
        target = session.get(User, int(tid))
        if target is None:
            await cb.answer("هدف پیدا نشد.", show_alert=True)
            return
        res = engine.attack(session, user, target, action)
        await notify.apply_mutes(res["mutes"])
        res["level_after"] = user.level if res["levels"] else 0
        await cb.answer("💥 موفق" if res["success"] else "🛡 دفع شد")
        await safe_edit(cb.message, attack_text(res), kb_back())

    # ---------- callback: فروشگاه ----------
    @router.callback_query(F.data == "shop")
    async def cb_shop(cb: CallbackQuery, user: User) -> None:
        await cb.answer()
        await safe_edit(cb.message, shop_text(user), kb_shop())

    @router.callback_query(F.data.startswith("buy:"))
    async def cb_buy(cb: CallbackQuery, user: User, session: Session) -> None:
        item = cb.data.split(":", 1)[1]
        res = engine.shop_buy(session, user, item)
        await cb.answer(f"✅ {res['item']} | {res['msg']}")
        await safe_edit(cb.message, shop_text(user), kb_shop())

    # ---------- callback: کارگاه ----------
    @router.callback_query(F.data == "ws")
    async def cb_ws(cb: CallbackQuery, user: User) -> None:
        await cb.answer()
        await safe_edit(cb.message, workshop_text(user), kb_workshop(user))

    @router.callback_query(F.data.startswith("up:"))
    async def cb_up(cb: CallbackQuery, user: User, session: Session) -> None:
        part = cb.data.split(":", 1)[1]
        res = engine.workshop_upgrade(session, user, part)
        await cb.answer(f"🛠 {res['fa']} → L{res['level']}")
        await safe_edit(cb.message, workshop_text(user), kb_workshop(user))

    # ---------- callback: دیتاسنتر ----------
    @router.callback_query(F.data == "dc")
    async def cb_dc(cb: CallbackQuery, user: User, session: Session) -> None:
        gain = engine.mine_pending(session, user)
        session.commit()
        if gain:
            await cb.answer(f"⚡ +{gain}B استخراج شد")
        else:
            await cb.answer()
        await safe_edit(cb.message, datacenter_text(user), kb_datacenter(user))

    @router.callback_query(F.data == "boost")
    async def cb_boost(cb: CallbackQuery, user: User, session: Session) -> None:
        res = engine.reactor_boost(session, user)
        await cb.answer(f"⚡ راکتور L{res['level']} | {res['rate']}B/ساعت")
        await safe_edit(cb.message, datacenter_text(user), kb_datacenter(user))

    # ---------- callback: سپر ----------
    @router.callback_query(F.data == "shield")
    async def cb_shield(cb: CallbackQuery, user: User) -> None:
        await cb.answer()
        await safe_edit(cb.message, shield_text(user), kb_shield(user))

    @router.callback_query(F.data == "sh:next")
    async def cb_shield_buy(cb: CallbackQuery, user: User, session: Session) -> None:
        res = engine.buy_shield(session, user)
        await cb.answer(f"🛡 سپر ارتقا یافت: {res['label']}")
        await safe_edit(cb.message, shield_text(user), kb_shield(user))

    # ---------- callback: پنل ----------
    @router.callback_query(F.data == "panel")
    async def cb_panel(cb: CallbackQuery, user: User, session: Session) -> None:
        is_private = cb.message.chat.type == "private"
        if not is_private:
            await cb.answer("برای پنل، ربات را خصوصی باز کن و /panel بزن.", show_alert=True)
            return
        link = login_link(session, user)
        await cb.answer(url=link)

    return router


async def on_error(event: ErrorEvent) -> bool:
    """خطاهای قوانین بازی را به کاربر نشان می‌دهد؛ بقیه خطاها را لاگ می‌کند."""
    exception = event.exception
    if isinstance(exception, engine.GameError):
        update = event.update
        cb = update.callback_query
        if cb is not None:
            try:
                await cb.answer(f"⛔ {exception}", show_alert=True)
            except TelegramBadRequest:
                pass
        elif update.message is not None:
            try:
                await update.message.answer(f"⛔ {exception}")
            except TelegramBadRequest:
                pass
        return True
    log.error("unhandled bot error", exc_info=exception)
    return True


# --------------------------------------------------------------------------
# محدودیت چت ۲۰ دقیقه‌ای (توسط notify از منطق بازی و زمان‌بند صدا زده می‌شود)
# --------------------------------------------------------------------------
def _open_permissions() -> ChatPermissions:
    try:
        return ChatPermissions(
            can_send_messages=True, can_send_audios=True, can_send_documents=True,
            can_send_photos=True, can_send_videos=True, can_send_video_notes=True,
            can_send_voice_notes=True, can_send_polls=True, can_send_other_messages=True,
            can_add_web_page_previews=True, can_invite_users=True,
        )
    except TypeError:  # سازگاری با نسخه‌های قدیمی‌تر aiogram
        return ChatPermissions(can_send_messages=True)


async def restrict_member(bot: Bot, chat_id: int, user_id: int) -> None:
    """کاربر ۲۰ دقیقه فقط در همان گروه نمی‌تواند پیام بفرستد (از گروه حذف نمی‌شود)."""
    until = datetime.now(timezone.utc) + timedelta(minutes=R.MUTE_MINUTES)
    try:
        await bot.restrict_chat_member(
            chat_id, user_id,
            permissions=ChatPermissions(can_send_messages=False),
            until_date=until,
        )
    except TelegramBadRequest as exc:
        log.warning("restrict failed chat=%s user=%s: %s", chat_id, user_id, exc.message)


async def unrestrict_member(bot: Bot, chat_id: int, user_id: int) -> None:
    try:
        await bot.restrict_chat_member(chat_id, user_id, permissions=_open_permissions())
    except TelegramBadRequest as exc:
        log.warning("unrestrict failed chat=%s user=%s: %s", chat_id, user_id, exc.message)


def build_bot() -> Bot:
    if not BOT_TOKEN:
        raise RuntimeError("BOT_TOKEN تنظیم نشده است. فایل .env را بسازید.")
    return Bot(BOT_TOKEN, default=DefaultBotProperties(parse_mode=ParseMode.HTML))


def build_dispatcher() -> Dispatcher:
    dp = Dispatcher()
    dp.include_router(build_router())
    dp.errors.register(on_error)
    return dp
