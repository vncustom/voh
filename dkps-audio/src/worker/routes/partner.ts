// API cho app bên ngoài (đối tác): đọc thông tin phiếu, ghi AssetForm ID / Title Etere.
// Xác thực: chữ ký của máy đã đăng ký trên web (lib/device.ts, routes/devices.ts). Không dùng cookie nên không cần chống CSRF.
// Tài liệu cho đối tác: docs/doi-tac-api.md. Đổi cấu trúc trả về = phá app của đối tác, chỉ thêm trường.
import { Hono, type Context } from "hono";
import type { AppEnv } from "../env";
import { auditStmt, nowIso } from "../middleware";
import { verifyRequest } from "../lib/device";
import { FORM_FROM, FORM_SELECT, isValidDate, parseFormId, type FormRow } from "../lib/forms";

export const partner = new Hono<AppEnv>();
const ACTOR = "partner";
const STATUSES = ["cho_duyet_nd", "da_duyet_nd", "cho_duyet_ps", "dat_chuan", "hoan_thanh", "tra_lai"]; // phiếu nháp và đã hủy không lộ ra ngoài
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

const FILE_NAME = (kind: "script" | "tape") =>
  `(SELECT COALESCE(NULLIF(a.file_name, ''), a.original_name) FROM asset_files a
     WHERE a.asset_seq = f.seq AND a.kind = '${kind}' AND a.is_current = 1 AND a.status = 'ready') AS ${kind}_name`;
// thêm 2 cột tên file vào câu SELECT chung
const PARTNER_SELECT = FORM_SELECT.replace(FORM_FROM, `, ${FILE_NAME("script")}, ${FILE_NAME("tape")} ${FORM_FROM}`);

type Row = FormRow & { script_name: string | null; tape_name: string | null };

const dto = (r: Row) => ({
  id: r.asset_form_id,
  status: r.status,
  channelCode: r.channel_code ?? "",
  channelName: r.channel_name ?? "",
  programName: r.program_name ?? "",
  title: r.title,
  sapo: r.sapo,
  radioNo: r.radio_no,
  airDate: r.air_date,
  airTime: r.air_time,
  airStart: r.air_start,
  airEnd: r.air_end,
  durationSec: r.duration_sec,
  tapeMd5: r.tape_md5 ?? "",
  creatorName: r.creator_name || r.created_by,
  creatorUnit: r.creator_ban ?? "",
  submittedAt: r.submitted_at,
  updatedAt: r.updated_at,
  tapeFileName: r.tape_name ?? "",
  scriptFileName: r.script_name ?? "",
  etereAssetId: r.etere_asset_id,
  etereTitle: r.etere_title,
});

async function loadRow(c: Context<AppEnv>): Promise<Row | null> {
  const seq = parseFormId(c.req.param("id") ?? "");
  if (seq === null) return null;
  const r = await c.env.DB.prepare(`${PARTNER_SELECT} WHERE f.seq = ?`).bind(seq).first<Row>();
  return r && STATUSES.includes(r.status) ? r : null;
}

// GET /forms?status=hoan_thanh|...|all&missing=1&channel=FM999&from=YYYY-MM-DD&to=YYYY-MM-DD&page=1&pageSize=100
partner.get("/forms", async (c) => {
  const q = (k: string) => (c.req.query(k) ?? "").trim();
  const status = ALIASES[q("status")] ?? (q("status") || "hoan_thanh");
  if (status !== "all" && !STATUSES.includes(status)) return c.json({ error: `status phải là ${STATUSES.join(", ")} hoặc all` }, 400);
  const where = [status === "all" ? `f.status IN ('${STATUSES.join("','")}')` : "f.status = ?"];
  const binds: (string | number)[] = status === "all" ? [] : [status];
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
    c.env.DB.prepare(`${PARTNER_SELECT}${w} ORDER BY f.air_start, f.seq LIMIT ? OFFSET ?`).bind(...binds, pageSize, (page - 1) * pageSize),
    c.env.DB.prepare(`SELECT COUNT(*) AS n ${FORM_FROM}${w}`).bind(...binds),
  ]);
  return c.json({ forms: (rows.results as Row[]).map(dto), total: (total.results[0] as { n: number }).n, page, pageSize });
});

partner.get("/forms/:id", async (c) => {
  const r = await loadRow(c);
  return r ? c.json({ form: dto(r) }) : c.json({ error: "Không tìm thấy phiếu" }, 404);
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
      c.env.DB.prepare("UPDATE asset_forms SET etere_asset_id = ?, etere_title = ?, updated_by = ?, updated_at = ? WHERE seq = ?").bind(
        assetId, title, ACTOR, nowIso(), r.seq,
      ),
      auditStmt(c.env.DB, ACTOR, "form_etere", "form", r.asset_form_id, { assetId, title, device: c.get("device") }),
    ]);
  }
  return c.json({ ok: true, changed, id: r.asset_form_id, etereAssetId: assetId, etereTitle: title });
});
