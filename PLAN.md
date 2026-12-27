# Kế hoạch: Phần mềm đăng ký phát sóng Audio (Radio)

> Dựa trên project `dkps4k` (FastAPI + SQLite + FTP, chạy tại đài) và 4 ảnh trong `image tham khao/`.
> Đích đến: **Cloudflare Workers (Hono) + D1 + Dropbox cá nhân**.

---

## Cập nhật 27/12/2026 (thay thế các mục duyệt bên dưới)

- **Duyệt tuần tự:** nội dung (kịch bản) → kiểm tra phát sóng → duyệt phát sóng. mp3 không bắt buộc ở lần gửi đầu. Trạng thái: `nhap`, `cho_duyet_nd`, `da_duyet_nd`, `cho_duyet_ps`, `dat_chuan`, `hoan_thanh`, `tra_lai`, `huy`.
- **Phân quyền:** Kiểm tra / Duyệt phát sóng gán theo người và theo kênh (`user_channel_roles`), không còn suy ra từ Ban Chương trình.
- **MD5** của file mp3 lưu ở `asset_files.md5`, trình duyệt tính khi upload.

## Cập nhật 24/12/2026 (thay thế các mục liên quan bên dưới)

- **Trường mới** `AssetForm ID` và `Title Etere` (text; cột `etere_asset_id`, `etere_title`): chỉ vai trò `mod` (hoặc admin) nhập, người tạo phiếu không nhập được. Mã `A<n>` vẫn là **mã phiếu** của app.
- **Tên file sau upload:** `<tên gốc không dấu>_<mã kênh>_<yyyymmddHHMMSS giờ VN>.<đuôi>`; phải chọn kênh trước khi upload, đổi kênh thì đổi tên file.
- **Lưu file:** Dropbox `/<năm>/<tháng>/<ngày>/<tên file>` (ngày upload); upload lại chỉ giữ bản cuối; đã gửi duyệt thì không thay file.
- **MOD** thêm quyền upload và duyệt cả 3 suất. **API đối tác** `/api/partner/v1`: đọc phiếu, ghi 2 trường Etere; chỉ máy đã đăng ký (tối đa 2, ký ECDSA bằng khóa Windows không xuất được, đăng ký trên trang Máy đối tác, MOD/admin). Không API key, không lọc IP. Không ghi `upload_token` vào nhật ký.
- **Duyệt:** vẫn 3 suất song song, nhưng là *Duyệt nội dung* (Ban phụ trách cùng đơn vị người tạo), *Kiểm tra phát sóng* (nhân viên Ban CT), *Duyệt phát sóng* (Ban phụ trách Ban CT). Quyền duyệt suy ra từ `ds_ban` + `ds_vai_tro`, bỏ 3 vai trò duyệt cũ. Chi tiết: `dkps-audio/docs/van-hanh.md`.

---

## 1. Tóm tắt khác biệt so với app 4K

| | App 4K (`dkps4k`) | App Audio (mới) |
|---|---|---|
| Thứ tự | Kỹ thuật upload file → duyệt → **thư ký** tạo phiếu, gắn file | **Biên tập audio tạo phiếu (AssetForm ID) trước** → upload kịch bản + mp3 vào đúng phiếu → duyệt |
| Vai trò upload | Kỹ thuật | Biên tập audio (không còn thư ký/kỹ thuật) |
| Duyệt | Ban phụ trách + Biên tập viên (song song) | **3 người duyệt song song**: Biên tập kiểm duyệt, Kiểm duyệt nội dung, Kiểm duyệt phát sóng (cả 3 phải Đạt) |
| Kiểm tra file | iCheck + MD5 trên trình duyệt | Chỉ định dạng/dung lượng; **thời lượng tự đọc từ mp3** |
| Số phiếu | `so_phieu` số tự tăng; AssetForm ID nhập tay | **AssetForm ID tự tăng `A1, A2, …`**, được cấp ngay khi biên tập bấm vào mục Upload |
| Lưu file | FTP của đài, proxy do server tạo | **Dropbox cá nhân**, trình duyệt phát trực tiếp mp3 (không cần proxy) |
| Hạ tầng | 1 máy Windows, 1 worker uvicorn | Cloudflare Workers + D1 (serverless) |
| Mới | — | **Lịch phát sóng** theo ngày/tuần và theo kênh, click ra chi tiết |

Giữ nguyên từ 4K: mô hình **users + user_roles**, import user từ CSV, mật khẩu mặc định, trang Người dùng, trang Storage, SSO HTV (JWT HS256), cách tổ chức "trạng thái duyệt + nhận xét bắt buộc khi Không đạt".

---

## 2. Quy trình nghiệp vụ

```
Biên tập audio                                   3 người duyệt SONG SONG
 ① Bấm menu Upload ──► hệ thống cấp A123 ──►   Biên tập      Kiểm duyệt    Kiểm duyệt
 ② Khai báo phiếu ──► ③ Upload kịch bản + mp3   kiểm duyệt     nội dung      phát sóng
 ④ Gửi duyệt ─────────────────────────────►        │             │             │
                                                   └──── cả 3 Đạt ──► ĐÃ DUYỆT (lên lịch)
                                                   └──── bất kỳ ai Không đạt (bắt buộc nhận xét)
                                                              ──► TRẢ LẠI ──► biên tập sửa ──► gửi lại, duyệt lại TỪ ĐẦU
```

**Trạng thái phiếu:** `nhap` → `cho_duyet` → `da_duyet`; nhánh `tra_lai`, `huy`.
Trong `cho_duyet`, mỗi người duyệt có kết quả riêng: `chua` / `dat` / `khong_dat`.

**Quy tắc:**
1. **Cấp ID khi bấm Upload:** vừa vào mục Upload, hệ thống tạo ngay một phiếu nháp và cấp `A<n>`. Phải có AssetForm ID mới được upload; không có upload "mồ côi".
   - Để không sinh ID rỗng mỗi lần mở trang: nếu biên tập **đang có một phiếu nháp chưa điền gì và chưa có file**, trang mở lại đúng phiếu đó thay vì cấp ID mới. Nút **"Tạo phiếu mới"** cấp ID tiếp theo.
   - ID đã cấp không bao giờ tái sử dụng; phiếu nháp rỗng bỏ quên quá 7 ngày được tự chuyển `huy` (Cron Trigger).
2. Biên tập khai báo phiếu (kênh, chương trình, tiêu đề, sapo, ngày, giờ), upload kịch bản + mp3 vào đúng ID đó.
3. Chỉ gửi duyệt được khi đủ: kịch bản `.doc/.docx` + mp3 + thời lượng đã đọc xong + **không trùng giờ cùng kênh** (quy tắc 6).
4. **Duyệt song song:** sau khi gửi, cả 3 người duyệt (mỗi vai trò một suất) cùng thấy phiếu ngay và duyệt độc lập, không phụ thuộc thứ tự. Phiếu thành `da_duyet` khi **đủ 3 suất Đạt**.
5. **Trả lại:** ngay khi có một suất **Không đạt** (nhận xét bắt buộc), phiếu chuyển `tra_lai` và các suất còn lại ngừng duyệt (kết quả đã nhập vẫn lưu làm lịch sử). Biên tập sửa, upload lại nếu cần, gửi lại → mở `round` mới, **cả 3 suất duyệt lại từ đầu** (kết quả round cũ không được tính).
6. **Trùng giờ cùng kênh = cảnh báo và không cho tiếp tục:** khoảng `[giờ bắt đầu, giờ bắt đầu + thời lượng)` không được chồng lên phiếu khác cùng kênh đang `cho_duyet` hoặc `da_duyet`. Kiểm tra (a) ngay khi chọn ngày/giờ (hiện cảnh báo đỏ kèm phiếu đang chiếm giờ, không cho lưu giờ đó), (b) khi mp3 đọc xong thời lượng, (c) khi gửi duyệt. Phép chặn lúc gửi duyệt làm trong **một câu lệnh SQL nguyên tử** (`UPDATE … WHERE NOT EXISTS (phiếu chồng giờ)`) để hai người gửi cùng lúc không cùng qua được. Admin không có ngoại lệ (nếu cần đổi giờ phiếu đã duyệt thì mở lại phiếu).
7. Sau khi gửi duyệt, khóa file/nội dung. Muốn sửa phiếu đã duyệt: admin "mở lại" → các duyệt cũ mất hiệu lực (ghi audit).
8. Lịch phát sóng hiển thị mọi phiếu (màu theo trạng thái).

---

## 3. Phiếu (AssetForm) – các trường

| Trường | Kiểu / ràng buộc |
|---|---|
| **AssetForm ID** | Tự động `A` + số tăng dần (`A1`, `A2`…), không sửa, không tái sử dụng (hủy phiếu = đổi trạng thái `huy`, không xóa) |
| Kênh sóng | Chọn: FM 99.9 MHz · FM 95.6 MHz · FM 87.7 MHz · FM 92.5 MHz · AM 610 KHz (bảng `channels`, admin sửa được) |
| Tên chương trình | Chọn từ danh mục (vd: *Sàn diễn đời và nghề*, *Luật sư của bạn*); biên tập có thể thêm mới |
| Tiêu đề | Bắt buộc, **tối đa 22 từ** (đếm từ cả ở trình duyệt và Worker; tách theo khoảng trắng, bỏ khoảng trắng thừa) |
| Giới thiệu ngắn (Sapo) | Bắt buộc, nhiều dòng, giới hạn ký tự hợp lý (đề xuất 500) |
| File kịch bản | `.doc`/`.docx`, ≤ 5 MB, kiểm tra cả phần mở rộng lẫn chữ ký file (zip `PK` / OLE `D0CF11E0`) |
| File tape | **Bắt buộc `.mp3`**, ≤ 500 MB, kiểm tra chữ ký (ID3 / frame-sync) |
| Ngày phát sóng | Ngày (không cho chọn quá khứ khi tạo mới, admin ngoại lệ) |
| Giờ bắt đầu | `HH:MM` |
| Thời lượng | **Chỉ đọc**, tự điền khi upload mp3; hiển thị `mm:ss`; "Giờ kết thúc" = bắt đầu + thời lượng (như ảnh `hinh1.jpg`) |

---

## 4. Kiến trúc

```
Trình duyệt (React SPA)
   │  /api/*                         │  mp3: gửi từng khúc (hoặc POST thẳng link tạm) 
   ▼                                 ▼
Cloudflare Worker (Hono) ───────► Dropbox API (content + metadata)
   │  static assets (SPA)
   ▼
D1 (SQLite)  ──  KV/Cache (access token Dropbox)
```

- **Một Worker duy nhất** phục vụ cả SPA (Workers Static Assets) và API Hono (`/api/*`).
- **Frontend:** React + Vite + TypeScript + **Ant Design** (ảnh tham khảo là giao diện antd: form, RangePicker, Table, Drawer, Upload) + **FullCalendar** (ảnh lịch đúng là FullCalendar `timeGridWeek/timeGridDay/listWeek`) + TanStack Query.
- **Backend:** Hono + Zod validator (+ Hono RPC client để dùng chung kiểu), D1 qua `env.DB`, `db.batch()` cho thao tác cần nguyên tử (duyệt, tạo phiếu).
- **Auth:** cookie phiên ký HMAC (JWT HS256 bằng `hono/jwt`, HttpOnly, Secure, SameSite=Lax, 12h); mật khẩu **PBKDF2-SHA256 100.000 vòng** (WebCrypto; Workers giới hạn 100k vòng, không có scrypt).
- **Storage:** interface `StorageBackend` (như 4K) + `DropboxStorage`; sau này đổi backend (R2/S3) chỉ viết lớp mới.
- **Một repo:** `src/web` (SPA), `src/worker` (Hono), `migrations/` (D1 SQL), `scripts/` (nạp user CSV, lấy Dropbox refresh token), `tests/`.

### 4.1 Vấn đề kỹ thuật cốt lõi: upload mp3 500 MB lên Cloudflare

Worker **chỉ nhận body request ≤ 100 MB** (gói Free/Pro) → **không thể** làm như 4K (đẩy cả file qua server). Giải pháp:

- **Phương án chính (khuyến nghị): upload theo khúc có thể tiếp tục (resumable)** qua Dropbox *upload session*: trình duyệt cắt file thành khúc ~48 MiB (bội của 4 MiB), `PUT /api/uploads/:id/chunk?offset=` → Worker stream sang `upload_session/append_v2` (không buffer, CPU gần như 0) → `finish` chốt file. Mất mạng thì **tiếp tục từ offset đã nhận** (tốt hơn 4K, vốn phải upload lại từ đầu).
- **Cập nhật 23/12/2026:** đường trình duyệt → Cloudflare quá chậm (đo được ~0,2 MB/s), nên trình duyệt gửi các khúc 8 MiB **song song, thẳng lên Dropbox** (upload session `concurrent`); Worker chỉ mở phiên, cấp token tạm chỉ-ghi và chốt file. Phương án B (link upload tạm) đã bỏ.
- → **Spike M0 quyết định** dùng A hay B (mặc định A).
- File kịch bản (≤ 5 MB): multipart qua Worker → `files/upload`.
- **Phát/tải mp3:** Worker trả 302 tới `files/get_temporary_link` (link 4h, hỗ trợ HTTP Range) → `<audio>` tua được, băng thông không đi qua Worker. Mỗi lần bấm phát/tải sinh link mới.
- **Thời lượng:** đọc ngay trên trình duyệt trước/trong lúc upload (thư viện `music-metadata` hoặc parser MP3 nhỏ: header Xing/VBRI, nếu không có thì quét frame) → gửi `duration_sec` lúc `finish`. Worker kiểm tra chéo bằng cách đọc 64 KB đầu qua Range (đúng chữ ký mp3, bitrate hợp lý) và đối chiếu dung lượng với Dropbox (`get_metadata`) — không tin hoàn toàn số do client gửi.
- **Dropbox xác thực:** tạo Dropbox App loại *Scoped / App folder* (chỉ truy cập `/Apps/<tên app>`), scope `files.content.read/write`, `files.metadata.read/write`, `account_info.read`. Lấy **refresh token một lần** (script `scripts/dropbox-auth.mjs`), lưu bằng `wrangler secret`; Worker đổi sang access token, cache ~3h50. **Bạn tự chạy bước OAuth và đặt secret — không gửi app secret/refresh token vào chat.**
- **Đặt tên trên Dropbox (bất biến theo ID, không bao giờ phải đổi tên như proxy bên 4K):**
  - `/tape/A123/v1_<tên-không-dấu>.mp3`
  - `/kichban/A123/v1_<tên-không-dấu>.docx`
  - Upload lại → `v2`, `v3`…; bản cũ giữ (có thể dọn theo lịch).

### 4.2 Lịch phát sóng (ảnh `lich phat song.jpg`, `sidebar.jpg`)

- Hàng nút kênh (5 kênh) – chọn kênh nào xem kênh đó; nhớ lựa chọn trong URL (`?channel=FM999&view=timeGridWeek&date=…`).
- Điều hướng ‹ › / Hôm nay; chế độ **Tuần / Ngày / Lịch biểu** (FullCalendar), tiêu đề "21 – 27 tháng 12, 2026".
- Khối sự kiện: `[giờ bắt đầu – giờ kết thúc]`, tên chương trình + tiêu đề, **màu theo trạng thái**; nút **"Chú thích màu"** (nháp = xám, chờ duyệt = cam, đã duyệt = xanh lá, … — bảng màu chốt khi làm UI). Phiếu chưa có mp3 (chưa biết thời lượng) hiển thị 30 phút nét đứt.
- **Click khối → ngăn kéo (Drawer) bên phải** như `sidebar.jpg`: tên kênh + ngày, ảnh/placeholder, tiêu đề + **AssetForm ID**, chương trình, người tạo, **3 người duyệt (kèm thời điểm)**, sapo, file kịch bản (tải), **trình phát mp3**, nút **Tải xuống**, trạng thái, nút "Mở phiếu".
- API: `GET /api/schedule?channel=&start=&end=` trả danh sách nhẹ theo khoảng thời gian hiển thị (có index `(channel_id, air_start)`).

---

## 5. Cơ sở dữ liệu D1 (đề xuất)

```sql
-- Người dùng (giữ nguyên cấu trúc 4K để dùng lại CSV)
users(username PK, full_name, ds_ban, ds_phong, ds_to, ds_vai_tro, job_title, email, phone,
      pw_hash, must_change_pw, active)
user_roles(username FK, role, PK(username, role))
  -- role: admin | bien_tap_audio | bien_tap_kiem_duyet | kiem_duyet_noi_dung | kiem_duyet_phat_song

channels(id PK, code, name, sort_order, color, active)            -- 5 kênh seed
programs(id PK, name UNIQUE, group_name, active)                    -- danh mục chương trình

asset_forms(
  seq INTEGER PRIMARY KEY AUTOINCREMENT,                            -- A + seq
  asset_form_id TEXT GENERATED ALWAYS AS ('A' || seq) VIRTUAL UNIQUE,
  channel_id FK, program_id FK, title, sapo,
  air_date TEXT, air_time TEXT,                                     -- giờ Việt Nam (Asia/Ho_Chi_Minh)
  duration_sec INTEGER,                                             -- NULL tới khi upload mp3
  air_start TEXT, air_end TEXT,                                     -- 'YYYY-MM-DD HH:MM', phục vụ lịch + kiểm tra trùng
  status /*nhap|cho_duyet|da_duyet|tra_lai|huy*/, round INTEGER DEFAULT 0,   -- round tăng mỗi lần gửi duyệt
  created_by, created_at, updated_by, updated_at, submitted_at)
  INDEX(channel_id, air_start), INDEX(status), INDEX(created_by)

asset_files(id PK, asset_seq FK, kind /*script|tape*/, version, original_name,
            dropbox_path, size_bytes, dropbox_content_hash, duration_sec,
            status /*uploading|ready|failed*/, is_current, uploaded_by, uploaded_at)

upload_sessions(id PK, asset_seq FK, kind, dropbox_session_id, size_bytes, received,
                original_name, created_by, created_at)             -- để resume / dọn rác

reviews(asset_seq FK, round, slot /*bt_kiem_duyet|noi_dung|phat_song*/,
        result /*chua|dat|khong_dat*/, reviewer, comment, reviewed_at,
        PK(asset_seq, round, slot))   -- khi gửi duyệt tạo sẵn 3 dòng 'chua' cho round mới
audit_log(id PK, at, username, action, entity, entity_id, detail_json)
settings(key PK, value)                                             -- cấu hình lưu CSDL (như 4K)
```

Ghi chú: phiếu `da_duyet` khi round hiện tại đủ 3 dòng `dat`; có dòng `khong_dat` → `tra_lai` (cập nhật trạng thái + dòng review trong một `db.batch()`). AUTOINCREMENT đảm bảo ID không trùng/không tái dùng kể cả khi nhiều người tạo phiếu cùng lúc; thời gian lưu dạng chuỗi giờ VN để tránh nhầm múi giờ (Worker chạy UTC).

---

## 6. Phân quyền

| Vai trò | Được làm |
|---|---|
| `bien_tap_audio` | Bấm Upload để được cấp AssetForm ID, khai báo/sửa/upload/gửi duyệt phiếu **của mình**, xem lịch |
| `bien_tap_kiem_duyet` | Duyệt suất *Biên tập kiểm duyệt* |
| `kiem_duyet_noi_dung` | Duyệt suất *Kiểm duyệt nội dung* |
| `kiem_duyet_phat_song` | Duyệt suất *Kiểm duyệt phát sóng* |
| `admin` | Tất cả + Người dùng, Storage, Danh mục, mở lại phiếu, audit. **Tài khoản admin của app: username `lyhan`** (cấp qua biến `ADMIN_USERS=lyhan`) |
| (mọi user đăng nhập) | Xem lịch phát sóng + chi tiết |

Người duyệt được chọn **theo vai trò** (bất kỳ ai có vai trò đó đều duyệt được suất của mình, không gắn theo chương trình). Một người có thể giữ nhiều vai trò (như 4K), nhưng **không được tự duyệt phiếu do chính mình tạo**; mỗi người chỉ duyệt một suất trên cùng một phiếu/round (nếu giữ 2 vai trò duyệt, phải là 2 người khác nhau cho 2 suất). Biên tập audio chỉ thấy/sửa phiếu của mình; admin thấy tất cả.

---

## 7. Màn hình / menu

1. **Lịch phát sóng** (mọi người) — mục 4.2.
2. **Upload** (biên tập audio) — vừa bấm vào menu là **cấp ngay AssetForm ID** (`A123`, hiện to ở đầu trang; dùng lại phiếu nháp rỗng nếu có — quy tắc 1 mục 2). Trang gồm: ① khối **Tạo phiếu** (form khai báo kênh/chương trình/tiêu đề/sapo/ngày/giờ, cảnh báo trùng giờ); ② khối **Upload** vào đúng ID đó → kịch bản + mp3 (thanh tiến độ, tiếp tục khi đứt mạng, hiện thời lượng đọc được); ③ nút **Gửi duyệt**; bên dưới là **"Phiếu của tôi"** (nháp / bị trả lại có nhận xét nổi bật, nút "Tạo phiếu mới").
3. **Quản lý radio / Phiếu** (ảnh `quan ly radio.png`) — bảng lọc: tên, chương trình, khoảng ngày, trạng thái, kênh, người tạo; xuất Excel; xem chi tiết/lịch sử duyệt.
4. **Kiểm duyệt** — hàng chờ các phiếu `cho_duyet` mà suất của vai trò mình còn `chua` (3 người duyệt thấy cùng lúc, thấy kết quả của nhau); trang duyệt có player mp3, link kịch bản, thông tin phiếu, lịch sử các round; nút **Đạt / Không đạt** (Không đạt bắt buộc nhận xét).
5. **Người dùng** (admin) — như 4K: lọc theo ban/vai trò, gán vai trò hàng loạt, đặt lại mật khẩu, khóa/mở, nạp CSV.
6. **Storage** (admin) — trạng thái Dropbox (đã kết nối?, dung lượng đã dùng/còn lại, thử ghi/đọc, link cấp lại token).
7. **Danh mục** (admin) — Kênh, Chương trình.
8. **Nhật ký** (admin) — audit.

Ngoài phạm vi v1 (có trong ảnh tham khảo nhưng bạn chưa yêu cầu): MC/host, khách mời, LIVE, "phát lại", ảnh bìa, nội dung chính theo mốc thời gian. Thiết kế DB để thêm sau không phải làm lại.

---

## 8. Người dùng, đăng nhập, bảo mật

- **Admin `lyhan`:** migration đầu tiên tạo sẵn user `lyhan` + vai trò `admin` (nếu CSV chưa có thì vẫn có). Vì Worker không có bước "khởi động" như uvicorn, quyền admin theo `ADMIN_USERS` được kiểm tra ở mỗi lần đăng nhập/nạp CSV. Mật khẩu ban đầu của `lyhan` **không để mặc định**: đặt bằng script `scripts/set-password.mjs` (hash trên máy bạn, ghi thẳng vào D1), không đưa vào repo hay chat.
- Nạp user từ **cùng file CSV của 4K** (458 dòng): script `scripts/import-users.mjs` đọc CSV cục bộ → sinh SQL `INSERT … ON CONFLICT DO UPDATE` → `wrangler d1 execute --remote`. Trên trang Người dùng cũng có nút nạp CSV (trình duyệt phân tích CSV rồi gửi từng lô). **CSV chứa thông tin cá nhân → không đưa vào git** (`.gitignore`).
- **Không dùng chung mật khẩu mặc định `14dth@HTV` trên internet công cộng:** app Cloudflare ai cũng truy cập được. Đề xuất: bật **bắt đổi mật khẩu lần đầu** (`must_change_pw=1`, bản 4K để tắt), giới hạn thử sai (khóa tạm theo user+IP, lưu D1/KV), tùy chọn đặt thêm **Cloudflare Access** (Zero Trust) trước toàn bộ app.
- **SSO HTV:** phần xác thực token JWT HS256 làm lại được trên Worker (WebCrypto). Nhưng **Dashboard SSO ở IP nội bộ** (`http://10.1.x.x:8080`) nên: (a) chuyển hướng đăng nhập chạy được vì do trình duyệt trong LAN thực hiện; (b) **Worker không gọi được IP nội bộ** → kiểm tra Single-Log-Out phía server không làm được (chỉ còn phiên 12h) trừ khi Dashboard có địa chỉ public/Cloudflare Tunnel; (c) Dashboard phải cho phép `next=` về domain Cloudflare của app. → làm **sau** đăng nhập user/mật khẩu (M6, tùy chọn).
- Mọi API kiểm tra quyền ở Worker (không tin giao diện); validate đầu vào bằng Zod; CSRF: cookie SameSite=Lax + kiểm tra `Origin` cho request ghi; tên file làm sạch trước khi thành đường dẫn Dropbox; không trả Dropbox token cho trình duyệt, **ngoại trừ** token tạm chỉ có quyền `files.content.write` dùng để upload (chủ dự án chấp thuận 23/12/2026).

---

## 9. Lộ trình (milestone)

| | Nội dung | Kết quả kiểm tra được |
|---|---|---|
| **M0 – Khởi tạo & thử rủi ro** | Project Worker+Hono+Vite+React, `wrangler.jsonc`, D1 (local + remote), migration đầu. Tạo Dropbox app, **spike upload 500 MB** (chunk qua Worker vs link tạm; Range playback), đo PBKDF2 trên Workers | Biết chắc phương án upload; "hello world" chạy trên `*.workers.dev` |
| **M1 – Nền tảng** | Auth (đăng nhập/đăng xuất/đổi mật khẩu), phiên, phân quyền, layout + menu, trang Người dùng + nạp CSV, Danh mục kênh/chương trình, audit log | Đăng nhập được, gán vai trò, import 458 user |
| **M2 – Tạo phiếu & Upload** | Bấm Upload → cấp `A<n>` (tái dùng nháp rỗng), form phiếu (validate 22 từ, cảnh báo/chặn trùng giờ), upload kịch bản, **upload mp3 resumable + đọc thời lượng**, danh sách "Phiếu của tôi", sửa phiếu nháp | Tạo `A1`, upload mp3 500 MB, thời lượng tự điền |
| **M3 – Kiểm duyệt** | Gửi duyệt (chặn trùng giờ nguyên tử), 3 suất duyệt song song, player mp3, Đạt/Không đạt + nhận xét, trả lại → round mới duyệt lại cả 3 suất, mở lại, chặn tự duyệt | Chạy trọn quy trình tới `da_duyet` (đủ 3 Đạt) và nhánh trả lại; 2 người gửi trùng giờ cùng lúc → chỉ 1 người qua |
| **M4 – Lịch phát sóng** | Lịch tuần/ngày/biểu theo kênh, màu trạng thái + chú thích, Drawer chi tiết (phát/tải), hiển thị khung giờ bị chiếm | Giống ảnh tham khảo, click ra chi tiết |
| **M5 – Quản lý & hoàn thiện** | Trang Quản lý radio (lọc, phân trang, xuất Excel), trang Storage (dung lượng Dropbox), nhật ký, dọn upload dở (Cron Trigger), thông báo lỗi tiếng Việt | Đủ chức năng v1 |
| **M6 – Triển khai** | Gắn domain, secrets, kiểm thử trên production, sao lưu (D1 Time Travel + xuất định kỳ), tài liệu vận hành tiếng Việt, (tùy chọn) SSO HTV + Cloudflare Access | Chạy thật |

**Kiểm thử:** Vitest + `@cloudflare/vitest-pool-workers` (API + D1 + luồng duyệt, cấp ID đồng thời), Playwright cho luồng upload/duyệt/lịch với mp3 mẫu; Dropbox được mock ở test, có 1 bộ test tích hợp chạy tay với thư mục thử.

---

## 10. Rủi ro & lưu ý

| Rủi ro | Cách xử lý |
|---|---|
| Body Worker ≤ 100 MB | Upload theo khúc (4.1); spike M0 |
| **Dung lượng Dropbox cá nhân** (gói free chỉ 2 GB). 1 giờ mp3 128 kbps ≈ 58 MB, 320 kbps ≈ 144 MB; 5 kênh × nhiều chương trình/ngày tăng rất nhanh | Cần gói Dropbox đủ lớn; trang Storage cảnh báo khi còn < 10%; chính sách lưu trữ/dọn file cũ (hỏi ở mục 11) |
| Refresh token Dropbox bị thu hồi / hết hạn → toàn app không upload/phát được | Kiểm tra sức khỏe ở trang Storage + báo lỗi rõ cho admin |
| Dropbox giới hạn tốc độ API | Chunk lớn (ít request), cache token, retry/backoff |
| Thời lượng VBR sai số | Ưu tiên header Xing/VBRI, quét frame khi thiếu; Worker kiểm tra chéo |
| PBKDF2 tốn CPU > 10 ms gói Free | Đo ở M0; có thể cần **Workers Paid** (~5 USD/tháng, cũng nâng giới hạn D1/Worker) |
| App công khai trên internet + mật khẩu mặc định chung | Bắt đổi mật khẩu lần đầu, rate-limit, tùy chọn Cloudflare Access |
| SLO của SSO HTV không gọi được IP nội bộ | Xem mục 8 |
| D1 không có transaction nhiều câu lệnh | Dùng `batch()` (nguyên tử) cho duyệt/tạo phiếu; ràng buộc UNIQUE/CHECK làm lớp bảo vệ cuối |

---

## 11. Quyết định đã chốt & câu hỏi còn mở

**Đã chốt (bạn xác nhận):**
- Bấm vào mục Upload là cấp AssetForm ID ngay.
- Duyệt **song song** 3 người; phiếu bị trả lại thì **làm lại từ đầu** (round mới, duyệt lại cả 3).
- Người duyệt **theo vai trò**, không gắn theo chương trình.
- Trùng giờ cùng kênh: **cảnh báo và không cho tiếp tục**.
- Admin của app: username **`lyhan`**.
- Một suất **Không đạt → phiếu trả lại ngay**; các suất còn lại ngừng duyệt.

**Còn mở (đang dùng mặc định, nói nếu muốn khác):**
1. Có **in phiếu** như 4K không? *Mặc định: không (v1).*
2. Danh mục chương trình do ai quản lý? *Mặc định: admin quản lý, biên tập được đề xuất thêm nhanh.*
3. Chính sách giữ file: *Mặc định: giữ vĩnh viễn, chưa tự xóa.*
4. Domain: *Mặc định: `*.workers.dev` lúc dev.*
5. Phiếu nháp **chưa** gửi duyệt có giữ chỗ giờ không? *Mặc định: không; chỉ phiếu `cho_duyet`/`da_duyet` giữ chỗ, ai gửi duyệt trước thì được.*
