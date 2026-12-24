#!/usr/bin/env python3
"""Script mẫu cho đối tác: đọc phiếu đăng ký phát sóng và ghi AssetForm ID / Title Etere.

Chỉ cần Python 3.8+, không phải cài thêm thư viện. Xem hướng dẫn: docs/doi-tac-api.md

Đặt 2 biến môi trường trước khi chạy:
    DKPS_URL      vd https://dkps-audio.htv-voh.workers.dev
    DKPS_API_KEY  khóa do quản trị hệ thống cấp (không ghi vào mã nguồn)

Dùng từ dòng lệnh:
    python dkps_partner.py list --missing
    python dkps_partner.py get A12
    python dkps_partner.py set A12 --asset-id ET-000123 --title "Ban tin 6h"
    python dkps_partner.py sync           # chạy thử, chưa ghi
    python dkps_partner.py sync --write   # ghi thật (sau khi đã viết lookup_etere)
"""
import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request


class DkpsError(Exception):
    def __init__(self, status, message):
        super().__init__(f"HTTP {status}: {message}" if status else message)
        self.status = status


class DkpsClient:
    def __init__(self, base_url, api_key, timeout=30, retries=3):
        url = urllib.parse.urlparse(base_url)
        # khóa đi trong header: bắt buộc HTTPS (http chỉ cho máy nội bộ khi thử)
        if url.scheme != "https" and url.hostname not in ("localhost", "127.0.0.1"):
            raise DkpsError(0, "DKPS_URL phải bắt đầu bằng https://")
        if not api_key:
            raise DkpsError(0, "Chưa đặt DKPS_API_KEY")
        self.base = base_url.rstrip("/") + "/api/partner/v1"
        self.api_key = api_key
        self.timeout = timeout
        self.retries = retries

    def _request(self, method, path, query=None, body=None):
        url = self.base + path
        if query:
            url += "?" + urllib.parse.urlencode({k: v for k, v in query.items() if v not in (None, "")})
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Accept": "application/json",
            "User-Agent": "dkps-partner/1.0",  # User-Agent mặc định của Python có thể bị Cloudflare chặn
        }
        data = None
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json; charset=utf-8"

        for attempt in range(1, self.retries + 1):
            try:
                req = urllib.request.Request(url, data=data, headers=headers, method=method)
                with urllib.request.urlopen(req, timeout=self.timeout) as res:
                    return json.loads(res.read().decode("utf-8"))
            except urllib.error.HTTPError as e:
                text = e.read().decode("utf-8", "replace")
                try:
                    message = json.loads(text).get("error", text)
                except (ValueError, AttributeError):
                    message = text[:200]
                # 5xx / 429 là lỗi tạm thời; 503 "chưa được bật" và các lỗi 4xx thì thử lại vô ích
                if e.code not in (429, 500, 502, 504) or attempt == self.retries:
                    raise DkpsError(e.code, message) from None
            except (urllib.error.URLError, TimeoutError) as e:
                if attempt == self.retries:
                    raise DkpsError(0, f"Không kết nối được: {e}") from None
            time.sleep(2 ** attempt)  # ghi lại cùng giá trị không gây tác dụng phụ nên thử lại an toàn

    def forms(self, status="da_duyet", missing=False, channel=None, date_from=None, date_to=None):
        """Duyệt qua mọi phiếu khớp bộ lọc (tự lật trang)."""
        # lấy hết rồi mới trả: ghi mã trong lúc lật trang với missing=1 sẽ làm lệch trang
        result, page = [], 1
        while True:
            r = self._request("GET", "/forms", {
                "status": status, "missing": 1 if missing else None, "channel": channel,
                "from": date_from, "to": date_to, "page": page, "pageSize": 200,
            })
            result += r["forms"]
            if not r["forms"] or page * r["pageSize"] >= r["total"]:
                return result
            page += 1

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

    Trả về (asset_id, title), hoặc None nếu chưa có trong Etere.
    Gợi ý khóa đối chiếu: form["tapeFileName"] (tên file mp3, duy nhất theo kênh và giờ upload).
    """
    return None


def sync(client, write):
    pending = client.forms(status="da_duyet", missing=True)
    print(f"{len(pending)} phiếu đã duyệt chưa đủ mã Etere")
    for form in pending:
        found = lookup_etere(form)
        if not found:
            print(f"  {form['id']}  chưa tìm thấy  ({form['tapeFileName']})")
            continue
        asset_id, title = found
        if write:
            client.set_etere(form["id"], asset_id, title)
        print(f"  {form['id']}  {'đã ghi' if write else 'sẽ ghi (chạy thử)'}: {asset_id} | {title}")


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
    p = sub.add_parser("list", help="liệt kê phiếu")
    p.add_argument("--status", default="da_duyet", choices=["da_duyet", "cho_duyet", "tra_lai", "all"])
    p.add_argument("--missing", action="store_true", help="chỉ phiếu chưa đủ mã Etere")
    p.add_argument("--channel", help="vd FM999")
    p.add_argument("--from", dest="date_from", help="ngày phát sóng từ, YYYY-MM-DD")
    p.add_argument("--to", dest="date_to", help="ngày phát sóng đến, YYYY-MM-DD")
    p.add_argument("--json", action="store_true", help="in đầy đủ dạng JSON")
    p = sub.add_parser("get", help="xem một phiếu")
    p.add_argument("form_id")
    p = sub.add_parser("set", help="ghi mã Etere cho một phiếu")
    p.add_argument("form_id")
    p.add_argument("--asset-id")
    p.add_argument("--title")
    p = sub.add_parser("sync", help="tự đối chiếu các phiếu còn thiếu mã")
    p.add_argument("--write", action="store_true", help="ghi thật; không có thì chỉ chạy thử")
    args = ap.parse_args()

    try:
        client = DkpsClient(os.environ.get("DKPS_URL", ""), os.environ.get("DKPS_API_KEY", ""))
        if args.cmd == "list":
            forms = client.forms(args.status, args.missing, args.channel, args.date_from, args.date_to)
            if args.json:
                print(json.dumps(forms, ensure_ascii=False, indent=2))
            else:
                for f in forms:
                    print(f"{f['id']:<6} {f['airStart'] or '':<19} {f['channelCode']:<6} {f['etereAssetId'] or '-':<14} {f['title']}")
                print(f"Tổng: {len(forms)} phiếu")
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
