// کارهای زمان‌بندی‌شده (cron هر دقیقه). هم‌ارز app/scheduler.py
import * as engine from "./engine.js";
import * as R from "./rules.js";
import {applyMutes, unrestrictMember} from "./telegram.js";

export async function runCron(env, db, minute) {
  const t = engine.now();

  // 1) رفع محدودیت‌های ۲۰ دقیقه‌ای تمام‌شده (هر دقیقه)
  const muted = (await db.prepare(
    "SELECT * FROM users WHERE muted_until IS NOT NULL AND muted_until <= ?"
  ).bind(t).all()).results || [];
  for (const u of muted) {
    await db.prepare("UPDATE users SET muted_until=NULL, mute_chat_id=NULL WHERE id=?").bind(u.id).run();
    const chat = u.mute_chat_id || u.group_chat_id;
    if (chat) await unrestrictMember(env, chat, u.id);
  }

  // 2) استخراج ساعتی راکتور + خنک‌سازی غیرفعال (دقیقه ۰ هر ساعت)
  if (minute === 0) {
    const rows = (await db.prepare("SELECT id FROM users WHERE team<>'none'").all()).results || [];
    for (const row of rows) {
      const u = await engine.loadUser(db, row.id);
      if (!u) continue;
      await engine.minePending(db, u);
      await engine.coolPassive(db, u);
    }
  }

  // 3) حمله هکرهای رقیب NPC (دقیقه ۵ هر ساعت)
  if (minute === 5) {
    const rows = (await db.prepare("SELECT id FROM users WHERE team<>'none' AND level>=?").bind(R.RAID_MIN_LEVEL).all()).results || [];
    for (const row of rows) {
      const u = await engine.loadUser(db, row.id);
      if (!u) continue;
      const out = await engine.npcRaid(db, u);
      if (out && out.mutes.length) await applyMutes(env, out.mutes);
    }
  }
}
