// Bộ kiểm tra trước khi cài (local/check.mjs) và file cấu hình mẫu.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { initEnv, runChecks } from "../check.mjs";

const dir = mkdtempSync(join(tmpdir(), "dkps-check-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
for (const f of ["dist-local/server/main.js", "dist-local/web/index.html"]) {
  mkdirSync(join(dir, f, ".."), { recursive: true });
  writeFileSync(join(dir, f), "");
}

const full = {
  SESSION_SECRET: "s".repeat(40),
  SYNC_KEY: "k".repeat(40),
  HTV_SSO_SECRET: "x",
  HTV_SSO_SERVER_URL: "http://sso.test",
  HTV_SSO_APP_URL: "http://10.1.1.211:8005",
  CLOUD_URL: "https://cloud.test",
  DROPBOX_APP_KEY: "a",
  DROPBOX_APP_SECRET: "b",
  DROPBOX_REFRESH_TOKEN: "c",
  MSSQL_SERVER: "db.test,1433",
  MSSQL_PASSWORD: "p",
};
const run = (values, o = {}) =>
  runChecks({ values, root: dir, version: "22.19.0", machine: "MAY-CAI", port: async () => "free", writer: async () => "", call: async () => new Response("{}"), ...o });
const of = (results, level) => results.filter(([l]) => l === level).map(([, text]) => text);

test("đủ cấu hình và gọi được mọi nơi thì không có dòng lỗi hay lưu ý", async () => {
  const r = await run(full);
  assert.deepEqual(of(r, "LỖI"), []);
  assert.deepEqual(of(r, "LƯU Ý"), []);
});

test("file mẫu: không chứa khóa bí mật; .env tạo từ mẫu có SESSION_SECRET ngẫu nhiên và báo đúng chỗ còn thiếu", async () => {
  const sample = readFileSync(new URL("../.env.example", import.meta.url), "utf8");
  assert.doesNotMatch(sample, /^[A-Z_]*(SECRET|PASSWORD|KEY|TOKEN)=[^\r\n]+/m);

  const file = join(dir, "moi.env");
  assert.equal(initEnv(file), true);
  const text = readFileSync(file, "utf8");
  const secret = /^SESSION_SECRET=([^\r\n]+)/m.exec(text)[1];
  assert.ok(secret.length >= 32);
  assert.equal(initEnv(file), false, "có rồi thì không ghi đè");
  assert.equal(readFileSync(file, "utf8"), text);

  const values = Object.fromEntries([...text.matchAll(/^([A-Z_]+)=([^\r\n]*)/gm)].map((m) => [m[1], m[2]]));
  const errors = of(await run(values), "LỖI").join("\n");
  for (const name of ["SYNC_KEY", "HTV_SSO_SECRET", "DROPBOX_REFRESH_TOKEN", "MSSQL_PASSWORD"]) assert.match(errors, new RegExp(name));
  assert.doesNotMatch(errors, /SESSION_SECRET|CLOUD_URL|HTV_SSO_SERVER_URL/);
});

test("khóa sai là lỗi; nơi chưa gọi được chỉ là lưu ý", async () => {
  const wrong = await run(full, { call: async (url) => new Response("{}", { status: url.includes("cloud.test") ? 401 : url.includes("dropbox") ? 400 : 200 }) });
  assert.equal(of(wrong, "LỖI").length, 2);

  const offline = await run(full, {
    call: async () => {
      throw new TypeError("fetch failed");
    },
    writer: async () => {
      throw new Error("Login failed");
    },
  });
  assert.deepEqual(of(offline, "LỖI"), []);
  assert.equal(of(offline, "LƯU Ý").length, 4); // Cloudflare, Dropbox, SSO, SQL Server

  const notDeployed = await run(full, { call: async (url) => new Response("{}", { status: url.includes("cloud.test") ? 404 : 200 }) });
  assert.deepEqual(of(notDeployed, "LỖI"), []);
  assert.match(of(notDeployed, "LƯU Ý")[0], /chưa bật đồng bộ/);
});

test("cổng bị chiếm, Node cũ, CLOUD_URL không mã hóa, máy khác đang ghi SQL", async () => {
  const r = await run({ ...full, CLOUD_URL: "http://cloud.test" }, { version: "20.11.0", port: async () => "other", writer: async () => "MAY-THU" });
  const errors = of(r, "LỖI").join("\n");
  assert.match(errors, /Node\.js 20/);
  assert.match(errors, /Cổng 8005/);
  assert.match(errors, /https/);
  assert.match(of(r, "LƯU Ý").join("\n"), /MAY-THU/);

  const taken = await run({ ...full, MSSQL_TAKEOVER: "1" }, { writer: async () => "MAY-THU" });
  assert.deepEqual(of(taken, "LƯU Ý"), []);
});
