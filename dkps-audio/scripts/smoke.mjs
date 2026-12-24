// Kiểm tra nhanh sau khi deploy:  node scripts/smoke.mjs https://dkps-audio.<tài-khoản>.workers.dev
// Không cần đăng nhập, không ghi dữ liệu. Chỉ kiểm tra những thứ công khai phải đúng.
const base = (process.argv[2] ?? "").replace(/\/+$/, "");
if (!/^https?:\/\//.test(base)) {
  console.error("Cách dùng: node scripts/smoke.mjs https://dkps-audio.<tài-khoản>.workers.dev");
  process.exit(2);
}

let failed = 0;
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "OK  " : "LỖI"}  ${name}${extra ? `  — ${extra}` : ""}`);
  if (!ok) failed++;
};
const get = (path, init) => fetch(base + path, { redirect: "manual", ...init });

const h = await get("/api/health");
const hj = await h.json().catch(() => ({}));
check("API chạy và đọc được D1", h.status === 200 && hj.ok === true && hj.channels >= 1, `channels=${hj.channels}`);

for (const [path, want] of [["/api/auth/me", 401], ["/api/users", 401], ["/api/forms", 401], ["/api/review/queue", 401], ["/api/admin/storage", 401], ["/api/files/1/stream", 401]]) {
  const r = await get(path);
  check(`${path} chưa đăng nhập → ${want}`, r.status === want, `nhận ${r.status}`);
}

const partner = await get("/api/partner/v1/forms");
check("API đối tác không có khóa bị từ chối (401) hoặc đang tắt (503)", [401, 503].includes(partner.status), `nhận ${partner.status}`);

const spike = await get("/api/spike/dropbox/status");
check("Route thử nghiệm M0 đã khóa (403) hoặc đã gỡ (401/404)", [401, 403, 404].includes(spike.status), `nhận ${spike.status}`);

const login = await get("/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
check("Đăng nhập thiếu header CSRF bị chặn (403)", login.status === 403, `nhận ${login.status}`);

const page = await get("/");
const html = await page.text();
check("Trang chủ SPA tải được", page.status === 200 && html.includes('id="root"'));
const hdr = (n) => page.headers.get(n) ?? "";
check("Header CSP", hdr("content-security-policy").includes("default-src 'self'"));
check("Header chống nhúng iframe", hdr("x-frame-options").toUpperCase() === "DENY");
check("Header nosniff", hdr("x-content-type-options").toLowerCase() === "nosniff");
check("HSTS", hdr("strict-transport-security").includes("max-age"), base.startsWith("http://") ? "bỏ qua nếu chạy http local" : "");

const api = await get("/api/health");
check("API không cache (no-store)", (api.headers.get("cache-control") ?? "").includes("no-store"));

const deep = await get("/schedule");
check("Đường dẫn con của SPA (/schedule) trả về trang chủ", deep.status === 200 && (await deep.text()).includes('id="root"'));

console.log(failed ? `\n${failed} mục LỖI.` : "\nTất cả đạt.");
process.exit(failed ? 1 : 0);
