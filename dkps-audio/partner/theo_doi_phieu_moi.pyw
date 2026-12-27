#!/usr/bin/env python3
"""Theo dõi phiếu mới gửi duyệt nội dung: hỏi máy chủ 20 giây một lần, hiện phiếu và ghi vào file Excel (CSV).

Chạy: bấm đúp file này. Cần Windows + Python 3.8+ và file dkps_partner.py nằm cùng thư mục.
Hướng dẫn cho người dùng: HUONG_DAN_THEO_DOI (đi kèm).
"""
import csv
import ctypes
import os
import queue
import sys
import threading
import tkinter as tk
from datetime import datetime
from tkinter import font as tkfont, messagebox, ttk

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
try:
    import dkps_partner as api
except ImportError:  # thường do bấm đúp ngay trong file .zip chưa giải nén
    tk.Tk().withdraw()
    messagebox.showerror("Thiếu file", "Không thấy file dkps_partner.py.\n\nHãy giải nén cả thư mục (chuột phải file .zip → Extract All…) rồi mở lại.")
    sys.exit(1)

DATA_DIR = HERE          # nơi ghi danh sách và mốc đã đọc
INTERVAL = 20            # giây giữa 2 lần hỏi (không đặt dưới 10)
LIST_FILE = "danh_sach_phieu_moi.csv"
CURSOR_FILE = "theo_doi_cursor.txt"
HISTORY = 300            # số dòng cũ hiện lại khi mở app

# (tên cột, độ rộng trên màn hình; 0 = chỉ ghi vào file)
COLUMNS = [
    ("Nhận lúc", 115), ("Mã phiếu", 70), ("Kênh", 95), ("Chương trình", 170), ("Tiêu đề", 250), ("Ngày phát", 85),
    ("Giờ phát", 65), ("Thể loại", 90), ("Trạng thái", 135), ("Lần duyệt", 70), ("Người tạo", 140),
    ("Đơn vị", 0), ("Giới thiệu", 0),
]


def clean(value):
    """Một dòng; chặn Excel hiểu nội dung là công thức."""
    text = " ".join(str("" if value is None else value).split())
    return "'" + text if text[:1] in ("=", "+", "-", "@") else text


def to_row(form):
    day = "/".join(reversed((form.get("airDate") or "").split("-")))
    values = [
        datetime.now().strftime("%d/%m/%Y %H:%M"), form.get("id"), form.get("channelName"), form.get("programName"), form.get("title"),
        day, form.get("airTime"), form.get("radioTypeLabel"), form.get("statusLabel"), form.get("round"), form.get("creatorName"),
        form.get("creatorUnit"), form.get("sapo"),
    ]
    return [clean(v) for v in values]


def list_separator():
    """Excel mở file CSV theo dấu phân cách trong cài đặt Windows."""
    try:
        import winreg

        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Control Panel\International") as key:
            sep = winreg.QueryValueEx(key, "sList")[0]
        return sep if len(sep) == 1 else ","
    except (ImportError, OSError):
        return ","


def write_rows(path, rows):
    new = not os.path.exists(path) or os.path.getsize(path) == 0
    with open(path, "a", newline="", encoding="utf-8-sig" if new else "utf-8") as f:
        out = csv.writer(f, delimiter=list_separator())
        if new:
            out.writerow([name for name, _ in COLUMNS])
        out.writerows(rows)


def read_rows(path):
    try:
        with open(path, newline="", encoding="utf-8-sig") as f:
            rows = list(csv.reader(f, delimiter=list_separator()))[1:]
    except (OSError, UnicodeDecodeError, csv.Error):
        return []
    return [r for r in rows if len(r) == len(COLUMNS)][-HISTORY:]


class App:
    def __init__(self, root):
        self.root = root
        self.list_path = os.path.join(DATA_DIR, LIST_FILE)
        self.cursor_path = os.path.join(DATA_DIR, CURSOR_FILE)
        try:
            with open(self.cursor_path, encoding="utf-8") as f:
                self.cursor = f.read().strip() or None
        except OSError:
            self.cursor = None
        self.unsaved = []        # dòng chưa ghi được vào file (đang mở trong Excel)
        self.saved_cursor = self.cursor
        self.results = queue.Queue()
        self.busy = False
        self.timer = None

        root.title("Theo dõi phiếu mới – ĐK Phát sóng")
        scale = root.winfo_fpixels("1i") / 96
        px = self.px = lambda n: int(n * scale)
        line = tkfont.nametofont("TkDefaultFont").metrics("linespace")
        ttk.Style(root).configure("Treeview", rowheight=line + px(8))
        root.geometry(f"{min(px(1280), root.winfo_screenwidth() - 60)}x{min(px(620), root.winfo_screenheight() - 120)}")
        root.minsize(px(760), px(420))
        root.columnconfigure(0, weight=1)
        root.rowconfigure(2, weight=1)

        self.status = tk.Label(root, anchor="w", font=("Segoe UI", 12, "bold"), fg="white", bg="#8c8c8c", padx=px(12), pady=px(8))
        self.status.grid(row=0, column=0, sticky="ew")

        bar = ttk.Frame(root, padding=px(8))
        bar.grid(row=1, column=0, sticky="ew")
        ttk.Button(bar, text="Sao chép mã máy", command=self.copy_code).pack(side="left")
        ttk.Button(bar, text="Kiểm tra ngay", command=self.check).pack(side="left", padx=px(6))
        ttk.Button(bar, text="Mở danh sách bằng Excel", command=self.open_list).pack(side="left")
        self.info = tk.StringVar()
        ttk.Label(bar, textvariable=self.info, foreground="#555555").pack(side="right")

        table = ttk.Frame(root)
        table.grid(row=2, column=0, sticky="nsew", padx=px(8), pady=(0, px(8)))
        table.columnconfigure(0, weight=1)
        table.rowconfigure(0, weight=1)
        shown = [name for name, width in COLUMNS if width]
        self.tree = ttk.Treeview(table, columns=[n for n, _ in COLUMNS], displaycolumns=shown, show="headings")
        for name, width in COLUMNS:
            self.tree.heading(name, text=name, anchor="w")
            if width:
                self.tree.column(name, width=px(width), minwidth=px(50), stretch=False, anchor="w")
        self.tree.tag_configure("new", background="#fff1b8")
        ys = ttk.Scrollbar(table, orient="vertical", command=self.tree.yview)
        xs = ttk.Scrollbar(table, orient="horizontal", command=self.tree.xview)
        self.tree.configure(yscrollcommand=ys.set, xscrollcommand=xs.set)
        self.tree.grid(row=0, column=0, sticky="nsew")
        ys.grid(row=0, column=1, sticky="ns")
        xs.grid(row=1, column=0, sticky="ew")
        self.tree.bind("<ButtonRelease-1>", lambda e: self.unmark())

        for row in read_rows(self.list_path):
            self.tree.insert("", 0, values=row)
        self.poll_results()
        self.check()

    # ---- giao diện ----
    def show(self, text, color):
        self.status.configure(text=text, bg=color)

    def unmark(self):
        for item in self.tree.tag_has("new"):
            self.tree.item(item, tags=())

    def alert(self):
        """Kêu một tiếng và nháy nút trên thanh tác vụ."""
        try:
            import winsound

            winsound.MessageBeep(winsound.MB_ICONASTERISK)
            hwnd = ctypes.windll.user32.GetAncestor(self.root.winfo_id(), 2)
            ctypes.windll.user32.FlashWindow(hwnd, True)
        except Exception:  # không kêu được thì vẫn hiện trên bảng
            pass

    def copy_code(self):
        try:
            code = api.machine_code()
        except Exception as e:
            messagebox.showerror("Mã máy", str(e), parent=self.root)
            return
        self.root.clipboard_clear()
        self.root.clipboard_append(code)
        self.root.update()
        messagebox.showinfo(
            "Mã máy",
            f"Đã sao chép mã máy.\n\nMở Zalo hoặc email, bấm Ctrl+V để dán rồi gửi cho quản trị.\n\nKý hiệu máy: {api.device_id()}",
            parent=self.root,
        )
        self.check()

    def open_list(self):
        if not os.path.exists(self.list_path):
            messagebox.showinfo("Danh sách", "Chưa có phiếu nào được ghi vào file.", parent=self.root)
            return
        os.startfile(self.list_path)

    # ---- hỏi máy chủ ----
    def check(self):
        if self.timer:
            self.root.after_cancel(self.timer)
            self.timer = None
        if self.busy:
            return
        try:
            has_key = api.device_id() is not None
        except Exception as e:
            self.show(f"Lỗi: {e}", "#cf1322")
            has_key = False
        else:
            if not has_key:
                self.show("Máy chưa có mã. Bấm nút “Sao chép mã máy” rồi gửi cho quản trị.", "#d46b08")
        if not has_key:
            self.schedule()
            return
        self.busy = True
        cursor = self.cursor

        def work():  # chạy ở luồng phụ để cửa sổ không bị đứng
            try:
                client = api.DkpsClient(os.environ.get("DKPS_URL") or api.DEFAULT_URL, retries=1)
                self.results.put((True, client.new_forms(cursor)))
            except Exception as e:
                self.results.put((False, e))

        threading.Thread(target=work, daemon=True).start()

    def schedule(self):
        self.timer = self.root.after(INTERVAL * 1000, self.check)

    def poll_results(self):
        try:
            ok, value = self.results.get_nowait()
        except queue.Empty:
            pass
        else:
            self.busy = False
            if ok:
                self.receive(*value)
            else:
                self.failed(value)
            self.schedule()
        self.root.after(200, self.poll_results)

    def receive(self, forms, cursor):
        rows = [to_row(f) for f in forms]
        for row in rows:
            self.tree.insert("", 0, values=row, tags=("new",))
        if rows:
            self.tree.yview_moveto(0)
            self.alert()
        self.cursor = str(cursor)
        self.unsaved += rows
        now = datetime.now().strftime("%H:%M:%S")
        if self.save():
            self.show(f"● Đang theo dõi. Kiểm tra lần cuối lúc {now}, {INTERVAL} giây kiểm tra một lần.", "#237804")
        else:
            self.show("Chưa ghi được vào file. Hãy ĐÓNG file Excel danh sách, app sẽ tự ghi lại.", "#d46b08")
        if rows:
            self.info.set(f"Vừa nhận {len(rows)} phiếu lúc {now}")

    def save(self):
        """Ghi file trước, lưu mốc sau: tắt app giữa chừng thì lần sau nhận lại, không sót."""
        try:
            if self.unsaved:
                write_rows(self.list_path, self.unsaved)
                self.unsaved = []
            if self.cursor != self.saved_cursor:
                with open(self.cursor_path, "w", encoding="utf-8") as f:
                    f.write(self.cursor)
                self.saved_cursor = self.cursor
            return True
        except OSError:
            return False

    def failed(self, error):
        status = getattr(error, "status", None)
        if status == 401:
            self.show(f"Chưa vào được: {str(error).split(': ', 1)[-1]}. App tự thử lại.", "#d46b08")
        else:
            self.show("Mất kết nối hoặc máy chủ đang lỗi. App tự thử lại, không sót phiếu.", "#cf1322")
        self.info.set(str(error)[:90])


def already_running():
    """Không cho mở 2 app cùng lúc (cùng ghi một file)."""
    ctypes.windll.kernel32.CreateMutexW(None, False, "dkps-theo-doi-phieu-moi")
    return ctypes.windll.kernel32.GetLastError() == 183  # ERROR_ALREADY_EXISTS


def main():
    if sys.platform == "win32":
        try:
            ctypes.windll.shcore.SetProcessDpiAwareness(1)
        except (AttributeError, OSError):
            pass
    root = tk.Tk()
    if sys.platform == "win32":
        if already_running():
            root.withdraw()
            messagebox.showinfo("Theo dõi phiếu mới", "App đang mở rồi. Hãy xem trên thanh tác vụ phía dưới màn hình.")
            return
        # máy không tự ngủ khi app đang mở (tắt app là trở lại bình thường)
        ctypes.windll.kernel32.SetThreadExecutionState(0x80000001)
    App(root)
    root.mainloop()


if __name__ == "__main__":
    main()
