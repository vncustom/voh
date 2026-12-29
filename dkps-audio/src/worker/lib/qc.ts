// Kết quả QC của file tape. Trình duyệt chạy kiểm tra (src/web/qc) vì file không đi qua máy chủ; máy chủ
// kiểm lại hình dạng dữ liệu, tự xét trùng file theo MD5 và chặn gửi / duyệt phát sóng khi file chưa đạt.
import { isReviewer } from "./forms";
import type { SessionUser } from "../env";

export type QcStatus = "PASS" | "WARN" | "FAIL" | "ERROR" | "SKIP";
export interface QcCheck { status: QcStatus; message: string; issues: { type: string; start_sec: number; end_sec: number }[] }

/** Các mục trình duyệt phải gửi đủ; mục thứ 6 "duplicate" do máy chủ tính. */
const CHECKS = ["standard", "mp3_duration", "phase", "silence", "channel_loss"] as const;
const CHECK_LABEL: Record<string, string> = {
  standard: "định dạng", mp3_duration: "thời lượng", phase: "nghịch pha", silence: "khoảng trắng", channel_loss: "mất kênh", duplicate: "trùng file",
};
const RANK: Record<QcStatus, number> = { SKIP: 0, PASS: 0, WARN: 1, FAIL: 2, ERROR: 3 };
const worst = (checks: QcCheck[]): QcStatus =>
  checks.reduce<QcStatus>((w, c) => (RANK[c.status] > RANK[w] ? c.status : w), "PASS");

/** Kiểm tra báo cáo QC client gửi lên, null nếu sai. Chỉ giữ lại các trường cần dùng. */
export function parseReport(body: unknown): { status: QcStatus; json: string } | null {
  const b = body as { checks?: Record<string, Partial<QcCheck>>; info?: Record<string, unknown> | null } | null;
  if (!b?.checks || typeof b.checks !== "object") return null;
  const checks: Record<string, QcCheck> = {};
  for (const name of CHECKS) {
    const c = b.checks[name];
    if (!c || typeof c.status !== "string" || !(c.status in RANK) || typeof c.message !== "string" || !Array.isArray(c.issues)) return null;
    checks[name] = {
      status: c.status,
      message: c.message.slice(0, 2000),
      issues: c.issues.slice(0, 20).map((i) => ({ type: String(i?.type).slice(0, 20), start_sec: Number(i?.start_sec) || 0, end_sec: Number(i?.end_sec) || 0 })),
    };
  }
  const n = (k: string) => Number(b.info?.[k]) || 0;
  const info = b.info ? { bitrateKbps: n("bitrateKbps"), sampleRate: n("sampleRate"), channels: n("channels"), durationSec: n("durationSec") } : null;
  return { status: worst(Object.values(checks)), json: JSON.stringify({ info, checks }) };
}

export interface TapeQcRow { id: number; asset_seq: number; md5: string; qc_status: string; qc_json: string; uploaded_by: string }

export const tapeRow = (db: D1Database, seq: number) =>
  db.prepare("SELECT id, asset_seq, md5, qc_status, qc_json, uploaded_by FROM asset_files WHERE asset_seq = ? AND kind = 'tape' AND is_current = 1 AND status = 'ready'")
    .bind(seq)
    .first<TapeQcRow>();

/**
 * Phiếu khác đang giữ file cùng nội dung: file upload trước, hoặc phiếu kia đã gửi / qua duyệt phát sóng.
 * Phiếu đã hủy không tính.
 */
async function duplicateOf(db: D1Database, f: TapeQcRow): Promise<string | null> {
  if (!f.md5) return null;
  const r = await db
    .prepare(
      `SELECT p.asset_form_id AS id FROM asset_files a JOIN asset_forms p ON p.seq = a.asset_seq
        WHERE a.md5 = ? AND a.kind = 'tape' AND a.is_current = 1 AND a.status = 'ready' AND a.asset_seq <> ? AND p.status <> 'huy'
          AND (a.id < ? OR p.status IN ('cho_duyet_ps','dat_chuan','hoan_thanh'))
        ORDER BY a.id LIMIT 1`,
    )
    .bind(f.md5, f.asset_seq, f.id)
    .first<{ id: string }>();
  return r?.id ?? null;
}

/** Kết quả hiện hành của file (đủ 6 mục) và lý do chặn phát sóng nếu có. */
export async function qcView(db: D1Database, f: TapeQcRow) {
  const checks: Record<string, QcCheck> = f.qc_json ? (JSON.parse(f.qc_json) as { checks: Record<string, QcCheck> }).checks : {};
  const other = await duplicateOf(db, f);
  if (other) checks.duplicate = { status: "FAIL", message: `Trùng nội dung với phiếu ${other}`, issues: [] };
  else if (f.qc_status) checks.duplicate = { status: "PASS", message: "Không trùng", issues: [] };
  const status: QcStatus | "" = f.qc_status ? worst(Object.values(checks)) : other ? "FAIL" : "";

  let blocked: string | null = null;
  if (status === "") blocked = "File mp3 chưa được kiểm tra kỹ thuật (QC). Mở phiếu và bấm \"Kiểm tra QC\".";
  else if (status === "FAIL" || status === "ERROR") {
    const bad = Object.entries(checks).filter(([, c]) => c.status === "FAIL" || c.status === "ERROR");
    blocked =
      status === "ERROR"
        ? "Không quét được file mp3 để kiểm tra kỹ thuật (QC), file có thể bị hỏng. Hãy thay file khác."
        : `File mp3 không đạt kiểm tra kỹ thuật (QC): ${bad.map(([name]) => CHECK_LABEL[name]).join(", ")}. Hãy thay file khác.`;
  }
  return { status, checks, blocked };
}

/** Người được gửi kết quả QC: người upload file đó, hoặc người duyệt. */
export const canRunQc = (u: SessionUser, f: { uploaded_by: string }) => f.uploaded_by === u.username || isReviewer(u);

/** Lý do chặn phát sóng của file tape hiện tại; null nếu đạt hoặc phiếu không có file tape. */
export async function qcBlock(db: D1Database, seq: number): Promise<string | null> {
  const f = await tapeRow(db, seq);
  return f ? (await qcView(db, f)).blocked : null;
}
