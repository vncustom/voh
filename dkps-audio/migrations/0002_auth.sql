-- M1: đăng nhập, khóa tài khoản, giới hạn tần suất theo IP

ALTER TABLE users ADD COLUMN session_ver INTEGER NOT NULL DEFAULT 0;     -- tăng khi đổi/reset mật khẩu hoặc khóa user => hủy phiên cũ
ALTER TABLE users ADD COLUMN failed_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN locked_until TEXT NOT NULL DEFAULT '';      -- ISO UTC, rỗng = không khóa
ALTER TABLE users ADD COLUMN last_login_at TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN created_at TEXT NOT NULL DEFAULT '';

CREATE TABLE login_throttle (
  ip TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_start INTEGER NOT NULL            -- epoch giây
);

CREATE INDEX idx_audit_at ON audit_log(at);
