# Kế hoạch: bản dự phòng chạy local cho dkps-audio

Ngày lập: 02/01/2027. Đã chốt các lựa chọn ở mục 2.

**Tiến độ** (xem [`../local/README.md`](../local/README.md), [nhật ký 02/01/2027](nhat-ky-2027-01-02.md)):

- **02/01/2027: phần Cloudflare (`0013`, `0014`) đã triển khai production.** Các dòng "chưa triển khai" bên dưới là trạng thái lúc xong từng giai đoạn.

- Giai đoạn 1 xong trên máy thử; đăng nhập mới thử với SSO giả.
- Giai đoạn 2 đã viết và thử trên máy (test tự động, Worker chạy trên D1 giả lập). Chưa triển khai lên Cloudflare; chưa chạy thử trên SQL Server thật.
- Giai đoạn 3 đã viết và thử trên máy (cắt đường tới "cloud" giả rồi làm trọn một phiếu; Dropbox giả trong test tự động, upload thật chưa thử).
- Giai đoạn 4 đã viết và thử trên máy (test tự động, diễn tập trọn vòng với cloud giả). Chưa diễn tập với Cloudflare thật.
- Giai đoạn 5 đã viết: bộ cài, tự chạy, mở cổng, tài liệu người trực. Đã thử cài từ bản sao sạch bằng `setup.bat /user`;
  **chưa cài thật lên `10.1.1.211`**, nên phần mở cổng và tự chạy khi bật máy chưa được thử.

## 1. Mục tiêu

- Cloudflare (Worker + D1) vẫn là phương án **chính**.
- Khi **Cloudflare down**, người dùng trong LAN chuyển sang bản dự phòng trên `10.1.1.211` và vẫn tạo phiếu, upload mp3, duyệt, xem lịch, nghe và tải file.
- Dữ liệu VOH được ghi liên tục vào SQL Server `10.1.1.211`, database `DangKyPhatSong`, dùng chung database với app video (`dangkyps`).

## 2. Đã chốt

| Việc | Chọn |
|---|---|
| Phạm vi sự cố | Chỉ Cloudflare down. Internet và **Dropbox vẫn chạy** |
| Chuyển chế độ | Admin bấm nút |
| Đăng nhập bản dự phòng | HTV SSO trong LAN, username giống trên Cloudflare |
| Máy chạy | `10.1.1.211` (chung với SQL Server và app video) |

Vì Dropbox vẫn chạy, file mp3 và kịch bản **giữ nguyên trên Dropbox**: trình duyệt upload thẳng lên Dropbox như hiện nay, không cần chép file về ổ đĩa.

## 3. Những điều khảo sát được, ảnh hưởng đến thiết kế

| # | Hiện trạng | Hệ quả |
|---|---|---|
| 1 | `dangkyps` đã có `dbo.users`, `dbo.user_roles`, `dbo.reviews`, `dbo.partner_devices`, `dbo.settings`. App audio có bảng **trùng tên** nhưng cấu trúc khác | Audio dùng schema riêng **`voh.*`**. Ghi chung `dbo` thì hai app xóa dữ liệu của nhau |
| 2 | Cloudflare đã down thì không lấy được dữ liệu từ D1 nữa | Bản dự phòng phải **đồng bộ liên tục từ trước** |
| 3 | `dangkyps` đã có đăng nhập HTV SSO (`htv_sso_fastapi.py`) | Viết lại đúng luồng đó bằng TypeScript; không cần `PASSWORD_PEPPER` |
| 4 | `partner/dkps_partner.py` từ chối địa chỉ `http://` (trừ localhost) | App đối tác phải được sửa mới gọi được bản dự phòng |

## 4. Kiến trúc

```
  BÌNH THƯỜNG
  Người dùng ──► Cloudflare Worker ── D1
                        │ API đồng bộ (mỗi ~10 giây)
                        ▼
  10.1.1.211:  app dự phòng ── SQLite ──► SQL Server (voh.*)

  CLOUDFLARE DOWN (admin bấm nút)
  Người dùng (LAN) ──► http://10.1.1.211:8005 ──► SQLite ──► SQL Server (voh.*)
           │                    │
           └── upload/nghe ──► Dropbox

  CLOUDFLARE SỐNG LẠI (admin bấm nút)
  10.1.1.211 ── đẩy thay đổi ──► D1
```

Bản dự phòng là **một tiến trình Node.js**:

1. **Web + API**: chạy lại đúng code `src/worker` và `src/web` hiện có, không viết app thứ hai.
2. **DB làm việc**: SQLite qua một lớp giả lập D1, giữ nguyên câu SQL và bộ `migrations/`.
3. **Đồng bộ**: kéo thay đổi từ Cloudflare về SQLite rồi đẩy sang `voh.*` trong vài giây.

App không đọc/ghi thẳng SQL Server vì như vậy phải viết lại gần hết câu SQL sang T-SQL và nuôi hai bản code. Cách trên giống `dangkyps` đang chạy (`app/services/mssql_sync.py`).

## 5. Các chế độ

| Chế độ | Làm gì |
|---|---|
| **Chờ** (mặc định) | Đồng bộ một chiều cloud → local → SQL Server. Web local chỉ xem |
| **Dự phòng** | Ngừng kéo từ cloud. Cho tạo phiếu, upload, duyệt. Ghi lại mọi thay đổi |
| **Trả về** | Khóa ghi trên cloud, so từng phiếu; bị sửa ở cả hai nơi thì người trực chọn bản giữ; ghi lên D1, mở khóa, quay lại chế độ Chờ |

- Web local hiện cảnh báo khi không gọi được Cloudflare, và báo khi Cloudflare đã sống lại.
- Chống trùng mã phiếu: vào chế độ Dự phòng thì số thứ tự **nhảy cách 1000** (cloud đang `A153` thì local cấp từ `A1154`).

## 6. Đồng bộ dữ liệu

**Phía Cloudflare** (chỉ thêm):

- Migration mới: bảng `change_log` và trigger trên các bảng cần đồng bộ.
- API `/api/sync/v1`: tải toàn bộ lần đầu (chia trang), lấy thay đổi theo con trỏ, nhận thay đổi khi trả về, khóa/mở ghi.
- Xác thực bằng khóa dài `SYNC_KEY` (secret Cloudflare, chép vào `.env`), chỉ qua HTTPS.

**Phía SQL Server**:

- Schema `voh`; bảng và cột được tạo tự động theo cấu trúc SQLite. Không đụng `dbo.*`.
- Đồng bộ: `users`, `user_roles`, `user_channel_roles`, `channels`, `programs`, `program_channels`, `frame_slots`, `asset_forms`, `asset_files`, `reviews`, `reruns`, `partner_devices`, `audit_log`, `settings`.
- Không đồng bộ: `upload_sessions`, `login_throttle`. Mã băm mật khẩu (`pw_hash`) không cần gửi về vì đăng nhập bằng SSO.
- Dùng thư viện Node `mssql` (không cần ODBC Driver; dòng `MSSQL_DRIVER` trong `.env` được bỏ qua).

## 7. Đăng nhập bản dự phòng

- `/login/sso` → HTV Dashboard → `POST /api/auth/sso` kèm token → kiểm tra bằng `HTV_SSO_SECRET` → tìm username trong bảng `users` (không phân biệt hoa thường) → cấp phiên như đăng nhập thường.
- Đăng xuất ở Dashboard thì app cũng đăng xuất (như `dangkyps`).
- User chưa có hoặc đã khóa trên Cloudflare thì không vào được. Quyền giữ nguyên như trên Cloudflare.

## 8. Các giai đoạn

| GĐ | Việc | Xong khi |
|---|---|---|
| **1. Chạy local** | `local/`: server Node, lớp D1 trên SQLite, giao diện đã build, đăng nhập SSO, thay hàm chỉ có trên Workers | Chạy trên máy thử: đăng nhập SSO, xem dữ liệu mẫu; bản Cloudflare chạy như cũ |
| **2. Đồng bộ về** | `change_log`, API đồng bộ, kéo dữ liệu, đẩy sang `voh.*` | Tạo phiếu trên cloud, vài chục giây sau thấy ở local và SQL Server; ngắt rồi nối lại tự bù đủ |
| **3. Chế độ Dự phòng** | Nút chuyển chế độ, nhảy số, upload/duyệt trên local | Chặn đường tới Cloudflare: làm trọn một phiếu từ tạo đến duyệt |
| **4. Trả về** | Khóa ghi cloud, đẩy thay đổi, xử lý xung đột | Diễn tập trọn vòng, số liệu hai bên khớp |
| **5. Cài lên 10.1.1.211** | `setup.bat` (tự chạy khi bật máy, mở firewall cổng 8005), `.env.example`, tài liệu cho người trực | Người trực chuyển chế độ được mà không cần lập trình viên |
| **Tùy chọn** | Sửa app đối tác để trỏ sang bản dự phòng khi sự cố | Đối tác ghi được AssetForm ID vào bản dự phòng |

Sau giai đoạn 2, dữ liệu VOH đã có trong SQL Server tại đài. Phần Cloudflare chỉ triển khai khi bạn nói "Triển khai".

## 9. Cần có trên 10.1.1.211

- Node.js 22.19 trở lên, cổng 8005 còn trống (8004 là app video).
- **Ra được internet** tới Cloudflare và Dropbox; gọi được máy SSO. Kiểm tra trước giai đoạn 5.
- `.env` (tự điền, không gửi vào chat, không đưa lên git):

```
MSSQL_SERVER=10.1.1.211,1433
MSSQL_DATABASE=DangKyPhatSong
MSSQL_USER=web_htv
MSSQL_PASSWORD=
HTV_SSO_SECRET=
HTV_SSO_SERVER_URL=http://ttphtl.htv.com.vn,http://10.1.1.215
HTV_SSO_APP_URL=http://10.1.1.211:8005
CLOUD_URL=https://dkps-audio.htv-voh.workers.dev
SYNC_KEY=
SESSION_SECRET=
DROPBOX_APP_KEY=
DROPBOX_APP_SECRET=
DROPBOX_REFRESH_TOKEN=
```

Bộ khóa Dropbox cho máy này lấy bằng `node scripts/dropbox-auth.mjs`.

## 10. Giới hạn

- Thay đổi trên cloud trong khoảng ~10 giây ngay trước sự cố có thể chưa về local.
- Không dùng được nếu mất internet, Dropbox lỗi, máy SSO lỗi hoặc `10.1.1.211` hỏng.
- Bản dự phòng chỉ mở được trong LAN cơ quan (hoặc VPN).
- Xung đột được chọn theo cả phiếu, không ghép từng ô của hai bản.
- Đổi cấu trúc DB về sau: migration phải giữ được trigger `change_log`; sẽ có test kiểm tra.
