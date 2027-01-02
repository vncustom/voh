// Bản dự phòng: chạy đúng API của src/worker trên Node, với SQLite thay D1 và đăng nhập HTV SSO thay mật khẩu.
import { timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import worker from "../src/worker/index";
import type { Env } from "../src/worker/env";
import { CSRF_HEADER, CSRF_VALUE } from "../src/worker/middleware";
import { createD1 } from "./db";
import { ModeError, type ModeControl } from "./mode";
import { ReturnError, type Choice, type ReturnResult } from "./return";
import { sloGuard, ssoRoutes, type SsoConfig } from "./sso";
import { staticFiles } from "./static";

export { createD1, migrate, openDatabase } from "./db";
export { createPull } from "./pull";
export { createMirror } from "./mssql";
export { mssqlConnect } from "./mssql-driver";
export { createSync } from "./sync";
export { createMode } from "./mode";
export { createReturn } from "./return";
export { SYNC_TABLES } from "../src/worker/lib/sync-tables";
export { default as cloudWorker } from "../src/worker/index"; // để test đóng vai bản Cloudflare

export interface LocalOptions {
  db: DatabaseSync;
  /** Biến môi trường như trên Worker (SESSION_SECRET, DROPBOX_*, ADMIN_USERS). */
  vars: Pick<Env, "SESSION_SECRET" | "ADMIN_USERS" | "DROPBOX_APP_KEY" | "DROPBOX_APP_SECRET" | "DROPBOX_REFRESH_TOKEN">;
  sso: SsoConfig;
  webDir: string;
  fetch?: typeof fetch; // thay được khi test
  /** Có khi máy này đồng bộ với cloud. Ở chế độ chờ web chỉ được xem, vì sửa đổi ở đây sẽ bị cloud ghi đè. */
  sync?: {
    mode: ModeControl;
    status: () => { cloud: { ok: boolean | null; at: string } } | null; // null: cấu hình đồng bộ sai
    giveBack?: (choices: Choice[], by: string) => Promise<ReturnResult>; // trả dữ liệu về cloud (return.ts)
  };
}

// Workers có sẵn crypto.subtle.timingSafeEqual, Node thì không
const bytes = (v: ArrayBuffer | ArrayBufferView) => (ArrayBuffer.isView(v) ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength) : new Uint8Array(v));
const subtle = crypto.subtle as { timingSafeEqual?: typeof crypto.subtle.timingSafeEqual };
subtle.timingSafeEqual ??= (a, b) => timingSafeEqual(bytes(a), bytes(b));

// Lúc dự phòng chỉ làm quy trình phiếu; quản trị (người dùng, danh mục, khung, máy đối tác) làm trên cloud
const BACKUP_WRITES = /^\/api\/(forms|uploads|files|review)(\/|$)/;

const ctx = {
  waitUntil: (p: Promise<unknown>) => void p.catch((e) => console.error(e)),
  passThroughOnException: () => {},
};

export function createLocalApp(o: LocalOptions) {
  const d1 = createD1(o.db);
  // SPIKE_KEY rỗng: trang thử nghiệm M0 luôn bị từ chối. SSO_LOGIN: không bắt đổi mật khẩu.
  const env = { ...o.vars, DB: d1, SPIKE_KEY: "", SSO_LOGIN: "1", KEEP_OLD_FILES: "1" } as unknown as Env;
  const deps = { db: d1, sessionSecret: o.vars.SESSION_SECRET, fetch: o.fetch ?? fetch };
  const serveStatic = staticFiles(o.webDir);

  const app = new Hono();
  // chỉ đăng nhập bằng SSO
  for (const path of ["/api/auth/login", "/api/auth/change-password"]) {
    app.all(path, (c) => c.json({ error: "Bản dự phòng chỉ đăng nhập bằng HTV SSO" }, 404));
  }
  app.use("/api/*", sloGuard(o.sso, deps));
  app.route("/", ssoRoutes(o.sso, deps));
  // người đang đăng nhập, hỏi chính API của Worker để dùng đúng cách kiểm tra phiên và quyền
  const userOf = async (req: Request): Promise<{ username: string; roles: string[] } | null> => {
    const me = new Request(new URL("/api/auth/me", req.url), { headers: { Cookie: req.headers.get("Cookie") ?? "" } });
    const res = await worker.fetch!(me as never, env as never, ctx as never);
    return res.ok ? ((await res.json()) as { user: { username: string; roles: string[] } }).user : null;
  };

  const { sync } = o;
  // đang trả dữ liệu về thì không nhận thêm thao tác ghi, và chờ các thao tác đang chạy dở xong đã
  let returning = false;
  let busy = false; // đang trả về hoặc đang đổi chế độ
  let writing = 0;
  /** Chạy việc đổi dữ liệu cả máy: không nhận thao tác ghi mới, và chờ thao tác đang chạy dở xong đã. */
  async function alone<T>(work: () => Promise<T> | T, unfinished: () => T): Promise<T> {
    busy = true;
    try {
      for (let i = 0; writing && i < 300; i++) await new Promise((done) => setTimeout(done, 100));
      return writing ? unfinished() : await work();
    } finally {
      busy = false;
    }
  }
  const modeInfo = () => {
    if (!sync) return { mode: null };
    const cloud = sync.status()?.cloud;
    return { ...sync.mode.info(), returning, cloud: { ok: cloud?.ok ?? null, at: cloud?.at ?? "" } };
  };

  if (sync) {
    app.use("/api/*", async (c, next) => {
      const { method, path } = c.req;
      if (["GET", "HEAD", "OPTIONS"].includes(method) || ["/api/auth/logout", "/api/local/mode", "/api/local/return"].includes(path)) return next();
      if (returning) return c.json({ error: "Đang trả dữ liệu về Cloudflare, đợi một chút rồi thử lại" }, 409);
      if (busy) return c.json({ error: "Đang đổi chế độ, đợi một chút rồi thử lại" }, 409);
      if (sync.mode.current() !== "du_phong") return c.json({ error: "Bản dự phòng đang ở chế độ chờ, chỉ xem. Hãy thao tác trên Cloudflare." }, 409);
      if (!BACKUP_WRITES.test(path)) return c.json({ error: "Đang dự phòng chỉ tạo phiếu, upload và duyệt. Việc quản trị làm trên Cloudflare sau khi trả về." }, 409);
      writing++;
      try {
        await next();
      } finally {
        writing--;
      }
    });
    // tình trạng đồng bộ, chỉ admin
    app.get("/api/local/sync", async (c) => {
      const user = await userOf(c.req.raw);
      if (!user) return c.json({ error: "unauthorized" }, 401);
      if (!user.roles.includes("admin")) return c.json({ error: "forbidden" }, 403);
      return c.json(sync.status() ?? { error: "Cấu hình đồng bộ chưa đúng" });
    });
  }

  app.get("/api/local/mode", async (c) => ((await userOf(c.req.raw)) ? c.json(modeInfo()) : c.json({ error: "unauthorized" }, 401)));
  app.post("/api/local/mode", async (c) => {
    if (c.req.header(CSRF_HEADER) !== CSRF_VALUE) return c.json({ error: "forbidden" }, 403);
    const user = await userOf(c.req.raw);
    if (!user) return c.json({ error: "unauthorized" }, 401);
    if (!user.roles.includes("admin")) return c.json({ error: "forbidden" }, 403);
    if (!sync) return c.json({ error: "Máy này chưa cấu hình đồng bộ với Cloudflare" }, 409);
    const { mode } = (await c.req.json().catch(() => ({}))) as { mode?: string };
    if (mode !== "du_phong" && mode !== "cho") return c.json({ error: "Chế độ không hợp lệ" }, 400);
    if (busy) return c.json({ error: "Đang trả dữ liệu hoặc đổi chế độ, đợi một chút" }, 409);
    const change = () => {
      try {
        if (mode === "du_phong") sync.mode.start(user.username);
        else sync.mode.stop(user.username);
      } catch (e) {
        if (e instanceof ModeError) return c.json({ error: e.message }, 409);
        throw e;
      }
      return c.json(modeInfo());
    };
    // về chế độ chờ: upload đang dở mà chưa ghi xong thì dữ liệu của nó sẽ không được đem trả
    return mode === "cho" ? alone<Response>(change, () => c.json({ error: "Còn thao tác đang chạy dở, thử lại sau" }, 409)) : change();
  });

  app.post("/api/local/return", async (c) => {
    if (c.req.header(CSRF_HEADER) !== CSRF_VALUE) return c.json({ error: "forbidden" }, 403);
    const user = await userOf(c.req.raw);
    if (!user) return c.json({ error: "unauthorized" }, 401);
    if (!user.roles.includes("admin")) return c.json({ error: "forbidden" }, 403);
    if (!sync?.giveBack) return c.json({ error: "Máy này chưa cấu hình đồng bộ với Cloudflare" }, 409);
    const body = (await c.req.json().catch(() => ({}))) as { choices?: unknown };
    const choices = (Array.isArray(body.choices) ? (body.choices as Choice[]) : []).filter((x) => x?.take === "local" || x?.take === "cloud");
    const giveBack = sync.giveBack;
    // hỏi và giữ chỗ không có await ở giữa, để hai người bấm cùng lúc không chạy hai lần
    if (busy) return c.json({ error: "Đang trả dữ liệu hoặc đổi chế độ, đợi một chút" }, 409);
    returning = true;
    try {
      return await alone<Response>(
        async () => c.json(await giveBack(choices, user.username)),
        () => c.json({ error: "Còn thao tác đang chạy dở, thử lại sau" }, 409),
      );
    } catch (e) {
      if (e instanceof ReturnError) return c.json({ error: e.message }, 409);
      throw e;
    } finally {
      returning = false;
    }
  });

  app.all("/api/*", async (c) => worker.fetch!(c.req.raw as never, env as never, ctx as never));
  app.all("*", (c) => serveStatic(c.req.raw));
  app.onError((err, c) => {
    console.error(err);
    return c.json({ error: "Lỗi hệ thống, vui lòng thử lại sau" }, 500);
  });
  return app;
}
