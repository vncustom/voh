-- Thể loại radio: phiếu "Trực tiếp" không cần upload mp3, giờ kết thúc do người đăng ký nhập.
ALTER TABLE asset_forms ADD COLUMN radio_type TEXT NOT NULL DEFAULT 'thong_thuong' CHECK (radio_type IN ('thong_thuong','truc_tiep'));
