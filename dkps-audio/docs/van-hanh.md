# Tài liệu vận hành — Đăng ký phát sóng Audio

Ứng dụng chạy hoàn toàn trên Cloudflare (Worker + D1) và lưu file mp3 / kịch bản vào Dropbox cá nhân của bạn.
Tài liệu này dành cho người quản trị (`lyhan`). Cài đặt ban đầu xem `README.md`.

## 1. Tổng quan nhanh

| Thành phần | Ở đâu | Ghi chú |
|---|---|---|
| Web + API | Cloudflare Worker `dkps-audio` | địa chỉ `https://dkps-audio.<tài-khoản>.workers.dev` |
| Cơ sở dữ liệu | Cloudflare D1 `dkps-audio` | phiếu, user, kết quả duyệt, nhật ký |
| File mp3 / kịch bản | Dropbox, thư mục `Apps/<tên app>/<năm>/<tháng>/<ngày>/` (ngày upload, giờ Việt Nam) | upload lại chỉ giữ bản cuối, bản trước bị xóa |
| Sao lưu JSON | Dropbox, thư mục `Apps/<tên app>/_backup/` | tự động 01:00 mỗi ngày, giữ 14 bản |

### Các secret trên Cloudflare (đặt bằng `npx wrangler secret put <TÊN>`)
| Secret | Dùng để |
|---|---|
| `SESSION_SECRET` | ký phiên đăng nhập. Đổi giá trị = mọi người phải đăng nhập lại |
| `DEFAULT_PASSWORD` | mật khẩu mặc định cho user mới/được reset (bị buộc đổi ngay lần đầu) |
| `PASSWORD_PEPPER` | trộn vào mật khẩu trước khi băm. **Đặt một lần rồi không đổi**: đổi hoặc xóa là mọi mật khẩu riêng hết dùng được, phải reset |
| `DROPBOX_APP_KEY`, `DROPBOX_APP_SECRET`, `DROPBOX_REFRESH_TOKEN` | kết nối Dropbox |
| `PARTNER_API_KEY` | khóa cho app của đối tác đọc phiếu và ghi mã Etere, xem [doi-tac-api.md](doi-tac-api.md). Không đặt = API tắt |
| `SPIKE_KEY` | chỉ cho trang thử nghiệm M0 `/spike`. **Nên xóa** sau khi upload đã chạy ổn (mục 6) |

Không bao giờ gửi các giá trị này qua chat/email, không đưa vào git.

## 2. Triển khai bản mới

```powershell
cd D:\Kythuat\voh\dkps-audio
npm run typecheck
npm run db:migrate:remote      # chỉ khi có file mới trong thư mục migrations/
npm run deploy
node scripts/smoke.mjs https://dkps-audio.<tài-khoản>.workers.dev
```

`smoke` kiểm tra nhanh (không cần đăng nhập): API/D1 chạy, các đường dẫn bảo vệ trả 401, header bảo mật, SPA tải được.
Nếu có dòng `LỖI`, đừng thông báo cho người dùng vội; xem mục 7.

Secret `PASSWORD_PEPPER` (chỉ đặt một lần, sinh ngẫu nhiên, không cần nhìn thấy):

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))" | npx wrangler secret put PASSWORD_PEPPER
```

Quay lại bản trước nếu bản mới lỗi: Cloudflare Dashboard → Workers & Pages → `dkps-audio` → **Deployments** → chọn bản cũ → **Rollback**.
(Rollback không hoàn tác migration D1; vì vậy migration luôn chỉ thêm cột/bảng, không xóa.)

## 3. Quản lý người dùng

- Trang **Người dùng**: thêm, sửa, khóa, reset mật khẩu, import CSV, gán vai trò hàng loạt.
- Reset mật khẩu → user về mật khẩu mặc định và phải đổi ở lần đăng nhập kế.
- Admin quên mật khẩu: `node scripts/set-password.mjs` (đặt thẳng vào D1).
- Admin của app là các user trong biến `ADMIN_USERS` (file `wrangler.jsonc`), hiện là `lyhan`. Thêm admin: sửa biến rồi deploy.
- Đăng nhập sai 5 lần → khóa 15 phút. Muốn mở sớm: **Reset MK** cho user đó.

### Nhập danh sách user từ Excel (`Danh sách_user.csv`)

1. **Sửa file trong Excel.** Giữ nguyên dòng tiêu đề:
   `username, full_name, ds_ban, ds_phong, ds_to, bac_vtvl, ds_vai_tro, JobTitles, Email, phone`
   - `username`: tên đăng nhập (chữ, số, `. _ @ -`), không trùng. App tự đổi thành chữ thường.
   - `full_name`: họ tên có dấu. Dòng nào đang để trùng tên đăng nhập thì sửa lại.
   - `ds_ban`: đơn vị, phải viết **giống hệt nhau** cho người cùng đơn vị. Ban Chương trình là `Ban CT`.
   - `ds_vai_tro`: quyết định quyền duyệt (bảng dưới).
   - Xóa các dòng tài khoản dùng chung / thử nghiệm (`admin`, `user…`, `Test…`): tài khoản có chức vụ mà còn mật khẩu mặc định là duyệt được phiếu.
2. **Lưu đúng định dạng:** *File → Save As → CSV UTF-8 (Comma delimited) (\*.csv)*. Lưu kiểu "CSV (Comma delimited)" thường sẽ hỏng dấu tiếng Việt (app sẽ từ chối).
3. Đăng nhập admin → **Người dùng** → **Import CSV** → chọn file → **Import … dòng**. Chạy lại nhiều lần được: user đã có chỉ được cập nhật hồ sơ, không đổi mật khẩu, vai trò, trạng thái.
4. **Gán vai trò:** tick chọn user → *Gán vai trò hàng loạt*:
   - `Biên tập audio`: người tạo phiếu / upload.
   - `MOD`: nhập AssetForm ID và Title Etere, tạo phiếu / upload, và duyệt cả 3 suất của mọi Ban.
   - `Ban phụ trách`: chỉ cần gán cho người duyệt mà file CSV chưa ghi chức vụ lãnh đạo. Người có chức vụ trưởng/phó đã tự có quyền (cột *Vai trò* ghi "theo chức vụ"); muốn bỏ thì sửa `ds_vai_tro`.
   - Admin của app (`lyhan`) không thuộc đơn vị nào: import bỏ qua đơn vị/chức vụ của tài khoản này.
5. User đăng nhập bằng mật khẩu mặc định (secret `DEFAULT_PASSWORD`) và bị buộc đổi ngay.

Lưu ý: import lại sẽ **ghi đè** họ tên, đơn vị, chức vụ đã sửa trên web bằng giá trị trong file.

### Ai duyệt phiếu

Ba suất duyệt song song; cả ba Đạt thì phiếu được duyệt, một suất Không đạt là trả lại. Không ai được duyệt phiếu của chính mình.

| Suất | Người được duyệt (một người bất kỳ trong nhóm) | Ví dụ |
|---|---|---|
| Duyệt nội dung | Ban phụ trách **cùng `ds_ban` với người tạo** | Lương Vũ Phong duyệt phiếu của Trần Văn Khánh |
| Kiểm tra phát sóng | `ds_ban` = `Ban CT`, `ds_vai_tro` = `nhan_vien` | Phạm Khắc Phục |
| Duyệt phát sóng | Ban phụ trách của `Ban CT` | Ngô Thị Hồng |

"Ban phụ trách" = `ds_vai_tro` là `truong_ban`, `pho_ban`, `truong_phong`, `pho_phong`, `GĐ Trung tâm` hoặc `Phó Giám đốc TT`, hoặc được gán vai trò **Ban phụ trách**.
Admin và MOD duyệt được cả 3 suất của mọi Ban (trừ phiếu của mình). Một người này có thể duyệt đủ cả 3 suất của một phiếu.

## 3b. API cho app của đối tác

Tài liệu giao cho đối tác: [doi-tac-api.md](doi-tac-api.md), script mẫu: [../partner/dkps_partner.py](../partner/dkps_partner.py).

**Cấp khóa** (chạy trên máy bạn, trong `dkps-audio`):

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```
```powershell
npx wrangler secret put PARTNER_API_KEY
```

Lệnh đầu in ra khóa; dán vào lệnh sau, rồi chuyển cho đối tác qua kênh riêng (không gửi email chung, không đưa vào git, không dán vào chat).

- **Đổi khóa** (định kỳ hoặc nghi bị lộ): làm lại 2 lệnh trên; khóa cũ hết hiệu lực ngay.
- **Tắt API:** `npx wrangler secret delete PARTNER_API_KEY`.
- **Theo dõi:** trang **Nhật ký**, người dùng `partner`, hành động `form_etere` (chỉ ghi khi giá trị thay đổi; việc đọc không ghi).

Người có khóa đọc được thông tin mọi phiếu đã gửi duyệt và ghi được 2 trường Etere; không tải được file, không duyệt, không sửa nội dung phiếu.

## 4. Sao lưu và khôi phục

Có **3 lớp**, từ dễ đến đầy đủ:

1. **Bản sao lưu JSON hằng ngày lên Dropbox** (tự động). Xem trạng thái ở trang **Storage → Sao lưu dữ liệu**; có nút *Sao lưu ngay*.
   Không chứa mật khẩu. Dùng để tra cứu hoặc dựng lại dữ liệu nghiệp vụ khi mất D1.
2. **D1 Time Travel** (Cloudflare giữ lịch sử, khôi phục về bất kỳ thời điểm nào trong 30 ngày với gói Paid, 7 ngày với Free):
   ```powershell
   npx wrangler d1 time-travel info dkps-audio
   npx wrangler d1 time-travel restore dkps-audio --timestamp=2026-12-25T08:00:00Z
   ```
   Đây là cách chính khi lỡ xóa/sửa nhầm dữ liệu. **Thao tác này ghi đè dữ liệu hiện tại** — chạy `info` trước và ghi lại mã bookmark hiện tại để quay lại nếu cần.
3. **Xuất toàn bộ D1 ra file** (làm trước các thay đổi lớn, hoặc mỗi tháng một lần):
   ```powershell
   npm run db:backup
   ```
   File nằm trong `backup/` (có dữ liệu cá nhân và mã băm mật khẩu — cất kỹ, không đưa lên git).

File mp3/kịch bản không cần sao lưu riêng vì đã nằm trên Dropbox. Hãy bật lịch sử phiên bản Dropbox (mặc định 30 ngày) và đừng xóa thư mục `Apps/<tên app>` bằng tay.

## 5. Dropbox

- Trang **Storage**: trạng thái kết nối, dung lượng, nút **Thử ghi / đọc**. Cảnh báo khi còn dưới 10%.
- Dung lượng: 1 giờ mp3 128 kbps ≈ 58 MB; 320 kbps ≈ 144 MB. Gói miễn phí 2 GB chỉ đủ khoảng vài chục giờ — nên dùng gói trả phí.
- Mất kết nối / "invalid_grant" (refresh token bị thu hồi hoặc đổi mật khẩu Dropbox):
  ```powershell
  node scripts/dropbox-auth.mjs                      # lấy refresh token mới (làm trên máy bạn)
  npx wrangler secret put DROPBOX_REFRESH_TOKEN      # dán token mới, không gửi qua chat
  ```
  Rồi vào trang Storage bấm *Thử ghi / đọc*.
- Mỗi phiếu chỉ giữ 1 file mp3 và 1 kịch bản: upload lại là xóa bản trước. Sau khi gửi duyệt không thay file được (trừ khi phiếu bị trả lại hoặc admin mở lại).
- File của phiếu đã hủy vẫn còn trên Dropbox. **Không xóa tay** file trong thư mục ngày nếu chưa chắc nó thuộc phiếu đã hủy (người dùng sẽ không nghe/tải được).
- Lỡ thay nhầm: khôi phục file đã xóa trên web Dropbox (mục *Deleted files*, gói miễn phí giữ 30 ngày).
- Dọn dữ liệu thử trước khi chạy thật: xem [chuyen-production.md](chuyen-production.md).

## 6. Bảo mật

- Toàn bộ trang và API dùng HTTPS; có sẵn các header chống nhúng iframe, chống đoán kiểu file, CSP, HSTS (`public/_headers` và Worker).
- Mật khẩu băm PBKDF2-SHA256 10.000 vòng (vừa gói Free) cộng thêm pepper nằm ngoài database; hash cũ tự nâng lên khi user đăng nhập đúng. Phiên đăng nhập là cookie HttpOnly, hết hạn 7 ngày và bị hủy khi đổi/reset mật khẩu hoặc khóa user.
- **Upload gửi thẳng từ trình duyệt lên Dropbox** (Worker chỉ mở phiên và chốt file). Trình duyệt nhận một token tạm (khoảng 4 giờ) chỉ có quyền
  `files.content.write` (Dropbox tự kèm `files.metadata.read`, tức xem được tên và dung lượng file): không đọc được nội dung file, nhưng người đã đăng nhập với quyền upload, nếu cố ý lấy token bằng công cụ của trình duyệt, có thể xóa hoặc
  ghi đè file trong `Apps/<tên app>` (kể cả `_backup`). Việc cấp token không ghi vào Nhật ký (chỉ ghi khi upload xong, `file_upload`). Khi nghi ngờ: khôi phục bằng lịch sử
  phiên bản / file đã xóa của Dropbox và khóa tài khoản đó.
- **Gỡ trang thử nghiệm M0** (khi upload thật đã ổn): `npx wrangler secret delete SPIKE_KEY`. Khi không còn secret, mọi đường dẫn `/api/spike/*` trả 403.
  (Có thể xóa hẳn mã spike ở lần dọn code sau.)
- **Mật khẩu mặc định dùng chung** là điểm yếu lớn nhất trên internet công khai: ai biết nó và biết tên đăng nhập của user chưa đổi mật khẩu sẽ vào được.
  Hạn chế: chọn mật khẩu mặc định dài, không dùng lại giá trị của hệ thống khác; yêu cầu mọi người đăng nhập đổi mật khẩu ngay sau khi tạo;
  trang Người dùng cột *Mật khẩu* hiển thị **Chờ đổi** cho user chưa đổi — nhắc hoặc khóa những tài khoản không dùng.
- Muốn chỉ cho người trong cơ quan truy cập: bật **Cloudflare Access** (Zero Trust → Access → Applications → Self-hosted, chính sách theo email/IP). Làm việc này cho cả địa chỉ web, nhưng người đi ngoài vẫn đăng nhập được bằng email của họ.

## 7. Xử lý sự cố

| Triệu chứng | Nguyên nhân thường gặp | Cách xử lý |
|---|---|---|
| Mọi người bị đăng xuất liên tục | `SESSION_SECRET` bị đổi | đặt lại và thông báo đăng nhập lại |
| Đăng nhập báo lỗi 1102 / "exceeded CPU" | tài khoản còn mã băm cũ 100.000 vòng, vượt gói Free (10 ms) | **Reset MK** cho user đó; admin chạy `node scripts/set-password.mjs` |
| Upload báo "Mất kết nối tới Dropbox" | mạng cơ quan chặn `content.dropboxapi.com` hoặc mạng yếu | thử mở dropbox.com trên cùng máy; bấm **Tiếp tục** |
| Bản xem trước kịch bản báo không tạo được | file Word hỏng hoặc có mật khẩu | bấm **Tải về** để mở bằng Word |
| Upload báo "Kho lưu trữ Dropbox đang gặp lỗi" | token Dropbox hỏng hoặc hết dung lượng | trang Storage → *Thử ghi / đọc*, xem mục 5 |
| Upload 500 MB hay đứt | mạng yếu | bấm **Tiếp tục** — hệ thống gửi tiếp từ chỗ đã nhận, không phải làm lại |
| Phiếu báo trùng giờ nhưng không thấy phiếu kia | phiếu kia đã duyệt/đang chờ duyệt ở kênh đó | mở **Quản lý phiếu**, lọc theo kênh và ngày; admin dùng *Mở lại phiếu* nếu cần đổi giờ |
| Muốn sửa phiếu đã gửi duyệt/đã duyệt | khóa sửa | admin vào trang duyệt của phiếu → **Mở lại phiếu** (cần ghi lý do, lưu vào nhật ký) |
| "Phiếu đã có người duyệt" | hai người duyệt cùng suất | bình thường: chỉ người bấm trước được tính |
| Muốn biết ai làm gì | — | trang **Nhật ký** (lọc theo người, hành động, mã phiếu) |
| Xem log lỗi thời gian thực | — | `npx wrangler tail --format pretty` |

Thông số cần theo dõi: Cloudflare Dashboard → Workers & Pages → `dkps-audio` → Metrics (lỗi, CPU time) và Observability (log).

## 8. Gắn tên miền riêng (tùy chọn)

Yêu cầu: tên miền đã thêm vào Cloudflare (DNS do Cloudflare quản lý).
Dashboard → Workers & Pages → `dkps-audio` → **Settings → Domains & Routes → Add → Custom domain** → nhập vd `radio.ten-mien-cua-ban.vn`.
Cloudflare tự cấp chứng chỉ HTTPS. Sau đó có thể tắt địa chỉ `workers.dev` ở cùng màn hình. Cookie đăng nhập gắn theo tên miền nên mọi người sẽ phải đăng nhập lại một lần.

## 9. Giới hạn đã biết

- Sóng âm do trình duyệt vẽ sau khi upload; nếu đóng trang trước khi vẽ xong, hoặc file upload từ trước, bấm **Vẽ sóng âm** (phải tải cả file một lần).
- Khung xem kịch bản dùng trình đọc PDF của trình duyệt; trên điện thoại có thể không hiện, dùng **Mở tab mới** hoặc **Tải về**.
- Thời lượng mp3 do trình duyệt đọc; file VBR không có header chuẩn có thể lệch vài giây.
- Lý do khi admin *Mở lại phiếu* chỉ ghi vào nhật ký, biên tập chưa thấy trên phiếu.
- Tìm kiếm không bỏ dấu tiếng Việt (gõ "Tư vấn", không phải "Tu van").
- Chưa có thông báo email/chat khi có phiếu mới: người duyệt thấy số phiếu chờ trên menu **Kiểm duyệt**.
- Chưa có đăng nhập một lần (SSO) với hệ thống HTV. Worker trên Cloudflare không truy cập được máy chủ SSO nằm trong mạng nội bộ; nếu muốn, cần máy chủ SSO có địa chỉ công khai và cung cấp khóa JWT.

## 10. Hướng dẫn nhanh cho từng vai trò

**Biên tập audio:** bấm **Upload** (hệ thống cấp mã `A<số>`) → điền kênh, chương trình, tiêu đề (≤ 22 từ), giới thiệu, ngày, giờ → upload kịch bản `.doc/.docx` và file `.mp3` (thời lượng tự điền) → **Gửi duyệt**.
Phải chọn kênh trước khi upload: tên file được gắn thêm `_kênh_ngàygiờ` (vd `tenchuongtrinh_fm999_20261217104810.mp3`, giờ Việt Nam); đổi kênh thì tên file đổi theo.
Phiếu bị trả lại sẽ có nhận xét màu đỏ ở đầu phiếu: sửa rồi gửi lại, cả 3 người duyệt lại từ đầu.

**MOD:** **Quản lý phiếu** → tick *Chưa nhập mã Etere* → **Lọc** → mở phiếu → khung *Mã Etere* nhập **AssetForm ID** và **Title Etere** → **Lưu**. Người tạo phiếu không nhập được (kể cả khi có vai trò MOD).

**Người duyệt:** menu **Kiểm duyệt** → mở phiếu, nghe mp3, đọc kịch bản → **Đạt** hoặc **Không đạt** (bắt buộc nhận xét). Kết quả không sửa lại được.

**Mọi người:** **Lịch phát sóng** xem theo tuần/ngày/lịch biểu và theo kênh; bấm vào chương trình để xem chi tiết, nghe và tải mp3 (khi được phép).
