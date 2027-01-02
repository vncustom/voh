// Đăng nhập HTV SSO (chỉ dùng trong LAN), cùng luồng với dangkyps/htv_sso_fastapi.py:
//   /login/sso --302--> {SSO}/login?next={app}/api/auth/sso --POST token--> /api/auth/sso --> cấp phiên như đăng nhập thường.
// Username trong token phải trùng username trong bảng users; quyền giữ nguyên như trên Cloudflare.
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { signSession, verifySession, type SessionPayload } from "../src/worker/lib/crypto";
import { SESSION_COOKIE, SESSION_TTL_SEC } from "../src/worker/middleware";

export interface SsoConfig {
  secret: string; // HTV_SSO_SECRET, giống hệt Dashboard; rỗng = từ chối mọi token
  servers: string[]; // URL Dashboard; URL đầu dùng để chuyển hướng, kiểm tra đăng xuất thử lần lượt
  appUrl: string; // URL người dùng mở app này; rỗng = lấy theo request
  verifySlo: boolean;
}

interface Deps {
  db: D1Database;
  sessionSecret: string;
  fetch: typeof fetch;
}

/** Phiên SSO = phiên thường của app, thêm sver của Dashboard để kiểm tra Single Log-Out. */
type SsoSession = SessionPayload & { sso?: string | number | null };

const LEEWAY_SEC = 300; // bù lệch đồng hồ giữa máy SSO và máy này
const SLO_INTERVAL_MS = 30_000;

type Verified = { payload: Record<string, unknown> } | { error: "invalid" | "expired" };

export async function verifyToken(secret: string, token: string, now = Date.now() / 1000): Promise<Verified> {
  const parts = token.split(".");
  if (parts.length !== 3) return { error: "invalid" };
  const decode = (s: string) => JSON.parse(Buffer.from(s, "base64url").toString("utf8")) as Record<string, unknown>;
  try {
    if (decode(parts[0]).alg !== "HS256") return { error: "invalid" };
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify("HMAC", key, Buffer.from(parts[2], "base64url"), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
    if (!ok) return { error: "invalid" };
    const payload = decode(parts[1]);
    if (payload.exp !== undefined) {
      if (typeof payload.exp !== "number") return { error: "invalid" };
      if (payload.exp <= now - LEEWAY_SEC) return { error: "expired" };
    }
    if (typeof payload.nbf === "number" && payload.nbf > now + LEEWAY_SEC) return { error: "invalid" };
    return { payload };
  } catch {
    return { error: "invalid" };
  }
}

/** Lấy username từ payload (chịu được vài kiểu đặt tên / lồng khác nhau của Dashboard). */
function extractUsername(payload: Record<string, unknown>): string {
  const sources = [payload];
  for (const key of ["user", "data", "userInfo", "user_info"]) {
    const v = payload[key];
    if (v && typeof v === "object") sources.push(v as Record<string, unknown>);
  }
  for (const src of sources) {
    for (const key of ["username", "sub", "user_name", "preferred_username"]) {
      const v = src[key];
      if (typeof v === "string" && v.trim()) return v.trim();
    }
  }
  return "";
}

async function findUser(db: D1Database, username: string) {
  // ưu tiên khớp chính xác, sau đó không phân biệt hoa thường (chỉ khi ra đúng một người)
  for (const where of ["username = ?", "username = ? COLLATE NOCASE"]) {
    const { results } = await db
      .prepare(`SELECT username, session_ver FROM users WHERE ${where} AND active = 1`)
      .bind(username)
      .all<{ username: string; session_ver: number }>();
    if (results.length === 1) return results[0];
  }
  return null;
}

export function ssoRoutes(cfg: SsoConfig, deps: Deps) {
  const app = new Hono();
  const fail = (c: Context, code: string) => c.redirect(`/?sso_error=${code}`, 303);

  app.get("/login/sso", (c) => {
    if (!cfg.servers.length || !cfg.secret) return fail(c, "not_configured");
    const base = cfg.appUrl || new URL(c.req.url).origin;
    return c.redirect(`${cfg.servers[0]}/login?next=${encodeURIComponent(`${base}/api/auth/sso`)}`, 303);
  });

  const callback = async (c: Context) => {
    const form = c.req.method === "POST" ? await c.req.parseBody().catch(() => ({}) as Record<string, unknown>) : {};
    const token = (typeof form.token === "string" && form.token) || c.req.query("token") || "";
    if (!token) return fail(c, "no_token");
    if (!cfg.secret) return fail(c, "not_configured");

    const v = await verifyToken(cfg.secret, token);
    if ("error" in v) {
      console.warn(`SSO: token ${v.error === "expired" ? "hết hạn" : "không hợp lệ"}`);
      return fail(c, v.error);
    }
    const name = extractUsername(v.payload);
    const user = name ? await findUser(deps.db, name) : null;
    if (!user) {
      console.warn(`SSO: user '${name}' không có trong hệ thống hoặc bị khóa`);
      return fail(c, "no_user");
    }

    const sver = v.payload.sver;
    const session: SsoSession = {
      u: user.username,
      v: user.session_ver,
      exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SEC,
      sso: typeof sver === "string" || typeof sver === "number" ? sver : null,
    };
    setCookie(c, SESSION_COOKIE, await signSession(deps.sessionSecret, session), {
      httpOnly: true,
      secure: new URL(c.req.url).protocol === "https:",
      sameSite: "Lax",
      path: "/",
      maxAge: SESSION_TTL_SEC,
    });
    console.log(`SSO: đăng nhập thành công user '${user.username}'`);
    return c.redirect("/", 303);
  };
  app.on(["GET", "POST"], ["/api/auth/sso", "/sso"], callback);
  return app;
}

/** Single Log-Out: đăng xuất ở Dashboard thì phiên ở đây cũng hết (hỏi lại tối đa mỗi 30 giây). */
export function sloGuard(cfg: SsoConfig, deps: Deps): MiddlewareHandler {
  const checked = new Map<string, number>(); // "username|sver" -> lần gần nhất Dashboard xác nhận còn hiệu lực

  async function stillValid(username: string, sver: string | number): Promise<boolean> {
    const query = new URLSearchParams({ username, sver: String(sver) });
    for (const server of cfg.servers) {
      try {
        const res = await deps.fetch(`${server}/sso/session?${query}`, { signal: AbortSignal.timeout(3000) });
        return res.ok && !!((await res.json()) as { valid?: unknown }).valid;
      } catch {
        // URL này không gọi được => thử URL tiếp theo
      }
    }
    return true; // không gọi được Dashboard nào => tạm tin phiên hiện tại
  }

  return async (c, next) => {
    const path = c.req.path;
    if (cfg.verifySlo && path !== "/api/auth/logout" && path !== "/api/auth/sso") {
      const token = getCookie(c, SESSION_COOKIE);
      const s = token ? ((await verifySession(deps.sessionSecret, token)) as SsoSession | null) : null;
      if (s && s.sso !== undefined && s.sso !== null) {
        const key = `${s.u}|${s.sso}`;
        if (Date.now() - (checked.get(key) ?? 0) > SLO_INTERVAL_MS) {
          if (await stillValid(s.u, s.sso)) {
            checked.set(key, Date.now());
          } else {
            checked.delete(key);
            deleteCookie(c, SESSION_COOKIE, { path: "/" });
            return c.json({ error: "unauthorized" }, 401);
          }
        }
      }
    }
    await next();
  };
}
