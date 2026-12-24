-- Vai trò 'ban_phu_trach' gán tay được (ngoài việc tự suy ra từ ds_vai_tro)
CREATE TABLE user_roles_new (
  username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin','bien_tap_audio','ban_phu_trach','mod','bien_tap_kiem_duyet','kiem_duyet_noi_dung','kiem_duyet_phat_song')),
  PRIMARY KEY (username, role)
);
INSERT INTO user_roles_new (username, role) SELECT username, role FROM user_roles;
DROP TABLE user_roles;
ALTER TABLE user_roles_new RENAME TO user_roles;

-- Admin của app không thuộc đơn vị nào
UPDATE users SET ds_ban = '', ds_phong = '', ds_to = '', ds_vai_tro = '' WHERE username = 'lyhan';
