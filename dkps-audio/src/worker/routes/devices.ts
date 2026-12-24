// Đăng ký / gỡ máy của đối tác (MOD và admin). API cho chính app đối tác nằm ở partner.ts.
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { auditStmt, authRequired, csrf, nowIso, requireRole } from "../middleware";
import { parseMachineCode } from "../lib/device";

export const MAX_DEVICES = 2;

export const devices = new Hono<AppEnv>();
devices.use("*", csrf, authRequired(), requireRole("mod"));

devices.get("/", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id, name, registered_by AS registeredBy, registered_at AS registeredAt, last_seen_at AS lastSeenAt, last_ip AS lastIp
       FROM partner_devices ORDER BY registered_at`,
  ).all();
  return c.json({ devices: results, max: MAX_DEVICES });
});

devices.post("/", async (c) => {
  const me = c.get("user");
  const body = (await c.req.json().catch(() => ({}))) as { name?: unknown; code?: unknown };
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 60) return c.json({ error: "Nhập tên máy (tối đa 60 ký tự)" }, 400);
  const key = typeof body.code === "string" ? await parseMachineCode(body.code) : null;
  if (!key) return c.json({ error: "Mã máy không đúng, hãy sao chép lại đầy đủ từ app đối tác" }, 400);

  const existing = await c.env.DB.prepare("SELECT name FROM partner_devices WHERE id = ?").bind(key.id).first<{ name: string }>();
  if (existing) return c.json({ error: `Máy này đã được đăng ký với tên "${existing.name}"` }, 409);

  // đếm và ghi trong cùng một câu lệnh để 2 người bấm cùng lúc cũng không vượt giới hạn
  const r = await c.env.DB.prepare(
    `INSERT INTO partner_devices (id, name, public_key, registered_by, registered_at)
     SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM partner_devices) < ?`,
  )
    .bind(key.id, name, key.publicKey, me.username, nowIso(), MAX_DEVICES)
    .run();
  if (!r.meta.changes) return c.json({ error: `Đã đủ ${MAX_DEVICES} máy, hãy gỡ một máy trước` }, 409);
  await auditStmt(c.env.DB, me.username, "device_register", "device", key.id, { name }).run();
  return c.json({ ok: true, id: key.id }, 201);
});

devices.delete("/:id", async (c) => {
  const me = c.get("user");
  const id = c.req.param("id");
  const old = await c.env.DB.prepare("DELETE FROM partner_devices WHERE id = ? RETURNING name").bind(id).first<{ name: string }>();
  if (!old) return c.json({ error: "Không tìm thấy máy" }, 404);
  await auditStmt(c.env.DB, me.username, "device_remove", "device", id, { name: old.name }).run();
  return c.json({ ok: true });
});
