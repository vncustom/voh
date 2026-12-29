import { Hono, type Context } from "hono";
import type { AppEnv, SessionUser } from "../env";
import { auditStmt, authRequired, csrf, nowIso } from "../middleware";
import { ACTIVE_SLOT, FORM_COLS, FORM_FROM, FORM_SELECT, approvesAll, formDto, isReviewer, parseFormId, slotsFor, type FormRow } from "../lib/forms";
import { qcBlock } from "../lib/qc";

export const review = new Hono<AppEnv>();
review.use("*", csrf, authRequired(), async (c, next) => {
  if (!isReviewer(c.get("user"))) return c.json({ error: "forbidden" }, 403);
  await next();
});

/** Điều kiện SQL: phiếu f (người tạo u) đang đến lượt đúng người này. */
function pendingForMe(me: SessionUser): { sql: string; binds: (string | number)[] } {
  const binds: (string | number)[] = [me.username];
  const all = approvesAll(me);
  const parts = Object.entries(ACTIVE_SLOT)
    .filter(([, slot]) => me.reviewSlots.includes(slot!))
    .map(([status, slot]) => {
      if (all) return `f.status = '${status}'`;
      if (slot === "noi_dung") {
        binds.push(me.dsBan);
        return `(f.status = '${status}' AND u.ds_ban = ?)`;
      }
      const channels = slot === "kiem_tra_ps" ? me.checkChannels : me.approveChannels;
      binds.push(...channels);
      return `(f.status = '${status}' AND f.channel_id IN (${channels.map(() => "?").join(",")}))`;
    });
  return { sql: `f.created_by <> ? AND (${parts.join(" OR ") || "0"})`, binds };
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

review.get("/queue", async (c) => {
  const w = pendingForMe(c.get("user"));
  const { results } = await c.env.DB.prepare(`SELECT ${FORM_COLS}, ${SLOTS_COL} ${FORM_FROM} WHERE ${w.sql} ORDER BY f.air_start, f.seq LIMIT 200`)
    .bind(...w.binds)
    .all<QueueRow>();
  return c.json({ forms: withSlots(results) });
});

// Đã xử lý: các phiếu mình từng duyệt
review.get("/done", async (c) => {
  const me = c.get("user");
  const { results } = await c.env.DB.prepare(
    `SELECT ${FORM_COLS}, ${SLOTS_COL} ${FORM_FROM}
      WHERE EXISTS (SELECT 1 FROM reviews r WHERE r.asset_seq = f.seq AND r.reviewer = ?)
      ORDER BY f.updated_at DESC LIMIT 100`,
  )
    .bind(me.username)
    .all<QueueRow>();
  return c.json({ forms: withSlots(results) });
});

review.get("/count", async (c) => {
  const w = pendingForMe(c.get("user"));
  const r = await c.env.DB.prepare(`SELECT COUNT(*) AS n ${FORM_FROM} WHERE ${w.sql}`)
    .bind(...w.binds)
    .first<{ n: number }>();
  return c.json({ count: r?.n ?? 0 });
});

// Trạng thái kế tiếp khi bước đang đến lượt Đạt
const NEXT: Record<string, string> = { cho_duyet_nd: "da_duyet_nd", cho_duyet_ps: "dat_chuan", dat_chuan: "hoan_thanh" };

// Duyệt bước đang đến lượt. Mỗi bước chỉ quyết định một lần; "Không đạt" trả phiếu về ngay.
review.post("/:id/decide", async (c) => {
  const me = c.get("user");
  const seq = parseFormId(c.req.param("id"));
  if (seq === null) return c.json({ error: "Mã phiếu không hợp lệ" }, 400);
  const b = await readJson(c);
  const result = b.result === "dat" || b.result === "khong_dat" ? b.result : null;
  const comment = String(b.comment ?? "").trim().slice(0, 1000);
  if (!result) return c.json({ error: "Chọn Đạt hoặc Không đạt" }, 400);
  if (result === "khong_dat" && comment.length < 3) return c.json({ error: "Không đạt thì bắt buộc nhập nhận xét" }, 400);

  const form = await c.env.DB.prepare(`${FORM_SELECT} WHERE f.seq = ?`).bind(seq).first<FormRow>();
  if (!form) return c.json({ error: "Không tìm thấy phiếu" }, 404);
  if (form.created_by === me.username) return c.json({ error: "Không được duyệt phiếu do chính mình tạo" }, 403);
  const from = form.status;
  const slot = ACTIVE_SLOT[from];
  if (!slot) return c.json({ error: "Phiếu không ở trạng thái chờ duyệt" }, 409);
  // client gửi kèm bước đang xem: nếu phiếu đã sang bước khác thì không ghi nhầm
  if (typeof b.slot === "string" && b.slot && b.slot !== slot) return c.json({ error: "Phiếu đã chuyển sang bước khác, hãy tải lại trang" }, 409);
  if (!slotsFor(me, form).includes(slot)) return c.json({ error: "Bạn không có quyền duyệt bước này" }, 403);

  // hai bước phát sóng không được Đạt khi file mp3 chưa qua kiểm tra kỹ thuật
  if (result === "dat" && slot !== "noi_dung") {
    const bad = await qcBlock(c.env.DB, seq);
    if (bad) return c.json({ error: bad }, 409);
  }

  const now = nowIso();
  const db = c.env.DB;
  const status = result === "dat" ? NEXT[from] : "tra_lai";
  const res = await db.batch([
    // 0: ghi kết quả — chỉ khi phiếu vẫn ở đúng bước đó và chưa ai duyệt
    db
      .prepare(
        `UPDATE reviews SET result = ?, reviewer = ?, comment = ?, reviewed_at = ?
          WHERE asset_seq = ? AND slot = ? AND result = 'chua'
            AND round = (SELECT round FROM asset_forms WHERE seq = ? AND status = ?)`,
      )
      .bind(result, me.username, comment, now, seq, slot, seq, from),
    // 1: chuyển trạng thái phiếu theo kết quả vừa ghi
    db
      .prepare(
        `UPDATE asset_forms SET status = ?, content_approved = MAX(content_approved, ?), updated_by = ?, updated_at = ?
          WHERE seq = ? AND status = ?
            AND EXISTS (SELECT 1 FROM reviews r WHERE r.asset_seq = asset_forms.seq AND r.round = asset_forms.round AND r.slot = ? AND r.reviewed_at = ?)`,
      )
      .bind(status, status === "da_duyet_nd" ? 1 : 0, me.username, now, seq, from, slot, now),
    // 2: audit (chỉ khi bước 0 thành công)
    db
      .prepare(
        `INSERT INTO audit_log (at, username, action, entity, entity_id, detail_json)
           SELECT ?, ?, 'review_decide', 'form', f.asset_form_id, json_object('slot', ?, 'result', ?, 'round', f.round)
             FROM asset_forms f WHERE f.seq = ? AND EXISTS (SELECT 1 FROM reviews r WHERE r.asset_seq = f.seq AND r.round = f.round AND r.slot = ? AND r.reviewed_at = ?)`,
      )
      .bind(now, me.username, slot, result, seq, slot, now),
  ]);
  if ((res[0].meta.changes ?? 0) === 0) return c.json({ error: "Bước này đã có người duyệt hoặc phiếu đã chuyển trạng thái" }, 409);
  return c.json({ ok: true, status });
});

// Admin mở lại phiếu đã gửi: mọi kết quả duyệt mất hiệu lực, biên tập sửa rồi duyệt lại từ bước nội dung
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
    c.env.DB.prepare(
      `UPDATE asset_forms SET status = 'tra_lai', content_approved = 0, updated_by = ?, updated_at = ?
        WHERE seq = ? AND status IN ('cho_duyet_nd','da_duyet_nd','cho_duyet_ps','dat_chuan','hoan_thanh')`,
    ).bind(me.username, now, seq),
    auditStmt(c.env.DB, me.username, "form_reopen", "form", f.asset_form_id, { reason, from: f.status }),
  ]);
  if ((res[0].meta.changes ?? 0) === 0) return c.json({ error: "Chỉ mở lại được phiếu đã gửi duyệt" }, 409);
  return c.json({ ok: true });
});
