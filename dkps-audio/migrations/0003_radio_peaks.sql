-- Số radio của phiếu; dữ liệu sóng âm của file mp3 (base64, khoảng 11 KB mỗi file)

ALTER TABLE asset_forms ADD COLUMN radio_no TEXT NOT NULL DEFAULT '';
ALTER TABLE asset_files ADD COLUMN peaks TEXT NOT NULL DEFAULT '';
