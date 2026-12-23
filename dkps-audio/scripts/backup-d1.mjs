// Xuất toàn bộ D1 (production) ra file .sql trong thư mục backup/ (đã .gitignore; chứa dữ liệu cá nhân + mã băm mật khẩu).
//   node scripts/backup-d1.mjs
// Khôi phục sang DB mới:  npx wrangler d1 execute <tên-db-mới> --remote --file=backup/<file>.sql
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";

mkdirSync("backup", { recursive: true });
const out = `backup/dkps-audio-${new Date().toISOString().slice(0, 10)}.sql`;
const r = spawnSync("npx", ["wrangler", "d1", "export", "dkps-audio", "--remote", `--output=${out}`], { stdio: "inherit", shell: true });
if (r.status !== 0) process.exit(r.status ?? 1);
console.log(`\nĐã xuất: ${out}\nHãy cất file này ở nơi an toàn (không đưa lên git, không gửi qua chat).`);
