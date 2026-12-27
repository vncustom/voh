-- Quy trình duyệt tuần tự: duyệt nội dung -> kiểm tra phát sóng -> duyệt phát sóng.
-- Quyền kiểm tra / duyệt phát sóng gán cho từng người theo từng kênh. Thêm MD5 của file mp3.

CREATE TABLE user_channel_roles (
  username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('kiem_tra_ps','duyet_ps')),
  channel_id INTEGER NOT NULL REFERENCES channels(id),
  PRIMARY KEY (username, role, channel_id)
);

ALTER TABLE asset_files ADD COLUMN md5 TEXT NOT NULL DEFAULT '';

-- content_approved = 1: kịch bản đã được duyệt, bị trả lại ở bước phát sóng thì không phải duyệt nội dung lại
ALTER TABLE asset_forms ADD COLUMN content_approved INTEGER NOT NULL DEFAULT 0;

-- Phiếu đang chờ theo quy trình song song cũ: kết quả phát sóng phải làm lại theo thứ tự mới
DELETE FROM reviews WHERE slot IN ('kiem_tra_ps','duyet_ps')
   AND EXISTS (SELECT 1 FROM asset_forms f WHERE f.seq = reviews.asset_seq AND f.round = reviews.round AND f.status = 'cho_duyet');

-- Đổi tập giá trị của cột status (thay cột để không phải dựng lại bảng đang được tham chiếu)
DROP INDEX idx_asset_forms_status;
ALTER TABLE asset_forms RENAME COLUMN status TO status_old;
ALTER TABLE asset_forms ADD COLUMN status TEXT NOT NULL DEFAULT 'nhap'
  CHECK (status IN ('nhap','cho_duyet_nd','da_duyet_nd','cho_duyet_ps','dat_chuan','hoan_thanh','tra_lai','huy'));

UPDATE asset_forms SET status = CASE
    WHEN status_old = 'da_duyet' THEN 'hoan_thanh'
    WHEN status_old = 'cho_duyet' AND EXISTS (SELECT 1 FROM reviews r WHERE r.asset_seq = asset_forms.seq AND r.round = asset_forms.round AND r.slot = 'noi_dung' AND r.result = 'dat') THEN 'da_duyet_nd'
    WHEN status_old = 'cho_duyet' THEN 'cho_duyet_nd'
    ELSE status_old
  END;
UPDATE asset_forms SET content_approved = 1 WHERE status IN ('da_duyet_nd','hoan_thanh');

ALTER TABLE asset_forms DROP COLUMN status_old;
CREATE INDEX idx_asset_forms_status ON asset_forms(status);
