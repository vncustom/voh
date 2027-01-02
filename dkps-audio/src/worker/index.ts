import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { DropboxError, dropbox } from "./storage/dropbox";
import type { AppEnv } from "./env";
import { auth } from "./routes/auth";
import { users } from "./routes/users";
import { forms } from "./routes/forms";
import { review } from "./routes/review";
import { schedule } from "./routes/schedule";
import { files, uploads } from "./routes/uploads";
import { admin } from "./routes/admin";
import { partner } from "./routes/partner";
import { devices } from "./routes/devices";
import { frame } from "./routes/frame";
import { sync } from "./routes/sync";
import { runMaintenance } from "./maintenance";
import { writeLocked } from "./lib/write-lock";

export type { Env } from "./env";

const app = new Hono<AppEnv>();

// Bản xem trước kịch bản được hiển thị trong iframe của chính app
app.use("/api/files/:id/preview", async (c, next) => {
  await next();
  c.res.headers.set("X-Frame-Options", "SAMEORIGIN");
});

// Header bảo mật cho mọi phản hồi API (file tĩnh của SPA lấy từ public/_headers)
app.use("/api/*", secureHeaders({ xFrameOptions: "DENY", referrerPolicy: "same-origin", crossOriginResourcePolicy: "same-origin" }));
app.use("/api/*", async (c, next) => {
  await next();
  // dữ liệu API không được cache ở trình duyệt/proxy (trừ link tải đã tự đặt Cache-Control)
  if (!c.res.headers.has("Cache-Control")) c.res.headers.set("Cache-Control", "no-store");
});

// Máy dự phòng đang đưa dữ liệu về: tạm khóa thao tác ghi để hai bên không đè nhau. Xem và đăng nhập vẫn được.
const OPEN_WHILE_LOCKED = /^\/api\/(sync\/|auth\/(login|logout)$)/;
app.use("/api/*", async (c, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method) && !OPEN_WHILE_LOCKED.test(c.req.path) && (await writeLocked(c.env))) {
    return c.json({ error: "Đang đưa dữ liệu từ máy dự phòng về, tạm khóa thao tác ghi. Hãy thử lại sau vài phút." }, 423);
  }
  await next();
});

app.route("/api/auth", auth);
app.route("/api/users", users);
app.route("/api/forms", forms);
app.route("/api/review", review);
app.route("/api/schedule", schedule);
app.route("/api/uploads", uploads);
app.route("/api/files", files);
app.route("/api/admin", admin);
app.route("/api/frame", frame);
app.route("/api/sync/v1", sync); // bản dự phòng tại đài kéo và trả dữ liệu, xác thực bằng SYNC_KEY
app.route("/api/devices", devices);
app.route("/api/partner/v1", partner); // app ngoài, xác thực bằng chữ ký của máy đã đăng ký

app.onError((err, c) => {
  if (err instanceof DropboxError) {
    // 409 của Dropbox (vd incorrect_offset) trả nguyên văn để client biết offset đúng
    return c.json({ error: "dropbox", status: err.status, detail: err.body.slice(0, 2000) }, err.status === 409 ? 409 : 502);
  }
  console.error(err);
  return c.json({ error: "Lỗi hệ thống, vui lòng thử lại sau" }, 500);
});

app.get("/api/health", async (c) => {
  const row = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM channels").first<{ n: number }>();
  return c.json({ ok: true, channels: row?.n ?? 0, time: new Date().toISOString() });
});

// ---------------------------------------------------------------------------
// M0 SPIKE – bảo vệ bằng header X-Spike-Key (secret SPIKE_KEY). XÓA khi xong M0.
// ---------------------------------------------------------------------------
app.use("/api/spike/*", async (c, next) => {
  const given = new TextEncoder().encode(c.req.header("X-Spike-Key") ?? "");
  const want = new TextEncoder().encode(c.env.SPIKE_KEY ?? "");
  const ok = want.length > 0 && given.length === want.length && crypto.subtle.timingSafeEqual(given, want);
  if (!ok) return c.json({ error: "forbidden" }, 403);
  await next();
});

// Đo PBKDF2-SHA256 10.000 vòng. performance.now() trong Workers không chạy khi đang tính toán,
// nên số "ms" có thể = 0: hãy xem CPU time thật bằng `wrangler tail --format json` (trường cpuTime).
app.get("/api/spike/pbkdf2", async (c) => {
  const iterations = Math.min(Number(c.req.query("iter") ?? 10000), 100000);
  const t0 = Date.now();
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("test-password"), "PBKDF2", false, ["deriveBits"]);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return c.json({ iterations, wallMs: Date.now() - t0 });
});

app.get("/api/spike/dropbox/status", async (c) => {
  const [acc, usage] = await Promise.all([dropbox.account(c.env), dropbox.spaceUsage(c.env)]);
  return c.json({ account: acc.name.display_name, usedBytes: usage.used, allocatedBytes: usage.allocation.allocated ?? null });
});

// Upload theo khúc qua Worker (stateless cho spike)
app.post("/api/spike/start", async (c) => c.json({ sessionId: await dropbox.sessionStart(c.env) }));

app.put("/api/spike/chunk", async (c) => {
  const session = c.req.query("session") ?? "";
  const offset = Number(c.req.query("offset"));
  const length = Number(c.req.header("content-length"));
  if (!session || !Number.isFinite(offset) || !Number.isFinite(length) || length <= 0 || !c.req.raw.body) {
    return c.json({ error: "bad request" }, 400);
  }
  if (length > 64 * 1024 * 1024) return c.json({ error: "chunk quá lớn (tối đa 64 MiB)" }, 413);
  await dropbox.sessionAppend(c.env, session, offset, c.req.raw.body, length);
  return c.json({ received: offset + length });
});

app.post("/api/spike/finish", async (c) => {
  const session = c.req.query("session") ?? "";
  const offset = Number(c.req.query("offset"));
  const name = (c.req.query("name") ?? "file.bin").replace(/[^A-Za-z0-9._-]/g, "_");
  const path = `/spike/${Date.now()}_${name}`;
  const meta = await dropbox.sessionFinish(c.env, session, offset, path);
  return c.json({ path, size: meta.size, contentHash: meta.content_hash });
});

// Phát/tải: link tạm 4h hỗ trợ Range
app.get("/api/spike/link", async (c) => {
  const r = await dropbox.temporaryLink(c.env, c.req.query("path") ?? "");
  return c.json({ link: r.link, size: r.metadata.size });
});

app.delete("/api/spike/file", async (c) => {
  await dropbox.delete(c.env, c.req.query("path") ?? "");
  return c.json({ ok: true });
});

export default {
  fetch: app.fetch,
  // Cron Trigger (wrangler.jsonc > triggers.crons)
  async scheduled(_event: ScheduledController, env: AppEnv["Bindings"], ctx: ExecutionContext) {
    ctx.waitUntil(runMaintenance(env));
  },
} satisfies ExportedHandler<AppEnv["Bindings"]>;
