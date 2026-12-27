# Phản hồi về đề nghị "lệnh báo phiếu mới"

Gửi đội kỹ thuật,

Cảm ơn hướng dẫn các bạn gửi. Phía chúng tôi **đã có sẵn API báo phiếu mới và đang chạy**, nên không thêm bảng `partner_change` và lệnh `/forms/wait`. Đề nghị các bạn dùng:

```
GET https://dkps-audio.htv-voh.workers.dev/api/partner/v1/forms/new?after=<cursor>
```

Lý do:

- API trả **luôn các phiếu mới** (đủ mọi trường), không chỉ báo "có thay đổi". App không phải tải lại danh sách để tìm xem phiếu nào đổi.
- Có `cursor` để app tắt rồi mở lại vẫn không sót phiếu.
- Chữ ký máy giữ nguyên như đang dùng, không phải đăng ký thêm.

Đổi lại, app cần gọi định kỳ **mỗi 20 giây**, nên biết phiếu mới chậm tối đa khoảng 20 giây.

## 1. Cách làm

1. **Lần đầu** gọi `GET /forms/new` (không có `after`): nhận mọi phiếu đang chờ duyệt nội dung và một số `cursor`.
2. Xử lý xong các phiếu, **rồi mới lưu `cursor` ra file**.
3. Chờ 20 giây, gọi `GET /forms/new?after=<cursor đã lưu>`. Không có gì mới thì `forms` rỗng.
4. Nếu `hasMore` = `true` thì gọi tiếp ngay, không chờ.
5. Lặp lại từ bước 2.

Trả về:

```json
{ "forms": [ { "id": "A20", "status": "cho_duyet_nd", "...": "..." } ], "cursor": 1532, "hasMore": false }
```

Lưu ý:

- Cập nhật theo `id`: phiếu bị trả lại rồi gửi lại duyệt nội dung sẽ xuất hiện lần nữa (`round` tăng), đừng tạo bản trùng.
- `status` là trạng thái **lúc bạn gọi**, có thể phiếu đã được duyệt trước khi app kịp hỏi.
- Chuỗi đem ký gồm cả query, ví dụ `/api/partner/v1/forms/new?after=1532`.
- Ghi `AssetForm ID` / `Title Etere` bằng `PATCH /forms/{id}/etere` được ngay từ khi phiếu chờ duyệt nội dung. Việc ghi này không làm phiếu xuất hiện lại ở `/forms/new`.

## 2. Mã mẫu

### C#

Dùng lớp `DkpsDevice` trong [doi-tac-api.md](doi-tac-api.md), mục 3.1. `Handle` là phần các bạn tự viết.

```csharp
// cần: using System.IO; using System.Text.Json;
var device = new DkpsDevice("ten-app-cua-ban");
var http = new HttpClient { Timeout = TimeSpan.FromSeconds(30) };
var cursor = File.Exists("cursor.txt") ? File.ReadAllText("cursor.txt").Trim() : "";

while (true)
{
    var hasMore = false;
    try
    {
        var path = "/forms/new" + (cursor == "" ? "" : "?after=" + cursor);
        var json = await device.CallAsync(http, "GET", path, null);
        using (var doc = JsonDocument.Parse(json))
        {
            foreach (var form in doc.RootElement.GetProperty("forms").EnumerateArray())
                Handle(form);   // thêm hoặc cập nhật theo id
            cursor = doc.RootElement.GetProperty("cursor").GetInt64().ToString();
            hasMore = doc.RootElement.GetProperty("hasMore").GetBoolean();
        }
        File.WriteAllText("cursor.txt", cursor);
    }
    catch (Exception e)
    {
        Console.WriteLine(e.Message);   // lỗi 401: báo người dùng, xem mục 5 của doi-tac-api.md
    }
    if (!hasMore) await Task.Delay(TimeSpan.FromSeconds(20));
}
```

### Python

Để `dkps_partner.py` cạnh app.

```python
import time
from pathlib import Path
from dkps_partner import DEFAULT_URL, DkpsClient, DkpsError

client = DkpsClient(DEFAULT_URL)
store = Path("cursor.txt")
cursor = store.read_text().strip() if store.exists() else None

while True:
    try:
        forms, next_cursor = client.new_forms(cursor)   # tự xử lý hasMore
        for form in forms:
            xu_ly(form)   # phần các bạn tự viết
        cursor = next_cursor
        store.write_text(str(cursor))
    except DkpsError as e:
        print(e)
    time.sleep(20)
```

Thử nhanh trên máy đã đăng ký:

```powershell
python dkps_partner.py watch
```

## 3. Trả lời từng trường hợp trong bảng của các bạn

| Việc xảy ra trên web | Cách app biết |
|---|---|
| Bấm **Gửi duyệt** nội dung, kể cả gửi lại | `/forms/new` |
| Bấm **Gửi duyệt** phát sóng (lần gửi thứ hai) | không báo ở `/forms/new`; xem phiếu bằng `GET /forms/{id}` |
| Sửa một phiếu đã gửi | web khóa phiếu đã gửi. Muốn sửa nội dung thì phiếu phải bị trả lại rồi gửi lại. Riêng kênh, giờ phát còn đổi được sau khi duyệt nội dung: xem phần dưới |
| Người dùng sửa hoặc xóa trống **AssetForm ID**, **Title Etere** | `GET /forms/{id}` |
| Mở lại phiếu đã hủy | web không có chức năng này |
| Lưu nháp, xem phiếu | không báo, đúng như các bạn đề nghị |
| Tool ghi ID bằng `PATCH` | không báo, đúng như các bạn đề nghị |

**Để không dùng thông tin cũ:**

- **Kênh và giờ phát chưa chốt** khi phiếu còn ở `cho_duyet_nd` hoặc `da_duyet_nd`. Lấy giờ chính thức khi phiếu `hoan_thanh`.
- Phiếu đang theo dõi: gọi `GET /forms/{id}` khi cần dữ liệu mới nhất. Trả `404` nghĩa là phiếu đã bị hủy.
- Phiếu đã duyệt xong còn thiếu mã: `GET /forms?status=hoan_thanh&missing=1`, **5 phút một lần** là đủ.

## 4. Giới hạn gọi

Không cần giữ kết nối 50 giây, cũng không cần mức 20.000 lần mỗi ngày và 400 lần mỗi phút. Hệ thống dùng gói có giới hạn lượt gọi chung cho cả web, nên đề nghị mỗi máy:

| Lời gọi | Tần suất |
|---|---|
| `GET /forms/new` | 20 giây một lần (không dày hơn 10 giây) |
| `GET /forms?...` (danh sách) | không dày hơn 5 phút một lần, không tải `status=all` định kỳ |
| `GET /forms/{id}`, `PATCH` | khi cần |
| **Tổng** | dưới 10.000 lần mỗi ngày |

Khi gặp lỗi `429`, `500`, `502`, `504`: chờ rồi thử lại, giãn dần thời gian.

## 5. Tài liệu kèm theo

- [doi-tac-api.md](doi-tac-api.md): đăng ký máy, ký lời gọi, các API (mục 4.4 là `/forms/new`).
- [doi-tac-du-lieu.md](doi-tac-du-lieu.md): mọi trường đọc và ghi được.
- [dkps_partner.py](../partner/dkps_partner.py): mã mẫu Python.
- `TheoDoiPhieuMoi.zip`: app chạy sẵn (hỏi 20 giây một lần), kèm hướng dẫn cài cho người dùng.
