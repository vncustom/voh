import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { REVIEW_SLOTS, ROLES, type AppEnv, type Role, type SessionUser } from "./env";
import { verifySession } from "./lib/crypto";
import { reviewSlotsFor } from "./lib/org";

export const SESSION_COOKIE = "dkps_sid";
export const SESSION_TTL_SEC = 7 * 24 * 3600;
export const CSRF_HEADER = "X-Requested-With";
export const CSRF_VALUE = "dkps";

interface UserRow {
  username: string;
  full_name: string;
  active: number;
  must_change_pw: number;
  session_ver: number;
  ds_ban: string;
  ds_vai_tro: string;
  roles: string | null;
  channel_roles: string | null; // "kiem_tra_ps:1,duyet_ps:3"
}

/** Cột phụ cần có trong câu SELECT trước khi gọi toSessionUser (bảng users đặt tên u). */
export const ROLE_COLS = `(SELECT group_concat(role) FROM user_roles ur WHERE ur.username = u.username) AS roles,
            (SELECT group_concat(role || ':' || channel_id) FROM user_channel_roles cr WHERE cr.username = u.username) AS channel_roles`;

export function adminList(env: AppEnv["Bindings"]): string[] {
  return (env.ADMIN_USERS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function toSessionUser(env: AppEnv["Bindings"], r: UserRow): SessionUser {
  const roles = new Set<Role>((r.roles ?? "").split(",").filter((x): x is Role => (ROLES as readonly string[]).includes(x)));
  if (adminList(env).includes(r.username)) roles.add("admin");
  const channels = (slot: string) =>
    (r.channel_roles ?? "").split(",").filter((x) => x.startsWith(`${slot}:`)).map((x) => Number(x.slice(slot.length + 1)));
  const checkChannels = channels("kiem_tra_ps");
  const approveChannels = channels("duyet_ps");
  return {
    username: r.username,
    fullName: r.full_name,
    roles: [...roles],
    mustChangePw: !env.SSO_LOGIN && r.must_change_pw === 1,
    dsBan: r.ds_ban,
    reviewSlots:
      roles.has("admin") || roles.has("mod")
        ? [...REVIEW_SLOTS]
        : reviewSlotsFor(r.ds_ban, r.ds_vai_tro, roles.has("ban_phu_trach"), checkChannels.length, approveChannels.length),
    checkChannels,
    approveChannels,
  };
}

/** Đọc cookie phiên, đối chiếu DB (user còn hoạt động, session_ver khớp). */
export async function loadSessionUser(c: Context<AppEnv>): Promise<SessionUser | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const p = await verifySession(c.env.SESSION_SECRET, token);
  if (!p) return null;
  const r = await c.env.DB.prepare(
    `SELECT u.username, u.full_name, u.active, u.must_change_pw, u.session_ver, u.ds_ban, u.ds_vai_tro,
            ${ROLE_COLS}
       FROM users u WHERE u.username = ?`,
  )
    .bind(p.u)
    .first<UserRow>();
  if (!r || r.active !== 1 || r.session_ver !== p.v) return null;
  return toSessionUser(c.env, r);
}

/** Chặn CSRF: mọi request ghi phải mang header tùy biến (trình duyệt không tự gửi chéo site). */
export const csrf: MiddlewareHandler<AppEnv> = async (c, next) => {
  const m = c.req.method;
  if (m !== "GET" && m !== "HEAD" && m !== "OPTIONS" && c.req.header(CSRF_HEADER) !== CSRF_VALUE) {
    return c.json({ error: "csrf" }, 403);
  }
  await next();
};

export function authRequired(opts: { allowMustChange?: boolean } = {}): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const user = await loadSessionUser(c);
    if (!user) return c.json({ error: "unauthorized" }, 401);
    if (user.mustChangePw && !opts.allowMustChange) return c.json({ error: "must_change_pw" }, 403);
    c.set("user", user);
    await next();
  };
}

export function requireRole(...roles: Role[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const user = c.get("user");
    if (!user.roles.includes("admin") && !roles.some((r) => user.roles.includes(r))) {
      return c.json({ error: "forbidden" }, 403);
    }
    await next();
  };
}

export const nowIso = () => new Date().toISOString();

export function auditStmt(
  db: D1Database,
  actor: string,
  action: string,
  entity = "",
  entityId = "",
  detail: unknown = "",
): D1PreparedStatement {
  return db
    .prepare("INSERT INTO audit_log (at, username, action, entity, entity_id, detail_json) VALUES (?,?,?,?,?,?)")
    .bind(nowIso(), actor, action, entity, entityId, detail === "" ? "" : JSON.stringify(detail));
}
