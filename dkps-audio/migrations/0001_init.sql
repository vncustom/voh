-- Schema ban đầu (xem PLAN.md mục 5)

CREATE TABLE users (
  username TEXT PRIMARY KEY,
  full_name TEXT NOT NULL DEFAULT '',
  ds_ban TEXT NOT NULL DEFAULT '',
  ds_phong TEXT NOT NULL DEFAULT '',
  ds_to TEXT NOT NULL DEFAULT '',
  ds_vai_tro TEXT NOT NULL DEFAULT '',
  job_title TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  pw_hash TEXT NOT NULL DEFAULT '',          -- rỗng = chưa đặt mật khẩu, không đăng nhập được
  must_change_pw INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE user_roles (
  username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin','bien_tap_audio','bien_tap_kiem_duyet','kiem_duyet_noi_dung','kiem_duyet_phat_song')),
  PRIMARY KEY (username, role)
);

CREATE TABLE channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  color TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE programs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  group_name TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE asset_forms (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_form_id TEXT GENERATED ALWAYS AS ('A' || seq) VIRTUAL,
  channel_id INTEGER REFERENCES channels(id),
  program_id INTEGER REFERENCES programs(id),
  title TEXT NOT NULL DEFAULT '',
  sapo TEXT NOT NULL DEFAULT '',
  air_date TEXT,                       -- 'YYYY-MM-DD' giờ Việt Nam
  air_time TEXT,                       -- 'HH:MM'
  duration_sec INTEGER,                -- NULL tới khi upload mp3
  air_start TEXT,                      -- 'YYYY-MM-DD HH:MM'
  air_end TEXT,                        -- air_start + duration
  status TEXT NOT NULL DEFAULT 'nhap' CHECK (status IN ('nhap','cho_duyet','da_duyet','tra_lai','huy')),
  round INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL REFERENCES users(username),
  created_at TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  submitted_at TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX idx_asset_forms_id ON asset_forms(asset_form_id);
CREATE INDEX idx_asset_forms_slot ON asset_forms(channel_id, air_start);
CREATE INDEX idx_asset_forms_status ON asset_forms(status);
CREATE INDEX idx_asset_forms_creator ON asset_forms(created_by);

CREATE TABLE asset_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_seq INTEGER NOT NULL REFERENCES asset_forms(seq),
  kind TEXT NOT NULL CHECK (kind IN ('script','tape')),
  version INTEGER NOT NULL,
  original_name TEXT NOT NULL,
  dropbox_path TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  dropbox_content_hash TEXT NOT NULL DEFAULT '',
  duration_sec INTEGER,
  status TEXT NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading','ready','failed')),
  is_current INTEGER NOT NULL DEFAULT 0,
  uploaded_by TEXT NOT NULL,
  uploaded_at TEXT NOT NULL,
  UNIQUE (asset_seq, kind, version)
);

CREATE TABLE upload_sessions (
  id TEXT PRIMARY KEY,
  asset_seq INTEGER NOT NULL REFERENCES asset_forms(seq),
  kind TEXT NOT NULL,
  dropbox_session_id TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  received INTEGER NOT NULL DEFAULT 0,
  original_name TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE reviews (
  asset_seq INTEGER NOT NULL REFERENCES asset_forms(seq),
  round INTEGER NOT NULL,
  slot TEXT NOT NULL CHECK (slot IN ('bt_kiem_duyet','noi_dung','phat_song')),
  result TEXT NOT NULL DEFAULT 'chua' CHECK (result IN ('chua','dat','khong_dat')),
  reviewer TEXT NOT NULL DEFAULT '',
  comment TEXT NOT NULL DEFAULT '',
  reviewed_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (asset_seq, round, slot)
);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  username TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  entity TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  detail_json TEXT NOT NULL DEFAULT ''
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Seed: 5 kênh sóng
INSERT INTO channels (code, name, sort_order) VALUES
  ('FM999', 'FM 99.9 MHz', 1),
  ('FM956', 'FM 95.6 MHz', 2),
  ('FM877', 'FM 87.7 MHz', 3),
  ('FM925', 'FM 92.5 MHz', 4),
  ('AM610', 'AM 610 KHz', 5);

-- Seed: admin của app. pw_hash rỗng => đặt mật khẩu bằng scripts/set-password.mjs (M1)
INSERT INTO users (username, full_name, must_change_pw) VALUES ('lyhan', 'lyhan', 1);
INSERT INTO user_roles (username, role) VALUES ('lyhan', 'admin');
