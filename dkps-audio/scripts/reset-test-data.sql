-- XÓA TOÀN BỘ PHIẾU THỬ trước khi chạy thật. Không hoàn tác được: đọc docs/chuyen-production.md trước khi chạy.
-- Giữ lại: user, vai trò, phân công kênh, kênh sóng, chương trình, cấu hình.
DELETE FROM reviews;
DELETE FROM reruns;
DELETE FROM asset_files;
DELETE FROM upload_sessions;
DELETE FROM asset_forms;
DELETE FROM audit_log;
DELETE FROM login_throttle;
DELETE FROM settings WHERE key = 'last_backup';
-- mã phiếu và số thứ tự bắt đầu lại từ 1
DELETE FROM sqlite_sequence WHERE name IN ('asset_forms', 'asset_files', 'audit_log', 'reruns');
