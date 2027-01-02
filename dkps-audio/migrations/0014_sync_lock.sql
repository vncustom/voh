-- Khóa ghi tạm trong lúc máy dự phòng đưa dữ liệu về (routes/sync-return.ts). Chỉ có nhiều nhất một dòng.
-- Khóa tự hết hạn: máy dự phòng hỏng giữa chừng thì Cloudflare vẫn dùng lại được sau vài phút.
CREATE TABLE sync_lock (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  holder TEXT NOT NULL,                    -- mã của máy đang giữ khóa
  expires_at TEXT NOT NULL                 -- ISO UTC
);
