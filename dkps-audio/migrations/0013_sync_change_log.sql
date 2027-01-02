-- Nhật ký thay đổi để bản dự phòng tại đài kéo dữ liệu về (routes/sync.ts). Mỗi dòng chỉ ghi bảng và khóa của
-- dòng đã đổi; dữ liệu mới nhất được đọc lúc bản dự phòng hỏi. Dòng cũ hơn 14 ngày được dọn hằng đêm.
-- Dựng lại một bảng (DROP / RENAME) sẽ mất trigger của bảng đó: phải tạo lại trong cùng migration.
CREATE TABLE change_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  tbl TEXT NOT NULL,
  k TEXT NOT NULL,                                  -- mảng JSON các giá trị khóa chính
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TRIGGER trg_sync_users_ins AFTER INSERT ON users BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('users', json_array(NEW.username));
END;

CREATE TRIGGER trg_sync_users_upd AFTER UPDATE ON users BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('users', json_array(NEW.username));
END;

CREATE TRIGGER trg_sync_users_key AFTER UPDATE ON users WHEN OLD.username IS NOT NEW.username BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('users', json_array(OLD.username));
END;

CREATE TRIGGER trg_sync_users_del AFTER DELETE ON users BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('users', json_array(OLD.username));
END;

CREATE TRIGGER trg_sync_user_roles_ins AFTER INSERT ON user_roles BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('user_roles', json_array(NEW.username, NEW.role));
END;

CREATE TRIGGER trg_sync_user_roles_upd AFTER UPDATE ON user_roles BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('user_roles', json_array(NEW.username, NEW.role));
END;

CREATE TRIGGER trg_sync_user_roles_key AFTER UPDATE ON user_roles WHEN OLD.username IS NOT NEW.username OR OLD.role IS NOT NEW.role BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('user_roles', json_array(OLD.username, OLD.role));
END;

CREATE TRIGGER trg_sync_user_roles_del AFTER DELETE ON user_roles BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('user_roles', json_array(OLD.username, OLD.role));
END;

CREATE TRIGGER trg_sync_user_channel_roles_ins AFTER INSERT ON user_channel_roles BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('user_channel_roles', json_array(NEW.username, NEW.role, NEW.channel_id));
END;

CREATE TRIGGER trg_sync_user_channel_roles_upd AFTER UPDATE ON user_channel_roles BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('user_channel_roles', json_array(NEW.username, NEW.role, NEW.channel_id));
END;

CREATE TRIGGER trg_sync_user_channel_roles_key AFTER UPDATE ON user_channel_roles WHEN OLD.username IS NOT NEW.username OR OLD.role IS NOT NEW.role OR OLD.channel_id IS NOT NEW.channel_id BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('user_channel_roles', json_array(OLD.username, OLD.role, OLD.channel_id));
END;

CREATE TRIGGER trg_sync_user_channel_roles_del AFTER DELETE ON user_channel_roles BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('user_channel_roles', json_array(OLD.username, OLD.role, OLD.channel_id));
END;

CREATE TRIGGER trg_sync_channels_ins AFTER INSERT ON channels BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('channels', json_array(NEW.id));
END;

CREATE TRIGGER trg_sync_channels_upd AFTER UPDATE ON channels BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('channels', json_array(NEW.id));
END;

CREATE TRIGGER trg_sync_channels_key AFTER UPDATE ON channels WHEN OLD.id IS NOT NEW.id BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('channels', json_array(OLD.id));
END;

CREATE TRIGGER trg_sync_channels_del AFTER DELETE ON channels BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('channels', json_array(OLD.id));
END;

CREATE TRIGGER trg_sync_programs_ins AFTER INSERT ON programs BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('programs', json_array(NEW.id));
END;

CREATE TRIGGER trg_sync_programs_upd AFTER UPDATE ON programs BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('programs', json_array(NEW.id));
END;

CREATE TRIGGER trg_sync_programs_key AFTER UPDATE ON programs WHEN OLD.id IS NOT NEW.id BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('programs', json_array(OLD.id));
END;

CREATE TRIGGER trg_sync_programs_del AFTER DELETE ON programs BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('programs', json_array(OLD.id));
END;

CREATE TRIGGER trg_sync_program_channels_ins AFTER INSERT ON program_channels BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('program_channels', json_array(NEW.program_id, NEW.channel_id));
END;

CREATE TRIGGER trg_sync_program_channels_upd AFTER UPDATE ON program_channels BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('program_channels', json_array(NEW.program_id, NEW.channel_id));
END;

CREATE TRIGGER trg_sync_program_channels_key AFTER UPDATE ON program_channels WHEN OLD.program_id IS NOT NEW.program_id OR OLD.channel_id IS NOT NEW.channel_id BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('program_channels', json_array(OLD.program_id, OLD.channel_id));
END;

CREATE TRIGGER trg_sync_program_channels_del AFTER DELETE ON program_channels BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('program_channels', json_array(OLD.program_id, OLD.channel_id));
END;

CREATE TRIGGER trg_sync_frame_slots_ins AFTER INSERT ON frame_slots BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('frame_slots', json_array(NEW.id));
END;

CREATE TRIGGER trg_sync_frame_slots_upd AFTER UPDATE ON frame_slots BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('frame_slots', json_array(NEW.id));
END;

CREATE TRIGGER trg_sync_frame_slots_key AFTER UPDATE ON frame_slots WHEN OLD.id IS NOT NEW.id BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('frame_slots', json_array(OLD.id));
END;

CREATE TRIGGER trg_sync_frame_slots_del AFTER DELETE ON frame_slots BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('frame_slots', json_array(OLD.id));
END;

CREATE TRIGGER trg_sync_asset_forms_ins AFTER INSERT ON asset_forms BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('asset_forms', json_array(NEW.seq));
END;

CREATE TRIGGER trg_sync_asset_forms_upd AFTER UPDATE ON asset_forms BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('asset_forms', json_array(NEW.seq));
END;

CREATE TRIGGER trg_sync_asset_forms_key AFTER UPDATE ON asset_forms WHEN OLD.seq IS NOT NEW.seq BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('asset_forms', json_array(OLD.seq));
END;

CREATE TRIGGER trg_sync_asset_forms_del AFTER DELETE ON asset_forms BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('asset_forms', json_array(OLD.seq));
END;

CREATE TRIGGER trg_sync_asset_files_ins AFTER INSERT ON asset_files BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('asset_files', json_array(NEW.id));
END;

CREATE TRIGGER trg_sync_asset_files_upd AFTER UPDATE ON asset_files BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('asset_files', json_array(NEW.id));
END;

CREATE TRIGGER trg_sync_asset_files_key AFTER UPDATE ON asset_files WHEN OLD.id IS NOT NEW.id BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('asset_files', json_array(OLD.id));
END;

CREATE TRIGGER trg_sync_asset_files_del AFTER DELETE ON asset_files BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('asset_files', json_array(OLD.id));
END;

CREATE TRIGGER trg_sync_reviews_ins AFTER INSERT ON reviews BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('reviews', json_array(NEW.asset_seq, NEW.round, NEW.slot));
END;

CREATE TRIGGER trg_sync_reviews_upd AFTER UPDATE ON reviews BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('reviews', json_array(NEW.asset_seq, NEW.round, NEW.slot));
END;

CREATE TRIGGER trg_sync_reviews_key AFTER UPDATE ON reviews WHEN OLD.asset_seq IS NOT NEW.asset_seq OR OLD.round IS NOT NEW.round OR OLD.slot IS NOT NEW.slot BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('reviews', json_array(OLD.asset_seq, OLD.round, OLD.slot));
END;

CREATE TRIGGER trg_sync_reviews_del AFTER DELETE ON reviews BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('reviews', json_array(OLD.asset_seq, OLD.round, OLD.slot));
END;

CREATE TRIGGER trg_sync_reruns_ins AFTER INSERT ON reruns BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('reruns', json_array(NEW.id));
END;

CREATE TRIGGER trg_sync_reruns_upd AFTER UPDATE ON reruns BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('reruns', json_array(NEW.id));
END;

CREATE TRIGGER trg_sync_reruns_key AFTER UPDATE ON reruns WHEN OLD.id IS NOT NEW.id BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('reruns', json_array(OLD.id));
END;

CREATE TRIGGER trg_sync_reruns_del AFTER DELETE ON reruns BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('reruns', json_array(OLD.id));
END;

CREATE TRIGGER trg_sync_partner_devices_ins AFTER INSERT ON partner_devices BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('partner_devices', json_array(NEW.id));
END;

CREATE TRIGGER trg_sync_partner_devices_upd AFTER UPDATE ON partner_devices BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('partner_devices', json_array(NEW.id));
END;

CREATE TRIGGER trg_sync_partner_devices_key AFTER UPDATE ON partner_devices WHEN OLD.id IS NOT NEW.id BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('partner_devices', json_array(OLD.id));
END;

CREATE TRIGGER trg_sync_partner_devices_del AFTER DELETE ON partner_devices BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('partner_devices', json_array(OLD.id));
END;

CREATE TRIGGER trg_sync_audit_log_ins AFTER INSERT ON audit_log BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('audit_log', json_array(NEW.id));
END;

CREATE TRIGGER trg_sync_audit_log_upd AFTER UPDATE ON audit_log BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('audit_log', json_array(NEW.id));
END;

CREATE TRIGGER trg_sync_audit_log_key AFTER UPDATE ON audit_log WHEN OLD.id IS NOT NEW.id BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('audit_log', json_array(OLD.id));
END;

CREATE TRIGGER trg_sync_audit_log_del AFTER DELETE ON audit_log BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('audit_log', json_array(OLD.id));
END;

CREATE TRIGGER trg_sync_settings_ins AFTER INSERT ON settings BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('settings', json_array(NEW.key));
END;

CREATE TRIGGER trg_sync_settings_upd AFTER UPDATE ON settings BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('settings', json_array(NEW.key));
END;

CREATE TRIGGER trg_sync_settings_key AFTER UPDATE ON settings WHEN OLD.key IS NOT NEW.key BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('settings', json_array(OLD.key));
END;

CREATE TRIGGER trg_sync_settings_del AFTER DELETE ON settings BEGIN
  INSERT INTO change_log (tbl, k) VALUES ('settings', json_array(OLD.key));
END;
