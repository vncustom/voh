// Test trả dữ liệu về: làm tại đài lúc dự phòng, đưa về "cloud" (chính Worker chạy trên SQLite trong bộ nhớ),
// xung đột, đứt mạng giữa chừng và khóa ghi. Dropbox giả, không gọi ra mạng.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { cloudWorker, createD1, createLocalApp, createMode, createPull, createReturn, createSync, migrate, openDatabase, SYNC_TABLES } from "../../dist-local/server/app.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const KEY = "khoa-chi-dung-trong-test-0123456789abcdef";
const reports = mkdtempSync(join(tmpdir(), "dkps-tra-ve-"));
after(() => rmSync(reports, { recursive: true, force: true }));

// Dropbox giả: đủ cho upload
const realFetch = globalThis.fetch;
after(() => (globalThis.fetch = realFetch));
let session = 0;
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  if (url.endsWith("/oauth2/token")) return Response.json({ access_token: "t", expires_in: 14400, scope: "files.content.write files.metadata.read" });
  if (url.endsWith("/upload_session/start")) return Response.json({ session_id: `s${++session}` });
  if (url.endsWith("/upload_session/finish")) {
    const arg = JSON.parse(init.headers["Dropbox-API-Arg"]);
    return Response.json({ path_display: arg.commit.path, size: arg.cursor.offset, content_hash: "h" });
  }
  if (url.endsWith("/files/get_temporary_link")) return Response.json({ link: `https://link.test/?p=${encodeURIComponent(JSON.parse(init.body).path)}`, metadata: {} });
  if (url.startsWith("https://link.test/")) return new Response(new Uint8Array(url.includes(".mp3") ? [0x49, 0x44, 0x33, 4] : [0x50, 0x4b, 3, 4]));
  if (url.endsWith("/files/delete_v2")) return Response.json({});
  throw new Error(`không ngờ tới: ${url}`);
};

const fresh = () => {
  const db = openDatabase(":memory:");
  migrate(db, join(root, "migrations"));
  return db;
};

const json = async (res, status = 200) => {
  const body = await res.json();
  assert.equal(res.status, status, JSON.stringify(body));
  return body;
};

/** Cloud có sẵn một phiếu A1 của "bientap"; máy đài đã đồng bộ. */
async function setup() {
  const cloud = fresh();
  const local = fresh();
  const net = { down: false, calls: 0, failAt: 0, onCall: null };
  const env = { DB: createD1(cloud), SYNC_KEY: KEY, SESSION_SECRET: KEY, ADMIN_USERS: "lyhan" };
  const cloudFetch = async (url, init) => {
    net.calls++;
    if (net.down || net.calls === net.failAt) throw new Error("fetch failed");
    await net.onCall?.(new URL(url).pathname);
    return cloudWorker.fetch(new Request(url, init), env, {});
  };

  cloud.prepare("INSERT INTO users (username, full_name, ds_ban) VALUES ('bientap','Biên Tập','Ban A')").run();
  cloud.prepare("INSERT INTO user_roles (username, role) VALUES ('bientap','bien_tap_audio')").run();
  cloud
    .prepare("INSERT INTO asset_forms (created_by, created_at, updated_by, updated_at, title, channel_id) VALUES ('bientap','a','bientap','a','phiếu trên cloud',1)")
    .run();

  const pull = createPull({ db: local, url: "https://cloud.test", key: KEY, fetch: cloudFetch });
  const mode = createMode(local);
  const giveBack = createReturn({ db: local, url: "https://cloud.test", key: KEY, mode, pull, reportDir: reports, fetch: cloudFetch });
  const sync = createSync({ db: local, pull, mirror: null });
  const app = createLocalApp({
    db: local,
    vars: { SESSION_SECRET: KEY, ADMIN_USERS: "lyhan", DROPBOX_APP_KEY: "k", DROPBOX_APP_SECRET: "s", DROPBOX_REFRESH_TOKEN: "r" },
    sso: { secret: KEY, servers: ["http://sso.test"], appUrl: "", verifySlo: false },
    webDir: join(root, "dist-local/web"),
    sync: { mode, status: sync.status, giveBack },
  });

  const call = (path, cookie, { method = "GET", body } = {}) =>
    app.fetch(
      new Request(`http://localhost${path}`, {
        method,
        headers: { Cookie: cookie ?? "", "X-Requested-With": "dkps", ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
  const login = async (username) => {
    const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const head = `${b64({ alg: "HS256" })}.${b64({ username, exp: Math.floor(Date.now() / 1000) + 600 })}`;
    const token = `${head}.${createHmac("sha256", KEY).update(head).digest("base64url")}`;
    const res = await app.fetch(new Request("http://localhost/api/auth/sso", { method: "POST", body: new URLSearchParams({ token }) }));
    return res.headers.get("set-cookie").split(";")[0];
  };

  await sync.cycle();
  const admin = await login("lyhan");
  const bientap = await login("bientap");
  const start = async () => json(await call("/api/local/mode", admin, { method: "POST", body: { mode: "du_phong" } }));
  const back = (choices = []) => call("/api/local/return", admin, { method: "POST", body: { choices } });
  const edit = (id, body, cookie = admin) => call(`/api/forms/${id}`, cookie, { method: "PATCH", body });
  const newForm = async (cookie = bientap) => (await json(await call("/api/forms", cookie, { method: "POST", body: { force: true } }), 201)).id;
  const upload = async (id, kind, name, extra = {}) => {
    const s = await json(await call("/api/uploads/start", bientap, { method: "POST", body: { formId: id, kind, name, size: 4 } }));
    return json(await call(`/api/uploads/${s.uploadId}/finish`, bientap, { method: "POST", body: extra }));
  };

  return { cloud, local, env, net, mode, sync, pull, app, call, login, admin, bientap, start, back, edit, newForm, upload };
}

const title = (db, seq) => db.prepare("SELECT title FROM asset_forms WHERE seq = ?").get(seq)?.title;
const editCloud = (cloud, seq, text) => cloud.prepare("UPDATE asset_forms SET title = ?, updated_at = ? WHERE seq = ?").run(text, new Date().toISOString(), seq);
const dump = (db, table) =>
  db.prepare(`SELECT * FROM ${table} ORDER BY ${SYNC_TABLES[table].join(", ")}`).all().map((r) => {
    const row = { ...r };
    if (table === "users") delete row.pw_hash;
    return row;
  });
const assertSame = (cloud, local) => {
  for (const table of Object.keys(SYNC_TABLES)) assert.deepEqual(dump(local, table), dump(cloud, table), table);
};
const locked = (cloud) => cloud.prepare("SELECT COUNT(*) AS n FROM sync_lock").get().n;

test("trọn vòng: làm tại đài rồi trả về, hai bên khớp nhau và về chế độ chờ", async () => {
  const t = await setup();
  const { cloud, local, net, mode, call, bientap, start, back, edit, newForm, upload } = t;
  net.down = true;
  await start();

  const id = await newForm();
  assert.equal(id, "A1002");
  const program = await json(await call("/api/forms/programs", bientap, { method: "POST", body: { name: "Chương trình mới lúc dự phòng", channelId: 1 } }), 201);
  await json(await edit(id, { channelId: 1, programId: program.id, title: "Phiếu làm tại đài", sapo: "Thử", airDate: "2099-01-01", airTime: "08:00" }, bientap));
  await upload(id, "script", "kich ban.docx");
  await upload(id, "tape", "bang.mp3", { durationSec: 90, md5: "a".repeat(32) });
  await json(await edit("A1", { title: "sửa phiếu cũ tại đài" }));
  const usersBefore = dump(cloud, "users");

  // cloud còn chết thì không trả về được, dữ liệu giữ nguyên
  assert.match((await json(await back(), 409)).error, /Không gọi được Cloudflare/);
  assert.equal(mode.current(), "du_phong");

  net.down = false;
  const result = await json(await back());
  assert.deepEqual([result.done, result.forms, result.kept, result.overlaps, result.pulled], [true, 2, [], [], true]);

  assert.equal(title(cloud, 1), "sửa phiếu cũ tại đài");
  assert.equal(title(cloud, 1002), "Phiếu làm tại đài");
  assert.equal(cloud.prepare("SELECT COUNT(*) AS n FROM asset_files WHERE asset_seq = 1002").get().n, 2);
  assert.equal(cloud.prepare("SELECT name FROM programs WHERE id = ?").get(program.id).name, "Chương trình mới lúc dự phòng");
  assert.equal(cloud.prepare("SELECT COUNT(*) AS n FROM program_channels WHERE program_id = ?").get(program.id).n, 1);
  assert.equal(cloud.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'file_upload' AND entity_id = 'A1002'").get().n, 2);
  assert.equal(cloud.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'backup_return'").get().n, 1);
  assert.deepEqual(dump(cloud, "users"), usersBefore);
  assert.equal(locked(cloud), 0);

  assert.equal(mode.current(), "cho");
  assertSame(cloud, local);
  // cloud đánh số tiếp sau các phiếu làm tại đài
  const next = cloud.prepare("INSERT INTO asset_forms (created_by, created_at, updated_by, updated_at) VALUES ('bientap','a','bientap','a') RETURNING seq").get().seq;
  assert.equal(next, 1003);

  // lần dự phòng sau vẫn làm được
  await t.sync.cycle();
  await start();
  await json(await edit("A1", { title: "lần hai" }));
  assert.equal((await json(await back())).forms, 1);
  assert.equal(title(cloud, 1), "lần hai");
});

test("bị sửa ở cả hai nơi: chưa ghi gì, chọn bản tại đài thì đè lên cloud", async () => {
  const { cloud, local, mode, start, back, edit, newForm } = await setup();
  await start();
  await newForm();
  await json(await edit("A1", { title: "bản tại đài" }));
  editCloud(cloud, 1, "bản trên cloud");

  const first = await json(await back());
  assert.equal(first.done, false);
  assert.deepEqual(first.conflicts.map((c) => [c.id, c.canTakeLocal, c.local.title, c.cloud.title]), [["A1", true, "bản tại đài", "bản trên cloud"]]);
  assert.equal(title(cloud, 1), "bản trên cloud");
  assert.equal(cloud.prepare("SELECT COUNT(*) AS n FROM asset_forms").get().n, 1); // cả phiếu không xung đột cũng chưa lên
  assert.equal(locked(cloud), 0); // không giữ khóa trong lúc người trực đang chọn
  assert.equal(mode.current(), "du_phong");

  // cloud lại đổi trong lúc đang chọn: phải chọn lại
  editCloud(cloud, 1, "cloud đổi lần nữa");
  const choose = (list, take) => list.map((c) => ({ seq: c.seq, take, seen: c.seen }));
  const second = await json(await back(choose(first.conflicts, "local")));
  assert.equal(second.done, false);
  assert.equal(second.conflicts[0].cloud.title, "cloud đổi lần nữa");

  const result = await json(await back(choose(second.conflicts, "local")));
  assert.equal(result.done, true);
  assert.equal(title(cloud, 1), "bản tại đài");
  assertSame(cloud, local);
});

test("chọn giữ bản Cloudflare: bản tại đài được lưu ra file, đường dẫn file đã đổi tên vẫn theo Dropbox", async () => {
  const { cloud, local, start, back, edit, newForm, sync } = await setup();
  cloud
    .prepare(
      "INSERT INTO asset_files (asset_seq, kind, version, original_name, file_name, dropbox_path, status, is_current, uploaded_by, uploaded_at) VALUES (1,'script',1,'a.docx','a_fm999.docx','/2026/a_fm999.docx','ready',1,'bientap','a')",
    )
    .run();
  await sync.cycle();
  await start();
  await json(await edit("A1", { title: "bản tại đài" }));
  local.prepare("UPDATE asset_files SET dropbox_path = '/2026/a_fm956.docx', file_name = 'a_fm956.docx' WHERE asset_seq = 1").run(); // như khi đổi kênh
  const id = await newForm();
  editCloud(cloud, 1, "bản trên cloud");

  const { conflicts } = await json(await back());
  const result = await json(await back(conflicts.map((c) => ({ seq: c.seq, take: "cloud", seen: c.seen }))));
  assert.deepEqual([result.done, result.forms, result.kept], [true, 1, ["A1"]]);
  assert.equal(title(cloud, 1), "bản trên cloud");
  assert.equal(cloud.prepare("SELECT dropbox_path FROM asset_files WHERE asset_seq = 1").get().dropbox_path, "/2026/a_fm956.docx");
  assert.ok(cloud.prepare("SELECT 1 FROM asset_forms WHERE seq = ?").get(Number(id.slice(1)))); // phiếu khác vẫn lên
  assert.equal(JSON.parse(readFileSync(result.report, "utf8")).kept[0].local.form.title, "bản tại đài");
  assertSame(cloud, local);
});

test("cloud chỉ tính thêm sóng âm thì không phải xung đột, và không bị giá trị rỗng đè", async () => {
  const { cloud, local, start, back, edit, sync } = await setup();
  cloud
    .prepare(
      "INSERT INTO asset_files (asset_seq, kind, version, original_name, dropbox_path, status, is_current, uploaded_by, uploaded_at) VALUES (1,'tape',1,'a.mp3','/a.mp3','ready',1,'bientap','a')",
    )
    .run();
  await sync.cycle();
  await start();
  await json(await edit("A1", { title: "sửa tại đài" }));
  cloud.prepare("UPDATE asset_files SET peaks = 'song-am' WHERE asset_seq = 1").run();
  assert.equal((await json(await back())).done, true);
  assert.equal(title(cloud, 1), "sửa tại đài");
  assert.equal(cloud.prepare("SELECT peaks FROM asset_files WHERE asset_seq = 1").get().peaks, "song-am");
  assertSame(cloud, local);
});

test("hai bên cùng thêm một chương trình: dùng chương trình của cloud", async () => {
  const { cloud, local, call, bientap, start, back, edit, newForm } = await setup();
  await start();
  const program = await json(await call("/api/forms/programs", bientap, { method: "POST", body: { name: "Trùng tên", channelId: 1 } }), 201);
  const id = await newForm();
  await json(await edit(id, { channelId: 1, programId: program.id, title: "dùng chương trình mới" }, bientap));
  const onCloud = cloud.prepare("INSERT INTO programs (name) VALUES ('Trùng tên') RETURNING id").get().id;

  assert.equal((await json(await back())).done, true);
  assert.equal(cloud.prepare("SELECT program_id FROM asset_forms WHERE seq = ?").get(Number(id.slice(1))).program_id, onCloud);
  assert.equal(cloud.prepare("SELECT COUNT(*) AS n FROM programs WHERE name = 'Trùng tên'").get().n, 1);
  assertSame(cloud, local);
});

test("đứt mạng giữa chừng: giữ chế độ Dự phòng, bấm lại thì xong, không nhân đôi", async () => {
  const { cloud, local, net, mode, start, back, edit, newForm } = await setup();
  await start();
  await newForm();
  await newForm();
  await json(await edit("A1", { title: "đã sửa" }));
  // khóa, so thử 3 phiếu, ghi phiếu đầu (không có chương trình mới): đứt ở lượt ghi phiếu thứ hai
  net.failAt = net.calls + 6;
  await json(await back(), 409);
  assert.equal(mode.current(), "du_phong");
  assert.equal(title(cloud, 1), "đã sửa");
  assert.equal(cloud.prepare("SELECT COUNT(*) AS n FROM asset_forms").get().n, 1);

  const result = await json(await back());
  assert.deepEqual([result.done, result.forms], [true, 3]);
  assert.equal(cloud.prepare("SELECT COUNT(*) AS n FROM asset_forms").get().n, 3);
  assert.equal(cloud.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'form_create'").get().n, 2);
  assertSame(cloud, local);
});

test("số phiếu tại đài đã bị cloud dùng: không cho đè phiếu của cloud", async () => {
  const { cloud, start, back, edit, newForm } = await setup();
  await start();
  const id = await newForm();
  await json(await edit(id, { title: "phiếu tại đài" }));
  cloud.prepare("INSERT INTO asset_forms (seq, created_by, created_at, updated_by, updated_at, title) VALUES (?,'bientap','a','bientap','a','phiếu khác của cloud')").run(Number(id.slice(1)));

  const { conflicts } = await json(await back());
  assert.equal(conflicts[0].canTakeLocal, false);
  const forced = await json(await back([{ seq: conflicts[0].seq, take: "local", seen: conflicts[0].seen }]));
  assert.equal(forced.done, false);
  const result = await json(await back([{ seq: conflicts[0].seq, take: "cloud", seen: conflicts[0].seen }]));
  assert.equal(result.done, true);
  assert.equal(title(cloud, Number(id.slice(1))), "phiếu khác của cloud");
});

test("phiếu cloud không ghi được (người tạo đã bị xóa) thì báo riêng, các phiếu khác vẫn lên", async () => {
  const { cloud, mode, start, back, edit, newForm } = await setup();
  await start();
  const mine = await newForm();
  await json(await edit("A1", { title: "đã sửa" }));
  cloud.exec("PRAGMA foreign_keys = OFF; DELETE FROM user_roles WHERE username = 'bientap'; DELETE FROM users WHERE username = 'bientap'; PRAGMA foreign_keys = ON");
  const seq = Number(mine.slice(1));

  const first = await json(await back());
  assert.equal(first.done, false);
  assert.ok(first.conflicts.some((c) => c.seq === seq && !c.canTakeLocal && /không ghi được/.test(c.reason)), JSON.stringify(first.conflicts));
  assert.equal(mode.current(), "du_phong");
  assert.equal(locked(cloud), 0);

  const result = await json(await back(first.conflicts.map((c) => ({ seq: c.seq, take: "cloud", seen: c.seen }))));
  assert.equal(result.done, true);
  assert.equal(mode.current(), "cho");
});

test("hai bên xếp lịch trùng giờ: vẫn đưa lên và báo để sửa", async () => {
  const { cloud, local, start, back, edit, newForm } = await setup();
  await start();
  const id = await newForm();
  await json(await edit(id, { channelId: 1, title: "tại đài", airDate: "2099-01-01", airTime: "08:00" }));
  local.prepare("UPDATE asset_forms SET status = 'hoan_thanh', duration_sec = 600, air_end = '2099-01-01 08:10:00' WHERE seq = ?").run(Number(id.slice(1)));
  cloud
    .prepare(
      "INSERT INTO asset_forms (created_by, created_at, updated_by, updated_at, title, channel_id, status, air_date, air_time, air_start, air_end, duration_sec) VALUES ('bientap','a','bientap','a','trên cloud',1,'hoan_thanh','2099-01-01','08:05','2099-01-01 08:05:00','2099-01-01 08:15:00',600)",
    )
    .run();
  const result = await json(await back());
  assert.deepEqual(result.overlaps, [{ id, others: ["A2"] }]);
});

test("đang trả về thì cả máy đài lẫn cloud đều không nhận thao tác ghi", async () => {
  const t = await setup();
  const { cloud, env, net, call, bientap, start, back, edit } = t;
  await start();
  await json(await edit("A1", { title: "đã sửa" }));
  const seen = [];
  const onCloud = (path, method = "POST") => cloudWorker.fetch(new Request(`https://cloud.test${path}`, { method, headers: { "X-Requested-With": "dkps" } }), env, {});
  net.onCall = async (path) => {
    if (path !== "/api/sync/v1/return/audit") return;
    seen.push((await call("/api/forms", bientap, { method: "POST", body: {} })).status);
    seen.push((await back()).status);
    seen.push((await json(await call("/api/local/mode", bientap))).returning);
    seen.push((await onCloud("/api/forms")).status);
    seen.push((await onCloud("/api/uploads/x/finish")).status);
    seen.push((await onCloud("/api/forms", "GET")).status); // xem vẫn được (chưa đăng nhập nên 401)
    seen.push((await onCloud("/api/auth/logout")).status);
  };
  assert.equal((await json(await back())).done, true);
  assert.deepEqual(seen, [409, 409, true, 423, 423, 401, 200]);
  assert.equal(locked(cloud), 0);
  assert.equal((await onCloud("/api/forms")).status, 401); // mở khóa rồi
});

test("không có bản chụp lúc chuyển chế độ thì không gửi gì lên cloud", async () => {
  const { local, net, start, back } = await setup();
  await start();
  local.prepare("DELETE FROM local_state WHERE name = 'base_at'").run();
  const calls = net.calls;
  assert.match((await json(await back(), 409)).error, /bản phần mềm cũ/);
  assert.equal(net.calls, calls);
});

test("khóa ghi: máy khác không chen vào được, hết hạn thì cloud dùng lại được", async () => {
  const { cloud, env } = await setup();
  const post = (path, { holder, key = KEY, body = {} } = {}) =>
    cloudWorker.fetch(
      new Request(`https://cloud.test${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "X-Lock-Holder": holder ?? "", "X-Requested-With": "dkps", "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      env,
      {},
    );
  const lock = "/api/sync/v1/return/lock";
  assert.equal((await post(lock, { key: "sai", body: { holder: "may-a" } })).status, 401);
  assert.equal((await post("/api/sync/v1/return/audit", { holder: "may-a" })).status, 423); // chưa khóa thì không ghi được
  assert.equal((await post(lock, { body: { holder: "may-a" } })).status, 200);
  assert.equal((await post(lock, { body: { holder: "may-b" } })).status, 423);
  assert.equal((await post(lock, { body: { holder: "may-a" } })).status, 200);
  assert.equal((await post("/api/sync/v1/return/audit", { holder: "may-b" })).status, 423);
  assert.equal((await post("/api/forms")).status, 423);
  // việc dọn dẹp hằng đêm cũng nghỉ
  const pending = [];
  await cloudWorker.scheduled({}, env, { waitUntil: (p) => pending.push(p) });
  assert.deepEqual(await Promise.all(pending), [{ skippedLocked: 1 }]);

  cloud.exec("UPDATE sync_lock SET expires_at = '2000-01-01T00:00:00.000Z'");
  assert.equal((await post("/api/forms")).status, 401);
  assert.equal((await post("/api/sync/v1/return/audit", { holder: "may-a" })).status, 423);
  assert.equal((await post(lock, { body: { holder: "may-b" } })).status, 200);
});

// ---- Các tình huống phát hiện khi rà soát ----

const pick = (conflicts, take) => conflicts.map((c) => ({ seq: c.seq, take, seen: c.seen }));
const dropLink = (net) => {
  net.onCall = (path) => {
    if (path.endsWith("/return/audit")) throw new Error("fetch failed"); // phiếu đã ghi xong thì đứt mạng
  };
};
const addFile = (db, version, name) =>
  db
    .prepare(
      "INSERT INTO asset_files (asset_seq, kind, version, original_name, file_name, dropbox_path, status, is_current, uploaded_by, uploaded_at) VALUES (1,'script',?,?,?,?,'ready',1,'bientap','a')",
    )
    .run(version, `${name}.docx`, `${name}.docx`, `/2026/${name}.docx`);
const paths = (db) => db.prepare("SELECT dropbox_path AS p FROM asset_files WHERE asset_seq = 1 ORDER BY id").all().map((r) => r.p);

test("trả dở rồi tại đài sửa tiếp phiếu mới và phiếu cũ: không thành xung đột giả", async () => {
  const t = await setup();
  await t.start();
  const id = await t.newForm();
  await json(await t.edit(id, { title: "bản 1" }));
  await json(await t.edit("A1", { title: "A1 bản 1" }));
  dropLink(t.net);
  await json(await t.back(), 409);
  t.net.onCall = null;
  assert.equal(title(t.cloud, 1002), "bản 1");

  await json(await t.edit(id, { title: "bản 2" }));
  await json(await t.edit("A1", { title: "A1 bản 2" }));
  assert.equal((await json(await t.back())).done, true);
  assert.deepEqual([title(t.cloud, 1002), title(t.cloud, 1)], ["bản 2", "A1 bản 2"]);
});

test("trả dở rồi cloud sửa phiếu mới đã đưa lên: được chọn bản tại đài", async () => {
  const t = await setup();
  await t.start();
  const id = await t.newForm();
  await json(await t.edit(id, { title: "phiếu mới" }));
  dropLink(t.net);
  await json(await t.back(), 409);
  t.net.onCall = null;
  editCloud(t.cloud, 1002, "cloud sửa tiếp");
  await json(await t.edit(id, { title: "đài sửa tiếp" }));

  const first = await json(await t.back());
  assert.deepEqual(first.conflicts.map((c) => [c.id, c.canTakeLocal]), [["A1002", true]]);
  assert.equal((await json(await t.back(pick(first.conflicts, "local")))).done, true);
  assert.equal(title(t.cloud, 1002), "đài sửa tiếp");
});

test("phát lại đã lên cloud rồi bị xóa tại đài: lần trả sau xóa cả trên cloud", async () => {
  const t = await setup();
  t.cloud.exec(
    "UPDATE asset_forms SET status='hoan_thanh', duration_sec=60, air_date='2099-01-01', air_time='08:00', air_start='2099-01-01 08:00:00', air_end='2099-01-01 08:01:00' WHERE seq=1",
  );
  await t.sync.cycle();
  await t.start();
  await json(await t.call("/api/forms/A1/reruns", t.admin, { method: "POST", body: { airDate: "2099-01-02", airTime: "09:00" } }), 201);
  dropLink(t.net);
  await json(await t.back(), 409);
  t.net.onCall = null;
  const { id } = t.local.prepare("SELECT id FROM reruns").get();
  await json(await t.call(`/api/forms/A1/reruns/${id}`, t.admin, { method: "DELETE" }));
  assert.equal((await json(await t.back())).done, true);
  assert.equal(t.cloud.prepare("SELECT COUNT(*) AS n FROM reruns").get().n, 0);
});

test("chọn bản tại đài không làm sống lại file cloud đã thay, và lưu bản cloud bị đè", async () => {
  const t = await setup();
  addFile(t.cloud, 1, "cu");
  await t.sync.cycle();
  await t.start();
  await json(await t.edit("A1", { title: "tại đài chỉ sửa tiêu đề" }));
  t.cloud.exec("DELETE FROM asset_files");
  addFile(t.cloud, 2, "moi"); // cloud upload bản mới, bản cũ bị xóa khỏi Dropbox

  const first = await json(await t.back());
  const done = await json(await t.back(pick(first.conflicts, "local")));
  assert.equal(title(t.cloud, 1), "tại đài chỉ sửa tiêu đề");
  assert.deepEqual(paths(t.cloud), ["/2026/moi.docx"]);
  assert.equal(JSON.parse(readFileSync(done.report, "utf8")).replaced[0].cloud.form.title, "phiếu trên cloud");
});

test("chọn bản tại đài vẫn giữ đường dẫn file mà cloud đã đổi tên", async () => {
  const t = await setup();
  addFile(t.cloud, 1, "kenh-cu");
  await t.sync.cycle();
  await t.start();
  await json(await t.edit("A1", { title: "tại đài sửa" }));
  t.cloud.exec("UPDATE asset_files SET dropbox_path = '/2026/kenh-moi.docx', file_name = 'kenh-moi.docx'; UPDATE asset_forms SET channel_id = 2, updated_at = 'z' WHERE seq = 1");

  const first = await json(await t.back());
  await json(await t.back(pick(first.conflicts, "local")));
  assert.deepEqual(paths(t.cloud), ["/2026/kenh-moi.docx"]);
});

test("D1 trục trặc lúc ghi thì báo thử lại, không ép bỏ bản tại đài", async () => {
  const t = await setup();
  await t.start();
  await json(await t.edit("A1", { title: "tại đài" }));
  const real = t.env.DB.batch;
  t.env.DB.batch = async (statements) => {
    if (statements.length === 1) throw new Error("D1_ERROR: Network connection lost");
    return real(statements);
  };
  const r = await json(await t.back(), 409);
  assert.match(r.error, /A1/);
  assert.equal(locked(t.cloud), 0);
  t.env.DB.batch = real;
  assert.equal((await json(await t.back())).done, true);
  assert.equal(title(t.cloud, 1), "tại đài");
});

test("về chế độ chờ phải đợi thao tác ghi đang dở", async () => {
  const t = await setup();
  await t.start();
  const s = await json(await t.call("/api/uploads/start", t.admin, { method: "POST", body: { formId: "A1", kind: "script", name: "x.docx", size: 4 } }));
  const dropbox = globalThis.fetch;
  let release;
  const held = new Promise((done) => (release = done));
  let reached;
  const waiting = new Promise((done) => (reached = done));
  globalThis.fetch = async (input, init) => {
    if (String(input).endsWith("/upload_session/finish")) {
      reached();
      await held;
    }
    return dropbox(input, init);
  };
  try {
    const finish = t.call(`/api/uploads/${s.uploadId}/finish`, t.admin, { method: "POST", body: {} });
    await waiting;
    const stop = t.call("/api/local/mode", t.admin, { method: "POST", body: { mode: "cho" } });
    setTimeout(release, 300);
    assert.equal((await finish).status, 200);
    assert.equal((await stop).status, 409); // upload đã ghi xong nên giờ có dữ liệu, phải trả về
    assert.equal(t.mode.current(), "du_phong");
  } finally {
    globalThis.fetch = dropbox;
  }
});
