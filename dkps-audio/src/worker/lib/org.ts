// Ai được duyệt suất nào, suy ra từ cột ds_ban / ds_vai_tro của user (nạp từ CSV, admin sửa được ở trang Người dùng).
import { REVIEW_SLOTS, type Slot } from "../env";

/** Giá trị ds_vai_tro được xem là "Ban phụ trách" của đơn vị mình. */
const LEADER_TITLES = ["truong_ban", "pho_ban", "truong_phong", "pho_phong", "gđ trung tâm", "phó giám đốc tt"];
/** Giá trị ds_ban của Ban Chương trình. */
const PROGRAM_UNITS = ["Ban CT", "Ban Chương trình"];
const STAFF_TITLE = "nhan_vien";

const norm = (s: string) => s.normalize("NFC").trim().toLowerCase();

export const isLeaderTitle = (dsVaiTro: string) => LEADER_TITLES.includes(norm(dsVaiTro));

/** Các suất một người (không phải admin) có thể duyệt. Suất noi_dung chỉ áp dụng cho phiếu của người cùng đơn vị. */
export function reviewSlotsFor(dsBan: string, dsVaiTro: string, assignedLeader = false): Slot[] {
  const leader = assignedLeader || isLeaderTitle(dsVaiTro);
  const unit = dsBan.trim();
  const inProgramUnit = PROGRAM_UNITS.includes(unit);
  return REVIEW_SLOTS.filter((s) => {
    if (s === "noi_dung") return !!unit && leader;
    if (s === "kiem_tra_ps") return inProgramUnit && !leader && norm(dsVaiTro) === STAFF_TITLE;
    return inProgramUnit && leader;
  });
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
