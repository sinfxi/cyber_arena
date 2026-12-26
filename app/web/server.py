"""پنل شخصی وب (FastAPI): داشبورد، اعضای گروه، اسکن هدف و شروع حمله."""
from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from datetime import timedelta
from pathlib import Path
from urllib.parse import quote

from fastapi import Depends, FastAPI, Form, Request
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.templating import Jinja2Templates
from itsdangerous import BadSignature, URLSafeTimedSerializer
from sqlalchemy import desc, select
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app import notify
from app.config import PANEL_BASE_URL, SESSION_COOKIE, SESSION_SECRET
from app.db import SessionLocal, init_db
from app.game import engine
from app.game import rules as R
from app.models import HackLog, User, utcnow
from app.timeutil import fmt

log = logging.getLogger("cyber_arena.web")

ACTION_FA = {k: v["fa"] for k, v in R.ATTACKS.items()} | {
    "block": "مسدودسازی پلیس", "transfer": "انتقال بایت", "npc_raid": "حمله هکر رقیب",
}

templates = Jinja2Templates(directory=str(Path(__file__).parent / "templates"))
templates.env.globals.update(rules=R, fmt_time=fmt)
serializer = URLSafeTimedSerializer(SESSION_SECRET, salt="cyber-arena-panel")


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    yield


app = FastAPI(title="Cyber Arena Panel", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


# --------------------------------------------------------------------------
# نشست و احراز هویت
# --------------------------------------------------------------------------
def get_db():
    session = SessionLocal()
    try:
        yield session
    finally:
        session.close()


def session_user_id(request: Request) -> int | None:
    raw = request.cookies.get(SESSION_COOKIE)
    if not raw:
        return None
    try:
        data = serializer.loads(raw, max_age=7 * 24 * 3600)
    except BadSignature:
        return None
    return data.get("uid")


def require_user(request: Request, session: Session = Depends(get_db)) -> User | RedirectResponse:
    uid = session_user_id(request)
    user = session.get(User, uid) if uid else None
    if user is None:
        return RedirectResponse("/login", status_code=303)
    return user


def _account(session: Session, user: User) -> dict:
    """داده‌های مشترک داشبورد: کارگاه، سپر، راکتور و اعضای گروه."""
    ws = engine.ensure_workshop(user)
    now = utcnow()
    minutes_left = max(0, int(((user.last_mined_at + timedelta(hours=1)) - now).total_seconds() // 60))
    return {
        "user": user,
        "workshop": ws,
        "parts": {part: getattr(ws, part) for part in R.WORKSHOP_PARTS},
        "wealth": engine.wealth(user),
        "xp_next": engine.xp_to_next(user),
        "team_fa": R.TEAM_FA[user.team],
        "shield_label": R.SHIELD_LABEL[user.shield_tier],
        "defense_pct": round(engine.defense_chance(user) * 100),
        "reactor_rate": engine.reactor_rate(user),
        "reactor_next_min": minutes_left,
        "blocked_until": user.hack_blocked_until if (user.hack_blocked_until and user.hack_blocked_until > now) else None,
        "muted_until": user.muted_until if (user.muted_until and user.muted_until > now) else None,
    }


def _members(session: Session, user: User, limit: int = 60) -> list[dict]:
    stmt = select(User).where(User.id != user.id)
    if user.group_chat_id:
        stmt = stmt.where(User.group_chat_id == user.group_chat_id)
    rows = list(session.scalars(stmt.order_by(desc(User.last_seen)).limit(limit)))
    return [{
        "id": m.id,
        "display": m.display,
        "username": m.username,
        "level": m.level,
        "team_fa": R.TEAM_FA[m.team],
        "online": engine.is_online(m),
        "last_seen": m.last_seen,
    } for m in rows]


# --------------------------------------------------------------------------
# ورود و خروج
# --------------------------------------------------------------------------
@app.get("/login", response_class=HTMLResponse)
def login(request: Request, token: str = "", session: Session = Depends(get_db)):
    if not token:
        return templates.TemplateResponse(request, "login.html", {"error": None})
    uid = engine.redeem_login_token(session, token)
    if uid is None:
        return templates.TemplateResponse(request, "login.html", {"error": "لینک نامعتبر یا منقضی شده است. در ربات /panel را بزن."})
    resp = RedirectResponse("/", status_code=303)
    resp.set_cookie(
        SESSION_COOKIE, serializer.dumps({"uid": uid}),
        max_age=7 * 24 * 3600, httponly=True, samesite="lax",
        secure=PANEL_BASE_URL.lower().startswith("https://"),
    )
    return resp


@app.get("/logout")
def logout():
    resp = RedirectResponse("/login", status_code=303)
    resp.delete_cookie(SESSION_COOKIE)
    return resp


# --------------------------------------------------------------------------
# داشبورد
# --------------------------------------------------------------------------
@app.get("/", response_class=HTMLResponse)
def dashboard(request: Request, session: Session = Depends(get_db)):
    user = require_user(request, session)
    if isinstance(user, RedirectResponse):
        return user

    gain = engine.mine_pending(session, user)
    session.commit()

    ctx = _account(session, user)
    ctx["mining_gain"] = gain
    ctx["request_obj"] = request

    logs = list(session.scalars(
        select(HackLog).where(HackLog.attacker_id == user.id, HackLog.success.is_(True))
        .order_by(desc(HackLog.id)).limit(15)
    ))
    names = {u.id: u for u in session.scalars(select(User).where(User.id.in_([l.target_id for l in logs] or [0])))}
    ctx["history"] = [{
        "when": l.created_at, "action": l.action, "action_fa": ACTION_FA.get(l.action, l.action),
        "target": names[l.target_id].display if l.target_id in names else str(l.target_id),
        "xp": l.xp_gain, "gain": l.bytes_gain,
    } for l in logs]
    ctx["members"] = _members(session, user)
    return templates.TemplateResponse(request, "dashboard.html", ctx)


# --------------------------------------------------------------------------
# اسکن هدف و حمله
# --------------------------------------------------------------------------
@app.get("/scan", response_class=HTMLResponse)
def scan(request: Request, target: str = "", notice: str = "", ok: str = "", session: Session = Depends(get_db)):
    user = require_user(request, session)
    if isinstance(user, RedirectResponse):
        return user

    ctx = _account(session, user)
    ctx["members"] = _members(session, user)
    ctx["notice"] = notice
    ctx["notice_ok"] = ok == "1"
    ctx["info"] = None
    ctx["actions"] = []
    ctx["inventory"] = {k: v for k, v in engine.inventory_map(user).items() if v > 0}
    ctx["error"] = None
    ctx["target_query"] = target

    if target.strip():
        try:
            target_user = session.get(User, int(target))
        except ValueError:
            target_user = None
        if target_user is None or target_user.id == user.id:
            ctx["error"] = "هدف پیدا نشد."
        else:
            info = engine.scan_user(session, target_user)
            ctx["info"] = info
            if user.team == "hacker":
                ctx["actions"] = [{
                    "key": key, "fa": cfg["fa"], "cost": cfg["cost"], "xp": cfg["xp"], "heat": cfg["heat"],
                    "min_level": cfg["min_level"], "allowed": user.level >= cfg["min_level"],
                    "est": engine.estimate_chance(user, target_user, key),
                } for key, cfg in R.ATTACKS.items()]
            ctx["target_user"] = target_user
    return templates.TemplateResponse(request, "scan.html", ctx)


def _run_attack(user_id: int, target_id: int, action: str, malware: str | None) -> dict:
    with SessionLocal() as session:
        attacker = session.get(User, user_id)
        target = session.get(User, target_id)
        if attacker is None or target is None:
            return {"error": "هدف پیدا نشد."}
        try:
            res = engine.attack(session, attacker, target, action, malware)
        except engine.GameError as exc:
            return {"error": str(exc)}
        res["level_after"] = attacker.level
        return res


@app.post("/attack")
async def attack(request: Request, target_id: int = Form(...), action: str = Form(...),
                 malware: str = Form(""), session: Session = Depends(get_db)):
    user = require_user(request, session)
    if isinstance(user, RedirectResponse):
        return user

    uid = user.id
    res = await run_in_threadpool(_run_attack, uid, target_id, action, malware or None)
    if "error" in res:
        return RedirectResponse(f"/scan?target={target_id}&notice={quote('⛔ ' + res['error'])}&ok=0", status_code=303)

    await notify.apply_mutes(res["mutes"])
    if res["success"]:
        text = f"💥 {res['attack_fa']} موفق | {res['target']} | +{res['loot']}B | +{res['xp']} XP"
        if res["levels"]:
            text += f" | Level Up → {res['level_after']}"
        ok = "1"
    else:
        text = f"🛡 {res['attack_fa']} دفع شد | {res['target']} | باخت پیاپی: {res.get('losses', 0)}/{R.LOSS_STREAK_LIMIT}"
        text += " | ⛔ ۲۰ دقیقه سکوت در گروه" if res.get("muted_self") else ""
        ok = "0"
    return RedirectResponse(f"/scan?target={target_id}&notice={quote(text)}&ok={ok}", status_code=303)
