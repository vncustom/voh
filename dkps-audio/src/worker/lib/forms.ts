import type { SessionUser, Slot } from "../env";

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

export const RADIO_TYPE_LABEL: Record<string, string> = { thong_thuong: "Thông thường", truc_tiep: "Trực tiếp" };
/** Phiếu trực tiếp: mp3 không bắt buộc, thời lượng tính từ giờ kết thúc do người đăng ký nhập (không theo file). */
export const isLive = (f: { radio_type: string }) => f.radio_type === "truc_tiep";

export const STATUS_LABEL: Record<string, string> = {
  nhap: "Nháp",
  cho_duyet_nd: "Chờ duyệt nội dung",
  da_duyet_nd: "Đã duyệt nội dung",
  cho_duyet_ps: "Chờ duyệt phát sóng",
  dat_chuan: "Đạt chuẩn phát sóng",
  hoan_thanh: "Hoàn thành",
  tra_lai: "Bị trả lại",
  huy: "Đã hủy",
};

/** Mỗi trạng thái chờ chỉ có đúng một bước đang đến lượt duyệt. */
export const ACTIVE_SLOT: Record<string, Slot | undefined> = { cho_duyet_nd: "noi_dung", cho_duyet_ps: "kiem_tra_ps", dat_chuan: "duyet_ps" };

/** Trạng thái đã giữ khung giờ phát (đã có mp3 và gửi duyệt phát sóng). */
const OCCUPYING_SQL = "('cho_duyet_ps','dat_chuan','hoan_thanh')";

interface Owned {
  created_by: string;
  status: string;
  channel_id: number | null;
  creator_ban?: string | null;
}

/** Người này có ít nhất một loại suất duyệt. */
export const isReviewer = (u: SessionUser) => u.reviewSlots.length > 0;

/** Admin và MOD duyệt được phiếu của mọi đơn vị, mọi kênh. */
export const approvesAll = (u: SessionUser) => u.roles.includes("admin") || u.roles.includes("mod");

/** Bước `slot` của phiếu này có thuộc phạm vi của người này không (đúng đơn vị / đúng kênh). */
function inScope(u: SessionUser, f: Owned, slot: Slot): boolean {
  if (approvesAll(u)) return true;
  if (slot === "noi_dung") return u.dsBan === f.creator_ban;
  const channels = slot === "kiem_tra_ps" ? u.checkChannels : u.approveChannels;
  return f.channel_id !== null && channels.includes(f.channel_id);
}

/** Bước người này được duyệt NGAY BÂY GIỜ trên phiếu (0 hoặc 1 bước). Không ai được duyệt phiếu do chính mình tạo. */
export function slotsFor(u: SessionUser, f: Owned): Slot[] {
  const s = ACTIVE_SLOT[f.status];
  return s && f.created_by !== u.username && u.reviewSlots.includes(s) && inScope(u, f, s) ? [s] : [];
}

/** Người này có tham gia duyệt phiếu ở bước nào đó (không xét đang đến lượt ai). */
export const isRelated = (u: SessionUser, f: Owned) => f.created_by !== u.username && u.reviewSlots.some((s) => inScope(u, f, s));

/** Xem phiếu/tải file: admin, MOD, người tạo, người duyệt của phiếu đó; người khác chỉ khi phiếu đã hoàn thành. */
export function canView(u: SessionUser, f: Owned): boolean {
  if (approvesAll(u) || f.created_by === u.username || f.status === "hoan_thanh") return true;
  return f.status !== "nhap" && isRelated(u, f);
}

/** Nhập AssetForm ID / Title Etere: MOD hoặc admin, nhưng không phải người tạo phiếu. */
export function canEditEtere(u: SessionUser, f: Owned): boolean {
  return (u.roles.includes("mod") || u.roles.includes("admin")) && f.created_by !== u.username && f.status !== "nhap" && f.status !== "huy";
}

/**
 * Phạm vi người tạo (hoặc admin) còn được sửa:
 * full = mọi thứ (nháp, bị trả lại ở bước nội dung);
 * broadcast = chỉ kênh, ngày giờ, số radio, mp3 (kịch bản đã duyệt, chờ gửi phát sóng hoặc bị trả lại ở bước phát sóng).
 */
export type EditScope = "full" | "broadcast" | null;
export function editScope(u: SessionUser, f: { created_by: string; status: string; content_approved: number }): EditScope {
  if (!u.roles.includes("admin") && f.created_by !== u.username) return null;
  if (f.status === "nhap") return "full";
  if (f.status === "tra_lai") return f.content_approved ? "broadcast" : "full";
  return f.status === "da_duyet_nd" ? "broadcast" : null;
}
export const canEdit = (u: SessionUser, f: { created_by: string; status: string; content_approved: number }) => editScope(u, f) !== null;

/** Cấp ID Etere: người tạo (hoặc admin) xin được ở mọi trạng thái trừ đã hủy, miễn là phiếu chưa có AssetForm ID. */
export const canRequestEtere = (u: SessionUser, f: { created_by: string; status: string }) =>
  f.status !== "huy" && (u.roles.includes("admin") || f.created_by === u.username);

/** Lịch phát lại: người tạo (hoặc admin) đăng ký khi phiếu đã hoàn thành. */
export const canRerun = (u: SessionUser, f: { created_by: string; status: string }) =>
  f.status === "hoan_thanh" && (u.roles.includes("admin") || f.created_by === u.username);

/** Ghi mã Etere (?1 = AssetForm ID, ?2 = Title, ?3 = người ghi, ?4 = lúc ghi, ?5 = seq). Có AssetForm ID thì hết chờ cấp. */
export const SET_ETERE_SQL = `UPDATE asset_forms SET etere_asset_id = ?1, etere_title = ?2,
  asset_form_status = CASE WHEN ?1 <> '' THEN 0 ELSE asset_form_status END, updated_by = ?3, updated_at = ?4 WHERE seq = ?5`;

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

/** Thư mục lưu trên Dropbox theo ngày upload (giờ VN): /2026/12/24 */
export function dayFolder(uploadedAtIso: string): string {
  return `/${new Date(Date.parse(uploadedAtIso) + 7 * 3600_000).toISOString().slice(0, 10).replace(/-/g, "/")}`;
}

/** Tên file sau upload: <tên gốc không dấu>_<mã kênh thường, vd fm999>_<yyyymmddHHMMSS giờ VN>.<đuôi> */
export function suffixedName(original: string, channelCode: string, uploadedAtIso: string): string {
  const dot = original.lastIndexOf(".");
  const ext = dot > 0 ? original.slice(dot).toLowerCase() : "";
  // upload lại một file đã tải về: bỏ hậu tố cũ để không bị gắn hai lần
  const stem = safeFileName(dot > 0 ? original.slice(0, dot) : original).replace(/_[a-z0-9]+_\d{14}$/, "") || "file";
  const channel = channelCode.toLowerCase().replace(/[^a-z0-9]/g, "");
  const stamp = new Date(Date.parse(uploadedAtIso) + 7 * 3600_000).toISOString().replace(/\D/g, "").slice(0, 14);
  return `${stem}_${channel}_${stamp}${ext}`;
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
  radio_type: string;
  duration_sec: number | null;
  air_start: string | null;
  air_end: string | null;
  status: string;
  content_approved: number;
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
  tape_md5?: string | null;
  creator_ban?: string | null;
  etere_asset_id: string;
  etere_title: string;
  asset_form_status: number;
}

export const FORM_COLS = `
  f.seq, f.asset_form_id, f.channel_id, f.program_id, f.title, f.sapo, f.air_date, f.air_time, f.radio_no, f.radio_type, f.duration_sec,
  f.air_start, f.air_end, f.status, f.content_approved, f.round, f.created_by, f.created_at, f.updated_by, f.updated_at, f.submitted_at,
  f.etere_asset_id, f.etere_title, f.asset_form_status,
  c.name AS channel_name, c.code AS channel_code, p.name AS program_name, u.full_name AS creator_name, u.ds_ban AS creator_ban,
  EXISTS (SELECT 1 FROM asset_files a WHERE a.asset_seq = f.seq AND a.kind = 'script' AND a.is_current = 1 AND a.status = 'ready') AS has_script,
  EXISTS (SELECT 1 FROM asset_files a WHERE a.asset_seq = f.seq AND a.kind = 'tape' AND a.is_current = 1 AND a.status = 'ready') AS has_tape,
  (SELECT a.md5 FROM asset_files a WHERE a.asset_seq = f.seq AND a.kind = 'tape' AND a.is_current = 1 AND a.status = 'ready') AS tape_md5`;

export const FORM_FROM = `
  FROM asset_forms f
  LEFT JOIN channels c ON c.id = f.channel_id
  LEFT JOIN programs p ON p.id = f.program_id
  LEFT JOIN users u ON u.username = f.created_by`;

export const FORM_SELECT = `SELECT ${FORM_COLS} ${FORM_FROM}`;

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
    radioType: r.radio_type,
    etereAssetId: r.etere_asset_id ?? "",
    etereTitle: r.etere_title ?? "",
    assetFormStatus: !!r.asset_form_status,
    durationSec: r.duration_sec,
    airStart: r.air_start,
    airEnd: r.air_end,
    status: r.status,
    contentApproved: !!r.content_approved,
    round: r.round,
    createdBy: r.created_by,
    creatorName: r.creator_name || r.created_by,
    creatorUnit: r.creator_ban ?? "",
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    submittedAt: r.submitted_at,
    hasScript: !!r.has_script,
    hasTape: !!r.has_tape,
    tapeMd5: r.tape_md5 ?? "",
  };
}

export interface Conflict {
  id: string;
  title: string;
  airStart: string;
  airEnd: string;
  status: string;
  rerun?: boolean;
}

/** Giờ kết thúc của một lượt phát lại (bảng reruns r, phiếu f): tính theo thời lượng hiện tại của phiếu. */
export const RERUN_END_SQL = "datetime(r.air_start, '+' || f.duration_sec || ' seconds')";

/**
 * Các phiếu cùng kênh đang chiếm giờ chồng lên [start, end): giờ phát chính của phiếu khác và các lượt phát lại.
 * rerunId: đang đăng ký / sửa lượt phát lại đó (0 = lượt mới) thì so cả với các lượt phát lại khác của chính phiếu này.
 */
export async function findConflicts(
  db: D1Database,
  channelId: number,
  start: string,
  end: string,
  excludeSeq: number,
  rerunId?: number,
): Promise<Conflict[]> {
  const { results } = await db
    .prepare(
      `SELECT asset_form_id AS id, title, air_start, air_end, status, 0 AS rerun FROM asset_forms
        WHERE channel_id = ?1 AND seq <> ?2 AND status IN ${OCCUPYING_SQL} AND air_start < ?3 AND air_end > ?4
       UNION ALL
       SELECT f.asset_form_id, f.title, r.air_start, ${RERUN_END_SQL}, f.status, 1 FROM reruns r JOIN asset_forms f ON f.seq = r.asset_seq
        WHERE f.channel_id = ?1 AND f.status <> 'huy' AND ${rerunId === undefined ? "r.asset_seq <> ?2" : "r.id <> ?5"}
          AND r.air_start < ?3 AND ${RERUN_END_SQL} > ?4
        ORDER BY air_start LIMIT 5`,
    )
    .bind(channelId, excludeSeq, end, start, ...(rerunId === undefined ? [] : [rerunId]))
    .all<{ id: string; title: string; air_start: string; air_end: string; status: string; rerun: number }>();
  return results.map((r) => ({ id: r.id, title: r.title, airStart: r.air_start, airEnd: r.air_end, status: r.status, rerun: !!r.rerun }));
}
