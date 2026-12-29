// Khung kết quả QC của file mp3, viết cho người không rành kỹ thuật: đạt hay không, lỗi ở đâu, làm gì tiếp.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Progress, Tag, Typography } from "antd";
import type { QcCheck, QcStatus } from "./core";
import { qcRunKey, recheckQc, type QcRun } from "./run";

/** Kết quả máy chủ trả về kèm file tape (xem src/worker/lib/qc.ts). */
export interface QcView {
  status: QcStatus | "";
  checks: Record<string, QcCheck>;
  blocked: string | null; // khác null: không được gửi / duyệt phát sóng
  canRun: boolean;
}

const CHECKS: [string, string, string][] = [
  ["standard", "Định dạng file", "Xuất lại file MP3 128 hoặc 320 kbps, 44.100 Hz, stereo."],
  ["mp3_duration", "Thời lượng", "Thời lượng hiển thị có thể lệch so với thực tế, nên nhờ kỹ thuật xuất lại file."],
  ["phase", "Nghịch pha", "Âm thanh có thể mất khi phát mono, nhờ kỹ thuật kiểm tra 2 kênh ở đoạn đã nêu."],
  ["silence", "Khoảng trắng", "Cắt bỏ hoặc thu lại đoạn im lặng đã nêu."],
  ["channel_loss", "Mất kênh", "Một bên loa không có tiếng, kiểm tra lại đường thu hoặc bản mix."],
  ["duplicate", "Trùng file", "File này đã gắn ở phiếu khác. Phát lại chương trình thì dùng Lịch phát lại của phiếu đó."],
];

const STATUS_TAG: Record<QcStatus, { color: string; label: string }> = {
  PASS: { color: "success", label: "Đạt" },
  WARN: { color: "warning", label: "Cảnh báo" },
  FAIL: { color: "error", label: "Không đạt" },
  ERROR: { color: "magenta", label: "Không quét được" },
  SKIP: { color: "default", label: "Bỏ qua" },
};

const TITLE: Record<QcStatus | "", [("success" | "warning" | "error" | "info"), string]> = {
  "": ["warning", "Chưa kiểm tra kỹ thuật (QC): chưa gửi / duyệt phát sóng được"],
  PASS: ["success", "Kiểm tra kỹ thuật (QC): ĐẠT"],
  SKIP: ["success", "Kiểm tra kỹ thuật (QC): ĐẠT"],
  WARN: ["warning", "Kiểm tra kỹ thuật (QC): đạt, có cảnh báo"],
  FAIL: ["error", "Kiểm tra kỹ thuật (QC): KHÔNG ĐẠT — không được phát sóng file này"],
  ERROR: ["error", "Kiểm tra kỹ thuật (QC): KHÔNG QUÉT ĐƯỢC file — không được phát sóng file này"],
};

export default function QcResult({ formId, fileId, qc }: { formId: string; fileId: number; qc: QcView }) {
  const client = useQueryClient();
  const run = useQuery<QcRun | null>({ queryKey: qcRunKey(fileId), queryFn: () => null, enabled: false, initialData: null, gcTime: Infinity }).data;

  if (run?.busy) {
    return (
      <Alert
        type="info"
        showIcon
        style={{ maxWidth: 720 }}
        title={`${run.text}…`}
        description={<>{run.percent !== null && <Progress percent={run.percent} />}<div>Giữ tab này mở cho đến khi có kết quả.</div></>}
      />
    );
  }
  const [type, title] = TITLE[qc.status];
  const rows = CHECKS.filter(([key]) => qc.checks[key]);
  return (
    <Alert
      type={type}
      showIcon
      style={{ maxWidth: 720 }}
      title={<b>{title}</b>}
      description={
        <div style={{ display: "grid", gap: 4 }}>
          {rows.map(([key, label, hint]) => {
            const c = qc.checks[key];
            const bad = c.status === "FAIL" || c.status === "ERROR" || c.status === "WARN";
            return (
              <div key={key}>
                <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
                  <span style={{ width: 110, flexShrink: 0 }}>{label}</span>
                  <Tag color={STATUS_TAG[c.status].color} style={{ margin: 0 }}>{STATUS_TAG[c.status].label}</Tag>
                  {bad && <span>{c.message}</span>}
                </div>
                {(c.status === "FAIL" || c.status === "WARN") && <Typography.Text type="secondary" style={{ fontSize: 12 }}>→ {hint}</Typography.Text>}
              </div>
            );
          })}
          {run?.error && <Typography.Text type="danger">{run.error}</Typography.Text>}
          {(qc.status === "" || qc.status === "ERROR") && qc.canRun && (
            <div>
              <Button size="small" type="primary" onClick={() => void recheckQc(client, formId, fileId)}>{qc.status ? "Kiểm tra lại" : "Kiểm tra QC"}</Button>
            </div>
          )}
        </div>
      }
    />
  );
}
