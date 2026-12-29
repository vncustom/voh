# Dữ liệu đối tác đọc và ghi được

Tài liệu này liệt kê **toàn bộ** trường mà app của đối tác đọc được và ghi được, kèm đúng tên bảng và cột trong cơ sở dữ liệu. Cách đăng ký máy, ký lời gọi và mã mẫu: [doi-tac-api.md](doi-tac-api.md).

Đối tác **không kết nối thẳng vào cơ sở dữ liệu**. Mọi thứ đi qua API, trả về JSON:

| Lời gọi | Việc |
|---|---|
| `GET /api/partner/v1/forms` | danh sách phiếu (mỗi phiếu đủ mọi trường bên dưới) |
| `GET /api/partner/v1/forms/new` | phiếu vừa gửi duyệt nội dung kể từ lần hỏi trước ([cách dùng](doi-tac-api.md#44-phiếu-mới-gửi-duyệt-get-formsnew)) |
| `GET /api/partner/v1/forms/{id}` | một phiếu |
| `PATCH /api/partner/v1/forms/{id}/etere` | ghi 2 trường Etere |

Lấy các phiếu đang chờ cấp AssetForm ID: `GET /api/partner/v1/forms?assetFormStatus=1` ([cách dùng](doi-tac-api.md#45-cấp-assetform-id-theo-yêu-cầu)).

Cột **Trường JSON** là tên app nhận được; cột **Bảng.cột** là nơi lưu trong cơ sở dữ liệu.

## 1. Ghi được (chỉ 2 trường)

| Trường JSON gửi lên | Bảng.cột | Kiểu | Giới hạn | Ô trên web |
|---|---|---|---|---|
| `etereAssetId` | `asset_forms.etere_asset_id` | chuỗi | 100 ký tự | AssetForm ID |
| `etereTitle` | `asset_forms.etere_title` | chuỗi | 300 ký tự | Title Etere |

Gửi `""` để xóa; trường không gửi được giữ nguyên. Trường khác bị từ chối.

Khi giá trị thay đổi, hệ thống **tự ghi thêm** (đối tác không điều khiển được):

- `asset_forms.updated_by` = `partner`, `asset_forms.updated_at` = thời điểm ghi;
- `asset_forms.asset_form_status` về `false` khi `etereAssetId` có giá trị (hết chờ cấp ID, nút *Cấp ID Etere* trên web bị khóa);
- một dòng nhật ký (`audit_log`) kèm tên máy.

Ngoài ra mỗi lời gọi cập nhật `partner_devices.last_seen_at` và `last_ip` (để quản trị theo dõi).

## 2. Đọc được

Các phiếu **đã gửi duyệt** (xem [trạng thái](#31-trạng-thái-phiếu-status)), và phiếu *Nháp* mà biên tập đã bấm **Cấp ID Etere** (đang chờ cấp hoặc đã cấp). Phiếu *Nháp* khác và phiếu *Đã hủy* không đọc được.

### 2.1 Phiếu: bảng `asset_forms` (đủ 24 cột)

| Trường JSON | Bảng.cột | Kiểu | Ý nghĩa |
|---|---|---|---|
| `id` | `asset_forms.asset_form_id` | chuỗi | mã phiếu, ví dụ `A12` (= `A` + `seq`) |
| `seq` | `asset_forms.seq` | số | số thứ tự phiếu |
| `status` | `asset_forms.status` | chuỗi | [mã trạng thái](#31-trạng-thái-phiếu-status) |
| `contentApproved` | `asset_forms.content_approved` | đúng/sai | kịch bản đã được duyệt nội dung |
| `round` | `asset_forms.round` | số | lần duyệt hiện tại (bắt đầu từ 1) |
| `channelId` | `asset_forms.channel_id` | số | kênh sóng |
| `programId` | `asset_forms.program_id` | số | chương trình |
| `title` | `asset_forms.title` | chuỗi | tiêu đề |
| `sapo` | `asset_forms.sapo` | chuỗi | giới thiệu ngắn |
| `radioNo` | `asset_forms.radio_no` | chuỗi | số radio (có thể rỗng) |
| `radioType` | `asset_forms.radio_type` | chuỗi | thể loại radio: `thong_thuong` (Thông thường) hoặc `truc_tiep` (Trực tiếp, không có mp3) |
| `airDate` | `asset_forms.air_date` | `YYYY-MM-DD` | ngày phát, giờ Việt Nam |
| `airTime` | `asset_forms.air_time` | `HH:MM` | giờ bắt đầu, giờ Việt Nam |
| `airStart` | `asset_forms.air_start` | `YYYY-MM-DD HH:MM:SS` | bắt đầu phát, giờ Việt Nam |
| `airEnd` | `asset_forms.air_end` | `YYYY-MM-DD HH:MM:SS` hoặc `null` | kết thúc (= bắt đầu + thời lượng); `null` khi chưa biết thời lượng |
| `durationSec` | `asset_forms.duration_sec` | số hoặc `null` | thời lượng tính bằng giây: theo file mp3, phiếu trực tiếp thì theo giờ kết thúc đã đăng ký |
| `createdBy` | `asset_forms.created_by` | chuỗi | tên đăng nhập người tạo |
| `createdAt` | `asset_forms.created_at` | giờ UTC | lúc tạo phiếu |
| `submittedAt` | `asset_forms.submitted_at` | giờ UTC | lần gửi duyệt gần nhất |
| `updatedBy` | `asset_forms.updated_by` | chuỗi | người sửa cuối (`partner` nếu là app đối tác) |
| `updatedAt` | `asset_forms.updated_at` | giờ UTC | lần sửa cuối |
| `etereAssetId` | `asset_forms.etere_asset_id` | chuỗi | AssetForm ID (rỗng nếu chưa nhập) |
| `etereTitle` | `asset_forms.etere_title` | chuỗi | Title Etere (rỗng nếu chưa nhập) |
| `assetFormStatus` | `asset_forms.asset_form_status` | đúng/sai | *AssetForm Status*: `true` = biên tập đang chờ cấp AssetForm ID; `false` = không yêu cầu hoặc đã cấp |

### 2.2 Trường lấy từ bảng liên quan

| Trường JSON | Bảng.cột | Ý nghĩa |
|---|---|---|
| `statusLabel` | (hệ thống đổi từ `status`) | tên trạng thái tiếng Việt |
| `radioTypeLabel` | (hệ thống đổi từ `radio_type`) | `Thông thường` hoặc `Trực tiếp` |
| `channelCode` | `channels.code` | `FM999`, `FM956`, `FM877`, `FM925`, `AM610` |
| `channelName` | `channels.name` | ví dụ `FM 99.9 MHz` |
| `programName` | `programs.name` | tên chương trình |
| `creatorName` | `users.full_name` | họ tên người tạo |
| `creatorUnit` | `users.ds_ban` | Ban của người tạo |
| `tapeFileName` | `asset_files.file_name` | tên file mp3 hiện tại (rỗng nếu chưa có) |
| `scriptFileName` | `asset_files.file_name` | tên file kịch bản hiện tại |
| `tapeMd5` | `asset_files.md5` | MD5 của file mp3 (rỗng nếu chưa có) |

### 2.3 File: mảng `files[]`, bảng `asset_files`

Mỗi phần tử là một file **hiện tại** của phiếu (tối đa 2: kịch bản và mp3). File đã bị thay không còn.

| Trường JSON | Bảng.cột | Kiểu | Ý nghĩa |
|---|---|---|---|
| `id` | `asset_files.id` | số | số của file |
| `kind` | `asset_files.kind` | chuỗi | `script` (kịch bản) hoặc `tape` (mp3) |
| `version` | `asset_files.version` | số | lần upload thứ mấy |
| `fileName` | `asset_files.file_name` | chuỗi | tên file sau khi gắn kênh và ngày giờ |
| `originalName` | `asset_files.original_name` | chuỗi | tên file trên máy người upload |
| `sizeBytes` | `asset_files.size_bytes` | số | dung lượng (byte) |
| `durationSec` | `asset_files.duration_sec` | số hoặc `null` | thời lượng (chỉ file mp3) |
| `md5` | `asset_files.md5` | chuỗi | MD5, 32 ký tự hex (chỉ mp3; file cũ để rỗng) |
| `contentHash` | `asset_files.dropbox_content_hash` | chuỗi | mã kiểm tra `content_hash` của Dropbox (**không phải** MD5) |
| `uploadedBy` | `asset_files.uploaded_by` | chuỗi | tên đăng nhập người upload |
| `uploadedAt` | `asset_files.uploaded_at` | giờ UTC | lúc upload |
| `qcStatus` | `asset_files.qc_status` | chuỗi | kết quả kiểm tra kỹ thuật file mp3: `PASS`, `WARN` (đạt, có cảnh báo), `FAIL`, `ERROR` (không quét được), rỗng = chưa kiểm tra. Không gồm mục trùng file |

### 2.4 Lịch phát lại: mảng `reruns[]`, bảng `reruns`

Chỉ phiếu *Hoàn thành* đăng ký được; rỗng nếu chưa đăng ký. Xếp theo giờ phát.

| Trường JSON | Bảng.cột | Kiểu | Ý nghĩa |
|---|---|---|---|
| `id` | `reruns.id` | số | số của lượt phát lại |
| `airDate` | `reruns.air_date` | `YYYY-MM-DD` | ngày phát lại, giờ Việt Nam |
| `airTime` | `reruns.air_time` | `HH:MM` | giờ bắt đầu |
| `airStart` | `reruns.air_start` | `YYYY-MM-DD HH:MM:SS` | bắt đầu phát lại |
| `airEnd` | (tính từ `airStart` + `durationSec`) | `YYYY-MM-DD HH:MM:SS` hoặc `null` | kết thúc |

### 2.5 Lịch sử duyệt: mảng `reviews[]`, bảng `reviews`

Gồm mọi lần duyệt của phiếu, xếp theo `round` rồi theo thứ tự bước.

| Trường JSON | Bảng.cột | Kiểu | Ý nghĩa |
|---|---|---|---|
| `round` | `reviews.round` | số | lần duyệt |
| `slot` | `reviews.slot` | chuỗi | [bước duyệt](#32-bước-duyệt-và-kết-quả) |
| `result` | `reviews.result` | chuỗi | [kết quả](#32-bước-duyệt-và-kết-quả) |
| `reviewer` | `reviews.reviewer` | chuỗi | tên đăng nhập người duyệt (rỗng khi chưa duyệt) |
| `reviewerName` | `users.full_name` | chuỗi | họ tên người duyệt |
| `comment` | `reviews.comment` | chuỗi | nhận xét |
| `reviewedAt` | `reviews.reviewed_at` | giờ UTC hoặc rỗng | lúc duyệt |

## 3. Giá trị của các mã

### 3.1 Trạng thái phiếu (`status`)

| `status` | `statusLabel` | Ý nghĩa |
|---|---|---|
| `cho_duyet_nd` | Chờ duyệt nội dung | đã gửi kịch bản, chờ Ban phụ trách |
| `da_duyet_nd` | Đã duyệt nội dung | chờ biên tập gửi duyệt phát sóng (phiếu thông thường: kèm mp3) |
| `cho_duyet_ps` | Chờ duyệt phát sóng | chờ kiểm tra phát sóng |
| `dat_chuan` | Đạt chuẩn phát sóng | đã kiểm tra, chờ duyệt phát sóng |
| `hoan_thanh` | Hoàn thành | đã duyệt xong |
| `tra_lai` | Bị trả lại | chờ biên tập sửa |
| `nhap` | Nháp | chỉ đọc được khi biên tập đã bấm *Cấp ID Etere*; nhiều trường có thể còn trống |

`GET /forms` mặc định chỉ trả phiếu `hoan_thanh`; thêm `?status=all` để lấy mọi trạng thái ở bảng trên trừ `nhap` (phiếu nháp: `?status=nhap` hoặc `?assetFormStatus=1`).

### 3.2 Bước duyệt và kết quả

| `slot` | Bước | | `result` | Ý nghĩa |
|---|---|---|---|---|
| `noi_dung` | Duyệt nội dung | | `chua` | chưa duyệt |
| `kiem_tra_ps` | Kiểm tra phát sóng | | `dat` | đạt |
| `duyet_ps` | Duyệt phát sóng | | `khong_dat` | không đạt |

## 4. Không đọc được

- Nội dung file mp3 và kịch bản (không tải được qua API); đường dẫn lưu file (`asset_files.dropbox_path`); dữ liệu sóng âm (`asset_files.peaks`).
- Phiếu nháp chưa yêu cầu cấp ID, và phiếu đã hủy.
- Tài khoản người dùng ngoài họ tên, tên đăng nhập và Ban như trên: **không** có email, số điện thoại, vai trò, mật khẩu.
- Khung phát sóng tham khảo, nhật ký hoạt động, danh sách máy đối tác.

## 5. Ví dụ một phiếu

`GET /api/partner/v1/forms/A12`

```json
{
  "form": {
    "id": "A12",
    "seq": 12,
    "status": "hoan_thanh",
    "statusLabel": "Hoàn thành",
    "contentApproved": true,
    "round": 1,
    "channelId": 1,
    "channelCode": "FM999",
    "channelName": "FM 99.9 MHz",
    "programId": 4,
    "programName": "Luật sư của bạn",
    "title": "Tư vấn pháp luật",
    "sapo": "Giới thiệu ngắn…",
    "radioNo": "",
    "radioType": "thong_thuong",
    "radioTypeLabel": "Thông thường",
    "airDate": "2027-01-05",
    "airTime": "08:00",
    "airStart": "2027-01-05 08:00:00",
    "airEnd": "2027-01-05 08:30:00",
    "durationSec": 1800,
    "tapeMd5": "9e107d9d372bb6826bd81d3542a419d6",
    "createdBy": "nguyenvana",
    "creatorName": "Nguyễn Văn A",
    "creatorUnit": "TT Tin Tức",
    "createdAt": "2027-01-04T01:30:00.000Z",
    "submittedAt": "2027-01-04T02:15:00.000Z",
    "updatedBy": "tranthib",
    "updatedAt": "2027-01-04T03:00:00.000Z",
    "tapeFileName": "tu_van_phap_luat_fm999_20270104091000.mp3",
    "scriptFileName": "tu_van_phap_luat_fm999_20270104090500.docx",
    "etereAssetId": "",
    "etereTitle": "",
    "assetFormStatus": false,
    "reruns": [
      { "id": 3, "airDate": "2027-01-07", "airTime": "20:00", "airStart": "2027-01-07 20:00:00", "airEnd": "2027-01-07 20:30:00" }
    ],
    "files": [
      {
        "id": 31, "kind": "script", "version": 1,
        "fileName": "tu_van_phap_luat_fm999_20270104090500.docx", "originalName": "tu van phap luat.docx",
        "sizeBytes": 24576, "durationSec": null, "md5": "", "contentHash": "…",
        "uploadedBy": "nguyenvana", "uploadedAt": "2027-01-04T02:05:00.000Z", "qcStatus": ""
      },
      {
        "id": 32, "kind": "tape", "version": 1,
        "fileName": "tu_van_phap_luat_fm999_20270104091000.mp3", "originalName": "tu van phap luat.mp3",
        "sizeBytes": 28800000, "durationSec": 1800, "md5": "9e107d9d372bb6826bd81d3542a419d6", "contentHash": "…",
        "uploadedBy": "nguyenvana", "uploadedAt": "2027-01-04T02:10:00.000Z", "qcStatus": "PASS"
      }
    ],
    "reviews": [
      { "round": 1, "slot": "noi_dung", "result": "dat", "reviewer": "lethic", "reviewerName": "Lê Thị C", "comment": "", "reviewedAt": "2027-01-04T02:30:00.000Z" },
      { "round": 1, "slot": "kiem_tra_ps", "result": "dat", "reviewer": "phamvand", "reviewerName": "Phạm Văn D", "comment": "", "reviewedAt": "2027-01-04T02:45:00.000Z" },
      { "round": 1, "slot": "duyet_ps", "result": "dat", "reviewer": "tranthib", "reviewerName": "Trần Thị B", "comment": "", "reviewedAt": "2027-01-04T03:00:00.000Z" }
    ]
  }
}
```

## 6. Lưu ý khi viết app

- App nên **bỏ qua trường lạ**: hệ thống có thể thêm trường mới, nhưng không đổi tên trường đã có.
- Chuỗi là UTF-8, có dấu tiếng Việt.
- `air*` là giờ Việt Nam; các trường `...At` là giờ UTC (ISO 8601).
- Phiếu `radioType` = `truc_tiep` không bắt buộc file mp3: đừng chờ `tapeMd5`. Nếu có file thì `durationSec` và `airEnd` vẫn theo giờ kết thúc đã đăng ký, không theo file.
- Trường chưa có giá trị là chuỗi rỗng `""` hoặc `null` như ghi ở trên.
