import { Hono, type Context } from "hono";
import { ROLES, type AppEnv, type Role } from "../env";
import { hashPassword } from "../lib/crypto";
import { isLeaderTitle } from "../lib/org";
import { adminList, auditStmt, authRequired, csrf, nowIso, requireRole } from "../middleware";

export const users = new Hono<AppEnv>();
users.use("*", csrf, authRequired(), requireRole("admin"));

const USERNAME_RE = /^[a-z0-9._@-]{2,64}$/;
const MAX_BATCH = 80; // D1: tối đa 100 tham số bind mỗi câu lệnh

interface ListRow {
  username: string;
  full_name: string;
  ds_ban: string;
  ds_phong: string;
  ds_to: string;
  ds_vai_tro: string;
  job_title: string;
  email: string;
  phone: string;
  active: number;
  must_change_pw: number;
  has_pw: number;
  last_login_at: string;
  roles: string | null;
  check_channels: string | null;
  approve_channels: string | null;
}

async function readJson<T = Record<string, unknown>>(c: Context<AppEnv>): Promise<Partial<T>> {
  try {
    const v = await c.req.json();
    return v && typeof v === "object" ? (v as Partial<T>) : {};
  } catch {
    return {};
  }
}

const isRole = (r: unknown): r is Role => typeof r === "string" && (ROLES as readonly string[]).includes(r);
const str = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max);

function cleanRoles(v: unknown): Role[] | null {
  if (!Array.isArray(v)) return null;
  return [...new Set(v.filter(isRole))];
}
function cleanIds(v: unknown): number[] | null {
  if (!Array.isArray(v)) return null;
  return [...new Set(v.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 50);
}
const ids = (s: string | null) => (s ?? "").split(",").filter(Boolean).map(Number);

// Phân công theo kênh: khóa trong request -> vai trò trong CSDL
const CHANNEL_FIELDS = [["checkChannels", "kiem_tra_ps"], ["approveChannels", "duyet_ps"]] as const;
/** Thêm phân công; kênh không tồn tại thì bỏ qua. */
const addChannelStmt = (db: D1Database, username: string, role: string, channelId: number) =>
  db.prepare("INSERT OR IGNORE INTO user_channel_roles (username, role, channel_id) SELECT ?, ?, id FROM channels WHERE id = ?").bind(username, role, channelId);

users.get("/", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT u.username, u.full_name, u.ds_ban, u.ds_phong, u.ds_to, u.ds_vai_tro, u.job_title, u.email, u.phone,
            u.active, u.must_change_pw, (u.pw_hash <> '') AS has_pw, u.last_login_at,
            (SELECT group_concat(role) FROM user_roles ur WHERE ur.username = u.username) AS roles,
            (SELECT group_concat(channel_id) FROM user_channel_roles cr WHERE cr.username = u.username AND cr.role = 'kiem_tra_ps') AS check_channels,
            (SELECT group_concat(channel_id) FROM user_channel_roles cr WHERE cr.username = u.username AND cr.role = 'duyet_ps') AS approve_channels
       FROM users u ORDER BY u.username`,
  ).all<ListRow>();
  const admins = adminList(c.env);
  return c.json({
    users: results.map((r) => ({
      username: r.username,
      fullName: r.full_name,
      dsBan: r.ds_ban,
      dsPhong: r.ds_phong,
      dsTo: r.ds_to,
      dsVaiTro: r.ds_vai_tro,
      jobTitle: r.job_title,
      email: r.email,
      phone: r.phone,
      active: r.active === 1,
      mustChangePw: r.must_change_pw === 1,
      hasPassword: r.has_pw === 1,
      lastLoginAt: r.last_login_at,
      roles: (r.roles ?? "").split(",").filter(isRole),
      checkChannels: ids(r.check_channels),
      approveChannels: ids(r.approve_channels),
      isAppAdmin: admins.includes(r.username),
      autoLeader: isLeaderTitle(r.ds_vai_tro),
    })),
  });
});

users.post("/", async (c) => {
  const me = c.get("user");
  const b = await readJson(c);
  const username = str(b.username, 64).toLowerCase();
  if (!USERNAME_RE.test(username)) return c.json({ error: "Tên đăng nhập 2–64 ký tự: chữ thường, số, . _ @ -" }, 400);
  const roles = cleanRoles(b.roles) ?? [];
  const exists = await c.env.DB.prepare("SELECT 1 FROM users WHERE username = ?").bind(username).first();
  if (exists) return c.json({ error: "Tên đăng nhập đã tồn tại" }, 409);

  const stmts = [
    c.env.DB.prepare(
      `INSERT INTO users (username, full_name, ds_ban, ds_phong, ds_to, ds_vai_tro, job_title, email, phone, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ).bind(username, str(b.fullName), str(b.dsBan), str(b.dsPhong), str(b.dsTo), str(b.dsVaiTro, 500), str(b.jobTitle), str(b.email), str(b.phone, 40), nowIso()),
    ...roles.map((r) => c.env.DB.prepare("INSERT INTO user_roles (username, role) VALUES (?,?)").bind(username, r)),
    ...CHANNEL_FIELDS.flatMap(([key, role]) => (cleanIds(b[key]) ?? []).map((id) => addChannelStmt(c.env.DB, username, role, id))),
    auditStmt(c.env.DB, me.username, "user_create", "user", username, { roles, checkChannels: cleanIds(b.checkChannels) ?? [], approveChannels: cleanIds(b.approveChannels) ?? [] }),
  ];
  await c.env.DB.batch(stmts);
  return c.json({ ok: true }, 201);
});

users.patch("/:username", async (c) => {
  const me = c.get("user");
  const username = c.req.param("username").toLowerCase();
  const b = await readJson(c);
  const exists = await c.env.DB.prepare("SELECT active FROM users WHERE username = ?").bind(username).first<{ active: number }>();
  if (!exists) return c.json({ error: "Không tìm thấy user" }, 404);

  const isAppAdmin = adminList(c.env).includes(username);
  const sets: string[] = [];
  const vals: (string | number)[] = [];
  const text: [string, string, number][] = [
    ["fullName", "full_name", 200],
    ["dsBan", "ds_ban", 200],
    ["dsPhong", "ds_phong", 200],
    ["dsTo", "ds_to", 200],
    ["dsVaiTro", "ds_vai_tro", 500],
    ["jobTitle", "job_title", 200],
    ["email", "email", 200],
    ["phone", "phone", 40],
  ];
  for (const [key, col, max] of text) {
    if (b[key] !== undefined) {
      sets.push(`${col} = ?`);
      vals.push(str(b[key], max));
    }
  }
  let revoke = false;
  if (b.active !== undefined) {
    if (isAppAdmin && !b.active) return c.json({ error: "Không thể khóa admin của app" }, 400);
    sets.push("active = ?");
    vals.push(b.active ? 1 : 0);
    if (!b.active) revoke = true;
  }
  if (revoke) sets.push("session_ver = session_ver + 1");

  const stmts: D1PreparedStatement[] = [];
  if (sets.length) stmts.push(c.env.DB.prepare(`UPDATE users SET ${sets.join(", ")} WHERE username = ?`).bind(...vals, username));
  const roles = cleanRoles(b.roles);
  if (roles) {
    stmts.push(c.env.DB.prepare("DELETE FROM user_roles WHERE username = ?").bind(username));
    for (const r of roles) stmts.push(c.env.DB.prepare("INSERT INTO user_roles (username, role) VALUES (?,?)").bind(username, r));
  }
  for (const [key, role] of CHANNEL_FIELDS) {
    const list = cleanIds(b[key]);
    if (!list) continue;
    stmts.push(c.env.DB.prepare("DELETE FROM user_channel_roles WHERE username = ? AND role = ?").bind(username, role));
    for (const id of list) stmts.push(addChannelStmt(c.env.DB, username, role, id));
  }
  if (!stmts.length) return c.json({ error: "Không có gì để cập nhật" }, 400);
  stmts.push(auditStmt(c.env.DB, me.username, "user_update", "user", username, {
    fields: Object.keys(b), roles: roles ?? undefined, checkChannels: cleanIds(b.checkChannels) ?? undefined, approveChannels: cleanIds(b.approveChannels) ?? undefined,
  }));
  await c.env.DB.batch(stmts);
  return c.json({ ok: true });
});

// Đặt lại mật khẩu: có "password" => đặt giá trị đó; không có => quay về mật khẩu mặc định. Luôn bắt đổi ở lần đăng nhập kế.
users.post("/:username/reset-password", async (c) => {
  const me = c.get("user");
  const username = c.req.param("username").toLowerCase();
  const b = await readJson<{ password?: string }>(c);
  const exists = await c.env.DB.prepare("SELECT 1 FROM users WHERE username = ?").bind(username).first();
  if (!exists) return c.json({ error: "Không tìm thấy user" }, 404);

  let hash = "";
  if (b.password !== undefined && b.password !== "") {
    if (b.password.length < 8 || b.password.length > 200) return c.json({ error: "Mật khẩu tối thiểu 8 ký tự" }, 400);
    hash = await hashPassword(b.password, c.env.PASSWORD_PEPPER);
  } else if (!c.env.DEFAULT_PASSWORD) {
    return c.json({ error: "Chưa cấu hình mật khẩu mặc định; hãy nhập mật khẩu cụ thể" }, 400);
  }
  await c.env.DB.batch([
    c.env.DB.prepare(
      "UPDATE users SET pw_hash = ?, must_change_pw = 1, session_ver = session_ver + 1, failed_count = 0, locked_until = '' WHERE username = ?",
    ).bind(hash, username),
    auditStmt(c.env.DB, me.username, "user_reset_password", "user", username, { mode: hash ? "custom" : "default" }),
  ]);
  return c.json({ ok: true, mode: hash ? "custom" : "default" });
});

// Import hàng loạt (client cắt CSV thành các lô ≤ 80 dòng). Chỉ cập nhật thông tin hồ sơ; không đụng mật khẩu/vai trò/trạng thái.
users.post("/import", async (c) => {
  const me = c.get("user");
  const b = await readJson<{ rows?: Record<string, unknown>[] }>(c);
  const rows = Array.isArray(b.rows) ? b.rows : [];
  if (rows.length === 0 || rows.length > MAX_BATCH) return c.json({ error: `Mỗi lô 1–${MAX_BATCH} dòng` }, 400);

  const clean: Record<string, string>[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  const admins = adminList(c.env);
  for (const r of rows) {
    const username = str(r.username, 64).toLowerCase();
    if (!USERNAME_RE.test(username)) {
      skipped.push(username || "(trống)");
      continue;
    }
    if (seen.has(username)) continue;
    seen.add(username);
    const noUnit = admins.includes(username); // admin của app không thuộc đơn vị nào
    clean.push({
      username,
      full_name: str(r.fullName),
      ds_ban: noUnit ? "" : str(r.dsBan),
      ds_phong: noUnit ? "" : str(r.dsPhong),
      ds_to: noUnit ? "" : str(r.dsTo),
      ds_vai_tro: noUnit ? "" : str(r.dsVaiTro, 500),
      job_title: str(r.jobTitle),
      email: str(r.email),
      phone: str(r.phone, 40),
    });
  }
  if (clean.length === 0) return c.json({ created: 0, updated: 0, skipped });

  const ph = clean.map(() => "?").join(",");
  const { results: ex } = await c.env.DB.prepare(`SELECT username FROM users WHERE username IN (${ph})`)
    .bind(...clean.map((r) => r.username))
    .all<{ username: string }>();
  const existing = new Set(ex.map((e) => e.username));

  const now = nowIso();
  const stmts = clean.map((r) =>
    c.env.DB.prepare(
      `INSERT INTO users (username, full_name, ds_ban, ds_phong, ds_to, ds_vai_tro, job_title, email, phone, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(username) DO UPDATE SET
         full_name = excluded.full_name, ds_ban = excluded.ds_ban, ds_phong = excluded.ds_phong, ds_to = excluded.ds_to,
         ds_vai_tro = excluded.ds_vai_tro, job_title = excluded.job_title, email = excluded.email, phone = excluded.phone`,
    ).bind(r.username, r.full_name, r.ds_ban, r.ds_phong, r.ds_to, r.ds_vai_tro, r.job_title, r.email, r.phone, now),
  );
  const created = clean.filter((r) => !existing.has(r.username)).length;
  stmts.push(auditStmt(c.env.DB, me.username, "user_import", "user", "", { created, updated: clean.length - created }));
  await c.env.DB.batch(stmts);
  return c.json({ created, updated: clean.length - created, skipped });
});

// Thêm/bớt vai trò cho nhiều user cùng lúc
users.post("/bulk-roles", async (c) => {
  const me = c.get("user");
  const b = await readJson<{ usernames?: unknown; add?: unknown; remove?: unknown; addCheck?: unknown; removeCheck?: unknown; addApprove?: unknown; removeApprove?: unknown }>(c);
  const names = Array.isArray(b.usernames) ? [...new Set(b.usernames.map((x) => str(x, 64).toLowerCase()).filter(Boolean))] : [];
  const add = cleanRoles(b.add) ?? [];
  const remove = cleanRoles(b.remove) ?? [];
  if (names.length === 0 || names.length > MAX_BATCH) return c.json({ error: `Chọn 1–${MAX_BATCH} user mỗi lần` }, 400);
  const channelOps = [
    { role: "kiem_tra_ps", add: cleanIds(b.addCheck) ?? [], remove: cleanIds(b.removeCheck) ?? [] },
    { role: "duyet_ps", add: cleanIds(b.addApprove) ?? [], remove: cleanIds(b.removeApprove) ?? [] },
  ];
  if (add.length === 0 && remove.length === 0 && channelOps.every((o) => !o.add.length && !o.remove.length)) {
    return c.json({ error: "Chưa chọn vai trò" }, 400);
  }

  const stmts: D1PreparedStatement[] = [];
  for (const u of names) {
    for (const r of add) {
      stmts.push(c.env.DB.prepare("INSERT OR IGNORE INTO user_roles (username, role) SELECT username, ? FROM users WHERE username = ?").bind(r, u));
    }
    for (const r of remove) stmts.push(c.env.DB.prepare("DELETE FROM user_roles WHERE username = ? AND role = ?").bind(u, r));
  }
  // một câu cho mỗi (bước, kênh) để không vượt giới hạn số câu lệnh của D1
  const ph = names.map(() => "?").join(",");
  for (const o of channelOps) {
    for (const id of o.add) {
      stmts.push(
        c.env.DB.prepare(
          `INSERT OR IGNORE INTO user_channel_roles (username, role, channel_id)
             SELECT u.username, ?, ch.id FROM users u, channels ch WHERE ch.id = ? AND u.username IN (${ph})`,
        ).bind(o.role, id, ...names),
      );
    }
    for (const id of o.remove) {
      stmts.push(c.env.DB.prepare(`DELETE FROM user_channel_roles WHERE role = ? AND channel_id = ? AND username IN (${ph})`).bind(o.role, id, ...names));
    }
  }
  stmts.push(auditStmt(c.env.DB, me.username, "user_bulk_roles", "user", "", { count: names.length, add, remove, channels: channelOps }));
  await c.env.DB.batch(stmts);
  return c.json({ ok: true, count: names.length });
});

