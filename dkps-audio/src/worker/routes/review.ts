import { Hono, type Context } from "hono";
import type { AppEnv, Role, SessionUser } from "../env";
import { auditStmt, authRequired, csrf, nowIso, requireRole } from "../middleware";
import { FORM_SELECT, formDto, parseFormId, type FormRow } from "../lib/forms";

export const SLOT_OF_ROLE: Partial<Record<Role, string>> = {
  bien_tap_kiem_duyet: "bt_kiem_duyet",
  kiem_duyet_noi_dung: "noi_dung",
  kiem_duyet_phat_song: "phat_song",
};
const ALL_SLOTS = ["bt_kiem_duyet", "noi_dung", "phat_song"];

export const review = new Hono<AppEnv>();
review.use("*", csrf, authRequired(), requireRole("bien_tap_kiem_duyet", "kiem_duyet_noi_dung", "kiem_duyet_phat_song"));

/** Các suất người này được duyệt (admin: cả 3). */
function mySlots(u: SessionUser): string[] {
  if (u.roles.includes("admin")) return ALL_SLOTS;
  return u.roles.map((r) => SLOT_OF_ROLE[r]).filter((s): s is string => !!s);
}

async function readJson(c: Context<AppEnv>): Promise<Record<string, unknown>> {
  try {
    const v = await c.req.json();
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

type QueueRow = FormRow & { slots: string | null };

const SLOTS_COL = `(SELECT group_concat(r.slot || ':' || r.result) FROM reviews r WHERE r.asset_seq = f.seq AND r.round = f.round) AS slots`;

function withSlots(rows: QueueRow[]) {
  return rows.map((r) => ({
    ...formDto(r),
    slots: Object.fromEntries((r.slots ?? "").split(",").filter(Boolean).map((x) => x.split(":") as [string, string])),
  }));
}

// Hàng chờ: phiếu đang cho_duyet mà suất của mình còn "chua"
review.get("/queue", async (c) => {
  const me = c.get("user");
  const slots = mySlots(me);
  const ph = slots.map(() => "?").join(",");
  const { results } = await c.env.DB.prepare(
    `SELECT f.seq, f.asset_form_id, f.channel_id, f.program_id, f.title, f.sapo, f.air_date, f.air_time, f.radio_no, f.duration_sec,
            f.air_start, f.air_end, f.status, f.round, f.created_by, f.created_at, f.updated_by, f.updated_at, f.submitted_at,
            c.name AS channel_name, c.code AS channel_code, p.name AS program_name, u.full_name AS creator_name, ${SLOTS_COL}
       FROM asset_forms f
       LEFT JOIN channels c ON c.id = f.channel_id LEFT JOIN programs p ON p.id = f.program_id LEFT JOIN users u ON u.username = f.created_by
      WHERE f.status = 'cho_duyet'
        AND EXISTS (SELECT 1 FROM reviews r WHERE r.asset_seq = f.seq AND r.round = f.round AND r.result = 'chua' AND r.slot IN (${ph}))
      ORDER BY f.air_start, f.seq LIMIT 200`,
  )
    .bind(...slots)
    .all<QueueRow>();
  return c.json({ forms: withSlots(results) });
});

// Đã xử lý: các phiếu mình từng duyệt
review.get("/done", async (c) => {
  const me = c.get("user");
  const { results } = await c.env.DB.prepare(
    `SELECT f.seq, f.asset_form_id, f.channel_id, f.program_id, f.title, f.sapo, f.air_date, f.air_time, f.radio_no, f.duration_sec,
            f.air_start, f.air_end, f.status, f.round, f.created_by, f.created_at, f.updated_by, f.updated_at, f.submitted_at,
            c.name AS channel_name, c.code AS channel_code, p.name AS program_name, u.full_name AS creator_name, ${SLOTS_COL}
       FROM asset_forms f
       LEFT JOIN channels c ON c.id = f.channel_id LEFT JOIN programs p ON p.id = f.program_id LEFT JOIN users u ON u.username = f.created_by
      WHERE EXISTS (SELECT 1 FROM reviews r WHERE r.asset_seq = f.seq AND r.reviewer = ?)
      ORDER BY f.updated_at DESC LIMIT 100`,
  )
    .bind(me.username)
    .all<QueueRow>();
  return c.json({ forms: withSlots(results) });
});

review.get("/count", async (c) => {
  const slots = mySlots(c.get("user"));
  const ph = slots.map(() => "?").join(",");
  const r = await c.env.DB.prepare(
    `SELECT COUNT(*) AS n FROM asset_forms f WHERE f.status = 'cho_duyet'
        AND EXISTS (SELECT 1 FROM reviews r WHERE r.asset_seq = f.seq AND r.round = f.round AND r.result = 'chua' AND r.slot IN (${ph}))`,
  )
    .bind(...slots)
    .first<{ n: number }>();
  return c.json({ count: r?.n ?? 0 });
});

// Duyệt một suất. Mỗi suất chỉ quyết định một lần; "Không đạt" trả phiếu về ngay.
review.post("/:id/decide", async (c) => {
  const me = c.get("user");
  const seq = parseFormId(c.req.param("id"));
  if (seq === null) return c.json({ error: "Mã phiếu không hợp lệ" }, 400);
  const b = await readJson(c);
  const result = b.result === "dat" || b.result === "khong_dat" ? b.result : null;
  const comment = String(b.comment ?? "").trim().slice(0, 1000);
  if (!result) return c.json({ error: "Chọn Đạt hoặc Không đạt" }, 400);
  if (result === "khong_dat" && comment.length < 3) return c.json({ error: "Không đạt thì bắt buộc nhập nhận xét" }, 400);

  const allowed = mySlots(me);
  let slot = typeof b.slot === "string" ? b.slot : "";
  if (!slot) {
    if (allowed.length !== 1) return c.json({ error: "Chọn suất duyệt" }, 400);
    slot = allowed[0];
  }
  if (!allowed.includes(slot)) return c.json({ error: "Bạn không có quyền duyệt suất này" }, 403);

  const now = nowIso();
  const db = c.env.DB;
  const stmts = [
    // 0: ghi kết quả — chỉ khi phiếu còn cho_duyet và suất của round hiện tại chưa ai duyệt
    db
      .prepare(
        `UPDATE reviews SET result = ?, reviewer = ?, comment = ?, reviewed_at = ?
          WHERE asset_seq = ? AND slot = ? AND result = 'chua'
            AND round = (SELECT round FROM asset_forms WHERE seq = ? AND status = 'cho_duyet')`,
      )
      .bind(result, me.username, comment, now, seq, slot, seq),
    // 1: chuyển trạng thái phiếu theo kết quả vừa ghi
    result === "khong_dat"
      ? db
          .prepare(
            `UPDATE asset_forms SET status = 'tra_lai', updated_by = ?, updated_at = ?
              WHERE seq = ? AND status = 'cho_duyet'
                AND EXISTS (SELECT 1 FROM reviews r WHERE r.asset_seq = asset_forms.seq AND r.round = asset_forms.round AND r.slot = ? AND r.reviewed_at = ? AND r.result = 'khong_dat')`,
          )
          .bind(me.username, now, seq, slot, now)
      : db
          .prepare(
            `UPDATE asset_forms SET status = 'da_duyet', updated_by = ?, updated_at = ?
              WHERE seq = ? AND status = 'cho_duyet'
                AND EXISTS (SELECT 1 FROM reviews r WHERE r.asset_seq = asset_forms.seq AND r.round = asset_forms.round AND r.slot = ? AND r.reviewed_at = ?)
                AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.asset_seq = asset_forms.seq AND r.round = asset_forms.round AND r.result <> 'dat')`,
          )
          .bind(me.username, now, seq, slot, now),
    // 2: audit (chỉ khi bước 0 thành công)
    db
      .prepare(
        `INSERT INTO audit_log (at, username, action, entity, entity_id, detail_json)
           SELECT ?, ?, 'review_decide', 'form', f.asset_form_id, json_object('slot', ?, 'result', ?, 'round', f.round)
             FROM asset_forms f WHERE f.seq = ? AND EXISTS (SELECT 1 FROM reviews r WHERE r.asset_seq = f.seq AND r.round = f.round AND r.slot = ? AND r.reviewed_at = ?)`,
      )
      .bind(now, me.username, slot, result, seq, slot, now),
  ];
  const res = await db.batch(stmts);
  if ((res[0].meta.changes ?? 0) === 0) {
    const f = await db.prepare("SELECT status FROM asset_forms WHERE seq = ?").bind(seq).first<{ status: string }>();
    if (!f) return c.json({ error: "Không tìm thấy phiếu" }, 404);
    return c.json({ error: f.status === "cho_duyet" ? "Suất này đã có người duyệt" : "Phiếu không còn ở trạng thái chờ duyệt (có thể đã bị trả lại)" }, 409);
  }
  const f = await db.prepare("SELECT status FROM asset_forms WHERE seq = ?").bind(seq).first<{ status: string }>();
  return c.json({ ok: true, status: f?.status });
});

// Admin mở lại phiếu đang chờ duyệt / đã duyệt: các kết quả duyệt cũ mất hiệu lực, biên tập sửa rồi gửi lại (round mới)
review.post("/:id/reopen", async (c) => {
  const me = c.get("user");
  if (!me.roles.includes("admin")) return c.json({ error: "forbidden" }, 403);
  const seq = parseFormId(c.req.param("id"));
  if (seq === null) return c.json({ error: "Mã phiếu không hợp lệ" }, 400);
  const reason = String((await readJson(c)).reason ?? "").trim().slice(0, 500);
  if (reason.length < 3) return c.json({ error: "Nhập lý do mở lại" }, 400);
  const f = await c.env.DB.prepare(`${FORM_SELECT} WHERE f.seq = ?`).bind(seq).first<FormRow>();
  if (!f) return c.json({ error: "Không tìm thấy phiếu" }, 404);
  const now = nowIso();
  const res = await c.env.DB.batch([
    c.env.DB.prepare("UPDATE asset_forms SET status = 'tra_lai', updated_by = ?, updated_at = ? WHERE seq = ? AND status IN ('cho_duyet','da_duyet')").bind(me.username, now, seq),
    auditStmt(c.env.DB, me.username, "form_reopen", "form", f.asset_form_id, { reason, from: f.status }),
  ]);
  if ((res[0].meta.changes ?? 0) === 0) return c.json({ error: "Chỉ mở lại được phiếu đang chờ duyệt hoặc đã duyệt" }, 409);
  return c.json({ ok: true });
});
