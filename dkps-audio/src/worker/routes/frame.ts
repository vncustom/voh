// Khung phát sóng tham khảo: lịch mẫu theo tuần của từng kênh, tuần nào cũng lặp lại.
// Ai đăng nhập cũng xem được; chỉ Ban Chương trình và admin được sửa.
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { auditStmt, authRequired, csrf } from "../middleware";
import { canEditFrame } from "../lib/org";

export const frame = new Hono<AppEnv>();
frame.use("*", csrf, authRequired());

interface SlotRow { id: number; channel_id: number; program_id: number; weekday: number; start_min: number; end_min: number; program_name: string }

const SELECT = "SELECT s.id, s.channel_id, s.program_id, s.weekday, s.start_min, s.end_min, p.name AS program_name FROM frame_slots s JOIN programs p ON p.id = s.program_id";
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const DAY = ["", "Thứ 2", "Thứ 3", "Thứ 4", "Thứ 5", "Thứ 6", "Thứ 7", "Chủ nhật"];

/** "HH:MM" -> phút; giờ kết thúc được phép là 24:00. */
function minutes(v: unknown, allowEnd: boolean): number | null {
  const m = /^([01]\d|2[0-4]):([0-5]\d)$/.exec(String(v ?? ""));
  if (!m) return null;
  const n = Number(m[1]) * 60 + Number(m[2]);
  return n < 1440 || (allowEnd && n === 1440) ? n : null;
}
const weekdaysOf = (v: unknown) => [...new Set((Array.isArray(v) ? v : []).map(Number))].filter((d) => Number.isInteger(d) && d >= 1 && d <= 7);
/** Cùng chương trình, cùng giờ (chỉ khác thứ). */
const sameAs = (a: SlotRow, b: SlotRow) => a.program_id === b.program_id && a.start_min === b.start_min && a.end_min === b.end_min;

const channelSlots = async (db: D1Database, channelId: number) =>
  (await db.prepare(`${SELECT} WHERE s.channel_id = ? ORDER BY s.weekday, s.start_min`).bind(channelId).all<SlotRow>()).results;

frame.get("/", async (c) => {
  const channelId = Number(c.req.query("channelId"));
  if (!Number.isInteger(channelId)) return c.json({ error: "Thiếu kênh sóng" }, 400);
  const rows = await channelSlots(c.env.DB, channelId);
  return c.json({
    slots: rows.map((r) => ({ id: r.id, weekday: r.weekday, start: hhmm(r.start_min), end: hhmm(r.end_min), programId: r.program_id, programName: r.program_name })),
    canEdit: canEditFrame(c.get("user")),
  });
});

// Thêm khung giờ, hoặc sửa một khung (replaceId) rồi áp dụng cho các thứ đã chọn.
frame.post("/slots", async (c) => {
  const me = c.get("user");
  if (!canEditFrame(me)) return c.json({ error: "Chỉ Ban Chương trình được sửa khung tham khảo" }, 403);
  const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const channelId = Number(b.channelId);
  const weekdays = weekdaysOf(b.weekdays);
  const start = minutes(b.start, false);
  const end = minutes(b.end, true);
  if (!(await c.env.DB.prepare("SELECT 1 FROM channels WHERE id = ?").bind(channelId).first())) return c.json({ error: "Kênh sóng không hợp lệ" }, 400);
  if (!weekdays.length) return c.json({ error: "Chọn ít nhất một thứ" }, 400);
  if (start === null || end === null || end <= start) return c.json({ error: "Giờ không hợp lệ (giờ kết thúc phải sau giờ bắt đầu)" }, 400);

  const rows = await channelSlots(c.env.DB, channelId);
  const old = b.replaceId ? rows.find((r) => r.id === Number(b.replaceId)) : undefined;
  if (b.replaceId && !old) return c.json({ error: "Khung giờ này đã bị sửa hoặc xóa, hãy tải lại" }, 404);
  const removed = old ? rows.filter((r) => r.id === old.id || (weekdays.includes(r.weekday) && sameAs(r, old))) : [];
  const gone = new Set(removed.map((r) => r.id));
  const overlap = rows.filter((r) => !gone.has(r.id) && weekdays.includes(r.weekday) && r.start_min < end && r.end_min > start);
  if (overlap.length) {
    const list = overlap.slice(0, 4).map((r) => `${DAY[r.weekday]} ${hhmm(r.start_min)}–${hhmm(r.end_min)} ${r.program_name}`).join("; ");
    return c.json({ error: `Trùng khung giờ: ${list}${overlap.length > 4 ? "…" : ""}` }, 409);
  }

  let program: { id: number; name: string } | null = null;
  if (b.programId) {
    program = await c.env.DB.prepare("SELECT id, name FROM programs WHERE id = ? AND active = 1").bind(Number(b.programId)).first();
  } else {
    const name = String(b.programName ?? "").replace(/\s+/g, " ").trim().slice(0, 120).normalize("NFC");
    if (name.length >= 2) {
      program =
        (await c.env.DB.prepare("SELECT id, name FROM programs WHERE name = ? COLLATE NOCASE").bind(name).first()) ??
        (await c.env.DB.prepare("INSERT INTO programs (name) VALUES (?) RETURNING id, name").bind(name).first());
    }
  }
  if (!program) return c.json({ error: "Chọn chương trình" }, 400);

  await c.env.DB.batch([
    ...removed.map((r) => c.env.DB.prepare("DELETE FROM frame_slots WHERE id = ?").bind(r.id)),
    ...weekdays.map((d) =>
      c.env.DB.prepare("INSERT INTO frame_slots (channel_id, program_id, weekday, start_min, end_min) VALUES (?,?,?,?,?)").bind(channelId, program.id, d, start, end),
    ),
    c.env.DB.prepare("INSERT OR IGNORE INTO program_channels (program_id, channel_id) VALUES (?,?)").bind(program.id, channelId),
    auditStmt(c.env.DB, me.username, "frame_save", "frame", String(channelId), {
      program: program.name, weekdays, start: hhmm(start), end: hhmm(end),
      before: old ? { program: old.program_name, weekday: old.weekday, start: hhmm(old.start_min), end: hhmm(old.end_min) } : undefined,
    }),
  ]);
  return c.json({ ok: true });
});

// Xóa một khung; ?days=2,3 xóa luôn khung giống hệt ở các thứ đó.
frame.delete("/slots/:id", async (c) => {
  const me = c.get("user");
  if (!canEditFrame(me)) return c.json({ error: "Chỉ Ban Chương trình được sửa khung tham khảo" }, 403);
  const old = await c.env.DB.prepare(`${SELECT} WHERE s.id = ?`).bind(Number(c.req.param("id"))).first<SlotRow>();
  if (!old) return c.json({ error: "Khung giờ này đã bị xóa, hãy tải lại" }, 404);
  const days = weekdaysOf((c.req.query("days") ?? "").split(","));
  const removed = (await channelSlots(c.env.DB, old.channel_id)).filter((r) => r.id === old.id || (days.includes(r.weekday) && sameAs(r, old)));
  await c.env.DB.batch([
    ...removed.map((r) => c.env.DB.prepare("DELETE FROM frame_slots WHERE id = ?").bind(r.id)),
    auditStmt(c.env.DB, me.username, "frame_delete", "frame", String(old.channel_id), {
      program: old.program_name, weekdays: removed.map((r) => r.weekday), start: hhmm(old.start_min), end: hhmm(old.end_min),
    }),
  ]);
  return c.json({ ok: true, removed: removed.length });
});
