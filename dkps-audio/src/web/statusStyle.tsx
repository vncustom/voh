import { Tag } from "antd";
// Màu theo trạng thái phiếu — dùng chung cho lịch phát sóng và khung phát sóng tham khảo.
import { STATUS } from "./upload";

export const COLOR: Record<string, { bg: string; border: string; text: string }> = {
  nhap: { bg: "#f0f0f0", border: "#bfbfbf", text: "#434343" },
  cho_duyet_nd: { bg: "#e6f4ff", border: "#1677ff", text: "#003a8c" },
  da_duyet_nd: { bg: "#e6fffb", border: "#13c2c2", text: "#00474f" },
  cho_duyet_ps: { bg: "#fff1e0", border: "#fa8c16", text: "#873800" },
  dat_chuan: { bg: "#f9f0ff", border: "#722ed1", text: "#22075e" },
  hoan_thanh: { bg: "#e6f7e1", border: "#52c41a", text: "#135200" },
  tra_lai: { bg: "#fff1f0", border: "#f5222d", text: "#820014" },
};

const box = { display: "inline-block", width: 12, height: 12, borderRadius: 2, verticalAlign: "-2px", marginRight: 4 } as const;

/** `empty`: thêm ô màu nền của khung tham khảo còn trống. */
export function StatusLegend({ empty, emptyLabel = "Chưa có phiếu", dashedLabel = "Chưa có mp3 (tạm 30 phút)" }: {
  empty?: { bg: string; border: string }; emptyLabel?: string; dashedLabel?: string;
}) {
  return (
    <div style={{ marginBottom: 8, display: "flex", gap: 14, flexWrap: "wrap", fontSize: 12 }}>
      <b>Chú thích màu:</b>
      {empty && <span><span style={{ ...box, background: empty.bg, border: `2px solid ${empty.border}` }} />{emptyLabel}</span>}
      {Object.entries(COLOR).map(([k, c]) => (
        <span key={k}><span style={{ ...box, background: c.bg, border: `2px solid ${c.border}` }} />{STATUS[k].label}</span>
      ))}
      <span><span style={{ ...box, border: "2px dashed #8c8c8c" }} />{dashedLabel}</span>
    </div>
  );
}

export const LiveTag = () => <Tag color="volcano" style={{ marginInlineEnd: 6 }}>Trực tiếp</Tag>;
