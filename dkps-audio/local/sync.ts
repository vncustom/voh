// Vòng đồng bộ chạy nền: cloud -> SQLite -> SQL Server. Lỗi ở đâu thì ghi nhận, lượt sau làm tiếp;
// không lỗi nào được làm dừng web.
import type { DatabaseSync } from "node:sqlite";
import { CURSOR } from "./pull";
import { ensureState, getState, isBackup, setState } from "./tables";

const SQL_RETRY_MS = 30_000;

interface Part {
  ok: boolean | null; // null = chưa chạy lần nào
  at: string; // lần thành công gần nhất
  error: string;
}

export interface SyncOptions {
  db: DatabaseSync;
  pull: (() => Promise<{ full: boolean; rows: number }>) & { ping: () => Promise<void> };
  mirror: { push(db: DatabaseSync): Promise<{ full: boolean; rows: number }>; reset(): Promise<void> } | null;
}

export function createSync({ db, pull, mirror }: SyncOptions) {
  ensureState(db);
  const cloud: Part = { ok: null, at: getState(db, "cloud_seen") ?? "", error: "" };
  const server: Part = { ok: null, at: "", error: "" };
  let sqlRetryAt = 0;

  function succeeded(part: Part, name: string) {
    if (part.ok === false) console.log(`${name}: đã kết nối lại`);
    Object.assign(part, { ok: true, at: new Date().toISOString(), error: "" });
  }

  function failed(part: Part, name: string, e: unknown) {
    const err = e as Error & { cause?: { message?: string } };
    const message = (err.cause?.message ? `${err.message}: ${err.cause.message}` : String(err.message ?? e)).slice(0, 400);
    if (part.ok !== false || part.error !== message) console.warn(`${name}: ${message}`);
    Object.assign(part, { ok: false, error: message });
  }

  const report = (what: string, r: { full: boolean; rows: number }) => {
    if (r.full) console.log(`${what}: chép toàn bộ ${r.rows} dòng`);
    else if (r.rows) console.log(`${what}: ${r.rows} dòng thay đổi`);
  };

  async function askCloud(what: () => Promise<void>) {
    try {
      await what();
      succeeded(cloud, "Cloud");
      setState(db, "cloud_seen", cloud.at); // để sau khi khởi động lại vẫn biết lần cuối liên lạc được
    } catch (e) {
      failed(cloud, "Cloud", e);
    }
  }

  async function pushSql() {
    if (!mirror) {
      db.prepare("DELETE FROM change_log").run(); // không có nơi nhận thì không giữ
      return;
    }
    // chưa từng có dữ liệu từ cloud thì không đè dữ liệu mẫu lên SQL Server
    if (getState(db, CURSOR) === null || Date.now() < sqlRetryAt) return;
    try {
      report("Local -> SQL Server", await mirror.push(db));
      succeeded(server, "SQL Server");
    } catch (e) {
      failed(server, "SQL Server", e);
      sqlRetryAt = Date.now() + SQL_RETRY_MS;
      await mirror.reset();
    }
  }

  async function cycle() {
    if (isBackup(db)) {
      await pushSql(); // đẩy trước: cloud đang chết thì hỏi thăm mất vài giây
      await askCloud(pull.ping);
    } else {
      await askCloud(async () => report("Cloud -> local", await pull()));
      await pushSql();
    }
  }

  return {
    cycle,
    status: () => ({
      cloud: { ...cloud },
      sql: mirror ? { ...server, pending: Number(db.prepare("SELECT COUNT(*) AS n FROM (SELECT DISTINCT tbl, k FROM change_log)").get()!.n) } : null,
    }),
    /** Chạy ngay rồi lặp lại; lượt sau chỉ bắt đầu khi lượt trước đã xong. */
    start(intervalMs: number) {
      const loop = () =>
        void cycle()
          .catch((e) => console.error(e))
          .finally(() => setTimeout(loop, intervalMs));
      loop();
    },
  };
}
