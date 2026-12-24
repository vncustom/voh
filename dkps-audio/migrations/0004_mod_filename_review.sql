-- Mã Etere do MOD nhập; tên file sau upload; quy trình duyệt mới
-- (Ban phụ trách của người tạo · nhân viên Ban Chương trình · Ban phụ trách Ban Chương trình)

ALTER TABLE asset_forms ADD COLUMN etere_asset_id TEXT NOT NULL DEFAULT '';  -- ô "AssetForm ID" (khác mã phiếu A<n>)
ALTER TABLE asset_forms ADD COLUMN etere_title TEXT NOT NULL DEFAULT '';     -- ô "Title Etere"
ALTER TABLE asset_files ADD COLUMN file_name TEXT NOT NULL DEFAULT '';       -- tên đã gắn _kênh_ngàygiờ; rỗng = file cũ

-- Thêm vai trò 'mod'. Ba vai trò duyệt cũ không còn được dùng nhưng giữ lại dữ liệu.
CREATE TABLE user_roles_new (
  username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin','bien_tap_audio','mod','bien_tap_kiem_duyet','kiem_duyet_noi_dung','kiem_duyet_phat_song')),
  PRIMARY KEY (username, role)
);
INSERT INTO user_roles_new (username, role) SELECT username, role FROM user_roles;
DROP TABLE user_roles;
ALTER TABLE user_roles_new RENAME TO user_roles;

-- Suất duyệt mới: noi_dung, kiem_tra_ps, duyet_ps (bt_kiem_duyet, phat_song chỉ còn trong lịch sử)
CREATE TABLE reviews_new (
  asset_seq INTEGER NOT NULL REFERENCES asset_forms(seq),
  round INTEGER NOT NULL,
  slot TEXT NOT NULL CHECK (slot IN ('noi_dung','kiem_tra_ps','duyet_ps','bt_kiem_duyet','phat_song')),
  result TEXT NOT NULL DEFAULT 'chua' CHECK (result IN ('chua','dat','khong_dat')),
  reviewer TEXT NOT NULL DEFAULT '',
  comment TEXT NOT NULL DEFAULT '',
  reviewed_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (asset_seq, round, slot)
);
INSERT INTO reviews_new (asset_seq, round, slot, result, reviewer, comment, reviewed_at)
  SELECT asset_seq, round, slot, result, reviewer, comment, reviewed_at FROM reviews;
DROP TABLE reviews;
ALTER TABLE reviews_new RENAME TO reviews;

-- Phiếu đang chờ duyệt theo quy trình cũ: trả về để người tạo gửi lại theo quy trình mới
INSERT INTO audit_log (at, username, action, entity, entity_id, detail_json)
  SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'system', 'form_reopen', 'form', asset_form_id, '{"reason":"Đổi quy trình duyệt"}'
    FROM asset_forms WHERE status = 'cho_duyet';
UPDATE asset_forms SET status = 'tra_lai', updated_by = 'system' WHERE status = 'cho_duyet';
