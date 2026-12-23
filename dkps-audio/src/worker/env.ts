import type { DropboxEnv } from "./storage/dropbox";

export interface Env extends DropboxEnv {
  DB: D1Database;
  ASSETS: Fetcher;
  ADMIN_USERS: string;
  SESSION_SECRET: string;
  DEFAULT_PASSWORD?: string; // mật khẩu mặc định cho user chưa đặt mật khẩu (bắt buộc đổi ngay lần đầu)
  PASSWORD_PEPPER?: string; // trộn vào mật khẩu trước khi băm; đổi/mất = mọi người phải đặt lại mật khẩu
  SPIKE_KEY: string; // chỉ dùng cho M0; xóa sau khi chốt phương án upload
}

export const ROLES = [
  "admin",
  "bien_tap_audio",
  "bien_tap_kiem_duyet",
  "kiem_duyet_noi_dung",
  "kiem_duyet_phat_song",
] as const;
export type Role = (typeof ROLES)[number];

export interface SessionUser {
  username: string;
  fullName: string;
  roles: Role[];
  mustChangePw: boolean;
}

export type AppEnv = { Bindings: Env; Variables: { user: SessionUser } };
