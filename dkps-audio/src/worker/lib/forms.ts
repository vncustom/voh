import type { SessionUser } from "../env";

// Giờ phát sóng lưu dạng "YYYY-MM-DD HH:MM:SS" theo giờ Việt Nam (không múi giờ) để so sánh chuỗi được.
const pad = (n: number) => String(n).padStart(2, "0");

export function addSeconds(dt: string, sec: number): string {
  const [d, t] = dt.split(" ");
  const [y, m, day] = d.split("-").map(Number);
  const [h, mi, s] = t.split(":").map(Number);
  const x = new Date(Date.UTC(y, m - 1, day, h, mi, s) + sec * 1000);
  return `${x.getUTCFullYear()}-${pad(x.getUTCMonth() + 1)}-${pad(x.getUTCDate())} ${pad(x.getUTCHours())}:${pad(x.getUTCMinutes())}:${pad(x.getUTCSeconds())}`;
}

export function todayVN(): string {
  return new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
}

export function isValidDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
export const isValidTime = (s: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

export function countWords(s: string): number {
  return s.trim().split(/\s+/).filter(Boolean).length;
}

export function parseFormId(id: string): number | null {
  const m = /^A(\d{1,12})$/i.exec(id);
  return m ? Number(m[1]) : null;
}

/** Tính air_start / air_end từ các trường của phiếu (null nếu thiếu dữ liệu). */
export function computeAir(date: string | null, time: string | null, durationSec: number | null) {
  if (!date || !time) return { start: null, end: null };
  const start = `${date} ${time}:00`;
  return { start, end: durationSec && durationSec > 0 ? addSeconds(start, durationSec) : null };
}

export const EDITABLE = ["nhap", "tra_lai"];
export const OCCUPYING = ["cho_duyet", "da_duyet"];

export const REVIEW_ROLES = ["bien_tap_kiem_duyet", "kiem_duyet_noi_dung", "kiem_duyet_phat_song"] as const;

export function isReviewer(u: SessionUser): boolean {
  return u.roles.includes("admin") || REVIEW_ROLES.some((r) => u.roles.includes(r));
}

/** Xem phiếu/tải file: admin, người tạo, người kiểm duyệt; người khác chỉ khi phiếu đã duyệt. */
export function canView(u: SessionUser, f: { created_by: string; status: string }): boolean {
  return u.roles.includes("admin") || f.created_by === u.username || isReviewer(u) || f.status === "da_duyet";
}
export function canEdit(u: SessionUser, f: { created_by: string; status: string }): boolean {
  return EDITABLE.includes(f.status) && (u.roles.includes("admin") || f.created_by === u.username);
}

export function safeFileName(name: string): string {
  const base = name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^[._]+/, "")
    .slice(-80);
  return base || "file";
}

export interface FormRow {
  seq: number;
  asset_form_id: string;
  channel_id: number | null;
  program_id: number | null;
  title: string;
  sapo: string;
  air_date: string | null;
  air_time: string | null;
  radio_no: string;
  duration_sec: number | null;
  air_start: string | null;
  air_end: string | null;
  status: string;
  round: number;
  created_by: string;
  created_at: string;
  updated_by: string;
  updated_at: string;
  submitted_at: string;
  channel_name?: string | null;
  channel_code?: string | null;
  program_name?: string | null;
  creator_name?: string | null;
  has_script?: number;
  has_tape?: number;
}

export const FORM_SELECT = `
  SELECT f.seq, f.asset_form_id, f.channel_id, f.program_id, f.title, f.sapo, f.air_date, f.air_time, f.radio_no, f.duration_sec,
         f.air_start, f.air_end, f.status, f.round, f.created_by, f.created_at, f.updated_by, f.updated_at, f.submitted_at,
         c.name AS channel_name, c.code AS channel_code, p.name AS program_name, u.full_name AS creator_name,
         EXISTS (SELECT 1 FROM asset_files a WHERE a.asset_seq = f.seq AND a.kind = 'script' AND a.is_current = 1 AND a.status = 'ready') AS has_script,
         EXISTS (SELECT 1 FROM asset_files a WHERE a.asset_seq = f.seq AND a.kind = 'tape' AND a.is_current = 1 AND a.status = 'ready') AS has_tape
    FROM asset_forms f
    LEFT JOIN channels c ON c.id = f.channel_id
    LEFT JOIN programs p ON p.id = f.program_id
    LEFT JOIN users u ON u.username = f.created_by`;

export function formDto(r: FormRow) {
  return {
    id: r.asset_form_id,
    seq: r.seq,
    channelId: r.channel_id,
    channelName: r.channel_name ?? "",
    channelCode: r.channel_code ?? "",
    programId: r.program_id,
    programName: r.program_name ?? "",
    title: r.title,
    sapo: r.sapo,
    airDate: r.air_date,
    airTime: r.air_time,
    radioNo: r.radio_no ?? "",
    durationSec: r.duration_sec,
    airStart: r.air_start,
    airEnd: r.air_end,
    status: r.status,
    round: r.round,
    createdBy: r.created_by,
    creatorName: r.creator_name || r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    submittedAt: r.submitted_at,
    hasScript: !!r.has_script,
    hasTape: !!r.has_tape,
  };
}

export interface Conflict {
  id: string;
  title: string;
  airStart: string;
  airEnd: string;
  status: string;
}

/** Các phiếu khác cùng kênh đang chiếm giờ (cho_duyet / da_duyet) chồng lên [start, end). */
export async function findConflicts(
  db: D1Database,
  channelId: number,
  start: string,
  end: string,
  excludeSeq: number,
): Promise<Conflict[]> {
  const { results } = await db
    .prepare(
      `SELECT asset_form_id AS id, title, air_start, air_end, status FROM asset_forms
        WHERE channel_id = ? AND seq <> ? AND status IN ('cho_duyet','da_duyet') AND air_start < ? AND air_end > ?
        ORDER BY air_start LIMIT 5`,
    )
    .bind(channelId, excludeSeq, end, start)
    .all<{ id: string; title: string; air_start: string; air_end: string; status: string }>();
  return results.map((r) => ({ id: r.id, title: r.title, airStart: r.air_start, airEnd: r.air_end, status: r.status }));
}
