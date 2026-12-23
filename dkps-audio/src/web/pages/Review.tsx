import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Alert, Table, Tabs, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { api } from "../api";
import { STATUS, fmtDuration } from "../upload";

export const SLOT_LABEL: Record<string, string> = { bt_kiem_duyet: "Biên tập KD", noi_dung: "Nội dung", phat_song: "Phát sóng" };
export const RESULT: Record<string, { label: string; color: string }> = {
  chua: { label: "Chưa duyệt", color: "default" },
  dat: { label: "Đạt", color: "success" },
  khong_dat: { label: "Không đạt", color: "error" },
};

interface Row {
  id: string; channelName: string; programName: string; title: string; airDate: string | null; airTime: string | null;
  durationSec: number | null; status: string; round: number; creatorName: string; submittedAt: string; slots: Record<string, string>;
}

function SlotTags({ slots }: { slots: Record<string, string> }) {
  return (
    <>
      {["bt_kiem_duyet", "noi_dung", "phat_song"].map((s) => (
        <Tag key={s} color={RESULT[slots[s] ?? "chua"].color}>{SLOT_LABEL[s]}: {RESULT[slots[s] ?? "chua"].label}</Tag>
      ))}
    </>
  );
}

function List({ kind }: { kind: "queue" | "done" }) {
  const nav = useNavigate();
  const { data, isLoading, error } = useQuery({
    queryKey: ["review", kind],
    queryFn: () => api<{ forms: Row[] }>(`/api/review/${kind}`),
    refetchInterval: kind === "queue" ? 60_000 : false,
  });
  const columns: ColumnsType<Row> = [
    { title: "Mã phiếu", dataIndex: "id", width: 90, render: (v: string) => <Link to={`/review/${v}`}><b>{v}</b></Link> },
    { title: "Phát sóng", width: 150, render: (_, r) => (r.airDate ? `${r.airDate.split("-").reverse().join("/")} ${r.airTime ?? ""}` : "—") },
    { title: "Kênh", dataIndex: "channelName", width: 130 },
    { title: "Chương trình", dataIndex: "programName", ellipsis: true },
    { title: "Tiêu đề", dataIndex: "title", ellipsis: true },
    { title: "Thời lượng", dataIndex: "durationSec", width: 90, render: (v: number | null) => fmtDuration(v) },
    { title: "Người tạo", dataIndex: "creatorName", width: 150, ellipsis: true },
    { title: "Gửi lúc", dataIndex: "submittedAt", width: 140, render: (v: string) => (v ? new Date(v).toLocaleString("vi-VN") : "—") },
    kind === "done"
      ? { title: "Trạng thái", dataIndex: "status", width: 110, render: (v: string) => <Tag color={STATUS[v]?.color}>{STATUS[v]?.label}</Tag> }
      : { title: "Các suất duyệt", render: (_, r) => <SlotTags slots={r.slots} /> },
  ];
  return (
    <>
      {error && <Alert type="error" showIcon title={(error as Error).message} style={{ marginBottom: 12 }} />}
      <Table rowKey="id" size="small" loading={isLoading} dataSource={data?.forms ?? []} columns={columns} pagination={{ pageSize: 20 }} scroll={{ x: 1000 }}
        locale={{ emptyText: kind === "queue" ? "Không có phiếu nào đang chờ bạn duyệt" : "Bạn chưa duyệt phiếu nào" }}
        onRow={(r) => ({ onClick: () => nav(`/review/${r.id}`), style: { cursor: "pointer" } })} />
    </>
  );
}

export default function Review() {
  const [tab, setTab] = useState("queue");
  return (
    <>
      <Typography.Title level={4}>Kiểm duyệt</Typography.Title>
      <Tabs activeKey={tab} onChange={setTab} items={[
        { key: "queue", label: "Chờ tôi duyệt", children: <List kind="queue" /> },
        { key: "done", label: "Tôi đã duyệt", children: <List kind="done" /> },
      ]} />
    </>
  );
}
