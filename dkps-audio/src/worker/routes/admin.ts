import { Hono, type Context } from "hono";
import type { AppEnv } from "../env";
import { dropbox } from "../storage/dropbox";
import { backupToDropbox, lastBackup } from "../backup";
import { auditStmt, authRequired, csrf, requireRole } from "../middleware";

export const admin = new Hono<AppEnv>();
admin.use("*", csrf, authRequired(), requireRole("admin"));

async function readJson(c: Context<AppEnv>): Promise<Record<string, unknown>> {
  try {
    const v = await c.req.json();
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
const str = (v: unknown, max: number) => String(v ?? "").trim().replace(/\s+/g, " ").slice(0, max);

// ---- Storage ----------------------------------------------------------------------------------
admin.get("/storage", async (c) => {
  const [byStatus, files] = await c.env.DB.batch([
    c.env.DB.prepare("SELECT status, COUNT(*) AS n FROM asset_forms GROUP BY status"),
    c.env.DB.prepare(
      `SELECT kind, COUNT(*) AS n, COALESCE(SUM(size_bytes), 0) AS bytes,
              COALESCE(SUM(CASE WHEN is_current = 1 THEN size_bytes ELSE 0 END), 0) AS current_bytes
         FROM asset_files WHERE status = 'ready' GROUP BY kind`,
    ),
  ]);
  let dbx: Record<string, unknown>;
  try {
    const [acc, usage] = await Promise.all([dropbox.account(c.env), dropbox.spaceUsage(c.env)]);
    const allocated = usage.allocation.allocated ?? null;
    dbx = {
      connected: true,
      account: acc.name.display_name,
      usedBytes: usage.used,
      allocatedBytes: allocated,
      freeBytes: allocated === null ? null : Math.max(allocated - usage.used, 0),
    };
  } catch (e) {
    dbx = { connected: false, error: String((e as Error).message ?? e).slice(0, 400) };
  }
  return c.json({ dropbox: dbx, forms: byStatus.results, files: files.results, backup: await lastBackup(c.env) });
});

admin.post("/backup", async (c) => {
  const me = c.get("user");
  const r = await backupToDropbox(c.env);
  await auditStmt(c.env.DB, me.username, "backup_run", "storage", "", { ok: r.ok, path: r.path }).run();
  return c.json(r, r.ok ? 200 : 502);
});

// Thử ghi → tạo link đọc → đọc lại → xóa một file nhỏ
admin.post("/storage/test", async (c) => {
  const me = c.get("user");
  const path = `/_healthcheck/${Date.now()}.txt`;
  const text = `dkps-audio healthcheck ${new Date().toISOString()}`;
  const steps: { step: string; ok: boolean; ms: number; error?: string }[] = [];
  let ok = true;
  const run = async (step: string, fn: () => Promise<void>) => {
    if (!ok) return;
    const t0 = Date.now();
    try {
      await fn();
      steps.push({ step, ok: true, ms: Date.now() - t0 });
    } catch (e) {
      ok = false;
      steps.push({ step, ok: false, ms: Date.now() - t0, error: String((e as Error).message ?? e).slice(0, 300) });
    }
  };
  let link = "";
  await run("Ghi file thử", async () => void (await dropbox.upload(c.env, path, new TextEncoder().encode(text).buffer as ArrayBuffer)));
  await run("Tạo link đọc", async () => void (link = (await dropbox.temporaryLink(c.env, path)).link));
  await run("Đọc lại và đối chiếu", async () => {
    const r = await fetch(link);
    if ((await r.text()) !== text) throw new Error("Nội dung đọc lại không khớp");
  });
  await run("Xóa file thử", async () => void (await dropbox.delete(c.env, path)));
  await auditStmt(c.env.DB, me.username, "storage_test", "storage", "", { ok }).run();
  return c.json({ ok, steps });
});

// ---- Nhật ký --------------------------------------------------------------------------------------
admin.get("/audit", async (c) => {
  const pageSize = Math.min(Math.max(Number(c.req.query("pageSize")) || 50, 1), 200);
  const page = Math.max(Number(c.req.query("page")) || 1, 1);
  const where: string[] = [];
  const binds: (string | number)[] = [];
  const user = (c.req.query("user") ?? "").trim().toLowerCase();
  const action = (c.req.query("action") ?? "").trim();
  const entity = (c.req.query("entityId") ?? "").trim();
  if (user) { where.push("username = ?"); binds.push(user); }
  if (action) { where.push("action = ?"); binds.push(action); }
  if (entity) { where.push("entity_id = ?"); binds.push(entity.toUpperCase() === entity ? entity : entity.toUpperCase()); }
  const w = where.length ? ` WHERE ${where.join(" AND ")}` : "";
  const [rows, total, actions] = await c.env.DB.batch([
    c.env.DB.prepare(`SELECT id, at, username, action, entity, entity_id, detail_json FROM audit_log${w} ORDER BY id DESC LIMIT ? OFFSET ?`).bind(...binds, pageSize, (page - 1) * pageSize),
    c.env.DB.prepare(`SELECT COUNT(*) AS n FROM audit_log${w}`).bind(...binds),
    c.env.DB.prepare("SELECT DISTINCT action FROM audit_log ORDER BY action"),
  ]);
  return c.json({
    rows: (rows.results as Record<string, unknown>[]).map((r) => ({
      id: r.id, at: r.at, username: r.username, action: r.action, entity: r.entity, entityId: r.entity_id, detail: r.detail_json,
    })),
    total: (total.results[0] as { n: number }).n,
    actions: (actions.results as { action: string }[]).map((a) => a.action),
  });
});

// ---- Danh mục kênh sóng & chương trình ---------------------------------------------------------------
admin.get("/catalog", async (c) => {
  const [ch, pr] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT c.id, c.code, c.name, c.sort_order, c.active, (SELECT COUNT(*) FROM asset_forms f WHERE f.channel_id = c.id) AS used FROM channels c ORDER BY c.sort_order, c.id`,
    ),
    c.env.DB.prepare(
      `SELECT p.id, p.name, p.group_name, p.active, (SELECT COUNT(*) FROM asset_forms f WHERE f.program_id = p.id) AS used,
              (SELECT group_concat(channel_id) FROM program_channels pc WHERE pc.program_id = p.id) AS channel_ids
         FROM programs p ORDER BY p.name`,
    ),
  ]);
  return c.json({
    channels: (ch.results as Record<string, unknown>[]).map((r) => ({ id: r.id, code: r.code, name: r.name, sortOrder: r.sort_order, active: r.active === 1, used: r.used })),
    programs: (pr.results as Record<string, unknown>[]).map((r) => ({
      id: r.id, name: r.name, groupName: r.group_name, active: r.active === 1, used: r.used,
      channelIds: r.channel_ids ? String(r.channel_ids).split(",").map(Number) : [],
    })),
  });
});

const idList = (v: unknown) => [...new Set((Array.isArray(v) ? v : []).map(Number))].filter((n) => Number.isInteger(n) && n > 0).slice(0, 50);
const linkStmt = (db: D1Database, programId: number, channelId: number) =>
  db.prepare("INSERT OR IGNORE INTO program_channels (program_id, channel_id) SELECT ?, id FROM channels WHERE id = ?").bind(programId, channelId);

admin.post("/channels", async (c) => {
  const me = c.get("user");
  const b = await readJson(c);
  const code = str(b.code, 12).toUpperCase();
  const name = str(b.name, 60);
  if (!/^[A-Z0-9_]{2,12}$/.test(code) || name.length < 2) return c.json({ error: "Mã kênh 2–12 ký tự chữ/số, và cần nhập tên" }, 400);
  const dup = await c.env.DB.prepare("SELECT 1 FROM channels WHERE code = ?").bind(code).first();
  if (dup) return c.json({ error: "Mã kênh đã tồn tại" }, 409);
  const sort = Number.isFinite(Number(b.sortOrder)) ? Number(b.sortOrder) : 99;
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO channels (code, name, sort_order) VALUES (?,?,?)").bind(code, name, sort),
    auditStmt(c.env.DB, me.username, "channel_create", "channel", code, { name }),
  ]);
  return c.json({ ok: true }, 201);
});

admin.patch("/channels/:id", async (c) => {
  const me = c.get("user");
  const id = Number(c.req.param("id"));
  const b = await readJson(c);
  const sets: string[] = [];
  const vals: (string | number)[] = [];
  if (b.name !== undefined) {
    const n = str(b.name, 60);
    if (n.length < 2) return c.json({ error: "Tên kênh tối thiểu 2 ký tự" }, 400);
    sets.push("name = ?"); vals.push(n);
  }
  if (b.sortOrder !== undefined && Number.isFinite(Number(b.sortOrder))) { sets.push("sort_order = ?"); vals.push(Number(b.sortOrder)); }
  if (b.active !== undefined) { sets.push("active = ?"); vals.push(b.active ? 1 : 0); }
  if (!sets.length) return c.json({ error: "Không có gì để cập nhật" }, 400);
  const res = await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE channels SET ${sets.join(", ")} WHERE id = ?`).bind(...vals, id),
    auditStmt(c.env.DB, me.username, "channel_update", "channel", String(id), b),
  ]);
  return (res[0].meta.changes ?? 0) ? c.json({ ok: true }) : c.json({ error: "Không tìm thấy kênh" }, 404);
});

admin.post("/programs", async (c) => {
  const me = c.get("user");
  const b = await readJson(c);
  const name = str(b.name, 120);
  if (name.length < 2) return c.json({ error: "Tên chương trình tối thiểu 2 ký tự" }, 400);
  const dup = await c.env.DB.prepare("SELECT 1 FROM programs WHERE name = ? COLLATE NOCASE").bind(name).first();
  if (dup) return c.json({ error: "Chương trình đã tồn tại" }, 409);
  const created = await c.env.DB.prepare("INSERT INTO programs (name, group_name) VALUES (?,?) RETURNING id").bind(name, str(b.groupName, 80)).first<{ id: number }>();
  await c.env.DB.batch([
    ...idList(b.channelIds).map((ch) => linkStmt(c.env.DB, created!.id, ch)),
    auditStmt(c.env.DB, me.username, "program_create", "program", name),
  ]);
  return c.json({ ok: true }, 201);
});

admin.patch("/programs/:id", async (c) => {
  const me = c.get("user");
  const id = Number(c.req.param("id"));
  const b = await readJson(c);
  const sets: string[] = [];
  const vals: (string | number)[] = [];
  if (b.name !== undefined) {
    const n = str(b.name, 120);
    if (n.length < 2) return c.json({ error: "Tên chương trình tối thiểu 2 ký tự" }, 400);
    const dup = await c.env.DB.prepare("SELECT 1 FROM programs WHERE name = ? COLLATE NOCASE AND id <> ?").bind(n, id).first();
    if (dup) return c.json({ error: "Tên chương trình đã tồn tại" }, 409);
    sets.push("name = ?"); vals.push(n);
  }
  if (b.groupName !== undefined) { sets.push("group_name = ?"); vals.push(str(b.groupName, 80)); }
  if (b.active !== undefined) { sets.push("active = ?"); vals.push(b.active ? 1 : 0); }
  const channelIds = b.channelIds === undefined ? null : idList(b.channelIds);
  if (!sets.length && !channelIds) return c.json({ error: "Không có gì để cập nhật" }, 400);
  if (!(await c.env.DB.prepare("SELECT 1 FROM programs WHERE id = ?").bind(id).first())) return c.json({ error: "Không tìm thấy chương trình" }, 404);
  if (channelIds) {
    // kênh còn khung giờ tham khảo của chương trình thì không được bỏ
    const { results } = await c.env.DB.prepare(
      "SELECT s.channel_id, c.name, COUNT(*) AS n FROM frame_slots s JOIN channels c ON c.id = s.channel_id WHERE s.program_id = ? GROUP BY s.channel_id",
    )
      .bind(id)
      .all<{ channel_id: number; name: string; n: number }>();
    const used = results.filter((r) => !channelIds.includes(r.channel_id));
    if (used.length) {
      return c.json({ error: `Chương trình còn trong khung tham khảo: ${used.map((r) => `${r.name} (${r.n} khung giờ)`).join(", ")}. Sửa khung trước.` }, 409);
    }
  }
  await c.env.DB.batch([
    ...(sets.length ? [c.env.DB.prepare(`UPDATE programs SET ${sets.join(", ")} WHERE id = ?`).bind(...vals, id)] : []),
    ...(channelIds
      ? [c.env.DB.prepare("DELETE FROM program_channels WHERE program_id = ?").bind(id), ...channelIds.map((ch) => linkStmt(c.env.DB, id, ch))]
      : []),
    auditStmt(c.env.DB, me.username, "program_update", "program", String(id), b),
  ]);
  return c.json({ ok: true });
});
