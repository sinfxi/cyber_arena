"""تست دود (smoke test): منطق بازی + پنل وب بدون نیاز به توکن تلگرام.

اجرا:
    .venv/Scripts/python scripts/smoke_test.py
"""
import http.cookiejar
import os
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

TMP_DB = Path(tempfile.gettempdir()) / "cyber_arena_smoke.db"
if TMP_DB.exists():
    TMP_DB.unlink()
os.environ["DATABASE_URL"] = f"sqlite:///{TMP_DB.as_posix()}"
os.environ["BOT_TOKEN"] = ""

import uvicorn  # noqa: E402

from app import notify  # noqa: E402
from app.db import SessionLocal, init_db  # noqa: E402
from app.game import engine  # noqa: E402
from app.game import rules as R  # noqa: E402
from app.models import User, utcnow  # noqa: E402
from app.scheduler import raid_tick, reactor_tick, unmute_tick  # noqa: E402
from app.web.server import app as web_app  # noqa: E402

GROUP = -1001234567890
muted_calls: list[tuple[int, int]] = []
lifted_calls: list[tuple[int, int]] = []


async def fake_restrict(chat_id: int, user_id: int) -> None:
    muted_calls.append((chat_id, user_id))


async def fake_unrestrict(chat_id: int, user_id: int) -> None:
    lifted_calls.append((chat_id, user_id))


notify.set_mute_handlers(fake_restrict, fake_unrestrict)


def check(cond: bool, msg: str) -> None:
    if not cond:
        raise AssertionError(msg)
    print("  ok:", msg)


def main() -> None:
    init_db()
    print("1) users & teams")
    with SessionLocal() as s:
        hacker = engine.touch_user(s, 1001, "neo", "Neo", GROUP, "supergroup", "Test Group")
        police = engine.touch_user(s, 1002, "trinity", "Trinity", GROUP, "supergroup", "Test Group")
        victim = engine.touch_user(s, 1003, "smith", "Smith", GROUP, "supergroup", "Test Group")
        engine.choose_team(s, hacker, "hacker")
        engine.choose_team(s, police, "police")
        engine.choose_team(s, victim, "hacker")
        check(hacker.team == "hacker" and hacker.bytes == R.START_BYTES, "choose team + start bytes")

    print("2) attacks give xp/bytes and raise heat")
    with SessionLocal() as s:
        hacker, victim = s.get(User, 1001), s.get(User, 1003)
        total_before = hacker.bytes + victim.bytes
        wins = 0
        for _ in range(40):
            hacker.bytes = max(hacker.bytes, 500)
            victim.bytes = max(victim.bytes, 300)
            hacker.heat = 0
            res = engine.attack(s, hacker, victim, "spark")
            wins += res["success"]
        check(wins > 0, f"at least one successful hack ({wins}/40)")
        total_before = hacker.bytes + victim.bytes
        check(hacker.xp > 0 or hacker.level > 1, "xp gained")
        check(hacker.hacks_ok == wins, "hacks_ok matches wins")
        # conservation check on one deterministic attack
        hacker.heat = 0
        hacker.bytes = 500
        victim.bytes = 300
        hacker.xp = 0
        hacker.level = 1
        before = hacker.bytes + victim.bytes
        res = engine.attack(s, hacker, victim, "spark")
        if res["success"]:
            check(hacker.bytes + victim.bytes == before - R.ATTACKS["spark"]["cost"], "attack moves bytes + burns cost")

    print("3) shop, shield, workshop, reactor, transfer")
    with SessionLocal() as s:
        hacker = s.get(User, 1001)
        hacker.bytes = 5000
        s.commit()
        out = engine.buy_shield(s, hacker)
        check(hacker.shield_tier == 1 and out["label"] == "10%", "shield tier 1 = 10%")
        engine.buy_shield(s, hacker)
        engine.buy_shield(s, hacker)
        check(hacker.shield_tier == 3 and R.SHIELD_PREVENT[3] == 0.80, "shield tier 3 = 80%")
        try:
            engine.buy_shield(s, hacker)
            raise AssertionError("should fail")
        except engine.GameError:
            check(True, "shield at max level rejected")

        hacker.heat = 90
        engine.shop_buy(s, hacker, "cooler")
        check(hacker.heat == 60, "cooler drops heat by 30")
        engine.shop_buy(s, hacker, "exploit")
        check(engine.item_qty(hacker, "exploit") == 1, "exploit added to inventory")

        hacker.bytes = 1000
        hacker.hacks_ok = 10
        engine.workshop_upgrade(s, hacker, "cooler")
        check(hacker.workshop.cooler == 1, "workshop cooler upgrade")
        hacker.bytes = 1000
        engine.workshop_upgrade(s, hacker, "firewall")
        check(hacker.workshop.firewall == 1, "workshop firewall upgrade")

        rate1 = engine.reactor_rate(hacker)
        check(rate1 == 200, f"reactor base rate 200/h (got {rate1})")
        hacker.bytes = 1000
        hacker.hacks_ok = 10
        engine.reactor_boost(s, hacker)
        check(hacker.reactor_level == 2 and engine.reactor_rate(hacker) == 250, "reactor boost raises rate to 250/h")

        hacker.last_mined_at = utcnow() - timedelta(hours=3, minutes=5)
        hacker.bytes = 0
        gain = engine.mine_pending(s, hacker)
        check(gain == 3 * engine.reactor_rate(hacker), f"mine_pending pays 3 hours ({gain})")
        s.commit()

        hacker.bytes = 1000
        police = s.get(User, 1002)
        p_before = police.bytes
        engine.transfer(s, hacker, police, 120)
        check(hacker.bytes == 880 and police.bytes == p_before + 120, "transfer moves bytes")

    print("4) malware attack + police block")
    with SessionLocal() as s:
        hacker, police, victim = s.get(User, 1001), s.get(User, 1002), s.get(User, 1003)
        hacker.heat = 0
        hacker.bytes = 1000
        victim.bytes = 500
        victim.shield_tier = 0
        res = engine.attack(s, hacker, victim, "phone", malware="exploit")
        check(engine.item_qty(hacker, "exploit") == 0, "malware consumed")
        check("chance" in res, "attack returns chance")

        police.bytes = 500
        try:
            engine.block(s, hacker, victim)
            raise AssertionError("hacker cannot block")
        except engine.GameError:
            check(True, "hacker cannot block")
        blocked = False
        for _ in range(30):
            police.bytes = 500
            victim.hack_blocked_until = None
            s.commit()
            r = engine.block(s, police, victim)
            if r["success"]:
                blocked = True
                break
        check(blocked and victim.hack_blocked_until is not None, "police block locks hacker")
        # victim (هکر) توسط پلیس مسدود شده و نمی‌تواند حمله کند
        victim.bytes = 1000
        victim.heat = 0
        s.commit()
        try:
            engine.attack(s, victim, hacker, "spark")
            raise AssertionError("blocked hacker should fail")
        except engine.GameError as exc:
            check("قفل" in str(exc), "blocked hacker cannot attack")
        victim.hack_blocked_until = None
        victim.bytes = 500

    print("5) 20 consecutive losses -> 20 minute mute")
    with SessionLocal() as s:
        victim = s.get(User, 1003)
        victim.hack_blocked_until = None
        victim.consecutive_losses = 0
        victim.muted_until = None
        victim.group_chat_id = GROUP
        for _ in range(19):
            assert engine._register_loss(victim, GROUP) is None
        check(victim.consecutive_losses == 19, "19 losses: no mute")
        mute = engine._register_loss(victim, GROUP)
        check(mute == (GROUP, 1003), "20th loss returns mute target")
        check(victim.muted_until is not None and victim.muted_until > utcnow() + timedelta(minutes=19), "muted ~20 minutes")
        check(victim.consecutive_losses == 0, "streak reset after mute")
        s.commit()

    print("6) scheduler jobs")
    import asyncio

    async def run_jobs() -> None:
        await reactor_tick()
        await reactor_tick()
        s = SessionLocal()
        u = s.get(User, 1003)
        u.muted_until = utcnow() - timedelta(seconds=1)
        s.commit()
        s.close()
        await unmute_tick()
        await raid_tick()

    asyncio.run(run_jobs())
    check((GROUP, 1003) in lifted_calls, "unmute job lifts expired mute")
    with SessionLocal() as s:
        check(s.get(User, 1003).muted_until is None, "muted_until cleared")

    import socket

    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    print(f"7) web panel (real uvicorn server on 127.0.0.1:{port})")
    base = f"http://127.0.0.1:{port}"
    server = uvicorn.Server(uvicorn.Config(web_app, host="127.0.0.1", port=port, log_level="warning"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    for _ in range(100):
        if server.started:
            break
        time.sleep(0.1)
    check(server.started, "uvicorn server started")

    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            return None

    def make_client() -> urllib.request.OpenerDirector:
        return urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()), NoRedirect()
        )

    def fetch(opener, path, data=None):
        body = urllib.parse.urlencode(data).encode() if data is not None else None
        try:
            r = opener.open(base + path, body, timeout=10)
            return r.status, r.headers, r.read().decode("utf-8")
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read().decode("utf-8", "replace")

    anon = make_client()
    status, _, _ = fetch(anon, "/")
    check(status == 303, "dashboard requires login")
    status, _, _ = fetch(anon, "/attack", {"target_id": 1002, "action": "spark"})
    check(status == 303, "attack requires login")

    with SessionLocal() as s:
        token = engine.create_login_token(s, 1001)
    client = make_client()
    status, headers, _ = fetch(client, f"/login?token={token}")
    check(status == 303 and "cyber_arena_session" in headers.get("set-cookie", ""), "login token sets session cookie")
    status, _, body = fetch(client, "/login?token=bad-token")
    check(status == 200 and "نامعتبر" in body, "bad token rejected")
    status, _, body = fetch(client, "/")
    check(status == 200, "dashboard 200")
    for word in ["ثروت", "دیوار آتش", "تاریخچه هک‌های موفق", "اعضای گروه", "راکتور", "آنلاین"]:
        check(word in body, f"dashboard contains «{word}»")
    check("@trinity" in body and "1003" in body, "members list has members with id + username")
    status, _, body = fetch(client, "/scan?target=1002")
    check(status == 200 and "پلیس" in body and "شروع حمله" in body, "scan shows target team + attack form")
    status, _, body = fetch(client, "/scan?target=1002&notice=test&ok=1")
    check(status == 200 and "test" in body, "scan notice banner")

    with SessionLocal() as s:
        hacker = s.get(User, 1001)
        hacker.bytes = 5000
        hacker.heat = 0
        hacker.hack_blocked_until = None
        hacker.level = 10
        s.get(User, 1002).bytes = 500
        s.commit()
    status, headers, _ = fetch(client, "/attack", {"target_id": 1002, "action": "spark", "malware": ""})
    loc = headers.get("location", "")
    check(status == 303 and loc.startswith("/scan?target=1002"), "panel attack redirects with notice")
    status, _, body = fetch(client, loc)
    check(status == 200 and "جرقه" in body, "panel shows attack result")
    status, _, _ = fetch(client, "/logout")
    check(status == 303, "logout redirects")
    status, _, _ = fetch(client, "/")
    check(status == 303, "after logout dashboard requires login")

    server.should_exit = True
    thread.join(timeout=10)

    print("\nALL SMOKE TESTS PASSED")


if __name__ == "__main__":
    main()
