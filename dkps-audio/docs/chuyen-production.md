# Dọn dữ liệu thử để đưa vào chạy thật

Làm **một lần**, sau khi đã test xong và **trước khi** người dùng nhập phiếu thật.

> ⚠️ Các bước 3 và 4 **xóa vĩnh viễn** phiếu và file. Chỉ chạy khi chắc chắn trên hệ thống chưa có phiếu nào cần giữ.
> Đã chạy thật rồi thì **không** dùng tài liệu này nữa.

Mọi lệnh chạy trong PowerShell tại thư mục `D:\Kythuat\voh\dkps-audio`.

| Giữ lại | Xóa |
|---|---|
| User, vai trò, kênh sóng, chương trình, máy đối tác | Phiếu, kết quả duyệt, thông tin file, nhật ký |
| Secret trên Cloudflare, kết nối Dropbox | File mp3 / kịch bản thử và bản sao lưu thử trên Dropbox |

## 0. Báo mọi người ngừng dùng
Trong lúc dọn không ai được tạo phiếu hay upload.

## 1. Sao lưu lần cuối

```powershell
npm run db:backup
```

File nằm trong `backup/` (tên theo ngày; chạy lần hai trong cùng ngày sẽ ghi đè, nên đổi tên nếu muốn giữ). Có dữ liệu cá nhân: cất kỹ, không đưa lên git.

## 2. Ghi lại mốc khôi phục D1

```powershell
npx wrangler d1 time-travel info dkps-audio
```

Chép dòng `The current bookmark is '…'`. Nếu lỡ tay, khôi phục được trong 7 ngày (gói Free) hoặc 30 ngày (Paid):

```powershell
npx wrangler d1 time-travel restore dkps-audio --bookmark=<mốc đã chép>
```

## 3. Xóa phiếu thử trong cơ sở dữ liệu

```powershell
npx wrangler d1 execute dkps-audio --remote --file=scripts/reset-test-data.sql
```

Wrangler hỏi xác nhận, gõ `y`. Kiểm tra lại (tất cả phải bằng 0):

```powershell
npx wrangler d1 execute dkps-audio --remote --command "SELECT (SELECT COUNT(*) FROM asset_forms) AS phieu, (SELECT COUNT(*) FROM asset_files) AS file, (SELECT COUNT(*) FROM reviews) AS duyet"
```

Phiếu đầu tiên tạo sau đó sẽ là `A1`.

## 4. Xóa file thử trên Dropbox

Mở <https://www.dropbox.com> → `Apps/dkps-audio`, chọn rồi **Delete**:

- các thư mục năm (`2026`, …);
- các thư mục `A1`, `A2`, … (cách lưu cũ);
- thư mục `spike` (thử nghiệm ban đầu);
- thư mục `_backup` (bản sao lưu của dữ liệu thử; hệ thống tự tạo lại lúc 01:00).

**Không xóa** chính thư mục `dkps-audio`. File đã xóa còn nằm trong *Deleted files* (30 ngày với gói miễn phí), muốn bỏ hẳn thì xóa vĩnh viễn ở đó.

Làm bước 3 và 4 liền nhau: chỉ xóa file mà giữ phiếu thì phiếu sẽ báo lỗi khi nghe/tải.

## 5. Dọn tài khoản và bảo mật

1. **Người dùng** → tìm `user`, `test`, `admin` → tắt **Hoạt động** cho mọi tài khoản dùng chung / thử nghiệm.
2. Xem lại vai trò: lọc theo **Vai trò** (`Biên tập`, `Duyệt nội dung`, `Kiểm tra phát sóng`, `Duyệt phát sóng`, `MOD`, `Quản trị`), gỡ người chỉ được gán để thử. Kiểm tra mỗi kênh đang dùng đều có người Kiểm tra và người Duyệt phát sóng.
3. Chương trình gõ thử: **Danh mục** → tắt. Muốn xóa hết danh mục chương trình để nhập lại (chỉ làm sau bước 3):
   ```powershell
   npx wrangler d1 execute dkps-audio --remote --command "DELETE FROM programs"
   ```
4. Nếu khi thử đã đặt mật khẩu cho tài khoản của người khác: **Reset MK** cho các tài khoản đó.
5. Nếu mật khẩu mặc định đã bị chia sẻ rộng khi thử, đổi lại:
   ```powershell
   npx wrangler secret put DEFAULT_PASSWORD
   ```
6. **Máy đối tác** → gỡ các máy dùng để thử, chỉ giữ máy thật.
7. Nếu từng đặt secret `PARTNER_API_KEY` (cách cũ) thì xóa: `npx wrangler secret delete PARTNER_API_KEY`.
8. Nếu còn secret `SPIKE_KEY` thì xóa (`npx wrangler secret list` để xem):
   ```powershell
   npx wrangler secret delete SPIKE_KEY
   ```

## 6. Kiểm tra trước khi mở cho người dùng

```powershell
node scripts/smoke.mjs https://dkps-audio.htv-voh.workers.dev
```

Sau đó đăng nhập admin:

- **Storage** → *Thử ghi / đọc* thành công; dung lượng Dropbox còn đủ.
- **Storage** → *Sao lưu ngay* thành công (bản sao lưu sạch đầu tiên).
- **Lịch phát sóng** trống; **Quản lý phiếu** không có phiếu nào.
- Mỗi suất duyệt có ít nhất một người đăng nhập được (xem bảng *Ai duyệt phiếu* trong [van-hanh.md](van-hanh.md)).
