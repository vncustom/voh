#!/usr/bin/env python3
"""Giao diện tra cứu phiếu phát sóng và ghi mã Etere (phần gọi API dùng chung với dkps_partner.py).

Chạy: bấm đúp file này, hoặc: python dkps_partner_gui.pyw
Chỉ cần Python 3.8+ (bộ cài python.org đã có sẵn Tkinter), không cài thêm thư viện.
"""
import base64
import ctypes
import json
import os
import queue
import sys
import threading
import tkinter as tk
from datetime import date, datetime, timedelta
from tkinter import font as tkfont, messagebox, ttk

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from dkps_partner import DkpsClient  # noqa: E402

DEFAULT_URL = "https://dkps-audio.htv-voh.workers.dev"
CHANNELS = {
    "Tất cả kênh": "",
    "FM 99.9 MHz": "FM999",
    "FM 95.6 MHz": "FM956",
    "FM 87.7 MHz": "FM877",
    "FM 92.5 MHz": "FM925",
    "AM 610 KHz": "AM610",
}
STATUSES = {"Đã duyệt": "da_duyet", "Chờ duyệt": "cho_duyet", "Bị trả lại": "tra_lai", "Tất cả": "all"}
STATUS_LABEL = {v: k for k, v in STATUSES.items()}

# (tên trường API, tiêu đề, độ rộng cột)
FIELDS = [
    ("id", "Mã phiếu", 70),
    ("status", "Trạng thái", 85),
    ("airDate", "Ngày phát", 85),
    ("airTime", "Giờ phát", 65),
    ("airEnd", "Kết thúc", 70),
    ("channelName", "Kênh", 95),
    ("programName", "Chương trình", 160),
    ("title", "Tiêu đề", 240),
    ("durationSec", "Thời lượng", 75),
    ("etereAssetId", "AssetForm ID", 110),
    ("etereTitle", "Title Etere", 160),
    ("radioNo", "Số radio", 70),
    ("creatorName", "Người tạo", 130),
    ("creatorUnit", "Đơn vị", 120),
    ("tapeFileName", "File mp3", 260),
    ("scriptFileName", "File kịch bản", 260),
    ("sapo", "Giới thiệu", 260),
    ("submittedAt", "Gửi duyệt lúc", 120),
    ("updatedAt", "Cập nhật lúc", 120),
]


def parse_date(text):
    """'05/01/2027' -> '2027-01-05'; rỗng -> '' (không giới hạn)."""
    text = text.strip().replace("-", "/").replace(".", "/")
    if not text:
        return ""
    return datetime.strptime(text, "%d/%m/%Y").date().isoformat()


def show_date(d):
    return d.strftime("%d/%m/%Y")


def display(form):
    """Đổi giá trị API sang dạng dễ đọc. Ngày giờ phát là giờ VN, giờ gửi/cập nhật từ UTC đổi sang giờ VN."""
    out = {key: "" if form.get(key) is None else str(form.get(key)) for key, _, _ in FIELDS}
    out["status"] = STATUS_LABEL.get(out["status"], out["status"])
    if out["airDate"]:
        out["airDate"] = "/".join(reversed(out["airDate"].split("-")))
    out["airEnd"] = out["airEnd"][11:19]
    sec = form.get("durationSec")
    if sec is not None:
        h, rest = divmod(int(sec), 3600)
        out["durationSec"] = (f"{h}:" if h else "") + "{:02d}:{:02d}".format(*divmod(rest, 60))
    for key in ("submittedAt", "updatedAt"):
        if out[key]:
            try:
                utc = datetime.strptime(out[key][:19], "%Y-%m-%dT%H:%M:%S")
                out[key] = (utc + timedelta(hours=7)).strftime("%H:%M %d/%m/%Y")
            except ValueError:
                pass
    return out


# ---- Ghi nhớ kết nối: API key được Windows mã hóa theo tài khoản đăng nhập (DPAPI) ----------------
CAN_REMEMBER = sys.platform == "win32"


def config_path():
    return os.path.join(os.environ.get("APPDATA", os.path.expanduser("~")), "dkps-partner", "config.json")


class _Blob(ctypes.Structure):
    _fields_ = [("size", ctypes.c_uint32), ("data", ctypes.POINTER(ctypes.c_char))]


def dpapi(data, protect):
    buf = ctypes.create_string_buffer(data, len(data))
    src = _Blob(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))
    dst = _Blob()
    fn = ctypes.windll.crypt32.CryptProtectData if protect else ctypes.windll.crypt32.CryptUnprotectData
    if not fn(ctypes.byref(src), None, None, None, None, 0, ctypes.byref(dst)):
        raise OSError("Windows không mã hóa / giải mã được khóa")
    try:
        return ctypes.string_at(dst.data, dst.size)
    finally:
        ctypes.windll.kernel32.LocalFree(dst.data)


def load_config():
    """Trả về (url, key, đã_ghi_nhớ). Biến môi trường DKPS_URL / DKPS_API_KEY được ưu tiên."""
    url, key, remembered = "", "", False
    if CAN_REMEMBER:
        try:
            with open(config_path(), encoding="utf-8") as f:
                saved = json.load(f)
            url = saved.get("url", "")
            key = dpapi(base64.b64decode(saved["key"]), protect=False).decode("utf-8")
            remembered = True
        except (OSError, ValueError, KeyError):
            pass
    return os.environ.get("DKPS_URL") or url or DEFAULT_URL, os.environ.get("DKPS_API_KEY") or key, remembered


def save_config(url, key, remember):
    if not CAN_REMEMBER:
        return
    path = config_path()
    if not remember:
        if os.path.exists(path):
            os.remove(path)
        return
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump({"url": url, "key": base64.b64encode(dpapi(key.encode("utf-8"), protect=True)).decode("ascii")}, f)


class App:
    def __init__(self, root):
        self.root = root
        self.busy = False
        self.rows = {}  # mã phiếu -> dữ liệu gốc từ API
        root.title("Tra cứu phiếu phát sóng – mã Etere")

        scale = root.winfo_fpixels("1i") / 96  # màn hình phóng to 125%, 150%…
        px = lambda n: int(n * scale)
        self.px = px
        line = tkfont.nametofont("TkDefaultFont").metrics("linespace")
        ttk.Style(root).configure("Treeview", rowheight=line + px(8))
        root.geometry(f"{min(px(1150), root.winfo_screenwidth() - 80)}x{min(px(720), root.winfo_screenheight() - 120)}")
        root.minsize(px(800), px(520))

        url, key, remembered = load_config()
        self.v_url = tk.StringVar(value=url)
        self.v_key = tk.StringVar(value=key)
        self.v_remember = tk.BooleanVar(value=remembered)
        today = show_date(date.today())
        self.v_from = tk.StringVar(value=today)
        self.v_to = tk.StringVar(value=today)
        self.v_channel = tk.StringVar(value="Tất cả kênh")
        self.v_status = tk.StringVar(value="Đã duyệt")
        self.v_missing = tk.BooleanVar(value=False)
        self.v_asset = tk.StringVar()
        self.v_title = tk.StringVar()
        self.status = tk.StringVar(value="Chọn ngày phát sóng hoặc kênh rồi bấm Tìm.")

        self._build()
        root.bind("<Return>", self._on_enter)

    # ---- giao diện ----
    def _build(self):
        px, pad = self.px, {"padx": self.px(4), "pady": self.px(3)}
        self.root.columnconfigure(0, weight=1)
        self.root.rowconfigure(2, weight=1)

        conn = ttk.LabelFrame(self.root, text="Kết nối", padding=px(6))
        conn.grid(row=0, column=0, sticky="ew", padx=px(8), pady=(px(8), 0))
        ttk.Label(conn, text="Địa chỉ").grid(row=0, column=0, sticky="w", **pad)
        ttk.Entry(conn, textvariable=self.v_url, width=46).grid(row=0, column=1, sticky="ew", **pad)
        ttk.Label(conn, text="API key").grid(row=0, column=2, sticky="w", **pad)
        ttk.Entry(conn, textvariable=self.v_key, width=46, show="•").grid(row=0, column=3, sticky="ew", **pad)
        if CAN_REMEMBER:
            ttk.Checkbutton(conn, text="Ghi nhớ trên máy này", variable=self.v_remember).grid(row=0, column=4, **pad)
        conn.columnconfigure(1, weight=1)
        conn.columnconfigure(3, weight=1)

        find = ttk.LabelFrame(self.root, text="Tìm phiếu", padding=px(6))
        find.grid(row=1, column=0, sticky="ew", padx=px(8), pady=px(6))
        dates = ttk.Frame(find)
        dates.grid(row=0, column=0, sticky="w")
        ttk.Label(dates, text="Ngày phát sóng từ").pack(side="left", **pad)
        ttk.Entry(dates, textvariable=self.v_from, width=11).pack(side="left", **pad)
        ttk.Label(dates, text="đến").pack(side="left", **pad)
        ttk.Entry(dates, textvariable=self.v_to, width=11).pack(side="left", **pad)
        ttk.Label(dates, text="(ngày/tháng/năm)", foreground="gray").pack(side="left", **pad)
        for label, days in (("Hôm nay", (0, 0)), ("Ngày mai", (1, 1)), ("7 ngày tới", (0, 6)), ("Mọi ngày", None)):
            ttk.Button(dates, text=label, command=lambda d=days: self.quick(d)).pack(side="left", padx=px(2))

        opts = ttk.Frame(find)
        opts.grid(row=1, column=0, sticky="w")
        ttk.Label(opts, text="Kênh").pack(side="left", **pad)
        ttk.Combobox(opts, textvariable=self.v_channel, values=list(CHANNELS), state="readonly", width=16).pack(side="left", **pad)
        ttk.Label(opts, text="Trạng thái").pack(side="left", **pad)
        ttk.Combobox(opts, textvariable=self.v_status, values=list(STATUSES), state="readonly", width=12).pack(side="left", **pad)
        ttk.Checkbutton(opts, text="Chỉ phiếu chưa đủ mã Etere", variable=self.v_missing).pack(side="left", **pad)
        self.btn_search = ttk.Button(opts, text="Tìm", command=self.search)
        self.btn_search.pack(side="left", padx=px(10))

        panes = ttk.PanedWindow(self.root, orient="vertical")
        panes.grid(row=2, column=0, sticky="nsew", padx=px(8))

        table = ttk.Frame(panes)
        table.columnconfigure(0, weight=1)
        table.rowconfigure(0, weight=1)
        self.tree = ttk.Treeview(table, columns=[k for k, _, _ in FIELDS], show="headings", selectmode="browse", height=10)
        for key, label, width in FIELDS:
            self.tree.heading(key, text=label, anchor="w")
            self.tree.column(key, width=px(width), minwidth=px(50), stretch=False, anchor="w")
        ys = ttk.Scrollbar(table, orient="vertical", command=self.tree.yview)
        xs = ttk.Scrollbar(table, orient="horizontal", command=self.tree.xview)
        self.tree.configure(yscrollcommand=ys.set, xscrollcommand=xs.set)
        self.tree.grid(row=0, column=0, sticky="nsew")
        ys.grid(row=0, column=1, sticky="ns")
        xs.grid(row=1, column=0, sticky="ew")
        self.tree.bind("<<TreeviewSelect>>", lambda e: self.show_detail())
        panes.add(table, weight=3)

        bottom = ttk.Frame(panes)
        bottom.columnconfigure(0, weight=1)
        bottom.rowconfigure(0, weight=1)
        detail = ttk.LabelFrame(bottom, text="Chi tiết phiếu đang chọn", padding=px(6))
        detail.grid(row=0, column=0, sticky="nsew", pady=(px(6), 0))
        detail.columnconfigure(0, weight=1)
        detail.rowconfigure(0, weight=1)
        self.text = tk.Text(detail, height=10, width=40, wrap="word", relief="flat", font="TkDefaultFont", state="disabled")
        self.text.tag_configure("label", foreground="#666666")
        ts = ttk.Scrollbar(detail, orient="vertical", command=self.text.yview)
        self.text.configure(yscrollcommand=ts.set)
        self.text.grid(row=0, column=0, sticky="nsew")
        ts.grid(row=0, column=1, sticky="ns")

        etere = ttk.LabelFrame(bottom, text="Mã Etere", padding=px(6))
        etere.grid(row=0, column=1, sticky="nsew", padx=(px(8), 0), pady=(px(6), 0))
        ttk.Label(etere, text="AssetForm ID").grid(row=0, column=0, sticky="w")
        self.e_asset = ttk.Entry(etere, textvariable=self.v_asset, width=36, state="disabled")
        self.e_asset.grid(row=1, column=0, sticky="ew", **pad)
        ttk.Label(etere, text="Title Etere").grid(row=2, column=0, sticky="w")
        self.e_title = ttk.Entry(etere, textvariable=self.v_title, width=36, state="disabled")
        self.e_title.grid(row=3, column=0, sticky="ew", **pad)
        self.btn_save = ttk.Button(etere, text="Ghi mã Etere", command=self.save, state="disabled")
        self.btn_save.grid(row=4, column=0, sticky="e", **pad)
        panes.add(bottom, weight=2)

        ttk.Label(self.root, textvariable=self.status, anchor="w").grid(row=3, column=0, sticky="ew", padx=px(10), pady=px(5))

    # ---- hành động ----
    def quick(self, days):
        if days is None:
            self.v_from.set("")
            self.v_to.set("")
        else:
            self.v_from.set(show_date(date.today() + timedelta(days=days[0])))
            self.v_to.set(show_date(date.today() + timedelta(days=days[1])))
        if self.v_key.get().strip():
            self.search()

    def _on_enter(self, event):
        if event.widget in (self.e_asset, self.e_title):
            self.save()
        else:
            self.search()

    def set_busy(self, busy):
        self.busy = busy
        self.root.configure(cursor="watch" if busy else "")
        self.btn_search.configure(state="disabled" if busy else "normal")
        self.btn_save.configure(state="disabled" if busy or not self.selected() else "normal")

    def run_bg(self, work, done, waiting):
        """Gọi API ở luồng phụ để cửa sổ không bị đứng; kết quả xử lý ở luồng giao diện."""
        self.set_busy(True)
        self.status.set(waiting)
        result = queue.Queue()

        def target():
            try:
                result.put((True, work()))
            except Exception as e:  # mọi lỗi đều phải hiện cho người dùng
                result.put((False, e))

        def poll():
            try:
                ok, value = result.get_nowait()
            except queue.Empty:
                self.root.after(100, poll)
                return
            self.set_busy(False)
            if ok:
                done(value)
            else:
                self.error(value)

        threading.Thread(target=target, daemon=True).start()
        poll()

    def error(self, message):
        self.status.set(f"Lỗi: {message}")
        messagebox.showerror("Lỗi", str(message), parent=self.root)

    def client(self):
        return DkpsClient(self.v_url.get().strip(), self.v_key.get().strip())

    def search(self):
        if self.busy:
            return
        try:
            date_from, date_to = parse_date(self.v_from.get()), parse_date(self.v_to.get())
        except ValueError:
            self.error("Ngày phải có dạng ngày/tháng/năm, ví dụ 05/01/2027")
            return
        if date_from and date_to and date_from > date_to:
            self.error("Ngày 'từ' đang sau ngày 'đến'")
            return
        try:
            client = self.client()
        except Exception as e:
            self.error(e)
            return
        query = dict(
            status=STATUSES[self.v_status.get()], missing=self.v_missing.get(),
            channel=CHANNELS[self.v_channel.get()], date_from=date_from, date_to=date_to,
        )
        url, key, remember = self.v_url.get().strip(), self.v_key.get().strip(), self.v_remember.get()

        def done(forms):
            self.fill(forms)
            self.status.set(f"Tìm thấy {len(forms)} phiếu." if forms else "Không có phiếu nào đúng tiêu chí.")
            try:
                save_config(url, key, remember)  # chỉ nhớ khóa đã dùng được
            except OSError as e:
                self.status.set(f"{self.status.get()} (Không lưu được cấu hình: {e})")

        self.run_bg(lambda: client.forms(**query), done, "Đang tìm…")

    def fill(self, forms):
        keep = self.tree.selection()
        self.tree.delete(*self.tree.get_children())
        self.rows = {f["id"]: f for f in forms}
        for form in forms:
            self.tree.insert("", "end", iid=form["id"], values=self.row_values(form))
        if forms:
            self.tree.selection_set(keep[0] if keep and keep[0] in self.rows else forms[0]["id"])
        self.show_detail()

    def row_values(self, form):
        shown = display(form)
        return [" ".join(shown[k].split()) for k, _, _ in FIELDS]  # bảng chỉ hiện được một dòng

    def selected(self):
        sel = self.tree.selection()
        return self.rows.get(sel[0]) if sel else None

    def show_detail(self):
        form = self.selected()
        self.text.configure(state="normal")
        self.text.delete("1.0", "end")
        if form:
            shown = display(form)
            for key, label, _ in FIELDS:
                self.text.insert("end", f"{label}: ", "label")
                self.text.insert("end", f"{shown[key]}\n")
        self.text.configure(state="disabled")
        self.v_asset.set(form["etereAssetId"] if form else "")
        self.v_title.set(form["etereTitle"] if form else "")
        for widget in (self.e_asset, self.e_title):
            widget.configure(state="normal" if form else "disabled")
        self.btn_save.configure(state="normal" if form and not self.busy else "disabled")

    def save(self):
        form = self.selected()
        if self.busy or not form:
            return
        new_asset, new_title = self.v_asset.get().strip(), self.v_title.get().strip()
        # chỉ gửi trường đã sửa, để không ghi đè giá trị người khác vừa nhập ở trường kia
        asset = new_asset if new_asset != form["etereAssetId"] else None
        title = new_title if new_title != form["etereTitle"] else None
        if asset is None and title is None:
            self.status.set("Chưa sửa gì nên không ghi.")
            return
        if (asset == "" or title == "") and not messagebox.askyesno(
            "Xóa mã Etere", f"Xóa giá trị đang có của phiếu {form['id']}?", parent=self.root
        ):
            return
        try:
            client = self.client()
        except Exception as e:
            self.error(e)
            return
        form_id = form["id"]

        def done(saved):
            form["etereAssetId"], form["etereTitle"] = saved["etereAssetId"], saved["etereTitle"]
            if self.rows.get(form_id) is form:
                self.tree.item(form_id, values=self.row_values(form))
                if self.selected() is form:
                    self.show_detail()
            self.status.set(f"Đã ghi mã Etere cho phiếu {form_id}.")

        self.run_bg(lambda: client.set_etere(form_id, asset, title), done, f"Đang ghi phiếu {form_id}…")


def main():
    if sys.platform == "win32":
        try:
            ctypes.windll.shcore.SetProcessDpiAwareness(1)  # chữ không bị nhòe khi phóng to màn hình
        except (AttributeError, OSError):
            pass
    root = tk.Tk()
    App(root)
    root.mainloop()


if __name__ == "__main__":
    main()
