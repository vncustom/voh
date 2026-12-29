import { useState } from "react";
import { Button, Card, DatePicker, Input, Popconfirm, Select, Typography, message } from "antd";
import { DeleteOutlined, PlusCircleOutlined, SaveOutlined } from "@ant-design/icons";
import dayjs, { type Dayjs } from "dayjs";
import { api } from "./api";

export interface Rerun { id: number; airDate: string; airTime: string; airEnd: string | null }

interface Props {
  formId: string; status: string; canRerun: boolean; reruns: Rerun[]; airEnd: string | null; durationSec: number | null;
  onChanged: () => Promise<void>;
}

// giờ phát chọn theo bước 5 phút, gõ để tìm (vd "08:30")
const TIMES = Array.from({ length: 288 }, (_, i) => `${String(Math.floor(i / 12)).padStart(2, "0")}:${String((i % 12) * 5).padStart(2, "0")}`);
const COLS = { display: "grid", gridTemplateColumns: "repeat(3, minmax(130px, 1fr)) 72px", gap: 16, alignItems: "center" } as const;

/** Lịch phát lại ở cuối phiếu: chỉ đăng ký được khi phiếu đã hoàn thành. */
export default function RerunCard({ formId, status, canRerun, reruns, airEnd, durationSec, onChanged }: Props) {
  return (
    <Card title="Lịch phát lại">
      {!canRerun && (
        <Typography.Paragraph type="secondary">
          {status === "hoan_thanh" ? "Chỉ người tạo phiếu đăng ký được lịch phát lại." : "Đăng ký được khi phiếu ở trạng thái Hoàn thành."}
        </Typography.Paragraph>
      )}
      <div style={{ overflowX: "auto" }}>
        <div style={{ display: "grid", gap: 12, minWidth: 520, maxWidth: 900 }}>
          <div style={COLS}>
            <Typography.Text strong>Ngày phát lại</Typography.Text>
            <Typography.Text strong>Giờ phát sóng</Typography.Text>
            <Typography.Text strong>Giờ kết thúc</Typography.Text>
          </div>
          {reruns.map((r) => (
            <Row key={`${r.id}-${r.airDate}-${r.airTime}`} formId={formId} rerun={r} disabled={!canRerun} airEnd={airEnd} durationSec={durationSec} onChanged={onChanged} />
          ))}
          {/* dòng trống để thêm; key đổi theo số lượt đã có nên tự xóa trắng sau khi thêm */}
          <Row key={`new-${reruns.length}`} formId={formId} disabled={!canRerun} airEnd={airEnd} durationSec={durationSec} onChanged={onChanged} />
        </div>
      </div>
    </Card>
  );
}

function Row({ formId, rerun, disabled, airEnd, durationSec, onChanged }: {
  formId: string; rerun?: Rerun; disabled: boolean; airEnd: string | null; durationSec: number | null; onChanged: () => Promise<void>;
}) {
  const [date, setDate] = useState<Dayjs | null>(rerun ? dayjs(rerun.airDate) : null);
  const [time, setTime] = useState<string | undefined>(rerun?.airTime);
  const [busy, setBusy] = useState(false);

  const changed = !rerun || date?.format("YYYY-MM-DD") !== rerun.airDate || time !== rerun.airTime;
  const end = time && durationSec ? dayjs(`2000-01-01T${time}`).add(durationSec, "second").format(durationSec % 60 ? "HH:mm:ss" : "HH:mm") : "";
  const times = time && !TIMES.includes(time) ? [...TIMES, time].sort() : TIMES;
  const firstDay = airEnd ? dayjs(airEnd.slice(0, 10)) : dayjs().startOf("day");
  const minDay = firstDay.isAfter(dayjs(), "day") ? firstDay : dayjs().startOf("day");

  async function run(method: "POST" | "PATCH" | "DELETE", done: string) {
    setBusy(true);
    try {
      await api(`/api/forms/${formId}/reruns${rerun ? `/${rerun.id}` : ""}`, {
        method,
        body: method === "DELETE" ? undefined : { airDate: date?.format("YYYY-MM-DD"), airTime: time },
      });
      message.success(done);
      await onChanged();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={COLS}>
      <DatePicker aria-label="Ngày phát lại" format="DD/MM/YYYY" placeholder="Chọn ngày" value={date} onChange={setDate} disabled={disabled}
        style={{ width: "100%" }} disabledDate={(d) => d.isBefore(minDay, "day")} />
      <Select aria-label="Giờ phát sóng" showSearch placeholder="Chọn giờ" value={time} onChange={setTime} disabled={disabled}
        options={times.map((t) => ({ value: t, label: t }))} />
      <Input aria-label="Giờ kết thúc" readOnly disabled value={end} />
      <div style={{ display: "flex", gap: 8 }}>
        {rerun ? (
          <>
            <Button type="primary" title="Lưu" aria-label="Lưu" icon={<SaveOutlined />} loading={busy} disabled={disabled || !changed || !date || !time}
              onClick={() => void run("PATCH", "Đã lưu lịch phát lại")} />
            <Popconfirm title="Xóa lịch phát lại này?" okText="Xóa" cancelText="Không" disabled={disabled} onConfirm={() => run("DELETE", "Đã xóa lịch phát lại")}>
              <Button type="primary" danger title="Xóa" aria-label="Xóa" icon={<DeleteOutlined />} disabled={disabled || busy} />
            </Popconfirm>
          </>
        ) : (
          <Button type="primary" title="Thêm" aria-label="Thêm" icon={<PlusCircleOutlined />} loading={busy} disabled={disabled || !date || !time}
            onClick={() => void run("POST", "Đã thêm lịch phát lại")} />
        )}
      </div>
    </div>
  );
}
