#!/usr/bin/env python3
"""Script cho đối tác: đọc phiếu đăng ký phát sóng và ghi AssetForm ID / Title Etere.

Chỉ cần Windows + Python 3.8+, không phải cài thêm thư viện. Xem hướng dẫn: docs/doi-tac-api.md

Không dùng API key hay mật khẩu. Máy tự giữ một khóa trong kho khóa của Windows (không cho xuất ra);
quản trị đăng ký "mã máy" trên web, sau đó mọi lời gọi được ký bằng khóa đó.

Dùng từ dòng lệnh:
    python dkps_partner.py                # mở app giao diện
    python dkps_partner.py code           # in mã máy để gửi cho quản trị
    python dkps_partner.py list --missing
    python dkps_partner.py list --cho-cap-id   # phiếu biên tập đã bấm "Cấp ID Etere", đang chờ cấp
    python dkps_partner.py get A12
    python dkps_partner.py watch          # chờ phiếu mới gửi duyệt nội dung (Ctrl+C để dừng)
    python dkps_partner.py set A12 --asset-id ET-000123 --title "Ban tin 6h"
    python dkps_partner.py sync           # chạy thử, chưa ghi
    python dkps_partner.py sync --write   # ghi thật (sau khi đã viết lookup_etere)

Địa chỉ hệ thống lấy từ biến môi trường DKPS_URL (không đặt thì dùng DEFAULT_URL).
"""
import argparse
import base64
import contextlib
import ctypes
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

DEFAULT_URL = "https://dkps-audio.htv-voh.workers.dev"
KEY_NAME = "dkps-partner-device"  # tên khóa trong kho khóa Windows của tài khoản đang đăng nhập


class DkpsError(Exception):
    def __init__(self, status, message):
        super().__init__(f"HTTP {status}: {message}" if status else message)
        self.status = status


# ---- Khóa của máy (Windows CNG). Khóa bí mật do Windows giữ, chương trình chỉ nhờ ký --------------
_NTE_BAD_KEYSET = 0x80090016  # chưa có khóa


def _ncrypt():
    if sys.platform != "win32":
        raise DkpsError(0, "Khóa máy chỉ dùng được trên Windows")
    lib = ctypes.WinDLL("ncrypt")
    handle, ref, text, dword = ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p), ctypes.c_wchar_p, ctypes.c_uint32
    size = ctypes.POINTER(ctypes.c_uint32)
    for name, args in {
        "NCryptOpenStorageProvider": [ref, text, dword],
        "NCryptOpenKey": [handle, ref, text, dword, dword],
        "NCryptCreatePersistedKey": [handle, ref, text, text, dword, dword],
        "NCryptSetProperty": [handle, text, ctypes.c_void_p, dword, dword],
        "NCryptFinalizeKey": [handle, dword],
        "NCryptExportKey": [handle, handle, text, ctypes.c_void_p, ctypes.c_void_p, dword, size, dword],
        "NCryptSignHash": [handle, ctypes.c_void_p, ctypes.c_char_p, dword, ctypes.c_void_p, dword, size, dword],
        "NCryptFreeObject": [handle],
    }.items():
        fn = getattr(lib, name)
        fn.argtypes, fn.restype = args, ctypes.c_uint32
    return lib


def _check(status, doing):
    if status:
        raise DkpsError(0, f"Windows không {doing} được (mã lỗi 0x{status:08X})")


@contextlib.contextmanager
def _device_key(create=False):
    """Mở khóa của máy; create=True thì tạo nếu chưa có. Trả về (lib, khóa) hoặc (lib, None)."""
    lib = _ncrypt()
    provider, key = ctypes.c_void_p(), ctypes.c_void_p()
    _check(lib.NCryptOpenStorageProvider(ctypes.byref(provider), "Microsoft Software Key Storage Provider", 0), "mở kho khóa")
    try:
        status = lib.NCryptOpenKey(provider, ctypes.byref(key), KEY_NAME, 0, 0)
        if status == _NTE_BAD_KEYSET:
            if create:
                _check(lib.NCryptCreatePersistedKey(provider, ctypes.byref(key), "ECDSA_P256", KEY_NAME, 0, 0), "tạo khóa")
                no_export = ctypes.c_uint32(0)  # không cho xuất khóa bí mật
                _check(lib.NCryptSetProperty(key, "Export Policy", ctypes.byref(no_export), 4, 0), "khóa quyền xuất")
                _check(lib.NCryptFinalizeKey(key, 0), "lưu khóa")
        else:
            _check(status, "mở khóa")
        yield lib, key if key.value else None
    finally:
        if key.value:
            lib.NCryptFreeObject(key)
        lib.NCryptFreeObject(provider)


def _public_key(create=False):
    """64 byte khóa công khai (X||Y), hoặc None nếu máy chưa tạo khóa."""
    with _device_key(create) as (lib, key):
        if key is None:
            return None
        blob, length = ctypes.create_string_buffer(72), ctypes.c_uint32()
        _check(lib.NCryptExportKey(key, None, "ECCPUBLICBLOB", None, blob, 72, ctypes.byref(length), 0), "đọc khóa công khai")
        return blob.raw[8:72]


def _sign(digest):
    with _device_key() as (lib, key):
        if key is None:
            raise DkpsError(0, "Máy này chưa có mã. Mở app, bấm 'Sao chép mã máy' và gửi cho quản trị để đăng ký.")
        signature, length = ctypes.create_string_buffer(64), ctypes.c_uint32()
        _check(lib.NCryptSignHash(key, None, digest, len(digest), signature, 64, ctypes.byref(length), 0), "ký")
        return signature.raw[: length.value]


def _b64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def device_id(create=False):
    """Ký hiệu ngắn của máy (trùng với cột 'Ký hiệu' trên web), hoặc None nếu chưa tạo khóa."""
    public = _public_key(create)
    return None if public is None else hashlib.sha256(public).hexdigest()[:16]


def machine_code():
    """Mã để quản trị đăng ký máy này. Gửi công khai được: không dùng nó để giả làm máy này được."""
    return "DKPS1-" + _b64url(_public_key(create=True))


class DkpsClient:
    def __init__(self, base_url, timeout=30, retries=3):
        url = urllib.parse.urlparse(base_url)
        # dữ liệu phiếu đi trên mạng: bắt buộc HTTPS (http chỉ cho máy nội bộ khi thử)
        if url.scheme != "https" and url.hostname not in ("localhost", "127.0.0.1"):
            raise DkpsError(0, "DKPS_URL phải bắt đầu bằng https://")
        self.base = base_url.rstrip("/") + "/api/partner/v1"
        self.timeout = timeout
        self.retries = retries

    def _signature_headers(self, method, url, data):
        device = device_id()
        if device is None:
            raise DkpsError(0, "Máy này chưa có mã. Mở app, bấm 'Sao chép mã máy' và gửi cho quản trị để đăng ký.")
        parts = urllib.parse.urlsplit(url)
        target = parts.path + (f"?{parts.query}" if parts.query else "")
        timestamp = str(int(time.time()))
        message = "\n".join(["DKPS1", method, target, timestamp, hashlib.sha256(data or b"").hexdigest()])
        return {
            "X-Device-Id": device,
            "X-Timestamp": timestamp,
            "X-Signature": _b64url(_sign(hashlib.sha256(message.encode("utf-8")).digest())),
        }

    def _request(self, method, path, query=None, body=None):
        url = self.base + path
        if query:
            url += "?" + urllib.parse.urlencode({k: v for k, v in query.items() if v not in (None, "")})
        headers = {
            "Accept": "application/json",
            "User-Agent": "dkps-partner/1.0",  # User-Agent mặc định của Python có thể bị Cloudflare chặn
        }
        data = None
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json; charset=utf-8"

        for attempt in range(1, self.retries + 1):
            try:
                signed = {**headers, **self._signature_headers(method, url, data)}  # ký lại mỗi lần vì có giờ
                req = urllib.request.Request(url, data=data, headers=signed, method=method)
                with urllib.request.urlopen(req, timeout=self.timeout) as res:
                    return json.loads(res.read().decode("utf-8"))
            except urllib.error.HTTPError as e:
                text = e.read().decode("utf-8", "replace")
                try:
                    message = json.loads(text).get("error", text)
                except (ValueError, AttributeError):
                    message = text[:200]
                # 5xx / 429 là lỗi tạm thời; các lỗi 4xx thì thử lại vô ích
                if e.code not in (429, 500, 502, 504) or attempt == self.retries:
                    raise DkpsError(e.code, message) from None
            except (urllib.error.URLError, TimeoutError) as e:
                if attempt == self.retries:
                    raise DkpsError(0, f"Không kết nối được: {e}") from None
            time.sleep(2 ** attempt)  # ghi lại cùng giá trị không gây tác dụng phụ nên thử lại an toàn

    def forms(self, status="hoan_thanh", missing=False, channel=None, date_from=None, date_to=None, asset_form_status=False):
        """Duyệt qua mọi phiếu khớp bộ lọc (tự lật trang).

        asset_form_status=True: chỉ phiếu đang chờ cấp AssetForm ID (kể cả phiếu nháp); đặt status=None để lấy mọi trạng thái.
        """
        # lấy hết rồi mới trả: ghi mã trong lúc lật trang với missing=1 sẽ làm lệch trang
        result, page = [], 1
        while True:
            r = self._request("GET", "/forms", {
                "status": status, "missing": 1 if missing else None, "channel": channel,
                "from": date_from, "to": date_to, "page": page, "pageSize": 200,
                "assetFormStatus": 1 if asset_form_status else None,
            })
            result += r["forms"]
            if not r["forms"] or page * r["pageSize"] >= r["total"]:
                return result
            page += 1

    def id_requests(self, channel=None):
        """Phiếu biên tập đã bấm "Cấp ID Etere" mà chưa có AssetForm ID. Ghi ID bằng set_etere thì phiếu rời danh sách."""
        return self.forms(status=None, channel=channel, asset_form_status=True)

    def new_forms(self, after=None):
        """Phiếu vừa gửi duyệt nội dung kể từ cursor `after`. Trả về (danh sách phiếu, cursor mới).

        after=None (lần đầu): các phiếu đang chờ duyệt nội dung. Hãy lưu cursor ra file sau khi đã
        xử lý xong danh sách, để tắt app mở lại không sót phiếu nào.
        """
        result = []
        while True:
            r = self._request("GET", "/forms/new", {"after": after})
            result += r["forms"]
            after = r["cursor"]
            if not r["hasMore"]:
                return result, after

    def form(self, form_id):
        return self._request("GET", f"/forms/{urllib.parse.quote(form_id)}")["form"]

    def set_etere(self, form_id, asset_id=None, title=None):
        """Chỉ gửi trường khác None; chuỗi rỗng "" nghĩa là xóa giá trị."""
        body = {}
        if asset_id is not None:
            body["etereAssetId"] = asset_id
        if title is not None:
            body["etereTitle"] = title
        return self._request("PATCH", f"/forms/{urllib.parse.quote(form_id)}/etere", body=body)


def lookup_etere(form):
    """ĐỐI TÁC VIẾT PHẦN NÀY: tra hệ thống Etere để tìm phiếu tương ứng.

    form["assetFormStatus"] = True: biên tập đang chờ cấp ID, hãy tạo asset trong Etere (phiếu nháp có thể chưa có
    file mp3, ngày giờ phát) rồi trả về (asset_id, title).

    Trả về (asset_id, title), hoặc None nếu chưa có trong Etere.
    Gợi ý khóa đối chiếu: form["tapeFileName"] (tên file mp3, duy nhất theo kênh và giờ upload)
    hoặc form["tapeMd5"] (MD5 của nội dung file mp3).
    """
    return None


def sync(client, write):
    asking = client.id_requests()
    print(f"{len(asking)} phiếu đang chờ cấp AssetForm ID")
    seen = {f["id"] for f in asking}
    done = [f for f in client.forms(status="hoan_thanh", missing=True) if f["id"] not in seen]
    print(f"{len(done)} phiếu đã hoàn thành chưa đủ mã Etere")
    for form in asking + done:
        found = lookup_etere(form)
        if not found:
            print(f"  {form['id']}  chưa tìm thấy  ({form['tapeFileName']})")
            continue
        asset_id, title = found
        if write:
            client.set_etere(form["id"], asset_id, title)
        print(f"  {form['id']}  {'đã ghi' if write else 'sẽ ghi (chạy thử)'}: {asset_id} | {title}")


def watch(client, every):
    """Hỏi liên tục và in phiếu mới. App thật: thay print bằng việc cần làm và lưu cursor ra file."""
    cursor = None
    print(f"Đang chờ phiếu mới, hỏi mỗi {every} giây. Ctrl+C để dừng.", flush=True)
    while True:
        try:
            forms, cursor = client.new_forms(cursor)
            for f in forms:
                print(f"{f['id']:<6} {f['airStart'] or '':<19} {f['channelCode']:<6} {f['programName']} | {f['title']}", flush=True)
        except DkpsError as e:
            if e.status == 401:  # chưa đăng ký hoặc sai giờ máy: hỏi tiếp cũng vô ích
                raise
            print(f"Lỗi, sẽ thử lại: {e}", file=sys.stderr, flush=True)
        time.sleep(every)


def main():
    # Windows console mặc định không in được tiếng Việt
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")

    if len(sys.argv) == 1:  # không có lệnh: mở giao diện nếu máy chạy được
        try:
            import dkps_partner_gui

            dkps_partner_gui.main()
            return
        except ImportError:
            pass

    ap = argparse.ArgumentParser(description="Đọc phiếu phát sóng và ghi mã Etere")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("code", help="in mã máy để gửi cho quản trị đăng ký")
    p = sub.add_parser("list", help="liệt kê phiếu")
    p.add_argument("--status", help="mặc định hoan_thanh (có --cho-cap-id thì mọi trạng thái)",
                   choices=["hoan_thanh", "dat_chuan", "cho_duyet_ps", "da_duyet_nd", "cho_duyet_nd", "tra_lai", "nhap", "all"])
    p.add_argument("--cho-cap-id", action="store_true", help="chỉ phiếu đang chờ cấp AssetForm ID")
    p.add_argument("--missing", action="store_true", help="chỉ phiếu chưa đủ mã Etere")
    p.add_argument("--channel", help="vd FM999")
    p.add_argument("--from", dest="date_from", help="ngày phát sóng từ, YYYY-MM-DD")
    p.add_argument("--to", dest="date_to", help="ngày phát sóng đến, YYYY-MM-DD")
    p.add_argument("--json", action="store_true", help="in đầy đủ dạng JSON")
    p = sub.add_parser("get", help="xem một phiếu")
    p.add_argument("form_id")
    p = sub.add_parser("watch", help="chờ phiếu mới gửi duyệt nội dung")
    p.add_argument("--every", type=int, default=20, help="số giây giữa 2 lần hỏi (tối thiểu 10)")
    p = sub.add_parser("set", help="ghi mã Etere cho một phiếu")
    p.add_argument("form_id")
    p.add_argument("--asset-id")
    p.add_argument("--title")
    p = sub.add_parser("sync", help="tự đối chiếu các phiếu còn thiếu mã")
    p.add_argument("--write", action="store_true", help="ghi thật; không có thì chỉ chạy thử")
    args = ap.parse_args()

    try:
        if args.cmd == "code":
            print(machine_code())
            print(f"Ký hiệu máy: {device_id()}", file=sys.stderr)
            return
        client = DkpsClient(os.environ.get("DKPS_URL") or DEFAULT_URL)
        if args.cmd == "list":
            status = args.status or (None if args.cho_cap_id else "hoan_thanh")
            forms = client.forms(status, args.missing, args.channel, args.date_from, args.date_to, args.cho_cap_id)
            if args.json:
                print(json.dumps(forms, ensure_ascii=False, indent=2))
            else:
                for f in forms:
                    print(f"{f['id']:<6} {f['airStart'] or '':<19} {f['channelCode']:<6} {f['etereAssetId'] or '-':<14} {f['title']}")
                print(f"Tổng: {len(forms)} phiếu")
        elif args.cmd == "watch":
            with contextlib.suppress(KeyboardInterrupt):
                watch(client, max(args.every, 10))
        elif args.cmd == "get":
            print(json.dumps(client.form(args.form_id), ensure_ascii=False, indent=2))
        elif args.cmd == "set":
            if args.asset_id is None and args.title is None:
                ap.error("cần --asset-id và/hoặc --title")
            print(json.dumps(client.set_etere(args.form_id, args.asset_id, args.title), ensure_ascii=False))
        else:
            sync(client, args.write)
    except DkpsError as e:
        print(f"Lỗi: {e}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
