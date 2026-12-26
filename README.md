# Cyber Arena — ربات تلگرامی بازی امنیت سایبری + پنل شخصی وب

بازی گروهی و رقابتی با دو تیم **هکر** و **پلیس**، اقتصاد بایت، سرور شخصی، راکتور استخراج و پنل وب.
پیام‌های گروه کوتاه و فشرده‌اند و همه‌چیز در یک پروسه اجرا می‌شود: ربات (aiogram 3) + پنل (FastAPI) + زمان‌بند (APScheduler).

---

## ۱) معماری

```
┌──────────────┐   long polling    ┌───────────────────────────────┐
│  Telegram    │◄─────────────────►│ app/bot/bot.py (aiogram 3)    │
└──────────────┘                   │  - میان‌افزار: نشست DB + آنلاین│
                                   │  - دستورها و دکمه‌های شیشه‌ای  │
┌──────────────┐   HTTPS           └──────────────┬────────────────┘
│  مرورگر کاربر │◄────────────────┐               │
└──────────────┘                 │               ▼
                        ┌────────┴─────────┐  ┌──────────────────────────┐
                        │ app/web/server.py│  │ app/game/engine.py       │
                        │ FastAPI + Jinja  │─►│ منطق بازی (تنها منبع     │
                        └────────┬─────────┘  │ قوانین)                  │
                                 │            └───────────┬──────────────┘
                                 │                        ▼
                                 │            ┌──────────────────────────┐
                                 │            │ SQLAlchemy → SQLite / PG │
                                 │            └───────────▲──────────────┘
                        ┌────────┴─────────┐               │
                        │ app/scheduler.py │───────────────┘
                        │ راکتور / حمله NPC│
                        │ رفع محدودیت ۲۰دق │
                        └──────────────────┘
     app/notify.py: پل ربات برای restrict/unrestrict اعضای گروه
```

| لایه | فایل | وظیفه |
|---|---|---|
| قوانین ثابت | `app/game/rules.py` | همه اعداد بازی: حملات، قیمت‌ها، سپر، XP، دما |
| منطق بازی | `app/game/engine.py` | حمله، دفاع، مسدودسازی، انتقال بایت، فروشگاه، کارگاه، راکتور، باخت پیاپی |
| داده | `app/models.py`, `app/db.py` | مدل‌ها و نشست دیتابیس |
| ربات | `app/bot/bot.py` | رابط گروهی و خصوصی، محدودیت چت ۲۰ دقیقه‌ای |
| پنل | `app/web/server.py`, `app/web/templates/` | داشبورد، اعضا، اسکن، شروع حمله |
| زمان‌بند | `app/scheduler.py` | سه کار زمان‌بندی‌شده |
| اجرا | `run.py` | ربات + وب + زمان‌بند در یک حلقه asyncio |

اصل طراحی: ربات و پنل هیچ قانونی را خودشان پیاده نمی‌کنند؛ هر دو فقط `engine` را صدا می‌زنند.

---

## ۲) مدل داده

**users**
| ستون | نوع | توضیح |
|---|---|---|
| id | BigInteger PK | ID عددی تلگرام |
| username, first_name | String | نام کاربری و نام |
| team | String | `none` / `hacker` / `police` |
| level, xp | Integer | سطح و XP (XP لازم برای L→L+1 = 50×L) |
| bytes | Integer | بایت (واحد پول)، شروع: 100 |
| points | Integer | امتیاز |
| heat | Integer | دمای سرور ۰..۱۰۰ |
| shield_tier | Integer | ۰=بدون سپر، ۱=۱۰٪، ۲=۵۰٪، ۳=۸۰٪ |
| consecutive_losses | Integer | باخت پیاپی (در ۲۰ → محدودیت) |
| muted_until, mute_chat_id | DateTime / BigInteger | پایان محدودیت و گروه مربوطه |
| hack_blocked_until | DateTime | قفل هکر توسط پلیس |
| reactor_level, last_mined_at | Integer / DateTime | راکتور و زمان آخرین استخراج |
| group_chat_id, group_title | BigInteger / String | گروهی که کاربر در آن فعال است |
| last_seen | DateTime | آخرین فعالیت (مبنای آنلاین/آفلاین) |
| wins, hacks_ok, hacks_fail | Integer | آمار عملیات |

**workshops** (کلید: user_id): `cpu`, `cooler`, `network`, `storage`, `firewall`, `tracker` — هرکدام ۰ تا ۱۰.
**inventories**: `(user_id, item)` یکتا، `qty` — بدافزارهای خریداری‌شده.
**hack_logs**: `attacker_id`, `target_id`, `action`, `success`, `xp_gain`, `bytes_gain`, `chat_id`, `created_at` — تاریخچه همه عملیات (حمله، دفاع، مسدودسازی، انتقال، NPC با attacker_id=0).
**login_tokens**: `token` PK، `user_id`، `expires_at`، `used` — لینک یک‌بارمصرف ورود به پنل (۱۰ دقیقه).

> ثروت = بایت + ارزش دارایی‌ها (سپر، سطح راکتور، قطعات کارگاه) و در `engine.wealth` محاسبه می‌شود.

---

## ۳) منطق بازی

### تیم‌ها
- `/start` → دکمه «هکر / پلیس». تیم فقط یک بار انتخاب می‌شود.
- هکر: حمله می‌کند و بایت می‌دزدد. پلیس: با `/block` هکر را ۱۰ دقیقه قفل می‌کند، ۱۰٪ مزیت دفاعی دارد و XP و امتیاز می‌گیرد.

### حملات (هکر)
| حمله | هزینه | موفقیت پایه | XP | غنیمت | گرما | از سطح |
|---|---|---|---|---|---|---|
| جرقه Spark | 10 | 70٪ | 6 | 5–15 | 4 | 1 |
| هک گوشی | 20 | 55٪ | 12 | 15–40 | 8 | 1 |
| DDoS | 25 | 50٪ | 15 | 10–30 | 10 | 2 |
| نفوذ Intrusion | 35 | 45٪ | 20 | 30–70 | 12 | 3 |
| تروجان Trojan | 40 | 40٪ | 24 | 40–90 | 14 | 4 |
| باج‌افزار Ransomware | 60 | 35٪ | 35 | 70–150 | 18 | 5 |

فرمول شانس موفقیت:
```
base    = success + 0.20/0.30 (بدافزار) + 0.06×cpu       (Zero-day → base = 1.0)
base   *= 0.5  اگر heat ≥ 80                              (سرور داغ)
prevent = shield (10/50/80٪) + 0.03×firewall + 0.10 اگر هدف پلیس باشد   (حداکثر 95٪)
chance  = max(0.02, min(base,1) × (1 − prevent))
```
غنیمت = `rand(lo,hi) × (1 + 0.10×network) × ضریب بدافزار × 0.5 اگر داغ` و هرگز بیشتر از موجودی هدف نیست.
هزینه حمله در هر صورت کم می‌شود. موفقیت: XP، امتیاز، `hacks_ok+1`، ریست باخت پیاپی، گرما. شکست: گرما نصف، امتیاز −۱، باخت پیاپی +۱.

### گرما و خنک‌کننده
هر حمله گرما اضافه می‌کند. از ۸۰ به بالا حمله نصف می‌شود؛ در ۱۰۰ حمله ممکن نیست. خنک‌کننده فروشگاه ۲۵ بایت = ۳۰− گرما. خنک‌کننده کارگاه هر سطح ۵− گرما در ساعت (job ساعتی).

### سپر و دیوار آتش
سپر سه سطح دارد: ۱۰٪ (۱۲۰ بایت)، ۵۰٪ (۳۵۰)، ۸۰٪ (۷۰۰) و از منوی ربات (/menu → 🛡 سپر) ارتقا می‌گیرد. دیوار آتش یکی از قطعات کارگاه است و هر سطح ۳٪ دفاع می‌دهد.

### فروشگاه بدافزار
| کالا | قیمت | اثر |
|---|---|---|
| خنک‌کننده | 25 | فوری: ۳۰− گرما |
| Exploit Kit | 60 | موفقیت +۲۰٪ در حمله بعدی |
| Botnet | 110 | موفقیت +۳۰٪ و غنیمت ×۱٫۵ |
| Zero-day | 220 | موفقیت قطعی پیش از اثر سپر |

بدافزار در انبار ذخیره می‌شود و هنگام حمله (از پنل) مصرف می‌شود.

### کارگاه سرورسازی
هر قطعه ۰→۱۰: `هزینه = base_cost × (سطح فعلی + ۱)` و شرط `hacks_ok ≥ 2 × سطح جدید`.
قطعات: پردازنده (+۶٪ موفقیت)، خنک‌کننده (۵− دما/ساعت)، ارتباط شبکه (+۱۰٪ غنیمت)، مخزن (+۱۰ بایت/ساعت)، دیوار آتش (+۳٪ دفاع)، سامانه ردیابی (+۵٪ موفقیت مسدودسازی پلیس).

### دیتاسنتر (راکتور)
```
rate = (200 + 10×storage) × (1 + 0.25×(reactor_level−1))     بایت در ساعت
```
- job ساعتی `reactor_tick` همه کاربران فعال را استخراج می‌کند.
- `mine_pending` هنگام باز کردن منو/پنل ساعت‌های کامل گذشته را هم می‌دهد (سقف ۲۴ ساعت).
- تقویت راکتور (تا L10): `هزینه = 250 × reactor_level` و شرط `hacks_ok ≥ 3 × reactor_level`.

### انتقال بایت
`/pay 50 @user` یا ریپلای روی پیام هدف + `/pay 50`. انتقال فوری و بدون کارمزد است.

### باخت پیاپی و محدودیت ۲۰ دقیقه‌ای
باخت = حمله ناموفق هکر، مسدودسازی ناموفق پلیس، هک شدن توسط هکر دیگر، یا حمله موفق هکر رقیب. هر موفقیت (حمله، دفاع، مسدودسازی) شمارنده را صفر می‌کند.
در رسیدن به **۲۰ باخت پیاپی**: `muted_until = اکنون + ۲۰ دقیقه`، شمارنده صفر می‌شود و ربات با `restrictChatMember(can_send_messages=False)` کاربر را فقط در همان گروه محدود می‌کند (حذف نمی‌شود). job `unmute_tick` هر ۳۰ ثانیه محدودیت‌های تمام‌شده را برمی‌دارد.

### هکرهای رقیب (NPC)
هر ساعت `raid_tick`: هر کاربر سطح ۲ به بالا با احتمال `min(0.5, 0.04×level)` مورد حمله قرار می‌گیرد.
```
قدرت NPC   = 0.25 + 0.05×level
شانس هک    = clamp(قدرت − دفاع کاربر, 0.05, 0.90)
موفق: 10٪ موجودی + 3×level بایت کم می‌شود، امتیاز −۵، باخت پیاپی +۱
ناموفق: +۵ XP، +۳ امتیاز، ریست باخت پیاپی
```

### زمان‌بندی (APScheduler، منطقه UTC)
| job | زمان | کار |
|---|---|---|
| reactor_tick | هر ساعت، دقیقه ۰ | استخراج بایت + خنک‌سازی غیرفعال |
| raid_tick | هر ساعت، دقیقه ۵ | حمله هکرهای رقیب |
| unmute_tick | هر ۳۰ ثانیه | آزادسازی کاربران با محدودیت تمام‌شده |

---

## ۴) ربات تلگرام

| دستور | کار |
|---|---|
| `/start` | انتخاب تیم یا نمایش منو |
| `/menu` | پنل فرمان: پروفایل، حمله، فروشگاه، کارگاه، دیتاسنتر، سپر، پنل وب |
| `/profile` | کارت کوتاه کاربر |
| `/hack` | انتخاب نوع حمله → انتخاب هدف از همین گروه → نتیجه در همان پیام |
| `/scan` | اسکن هدف (ریپلای یا `@username`) |
| `/block` | مسدودسازی هکر (فقط پلیس) |
| `/pay` | انتقال بایت |
| `/panel` | لینک ورود به پنل وب (فقط چت خصوصی) |
| `/help` | راهنما |

- دکمه‌های شیشه‌ای: `team:`, `attack`, `atk:<key>`, `hit:<key>:<id>`, `shop`, `buy:<item>`, `ws`, `up:<part>`, `dc`, `boost`, `shield`, `sh:next`, `panel`.
- میان‌افزار `GameMiddleware` روی هر پیام و کال‌بک: ساخت/به‌روزرسانی کاربر، `last_seen`، `group_chat_id` و نشست دیتابیس.
- **آنلاین** = آخرین فعالیت کمتر از ۵ دقیقه پیش. برای ثبت اعضای گروه، ربات باید پیام‌های گروه را ببیند (Privacy را در BotFather غیرفعال کنید).
- خطاهای قوانین (`GameError`) با `dp.errors` به‌صورت پیام کوتاه یا alert نمایش داده می‌شوند.

نمونه پیام‌های گروه:
```
💥 نفوذ (Intrusion) موفق | @target
Loot +42B | XP +20 | Level Up → 3
Heat 32/100
```
```
🛡 جرقه (Spark) دفع شد | @target
Firewall/Shield مهار کرد | Heat 12/100
باخت پیاپی: 3/20
```
برای جلوگیری از شلوغی گروه، بعد از `/hack` همان یک پیام ویرایش می‌شود.

---

## ۵) پنل وب

ورود بدون رمز: در چت خصوصی ربات `/panel` → لینک یک‌بارمصرف ۱۰ دقیقه‌ای → `GET /login?token=...` توکن را مصرف و کوکی امضاشده (itsdangerous، ۷ روز) می‌سازد.

| مسیر | توضیح |
|---|---|
| `GET /` | داشبورد: ثروت، موجودی بایت، سطح و XP، امتیاز، تیم، دمای سرور، وضعیت دیوار آتش (سپر + firewall + درصد جلوگیری)، راکتور زنده و شمارش تا استخراج بعدی، قطعات کارگاه، تاریخچه هک‌های موفق، لیست اعضای گروه با ID عددی، نام کاربری، سطح، تیم، آنلاین/آفلاین و زمان آخرین آنلاین، فرم اسکن |
| `GET /scan?target=ID` | نتیجه اسکن: تیم، سطح، سپر دارد/ندارد و درصد، دیوار آتش، آنلاین/آفلاین، قفل پلیس؛ جدول حملات با شانس تقریبی و فرم شروع حمله (+ انتخاب بدافزار از انبار) |
| `POST /attack` | اجرای حمله از طریق همان `engine.attack`، اعمال محدودیت ۲۰ دقیقه‌ای در گروه از طریق ربات، ریدایرکت به صفحه اسکن با نتیجه |
| `GET /login`, `GET /logout` | ورود و خروج |

نکته: اگر کاربر هنوز در هیچ گروهی پیام نداده باشد، به‌جای اعضای گروه، آخرین کاربران ثبت‌شده نمایش داده می‌شوند.

---

## ۶) ساختار فایل‌ها و نمونه کد اصلی

```
cyber_arena/
├─ run.py                      اجرای ربات + پنل + زمان‌بند
├─ requirements.txt
├─ .env.example
├─ app/
│  ├─ config.py                خواندن .env
│  ├─ db.py                    engine / SessionLocal / init_db
│  ├─ models.py                User, Workshop, Inventory, HackLog, LoginToken
│  ├─ notify.py                پل restrict/unrestrict با ربات
│  ├─ scheduler.py             reactor_tick, raid_tick, unmute_tick
│  ├─ timeutil.py              نمایش وقت تهران
│  ├─ game/
│  │  ├─ rules.py              همه اعداد بازی
│  │  └─ engine.py             منطق بازی
│  ├─ bot/
│  │  └─ bot.py                aiogram router، کیبوردها، دستورها
│  └─ web/
│     ├─ server.py             FastAPI
│     └─ templates/            base.html, login.html, dashboard.html, scan.html
└─ scripts/
   └─ smoke_test.py            تست دود بدون توکن تلگرام
```

نمونه‌هایی از قلب منطق (`app/game/engine.py`):

```python
def attack(session, attacker, target, action, malware=None) -> dict:
    cfg = R.ATTACKS[action]
    ...
    if guaranteed:
        base = 1.0
    else:
        base = cfg["success"] + bonus + 0.06 * a_ws.cpu
    if hot and not guaranteed:
        base *= 0.5
    prevent = defense_chance(target)          # سپر + firewall + مزیت پلیس
    chance = max(0.02, min(base, 1.0) * (1.0 - prevent))
    success = random.random() < chance
    ...
```

```python
def _register_loss(user, chat_id=None):
    user.consecutive_losses += 1
    if user.consecutive_losses >= R.LOSS_STREAK_LIMIT:      # 20
        user.consecutive_losses = 0
        chat = chat_id or user.group_chat_id
        user.muted_until = utcnow() + timedelta(minutes=R.MUTE_MINUTES)   # 20
        user.mute_chat_id = chat
        if chat:
            return (chat, user.id)
    return None
```

```python
def mine_pending(session, user) -> int:
    elapsed = min(int((utcnow() - user.last_mined_at).total_seconds() // 3600), R.REACTOR_MINE_CAP_HOURS)
    if elapsed <= 0:
        return 0
    gain = elapsed * reactor_rate(user)
    user.bytes += gain
    user.last_mined_at += timedelta(hours=elapsed)
    return gain
```

---

## اجرا

1. در BotFather یک ربات بسازید، توکن را بگیرید. با `/setprivacy` گزینه **Disable** را بزنید تا ربات پیام‌های گروه را ببیند. ربات را در گروه **ادمین** کنید و اجازه «محدود کردن اعضا» بدهید.
2. فایل `.env` را از `.env.example` بسازید و `BOT_TOKEN`، `SESSION_SECRET` و `PANEL_BASE_URL` را پر کنید.
3. نصب و اجرا:

```bash
python -m venv .venv
.venv/Scripts/python -m pip install -r requirements.txt     # ویندوز
# source .venv/bin/activate && pip install -r requirements.txt   # لینوکس/مک
.venv/Scripts/python run.py
```

4. در گروه: `/start` → انتخاب تیم → `/menu` یا `/hack`. در چت خصوصی: `/panel` برای ورود به پنل.
5. اگر BOT_TOKEN خالی باشد، فقط پنل روی `http://127.0.0.1:8000` بالا می‌آید (حالت توسعه).

### استقرار
- پنل را با Nginx/Caddy روی دامنه با HTTPS منتشر کنید، `PANEL_BASE_URL` را همان آدرس بگذارید و `WEB_HOST=127.0.0.1` را نگه دارید.
- برای PostgreSQL: `pip install "psycopg[binary]"` و `DATABASE_URL=postgresql+psycopg://user:pass@host:5432/cyber_arena`.
- اگر ویندوز خطای `winerror 10013` داد، آن پورت در محدوده رزروشده ویندوز است؛ `WEB_PORT` را عوض کنید (مثلاً 14918).

## استقرار روی GitHub و کلاودفلر

- مخزن گیت‌هاب: <https://github.com/sinfxi/cyber_arena>
- نسخه زنده روی کلاودفلر: <https://cyber-arena.99lq9ohj-kfshcd.workers.dev>

### چرا نسخه جدا در `cloudflare/`؟
Cloudflare Workers نمی‌تواند ربات Python با long polling، SQLAlchemy و APScheduler را اجرا کند. بنابراین همان بازی در `cloudflare/` با JavaScript پیاده شد:

| بخش | پیاده‌سازی روی Cloudflare |
|---|---|
| ذخیره‌سازی | یک Durable Object به نام `Arena` با SQLite داخلی (همه وضعیت بازی، بدون نیاز به D1) |
| ربات | Webhook روی `/tg/<secret>`؛ همان دستورها و دکمه‌ها؛ محدودیت گروه با `restrictChatMember` |
| زمان‌بندی | Cron هر دقیقه: رفع محدودیت ۲۰ دقیقه‌ای، استخراج ساعتی راکتور (دقیقه ۰)، حمله NPC (دقیقه ۵) |
| پنل | همان داشبورد، اسکن، حمله و ورود با لینک یک‌بارمصرف `/panel` |
| قوانین | `cloudflare/src/rules.js` هم‌ارز `app/game/rules.py`؛ منطق در `cloudflare/src/engine.js` |

فایل‌ها: `wrangler.jsonc`, `schema.sql`, `src/{index,arena,cron,engine,rules,schema,telegram,panel}.js`, `scripts/logic_test.mjs`.

### راه‌اندازی ربات روی نسخه کلاودفلر
1. در `@BotFather` ربات بسازید، با `/setprivacy` گزینه Disable را بزنید، و ربات را در گروه **ادمین** کنید (اجازه محدود کردن اعضا).
2. توکن را secret کنید (از پوشه `cloudflare/`):
   ```bash
   npx wrangler secret put BOT_TOKEN
   ```
3. Worker هر ۱۰ دقیقه وبهوک تلگرام را خودش روی آدرس خودش تنظیم می‌کند. بعد در گروه `/start` بزنید و در چت خصوصی `/panel` برای ورود به پنل.
4. اگر دامنه یا نام Worker عوض شد، `PANEL_BASE_URL` را در `wrangler.jsonc` به‌روز و دوباره deploy کنید.

`SESSION_SECRET` (کلید امضای کوکی پنل) به‌صورت secret روی Worker ست شده است. راز وبهوک از همین مقدار مشتق می‌شود.

### deploy مجدد و تست
```bash
cd cloudflare
npx wrangler deploy                 # انتشار Worker
node scripts/logic_test.mjs         # تست منطق بازی، ربات، پنل و cron (بدون توکن تلگرام)
```
`logic_test.mjs` با SQLite داخلی Node و یک Telegram Bot API جعلی اجرا می‌شود (۸۶ بررسی: تیم‌ها، حمله، سپر، فروشگاه، کارگاه، راکتور، انتقال بایت، مسدودسازی پلیس، ۲۰ باخت پیاپی، وبهوک ربات، جریان کامل پنل و cron).

## تست دود

```bash
.venv/Scripts/python scripts/smoke_test.py
```

این تست بدون توکن تلگرام اجرا می‌شود و تیم‌ها، حمله و XP، سپر، فروشگاه، کارگاه، راکتور، انتقال بایت، مسدودسازی پلیس، محدودیت ۲۰ دقیقه‌ای، jobهای زمان‌بند و کل جریان پنل (ورود با توکن، داشبورد، اسکن، حمله) را روی سرور واقعی uvicorn بررسی می‌کند.
