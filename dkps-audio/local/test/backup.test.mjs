// Test chế độ Dự phòng: cắt đường tới "cloud" rồi làm trọn một phiếu tại máy, kể cả upload (Dropbox giả).
// Không gọi ra mạng.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { cloudWorker, createD1, createLocalApp, createMirror, createMode, createPull, createSync, migrate, openDatabase } from "../../dist-local/server/app.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const KEY = "khoa-chi-dung-trong-test-0123456789abcdef";
const QC_CHECKS = ["standard", "mp3_duration", "phase", "silence", "channel_loss"];

const fresh = () => {
  const db = openDatabase(":memory:");
  migrate(db, join(root, "migrations"));
  return db;
};

/** Dropbox giả: đủ cho upload, xem file và xóa; ghi lại những gì bị xóa. */
function fakeDropbox() {
  const deleted = [];
  let session = 0;
  const fetch = async (input, init = {}) => {
    const url = String(input);
    const arg = () => JSON.parse(init.headers["Dropbox-API-Arg"]);
    if (url.endsWith("/oauth2/token")) return Response.json({ access_token: "t", expires_in: 14400, scope: "files.content.write files.metadata.read" });
    if (url.endsWith("/upload_session/start")) return Response.json({ session_id: `s${++session}` });
    if (url.endsWith("/upload_session/finish")) return Response.json({ path_display: arg().commit.path, size: arg().cursor.offset, content_hash: "h" });
    if (url.endsWith("/files/get_temporary_link")) return Response.json({ link: `https://link.test/?p=${encodeURIComponent(JSON.parse(init.body).path)}`, metadata: {} });
    if (url.startsWith("https://link.test/")) return new Response(new Uint8Array(url.includes(".mp3") ? [0x49, 0x44, 0x33, 4] : [0x50, 0x4b, 3, 4]));
    if (url.endsWith("/files/delete_v2")) {
      deleted.push(JSON.parse(init.body).path);
      return Response.json({});
    }
    throw new Error(`không ngờ tới: ${url}`);
  };
  return { fetch, deleted };
}

async function setup({ mirror = null } = {}) {
  const cloud = fresh();
  const local = fresh();
  const net = { down: false };
  const env = { DB: createD1(cloud), SYNC_KEY: KEY };
  const pull = createPull({
    db: local,
    url: "https://cloud.test",
    key: KEY,
    fetch: async (url, init) => {
      if (net.down) throw new Error("fetch failed");
      return cloudWorker.fetch(new Request(url, { headers: init.headers }), env, {});
    },
  });

  const addUser = (username, { roles = [], channelRoles = [], dsBan = "", dsVaiTro = "" } = {}) => {
    cloud.prepare("INSERT INTO users (username, full_name, ds_ban, ds_vai_tro) VALUES (?,?,?,?)").run(username, username, dsBan, dsVaiTro);
    for (const r of roles) cloud.prepare("INSERT INTO user_roles (username, role) VALUES (?,?)").run(username, r);
    for (const [role, channel] of channelRoles) cloud.prepare("INSERT INTO user_channel_roles (username, role, channel_id) VALUES (?,?,?)").run(username, role, channel);
  };
  addUser("bientap", { roles: ["bien_tap_audio"], dsBan: "Ban A" });
  addUser("truongban", { dsBan: "Ban A", dsVaiTro: "truong_ban" });
  addUser("kiemtra", { channelRoles: [["kiem_tra_ps", 1]] });
  addUser("duyet", { channelRoles: [["duyet_ps", 1]] });
  const addCloudForm = (title) => cloud.prepare("INSERT INTO asset_forms (created_by, created_at, updated_by, updated_at, title) VALUES ('lyhan','a','lyhan','a',?) RETURNING seq").get(title).seq;
  addCloudForm("phiếu trên cloud");

  const mode = createMode(local);
  const sync = createSync({ db: local, pull, mirror });
  const app = createLocalApp({
    db: local,
    vars: { SESSION_SECRET: KEY, ADMIN_USERS: "lyhan", DROPBOX_APP_KEY: "k", DROPBOX_APP_SECRET: "s", DROPBOX_REFRESH_TOKEN: "r" },
    sso: { secret: KEY, servers: ["http://sso.test"], appUrl: "", verifySlo: false },
    webDir: join(root, "dist-local/web"),
    sync: { mode, status: sync.status },
  });

  const call = (path, cookie, { method = "GET", body, csrf = true } = {}) =>
    app.fetch(
      new Request(`http://localhost${path}`, {
        method,
        headers: { Cookie: cookie ?? "", ...(csrf ? { "X-Requested-With": "dkps" } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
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
  const setMode = (cookie, to, options) => call("/api/local/mode", cookie, { method: "POST", body: { mode: to }, ...options });

  return { cloud, local, net, pull, mode, sync, app, call, login, setMode, addCloudForm };
}

const json = async (res, status = 200) => {
  const body = await res.json();
  assert.equal(res.status, status, JSON.stringify(body));
  return body;
};

test("mất Cloudflare: chuyển sang Dự phòng rồi làm trọn một phiếu, upload và duyệt 3 bước", async (t) => {
  const dropbox = fakeDropbox();
  const realFetch = globalThis.fetch;
  globalThis.fetch = dropbox.fetch;
  t.after(() => (globalThis.fetch = realFetch));

  const pushed = [];
  const mirror = { push: async (db) => (pushed.push(db.prepare("SELECT seq FROM asset_forms ORDER BY seq").all().map((r) => r.seq)), { full: false, rows: 0 }), reset: async () => {} };
  const { local, net, sync, call, login, setMode } = await setup({ mirror });
  await sync.cycle();

  net.down = true;
  await sync.cycle();
  const [admin, bientap, truongban, kiemtra, duyet] = [await login("lyhan"), await login("bientap"), await login("truongban"), await login("kiemtra"), await login("duyet")];
  const post = (path, cookie, body = {}) => call(path, cookie, { method: "POST", body });

  // chưa chuyển chế độ thì vẫn chỉ xem; mọi người đều thấy là đang mất Cloudflare
  await json(await post("/api/forms", bientap), 409);
  const before = await json(await call("/api/local/mode", bientap));
  assert.equal(before.mode, "cho");
  assert.equal(before.cloud.ok, false);
  assert.ok(before.cloud.at);

  await json(await setMode(bientap, "du_phong"), 403);
  await json(await setMode(admin, "du_phong", { csrf: false }), 403);
  await json(await setMode(admin, "linh tinh"), 400);
  const on = await json(await setMode(admin, "du_phong"));
  assert.deepEqual([on.mode, on.by, on.changes], ["du_phong", "lyhan", 0]);

  // số phiếu nhảy cách 1000: cloud đang A1 thì ở đây cấp từ A1002
  const { id } = await json(await post("/api/forms", bientap), 201);
  assert.equal(id, "A1002");

  const programId = local.prepare("SELECT program_id FROM program_channels WHERE channel_id = 1 LIMIT 1").get().program_id;
  const airDate = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
  await json(
    await call(`/api/forms/${id}`, bientap, { method: "PATCH", body: { channelId: 1, programId, title: "Phiếu làm lúc mất Cloudflare", sapo: "Thử", airDate, airTime: "08:00" } }),
  );

  const upload = async (kind, name, extra = {}) => {
    const s = await json(await post("/api/uploads/start", bientap, { formId: id, kind, name, size: 4 }));
    return json(await post(`/api/uploads/${s.uploadId}/finish`, bientap, extra));
  };
  await upload("script", "kich ban.docx");
  const first = await upload("tape", "bang.mp3", { durationSec: 90, md5: "a".repeat(32) });
  assert.ok(first.fileId > 1000);
  const second = await upload("tape", "bang.mp3", { durationSec: 95, md5: "b".repeat(32) });
  assert.equal(second.version, 2);
  assert.deepEqual(dropbox.deleted, []); // lúc dự phòng không xóa file nào trên Dropbox

  // kiểm tra kỹ thuật (trình duyệt đo rồi gửi kết quả) cũng ghi được
  const check = { status: "PASS", message: "", issues: [] };
  const checks = Object.fromEntries(QC_CHECKS.map((name) => [name, check]));
  await json(await call(`/api/files/${second.fileId}/qc`, bientap, { method: "PUT", body: { checks } }));

  const submit = () => post(`/api/forms/${id}/submit`, bientap);
  const decide = (cookie) => post(`/api/review/${id}/decide`, cookie, { result: "dat" });
  assert.equal((await json(await submit())).status, "cho_duyet_nd");
  assert.equal((await json(await decide(truongban))).status, "da_duyet_nd");
  assert.equal((await json(await submit())).status, "cho_duyet_ps");
  assert.equal((await json(await decide(kiemtra))).status, "dat_chuan");
  assert.equal((await json(await decide(duyet))).status, "hoan_thanh");
  const nextDay = new Date(Date.parse(airDate) + 86400_000).toISOString().slice(0, 10);
  assert.match(await (await call(`/api/schedule?start=${airDate}&end=${nextDay}`, admin)).text(), /Phiếu làm lúc mất Cloudflare/);

  // quản trị bị khóa, chỉ quy trình phiếu được ghi
  for (const path of ["/api/users", "/api/admin/channels", "/api/frame/slots", "/api/devices"]) await json(await post(path, admin), 409);

  // SQL Server vẫn được đẩy trong lúc dự phòng
  await sync.cycle();
  assert.deepEqual(pushed.at(-1), [1, 1002]);

  // đã làm dữ liệu thì không được về chế độ chờ
  const refused = await json(await setMode(admin, "cho"), 409);
  assert.match(refused.error, /chưa đưa về Cloudflare/);
  assert.ok((await json(await call("/api/local/mode", admin))).changes > 0);
});

test("Dự phòng: cloud sống lại cũng không kéo đè, khởi động lại vẫn giữ chế độ và thay đổi", async () => {
  const { local, net, pull, mode, sync, call, login, setMode, addCloudForm } = await setup();
  await sync.cycle();
  const admin = await login("lyhan");
  await json(await setMode(admin, "du_phong"));
  const { id } = await json(await call("/api/forms", admin, { method: "POST", body: {} }), 201);
  const changes = mode.info().changes;
  assert.ok(changes > 0);

  net.down = true;
  await sync.cycle();
  assert.equal(sync.status().cloud.ok, false);
  net.down = false;
  addCloudForm("cloud làm thêm trong lúc đó");
  await sync.cycle();
  assert.equal(sync.status().cloud.ok, true); // báo được là Cloudflare đã sống lại
  assert.deepEqual(local.prepare("SELECT seq FROM asset_forms ORDER BY seq").all().map((r) => r.seq), [1, Number(id.slice(1))]);

  // "khởi động lại": dựng lại trên cùng cơ sở dữ liệu
  const again = createMode(local);
  assert.equal(again.current(), "du_phong");
  assert.equal(again.info().changes, changes);
  await createSync({ db: local, pull, mirror: null }).cycle();
  assert.equal(local.prepare("SELECT COUNT(*) AS n FROM asset_forms").get().n, 2);
});

test("SQL Server có đẩy và dọn change_log thì danh sách thay đổi vẫn còn nguyên", async () => {
  const query = async () => [];
  const mirror = createMirror({ writer: "may-a", connect: async () => ({ query, transaction: (fn) => fn(query), close: async () => {} }) });
  const { local, mode, sync, call, login, setMode } = await setup({ mirror });
  await sync.cycle();
  const admin = await login("lyhan");
  await json(await setMode(admin, "du_phong"));
  await json(await call("/api/forms", admin, { method: "POST", body: {} }), 201);
  const changes = mode.info().changes;
  await sync.cycle();
  assert.equal(local.prepare("SELECT COUNT(*) AS n FROM change_log").get().n, 0);
  assert.equal(mode.info().changes, changes);
});

test("vào rồi ra mà chưa làm gì: số đánh trả về như cũ, đồng bộ tiếp; chưa đồng bộ thì không cho vào", async () => {
  const { local, sync, login, setMode, addCloudForm, mode } = await setup();
  assert.throws(() => mode.start("lyhan"), /Chưa đồng bộ được lần nào/);
  await sync.cycle();
  const seq = () => local.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'asset_forms'").get().seq;
  const before = seq();
  const admin = await login("lyhan");
  await json(await setMode(admin, "du_phong"));
  assert.equal(seq(), before + 1000);
  await json(await setMode(admin, "du_phong")); // bấm hai lần không nhảy hai lần
  assert.equal(seq(), before + 1000);
  await json(await setMode(admin, "cho"));
  assert.equal(seq(), before);
  addCloudForm("sau khi quay về");
  await sync.cycle();
  assert.equal(local.prepare("SELECT COUNT(*) AS n FROM asset_forms").get().n, 2);
});

test("chuyển chế độ đúng lúc đang kéo dở thì lượt kéo đó không ghi gì", async () => {
  const { cloud, local, pull, mode, addCloudForm } = await setup();
  await pull();
  addCloudForm("đang trên đường về");
  const running = pull(); // dừng ở lần chờ mạng đầu tiên
  mode.start("lyhan");
  assert.deepEqual(await running, { full: false, rows: 0 });
  assert.equal(local.prepare("SELECT COUNT(*) AS n FROM asset_forms").get().n, 1);
  assert.equal(cloud.prepare("SELECT COUNT(*) AS n FROM asset_forms").get().n, 2);
});
