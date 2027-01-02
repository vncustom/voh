// Kéo dữ liệu từ Cloudflare (API /api/sync/v1) về SQLite của máy dự phòng. Cloud là bản gốc.
// Lần đầu (hoặc bị tụt quá xa) tải lại toàn bộ; sau đó chỉ tải phần thay đổi. Mỗi đợt ghi trong một transaction,
// nên web local không bao giờ thấy dữ liệu nửa vời. Trigger change_log của SQLite ghi lại những gì vừa đổi để đẩy
// tiếp sang SQL Server.
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { SYNC_TABLES } from "../src/worker/lib/sync-tables";
import { columnsOf, ensureState, getState, isBackup, setState } from "./tables";

type Row = Record<string, SQLInputValue>;
interface Change {
  table: string;
  rows: Row[];
  deleted: SQLInputValue[][];
}

export const CURSOR = "cloud_cursor";
export const FULL = "need_full"; // "1" = lượt sau tải lại toàn bộ (vừa trả dữ liệu về)
const MARK = "cloud_mark"; // thời điểm của thay đổi tại con trỏ, để nhận ra cloud đã bị khôi phục
const PAGE: Record<string, number> = { asset_files: 50 }; // mỗi file mp3 kèm khoảng 11 KB sóng âm

class Resync extends Error {}
class Paused extends Error {} // vừa chuyển sang Dự phòng trong lúc đang kéo

export interface PullOptions {
  db: DatabaseSync;
  url: string; // địa chỉ bản chính, vd https://dkps-audio.xxx.workers.dev
  key: string; // SYNC_KEY
  fetch?: typeof fetch;
}

export function createPull(o: PullOptions) {
  const { db } = o;
  ensureState(db);
  const doFetch = o.fetch ?? fetch;
  const warned = new Set<string>();

  async function get<T>(path: string, timeoutMs = 30_000): Promise<T> {
    const res = await doFetch(`${o.url}/api/sync/v1${path}`, {
      headers: { Authorization: `Bearer ${o.key}` },
      redirect: "error", // không mang khóa sang địa chỉ khác
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 409) throw new Resync();
    if (res.status === 401) throw new Error("Cloud từ chối SYNC_KEY (sai khóa)");
    if (res.status === 404) throw new Error("Cloud chưa bật đồng bộ (chưa đặt secret SYNC_KEY hoặc chưa triển khai bản mới)");
    if (!res.ok) throw new Error(`Cloud trả lỗi ${res.status}`);
    return (await res.json()) as T;
  }

  const writable = (table: string) => columnsOf(db, table).filter((c) => !c.generated).map((c) => c.name);

  function upsert(table: string, rows: Row[]) {
    if (!rows.length) return;
    const known = writable(table);
    const cols = known.filter((c) => c in rows[0]);
    const unknown = Object.keys(rows[0]).filter((c) => !columnsOf(db, table).some((x) => x.name === c));
    if (unknown.length && !warned.has(table)) {
      warned.add(table);
      console.warn(`Đồng bộ: cloud có cột mới ở ${table} (${unknown.join(", ")}), hãy cập nhật bản dự phòng`);
    }
    // REPLACE: cloud là bản gốc, dòng local trùng khóa phụ (vd đổi tên chương trình) là dòng cũ
    const stmt = db.prepare(`INSERT OR REPLACE INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`);
    for (const row of rows) stmt.run(...cols.map((c) => row[c]));
  }

  /** Không có await bên trong: app không chen được vào giữa transaction. Tắt khóa ngoại vì các dòng về không theo thứ tự cha con. */
  function write(fn: () => void) {
    if (isBackup(db)) throw new Paused(); // dữ liệu làm tại đây không bao giờ bị cloud ghi đè
    db.exec("PRAGMA foreign_keys = OFF");
    try {
      db.exec("BEGIN IMMEDIATE");
      try {
        fn();
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    } finally {
      db.exec("PRAGMA foreign_keys = ON");
    }
  }

  async function snapshot(): Promise<number> {
    // lấy số thay đổi TRƯỚC khi tải: những gì đổi trong lúc tải sẽ được tải lại ở bước changes
    const { head, mark, sequences } = await get<{ head: number; mark: string; sequences: Record<string, number> }>("/head");
    const data = new Map<string, Row[]>();
    for (const table of Object.keys(SYNC_TABLES)) {
      const rows: Row[] = [];
      let after = 0;
      for (;;) {
        const page = await get<{ rows: Row[]; next: number; more: boolean }>(`/snapshot?table=${table}&after=${after}&limit=${PAGE[table] ?? 300}`);
        rows.push(...page.rows);
        if (!page.more) break;
        after = page.next;
      }
      data.set(table, rows);
    }
    write(() => {
      for (const [table, rows] of data) {
        db.exec(`DELETE FROM ${table}`);
        upsert(table, rows);
      }
      // giữ bộ đếm số phiếu, số file... như cloud (dùng khi chuyển sang chế độ dự phòng)
      for (const [table, seq] of Object.entries(sequences)) {
        if (!Object.hasOwn(SYNC_TABLES, table)) continue;
        db.prepare("DELETE FROM sqlite_sequence WHERE name = ?").run(table);
        db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)").run(table, seq);
      }
      setState(db, CURSOR, String(head));
      setState(db, MARK, mark);
      setState(db, FULL, "0");
    });
    return [...data.values()].reduce((n, rows) => n + rows.length, 0);
  }

  // tải hết phần thay đổi rồi mới ghi một lần: đứt mạng giữa chừng thì local giữ nguyên bản cũ, không bị nửa mới nửa cũ
  async function changes(): Promise<number> {
    type Page = { changes: Change[]; next: number; mark: string; more: boolean };
    const pages: Page[] = [];
    let since = Number(getState(db, CURSOR));
    let mark = getState(db, MARK) ?? "";
    for (;;) {
      const page = await get<Page>(`/changes?since=${since}&mark=${encodeURIComponent(mark)}&limit=100`);
      if (page.next === since) break;
      pages.push(page);
      ({ next: since, mark } = page);
      if (!page.more) break;
    }
    if (!pages.length) return 0;
    let total = 0;
    write(() => {
      for (const page of pages) {
        // xóa trước rồi mới ghi, để dòng mới không đụng khóa phụ của dòng vừa bị xóa
        for (const c of page.changes) {
          const pk = SYNC_TABLES[c.table];
          if (!pk) continue;
          const del = db.prepare(`DELETE FROM ${c.table} WHERE ${pk.map((k) => `${k} = ?`).join(" AND ")}`);
          for (const key of c.deleted) del.run(...key);
          total += c.deleted.length;
        }
        for (const c of page.changes) {
          if (!SYNC_TABLES[c.table]) continue;
          upsert(c.table, c.rows);
          total += c.rows.length;
        }
      }
      setState(db, CURSOR, String(since));
      setState(db, MARK, mark);
    });
    return total;
  }

  async function run(): Promise<{ full: boolean; rows: number }> {
    if (getState(db, CURSOR) !== null && getState(db, FULL) !== "1") {
      try {
        return { full: false, rows: await changes() };
      } catch (e) {
        if (!(e instanceof Resync)) throw e;
        console.warn("Đồng bộ: đã tụt quá xa so với cloud, tải lại toàn bộ");
      }
    }
    const rows = await snapshot();
    return { full: true, rows: rows + (await changes()) };
  }

  /** Một lượt đồng bộ. Trả về số dòng đã ghi, full = vừa tải lại toàn bộ. Đang Dự phòng thì không làm gì. */
  async function once(): Promise<{ full: boolean; rows: number }> {
    const nothing = { full: false, rows: 0 };
    if (isBackup(db)) return nothing;
    try {
      return await run();
    } catch (e) {
      if (e instanceof Paused) return nothing;
      throw e;
    }
  }

  // vòng đồng bộ và lúc trả về có thể gọi cùng lúc: dùng chung một lượt
  let running: ReturnType<typeof once> | null = null;
  const pull = () => (running ??= once().finally(() => (running = null)));

  /** Chỉ hỏi xem cloud còn gọi được không (dùng lúc Dự phòng). */
  const ping = async () => void (await get("/head", 8_000));

  return Object.assign(pull, { ping });
}
