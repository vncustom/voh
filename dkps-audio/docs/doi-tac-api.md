# API cho đối tác: đọc phiếu phát sóng và ghi mã Etere

Địa chỉ gốc: `https://dkps-audio.htv-voh.workers.dev/api/partner/v1`

App của bạn **đọc được** thông tin các phiếu đã gửi duyệt và **chỉ ghi được** 2 trường: `etereAssetId` (ô *AssetForm ID*) và `etereTitle` (ô *Title Etere*).

## 1. Đăng ký máy (làm một lần cho mỗi máy)

Không có API key hay mật khẩu. Chỉ **máy đã đăng ký** mới gọi được, tối đa **2 máy**.

1. Trên máy của đơn vị, mở app (mục 5) và bấm **Sao chép mã máy**.
2. Gửi mã (bắt đầu bằng `DKPS1-`) cho quản trị. Mã này không phải bí mật.
3. Quản trị đăng ký mã trên web. Xong là dùng được, không phải cài gì thêm.

Cách hoạt động: lần đầu bấm sao chép, Windows tạo một cặp khóa và giữ khóa bí mật trong kho khóa, **đánh dấu không cho xuất ra**. Mã máy là khóa công khai. Mỗi lời gọi được ký bằng khóa bí mật, máy chủ kiểm tra chữ ký. Vì vậy chép app sang máy khác không dùng được.

Cần biết:

- Khóa gắn với **tài khoản Windows** đã bấm sao chép. Chạy tự động bằng Task Scheduler phải dùng đúng tài khoản đó.
- Cài lại Windows, xóa tài khoản Windows hoặc đổi máy: lấy mã mới và đăng ký lại.
- Ai ngồi vào đúng máy, đúng tài khoản Windows thì dùng được app, nên đặt mật khẩu Windows và khóa màn hình.
- Đồng hồ máy phải đúng (lệch không quá 5 phút).

## 2. Quy trình gợi ý

1. Định kỳ (ví dụ 1–5 phút/lần) lấy các phiếu đã duyệt còn thiếu mã: `GET /forms?status=da_duyet&missing=1`.
2. Với mỗi phiếu, tra trong Etere. Khóa đối chiếu nên dùng: `tapeFileName`.
3. Ghi kết quả: `PATCH /forms/{id}/etere`.

Phiếu đã ghi đủ 2 trường sẽ không còn xuất hiện ở bước 1.

## 3. Các lời gọi

### 3.1 Danh sách phiếu — `GET /forms`

| Tham số | Ý nghĩa | Mặc định |
|---|---|---|
| `status` | `da_duyet`, `cho_duyet`, `tra_lai`, `all` | `da_duyet` |
| `missing` | `1` = chỉ phiếu còn thiếu ít nhất một trong 2 mã | |
| `channel` | `FM999`, `FM956`, `FM877`, `FM925`, `AM610` | mọi kênh |
| `from`, `to` | ngày phát sóng, `YYYY-MM-DD` (tính cả 2 đầu) | |
| `page`, `pageSize` | phân trang, `pageSize` tối đa 200 | 1, 100 |

Kết quả xếp theo giờ phát sóng:

```json
{ "forms": [ { "id": "A12", "...": "..." } ], "total": 1, "page": 1, "pageSize": 100 }
```

Lưu ý khi lật trang với `missing=1`: phiếu vừa ghi mã sẽ rời danh sách làm các trang sau dịch lên. Hãy **lấy hết các trang trước, rồi mới ghi** (script mẫu làm như vậy).

### 3.2 Một phiếu — `GET /forms/{id}`

```json
{
  "form": {
    "id": "A12",
    "status": "da_duyet",
    "channelCode": "FM999",
    "channelName": "FM 99.9 MHz",
    "programName": "Luật sư của bạn",
    "title": "Tư vấn pháp luật",
    "sapo": "Giới thiệu ngắn…",
    "radioNo": "",
    "airDate": "2027-01-05",
    "airTime": "08:00",
    "airStart": "2027-01-05 08:00:00",
    "airEnd": "2027-01-05 08:30:00",
    "durationSec": 1800,
    "creatorName": "Trần Văn A",
    "creatorUnit": "TT Tin Tức",
    "submittedAt": "2027-01-04T02:15:00.000Z",
    "updatedAt": "2027-01-04T03:00:00.000Z",
    "tapeFileName": "tu_van_phap_luat_fm999_20270104091000.mp3",
    "scriptFileName": "tu_van_phap_luat_fm999_20270104090500.docx",
    "etereAssetId": "",
    "etereTitle": ""
  }
}
```

- `airDate`, `airTime`, `airStart`, `airEnd`: **giờ Việt Nam**. `submittedAt`, `updatedAt`: giờ **UTC**.
- `id` là mã phiếu của hệ thống đăng ký, **khác** với *AssetForm ID* (`etereAssetId`).
- Sau này có thể thêm trường mới; app nên bỏ qua trường không biết.
- API không cho tải file mp3 / kịch bản.

### 3.3 Ghi mã Etere — `PATCH /forms/{id}/etere`

```json
{ "etereAssetId": "ET-000123", "etereTitle": "Ban tin 6h" }
```

- Gửi một hoặc cả hai trường; trường không gửi được giữ nguyên; gửi `""` để xóa.
- Tối đa 100 ký tự (`etereAssetId`), 300 ký tự (`etereTitle`). Trường khác bị từ chối.
- Ghi đè giá trị đang có, kể cả giá trị do người dùng nhập tay trên web.
- Gọi lại với cùng giá trị là an toàn (`"changed": false`).

```json
{ "ok": true, "changed": true, "id": "A12", "etereAssetId": "ET-000123", "etereTitle": "Ban tin 6h" }
```

## 4. Mã lỗi

Lỗi trả về dạng `{ "error": "mô tả" }`.

| HTTP | Nguyên nhân | Nên làm |
|---|---|---|
| 400 | tham số hoặc dữ liệu sai | sửa theo mô tả, không thử lại |
| 401 | máy chưa đăng ký / đã bị gỡ, giờ máy lệch, hoặc chữ ký sai | đọc mô tả; báo quản trị nếu cần đăng ký |
| 403 (không phải JSON, mã 1010) | Cloudflare chặn User-Agent | đặt `User-Agent` riêng cho app |
| 404 | không có phiếu, hoặc phiếu còn nháp / đã hủy | bỏ qua phiếu đó |
| 500, 502, 504 | lỗi tạm thời | thử lại sau, giãn dần thời gian |

Đừng gọi dồn dập: hệ thống chạy gói có giới hạn số lời gọi mỗi ngày. Chu kỳ 1 phút là đủ.

## 5. App giao diện (tra cứu và nhập mã)

2 file để cùng một thư mục: [`partner/dkps_partner_gui.pyw`](../partner/dkps_partner_gui.pyw) (giao diện) và [`partner/dkps_partner.py`](../partner/dkps_partner.py) (phần gọi API). Cần Python 3.8+ cài từ python.org, không cài thêm thư viện.

**Mở app:** bấm đúp `dkps_partner_gui.pyw`, hoặc chạy:

```powershell
python dkps_partner_gui.pyw
```

1. Lần đầu: bấm **Sao chép mã máy** và gửi cho quản trị (mục 1). Góc trên hiện *Ký hiệu máy* để đối chiếu với web.
2. Chọn **ngày phát sóng** (từ – đến, dạng ngày/tháng/năm; hoặc bấm *Hôm nay*, *Ngày mai*, *7 ngày tới*, *Mọi ngày*) và/hoặc **Kênh**, **Trạng thái**, rồi bấm **Tìm**.
3. Bảng hiện các phiếu đúng tiêu chí với đầy đủ trường (kéo ngang để xem). Bấm một phiếu để xem chi tiết bên dưới, bôi đen và `Ctrl+C` để sao chép.
4. Nhập **AssetForm ID**, **Title Etere** ở khung bên phải rồi bấm **Ghi mã Etere**.

## 6. Script dòng lệnh

File [`partner/dkps_partner.py`](../partner/dkps_partner.py), Python 3.8+, không cần cài thư viện.

Chạy `python dkps_partner.py` không kèm lệnh sẽ mở app giao diện ở mục 5. Dùng dòng lệnh trên Windows PowerShell:

```powershell
python dkps_partner.py code
```
```powershell
python dkps_partner.py list --missing
```

`code` in mã máy (dùng khi không mở app giao diện). Không cần đặt biến môi trường; chỉ đặt `DKPS_URL` nếu địa chỉ hệ thống đổi.

Các lệnh khác:

```powershell
python dkps_partner.py get A12
```
```powershell
python dkps_partner.py set A12 --asset-id ET-000123 --title "Ban tin 6h"
```
```powershell
python dkps_partner.py sync
```

`sync` mặc định chỉ chạy thử. Viết hàm `lookup_etere(form)` để tra Etere, kiểm tra kết quả, rồi thêm `--write` để ghi thật và đặt lịch chạy bằng Task Scheduler.

Dùng làm thư viện:

```python
from dkps_partner import DEFAULT_URL, DkpsClient

client = DkpsClient(DEFAULT_URL)
for form in client.forms(missing=True):
    client.set_etere(form["id"], asset_id="ET-000123", title="Ban tin 6h")
```

## 7. Tự viết app bằng ngôn ngữ khác

Cách dễ nhất là gọi `dkps_partner.py`. Nếu tự viết: tạo khóa ECDSA P-256 không cho xuất, mã máy là `DKPS1-` + base64url (không `=`) của 64 byte X‖Y. Mỗi lời gọi gửi 3 header:

| Header | Giá trị |
|---|---|
| `X-Device-Id` | 16 ký tự hex đầu của SHA-256(64 byte khóa công khai) |
| `X-Timestamp` | giờ Unix (giây) |
| `X-Signature` | base64url của chữ ký ECDSA-SHA256 dạng r‖s (64 byte) trên chuỗi dưới đây |

```
DKPS1
<METHOD>
<đường dẫn kèm query, ví dụ /api/partner/v1/forms?status=all>
<X-Timestamp>
<SHA-256 của body, dạng hex; body rỗng thì băm chuỗi rỗng>
```

Năm dòng nối bằng ký tự xuống dòng `\n`, không có `\n` cuối.
