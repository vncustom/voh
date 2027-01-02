// Kiểm tra máy cài bản dự phòng: .env, bản build, cổng, Cloudflare, Dropbox, SSO, SQL Server.
//   node local/check.mjs          kiểm tra hết; mã thoát 1 = có dòng LỖI, phải sửa rồi mới dùng được
//   node local/check.mjs --init   tạo .env từ local/.env.example nếu chưa có (mã thoát 3 = vừa tạo)
//   node local/check.mjs --port   in cổng ghi trong .env
//   node local/check.mjs --mode   mã thoát 2 = máy đang ở chế độ Dự phòng
// Chỉ đọc, không ghi gì lên Cloudflare, Dropbox hay SQL Server.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(fileURLToPath(import.meta.url), "../..");
const NODE_MIN = [22, 19];
const timeout = () => AbortSignal.timeout(10_000);

/** Tạo .env từ file mẫu, sinh sẵn SESSION_SECRET. Đã có .env thì giữ nguyên, trả về false. */
export function initEnv(envFile, template = join(ROOT, "local/.env.example")) {
  if (existsSync(envFile)) return false;
  const secret = randomBytes(32).toString("base64url");
  writeFileSync(envFile, readFileSync(template, "utf8").replace(/^SESSION_SECRET=[^\r\n]*/m, `SESSION_SECRET=${secret}`), { flag: "wx" });
  return true;
}

/** Cổng đang trống, đang là chính bản dự phòng, hay bị chương trình khác giữ. */
async function portState(port) {
  const free = await new Promise((done) => {
    const server = createServer();
    server.once("error", () => done(false));
    server.listen(port, "0.0.0.0", () => server.close(() => done(true)));
  });
  if (free) return "free";
  try {
    const health = await (await fetch(`http://127.0.0.1:${port}/api/health`, { signal: timeout() })).json();
    return health.ok && "channels" in health ? "ours" : "other";
  } catch {
    return "other";
  }
}

/** Tên máy đang được ghi voh.* ("" nếu chưa có máy nào). */
async function sqlWriter(env) {
  const { default: sql } = await import("mssql");
  const [address, port] = env("MSSQL_SERVER").split(",").map((x) => x.trim());
  const [server, instanceName] = address.split("\\");
  const pool = new sql.ConnectionPool({
    server,
    port: port ? Number(port) : undefined,
    database: env("MSSQL_DATABASE", "DangKyPhatSong"),
    user: env("MSSQL_USER", "web_htv"),
    password: env("MSSQL_PASSWORD"),
    connectionTimeout: 10_000,
    options: { encrypt: true, trustServerCertificate: env("MSSQL_TRUST_CERT", "1") === "1", instanceName },
  });
  await pool.connect();
  try {
    const r = await pool.request().query(
      "IF OBJECT_ID(N'voh.sync_meta', N'U') IS NULL SELECT N'' AS w ELSE SELECT [value] AS w FROM voh.sync_meta WHERE [name] = N'writer'",
    );
    return r.recordset?.[0]?.w ?? "";
  } finally {
    await pool.close();
  }
}

/** Trả về danh sách [mức, nội dung]; mức: "OK" | "LƯU Ý" | "LỖI". Các tham số thay được khi test. */
export async function runChecks({
  values = process.env,
  root = ROOT,
  call = fetch,
  writer = sqlWriter,
  port: checkPort = portState,
  version = process.versions.node,
  machine = hostname(),
} = {}) {
  const env = (name, fallback = "") => (values[name] ?? fallback).trim() || fallback;
  const out = [];
  const ok = (text) => out.push(["OK", text]);
  const note = (text) => out.push(["LƯU Ý", text]);
  const bad = (text) => out.push(["LỖI", text]);

  const [major, minor] = version.split(".").map(Number);
  if (major > NODE_MIN[0] || (major === NODE_MIN[0] && minor >= NODE_MIN[1])) ok(`Node.js ${version}`);
  else bad(`Node.js ${version} quá cũ, cần ${NODE_MIN.join(".")} trở lên`);

  if (existsSync(join(root, "dist-local/server/main.js")) && existsSync(join(root, "dist-local/web/index.html"))) ok("Đã build");
  else bad("Chưa build: chạy npm run local:build");

  const short = ["SESSION_SECRET", "SYNC_KEY"].filter((n) => env(n).length < 32);
  const missing = ["HTV_SSO_SECRET", "HTV_SSO_SERVER_URL", "CLOUD_URL", "DROPBOX_APP_KEY", "DROPBOX_APP_SECRET", "DROPBOX_REFRESH_TOKEN"].filter((n) => !env(n));
  for (const n of short) bad(`.env: ${n} chưa điền hoặc ngắn hơn 32 ký tự`);
  for (const n of missing) bad(`.env: chưa điền ${n}`);
  if (!short.length && !missing.length) ok(".env đã điền đủ");

  const appUrl = env("HTV_SSO_APP_URL");
  if (!appUrl) note("HTV_SSO_APP_URL để trống: đăng nhập xong sẽ quay về đúng địa chỉ người dùng đang gõ");
  else if (/\/\/(localhost|127\.)/.test(appUrl)) note("HTV_SSO_APP_URL đang là localhost: máy khác trong LAN sẽ không đăng nhập được");

  const port = Number(env("LOCAL_PORT", "8005"));
  const state = await checkPort(port);
  if (state === "free") ok(`Cổng ${port} còn trống`);
  else if (state === "ours") ok(`Bản dự phòng đang chạy ở cổng ${port}`);
  else bad(`Cổng ${port} đang bị chương trình khác dùng (đổi LOCAL_PORT trong .env)`);

  const cloud = env("CLOUD_URL").replace(/\/+$/, "");
  if (cloud && !/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)[:/]?)/.test(cloud)) bad("CLOUD_URL phải bắt đầu bằng https://");
  else if (cloud && env("SYNC_KEY").length >= 32) {
    try {
      const res = await call(`${cloud}/api/sync/v1/head`, {
        headers: { Authorization: `Bearer ${env("SYNC_KEY")}` },
        redirect: "error",
        signal: timeout(),
      });
      if (res.ok) ok("Cloudflare: gọi được, SYNC_KEY đúng");
      else if (res.status === 401) bad("Cloudflare từ chối SYNC_KEY (khác với secret trên Cloudflare)");
      else if (res.status === 404) note("Cloudflare chưa bật đồng bộ (chưa triển khai bản mới hoặc chưa đặt secret SYNC_KEY)");
      else note(`Cloudflare trả lỗi ${res.status}`);
    } catch (e) {
      note(`Không gọi được Cloudflare (${e.cause?.code ?? e.name})`);
    }
  }

  if (env("DROPBOX_APP_KEY") && env("DROPBOX_APP_SECRET") && env("DROPBOX_REFRESH_TOKEN")) {
    try {
      const res = await call("https://api.dropbox.com/oauth2/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: env("DROPBOX_REFRESH_TOKEN"),
          client_id: env("DROPBOX_APP_KEY"),
          client_secret: env("DROPBOX_APP_SECRET"),
        }),
        signal: timeout(),
      });
      if (res.ok) ok("Dropbox: khóa dùng được");
      else if (res.status === 400 || res.status === 401) bad("Dropbox từ chối khóa (xem lại 3 dòng DROPBOX_*)");
      else note(`Dropbox trả lỗi ${res.status}`);
    } catch (e) {
      note(`Không gọi được Dropbox (${e.cause?.code ?? e.name})`);
    }
  }

  for (const server of env("HTV_SSO_SERVER_URL").split(",").map((u) => u.trim().replace(/\/+$/, "")).filter(Boolean)) {
    try {
      await call(`${server}/sso/session?username=_kiemtra&sver=0`, { signal: timeout() });
      ok(`SSO ${server}: gọi được`);
    } catch (e) {
      note(`Không gọi được SSO ${server} (${e.cause?.code ?? e.name})`);
    }
  }

  if (!env("MSSQL_SERVER")) note("MSSQL_SERVER để trống: dữ liệu không được chép sang SQL Server");
  else if (!env("MSSQL_PASSWORD")) bad(".env: chưa điền MSSQL_PASSWORD");
  else {
    try {
      const owner = await writer(env);
      if (owner && owner !== machine && env("MSSQL_TAKEOVER") !== "1") {
        note(`SQL Server: máy '${owner}' đang được ghi voh.*, máy này sẽ không ghi. Đặt MSSQL_TAKEOVER=1 và tắt đồng bộ ở máy kia`);
      } else ok("SQL Server: đăng nhập được");
    } catch (e) {
      note(`Không dùng được SQL Server: ${String(e.message).slice(0, 200)}`);
    }
  }
  return out;
}

function inBackupMode(dbFile, DatabaseSync) {
  if (!existsSync(dbFile)) return false;
  try {
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
      return db.prepare("SELECT value FROM local_state WHERE name = 'mode'").get()?.value === "du_phong";
    } finally {
      db.close();
    }
  } catch {
    return false; // chưa từng đồng bộ
  }
}

async function main(arg) {
  const envFile = process.env.LOCAL_ENV_FILE ?? join(ROOT, ".env");
  if (arg === "--init") {
    if (!initEnv(envFile)) return 0;
    console.log(`Đã tạo ${envFile}`);
    return 3;
  }
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  if (arg === "--port") {
    console.log(Number(process.env.LOCAL_PORT?.trim() || 8005));
    return 0;
  }
  if (arg === "--mode") {
    const { DatabaseSync } = await import("node:sqlite");
    return inBackupMode(resolve(ROOT, process.env.LOCAL_DB?.trim() || "data-local/dkps-audio.db"), DatabaseSync) ? 2 : 0;
  }
  if (!existsSync(envFile)) {
    console.log(`LỖI    Chưa có ${envFile}: chạy setup.bat`);
    return 1;
  }
  const results = await runChecks();
  for (const [level, text] of results) console.log(`${level.padEnd(6)} ${text}`);
  return results.some(([level]) => level === "LỖI") ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exitCode = await main(process.argv[2]);
