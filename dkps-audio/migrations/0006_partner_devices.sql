-- Máy của đối tác được phép gọi API. Chỉ lưu khóa công khai; khóa bí mật nằm trên máy đối tác.
CREATE TABLE partner_devices (
  id            TEXT PRIMARY KEY,            -- ký hiệu máy: 16 ký tự hex đầu của SHA-256(khóa công khai)
  name          TEXT NOT NULL,
  public_key    TEXT NOT NULL,               -- ECDSA P-256, base64url của X||Y
  registered_by TEXT NOT NULL,
  registered_at TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL DEFAULT '',
  last_ip       TEXT NOT NULL DEFAULT ''
);
