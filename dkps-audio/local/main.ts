// Điểm khởi động bản dự phòng: đọc .env, mở SQLite, chạy migrations, mở cổng HTTP trong LAN.
// Build rồi chạy: npm run local:build && npm run local:start
import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createLocalApp, createMirror, createMode, createPull, createReturn, createSync, migrate, mssqlConnect, openDatabase } from "./app";
import { serve } from "./server";

// file này sau khi build nằm ở dist-local/server/
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const envFile = process.env.LOCAL_ENV_FILE ?? join(root, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile); // biến đã đặt sẵn trong môi trường được ưu tiên

const env = (name: string, fallback = "") => (process.env[name] ?? fallback).trim();

const sessionSecret = env("SESSION_SECRET");
if (sessionSecret.length < 32) {
  console.error(`Thiếu SESSION_SECRET (tối thiểu 32 ký tự) trong ${envFile}. Xem local/.env.example.`);
  process.exit(1);
}

const dbFile = resolve(root, env("LOCAL_DB", "data-local/dkps-audio.db"));
const db = openDatabase(dbFile);
const applied = migrate(db, join(root, "migrations"));
if (applied.length) console.log(`Đã chạy migration: ${applied.join(", ")}`);

const sso = {
  secret: env("HTV_SSO_SECRET"),
  servers: env("HTV_SSO_SERVER_URL").split(",").map((u) => u.trim().replace(/\/+$/, "")).filter(Boolean),
  appUrl: env("HTV_SSO_APP_URL").replace(/\/+$/, ""),
  verifySlo: env("HTV_SSO_VERIFY_SLO", "1") === "1",
};
if (!sso.secret || !sso.servers.length) console.warn("Chưa cấu hình HTV_SSO_SECRET / HTV_SSO_SERVER_URL: chưa đăng nhập được.");

// Đồng bộ: chỉ chạy khi có CLOUD_URL. Có CLOUD_URL thì web local chỉ xem, trừ khi admin chuyển sang Dự phòng.
const cloudUrl = env("CLOUD_URL").replace(/\/+$/, "");
function startSync() {
  const key = env("SYNC_KEY");
  const target = new URL(cloudUrl);
  if (target.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(target.hostname)) {
    console.error("CLOUD_URL phải bắt đầu bằng https:// (dữ liệu và khóa đi trên mạng). Không đồng bộ.");
    return null;
  }
  if (key.length < 32) {
    console.error("Thiếu SYNC_KEY (tối thiểu 32 ký tự, giống secret trên Cloudflare). Không đồng bộ.");
    return null;
  }
  let mirror = null;
  if (env("MSSQL_SERVER") && !env("MSSQL_PASSWORD")) console.warn("Chưa điền MSSQL_PASSWORD: chưa ghi sang SQL Server.");
  else if (env("MSSQL_SERVER")) {
    mirror = createMirror({
      writer: hostname(),
      takeover: env("MSSQL_TAKEOVER") === "1",
      connect: mssqlConnect({
        server: env("MSSQL_SERVER"),
        database: env("MSSQL_DATABASE", "DangKyPhatSong"),
        user: env("MSSQL_USER", "web_htv"),
        password: env("MSSQL_PASSWORD"),
        trustCert: env("MSSQL_TRUST_CERT", "1") === "1",
      }),
    });
  }
  const pull = createPull({ db, url: cloudUrl, key });
  const sync = createSync({ db, mirror, pull });
  const giveBack = createReturn({ db, url: cloudUrl, key, mode: mode!, pull, reportDir: join(dirname(dbFile), "tra-ve") });
  sync.start(Math.max(Number(env("SYNC_SECONDS", "10")) || 10, 2) * 1000);
  return { ...sync, giveBack };
}
const mode = cloudUrl ? createMode(db) : null; // trước khi đồng bộ chạy
if (mode?.current() === "du_phong") console.warn(`ĐANG Ở CHẾ ĐỘ DỰ PHÒNG từ ${mode.info().since}: không kéo dữ liệu từ cloud.`);
const sync = cloudUrl ? startSync() : null;
if (!cloudUrl) console.warn("Chưa đặt CLOUD_URL: không đồng bộ, dữ liệu chỉ nằm ở máy này.");

const app = createLocalApp({
  db,
  sync: mode ? { mode, status: () => sync?.status() ?? null, giveBack: sync?.giveBack } : undefined,
  sso,
  webDir: join(root, "dist-local/web"),
  vars: {
    SESSION_SECRET: sessionSecret,
    ADMIN_USERS: env("ADMIN_USERS"),
    DROPBOX_APP_KEY: env("DROPBOX_APP_KEY"),
    DROPBOX_APP_SECRET: env("DROPBOX_APP_SECRET"),
    DROPBOX_REFRESH_TOKEN: env("DROPBOX_REFRESH_TOKEN"),
  },
});

const port = Number(env("LOCAL_PORT", "8005"));
serve((request) => app.fetch(request), port, env("LOCAL_HOST", "0.0.0.0"));
