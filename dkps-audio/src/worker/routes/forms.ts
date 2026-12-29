import { Hono, type Context } from "hono";
import { UPLOAD_ROLES, type AppEnv } from "../env";
import { auditStmt, authRequired, csrf, nowIso, requireRole } from "../middleware";
import {
  FORM_FROM, FORM_SELECT, RADIO_TYPE_LABEL, RERUN_END_SQL, SET_ETERE_SQL, STATUS_LABEL, addSeconds, isLive, canEdit, canEditEtere, canRequestEtere, canRerun, canView, editScope, isReviewer, computeAir, countWords, findConflicts, formDto,
  isValidDate, isValidTime, parseFormId, slotsFor, suffixedName, todayVN, type FormRow,
} from "../lib/forms";
import { hasChannelReviewer, hasContentApprover } from "../lib/org";
import { canRunQc, qcBlock, qcView, tapeRow } from "../lib/qc";
import { dropbox } from "../storage/dropbox";

export const forms = new Hono<AppEnv>();
forms.use("*", csrf, authRequired());

async function readJson(c: Context<AppEnv>): Promise<Record<string, unknown>> {
  try {
    const v = await c.req.json();
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
const str = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);

async function loadForm(c: Context<AppEnv>, id: string): Promise<FormRow | null> {
  const seq = parseFormId(id);
  if (seq === null) return null;
  return c.env.DB.prepare(`${FORM_SELECT} WHERE f.seq = ?`).bind(seq).first<FormRow>();
}

// ---- Danh mục dùng chung cho form --------------------------------------------------------
forms.get("/meta", async (c) => {
  const [ch, pr] = await c.env.DB.batch([
    c.env.DB.prepare("SELECT id, code, name, color FROM channels WHERE active = 1 ORDER BY sort_order, id"),
    c.env.DB.prepare(
      `SELECT p.id, p.name, p.group_name, (SELECT group_concat(channel_id) FROM program_channels pc WHERE pc.program_id = p.id) AS channel_ids
         FROM programs p WHERE p.active = 1 ORDER BY p.name`,
    ),
  ]);
  return c.json({
    channels: ch.results,
    programs: (pr.results as { id: number; name: string; group_name: string; channel_ids: string | null }[]).map((p) => ({
      id: p.id, name: p.name, group_name: p.group_name, channelIds: p.channel_ids ? p.channel_ids.split(",").map(Number) : [],
    })),
  });
});

forms.post("/programs", requireRole(...UPLOAD_ROLES), async (c) => {
  const me = c.get("user");
  const body = await readJson(c);
  const name = str(body.name, 120).replace(/\s+/g, " ").normalize("NFC");
  // thêm từ phiếu đã chọn kênh: gắn chương trình vào kênh đó
  const link = (programId: number) =>
    c.env.DB.prepare("INSERT OR IGNORE INTO program_channels (program_id, channel_id) SELECT ?, id FROM channels WHERE id = ?")
      .bind(programId, Number(body.channelId) || 0)
      .run();
  if (name.length < 2) return c.json({ error: "Tên chương trình tối thiểu 2 ký tự" }, 400);
  const dup = await c.env.DB.prepare("SELECT id, active FROM programs WHERE name = ? COLLATE NOCASE").bind(name).first<{ id: number; active: number }>();
  if (dup) {
    if (!dup.active) return c.json({ error: "Chương trình này đang bị ẩn, liên hệ admin" }, 409);
    await link(dup.id);
    return c.json({ id: dup.id, name, existed: true });
  }
  const r = await c.env.DB.prepare("INSERT INTO programs (name) VALUES (?) RETURNING id").bind(name).first<{ id: number }>();
  await link(r!.id);
  await auditStmt(c.env.DB, me.username, "program_create", "program", String(r?.id), { name }).run();
  return c.json({ id: r?.id, name }, 201);
});

// ---- Tạo phiếu: cấp AssetForm ID --------------------------------------------------------
forms.post("/", requireRole(...UPLOAD_ROLES), async (c) => {
  const me = c.get("user");
  const force = (await readJson(c)).force === true;

  if (!force) {
    // dùng lại phiếu nháp còn trống của chính mình thay vì cấp ID mới
    const empty = await c.env.DB.prepare(
      `SELECT f.seq, f.asset_form_id FROM asset_forms f
        WHERE f.created_by = ? AND f.status = 'nhap' AND f.round = 0 AND f.title = '' AND f.sapo = ''
          AND f.channel_id IS NULL AND f.program_id IS NULL AND f.air_date IS NULL AND f.air_time IS NULL AND f.radio_no = '' AND f.radio_type = 'thong_thuong'
          AND NOT EXISTS (SELECT 1 FROM asset_files a WHERE a.asset_seq = f.seq)
          AND NOT EXISTS (SELECT 1 FROM upload_sessions s WHERE s.asset_seq = f.seq)
        ORDER BY f.seq DESC LIMIT 1`,
    )
      .bind(me.username)
      .first<{ seq: number; asset_form_id: string }>();
    if (empty) return c.json({ id: empty.asset_form_id, reused: true });
  }

  const now = nowIso();
  const row = await c.env.DB.prepare(
    "INSERT INTO asset_forms (created_by, created_at, updated_by, updated_at) VALUES (?,?,?,?) RETURNING seq, asset_form_id",
  )
    .bind(me.username, now, me.username, now)
    .first<{ seq: number; asset_form_id: string }>();
  if (!row) return c.json({ error: "Không tạo được phiếu" }, 500);
  await auditStmt(c.env.DB, me.username, "form_create", "form", row.asset_form_id).run();
  return c.json({ id: row.asset_form_id, reused: false }, 201);
});

// ---- Danh sách ----------------------------------------------------------------------------
// scope=mine: phiếu của tôi. scope=all (admin / người kiểm duyệt): mọi phiếu trừ nháp của người khác, có lọc + phân trang.
function listQuery(c: Context<AppEnv>, ownOnly: boolean) {
  const me = c.get("user");
  const q = (k: string) => (c.req.query(k) ?? "").trim();
  const where: string[] = [];
  const binds: (string | number)[] = [];
  if (ownOnly) {
    where.push("f.created_by = ?");
    binds.push(me.username);
  } else if (!me.roles.includes("admin")) {
    where.push("(f.status <> 'nhap' OR f.created_by = ?)");
    binds.push(me.username);
    // người duyệt chỉ thấy phiếu trong phạm vi của mình: đơn vị (duyệt nội dung) hoặc kênh được phân công
    if (!me.roles.includes("mod")) {
      const scope = ["f.created_by = ?"];
      binds.push(me.username);
      if (me.reviewSlots.includes("noi_dung")) {
        scope.push("u.ds_ban = ?");
        binds.push(me.dsBan);
      }
      const channels = [...new Set([...me.checkChannels, ...me.approveChannels])];
      if (channels.length) {
        scope.push(`f.channel_id IN (${channels.map(() => "?").join(",")})`);
        binds.push(...channels);
      }
      where.push(`(${scope.join(" OR ")})`);
    }
  }
  if (q("etere") === "missing") where.push("(f.etere_asset_id = '' OR f.etere_title = '') AND f.status NOT IN ('nhap','huy')");
  if (q("status")) { where.push("f.status = ?"); binds.push(q("status")); }
  if (q("channel")) { where.push("c.code = ?"); binds.push(q("channel")); }
  if (q("creator")) { where.push("f.created_by = ?"); binds.push(q("creator").toLowerCase()); }
  if (q("from") && isValidDate(q("from"))) { where.push("f.air_date >= ?"); binds.push(q("from")); }
  if (q("to") && isValidDate(q("to"))) { where.push("f.air_date <= ?"); binds.push(q("to")); }
  if (q("q")) {
    const like = `%${q("q").replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
    where.push("(f.asset_form_id LIKE ? ESCAPE '\\' OR f.title LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\' OR u.full_name LIKE ? ESCAPE '\\' OR f.radio_no LIKE ? ESCAPE '\\' OR f.etere_asset_id LIKE ? ESCAPE '\\' OR f.etere_title LIKE ? ESCAPE '\\')");
    binds.push(like, like, like, like, like, like, like);
  }
  return { sql: where.length ? ` WHERE ${where.join(" AND ")}` : "", binds };
}

/** Thêm cho bảng Quản lý phiếu: tên người cập nhật cuối và người duyệt từng bước của lần duyệt hiện tại. */
async function withPeople(db: D1Database, rows: FormRow[]) {
  const seqs = JSON.stringify(rows.map((r) => r.seq));
  const [updaters, reviews] = await db.batch([
    db.prepare(
      `SELECT f.seq, COALESCE(NULLIF(u.full_name, ''), f.updated_by) AS name FROM asset_forms f
         LEFT JOIN users u ON u.username = f.updated_by WHERE f.seq IN (SELECT value FROM json_each(?))`,
    ).bind(seqs),
    db.prepare(
      `SELECT r.asset_seq AS seq, r.slot, r.result, COALESCE(NULLIF(u.full_name, ''), r.reviewer) AS name FROM reviews r
         JOIN asset_forms f ON f.seq = r.asset_seq AND f.round = r.round
         LEFT JOIN users u ON u.username = r.reviewer WHERE r.asset_seq IN (SELECT value FROM json_each(?))`,
    ).bind(seqs),
  ]);
  const updater = new Map((updaters.results as { seq: number; name: string }[]).map((r) => [r.seq, r.name]));
  return rows.map((row) => ({
    ...formDto(row),
    // "partner": mã Etere do app của đối tác ghi vào
    updatedByName: row.updated_by === "partner" ? "Đối tác (app)" : updater.get(row.seq) ?? row.updated_by,
    approvals: Object.fromEntries(
      (reviews.results as { seq: number; slot: string; result: string; name: string | null }[])
        .filter((r) => r.seq === row.seq)
        .map((r) => [r.slot, { result: r.result, name: r.name ?? "" }]),
    ),
  }));
}

forms.get("/", async (c) => {
  const me = c.get("user");
  const scope = c.req.query("scope") ?? "mine";
  if (scope !== "mine" && scope !== "all") return c.json({ error: "Tham số không hợp lệ" }, 400);
  if (scope === "all" && !isReviewer(me) && !me.roles.includes("mod")) return c.json({ error: "forbidden" }, 403);
  const { sql, binds } = listQuery(c, scope === "mine");

  if (scope === "mine") {
    const { results } = await c.env.DB.prepare(`${FORM_SELECT}${sql} ORDER BY f.seq DESC LIMIT 300`).bind(...binds).all<FormRow>();
    return c.json({ forms: results.map(formDto) });
  }
  const pageSize = Math.min(Math.max(Number(c.req.query("pageSize")) || 20, 1), 100);
  const page = Math.max(Number(c.req.query("page")) || 1, 1);
  const [rows, total] = await c.env.DB.batch([
    c.env.DB.prepare(`${FORM_SELECT}${sql} ORDER BY f.seq DESC LIMIT ? OFFSET ?`).bind(...binds, pageSize, (page - 1) * pageSize),
    c.env.DB.prepare(`SELECT COUNT(*) AS n ${FORM_FROM}${sql}`).bind(...binds),
  ]);
  return c.json({ forms: await withPeople(c.env.DB, rows.results as FormRow[]), total: (total.results[0] as { n: number }).n, page, pageSize });
});

// Xuất CSV (mở được bằng Excel) theo cùng bộ lọc, tối đa 5000 dòng
forms.get("/export", async (c) => {
  const me = c.get("user");
  if (!isReviewer(me) && !me.roles.includes("mod")) return c.json({ error: "forbidden" }, 403);
  const { sql, binds } = listQuery(c, false);
  const { results } = await c.env.DB.prepare(`${FORM_SELECT}${sql} ORDER BY f.seq DESC LIMIT 5000`).bind(...binds).all<FormRow>();
  const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const csvText = (s: string) => (/^[=+\-@]/.test(s) ? `'${s}` : s);
  const dur = (s: number | null) => (s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "");
  const lines = [["Mã phiếu", "Kênh", "Chương trình", "Tiêu đề", "Ngày phát sóng", "Số radio", "Giờ bắt đầu", "Giờ kết thúc", "Thời lượng (phút:giây)", "Trạng thái", "Người tạo", "Gửi duyệt lúc (UTC)", "AssetForm ID", "Title Etere", "MD5 file mp3", "Thể loại radio"].map(esc).join(",")];
  for (const r of results) {
    lines.push([r.asset_form_id, r.channel_name, r.program_name, r.title, r.air_date, csvText(r.radio_no), r.air_time, r.air_end?.slice(11, 16), dur(r.duration_sec), STATUS_LABEL[r.status] ?? r.status, r.creator_name || r.created_by, r.submitted_at, csvText(r.etere_asset_id), csvText(r.etere_title), r.tape_md5, RADIO_TYPE_LABEL[r.radio_type]].map(esc).join(","));
  }
  return new Response("\uFEFF" + lines.join("\r\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="phieu-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
});

// ---- Chi tiết -----------------------------------------------------------------------------
forms.get("/:id", async (c) => {
  const me = c.get("user");
  const f = await loadForm(c, c.req.param("id"));
  if (!f) return c.json({ error: "Không tìm thấy phiếu" }, 404);
  if (!canView(me, f)) return c.json({ error: "forbidden" }, 403);

  const [files, reviews, reruns] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT id, kind, version, COALESCE(NULLIF(file_name, ''), original_name) AS name, size_bytes, duration_sec, md5, uploaded_by, uploaded_at
         FROM asset_files WHERE asset_seq = ? AND is_current = 1 AND status = 'ready'`,
    ).bind(f.seq),
    c.env.DB.prepare(
      `SELECT r.round, r.slot, r.result, r.reviewer, COALESCE(u.full_name, r.reviewer) AS reviewer_name, r.comment, r.reviewed_at
         FROM reviews r LEFT JOIN users u ON u.username = r.reviewer WHERE r.asset_seq = ? ORDER BY r.round, r.slot`,
    ).bind(f.seq),
    c.env.DB.prepare(
      `SELECT r.id, r.air_date, r.air_time, ${RERUN_END_SQL} AS air_end FROM reruns r JOIN asset_forms f ON f.seq = r.asset_seq
        WHERE r.asset_seq = ? ORDER BY r.air_start`,
    ).bind(f.seq),
  ]);
  const fileDto = (kind: string) => {
    const r = (files.results as Record<string, unknown>[]).find((x) => x.kind === kind);
    return r
      ? { id: r.id, name: r.name, size: r.size_bytes, version: r.version, durationSec: r.duration_sec, md5: r.md5, uploadedBy: r.uploaded_by, uploadedAt: r.uploaded_at }
      : null;
  };
  let conflicts: unknown[] = [];
  if (f.channel_id && f.air_start && f.air_end && f.status !== "huy") {
    conflicts = await findConflicts(c.env.DB, f.channel_id, f.air_start, f.air_end, f.seq);
  }
  const tape = fileDto("tape");
  const qcRow = tape ? await tapeRow(c.env.DB, f.seq) : null;
  const qc = qcRow ? { ...(await qcView(c.env.DB, qcRow)), canRun: canRunQc(me, qcRow) } : null;
  return c.json({
    form: {
      ...formDto(f),
      canEdit: canEdit(me, f),
      editScope: editScope(me, f),
      canEditEtere: canEditEtere(me, f),
      canRequestEtere: canRequestEtere(me, f),
      mySlots: slotsFor(me, f),
      canRerun: canRerun(me, f),
      reruns: (reruns.results as { id: number; air_date: string; air_time: string; air_end: string | null }[]).map((r) => ({
        id: r.id, airDate: r.air_date, airTime: r.air_time, airEnd: r.air_end,
      })),
      files: { script: fileDto("script"), tape: tape && { ...tape, qc } },
      reviews: (reviews.results as Record<string, unknown>[]).map((r) => ({
        round: r.round, slot: r.slot, result: r.result, reviewer: r.reviewer, reviewerName: r.reviewer_name, comment: r.comment, reviewedAt: r.reviewed_at,
      })),
    },
    conflicts,
  });
});

// ---- Sửa nội dung phiếu ---------------------------------------------------------------------
forms.patch("/:id", requireRole(...UPLOAD_ROLES), async (c) => {
  const me = c.get("user");
  const f = await loadForm(c, c.req.param("id"));
  if (!f) return c.json({ error: "Không tìm thấy phiếu" }, 404);
  const scope = editScope(me, f);
  if (!scope) return c.json({ error: "Phiếu đã gửi duyệt hoặc bạn không có quyền sửa" }, 403);
  const b = await readJson(c);

  const next = {
    channelId: f.channel_id,
    programId: f.program_id,
    title: f.title,
    sapo: f.sapo,
    airDate: f.air_date,
    airTime: f.air_time,
    radioNo: f.radio_no,
    radioType: f.radio_type,
  };
  if (b.radioType !== undefined) {
    const t = str(b.radioType, 20);
    if (!RADIO_TYPE_LABEL[t]) return c.json({ error: "Thể loại radio không hợp lệ" }, 400);
    next.radioType = t;
  }
  if (b.channelId !== undefined) {
    const id = b.channelId === null ? null : Number(b.channelId);
    if (id !== null) {
      const ok = await c.env.DB.prepare("SELECT 1 FROM channels WHERE id = ? AND active = 1").bind(id).first();
      if (!ok) return c.json({ error: "Kênh sóng không hợp lệ" }, 400);
    }
    next.channelId = id;
  }
  if (b.programId !== undefined) {
    const id = b.programId === null ? null : Number(b.programId);
    if (id !== null) {
      const ok = await c.env.DB.prepare("SELECT 1 FROM programs WHERE id = ? AND active = 1").bind(id).first();
      if (!ok) return c.json({ error: "Chương trình không hợp lệ" }, 400);
    }
    next.programId = id;
  }
  if (b.title !== undefined) {
    const t = str(b.title, 400).replace(/\s+/g, " ");
    if (countWords(t) > 22) return c.json({ error: `Tiêu đề tối đa 22 từ (hiện ${countWords(t)} từ)` }, 400);
    next.title = t;
  }
  if (b.sapo !== undefined) next.sapo = str(b.sapo, 500);
  if (b.radioNo !== undefined) next.radioNo = str(b.radioNo, 50);
  if (b.airDate !== undefined) {
    if (b.airDate === null || b.airDate === "") next.airDate = null;
    else {
      const d = str(b.airDate, 10);
      if (!isValidDate(d)) return c.json({ error: "Ngày phát sóng không hợp lệ" }, 400);
      if (d !== f.air_date && d < todayVN() && !me.roles.includes("admin")) return c.json({ error: "Không chọn ngày trong quá khứ" }, 400);
      next.airDate = d;
    }
  }
  if (b.airTime !== undefined) {
    if (b.airTime === null || b.airTime === "") next.airTime = null;
    else {
      const t = str(b.airTime, 5);
      if (!isValidTime(t)) return c.json({ error: "Giờ bắt đầu không hợp lệ (HH:MM)" }, 400);
      next.airTime = t;
    }
  }

  if (scope === "broadcast" && (next.programId !== f.program_id || next.title !== f.title || next.sapo !== f.sapo)) {
    return c.json({ error: "Kịch bản đã được duyệt: không đổi được chương trình, tiêu đề, giới thiệu. Cần sửa thì nhờ admin mở lại phiếu." }, 403);
  }

  // chương trình phải thuộc kênh đã chọn (kênh chưa phân chương trình nào thì cho chọn tự do)
  if (scope === "full" && next.programId && next.channelId && (next.programId !== f.program_id || next.channelId !== f.channel_id)) {
    const wrong = await c.env.DB.prepare(
      `SELECT 1 WHERE EXISTS (SELECT 1 FROM program_channels WHERE channel_id = ?1)
          AND NOT EXISTS (SELECT 1 FROM program_channels WHERE channel_id = ?1 AND program_id = ?2)`,
    )
      .bind(next.channelId, next.programId)
      .first();
    if (wrong) return c.json({ error: "Chương trình này không phát trên kênh đã chọn" }, 400);
  }

  // Thời lượng: trực tiếp thì tính từ giờ kết thúc nhập tay, thông thường thì theo file mp3
  let durationSec = f.duration_sec;
  if (next.radioType === "truc_tiep") {
    if (b.endTime === null || b.endTime === "") durationSec = null;
    else if (b.endTime !== undefined) {
      const t = str(b.endTime, 5);
      const end = t === "24:00" ? "00:00" : t;
      if (!isValidTime(end)) return c.json({ error: "Giờ kết thúc không hợp lệ (HH:MM)" }, 400);
      if (!next.airTime) return c.json({ error: "Nhập giờ bắt đầu trước khi nhập giờ kết thúc" }, 400);
      const minutes = (x: string) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3, 5));
      const span = (minutes(end) - minutes(next.airTime) + 1440) % 1440; // qua nửa đêm vẫn tính được
      if (span === 0 || span > 12 * 60) return c.json({ error: "Giờ kết thúc phải sau giờ bắt đầu (tối đa 12 tiếng)" }, 400);
      durationSec = span * 60;
    } else if (!isLive(f)) durationSec = null; // vừa đổi sang trực tiếp: bỏ thời lượng của mp3
  } else if (isLive(f)) {
    const tape = await c.env.DB.prepare("SELECT duration_sec FROM asset_files WHERE asset_seq = ? AND kind = 'tape' AND is_current = 1 AND status = 'ready'")
      .bind(f.seq)
      .first<{ duration_sec: number | null }>();
    durationSec = tape?.duration_sec ?? null;
  }

  const air = computeAir(next.airDate, next.airTime, durationSec);
  // Quy tắc 6(a): không cho lưu giờ làm trùng phiếu đang chiếm giờ
  let conflicts: Awaited<ReturnType<typeof findConflicts>> = [];
  if (next.channelId && air.start && air.end) {
    conflicts = await findConflicts(c.env.DB, next.channelId, air.start, air.end, f.seq);
    if (conflicts.length) {
      const timeChanged = next.channelId !== f.channel_id || air.start !== f.air_start || air.end !== f.air_end;
      if (timeChanged) {
        return c.json({ error: "Trùng giờ với phiếu khác cùng kênh, không thể lưu khung giờ này", conflicts }, 409);
      }
    }
  }

  if (next.channelId !== f.channel_id) {
    const { results: files } = await c.env.DB.prepare(
      "SELECT id, original_name, dropbox_path, uploaded_at FROM asset_files WHERE asset_seq = ? AND is_current = 1 AND status = 'ready'",
    )
      .bind(f.seq)
      .all<{ id: number; original_name: string; dropbox_path: string; uploaded_at: string }>();
    if (files.length) {
      const ch = await c.env.DB.prepare("SELECT code FROM channels WHERE id = ?").bind(next.channelId).first<{ code: string }>();
      if (!ch) return c.json({ error: "Phiếu đã có file nên không được bỏ trống kênh sóng" }, 400);
      for (const file of files) {
        const name = suffixedName(file.original_name, ch.code, file.uploaded_at);
        const path = `${file.dropbox_path.slice(0, file.dropbox_path.lastIndexOf("/"))}/${name}`;
        if (path.toLowerCase() === file.dropbox_path.toLowerCase()) continue;
        const moved = await dropbox.move(c.env, file.dropbox_path, path);
        // ghi ngay từng file để CSDL luôn khớp Dropbox nếu file sau bị lỗi
        const stored = moved.metadata.path_display || path;
        await c.env.DB.prepare("UPDATE asset_files SET dropbox_path = ?, file_name = ? WHERE id = ?").bind(stored, stored.slice(stored.lastIndexOf("/") + 1), file.id).run();
      }
    }
  }

  const now = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE asset_forms SET channel_id = ?, program_id = ?, title = ?, sapo = ?, air_date = ?, air_time = ?,
              air_start = ?, air_end = ?, duration_sec = ?, radio_no = ?, radio_type = ?, updated_by = ?, updated_at = ? WHERE seq = ?`,
    ).bind(next.channelId, next.programId, next.title, next.sapo, next.airDate, next.airTime, air.start, air.end, durationSec, next.radioNo, next.radioType, me.username, now, f.seq),
    auditStmt(c.env.DB, me.username, "form_update", "form", f.asset_form_id, { fields: Object.keys(b) }),
  ]);
  return c.json({ ok: true, airStart: air.start, airEnd: air.end, conflicts });
});

// ---- Mã Etere: chỉ MOD (hoặc admin) và không phải người tạo phiếu ---------------------------------
forms.patch("/:id/etere", requireRole("mod"), async (c) => {
  const me = c.get("user");
  const f = await loadForm(c, c.req.param("id"));
  if (!f) return c.json({ error: "Không tìm thấy phiếu" }, 404);
  if (f.created_by === me.username) return c.json({ error: "Người tạo phiếu không được nhập AssetForm ID và Title Etere" }, 403);
  if (!canEditEtere(me, f)) return c.json({ error: "Chỉ nhập được cho phiếu đã gửi duyệt và chưa hủy" }, 409);
  const b = await readJson(c);
  const assetId = str(b.etereAssetId, 100);
  const title = str(b.etereTitle, 300);
  await c.env.DB.batch([
    c.env.DB.prepare(SET_ETERE_SQL).bind(assetId, title, me.username, nowIso(), f.seq),
    auditStmt(c.env.DB, me.username, "form_etere", "form", f.asset_form_id, { assetId, title }),
  ]);
  return c.json({ ok: true });
});

// ---- Cấp ID Etere: đánh dấu phiếu chờ app đối tác cấp AssetForm ID (web lưu nháp trước khi gọi) ----------
forms.post("/:id/request-etere", requireRole(...UPLOAD_ROLES), async (c) => {
  const me = c.get("user");
  const f = await loadForm(c, c.req.param("id"));
  if (!f) return c.json({ error: "Không tìm thấy phiếu" }, 404);
  if (!canRequestEtere(me, f)) return c.json({ error: "Phiếu đã hủy hoặc bạn không phải người tạo phiếu" }, 403);
  if (f.etere_asset_id) return c.json({ error: "Phiếu đã có AssetForm ID, không cấp ID mới" }, 409);
  const missing = [!f.channel_id && "Kênh sóng", !f.program_id && "Tên chương trình", !f.title && "Tiêu đề"].filter(Boolean);
  if (missing.length) return c.json({ error: `Cần nhập trước khi cấp ID: ${missing.join(", ")}` }, 400);
  if (f.asset_form_status) return c.json({ ok: true });
  const [res] = await c.env.DB.batch([
    c.env.DB.prepare("UPDATE asset_forms SET asset_form_status = 1, updated_by = ?, updated_at = ? WHERE seq = ? AND etere_asset_id = ''").bind(
      me.username, nowIso(), f.seq,
    ),
    auditStmt(c.env.DB, me.username, "etere_request", "form", f.asset_form_id),
  ]);
  if ((res.meta.changes ?? 0) === 0) return c.json({ error: "Phiếu đã có AssetForm ID, không cấp ID mới" }, 409);
  return c.json({ ok: true });
});

// ---- Lịch phát lại: chỉ phiếu đã hoàn thành ----------------------------------------------------------
/** Đọc và kiểm tra ngày giờ phát lại; trả Response nếu không hợp lệ. */
async function rerunInput(c: Context<AppEnv>, rerunId: number) {
  const me = c.get("user");
  const f = await loadForm(c, c.req.param("id") ?? "");
  if (!f) return c.json({ error: "Không tìm thấy phiếu" }, 404);
  if (!canRerun(me, f)) return c.json({ error: "Chỉ người tạo đăng ký được lịch phát lại, khi phiếu đã hoàn thành" }, 403);
  if (!f.channel_id || !f.air_end || !f.duration_sec) return c.json({ error: "Phiếu chưa có đủ kênh và thời lượng" }, 409);
  const b = await readJson(c);
  const date = str(b.airDate, 10);
  const time = str(b.airTime, 5);
  if (!isValidDate(date)) return c.json({ error: "Chọn ngày phát lại" }, 400);
  if (!isValidTime(time)) return c.json({ error: "Chọn giờ phát sóng" }, 400);
  if (date < todayVN() && !me.roles.includes("admin")) return c.json({ error: "Không chọn ngày trong quá khứ" }, 400);
  const start = `${date} ${time}:00`;
  if (start < f.air_end) return c.json({ error: "Giờ phát lại phải sau khi lượt phát đầu tiên kết thúc" }, 400);
  const end = addSeconds(start, f.duration_sec);
  const conflicts = await findConflicts(c.env.DB, f.channel_id, start, end, f.seq, rerunId);
  if (conflicts.length) return rerunConflict(c, conflicts);
  return { f, date, time, start, end };
}

const rerunConflict = (c: Context<AppEnv>, conflicts: Awaited<ReturnType<typeof findConflicts>>) =>
  c.json({ error: `Trùng giờ cùng kênh với ${conflicts.map((x) => `${x.id}${x.rerun ? " (phát lại)" : ""} ${x.airStart.slice(11, 16)}–${x.airEnd.slice(11, 16)}`).join(", ")}`, conflicts }, 409);

/** Điều kiện chống trùng ngay trong câu ghi (2 người đăng ký cùng lúc): ?1 = seq phiếu, ?2 = bắt đầu, ?3 = kết thúc, ?4 = id lượt đang sửa. */
const RERUN_FREE_SQL = `
  NOT EXISTS (SELECT 1 FROM asset_forms o, asset_forms me
    WHERE me.seq = ?1 AND o.channel_id = me.channel_id AND o.seq <> me.seq AND o.status IN ('cho_duyet_ps','dat_chuan','hoan_thanh')
      AND o.air_start < ?3 AND o.air_end > ?2)
  AND NOT EXISTS (SELECT 1 FROM reruns r JOIN asset_forms f ON f.seq = r.asset_seq JOIN asset_forms me ON me.seq = ?1
    WHERE f.channel_id = me.channel_id AND f.status <> 'huy' AND r.id <> ?4 AND r.air_start < ?3 AND ${RERUN_END_SQL} > ?2)`;

forms.post("/:id/reruns", requireRole(...UPLOAD_ROLES), async (c) => {
  const v = await rerunInput(c, 0);
  if (v instanceof Response) return v;
  const me = c.get("user");
  const now = nowIso();
  const res = await c.env.DB.prepare(
    `INSERT INTO reruns (asset_seq, air_date, air_time, air_start, created_by, created_at, updated_by, updated_at)
     SELECT ?1, ?5, ?6, ?2, ?7, ?8, ?7, ?8 WHERE ${RERUN_FREE_SQL}`,
  ).bind(v.f.seq, v.start, v.end, 0, v.date, v.time, me.username, now).run();
  if ((res.meta.changes ?? 0) === 0) return rerunConflict(c, await findConflicts(c.env.DB, v.f.channel_id!, v.start, v.end, v.f.seq, 0));
  await auditStmt(c.env.DB, me.username, "rerun_add", "form", v.f.asset_form_id, { airStart: v.start }).run();
  return c.json({ ok: true }, 201);
});

forms.patch("/:id/reruns/:rerunId", requireRole(...UPLOAD_ROLES), async (c) => {
  const rerunId = Number(c.req.param("rerunId")) || 0;
  const v = await rerunInput(c, rerunId);
  if (v instanceof Response) return v;
  const me = c.get("user");
  const own = await c.env.DB.prepare("SELECT 1 FROM reruns WHERE id = ? AND asset_seq = ?").bind(rerunId, v.f.seq).first();
  if (!own) return c.json({ error: "Không tìm thấy lịch phát lại" }, 404);
  const res = await c.env.DB.prepare(
    `UPDATE reruns SET air_date = ?5, air_time = ?6, air_start = ?2, updated_by = ?7, updated_at = ?8
      WHERE id = ?4 AND asset_seq = ?1 AND ${RERUN_FREE_SQL}`,
  ).bind(v.f.seq, v.start, v.end, rerunId, v.date, v.time, me.username, nowIso()).run();
  if ((res.meta.changes ?? 0) === 0) return rerunConflict(c, await findConflicts(c.env.DB, v.f.channel_id!, v.start, v.end, v.f.seq, rerunId));
  await auditStmt(c.env.DB, me.username, "rerun_update", "form", v.f.asset_form_id, { airStart: v.start }).run();
  return c.json({ ok: true });
});

forms.delete("/:id/reruns/:rerunId", requireRole(...UPLOAD_ROLES), async (c) => {
  const me = c.get("user");
  const f = await loadForm(c, c.req.param("id"));
  if (!f) return c.json({ error: "Không tìm thấy phiếu" }, 404);
  if (!canRerun(me, f)) return c.json({ error: "Chỉ người tạo xóa được lịch phát lại, khi phiếu đã hoàn thành" }, 403);
  const gone = await c.env.DB.prepare("DELETE FROM reruns WHERE id = ? AND asset_seq = ? RETURNING air_start")
    .bind(Number(c.req.param("rerunId")) || 0, f.seq)
    .first<{ air_start: string }>();
  if (!gone) return c.json({ error: "Không tìm thấy lịch phát lại" }, 404);
  await auditStmt(c.env.DB, me.username, "rerun_delete", "form", f.asset_form_id, { airStart: gone.air_start }).run();
  return c.json({ ok: true });
});

// ---- Gửi duyệt ---------------------------------------------------------------------------------
// Cùng một đường dẫn cho 2 lần gửi, máy chủ tự xác định theo trạng thái:
//   full      -> gửi duyệt nội dung (cần kịch bản, chưa cần mp3)
//   broadcast -> gửi duyệt phát sóng (kịch bản đã duyệt, cần mp3; giữ khung giờ từ lúc này)
// Phiếu trực tiếp không bắt buộc mp3, nhưng cần giờ kết thúc ở cả 2 lần gửi.
forms.post("/:id/submit", requireRole(...UPLOAD_ROLES), async (c) => {
  const me = c.get("user");
  const f = await loadForm(c, c.req.param("id"));
  if (!f) return c.json({ error: "Không tìm thấy phiếu" }, 404);
  const scope = editScope(me, f);
  if (!scope) return c.json({ error: "Phiếu đã gửi duyệt hoặc bạn không có quyền" }, 403);
  const content = scope === "full";

  const missing: string[] = [];
  if (!f.channel_id) missing.push("Kênh sóng");
  if (!f.program_id) missing.push("Tên chương trình");
  if (!f.title) missing.push("Tiêu đề");
  if (!f.sapo) missing.push("Giới thiệu ngắn");
  if (!f.air_date) missing.push("Ngày phát sóng");
  if (!f.air_time) missing.push("Giờ bắt đầu");
  if (isLive(f) && f.air_time && !f.duration_sec) missing.push("Giờ kết thúc");
  if (content) {
    if (!f.has_script) missing.push("File kịch bản");
  } else if (!isLive(f)) {
    if (!f.has_tape) missing.push("File tape (mp3)");
    else if (!f.duration_sec) missing.push("Thời lượng (chưa đọc được từ file mp3)");
  }
  if (missing.length) return c.json({ error: `Chưa đủ thông tin: ${missing.join(", ")}`, missing }, 400);

  if (content) {
    if (!(await hasContentApprover(c.env.DB, f.creator_ban ?? "", f.created_by))) {
      return c.json({ error: `Đơn vị "${f.creator_ban || "chưa khai báo"}" của người tạo chưa có Ban phụ trách để duyệt nội dung, liên hệ admin` }, 400);
    }
  } else {
    // file không đạt kỹ thuật thì không cho đi tiếp ra sóng (kể cả mp3 không bắt buộc của phiếu trực tiếp)
    const bad = await qcBlock(c.env.DB, f.seq);
    if (bad) return c.json({ error: bad }, 400);
    const lacking: string[] = [];
    if (!(await hasChannelReviewer(c.env.DB, "kiem_tra_ps", f.channel_id!, f.created_by))) lacking.push("người kiểm tra phát sóng");
    if (!(await hasChannelReviewer(c.env.DB, "duyet_ps", f.channel_id!, f.created_by))) lacking.push("người duyệt phát sóng");
    if (lacking.length) return c.json({ error: `Kênh ${f.channel_name} chưa được phân công ${lacking.join(" và ")}, liên hệ admin` }, 400);
  }

  const now = nowIso();
  const db = c.env.DB;
  const status = content ? "cho_duyet_nd" : "cho_duyet_ps";
  const audit = db
    .prepare(
      `INSERT INTO audit_log (at, username, action, entity, entity_id, detail_json)
         SELECT ?, ?, 'form_submit', 'form', f.asset_form_id, json_object('round', f.round, 'step', ?)
           FROM asset_forms f WHERE f.seq = ? AND f.status = ? AND f.submitted_at = ?`,
    )
    .bind(now, me.username, content ? "noi_dung" : "phat_song", f.seq, status, now);

  const res = content
    ? await db.batch([
        db
          .prepare(
            `UPDATE asset_forms SET status = 'cho_duyet_nd', round = round + 1, submitted_at = ?, updated_by = ?, updated_at = ?
              WHERE seq = ? AND (status = 'nhap' OR (status = 'tra_lai' AND content_approved = 0))`,
          )
          .bind(now, me.username, now, f.seq),
        db
          .prepare(
            `INSERT INTO reviews (asset_seq, round, slot)
               SELECT seq, round, 'noi_dung' FROM asset_forms WHERE seq = ? AND status = 'cho_duyet_nd' AND submitted_at = ?`,
          )
          .bind(f.seq, now),
        audit,
      ])
    : await db.batch([
        // chặn trùng giờ nguyên tử trong một câu UPDATE; bị trả lại ở bước phát sóng thì sang lần duyệt mới
        db
          .prepare(
            `UPDATE asset_forms SET status = 'cho_duyet_ps', submitted_at = ?, updated_by = ?, updated_at = ?,
                    round = round + EXISTS (SELECT 1 FROM reviews r WHERE r.asset_seq = asset_forms.seq AND r.round = asset_forms.round AND r.slot = 'kiem_tra_ps')
              WHERE seq = ? AND content_approved = 1 AND status IN ('da_duyet_nd','tra_lai')
                AND NOT EXISTS (
                  SELECT 1 FROM asset_forms o
                   WHERE o.channel_id = asset_forms.channel_id AND o.seq <> asset_forms.seq AND o.status IN ('cho_duyet_ps','dat_chuan','hoan_thanh')
                     AND o.air_start < asset_forms.air_end AND o.air_end > asset_forms.air_start)
                AND NOT EXISTS (
                  SELECT 1 FROM reruns r JOIN asset_forms f ON f.seq = r.asset_seq
                   WHERE f.channel_id = asset_forms.channel_id AND f.seq <> asset_forms.seq AND f.status <> 'huy'
                     AND r.air_start < asset_forms.air_end AND ${RERUN_END_SQL} > asset_forms.air_start)`,
          )
          .bind(now, me.username, now, f.seq),
        // lần duyệt mới: mang theo kết quả duyệt nội dung đã Đạt
        db
          .prepare(
            `INSERT OR IGNORE INTO reviews (asset_seq, round, slot, result, reviewer, comment, reviewed_at)
               SELECT r.asset_seq, f.round, r.slot, r.result, r.reviewer, r.comment, r.reviewed_at
                 FROM reviews r JOIN asset_forms f ON f.seq = r.asset_seq
                WHERE f.seq = ? AND f.status = 'cho_duyet_ps' AND f.submitted_at = ? AND r.round = f.round - 1 AND r.slot = 'noi_dung' AND r.result = 'dat'`,
          )
          .bind(f.seq, now),
        db
          .prepare(
            `INSERT INTO reviews (asset_seq, round, slot)
               SELECT f.seq, f.round, s.slot FROM asset_forms f, (SELECT 'kiem_tra_ps' AS slot UNION ALL SELECT 'duyet_ps') s
                WHERE f.seq = ? AND f.status = 'cho_duyet_ps' AND f.submitted_at = ?`,
          )
          .bind(f.seq, now),
        audit,
      ]);
  if ((res[0].meta.changes ?? 0) === 0) {
    if (!content) {
      const conflicts = await findConflicts(db, f.channel_id!, f.air_start!, f.air_end!, f.seq);
      if (conflicts.length) return c.json({ error: "Trùng giờ với phiếu khác cùng kênh, không thể gửi duyệt", conflicts }, 409);
    }
    return c.json({ error: "Phiếu không còn ở trạng thái có thể gửi duyệt" }, 409);
  }
  return c.json({ ok: true, status });
});

// ---- Hủy phiếu (không xóa, ID không tái sử dụng) -------------------------------------------------
forms.post("/:id/cancel", requireRole(...UPLOAD_ROLES), async (c) => {
  const me = c.get("user");
  const f = await loadForm(c, c.req.param("id"));
  if (!f) return c.json({ error: "Không tìm thấy phiếu" }, 404);
  if (!canEdit(me, f)) return c.json({ error: "Không hủy được phiếu đang chờ duyệt, đã hoàn thành hoặc của người khác" }, 403);
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE asset_forms SET status = 'huy', asset_form_status = 0, updated_by = ?, updated_at = ? WHERE seq = ? AND status IN ('nhap','tra_lai','da_duyet_nd')").bind(me.username, nowIso(), f.seq),
    auditStmt(c.env.DB, me.username, "form_cancel", "form", f.asset_form_id),
  ]);
  return c.json({ ok: true });
});
