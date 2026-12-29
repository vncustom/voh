// API cho app bên ngoài (đối tác): đọc thông tin phiếu, ghi AssetForm ID / Title Etere.
// Xác thực: chữ ký của máy đã đăng ký trên web (lib/device.ts, routes/devices.ts). Không dùng cookie nên không cần chống CSRF.
// Tài liệu cho đối tác: docs/doi-tac-api.md. Đổi cấu trúc trả về = phá app của đối tác, chỉ thêm trường.
import { Hono, type Context } from "hono";
import type { AppEnv } from "../env";
import { auditStmt, nowIso } from "../middleware";
import { verifyRequest } from "../lib/device";
import { FORM_FROM, FORM_SELECT, RADIO_TYPE_LABEL, RERUN_END_SQL, SET_ETERE_SQL, STATUS_LABEL, isValidDate, parseFormId, type FormRow } from "../lib/forms";

export const partner = new Hono<AppEnv>();
const ACTOR = "partner";
const STATUSES = ["cho_duyet_nd", "da_duyet_nd", "cho_duyet_ps", "dat_chuan", "hoan_thanh", "tra_lai"]; // các phiếu đã gửi duyệt; phiếu đã hủy không lộ ra ngoài
// phiếu nháp chỉ lộ ra khi biên tập đã bấm "Cấp ID Etere" (đang chờ cấp, hoặc đã cấp xong để gọi lại vẫn thấy)
const ASKED_DRAFT_SQL = "(f.status = 'nhap' AND (f.asset_form_status = 1 OR f.etere_asset_id <> ''))";
const VISIBLE_SQL = `(f.status IN ('${STATUSES.join("','")}') OR ${ASKED_DRAFT_SQL})`;
const ALIASES: Record<string, string> = { da_duyet: "hoan_thanh" }; // tên cũ, app đối tác bản trước còn dùng

const MAX_SKEW_SEC = 300;

partner.use("*", async (c, next) => {
  const id = c.req.header("X-Device-Id") ?? "";
  const timestamp = c.req.header("X-Timestamp") ?? "";
  const signature = c.req.header("X-Signature") ?? "";
  if (!id || !timestamp || !signature) return c.json({ error: "Thiếu chữ ký của máy" }, 401);
  const dev = await c.env.DB.prepare("SELECT name, public_key, last_seen_at, last_ip FROM partner_devices WHERE id = ?")
    .bind(id)
    .first<{ name: string; public_key: string; last_seen_at: string; last_ip: string }>();
  if (!dev) return c.json({ error: "Máy này chưa được đăng ký hoặc đã bị gỡ" }, 401);
  if (!/^\d{1,12}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > MAX_SKEW_SEC) {
    return c.json({ error: "Giờ trên máy lệch quá 5 phút, hãy chỉnh lại đồng hồ Windows" }, 401);
  }
  if (Number(c.req.header("content-length") ?? 0) > 10_000) return c.json({ error: "Dữ liệu gửi lên quá lớn" }, 413);
  const url = new URL(c.req.url);
  const req = { method: c.req.method, target: url.pathname + url.search, timestamp, body: await c.req.arrayBuffer() };
  if (!(await verifyRequest(dev.public_key, req, signature))) return c.json({ error: "Chữ ký không hợp lệ" }, 401);

  const ip = c.req.header("CF-Connecting-IP") ?? "";
  if (ip !== dev.last_ip || Date.now() - Date.parse(dev.last_seen_at || "1970-01-01") > 600_000) {
    await c.env.DB.prepare("UPDATE partner_devices SET last_seen_at = ?, last_ip = ? WHERE id = ?").bind(nowIso(), ip, id).run();
  }
  c.set("device", dev.name);
  await next();
});

interface FileRow {
  asset_seq: number; id: number; kind: "script" | "tape"; version: number; original_name: string; file_name: string;
  size_bytes: number; dropbox_content_hash: string; duration_sec: number | null; md5: string; uploaded_by: string; uploaded_at: string; qc_status: string;
}
interface ReviewRow { asset_seq: number; round: number; slot: string; result: string; reviewer: string; reviewer_name: string; comment: string; reviewed_at: string }

interface RerunRow { asset_seq: number; id: number; air_date: string; air_time: string; air_start: string; air_end: string | null }

// Đối tác đọc được mọi cột của phiếu (docs/doi-tac-du-lieu.md: thêm trường ở đây thì ghi vào đó).
const dto = (r: FormRow, files: FileRow[], reviews: ReviewRow[], reruns: RerunRow[]) => {
  const list = files.map((x) => ({
    id: x.id, kind: x.kind, version: x.version, fileName: x.file_name || x.original_name, originalName: x.original_name, sizeBytes: x.size_bytes,
    durationSec: x.duration_sec, md5: x.md5, contentHash: x.dropbox_content_hash, uploadedBy: x.uploaded_by, uploadedAt: x.uploaded_at, qcStatus: x.qc_status,
  }));
  return {
    id: r.asset_form_id,
    seq: r.seq,
    status: r.status,
    statusLabel: STATUS_LABEL[r.status] ?? r.status,
    contentApproved: !!r.content_approved,
    round: r.round,
    channelId: r.channel_id,
    channelCode: r.channel_code ?? "",
    channelName: r.channel_name ?? "",
    programId: r.program_id,
    programName: r.program_name ?? "",
    title: r.title,
    sapo: r.sapo,
    radioNo: r.radio_no,
    radioType: r.radio_type,
    radioTypeLabel: RADIO_TYPE_LABEL[r.radio_type] ?? r.radio_type,
    airDate: r.air_date,
    airTime: r.air_time,
    airStart: r.air_start,
    airEnd: r.air_end,
    durationSec: r.duration_sec,
    tapeMd5: r.tape_md5 ?? "",
    createdBy: r.created_by,
    creatorName: r.creator_name || r.created_by,
    creatorUnit: r.creator_ban ?? "",
    createdAt: r.created_at,
    submittedAt: r.submitted_at,
    updatedBy: r.updated_by,
    updatedAt: r.updated_at,
    tapeFileName: list.find((x) => x.kind === "tape")?.fileName ?? "",
    scriptFileName: list.find((x) => x.kind === "script")?.fileName ?? "",
    etereAssetId: r.etere_asset_id,
    etereTitle: r.etere_title,
    assetFormStatus: !!r.asset_form_status,
    files: list,
    reruns: reruns.map((x) => ({ id: x.id, airDate: x.air_date, airTime: x.air_time, airStart: x.air_start, airEnd: x.air_end })),
    reviews: reviews.map((x) => ({
      round: x.round, slot: x.slot, result: x.result, reviewer: x.reviewer, reviewerName: x.reviewer_name, comment: x.comment, reviewedAt: x.reviewed_at,
    })),
  };
};

/** Ghép file, lịch sử duyệt và lịch phát lại vào các phiếu (3 câu truy vấn cho cả trang). */
async function withDetails(db: D1Database, rows: FormRow[]) {
  const ids = JSON.stringify(rows.map((r) => r.seq));
  const [files, reviews, reruns] = await db.batch([
    db.prepare(
      `SELECT asset_seq, id, kind, version, original_name, file_name, size_bytes, dropbox_content_hash, duration_sec, md5, uploaded_by, uploaded_at, qc_status
         FROM asset_files WHERE asset_seq IN (SELECT value FROM json_each(?)) AND is_current = 1 AND status = 'ready' ORDER BY asset_seq, kind`,
    ).bind(ids),
    db.prepare(
      `SELECT r.asset_seq, r.round, r.slot, r.result, r.reviewer, COALESCE(u.full_name, '') AS reviewer_name, r.comment, r.reviewed_at
         FROM reviews r LEFT JOIN users u ON u.username = r.reviewer WHERE r.asset_seq IN (SELECT value FROM json_each(?))
        ORDER BY r.asset_seq, r.round, CASE r.slot WHEN 'noi_dung' THEN 1 WHEN 'kiem_tra_ps' THEN 2 ELSE 3 END`,
    ).bind(ids),
    db.prepare(
      `SELECT r.asset_seq, r.id, r.air_date, r.air_time, r.air_start, ${RERUN_END_SQL} AS air_end FROM reruns r JOIN asset_forms f ON f.seq = r.asset_seq
        WHERE r.asset_seq IN (SELECT value FROM json_each(?)) ORDER BY r.asset_seq, r.air_start`,
    ).bind(ids),
  ]);
  return rows.map((r) =>
    dto(
      r,
      (files.results as unknown as FileRow[]).filter((x) => x.asset_seq === r.seq),
      (reviews.results as unknown as ReviewRow[]).filter((x) => x.asset_seq === r.seq),
      (reruns.results as unknown as RerunRow[]).filter((x) => x.asset_seq === r.seq),
    ),
  );
}

async function loadRow(c: Context<AppEnv>): Promise<FormRow | null> {
  const seq = parseFormId(c.req.param("id") ?? "");
  if (seq === null) return null;
  const r = await c.env.DB.prepare(`${FORM_SELECT} WHERE f.seq = ?`).bind(seq).first<FormRow>();
  if (!r) return null;
  const askedDraft = r.status === "nhap" && (!!r.asset_form_status || !!r.etere_asset_id);
  return STATUSES.includes(r.status) || askedDraft ? r : null;
}

// GET /forms?status=hoan_thanh|...|all&missing=1&channel=FM999&from=YYYY-MM-DD&to=YYYY-MM-DD&page=1&pageSize=100
// assetFormStatus=1: phiếu đang chờ cấp AssetForm ID, kể cả phiếu nháp (không gửi status thì lấy mọi trạng thái)
partner.get("/forms", async (c) => {
  const q = (k: string) => (c.req.query(k) ?? "").trim();
  const asking = q("assetFormStatus") === "1";
  const status = ALIASES[q("status")] ?? (q("status") || (asking ? "all" : "hoan_thanh"));
  const allowed = [...STATUSES, "nhap"];
  if (status !== "all" && !allowed.includes(status)) return c.json({ error: `status phải là ${allowed.join(", ")} hoặc all` }, 400);
  // status=all giữ nghĩa cũ (chỉ phiếu đã gửi duyệt); phiếu nháp chỉ vào danh sách khi được hỏi rõ
  const where = [
    status === "all" ? (asking ? VISIBLE_SQL : `f.status IN ('${STATUSES.join("','")}')`) : status === "nhap" ? ASKED_DRAFT_SQL : "f.status = ?",
  ];
  const binds: (string | number)[] = status === "all" || status === "nhap" ? [] : [status];
  if (asking) where.push("f.asset_form_status = 1");
  if (q("missing") === "1") where.push("(f.etere_asset_id = '' OR f.etere_title = '')");
  if (q("channel")) { where.push("c.code = ?"); binds.push(q("channel").toUpperCase()); }
  for (const [key, op] of [["from", ">="], ["to", "<="]]) {
    if (!q(key)) continue;
    if (!isValidDate(q(key))) return c.json({ error: `${key} phải có dạng YYYY-MM-DD` }, 400);
    where.push(`f.air_date ${op} ?`);
    binds.push(q(key));
  }
  const pageSize = Math.min(Math.max(Math.trunc(Number(q("pageSize"))) || 100, 1), 200);
  const page = Math.max(Math.trunc(Number(q("page"))) || 1, 1);
  const w = ` WHERE ${where.join(" AND ")}`;
  const [rows, total] = await c.env.DB.batch([
    c.env.DB.prepare(`${FORM_SELECT}${w} ORDER BY f.air_start, f.seq LIMIT ? OFFSET ?`).bind(...binds, pageSize, (page - 1) * pageSize),
    c.env.DB.prepare(`SELECT COUNT(*) AS n ${FORM_FROM}${w}`).bind(...binds),
  ]);
  return c.json({ forms: await withDetails(c.env.DB, rows.results as unknown as FormRow[]), total: (total.results[0] as { n: number }).n, page, pageSize });
});

const NEW_LIMIT = 100;

// GET /forms/new?after=<cursor>: phiếu vừa được gửi duyệt nội dung (kể cả gửi lại), để app đối tác hỏi liên tục.
// cursor là số thứ tự trong nhật ký (tăng dần, không phụ thuộc đồng hồ). Không gửi after = lần đầu:
// trả các phiếu đang chờ duyệt nội dung. after lớn hơn nhật ký hiện có (dữ liệu đã bị dọn) cũng vậy.
partner.get("/forms/new", async (c) => {
  const raw = (c.req.query("after") ?? "").trim();
  if (raw && !/^\d{1,15}$/.test(raw)) return c.json({ error: "after phải là số (cursor của lần gọi trước)" }, 400);
  const after = raw ? Number(raw) : null;
  const db = c.env.DB;
  // cùng một batch: nhật ký và danh sách phải cùng một thời điểm, không sót phiếu gửi xen giữa
  const [max, events, pending] = await db.batch([
    db.prepare("SELECT COALESCE(MAX(id), 0) AS n FROM audit_log"),
    db.prepare(
      `SELECT id, entity_id FROM audit_log
        WHERE id > ? AND action = 'form_submit' AND detail_json LIKE '%"step":"noi_dung"%' ORDER BY id LIMIT ?`,
    ).bind(after ?? Number.MAX_SAFE_INTEGER, NEW_LIMIT + 1),
    db.prepare(`${FORM_SELECT} WHERE f.status = 'cho_duyet_nd' AND ?1 ORDER BY f.submitted_at, f.seq LIMIT 500`).bind(after === null ? 1 : 0),
  ]);
  const last = (max.results[0] as { n: number }).n;

  if (after === null || after > last) {
    const rows = after === null
      ? (pending.results as unknown as FormRow[])
      : (await db.prepare(`${FORM_SELECT} WHERE f.status = 'cho_duyet_nd' ORDER BY f.submitted_at, f.seq LIMIT 500`).all<FormRow>()).results;
    return c.json({ forms: await withDetails(db, rows), cursor: last, hasMore: false });
  }

  const found = events.results as { id: number; entity_id: string }[];
  const hasMore = found.length > NEW_LIMIT;
  const page = found.slice(0, NEW_LIMIT);
  // một phiếu bị trả lại rồi gửi lại giữa 2 lần hỏi chỉ trả một lần
  const seqs = [...new Set(page.map((e) => parseFormId(e.entity_id)).filter((s): s is number => s !== null))];
  let rows: FormRow[] = [];
  if (seqs.length) {
    const { results } = await db
      .prepare(`${FORM_SELECT} WHERE f.seq IN (SELECT value FROM json_each(?)) AND f.status IN ('${STATUSES.join("','")}')`)
      .bind(JSON.stringify(seqs))
      .all<FormRow>();
    rows = seqs.flatMap((s) => results.filter((r) => r.seq === s));
  }
  return c.json({ forms: await withDetails(db, rows), cursor: hasMore ? page[page.length - 1].id : last, hasMore });
});

partner.get("/forms/:id", async (c) => {
  const r = await loadRow(c);
  return r ? c.json({ form: (await withDetails(c.env.DB, [r]))[0] }) : c.json({ error: "Không tìm thấy phiếu" }, 404);
});

// Chỉ 2 trường này ghi được. Trường không gửi thì giữ nguyên; gửi "" để xóa.
partner.patch("/forms/:id/etere", async (c) => {
  const body: unknown = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "Body phải là JSON object" }, 400);
  const b = body as Record<string, unknown>;
  const unknown = Object.keys(b).filter((k) => k !== "etereAssetId" && k !== "etereTitle");
  if (unknown.length) return c.json({ error: `Trường không được phép: ${unknown.join(", ")}` }, 400);
  if (!Object.keys(b).length) return c.json({ error: "Gửi etereAssetId và/hoặc etereTitle" }, 400);
  for (const [key, max] of [["etereAssetId", 100], ["etereTitle", 300]] as const) {
    const v = b[key];
    if (v !== undefined && (typeof v !== "string" || v.trim().length > max)) return c.json({ error: `${key} phải là chuỗi tối đa ${max} ký tự` }, 400);
  }

  const r = await loadRow(c);
  if (!r) return c.json({ error: "Không tìm thấy phiếu" }, 404);
  const assetId = typeof b.etereAssetId === "string" ? b.etereAssetId.trim() : r.etere_asset_id;
  const title = typeof b.etereTitle === "string" ? b.etereTitle.trim() : r.etere_title;
  const changed = assetId !== r.etere_asset_id || title !== r.etere_title;
  if (changed) {
    await c.env.DB.batch([
      c.env.DB.prepare(SET_ETERE_SQL).bind(assetId, title, ACTOR, nowIso(), r.seq),
      auditStmt(c.env.DB, ACTOR, "form_etere", "form", r.asset_form_id, { assetId, title, device: c.get("device") }),
    ]);
  }
  const assetFormStatus = changed && assetId ? false : !!r.asset_form_status;
  return c.json({ ok: true, changed, id: r.asset_form_id, etereAssetId: assetId, etereTitle: title, assetFormStatus });
});
