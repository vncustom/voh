// Đặt mật khẩu cho một user ngay trong D1 (dùng cho admin `lyhan` lần đầu, hoặc khi quên mật khẩu).
// Cách dùng:
//   node scripts/set-password.mjs            -> user lyhan, DB remote (production)
//   node scripts/set-password.mjs --local    -> DB local (npm run dev)
//   node scripts/set-password.mjs tên_user [--local]
// Mật khẩu nhập ẩn trên terminal, không đi qua dòng lệnh. Chỉ mã băm (PBKDF2) được ghi vào DB.
import { pbkdf2Sync, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const local = args.includes("--local");
const username = (args.find((a) => !a.startsWith("--")) ?? "lyhan").toLowerCase();

function askHidden(prompt) {
  return new Promise((resolve) => {
    process.stdout.write(prompt);
    const stdin = process.stdin;
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let buf = "";
    const onData = (ch) => {
      for (const c of ch) {
        if (c === "\r" || c === "\n") {
          stdin.setRawMode?.(false);
          stdin.pause();
          stdin.removeListener("data", onData);
          process.stdout.write("\n");
          return resolve(buf);
        }
        if (c === "\u0003") process.exit(130); // Ctrl+C
        if (c === "\u007f" || c === "\b") buf = buf.slice(0, -1);
        else buf += c;
      }
    };
    stdin.on("data", onData);
  });
}

const pw = await askHidden(`Mật khẩu mới cho "${username}" (tối thiểu 8 ký tự): `);
const pw2 = await askHidden("Nhập lại mật khẩu: ");
if (pw !== pw2) {
  console.error("Hai lần nhập không khớp.");
  process.exit(1);
}
if (pw.length < 8) {
  console.error("Mật khẩu tối thiểu 8 ký tự.");
  process.exit(1);
}

const ITER = 10_000; // khớp src/worker/lib/crypto.ts (lần đăng nhập đầu sẽ tự thêm PASSWORD_PEPPER)
const salt = randomBytes(16);
const hash = pbkdf2Sync(pw, salt, ITER, 32, "sha256");
const stored = `pbkdf2$${ITER}$${salt.toString("base64")}$${hash.toString("base64")}`;

const sql =
  `UPDATE users SET pw_hash='${stored}', must_change_pw=0, session_ver=session_ver+1, failed_count=0, locked_until='' ` +
  `WHERE username='${username.replace(/'/g, "''")}';\n`;

const dir = mkdtempSync(join(tmpdir(), "dkps-pw-"));
const file = join(dir, "set-password.sql");
writeFileSync(file, sql);
try {
  const r = spawnSync("npx", ["wrangler", "d1", "execute", "dkps-audio", local ? "--local" : "--remote", "--yes", `--file=${file}`], {
    stdio: "inherit",
    shell: true,
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
  console.log(`\nXong. Đăng nhập bằng "${username}" với mật khẩu vừa đặt (${local ? "local" : "remote"}).`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
