// Chép dữ liệu từ SQLite local sang SQL Server, CHỈ trong schema [voh] (dbo.* là của app video, không đụng tới).
// Lần đẩy đầu sau khi khởi động chép lại toàn bộ; sau đó chỉ đẩy các dòng có trong change_log của SQLite.
// Một chiều: sửa tay trong SQL Server sẽ bị ghi đè.
import type { DatabaseSync } from "node:sqlite";
import { HIDDEN_COLUMNS, SYNC_TABLES } from "../src/worker/lib/sync-tables";
import { columnsOf, type Column } from "./tables";

export type Query = (text: string, params?: Record<string, string>) => Promise<Record<string, unknown>[]>;

export interface SqlSession {
  query: Query;
  transaction<T>(fn: (query: Query) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const SCHEMA = "voh";
const BINARY = "Latin1_General_100_BIN2"; // khóa chữ phân biệt hoa thường như SQLite
const CHUNK = 500;
const LOG_BATCH = 5000;

type Row = Record<string, unknown>;
type Log = { seq: number; tbl: string; k: string };

interface Table {
  name: string;
  keys: string[];
  columns: Column[];
}

const isInt = (c: Column) => c.type.includes("INT");
const isReal = (c: Column) => /REAL|FLOA|DOUB/.test(c.type);

function sqlType(table: Table, c: Column): string {
  if (isInt(c)) return "BIGINT";
  if (isReal(c)) return "FLOAT";
  // khóa chính phải có độ dài giới hạn
  return table.keys.includes(c.name) ? `NVARCHAR(200) COLLATE ${BINARY}` : "NVARCHAR(MAX)";
}

const ref = (name: string) => `[${SCHEMA}].[${name}]`;
const q = (name: string) => `[${name}]`;

function tables(db: DatabaseSync): Table[] {
  return Object.entries(SYNC_TABLES).map(([name, keys]) => ({
    name,
    keys,
    columns: columnsOf(db, name).filter((c) => !HIDDEN_COLUMNS[name]?.includes(c.name)),
  }));
}

async function ensureSchema(query: Query, all: Table[]) {
  await query(`IF SCHEMA_ID(N'${SCHEMA}') IS NULL EXEC(N'CREATE SCHEMA [${SCHEMA}]')`);
  await query(
    `IF OBJECT_ID(N'${SCHEMA}.sync_meta', N'U') IS NULL CREATE TABLE ${ref("sync_meta")} ([name] NVARCHAR(50) NOT NULL PRIMARY KEY, [value] NVARCHAR(200) NOT NULL)`,
  );
  for (const t of all) {
    const body = t.columns.map((c) => `${q(c.name)} ${sqlType(t, c)} ${t.keys.includes(c.name) ? "NOT NULL" : "NULL"}`).join(", ");
    await query(
      `IF OBJECT_ID(N'${SCHEMA}.${t.name}', N'U') IS NULL CREATE TABLE ${ref(t.name)} (${body}, CONSTRAINT [pk_${SCHEMA}_${t.name}] PRIMARY KEY (${t.keys.map(q).join(", ")}))`,
    );
    for (const c of t.columns.filter((c) => !t.keys.includes(c.name))) {
      await query(`IF COL_LENGTH(N'${SCHEMA}.${t.name}', N'${c.name}') IS NULL ALTER TABLE ${ref(t.name)} ADD ${q(c.name)} ${sqlType(t, c)} NULL`);
    }
  }
}

async function insert(query: Query, t: Table, rows: Row[]) {
  const cols = t.columns.map((c) => q(c.name)).join(", ");
  // số đọc dạng FLOAT: SQLite cho phép số lẻ trong cột INTEGER, đọc thẳng BIGINT thì một dòng lẻ làm kẹt cả việc đẩy
  const shape = t.columns.map((c) => `${q(c.name)} ${isInt(c) || isReal(c) ? "FLOAT" : "NVARCHAR(MAX)"} '$."${c.name}"'`).join(", ");
  for (let i = 0; i < rows.length; i += CHUNK) {
    await query(`INSERT INTO ${ref(t.name)} (${cols}) SELECT ${cols} FROM OPENJSON(@rows) WITH (${shape})`, {
      rows: JSON.stringify(rows.slice(i, i + CHUNK)),
    });
  }
}

/** keys: các chuỗi JSON "[khóa1, khóa2]" lấy từ change_log. */
async function remove(query: Query, t: Table, keys: string[]) {
  const pk = t.keys.map((name) => t.columns.find((c) => c.name === name)!);
  const shape = pk.map((c, i) => `[k${i}] ${isInt(c) ? "BIGINT" : "NVARCHAR(200)"} '$[${i}]'`).join(", ");
  const on = pk.map((c, i) => `t.${q(c.name)} = k.[k${i}]${isInt(c) ? "" : ` COLLATE ${BINARY}`}`).join(" AND ");
  await query(`DELETE t FROM ${ref(t.name)} AS t INNER JOIN OPENJSON(@keys) WITH (${shape}) AS k ON ${on}`, { keys: `[${keys.join(",")}]` });
}

const selectList = (t: Table) => t.columns.map((c) => c.name).join(", ");

/** Đọc đồng bộ (không await) nên là một ảnh chụp nhất quán của SQLite. */
function readAll(db: DatabaseSync, all: Table[]) {
  const last = Number(db.prepare("SELECT COALESCE(MAX(seq), 0) AS n FROM change_log").get()!.n);
  const data = all.map((t) => ({ t, keys: null as string[] | null, rows: db.prepare(`SELECT ${selectList(t)} FROM ${t.name}`).all() as Row[] }));
  return { last, data };
}

function readChanged(db: DatabaseSync, all: Table[]) {
  const log = db.prepare("SELECT seq, tbl, k FROM change_log ORDER BY seq LIMIT ?").all(LOG_BATCH) as unknown as Log[];
  const data = all.flatMap((t) => {
    const keys = [...new Set(log.filter((e) => e.tbl === t.name).map((e) => e.k))];
    if (!keys.length) return [];
    const picked = t.keys.map((_, i) => `json_extract(value, '$[${i}]')`).join(", ");
    const rows = db.prepare(`SELECT ${selectList(t)} FROM ${t.name} WHERE (${t.keys.join(", ")}) IN (SELECT ${picked} FROM json_each(?))`).all(`[${keys.join(",")}]`) as Row[];
    return [{ t, keys: keys as string[] | null, rows }];
  });
  return { last: log.at(-1)?.seq ?? 0, data };
}

export interface MirrorOptions {
  connect: () => Promise<SqlSession>;
  writer: string; // tên máy này; chỉ một máy được ghi vào voh.*
  takeover?: boolean; // chuyển quyền ghi sang máy này
}

export function createMirror(o: MirrorOptions) {
  let session: SqlSession | null = null;
  let full = true; // lần đẩy đầu chép toàn bộ (tự sửa mọi lệch: khôi phục backup, sửa tay...)

  async function push(db: DatabaseSync): Promise<{ full: boolean; rows: number }> {
    const all = tables(db);
    if (!session) {
      session = await o.connect();
      await ensureSchema(session.query, all);
    }
    const wasFull = full;
    const { last, data } = wasFull ? readAll(db, all) : readChanged(db, all);
    if (!wasFull && !data.length) return { full: false, rows: 0 };

    await session.transaction(async (query) => {
      const owner = (await query(`SELECT [value] FROM ${ref("sync_meta")} WHERE [name] = N'writer'`))[0]?.value;
      if (owner && owner !== o.writer && !o.takeover) {
        throw new Error(`voh.* đang do máy ${owner} ghi. Nếu chuyển hẳn sang máy này, đặt MSSQL_TAKEOVER=1`);
      }
      for (const { t, keys, rows } of data) {
        if (keys === null) await query(`DELETE FROM ${ref(t.name)}`);
        else await remove(query, t, keys);
        await insert(query, t, rows);
      }
      await query(`DELETE FROM ${ref("sync_meta")} WHERE [name] IN (N'writer', N'last_push')`);
      await query(`INSERT INTO ${ref("sync_meta")} ([name], [value]) VALUES (N'writer', @writer), (N'last_push', @at)`, {
        writer: o.writer,
        at: new Date().toISOString(),
      });
    });

    db.prepare("DELETE FROM change_log WHERE seq <= ?").run(last);
    full = false;
    return { full: wasFull, rows: data.reduce((n, d) => n + d.rows.length, 0) };
  }

  /** Bỏ kết nối sau lỗi; lần đẩy sau nối lại. */
  async function reset() {
    const old = session;
    session = null;
    await old?.close().catch(() => {});
  }

  return { push, reset };
}
