# dkps-audio — Đăng ký phát sóng Audio

Cloudflare Workers (Hono) + D1 + Dropbox. Kế hoạch đầy đủ: [`../PLAN.md`](../PLAN.md).

Trạng thái: **M0** (hạ tầng đã thử) + **M1** (đăng nhập, người dùng, vai trò, import CSV). Upload/kiểm duyệt/lịch chưa làm.

## M6 — triển khai & vận hành

Xem **[docs/van-hanh.md](docs/van-hanh.md)**: quy trình deploy, secret, sao lưu/khôi phục, Dropbox, bảo mật, xử lý sự cố, tên miền riêng.
Sau mỗi lần deploy chạy `npm run smoke -- https://dkps-audio.<tài-khoản>.workers.dev`. Sao lưu D1 ra file: `npm run db:backup`.

## M5 — quản lý & vận hành

- **Quản lý phiếu** (admin + người kiểm duyệt): lọc, phân trang, xuất CSV mở bằng Excel.
- **Storage** (admin): trạng thái và dung lượng Dropbox, cảnh báo còn dưới 10%, nút "Thử ghi / đọc".
- **Danh mục** (admin): thêm/sửa/tắt kênh sóng và chương trình. **Nhật ký**: mọi thao tác quan trọng.
- **Cron Trigger** `0 18 * * *` (01:00 giờ Việt Nam, khai báo trong `wrangler.jsonc`): hủy phiếu nháp trống quá 7 ngày,
  xóa phiên upload dở quá 3 ngày, dọn bộ đếm đăng nhập sai. Chạy thử local:
  `curl "http://localhost:5173/cdn-cgi/handler/scheduled"` khi `npm run dev`.

## M1 — đăng nhập & người dùng

- Phiên: cookie HttpOnly ký HMAC (secret `SESSION_SECRET`), 7 ngày; hủy phiên khi đổi/reset mật khẩu hoặc khóa user.
- Mật khẩu: PBKDF2-SHA256 10k vòng + secret `PASSWORD_PEPPER`. User import từ CSV chưa có mật khẩu riêng → đăng nhập bằng `DEFAULT_PASSWORD`
  (secret) và **bị buộc đổi ngay**. Không đặt `DEFAULT_PASSWORD` thì user chưa có mật khẩu không đăng nhập được.
- Chống dò mật khẩu: khóa 15 phút sau 5 lần sai; giới hạn 30 lần sai/10 phút theo IP.
- Admin của app: các user trong biến `ADMIN_USERS` (wrangler.jsonc) luôn có quyền admin, không khóa được.
- Đặt mật khẩu admin lần đầu / khi quên: `node scripts/set-password.mjs` (remote) hoặc `... --local`.
- Secret cần có trên Cloudflare: `SESSION_SECRET`, `DEFAULT_PASSWORD` (cùng 4 secret của M0).
  `SESSION_SECRET` sinh ngẫu nhiên, không cần nhìn thấy:
  `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))" | npx wrangler secret put SESSION_SECRET`

## Chạy local

```powershell
npm install
copy .dev.vars.example .dev.vars        # sửa SPIKE_KEY (và Dropbox nếu muốn thử Dropbox local)
npm run db:migrate:local
npm run dev                             # http://localhost:5173
npm run typecheck
```

> Cần Node ≥ 22.19 vì Wrangler 4.175 yêu cầu (bộ công cụ build dùng `@cloudflare/vite-plugin@1`, Vite 7).
> Plugin Vite bản 2.x đòi Node ≥ 22.19 và file `cloudflare.config.ts` — chưa dùng.

## M0 — việc bạn cần làm để chốt phương án upload

### 1. Tạo Dropbox app (một lần)
1. Vào <https://www.dropbox.com/developers/apps> → **Create app** → **Scoped access** → **App folder** → đặt tên (vd `dkps-audio`).
2. Tab **Permissions**, tick: `files.content.write`, `files.content.read`, `files.metadata.write`, `files.metadata.read`, `account_info.read` → **Submit**. *(Làm bước này TRƯỚC khi lấy token, nếu không token sẽ thiếu quyền.)*
3. Tab **Settings** lấy **App key** và **App secret**.
4. Chạy trên máy bạn: `node scripts/dropbox-auth.mjs` → mở link, bấm Allow, dán code → script in ra **refresh token**.
   File sẽ nằm trong `Dropbox/Apps/<tên app>/`.

> App secret và refresh token là mật khẩu: **không gửi vào chat**, không commit.

### 2. Tạo D1 thật và deploy
```powershell
npx wrangler login
npx wrangler d1 create dkps-audio          # copy database_id vào wrangler.jsonc
npm run db:migrate:remote
npx wrangler secret put SPIKE_KEY
npx wrangler secret put DROPBOX_APP_KEY
npx wrangler secret put DROPBOX_APP_SECRET
npx wrangler secret put DROPBOX_REFRESH_TOKEN
npm run deploy
```
(Secret phải đặt **sau khi** Worker đã được tạo; nếu wrangler báo chưa có Worker, chạy `npm run deploy` một lần trước rồi đặt secret.)

### 3. Chạy thử trên bản đã deploy (vì giới hạn 100 MB/CPU chỉ có trên Cloudflare thật)
Mở `https://dkps-audio.<tài-khoản>.workers.dev`, nhập `SPIKE_KEY`, rồi:
1. **D1 / health** → `channels: 5`.
2. **Dropbox status** → hiện tên tài khoản + dung lượng.
3. **PBKDF2 10k** và xem CPU thật: `npx wrangler tail --format json` rồi bấm lại nút (trường `cpuTime`). Nếu > 10 ms → cần Workers Paid hoặc giảm số vòng.
4. Chọn mp3 nhỏ (~5 MB) → **Upload theo khúc** → **Phát thử** → kéo thanh thời gian (kiểm tra Range) → **Xóa file thử**.
5. Lặp lại với **mp3 lớn ~500 MB** (ghi lại tốc độ MB/s và có lỗi không).
6. Thử rút mạng giữa chừng khi upload lớn (để xem log lỗi khúc).

Gửi cho tôi nội dung ô **Nhật ký** (không có bí mật trong đó) để tôi chốt phương án.

## Cấu trúc
```
src/worker/        API Hono (+ storage/dropbox.ts)
src/web/           React SPA
migrations/        SQL cho D1
scripts/           dropbox-auth.mjs, set-password.mjs
```
