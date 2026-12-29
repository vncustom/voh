// Ghép lịch phát sóng thực tế với khung tham khảo: khung đã có file (hoặc phiếu trực tiếp đã có giờ kết thúc)
// thì chỉ hiện chương trình thực tế; khung chưa có thì hiện tên chương trình tham khảo trong toàn bộ khung giờ.
// Thuần tính toán (chỉ import kiểu) để thử được bằng Node. Giờ là chuỗi "YYYY-MM-DDTHH:MM:SS" giờ Việt Nam.
import type { FrameSlot } from "./frame";

export interface LiveEvent {
  id: string; rerunId?: number; title: string; programId: number | null; programName: string; channelCode: string; status: string; creatorName: string;
  start: string; end: string; estimated: boolean; // estimated: chưa có mp3, chưa biết thời lượng
}
export interface RefEvent {
  slot: FrameSlot; start: string; end: string;
  pending: LiveEvent[]; // phiếu đã đăng ký giờ trong khung nhưng chưa có mp3
}

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** `days`: các ngày đang xem, "YYYY-MM-DD". */
export function mergeSchedule(events: LiveEvent[], slots: FrameSlot[], days: string[]): { actual: LiveEvent[]; refs: RefEvent[] } {
  const real = events.filter((e) => !e.estimated);
  const stubs = events.filter((e) => e.estimated);
  const attached = new Set<LiveEvent>();
  const refs: RefEvent[] = [];
  for (const day of days) {
    const date = new Date(`${day}T00:00:00`);
    const weekday = date.getDay() || 7;
    const nextDay = ymd(new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1));
    for (const slot of slots) {
      if (slot.weekday !== weekday) continue;
      const start = `${day}T${slot.start}:00`;
      const end = slot.end === "24:00" ? `${nextDay}T00:00:00` : `${day}T${slot.end}:00`;
      const length = Date.parse(end) - Date.parse(start);
      const overlapping = real.filter((e) => e.start < end && e.end > start);
      // chương trình thực tế bắt đầu trong khung, hoặc che ít nhất nửa khung: khung tham khảo nhường chỗ
      if (overlapping.some((e) => e.start >= start || Math.min(Date.parse(e.end), Date.parse(end)) - Date.parse(start) >= length / 2)) continue;
      // chương trình khung trước lấn sang một ít: khung tham khảo bắt đầu sau khi nó kết thúc
      const from = overlapping.reduce((s, e) => (e.end > s ? e.end : s), start);
      const pending = stubs.filter((e) => e.start >= start && e.start < end);
      pending.forEach((e) => attached.add(e));
      refs.push({ slot, start: from, end, pending });
    }
  }
  return { actual: [...real, ...stubs.filter((e) => !attached.has(e))], refs };
}
