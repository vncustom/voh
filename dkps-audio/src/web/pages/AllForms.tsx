import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Checkbox, DatePicker, Input, Select, Space, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { api } from "../api";
import { STATUS, fmtDuration } from "../upload";

interface Row {
  id: string; channelName: string; programName: string; title: string; airDate: string | null; airTime: string | null; radioNo: string;
  durationSec: number | null; status: string; round: number; creatorName: string; submittedAt: string; etereAssetId: string; etereTitle: string; tapeMd5: string;
}
interface Filters { q: string; channel?: string; status?: string; from?: string; to?: string; etere?: string }

export default function AllForms() {
  const nav = useNavigate();
  const [draft, setDraft] = useState<Filters>({ q: "" });
  const [f, setF] = useState<Filters>({ q: "" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const meta = useQuery({ queryKey: ["meta"], queryFn: () => api<{ channels: { code: string; name: string }[] }>("/api/forms/meta"), staleTime: 300_000 });

  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v) params.set(k, v);
  const { data, isLoading, error } = useQuery({
    queryKey: ["forms-all", f, page, pageSize],
    queryFn: () => api<{ forms: Row[]; total: number }>(`/api/forms?scope=all&page=${page}&pageSize=${pageSize}&${params}`),
  });

  const columns: ColumnsType<Row> = [
    { title: "Mã phiếu", dataIndex: "id", width: 90, render: (v: string) => <b>{v}</b> },
    { title: "Trạng thái", dataIndex: "status", width: 170, render: (v: string) => <Tag color={STATUS[v]?.color}>{STATUS[v]?.label ?? v}</Tag> },
    { title: "Phát sóng", width: 150, render: (_, r) => (r.airDate ? `${r.airDate.split("-").reverse().join("/")} ${r.airTime ?? ""}` : "—") },
    { title: "Số radio", dataIndex: "radioNo", width: 90, ellipsis: true, render: (v: string) => v || "—" },
    { title: "Kênh", dataIndex: "channelName", width: 130, render: (v: string) => v || "—" },
    { title: "Chương trình", dataIndex: "programName", ellipsis: true, render: (v: string) => v || "—" },
    { title: "Tiêu đề", dataIndex: "title", ellipsis: true, render: (v: string) => v || "—" },
    { title: "AssetForm ID", dataIndex: "etereAssetId", width: 130, ellipsis: true, render: (v: string) => v || "—" },
    { title: "Title Etere", dataIndex: "etereTitle", width: 180, ellipsis: true, render: (v: string) => v || "—" },
    { title: "Thời lượng", dataIndex: "durationSec", width: 90, render: (v: number | null) => fmtDuration(v) },
    { title: "MD5 file mp3", dataIndex: "tapeMd5", width: 130, ellipsis: true, render: (v: string) => v || "—" },
    { title: "Người tạo", dataIndex: "creatorName", width: 150, ellipsis: true },
    { title: "Gửi duyệt", dataIndex: "submittedAt", width: 140, render: (v: string) => (v ? new Date(v).toLocaleString("vi-VN") : "—") },
  ];

  const apply = () => { setF({ ...draft, q: draft.q.trim() }); setPage(1); };

  return (
    <>
      <Typography.Title level={4}>Quản lý phiếu</Typography.Title>
      <Space wrap style={{ marginBottom: 12 }}>
        <Input allowClear placeholder="Mã phiếu, tiêu đề, chương trình, người tạo, số radio, mã Etere" style={{ width: 340 }} value={draft.q} onChange={(e) => setDraft({ ...draft, q: e.target.value })} onPressEnter={apply} />
        <Select allowClear placeholder="Kênh" style={{ width: 160 }} value={draft.channel} onChange={(v) => setDraft({ ...draft, channel: v })} options={meta.data?.channels.map((c) => ({ value: c.code, label: c.name }))} />
        <Select allowClear placeholder="Trạng thái" style={{ width: 210 }} value={draft.status} onChange={(v) => setDraft({ ...draft, status: v })} options={Object.entries(STATUS).map(([value, s]) => ({ value, label: s.label }))} />
        <DatePicker.RangePicker format="DD/MM/YYYY" placeholder={["Phát từ ngày", "đến ngày"]} onChange={(d) => setDraft({ ...draft, from: d?.[0]?.format("YYYY-MM-DD"), to: d?.[1]?.format("YYYY-MM-DD") })} />
        <Checkbox checked={!!draft.etere} onChange={(e) => setDraft({ ...draft, etere: e.target.checked ? "missing" : undefined })}>Chưa nhập mã Etere</Checkbox>
        <Button type="primary" onClick={apply}>Lọc</Button>
        <Button href={`/api/forms/export?${params}`}>Xuất CSV (Excel)</Button>
      </Space>
      {error && <Alert type="error" showIcon title={(error as Error).message} style={{ marginBottom: 12 }} />}
      <Table rowKey="id" size="small" loading={isLoading} dataSource={data?.forms ?? []} columns={columns} scroll={{ x: 1480 }}
        pagination={{ current: page, pageSize, total: data?.total ?? 0, showSizeChanger: true, showTotal: (t) => `${t} phiếu`, onChange: (p, s) => { setPage(p); setPageSize(s); } }}
        onRow={(r) => ({ onClick: () => nav(`/review/${r.id}`), style: { cursor: "pointer" } })} />
    </>
  );
}
