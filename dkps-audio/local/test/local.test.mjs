// Test bản dự phòng trên bản đã build: npm run local:test
// Dùng SQLite trong bộ nhớ, Dashboard SSO giả; không gọi ra mạng.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createD1, createLocalApp, migrate, openDatabase } from "../../dist-local/server/app.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const SSO_SECRET = "sso-secret-chi-dung-trong-test-0123456789";
const SESSION_SECRET = "session-secret-chi-dung-trong-test-0123456789";
const BASE = "http://localhost:8005";

const b64url = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
function token(payload, secret = SSO_SECRET, alg = "HS256") {
  const head = `${b64url({ alg, typ: "JWT" })}.${b64url({ exp: Math.floor(Date.now() / 1000) + 600, ...payload })}`;
  return `${head}.${createHmac("sha256", secret).update(head).digest("base64url")}`;
}

function setup({ verifySlo = false, sloValid = () => true } = {}) {
  const db = openDatabase(":memory:");
  const applied = migrate(db, join(root, "migrations"));
  const app = createLocalApp({
    db,
    vars: { SESSION_SECRET, ADMIN_USERS: "lyhan", DROPBOX_APP_KEY: "", DROPBOX_APP_SECRET: "", DROPBOX_REFRESH_TOKEN: "" },
    sso: { secret: SSO_SECRET, servers: ["http://sso.test"], appUrl: "", verifySlo },
    webDir: join(root, "dist-local/web"),
    fetch: async () => Response.json({ valid: sloValid() }),
  });

  const call = (path, { method = "GET", cookie = "", body, headers = {} } = {}) =>
    app.fetch(
      new Request(BASE + path, {
        method,
        headers: {
          ...(cookie ? { Cookie: cookie } : {}),
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(method !== "GET" ? { "X-Requested-With": "dkps" } : {}),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );

  const ssoLogin = async (payload, secret, alg) => {
    const res = await app.fetch(
      new Request(`${BASE}/api/auth/sso`, { method: "POST", body: new URLSearchParams({ token: token(payload, secret, alg) }) }),
    );
    return { res, cookie: (res.headers.get("set-cookie") ?? "").split(";")[0] };
  };

  const addUser = (username, { roles = [], channelRoles = [], dsBan = "", dsVaiTro = "" } = {}) => {
    db.prepare("INSERT INTO users (username, full_name, ds_ban, ds_vai_tro) VALUES (?,?,?,?)").run(username, username, dsBan, dsVaiTro);
    for (const r of roles) db.prepare("INSERT INTO user_roles (username, role) VALUES (?,?)").run(username, r);
    for (const [role, channel] of channelRoles) db.prepare("INSERT INTO user_channel_roles (username, role, channel_id) VALUES (?,?,?)").run(username, role, channel);
  };

  return { db, app, applied, call, ssoLogin, addUser };
}

test("migrations chạy được trên SQLite của Node, chạy lại không làm gì", () => {
  const { db, applied } = setup();
  assert.ok(applied.length >= 12);
  assert.deepEqual(migrate(db, join(root, "migrations")), []);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM channels").get().n, 5);
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM frame_slots").get().n > 100);
});

test("lớp D1: tham số đánh số, meta, RETURNING, batch là một transaction", async () => {
  const d1 = createD1(openDatabase(":memory:"));
  await d1.prepare("CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, a TEXT UNIQUE, b INTEGER)").run();

  const ins = await d1.prepare("INSERT INTO t (a, b) VALUES (?, ?)").bind("x", true).run();
  assert.deepEqual(ins.meta, { changes: 1, last_row_id: 1 });
  assert.equal((await d1.prepare("INSERT INTO t (a) VALUES (?) RETURNING id").bind("y").first()).id, 2);
  assert.deepEqual(await d1.prepare("SELECT ?2 AS hai, ?1 AS mot, ?2 AS lai").bind(1, 2).first(), { hai: 2, mot: 1, lai: 2 });
  assert.equal(await d1.prepare("SELECT b FROM t WHERE a = ?").bind("x").first("b"), 1);
  assert.equal(await d1.prepare("SELECT 1 FROM t WHERE a = 'không có'").first(), null);
  assert.equal((await d1.prepare("UPDATE t SET b = 5 WHERE a = 'không có' RETURNING id").all()).meta.changes, 0);

  await assert.rejects(d1.batch([d1.prepare("INSERT INTO t (a) VALUES ('z')"), d1.prepare("INSERT INTO t (a) VALUES ('x')")]));
  assert.equal((await d1.prepare("SELECT COUNT(*) AS n FROM t").first()).n, 2);
});

test("đăng nhập SSO: token đúng thì có phiên, không bắt đổi mật khẩu", async () => {
  const { call, ssoLogin } = setup();
  assert.equal((await call("/api/auth/me")).status, 401);

  const { res, cookie } = await ssoLogin({ username: "LyHan" }); // không phân biệt hoa thường
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "/");
  assert.match(res.headers.get("set-cookie"), /HttpOnly/);
  assert.doesNotMatch(res.headers.get("set-cookie"), /Secure/); // LAN chạy http

  const me = await (await call("/api/auth/me", { cookie })).json();
  assert.equal(me.user.username, "lyhan");
  assert.equal(me.user.mustChangePw, false);
  assert.ok(me.user.roles.includes("admin"));
});

test("đăng nhập SSO: token sai, hết hạn, người lạ hoặc bị khóa đều bị từ chối", async () => {
  const { db, ssoLogin, addUser } = setup();
  addUser("khoa");
  db.prepare("UPDATE users SET active = 0 WHERE username = 'khoa'").run();

  const cases = [
    [{ username: "lyhan" }, "secret-sai", "HS256", "invalid"],
    [{ username: "lyhan" }, SSO_SECRET, "none", "invalid"],
    [{ username: "lyhan", exp: Math.floor(Date.now() / 1000) - 3600 }, SSO_SECRET, "HS256", "expired"],
    [{ username: "ai_do" }, SSO_SECRET, "HS256", "no_user"],
    [{ username: "khoa" }, SSO_SECRET, "HS256", "no_user"],
  ];
  for (const [payload, secret, alg, error] of cases) {
    const { res } = await ssoLogin(payload, secret, alg);
    assert.equal(res.headers.get("location"), `/?sso_error=${error}`);
    assert.equal(res.headers.get("set-cookie"), null);
  }
});

test("chuyển hướng sang Dashboard kèm địa chỉ quay về", async () => {
  const { call } = setup();
  const res = await call("/login/sso");
  assert.equal(res.headers.get("location"), `http://sso.test/login?next=${encodeURIComponent(`${BASE}/api/auth/sso`)}`);
});

test("không đăng nhập bằng mật khẩu, trang thử nghiệm M0 bị khóa", async () => {
  const { call } = setup();
  assert.equal((await call("/api/auth/login", { method: "POST", body: { username: "lyhan", password: "x" } })).status, 404);
  assert.equal((await call("/api/auth/change-password", { method: "POST", body: {} })).status, 404);
  assert.equal((await call("/api/spike/pbkdf2", { headers: { "X-Spike-Key": "" } })).status, 403);
});

test("đăng xuất ở Dashboard thì phiên ở đây cũng hết", async () => {
  let valid = true;
  const { call, ssoLogin } = setup({ verifySlo: true, sloValid: () => valid });

  const a = await ssoLogin({ username: "lyhan", sver: 1 });
  assert.equal((await call("/api/auth/me", { cookie: a.cookie })).status, 200);

  valid = false;
  const b = await ssoLogin({ username: "lyhan", sver: 2 }); // sver khác: chưa có kết quả kiểm tra nào được nhớ
  const res = await call("/api/auth/me", { cookie: b.cookie });
  assert.equal(res.status, 401);
  assert.match(res.headers.get("set-cookie"), /dkps_sid=;/);
});

test("trọn quy trình một phiếu trực tiếp: tạo, gửi, duyệt 3 bước, xem lịch", async () => {
  const { db, call, ssoLogin, addUser } = setup();
  addUser("bientap", { roles: ["bien_tap_audio"], dsBan: "Ban A" });
  addUser("truongban", { dsBan: "Ban A", dsVaiTro: "truong_ban" });
  addUser("kiemtra", { channelRoles: [["kiem_tra_ps", 1]] });
  addUser("duyet", { channelRoles: [["duyet_ps", 1]] });
  const as = async (username) => (await ssoLogin({ username })).cookie;
  const [bientap, truongban, kiemtra, duyet] = [await as("bientap"), await as("truongban"), await as("kiemtra"), await as("duyet")];

  const json = async (res, status = 200) => {
    const body = await res.json();
    assert.equal(res.status, status, JSON.stringify(body));
    return body;
  };

  const { id } = await json(await call("/api/forms", { method: "POST", cookie: bientap, body: {} }), 201);
  const programId = db.prepare("SELECT program_id FROM program_channels WHERE channel_id = 1 LIMIT 1").get().program_id;
  const airDate = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
  await json(
    await call(`/api/forms/${id}`, {
      method: "PATCH",
      cookie: bientap,
      body: { channelId: 1, programId, title: "Phiếu thử bản dự phòng", sapo: "Thử", airDate, airTime: "08:00", radioType: "truc_tiep", endTime: "08:30" },
    }),
  );

  // kịch bản đã upload (upload thật đi thẳng lên Dropbox, không thử ở đây)
  const seq = Number(id.slice(1));
  db.prepare(
    "INSERT INTO asset_files (asset_seq, kind, version, original_name, dropbox_path, status, is_current, uploaded_by, uploaded_at) VALUES (?, 'script', 1, 'a.docx', '/a.docx', 'ready', 1, 'bientap', ?)",
  ).run(seq, new Date().toISOString());

  const decide = (cookie) => call(`/api/review/${id}/decide`, { method: "POST", cookie, body: { result: "dat" } });
  assert.equal((await json(await call(`/api/forms/${id}/submit`, { method: "POST", cookie: bientap, body: {} }))).status, "cho_duyet_nd");
  assert.equal((await json(await decide(truongban))).status, "da_duyet_nd");
  assert.equal((await json(await call(`/api/forms/${id}/submit`, { method: "POST", cookie: bientap, body: {} }))).status, "cho_duyet_ps");
  assert.equal((await json(await decide(kiemtra))).status, "dat_chuan");
  assert.equal((await json(await decide(duyet))).status, "hoan_thanh");

  // các màn hình chính đọc được, không lỗi SQL
  const admin = await as("lyhan");
  const nextDay = new Date(Date.parse(airDate) + 86400_000).toISOString().slice(0, 10);
  for (const path of [
    "/api/health",
    "/api/forms",
    `/api/forms/${id}`,
    "/api/forms/meta",
    "/api/forms/export",
    `/api/schedule?start=${airDate}&end=${nextDay}`,
    `/api/schedule/${id}`,
    "/api/review/queue",
    "/api/review/done",
    "/api/review/count",
    "/api/users",
    "/api/devices",
    "/api/admin/audit",
    "/api/frame?channelId=1",
  ]) {
    const res = await call(path, { cookie: admin });
    assert.equal(res.status, 200, `${path} -> ${res.status} ${await res.clone().text()}`);
  }
  const schedule = await (await call(`/api/schedule?start=${airDate}&end=${nextDay}`, { cookie: admin })).text();
  assert.match(schedule, /Phiếu thử bản dự phòng/);
});

test("giao diện: trang chính, đường dẫn SPA, header bảo mật, không thoát ra ngoài thư mục", async () => {
  const { call } = setup();
  const home = await call("/schedule");
  assert.equal(home.status, 200);
  assert.match(home.headers.get("content-type"), /text\/html/);
  assert.match(home.headers.get("content-security-policy"), /default-src 'self'/);
  assert.equal((await call("/assets/khong-co.js")).status, 404);
  const escape = await call("/..%2F..%2Fpackage.json");
  assert.doesNotMatch(await escape.text(), /"devDependencies"/);
});
