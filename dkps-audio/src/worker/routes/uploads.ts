import { Hono, type Context } from "hono";
import { UPLOAD_ROLES, type AppEnv } from "../env";
import { DropboxError, dropbox, getUploadToken } from "../storage/dropbox";
import { auditStmt, authRequired, csrf, nowIso, requireRole } from "../middleware";
import { FORM_SELECT, canView, editScope, computeAir, isLive, dayFolder, isReviewer, findConflicts, parseFormId, safeFileName, suffixedName, type FormRow } from "../lib/forms";
import { canRunQc, parseReport } from "../lib/qc";

// ---- Upload theo khúc (resumable): trình duyệt gửi THẲNG lên Dropbox upload session -----------------
// Worker chỉ mở phiên, cấp token ghi tạm và chốt file; dữ liệu file không đi qua Worker.
export const uploads = new Hono<AppEnv>();
uploads.use("*", csrf, authRequired(), requireRole(...UPLOAD_ROLES));

export const CHUNK_SIZE = 8 * 1024 * 1024; // bội của 4 MiB (bắt buộc với phiên concurrent)
const LIMITS = { script: 5 * 1024 * 1024, tape: 500 * 1024 * 1024 } as const;
const EXT = { script: [".doc", ".docx"], tape: [".mp3"] } as const;

// Kịch bản đã duyệt thì không thay được nữa; mp3 thay được cho tới khi gửi duyệt phát sóng
const canUpload = (u: AppEnv["Variables"]["user"], f: FormRow, kind: "script" | "tape") => {
  const scope = editScope(u, f);
  return scope === "full" || (scope === "broadcast" && kind === "tape");
};
const EDITABLE_SQL = {
  script: "(status = 'nhap' OR (status = 'tra_lai' AND content_approved = 0))",
  tape: "status IN ('nhap','tra_lai','da_duyet_nd')",
} as const;

interface SessionRow {
  id: string;
  asset_seq: number;
  kind: "script" | "tape";
  dropbox_session_id: string;
  size_bytes: number;
  received: number;
  original_name: string;
  created_by: string;
}

async function getSession(c: Context<AppEnv>): Promise<SessionRow | Response> {
  const s = await c.env.DB.prepare("SELECT * FROM upload_sessions WHERE id = ?").bind(c.req.param("uploadId")).first<SessionRow>();
  const me = c.get("user");
  if (!s || (s.created_by !== me.username && !me.roles.includes("admin"))) return c.json({ error: "Không tìm thấy phiên upload" }, 404);
  return s;
}

uploads.post("/start", async (c) => {
  const me = c.get("user");
  const b = (await c.req.json().catch(() => ({}))) as { formId?: string; kind?: string; name?: string; size?: number };
  const kind = b.kind === "script" || b.kind === "tape" ? b.kind : null;
  const name = String(b.name ?? "").trim();
  const size = Number(b.size);
  const seq = parseFormId(String(b.formId ?? ""));
  if (!kind || seq === null || !name || !Number.isInteger(size) || size <= 0) return c.json({ error: "Thiếu thông tin file" }, 400);
  if (!EXT[kind].some((e) => name.toLowerCase().endsWith(e))) {
    return c.json({ error: kind === "tape" ? "File tape phải là .mp3" : "File kịch bản phải là .doc hoặc .docx" }, 400);
  }
  if (size > LIMITS[kind]) return c.json({ error: `File quá lớn (tối đa ${LIMITS[kind] / 1024 / 1024} MB)` }, 400);

  const f = await c.env.DB.prepare(`${FORM_SELECT} WHERE f.seq = ?`).bind(seq).first<FormRow>();
  if (!f) return c.json({ error: "Không tìm thấy phiếu" }, 404);
  if (!canUpload(me, f, kind)) return c.json({ error: "Phiếu đã gửi duyệt hoặc bạn không có quyền upload" }, 403);
  if (!f.channel_code) return c.json({ error: "Chọn kênh sóng và lưu phiếu trước khi upload file" }, 400);

  // mỗi phiếu/loại file chỉ một phiên đang chạy: dọn phiên cũ
  await c.env.DB.prepare("DELETE FROM upload_sessions WHERE asset_seq = ? AND kind = ?").bind(seq, kind).run();

  const accessToken = await getUploadToken(c.env);
  const dbxSession = await dropbox.sessionStart(c.env, true);
  const id = crypto.randomUUID();
  await c.env.DB.prepare(
    "INSERT INTO upload_sessions (id, asset_seq, kind, dropbox_session_id, size_bytes, received, original_name, created_by, created_at) VALUES (?,?,?,?,?,0,?,?,?)",
  )
    .bind(id, seq, kind, dbxSession, size, name.slice(0, 255), me.username, nowIso())
    .run();
  return c.json({ uploadId: id, sessionId: dbxSession, accessToken, chunkSize: CHUNK_SIZE });
});

// Cấp lại token khi token cũ hết hạn hoặc khi bấm "Tiếp tục"
uploads.get("/:uploadId/token", async (c) => {
  const s = await getSession(c);
  if (s instanceof Response) return s;
  const me = c.get("user");
  const f = await c.env.DB.prepare(`${FORM_SELECT} WHERE f.seq = ?`).bind(s.asset_seq).first<FormRow>();
  if (!f || !canUpload(me, f, s.kind)) return c.json({ error: "Phiếu đã gửi duyệt hoặc bạn không có quyền upload" }, 403);
  const accessToken = await getUploadToken(c.env);
  return c.json({ accessToken });
});

uploads.delete("/:uploadId", async (c) => {
  const s = await getSession(c);
  if (s instanceof Response) return s;
  await c.env.DB.prepare("DELETE FROM upload_sessions WHERE id = ?").bind(s.id).run();
  return c.json({ ok: true });
});

function validSignature(kind: "script" | "tape", name: string, b: Uint8Array): boolean {
  if (kind === "tape") {
    const id3 = b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33;
    const sync = b[0] === 0xff && (b[1] & 0xe0) === 0xe0;
    return id3 || sync;
  }
  if (name.toLowerCase().endsWith(".docx")) return b[0] === 0x50 && b[1] === 0x4b; // zip "PK"
  return b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0; // OLE2
}

/** Chỉ giữ bản cuối: xóa các bản trước trên Dropbox rồi bỏ dòng trong CSDL. Xóa lỗi thì giữ dòng để lần upload sau dọn tiếp. */
async function removeOldVersions(env: AppEnv["Bindings"], seq: number, kind: string) {
  // bản dự phòng giữ lại: xóa là mất hẳn trong khi cloud chưa biết; khi dữ liệu về cloud, lần upload sau sẽ dọn
  if (env.KEEP_OLD_FILES) return;
  const { results } = await env.DB.prepare("SELECT id, dropbox_path FROM asset_files WHERE asset_seq = ? AND kind = ? AND is_current = 0")
    .bind(seq, kind)
    .all<{ id: number; dropbox_path: string }>();
  for (const old of results) {
    try {
      await dropbox.delete(env, old.dropbox_path);
    } catch (e) {
      if (!(e instanceof DropboxError && e.body.includes("not_found"))) {
        console.error("không xóa được bản cũ", old.dropbox_path, e);
        continue;
      }
    }
    await env.DB.prepare("DELETE FROM asset_files WHERE id = ? AND is_current = 0").bind(old.id).run();
  }
}

uploads.post("/:uploadId/finish", async (c) => {
  const me = c.get("user");
  const s = await getSession(c);
  if (s instanceof Response) return s;
  const body = (await c.req.json().catch(() => ({}))) as { durationSec?: number; md5?: string };

  let durationSec: number | null = null;
  let md5 = "";
  if (s.kind === "tape") {
    // MD5 do trình duyệt tính từ file trên máy người upload (file không đi qua máy chủ)
    md5 = String(body.md5 ?? "").toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(md5)) return c.json({ error: "Thiếu mã MD5 của file, hãy tải lại trang rồi upload lại" }, 400);
    durationSec = Math.round(Number(body.durationSec));
    if (!Number.isFinite(durationSec) || durationSec < 1 || durationSec > 12 * 3600) {
      return c.json({ error: "Không đọc được thời lượng file mp3" }, 400);
    }
  }

  const f = await c.env.DB.prepare(`${FORM_SELECT} WHERE f.seq = ?`).bind(s.asset_seq).first<FormRow>();
  if (!f || !canUpload(me, f, s.kind)) return c.json({ error: "Phiếu đã gửi duyệt hoặc bạn không có quyền" }, 403);
  if (!f.channel_code) return c.json({ error: "Chọn kênh sóng và lưu phiếu trước khi upload file" }, 400);

  const last = await c.env.DB.prepare("SELECT COALESCE(MAX(version), 0) AS v FROM asset_files WHERE asset_seq = ? AND kind = ?")
    .bind(s.asset_seq, s.kind)
    .first<{ v: number }>();
  const version = (last?.v ?? 0) + 1;
  const now = nowIso();
  const path = `${dayFolder(now)}/${suffixedName(s.original_name, f.channel_code, now)}`;

  let meta: Awaited<ReturnType<typeof dropbox.sessionFinish>>;
  try {
    meta = await dropbox.sessionFinish(c.env, s.dropbox_session_id, s.size_bytes, path);
  } catch (e) {
    if (e instanceof DropboxError && e.status === 409) {
      console.error(e.message);
      return c.json({ error: "Dropbox chưa nhận đủ dữ liệu, hãy chọn lại file để upload" }, 422);
    }
    throw e;
  }
  const storedPath = meta.path_display || path;
  // trùng tên trong cùng thư mục ngày thì Dropbox tự thêm " (1)"
  const fileName = storedPath.slice(storedPath.lastIndexOf("/") + 1);

  // Kiểm tra chéo: dung lượng và chữ ký file đọc lại từ Dropbox (không tin hoàn toàn client)
  let problem = "";
  if (meta.size !== s.size_bytes) problem = "Dung lượng trên Dropbox không khớp";
  else {
    const link = await dropbox.temporaryLink(c.env, storedPath);
    const r = await fetch(link.link, { headers: { Range: "bytes=0-4095" } });
    const head = new Uint8Array(await r.arrayBuffer());
    if (!validSignature(s.kind, s.original_name, head)) problem = s.kind === "tape" ? "File không phải mp3 hợp lệ" : "File không phải tài liệu Word hợp lệ";
  }
  if (problem) {
    await dropbox.delete(c.env, storedPath).catch(() => {});
    await c.env.DB.prepare("DELETE FROM upload_sessions WHERE id = ?").bind(s.id).run();
    return c.json({ error: problem }, 422);
  }

  // phiếu trực tiếp: giờ phát theo giờ kết thúc đã đăng ký, file mp3 (không bắt buộc) không đổi thời lượng phiếu
  const tapeSetsTime = s.kind === "tape" && !isLive(f);
  const air = tapeSetsTime ? computeAir(f.air_date, f.air_time, durationSec) : { start: f.air_start, end: f.air_end };
  // Ghi nhận chỉ khi phiếu vẫn còn sửa được: nếu vừa được gửi duyệt trong lúc upload thì file đã gắn phải giữ nguyên
  const editableSql = `EXISTS (SELECT 1 FROM asset_forms WHERE seq = ? AND ${EDITABLE_SQL[s.kind]})`;
  const stmts = [
    c.env.DB.prepare(`UPDATE asset_files SET is_current = 0 WHERE asset_seq = ? AND kind = ? AND ${editableSql}`).bind(s.asset_seq, s.kind, s.asset_seq),
    c.env.DB.prepare(
      `INSERT INTO asset_files (asset_seq, kind, version, original_name, file_name, dropbox_path, size_bytes, dropbox_content_hash, duration_sec, md5, status, is_current, uploaded_by, uploaded_at)
       SELECT ?,?,?,?,?,?,?,?,?,?, 'ready', 1, ?, ? WHERE ${editableSql}`,
    ).bind(s.asset_seq, s.kind, version, s.original_name, fileName, storedPath, meta.size, meta.content_hash ?? "", durationSec, md5, me.username, now, s.asset_seq),
    c.env.DB.prepare("DELETE FROM upload_sessions WHERE id = ?").bind(s.id),
  ];
  if (tapeSetsTime) {
    stmts.push(
      c.env.DB.prepare(
        `UPDATE asset_forms SET duration_sec = ?, air_start = ?, air_end = ?, updated_by = ?, updated_at = ? WHERE seq = ? AND radio_type <> 'truc_tiep' AND ${EDITABLE_SQL.tape}`,
      ).bind(durationSec, air.start, air.end, me.username, now, s.asset_seq),
    );
  }
  const saved = await c.env.DB.batch(stmts);
  if ((saved[1].meta.changes ?? 0) === 0) {
    await dropbox.delete(c.env, storedPath).catch(() => {});
    return c.json({ error: "Phiếu đã gửi duyệt, không thay được file" }, 409);
  }
  const fileId = saved[1].meta.last_row_id;
  await auditStmt(c.env.DB, me.username, "file_upload", "form", f.asset_form_id, { kind: s.kind, version, size: meta.size, path: storedPath, md5: md5 || undefined }).run();
  await removeOldVersions(c.env, s.asset_seq, s.kind);

  // Quy tắc 6(b): có thời lượng rồi thì kiểm tra trùng giờ ngay
  const conflicts = f.channel_id && air.start && air.end ? await findConflicts(c.env.DB, f.channel_id, air.start, air.end, s.asset_seq) : [];
  return c.json({ ok: true, fileId, version, durationSec, md5, airStart: air.start, airEnd: air.end, conflicts });
});

// ---- Phát / tải file: chuyển hướng tới link tạm Dropbox (hỗ trợ Range) -----------------------------
export const files = new Hono<AppEnv>();
files.use("*", authRequired());

files.get("/:id/stream", async (c) => {
  const me = c.get("user");
  const row = await c.env.DB.prepare(
    `SELECT a.dropbox_path, f.created_by, f.status, f.channel_id, u.ds_ban AS creator_ban FROM asset_files a JOIN asset_forms f ON f.seq = a.asset_seq LEFT JOIN users u ON u.username = f.created_by WHERE a.id = ? AND a.status = 'ready'`,
  )
    .bind(Number(c.req.param("id")))
    .first<{ dropbox_path: string; created_by: string; status: string; channel_id: number | null; creator_ban: string }>();
  if (!row) return c.json({ error: "Không tìm thấy file" }, 404);
  if (!canView(me, row)) return c.json({ error: "forbidden" }, 403);
  const link = await dropbox.temporaryLink(c.env, row.dropbox_path);
  return c.redirect(link.link, 302);
});

// Tải về thật sự (Content-Disposition: attachment): Worker chuyển tiếp luồng từ link tạm, không buffer
files.get("/:id/download", async (c) => {
  const me = c.get("user");
  const row = await c.env.DB.prepare(
    `SELECT a.dropbox_path, a.original_name, a.file_name, f.created_by, f.status, f.channel_id, u.ds_ban AS creator_ban FROM asset_files a JOIN asset_forms f ON f.seq = a.asset_seq LEFT JOIN users u ON u.username = f.created_by WHERE a.id = ? AND a.status = 'ready'`,
  )
    .bind(Number(c.req.param("id")))
    .first<{ dropbox_path: string; original_name: string; file_name: string; created_by: string; status: string; channel_id: number | null; creator_ban: string }>();
  if (!row) return c.json({ error: "Không tìm thấy file" }, 404);
  if (!canView(me, row)) return c.json({ error: "forbidden" }, 403);
  const link = await dropbox.temporaryLink(c.env, row.dropbox_path);
  const up = await fetch(link.link);
  if (!up.ok || !up.body) return c.json({ error: "Không tải được file từ kho lưu trữ" }, 502);
  const headers = new Headers();
  headers.set("Content-Type", up.headers.get("content-type") ?? "application/octet-stream");
  const len = up.headers.get("content-length");
  if (len) headers.set("Content-Length", len);
  const name = row.file_name || row.original_name;
  headers.set("Content-Disposition", `attachment; filename="${row.file_name || safeFileName(row.original_name)}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  headers.set("Cache-Control", "private, no-store");
  return new Response(up.body, { headers });
});

// ---- Sóng âm: trình duyệt tính từ file mp3 rồi lưu lại một lần ---------------------------------------
const MAX_PEAKS = 12_000; // 1 + 2000 cột x 2 kênh x 2 byte, mã base64

async function loadFile(c: Context<AppEnv>) {
  return c.env.DB.prepare(
    `SELECT a.kind, a.dropbox_path, COALESCE(NULLIF(a.file_name, ''), a.original_name) AS name, a.peaks, a.uploaded_by, f.created_by, f.status, f.channel_id, u.ds_ban AS creator_ban
       FROM asset_files a JOIN asset_forms f ON f.seq = a.asset_seq LEFT JOIN users u ON u.username = f.created_by WHERE a.id = ? AND a.status = 'ready'`,
  )
    .bind(Number(c.req.param("id")))
    .first<{ kind: string; dropbox_path: string; name: string; peaks: string; uploaded_by: string; created_by: string; status: string; channel_id: number | null; creator_ban: string }>();
}

files.get("/:id/peaks", async (c) => {
  const row = await loadFile(c);
  if (!row) return c.json({ error: "Không tìm thấy file" }, 404);
  if (!canView(c.get("user"), row)) return c.json({ error: "forbidden" }, 403);
  return c.json({ peaks: row.peaks });
});

files.put("/:id/peaks", csrf, async (c) => {
  const me = c.get("user");
  const row = await loadFile(c);
  if (!row || row.kind !== "tape") return c.json({ error: "Không tìm thấy file" }, 404);
  if (!canView(me, row) || (row.uploaded_by !== me.username && !isReviewer(me))) return c.json({ error: "forbidden" }, 403);
  const peaks = String(((await c.req.json().catch(() => ({}))) as { peaks?: string }).peaks ?? "");
  if (!peaks || peaks.length > MAX_PEAKS || !/^[A-Za-z0-9+/]+={0,2}$/.test(peaks)) return c.json({ error: "Dữ liệu sóng âm không hợp lệ" }, 400);
  await c.env.DB.prepare("UPDATE asset_files SET peaks = ? WHERE id = ? AND peaks = ''").bind(peaks, Number(c.req.param("id"))).run();
  return c.json({ ok: true });
});

// ---- Kết quả QC: trình duyệt kiểm tra file mp3 rồi gửi lên một lần (chỉ file không quét được mới kiểm lại) -----
files.put("/:id/qc", csrf, async (c) => {
  const me = c.get("user");
  const id = Number(c.req.param("id"));
  const row = await loadFile(c);
  if (!row || row.kind !== "tape") return c.json({ error: "Không tìm thấy file" }, 404);
  if (!canView(me, row) || !canRunQc(me, row)) return c.json({ error: "forbidden" }, 403);
  const report = parseReport(await c.req.json().catch(() => null));
  if (!report) return c.json({ error: "Kết quả QC không hợp lệ, hãy tải lại trang" }, 400);
  const res = await c.env.DB.prepare("UPDATE asset_files SET qc_status = ?, qc_json = ? WHERE id = ? AND qc_status IN ('', 'ERROR')")
    .bind(report.status, report.json, id)
    .run();
  if (res.meta.changes) await auditStmt(c.env.DB, me.username, "file_qc", "file", String(id), { status: report.status }).run();
  return c.json({ ok: true, status: report.status });
});

// ---- Xem kịch bản ngay trên web: Dropbox chuyển .doc/.docx sang PDF ----------------------------------
files.get("/:id/preview", async (c) => {
  const row = await loadFile(c);
  if (!row || row.kind !== "script") return c.text("Không tìm thấy file", 404);
  if (!canView(c.get("user"), row)) return c.text("Bạn không có quyền xem file này", 403);
  try {
    const pdf = await dropbox.preview(c.env, row.dropbox_path);
    return new Response(pdf.body, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${safeFileName(row.name).replace(/\.docx?$/i, "")}.pdf"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (e) {
    if (!(e instanceof DropboxError)) throw e;
    console.error(e.message);
    const msg = e.body.includes("in_progress")
      ? "Bản xem trước đang được tạo, hãy thử lại sau vài giây."
      : "Không tạo được bản xem trước cho file này. Hãy bấm tải về để xem bằng Word.";
    return c.text(msg, 502);
  }
});
