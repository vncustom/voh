import type { Env } from "./env";
import { dropbox } from "./storage/dropbox";

const KEEP = 14; // giữ 14 bản sao lưu gần nhất
const FOLDER = "/_backup";

export interface BackupResult {
  at: string;
  ok: boolean;
  path?: string;
  bytes?: number;
  rows?: Record<string, number>;
  error?: string;
}

/**
 * Sao lưu dữ liệu nghiệp vụ (JSON) lên Dropbox. KHÔNG chứa mã băm mật khẩu: nếu phải khôi phục từ bản này,
 * user được đặt lại mật khẩu mặc định. File mp3/kịch bản vốn đã nằm trên Dropbox. Bản D1 đầy đủ: dùng Time Travel
 * hoặc `npm run db:backup` (xem docs/van-hanh.md).
 */
export async function backupToDropbox(env: Env): Promise<BackupResult> {
  const at = new Date().toISOString();
  try {
    const q = async (sql: string) => (await env.DB.prepare(sql).all()).results;
    const data = {
      version: 1,
      createdAt: at,
      users: await q(
        "SELECT username, full_name, ds_ban, ds_phong, ds_to, ds_vai_tro, job_title, email, phone, must_change_pw, active, created_at, last_login_at FROM users",
      ),
      user_roles: await q("SELECT username, role FROM user_roles"),
      user_channel_roles: await q("SELECT username, role, channel_id FROM user_channel_roles"),
      channels: await q("SELECT * FROM channels"),
      programs: await q("SELECT * FROM programs"),
      program_channels: await q("SELECT program_id, channel_id FROM program_channels"),
      frame_slots: await q("SELECT * FROM frame_slots"),
      asset_forms: await q(
        `SELECT seq, asset_form_id, channel_id, program_id, title, sapo, air_date, air_time, radio_no, radio_type, duration_sec, air_start, air_end, status, content_approved, round,
                etere_asset_id, etere_title, asset_form_status, created_by, created_at, updated_by, updated_at, submitted_at FROM asset_forms`,
      ),
      reruns: await q("SELECT * FROM reruns"),
      asset_files: await q(
        `SELECT id, asset_seq, kind, version, original_name, file_name, dropbox_path, size_bytes, dropbox_content_hash, duration_sec, md5, status,
                is_current, uploaded_by, uploaded_at, qc_status, qc_json FROM asset_files`,
      ),
      reviews: await q("SELECT * FROM reviews"),
      partner_devices: await q("SELECT * FROM partner_devices"),
      audit_log: await q("SELECT * FROM audit_log ORDER BY id DESC LIMIT 20000"),
    };
    const rows = Object.fromEntries(Object.entries(data).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, (v as unknown[]).length]));
    const body = new TextEncoder().encode(JSON.stringify(data));
    const path = `${FOLDER}/dkps-${at.slice(0, 10)}.json`;
    // cùng ngày chạy lại (nút "Sao lưu ngay"): xóa bản cũ cùng tên rồi ghi lại
    await dropbox.delete(env, path).catch(() => {});
    await dropbox.upload(env, path, body.buffer as ArrayBuffer);

    const files = (await dropbox.listFolder(env, FOLDER)).filter((f) => /^dkps-\d{4}-\d{2}-\d{2}\.json$/.test(f.name)).sort((a, b) => b.name.localeCompare(a.name));
    for (const old of files.slice(KEEP)) await dropbox.delete(env, old.path).catch(() => {});

    const result: BackupResult = { at, ok: true, path, bytes: body.byteLength, rows };
    await saveResult(env, result);
    return result;
  } catch (e) {
    const result: BackupResult = { at, ok: false, error: String((e as Error).message ?? e).slice(0, 400) };
    await saveResult(env, result).catch(() => {});
    return result;
  }
}

async function saveResult(env: Env, r: BackupResult) {
  await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('last_backup', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(JSON.stringify(r))
    .run();
}

export async function lastBackup(env: Env): Promise<BackupResult | null> {
  const r = await env.DB.prepare("SELECT value FROM settings WHERE key = 'last_backup'").first<{ value: string }>();
  return r ? (JSON.parse(r.value) as BackupResult) : null;
}
