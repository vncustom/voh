import type { DropboxEnv } from "./storage/dropbox";

export interface Env extends DropboxEnv {
  DB: D1Database;
  ASSETS: Fetcher;
  ADMIN_USERS: string;
  SESSION_SECRET: string;
  DEFAULT_PASSWORD?: string; // mật khẩu mặc định cho user chưa đặt mật khẩu (bắt buộc đổi ngay lần đầu)
  PASSWORD_PEPPER?: string; // trộn vào mật khẩu trước khi băm; đổi/mất = mọi người phải đặt lại mật khẩu
  PARTNER_API_KEY?: string; // khóa cho app ngoài đọc phiếu và ghi mã Etere; không đặt = tắt API đối tác
  SPIKE_KEY: string; // chỉ dùng cho M0; xóa sau khi chốt phương án upload
}

export const ROLES = ["admin", "bien_tap_audio", "ban_phu_trach", "mod"] as const; // mod: nhập AssetForm ID / Title Etere, upload, duyệt cả 3 suất
export type Role = (typeof ROLES)[number];
export const UPLOAD_ROLES: Role[] = ["bien_tap_audio", "mod"]; // tạo phiếu, upload, gửi duyệt

// Ba suất duyệt song song. Quyền duyệt suy ra từ đơn vị + chức vụ (hoặc vai trò ban_phu_trach), xem lib/org.ts.
export const REVIEW_SLOTS = ["noi_dung", "kiem_tra_ps", "duyet_ps"] as const;
export type Slot = (typeof REVIEW_SLOTS)[number];

export interface SessionUser {
  username: string;
  fullName: string;
  roles: Role[];
  mustChangePw: boolean;
  dsBan: string;
  reviewSlots: Slot[]; // admin và mod: cả 3
}

export type AppEnv = { Bindings: Env; Variables: { user: SessionUser } };
