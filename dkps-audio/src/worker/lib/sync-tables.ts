// Các bảng được đồng bộ về bản dự phòng tại đài, kèm cột khóa chính.
// Dùng chung cho API đồng bộ (routes/sync.ts) và bản local (local/). Thêm bảng mới thì thêm ở đây VÀ viết migration
// tạo trigger change_log cho nó (xem migrations/0013_sync_change_log.sql); local:test kiểm tra hai chỗ này khớp nhau.
export const SYNC_TABLES: Record<string, string[]> = {
  users: ["username"],
  user_roles: ["username", "role"],
  user_channel_roles: ["username", "role", "channel_id"],
  channels: ["id"],
  programs: ["id"],
  program_channels: ["program_id", "channel_id"],
  frame_slots: ["id"],
  asset_forms: ["seq"],
  asset_files: ["id"],
  reviews: ["asset_seq", "round", "slot"],
  reruns: ["id"],
  partner_devices: ["id"],
  audit_log: ["id"],
  settings: ["key"],
};

/** Cột không bao giờ gửi đi: bản dự phòng đăng nhập bằng SSO nên không cần mã băm mật khẩu. */
export const HIDDEN_COLUMNS: Record<string, string[]> = { users: ["pw_hash"] };
