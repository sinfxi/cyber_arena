// منطق اصلی بازی روی D1. هم‌ارز app/game/engine.py (برای Worker کلاودفلر)
// همه زمان‌ها ثانیه یونیکس UTC هستند.

import * as R from "./rules.js";

const DAY = 86400;
export const now = () => Math.floor(Date.now() / 1000);

export class GameError extends Error {}

const randInt = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1));

export function displayUser(u) {
  return u.username ? `@${u.username}` : (u.first_name || String(u.id));
}

export function isOnline(u) {
  return now() - u.last_seen <= R.ONLINE_WINDOW_SECONDS;
}

export function xpToNext(u) {
  return u.level < R.MAX_LEVEL ? R.XP_PER_LEVEL * u.level : 0;
}

export function addXp(u, amount) {
  u.xp += Math.max(0, amount);
  let gained = 0;
  while (u.level < R.MAX_LEVEL && u.xp >= R.XP_PER_LEVEL * u.level) {
    u.xp -= R.XP_PER_LEVEL * u.level;
    u.level += 1;
    gained += 1;
  }
  return gained;
}

// --------------------------------------------------------------------------
// کاربر و کارگاه
// --------------------------------------------------------------------------
export async function ensureWorkshop(db, uid) {
  let ws = await db.prepare("SELECT * FROM workshops WHERE user_id=?").bind(uid).first();
  if (!ws) {
    await db.prepare("INSERT OR IGNORE INTO workshops (user_id) VALUES (?)").bind(uid).run();
    ws = await db.prepare("SELECT * FROM workshops WHERE user_id=?").bind(uid).first();
  }
  return ws;
}

export async function loadUser(db, id) {
  const u = await db.prepare("SELECT * FROM users WHERE id=?").bind(id).first();
  if (u) u.ws = await ensureWorkshop(db, id);
  return u || null;
}

export async function findUsername(db, username) {
  const u = await db.prepare("SELECT * FROM users WHERE lower(username)=lower(?)").bind(username).first();
  if (u) u.ws = await ensureWorkshop(db, u.id);
  return u || null;
}

export async function touchUser(db, from, chat) {
  const t = now();
  const isGroup = !!chat && (chat.type === "group" || chat.type === "supergroup");
  const groupId = isGroup ? chat.id : null;
  const groupTitle = isGroup ? (chat.title || "") : "";
  const existing = await db.prepare("SELECT id FROM users WHERE id=?").bind(from.id).first();
  if (!existing) {
    await db.prepare(
      `INSERT INTO users (id, username, first_name, bytes, last_seen, created_at, last_mined_at, group_chat_id, group_title)
       VALUES (?,?,?,?,?,?,?,?,?)`
    ).bind(from.id, from.username || "", from.first_name || "", R.START_BYTES, t, t, t, groupId, groupTitle).run();
  } else {
    await db.prepare(
      `UPDATE users SET
         username = COALESCE(?, username),
         first_name = COALESCE(?, first_name),
         last_seen = ?,
         group_chat_id = COALESCE(?, group_chat_id),
         group_title = CASE WHEN ? <> '' THEN ? ELSE group_title END
       WHERE id=?`
    ).bind(from.username ?? null, from.first_name ?? null, t, groupId, groupTitle, groupTitle, from.id).run();
  }
  return loadUser(db, from.id);
}

export async function saveUser(db, u) {
  await db.prepare(
    `UPDATE users SET team=?, level=?, xp=?, bytes=?, points=?, heat=?, shield_tier=?,
       consecutive_losses=?, muted_until=?, mute_chat_id=?, hack_blocked_until=?,
       reactor_level=?, last_mined_at=?, wins=?, hacks_ok=?, hacks_fail=?
     WHERE id=?`
  ).bind(
    u.team, u.level, u.xp, u.bytes, u.points, u.heat, u.shield_tier,
    u.consecutive_losses, u.muted_until ?? null, u.mute_chat_id ?? null, u.hack_blocked_until ?? null,
    u.reactor_level, u.last_mined_at, u.wins, u.hacks_ok, u.hacks_fail, u.id
  ).run();
}

export async function saveWorkshop(db, ws) {
  await db.prepare(
    "UPDATE workshops SET cpu=?, cooler=?, network=?, storage=?, firewall=?, tracker=? WHERE user_id=?"
  ).bind(ws.cpu, ws.cooler, ws.network, ws.storage, ws.firewall, ws.tracker, ws.user_id).run();
}

export function wealth(u) {
  let asset = 0;
  for (let t = 1; t <= u.shield_tier; t++) asset += R.SHIELD_COST[t];
  asset += (u.reactor_level - 1) * R.REACTOR_BOOST_BASE_COST;
  for (const part of Object.keys(R.WORKSHOP_PARTS)) {
    const lvl = u.ws ? u.ws[part] : 0;
    asset += R.WORKSHOP_PARTS[part].base_cost * lvl * (lvl + 1) / 2;
  }
  return u.bytes + asset;
}

// --------------------------------------------------------------------------
// تیم و انتخاب هدف
// --------------------------------------------------------------------------
export async function chooseTeam(db, u, team) {
  if (team !== "hacker" && team !== "police") throw new GameError("تیم نامعتبر است.");
  if (u.team !== "none") throw new GameError(`تیم شما از قبل مشخص است: ${R.TEAM_FA[u.team]}`);
  u.team = team;
  await saveUser(db, u);
}

export async function listTargets(db, u, chatId = null, limit = 10) {
  const inGroup = chatId !== null && chatId < 0;
  const sql = `SELECT * FROM users WHERE id<>? AND team<>'none'` +
    (inGroup ? " AND group_chat_id=?" : "") +
    " ORDER BY level DESC, last_seen DESC LIMIT ?";
  const stmt = inGroup ? db.prepare(sql).bind(u.id, chatId, limit) : db.prepare(sql).bind(u.id, limit);
  const res = await stmt.all();
  return res.results || [];
}

export function scanUser(target) {
  const ws = target.ws;
  return {
    id: target.id,
    display: displayUser(target),
    team: target.team,
    team_fa: R.TEAM_FA[target.team],
    level: target.level,
    shield_tier: target.shield_tier,
    shield_pct: R.SHIELD_LABEL[target.shield_tier],
    has_shield: target.shield_tier > 0,
    firewall: ws.firewall,
    tracker: ws.tracker,
    online: isOnline(target),
    heat: target.heat,
    blocked: !!(target.hack_blocked_until && target.hack_blocked_until > now()),
  };
}

// --------------------------------------------------------------------------
// باخت پیاپی و محدودیت ۲۰ دقیقه‌ای
// --------------------------------------------------------------------------
export function registerLoss(u, chatId = null) {
  u.consecutive_losses += 1;
  if (u.consecutive_losses >= R.LOSS_STREAK_LIMIT) {
    u.consecutive_losses = 0;
    const chat = chatId || u.group_chat_id || null;
    u.muted_until = now() + R.MUTE_MINUTES * 60;
    u.mute_chat_id = chat;
    if (chat) return [chat, u.id];
  }
  return null;
}

// --------------------------------------------------------------------------
// دفاع و شانس
// --------------------------------------------------------------------------
export function defenseChance(target) {
  let d = R.SHIELD_PREVENT[target.shield_tier] + 0.03 * target.ws.firewall;
  if (target.team === "police") d += R.POLICE_DEFENSE_BONUS;
  return Math.min(d, 0.95);
}

export function estimateChance(attacker, target, action) {
  const cfg = R.ATTACKS[action];
  if (!cfg) return 0;
  let base = cfg.success + 0.06 * attacker.ws.cpu;
  if (attacker.heat >= R.HEAT_HOT) base *= 0.5;
  const chance = Math.max(0.02, Math.min(base, 1.0) * (1.0 - defenseChance(target)));
  return Math.round(chance * 100);
}

async function logAction(db, attackerId, targetId, action, success, xpGain, bytesGain, chatId) {
  await db.prepare(
    "INSERT INTO hack_logs (attacker_id, target_id, action, success, xp_gain, bytes_gain, chat_id, created_at) VALUES (?,?,?,?,?,?,?,?)"
  ).bind(attackerId, targetId, action, success ? 1 : 0, xpGain, bytesGain, chatId ?? null, now()).run();
}

// --------------------------------------------------------------------------
// انبار
// --------------------------------------------------------------------------
export async function itemQty(db, uid, item) {
  const row = await db.prepare("SELECT qty FROM inventories WHERE user_id=? AND item=?").bind(uid, item).first();
  return row ? row.qty : 0;
}

export async function changeItem(db, uid, item, delta) {
  const row = await db.prepare("SELECT qty FROM inventories WHERE user_id=? AND item=?").bind(uid, item).first();
  if (row) {
    await db.prepare("UPDATE inventories SET qty=qty+? WHERE user_id=? AND item=?").bind(delta, uid, item).run();
  } else if (delta > 0) {
    await db.prepare("INSERT INTO inventories (user_id, item, qty) VALUES (?,?,?)").bind(uid, item, delta).run();
  }
}

export async function inventoryMap(db, uid) {
  const res = await db.prepare("SELECT item, qty FROM inventories WHERE user_id=?").bind(uid).all();
  const out = {};
  for (const item of Object.keys(R.SHOP)) {
    if (!R.SHOP[item].instant) out[item] = 0;
  }
  for (const row of res.results || []) {
    if (row.item in out) out[row.item] = row.qty;
  }
  return out;
}

// --------------------------------------------------------------------------
// حمله هکر
// --------------------------------------------------------------------------
export async function attack(db, attacker, target, action, malware = null) {
  const cfg = R.ATTACKS[action];
  if (!cfg) throw new GameError("نوع حمله نامعتبر است.");
  if (attacker.team !== "hacker") throw new GameError("فقط تیم هکر می‌تواند حمله کند.");
  if (attacker.id === target.id) throw new GameError("روی خودت که حمله نمی‌کنی!");
  if (target.team === "none") throw new GameError("این کاربر هنوز تیمی انتخاب نکرده است.");
  if (attacker.level < cfg.min_level) throw new GameError(`این حمله از سطح ${cfg.min_level} باز می‌شود.`);
  const t = now();
  if (attacker.hack_blocked_until && attacker.hack_blocked_until > t) {
    const left = Math.floor((attacker.hack_blocked_until - t) / 60) + 1;
    throw new GameError(`سیستم شما توسط پلیس قفل است. ${left} دقیقه صبر کن.`);
  }
  if (attacker.bytes < cfg.cost) throw new GameError(`بایت کافی نیست. هزینه: ${cfg.cost}`);
  if (attacker.heat >= R.HEAT_MAX) throw new GameError("سرور داغ است (100). خنک‌کننده بخر.");

  // بدافزار (اختیاری، از فروشگاه)
  let bonus = 0.0, lootMult = 1.0, guaranteed = false;
  if (malware) {
    const mcfg = R.SHOP[malware];
    if (!mcfg || mcfg.instant) throw new GameError("بدافزار نامعتبر است.");
    if (await itemQty(db, attacker.id, malware) <= 0) throw new GameError("این بدافزار را نداری.");
    await changeItem(db, attacker.id, malware, -1);
    bonus = mcfg.bonus || 0.0;
    lootMult = mcfg.loot_mult ?? 1.0;
    guaranteed = !!mcfg.guaranteed;
  }

  attacker.bytes -= cfg.cost;
  const chatId = attacker.group_chat_id || target.group_chat_id || null;
  const hot = attacker.heat >= R.HEAT_HOT;
  let base = guaranteed ? 1.0 : cfg.success + bonus + 0.06 * attacker.ws.cpu;
  if (hot && !guaranteed) base *= 0.5;
  const prevent = defenseChance(target);
  const chance = Math.max(0.02, Math.min(base, 1.0) * (1.0 - prevent));
  const success = Math.random() < chance;
  const mutes = [];
  const result = {
    action, attack_fa: cfg.fa, target: displayUser(target), target_id: target.id,
    success, chance: Math.round(chance * 100), malware, mutes,
    xp: 0, levels: 0, loot: 0, heat: 0, losses: 0, muted_self: false,
  };

  if (success) {
    const [lo, hi] = cfg.loot;
    let loot = randInt(lo, hi) * (1.0 + 0.10 * attacker.ws.network) * lootMult;
    if (hot) loot *= 0.5;
    loot = Math.max(0, Math.min(Math.trunc(loot), target.bytes));
    target.bytes -= loot;
    attacker.bytes += loot;
    attacker.points += Math.floor(cfg.xp / 2);
    target.points = Math.max(0, target.points - 5);
    const levels = addXp(attacker, cfg.xp);
    attacker.hacks_ok += 1;
    attacker.wins += 1;
    attacker.consecutive_losses = 0;
    attacker.heat = Math.min(R.HEAT_MAX, attacker.heat + cfg.heat);
    await logAction(db, attacker.id, target.id, action, true, cfg.xp, loot, chatId);
    const muted = registerLoss(target, chatId); // هدف هک شده = باخت پیاپی برای هدف
    if (muted) mutes.push(muted);
    result.xp = cfg.xp; result.levels = levels; result.loot = loot; result.heat = attacker.heat;
  } else {
    attacker.consecutive_losses += 1;
    attacker.points = Math.max(0, attacker.points - 1);
    attacker.hacks_fail += 1;
    attacker.heat = Math.min(R.HEAT_MAX, attacker.heat + Math.floor(cfg.heat / 2));
    target.consecutive_losses = 0; // دفاع موفق، باخت پیاپی هدف را صفر می‌کند
    await logAction(db, attacker.id, target.id, action, false, 0, 0, chatId);
    if (attacker.consecutive_losses >= R.LOSS_STREAK_LIMIT) {
      const muted = registerLoss(attacker, chatId);
      result.muted_self = !!muted;
      if (muted) mutes.push(muted);
    }
    result.heat = attacker.heat; result.losses = attacker.consecutive_losses;
  }

  await saveUser(db, attacker);
  await saveUser(db, target);
  return result;
}

// --------------------------------------------------------------------------
// مسدودسازی پلیس
// --------------------------------------------------------------------------
export async function block(db, officer, target) {
  if (officer.team !== "police") throw new GameError("فقط تیم پلیس می‌تواند مسدودسازی کند.");
  if (officer.id === target.id) throw new GameError("خودت را که مسدود نمی‌کنی!");
  if (target.team !== "hacker") throw new GameError("این کاربر هکر نیست.");
  if (officer.bytes < R.BLOCK_COST) throw new GameError(`بایت کافی نیست. هزینه: ${R.BLOCK_COST}`);
  const t = now();
  if (target.hack_blocked_until && target.hack_blocked_until > t) throw new GameError("هدف از قبل مسدود است.");

  const chance = Math.min(R.BLOCK_MAX_CHANCE, R.BLOCK_BASE_CHANCE + R.BLOCK_TRACKER_BONUS * officer.ws.tracker);
  officer.bytes -= R.BLOCK_COST;
  const chatId = officer.group_chat_id || target.group_chat_id || null;
  const success = Math.random() < chance;
  const mutes = [];
  const result = { target: displayUser(target), target_id: target.id, success, chance: Math.round(chance * 100), mutes, xp: 0, levels: 0, losses: 0, muted_self: false };

  if (success) {
    target.hack_blocked_until = t + R.BLOCK_DURATION_MINUTES * 60;
    target.points = Math.max(0, target.points - R.POLICE_BLOCK_FINE);
    officer.points += R.POLICE_BLOCK_POINTS;
    officer.hacks_ok += 1;
    officer.wins += 1;
    officer.consecutive_losses = 0;
    const levels = addXp(officer, R.POLICE_BLOCK_XP);
    await logAction(db, officer.id, target.id, "block", true, R.POLICE_BLOCK_XP, 0, chatId);
    result.xp = R.POLICE_BLOCK_XP; result.levels = levels;
  } else {
    officer.hacks_fail += 1;
    const muted = registerLoss(officer, chatId);
    if (muted) mutes.push(muted);
    await logAction(db, officer.id, target.id, "block", false, 0, 0, chatId);
    result.losses = officer.consecutive_losses;
    result.muted_self = !!muted;
  }
  await saveUser(db, officer);
  await saveUser(db, target);
  return result;
}

// --------------------------------------------------------------------------
// انتقال بایت
// --------------------------------------------------------------------------
export async function transfer(db, sender, target, amount) {
  if (!Number.isSafeInteger(amount)) throw new GameError("مبلغ باید عدد صحیح باشد.");
  if (sender.id === target.id) throw new GameError("به خودت که انتقال نمی‌دهی!");
  if (amount <= 0) throw new GameError("مبلغ باید بزرگ‌تر از صفر باشد.");
  if (sender.bytes < amount) throw new GameError("بایت کافی نداری.");
  sender.bytes -= amount;
  target.bytes += amount;
  await logAction(db, sender.id, target.id, "transfer", true, 0, amount, sender.group_chat_id);
  await saveUser(db, sender);
  await saveUser(db, target);
  return { to: displayUser(target), amount, balance: sender.bytes };
}

// --------------------------------------------------------------------------
// فروشگاه، سپر، کارگاه، دیتاسنتر
// --------------------------------------------------------------------------
export async function shopBuy(db, user, item) {
  const cfg = R.SHOP[item];
  if (!cfg) throw new GameError("کالای نامعتبر است.");
  if (user.bytes < cfg.cost) throw new GameError(`بایت کافی نیست. قیمت: ${cfg.cost}`);
  user.bytes -= cfg.cost;
  let msg;
  if (cfg.instant) {
    const before = user.heat;
    user.heat = Math.max(0, user.heat - R.COOLER_HEAT_DROP);
    msg = `دما: ${before} → ${user.heat}`;
  } else {
    await changeItem(db, user.id, item, 1);
    msg = `${cfg.fa} در انبار: ${await itemQty(db, user.id, item)}`;
  }
  await saveUser(db, user);
  return { item: cfg.fa, msg, balance: user.bytes };
}

export async function buyShield(db, user) {
  const next = user.shield_tier + 1;
  if (!(next in R.SHIELD_COST)) throw new GameError("سپر شما در بالاترین سطح است (80٪).");
  const cost = R.SHIELD_COST[next];
  if (user.bytes < cost) throw new GameError(`بایت کافی نیست. قیمت سپر ${R.SHIELD_LABEL[next]}: ${cost}`);
  user.bytes -= cost;
  user.shield_tier = next;
  await saveUser(db, user);
  return { tier: next, label: R.SHIELD_LABEL[next], balance: user.bytes };
}

export const upgradeCost = (part, level) => R.WORKSHOP_PARTS[part].base_cost * (level + 1);

export async function workshopUpgrade(db, user, part) {
  const cfg = R.WORKSHOP_PARTS[part];
  if (!cfg) throw new GameError("قطعه نامعتبر است.");
  const level = user.ws[part];
  if (level >= R.WORKSHOP_MAX) throw new GameError("این قطعه در بالاترین سطح است.");
  const cost = upgradeCost(part, level);
  const needOps = (level + 1) * R.WORKSHOP_OPS_PER_LEVEL;
  if (user.bytes < cost) throw new GameError(`بایت کافی نیست. هزینه: ${cost}`);
  if (user.hacks_ok < needOps) throw new GameError(`عملیات موفق کافی نیست. لازم: ${needOps} | تو: ${user.hacks_ok}`);
  user.bytes -= cost;
  user.ws[part] = level + 1;
  await saveUser(db, user);
  await saveWorkshop(db, user.ws);
  return { part, fa: cfg.fa, level: level + 1, balance: user.bytes };
}

export function reactorRate(user) {
  const base = R.REACTOR_BASE + 10 * user.ws.storage;
  return Math.trunc(base * (1 + 0.25 * (user.reactor_level - 1)));
}

export const reactorBoostCost = (reactorLevel) => R.REACTOR_BOOST_BASE_COST * reactorLevel;

export async function reactorBoost(db, user) {
  if (user.reactor_level >= R.REACTOR_MAX_LEVEL) throw new GameError("راکتور در بالاترین سطح است.");
  const cost = reactorBoostCost(user.reactor_level);
  const needOps = user.reactor_level * R.REACTOR_BOOST_OPS_PER_LEVEL;
  if (user.bytes < cost) throw new GameError(`بایت کافی نیست. هزینه: ${cost}`);
  if (user.hacks_ok < needOps) throw new GameError(`عملیات موفق کافی نیست. لازم: ${needOps} | تو: ${user.hacks_ok}`);
  user.bytes -= cost;
  user.reactor_level += 1;
  await saveUser(db, user);
  return { level: user.reactor_level, rate: reactorRate(user), balance: user.bytes };
}

export async function minePending(db, user) {
  let elapsed = Math.floor((now() - user.last_mined_at) / 3600);
  if (elapsed <= 0) return 0;
  elapsed = Math.min(elapsed, R.REACTOR_MINE_CAP_HOURS);
  const gain = elapsed * reactorRate(user);
  user.bytes += gain;
  user.last_mined_at += elapsed * 3600;
  await saveUser(db, user);
  return gain;
}

export async function coolPassive(db, user) {
  const before = user.heat;
  user.heat = Math.max(0, user.heat - 5 * user.ws.cooler);
  if (user.heat !== before) await saveUser(db, user);
  return before - user.heat;
}

// --------------------------------------------------------------------------
// حمله هکرهای رقیب (NPC) بر اساس سطح
// --------------------------------------------------------------------------
export function raidChance(user) {
  if (user.team === "none" || user.level < R.RAID_MIN_LEVEL) return 0.0;
  return Math.min(R.RAID_MAX_CHANCE, R.RAID_CHANCE_PER_LEVEL * user.level);
}

export async function npcRaid(db, user) {
  if (Math.random() >= raidChance(user)) return null;
  const power = R.RAID_BASE_POWER + R.RAID_POWER_PER_LEVEL * user.level;
  const chance = Math.max(0.05, Math.min(0.90, power - defenseChance(user)));
  const hacked = Math.random() < chance;
  const mutes = [];
  const out = { user, hacked, bytes: 0, xp: 0, mutes, chance: Math.round(chance * 100) };
  if (hacked) {
    const loss = Math.min(user.bytes, Math.max(5, Math.trunc(user.bytes * 0.10) + user.level * 3));
    user.bytes -= loss;
    user.points = Math.max(0, user.points - 5);
    await logAction(db, 0, user.id, "npc_raid", true, 0, -loss, user.group_chat_id);
    const muted = registerLoss(user);
    if (muted) mutes.push(muted);
    out.bytes = loss;
  } else {
    user.points += 3;
    user.consecutive_losses = 0;
    addXp(user, 5);
    await logAction(db, 0, user.id, "npc_raid", false, 5, 0, user.group_chat_id);
    out.xp = 5;
  }
  await saveUser(db, user);
  return out;
}

// --------------------------------------------------------------------------
// توکن ورود به پنل
// --------------------------------------------------------------------------
export async function createLoginToken(db, userId) {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const token = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  await db.prepare("INSERT INTO login_tokens (token, user_id, expires_at, used) VALUES (?,?,?,0)")
    .bind(token, userId, now() + 600).run();
  return token;
}

export async function redeemLoginToken(db, token) {
  const row = await db.prepare("SELECT * FROM login_tokens WHERE token=?").bind(token).first();
  if (!row || row.used || row.expires_at < now()) return null;
  await db.prepare("UPDATE login_tokens SET used=1 WHERE token=?").bind(token).run();
  return row.user_id;
}

export { DAY };
