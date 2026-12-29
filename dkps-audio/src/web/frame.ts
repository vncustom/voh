// Khung phát sóng tham khảo (lặp lại hằng tuần) — dùng chung cho trang Lịch và phiếu.
import type { Dayjs } from "dayjs";
import { api } from "./api";

export interface FrameSlot { id: number; weekday: number; start: string; end: string; programId: number; programName: string }
export interface FrameData { slots: FrameSlot[]; canEdit: boolean }

/** Điền sẵn phiếu mới khi tạo từ một ô trên lịch (truyền qua state của router). */
export interface Prefill { channelId: number; programId?: number; date: string; start: string; end?: string; radioType: "thong_thuong" | "truc_tiep" }

/** Kênh mở đầu tiên ở trang Lịch phát sóng: FM 99.9 MHz. */
export const DEFAULT_CHANNEL = "FM999";

export const WEEKDAYS = ["Thứ 2", "Thứ 3", "Thứ 4", "Thứ 5", "Thứ 6", "Thứ 7", "Chủ nhật"]; // chỉ số = weekday - 1
/** 1 = Thứ 2 ... 7 = Chủ nhật */
export const weekdayOf = (d: Dayjs) => d.day() || 7;

export const frameQuery = (channelId: number) => ({
  queryKey: ["frame", channelId],
  queryFn: () => api<FrameData>(`/api/frame?channelId=${channelId}`),
});

export const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name, "vi");
