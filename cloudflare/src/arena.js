// Durable Object «Arena»: تمام وضعیت بازی در یک SQLite داخلی نگه داشته می‌شود.
// یک لایه سازگار با API D1 روی sql داخلی می‌سازیم تا engine.js بدون تغییر کار کند.

import {DurableObject} from "cloudflare:workers";
import {SCHEMA} from "./schema.js";
import {runCron} from "./cron.js";
import {handleTelegram} from "./telegram.js";
import {handlePanel} from "./panel.js";

function d1Like(sql) {
  return {
    prepare(query) {
      let args = [];
      const stmt = {
        bind(...a) { args = a; return stmt; },
        async first() { return sql.exec(query, ...args).toArray()[0] ?? null; },
        async all() { return {results: sql.exec(query, ...args).toArray()}; },
        async run() { sql.exec(query, ...args); return {success: true}; },
      };
      return stmt;
    },
  };
}

export class Arena extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.db = d1Like(this.sql);
    this.ready = false;
  }

  ensureSchema() {
    if (this.ready) return;
    for (const stmt of SCHEMA) this.sql.exec(stmt);
    this.ready = true;
  }

  async fetch(request) {
    this.ensureSchema();
    const url = new URL(request.url);
    if (url.pathname === "/__cron") {
      const body = await request.json().catch(() => ({}));
      await runCron(this.env, this.db, body.minute ?? -1);
      return new Response("ok");
    }
    if (url.pathname === "/__health") {
      try {
        const row = this.sql.exec("SELECT 1 AS ok").toArray()[0];
        const dbOk = row?.ok === 1;
        return Response.json({ok: dbOk, db: dbOk ? "ok" : "error"}, {status: dbOk ? 200 : 503});
      } catch (e) {
        return Response.json({ok: false, db: "error", error: String(e?.message || e)}, {status: 503});
      }
    }
    if (url.pathname.startsWith("/tg/")) {
      return handleTelegram(this.env, this.db, request, url);
    }
    return handlePanel(this.env, this.db, request, url);
  }
}
