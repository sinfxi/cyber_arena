// تست منطق Worker بدون نیاز به توکن تلگرام و بدون workerd:
//   node scripts/logic_test.mjs
// از SQLite داخلی Node و یک Telegram Bot API جعلی استفاده می‌کند و منطق بازی،
// مسیرهای ربات (وبهوک)، پنل وب و cron را بررسی می‌کند.

import {DatabaseSync} from "node:sqlite";
import {createHmac} from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

import {SCHEMA} from "../src/schema.js";
import * as engine from "../src/engine.js";
import * as R from "../src/rules.js";
import {handleTelegram} from "../src/telegram.js";
import {handlePanel} from "../src/panel.js";
import {runCron} from "../src/cron.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SECRET = "local-test-session-secret";
const PANEL_URL = "https://cyber-arena.example.workers.dev";
const GROUP = -1001234567890;

const env = {
  SESSION_SECRET: SECRET,
  BOT_TOKEN: "123456:TEST-TOKEN",
  TELEGRAM_API_BASE: "https://api.telegram.org",
  PANEL_BASE_URL: PANEL_URL,
};

// ---------- پایگاه‌داده: لایه سازگار D1 روی node:sqlite ----------
const raw = new DatabaseSync(":memory:");
for (const stmt of SCHEMA) raw.exec(stmt);
const db = {
  prepare(query) {
    let args = [];
    const stmt = {
      bind(...a) { args = a; return stmt; },
      async first() { return raw.prepare(query).get(...args) ?? null; },
      async all() { return {results: raw.prepare(query).all(...args)}; },
      async run() { raw.prepare(query).run(...args); return {success: true}; },
    };
    return stmt;
  },
};

// ---------- Telegram Bot API جعلی ----------
const tgCalls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (!u.startsWith("https://api.telegram.org/")) return realFetch(url, init);
  const method = u.split("/").pop();
  const payload = JSON.parse(init?.body || "{}");
  tgCalls.push({method, payload});
  let result = true;
  if (method === "sendMessage" || method === "editMessageText") {
    result = {message_id: payload.message_id || 1, chat: {id: payload.chat_id, type: "private"}, date: 0, text: payload.text};
  } else if (method === "getWebhookInfo") {
    result = {url: "", pending_update_count: 0};
  }
  return new Response(JSON.stringify({ok: true, result}), {status: 200, headers: {"content-type": "application/json"}});
};
const lastCall = (m) => [...tgCalls].reverse().find((c) => c.method === m);
const callsOf = (m) => tgCalls.filter((c) => c.method === m);

let count = 0;
function check(cond, msg) {
  if (!cond) {
    console.error("  FAIL:", msg);
    throw new Error("check failed: " + msg);
  }
  count++;
  console.log("  ok:", msg);
}
const resetTg = () => (tgCalls.length = 0);

try {
  console.log("1) engine: users, teams, attack, xp, heat");
  const neo = await engine.touchUser(db, {id: 1001, username: "neo", first_name: "Neo"}, {id: GROUP, type: "supergroup", title: "Test Group"});
  const trinity = await engine.touchUser(db, {id: 1002, username: "trinity", first_name: "Trinity"}, {id: GROUP, type: "supergroup", title: "Test Group"});
  const smith = await engine.touchUser(db, {id: 1003, username: "smith", first_name: "Smith"}, {id: GROUP, type: "supergroup", title: "Test Group"});
  check(neo.bytes === R.START_BYTES, "start bytes = 100");
  await engine.chooseTeam(db, neo, "hacker");
  await engine.chooseTeam(db, trinity, "police");
  await engine.chooseTeam(db, smith, "hacker");
  check(neo.team === "hacker" && trinity.team === "police", "teams chosen");
  let rejected = false;
  try { await engine.chooseTeam(db, neo, "police"); } catch (e) { rejected = e instanceof engine.GameError; }
  check(rejected, "team cannot be changed twice");

  let attacker = await engine.loadUser(db, 1001);
  let target = await engine.loadUser(db, 1003);
  let wins = 0;
  for (let i = 0; i < 40; i++) {
    attacker.bytes = 500; target.bytes = 300; attacker.heat = 0;
    await engine.saveUser(db, attacker); await engine.saveUser(db, target);
    const res = await engine.attack(db, attacker, target, "spark");
    if (res.success) wins++;
  }
  check(wins > 0, `at least one successful hack (${wins}/40)`);
  check(attacker.hacks_ok === wins && attacker.wins === wins, "hacks_ok/wins match successes");
  check(attacker.xp > 0 || attacker.level > 1, "xp gained");

  // بقای بایت‌ها: حمله فقط هزینه را کم می‌کند و بایت را جابه‌جا می‌کند
  attacker = await engine.loadUser(db, 1001);
  target = await engine.loadUser(db, 1003);
  attacker.bytes = 500; attacker.heat = 0; attacker.xp = 0; attacker.level = 1;
  target.bytes = 300; target.shield_tier = 0; target.team = "hacker";
  await engine.saveUser(db, attacker); await engine.saveUser(db, target);
  await db.prepare("UPDATE workshops SET firewall=0 WHERE user_id=?").bind(1003).run();
  const before = attacker.bytes + target.bytes;
  const r1 = await engine.attack(db, attacker, target, "spark");
  check(attacker.bytes + target.bytes === before - R.ATTACKS.spark.cost, `attack moves bytes and burns cost (success=${r1.success})`);

  rejected = false;
  try { await engine.attack(db, attacker, attacker, "spark"); } catch (e) { rejected = e instanceof engine.GameError; }
  check(rejected, "self attack rejected");

  console.log("2) engine: shield, shop, workshop, reactor, transfer");
  attacker.bytes = 5000; attacker.heat = 0;
  await engine.saveUser(db, attacker);
  let out = await engine.buyShield(db, attacker);
  check(attacker.shield_tier === 1 && out.label === "10%", "shield tier 1 = 10%");
  await engine.buyShield(db, attacker);
  await engine.buyShield(db, attacker);
  check(attacker.shield_tier === 3 && R.SHIELD_PREVENT[3] === 0.80, "shield tier 3 = 80%");
  rejected = false;
  try { await engine.buyShield(db, attacker); } catch (e) { rejected = e instanceof engine.GameError; }
  check(rejected, "shield at max rejected");

  attacker.heat = 90;
  await engine.shopBuy(db, attacker, "cooler");
  check(attacker.heat === 60, "cooler drops heat by 30");
  await engine.shopBuy(db, attacker, "exploit");
  check(await engine.itemQty(db, 1001, "exploit") === 1, "exploit added to inventory");

  attacker.bytes = 1000; attacker.hacks_ok = 10;
  await engine.saveUser(db, attacker);
  await engine.workshopUpgrade(db, attacker, "cooler");
  check(attacker.ws.cooler === 1, "workshop cooler upgrade");
  attacker.bytes = 1000;
  await engine.saveUser(db, attacker);
  await engine.workshopUpgrade(db, attacker, "firewall");
  check(attacker.ws.firewall === 1, "workshop firewall upgrade");

  attacker = await engine.loadUser(db, 1001);
  check(engine.reactorRate(attacker) === 200, `reactor base rate 200/h (got ${engine.reactorRate(attacker)})`);
  attacker.bytes = 1000; attacker.hacks_ok = 10;
  await engine.saveUser(db, attacker);
  await engine.reactorBoost(db, attacker);
  check(attacker.reactor_level === 2 && engine.reactorRate(attacker) === 250, "reactor boost raises rate to 250/h");

  attacker.bytes = 0; attacker.last_mined_at = engine.now() - 3 * 3600 - 300;
  await engine.saveUser(db, attacker);
  const gain = await engine.minePending(db, attacker);
  check(gain === 3 * engine.reactorRate(attacker), `minePending pays 3 hours (${gain})`);

  attacker.bytes = 1000; await engine.saveUser(db, attacker);
  const tr = await engine.loadUser(db, 1002);
  const pBefore = tr.bytes;
  await engine.transfer(db, attacker, tr, 120);
  check(attacker.bytes === 880 && tr.bytes === pBefore + 120, "transfer moves bytes");

  console.log("3) engine: malware, police block, 20 losses");
  attacker = await engine.loadUser(db, 1001);
  target = await engine.loadUser(db, 1003);
  attacker.heat = 0; attacker.bytes = 1000; target.bytes = 500; target.shield_tier = 0;
  await engine.saveUser(db, attacker); await engine.saveUser(db, target);
  const r2 = await engine.attack(db, attacker, target, "phone", "exploit");
  check(await engine.itemQty(db, 1001, "exploit") === 0 && "chance" in r2, "malware consumed and chance returned");

  let officer = await engine.loadUser(db, 1002);
  rejected = false;
  try { await engine.block(db, attacker, target); } catch (e) { rejected = e instanceof engine.GameError; }
  check(rejected, "hacker cannot block");
  let blocked = false;
  for (let i = 0; i < 40 && !blocked; i++) {
    officer = await engine.loadUser(db, 1002);
    target = await engine.loadUser(db, 1003);
    officer.bytes = 500; target.hack_blocked_until = null;
    await engine.saveUser(db, officer); await engine.saveUser(db, target);
    const res = await engine.block(db, officer, target);
    blocked = res.success;
  }
  check(blocked, "police block succeeds");
  target = await engine.loadUser(db, 1003);
  check(target.hack_blocked_until > engine.now(), "blocked hacker has lock timestamp");
  attacker = await engine.loadUser(db, 1001);
  rejected = false;
  try {
    target.bytes = 1000; target.heat = 0; await engine.saveUser(db, target);
    await engine.attack(db, target, attacker, "spark");
  } catch (e) { rejected = e instanceof engine.GameError && e.message.includes("قفل"); }
  check(rejected, "blocked hacker cannot attack");

  // دفاع موفق شمارنده باخت پیاپی هدف را صفر می‌کند
  attacker = await engine.loadUser(db, 1001);
  target = await engine.loadUser(db, 1003);
  target.hack_blocked_until = null; target.consecutive_losses = 7;
  target.shield_tier = 0; target.team = "hacker";
  await db.prepare("UPDATE workshops SET firewall=0 WHERE user_id=?").bind(1003).run();
  await engine.saveUser(db, target);
  let defended = false;
  for (let i = 0; i < 60; i++) {
    attacker.bytes = 500; attacker.heat = 0; attacker.consecutive_losses = 0;
    await engine.saveUser(db, attacker);
    const res = await engine.attack(db, attacker, target, "spark");
    if (!res.success) { defended = true; break; }
  }
  check(defended && target.consecutive_losses === 0, "successful defense resets defender loss streak");

  const lossUser = await engine.loadUser(db, 1002);
  lossUser.consecutive_losses = 0; lossUser.muted_until = null; lossUser.mute_chat_id = null;
  await engine.saveUser(db, lossUser);
  for (let i = 0; i < 19; i++) engine.registerLoss(lossUser, GROUP);
  check(lossUser.consecutive_losses === 19 && lossUser.muted_until == null, "19 losses: no mute");
  const mute = engine.registerLoss(lossUser, GROUP);
  check(Array.isArray(mute) && mute[0] === GROUP && mute[1] === 1002, "20th loss returns mute target");
  check(lossUser.muted_until > engine.now() + 19 * 60 && lossUser.consecutive_losses === 0, "muted ~20 min and streak reset");
  await engine.saveUser(db, lossUser);

  console.log("4) bot webhook: /start, teams, menu, hack, shop, workshop, datacenter, shield");
  resetTg();
  const secret = createHmac("sha256", SECRET).update("cyber-arena-webhook").digest("hex").slice(0, 40);
  let updateId = 1;
  const groupChat = {id: GROUP, type: "supergroup", title: "Test Group"};
  const U = {
    neo: {id: 3001, is_bot: false, first_name: "Neo", username: "neo"},
    trinity: {id: 3002, is_bot: false, first_name: "Trinity", username: "trinity"},
    smith: {id: 3003, is_bot: false, first_name: "Smith", username: "smith"},
  };
  const hook = async (update) => {
    const req = new Request(`${PANEL_URL}/tg/${secret}`, {
      method: "POST",
      headers: {"content-type": "application/json", "X-Telegram-Bot-Api-Secret-Token": secret},
      body: JSON.stringify(update),
    });
    const res = await handleTelegram(env, db, req, new URL(req.url));
    return res.status;
  };
  const msgUp = (from, text, chat = groupChat) => ({
    update_id: updateId++,
    message: {message_id: updateId, date: Math.floor(Date.now() / 1000), chat, from, text},
  });
  const cbUp = (from, data, chat = groupChat) => ({
    update_id: updateId++,
    callback_query: {
      id: "cb" + updateId, from, chat_instance: "x", data,
      message: {message_id: 500, date: Math.floor(Date.now() / 1000), chat, text: "x"},
    },
  });

  check(await hook(msgUp(U.neo, "/start")) === 200, "webhook accepts update");
  let sent = lastCall("sendMessage");
  check(sent.payload.text.includes("تیمت را انتخاب کن"), "/start asks for team");
  check(JSON.stringify(sent.payload.reply_markup).includes("team:hacker"), "/start has team buttons");
  await hook(cbUp(U.neo, "team:hacker"));
  check(lastCall("answerCallbackQuery").payload.text.includes("هکر"), "team hacker answer");
  check(lastCall("editMessageText").payload.text.includes("پنل فرمان"), "team hacker edits menu");
  await hook(msgUp(U.trinity, "/start"));
  await hook(cbUp(U.trinity, "team:police"));
  await hook(msgUp(U.smith, "/start"));
  await hook(cbUp(U.smith, "team:hacker"));

  await hook(cbUp(U.neo, "team:police"));
  check(lastCall("answerCallbackQuery").payload.show_alert === true, "re-choosing team shows alert");

  await hook(msgUp(U.neo, "/menu"));
  sent = lastCall("sendMessage");
  check(sent.payload.text.includes("پنل فرمان") && sent.payload.text.includes("هکر"), "/menu shows panel");
  check(JSON.stringify(sent.payload.reply_markup).includes("inline_keyboard"), "/menu has keyboard");

  await hook(msgUp(U.neo, "/hack"));
  check(lastCall("sendMessage").payload.text.includes("نوع حمله"), "/hack shows attack types");
  check(JSON.stringify(lastCall("sendMessage").payload.reply_markup).includes("atk:ransomware"), "all attacks listed");

  await hook(cbUp(U.neo, "atk:spark"));
  let edit = lastCall("editMessageText");
  check(edit.payload.text.includes("هدف را انتخاب کن"), "atk:spark asks target");
  check(JSON.stringify(edit.payload.reply_markup).includes("hit:spark:3002"), "target list has hit callback");
  check(!JSON.stringify(edit.payload.reply_markup).includes("hit:spark:3001"), "target list excludes self");

  await hook(cbUp(U.neo, "atk:ransomware"));
  check(lastCall("answerCallbackQuery").payload.show_alert === true, "locked attack rejected");

  await hook(cbUp(U.neo, "hit:spark:3002"));
  check(["💥 موفق", "🛡 دفع شد"].includes(lastCall("answerCallbackQuery").payload.text), "hit returns result");
  edit = lastCall("editMessageText");
  check(edit.payload.text.includes("جرقه") && /Heat \d+\/100/.test(edit.payload.text), "hit edits message with result");

  await hook(msgUp(U.trinity, "/block @smith"));
  check(lastCall("sendMessage").payload.text.includes("مسدودسازی"), "/block resolves @username");

  await hook(cbUp(U.neo, "shop"));
  check(lastCall("editMessageText").payload.text.includes("فروشگاه بدافزار"), "shop opens");
  await hook(cbUp(U.neo, "ws"));
  check(lastCall("editMessageText").payload.text.includes("کارگاه سرور"), "workshop opens");
  await hook(cbUp(U.neo, "dc"));
  check(lastCall("editMessageText").payload.text.includes("دیتاسنتر"), "datacenter opens");
  await hook(cbUp(U.neo, "shield"));
  check(lastCall("editMessageText").payload.text.includes("سپر سرور"), "shield opens");

  // خرید ناموفق (موجودی کم) → alert با متن خطا
  await db.prepare("UPDATE users SET bytes=0 WHERE id=?").bind(3001).run();
  await hook(cbUp(U.neo, "sh:next"));
  check(lastCall("answerCallbackQuery").payload.show_alert === true && lastCall("answerCallbackQuery").payload.text.includes("بایت"), "insufficient bytes shows rule alert");
  await db.prepare("UPDATE users SET bytes=500 WHERE id=?").bind(3001).run();

  console.log("5) bot: /pay, /scan, /panel");
  await hook(msgUp(U.neo, "/pay 10 @trinity"));
  check(lastCall("sendMessage").payload.text.includes("منتقل شد"), "/pay transfers bytes");
  await hook(msgUp(U.neo, "/pay 999999 @trinity"));
  check(lastCall("sendMessage").payload.text.startsWith("⛔"), "/pay too much shows error");
  await hook(msgUp(U.neo, "/scan @trinity"));
  sent = lastCall("sendMessage");
  check(sent.payload.text.includes("SCAN") && sent.payload.text.includes("پلیس"), "/scan shows target team");
  await hook(msgUp(U.neo, "/panel"));
  check(lastCall("sendMessage").payload.text.includes("برای پنل"), "/panel refused in group");
  await hook(msgUp(U.neo, "/panel", {id: 1001, type: "private"}));
  sent = lastCall("sendMessage");
  const link = /https?:\/\/[^\s<]+/.exec(sent.payload.text)?.[0] || "";
  check(link.startsWith(`${PANEL_URL}/login?token=`), "/panel in private sends link");
  const token = link.split("token=")[1];

  // وبهوک با راز اشتباه رد می‌شود
  const bad = await handleTelegram(env, db, new Request(`${PANEL_URL}/tg/wrong`, {method: "POST", body: "{}"}), new URL(`${PANEL_URL}/tg/wrong`));
  check(bad.status === 403, "webhook rejects wrong secret");

  console.log("6) panel: login, dashboard, scan, attack, logout");
  const panel = async (pathname, {method = "GET", cookie, form} = {}) => {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    let body;
    if (form) {
      headers["content-type"] = "application/x-www-form-urlencoded";
      body = new URLSearchParams(form).toString();
    }
    const req = new Request(PANEL_URL + pathname, {method, headers, body});
    return handlePanel(env, db, req, new URL(req.url));
  };

  let res = await panel("/");
  check(res.status === 303 && res.headers.get("location") === "/login", "dashboard requires login");
  res = await panel("/scan?target=3002");
  check(res.status === 303, "scan requires login");

  res = await panel("/login?token=bad-token");
  check(res.status === 200 && (await res.text()).includes("نامعتبر"), "bad token rejected");
  res = await panel(`/login?token=${token}`);
  check(res.status === 303 && res.headers.get("location") === "/", "token login redirects");
  const setCookie = res.headers.get("set-cookie") || "";
  check(setCookie.includes("cyber_arena_session=") && setCookie.includes("HttpOnly") && setCookie.includes("Secure"), "login sets signed HttpOnly Secure cookie");
  const cookie = setCookie.split(";")[0];

  res = await panel(`/login?token=${token}`);
  check(res.status === 200, "token cannot be reused");

  // کوکی دست‌کاری‌شده رد می‌شود
  res = await panel("/", {cookie: cookie.slice(0, -2) + "ff"});
  check(res.status === 303, "tampered cookie rejected");

  res = await panel("/", {cookie});
  let body = await res.text();
  check(res.status === 200, "dashboard 200");
  for (const word of ["ثروت", "دیوار آتش", "تاریخچه هک‌های موفق", "اعضای گروه", "راکتور", "آنلاین"]) {
    check(body.includes(word), `dashboard contains «${word}»`);
  }
  check(body.includes("@trinity") && body.includes("3002"), "members list has id + username");
  check(body.includes("اسکن با ID") && (body.match(/action="\/scan"/g) || []).length === 2, "dashboard has two separate scan forms");

  res = await panel("/scan?target=3002", {cookie});
  body = await res.text();
  check(res.status === 200 && body.includes("پلیس") && body.includes("شروع حمله"), "scan shows team and attack form");
  check(body.includes('action="/attack"'), "scan has attack form");
  res = await panel("/scan?target=999999", {cookie});
  check((await res.text()).includes("هدف پیدا نشد"), "scan unknown target shows error");

  res = await panel("/attack", {method: "POST", cookie, form: {target_id: "3002", action: "spark", malware: ""}});
  let loc = res.headers.get("location") || "";
  check(res.status === 303 && loc.startsWith("/scan?target=3002"), "panel attack redirects to scan");
  res = await panel(loc, {cookie});
  body = await res.text();
  check(res.status === 200 && body.includes("جرقه"), "panel shows attack result");

  res = await panel("/attack", {method: "POST", cookie, form: {target_id: "3002", action: "ransomware", malware: ""}});
  loc = decodeURIComponent(res.headers.get("location") || "");
  check(loc.includes("⛔") && loc.includes("سطح"), "panel shows rule error for locked attack");

  res = await panel("/logout", {cookie});
  check(res.status === 303 && (res.headers.get("set-cookie") || "").includes("Max-Age=0"), "logout clears cookie");
  res = await panel("/");
  check(res.status === 303, "after logout dashboard requires login");

  console.log("7) cron: unmute, reactor, raid");
  resetTg();
  await db.prepare("UPDATE users SET muted_until=?, mute_chat_id=?, group_chat_id=? WHERE id=?").bind(engine.now() - 5, GROUP, GROUP, 3002).run();
  await db.prepare("UPDATE users SET last_mined_at=?, bytes=0, heat=50 WHERE id=?").bind(engine.now() - 3 * 3600 - 5, 3002).run();
  await runCron(env, db, 30);
  const unrestrict = callsOf("restrictChatMember").find((c) => c.payload.user_id === 3002);
  check(!!unrestrict && unrestrict.payload.permissions.can_send_messages === true, "cron lifts expired mute in group");
  const mutedRow = await db.prepare("SELECT * FROM users WHERE id=?").bind(3002).first();
  check(mutedRow.muted_until == null && mutedRow.mute_chat_id == null, "muted_until cleared");
  check(mutedRow.bytes === 0, "unmute tick does not mine");

  await db.prepare("UPDATE workshops SET cooler=2 WHERE user_id=?").bind(3002).run();
  await runCron(env, db, 0);
  const mined = await db.prepare("SELECT * FROM users WHERE id=?").bind(3002).first();
  const u2 = await engine.loadUser(db, 1002);
  check(mined.bytes === 3 * engine.reactorRate(u2), `reactor cron mines 3 hours (${mined.bytes})`);
  check(mined.heat === 40, "reactor cron cools server by 5 per cooler level (50 -> 40)");

  await runCron(env, db, 5);
  check(true, "raid cron runs without error");

  console.log(`\nALL WORKER LOGIC TESTS PASSED (${count} checks)`);
} catch (e) {
  console.error("\nTEST FAILED:", e.stack || e.message);
  process.exit(1);
}
