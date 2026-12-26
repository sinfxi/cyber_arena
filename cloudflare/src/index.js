// نقطه ورود Worker: همه درخواست‌ها به Durable Object «Arena» می‌روند.
import {Arena} from "./arena.js";
import {setupWebhook, webhookSecret} from "./telegram.js";

export {Arena};

const arenaStub = (env) => env.ARENA.get(env.ARENA.idFromName("global"));

async function healthz(env) {
  const base = {worker: "ok", time: new Date().toISOString()};
  try {
    const res = await arenaStub(env).fetch("https://arena/__health");
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      return Response.json({ok: false, ...base, durable_object: "error"}, {status: 503});
    }
    const out = {ok: true, ...base, durable_object: "ok", db: data.db};
    try {
      const page = await arenaStub(env).fetch("https://arena/login");
      const html = await page.text();
      out.panel = page.status === 200 && html.includes("ورود به پنل") ? "ok" : "error";
      out.panel_status = page.status;
    } catch (e) {
      out.panel = "error";
    }
    if (out.panel !== "ok") return Response.json({ok: false, ...out}, {status: 503});
    return Response.json(out);
  } catch (e) {
    return Response.json({ok: false, ...base, durable_object: "unreachable", error: String(e?.message || e)}, {status: 503});
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/healthz" && (request.method === "GET" || request.method === "HEAD")) {
      return healthz(env);
    }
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
