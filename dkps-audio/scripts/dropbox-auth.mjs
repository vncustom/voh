// Lấy Dropbox REFRESH TOKEN (một lần). Chạy trên máy bạn, KHÔNG dán secret/token vào chat.
//
//   node scripts/dropbox-auth.mjs
//
// Cần: App key + App secret của Dropbox app (Scoped access, "App folder").
// Kết quả: in ra refresh token để bạn tự chạy:  npx wrangler secret put DROPBOX_REFRESH_TOKEN
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

const rl = readline.createInterface({ input, output });
const key = (process.env.DROPBOX_APP_KEY || (await rl.question("App key: "))).trim();
const secret = (process.env.DROPBOX_APP_SECRET || (await rl.question("App secret: "))).trim();

const url = new URL("https://www.dropbox.com/oauth2/authorize");
url.search = new URLSearchParams({ client_id: key, response_type: "code", token_access_type: "offline" }).toString();
console.log("\n1) Mở link này trong trình duyệt, đăng nhập đúng tài khoản Dropbox và bấm Allow:\n\n" + url + "\n");
const code = (await rl.question("2) Dán mã (authorization code) hiện ra: ")).trim();
rl.close();

const res = await fetch("https://api.dropbox.com/oauth2/token", {
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ code, grant_type: "authorization_code", client_id: key, client_secret: secret }),
});
const j = await res.json();
if (!res.ok || !j.refresh_token) {
  console.error("\nLỖI:", JSON.stringify(j));
  process.exit(1);
}
console.log("\nScope được cấp:", j.scope);
console.log("\nREFRESH TOKEN (giữ bí mật, không commit, không gửi cho ai):\n\n" + j.refresh_token + "\n");
console.log("Đặt secret cho Worker:\n  npx wrangler secret put DROPBOX_APP_KEY\n  npx wrangler secret put DROPBOX_APP_SECRET\n  npx wrangler secret put DROPBOX_REFRESH_TOKEN\n  npx wrangler secret put SPIKE_KEY");
console.log("Chạy local: ghi 4 giá trị vào file .dev.vars (đã nằm trong .gitignore).");
