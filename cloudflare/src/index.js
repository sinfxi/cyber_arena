// نقطه ورود Worker: همه درخواست‌ها به Durable Object «Arena» می‌روند.
import {Arena} from "./arena.js";
import {setupWebhook, webhookSecret} from "./telegram.js";

export {Arena};

const arenaStub = (env) => env.ARENA.get(env.ARENA.idFromName("global"));

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // کار زمان‌بندی فقط با راز داخلی قابل صدا زدن است
    if (url.pathname === "/__cron" && request.headers.get("x-arena-cron") !== (await webhookSecret(env))) {
      return new Response("forbidden", {status: 403});
    }
    return arenaStub(env).fetch(request);
  },

  async scheduled(controller, env, ctx) {
    const scheduledMs = controller.scheduledTime || Date.now();
    const minute = new Date(scheduledMs).getUTCMinutes();
    ctx.waitUntil((async () => {
      try {
        await arenaStub(env).fetch("https://arena/__cron", {
          method: "POST",
          headers: {"content-type": "application/json", "x-arena-cron": await webhookSecret(env)},
          body: JSON.stringify({minute}),
        });
        // هر ۱۰ دقیقه: اگر BOT_TOKEN ست شده باشد، وبهوک تلگرام را روی همین Worker تنظیم می‌کند.
        if (minute % 10 === 0) await setupWebhook(env);
      } catch (e) {
        console.error("scheduled error", e);
      }
    })());
  },
};
