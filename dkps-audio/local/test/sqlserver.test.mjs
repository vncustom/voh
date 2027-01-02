// Thử đẩy dữ liệu sang SQL Server THẬT theo MSSQL_* trong .env: npm run local:test-sql
// Dùng dữ liệu giả, chỉ ghi vào schema voh, và xóa sạch các dòng đã ghi khi thử xong (bảng rỗng ở lại).
// Từ chối chạy nếu voh đã có dữ liệu, nên không bao giờ đè dữ liệu đang dùng.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createMirror, migrate, mssqlConnect, openDatabase, SYNC_TABLES } from "../../dist-local/server/app.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const envFile = process.env.LOCAL_ENV_FILE ?? join(root, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);
const env = (name, fallback = "") => (process.env[name] ?? fallback).trim();

const ready = env("MSSQL_SERVER") && env("MSSQL_PASSWORD");

test("SQL Server thật: tạo schema voh, chép toàn bộ, đẩy thay đổi, dữ liệu đọc lại khớp", { skip: ready ? false : "chưa điền MSSQL_SERVER / MSSQL_PASSWORD trong .env", timeout: 300_000 }, async (t) => {
  const connect = mssqlConnect({
    server: env("MSSQL_SERVER"),
    database: env("MSSQL_DATABASE", "DangKyPhatSong"),
    user: env("MSSQL_USER", "web_htv"),
    password: env("MSSQL_PASSWORD"),
    trustCert: env("MSSQL_TRUST_CERT", "1") === "1",
  });
  const sql = await connect();
  t.after(() => sql.close().catch(() => {}));
  const dbo = async () => (await sql.query("SELECT name FROM sys.tables WHERE schema_id = SCHEMA_ID(N'dbo') ORDER BY name")).map((r) => r.name);

  const [info] = await sql.query(
    "SELECT CONVERT(int, compatibility_level) AS level, DB_NAME() AS db, HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'CREATE TABLE') AS can_table, HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'CREATE SCHEMA') AS can_schema, SCHEMA_ID(N'voh') AS voh FROM sys.databases WHERE name = DB_NAME()",
  );
  t.diagnostic(`database ${info.db}, compatibility ${info.level}, CREATE TABLE=${info.can_table}, CREATE SCHEMA=${info.can_schema}, đã có voh=${info.voh !== null}`);
  assert.ok(info.level >= 130, "cần compatibility level 130 trở lên (OPENJSON)");

  const existing = await sql.query("SELECT t.name, SUM(p.rows) AS n FROM sys.tables t JOIN sys.partitions p ON p.object_id = t.object_id AND p.index_id IN (0, 1) WHERE t.schema_id = SCHEMA_ID(N'voh') GROUP BY t.name HAVING SUM(p.rows) > 0");
  if (existing.length) {
    t.skip(`voh đã có dữ liệu (${existing.map((r) => r.name).join(", ")}), không chạy thử để khỏi đè`);
    return;
  }
  const dboBefore = await dbo();

  const db = openDatabase(":memory:");
  migrate(db, join(root, "migrations"));
  const longText = "Đoạn rất dài tiếng Việt 🎙 ".repeat(600);
  db.prepare("INSERT INTO users (username, full_name, pw_hash) VALUES ('thu_sql', 'Nguyễn Thử Ưu', 'khong-duoc-gui')").run();
  db.prepare("INSERT INTO user_roles (username, role) VALUES ('thu_sql', 'mod')").run();
  db.prepare("INSERT INTO user_channel_roles (username, role, channel_id) VALUES ('thu_sql', 'duyet_ps', 1)").run();
  const seq = db.prepare("INSERT INTO asset_forms (created_by, created_at, updated_by, updated_at, title, sapo) VALUES ('thu_sql','a','thu_sql','a','Phiếu \"thử\" ''SQL''', ?) RETURNING seq").get(longText).seq;
  db.prepare("INSERT INTO asset_files (asset_seq, kind, version, original_name, dropbox_path, duration_sec, peaks, uploaded_by, uploaded_at) VALUES (?, 'tape', 1, 'a.mp3', '/a.mp3', 12.5, ?, 'thu_sql', 'a')").run(seq, "[1,2,3]".repeat(2000));

  const mirror = createMirror({ writer: "may-chay-thu", connect });

  async function compare(label) {
    for (const [table, keys] of Object.entries(SYNC_TABLES)) {
      const columns = db.prepare(`PRAGMA table_xinfo(${table})`).all().filter((c) => c.hidden !== 1 && !(table === "users" && c.name === "pw_hash"));
      const norm = (row) =>
        JSON.stringify(
          columns.map((c) => {
            const v = row[c.name];
            if (v === null) return null;
            if (/INT/i.test(c.type)) return Math.trunc(Number(v)); // SQL Server cắt phần lẻ trong cột số nguyên
            return /REAL|FLOA|DOUB/i.test(c.type) ? Number(v) : String(v);
          }),
        );
      const local = db.prepare(`SELECT * FROM ${table}`).all().map(norm).sort();
      const remote = (await sql.query(`SELECT * FROM [voh].[${table}]`)).map(norm).sort();
      assert.deepEqual(remote, local, `${label}: ${table} (khóa ${keys.join(", ")})`);
    }
  }

  let mine = false;
  try {
    const first = await mirror.push(db);
    mine = true;
    t.diagnostic(`chép toàn bộ: ${first.rows} dòng`);
    await compare("chép toàn bộ");

    db.exec(`
      UPDATE asset_forms SET title = 'đã sửa', sapo = '' WHERE seq = ${seq};
      DELETE FROM user_channel_roles WHERE username = 'thu_sql';
      DELETE FROM frame_slots WHERE channel_id = 1;
      INSERT INTO user_roles (username, role) VALUES ('thu_sql', 'bien_tap_audio');
      DELETE FROM asset_files;
    `);
    const second = await mirror.push(db);
    assert.equal(second.full, false);
    t.diagnostic(`đẩy thay đổi: ${second.rows} dòng`);
    await compare("đẩy thay đổi");
    assert.deepEqual(await dbo(), dboBefore, "bảng dbo không đổi");
  } finally {
    if (mine) {
      for (const table of [...Object.keys(SYNC_TABLES), "sync_meta"]) await sql.query(`DELETE FROM [voh].[${table}]`);
    }
    await mirror.reset();
  }
});
