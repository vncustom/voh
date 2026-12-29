-- Kết quả kiểm tra kỹ thuật (QC) của file tape. '' = chưa kiểm tra (khác với PASS).
ALTER TABLE asset_files ADD COLUMN qc_status TEXT NOT NULL DEFAULT '';
ALTER TABLE asset_files ADD COLUMN qc_json TEXT NOT NULL DEFAULT '';
-- tra file trùng nội dung theo MD5
CREATE INDEX idx_asset_files_md5 ON asset_files(md5);
