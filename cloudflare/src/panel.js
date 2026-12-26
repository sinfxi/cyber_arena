// پنل شخصی وب روی Worker. هم‌ارز app/web/server.py + templates

import * as engine from "./engine.js";
import * as R from "./rules.js";
import {applyMutes, fmtTehran} from "./telegram.js";

const COOKIE = "cyber_arena_session";
const SESSION_MAX_AGE = 7 * 24 * 3600;
const now = () => Math.floor(Date.now() / 1000);

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fmtTime = (t, mode = "full") => fmtTehran(t, mode);

export const ACTION_FA = Object.fromEntries(Object.entries(R.ATTACKS).map(([k, v]) => [k, v.fa]));
Object.assign(ACTION_FA, {block: "مسدودسازی پلیس", transfer: "انتقال بایت", npc_raid: "حمله هکر رقیب"});

// --------------------------------------------------------------------------
// کوکی نشست امضاشده (HMAC-SHA256)
// --------------------------------------------------------------------------
const enc = new TextEncoder();
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), {name: "HMAC", hash: "SHA-256"}, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

async function signSession(env, uid) {
  const exp = now() + SESSION_MAX_AGE;
  const payload = `${uid}.${exp}`;
  return `${payload}.${await hmac(env.SESSION_SECRET || "dev-insecure-secret-change-me", payload)}`;
}

async function readSession(env, request) {
  const raw = (request.headers.get("Cookie") || "").split(/;\s*/).find((c) => c.startsWith(COOKIE + "="));
  if (!raw) return null;
  const parts = decodeURIComponent(raw.slice(COOKIE.length + 1)).split(".");
  if (parts.length !== 3) return null;
  const [uid, exp, sig] = parts;
  if (Number(exp) < now()) return null;
  const expected = await hmac(env.SESSION_SECRET || "dev-insecure-secret-change-me", `${uid}.${exp}`);
  if (sig !== expected) return null;
  return Number(uid);
}

function cookieHeader(env, value, maxAge = SESSION_MAX_AGE) {
  const secure = (env.PANEL_BASE_URL || "").startsWith("https://");
  return `${COOKIE}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}

const redirect = (loc, cookie = null) => {
  const h = {Location: loc};
  if (cookie) h["Set-Cookie"] = cookie;
  return new Response(null, {status: 303, headers: h});
};

const html = (body, status = 200) => new Response(body, {status, headers: {"content-type": "text/html; charset=utf-8"}});

// --------------------------------------------------------------------------
// قالب‌ها
// --------------------------------------------------------------------------
function layout(title, body, authed = true) {
  return `<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} | Cyber Arena</title>
<style>
  :root { --bg:#0b1020; --card:#121a2e; --line:#22304d; --text:#e6edf7; --dim:#8fa3c0; --acc:#35e0a1; --acc2:#ffb454; --danger:#ff6b6b; }
  * { box-sizing:border-box; }
  body { margin:0; font-family:Tahoma,"Segoe UI",sans-serif; background:var(--bg); color:var(--text); font-size:14px; }
  a { color:var(--acc); text-decoration:none; }
  header { display:flex; align-items:center; justify-content:space-between; padding:12px 20px; border-bottom:1px solid var(--line); background:#0e1528; }
  header .brand { font-weight:bold; letter-spacing:1px; color:var(--acc); }
  header nav a { margin-inline-start:14px; color:var(--dim); }
  header nav a:hover { color:var(--text); }
  main { max-width:1100px; margin:0 auto; padding:20px; }
  h1,h2,h3 { margin:0 0 12px; }
  h2 { font-size:16px; color:var(--acc); }
  .grid { display:grid; gap:14px; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); margin-bottom:18px; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:14px 16px; margin-bottom:14px; }
  .stat .label { color:var(--dim); font-size:12px; margin-bottom:6px; }
  .stat .value { font-size:22px; font-weight:bold; }
  .stat .hint { color:var(--dim); font-size:12px; margin-top:4px; }
  .big { font-size:30px; color:var(--acc); }
  table { width:100%; border-collapse:collapse; }
  th,td { text-align:right; padding:8px 6px; border-bottom:1px solid var(--line); font-size:13px; }
  th { color:var(--dim); font-weight:normal; }
  tr:last-child td { border-bottom:none; }
  .muted { color:var(--dim); }
  .tag { display:inline-block; padding:2px 8px; border-radius:20px; font-size:11px; border:1px solid var(--line); }
  .on { color:var(--acc); border-color:var(--acc); }
  .off { color:var(--dim); }
  .warn { color:var(--acc2); }
  .danger { color:var(--danger); }
  .notice { padding:10px 14px; border-radius:8px; margin-bottom:14px; border:1px solid var(--line); background:#18233d; }
  .notice.ok { border-color:var(--acc); color:var(--acc); }
  .notice.fail { border-color:var(--danger); color:var(--danger); }
  form.inline { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
  select, input[type=text], input[type=number], button { background:#0e1528; color:var(--text); border:1px solid var(--line); border-radius:8px; padding:8px 10px; font-family:inherit; font-size:13px; }
  button { background:var(--acc); color:#062014; border:none; font-weight:bold; cursor:pointer; }
  button:disabled { background:#2a3a55; color:var(--dim); cursor:not-allowed; }
  button.ghost { background:transparent; color:var(--acc); border:1px solid var(--acc); }
  .row { display:flex; gap:18px; flex-wrap:wrap; }
  .row > div { flex:1; min-width:240px; }
  .bar { height:8px; background:#0e1528; border-radius:6px; overflow:hidden; margin-top:6px; }
  .bar > span { display:block; height:100%; background:var(--acc); }
  .bar.hot > span { background:var(--danger); }
  .kv { display:flex; justify-content:space-between; padding:3px 0; font-size:13px; }
  .kv span:first-child { color:var(--dim); }
  code { background:#0e1528; padding:1px 5px; border-radius:4px; }
</style>
</head>
<body>
<header>
  <div class="brand">CYBER ARENA</div>
  ${authed ? `<nav>
    <a href="/">داشبورد</a>
    <a href="/scan">اسکن هدف</a>
    <a href="/logout">خروج</a>
  </nav>` : ""}
</header>
<main>
${body}
</main>
</body>
</html>`;
}

function loginPage(error) {
  return layout("ورود", `
<div class="card" style="max-width:460px;margin:60px auto;text-align:center;">
  <h2>ورود به پنل شخصی</h2>
  ${error ? `<div class="notice fail">${esc(error)}</div>` : ""}
  <p>برای ورود، در ربات تلگرام (چت خصوصی) دستور <code>/panel</code> را بفرست.</p>
  <p class="muted">ربات یک لینک یک‌بارمصرف ۱۰ دقیقه‌ای برایت می‌فرستد.</p>
</div>`, false);
}

// --------------------------------------------------------------------------
// داده‌های مشترک داشبورد و اسکن
// --------------------------------------------------------------------------
async function account(user) {
  const t = now();
  const nextMine = user.last_mined_at + 3600;
  return {
    user,
    ws: user.ws,
    wealth: engine.wealth(user),
    xp_next: engine.xpToNext(user),
    team_fa: R.TEAM_FA[user.team],
    shield_label: R.SHIELD_LABEL[user.shield_tier],
    defense_pct: Math.round(engine.defenseChance(user) * 100),
    reactor_rate: engine.reactorRate(user),
    reactor_next_min: Math.max(0, Math.floor((nextMine - t) / 60)),
    blocked_until: user.hack_blocked_until && user.hack_blocked_until > t ? user.hack_blocked_until : null,
    muted_until: user.muted_until && user.muted_until > t ? user.muted_until : null,
  };
}

async function members(db, user) {
  const rows = user.group_chat_id
    ? await db.prepare("SELECT * FROM users WHERE id<>? AND group_chat_id=? ORDER BY last_seen DESC LIMIT 60").bind(user.id, user.group_chat_id).all()
    : await db.prepare("SELECT * FROM users WHERE id<>? ORDER BY last_seen DESC LIMIT 60").bind(user.id).all();
  return (rows.results || []).map((m) => ({
    id: m.id,
    display: engine.displayUser(m),
    username: m.username,
    level: m.level,
    team_fa: R.TEAM_FA[m.team],
    online: engine.isOnline(m),
    last_seen: m.last_seen,
  }));
}

// --------------------------------------------------------------------------
// صفحه‌ها
// --------------------------------------------------------------------------
async function dashboardPage(db, user) {
  const gain = await engine.minePending(db, user);
  const a = await account(user);
  const logs = (await db.prepare(
    "SELECT * FROM hack_logs WHERE attacker_id=? AND success=1 ORDER BY id DESC LIMIT 15"
  ).bind(user.id).all()).results || [];
  const ids = [...new Set(logs.map((l) => l.target_id))];
  const names = {};
  if (ids.length) {
    const res = await db.prepare(`SELECT id, username, first_name FROM users WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all();
    for (const u of res.results || []) names[u.id] = engine.displayUser(u);
  }
  const list = await members(db, user);
  const ws = user.ws;

  const partsRows = Object.keys(R.WORKSHOP_PARTS).map((part) =>
    `<tr><td>${esc(R.WORKSHOP_PARTS[part].fa)}</td><td>L${ws[part]}</td><td class="muted">${esc(R.WORKSHOP_PARTS[part].effect)}</td></tr>`
  ).join("");

  const historyRows = logs.map((l) => `<tr>
      <td class="muted">${esc(fmtTime(l.created_at))}</td>
      <td>${esc(ACTION_FA[l.action] || l.action)}</td>
      <td>${esc(names[l.target_id] || l.target_id)}</td>
      <td>+${l.xp_gain}</td>
      <td>${l.action === "block" ? "—" : `+${l.bytes_gain}`}</td>
    </tr>`).join("");

  const memberOptions = list.map((m) =>
    `<option value="${m.id}">${esc(m.display)} | L${m.level} | ${esc(m.team_fa)} | ${m.online ? "آنلاین" : "آفلاین"}</option>`
  ).join("");

  const memberRows = list.map((m) => `<tr>
      <td><code>${m.id}</code></td>
      <td>${m.username ? `<a href="https://t.me/${esc(m.username)}" target="_blank" rel="noopener">@${esc(m.username)}</a>` : esc(m.display)}</td>
      <td>L${m.level}</td>
      <td>${esc(m.team_fa)}</td>
      <td><span class="tag ${m.online ? "on" : "off"}">${m.online ? "آنلاین" : "آفلاین"}</span></td>
      <td class="muted">${esc(fmtTime(m.last_seen))}</td>
      <td><a href="/scan?target=${m.id}">اسکن</a></td>
    </tr>`).join("");

  const body = `
${gain ? `<div class="notice ok">⚡ راکتور: +${gain} بایت استخراج شد.</div>` : ""}
${a.blocked_until ? `<div class="notice fail">🚔 سیستم تو توسط پلیس قفل است تا ${fmtTime(a.blocked_until, "hm")}.</div>` : ""}
${a.muted_until ? `<div class="notice fail">⛔ محدودیت چت گروه تا ${fmtTime(a.muted_until, "hm")}.</div>` : ""}

<div class="grid">
  <div class="card stat"><div class="label">ثروت</div><div class="value big">${a.wealth}</div><div class="hint">بایت + ارزش دارایی‌ها</div></div>
  <div class="card stat"><div class="label">بایت (موجودی)</div><div class="value">${user.bytes}</div><div class="hint">واحد پول بازی</div></div>
  <div class="card stat"><div class="label">سطح</div><div class="value">L${user.level}</div>
    <div class="hint">XP ${user.xp}${a.xp_next ? ` / ${a.xp_next}` : " (MAX)"}</div></div>
  <div class="card stat"><div class="label">امتیاز</div><div class="value">${user.points}</div><div class="hint">تیم: ${esc(a.team_fa)}</div></div>
</div>

<div class="row">
  <div class="card">
    <h2>🔥 دمای سرور (Heat)</h2>
    <div style="font-size:22px;font-weight:bold;">${user.heat} / 100</div>
    <div class="bar ${user.heat >= R.HEAT_HOT ? "hot" : ""}"><span style="width:${user.heat}%"></span></div>
    <p class="muted">از ${R.HEAT_HOT} به بالا حمله‌ها ضعیف می‌شوند. از ۱۰۰ بالاتر نمی‌رود؛ خنک‌کننده بخر.</p>
  </div>
  <div class="card">
    <h2>🛡 دیوار آتش</h2>
    <div class="kv"><span>سپر</span><span>${esc(a.shield_label)}</span></div>
    <div class="kv"><span>دیوار آتش کارگاه</span><span>سطح ${ws.firewall}</span></div>
    <div class="kv"><span>مزیت تیم پلیس</span><span>${user.team === "police" ? "+10٪" : "—"}</span></div>
    <div class="kv"><span>جلوگیری از هک</span><span>${a.defense_pct}٪</span></div>
    <div class="bar"><span style="width:${a.defense_pct}%"></span></div>
  </div>
  <div class="card">
    <h2>📡 راکتور استخراج بایت</h2>
    <div class="kv"><span>تولید زنده</span><span>${a.reactor_rate} بایت / ساعت</span></div>
    <div class="kv"><span>سطح راکتور</span><span>L${user.reactor_level}</span></div>
    <div class="kv"><span>آخرین استخراج</span><span>${esc(fmtTime(user.last_mined_at, "hm"))}</span></div>
    <div class="kv"><span>استخراج بعدی</span><span>${a.reactor_next_min > 0 ? `${a.reactor_next_min} دقیقه دیگر` : "به‌زودی"}</span></div>
    <div class="kv"><span>خنک‌کننده کارگاه</span><span>L${ws.cooler} (-${ws.cooler * 5} دما/ساعت)</span></div>
  </div>
</div>

<div class="card">
  <h2>🛠 کارگاه سرورسازی</h2>
  <table>
    <tr><th>قطعه</th><th>سطح</th><th>اثر هر سطح</th></tr>
    ${partsRows}
  </table>
  <p class="muted">عملیات موفق: ${user.hacks_ok} | برد: ${user.wins} | باخت: ${user.hacks_fail} | باخت پیاپی: ${user.consecutive_losses}/${R.LOSS_STREAK_LIMIT}</p>
</div>

<div class="card">
  <h2>🔍 اسکن هدف و شروع حمله</h2>
  <form class="inline" method="get" action="/scan">
    <select name="target" required>
      <option value="">انتخاب از اعضای گروه…</option>
      ${memberOptions}
    </select>
    <button type="submit">اسکن هدف</button>
  </form>
  <form class="inline" method="get" action="/scan" style="margin-top:8px;">
    <input type="text" name="target" inputmode="numeric" placeholder="یا ID عددی هدف" required>
    <button type="submit" class="ghost">اسکن با ID</button>
  </form>
</div>

<div class="card">
  <h2>💥 تاریخچه هک‌های موفق</h2>
  ${logs.length ? `<table>
    <tr><th>زمان</th><th>عملیات</th><th>هدف</th><th>XP</th><th>بایت</th></tr>
    ${historyRows}
  </table>` : `<p class="muted">هنوز هک موفقی ثبت نشده است.</p>`}
</div>

<div class="card">
  <h2>👥 اعضای گروه${user.group_title ? ` «${esc(user.group_title)}»` : ""}</h2>
  ${list.length ? `<table>
    <tr><th>ID عددی</th><th>نام کاربری</th><th>سطح</th><th>تیم</th><th>وضعیت</th><th>آخرین آنلاین</th><th></th></tr>
    ${memberRows}
  </table>` : `<p class="muted">هنوز عضوی ثبت نشده است. ربات را در گروه اضافه کن و اعضا در گروه پیام بدهند.</p>`}
</div>`;
  return layout("داشبورد", body);
}

async function scanPage(db, user, targetParam, notice, ok) {
  const a = await account(user);
  const list = await members(db, user);
  const inventory = Object.fromEntries(Object.entries(await engine.inventoryMap(db, user.id)).filter(([, q]) => q > 0));
  let error = null, info = null, actions = [], targetUser = null;

  const raw = (targetParam || "").trim();
  if (raw) {
    let tu = null;
    if (/^-?\d+$/.test(raw)) tu = await engine.loadUser(db, Number(raw));
    if (!tu || tu.id === user.id) error = "هدف پیدا نشد.";
    else {
      targetUser = tu;
      info = engine.scanUser(tu);
      if (user.team === "hacker") {
        actions = Object.keys(R.ATTACKS).map((key) => {
          const cfg = R.ATTACKS[key];
          return {
            key, fa: cfg.fa, cost: cfg.cost, xp: cfg.xp, heat: cfg.heat, min_level: cfg.min_level,
            allowed: user.level >= cfg.min_level,
            est: engine.estimateChance(user, tu, key),
          };
        });
      }
    }
  }

  const options = list.map((m) =>
    `<option value="${m.id}" ${info && info.id === m.id ? "selected" : ""}>${esc(m.display)} | L${m.level} | ${esc(m.team_fa)}</option>`
  ).join("");

  let infoCard = "";
  if (info) {
    const actionOptions = actions.map((x) =>
      `<option value="${x.key}" ${x.allowed ? "" : "disabled"}>${esc(x.fa)} | هزینه ${x.cost}B | XP +${x.xp} | موفقیت ≈${x.est}٪${x.allowed ? "" : ` (از سطح ${x.min_level})`}</option>`
    ).join("");
    const malwareSelect = Object.keys(inventory).length ? `<select name="malware">
      <option value="">بدون بدافزار</option>
      ${Object.entries(inventory).map(([item, qty]) => `<option value="${item}">${esc(R.SHOP[item].fa)} (${qty}) — ${esc(R.SHOP[item].desc)}</option>`).join("")}
    </select>` : "";
    let attackSection;
    if (user.team !== "hacker") {
      attackSection = `<div class="card"><p class="muted">برای شروع حمله باید تیم تو «هکر» باشد. پلیس فقط با دستور <code>/block</code> در گروه هکرها را مسدود می‌کند.</p></div>`;
    } else {
      attackSection = `<div class="card">
        <h2>💣 شروع حمله</h2>
        <form method="post" action="/attack" class="inline">
          <input type="hidden" name="target_id" value="${info.id}">
          <select name="action" required>${actionOptions}</select>
          ${malwareSelect}
          <button type="submit">شروع حمله</button>
        </form>
        <p class="muted">موفقیت تقریبی با احتساب سپر، دیوار آتش، CPU و گرمای فعلی سرور تو محاسبه شده است. هزینه حمله در هر صورت کم می‌شود.</p>
        ${user.heat >= R.HEAT_MAX ? `<div class="notice fail">سرور داغ است. اول با فروشگاه ربات خنک‌کننده بخر.</div>` : ""}
        ${a.blocked_until ? `<div class="notice fail">سیستم تو توسط پلیس قفل است تا ${fmtTime(a.blocked_until, "hm")}.</div>` : ""}
      </div>`;
    }
    infoCard = `<div class="card">
      <h2>🎯 نتیجه اسکن: ${esc(info.display)}</h2>
      <div class="grid">
        <div class="stat"><div class="label">تیم</div><div class="value">${esc(info.team_fa)}</div></div>
        <div class="stat"><div class="label">سطح</div><div class="value">L${info.level}</div></div>
        <div class="stat"><div class="label">سپر</div>
          <div class="value ${info.has_shield ? "warn" : ""}">${info.has_shield ? `دارد — ${esc(info.shield_pct)}` : "ندارد"}</div></div>
        <div class="stat"><div class="label">دیوار آتش / ردیاب</div><div class="value">L${info.firewall} / L${info.tracker}</div></div>
        <div class="stat"><div class="label">وضعیت</div><div class="value">${info.online ? "آنلاین" : "آفلاین"}</div></div>
        <div class="stat"><div class="label">Heat هدف</div><div class="value">${info.heat}/100</div></div>
      </div>
      ${info.blocked ? `<div class="notice fail">🚔 این هکر از قبل توسط پلیس مسدود شده است.</div>` : ""}
      <div class="kv"><span>ID عددی</span><span><code>${info.id}</code></span></div>
    </div>
    ${attackSection}`;
  }

  const body = `
${notice ? `<div class="notice ${ok ? "ok" : "fail"}">${esc(notice)}</div>` : ""}
${error ? `<div class="notice fail">${esc(error)}</div>` : ""}

<div class="card">
  <h2>🔍 اسکن هدف</h2>
  <form class="inline" method="get" action="/scan">
    <select name="target" required>
      <option value="">انتخاب از اعضای گروه…</option>
      ${options}
    </select>
    <button type="submit">اسکن</button>
  </form>
  <form class="inline" method="get" action="/scan" style="margin-top:8px;">
    <input type="text" name="target" value="${esc(targetParam || "")}" inputmode="numeric" placeholder="یا ID عددی هدف" required>
    <button type="submit" class="ghost">اسکن با ID</button>
  </form>
</div>
${infoCard}`;
  return layout("اسکن هدف", body);
}

// --------------------------------------------------------------------------
// مسیردهی درخواست‌ها
// --------------------------------------------------------------------------
export async function handlePanel(env, db, request, url) {
  const path = url.pathname;
  const method = request.method;

  if (path === "/login" && method === "GET") {
    const token = url.searchParams.get("token") || "";
    if (!token) return html(loginPage(null));
    const uid = await engine.redeemLoginToken(db, token);
    if (uid == null) return html(loginPage("لینک نامعتبر یا منقضی شده است. در ربات /panel را بزن."));
    return redirect("/", cookieHeader(env, await signSession(env, uid)));
  }

  if (path === "/logout") {
    return redirect("/login", cookieHeader(env, "", 0));
  }

  // بقیه مسیرها نیاز به ورود دارند
  const uid = await readSession(env, request);
  const user = uid ? await engine.loadUser(db, uid) : null;
  if (!user) return redirect("/login");

  if (path === "/" && method === "GET") {
    return html(await dashboardPage(db, user));
  }

  if (path === "/scan" && method === "GET") {
    return html(await scanPage(
      db, user,
      url.searchParams.get("target") || "",
      url.searchParams.get("notice") || "",
      url.searchParams.get("ok") === "1",
    ));
  }

  if (path === "/attack" && method === "POST") {
    const form = await request.formData().catch(() => null);
    if (!form) return redirect("/scan");
    const targetId = Number(form.get("target_id"));
    const action = String(form.get("action") || "");
    const malware = String(form.get("malware") || "") || null;
    const target = Number.isSafeInteger(targetId) ? await engine.loadUser(db, targetId) : null;

    let res;
    try {
      if (!target) throw new engine.GameError("هدف پیدا نشد.");
      res = await engine.attack(db, user, target, action, malware);
    } catch (e) {
      if (!(e instanceof engine.GameError)) throw e;
      return redirect(`/scan?target=${encodeURIComponent(String(targetId))}&notice=${encodeURIComponent("⛔ " + e.message)}&ok=0`);
    }
    await applyMutes(env, res.mutes);
    let text, ok;
    if (res.success) {
      text = `💥 ${res.attack_fa} موفق | ${res.target} | +${res.loot}B | +${res.xp} XP`;
      if (res.levels) text += ` | Level Up → ${user.level}`;
      ok = "1";
    } else {
      text = `🛡 ${res.attack_fa} دفع شد | ${res.target} | باخت پیاپی: ${res.losses || 0}/${R.LOSS_STREAK_LIMIT}`;
      if (res.muted_self) text += " | ⛔ ۲۰ دقیقه سکوت در گروه";
      ok = "0";
    }
    return redirect(`/scan?target=${encodeURIComponent(String(targetId))}&notice=${encodeURIComponent(text)}&ok=${ok}`);
  }

  return html(layout("پیدا نشد", `<div class="card"><h2>صفحه پیدا نشد</h2><p class="muted">آدرس اشتباه است.</p></div>`), 404);
}
