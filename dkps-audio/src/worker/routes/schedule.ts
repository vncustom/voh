import { Hono } from "hono";
import type { AppEnv } from "../env";
import { authRequired } from "../middleware";
import { FORM_COLS, FORM_FROM, FORM_SELECT, RERUN_END_SQL, addSeconds, approvesAll, canEdit, canView, formDto, isRelated, isValidDate, parseFormId, slotsFor, type FormRow } from "../lib/forms";

export const schedule = new Hono<AppEnv>();
schedule.use("*", authRequired());

const DEFAULT_MINUTES = 30; // phiếu chưa có mp3 (chưa biết thời lượng): hiển thị tạm 30 phút

// GET /api/schedule?channel=FM999|all&start=YYYY-MM-DD&end=YYYY-MM-DD  (end không bao gồm)
schedule.get("/", async (c) => {
  const me = c.get("user");
  const start = c.req.query("start") ?? "";
  const end = c.req.query("end") ?? "";
  const channel = c.req.query("channel") ?? "all";
  if (!isValidDate(start) || !isValidDate(end) || end <= start) return c.json({ error: "Khoảng ngày không hợp lệ" }, 400);
  if (Date.parse(end) - Date.parse(start) > 62 * 86400_000) return c.json({ error: "Khoảng ngày tối đa 62 ngày" }, 400);

  const where = [
    "f.air_start IS NOT NULL",
    "f.air_start < ?",
    `COALESCE(f.air_end, datetime(f.air_start, '+${DEFAULT_MINUTES} minutes')) > ?`,
    "(f.status NOT IN ('nhap','huy') OR (f.status = 'nhap' AND (f.created_by = ? OR ?)))",
  ];
  const binds: (string | number)[] = [`${end} 00:00:00`, `${start} 00:00:00`, me.username, me.roles.includes("admin") ? 1 : 0];
  if (channel !== "all") {
    where.push("c.code = ?");
    binds.push(channel);
  }
  const { results } = await c.env.DB.prepare(`${FORM_SELECT} WHERE ${where.join(" AND ")} ORDER BY f.air_start LIMIT 1000`)
    .bind(...binds)
    .all<FormRow>();

  // lượt phát lại cũng là chương trình thực tế chiếm giờ trên lịch
  const reruns = await c.env.DB.prepare(
    `SELECT ${FORM_COLS}, r.id AS rerun_id, r.air_start AS rerun_start, ${RERUN_END_SQL} AS rerun_end ${FORM_FROM} JOIN reruns r ON r.asset_seq = f.seq
      WHERE f.status NOT IN ('nhap','huy') AND r.air_start < ? AND ${RERUN_END_SQL} > ?${channel !== "all" ? " AND c.code = ?" : ""}
      ORDER BY r.air_start LIMIT 1000`,
  )
    .bind(`${end} 00:00:00`, `${start} 00:00:00`, ...(channel !== "all" ? [channel] : []))
    .all<FormRow & { rerun_id: number; rerun_start: string; rerun_end: string }>();
  const rows = [
    ...results,
    ...reruns.results.map((r) => ({ ...r, air_start: r.rerun_start, air_end: r.rerun_end })),
  ];

  return c.json({
    events: rows.map((r) => ({
      id: r.asset_form_id,
      rerunId: "rerun_id" in r ? r.rerun_id : undefined,
      title: r.title,
      programId: r.program_id,
      programName: r.program_name ?? "",
      channelCode: r.channel_code ?? "",
      channelName: r.channel_name ?? "",
      status: r.status,
      radioType: r.radio_type,
      etereAssetId: r.etere_asset_id,
      creatorName: r.creator_name || r.created_by,
      start: r.air_start!.replace(" ", "T"),
      end: (r.air_end ?? addSeconds(r.air_start!, DEFAULT_MINUTES * 60)).replace(" ", "T"),
      estimated: !r.air_end,
    })),
  });
});

// Chi tiết cho ngăn kéo. Thông tin phiếu ai đăng nhập cũng xem được; file chỉ khi canView.
schedule.get("/:id", async (c) => {
  const me = c.get("user");
  const seq = parseFormId(c.req.param("id"));
  if (seq === null) return c.json({ error: "Mã phiếu không hợp lệ" }, 400);
  const f = await c.env.DB.prepare(`${FORM_SELECT} WHERE f.seq = ?`).bind(seq).first<FormRow>();
  if (!f || (f.status === "huy") || (f.status === "nhap" && !canView(me, f))) return c.json({ error: "Không tìm thấy phiếu" }, 404);

  const files = canView(me, f)
    ? (
        await c.env.DB.prepare(
          "SELECT id, kind, COALESCE(NULLIF(file_name, ''), original_name) AS name, size_bytes, duration_sec FROM asset_files WHERE asset_seq = ? AND is_current = 1 AND status = 'ready'",
        )
          .bind(seq)
          .all<{ id: number; kind: string; name: string; size_bytes: number; duration_sec: number | null }>()
      ).results
    : [];
  const { results: reviews } = await c.env.DB.prepare(
    `SELECT r.slot, r.result, COALESCE(u.full_name, r.reviewer) AS reviewer_name, r.comment, r.reviewed_at
       FROM reviews r LEFT JOIN users u ON u.username = r.reviewer WHERE r.asset_seq = ? AND r.round = ?`,
  )
    .bind(seq, f.round)
    .all<{ slot: string; result: string; reviewer_name: string; comment: string; reviewed_at: string }>();

  const file = (kind: string) => {
    const x = files.find((r) => r.kind === kind);
    return x ? { id: x.id, name: x.name, size: x.size_bytes, durationSec: x.duration_sec } : null;
  };
  return c.json({
    form: {
      ...formDto(f),
      files: { script: file("script"), tape: file("tape") },
      reviews: reviews.map((r) => ({ slot: r.slot, result: r.result, reviewerName: r.reviewer_name, comment: r.comment, reviewedAt: r.reviewed_at })),
      canEdit: canEdit(me, f),
      canReview: slotsFor(me, f).length > 0,
      canOpenReview: f.status !== "nhap" && (approvesAll(me) || isRelated(me, f)),
      canViewFiles: canView(me, f),
    },
  });
});
