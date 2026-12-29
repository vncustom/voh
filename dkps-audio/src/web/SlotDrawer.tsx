import { useNavigate, Link } from "react-router-dom";
import { Alert, Button, Drawer, Dropdown, Space, Tag, Typography } from "antd";
import { CalendarOutlined, DownOutlined } from "@ant-design/icons";
import dayjs from "dayjs";
import { UPLOAD_ROLES } from "./api";
import { useAuth } from "./auth";
import { STATUS } from "./upload";
import type { Prefill } from "./frame";
import type { LiveEvent } from "./scheduleMerge";

/** Một ô chưa có chương trình thực tế trên lịch: khung tham khảo, hoặc ô giờ trống. */
export interface SlotPick {
  channelId: number; channelName: string;
  date: string; start: string; end: string | null; // "YYYY-MM-DD", "HH:MM"
  programId?: number; programName?: string;
  pending: LiveEvent[]; // phiếu đã đăng ký giờ trong khung nhưng chưa có mp3
}

export default function SlotDrawer({ slot, onClose, onOpenForm }: { slot: SlotPick | null; onClose: () => void; onOpenForm: (id: string) => void }) {
  const nav = useNavigate();
  const { has } = useAuth();
  const canCreate = has(...UPLOAD_ROLES);
  // máy chủ không cho chọn ngày đã qua (trừ admin)
  const past = !!slot && slot.date < dayjs().format("YYYY-MM-DD") && !has();

  function create(radioType: Prefill["radioType"]) {
    if (!slot) return;
    const prefill: Prefill = { channelId: slot.channelId, programId: slot.programId, date: slot.date, start: slot.start, end: slot.end ?? undefined, radioType };
    nav("/upload/new", { state: { prefill } });
  }

  return (
    <Drawer
      open={!!slot} onClose={onClose} size={Math.min(440, window.innerWidth)} destroyOnHidden
      title={slot ? `${slot.channelName} · ${dayjs(slot.date).format("DD/MM/YYYY")}` : ""}
    >
      {slot && (
        <Space orientation="vertical" size={16} style={{ width: "100%" }}>
          <div>
            Chương trình: {slot.programName ? <b>{slot.programName}</b> : <Typography.Text type="secondary">chưa chọn (ô giờ trống)</Typography.Text>}
            <div style={{ marginTop: 8 }}>
              <CalendarOutlined /> {dayjs(slot.date).format("DD/MM/YYYY")} {slot.start}{slot.end ? ` – ${slot.end}` : ""}
            </div>
          </div>

          {slot.pending.length > 0 && (
            <div>
              <Typography.Text strong>Phiếu đã đăng ký giờ trong khung này (chưa có mp3)</Typography.Text>
              {slot.pending.map((f) => (
                <div key={f.id} style={{ display: "flex", gap: 8, alignItems: "baseline", marginTop: 8, flexWrap: "wrap" }}>
                  <Tag color="blue" style={{ margin: 0 }}>{f.id}</Tag>
                  <Tag color={STATUS[f.status]?.color} style={{ margin: 0 }}>{STATUS[f.status]?.label}</Tag>
                  <Typography.Link onClick={() => onOpenForm(f.id)}>{f.title || f.programName || "(chưa nhập tiêu đề)"}</Typography.Link>
                </div>
              ))}
            </div>
          )}

          {!canCreate ? (
            <Tag color="orange">Chưa có thông tin radio</Tag>
          ) : past ? (
            <Alert type="info" showIcon title="Khung giờ đã qua, không tạo phiếu mới được." />
          ) : (
            <Space wrap>
              {!slot.pending.length && <Tag color="orange">Chưa có thông tin radio</Tag>}
              <Space.Compact>
                <Button type="primary" onClick={() => create("thong_thuong")}>Tạo radio thông thường</Button>
                <Dropdown trigger={["click"]} menu={{ items: [{ key: "live", label: "Tạo radio trực tiếp", onClick: () => create("truc_tiep") }] }}>
                  <Button type="primary" icon={<DownOutlined />} aria-label="Chọn thể loại khác" />
                </Dropdown>
              </Space.Compact>
              <div>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  Mở trang Upload, điền sẵn kênh{slot.programName ? ", chương trình" : ""} và giờ của ô này. Xem <Link to="/upload/mine">Phiếu của tôi</Link> nếu bạn đã tạo phiếu cho chương trình.
                </Typography.Text>
              </div>
            </Space>
          )}
        </Space>
      )}
    </Drawer>
  );
}
