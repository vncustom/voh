// Ai được duyệt bước nào. Duyệt nội dung: suy ra từ ds_ban / ds_vai_tro (nạp từ CSV) hoặc vai trò được gán.
// Kiểm tra và duyệt phát sóng: chỉ theo phân công từng người + từng kênh (bảng user_channel_roles).
import { REVIEW_SLOTS, type Slot } from "../env";

/** Giá trị ds_vai_tro được xem là "Ban phụ trách" của đơn vị mình. */
const LEADER_TITLES = ["truong_ban", "pho_ban", "truong_phong", "pho_phong", "gđ trung tâm", "phó giám đốc tt"];

const norm = (s: string) => s.normalize("NFC").trim().toLowerCase();

export const isLeaderTitle = (dsVaiTro: string) => LEADER_TITLES.includes(norm(dsVaiTro));

/** Giá trị ds_ban của Ban Chương trình: được sửa khung phát sóng tham khảo. */
const PROGRAM_UNITS = ["ban ct", "ban chương trình"];
export const canEditFrame = (u: { roles: string[]; dsBan: string }) => u.roles.includes("admin") || PROGRAM_UNITS.includes(norm(u.dsBan));

/** Các bước một người (không phải admin/mod) được duyệt. */
export function reviewSlotsFor(dsBan: string, dsVaiTro: string, assignedLeader: boolean, checkCount: number, approveCount: number): Slot[] {
  const has: Record<Slot, boolean> = {
    noi_dung: !!dsBan.trim() && (assignedLeader || isLeaderTitle(dsVaiTro)),
    kiem_tra_ps: checkCount > 0,
    duyet_ps: approveCount > 0,
  };
  return REVIEW_SLOTS.filter((s) => has[s]);
}

/** Kênh đã có người (ngoài người tạo) được phân công bước này chưa. */
export async function hasChannelReviewer(db: D1Database, slot: "kiem_tra_ps" | "duyet_ps", channelId: number, creator: string): Promise<boolean> {
  const r = await db
    .prepare(
      `SELECT 1 FROM user_channel_roles cr JOIN users u ON u.username = cr.username
        WHERE cr.role = ? AND cr.channel_id = ? AND u.active = 1 AND u.username <> ? LIMIT 1`,
    )
    .bind(slot, channelId, creator)
    .first();
  return !!r;
}

/** Đơn vị có Ban phụ trách nào (ngoài chính người tạo) để duyệt nội dung không. */
export async function hasContentApprover(db: D1Database, unit: string, creator: string): Promise<boolean> {
  if (!unit.trim()) return false;
  const { results } = await db
    .prepare(
      `SELECT ds_vai_tro, EXISTS (SELECT 1 FROM user_roles r WHERE r.username = u.username AND r.role = 'ban_phu_trach') AS assigned
         FROM users u WHERE active = 1 AND ds_ban = ? AND username <> ?`,
    )
    .bind(unit, creator)
    .all<{ ds_vai_tro: string; assigned: number }>();
  return results.some((r) => !!r.assigned || isLeaderTitle(r.ds_vai_tro));
}
