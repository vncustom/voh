import type { DropboxEnv } from "./storage/dropbox";

export interface Env extends DropboxEnv {
  DB: D1Database;
  ASSETS: Fetcher;
  ADMIN_USERS: string;
  SESSION_SECRET: string;
  DEFAULT_PASSWORD?: string; // mật khẩu mặc định cho user chưa đặt mật khẩu (bắt buộc đổi ngay lần đầu)
  PASSWORD_PEPPER?: string; // trộn vào mật khẩu trước khi băm; đổi/mất = mọi người phải đặt lại mật khẩu
  SPIKE_KEY: string; // chỉ dùng cho M0; xóa sau khi chốt phương án upload
  SYNC_KEY?: string; // khóa cho bản dự phòng tại đài kéo và trả dữ liệu (/api/sync/v1); chưa đặt = tắt
  KEEP_OLD_FILES?: string; // chỉ bản dự phòng local đặt: không xóa bản cũ trên Dropbox (cloud còn đang trỏ tới)
  SSO_LOGIN?: string; // chỉ bản dự phòng local đặt: đăng nhập bằng HTV SSO nên không bắt đổi mật khẩu
}

export const ROLES = ["admin", "bien_tap_audio", "ban_phu_trach", "mod", "sua_khung"] as const; // ban_phu_trach: "Duyệt nội dung"; mod: nhập mã Etere, upload, duyệt mọi bước; sua_khung: sửa khung tham khảo
export type Role = (typeof ROLES)[number];
export const UPLOAD_ROLES: Role[] = ["bien_tap_audio", "mod"]; // tạo phiếu, upload, gửi duyệt

// Ba bước duyệt tuần tự: nội dung (cùng đơn vị) -> kiểm tra phát sóng -> duyệt phát sóng (gán theo người + kênh), xem lib/org.ts.
export const REVIEW_SLOTS = ["noi_dung", "kiem_tra_ps", "duyet_ps"] as const;
export type Slot = (typeof REVIEW_SLOTS)[number];

export interface SessionUser {
  username: string;
  fullName: string;
  roles: Role[];
  mustChangePw: boolean;
  dsBan: string;
  reviewSlots: Slot[]; // các bước người này được duyệt (admin và mod: cả 3)
  checkChannels: number[]; // id kênh được kiểm tra phát sóng
  approveChannels: number[]; // id kênh được duyệt phát sóng
}

export type AppEnv = { Bindings: Env; Variables: { user: SessionUser; device: string } };
