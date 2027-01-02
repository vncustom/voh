// Nhận dữ liệu làm trong lúc dự phòng (local/return.ts). Nằm dưới /api/sync/v1 nên đã được kiểm tra SYNC_KEY.
// Chỉ ghi được dữ liệu của quy trình phiếu (phiếu, file, kết quả duyệt, phát lại), chương trình mới và nhật ký:
// không đụng được người dùng, quyền, kênh, khung phát sóng.
//
// Mỗi phiếu được so ba bản, tính cả file, kết quả duyệt và lịch phát lại của nó:
//   base  = lúc chuyển sang Dự phòng      local = tại đài bây giờ      cloud = trên bản này bây giờ
// Cloud chưa ai sửa (cloud = base) thì ghi bản tại đài. Cả hai cùng sửa khác nhau là xung đột: người trực chọn.
// Riêng file gắn với file thật trên Dropbox nên còn được gộp theo loại (mergeFiles).
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { findConflicts } from "../lib/forms";
import { SYNC_TABLES } from "../lib/sync-tables";
import { acquireLock, releaseLock, renewLock } from "../lib/write-lock";
import { auditStmt } from "../middleware";

export const syncReturn = new Hono<AppEnv>();

type Row = Record<string, unknown>;
export interface Bundle {
  form: Row | null;
  files: Row[];
  reviews: Row[];
  reruns: Row[];
}
interface Choice {
  take: "local" | "cloud";
  seen: string; // bản cloud mà người chọn đã nhìn thấy; đổi nữa thì phải chọn lại
}

const CHILDREN = [
  ["files", "asset_files"],
  ["reviews", "reviews"],
  ["reruns", "reruns"],
] as const;
// trình duyệt tự tính khi có người mở file: không coi là sửa đổi, và không để giá trị rỗng đè giá trị đã có
const DERIVED = new Set(["peaks", "qc_status", "qc_json"]);

const keyOf = (table: string, row: Row) => JSON.stringify(SYNC_TABLES[table].map((k) => row[k]));

/** Chuỗi so sánh được của một bộ phiếu, chỉ gồm các cột trong `cols`, bỏ cột tính tự động. */
function canonical(b: Bundle, cols: Record<string, string[]>): string {
  const pick = (table: string, rows: Row[]) =>
    rows
      .map((r) => [keyOf(table, r), ...(cols[table] ?? []).map((c) => r[c] ?? null)])
      .sort((x, y) => String(x[0]).localeCompare(String(y[0])));
  return JSON.stringify([pick("asset_forms", b.form ? [b.form] : []), ...CHILDREN.map(([part, table]) => pick(table, b[part]))]);
}

function columnsIn(...bundles: Bundle[]): Record<string, string[]> {
  const cols = (rows: (Row | null)[]) => [...new Set(rows.flatMap((r) => (r ? Object.keys(r) : [])))].filter((c) => !DERIVED.has(c)).sort();
  return {
    asset_forms: cols(bundles.map((b) => b.form)),
    ...Object.fromEntries(CHILDREN.map(([part, table]) => [table, cols(bundles.flatMap((b) => b[part]))])),
  };
}

async function sha256(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function cloudBundle(db: D1Database, seq: number): Promise<Bundle> {
  const [form, files, reviews, reruns] = await db.batch<Row>([
    db.prepare("SELECT * FROM asset_forms WHERE seq = ?").bind(seq),
    db.prepare("SELECT * FROM asset_files WHERE asset_seq = ?").bind(seq),
    db.prepare("SELECT * FROM reviews WHERE asset_seq = ?").bind(seq),
    db.prepare("SELECT * FROM reruns WHERE asset_seq = ?").bind(seq),
  ]);
  const row = form.results[0] ?? null;
  if (row) delete row.asset_form_id; // cột tính sẵn
  return { form: row, files: files.results, reviews: reviews.results, reruns: reruns.results };
}

/**
 * Dòng file trỏ tới file thật trên Dropbox, nên không được ghi lại dòng cloud đã xóa hay đường dẫn cloud đã đổi:
 * loại file nào tại đài không đụng thì theo cloud; loại tại đài đã đổi thì theo tại đài, trừ các dòng cũ mà cloud đã
 * xóa (bỏ) hoặc đổi tên (lấy tên mới).
 */
function mergeFiles(base: Row[], local: Row[], cloud: Row[], cols: string[]): Row[] {
  const sig = (rows: Row[]) => rows.map((r) => JSON.stringify(cols.map((c) => r[c] ?? null))).sort().join();
  return [...new Set([...base, ...local, ...cloud].map((r) => r.kind))].flatMap((kind) => {
    const of = (rows: Row[]) => rows.filter((r) => r.kind === kind);
    const [was, here, there] = [of(base), of(local), of(cloud)];
    if (sig(here) === sig(was)) {
      return there.map((r) => {
        const mine = here.find((x) => x.id === r.id);
        const filled = [...DERIVED].filter((d) => !r[d] && mine?.[d]).map((d) => [d, mine![d]]);
        return { ...r, ...Object.fromEntries(filled) };
      });
    }
    return here.flatMap((r) => {
      const old = was.find((x) => x.id === r.id);
      if (!old || old.dropbox_path !== r.dropbox_path) return [r]; // file mới hoặc đã đổi tên tại đài
      const now = there.find((x) => x.id === r.id);
      return now ? [{ ...r, dropbox_path: now.dropbox_path, file_name: now.file_name }] : [];
    });
  });
}

/** Ghi nhiều dòng bằng một câu; đã có thì cập nhật. Tên cột phải là tên thường vì được ghép vào câu SQL. */
function upsert(db: D1Database, table: string, rows: Row[]): D1PreparedStatement {
  const cols = Object.keys(rows[0]);
  if (!cols.every((c) => /^[a-z_][a-z0-9_]*$/.test(c))) throw new Error("tên cột không hợp lệ");
  const pk = SYNC_TABLES[table];
  const set = cols
    .filter((c) => !pk.includes(c))
    .map((c) => (DERIVED.has(c) ? `${c} = CASE WHEN excluded.${c} <> '' THEN excluded.${c} ELSE ${table}.${c} END` : `${c} = excluded.${c}`));
  return db
    .prepare(
      `INSERT INTO ${table} (${cols.join(", ")}) SELECT ${cols.map((c) => `json_extract(value, '$.${c}')`).join(", ")} FROM json_each(?) WHERE true
         ON CONFLICT(${pk.join(", ")}) DO UPDATE SET ${set.join(", ")}`,
    )
    .bind(JSON.stringify(rows));
}

/** Làm cho phiếu trên cloud giống hệt bản tại đài (một transaction). */
async function writeBundle(db: D1Database, seq: number, local: Bundle, cloud: Bundle) {
  const stmts: D1PreparedStatement[] = [];
  // xóa dòng thừa trước, để dòng mới không đụng khóa phụ (phiếu, loại file, số bản)
  for (const [part, table] of CHILDREN) {
    const keep = new Set(local[part].map((r) => keyOf(table, r)));
    const pk = SYNC_TABLES[table];
    for (const row of cloud[part].filter((r) => !keep.has(keyOf(table, r)))) {
      stmts.push(db.prepare(`DELETE FROM ${table} WHERE ${pk.map((k) => `${k} = ?`).join(" AND ")}`).bind(...pk.map((k) => row[k])));
    }
  }
  stmts.push(upsert(db, "asset_forms", [{ ...local.form!, seq }]));
  for (const [part, table] of CHILDREN) {
    if (local[part].length) stmts.push(upsert(db, table, local[part].map((r) => ({ ...r, asset_seq: seq }))));
  }
  await db.batch(stmts);
}

/** Số của file / lượt phát lại tại đài đã bị phiếu khác trên cloud dùng (cloud làm thêm quá nhiều). */
async function idTaken(db: D1Database, seq: number, local: Bundle) {
  for (const [part, table] of [CHILDREN[0], CHILDREN[2]]) {
    if (!local[part].length) continue;
    const ids = JSON.stringify(local[part].map((r) => r.id));
    const row = await db.prepare(`SELECT 1 FROM ${table} WHERE id IN (SELECT value FROM json_each(?)) AND asset_seq <> ?`).bind(ids, seq).first();
    if (row) return true;
  }
  return false;
}

/** Giữ bản cloud nhưng tại đài đã đổi tên file trên Dropbox: đường dẫn phải theo nơi file đang nằm thật. */
function movedFiles(db: D1Database, base: Bundle, local: Bundle, cloud: Bundle): D1PreparedStatement[] {
  const pathIn = (b: Bundle) => new Map(b.files.map((f) => [f.id, f.dropbox_path]));
  const before = pathIn(base);
  const here = pathIn(local);
  return cloud.files
    .filter((f) => before.get(f.id) === f.dropbox_path && here.has(f.id) && here.get(f.id) !== f.dropbox_path)
    .map((f) => {
      const now = local.files.find((x) => x.id === f.id)!;
      return db.prepare("UPDATE asset_files SET dropbox_path = ?, file_name = ? WHERE id = ?").bind(now.dropbox_path, now.file_name, f.id);
    });
}

const holderOf = (body: { holder?: unknown }) => String(body.holder ?? "").slice(0, 100);

syncReturn.post("/lock", async (c) => {
  const holder = holderOf((await c.req.json().catch(() => ({}))) as { holder?: unknown });
  if (!holder) return c.json({ error: "thiếu holder" }, 400);
  if (!(await acquireLock(c.env.DB, holder))) return c.json({ error: "locked" }, 423);
  return c.json({ ok: true });
});

syncReturn.post("/unlock", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { holder?: string; by?: string; summary?: unknown };
  if (body.summary) await auditStmt(c.env.DB, String(body.by ?? "").slice(0, 100), "backup_return", "storage", "", body.summary).run();
  await releaseLock(c.env.DB, holderOf(body));
  return c.json({ ok: true });
});

// mọi lệnh ghi bên dưới đều cần đang giữ khóa
syncReturn.use("*", async (c, next) => {
  const holder = c.req.header("X-Lock-Holder") ?? "";
  if (!(await renewLock(c.env.DB, holder))) return c.json({ error: "lock lost" }, 423);
  await next();
});

// Chương trình thêm lúc dự phòng. Trả về map: số tại đài -> số trên cloud (khi khác nhau).
syncReturn.post("/programs", async (c) => {
  const { programs = [], links = [], dryRun } = (await c.req.json()) as { programs?: Row[]; links?: Row[]; dryRun?: boolean };
  const db = c.env.DB;
  const map: Record<string, number> = {};
  for (const p of programs) {
    const same = await db.prepare("SELECT id FROM programs WHERE name = ? COLLATE NOCASE").bind(p.name).first<{ id: number }>();
    if (same) {
      if (same.id !== p.id) map[String(p.id)] = same.id;
      continue;
    }
    if (dryRun) continue;
    const taken = await db.prepare("SELECT 1 FROM programs WHERE id = ?").bind(p.id).first();
    const added = await db
      .prepare("INSERT INTO programs (id, name, group_name, active) VALUES (?,?,?,?) RETURNING id")
      .bind(taken ? null : p.id, p.name, p.group_name ?? "", p.active ?? 1)
      .first<{ id: number }>();
    if (added!.id !== p.id) map[String(p.id)] = added!.id;
  }
  return c.json({ map, links: links.length });
});

// Gắn chương trình vào kênh (sau khi đã đổi số theo map ở trên)
syncReturn.post("/links", async (c) => {
  const { links = [] } = (await c.req.json()) as { links?: Row[] };
  await c.env.DB.prepare(
    `INSERT OR IGNORE INTO program_channels (program_id, channel_id)
       SELECT json_extract(value, '$.program_id'), json_extract(value, '$.channel_id') FROM json_each(?)`,
  )
    .bind(JSON.stringify(links))
    .run();
  return c.json({ ok: true });
});

// Một phiếu mỗi lần gọi (gói Workers Free giới hạn số câu SQL)
syncReturn.post("/form", async (c) => {
  // sent = các bản của phiếu này mà máy đài đã gửi lên trong những lần trả về trước
  const { seq, base, local, sent = [], choice, dryRun } = (await c.req.json()) as {
    seq: number;
    base: Bundle;
    local: Bundle;
    sent?: Bundle[];
    choice?: Choice;
    dryRun?: boolean;
  };
  if (!Number.isInteger(seq) || !local?.form) return c.json({ error: "dữ liệu phiếu không hợp lệ" }, 400);
  const db = c.env.DB;
  const cloud = await cloudBundle(db, seq);
  const cols = columnsIn(base, local, ...sent);
  const merged = (from: Bundle, b: Bundle): Bundle => ({ ...b, files: mergeFiles(from.files, b.files, cloud.files, cols.asset_files) });
  const there = canonical(cloud, cols);
  const seen = await sha256(there);
  // lần trả về trước bị đứt giữa chừng: cloud đang giữ đúng thứ máy đài đã gửi thì đó là mốc so sánh mới, không phải cloud sửa
  const applied = [...sent].reverse().find((s) => canonical(merged(base, s), cols) === there);
  const ref = applied ?? base;
  const was = applied ? there : canonical(base, cols);
  const result = merged(ref, local);
  const here = canonical(result, cols);

  // chỉ khác phần tính tự động: bổ sung chỗ còn trống, không tính là sửa phiếu
  const onlyDerived = canonical(local, cols) === canonical(ref, cols);
  // số phiếu mới tại đài đã có phiếu khác trên cloud dùng (khác người tạo hoặc giờ tạo): không được ghi đè phiếu đó
  const sameForm = cloud.form?.created_at === local.form.created_at && cloud.form?.created_by === local.form.created_by;
  const numberTaken = (!base.form && cloud.form !== null && !sameForm) || (await idTaken(db, seq, local));
  const conflict = numberTaken || (!onlyDerived && there !== was && there !== here);
  const chosen = choice && choice.seen === seen ? choice.take : null;

  if (conflict && (!chosen || (chosen === "local" && numberTaken))) {
    return c.json({ state: "conflict", canTakeLocal: !numberTaken, cloud: cloud.form, seen });
  }
  if (dryRun) return c.json({ state: "ok" });

  if (chosen === "cloud") {
    const moved = movedFiles(db, ref, local, cloud);
    if (moved.length) await db.batch(moved);
    return c.json({ state: "kept_cloud" });
  }

  try {
    if (onlyDerived) {
      const known = new Set(cloud.files.map((f) => f.id));
      const files = local.files.filter((f) => known.has(f.id));
      if (files.length) await upsert(db, "asset_files", files.map((r) => ({ ...r, ...cloud.files.find((f) => f.id === r.id), peaks: r.peaks, qc_status: r.qc_status, qc_json: r.qc_json }))).run();
      return c.json({ state: "applied", overlaps: [] });
    }
    await writeBundle(db, seq, result, cloud);
  } catch (e) {
    console.error(e);
    // vd người tạo phiếu đã bị xóa trên cloud: báo lại để người trực quyết định, không làm hỏng các phiếu khác
    const message = String((e as Error).message ?? e).slice(0, 300);
    // lỗi ràng buộc dữ liệu thì gửi lại cũng vậy; lỗi khác (D1 trục trặc) thì máy đài giữ nguyên để trả lại sau
    return c.json({ state: "error", message, retry: !/constraint/i.test(message), seen });
  }

  // hai bên cùng xếp lịch trong lúc mất liên lạc thì có thể trùng giờ: ghi xong rồi báo để sửa
  const f = local.form as { channel_id: number | null; air_start: string | null; air_end: string | null; status: string };
  const occupying = ["cho_duyet_ps", "dat_chuan", "hoan_thanh"].includes(f.status);
  const overlaps = occupying && f.channel_id && f.air_start && f.air_end ? await findConflicts(db, f.channel_id, f.air_start, f.air_end, seq) : [];
  // chọn bản tại đài đè lên bản cloud đã sửa: gửi lại bản cũ để máy đài lưu vào file
  return c.json({ state: "applied", overlaps, replaced: conflict && cloud.form ? cloud : undefined });
});

// Nhật ký: chỉ thêm. Gửi lại lần nữa không bị nhân đôi; trùng số thì lấy số mới.
syncReturn.post("/audit", async (c) => {
  const { rows = [] } = (await c.req.json()) as { rows?: Row[] };
  const v = (name: string) => `json_extract(j.value, '$.${name}')`;
  const same = ["at", "username", "action", "entity", "entity_id", "detail_json"];
  await c.env.DB.prepare(
    `INSERT INTO audit_log (id, ${same.join(", ")})
       SELECT CASE WHEN EXISTS (SELECT 1 FROM audit_log a WHERE a.id = ${v("id")}) THEN NULL ELSE ${v("id")} END, ${same.map(v).join(", ")}
         FROM json_each(?) j
        WHERE NOT EXISTS (SELECT 1 FROM audit_log a WHERE ${same.map((n) => `a.${n} = ${v(n)}`).join(" AND ")})`,
  )
    .bind(JSON.stringify(rows))
    .run();
  return c.json({ ok: true });
});
