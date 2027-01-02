# Bản dự phòng Đăng ký phát sóng Audio: hướng dẫn người trực

Dùng khi trang chính (Cloudflare) **không vào được**. Bản dự phòng chạy tại đài:

| | Địa chỉ |
|---|---|
| Trang chính | https://dkps-audio.htv-voh.workers.dev |
| **Dự phòng** (chỉ mở được trong mạng cơ quan) | **http://10.1.1.211:8005** |

Người trực cần tài khoản có quyền **Quản trị** thì mới thấy các nút chuyển chế độ.

## 1. Khi nào chuyển sang Dự phòng

Chỉ chuyển khi trang chính lỗi vài phút liền **và** mạng internet vẫn bình thường. Lỗi của riêng một máy (trang chính máy khác
vẫn vào được) thì không chuyển.

Mất internet thì bản dự phòng cũng không upload và nghe file được, vì file nằm trên Dropbox.

## 2. Chuyển sang Dự phòng

1. Mở **http://10.1.1.211:8005**, bấm **Đăng nhập bằng HTV SSO**.
2. Trên cùng thấy nhãn *"Bản dự phòng (máy tại đài) · đang chờ, chỉ xem"*. Khi Cloudflare chết có thêm dải đỏ *"Không gọi được
   Cloudflare"*.
3. Bấm **Chuyển sang Dự phòng**, rồi bấm nút cùng tên trong hộp hỏi lại.
4. Nhãn đổi thành đỏ: **ĐANG DỰ PHÒNG**.
5. **Báo mọi người:** làm việc tại http://10.1.1.211:8005, **không nhập ở trang chính** cho đến khi có thông báo mới.

## 3. Lúc đang dự phòng

| Làm được | Không làm được |
|---|---|
| Tạo, sửa phiếu; upload mp3, kịch bản | Thêm / khóa người dùng, đổi quyền |
| Duyệt | Sửa danh mục, khung phát sóng |
| Xem lịch, nghe, tải file | Đăng ký máy đối tác; app đối tác không nối được vào đây |

- Số phiếu nhảy lên cách xa (ví dụ đang A153 thì cấp từ A1154). Đây là cố ý, để không trùng với trang chính.
- Thay đổi trên trang chính trong khoảng vài chục giây ngay trước khi lỗi có thể chưa kịp về. Kiểm tra lại phiếu vừa làm.
- Tắt mở máy không mất dữ liệu, máy vẫn ở chế độ Dự phòng.

**Chuyển nhầm, chưa ai nhập gì:** bấm **Về chế độ chờ**. Đã có người nhập thì nút này ẩn, phải làm mục 4.

## 4. Khi trang chính sống lại: trả dữ liệu về

1. Dải cảnh báo báo *"Cloudflare đang gọi được"*, nút **Trả về Cloudflare** bấm được.
2. **Báo mọi người ngừng nhập**, cả ở trang chính.
3. Bấm **Trả về Cloudflare**, rồi **Trả về**. Đợi, đừng tắt trang.
4. Nếu hiện hộp *"... phiếu cần chọn bản giữ lại"* (phiếu bị sửa ở cả hai nơi): mỗi phiếu chọn **Bản tại đài** hoặc **Bản
   Cloudflare**, xem người sửa và giờ sửa, không chắc thì hỏi người đó. Bấm **Trả về theo lựa chọn**. Bản bị bỏ vẫn
   được lưu lại trên máy.
5. Hiện *"Đã trả dữ liệu về Cloudflare"*: báo mọi người **quay lại trang chính**.
6. Nếu hộp này có dòng **Trùng giờ**: ghi lại số phiếu và báo người phụ trách lịch sửa trên trang chính.

Bấm **Để sau** thì chưa có gì được đưa lên, máy vẫn ở chế độ Dự phòng.

## 5. Khi gặp trục trặc

| Hiện tượng | Làm gì |
|---|---|
| Không mở được http://10.1.1.211:8005 | Kiểm tra máy 10.1.1.211 đang bật. Trên máy đó bấm đúp `khoi-dong-lai.bat` (trong thư mục cài), bấm Yes. Không mất dữ liệu |
| *"Tài khoản SSO của bạn chưa được cấp quyền..."* | Người này chưa có trên trang chính hoặc đã bị khóa. Lúc dự phòng không thêm được |
| *"Phiên đăng nhập SSO đã hết hạn"* hoặc *"không hợp lệ"* | Đăng nhập lại. Vẫn lỗi: kiểm tra giờ trên máy 10.1.1.211, báo người hỗ trợ |
| Upload hoặc nghe file báo lỗi | Kiểm tra internet từ máy đang dùng; báo người hỗ trợ nếu mọi máy đều lỗi |
| Bấm Trả về báo *"đang chạy dở, thử lại sau"* | Đợi một phút rồi bấm lại |
| Đang trả về thì đứt mạng | Khi có mạng bấm **Trả về Cloudflare** lần nữa, máy làm tiếp |
| Nút **Trả về Cloudflare** mờ, không bấm được | Máy chưa gọi được Cloudflare. Đợi |
| Báo *"bắt đầu bằng bản phần mềm cũ"* hoặc lỗi lạ khác | Chụp màn hình, gọi người hỗ trợ. **Không xóa** thư mục `data-local` |

## 6. Kiểm tra định kỳ (mỗi tuần một lần)

1. Mở http://10.1.1.211:8005 và đăng nhập: thấy *"đang chờ, chỉ xem"*, **không** có dải đỏ.
2. Xem lịch: phiếu mới nhất trên trang chính cũng có ở đây.
3. Đã đăng nhập, mở http://10.1.1.211:8005/api/local/sync: phần `cloud` và `sql` đều có `"ok": true`.

**Diễn tập an toàn:** bấm **Chuyển sang Dự phòng**, xem nhãn đỏ, rồi bấm **Về chế độ chờ** ngay. **Đừng tạo phiếu thử** khi
diễn tập: đã nhập gì thì phải trả về, và nó sẽ nằm trong dữ liệu thật.
