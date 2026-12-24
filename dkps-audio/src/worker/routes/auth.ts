import { Hono, type Context } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import type { AppEnv } from "../env";
import { dummyVerify, hashPassword, needsRehash, safeEqual, signSession, verifyPassword } from "../lib/crypto";
import {
  SESSION_COOKIE,
  SESSION_TTL_SEC,
  auditStmt,
  authRequired,
  csrf,
  nowIso,
  toSessionUser,
} from "../middleware";

export const auth = new Hono<AppEnv>();
auth.use("*", csrf);

const MAX_FAILS = 5;
const LOCK_MINUTES = 15;
const IP_WINDOW_SEC = 600;
const IP_MAX_FAILS = 30;

interface LoginRow {
  username: string;
  full_name: string;
  active: number;
  must_change_pw: number;
  session_ver: number;
  ds_ban: string;
  ds_vai_tro: string;
  pw_hash: string;
  failed_count: number;
  locked_until: string;
  roles: string | null;
}

/** Kiểm tra mật khẩu: pw_hash rỗng => so với DEFAULT_PASSWORD (nếu đã cấu hình), ngược lại PBKDF2. */
async function checkPassword(env: AppEnv["Bindings"], pw: string, stored: string): Promise<boolean> {
  if (stored === "") {
    const def = env.DEFAULT_PASSWORD ?? "";
    return def.length > 0 && (await safeEqual(pw, def));
  }
  return verifyPassword(pw, stored, env.PASSWORD_PEPPER);
}

async function issueSession(c: Context<AppEnv>, secret: string, username: string, ver: number) {
  const token = await signSession(secret, { u: username, v: ver, exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SEC });
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Lax",
    path: "/",
    maxAge: SESSION_TTL_SEC,
  });
}

auth.post("/login", async (c) => {
  if (!c.env.SESSION_SECRET) return c.json({ error: "Chưa cấu hình SESSION_SECRET" }, 500);
  const body = await c.req.json<{ username?: string; password?: string }>().catch(() => ({}) as { username?: string; password?: string });
  const username = String(body.username ?? "").trim().toLowerCase();
  const password = String(body.password ?? "");
  if (!username || !password || username.length > 64 || password.length > 200) {
    return c.json({ error: "Nhập tên đăng nhập và mật khẩu" }, 400);
  }

  const ip = c.req.header("CF-Connecting-IP") ?? "unknown";
  const nowSec = Math.floor(Date.now() / 1000);
  const th = await c.env.DB.prepare("SELECT count, window_start FROM login_throttle WHERE ip = ?")
    .bind(ip)
    .first<{ count: number; window_start: number }>();
  if (th && nowSec - th.window_start < IP_WINDOW_SEC && th.count >= IP_MAX_FAILS) {
    return c.json({ error: "Đăng nhập sai quá nhiều lần từ địa chỉ này, thử lại sau ít phút" }, 429);
  }

  const u = await c.env.DB.prepare(
    `SELECT u.username, u.full_name, u.active, u.must_change_pw, u.session_ver, u.ds_ban, u.ds_vai_tro, u.pw_hash, u.failed_count, u.locked_until,
            (SELECT group_concat(role) FROM user_roles ur WHERE ur.username = u.username) AS roles
       FROM users u WHERE u.username = ?`,
  )
    .bind(username)
    .first<LoginRow>();

  if (u && u.locked_until && u.locked_until > nowIso()) {
    return c.json({ error: "Tài khoản tạm khóa do nhập sai nhiều lần, thử lại sau ít phút" }, 429);
  }

  // user không tồn tại: vẫn tính 1 lần PBKDF2 để thời gian phản hồi không lộ tên đăng nhập
  let ok = false;
  if (u && u.active === 1) ok = await checkPassword(c.env, password, u.pw_hash);
  else await dummyVerify(password);

  if (!u || !ok) {
    const stmts = [
      c.env.DB.prepare(
        `INSERT INTO login_throttle (ip, count, window_start) VALUES (?, 1, ?)
           ON CONFLICT(ip) DO UPDATE SET
             count = CASE WHEN ? - window_start >= ? THEN 1 ELSE count + 1 END,
             window_start = CASE WHEN ? - window_start >= ? THEN ? ELSE window_start END`,
      ).bind(ip, nowSec, nowSec, IP_WINDOW_SEC, nowSec, IP_WINDOW_SEC, nowSec),
    ];
    if (u && u.active === 1) {
      const fails = u.failed_count + 1;
      if (fails >= MAX_FAILS) {
        const until = new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString();
        stmts.push(c.env.DB.prepare("UPDATE users SET failed_count = 0, locked_until = ? WHERE username = ?").bind(until, u.username));
        stmts.push(auditStmt(c.env.DB, u.username, "login_locked", "user", u.username, { ip }));
      } else {
        stmts.push(c.env.DB.prepare("UPDATE users SET failed_count = ? WHERE username = ?").bind(fails, u.username));
      }
    }
    await c.env.DB.batch(stmts);
    return c.json({ error: "Sai tên đăng nhập hoặc mật khẩu" }, 401);
  }

  await c.env.DB.prepare("UPDATE users SET failed_count = 0, locked_until = '', last_login_at = ? WHERE username = ?")
    .bind(nowIso(), u.username)
    .run();
  if (u.pw_hash && needsRehash(u.pw_hash, c.env.PASSWORD_PEPPER)) {
    await c.env.DB.prepare("UPDATE users SET pw_hash = ? WHERE username = ? AND pw_hash = ?")
      .bind(await hashPassword(password, c.env.PASSWORD_PEPPER), u.username, u.pw_hash)
      .run();
  }
  await issueSession(c, c.env.SESSION_SECRET, u.username, u.session_ver);
  return c.json({ user: toSessionUser(c.env, u) });
});

auth.post("/logout", async (c) => {
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.json({ ok: true });
});

auth.get("/me", authRequired({ allowMustChange: true }), (c) => c.json({ user: c.get("user") }));

auth.post("/change-password", authRequired({ allowMustChange: true }), async (c) => {
  const me = c.get("user");
  const body = await c.req.json<{ current?: string; next?: string }>().catch(() => ({}) as { current?: string; next?: string });
  const current = String(body.current ?? "");
  const next = String(body.next ?? "");

  if (next.length < 8 || next.length > 200) return c.json({ error: "Mật khẩu mới tối thiểu 8 ký tự" }, 400);
  if (next === me.username) return c.json({ error: "Mật khẩu mới không được trùng tên đăng nhập" }, 400);
  if (next === current) return c.json({ error: "Mật khẩu mới phải khác mật khẩu hiện tại" }, 400);
  if (c.env.DEFAULT_PASSWORD && next === c.env.DEFAULT_PASSWORD) return c.json({ error: "Không dùng lại mật khẩu mặc định" }, 400);

  const row = await c.env.DB.prepare("SELECT pw_hash, session_ver FROM users WHERE username = ?")
    .bind(me.username)
    .first<{ pw_hash: string; session_ver: number }>();
  if (!row || !(await checkPassword(c.env, current, row.pw_hash))) return c.json({ error: "Mật khẩu hiện tại không đúng" }, 400);

  const hash = await hashPassword(next, c.env.PASSWORD_PEPPER);
  const ver = row.session_ver + 1;
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE users SET pw_hash = ?, must_change_pw = 0, session_ver = ? WHERE username = ?").bind(hash, ver, me.username),
    auditStmt(c.env.DB, me.username, "change_password", "user", me.username),
  ]);
  await issueSession(c, c.env.SESSION_SECRET, me.username, ver);
  return c.json({ ok: true });
});
