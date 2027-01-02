// Bản dự phòng chạy local: lớp giả lập D1 trên SQLite có sẵn của Node (node:sqlite), đủ phần src/worker đang dùng,
// và chạy cùng bộ migrations/ với D1.
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

type Row = Record<string, unknown>;

export interface Result {
  success: true;
  results: Row[];
  meta: { changes: number; last_row_id: number };
}

function toSql(v: unknown): SQLInputValue {
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (v === undefined) throw new TypeError("D1: không bind được giá trị undefined");
  return v as SQLInputValue;
}

class Statement {
  constructor(
    private readonly db: DatabaseSync,
    private readonly sql: string,
    private readonly params: SQLInputValue[] = [],
  ) {}

  bind(...values: unknown[]) {
    return new Statement(this.db, this.sql, values.map(toSql));
  }

  /** Chạy ngay (đồng bộ). meta.changes đúng cả với câu ghi có RETURNING. */
  execute(): Result {
    const stmt = this.db.prepare(this.sql);
    if (stmt.columns().length === 0) {
      const r = stmt.run(...this.params);
      return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    }
    const counter = this.db.prepare("SELECT total_changes() AS total, changes() AS changes, last_insert_rowid() AS id");
    const before = counter.get()!.total;
    const results = stmt.all(...this.params).map((r) => ({ ...r }) as Row);
    const after = counter.get()!;
    const wrote = after.total !== before;
    return { success: true, results, meta: { changes: wrote ? Number(after.changes) : 0, last_row_id: wrote ? Number(after.id) : 0 } };
  }

  async all() {
    return this.execute();
  }

  async run() {
    return this.execute();
  }

  async first(column?: string) {
    const row = this.execute().results[0];
    if (!row) return null;
    return column === undefined ? row : (row[column] ?? null);
  }
}

/** Đối tượng thay cho env.DB của Cloudflare. */
export function createD1(db: DatabaseSync): D1Database {
  const d1 = {
    prepare: (sql: string) => new Statement(db, sql),
    // như D1: cả lô là một transaction
    async batch(statements: Statement[]): Promise<Result[]> {
      db.exec("BEGIN IMMEDIATE");
      try {
        const results = statements.map((s) => s.execute());
        db.exec("COMMIT");
        return results;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
  return d1 as unknown as D1Database;
}

export function openDatabase(path: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON");
  return db;
}

/** Chạy các file migrations/ chưa áp dụng (cùng bảng d1_migrations như wrangler). Trả về tên các file vừa chạy. */
export function migrate(db: DatabaseSync, dir: string): string[] {
  db.exec(
    "CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)",
  );
  const done = new Set(db.prepare("SELECT name FROM d1_migrations").all().map((r) => r.name));
  const applied: string[] = [];
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    if (done.has(name)) continue;
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(readFileSync(join(dir, name), "utf8"));
      db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").run(name);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw new Error(`Migration ${name} lỗi: ${(e as Error).message}`);
    }
    applied.push(name);
  }
  return applied;
}
