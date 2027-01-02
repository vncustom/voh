// Test đồng bộ: "cloud" là chính Worker chạy trên SQLite trong bộ nhớ; SQL Server được giả bằng một đối tượng
// ghi lại câu lệnh (SQL Server thật thử bằng npm run local:test-sql). Không gọi ra mạng.
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { cloudWorker, createD1, createLocalApp, createMirror, createMode, createPull, createSync, migrate, openDatabase, SYNC_TABLES } from "../../dist-local/server/app.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const KEY = "sync-key-chi-dung-trong-test-0123456789abcdef";
const NOT_SYNCED = ["change_log", "d1_migrations", "login_throttle", "upload_sessions", "local_state", "sync_lock"];

function fresh() {
  const db = openDatabase(":memory:");
  migrate(db, join(root, "migrations"));
  return db;
}

function setup({ key = KEY } = {}) {
  const cloud = fresh();
  const local = fresh();
  const env = { DB: createD1(cloud), SYNC_KEY: KEY };
  const net = { down: false, paths: [] };
  const fetch = async (url, init) => {
    if (net.down) throw new Error("fetch failed");
    net.paths.push(new URL(url).pathname + new URL(url).search);
    return cloudWorker.fetch(new Request(url, { headers: init.headers }), env, {});
  };
  const pull = createPull({ db: local, url: "https://cloud.test", key, fetch });
  return { cloud, local, env, net, pull };
}

const dump = (db, table) =>
  db.prepare(`SELECT * FROM ${table} ORDER BY ${SYNC_TABLES[table].join(", ")}`).all().map((r) => {
    const row = { ...r };
    if (table === "users") delete row.pw_hash;
    return row;
  });

function assertSame(cloud, local) {
  for (const table of Object.keys(SYNC_TABLES)) assert.deepEqual(dump(local, table), dump(cloud, table), table);
}

function addForm(db, title) {
  return db.prepare("INSERT INTO asset_forms (created_by, created_at, updated_by, updated_at, title) VALUES ('lyhan', 'a', 'lyhan', 'a', ?) RETURNING seq").get(title).seq;
}

test("mọi bảng dữ liệu đều được đồng bộ, đúng khóa chính, đủ trigger", () => {
  const db = fresh();
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  assert.deepEqual(names.filter((n) => !NOT_SYNCED.includes(n)).sort(), Object.keys(SYNC_TABLES).sort());
  for (const [table, keys] of Object.entries(SYNC_TABLES)) {
    const pk = db.prepare(`PRAGMA table_info(${table})`).all().filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => c.name);
    assert.deepEqual(keys, pk, `khóa chính của ${table}`);
    const triggers = db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ? ORDER BY name").all(table).map((r) => r.name);
    assert.deepEqual(triggers, ["del", "ins", "key", "upd"].map((x) => `trg_sync_${table}_${x}`), `trigger của ${table}`);
  }
});

test("API đồng bộ: không đặt khóa thì 404, sai khóa 401, không trả mã băm mật khẩu", async () => {
  const { cloud, env } = setup();
  cloud.prepare("UPDATE users SET pw_hash = 'bi-mat' WHERE username = 'lyhan'").run();
  const get = (path, key, e = env) => cloudWorker.fetch(new Request(`https://cloud.test/api/sync/v1${path}`, { headers: { Authorization: `Bearer ${key}` } }), e, {});
  assert.equal((await get("/head", KEY, { ...env, SYNC_KEY: undefined })).status, 404);
  assert.equal((await get("/head", "sai")).status, 401);
  assert.equal((await get("/snapshot?table=sqlite_master", KEY)).status, 400);
  assert.equal((await get("/snapshot?table=login_throttle", KEY)).status, 400);
  for (const path of ["/snapshot?table=users", "/changes?since=0&limit=500"]) {
    const text = await (await get(path, KEY)).text();
    assert.match(text, /lyhan|changes/);
    assert.doesNotMatch(text, /pw_hash|bi-mat/);
  }
});

test("lần đầu tải toàn bộ, sau đó chỉ tải phần thay đổi (thêm, sửa, xóa, đổi khóa)", async () => {
  const { cloud, local, net, pull } = setup();
  for (let i = 0; i < 120; i++) addForm(cloud, `Phiếu số ${i} – tiếng Việt có dấu`);
  local.prepare("INSERT INTO users (username, full_name) VALUES ('chi_o_local', 'x')").run();

  assert.equal((await pull()).full, true);
  assertSame(cloud, local); // dữ liệu chỉ có ở local bị bỏ: cloud là bản gốc

  net.paths.length = 0;
  assert.deepEqual(await pull(), { full: false, rows: 0 });
  assert.equal(net.paths.length, 1); // không có gì mới thì chỉ hỏi một lần

  cloud.exec(`
    INSERT INTO users (username, full_name) VALUES ('moi', 'Người Mới');
    INSERT INTO user_roles (username, role) VALUES ('moi', 'mod');
    INSERT INTO user_channel_roles (username, role, channel_id) VALUES ('moi', 'duyet_ps', 1);
    UPDATE asset_forms SET title = 'đổi tên' WHERE seq = 5;
    DELETE FROM asset_forms WHERE seq = 6;
    DELETE FROM frame_slots WHERE channel_id = 1;
  `);
  assert.equal((await pull()).full, false);
  assertSame(cloud, local);

  cloud.exec(`
    DELETE FROM user_channel_roles WHERE username = 'moi';
    DELETE FROM user_roles WHERE username = 'moi';
    UPDATE users SET username = 'doi_ten' WHERE username = 'moi';
    UPDATE programs SET name = name || ' (cũ)' WHERE id = 1;
  `);
  for (let i = 0; i < 450; i++) addForm(cloud, `đợt hai ${i}`); // nhiều hơn một trang thay đổi
  await pull();
  assertSame(cloud, local);

  // số phiếu tiếp theo không đi lùi so với cloud, kể cả khi phiếu cuối đã bị xóa
  assert.equal(local.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'asset_forms'").get().seq, 570);
});

test("tụt quá xa (cloud đã dọn nhật ký) thì tải lại toàn bộ", async () => {
  const { cloud, local, pull } = setup();
  await pull();
  addForm(cloud, "một");
  addForm(cloud, "hai");
  cloud.exec("DELETE FROM change_log WHERE seq < (SELECT MAX(seq) FROM change_log)"); // dọn nhật ký cũ
  assert.equal((await pull()).full, true);
  assertSame(cloud, local);

  // D1 khôi phục rồi đánh số lại từ đầu, số mới nhất trùng đúng con trỏ của local
  cloud.exec("DELETE FROM change_log; DELETE FROM sqlite_sequence WHERE name = 'change_log'; DELETE FROM asset_forms");
  cloud.exec("UPDATE change_log SET at = '2000-01-01T00:00:00.000Z'");
  assert.equal((await pull()).full, true);
  assertSame(cloud, local);

  // khôi phục về trước đó nữa: số của cloud nhỏ hơn con trỏ
  cloud.exec("DELETE FROM change_log; DELETE FROM sqlite_sequence WHERE name = 'change_log'; DELETE FROM reruns");
  addForm(cloud, "sau khôi phục");
  assert.equal((await pull()).full, true);
  assertSame(cloud, local);
});

test("mất mạng giữa chừng thì giữ nguyên dữ liệu cũ, có mạng lại thì đuổi kịp", async () => {
  const { cloud, local, net, pull } = setup();
  net.down = true;
  await assert.rejects(pull(), /fetch failed/);
  net.down = false;
  await pull();
  addForm(cloud, "trước khi mất mạng");
  await pull();
  net.down = true;
  addForm(cloud, "trong lúc mất mạng");
  await assert.rejects(pull());
  assert.equal(local.prepare("SELECT COUNT(*) AS n FROM asset_forms").get().n, 1);
  net.down = false;
  await pull();
  assertSame(cloud, local);
});

/** SQL Server giả: nhớ máy đang ghi, ghi lại câu lệnh; fail = true thì mọi câu đều lỗi. */
function fakeSql() {
  const state = { writer: null, log: [], fail: false, commits: 0 };
  const query = async (text, params) => {
    if (state.fail) throw new Error("ECONNREFUSED");
    state.log.push({ text, params });
    if (text.startsWith("SELECT [value]")) return state.writer ? [{ value: state.writer }] : [];
    if (text.includes("VALUES (N'writer'")) state.writer = params.writer;
    return [];
  };
  const connect = async () => {
    if (state.fail) throw new Error("ECONNREFUSED");
    return { query, transaction: async (fn) => { const r = await fn(query); state.commits++; return r; }, close: async () => {} };
  };
  return { state, connect };
}

const inserted = (log, table) => log.filter((q) => q.text.startsWith(`INSERT INTO [voh].[${table}]`)).flatMap((q) => JSON.parse(q.params.rows));

test("đẩy sang voh.*: lần đầu chép hết, sau đó chỉ dòng đổi; không đụng dbo; không gửi mã băm", async () => {
  const { cloud, local, pull } = setup();
  const sqlServer = fakeSql();
  const mirror = createMirror({ writer: "may-a", connect: sqlServer.connect });
  const sync = createSync({ db: local, pull, mirror });

  const seq = addForm(cloud, "lên SQL");
  await sync.cycle();
  const { log } = sqlServer.state;
  assert.equal(inserted(log, "asset_forms")[0].title, "lên SQL");
  assert.equal(inserted(log, "users").length, 1);
  assert.ok(!("pw_hash" in inserted(log, "users")[0]));
  assert.ok(log.every((q) => !/\bdbo\b/i.test(q.text)));
  assert.ok(log.filter((q) => /^(INSERT|DELETE|CREATE|ALTER)\b/.test(q.text)).every((q) => q.text.includes("voh")));
  assert.equal(sync.status().sql.pending, 0);

  log.length = 0;
  await sync.cycle();
  assert.equal(log.length, 0); // không đổi gì thì không nói chuyện với SQL Server

  cloud.prepare("UPDATE asset_forms SET title = 'sửa' WHERE seq = ?").run(seq);
  cloud.exec("DELETE FROM frame_slots WHERE id = (SELECT MIN(id) FROM frame_slots)");
  await sync.cycle();
  assert.deepEqual(inserted(log, "asset_forms").map((r) => r.title), ["sửa"]);
  assert.equal(inserted(log, "users").length, 0);
  assert.equal(inserted(log, "frame_slots").length, 0);
  assert.ok(log.some((q) => q.text.startsWith("DELETE t FROM [voh].[frame_slots]")));
});

test("SQL Server tắt: web và kéo dữ liệu vẫn chạy, thay đổi được giữ lại để đẩy sau", async () => {
  const { cloud, local, pull } = setup();
  const sqlServer = fakeSql();
  const mirror = createMirror({ writer: "may-a", connect: sqlServer.connect });
  const sync = createSync({ db: local, pull, mirror });
  sqlServer.state.fail = true;
  addForm(cloud, "lúc SQL tắt");
  await sync.cycle();
  assert.equal(sync.status().cloud.ok, true);
  assert.equal(sync.status().sql.ok, false);
  assert.match(sync.status().sql.error, /ECONNREFUSED/);
  assert.ok(sync.status().sql.pending > 0);
  assert.equal(local.prepare("SELECT title FROM asset_forms").get().title, "lúc SQL tắt");

  sqlServer.state.fail = false;
  await mirror.push(local); // vòng lặp thật chờ 30 giây rồi mới thử lại
  assert.equal(inserted(sqlServer.state.log, "asset_forms")[0].title, "lúc SQL tắt");
  assert.equal(sync.status().sql.pending, 0);
});

test("máy thứ hai không được ghi đè voh.* trừ khi chỉ định chuyển quyền", async () => {
  const { local, pull } = setup();
  await pull();
  const sqlServer = fakeSql();
  sqlServer.state.writer = "may-a";
  await assert.rejects(createMirror({ writer: "may-b", connect: sqlServer.connect }).push(local), /đang do máy may-a ghi/);
  assert.ok(!sqlServer.state.log.some((q) => q.text.startsWith("DELETE")));
  await createMirror({ writer: "may-b", takeover: true, connect: sqlServer.connect }).push(local);
  assert.equal(sqlServer.state.writer, "may-b");
});

test("chưa lấy được gì từ cloud thì không đụng tới SQL Server", async () => {
  const { local, net, pull } = setup();
  const sqlServer = fakeSql();
  const sync = createSync({ db: local, pull, mirror: createMirror({ writer: "may-a", connect: sqlServer.connect }) });
  net.down = true;
  await sync.cycle();
  assert.equal(sync.status().cloud.ok, false);
  assert.equal(sqlServer.state.log.length, 0);
});

test("đang đồng bộ thì web local chỉ xem; tình trạng đồng bộ chỉ admin xem được", async () => {
  const local = fresh();
  local.prepare("INSERT INTO users (username, full_name) VALUES ('thuong', 'x')").run();
  const app = createLocalApp({
    db: local,
    vars: { SESSION_SECRET: KEY, ADMIN_USERS: "lyhan" },
    sso: { secret: KEY, servers: ["http://sso.test"], appUrl: "", verifySlo: false },
    webDir: join(root, "dist-local/web"),
    sync: { mode: createMode(local), status: () => ({ cloud: { ok: true, at: "" } }) },
  });
  const { createHmac } = await import("node:crypto");
  const login = async (username) => {
    const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const head = `${b64({ alg: "HS256" })}.${b64({ username, exp: Math.floor(Date.now() / 1000) + 60 })}`;
    const token = `${head}.${createHmac("sha256", KEY).update(head).digest("base64url")}`;
    const res = await app.fetch(new Request("http://localhost/api/auth/sso", { method: "POST", body: new URLSearchParams({ token }) }));
    return res.headers.get("set-cookie").split(";")[0];
  };
  const call = (path, cookie, method = "GET") => app.fetch(new Request(`http://localhost${path}`, { method, headers: { Cookie: cookie, "X-Requested-With": "dkps" } }));

  const admin = await login("lyhan");
  assert.equal((await call("/api/forms", admin, "POST")).status, 409);
  assert.equal((await call("/api/forms", admin)).status, 200);
  assert.deepEqual(await (await call("/api/local/sync", admin)).json(), { cloud: { ok: true, at: "" } });
  assert.equal((await call("/api/local/sync", await login("thuong"))).status, 403);
  assert.equal((await call("/api/local/sync", "")).status, 401);
  assert.equal((await call("/api/auth/logout", admin, "POST")).status, 200);
});
