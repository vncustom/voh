import type { Env } from "./env";
import { backupToDropbox } from "./backup";
import { writeLocked } from "./lib/write-lock";

/** Việc dọn dẹp chạy định kỳ (Cron Trigger, 01:00 giờ Việt Nam hằng ngày). */
export async function runMaintenance(env: Env): Promise<Record<string, number>> {
  if (await writeLocked(env)) return { skippedLocked: 1 }; // đang nhận dữ liệu từ máy dự phòng: để đêm sau
  const now = new Date();
  const iso = (daysAgo: number) => new Date(now.getTime() - daysAgo * 86400_000).toISOString();
  const stamp = now.toISOString();

  // 1) Phiếu nháp hoàn toàn trống, bỏ quên quá 7 ngày → hủy (mã không dùng lại)
  const drafts = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO audit_log (at, username, action, entity, entity_id, detail_json)
         SELECT ?, 'system', 'form_autocancel', 'form', f.asset_form_id, '' FROM asset_forms f
          WHERE f.status = 'nhap' AND f.round = 0 AND f.title = '' AND f.sapo = '' AND f.channel_id IS NULL AND f.program_id IS NULL
            AND f.air_date IS NULL AND f.radio_no = '' AND f.created_at < ?
            AND NOT EXISTS (SELECT 1 FROM asset_files a WHERE a.asset_seq = f.seq)`,
    ).bind(stamp, iso(7)),
    env.DB.prepare(
      `UPDATE asset_forms SET status = 'huy', updated_by = 'system', updated_at = ?
        WHERE status = 'nhap' AND round = 0 AND title = '' AND sapo = '' AND channel_id IS NULL AND program_id IS NULL
          AND air_date IS NULL AND radio_no = '' AND created_at < ?
          AND NOT EXISTS (SELECT 1 FROM asset_files a WHERE a.asset_seq = asset_forms.seq)`,
    ).bind(stamp, iso(7)),
    // 2) Phiên upload dở quá 3 ngày (phiên Dropbox tự hết hạn)
    env.DB.prepare("DELETE FROM upload_sessions WHERE created_at < ?").bind(iso(3)),
    // 3) Bộ đếm đăng nhập sai cũ
    env.DB.prepare("DELETE FROM login_throttle WHERE window_start < ?").bind(Math.floor(now.getTime() / 1000) - 86400),
  ]);
  // 3b) Nhật ký thay đổi cho bản dự phòng: giữ 14 ngày (bản dự phòng tụt xa hơn thì tự tải lại toàn bộ)
  await env.DB.prepare("DELETE FROM change_log WHERE at < ?")
    .bind(iso(14))
    .run()
    .catch((e) => console.error("không dọn được change_log", e)); // không để việc này chặn sao lưu bên dưới
  const result = {
    draftsCancelled: drafts[1].meta.changes ?? 0,
    uploadSessionsRemoved: drafts[2].meta.changes ?? 0,
    throttleRowsRemoved: drafts[3].meta.changes ?? 0,
  };
  // 4) Sao lưu dữ liệu nghiệp vụ lên Dropbox (lỗi không làm hỏng các bước dọn dẹp ở trên)
  const backup = await backupToDropbox(env);
  console.log("maintenance", JSON.stringify({ ...result, backupOk: backup.ok, backupError: backup.error }));
  return { ...result, backupOk: backup.ok ? 1 : 0 };
}
