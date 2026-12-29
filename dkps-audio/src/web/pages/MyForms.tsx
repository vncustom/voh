import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Result, Select, Space, Spin, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { api } from "../api";
import { STATUS, fmtDuration } from "../upload";
import { LiveTag } from "../statusStyle";

interface Row {
  id: string; seq: number; channelName: string; programName: string; title: string; airDate: string | null; airTime: string | null;
  durationSec: number | null; status: string; round: number; updatedAt: string; hasScript: boolean; hasTape: boolean; radioType: string;
}

/** Vào mục Upload: cấp ngay AssetForm ID (dùng lại phiếu nháp trống nếu có) rồi mở phiếu. */
export function UploadNew({ force = false }: { force?: boolean }) {
  const nav = useNavigate();
  const { state } = useLocation(); // dữ liệu điền sẵn khi tạo từ lịch, chuyển tiếp sang trang phiếu
  const [err, setErr] = useState("");
  const once = useRef(false);
  useEffect(() => {
    if (once.current) return;
    once.current = true;
    api<{ id: string }>("/api/forms", { body: { force } })
      .then((r) => nav(`/upload/${r.id}`, { replace: true, state }))
      .catch((e) => setErr((e as Error).message));
  }, [force, nav, state]);
  if (err) return <Result status="error" title="Không cấp được mã phiếu" subTitle={err} extra={<Button onClick={() => nav("/upload/mine")}>Phiếu của tôi</Button>} />;
  return <Spin tip="Đang cấp mã phiếu…"><div style={{ height: 120 }} /></Spin>;
}

export default function MyForms() {
  const nav = useNavigate();
  const [status, setStatus] = useState<string | undefined>();
  const { data, isLoading, error } = useQuery({
    queryKey: ["forms-mine", status],
    queryFn: () => api<{ forms: Row[] }>(`/api/forms?scope=mine${status ? `&status=${status}` : ""}`),
  });
  const returned = (data?.forms ?? []).filter((f) => f.status === "tra_lai").length;
  const needTape = (data?.forms ?? []).filter((f) => f.status === "da_duyet_nd").length;

  const columns: ColumnsType<Row> = [
    { title: "Mã phiếu", dataIndex: "id", width: 100, render: (v: string) => <Link to={`/upload/${v}`}><b>{v}</b></Link> },
    { title: "Trạng thái", dataIndex: "status", width: 170, render: (v: string, r) => <Tag color={STATUS[v]?.color}>{STATUS[v]?.label ?? v}{r.round > 1 && v.startsWith("cho_duyet") ? ` (lần ${r.round})` : ""}</Tag> },
    { title: "Kênh", dataIndex: "channelName", width: 130, render: (v: string) => v || "—" },
    { title: "Chương trình", dataIndex: "programName", ellipsis: true, render: (v: string) => v || "—" },
    { title: "Tiêu đề", dataIndex: "title", ellipsis: true, render: (v: string, r) => <>{r.radioType === "truc_tiep" && <LiveTag />}{v || <span style={{ color: "#999" }}>(chưa nhập)</span>}</> },
    { title: "Phát sóng", width: 140, render: (_, r) => (r.airDate ? `${r.airDate.split("-").reverse().join("/")} ${r.airTime ?? ""}` : "—") },
    { title: "Thời lượng", dataIndex: "durationSec", width: 100, render: (v: number | null) => fmtDuration(v) },
    { title: "Cập nhật", dataIndex: "updatedAt", width: 150, render: (v: string) => new Date(v).toLocaleString("vi-VN") },
  ];

  return (
    <>
      <Space style={{ width: "100%", justifyContent: "space-between", marginBottom: 12 }} wrap>
        <Typography.Title level={4} style={{ margin: 0 }}>Phiếu của tôi</Typography.Title>
        <Space>
          <Select allowClear placeholder="Mọi trạng thái" style={{ width: 210 }} value={status} onChange={setStatus} options={Object.entries(STATUS).map(([value, s]) => ({ value, label: s.label }))} />
          <Button type="primary" onClick={() => nav("/upload/new?force=1")}>Tạo phiếu mới</Button>
        </Space>
      </Space>
      {needTape > 0 && <Alert type="success" showIcon style={{ marginBottom: 12 }} title={`Có ${needTape} phiếu đã duyệt nội dung, chờ bạn gửi duyệt phát sóng (phiếu thông thường cần upload mp3 trước).`} />}
      {returned > 0 && <Alert type="error" showIcon style={{ marginBottom: 12 }} title={`Có ${returned} phiếu bị trả lại, cần sửa và gửi duyệt lại.`} />}
      {error && <Alert type="error" showIcon title={(error as Error).message} style={{ marginBottom: 12 }} />}
      <Table rowKey="id" size="small" loading={isLoading} dataSource={data?.forms ?? []} columns={columns} pagination={{ pageSize: 20 }} scroll={{ x: 900 }}
        onRow={(r) => ({ onClick: () => nav(`/upload/${r.id}`), style: { cursor: "pointer" } })}
        rowClassName={(r) => (r.status === "tra_lai" ? "row-returned" : "")} />
    </>
  );
}
