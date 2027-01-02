# Hướng dẫn cho đối tác tự viết app: đọc phiếu phát sóng và ghi mã Etere

Địa chỉ gốc của API: `https://dkps-audio.htv-voh.workers.dev/api/partner/v1`

App của bạn (giao diện tùy bạn) **đọc được** mọi trường của các phiếu đã gửi duyệt và phiếu nháp đang xin cấp AssetForm ID (danh sách đầy đủ kèm tên cột: [doi-tac-du-lieu.md](doi-tac-du-lieu.md)) và **chỉ ghi được** 2 trường: `etereAssetId` (ô *AssetForm ID*) và `etereTitle` (ô *Title Etere*). Không tải được file mp3 / kịch bản.

## Việc cần làm

1. [Tạo khóa của máy](#1-khóa-của-máy-và-mã-máy) và có một nút hiện **mã máy** để gửi quản trị đăng ký. Làm một lần cho mỗi máy.
2. [Ký mỗi lời gọi](#2-ký-mỗi-lời-gọi) bằng khóa đó.
3. [Gọi API](#4-các-lời-gọi): lấy danh sách phiếu, [nhận phiếu mới](#44-phiếu-mới-gửi-duyệt-get-formsnew), xem một phiếu, ghi mã Etere.
4. [Xử lý lỗi](#5-mã-lỗi) và [tự kiểm tra](#6-kiểm-tra-trước-khi-dùng-thật) trước khi dùng thật.

Không có API key, tài khoản hay mật khẩu. Chỉ **máy đã đăng ký** mới gọi được, tối đa **3 máy**.

## 1. Khóa của máy và mã máy

Mỗi máy tự tạo một cặp khóa **ECDSA P-256**. Khóa bí mật ở lại trên máy; khóa công khai gửi cho quản trị để đăng ký.

**Bắt buộc với khóa bí mật** (máy chủ không kiểm tra được việc này, nên bạn phải tự bảo đảm):

- Tạo trong kho khóa của Windows (CNG, *Microsoft Software Key Storage Provider*; máy có TPM thì dùng *Microsoft Platform Crypto Provider* càng tốt), **không cho xuất** (`ExportPolicy = None`).
- Không ghi khóa ra file, cấu hình, cơ sở dữ liệu hay log. Không cài sẵn khóa trong bộ cài app.
- Nếu khóa nằm trong file thì chép app sang máy khác vẫn chạy được, tức là mất tác dụng giới hạn máy.

**Mã máy** (app hiện ra, có nút sao chép):

```
DKPS1-<base64url, không có dấu "=", của 64 byte X‖Y của khóa công khai>
```

Dài đúng 92 ký tự. Mã này **không phải bí mật**, gửi qua Zalo hay email được.

**Ký hiệu máy** (app hiện ra để đối chiếu với web): 16 ký tự hex thường đầu tiên của `SHA-256(64 byte khóa công khai)`.

**Đăng ký:** quản trị dán mã vào trang **Máy đối tác** trên web. Xong là app gọi được ngay.

Cần biết:

- Khóa gắn với **tài khoản Windows** đã tạo nó. Dịch vụ hoặc Task Scheduler phải chạy đúng tài khoản đó.
- Cài lại Windows, xóa tài khoản Windows hoặc đổi máy: tạo khóa mới và đăng ký lại.
- Ai ngồi vào đúng máy, đúng tài khoản thì dùng được app: đặt mật khẩu Windows và khóa màn hình.

## 2. Ký mỗi lời gọi

Gửi qua HTTPS với 3 header:

| Header | Giá trị |
|---|---|
| `X-Device-Id` | ký hiệu máy (16 ký tự hex) |
| `X-Timestamp` | giờ Unix, tính bằng giây |
| `X-Signature` | base64url (không `=`) của chữ ký ECDSA-SHA256 |

Chuỗi đem ký gồm đúng 5 dòng, nối bằng `\n`, **không** có `\n` ở cuối:

```
DKPS1
<METHOD viết hoa>
<đường dẫn kèm query, đúng như khi gửi>
<X-Timestamp>
<SHA-256 của body, hex chữ thường>
```

Ví dụ với lời gọi `GET` không có body:

```
DKPS1
GET
/api/partner/v1/forms?status=hoan_thanh&missing=1
1798108517
e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
```

Những chỗ hay sai:

- Ký trên byte **UTF-8** của chuỗi.
- Chữ ký ở dạng **r‖s, 64 byte** (IEEE P1363), **không phải DER**. .NET và Windows CNG trả sẵn dạng này.
- Body băm phải đúng từng byte với body gửi đi. Body rỗng thì băm chuỗi rỗng (dòng cuối ở ví dụ trên).
- Ký lại cho **mỗi** lần gửi, kể cả khi thử lại.
- Đồng hồ máy lệch quá 5 phút bị từ chối.
- Đặt `User-Agent` riêng cho app; User-Agent mặc định của một số thư viện bị Cloudflare chặn.

## 3. Mã mẫu

### 3.1 C# (.NET Framework 4.7.2+ hoặc .NET 6+ trên Windows)

Trên .NET 6+ cần gói `System.Security.Cryptography.Cng` nếu trình biên dịch không tìm thấy `CngKey`.

```csharp
using System;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;

public sealed class DkpsDevice
{
    const string BaseUrl = "https://dkps-audio.htv-voh.workers.dev/api/partner/v1";
    readonly ECDsaCng ecdsa;

    public string DeviceId { get; private set; }    // ký hiệu máy
    public string MachineCode { get; private set; } // mã gửi cho quản trị

    public DkpsDevice(string keyName) : this(keyName, BaseUrl) { }

    public DkpsDevice(string keyName, string baseUrl)
    {
        this.baseUrl = baseUrl;
        var provider = CngProvider.MicrosoftSoftwareKeyStorageProvider;
        var key = CngKey.Exists(keyName, provider)
            ? CngKey.Open(keyName, provider)
            : CngKey.Create(CngAlgorithm.ECDsaP256, keyName, new CngKeyCreationParameters
            {
                Provider = provider,
                ExportPolicy = CngExportPolicies.None   // không cho xuất khóa bí mật
            });
        ecdsa = new ECDsaCng(key);

        // blob công khai = 8 byte đầu mục + X (32) + Y (32)
        var xy = new byte[64];
        Array.Copy(key.Export(CngKeyBlobFormat.EccPublicBlob), 8, xy, 0, 64);
        MachineCode = "DKPS1-" + Base64Url(xy);
        DeviceId = Hex(Sha256(xy)).Substring(0, 16);
    }

    readonly string baseUrl;

    /// <summary>pathAndQuery ví dụ "/forms?missing=1"; json = null nếu không có body.</summary>
    public async Task<string> CallAsync(HttpClient http, string method, string pathAndQuery, string json)
    {
        var url = new Uri(baseUrl + pathAndQuery);
        var hasBody = !string.IsNullOrEmpty(json);
        var body = hasBody ? Encoding.UTF8.GetBytes(json) : new byte[0];
        var timestamp = DateTimeOffset.UtcNow.ToUnixTimeSeconds().ToString();
        var text = string.Join("\n", new[] { "DKPS1", method, url.PathAndQuery, timestamp, Hex(Sha256(body)) });
        var signature = ecdsa.SignData(Encoding.UTF8.GetBytes(text), HashAlgorithmName.SHA256);

        var request = new HttpRequestMessage(new HttpMethod(method), url);
        request.Headers.Add("X-Device-Id", DeviceId);
        request.Headers.Add("X-Timestamp", timestamp);
        request.Headers.Add("X-Signature", Base64Url(signature));
        request.Headers.UserAgent.ParseAdd("partner-app/1.0");
        if (hasBody)
        {
            request.Content = new ByteArrayContent(body);
            request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
        }
        var response = await http.SendAsync(request);
        var result = await response.Content.ReadAsStringAsync();
        if (!response.IsSuccessStatusCode)
            throw new HttpRequestException((int)response.StatusCode + ": " + result);
        return result;
    }

    static byte[] Sha256(byte[] data)
    {
        using (var sha = SHA256.Create()) return sha.ComputeHash(data);
    }
    static string Hex(byte[] data) { return BitConverter.ToString(data).Replace("-", "").ToLowerInvariant(); }
    static string Base64Url(byte[] data) { return Convert.ToBase64String(data).TrimEnd('=').Replace('+', '-').Replace('/', '_'); }
}
```

Cách dùng:

```csharp
var device = new DkpsDevice("ten-app-cua-ban");   // lần đầu sẽ tạo khóa
Console.WriteLine(device.MachineCode);            // gửi cho quản trị

var http = new HttpClient();
var list = await device.CallAsync(http, "GET", "/forms?status=hoan_thanh&missing=1", null);
await device.CallAsync(http, "PATCH", "/forms/A12/etere",
    "{\"etereAssetId\":\"ET-000123\",\"etereTitle\":\"Ban tin 6h\"}");
```

Trong app thật, hãy tạo JSON bằng thư viện (không ghép chuỗi) và chỉ tạo khóa khi người dùng bấm nút lấy mã máy.

### 3.2 Python

Không cần viết lại phần khóa và ký: để file [`partner/dkps_partner.py`](../partner/dkps_partner.py) cạnh app và dùng như thư viện (Windows, Python 3.8+, không cần cài thêm).

```python
from dkps_partner import DEFAULT_URL, DkpsClient, device_id, machine_code

print(machine_code())  # lần đầu sẽ tạo khóa; gửi mã này cho quản trị
print(device_id())     # ký hiệu máy

client = DkpsClient(DEFAULT_URL)
for form in client.forms(missing=True):
    client.set_etere(form["id"], asset_id="ET-000123", title="Bản tin 6h")
```

Nếu app của bạn dùng tên khóa riêng, đặt `dkps_partner.KEY_NAME = "..."` trước khi gọi.

### 3.3 Ngôn ngữ khác

Làm đúng mục 1 và 2. Trên Windows, gọi CNG (`ncrypt.dll`): `NCryptCreatePersistedKey` (`ECDSA_P256`), đặt *Export Policy* = 0, `NCryptExportKey` (`ECCPUBLICBLOB`), `NCryptSignHash` trên SHA-256 của chuỗi ở mục 2.

## 4. Các lời gọi

Quy trình gợi ý:

1. Định kỳ lấy các phiếu đã hoàn thành (duyệt xong) còn thiếu mã: `GET /forms?status=hoan_thanh&missing=1`.
2. Với mỗi phiếu, tra trong Etere. Khóa đối chiếu nên dùng: `tapeFileName` hoặc `tapeMd5`.
3. Ghi kết quả: `PATCH /forms/{id}/etere`.

Phiếu đã ghi đủ 2 trường sẽ không còn xuất hiện ở bước 1.

### 4.1 Danh sách phiếu: `GET /forms`

| Tham số | Ý nghĩa | Mặc định |
|---|---|---|
| `status` | một trạng thái ở bảng dưới, hoặc `all` (mọi phiếu đã gửi duyệt) | `hoan_thanh` |
| `assetFormStatus` | `1` = chỉ phiếu [đang chờ cấp AssetForm ID](#45-cấp-assetform-id-theo-yêu-cầu); không gửi `status` thì lấy mọi trạng thái, kể cả nháp | |
| `missing` | `1` = chỉ phiếu còn thiếu ít nhất một trong 2 mã | |
| `channel` | `FM999`, `FM956`, `FM877`, `FM925`, `AM610` | mọi kênh |
| `from`, `to` | ngày phát sóng, `YYYY-MM-DD` (tính cả 2 đầu) | |
| `page`, `pageSize` | phân trang, `pageSize` tối đa 200 | 1, 100 |

Trạng thái phiếu, theo thứ tự quy trình:

| `status` | Ý nghĩa | File mp3 (phiếu thông thường) |
|---|---|---|
| `cho_duyet_nd` | Chờ duyệt nội dung (kịch bản) | có thể chưa có |
| `da_duyet_nd` | Đã duyệt nội dung, chờ biên tập gửi duyệt phát sóng | có thể chưa có |
| `cho_duyet_ps` | Chờ duyệt phát sóng (đang chờ kiểm tra) | có |
| `dat_chuan` | Đạt chuẩn phát sóng, chờ duyệt phát sóng | có |
| `hoan_thanh` | Hoàn thành | có |
| `tra_lai` | Bị trả lại | tùy bước bị trả |
| `nhap` | Nháp, biên tập đã bấm *Cấp ID Etere* | có thể chưa có |

Cột file mp3 áp dụng cho phiếu thông thường; phiếu trực tiếp có thể có hoặc không ở mọi trạng thái.

Kết quả xếp theo giờ phát sóng:

```json
{ "forms": [ { "id": "A12", "...": "..." } ], "total": 1, "page": 1, "pageSize": 100 }
```

Khi lật trang với `missing=1`: phiếu vừa ghi mã sẽ rời danh sách làm các trang sau dịch lên. Hãy **lấy hết các trang trước, rồi mới ghi**.

### 4.2 Một phiếu: `GET /forms/{id}`

```json
{
  "form": {
    "id": "A12",
    "status": "hoan_thanh",
    "channelCode": "FM999",
    "channelName": "FM 99.9 MHz",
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
    "creatorName": "Trần Văn A",
    "creatorUnit": "TT Tin Tức",
    "submittedAt": "2027-01-04T02:15:00.000Z",
    "updatedAt": "2027-01-04T03:00:00.000Z",
    "tapeFileName": "tu_van_phap_luat_fm999_20270104091000.mp3",
    "scriptFileName": "tu_van_phap_luat_fm999_20270104090500.docx",
    "etereAssetId": "",
    "etereTitle": "",
    "assetFormStatus": false
  }
}
```

- `airDate`, `airTime`, `airStart`, `airEnd`: **giờ Việt Nam**. `submittedAt`, `updatedAt`: giờ **UTC**.
- `radioType`: `thong_thuong` hoặc `truc_tiep`. Phiếu **trực tiếp** không bắt buộc file mp3; `durationSec` và `airEnd` lấy theo giờ kết thúc đã đăng ký.
- `assetFormStatus`: `true` = biên tập đang chờ cấp AssetForm ID ([mục 4.5](#45-cấp-assetform-id-theo-yêu-cầu)).
- `reruns[]`: lịch phát lại của phiếu đã hoàn thành ([cấu trúc](doi-tac-du-lieu.md#24-lịch-phát-lại-mảng-reruns-bảng-reruns)).
- `tapeMd5`: MD5 (32 ký tự hex) của file mp3, dùng để đối chiếu file sau khi chép. Rỗng nếu chưa có mp3 hoặc file upload trước khi hệ thống có trường này.
- `id` là mã phiếu của hệ thống đăng ký, **khác** với *AssetForm ID* (`etereAssetId`).
- Một số trường có thể rỗng hoặc `null` (ví dụ `durationSec`, `airStart` của phiếu bị trả lại).
- Ví dụ trên chỉ nêu các trường hay dùng. Phiếu trả về còn nhiều trường nữa, gồm `files[]` và `reviews[]`: xem [doi-tac-du-lieu.md](doi-tac-du-lieu.md).
- Sau này có thể thêm trường mới; app nên bỏ qua trường không biết.

### 4.3 Ghi mã Etere: `PATCH /forms/{id}/etere`

```json
{ "etereAssetId": "ET-000123", "etereTitle": "Ban tin 6h" }
```

- Body là JSON UTF-8. Gửi một hoặc cả hai trường; trường không gửi được giữ nguyên; gửi `""` để xóa.
- Tối đa 100 ký tự (`etereAssetId`), 300 ký tự (`etereTitle`). Trường khác bị từ chối.
- Ghi đè giá trị đang có, kể cả giá trị do người dùng nhập tay trên web.
- Gọi lại với cùng giá trị là an toàn (`"changed": false`).

```json
{ "ok": true, "changed": true, "id": "A12", "etereAssetId": "ET-000123", "etereTitle": "Ban tin 6h", "assetFormStatus": false }
```

### 4.4 Phiếu mới gửi duyệt: `GET /forms/new`

Dùng để app biết **ngay** khi biên tập gửi duyệt nội dung: hỏi lặp lại, mỗi lần chỉ nhận phiếu mới kể từ lần hỏi trước.

| Tham số | Ý nghĩa |
|---|---|
| `after` | `cursor` nhận được ở lần gọi trước. Bỏ trống ở lần đầu. |

```json
{ "forms": [ { "id": "A20", "status": "cho_duyet_nd", "...": "..." } ], "cursor": 1532, "hasMore": false }
```

Mỗi phiếu có đủ các trường như `GET /forms`.

1. **Lần đầu** (không có `after`): nhận mọi phiếu đang chờ duyệt nội dung và một `cursor`.
2. **Các lần sau:** `GET /forms/new?after=1532`. Không có gì mới thì `forms` rỗng.
3. Xử lý xong danh sách rồi mới **lưu `cursor` mới ra file**. Lần sau (kể cả sau khi tắt máy) gửi đúng số đó thì không sót phiếu.
4. `hasMore` = `true` thì gọi tiếp ngay với `cursor` vừa nhận (mỗi lần tối đa 100 lượt gửi).

Lưu ý:

- Phiếu bị trả lại rồi **gửi lại** duyệt nội dung sẽ xuất hiện lần nữa (`round` lớn hơn 1): hãy cập nhật theo `id`, đừng tạo trùng.
- Phiếu có thể đã được duyệt trước khi app kịp hỏi: xem `status` hiện tại. Phiếu đã hủy không trả về.
- Chỉ báo lần gửi **duyệt nội dung**, không báo lần gửi duyệt phát sóng.
- `cursor` chỉ là mốc đọc: không tính toán gì trên nó, chỉ lưu và gửi lại.
- Nhớ mã hóa đúng chuỗi ký: đường dẫn kèm query, ví dụ `/api/partner/v1/forms/new?after=1532`.
- Hỏi mỗi **15-30 giây** là đủ nhanh. Không hỏi dày hơn 10 giây một lần.

Thử bằng app mẫu (cần máy đã đăng ký):

```powershell
python dkps_partner.py watch
```

### 4.5 Cấp AssetForm ID theo yêu cầu

Biên tập bấm **Cấp ID Etere** trên web: phiếu được lưu và có `assetFormStatus` = `true`, kể cả khi còn là phiếu nháp. Yêu cầu có thể đến ở **mọi trạng thái trừ đã hủy**, kể cả phiếu đã hoàn thành, nên đừng lọc thêm theo `status` khi hỏi danh sách.

1. Hỏi lặp lại (15-30 giây một lần): `GET /forms?assetFormStatus=1`.
2. Với mỗi phiếu, tạo asset trong Etere rồi ghi: `PATCH /forms/{id}/etere` với `etereAssetId` (và `etereTitle`).
3. Ghi `etereAssetId` khác rỗng thì `assetFormStatus` về `false`, phiếu rời danh sách và web khóa nút *Cấp ID Etere*.

Lưu ý:

- Phiếu lúc này chắc chắn có kênh, chương trình, tiêu đề; ngày giờ phát, giới thiệu, file mp3 **có thể chưa có** và biên tập còn sửa tiếp được. Khóa đối chiếu là `id`.
- Chỉ ghi `etereTitle` (không kèm ID) thì phiếu vẫn ở trạng thái chờ.
- Phiếu có thể bị hủy trước khi bạn ghi: `PATCH` trả 404, bỏ qua.
- `GET /forms/new` **không** báo các yêu cầu này; nó chỉ báo lần gửi duyệt nội dung.

```powershell
python dkps_partner.py list --cho-cap-id
```

## 5. Mã lỗi

Lỗi trả về dạng `{ "error": "mô tả" }`.

| HTTP | Mô tả / nguyên nhân | Nên làm |
|---|---|---|
| 400 | tham số hoặc dữ liệu sai | sửa theo mô tả, không thử lại |
| 401 `Thiếu chữ ký của máy` | thiếu một trong 3 header | kiểm tra mã nguồn |
| 401 `Máy này chưa được đăng ký hoặc đã bị gỡ` | chưa đăng ký, đã gỡ, hoặc `X-Device-Id` sai | hiện mã máy, báo người dùng gửi quản trị |
| 401 `Giờ trên máy lệch quá 5 phút…` | đồng hồ máy sai | báo người dùng chỉnh giờ Windows |
| 401 `Chữ ký không hợp lệ` | chuỗi ký khác với lời gọi thực, hoặc chữ ký dạng DER | xem mục 2 |
| 403 (không phải JSON, mã 1010) | Cloudflare chặn User-Agent | đặt `User-Agent` riêng |
| 404 | không có phiếu, phiếu nháp chưa xin cấp ID, hoặc đã hủy | bỏ qua phiếu đó |
| 423 | đang tạm khóa ghi (đưa dữ liệu từ máy dự phòng về), tối đa vài phút | thử ghi lại sau |
| 500, 502, 504 | lỗi tạm thời | thử lại sau, giãn dần thời gian |

Đừng gọi dồn dập: hệ thống chạy gói có giới hạn số lời gọi mỗi ngày. Lấy danh sách thì 5 phút một lần là đủ; riêng `GET /forms/new` và `GET /forms?assetFormStatus=1` thì 15-30 giây.

## 6. Kiểm tra trước khi dùng thật

Lời gọi **ghi vào dữ liệu thật**: hãy hỏi quản trị phiếu nào được dùng để thử.

- [ ] Mã máy hiện đủ 92 ký tự; *ký hiệu máy* trùng với cột *Ký hiệu* trên web.
- [ ] Khóa được tạo với chế độ không cho xuất, không nằm trong file nào của app.
- [ ] Chép app sang máy chưa đăng ký thì bị từ chối.
- [ ] Lấy được danh sách, lọc theo kênh và ngày đúng.
- [ ] Ghi tiếng Việt có dấu, mở web thấy đúng.
- [ ] Ghi lại cùng giá trị trả về `"changed": false`.
- [ ] Nhờ quản trị gỡ máy: app báo lỗi rõ ràng, không treo.

## Phụ lục: app mẫu

Trong thư mục [`partner`](../partner) có app mẫu viết bằng Python để tham khảo hoặc dùng thử trước khi app của bạn xong. Để 2 file cùng một thư mục:

| File | Nội dung |
|---|---|
| `dkps_partner.py` | khóa máy, ký, gọi API, chế độ dòng lệnh |
| `dkps_partner_gui.pyw` | giao diện tìm phiếu theo khoảng ngày và kênh, nút **Phiếu chờ cấp ID**, ghi mã, **Xuất Excel** (chọn cột; mặc định là bản lịch phát sóng trình ký) (bấm đúp để mở, nút **Sao chép mã máy**) |

```powershell
python dkps_partner.py code
```
```powershell
python dkps_partner.py list --missing
```

App mẫu và app của bạn dùng tên khóa khác nhau thì là **2 máy khác nhau** đối với hệ thống, mỗi cái chiếm một trong 3 chỗ đăng ký. Dùng thử xong nhớ nhờ quản trị gỡ.
