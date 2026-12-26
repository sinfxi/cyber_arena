// ربات تلگرام روی Webhook. هم‌ارز app/bot/bot.py (برای Worker کلاودفلر)

import * as engine from "./engine.js";
import * as R from "./rules.js";

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const now = () => Math.floor(Date.now() / 1000);

// --------------------------------------------------------------------------
// Telegram Bot API
// --------------------------------------------------------------------------
function apiBase(env) {
  return (env.TELEGRAM_API_BASE || "https://api.telegram.org").replace(/\/$/, "") + "/bot" + env.BOT_TOKEN + "/";
}

export async function tg(env, method, payload = {}) {
  try {
    const res = await fetch(apiBase(env) + method, {
      method: "POST",
      headers: {"content-type": "application/json"},
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => null);
    return data || {ok: false, description: "bad response"};
  } catch (e) {
    console.error("telegram api error", method, e);
    return {ok: false, description: String(e)};
  }
}

// راز وبهوک: WEBHOOK_SECRET یا مشتق‌شده از SESSION_SECRET
export async function webhookSecret(env) {
  if (env.WEBHOOK_SECRET) return env.WEBHOOK_SECRET;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(env.SESSION_SECRET || "dev-insecure-secret-change-me"),
    {name: "HMAC", hash: "SHA-256"}, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("cyber-arena-webhook"));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 40);
}

export async function setupWebhook(env) {
  if (!env.BOT_TOKEN || !env.PANEL_BASE_URL || env.PANEL_BASE_URL.includes("127.0.0.1")) return;
  const secret = await webhookSecret(env);
  const expected = env.PANEL_BASE_URL.replace(/\/$/, "") + "/tg/" + secret;
  const info = await tg(env, "getWebhookInfo", {});
  if (!info.ok || !info.result || info.result.url !== expected || info.result.pending_update_count > 100) {
    await tg(env, "setWebhook", {
      url: expected,
      secret_token: secret,
      allowed_updates: ["message", "callback_query"],
    });
    await tg(env, "setMyCommands", {
      commands: [
        {command: "menu", description: "پنل فرمان"},
        {command: "profile", description: "پروفایل من"},
        {command: "hack", description: "حمله به هدف"},
        {command: "scan", description: "اسکن هدف"},
        {command: "block", description: "مسدودسازی هکر (پلیس)"},
        {command: "pay", description: "انتقال بایت"},
        {command: "panel", description: "پنل وب شخصی"},
        {command: "help", description: "راهنما"},
      ],
    });
  }
}

// --------------------------------------------------------------------------
// متن‌ها
// --------------------------------------------------------------------------
export function fmtTehran(epoch, mode = "full") {
  if (epoch == null) return "—";
  const iso = new Date((epoch + 12600) * 1000).toISOString(); // UTC+03:30
  return mode === "hm" ? iso.slice(11, 16) : iso.slice(0, 16).replace("T", " ");
}

function menuText(u) {
  const nxt = engine.xpToNext(u);
  const xp = nxt ? `${u.xp}/${nxt}` : "MAX";
  return `🖥 <b>پنل فرمان</b> | ${R.TEAM_FA[u.team]}\n` +
    `L${u.level} | XP ${xp} | ${u.bytes}B | ${u.points} امتیاز\n` +
    `Heat ${u.heat}/100 | Shield ${R.SHIELD_LABEL[u.shield_tier]}`;
}

function profileText(u) {
  const ws = u.ws;
  const nxt = engine.xpToNext(u);
  const xp = nxt ? `${u.xp}/${nxt}` : "MAX";
  let blocked = "";
  if (u.hack_blocked_until && u.hack_blocked_until > now()) {
    blocked = `\n🚔 قفل پلیس تا ${fmtTehran(u.hack_blocked_until, "hm")}`;
  }
  return `👤 <b>${esc(engine.displayUser(u))}</b> | ${R.TEAM_FA[u.team]}\n` +
    `Level ${u.level} | XP ${xp}\n` +
    `Bytes ${u.bytes} | Points ${u.points} | Wins ${u.wins}\n` +
    `Heat ${u.heat}/100 | Shield ${R.SHIELD_LABEL[u.shield_tier]} | Firewall L${ws.firewall}\n` +
    `Loss streak ${u.consecutive_losses}/${R.LOSS_STREAK_LIMIT} | Ops ${u.hacks_ok}${blocked}`;
}

async function shopText(db, u) {
  const lines = [`🛒 <b>فروشگاه بدافزار</b> | موجودی: ${u.bytes}B`];
  for (const item of Object.keys(R.SHOP)) {
    const cfg = R.SHOP[item];
    const have = cfg.instant ? "" : ` (داری: ${await engine.itemQty(db, u.id, item)})`;
    lines.push(`• ${cfg.fa} — ${cfg.cost}B${have}\n  ${cfg.desc}`);
  }
  return lines.join("\n");
}

function workshopText(u) {
  const ws = u.ws;
  const lines = [`🛠 <b>کارگاه سرور</b> | ${u.bytes}B | Ops ${u.hacks_ok}`];
  for (const part of Object.keys(R.WORKSHOP_PARTS)) {
    lines.push(`• ${R.WORKSHOP_PARTS[part].fa} L${ws[part]} — ${R.WORKSHOP_PARTS[part].effect}`);
  }
  lines.push(`هر سطح نیاز دارد: بایت + ${R.WORKSHOP_OPS_PER_LEVEL}×سطح عملیات موفق`);
  return lines.join("\n");
}

function datacenterText(u) {
  const nextTick = u.last_mined_at + 3600;
  const mins = Math.max(0, Math.floor((nextTick - now()) / 60));
  const ws = u.ws;
  return `📡 <b>دیتاسنتر</b> | راکتور L${u.reactor_level}\n` +
    `⚡ تولید زنده: +${engine.reactorRate(u)}B/ساعت\n` +
    `موجودی: ${u.bytes}B | آخرین استخراج: ${fmtTehran(u.last_mined_at, "hm")}\n` +
    `استخراج بعدی: ${mins} دقیقه | مخزن L${ws.storage}\n` +
    `Heat ${u.heat}/100 | خنک‌کننده L${ws.cooler} (-${5 * ws.cooler}/ساعت)\n` +
    `تقویت بعدی: ${engine.reactorBoostCost(u.reactor_level)}B + ${u.reactor_level * R.REACTOR_BOOST_OPS_PER_LEVEL} عملیات موفق`;
}

function shieldText(u) {
  const nxt = u.shield_tier + 1;
  const lines = [`🛡 <b>سپر سرور</b> | فعلی: ${R.SHIELD_LABEL[u.shield_tier]} | ${u.bytes}B`];
  if (nxt in R.SHIELD_COST) {
    lines.push(`ارتقا به ${R.SHIELD_LABEL[nxt]} با جلوگیری ${Math.trunc(R.SHIELD_PREVENT[nxt] * 100)}٪: ${R.SHIELD_COST[nxt]}B`);
  } else {
    lines.push("سپر در بالاترین سطح است.");
  }
  lines.push("دیوار آتش کارگاه هر سطح +3٪ دفاع می‌دهد.");
  return lines.join("\n");
}

function scanText(info) {
  const shield = info.has_shield ? `${info.shield_pct} (دارد)` : "ندارد";
  return `🔎 <b>SCAN</b> | ${esc(info.display)}\n` +
    `Team: ${info.team_fa} | Level: ${info.level}\n` +
    `Shield: ${shield} | Firewall: L${info.firewall}\n` +
    `وضعیت: ${info.online ? "آنلاین" : "آفلاین"}` +
    (info.blocked ? " | 🚔 قفل پلیس" : "");
}

function helpText() {
  return "❓ <b>دستورها</b>\n" +
    "/menu پنل فرمان | /profile پروفایل\n" +
    "/hack حمله به هدف | /scan اسکن هدف\n" +
    "/block مسدودسازی هکر (پلیس)\n" +
    "/pay 50 @user انتقال بایت\n" +
    "/panel پنل وب (چت خصوصی)\n" +
    "هدف را ریپلای کن یا @username بنویس.";
}

function attackText(res) {
  if (res.success) {
    const lvl = res.level_after ? ` | Level Up → ${res.level_after}` : "";
    const heat = res.heat >= R.HEAT_HOT ? " 🔥" : "";
    return `💥 <b>${res.attack_fa} موفق</b> | ${esc(res.target)}\n` +
      `Loot +${res.loot}B | XP +${res.xp}${lvl}\n` +
      `Heat ${res.heat}/100${heat}`;
  }
  const lines = [
    `🛡 <b>${res.attack_fa} دفع شد</b> | ${esc(res.target)}`,
    `Firewall/Shield مهار کرد | Heat ${res.heat}/100`,
  ];
  if (res.muted_self) lines.push("⛔ ۲۰ باخت پیاپی: ۲۰ دقیقه سکوت در گروه");
  else lines.push(`باخت پیاپی: ${res.losses || 0}/${R.LOSS_STREAK_LIMIT}`);
  return lines.join("\n");
}

// --------------------------------------------------------------------------
// کیبوردها
// --------------------------------------------------------------------------
const btn = (text, data) => ({text, callback_data: data});
const kbBack = (target = "menu") => ({inline_keyboard: [[btn("🔙 بازگشت", target)]]});

const kbTeam = () => ({inline_keyboard: [[btn("👨‍💻 هکر", "team:hacker"), btn("👮 پلیس", "team:police")]]});

const kbMenu = () => ({
  inline_keyboard: [
    [btn("👤 پروفایل", "me"), btn("⚔️ حمله", "attack")],
    [btn("🛒 فروشگاه", "shop"), btn("🛠 کارگاه", "ws")],
    [btn("📡 دیتاسنتر", "dc"), btn("🛡 سپر", "shield")],
    [btn("🖥 پنل", "panel"), btn("❓ راهنما", "help")],
  ],
});

function kbAttacks(u) {
  const rows = [];
  let row = [];
  for (const key of Object.keys(R.ATTACKS)) {
    const cfg = R.ATTACKS[key];
    const lock = u.level < cfg.min_level;
    row.push(btn(`${lock ? "🔒" : "💣"} ${cfg.fa} | ${cfg.cost}B`, `atk:${key}`));
    if (row.length === 2) { rows.push(row); row = []; }
  }
  if (row.length) rows.push(row);
  rows.push([btn("🔙 بازگشت", "menu")]);
  return {inline_keyboard: rows};
}

function kbTargets(targets, action) {
  const rows = targets.map((t) => [btn(`L${t.level} | ${engine.displayUser(t).slice(0, 24)}`, `hit:${action}:${t.id}`)]);
  rows.push([btn("🔙 بازگشت", "attack")]);
  return {inline_keyboard: rows};
}

function kbShop() {
  const rows = Object.keys(R.SHOP).map((item) => [btn(`${R.SHOP[item].fa} | ${R.SHOP[item].cost}B`, `buy:${item}`)]);
  rows.push([btn("🔙 بازگشت", "menu")]);
  return {inline_keyboard: rows};
}

function kbWorkshop(u) {
  const rows = [];
  let row = [];
  for (const part of Object.keys(R.WORKSHOP_PARTS)) {
    const cfg = R.WORKSHOP_PARTS[part];
    const lvl = u.ws[part];
    const price = cfg.base_cost * (lvl + 1);
    row.push(btn(`${cfg.fa} L${lvl}` + (lvl < R.WORKSHOP_MAX ? ` | ${price}B` : " | MAX"), `up:${part}`));
    if (row.length === 2) { rows.push(row); row = []; }
  }
  if (row.length) rows.push(row);
  rows.push([btn("🔙 بازگشت", "menu")]);
  return {inline_keyboard: rows};
}

function kbDatacenter(u) {
  const cost = engine.reactorBoostCost(u.reactor_level);
  const boost = u.reactor_level < R.REACTOR_MAX_LEVEL ? `⚡ تقویت راکتور | ${cost}B` : "⚡ MAX";
  return {inline_keyboard: [[btn(boost, "boost")], [btn("🔙 بازگشت", "menu")]]};
}

function kbShield(u) {
  const nxt = u.shield_tier + 1;
  const rows = [];
  if (nxt in R.SHIELD_COST) rows.push([btn(`🛡 سپر ${R.SHIELD_LABEL[nxt]} | ${R.SHIELD_COST[nxt]}B`, "sh:next")]);
  rows.push([btn("🔙 بازگشت", "menu")]);
  return {inline_keyboard: rows};
}

// --------------------------------------------------------------------------
// کمکی‌ها
// --------------------------------------------------------------------------
async function loginLink(env, db, user) {
  const token = await engine.createLoginToken(db, user.id);
  const base = (env.PANEL_BASE_URL || "").replace(/\/$/, "");
  return `${base}/login?token=${token}`;
}

async function send(env, chatId, text, kb) {
  return tg(env, "sendMessage", {chat_id: chatId, text, ...(kb ? {reply_markup: kb} : {})});
}

async function safeEdit(env, msg, text, kb) {
  if (!msg) return;
  const res = await tg(env, "editMessageText", {
    chat_id: msg.chat.id, message_id: msg.message_id, text, ...(kb ? {reply_markup: kb} : {}),
  });
  if (!res.ok && !(res.description || "").toLowerCase().includes("message is not modified")) {
    await send(env, msg.chat.id, text, kb);
  }
}

async function resolveTarget(db, msg, arg) {
  const replied = msg.reply_to_message;
  if (replied && replied.from) {
    const target = await engine.loadUser(db, replied.from.id);
    if (!target) throw new engine.GameError("این کاربر هنوز در بازی ثبت نشده است.");
    return target;
  }
  const token = (arg || "").trim().split(/\s+/)[0] || "";
  if (!token) throw new engine.GameError("روی پیام هدف ریپلای کن یا @username را بنویس.");
  let target = null;
  if (token.startsWith("@")) target = await engine.findUsername(db, token.slice(1));
  else if (/^\d+$/.test(token)) target = await engine.loadUser(db, Number(token));
  if (!target) throw new engine.GameError("کاربر پیدا نشد.");
  return target;
}

const targetChatId = (msg) => (msg && msg.chat && (msg.chat.type === "group" || msg.chat.type === "supergroup") ? msg.chat.id : null);

// --------------------------------------------------------------------------
// محدودیت چت ۲۰ دقیقه‌ای
// --------------------------------------------------------------------------
export async function restrictMember(env, chatId, userId) {
  const res = await tg(env, "restrictChatMember", {
    chat_id: chatId,
    user_id: userId,
    permissions: {can_send_messages: false},
    until_date: now() + R.MUTE_MINUTES * 60,
  });
  if (!res.ok) console.warn("restrict failed", chatId, userId, res.description);
}

export async function unrestrictMember(env, chatId, userId) {
  const res = await tg(env, "restrictChatMember", {
    chat_id: chatId,
    user_id: userId,
    permissions: {
      can_send_messages: true, can_send_audios: true, can_send_documents: true,
      can_send_photos: true, can_send_videos: true, can_send_video_notes: true,
      can_send_voice_notes: true, can_send_polls: true, can_send_other_messages: true,
      can_add_web_page_previews: true, can_invite_users: true,
    },
  });
  if (!res.ok) console.warn("unrestrict failed", chatId, userId, res.description);
}

export async function applyMutes(env, mutes) {
  for (const [chatId, userId] of mutes || []) await restrictMember(env, chatId, userId);
}

// --------------------------------------------------------------------------
// مسیردهی آپدیت‌ها
// --------------------------------------------------------------------------
export async function handleTelegram(env, db, request, url) {
  const secret = await webhookSecret(env);
  const header = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
  if (header !== secret || url.pathname !== `/tg/${secret}`) {
    return new Response("forbidden", {status: 403});
  }
  let update;
  try { update = await request.json(); } catch { return new Response("ok"); }
  try {
    if (update.callback_query) await routeCallback(env, db, update.callback_query);
    else if (update.message) await routeMessage(env, db, update.message);
  } catch (e) {
    if (e instanceof engine.GameError) await showError(env, update, e.message);
    else console.error("update error", e);
  }
  return new Response("ok");
}

async function showError(env, update, message) {
  const cb = update.callback_query;
  if (cb) {
    await tg(env, "answerCallbackQuery", {callback_query_id: cb.id, text: `⛔ ${message}`, show_alert: true});
  } else if (update.message) {
    await send(env, update.message.chat.id, `⛔ ${message}`);
  }
}

async function routeMessage(env, db, msg) {
  const from = msg.from;
  if (!from || from.is_bot) return;
  const user = await engine.touchUser(db, from, msg.chat);
  const text = msg.text || "";
  const m = /^\/([A-Za-z0-9_]+)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/.exec(text);
  if (!m) return;
  const cmd = m[1].toLowerCase();
  const arg = (m[2] || "").trim();
  const reply = (t, kb) => send(env, msg.chat.id, t, kb);

  switch (cmd) {
    case "start":
      if (user.team === "none") {
        await reply(
          "🖥 <b>CYBER ARENA</b>\nتیمت را انتخاب کن:\n" +
          "👨‍💻 هکر: حمله، نفوذ، غنیمت بایت\n" +
          "👮 پلیس: مسدودسازی هکرها",
          kbTeam()
        );
      } else {
        await reply(menuText(user), kbMenu());
      }
      break;

    case "menu": {
      const mine = await engine.minePending(db, user);
      let text = menuText(user);
      if (mine) text += `\n⚡ راکتور: +${mine}B استخراج شد`;
      await reply(text, kbMenu());
      break;
    }

    case "profile": case "me": {
      const gain = await engine.minePending(db, user);
      let text = profileText(user);
      if (gain) text += `\n⚡ راکتور: +${gain}B`;
      await reply(text);
      break;
    }

    case "help":
      await reply(helpText());
      break;

    case "hack":
      if (user.team !== "hacker") throw new engine.GameError("فقط تیم هکر حمله دارد. /start برای انتخاب تیم.");
      await reply("💣 <b>حمله</b> | نوع حمله را انتخاب کن:", kbAttacks(user));
      break;

    case "scan": {
      const target = await resolveTarget(db, msg, arg);
      await reply(scanText(engine.scanUser(target)));
      break;
    }

    case "block": {
      const target = await resolveTarget(db, msg, arg);
      const res = await engine.block(db, user, target);
      await applyMutes(env, res.mutes);
      let text;
      if (res.success) {
        text = `🚔 <b>مسدودسازی موفق</b> | ${esc(res.target)}\n` +
          `Hack قفل شد (${R.BLOCK_DURATION_MINUTES} دقیقه) | XP +${res.xp}`;
      } else {
        text = `🚔 مسدودسازی ناموفق | ${esc(res.target)}\n` + (res.muted_self
          ? "⛔ ۲۰ باخت پیاپی: ۲۰ دقیقه سکوت در گروه"
          : `باخت پیاپی: ${res.losses}/${R.LOSS_STREAK_LIMIT}`);
      }
      await reply(text);
      break;
    }

    case "pay": {
      const tokens = arg.split(/\s+/).filter(Boolean);
      let amount = null, target = null;
      for (const tok of tokens) {
        if (tok.startsWith("@")) target = await engine.findUsername(db, tok.slice(1));
        else if (/^\d+$/.test(tok)) amount = Number(tok);
      }
      if (!target && msg.reply_to_message && msg.reply_to_message.from) {
        target = await engine.loadUser(db, msg.reply_to_message.from.id);
      }
      if (!target) throw new engine.GameError("شکل درست: ریپلای روی هدف + /pay 50 یا /pay 50 @user");
      if (amount == null) throw new engine.GameError("مبلغ بایت را بنویس. مثال: /pay 50 @user");
      const res = await engine.transfer(db, user, target, amount);
      await reply(`💸 ${res.amount}B به ${esc(res.to)} منتقل شد | موجودی: ${res.balance}B`);
      break;
    }

    case "panel":
      if (msg.chat.type !== "private") {
        await reply("🖥 برای پنل، ربات را خصوصی باز کن و /panel بزن.");
        break;
      }
      await reply(`🖥 <b>پنل شخصی</b> (۱۰ دقیقه اعتبار):\n${await loginLink(env, db, user)}`);
      break;
  }
}

async function routeCallback(env, db, cb) {
  const from = cb.from;
  if (!from || from.is_bot) return;
  const msg = cb.message || null;
  const user = await engine.touchUser(db, from, msg ? msg.chat : null);
  const data = cb.data || "";
  const answer = (text, alert = false) =>
    tg(env, "answerCallbackQuery", {callback_query_id: cb.id, ...(text ? {text} : {}), ...(alert ? {show_alert: true} : {})});

  if (data.startsWith("team:")) {
    const team = data.slice(5);
    await engine.chooseTeam(db, user, team);
    await answer(`تیم: ${R.TEAM_FA[team]}`);
    await safeEdit(env, msg, menuText(user), kbMenu());
    return;
  }

  if (data.startsWith("atk:")) {
    const action = data.slice(4);
    const cfg = R.ATTACKS[action];
    if (!cfg) return answer("حمله نامعتبر.", true);
    if (user.team !== "hacker") return answer("فقط تیم هکر حمله دارد.", true);
    if (user.level < cfg.min_level) return answer(`این حمله از سطح ${cfg.min_level} باز می‌شود.`, true);
    const targets = await engine.listTargets(db, user, targetChatId(msg));
    if (!targets.length) return answer("هیچ هدفی در این گروه ثبت نشده. اعضا اول /start بزنند.", true);
    await answer();
    await safeEdit(env, msg, `🎯 <b>${cfg.fa}</b> | هزینه ${cfg.cost}B | موفقیت پایه ${Math.trunc(cfg.success * 100)}٪\nهدف را انتخاب کن:`, kbTargets(targets, action));
    return;
  }

  if (data.startsWith("hit:")) {
    const parts = data.split(":");
    const action = parts[1], tid = Number(parts[2]);
    const target = await engine.loadUser(db, tid);
    if (!target) return answer("هدف پیدا نشد.", true);
    const res = await engine.attack(db, user, target, action);
    await applyMutes(env, res.mutes);
    res.level_after = res.levels ? user.level : 0;
    await answer(res.success ? "💥 موفق" : "🛡 دفع شد");
    await safeEdit(env, msg, attackText(res), kbBack());
    return;
  }

  if (data.startsWith("buy:")) {
    const item = data.slice(4);
    const res = await engine.shopBuy(db, user, item);
    await answer(`✅ ${res.item} | ${res.msg}`);
    await safeEdit(env, msg, await shopText(db, user), kbShop());
    return;
  }

  if (data.startsWith("up:")) {
    const part = data.slice(3);
    const res = await engine.workshopUpgrade(db, user, part);
    await answer(`🛠 ${res.fa} → L${res.level}`);
    await safeEdit(env, msg, workshopText(user), kbWorkshop(user));
    return;
  }

  switch (data) {
    case "menu":
      await answer();
      await safeEdit(env, msg, menuText(user), kbMenu());
      break;
    case "me":
      await answer();
      await safeEdit(env, msg, profileText(user), kbBack());
      break;
    case "help":
      await answer();
      await safeEdit(env, msg, helpText(), kbBack());
      break;
    case "attack":
      if (user.team !== "hacker") return answer("فقط تیم هکر حمله دارد.", true);
      await answer();
      await safeEdit(env, msg, "💣 <b>حمله</b> | نوع حمله را انتخاب کن:", kbAttacks(user));
      break;
    case "shop":
      await answer();
      await safeEdit(env, msg, await shopText(db, user), kbShop());
      break;
    case "ws":
      await answer();
      await safeEdit(env, msg, workshopText(user), kbWorkshop(user));
      break;
    case "dc": {
      const gain = await engine.minePending(db, user);
      await answer(gain ? `⚡ +${gain}B استخراج شد` : "");
      await safeEdit(env, msg, datacenterText(user), kbDatacenter(user));
      break;
    }
    case "boost": {
      const res = await engine.reactorBoost(db, user);
      await answer(`⚡ راکتور L${res.level} | ${res.rate}B/ساعت`);
      await safeEdit(env, msg, datacenterText(user), kbDatacenter(user));
      break;
    }
    case "shield":
      await answer();
      await safeEdit(env, msg, shieldText(user), kbShield(user));
      break;
    case "sh:next": {
      const res = await engine.buyShield(db, user);
      await answer(`🛡 سپر ارتقا یافت: ${res.label}`);
      await safeEdit(env, msg, shieldText(user), kbShield(user));
      break;
    }
    case "panel":
      if (!msg || msg.chat.type !== "private") return answer("برای پنل، ربات را خصوصی باز کن و /panel بزن.", true);
      await tg(env, "answerCallbackQuery", {callback_query_id: cb.id, url: await loginLink(env, db, user)});
      break;
    default:
      await answer();
  }
}
