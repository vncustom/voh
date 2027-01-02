# Bản dự phòng chạy tại đài

Chạy đúng code `src/worker` và `src/web` trên Node, SQLite thay D1, đăng nhập HTV SSO thay mật khẩu.
Kế hoạch đầy đủ: [`../docs/plan-du-phong-local.md`](../docs/plan-du-phong-local.md).

**Xong giai đoạn 1–5 phần code, chưa dùng cho người dùng thật:** phần Cloudflare đã triển khai ngày 02/01/2027; chưa đặt
`SYNC_KEY`, chưa cài lên `10.1.1.211`.

Người trực đọc: [`../docs/nguoi-truc-du-phong.md`](../docs/nguoi-truc-du-phong.md).

## Cài lên 10.1.1.211

Làm một lần. Phía Cloudflare (mục **Đồng bộ** bên dưới) phải triển khai trước thì máy mới lấy được dữ liệu.

**1. Kiểm tra máy.** Cần Node.js 22.19 trở lên cài cho mọi người dùng, cổng 8005 trống, và ra được các địa chỉ sau:

```powershell
netstat -ano | findstr ":8005"
'dkps-audio.htv-voh.workers.dev','api.dropboxapi.com','registry.npmjs.org' | ForEach-Object { Test-NetConnection $_ -Port 443 }
Test-NetConnection ttphtl.htv.com.vn -Port 80
```

**2. Chép mã.** Trên máy đang có mã, rồi chép thư mục kết quả sang `D:\dkps-audio` của 10.1.1.211 (hoặc `git clone` sau
khi đã commit):

```powershell
robocopy D:\Kythuat\voh\dkps-audio D:\dkps-audio-chuyen /E /XD node_modules dist dist-local data-local .wrangler logs *.old D:\Kythuat\voh\dkps-audio\backup /XF .env .dev.vars *.log *.csv
```

Không chép `.env` và `data-local` của máy thử.

**3. Bấm đúp `setup.bat`** (bấm Yes khi hỏi quyền). Lần đầu Notepad mở `.env`; điền các dòng trống rồi lưu và đóng:

| Dòng | Lấy ở đâu |
|---|---|
| `HTV_SSO_SECRET` | giống `.env` của app video `dangkyps` |
| `DROPBOX_APP_KEY`, `DROPBOX_APP_SECRET` | của **đúng app Dropbox mà Cloudflare đang dùng** (trang Dropbox App Console); app khác không thấy file cũ |
| `DROPBOX_REFRESH_TOKEN` | chạy `node scripts/dropbox-auth.mjs` ở cửa sổ khác; bỏ qua phần hướng dẫn `wrangler` / `.dev.vars` script in ra |
| `SYNC_KEY` | đúng chuỗi đã đặt làm secret trên Cloudflare |
| `MSSQL_PASSWORD` | mật khẩu của `web_htv` |

Bộ cài tải thư viện, build, kiểm tra từng kết nối (dòng `LỖI` thì dừng, sửa `.env` rồi chạy lại), mở cổng, và đặt tác vụ
`DkpsAudioDuPhong` chạy khi bật máy bằng tài khoản SYSTEM.

**4. Xác nhận.** Từ **máy khác** mở `http://10.1.1.211:8005`, đăng nhập, mở `/api/local/sync`. Khởi động lại máy
10.1.1.211 một lần và thử lại.

Báo *"máy '...' đang được ghi voh.*"* nghĩa là máy thử từng ghi SQL Server: tắt đồng bộ ở máy đó, đặt `MSSQL_TAKEOVER=1`.

`setup.bat` đặt quyền cho thư mục cài: chỉ Administrators và SYSTEM được sửa; `.env` và `data-local` người khác không đọc
được. Vì vậy sửa `.env`, chép bản mới đè lên hay chạy `npm run local:check` đều cần mở bằng **Run as administrator**.

Nếu máy khác không mở được trang dù trên 10.1.1.211 mở được: xem trong Windows Firewall có luật **chặn** `node.exe` không
(sinh ra khi ai đó bấm Cancel ở hộp hỏi của Windows) và xóa luật đó.

Bản dự phòng chạy `http` trong LAN: người nghe lén được mạng nội bộ lấy được phiên đăng nhập và mã upload Dropbox tạm thời.

| Việc | Cách làm |
|---|---|
| Cập nhật bản mới | Chép mã đè lên (bước 2), chạy lại `setup.bat`. Không làm lúc đang Dự phòng. Hỏng giữa chừng thì bản cũ được trả lại và chạy tiếp |
| Kiểm tra cấu hình, kết nối | `npm run local:check` |
| Trang không mở được | `khoi-dong-lai.bat`; log ở `logs\console.log` |
| Máy không tải được thư viện | Chép thêm `node_modules` và `dist-local` từ máy đã build, chạy `setup.bat /offline` |
| Gỡ tự chạy | Chạy `schtasks /delete /tn DkpsAudioDuPhong /f` bằng quyền quản trị, rồi khởi động lại máy |

## Chạy trên máy thử

Cần Node 22.19 trở lên.

```powershell
npm install
copy local\.env.example .env     # điền SESSION_SECRET, HTV_SSO_SECRET, Dropbox; để trống CLOUD_URL
npm run local:build
npm run local:start              # http://localhost:8005
```

- Dữ liệu nằm ở `data-local/dkps-audio.db`; xóa file này là làm lại từ đầu.
- Muốn đăng nhập được, username SSO phải có trong bảng `users` của file đó. Dữ liệu mẫu chỉ có `lyhan`.
- Thử trên máy khác `10.1.1.211` thì để trống `HTV_SSO_APP_URL`.
- Chưa điền Dropbox thì xem và duyệt được, upload và nghe file báo lỗi.

## Đồng bộ

`cloud (D1) -> SQLite -> SQL Server (voh.*)`, mỗi `SYNC_SECONDS` giây. Bật bằng `CLOUD_URL` và `SYNC_KEY` trong `.env`.

Phía Cloudflare, làm một lần (là triển khai production):

1. `npm run db:backup`
2. `npm run db:migrate:remote` (thêm bảng `change_log`, trigger và bảng khóa `sync_lock`; **phải chạy trước** bước 3)
3. `npm run deploy`
4. `npx wrangler secret put SYNC_KEY`, dán một chuỗi ngẫu nhiên (sinh như `SESSION_SECRET`), ghi đúng chuỗi đó vào `.env`

Sau bước 3 chạy `node scripts/smoke.mjs https://dkps-audio.htv-voh.workers.dev`.

**Gỡ lại nếu có trục trặc.** Dashboard Rollback chỉ lùi code, trigger của `0013` vẫn chạy. Lần lượt:

1. Tắt API đồng bộ và khóa ghi: `npx wrangler secret delete SYNC_KEY`.
2. Chỉ khi chính trigger gây lỗi: liệt kê lệnh xóa rồi chạy từng lệnh bằng `npx wrangler d1 execute dkps-audio --remote`:
   `SELECT 'DROP TRIGGER ' || name || ';' FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_sync_%'`.
   **Không** xóa bảng `change_log` khi trigger còn, mọi thao tác ghi sẽ lỗi.

`SYNC_KEY` đọc được toàn bộ dữ liệu và **ghi được dữ liệu phiếu** lên cloud (qua chức năng trả về): giữ như mật khẩu, lộ
thì đổi ngay.

Lần đồng bộ đầu **thay toàn bộ** dữ liệu trong `data-local/` bằng dữ liệu cloud (dữ liệu thử nhập ở local sẽ mất), và từ
đó người đăng nhập được là user trên cloud.

SQL Server:

- Điền `MSSQL_PASSWORD`, rồi `npm run local:test-sql` để thử quyền và dữ liệu (chỉ chạy khi `voh` còn trống, xóa sạch sau khi thử).
- Bảng `voh.*` tự tạo. Đồng bộ một chiều: sửa tay trong SQL Server sẽ bị ghi đè. Mỗi lần khởi động chép lại toàn bộ.
- Chỉ **một máy** được ghi `voh.*` (tên máy lưu ở `voh.sync_meta`). Chuyển máy thì đặt `MSSQL_TAKEOVER=1` trên máy mới, và
  tắt đồng bộ ở máy cũ.
- SQL Server tắt thì web và phần kéo từ cloud vẫn chạy; thay đổi được giữ lại và đẩy khi SQL Server có lại.

Xem tình trạng: đăng nhập bằng admin rồi mở `/api/local/sync` (`ok`, `at` = lần thành công gần nhất, `error`, `pending`).
Cửa sổ chạy server cũng in lỗi.

## Chế độ Chờ, Dự phòng và trả dữ liệu về

| | Chờ (mặc định) | Dự phòng |
|---|---|---|
| Lấy dữ liệu từ cloud | Có | Không (chỉ hỏi xem cloud còn sống không) |
| Đẩy sang `voh.*` | Có | Có |
| Web local | Chỉ xem | Tạo phiếu, upload, duyệt. Quản trị (người dùng, danh mục, khung, máy đối tác) bị khóa |

- Admin bấm **Chuyển sang Dự phòng** trên thanh đầu trang. Khi không gọi được Cloudflare, mọi người thấy cảnh báo đỏ.
- Chế độ được lưu lại: tắt mở server vẫn đang Dự phòng.
- Số phiếu, số file... nhảy cách 1000 (cloud đang `A153` thì tại đây cấp từ `A1154`).
- Upload bản mới **không xóa** bản cũ trên Dropbox (cloud còn đang trỏ tới bản đó).
- Đổi kênh của phiếu đã có file thì file vẫn **được đổi tên trên Dropbox** như bình thường; cloud chưa biết tên mới
  cho tới khi trả dữ liệu về.
- **Về chế độ chờ** chỉ được khi chưa làm gì. Đã làm rồi thì dùng **Trả về Cloudflare**. Muốn bỏ hẳn dữ liệu làm thử:
  tắt server, xóa thư mục `data-local/` (file đã upload vẫn còn trên Dropbox).

### Trả về Cloudflare

Khi Cloudflare sống lại, báo mọi người ngừng nhập rồi admin bấm **Trả về Cloudflare**.

1. Khóa ghi trên cloud (ai thao tác lúc đó được báo thử lại sau; xem và đăng nhập vẫn được). Máy đài cũng tạm khóa.
2. So từng phiếu, cùng file, kết quả duyệt và lịch phát lại của nó, giữa ba bản: lúc chuyển sang Dự phòng, tại đài, trên
   cloud. Chỉ một bên sửa thì lấy bản đã sửa.
3. Phiếu bị sửa **ở cả hai nơi**: chưa ghi gì, mở khóa, người trực chọn *Bản tại đài* hoặc *Bản Cloudflare* cho từng phiếu.
4. Ghi lên cloud, mở khóa, về chế độ chờ và tải lại toàn bộ từ cloud.

- Bản bị bỏ (tại đài, hoặc bản Cloudflare bị đè khi chọn Bản tại đài) được lưu ở `data-local/tra-ve/tra-ve-<thời điểm>.json`.
- File gắn với file thật trên Dropbox nên xét riêng theo loại: loại nào tại đài không đụng thì giữ theo cloud, kể cả khi
  phiếu chọn Bản tại đài.
- Hai bên xếp lịch trùng giờ cùng kênh thì vẫn đưa lên, có hộp báo phiếu nào trùng để sửa.
- Đưa lên được: phiếu, file, kết quả duyệt, lịch phát lại, chương trình mới thêm, nhật ký. Người dùng, quyền, kênh, khung
  phát sóng không đổi được từ máy này.
- Đứt mạng giữa chừng: máy vẫn ở chế độ Dự phòng, bấm lại là tiếp tục. Một phần phiếu có thể đã lên cloud.
- Khóa trên cloud tự hết hạn sau 5 phút nếu máy đài hỏng giữa chừng.
- Sau khi trả về, số phiếu trên cloud cấp tiếp sau số lớn nhất làm tại đài (vd A1155).

## Thử khi chưa triển khai lên Cloudflare

Cho Worker chạy trên máy này làm "cloud". Trong `.env` đặt `CLOUD_URL=http://localhost:8799` và `SYNC_KEY` (chuỗi ngẫu
nhiên từ 32 ký tự), rồi:

```powershell
npm run local:build
npm run db:migrate:local
npx wrangler dev --assets dist-local/web --port 8799 --var SYNC_KEY:<đúng chuỗi trong .env>   # cửa sổ 1
npm run local:start                                                                           # cửa sổ 2
```

Tắt cửa sổ 1 là giả lập Cloudflare down, mở lại rồi bấm **Trả về Cloudflare**. Lưu ý: nếu `.env` có khóa Dropbox thật thì file upload thử vào Dropbox thật.

## Kiểm tra sau khi sửa

```powershell
npm run local:test          # build phần máy chủ và chạy test (SSO giả, SQLite trong bộ nhớ)
npm run local:typecheck
npm run typecheck           # bản Cloudflare
```

Nên chạy `local:test` trên chính máy sẽ cài: test kiểm tra luôn bản Node ở đó xử lý đúng câu SQL.

## Thành phần

| File | Việc |
|---|---|
| `db.ts` | Lớp giả lập D1 trên `node:sqlite`, chạy `migrations/` |
| `sso.ts` | Đăng nhập HTV SSO và đăng xuất đồng thời (cùng luồng với `dangkyps`) |
| `app.ts` | Ghép API của Worker, SSO, giao diện |
| `pull.ts` | Kéo dữ liệu từ `/api/sync/v1` (`src/worker/routes/sync.ts`) về SQLite |
| `mssql.ts`, `mssql-driver.ts` | Chép SQLite sang `voh.*` |
| `sync.ts`, `tables.ts` | Vòng đồng bộ và tình trạng; đọc cấu trúc bảng |
| `mode.ts` | Chế độ Chờ / Dự phòng, nhảy số, chụp dữ liệu lúc chuyển (`base_*`), ghi lại dòng đổi (`backup_changes`) |
| `return.ts` | Trả dữ liệu về cloud; phía cloud là `src/worker/routes/sync-return.ts` và `lib/write-lock.ts` |
| `static.ts`, `server.ts` | Trả file giao diện, mở cổng HTTP |
| `main.ts` | Đọc `.env` và khởi động |
| `check.mjs` | Tạo `.env`, kiểm tra cấu hình và kết nối trước khi cài |
| `service.ps1`, `../setup.bat`, `../run.bat`, `../khoi-dong-lai.bat` | Cài, mở cổng, tự chạy khi bật máy, khởi động lại |

Thêm bảng mới: khai trong `src/worker/lib/sync-tables.ts` và tạo trigger trong migration. Dựng lại bảng (DROP / RENAME)
thì phải tạo lại trigger. `local:test` báo nếu thiếu.

Sửa `src/worker` mà dùng thêm tính năng chỉ có trên Cloudflare thì phải bổ sung ở đây; `local:test` giúp phát hiện.
