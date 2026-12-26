// طرح پایگاه‌داده SQLite داخل Durable Object (هم‌ارز schema.sql)
export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL DEFAULT '',
    first_name TEXT NOT NULL DEFAULT '',
    team TEXT NOT NULL DEFAULT 'none',
    level INTEGER NOT NULL DEFAULT 1,
    xp INTEGER NOT NULL DEFAULT 0,
    bytes INTEGER NOT NULL DEFAULT 100,
    points INTEGER NOT NULL DEFAULT 0,
    heat INTEGER NOT NULL DEFAULT 0,
    shield_tier INTEGER NOT NULL DEFAULT 0,
    consecutive_losses INTEGER NOT NULL DEFAULT 0,
    muted_until INTEGER,
    mute_chat_id INTEGER,
    hack_blocked_until INTEGER,
    reactor_level INTEGER NOT NULL DEFAULT 1,
    last_mined_at INTEGER NOT NULL,
    group_chat_id INTEGER,
    group_title TEXT NOT NULL DEFAULT '',
    last_seen INTEGER NOT NULL,
    wins INTEGER NOT NULL DEFAULT 0,
    hacks_ok INTEGER NOT NULL DEFAULT 0,
    hacks_fail INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS workshops (
    user_id INTEGER PRIMARY KEY,
    cpu INTEGER NOT NULL DEFAULT 0,
    cooler INTEGER NOT NULL DEFAULT 0,
    network INTEGER NOT NULL DEFAULT 0,
    storage INTEGER NOT NULL DEFAULT 0,
    firewall INTEGER NOT NULL DEFAULT 0,
    tracker INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS inventories (
    user_id INTEGER NOT NULL,
    item TEXT NOT NULL,
    qty INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, item)
  )`,
  `CREATE TABLE IF NOT EXISTS hack_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    attacker_id INTEGER NOT NULL,
    target_id INTEGER NOT NULL,
    action TEXT NOT NULL,
    success INTEGER NOT NULL DEFAULT 0,
    xp_gain INTEGER NOT NULL DEFAULT 0,
    bytes_gain INTEGER NOT NULL DEFAULT 0,
    chat_id INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_hack_logs_attacker ON hack_logs (attacker_id, success)`,
  `CREATE TABLE IF NOT EXISTS login_tokens (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used INTEGER NOT NULL DEFAULT 0
  )`,
];
