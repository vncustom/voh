# Tài liệu vận hành — Đăng ký phát sóng Audio

Ứng dụng chạy hoàn toàn trên Cloudflare (Worker + D1) và lưu file mp3 / kịch bản vào Dropbox cá nhân của bạn.
Tài liệu này dành cho người quản trị (`lyhan`). Cài đặt ban đầu xem `README.md`.
Khi Cloudflare gặp sự cố: [hướng dẫn người trực bản dự phòng](nguoi-truc-du-phong.md).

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
| `SPIKE_KEY` | chỉ cho trang thử nghiệm M0 `/spike`. **Nên xóa** sau khi upload đã chạy ổn (mục 6) |
| `SYNC_KEY` | cho bản dự phòng tại đài đọc dữ liệu và trả dữ liệu về. Giữ như mật khẩu; xóa = tắt đồng bộ (`local/README.md`) |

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
(Rollback không hoàn tác migration D1; vì vậy migration luôn chỉ thêm cột/bảng, không xóa. Riêng `0013` còn thêm trigger
trên các bảng đang ghi: cách gỡ xem mục **Đồng bộ** trong `local/README.md`.)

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
   - `ds_ban`: đơn vị, phải viết **giống hệt nhau** cho người cùng đơn vị (dùng để tìm Ban phụ trách duyệt nội dung).
   - `ds_vai_tro`: chức vụ lãnh đạo tự có quyền duyệt nội dung trong đơn vị (xem dưới).
   - Xóa các dòng tài khoản dùng chung / thử nghiệm (`admin`, `user…`, `Test…`): tài khoản có chức vụ mà còn mật khẩu mặc định là duyệt được phiếu.
2. **Lưu đúng định dạng:** *File → Save As → CSV UTF-8 (Comma delimited) (\*.csv)*. Lưu kiểu "CSV (Comma delimited)" thường sẽ hỏng dấu tiếng Việt (app sẽ từ chối).
3. Đăng nhập admin → **Người dùng** → **Import CSV** → chọn file → **Import … dòng**. Chạy lại nhiều lần được: user đã có chỉ được cập nhật hồ sơ, không đổi mật khẩu, vai trò, trạng thái.
4. **Gán vai trò:** bấm **Sửa** ở từng người, hoặc tick chọn nhiều người → **Gán vai trò**. Một người có thể có nhiều vai trò:

   | Vai trò | Được làm gì | Cách gán |
   |---|---|---|
   | Biên tập | tạo phiếu, upload, gửi duyệt | ô chọn vai trò |
   | Duyệt nội dung | duyệt kịch bản của Biên tập **cùng Ban** | ô chọn vai trò (người có chức vụ lãnh đạo tự có) |
   | Kiểm tra phát sóng | kiểm tra mp3 trước khi duyệt phát sóng | chọn **từng kênh** |
   | Duyệt phát sóng | duyệt đủ điều kiện phát sóng | chọn **từng kênh** |
   | MOD | nhập AssetForm ID / Title Etere, upload, duyệt mọi bước của mọi Ban và kênh | ô chọn vai trò |
   | Sửa khung | sửa khung phát sóng tham khảo của mọi kênh (menu **Sửa khung phát sóng**) | ô chọn vai trò |
   | Quản trị | toàn quyền | ô chọn vai trò |

   - Kênh chưa có người **Kiểm tra** và người **Duyệt** thì Biên tập không gửi duyệt phát sóng được cho kênh đó.
   - Admin của app (`lyhan`) không thuộc đơn vị nào: import bỏ qua đơn vị/chức vụ của tài khoản này.
5. User đăng nhập bằng mật khẩu mặc định (secret `DEFAULT_PASSWORD`) và bị buộc đổi ngay.

Lưu ý: import lại sẽ **ghi đè** họ tên, đơn vị, chức vụ đã sửa trên web bằng giá trị trong file.

### Quy trình duyệt

Duyệt **tuần tự**, 3 bước. Không ai được duyệt phiếu của chính mình.

| # | Thao tác | Trạng thái sau đó |
|---|---|---|
| 1 | Biên tập tạo phiếu, upload kịch bản (chưa cần mp3) | Nháp |
| 2 | Biên tập **Gửi duyệt nội dung** | Chờ duyệt nội dung |
| 3 | Duyệt nội dung (cùng Ban) bấm Đạt | Đã duyệt nội dung |
| 4 | Biên tập upload mp3 (phiếu trực tiếp không bắt buộc), **Gửi duyệt phát sóng** | Chờ duyệt phát sóng |
| 5 | Người kiểm tra phát sóng của kênh đó bấm Đạt | Đạt chuẩn phát sóng |
| 6 | Người duyệt phát sóng của kênh đó bấm Đạt | Hoàn thành |

- **Không đạt** (bắt buộc nhận xét) → *Bị trả lại*. Bị trả ở bước 3: sửa mọi thứ rồi làm lại từ bước 2. Bị trả ở bước 5 hoặc 6: kịch bản giữ nguyên, chỉ thay mp3 / đổi kênh, giờ phát rồi làm lại từ bước 4.
- **Thể loại radio** chọn trên phiếu, mặc định *Thông thường*. Phiếu *Trực tiếp* không bắt buộc upload mp3, người đăng ký nhập **Giờ kết thúc** (cần để giữ khung giờ và kiểm tra trùng; file mp3 nếu có không đổi giờ này); các bước duyệt giữ nguyên.
- **Cấp ID Etere:** nút trên phiếu (cần có kênh, chương trình, tiêu đề) lưu nháp và chuyển *AssetForm Status* thành *True* để app đối tác cấp AssetForm ID. Có ID (đối tác ghi hoặc MOD nhập) thì về *False* và nút bị khóa. Người tạo phiếu (hoặc admin) còn xin được ID ở **mọi trạng thái trừ đã hủy**, kể cả phiếu *Hoàn thành*, miễn là phiếu chưa có AssetForm ID.
- **Lịch phát lại:** ở cuối phiếu, người tạo (hoặc admin) đăng ký khi phiếu *Hoàn thành*. Giờ kết thúc = giờ phát + thời lượng phiếu. Lượt phát lại giữ khung giờ của kênh: không trùng phiếu khác và lượt phát lại khác, phải sau lượt phát đầu tiên.
- Từ *Đã duyệt nội dung* trở đi Biên tập không đổi được chương trình, tiêu đề, giới thiệu và kịch bản. Cần sửa thì admin **Mở lại phiếu** (duyệt lại từ đầu).
- **Khung giờ phát được giữ từ bước 4**: phiếu nào gửi duyệt phát sóng trước thì được giờ đó.
- "Ban phụ trách" = `ds_vai_tro` là `truong_ban`, `pho_ban`, `truong_phong`, `pho_phong`, `GĐ Trung tâm` hoặc `Phó Giám đốc TT`: tự có quyền Duyệt nội dung cho Ban mình.
- **MD5:** khi upload mp3, trình duyệt tính MD5 của file và lưu vào phiếu (xem ở trang phiếu, Quản lý phiếu, file CSV xuất ra, API đối tác). File upload trước khi có tính năng này không có MD5.

### Kiểm tra kỹ thuật (QC) file mp3

Upload mp3 xong là trình duyệt tự kiểm tra (chạy nền, khoảng nửa phút cho 1 giờ âm thanh 320 kbps trên máy đã thử), theo đúng ngưỡng của bộ `qc_kit`:

| Mục | Không đạt khi |
|---|---|
| Định dạng | không phải MP3 128 hoặc 320 kbps, 44.100 Hz, stereo |
| Thời lượng | thời lượng thật lệch ước tính quá 0,5 giây (**chỉ cảnh báo**, không chặn) |
| Nghịch pha | 2 kênh nghịch pha từ 1 giây |
| Khoảng trắng | dưới −45 dBFS lâu hơn 7 giây |
| Mất kênh | mất hẳn kênh L hoặc R lâu hơn 7 giây |

Không kiểm trùng file: một file mp3 gắn được ở nhiều phiếu.

- File **Không đạt**, **Không quét được** hoặc **chưa kiểm tra** thì không **Gửi duyệt phát sóng** được, người duyệt phát sóng cũng không bấm **Đạt** được (vẫn bấm *Không đạt* được). Áp dụng cả mp3 không bắt buộc của phiếu trực tiếp. Bước duyệt nội dung không bị chặn.
- Đóng tab khi đang kiểm tra, hoặc file upload từ trước khi có QC: bấm **Kiểm tra QC** trên phiếu (người upload hoặc người duyệt; phải tải cả file một lần).
- Cần Chrome hoặc Edge bản mới. Trình duyệt không hỗ trợ sẽ báo lỗi và file ở trạng thái chưa kiểm tra.
- Việc kiểm tra chạy trên máy người dùng vì file không đi qua máy chủ; máy chủ chỉ kiểm lại hình dạng kết quả rồi chặn gửi/duyệt theo đó. Ngưỡng nằm ở `QC_CONFIG` trong `src/web/qc/core.ts`; đổi ngưỡng phải nghiệm thu lại bằng bộ file thử của kit và triển khai lại.

## 3b. API cho app của đối tác

Tài liệu giao cho đối tác: [doi-tac-api.md](doi-tac-api.md). Giao kèm 2 file trong `partner/`: `dkps_partner.py` và `dkps_partner_gui.pyw`.

Chỉ **máy đã đăng ký** mới gọi được API (tối đa 3 máy), không dùng API key. Danh sách đầy đủ trường đối tác đọc/ghi được: [doi-tac-du-lieu.md](doi-tac-du-lieu.md).

- **Đăng ký:** đối tác bấm **Sao chép mã máy** trong app và gửi cho bạn. Trên web, mở **Máy đối tác** (MOD và admin), đặt tên, dán mã, bấm **Đăng ký máy**. Nhờ đối tác đọc *Ký hiệu máy* để đối chiếu, tránh đăng ký nhầm mã do người khác gửi.
- **Gỡ máy:** nút **Gỡ** cùng trang; máy đó mất quyền ngay.
- **Theo dõi:** cột *Dùng gần nhất* và *IP gần nhất*; trang **Nhật ký**: `form_etere` (kèm tên máy), đăng ký / gỡ máy.
- Ai có tài khoản MOD/admin đều đăng ký được máy, nên giữ mật khẩu các tài khoản này cẩn thận.

Máy đã đăng ký đọc được mọi trường (kể cả thông tin file và lịch sử duyệt) của mọi phiếu đã gửi duyệt và ghi được 2 trường Etere; không tải được file, không duyệt, không sửa nội dung phiếu.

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
   Khôi phục xong chạy ngay `npm run db:migrate:remote`: mốc cũ hơn bản dự phòng thì mất bảng `sync_lock`, mọi thao tác ghi
   sẽ lỗi khi còn secret `SYNC_KEY`.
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

**Biên tập:**

1. Bấm **Upload** (hệ thống cấp mã `A<số>`) → điền kênh, chương trình, tiêu đề (≤ 22 từ), giới thiệu, ngày, giờ → upload kịch bản `.doc/.docx` → **Gửi duyệt nội dung**. Chưa cần file mp3. Phiếu trực tiếp: chọn **Thể loại radio** = *Trực tiếp* và nhập thêm **Giờ kết thúc**.

Cách nhanh từ **Lịch phát sóng**: bấm vào khung giờ còn trống → **Tạo radio thông thường** (mũi tên bên cạnh: **Tạo radio trực tiếp**). Trang phiếu mở ra đã điền sẵn kênh, ngày, giờ và chương trình của khung; kiểm tra lại rồi **Lưu nháp** hoặc upload file (chưa lưu thì chưa giữ gì).
2. Khi phiếu là *Đã duyệt nội dung* (xem ở **Phiếu của tôi**): upload file `.mp3` (thời lượng và MD5 tự điền) → **Gửi duyệt phát sóng**. Phiếu trực tiếp không bắt buộc upload, có thể chỉ bấm gửi.

Upload mp3 xong, giữ tab mở cho đến khi khung **Kiểm tra kỹ thuật (QC)** báo kết quả. *Không đạt* thì xem dòng lỗi (đoạn nào, sai gì), nhờ kỹ thuật sửa rồi **Thay bằng file khác**.

Phải chọn kênh trước khi upload: tên file được gắn thêm `_kênh_ngàygiờ` (vd `tenchuongtrinh_fm999_20261217104810.mp3`, giờ Việt Nam); đổi kênh thì tên file đổi theo.
Phiếu bị trả lại sẽ có nhận xét màu đỏ ở đầu phiếu: sửa rồi gửi lại. Bị trả ở bước phát sóng thì không phải duyệt nội dung lại.

**MOD:** **Quản lý phiếu** → tick *Chưa nhập mã Etere* → **Lọc** → mở phiếu → khung *Mã Etere* nhập **AssetForm ID** và **Title Etere** → **Lưu**. Người tạo phiếu không nhập được (kể cả khi có vai trò MOD).

**Người duyệt:** menu **Kiểm duyệt** (chỉ hiện phiếu đang đến lượt bạn, đúng Ban hoặc đúng kênh được phân công) → mở phiếu, đọc kịch bản, nghe mp3 → **Đạt** hoặc **Không đạt** (bắt buộc nhận xét). Kết quả không sửa lại được.

**Chương trình theo kênh và khung phát sóng tham khảo:**

- Mỗi chương trình gán cho một hay nhiều kênh (admin: **Danh mục** → **Chương trình**). Trên phiếu chỉ hiện chương trình của kênh đã chọn; kênh chưa có chương trình nào thì hiện tất cả.
- **Lịch phát sóng** → tab **Khung phát sóng tham khảo**: khung mẫu theo tuần của từng kênh, tuần nào cũng như nhau. Khung này không giữ chỗ và không ảnh hưởng việc kiểm tra trùng giờ. Khung đổi màu theo trạng thái phiếu cùng chương trình có giờ phát chạm vào khung trong ngày đó; khung có phiếu hiện thêm **Mã phiếu** và **AssetForm ID**; bấm vào khung có màu để xem phiếu. Tab này chỉ để xem.
- Sửa khung ở menu riêng **Sửa khung phát sóng**, chỉ admin và người được gán vai trò **Sửa khung** thấy menu này: bấm vào khung để sửa hoặc xóa (chọn các thứ cần áp dụng), kéo chọn vùng trống hoặc bấm **+ Thêm khung giờ** để thêm. Thuộc Ban Chương trình thôi thì không sửa được.
- Trên phiếu, nút **Lấy từ khung** (cạnh *Giờ bắt đầu*) điền giờ theo khung; gõ giờ bằng tay vẫn được.

**Quản lý phiếu** (người duyệt, MOD, admin): mỗi phiếu hiện chương trình, kênh, trạng thái, giờ phát, cột **ONAIR** (còn bao lâu đến giờ lên sóng, *Đang phát*, hoặc đã qua), người khởi tạo/cập nhật, người duyệt từng bước, các mốc thời gian và AssetForm ID. Số radio, Title Etere và MD5 xem trong phiếu hoặc file CSV xuất ra.

**Mọi người:** **Lịch phát sóng** xem theo tuần/ngày/lịch biểu, mỗi lần một kênh (mở đầu là FM 99.9 MHz); bấm vào một ô để mở khung bên phải. Ô đã có phiếu: xem chi tiết, nghe và tải mp3 (khi được phép), bấm tên chương trình để mở trang phiếu. Ô khung tham khảo hoặc ô giờ trống: nút tạo phiếu mới (chỉ người có quyền Upload; ngày đã qua thì chỉ admin). Khung giờ chưa có file hiện tên chương trình tham khảo (chữ xám); phiếu đã đăng ký giờ nhưng chưa có mp3 nằm trong khung đó với viền đứt. Khung đã có file (hoặc phiếu trực tiếp đã có giờ kết thúc), kể cả lượt phát lại, chỉ hiện chương trình thực tế.
