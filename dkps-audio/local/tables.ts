// Đọc cấu trúc bảng từ SQLite local (dùng chung cho kéo dữ liệu về và đẩy sang SQL Server).
import type { DatabaseSync } from "node:sqlite";

export interface Column {
  name: string;
  type: string; // kiểu khai báo trong SQLite: TEXT, INTEGER, REAL
  generated: boolean; // cột tính sẵn (vd asset_form_id): không ghi được vào SQLite
}

export function columnsOf(db: DatabaseSync, table: string): Column[] {
  return db
    .prepare(`PRAGMA table_xinfo(${table})`)
    .all()
    .filter((c) => c.hidden !== 1)
    .map((c) => ({ name: String(c.name), type: String(c.type).toUpperCase(), generated: c.hidden === 2 || c.hidden === 3 }));
}

/** Đang ở chế độ Dự phòng (xem mode.ts). */
export const isBackup = (db: DatabaseSync): boolean => getState(db, "mode") === "du_phong";

/** Giá trị trạng thái chỉ có ở máy dự phòng (con trỏ đồng bộ...). */
export function ensureState(db: DatabaseSync): void {
  db.exec("CREATE TABLE IF NOT EXISTS local_state (name TEXT PRIMARY KEY, value TEXT NOT NULL)");
}

export function getState(db: DatabaseSync, name: string): string | null {
  const row = db.prepare("SELECT value FROM local_state WHERE name = ?").get(name);
  return row ? String(row.value) : null;
}

export function setState(db: DatabaseSync, name: string, value: string): void {
  db.prepare("INSERT INTO local_state (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value").run(name, value);
}
