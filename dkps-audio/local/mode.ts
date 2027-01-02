// Chế độ của bản dự phòng, lưu trong SQLite nên khởi động lại vẫn giữ nguyên.
//   cho      : kéo dữ liệu từ cloud, web chỉ xem.
//   du_phong : ngừng kéo, cho tạo phiếu / upload / duyệt tại đây; ghi lại mọi dòng đã đổi để đưa về cloud (return.ts).
import type { DatabaseSync } from "node:sqlite";
import { SYNC_TABLES } from "../src/worker/lib/sync-tables";
import { CURSOR, FULL } from "./pull";
import { ensureState, getState, isBackup, setState } from "./tables";

export type Mode = "cho" | "du_phong";
export const ID_GAP = 1000; // số phiếu, số file... cấp khi dự phòng cách số mới nhất của cloud một khoảng
// bản chụp lúc chuyển sang Dự phòng, để khi trả về biết tại đài đã đổi gì và cloud đã đổi gì
const BASE_TABLES = ["asset_forms", "asset_files", "reviews", "reruns", "programs", "program_channels"];

/** Lỗi do người dùng bấm lúc chưa được phép; thông báo hiện thẳng lên giao diện. */
export class ModeError extends Error {}

export function createMode(db: DatabaseSync) {
  ensureState(db);
  // change_log bị xóa dần khi đẩy sang SQL Server, nên những gì đổi lúc dự phòng được chép riêng ở đây
  db.exec(`
    CREATE TABLE IF NOT EXISTS backup_changes (tbl TEXT NOT NULL, k TEXT NOT NULL, PRIMARY KEY (tbl, k));
    CREATE TABLE IF NOT EXISTS return_sent (seq INTEGER NOT NULL, bundle TEXT NOT NULL, PRIMARY KEY (seq, bundle));
    CREATE TRIGGER IF NOT EXISTS trg_local_backup AFTER INSERT ON change_log
    WHEN (SELECT value FROM local_state WHERE name = 'mode') = 'du_phong' BEGIN
      INSERT OR IGNORE INTO backup_changes (tbl, k) VALUES (NEW.tbl, NEW.k);
    END;
  `);
  for (const t of BASE_TABLES) db.exec(`CREATE TABLE IF NOT EXISTS base_${t} AS SELECT * FROM ${t} WHERE 0`);

  const current = (): Mode => (isBackup(db) ? "du_phong" : "cho");
  const changes = () => Number(db.prepare("SELECT COUNT(*) AS n FROM backup_changes").get()!.n);

  function transaction(fn: () => void) {
    db.exec("BEGIN IMMEDIATE");
    try {
      fn();
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }

  const setSequence = (table: string, seq: number | null) => {
    db.prepare("DELETE FROM sqlite_sequence WHERE name = ?").run(table);
    if (seq !== null) db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)").run(table, seq);
  };

  /** Nhảy số mọi bảng tự đánh số; trả về số cũ để hoàn lại nếu quay về mà chưa làm gì. */
  function jumpSequences(): Record<string, number | null> {
    const before: Record<string, number | null> = {};
    const numbered = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE '%AUTOINCREMENT%'").all();
    for (const table of numbered.map((r) => String(r.name)).filter((n) => Object.hasOwn(SYNC_TABLES, n))) {
      const row = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = ?").get(table);
      const max = Number(db.prepare(`SELECT COALESCE(MAX(rowid), 0) AS n FROM ${table}`).get()!.n);
      before[table] = row ? Number(row.seq) : null;
      setSequence(table, Math.max(Number(row?.seq ?? 0), max) + ID_GAP);
    }
    return before;
  }

  return {
    current,
    info: () => ({
      mode: current(),
      since: isBackup(db) ? (getState(db, "mode_since") ?? "") : "",
      by: isBackup(db) ? (getState(db, "mode_by") ?? "") : "",
      changes: changes(),
    }),

    start(username: string): void {
      if (isBackup(db)) return;
      if (getState(db, CURSOR) === null) throw new ModeError("Chưa đồng bộ được lần nào từ Cloudflare nên chưa có dữ liệu để dự phòng");
      transaction(() => {
        db.exec("DELETE FROM backup_changes; DELETE FROM return_sent");
        for (const t of BASE_TABLES) db.exec(`DROP TABLE base_${t}; CREATE TABLE base_${t} AS SELECT * FROM ${t}`);
        setState(db, "seq_before", JSON.stringify(jumpSequences()));
        const since = new Date().toISOString();
        setState(db, "mode_since", since);
        setState(db, "base_at", since); // bản chụp thuộc đúng phiên này (return.ts kiểm tra)
        setState(db, "mode_by", username);
        setState(db, "mode", "du_phong");
      });
      console.log(`CHUYỂN SANG DỰ PHÒNG (${username})`);
    },

    /** Dữ liệu đã đưa hết về cloud (return.ts): quay lại chế độ chờ và tải lại toàn bộ, vì cloud là bản gốc. */
    finish(username: string): void {
      transaction(() => {
        db.exec("DELETE FROM backup_changes");
        for (const t of BASE_TABLES) db.exec(`DELETE FROM base_${t}`);
        setState(db, FULL, "1");
        setState(db, "mode", "cho");
      });
      console.log(`ĐÃ TRẢ VỀ Cloudflare, về chế độ chờ (${username})`);
    },

    /** Về chế độ chờ: chỉ khi chưa đổi gì, vì kéo từ cloud sẽ làm mất những gì làm tại đây. */
    stop(username: string): void {
      if (!isBackup(db)) return;
      if (changes()) {
        throw new ModeError(`Đã có ${changes()} dòng dữ liệu làm trong lúc dự phòng chưa đưa về Cloudflare nên chưa về chế độ chờ được`);
      }
      transaction(() => {
        const before = JSON.parse(getState(db, "seq_before") ?? "{}") as Record<string, number | null>;
        for (const [table, seq] of Object.entries(before)) setSequence(table, seq);
        setState(db, "mode", "cho");
      });
      console.log(`Về chế độ chờ (${username})`);
    },
  };
}

export type ModeControl = ReturnType<typeof createMode>;
