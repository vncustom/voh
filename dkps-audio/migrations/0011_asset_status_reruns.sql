-- AssetForm Status: 1 = biên tập đã bấm "Cấp ID Etere", đang chờ đối tác cấp AssetForm ID; có AssetForm ID thì về 0.
ALTER TABLE asset_forms ADD COLUMN asset_form_status INTEGER NOT NULL DEFAULT 0;

-- Lịch phát lại của phiếu đã hoàn thành. Giờ kết thúc không lưu: luôn tính bằng giờ bắt đầu + thời lượng của phiếu.
CREATE TABLE reruns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_seq INTEGER NOT NULL REFERENCES asset_forms(seq),
  air_date TEXT NOT NULL,              -- 'YYYY-MM-DD' giờ Việt Nam
  air_time TEXT NOT NULL,              -- 'HH:MM'
  air_start TEXT NOT NULL,             -- 'YYYY-MM-DD HH:MM:SS'
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_reruns_seq ON reruns(asset_seq);
CREATE INDEX idx_reruns_start ON reruns(air_start);
