// API cho bản dự phòng tại đài: kéo dữ liệu về (local/pull.ts, chỉ đọc) và trả dữ liệu làm lúc dự phòng (./sync-return.ts).
// Xác thực bằng khóa dài SYNC_KEY (secret), không dùng cookie. Chưa đặt khóa thì API coi như không tồn tại.
// Số câu SQL mỗi lần gọi phải nhỏ (gói Workers Free giới hạn 50).
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { safeEqual } from "../lib/crypto";
import { HIDDEN_COLUMNS, SYNC_TABLES } from "../lib/sync-tables";
import { syncReturn } from "./sync-return";

export const sync = new Hono<AppEnv>();

sync.use("*", async (c, next) => {
  const key = c.env.SYNC_KEY ?? "";
  if (key.length < 32) return c.json({ error: "not found" }, 404);
  const given = (c.req.header("Authorization") ?? "").replace(/^Bearer /, "");
  if (!(await safeEqual(given, key))) return c.json({ error: "unauthorized" }, 401);
  await next();
});

sync.route("/return", syncReturn);

const intParam = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return v !== undefined && Number.isInteger(n) && n >= 0 ? n : fallback;
};

const clean = (table: string, rows: Record<string, unknown>[]) => {
  const drop = ["_rowid", ...(HIDDEN_COLUMNS[table] ?? [])];
  for (const row of rows) for (const column of drop) delete row[column];
  return rows;
};

/** head = số thay đổi mới nhất từng cấp; oldest = dòng cũ nhất còn giữ. */
async function logRange(db: D1Database) {
  const r = await db
    .prepare(
      `SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'change_log'), 0) AS head,
              (SELECT MIN(seq) FROM change_log) AS oldest`,
    )
    .first<{ head: number; oldest: number | null }>();
  const head = r?.head ?? 0;
  return { head, oldest: r?.oldest ?? head + 1 };
}

/** Thời điểm của thay đổi số `seq` ("" nếu đã dọn). Cùng số mà khác thời điểm = D1 đã bị khôi phục và đánh số lại. */
async function markOf(db: D1Database, seq: number) {
  const r = await db.prepare("SELECT at FROM change_log WHERE seq = ?").bind(seq).first<{ at: string }>();
  return r?.at ?? "";
}

sync.get("/head", async (c) => {
  const { head } = await logRange(c.env.DB);
  const { results } = await c.env.DB.prepare("SELECT name, seq FROM sqlite_sequence").all<{ name: string; seq: number }>();
  const sequences = Object.fromEntries(results.filter((r) => r.name in SYNC_TABLES).map((r) => [r.name, r.seq]));
  return c.json({ head, mark: await markOf(c.env.DB, head), sequences });
});

// Lần đầu (hoặc bị tụt quá xa): tải cả bảng, chia trang theo rowid
sync.get("/snapshot", async (c) => {
  const table = c.req.query("table") ?? "";
  if (!Object.hasOwn(SYNC_TABLES, table)) return c.json({ error: "bảng không hợp lệ" }, 400);
  const limit = Math.min(Math.max(intParam(c.req.query("limit"), 100), 1), 500);
  const { results } = await c.env.DB.prepare(`SELECT rowid AS _rowid, * FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ?`)
    .bind(intParam(c.req.query("after"), 0), limit)
    .all<Record<string, unknown>>();
  const next = results.length ? Number(results[results.length - 1]._rowid) : 0;
  return c.json({ rows: clean(table, results), next, more: results.length === limit });
});

// Thay đổi sau số `since`: trả trạng thái hiện tại của các dòng đã đổi, và khóa của các dòng đã bị xóa
sync.get("/changes", async (c) => {
  const since = intParam(c.req.query("since"), 0);
  const limit = Math.min(Math.max(intParam(c.req.query("limit"), 100), 1), 500);
  const { head, oldest } = await logRange(c.env.DB);
  // đã dọn mất đoạn cần đọc, hoặc D1 được khôi phục về trước đó: bản dự phòng phải tải lại từ đầu
  if (since > head || since + 1 < oldest) return c.json({ error: "resync" }, 409);
  const seen = c.req.query("mark") ?? "";
  const now = seen ? await markOf(c.env.DB, since) : "";
  if (now && now !== seen) return c.json({ error: "resync" }, 409);

  const { results: log } = await c.env.DB.prepare("SELECT seq, tbl, k, at FROM change_log WHERE seq > ? ORDER BY seq LIMIT ?")
    .bind(since, limit)
    .all<{ seq: number; tbl: string; k: string; at: string }>();

  const wanted = new Map<string, Set<string>>(); // bảng -> khóa (JSON)
  for (const e of log) {
    if (!Object.hasOwn(SYNC_TABLES, e.tbl)) continue;
    let keys = wanted.get(e.tbl);
    if (!keys) wanted.set(e.tbl, (keys = new Set()));
    keys.add(JSON.stringify(JSON.parse(e.k)));
  }

  const changes: { table: string; rows: Record<string, unknown>[]; deleted: unknown[][] }[] = [];
  for (const [table, keys] of wanted) {
    const pk = SYNC_TABLES[table];
    const picked = pk.map((_, i) => `json_extract(value, '$[${i}]')`).join(", ");
    const { results } = await c.env.DB.prepare(`SELECT * FROM ${table} WHERE (${pk.join(", ")}) IN (SELECT ${picked} FROM json_each(?))`)
      .bind(`[${[...keys].join(",")}]`)
      .all<Record<string, unknown>>();
    const found = new Set(results.map((r) => JSON.stringify(pk.map((k) => r[k]))));
    const deleted = [...keys].filter((k) => !found.has(k)).map((k) => JSON.parse(k) as unknown[]);
    changes.push({ table, rows: clean(table, results), deleted });
  }

  const last = log.at(-1);
  const next = last?.seq ?? since;
  return c.json({ changes, next, mark: last?.at ?? seen, more: next < head && log.length === limit });
});
