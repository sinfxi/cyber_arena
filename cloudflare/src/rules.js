// اعداد و قواعد ثابت بازی. هم‌ارز app/game/rules.py (برای Worker کلاودفلر)

export const SHIELD_PREVENT = {0: 0.0, 1: 0.10, 2: 0.50, 3: 0.80};
export const SHIELD_LABEL = {0: "ندارد", 1: "10%", 2: "50%", 3: "80%"};
export const SHIELD_COST = {1: 120, 2: 350, 3: 700};

export const TEAM_FA = {hacker: "هکر", police: "پلیس", none: "بدون تیم"};

export const ATTACKS = {
  spark: {fa: "جرقه (Spark)", cost: 10, success: 0.70, xp: 6, loot: [5, 15], heat: 4, min_level: 1},
  phone: {fa: "هک گوشی", cost: 20, success: 0.55, xp: 12, loot: [15, 40], heat: 8, min_level: 1},
  ddos: {fa: "حمله DDoS", cost: 25, success: 0.50, xp: 15, loot: [10, 30], heat: 10, min_level: 2},
  intrusion: {fa: "نفوذ (Intrusion)", cost: 35, success: 0.45, xp: 20, loot: [30, 70], heat: 12, min_level: 3},
  trojan: {fa: "تروجان (Trojan)", cost: 40, success: 0.40, xp: 24, loot: [40, 90], heat: 14, min_level: 4},
  ransomware: {fa: "باج‌افزار (Ransomware)", cost: 60, success: 0.35, xp: 35, loot: [70, 150], heat: 18, min_level: 5},
};
export const HEAT_HOT = 80;
export const HEAT_MAX = 100;

export const SHOP = {
  cooler: {fa: "خنک‌کننده", cost: 25, instant: true, desc: "دمای سرور -30"},
  exploit: {fa: "Exploit Kit", cost: 60, instant: false, bonus: 0.20, loot_mult: 1.0, desc: "موفقیت +20٪ در حمله بعدی"},
  botnet: {fa: "Botnet", cost: 110, instant: false, bonus: 0.30, loot_mult: 1.5, desc: "موفقیت +30٪ و غنیمت ×1.5"},
  zero_day: {fa: "Zero-day", cost: 220, instant: false, bonus: 0.0, loot_mult: 1.0, guaranteed: true, desc: "موفقیت قطعی پیش از اثر سپر"},
};
export const COOLER_HEAT_DROP = 30;

export const WORKSHOP_MAX = 10;
export const WORKSHOP_PARTS = {
  cpu: {fa: "پردازنده", base_cost: 40, effect: "هر سطح +6٪ موفقیت حمله"},
  cooler: {fa: "خنک‌کننده", base_cost: 35, effect: "هر سطح -5 دما در ساعت"},
  network: {fa: "ارتباط شبکه", base_cost: 45, effect: "هر سطح +10٪ غنیمت"},
  storage: {fa: "مخزن", base_cost: 40, effect: "هر سطح +10 بایت در ساعت از راکتور"},
  firewall: {fa: "دیوار آتش", base_cost: 50, effect: "هر سطح +3٪ دفاع"},
  tracker: {fa: "سامانه ردیابی", base_cost: 50, effect: "هر سطح +5٪ موفقیت مسدودسازی پلیس"},
};
export const WORKSHOP_OPS_PER_LEVEL = 2;

export const REACTOR_BASE = 200;
export const REACTOR_MAX_LEVEL = 10;
export const REACTOR_BOOST_BASE_COST = 250;
export const REACTOR_BOOST_OPS_PER_LEVEL = 3;
export const REACTOR_MINE_CAP_HOURS = 24;

export const BLOCK_COST = 15;
export const BLOCK_BASE_CHANCE = 0.35;
export const BLOCK_TRACKER_BONUS = 0.05;
export const BLOCK_MAX_CHANCE = 0.90;
export const BLOCK_DURATION_MINUTES = 10;
export const POLICE_DEFENSE_BONUS = 0.10;
export const POLICE_BLOCK_XP = 18;
export const POLICE_BLOCK_POINTS = 10;
export const POLICE_BLOCK_FINE = 10;

export const LOSS_STREAK_LIMIT = 20;
export const MUTE_MINUTES = 20;

export const RAID_MIN_LEVEL = 2;
export const RAID_CHANCE_PER_LEVEL = 0.04;
export const RAID_MAX_CHANCE = 0.50;
export const RAID_BASE_POWER = 0.25;
export const RAID_POWER_PER_LEVEL = 0.05;

export const XP_PER_LEVEL = 50;
export const MAX_LEVEL = 100;
export const START_BYTES = 100;

export const ONLINE_WINDOW_SECONDS = 300; // کاربر تا ۵ دقیقه بعد از آخرین پیام آنلاین حساب می‌شود
