#!/usr/bin/env python3
"""Giao diện tra cứu phiếu phát sóng và ghi mã Etere (phần gọi API dùng chung với dkps_partner.py).

Chạy: bấm đúp file này, hoặc: python dkps_partner_gui.pyw
Chỉ cần Windows + Python 3.8+ (bộ cài python.org đã có sẵn Tkinter), không cài thêm thư viện.
"""
import ctypes
import os
import queue
import re
import sys
import threading
import tkinter as tk
import zipfile
from datetime import date, datetime, timedelta
from tkinter import filedialog, font as tkfont, messagebox, ttk
from xml.sax.saxutils import escape

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from dkps_partner import DEFAULT_URL, DkpsClient, device_id, machine_code  # noqa: E402

CHANNELS = {
    "Tất cả kênh": "",
    "FM 99.9 MHz": "FM999",
    "FM 95.6 MHz": "FM956",
    "FM 87.7 MHz": "FM877",
    "FM 92.5 MHz": "FM925",
    "AM 610 KHz": "AM610",
}
STATUSES = {
    "Hoàn thành": "hoan_thanh",
    "Đạt chuẩn phát sóng": "dat_chuan",
    "Chờ duyệt phát sóng": "cho_duyet_ps",
    "Đã duyệt nội dung": "da_duyet_nd",
    "Chờ duyệt nội dung": "cho_duyet_nd",
    "Bị trả lại": "tra_lai",
    "Tất cả": "all",
}
STATUS_LABEL = {v: k for k, v in STATUSES.items()}
STATUS_LABEL["nhap"] = "Nháp"  # chỉ gặp ở danh sách phiếu chờ cấp ID

# (tên trường API, tiêu đề, độ rộng cột)
FIELDS = [
    ("id", "Mã phiếu", 70),
    ("status", "Trạng thái", 140),
    ("assetFormStatus", "Chờ cấp ID", 80),
    ("airDate", "Ngày phát", 85),
    ("airTime", "Giờ phát", 65),
    ("airEnd", "Kết thúc", 70),
    ("channelName", "Kênh", 95),
    ("programName", "Chương trình", 160),
    ("radioTypeLabel", "Thể loại radio", 100),
    ("title", "Tiêu đề", 240),
    ("durationSec", "Thời lượng", 75),
    ("etereAssetId", "AssetForm ID", 110),
    ("etereTitle", "Title Etere", 160),
    ("radioNo", "Số radio", 70),
    ("creatorName", "Người tạo", 130),
    ("creatorUnit", "Đơn vị", 120),
    ("tapeFileName", "File mp3", 260),
    ("tapeMd5", "MD5 file mp3", 230),
    ("scriptFileName", "File kịch bản", 260),
    ("sapo", "Giới thiệu", 260),
    ("submittedAt", "Gửi duyệt lúc", 120),
    ("updatedAt", "Cập nhật lúc", 120),
]


# Cột chọn sẵn khi xuất Excel: đủ cho bản lịch phát sóng trình ký (thêm cột STT tự động)
EXPORT_DEFAULT = ["airDate", "airTime", "channelName", "programName", "title", "durationSec"]


def parse_date(text):
    """'05/01/2027' -> '2027-01-05'; bỏ trống là lỗi (luôn tìm trong một khoảng ngày)."""
    text = text.strip().replace("-", "/").replace(".", "/")
    return datetime.strptime(text, "%d/%m/%Y").date().isoformat()


# ---- Ghi file Excel (.xlsx) bằng thư viện chuẩn: file .xlsx là một gói zip chứa XML ----
_XLSX_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_PKG = "http://schemas.openxmlformats.org/package/2006"
# kiểu ô: 0 thường, 1 tiêu đề lớn, 2 dòng phụ, 3 tên cột, 4 ô dữ liệu, 5 chỗ ký
_STYLES = f"""<styleSheet xmlns="{_MAIN}">
<fonts count="4"><font><sz val="12"/><name val="Times New Roman"/></font><font><b/><sz val="16"/><name val="Times New Roman"/></font>
<font><i/><sz val="12"/><name val="Times New Roman"/></font><font><b/><sz val="12"/><name val="Times New Roman"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFE7E6E6"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"/><right style="thin"/><top style="thin"/><bottom style="thin"/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="6">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="center"/></xf>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="center"/></xf>
<xf numFmtId="0" fontId="3" fillId="2" borderId="1" xfId="0" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
<xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="center"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>"""


def _column(i):
    """0 -> A, 25 -> Z, 26 -> AA."""
    name = ""
    i += 1
    while i:
        i, r = divmod(i - 1, 26)
        name = chr(65 + r) + name
    return name


def _cell(col, row, value, style):
    # ghi dạng chữ (inlineStr): nội dung bắt đầu bằng "=" cũng không bị Excel hiểu là công thức
    text = escape(re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", str(value)))
    return f'<c r="{_column(col)}{row}" s="{style}" t="inlineStr"><is><t xml:space="preserve">{text}</t></is></c>'


def write_xlsx(path, title, subtitle, headers, rows, widths):
    """Bản in A4 ngang: tiêu đề, bảng có kẻ khung (dòng tên cột lặp lại ở mỗi trang), chỗ ký ở cuối."""
    last = _column(len(headers) - 1)
    sheet, merges = [], []

    def add(cells, height=None):
        number = len(sheet) + 1
        attrs = f' ht="{height}" customHeight="1"' if height else ""
        sheet.append(f'<row r="{number}"{attrs}>' + "".join(_cell(c, number, v, s) for c, v, s in cells) + "</row>")
        return number

    for text, style, height in ((title, 1, 24), (subtitle, 2, None)):
        n = add([(0, text, style)], height)
        if len(headers) > 1:
            merges.append(f"A{n}:{last}{n}")
    add([])
    header_row = add([(i, h, 3) for i, h in enumerate(headers)], 22)
    for row in rows:
        add([(i, v, 4) for i, v in enumerate(row)])
    add([])
    # hai chỗ ký: người lập bên trái, lãnh đạo bên phải
    total = len(headers)
    half = max(total // 2, 1)
    signers = [(0, half - 1, "NGƯỜI LẬP"), (half, total - 1, "LÃNH ĐẠO DUYỆT")] if total > 1 else [(0, 0, "LÃNH ĐẠO DUYỆT")]
    for texts, style in (([s[2] for s in signers], 5), (["(Ký, ghi rõ họ tên)"] * len(signers), 2)):
        n = add([(start, text, style) for (start, _, _), text in zip(signers, texts)])
        merges += [f"{_column(a)}{n}:{_column(b)}{n}" for a, b, _ in signers if b > a]

    cols = "".join(f'<col min="{i}" max="{i}" width="{w}" customWidth="1"/>' for i, w in enumerate(widths, 1))
    merge_xml = f'<mergeCells count="{len(merges)}">' + "".join(f'<mergeCell ref="{m}"/>' for m in merges) + "</mergeCells>" if merges else ""
    worksheet = (
        f'<worksheet xmlns="{_MAIN}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><cols>{cols}</cols>'
        f'<sheetData>{"".join(sheet)}</sheetData>{merge_xml}'
        '<printOptions horizontalCentered="1"/><pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>'
        '<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>'
    )
    workbook = (
        f'<workbook xmlns="{_MAIN}" xmlns:r="{_REL}"><sheets><sheet name="Lịch phát sóng" sheetId="1" r:id="rId1"/></sheets>'
        f'<definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">\'Lịch phát sóng\'!${header_row}:${header_row}</definedName></definedNames></workbook>'
    )
    kind = "application/vnd.openxmlformats-officedocument.spreadsheetml"
    files = {
        "[Content_Types].xml": f'<Types xmlns="{_PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        f'<Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="{kind}.sheet.main+xml"/>'
        f'<Override PartName="/xl/worksheets/sheet1.xml" ContentType="{kind}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="{kind}.styles+xml"/></Types>',
        "_rels/.rels": f'<Relationships xmlns="{_PKG}/relationships"><Relationship Id="rId1" Type="{_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>',
        "xl/workbook.xml": workbook,
        "xl/_rels/workbook.xml.rels": f'<Relationships xmlns="{_PKG}/relationships"><Relationship Id="rId1" Type="{_REL}/worksheet" Target="worksheets/sheet1.xml"/>'
        f'<Relationship Id="rId2" Type="{_REL}/styles" Target="styles.xml"/></Relationships>',
        "xl/styles.xml": _STYLES,
        "xl/worksheets/sheet1.xml": worksheet,
    }
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for name, xml in files.items():
            z.writestr(name, _XLSX_HEAD + xml)


def export_schedule(path, forms, keys, date_from, date_to, channel):
    """Ghi các phiếu ra Excel theo thứ tự phát sóng. keys: tên trường API được chọn."""
    labels = {k: label for k, label, _ in FIELDS}
    widths = {k: max(10, min(50, round(width / 6))) for k, _, width in FIELDS}
    widths.update(title=48, programName=26, channelName=14, airDate=12, airTime=10, durationSec=11)
    ordered = sorted(forms, key=lambda f: (f.get("airDate") or "9999", f.get("airTime") or "", f.get("channelName") or "", f.get("id")))
    rows = []
    for number, form in enumerate(ordered, 1):
        shown = display(form)
        rows.append([number] + [shown[k] for k in keys])
    vn = lambda iso: "/".join(reversed(iso.split("-")))
    days = f"Ngày {vn(date_from)}" if date_from == date_to else f"Từ ngày {vn(date_from)} đến ngày {vn(date_to)}"
    write_xlsx(path, "LỊCH PHÁT SÓNG", f"{days} – {channel}", ["STT"] + [labels[k] for k in keys], rows, [6] + [widths[k] for k in keys])


def show_date(d):
    return d.strftime("%d/%m/%Y")


def display(form):
    """Đổi giá trị API sang dạng dễ đọc. Ngày giờ phát là giờ VN, giờ gửi/cập nhật từ UTC đổi sang giờ VN."""
    out = {key: "" if form.get(key) is None else str(form.get(key)) for key, _, _ in FIELDS}
    out["status"] = STATUS_LABEL.get(out["status"], out["status"])
    out["assetFormStatus"] = "Đang chờ" if form.get("assetFormStatus") else ""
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


class App:
    def __init__(self, root):
        self.root = root
        self.busy = False
        self.rows = {}  # mã phiếu -> dữ liệu gốc từ API
        self.searched = None  # (từ ngày, đến ngày, tên kênh) của kết quả đang hiện
        self.export_keys = list(EXPORT_DEFAULT)
        root.title("Tra cứu phiếu phát sóng – mã Etere")

        scale = root.winfo_fpixels("1i") / 96  # màn hình phóng to 125%, 150%…
        px = lambda n: int(n * scale)
        self.px = px
        line = tkfont.nametofont("TkDefaultFont").metrics("linespace")
        ttk.Style(root).configure("Treeview", rowheight=line + px(8))
        root.geometry(f"{min(px(1150), root.winfo_screenwidth() - 80)}x{min(px(720), root.winfo_screenheight() - 120)}")
        root.minsize(px(800), px(520))

        self.v_url = tk.StringVar(value=os.environ.get("DKPS_URL") or DEFAULT_URL)
        self.v_device = tk.StringVar()
        today = show_date(date.today())
        self.v_from = tk.StringVar(value=today)
        self.v_to = tk.StringVar(value=today)
        self.v_channel = tk.StringVar(value="Tất cả kênh")
        self.v_status = tk.StringVar(value="Hoàn thành")
        self.v_missing = tk.BooleanVar(value=False)
        self.v_asset = tk.StringVar()
        self.v_title = tk.StringVar()
        self.status = tk.StringVar(value="Chọn ngày phát sóng và kênh rồi bấm Tìm.")

        self._build()
        self.show_device()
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
        ttk.Label(conn, textvariable=self.v_device).grid(row=0, column=2, sticky="w", padx=px(12))
        ttk.Button(conn, text="Sao chép mã máy", command=self.copy_code).grid(row=0, column=3, **pad)
        conn.columnconfigure(1, weight=1)

        find = ttk.LabelFrame(self.root, text="Tìm phiếu", padding=px(6))
        find.grid(row=1, column=0, sticky="ew", padx=px(8), pady=px(6))
        dates = ttk.Frame(find)
        dates.grid(row=0, column=0, sticky="w")
        ttk.Label(dates, text="Ngày phát sóng từ").pack(side="left", **pad)
        ttk.Entry(dates, textvariable=self.v_from, width=11).pack(side="left", **pad)
        ttk.Label(dates, text="đến").pack(side="left", **pad)
        ttk.Entry(dates, textvariable=self.v_to, width=11).pack(side="left", **pad)
        ttk.Label(dates, text="(ngày/tháng/năm)", foreground="gray").pack(side="left", **pad)
        for label, days in (("Hôm nay", (0, 0)), ("Ngày mai", (1, 1)), ("7 ngày tới", (0, 6))):
            ttk.Button(dates, text=label, command=lambda d=days: self.quick(d)).pack(side="left", padx=px(2))

        opts = ttk.Frame(find)
        opts.grid(row=1, column=0, sticky="w")
        ttk.Label(opts, text="Kênh").pack(side="left", **pad)
        ttk.Combobox(opts, textvariable=self.v_channel, values=list(CHANNELS), state="readonly", width=16).pack(side="left", **pad)
        ttk.Label(opts, text="Trạng thái").pack(side="left", **pad)
        ttk.Combobox(opts, textvariable=self.v_status, values=list(STATUSES), state="readonly", width=21).pack(side="left", **pad)
        ttk.Checkbutton(opts, text="Chỉ phiếu chưa đủ mã Etere", variable=self.v_missing).pack(side="left", **pad)
        self.btn_search = ttk.Button(opts, text="Tìm", command=self.search)
        self.btn_search.pack(side="left", padx=px(10))
        self.btn_export = ttk.Button(opts, text="Xuất Excel…", command=self.choose_export, state="disabled")
        self.btn_export.pack(side="left")
        self.btn_requests = ttk.Button(dates, text="Phiếu chờ cấp ID", command=self.search_requests)
        self.btn_requests.pack(side="left", padx=px(10))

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
        self.v_from.set(show_date(date.today() + timedelta(days=days[0])))
        self.v_to.set(show_date(date.today() + timedelta(days=days[1])))
        if self.has_key:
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
        self.btn_requests.configure(state="disabled" if busy else "normal")
        self.btn_save.configure(state="disabled" if busy or not self.selected() else "normal")
        self.btn_export.configure(state="disabled" if busy or not self.rows or not self.searched else "normal")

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
        return DkpsClient(self.v_url.get().strip())

    def show_device(self):
        try:
            code = device_id()
        except Exception as e:  # không đọc được kho khóa: vẫn mở cửa sổ, báo ở thanh trạng thái
            code = None
            self.status.set(f"Lỗi: {e}")
        self.has_key = code is not None
        self.v_device.set(f"Ký hiệu máy: {code}" if code else "Máy chưa có mã")

    def copy_code(self):
        try:
            code = machine_code()
        except Exception as e:
            self.error(e)
            return
        self.root.clipboard_clear()
        self.root.clipboard_append(code)
        self.root.update()  # giữ nội dung trong clipboard kể cả khi đóng app
        self.show_device()
        self.status.set("Đã sao chép mã máy. Gửi mã cho quản trị để đăng ký trên web.")
        self.show_code(code)

    def show_code(self, code):
        """Hiện mã để đối chiếu hoặc chép tay lại nếu clipboard bị ghi đè."""
        win = tk.Toplevel(self.root)
        win.title("Mã máy")
        win.transient(self.root)
        px = self.px
        ttk.Label(win, text="Đã sao chép. Dán gửi cho quản trị (mã này không phải mật khẩu):").pack(anchor="w", padx=px(10), pady=px(6))
        box = tk.Text(win, height=3, width=60, wrap="char", font="TkDefaultFont")
        box.insert("1.0", code)
        box.configure(state="disabled")
        box.pack(fill="x", padx=px(10))
        ttk.Label(win, text=f"{self.v_device.get()} (quản trị đối chiếu trên web)").pack(anchor="w", padx=px(10), pady=px(6))
        ttk.Button(win, text="Đóng", command=win.destroy).pack(anchor="e", padx=px(10), pady=(0, px(10)))
        self.code_window = win

    def search(self):
        if self.busy:
            return
        try:
            date_from, date_to = parse_date(self.v_from.get()), parse_date(self.v_to.get())
        except ValueError:
            self.error("Nhập đủ ngày 'từ' và ngày 'đến', dạng ngày/tháng/năm, ví dụ 05/01/2027")
            return
        if date_from > date_to:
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

        channel_name = self.v_channel.get()

        def done(forms):
            self.searched = (date_from, date_to, channel_name)
            self.fill(forms)
            self.status.set(f"Tìm thấy {len(forms)} phiếu." if forms else "Không có phiếu nào đúng tiêu chí.")

        self.run_bg(lambda: client.forms(**query), done, "Đang tìm…")

    def search_requests(self):
        """Phiếu biên tập đã bấm "Cấp ID Etere": mọi ngày, mọi trạng thái, chỉ lọc theo kênh."""
        if self.busy:
            return
        try:
            client = self.client()
        except Exception as e:
            self.error(e)
            return
        channel = CHANNELS[self.v_channel.get()]

        def done(forms):
            self.searched = None  # danh sách việc cần làm, không phải lịch phát sóng: không xuất Excel
            self.fill(forms)
            self.status.set(
                f"{len(forms)} phiếu đang chờ cấp ID. Chọn phiếu, nhập AssetForm ID rồi bấm Ghi mã Etere."
                if forms else "Không có phiếu nào đang chờ cấp ID."
            )

        self.run_bg(lambda: client.id_requests(channel), done, "Đang tìm phiếu chờ cấp ID…")

    def fill(self, forms):
        keep = self.tree.selection()
        self.tree.delete(*self.tree.get_children())
        self.rows = {f["id"]: f for f in forms}
        for form in forms:
            self.tree.insert("", "end", iid=form["id"], values=self.row_values(form))
        if forms:
            self.tree.selection_set(keep[0] if keep and keep[0] in self.rows else forms[0]["id"])
        self.btn_export.configure(state="normal" if forms and self.searched else "disabled")
        self.show_detail()

    # ---- xuất Excel ----
    def choose_export(self):
        """Cửa sổ chọn cột rồi lưu file."""
        if not self.rows:
            return
        px = self.px
        win = tk.Toplevel(self.root)
        win.title("Xuất Excel – chọn cột")
        win.transient(self.root)
        ttk.Label(win, text=f"Xuất {len(self.rows)} phiếu đang hiện, sắp theo giờ phát. Cột STT được thêm tự động.").grid(
            row=0, column=0, columnspan=3, sticky="w", padx=px(10), pady=px(8))
        ticks = {key: tk.BooleanVar(win, value=key in self.export_keys) for key, _, _ in FIELDS}
        rows = (len(FIELDS) + 2) // 3
        for i, (key, label, _) in enumerate(FIELDS):
            ttk.Checkbutton(win, text=label, variable=ticks[key]).grid(row=1 + i % rows, column=i // rows, sticky="w", padx=px(10), pady=px(2))

        def tick(keys):
            for key, var in ticks.items():
                var.set(key in keys)

        def save():
            keys = [key for key, _, _ in FIELDS if ticks[key].get()]
            if not keys:
                messagebox.showwarning("Xuất Excel", "Chọn ít nhất một cột.", parent=win)
                return
            date_from, date_to, channel = self.searched
            path = filedialog.asksaveasfilename(
                parent=win, title="Lưu file Excel", defaultextension=".xlsx", filetypes=[("Excel", "*.xlsx")],
                initialfile=f"lich-phat-song_{date_from}_{date_to}.xlsx",
            )
            if not path:
                return
            try:
                export_schedule(path, list(self.rows.values()), keys, date_from, date_to, channel)
            except PermissionError:
                messagebox.showerror("Xuất Excel", "Không ghi được. Nếu file đang mở trong Excel, hãy đóng lại rồi thử lại.", parent=win)
                return
            except OSError as e:
                messagebox.showerror("Xuất Excel", f"Không ghi được file: {e}", parent=win)
                return
            self.export_keys = keys
            win.destroy()
            self.status.set(f"Đã xuất {len(self.rows)} phiếu ra {path}")
            if messagebox.askyesno("Xuất Excel", "Đã lưu. Mở file ngay?", parent=self.root) and hasattr(os, "startfile"):
                os.startfile(path)

        bar = ttk.Frame(win)
        bar.grid(row=rows + 1, column=0, columnspan=3, sticky="ew", padx=px(10), pady=px(10))
        ttk.Button(bar, text="Cột trình ký", command=lambda: tick(EXPORT_DEFAULT)).pack(side="left")
        ttk.Button(bar, text="Chọn tất cả", command=lambda: tick([k for k, _, _ in FIELDS])).pack(side="left", padx=px(4))
        ttk.Button(bar, text="Bỏ chọn", command=lambda: tick([])).pack(side="left")
        ttk.Button(bar, text="Đóng", command=win.destroy).pack(side="right")
        ttk.Button(bar, text="Lưu file…", command=save).pack(side="right", padx=px(6))
        win.grab_set()
        self.export_window, self.export_save = win, save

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
            form["assetFormStatus"] = saved.get("assetFormStatus", False)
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
