import { useState } from "react";
import { Alert, Button, Modal, Segmented, Space, Table } from "antd";
import { WEEKDAYS, type FrameSlot } from "./frame";

/** Chọn giờ bắt đầu từ khung tham khảo. `day` = thứ của ngày phát sóng đã chọn (nếu có). */
export default function FramePicker({ slots, day, programId, onPick, onClose }: {
  slots: FrameSlot[]; day: number | null; programId?: number; onPick: (s: FrameSlot) => void; onClose: () => void;
}) {
  const mine = slots.filter((s) => s.programId === programId);
  const [mode, setMode] = useState<"program" | "day">(mine.length || !day ? "program" : "day");
  // không chọn chương trình nào có trong khung và chưa chọn ngày: xem cả tuần
  const rows = mode === "day" ? slots.filter((s) => s.weekday === day) : mine.length || day ? mine : slots;
  const sorted = [...rows].sort((a, b) => Number(b.weekday === day) - Number(a.weekday === day) || a.weekday - b.weekday || a.start.localeCompare(b.start));
  const dayName = day ? WEEKDAYS[day - 1] : "";

  return (
    <Modal open title="Lấy giờ từ khung phát sóng tham khảo" footer={null} onCancel={onClose} width={600}>
      <Space orientation="vertical" style={{ width: "100%" }}>
        {day && (
          <Segmented
            value={mode}
            onChange={(v) => setMode(v as "program" | "day")}
            options={[{ value: "program", label: "Chương trình của phiếu" }, { value: "day", label: `Cả ngày ${dayName}` }]}
          />
        )}
        {mode === "program" && !mine.length && <Alert type="info" showIcon title="Chương trình của phiếu không có trong khung của kênh này." />}
        {mode === "program" && day && mine.length > 0 && !mine.some((s) => s.weekday === day) && (
          <Alert type="warning" showIcon title={`Chương trình không có trong khung ${dayName}. Chọn khung của thứ khác sẽ đổi luôn ngày phát sóng.`} />
        )}
        <Table
          rowKey="id" size="small" dataSource={sorted} pagination={sorted.length > 8 ? { pageSize: 8, showSizeChanger: false } : false}
          locale={{ emptyText: "Không có khung giờ" }}
          columns={[
            { title: "Thứ", width: 90, render: (_, s) => (s.weekday === day ? <b>{WEEKDAYS[s.weekday - 1]}</b> : WEEKDAYS[s.weekday - 1]) },
            { title: "Giờ", width: 120, render: (_, s) => `${s.start} – ${s.end}` },
            { title: "Chương trình", dataIndex: "programName" },
            { title: "", width: 80, render: (_, s) => <Button size="small" type="primary" ghost onClick={() => onPick(s)}>Chọn</Button> },
          ]}
        />
      </Space>
    </Modal>
  );
}
